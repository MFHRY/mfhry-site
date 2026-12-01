#!/usr/bin/env node
/**
 * Stand with Jensen 历史存档。
 * 自动更新已停用；仅在显式设置 JENSEN_MANUAL_UPDATE=1 时手动运行。
 *  - public/data/jensen-history.json  统计时间线
 *  - public/standwithjensen/archive/<YYYY-MM-DD>.html  当天整页快照
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureJensenUpdateEnabled } from './jensen-utils.mjs';

ensureJensenUpdateEnabled();

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DATA = join(root, 'public/data/jensen-mirror.json');
const HIST = join(root, 'public/data/jensen-history.json');
const SITE = join(root, 'public/standwithjensen/index.html');
const ARCHIVE = join(root, 'public/standwithjensen/archive');

const MAX_POINTS = 7 * 24 * 4; // 7 天 × 每天 96 条
const KEEP_DAYS = 14;

function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function freezeSnapshot(html, snap) {
  const c = snap?.campaign || snap || {};
  const archiveData = {
    campaign: snap?.campaign || {
      total: Number(c.total) || 0,
      currentEmployees: Number(c.currentEmployees) || 0,
      formerEmployees: Number(c.formerEmployees) || 0,
      shareholders: Number(c.shareholders) || 0,
      supporters: Number(c.supporters) || 0,
    },
    publicTotal: Number(snap?.publicTotal) || 0,
    capturedPublic: Number(snap?.capturedPublic) || 0,
  };
  const payload = JSON.stringify(archiveData).replace(/</g, '\\u003c');
  const marker = '<script id="jensen-archive-data">window.__JENSEN_ARCHIVE_SNAPSHOT__=';
  const script = `${marker}${payload};</script>`;
  let out = html.replace(/<script id="jensen-archive-data">[\s\S]*?<\/script>/i, script);
  if (out === html) out = out.replace('</head>', `${script}</head>`);
  // 存档必须使用当日冻结数据，不能再请求当前的 jensen-mirror.json。
  return out.replace(
    /function load\(\)\{fetch\('\/data\/jensen-mirror\.json',[\s\S]*?catch\(function\(\)\{\}\)\}/,
    'function load(){paint(window.__JENSEN_ARCHIVE_SNAPSHOT__)}'
  );
}

function main() {
  if (!existsSync(DATA)) {
    console.warn('[jensen-history] 没有镜像数据，跳过');
    return;
  }
  const snap = readJson(DATA, null);
  const c = snap?.campaign || {};
  const at = new Date().toISOString().slice(0, 16) + 'Z';

  const hist = readJson(HIST, { points: [] });
  const points = Array.isArray(hist.points) ? hist.points : [];
  const last = points[points.length - 1];
  const point = {
    at,
    total: Number(c.total) || 0,
    currentEmployees: Number(c.currentEmployees) || 0,
    formerEmployees: Number(c.formerEmployees) || 0,
    shareholders: Number(c.shareholders) || 0,
    supporters: Number(c.supporters) || 0,
    publicTotal: Number(snap.publicTotal) || 0,
    capturedPublic: Number(snap.capturedPublic) || 0,
  };

  // 抓取失败时 pull-jensen 会沿用仓库里那份旧镜像继续构建，
  // 那份数据可能已经很旧。过期或数值离奇暴跌都拒绝入库，否则时间线会被污染。
  const MAX_AGE_HOURS = 3;
  const fetchedAt = Number.isFinite(Date.parse(snap?.fetchedAt)) ? Date.parse(snap.fetchedAt) : 0;
  const ageHours = fetchedAt ? (Date.now() - fetchedAt) / 3600000 : Infinity;
  const stale = !fetchedAt || ageHours > MAX_AGE_HOURS;
  const crashed = Boolean(last && last.total > 0 && point.total < last.total * 0.9);

  if (stale) {
    console.warn(
      `[jensen-history] 镜像数据已过期（${fetchedAt ? ageHours.toFixed(1) + ' 小时前' : '缺少 fetchedAt'}），本次不记入时间线`
    );
  } else if (crashed) {
    console.warn(
      `[jensen-history] 总签名从 ${last.total} 跌到 ${point.total}（异常），疑似抓到残缺数据，本次不记入时间线`
    );
  }

  const skipPoint = stale || crashed;
  // 同一分钟重复运行不重复记
  if (!skipPoint && (!last || last.at !== point.at)) points.push(point);
  const trimmed = points.slice(-MAX_POINTS);
  writeFileSync(HIST, JSON.stringify({ source: 'https://standwithjensen.com', points: trimmed }), 'utf8');
  console.log(`[jensen-history] 统计时间线 ${trimmed.length} 条（最新 ${at}）`);

  // 每天一份整页快照
  if (!existsSync(SITE)) {
    console.warn('[jensen-history] 没有整页镜像，跳过快照');
    return;
  }
  mkdirSync(ARCHIVE, { recursive: true });
  // 按北京时间分日，避免 UTC 跨零点归错日期
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  if (skipPoint) {
    // 数据不可信时不要覆盖当天快照，否则存档也会被写进假数字
    console.warn(`[jensen-history] 跳过当日快照（数据不可信）`);
  } else {
    const page = freezeSnapshot(readFileSync(SITE, 'utf8'), snap);
    writeFileSync(join(ARCHIVE, `${day}.html`), page, 'utf8');
    console.log(`[jensen-history] 当日快照 archive/${day}.html`);
  }

  // 兼容旧快照：把尚未冻结数据的文件按当天最后一条统计回填一次。
  for (const f of readdirSync(ARCHIVE)) {
    if (!/^\d{4}-\d{2}-\d{2}\.html$/.test(f)) continue;
    const file = join(ARCHIVE, f);
    const html = readFileSync(file, 'utf8');
    if (html.includes('jensen-archive-data')) continue;
    const archiveDay = f.slice(0, 10);
    const dayPoint = trimmed
      .filter((p) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date(p.at)) === archiveDay)
      .at(-1);
    if (!dayPoint) continue;
    writeFileSync(file, freezeSnapshot(html, dayPoint), 'utf8');
    console.log(`[jensen-history] 回填旧快照 ${f}`);
  }

  const cutoff = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
  for (const f of readdirSync(ARCHIVE)) {
    if (!f.endsWith('.html')) continue;
    if (f.slice(0, 10) < cutoff) {
      rmSync(join(ARCHIVE, f), { force: true });
      console.log(`[jensen-history] 清理过期快照 ${f}`);
    }
  }
}

main();
