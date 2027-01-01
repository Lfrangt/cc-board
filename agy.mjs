// Google Antigravity CLI（agy）接进总控台用的纯规则，加一个给 agy 状态栏调用的取数小脚本（node agy.mjs tap <文件>）。
//
// 合规（11/24 订阅条款调研，路线 B）：总控台只替他开一个官方 agy 终端，
// 由他本人用。不碰 agy 的登录凭证、不包 agy -p、不让别的窗口或自动化替他往 agy 里打字。所以：
//   · 开 Antigravity 窗口、往里发话、点它的选择框，只认他本人：带 Origin 的界面请求，或配过对的手机（远程端口）。
//     这是防总控台自己的自动化（自动续跑、保温、别的窗口 curl /api/new）误碰，不是防有人故意伪造 Origin 头。
//   · 自动续跑、保温、自动点信任框都不碰它（autopilot.mjs 只认 claude；保温只看 Claude 的记录；autoTrust 不对它起）。
//   · 例外：config.json 的 antigravityAuto 设成 true 时，
//     server.mjs 的 agyHuman() 就让别的窗口和总控台的自动化也过这道门（开、发话、点选择框、接回、停掉）；
//     不是他本人开的窗口加 --dangerously-skip-permissions（跟前没人点「允许」），新文件夹的信任屏也替它点（agyTrustScreen）。默认关；自动续跑、保温、自动收工照旧不碰它。
//
// 忙 / 闲不读屏幕也不猜：agy 1.5.18 的 statusLine 每次状态变就把一份 JSON 从 stdin 交给一条命令（sh -c，≤ 300 ms 一次，5 秒超时）。
// 总控台开窗口时用 --settings <本窗口的设置文件> 只给这一个会话挂上 statusLine（不改他全局的 agy 设置），命令就是下面的 tap：
// 把那份 JSON 去掉邮箱、写成 <数据目录>/agy/<tmux 名>.tap.json（先写临时文件再改名，读的一方读不到半份）。
// 交付的正文读 agy 自己的对话记录 brain/<会话号>/.system_generated/logs/transcript.jsonl（格式出自第三方解析器，本机还没有真样本）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

export const AGY_BUSY = new Set(['working', 'tool_use', 'reviewing']);     // reviewing 的意思没核到：先当在忙（它没回到 idle 就不算交付）
export const AGY_IDLE = new Set(['idle', 'initializing', 'authenticating']);
const CID_RE = /^[\w-]{8,80}$/;                                           // 和 server.mjs 的 SID_RE 同一个写法：拼不出上一层

// 状态栏那份 JSON 里总控台要的几栏。email 不要（他的账号邮箱，不落盘、不进 /api/state）
export function slimTap(p, now = Date.now()) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const s = (v, n = 200) => (typeof v === 'string' ? v.slice(0, n) : null);
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const m = p.model && typeof p.model === 'object' ? p.model : {};
  const cw = p.context_window && typeof p.context_window === 'object' ? p.context_window : {};
  const quota = {};
  if (p.quota && typeof p.quota === 'object') {
    for (const [k, v] of Object.entries(p.quota).slice(0, 8)) {
      if (!/^[\w-]{1,32}$/.test(k) || !v || typeof v !== 'object') continue;
      quota[k] = { left: num(v.remaining_fraction), resetAt: s(v.reset_time, 40), resetIn: num(v.reset_in_seconds) };
    }
  }
  return {
    at: now, state: s(p.agent_state, 32), cid: s(p.conversation_id, 80) || null, session: s(p.session_id, 80) || null,
    transcript: s(p.transcript_path, 1024) || null, cwd: s(p.cwd, 1024) || s(p.workspace, 1024) || null,
    model: s(m.id, 80) || null, modelName: s(m.display_name, 80) || null, effort: s(m.effort, 32) || null,
    ctx: num(cw.used_percentage), quota, plan: s(p.plan_tier, 40) || null, version: s(p.version, 40) || null,
    confirm: p.tool_confirmation_pending === true, queued: num(p.pending_input_count) || 0, tasks: num(p.task_count) || 0,
  };
}

// 状态栏上显示的那一行（他在 agy 终端底下看到的）：模型、上下文、Gemini 5 小时 / 周额度还剩多少
export function tapLine(t) {
  if (!t) return '';
  const pct = (v) => (typeof v === 'number' ? Math.round(v * 100) + '%' : null);
  const parts = [t.modelName || t.model, typeof t.ctx === 'number' ? '上下文 ' + Math.round(t.ctx) + '%' : null];
  const g5 = t.quota && t.quota['gemini-5h'], gw = t.quota && t.quota['gemini-weekly'];
  if (g5 && pct(g5.left)) parts.push('5h 剩 ' + pct(g5.left));
  if (gw && pct(gw.left)) parts.push('周剩 ' + pct(gw.left));
  return parts.filter(Boolean).join(' · ') + ' · 总控台在看';
}

// tap → 卡片上的状态。confirm（工具在等他点允许）= waiting；error = 闲着、带一条报错。没有 tap = null（还在起，不上墙）
export function agyStatus(t) {
  if (!t || typeof t.state !== 'string') return null;
  const at = new Date(t.at || Date.now()).toISOString();
  if (t.confirm) return { status: 'waiting', busy: true, halt: null };
  if (AGY_BUSY.has(t.state)) return { status: 'busy', busy: true, halt: null };
  if (t.state === 'error') return { status: 'idle', busy: false, halt: { kind: 'error', text: 'Antigravity 报错（去终端看）', at } };
  if (AGY_IDLE.has(t.state)) return { status: 'idle', busy: false, halt: null };
  return { status: 'idle', busy: false, halt: null };                     // 没见过的状态名：当闲着，不当交付（交付要记录里真有一段回复）
}

// /api/new、/api/send、/api/answer 对 Antigravity 的那道闸，和不接的参数。报错不忽略：悄悄丢掉，调用方会以为生效了（和写错档位同一个理由）
export function agyReject(o, human, models = null) {
  if (!human) return 'Antigravity 窗口只能由他本人从总控台界面（或配过对的手机）开、发话、点选择框、接回、删归档：总控台的自动化和别的窗口都不碰它（合规）；停掉另有一道（server.mjs 的 agyCloseGate：别的窗口照他的话关要带 why）';
  for (const [k, what] of [['tier', '档位'], ['effort', '强度（Antigravity 的强度写在模型名里）'], ['account', '账号'], ['brief', '派活单'], ['auto', 'auto']]) if (o[k] != null && o[k] !== '') return 'Antigravity 不接' + what + '（' + k + '）';
  if (o.codeMode != null && o.codeMode !== false) return 'Code Mode 只有 Claude Code 有';
  if (o.model != null && o.model !== '') {
    if (typeof o.model !== 'string' || !/^\w[\w.\-]{0,63}$/.test(o.model)) return 'Antigravity 的模型写法不对';   // 不许 - 开头：不然会被 agy 当成一个旗子
    if (Array.isArray(models) && models.length && !models.includes(o.model)) return 'Antigravity 没有这个模型：' + o.model;
  }
  return '';
}

// 开窗口的命令行：agy [--conversation <会话号>] [--model <id>] --settings <设置文件> [--dangerously-skip-permissions] [-i <任务>]
// skip：只给 antigravityAuto 打开时不是他本人开 / 接回的窗口
export function agyArgs({ bin, model, settings, text, cid, skip }) {
  const a = [bin];
  if (cid) a.push('--conversation', cid);
  if (model) a.push('--model', model);
  a.push('--settings', settings);
  if (skip) a.push('--dangerously-skip-permissions');
  if (text) a.push('-i', text);
  return a;
}

// 单引号包起来给 sh -c：数据目录 Application Support 中间有空格
export const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

// agy 1.5.20 在没信任过的文件夹里先弹这一屏（真机截的），带了 --dangerously-skip-permissions 也弹：
//   Do you trust the contents of this project? / > Yes, I trust this folder / No, exit / ↑/↓ Navigate · enter Confirm
// 只认屏幕上最后一个框：从最后一次出现的那句问话往下看，Yes 行带 > 光标、No 行不带，No 行之后只许空行、边框和那条提示，
// 提示之后只许 agy 的状态栏（「auto · 模型 · 强度」这种用 · 隔开的一两行）。上方残留旧信任屏、下面已是别的框或输入框时，回车会落到别的框上，所以认不准一律 false
const TRUST_Q = /^[\s│┃]*Do you trust the contents of this project\?[\s│┃]*$/;
const TRUST_NOTE = /^[\s│┃]*Antigravity CLI requires permission to read, edit, and execute files here\.?[\s│┃]*$/;
const TRUST_YES = /^[\s│┃]*>\s*Yes, I trust this folder[\s│┃]*$/;
const TRUST_NO = /^[\s│┃]*No, exit[\s│┃]*$/;
const TRUST_HINT = /^[\s│┃]*(?:↑\/↓\s+)?Navigate · enter Confirm[\s│┃]*$/;
const TRUST_BAR = /^[^>?❯]*\S\s·\s\S[^>?❯]*$/;
const blankish = (l) => /^[\s\u2500-\u257F]*$/.test(l);
export function agyTrustScreen(t) {
  const lines = String(t || '').split('\n');
  let q = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].includes('Do you trust the contents of this project?')) { q = i; break; }
  if (q < 0 || !TRUST_Q.test(lines[q])) return false;
  let i = q + 1;
  const skip = () => { while (i < lines.length && blankish(lines[i])) i++; };
  skip(); if (i < lines.length && TRUST_NOTE.test(lines[i])) { i++; skip(); }
  if (!TRUST_YES.test(lines[i] || '')) return false;
  i++; skip();
  if (!TRUST_NO.test(lines[i] || '')) return false;
  i++; skip();
  if (!TRUST_HINT.test(lines[i] || '')) return false;
  let bar = 0;
  for (i++; i < lines.length; i++) {
    if (blankish(lines[i])) continue;
    if (!TRUST_BAR.test(lines[i]) || ++bar > 2) return false;
  }
  return true;
}

// 本窗口的 --settings 文件内容：只挂一个 statusLine，命令是「node agy.mjs tap <本窗口的 tap 文件>」
export function agySettings(node, script, tapFile) {
  return { statusLine: { type: 'command', command: [node, script, 'tap', tapFile].map(shq).join(' ') } };
}

// agy models 的输出：一行一个「id<Tab>名字」。认不出的行跳过；一行都没认出 = null（当没取到，不当「没有模型」）
export function parseAgyModels(out) {
  const ids = [], labels = {};
  for (const line of String(out || '').split('\n')) {
    const m = line.match(/^(\w[\w.\-]{0,63})\t+(.+?)\s*$/);
    if (!m || labels[m[1]]) continue;
    ids.push(m[1]); labels[m[1]] = m[2].slice(0, 80);
  }
  return ids.length ? { ids, labels } : null;
}

// 把 agy models 的扁平清单按「基础模型 + 强度」归组（11/28 Khalil：先选模型，再选强度）：
// 「Gemini 4 Neon (High) / (XHigh) / (Medium) / (Low)」收成一个「Gemini 4 Neon」，强度排成 low → medium → high → xhigh；
// 括号里不是强度词的（如「Orchestrator (Neon / Carbon / Argon)」）不拆，原样当独立模型。
const AGY_EFFORTS = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const AGY_EFF_LBL = /^(.*\S)\s*\((off|none|minimal|low|medium|high|xhigh|max)\)$/i;
const AGY_EFF_ID = /^(.*\S)-(off|none|minimal|low|medium|high|xhigh|max)$/i;
export function groupAgyModels(ids, labels = {}) {
  if (!Array.isArray(ids) || !ids.length) return [];
  const list = [], byKey = new Map();
  const put = (key, label) => {
    let g = byKey.get(key);
    if (!g) { g = { id: key, label, rawEfforts: [], byEffort: {}, directId: null }; byKey.set(key, g); list.push(g); }
    return g;
  };
  for (const id of ids) {
    if (typeof id !== 'string' || !id) continue;
    const raw = labels && typeof labels[id] === 'string' && labels[id] ? labels[id] : id;
    const ml = raw.match(AGY_EFF_LBL), mi = !ml && raw === id ? id.match(AGY_EFF_ID) : null;
    const m = ml || mi;
    if (m) {
      const eff = m[2].toLowerCase(), baseLabel = m[1].trim();
      const key = id.toLowerCase().endsWith('-' + eff) ? id.slice(0, -(eff.length + 1)) : baseLabel;
      const g = put(key, baseLabel);
      if (!g.byEffort[eff]) { g.byEffort[eff] = id; g.rawEfforts.push(eff); }
    } else {
      const g = put(id, raw);
      if (!g.directId) g.directId = id;
    }
  }
  const rank = (e) => AGY_EFFORTS.indexOf(e);
  return list.map((g) => {
    const efforts = [...g.rawEfforts].sort((a, b) => rank(a) - rank(b));
    // agy 列 Gemini 时把推荐档放第一位（如 high, xhigh, medium, low），列 Claude 时按升序（low, medium, high）：
    // 非升序沿用 agy 排第一的；纯升序且有多档时优先 high（其次 medium），不让 Opus 默认落到 low
    const asc = g.rawEfforts.length > 1 && g.rawEfforts.every((e, i) => e === efforts[i]);
    const defaultEffort = !efforts.length ? null : asc ? (efforts.includes('high') ? 'high' : efforts.includes('medium') ? 'medium' : efforts[efforts.length - 1]) : g.rawEfforts[0];
    return { id: g.id, label: g.label, efforts, defaultEffort, byEffort: g.byEffort, ...(g.directId ? { directId: g.directId } : {}) };
  });
}

// 记录里「他说的话」：<USER_REQUEST> 里面那段（外面是 agy 附的元数据）；没有这个标签就原样
export function agyUserText(c) {
  const t = agyText(c);
  const m = t.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  return (m ? m[1] : t).trim();
}
export function agyText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(agyText).filter(Boolean).join('\n');
  if (c && typeof c === 'object' && typeof c.text === 'string') return c.text;
  return '';
}

// 对话记录可能在哪：tap 给的路径优先；再按会话号拼两种目录写法（antigravity-cli 是 1.5.x 的，antigravity 是 tap 在会话号为空时报过的写法）
export function transcriptCandidates(home, cid, tapPath) {
  const out = [];
  if (!cid || !CID_RE.test(cid)) return out;                              // 没有会话号时 tap 给的是 brain/.system_generated/…（拼漏了会话号那一段），不认
  if (typeof tapPath === 'string' && path.isAbsolute(tapPath) && tapPath.startsWith(path.join(home, '.gemini') + '/') && tapPath.endsWith('.jsonl') && tapPath.includes('/' + cid + '/') && !tapPath.split('/').includes('..')) out.push(tapPath);   // 只认 ~/.gemini/ 底下的
  for (const d of ['antigravity-cli', 'antigravity']) out.push(path.join(home, '.gemini', d, 'brain', cid, '.system_generated', 'logs', 'transcript.jsonl'));
  return [...new Set(out)];
}

// ── Droid / Antigravity 窗口的登记什么时候删（server.mjs 的 refreshPanes 每拍调 paneBeat 一次）──
// 每个窗口这一拍在不在，只看它自己住的那台 tmux（上次在哪台看到它就看哪台，没看到过就看 tmux/<名字>.sock），别的套接字成不成与它无关：
//   · 任何一台枚举成功、列表里有它 → 在，计数清零，记下 pid 和那台；
//   · 自己那台枚举成功、列表里没有它，或套接字文件确定不在，或上次见到的 pid 已死（ESRCH）→ 确定不在：计一拍、这一拍就下墙；
//   · 其余（超时、报错、pid 不知死活）→ 不确定：不计数、不清零。
// 删登记要连续 PANE_MISS_BEATS 拍确定不在、从第一次确定不在起过了 pruneMs、并且登记写下后过了 grace（正在开的 Antigravity 60 秒）。
// prev：上一拍交回的 state（{ 名字: { sock, pid, first?, n? } }），不改它。regs：{ 名字: { at, grace, home } }。
// socks：{ 套接字: { ok: true, panes: [{ name, pid }] } | { gone: true } | { unsure: true } }，没写的套接字当不确定。dead：确定已死的 pid。
// 交回 { state, drop: [{ name, n, first }], off: [名字], seen: { 名字: 'in' | 'out' | '?' } }。
export const LIST_DEADLINE_MS = 4000;   // 每台套接字枚举的截止：到点还没回就当这台这一拍不确定
export const LIST_KILL_MS = 1000;       // 截止时先 SIGTERM，过这么久还没退再 SIGKILL
export const PANE_MISS_BEATS = 3;
export function paneBeat(prev, { regs, socks, dead = [], now, pruneMs, beats = PANE_MISS_BEATS }) {
  const state = {}, drop = [], off = [], seen = {}, gone = new Set(dead), listed = new Map();
  for (const [sock, o] of Object.entries(socks || {})) if (o && o.ok && Array.isArray(o.panes)) for (const p of o.panes) if (p && !listed.has(p.name)) listed.set(p.name, { sock, pid: p.pid });
  for (const [name, reg] of Object.entries(regs || {})) {
    const p = prev && Object.hasOwn(prev, name) && prev[name] && typeof prev[name] === 'object' ? prev[name] : {};
    const hit = listed.get(name);
    if (hit) { state[name] = { sock: hit.sock, pid: hit.pid }; seen[name] = 'in'; continue; }
    const o = socks && socks[p.sock || (reg && reg.home)];
    const out = !!(o && (o.ok || o.gone)) || (Number.isInteger(p.pid) && p.pid > 1 && gone.has(p.pid));
    if (!out) { state[name] = { ...p }; seen[name] = '?'; continue; }
    const first = Number.isFinite(p.first) ? p.first : now, n = (Number.isFinite(p.n) ? p.n : 0) + 1;
    seen[name] = 'out'; off.push(name);
    const at = reg && reg.at, grace = (reg && reg.grace) || 0;
    if (n >= beats && now - first >= pruneMs && Number.isFinite(at) && now - at > grace) { drop.push({ name, n, first }); continue; }
    state[name] = { ...p, first, n };
  }
  return { state, drop, off, seen };
}

// droids.json / agys.json 读进来时：at 不是有限数字的（数字字符串、缺失、JSON 里的 null）改成读入那一刻的时间，从这时起照常走宽限。
// 改前这种登记永远不删（a.at + 6000 拼成字符串或得 NaN），null 例外（null + 6000 = 6000，第一拍不在就删）。原地改，交回 [[名字, 原来的 at]] 给调用方记日志
export function fixRegAt(regs, now) {
  const fixed = [];
  if (!regs || typeof regs !== 'object') return fixed;
  for (const [k, a] of Object.entries(regs)) if (a && typeof a === 'object' && !(typeof a.at === 'number' && Number.isFinite(a.at))) { fixed.push([k, a.at]); a.at = now; }
  return fixed;
}

// 只有 ESRCH 算确定死了；EPERM（别人的进程）、没有 pid 都不算
export function pidGone(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return false; } catch (e) { return e && e.code === 'ESRCH'; }
}

// 带截止的子进程：到 deadline 不论子进程退没退都交回 { ok: false, timedOut: true }，不让 Promise.all 等它；
// 同时对它（只对 spawn 出来的这个 pid）发 SIGTERM，killAfter 后还没退再 SIGKILL。execFile 的 timeout 只发 SIGTERM，而且要等子进程真退了才回调
export function runBounded(cmd, args, { env, deadline = LIST_DEADLINE_MS, killAfter = LIST_KILL_MS, maxBuffer = 8 << 20 } = {}) {
  return new Promise((resolve) => {
    let child = null, settled = false, timer = null, size = 0;
    const out = [], err = [];
    const finish = (r) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); resolve({ pid: (child && child.pid) || 0, ...r }); };
    const stop = (why) => {
      finish({ ok: false, out: '', err: why, timedOut: why === 'timeout' });
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => { if (child.exitCode === null && child.signalCode === null) try { child.kill('SIGKILL'); } catch {} }, killAfter);
    };
    try { child = spawn(cmd, args, { ...(env ? { env } : {}), stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { finish({ ok: false, out: '', err: String((e && e.message) || e) }); return; }
    timer = setTimeout(() => stop('timeout'), deadline);
    const take = (buf) => (c) => { size += c.length; if (size > maxBuffer) stop('maxBuffer'); else buf.push(c); };
    child.stdout.on('data', take(out)); child.stderr.on('data', take(err));
    child.on('error', (e) => finish({ ok: false, out: '', err: String((e && e.message) || e) }));
    child.on('close', (code, signal) => {
      const so = Buffer.concat(out).toString('utf8').replace(/\n$/, ''), se = Buffer.concat(err).toString('utf8').trim();
      finish({ ok: code === 0, out: so, err: se || (code === 0 ? '' : 'exit ' + (signal || code)) });
    });
  });
}
// 记录里的时间：认得出的日期字符串原样；数字按量级认秒 / 毫秒 / 微秒 / 纳秒；别的写法、超出范围的 = null
export function agyTs(v) {
  if (typeof v === 'string') return Number.isNaN(Date.parse(v)) ? null : v;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return null;
  const ms = v >= 1e17 ? v / 1e6 : v >= 1e14 ? v / 1e3 : v >= 1e11 ? v : v * 1000;   // 纳秒 / 微秒 / 毫秒 / 秒，按量级认（FIX-1：纳秒原来直接 new Date，toISOString 抛 RangeError，卡片冻住）
  const d = new Date(ms); return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// agy 自己记的步骤类型 → 卡片上「在做什么」那一格
const STEP_LINE = { CODE_ACTION: '改文件', VIEW_FILE: '读文件', LIST_DIRECTORY: '看目录', GREP_SEARCH: '搜代码', RUN_COMMAND: '跑命令', SEARCH_WEB: '搜网页', ASK_QUESTION: '问你' };
export const agyStepLine = (d) => STEP_LINE[d.type] || (Array.isArray(d.tool_calls) && d.tool_calls[0] && typeof d.tool_calls[0].name === 'string' ? d.tool_calls[0].name.replace(/_/g, ' ').slice(0, 40) : null);
export const agyEdit = (d) => d.type === 'CODE_ACTION' || (Array.isArray(d.tool_calls) && d.tool_calls.some((x) => x && /write|replace|edit|create/i.test(String(x.name || ''))));

// ── 状态栏调用的那条命令：node agy.mjs tap <文件> ──
// 读 stdin 的 JSON，去掉邮箱写成 <文件>（临时文件 + 改名），打印一行状态给 agy 显示。出了任何错都只打印空串、退出 0：
// 状态栏坏了不能连累他在 agy 里干活
async function tapMain(file) {
  let line = '';
  try {
    const chunks = []; for await (const c of process.stdin) chunks.push(c);
    const t = slimTap(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    if (t && file) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.' + process.pid + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(t)); fs.renameSync(tmp, file);
      line = tapLine(t);
    }
  } catch {}
  process.stdout.write(line);
}
const isMain = () => { try { return fs.realpathSync(process.argv[1] || '') === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };   // 数据目录有空格：import.meta.url 里是 %20，不能拿字符串比
if (process.argv[2] === 'tap' && isMain()) tapMain(process.argv[3]);
