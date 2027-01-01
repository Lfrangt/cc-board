/**
 * [INPUT]: 依赖 ../server.mjs（或命令行给的另一份：红阶段给「没有 accountAuto 那一版」的 server.mjs）；依赖 tmux、/bin/zsh、/bin/sh
 * [OUTPUT]: 逐项打印 ok / FAIL；退出码 0 = 全过。每份试验服务的日志在 test/tmp/acctauto-*（带 --keep 才留）
 * [POS]: test/ 的「Auto 挑号」接线专测（12/20）。开新任务时不用自己选账号，按各号剩的额度挑。
 *        纯规则（parseAcctAuto / pickAcctAuto）在 accounts.test.mjs；这里起试验服务（假主目录、自己的端口和 tmux 套接字、假钥匙串、假 claude、假判官），
 *        断言读假命令写下的文件（会话里真拿到的 token 和 CCBOARD_ACCOUNT），不读服务自己的说法。
 *          [A] accountAuto 开着（order main > alt > extra2，备用2 的线 80 而且是硬线，judge: true）：一组读数（主号 100、副号 96、备用2 11）开到备用2；
 *              主号宽裕回主号；接口不带 account 照旧开默认号（api 没开）；明说的照明说的；全都到线开剩得最多、又没过硬线的；重置以后回主号；
 *              判官（Auto 选档的小模型）跟着挑的号走；note 只写一次；日志一行写明跳过了谁；Auto 挑到了就不再走 accountFallback（它的 note 一行都不写）。
 *          [B] api: true：别的窗口经接口开、不带 account 的也挑；order 里没 token 的号跳过；accountFallback 的 to 和 Auto 挑的不一样时照 Auto；
 *              全都到线、能兜底的只剩过了硬线的号：照旧开默认号，日志和 note 写明。
 *          [C] accountAuto 写错：只关这一项，退回 accountFallback 的老规矩（主号到顶、副号也到 toMax 就照开主号）。
 *          [E] 服务刚起、号表还没读完：等它读完再挑；回来的时刻变了 note 再写一行。
 *          [G] 备用2（硬线号）读不到周额度：跳过，note 写明（4c 12/20）；周读数过期了（limits 里已删）算读到过；又读不到、又恢复都再写一行（Droid 审）。
 *          [F] 判官：能兜底的只剩过了硬线的号时，判官另找没过硬线的默认号 / judgeAccount，都过了就这一次不问。
 *          [D] 闲会话重画状态栏拿旧读数盖新的：主号两份读数，早写的 99、晚写的 66，必须开到备用2；
 *              周真的重置了（旧窗口还在写重置前的 66），新一周读数 3：判主号可用。
 *              limits.mjs 每个窗口取当前那一期里最高的读数（12/20）以后默认跑；--stale 留着不报错，已经不起作用。
 * [PROTOCOL]: 改了 newSession 的挑号、smallModelLaunch 的取号、providers() 的 accountAuto 要同步改这里；加断言前先在「没有 accountAuto 那一版」上跑出红
 */
// 用法：node test/acct-auto.test.mjs [server.mjs 的路径] [--keep]      端口用 T_PORT 改（默认 4971，用到 4971 / 4981 / 4991 和各自 +1000 的预览端口）
//       node test/acct-auto.test.mjs --mutants[=名字,…]     server.mjs 接线的改坏版：每个把一句改坏，点名的那条断言必须变红（一个接一个跑，第 k 个用 T_PORT + 100×k）
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname);

// ── 改坏版：拷一份源码到 test/tmp/aamut-*，只改 server.mjs 的一句，拿改坏的跑本测试；点名的断言没变红 = 这条断言守不住那句 ──
const MUTANTS = {
  'api-not-gated':     ["(opt.fromUi === true || CONFIG.accountAuto.api)", "true", '接口不带 account（不带 Origin）、api 没开'],
  'ui-not-checked':    ["(opt.fromUi === true || CONFIG.accountAuto.api)", "CONFIG.accountAuto.api", '一组读数'],
  'explicit-overridden': ["const acctAuto = !opt.account && provider", "const acctAuto = provider", '界面里明说选了副号'],
  'judge-not-auto':    ["    const p = autoPick(); if (p.id) return p.id;", "    const p = autoPick(); if (false) return p.id;", '判官（judge: true）跟着挑的号走'],
  'judge-flag-ignored': ["const judgeAuto = () => !!(CONFIG.accountAuto && CONFIG.accountAuto.judge);", "const judgeAuto = () => false;", '判官（judge: true）跟着挑的号走'],
  'note-every-time':   ["if (!file || READONLY || fellNoted.has(k)) return true;", "if (!file || READONLY) return true;", '再开一个、读数没变'],
  'fallback-first-only': ["const f = p.skipped.find((x) => x.why !== 'token' && x.why !== 'noread' && x.id !== p.id);", "const f = p.skipped[0];", 'fallback 从第一个有读数的算起'],
  'no-fallback-shape': ["if (f) out.fallback = { from: f.id, key: f.why, used: f.used };", "", '应答带 fallback'],
  'not-ready-ids':     ["acctList.filter((a) => a.ready).map((a) => a.id)", "acctList.map((a) => a.id)", 'api: true：接口不带 account 的也挑'],
  'fallback-not-skipped': ["  if (!picked && !autoHard && want && !opt.account && opt.fromUi === true", "  if (!autoHard && want && !opt.account && opt.fromUi === true", 'Auto 挑到了就不再走 accountFallback'],
  'fallback-not-skipped-api': ["  if (!picked && !autoHard && want && !opt.account && opt.fromUi === true", "  if (!autoHard && want && !opt.account && (opt.fromUi === true || CONFIG.accountAuto.api)", 'accountFallback 的 to 和 Auto 挑的不一样'],
  'hard-not-noted':    ["if (tr && tr.fresh && autoHard) noteOnce('autohard|'", "if (tr && tr.fresh && autoHard) void ('autohard|'", '照旧开默认号（接口这条路不走 accountFallback）'],
  'autohard-falls-back': ["  if (!picked && !autoHard && want", "  if (!picked && want", '不让 accountFallback（to: extra2'],
  'note-key-resets-at':  ["const ek = (x) => x.id + ':' + x.why + ':' + (x.backAt || '')", "const ek = (x) => x.id + ':' + x.why + ':' + (x.resetsAt || '')", '去重键带回来的时刻'],
  'judge-hard-default':  ["return left.find((x) => acctList.some((a) => a.id === x && a.ready)) || left[0] || JUDGE_HELD;", "return CONFIG.defaultAccount || CONFIG.judgeAccount;", '判官开在 main（不跟着默认号'],
  'judge-hard-unready':  ["return left.find((x) => acctList.some((a) => a.id === x && a.ready)) || left[0] || JUDGE_HELD;", "return left[0] || JUDGE_HELD;", '默认号没 token、judgeAccount 有'],
  'judge-hard-held':     ["  if (id === JUDGE_HELD) return { error: '判官先停：Auto 的号都过了硬线' };\n", "", '判官这一次不问'],
  'judge-hard-held-default': ["return left.find((x) => acctList.some((a) => a.id === x && a.ready)) || left[0] || JUDGE_HELD;", "return [CONFIG.defaultAccount, CONFIG.judgeAccount].find((x) => x && !out.has(x)) || CONFIG.defaultAccount || JUDGE_HELD;", '都过了硬线：新任务照开默认号，判官这一次不问'],
  'held-silent':        ["autoHard ? autoReply(autoHard, true) : {}) };", "{}) };", '应答带 held 和最早恢复的时刻'],
  'back-missing':       ["...(back ? { back } : {}) } };", "} };", '应答带 allOver 和最早恢复的时刻 back'],
  'back-latest':        ["map((x) => x.backAt).sort((a, b) => a - b)[0] : 0;", "map((x) => x.backAt).sort((a, b) => b - a)[0] : 0;", '应答带 allOver 和最早恢复的时刻 back'],
  'recover-not-noted':  ["for (const [id, at] of autoSt.back) if (noteOnce(", "for (const [id, at] of []) if (noteOnce(", 'note 多一行「main 回到线下」'],
  'seen-not-passed':    ["Date.now(), LIMITS_SEEN);", "Date.now());", '备用2 周读数过了截止时间'],
  'seen-live-only':     ["claudeLimits(LIMITS_DIR, 0).filter(", "claudeLimits(LIMITS_DIR, Date.now()).filter(", '备用2 周读数过了截止时间'],
  'note-ep-ignored':    ["+ ':' + (autoEp.get(x.id) || 0);", ";", 'extra2 再读不到'],
  'back-ep-ignored':    ["+ (at || '') + '|' + (autoEp.get(id) || 0), `Auto", "+ (at || ''), `Auto", 'extra2 又回到线下'],
  'noread-said-over':   ["const nrd = (p) => (p.skipped.some((x) => x.why === 'noread') ? '或读不到' : '');", "const nrd = () => '';", '全都到线或读不到'],
  'noread-text':        ["x.why === 'noread' ? `${x.id} 读不到周额度（硬线号，读不到不派）` :", "", 'extra2 读不到周额度'],
  'noread-fallback':    ["x.why !== 'token' && x.why !== 'noread' && x.id !== p.id", "x.why !== 'token' && x.id !== p.id", 'extra2 读不到周额度'],
  'judge-false-ignored': ["const judgeAuto = () => !!(CONFIG.accountAuto && CONFIG.accountAuto.judge);", "const judgeAuto = () => !!CONFIG.accountAuto;", 'judge 没写：判官照 judgeAccount'],
  'cold-no-wait':      ["  if (acctAuto && !acctLoaded) { try { await refreshAccounts(); }", "  if (false) { try { await refreshAccounts(); }", '号表还没读完就来的新任务'],
  'blank-skips-auto':  ["const acctAuto = !opt.account && provider === 'claude'", "const acctAuto = !!String(prompt || '').trim() && !opt.account && provider === 'claude'", '主号满了时 ⌘T 开空会话'],
  'no-providers-flag': ["...(CONFIG.accountAuto ? { accountAuto: CONFIG.accountAuto.order } : {})", "", 'providers.claude 报 accountAuto'],
};
if (process.argv.some((a) => a.startsWith('--mutants'))) {
  const arg = process.argv.find((a) => a.startsWith('--mutants')), only = arg.includes('=') ? arg.split('=')[1].split(',') : null;
  const SRC = path.resolve(HERE, '..'), BASE = Number(process.env.T_PORT || 4971);
  const names = Object.keys(MUTANTS).filter((n) => !only || only.includes(n));
  const orig = fs.readFileSync(path.join(SRC, 'server.mjs'), 'utf8');
  let caught = 0, k = 0;
  for (const name of names) {
    const [from, to, must] = MUTANTS[name]; k++;
    const n = orig.split(from).length - 1;
    if (n !== 1) { console.log(`  mutant ${name}: 原文出现 ${n} 次（要正好 1 次）`); continue; }
    fs.mkdirSync(path.join(HERE, 'tmp'), { recursive: true });
    const dir = fs.mkdtempSync(path.join(HERE, 'tmp', 'aamut-'));
    for (const f of fs.readdirSync(SRC)) if (/\.(mjs|html|json)$/.test(f) && fs.statSync(path.join(SRC, f)).isFile()) fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, 'server.mjs'), orig.replace(from, to));
    const r = spawnSync(process.execPath, [new URL(import.meta.url).pathname, path.join(dir, 'server.mjs')], { env: { ...process.env, T_PORT: String(BASE + 100 * k) }, encoding: 'utf8', timeout: 240000 });
    const out = (r.stdout || '') + (r.stderr || ''), red = out.split('\n').filter((l) => l.startsWith('  FAIL ') && l.includes(must));
    const hit = r.status === 1 && red.length > 0;
    if (hit) caught++;
    console.log(`  mutant ${name}: ${hit ? '红了（被抓到）' : 'MISSED'}  退出 ${r.status}，点名那条：${red.length ? 'FAIL' : '没红'}${/ABORT/.test(out) ? '，' + (out.match(/ABORT[^\n]*/) || [''])[0] : ''}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`\n${caught}/${names.length} 个改坏版被抓到`);
  process.exit(caught === names.length ? 0 : 1);
}
const SERVER = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE, '../server.mjs'));
const KEEP = process.argv.includes('--keep');
const PORT = Number(process.env.T_PORT || 4971);
const NODE = process.execPath; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMUX_BIN = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((x) => fs.existsSync(x));
if (!TMUX_BIN) { console.error('ABORT：找不到 tmux，开窗口测不了'); process.exit(2); }
fs.mkdirSync(path.join(HERE, 'tmp'), { recursive: true });
const ROOT = fs.mkdtempSync(path.join(HERE, 'tmp', 'acctauto-'));
const TMUXDIR = fs.mkdtempSync('/tmp/ccb-acctauto-tmux-');               // 这次测试自己的 tmux 套接字，一律 -S 绝对路径
const BIN = path.join(ROOT, 'bin'); fs.mkdirSync(BIN, { recursive: true });

// ── 假命令 ──
// 假 claude：把会话里看到的 token 和 CCBOARD_ACCOUNT 写进 $T_OUT.env，写 .done，再睡着（像一个在等输入的窗口）
fs.writeFileSync(path.join(BIN, 'claude'), [
  '#!/bin/sh',
  'case "$1" in --help) echo "  -n, --name <name>  Set a display name for this session"; exit 0;; esac',
  'printf \'%s|%s\' "${CLAUDE_CODE_OAUTH_TOKEN-unset}" "${CCBOARD_ACCOUNT-unset}" > "$T_OUT.env"',
  ': > "$T_OUT.done"',
  '/bin/sleep 25', ''].join('\n'), { mode: 0o755 });
// 假钥匙串：main / alt / extra2 有 token，none 没有
fs.writeFileSync(path.join(BIN, 'security'), '#!/bin/sh\n[ -n "$SEC_SLOW" ] && /bin/sleep "$SEC_SLOW"\nsvc=; w=0\nwhile [ $# -gt 0 ]; do case "$1" in -s) svc="$2"; shift;; -w) w=1;; esac; shift; done\ncase "$svc" in ccboard-account-main) t=tok-main;; ccboard-account-alt) t=tok-alt;; ccboard-account-extra2) t=tok-extra2;; *) exit 44;; esac\n[ $w = 1 ] && echo $t\nexit 0\n', { mode: 0o755 });
// 假判官（Auto 选档第一步的小模型，CCBOARD_TIER_JUDGE）：记下自己是在哪个号上被叫起来的（一次一行），答「2」= standard
fs.writeFileSync(path.join(BIN, 'tierjudge'), '#!/bin/sh\ncat > /dev/null\nprintf \'%s|%s\\n\' "${CLAUDE_CODE_OAUTH_TOKEN-unset}" "${CCBOARD_ACCOUNT-unset}" >> "$T_OUT.judge"\necho \'{"type":"result","is_error":false,"result":"2"}\'\n', { mode: 0o755 });

// ── 小工具 ──
let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };
const rd = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const FETCH_BAD_PORTS = new Set([5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);   // Fetch 规范 bad ports 里落在本测试端口段（4971 起）的几个
const fetchablePort = (p) => { while (FETCH_BAD_PORTS.has(p) || FETCH_BAD_PORTS.has(p + 1000)) p += 1; return p; };
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(150); } return v; };
const J = JSON.stringify;
const kids = [], servers = [];
const H = 3600000, D = 24 * H;

async function startServer(tag, cfg, { before, env: more } = {}) {
  // 12/20 e0：Node 的 fetch 照 Fetch 规范拒连「坏端口」（报 bad port），第 10 台试验服务正好落在 4971 + 90 = 5061（SIP），健康检查永远不通、报「起不来」。跳过规范里这几个端口
  const idx = servers.length, port = fetchablePort(PORT + 10 * idx), dir = path.join(ROOT, tag);
  const FH = path.join(dir, 'home'), DATA = path.join(FH, 'Library/Application Support/cc-board'), CWD = path.join(FH, 'work');
  for (const d of [DATA, path.join(DATA, 'limits'), path.join(FH, '.claude/sessions'), CWD, path.join(TMUXDIR, tag)]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'config.json'), J(cfg(DATA)));
  if (before) before(DATA);
  const sock = path.join(TMUXDIR, tag, 'ccboard.sock'), out = path.join(dir, 'out'), logFile = path.join(dir, 'server.log');
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CCBOARD_|ANTHROPIC_|GEMINI_|TMUX)/.test(k))),
    HOME: FH, CCBOARD_PORT: String(port), CCBOARD_PREVIEW_PORT: String(port + 1000), CCBOARD_DATA: DATA, CCBOARD_TMUX_SOCKET: sock, TMUX_TMPDIR: TMUXDIR,
    PATH: BIN + ':/usr/bin:/bin:/usr/sbin:/sbin', T_OUT: out, CCBOARD_SECURITY: path.join(BIN, 'security'), CCBOARD_CLAUDE_TMP: path.join(dir, 'claude-tmp'),
    CCBOARD_SETTLE_MS: '800', CCBOARD_RESPAWN_MS: '300', CCBOARD_LIMITS_MS: '400',
    CCBOARD_TIER_JUDGE: path.join(BIN, 'tierjudge'), CCBOARD_TIER_TIMEOUT_MS: '6000', CCBOARD_TIER_COOL_MS: '500', ...(more || {}) };
  const fd = fs.openSync(logFile, 'a');
  const proc = spawn(NODE, [SERVER], { env, stdio: ['ignore', fd, fd] }); kids.push(proc.pid);
  const S = { tag, port, FH, DATA, CWD, sock, out, tok: '', log: () => rd(logFile) || '' };
  servers.push(S);
  const up = await until(async () => { try { S.tok = (rd(path.join(DATA, '.token')) || '').trim(); const h = await (await fetch('http://127.0.0.1:' + port + '/health')).json(); return !!(h.ok && S.tok); } catch { return false; } }, 20000);
  if (!up) { console.error('ABORT：' + tag + ' 起不来\n' + S.log().slice(-1500)); await cleanup(); process.exit(2); }
  S.get = async (p) => (await fetch('http://127.0.0.1:' + port + p, { headers: { 'x-ccboard': S.tok } })).json();
  // ui = true：带 Origin（界面 / 手机远程开的 = 他本人）；false：不带（别的窗口经接口开的）
  S.newTask = async (body, ui) => {
    for (const x of ['env', 'done']) { try { fs.unlinkSync(out + '.' + x); } catch {} }
    const r = await fetch('http://127.0.0.1:' + port + '/api/new', { method: 'POST', headers: { 'x-ccboard': S.tok, 'content-type': 'application/json', ...(ui ? { origin: 'http://127.0.0.1:' + port } : {}) }, body: J({ prompt: '挑号测试', cwd: S.CWD, provider: 'claude', ...body }) });
    const b = await r.json();
    const started = b.ok ? await until(() => fs.existsSync(out + '.done'), 12000) : false;
    return { body: b, started, env: rd(out + '.env') };
  };
  // 状态栏取数脚本存的那种文件：一个会话一个；week / five 是百分比，weekReset 是周窗口几点重置
  S.tap = (account, week, five, weekReset, sess, at, fiveReset) => tapFile(DATA, account, week, five, weekReset, sess, at, fiveReset);
  // 等服务把读数读进 limits（limitsLoop 400 ms 一轮）：pred 拿到这个号的条目
  S.seen = async (account, pred) => !!(await until(async () => { const c = (((await S.get('/api/state?peek=1')).limits || {}).claude || []).find((x) => x.account === account); return pred(c) ? true : null; }, 8000));
  S.week = (c) => ((c && c.windows) || []).find((w) => w.key === 'week');
  S.accountLines = () => S.log().split('\n').filter((l) => l.startsWith('account '));
  S.judged = () => (rd(out + '.judge') || '').split('\n').filter(Boolean);
  return S;
}
// 状态栏取数脚本存的那种文件：一个会话一个；week / five 是百分比（null = 这份没有这个窗口），weekReset 是周窗口几点重置
function tapFile(DATA, account, week, five, weekReset = Date.now() + 2 * D, sess = '0001', at = Date.now(), fiveReset = Date.now() + 3 * H) {
  const rl = {};
  if (five != null) rl.five_hour = { used_percentage: five, resets_at: Math.floor(fiveReset / 1000) };
  if (week != null) rl.seven_day = { used_percentage: week, resets_at: Math.floor(weekReset / 1000) };
  fs.writeFileSync(path.join(DATA, 'limits', 'claude-tap' + account + '-' + sess + '.json'), J({ v: 1, at, session: 'tap' + account + '-' + sess, account, rate_limits: rl }));
}
// note 里的「几月几日 时:分」，按本机时区；和服务的 hmOf 换一种写法（Intl 拼出来），免得两边一起错
function hmOfTest(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.month}/${p.day} ${p.hour}:${p.minute}`;
}
async function cleanup() {
  for (const S of servers) {          // 只收自己起的 tmux：套接字都在这次的 TMUXDIR 里（全局规矩 30）
    const socks = [S.sock]; try { for (const f of fs.readdirSync(path.join(TMUXDIR, S.tag, 'tmux'))) socks.push(path.join(TMUXDIR, S.tag, 'tmux', f)); } catch {}
    for (const s of socks) if (s.startsWith(TMUXDIR + '/') && fs.existsSync(s)) spawnSync(TMUX_BIN, ['-S', s, 'kill-server'], { stdio: 'ignore' });
  }
  for (const pid of kids) { try { process.kill(pid, 'SIGTERM'); } catch {} }
  await sleep(300);
  if (!KEEP) { fs.rmSync(ROOT, { recursive: true, force: true }); fs.rmSync(TMUXDIR, { recursive: true, force: true }); }
}
for (const [sig, code] of [['SIGTERM', 143], ['SIGINT', 130]]) process.on(sig, async () => { await cleanup(); process.exit(code); });

console.log('server:', SERVER, ' load:', os.loadavg().map((x) => x.toFixed(1)).join(' '));
const ACC = [{ id: 'main', name: '主号' }, { id: 'alt', name: '副号' }, { id: 'extra2', name: '备用2' }, { id: 'none', name: '没 token 的号' }];
try {
  // ── [A] 线上那套 config 加 accountAuto ──
  console.log('\n[A] accountAuto 开着：main > alt > extra2（备用2 的线 80），judge: true；accountFallback 照线上留着（alt@95、toMax 92）');
  const A = await startServer('a', (DATA) => ({ accounts: ACC, defaultAccount: 'main', judgeAccount: 'main', accountFallback: { to: 'alt', at: 95, toMax: 92, note: path.join(DATA, 'fb-note.md') }, autoTier: true,
    accountAuto: { order: ['main', 'alt', 'extra2'], line: { extra2: 80 }, hard: ['extra2'], judge: true, note: path.join(DATA, 'auto-note.md') } }));
  const NOTE = path.join(A.DATA, 'auto-note.md'), noteLines = () => (rd(NOTE) || '').split('\n').filter(Boolean);
  ok(/accountAuto=main@95%>alt@95%>extra2@80%硬（含判官），/.test(A.log()), '启动日志写明挑号的先后和各号的线、判官也跟着挑', (A.log().match(/accountAuto=[^，]*，/) || [''])[0]);
  const pv = (await A.get('/api/state?peek=1')).providers.claude;
  ok(J(pv.accountAuto) === J(['main', 'alt', 'extra2']), '/api/state 的 providers.claude 报 accountAuto（界面把「默认」写成「Auto（按额度挑）」）', J(pv.accountAuto));

  A.tap('main', 77, 20); A.tap('alt', 50, 10); A.tap('extra2', 11, 5, Date.now() + 6 * D);
  ok(await A.seen('main', (c) => A.week(c) && A.week(c).used === 77) && await A.seen('extra2', (c) => A.week(c) && A.week(c).used === 11), '夹具：三个号的读数进了 limits');
  let r = await A.newTask({ account: '' }, true);
  ok(r.body.ok && r.started && r.body.account === 'main' && r.env === 'tok-main|main' && !r.body.fallback, '界面新建、主号 77%：开主号，会话里是主号的 token，不带 fallback', J(r));
  ok(await until(() => A.judged().length === 1, 10000) && J(A.judged()) === J(['tok-main|main']), '判官（Auto 选档的小模型）这时在主号上被叫起来（主号宽裕）', J(A.judged()));

  A.tap('main', 100, 30, Date.now() + 2 * D + H); A.tap('alt', 96, 40);
  await A.seen('main', (c) => A.week(c) && A.week(c).used === 100); await A.seen('alt', (c) => A.week(c) && A.week(c).used === 96);
  r = await A.newTask({ account: '', prompt: '挑号测试：主号满了以后' }, true);   // 换一句话：判官按原文记答案，同一句不会再问
  const nameF = r.body.name;
  ok(r.body.ok && r.started && r.body.account === 'extra2' && r.env === 'tok-extra2|extra2', '一组读数（主号 100、副号 96、备用2 11），界面新建：开到备用2，会话里是备用2 的 token（老规矩在这里会照开主号）', J(r));
  ok(r.body.fallback && r.body.fallback.from === 'main' && r.body.fallback.key === 'week' && r.body.fallback.used === 100, '应答带 fallback（主号、周、100%）：界面现成的提示条「主号周额度用了 100%，这个任务开在了备用2」直接用', J(r.body.fallback));
  ok(r.body.auto && J(r.body.auto.skipped) === J([{ id: 'main', why: 'week', used: 100, line: 95 }, { id: 'alt', why: 'week', used: 96, line: 95 }]) && !r.body.auto.allOver, '应答的 auto 写明跳过了谁、为什么（读数和线）', J(r.body.auto));
  ok(A.accountLines().some((l) => new RegExp('^account \\S+ ' + nameF + ' extra2 auto skip main week 100% alt week 96%$').test(l)), '日志 account 一行：extra2 auto，跳过 main 周 100%、alt 周 96%', J(A.accountLines().slice(-3)));
  let nl = noteLines();
  ok(nl.length === 1 && nl[0].includes('Auto 挑号') && nl[0].includes('main 周 100%（线 95%）') && nl[0].includes('alt 周 96%（线 95%）') && nl[0].includes('开在 extra2') && nl[0].includes(nameF) && /起有号重置，之后的新任务自己回到前面的号/.test(nl[0]), 'note 追加一行给总管：跳过了谁、开在哪、什么时候自己回去', J(nl));
  r = await A.newTask({ account: '' }, true);
  ok(r.body.ok && r.body.account === 'extra2' && noteLines().length === 1, '再开一个、读数没变：照样开备用2，note 不重复写', J([r.body.account, noteLines().length]));
  r = await A.newTask({ account: '', prompt: '' }, true);
  ok(r.body.ok && r.started && r.body.account === 'extra2' && r.env === 'tok-extra2|extra2', '主号满了时 ⌘T 开空会话（不带任务）：也开到备用2', J(r));
  ok(await until(() => A.judged().length === 2, 10000) && A.judged()[1] === 'tok-extra2|extra2', '判官（judge: true）跟着挑的号走：主号满了以后在备用2 上被叫起来，不在已经满了的 judgeAccount（main）上', J(A.judged()));

  r = await A.newTask({});
  ok(r.body.ok && r.body.account === 'main' && !r.body.auto && !r.body.fallback, '接口不带 account（不带 Origin）、api 没开：保持现状开默认号（主号），不挑', J(r.body));
  r = await A.newTask({ account: 'alt' }, true);
  ok(r.body.ok && r.body.account === 'alt' && r.env === 'tok-alt|alt' && !r.body.auto, '界面里明说选了副号：照明说的开副号，不挑', J(r));
  r = await A.newTask({ account: 'none' }, true);
  ok(!r.body.ok && /token/.test(r.body.error || ''), '明说的号没 token：照旧报错不开，不悄悄挑别的', J(r.body));

  A.tap('extra2', 85, 5, Date.now() + 6 * D); await A.seen('extra2', (c) => A.week(c) && A.week(c).used === 85);
  const lcA = ((await A.get('/api/state?peek=1')).limits || {}).claude || [], wkOf = (lc, id) => (A.week(lc.find((x) => x.account === id)) || {}).resetsAt;
  const backA = Math.min(wkOf(lcA, 'main'), wkOf(lcA, 'alt'), wkOf(lcA, 'extra2'));
  r = await A.newTask({ account: '' }, true);
  ok(r.body.ok && r.body.account === 'alt' && r.env === 'tok-alt|alt' && r.body.auto && r.body.auto.allOver === true && r.body.auto.skipped[2].hard === true && r.body.auto.back === backA && backA < wkOf(lcA, 'extra2') && !r.body.auto.held, '全都到线（主号 100、副号 96、备用2 85 过了硬线 80）：不往备用2 落，开剩得最多的副号，应答带 allOver 和最早恢复的时刻 back（界面提示「所有号都到线了…最早几点有号恢复」）、备用2 标 hard', J(r.body));
  nl = noteLines();
  ok(nl.length === 2 && /extra2 周 85%（线 80%，硬线）/.test(nl[1]) && /全都到线，新任务从 \S+ 起开在剩得最多的 alt/.test(nl[1]), 'note 多一行「全都到线」，写明备用2 是硬线', J(nl));

  A.tap('main', 100, 30, Date.now() - 60000); await A.seen('main', (c) => !A.week(c));
  r = await A.newTask({ account: '' }, true);
  ok(r.body.ok && r.body.account === 'main' && r.env === 'tok-main|main' && J(r.body.auto && r.body.auto.skipped) === '[]', '主号周窗口过了截止时间（重置了）：自己回到主号，不用人改 config', J(r.body));
  nl = noteLines();
  ok(nl.length === 3 && /Auto 挑号：main 的额度回到线下了/.test(nl[2]), 'note 多一行「main 回到线下」（状态变了才写）；这次没看到的副号、备用2 不算恢复', J(nl));
  r = await A.newTask({ account: '', prompt: '' }, true);
  ok(r.body.ok && r.body.account === 'main', '空会话（⌘T，不带任务）也挑：开主号', J(r.body));
  ok(!fs.existsSync(path.join(A.DATA, 'fb-note.md')) && !A.log().includes('该退回的'), 'Auto 挑到了就不再走 accountFallback：它的 note 一行都没写、日志没有「该退回的…照旧开」', (rd(path.join(A.DATA, 'fb-note.md')) || '') + J(A.log().split('\n').filter((l) => l.includes('该退回的'))));

  // ── [B] api: true，order 里有没 token 的号 ──
  console.log('\n[B] api: true；order 里第一个号钥匙串里没 token');
  // accountFallback 的 to 是 extra2、和 Auto 会挑的 alt 不一样：Auto 挑到了以后要是又走一遍老规矩，主号 99 ≥ 95 就会被换成 extra2
  const B = await startServer('b', (DATA) => ({ accounts: ACC, defaultAccount: 'main', judgeAccount: 'main', autoTier: true, accountFallback: { to: 'extra2', at: 95 }, accountAuto: { order: ['none', 'main', 'alt'], line: { alt: 80 }, hard: ['main', 'alt'], api: true, note: path.join(DATA, 'auto-note.md') } }));
  ok(/accountAuto=none@95%>main@95%硬>alt@80%硬（含接口），/.test(B.log()), '启动日志写明「含接口」和硬线', (B.log().match(/accountAuto=[^，]*，/) || [''])[0]);
  B.tap('main', 99, 10); await B.seen('main', (c) => B.week(c) && B.week(c).used === 99);
  B.tap('alt', 20, 5); await B.seen('alt', (c) => B.week(c) && B.week(c).used === 20);   // 副号是硬线号，要有读数（读不到会被跳过，4c 12/20）
  r = await B.newTask({});
  ok(r.body.ok && r.body.account === 'alt' && r.env === 'tok-alt|alt' && J(r.body.auto && r.body.auto.skipped.map((x) => x.id + ':' + x.why)) === J(['none:token', 'main:week']), 'api: true：接口不带 account 的也挑；没 token 的 none 跳过、主号 99% 跳过，开副号', J(r.body));
  ok(r.body.fallback && r.body.fallback.from === 'main', '跳过的第一个没读数（没 token）：fallback 从第一个有读数的算起', J(r.body.fallback));
  r = await B.newTask({}, true);
  ok(r.body.ok && r.body.account === 'alt' && r.env === 'tok-alt|alt', '界面新建、accountFallback 的 to 和 Auto 挑的不一样（to 是 extra2）：照 Auto 开副号', J(r.body));
  ok(await until(() => B.judged().length === 1, 10000) && J(B.judged()) === J(['tok-main|main']), 'judge 没写：判官照 judgeAccount 开在主号，不跟 Auto 挑的副号', J(B.judged()));
  r = await B.newTask({ account: 'main' });
  ok(r.body.ok && r.body.account === 'main' && !r.body.auto, '接口明说了 main：照明说的开（满了也照开，是调用方定的）', J(r.body));
  B.tap('alt', 85, 10); await B.seen('alt', (c) => B.week(c) && B.week(c).used === 85);
  r = await B.newTask({});
  const bl = (rd(path.join(B.DATA, 'auto-note.md')) || '').split('\n').filter(Boolean);
  ok(r.body.ok && r.body.account === 'main' && r.body.auto && r.body.auto.held === true && r.body.auto.allOver === true && r.body.auto.back > Date.now() && !r.body.fallback && B.log().includes('能兜底的只剩过了硬线的号，照旧开 main') && bl.length === 2 && bl[1].includes('main 周 99%（线 95%，硬线）') && bl[1].includes('alt 周 85%（线 80%，硬线）') && bl[1].includes(`能兜底的只剩过了硬线的号，新任务从 ${r.body.name} 起照旧开 main`), '全都到线（none 没 token、主号 99 过了硬线 95、副号 85 过了硬线 80）：不往副号落，照旧开默认号（接口这条路不走 accountFallback），应答带 held 和最早恢复的时刻（界面说得出来，4c 12/20），日志和 note 写明', J([r.body, bl]));

  r = await B.newTask({}, true);
  ok(r.body.ok && r.body.account === 'main' && r.env === 'tok-main|main' && !r.body.fallback && !B.log().includes('该退回的'), '同样全都到线、界面新建：照旧开默认号 main，不让 accountFallback（to: extra2，主号 99 ≥ 95）把它改开到 extra2（Codex 复审第 1 条）', J(r.body));

  // ── [E] 服务刚起：假钥匙串每问一次慢 2 秒，号表要约 4 秒才读完；一起来就开新任务 ──
  console.log('\n[E] 服务刚起、号表还没读完：主号读数 100（起服务之前就写好）');
  const E = await startServer('e', (DATA) => ({ accounts: ACC.slice(0, 2), defaultAccount: 'main', accountAuto: { order: ['main', 'alt'], note: path.join(DATA, 'auto-note.md') } }),
    { before: (DATA) => tapFile(DATA, 'main', 100, 20), env: { SEC_SLOW: '2' } });
  r = await E.newTask({ account: '' }, true);
  ok(r.body.ok && r.started && r.body.account === 'alt' && r.env === 'tok-alt|alt', '号表还没读完就来的新任务：等它读完再挑，开副号（不是「没有这个账号：main」，也不是钥匙串当前登录的号）', J(r));
  const enote = () => (rd(path.join(E.DATA, 'auto-note.md')) || '').split('\n').filter(Boolean);
  const wkE = Date.now() + 2 * D;
  const fvE = Date.now() + 3 * H;
  E.tap('main', 94, 100, wkE, '0001', Date.now(), fvE); await E.seen('main', (c) => E.week(c) && E.week(c).used === 94);
  const e0 = enote().length;
  r = await E.newTask({ account: '' }, true);
  ok(r.body.ok && r.body.account === 'alt' && enote().length === e0 + 1, '主号周 94（没到线）、5 小时 100：开副号，note 多一行（回来的时刻按 5 小时算）', J([r.body, enote()]));
  E.tap('main', 96, 100, wkE, '0001', Date.now(), fvE); await E.seen('main', (c) => E.week(c) && E.week(c).used === 96);
  r = await E.newTask({ account: '' }, true);
  ok(r.body.ok && r.body.account === 'alt' && enote().length === e0 + 2 && enote()[e0 + 1].includes(hmOfTest(wkE)), '周升到 96 也过线、5 小时还是 100：回来的时刻从 3 小时后变成周重置，note 再写一行（去重键带回来的时刻，Codex 复审第 5 条）', J(enote()));

  // ── [F] 判官：能兜底的只剩过了硬线的号时，不往过了硬线的号上派（Codex 第三轮第 1 条）──
  console.log('\n[F] 判官：order 只有备用2、它过了硬线 80；新任务照开默认号，判官另找没过硬线的号或者先停');
  const tierLog = (S) => (rd(path.join(S.DATA, 'auto-tier.jsonl')) || '').split('\n').filter(Boolean);
  const F1 = await startServer('f1', () => ({ accounts: ACC, defaultAccount: 'extra2', judgeAccount: 'main', autoTier: true, accountAuto: { order: ['extra2'], line: { extra2: 80 }, hard: ['extra2'], judge: true } }));
  F1.tap('extra2', 80, 10, Date.now() + 6 * D); await F1.seen('extra2', (c) => F1.week(c) && F1.week(c).used === 80);
  r = await F1.newTask({ account: '', prompt: '判官测试 f1' }, true);
  ok(r.body.ok && r.body.account === 'extra2' && await until(() => F1.judged().length === 1, 10000) && J(F1.judged()) === J(['tok-main|main']), '默认号 extra2 过了硬线、judgeAccount 是 main：新任务照开默认号 extra2，判官开在 main（不跟着默认号进过了硬线的号）', J([r.body, F1.judged()]));
  const F2 = await startServer('f2', () => ({ accounts: ACC, judgeAccount: 'extra2', autoTier: true, accountAuto: { order: ['extra2'], line: { extra2: 80 }, hard: ['extra2'], judge: true } }));
  F2.tap('extra2', 85, 10, Date.now() + 6 * D); await F2.seen('extra2', (c) => F2.week(c) && F2.week(c).used === 85);
  r = await F2.newTask({ account: '', prompt: '判官测试 f2' }, true);
  ok(r.body.ok && await until(() => tierLog(F2).some((l) => l.includes('判官先停')), 10000) && F2.judged().length === 0, '没有默认号、judgeAccount 就是过了硬线的 extra2：判官这一次不问（auto-tier 记「判官先停」），不开在 extra2', J([r.body, F2.judged(), tierLog(F2)]));

  const F3 = await startServer('f3', () => ({ accounts: ACC, defaultAccount: 'extra2', judgeAccount: 'alt', autoTier: true, accountAuto: { order: ['extra2', 'alt'], line: { extra2: 80, alt: 80 }, hard: ['extra2', 'alt'], judge: true } }));
  F3.tap('extra2', 85, 10, Date.now() + 6 * D); F3.tap('alt', 90, 10);
  await F3.seen('extra2', (c) => F3.week(c) && F3.week(c).used === 85); await F3.seen('alt', (c) => F3.week(c) && F3.week(c).used === 90);
  r = await F3.newTask({ account: '', prompt: '判官测试 f3' }, true);
  ok(r.body.ok && r.body.account === 'extra2' && await until(() => tierLog(F3).some((l) => l.includes('判官先停')), 10000) && F3.judged().length === 0, '默认号 extra2、judgeAccount alt 都过了硬线：新任务照开默认号，判官这一次不问（不回到默认号）', J([r.body, F3.judged(), tierLog(F3)]));
  // 12/21 跨家族审：默认号没过硬线、但钥匙串里没它的 token，judgeAccount 有。旧写法停在默认号上报「号不可用」，判官一直问不成。（默认号开不了新任务，所以这里明说开 alt）
  const F4 = await startServer('f4', () => ({ accounts: ACC, defaultAccount: 'none', judgeAccount: 'alt', autoTier: true, accountAuto: { order: ['extra2'], line: { extra2: 80 }, hard: ['extra2'], judge: true } }));
  F4.tap('extra2', 85, 10, Date.now() + 6 * D); await F4.seen('extra2', (c) => F4.week(c) && F4.week(c).used === 85);
  r = await F4.newTask({ account: 'alt', prompt: '判官测试 f4' }, true);
  ok(r.body.ok && await until(() => F4.judged().length === 1, 10000) && J(F4.judged()) === J(['tok-alt|alt']), '默认号没 token、judgeAccount 有：判官开在 judgeAccount（alt），不停在开不了的默认号上', J([r.body, F4.judged(), tierLog(F4)]));

  // ── [G] 备用2 读不到（4c 12/20）：硬线号读不到就跳过，note 写明 ──
  console.log('\n[G] 主号 100，备用2 一份读数都没有');
  const G = await startServer('g', (DATA) => ({ accounts: ACC, defaultAccount: 'main', accountAuto: { order: ['main', 'extra2'], line: { extra2: 80 }, hard: ['extra2'], note: path.join(DATA, 'auto-note.md') } }));
  G.tap('main', 100, 20); await G.seen('main', (c) => G.week(c) && G.week(c).used === 100);
  r = await G.newTask({ account: '' }, true);
  const gl = (rd(path.join(G.DATA, 'auto-note.md')) || '').split('\n').filter(Boolean);
  ok(r.body.ok && r.body.account === 'main' && r.body.auto && r.body.auto.allOver && !r.body.fallback && gl.length === 1 && gl[0].includes('extra2 读不到周额度（硬线号，读不到不派）'), '备用2 读不到：不派备用2，开剩得最多的主号；应答不带「从备用2 退」的 fallback；note 一行写明「extra2 读不到周额度」', J([r.body, gl]));
  ok(/全都到线或读不到，/.test(gl[0] || ''), 'note 说「全都到线或读不到」，不把读不到说成到线（Droid 审第 5 条）', J(gl));
  // Droid 审第 1 条：备用2 的周读数过了截止时间，limits 里已经没有它的周窗口；取数文件还在，算读到过
  G.tap('extra2', 85, 5, Date.now() - 60000); await G.seen('extra2', (c) => c && !G.week(c));
  r = await G.newTask({ account: '' }, true);
  const gl2 = (rd(path.join(G.DATA, 'auto-note.md')) || '').split('\n').filter(Boolean);
  ok(r.body.ok && r.body.account === 'extra2' && gl2.length === 3 && /Auto 挑号：extra2 的额度回到线下了/.test(gl2[2]), '备用2 周读数过了截止时间（limits 里已经没有它）：算读到过，开备用2；note 写「extra2 回到线下」', J([r.body, gl2]));
  // Droid 审第 2 条：恢复以后又读不到、又恢复，每次状态变都要写
  fs.rmSync(path.join(G.DATA, 'limits', 'claude-tapextra2-0001.json')); await G.seen('extra2', (c) => !c); await sleep(1200);
  r = await G.newTask({ account: '' }, true);
  const gl3 = (rd(path.join(G.DATA, 'auto-note.md')) || '').split('\n').filter(Boolean);
  ok(r.body.ok && r.body.account === 'main' && gl3.length === 4 && gl3[3].includes('extra2 读不到周额度'), 'extra2 再读不到（恢复以后取数文件没了）：note 再写一行「读不到」', J([r.body, gl3]));
  G.tap('extra2', 85, 5, Date.now() - 60000); await G.seen('extra2', (c) => c && !G.week(c));
  r = await G.newTask({ account: '' }, true);
  const gl4 = (rd(path.join(G.DATA, 'auto-note.md')) || '').split('\n').filter(Boolean);
  ok(r.body.ok && r.body.account === 'extra2' && gl4.length === 5 && /Auto 挑号：extra2 的额度回到线下了/.test(gl4[4]), 'extra2 又回到线下：note 再写一行「恢复」', J([r.body, gl4]));

  // ── [C] accountAuto 写错 ──
  console.log('\n[C] accountAuto 写错：只关这一项，退回老规矩');
  const C = await startServer('c', () => ({ accounts: ACC, defaultAccount: 'main', accountFallback: { to: 'alt', at: 95, toMax: 92, note: path.join(ROOT, 'outside-note.md') }, accountAuto: { order: ['main', 'alt'], enabled: true } }));
  ok(/accountAuto 不用（不认识的键：enabled）/.test(C.log()) && /accountAuto=无，/.test(C.log()) && /accountFallback=alt@95%，/.test(C.log()), '启动日志说清为什么不用，别的键（accountFallback）照用', (C.log().match(/accountAuto[^，]*，/g) || []).join(' '));
  ok(!('accountAuto' in (await C.get('/api/state?peek=1')).providers.claude), '/api/state 不报 accountAuto（界面照旧写「默认（主号）」）');
  C.tap('main', 100, 10); C.tap('alt', 96, 10); await C.seen('main', (c) => C.week(c) && C.week(c).used === 100); await C.seen('alt', (c) => C.week(c) && C.week(c).used === 96);
  r = await C.newTask({ account: '' }, true);
  ok(r.body.ok && r.body.account === 'main' && !r.body.auto && !r.body.fallback, '老规矩：主号到顶、副号也到了 toMax 92，照开主号（所以要有 Auto）', J(r.body));
  ok(!fs.existsSync(path.join(ROOT, 'outside-note.md')) && /试验服务只往自己的数据目录里写退回记录，不写 /.test(C.log()), '试验服务的退回记录指到数据目录外面：不写那个文件，只在日志里说一句', J({ wrote: rd(path.join(ROOT, 'outside-note.md')) }));
  // ── [D] 旧读数盖新读数（12/20 的「每个窗口取当前那一期里最高的」合进来以后默认跑）──
  {
    console.log('\n[D] 主号两份读数：12:00 写的 99、12:01 写的 66（闲会话重画状态栏，额度还是它好几天前缓存的）');
    const Dd = await startServer('d', () => ({ accounts: ACC, defaultAccount: 'main', accountAuto: { order: ['main', 'alt', 'extra2'], line: { extra2: 80 }, hard: ['extra2'] } }));
    const wk = Date.now() + 2 * D;
    Dd.tap('main', 99, 30, wk, '0001', Date.now() - 60000); Dd.tap('main', 66, 10, wk, '0002', Date.now()); Dd.tap('alt', 96, 20); Dd.tap('extra2', 11, 5, Date.now() + 6 * D);
    await Dd.seen('alt', (c) => Dd.week(c) && Dd.week(c).used === 96); await Dd.seen('extra2', (c) => Dd.week(c) && Dd.week(c).used === 11);
    Dd.tap('alt', 97, 10, wk, '0001', Date.now() - 60000); Dd.tap('alt', null, 5, wk, '0002', Date.now());   // 副号晚写的那份只带 5 小时窗口
    await sleep(1500);
    const lc = ((await Dd.get('/api/state?peek=1')).limits || {}).claude || [];
    const mw = Dd.week(lc.find((x) => x.account === 'main'));
    ok(mw && mw.used === 99, '同一个号、同一个重置时刻的两份读数：limits 报大的那份 99，不报最晚写的 66', J(mw));
    const aw = Dd.week(lc.find((x) => x.account === 'alt'));
    ok(aw && aw.used === 97, '副号晚写的那份只带 5 小时窗口：周读数 97 还在（按窗口分别保留，不整条换掉）', J(lc.find((x) => x.account === 'alt')));
    r = await Dd.newTask({ account: '' }, true);
    ok(r.body.ok && r.body.account === 'extra2', '界面新建：主号按 99 算到线，开到备用2（不被旧的 66 骗回主号）', J(r.body));
    const Dr = await startServer('dr', () => ({ accounts: ACC, defaultAccount: 'main', accountAuto: { order: ['main', 'alt', 'extra2'], line: { extra2: 80 }, hard: ['extra2'] } }));
    Dr.tap('main', 99, 30, Date.now() - 60000, '0001', Date.now() - 120000); Dr.tap('main', 3, 1, Date.now() + 7 * D, '0002', Date.now() - 60000); Dr.tap('main', 66, 10, Date.now() - 60000, '0003', Date.now());
    await sleep(1500);
    const dw = Dr.week((((await Dr.get('/api/state?peek=1')).limits || {}).claude || []).find((x) => x.account === 'main'));
    ok(dw && dw.used === 3, '周真的重置了（旧窗口还在写重置前的 66、时间最新）：limits 报新一周的 3', J(dw));
    r = await Dr.newTask({ account: '' }, true);
    ok(r.body.ok && r.body.account === 'main', '周重置后读数真的掉下来：判主号可用，开主号（取最大不能把上一周的 99 留到这一周）', J(r.body));
  }
} finally {
  await cleanup();
}
console.log(`\n结果：${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
