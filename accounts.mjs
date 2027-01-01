/**
 * [INPUT]: 依赖 config.json 的 accounts 数组（server.mjs 读出来交进来）；依赖 macOS 的 /usr/bin/security 读钥匙串（测试用 CCBOARD_SECURITY 换成假的）；依赖 ~/.claude.json 的 oauthAccount 认出当前登录的号。
 * [OUTPUT]: 导出 parseAccounts、parseFallback、pickDefault、parseAcctAuto、pickAcctAuto、accountState、wrapLaunch、wrapBackground、loginLabel、SERVICE_PREFIX。
 * [POS]: 总控台「新任务选账号」的唯一实现。server.mjs 的 newSession 调 wrapLaunch，没明说账号时：config 有 accountAuto 就问 pickAcctAuto（按 order 挑第一个没到线的号，12/20），
 *        没有才问 pickDefault（默认号到顶才退回 accountFallback.to，11/22）；/api/state 带 accountState 的结果；ui.html 只读结果，不碰钥匙串。
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */
// ───────────── 为什么这样做 ─────────────
// Claude Code 的登录只存一份（钥匙串里的 Claude Code-credentials），所有窗口共用。
// 要让某一个会话用另一个号，给它的进程设 CLAUDE_CODE_OAUTH_TOKEN（`claude setup-token` 生成的长期 token）。
// 只换登录，~/.claude、记忆、对话记录照旧共用；不用另开 CLAUDE_CONFIG_DIR（那会把记忆也拆成两份）。
// token 只放在钥匙串里（service = ccboard-account-<id>），不进 config.json、不进命令行参数：
// tmux 起的是一层 zsh，由它在会话里读钥匙串，再 exec claude。
import fs from 'node:fs';
import path from 'node:path';

export const SERVICE_PREFIX = 'ccboard-account-';
const SECURITY = process.env.CCBOARD_SECURITY || '/usr/bin/security';   // 测试换成假的，真钥匙串碰不到
const ID = /^[A-Za-z0-9][\w.-]{0,39}$/;           // 也要满足 statusline-tap.mjs 的 CCBOARD_ACCOUNT 规则 [\w.@-]{1,40}

// config.json 的 accounts：[{ id, name }]。写错就抛错，交给 server.mjs 的「整份不用」那条路
export function parseAccounts(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error('accounts 要是数组');
  const seen = new Set();
  return raw.map((a, i) => {
    if (!a || typeof a !== 'object' || !ID.test(String(a.id || ''))) throw new Error(`accounts[${i}].id 只能是字母数字开头、40 个字符以内的 [\\w.-]`);
    if (seen.has(a.id)) throw new Error(`accounts[${i}].id 重复：${a.id}`);
    seen.add(a.id);
    const name = typeof a.name === 'string' && a.name.trim() ? a.name.trim().slice(0, 40) : a.id;
    return { id: a.id, name };
  });
}

// config.json 的 accountFallback（11/22 Khalil：「我之后新建的任务开到主号」，总管 khalil-4c 定「主号真到顶才退回备用号」）：
// { to: 退到哪个号, at: 默认号读数到多少算到顶（50–100，不写 95）, toMax: 退回的号自己到多少就不往它那儿退（50–100，不写 = at）, note: 退回时追加一行的文件（完整路径，可不写） }。
// toMax 的起因（11/22 审查）：退回的号可能自己也有一条更低的线，主号到顶时不能把新任务送到同样到顶的号；两个都到顶就照旧开默认号。
// 写错只关掉这一项、说清原因，不连累整份 config（同 remote / apns）：返回 { fb: null | {to, at, note}, error }
export function parseFallback(raw, accounts, defaultAccount) {
  if (raw === undefined) return { fb: null, error: null };
  const bad = (why) => ({ fb: null, error: why });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('要是一个对象');
  const odd = Object.keys(raw).filter((k) => !['to', 'at', 'toMax', 'note'].includes(k));
  if (odd.length) return bad('不认识的键：' + odd.slice(0, 3).join('、').slice(0, 60));   // note 拼成 notes 就悄悄没有记录，所以拼错算写错
  if (!defaultAccount) return bad('没有 defaultAccount，没有可退的');
  if (!accounts.some((a) => a.id === raw.to)) return bad('to 要是 accounts 里登记过的 id');
  if (raw.to === defaultAccount) return bad('to 和 defaultAccount 是同一个号');
  const at = raw.at === undefined ? 95 : raw.at;
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 50 || at > 100) return bad('at 要是 50 到 100 之间的数');
  const toMax = raw.toMax === undefined ? at : raw.toMax;
  if (typeof toMax !== 'number' || !Number.isFinite(toMax) || toMax < 50 || toMax > 100) return bad('toMax 要是 50 到 100 之间的数');
  if (raw.note !== undefined && (typeof raw.note !== 'string' || !path.isAbsolute(raw.note))) return bad('note 要是完整路径');
  return { fb: { to: raw.to, at, toMax, note: raw.note || '' }, error: null };
}

// 没明说账号时开哪个号：默认号；默认号这周或这 5 小时的最新读数到了 at 才退回 to。entries 是 limits.mjs 汇总的 Claude 条目。
// 过了截止时间的窗口不算（重置以后照常开默认号）；默认号没有读数 = 不知道到没到顶，照常开默认号（和没这一项时一样）。
// 退回的号自己这周或这 5 小时也到了 toMax：不退，照旧开默认号，返回里带 blocked（服务记一笔）。读数可能带小数：比的是原数，返回的 used 取整（只给人看）。
// 返回 { id, from?, key?, used?, resetsAt? } 带 from 就是退回了；{ id, blocked: { key, used, to, toKey, toUsed } } 是两个号都到顶
export function pickDefault(defaultAccount, fb, entries, now = Date.now()) {
  if (!defaultAccount || !fb) return { id: defaultAccount || '' };
  const over = (account, line) => { const e = (entries || []).find((x) => x && x.account === account); return e && Array.isArray(e.windows) ? e.windows.find((w) => (w.key === 'week' || w.key === 'five_hour') && w.resetsAt > now && w.used >= line) : null; };
  const top = over(defaultAccount, fb.at);
  if (!top) return { id: defaultAccount };
  const full = over(fb.to, fb.toMax === undefined ? fb.at : fb.toMax);
  if (full) return { id: defaultAccount, blocked: { key: top.key, used: Math.round(top.used), resetsAt: top.resetsAt, to: fb.to, toKey: full.key, toUsed: Math.round(full.used) } };
  return { id: fb.to, from: defaultAccount, key: top.key, used: Math.round(top.used), resetsAt: top.resetsAt };
}

// ───────────── Auto 挑号（12/20） ─────────────
// 来历（12/20）：开新任务时不用自己选账号，服务按各号剩的额度挑。
// 只有 accountFallback 时，两个号都快到顶就两头不退，照旧开默认号，一开就卡额度；
// 只能自己在下拉里换号，或者手动改默认号、重置后再换回来。
// accountAuto 把「一个默认号 + 一条退路」换成一串号：按 order 挨个看，第一个没到线的就开它；重置以后读数作废，自己回到前面的号，不用人改 config。
// { order: ['main', 'alt', 'extra2'], line: { extra2: 80 }, hard: ['extra2'], five: 95, api: false, judge: true, note: '/…/fyi.md' }
//   order：按先后挨个看的号（accounts 里登记过的 id，至少一个、不重复）
//   line：各号的周额度线（50–100），没写的号 95
//   hard：哪几个号的周额度线是硬线（order 里的 id）：周读数到了线，全都到线时的兜底也不往它上面落。比如想给某个号留余量；没有硬线时，兜底会照「剩得最多」把卡一直送进那个号
//   five：5 小时额度线（50–100，各号一样），不写 95
//   api：别的窗口经接口开、没带 account 的也挑（不写 = false：总管 11/22 定「接口不带 account 的保持现状」）
//   judge：判官（自动收工、Auto 选档、自动续跑的小模型）也用这里挑的号，压过 judgeAccount（不写 = false）
//   note：开在 order 第一个以外的号、或全都到线时追加一行的文件（完整路径，可不写）
// 写错只关这一项、说清原因（同 accountFallback）：返回 { auto: null | {...}, error }
export function parseAcctAuto(raw, accounts) {
  if (raw === undefined) return { auto: null, error: null };
  const bad = (why) => ({ auto: null, error: why });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('要是一个对象');
  const odd = Object.keys(raw).filter((k) => !['order', 'line', 'hard', 'five', 'api', 'judge', 'note'].includes(k));
  if (odd.length) return bad('不认识的键：' + odd.slice(0, 3).join('、').slice(0, 60));
  if (!Array.isArray(raw.order) || !raw.order.length) return bad('order 要是至少有一个号的数组');
  const seen = new Set();
  for (const id of raw.order) {
    if (typeof id !== 'string') return bad('order 里要写号的 id（字符串）');   // 写成对象时 String(id) 自己会抛，整份 config 跟着不用（Codex 审稿第 4 条）
    if (!(accounts || []).some((a) => a.id === id)) return bad('order 里的「' + id.slice(0, 40) + '」不是 accounts 里登记过的 id');
    if (seen.has(id)) return bad('order 里「' + id + '」写了两次');
    seen.add(id);
  }
  const pct = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 50 && x <= 100;
  const line = {};
  if (raw.line !== undefined) {
    if (!raw.line || typeof raw.line !== 'object' || Array.isArray(raw.line)) return bad('line 要是 { 号: 线 } 的对象');
    for (const [id, v] of Object.entries(raw.line)) {
      if (!seen.has(id)) return bad('line 里的「' + id.slice(0, 40) + '」不在 order 里');
      if (!pct(v)) return bad('line.' + id.slice(0, 40) + ' 要是 50 到 100 之间的数');
      line[id] = v;
    }
  }
  const hard = [];
  if (raw.hard !== undefined) {
    if (!Array.isArray(raw.hard)) return bad('hard 要是号的数组');
    for (const id of raw.hard) {
      if (typeof id !== 'string') return bad('hard 里要写号的 id（字符串）');
      if (!seen.has(id)) return bad('hard 里的「' + id.slice(0, 40) + '」不在 order 里');
      if (hard.includes(id)) return bad('hard 里「' + id + '」写了两次');
      hard.push(id);
    }
  }
  const five = raw.five === undefined ? 95 : raw.five;
  if (!pct(five)) return bad('five 要是 50 到 100 之间的数');
  if (raw.api !== undefined && typeof raw.api !== 'boolean') return bad('api 要是 true 或 false');
  if (raw.judge !== undefined && typeof raw.judge !== 'boolean') return bad('judge 要是 true 或 false');
  if (raw.note !== undefined && (typeof raw.note !== 'string' || !path.isAbsolute(raw.note))) return bad('note 要是完整路径');
  return { auto: { order: [...raw.order], line: Object.fromEntries(raw.order.map((id) => [id, Object.hasOwn(line, id) ? line[id] : 95])), hard, five, api: raw.api === true, judge: raw.judge === true, note: raw.note || '' }, error: null };
}

// 挑哪个号：按 order 挨个看，跳过钥匙串里没 token 的、周读数到了自己那条 line 的、5 小时读数到了 five 的；第一个剩下的就是它。
// 读数的认法同 pickDefault：过了截止时间的窗口不算（重置了）；没有读数 = 不知道，当没到线；带小数按原数比，给人看的 used 取整。
// 例外（12/20）：hard 里的号一份周读数都没有就跳过（why 'noread'，带 hard，兜底也不碰）。别的号不这样：跳过了就没有新窗口开在它上面，再也读不到。
// 过了截止时间的周读数算读到过（知道它重置了），不算读不到。服务传给这里的 entries 已经删掉了过期的窗口（limits.mjs 的 claudeLimits），
// 所以另传 seen：取数文件里有过周读数的号（过没过期都算）。不传 seen 就只看 entries（Droid 审第 1 条）。
// 全都到线：在有 token 的号里挑实际剩得最多的（各号这周 / 这 5 小时两个读数里高的那个最小；一样按 order），带 allOver（服务记一笔、界面提示）。
// 不按「超线最少」：比如三个号各用到 100、97、90（第三个的线是 80）时，超线最少的是第二个（超 2），可它只剩 3%，开出来最先卡；第三个还剩 10%。线是平时的先后，到这一步看谁真有额度。
// 兜底不碰 hard 里周读数过了线的号（跳过记录里带 hard: true）；没别的可挑就回 id '' 带 allOver，服务照旧开默认号、记一笔。
// 一个有 token 的都没有：回 id ''，服务照旧（开默认号，没 token 由它报错）。
// 返回 { id, skipped: [{ id, why: 'token' | 'noread' | 'week' | 'five_hour', used?, line?, resetsAt?（why 那个窗口）, backAt?（所有过线窗口都重置的那一刻）, hard? }], allOver? }
export function pickAcctAuto(auto, entries, ready, now = Date.now(), seen = null) {
  if (!auto) return { id: '', skipped: [] };
  const has = new Set(ready || []), skipped = [], over = [];
  const raw = (id) => { const e = (entries || []).find((x) => x && x.account === id); return e && Array.isArray(e.windows) ? e.windows.filter((w) => w && (w.key === 'week' || w.key === 'five_hour') && typeof w.used === 'number') : []; };
  const live = (id) => raw(id).filter((w) => w.resetsAt > now);
  for (const id of auto.order) {
    if (!has.has(id)) { skipped.push({ id, why: 'token' }); continue; }
    if (auto.hard.includes(id) && !raw(id).some((w) => w.key === 'week') && !(seen && seen.has(id))) { skipped.push({ id, why: 'noread', hard: true }); continue; }
    const lineOf = (k) => (k === 'week' ? auto.line[id] : auto.five);
    const hit0 = live(id).filter((w) => w.used >= lineOf(w.key)).sort((a, b) => (b.used - lineOf(b.key)) - (a.used - lineOf(a.key)) || (a.key === 'week' ? -1 : 1))[0];   // 记超得多的那个；一样多记周（重置得晚，提示里更有用）
    if (!hit0) return { id, skipped };
    const wk = auto.hard.includes(id) ? live(id).find((w) => w.key === 'week' && w.used >= auto.line[id]) : null;   // 硬线只看周：5 小时几个钟头就重置
    const stop = !!wk, hit = wk || hit0;   // 过了硬线，原因记周（不然提示里写成「5 小时 100%（硬线）」，Codex 复审第 6 条）
    const backAt = Math.max(...live(id).filter((w) => w.used >= lineOf(w.key)).map((w) => w.resetsAt));   // 所有过线窗口都重置了才回得来（Codex 审稿第 5 条）
    const s = { id, why: hit.key, used: Math.round(hit.used), line: lineOf(hit.key), resetsAt: hit.resetsAt, backAt, ...(stop ? { hard: true } : {}) };
    skipped.push(s); if (!stop) over.push({ id, worst: Math.max(...live(id).map((w) => w.used)) });
  }
  if (!skipped.some((x) => x.why !== 'token')) return { id: '', skipped };
  if (!over.length) return { id: '', skipped, allOver: true };
  return { id: over.reduce((a, b) => (b.worst < a.worst ? b : a)).id, skipped, allOver: true };
}

// Auto 挑号的「恢复」记账（4c 12/20：note 只在状态变的时候写，恢复也写一行）。纯函数，服务每开成一张 Auto 卡调一次。
// st = { was: Map(号 → 回来的时刻)（上次因为额度 / 读不到跳过的号）, seq }；pick = pickAcctAuto 的结果；seq = 这次挑号的先后号。
// 返回新的 st，另带 back: [[号, 时刻]]：这次看过、没跳过 = 恢复了。服务把恢复那行写进 note 以后才从 was 里删（写不进下次再试，Codex 第五轮第 4 条）。
// - 先挑、后开完的那张（seq 不比上次大）什么都不改：并发时以后挑的那次看到的为准（第 3 条）
// - 这次没看到的号（挑中的号后面的）不算恢复；这次因为没读到 token 跳过的号不知道额度，留着旧的，不算恢复（第 1 条）
export function autoTrack(st, pick, order, seq) {
  if (!pick || !(seq > st.seq)) return { was: st.was, seq: st.seq, back: [], fresh: false };   // fresh false：服务连跳过 / 兜底的 note 也不写（Droid 审第 3 条）
  const seen = pick.allOver ? order : order.slice(0, order.indexOf(pick.id) + 1);
  const skip = new Map(pick.skipped.map((x) => [x.id, x.why]));
  const was = new Map(), back = [];
  for (const [id, at] of st.was) {
    if (!seen.includes(id) || skip.get(id) === 'token') { was.set(id, at); continue; }
    if (!skip.has(id)) { back.push([id, at]); was.set(id, at); }
  }
  for (const x of pick.skipped) if (x.why !== 'token') was.set(x.id, x.backAt);
  return { was, seq, back, fresh: true };
}

// 每个号钥匙串里有没有 token。只问「有没有这一项」，不取值（不带 -w），不会弹授权窗。30 秒内复用上一次的结果
let cache = { at: 0, list: [] };
export async function accountState(accounts, run, now = Date.now()) {
  if (!accounts.length) return [];
  if (now - cache.at < 30000 && cache.list.length === accounts.length) return cache.list;
  const list = [];
  for (const a of accounts) {
    const r = await run(SECURITY, ['find-generic-password', '-s', SERVICE_PREFIX + a.id], { timeout: 5000 });
    list.push({ ...a, ready: r.ok });
  }
  cache = { at: now, list };
  return list;
}
export function forgetState() { cache = { at: 0, list: [] }; }

// 把「claude 及其参数」包一层：会话里先读钥匙串，读不到就停在屏幕上说明原因，读到了再 exec。
// 返回给 tmux new-session 的完整 argv。token 不出现在任何参数里，只有 service 名
const SCRIPT = [
  'export CCBOARD_ACCOUNT="$3"',
  'export CLAUDE_CODE_OAUTH_TOKEN="$("$1" find-generic-password -s "$2" -w 2>/dev/null)"',
  'shift 3',
  'if [[ -z "$CLAUDE_CODE_OAUTH_TOKEN" ]]; then print -u2 "总控台：钥匙串里没有这个账号的 token（$CCBOARD_ACCOUNT）。窗口 2 分钟后关闭。"; sleep 120; exit 1; fi',
  'exec "$@"',
].join('\n');
export function wrapLaunch(account, argv) {
  if (!account) return argv;
  return ['/bin/zsh', '-fc', SCRIPT, 'ccboard', SECURITY, SERVICE_PREFIX + account.id, account.id, ...argv];
}
// 后台调用（判官 judge、自动续跑的小模型）用同一个包法，只是读不到 token 时马上退（码 45）、原因写 stderr：
// 窗口那一版会在屏幕上停 2 分钟给人看，后台调用照搬就白等到 90 秒超时（11/20 judge 换号）
const SCRIPT_BG = SCRIPT.replace('print -u2 "总控台：钥匙串里没有这个账号的 token（$CCBOARD_ACCOUNT）。窗口 2 分钟后关闭。"; sleep 120; exit 1', 'print -u2 "钥匙串里没有这个账号的 token（$CCBOARD_ACCOUNT）"; exit 45');
if (SCRIPT_BG === SCRIPT) throw new Error('accounts.mjs：SCRIPT_BG 没换掉等 2 分钟那一句');
export function wrapBackground(account, argv) {
  if (!account) return argv;
  return ['/bin/zsh', '-fc', SCRIPT_BG, 'ccboard', SECURITY, SERVICE_PREFIX + account.id, account.id, ...argv];
}

// 默认那一项写成「默认（当前登录 ben…）」：从 ~/.claude.json 取邮箱的前 3 个字符，界面只给这么多
export function loginLabel(home) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8'));
    const e = String((j.oauthAccount || {}).emailAddress || '');
    return e ? e.slice(0, 3) + '…' : null;
  } catch { return null; }
}
