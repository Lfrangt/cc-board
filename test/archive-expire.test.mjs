// archive-expire.mjs 的已知答案测试：纯函数 + os.tmpdir() 下的临时目录真挪文件（故障注入：EXDEV、拷一半）。不碰真主目录、真冷盘、数据目录。
// 用法：node test/archive-expire.test.mjs [archive-expire.mjs 的路径]（改坏版 archive-expire-mutants.mjs 传改坏的那份）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOD = path.resolve(process.argv[2] || path.join(HERE, '..', 'archive-expire.mjs'));
const A = await import(pathToFileURL(MOD).href);
const { parseArchiveConf, isOlder, archiveShown, planExpire, coldReady, gateRecord, coldTarget, moveVerified, runExpire, expireLine, DAY_MS, BUDGET_ITEMS, BUDGET_BYTES } = A;
// 老版本没有这两个：给个占位，断言照常变红，不在中途抛错
const coldLine = A.coldLine || (() => '(没有 coldLine)'), coldTestPath = A.coldTestPath || (() => '(没有 coldTestPath)');
const shouldRetry = A.shouldRetry || (() => '(没有 shouldRetry)'), budgetLine = A.budgetLine || (() => '(没有 budgetLine)');
// 接线那几条读源码（服务和 state.test 这里不跑）；AE_SERVER / AE_STATE_TEST 可指到别的版本（核红阶段用）
const SERVER_SRC = fs.readFileSync(process.env.AE_SERVER || path.join(HERE, '..', 'server.mjs'), 'utf8');
const STATE_SRC = fs.readFileSync(process.env.AE_STATE_TEST || path.join(HERE, 'state.test.mjs'), 'utf8');

let pass = 0, red = 0;
const ok = (c, msg, info) => { if (c) pass++; else { red++; console.log('  红 ' + msg + (info !== undefined ? '  ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); } };
const safe = (f) => { try { return f(); } catch (e) { return { threw: String(e && e.message) }; } };

const NOW = Date.now();
const ago = (d) => NOW - d * DAY_MS;
const ym = (t) => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
const SID = (tag) => ('ae' + tag).padEnd(8, '0').slice(0, 8) + '-0000-4000-8000-000000000001';

// ── 纯函数 ──
{
  const c0 = parseArchiveConf({});
  ok(c0.keepDays === 0 && !c0.coldDir && !c0.coldMount && c0.errors.length === 0, '不写三个键：功能关、冷盘关、不报错', c0);
  const c1 = parseArchiveConf({ archiveKeepDays: 3, archiveColdDir: '/Volumes/Cold/冷归档/cc-board-archive', archiveColdMount: '/Volumes/Cold' });
  ok(c1.keepDays === 3 && c1.coldDir === '/Volumes/Cold/冷归档/cc-board-archive' && c1.coldMount === '/Volumes/Cold' && !c1.errors.length, '三个键都写对：照收', c1);
  const bad = [0, -1, 3.5, '3', 366, null].map((v) => parseArchiveConf({ archiveKeepDays: v }));
  ok(bad.every((c) => c.keepDays === 0 && c.errors.length === 1), 'archiveKeepDays 写错（0、负数、小数、字符串、366、null）：功能关、记一条错', bad.map((c) => c.keepDays));
  const half = parseArchiveConf({ archiveKeepDays: 3, archiveColdDir: '/Volumes/Cold/x' });
  ok(half.keepDays === 3 && !half.coldDir && !half.coldMount && half.errors.length === 1, '只写 archiveColdDir 不写 mount：冷盘关、记一条错', half);
  const rel = parseArchiveConf({ archiveColdDir: 'T7/x', archiveColdMount: 'T7' });
  ok(!rel.coldDir && rel.errors.length === 1, '冷盘写成相对路径：冷盘关', rel);
  const tl = parseArchiveConf({ archiveColdDir: '~/cold/a', archiveColdMount: '~/cold' }, '/Users/Shared/x');
  ok(tl.coldDir === '/Users/Shared/x/cold/a' && tl.coldMount === '/Users/Shared/x/cold', '~/ 开头按主目录展开', tl);
  ok(!isOlder(ago(2), NOW, 3) && isOlder(ago(5), NOW, 3) && isOlder(ago(9), NOW, 8) && !isOlder(ago(7.9), NOW, 8), 'isOlder：2 天不算满 3 天、5 天算；9 天满 8 天、7.9 天不满');
  const K = { keepDays: 3 };
  ok(archiveShown({ state: 'archived', archivedAt: ago(2) }, NOW, K) && !archiveShown({ state: 'archived', archivedAt: ago(5) }, NOW, K), '列表：归档 2 天的显示，5 天的不显示');
  ok(archiveShown({ state: 'archived', archivedAt: ago(20) }, NOW, { keepDays: 0 }) && archiveShown({ state: 'archived', archivedAt: ago(20) }, NOW, parseArchiveConf({})), '没设 archiveKeepDays：20 天的照样显示');
  ok(archiveShown({ state: 'archiving', archivedAt: ago(10) }, NOW, K) && archiveShown({ state: 'restoring', archivedAt: ago(10) }, NOW, K), '归档中 / 接回中的不藏');
  const items = {
    [SID('d2')]: { sid: SID('d2'), state: 'archived', archivedAt: ago(2) }, [SID('d5')]: { sid: SID('d5'), state: 'archived', archivedAt: ago(5) },
    [SID('d9')]: { sid: SID('d9'), state: 'archived', archivedAt: ago(9) }, [SID('ing')]: { sid: SID('ing'), state: 'archiving', archivedAt: ago(9) },
    [SID('res')]: { sid: SID('res'), state: 'restoring', archivedAt: ago(9) }, [SID('lost')]: { sid: SID('lost'), state: 'archived', lost: true, archivedAt: ago(9) },
  };
  const p = planExpire(items, NOW, K);
  ok(JSON.stringify(p.due) === JSON.stringify([SID('d9')]) && JSON.stringify(p.hidden.sort()) === JSON.stringify([SID('d5'), SID('lost')].sort()), 'planExpire：只有 9 天的 archived 到期；5 天的藏；归档中 / 接回中的不动；进程退出的卡不到期', p);
  ok(planExpire(items, NOW, { keepDays: 0 }).due.length === 0 && planExpire(items, NOW, null).hidden.length === 0, 'planExpire：没设 keepDays 什么都不算');
  ok(planExpire({ x: { state: 'archived', archivedAt: ago(9) } }, NOW, { keepDays: 10 }).due.length === 0, 'keepDays 比 8 天长：到 keepDays 才到期（不先删条目后藏）');
  const at = new Date(2026, 10, 15, 12).getTime();
  ok(coldTarget({ coldDir: '/c/arch' }, '-Users-x-work', at) === '/c/arch/2026-11/-Users-x-work', 'coldTarget：<coldDir>/<归档那月 YYYY-MM>/<项目目录名>', coldTarget({ coldDir: '/c/arch' }, '-Users-x-work', at));
  ok(expireLine({ hidden: 2, drop: [1, 2, 3], moved: 1, movedBytes: 99, kept: 4, budget: 2 }) === 'archive-expire hidden=2 dropped=3 moved=1 movedBytes=99 kept=4 budget=2', '日志行格式（末尾 budget=N，前面的字段和顺序不变）');
}

// ── 临时目录 ──
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'archive-expire-test-')));
let n = 0;
function world() {
  const w = path.join(ROOT, 'w' + (++n));
  const home = path.join(w, 'home'), projDir = path.join(home, '.claude', 'projects'), pname = '-Users-x-work', pdir = path.join(projDir, pname);
  const mount = path.join(w, 'T7'), coldDir = path.join(mount, '冷归档', 'cc-board-archive');
  fs.mkdirSync(pdir, { recursive: true }); fs.mkdirSync(mount, { recursive: true });
  const conf = { keepDays: 3, coldDir, coldMount: mount };
  const items = {};
  const add = (tag, days, opt = {}) => {
    const sid = SID(tag), file = path.join(pdir, sid + '.jsonl');
    if (opt.file !== false) fs.writeFileSync(file, ('{"type":"user","n":"' + tag + '"}\n').repeat(opt.lines || 5));
    if (opt.side) { fs.mkdirSync(path.join(pdir, sid, 'subagents'), { recursive: true }); fs.writeFileSync(path.join(pdir, sid, 'subagents', 'a.jsonl'), 'sub-' + tag + '\n'); fs.writeFileSync(path.join(pdir, sid, 'tool.txt'), 'tool-' + tag); }
    items[sid] = { sid, provider: opt.provider || 'claude', state: opt.state || 'archived', archivedAt: ago(days), file: opt.recFile || file, title: tag };
    return { sid, file, side: path.join(pdir, sid), cold: (f) => path.join(coldDir, ym(ago(days)), pname, f) };
  };
  return { w, home, projDir, pdir, pname, mount, coldDir, conf, items, add };
}
const mountedIo = (W, extra = {}) => ({ alive: () => false, mounted: (m) => m === W.mount, ...extra });
const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const readOr = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
// 跨盘：原件 → 冷盘的 rename 报 EXDEV；冷盘里 .ccb-part → 正式名字是同一块盘，照常 rename
const EXDEV = (io = {}) => ({ ...io, renameSync: (s, d) => { if (s === d + '.ccb-part') return fs.renameSync(s, d); throw Object.assign(new Error('cross-device'), { code: 'EXDEV' }); } });
const partsUnder = (dir) => { const out = []; const walk = (p) => { let ents = []; try { ents = fs.readdirSync(p, { withFileTypes: true }); } catch { return; } for (const e of ents) { if (e.name.endsWith('.ccb-part')) out.push(path.join(p, e.name)); if (e.isDirectory()) walk(path.join(p, e.name)); } }; walk(dir); return out; };

try {
  // 1. 已知答案：2 天在、5 天藏、9 天挪冷盘（文件 + <sid>/）
  {
    const W = world();
    const d2 = W.add('d2', 2, { side: true }), d5 = W.add('d5', 5, { side: true }), d9 = W.add('d9', 9, { side: true });
    const bytes = fs.statSync(d9.file).size + fs.statSync(path.join(d9.side, 'subagents', 'a.jsonl')).size + fs.statSync(path.join(d9.side, 'tool.txt')).size;
    const body = fs.readFileSync(d9.file, 'utf8');
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W), projDir: W.projDir }));
    ok(exists(d2.file) && exists(d2.side), '归档 2 天的：记录和 <sid>/ 都在');
    ok(exists(d5.file) && exists(d5.side) && !(r.drop || []).includes(d5.sid), '归档 5 天的：记录在、条目不删（不显示，能接回）', r);
    ok(!exists(d9.file) && !exists(d9.side) && fs.readFileSync(d9.cold(d9.sid + '.jsonl'), 'utf8') === body && fs.readFileSync(d9.cold(path.join(d9.sid, 'subagents', 'a.jsonl')), 'utf8') === 'sub-d9\n',
      '归档 9 天的：.jsonl 和 <sid>/ 挪到 <coldDir>/<YYYY-MM>/<项目目录名>/，原处没了、内容一字不差', { cold: d9.cold('') });
    ok(JSON.stringify(r.drop) === JSON.stringify([d9.sid]) && r.moved === 1 && r.movedBytes === bytes && r.kept === 0 && r.hidden === 1, '9 天的条目要删（drop），moved=1、movedBytes 对、kept=0、hidden=1', r);
    ok(expireLine(r) === `archive-expire hidden=1 dropped=1 moved=1 movedBytes=${bytes} kept=0 budget=0`, '这一轮的日志行', r && r.drop ? expireLine(r) : r);
  }
  // 2. 9 天但还活着的不挪
  {
    const W = world(); const x = W.add('alive', 9, { side: true });
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W, { alive: (s) => s === x.sid }), projDir: W.projDir }));
    ok(exists(x.file) && exists(x.side) && r.drop.length === 0 && r.kept === 1 && r.notes.some((l) => l.includes('alive')), '9 天但 sidAlive：不挪、条目留着、kept=1、记原因', r);
    const r2 = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: { mounted: (m) => m === W.mount }, projDir: W.projDir }));
    ok(exists(x.file) && r2.drop.length === 0, '没交 alive：当活着，不挪', r2);
  }
  // 3. it.file 是链接；真路径不在 projects 下；<sid>/ 是链接
  {
    const W = world();
    const outside = path.join(W.w, 'elsewhere'); fs.mkdirSync(outside, { recursive: true });
    const L = W.add('link', 9, { file: false }); const tgt = path.join(outside, 'real.jsonl'); fs.writeFileSync(tgt, 'keep me'); fs.symlinkSync(tgt, L.file);
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W), projDir: W.projDir }));
    ok(fs.lstatSync(L.file).isSymbolicLink() && fs.readFileSync(tgt, 'utf8') === 'keep me' && r.drop.length === 0 && r.kept === 1, 'it.file 是链接：不挪、链接和它指的文件都在、条目留着', r);
  }
  {
    const W = world();
    const outProj = path.join(W.w, 'outproj'); fs.mkdirSync(outProj, { recursive: true });
    fs.symlinkSync(outProj, path.join(W.projDir, '-linked'));
    const sid = SID('out'), file = path.join(W.projDir, '-linked', sid + '.jsonl'); fs.writeFileSync(file, 'outside');
    W.items[sid] = { sid, provider: 'claude', state: 'archived', archivedAt: ago(9), file };
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W), projDir: W.projDir }));
    ok(fs.readFileSync(path.join(outProj, sid + '.jsonl'), 'utf8') === 'outside' && r.drop.length === 0 && r.notes.some((l) => l.includes('outside')), '真路径不在 ~/.claude/projects 下（项目目录是链接）：不挪、条目留着', r);
  }
  {
    const W = world(); const other = path.join(W.projDir, '-other'); fs.mkdirSync(other);
    const L = W.add('lnin', 9, { file: false }); const tgt = path.join(other, L.sid + '.jsonl'); fs.writeFileSync(tgt, 'other copy'); fs.symlinkSync(tgt, L.file);
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W), projDir: W.projDir }));
    ok(exists(L.file) && fs.lstatSync(L.file).isSymbolicLink() && readOr(tgt) === 'other copy' && r.drop.length === 0 && r.notes.some((l) => l.includes('link')), 'it.file 是链接、指向 projects 里另一个项目下的同名文件：照样不挪（不跟链接）', r);
  }
  {
    const W = world(); fs.symlinkSync(path.dirname(W.projDir), path.join(W.projDir, '-up'));
    const sid = SID('up'), file = path.join(W.projDir, '-up', sid + '.jsonl'), real = path.join(path.dirname(W.projDir), sid + '.jsonl'); fs.writeFileSync(real, 'one level up');
    W.items[sid] = { sid, provider: 'claude', state: 'archived', archivedAt: ago(9), file };
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W), projDir: W.projDir }));
    ok(readOr(real) === 'one level up' && r.drop.length === 0 && r.notes.some((l) => l.includes('outside')), '项目目录是指向 ~/.claude 的链接（真路径在 projects 上一层、只差两段）：不挪', r);
  }
  {
    const W = world(); const x = W.add('sidel', 9);
    const sideReal = path.join(W.w, 'side-real'); fs.mkdirSync(sideReal); fs.writeFileSync(path.join(sideReal, 'a'), 'x'); fs.symlinkSync(sideReal, x.side);
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W), projDir: W.projDir }));
    ok(exists(x.file) && fs.lstatSync(x.side).isSymbolicLink() && exists(path.join(sideReal, 'a')) && r.drop.length === 0, '<sid>/ 是链接：整条不挪（.jsonl 也不动）、条目留着', r);
  }
  {
    const W = world(); const sid = 'ae../../x'; const file = path.join(W.pdir, 'zz.jsonl'); fs.writeFileSync(file, 'z');
    W.items[sid] = { sid, provider: 'claude', state: 'archived', archivedAt: ago(9), file };
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W), projDir: W.projDir }));
    ok(exists(file) && r.drop.length === 0 && r.kept === 1, '会话号过不了 SID_RE：不挪、条目留着', r);
  }
  // 4. droid / codex / antigravity：条目删、记录不碰；archiving / restoring 不动
  {
    const W = world();
    const recs = ['droid', 'codex', 'antigravity'].map((p) => { const f = path.join(W.w, p + '.jsonl'); fs.writeFileSync(f, p); const sid = SID(p.slice(0, 4)); W.items[sid] = { sid, provider: p, state: 'archived', archivedAt: ago(9), file: f }; return { sid, f, p }; });
    const ing = W.add('ing', 9, { state: 'archiving' }), res = W.add('res', 9, { state: 'restoring' });
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W), projDir: W.projDir }));
    ok(recs.every((x) => r.drop.includes(x.sid) && fs.readFileSync(x.f, 'utf8') === x.p) && r.moved === 0, 'Droid / Codex / Antigravity 9 天：条目删、记录文件一个字没动', r);
    ok(exists(ing.file) && exists(res.file) && !r.drop.includes(ing.sid) && !r.drop.includes(res.sid), '归档中 / 接回中的 9 天：不动', r);
  }
  // 5. 不设两个冷盘键；不设 archiveKeepDays
  {
    const W = world(); const x = W.add('nocold', 9, { side: true }); W.add('dr', 9, { provider: 'droid' });
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: { keepDays: 3, coldDir: '', coldMount: '' }, io: mountedIo(W), projDir: W.projDir }));
    ok(exists(x.file) && exists(x.side) && r.drop.length === 0 && r.moved === 0 && r.kept === 0 && r.hidden === 2 && !exists(W.coldDir), '不设两个冷盘键：满 8 天也不动记录、条目全留着（Droid 的也留）、只藏', r);
    const r2 = safe(() => runExpire({ items: W.items, now: NOW, conf: parseArchiveConf({ archiveColdDir: W.coldDir, archiveColdMount: W.mount }), io: mountedIo(W), projDir: W.projDir }));
    ok(exists(x.file) && r2.drop.length === 0 && r2.hidden === 0 && r2.moved === 0, '没设 archiveKeepDays：什么都不变（不藏、不挪、不删）', r2);
  }
  // 6. 冷盘没挂：同名普通目录（dev 和上一层相同）；mount 不在；coldDir 不在 mount 下面
  {
    const W = world(); const x = W.add('unm', 9, { side: true }); const d = W.add('dr', 9, { provider: 'droid' });
    const cr = coldReady(W.conf, { alive: () => false });
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: { alive: () => false }, projDir: W.projDir }));
    ok(cr.ok === false && cr.why === 'not-mounted', '冷盘是主盘上一个普通目录（dev 和上一层相同）：判成没挂', cr);
    ok(exists(x.file) && exists(x.side) && r.drop.length === 0 && r.kept === 2 && r.cold && r.cold.why === 'not-mounted' && !exists(W.coldDir), '冷盘没挂：一条记录都不动、满 8 天的条目全留着（Droid 的也留）、kept=2、coldDir 没建', r);
    const W2 = world(); W2.add('nom', 9); fs.rmSync(W2.mount, { recursive: true });
    const r2 = safe(() => runExpire({ items: W2.items, now: NOW, conf: W2.conf, io: mountedIo(W2), projDir: W2.projDir }));
    ok(r2.cold && r2.cold.why === 'missing' && !exists(W2.mount) && r2.kept === 1, 'mount 不在：不挪、不建 mount 本身', r2);
    const W3 = world(); const f3 = path.join(W3.mount, 'f'); fs.rmSync(W3.mount, { recursive: true }); fs.writeFileSync(W3.mount, 'not a dir');
    ok(coldReady(W3.conf, { mounted: () => true }).why === 'not-dir', 'mount 是个文件：当没挂', f3);
    const W4 = world(); const x4 = W4.add('outd', 9); const conf4 = { ...W4.conf, coldDir: path.join(W4.w, 'not-under', 'arch') };
    const r4 = safe(() => runExpire({ items: W4.items, now: NOW, conf: conf4, io: mountedIo(W4), projDir: W4.projDir }));
    ok(exists(x4.file) && r4.drop.length === 0 && r4.cold && r4.cold.why === 'dir-outside' && !exists(conf4.coldDir), 'archiveColdDir 不在 archiveColdMount 下面：当没挂，不动记录', r4);
    ok(coldReady({ ...W4.conf, coldDir: W4.mount }, mountedIo(W4)).why === 'dir-outside', 'archiveColdDir 就是 mount 本身：当没挂');
    const W5 = world(); const x5 = W5.add('lnk', 9); fs.symlinkSync(path.join(W5.w), path.join(W5.mount, '冷归档'));
    const r5 = safe(() => runExpire({ items: W5.items, now: NOW, conf: W5.conf, io: mountedIo(W5), projDir: W5.projDir }));
    ok(exists(x5.file) && r5.drop.length === 0 && r5.cold && r5.cold.why === 'dir-outside', 'coldDir 经链接指到冷盘外面：当没挂', r5);
  }
  // 7. 跨盘（EXDEV）：拷、核、删原件
  {
    const W = world(); const x = W.add('xdev', 9, { side: true, lines: 50 }); const body = fs.readFileSync(x.file, 'utf8');
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W, EXDEV()), projDir: W.projDir }));
    ok(!exists(x.file) && !exists(x.side) && fs.readFileSync(x.cold(x.sid + '.jsonl'), 'utf8') === body && fs.readFileSync(x.cold(path.join(x.sid, 'tool.txt')), 'utf8') === 'tool-xdev' && r.drop.includes(x.sid) && r.moved === 1,
      '跨盘 rename 报 EXDEV：拷过去、核对上了才删原件、条目删', r);
  }
  // 8. 拷到一半大小对不上：原件在、半份删掉、条目留着、记一行
  {
    const W = world(); const x = W.add('half', 9, { lines: 50 }); const body = fs.readFileSync(x.file, 'utf8');
    const halfCopy = (s, d) => { const b = fs.readFileSync(s); fs.writeFileSync(d, b.subarray(0, b.length >> 1)); };
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W, EXDEV({ copyFileSync: halfCopy })), projDir: W.projDir }));
    ok(readOr(x.file) === body && !exists(x.cold(x.sid + '.jsonl')) && r.drop.length === 0 && r.kept === 1 && r.notes.length === 1 && /MISMATCH/.test(r.notes[0]), '文件拷一半（大小对不上）：原件一字不差、拷了一半的删掉、条目留着、这一轮记一行', r);
  }
  {
    const W = world(); const x = W.add('hdir', 9, { side: true });
    const cpHalf = (s, d, o) => { fs.cpSync(s, d, o); fs.rmSync(path.join(d, 'tool.txt')); };
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W, { renameSync: (s, d) => { if (s === x.side) throw Object.assign(new Error('x'), { code: 'EXDEV' }); fs.renameSync(s, d); }, cpSync: cpHalf }), projDir: W.projDir }));
    ok(exists(path.join(x.side, 'tool.txt')) && exists(path.join(x.side, 'subagents', 'a.jsonl')) && !exists(x.cold(x.sid)) && r.drop.length === 0 && r.kept === 1, '<sid>/ 拷过去少一个文件：原目录完整、拷了一半的目录删掉、条目留着', r);
    const r2 = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W), projDir: W.projDir }));
    ok(!exists(x.side) && exists(x.cold(path.join(x.sid, 'tool.txt'))) && exists(x.cold(x.sid + '.jsonl')) && r2.drop.includes(x.sid), '下一轮：.jsonl 上一轮已挪走、只剩 <sid>/，这一轮把它挪完、条目删', r2);
  }
  // 9. 记录本来就不在 → 条目删；冷盘那边已经有同名的 → 不盖
  {
    const W = world(); const x = W.add('gone', 9, { file: false });
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W), projDir: W.projDir }));
    ok(r.drop.includes(x.sid) && r.moved === 0 && r.kept === 0, '记录本来就不在：条目删、moved=0', r);
    const W2 = world(); const y = W2.add('dup', 9); fs.mkdirSync(path.dirname(y.cold(y.sid + '.jsonl')), { recursive: true }); fs.writeFileSync(y.cold(y.sid + '.jsonl'), 'older copy');
    const r2 = safe(() => runExpire({ items: W2.items, now: NOW, conf: W2.conf, io: mountedIo(W2), projDir: W2.projDir }));
    ok(exists(y.file) && fs.readFileSync(y.cold(y.sid + '.jsonl'), 'utf8') === 'older copy' && r2.drop.length === 0 && r2.kept === 1, '冷盘那边已有同名文件：不盖、原件不动、条目留着', r2);
  }
  // 10. moveVerified / gateRecord 单独
  {
    const W = world(); const x = W.add('mv', 1, { side: true });
    const g = gateRecord(x.sid, W.items[x.sid], { alive: () => false }, W.projDir);
    ok(g.ok && !g.gone && g.proj === W.pname && g.parts.length === 2, 'gateRecord：普通文件 + 真目录、在 projects/<项目>/ 下 → 能挪，项目目录名对', g);
    const dst = path.join(W.w, 'mv-dst.jsonl'), size = fs.statSync(x.file).size;
    const m = moveVerified(x.file, dst, EXDEV());
    ok(m.ok && m.how === 'copy' && m.bytes === size && !exists(x.file) && fs.statSync(dst).size === size, 'moveVerified：EXDEV 走拷贝、字节数对、原件删', m);
  }
  // ── 12/13 返修（审稿 B–J）──
  // B. 一轮上限：最多 N 条 / N 字节，先到先算；每轮至少挪 1 条；超出的 kept、原因 budget、条目留着
  {
    ok(BUDGET_ITEMS === 50 && BUDGET_BYTES === 200 * 1024 * 1024, 'B 一轮上限的常量：50 条、200 MB', { BUDGET_ITEMS, BUDGET_BYTES });
    const W = world(); const xs = ['b1', 'b2', 'b3'].map((t) => W.add(t, 9));
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W), projDir: W.projDir, budget: { items: 2 } }));
    ok(r.moved === 2 && r.kept === 1 && r.budget === 1 && r.drop.length === 2 && !r.drop.includes(xs[2].sid) && exists(xs[2].file),
      'B 上限 2 条：挪 2 条，第 3 条 kept、记 budget、记录和条目都留着', r);
    const W2 = world(); const ys = ['c1', 'c2'].map((t) => W2.add(t, 9, { side: true, lines: 40 }));
    const r2 = safe(() => runExpire({ items: W2.items, now: NOW, conf: W2.conf, io: mountedIo(W2), projDir: W2.projDir, budget: { bytes: 10 } }));
    ok(r2.moved === 1 && r2.budget === 1 && !exists(ys[0].file) && exists(ys[1].file) && exists(ys[1].side) && r2.drop.length === 1, 'B 单条比字节上限还大：照挪这 1 条（每轮至少 1 条），下一条 budget', r2);
    const r3 = safe(() => runExpire({ items: W2.items, now: NOW, conf: W2.conf, io: mountedIo(W2), projDir: W2.projDir }));
    ok(r3.budget === 0 && r3.drop.includes(ys[1].sid) && !exists(ys[1].file), 'B 下一轮（默认上限）把留下的挪完、budget=0', r3);
    ok(/purgeDeleted\(false\);\s*setTimeout\(expireArchive, EXPIRE_DELAY_MS\)/.test(SERVER_SRC) && /EXPIRE_DELAY_MS = [^\n]*\|\| 60_000;/.test(SERVER_SRC),
      'B 接线：启动时过期那一轮挪到 setTimeout(…, 60_000)，不在 listen 回调里同步跑');
    ok(/if \(shouldRetry\(r\) && !expireRetry\) \{ expireRetry = setTimeout\(/.test(SERVER_SRC) && /EXPIRE_RETRY_MS = [^\n]*\|\| 5 \* 60_000;/.test(SERVER_SRC),
      'B 接线：有 budget 留下的 5 分钟后再跑一轮过期');
  }
  // C. 先写 .ccb-part、核过再改名；上一轮被杀留下的 .ccb-part 先删掉
  {
    const W = world(); const x = W.add('part', 9, { lines: 50 }); const body = fs.readFileSync(x.file, 'utf8');
    fs.mkdirSync(x.cold(''), { recursive: true }); fs.writeFileSync(x.cold(x.sid + '.jsonl.ccb-part'), body.slice(0, 30));
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W, EXDEV()), projDir: W.projDir }));
    ok(r.moved === 1 && r.drop.includes(x.sid) && readOr(x.cold(x.sid + '.jsonl')) === body && !exists(x.file) && partsUnder(W.coldDir).length === 0,
      'C 冷盘里留着上一轮被杀的 .ccb-part：这一轮先删掉它、挪成，冷盘里不留 .ccb-part', { r, parts: partsUnder(W.coldDir) });
    const W2 = world(); const y = W2.add('pdst', 9, { lines: 20 }); const seen = [];
    const rec = (s, d, m) => { seen.push(d); fs.copyFileSync(s, d, m); };
    const r2 = safe(() => runExpire({ items: W2.items, now: NOW, conf: W2.conf, io: mountedIo(W2, EXDEV({ copyFileSync: rec })), projDir: W2.projDir }));
    ok(r2.moved === 1 && seen.length === 1 && seen[0] === y.cold(y.sid + '.jsonl') + '.ccb-part', 'C 跨盘拷贝写的是 dst + .ccb-part，不直接写 dst', { seen });
    const W3 = world(); const z = W3.add('race', 9, { lines: 20 }); const zb = fs.readFileSync(z.file, 'utf8');
    const racer = (s, d, m) => { fs.copyFileSync(s, d, m); fs.writeFileSync(z.cold(z.sid + '.jsonl'), 'someone else'); };
    const r3 = safe(() => runExpire({ items: W3.items, now: NOW, conf: W3.conf, io: mountedIo(W3, EXDEV({ copyFileSync: racer })), projDir: W3.projDir }));
    ok(r3.moved === 0 && r3.kept === 1 && readOr(z.file) === zb && readOr(z.cold(z.sid + '.jsonl')) === 'someone else' && partsUnder(W3.coldDir).length === 0,
      'C 拷的时候 dst 冒出来了：不改名、不盖它、原件不动、.ccb-part 删掉、kept', r3);
  }
  // D. 删原件前再量一次：拷完以后原件又被写了 → 副本删掉、原件不动、条目留着、原因 src-changed
  {
    const W = world(); const x = W.add('late', 9, { lines: 20 });
    const late = (s, d, m) => { fs.copyFileSync(s, d, m); fs.appendFileSync(s, 'LATE-WRITE\n'); };
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W, EXDEV({ copyFileSync: late })), projDir: W.projDir }));
    ok(/LATE-WRITE/.test(readOr(x.file) || '') && !exists(x.cold(x.sid + '.jsonl')) && partsUnder(W.coldDir).length === 0 && r.drop.length === 0 && r.kept === 1 && r.notes.some((l) => /src-changed/.test(l)),
      'D 拷完后原件又写了一行：原件在（含新写的）、冷盘没有、条目留着、原因 src-changed', r);
    const W2 = world(); const y = W2.add('lated', 9, { side: true });
    const lateDir = (s, d, o) => { fs.cpSync(s, d, o); fs.writeFileSync(path.join(s, 'new.txt'), 'new'); };
    const r2 = safe(() => runExpire({ items: W2.items, now: NOW, conf: W2.conf, io: mountedIo(W2, { renameSync: (s, d) => { if (s === y.side) throw Object.assign(new Error('x'), { code: 'EXDEV' }); fs.renameSync(s, d); }, cpSync: lateDir }), projDir: W2.projDir }));
    ok(exists(path.join(y.side, 'new.txt')) && !exists(y.cold(y.sid)) && r2.drop.length === 0 && r2.kept === 1, 'D <sid>/ 拷完后里面多了一个文件：原目录在、冷盘那份删掉、条目留着', r2);
  }
  // E. 假冷盘只认假主目录
  {
    ok(coldTestPath({ sandbox: true, home: '/t/home', realHome: '/Users/Shared/k', value: '/t/cold' }) === '/t/cold', 'E 试验场 + 假主目录：认 CCBOARD_COLD_TEST');
    ok(coldTestPath({ sandbox: true, home: '/Users/Shared/k', realHome: '/Users/Shared/k', value: '/t/cold' }) === '' && coldTestPath({ sandbox: false, home: '/t/home', realHome: '/Users/Shared/k', value: '/t/cold' }) === '',
      'E 真主目录（只换了端口 / 数据目录的试验服务）或线上：不认');
    ok(/const COLD_TEST = coldTestPath\(\{ sandbox: SANDBOX, home: HOME, realHome: REAL_HOME,/.test(SERVER_SRC) && /if \(COLD_TEST\) console\.log\(`archive-expire cold-test \$\{COLD_TEST\}`\)/.test(SERVER_SRC),
      'E 接线：服务用 coldTestPath（带真主目录）算 COLD_TEST，生效时记 archive-expire cold-test <路径>');
  }
  // F. 没有归档时间的条目：不藏、不挪、不删
  {
    const W = world(); const a = W.add('noat', 20), b = W.add('zero', 20), c = W.add('str', 20);
    delete W.items[a.sid].archivedAt; W.items[b.sid].archivedAt = 0; W.items[c.sid].archivedAt = 'abc';
    const p = planExpire(W.items, NOW, W.conf);
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W), projDir: W.projDir }));
    ok(p.due.length === 0 && p.hidden.length === 0 && [a, b, c].every((x) => archiveShown(W.items[x.sid], NOW, W.conf)) && r.drop.length === 0 && [a, b, c].every((x) => exists(x.file)) && !exists(W.coldDir),
      'F archivedAt 缺了 / 是 0 / 不是数：不藏、不挪、不删', { p, r });
  }
  // G. 条目没记 file：用交进来的 locate 到标准位置找一次
  {
    const W = world(); const x = W.add('loc', 9, { side: true, recFile: null }); W.items[x.sid].file = null; const calls = [];
    const loc = (sid, cwd) => { calls.push([sid, cwd]); return sid === x.sid ? x.file : null; };
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W, { locate: loc }), projDir: W.projDir }));
    ok(r.moved === 1 && r.drop.includes(x.sid) && !exists(x.file) && !exists(x.side) && exists(x.cold(x.sid + '.jsonl')) && exists(x.cold(path.join(x.sid, 'tool.txt'))) && calls.length === 1,
      'G file 为空、locate 找到了：照常过闸、挪进冷盘', { r, calls });
    const W2 = world(); const y = W2.add('locn', 9, { file: false }); W2.items[y.sid].file = null;
    const r2 = safe(() => runExpire({ items: W2.items, now: NOW, conf: W2.conf, io: mountedIo(W2, { locate: () => null }), projDir: W2.projDir }));
    ok(r2.drop.includes(y.sid) && r2.moved === 0 && r2.kept === 0, 'G locate 也找不到：才算本来就不在、条目删', r2);
    const W3 = world(); const z = W3.add('locx', 9); W3.items[z.sid].file = null;
    const zOut = path.join(W3.w, 'elsewhere', z.sid + '.jsonl'); fs.mkdirSync(path.dirname(zOut), { recursive: true }); fs.writeFileSync(zOut, 'outside');
    const r3 = safe(() => runExpire({ items: W3.items, now: NOW, conf: W3.conf, io: mountedIo(W3, { locate: () => zOut }), projDir: W3.projDir }));
    ok(readOr(zOut) === 'outside' && exists(z.file) && r3.drop.length === 0 && r3.kept === 1 && r3.notes.some((l) => /outside|bad-name/.test(l)), 'G locate 给的路径在 projects 外面：照闸拦下、不挪、条目留着', r3);
    ok(/const io = \{ alive: sidAlive, locate,/.test(SERVER_SRC), 'G 接线：服务把 locate 交进 io');
  }
  // H. cold-unmounted 带原因
  {
    ok(coldLine('/Volumes/Cold', 'not-mounted') === 'archive-expire cold-unmounted /Volumes/Cold why=not-mounted', 'H 日志：archive-expire cold-unmounted <mount> why=<原因>', coldLine('/Volumes/Cold', 'not-mounted'));
    ok(/console\.log\(coldLine\(CONFIG\.archive\.coldMount, r\.cold\.why\)\)/.test(SERVER_SRC), 'H 接线：服务那一行带 r.cold.why');
  }
  // I. 每条挪之前核冷盘的 dev 没变；变了这一轮停下、剩下的都 kept（cold-changed）、不 mkdir
  {
    const W = world(); const a = W.add('i1', 9), b = W.add('i2', 9), c = W.add('i3', 9, { provider: 'droid' }); let flip = false; const mk = [];
    const io = mountedIo(W, {
      renameSync: (s, d) => { fs.renameSync(s, d); flip = true; },
      statSync: (p, o) => { const s = fs.statSync(p, o); return flip && p === W.coldDir ? Object.assign(Object.create(Object.getPrototypeOf(s)), s, { dev: s.dev + 1 }) : s; },
      mkdirSync: (p, o) => { mk.push(p); return fs.mkdirSync(p, o); },
    });
    const mk0 = () => mk.filter((p) => p !== W.coldDir).length;
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io, projDir: W.projDir }));
    ok(r.moved === 1 && !exists(a.file) && exists(b.file) && !r.drop.includes(b.sid) && !r.drop.includes(c.sid) && r.kept === 2 && r.notes.filter((l) => /cold-changed/.test(l)).length === 2 && mk0() === 1,
      'I 挪完第一条冷盘 dev 变了：这一轮停下，后面的（含 Droid 的）都 kept、原因 cold-changed、不再 mkdir', { r, mk });
  }
  // ── 12/13 第三轮（审稿 R1、R2、S1）──
  // R1. 预检就失败（dst-exists、mkdir 失败…）的不占本轮名额：排在最前、卡住的那条挡不住后面的
  {
    // P7：上限按字节，第一条卡在 dst-exists 而且比上限大，后面 3 条小的这一轮照样挪成
    const W = world(); const big = W.add('r1big', 9, { lines: 40 }); const sm = ['r1s1', 'r1s2', 'r1s3'].map((t) => W.add(t, 9, { lines: 3 }));
    fs.mkdirSync(path.dirname(big.cold(big.sid + '.jsonl')), { recursive: true }); fs.writeFileSync(big.cold(big.sid + '.jsonl'), 'older copy');
    const bigSize = fs.statSync(big.file).size, lim = sm.reduce((s, x) => s + fs.statSync(x.file).size, 0);
    const rs = [1, 2].map(() => safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W, EXDEV()), projDir: W.projDir, budget: { bytes: lim } })));
    ok(bigSize > lim && rs[0].moved === 3 && rs[0].budget === 0 && rs[0].kept === 1 && sm.every((x) => !exists(x.file) && rs[0].drop.includes(x.sid)) && exists(big.file) && readOr(big.cold(big.sid + '.jsonl')) === 'older copy' && rs[0].notes.some((l) => /dst-exists/.test(l)),
      'R1 P7 上限 3 条小的那么大、第一条比上限大又卡在 dst-exists：后面 3 条这一轮全挪成、卡住的那条留着记 dst-exists', { bigSize, lim, r: rs[0] });
    ok(rs[1].moved === 0 && rs[1].budget === 0 && rs[1].kept === 1, 'R1 P7 下一轮：只剩卡住的那条，没有 budget', rs[1]);
    // P6：上限按条数，前两条 dst-exists，后面 3 条：挪 2 条、第 3 条 budget
    const W2 = world(); const st = ['r1p1', 'r1p2'].map((t) => W2.add(t, 9)); const fr = ['r1q1', 'r1q2', 'r1q3'].map((t) => W2.add(t, 9));
    for (const x of st) { fs.mkdirSync(path.dirname(x.cold(x.sid + '.jsonl')), { recursive: true }); fs.writeFileSync(x.cold(x.sid + '.jsonl'), 'older'); }
    const r2 = safe(() => runExpire({ items: W2.items, now: NOW, conf: W2.conf, io: mountedIo(W2), projDir: W2.projDir, budget: { items: 2 } }));
    ok(r2.moved === 2 && r2.budget === 1 && r2.kept === 3 && !exists(fr[0].file) && !exists(fr[1].file) && exists(fr[2].file) && st.every((x) => exists(x.file)),
      'R1 P6 上限 2 条、前两条 dst-exists：它们不占名额，后面挪 2 条、第 3 条才 budget', r2);
    // mkdir 失败也不占名额
    // 第一条归档在 40 天前：差 31 天一定落在别的月份目录里，才能只让它的 mkdir 失败
    const W3 = world(); const m1 = W3.add('r1m1', 40), m2 = W3.add('r1m2', 9); const bad = path.join(W3.coldDir, ym(ago(40)), W3.pname);
    const mkd = (p, o) => { if (path.resolve(p) === bad) throw Object.assign(new Error('x'), { code: 'EACCES' }); return fs.mkdirSync(p, o); };
    const r3 = safe(() => runExpire({ items: W3.items, now: NOW, conf: W3.conf, io: mountedIo(W3, { mkdirSync: mkd }), projDir: W3.projDir, budget: { items: 1 } }));
    ok(r3.moved === 1 && r3.budget === 0 && exists(m1.file) && !exists(m2.file) && r3.notes.some((l) => /mkdir EACCES/.test(l)), 'R1 上限 1 条、第一条 mkdir 失败：不占名额，第二条照样挪成', { r3, bad });
    // 真拷过才失败的照样占名额（拷贝失败也花了时间）
    const m = moveVerified(path.join(W.w, 'nope'), path.join(W.w, 'nope-dst'), {});
    ok(m.ok === false && m.copied === false && /src-stat/.test(m.why), 'R1 moveVerified 预检失败：copied=false', m);
  }
  // R2. 续跑只在这一轮挪成了东西时才挂
  {
    // P5：冷盘只读（copyFileSync 报 EROFS），积压 5 条、上限 2 条 → 每轮 moved=0、budget=3，不续跑
    const W = world(); const xs = ['r2a', 'r2b', 'r2c', 'r2d', 'r2e'].map((t) => W.add(t, 9));
    const ro = () => { throw Object.assign(new Error('read-only'), { code: 'EROFS' }); };
    const rs = [1, 2, 3].map(() => safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W, EXDEV({ copyFileSync: ro })), projDir: W.projDir, budget: { items: 2 } })));
    ok(rs.every((r) => r.moved === 0 && r.kept === 5 && r.budget === 3 && shouldRetry(r) === false) && xs.every((x) => exists(x.file)) && partsUnder(W.coldDir).length === 0,
      'R2 P5 冷盘只读、积压 5 条、上限 2 条：连跑三轮都 moved=0 budget=3，shouldRetry 为 false（等 12 小时那一轮）', rs);
    ok(shouldRetry({ budget: 3, moved: 2 }) === true && shouldRetry({ budget: 0, moved: 5 }) === false && shouldRetry({ budget: 2, moved: 0 }) === false && shouldRetry(null) === false,
      'R2 shouldRetry：有 budget 且挪成过才续；没 budget 或一条没挪成都不续');
    const W2 = world(); ['r2f', 'r2g', 'r2h'].map((t) => W2.add(t, 9));
    const r2 = safe(() => runExpire({ items: W2.items, now: NOW, conf: W2.conf, io: mountedIo(W2), projDir: W2.projDir, budget: { items: 2 } }));
    ok(r2.moved === 2 && r2.budget === 1 && shouldRetry(r2) === true, 'R2 正常排队（挪了 2 条、留 1 条 budget）：shouldRetry 为 true', r2);
    ok(/if \(shouldRetry\(r\) && !expireRetry\)/.test(SERVER_SRC) && !/if \(r\.budget && !expireRetry\)/.test(SERVER_SRC), 'R2 接线：服务的续跑判断走 shouldRetry(r)');
  }
  // S1. 名额用完以后剩下的不过闸、不量大小、不逐条记日志；汇总一行
  {
    const W = world(); ['s1a', 's1b', 's1c', 's1d'].map((t) => W.add(t, 9)); let calls = 0;
    const r = safe(() => runExpire({ items: W.items, now: NOW, conf: W.conf, io: mountedIo(W, { alive: () => { calls++; return false; } }), projDir: W.projDir, budget: { items: 1 } }));
    ok(r.moved === 1 && r.budget === 3 && calls === 1 && !r.notes.some((l) => /budget/.test(l)) && expireLine(r).endsWith(' kept=3 budget=3') && budgetLine(r) === 'archive-expire budget 3',
      'S1 按条数用完：后面 3 条不过闸（alive 只问 1 次）、notes 里没有逐条 budget、汇总行 archive-expire budget 3、expireLine 末尾 budget=3', { r, calls });
    const W2 = world(); ['s1e', 's1f', 's1g'].map((t) => W2.add(t, 9, { lines: 20 })); let c2 = 0;
    const r2 = safe(() => runExpire({ items: W2.items, now: NOW, conf: W2.conf, io: mountedIo(W2, { alive: () => { c2++; return false; } }), projDir: W2.projDir, budget: { bytes: 10 } }));
    ok(r2.moved === 1 && r2.budget === 2 && c2 === 2 && !r2.notes.length, 'S1 按字节用完：超出的那条量过才知道（问 2 次），再往后的不过闸', { r2, c2 });
    ok(/if \(r\.budget\) console\.log\(budgetLine\(r\)\);/.test(SERVER_SRC), 'S1 接线：服务有 budget 时写一行 archive-expire budget N');
  }  // A / J / S2. state.test [7x] 的几处（读源码）
  {
    const seg = (STATE_SRC.split('// ── [7x] ')[1] || '').split("console.log('\\n[7n]")[0];
    ok(!!seg && /kind: 'sdk-cli'/.test(seg), 'A [7x] 还活着那条：会话登记成 sdk-cli，不上墙、过期那一轮见得到它', seg.length);
    ok(/fs\.existsSync\(X\.alive\.file\)/.test(seg) && /ok\(!!disk\[X\.alive\.sid\] && fs\.existsSync\(X\.alive\.file\)/.test(seg), 'S2 [7x] 还活着那条：条目还在 archive.json（sdk-cli 登记，扫描不删它）');
    ok(/if \(u5\.name\) xWin = u5\.name;/.test(seg) && /TMW\(xWin\), 'kill-server'/.test(seg), 'J [7x] /api/unarchive 开的窗口记下名字、段末 kill-server');
  }
} finally { fs.rmSync(ROOT, { recursive: true, force: true }); }

console.log(`archive-expire.test：${pass} 过 / ${red} 红`);
process.exit(red ? 1 : 0);
