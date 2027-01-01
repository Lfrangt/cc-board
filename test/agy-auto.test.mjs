/**
 * [INPUT]: 依赖 ../server.mjs（或命令行给的另一份）和同目录的 agy.mjs；依赖 tmux（每份试验服务一个私有套接字）。不碰真 agy、真 ~/.gemini、线上 4747。
 * [OUTPUT]: 逐项打印 ok / FAIL；退出码 0 = 全过，1 = 有没过的，2 = 没跑起来。--mutants：把下面 MUT 表里每一处改坏，整份必须变红。
 * [POS]: test/ 的「Antigravity 自动开窗口开关」专测。
 *        config.json 的 antigravityAuto：true 时别的窗口和总控台的自动化也能开 / 发话 / 停掉 / 接回 Antigravity 窗口，不是他本人开的加 --dangerously-skip-permissions；默认关，关着只认他本人。
 *          [A] antigravity + antigravityAuto 开：没带 Origin 的 /api/new 开得出来、命令行带 --dangerously-skip-permissions；Claude 的旗子照样拒；他本人开的不带；
 *              没信任过的文件夹：自动开的替它点信任屏（假 agy 照真 1.5.20 弹那一屏），他本人开的不点；没带 Origin 的发话、归档、接回都放行，接回也带
 *          [B] 只开 antigravity：没带 Origin 的开窗口、发话、归档都拒，一个进程都不起；他本人开的不带 --dangerously-skip-permissions
 *              12/11 关窗口（agyCloseGate）：别的窗口照他的话关，带 why（2–300 字，按码点数，控制 / 零宽字符不算）的归档、取消「启动中」放行并记一行 close agent（重试不多记）；没写 why、太短、太长、只有零宽字符拒；why 不放行发话和删归档
 *          [C] antigravityAuto 写成 "yes"：整份 config 不用（和别的布尔键一样），Antigravity 关着
 *          [D] 只写 antigravityAuto、没开 antigravity：还是「Antigravity 没有打开」
 * [PROTOCOL]: 改了 server.mjs 的 agyHuman / agyCloseGate / agySkip / openAgy / newAgy / unarchiveAgy / autoTrustAgy 或 agy.mjs 的 agyArgs / agyTrustScreen，同步改这里和 MUT 表（认屏的松紧在 agy.test 里测）
 */
// 用法：node test/agy-auto.test.mjs [server.mjs 的路径] [--keep] [--mutants]     端口 T_PORT（默认 7811），一份占 T_PORT、+10、+20、+30，预览端口各 +500；--mutants 第 k 个用 T_PORT + 40 × k
import fs from 'node:fs'; import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const SERVER = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE, '../server.mjs'));
const KEEP = process.argv.includes('--keep'), MUTANTS = process.argv.includes('--mutants');
const PORT = Number(process.env.T_PORT || 7811);
const NODE = process.execPath; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMUX_BIN = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((x) => fs.existsSync(x));
if (!TMUX_BIN) { console.error('ABORT：找不到 tmux'); process.exit(2); }
fs.mkdirSync(path.join(HERE, 'tmp'), { recursive: true });
const SKIP = '--dangerously-skip-permissions';

// 改坏版：[文件, 原文, 改成]。原文在那个文件里必须正好 1 处
const MUT = {
  'auto-ignored': ['server.mjs', 'const agyHuman = (human) => human === true || CONFIG.antigravityAuto === true;', 'const agyHuman = (human) => human === true;'],
  'auto-default-on': ['server.mjs', 'const agyHuman = (human) => human === true || CONFIG.antigravityAuto === true;', 'const agyHuman = (human) => true;'],
  'auto-not-read': ['server.mjs', 'antigravityAuto: c.antigravityAuto === true, autoTidy:', 'antigravityAuto: false, autoTidy:'],
  'auto-type-unchecked': ['server.mjs', "'antigravity', 'antigravityAuto', 'autoTidy'", "'antigravity', 'autoTidy'"],
  'skip-for-human': ['server.mjs', 'const agySkip = (human) => human !== true && CONFIG.antigravityAuto === true;', 'const agySkip = (human) => CONFIG.antigravityAuto === true;'],
  'skip-always': ['server.mjs', 'const agySkip = (human) => human !== true && CONFIG.antigravityAuto === true;', 'const agySkip = (human) => true;'],
  'new-gate-old': ['server.mjs', 'bad = agyReject(body, agyHuman(human), agyModels && agyModels.ids);', 'bad = agyReject(body, human, agyModels && agyModels.ids);'],
  'newagy-gate-old': ['server.mjs', 'agyReject(opt, agyHuman(opt.human), agyModels', 'agyReject(opt, opt.human === true, agyModels'],
  'send-gate-old': ['server.mjs', "antigravity') { const bad = agyReject({}, agyHuman(human));", "antigravity') { const bad = agyReject({}, human);"],
  'archive-gate-old': ['server.mjs', "  if (agyHuman(human)) return { bad: '', why: '' };", "  if (human === true) return { bad: '', why: '' };"],
  'close-why-ignored': ['server.mjs', '  if (n < 2 || n > 300) return { bad:', '  if (true) return { bad:'],
  'close-no-why-needed': ['server.mjs', '  if (n < 2 || n > 300) return { bad:', '  if (false) return { bad:'],
  'close-why-short-ok': ['server.mjs', '  if (n < 2 || n > 300) return { bad:', '  if (n < 1 || n > 300) return { bad:'],
  'close-why-two-rejected': ['server.mjs', '  if (n < 2 || n > 300) return { bad:', '  if (n < 3 || n > 300) return { bad:'],
  'close-why-no-max': ['server.mjs', '  if (n < 2 || n > 300) return { bad:', '  if (n < 2) return { bad:'],
  'close-why-utf16': ['server.mjs', '  const n = [...why].length;', '  const n = why.length;'],
  'close-why-format-kept': ['server.mjs', "body.why.replace(/[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]/gu, ' ')", 'body.why'],
  'close-why-spaces-ok': ['server.mjs', "').replace(/\\s+/g, ' ').trim() : '';", "') : '';"],
  'delete-takes-why': ['server.mjs', "if (u.pathname === '/api/delete' && isAgySid(String(body.sid || ''))) { const bad = agyReject({}, agyHuman(!!req.headers.origin || !!rem));", "if (u.pathname === '/api/delete' && isAgySid(String(body.sid || ''))) { const bad = agyCloseGate(body, !!req.headers.origin || !!rem).bad;"],
  'archive-close-no-log': ['server.mjs', '      if (closeWhy && r.ok && r.keep !== undefined) agyCloseLog(', '      if (false) agyCloseLog('],
  'archive-log-repeat': ['server.mjs', 'if (closeWhy && r.ok && r.keep !== undefined) agyCloseLog(', 'if (closeWhy && r.ok) agyCloseLog('],
  'cancel-close-no-log': ['server.mjs', "      if (closeWhy && r.ok) agyCloseLog(name + ' cancel', closeWhy);\n", ''],
  'unarchive-gate-old': ['server.mjs', "  const bad = agyReject({}, agyHuman(human)); if (bad) return { ok: false, error: bad };\n  if (!agyBin)", "  const bad = agyReject({}, human); if (bad) return { ok: false, error: bad };\n  if (!agyBin)"],
  'unarchive-no-skip': ['server.mjs', 'const r = await openAgy(name, dir, { cid: sid, skip });', 'const r = await openAgy(name, dir, { cid: sid });'],
  'args-no-skip': ['agy.mjs', "  if (skip) a.push('--dangerously-skip-permissions');\n", ''],
  'trust-never': ['server.mjs', "  if (skip) trustAgyNoted(name);   // 自动开的才替它点信任屏", '  //'],
  'trust-human-too': ['server.mjs', "  if (skip) trustAgyNoted(name);   // 自动开的才替它点信任屏", '  trustAgyNoted(name);   //'],
};

if (MUTANTS) {
  const REPO = path.dirname(SERVER), names = Object.keys(MUT);
  let caught = 0;
  for (let k = 0; k < names.length; k++) {
    const [file, from, to] = MUT[names[k]];
    const src = fs.readFileSync(path.join(REPO, file), 'utf8'), n = src.split(from).length - 1;
    if (n !== 1) { console.log(`  BROKEN ${names[k]}：原文在 ${file} 里有 ${n} 处`); continue; }
    const dir = fs.mkdtempSync(path.join(HERE, 'tmp', 'aam-'));
    // server.mjs 一定拷成真文件：入口是链接的话 node 按真身解析 import，会读到没改坏的 agy.mjs
    for (const e of fs.readdirSync(REPO)) if (!e.startsWith('.') && e !== 'test' && e !== 'node_modules' && e !== file && e !== 'server.mjs') fs.symlinkSync(path.join(REPO, e), path.join(dir, e));
    if (file !== 'server.mjs') fs.copyFileSync(path.join(REPO, 'server.mjs'), path.join(dir, 'server.mjs'));
    fs.writeFileSync(path.join(dir, file), src.replace(from, to));
    const run = (p) => spawnSync(NODE, [path.join(HERE, 'agy-auto.test.mjs'), path.join(dir, 'server.mjs')], { env: { ...process.env, T_PORT: String(p) }, encoding: 'utf8', timeout: 300000 });
    let r = run(PORT + 40 * (k + 1));
    if (r.status === 2) { console.log(`  retry ${names[k]}：没跑起来，换一段端口再跑一次`); r = run(PORT + 40 * (k + 1) + 5); }   // 一份占 +0/+10/+20/+30，+5 和哪一份都不撞
    const fails = (r.stdout || '').split('\n').filter((l) => l.startsWith('  FAIL '));
    if (r.status === 1 && fails.length) { caught++; console.log(`  caught ${names[k]}：红 ${fails.length} 条，第一条「${fails[0].slice(7, 80)}」`); }
    else console.log(`  MISSED ${names[k]}：退出码 ${r.status}${r.status === 2 ? '（没跑起来）\n' + String(r.stderr || '').slice(-400) : ''}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`\n改坏版 ${names.length} 个，抓到 ${caught} 个`);
  process.exit(caught === names.length ? 0 : 1);
}

const ROOT = fs.mkdtempSync(path.join(HERE, 'tmp', 'aat-'));
const TMUXDIR = fs.mkdtempSync('/tmp/ccb-aat-tmux-');
const BIN = path.join(ROOT, 'bin'); fs.mkdirSync(BIN);
let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };
const rd = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(200); } return v; };
const kids = [], servers = [];

// 假 agy：每次启动（agy models 除外）把参数追加进 $T_ARGV.agy（参数之间 \0，一次启动以 \036\0 结尾）。
// 照真 agy 1.5.18：读 --settings 里的 statusLine 命令，状态一变就 sh -c 跑它、JSON 从 stdin 交过去；记录写在假主目录 ~/.gemini/antigravity-cli/brain/<会话号>/。
// -i <任务> 或终端里收到的一行 = 他说的一句：working，1.5 秒后回「收到：…」→ idle。收到的每一句追加进 $T_ARGV.said
fs.writeFileSync(path.join(BIN, 'agy.mjs'), `import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { spawnSync } from 'node:child_process';
const a = process.argv.slice(2), val = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : null; }, A = process.env.T_ARGV;
if (a[0] === 'models') { process.stdout.write('gemini-4-neon-high\\tGemini 4 Neon (High)\\nclaude-opus-5-5-high\\tClaude Opus 5.5 (High)\\n'); process.exit(0); }
const cmd = JSON.parse(fs.readFileSync(val('--settings'), 'utf8')).statusLine.command, cwd = process.cwd();
let cid = val('--conversation') || '', state = 'initializing';
const tp = () => path.join(process.env.HOME, '.gemini/antigravity-cli/brain', cid, '.system_generated/logs/transcript.jsonl');
const tap = () => spawnSync('/bin/sh', ['-c', cmd], { input: JSON.stringify({ agent_state: state, conversation_id: cid, transcript_path: cid ? tp() : '', cwd, workspace: cwd, tool_confirmation_pending: false, pending_input_count: 0, version: '1.5.18' }), timeout: 5000 });
const lines = cid && fs.existsSync(tp()) ? fs.readFileSync(tp(), 'utf8').split('\\n').filter(Boolean) : [];
const w = (o) => { lines.push(JSON.stringify({ step_index: lines.length, created_at: new Date().toISOString(), status: 'DONE', ...o })); fs.mkdirSync(path.dirname(tp()), { recursive: true }); fs.writeFileSync(tp() + '.tmp', lines.join('\\n') + '\\n'); fs.renameSync(tp() + '.tmp', tp()); };
const said = (t) => { fs.appendFileSync(A + '.said', t + '\\n'); if (!cid) cid = crypto.randomUUID(); state = 'working'; w({ source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>\\n' + t + '\\n</USER_REQUEST>' }); tap();
  setTimeout(() => { w({ source: 'MODEL', type: 'PLANNER_RESPONSE', content: '收到：' + t }); w({ source: 'SYSTEM', type: 'CHECKPOINT', content: '' }); state = 'idle'; tap(); }, 1500); };
// 照真 agy 1.5.20：文件夹叫 untrusted-* 又没有 .agy-trusted 时先弹信任屏，任务在屏后面照跑；屏上回车 = 信任（记进 $T_ARGV.trust），别的字丢掉（记进 $T_ARGV.lost）
let trust = path.basename(cwd).startsWith('untrusted') && !fs.existsSync(path.join(cwd, '.agy-trusted'));
process.stdout.write(trust ? 'Accessing workspace:\\n' + cwd + '\\nDo you trust the contents of this project?\\nAntigravity CLI requires permission to read, edit, and execute files here.\\n> Yes, I trust this folder\\n  No, exit\\n  ↑/↓ Navigate · enter Confirm\\n' : '? for shortcuts\\n');
tap();
if (cid) { state = 'idle'; tap(); } else if (val('-i')) said(val('-i')); else { state = 'idle'; tap(); }
let buf = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.search(/[\\r\\n]/)) >= 0) { const t = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
  if (trust) { if (t) fs.appendFileSync(A + '.lost', t + '\\n'); else { trust = false; fs.writeFileSync(path.join(cwd, '.agy-trusted'), ''); fs.appendFileSync(A + '.trust', cwd + '\\n'); process.stdout.write('\\x1b[2J\\x1b[H? for shortcuts\\n'); } continue; }
  if (t) said(t); } });
setTimeout(() => process.exit(0), 300000);
`);
fs.writeFileSync(path.join(BIN, 'agy'), '#!/bin/sh\nif [ "$1" != models ]; then for a in "$@"; do printf \'%s\\0\' "$a" >> "$T_ARGV.agy"; done; printf \'\\036\\0\' >> "$T_ARGV.agy"; fi\nexec "' + NODE + '" "' + path.join(BIN, 'agy.mjs') + '" "$@"\n', { mode: 0o755 });

async function startServer(tag, cfg) {
  const idx = servers.length, port = PORT + 10 * idx, dir = path.join(ROOT, tag);
  const FH = path.join(dir, 'home'), DATA = path.join(FH, 'Library/Application Support/cc-board'), CWD = path.join(FH, 'Projects', 'demo'), ARGV = path.join(dir, 'argv');
  const U1 = path.join(FH, 'Projects', 'untrusted-auto'), U2 = path.join(FH, 'Projects', 'untrusted-human');
  for (const d of [DATA, path.join(FH, '.claude/sessions'), CWD, U1, U2, path.join(TMUXDIR, tag)]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'config.json'), typeof cfg === 'string' ? cfg : JSON.stringify(cfg));
  fs.writeFileSync(path.join(dir, 'vmpressure'), '1\n');
  const sock = path.join(TMUXDIR, tag, 'ccboard.sock'), logFile = path.join(dir, 'server.log');
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CCBOARD_|ANTHROPIC_|GEMINI_|TMUX|FACTORY|T_)/.test(k))),
    HOME: FH, CCBOARD_PORT: String(port), CCBOARD_PREVIEW_PORT: String(port + 500), CCBOARD_DATA: DATA, CCBOARD_TMUX_SOCKET: sock, TMUX_TMPDIR: TMUXDIR,
    PATH: BIN + ':/usr/bin:/bin:/usr/sbin:/sbin', CCBOARD_CLAUDE_TMP: path.join(dir, 'claude-tmp'), CCBOARD_SECURITY: '/usr/bin/false', T_ARGV: ARGV,
    CCBOARD_VMPRESSURE_FILE: path.join(dir, 'vmpressure') };   // 自动开的窗口先看内存压力（12/9 agycap）：试验服务读这个文件（1 档），不读这台机器真的 sysctl（白天常是 2 档，[A] 会整段拒）
  const fd = fs.openSync(logFile, 'a');
  const proc = spawn(NODE, [SERVER], { env, stdio: ['ignore', fd, fd] }); kids.push(proc.pid);
  const S = { tag, port, FH, DATA, CWD, U1, U2, ARGV, tok: '', log: () => rd(logFile) || '' };
  servers.push(S);
  const up = await until(async () => { try { S.tok = (rd(path.join(DATA, '.token')) || '').trim(); const h = await (await fetch('http://127.0.0.1:' + port + '/health')).json(); return !!(h.ok && S.tok); } catch { return false; } }, 20000);
  if (!up) { const who = spawnSync('/usr/sbin/lsof', ['-nP', '-iTCP:' + port, '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout || ''; console.error('ABORT：' + tag + ' 起不来\n' + S.log().slice(-1500) + '\n端口 ' + port + ' 上在听的：\n' + (who || '（没有）')); await cleanup(); process.exit(2); }
  S.post = async (p, body, human = false) => { const r = await fetch('http://127.0.0.1:' + port + p, { method: 'POST', headers: { 'x-ccboard': S.tok, 'content-type': 'application/json', ...(human ? { origin: 'http://127.0.0.1:' + port } : {}) }, body: JSON.stringify(body) }); return r.json(); };
  S.get = async (p) => (await fetch('http://127.0.0.1:' + port + p, { headers: { 'x-ccboard': S.tok } })).json();
  S.runs = () => (rd(ARGV + '.agy') || '').split('\x1e\0').filter(Boolean).map((g) => g.split('\0').slice(0, -1));
  S.said = () => rd(ARGV + '.said') || '';
  S.trusted = () => rd(ARGV + '.trust') || ''; S.lost = () => rd(ARGV + '.lost') || '';
  S.trustLines = (name) => S.log().split('\n').filter((l) => l.startsWith('trust ') && l.includes(' ' + name + ' agy '));
  S.card = (name) => until(async () => ((await S.get('/api/state?peek=1')).sessions || []).find((x) => x.provider === 'antigravity' && x.tmux === name && x.sid && x.status === 'idle'), 15000);
  S.setF = (name) => path.join(DATA, 'agy', name + '.settings.json');
  S.paneUp = (name) => spawnSync(TMUX_BIN, ['-S', path.join(TMUXDIR, tag, 'tmux', name + '.sock'), 'has-session', '-t', name], { stdio: 'ignore' }).status === 0;
  S.closeLines = (what) => S.log().split('\n').filter((l) => l.startsWith('agy ') && l.includes(' ' + what + ' close agent why='));
  return S;
}
async function cleanup() {
  for (const S of servers) {
    const socks = [path.join(TMUXDIR, S.tag, 'ccboard.sock')]; try { for (const f of fs.readdirSync(path.join(TMUXDIR, S.tag, 'tmux'))) socks.push(path.join(TMUXDIR, S.tag, 'tmux', f)); } catch {}
    for (const s of socks) if (s.startsWith(TMUXDIR + '/') && fs.existsSync(s)) spawnSync(TMUX_BIN, ['-S', s, 'kill-server'], { stdio: 'ignore' });
  }
  for (const pid of kids) { if (pid > 1) try { process.kill(pid, 'SIGTERM'); } catch {} }
  await sleep(300);
  if (!KEEP) { fs.rmSync(ROOT, { recursive: true, force: true }); fs.rmSync(TMUXDIR, { recursive: true, force: true }); }
}
for (const [sig, code] of [['SIGTERM', 143], ['SIGINT', 130]]) process.on(sig, async () => { await cleanup(); process.exit(code); });
const fakeFound = (S) => until(async () => S.log().split('\n').some((l) => l.startsWith('agy ') && l.includes(' bin ' + path.join(BIN, 'agy') + ' ') && / models 2$/.test(l)), 15000);

try {
  console.log('[A] antigravity + antigravityAuto 开：别的窗口和自动化也能开、发话、停掉、接回；不是他本人开的加 ' + SKIP);
  const A = await startServer('a', { antigravity: true, antigravityAuto: true });
  ok(/antigravity=true，antigravityAuto=true，/.test(A.log()), '启动日志写着 antigravityAuto=true', (A.log().match(/^config .*$/m) || [''])[0].slice(0, 200));
  const fa = await fakeFound(A);
  ok(fa, '服务找到的 agy 是 BIN 里的假命令，模型表 2 个', A.log().split('\n').filter((l) => l.startsWith('agy ')).join(' | '));
  if (!fa) throw new Error('找到的不是假 agy：不开窗口（不能碰真的 agy）');
  const n1 = await A.post('/api/new', { prompt: '自动派的活', cwd: A.U1, provider: 'antigravity', model: 'gemini-4-neon-high' });
  ok(n1.ok === true && /^ccb-/.test(n1.name || ''), '没带 Origin（别的窗口 / 自动化）的 /api/new：开得出来', JSON.stringify(n1));
  const r1 = await until(() => A.runs()[0]);
  ok(JSON.stringify(r1) === JSON.stringify(['--model', 'gemini-4-neon-high', '--settings', A.setF(n1.name), SKIP, '-i', '自动派的活']), '命令行：--model、--settings、' + SKIP + '、-i <任务>（跳过确认只加一次，在任务前面）', JSON.stringify(r1));
  ok(A.log().split('\n').some((l) => l.startsWith('agy ') && l.includes(' ' + n1.name + ' new model=gemini-4-neon-high auto')), '日志一行「new model=… auto」', A.log().split('\n').filter((l) => l.includes(' new model=')).join(' | '));
  const nT = await A.post('/api/new', { prompt: '不该开', cwd: A.CWD, provider: 'antigravity', tier: 'light' });
  ok(nT.ok === false && /档位/.test(nT.error || '') && A.runs().length === 1 && / - reject param$/m.test(A.log()) && !/ - reject not-human$/m.test(A.log()), '开关开着，Claude 的旗子（tier）照样拒、不起进程，日志记 reject param', JSON.stringify({ nT, runs: A.runs().length }));
  const tr1 = await until(() => A.trustLines(n1.name).length && A.trusted().includes(A.U1));
  await sleep(1500);
  ok(tr1 && A.trustLines(n1.name).length === 1 && / agy yes$/.test(A.trustLines(n1.name)[0]) && A.trusted() === A.U1 + '\n', '自动开在没信任过的文件夹：信任屏替它按了一次回车，日志恰好一行「trust … agy yes」', JSON.stringify({ lines: A.trustLines(n1.name), trusted: A.trusted() }));
  const n2 = await A.post('/api/new', { prompt: '他本人开的', cwd: A.U2, provider: 'antigravity' }, true);
  const r2 = await until(() => A.runs()[1]);
  ok(n2.ok === true && JSON.stringify(r2) === JSON.stringify(['--settings', A.setF(n2.name), '-i', '他本人开的']), '他本人从界面开的：不加 ' + SKIP + '（他在跟前点「允许」）', JSON.stringify({ n2, r2 }));
  await A.card(n2.name); await sleep(2500);
  ok(A.trustLines(n2.name).length === 0 && !A.trusted().includes(A.U2) && !fs.existsSync(path.join(A.U2, '.agy-trusted')), '他本人开在没信任过的文件夹：信任屏不替他点，留给他自己', JSON.stringify({ lines: A.trustLines(n2.name), trusted: A.trusted() }));
  const c1 = await A.card(n1.name);
  ok(!!c1, '自动开的窗口上墙：tap 报了会话号、回到闲', JSON.stringify(c1 && { sid: c1.sid, st: c1.status }));
  if (c1) {
    const s1 = await A.post('/api/send', { sid: c1.sid, text: '别的窗口补一句' });
    const got = await until(() => A.said().includes('别的窗口补一句'));
    ok(s1.ok === true && got && !A.lost(), '没带 Origin 的 /api/send：放行，字打进了 agy（没被信任屏吞掉）', JSON.stringify({ s1, said: A.said(), lost: A.lost() }));
    await A.card(n1.name);
    // 他说满 3 句才算「做了事」（tidyVerdict：没改文件、他只说过一两句的归档时直接删掉，接不回）
    const s1b = await A.post('/api/send', { sid: c1.sid, text: '再补第三句' });
    await until(() => A.said().includes('再补第三句'));
    await sleep(300); await A.card(n1.name);
    const a1 = await A.post('/api/archive', { sid: c1.sid });
    ok(s1b.ok === true && a1.keep === true, '他说满 3 句：归档时留着（能接回）', JSON.stringify({ s1b, a1 }));
    const arch = await until(async () => ((await A.get('/api/archive')).items || []).find((x) => x.sid === c1.sid && x.state === 'archived'), 20000);
    ok(a1.ok !== false && !!arch && !/只能由他本人/.test(a1.error || ''), '没带 Origin 的 /api/archive：放行，归档了', JSON.stringify({ a1, arch: !!arch }));
    const u1 = await A.post('/api/unarchive', { sid: c1.sid });
    const r3 = await until(() => A.runs().find((g) => g[0] === '--conversation'));
    ok(u1.ok === true && JSON.stringify(r3) === JSON.stringify(['--conversation', c1.sid, '--settings', A.setF(u1.name || '?'), SKIP]), '没带 Origin 的 /api/unarchive：放行，接回的命令行也带 ' + SKIP, JSON.stringify({ u1, r3 }));
  }

  console.log('\n[B] 只开 antigravity（antigravityAuto 没写 = 关）：和 11/27 一样只认他本人');
  const B = await startServer('b', { antigravity: true });
  ok(/antigravity=true，antigravityAuto=false，/.test(B.log()), '启动日志写着 antigravityAuto=false');
  await fakeFound(B);
  const m1 = await B.post('/api/new', { prompt: '不该开', cwd: B.CWD, provider: 'antigravity' });
  await sleep(500);
  ok(m1.ok === false && /只能由他本人/.test(m1.error || '') && B.runs().length === 0 && / - reject not-human$/m.test(B.log()), '没带 Origin 的 /api/new：拒、一个 agy 都没起，日志记 reject not-human', JSON.stringify({ m1, runs: B.runs() }));
  const m2 = await B.post('/api/new', { prompt: '他本人开的', cwd: B.CWD, provider: 'antigravity' }, true);
  const q2 = await until(() => B.runs()[0]);
  ok(m2.ok === true && JSON.stringify(q2) === JSON.stringify(['--settings', B.setF(m2.name), '-i', '他本人开的']), '他本人开的：照开，不加 ' + SKIP, JSON.stringify({ m2, q2 }));
  const c2 = await B.card(m2.name);
  ok(!!c2, '他本人开的窗口上墙');
  if (c2) {
    const s2 = await B.post('/api/send', { sid: c2.sid, text: '替他说一句' });
    await sleep(800);
    ok(s2.ok === false && /只能由他本人/.test(s2.error || '') && !B.said().includes('替他说一句'), '没带 Origin 的 /api/send：拒，一个字都没打进去', JSON.stringify({ s2, said: B.said() }));
    const a2 = await B.post('/api/archive', { sid: c2.sid });
    ok(a2.ok === false && /只能由他本人/.test(a2.error || ''), '没带 Origin 的 /api/archive：拒', JSON.stringify(a2));
    // 12/11 关窗口：别的窗口照他的话关，要写 why；why 只管关，不放行发话、删归档
    const a2s = await B.post('/api/archive', { sid: c2.sid, why: 'x' });
    const a2b = await B.post('/api/archive', { sid: c2.sid, why: '   \n  ' });
    const a2z = await B.post('/api/archive', { sid: c2.sid, why: '\u200b\u200b\u200b\u2028' });
    const a2l = await B.post('/api/archive', { sid: c2.sid, why: '关'.repeat(301) });
    ok(a2s.ok === false && a2b.ok === false && a2z.ok === false && a2l.ok === false && /why/.test(a2s.error || '') && /只能由他本人/.test(a2b.error || '') && B.paneUp(m2.name) && B.closeLines(c2.sid.slice(0, 8) + ' archive').length === 0,
      '没带 Origin、why 只有 1 个字 / 只有空白 / 只有零宽字符 / 301 个字：照样拒，窗口还开着，不记 close 日志', JSON.stringify({ a2s, a2b, a2z, a2l, up: B.paneUp(m2.name) }));
    const s2w = await B.post('/api/send', { sid: c2.sid, text: '带着 why 替他说', why: '作者 说的' });
    await sleep(800);
    ok(s2w.ok === false && /只能由他本人/.test(s2w.error || '') && !B.said().includes('带着 why 替他说'), 'why 只管关：没带 Origin 的 /api/send 带了 why 照样拒，一个字都没打进去', JSON.stringify({ s2w, said: B.said() }));
    // 他说满 3 句再关，归档留着（tidyVerdict），后面好核「删归档」
    // 12/19 agyauto [B] 三趟红两趟：原来等 B.card()（闲），可发完话那一下卡片多半还是发话前那张（服务端 1.2 秒才扫一次 agy），归档就按还没算进这句的 nHuman 判了删。
    // 改成等卡片上的交付变成它对这一句的回话「收到：…」：回话在这句后面，读到回话 = 这句已经算进 nHuman；等不到单独记一条 FAIL（Codex 12/19 审：不能靠后面的断言碰运气）
    for (const t of ['他本人第二句', '他本人第三句']) { await B.post('/api/send', { sid: c2.sid, text: t }, true); await until(() => B.said().includes(t)); const back = await until(async () => ((await B.get('/api/state?peek=1')).sessions || []).find((x) => x.provider === 'antigravity' && x.tmux === m2.name && x.status === 'idle' && String(x.result || '').includes('收到：' + t)), 15000); ok(!!back, '服务端读到了「' + t + '」：卡片上的交付是它对这一句的回话（最多等 15 秒）', JSON.stringify({ t, said: B.said().includes(t) })); }
    const WHY = [...('作者 12/11：让你也可以帮我关 🙂' + '关'.repeat(300))].slice(0, 300).join('');   // 正好 300 个字，带一个 emoji（UTF-16 是 301 个单位）
    const a2w = await B.post('/api/archive', { sid: c2.sid, why: WHY });
    const a2r = await B.post('/api/archive', { sid: c2.sid, why: WHY });   // 宽限期里（还在 archiving）再发一次：回 ok、不带 keep，不该多记一行
    const arch2 = await until(async () => ((await B.get('/api/archive')).items || []).find((x) => x.sid === c2.sid && x.state === 'archived'), 20000);
    const gone2 = await until(async () => !B.paneUp(m2.name), 10000);
    ok(a2w.ok === true && a2w.keep === true && !!arch2 && gone2, '没带 Origin、带 why 的 /api/archive：放行，窗口关了、进了归档（能接回）', JSON.stringify({ a2w, arch: !!arch2, gone2 }));
    const cl2 = B.closeLines(c2.sid.slice(0, 8) + ' archive');
    ok([...WHY].length === 300 && WHY.length === 301 && a2r.ok === true && a2r.keep === undefined && cl2.length === 1 && B.closeLines(c2.sid.slice(0, 8) + ' archive').length === 1 && cl2[0].endsWith(' close agent why=' + JSON.stringify(WHY)),
      '正好 300 个字（带 emoji）放行；日志恰好一行「agy … <会话号前 8 位> archive close agent why="…"」，宽限期里再发一次回 ok 也不多记', JSON.stringify({ cl2: cl2.map((l) => l.slice(0, 80)), a2r }));
    const d2 = await B.post('/api/delete', { sid: c2.sid, why: WHY });
    ok(d2.ok === false && /只能由他本人/.test(d2.error || '') && ((await B.get('/api/archive')).items || []).some((x) => x.sid === c2.sid), 'why 不管删：没带 Origin 的 /api/delete 带了 why 照样拒，归档还在', JSON.stringify(d2));
  }
  // 「启动中」的 Antigravity（空会话没报会话号，留在 pending）：取消也是关窗口
  const p3 = await B.post('/api/new', { prompt: '', cwd: B.CWD, provider: 'antigravity' }, true);
  const pe3 = await until(async () => ((await B.get('/api/state?peek=1')).pending || []).find((x) => x.name === p3.name), 10000);
  const cn0 = await B.post('/api/cancel', { name: p3.name });
  const cn1 = await B.post('/api/cancel', { name: p3.name, why: ' ' });
  const still3a = ((await B.get('/api/state?peek=1')).pending || []).some((x) => x.name === p3.name);
  ok(p3.ok === true && !!pe3 && pe3.provider === 'antigravity' && cn0.ok === false && /只能由他本人/.test(cn0.error || '') && cn1.ok === false && still3a && B.paneUp(p3.name),
    '「启动中」的 Antigravity：没带 Origin、没写 why（或只有空格）的 /api/cancel 拒，卡片和窗口都还在', JSON.stringify({ p3, pe: pe3 && pe3.provider, cn0, cn1, still3a }));
  const WHY3 = '帮关';   // 正好 2 个字
  const cn2 = await B.post('/api/cancel', { name: p3.name, why: WHY3 });
  const gone3 = await until(async () => !B.paneUp(p3.name), 5000);
  const still3b = ((await B.get('/api/state?peek=1')).pending || []).some((x) => x.name === p3.name);
  const cl3 = B.closeLines(p3.name + ' cancel');
  ok(cn2.ok === true && gone3 && !still3b && !fs.existsSync(B.setF(p3.name)) && cl3.length === 1 && cl3[0].endsWith(' close agent why=' + JSON.stringify(WHY3)),
    '带 why 的 /api/cancel：放行，窗口关了、当场从「启动中」拿掉、设置文件清了，日志恰好一行 close agent', JSON.stringify({ cn2, gone3, still3b, cl3 }));

  console.log('\n[C] antigravityAuto 写成 "yes"：和别的布尔键一样，整份 config 不用');
  const C = await startServer('c', { antigravity: true, antigravityAuto: 'yes' });
  ok(/antigravityAuto 要是 true 或 false/.test(C.log()), '启动日志：antigravityAuto 要是 true 或 false，用默认值', (C.log().match(/^config .*$/m) || [''])[0].slice(0, 200));
  const k1 = await C.post('/api/new', { prompt: '不该开', cwd: C.CWD, provider: 'antigravity' }, true);
  ok(k1.ok === false && /Antigravity 没有打开/.test(k1.error || '') && C.runs().length === 0, '默认值里 Antigravity 关着：他本人开也回「没有打开」', JSON.stringify(k1));

  console.log('\n[D] 只写 antigravityAuto、没开 antigravity');
  const D = await startServer('d', { antigravityAuto: true });
  const d1 = await D.post('/api/new', { prompt: '不该开', cwd: D.CWD, provider: 'antigravity' });
  ok(d1.ok === false && /Antigravity 没有打开/.test(d1.error || '') && D.runs().length === 0, '没带 Origin 的 /api/new：回「Antigravity 没有打开」，不起进程', JSON.stringify(d1));
} catch (e) {
  fail++; console.log('  FAIL 测试自己抛错：' + (e && e.stack || e));
} finally {
  await cleanup();
}
console.log(`\n${pass} 过 ${fail} 没过`);
process.exit(fail ? 1 : 0);
