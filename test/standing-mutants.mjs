// standing.mjs 的改坏版：每个把一句规则改坏，standing.test.mjs 必须变红。
// 用法：node test/standing-mutants.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', 'standing.mjs'), 'utf8');
const TEST = path.join(HERE, 'standing.test.mjs');

const MUTANTS = {
  'unreadable-ok':      ["catch (e) { return { ok: false, err: `岗位「${role}」的名单文件 ${file} 读不了", "catch (e) { continue; return { ok: false, err: `岗位「${role}」的名单文件 ${file} 读不了"],
  'no-ids-ok':          ["if (!ids.length) return { ok: false,", "if (false) return { ok: false,"],
  'no-lowercase':       [".map((x) => x.toLowerCase()))];", ".map((x) => x))];"],
  'every-0ms':          ['export const MISSING_EVERY_MS = 24 * 3600000;', 'export const MISSING_EVERY_MS = 0;'],
  'empty-memo-silent':  ["  if (!r || !r.ok) return out;\n", "  if (!r || !r.ok) return out;\n  if (!memo.size) { memo.set('', now); return out; }\n"],
  'role-always-null':   ["  if (!r || !r.ok) return null;\n", "  return null;\n"],
  'role-name-loose':    ['export const ROLE_RE = /^[\\p{L}\\p{N}_.:-]{1,40}$/u;', 'export const ROLE_RE = /^/u;'],
  'no-64k-limit':       ['export const HEAD_MAX = 65536;', 'export const HEAD_MAX = Infinity;'],
  'path-loose':         ['const PATH_RE = /^(?:~\\/|\\/)./;', 'const PATH_RE = /./;'],
  'not-object-ok':      ["if (!v || typeof v !== 'object' || Array.isArray(v)) return { standing: {}, bad: 1 };", "if (!v || typeof v !== 'object') return { standing: {}, bad: 1 };"],
  'live-ignored':       ['    if (live.has(id)) continue;\n', ''],
  'role-case-strict':   ["const id = String(sid || '').toLowerCase();", "const id = String(sid || '');"],
  'no-tilde':           ["file.replace(/^~(?=\\/)/, home)", 'file'],
  'hold-0ms':           ['export const PRESENT_HOLD_MS = 10000;', 'export const PRESENT_HOLD_MS = 0;'],
  'ignore-t0':          ['  if (now - t0 < holdMs) return new Set([...live, ...ids]);\n', ''],
  'config-bad-ok':      ['  if (bad > 0) return { ok: false,', '  if (false) return { ok: false,'],
  'gone-not-recorded':  ['    else if (!seen.has(id)) seen.set(id, now);\n', ''],
  'gone-reset-each-tick': ['    else if (!seen.has(id)) seen.set(id, now);\n', '    else seen.set(id, now);\n'],
  'back-not-cleared':   ['    if (live.has(id)) seen.delete(id);\n', '    if (live.has(id)) {}\n'],
  'seen-not-pruned':    ['  for (const id of seen.keys()) if (!want.has(id)) seen.delete(id);\n', ''],
  'stale-held':         ['  for (const [id, t] of seen) if (now - t < holdMs) out.add(id);\n', '  for (const [id] of seen) out.add(id);\n'],
  // 退回旧写法：seen 记最近一次在墙上的时间，过期整体丢掉
  'last-seen-revert':   ['  for (const id of ids) {\n    if (live.has(id)) seen.delete(id);\n    else if (!seen.has(id)) seen.set(id, now);\n  }\n  if (now - t0 < holdMs) return new Set([...live, ...ids]);\n  const out = new Set(live);\n  for (const [id, t] of seen) if (now - t < holdMs) out.add(id);\n  return out;\n',
                         '  for (const id of ids) if (live.has(id)) seen.set(id, now);\n  for (const [id, t] of seen) if (now - t >= holdMs) seen.delete(id);\n  if (now - t0 < holdMs) return new Set([...live, ...ids]);\n  return new Set([...live, ...seen.keys()]);\n'],
};

const dir = fs.mkdtempSync(os.tmpdir() + '/standing-mut-');
let caught = 0, n = 0; const missed = [], broken = [];
try {
  for (const [name, [from, to]] of Object.entries(MUTANTS)) {
    n++;
    if (SRC.split(from).length !== 2) { broken.push(name); console.log(`  ?? ${name}：原文在 standing.mjs 里不是正好出现一次`); continue; }
    const file = path.join(dir, name + '.mjs');
    fs.writeFileSync(file, SRC.replace(from, () => to));
    const r = spawnSync(process.execPath, [TEST, file], { encoding: 'utf8', timeout: 30000 });
    const reds = (r.stdout || '').split('\n').filter((l) => l.startsWith('  红 '));
    if (r.status !== 0) { caught++; console.log(`  抓到 ${name}（退出 ${r.status}，${reds.length} 条红${reds[0] ? '：' + reds[0].slice(4, 60) : ''}）`); }
    else { missed.push(name); console.log(`  没抓到 ${name}`); }
  }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
if (broken.length) console.log('原文对不上：' + broken.join('、'));
if (missed.length) console.log('没抓到：' + missed.join('、'));
console.log(`standing 改坏版：抓到 ${caught} / ${n}`);
process.exit(caught === n ? 0 : 1);
