/**
 * [INPUT]: 依赖 ~/.codex/sessions/<年>/<月>/<日>/rollout-*.jsonl（只读，token_count 事件里的 rate_limits）；依赖 <数据目录>/limits/claude-*.json（statusline-tap.mjs 写的，只读）。不联网，不起进程，不读任何登录凭据。
 *           Gemini：依赖 <数据目录>/limits/gemini-balance.json（人从 AI Studio 结算页读到的余额，手写的「锚点」：{ amount, currency, usdPerUnit, at }），和调用方给的花费账本（网关的 logs/spend.tsv、回调写的 *.jsonl；只读，文件不在 = 没有行）。
 *           11/28：Antigravity 依赖 agy 窗口的状态栏取数文件（agy.mjs 写的 <数据目录>/agy/*.tap.json，只读）；Claude API 依赖 <数据目录>/limits/anthropic-balance.json（同 Gemini 的锚点，可多一个 grants 赠金表）；
 *           Factory Droid 依赖 <数据目录>/limits/droid-credits.json（{ usd, since, resetsAt, total? }）和 ~/.factory/sessions/<目录>/<会话号>.settings.json 的 tokenUsage.factoryCredits（只读）。
 *           11/28 晚：Antigravity 另存最后一份到 <数据目录>/limits/agy-quota.json（agyKeepFile，write 为真时才写）；Droid 的真额度由 server.mjs 问 Factory（GET /api/billing/limits），这里只管把回复精简（slimDroidApi）和换成窗口（droidApiLimits），不联网。
 * [OUTPUT]: 导出 codexLimits(codexHome, now)、claudeLimits(dir, now)、geminiLimits(dir, now, { ledgers })、geminiAnchorFile(dir)、agyLimits(agyDir, now, { keep, write })、agyKeepFile(dir)、slimDroidApi(json)、droidApiLimits(slim, at, now)、shapeKeys(json)、anthropicLimits(dir, now, { ledgers })、anthropicAnchorFile(dir)、droidLimits(dir, sessionsDir, now)、droidAnchorFile(dir)、limitPins(claude, { pin, defaultAccount })、parseLimitsPin(v)、parseCodexTail(text)、tapFile(dir, session)、purgeTaps(dir, now)、windowKey(minutes)。
 *           每个订阅一条 { id, provider, account, plan, at, windows: [{ key, used, resetsAt }] }：used 是 0 以上的百分数，resetsAt 是毫秒时间戳，key 是 five_hour / week / month / other（month 只有 Droid）。
 *           limitPins：顶栏额度收起时钉住哪几条（条目 id 的数组）：config 的 limitsPin 给了就照它；没给 = 没标账号的 Claude 那条 + defaultAccount 那条（11/24 ng 车）。parseLimitsPin 校验 limitsPin，写错整项不用。
 * [POS]: 顶栏右上角「各订阅周额度」的唯一数据来源。server.mjs 隔半分钟调一次，结果挂在 /api/state 的 limits 字段；界面只收结果。
 *        两家的来源不同：Codex 自己把额度写进每次 token_count 事件；Claude Code 只在状态栏的 JSON 里给 rate_limits（文档写明只有 Pro / Max / Ultra 订阅有，且要等第一次 API 回复之后），
 *        所以由 statusline-tap.mjs 在会话里取走、存成一个会话一个文件，这里再汇总。一个会话一个文件是为了几十个窗口同时写也不会互相覆盖。
 *        窗口过了 resets_at 就丢掉（Claude Code 自己的状态栏也这么做）：过期的百分比比没有更糟。
 *        号不跟着丢（12/28）：周额度重置以后没人用过的号，claudeLimits 带 keep 时照样留一条，windows 是空的、reset: true，界面写「已重置，还没有新读数」。
 *        不给 0%，也不带旧读数：挑号、自动续跑、lane.py 读的都是同一份，空的 windows 对它们等于「没有这个号的读数」，和以前整条不在时一样。
 *        同一个号的周窗口截止时间是同一个，所以没标账号的数据按它分组；有标账号的（会话是总控台按账号开的）按账号分，并把同一个截止时间的无标数据认给它。
 *        同一个号的几份读数（12/20）：five_hour、week 各算各的，先认截止时间最晚的那一期（60 秒以内算同一期），再取这一期里用得最多的那份；不按「最晚写的那份」整条取（闲会话会写回旧读数）。
 *        Gemini 不一样：Google 没有查 AI Studio 预付余额的接口（文档里没有，也不读他的网页登录），所以这里是「账本估算」——锚点余额减去锚点之后账本里记的花费，折回锚点的币种。
 *        它是估算，而且只会偏高：别的 key（openclaw、网页、别的机器）花的钱不在账本里。条目没有 windows，数在 balance 里（estimate 恒为 true）；锚点多久前读的由界面按 balance.anchorAt 判。
 *        Claude API（anthropic）和 Gemini 是同一套锚点算法（anchorBalance）；赠金先花、过期没花完的作废。Antigravity 是比例（left 0–1），换成和 Claude 一样的 windows，另带 thirdParty（Pro 里的 Claude / GPT-OSS 那两个窗口）。
 *        Factory 没有查券余额的接口，也没写一张券合多少 credits，所以只报用了多少（credits），锚点里写了 total 才有百分比。
 *        账本去重：.tsv 是旧记账（second-opinion 直接写），.jsonl 是网关回调写的（网关里每次调用都有，包括 second-opinion 的）；.jsonl 有了以后，比它最早一行更早的 .tsv 行才算，不重复数。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs';
import path from 'node:path';

export const TAP_PREFIX = 'claude-';
const TAP_KEEP_MS = 14 * 86400000;           // 没人更新超过这么久的取数文件清掉
const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/;   // 会话号要进文件名，只放行这种
const ACCOUNT_ID = /^[\w.@-]{1,40}$/;         // 账号标记同理：进数据文件、也会显示在界面上
const CODEX_DAYS = 14, CODEX_FILES = 8, CODEX_SCAN = 64, CODEX_TAIL = 256 * 1024;

const num = (x) => typeof x === 'number' && Number.isFinite(x);

export function windowKey(minutes) { return minutes === 300 ? 'five_hour' : minutes === 10080 ? 'week' : 'other'; }

// 一个窗口 → { key, used, resetsAt(ms) }；缺哪一项都不要
function codexWindow(w) {
  if (!w || !num(w.used_percent) || !num(w.window_minutes) || !num(w.resets_at)) return null;
  return { key: windowKey(w.window_minutes), used: Math.max(0, w.used_percent), resetsAt: w.resets_at * 1000 };
}

// ───────────── Codex ─────────────

// 一段 jsonl 文本里最后一条 token_count 的 rate_limits。尾巴的第一行常被截断，解析不了就跳过。
export function parseCodexTail(text) {
  let best = null;
  for (const line of String(text || '').split('\n')) {
    if (!line.includes('"rate_limits"')) continue;
    let d; try { d = JSON.parse(line); } catch { continue; }
    const p = d && d.payload; if (!p || p.type !== 'token_count') continue;
    const rl = p.rate_limits; if (!rl || typeof rl !== 'object') continue;
    if (rl.limit_id && rl.limit_id !== 'codex') continue;     // 别的限额（按模型单列的）不是订阅的周额度
    const at = Date.parse(d.timestamp); if (!Number.isFinite(at)) continue;
    const windows = [rl.primary, rl.secondary].map(codexWindow).filter(Boolean);
    if (best && at < best.at) continue;
    best = { at, plan: typeof rl.plan_type === 'string' ? rl.plan_type : null, windows };
  }
  return best;
}

const pad = (n) => String(n).padStart(2, '0');
// 最近几天里改过的 rollout 文件，按修改时间新的在前。续跑的老会话记录文件在老日期的目录里（12/13 实测：
// 现在写额度的是 2026/10/10/ 下的文件，目录日期离今天 65 天），所以每个日期目录都要看，只按修改时间筛，不按目录日期筛。
// 整个 sessions 目录 12/13 共 128 个文件、59 个日期目录，全部 stat 一遍约 30 ms。
function recentRollouts(root, now) {
  const out = [];
  const ls = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
  for (const y of ls(root)) for (const m of ls(path.join(root, y))) for (const d of ls(path.join(root, y, m))) {
    const dir = path.join(root, y, m, d);
    for (const n of ls(dir)) {
      if (!/^rollout-.*\.jsonl$/.test(n)) continue;
      const file = path.join(dir, n);
      try { const st = fs.statSync(file); if (st.mtimeMs >= now - CODEX_DAYS * 86400000) out.push({ file, mtimeMs: st.mtimeMs, size: st.size }); } catch {}
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, CODEX_SCAN);
}

const codexCache = new Map();                      // 文件 → { mtimeMs, size, rec }：没变的文件不重读
function tailOf(f) {
  const hit = codexCache.get(f.file);
  if (hit && hit.mtimeMs === f.mtimeMs && hit.size === f.size) return hit.rec;
  let rec = null;
  try {
    const fd = fs.openSync(f.file, 'r');
    try { const n = Math.min(f.size, CODEX_TAIL); const buf = Buffer.alloc(n); fs.readSync(fd, buf, 0, n, f.size - n); rec = parseCodexTail(buf.toString('utf8')); } finally { fs.closeSync(fd); }
  } catch {}
  codexCache.set(f.file, { mtimeMs: f.mtimeMs, size: f.size, rec });
  if (codexCache.size > 64) codexCache.delete(codexCache.keys().next().value);
  return rec;
}

export function codexLimits(codexHome, now = Date.now()) {
  let best = null, got = 0;
  for (const f of recentRollouts(path.join(codexHome, 'sessions'), now)) {
    const r = tailOf(f);
    if (!r) continue;                              // 里面没有额度快照的文件（Codex 批量重写出来的、刚开还没说话的）不占「最近 8 个」的名额：见过一次重写一批这样的文件
    if (!best || r.at > best.at) best = r;
    if (++got >= CODEX_FILES) break;
  }
  if (!best) return null;
  return { id: 'codex', provider: 'codex', account: null, plan: best.plan, at: best.at, windows: best.windows.filter((w) => w.resetsAt > now) };
}

// ───────────── Claude Code（状态栏取走的） ─────────────

// 取数文件的路径。statusline-tap.mjs 写、这里读，文件名只在这一处定。
export function tapFile(dir, session) { return typeof session === 'string' && SESSION_ID.test(session) ? path.join(dir, TAP_PREFIX + session + '.json') : null; }   // 不用 String() 转：undefined 会变成 "undefined"，正好够 8 位

// 状态栏 JSON 的 rate_limits → 窗口列表（只认 five_hour 和 seven_day；resets_at 是秒）
export function tapWindows(rl) {
  const out = [];
  for (const [name, key] of [['five_hour', 'five_hour'], ['seven_day', 'week']]) {
    const w = rl && rl[name]; if (!w || !num(w.used_percentage) || !num(w.resets_at)) continue;
    out.push({ key, used: Math.max(0, w.used_percentage), resetsAt: w.resets_at * 1000 });
  }
  return out;
}

function readTaps(dir) {
  let names; try { names = fs.readdirSync(dir).sort(); } catch { return []; }     // 排一下：APFS 不保证目录顺序，结果不能跟着文件系统的心情变
  const out = [];
  for (const n of names) {
    if (!n.startsWith(TAP_PREFIX) || !n.endsWith('.json')) continue;
    let d; try { d = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { continue; }
    if (!d || typeof d !== 'object' || !num(d.at)) continue;
    out.push({ at: d.at, account: typeof d.account === 'string' && ACCOUNT_ID.test(d.account) ? d.account : null, windows: tapWindows(d.rate_limits) });
  }
  return out;
}

// 同一期（同一个 resetsAt）里用量只涨不跌，所以同一期取最大；闲着的会话重画状态栏时 at 是新的、rate_limits 却是它缓存的旧值
// （见过闲会话把周读数从高的写回低的），取「最晚写的那份」会被它骗。
// 周真的重置以后新一期的 resetsAt 更晚、读数会掉下来，所以先认 resetsAt 最晚的那一期，再在这一期里取最大，上一期的高读数不带过来。
// PERIOD_SLACK_MS：resets_at 由 statusline-tap.mjs 原样照抄 Claude Code 给的秒数，没有取整；同一个号各会话给的截止时间这里不假定逐秒一致，
// 60 秒以内算同一期（和下面按分钟分号的 anchorOf 是同一个容差；一期最短 5 小时，60 秒不会把相邻两期并成一期）。
const PERIOD_SLACK_MS = 60000;
function maxInLatestPeriod(ws) {
  const from = Math.max(...ws.map((x) => x.w.resetsAt)) - PERIOD_SLACK_MS;
  const period = ws.filter((x) => x.w.resetsAt >= from);
  let best = null;
  for (const x of period) if (!best || x.w.used > best.w.used || (x.w.used === best.w.used && x.at > best.at)) best = x;
  return { best, period };
}

const WEEK_MS = 7 * 86400000;
const sameWeekday = (a, b) => { const d = (((a - b) % WEEK_MS) + WEEK_MS) % WEEK_MS; return Math.min(d, WEEK_MS - d) <= PERIOD_SLACK_MS; };   // 两个周截止时间差整数周（容差同上）
// keep：登记过的号（config 的 accounts），没有还在生效的窗口、但取数文件里有过读数的，留一条 { windows: [], reset: true }，at 是最后一次读数的时刻。
// order：轮着派活的号（accountAuto.order），连取数文件都没有（14 天没用，被 purgeTaps 清了；或从没用过）也留一条，标 none: true。
// 两样都不传 = 只给还在生效的（LIMITS_SEEN、用量报告照旧）。没标账号的过期读数不留：每过一周就多一个认不出是谁的号。
export function claudeLimits(dir, now = Date.now(), { keep = [], order = [] } = {}) {
  const taps = readTaps(dir);
  const live = taps.map((t) => ({ ...t, windows: t.windows.filter((w) => w.resetsAt > now) })).filter((t) => t.windows.length);
  const anchorOf = (t) => { const w = t.windows.find((x) => x.key === 'week') || t.windows[0]; return Math.round(w.resetsAt / 60000); };   // 周窗口截止时间（到分钟）：同一个号的所有会话相同
  const named = new Map();                        // 截止时间 → 账号：有标记的会话告诉我们这个截止时间属于谁
  for (const t of live) if (t.account) named.set(anchorOf(t), t.account);
  const groups = new Map();
  for (const t of live) {
    const account = t.account || named.get(anchorOf(t)) || null;
    const id = account ? 'claude:' + account : 'claude:w' + anchorOf(t);
    if (!groups.has(id)) groups.set(id, { id, account, taps: [] });
    groups.get(id).taps.push(t);
  }
  const out = [];
  for (const g of groups.values()) {
    const windows = []; let at = -Infinity;
    for (const key of ['five_hour', 'week']) {      // 窗口各算各的：晚写的那份只带 5 小时窗口时，周读数不跟着丢
      const ws = []; for (const t of g.taps) for (const w of t.windows) if (w.key === key) ws.push({ at: t.at, w });
      if (!ws.length) continue;
      const { best, period } = maxInLatestPeriod(ws);
      windows.push(best.w);
      for (const x of period) if (x.at > at) at = x.at;      // 号的 at：参与计算的读数里最新写的那份
    }
    out.push({ id: g.id, provider: 'claude', account: g.account, plan: null, at, windows });
  }
  const have = new Set(out.map((e) => e.account));
  for (const account of new Set(keep)) {
    if (have.has(account)) continue;
    const old = taps.filter((t) => t.account === account && t.windows.length), past = old.map((t) => t.at);
    if (!past.length && !order.includes(account)) continue;
    // 手动开的窗口不带账号标记：重置以后只有这种窗口说过话，新读数是没名字的那一行。它的周截止时间和这个号上一期正好差整数周，就是这个号的，不再说「还没有新读数」（12/28 审稿）
    const ends = old.flatMap((t) => t.windows.filter((w) => w.key === 'week').map((w) => w.resetsAt));
    if (ends.length && out.some((e) => !e.account && e.windows.some((w) => w.key === 'week' && sameWeekday(w.resetsAt, Math.max(...ends))))) continue;
    out.push({ id: 'claude:' + account, provider: 'claude', account, plan: null, at: past.length ? Math.max(...past) : null, windows: [], ...(past.length ? { reset: true } : { none: true }) });
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));   // 按 id 排：几个窗口轮流更新时，顶栏上的先后不跳
}

// ───────────── 收起时钉住哪几条（11/24 ng 车） ─────────────
// 顶栏额度那一排默认收起，只留「钉住」的几格。原来界面写死作者本机的 claude:main、claude:alt，别人装上以后一格都不钉。
// 现在服务算好交给界面（/api/state 的 limits.pin）：config 的 limitsPin 写了就照它；没写 = 没标账号的那条（没配 accounts 的人只有这一条）+ defaultAccount 那条。
// 两个号都标了账号、又没写 defaultAccount 时一条都不钉：不猜哪个是主号。
export const LIMITS_PIN_MAX = 16;
const PIN_ID = /^(?:claude:[\w.@-]{1,40}|codex|gemini|agy|anthropic|aigw|droid)$/;      // 和条目的 id 同一套：claude:<账号 id>（ACCOUNT_ID）、codex、gemini、agy、anthropic、aigw、droid
export function parseLimitsPin(v) {
  if (v === undefined || v === null) return { pin: null };
  if (!Array.isArray(v)) return { pin: null, error: '要是额度条目 id 的数组' };
  if (v.length > LIMITS_PIN_MAX) return { pin: null, error: '最多 ' + LIMITS_PIN_MAX + ' 个' };
  const bad = v.find((x) => typeof x !== 'string' || !PIN_ID.test(x));
  if (bad !== undefined) return { pin: null, error: '认不出 ' + JSON.stringify(bad).slice(0, 60) + '（要 claude:<账号 id>、codex、gemini、agy、anthropic、aigw 或 droid）' };
  return { pin: [...new Set(v)] };
}
export function limitPins(claude, { pin = null, defaultAccount = '' } = {}) {
  if (Array.isArray(pin)) return [...pin];
  return (claude || []).filter((e) => e.account == null || (defaultAccount && e.account === defaultAccount)).map((e) => e.id);
}

// ───────────── Gemini（API 预付余额的估算） ─────────────

const GEMINI_ANCHOR = 'gemini-balance.json';
const GEMINI_LEDGER_MAX = 16 * 1024 * 1024;       // 账本超过这么大不读（算一个坏的）：每 30 秒整份读一遍，不能无限长
const TSV_TIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/;   // second-opinion 写的本地时间，没有时区
const r6 = (x) => Math.round(x * 1e6) / 1e6;       // 0.7 + 0.1 不能出 0.7999999999999999

// 锚点文件的路径。写的人（set-balance 脚本、手写）和这里读的都用这一个名字。
export function geminiAnchorFile(dir) { return path.join(dir, GEMINI_ANCHOR); }

// 毫秒数或 ISO 串 → 毫秒；小于 1e11（1973 年以前）当作写成了秒，不认：错认成毫秒会把整个账本算到 1970 年去
function stamp(x) {
  const t = num(x) ? x : typeof x === 'string' ? Date.parse(x) : NaN;
  return Number.isFinite(t) && t >= 1e11 ? t : null;
}
function tsvStamp(s) {
  const m = TSV_TIME.exec(String(s).trim()); if (!m) return null;
  if (+m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31 || +m[4] > 23 || +m[5] > 59 || +(m[6] || 0) > 59) return null;   // Date 构造函数遇到 13 月、25 点不报错，会悄悄滚到下一年、下一天
  return stamp(new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime());
}

// 一份账本 → { rows: [{ at, usd, kind }], bad }。文件不在是没有行（还没人记过账），读不了 / 太大 / 认不出格式才算 bad。
function ledgerRows(file) {
  const kind = /\.tsv$/i.test(file) ? 'tsv' : /\.jsonl$/i.test(file) ? 'jsonl' : null;
  if (!kind) return { rows: [], bad: 1 };
  let text;
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > GEMINI_LEDGER_MAX) return { rows: [], bad: 1 };
    text = fs.readFileSync(file, 'utf8');
  } catch (e) { return { rows: [], bad: e && e.code === 'ENOENT' ? 0 : 1 }; }
  const rows = []; let bad = 0, first = true;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const head = first; first = false;
    let at = null, usd = null;
    if (kind === 'tsv') {
      if (head && line.startsWith('time\t')) continue;                  // 表头
      const c = line.split('\t');
      at = tsvStamp(c[0]); usd = c.length >= 6 && c[5].trim() !== '' ? Number(c[5]) : null;
    } else {
      let d; try { d = JSON.parse(line); } catch { bad++; continue; }
      if (d && typeof d === 'object') { at = stamp(d.at); usd = d.usd; }
    }
    if (at == null || !num(usd) || usd < 0) { bad++; continue; }
    rows.push({ at, usd, kind });
  }
  return { rows, bad };
}

// 余额估算。没有锚点、锚点写坏了（币种、金额、汇率、时间任一项不对）都是 null：不猜。
// 币种是 USD 时汇率恒为 1（写了别的也不理）；别的币种要写 usdPerUnit（1 单位折多少美元），由读余额的人带出处，这里不查汇率。
export function geminiLimits(dir, now = Date.now(), opts = {}) {
  return anchorBalance(geminiAnchorFile(dir), 'gemini', now, opts.ledgers);
}

// 锚点余额的共用算法（Gemini 和 Claude API 两格用的是同一套）：锚点读数 − 锚点之后账本里的花费；赠金（grants）过了期，没花掉的那部分从余额里扣掉。
function anchorBalance(file, id, now, ledgers) {
  let a; try { a = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const at = stamp(a.at), currency = typeof a.currency === 'string' && /^[A-Z]{3}$/.test(a.currency) ? a.currency : null;
  const rate = currency === 'USD' ? 1 : a.usdPerUnit;
  if (at == null || !currency || !num(a.amount) || a.amount < 0 || !num(rate) || !(rate > 0)) return null;
  const all = []; let bad = 0, jsonlFrom = Infinity, nLedgers = 0;
  for (const f of Array.isArray(ledgers) ? ledgers : []) {
    if (typeof f !== 'string') continue;
    nLedgers++;
    const r = ledgerRows(f); bad += r.bad;
    for (const x of r.rows) { all.push(x); if (x.kind === 'jsonl' && x.at < jsonlFrom) jsonlFrom = x.at; }
  }
  const floor = Math.floor(at / 60000) * 60000;     // .tsv 只有分钟：锚点那一分钟里的行多半在锚点之后，宁可多算一行（估算本来就偏高，多算让它偏低一点）
  let spentUsd = 0, rows = 0;
  for (const x of all) {
    if (x.kind === 'tsv' ? !(x.at >= floor && x.at < jsonlFrom) : !(x.at >= at)) continue;
    spentUsd += x.usd; rows++;
  }
  const spent = spentUsd / rate;
  const g = grantsOf(a.grants, a.amount, spent, now);
  if (!g) return null;                               // grants 写坏了：整个锚点不认（和别的项写坏一样，不猜）
  return { id, provider: id, account: null, plan: null, at, windows: [],
    balance: { currency, remaining: r6(Math.max(0, a.amount - spent - g.lost)), start: a.amount, spent: r6(spent), spentUsd: r6(spentUsd), usdPerUnit: rate, anchorAt: at, estimate: true, rows, bad, ledgers: nLedgers,     // ledgers：接了几本账（0 = 锚点之后花的一笔都没减，界面要照实说）
      ...(g.list.length ? { grants: g.list, lost: r6(g.lost) } : {}) } };
}

// 锚点里的赠金：[{ name?, amount, expiresAt }]，amount 算在锚点的 amount 里面。花钱先扣赠金（先到期的先扣；各家的扣法没逐家核过，所以整格本来就是估算），
// 过了 expiresAt 还没花掉的那部分作废，从余额里减掉（lost）。没写 grants = 没有赠金；写了但哪一项不对 → null。
const GRANTS_MAX = 8;
function grantsOf(v, amount, spent, now) {
  if (v === undefined) return { list: [], lost: 0 };
  if (!Array.isArray(v) || v.length > GRANTS_MAX) return null;
  const list = [];
  for (const x of v) {
    if (!x || typeof x !== 'object' || !num(x.amount) || x.amount <= 0) return null;
    const exp = stamp(x.expiresAt); if (exp == null) return null;
    list.push({ name: typeof x.name === 'string' ? x.name.slice(0, 60) : null, amount: x.amount, expiresAt: exp });
  }
  if (list.reduce((s, x) => s + x.amount, 0) > amount + 1e-9) return null;    // 赠金比锚点余额还多：写错了
  list.sort((p, q) => p.expiresAt - q.expiresAt);
  let left = spent, lost = 0;
  for (const x of list) {
    const use = Math.min(left, x.amount); left -= use;
    x.left = r6(x.amount - use); x.expired = x.expiresAt <= now;
    if (x.expired) lost += x.left;
  }
  return { list, lost };
}

// ───────────── Antigravity（Google AI Pro 订阅额度，11/28） ─────────────
// 数据是总控台给 agy 窗口挂的状态栏取数（agy.mjs 的 slimTap 写的 <数据目录>/agy/<tmux 名>.tap.json）里的 quota：
// gemini-5h / gemini-weekly（Gemini 模型）和 3p-5h / 3p-weekly（Pro 里带的 Claude、GPT-OSS），每项 { left: 剩下的比例 0–1, resetAt: ISO }。
// 不碰 agy 的登录、不跑 agy -p（agy.mjs 开头的合规线）：所以只有总控台开过 agy 窗口才有数，取最新的那份；没开过 = null，顶栏不画。
// 没开始用的窗口 agy 写 left 1、resetAt 1970：算用了 0%、resetsAt 记 null（界面写「还没开始计时」，不编一个重置时间）。
const AGY_TAP = /\.tap\.json$/;
const AGY_WIN = [['gemini-5h', 'five_hour', 'gemini'], ['gemini-weekly', 'week', 'gemini'], ['3p-5h', 'five_hour', '3p'], ['3p-weekly', 'week', '3p']];
// keep（11/28 晚）：tap 文件跟着 agy 窗口走，窗口一关（6 秒后）就被删，顶栏那一格跟着消失。所以把最新的一份读数另存一份（只存 at、plan、quota），
// 没有开着的 agy 窗口时读它：格子还在，「更新于」是最后一次读到的时候，超过 1 小时界面照 Claude 那几格的规矩变灰。write: false 时只读不写（只读服务）。
const agyQuota = (d) => d && typeof d === 'object' && num(d.at) && d.quota && typeof d.quota === 'object' && (d.quota['gemini-5h'] || d.quota['gemini-weekly']);
export function agyKeepFile(dir) { return path.join(dir, 'agy-quota.json'); }
export function agyLimits(dir, now = Date.now(), opts = {}) {
  let names; try { names = fs.readdirSync(dir).filter((n) => AGY_TAP.test(n)).sort(); } catch { names = []; }
  let best = null;
  for (const n of names) {
    let d; try { d = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { continue; }
    if (!agyQuota(d)) continue;
    if (!best || d.at > best.at) best = d;
  }
  const keep = typeof opts.keep === 'string' ? opts.keep : null;
  let kept = null;
  if (keep) { try { const k = JSON.parse(fs.readFileSync(keep, 'utf8')); if (agyQuota(k)) kept = k; } catch {} }
  if (best && keep && opts.write !== false && (!kept || best.at > kept.at)) {
    const q = {}; for (const [k] of AGY_WIN) if (best.quota[k]) q[k] = best.quota[k];
    const slim = { at: best.at, plan: typeof best.plan === 'string' ? best.plan.slice(0, 40) : null, quota: q };
    try { const tmp = keep + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(slim), { mode: 0o600 }); fs.renameSync(tmp, keep); } catch {}
  }
  const saved = !!(kept && (!best || kept.at > best.at));
  if (saved) best = kept;
  if (!best) return null;
  const windows = [], thirdParty = [];
  for (const [k, key, fam] of AGY_WIN) {
    const q = best.quota[k]; if (!q || !num(q.left) || q.left < 0 || q.left > 1) continue;
    const t = typeof q.resetAt === 'string' ? Date.parse(q.resetAt) : NaN;
    const resetsAt = Number.isFinite(t) && t > 86400000 ? t : null;     // 1970 那个是「还没开始」
    if (resetsAt != null && resetsAt <= now) continue;                   // 过了重置时间的丢掉，和 Claude 那几格一样
    const w = { key, used: Math.round((1 - q.left) * 1000) / 10, resetsAt };
    (fam === 'gemini' ? windows : thirdParty).push(w);
  }
  if (!windows.length && !saved) return null;      // 存下来的那份窗口都过了重置时间：格子留着、写「—」，等下一次开 agy 窗口
  return { id: 'agy', provider: 'antigravity', account: null, plan: typeof best.plan === 'string' ? best.plan.slice(0, 40) : null, at: best.at,
    windows, thirdParty, ...(saved ? { saved: true } : {}) };
}

// ───────────── Factory Droid 的真额度（/api/billing/limits，11/28 晚） ─────────────
// Droid 自己的 /limits 读的就是这个接口：standard 和 droidCore 两个池子，各有 fiveHour / weekly / monthly 三个滚动窗口（usedPercent、windowEnd）。
// 要 Factory API key（他自己在 app.factory.ai 建，放钥匙串 ccboard-factory-key）；取数、落盘在 server.mjs，这里只管把回复削成只剩百分比和截止时间（slimDroidApi），再换成格子（droidApiLimits）。
// windowEnd：明写 null = 接口说这个窗口还没开始计（Droid 的界面也按 0 算），照旧记 0；没给、读不懂的 = 不知道截止时间，记 unknown（界面写「未知」，不当 0%）。
// 截止时间已经过了的读数（多半是缓存的旧数）也是 unknown：不按旧截止时间推成新窗口的 0%。unlimited 的窗口不画。
// 「未知」的窗口：{ key, used: null, resetsAt: null, unknown: true }（unknown 是新加的可选字段，正常的窗口不带）。
const DROID_WIN = [['fiveHour', 'five_hour'], ['weekly', 'week'], ['monthly', 'month']];
function slimPool(p) {
  if (!p || typeof p !== 'object') return null;
  const out = {};
  for (const [k] of DROID_WIN) {
    const w = p[k]; if (!w || typeof w !== 'object') continue;
    if (w.unlimited === true) { out[k] = { unlimited: true }; continue; }
    if (!num(w.usedPercent)) continue;
    const end = w.windowEnd === null ? null : stamp(w.windowEnd);
    out[k] = w.windowEnd !== null && end == null ? { usedPercent: w.usedPercent, windowEnd: null, unknown: true } : { usedPercent: w.usedPercent, windowEnd: end };
  }
  return Object.keys(out).length ? out : null;
}export function slimDroidApi(j) {
  const l = j && typeof j === 'object' ? (j.limits && typeof j.limits === 'object' ? j.limits : j) : null;
  const standard = slimPool(l && l.standard);
  if (!standard) return null;
  return { standard, core: slimPool(l.droidCore || l.core) };
}
function droidWins(pool, now) {
  const out = [];
  for (const [k, key] of DROID_WIN) {
    const w = pool && pool[k]; if (!w || w.unlimited || !num(w.usedPercent)) continue;
    if (w.unknown || (w.windowEnd != null && !(num(w.windowEnd) && w.windowEnd > now))) { out.push({ key, used: null, resetsAt: null, unknown: true }); continue; }
    out.push(w.windowEnd == null ? { key, used: 0, resetsAt: null } : { key, used: Math.max(0, w.usedPercent), resetsAt: w.windowEnd });
  }
  return out;
}export function droidApiLimits(slim, at, now = Date.now()) {
  if (!slim || !slim.standard || !num(at)) return null;
  const windows = droidWins(slim.standard, now);
  if (!windows.length) return null;
  return { id: 'droid', provider: 'droid', account: null, plan: null, at, windows, core: droidWins(slim.core, now) };
}

// 认不出 /api/billing/limits 的回复时，日志里只记键名（不记值）：每个键名只留 [A-Za-z0-9_.-]、最多 40 字，两层合起来最多 12 个，整段最多 300 字。
// 键名是对方给的字，不清就会把换行、控制字符写进服务日志，伪造出别的日志行。
const SHAPE_KEYS_MAX = 12, SHAPE_KEY_LEN = 40, SHAPE_LEN = 300;
export function shapeKeys(j) {
  if (!j || typeof j !== 'object') return '';
  let left = SHAPE_KEYS_MAX;
  const list = (o) => {
    const names = [];
    for (const k of Object.keys(o)) {
      if (!left) break;
      const n = k.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, SHAPE_KEY_LEN);
      if (n) { names.push(n); left--; }
    }
    return names.join(',');
  };
  const parts = ['keys=' + list(j)];
  if (j.limits && typeof j.limits === 'object' && left) parts.push('limits=' + list(j.limits));
  return parts.join(' ').slice(0, SHAPE_LEN);
}
// ───────────── Claude API（Claude Console 的预付余额 + 赠金，11/28） ─────────────
// Anthropic 没有查预付余额的接口（Admin API 要另建管理员密钥，不做），所以和 Gemini 一样：他在 Console 读一次余额当锚点，减掉账本里的花费。
// 锚点：<数据目录>/limits/anthropic-balance.json，{ amount, currency: 'USD', at, grants: [{ name, amount, expiresAt }] }。
const ANTHROPIC_ANCHOR = 'anthropic-balance.json';
export function anthropicAnchorFile(dir) { return path.join(dir, ANTHROPIC_ANCHOR); }
export function anthropicLimits(dir, now = Date.now(), opts = {}) {
  return anchorBalance(anthropicAnchorFile(dir), 'anthropic', now, opts.ledgers);
}

// ───────────── aigw：AI 网关的预付额度（12/17），和别的订阅放在一起看用量、消耗 ─────────────
// <数据目录>/limits/aigw-usage.json 由外面的同步脚本定时写，
// 数是网关自己报的已用 / 总额，不是锚点估算：estimate 恒为 false，界面据此不写「≈ / 上限」。
// 形状和 anchorBalance() 一样，界面用 balanceChip 画。文件没有、写坏了、哪个数不对 = null，不画、不猜。
const AIGW_FILE = 'aigw-usage.json';
export function aigwFile(dir) { return path.join(dir, AIGW_FILE); }
export function aigwLimits(dir) {
  let a; try { a = JSON.parse(fs.readFileSync(aigwFile(dir), 'utf8')); } catch { return null; }
  const b = a && typeof a === 'object' ? a.balance : null;
  const at = a && typeof a === 'object' ? stamp(a.at) : null;      // 和锚点同一把尺：毫秒或 ISO 串，写成秒、0、负数都不认
  if (!b || typeof b !== 'object' || at == null || !num(b.start) || !(b.start > 0) || !num(b.remaining) || b.remaining < 0 || b.remaining > b.start || !num(b.spentUsd) || b.spentUsd < 0) return null;
  return { id: 'aigw', provider: 'aigw', account: null, plan: null, at, windows: [],
    balance: { currency: 'USD', remaining: r6(b.remaining), start: b.start, spent: r6(b.spentUsd), spentUsd: r6(b.spentUsd), usdPerUnit: 1, anchorAt: at, estimate: false,
      rows: num(b.rows) && b.rows >= 0 ? Math.floor(b.rows) : 0, bad: 0, ledgers: 1 } };
}

// ───────────── Factory Droid（每月的券，11/28） ─────────────
// 用了多少：~/.factory/sessions/<目录>/<会话号>.settings.json 的 tokenUsage.factoryCredits（每个会话自己的累计；子会话另有文件，所以不读 inclusiveTokenUsage，不重算）。
// 只算 since 之后还动过的会话文件（按修改时间）：券的起点之前就停了的会话不算。跨过起点的会话整份算进去（只有累计，没有逐条），所以偏多。
// 总量：一张券合多少 credits Factory 没写，锚点里 total 不写就没有百分比，只报用了多少。
// 锚点：<数据目录>/limits/droid-credits.json，{ usd, since, resetsAt, total? }。
const DROID_ANCHOR = 'droid-credits.json';
const DROID_FILES_MAX = 4000;
export function droidAnchorFile(dir) { return path.join(dir, DROID_ANCHOR); }
export function droidLimits(dir, sessionsDir, now = Date.now()) {
  let a; try { a = JSON.parse(fs.readFileSync(droidAnchorFile(dir), 'utf8')); } catch { return null; }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const since = stamp(a.since), resetsAt = a.resetsAt == null ? null : stamp(a.resetsAt);
  if (since == null || (a.resetsAt != null && resetsAt == null) || !num(a.usd) || a.usd <= 0) return null;
  if (a.total != null && (!num(a.total) || a.total <= 0)) return null;
  let used = 0, sessions = 0, bad = 0, files = 0;
  let dirs; try { dirs = fs.readdirSync(sessionsDir).sort(); } catch { dirs = []; }
  outer: for (const d of dirs) {
    let names; try { names = fs.readdirSync(path.join(sessionsDir, d)); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith('.settings.json')) continue;
      if (++files > DROID_FILES_MAX) { bad++; break outer; }
      const p = path.join(sessionsDir, d, n);
      try {
        if (fs.statSync(p).mtimeMs < since) continue;
        const u = JSON.parse(fs.readFileSync(p, 'utf8'))?.tokenUsage?.factoryCredits;
        if (num(u) && u >= 0) { used += u; if (u > 0) sessions++; } else if (u !== undefined) bad++;
      } catch { bad++; }
    }
  }
  return { id: 'droid', provider: 'droid', account: null, plan: null, at: now, windows: [],
    credits: { used, sessions, bad, since, resetsAt, usd: a.usd, total: a.total ?? null, left: a.total ? Math.max(0, a.total - used) : null } };
}

// 很久没人更新的取数文件（会话早没了）清掉。返回清了几个。
export function purgeTaps(dir, now = Date.now()) {
  let n = 0, names; try { names = fs.readdirSync(dir); } catch { return 0; }
  for (const f of names) {
    if (!f.startsWith(TAP_PREFIX) || !f.endsWith('.json')) continue;
    const p = path.join(dir, f);
    try { if (now - fs.statSync(p).mtimeMs > TAP_KEEP_MS) { fs.unlinkSync(p); n++; } } catch {}
  }
  return n;
}
