/**
 * [INPUT]: 依赖 ./sandbox.mjs（试验服务 + 假 claude + rq）、./browser.mjs（无头 Chromium）、../bench/scan-count.mjs（--import 挂上去数扫描）
 * [OUTPUT]: 逐条打印 ✓ / ✗，最后一行「push.test N 项：过 X，红 Y」；有红的退出码 1。--mutants：逐个造改坏版跑一遍，最后一行「push.test 改坏版 N 个：抓到 X，漏 Y」
 * [POS]: 推送代替轮询（/api/state?wait= 长轮询、本机 + 手机网页不互相叫醒、断开清掉、扫描节流、peek=1 不变、提示照旧只取一次）和回话三种勾（/api/send stream、回车上卡、失败可见、
 *        收下以后断了停在 ✓、推送断了退回定时拉、长轮询 / stream 等太久自己掐掉）的测试。
 *        用法：node test/push.test.mjs [server.mjs 的路径] [--mutants[=名字,名字]]，端口 P_PORT 默认 8711（占 +0、+1、+1000），约 2 分钟。
 *        P_SECT=srv,ui,cut 只跑其中几段（改坏版按它挑段）：srv 服务端、ui 界面（推送上墙、三种勾、退回定时拉）、cut 界面（收下以后断了、等太久掐掉，约 35 秒）
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs'; import path from 'node:path'; import http from 'node:http'; import { spawn } from 'node:child_process';
import { startSandbox, sleep } from './sandbox.mjs';
import { launch } from './browser.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ARGS = process.argv.slice(2), MUT = ARGS.find((a) => a.startsWith('--mutants'));
const SERVER = path.resolve(ARGS.find((a) => !a.startsWith('--')) || path.join(HERE, '../server.mjs'));
const PORT = Number(process.env.P_PORT || 8711);
const SECT = new Set((process.env.P_SECT || 'srv,ui,cut').split(','));
const HOST = 'push.tailtest.ts.net';
let pass = 0, fail = 0;
const ok = (c, name, detail) => { if (c) { pass++; console.log('✓ ' + name); } else { fail++; console.log('✗ ' + name + (detail === undefined ? '' : '\n    ' + String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 600))); } };
const timed = async (p) => { const t0 = Date.now(); const r = await p; return { r, ms: Date.now() - t0 }; };
const med = (xs) => { const s = xs.slice().sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
const enc = encodeURIComponent;

// ── 改坏版：一份一个拷贝（被测 server.mjs 所在文件夹里的 *.mjs + ui.html），换掉一句，只跑 sect 那几段，want 里列的那几条必须有一条红 ──
const MUTANTS = [
  { name: 'wait-no-hang', file: 'server.mjs', sect: 'srv', want: ['[1]', '[1r]'], why: '长轮询不挂，直接回',
    from: "  if (stateDirty(d, w.peek)) { if (!w.peek) notices = []; return reply(res, 200, { ...d, push: 1 }); }", to: "  if (true) { if (!w.peek) notices = []; return reply(res, 200, { ...d, push: 1 }); }" },
  { name: 'notice-dirty', file: 'server.mjs', sect: 'srv', want: ['[4a]'], why: 'peek 的提示也算「变了」',
    from: '  if (!peek && d.notices && d.notices.length) return true;', to: '  if (d.notices && d.notices.length) return true;' },
  { name: 'close-not-cleared', file: 'server.mjs', sect: 'srv', want: ['[1d]'], why: '客户端断开了，挂着的请求不清',
    from: "  res.on('close', () => { if (waiters.has(w)) { waiters.delete(w); clearTimeout(w.t); } });", to: '' },
  { name: 'books-shared', file: 'server.mjs', sect: 'srv', want: ['[1r]'], why: '本机和手机共用一份记账表（第 1 条原样）',
    from: '  const bk = books[rem ? 1 : 0], { stSess, stGlob, stGone } = bk;', to: '  const bk = books[0], { stSess, stGlob, stGone } = bk;' },
  { name: 'gap-off', file: 'server.mjs', sect: 'srv', want: ['[1g]'], why: '扫描节流失效（要扫就马上扫）',
    from: '    const due = Math.max(min, Math.min(SCAN_GAP_MS, SCAN_GAP_MS - (Date.now() - scanAt)));', to: '    const due = 0;' },
  { name: 'fp-ignores-sessions', file: 'server.mjs', sect: 'srv', want: ['[2]'], why: '指纹不看会话（会话变了也当没变）',
    from: '&& fp[0] === fpLast[0] && fp[1] === fpLast[1] &&', to: '&& fp[1] === fpLast[1] &&' },
  { name: 'notices-twice', file: 'server.mjs', sect: 'srv', want: ['[4c]'], why: '同一拍两份本机页面都拿到同一批提示',
    from: ' if (out.notices.length) built.set(key, { ...out, notices: [] });', to: '' },
  { name: 'cut-restores', file: 'ui.html', sect: 'cut', want: ['[13]', '[14b]'], why: '收下以后断了，当没发出去、把字还回输入框',
    from: 'if (acc) return { ok: true, delivered: false, cut: true }; ', to: '' },
  { name: 'poll-no-late', file: 'ui.html', sect: 'cut', want: ['[14a]'], why: '长轮询等多久都不自己掐',
    from: 'const late = ac && setTimeout(() => ac.abort(), PUSH_WAIT + PUSH_LATE);', to: 'const late = null;' },
];
if (MUT) {
  const only = MUT.includes('=') ? new Set(MUT.split('=')[1].split(',')) : null, src = path.dirname(SERVER);
  fs.mkdirSync(path.join(HERE, 'tmp'), { recursive: true });       // 新开的工作树里还没有 test/tmp：mkdtempSync 不建上一层（12/16 Astra 审 6；mutants-sync 第 5 节守着）
  let caught = 0, missed = 0;
  for (const m of MUTANTS.filter((x) => !only || only.has(x.name))) {
    const dir = fs.mkdtempSync(path.join(HERE, 'tmp', 'pmut-' + m.name + '-'));
    for (const f of fs.readdirSync(src)) if (/\.(mjs|html)$/.test(f) && fs.statSync(path.join(src, f)).isFile()) fs.copyFileSync(path.join(src, f), path.join(dir, f));
    const t = fs.readFileSync(path.join(dir, m.file), 'utf8'), n = t.split(m.from).length - 1;
    if (n !== 1) { console.log(`✗ 改坏版 ${m.name}：原文在 ${m.file} 里出现 ${n} 次（要正好 1 次）`); missed++; fs.rmSync(dir, { recursive: true, force: true }); continue; }
    fs.writeFileSync(path.join(dir, m.file), t.replace(m.from, () => m.to));
    const out = await new Promise((res) => { let o = ''; const c = spawn(process.execPath, [new URL(import.meta.url).pathname, path.join(dir, 'server.mjs')], { env: { ...process.env, P_SECT: m.sect, P_PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'pipe'] });
      c.stdout.on('data', (d) => (o += d)); c.stderr.on('data', (d) => (o += d)); c.on('exit', (code) => res({ code, o })); });
    fs.rmSync(dir, { recursive: true, force: true });
    const reds = out.o.split('\n').filter((l) => l.startsWith('✗ ')).map((l) => l.slice(2, 60));
    const hit = m.want.some((w) => reds.some((r) => r.startsWith(w)));
    if (hit && out.code !== 0) caught++; else missed++;
    console.log(`${hit && out.code !== 0 ? '✓' : '✗'} 改坏版 ${m.name}（${m.why}）：${hit ? '抓到' : '没抓到'}，红 ${reds.length} 条：${reds.join(' ｜ ') || '（无）'}`);
  }
  console.log(`push.test 改坏版 ${caught + missed} 个：抓到 ${caught}，漏 ${missed}`);
  process.exit(missed ? 1 : 0);
}

const SCANF = path.join(HERE, 'tmp', 'push-scan-' + process.pid + '.json');
const sb = await startSandbox({ server: SERVER, port: PORT, sessions: 6, label: 'push', config: { remote: { on: true, hosts: [HOST] } },
  nodeArgs: ['--import', new URL('../bench/scan-count.mjs', import.meta.url).href], env: { SCAN_COUNT_FILE: SCANF } });
const health = async () => (await (await fetch(sb.url + '/health')).json());
let browser = null, bs = null;
try {
  await sleep(2500);
  const v0 = (await sb.get('/api/state?v=0')).v;

  if (SECT.has('srv')) {
  // ── 服务端：长轮询 ──
  // [1] 什么都没变：挂着，不立刻回；挂满 wait 才回，带 push: 1
  {
    const cur = (await sb.get('/api/state?v=' + v0)).v;
    const { r, ms } = await timed(sb.get('/api/state?v=' + enc(cur) + '&wait=4000'));
    ok(ms >= 3500 && r.push === 1 && (r.changed || []).length === 0, '[1] 没变化时 wait=4000 挂着约 4 秒才回、带 push: 1、changed 是空的', { ms, push: r.push, changed: (r.changed || []).length, keys: Object.keys(r) });
  }
  // [1r] 本机页面 + 手机网页（远程端口）同时挂着：什么都没变时两条都挂满（两边的整份不一样：remote 只给本机，不能互相叫醒）
  {
    const ph = await sb.pairRemote(HOST);
    const lv = (await sb.get('/api/state?v=0&f=1')).v, rv = ((await ph.get('/api/state?v=0')).body || {}).v;
    const [a, b] = await Promise.all([timed(sb.get('/api/state?v=' + enc(lv) + '&f=1&wait=4000')), timed(ph.get('/api/state?v=' + enc(rv || '0') + '&wait=4000'))]);
    const rb = b.r.body || {};
    ok(!!ph.cred && a.ms >= 3500 && b.ms >= 3500 && a.r.push === 1 && rb.push === 1 && !(a.r.changed || []).length && !(rb.changed || []).length,
      '[1r] 本机 wait=4000 + 远程端口 wait=4000 一起挂：没变化时两条都挂满约 4 秒（不互相叫醒）', { paired: !!ph.cred, local: { ms: a.ms, push: a.r.push, keys: Object.keys(a.r) }, remote: { code: b.r.code, ms: b.ms, push: rb.push, keys: Object.keys(rb) } });
  }
  // [1d] 客户端断开：服务端挂着的那几条马上清掉（/health 的 waiting）
  {
    const h0 = (await health()).waiting, cur = (await sb.get('/api/state?v=0&peek=1')).v;
    const acs = [0, 1, 2].map(() => new AbortController());
    const ps = acs.map((ac) => fetch(sb.url + '/api/state?v=' + enc(cur) + '&peek=1&wait=20000', { headers: { 'x-ccboard': sb.token }, signal: ac.signal }).catch(() => null));
    await sleep(500); const h1 = (await health()).waiting;
    for (const ac of acs) ac.abort(); await Promise.all(ps); await sleep(300);
    const h2 = (await health()).waiting;
    ok(h0 === 0 && h1 === 3 && h2 === 0, '[1d] 三条 wait=20000 挂着时 /health 的 waiting 是 3；客户端断开 0.3 秒后回到 0（挂着的请求清掉了）', { h0, h1, h2 });
  }
  // [2] 挂着的时候记录里追加一轮：马上回，带着这一轮（不等 wait 满、也不等界面下一拍）
  {
    const lat = [];
    for (let i = 0; i < 3; i++) {
      const cur = (await sb.get('/api/state?v=' + v0)).v, tok = 'PW' + i + '-' + Date.now().toString(36);
      const p = timed(sb.get('/api/state?v=' + enc(cur) + '&wait=15000'));
      await sleep(700);
      const t0 = Date.now(); sb.append('s0' + i, sb.R.now(sb.R.human('推一下 ' + i)), sb.R.now(sb.R.final(tok + ' 做完了。')));
      const { r } = await p; const got = JSON.stringify(r.changed || []).includes(tok);
      lat.push(got ? Date.now() - t0 : Infinity);
    }
    ok(lat.every((x) => x < 1200) && med(lat) < 700, '[2] 挂着时记录追加一轮：长轮询带着这一轮回来，3 次都在 1.2 秒内、中位 < 0.7 秒（原来要等界面 1.5 秒一拍）', { lat });
  }
  // [3] 老读法不变：不带 v 的整份没有 push；不带 wait 的 v 读法立刻回、也没有 push
  {
    const full = await sb.get('/api/state?peek=1');
    const { r, ms } = await timed(sb.get('/api/state?v=' + v0 + '&peek=1'));
    ok(Array.isArray(full.sessions) && full.peek === true && !('push' in full) && ms < 1500 && !('push' in r), '[3] 不带 wait 的两种老读法照旧：立刻回、不带 push、peek=1 回 peek: true', { ms, fullPush: full.push, rPush: r.push });
  }
  // [4] peek=1 只看不取（挂着也一样）；不带 peek 的长轮询有提示就马上回、并取走
  {
    await sb.get('/api/state?v=0');                                       // 先把已有的提示取走
    const sid = sb.S.s05.sid, a = await sb.post('/api/archive', { sid });  // 夹具进程是 /bin/sleep：8 秒后停它会失败 → 「没归档成」提示
    let n = null; for (let i = 0; i < 40 && !n; i++) { await sleep(500); const st = await sb.get('/api/state?peek=1'); if ((st.notices || []).length) n = st.notices; }
    const cur = (await sb.get('/api/state?v=0&peek=1')).v;
    const { r: pw, ms: pms } = await timed(sb.get('/api/state?v=' + enc(cur) + '&peek=1&wait=3000'));
    const still = await sb.get('/api/state?peek=1');
    ok(a.ok && n && n.length === 1 && pms >= 2500 && pw.peek === true && (pw.notices || []).length === 1 && (still.notices || []).length === 1, '[4a] peek=1&wait=3000 挂满（≥ 2.5 秒，提示不算「变了」）、回 peek: true、带着提示、提示原样留着（再读 peek=1 还在）', { a, n, ms: pms, pwPeek: pw.peek, pwN: (pw.notices || []).length, still: (still.notices || []).length });
    const cur2 = (await sb.get('/api/state?v=0&peek=1')).v;
    const { r: take, ms } = await timed(sb.get('/api/state?v=' + enc(cur2) + '&wait=10000'));
    const after = await sb.get('/api/state?peek=1');
    ok(ms < 1500 && (take.notices || []).length === 1 && take.push === 1 && (after.notices || []).length === 0, '[4b] 不带 peek 的长轮询：有提示就马上回、带走提示（之后 peek=1 读不到了）', { ms, take: (take.notices || []).length, push: take.push, after: (after.notices || []).length });
  }
  // [4c] 两份本机页面都挂着、同一拍来了提示：只有一份拿到（另一份照样被叫醒，因为卡片回到了墙上，但提示是空的）
  {
    const a = await sb.post('/api/archive', { sid: sb.S.s04.sid });
    await sleep(1000);                                                    // 卡片先下墙（归档中）：这一下的变化不算进来
    const cur = (await sb.get('/api/state?v=0&peek=1')).v;
    const two = await Promise.all([0, 1].map(() => timed(sb.get('/api/state?v=' + enc(cur) + '&wait=20000'))));
    const ns = two.map((x) => (x.r.notices || []).length);
    ok(a.ok && ns[0] + ns[1] === 1 && two.every((x) => x.ms > 5000), '[4c] 两份不带 peek 的长轮询一起挂着，「没归档成」那条提示只有一份拿到', { a, notices: ns, ms: two.map((x) => x.ms) });
  }
  }

  // ── 服务端：/api/send 的 stream ──（界面那两段也要这个窗口）
  const nb = await sb.post('/api/new', { prompt: 'PSETUP', cwd: '~', provider: 'claude' });
  for (let i = 0; i < 100 && !bs; i++) { await sleep(200); const st = await sb.get('/api/state?peek=1'); bs = st.sessions.find((s) => s.tmux === nb.name && s.channel === 'tmux' && s.status === 'idle' && /REPLY-PSETUP/.test(JSON.stringify(s))) || null; }
  ok(nb.ok && bs, '[5] 试验 tmux 窗口（假 claude）上墙、能回话', { nb, bs: !!bs });
  if (bs && SECT.has('srv')) {
    // [1g] 扫描节流：一条长轮询挂着、记录每 20 毫秒写一行、中间还发了几句话（发话前锁里那次扫描）——任意两次扫描至少隔 SCAN_GAP_MS（250 毫秒）
    {
      let stop = false;
      const hang = (async () => { let v = (await sb.get('/api/state?v=0&peek=1')).v; while (!stop) { const r = await sb.get('/api/state?v=' + enc(v) + '&peek=1&wait=3000'); v = r.v || v; } })();
      await sleep(300);
      const t0 = Date.now(); let nw = 0;
      const wt = setInterval(() => sb.append('s0' + (nw++ % 4), sb.R.now(sb.R.tool()), sb.R.now(sb.R.result())), 20);
      const sends = [];
      for (let i = 0; i < 3; i++) { sends.push(await sb.post('/api/send', { sid: bs.sid, text: 'PG' + i + '-' + Date.now().toString(36) })); await sleep(300); }
      while (Date.now() - t0 < 5000) await sleep(100);
      clearInterval(wt); const t1 = Date.now(); stop = true; await hang; await sleep(1200);
      let sc = { at: [] }; try { sc = JSON.parse(fs.readFileSync(SCANF, 'utf8')); } catch {}
      const at = sc.at.filter((x) => x >= t0 && x <= t1), gaps = at.slice(1).map((x, i) => x - at[i]);
      const perSec = at.length / ((t1 - t0) / 1000);
      ok(at.length >= 8 && gaps.every((g) => g >= 245) && perSec <= 4.2 && sends.every((s) => s.ok), '[1g] 一直在写 + 发话：任意两次扫描至少隔 250 毫秒（最多每秒 4 拍），扫描照样在跑', { scans: at.length, perSec: Math.round(perSec * 100) / 100, minGap: gaps.length ? Math.min(...gaps) : null, under: gaps.filter((g) => g < 245).length, sends: sends.map((s) => s.ok) });
    }
    const res = await fetch(sb.url + '/api/send', { method: 'POST', headers: { 'x-ccboard': sb.token, 'content-type': 'application/json' }, body: JSON.stringify({ sid: bs.sid, text: 'PS1-stream', stream: true }) });
    const lines = (await res.text()).trim().split('\n').map((l) => { try { return JSON.parse(l); } catch { return { bad: l }; } });
    ok(/ndjson/.test(res.headers.get('content-type') || '') && lines.length === 2 && lines[0].stage === 'accepted' && lines[1].ok === true && lines[1].delivered === true, '[6a] /api/send stream：先一行 {"stage":"accepted"}，最后一行 {ok: true, delivered: true}', { type: res.headers.get('content-type'), lines });
    const plain = await sb.post('/api/send', { sid: bs.sid, text: 'PS2-plain' });
    ok(plain.ok === true && plain.delivered === true && !('stage' in plain), '[6b] 不带 stream 的老读法照旧一次回 {ok, delivered}（手机、脚本用的）', plain);
    const bad = await fetch(sb.url + '/api/send', { method: 'POST', headers: { 'x-ccboard': sb.token, 'content-type': 'application/json' }, body: JSON.stringify({ sid: 'nope-nope-nope', text: 'x', stream: true }) }).then((r) => r.text());
    const bl = bad.trim().split('\n').map((l) => { try { return JSON.parse(l); } catch { return {}; } });
    ok(bl.length === 1 && bl[0].ok === false && /不在/.test(bl[0].error || ''), '[6c] stream 发给不在的会话：不回 accepted，只有一行失败（带原因）', bl);
  }

  // ── 界面 ──
  if (SECT.has('ui') || SECT.has('cut')) {
  browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1520, height: 950 } }); const pg = await ctx.newPage();
  const errs = []; pg.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
  const reqs = []; pg.on('request', (q) => { if (q.url().includes('/api/state')) reqs.push({ at: Date.now(), wait: /[?&]wait=/.test(q.url()) }); });
  await pg.goto(sb.page + '&lang=zh');
  await pg.waitForFunction(() => document.querySelectorAll('#stage .card').length >= 5, null, { timeout: 20000 });
  await sleep(2500);
  if (bs) await pg.waitForFunction((sid) => !!document.querySelector('.card[data-sid="' + sid + '"]'), bs.sid, { timeout: 15000 });
  if (SECT.has('ui')) {
  ok(reqs.some((q) => q.wait), '[7] 界面在前台时带 wait 挂长轮询', { n: reqs.length, wait: reqs.filter((q) => q.wait).length });
  // [8] 推送到画面：记录追加一轮，5 次的中位 < 0.8 秒（定时拉是 1.5 秒一拍）
  {
    const lat = [];
    for (let i = 0; i < 5; i++) {
      const tok = 'PU' + i + '-' + Date.now().toString(36);
      await pg.evaluate((t) => { window.__p = new Promise((res) => { const mo = new MutationObserver(() => { if (document.getElementById('stage').textContent.includes(t)) { mo.disconnect(); res(Date.now()); } }); mo.observe(document.body, { subtree: true, childList: true, characterData: true }); setTimeout(() => res(null), 8000); }); }, tok);
      const t0 = Date.now(); sb.append('s0' + (i % 5), sb.R.now(sb.R.human('画面 ' + i)), sb.R.now(sb.R.final(tok + ' 做完了。')));
      const t1 = await pg.evaluate(() => window.__p); lat.push(t1 ? t1 - t0 : Infinity);
      await sleep(400 + i * 230);
    }
    ok(med(lat) < 800 && lat.every((x) => x < 2500), '[8] 推送：记录追加一轮到墙上出现，5 次中位 < 0.8 秒、每次 < 2.5 秒', { lat });
  }
  // [9] 回车立刻上卡 + 三种勾按顺序出现：🕓 → ✓ → ✓✓
  if (bs) {
    const t = 'PT-' + Date.now().toString(36);
    const r = await pg.evaluate(async ({ sid, t }) => {
      const card = document.querySelector('.card[data-sid="' + sid + '"]'), ta = card._rp.querySelector('textarea'), you = card.querySelector('.you');
      const seq = []; const note = () => { const m = you.querySelector('.st'); const st = you.textContent.includes(t) && m ? m.dataset.st : null; if (st && seq[seq.length - 1] !== st) seq.push(st); };
      const mo = new MutationObserver(note); mo.observe(card, { subtree: true, childList: true, characterData: true, attributes: true });
      ta.value = t; const t0 = performance.now();
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await new Promise((res) => requestAnimationFrame(() => res()));
      const first = { ms: performance.now() - t0, has: you.textContent.includes(t), st: (you.querySelector('.st') || {}).dataset?.st || null };
      for (let i = 0; i < 120 && seq[seq.length - 1] !== 'seen' && seq[seq.length - 1] !== 'fail'; i++) await new Promise((res) => setTimeout(res, 100));
      mo.disconnect(); return { first, seq, tip: (you.querySelector('.st') || {}).title || '' };
    }, { sid: bs.sid, t });
    ok(r.first.has && r.first.ms < 100 && r.first.st === 'sending', '[9a] 回车那一帧「你」那一行就是这句、带 🕓（发送中），不等服务', r.first);
    ok(JSON.stringify(r.seq) === '["sending","accepted","seen"]' && r.tip === '终端里看到了', '[9b] 三种勾按顺序：sending 🕓 → accepted ✓（服务器收下了）→ seen ✓✓（终端里看到了）', r);
    const agy = await pg.evaluate(() => ({ agy: youHTML({ provider: 'antigravity' }, { st: 'seen', text: 'x' }), claude: youHTML({ provider: 'claude' }, { st: 'seen', text: 'x' }) }));
    ok(!/终端里看到了/.test(agy.agy) && /它报了在忙/.test(agy.agy) && /终端里看到了/.test(agy.claude), '[9c] Antigravity 的 ✓✓ 提示写「它报了在忙」，不说「终端里看到了」（它只报忙闲，没核这一句）；Claude 的照旧', agy);
  }
  // [10] 失败可见：服务回没发出去 → ⚠ + 原因、字还回输入框、卡上有一句红字
  if (bs) {
    await sleep(1500);
    await pg.route('**/api/send', (route) => route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: '{"stage":"accepted"}\n{"ok":false,"error":"测试：tmux 没应答"}\n' }));
    const t = 'PF-' + Date.now().toString(36);
    const r = await pg.evaluate(async ({ sid, t }) => {
      const card = document.querySelector('.card[data-sid="' + sid + '"]'), ta = card._rp.querySelector('textarea');
      for (const n of card.querySelectorAll(':scope > .note')) n.remove();
      ta.value = t; ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      for (let i = 0; i < 50 && !card.querySelector('.you .st[data-st="fail"]'); i++) await new Promise((res) => setTimeout(res, 100));
      const m = card.querySelector('.you .st');
      return { st: m && m.dataset.st, tip: m && m.title, you: card.querySelector('.you').textContent, back: ta.value, note: (card.querySelector(':scope > .note.err') || {}).textContent || '' };
    }, { sid: bs.sid, t });
    await pg.unroute('**/api/send');
    ok(r.st === 'fail' && /测试：tmux 没应答/.test(r.tip || '') && r.you.includes(t) && r.back === t && /测试：tmux 没应答/.test(r.note), '[10] 没发出去：「你」那一行 ⚠ 带原因、字还回输入框、卡上一句红字（不静默）', r);
  }
  // [11] 推送断了退回轮询：带 wait 的请求一律掐断 → 照旧在几秒内画出新的一轮，之后的请求不带 wait、隔约 1.5 秒一次；放开以后重新挂上长轮询
  {
    await pg.route(/\/api\/state\?.*wait=/, (route) => route.abort('connectionreset'));
    const r0 = reqs.length;
    await pg.evaluate(() => window.dispatchEvent(new Event('blur')));   // 掐掉正挂着的那一条：重挂的那一次撞上断线
    await sleep(2000);
    const tok = 'PB-' + Date.now().toString(36), t0 = Date.now();
    await pg.evaluate((t) => { window.__p = new Promise((res) => { const mo = new MutationObserver(() => { if (document.getElementById('stage').textContent.includes(t)) { mo.disconnect(); res(Date.now()); } }); mo.observe(document.body, { subtree: true, childList: true, characterData: true }); setTimeout(() => res(null), 10000); }); }, tok);
    sb.append('s01', sb.R.now(sb.R.human('断了也要到')), sb.R.now(sb.R.final(tok + ' 做完了。')));
    const t1 = await pg.evaluate(() => window.__p);
    await sleep(4000);
    const during = reqs.slice(r0), plain = during.filter((q) => !q.wait);
    const gaps = plain.slice(1).map((q, i) => q.at - plain[i].at);
    ok(t1 && t1 - t0 < 4000 && during.some((q) => q.wait) && plain.length >= 3 && gaps.every((g) => g > 900 && g < 2600), '[11a] 长轮询断了：退回定时拉（不带 wait、约 1.5 秒一次），新的一轮照样 4 秒内上墙', { lat: t1 ? t1 - t0 : null, plain: plain.length, waitTried: during.length - plain.length, gaps });
    await pg.unroute(/\/api\/state\?.*wait=/);
    const r1 = reqs.length; await sleep(19000);
    ok(reqs.slice(r1).some((q) => q.wait), '[11b] 放开以后（15 秒的退避过了）重新挂上长轮询', { after: reqs.slice(r1).length, wait: reqs.slice(r1).filter((q) => q.wait).length });
  }
  }
  if (SECT.has('cut') && bs) {
    const typeSend = (t) => pg.evaluate(({ sid, t }) => { const card = document.querySelector('.card[data-sid="' + sid + '"]'), ta = card._rp.querySelector('textarea');
      for (const n of card.querySelectorAll(':scope > .note')) n.remove();
      ta.value = t; ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); }, { sid: bs.sid, t });
    const look = () => pg.evaluate((sid) => { const card = document.querySelector('.card[data-sid="' + sid + '"]'), m = card.querySelector('.you .st');
      return { st: m && m.dataset.st, tip: m && m.title, you: card.querySelector('.you').textContent, back: card._rp.querySelector('textarea').value, note: (card.querySelector(':scope > .note') || {}).textContent || '' }; }, bs.sid);
    // [13] 收下（✓）以后连接断了：停在 ✓、写「没等到结果，去终端确认一下」，字不还回输入框（这句多半已经打进终端，再按回车就是两句）
    {
      await sleep(1500);
      await pg.route('**/api/send', (route) => route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: '{"stage":"accepted"}\n' }));
      const t = 'PC-' + Date.now().toString(36); await typeSend(t);
      let r = null; for (let i = 0; i < 50; i++) { await sleep(100); r = await look(); if (r.note) break; }
      await pg.unroute('**/api/send');
      ok(r.st === 'accepted' && r.you.includes(t) && r.back === '' && /没等到结果，去终端确认一下/.test(r.note) && /没等到结果/.test(r.tip || ''), '[13] stream 回过 accepted 就断了：停在 ✓、提示「没等到结果，去终端确认一下」、字不还回输入框', r);
    }
    // [14] 等太久自己掐：长轮询挂了 PUSH_WAIT + 10 秒（30 秒）还没回 → 掐掉、退回定时拉；stream 收下以后 30 秒没有结尾那行 → 同 [13]。两件同时等
    {
      await sleep(1500);
      const held = [], hangs = [];
      const hs = http.createServer((q, res) => { res.writeHead(200, { 'content-type': 'application/x-ndjson', 'access-control-allow-origin': '*' }); res.write('{"stage":"accepted"}\n'); hangs.push(res); });
      await new Promise((r) => hs.listen(0, '127.0.0.1', r));
      await pg.route(/\/api\/state\?.*wait=/, (route) => { held.push(route); });              // 不回也不断：一直挂着
      await pg.route('**/api/send', (route) => route.continue({ url: 'http://127.0.0.1:' + hs.address().port + '/send' }));   // 回一行 accepted 以后一直不结尾
      const r0 = reqs.length;
      await pg.evaluate(() => window.dispatchEvent(new Event('blur')));   // 掐掉正挂着的那一条，重挂的那一次被 held 住
      let tw = 0; for (let i = 0; i < 30 && !tw; i++) { await sleep(100); if (held.length) tw = Date.now(); }
      const t = 'PH-' + Date.now().toString(36), ts = Date.now(); await typeSend(t);
      let mid = null, r = null, tn = 0;
      for (let i = 0; i < 360; i++) { await sleep(100); r = await look(); if (!mid && Date.now() - ts > 20000) mid = r; if (r.note && !tn) tn = Date.now(); if (tn && reqs.slice(r0).some((q) => !q.wait && q.at > tw + 25000)) break; }
      const plain = reqs.slice(r0).filter((q) => !q.wait), firstPlain = plain.length ? plain[0].at - tw : null;
      ok(tw && firstPlain !== null && firstPlain >= 29000 && firstPlain <= 33500, '[14a] 长轮询 30 秒没回：自己掐掉、退回定时拉（第一条不带 wait 的在挂上后 29–33.5 秒）', { held: held.length, firstPlain, plain: plain.length });
      ok(mid && mid.st === 'accepted' && !mid.note && r.st === 'accepted' && r.back === '' && /没等到结果/.test(r.note) && tn - ts >= 28000 && tn - ts <= 34000, '[14b] stream 收下以后 30 秒没有结尾：20 秒时还是 ✓、没提示；约 30 秒停在 ✓ + 「没等到结果」、字不还回去', { mid, end: r, noteAt: tn ? tn - ts : null });
      await pg.unroute(/\/api\/state\?.*wait=/); await pg.unroute('**/api/send');
      for (const q of held) await q.abort().catch(() => {});
      for (const x of hangs) x.destroy(); hs.close();
    }
  }
  ok(errs.length === 0, '[12] 页面没报错', errs);
  await ctx.close();
  }
} finally {
  if (browser) await browser.close();
  await sb.stop();
  try { fs.unlinkSync(SCANF); } catch {}
}
console.log(`push.test ${pass + fail} 项：过 ${pass}，红 ${fail}（${path.relative(process.cwd(), SERVER) || SERVER}）`);
process.exit(fail ? 1 : 0);
