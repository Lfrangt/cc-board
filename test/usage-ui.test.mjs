/**
 * [INPUT]: 依赖 ../server.mjs（真起一个只读试验实例）、../usage.mjs、../remote.mjs 的 allowed()、./browser.mjs 的静音无头 Chromium。主目录换成临时的：里面放手搭的对话记录（~/.claude/projects）和 Codex rollout（~/.codex/sessions），金额手算。
 * [OUTPUT]: 逐项打印 ok / FAIL，退出码 0 = 全过；截图放 .tmp/usage-ui/（中 / 英）。
 * [POS]: test/ 的「用量弹层」端到端测试：顶栏按钮 → GET /api/usage（起扫描子进程、第一次返回空、扫完出数）→ 弹层里的合计 / 今天 / 每天一行 / 按模型 / Codex 一行 / 没标价的 gemini，7 天 ↔ 30 天、美元 ↔ token、
 *        英文界面弹层里没有残留中文、Esc 关掉后不再轮询、手机远程的准入表只放行 GET /api/usage，POST 仍拒。
 *        只测这条路径；价格、去重、续读、时区这些在 usage.test.mjs。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/usage-ui.test.mjs        （自己起 / 自己停试验实例，只停自己起的那一个进程）
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net'; import { spawn, spawnSync } from 'node:child_process';
import { launch, sleep } from './browser.mjs';
import { allowed } from '../remote.mjs';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SERVER = path.resolve(HERE, '../server.mjs');
let pass = 0, fail = 0;
const ok = (c, msg, extra) => { if (c) { pass++; console.log('ok   ' + msg); } else { fail++; console.log('FAIL ' + msg + (extra !== undefined ? ' ← ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); } };

// ── 手搭的主目录 ──
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-ui-')); const data = path.join(home, 'data'); fs.mkdirSync(data, { recursive: true });
const noon = (ago) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - ago); return d.toISOString(); };
const msg = (id, model, ago, u) => JSON.stringify({ type: 'assistant', timestamp: noon(ago), requestId: 'req_' + id, message: { id: 'msg_' + id, model, usage: u } }) + '\n';
fs.mkdirSync(path.join(home, '.claude/projects/p1'), { recursive: true });
fs.writeFileSync(path.join(home, '.claude/projects/p1/s1.jsonl'),
  msg('A', 'claude-opus-5-5', 0, { input_tokens: 1000000, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000000000, output_tokens: 500000 })      // 4 + 200 + 10 = $214
  + msg('G', 'gemini-4-neon', 0, { input_tokens: 2000000, cache_read_input_tokens: 0, output_tokens: 0 })                                                          // 没标价
  + msg('B', 'claude-fable-5-2', 3, { input_tokens: 100000, cache_creation_input_tokens: 1000000, cache_creation: { ephemeral_5m_input_tokens: 1000000, ephemeral_1h_input_tokens: 0 }, cache_read_input_tokens: 0, output_tokens: 100000 })   // 0.8 + 10 + 4 = $14.80
  + msg('H', 'claude-haiku-4-5-20251001', 5, { input_tokens: 1000000, cache_read_input_tokens: 0, output_tokens: 0 }));   // 1 × $1 = $1.00（Haiku 4.5 的价是推算的，脚注要点名）
fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ codex: true }));   // Codex 打开才读它的记录（和服务别处一致）
const rd = path.join(home, '.codex/sessions', String(new Date().getFullYear()), '12', '13'); fs.mkdirSync(rd, { recursive: true });
fs.writeFileSync(path.join(rd, 'rollout-x.jsonl'), JSON.stringify({ timestamp: noon(0), type: 'turn_context', payload: { model: 'gpt-6.1-sol' } }) + '\n' + JSON.stringify({ timestamp: noon(0), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 5000000, cached_input_tokens: 1000000, output_tokens: 100000 } } } }) + '\n');   // 400 万 + 100 万 + 10 万 = 510 万；gpt-6.1-sol：4M × $2 + 1M × $0.1 + 0.1M × $10 = $9.10

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const PORT = await freePort(), PPORT = await freePort();
const srv = spawn(process.execPath, [SERVER], { env: { ...process.env, HOME: home, CCBOARD_PORT: String(PORT), CCBOARD_PREVIEW_PORT: String(PPORT), CCBOARD_READONLY: '1', CCBOARD_DATA: data }, stdio: ['ignore', 'ignore', 'ignore'] });
const SRV_PID = srv.pid;
const stop = () => { try { process.kill(SRV_PID, 'SIGTERM'); } catch {} };
process.on('exit', stop);
let browser = null;
try {
  const tokenFile = path.join(data, '.token'); for (let i = 0; i < 60 && !fs.existsSync(tokenFile); i++) await sleep(250);
  const K = fs.readFileSync(tokenFile, 'utf8').trim(); const base = `http://127.0.0.1:${PORT}`;
  for (let i = 0; i < 40; i++) { try { const r = await fetch(base + '/api/usage?days=7', { headers: { 'x-ccboard': K } }); if (r.ok) break; } catch {} await sleep(250); }

  // ① 接口：第一次返回的是空的 / 正在扫，之后出数
  let rep = null; for (let i = 0; i < 80; i++) { rep = await (await fetch(base + '/api/usage?days=7', { headers: { 'x-ccboard': K } })).json(); if (!rep.meta.running && rep.meta.scannedAt) break; await sleep(250); }
  ok(rep && rep.rows.length === 7 && rep.meta.scannedAt > 0 && !rep.meta.running && !rep.meta.error, '接口：扫描子进程跑完、没报错、7 行', rep && rep.meta);
  const today = rep.rows[6], d3 = rep.rows[3];
  ok(Math.abs(today.usd - 214) < 1e-6 && Math.abs(d3.usd - 14.8) < 1e-6, '接口：今天 $214.00（Opus 手算）、3 天前 $14.80（Fable 手算）；gemini 不进钱', [today.usd, d3.usd]);
  ok(rep.unpriced['gemini-4-neon'] === 2000000 && today.codex.total === 5100000, '接口：gemini 2 百万 token 记进「没折价」；Codex 今天 510 万 token（累计相减）', [rep.unpriced, today.codex]);
  ok(Math.abs(rep.sum.usd - 229.8) < 1e-6, '接口：7 天 Claude 合计 $229.80 = 每天之和', rep.sum.usd);
  ok(Math.abs(today.codex.usd - 9.1) < 1e-6 && Math.abs(rep.sum.codexUsd - 9.1) < 1e-6 && Math.abs(rep.sum.allUsd - 238.9) < 1e-6 && rep.codexModels.length === 1 && rep.codexModels[0].model === 'gpt-6.1-sol', '接口：Codex 折美元（gpt-6.1-sol 手算 $9.10）；Claude + Codex 合计 $238.90', [rep.sum, rep.codexModels]);
  ok(allowed('GET', '/api/state') === true && allowed('GET', '/api/usage') === true && allowed('POST', '/api/usage') === false, '手机远程准入表：GET /api/state、GET /api/usage 在，POST /api/usage 不在');

  // ② 弹层
  browser = await launch(); const shots = path.join(HERE, '.tmp/usage-ui'); fs.mkdirSync(shots, { recursive: true });
  for (const lang of ['zh', 'en']) {
    const zh = lang === 'zh', tag = zh ? '中文' : '英文';
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 980 } }); const page = await ctx.newPage();
    let usageReqs = []; page.on('request', (r) => { if (r.url().includes('/api/usage')) usageReqs.push(Date.now()); });
    const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(`${base}/?k=${K}&lang=${lang}`); await sleep(1200);
    await page.evaluate(() => { localStorage.removeItem('ccb_usedays'); localStorage.removeItem('ccb_usemetric'); }); await page.reload(); await sleep(900);
    const btn = await page.evaluate(() => { const b = document.querySelector('#useBtn'); return b && { text: b.textContent, title: b.title, w: b.getBoundingClientRect().width }; });
    ok(btn && btn.text === (zh ? '用量' : 'Usage') && btn.w > 0 && (!zh ? !/[一-鿿]/.test(btn.title) : true), `顶栏按钮（${tag}）：文字「${zh ? '用量' : 'Usage'}」、看得见、英文的悬停提示没有中文`, btn);
    await page.click('#useBtn'); await page.waitForSelector('#uBody .uchart', { timeout: 20000 }); await sleep(600);
    const q = () => page.evaluate(() => ({
      stat: [...document.querySelectorAll('.ustat b')].map((x) => x.textContent), tr: [...document.querySelectorAll('.utab tbody tr')].map((r) => [...r.children].map((c) => c.textContent)),
      models: [...document.querySelectorAll('.umod')].map((r) => [...r.querySelectorAll('.n,.v,.p')].map((c) => c.textContent)), bars: document.querySelectorAll('#uChart .hz').length, read: document.querySelector('#uRead')?.textContent || '',
      cjk: /[一-鿿]/.test(document.querySelector('#useDlg').innerText), open: document.querySelector('#useDlg').open, pressed: [...document.querySelectorAll('#uDays button,#uMetric button')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent) }));
    let s = await q();
    ok(s.open && s.stat[0] === '$239' && s.stat[3] === '$223', `弹层（${tag}）：合计 $239（Claude 229.8 + Codex 9.1）、「今天」$223（214 + 9.1）`, s.stat);
    ok(s.bars === 30 && s.tr.length === 30, `弹层（${tag}）：默认 30 天，30 根柱、30 行表`, [s.bars, s.tr.length]);
    ok(s.tr[0][1] === '$223' && s.tr[0][6] === '$9.10' && s.tr[3][1] === '$14.80' && s.tr[1][1] === '—', `弹层（${tag}）：表里今天 $223、Codex 那列 $9.10、3 天前 $14.80、没用的那天是「—」`, [s.tr[0], s.tr[3], s.tr[1]]);
    const mo = Object.fromEntries(s.models.map((m) => [m[0], m.slice(1)]));
    ok(mo['opus-5-5'] && mo['opus-5-5'][1] === '90%' && mo['fable-5-2'] && mo['fable-5-2'][1] === '6%' && mo['haiku-4-5'] && mo['haiku-4-5'][0] === '$1.00' && mo['gpt-6.1-sol'] && mo['gpt-6.1-sol'][0] === '$9.10' && mo['gpt-6.1-sol'][1] === '4%', `弹层（${tag}）：按模型 Opus 90%（214 / 238.9）、Fable 6%、Haiku 4.5 $1.00、gpt-6.1-sol $9.10（4%）`, mo);
    ok(mo['gemini-4-neon'] && mo['gemini-4-neon'][1] === (zh ? '没标价' : 'no price') && true, `弹层（${tag}）：gemini 标「没标价」`, s.models);
    ok(s.read.includes('$223'), `弹层（${tag}）：读数默认停在今天（$223，含 Codex）`, s.read);
    if (!zh) ok(!s.cjk, '弹层（英文）：弹层里没有残留中文');
    const note = await page.evaluate(() => document.querySelector('#uBody .unote').textContent);
    ok(/haiku-4-5/.test(note) && !/opus-5-5|fable-5-2/.test(note), `弹层（${tag}）：脚注点名价是推算的型号（haiku-4-5），文档里写了价的（opus-5-5、fable-5-2）不点名`, note.slice(-140));
    ok(zh ? /所有账号合在一起/.test(note) && /价目表里没有 Gemini/.test(note) : /every account on this Mac/.test(note) && /Gemini is not in the price table/.test(note), `弹层（${tag}）：脚注说明了「所有账号合在一起」和 Gemini 不在价目表里`, note.slice(0, 220));
    await page.screenshot({ path: path.join(shots, `01-${tag}-30天-美元.png`) });
    // 7 天
    await page.click('#uDays button[data-d="7"]'); await page.waitForFunction(() => document.querySelectorAll('.utab tbody tr').length === 7, null, { timeout: 8000 }); s = await q();
    ok(s.bars === 7 && s.tr.length === 7 && s.stat[0] === '$239' && s.pressed.includes(zh ? '7 天' : '7 days'), `弹层（${tag}）：切到 7 天 → 7 根柱、7 行、合计不变（用量都在 7 天内）`, [s.bars, s.tr.length, s.stat[0], s.pressed]);
    // token
    await page.click('#uMetric button[data-m="tok"]'); await sleep(300); s = await q();
    ok(!s.read.includes('$') && s.pressed.includes('token'), `弹层（${tag}）：切到 token → 读数里不再有美元`, s.read);
    // 弹层开着、扫描早就完成：不该一直轮询（轮询间隔 2.5 秒，等 5.5 秒）
    if (zh) { const n0 = usageReqs.length; await sleep(5500); ok(usageReqs.length === n0, '弹层（中文）：开着、扫描已完成时不再轮询（5.5 秒里没有新请求）', usageReqs.length - n0); }
    // 记住选择：重新载入页面再开，还是 7 天 + token
    await page.keyboard.press('Escape'); await sleep(400);
    ok(await page.evaluate(() => !document.querySelector('#useDlg').open), `弹层（${tag}）：Esc 关得掉`);
    const t0 = Date.now(); await sleep(4000); ok(usageReqs.filter((t) => t > t0).length === 0, `弹层（${tag}）：关掉以后 4 秒里没有再请求 /api/usage（轮询停了）`, usageReqs.length);
    await page.reload(); await sleep(900); await page.click('#useBtn'); await page.waitForSelector('#uBody .uchart', { timeout: 20000 }); s = await q();
    ok(s.bars === 7 && s.pressed.includes('token'), `弹层（${tag}）：重新载入再开，还是上次选的 7 天 + token`, s.pressed);
    await page.screenshot({ path: path.join(shots, `02-${tag}-7天-token.png`) });
    ok(errs.length === 0, `弹层（${tag}）：页面没有未捕获的脚本错误`, errs);
    await ctx.close();
  }
  // 窄窗口（半屏）：额度条让位了，用量按钮还在、点得开、顶栏不溢出（12/13 独立审查：.limbtn 在 ≤1000px 整个隐藏，半屏就打不开）
  for (const w of [560, 800, 1000]) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 800 } }); const page = await ctx.newPage();
    await page.goto(`${base}/?k=${K}&lang=zh`); await sleep(1100);
    const m = await page.evaluate(() => { const b = document.querySelector('#useBtn'), bar = document.querySelector('.bar'), nb = document.querySelector('#newBtn'); return { w: b.getBoundingClientRect().width, over: bar.scrollWidth - bar.clientWidth, newIn: nb.getBoundingClientRect().right <= innerWidth }; });
    ok(m.w > 0 && m.over <= 0 && m.newIn, `窄窗口 ${w}px：用量按钮看得见、顶栏不溢出、「新任务」在视口内`, m);
    await page.click('#useBtn'); await page.waitForSelector('#uBody .uchart', { timeout: 20000 });
    ok(await page.evaluate(() => document.querySelector('#useDlg').open && !!document.querySelector('#uBody .ustat')), `窄窗口 ${w}px：点得开、弹层里有合计`);
    await ctx.close();
  }
  // 只读实例的缓存文件名按数据目录定，不按进程号越积越多（12/13 独立审查：本机临时目录里已经攒了 10 份 ccboard-usage-cache-<pid>.json）
  const hash = (await import('node:crypto')).createHash('sha1').update(path.resolve(data)).digest('hex').slice(0, 10);
  ok(fs.existsSync(path.join(os.tmpdir(), `ccboard-usage-cache-${hash}.json`)) && !fs.existsSync(path.join(os.tmpdir(), `ccboard-usage-cache-${SRV_PID}.json`)), '只读实例：缓存文件名是「数据目录的哈希」，不是进程号', hash);
  // Codex 没打开：同一个主目录里明明有 Codex 的记录，也一个字节都不读、不显示（和服务别处一致）
  const data2 = path.join(home, 'data2'); fs.mkdirSync(data2, { recursive: true }); const PORT2 = await freePort(), PPORT2 = await freePort();
  const srv2 = spawn(process.execPath, [SERVER], { env: { ...process.env, HOME: home, CCBOARD_PORT: String(PORT2), CCBOARD_PREVIEW_PORT: String(PPORT2), CCBOARD_READONLY: '1', CCBOARD_DATA: data2 }, stdio: ['ignore', 'ignore', 'ignore'] });
  const SRV2_PID = srv2.pid;
  try {
    const tf2 = path.join(data2, '.token'); for (let i = 0; i < 60 && !fs.existsSync(tf2); i++) await sleep(250);
    const K2 = fs.readFileSync(tf2, 'utf8').trim(); let r2 = null;
    for (let i = 0; i < 80; i++) { try { r2 = await (await fetch(`http://127.0.0.1:${PORT2}/api/usage?days=7`, { headers: { 'x-ccboard': K2 } })).json(); } catch {} if (r2 && r2.meta && !r2.meta.running && r2.meta.scannedAt) break; await sleep(250); }
    ok(r2 && r2.rows[6].codex.total === 0 && r2.sum.codex === 0 && r2.sum.codexUsd === 0 && Math.abs(r2.sum.allUsd - 229.8) < 1e-6 && Math.abs(r2.rows[6].usd - 214) < 1e-6, 'Codex 没打开：Codex 记录在盘上也不读、接口里是 0；Claude 的数不受影响（今天 $214）', r2 && [r2.rows[6].codex, r2.sum.codex, r2.rows[6].usd]);
    // 两层各自独立验：① 扫描那层——缓存文件里一条 Codex 都没有（不读）；② 接口那层——缓存里就算有以前读过的 Codex 数，也不显示
    const h2c = (await import('node:crypto')).createHash('sha1').update(path.resolve(data2)).digest('hex').slice(0, 10), cf2 = path.join(os.tmpdir(), `ccboard-usage-cache-${h2c}.json`);
    const before = JSON.parse(fs.readFileSync(cf2, 'utf8'));
    ok(Object.keys(before.codex).length === 0 && Object.keys(before.claude).length >= 1, 'Codex 没打开：扫描那层没读 Codex（缓存文件里 Codex 一条都没有）', Object.keys(before.codex));
    const seed = spawnSync(process.execPath, [path.resolve(HERE, '../usage.mjs'), 'scan', '--root', path.join(home, '.claude/projects'), '--codex', path.join(home, '.codex/sessions'), '--cache', cf2], { encoding: 'utf8', timeout: 60000 });
    const r3 = await (await fetch(`http://127.0.0.1:${PORT2}/api/usage?days=7`, { headers: { 'x-ccboard': K2 } })).json();
    ok(seed.status === 0 && Object.keys(JSON.parse(fs.readFileSync(cf2, 'utf8')).codex).length === 1 && r3.rows[6].codex.total === 0 && r3.sum.codex === 0, 'Codex 没打开：缓存里就算有以前读过的 Codex 数（手工补进去 1 个），接口也不显示', { seed: seed.status, codexTotal: r3.rows[6].codex.total });
  } finally {
    try { process.kill(SRV2_PID, 'SIGTERM'); } catch {} await sleep(400);
    const h2 = (await import('node:crypto')).createHash('sha1').update(path.resolve(data2)).digest('hex').slice(0, 10);
    for (const hh of [hash, h2]) try { fs.rmSync(path.join(os.tmpdir(), `ccboard-usage-cache-${hh}.json`), { force: true }); } catch {}
    let a2 = true; try { process.kill(SRV2_PID, 0); } catch { a2 = false; } ok(!a2, '收尾：第二个试验实例（Codex 没打开那个）也停了');
  }
  // ③ 「还剩多少等值额度」（12/13）：手搭的取数文件 + 按小时的对话记录 + 带 rate_limits 的 rollout；金额和「还剩」都手算（和 usage.test.mjs 里端到端那一段同一组数）
  const home3 = path.join(home, 'home3'), data3 = path.join(home3, 'data'); fs.mkdirSync(path.join(data3, 'limits'), { recursive: true });
  const NOW3 = Date.now(), ago3 = (h) => NOW3 - h * 3600000, nowS3 = Math.floor(NOW3 / 1000);
  const msgAt = (id, ms, inTok) => JSON.stringify({ type: 'assistant', timestamp: new Date(ms).toISOString(), requestId: 'req_' + id, message: { id: 'msg_' + id, model: 'claude-opus-5-5', usage: { input_tokens: inTok, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } } }) + '\n';
  const SM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', SA = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  fs.mkdirSync(path.join(home3, '.claude/projects/p', SM, 'subagents'), { recursive: true });
  const noonMs = (ago) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - ago); return d.getTime(); };
  fs.writeFileSync(path.join(home3, `.claude/projects/p/${SM}.jsonl`), msgAt('o1', noonMs(6), 22500000) + msgAt('m1', ago3(30), 2500000) + msgAt('m2', ago3(5), 1000000));   // o1：6 天前中午 $90（在所有「还剩」窗口之外，只为定柱图纵轴）；m1 $10 + m2 $4，都在读数之前
  fs.writeFileSync(path.join(home3, `.claude/projects/p/${SM}/subagents/agent-1.jsonl`), msgAt('m3', ago3(0.3), 1000000));                       // 子 agent $4，在读数之后
  fs.writeFileSync(path.join(home3, `.claude/projects/p/${SA}.jsonl`), msgAt('a1', ago3(20), 5000000));                                          // 另一个号 $20
  const tap3 = (sid, account, used, hAgo) => fs.writeFileSync(path.join(data3, 'limits', `claude-${sid}.json`), JSON.stringify({ at: ago3(hAgo), account, rate_limits: { seven_day: { used_percentage: used, resets_at: nowS3 + 3 * 86400 } } }));
  tap3(SM, 'main', 30, 1.5); tap3(SA, 'alt', 3, 1.5);
  const cd = new Date(NOW3), p2s = (n) => String(n).padStart(2, '0'); const rd3 = path.join(home3, '.codex/sessions', String(cd.getFullYear()), p2s(cd.getMonth() + 1), p2s(cd.getDate())); fs.mkdirSync(rd3, { recursive: true });
  const rl3 = { limit_id: 'codex', plan_type: 'pro', primary: { used_percent: 10, window_minutes: 10080, resets_at: nowS3 + 2 * 86400 }, secondary: null };
  const ev3 = (h, inTok, rl) => JSON.stringify({ timestamp: new Date(ago3(h)).toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: inTok, cached_input_tokens: 0, output_tokens: 0 } }, rate_limits: rl } }) + '\n';
  fs.writeFileSync(path.join(rd3, 'rollout-r.jsonl'), JSON.stringify({ timestamp: new Date(ago3(30)).toISOString(), type: 'turn_context', payload: { model: 'gpt-6.1-sol' } }) + '\n' + ev3(30, 1e6, rl3) + ev3(8, 2e6, rl3) + ev3(0.3, 3e6, null));   // 每次 100 万新输入 = $2；读数在 8 小时前
  fs.writeFileSync(path.join(rd3, 'rollout-old.jsonl'), JSON.stringify({ timestamp: new Date(noonMs(6)).toISOString(), type: 'turn_context', payload: { model: 'gpt-6.1-sol' } }) + '\n' + JSON.stringify({ timestamp: new Date(noonMs(6)).toISOString(), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 15000000, cached_input_tokens: 0, output_tokens: 0 } } } }) + '\n');   // 6 天前中午 Codex $30：那天合计 $120，纵轴上限取整 $150；只算 Claude 的 $90 会取成 $100
  fs.writeFileSync(path.join(data3, 'config.json'), JSON.stringify({ codex: true }));
  const PORT3 = await freePort(), PPORT3 = await freePort();
  const srv3 = spawn(process.execPath, [SERVER], { env: { ...process.env, HOME: home3, CCBOARD_PORT: String(PORT3), CCBOARD_PREVIEW_PORT: String(PPORT3), CCBOARD_READONLY: '1', CCBOARD_DATA: data3 }, stdio: ['ignore', 'ignore', 'ignore'] });
  const SRV3_PID = srv3.pid; const h3 = (await import('node:crypto')).createHash('sha1').update(path.resolve(data3)).digest('hex').slice(0, 10);
  try {
    const tf3 = path.join(data3, '.token'); for (let i = 0; i < 60 && !fs.existsSync(tf3); i++) await sleep(250);
    const K3 = fs.readFileSync(tf3, 'utf8').trim(); const base3 = `http://127.0.0.1:${PORT3}`; let r4 = null;
    for (let i = 0; i < 100; i++) { try { r4 = await (await fetch(base3 + '/api/usage?days=7', { headers: { 'x-ccboard': K3 } })).json(); } catch {} if (r4 && r4.meta && !r4.meta.running && r4.meta.scannedAt) break; await sleep(250); }
    const rm = r4 && r4.remain; const W3 = (id) => rm && rm.entries.find((e) => e.id === id) && rm.entries.find((e) => e.id === id).windows[0]; const near3 = (a, b) => Math.abs(a - b) < 1e-6;
    ok(rm && rm.entries.map((e) => e.id).sort().join() === 'claude:alt,claude:main,codex', '还剩（接口）：三条订阅：main、alt、Codex', rm && rm.entries.map((e) => e.id));
    ok(W3('claude:main') && near3(W3('claude:main').spentTo, 14) && near3(W3('claude:main').after, 4) && near3(W3('claude:main').remain, 14 / 30 * 70 - 4) && W3('claude:main').conf === 'thin', '还剩（接口）：main 读数前 $14、读数后 $4（含子 agent）；已用 30% → 还剩 $28.67；只有一个读数标 thin', W3('claude:main'));
    ok(W3('claude:alt') && W3('claude:alt').state === 'low' && near3(W3('claude:alt').spentTo, 20) && W3('codex') && near3(W3('codex').remain, 34) && near3(W3('codex').cap, 40), '还剩（接口）：alt 已用 3% → 不估、已花 $20 照列；Codex 整周约 $40、还剩 $34', [W3('claude:alt'), W3('codex')]);
    ok(near3(rm.attributed.share, 1) && rm.attributed.loose === 0, '还剩（接口）：近 7 天的美元全部认到了号上（4 笔都有取数文件）', rm.attributed);
    for (const lang of ['zh', 'en']) {
      const zh = lang === 'zh', tag = zh ? '中文' : '英文';
      const ctx = await browser.newContext({ viewport: { width: 1360, height: 980 } }); const page = await ctx.newPage(); const errs3 = []; page.on('pageerror', (e) => errs3.push(e.message));
      await page.goto(`${base3}/?k=${K3}&lang=${lang}`); await sleep(1200);
      await page.click('#useBtn'); await page.waitForSelector('#uBody .urem .r', { timeout: 25000 }); await sleep(700);
      const q3 = await page.evaluate(() => ({ rows: [...document.querySelectorAll('.urem .r')].map((r) => r.innerText.replace(/\s+/g, ' ').trim()), over: [...document.querySelectorAll('.urem .r')].some((r) => r.scrollWidth > r.clientWidth + 1), head: document.querySelector('.urem .ulbl')?.textContent || '', cjk: /[一-鿿]/.test(document.querySelector('#useDlg').innerText), note: document.querySelector('.urem .unote')?.textContent || '' }));
      ok(q3.rows.length === 3 && q3.head.includes(zh ? '还剩多少等值额度' : 'Equivalent API quota left'), `还剩（${tag}）：三行，标题在`, q3);
      const rowMain = q3.rows.find((x) => x.startsWith('main')), rowAlt = q3.rows.find((x) => x.startsWith('alt')), rowCx = q3.rows.find((x) => x.startsWith('Codex'));
      ok(rowMain && rowMain.includes('30%') && rowMain.includes(zh ? '约还剩 $28.67' : '≈ $28.67 left') && rowMain.includes('$46.67') && rowMain.includes(zh ? '仅供参考' : 'rough'), `还剩（${tag}）：main 行：已用 30%、还剩 $28.67、整周约 $46.67、「读数少」提示`, rowMain);
      ok(rowAlt && rowAlt.includes(zh ? '用得太少，估不准' : 'Too little used to estimate') && rowAlt.includes('$20.00'), `还剩（${tag}）：alt 行：用得太少不估，已花 $20.00 照列`, rowAlt);
      ok(rowCx && rowCx.includes('10%') && rowCx.includes(zh ? '约还剩 $34.00' : '≈ $34.00 left'), `还剩（${tag}）：Codex 行：已用 10%、还剩 $34.00`, rowCx);
      ok(!q3.over && (zh ? /网页、手机/.test(q3.note) && /换过号/.test(q3.note) : !q3.cjk && /web, phone/.test(q3.note)), `还剩（${tag}）：一行不溢出；脚注讲了「网页手机没算进来」和「换过号会偏」${zh ? '' : '；英文没有残留中文'}`, [q3.over, q3.note.slice(0, 80)]);
      // 进度条：类名曾和顶栏的 .bar（position:fixed）撞过，条被甩出网格、中间一栏是空的（12/13 看截图抓到）。核：没有任何一个元素是 fixed、条在网格里有宽度、填充宽度 = 已用百分比
      const bars = await page.evaluate(() => { const rows = [...document.querySelectorAll('.urem .r')]; return { fixedInside: [...document.querySelectorAll('.urem *')].filter((e) => getComputedStyle(e).position === 'fixed').length, bars: rows.map((r) => { const b = r.querySelector('.rbar'), i = b && b.querySelector('i'); return b && { name: r.querySelector('.n').textContent, w: Math.round(b.getBoundingClientRect().width), fill: Math.round(i.getBoundingClientRect().width), top: Math.round(b.getBoundingClientRect().top - r.getBoundingClientRect().top) }; }) }; });
      const ylab = await page.evaluate(() => [...document.querySelectorAll('#uChart .ax')].slice(0, 3).map((t) => t.textContent));
      ok(ylab.join() === '0,$75.00,$150', `还剩（${tag}）：柱图纵轴按「Claude + Codex」那天的合计（$120 → 上限 $150）取整；只算 Claude（$90）会是 $100`, ylab);
      const bm = Object.fromEntries(bars.bars.map((b) => [b && b.name, b]));
      ok(bars.fixedInside === 0 && bars.bars.length === 3 && bars.bars.every((b) => b && b.w >= 40 && b.top >= 0 && b.top < 40) && Math.abs(bm.main.fill - bm.main.w * 0.3) <= 1.5 && Math.abs(bm.Codex.fill - bm.Codex.w * 0.1) <= 1.5 && Math.abs(bm.alt.fill - bm.alt.w * 0.03) <= 1.5, `还剩（${tag}）：进度条在网格里（没被 fixed 甩出去）、有宽度、填充 = 已用 30% / 10% / 3%`, bars);
      // 真数据里碰不到的状态，用合成数据把 useRemain 直接渲一遍：区间（两种算法不一致）、已用满、记录里没花费、数据完整、正在更新
      const syn = await page.evaluate(() => {
        const T = Date.now() + 86400000, rem = { minUsed: 5, attributed: { share: 0.5 }, entries: [
          { id: 'claude:x', provider: 'claude', name: 'x', windows: [{ key: 'five_hour', used: 100, resetsAt: T, spent: 5, state: 'full' }, { key: 'week', used: 50, resetsAt: T, spent: 100, cap: 200, remain: 100, state: 'ok', conf: 'range', slope: { remain: 60 } }] },
          { id: 'claude:y', provider: 'claude', name: 'y', windows: [{ key: 'week', used: 40, resetsAt: T, spent: 0, state: 'none' }] },
          { id: 'claude:z', provider: 'claude', name: 'z', windows: [{ key: 'week', used: 20, resetsAt: T, spent: 10, cap: 50, remain: 40, state: 'ok', conf: 'ok', slope: { remain: 40 } }] }] };
        const h = document.createElement('div'); h.innerHTML = useRemain(rem, true);
        return { head: h.querySelector('.ulbl').textContent, rows: [...h.querySelectorAll('.r')].map((r) => ({ cls: r.className, rm: r.querySelector('.rm').className, t: r.textContent })), empty: useRemain({ entries: [] }, false) + useRemain(null, false) };
      });
      const sx = syn.rows;
      ok(sx.length === 4 && sx[0].t.includes('$60.00') && sx[0].t.includes('100') && sx[0].t.includes(zh ? '两种算法不一致' : 'two methods disagree') && sx[0].t.includes(zh ? '约还剩 ' : '≈ ') && !sx[0].cls.includes('sub'), `还剩（${tag}）：合成数据——两种算法不一致 → 给区间「$60.00–100」并写明不一致`, sx[0]);
      ok(sx[1].cls.includes('sub') && sx[1].t.includes(zh ? '已用满' : 'Used up') && sx[1].t.includes(zh ? '5 小时' : '5-hour') && sx[1].t.includes('100%'), `还剩（${tag}）：合成数据——5 小时窗口排在周窗口下面（sub 行）、已用满`, sx[1]);
      ok(sx[2].rm.includes('no') && sx[2].t.includes(zh ? '记录里没有花费，估不准' : 'No spend in the records') && !/约还剩|≈/.test(sx[2].t), `还剩（${tag}）：合成数据——记录里一分钱没花 → 不估、不给数`, sx[2]);
      ok(sx[3].t.includes(zh ? '约还剩 $40.00' : '≈ $40.00 left') && sx[3].t.includes(zh ? '重置 ' : 'resets ') && !/仅供参考|不一致|rough|disagree/.test(sx[3].t), `还剩（${tag}）：合成数据——两种算法一致 → 只给一个数、写重置时间，没有「仅供参考」`, sx[3]);
      ok(syn.head.includes(zh ? '正在更新' : 'updating') && syn.empty === '', `还剩（${tag}）：合成数据——扫描中标题带「正在更新」；没有条目时整段不画（空串）`, [syn.head, syn.empty]);
      await page.screenshot({ path: path.join(shots, `03-还剩-${tag}.png`) });
      ok(errs3.length === 0, `还剩（${tag}）：页面没有脚本错误`, errs3);
      await ctx.close();
    }
    // 窄窗口：行折成两列，不横向溢出
    const ctxN = await browser.newContext({ viewport: { width: 560, height: 900 } }); const pageN = await ctxN.newPage(); await pageN.goto(`${base3}/?k=${K3}&lang=zh`); await sleep(1100);
    await pageN.click('#useBtn'); await pageN.waitForSelector('#uBody .urem .r', { timeout: 25000 }); await sleep(500);
    const qn = await pageN.evaluate(() => { const d = document.querySelector('#useDlg'); return { over: d.scrollWidth - d.clientWidth, rm: [...document.querySelectorAll('.urem .rm')].every((x) => x.getBoundingClientRect().right <= document.documentElement.clientWidth) }; });
    ok(qn.over <= 1 && qn.rm, '还剩（560px 窄窗口）：弹层不横向溢出、「约还剩」都在视口内', qn);
    const qn2 = await pageN.evaluate(() => [...document.querySelectorAll('.urem .r')].map((r) => { const g = (c) => r.querySelector(c).getBoundingClientRect(), txt = (c) => { const rg = document.createRange(); rg.selectNodeContents(r.querySelector(c)); return rg.getBoundingClientRect(); }, n = g('.n'), sp = g('.sp'), rm = g('.rm'); return { n: Math.round(n.left), spL: Math.round(txt('.sp').left), rmL: Math.round(txt('.rm b').left), spTop: Math.round(sp.top - n.top), rmTop: Math.round(rm.top - sp.top) }; }));
    ok(qn2.length === 3 && qn2.every((x) => Math.abs(x.spL - x.n) <= 1 && Math.abs(x.rmL - x.n) <= 1 && x.spTop > 0 && x.rmTop > 0), '还剩（560px 窄窗口）：名字、已花、约还剩三层的文字都从同一条左边线起（量文字本身，不量元素方框：text-align:right 只挪字、不挪方框）、自上而下排', qn2);
    await pageN.screenshot({ path: path.join(shots, '04-还剩-窄窗口.png') }); await ctxN.close();
    // Codex 没打开（和上面同一份主目录、同样带读数的 rollout）：「还剩」里不出现 Codex，Claude 的两条照常（开关在额度这一层也要守住）
    const data4 = path.join(home3, 'data4'); fs.mkdirSync(data4, { recursive: true }); fs.cpSync(path.join(data3, 'limits'), path.join(data4, 'limits'), { recursive: true }); fs.writeFileSync(path.join(data4, 'config.json'), JSON.stringify({ codex: false }));
    const PORT4 = await freePort(), PPORT4 = await freePort();
    const srv4 = spawn(process.execPath, [SERVER], { env: { ...process.env, HOME: home3, CCBOARD_PORT: String(PORT4), CCBOARD_PREVIEW_PORT: String(PPORT4), CCBOARD_READONLY: '1', CCBOARD_DATA: data4 }, stdio: ['ignore', 'ignore', 'ignore'] });
    const SRV4_PID = srv4.pid; const h4 = (await import('node:crypto')).createHash('sha1').update(path.resolve(data4)).digest('hex').slice(0, 10);
    try {
      const tf4 = path.join(data4, '.token'); for (let i = 0; i < 60 && !fs.existsSync(tf4); i++) await sleep(250);
      const K4 = fs.readFileSync(tf4, 'utf8').trim(); let r5 = null;
      for (let i = 0; i < 100; i++) { try { r5 = await (await fetch(`http://127.0.0.1:${PORT4}/api/usage?days=7`, { headers: { 'x-ccboard': K4 } })).json(); } catch {} if (r5 && r5.meta && !r5.meta.running && r5.meta.scannedAt) break; await sleep(250); }
      ok(r5 && r5.remain && r5.remain.entries.map((e) => e.id).sort().join() === 'claude:alt,claude:main' && r5.sum.codexUsd === 0, 'Codex 没打开：「还剩」里没有 Codex 那条，Claude 的 main / alt 照常；Codex 美元也是 0', r5 && r5.remain && r5.remain.entries.map((e) => e.id));
    } finally {
      try { process.kill(SRV4_PID, 'SIGTERM'); } catch {} await sleep(400);
      try { fs.rmSync(path.join(os.tmpdir(), `ccboard-usage-cache-${h4}.json`), { force: true }); } catch {}
      let a4 = true; try { process.kill(SRV4_PID, 0); } catch { a4 = false; } ok(!a4, '收尾：第四个试验实例（Codex 没打开、看「还剩」那个）也停了');
    }
  } finally {
    try { process.kill(SRV3_PID, 'SIGTERM'); } catch {} await sleep(400);
    try { fs.rmSync(path.join(os.tmpdir(), `ccboard-usage-cache-${h3}.json`), { force: true }); } catch {}
    let a3 = true; try { process.kill(SRV3_PID, 0); } catch { a3 = false; } ok(!a3, '收尾：第三个试验实例（还剩多少那个）也停了');
  }
} finally {
  if (browser) await browser.close();
  stop(); await sleep(500);
  let alive = true; try { process.kill(SRV_PID, 0); } catch { alive = false; }
  ok(!alive, '收尾：自己起的试验实例已经停了（只停记下的那个 PID）');
  fs.rmSync(home, { recursive: true, force: true });
}
console.log(`${pass} 项过、${fail} 项挂`); process.exit(fail ? 1 : 0);
