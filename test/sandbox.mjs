/**
 * [INPUT]: 依赖 ../server.mjs（或调用方给的另一份）、/bin/sleep、tmux；node 自己当假 claude
 * [OUTPUT]: 导出 startSandbox()：起一份完全隔离的试验服务（假主目录、自己的端口、自己的 tmux 套接字、假 claude），回 { url, token, get, post, mk, append, setStatus, R, panes, capture, pairRemote, stop }；rq()（能写 Host 头的请求）；stats()
 * [POS]: test/push.test.mjs 和 bench/speed.mjs 共用的试验场。服务因主目录 / 端口不是默认的而自认是试验场：不碰 Ghostty、不发通知。收尾只停自己记下进程号的进程、只 kill 自己目录里的 tmux 套接字
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { spawn, spawnSync, execFile } from 'node:child_process'; import http from 'node:http';

const HERE = path.dirname(new URL(import.meta.url).pathname);
export const NODE = process.execPath;
export const TMUX_BIN = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((x) => fs.existsSync(x));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 假 claude：开起来就登记一个会话（sessions/<自己的 pid>.json）和一份对话记录；带了任务原文就马上回一句「REPLY-<第一行>」。
// 之后从终端读一行就记成「他说的话」，再回一句「REPLY-<那一行>」，所以 /api/send 的送达确认（看记录里有没有这句）走真路径。
const FAKE_CLAUDE = `import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
const argv = process.argv.slice(2); let prompt = '', name = '';
for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (a === '--model' || a === '--effort' || a === '--resume') { i++; continue; } if (a === '--name') { name = argv[++i] || ''; continue; } if (!a.startsWith('-')) prompt = a; }
const HOME = process.env.HOME, cwd = process.cwd(), sid = crypto.randomUUID();
const dir = path.join(HOME, '.claude/projects', cwd.replace(/[^A-Za-z0-9]/g, '-')); fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, sid + '.jsonl'), reg = path.join(HOME, '.claude/sessions', process.pid + '.json'); let mid = 0;
const status = (s) => fs.writeFileSync(reg, JSON.stringify({ pid: process.pid, sessionId: sid, cwd, startedAt: START, kind: 'interactive', entrypoint: 'cli', name: name || 'fake-' + process.pid, nameSource: 'derived', status: s, statusUpdatedAt: Date.now(), updatedAt: Date.now() }));
const rec = (o) => fs.appendFileSync(file, JSON.stringify({ ...o, timestamp: new Date().toISOString() }) + '\\n');
const human = (t) => rec({ type: 'user', message: { role: 'user', content: t }, origin: { kind: 'human' } });
const final = (t) => rec({ type: 'assistant', message: { id: 'm' + ++mid, model: 'claude-fake-1', content: [{ type: 'text', text: t }], stop_reason: 'end_turn' } });
const START = Date.now();
const turn = (t) => { status('busy'); human(t); final('REPLY-' + t.split('\\n')[0].trim() + ' 做完了。'); status('idle'); };
fs.writeFileSync(file, ''); status('idle');
if (prompt) turn(prompt);
process.stdout.write('> ');
let buf = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { buf += c; let i; while ((i = buf.search(/[\\r\\n]/)) >= 0) { const line = buf.slice(0, i).replace(/\\x1b\\[[0-9;?]*[A-Za-z~]/g, '').trim(); buf = buf.slice(i + 1); if (line) turn(line); process.stdout.write('> '); } });
process.stdin.on('end', () => process.exit(0));
setTimeout(() => process.exit(0), 20 * 60000);
`;

// config：写进假数据目录的 config.json（默认 {}）；nodeArgs：node 自己的参数（bench/scan-count.mjs 用 --import 挂上去数扫描）
export async function startSandbox({ server = path.join(HERE, '../server.mjs'), port = 8611, sessions = 0, label = 'sb', env: extraEnv = {}, config = {}, nodeArgs = [] } = {}) {
  if (!TMUX_BIN) throw new Error('没有 tmux');
  fs.mkdirSync(path.join(HERE, 'tmp'), { recursive: true });
  const ROOT = fs.mkdtempSync(path.join(HERE, 'tmp', label + '-'));
  const FH = path.join(ROOT, 'u', 'home'), SESS = path.join(FH, '.claude/sessions'), CWD = path.join(FH, 'work');
  const PROJ = path.join(FH, '.claude/projects', CWD.replace(/[^A-Za-z0-9]/g, '-'));
  const DATA = path.join(FH, 'Library/Application Support/cc-board'), BIN = path.join(ROOT, 'bin');
  for (const d of [SESS, PROJ, CWD, DATA, BIN]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify(config) + '\n');
  const TMUXDIR = fs.mkdtempSync('/tmp/ccb-tmux-'), TSOCK = path.join(TMUXDIR, 'ccboard.sock'), WD = path.join(TMUXDIR, 'tmux');
  fs.writeFileSync(path.join(BIN, 'fake-claude.mjs'), FAKE_CLAUDE);
  fs.writeFileSync(path.join(BIN, 'claude'), '#!/bin/sh\ncase "$1" in --help) echo "Usage: claude [options] [command] [prompt]"; echo "  -n, --name <name>  Set a display name for this session"; echo "  -r, --resume [value]  Resume a conversation"; exit 0;; --version) echo "9.9.9 (Claude Code)"; exit 0;; esac\nexec "' + NODE + '" "' + path.join(BIN, 'fake-claude.mjs') + '" "$@"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(BIN, 'security'), '#!/bin/sh\nexit 44\n', { mode: 0o755 });   // 钥匙串碰不到：什么都没有
  const kids = [];
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['TMUX', 'TMUX_PANE', 'CCBOARD_APNS_URL', 'CCBOARD_APNS_KEY_FILE', 'CCBOARD_ACCOUNT', 'CLAUDE_CODE_OAUTH_TOKEN'].includes(k) && !k.startsWith('CCBOARD_')));
  const env = { ...base, HOME: FH, TERM: 'xterm-256color', TMUX_TMPDIR: TMUXDIR, PATH: BIN + ':/usr/bin:/bin:/usr/sbin:/sbin', CCBOARD_PORT: String(port), CCBOARD_PREVIEW_PORT: String(port + 1000), CCBOARD_REMOTE_PORT: String(port + 1), CCBOARD_TMUX_SOCKET: TSOCK, CCBOARD_DATA: DATA, CCBOARD_SECURITY: path.join(BIN, 'security'), ...extraEnv };
  const TM = ['-S', TSOCK];
  // 夹具会话：/bin/sleep 当进程、写登记和记录（照 state.test.mjs 的 mk）
  let mid = 0, T = Date.now() - 600000; const ts = () => new Date((T += 1500)).toISOString();
  const R = {
    human: (text) => ({ type: 'user', message: { role: 'user', content: text }, origin: { kind: 'human' }, timestamp: ts() }),
    tool: () => ({ type: 'assistant', message: { id: 'm' + ++mid, model: 'claude-x', content: [{ type: 'tool_use', id: 'tu' + mid, name: 'Bash', input: { command: 'ls', description: '列目录' } }], stop_reason: 'tool_use' }, timestamp: ts() }),
    result: () => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu' + mid, content: 'ok' }] }, timestamp: ts() }),
    final: (text) => ({ type: 'assistant', message: { id: 'm' + ++mid, model: 'claude-x', content: [{ type: 'text', text }], stop_reason: 'end_turn' }, timestamp: ts() }),
    now: (rec) => ({ ...rec, timestamp: new Date().toISOString() }),
  };
  const S = {};
  const setStatus = (name, status) => { const s = S[name]; fs.writeFileSync(path.join(SESS, s.pid + '.json'), JSON.stringify({ pid: s.pid, sessionId: s.sid, cwd: CWD, startedAt: s.at, kind: 'interactive', entrypoint: 'cli', name: 'w-' + name, nameSource: 'derived', status, statusUpdatedAt: Date.now(), updatedAt: Date.now() })); };
  const mk = (name, status, recs) => {
    const child = spawn('/bin/sleep', ['3000'], { stdio: 'ignore' }); kids.push(child.pid);
    const sid = crypto.randomUUID(), file = path.join(PROJ, sid + '.jsonl');
    fs.writeFileSync(file, recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    S[name] = { sid, pid: child.pid, file, at: Date.now() - 3600000 + Object.keys(S).length * 1000 };
    setStatus(name, status); return S[name];
  };
  const append = (name, ...recs) => fs.appendFileSync(S[name].file, recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
  for (let i = 0; i < sessions; i++) {
    const recs = [R.human('夹具任务 ' + i + '：整理一下目录')];
    for (let k = 0; k < 8; k++) recs.push(R.tool(), R.result());
    recs.push(R.final('夹具 ' + i + ' 做完了，目录整理好了。'));
    mk('s' + String(i).padStart(2, '0'), 'idle', recs);
  }
  const logFile = path.join(ROOT, 'server.out'), out = fs.openSync(logFile, 'w');
  const srv = spawn(NODE, [...nodeArgs, server], { env, stdio: ['ignore', out, out] }); kids.push(srv.pid);
  let token = '';
  for (let i = 0; i < 100; i++) {
    await sleep(100);
    try { token = fs.readFileSync(path.join(DATA, '.token'), 'utf8').trim(); const h = await (await fetch('http://127.0.0.1:' + port + '/health')).json(); if (h.ok && h.pid === srv.pid) break; } catch {}
    if (i === 99) throw new Error('试验服务没起来：' + fs.readFileSync(logFile, 'utf8').slice(-2000));
  }
  const url = 'http://127.0.0.1:' + port;
  const get = async (p, opt = {}) => (await fetch(url + p, { headers: { 'x-ccboard': token }, ...opt })).json();
  const post = async (p, body) => (await fetch(url + p, { method: 'POST', headers: { 'x-ccboard': token, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  const sockOf = (name) => path.join(WD, name + '.sock');
  const capture = (name) => new Promise((res) => execFile(TMUX_BIN, ['-S', sockOf(name), 'capture-pane', '-p', '-t', name], { env }, (e, so) => res(e ? '' : String(so))));
  // 手机远程（config 里 remote 开着时）：本机出配对码、远程端口换设备凭证，回远程端口上带齐头的 get(p, opt)。host 要在 config 的 remote.hosts 里
  const pairRemote = async (host, login = 'tester@example.com') => {
    const p = await rq(port, 'POST', '/api/remote/pair', { 'x-ccboard': token, origin: url }, {});
    const code = String((p.body && p.body.url) || '').split('#')[1] || '';
    const c = await rq(port + 1, 'POST', '/api/remote/claim', { host, 'tailscale-user-login': login, origin: 'https://' + host }, { code, name: 'test-phone' });
    const cred = String((c.body && c.body.device) || '');
    const H = { host, 'tailscale-user-login': login, 'x-ccboard-device': cred };
    return { cred, get: (p2, o = {}) => rq(port + 1, 'GET', p2, H, undefined, o) };
  };
  let stopped = false;
  const stop = async () => {
    if (stopped) return; stopped = true;
    for (const pid of kids) if (pid > 1) try { process.kill(pid, 'SIGTERM'); } catch {}
    await sleep(300);
    let socks = []; try { socks = fs.readdirSync(WD).filter((f) => /^ccb-[\w-]+\.sock$/.test(f)).map((f) => path.join(WD, f)); } catch {}
    for (const s of [TSOCK, ...socks]) if (path.dirname(s) === TMUXDIR || path.dirname(s) === WD) spawnSync(TMUX_BIN, ['-S', s, 'kill-server'], { env, stdio: 'ignore' });
    for (const pid of kids) if (pid > 1) try { process.kill(pid, 'SIGKILL'); } catch {}
    if (!process.env.SB_KEEP) { fs.rmSync(ROOT, { recursive: true, force: true }); fs.rmSync(TMUXDIR, { recursive: true, force: true }); }
  };
  return { ROOT, FH, DATA, CWD, BIN, TSOCK, TM, env, url, port, page: url + '/?k=' + token, token, pid: srv.pid, logFile, log: () => fs.readFileSync(logFile, 'utf8'), get, post, mk, append, setStatus, S, R, sockOf, capture, pairRemote, stop };
}

// 能自己写 Host 头的请求（fetch 不许改 Host；手机远程的请求 Host 是 *.ts.net）。连不上 / 超时回 code 0，不抛。opt.signal 掐掉也回 code 0
export const rq = (port, method, p, headers = {}, body, opt = {}) => new Promise((resolve) => {
  const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...headers, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) }, ...(opt.signal ? { signal: opt.signal } : {}) }, (res) => {
    let t = ''; res.setEncoding('utf8'); res.on('data', (c) => (t += c));
    res.on('end', () => { let j = {}; try { j = JSON.parse(t) || {}; } catch {} resolve({ code: res.statusCode, headers: res.headers, text: t, body: j }); });
  });
  r.on('error', (e) => resolve({ code: 0, headers: {}, text: String(e), body: null })); r.setTimeout(opt.timeout || 40000, () => r.destroy(new Error('timeout')));
  if (data) r.write(data); r.end();
});

// 中位数和 p95（最近秩：排好序后第 ceil(0.95·n) 个）
export function stats(xs) {
  const s = xs.filter((x) => Number.isFinite(x)).slice().sort((a, b) => a - b), n = s.length;
  if (!n) return { n: 0, median: null, p95: null, min: null, max: null };
  const median = n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  return { n, median: Math.round(median * 10) / 10, p95: s[Math.ceil(0.95 * n) - 1], min: s[0], max: s[n - 1] };
}
