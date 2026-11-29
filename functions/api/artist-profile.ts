const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=21600, stale-while-revalidate=86400',
    },
  });

const getJson = async (url: string) => {
  const response = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://music.163.com/' },
    cf: { cacheTtl: 21600, cacheEverything: true },
  } as any);
  if (!response.ok) throw new Error('upstream ' + response.status);
  return response.json() as Promise<any>;
};

const normalize = (value: unknown) =>
  String(value || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

const splitNames = (value: string) =>
  value
    .split(/\s*(?:\/|、|,|，|&|＆|\+|＋|\bfeat\.?\b)\s*/i)
    .map((part) => part.trim())
    .filter(Boolean);

// 「ハチ（米津玄師）」这类名字：整名、去掉括号的主名、括号里的别名都要能匹配
const nameVariants = (name: string) => {
  const variants = new Set<string>();
  const add = (value: string) => {
    const clean = value.replace(/[（(][^）)]*[）)]/g, ' ').trim();
    if (clean) variants.add(clean);
  };
  add(name);
  splitNames(name.replace(/[（(]/g, ' ').replace(/[）)]/g, ' ')).forEach(add);
  const inner = name.match(/[（(]([^）)]+)[）)]/g) || [];
  inner.forEach((chunk) => {
    const text = chunk.slice(1, -1);
    if (text) {
      variants.add(text.trim());
      splitNames(text).forEach(add);
    }
  });
  return Array.from(variants).filter((value) => value.length >= 2);
};

const decodeEntities = (value: string) =>
  value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");

const cleanBio = (value: unknown) =>
  decodeEntities(
    String(value || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]*>/g, '')
  )
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 1600);

const scoreArtist = (artist: any, name: string, variants: string[]) => {
  const names = [artist.name, ...(artist.alias || [])]
    .map((value) => normalize(value))
    .filter(Boolean);
  const target = normalize(name);
  let score = 0;
  if (names.includes(target)) score += 100;
  let hits = 0;
  variants.forEach((variant) => {
    const key = normalize(variant);
    if (names.includes(key)) {
      hits += 1;
      score += 40 + Math.min(key.length, 20) / 10;
    }
  });
  if (hits > 1) score += hits * 8;
  return score;
};

const findArtist = async (name: string, variants: string[]) => {
  const terms = [name, ...variants].filter((value, index, all) => all.indexOf(value) === index).slice(0, 4);
  const seen = new Map<number, any>();
  let best: any = null;
  let bestScore = 0;
  for (const term of terms) {
    const search = await getJson(
      'https://music.163.com/api/cloudsearch/pc?type=100&limit=10&offset=0&s=' +
        encodeURIComponent(term)
    ).catch(() => null);
    const artists: any[] = search?.result?.artists || [];
    artists.forEach((artist) => {
      if (artist?.id && !seen.has(artist.id)) seen.set(artist.id, artist);
    });
    for (const artist of seen.values()) {
      const score = scoreArtist(artist, name, variants);
      if (score > bestScore) {
        best = artist;
        bestScore = score;
      }
    }
    if (bestScore >= 108) break;
  }
  return best;
};

export const onRequestGet = async ({ request }: { request: Request }) => {
  const name = (new URL(request.url).searchParams.get('name') || '').trim();
  if (!name || name.length > 80) return json({ error: 'bad name' }, 400);

  try {
    const variants = nameVariants(name);
    const artist = await findArtist(name, variants);
    if (!artist) {
      return json({ name, matched: false, artist: null, bio: '', topSongs: [] });
    }

    const [info, top] = await Promise.all([
      getJson('https://music.163.com/api/artist/head/info/get?id=' + artist.id).catch(() => null),
      getJson('https://music.163.com/api/artist/top/song?id=' + artist.id).catch(() => null),
    ]);
    const detail = info?.data?.artist || {};
    const songs = (top?.songs || []).slice(0, 6).map((song: any) => ({
      id: song.id,
      name: song.name || '',
      alias: (song.alia || song.tns || []).join(' / '),
      album: song.al?.name || '',
      cover: song.al?.picUrl || '',
      duration: song.dt || 0,
    }));

    return json({
      name,
      matched: true,
      artist: {
        id: artist.id,
        name: artist.name || name,
        avatar: detail.cover || detail.avatar || artist.picUrl || '',
        musicSize: detail.musicSize ?? artist.musicSize ?? 0,
        albumSize: detail.albumSize ?? artist.albumSize ?? 0,
      },
      bio: cleanBio(detail.briefDesc),
      topSongs: songs,
    });
  } catch {
    return json({ error: 'upstream failed' }, 502);
  }
};
