/**
 * [INPUT]: 不依赖别的本地文件（只用 node:fs）。server.mjs 把墙上的会话和各种读数（压力、判官的答案、岗位、tmux 读数、记录文件路径）交进来。
 * [OUTPUT]: 导出 parkMode()、pressureGo()、parkDue()、scanTimers()、timerState()、parkPaneGate()、pickBatch()、parkRound() 和几个 PARK_* 常量
 * [POS]: 闲窗口停放的影子阶段（12/13）：每轮把墙上的会话过一遍停放条件，只给出「会停 / 不停、为什么」。
 *        这里没有停进程、打字、写归档、改转发的入口：parkRound 拿到的依赖只有读的函数。真停放（乙）不在这一版。
 *        条件的先后：先读压力（不是 2 或 4 档就整轮只记一行），再过便宜的条件，再看判官已有的答案，再扫定时（异步、分块、有时间上限），
 *        最后才问小模型「在等谁」（每轮最多 1 次）和读 tmux 窗格（每轮最多 PARK_BATCH 个）。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs';

export const PARK_QUIET_MS = 2 * 3600000;        // E2：交付以后安静满 2 小时
export const PARK_PEER_MS = 2 * 3600000;         // E5：2 小时内和别的窗口来回说过话的不停
export const PARK_BATCH = 3;                     // 每轮最多读几个窗格（真停放时也是每批最多停几个）
export const PARK_ROUND_MS = 3000;               // 每轮扫定时的时间上限：到点没扫完的这一轮按有定时算，下一轮接着扫
export const PARK_SCAN_CHUNK = 1 << 20;          // 每块 1 MB，块与块之间让出事件循环
export const PARK_LINE_MAX = 32 << 20;           // 一行超过 32 MB 读不完：按有定时算（拿不准就不停）
export const WAKE_WINDOW_MS = 3700 * 1000;       // ScheduleWakeup 最长 3600 秒，再留 100 秒
export const MONITOR_WINDOW_MS = 24 * 3600000;   // Monitor 一天以内的都算还在

// config 的 autoPark：只认小写的 'shadow'。'on' 还没实现（真停放是乙），按 shadow 跑；别的值（'ON'、对象、数字、true）一律 off。
export function parkMode(v) {
  if (v === 'shadow' || v === 'on') return 'shadow';
  return 'off';
}
// 内存压力：kern.memorystatus_vm_pressure_level 只有 1 / 2 / 4。2、4 档才会停；1 档、读不到、别的值都不停
export const pressureGo = (p) => p === 2 || p === 4;

const H = (hold, why) => ({ hold, why });
// 一个会话这一轮能不能停。c 是 server.mjs 算好的读数（见 parkRound 的 ctx）。回：
//   { hold, why }：不停；{ need: 'scan' }：别的都过了，要扫定时（c.timers 没给）；{ need: 'ask' }：只差问小模型「在等谁」；{ ok: true, quiet }：规则都过了，还差读窗格
// 问完「在等谁」记什么（server.mjs 的 askWaitOn 用）。答出 unknown 和问不出来一样，failAt 记这一刻，JUDGE_RETRY_MS 内不重问。
// 12/13 代码审稿第 1 条：答出来的 unknown 原来记 failAt: 0，parkDue 每轮都回 need:'ask'，压力 2 档时每分钟问一次小模型、占着 judgeBusy。
export function waitOnRecord(at, v, err, now) {
  if (v && v.on !== 'unknown') return { at, v: v.on, why: v.why, failAt: 0, seen: now };
  return { at, v: 'unknown', why: v ? v.why : String(err || '').slice(0, 120), failAt: now, seen: now };
}
export function parkDue(s, c) {
  if (!s || s.provider !== 'claude') return H('provider', '只看 Claude 窗口');                                   // C6、E7：Antigravity、Codex、Droid 都不碰
  if (!s.tmux || !c.tmux) return H('not-tmux', '不在总控台的 tmux 里');                                             // E7：Ghostty 标签里的不停
  if (s.status !== 'idle' || s.ask || s.alert || !s.done || !s.result || !s.digest) return H('not-delivered', '没交付或不是闲着');   // C1
  const need = s.digest.need;
  if (need === 'reply') return H('yours', '待跟进：在等你');                                                        // C4
  if (need !== 'fyi' && need !== 'review') return H('need', '交付是 ' + String(need || '?'));                       // bg（后台还在跑）等都不停
  if (c.snoozed) return H('snoozed', '你点过「先放着」');
  const t0 = Date.parse(s.resultAt || ''); if (!t0) return H('not-delivered', '交付时间读不出');
  const last = Math.max(t0, Date.parse(s.lastAt || '') || 0, Number(s.statusAt) || 0);
  const quiet = c.now - last;
  if (!(quiet >= PARK_QUIET_MS)) return H('quiet', '安静不到 2 小时');                                              // E2
  if (c.watching) return H('watching', '你正看着总控台');                                                           // E4
  if (c.seat) return H('seat', '坐在岗位上（' + c.seat + '）');                                                     // E1
  if (c.chief) return H('chief', '总管');                                                                           // E10
  if (c.standing) return H('standing', '常设岗位（' + c.standing + '）');                                           // C5
  if (c.keepWarm) return H('keepwarm', '点名保温');                                                                 // E10
  if (c.kids > 0) return H('kids', '它开的 ' + c.kids + ' 个窗口还在墙上');                                         // C3
  if (c.autoArmed) return H('auto', '自动续跑在倒数');                                                              // E8
  if (c.subscribed) return H('subscribed', '有窗口在等它闲下来的通知');                                             // E13
  if (c.relayPending > 0) return H('relay', '转发队列里有给它的话');                                                // E5
  if (c.now - (Number(c.peerAt) || 0) < PARK_PEER_MS) return H('peer', '2 小时内和别的窗口说过话');                // E5
  if (!c.account) return H('account', '认不出它用的号');                                                            // E6
  if (!c.cwdOk) return H('cwd', '工作目录不在了');                                                                  // E7
  if (c.bgDirs) return H('bg', 'subagents / workflows 30 分钟内有动静');                                           // C2
  const j = c.judged;                                                                                               // C4：判官对这次交付的答案（自动收工那份，只读）
  if (!j || j.at !== String(s.resultAt) || !j.v || j.v === 'pending') return H('judge', '判官还没判这次交付');
  const v = j.v.verdict;
  if (v === 'yours') return H('yours', '判官说还有要你定的事');
  if (v !== 'done' && v !== 'waiting') return H('judge', '判官的答案认不出');
  if (c.timers === undefined) return { need: 'scan' };                                                              // C2：扫定时排在判官之后、问小模型之前
  if (c.timers !== 'none') return H('timers', c.timers === 'has' ? '有定时或后台任务' : '定时没扫完');
  if (v === 'waiting') {                                                                                            // C4b：只有「在等别的窗口」的才可能停
    const w = c.waitOn;
    if (!w || w.at !== String(s.resultAt) || (w.v === 'unknown' && c.now - (Number(w.failAt) || 0) >= c.retryMs)) return { need: 'ask' };
    if (w.v === 'pending') return H('waiton', '在问它在等谁');
    if (w.v !== 'peer') return H('waiting', '它在等' + ({ time: '某个时间', external: '外部的事', unknown: '（问不出来）' }[w.v] || '（认不出）'));
    if (!c.waitingPeerOn) return H('waiting-peer-off', '在等别的窗口（parkWaitingPeer 关着）');
  }
  return { ok: true, quiet };
}

// ── 定时扫描：整份记录倒不过来读，就从上次停下的位置往后读，按行边界记位置 ──
// 只认 assistant 行里的 tool_use 和 user 行里的 <task-notification>。拿不准一律算有定时（只会少停，不会多停）：
//   CronCreate 次数多于 CronDelete → 有；ScheduleWakeup（不是 stop）在 WAKE_WINDOW_MS 内 → 有；Monitor 在 MONITOR_WINDOW_MS 内 → 有；
//   后台 Bash（run_in_background）启动的次数多于 <task-notification> 的次数 → 有。
const INTEREST = /CronCreate|CronDelete|ScheduleWakeup|"Monitor"|run_in_background|task-notification/;
const fresh = (file, ino) => ({ file, ino, off: 0, cc: 0, cd: 0, wake: 0, mon: 0, bg: 0, tn: 0 });
function scanText(text, st) {
  for (const line of text.split('\n')) {
    if (!line || !INTEREST.test(line)) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!o || typeof o !== 'object') continue;
    const ts = Date.parse(o.timestamp || '') || 0, m = o.message, content = m && m.content;
    if (o.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) {
        if (!b || b.type !== 'tool_use') continue;
        const inp = b.input || {};
        if (b.name === 'CronCreate') st.cc++;
        else if (b.name === 'CronDelete') st.cd++;
        else if (b.name === 'ScheduleWakeup') { if (inp.stop !== true && ts > st.wake) st.wake = ts; }
        else if (b.name === 'Monitor') { if (ts > st.mon) st.mon = ts; }
        else if (b.name === 'Bash' && inp.run_in_background === true) st.bg++;
      }
    } else if (o.type === 'user') {
      const parts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.map((b) => (b && typeof b.text === 'string' ? b.text : '')) : [];
      for (const t of parts) st.tn += (t.match(/<task-notification>/g) || []).length;
    }
  }
}
export function timerState(st, now) {
  if (!st) return 'unknown';
  if (st.cc > st.cd || st.bg > st.tn) return 'has';
  if (st.wake && now - st.wake < WAKE_WINDOW_MS) return 'has';
  if (st.mon && now - st.mon < MONITOR_WINDOW_MS) return 'has';
  return 'none';
}
// 回 { state: 'none' | 'has' | 'unknown', st }。st 是续扫的位置和计数（server.mjs 存进 park-scan.json）。
// 文件变短、inode 变了、换了文件：从头扫。deadline 到了没扫完：state 'unknown'，st 留在最后一个完整行之后，下一轮接着扫。
export async function scanTimers(file, st0, { now = Date.now(), deadline = Date.now() + PARK_ROUND_MS, chunk = PARK_SCAN_CHUNK, lineMax = PARK_LINE_MAX } = {}) {
  if (!file) return { state: 'unknown', st: st0 || null };
  let fh; try { fh = await fs.promises.open(file, 'r'); } catch { return { state: 'unknown', st: st0 || null }; }
  try {
    const stat = await fh.stat();
    let st = st0 && st0.file === file && st0.ino === stat.ino && stat.size >= st0.off ? { ...st0 } : fresh(file, stat.ino);
    const buf = Buffer.alloc(chunk);
    let pos = st.off, carry = null;
    while (pos < stat.size) {
      if (Date.now() > deadline) return { state: 'unknown', st };
      const { bytesRead } = await fh.read(buf, 0, Math.min(chunk, stat.size - pos), pos);
      if (!bytesRead) break;
      pos += bytesRead;
      const data = carry ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      const nl = data.lastIndexOf(10);
      if (nl < 0) { carry = Buffer.from(data); if (carry.length > lineMax) return { state: 'unknown', st }; continue; }
      scanText(data.subarray(0, nl + 1).toString('utf8'), st);
      carry = nl + 1 < data.length ? Buffer.from(data.subarray(nl + 1)) : null;
      st.off = pos - (carry ? carry.length : 0);
      await new Promise((r) => setImmediate(r));
    }
    return { state: timerState(st, now), st };
  } catch { return { state: 'unknown', st: st0 || null }; }
  finally { try { await fh.close(); } catch {} }
}

// 窗格：同一次 tmux 查询的 list-panes（'P #{pane_in_mode}'）和 list-clients（'C #{client_activity}'），加上 capture-pane 认出的输入框是不是空的。
// null = 可以停；否则是原因。有任何客户端连着就不停（不管它多久没按键：他可能正看着这个窗口）。拿不准就不停。
export function parkPaneGate({ ok, out, box }) {
  if (!ok) return 'tmux-unknown';
  const panes = [], clients = [];
  for (const l of String(out || '').split('\n').map((x) => x.trim()).filter(Boolean)) {
    const m = /^([PC]) (\d+)$/.exec(l);
    if (!m) return 'tmux-unknown';
    (m[1] === 'P' ? panes : clients).push(Number(m[2]));
  }
  if (!panes.length) return 'tmux-unknown';
  if (panes.length > 1) return 'split';
  if (panes[0] !== 0) return 'pane-mode';
  if (clients.length) return 'client';
  if (box !== true) return 'input';
  return null;
}

// 这一轮读哪几个窗格：最久没读过的先（影子跑不真停，不轮换的话永远是同三个），一样久的安静久的先
export function pickBatch(cands, lastPane, n = PARK_BATCH) {
  return [...cands].sort((a, b) => ((lastPane.get(a.s.sid) || 0) - (lastPane.get(b.s.sid) || 0)) || (b.quiet - a.quiet)).slice(0, n);
}

// 影子一轮。d 只有读的函数：
//   mode, now, sessions, pressure() → 1|2|4|null, skip() → null | 整轮不判的原因, ctx(s) → parkDue 的读数,
//   scan(s, deadline) → Promise<'none'|'has'|'unknown'>, canAsk() → bool, askWaitOn(s)（只发起，不等）, pane(s) → Promise<{ ok, out, box }>,
//   lastPane（Map，读过窗格的时刻）, deadline（这一轮扫定时的截止时刻）
// 回 { mode, pressure, skip, cands, would: [{ s, quiet, c }], holds: [{ s, hold, why }], asked }
export async function parkRound(d) {
  const out = { mode: d.mode, pressure: null, skip: null, cands: 0, would: [], holds: [], asked: null };
  if (d.mode !== 'shadow') return out;
  out.pressure = d.pressure();
  if (!pressureGo(out.pressure)) return out;                                   // 1 档、读不到：后面什么都不做，不花判官额度、不扫记录
  out.skip = d.skip(); if (out.skip) return out;
  const cands = [];
  for (const s of d.sessions) {
    const c = d.ctx(s);
    let r = parkDue(s, c);
    if (r.need === 'scan') {
      if (Date.now() > d.deadline) r = H('timers', '这一轮时间到了，下一轮再扫');
      else { c.timers = await d.scan(s, d.deadline); r = parkDue(s, c); }
    }
    if (r.need === 'ask') {
      if (!out.asked && d.canAsk()) { out.asked = s.sid; d.askWaitOn(s); }
      r = H('waiton', '要问它在等谁');
    }
    if (r.ok) cands.push({ s, quiet: r.quiet, c }); else out.holds.push({ s, hold: r.hold, why: r.why });
  }
  out.cands = cands.length;
  const batch = pickBatch(cands, d.lastPane);
  for (const b of cands) if (!batch.includes(b)) out.holds.push({ s: b.s, hold: 'later', why: '规则都过了，窗格下一轮再读' });
  for (const b of batch) {
    d.lastPane.set(b.s.sid, d.now);
    const why = parkPaneGate(await d.pane(b.s));
    if (why) out.holds.push({ s: b.s, hold: 'pane-' + why, why: '窗格：' + why }); else out.would.push(b);
  }
  return out;
}
