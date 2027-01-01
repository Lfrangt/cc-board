/**
 * [INPUT]: 依赖 ./sandbox.mjs 的 startSandbox()（假主目录、自己的端口和 tmux 套接字；不开 tmux 窗口、不起假 claude）、/bin/sleep；
 *          被测的 server.mjs 是参数一（默认 ../server.mjs，旁边要有它 import 的那些模块）
 * [OUTPUT]: 逐条 ok / FAIL，最后一行「结果：N 过，M 没过」；有没过的退出码 1
 * [POS]: 进程号被复用（12/18）：夹具会话 gone 做到一半被杀、记成进程退出以后，它的号被系统给了别的进程，alive()（kill 0，EPERM 也算活）回活着，
 *        scanSessions 看到旧登记还在就把它当活过来：带着登记里的 busy 回到墙上、lost 被删，占号的进程退出后约 6 秒又记一次退出、再提醒一次。
 *        号复用造不出来：服务用 --import 预加载把 process.kill(号, 0) 换成抛 EPERM（和号被别的用户的进程占着一样），只对写进 REUSE 文件的号。
 *        A：死了、号被占 → 不回墙、lost 还在、占号的走了也不再提醒一次；服务停掉、用同一份数据目录重起，第一轮扫描也不回墙（deadPid 跟着归档存盘）。
 *        B：点过「知道了」再被占 → 不回墙、归档条目还在。
 *        C：死了以后同一个会话真的接回来、恰好拿到同一个号（登记的 startedAt 是新的）→ 要回墙、lost 撤掉（只比号会把它当死的）。
 *        E：和 C 一起没了、登记里没有 startedAt → 照样记成进程退出，但不记 deadPid / deadStart（拿不准不记）。
 *        D：进程一直活着，<D.pid>.json 里的会话号被换成别的（像 /clear）→ 记成进程退出那一刻进程还活着，不记 deadPid；换回来 → 回墙、lost 撤掉
 *        （守的是记录时的 !alive：拿掉它，D 被当成死的、换回来也回不了墙）。
 *        几起「不见」之间都隔开 10 秒以上，不凑成「一起退出」（CRASH_N=3、CRASH_WIN=10 秒）。
 *        用法：node test/pid-reuse.test.mjs [server.mjs 的路径]，端口 PR_PORT 默认 9471（服务照样 listen +0、+1、+1000），约 70 秒。PR_KEEP=1 留下临时目录。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { spawn } from 'node:child_process'; import { pathToFileURL } from 'node:url';
import { startSandbox, sleep } from './sandbox.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const SERVER = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE, '../server.mjs'));
const PORT = Number(process.env.PR_PORT || 9471);
let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };

fs.mkdirSync(path.join(HERE, 'tmp'), { recursive: true });
const PRE_DIR = fs.mkdtempSync(path.join(HERE, 'tmp', 'pidreuse-pre-')), PRE = path.join(PRE_DIR, 'kill0.mjs'), REUSE = path.join(PRE_DIR, 'reuse.txt');
fs.writeFileSync(REUSE, '');
fs.writeFileSync(PRE, `import fs from 'node:fs';
const F = process.env.PR_REUSE_FILE, real = process.kill.bind(process);
process.kill = function (pid, sig) {
  if (sig === 0 && F) { let t = ''; try { t = fs.readFileSync(F, 'utf8'); } catch {} if (t.split(/\\s+/).includes(String(pid))) { const e = new Error('kill EPERM'); e.code = 'EPERM'; e.syscall = 'kill'; throw e; } }
  return real(pid, sig);
};
`);
const reuse = (...pids) => fs.writeFileSync(REUSE, pids.join('\n'));
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } };   // 测试进程自己的 kill 没被换掉

console.log('server: ' + SERVER);
const sb = await startSandbox({ server: SERVER, port: PORT, label: 'pidreuse', nodeArgs: ['--import', pathToFileURL(PRE).href], env: { PR_REUSE_FILE: REUSE } });
const SESS = path.join(sb.FH, '.claude/sessions'), PROJ = path.join(sb.FH, '.claude/projects', sb.CWD.replace(/[^A-Za-z0-9]/g, '-'));
fs.mkdirSync(PROJ, { recursive: true });
// 自己起、自己记 ChildProcess：杀过的不再按号去杀（号可能已经给了别人），收尾只停还没退出的
const S = {}, kids = [];
const reg = (s, status, startedAt) => fs.writeFileSync(path.join(SESS, s.pid + '.json'), JSON.stringify({ pid: s.pid, sessionId: s.sid, cwd: sb.CWD, startedAt, kind: 'interactive', entrypoint: 'cli',
  name: 'w-' + s.name, nameSource: 'derived', status, statusUpdatedAt: Date.now(), updatedAt: Date.now() }));   // startedAt 是 undefined 时 JSON 里就没有这个键
const mk = (name, nth, withStart = true) => {
  const child = spawn('/bin/sleep', ['600'], { stdio: 'ignore' }); kids.push(child);
  const sid = crypto.randomUUID(), file = path.join(PROJ, sid + '.jsonl');
  fs.writeFileSync(file, [sb.R.human('渲染视频 ' + name), sb.R.tool()].map((r) => JSON.stringify(r)).join('\n') + '\n');
  S[name] = { name, sid, pid: child.pid, child, file, at: withStart ? Date.now() - 60000 + nth : undefined };
  reg(S[name], 'busy', S[name].at);
};
const die = (name) => new Promise((resolve) => { const c = S[name].child; if (c.exitCode !== null || c.signalCode !== null) return resolve(); c.once('exit', () => resolve()); c.kill('SIGKILL'); });
const state = () => sb.get('/api/state');
const arch = () => { try { return JSON.parse(fs.readFileSync(path.join(sb.DATA, 'archive.json'), 'utf8')).items || {}; } catch { return {}; } };
const onWall = (st, n) => (st.sessions || []).find((x) => x.sid === S[n].sid);
const lostHas = (st, n) => (st.lost || []).some((x) => x.sid === S[n].sid);
const until = async (fn, ms) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(300); } return v; };
const goneAlerts = (n) => sb.log().split('\n').filter((l) => l.startsWith('notify ') && l.includes('gone:' + S[n].sid.slice(0, 8))).length;
const sep = async (t) => { const w = t + 12000 - Date.now(); if (w > 0) await sleep(w); };   // 离上一起「不见」过了 10 秒的「一起退出」窗口
let srv2 = null, oldPid = 0, oldGone = false;

try {
  mk('A', 0); mk('B', 1); mk('C', 2); mk('D', 3); mk('E', 4, false);
  const up = await until(async () => { const st = await state(); return ['A', 'B', 'C', 'D', 'E'].every((n) => onWall(st, n) && onWall(st, n).status === 'busy') ? st : null; }, 15000);
  ok(!!up, '起手：A–E 五张卡都在墙上、在跑', JSON.stringify(up && (up.sessions || []).map((x) => x.sid.slice(0, 8) + ':' + x.status)));

  console.log('\n[1] A、B 做到一半进程没了（登记留着，像崩溃）→ 记成进程退出');
  const t1 = Date.now();
  await die('A'); await die('B');
  let st = await until(async () => { const s = await state(); return lostHas(s, 'A') && lostHas(s, 'B') ? s : null; }, 30000);
  ok(!!st && !onWall(st, 'A') && !onWall(st, 'B'), 'A、B 下墙、进了 lost', JSON.stringify({ lost: ((st || {}).lost || []).map((x) => x.sid.slice(0, 8)) }));
  let it = arch();
  ok(it[S.A.sid] && it[S.A.sid].deadPid === S.A.pid && it[S.A.sid].deadStart === S.A.at, 'A 的归档条目记下死掉的号（deadPid）和登记的 startedAt（deadStart）',
    JSON.stringify({ deadPid: it[S.A.sid] && it[S.A.sid].deadPid, pid: S.A.pid, deadStart: it[S.A.sid] && it[S.A.sid].deadStart, at: S.A.at }));
  const ack = await sb.post('/api/ack', { sid: S.B.sid });
  it = arch();
  ok(ack.ok === true && it[S.B.sid] && !it[S.B.sid].lost && it[S.B.sid].deadPid === S.B.pid, 'B 点「知道了」：lost 收起，条目和 deadPid 还在', JSON.stringify({ ack, item: it[S.B.sid] && { lost: it[S.B.sid].lost, deadPid: it[S.B.sid].deadPid } }));
  const alertsA0 = await until(async () => goneAlerts('A'), 6000);   // 提醒合批 2.5 秒才发
  ok(alertsA0 === 1, 'A 的「进程退出」提醒发了一次', 'notify 行数 ' + alertsA0);

  console.log('\n[2] A、B 的号被别的进程占了（kill 0 回 EPERM），旧登记还在');
  reuse(S.A.pid, S.B.pid);
  let back = null, lostLeft = true, itemLeft = true;
  for (const end = Date.now() + 5000; Date.now() < end;) {
    const s = await state(), a = arch();
    for (const n of ['A', 'B']) { const w = onWall(s, n); if (w && !back) back = n + ':' + w.status; }
    if (!lostHas(s, 'A')) lostLeft = false;
    if (!a[S.B.sid]) itemLeft = false;
    await sleep(300);
  }
  ok(back === null, '号被占的 5 秒里 A、B 都没回墙（旧代码带着登记里的 busy 回来）', 'back=' + back);
  ok(lostLeft, 'A 的 lost 一直在（旧代码回墙那一拍就删了）');
  ok(itemLeft, 'B 点过「知道了」：归档条目一直在（号被占不算它回来）');

  console.log('\n[3] 占号的进程走了');
  reuse(); const t3 = Date.now();
  // 旧代码的那一次：下一拍扫描（两拍至少隔 1.2 秒）看不见 → 等 6 秒 → 再一拍记成退出 → 提醒合批 2.5 秒才发，约 11 秒。
  // 轮询到 20 秒（上限的近两倍），一出现第二次就提前结束
  let alertsA1 = goneAlerts('A');
  for (const end = t3 + 20000; Date.now() < end && alertsA1 <= 1;) { await sleep(300); alertsA1 = goneAlerts('A'); }
  st = await state();
  ok(alertsA1 === 1 && lostHas(st, 'A'), '占号的走了 20 秒里不再提醒一次「进程退出」（旧代码约 11 秒时又记一次退出、再提醒），A 还在 lost', JSON.stringify({ notify: alertsA1, lost: lostHas(st, 'A'), waited: Date.now() - t3 }));

  console.log('\n[4] C、E 做到一半一起没了（E 的登记里没有 startedAt）；C 再真的接回来、恰好拿到同一个号（登记的 startedAt 是新的）');
  await sep(Math.max(t1, t3));
  const t4 = Date.now();
  await die('C'); await die('E');
  st = await until(async () => { const s = await state(); return lostHas(s, 'C') && lostHas(s, 'E') ? s : null; }, 30000);
  it = arch();
  ok(!!st && !onWall(st, 'C') && (it[S.C.sid] || {}).deadPid === S.C.pid, 'C 记成进程退出、记下 deadPid');
  ok(!!st && !!it[S.E.sid] && it[S.E.sid].lost === true && !('deadPid' in it[S.E.sid]) && !('deadStart' in it[S.E.sid]), 'E 登记里没有 startedAt：记成进程退出，但不记 deadPid / deadStart（拿不准不记）',
    JSON.stringify(it[S.E.sid] ? { lost: it[S.E.sid].lost, deadPid: it[S.E.sid].deadPid, deadStart: it[S.E.sid].deadStart } : null));
  reg(S.C, 'busy', Date.now()); reuse(S.C.pid);
  st = await until(async () => { const s = await state(); return onWall(s, 'C') ? s : null; }, 6000);
  ok(!!st && !lostHas(st, 'C') && !arch()[S.C.sid], '同号、新 startedAt 的登记照常算活：C 回墙、lost 撤掉、归档条目删掉（只比号会把真接回来的当成死的）',
    JSON.stringify({ wall: !!st, lost: st ? lostHas(st, 'C') : null, item: !!arch()[S.C.sid] }));

  console.log('\n[5] D 进程一直活着，登记里的会话号被换成别的（像 /clear 开了新会话）；再换回来');
  await sep(t4);
  reg({ ...S.D, sid: crypto.randomUUID() }, 'idle', S.D.at);           // 同一个 <D.pid>.json，只换会话号（新会话闲着），不杀进程
  st = await until(async () => { const s = await state(); return lostHas(s, 'D') ? s : null; }, 30000);
  it = arch();
  ok(!!st && !onWall(st, 'D') && !!it[S.D.sid] && it[S.D.sid].lost === true && !('deadPid' in it[S.D.sid]), 'D 记成进程退出那一刻进程还活着：进 lost，不记 deadPid',
    JSON.stringify(it[S.D.sid] ? { lost: it[S.D.sid].lost, deadPid: it[S.D.sid].deadPid, deadStart: it[S.D.sid].deadStart, pid: S.D.pid } : null));
  reg(S.D, 'busy', S.D.at);                                             // 换回来：同号、同 startedAt
  st = await until(async () => { const s = await state(); return onWall(s, 'D') ? s : null; }, 6000);
  ok(!!st && !lostHas(st, 'D') && !arch()[S.D.sid], 'D 的登记换回来：回墙、lost 撤掉、归档条目删掉（记了 deadPid 的话会被当成死的、回不来）',
    JSON.stringify({ wall: !!st, lost: st ? lostHas(st, 'D') : null, item: !!arch()[S.D.sid] }));

  console.log('\n[6] 服务停掉、用同一份数据目录重起，A 的号还被占着');
  reuse(S.C.pid, S.A.pid);
  oldPid = sb.pid; process.kill(oldPid, 'SIGTERM');
  oldGone = !!(await until(async () => gone(oldPid), 10000));
  ok(oldGone, '旧服务停了（pid ' + oldPid + '）');
  const out2 = fs.openSync(path.join(sb.ROOT, 'server2.out'), 'w');
  srv2 = spawn(process.execPath, ['--import', pathToFileURL(PRE).href, SERVER], { env: sb.env, stdio: ['ignore', out2, out2] });
  fs.closeSync(out2);
  const h2 = await until(async () => { try { const h = await (await fetch(sb.url + '/health')).json(); return h.ok && h.pid === srv2.pid; } catch { return false; } }, 10000);
  ok(!!h2, '新服务起来了（同一份数据目录、同一个口令）');
  st = await until(async () => { try { const s = await state(); return onWall(s, 'C') ? s : null; } catch { return null; } }, 10000);   // C 上墙 = 扫过一轮了
  ok(!!st && !onWall(st, 'A') && lostHas(st, 'A'), '重启后第一轮扫描：A 不在墙上、lost 还在（旧代码重启后带着 busy 回墙）',
    JSON.stringify({ scanned: !!st, a: st && onWall(st, 'A') ? onWall(st, 'A').status : null, lost: st ? lostHas(st, 'A') : null }));
  let back6 = null;
  for (const end = Date.now() + 3000; Date.now() < end;) { const s = await state(); const w = onWall(s, 'A'); if (w && !back6) back6 = 'A:' + w.status; await sleep(300); }
  ok(back6 === null, '重启后 3 秒里 A 一直没回墙', 'back=' + back6);
} catch (e) {
  fail++; console.log('  FAIL 中途出错：' + (e && e.stack || e));
} finally {
  for (const c of kids) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  if (srv2 && srv2.exitCode === null && srv2.signalCode === null) {
    const ended = new Promise((r) => srv2.once('exit', r)); srv2.kill('SIGTERM');
    await Promise.race([ended, sleep(3000)]);
    if (srv2.exitCode === null && srv2.signalCode === null) srv2.kill('SIGKILL');
  }
  if (process.env.PR_KEEP) { process.env.SB_KEEP = '1'; console.log('留着：' + sb.ROOT + ' ' + PRE_DIR); }
  if (oldGone && !gone(oldPid)) {                                       // 旧服务的号已经给了别的进程：不让 sb.stop() 按号去杀，只删临时目录
    console.log('旧服务的号 ' + oldPid + ' 已被别的进程占了：不调 sb.stop()');
    if (!process.env.PR_KEEP) { fs.rmSync(sb.ROOT, { recursive: true, force: true }); fs.rmSync(sb.env.TMUX_TMPDIR, { recursive: true, force: true }); }
  } else await sb.stop();
  if (!process.env.PR_KEEP) fs.rmSync(PRE_DIR, { recursive: true, force: true });
}
console.log(`\n结果：${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
