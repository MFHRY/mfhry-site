#!/usr/bin/env node
/**
 * 静态站点健康体检脚本（零外部依赖，纯 Node ESM）
 * 扫描 src 下全部 .astro 与 public/games 各游戏页（跳过 .bak 文件）
 * 检查项：
 *   1. <img> 缺少 alt 属性
 *   2. target="_blank" 缺少 rel="...noopener..."
 *   3. 游戏页缺少 viewport-fit=cover
 *   4. 同文件内重复的 id="..."
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function walk(dir, filter, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.name.includes('.bak')) continue;
    if (entry.isDirectory()) {
      walk(full, filter, out);
    } else if (filter(full, entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const astroFiles = walk(path.join(ROOT, 'src'), (f) => f.endsWith('.astro'));
const gameFiles = walk(path.join(ROOT, 'public', 'games'), (f, name) => {
  if (name !== 'index.html') return false;
  const rel = path.relative(path.join(ROOT, 'public', 'games'), f);
  return rel.split(path.sep).length === 2;
});
const musicFile = path.join(ROOT, 'public', 'music', 'index.html');
const extraFiles = fs.existsSync(musicFile) ? [musicFile] : [];

const allFiles = [...astroFiles, ...gameFiles, ...extraFiles];

function lineOf(text, idx) {
  let line = 1;
  for (let i = 0; i < idx; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function stripScriptsAndComments(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) => m.replace(/[^\n]/g, ' '));
}

const issues = [];

for (const file of allFiles) {
  const rel = path.relative(ROOT, file).replace(/\\/g, '/');
  const raw = fs.readFileSync(file, 'utf8');
  const isStandaloneHtml = file.endsWith('.html');
  const clean = stripScriptsAndComments(raw);

  // 1. <img> missing alt
  const imgRe = /<img\b[^>]*>/gi;
  let m;
  while ((m = imgRe.exec(clean)) !== null) {
    const tag = m[0];
    if (!/\balt\s*=/.test(tag) && !/\{\.\.\./.test(tag)) {
      issues.push({ rel, line: lineOf(clean, m.index), kind: 'img-alt', msg: '<img> 缺少 alt 属性' });
    }
  }

  // 2. target="_blank" without noopener
  const anchorRe = /<a\b[^>]*target\s*=\s*["']_blank["'][^>]*>/gi;
  while ((m = anchorRe.exec(clean)) !== null) {
    const tag = m[0];
    const relMatch = tag.match(/\brel\s*=\s*["']([^"']*)["']/i);
    if (!relMatch || !/\bnoopener\b/i.test(relMatch[1])) {
      issues.push({ rel, line: lineOf(clean, m.index), kind: 'noopener', msg: 'target="_blank" 缺少 rel="noopener"' });
    }
  }

  // 3. viewport-fit=cover on standalone HTML
  if (isStandaloneHtml) {
    if (!/viewport-fit\s*=\s*cover/i.test(raw)) {
      issues.push({ rel, line: 1, kind: 'viewport-fit', msg: '缺少 viewport-fit=cover' });
    }
  }

  // 4. Duplicate static id="..."
  const idMap = new Map();
  const idRe = /\bid\s*=\s*["']([^"'${}\s]+)["']/g;
  while ((m = idRe.exec(clean)) !== null) {
    const id = m[1];
    if (!idMap.has(id)) idMap.set(id, []);
    idMap.get(id).push(lineOf(clean, m.index));
  }
  for (const [id, lines] of idMap.entries()) {
    if (lines.length > 1) {
      issues.push({
        rel,
        line: lines[0],
        kind: 'dup-id',
        msg: `重复 id="${id}"（行 ${lines.join(', ')}）`,
      });
    }
  }
}

const byKind = issues.reduce((acc, it) => {
  acc[it.kind] = (acc[it.kind] || 0) + 1;
  return acc;
}, {});

console.log(`已扫描 ${allFiles.length} 个文件（Astro: ${astroFiles.length}，游戏: ${gameFiles.length}，音乐: ${extraFiles.length}）`);
if (issues.length === 0) {
  console.log('未发现问题。');
  process.exit(0);
}

console.log(`发现 ${issues.length} 个待检查项：`, byKind);
for (const it of issues) {
  console.log(`  [${it.kind}] ${it.rel}:${it.line} — ${it.msg}`);
}
process.exitCode = 1;
