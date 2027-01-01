/**
 * [INPUT]: 不引用别的本地模块。文件系统操作全由调用方经 io 交进来（缺的用 node:fs 补上）：server.mjs 只另交 alive（sidAlive）和试验场的 mounted，测试交临时目录或故障注入。
 * [OUTPUT]: parseArchiveConf（config 的 archiveKeepDays / archiveColdDir / archiveColdMount）、isOlder / archiveShown（列表显示哪些）、planExpire（哪些隐藏、哪些到期）、
 *           coldReady（冷盘挂着没有）、gateRecord（这条 Claude 记录能不能挪）、coldTarget（挪到哪）、moveVerified（挪一个文件或目录：同盘 rename，跨盘先拷、核大小、再删原件）、
 *           runExpire（一轮：算出要删的条目和挪了多少；一轮最多挪 BUDGET_ITEMS 条 / BUDGET_BYTES 字节，超出的记 budget 留到下一轮）、expireLine / coldLine（日志那一行）、
 *           budgetLine（名额用完、留到下一轮的汇总一行）、shouldRetry（要不要隔几分钟再跑：有 budget 而且这一轮挪成过）、coldTestPath（试验场的假冷盘：只认假主目录）。io 可另交 locate(sid, cwd)：条目没记 file 时到标准位置找一次。
 * [POS]: 归档只留 N 天（12/9 Khalil：「我觉得只用保留三天内的就够了吧」）。server.mjs 的 purgeDeleted 每 12 小时调一次 runExpire，自己删条目、写日志、saveArchive 一次。
 *        和最早的写法不同：满 8 天的 Claude 记录挪到冷盘，不删（12/12 定）；两个冷盘键不设就什么记录都不动、条目也留着。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import fs from 'node:fs';
import path from 'node:path';

export const DAY_MS = 86400000;
// 记录比列表多留到第 8 天：额度周报读「过去 7 个整天」的 ~/.claude/projects，归档 3 天就挪走会少算第 4–7 天
export const COLD_DAYS = 8;
export const SID_RE = /^[\w-]{8,80}$/;   // 同 server.mjs：没有 / 和 .，拼不出上一层
// 一轮的上限：拷贝全是同步调用，第一次上线时积压的几 GB 一口气拷完，服务这段时间不答话（外壳约 63 秒后就报「服务没起来」）
export const BUDGET_ITEMS = 50;
export const BUDGET_BYTES = 200 * 1024 * 1024;
// 跨盘拷贝先写到这个名字，核过再改名：拷到一半被杀，留下的只会是它，下一轮先删掉再拷（这个后缀只有这里用）
export const PART = '.ccb-part';

const NODE_IO = {
  lstatSync: fs.lstatSync, statSync: fs.statSync, realpathSync: fs.realpathSync, renameSync: fs.renameSync, copyFileSync: fs.copyFileSync,
  cpSync: fs.cpSync, rmSync: fs.rmSync, mkdirSync: fs.mkdirSync, readdirSync: fs.readdirSync,
};
// 没交 alive 当成活着：判断不了就不挪
const withIo = (io = {}) => ({ ...NODE_IO, alive: () => true, ...io });

const okPath = (p) => typeof p === 'string' && path.isAbsolute(p) && !/[\0\r\n]/.test(p) && path.resolve(p) !== '/';
// 写错只关这一项（errors 交给调用方记日志），不连累整份 config
export function parseArchiveConf(c, home = '') {
  const out = { keepDays: 0, coldDir: '', coldMount: '', errors: [] };
  if (!c || typeof c !== 'object' || Array.isArray(c)) return out;
  const tilde = (v) => (typeof v === 'string' && v.startsWith('~/') && home ? path.join(home, v.slice(2)) : v);
  if ('archiveKeepDays' in c) {
    const v = c.archiveKeepDays;
    if (Number.isInteger(v) && v >= 1 && v <= 365) out.keepDays = v;
    else out.errors.push('archiveKeepDays 不用（要是 1–365 的整数天），归档照旧全显示、不清');
  }
  const hasD = 'archiveColdDir' in c, hasM = 'archiveColdMount' in c;
  if (hasD || hasM) {
    const d = tilde(c.archiveColdDir), m = tilde(c.archiveColdMount);
    if (!hasD || !hasM) out.errors.push('archiveColdDir 和 archiveColdMount 要一起写，冷盘不用：满期的记录不动、条目留着');
    else if (!okPath(d) || !okPath(m)) out.errors.push('archiveColdDir / archiveColdMount 要是绝对路径（或 ~/ 开头），冷盘不用：满期的记录不动、条目留着');
    else { out.coldDir = path.resolve(d); out.coldMount = path.resolve(m); }
  }
  return out;
}

const hasAt = (it) => Number(it && it.archivedAt) > 0;
export const isOlder = (at, now, days) => now - (Number(at) || 0) > days * DAY_MS;
export const dropDays = (conf) => Math.max(COLD_DAYS, (conf && conf.keepDays) || 0);
export const coldOn = (conf) => !!(conf && conf.keepDays && conf.coldDir && conf.coldMount);

// 列表（/api/archive、/api/state 的 archived）显示不显示：只藏 archived 的，归档中 / 接回中的照旧显示
export function archiveShown(it, now, conf) {
  if (!conf || !conf.keepDays || !it || it.state !== 'archived' || !hasAt(it)) return true;
  return !isOlder(it.archivedAt, now, conf.keepDays);
}

// hidden：过了 keepDays、还不到期；due：到期（满 dropDays）。进程退出（lost）的卡还挂在墙上，不到期
export function planExpire(items, now, conf) {
  const hidden = [], due = [];
  if (!conf || !conf.keepDays) return { hidden, due };
  for (const [sid, it] of Object.entries(items || {})) {
    if (!it || it.state !== 'archived') continue;
    if (!hasAt(it)) continue;   // 没有归档时间（或不是数）会被当成 1970 年归档、第一轮就挪走：不藏、不挪、不删
    if (!it.lost && isOlder(it.archivedAt, now, dropDays(conf))) due.push(sid);
    else if (isOlder(it.archivedAt, now, conf.keepDays)) hidden.push(sid);
  }
  return { hidden, due };
}

const under = (root, p) => { const rel = path.relative(root, p); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); };

// 冷盘挂着没有。mount 本身永远不建：没插盘时主盘上一个同名空目录不能当冷盘（dev 和上一层相同 = 不是挂载点）
export function coldReady(conf, io) {
  const X = withIo(io);
  const m = conf && conf.coldMount, d = conf && conf.coldDir;
  if (!m || !d) return { ok: false, why: 'off' };
  if (!under(m, d)) return { ok: false, why: 'dir-outside' };
  let sm; try { sm = X.statSync(m); } catch { return { ok: false, why: 'missing' }; }
  if (!sm.isDirectory()) return { ok: false, why: 'not-dir' };
  let mounted;
  if (X.mounted) mounted = !!X.mounted(m);
  else { try { mounted = sm.dev !== X.statSync(path.dirname(m)).dev; } catch { mounted = false; } }
  if (!mounted) return { ok: false, why: 'not-mounted' };
  return { ok: true, why: '', dev: sm.dev };
}

// 一条 Claude 记录能不能挪：会话号对、进程不在、<sid>.jsonl 是普通文件、<sid>/ 是真目录（都不跟链接），真路径正好在 projDir/<项目>/ 这一层
export function gateRecord(sid, it, io, projDir) {
  const X = withIo(io);
  if (!SID_RE.test(sid || '') || (it && it.sid && it.sid !== sid)) return { ok: false, why: 'bad-sid' };
  if (X.alive(sid)) return { ok: false, why: 'alive' };
  let file = it && typeof it.file === 'string' && path.isAbsolute(it.file) ? it.file : null;
  // 归档那一刻 Track 还没找到记录时 file 是空的：到标准位置找一次，找不到才算本来就不在
  if (!file && X.locate) { try { const p = X.locate(sid, it && it.cwd); if (typeof p === 'string' && path.isAbsolute(p)) file = p; } catch {} }
  if (!file) return { ok: true, gone: true, parts: [] };
  if (path.basename(file) !== sid + '.jsonl') return { ok: false, why: 'bad-name' };
  const parts = [];
  for (const [p, kind] of [[file, 'file'], [path.join(path.dirname(file), sid), 'dir']]) {
    let ls;
    try { ls = X.lstatSync(p); } catch (e) { if (e && e.code === 'ENOENT') continue; return { ok: false, why: 'stat ' + (e && e.code) }; }
    if (ls.isSymbolicLink()) return { ok: false, why: 'link' };
    if (kind === 'file' ? !ls.isFile() : !ls.isDirectory()) return { ok: false, why: 'not-' + kind };
    parts.push({ src: p, kind });
  }
  if (!parts.length) return { ok: true, gone: true, parts };
  let root; try { root = X.realpathSync(projDir); } catch { return { ok: false, why: 'no-projects' }; }
  let proj = null;
  for (const x of parts) {
    let real; try { real = X.realpathSync(x.src); } catch { return { ok: false, why: 'realpath' }; }
    const rel = path.relative(root, real);
    const seg = rel.split(path.sep);
    if (!under(root, real) || seg.length !== 2 || seg[1] !== path.basename(x.src) || (proj !== null && seg[0] !== proj)) return { ok: false, why: 'outside' };
    proj = seg[0];
  }
  return { ok: true, gone: false, parts, proj };
}

// <coldDir>/<归档那个月 YYYY-MM（本机时区）>/<它在 ~/.claude/projects 下那一层项目目录名>/
export function coldTarget(conf, proj, archivedAt) {
  const d = new Date(Number(archivedAt) || 0);
  return path.join(conf.coldDir, `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, proj);
}

// 文件 = 1 个、它的字节数；目录 = 里面的文件数（链接也算一个，不跟）和总字节
export function treeSize(p, io) {
  const X = withIo(io);
  const ls = X.lstatSync(p);
  if (!ls.isDirectory()) return { files: 1, bytes: ls.size };
  let files = 0, bytes = 0;
  for (const n of X.readdirSync(p)) { const s = treeSize(path.join(p, n), X); files += s.files; bytes += s.bytes; }
  return { files, bytes };
}

// 挪一个文件或目录到 dst（dst 已经有东西就不挪，不盖）。同盘 rename；跨盘 rename 报 EXDEV：先拷、核大小，核上了才删原件；核不上删掉拷了一半的那份，原件不动。
// copied：这一份改过名或开始拷了（runExpire 只拿这样的记一轮的名额；预检就失败的不算，免得卡住的条目把名额占满）
export function moveVerified(src, dst, io) {
  const X = withIo(io);
  const part = dst + PART;
  try { X.lstatSync(part); X.rmSync(part, { recursive: true, force: true }); }
  catch (e) { if (!e || e.code !== 'ENOENT') return { ok: false, why: 'part-stale ' + (e && e.code), bytes: 0, copied: false }; }
  try { X.lstatSync(dst); return { ok: false, why: 'dst-exists', bytes: 0, copied: false }; } catch (e) { if (!e || e.code !== 'ENOENT') return { ok: false, why: 'dst-stat', bytes: 0, copied: false }; }
  let before; try { before = treeSize(src, X); } catch (e) { return { ok: false, why: 'src-stat ' + (e && e.code), bytes: 0, copied: false }; }
  try { X.renameSync(src, dst); return { ok: true, bytes: before.bytes, how: 'rename', copied: true }; }
  catch (e) { if (!e || e.code !== 'EXDEV') return { ok: false, why: 'rename ' + (e && e.code), bytes: 0, copied: false }; }
  try {
    if (X.lstatSync(src).isDirectory()) X.cpSync(src, part, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
    else X.copyFileSync(src, part, fs.constants.COPYFILE_EXCL);
    const after = treeSize(part, X);
    if (after.files !== before.files || after.bytes !== before.bytes) throw Object.assign(new Error(`拷过去 ${after.files} 个 ${after.bytes} 字节，原件 ${before.files} 个 ${before.bytes} 字节`), { code: 'MISMATCH' });
    // rename 会悄悄盖掉已有的文件：拷的这几秒里 dst 冒出来了就不改名
    let taken = true; try { X.lstatSync(dst); } catch (e) { if (e && e.code === 'ENOENT') taken = false; }
    if (taken) throw Object.assign(new Error('dst'), { code: 'DST-EXISTS' });
    X.renameSync(part, dst);
  } catch (e) {
    try { X.rmSync(part, { recursive: true, force: true }); } catch {}
    return { ok: false, why: 'copy ' + ((e && e.code) || '') + (e && e.code === 'MISMATCH' ? ' ' + e.message : ''), bytes: 0, copied: true };
  }
  // 拷的这几秒里原件又被写了（有人 --resume 接上了）：副本少了这几行，删原件就丢了它们
  let again = null; try { again = treeSize(src, X); } catch {}
  if (!again || again.files !== before.files || again.bytes !== before.bytes) {
    try { X.rmSync(dst, { recursive: true, force: true }); } catch {}
    return { ok: false, why: 'src-changed', bytes: 0, copied: true };
  }
  try { X.rmSync(src, { recursive: true, force: true }); } catch (e) { return { ok: false, why: 'rm-src ' + (e && e.code), bytes: 0, copied: true }; }
  return { ok: true, bytes: before.bytes, how: 'copy', copied: true };
}

// 一轮。只算、只挪记录，不改 items：drop 里的条目由调用方删。kept = 到期、该挪却没挪成、留到下一轮的条数；notes 每条没挪成的一行
export function runExpire({ items, now, conf, io, projDir, budget }) {
  const X = withIo(io);
  const lim = { items: BUDGET_ITEMS, bytes: BUDGET_BYTES, ...(budget || {}) };
  const r = { drop: [], hidden: 0, moved: 0, movedBytes: 0, kept: 0, budget: 0, notes: [], cold: null };
  const plan = planExpire(items, now, conf);
  r.hidden = plan.hidden.length;
  if (!plan.due.length) return r;
  if (!coldOn(conf)) { r.hidden += plan.due.length; return r; }   // 没配冷盘：公开用户默认什么都不删，条目留着（只是不显示）
  r.cold = coldReady(conf, X);
  if (r.cold.ok) {
    try {
      X.mkdirSync(conf.coldDir, { recursive: true });
      if (!under(X.realpathSync(conf.coldMount), X.realpathSync(conf.coldDir))) r.cold = { ok: false, why: 'dir-outside' };   // coldDir 经链接指到冷盘外面
    } catch (e) { r.cold = { ok: false, why: 'mkdir ' + (e && e.code) }; }
  }
  if (!r.cold.ok) { r.kept = plan.due.length; r.hidden += r.kept; return r; }
  let tried = 0, used = 0, full = false;
  for (let i = 0; i < plan.due.length; i++) {
    const sid = plan.due[i], it = items[sid];
    if ((it.provider || 'claude') !== 'claude') { r.drop.push(sid); continue; }   // Codex / Droid / Antigravity：只删条目，记录不碰
    // 名额用完以后剩下的不过闸、不量大小、不逐条记日志：积压几百条时每轮只多一行汇总（服务写 archive-expire budget N）
    if (!full && tried > 0 && tried >= lim.items) full = true;
    if (full) { r.kept++; r.budget++; continue; }
    const g = gateRecord(sid, it, X, projDir);
    if (!g.ok) { r.kept++; r.notes.push(`${sid.slice(0, 8)} ${g.why}`); continue; }
    if (g.gone) { r.drop.push(sid); continue; }
    // 一轮跑到一半盘被推出：macOS 删掉挂载点，下一条的 mkdir 会在主盘上建一个冒名的目录。dev 变了就这一轮停下，剩下的都留着
    let dev = null; try { dev = X.statSync(conf.coldDir).dev; } catch {}
    if (dev !== r.cold.dev) {
      for (const s of plan.due.slice(i)) { r.kept++; r.notes.push(`${s.slice(0, 8)} cold-changed`); }
      break;
    }
    let size = 0; for (const x of g.parts) { try { size += treeSize(x.src, X).bytes; } catch {} }
    // 每轮至少挪 1 条：单条比上限大也挪，不然它永远挪不动
    if (tried > 0 && used + size > lim.bytes) { full = true; r.kept++; r.budget++; continue; }
    const dst = coldTarget(conf, g.proj, it.archivedAt);
    try { X.mkdirSync(dst, { recursive: true }); } catch (e) { r.kept++; r.notes.push(`${sid.slice(0, 8)} mkdir ${e && e.code}`); continue; }
    let all = true, bytes = 0, copied = false;
    for (const x of g.parts) {
      const m = moveVerified(x.src, path.join(dst, path.basename(x.src)), X);
      if (m.copied) copied = true;
      if (m.ok) bytes += m.bytes;
      else { all = false; r.notes.push(`${sid.slice(0, 8)} ${x.kind} ${m.why}`); break; }
    }
    // 只有真拷过、改过名的才占名额：排在最前、每轮都 dst-exists 的那条不能把后面的堵住
    if (copied) { tried++; used += size; }
    r.movedBytes += bytes;
    if (all) { r.drop.push(sid); r.moved++; } else r.kept++;
  }
  r.hidden += r.kept;
  return r;
}

export const coldLine = (mount, why) => `archive-expire cold-unmounted ${mount} why=${why || ''}`;
// 试验场的假冷盘只认假主目录：用真主目录的试验服务带上它，会把真的 ~/.claude/projects 挪进测试的临时目录（测试收尾整个删掉）
export const coldTestPath = ({ sandbox, home, realHome, value }) => (sandbox && home && realHome && home !== realHome && typeof value === 'string' ? value : '');
export const expireLine = (r) => `archive-expire hidden=${r.hidden} dropped=${r.drop.length} moved=${r.moved} movedBytes=${r.movedBytes} kept=${r.kept} budget=${r.budget || 0}`;
export const budgetLine = (r) => `archive-expire budget ${r.budget || 0}`;
// 有 budget 留下、而且这一轮挪成了东西，才隔几分钟再跑一轮。一条都没挪成（冷盘只读、满了、条目全卡住）就等 12 小时那一轮，不然每 5 分钟空转一次、往 server.log 灌日志
export const shouldRetry = (r) => !!(r && r.budget > 0 && r.moved > 0);
