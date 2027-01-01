/**
 * [INPUT]: 依赖 ../server.mjs（真起一个只读试验实例，CCBOARD_WORKS_MS=1 让每次问都重扫）、../remote.mjs 的 allowed()、./browser.mjs 的静音无头 Chromium。
 *          主目录换成 test/.tmp 下手搭的（里面放对话记录、图、比稿网页、视频），另在系统临时目录放一张「scratchpad 里的图」验留一份。图是现画的 PNG，视频用 ffmpeg 现做 1 秒无声的（没有就跳过那几项）。
 * [OUTPUT]: 逐项打印 ok / FAIL / SKIP，退出码 0 = 全过；截图放 .tmp/works-ui/（中 / 英、相册 / 项目 / 任务）。
 * [POS]: test/ 的「作品」端到端测试：顶栏按钮 → GET /api/works（起扫描子进程、做缩略图、留一份）→ 相册按天、看哪种、搜、项目 → 任务 → 每次交付、返回键、
 *        点一张进内置图集并停在点的那张、scratchpad 原件没了看留的那份、原件被删的标「原件不在了」、/wk/ 缩略图的口令和名字规矩、手机远程准入表（12/16 起有 /api/works 和 /wk/，远程那一侧在 works-remote.test.mjs）、
 *        只读实例不写数据目录、英文界面没有漏翻、窄窗口顶栏不溢出、关掉后不再轮询。规则本身（认路径、续读、缩略图预算…）在 works.test.mjs。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/works-ui.test.mjs        （自己起 / 自己停试验实例，只停自己起的那一个进程）。带浏览器，机器上别的窗口也在跑时外面包轻道锁
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net'; import zlib from 'node:zlib'; import crypto from 'node:crypto'; import { spawn, spawnSync } from 'node:child_process';
import { launch, sleep } from './browser.mjs';
import { allowed } from '../remote.mjs';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SERVER = path.resolve(HERE, '../server.mjs');
let pass = 0, fail = 0, skip = 0;
const ok = (c, msg, extra) => { if (c) { pass++; console.log('ok   ' + msg); } else { fail++; console.log('FAIL ' + msg + (extra !== undefined ? ' ← ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 600) : '')); } };
const SKIP = (msg) => { skip++; console.log('SKIP ' + msg); };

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
const FFMPEG = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((p) => fs.existsSync(p));
const ts = (ms) => new Date(ms).toISOString();
const asst = (id, at, text) => JSON.stringify({ type: 'assistant', timestamp: ts(at), message: { id, model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text }] } }) + '\n';
const user = (text, cwd, at) => JSON.stringify({ type: 'user', cwd, timestamp: ts(at), message: { role: 'user', content: text } }) + '\n';

// ── 手搭的主目录（不在 /private/tmp：这里的图算「不会被清掉」）──
fs.mkdirSync(path.join(HERE, '.tmp'), { recursive: true });
const home = fs.realpathSync(fs.mkdtempSync(path.join(HERE, '.tmp', 'works-ui-'))); const data = path.join(home, 'data'); fs.mkdirSync(data, { recursive: true });
const vol = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'works-ui-vol-')));     // /private/var/folders/…：「会被清掉」的位置
const shots = path.join(home, 'Projects/demo/shots');
png(path.join(shots, '01-改前.png'), 64, 48, [200, 60, 60]); png(path.join(shots, '02-改后.png'), 64, 48, [60, 160, 60]); png(path.join(shots, '03-对照.png'), 64, 48, [60, 60, 200]);
const mock = path.join(home, 'Projects/demo/mock'); write(path.join(mock, 'v1.html'), '<!doctype html><title>方案一</title><p>1'); write(path.join(mock, 'v2.html'), '<!doctype html><title>方案二</title><p>2');
const scratch = png(path.join(vol, 'scratch-shot.png'), 64, 48, [240, 200, 0]);
const logo = path.join(home, 'Projects/logo'); png(path.join(logo, 'logo-a.png'), 48, 48, [0, 0, 0]);
let clip = null;
if (FFMPEG) { const f = path.join(logo, 'intro.mp4'); fs.mkdirSync(logo, { recursive: true }); const r = spawnSync(FFMPEG, ['-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=teal:s=64x48:d=1', '-an', '-pix_fmt', 'yuv420p', f], { stdio: 'ignore', timeout: 30000 }); if (r.status === 0) clip = f; }
const NOW = Date.now(), Y = NOW - 86400000 - 3600000;
const A = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', B = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
const proj = path.join(home, '.claude/projects/-demo');
write(path.join(proj, A + '.jsonl'), user('把作品页的截图给我看看', path.join(home, 'Projects/demo'), Y - 60000) +
  asst('m1', Y, '三张截图在这里，改前改后对照\n' + shots + '\n\n【待审阅】看图') +
  asst('m2', NOW - 120000, '比稿两版和草稿截图\n' + mock + '\n' + scratch));
write(path.join(proj, B + '.jsonl'), user('## Logo **草图**', path.join(home, 'Projects/logo'), NOW - 3600000) + JSON.stringify({ type: 'custom-title', customTitle: 'win-79' }) + '\n' +
  asst('m3', NOW - 1800000, 'Logo 做好了 ' + path.join(logo, 'logo-a.png') + (clip ? '\n片头 ' + clip : '')));

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const PORT = await freePort(), PPORT = await freePort(), RPORT = await freePort();
// 可写的试验实例（点开预览是 POST /api/preview，只读实例一律拒）：假主目录让它自认是试验场；tmux 用 /tmp/ccb-tmux-* 下自己的 -S 套接字（不碰线上那台），
// 去掉继承来的 TMUX、账号、推送的环境变量（和 state.test 一样）。CCBOARD_WORKS_MS=4000：问一次扫一次，弹层 3 秒后那一拍不再重扫，轮询能停下
const TMUXDIR = fs.mkdtempSync('/tmp/ccb-tmux-'), TSOCK = path.join(TMUXDIR, 'ccboard.sock');
const ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !['TMUX', 'TMUX_PANE', 'CCBOARD_APNS_URL', 'CCBOARD_APNS_KEY_FILE', 'CCBOARD_ACCOUNT', 'CLAUDE_CODE_OAUTH_TOKEN', 'CCBOARD_READONLY'].includes(k))), HOME: home, TMUX_TMPDIR: TMUXDIR, CCBOARD_TMUX_SOCKET: TSOCK, CCBOARD_REMOTE_PORT: String(RPORT) };
const srv = spawn(process.execPath, [SERVER], { env: { ...ENV, CCBOARD_PORT: String(PORT), CCBOARD_PREVIEW_PORT: String(PPORT), CCBOARD_DATA: data, CCBOARD_WORKS_MS: '4000' }, stdio: ['ignore', 'ignore', 'ignore'] });
const SRV_PID = srv.pid;
const stop = () => { if (SRV_PID > 1) try { process.kill(SRV_PID, 'SIGTERM'); } catch {} };
process.on('exit', stop);
const WDIR = path.join(data, 'works');
let browser = null;
try {
  const tokenFile = path.join(data, '.token'); for (let i = 0; i < 60 && !fs.existsSync(tokenFile); i++) await sleep(250);
  const K = fs.readFileSync(tokenFile, 'utf8').trim(); const base = `http://127.0.0.1:${PORT}`;
  const works = async () => (await fetch(base + '/api/works', { headers: { 'x-ccboard': K } })).json();
  const settle = async () => { let r = null; for (let i = 0; i < 160; i++) { try { r = await works(); } catch {} if (r && !r.running && r.scannedAt) break; await sleep(250); } return r; };

  // ① 接口
  let r = await settle();
  ok(r && r.scannedAt > 0 && !r.running && !r.error && r.pending === 0, '接口：扫描子进程跑完、没报错、缩略图都做完了', r && { scannedAt: r.scannedAt, running: r.running, error: r.error, pending: r.pending });
  ok(r.works.length === 3 && r.works[0].sid === A && r.works[2].sid === A && r.works[1].sid === B, '接口：三次交付，新的在前', r.works.map((w) => [w.sid.slice(0, 4), w.ts]));
  const tA = r.tasks.find((t) => t.sid === A), tB = r.tasks.find((t) => t.sid === B);
  ok(tA && tA.title === '把作品页的截图给我看看' && tA.project.name === 'demo' && tA.works === 2 && tA.n === 3 + 2 + 1 && !tA.live, '任务 A：名字是第一句、项目 demo（开在哪）、2 次交付 6 个', tA);
  ok(tB && tB.title.replace(/[#*]/g, '').replace(/\s+/g, ' ').trim() === 'Logo 草图' && /[#*]/.test(tB.title) && tB.name === 'win-79' && tB.project.name === 'logo', '任务 B：窗口名 win-79 不当任务名，用第一句；窗口名另记；项目 logo', tB);
  const m1 = r.works[2].media, byN = Object.fromEntries(r.works.flatMap((w) => w.media).map((m) => [m.n, m]));
  ok(m1.length === 3 && m1.every((m) => m.k === 'image' && m.t && m.v && m.v.startsWith(shots)) && r.works[2].head === '三张截图在这里，改前改后对照', '第一次交付：文件夹摊开 3 张、都有缩略图、看原件、说明去掉了路径和状态行', r.works[2]);
  ok(byN['v1.html'] && byN['v1.html'].k === 'page' && byN['v1.html'].ti === '方案一' && !byN['v1.html'].t, '比稿网页：认成网页、带标题、不做缩略图', byN['v1.html']);
  ok(byN['scratch-shot.png'] && byN['scratch-shot.png'].t && byN['scratch-shot.png'].v === scratch && fs.readdirSync(path.join(WDIR, 'keep')).length === 1, 'scratchpad 里的图：认得（裸写的 /private/var 路径）、有缩略图、留了一份', byN['scratch-shot.png']);
  if (clip) ok(byN['intro.mp4'] && byN['intro.mp4'].k === 'video' && byN['intro.mp4'].t, '视频：取了一帧当缩略图', byN['intro.mp4']); else SKIP('视频缩略图（没有 ffmpeg）');
  ok(fs.existsSync(path.join(WDIR, 'index.json')) && fs.existsSync(path.join(WDIR, 'thumbs')), '可写实例：索引和缩略图在数据目录的 works/ 下');

  // /wk/ 缩略图
  const id = m1[0].id;
  let x = await fetch(`${base}/wk/${id}.jpg?k=${K}`); const buf = Buffer.from(await x.arrayBuffer());
  ok(x.status === 200 && x.headers.get('content-type') === 'image/jpeg' && x.headers.get('x-content-type-options') === 'nosniff' && buf[0] === 0xff && buf[1] === 0xd8, '/wk/：口令对、名字对 → 200，真是 JPEG', [x.status, x.headers.get('content-type'), buf.subarray(0, 2)]);
  ok((await fetch(`${base}/wk/${id}.jpg`)).status === 403 && (await fetch(`${base}/wk/${id}.jpg?k=nope`)).status === 403, '/wk/：没带口令、口令错 → 403');
  const bad = await Promise.all(['index.json', '..%2Findex.json', '%2E%2E/index.json', id.toUpperCase() + '.jpg', '0'.repeat(20) + '.jpg'].map((n) => fetch(`${base}/wk/${n}?k=${K}`).then((y) => y.status)));
  ok(bad.every((s) => s === 404), '/wk/：别的文件名（index.json、转义的 ..、大写、规矩对但没有的）→ 404', bad);
  ok(allowed('GET', '/api/state') === true && allowed('GET', '/api/works') === true && allowed('GET', '/wk/' + id + '.jpg') === true && allowed('POST', '/wk/' + id + '.jpg') === false && allowed('GET', '/api/usage') === true && allowed('POST', '/api/usage') === false, '手机远程准入表（12/16 起）：/api/works 和 /wk/<编号>.jpg 在（远程那一侧的规矩在 works-remote.test.mjs），GET /api/usage 在，POST /wk/、POST /api/usage 不在');

  // 原件变化：scratchpad 的被清掉 → 看留的那份；不会被清掉的位置的被删 → 只剩缩略图
  fs.rmSync(scratch); fs.rmSync(path.join(shots, '03-对照.png')); png(path.join(shots, '01-改前.png'), 66, 48, [10, 10, 10]);   // 01 交付以后又被改了
  await sleep(4300); await works(); r = await settle(); await sleep(300); r = await works();      // 两次扫描至少隔 4 秒：等过了再问，这一问会重扫
  const all = Object.fromEntries(r.works.flatMap((w) => w.media).map((m) => [m.n, m]));
  ok(all['scratch-shot.png'].kept === true && all['scratch-shot.png'].v && all['scratch-shot.png'].v.startsWith(WDIR), 'scratchpad 原件没了：看留的那份', all['scratch-shot.png']);
  ok(all['03-对照.png'].v === null && all['03-对照.png'].t === true, '原件被删：v 是 null，缩略图还在', all['03-对照.png']);
  ok(all['scratch-shot.png'].v.endsWith('/scratch-shot.png'), '留的那份用原名（图集里看到的是 scratch-shot.png，不是一串编号）', all['scratch-shot.png'].v);
  ok(all['01-改前.png'].ch === true && all['01-改前.png'].v === path.join(shots, '01-改前.png') && !all['01-改前.png'].kept, '原件交付后又改过：能打开现在的（ch），不算「不在了」', all['01-改前.png']);

  // ② 弹层
  browser = await launch(); const out = path.join(HERE, '.tmp/works-ui'); fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
  for (const lang of ['zh', 'en']) {
    const zh = lang === 'zh', tag = zh ? '中文' : '英文';
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } }); const page = await ctx.newPage();
    const reqs = []; page.on('request', (q) => { if (q.url().includes('/api/works')) reqs.push(Date.now()); });
    const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    const pv = []; page.on('response', async (q) => { if (q.url().includes('/api/preview')) { try { pv.push(JSON.stringify(await q.json()).slice(0, 300)); } catch { pv.push('status ' + q.status()); } } });
    await page.goto(`${base}/?k=${K}&lang=${lang}`); await sleep(1000);
    await page.evaluate(() => { localStorage.removeItem('ccb_wtab'); }); await page.reload(); await sleep(900);
    const btn = await page.evaluate(() => { const b = document.querySelector('#worksBtn'); return b && { text: b.textContent, title: b.title, aria: b.getAttribute('aria-label'), w: b.getBoundingClientRect().width }; });
    ok(btn && btn.text === (zh ? '作品' : 'Works') && btn.aria === btn.text && btn.w > 0 && (zh || !/[一-鿿]/.test(btn.title)), `顶栏按钮（${tag}）：「${zh ? '作品' : 'Works'}」、读屏标签同名（窄窗口只剩图标时靠它）、看得见、英文提示没有中文`, btn);
    await page.click('#worksBtn'); await page.waitForSelector('#wBody .wt', { timeout: 20000 }); await sleep(500);
    const q = () => page.evaluate(() => ({
      tiles: [...document.querySelectorAll('#wBody .wt')].map((t) => ({ k: t.dataset.k, img: !!t.querySelector('img'), gone: t.classList.contains('gone'), tip: t.title, badge: t.querySelector('.wk')?.textContent || '' })),
      days: [...document.querySelectorAll('#wBody .wday h2')].map((h) => h.textContent), chips: [...document.querySelectorAll('#wKind button')].map((b) => b.textContent.replace(/\s+/g, ' ').trim()),
      rows: [...document.querySelectorAll('#wBody .wrow')].map((b) => b.querySelector('b').textContent + ' | ' + b.querySelector('.wm span').textContent),
      title: document.querySelector('#wTitle').textContent, back: document.querySelector('#wBack').hidden ? null : document.querySelector('#wBack').textContent,
      kindShown: !document.querySelector('#wKind').hidden, note: document.querySelector('#wNote').textContent,
      tabs: [...document.querySelectorAll('#wTabs button')].map((b) => b.textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')),
    }));
    let s = await q();
    const nAll = 3 + 2 + 1 + 1 + (clip ? 1 : 0);
    ok(s.tiles.length === nAll && s.tabs[0].endsWith('*'), `相册（${tag}）：默认相册标签、${nAll} 个作品`, s.tiles.length);
    ok(JSON.stringify(s.days) === JSON.stringify(zh ? ['今天', '昨天'] : ['Today', 'Yesterday']), `相册（${tag}）：按天分组，今天在前`, s.days);
    ok(s.chips[0] === (zh ? '全部 ' : 'All ') + nAll && s.chips[1] === (zh ? '图 ' : 'Images ') + 5 && s.chips[2] === (zh ? '视频 ' : 'Videos ') + (clip ? 1 : 0) && s.chips[3] === (zh ? '网页 ' : 'Pages ') + 2, `相册（${tag}）：看哪种的格子上带个数`, s.chips);
    const gone = s.tiles.filter((t) => t.gone);
    ok(gone.length === 1 && gone[0].img && gone[0].badge === (zh ? '原件不在了' : 'Original gone'), `相册（${tag}）：原件被删的那张半透明、标「原件不在了」，缩略图照显示`, gone);
    const chg = s.tiles.filter((t) => t.tip.startsWith('01-改前.png'));
    ok(chg.length === 1 && !chg[0].gone && chg[0].badge === (zh ? '改过了' : 'Changed since') && (zh || !/[一-鿿]/.test(chg[0].tip.split(' · ').slice(1).join(' · '))), `相册（${tag}）：交付后又改过的那张标「改过了」、不半透明，悬停说明打开的是现在的样子`, chg);
    ok(s.tiles.filter((t) => t.k === 'page').every((t) => !t.img && /方案/.test(t.tip)), `相册（${tag}）：网页没有缩略图、格子上写网页标题`, s.tiles.filter((t) => t.k === 'page'));
    if (zh) await page.screenshot({ path: path.join(out, '01-相册-中文.png') }); else await page.screenshot({ path: path.join(out, '05-相册-英文.png') });
    // 看哪种
    await page.click('#wKind button[data-k="page"]'); await sleep(250); s = await q();
    ok(s.tiles.length === 2 && s.tiles.every((t) => t.k === 'page'), `相册（${tag}）：只看网页 → 2 个`, s.tiles.map((t) => t.k));
    await page.click('#wKind button[data-k=""]'); await sleep(200);
    // 搜：文件名、交付说明、任务名
    await page.fill('#wQ', 'scratch'); await sleep(250); s = await q();
    ok(s.tiles.length === 1 && s.tiles[0].k === 'image', `搜（${tag}）：文件名 scratch → 1 张`, s.tiles);
    await page.fill('#wQ', 'Logo 草图'); await sleep(250); s = await q();
    ok(s.tiles.length === (clip ? 2 : 1), `搜（${tag}）：任务名「Logo 草图」→ 那个任务的 ${clip ? 2 : 1} 个`, s.tiles.length);
    await page.fill('#wQ', '改前改后'); await sleep(250); s = await q();
    ok(s.tiles.length === 3, `搜（${tag}）：交付说明里的字「改前改后」→ 那次交付的 3 张`, s.tiles.length);
    await page.fill('#wQ', 'zzzz-没有'); await sleep(250);
    ok(await page.evaluate(() => !document.querySelector('#wBody .wt') && !!document.querySelector('#wBody .empty')), `搜（${tag}）：对不上 → 空提示`);
    await page.fill('#wQ', ''); await sleep(200);
    // 项目 → 任务 → 每次交付
    await page.click('#wTabs button[data-t="proj"]'); await sleep(250); s = await q();
    ok(s.rows.length === 2 && s.rows[0].startsWith('demo |') && !s.kindShown, `项目（${tag}）：两个项目、最近的 demo 在前、项目页不显示「看哪种」`, s.rows);
    if (zh) await page.screenshot({ path: path.join(out, '02-项目-中文.png') });
    await page.click('#wBody .wrow[data-proj]'); await sleep(250); s = await q();
    ok(s.title === 'demo' && s.back === '‹ ' + (zh ? '项目' : 'Projects') && s.rows.length === 1 && s.rows[0].startsWith('把作品页的截图给我看看 |'), `项目里（${tag}）：标题是项目名、返回键写「‹ 项目」、列出这个项目的任务`, s);
    await page.click('#wBody .wrow[data-task]'); await sleep(250); s = await q();
    const det = await page.evaluate(() => ({ dels: [...document.querySelectorAll('#wBody .wdel')].map((d) => d.querySelector('p')?.textContent || ''), meta: document.querySelector('#wBody .whead p').textContent, go: !!document.querySelector('[data-wgo]') }));
    ok(s.back === '‹ demo' && det.dels.length === 2 && det.dels[1] === '三张截图在这里，改前改后对照' && /demo/.test(det.meta) && (zh ? /2 次交付 · 6 个/.test(det.meta) : /2 deliveries · 6 items/.test(det.meta)), `任务页（${tag}）：返回键写上一层「‹ demo」、两次交付各带说明、顶上写项目和几次几个`, { back: s.back, det });
    ok(!det.go, `任务页（${tag}）：不在墙上的任务不出「去那个窗口」`);
    // 搜着词进任务页（12/16）：任务凭任务名对上的，交付不能被筛没；搜交付说明里的字，只剩那一次
    await page.fill('#wQ', '给我看看'); await sleep(250);
    const keptN = await page.evaluate(() => document.querySelectorAll('#wBody .wdel').length);
    ok(keptN === 2, `任务页（${tag}）：搜任务名「给我看看」两次交付都在`, keptN);
    await page.fill('#wQ', '改前改后'); await sleep(250);
    const oneN = await page.evaluate(() => document.querySelectorAll('#wBody .wdel').length);
    ok(oneN === 1, `任务页（${tag}）：搜交付说明里的「改前改后」只剩那一次`, oneN);
    await page.fill('#wQ', ''); await sleep(250);
    if (zh) await page.screenshot({ path: path.join(out, '03-任务-中文.png') });
    // 点第二次交付（昨天那次）的第二张 → 内置图集、直接放大到这张
    const tiles2 = await page.$$('#wBody .wdel:nth-of-type(3) .wt');
    const want = await page.evaluate(() => document.querySelectorAll('#wBody .wdel')[1].querySelectorAll('.wt')[1].title);
    await page.evaluate(() => document.querySelectorAll('#wBody .wdel')[1].querySelectorAll('.wt')[1].click());
    await page.waitForSelector('#preview[open] #pGal .lb', { timeout: 10000 }).catch(() => {}); await sleep(400);
    const lb = await page.evaluate(() => ({ open: document.querySelector('#preview').open, cap: document.querySelector('#pGal .lb .lcap')?.textContent || '', img: document.querySelector('#pGal .lb img')?.src || '' }));
    ok(lb.open && lb.cap.includes(want) && lb.cap.includes('/ 2') && /^http:\/\/127\.0\.0\.1:\d+\//.test(lb.img), `点一张（${tag}）：内置图集打开、停在点的那张「${want}」、图集里是这次交付还在的 2 张`, { lb, want, n: tiles2.length, pv });
    if (zh) await page.screenshot({ path: path.join(out, '04-点开放大-中文.png') });
    await page.evaluate(() => document.querySelector('#preview').close()); await sleep(300);
    // 原件不在了的那张：点了只提示
    await page.evaluate(() => document.querySelector('#wBody .wt.gone').click()); await sleep(300);
    const t = await page.evaluate(() => ({ toast: document.querySelector('#toast span').textContent, prev: document.querySelector('#preview').open }));
    ok(!t.prev && (zh ? /原件已经不在了/.test(t.toast) : /original is gone/.test(t.toast)), `点「原件不在了」（${tag}）：不开预览，提示一句`, t);
    // scratchpad 原件没了：看留的那份（第一次交付里的 scratch-shot 只有它一张图 → 单张预览）
    await page.click('#wBack'); await page.click('#wBack'); await page.click('#wTabs button[data-t="album"]'); await page.fill('#wQ', 'scratch'); await sleep(250);
    await page.click('#wBody .wt'); await page.waitForSelector('#preview[open]', { timeout: 10000 }).catch(() => {}); await sleep(500);
    const kp = await page.evaluate(() => ({ open: document.querySelector('#preview').open, dir: document.querySelector('#pDir').textContent, img: document.querySelector('#pImg').hidden ? '' : document.querySelector('#pImg').src }));
    ok(kp.open && /keep/.test(kp.dir) && !!kp.img, `scratchpad 原件没了（${tag}）：点开看的是留的那份（works/keep）`, { kp, pv });
    await page.evaluate(() => document.querySelector('#preview').close()); await page.fill('#wQ', '');
    // 任务标签
    await page.click('#wTabs button[data-t="task"]'); await sleep(250); s = await q();
    ok(s.rows.length === 2 && s.rows[0].startsWith('把作品页的截图给我看看 | demo · ') && s.rows[1].startsWith('Logo 草图 | logo · win-79 · ') && s.rows[1].endsWith(zh ? '1 次交付 · ' + (clip ? 2 : 1) + ' 个' : '1 delivery · ' + (clip ? '2 items' : '1 item')), `任务（${tag}）：最近交付的在前（A 两分钟前），第二行写项目、窗口名、几次几个（英文单复数）`, s.rows);
    if (!zh) {
      const cjk = await page.evaluate(() => { const d = document.querySelector('#worksDlg'); const bits = [...d.querySelectorAll('#wTabs,#wKind,#wNote,#wBack,.dhead h1')].map((e) => e.textContent).concat([d.querySelector('#wQ').placeholder, d.querySelector('#wQ').getAttribute('aria-label'), d.getAttribute('aria-label')], [...d.querySelectorAll('.wrow .wm span')].map((e) => e.textContent.replace(/[^·]*$/, ''))); return bits.filter((b) => /[一-鿿]/.test(b || '')); });
      ok(cjk.length === 0, '英文：界面自己的字（标签、看哪种、底栏、返回键、搜索框、每行的「几次几个」）没有漏翻的中文', cjk);
      await page.screenshot({ path: path.join(out, '06-任务-英文.png') });
    }
    let note = ''; for (let i = 0; i < 30; i++) { note = await page.evaluate(() => document.querySelector('#wNote').textContent); if (/\d/.test(note)) break; await sleep(250); }
    ok(zh ? note.startsWith('3 次交付、' + nAll + ' 个作品 · ') : note.startsWith('3 deliveries, ' + nAll + ' works · '), `底栏（${tag}）：扫完写着几次交付、几个作品、几点更新`, note);
    // 记住标签：重新载入再开，还是任务
    await page.keyboard.press('Escape'); await sleep(300);
    ok(await page.evaluate(() => !document.querySelector('#worksDlg').open), `弹层（${tag}）：Esc 关得掉`);
    const t0 = Date.now(); await sleep(3500); ok(reqs.filter((z) => z > t0).length === 0, `弹层（${tag}）：关掉以后不再请求 /api/works`);
    await page.reload(); await sleep(900); await page.click('#worksBtn'); await page.waitForSelector('#wBody .wrow', { timeout: 20000 }); s = await q();
    ok(s.tabs[2].endsWith('*'), `弹层（${tag}）：重新载入再开，还是上次的「任务」标签`, s.tabs);
    ok(errs.length === 0, `弹层（${tag}）：页面没有未捕获的脚本错误`, errs);
    await ctx.close();
  }
  // 窄窗口：顶栏多了一个按钮，不溢出、「新任务」还在视口里
  // ≤1280 px 只留图标（顶栏本来就挤）；880 px 以上（他的屏按 1920 宽用，半屏 960）试验场这份数据的筛选条一格都不被裁（线上筛选格更多，原来就裁；量的时候把试验场才有的「Ghostty 没连上」提示清掉，线上平时是空的）。≤700 不放按钮，见下面
  for (const w of [800, 880, 960, 1000, 1100, 1280, 1360]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 800 } }); const page = await ctx.newPage();
    await page.goto(`${base}/?k=${K}&lang=zh`); await sleep(1000);
    const m = await page.evaluate(() => { const h = document.querySelector('#hint'); if (h) { h.textContent = ''; h.hidden = true; } const b = document.querySelector('#worksBtn'), bar = document.querySelector('.bar'), nb = document.querySelector('#newBtn'), f = document.querySelector('#filters');
      return { w: b.getBoundingClientRect().width, icon: getComputedStyle(b.querySelector('.wico')).display !== 'none', label: getComputedStyle(b.querySelector('.wlb')).display !== 'none', over: bar.scrollWidth - bar.clientWidth, newIn: nb.getBoundingClientRect().right <= innerWidth, clip: f.scrollWidth - f.clientWidth, tip: b.title }; });
    ok(m.w > 0 && m.over <= 0 && m.newIn && m.tip.length > 0, `窄窗口 ${w}px：作品按钮看得见、有悬停提示、顶栏不溢出、「新任务」在视口内`, m);
    ok(w <= 1280 ? m.icon && !m.label : m.label && !m.icon, `窄窗口 ${w}px：${w <= 1280 ? '只显示图标' : '写字「作品」、不带图标'}`, m);
    if (w >= 880) ok(m.clip <= 0, `窄窗口 ${w}px：顶栏的筛选条一格都没被裁`, m.clip);
    await page.click('#worksBtn'); await page.waitForSelector('#wBody .wt, #wBody .wrow', { timeout: 20000 });
    const o = await page.evaluate(() => { const d = document.querySelector('#worksDlg'); return { open: d.open, over: d.querySelector('.dhead').scrollWidth - d.querySelector('.dhead').clientWidth, docOver: document.documentElement.scrollWidth - innerWidth }; });
    ok(o.open && o.over <= 0 && o.docOver <= 0, `窄窗口 ${w}px：弹层打得开、标题栏不溢出、页面不横向滚`, o);
    if (w === 800 || w === 960) { await sleep(450); await page.screenshot({ path: path.join(out, w === 800 ? '07-窄窗口800.png' : '08-半屏960.png') }); }
    await ctx.close();
  }
  // 作品按钮自己腾位置（12/15；e0 合车时拿 12/07 线上快照量出：半屏 960 封面筛选条多裁 41 px，英文架构 800 顶栏超 39 px）。
  // >700 px 同一页面比两次：现在 vs 改前的样子（藏掉作品按钮、顶栏间距 12、分段左右 10）。剩的位置 = 空白比最窄多的 − 筛选条被裁的 − 顶栏溢出的，现在不比改前少。1360 是写字的那档
  for (const [lang, mode, w] of [['zh', 'flow', 800], ['zh', 'flow', 960], ['zh', 'flow', 1100], ['zh', 'flow', 1280], ['en', 'flow', 960], ['en', 'org', 800], ['zh', 'org', 960], ['zh', 'wall', 1000], ['zh', 'wall', 1360]]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 800 } }); await ctx.addInitScript((md) => { try { localStorage.setItem('ccb_mode', JSON.stringify(md)); } catch (e) {} }, mode); const page = await ctx.newPage();
    await page.goto(`${base}/?k=${K}&lang=${lang}`); await sleep(1000);
    const m = await page.evaluate(() => { const h = document.querySelector('#hint'); if (h) { h.textContent = ''; h.hidden = true; }
      const bar = document.querySelector('.bar'), sp = bar.querySelector('.spacer'), f = document.querySelector('#filters'), b = document.querySelector('#worksBtn');
      const room = () => { const fc = getComputedStyle(f).display === 'none' ? 0 : f.scrollWidth - f.clientWidth; return Math.round((sp.getBoundingClientRect().width - 8 - fc - Math.max(0, bar.scrollWidth - bar.clientWidth)) * 10) / 10; };
      const now = room(), shown = b.getBoundingClientRect().width > 0, chips = f.children.length;
      const st = document.createElement('style'); st.textContent = '#worksBtn{display:none!important} .bar{gap:12px!important} .bar .seg button{padding:0 10px!important}'; document.head.append(st);
      const before = room(); st.remove();
      return { mode: document.body.className, shown, chips, now, before, again: room() }; });
    ok(m.mode.split(' ').includes(mode) && m.shown && m.now >= m.before - 0.5 && m.again === m.now, `作品按钮自己腾位置（${lang} ${mode === 'org' ? '架构' : mode === 'flow' ? '封面' : '墙'} ${w}px）：按钮在，顶栏剩的位置不比改前（没有作品按钮、间距 12、分段左右 10）少`, m);
    await ctx.close();
  }
  // ≤700 px 哪个视图都不放作品按钮（那一档品牌、提示、额度都藏了；多这一个图标，英文墙 700 把「新任务」挤出 30 px、英文架构 560 挤出 4 px）
  for (const [w, mode] of [[700, 'flow'], [700, 'wall'], [560, 'org'], [560, 'flow']]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 800 } }); await ctx.addInitScript((md) => { try { localStorage.setItem('ccb_mode', JSON.stringify(md)); } catch (e) {} }, mode); const page = await ctx.newPage();
    await page.goto(`${base}/?k=${K}&lang=en`); await sleep(1000);
    const m = await page.evaluate(() => { const b = document.querySelector('#worksBtn'); return { mode: document.body.className, w: b.getBoundingClientRect().width, disp: getComputedStyle(b).display }; });
    ok(m.mode.split(' ').includes(mode) && m.w === 0 && m.disp === 'none', `${w}px 英文${mode === 'org' ? '架构' : mode === 'flow' ? '封面' : '墙'}：不放作品按钮`, m);
    await ctx.close();
  }
  // 手机宽度（<560 px）不放「作品」按钮（420 px 架构视图顶栏只剩几 px，多一个图标就把「新任务」挤出视口；照 #useBtn 的写法）。架构、封面各看一次
  for (const mode of ['org', 'flow']) {
    const ctx = await browser.newContext({ viewport: { width: 420, height: 800 } }); await ctx.addInitScript((md) => { try { localStorage.setItem('ccb_mode', JSON.stringify(md)); } catch (e) {} }, mode); const page = await ctx.newPage();
    await page.goto(`${base}/?k=${K}&lang=zh`); await sleep(1000);
    const m = await page.evaluate(() => { const b = document.querySelector('#worksBtn'), bar = document.querySelector('.bar'), nb = document.querySelector('#newBtn');
      return { org: document.body.classList.contains('org'), w: b.getBoundingClientRect().width, disp: getComputedStyle(b).display, over: bar.scrollWidth - bar.clientWidth, newR: Math.round(nb.getBoundingClientRect().right), iw: innerWidth }; });
    ok(m.org === (mode === 'org') && m.w === 0 && m.disp === 'none' && m.over <= 0 && m.newR <= m.iw, `手机宽度 420px（${mode === 'org' ? '架构' : '封面'}）：不放作品按钮、顶栏不溢出、「新任务」在视口内`, m);
    await ctx.close();
  }
  // 只读实例开在有线上索引的数据目录上（就是上面这个可写实例的）：直接读它，自己不扫、不另建临时目录
  {
    const P3 = await freePort(), WDIR3 = path.join(os.tmpdir(), 'ccboard-works-' + crypto.createHash('sha1').update(path.resolve(data)).digest('hex').slice(0, 10));
    const before = fs.statSync(path.join(data, 'works/index.json')).mtimeMs;
    const srv3 = spawn(process.execPath, [SERVER], { env: { ...ENV, CCBOARD_PORT: String(P3), CCBOARD_PREVIEW_PORT: String(await freePort()), CCBOARD_REMOTE_PORT: String(await freePort()), CCBOARD_DATA: data, CCBOARD_READONLY: '1', CCBOARD_WORKS_MS: '1' }, stdio: ['ignore', 'ignore', 'ignore'] }); const S3 = srv3.pid;
    try {
      let r3 = null; for (let i = 0; i < 60; i++) { try { r3 = await (await fetch(`http://127.0.0.1:${P3}/api/works`, { headers: { 'x-ccboard': K } })).json(); } catch {} if (r3 && Array.isArray(r3.works)) break; await sleep(250); }
      await sleep(1500); try { r3 = await (await fetch(`http://127.0.0.1:${P3}/api/works`, { headers: { 'x-ccboard': K } })).json(); } catch {}
      ok(r3 && r3.works.length === 3 && r3.running === false && !fs.existsSync(WDIR3) && fs.statSync(path.join(data, 'works/index.json')).mtimeMs === before, '只读实例 + 有线上索引：直接读线上那份（3 次交付），不起扫描、不建临时目录、线上索引没被动', r3 && { n: r3.works.length, running: r3.running, tmp: fs.existsSync(WDIR3) });
    } finally { if (S3 > 1) try { process.kill(S3, 'SIGTERM'); } catch {} await sleep(400); fs.rmSync(WDIR3, { recursive: true, force: true }); let a3 = true; try { process.kill(S3, 0); } catch { a3 = false; } ok(!a3, '收尾：读线上索引的只读实例也停了'); }
  }

  // 只读实例：不往数据目录写，索引放系统临时目录（拿真实会话预览时用的那种）
  const data2 = path.join(home, 'data-ro'); fs.mkdirSync(data2, { recursive: true }); const P2 = await freePort(), PP2 = await freePort();
  const WDIR2 = path.join(os.tmpdir(), 'ccboard-works-' + crypto.createHash('sha1').update(path.resolve(data2)).digest('hex').slice(0, 10));
  const srv2 = spawn(process.execPath, [SERVER], { env: { ...ENV, CCBOARD_PORT: String(P2), CCBOARD_PREVIEW_PORT: String(PP2), CCBOARD_REMOTE_PORT: String(await freePort()), CCBOARD_DATA: data2, CCBOARD_READONLY: '1' }, stdio: ['ignore', 'ignore', 'ignore'] }); const S2 = srv2.pid;
  try {
    const tf2 = path.join(data2, '.token'); for (let i = 0; i < 60 && !fs.existsSync(tf2); i++) await sleep(250);
    const K2 = fs.readFileSync(tf2, 'utf8').trim(); let r2 = null;
    for (let i = 0; i < 160; i++) { try { r2 = await (await fetch(`http://127.0.0.1:${P2}/api/works`, { headers: { 'x-ccboard': K2 } })).json(); } catch {} if (r2 && !r2.running && r2.scannedAt) break; await sleep(250); }
    ok(r2 && r2.works.length === 3 && !fs.existsSync(path.join(data2, 'works')) && fs.existsSync(path.join(WDIR2, 'index.json')), '只读实例：作品照样出（3 次交付），不写数据目录，索引放在系统临时目录', r2 && r2.works.length);
    ok(fs.readdirSync(path.join(WDIR2, 'keep')).length === 0, '只读实例自己扫时不留副本（--keep-mb 0，不往系统临时目录拷大东西）', fs.readdirSync(path.join(WDIR2, 'keep')));
  } finally {
    if (S2 > 1) try { process.kill(S2, 'SIGTERM'); } catch {} await sleep(400); fs.rmSync(WDIR2, { recursive: true, force: true });
    let a2 = true; try { process.kill(S2, 0); } catch { a2 = false; } ok(!a2, '收尾：只读那个试验实例也停了');
  }
} finally {
  if (browser) await browser.close();
  stop(); await sleep(500);
  let alive = true; try { process.kill(SRV_PID, 0); } catch { alive = false; }
  ok(!alive, '收尾：自己起的试验实例已经停了（只停记下的那个 PID）');
  if (fs.existsSync(TSOCK)) spawnSync('/opt/homebrew/bin/tmux', ['-S', TSOCK, 'kill-server'], { stdio: 'ignore', timeout: 5000 });   // 只关这次自己的套接字上的（多半根本没起）
  fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(vol, { recursive: true, force: true }); fs.rmSync(TMUXDIR, { recursive: true, force: true });
}
console.log(`\n执行 ${pass + fail} 项：${pass} 过，${fail} 不过；跳过 ${skip} 项`); process.exit(fail ? 1 : 0);
