/**
 * [INPUT]: reboot.mjs 纯规则、内存 RelayQueue。抽出服务与界面函数，注入假状态和时钟。
 * [OUTPUT]: 打印每条断言和汇总。--mutants 逐个验证原文唯一且改坏后出现断言失败。
 * [POS]: 守住重启补记、接回停止、开窗异常回退和写盘顺序。真实进程由 autoresume.test.mjs 验证。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const self = fileURLToPath(import.meta.url), here = path.dirname(self);
const args = process.argv.slice(2), ix = args.indexOf('--server');
const src = args[0] && !args[0].startsWith('--') ? path.resolve(args[0]) : path.join(here, '../reboot.mjs');
const srv = ix < 0 ? path.join(here, '../server.mjs') : path.resolve(args[ix + 1]);
const fileArg = (flag, file) => args.includes(flag) ? path.resolve(args[args.indexOf(flag) + 1]) : path.join(here, '..', file);
const queueFile = fileArg('--relay', 'relay.mjs'), uiFile = fileArg('--ui', 'ui.html');
const { RelayQueue } = await import(pathToFileURL(queueFile));
const R = await import(pathToFileURL(src));
let pass = 0, fail = 0;
function check(label, got, want) {
  if (isDeepStrictEqual(got, want)) { pass++; console.log('ok   ' + label); }
  else { fail++; console.log('FAIL ' + label, { got, want }); }
}

const boot = '01234567-89AB-CDEF-0123-456789ABCDEF', bootNow = 'ABCD1234-A0BC-1234-1234-EEEEEEEEEEEE';
const id = 'rabcd1234a0bc', now = 2e12, hour = 3600000;
check('四个阈值', [R.SNAP_MAX_AGE, R.PRESSURE_MAX_AGE, R.BREAKER_N, R.TRIPS_MAX], [6 * hour, 120000, 3, 3]);
check('编号统一大写', R.parseBootId(boot.toLowerCase()), boot);
check('编号去空白', R.parseBootId(' \t' + boot + '\n'), boot);
for (const s of [null, 3, '', boot + '0', boot.slice(1), boot.replace('A', 'G'), boot.replaceAll('-', ''), 'prefix' + boot]) {
  check('错误编号 ' + s, R.parseBootId(s), null);
}
check('批号取前十二位', R.batchId(bootNow), id);
check('错误编号没有批号', R.batchId('abc'), null);
check('开机时间换算到毫秒', R.parseBootAt('{ sec = 1999999999, usec = 912345 } Thu Dec 1'), now - 88);
check('假开机时间秒或毫秒', [R.parseBootAt('2000000000'), R.parseBootAt(String(now))], [now, now]);
check('开机时间缺失不误删', R.oldRegistration({ startedAt: now - 1 }, R.parseBootAt('?')), false);
check('登记早于开机', R.oldRegistration({ startedAt: now - 1 }, now), true);
check('恰好开机时登记有效', R.oldRegistration({ startedAt: now }, now), false);
check('只认数字毫秒', [String(now - 1), 0, -1, NaN, -Infinity].map(startedAt => R.oldRegistration({ startedAt }, now)), [false, false, false, false, false]);
const originalTZ = process.env.TZ;
try {
  for (const tz of ['Asia/Shanghai', 'America/Edmonton']) {
    process.env.TZ = tz;
    const startedAt = Date.UTC(2026, 11, 17, 5, 42, 30);
    const current = { startedAt, procStart: 'Thu Dec 17 05:42:30 2026' };
    const old = { startedAt: startedAt - 24 * hour, procStart: 'Wed Dec 16 05:42:30 2026' };
    const bootAt = startedAt - 2 * hour;
    check('开机两小时后登记 ' + tz, R.oldRegistration(current, bootAt), false);
    check('隔夜旧登记 ' + tz, R.oldRegistration(old, bootAt), true);
    check('不能只凭进程时间 ' + tz, R.oldRegistration({ procStart: current.procStart }, startedAt + 10 * hour), false);
  }
} finally {
  if (originalTZ === undefined) delete process.env.TZ;
  else process.env.TZ = originalTZ;
}
check('缺时间保留原判定', R.oldRegistration({}, now), false);
const missing = R.classifyArchive({ code: 'ENOENT' });
check('归档缺失', missing, { state: 'missing' });
check('读错不能当缺失', R.classifyArchive({ code: 'EIO' }), { state: 'bad', why: 'EIO' });
const a = { items: { a: { state: 'archiving' } }, crashes: {} };
check('归档原样返回', R.classifyArchive({ text: JSON.stringify(a) }), { state: 'ok', data: a });
for (const text of ['{', 'null', '[]', 'true', '{}', '{"items":null}', '{"items":[]}', '{"items":"a"}']) {
  const bad = R.classifyArchive({ text });
  check('坏归档 ' + text, [bad.state, !!bad.why], ['bad', true]);
}
const data = { v: 1, boot, at: now - 1, items: { a: { tmux: 'w1', pid: 42, panePid: 43, provider: 'claude' } } };
const live = (o = {}) => R.parseLive(JSON.stringify({ ...data, ...o }));
check('快照原样返回', live(), { ok: true, data });
check('半截快照', R.parseLive('{').ok, false);
for (const o of [{ v: 0 }, { v: '1' }, { boot: 4 }, { at: null }, { at: '4' }, { items: null }, { items: [] }]) {
  check('快照拒绝 ' + JSON.stringify(o), live(o).ok, false);
}
const entries = new Map([['a', 1], ['b', 2], ['c', 3], ['d', 4]]);
const archived = { a: { state: 'archiving' }, b: { state: 'archived' } }, leaving = new Map([['c', now]]);
check('快照排除所有归档', R.snapshotItems(entries, { archived, leaving: new Map() }), { c: 3, d: 4 });
check('快照排除主动退出', R.snapshotItems(entries, { archived: {}, leaving }), { a: 1, b: 2, d: 4 });
check('快照不动来源', entries.size, 4);
const lines = 't start w1 pid=1\nt end w1 pid=1 exit 0\nt end w2 pid=2 signal 9 KILL\n';
check('正常退出和信号都算', R.endedNames(lines), new Set(['w1', 'w2']));
check('同名只看最后一行', R.endedNames(lines + 't start w1 pid=3\n'), new Set(['w2']));
check('忽略无关行', R.endedNames('t end w1 ???\nnot a record'), new Set());

// §5 先判整批，再对照存盘、运行时压力和热开关。
const plan = (o = {}) => R.rebootPlan({ archive: { state: 'missing' }, bootNow, now, on: true, live: live(), ...o });
const decision = o => { const p = plan(o); return [p.record, p.auto, p.why, p.aside]; };
const go = [true, true, null, false], skip = [false, false, null, false];
check('首次装机也能补记', decision(), go);
check('未提供开关只补记', decision({ on: undefined }), [true, false, null, false]);
check('配置读不到仅补记', decision({ on: R.resumeOn(null) }), [true, false, null, false]);
check('配置不合法仅补记', decision({ on: R.resumeOn({ autoResume: 'true' }) }), [true, false, null, false]);
check('新批编号', plan().id, id);
check('记录补记当时的开关', [plan().autoAtRecord, plan({ on: false }).autoAtRecord, plan({ live: live({ at: 0 }) }).autoAtRecord], [true, false, true]);
check('坏归档禁止补记', decision({ archive: R.classifyArchive({ text: '{}' }) }), [false, false, 'archive', true]);
check('坏归档优先于快照缺失', decision({ archive: { state: 'bad' }, live: { code: 'ENOENT' } }), [false, false, 'archive', false]);
check('快照缺失', decision({ live: { code: 'ENOENT' } }), skip);
for (const bad of [R.parseLive('{'), live({ v: 2 }), live({ items: [] }), { code: 'EPERM' }, live({ items: { x: null } })]) {
  check('快照不可用 ' + JSON.stringify(bad), decision({ live: bad }), [false, false, 'snapshot', true]);
}
check('本次编号未知', decision({ bootNow: null }), [false, false, 'boot', true]);
check('快照编号未知', decision({ live: live({ boot: '?' }) }), [false, false, 'boot', true]);
check('同次开机不补记', decision({ bootNow: boot.toLowerCase() }), skip);
check('已有批次不补记', decision({ crashes: { [id]: {} } }), skip);
check('无成员不成批', decision({ live: live({ items: {} }) }), skip);
check('六小时边界可接', decision({ live: live({ at: now - 6 * hour }) }), go);
check('过六小时仅补记', decision({ live: live({ at: now - 6 * hour - 1 }) }), [true, false, 'old', false]);
check('负年龄仅补记', decision({ live: live({ at: now + 1 }) }), [true, false, 'clock', false]);
check('年龄非数仅补记', decision({ now: NaN }), [true, false, 'clock', false]);
check('时间不是数只补记', decision({ live: live({ at: null }) }), [true, false, 'clock', false]);
check('时间无效且全在归档不成批', decision({ live: live({ at: null }), archived }), skip);
check('不明会话号不接', decision({ live: live({ items: { '../a': {} } }) }), [false, false, 'snapshot', true]);
check('退出记录读不到', decision({ ended: null }), [true, false, 'exitlog', false]);
check('无窗格不受退出记录影响', decision({ ended: null, live: live({ items: { x: {} } }) }), go);
check('退出日志不存在', decision({ ended: new Set() }), go);
check('名单读不到照接', decision({ standing: null }), go);
check('旧窗格清空进程号', plan().add.a.was, { tmux: 'w1', sock: null, pid: null });
const source = live();
plan({ live: source });
check('旧快照不变', source.data, data);
const mixed = live({ items: { a: {}, b: {}, c: {}, d: { tmux: 'w1' }, e: { provider: 'antigravity' }, f: { role: 'chief', mid: true } } });
const p = plan({ live: mixed, archived, leaving, ended: R.endedNames(lines), chief: 'd', standing: sid => sid === 'e' });
check('补记排除归档', p.skip.archived, ['a', 'b']);
check('补记排除主动退出', p.skip.leaving, ['c']);
check('只新增未归档条目', Object.keys(p.add), ['d', 'e', 'f']);
check('退出过的留在批里', [p.ended, p.add.d.ended], [['d'], true]);
check('列出 Antigravity', p.agy, ['e']);
check('点名总管优先', p.add.d.role, 'chief');
check('快照总管保留', p.add.f.role, 'chief');
check('常设名单生效', p.add.e.standing, true);
check('保留批号和忙闲', [p.add.f.crash, p.add.f.lost, p.add.f.idle, p.add.d.idle], [id, true, false, true]);
check('补记用当前时间', [p.add.d.archivedAt, p.add.d.lostAt], [now, now]);
check('档位', ['chief', 'lead', 'head', 'member', null].map(role => R.resumeRank({ role })), [0, 1, 1, 2, 2]);
check('常设升档', R.resumeRank({ standing: true }), 1);
const order = [{ lastAt: 4 }, { standing: true, lastAt: 3 }, { role: 'head', lastAt: 2 }, { role: 'chief', lastAt: 1 }];
check('总管先，同档按新到旧', order.sort((x, y) => R.resumeRank(x) - R.resumeRank(y) || y.lastAt - x.lastAt).map(x => x.lastAt), [1, 3, 2, 4]);

const gate = (ps, gap = 500, age = 0) => R.pressureGate(ps.map((p, i) => ({ p, at: now - age - gap * (ps.length - i - 1) })), now, { span: 500 });
check('双一放行', gate([1, 1]), { act: 'go', p: 1 });
check('单一再等', gate([1]), { act: 'wait', p: 1 });
check('二档等', gate([1, 2]), { act: 'wait', p: 2 });
check('降到一档再等一次', gate([1, 2, 1]).act, 'wait');
check('间隔不足', gate([1, 1], 499).act, 'wait');
check('过期再等', gate([1, 1], 500, 120001).act, 'wait');
check('两分钟整', gate([1, 1], 500, 120000).act, 'go');
check('读数在未来', gate([1, 1], 500, -1).act, 'wait');
for (const n of [4, 0, null, 3, '1']) check('压力停 ' + JSON.stringify(n), gate([1, n]), { act: 'stop', p: n });
const step = (...events) => events.reduce(R.breakerStep, { fails: 0 });
check('两次失败不停', step('fail', 'fail'), { fails: 2, stop: false });
check('三次熔断', step('fail', 'fail', 'fail'), { fails: 3, stop: true });
check('成功清零', step('fail', 'fail', 'ok', 'fail'), { fails: 1, stop: false });
check('不明跳过', step('fail', 'none', 'fail'), { fails: 2, stop: false });
const observed = (seen, elapsed, pane, auto = true) => R.resumeOutcome({ seen, elapsed, pane, auto });
check('短暂登记不能删归档', observed(true, 11999, true), 'wait');
check('登记后又退出算失败', observed(false, 12000, false), 'fail');
check('登记满观察期才成功', observed(true, 12000, true), 'ok');
check('有窗格却无登记仍等', observed(false, 12001, true), 'wait');
check('手点登记照旧上墙', observed(true, 500, true, false), 'ok');
const batch = { state: 'stopped', why: 'restart', at: now - 1, boot: bootNow, reboot: true, autoAtRecord: true, auto: { trips: 0 } };
const next = (o, on = true) => R.autoNext({ ...batch, ...o }, { bootNow, now, on });
check('新批自动开始', next({ state: 'new', why: null }), true);
check('事后开关不补开', next({ state: 'new', why: null, autoAtRecord: false }), false);
check('旧批无开关记录不补开', next({ autoAtRecord: undefined }), false);
check('关着补记不能续排', next({ autoAtRecord: false }), false);
check('重启继续', next({}), true);
check('前两次熔断继续', next({ why: 'breaker', auto: { trips: 2 } }), true);
check('第三次熔断停', next({ why: 'breaker', auto: { trips: 3 } }), false);
check('恰好一天不再接', next({ at: now - 24 * hour }), false);
check('过一天不再接', next({ at: now - 25 * hour }), false);
check('收起不接', next({ state: 'dismissed' }), false);
check('不同开机不接', next({ boot }), false);
check('熔断记录坏了不接', next({ auto: {} }), false);
check('普通批次不接', next({ reboot: false }), false);
check('无开关不接', next({}, false), false);
for (const why of ['old', 'clock', 'exitlog', 'save', 'user', 'memory', 'load', 'off', 'unsure', 'human', 'error']) {
  check('停下不重试 ' + why, next({ why }), false);
}
check('只认真布尔值', R.resumeOn({ autoResume: true }), true);
for (const v of [1, 'true', false, null, undefined, {}]) check('开关关 ' + JSON.stringify(v), R.resumeOn({ autoResume: v }), false);

// 放出、重启服务、上墙、过期都只用内存数据。
{
  let t = now;
  const q = new RelayQueue(null, { now: () => t });
  const add = (sid, fyi = false) => q.add({ to: { sid }, body: '消息', fyi });
  const x = add('x'), y = add('y'), notice = add('y', true), z = add('z');
  const pause = { id, sids: ['x', 'y', 'z'] };
  q.hold(new Set(pause.sids), id);
  check('收起或裁剪仍可放出', R.rebootBars(pause, q.items, t), [{ id, held: 4, quiet: 3, waiting: 0, expired: 0 }]);
  check('没有消息也保留静默入口', R.rebootBars(pause, [], t)[0]?.quiet, 3);
  check('扣住不算待投', q.pendingFor('y'), 0);
  t += 1000;
  q.release(id, t, sid => sid === 'x');
  check('在墙上的立刻排队', [q.next()?.id, x.at0, x.at], [x.id, now, t]);
  check('未上墙不投也不捎带', [q.next({ to: 'y' }), q.heldFor('y'), y.waitFor], [null, [], id]);
  check('等待上墙不算待投', q.pendingFor('y'), 0);
  check('等待上墙有计数', R.rebootBars(null, q.items, t)[0]?.waiting, 3);
  const restored = new RelayQueue(null, { now: () => t });
  restored.items = JSON.parse(JSON.stringify(q.items));
  t += 7 * hour;
  restored.expire();
  restored.arrive(sid => sid === 'y');
  const delivered = restored.next({ to: 'y' });
  check('等上墙再恢复原队列', [delivered?.id, delivered?.at, delivered?.at0, restored.heldFor('y')[0]?.id], [y.id, t, now, notice.id]);
  check('普通知会恢复计数', restored.pendingFor('y'), 2);
  check('别的窗口仍等', restored.get(z.id).state, 'held');
  t += 17 * hour + 1;
  restored.expire();
  restored.arrive(() => true);
  check('等满一天过期不能复活', [restored.get(z.id).state, restored.get(z.id).why], ['expired', 'ttl']);
  check('过期数留在小条', R.rebootBars(null, restored.items, t), [{ id, held: 0, quiet: 0, waiting: 0, expired: 1 }]);
  check('过期不足一天仍显示', R.rebootBars(null, restored.items, t + 24 * hour - 2)[0]?.expired, 1);
  check('过期满一天隐藏整行', R.rebootBars(null, restored.items, t + 24 * hour - 1), []);
  check('旧过期不累加', R.rebootBars(null, [...restored.items, { state: 'expired', hold: id, at: now - 30 * hour }], t)[0]?.expired, 1);
  check('按队列时限推算过期', R.rebootBars(null, [{ state: 'expired', hold: id, at: now - 2 * hour }], now, hour)[0]?.expired, 1);
  check('再次重启保留原状态', (q.hold(new Set(['y']), 'second'), y.was), 'queued');
}
// 只取指定函数的源码，不 import 服务。
const server = fs.readFileSync(srv, 'utf8'), relay = fs.readFileSync(queueFile, 'utf8'), ui = fs.readFileSync(uiFile, 'utf8');
const body = name => server.match(new RegExp('function ' + name + '\\([^\\n]*\\{[\\s\\S]*?\\n\\}'))?.[0] || '';
const loop = body('restoreLoop'), startup = body('rebootAtStart'), record = body('recordReboot');
const listen = server.slice(server.indexOf('server.listen('));
check('尝试立即存盘', /\(c\.tried = c\.tried \|\| \[\]\)\.push\(sid\);\s*saveArchive\(\);\s*const r = await unarchive/.test(loop), true);
check('监听后截断前补记', /server\.listen\([^\n]*=> \{[\s\S]*?c\.why = [^\n]*'restart'[\s\S]*?rebootAtStart\(\);[\s\S]*?fs\.statSync\(TMUX_EXIT_LOG\)/.test(listen) && server.split('rebootAtStart();').length === 2, true);
check('快照有写入许可', /if \(!liveReady \|\| READONLY \|\| !sessionsScanned.*\) return;[\s\S]*saveSynced\(LIVE_FILE/.test(body('writeLive')), true);
check('自动分支检查压力', /const auto = c\.reboot && !c\.human;[\s\S]*if \(auto\) \{[^}]*readVmPressure\(\)[\s\S]*?pressureGate\(readings, now, \{ span: LOAD_POLL \}\)/.test(loop), true);
check('捎带排除重启扣住的话', /heldFor\(toSid\) \{[^\n]*!e\.hold/.test(relay), true);
check('先扣住再存归档', /relayQ\.hold\([\s\S]+saveArchive\(\);/.test(record), true);
check('保存成功才开放快照', /rebootPlan\([\s\S]+recordReboot\(plan, snap, now\);[\s\S]+liveReady = true;[\s\S]+catch \(e\)[\s\S]+why = 'save'/.test(startup), true);
check('写入同步后替换', /fs\.openSync[\s\S]*fs\.writeSync[\s\S]*fs\.fsyncSync[\s\S]*fs\.closeSync[\s\S]*fs\.renameSync/.test(body('saveSynced')), true);
check('开窗前保存名字', /it\.tmux = name;[^\n]*\n +saveArchive\(\);[\s\S]*?await openSession/.test(body('unarchive')), true);
check('看旧窗格时清掉旧计时', body('guardOld').includes('delete it.restoreAt;'), true);
for (const name of ['unarchive', 'unarchiveDroid', 'unarchiveAgy']) {
  const code = body(name), cut = code.lastIndexOf('if (!r.ok)');
  check('开窗成功才计时 ' + name, cut > 0 && !code.slice(0, cut).includes('it.restoreAt =') && code.slice(cut).includes('it.restoreAt = Date.now()'), true);
}
{
  // 只注入假的开窗结果和清理记录。旧窗格的名字与本次开窗不同。
  const attempt = new Function('provider', 'failAt', [
    "const it = { provider, state: 'archived', was: { tmux: 'old' } }, archive = { items: { a: it } };",
    "const archiveBlocked = null, CONFIG = { codex: true, droid: true }, HOME = '/', SID_RE = /^a$/, codexBin = 'c', droidBin = 'd';",
    "const agents = {}, droids = {}, launches = new Map(), sockOf = new Map(), console = { log() {}, error() {} };",
    "const keepOld = async () => null, newName = () => 'fresh', saveAgents = () => {}, saveDroids = () => {};",
    "let writes = 0, opens = 0; const killed = [], failure = new Error('write');",
    "const saveArchive = () => { if (++writes === failAt) throw failure; };",
    "const openSession = async () => { opens++; return { ok: true, sock: 'fresh.sock' }; };",
    "const tmuxAt = async (sock, args) => { killed.push([sock, ...args]); return { ok: true }; };",
    ...['guardOld', 'rollbackRestore', 'unarchiveDroid', 'unarchive'].map(body).filter(Boolean).map(s => 'async ' + s),
    "return unarchive('a', true).catch(e => [e === failure, it.state, it.tmux, it.restoreAt, opens, killed, !!(agents.fresh || droids.fresh || launches.size)]);",
  ].join('\n'));
  for (const provider of ['codex', 'droid']) {
    check('存名字失败退回归档 ' + provider, await attempt(provider, 1), [true, 'archived', undefined, undefined, 0, [], false]);
    check('开窗后存盘失败只清本次 ' + provider, await attempt(provider, 2),
      [true, 'archived', undefined, undefined, 1, [['fresh.sock', 'kill-session', '-t', '=fresh']], false]);
  }
}
check('先扫再排且横幅选中', /scanSessions\(\); autoResumeTick\(\)/.test(body('fastLoop')) && /!sessionsScanned \|\| !panesAt \|\| restoreBusy[\s\S]*autoNext\([\s\S]*crashView\(\)\?\.id !== c\.id[\s\S]*startRestore\(c, false\)/.test(body('autoResumeTick')), true);
check('开关十秒热读', /< 10000[\s\S]*CONFIG_OK[\s\S]*resumeOn\(JSON\.parse\(fs\.readFileSync\(CONFIG_FILE/.test(body('resumeConf')) && /auto && !resumeConf\(\)/.test(loop), true);
check('只在试验场读假编号', /SANDBOX && process\.env\.CCBOARD_BOOT_ID_FILE[\s\S]*kern\.bootsessionuuid/.test(body('readBootId')), true);
check('两个入口过滤复用进程号', ['scanNow', 'sidAlive'].every(n => body(n).includes('bootIgnore.get(d.sessionId)')), true);
check('全在归档也过滤旧登记', /plan\.record \|\| plan\.skip\.archived\.length[\s\S]*bootIgnore\.set\(sid, p\.pid\)/.test(startup), true);
check('保温和续跑都保持静默', ['watchKeepWarm', 'watchAuto', 'fireAuto'].every(n => body(n).includes('rebootQuiet(s.sid)')), true);
check('自动排除手点项', body('restoreOrder').includes("(human || (it.provider !== 'antigravity' && !it.ended))"), true);
check('只有本人能放出', /action === 'release'[\s\S]*human !== true[\s\S]*relayQ\.release\(id, Date\.now\(\), findSession\)[\s\S]*clearPause\(id\)[\s\S]*saveArchive\(\)/.test(body('crashAction')), true);
check('第三次失败退回队列', /breakerStep\([\s\S]*c\.auto\.trips\+\+[\s\S]*c\.failed = c\.failed\.filter[\s\S]*c\.tried = c\.tried\.filter/.test(body('checkResume')), true);
check('未存批次不遮住报错', startup.includes('unsavedBatch = plan.id') && body('crashView').includes('x.id !== unsavedBatch'), true);
check('失败不开放快照', !startup.slice(startup.indexOf('catch (e)')).includes('liveReady = true'), true);
check('只在开窗前未存新名字时重排', listen.includes("archive.items[sid]?.state !== 'archived' || c.failed.includes(sid)"), true);
check('熔断后同次运行不再排', body('startRestore').includes('if (autoBatch === c.id) autoBatch = null;'), true);
check('开机编号和时间都由服务传入', !/node:fs|child_process|Date\.now\(|new Date\(/.test(fs.readFileSync(src, 'utf8')), true);
check('每次启动都读开机时间', startup.includes('bootAt = readBootAt()') && /SANDBOX[\s\S]*CCBOARD_BOOT_AT[\s\S]*kern\.boottime/.test(body('readBootAt')), true);
check('扫描和存活检查都排除旧登记', ['scanNow', 'sidAlive'].every(n => body(n).includes('oldRegistration(d, bootAt)')), true);
check('启动补记异常隔离', /try\s*\{\s*rebootAtStart\(\);\s*\}\s*catch \(e\) \{ console\.error/.test(listen), true);
check('新批次取代旧静默', record.includes('archive.rebootPause = { id, sids: [...sids] }') && record.includes('clearPause(archive.rebootPause.id)'), true);
check('服务存补记开关', record.includes('autoAtRecord: plan.autoAtRecord'), true);
check('本人发话成功才解除单窗静默', /if \(human && r\.ok\) resumeAfterSend\(sid\);/.test(server), true);
check('上墙前先查过期', /relayQ\.expire\(\)[\s\S]*relayQ\.arrive\(findSession\)[\s\S]*relayQ\.next/.test(body('watchRelay')), true);
check('小条独立于横幅', server.includes('out.rebootBars = rebootBars(archive.rebootPause, relayQ.items, out.now, relayQ.heldTtlMs)'), true);
check('每窗重新采样', /const todo = restoreOrder\(c\)[\s\S]*const readings = \[\];[\s\S]*while \(load >= LOAD_MAX \|\| auto\)[\s\S]*readings\.push/.test(loop), true);
check('熔断后重算位置', /c\.tried = c\.tried\.filter[^\n]+\n\s*c\.next = c\.done \+ c\.failed\.length \+ 1;/.test(body('checkResume')), true);
{
  const scan = body('scanNow');
  const settle = new Function('archive', 'seen', 'resumeOutcome', 'console', 'restoreBusy', [
    'const panes = []; let dirty = false;',
    scan.slice(scan.indexOf('for (const [sid, it] of Object.entries(archive.items))'), scan.lastIndexOf('if (dirty)')),
    'return dirty;',
  ].join('\n'));
  const run = (seen, item, busy = id) => {
    const c = { id, reboot: true, auto: { pending: 'a' }, tried: ['a'], failed: [], sids: ['a'], done: 0 };
    const archive = { crashes: { [id]: c }, items: { a: { state: 'restoring', crash: id, ...item } } };
    const dirty = settle(archive, new Set(seen), R.resumeOutcome, { log() {} }, busy);
    return [dirty, archive.items.a?.state, c.done, c.failed.length];
  };
  const restoreAt = Date.now() - 30000;
  check('开窗慢不能提前记失败', run([], {}), [false, 'restoring', 0, 0]);
  check('未进入观察不能提前计成功', run(['a'], { restoreAt }), [false, 'restoring', 0, 0]);
  check('未进入观察不能提前计失败', run([], { restoreAt }), [false, 'restoring', 0, 0]);
  check('残留 pending 不挡手动上墙', run(['a'], { restoreAt }, null), [true, undefined, 0, 0]);
  check('别批在跑不挡手动上墙', run(['a'], { restoreAt }, 'other'), [true, undefined, 0, 0]);
  check('停下后仍结算已观察的窗口', run(['a'], { restoreAt, observing: true }, null), [true, undefined, 1, 0]);
  check('进入观察后只计一次成功', run(['a'], { restoreAt, observing: true }), [true, undefined, 1, 0]);
  check('进入观察后才记失败', run([], { restoreAt, observing: true }), [true, 'archived', 0, 1]);
  check('重启后接管未完成的开窗', /it\.state === 'restoring'\) \{\s*if \(!Number\.isFinite\(it\.restoreAt\)\) it\.restoreAt = Date\.now\(\);\s*if \(archive\.crashes\[it\.crash\]\?\.auto\?\.pending === sid\) it\.observing = true;/.test(listen), true);
}
{
  const stop = new Function('c', [
    "const archive = { items: { a: { state: 'restoring', restoreAt: Date.now() } } };",
    'const pause = async () => { c.stop = true; };',
    'async ' + body('checkResume'), 'async ' + loop,
    "return (c.stop ? restoreLoop(c) : checkResume(c)).then(() => [c.auto.pending, c.state]);",
  ].join('\n'));
  check('观察中停下清 pending', await stop({ auto: { pending: 'a' }, state: 'running' }), [undefined, 'running']);
  check('进入循环前收起清 pending', await stop({ auto: { pending: 'a' }, reboot: true, stop: true, state: 'dismissed' }), [undefined, 'dismissed']);
}
{
  // 开窗三秒后才进入轮询。第 20 秒扫描才认到登记，另测一直没有结论。
  const simulate = new Function('breakerStep', 'observedAt', 'now', [
    'const sid = "12345678-abcdef", archive = { items: { [sid]: { state: "restoring", restoreAt: now, observing: true } } };',
    'const c = { auto: { pending: sid, streak: ["x"] }, failed: [] }, lines = [];',
    'let elapsed = 3000; const Date = { now: () => now + elapsed }, console = { log: s => lines.push(s) }, saveArchive = () => {};',
    'const pause = async (c, ms) => { elapsed += ms; if (elapsed >= observedAt) delete archive.items[sid]; };',
    'async ' + body('checkResume'),
    'return checkResume(c).then(() => [elapsed, c.auto.streak, lines]);',
  ].join('\n'));
  check('第20秒认到登记清零', await simulate(R.breakerStep, 20000, now), [20000, [], []]);
  const [elapsed, streak, logs] = await simulate(R.breakerStep, Infinity, now);
  check('开窗后22秒截止', [elapsed, streak], [22000, ['x']]);
  check('未决只报一次短会话号', logs.length === 1 && /^resume none .*12345678\b/.test(logs[0]) && !logs[0].includes('abcdef'), true);
}
check('观察通过才计成功', /if \(auto && r\.ok && archive\.items\[sid\]\?\.state === 'restoring'\) \{\s*archive\.items\[sid\]\.observing = true;\s*saveArchive\(\); continue;/.test(loop) &&
  /if \(outcome === 'ok'\) \{[^}]*if \(auto\) c\.done\+\+;/.test(body('scanNow')) && listen.includes('c.failed.length - observing.length'), true);
check('坏件另存失败报存盘错', startup.includes("archiveBlocked ? 'save' : plan.why") && server.includes('archiveBlocked = archiveBad && !archiveBad.copy'), true);
{
  const archive = { crashes: {}, rebootPause: { id, sids: ['a', 'b'] } };
  const released = [], relayQ = new RelayQueue(null, { now: () => now });
  relayQ.release = tag => released.push(tag);
  const simulate = new Function('archive', 'relayQ', 'id', [
    "const bootNow = null, restoreBusy = null, unsavedBatch = id, archiveBlocked = null, saveArchive = () => {}, findSession = () => null;",
    "const autoResumeTick = () => false, startRestore = () => { started = true; }; let started = false;",
    ...['crashAction', 'clearPause', 'rebootQuiet', 'resumeAfterSend'].map(body),
    'return { crashAction, rebootQuiet, resumeAfterSend, started: () => started };',
  ].join('\n'))(archive, relayQ, id);
  check('开机编号未知仍静默', simulate.rebootQuiet('a'), true);
  simulate.resumeAfterSend('a');
  check('发话只解一个窗口不投旧话', [simulate.rebootQuiet('a'), simulate.rebootQuiet('b'), released.length], [false, true, 0]);
  check('剪掉后仍需本人放出', simulate.crashAction(id, 'release').ok, false);
  check('剪掉或存盘失败仍能放出', [simulate.crashAction(id, 'release', true).ok, simulate.rebootQuiet('b'), released], [true, false, [id]]);
  relayQ.items = [{ state: 'expired', waitFor: id, at: now - 25 * hour }, { state: 'expired', hold: id, at: now - 25 * hour }];
  check('无来源不能清过期', [simulate.crashAction(id, 'dismissExpired').ok, R.rebootBars(null, relayQ.items, now)[0]?.expired], [false, 2]);
  check('本人清过期后小条消失', [simulate.crashAction(id, 'dismissExpired', true).ok, R.rebootBars(null, relayQ.items, now), released], [true, [], [id]]);
  check('确认过期要求看板来源', /'dismissExpired'[^\n]*fromBoard\(req\)/.test(server) && /crashAction\(String\(body.id[^\n]*!!req.headers.origin/.test(server), true);
  archive.crashes.old = { id: 'old', reboot: true, quiet: true, why: 'old' };
  simulate.crashAction('old', 'restore');
  check('无来源不能绕过自动入口', simulate.started(), false);
  simulate.crashAction('old', 'restore', true);
  check('本人手点仍可接回', simulate.started(), true);
  simulate.crashAction('old', 'dismiss');
  check('收起保留静默', archive.crashes.old.quiet, true);
}
{
  const attempt = new Function('archiveBlocked', [
    'let writes = 0, liveReady = false, unsavedBatch = "r", rebootNote = {why:"save"};',
    'const READONLY = false, ARCHIVE_FILE = "", archive = { crashes: {r:{}} }, saveSynced = () => writes++;',
    'const logs = [], console = { error: (...args) => logs.push(args) }; let threw = false;',
    body('saveArchive'), 'try { saveArchive(); } catch { threw = true; } return [writes, liveReady, unsavedBatch, rebootNote?.why, threw, logs.length];',
  ].join('\n'));
  check('坏件未备份绝不写原件', attempt(true), [0, false, 'r', 'save', false, 1]);
  check('存盘恢复后重开快照', attempt(false), [1, true, null, undefined, false, 0]);
  const blocked = new Function([
    "const archiveBlocked = 'blocked', archive = { crashes: {}, items: {} }, goneCrash = new Map(), CRASH_N = 3, CRASH_WIN = 10000;",
    "let crashOpen = null; const goneLog = ['a','b','c'].map(sid => ({ sid, at: 1 }));",
    "const READONLY = false, console = { error() {}, log() {} }, snapDir = () => null;",
    ...['saveArchive', 'clusterGone', 'newCrash', 'joinCrash'].map(body),
    'let threw = false; try { clusterGone(2); clusterGone(3); } catch { threw = true; }',
    'return [threw, Object.keys(archive.crashes), goneCrash.size, crashOpen];',
  ].join('\n'));
  check('坏件未备份连续扫描不新建退出批次', blocked(), [false, [], 0, null]);
  const release = new Function('id', 'pause', 'human', [
    "const archiveBlocked = 'blocked', archive = { crashes: {}, rebootPause: pause }, findSession = () => null;",
    'let releases = 0, writes = 0; const relayQ = { holdCount: () => 1, release: () => releases++ }, saveArchive = () => writes++;',
    body('clearPause'), body('crashAction'),
    "return [crashAction(id, 'release', human).ok, releases, writes, archive.rebootPause?.id];",
  ].join('\n'));
  check('坏件未备份仍能单独放出转发', release(id, null, true), [true, 1, 0, undefined]);
  check('坏件未备份不能解除本批静默', release(id, { id }, true), [false, 0, 0, id]);
  check('坏件未备份仍需本人放出', release(id, null, false), [false, 0, 0, undefined]);
  for (const name of ['archiveSession', 'unarchive', 'deleteSession', 'crashAction']) {
    const action = new Function('archiveBlocked', 'return ' + (['unarchive', 'deleteSession'].includes(name) ? 'async ' : '') + body(name))('blocked');
    let result;
    try { result = await action('a', 'restore', true); } catch {}
    check('坏件未备份拒绝手动操作 ' + name, result, { ok: false, error: 'blocked' });
  }
  check('坏件未备份拒绝手动收起退出卡', /if \(u.pathname === '\/api\/ack'\)[^\n]*\n\s*if \(archiveBlocked\) return reply\(res, 200, \{ ok: false, error: archiveBlocked \}\)/.test(server), true);
}
{
  const el = { dataset: {}, hidden: true };
  const render = new Function('$', 'esc', 'LANG', [
    ui.slice(ui.indexOf('/* i18n:start */'), ui.indexOf('function localizeStatic()')),
    ui.slice(ui.indexOf('let crashK ='), ui.indexOf("$('#crash').addEventListener")),
    'return { crashLine, paintCrash };',
  ].join('\n'));
  const zh = render(() => el, String, 'zh');
  const one = { id, reboot: true, state: 'waiting', mem: 1, done: 0, n: 3 };
  check('横幅报真实一档', zh.crashLine(one)[0], '内存压力 1 档，等第二次 1 档');
  const button = done => zh.crashLine({ ...one, state: 'stopped', why: 'old', done })[2][0][1];
  check('没接过叫全部接回', [button(0), button(1)], ['全部接回', '接着接回']);
  const rebootBars = [{ id, quiet: 2, held: 1, waiting: 3, expired: 4 }];
  zh.paintCrash({ crash: null, rebootBars });
  check('收起后小条仍有放出按钮', !el.hidden && el.innerHTML.includes('扣着 1 条、2 个窗口暂停续跑') && el.innerHTML.includes('data-batch="' + id + '"'), true);
  const en = render(() => el, String, 'en');
  en.paintCrash({ crash: one, rebootBars });
  check('英文小条和一档无漏翻', !/[一-鿿]/.test(el.innerHTML) && el.innerHTML.includes('4 relayed messages expired'), true);
  check('一条消息两个窗口', el.innerHTML.includes('1 message held, 2 windows paused'), true);
  const bar = (view, counts) => {
    view.paintCrash({ rebootBars: [{ id, quiet: 0, held: 0, waiting: 0, expired: 0, ...counts }] });
    return el.innerHTML;
  };
  check('只暂停不显示扣着零条', bar(zh, { quiet: 1 }).includes('1 个窗口暂停续跑') && !el.innerHTML.includes('扣着') && el.innerHTML.includes('放出'), true);
  check('只扣住不显示零窗口', bar(zh, { held: 1 }).includes('扣着 1 条') && !el.innerHTML.includes('0 个窗口'), true);
  check('只剩过期有知道了', bar(zh, { expired: 1 }).includes('data-cx="dismissExpired" data-batch="' + id + '">知道了</button>') && !el.innerHTML.includes('放出'), true);
  check('未放完或等上墙不能清过期', ['quiet', 'held', 'waiting'].every(k => !bar(zh, { expired: 1, [k]: 1 }).includes('知道了')), true);
  check('英文消息和窗口分别变复数', bar(en, { held: 2, quiet: 1 }).includes('2 messages held, 1 window paused'), true);
  check('英文单独显示扣住和静默', bar(en, { held: 1 }).includes('1 message held') && bar(en, { quiet: 1 }).includes('1 window paused'), true);
  check('英文一条过期', bar(en, { expired: 1 }).includes('1 relayed message expired') && el.innerHTML.includes('Got it'), true);
  check('英文等上墙单复数', bar(en, { waiting: 1 }).includes('waiting for the window to return') && bar(en, { waiting: 2 }).includes('waiting for windows to return'), true);
  zh.paintCrash({ rebootBars: [] });
  check('放完没有空条', el.hidden, true);
  check('按小条自己的批号放出', ui.includes("id: b.dataset.batch || $('#crash').dataset.id"), true);
}

console.log('执行 ' + (pass + fail) + ' 项：' + pass + ' 过，' + fail + ' 不过');
if (fail) process.exitCode = 1;
else if (args.includes('--mutants')) runMutants();

function runMutants() {
  // 每条必须命中点名的断言。崩溃、超时和其他断言偶发失败都不算抓到。
  const edits = [
    ['boot-case', 'id.toUpperCase()', 'id', '编号统一大写'],
    ['boot-trim', 'text.trim()', 'text', '编号去空白'],
    ['batch-width', 'slice(0, 12)', 'slice(0, 8)', '批号取前十二位'],
    ['archive-missing', "if (code === 'ENOENT')", 'if (false)', '归档缺失'],
    ['archive-items', '!object(data) || !object(data.items)', '!object(data)', '坏归档 {}'],
    ['live-version', 'data.v !== 1', 'false', '快照拒绝 {"v":0}'],
    ['live-at', '!Number.isFinite(data.at)', 'false', '快照拒绝 {"at":null}'],
    ['snapshot-archive', '!Object.hasOwn(archived, sid) && ', '', '快照排除所有归档'],
    ['snapshot-leaving', ' && !leaving.has(sid)', '', '快照排除主动退出'],
    ['end-sticky', 'else ended.delete(m[2]);', '', '同名只看最后一行'],
    ['plan-archive', "archive.state === 'bad'", 'false', '坏归档禁止补记'],
    ['plan-same', 'before === parseBootId(bootNow) || ', '', '同次开机不补记'],
    ['plan-duplicate', ' || Object.hasOwn(crashes, id)', '', '已有批次不补记'],
    ['plan-old', 'age > SNAP_MAX_AGE', 'age >= SNAP_MAX_AGE', '六小时边界可接'],
    ['plan-pid', 'pid: null', 'pid: p.panePid', '旧窗格清空进程号'],
    ['rank-standing', ' || it.standing', '', '常设升档'],
    ['pressure-single', 'prev?.p === 1 && last.at - prev.at >= span', 'true', '单一再等'],
    ['pressure-two', 'p === 1 && prev', 'p <= 2 && prev', '二档等'],
    ['pressure-stale', ' && age <= maxAge', '', '过期再等'],
    ['breaker-late', 'fails >= BREAKER_N', 'fails > BREAKER_N', '三次熔断'],
    ['breaker-reset', "if (outcome === 'ok') fails = 0;", '', '成功清零'],
    ['next-trips', 'trips < TRIPS_MAX', 'trips <= TRIPS_MAX', '第三次熔断停'],
    ['next-age', 'age >= 24', 'age > 24', '恰好一天不再接'],
    ['switch-truthy', 'cfg?.autoResume === true', '!!cfg?.autoResume', '开关关 1'],
    ['boot-usec', 'Math.floor(Number(m[2]) / 1000)', '0', '开机时间换算到毫秒'],
    ['old-start', 'd.startedAt < bootAt', 'false', '登记早于开机'],
    ['old-proc', 'd.startedAt < bootAt', "d.startedAt < bootAt || (typeof d.procStart === 'string' && d.procStart.includes('T') && Date.parse(d.procStart) < bootAt)", '开机两小时后登记 Asia/Shanghai'],
    ['old-string', 'Number.isFinite(d.startedAt) && ', '', '只认数字毫秒'],
    ['no-pause-bar', 'if (pause?.sids.length)', 'if (false)', '收起或裁剪仍可放出'],
    ['no-expiry', 'row(id).expired++', 'void 0', '过期数留在小条'],
    ['expiry-forever', 'age >= 0 && age < 24 * 3600000', 'true', '过期满一天隐藏整行'],
    ['expiry-start', 'now - e.at - heldTtlMs', 'now - e.at', '过期数留在小条'],
    ['pressure-lie', "ready ? 'go' : 'wait', p", "ready ? 'go' : 'wait', p: 2", '单一再等'],
    ['next-retroactive', 'c.autoAtRecord !== true || ', '', '事后开关不补开'],
    ['record-on', 'autoAtRecord: on === true', 'autoAtRecord: true', '记录补记当时的开关'],
    ['early-ok', 'auto && elapsed < 12000', 'false', '短暂登记不能删归档'],
    ['exit-not-failure', "&& !pane ? 'fail'", "&& !pane ? 'ok'", '登记后又退出算失败'],
  ];
  const wiring = [
    ['tried-save', '(c.tried = c.tried || []).push(sid);\n    saveArchive();', '(c.tried = c.tried || []).push(sid);', '尝试立即存盘'],
    ['listen-start', '    rebootAtStart();', '', '监听后截断前补记'],
    ['live-ready', 'if (!liveReady || READONLY', 'if (READONLY', '快照有写入许可'],
    ['loop-pressure', 'pressureGate(readings, now, { span: LOAD_POLL })', "{ act: 'go' }", '自动分支检查压力'],
    ['relay-hold', 'relayQ.hold(new Set(sids), id, now);', '', '先扣住再存归档'],
    ['sync-file', 'fs.fsyncSync(fd);', '', '写入同步后替换'],
    ['boot-no-try', "try {\n      rebootAtStart();\n    } catch (e) { console.error('reboot-start', e.code || e.message); }", 'rebootAtStart();', '启动补记异常隔离'],
    ['scan-old', 'oldRegistration(d, bootAt) || ', '', '扫描和存活检查都排除旧登记'],
    ['sid-alive-old', '!oldRegistration(d, bootAt) && ', '', '扫描和存活检查都排除旧登记'],
    ['record-no-switch', 'autoAtRecord: plan.autoAtRecord', 'autoAtRecord: true', '服务存补记开关'],
    ['restore-bypass', 'if (c.reboot && !human) return { ok: autoResumeTick(id) };', '', '无来源不能绕过自动入口'],
    ['lost-on-prune', 'if (action === \'release\') {', "if (!c) return {ok:false}; if (action === 'release') {", '剪掉或存盘失败仍能放出'],
    ['release-any', 'human !== true || (!c?.reboot', 'false || (!c?.reboot', '剪掉后仍需本人放出'],
    ['unknown-boot-unmute', 'return archive.rebootPause?.sids.includes(sid) === true;', 'return !!bootNow && archive.rebootPause?.sids.includes(sid) === true;', '开机编号未知仍静默'],
    ['never-clear-old', 'if (archive.rebootPause) clearPause(archive.rebootPause.id);', '', '新批次取代旧静默'],
    ['all-on-send', 'pause.sids.filter(s => s !== sid)', '[]', '发话只解一个窗口不投旧话'],
    ['nonhuman-send', 'if (human && r.ok) resumeAfterSend(sid);', 'if (r.ok) resumeAfterSend(sid);', '本人发话成功才解除单窗静默'],
    ['no-bars', 'out.rebootBars = rebootBars(archive.rebootPause, relayQ.items, out.now, relayQ.heldTtlMs)', 'out.rebootBars = []', '小条独立于横幅'],
    ['dismiss-any', 'human !== true || !id', '!id', '无来源不能清过期'],
    ['dismiss-nothing', 'relayQ.dismissExpired(id);', '', '本人清过期后小条消失'],
    ['no-arrival', 'relayQ.arrive(findSession);', '', '上墙前先查过期'],
    ['skip-observation', 'it.observing || (c.auto?.pending === sid && restoreBusy === c.id)', 'it.observing', '未进入观察不能提前计成功'],
    ['stale-pending', 'c.auto?.pending === sid && restoreBusy === c.id', 'c.auto?.pending === sid', '残留 pending 不挡手动上墙'],
    ['stop-pending', 'delete c.auto.pending;\n  if (c.stop) return false;', 'if (c.stop) return false;\n  delete c.auto.pending;', '观察中停下清 pending'],
    ['dismiss-pending', 'delete c.auto?.pending;', '', '进入循环前收起清 pending'],
    ['no-rollback', "it.state = 'archived'; delete it.tmux;\n  try { saveArchive(); }", 'try { saveArchive(); }', '存名字失败退回归档 codex'],
    ['orphan-on-error', 'if (opened?.ok && opened.sock)', 'if (false)', '开窗后存盘失败只清本次 droid'],
    ['block-relay-only', "archiveBlocked && (action !== 'release' || archive.rebootPause?.id === id)", 'archiveBlocked', '坏件未备份仍能单独放出转发'],
    ['unpause-blocked', "action !== 'release' || archive.rebootPause?.id === id", "action !== 'release'", '坏件未备份不能解除本批静默'],
    ['early-fail', 'if (auto && !it.observing) continue;', '', '未进入观察不能提前计失败'],
    ['early-clock', 'it.tmux = name;   // 先存名字', 'it.tmux = name; it.restoreAt = Date.now();   // 先存名字', '开窗成功才计时 unarchive'],
    ['resume-short', '?? 0) + 22000', '?? 0) + 15000', '第20秒认到登记清零'],
    ['resume-relative', '(archive.items[sid]?.restoreAt ?? 0) + 22000', 'Date.now() + 22000', '开窗后22秒截止'],
    ['resume-silent', "if (outcome === 'none') console.log", "if (false) console.log", '未决只报一次短会话号'],
    ['count-at-launch', 'archive.items[sid].observing = true;', 'c.done++;', '观察通过才计成功'],
    ['overwrite-bad', "if (archiveBlocked) { console.error('archive save', archiveBlocked); return; }", '', '坏件未备份绝不写原件'],
    ['blocked-throws', "console.error('archive save', archiveBlocked);", 'throw new Error(archiveBlocked);', '坏件未备份绝不写原件'],
    ['blocked-crash', 'if (archiveBlocked) {\n    if (goneLog.length', 'if (false) {\n    if (goneLog.length', '坏件未备份连续扫描不新建退出批次'],
    ['missing-save-note', "archiveBlocked ? 'save' : plan.why", 'plan.why', '坏件另存失败报存盘错'],
    ['live-never-recovers', 'unsavedBatch = null;\n    liveReady = true;', 'unsavedBatch = null;', '存盘恢复后重开快照'],
    ['stale-next', 'c.tried = c.tried.filter(s => !streak.includes(s));\n    c.next = c.done + c.failed.length + 1;', 'c.tried = c.tried.filter(s => !streak.includes(s));', '熔断后重算位置'],
    ['stale-pressure', 'const readings = [];', 'const readings = c.readings ??= [];', '每窗重新采样'],
  ];
  const relayEdits = [
    ['pending-held', 'e.to.sid !== toSid || e.hold || e.waitFor', 'e.to.sid !== toSid || e.waitFor', '扣住不算待投'],
    ['pending-wait', 'e.to.sid !== toSid || e.hold || e.waitFor', 'e.to.sid !== toSid || e.hold', '等待上墙不算待投'],
    ['pending-no-fyi', "if (e.state === 'queued' || e.state === 'held') n++", "if (e.state === 'queued') n++", '普通知会恢复计数'],
    ['queue-absent', 'if (online(e.to.sid))', 'if (true)', '未上墙不投也不捎带'],
    ['deliver-notice', '!e.hold && !e.waitFor && e.to.sid', '!e.hold && e.to.sid', '未上墙不投也不捎带'],
    ['arrival-missing', '!e.waitFor || !online(e.to.sid)', 'true', '等上墙再恢复原队列'],
    ['arrival-any', ' || !online(e.to.sid)', '', '别的窗口仍等'],
  ];
  const uiEdits = [
    ['wrong-pressure', 'if (c.mem === 1)', 'if (false)', '横幅报真实一档'],
    ['wrong-button', '!c.done || (c.reboot', "c.state === 'new' || (c.reboot", '没接过叫全部接回'],
    ['hide-strip', 'if (!c && !bars.length)', 'if (!c)', '收起后小条仍有放出按钮'],
    ['release-wrong-id', 'id: b.dataset.batch || ', 'id: ', '按小条自己的批号放出'],
    ['expiry-no-button', 'expired && !waiting ?', 'false ?', '只剩过期有知道了'],
    ['expiry-wait-button', 'expired && !waiting ?', 'expired ?', '未放完或等上墙不能清过期'],
    ['hold-zero', "held && '扣着 '", "'扣着 '", '只暂停不显示扣着零条'],
    ['hold-plural', "' message held' : ' messages held'", "' messages held' : ' messages held'", '一条消息两个窗口'],
  ];
  const dir = fs.mkdtempSync(path.join(here, '.reboot-mutants-')), missed = [];
  try {
    fs.copyFileSync(path.join(here, '../suggest.mjs'), path.join(dir, 'suggest.mjs'));
    for (const [list, original, file] of [[edits, fs.readFileSync(src, 'utf8'), 'reboot.mjs'], [wiring, server, 'server.mjs'], [relayEdits, relay, 'relay.mjs'], [uiEdits, ui, 'ui.html']]) {
      const dest = path.join(dir, file);
      for (const [name, before, after, label] of list) {
        if (original.split(before).length !== 2) throw new Error('原文不唯一 ' + name);
        fs.writeFileSync(dest, original.replace(before, after));
        const r = spawnSync(process.execPath, [self, list === edits ? dest : src, '--server', list === wiring ? dest : srv,
          '--relay', list === relayEdits ? dest : queueFile, '--ui', list === uiEdits ? dest : uiFile], { encoding: 'utf8', timeout: 10000 });
        const hit = r.stdout?.split('\n').some(line => line.startsWith('FAIL ' + label + ' '));
        if (r.status !== 1 || !hit || !/，[1-9]\d* 不过\s*$/.test(r.stdout)) missed.push(name);
        else console.log('ok   ' + name + ' → ' + label);
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log((edits.length + wiring.length + relayEdits.length + uiEdits.length) + ' 个改坏版，' + (missed.length ? '漏掉 ' + missed.join('、') : '全红'));
  if (missed.length) process.exitCode = 1;
}
