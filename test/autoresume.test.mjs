/**
 * [INPUT]: 仓库根或参数目录里的 server.mjs；tmux（每个窗格、每份试验服务各用沙盒里的绝对套接字 -S）。
 *          试验场独占 /private/tmp/ccb-ar-* 下的假主目录、数据目录、随机端口。不碰真 claude、真主目录、线上 4747–4749、tmux 默认服务器。
 *          假开机编号与时间、内存压力和负载由试验场注入。T1 核服务日志。T19、T20 只向本项的假进程投递。
 * [OUTPUT]: 逐项 ok / FAIL，最后一行「autoresume.test：执行 N 项：X 过，Y 不过」。全过 0，行为不符 1，夹具失败 2。
 * [POS]: 掉电自动接回 T1–T25。v3 验收静默出口、延后投递、自动准入、旧登记、短命进程与坏件保护。
 *        只读服务接口和数据目录里的文件，由假 claude / 假 agy 记录实际启动。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
// node test/autoresume.test.mjs [server.mjs 所在目录] [--list] [--only T1,T5] [--jobs N（默认 3，同时跑几项）]
// 每项：起 n 个假窗格（tmux -D + /bin/sleep，会话登记的 pid 就是窗格进程）和一个「重启前就正常退出」的 x，
// 用开机编号甲起服务，等 live.json 收齐，再硬停服务和窗格（掉电），按需改坏某个文件，换开机编号乙重起服务，看它补记、接回。
// 夹具失败（窗格起不来、服务第一次就起不来、收尾失败）退出码 2；功能断言（class Mismatch）不符退出码 1。
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const GAP = 2000;
const cases = [
  ['T1 掉电', '编号甲→乙：补记批次 r+乙的前 12 位、reboot=true、n=3（重启前就退出的 x 不在里面），自动接回总管先、每个 1 次；接回期间横幅一直是这批，日志没有 resume none', powerLoss],
  ['T2 连起 3 次', '同一个乙，接到第 2 个时连重启服务两次：只有一个批次、每个会话只接一次、日志第一次 rec=3 之后两次 rec=0', restartTwice],
  ['T3 熔断', '4 个窗格、假 claude 一开就退：连续 3 个失败后 why=breaker、failed 为空、auto.trips=1、第 4 个没试；换回正常的、同一个乙重起服务后接完 4 个', breaker, { panes: 4 }],
  ['T4 进程号复用', '快照里总管的 pid / panePid 换成一个活进程、并放一份同 sid 同 pid 的登记：不停在 unsure、照常接回', reusedPid],
  ['T5 归档读坏', 'archive.json 截掉后半截：不补记、不接，坏文件原样另存 archive.json.bad-*（哈希相同），live.json 挪成 live.json.held-*，reboot.why=archive', badArchive],
  ['T6 已有条目', '快照里 X 在归档里是 archiving、Y 是 archived：批次 n=1、X / Y 的条目补记前后一字不改、X / Y 不接', keptItems],
  ['T6b 归档宽限', '服务正常时归档一个会话，8 秒宽限内（窗格还活着）live.json 已经不收它', graceArchive],
  ['T7 快照太旧', '快照 at 是 7 小时前：照补记、批次时间是补记那一刻、横幅 why=old、不自动接', (f) => staleSnap(f, -7 * 3600e3, 'old')],
  ['T7b 时钟不对', '快照 at 在 1 小时后：照补记、横幅 why=clock、不自动接', (f) => staleSnap(f, 3600e3, 'clock')],
  ['T8 快照读坏', 'live.json 写到一半：不补记、不接，live.json 挪成 live.json.held-*，reboot.why=snapshot', badSnap],
  ['T9 开机编号读不到', 'CCBOARD_BOOT_ID_FILE 指向不存在的文件：不补记、不接，live.json.held-*，reboot.why=boot', (f) => unknown(f, 'boot', () => { f.env.CCBOARD_BOOT_ID_FILE = path.join(f.dir, 'no-such-boot-id'); })],
  ['T9b 开机编号乱码', '开机编号文件内容不是 UUID：同 T9', (f) => unknown(f, 'boot', () => fs.writeFileSync(f.bootFile, 'not-a-boot-id\n'))],
  ['T9c 快照编号乱码', '快照里的 boot 不是 UUID：同 T9', (f) => unknown(f, 'boot', () => patchSnap(f, (s) => { s.boot = 'not-a-boot-id'; }))],
  ['T10 只重启服务', '同一个开机编号、窗格都活着、只重启服务：crash 为空、lost 0、一个都没重开（防回归，旧代码也该绿）', serviceOnly],
  ['T11 压力 2 再 4', '内存压力 2：一个都不开、横幅 waiting；改成 4：停下 why=memory，一个都没开', pressure],
  ['T11b 压力读不到', '内存压力文件不在：立刻停 why=memory，一个都没开', pressureMissing],
  ['T11c 压力 2 等满', '内存压力一直 2、CCBOARD_LOAD_WAIT_MS=3000：等满就停 why=memory，一个都没开', pressureWait, { env: { CCBOARD_LOAD_WAIT_MS: '3000' } }],
  ['T12 转发扣住', 'relay 里排给总管的一条 queued、一条知会 held：补记时都扣成 held（hold=批号），总管接回后也不发不过期；不带 Origin 的放出不算，他本人放出后回到原状态', relayHold, { config: { relay: true } }],
  ['T13 熔断 12 秒', '4 个窗格、假 claude 起来 3 秒就退（走 12 秒检查）：连续 3 个后 why=breaker、failed 为空、第 4 个没试', lingerBreaker, { panes: 4 }],
  ['T13b 熔断钥匙串', '4 个窗格、配了账号但钥匙串没 token：连续 3 个后 why=breaker、failed 为空、一个 claude 都没起', keychainBreaker, { panes: 4, config: { accounts: [{ id: 'main', name: '默认号' }], defaultAccount: 'main' } }],
  ['T14 Antigravity', 'antigravityAuto=true、批里 1 个 Antigravity：agy 一次都不起，Claude 的接完停在 why=human', agyNever, { agy: true, config: { antigravity: true, antigravityAuto: true } }],
  ['T15 退出记录', 'tmux-exit.log 里一个窗口最后一条是 end：留在批里 ended=true、不自动接；他本人点「全部接回」才接它', endedWindow],
  ['T16 开关', '补记时已开，排到一半删掉 autoResume：停下 why=off，只开一个', switchConf, { env: { CCBOARD_RESTORE_GAP_MS: '15000' } }],
  ['T17 先存后盖', 'archive.json 存不上（uchg）：reboot.why=save、旧 live.json 不动、不接；放开后同一个乙重起：补记、live.json 换成乙、接完', saveFirst],
  ['T18 接回顺序', '总管 → 负责人和常设岗位同一档按最后动静从新到旧 → 其余', resumeOrder, { panes: 4, standing: 1 }],
  ['T19 知道了', '接完收起横幅仍有小条，放出后恢复保温和续跑检查，假窗口收到转发', dismissDone, { panes: 1, config: { relay: true, keepWarm: true, autoContinue: true }, env: { CCBOARD_AUTO_JUDGE: '/usr/bin/false' } }],
  ['T20 先放出', '离墙超过 60 秒不记 gone，接回上墙再投', releaseFirst, { panes: 1, noAuto: true, config: { relay: true } }],
  ['T21 旧批拒接', '不带 Origin 的 restore 不能接回 why=old 的批次', rejectOld],
  ['T22 事后开关', '关着补记再打开，仍等本人点全部接回', switchLater, { noAuto: true, panes: 1 }],
  ['T23 再次起服务', '旧登记的进程号被复用，第二次起服务也不删归档', oldPidAgain, { noAuto: true }],
  ['T24 登记后退出', '假窗口先登记再在 12 秒内退出，三次熔断，归档还在', registeredExit, { panes: 4 }],
  ['T25 坏件另存失败', '另存失败再尝试写归档，原件哈希不变，reboot.why=save', copyFailure],
];

const argv = process.argv.slice(2);
const flagVal = (k) => { const i = argv.indexOf(k); return i < 0 ? null : argv[i + 1]; };
if (argv.includes('--list')) {
  for (const [name, want] of cases) console.log(name + '：' + want);
  process.exit(0);
}
const only = flagVal('--only'), jobs = Math.max(1, Math.min(4, Number(flagVal('--jobs')) || 3));
const posArgs = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--only' && argv[i - 1] !== '--jobs');
const root = fileURLToPath(new URL('../', import.meta.url));
const server = path.resolve(posArgs[0] || root, 'server.mjs');
const tmux = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find(p => fs.existsSync(p));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value) + '\n');
const read = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const sameIds = (a, b) => a.length === b.length && b.every(id => a.includes(id));
const s8 = (x) => String(x || '').slice(0, 8);
const running = c => c?.pid && c.exitCode === null && c.signalCode === null;
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const canon = (v) => (v && typeof v === 'object' ? (Array.isArray(v) ? v.map(canon) : Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])]))) : v);
const deepEq = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const upUuid = () => randomUUID().toUpperCase();
const batchOf = (uuid) => 'r' + uuid.replace(/-/g, '').slice(0, 12).toLowerCase();   // v2 §2，测试自己算，不 import reboot.mjs
class Mismatch extends Error {}
function expect(ok, got, want) {
  if (!ok) throw new Mismatch('拿到 ' + JSON.stringify(got) + '，期望 ' + want);
}
let interrupted = false;
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { interrupted = true; });
async function until(check, ms, interval = 100) {
  const end = Date.now() + ms;
  do {
    if (interrupted) throw new Error('测试被中断');
    const result = await check();
    if (result) return result;
    await sleep(interval);
  } while (Date.now() < end);
  return null;
}

async function ports() {
  const servers = [];
  try {
    while (servers.length < 3) {
      const s = net.createServer();
      await new Promise((resolve, reject) => s.once('error', reject).listen(0, '127.0.0.1', resolve));
      servers.push(s);
    }
    const out = servers.map(s => String(s.address().port));
    if (out.some(p => ['4747', '4748', '4749'].includes(p))) throw new Error('随机端口撞上线上端口');
    return out;
  } finally {
    await Promise.all(servers.map(s => new Promise(resolve => s.close(resolve))));
  }
}
function launch(f, program, args) {
  const child = spawn(program, args, { cwd: f.home, env: f.env, stdio: 'ignore' });
  child.on('error', e => { child.failure = e; });
  f.children.push(child);
  return child;
}
async function stop(child) {
  if (!running(child)) return;
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill('SIGKILL');
  await exited;
}
// 只认这一项沙盒里的套接字：名字 ccb-…、目录就是本项的 tmux/（-S 绝对路径，目录不在只报错，不会退回默认服务器）
function socket(f, name) {
  if (!/^ccb-[\w-]+$/.test(name)) throw new Error('非法试验窗口名');
  const file = path.join(f.winDir, name + '.sock');
  if (Buffer.byteLength(file) >= 104) throw new Error('试验套接字路径太长 ' + file);
  return file;
}
function tmuxAt(f, sock, ...args) {
  if (!sock.startsWith(f.dir + '/')) throw new Error('套接字不在本项沙盒里 ' + sock);
  return spawnSync(tmux, ['-S', sock, ...args], { env: f.env, cwd: f.home, timeout: 4000, encoding: 'utf8' });
}
const client = (f, name, ...args) => tmuxAt(f, socket(f, name), ...args);
function ours(f) {   // 命令行里带本项沙盒路径的进程（沙盒目录 mkdtemp 生成、只有这一项用）
  const r = spawnSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 16 << 20 });
  if (r.status !== 0) throw new Error('ps 没跑成 ' + (r.stderr || r.error));
  return r.stdout.split('\n').filter(l => l.includes(f.dir)).map(l => ({ pid: Number(l.trim().split(/\s+/)[0]), cmd: l.trim() })).filter(x => x.pid > 1 && x.pid !== process.pid);
}
async function cleanup(f) {
  await stop(f.service);
  await Promise.all(f.children.map(stop));
  if (f.locked) spawnSync('/usr/bin/chflags', ['-R', 'nouchg', f.dir]);
  const errors = [];
  const socks = [path.join(f.dir, 'base.sock')];
  if (fs.existsSync(f.winDir)) for (const e of fs.readdirSync(f.winDir, { withFileTypes: true })) if (e.isSocket() && /^ccb-[\w-]+\.sock$/.test(e.name)) socks.push(path.join(f.winDir, e.name));
  for (const sock of socks) {
    if (!fs.existsSync(sock)) continue;
    const r = tmuxAt(f, sock, 'kill-server');
    if (r.status !== 0 && !/no server running|Connection refused|No such file/i.test(r.stderr || '')) errors.push(path.basename(sock) + ' ' + (r.error || r.stderr));
  }
  // 看护（/bin/sh … ccb-watch）在 tmux 退出后写一行 end、收走套接字再退；假 claude 收到 SIGHUP 退出
  await until(() => !ours(f).length, 4000, 200).catch(() => null);
  const left = ours(f);
  for (const p of left) { try { process.kill(p.pid, 'SIGKILL'); } catch {} }
  for (const p of [...(f.panes || []), ...(f.xp ? [f.xp] : [])]) if (pidAlive(p.pid)) { try { process.kill(p.pid, 'SIGKILL'); } catch {} errors.push('窗格进程 ' + p.pid + ' 没随 tmux 退出'); }
  if (left.length) errors.push('还剩 ' + left.length + ' 个沙盒进程，已按 pid 硬停：' + left.map(p => p.cmd.slice(0, 80)).join(' | '));
  if (f.locked) spawnSync('/usr/bin/chflags', ['-R', 'nouchg', f.dir]);
  fs.rmSync(f.dir, { recursive: true, force: true, maxRetries: 3 });
  if (fs.existsSync(f.dir)) errors.push('沙盒目录没删掉 ' + f.dir);
  if (errors.length) throw new Error('收尾：' + errors.join('；'));
}

// --help 不计开窗。先记实际 argv；quit：立即退出；linger：不登记、3 秒后退出；否则用原会话号重新登记、留 240 秒
const fakeClaude = '#!' + process.execPath + '\n' + String.raw`
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === '--help') { console.log('  -n, --name <name>  session name'); process.exit(0); }
const i = args.indexOf('--resume'), sid = i < 0 ? null : args[i + 1];
const home = process.env.HOME, pid = process.pid, now = Date.now();
fs.appendFileSync(path.join(home, 'runs'), JSON.stringify({ sid, args, pid, at: now }) + '\n');
if (!sid || fs.existsSync(path.join(home, 'quit'))) process.exit(1);
if (fs.existsSync(path.join(home, 'linger'))) setTimeout(() => process.exit(1), 3000);
else {
  const reg = { pid, sessionId: sid, cwd: process.cwd(), startedAt: now, kind: 'interactive',
    entrypoint: 'cli', status: 'idle', statusUpdatedAt: now, updatedAt: now };
  fs.writeFileSync(path.join(home, '.claude/sessions', pid + '.json'), JSON.stringify(reg));
  const inbox = path.join(home, 'inbox');
  if (fs.existsSync(inbox)) {
    const rule = '─'.repeat(40);
    console.log(rule + '\n❯ \n' + rule);
    process.stdin.on('data', chunk => fs.appendFileSync(inbox, chunk));
  }
  if (fs.existsSync(path.join(home, 'early-exit'))) setTimeout(() => process.exit(1), 6000);
  else setTimeout(() => process.exit(0), 240000);
}
`;
// agy：models 什么都不给；别的调用一律记下来（这批里一次都不该有）
const fakeAgy = '#!/bin/sh\n[ "$1" = models ] && exit 0\nprintf \'%s\\n\' "$*" >> "$HOME/agy-runs"\nexec /bin/sleep 240\n';

function writeConfig(f) { write(path.join(f.data, 'config.json'), f.config); }
async function prepare(f) {
  if (!tmux || !fs.existsSync(server)) throw new Error('找不到 tmux 或 ' + server);
  const [port, preview, remote] = await ports();
  const bin = path.join(f.home, 'bin'), chief = path.join(f.dir, 'chief.json');
  for (const p of [bin, f.data, f.winDir, f.sessions, f.project]) fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude'), fakeClaude, { mode: 0o755 });
  if (f.o.agy) fs.writeFileSync(path.join(bin, 'agy'), fakeAgy, { mode: 0o755 });
  fs.writeFileSync(path.join(f.home, 'runs'), '');
  fs.writeFileSync(path.join(f.data, '.token'), f.key, { mode: 0o600 });
  write(chief, { session_id: f.chief, generation: 1 });
  const org = { chief };
  if (f.o.standing !== undefined) {   // 常设岗位名单：第一行窗口名，后面是会话号
    const list = path.join(f.dir, 'standing.txt');
    fs.writeFileSync(list, 'w-' + f.o.standing + '\n' + f.ids[f.o.standing] + '\n');
    org.standing = { oncall: list };
  }
  f.config = { ...(f.o.noAuto ? {} : { autoResume: true }), ...(f.o.config || {}), org };
  writeConfig(f);
  write(f.load, 5);
  fs.writeFileSync(f.press, '1\n');
  fs.writeFileSync(f.bootFile, f.bootA + '\n');
  f.env = {
    HOME: f.home, TMPDIR: f.dir, TMUX_TMPDIR: f.dir, TERM: 'xterm-256color',
    // 必须是 UTF-8：没有 LANG 时 tmux 3.7 把 list-panes -F 里的制表符换成 _，服务认不出任何窗格（旧版夹具 panes 全是 null 的原因）
    LANG: 'en_US.UTF-8',
    PATH: bin + ':/usr/bin:/bin:/usr/sbin:/sbin', CCBOARD_LOGIN_PATH: '0', CCBOARD_BIN_FALLBACKS: bin,
    CCBOARD_PORT: port, CCBOARD_PREVIEW_PORT: preview, CCBOARD_REMOTE_PORT: remote,
    CCBOARD_DATA: f.data, CCBOARD_TMUX_SOCKET: path.join(f.dir, 'base.sock'),
    CCBOARD_LOADAVG_FILE: f.load, CCBOARD_LOAD_POLL_MS: '500', CCBOARD_RESTORE_GAP_MS: String(GAP),
    CCBOARD_RESPAWN_MS: '300', CCBOARD_SECURITY: '/usr/bin/false', CCBOARD_SUGGEST_MS: '800',
    CCBOARD_BOOT_ID_FILE: f.bootFile, CCBOARD_VMPRESSURE_FILE: f.press,
    ...(f.o.env || {}),
  };
  const help = spawnSync(path.join(bin, 'claude'), ['--help'], { env: f.env, cwd: f.home, timeout: 5000, encoding: 'utf8' });
  if (help.status !== 0 || !help.stdout.includes('--name')) throw new Error('假 claude 没有正常启动');
}
async function get(f, route) {
  const res = await fetch('http://127.0.0.1:' + f.env.CCBOARD_PORT + route, {
    headers: route === '/health' ? {} : { 'x-ccboard': f.key },
    signal: AbortSignal.timeout(3000), redirect: 'error',
  });
  if (!res.ok) throw new Error(route + ' HTTP ' + res.status);
  return res.json();
}
async function post(f, route, body, ui = false) {
  const headers = { 'x-ccboard': f.key, 'content-type': 'application/json' };
  if (ui) headers.origin = 'http://127.0.0.1:' + f.env.CCBOARD_PORT;   // 带 Origin = 他本人在界面上点的
  const res = await fetch('http://127.0.0.1:' + f.env.CCBOARD_PORT + route, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(5000), redirect: 'error' });
  return { code: res.status, ...(await res.json().catch(() => ({}))) };
}
const logOf = (f, k) => { try { return fs.readFileSync(path.join(f.dir, 'server-' + k + '.out'), 'utf8'); } catch { return ''; } };
const logTail = (f) => logOf(f, f.starts).split('\n').filter(l => /^(reboot|restore|crash|datadir|listen) /.test(l) || /Error|at file:/.test(l)).slice(-6).join(' | ');
async function state(f) {
  if (!running(f.service)) {
    const msg = '试验服务已退出 ' + (f.service?.failure || f.service?.exitCode) + ' ' + logTail(f);
    throw f.starts > 1 ? new Mismatch(msg) : new Error(msg);   // 第一次起得来、重启后自己退了：是行为问题
  }
  const s = await get(f, '/api/state?peek=1');
  if (!s.sandbox || s.home !== f.home || !Array.isArray(s.sessions)) throw new Error('试验场状态不符');
  return s;
}
async function start(f) {
  const k = ++f.starts, fd = fs.openSync(path.join(f.dir, 'server-' + k + '.out'), 'w');
  f.service = spawn(process.execPath, [server], { cwd: f.home, env: f.env, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  f.service.on('error', e => { f.service.failure = e; });
  f.children.push(f.service);
  const svc = f.service;
  const ready = await until(async () => {
    if (!running(svc)) return 'dead';
    const h = await get(f, '/health').catch(() => null);
    if (!h) return false;
    if (!h.sandbox || h.pid !== svc.pid || h.data !== f.data) throw new Error('端口不属于本项服务');
    return 'up';
  }, 20000);
  if (ready !== 'up') {
    const msg = '第 ' + k + ' 次起服务没起来（' + (ready || '超时') + '）' + logTail(f);
    throw k > 1 ? new Mismatch(msg) : new Error(msg);
  }
}
// 每个窗格一台 tmux（由测试直接看护，-D 在前台）。掉电时一起硬停，不留正常退出的 end 记录
async function pane(f, index, sid) {
  const name = 'ccb-00000' + index, sock = socket(f, name);
  const child = launch(f, tmux, ['-S', sock, '-f', '/dev/null', '-D']);
  const up = await until(() => running(child) && fs.existsSync(sock) && client(f, name, 'list-sessions').status === 0, 6000);
  if (!up) throw new Error(name + ' 没有启动');
  const r = client(f, name, 'new-session', '-d', '-s', name, '-c', f.home, '/bin/sleep', '600');
  const pid = Number(client(f, name, 'list-panes', '-t', name, '-F', '#{pane_pid}').stdout);
  if (r.status !== 0 || !(pid > 1)) throw new Error(name + ' 没开出窗格 ' + r.stderr);
  const at = Date.now() - (index + 1) * 60000;   // 下标越小最后动静越新
  write(path.join(f.project, sid + '.jsonl'), {
    type: 'user', message: { role: 'user', content: '试验窗口 ' + index }, timestamp: new Date(at).toISOString(),
  });
  const reg = path.join(f.sessions, pid + '.json');
  const register = () => write(reg, {
    pid, sessionId: sid, cwd: f.home, startedAt: at - 1000, kind: 'interactive', entrypoint: 'cli',
    status: 'idle', statusUpdatedAt: at, updatedAt: at, name: 'w-' + index, nameSource: 'derived',
  });
  return { name, sock, pid, sid, child, register, reg, index };
}
async function onBoard(f, panes) {
  let s;
  const ok = await until(async () => {
    s = await state(f);
    return s.org?.chief === f.chief && panes.every(p => s.sessions.some(x => x.sid === p.sid && x.pid === p.pid && x.tmux === p.name));
  }, 20000, 200);
  if (!ok) throw new Error('假会话未就绪，拿到 ' + JSON.stringify({ chief: s?.org?.chief, panes: s?.sessions.map(x => x.tmux) }) + '，期望 ' + panes.length + ' 个窗格和点名总管');
}
function snapshot(f) { return read(f.live); }
// 收齐 = 每个留下来的会话号和它的窗格名都在、重启前就退出的 x 不在
function snapOk(f, snap) {
  if (!snap) return false;
  const t = JSON.stringify(snap);
  return f.panes.every(p => t.includes(p.sid) && t.includes(p.name)) && !t.includes(f.xs);
}
// 改快照：v2 §3 的形状 { v, boot, at, items: { sid: 条目 } }。没有快照（旧代码）就不改，由后面的断言报
function patchSnap(f, fn) {
  if (!f.snap) return false;
  if (!f.snap.items || typeof f.snap.items !== 'object') throw new Mismatch('live.json 没有 items 对象：' + JSON.stringify(f.snap).slice(0, 160));
  fn(f.snap);
  fs.writeFileSync(f.live, JSON.stringify(f.snap));
  return true;
}

// 开机甲：起窗格和服务，x 在掉电前正常退出，等 live.json 收齐（旧代码没有这个文件：4 秒不出现就往下走，由断言报）
async function boot1(f) {
  f.panes = [];
  for (let i = 0; i < f.n; i++) f.panes.push(await pane(f, i, f.ids[i]));
  f.xp = await pane(f, f.n, f.xs);
  for (const p of [...f.panes, f.xp]) p.register();
  await start(f);
  await onBoard(f, [...f.panes, f.xp]);
  await stop(f.xp.child);
  fs.rmSync(f.xp.reg, { force: true });
  if (!await until(() => !pidAlive(f.xp.pid), 5000)) throw new Error('x 的窗格进程没退');
  let snap = null;
  const has = await until(() => fs.existsSync(f.live), 4000, 200);
  if (has) await until(() => snapOk(f, (snap = snapshot(f))), 20000, 300);
  f.snapNote = !has ? 'live.json 未写出' : snapOk(f, snap) ? 'ok' : 'live.json 不完整';
}
// 掉电：硬停服务和全部窗格；按需改坏文件；换开机编号乙（hold：负载 40 先挡住第一个接回）再起服务
async function cut(f, { change, hold = true } = {}) {
  await stop(f.service);
  await Promise.all(f.panes.map(p => stop(p.child)));
  if (!await until(() => f.panes.every(p => !pidAlive(p.pid)), 5000)) throw new Error('模拟掉电后仍有原窗格进程存活');
  f.snap = snapshot(f);
  if (f.snapNote === 'ok' && !snapOk(f, f.snap)) f.snapNote = 'live.json 停服务时又变了';
  if (f.snapNote !== 'ok') f.snap = null;
  fs.writeFileSync(f.bootFile, f.bootB + '\n');
  write(f.load, hold ? 40 : 5);
  if (change) await change(f.snap);
  f.t1 = Date.now();
  await start(f);
}
async function outage(f, opts) { await boot1(f); await cut(f, opts); }

function crashes(f) { const a = read(f.arch); return (a && a.crashes) || {}; }
function batch(f, sids = f.ids) {
  const all = crashes(f), c = all[f.batch];
  expect(Object.keys(all).length === 1 && c?.reboot === true && sameIds(c.sids || [], sids),
    { ids: Object.keys(all), reboot: c?.reboot, sids: (c?.sids || []).map(s8), live: f.snapNote }, 'archive.json 里只有 ' + f.batch + ' 这一个重启批次（reboot=true），包含 ' + sids.map(s8).join(','));
  return c;
}
// 补记：横幅是这批、lost 是重启前还开着的那几个（负载 40 挡着，还没开始接）
async function recorded(f, sids = f.ids) {
  let s;
  const ok = await until(async () => {
    s = await state(f);
    const mine = (s.lost || []).filter(x => x.crash === f.batch);
    return s.crash?.id === f.batch && s.crash.n === sids.length && sameIds(mine.map(x => x.sid), sids);
  }, 6000, 200);
  expect(ok, { crash: s?.crash || null, lost: (s?.lost || []).map(x => s8(x.sid) + ':' + x.crash), reboot: s?.reboot ?? null, live: f.snapNote },
    '补记成重启批次 ' + f.batch + '（r + 乙的前 12 位）：crash.n=' + sids.length + '，lost 是重启前还开着的 ' + sids.map(s8).join(','));
  batch(f, sids);
  return s;
}
function runs(f) {
  const rows = fs.readFileSync(path.join(f.home, 'runs'), 'utf8').split('\n').filter(Boolean).map(s => JSON.parse(s));
  for (const { sid, args } of rows) {
    const tail = args[0] === '--name' ? args.slice(2) : args;
    expect(f.ids.includes(sid) && tail.length === 2 && tail[0] === '--resume' && tail[1] === sid,
      args, '只接回这批里的原会话（不含重启前就退出的 x），--resume <会话号> 不带话');
  }
  return rows;
}
const agyRuns = (f) => { try { return fs.readFileSync(path.join(f.home, 'agy-runs'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
async function finish(f, offset = 0, { sids = f.ids, banner = false, ms = Math.max(45000, sids.length * 20000) } = {}) {
  let s;
  const done = await until(async () => {
    s = await state(f);
    if (s.crash?.why === 'unsure') throw new Mismatch('拿到 why=unsure，期望自动接回');
    if (banner && runs(f).length && s.crash?.id !== f.batch) throw new Mismatch('已经开始接回（' + runs(f).length + ' 个），横幅却是 ' + JSON.stringify(s.crash) + '，期望 crash.id=' + f.batch);
    return s.crash?.id === f.batch && s.crash.state === 'done' && s.crash.fail === 0 && sids.every(sid => s.sessions.some(x => x.sid === sid && x.tmux));
  }, ms, 200);
  const rows = runs(f).slice(offset);
  expect(done && sameIds(rows.map(r => r.sid), sids) && rows.every(r => s.sessions.some(x => x.sid === r.sid && x.pid === r.pid)),
    { crash: s.crash, starts: rows.map(r => s8(r.sid)), live: s.sessions.map(x => s8(x.sid)) },
    '自动接完本批：' + sids.length + ' 个会话各启动一次且都回到墙上');
  batch(f, sids);
  return rows;
}
async function settle(f, ms = 40000) {   // 等这批停下（stopped / done），停下后再多等一个间隔，看还有没有接着开
  let crash;
  await until(async () => { crash = (await state(f)).crash; return crash?.state === 'stopped' || crash?.state === 'done'; }, ms, 300);
  if (crash?.state === 'stopped') await sleep(GAP + 500);
  return (await state(f)).crash;
}

async function powerLoss(f) {
  await outage(f);
  await recorded(f);
  write(f.load, 5);
  const rows = await finish(f, 0, { banner: true });
  expect(rows[0].sid === f.chief, rows.map(r => s8(r.sid)), '最先接回总管 ' + s8(f.chief));
  const log = logOf(f, f.starts);   // 试验服务把 server.log 的输出重定向到本次启动的文件。
  expect(/^reboot /m.test(log) && !/^resume none\b/m.test(log), log.match(/^resume none.*$/gm), '接回日志可读，且没有 resume none');
}
async function restartTwice(f) {
  await outage(f);
  await recorded(f);
  write(f.load, 5);
  // 直接盯假进程，赶在服务确认第 2 个成功前打断。后两次启动沿用同一个乙
  const second = await until(() => {
    if (!running(f.service)) throw new Mismatch('第 2 个会话启动前试验服务已退出 ' + logTail(f));
    return runs(f).length >= 2;
  }, 30000, 40);
  const first = runs(f);
  expect(second && first.length === 2 && first[0].sid !== first[1].sid, first.map(r => s8(r.sid)), '重启前恰好启动 2 个不同会话');
  write(f.load, 40);
  for (let i = 0; i < 2; i++) {
    await stop(f.service);
    await start(f);
    let s;
    await until(async () => { s = await state(f); return !!s.crash; }, 6000, 200);
    expect(s.crash?.id === f.batch, s.crash, '服务重启后横幅仍是 ' + f.batch);
    batch(f);
  }
  write(f.load, 5);
  await finish(f);
  await sleep(GAP + 500);
  batch(f);
  expect(runs(f).length === 3, runs(f).map(r => s8(r.sid)), '跨 3 次启动共 3 次 --resume');
  const line = (k) => logOf(f, k).split('\n').filter(l => l.startsWith('reboot '));
  expect(/ rec=3( |$)/.test(line(2)[0] || '') && [3, 4].every(k => line(k).length === 1 && / rec=0( |$)/.test(line(k)[0])),
    [2, 3, 4].map(k => line(k).join(' / ') || '无'), '日志：重启后第一次起服务 reboot … rec=3，之后两次 rec=0');
}
async function breaker(f) {
  const quit = path.join(f.home, 'quit');
  write(quit, true);
  await outage(f);
  await recorded(f);
  write(f.load, 5);
  const crash = await settle(f);
  await stop(f.service);
  const c = batch(f), attempts = runs(f);
  const tried = [...new Set(attempts.map(r => r.sid))];   // unarchive 对同一个会话会立即重开一次，按不同会话数
  expect(crash?.id === f.batch && crash.state === 'stopped' && crash.why === 'breaker' && c.failed?.length === 0 && c.auto?.trips === 1 && tried.length === 3,
    { crash, failed: c.failed, auto: c.auto, tried: tried.map(s8) }, '连续 3 个开不起来就停：why=breaker、failed 为空、auto.trips=1、第 4 个没试');
  fs.unlinkSync(quit);
  await start(f);
  await finish(f, attempts.length);
}
async function reusedPid(f) {
  let other;
  await outage(f, { change: () => {
    const old = f.panes.find(p => p.sid === f.chief);
    // 套接字若已消失，旧窗格直接判死，PID 那一支根本不会走
    const r = client(f, old.name, 'list-panes');
    if (!fs.existsSync(old.sock) || !/no server running|Connection refused/i.test(r.stderr || '')) throw new Error('未留下拒绝连接的旧套接字 ' + old.name);
    other = launch(f, '/bin/sleep', ['600']);
    if (!running(other)) throw new Error('替代进程没起来');
    const now = Date.now();
    write(path.join(f.sessions, other.pid + '.json'), { pid: other.pid, sessionId: f.chief, cwd: f.home, startedAt: now - 5000, kind: 'interactive', entrypoint: 'cli', status: 'idle', statusUpdatedAt: now, updatedAt: now });
    patchSnap(f, (s) => {
      const e = s.items[f.chief]; let n = 0;
      for (const k of ['pid', 'panePid']) if (e && e[k] === old.pid) { e[k] = other.pid; n++; }
      expect(n > 0, e, '快照里总管的条目带旧窗格的 pid 或 panePid');
    });
  } });
  await recorded(f);
  write(f.load, 5);
  await finish(f);
  if (!running(other)) throw new Error('替代进程提前退出，未覆盖 PID 复用');
}
async function badArchive(f) {
  let bad;
  await outage(f, { change: () => {
    const good = JSON.stringify({ items: { [randomUUID()]: { provider: 'claude', title: '早先归档的窗口', cwd: f.home, prompt: '旧活'.repeat(40), state: 'archived', archivedAt: Date.now() - 3600e3 } }, crashes: {} }, null, 1);
    bad = Buffer.from(good.slice(0, Math.floor(good.length / 2)));
    try { JSON.parse(bad.toString()); throw new Error('截断件还能解析'); } catch (e) { if (!(e instanceof SyntaxError)) throw e; }
    fs.writeFileSync(f.arch, bad);
  } });
  await sleep(1000);
  write(f.load, 5);
  await sleep(2500);
  const s = await state(f), files = fs.readdirSync(f.data);
  const copies = files.filter(x => x.startsWith('archive.json.bad-'));
  expect(copies.some(x => sha(fs.readFileSync(path.join(f.data, x))) === sha(bad)), { copies, files }, '读不懂的 archive.json 原样另存成 archive.json.bad-*（哈希和截断件相同）');
  expect(files.some(x => x.startsWith('live.json.held-')), { files, live: f.snapNote }, 'live.json 挪开留证成 live.json.held-*');
  expect(s.reboot?.why === 'archive', s.reboot ?? null, '/api/state.reboot.why=archive');
  expect(!s.crash && runs(f).length === 0, { crash: s.crash, runs: runs(f).length }, '不补记、不自动接');
}
async function keptItems(f) {
  const [X, Y] = f.ids, want = {};
  await outage(f, { change: () => {
    const a = read(f.arch) || {};
    a.items = a.items && typeof a.items === 'object' ? a.items : {};
    const now = Date.now();
    a.items[X] = { sid: X, provider: 'claude', title: 'X 归档到一半就掉电', cwd: f.home, prompt: '试验窗口 0', state: 'archiving', archivedAt: now - 3000, stopAt: now + 30000, project: { key: 'other', name: '其他' } };
    a.items[Y] = { sid: Y, provider: 'claude', title: 'Y 早就归档', cwd: f.home, prompt: '试验窗口 1', state: 'archived', archivedAt: now - 3600e3, project: { key: 'other', name: '其他' } };
    write(f.arch, a);
    want[X] = a.items[X]; want[Y] = a.items[Y];
  } });
  // 起服务就补记完了；在 X 的 stopAt 之前比（到点后 scheduleStop 把 archiving 收成 archived，那是原有的「接着办」，不算补记改的）
  const items = read(f.arch)?.items || {};
  expect(deepEq(items[X], want[X]) && deepEq(items[Y], want[Y]), { X: items[X], Y: items[Y] }, '补记前后 X（archiving）和 Y（archived）的条目一个字节都没改');
  await recorded(f, [f.chief]);
  write(f.load, 5);
  await finish(f, 0, { sids: [f.chief] });
  await sleep(GAP + 500);
  expect(!runs(f).some(r => r.sid === X || r.sid === Y), runs(f).map(r => s8(r.sid)), 'X、Y 一次都没接');
}
async function graceArchive(f) {
  await boot1(f);
  expect(f.snapNote === 'ok', f.snapNote, '服务正常时 live.json 收齐还开着的 3 个（不含已退出的 x）');
  const a = f.panes[0];
  const r = await post(f, '/api/archive', { sid: a.sid });
  if (!r.ok) throw new Error('归档请求没成 ' + JSON.stringify(r));
  const t0 = Date.now();
  let snap = null;
  const gone = await until(() => {
    snap = snapshot(f);
    const t = JSON.stringify(snap || '');
    return !!snap && !t.includes(a.sid) && f.panes.slice(1).every(p => t.includes(p.sid));
  }, 6000, 200);
  const inGrace = Date.now() - t0 < 8000 && pidAlive(a.pid);
  expect(gone && inGrace, { gone: !!gone, ms: Date.now() - t0, paneAlive: pidAlive(a.pid), has: JSON.stringify(snap || '').includes(a.sid) }, '归档后 8 秒宽限内（窗格还活着）live.json 已经不收它');
}
async function staleSnap(f, shift, why) {
  await outage(f, { change: () => patchSnap(f, (s) => { s.at = Date.now() + shift; }) });
  const s = await recorded(f), c = batch(f);
  expect(s.crash.why === why && c.at >= f.t1 && c.at <= Date.now(), { why: s.crash.why, at: c.at, t1: f.t1 }, '横幅 why=' + why + '，批次时间 c.at 是补记那一刻');
  write(f.load, 5);
  await sleep(4000);
  const s2 = await state(f);
  expect(runs(f).length === 0 && s2.crash?.why === why, { runs: runs(f).length, crash: s2.crash }, '不自动接，横幅仍是 why=' + why);
}
async function badSnap(f) {
  // 不起窗格：上次的 live.json 写到一半就掉电，这次开机编号是乙
  const good = JSON.stringify({ v: 1, boot: f.bootA, at: Date.now() - 60000, items: { [f.ids[0]]: { title: '试验窗口 0', cwd: f.home, provider: 'claude', tmux: 'ccb-000000', lastAt: Date.now() - 60000 } } });
  fs.writeFileSync(f.live, good.slice(0, Math.floor(good.length / 2)));
  fs.writeFileSync(f.bootFile, f.bootB + '\n');
  await start(f);
  await sleep(2500);
  const s = await state(f), files = fs.readdirSync(f.data);
  expect(s.reboot?.why === 'snapshot', s.reboot ?? null, '/api/state.reboot.why=snapshot');
  expect(files.some(x => x.startsWith('live.json.held-')), files, '读不懂的 live.json 挪成 live.json.held-*');
  expect(!s.crash && !Object.keys(crashes(f)).length && runs(f).length === 0, { crash: s.crash, crashes: Object.keys(crashes(f)) }, '不补记、不自动接');
}
async function unknown(f, why, change) {
  await outage(f, { change });
  await sleep(1000);
  write(f.load, 5);
  await sleep(2500);
  const s = await state(f), files = fs.readdirSync(f.data);
  expect(s.reboot?.why === why, { reboot: s.reboot ?? null, crash: s.crash, live: f.snapNote }, '/api/state.reboot.why=' + why);
  expect(files.some(x => x.startsWith('live.json.held-')), files, 'live.json 挪开留证成 live.json.held-*');
  expect(!s.crash && !Object.keys(crashes(f)).length && runs(f).length === 0, { crash: s.crash, crashes: Object.keys(crashes(f)), runs: runs(f).length }, '不补记、不自动接');
}
async function serviceOnly(f) {
  await boot1(f);
  await stop(f.service);
  await start(f);   // 同一个开机编号甲，窗格都还活着
  await sleep(9000);   // 进程没了要 6 秒才记，等够
  const s = await state(f);
  expect(!s.crash && !(s.lost || []).length && runs(f).length === 0 && f.panes.every(p => s.sessions.some(x => x.sid === p.sid && x.pid === p.pid && x.tmux === p.name)),
    { crash: s.crash, lost: (s.lost || []).length, runs: runs(f).length, wall: s.sessions.map(x => s8(x.sid)) }, '只重启服务：不补记、lost 0、一个都没重开，3 个原样在墙上');
}
async function pressure(f) {
  await outage(f, { change: () => fs.writeFileSync(f.press, '2\n') });
  await recorded(f);
  write(f.load, 5);   // 负载不挡了，只剩内存压力
  let s;
  const waiting = await until(async () => { s = await state(f); return s.crash?.state === 'waiting'; }, 5000, 200);
  await sleep(3000);
  s = await state(f);
  expect(waiting && s.crash?.state === 'waiting' && runs(f).length === 0, { crash: s.crash, runs: runs(f).length }, '内存压力 2 档：一个都不开，横幅 state=waiting');
  fs.writeFileSync(f.press, '4\n');
  const stopped = await until(async () => { s = await state(f); return s.crash?.state === 'stopped'; }, 5000, 200);
  expect(stopped && s.crash.why === 'memory' && runs(f).length === 0, { crash: s.crash, runs: runs(f).length }, '改成 4 档：停下 why=memory，一个都没开');
}
async function pressureMissing(f) {
  await outage(f, { change: () => fs.rmSync(f.press, { force: true }) });
  await recorded(f);
  write(f.load, 5);
  let s;
  const stopped = await until(async () => { s = await state(f); return s.crash?.state === 'stopped'; }, 4000, 200);
  expect(stopped && s.crash.why === 'memory' && runs(f).length === 0, { crash: s.crash, runs: runs(f).length }, '读不到内存压力：立刻停下 why=memory，一个都没开');
}
async function pressureWait(f) {
  await outage(f, { hold: false, change: () => fs.writeFileSync(f.press, '2\n') });   // 负载不挡（LOAD_WAIT 调短了，挡了会先停在 why=load）
  await recorded(f);
  let s;
  const stopped = await until(async () => { s = await state(f); return s.crash?.state === 'stopped'; }, 9000, 200);
  expect(stopped && s.crash.why === 'memory' && runs(f).length === 0, { crash: s.crash, runs: runs(f).length }, '内存压力一直 2 档、等满 LOAD_WAIT：停下 why=memory，一个都没开');
}
async function relayHold(f) {
  let q, h;
  await outage(f, { change: () => {
    const now = Date.now(), from = { sid: randomUUID(), tmux: 'ccb-abcdef', name: '别的窗口', provider: 'claude' }, to = { sid: f.chief, tmux: f.panes[f.n - 1].name };
    q = { id: 'rq' + now.toString(36), at: now - 120000, from, to, body: '排给总管的一句话', fyi: false, state: 'queued', why: null, sentAt: null };
    h = { id: 'rh' + now.toString(36), at: now - 60000, from, to, body: '知会一声，不用回', fyi: true, state: 'held', why: null, sentAt: null };
    write(f.relay, { items: [q, h] });
  } });
  const item = (id) => (read(f.relay)?.items || []).find(e => e.id === id) || null;
  const slim = (e) => e && { state: e.state, why: e.why, hold: e.hold, was: e.was, at0: e.at0 };
  const heldBoth = () => { const a = item(q.id), b = item(h.id); return a?.state === 'held' && a.hold === f.batch && b?.state === 'held' && b.hold === f.batch; };
  const ok1 = await until(() => { const a = item(q.id), b = item(h.id); return heldBoth() && a.was === 'queued' && b.was === 'held'; }, 4000, 200);
  expect(ok1, { q: slim(item(q.id)), h: slim(item(h.id)), live: f.snapNote }, '补记时排给这批的两条都扣成 held，hold=' + f.batch + '、was=原状态');
  await recorded(f);
  write(f.load, 5);
  const back = await until(async () => (await state(f)).sessions.some(x => x.sid === f.chief && x.tmux), 20000, 300);
  expect(back, runs(f).map(r => s8(r.sid)), '总管自动接回上墙');
  await sleep(5000);
  expect(heldBoth(), { q: slim(item(q.id)), h: slim(item(h.id)) }, '总管接回后 5 秒两条仍扣着：没发、没过期');
  const r0 = await post(f, '/api/crash', { id: f.batch, action: 'release' });
  await sleep(600);
  expect(heldBoth(), { r0, q: slim(item(q.id)), h: slim(item(h.id)) }, '不带 Origin 的「放出」不算，两条仍扣着');
  const r1 = await post(f, '/api/crash', { id: f.batch, action: 'release' }, true);
  const rel = await until(() => {
    const a = item(q.id), b = item(h.id);
    return a && !a.hold && (a.state === 'queued' || (a.state === 'failed' && /^dry/.test(a.why || ''))) && a.at0 === q.at && b && b.state === 'held' && !b.hold;
  }, 3000, 200);
  expect(r1.ok === true && rel, { r1, q: slim(item(q.id)), h: slim(item(h.id)) }, '他本人点「放出」：queued 那条回到 queued（at0 留原时间），知会那条变回普通 held');
}
async function lingerBreaker(f) {
  write(path.join(f.home, 'linger'), true);
  await outage(f);
  await recorded(f);
  write(f.load, 5);
  const crash = await settle(f, 80000);
  const c = batch(f), tried = [...new Set(runs(f).map(r => r.sid))];
  expect(crash?.state === 'stopped' && crash.why === 'breaker' && c.failed?.length === 0 && c.auto?.trips === 1 && tried.length === 3,
    { crash, failed: c.failed, auto: c.auto, tried: tried.map(s8) }, '起来 3 秒又退（12 秒内没窗格）连续 3 个：why=breaker、failed 为空、auto.trips=1、第 4 个没试');
}
async function keychainBreaker(f) {
  await outage(f);
  await recorded(f);
  write(f.load, 5);
  const crash = await settle(f, 25000);
  const c = batch(f);
  expect(crash?.state === 'stopped' && crash.why === 'breaker' && c.failed?.length === 0 && runs(f).length === 0,
    { crash, failed: c.failed, auto: c.auto, runs: runs(f).length }, '钥匙串里没 token 连续 3 个：why=breaker、failed 为空、一个 claude 都没起');
}
async function agyNever(f) {
  const A = f.ids[0], rest = f.ids.slice(1);
  await outage(f, { change: () => patchSnap(f, (s) => {
    expect(!!s.items[A], Object.keys(s.items).map(s8), '快照里有 ' + s8(A));
    s.items[A].provider = 'antigravity';
  }) });
  await recorded(f);
  write(f.load, 5);
  let s;
  const done = await until(async () => { s = await state(f); return rest.every(sid => s.sessions.some(x => x.sid === sid && x.tmux)) && s.crash?.state === 'stopped'; }, 40000, 300);
  await sleep(GAP + 500);
  s = await state(f);
  expect(done && s.crash?.why === 'human' && !runs(f).some(r => r.sid === A) && agyRuns(f).length === 0,
    { crash: s.crash, runs: runs(f).map(r => s8(r.sid)), agy: agyRuns(f) }, 'Antigravity 不自动接：Claude 的两个接完停在 why=human，agy 一次都没起');
}
async function endedWindow(f) {
  const E = { sid: f.ids[0], name: 'ccb-000000' }, rest = f.ids.slice(1);   // 窗格要到 boot1 才起，这里只用名字
  await outage(f, { change: () => {
    const t = spawnSync('/bin/date', ['+%Y-%m-%dT%H:%M:%S%z'], { encoding: 'utf8' }).stdout.trim();
    if (!/^\d{4}-\d\d-\d\dT/.test(t)) throw new Error('date 没给出时间');
    fs.appendFileSync(path.join(f.data, 'tmux-exit.log'), `${t} start ${E.name} pid=4242\n${t} end ${E.name} pid=4242 exit 0\n`);
  } });
  await recorded(f);
  const it = read(f.arch)?.items?.[E.sid];
  expect(it?.ended === true, it && { state: it.state, ended: it.ended, crash: it.crash }, '最后一条是 end 的窗口留在批里、标 ended=true');
  write(f.load, 5);
  let s;
  await until(async () => { s = await state(f); return rest.every(sid => s.sessions.some(x => x.sid === sid && x.tmux)) && !['running', 'waiting'].includes(s.crash?.state); }, 40000, 300);
  await sleep(GAP + 500);
  expect(!runs(f).some(r => r.sid === E.sid) && rest.every(sid => runs(f).some(r => r.sid === sid)), { runs: runs(f).map(r => s8(r.sid)), crash: (await state(f)).crash }, '别的接完，有 end 记录的那个不自动接');
  const r = await post(f, '/api/crash', { id: f.batch, action: 'restore' }, true);
  const back = await until(async () => (await state(f)).sessions.some(x => x.sid === E.sid && x.tmux), 15000, 300);
  expect(r.ok === true && back && runs(f).filter(x => x.sid === E.sid).length === 1, { r, runs: runs(f).map(x => s8(x.sid)) }, '他本人点「全部接回」照接它，接一次');
}
async function switchConf(f) {
  await outage(f, { hold: false });
  await recorded(f);
  let s;
  const go = await until(() => runs(f).length >= 1, 14000, 200);
  expect(go, { crash: (await state(f)).crash, runs: runs(f).length }, '补记时开着就自动接第一个');
  delete f.config.autoResume; writeConfig(f);
  const off = await until(async () => { s = await state(f); return s.crash?.state === 'stopped'; }, 20000, 300);
  expect(off && s.crash.why === 'off' && runs(f).length === 1, { crash: s.crash, runs: runs(f).length }, '排到一半删掉 autoResume：停下 why=off，只开了 1 个');
}
async function saveFirst(f) {
  let before = null;
  await outage(f, { change: () => {
    if (!fs.existsSync(f.arch)) write(f.arch, { items: {} });
    before = fs.existsSync(f.live) ? fs.readFileSync(f.live) : null;
    const r = spawnSync('/usr/bin/chflags', ['uchg', f.arch], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('chflags uchg 没成：' + r.stderr);
    f.locked = true;
    const probe = f.arch + '.probe';   // 夹具自检：加了 uchg 以后覆盖（rename 到它头上）真的会失败
    fs.writeFileSync(probe, '{}');
    let blocked = false;
    try { fs.renameSync(probe, f.arch); } catch { blocked = true; }
    fs.rmSync(probe, { force: true });
    if (!blocked) throw new Error('archive.json 加了 uchg 还能被覆盖，造不出存盘失败');
  } });
  await sleep(1000);
  write(f.load, 5);
  await sleep(2500);
  if (!running(f.service)) throw new Mismatch('archive.json 存不上时服务退出了 ' + logTail(f));
  const s = await state(f), now = fs.existsSync(f.live) ? fs.readFileSync(f.live) : null;
  expect(s.reboot?.why === 'save', { reboot: s.reboot ?? null, crash: s.crash, live: f.snapNote }, 'archive.json 存不上：/api/state.reboot.why=save');
  expect(!!before && !!now && before.equals(now), { before: before ? sha(before).slice(0, 8) : null, now: now ? sha(now).slice(0, 8) : null }, '存不上时不覆盖旧的 live.json');
  expect(runs(f).length === 0, runs(f).map(r => s8(r.sid)), '存不上时不自动接');
  await stop(f.service);
  spawnSync('/usr/bin/chflags', ['nouchg', f.arch]);
  write(f.load, 40);
  await start(f);   // 同一个乙
  let order = null;
  const flipped = await until(() => {
    const t = read(f.live);
    if (!t || String(t.boot || '').toUpperCase() !== f.bootB) return false;
    order = crashes(f)[f.batch]?.reboot === true;   // live.json 第一次换成乙的那一刻，批次已经在 archive.json 里
    return true;
  }, 8000, 50);
  expect(flipped && order, { flipped: !!flipped, order, boot: read(f.live)?.boot ?? null }, '放开以后：先存 archive.json（批次在），再把 live.json 换成乙');
  await recorded(f);
  write(f.load, 5);
  await finish(f);
}
async function resumeOrder(f) {
  // 下标越小最后动静越新：0 普通（最新）、1 常设岗位、2 负责人、3 总管（最旧）
  await outage(f, { change: () => patchSnap(f, (s) => {
    expect(!!s.items[f.ids[2]], Object.keys(s.items).map(s8), '快照里有 ' + s8(f.ids[2]));
    s.items[f.ids[2]].role = 'lead';
  }) });
  await recorded(f);
  write(f.load, 5);
  const rows = await finish(f);
  const want = [3, 1, 2, 0].map(i => f.ids[i]);
  expect(rows.map(r => r.sid).join() === want.join(), rows.map(r => s8(r.sid)), '接回顺序 ' + want.map(s8).join(' → ') + '：总管 → 常设岗位和负责人同档按最后动静从新到旧 → 其余');
}

// T19–20 用假窗口的标准输入验投递，不能只看 queued 或 dry。
async function withMessage(f) {
  const file = path.join(f.home, 'inbox'), body = '接回后再交给总管';
  await outage(f, { change: () => {
    fs.writeFileSync(file, '');
    f.env.CCBOARD_RELAY_SANDBOX = '1';
    write(f.relay, { items: [{ id: 'rq', at: Date.now(), from: { sid: randomUUID(), tmux: 'ccb-abcdef', provider: 'claude' },
      to: { sid: f.chief, tmux: f.panes[0].name }, body, state: 'queued', fyi: false }] });
  } });
  await recorded(f);
  return { entry: () => read(f.relay)?.items?.find(e => e.id === 'rq'),
    received: () => fs.readFileSync(file, 'utf8').split(body).length - 1 };
}
const barOf = (f, s) => s.rebootBars?.find(b => b.id === f.batch);
const click = (f, action) => post(f, '/api/crash', { id: f.batch, action }, true);
async function delivered(f, msg) {
  const sent = await until(() => msg.entry()?.state === 'sent', 25000, 250);
  expect(sent && msg.received() === 1 && msg.entry().why !== 'gone' && !barOf(f, await state(f)),
    { entry: msg.entry(), received: msg.received() }, '假窗口收到一次转发，投递完成，小条消失');
}
async function dismissDone(f) {
  const msg = await withMessage(f);
  write(f.load, 5);
  await finish(f);
  const log = () => logOf(f, f.starts).split('\n').filter(l => l.includes(' ' + s8(f.chief) + ' '));
  const has = (type, suffix) => log().some(l => l.startsWith(type + ' ') && l.endsWith(suffix));
  const quiet = await until(() => has('kw', 'skip reboot') && has('auto', 'skip reboot'), 8000);
  const dismiss = await click(f, 'dismiss'), s = await state(f), bar = barOf(f, s);
  expect(quiet && dismiss.ok && !s.crash && bar?.held === 1 && bar.quiet === 1 && msg.entry()?.hold === f.batch && !msg.received(),
    { bar, crash: s.crash, quiet, entry: msg.entry() }, '知道了只收起横幅，静默和扣住的消息仍有放出入口');
  const r = await click(f, 'release');
  const resumed = await until(() => has('auto', 'resume reboot') && log().some(l => /^kw .* skip (?!reboot)/.test(l)), 20000);
  expect(r.ok && resumed && !batch(f).quiet, { r, log: log().slice(-6) }, '放出后保温和续跑都重新检查这个窗口');
  await delivered(f, msg);
}
async function releaseFirst(f) {
  const msg = await withMessage(f), r = await click(f, 'release');
  await sleep(65000);   // 越过 relay 的 60 秒离墙线。
  const s = await state(f);
  expect(r.ok && !runs(f).length && !msg.received() && msg.entry()?.state === 'held' && msg.entry().waitFor === f.batch && barOf(f, s)?.waiting === 1,
    { r, entry: msg.entry(), bar: barOf(f, s) }, '等上墙，不投、不记 gone');
  write(f.load, 5);
  const restore = await click(f, 'restore');
  expect(restore.ok, restore, '本人手点接回成功');
  await finish(f);
  await delivered(f, msg);
}
async function rejectOld(f) {
  await outage(f, { change: () => patchSnap(f, s => { s.at = Date.now() - 7 * 3600e3; }) });
  const s = await recorded(f);
  expect(s.crash.why === 'old', s.crash, '快照过旧');
  write(f.load, 5);
  const r = await post(f, '/api/crash', { id: f.batch, action: 'restore' });
  await sleep(6000);
  const c = (await state(f)).crash;
  expect(!runs(f).length && c?.why === 'old', { r, c, runs: runs(f).length }, '不带 Origin 不能绕过 old');
}
async function switchLater(f) {
  await outage(f, { hold: false });
  await recorded(f);
  await sleep(3000);
  let s = await state(f);
  expect(s.crash?.state === 'new' && runs(f).length === 0, { crash: s.crash, runs: runs(f).length }, '没写 autoResume：横幅 state=new，一个都不开');
  f.config.autoResume = true; writeConfig(f);
  const opened = await until(() => runs(f).length, 14000, 200);
  s = await state(f);
  expect(!opened && s.crash?.state === 'new' && batch(f).autoAtRecord === false, { opened, crash: s.crash }, '之后打开开关也不自动接这批');
  const r = await click(f, 'restore');
  expect(r.ok, r, '本人点全部接回仍能开');
  await finish(f);
}
async function oldPidAgain(f) {
  let other;
  await outage(f, { change: () => {
    const bootAt = Date.now();
    f.env.CCBOARD_BOOT_AT = String(bootAt);
    other = launch(f, '/bin/sleep', ['600']);
    if (!running(other)) throw new Error('替代进程没起来');
    write(path.join(f.sessions, other.pid + '.json'), { pid: other.pid, sessionId: f.chief, cwd: f.home,
      startedAt: bootAt - 5000, kind: 'interactive', entrypoint: 'cli', status: 'idle' });
    patchSnap(f, s => { s.items[f.chief].pid = other.pid; });
  } });
  await recorded(f);
  const before = read(f.arch).items[f.chief];
  await stop(f.service);
  // 登记和替代进程原样保留，只重启服务，让第一次启动的 bootIgnore 消失。
  await start(f);
  await sleep(3000);
  const s = await state(f), after = read(f.arch)?.items?.[f.chief];
  expect(running(other) && !s.sessions.some(x => x.sid === f.chief) && deepEq(before, after),
    { alive: running(other), state: after?.state, wall: s.sessions.map(x => s8(x.sid)) }, '活进程复用旧登记的 pid 也不删归档');
}
async function registeredExit(f) {
  write(path.join(f.home, 'early-exit'), true);
  await outage(f);
  await recorded(f);
  write(f.load, 5);
  const crash = await settle(f, 85000), c = batch(f), rows = runs(f), items = read(f.arch).items;
  const registered = rows.every(r => read(path.join(f.sessions, r.pid + '.json'))?.sessionId === r.sid);
  expect(registered && rows.length === 3 && new Set(rows.map(r => r.sid)).size === 3 && crash?.why === 'breaker' && c.auto.trips === 1 &&
    !c.failed.length && !c.tried.length && !c.done && c.next === 1 && f.ids.every(sid => items[sid]?.state === 'archived'),
    { registered, starts: rows.length, crash, remaining: Object.keys(items).length }, '先登记后退出也熔断，四条归档都还在');
}
async function copyFailure(f) {
  await boot1(f);
  await stop(f.service);
  const bad = Buffer.from('{"items":{"broken":');
  fs.writeFileSync(f.arch, bad);
  fs.chmodSync(f.arch, 0);   // 文件不可读，父目录仍可 rename 覆盖。启动后恢复权限，主动触发一次归档写入。
  try {
    try { fs.accessSync(f.arch, fs.constants.R_OK); throw new Error('原件仍可读，造不出另存失败'); }
    catch (e) { if (e.code !== 'EACCES') throw e; }
    await start(f);
  } finally { fs.chmodSync(f.arch, 0o600); }
  await onBoard(f, f.panes);
  const r = await post(f, '/api/archive', { sid: f.chief }, true), s = await state(f);
  const hash = sha(fs.readFileSync(f.arch));
  expect(!r.ok && hash === sha(bad) && s.reboot?.why === 'save' && !fs.readdirSync(f.data).some(x => x.startsWith('archive.json.bad-')),
    { r, hash, reboot: s.reboot }, '坏件没另存就拒绝写入，原件哈希不变，横幅报 save');
}

async function runCase([name, , test, o = {}]) {
  let f, error, tidyErr;
  const t0 = Date.now();
  try {
    const dir = fs.mkdtempSync('/private/tmp/ccb-ar-'), home = path.join(dir, 'home'), data = path.join(dir, 'data');
    const n = o.panes || 3, ids = Array.from({ length: n }, () => randomUUID());
    f = {
      name, o, dir, home, data, n, ids, chief: ids[n - 1], xs: randomUUID(), children: [], key: randomUUID(), starts: 0,
      winDir: path.join(dir, 'tmux'), sessions: path.join(home, '.claude/sessions'),
      project: path.join(home, '.claude/projects', home.replace(/[^A-Za-z0-9]/g, '-')),
      load: path.join(dir, 'loadavg'), press: path.join(dir, 'pressure'), bootFile: path.join(dir, 'boot-id'),
      live: path.join(data, 'live.json'), arch: path.join(data, 'archive.json'), relay: path.join(data, 'relay.json'),
      bootA: upUuid(), bootB: upUuid(), snapNote: '没起窗格',
    };
    f.batch = batchOf(f.bootB);
    await prepare(f);
    await test(f);
  } catch (e) { error = e; }
  finally {
    if (f) try { await cleanup(f); } catch (e) { tidyErr = e; }
  }
  const secs = Math.round((Date.now() - t0) / 1000);
  let line, fixture = false;
  if (error) {
    fixture = !(error instanceof Mismatch);
    line = 'FAIL ' + name + '：' + (fixture ? '夹具失败，' : '') + error.message;
  } else line = 'ok ' + name;
  if (tidyErr) { fixture = true; line = (error ? line + '；' : 'FAIL ' + name + '：') + '夹具失败，' + tidyErr.message; }
  console.log(line + '（' + secs + ' 秒）');
  return { pass: !error && !tidyErr, fixture };
}

const picked = only ? cases.filter(c => only.split(',').includes(c[0].split(' ')[0])) : cases;
if (!picked.length) { console.log('--only 没选中任何一项：' + only); process.exit(2); }
let next = 0;
const results = [];
async function worker(k) {
  await sleep(k * 1500);   // 错开起服务
  while (next < picked.length && !interrupted) {
    const i = next++;
    results[i] = await runCase(picked[i]);
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, picked.length) }, (_, k) => worker(k)));
const done = results.filter(Boolean), pass = done.filter(r => r.pass).length, fail = done.length - pass;
console.log('autoresume.test：执行 ' + done.length + ' 项：' + pass + ' 过，' + fail + ' 不过');
process.exitCode = done.some(r => r.fixture) || interrupted ? 2 : fail ? 1 : 0;
