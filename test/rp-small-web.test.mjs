/**
 * [INPUT]: ../server.mjs 可写试验实例（remote 开着）、假主目录里的一段归档对话和现造的 PNG、./browser.mjs 的 launch、playwright-core 的 WebKit（装了才跑）。
 * [OUTPUT]: 逐项打印 ok / FAIL，最后一行「结果：N 过，M 没过」，退出码 0 = 全过。--shots <目录> 另存几张截图给人看。
 * [POS]: test/ 图集用小图的界面端到端（12/22）：远程图集格子只要 ?w=480、不下原图；点开先垫小图、原图到了换上，位置和大小不跳、中间没有空白的一帧；
 *        原图取不到留着小图并说一声；自动刷新换图以后格子还是小图、放大看是原图；本机图集的网址一个字不变。浏览器请求经回环转发（只补 Host 和登录名）。
 * [PROTOCOL]: Update this header on change, then check test/CLAUDE.md
 */
// 用法：node test/rp-small-web.test.mjs [源码目录] [--shots <目录>]      E=chromium,webkit 选引擎（默认两个都跑，WebKit 没装就跳过并说明）。无头浏览器是重活，外面包重活锁
import fs from 'node:fs'; import path from 'node:path'; import net from 'node:net'; import http from 'node:http'; import zlib from 'node:zlib'; import { spawn, spawnSync } from 'node:child_process';
import { launch, sleep } from './browser.mjs';
const HERE = path.dirname(new URL(import.meta.url).pathname), argv = process.argv.slice(2);
const SHOTS = argv.includes('--shots') ? argv.splice(argv.indexOf('--shots'), 2)[1] : '', SRC = path.resolve(argv[0] || path.join(HERE, '..'));
let pass = 0, fail = 0;
const ok = (c, msg, extra) => { if (c) { pass++; console.log('ok   ' + msg); } else { fail++; console.log('FAIL ' + msg + (extra !== undefined ? ' ← ' + JSON.stringify(extra).slice(0, 500) : '')); } };
const until = async (fn, ms = 10000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await fn()) return true; await sleep(30); } return false; };
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

// ── 假主目录：一个文件夹，三张大图（横、竖、比舞台小的）和一张不做小图的小图 ──
const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t, 'latin1'), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
// 四个角四种颜色、中间一块白：看得出歪没歪、糊没糊
const png = (w, h, base) => { const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * (w * 3 + 1) + 1 + x * 3, mid = Math.abs(x - w / 2) < w / 8 && Math.abs(y - h / 2) < h / 8, q = (x < w / 2 ? 0 : 1) + (y < h / 2 ? 0 : 2); for (let k = 0; k < 3; k++) raw[i + k] = mid ? 255 : (base[k] + q * 40) % 256; }
  const hd = Buffer.alloc(13); hd.writeUInt32BE(w, 0); hd.writeUInt32BE(h, 4); hd[8] = 8; hd[9] = 2; return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', hd), chunk('IDAT', zlib.deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0))]); };
fs.mkdirSync(path.join(HERE, '.tmp'), { recursive: true });
const home = fs.realpathSync(fs.mkdtempSync(path.join(HERE, '.tmp', 'rp-web-'))), data = path.join(home, 'data'), D = path.join(home, 'Projects/demo/shots'), SID = 'cdcdcdcd-1111-4111-8111-cdcdcdcdcdcd';
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };
write(path.join(D, '01.png'), png(2560, 1600, [30, 90, 160])); write(path.join(D, '02.png'), png(1206, 2622, [150, 60, 40])); write(path.join(D, '03.png'), png(1800, 1200, [40, 130, 60])); write(path.join(D, '04.png'), png(120, 90, [120, 40, 120]));
const FILE = path.join(home, '.claude/projects/-demo', SID + '.jsonl'), ts = (ago) => new Date(Date.now() - ago).toISOString();
write(FILE, JSON.stringify({ type: 'user', cwd: path.dirname(D), timestamp: ts(60000), message: { role: 'user', content: '看图' } }) + '\n' + JSON.stringify({ type: 'assistant', timestamp: ts(50000), message: { id: 'm1', model: 'claude-x', stop_reason: 'end_turn', content: [{ type: 'text', text: '做好了 `' + D + '/`' }] } }) + '\n');
const TS = 'ccb-small.tail1a2b.ts.net', ORI = 'https://' + TS, LOGIN = { host: TS, 'tailscale-user-login': 'tester@example.com' };
write(path.join(data, 'config.json'), JSON.stringify({ remote: { on: true, hosts: [TS] } })); write(path.join(data, 'archive.json'), JSON.stringify({ items: { [SID]: { sid: SID, title: '看图', cwd: path.dirname(D), at: Date.now(), file: FILE } } }));

const [PORT, PPORT, RPORT] = [await freePort(), await freePort(), await freePort()], TMUXDIR = fs.mkdtempSync('/tmp/ccb-tmux-');
const LOG = fs.openSync(path.join(home, 'server.out'), 'a');
const srv = spawn(process.execPath, [path.join(SRC, 'server.mjs')], { stdio: ['ignore', LOG, LOG], env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMUX_TMPDIR: TMUXDIR, CCBOARD_TMUX_SOCKET: path.join(TMUXDIR, 'ccboard.sock'), CCBOARD_LOGIN_PATH: '0', CCBOARD_SECURITY: '/usr/bin/false', CCBOARD_DATA: data, CCBOARD_PORT: String(PORT), CCBOARD_PREVIEW_PORT: String(PPORT), CCBOARD_REMOTE_PORT: String(RPORT) } });
process.on('exit', () => { try { process.kill(srv.pid, 'SIGKILL'); } catch {} });
const rq = (port, method, p, headers = {}, body) => new Promise((resolve) => {
  const d = body == null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  const r = http.request({ host: '127.0.0.1', port, method, path: p, agent: false, headers: { ...headers, ...(d ? { 'content-type': 'application/json', 'content-length': d.length } : {}) } }, (rs) => { const b = []; rs.on('data', (c) => b.push(c)); rs.on('end', () => { const buf = Buffer.concat(b); let j = {}; try { j = JSON.parse(buf.toString('utf8')); } catch {} resolve({ code: rs.statusCode, headers: rs.headers, buf, body: j }); }); });
  r.on('error', () => resolve({ code: 0, headers: {}, buf: Buffer.alloc(0), body: {} })); r.setTimeout(30000, () => r.destroy()); r.end(d || undefined);
});

async function remoteRun(name, browser, cred) {
  const seen = [], errors = []; let hold = null, breakIt = false;            // hold：压住原图不放；breakIt：原图一律 404（钥匙过期就是这样）
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await ctx.route('**/*', async (route) => {
    const req = route.request(), u = new URL(req.url()); if (u.origin !== ORI) return u.protocol === 'data:' ? route.continue() : route.abort();
    const h = await req.allHeaders(), headers = { ...LOGIN }; for (const k of ['origin', 'x-ccboard-device']) if (h[k]) headers[k] = h[k];
    if (u.pathname === '/api/state') u.searchParams.delete('wait');
    const rp = u.pathname.startsWith('/rp/'), whole = rp && u.searchParams.get('w') !== '480', e = { name: u.pathname.split('/').pop(), q: u.search, bytes: 0 };
    if (rp) seen.push(e); if (whole && hold) await hold;
    const r = whole && breakIt ? { code: 404, headers: { 'content-type': 'application/json' }, buf: Buffer.from('{}') } : await rq(RPORT, req.method(), u.pathname + u.search, headers, req.method() === 'POST' ? req.postData() : null);
    e.bytes = r.buf.length; e.small = !!r.headers['x-rp-small']; const { 'content-length': n, 'transfer-encoding': t, connection, ...keep } = r.headers;
    await route.fulfill({ status: r.code, headers: keep, body: r.buf }).catch(() => {});
  });
  const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(e.message)); const T = (m) => `[${name}] ${m}`;
  const shot = async (n) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '-' + n + '.png') }); } };
  await page.addInitScript((c) => { if (location.pathname === '/') localStorage.setItem('ccb_device', JSON.stringify(c)); }, cred);
  await page.goto(ORI + '/?lang=zh'); await page.waitForFunction(() => typeof openPreview === 'function');
  const open = () => page.evaluate(([s, d]) => { previewSid = s; return openPreview(d); }, [SID, D]);
  const tiles = () => page.waitForFunction(() => { const a = [...document.querySelectorAll('#pGal .ggrid .gi img')]; return a.length === 4 && a.every((i) => i.complete && i.naturalWidth); }, null, { timeout: 15000 });
  const look = () => page.evaluate(() => { const im = document.querySelector('#pGal .lstage img'); if (!im) return null; const r = im.getBoundingClientRect(); return { src: im.getAttribute('src').slice(0, 80), w: r.width, h: r.height, x: r.x, y: r.y, nat: im.naturalWidth, pad: im.style.backgroundImage.length > 100, css: im.style.width + im.style.height }; });
  const same = (a, b, d = 1.5) => ['w', 'h', 'x', 'y'].every((k) => Math.abs(a[k] - b[k]) <= d);
  // 从点开到原图换上，每一帧记一次：图的位置、这一帧有没有东西可看（垫着小图，或者原图已经解开）
  const film = () => page.evaluate(() => { const f = window.__film = []; window.__filming = true; const step = () => { if (!window.__filming) return; const im = document.querySelector('#pGal .lstage img'); if (im) { const r = im.getBoundingClientRect(); f.push([Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), im.style.backgroundImage.length > 100 || (im.complete && im.naturalWidth > 0) ? 1 : 0]); } requestAnimationFrame(step); }; step(); });
  const cutFilm = () => page.evaluate(() => { window.__filming = false; return window.__film; });

  await open(); await tiles(); await sleep(500);      // 弹层打开有一小段动画，等它停了再量位置
  const srcs = await page.evaluate(() => [...document.querySelectorAll('#pGal .ggrid .gi img')].map((i) => [i.getAttribute('src'), i.naturalWidth, i.naturalHeight])), items = await page.evaluate(() => gal.items.map((x) => x.url));
  ok(items.every((u) => u.startsWith('/rp/') && !u.includes('?')) && srcs.every(([s], i) => s === items[i] + '?w=480'), T('格子的网址都是 ?w=480，记着的原网址不动'), srcs);
  ok(seen.length === 4 && seen.every((x) => x.q === '?w=480') && seen.filter((x) => x.small).length === 3 && JSON.stringify(srcs.map((x) => x.slice(1))) === '[[480,300],[220,480],[480,320],[120,90]]', T('打开图集一张原图都没下；4 格：3 张小图，很小的那张是原图'), [seen, srcs]);
  await shot('01-格子');

  // 原图取不到（放在最前面：看过一次的原图，有的引擎在这一页里不会再去取）
  breakIt = true; await page.evaluate(() => galShow(2)); await sleep(20); const e0 = await look();
  const said = await page.waitForFunction(() => { const t = document.querySelector('#toast'), r = t.getBoundingClientRect(), e = r.width && document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2); t.style.pointerEvents = 'auto'; return t.innerText.includes('打不开原件') && !!e && t.contains(e[0]); }, null, { timeout: 2500 }).then(() => true, () => false); await sleep(200); const e1 = await look(); await shot('04-原图取不到');
  const px0 = await page.evaluate(() => { const r = document.querySelector('#pGal .lstage').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  ok(said && e1.nat > 0 && e1.nat <= 480 && same(e0, e1) && (await middle(page, px0)).every((x) => x > 240), T('原图取不到：小图留着、大小不变，提示「打不开原件」而且没被弹层盖住'), [said, e0, e1]);
  breakIt = false;
  for (const [i, label] of [[0, '横图'], [1, '竖图'], [2, '另一张']]) {
    let free; hold = new Promise((r) => { free = r; }); seen.length = 0; await page.evaluate(() => galBack()); await film(); await page.evaluate((k) => galShow(k), i);
    const a = await look(); await sleep(250); const a2 = await look(); if (i < 2) await shot(`02-${label}-原图还没到`);
    const px = await page.evaluate(() => { const r = document.querySelector('#pGal .lstage').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    const mid = await middle(page, px); hold = null; free(); const full = [2560, 1206, 1800][i];
    await page.waitForFunction((n) => { const im = document.querySelector('#pGal .lstage img'); return im && im.naturalWidth === n && !im.style.background; }, full, { timeout: 15000 }); await sleep(60);
    const b = await look(), f = await cutFilm(); if (i < 2) await shot(`03-${label}-原图到了`);
    ok(a.pad && a.nat === 0 && mid.every((x) => x > 240) && seen.length === 1 && seen[0].q === '', T(label + '：点开当场就有小图垫着（正中那块是图的颜色），原图只要一次、不带 w'), [a, mid, seen]);
    ok(b.src === items[i] && b.nat === full && !b.css && same(a2, b), T(label + '：换上原图以后位置、大小没跳，写死的尺寸拿掉了'), [a2, b]);
    const all = f.filter((x) => x[2] > 0); ok(f.length > 5 && f.every((x) => x[4] === 1) && all.every((x) => Math.abs(x[2] - all[0][2]) <= 2 && Math.abs(x[0] - all[0][0]) <= 2), T(`${label}：从点开到换好，${f.length > 5 ? '每一帧' : '（帧数不够）'}都有图，没有空白、没有跳`), [f.length, f.filter((x) => !x[4]).length, [...new Set(f.map(String))].slice(0, 5)]);
  }
  // 翻得快：前一张的原图晚到、取不到，不影响现在这张
  { let free; hold = new Promise((r) => { free = r; }); breakIt = true; await page.evaluate(() => { galShow(2); }); const p = page.evaluate(() => galShow(3)); await p; await sleep(100); hold = null; breakIt = false; free(); await sleep(400); const n = await look(); ok(n.nat === 120 && n.src === items[3], T('翻得快：停在的那一张是对的'), n); }
  // 自动刷新换图（远程现在不自动刷新，规格仍要这条路对）
  await page.evaluate(() => { galShow(0); }); await page.waitForFunction(() => document.querySelector('#pGal .lstage img').naturalWidth === 2560); seen.length = 0;
  await page.evaluate(() => galSwap(0, pwBust(gal.items[0].url, { m: 7, s: 9 }))); await until(() => seen.length >= 2); const sw = await page.evaluate(() => [document.querySelector('#pGal .ggrid [data-gi="0"] img').getAttribute('src'), document.querySelector('#pGal .lstage img').getAttribute('src')]);
  ok(sw[0] === items[0] + '?v=7-9&w=480' && sw[1] === items[0] + '?v=7-9' && seen.some((x) => x.small) && seen.some((x) => x.q === '?v=7-9'), T('换图以后格子还是小图、放大看是原图'), [sw, seen]);
  ok(!errors.length, T('页面没有脚本错误'), errors); await ctx.close();
}
// 截一整屏，读指定那一点的颜色（不靠页面自己报）
async function middle(page, { x, y }) {
  const f = path.join(home, 'px.png'), b = path.join(home, 'px.bmp'); await page.screenshot({ path: f }); spawnSync('/usr/bin/sips', ['-s', 'format', 'bmp', f, '--out', b]);
  const d = fs.readFileSync(b), w = d.readInt32LE(18), h = d.readInt32LE(22), n = d.readUInt16LE(28) / 8, k = w / page.viewportSize().width, row = Math.round(y * k);      // BMP 的高是正数时从最下面一行存起
  const at = d.readUInt32LE(10) + (h > 0 ? h - 1 - row : row) * Math.ceil(w * n / 4) * 4 + Math.round(x * k) * n; return [d[at + 2], d[at + 1], d[at]];
}
async function localRun(browser, token) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } }), page = await ctx.newPage(), asked = []; page.on('request', (r) => asked.push(r.url()));
  await page.goto(`http://127.0.0.1:${PORT}/?k=${token}&lang=zh`); await page.waitForFunction(() => typeof openPreview === 'function' && !!K);
  await page.evaluate((d) => openPreview(d), D); await page.waitForFunction(() => { const a = [...document.querySelectorAll('#pGal .ggrid .gi img')]; return a.length === 4 && a.every((i) => i.complete && i.naturalWidth); }, null, { timeout: 15000 });
  const g = await page.evaluate(() => [...document.querySelectorAll('#pGal .ggrid .gi img')].map((i, k) => [i.getAttribute('src') === gal.items[k].url, i.getAttribute('src').startsWith('http://127.0.0.1:'), i.naturalWidth]));
  await page.evaluate(() => galShow(0)); const z = await page.evaluate(() => { const im = document.querySelector('#pGal .lstage img'); return { html: im.outerHTML, url: gal.items[0].url, on: [im.onload, im.onerror], hint: T(ZOOM_HINT) }; });
  ok(g.every(([a, b]) => a && b) && JSON.stringify(g.map((x) => x[2])) === '[2560,1206,1800,120]' && !asked.some((u) => /[?&]w=/.test(u)), '[本机] 图集照旧用原图、网址一个字不变、没有一个请求带 w', g);
  ok(z.html === `<img alt="" src="${z.url}" title="${z.hint}">` && !z.on[0] && !z.on[1], '[本机] 放大看的那张 <img> 和原来一样，没垫东西', z); await ctx.close();
}

try {
  ok(await until(async () => { const h = (await rq(PORT, 'GET', '/health')).body, r = await rq(RPORT, 'GET', '/', LOGIN); return h.ok && h.pid === srv.pid && r.code === 200; }, 30000), '试验实例起来了');
  const token = fs.readFileSync(path.join(data, '.token'), 'utf8').trim(), LH = { 'x-ccboard': token, origin: 'http://127.0.0.1:' + PORT };
  const pr = await rq(PORT, 'POST', '/api/remote/pair', LH, {}), cl = await rq(RPORT, 'POST', '/api/remote/claim', { ...LOGIN, origin: ORI }, { code: String(pr.body.url).split('#')[1], name: 'mac' }); ok(!!cl.body.device, '配好一台设备');
  const want = (process.env.E || 'chromium,webkit').split(',');
  if (want.includes('chromium')) { const b = await launch(); try { await remoteRun('Chromium', b, cl.body.device); await localRun(b, token); } finally { await b.close(); } }
  if (want.includes('webkit')) { let b = null; try { b = await (await import('playwright-core')).webkit.launch(); } catch (e) { console.log('跳过 WebKit：' + String(e.message).split('\n')[0]); } if (b) try { await remoteRun('WebKit', b, cl.body.device); } finally { await b.close(); } }
} catch (e) { fail++; console.log('FAIL 测试自己出错：' + (e && e.stack || e)); } finally {
  const gone = new Promise((r) => srv.once('exit', r)); try { process.kill(srv.pid, 'SIGTERM'); } catch {} await Promise.race([gone, sleep(8000)]);
  fs.rmSync(TMUXDIR, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true });
}
console.log(`\n结果：${pass} 过，${fail} 没过`); process.exit(fail ? 1 : 0);
