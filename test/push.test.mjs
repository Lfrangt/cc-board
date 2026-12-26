/**
 * [INPUT]: 依赖 ../server.mjs（或命令行给的另一份，改坏对照用）。不用 tmux、不开浏览器
 * [OUTPUT]: 逐项打印 ok / FAIL；退出码 0 = 全过。临时目录在系统临时目录，跑完删掉
 * [POS]: test/ 的「有变化就推」专测（12/26）：会话登记一换状态，服务马上扫、马上放行挂着的 GET /api/wait；不要紧的变化不放行；最后一句话还没落盘时不抢跑
 * [PROTOCOL]: 改了 server.mjs 的 watchReg / regChanged / noteRev / waitRev 要同步改这里
 */
// 用法：node test/push.test.mjs [server.mjs 的路径]      端口用 T_PORT 改（默认 5180，预览端口 +1000）
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import crypto from 'node:crypto'; import http from 'node:http';
import { spawn } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname), SERVER = path.resolve(process.argv[2] || path.join(HERE, '../server.mjs'));
const PORT = Number(process.env.T_PORT || 5180), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-push-'))), HOME = path.join(ROOT, 'home'), DATA = path.join(ROOT, 'data');
const SESS = path.join(HOME, '.claude/sessions'), PROJ = path.join(HOME, '.claude/projects', HOME.replace(/[^A-Za-z0-9]/g, '-'));
for (const d of [SESS, PROJ, DATA]) fs.mkdirSync(d, { recursive: true });
let pass = 0, fail = 0; const kids = [];
const ok = (c, name, extra = '') => { if (c) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };
const done = async (code) => { for (const k of kids) try { k.kill('SIGTERM'); } catch {} await sleep(200); fs.rmSync(ROOT, { recursive: true, force: true }); process.exit(code); };
process.on('SIGTERM', () => done(143)); process.on('SIGINT', () => done(130));

// 两个假会话：a 会被换状态，b 只用来证明不相干的写不惊动界面
const mk = (name) => { const p = spawn('sleep', ['600'], { stdio: 'ignore' }); kids.push(p); const sid = crypto.randomUUID(); return { name, sid, pid: p.pid, file: path.join(PROJ, sid + '.jsonl'), statusAt: Date.now() - 60000 }; };
const S = { a: mk('a'), b: mk('b') };
const reg = (s, status, extra = {}) => { if (status !== s.status) s.statusAt = Date.now(); s.status = status;
  fs.writeFileSync(path.join(SESS, s.pid + '.json'), JSON.stringify({ pid: s.pid, sessionId: s.sid, cwd: HOME, startedAt: Date.now() - 600000, kind: 'interactive', entrypoint: 'cli', name: s.name, nameSource: 'user', status, statusUpdatedAt: s.statusAt, ...extra })); };
const rec = (s, o) => fs.appendFileSync(s.file, JSON.stringify({ uuid: crypto.randomUUID(), sessionId: s.sid, cwd: HOME, timestamp: new Date().toISOString(), ...o }) + '\n');
const human = (s, t) => rec(s, { type: 'user', message: { role: 'user', content: t } });
const tool = (s) => rec(s, { type: 'assistant', message: { id: crypto.randomUUID(), role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'tool_use', content: [{ type: 'text', text: '先看一眼' }, { type: 'tool_use', id: crypto.randomUUID(), name: 'Read', input: { file_path: '/x' } }] } });
const say = (s, t) => rec(s, { type: 'assistant', message: { id: crypto.randomUUID(), role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn', content: [{ type: 'text', text: t }] } });
for (const s of Object.values(S)) { human(s, '看看这个'); tool(s); say(s, '看完了，都正常。'); reg(s, 'idle'); }

const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(TMUX|CLAUDE|CCBOARD_)/.test(k))), HOME, CCBOARD_PORT: String(PORT), CCBOARD_DATA: DATA, CCBOARD_TMUX_SOCKET: path.join(ROOT, 't.sock'), CCBOARD_WAIT_MS: '2500' };
const srv = spawn(process.execPath, [SERVER], { env, stdio: ['ignore', fs.openSync(path.join(ROOT, 'log'), 'w'), fs.openSync(path.join(ROOT, 'log'), 'a')] }); kids.push(srv);
let TOKEN = '';
const get = (p, h = {}) => fetch('http://127.0.0.1:' + PORT + p, { headers: { 'x-ccboard': TOKEN, ...h } });
const state = async () => (await get('/api/state?peek=1')).json(), of = async (s) => (await state()).sessions.find((x) => x.sid === s.sid);
const wait = async (r) => { const t = Date.now(), d = await (await get('/api/wait?r=' + encodeURIComponent(r))).json(); return { r: d.r, ms: Date.now() - t }; };
const settle = async () => { let r = (await wait('')).r; for (let i = 0; i < 8; i++) { const w = await wait(r); if (w.r === r) return r; r = w.r; } return r; };   // 等到一整个 2.5 秒都没变化
for (let i = 0; i < 60; i++) { try { if ((await get('/health')).ok) { TOKEN = fs.readFileSync(path.join(DATA, '.token'), 'utf8').trim(); if ((await state()).sessions.length === 2) break; } } catch {} await sleep(200); }
if (!TOKEN) { console.error('ABORT：服务起不来\n' + fs.readFileSync(path.join(ROOT, 'log'), 'utf8').slice(-1500)); await done(2); }

const noTok = await fetch('http://127.0.0.1:' + PORT + '/api/wait?r=');
ok(noTok.status === 403, '不带口令不给挂', String(noTok.status));
let r = await settle(); let t0 = Date.now(); const idle = await wait(r);
ok(idle.r === r && idle.ms >= 2300 && idle.ms < 4000, '没变化：挂满时限才回，号不变', JSON.stringify(idle));
const stale = await wait('00000000.3'); ok(stale.r === r && stale.ms < 300, '号是旧的（服务换过一台）：马上回现在的号', JSON.stringify(stale));

// 换状态：连着量 6 次。只靠 1.2 秒那一拍的话平均要 600 毫秒，6 次里最慢的几乎必过 500
const ms = [];
for (let i = 0; i < 6; i++) {
  await sleep(300 + i * 170); r = (await wait('')).r; const w = wait(r); await sleep(60);
  if (i % 2) say(S.a, '第 ' + i + ' 次做完了。'); else { human(S.a, '再来 ' + i); tool(S.a); }
  t0 = Date.now(); reg(S.a, i % 2 ? 'idle' : 'busy'); const d = await w; const s = await of(S.a);
  ms.push(d.r !== r && s.status === (i % 2 ? 'idle' : 'busy') && (i % 2 ? s.done === true : true) ? Date.now() - t0 : 9999);
}
console.log('  换状态到放行：' + ms.join(' / ') + ' ms');
ok(Math.max(...ms) < 500, '换状态 6 次：每次 0.5 秒内放行，放行时 /api/state 已经是新样子', ms.join(' / ') + ' ms');

// 最后一句话晚到：先歇下、700 毫秒后才落盘。放行的那一刻必须已经有交付
human(S.a, '晚到的'); tool(S.a); reg(S.a, 'busy'); r = await settle();
{ const w = wait(r); await sleep(60); t0 = Date.now(); reg(S.a, 'idle'); setTimeout(() => say(S.a, '晚到的也做完了。'), 700); const d = await w, at = Date.now() - t0, s = await of(S.a);
  ok(d.r !== r && s.done === true && /晚到的也做完了/.test(s.result || '') && at >= 700 && at < 1700, '最后一句话晚 0.7 秒落盘：等它到了才放行，不先推一个「空闲」', JSON.stringify({ at, done: s.done })); }

// 一直没有最后一句话：3 秒后照推
human(S.a, '断在半路'); tool(S.a); reg(S.a, 'busy'); r = await settle();
{ t0 = Date.now(); reg(S.a, 'idle'); let d; do d = await wait(r); while (d.r === r && Date.now() - t0 < 9000); const at = Date.now() - t0, s = await of(S.a);
  ok(d.r !== r && at >= 2800 && at < 5000 && s.alert && s.alert.kind === 'unfinished', '一直没有最后一句话：过了 3 秒照推，卡片是「没做完」', JSON.stringify({ at, alert: s.alert && s.alert.kind })); }

// 不要紧的：登记里别的字段重写、在跑的窗口又用了一个工具
reg(S.b, 'busy'); human(S.b, '忙着'); tool(S.b); r = await settle();
{ const w = wait(r); for (let i = 0; i < 8; i++) { reg(S.b, 'busy', { updatedAt: Date.now() }); tool(S.b); await sleep(200); } const d = await w;
  ok(d.r === r, '在跑的窗口又用了工具、登记里别的字段重写：不放行', JSON.stringify(d)); }

// 挂着的断了不留账：32 个名额断开以后还能挂
{ const kill = []; for (let i = 0; i < 32; i++) kill.push(http.get({ port: PORT, host: '127.0.0.1', path: '/api/wait?r=' + r, headers: { 'x-ccboard': TOKEN }, agent: false }).on('error', () => {}));
  await sleep(400); const full = await wait(r); for (const k of kill) k.destroy(); await sleep(300); const free = await wait(r);
  ok(full.ms < 300 && free.ms >= 2300, '同时最多挂 32 个，多的马上回；断开的把名额还回来', JSON.stringify({ full: full.ms, free: free.ms })); }

// 登记文件夹被删了重建：换一个盯
fs.rmSync(SESS, { recursive: true }); fs.mkdirSync(SESS); reg(S.a, 'idle'); reg(S.b, 'busy'); await sleep(3000); r = await settle();
{ const at = []; for (let i = 0; i < 6; i++) { await sleep(300 + i * 170); r = (await wait('')).r; const w = wait(r); await sleep(60);
    if (i % 2) say(S.a, '重建后第 ' + i + ' 次。'); else { human(S.a, '重建以后 ' + i); tool(S.a); }
    t0 = Date.now(); reg(S.a, i % 2 ? 'idle' : 'busy'); const d = await w; at.push(d.r !== r ? Date.now() - t0 : 9999); }
  ok(Math.max(...at) < 500, '登记文件夹删了重建：换一个盯，照样 0.5 秒内放行', at.join(' / ') + ' ms'); }

console.log(`\n结果：${pass} 过，${fail} 没过`); await done(fail ? 1 : 0);
