/**
 * [INPUT]: ../server.mjs 可写试验实例、手搭的对话和图片、./browser.mjs 的 launch。
 * [OUTPUT]: 核对设备准入、缩略图字节和绘制、原件、用量与扫描次数。任一失败退出 1。
 * [POS]: test/ 远程网页端到端。浏览器请求经回环转发，配对和响应均走实际服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { launch, sleep } from './browser.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const host = 'works-web.test.ts.net', origin = 'https://' + host;
const login = { host, 'tailscale-user-login': 'fixture@example.com' };
const key = randomBytes(24).toString('hex'), localHeaders = { 'x-ccboard': key };
const sid = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', count = 8;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAYklEQVR4nO3PsQkAMAzAsMz9Ob/3iA6iYPAB8pzdrxsuaEALGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga0oAEtaEALGtCCBrSgAS1oQAsa0IIGtKABLWhACxrQgga04LELLGQwtSiaPqcAAAAASUVORK5CYII=', 'base64');
let pass = 0, fail = 0;
function ok(condition, name) {
  if (condition) { pass++; console.log('ok   ' + name); }
  else { fail++; console.error('FAIL ' + name); }
}
async function until(read, ready, label) {
  for (let i = 0; i < 150; i++) {
    const value = await read();
    if (ready(value)) return value;
    await sleep(200);
  }
  throw new Error(label + ' 超时');
}

function fixture(home) {
  const write = (p, data) => {
    const f = path.join(home, p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, data, { mode: 0o600 });
  };
  const now = Date.now(), timestamp = new Date(now - 1000).toISOString();
  const line = (x) => JSON.stringify({ timestamp, ...x }) + '\n';
  write('data/.token', key);
  write('data/config.json', JSON.stringify({ remote: { on: true, hosts: [host] }, codex: true, accounts: [{ id: 'demo', name: '/private/label-account' }] }));
  write('data/limits/claude-' + sid + '.json', JSON.stringify({ account: 'demo', at: now,
    rate_limits: { seven_day: { used_percentage: 25, resets_at: Math.floor(now / 1000) + 86400 } } }));
  for (let i = 0; i < count; i++) write('Projects/demo/shots/p' + i + '.png', png);
  const dir = path.join(home, 'Projects/demo');
  const message = { id: 'msg_1', model: 'claude-opus-5-5', stop_reason: 'end_turn',
    content: [{ type: 'text', text: '截图\n' + path.join(dir, 'shots') }], usage: { input_tokens: 1000000, output_tokens: 500000 } };
  write('.claude/projects/fixture-project/' + sid + '.jsonl',
    line({ type: 'user', cwd: dir, message: { role: 'user', content: '查看截图' } }) +
    line({ type: 'assistant', requestId: 'r1', message }) +
    line({ type: 'assistant', requestId: 'r2', message: { id: 'msg_2', model: '/private/label-model', usage: { input_tokens: 17 } } }));
  write('.codex/sessions/' + new Date().getFullYear() + '/12/13/rollout-fixture.jsonl',
    line({ type: 'turn_context', payload: { model: 'gpt-6.1-sol' } }) +
    line({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1000000, cached_input_tokens: 0, output_tokens: 0 } } } }));
}

// 只在试验服务进程预加载。截断终端探测，按真正启动的 usage.mjs scan 子进程计数。
function observeChildren() {
  const { ChildProcess } = process.getBuiltinModule('node:child_process');
  const fs = process.getBuiltinModule('node:fs'), path = process.getBuiltinModule('node:path');
  const start = ChildProcess.prototype.spawn;
  ChildProcess.prototype.spawn = function (options) {
    if (path.basename(options.file) === 'tmux') return start.call(this, { ...options, file: '/usr/bin/false', args: ['/usr/bin/false'] });
    const args = options.args;
    if (args.some((arg, i) => path.basename(arg) === 'usage.mjs' && args[i + 1] === 'scan')) {
      this.once('spawn', () => fs.appendFileSync(path.join(process.env.HOME, 'scans'), this.pid + '\n'));
    }
    return start.call(this, options);
  };
}
async function port() {
  const s = net.createServer();
  s.listen(0, '127.0.0.1'); await once(s, 'listening');
  const p = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return p;
}
function request(port, url, headers = {}, body) {
  const bytes = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method: bytes ? 'POST' : 'GET', headers: {
      ...headers, ...(bytes ? { 'content-type': 'application/json', 'content-length': bytes.length } : {}),
    } }, (res) => {
      const parts = [];
      res.on('error', reject);
      res.on('data', (b) => parts.push(b));
      res.on('end', () => {
        const buf = Buffer.concat(parts);
        let json;
        try { json = JSON.parse(buf.toString()); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, buf, json });
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('请求超时')));
    req.end(bytes);
  });
}

async function run(home) {
  const [local, preview, remote] = await Promise.all([port(), port(), port()]);
  fixture(home);
  const log = fs.openSync(path.join(home, 'server.log'), 'a');
  const preload = 'data:text/javascript,' + encodeURIComponent('(' + observeChildren.toString() + ')()');
  const server = spawn(process.execPath, ['--import', preload, path.resolve(here, '../server.mjs')], {
    env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', CCBOARD_LOGIN_PATH: '0', CCBOARD_SECURITY: '/usr/bin/false',
      CCBOARD_DATA: path.join(home, 'data'), CCBOARD_PORT: String(local), CCBOARD_PREVIEW_PORT: String(preview), CCBOARD_REMOTE_PORT: String(remote) },
    stdio: ['ignore', log, log],
  });
  fs.closeSync(log);
  const finished = once(server, 'exit');
  let browser;
  try {
    const base = 'http://127.0.0.1:' + local;
    await until(() => request(local, '/health').catch(() => null), (r) => r?.json?.pid === server.pid && r.json.sandbox && !r.json.readonly, '可写实例启动');
    const pair = await request(local, '/api/remote/pair', { ...localHeaders, origin: base }, {});
    const claim = await request(remote, '/api/remote/claim', { ...login, origin }, { code: pair.json.url.split('#')[1], name: 'MacBook' });
    const device = claim.json.device;
    if (!device) throw new Error('假设备配对失败');
    ok(claim.status === 200, '配对 · 本机出码，远程领设备凭证');
    const wrong = device.slice(0, -1) + (device.endsWith('a') ? 'b' : 'a');
    const get = (p, cred = device) => request(remote, p, { ...login, ...(cred ? { 'x-ccboard-device': cred } : {}) });
    const scans = () => fs.existsSync(path.join(home, 'scans')) ? fs.readFileSync(path.join(home, 'scans'), 'utf8').trim().split('\n').length : 0;

    // 真并发先于第一次本机访问，避免已有缓存把重复启动掩盖掉。
    const usage = '/api/usage?days=7';
    for (const [name, cred] of [['无凭证', ''], ['假凭证', wrong]]) {
      ok((await get(usage, cred)).status === 401 && scans() === 0, '用量 · ' + name + ' 401，不起扫描');
      ok((await get('/api/works', cred)).status === 401, '列表 · ' + name + ' 401');
      ok((await request(remote, '/api/remote/work', { ...login, origin, 'x-ccboard-device': cred }, { id: '0'.repeat(20) })).status === 401, '原件 · ' + name + ' 401');
    }
    const burst = await Promise.all(Array.from({ length: 5 }, () => get(usage)));
    ok(burst.every((r) => r.status === 200 && r.json?.days === 7), '用量 · 真凭证并发五次均为 200');
    const rep = (await until(() => get(usage), (r) => r.json?.meta?.scannedAt && !r.json.meta.running, '用量扫描')).json;
    const localRep = (await request(local, usage, localHeaders)).json;
    ok(scans() === 1 && !rep.meta.error, '用量 · 并发、轮询和本机复读只起一个扫描子进程');
    ok(rep.sum.total === 1500017 && rep.sum.codex === 1000000 && rep.sum.allUsd === 16 &&
      isDeepStrictEqual(rep.sum, localRep.sum) && isDeepStrictEqual(rep.rows, localRep.rows) &&
      isDeepStrictEqual(rep.remain.entries[0].windows, localRep.remain.entries[0].windows), '用量 · 同一份合计、逐日和剩余额度，手算 $16');
    ok(localRep.unpriced['/private/label-model'] === 17 && localRep.remain.entries[0].name === '/private/label-account' &&
      rep.unpriced['…'] === 17 && ![home, 'fixture-project', sid, 'label-model', 'label-account'].some((s) => JSON.stringify(rep).includes(s)), '用量 · 远程不含项目、会话、型号或账号中的路径');

    const list = (await until(() => get('/api/works'), (r) => r.json?.scannedAt && !r.json.running && !r.json.pending, '作品扫描')).json;
    const media = list.works.flatMap((w) => w.media);
    ok(media.length === count && media.every((m) => m.t && !m.gone && !('v' in m)), '列表 · 真凭证有作品、有缩略图、不带本机路径');
    const { id } = media[0], thumb = '/wk/' + id + '.jpg';
    ok((await get(thumb, '')).status === 401, '缩略图 · 无凭证 401');
    ok((await get(thumb, wrong)).status === 401, '缩略图 · 假凭证 401');
    ok((await get(thumb + '?k=' + key, '')).status === 401, '缩略图 · 远程只带本机参数 401');
    const jpg = await get(thumb);
    ok(jpg.status === 200 && jpg.headers['content-type'] === 'image/jpeg' && jpg.buf.equals(fs.readFileSync(path.join(home, 'data/works/thumbs', id + '.jpg'))), '缩略图 · 真凭证 200，字节与磁盘相同');
    ok((await request(local, thumb)).status === 403, '缩略图 · 本机无 k 为 403');

    browser = await launch();
    await web(browser, remote, device, id);
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    await page.goto(base + '/?k=' + key + '&lang=zh');
    await page.click('#useBtn'); await page.waitForSelector('#uBody .ustat');
    ok(!await page.isVisible('#uSource'), '本机 · 用量没有远程说明');
    await page.keyboard.press('Escape'); await page.click('#worksBtn');
    await page.waitForSelector('#wBody .wt img');
    ok(await page.$eval('#wBody .wt img', (img) => /^\/wk\/[a-f0-9]{20}\.jpg\?k=.+/.test(img.getAttribute('src'))), '本机 · 图片仍直接用带 k 的地址');
    await page.click('#wBody .wt'); await page.waitForSelector('#preview .lb');
    ok(await page.isVisible('#pFinder') && (await page.textContent('#pFinder')).includes('在访达中显示'), '本机 · 放大后有访达入口');
  } finally {
    try { await browser?.close(); }
    finally {
      if (server.exitCode === null && server.signalCode === null) server.kill('SIGTERM');
      await finished;
    }
  }
}

// 模拟 Tailscale 反向代理。只补 Host 和登录名，设备头必须由页面自己发。
// 上下文级别接管首个请求，新标签里的 /rp/ 也走同一个试验端口。
async function web(browser, remote, device, id) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const errors = [], thumbs = [], localCalls = [];
  let original, revoked = false, holdWork = null, workHeld = false;
  await ctx.route('**/*', async (route) => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin !== origin) return route.abort();
    const h = await req.allHeaders(), headers = { ...login };
    if (h.origin) headers.origin = h.origin;
    if (h['x-ccboard-device']) headers['x-ccboard-device'] = h['x-ccboard-device'];
    if (u.pathname.startsWith('/wk/')) {
      thumbs.push(!u.search && headers['x-ccboard-device'] === device);
      if (revoked) delete headers['x-ccboard-device'];
    }
    if (['/api/open', '/api/reveal', '/api/preview'].includes(u.pathname)) localCalls.push(u.pathname);
    if (u.pathname === '/api/state') u.searchParams.delete('wait');
    if (u.pathname === '/api/remote/work' && holdWork) { workHeld = true; await holdWork; }   // 压住领钥匙，测「请求还在路上就关弹层」
    const r = await request(remote, u.pathname + u.search, headers, req.method() === 'POST' ? req.postDataJSON() : undefined);
    if (u.pathname.startsWith('/rp/')) original = r;
    const responseHeaders = { 'content-type': r.headers['content-type'] };
    if (r.headers['content-security-policy']) responseHeaders['content-security-policy'] = r.headers['content-security-policy'];
    await route.fulfill({ status: r.status, headers: responseHeaders, body: r.buf });
  });
  const guest = await ctx.newPage();
  await guest.goto(origin + '/', { waitUntil: 'commit' });
  await guest.waitForSelector('#m');
  ok(new URL(guest.url()).pathname === '/pair' && !await guest.isVisible('#worksBtn') && !await guest.isVisible('#useBtn'), '网页 · 无凭证停在配对页');
  await guest.evaluate(() => localStorage.setItem('ccb_device', JSON.stringify('wrong')));
  await guest.goto(origin + '/', { waitUntil: 'commit' });
  await guest.waitForSelector('#m');
  ok(new URL(guest.url()).pathname === '/pair' && await guest.evaluate(() => localStorage.getItem('ccb_device') === null), '网页 · 假凭证回配对页');
  await guest.close();
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript((cred) => {
    if (location.pathname !== '/') return;
    localStorage.setItem('ccb_device', JSON.stringify(cred));
    const live = new Set(), make = URL.createObjectURL.bind(URL), release = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob) => { const u = make(blob); live.add(u); return u; };
    URL.revokeObjectURL = (u) => { live.delete(u); release(u); };
    window.thumbTest = { live, active: 0, peak: 0 };
    const send = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (!String(url).startsWith('/wk/')) return send(url, init);
      const t = window.thumbTest;
      t.peak = Math.max(t.peak, ++t.active);
      try { return await send(url, init); } finally { t.active--; }
    };
  }, device);
  await page.goto(origin + '/?lang=zh');
  ok(await page.isVisible('#worksBtn'), '网页 · 远程作品按钮可见');
  await page.click('#worksBtn');
  const drawn = (selector, n) => page.waitForFunction(([s, size]) => {
    const imgs = [...document.querySelectorAll(s)];
    return imgs.length === size && imgs.every((img) => img.src.startsWith('blob:') && img.naturalWidth > 0);
  }, [selector, n]);
  await drawn('#wBody .wt img', count);
  ok(await page.locator('#wBody .wt:not(.gone)').count() === count, '网页 · 相册列出作品，blob 图片全部解码，没把缺 v 当成原件消失');
  ok(thumbs.length === count && thumbs.every(Boolean) && await page.evaluate(() => window.thumbTest.peak <= 4),
    '网页 · 每张图片只发设备头，最多四路');
  // 12/20 Opus 审 2：远程 App（WKWebView）不放 about: 新窗口，所以远程点作品改在本页预览层里显示，不开新标签
  const pagesBefore = ctx.pages().length;
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url() === origin + '/api/remote/work'),
    page.locator('#wBody .wt').first().click(),
  ]);
  const result = await response.json();
  await page.waitForFunction((u) => { const d = document.querySelector('#preview'), im = document.querySelector('#pImg');
    return d.open && !im.hidden && im.src === u && im.complete && im.naturalWidth > 0; }, origin + result.url);
  ok(response.request().method() === 'POST' && isDeepStrictEqual(response.request().postDataJSON(), { id }) &&
    /^\/rp\/[a-f0-9]{32}\//.test(result.url) && original?.status === 200 && original.buf.equals(png) && ctx.pages().length === pagesBefore,
  '网页 · 按编号取钥匙，在本页预览层显示原件，字节相同，没开新标签');
  // 12/20 Droid·GPT 审 2：远程没有 previewAt，「重新载入」原来点了不动；现在凭作品编号再领一把钥匙
  const [again] = await Promise.all([
    page.waitForResponse((r) => r.url() === origin + '/api/remote/work'),
    page.click('#pReload'),
  ]);
  const result2 = await again.json();
  await page.waitForFunction((u) => { const im = document.querySelector('#pImg'); return document.querySelector('#preview').open && im.src === u && im.complete && im.naturalWidth > 0; }, origin + result2.url);
  ok(isDeepStrictEqual(again.request().postDataJSON(), { id }) && /^\/rp\/[a-f0-9]{32}\//.test(result2.url), '网页 · 预览层「重新载入」按同一编号重领钥匙并重画原件');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#preview').open);
  ok(await page.evaluate(() => document.querySelector('#worksDlg').open), '网页 · 关掉预览回到作品弹层');
  // 远程的 #pFinder 是「下载」（setChrome 的 !K 分支：文件在跑总控台的那台 Mac 上），不是「在访达中显示」
  const finder = await page.evaluate(() => { const f = document.querySelector('#pFinder'); return { shown: !f.hidden, text: f.textContent }; });
  ok((!finder.shown || finder.text === '下载') && !localCalls.length, '网页 · 没有「在访达中显示」（远程给的是「下载」），不发本机路径请求', finder);
  // 12/20 Droid·GPT 审 3：点了作品、钥匙还没回来就关作品弹层，迟到的应答不该再弹出预览
  let release; holdWork = new Promise((r) => { release = r; }); workHeld = false;
  const late = page.waitForResponse((r) => r.url() === origin + '/api/remote/work');
  await page.locator('#wBody .wt').first().click();
  await until(() => workHeld, Boolean, '领钥匙请求');
  await page.evaluate(() => document.querySelector('#worksDlg').close());
  release(); holdWork = null; await late;
  await page.evaluate(() => new Promise((r) => setTimeout(r, 300)));
  ok(await page.evaluate(() => !document.querySelector('#preview').open && !document.querySelector('#worksDlg').open), '网页 · 关了作品弹层，迟到的钥匙不再打开预览');
  await page.click('#worksBtn'); await drawn('#wBody .wt img', count);
  const old = await page.locator('#wBody .wt img').evaluateAll((imgs) => imgs.map((im) => im.src));
  await page.click('#wTabs [data-t="proj"]'); await drawn('#wBody .wstrip img', 4);
  ok(await page.evaluate((urls) => urls.every((u) => !window.thumbTest.live.has(u)), old), '网页 · 项目缩略图已画，上一批 blob 全部释放');
  await page.click('#wTabs [data-t="task"]'); await drawn('#wBody .wstrip img', 4);
  await page.click('#wBody [data-task]'); await drawn('#wBody .wt img', count);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#worksDlg').open && window.thumbTest.live.size === 0);
  ok(true, '网页 · 任务列表和详情均能看图，关闭后 blob 全部释放');

  for (const lang of ['zh', 'en']) {
    if (lang === 'en') await page.goto(origin + '/?lang=en');
    ok(await page.isVisible('#useBtn'), '网页 · 用量按钮可见 ' + lang);
    await page.click('#useBtn'); await page.waitForSelector('#uBody .uchart');
    const note = await page.innerText('#uSource');
    ok(await page.isVisible('#uSource') && (lang === 'zh' ? note.includes('这里统计的是跑总控台的那台 Mac 上的对话记录，这台机器自己跑的会话不在里面') :
      note.includes('on the Mac running cc-board') && note.includes('this device') && !/[一-龥]/.test(note)) &&
      await page.locator('#uBody .ustat b').first().innerText() === '$16.00', '网页 · 用量读数和来源说明（跑总控台的那台 Mac） ' + lang);
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({ width: 700, height: 850 });
  ok(!await page.isVisible('#worksBtn') && await page.isVisible('#useBtn'), '网页 · 700 宽仍隐藏作品，保留用量');
  await page.setViewportSize({ width: 559, height: 850 });
  ok(!await page.isVisible('#useBtn'), '网页 · 559 宽仍隐藏用量');
  await page.setViewportSize({ width: 1360, height: 900 });
  revoked = true;
  // 配对页会立即抹掉查询参数。核请求中的 gone，再核页面和存储。
  await Promise.all([page.waitForRequest(origin + '/pair?gone=1'), page.click('#worksBtn')]);
  await page.waitForSelector('#m');
  ok(await page.evaluate(() => localStorage.getItem('ccb_device') === null), '网页 · 缩略图收到 401 清除凭证并返回配对页');
  ok(!errors.length, '网页 · 无脚本错误' + (errors.length ? ' ' + errors[0] : ''));
  await ctx.close();
}

// 扫描报错的脱敏（12/20 Opus 审 3）：meta.error 是扫描子进程的 stderr，会带绝对路径；端到端里扫描不会失败，所以按原文切出 usageRemote 单独喂一份。
{
  const src = fs.readFileSync(path.join(here, '..', 'server.mjs'), 'utf8'), at = src.indexOf('function usageRemote(r) {');
  let depth = 0, stop = -1;
  for (let i = src.indexOf('{', at); i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) { stop = i + 1; break; } }
  const usageRemote = at < 0 || stop < 0 ? null : new Function(src.slice(at, stop) + '\nreturn usageRemote;')();
  const mk = (error) => ({ meta: { error, estModels: [] }, models: [], codexModels: [], unpriced: {}, remain: null });
  const leak = '/Users/Shared/someone/.claude/projects/-Users-someone-secret/abc.jsonl: EACCES';
  ok(usageRemote && usageRemote(mk('scan exited 1: ' + leak)).meta.error === 'scan failed', '用量 · 扫描报错带本机路径，远程只拿到 scan failed');
  ok(usageRemote && usageRemote(mk(null)).meta.error === null, '用量 · 没报错时远程照样是 null，不编一个出来');
  ok(/rem \? usageRemote\(report\) : report/.test(src), '用量 · 只有远程那份过 usageRemote，本机拿原文');
}

fs.mkdirSync(path.join(here, '.tmp'), { recursive: true });
const home = fs.realpathSync(fs.mkdtempSync(path.join(here, '.tmp', 'works-web-')));
const previousTmp = process.env.TMPDIR;
try {
  process.env.TMPDIR = home;
  await run(home);
} catch (e) {
  fail++; console.error('FAIL ' + e.stack);
} finally {
  if (previousTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTmp;
  fs.rmSync(home, { recursive: true, force: true });
}
console.log('结果：' + pass + ' 过，' + fail + ' 没过');
if (fail) process.exitCode = 1;
