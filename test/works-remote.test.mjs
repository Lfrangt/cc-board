/**
 * [INPUT]: 依赖 ../server.mjs（真起一个可写试验实例，remote 开着、远程端口单独给）、../remote.mjs 的 allowed() / WK_PATH。不开浏览器、不碰 tmux 以外的东西（tmux 用自己的 -S 套接字）。
 *          主目录换成 test/.tmp 下手搭的（对话记录、图、网页），另在系统临时目录放一张「scratchpad 里的图」验留一份。图是现画的 PNG。
 * [OUTPUT]: 逐项打印 ok / FAIL，最后一行「结果：N 过，M 没过」，退出码 0 = 全过。
 * [POS]: test/ 的「作品 · 手机远程」端到端测试（12/16）：远程准入表认 GET /api/works、POST /api/remote/work、GET /wk/<20 位十六进制>.jpg 三条；
 *        远程的 /api/works 不带本机路径（原件没了写 gone）、带 s 没换过只回状态；/wk/ 远程认设备凭证不认口令、只发作品索引里的；
 *        /api/remote/work 按作品 id 发钥匙网址（单个 / 一组），沿用远程预览的规矩：不在索引里的、原件没了的（含扫完以后被删的）、是链接的、主目录以下点开头的、
 *        不是图 / 视频 / 网页的、留的副本指到 keep 外面（含 keep 旁边前缀一样的 keep-x）的一律不给；一组的 total 只算能给的；
 *        12/16 Astra 审：原件上级目录后来换成链接、留的副本在别的 id 的文件夹或点开头、keep 本身换成链接、缩略图换成链接，也不给（各有对照）；改坏版只认业务断言的红；
 *        12/16 Astra 审 2：交付时写的就是链接（首次扫描就是链接，索引里只有真身）、旧版索引收的没核过的：原件、缩略图手机都不给，/api/works 里写 t: false；
 *        钥匙网址取到的就是那个文件的字节；本机端口不给这个接口。电脑那一侧的作品在 works-ui.test.mjs，规则在 works.test.mjs。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/works-remote.test.mjs [源码目录]        （自己起 / 自己停试验实例，只停自己起的那一个进程）
//       node test/works-remote.test.mjs --mutants [名字…]   （每个改坏版拷一份源码到 test/.tmp，改一句规则，本测试必须变红；一个一个跑）
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net'; import zlib from 'node:zlib'; import http from 'node:http'; import crypto from 'node:crypto'; import { spawn, spawnSync } from 'node:child_process';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE, '..'));
const SERVER = path.join(SRC, 'server.mjs');

// ── 改坏版：每个只改一句，本测试必须变红 ──
if (process.argv.includes('--mutants')) {
  const M = {
    'remote-works-missing':  ['remote.mjs', "  'GET /api/works', 'POST /api/remote/work']);", "  'POST /api/remote/work']);"],
    'remote-work-missing':   ['remote.mjs', "  'GET /api/works', 'POST /api/remote/work']);", "  'GET /api/works']);"],
    'wk-path-loose':         ['remote.mjs', "export const WK_PATH = /^\\/wk\\/[0-9a-f]{20}\\.jpg$/;", "export const WK_PATH = /^\\/wk\\//;"],
    'wk-any-method':         ['remote.mjs', "(method === 'GET' && WK_PATH.test(pathname))", "WK_PATH.test(pathname)"],
    'works-keeps-paths':     ['server.mjs', "media: w.media.map(({ v, ...m }) => (v ? m : { ...m, gone: true }))", "media: w.media.map((m) => (m.v ? m : { ...m, gone: true }))"],
    'works-no-gone':         ['server.mjs', "media: w.media.map(({ v, ...m }) => (v ? m : { ...m, gone: true }))", "media: w.media.map(({ v, ...m }) => m)"],
    'works-same-ignored':    ['server.mjs', "  if (s && Number(s) === r.scannedAt && r.scannedAt > 0) return { same: true, ...head };", ""],
    'works-same-always':     ['server.mjs', "  if (s && Number(s) === r.scannedAt && r.scannedAt > 0) return { same: true, ...head };", "  if (s) return { same: true, ...head };"],
    'work-ln-ok':            ['server.mjs', "  if (remoteNo(m)) return { why: remoteNo(m) };", ''],
    'work-uv-ok':            ['server.mjs', "const remoteNo = (m) => (m.ln ? 'link' : m.uv ? 'unverified' : '');", "const remoteNo = (m) => (m.ln ? 'link' : '');"],
    'wk-ln-ok':              ['server.mjs', "if (wm && remoteNo(wm)) { remoteLog(", "if (false) { remoteLog("],
    'works-ln-thumb':        ['server.mjs', ".map((m) => (remoteNo(m) ? { ...m, t: false } : m))", ''],
    // 12/16 Astra 复审第 7 条：不给看的那几项，名字和网页标题不给目标那份
    'works-ln-title':        ['server.mjs', "(remoteNo(m) ? { ...m, n: wn || '' } :", "(remoteNo(m) ? { ...m, n: wn || '', ti } :"],
    'works-ln-name':         ['server.mjs', "(remoteNo(m) ? { ...m, n: wn || '' } :", "(remoteNo(m) ? { ...m } :"],
    'works-uv-name':         ['server.mjs', "n: wn || '' }", "n: wn || m.n }"],
    'work-no-v':             ['server.mjs', ", url: items[0].url, v: items[0].v });", ", url: items[0].url });"],
    'work-items-no-v':       ['server.mjs', "url: rpKey(rem.dev, rem.login, f), v: f.v });\n      }", "url: rpKey(rem.dev, rem.login, f) });\n      }"],
    'wk-any-id':             ['server.mjs', "      if (rem && !workById(name.slice(0, 20))) {", "      if (false) {"],
    'wk-token-remote':       ['server.mjs', "      if (!rem && u.searchParams.get('k') !== TOKEN) return reply(res, 403, { error: 'no token' });", "      if (u.searchParams.get('k') !== TOKEN) return reply(res, 403, { error: 'no token' });"],
    'wk-token-gone':         ['server.mjs', "      if (!rem && u.searchParams.get('k') !== TOKEN) return reply(res, 403, { error: 'no token' });", ""],
    // 最后一级是链接：x.link 和「真身 == 扫描收的那条」两道都拦（12/16 起），两道一起拿掉才放过去
    'work-link-ok':          ['server.mjs', "  if (x.link) return { why: 'link' };\n  if (m.kept) { if (x.real !== keepReal(id, m.v)) return { why: 'not-in-works' }; }\n  else if (x.real !== m.v) return { why: 'link' };\n", "  if (m.kept) { if (x.real !== keepReal(id, m.v)) return { why: 'not-in-works' }; }\n"],
    'work-hidden-ok':        ['server.mjs', "  else if (hiddenPath(x.real, HOME_REAL)) return { why: 'hidden' };", ""],
    'work-keep-escape':      ['server.mjs', "  if (m.kept) { if (x.real !== keepReal(id, m.v)) return { why: 'not-in-works' }; }\n", "  if (m.kept) {}\n"],
    'work-local-ok':         ['server.mjs', "      if (!rem || !rem.dev) return reply(res, 403, { ok: false, error: '只给手机远程用' });\n      const one", "      if (!rem) return reply(res, 200, { ok: true });\n      const one"],
    'work-no-cap':           ['server.mjs', "!ids.length || ids.length > 60 ||", "!ids.length ||"],
    'work-not-file':         ['server.mjs', "  if (!x.st.isFile()) return { why: 'no-preview' };\n  const kind = kindOf", "  const kind = kindOf"],
    'work-any-id':           ['server.mjs', "  const m = workById(id); if (!m) return { why: 'not-in-works' };", "  const m = workById(id) || { v: null }; "],
    'work-any-kind':         ['server.mjs', "  if (kind !== 'image' && kind !== 'video' && kind !== 'page') return { why: 'no-preview' };\n", ""],
    'work-real-gone':        ['server.mjs', "  if (!x.real) return { why: 'missing' };\n  if (x.link)", "  if (x.link)"],
    'work-keep-prefix':      ['server.mjs', "if (x.real !== keepReal(id, m.v)) return { why: 'not-in-works' };", "{ let kd = ''; try { kd = canon(path.join(WORKS_DIR, 'keep')); } catch {} if (!kd || !x.real.startsWith(kd)) return { why: 'not-in-works' }; }"],
    'work-keep-old':         ['server.mjs', "if (x.real !== keepReal(id, m.v)) return { why: 'not-in-works' };", "{ let kd = ''; try { kd = canon(path.join(WORKS_DIR, 'keep')); } catch {} if (!kd || !x.real.startsWith(kd + '/')) return { why: 'not-in-works' }; }"],
    'work-parent-link':      ['server.mjs', "  else if (x.real !== m.v) return { why: 'link' };\n", ""],
    // 不设「keepReal 不核 seg[0] === id」的改坏版：该在的真身本来就用这个 id 拼，别的 id 的文件夹照样对不上（等价改动，测不出来，也不该测得出来）
    'keep-dot-name':         ['server.mjs', " || seg[1].startsWith('.')) return '';", ") return '';"],
    'keep-root-canon':       ['server.mjs', "path.join(canon(WORKS_DIR), 'keep', id, seg[1])", "path.join(canon(path.join(WORKS_DIR, 'keep')), id, seg[1])"],
    // 不设「readSame 换回普通读」的改坏版：链接在读之前已被拦下，readSame 防的是核完到读之间被换掉，测试里没法稳定造出这个时机
    'wk-thumb-anywhere':     ['server.mjs', "if (!x.real || x.link || x.real !== path.join(canon(WORKS_DIR), 'thumbs', name)) throw new Error('moved');", "if (!x.real) throw new Error('moved');"],
    // 12/16 Astra 三轮复审第 3 条：手机那份的任务项目换成只拿直接写的那几项认的
    'works-task-target':     ['server.mjs', "  const tasks = r.tasks.map(({ rproject, ...t }) => (rproject ? { ...t, project: rproject } : t));", "  const tasks = r.tasks.map(({ rproject, ...t }) => t);"],
    // 12/16 方案甲：证明不了是新交付的（works.mjs 记 nv），worksView 给手机标 uv
    'works-nv-shown':        ['works.mjs', "...(it.nv ? { uv: true } : {}), ", ''],
    'work-total-ids':        ['server.mjs', "kind: 'gallery', total: items.length, truncated: false, skipped, items });   // total 同远程预览", "kind: 'gallery', total: ids.length, truncated: false, skipped, items });   // total 同远程预览"],
  };
  const pick = process.argv.slice(process.argv.indexOf('--mutants') + 1).filter((a) => !a.startsWith('--'));
  const names = pick.length ? pick : Object.keys(M);
  let red = 0; const bad = [];
  fs.mkdirSync(path.join(HERE, '.tmp'), { recursive: true });       // 新开的工作树里还没有 .tmp（12/16 Astra 审）
  for (const name of names) {
    const [file, from, to] = M[name] || []; if (!file) { bad.push(name + '（没有这个改坏版）'); continue; }
    const dir = fs.mkdtempSync(path.join(HERE, '.tmp', 'works-remote-mut-'));
    for (const f of fs.readdirSync(SRC)) if (/\.(mjs|html|json)$/.test(f)) fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
    const fromS = from.replace(/\\n/g, '\n'), toS = to.replace(/\\n/g, '\n');
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    if (src.split(fromS).length !== 2) { bad.push(name + '（原文对不上，没改成）'); fs.rmSync(dir, { recursive: true, force: true }); continue; }
    fs.writeFileSync(path.join(dir, file), src.replace(fromS, toS));
    const r = spawnSync(process.execPath, [new URL(import.meta.url).pathname, dir], { encoding: 'utf8', timeout: 240000 });
    // 只算业务断言的红：测试自己出错（FAIL 测试自己出错）不算检出（12/16 Astra 审：原来测试崩了也记成红了）
    const fails = (r.stdout || '').split('\n').filter((l) => l.startsWith('FAIL') && !l.startsWith('FAIL 测试自己出错'));
    if (r.status !== 0 && fails.length) { red++; console.log(`ok   改坏版 ${name}：红了（${fails.length} 项，第一项：${fails[0].slice(5, 90)}）`); }
    else { bad.push(name); console.log(`FAIL 改坏版 ${name}：没红（rc=${r.status}）`); }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`\n改坏版：${red} / ${names.length} 红了${bad.length ? '；没红或没改成：' + bad.join('、') : ''}`);
  process.exit(bad.length ? 1 : 0);
}
const { allowed } = await import(path.join(SRC, 'remote.mjs'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (c, msg, extra) => { if (c) { pass++; console.log('ok   ' + msg); } else { fail++; console.log('FAIL ' + msg + (extra !== undefined ? ' ← ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 600) : '')); } };

function png(file, w = 64, h = 48, rgb = [10, 125, 125]) {
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb, y * (w * 3 + 1) + 1 + x * 3);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  return file;
}
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };
const ts = (ms) => new Date(ms).toISOString();
const asst = (id, at, text) => JSON.stringify({ type: 'assistant', timestamp: ts(at), message: { id, model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text }] } }) + '\n';
const user = (text, cwd, at) => JSON.stringify({ type: 'user', cwd, timestamp: ts(at), message: { role: 'user', content: text } }) + '\n';

// ── ① 准入表（纯规则）──
{
  const id = '0123456789abcdef0123';
  const YES = [['GET', '/api/usage'], ['GET', '/api/works'], ['POST', '/api/remote/work'], ['GET', '/wk/' + id + '.jpg']];
  const NO = [['POST', '/api/works'], ['GET', '/api/remote/work'], ['POST', '/wk/' + id + '.jpg'], ['HEAD', '/wk/' + id + '.jpg'], ['GET', '/wk/' + id.toUpperCase() + '.jpg'], ['GET', '/wk/' + id.slice(1) + '.jpg'], ['GET', '/wk/' + id + '0.jpg'],
    ['GET', '/wk/' + id + '.png'], ['GET', '/wk/' + id + '.jpg/x'], ['GET', '/wk/x/' + id + '.jpg'], ['GET', '/wk/'], ['GET', '/wk/index.json'], ['GET', '/wk/..%2Findex.json'], ['GET', '/api/works/x'], ['POST', '/api/usage'], ['GET', '/api/usage/'], ['POST', '/api/preview']];
  ok(YES.every(([m, p]) => allowed(m, p) === true), '准入表：GET /api/usage、GET /api/works、POST /api/remote/work、GET /wk/<20 位小写十六进制>.jpg 在', YES.filter(([m, p]) => !allowed(m, p)));
  ok(NO.every(([m, p]) => allowed(m, p) === false), '准入表：换方法、大写、长短不对、换扩展名、多一段、/wk/ 下别的名字、用量换方法或加斜线、本机预览都不在', NO.filter(([m, p]) => allowed(m, p)));
  ok(allowed('GET', '/api/state') && allowed('POST', '/api/remote/preview') && !allowed('GET', '/health'), '准入表：原来的照旧（/api/state、远程预览在，/health 不在）');
}

// ── ② 手搭的主目录（不在 /private/tmp：这里的图算「不会被清掉」）──
fs.mkdirSync(path.join(HERE, '.tmp'), { recursive: true });
const home = fs.realpathSync(fs.mkdtempSync(path.join(HERE, '.tmp', 'works-remote-'))); const data = path.join(home, 'data'); fs.mkdirSync(data, { recursive: true });
const vol = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'works-remote-vol-')));     // /private/var/folders/…：「会被清掉」的位置
const shots = path.join(home, 'Projects/demo/shots');
const s1 = png(path.join(shots, '01-改前.png'), 64, 48, [200, 60, 60]), s2 = png(path.join(shots, '02-改后.png'), 64, 48, [60, 160, 60]), s3 = png(path.join(shots, '03-对照.png'), 64, 48, [60, 60, 200]);
const page = write(path.join(home, 'Projects/demo/mock/方案.html'), '<!doctype html><title>方案</title><p>1');
const scratch = png(path.join(vol, 'scratch-shot.png'), 64, 48, [240, 200, 0]);
const linked = png(path.join(home, 'Projects/logo/logo-a.png'), 48, 48, [0, 0, 0]);
const privB = png(path.join(home, 'Elsewhere/private-b.png'), 44, 44, [3, 2, 1]), linkB = path.join(home, 'Projects/logo/logo-b.png');
fs.symlinkSync(privB, linkB);                                       // 交付时写的就是链接（首次扫描就是链接；12/16 Astra 审 2 的 indexed-link 复现）
const pageT = write(path.join(home, 'Elsewhere/secret-page.html'), '<!doctype html><title>ONLY_IN_TARGET</title><p>x'), pageL = path.join(home, 'Projects/logo/ref-page.html');
fs.symlinkSync(pageT, pageL);                                       // 交付写的是指到网页的链接，标题只在目标里（12/16 Astra 复审第 7 条）
const outside = png(path.join(home, 'Elsewhere/outside.png'), 40, 40, [1, 2, 3]);
const secret = png(path.join(home, '.secret/key.png'), 40, 40, [9, 9, 9]);         // 主目录以下点开头的：扫描本来就不收，下面改索引造一项指过去
const NOW = Date.now(), Y = NOW - 86400000 - 3600000;
const A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const proj = path.join(home, '.claude/projects/-demo');
write(path.join(proj, A + '.jsonl'), user('把作品页的截图给我看看', path.join(home, 'Projects/demo'), Y - 60000) +
  asst('m1', Y, '三张截图在这里\n' + shots + '\n\n【待审阅】看图') +
  asst('m2', NOW - 120000, '比稿和草稿截图\n' + page + '\n' + scratch));
write(path.join(proj, B + '.jsonl'), user('Logo 草图', path.join(home, 'Projects/logo'), NOW - 3600000) + asst('m3', NOW - 1800000, 'Logo 做好了 ' + linked + '\n还有一版 ' + linkB + '\n说明页 ' + pageL));

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const PORT = await freePort(), PPORT = await freePort(), RPORT = await freePort();
const TS = 'ccb-wk.tail1a2b.ts.net', LG = 'khalil@example.com', ORI = 'https://' + TS;
fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ remote: { on: true, hosts: [TS] } }));
const TMUXDIR = fs.mkdtempSync('/tmp/ccb-tmux-'), TSOCK = path.join(TMUXDIR, 'ccboard.sock');
const ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !['TMUX', 'TMUX_PANE', 'CCBOARD_APNS_URL', 'CCBOARD_APNS_KEY_FILE', 'CCBOARD_ACCOUNT', 'CLAUDE_CODE_OAUTH_TOKEN', 'CCBOARD_READONLY'].includes(k))), HOME: home, TMUX_TMPDIR: TMUXDIR, CCBOARD_TMUX_SOCKET: TSOCK };
const LOG = path.join(home, 'server.out'), lfd = fs.openSync(LOG, 'a');
const srv = spawn(process.execPath, [SERVER], { env: { ...ENV, CCBOARD_PORT: String(PORT), CCBOARD_PREVIEW_PORT: String(PPORT), CCBOARD_REMOTE_PORT: String(RPORT), CCBOARD_DATA: data, CCBOARD_WORKS_MS: '1000' }, stdio: ['ignore', lfd, lfd] });
const SRV_PID = srv.pid;
let stopped = false;                                                // 只停一次：finally 停过了，退出时不再按这个 pid 发信号（pid 可能已被别的进程复用；12/16 Astra 审）
const stop = () => { if (stopped) return; stopped = true; if (SRV_PID > 1) try { process.kill(SRV_PID, 'SIGTERM'); } catch {} };
process.on('exit', stop);
const logOf = () => { try { return fs.readFileSync(LOG, 'utf8'); } catch { return ''; } };
const WDIR = path.join(data, 'works');

// 原始请求：拿得到状态码、头、正文字节（fetch 不让设 Host 头）
const rq = (port, method, p, headers = {}, body) => new Promise((resolve) => {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...headers, ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) } }, (rs) => {
    const b = []; rs.on('data', (c) => b.push(c)); rs.on('end', () => { const buf = Buffer.concat(b); let j = null; try { j = JSON.parse(buf.toString('utf8')); } catch {} resolve({ code: rs.statusCode, headers: rs.headers, buf, body: j || {}, text: buf.toString('utf8') }); });
  });
  r.on('error', (e) => resolve({ code: 0, headers: {}, buf: Buffer.alloc(0), body: { error: String(e) }, text: '' })); r.setTimeout(20000, () => r.destroy(new Error('timeout')));
  r.end(data || undefined);
});
const RH = (extra = {}) => ({ host: TS, 'tailscale-user-login': LG, ...extra });
const errOf = (x) => x.code + ' ' + ((x.body && (x.body.why || x.body.reason || x.body.error)) || '');

try {
  let up = false; for (let i = 0; i < 80 && !up; i++) { await sleep(250); try { up = (await rq(PORT, 'GET', '/health')).body.ok === true; } catch {} }
  const K = fs.readFileSync(path.join(data, '.token'), 'utf8').trim();
  ok(up && K, '试验实例起来了（remote 开着）');
  // 配对：本机出码 → 远程换凭证
  const pr = await rq(PORT, 'POST', '/api/remote/pair', { 'x-ccboard': K, origin: 'http://127.0.0.1:' + PORT }, {});
  const code = String((pr.body && pr.body.url) || '').split('#')[1] || '';
  const cl = await rq(RPORT, 'POST', '/api/remote/claim', RH({ origin: ORI }), { code, name: 'iPhone' });
  const CRED = String((cl.body && cl.body.device) || '');
  ok(/^[0-9a-f]{16}\.[A-Za-z0-9_-]{43}$/.test(CRED), '配好一台手机', errOf(cl));
  const rget = (p, cred = CRED, extra = {}) => rq(RPORT, 'GET', p, RH({ ...(cred ? { 'x-ccboard-device': cred } : {}), ...extra }));
  const rpost = (p, body, cred = CRED) => rq(RPORT, 'POST', p, RH({ origin: ORI, ...(cred ? { 'x-ccboard-device': cred } : {}) }), body);
  const local = async () => (await rq(PORT, 'GET', '/api/works', { 'x-ccboard': K })).body;
  const settle = async () => { let r = null; for (let i = 0; i < 200; i++) { try { r = await local(); } catch {} if (r && !r.running && r.scannedAt && !r.pending) break; await sleep(250); } return r; };

  // ── ③ 远程的 /api/works ──
  let L = await settle();
  ok(L && L.works && L.works.length === 3 && !L.error, '本机：扫完，三次交付', L && { n: L.works && L.works.length, error: L.error, pending: L.pending });
  const byN = Object.fromEntries(L.works.flatMap((w) => w.media).map((m) => [m.n, m]));
  let x = await rget('/api/works', '');
  ok(x.code === 401 && x.body.why === 'no device', '远程 /api/works：没带凭证 → 401 no device', errOf(x));
  x = await rget('/api/works', '', { 'x-ccboard': K });
  ok(x.code === 401 && x.body.why === 'no device', '远程 /api/works：只带本机口令 → 401（远程不认口令）', errOf(x));
  x = await rget('/api/works');
  const R = x.body;
  const rMedia = (R.works || []).flatMap((w) => w.media);
  const rText = x.text;
  ok(x.code === 200 && R.works.length === 3 && R.tasks.length === 2 && rMedia.length === L.works.flatMap((w) => w.media).length, '远程 /api/works：带凭证 → 200，交付、任务、作品数和本机一样', errOf(x));
  ok(rMedia.every((m) => !('v' in m)) && !x.text.includes(home) && !x.text.includes(vol) && !x.text.includes('/Users/'), '远程 /api/works：不带本机路径（没有 v，正文里找不到主目录、临时目录）', rMedia.filter((m) => 'v' in m).length + ' 项带 v');
  ok(JSON.stringify(R.works.map((w) => [w.key, w.sid, w.ts, w.head, w.media.map((m) => m.id)])) === JSON.stringify(L.works.map((w) => [w.key, w.sid, w.ts, w.head, w.media.map((m) => m.id)])) && R.tasks.every((t, i) => t.sid === L.tasks[i].sid && t.title === L.tasks[i].title && t.project.name === L.tasks[i].project.name),
    '远程 /api/works：交付的 key / 时间 / 一句话 / 作品 id 顺序、任务名和项目都和本机一样');
  ok(typeof R.scannedAt === 'number' && R.scannedAt === L.scannedAt && 'pending' in R && 'running' in R && 'now' in R, '远程 /api/works：带扫描状态（scannedAt、pending、running、now）');
  x = await rget('/api/works?s=' + R.scannedAt);
  ok(x.code === 200 && x.body.same === true && !('works' in x.body) && !('tasks' in x.body) && x.body.scannedAt === R.scannedAt, '远程 /api/works?s=<没变的 scannedAt> → 只回 same + 状态，不重发整份', Object.keys(x.body));
  x = await rget('/api/works?s=' + (R.scannedAt - 1));
  ok(x.code === 200 && !x.body.same && x.body.works && x.body.works.length === 3, '远程 /api/works?s=<旧的> → 整份');
  x = await rq(PORT, 'GET', '/api/works', { 'x-ccboard': K });
  ok(x.body.works.flatMap((w) => w.media).every((m) => typeof m.v === 'string'), '本机 /api/works：照旧带 v（电脑版不变）');

  // ── ④ /wk/ 缩略图 ──
  const id1 = byN['01-改前.png'].id;
  x = await rget('/wk/' + id1 + '.jpg');
  ok(x.code === 200 && x.headers['content-type'] === 'image/jpeg' && x.headers['x-content-type-options'] === 'nosniff' && x.buf[0] === 0xff && x.buf[1] === 0xd8 && /private/.test(x.headers['cache-control'] || ''), '远程 /wk/：带凭证、不带口令 → 200，真是 JPEG，private + nosniff', errOf(x));
  x = await rget('/wk/' + id1 + '.jpg', '');
  ok(x.code === 401, '远程 /wk/：没带凭证 → 401', errOf(x));
  x = await rget('/wk/' + id1 + '.jpg?k=' + K, '');
  ok(x.code === 401, '远程 /wk/：网址里带本机口令也不认 → 401', errOf(x));
  x = await rget('/wk/' + id1.toUpperCase() + '.jpg');
  ok(x.code === 403 && x.body.error === 'remote: not allowed', '远程 /wk/：大写的名字不在准入表 → 403', errOf(x));
  // 盘上有、索引里没有的缩略图（索引里删掉的旧作品）：本机照发，远程不发
  const orphan = 'f'.repeat(20); fs.copyFileSync(path.join(WDIR, 'thumbs', id1 + '.jpg'), path.join(WDIR, 'thumbs', orphan + '.jpg'));
  x = await rget('/wk/' + orphan + '.jpg');
  const xl = await rq(PORT, 'GET', '/wk/' + orphan + '.jpg?k=' + K);
  ok(x.code === 404 && xl.code === 200, '/wk/：盘上有、作品索引里没有的缩略图 → 远程 404，本机照旧 200', [x.code, xl.code]);
  x = await rq(PORT, 'GET', '/wk/' + id1 + '.jpg');
  ok(x.code === 403, '本机 /wk/：照旧要口令（没带 → 403）', errOf(x));

  // ── 交付里写的就是链接（12/16 Astra 审 2）：首次扫描时 logo-b.png 已经是指到 Elsewhere/private-b.png 的链接，索引里只存了真身 ──
  const lB = byN['private-b.png'], idB = lB && lB.id;
  ok(lB && lB.ln === true && lB.t === true && !byN['logo-a.png'].ln && !byN['logo-a.png'].uv, '（本机）首次扫描就是链接的那项：标 ln，本机照常有缩略图；直接写的 logo-a 不标', lB);
  x = await rpost('/api/remote/work', { id: idB });
  ok(x.code === 404 && x.body.reason === 'not-in-works' && /链接/.test(x.body.error) && !x.body.url, '远程 /api/remote/work：交付时写的就是链接 → 不给原件（同远程预览「写的就是链接」）', errOf(x));
  x = await rpost('/api/remote/work', { ids: [id1, idB] });
  ok(x.code === 200 && x.body.items.length === 1 && x.body.skipped === 1 && x.body.items[0].id === id1, '一组里混了它：只给另一张', x.body);
  x = await rget('/wk/' + idB + '.jpg');
  const xlB = await rq(PORT, 'GET', '/wk/' + idB + '.jpg?k=' + K);
  ok(x.code === 404 && xlB.code === 200, '/wk/：它的缩略图远程 404，本机照旧 200', [x.code, xlB.code]);
  ok(rMedia.find((m) => m.id === idB).t === false && rMedia.find((m) => m.id === id1).t === true, '远程 /api/works：它写 t: false（手机不去要缩略图），别的照旧', rMedia.find((m) => m.id === idB));
  // 不给看的那几项，名字和网页标题也不给链接指去的目标那份（12/16 Astra 复审第 7 条：原来 /api/works 照发目标文件名和网页标题）
  const lP = byN['secret-page.html'], rP = lP && rMedia.find((m) => m.id === lP.id), rB = rMedia.find((m) => m.id === idB);
  ok(lP && lP.ln === true && lP.ti === 'ONLY_IN_TARGET', '（本机）写的是指到网页的链接：标 ln，本机照旧带目标的名字和网页标题', lP);
  ok(rP && rP.t === false && rP.n === 'ref-page.html' && !('ti' in rP) && !('wn' in rP) && rB.n === 'logo-b.png' && !('ti' in rB) && !('wn' in rB), '远程 /api/works：链接的那几项名字用交付里写的（ref-page.html、logo-b.png），不带网页标题', [rP, rB]);
  ok(!/ONLY_IN_TARGET|secret-page|private-b/.test(rText), '远程 /api/works：整份正文里找不到目标的网页标题和文件名', (rText.match(/.{0,60}(ONLY_IN_TARGET|secret-page|private-b).{0,20}/) || [''])[0]);
  const rPlain = rMedia.find((m) => m.id === byN['方案.html'].id);
  ok(rPlain && rPlain.n === '方案.html' && rPlain.ti === '方案' && !rPlain.ln && !('wn' in rPlain), '对照：能看的网页照旧带名字和标题', rPlain);

  // ── ⑤ /api/remote/work ──
  x = await rpost('/api/remote/work', { id: id1 });
  const u1 = x.body.url || '';
  ok(x.code === 200 && x.body.ok && x.body.kind === 'image' && x.body.name === '01-改前.png' && /^\/rp\/[0-9a-f]{32}\/[^/]+$/.test(u1), '远程 /api/remote/work {id}：一张图 → ok、image、原名、/rp/<钥匙>/<名字>', x.body);
  let g = await rget(u1, '');
  // 这个底的原图应答不带 x-file-version（7ad13ff 不在这一车），v 对不对拿这个文件现在的 stat 自己算一遍来比
  const verOf = (f) => { const s = fs.statSync(f, { bigint: true }); return crypto.createHash('sha256').update([s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':')).digest('hex').slice(0, 16); };
  ok(x.body.v === verOf(s1) && !('x-file-version' in g.headers), '远程 /api/remote/work {id}：带 v，是这一份内容的版本；原图的应答头照旧（12/22）', [x.body.v, verOf(s1), Object.keys(g.headers)]);
  ok(g.code === 200 && Buffer.compare(g.buf, fs.readFileSync(s1)) === 0 && /sandbox/.test(g.headers['content-security-policy'] || ''), '钥匙网址取到的就是这个文件的字节（套 CSP 沙盒，和远程预览一样）', g.code);
  g = await rq(PORT, 'GET', u1, {});
  ok(g.code !== 200, '钥匙网址在本机端口不给', g.code);
  x = await rpost('/api/remote/work', { id: id1 }, '');
  ok(x.code === 401, '远程 /api/remote/work：没带凭证 → 401', errOf(x));
  x = await rq(RPORT, 'POST', '/api/remote/work', RH({ 'x-ccboard-device': CRED }), { id: id1 });
  ok(x.code === 403 && x.body.error === 'no origin', '远程 /api/remote/work：POST 不带 Origin → 403', errOf(x));
  x = await rq(PORT, 'POST', '/api/remote/work', { 'x-ccboard': K, origin: 'http://127.0.0.1:' + PORT }, { id: id1 });
  ok(x.code === 403 && x.body.ok === false, '本机端口 /api/remote/work → 403（只给手机远程用）', errOf(x));
  const ids = ['01-改前.png', '02-改后.png', '03-对照.png'].map((n) => byN[n].id);
  x = await rpost('/api/remote/work', { ids });
  ok(x.code === 200 && x.body.ok && x.body.kind === 'gallery' && x.body.items.length === 3 && x.body.skipped === 0 && x.body.items.map((i) => i.id).join() === ids.join() && x.body.items.every((i) => i.kind === 'image' && /^\/rp\/[0-9a-f]{32}\//.test(i.url)), '远程 /api/remote/work {ids}：一组 → gallery，按给的顺序，每项带 id / 名字 / 钥匙网址', x.body);
  { const vs = (x.body.items || []).map((i, k) => [i.v, verOf([s1, s2, s3][k])]); ok(vs.length === 3 && vs.every(([a, b]) => a && a === b), '一组：每一项都带 v，是各自那一份内容的版本（12/22）', vs); }
  x = await rpost('/api/remote/work', { id: byN['方案.html'].id });
  g = x.body.url ? await rget(x.body.url, '') : { code: 0, text: '' };
  ok(x.code === 200 && x.body.kind === 'page' && g.code === 200 && g.text.includes('<title>方案</title>'), '网页作品 → kind page，钥匙网址给的是这一页', x.body);
  const bad = await Promise.all([{ id: 'x' }, { id: id1.toUpperCase() }, { ids: [] }, { ids: 'abc' }, { ids: Array.from({ length: 61 }, (_, i) => String(i).padStart(20, '0')) }, { ids: [id1, 5] }, {}].map((b) => rpost('/api/remote/work', b)));
  ok(bad.every((y) => y.code === 400 && y.body.reason === 'bad'), '远程 /api/remote/work：编号写法不对、空、不是列表、超过 60 个、混了数字、什么都没给 → 400', bad.map(errOf));
  x = await rpost('/api/remote/work', { id: '0'.repeat(20) });
  ok(x.code === 404 && x.body.reason === 'not-in-works', '远程 /api/remote/work：写法对、作品索引里没有的 id → 404 not-in-works', errOf(x));
  x = await rpost('/api/remote/work', { ids: [id1, '0'.repeat(20)] });
  ok(x.code === 200 && x.body.items.length === 1 && x.body.skipped === 1 && x.body.total === 1, '一组里混一个没有的：给能给的，skipped 记 1，total 只算能给的（同远程预览，手机不重复算）', x.body);

  // ── ⑥ 原件变化：被删的、scratchpad 的被清掉、换成链接 ──
  fs.rmSync(scratch); fs.rmSync(s3);
  fs.rmSync(linked); fs.symlinkSync(outside, linked);            // 原件被换成指到别处的链接
  await sleep(1200); await local(); L = await settle(); await sleep(200);
  const all = Object.fromEntries((await local()).works.flatMap((w) => w.media).map((m) => [m.n, m]));
  ok(all['scratch-shot.png'].kept === true && all['03-对照.png'].v === null, '（本机）scratchpad 的看留的那份、03 被删了', [all['scratch-shot.png'], all['03-对照.png']]);
  x = await rget('/api/works');
  const rAll = Object.fromEntries(x.body.works.flatMap((w) => w.media).map((m) => [m.n, m]));
  ok(rAll['03-对照.png'].gone === true && !rAll['01-改前.png'].gone && rAll['scratch-shot.png'].kept === true && !rAll['scratch-shot.png'].gone, '远程 /api/works：原件没了写 gone、留了副本的写 kept 不写 gone', [rAll['03-对照.png'], rAll['scratch-shot.png']]);
  x = await rpost('/api/remote/work', { id: all['03-对照.png'].id });
  ok(x.code === 404 && x.body.reason === 'missing' && x.body.error === '原件不在了', '原件没了又没留 → 404 missing「原件不在了」', errOf(x));
  x = await rpost('/api/remote/work', { id: all['scratch-shot.png'].id });
  g = x.body.url ? await rget(x.body.url, '') : { code: 0, buf: Buffer.alloc(0) };
  ok(x.code === 200 && x.body.kind === 'image' && x.body.name === 'scratch-shot.png' && g.code === 200 && g.buf[0] === 0x89, 'scratchpad 原件没了：给留的那份（原名），取得到', x.body);
  x = await rpost('/api/remote/work', { id: all['logo-a.png'].id });
  ok(x.code === 404 && x.body.reason === 'not-in-works' && /链接/.test(x.body.error), '原件被换成指到别处的链接 → 不给（和远程预览一样）', errOf(x));
  x = await rpost('/api/remote/work', { ids: [all['03-对照.png'].id, all['logo-a.png'].id, all['02-改后.png'].id] });
  ok(x.code === 200 && x.body.items.length === 1 && x.body.skipped === 2 && x.body.total === 1 && x.body.items[0].name === '02-改后.png', '一组里有没了的、是链接的：只给还能给的那张', x.body);

  // ── ⑦ 索引被改（扫描本来不会这样写，这里确认服务这一侧自己也拦）──
  const idxF = path.join(WDIR, 'index.json'), idx = JSON.parse(fs.readFileSync(idxF, 'utf8'));
  const keyA = Object.keys(idx.works).find((k) => idx.works[k].media.some((m) => m.p === s2));
  const it2 = idx.works[keyA].media.find((m) => m.p === s2);
  it2.p = secret; it2.o = 1;                                     // 指到主目录以下点开头的文件（真有这个文件）
  const itS = Object.values(idx.works).flatMap((w) => w.media).find((m) => m.kp);
  const kpWas = itS.kp; itS.kp = '../../../Elsewhere/outside.png';   // 留的副本指到 keep 外面（keep 在 <主目录>/data/works/keep，上三层是主目录；那里真有这个文件）
  const it1 = idx.works[keyA].media.find((m) => m.p === s1);
  const dirPng = path.join(home, 'Projects/demo/shots/folder.png'); fs.mkdirSync(dirPng, { recursive: true });
  it1.p = dirPng; it1.o = 1;                                     // 名字像图、其实是文件夹
  // 12/16 Opus 审 S4：类型、扫完后被删、keep 旁边同名前缀的文件夹，这三条规则原来没有测试
  const allM = Object.values(idx.works).flatMap((w) => w.media);
  const itT = allM.find((m) => m.p === s3);
  const notes = write(path.join(home, 'Projects/demo/notes.txt'), '只是一段字');
  itT.p = notes; itT.o = 1;                                       // 指到一个真有的 .txt（不是图 / 视频 / 网页）
  const itG = allM.find((m) => m.p === linked);
  itG.p = path.join(home, 'Projects/demo/shots/扫完以后删了.png'); itG.o = 1;   // 索引说原件在，其实扫完以后被删了
  const itK = allM.find((m) => m.p === page);
  png(path.join(WDIR, 'keep-x', 'sneak.png'), 30, 30, [7, 7, 7]);
  itK.o = 0; itK.kp = '../keep-x/sneak.png';                      // 留的副本指到 keep 旁边的 keep-x（前缀一样，不在 keep 里面）
  // 12/16 Astra 审 1、3：另加几项假的（id 是编的，扫描不会收这些）
  const fake = (id, p, extra = {}) => { const m = { id, k: 'image', n: path.basename(extra.kp || p), p, sz: 10, mt: NOW, o: 1, lk: 0, ...extra }; idx.works[keyA].media.push(m); return m; };
  png(path.join(home, 'Projects/real-dir/pic.png'), 30, 30, [5, 5, 5]); fs.symlinkSync(path.join(home, 'Projects/real-dir'), path.join(home, 'Projects/via-link'));
  const itP = fake('1a'.repeat(10), path.join(home, 'Projects/via-link/pic.png'));      // 扫描收的时候是真身，后来上级目录换成了指到别处的链接（最后一级不是链接）
  const gone = path.join(home, 'Projects/demo/早没了.png');
  const idOK = '2b'.repeat(10), idOther = '4d'.repeat(10), idDot = '5e'.repeat(10);
  png(path.join(WDIR, 'keep', idOK, 'ok.png'), 30, 30, [6, 6, 6]); png(path.join(WDIR, 'keep', idOther, 'x.png'), 30, 30, [6, 6, 7]); png(path.join(WDIR, 'keep', idDot, '.x.png'), 30, 30, [6, 7, 7]);
  const itOK = fake(idOK, gone, { o: 0, kp: idOK + '/ok.png' });               // 正常的留的副本（对照：这个要给）
  const itO = fake('3c'.repeat(10), gone, { o: 0, kp: idOther + '/x.png' });  // 留的副本在 keep 里、但是别的作品 id 的文件夹
  const itD = fake(idDot, gone, { o: 0, kp: idDot + '/.x.png' });              // 留的副本名字点开头
  const oldP = png(path.join(home, 'Projects/demo/old-index.png'), 30, 30, [8, 8, 8]), idU = '6f'.repeat(10);
  const itU = fake(idU, oldP, { lk: undefined });                              // 旧版索引收的（没有 lk，核不了当时写的是不是链接；文件本身好好的）
  fs.copyFileSync(path.join(WDIR, 'thumbs', id1 + '.jpg'), path.join(WDIR, 'thumbs', idU + '.jpg'));
  const oldPg = write(path.join(home, 'Projects/demo/old-target.html'), '<title>OLD_ONLY_TITLE</title>'), idUP = '7a'.repeat(10);
  fake(idUP, oldPg, { k: 'page', lk: undefined, ti: 'OLD_ONLY_TITLE' });     // 旧版索引收的网页（没有 lk，也没有 wn：名字和标题是当时解析到的那份，交付里写的是什么已经不知道）
  const nvP = png(path.join(home, 'Projects/demo/restored.png'), 30, 30, [8, 9, 8]), idNV = '8c'.repeat(10);
  fake(idNV, nvP, { lk: 0, nv: 1 });                                         // 证明不了是新交付的（12/16 方案甲：记录被改写、换过文件以后才收进来）：直接写的、文件好好的
  fs.copyFileSync(path.join(WDIR, 'thumbs', id1 + '.jpg'), path.join(WDIR, 'thumbs', idNV + '.jpg'));
  fs.writeFileSync(idxF, JSON.stringify(idx));
  await sleep(10500);                                            // 拼好的样子缓存 10 秒
  x = await rpost('/api/remote/work', { id: it1.id });
  ok(x.code === 200 && x.body.ok === false && x.body.reason === 'no-preview' && !x.body.url, '索引里的原件其实是文件夹（名字像图）→ 不发钥匙（no-preview）', errOf(x));
  x = await rpost('/api/remote/work', { id: it2.id });
  ok(x.code === 404 && x.body.reason === 'not-in-works' && /点开头/.test(x.body.error), '索引里的原件在主目录以下点开头的文件夹里 → 不给', errOf(x));
  x = await rpost('/api/remote/work', { id: itS.id });
  ok(x.code === 404 && x.body.reason === 'not-in-works', '索引里留的副本指到 works/keep 外面 → 不给', errOf(x) + ' kp ' + kpWas);
  x = await rpost('/api/remote/work', { id: itT.id });
  ok(x.code === 200 && x.body.ok === false && x.body.reason === 'no-preview' && !x.body.url, '索引里的原件是 .txt（不是图 / 视频 / 网页）→ 不发钥匙（no-preview）', errOf(x));
  x = await rpost('/api/remote/work', { id: itG.id });
  ok(x.code === 404 && x.body.reason === 'missing', '索引说原件在、其实扫完被删了 → 404 missing', errOf(x));
  x = await rpost('/api/remote/work', { id: itK.id });
  ok(x.code === 404 && x.body.reason === 'not-in-works', '留的副本指到 keep 旁边的 keep-x（前缀一样）→ 不给', errOf(x));
  x = await rpost('/api/remote/work', { ids: [itT.id, itG.id, itK.id] });
  ok(x.code === 200 && x.body.items.length === 0 && x.body.skipped === 3 && x.body.total === 0, '这三个放进一组问：一个都不给、照样 200（手机全部分享按一组问）', x.body);
  x = await rpost('/api/remote/work', { id: itP.id });
  ok(x.code === 404 && x.body.reason === 'not-in-works' && /链接/.test(x.body.error), '原件上级目录后来换成了链接（最后一级不是链接）→ 不给（Astra 审 1）', errOf(x));
  x = await rpost('/api/remote/work', { id: itOK.id });
  g = x.body.url ? await rget(x.body.url, '') : { code: 0, buf: Buffer.alloc(0) };
  ok(x.code === 200 && x.body.ok && x.body.name === 'ok.png' && g.code === 200 && g.buf[0] === 0x89, '对照：keep/<自己的 id>/ok.png 照给', errOf(x));
  x = await rpost('/api/remote/work', { id: itO.id });
  ok(x.code === 404 && x.body.reason === 'not-in-works', '留的副本在 keep 里、可是别的作品 id 的文件夹 → 不给（Astra 审 3）', errOf(x));
  x = await rpost('/api/remote/work', { id: itD.id });
  ok(x.code === 404 && x.body.reason === 'not-in-works', '留的副本名字点开头 → 不给（Astra 审 3：留的副本原来不查点开头）', errOf(x));
  x = await rpost('/api/remote/work', { id: itU.id });
  const xU = await rget('/wk/' + idU + '.jpg'), xlU = await rq(PORT, 'GET', '/wk/' + idU + '.jpg?k=' + K);
  ok(x.code === 404 && x.body.reason === 'not-in-works' && /旧版/.test(x.body.error) && xU.code === 404 && xlU.code === 200, '旧版索引收的（没有 lk）→ 原件、缩略图手机都不给（本机缩略图照旧）', [errOf(x), xU.code, xlU.code]);
  x = await rget('/api/works');
  const rUP = x.body.works && x.body.works.flatMap((w) => w.media).find((m) => m.id === idUP), lUP = (await local()).works.flatMap((w) => w.media).find((m) => m.id === idUP);
  ok(rUP && rUP.uv === true && rUP.t === false && rUP.n === '' && !('ti' in rUP) && !/OLD_ONLY_TITLE|old-target/.test(x.text) && lUP && lUP.ti === 'OLD_ONLY_TITLE' && lUP.n === 'old-target.html',
    '旧版索引收的、没核过的网页（uv）：远程 /api/works 不带标题，名字给空（不知道交付里写的是什么）；本机照旧', [rUP, lUP && lUP.n]);
  x = await rpost('/api/remote/work', { id: idNV });
  const xN = await rget('/wk/' + idNV + '.jpg'), xlN = await rq(PORT, 'GET', '/wk/' + idNV + '.jpg?k=' + K);
  const rN = ((await rget('/api/works')).body.works || []).flatMap((w) => w.media).find((m) => m.id === idNV), lN = (await local()).works.flatMap((w) => w.media).find((m) => m.id === idNV);
  ok(x.code === 404 && x.body.reason === 'not-in-works' && /没法确认是新交付/.test(x.body.error) && !x.body.url && xN.code === 404 && xlN.code === 200 && rN && rN.uv === true && rN.t === false && lN && lN.v === nvP,
    '证明不了是新交付的（nv：直接写的、文件好好的，记录被改写以后才收进来）→ 原件、缩略图手机都不给，/api/works 写 uv、t: false；本机照旧能看（12/16 方案甲）', [errOf(x), xN.code, xlN.code, rN, lN && lN.v]);
  const KD = path.join(WDIR, 'keep'), KR = path.join(WDIR, 'keep-moved');
  fs.renameSync(KD, KR); fs.symlinkSync(KR, KD);                    // keep 本身被换成指到别处的链接（里面的东西一样）
  try { x = await rpost('/api/remote/work', { id: itOK.id }); } finally { fs.unlinkSync(KD); fs.renameSync(KR, KD); }
  ok(x.code === 404 && x.body.reason === 'not-in-works', 'keep 本身换成了链接 → 刚才给的那份也不给了（Astra 审 3）', errOf(x));
  const TF = path.join(WDIR, 'thumbs', id1 + '.jpg');
  x = await rget('/wk/' + id1 + '.jpg');
  const thumbWas = x.code;
  fs.rmSync(TF); fs.symlinkSync(outside, TF);                       // 缩略图被换成指到别处的链接
  x = await rget('/wk/' + id1 + '.jpg');
  ok(thumbWas === 200 && x.code === 404, '缩略图换成了链接 → 手机拿不到（换之前 200；Astra 审 2）', [thumbWas, x.code]);
  const lg = logOf();
  ok(/remote \S+ rwork [0-9a-f]{16} ok image 01-改前\.png/.test(lg) && /rwork [0-9a-f]{16} deny missing/.test(lg) && /rwork [0-9a-f]{16} ok many 1 skip /.test(lg), '日志：rwork 记设备号、结果和文件名（不记路径）', lg.split('\n').filter((l) => l.includes('rwork')).slice(0, 6));
  ok(!lg.split('\n').filter((l) => /rwork|deny wk/.test(l)).some((l) => l.includes(home) || l.includes(vol)), '日志：rwork / wk 这几行不带本机路径');

  // ── 任务所属项目（12/16 Astra 三轮复审第 3 条）：会话不在墙上、也没归档时按收进来的作品认项目，ln 那几项拿的是链接指去的目标，手机那份的项目
  //    原来会带出目标的文件名（目标直接在 Projects 下）或项目文件夹名（目标在项目文件夹里）。手机那份只拿直接写的那几项认，本机照旧。
  //    目标放在系统临时目录下另搭的 Projects 里：测试仓库放在 ~/Projects 下时，主目录的路径本身就带一段 Projects/<仓库>，会和目标打平 ──
  {
    const VP = (p) => path.join(vol, 'Projects', p), art = (p) => path.join(vol, 'art', p);
    const tFile = write(VP('PTARGET_FILE.html'), '<!doctype html><title>PT_TITLE</title><p>t'), tNest = write(VP('NESTED_TARGET_DIR/page.html'), '<!doctype html><title>NT_TITLE</title><p>n');
    const tHid = write(VP('HIDDEN_E_DIR/x.html'), '<!doctype html><title>HE_TITLE</title><p>e'), shownP = png(VP('SHOWN_DIR/pic.png'), 40, 40, [4, 5, 6]);
    fs.mkdirSync(art(''), { recursive: true });
    fs.symlinkSync(tFile, art('ref-c.html')); fs.symlinkSync(tNest, art('ref-d.html')); fs.symlinkSync(tHid, art('ref-e.html'));
    const C = 'cccccccc-3333-4333-8333-cccccccccccc', D = 'dddddddd-4444-4444-8444-dddddddddddd', E = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee';
    write(path.join(proj, C + '.jsonl'), asst('m4', NOW - 60000, '说明页 ' + art('ref-c.html')));                       // 目标直接在 Projects 下
    write(path.join(proj, D + '.jsonl'), asst('m5', NOW - 50000, '说明页 ' + art('ref-d.html')));                       // 目标在项目文件夹里
    write(path.join(proj, E + '.jsonl'), asst('m6', NOW - 40000, '截图 ' + shownP + '\n说明页 ' + art('ref-e.html')));  // 对照：同一个任务里还有直接写的
    await sleep(1200); await local(); await settle(); await sleep(200);
    const LL = await local(), lt = (sid) => ((LL && LL.tasks) || []).find((t) => t.sid === sid);
    x = await rget('/api/works');
    const rt = (sid) => ((x.body && x.body.tasks) || []).find((t) => t.sid === sid);
    ok(lt(C) && lt(C).project.name === 'PTARGET_FILE.html' && lt(D) && lt(D).project.name === 'NESTED_TARGET_DIR',
      '（本机）只交付了链接的任务：项目照旧按目标认（目标直接在 Projects 下 → 目标文件名；在项目文件夹里 → 那个文件夹名）', [lt(C) && lt(C).project, lt(D) && lt(D).project]);
    ok(x.code === 200 && rt(C) && rt(C).project.key === 'other' && rt(D) && rt(D).project.key === 'other',
      '远程 /api/works：只交付了链接的任务，项目不按目标认（没有别的证据 → 其他）', [errOf(x), rt(C) && rt(C).project, rt(D) && rt(D).project]);
    ok(rt(E) && rt(E).project.name === 'SHOWN_DIR', '远程 /api/works：同一个任务里直接写的那张照旧当证据', rt(E) && rt(E).project);
    ok(x.code === 200 && !/PTARGET_FILE|NESTED_TARGET_DIR|HIDDEN_E_DIR|PT_TITLE|NT_TITLE|HE_TITLE/i.test(x.text),
      '远程 /api/works：整份正文里找不到链接目标的文件名、项目文件夹名和网页标题', (x.text.match(/.{0,60}(PTARGET_FILE|NESTED_TARGET_DIR|HIDDEN_E_DIR|PT_TITLE|NT_TITLE|HE_TITLE).{0,20}/i) || [''])[0]);
    ok(rt(C) && ((x.body && x.body.tasks) || []).every((t) => !('rproject' in t)), '远程 /api/works：不带 rproject 这一栏', rt(C));
  }
} catch (e) {
  fail++; console.log('FAIL 测试自己出错：' + (e && e.stack || e));
} finally {
  stop();
  for (let i = 0; i < 40; i++) { try { process.kill(SRV_PID, 0); await sleep(100); } catch { break; } }
  try { fs.rmSync(vol, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(TMUXDIR, { recursive: true, force: true }); } catch {}
  if (!fail) try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
}
console.log(`\n结果：${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
