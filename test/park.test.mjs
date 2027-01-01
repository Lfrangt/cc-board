// 闲窗口停放的影子阶段（park.mjs + server.mjs 的 park:start…park:end 段 + judge.mjs 的「在等谁」+ build.sh）：不起服务、不碰 tmux、不调模型，几秒跑完。
// 用法：node test/park.test.mjs [park.mjs] [server.mjs] [judge.mjs] [build.sh] [waiton-eval.mjs]（默认仓库里的；park-mutants.mjs 拿改坏的拷贝来跑）
// 环境变量 PARK_LAG_FIXTURE：事件循环延迟那一段用的大记录（park-mutants 先建一份给所有改坏版共用；没给就自己建、跑完删）。
// 来历：12/13 的规则表。影子阶段停不掉窗口：park.mjs 的 parkRound 只拿读的依赖，server.mjs 那一段按源码核没有停、打字、写归档、改转发的入口。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const [PARK = path.join(ROOT, 'park.mjs'), SERVER = path.join(ROOT, 'server.mjs'), JUDGE = path.join(ROOT, 'judge.mjs'), BUILD = path.join(ROOT, 'build.sh'), EVAL = path.join(HERE, 'waiton-eval.mjs')] = process.argv.slice(2);
const P = await import(pathToFileURL(path.resolve(PARK)).href);
const J = await import(pathToFileURL(path.resolve(JUDGE)).href);
let pass = 0, red = 0;
const ok = (cond, msg) => { if (cond) pass++; else { red++; console.log('  红 ' + msg); } };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'park-test-'));
const cleanup = [];
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} for (const f of cleanup) try { fs.rmSync(f, { force: true }); } catch {} });

// ── 1. 开关和压力 ──
ok(P.parkMode('shadow') === 'shadow', 'MS5 autoPark "shadow" → shadow');
ok(P.parkMode('on') === 'shadow', 'autoPark "on" 还没实现 → 按 shadow');
for (const v of [undefined, null, 'off', 'ON', 'Shadow', 'true', true, 1, 0, {}, [], { mode: 'shadow' }]) ok(P.parkMode(v) === 'off', 'MS5 autoPark ' + JSON.stringify(v) + ' → off');
for (const [p, want] of [[1, false], [2, true], [4, true], [3, false], [0, false], [null, false], [undefined, false], ['2', false], [NaN, false]]) ok(P.pressureGo(p) === want, 'M61 pressureGo(' + String(p) + ') → ' + want);

// ── 2. 规则（parkDue）──
const NOW = Date.parse('2026-12-13T20:00:00Z'), RES = '2026-12-13T16:00:00.000Z';
const S = (o = {}) => ({ sid: 'aaaaaaaa-1111', provider: 'claude', tmux: 'win-aa', status: 'idle', ask: null, alert: null, done: true, result: '交付', digest: { need: 'fyi' }, resultAt: RES, lastAt: RES, statusAt: 0, pid: 4242, regName: 'win-aa', title: 't', ...o });
const C = (o = {}) => ({ now: NOW, tmux: true, watching: false, snoozed: false, seat: null, chief: false, standing: null, keepWarm: false, kids: 0, autoArmed: false, subscribed: false, relayPending: 0, peerAt: 0,
  account: 'main', cwdOk: true, bgDirs: false, judged: { at: RES, v: { verdict: 'done' } }, waitOn: null, waitingPeerOn: false, retryMs: 3600000, timers: 'none', ...o });
const due = (s, c) => P.parkDue(S(s), C(c));
{ const r = due(); ok(r.ok === true && r.quiet === 4 * 3600000, '全都过 → ok，quiet 是 4 小时（' + JSON.stringify(r) + '）'); }
ok(due({ digest: { need: 'review' } }).ok === true, 'review 的交付也可以');
const HOLDS = [
  ['provider', { provider: 'codex' }, {}], ['provider', { provider: 'antigravity' }, {}], ['provider', { provider: 'droid' }, {}],
  ['not-tmux', { tmux: null }, {}], ['not-tmux', {}, { tmux: false }],
  ['not-delivered', { status: 'busy' }, {}], ['not-delivered', { status: 'waiting' }, {}], ['not-delivered', { ask: { id: 1 } }, {}], ['not-delivered', { alert: 'x' }, {}],
  ['not-delivered', { done: false }, {}], ['not-delivered', { result: null }, {}], ['not-delivered', { digest: null }, {}], ['not-delivered', { resultAt: 'x', lastAt: null }, {}],
  ['yours', { digest: { need: 'reply' } }, {}], ['need', { digest: { need: 'bg' } }, {}],
  ['snoozed', {}, { snoozed: true }],
  ['quiet', { lastAt: '2026-12-13T18:30:00.000Z' }, {}], ['quiet', { statusAt: NOW - 3600000 }, {}], ['quiet', { resultAt: '2026-12-13T18:01:00.000Z', lastAt: null }, { judged: { at: '2026-12-13T18:01:00.000Z', v: { verdict: 'done' } } }],
  ['watching', {}, { watching: true }], ['seat', {}, { seat: 'lead' }], ['chief', {}, { chief: true }], ['standing', {}, { standing: '学业' }], ['keepwarm', {}, { keepWarm: true }],
  ['kids', {}, { kids: 1 }], ['auto', {}, { autoArmed: true }], ['subscribed', {}, { subscribed: true }], ['relay', {}, { relayPending: 1 }],
  ['peer', {}, { peerAt: NOW - 3600000 }], ['account', {}, { account: null }], ['account', {}, { account: '' }], ['cwd', {}, { cwdOk: false }], ['bg', {}, { bgDirs: true }],
  ['judge', {}, { judged: null }], ['judge', {}, { judged: { at: 'old', v: { verdict: 'done' } } }], ['judge', {}, { judged: { at: RES, v: null } }], ['judge', {}, { judged: { at: RES, v: 'pending' } }],
  ['judge', {}, { judged: { at: RES, v: { verdict: 'maybe' } } }], ['yours', {}, { judged: { at: RES, v: { verdict: 'yours', ask: 'x' } } }],
  ['timers', {}, { timers: 'has' }], ['timers', {}, { timers: 'unknown' }], ['timers', {}, { timers: null }],
];
for (const [code, s, c] of HOLDS) { const r = due(s, c); ok(r.hold === code, `hold ${code}：${JSON.stringify({ ...s, ...c }).slice(0, 90)} → ${JSON.stringify(r).slice(0, 80)}`); }
ok(due({}, { peerAt: NOW - 2 * 3600000 - 1 }).ok === true, '2 小时以前和别的窗口说过话：可以');
ok(due({ lastAt: '2026-12-13T17:59:59.000Z' }).ok === true, '安静刚过 2 小时：可以');
// 定时排在判官之后、问小模型之前
ok(due({}, { timers: undefined }).need === 'scan', 'timers 没给 → 要扫');
ok(due({}, { timers: undefined, judged: null }).hold === 'judge', '判官还没判：先不扫（扫记录比读判官贵）');
const W = { judged: { at: RES, v: { verdict: 'waiting', why: '等 o3' } } };
ok(due({}, { ...W }).need === 'ask', 'waiting、还没问在等谁 → 要问');
ok(due({}, { ...W, timers: undefined }).need === 'scan', 'waiting：先扫定时再问小模型');
ok(due({}, { ...W, timers: 'has' }).hold === 'timers', 'waiting 有定时：不问、不停');
ok(due({}, { ...W, waitOn: { at: 'old', v: 'peer' } }).need === 'ask', '在等谁是上一次交付问的 → 重问');
ok(due({}, { ...W, waitOn: { at: RES, v: 'pending' } }).hold === 'waiton', '正在问：不停');
ok(due({}, { ...W, waitOn: { at: RES, v: 'peer' } }).hold === 'waiting-peer-off', 'peer 但 parkWaitingPeer 关着：不停');
ok(due({}, { ...W, waitOn: { at: RES, v: 'peer' }, waitingPeerOn: true }).ok === true, 'peer 且 parkWaitingPeer 开着：可以');
for (const v of ['time', 'external', 'unknown', 'weird']) ok(due({}, { ...W, waitOn: { at: RES, v, failAt: NOW - 60000 }, waitingPeerOn: true }).hold === 'waiting', `M58 在等 ${v}：不停`);
ok(due({}, { ...W, waitOn: { at: RES, v: 'unknown', failAt: NOW - 3600000 } }).need === 'ask', '问不出来满 JUDGE_RETRY_MS：再问');
ok(due({}, { ...W, waitOn: { at: RES, v: 'unknown', failAt: NOW - 3599000 } }).hold === 'waiting', '问不出来不满 1 小时：不重问');
// 12/13 代码审稿第 1 条：答出 unknown 的记录要走 askWaitOn 实际用的 waitOnRecord 生成，一小时内是 hold，不是每轮 ask
{ const ans = P.waitOnRecord(RES, { on: 'unknown', why: '看不出' }, '', NOW - 60000);
  ok(ans.v === 'unknown' && ans.failAt === NOW - 60000 && ans.why === '看不出', '答出 unknown：记 failAt = 答的那一刻（' + JSON.stringify(ans) + '）');
  ok(due({}, { ...W, waitOn: ans }).hold === 'waiting', '答出 unknown 1 分钟后：hold waiting，不重问（审稿第 1 条）');
  ok(due({}, { ...W, waitOn: ans, now: NOW + 3600000 }).need === 'ask', '答出 unknown 满 1 小时：再问');
  const fail = P.waitOnRecord(RES, null, '命令失败：x', NOW - 60000);
  ok(fail.v === 'unknown' && fail.failAt === NOW - 60000 && fail.why === '命令失败：x' && due({}, { ...W, waitOn: fail }).hold === 'waiting', '问不出来：记 failAt + 原因，1 小时内不重问');
  const peer = P.waitOnRecord(RES, { on: 'peer', why: '等 e0' }, '', NOW - 60000);
  ok(peer.v === 'peer' && peer.failAt === 0 && due({}, { ...W, waitOn: peer, waitingPeerOn: true }).ok === true, '答出 peer：照记，parkWaitingPeer 开着可以停'); }

// ── 3. 定时扫描（scanTimers）──
const iso = (ms) => new Date(ms).toISOString();
const A = (name, input = {}, at = NOW - 6 * 3600000) => JSON.stringify({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: 't' + Math.random(), name, input }] } });
const U = (text, at = NOW - 6 * 3600000) => JSON.stringify({ type: 'user', timestamp: iso(at), message: { content: [{ type: 'text', text }] } });
const plain = JSON.stringify({ type: 'assistant', timestamp: iso(NOW - 7 * 3600000), message: { content: [{ type: 'text', text: '你好' }] } });
let fx = 0;
const file = (lines, tail = '\n') => { const f = path.join(TMP, 'r' + (fx++) + '.jsonl'); fs.writeFileSync(f, lines.join('\n') + tail); return f; };
const scan = (f, st, o = {}) => P.scanTimers(f, st, { now: NOW, deadline: Date.now() + 60000, ...o });
const CASES = [
  ['none', [plain, plain]],
  ['has', [plain, A('CronCreate', { cron: '4 8 * * *', prompt: 'x' })]],
  ['none', [A('CronCreate', {}), A('CronDelete', { id: 'a' })]],
  ['has', [A('CronCreate', {}), A('CronCreate', {}), A('CronDelete', { id: 'a' })]],
  ['has', [A('ScheduleWakeup', { delaySeconds: 600 }, NOW - 600000)]],
  ['none', [A('ScheduleWakeup', { delaySeconds: 600 }, NOW - 2 * 3600000)]],
  ['none', [A('ScheduleWakeup', { stop: true }, NOW - 60000)]],
  ['has', [A('Monitor', { command: 'x' }, NOW - 3600000)]],
  ['none', [A('Monitor', { command: 'x' }, NOW - 2 * 86400000)]],
  ['has', [A('Bash', { command: 'x', run_in_background: true })]],
  ['none', [A('Bash', { command: 'x', run_in_background: true }), U('<task-notification>\n<task-id>b1</task-id>\n</task-notification>')]],
  ['has', [A('Bash', { command: 'x', run_in_background: true }), A('Bash', { command: 'y', run_in_background: true }), U('<task-notification>x</task-notification>')]],
  ['none', [A('Bash', { command: 'x', run_in_background: false })]],
  ['has', [A('Bash', { command: 'x', run_in_background: true }), JSON.stringify({ type: 'assistant', timestamp: iso(NOW), message: { content: [{ type: 'text', text: '等 <task-notification> 来' }] } })]],
  ['none', [JSON.stringify({ type: 'user', timestamp: iso(NOW), message: { content: [{ type: 'tool_result', content: '用 CronCreate 定了' }] } })]],
  ['none', ['{坏行 CronCreate', plain, '']],
  ['has', [A('Bash', { command: 'x', run_in_background: true }), JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(NOW), content: '<task-notification>x</task-notification>' })]],
];
for (const [want, lines] of CASES) { const r = await scan(file(lines)); ok(r.state === want, `扫描 ${want}：${lines.map((l) => (l.match(/"name":"(\w+)"|task-notification|坏行/) || ['plain'])[0]).join(',')} → ${r.state}`); }
// 小块读（7 字节）和整块读结果一样：行在块中间断开也认得出
{ const lines = [plain, A('CronCreate', {}), plain, A('CronDelete', {}), A('CronCreate', {})]; const f = file(lines);
  const a = await scan(f), b = await scan(f, null, { chunk: 7 }); ok(a.state === 'has' && b.state === 'has' && b.st.cc === 2 && b.st.cd === 1 && b.st.off === fs.statSync(f).size, '7 字节一块：计数和位置都对（' + JSON.stringify(b.st && { cc: b.st.cc, cd: b.st.cd, off: b.st.off }) + '）'); }
// 续扫：只读新加的部分，计数接着算
{ const f = file([A('CronCreate', {})]); const r1 = await scan(f); fs.appendFileSync(f, A('CronDelete', {}) + '\n'); const r2 = await scan(f, r1.st);
  ok(r1.state === 'has' && r2.state === 'none' && r2.st.cc === 1 && r2.st.cd === 1, '续扫：前面的 CronCreate 记着，新加的 CronDelete 抵掉'); }
// 最后一行还没写完（没有换行）：不算、位置停在它前面；写完再扫才算
{ const line = A('CronCreate', {}); const f = file([plain, line.slice(0, 20)], ''); const r1 = await scan(f);
  ok(r1.state === 'none' && r1.st.off === Buffer.byteLength(plain) + 1, '没写完的最后一行不算，位置停在它前面（off=' + (r1.st && r1.st.off) + '）');
  fs.appendFileSync(f, line.slice(20) + '\n'); const r2 = await scan(f, r1.st); ok(r2.state === 'has' && r2.st.cc === 1, '写完以后接着扫，认出那条 CronCreate'); }
// 文件变短（被重写）：从头扫，旧计数清零
{ const f = file([A('CronCreate', {}), A('CronCreate', {}), plain]); const r1 = await scan(f); fs.writeFileSync(f, plain + '\n'); const r2 = await scan(f, r1.st);
  ok(r1.st.cc === 2 && r2.state === 'none' && r2.st.cc === 0 && r2.st.off === Buffer.byteLength(plain) + 1, '文件变短：从头扫，计数清零'); }
// 换了文件（inode 变了），长度不变短：也从头扫
{ const f = file([A('CronCreate', {})]); const r1 = await scan(f); const g = f + '.new'; fs.writeFileSync(g, [plain, plain, plain].join('\n') + '\n'); fs.renameSync(g, f); const r2 = await scan(f, r1.st);
  ok(r2.state === 'none' && r2.st.cc === 0, 'inode 变了：从头扫（' + JSON.stringify(r2.st && { cc: r2.st.cc, ino: r2.st.ino === r1.st.ino }) + '）'); }
// 时间到了：没扫完的按 unknown，位置留着
{ const f = file([plain, A('CronCreate', {})]); const r = await scan(f, null, { deadline: Date.now() - 1 }); ok(r.state === 'unknown', '截止时刻已过：unknown（不停）'); }
{ const r = await scan(path.join(TMP, 'nope.jsonl')); ok(r.state === 'unknown', '记录文件不在：unknown'); const r2 = await P.scanTimers(null, null); ok(r2.state === 'unknown', '没有记录路径：unknown'); }
{ const big = JSON.stringify({ type: 'user', timestamp: iso(NOW), message: { content: [{ type: 'text', text: 'x'.repeat(5000) }] } }); const f = file([big]);
  const r = await scan(f, null, { chunk: 1024, lineMax: 2048 }); ok(r.state === 'unknown', '一行比 lineMax 还长：unknown'); }
ok(P.timerState(null, NOW) === 'unknown', 'timerState 没有状态 → unknown');

// ── 4. 扫大记录时不卡住服务（规则表：事件循环延迟 < 200 ms）──
// 200 MB：48 MB 时整读的改坏版只卡 300 ms 上下、机器忙时抓不稳（12/13 实测），照甲 3 加到 200 MB 以上。park-mutants.mjs 建的那份要同样大。
const LAG_MB = 200;
{
  let lag = process.env.PARK_LAG_FIXTURE;
  if (!lag || !fs.existsSync(lag)) {
    lag = path.join(TMP, 'lag.jsonl');
    const pad = Array.from({ length: 60 }, (_, i) => ({ k: 'v' + i, n: i, CronCreate: false }));
    const line = JSON.stringify({ type: 'assistant', timestamp: iso(NOW - 9e6), message: { content: [{ type: 'tool_use', id: 'x', name: 'Read', input: { pad } }] } }) + '\n';
    const fd = fs.openSync(lag, 'w'); const block = line.repeat(Math.ceil((1 << 20) / line.length)); for (let i = 0; i < LAG_MB; i++) fs.writeSync(fd, block); fs.closeSync(fd);
  }
  let max = 0, last = Date.now(); const iv = setInterval(() => { const t = Date.now(); if (t - last > max) max = t - last; last = t; }, 10);
  await new Promise((r) => setTimeout(r, 30)); max = 0; last = Date.now();
  const t0 = Date.now(); const r = await P.scanTimers(lag, null, { now: NOW, deadline: Date.now() + 120000 }); const took = Date.now() - t0;
  const t = Date.now(); if (t - last > max) max = t - last; clearInterval(iv);
  ok(r.state === 'none' && r.st.off === fs.statSync(lag).size, `MS2 大记录扫完（${(fs.statSync(lag).size / 1048576).toFixed(0)} MB，${took} ms）`);
  console.log(`  （扫 ${(fs.statSync(lag).size / 1048576).toFixed(0)} MB 用了 ${took} ms，事件循环最长卡 ${max} ms）`);
  ok(max < 200, `MS2 扫 ${(fs.statSync(lag).size / 1048576).toFixed(0)} MB 时事件循环最长卡 ${max} ms（要 < 200）`);
}

// ── 5. 窗格（parkPaneGate）和轮换（pickBatch）──
const G = (out, box = true, okk = true) => P.parkPaneGate({ ok: okk, out, box });
ok(G('P 0') === null, '一个窗格、不在模式里、没客户端、输入框空 → 可以');
ok(G('P 0', true, false) === 'tmux-unknown', 'tmux 读不出 → 不停');
ok(G('') === 'tmux-unknown', '一行都没有 → 不停');
ok(G('P 0\nX 1') === 'tmux-unknown', '认不出的行 → 不停');
ok(G('P 0\nP 0') === 'split', '分屏 → 不停');
ok(G('P 1') === 'pane-mode', 'copy-mode → 不停');
ok(G('P 0\nC 1') === 'client', '有客户端连着（不管多久没按键）→ 不停');
ok(G('P 0', false) === 'input', '输入框有字 → 不停');
ok(G('P 0', null) === 'input', '输入框读不出 → 不停');
{ const mk = (sid, quiet) => ({ s: { sid }, quiet }); const c = [mk('a', 5), mk('b', 9), mk('c', 7), mk('d', 1)];
  const lp = new Map(); const b1 = P.pickBatch(c, lp).map((x) => x.s.sid); ok(b1.join() === 'b,c,a', '第一轮：安静久的先（' + b1 + '）');
  for (const x of b1) lp.set(x, 100); const b2 = P.pickBatch(c, lp).map((x) => x.s.sid); ok(b2[0] === 'd' && b2.length === 3, '第二轮：没读过的 d 先（' + b2 + '）'); }

// ── 6. 一轮影子（parkRound）：只用读的依赖，问小模型每轮最多一次，压力 1 档什么都不做 ──
function fakeDeps(o = {}) {
  const calls = { pressure: 0, skip: 0, ctx: 0, scan: 0, ask: [], pane: [] };
  const d = {
    mode: 'shadow', now: NOW, sessions: [], lastPane: new Map(), deadline: Date.now() + 60000,
    pressure: () => { calls.pressure++; return 2; }, skip: () => { calls.skip++; return null; },
    ctx: (s) => { calls.ctx++; return C({ timers: undefined, ...(s.c || {}) }); },
    scan: async (s) => { calls.scan++; return s.timers || 'none'; },
    canAsk: () => true, askWaitOn: (s) => { calls.ask.push(s.sid); return new Promise(() => {}); },
    pane: async (s) => { calls.pane.push(s.sid); return { ok: true, out: s.paneOut || 'P 0', box: true }; },
    ...o,
  };
  return { d, calls };
}
const SS = (sid, o = {}, c = {}) => ({ ...S({ sid, ...o }), c });
{ const { d, calls } = fakeDeps({ mode: 'off', sessions: [SS('a1aaaaaa')] }); const r = await P.parkRound(d); ok(calls.pressure === 0 && calls.ctx === 0 && r.would.length === 0, 'off：连压力都不读'); }
for (const p of [1, null, 3]) { const { d, calls } = fakeDeps({ pressure: () => { calls.pressure++; return p; }, sessions: [SS('a1aaaaaa'), SS('b1bbbbbb', {}, W)] }); const r = await P.parkRound(d);
  ok(calls.pressure === 1 && calls.skip === 0 && calls.ctx === 0 && calls.scan === 0 && calls.ask.length === 0 && calls.pane.length === 0 && r.would.length === 0, `压力 ${p}：只读了压力，别的都没做（${JSON.stringify(calls)}）`); }
{ const { d, calls } = fakeDeps({ skip: () => { calls.skip++; return 'judge-off'; }, sessions: [SS('a1aaaaaa')] }); const r = await P.parkRound(d); ok(r.skip === 'judge-off' && calls.ctx === 0 && r.would.length === 0, '整轮不判的原因（判官关着等）：一个会话都不看'); }
{
  const judged0 = { at: RES, v: { verdict: 'waiting', why: '等' } }, snap = JSON.stringify(judged0);
  const sessions = [SS('a1aaaaaa'), SS('b1bbbbbb', {}, { judged: judged0 }), SS('c1cccccc', {}, { judged: judged0 }), SS('d1dddddd', { timers: 'has' }), SS('e1eeeeee', { paneOut: 'P 0\nC 5' }), SS('f1ffffff', { lastAt: '2026-12-13T18:00:00.000Z' }), SS('g1gggggg', { lastAt: '2026-12-13T17:00:00.000Z' }), SS('h1hhhhhh', { lastAt: '2026-12-13T16:30:00.000Z' })];
  const { d, calls } = fakeDeps({ sessions });
  const r = await P.parkRound(d);
  ok(calls.ask.length === 1 && calls.ask[0] === 'b1bbbbbb', '每轮最多问 1 次小模型（问了 ' + calls.ask.join() + '）');
  ok(r.holds.some((h) => h.s.sid === 'c1cccccc' && h.hold === 'waiton'), '第二个要问的这一轮不问，记 waiton');
  ok(r.holds.some((h) => h.s.sid === 'd1dddddd' && h.hold === 'timers'), '有定时的不停');
  ok(calls.pane.length === 3, '每轮最多读 3 个窗格（读了 ' + calls.pane.length + '）');
  ok(r.cands === 5 && r.holds.filter((h) => h.hold === 'later').length === 2, '规则都过了的 5 个：3 个读窗格，2 个 later（' + r.cands + '）');
  ok(JSON.stringify(judged0) === snap, '判官的答案一个字没动');
  const first = new Set(calls.pane);
  const r2 = await P.parkRound({ ...d, now: NOW + 60000 }); const second = calls.pane.slice(3);
  ok(second.filter((x) => !first.has(x)).length === 2, '第二轮先读上一轮没读到的两个（' + second + '）');
  const all = [...r.would, ...r2.would].map((w) => w.s.sid); ok(all.includes('a1aaaaaa') && !all.includes('e1eeeeee'), '有客户端连着的 e 不进 would（' + all + '）');
  ok(r2.holds.some((h) => h.s.sid === 'e1eeeeee' && h.hold === 'pane-client') || r.holds.some((h) => h.s.sid === 'e1eeeeee' && h.hold === 'pane-client'), 'e 记 pane-client');
}
{ const { d, calls } = fakeDeps({ canAsk: () => false, sessions: [SS('b1bbbbbb', {}, W)] }); await P.parkRound(d); ok(calls.ask.length === 0, '判官正忙（canAsk 假）：不问'); }
{ const { d, calls } = fakeDeps({ deadline: Date.now() - 1, sessions: [SS('a1aaaaaa')] }); const r = await P.parkRound(d); ok(calls.scan === 0 && r.holds[0] && r.holds[0].hold === 'timers', '这一轮时间到了：不再扫，按有定时记'); }
// park.mjs 本身不写文件、不起进程：真扫一份记录、跑完一轮，临时目录里只有夹具
{ const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-data-')); cleanup.push(dir);
  const f = path.join(dir, 's.jsonl'); fs.writeFileSync(f, plain + '\n');
  const { d } = fakeDeps({ sessions: [SS('a1aaaaaa')], scan: async (s, dl) => (await P.scanTimers(f, null, { now: NOW, deadline: dl })).state });
  const r = await P.parkRound(d); ok(r.would.length === 1, '真扫记录的一轮：会停 1 个'); ok(fs.readdirSync(dir).join() === 's.jsonl', 'MS1 跑完一轮，数据目录里只有原来的文件（' + fs.readdirSync(dir).join() + '）');
  fs.rmSync(dir, { recursive: true, force: true }); }
const PSRC = fs.readFileSync(PARK, 'utf8');
for (const w of ['writeFile', 'appendFile', 'renameSync', 'rename(', 'unlink', 'mkdir', 'rmSync', 'child_process', 'spawn(', 'spawnSync', 'execSync', 'execFile', 'fetch(', 'node:http', "from './"]) ok(!PSRC.includes(w), 'MS1 park.mjs 里没有 ' + w);

// ── 7. server.mjs 的 park:start…park:end 段（按源码核：影子停不掉窗口、改不了消息）──
const SRV = fs.readFileSync(SERVER, 'utf8');
const a = SRV.indexOf('// park:start'), b = SRV.indexOf('// park:end');
ok(a > 0 && b > a && SRV.indexOf('// park:start', a + 1) < 0 && SRV.indexOf('// park:end', b + 1) < 0, 'server.mjs 里正好一段 park:start…park:end');
const BLK = a > 0 && b > a ? SRV.slice(a, b) : '';
for (const w of ['stopSession', 'archiveSession', 'scheduleStop', 'sendTo', 'send-keys', 'kill-session', 'kill-server', 'archive.items', 'parked.json', 'park-spool', 'relayQ.add', 'judged.set', 'autoJudged.set', 'saveSpawns', 'pruneSpawns', 'saveJudged', 'unarchive', '/api/send', 'park-route', 'settings.json'])
  ok(BLK && !BLK.includes(w), 'MS1 影子那一段没有 ' + w);
for (const [k, re] of [['snoozes', /snoozes\[[^\]]*\]\s*=(?!=)|delete snoozes/], ['spawns', /spawns\[[^\]]*\]\s*=(?!=)|delete spawns/], ['waitOn 以外的 judged', /judged\.(set|delete|clear)\(/], ['relayQ 写', /relayQ\.(?!pendingFor\(|heldFor\(|get\()\w+\(/]])
  ok(BLK && !re.test(BLK), 'MS1 影子那一段不改 ' + k);
{ const cmds = [...BLK.matchAll(/tmuxFor\([^,]+,\s*\[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/'([a-z-]+|;)'/g)].map((x) => x[1]).filter((x, i, arr) => x !== ';' && (i === 0 || arr[i - 1] === ';')));
  ok(cmds.length >= 3 && cmds.every((c) => ['capture-pane', 'list-panes', 'list-clients', 'display-message'].includes(c)), 'MS1 影子只用读的 tmux 命令（' + cmds.join() + '）');
  ok(!/\btmux\(/.test(BLK.replace(/tmuxFor\(/g, '')), 'MS1 影子不直接调 tmux()'); }
{ const f = BLK.slice(BLK.indexOf('async function askWaitOn'), BLK.indexOf('\n}\n', BLK.indexOf('async function askWaitOn')));
  const iBusy = f.indexOf('judgeBusy = true'), iAwait = f.indexOf('await ');
  ok(iBusy > 0 && iAwait > iBusy, '甲 4 askWaitOn 在第一个 await 之前同步占住 judgeBusy');
  ok(/\} finally \{ judgeBusy = false; \}/.test(f), '甲 4 askWaitOn 在 finally 里放开 judgeBusy');
  ok(/waitOn\.set\(s\.sid, waitOnRecord\(at, v, err, Date\.now\(\)\)\);/.test(f), '甲 4 / 审稿第 1 条 askWaitOn 的记录走 park.mjs 的 waitOnRecord（答出 unknown 也记 failAt）');
  ok(/parkSave\(WAITON_FILE/.test(f), '甲 4 答案落盘（waiton.json）');
  ok(!/judged\.set|\.v = /.test(f), 'M59 askWaitOn 不改判官的答案'); }
ok(/function parkSave[\s\S]{0,400}const tmp = file \+ '\.tmp'; fs\.writeFileSync\(tmp, [^;]+\); fs\.renameSync\(tmp, file\);/.test(BLK), 'M97 waiton.json / park-scan.json 先写临时文件再 rename');
ok(/if \(cf\.mode === 'off' \|\| parkBusy \|\| !panesAt\) return;\n  parkBusy = true;\n  try \{/.test(BLK) && /\} finally \{ parkBusy = false; \}\n\}/.test(BLK), '甲 3 watchPark 有重入锁，finally 放开');
ok(/deadline: now \+ PARK_ROUND_MS/.test(BLK), '甲 3 每轮扫定时有截止时刻');
ok(/if \(now - parkCfg\.at < PARK_CFG_MS\) return parkCfg\.v;/.test(BLK) && /const PARK_CFG_MS = 10000;/.test(BLK) && /fs\.readFileSync\(CONFIG_FILE, 'utf8'\)/.test(BLK), 'MS4 autoPark 每 10 秒热读 config.json');
ok(/v = \{ mode: parkMode\(raw\)/.test(BLK), 'MS5 autoPark 经 parkMode 认（别的值都是 off）');
for (const [k, re] of [['judge-off', /if \(!judgeOn\(\)\) return 'judge-off';/], ['spawns-bad', /if \(spawnsBad\) return 'spawns-bad';/], ['standing-unset', /if \(!standingOn\(\)\) return 'standing-unset';/], ['standing-bad', /if \(!stand\.ok\) return 'standing-bad';/], ['org-bad', /if \(orgBad\) return 'org-bad';/], ['accounts-loading', /if \(smallModelWaits\(\)\) return 'accounts-loading';/]])
  ok(re.test(BLK), `整轮不判：${k}（M69 判官关着、M70 没配常设岗位、M6 spawn.json 读坏）`);
ok(/canAsk: \(\) => !judgeBusy,/.test(BLK), '甲 4 判官正忙时不问');
ok(/waitingPeerOn: cf\.peer,/.test(BLK), 'M119 parkWaitingPeer 照 config 传给 parkDue（不写死成 true）');
ok(/if \(!rem\) out\.park = parkView\(\);/.test(SRV) && !/out\.park = parkView\(\);/.test(SRV.replace('if (!rem) out.park = parkView();', '')), '甲 2c /api/state 的 park 字段手机端口不给');
ok(/scrubTmuxEnv\(\); parkLoop\(\);/.test(SRV), '启动时开 parkLoop');
ok(/setTimeout\(parkLoop, PARK_TICK_MS\)/.test(BLK), 'parkLoop 每 PARK_TICK_MS 一轮');
// 甲 2a：spawnsBad 只是旁路标志，spawns 那一行原样
ok(SRV.includes("let spawns = {}; try { const j = JSON.parse(fs.readFileSync(SPAWN_FILE, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) spawns = j; } catch {}\n"), '甲 2a spawns 的加载原样没动');
ok(/const spawnsBad = \(\(\) => \{ try \{ const j = JSON\.parse\(fs\.readFileSync\(SPAWN_FILE, 'utf8'\)\); return !\(j && typeof j === 'object' && !Array\.isArray\(j\)\); \} catch \(e\) \{ return e\.code !== 'ENOENT'; \} \}\)\(\);/.test(SRV), '甲 2a spawnsBad：读坏了才算，没有文件不算');
ok(/b\.name === 'SendMessage' && b\.input[\s\S]{0,400}b\.input\.notify_when_idle === true/.test(SRV), 'E13 apply() 记 notify_when_idle 订阅');

// ── 8. judge.mjs：另问一次「在等谁」，自动收工那份提示词一个字不动 ──
ok(crypto.createHash('sha256').update(J.JUDGE_PROMPT).digest('hex') === 'd8e392840f3d9eeb9c5b93b9de7ffb22b68968137ac05eef88042bed1bca4ac9', '自动收工的 JUDGE_PROMPT 和定稿一字不差（真要改，先重考自动收工的离线题，再改这里的哈希）');
const wa = J.waitOnArgs(); ok(wa[wa.indexOf('--system-prompt') + 1] === J.WAIT_ON_PROMPT && wa[wa.indexOf('--tools') + 1] === '' && wa[wa.indexOf('--setting-sources') + 1] === '' && wa.includes('--no-session-persistence'), 'waitOnArgs：不带工具、不读设置、不存会话、系统提示是 WAIT_ON_PROMPT');
const res = (x) => JSON.stringify({ result: typeof x === 'string' ? x : JSON.stringify(x) });
for (const on of ['peer', 'time', 'external', 'unknown']) ok((J.parseWaitOn(res({ on, why: '理由' })) || {}).on === on, 'parseWaitOn 认 ' + on);
ok((J.parseWaitOn(res('答：{"on":"peer","why":"等 o3"} 完')) || {}).on === 'peer', 'parseWaitOn：JSON 前后有字也认');
for (const bad of [res({ on: 'Peer' }), res({ on: 'khalil' }), res({ verdict: 'done' }), res('没有 JSON'), JSON.stringify({ is_error: true, result: '{"on":"peer"}' }), '不是 json', '', JSON.stringify({ result: 3 })])
  ok(J.parseWaitOn(bad) === null, 'parseWaitOn 认不出 → null：' + bad.slice(0, 50));

// ── 8b. 离线考题脚本的判分（S4 / M87：非 peer 判成 peer 必须报不过）：跑它的 --selftest，不调模型 ──
{ const r = spawnSync(process.execPath, [EVAL, '--selftest'], { encoding: 'utf8', timeout: 60000, env: { ...process.env, CCB_ROOT: ROOT } });
  ok(r.status === 0, 'M87 waiton-eval --selftest 全过（' + String(r.stdout || r.stderr || '').trim().split('\n').slice(-2).join(' | ').slice(0, 160) + '）'); }

// ── 9. build.sh：三张表和 node --check 串（规则表；mutants-sync 也核拷贝表）──
const BSH = fs.readFileSync(BUILD, 'utf8');
ok(/push_live\(\)\s*\{[^\n]*\bpark\.mjs\b[^\n]*"\$LIVE\/"/.test(BSH), 'M90 build.sh push_live 拷 park.mjs');
ok(/\/bin\/cp [^\n]*\bpark\.mjs\b[^\n]*"\$STAGE\/Contents\/Resources\/"/.test(BSH), 'M90 build.sh 整包拷 park.mjs');
{ const up = BSH.slice(BSH.indexOf('if [ "$1" = "update" ]; then'), BSH.indexOf('\nfi\n', BSH.indexOf('if [ "$1" = "update" ]; then')));
  ok(/\n  "\$NODE" --check park\.mjs /.test(up), 'M90b build.sh update 分支 node --check park.mjs'); }
ok(/二十八个文件/.test(BSH) && /standing\.mjs \/ park\.mjs \//.test(BSH), 'build.sh 开头注释的文件数和清单跟上');

console.log(`park.test：${pass} 过 / ${red} 红`);
process.exit(red ? 1 : 0);
