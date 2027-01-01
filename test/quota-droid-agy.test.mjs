/**
 * [INPUT]: 依赖 ../server.mjs（或命令行给的另一份）；依赖 tmux（服务起来要一个私有套接字，这里不开任何窗口）
 * [OUTPUT]: 逐项打印 ok / FAIL；退出码 0 = 全过。试验服务的 stdout 在 test/tmp/qda-*（带 --keep 才留）
 * [POS]: test/ 的「顶栏 Droid / Antigravity 额度」接线专测（11/28 晚）。顶栏的额度要把 Droid 和 Antigravity 也算上。
 *        limits.mjs 的规则在 limits.test.mjs；这里只测 server.mjs 的接线：droidApiLoop 拿 key 问一个假的 Factory 接口、limitsLoop 把结果放进 /api/state 的 limits.droid、
 *        接口坏了留着上一次的、没有 key 不联网并退回本机估算、Antigravity 的 tap 删掉后格子还在。自己起 3 份试验服务（假主目录、自己的端口和 tmux 套接字）和一个假 Factory。
 *          [A] droid + antigravity 开、有 key：三个窗口、api ok、带 Bearer、落盘没有邮箱；接口回 500 → api 'http 500'、数字留着；agy 的 tap 删掉 → saved、数字留着
 *          [B] droid 开、没有 key、有 droid-credits.json：credits 估算、api 'nokey'、一次都没问假 Factory
 *          [C] droid / antigravity 都关：limits.droid、limits.agy 都是 null，一次都没问
 *          [D] 都开、什么都没读到：两格照样在（none: true），不整个不见
 * [PROTOCOL]: 改了 server.mjs 的 droidApiLoop / limitsLoop 的 droid、agy 两段要同步改这里
 */
// 用法：node test/quota-droid-agy.test.mjs [server.mjs 的路径] [--keep]      端口用 T_PORT 改（默认 4971，用到 4971 / 4981 / 4991 / 5001、各自 +1000 的预览端口，假 Factory 在 T_PORT + 5）
import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const SERVER = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE, '../server.mjs'));
const KEEP = process.argv.includes('--keep');
const PORT = Number(process.env.T_PORT || 4971);
const NODE = process.execPath; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMUX_BIN = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((x) => fs.existsSync(x));
if (!TMUX_BIN) { console.error('ABORT：找不到 tmux'); process.exit(2); }
fs.mkdirSync(path.join(HERE, 'tmp'), { recursive: true });
const ROOT = fs.mkdtempSync(path.join(HERE, 'tmp', 'qda-'));
const TMUXDIR = fs.mkdtempSync('/tmp/ccb-qda-tmux-');

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };
const rd = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(150); } return v; };
const kids = [], servers = [];
const H = 3600000, NOW = Date.now(), iso = (ms) => new Date(ms).toISOString();

// 假 Factory：照 droid 1.23 的 /limits 读的结构回；mode 可以改成 500
const FAKE = { mode: 'ok', hits: [] };
const FIVE_END = NOW + 2 * H, WEEK_END = NOW + 3 * 24 * H, MONTH_END = NOW + 20 * 24 * H;
const fake = http.createServer((req, res) => {
  FAKE.hits.push({ url: req.url, auth: req.headers.authorization || '' });
  if (FAKE.mode !== 'ok') { res.writeHead(500); res.end('boom'); return; }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ limits: { standard: { fiveHour: { usedPercent: 12, windowEnd: iso(FIVE_END) }, weekly: { usedPercent: 41, windowEnd: iso(WEEK_END) }, monthly: { usedPercent: 88, windowEnd: iso(MONTH_END) } },
    droidCore: { fiveHour: { usedPercent: 0, windowEnd: null }, weekly: { usedPercent: 2, windowEnd: iso(WEEK_END) }, monthly: { unlimited: true } } }, email: 'leak@example.com', overagePreference: 'droidCore' }));
});
await new Promise((r) => fake.listen(PORT + 5, '127.0.0.1', r));

async function startServer(tag, cfg, extraEnv = {}) {
  const idx = servers.length, port = PORT + 10 * idx, dir = path.join(ROOT, tag);
  const FH = path.join(dir, 'home'), DATA = path.join(FH, 'Library/Application Support/cc-board');
  for (const d of [DATA, path.join(DATA, 'limits'), path.join(DATA, 'agy'), path.join(FH, '.claude/sessions'), path.join(FH, '.factory/sessions/-x'), path.join(TMUXDIR, tag)]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify(cfg));
  const sock = path.join(TMUXDIR, tag, 'ccboard.sock'), logFile = path.join(dir, 'server.log');
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CCBOARD_|ANTHROPIC_|GEMINI_|TMUX|FACTORY)/.test(k))),
    HOME: FH, CCBOARD_PORT: String(port), CCBOARD_PREVIEW_PORT: String(port + 1000), CCBOARD_DATA: DATA, CCBOARD_TMUX_SOCKET: sock, TMUX_TMPDIR: TMUXDIR,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin', CCBOARD_CLAUDE_TMP: path.join(dir, 'claude-tmp'), CCBOARD_LIMITS_MS: '300', CCBOARD_SECURITY: '/usr/bin/false',
    CCBOARD_FACTORY_API: 'http://127.0.0.1:' + (PORT + 5), CCBOARD_DROID_API_MS: '400', ...extraEnv };
  const S = { tag, port, FH, DATA, tok: '', log: () => rd(logFile) || '' };
  S.pre = (fn) => fn(S);
  return { S, go: async () => {
    const fd = fs.openSync(logFile, 'a');
    const proc = spawn(NODE, [SERVER], { env, stdio: ['ignore', fd, fd] }); kids.push(proc.pid);
    servers.push(S);
    S.stop = async () => { if (proc.pid > 1) try { process.kill(proc.pid, 'SIGTERM'); } catch {} await until(async () => proc.exitCode !== null || proc.signalCode !== null, 5000); };
    const up = await until(async () => { try { S.tok = (rd(path.join(DATA, '.token')) || '').trim(); const h = await (await fetch('http://127.0.0.1:' + port + '/health')).json(); return !!(h.ok && S.tok); } catch { return false; } }, 20000);
    if (!up) { console.error('ABORT：' + tag + ' 起不来\n' + S.log().slice(-1500)); await cleanup(); process.exit(2); }
    S.lim = async () => ((await (await fetch('http://127.0.0.1:' + port + '/api/state?peek=1', { headers: { 'x-ccboard': S.tok } })).json()).limits || {});
    return S;
  } };
}
async function cleanup() {
  for (const S of servers) {
    const socks = [path.join(TMUXDIR, S.tag, 'ccboard.sock')]; try { for (const f of fs.readdirSync(path.join(TMUXDIR, S.tag, 'tmux'))) socks.push(path.join(TMUXDIR, S.tag, 'tmux', f)); } catch {}
    for (const s of socks) if (s.startsWith(TMUXDIR + '/') && fs.existsSync(s)) spawnSync(TMUX_BIN, ['-S', s, 'kill-server'], { stdio: 'ignore' });
  }
  for (const pid of kids) { if (pid > 1) try { process.kill(pid, 'SIGTERM'); } catch {} }
  fake.close();
  await sleep(300);
  if (!KEEP) { fs.rmSync(ROOT, { recursive: true, force: true }); fs.rmSync(TMUXDIR, { recursive: true, force: true }); }
}
for (const [sig, code] of [['SIGTERM', 143], ['SIGINT', 130]]) process.on(sig, async () => { await cleanup(); process.exit(code); });

try {
  console.log('[A] droid + antigravity 开、有 Factory key');
  const A0 = await startServer('a', { droid: true, antigravity: true }, { CCBOARD_FACTORY_KEY: 'fk-test-123' });
  const tap = path.join(A0.S.DATA, 'agy', 'ccb-qda001.tap.json');
  fs.writeFileSync(tap, JSON.stringify({ at: NOW - 60000, state: 'idle', plan: 'Google AI Pro', quota: { 'gemini-5h': { left: 0.75, resetAt: iso(FIVE_END) }, 'gemini-weekly': { left: 0.5, resetAt: iso(WEEK_END) } } }));
  const A = await A0.go();
  const dr = await until(async () => { const l = await A.lim(); return l.droid && l.droid.windows && l.droid.windows.length ? l.droid : null; });
  ok(dr && JSON.stringify(dr.windows) === JSON.stringify([{ key: 'five_hour', used: 12, resetsAt: FIVE_END }, { key: 'week', used: 41, resetsAt: WEEK_END }, { key: 'month', used: 88, resetsAt: MONTH_END }]), 'limits.droid：Standard 三个窗口（5 小时 / 周 / 月）照假 Factory 回的数', JSON.stringify(dr && dr.windows));
  ok(dr && JSON.stringify(dr.core) === JSON.stringify([{ key: 'five_hour', used: 0, resetsAt: null }, { key: 'week', used: 2, resetsAt: WEEK_END }]), 'Droid Core 另放 core，unlimited 的不画', JSON.stringify(dr && dr.core));
  ok(dr && dr.api === 'ok' && !dr.credits, 'api 是 ok，不带本机 credits 估算');
  ok(FAKE.hits.length > 0 && FAKE.hits.every((h) => h.url === '/api/billing/limits' && h.auth === 'Bearer fk-test-123'), '问的是 /api/billing/limits，带 Bearer key', JSON.stringify(FAKE.hits.slice(0, 2)));
  const saved = rd(path.join(A.DATA, 'limits', 'droid-api.json')) || '';
  ok(saved && !/leak@|overage|fk-test/.test(saved), 'droid-api.json 落盘了，没有邮箱、没有别的字段、没有 key', saved.slice(0, 100));
  ok(!/fk-test-123/.test(A.log()), '服务日志里没有 key');
  const ag = await until(async () => { const l = await A.lim(); return l.agy && l.agy.windows && l.agy.windows.length ? l.agy : null; });
  ok(ag && JSON.stringify(ag.windows.map((w) => w.used)) === '[25,50]' && !ag.saved, 'limits.agy：开着窗口时照读 tap', JSON.stringify(ag));
  ok(!!rd(path.join(A.DATA, 'limits', 'agy-quota.json')), '另存了 agy-quota.json');
  fs.rmSync(tap);
  const ag2 = await until(async () => { const l = await A.lim(); return l.agy && l.agy.saved ? l.agy : null; });
  ok(ag2 && JSON.stringify(ag2.windows.map((w) => w.used)) === '[25,50]' && ag2.at === NOW - 60000, 'tap 删掉（窗口关了）：格子还在，saved，at 是最后一次读到的', JSON.stringify(ag2));
  FAKE.mode = '500'; const n0 = FAKE.hits.length;
  const dr2 = await until(async () => { const l = await A.lim(); return l.droid && l.droid.api === 'http 500' ? l.droid : null; });
  ok(dr2 && dr2.windows.length === 3 && dr2.windows[2].used === 88 && FAKE.hits.length > n0, '假 Factory 回 500：api 写 http 500，三个窗口留着上一次的', JSON.stringify(dr2));
  await sleep(1300);   // 再问 3 次左右，日志还得只有一行
  ok((A.log().match(/^droid-limits .* http 500$/mg) || []).length === 1 && (A.log().match(/^droid-limits .* ok$/mg) || []).length === 1, '状态不变不重记：ok、http 500 各只一行日志', (A.log().match(/^droid-limits.*$/mg) || []).join(' | '));
  FAKE.mode = 'ok';
  // A 每 400ms 还在问假 Factory；B、C 数「一次都没问」之前先停掉它
  await A.stop();

  console.log('[B] droid 开、没有 key、有 droid-credits.json');
  const B0 = await startServer('b', { droid: true, antigravity: false });
  fs.writeFileSync(path.join(B0.S.DATA, 'limits', 'droid-credits.json'), JSON.stringify({ usd: 200, since: iso(NOW - 2 * 24 * H), resetsAt: iso(NOW + 28 * 24 * H) }));
  fs.writeFileSync(path.join(B0.S.FH, '.factory/sessions/-x/s1.settings.json'), JSON.stringify({ tokenUsage: { factoryCredits: 1234 } }));
  const nB = FAKE.hits.length;
  const B = await B0.go();
  const db = await until(async () => { const l = await B.lim(); return l.droid && l.droid.api ? l.droid : null; });
  ok(db && db.credits && db.credits.used === 1234 && db.api === 'nokey' && !(db.windows || []).length, '没有 key：退回本机 credits 估算（1234），api 写 nokey', JSON.stringify(db));
  await sleep(1200);
  ok(FAKE.hits.length === nB, '没有 key：一次都没问 Factory');
  ok((await B.lim()).agy === null, 'antigravity 关：limits.agy 是 null');

  console.log('[C] droid / antigravity 都关');
  const C0 = await startServer('c', { droid: false, antigravity: false }, { CCBOARD_FACTORY_KEY: 'fk-test-ccc' });
  fs.writeFileSync(path.join(C0.S.DATA, 'limits', 'droid-credits.json'), JSON.stringify({ usd: 200, since: iso(NOW - 2 * 24 * H) }));
  fs.writeFileSync(path.join(C0.S.DATA, 'agy', 'ccb-qda002.tap.json'), JSON.stringify({ at: NOW, quota: { 'gemini-weekly': { left: 0.5, resetAt: iso(WEEK_END) } } }));
  const nC = FAKE.hits.length;
  const C = await C0.go();
  await sleep(1500);
  const lc = await C.lim();
  ok(lc.droid === null && lc.agy === null, 'limits.droid、limits.agy 都是 null', JSON.stringify({ droid: lc.droid, agy: lc.agy }));
  ok(FAKE.hits.length === nC && !FAKE.hits.some((h) => h.auth === 'Bearer fk-test-ccc'), '有 key 也一次都没问 Factory', JSON.stringify(FAKE.hits.slice(nC, nC + 2)));
  await C.stop();

  console.log('[D] droid + antigravity 开，但什么都没读到（没有 key、没有锚点、没开过 Antigravity 窗口）');
  const D = await (await startServer('d', { droid: true, antigravity: true })).go();
  const ld = await until(async () => { const l = await D.lim(); return l.droid && l.droid.api ? l : null; });
  const blank = (x) => !!x && x.none === true && Array.isArray(x.windows) && x.windows.length === 0 && x.at === null && !x.credits;
  ok(ld && blank(ld.droid) && ld.droid.id === 'droid' && ld.droid.api === 'nokey', 'limits.droid 照样有一格：none、没有窗口、api 写 nokey（界面写「—」并说怎么接 key）', JSON.stringify(ld && ld.droid));
  ok(ld && blank(ld.agy) && ld.agy.id === 'agy' && ld.agy.provider === 'antigravity', 'limits.agy 照样有一格：none、没有窗口', JSON.stringify(ld && ld.agy));
} finally {
  await cleanup();
}
console.log(`\n结果：${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
