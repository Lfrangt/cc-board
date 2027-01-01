// archive-expire.mjs 的改坏版：每个把一句规则改坏，archive-expire.test.mjs 必须变红。
// 用法：node test/archive-expire-mutants.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(HERE, '..', 'archive-expire.mjs'), 'utf8');
const TEST = path.join(HERE, 'archive-expire.test.mjs');

const MUTANTS = {
  'wrong-dir':        ['export const isOlder = (at, now, days) => now - (Number(at) || 0) > days * DAY_MS;', 'export const isOlder = (at, now, days) => now - (Number(at) || 0) < days * DAY_MS;'],
  'no-alive-gate':    ["  if (X.alive(sid)) return { ok: false, why: 'alive' };\n", ''],
  'no-mount-check':   ["  if (!mounted) return { ok: false, why: 'not-mounted' };\n", ''],
  'no-size-check':    ['    if (after.files !== before.files || after.bytes !== before.bytes) throw', '    if (false) throw'],
  'drop-on-fail':     ['    if (all) { r.drop.push(sid); r.moved++; } else r.kept++;', '    r.drop.push(sid); if (all) r.moved++;'],
  'follow-links':     ["    try { ls = X.lstatSync(p); }", "    try { ls = X.statSync(p); }"],
  'outside-ok':       ["    if (!under(root, real) || seg.length !== 2 ||", '    if (seg.length !== 2 ||'],
  'dir-outside-ok':   ["  if (!under(m, d)) return { ok: false, why: 'dir-outside' };\n", ''],
  'no-cold-drops':    ['  if (!coldOn(conf)) { r.hidden += plan.due.length; return r; }', '  if (!coldOn(conf)) { r.drop.push(...plan.due); return r; }'],
  'unmounted-drops-others': ['  if (!r.cold.ok) { r.kept = plan.due.length; r.hidden += r.kept; return r; }', "  if (!r.cold.ok) { r.drop.push(...plan.due.filter((s) => (items[s].provider || 'claude') !== 'claude')); r.kept = plan.due.length - r.drop.length; r.hidden += r.kept; return r; }"],
  'archiving-touched': ["    if (!it || it.state !== 'archived') continue;", '    if (!it) continue;'],
  'lost-expired':     ['    if (!it.lost && isOlder(', '    if (isOlder('],
  'overwrite-dst':    ["  try { X.lstatSync(dst); return { ok: false, why: 'dst-exists', bytes: 0, copied: false }; }", "  try { X.lstatSync(dst); X.rmSync(dst, { recursive: true, force: true }); }"],
  'half-kept':        ['    try { X.rmSync(part, { recursive: true, force: true }); } catch {}\n    return { ok: false, why: \'copy \'', '    return { ok: false, why: \'copy \''],
  // 12/13 返修（审稿 B–I）
  'no-budget':        ['    if (!full && tried > 0 && tried >= lim.items) full = true;', ''],
  'no-budget-bytes':  ['    if (tried > 0 && used + size > lim.bytes) {', '    if (false) {'],
  'budget-no-min-one': ['    if (tried > 0 && used + size > lim.bytes) {', '    if (used + size > lim.bytes) {'],
  'no-part':          ['  const part = dst + PART;', '  const part = dst;'],
  'no-stale-part':    ['  try { X.lstatSync(part); X.rmSync(part, { recursive: true, force: true }); }\n  catch (e) { if (!e || e.code !== \'ENOENT\') return { ok: false, why: \'part-stale \' + (e && e.code), bytes: 0, copied: false }; }\n', ''],
  'rename-overwrites': ["    if (taken) throw Object.assign(new Error('dst'), { code: 'DST-EXISTS' });\n", ''],
  'no-src-recheck':   ['  if (!again || again.files !== before.files || again.bytes !== before.bytes) {', '  if (false) {'],
  'no-dev-check':     ['    if (dev !== r.cold.dev) {', '    if (false) {'],
  'no-at-skip':       ['    if (!hasAt(it)) continue;', ''],
  'no-locate':        ['  if (!file && X.locate) {', '  if (false) {'],
  'cold-test-real-home': ['(sandbox && home && realHome && home !== realHome && ', '(sandbox && '],
  // 12/13 第三轮（审稿 R1、R2、S1）
  'precheck-counts':  ['    if (copied) { tried++; used += size; }', '    if (true) { tried++; used += size; }'],   // 预检失败也记名额
  'retry-no-moved':   ['!!(r && r.budget > 0 && r.moved > 0)', '!!(r && r.budget > 0)'],   // 续跑不看这一轮挪成没有
  'full-still-gates': ['    if (full) { r.kept++; r.budget++; continue; }', "    if (full) { gateRecord(sid, it, X, projDir); r.kept++; r.budget++; r.notes.push(`${sid.slice(0, 8)} budget`); continue; }"],   // 名额用完照样逐条过闸、记日志
  'line-no-budget':   [' kept=${r.kept} budget=${r.budget || 0}`', ' kept=${r.kept}`'],
  'cold-line-no-why': ['cold-unmounted ${mount} why=${why || \'\'}', 'cold-unmounted ${mount}'],
};

const dir = fs.mkdtempSync(os.tmpdir() + '/archive-expire-mut-');
let caught = 0, n = 0; const missed = [], broken = [];
try {
  for (const [name, [from, to]] of Object.entries(MUTANTS)) {
    n++;
    if (SRC.split(from).length !== 2) { broken.push(name); console.log(`  ?? ${name}：原文在 archive-expire.mjs 里不是正好出现一次`); continue; }
    const file = path.join(dir, name + '.mjs');
    fs.writeFileSync(file, SRC.replace(from, () => to));
    const r = spawnSync(process.execPath, [TEST, file], { encoding: 'utf8', timeout: 60000 });
    const reds = (r.stdout || '').split('\n').filter((l) => l.startsWith('  红 '));
    if (r.status !== 0) { caught++; console.log(`  抓到 ${name}（退出 ${r.status}，${reds.length} 条红${reds[0] ? '：' + reds[0].slice(4, 60) : ''}）`); }
    else { missed.push(name); console.log(`  没抓到 ${name}`); }
  }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
if (broken.length) console.log('原文对不上：' + broken.join('、'));
if (missed.length) console.log('没抓到：' + missed.join('、'));
console.log(`archive-expire 改坏版：抓到 ${caught} / ${n}`);
process.exit(caught === n ? 0 : 1);
