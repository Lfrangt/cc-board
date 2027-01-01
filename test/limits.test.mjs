/**
 * [INPUT]: 依赖 ../limits.mjs（或命令行给的另一份，比如改坏版）和 ../statusline-tap.mjs（端到端那两项；环境变量 CCBOARD_TEST_TAP 可以换成另一份）。Codex 记录夹具照真实 rollout 里 token_count 事件的结构手搭（limit_id、primary、plan_type），Claude 的取数文件照 tap 脚本写出来的样子。
 * [OUTPUT]: 逐项打印 ok / FAIL，退出码 0 = 全过。带 --mutants 时改跑反向对照：造 80 个改坏的 limits.mjs 和 33 个改坏的 statusline-tap.mjs，每个都必须让本测试变红（--mutants tap 只跑后 33 个）
 * [POS]: test/ 的「各订阅周额度」测试。不起服务，在临时目录里造假主目录和假数据目录，两秒内跑完。
 *        测：Codex 取最后一条而不是第一条、只认订阅那一条限额、截断的行不崩、窗口缺字段就丢、过期窗口丢掉；Claude 的多个窗口按周窗口截止时间分成各自的号、有标记的号认领同截止时间的无标数据、几个会话轮流更新时先后不跳；会话号和账号标记进文件名前要过滤；tap 脚本落盘只有额度、坏输入安静退出。
 *        Gemini 余额估算（11/23）：锚点 − 锚点之后的账本花费，折回锚点币种；没有锚点或锚点写坏了就没有这一项；.tsv 只有分钟（锚点那一分钟算上）；.jsonl 出现后更早的 .tsv 行才算（不重复数）；坏行数进 bad、不算花费；余额封在 0；浮点尾巴去掉；锚点文件和取数文件同目录、互不被清。
 *        12/20 读数取最大：同一个号的几份读数，five_hour、week 各认截止时间最晚的那一期（60 秒以内算同一期）、取这一期里最高的；甲–庚七例（旧的低读数盖新的高读数、两窗口各取各的、周重置、两期都没过期、只有一条、now = 0 不过期、没标账号的分组）。
 *        11/28：Antigravity 订阅（agy 的 tap 文件：取最新、(1 − left) × 100、1970 记 null、.tmp 不读、第三方另放）；Claude API 余额（同 Gemini 的锚点 + 赠金：先到期的先花、过期没花完的作废、写坏整个锚点不认）；
 *        Factory 券（只加 tokenUsage、按修改时间过滤起点、.bak 不算、坏的进 bad、total 才有 left）；三个锚点文件不被 purgeTaps 清掉。
 *        11/29 Droid 额度格审查四条：截止时间读不懂 / 没给 / 已经过了 → 窗口记「未知」（used null + unknown true），明写 null 照旧当没开始计；shapeKeys 清键名；
 *        server.mjs 的 fetch 不跟跳转、factoryKey 的 SIGKILL / 8 秒兜底、key-timeout 和 nokey 分开（server.mjs 导不出来，这几条是源码检查）。
 *        12/21 取数脚本写的 at 是最后一次回复的时刻：缓存到期 / 改窗口大小时重跑不盖新时间、盖错过的旧文件会改回来、没有缓存信息时和上次存的比；同一个会话开着两份进程时，闲着的那份不把新读数改回旧的。
 *        收起时钉住哪几条（11/24 ng 车）：limitPins 默认 = 没标账号的那条 + defaultAccount 那条、config 的 limitsPin 压过默认、回拷贝；parseLimitsPin 认得的写法、去重、写错整项不用并说原因。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/limits.test.mjs [limits.mjs 的路径]      node test/limits.test.mjs --mutants [tap]
import path from 'node:path'; import fs from 'node:fs'; import os from 'node:os'; import { spawnSync } from 'node:child_process';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const TAP = path.resolve(process.env.CCBOARD_TEST_TAP || path.join(HERE, '../statusline-tap.mjs'));
const SRC = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE, '../limits.mjs'));

// ── 反向对照：每次只改坏一处规则，本测试必须变红 ──
if (process.argv.includes('--mutants')) {
  const src = fs.readFileSync(SRC, 'utf8'); const dir = path.join(HERE, '.tmp', 'limits-mutants'); fs.mkdirSync(dir, { recursive: true });
  const M = {
    'any-limit-id':      ["if (rl.limit_id && rl.limit_id !== 'codex') continue;", ''],
    'any-event-type':    ["if (!p || p.type !== 'token_count') continue;", 'if (!p) continue;'],
    'first-record-wins': ['if (best && at < best.at) continue;', 'if (best) continue;'],
    'week-is-other':     ["minutes === 10080 ? 'week' : 'other'", "'other'"],
    'codex-seconds':     ['used: Math.max(0, w.used_percent), resetsAt: w.resets_at * 1000 }', 'used: Math.max(0, w.used_percent), resetsAt: w.resets_at }'],
    'tap-seconds':       ['used: Math.max(0, w.used_percentage), resetsAt: w.resets_at * 1000 }', 'used: Math.max(0, w.used_percentage), resetsAt: w.resets_at }'],
    'codex-keeps-expired': ['windows: best.windows.filter((w) => w.resetsAt > now) }', 'windows: best.windows }'],
    'claude-keeps-expired': ['windows: t.windows.filter((w) => w.resetsAt > now) }', 'windows: t.windows }'],
    'no-account-merge':  ['t.account || named.get(anchorOf(t)) || null', 't.account || null'],
    'latest-tap-wins':   ['x.w.used > best.w.used || (x.w.used === best.w.used && x.at > best.at)', 'x.at > best.at'],
    'oldest-tap-wins':   ['x.w.used > best.w.used || (x.w.used === best.w.used && x.at > best.at)', 'false'],
    'period-ignored':    ['const period = ws.filter((x) => x.w.resetsAt >= from);', 'const period = ws;'],
    'no-period-slack':   ['const PERIOD_SLACK_MS = 60000;', 'const PERIOD_SLACK_MS = 0;'],
    'earliest-period':   ['const from = Math.max(...ws.map((x) => x.w.resetsAt)) - PERIOD_SLACK_MS;', 'const from = Math.min(...ws.map((x) => x.w.resetsAt)) - PERIOD_SLACK_MS;'],
    'at-not-period':     ['for (const x of period) if (x.at > at) at = x.at;', 'for (const x of ws) if (x.at > at) at = x.at;'],
    'no-stable-sort':    ['.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))', ''],
    'path-traversal':    ['const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/;', 'const SESSION_ID = /^.+$/;'],
    'coerce-session':    ["typeof session === 'string' && SESSION_ID.test(session) ?", 'SESSION_ID.test(String(session)) ?'],
    'any-account-text':  ['const ACCOUNT_ID = /^[\\w.@-]{1,40}$/;', 'const ACCOUNT_ID = /^.*$/;'],
    'purge-keeps-all':   ['now - fs.statSync(p).mtimeMs > TAP_KEEP_MS', 'false'],
    'corrupt-trusted':   ['if (!d || typeof d !== \'object\' || !num(d.at)) continue;', 'if (!d) continue;'],
    // ── Gemini 余额估算 ──
    'gem-no-clamp':      ['Math.max(0, a.amount - spent - g.lost)', 'a.amount - spent - g.lost'],
    'gem-no-round':      ['const r6 = (x) => Math.round(x * 1e6) / 1e6;', 'const r6 = (x) => x;'],
    'gem-tsv-no-floor':  ['x.at >= floor && x.at < jsonlFrom', 'x.at >= at && x.at < jsonlFrom'],
    'gem-no-dedup':      ['x.at >= floor && x.at < jsonlFrom', 'x.at >= floor'],
    'gem-jsonl-before-anchor': [': !(x.at >= at)', ': false'],
    'gem-rate-ignored':  ['const spent = spentUsd / rate;', 'const spent = spentUsd;'],
    'gem-usd-rate-trusted': ["const rate = currency === 'USD' ? 1 : a.usdPerUnit;", "const rate = currency === 'USD' && !num(a.usdPerUnit) ? 1 : a.usdPerUnit;"],
    'gem-rate-guessed':  ["const rate = currency === 'USD' ? 1 : a.usdPerUnit;", "const rate = currency === 'USD' ? 1 : (a.usdPerUnit || 1);"],
    'gem-seconds-accepted': ['return Number.isFinite(t) && t >= 1e11 ? t : null;', 'return Number.isFinite(t) ? t : null;'],
    'gem-tsv-time-unchecked': ['if (+m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31 || +m[4] > 23 || +m[5] > 59 || +(m[6] || 0) > 59) return null;', ''],
    'gem-negative-usd':  ['if (at == null || !num(usd) || usd < 0) { bad++; continue; }', 'if (at == null || !num(usd)) { bad++; continue; }'],
    'gem-negative-amount': ['a.amount < 0 || ', ''],
    'gem-currency-any':  ['/^[A-Z]{3}$/.test(a.currency)', 'true'],
    'gem-size-uncapped': ['|| st.size > GEMINI_LEDGER_MAX', ''],
    'gem-missing-file-bad': ["bad: e && e.code === 'ENOENT' ? 0 : 1", 'bad: 1'],
    'gem-bad-ext-ignored': ['if (!kind) return { rows: [], bad: 1 };', 'if (!kind) return { rows: [], bad: 0 };'],
    'gem-header-is-bad': ["if (head && line.startsWith('time\\t')) continue;", ''],
    'gem-estimate-false': ['estimate: true, rows, bad', 'estimate: false, rows, bad'],
    'gem-purge-eats-anchor': ["if (!f.startsWith(TAP_PREFIX) || !f.endsWith('.json')) continue;", "if (!f.endsWith('.json')) continue;"],
    // 11/24 ng 车：收起时钉住哪几条
    'pin-config-ignored': ['if (Array.isArray(pin)) return [...pin];', ''],
    'pin-not-copy': ['if (Array.isArray(pin)) return [...pin];', 'if (Array.isArray(pin)) return pin;'],
    'pin-no-default-account': [' || (defaultAccount && e.account === defaultAccount)', ''],
    'pin-no-anon': ['e.account == null || ', ''],
    'pin-loose-id': ['const PIN_ID = /^(?:claude:[\\w.@-]{1,40}|codex|gemini|agy|anthropic|aigw|droid)$/;', 'const PIN_ID = /^.+$/;'],
    'pin-no-dedupe': ['return { pin: [...new Set(v)] };', 'return { pin: [...v] };'],
    'pin-max-dropped': ["if (v.length > LIMITS_PIN_MAX) return { pin: null, error: '最多 ' + LIMITS_PIN_MAX + ' 个' };", ''],
    // 11/28：Antigravity 订阅、赠金、Claude API、Factory 券
    'agy-keeps-expired': ['if (resetsAt != null && resetsAt <= now) continue;', ''],
    'agy-oldest-wins':   ['if (!best || d.at > best.at) best = d;', 'if (!best) best = d;'],
    'agy-1970-is-real':  ['Number.isFinite(t) && t > 86400000 ? t : null', 'Number.isFinite(t) ? t : null'],
    'agy-left-as-used':  ['used: Math.round((1 - q.left) * 1000) / 10', 'used: Math.round(q.left * 1000) / 10'],
    'agy-tmp-matched':   ['const AGY_TAP = /\\.tap\\.json$/;', 'const AGY_TAP = /\\.tap\\.json/;'],
    'agy-3p-mixed-in':   ["(fam === 'gemini' ? windows : thirdParty).push(w);", 'windows.push(w);'],
    'grant-no-expiry-loss': ['if (x.expired) lost += x.left;', ''],
    'grant-late-first':  ['list.sort((p, q) => p.expiresAt - q.expiresAt);', 'list.sort((p, q) => q.expiresAt - p.expiresAt);'],
    'grant-over-amount': ['if (list.reduce((s, x) => s + x.amount, 0) > amount + 1e-9) return null;', ''],
    'grant-bad-ignored': ['if (!Array.isArray(v) || v.length > GRANTS_MAX) return null;', 'if (!Array.isArray(v) || v.length > GRANTS_MAX) return { list: [], lost: 0 };'],
    'anth-id-gemini':    ["return anchorBalance(anthropicAnchorFile(dir), 'anthropic', now, opts.ledgers);", "return anchorBalance(anthropicAnchorFile(dir), 'gemini', now, opts.ledgers);"],
    'balance-no-ledger-count': ['    nLedgers++;', ''],
    'droid-inclusive':   ['?.tokenUsage?.factoryCredits', '?.inclusiveTokenUsage?.factoryCredits'],
    'droid-no-since':    ['if (fs.statSync(p).mtimeMs < since) continue;', ''],
    'droid-bak-counted': ["if (!n.endsWith('.settings.json')) continue;", "if (!n.includes('.settings.json')) continue;"],
    'droid-total-unchecked': ['if (a.total != null && (!num(a.total) || a.total <= 0)) return null;', ''],
    'droid-bad-silent':  ['} else if (u !== undefined) bad++;', '}'],
    // 11/28 晚：Antigravity 关窗留最后一份、Droid 真额度
    'agyk-no-keep-read': ['if (saved) best = kept;', ''],
    'agyk-old-overwrites': ['(!kept || best.at > kept.at)) {', ') {'],
    'agyk-write-ignored': ["opts.write !== false && ", ''],
    'agyk-full-tap-saved': ['const slim = { at: best.at, plan: typeof best.plan === \'string\' ? best.plan.slice(0, 40) : null, quota: q };', 'const slim = best;'],
    'agyk-expired-null': ['if (!windows.length && !saved) return null;', 'if (!windows.length) return null;'],
    'dapi-month-other':  ["['monthly', 'month']];", "['monthly', 'other']];"],
    'dapi-keeps-rolled': ['if (w.unknown || (w.windowEnd != null && !(num(w.windowEnd) && w.windowEnd > now))) {', 'if (w.unknown) {'],
    'dapi-unlimited-drawn': ['if (w.unlimited === true) { out[k] = { unlimited: true }; continue; }', ''],
    'dapi-core-mixed':   ['core: droidWins(slim.core, now) };', 'core: [] };'],
    'dapi-ms-only':      ['const end = w.windowEnd === null ? null : stamp(w.windowEnd);', 'const end = w.windowEnd;'],
    // 11/29 审查四条：读不准写「未知」、日志键名截长
    'dapi-unknown-zero': ['out.push({ key, used: null, resetsAt: null, unknown: true }); continue;', 'out.push({ key, used: 0, resetsAt: null }); continue;'],
    'dapi-bad-end-not-started': ['w.windowEnd !== null && end == null ? { usedPercent: w.usedPercent, windowEnd: null, unknown: true } : ', ''],
    'shape-no-sanitize': ["const n = k.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, SHAPE_KEY_LEN);", 'const n = k.slice(0, SHAPE_KEY_LEN);'],
    'shape-no-key-len':  ["const n = k.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, SHAPE_KEY_LEN);", "const n = k.replace(/[^A-Za-z0-9_.-]/g, '');"],
    'shape-no-count':    ['      if (!left) break;\n', ''],
    'shape-no-total':    ["return parts.join(' ').slice(0, SHAPE_LEN);", "return parts.join(' ');"],
  };
  // 取数脚本的改坏版：和一份 limits.mjs 放在同一个目录（它按相对路径 import）
  const TM = {
    'tap-always-now':        ['next.at = t ?? (same ? prev.at : now);', 'next.at = now;'],
    'tap-no-cache-time':     ['next.at = t ?? (same ? prev.at : now);', 'next.at = same ? prev.at : now;'],
    'tap-no-fallback':       ['next.at = t ?? (same ? prev.at : now);', 'next.at = t ?? now;'],
    'tap-ttl-fixed':         ['m[1] * TTL_MS[m[2]]', '3600000'],
    'tap-expiry-as-reply':   [' - m[1] * TTL_MS[m[2]]', ''],
    'tap-future-reply-ok':   ['t > 0 && t < now + 5000 ? Math.min(t, now) : null', 'Math.min(t, now)'],
    'tap-no-clamp':          ['? Math.min(t, now) : null', '? t : null'],
    'tap-account-ignored':   [' && prev.account === next.account\n', '\n'],
    'tap-future-prev-ok':    [' && prev.at <= now', ''],
    'tap-prev-at-any-type':  ["typeof prev.at === 'number' && prev.at > 0 && ", ''],
    'tap-lost-window-news':  ['!!next.rate_limits[k] || !(p && p.resets_at * 1000 > now)', '!!next.rate_limits[k]'],
    'tap-new-window-missed': ["Object.entries(next.rate_limits).every(([k, w]) => JSON.stringify(w) === JSON.stringify(prev.rate_limits[k]))", "Object.entries(prev.rate_limits).every(([k, w]) => !next.rate_limits[k] || JSON.stringify(w) === JSON.stringify(next.rate_limits[k]))"],
    'tap-always-writes':     ['if (body !== old && (', 'if (('],
    'tap-writes-once':       ['if (body !== old && (', 'if (!old && ('],
    // 12/21 独立审（Droid 上的 Opus 5.5）造出来、当时测试照样绿的四种，和它提的「闲着的那份进程改回旧值」
    'tap-no-round-up':       ['t < now + 5000', 't <= now'],
    'tap-same-pct-is-old':   ['JSON.stringify(w) === JSON.stringify(prev.rate_limits[k])', 'w.used_percentage === (prev.rate_limits[k] || {}).used_percentage'],
    'tap-reply-in-1970':     ['return t > 0 && ', 'return '],
    'tap-seconds-as-minutes': ['s: 1000,', 's: 60000,'],
    'tap-dup-overwrites':    ['(same || !behind(prev, next, t, now))', '(true)'],
    'tap-old-stamp-stays':   ['(same || !behind(prev, next, t, now))', '(!behind(prev, next, t, now))'],
    'tap-behind-any-number': [' && p.used_percentage >= w.used_percentage; });', '; });'],
    'tap-behind-other-week': ['Math.abs(p.resets_at - w.resets_at) <= 60 && ', ''],
    'tap-behind-any-time':   ['(t !== null && t >= prev.at)', 'false'],
    'tap-behind-needs-time': ['(t !== null && t >= prev.at)', '(t === null || t >= prev.at)'],
    'tap-behind-exact-sec':  ['Math.abs(p.resets_at - w.resets_at) <= 60', 'p.resets_at === w.resets_at'],
    'tap-behind-wide-period': ['Math.abs(p.resets_at - w.resets_at) <= 60', 'Math.abs(p.resets_at - w.resets_at) <= 86400'],
    'tap-behind-tie-blocked': ['(t !== null && t >= prev.at)', '(t !== null && t > prev.at)'],
    'tap-behind-one-is-enough': ['return Object.entries(next.rate_limits).every(', 'return Object.entries(next.rate_limits).some('],
    'tap-behind-extra-ok':   ['return !!p && Math.abs', 'return !p || Math.abs'],
    'tap-behind-other-acct': ['if (prev.account !== next.account) return t !== null;', 'if (prev.account !== next.account) return false;'],
    'tap-behind-acct-mixed': ['if (prev.account !== next.account) return t !== null;', ''],
    'tap-drops-live-window': ['!!next.rate_limits[k] || !(p && p.resets_at * 1000 > now)', 'true'],
    'tap-bad-prev-crashes':  [" && !!prev.rate_limits && typeof prev.rate_limits === 'object'", ''],
    'tap-world-readable':    ['{ mode: 0o600 }', '{}'],
    'tap-direct-write':      ['fs.writeFileSync(tmp, body, { mode: 0o600 }); fs.renameSync(tmp, file);', 'fs.writeFileSync(file, body, { mode: 0o600 });'],
  };
  let bad = 0;
  const tsrc = fs.readFileSync(TAP, 'utf8'), tdir = path.join(dir, 'tap'); fs.mkdirSync(tdir, { recursive: true }); fs.writeFileSync(path.join(tdir, 'limits.mjs'), src);
  for (const [name, [a, b]] of Object.entries(TM)) {
    if (tsrc.split(a).length !== 2) { console.log('FAIL ' + name + '：要替换的原文不是正好 1 处'); bad++; continue; }
    const f = path.join(tdir, name + '.mjs'); fs.writeFileSync(f, tsrc.replace(a, () => b));
    const r = spawnSync(process.execPath, [new URL(import.meta.url).pathname], { encoding: 'utf8', env: { ...process.env, CCBOARD_TEST_TAP: f } });
    const red = r.status !== 0; if (!red) bad++;
    console.log((red ? 'ok   ' : 'FAIL ') + name + '：' + (r.stdout.trim().split('\n').filter((l) => /FAIL/.test(l)).slice(0, 1).join('') || r.stdout.trim().split('\n').pop() || ''));
  }
  if (!process.argv.includes('tap')) for (const [name, [a, b]] of Object.entries(M)) {
    if (src.split(a).length !== 2) { console.log('FAIL ' + name + '：要替换的原文不是正好 1 处'); bad++; continue; }
    const f = path.join(dir, name + '.mjs'); fs.writeFileSync(f, src.replace(a, b));
    const r = spawnSync(process.execPath, [new URL(import.meta.url).pathname, f], { encoding: 'utf8' });
    const red = r.status !== 0; if (!red) bad++;
    console.log((red ? 'ok   ' : 'FAIL ') + name + '：' + (r.stdout.trim().split('\n').filter((l) => /FAIL/.test(l)).slice(0, 1).join('') || r.stdout.trim().split('\n').pop() || ''));
  }
  console.log(bad ? bad + ' 个改坏版没让测试变红' : '全部改坏版都让测试变红');
  process.exit(bad ? 1 : 0);
}

const L = await import(SRC);
let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };
const same = (got, want, name) => ok(JSON.stringify(got) === JSON.stringify(want), name, JSON.stringify(got));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-limits-'));
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

const NOW = Date.UTC(2026, 10, 15, 18, 0, 0), SEC = (ms) => Math.round(ms / 1000);
const WEEK_END = NOW + 3 * 86400000, FIVE_END = NOW + 3600000;

// ── Codex 夹具：和真实 rollout 里的 token_count 同构 ──
const rl = (over = {}) => ({ limit_id: 'codex', limit_name: null, primary: { used_percent: 34.0, window_minutes: 10080, resets_at: SEC(WEEK_END) }, secondary: null, credits: { has_credits: true, unlimited: false, balance: '1' }, plan_type: 'prolite', rate_limit_reached_type: null, ...over });
const tc = (ts, limits, type = 'token_count') => JSON.stringify({ timestamp: new Date(ts).toISOString(), type: 'event_msg', payload: { type, info: null, rate_limits: limits } });

console.log('Codex：从一段 rollout 里取最后一条额度');
{
  const got = L.parseCodexTail(tc(NOW - 60000, rl()));
  same(got && { plan: got.plan, windows: got.windows }, { plan: 'prolite', windows: [{ key: 'week', used: 34, resetsAt: WEEK_END }] }, '周窗口：用了 34%、截止时间换成毫秒、套餐名带出来');
  ok(got && got.at === NOW - 60000, '记录时间取事件自己的时间戳');
  const two = L.parseCodexTail([tc(NOW - 120000, rl({ primary: { used_percent: 20, window_minutes: 10080, resets_at: SEC(WEEK_END) } })), tc(NOW - 60000, rl())].join('\n'));
  ok(two && two.windows[0].used === 34, '两条取靠后的（34，不是 20）');
  const swapped = L.parseCodexTail([tc(NOW - 60000, rl()), tc(NOW - 120000, rl({ primary: { used_percent: 20, window_minutes: 10080, resets_at: SEC(WEEK_END) } }))].join('\n'));
  ok(swapped && swapped.windows[0].used === 34, '行顺序倒过来也取时间戳最新的');
  ok(L.parseCodexTail(tc(NOW, rl({ limit_id: 'codex_other_model' }))) === null, '别的限额（不是订阅的）不认');
  ok(L.parseCodexTail(tc(NOW, rl(), 'agent_message')) === null, '不是 token_count 的事件不认');
  const cut = '":{"used_percent":99}},"rate_limits":{"primary":{"used_perc\n' + tc(NOW, rl());
  ok(L.parseCodexTail(cut) && L.parseCodexTail(cut).windows[0].used === 34, '尾巴第一行被截断也不崩，后面的照常取');
  same(L.parseCodexTail('不是 json\n{"rate_limits":'), null, '全是坏行就是没有');
  const both = L.parseCodexTail(tc(NOW, rl({ primary: { used_percent: 6, window_minutes: 300, resets_at: SEC(FIVE_END) }, secondary: { used_percent: 41, window_minutes: 10080, resets_at: SEC(WEEK_END) } })));
  same(both.windows.map((w) => [w.key, w.used]), [['five_hour', 6], ['week', 41]], '5 小时和周两个窗口都认，各用各的名字');
  const holey = L.parseCodexTail(tc(NOW, rl({ primary: { used_percent: 34, window_minutes: 10080 } })));
  same(holey && holey.windows, [], '窗口缺截止时间就丢（不猜）');
  const over = L.parseCodexTail(tc(NOW, rl({ primary: { used_percent: 104.5, window_minutes: 10080, resets_at: SEC(WEEK_END) } })));
  ok(over && over.windows[0].used === 104.5, '超过 100 的原样给，界面自己封顶');
}

console.log('Codex：在假主目录里找最近的记录');
{
  const home = path.join(TMP, 'home'); const dayDir = (ms) => { const d = new Date(ms); return path.join(home, '.codex/sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')); };
  const put = (ms, name, lines, mtime) => { const dir = dayDir(ms); fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, name); fs.writeFileSync(f, lines.join('\n') + '\n'); if (mtime) fs.utimesSync(f, mtime / 1000, mtime / 1000); return f; };
  const cx = path.join(home, '.codex');
  same(L.codexLimits(cx, NOW), null, '没有 ~/.codex/sessions 就是没有');
  put(NOW - 5 * 86400000, 'rollout-old.jsonl', [tc(NOW - 5 * 86400000, rl({ primary: { used_percent: 10, window_minutes: 10080, resets_at: SEC(WEEK_END) } }))], NOW - 5 * 86400000);
  const today = put(NOW, 'rollout-today.jsonl', [tc(NOW - 600000, rl({ primary: { used_percent: 30, window_minutes: 10080, resets_at: SEC(WEEK_END) } }))], NOW - 600000);
  // 老日期目录里的文件被续跑了：里面有更新的记录。按记录的时间戳取，不按目录日期
  put(NOW - 2 * 86400000, 'rollout-resumed.jsonl', [tc(NOW - 120000, rl())], NOW - 120000);
  const got = L.codexLimits(cx, NOW);
  ok(got && got.id === 'codex' && got.provider === 'codex' && got.account === null && got.plan === 'prolite', '条目：id、来源、套餐名');
  ok(got && got.windows[0].used === 34 && got.at === NOW - 120000, '续跑的老会话里更新的记录胜出（34，不是今天文件里的 30）');
  // 文件长了：不能还用缓存里的旧读数
  fs.appendFileSync(today, tc(NOW - 30000, rl({ primary: { used_percent: 36, window_minutes: 10080, resets_at: SEC(WEEK_END) } })) + '\n');
  const again = L.codexLimits(cx, NOW);
  ok(again && again.windows[0].used === 36, '文件追加了新记录，下一次读到的是新的（36）');
  const late = L.codexLimits(cx, WEEK_END + 60000);
  ok(late && late.windows.length === 0 && late.at === NOW - 30000, '窗口过了截止时间：窗口丢掉，条目还在（界面显示「没有数据」）');
}

// ── Claude 夹具：tap 脚本写出来的取数文件 ──
const dir = path.join(TMP, 'limits'); fs.mkdirSync(dir, { recursive: true });
const tap = (session, at, { week, five, account, weekEnd = WEEK_END } = {}) => {
  const rate_limits = {}; if (five != null) rate_limits.five_hour = { used_percentage: five, resets_at: SEC(FIVE_END) }; if (week != null) rate_limits.seven_day = { used_percentage: week, resets_at: SEC(weekEnd) };
  fs.writeFileSync(path.join(dir, 'claude-' + session + '.json'), JSON.stringify({ v: 1, at, session, account: account ?? null, rate_limits }));
};
const clear = () => { for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { force: true }); };

console.log('Claude：汇总状态栏取走的额度');
{
  same(L.claudeLimits(path.join(TMP, 'nope'), NOW), [], '取数目录不存在就是空');
  tap('aaaa1111-0001', NOW - 5000, { week: 1.4, five: 6.2 });
  let g = L.claudeLimits(dir, NOW);
  ok(g.length === 1 && g[0].provider === 'claude' && g[0].account === null && /^claude:w\d+$/.test(g[0].id), '一个会话 → 一条，没标账号，id 按周窗口截止时间');
  same(g[0].windows, [{ key: 'five_hour', used: 6.2, resetsAt: FIVE_END }, { key: 'week', used: 1.4, resetsAt: WEEK_END }], '两个窗口都带出来，截止时间换成毫秒');
  clear();
  // 同一个号的两个会话：周截止时间相同。文件名靠前的旧、靠后的新（读目录是排过序的，「取第一个」的写法会错）
  tap('aaaa1111-0001', NOW - 90000, { week: 1, five: 5 }); tap('zzzz9999-0002', NOW - 1000, { week: 2, five: 8 });
  g = L.claudeLimits(dir, NOW); ok(g.length === 1 && g[0].windows[1].used === 2, '同一个号的多个会话合成一条，取最近更新的那个（2，不是文件名靠前的 1）');
  // 两个号：周截止时间不同。文件名靠前的反而截止晚，结果要按 id 排而不是按文件顺序
  clear(); tap('aaaa1111-0001', NOW - 1000, { week: 50, weekEnd: WEEK_END + 86400000 }); tap('zzzz9999-0002', NOW - 1000, { week: 7, weekEnd: WEEK_END });
  g = L.claudeLimits(dir, NOW); ok(g.length === 2, '周截止时间不同 = 两个号 = 两条');
  ok(g.length === 2 && g[0].windows[0].resetsAt === WEEK_END && g[1].windows[0].resetsAt === WEEK_END + 86400000, '先后按 id 定，不跟着文件顺序跳');
  // 有账号标记的会话认领同截止时间的无标数据
  clear(); tap('aaaa1111-0001', NOW - 90000, { week: 3 }); tap('zzzz9999-0002', NOW - 1000, { week: 4, account: 'ben' });
  g = L.claudeLimits(dir, NOW); ok(g.length === 1 && g[0].account === 'ben' && g[0].id === 'claude:ben', '标了账号的会话把同截止时间的无标数据认成自己的，不重复出一条');
  clear(); tap('aaaa1111-0001', NOW - 1000, { week: 3, account: 'amy', weekEnd: WEEK_END + 3600000 }); tap('zzzz9999-0002', NOW - 1000, { week: 4, account: 'ben' });
  same(L.claudeLimits(dir, NOW).map((x) => x.account), ['amy', 'ben'], '两个标了账号的各一条');
  // 过期、坏文件
  clear(); tap('aaaa1111-0001', NOW - 1000, { week: 9 });
  same(L.claudeLimits(dir, WEEK_END + 60000), [], '窗口过了截止时间：这条不出现');
  clear(); tap('aaaa1111-0001', NOW - 1000, { week: 5, account: 'bad account!<x>' });
  ok(L.claudeLimits(dir, NOW)[0].account === null, '账号标记里有空格、尖括号就当没标');
  fs.writeFileSync(path.join(dir, 'claude-garbage-0001.json'), '{不是 json');
  fs.writeFileSync(path.join(dir, 'claude-noat-00001.json'), JSON.stringify({ rate_limits: { seven_day: { used_percentage: 99, resets_at: SEC(WEEK_END + 7200000) } } }));   // 截止时间和上面那条不同：认下它就会多出一条
  fs.writeFileSync(path.join(dir, 'other-file.json'), '{}');
  ok(L.claudeLimits(dir, NOW).length === 1, '坏 JSON、没有时间的、别的文件名都不算');
}

// ── 同一个号的几份读数（12/20）：每个窗口认截止时间最晚的那一期，取这一期里最高的读数 ──
// 闲会话重画状态栏，at 是新的、rate_limits 是它缓存的旧值，把周读数从高的写回低的。
const tapW = (session, at, { account = null, week, five } = {}) => {
  const rate_limits = {};
  if (five) rate_limits.five_hour = { used_percentage: five[0], resets_at: SEC(five[1]) };
  if (week) rate_limits.seven_day = { used_percentage: week[0], resets_at: SEC(week[1]) };
  fs.writeFileSync(path.join(dir, 'claude-' + session + '.json'), JSON.stringify({ v: 1, at, session, account, rate_limits }));
};
const winOf = (e, key) => (e && e.windows.find((w) => w.key === key)) || null;
const acct = (g, id) => g.find((e) => e.account === id);
console.log('Claude：同一个号的几份读数，每个窗口取当前那一期里最高的');
{
  // 甲：同一期，早写的 99、晚写的 66 → 99
  clear(); tapW('readmax-a-0001', NOW - 9 * 60000, { account: 'main', week: [99, WEEK_END] }); tapW('readmax-a-0002', NOW, { account: 'main', week: [66, WEEK_END] });
  let g = L.claudeLimits(dir, NOW), m = acct(g, 'main');
  ok(g.length === 1 && winOf(m, 'week') && winOf(m, 'week').used === 99, '甲：同一个周截止时间，早写的 99、晚写的 66 → 周读数 99，不被晚写的旧读数盖掉', JSON.stringify(g));
  ok(m && m.at === NOW, '甲：号的 at 取参与计算的读数里最新写的那份', JSON.stringify(m && m.at));
  // 乙：两个窗口各取各的最高
  clear(); tapW('readmax-b-0001', NOW - 60000, { account: 'main', week: [99, WEEK_END], five: [10, FIVE_END] }); tapW('readmax-b-0002', NOW, { account: 'main', week: [66, WEEK_END], five: [40, FIVE_END] });
  m = acct(L.claudeLimits(dir, NOW), 'main');
  same(m && m.windows, [{ key: 'five_hour', used: 40, resetsAt: FIVE_END }, { key: 'week', used: 99, resetsAt: WEEK_END }], '乙：周取 A 的 99、5 小时取 B 的 40（各算各的，顺序照旧 five_hour 在前）');
  // 丙：周真的重置了：上一期过了截止时间（99），新一期 3
  clear(); tapW('readmax-c-0001', NOW - 2 * 3600000, { account: 'main', week: [99, NOW - 60000] }); tapW('readmax-c-0002', NOW - 60000, { account: 'main', week: [3, NOW + 7 * 86400000] });
  m = acct(L.claudeLimits(dir, NOW), 'main');
  ok(winOf(m, 'week') && winOf(m, 'week').used === 3 && winOf(m, 'week').resetsAt === NOW + 7 * 86400000, '丙：周真的重置了（上一期 99 已过截止时间）→ 周读数 3，主号可用', JSON.stringify(m));
  // 丁：重置前后两期都还没过期，上一期的读数还是最晚写的
  const T1 = NOW + 3600000, T2 = NOW + 7 * 86400000;
  clear(); tapW('readmax-d-0001', NOW - 1000, { account: 'main', week: [99, T1] }); tapW('readmax-d-0002', NOW - 60000, { account: 'main', week: [5, T2] });
  m = acct(L.claudeLimits(dir, NOW), 'main');
  ok(winOf(m, 'week') && winOf(m, 'week').used === 5 && winOf(m, 'week').resetsAt === T2, '丁：两期都没过期（T1 < T2）→ 认 T2 那一期，周读数 5，不把上一期的 99 带过来', JSON.stringify(m));
  ok(m && m.at === NOW - 60000, '丁：号的 at 只算这一期的读数（上一期那份晚写也不算）', JSON.stringify(m && m.at));
  // 戊：只有一条记录，和旧代码一样
  clear(); tapW('readmax-e-0001', NOW - 5000, { account: 'main', week: [42, WEEK_END], five: [7, FIVE_END] });
  same(L.claudeLimits(dir, NOW), [{ id: 'claude:main', provider: 'claude', account: 'main', plan: null, at: NOW - 5000, windows: [{ key: 'five_hour', used: 7, resetsAt: FIVE_END }, { key: 'week', used: 42, resetsAt: WEEK_END }] }], '戊：只有一条记录：结构、字段、值和旧代码一样');
  // 己：now = 0 什么都不过期（server.mjs 的 LIMITS_SEEN 靠它说「这个号有过周窗口」，acct-auto [G] 第二步）
  clear(); tapW('readmax-f-0001', NOW - 2 * 3600000, { account: 'extra2', week: [85, NOW - 60000], five: [5, NOW - 60000] }); tapW('readmax-f-0002', NOW - 1000, { account: 'main', week: [100, WEEK_END] });
  same(L.claudeLimits(dir, NOW).map((e) => e.account), ['main'], '己：按现在算，extra2 的周窗口过了截止时间，整条不出现');
  g = L.claudeLimits(dir, 0);
  const f2 = acct(g, 'extra2');
  ok(f2 && winOf(f2, 'week') && winOf(f2, 'week').used === 85, '己：now = 0 时过期的周窗口也留着，extra2 有过周窗口', JSON.stringify(g));
  same(g.filter((e) => e.account && e.windows.some((w) => w.key === 'week')).map((e) => e.account), ['extra2', 'main'], '己：照 server.mjs 的 LIMITS_SEEN 那样筛，两个号都算读到过周额度');
  tapW('readmax-f-0003', NOW - 3 * 3600000, { account: 'extra2', week: [97, NOW - 8 * 86400000] });
  ok(winOf(acct(L.claudeLimits(dir, 0), 'extra2'), 'week').used === 85, '己：now = 0 时有两期，照样认截止时间晚的那期（85，不是更早一期的 97）');
  // 庚：没标账号的照旧按周截止时间（到分钟）分组，标了账号的认领同截止时间的
  clear();
  tapW('readmax-g-0001', NOW - 60000, { week: [99, WEEK_END] }); tapW('readmax-g-0002', NOW, { week: [66, WEEK_END] });
  tapW('readmax-g-0003', NOW - 1000, { week: [20, WEEK_END + 86400000] });
  g = L.claudeLimits(dir, NOW);
  same(g.map((e) => [e.id, e.account, winOf(e, 'week').used]), [['claude:w' + Math.round(WEEK_END / 60000), null, 99], ['claude:w' + Math.round((WEEK_END + 86400000) / 60000), null, 20]], '庚：没标账号的两份同截止时间的合成一条（id 照旧 claude:w<分钟>，取 99），截止时间不同的另成一条');
  tapW('readmax-g-0004', NOW - 30000, { account: 'ben', week: [50, WEEK_END] });
  g = L.claudeLimits(dir, NOW);
  same(g.map((e) => [e.id, e.account, winOf(e, 'week').used]), [['claude:ben', 'ben', 99], ['claude:w' + Math.round((WEEK_END + 86400000) / 60000), null, 20]], '庚：标了 ben 的会话认领同截止时间的无标读数，合起来取最高 99');
  // 同一期的截止时间差几十秒（resets_at 原样照抄、没取整）：60 秒以内算同一期；差得多的是两期
  clear(); tapW('readmax-h-0001', NOW - 60000, { account: 'main', week: [80, WEEK_END] }); tapW('readmax-h-0002', NOW, { account: 'main', week: [70, WEEK_END + 20000] });
  ok(winOf(acct(L.claudeLimits(dir, NOW), 'main'), 'week').used === 80, '截止时间差 20 秒：算同一期，取最高 80');
  clear(); tapW('readmax-h-0001', NOW - 60000, { account: 'main', week: [80, WEEK_END] }); tapW('readmax-h-0002', NOW, { account: 'main', week: [70, WEEK_END + 5 * 60000] });
  ok(winOf(acct(L.claudeLimits(dir, NOW), 'main'), 'week').used === 70, '截止时间差 5 分钟：算两期，认晚的那期 70');
  clear();
}

console.log('文件名和清理');
{
  ok(L.tapFile(dir, '0a1b2c3d-1111-2222-3333-444455556666') === path.join(dir, 'claude-0a1b2c3d-1111-2222-3333-444455556666.json'), '正常的会话号 → 数据目录里的固定文件名');
  ok(L.tapFile(dir, '../../etc/passwd') === null && L.tapFile(dir, 'a/b/c/d/e/f/g/h') === null && L.tapFile(dir, 'short') === null, '路径穿越、带斜杠、太短的会话号都不给文件名');
  ok(L.tapFile(dir, undefined) === null && L.tapFile(dir, null) === null && L.tapFile(dir, 12345678) === null, '没有会话号、不是字符串的不给文件名（不能被转成 "undefined" 凑出一个）');
  clear(); tap('aaaa1111-0001', NOW, { week: 1 }); tap('zzzz9999-0002', NOW, { week: 1 });
  const old = path.join(dir, 'claude-aaaa1111-0001.json'); const t = (Date.now() - 20 * 86400000) / 1000; fs.utimesSync(old, t, t);
  ok(L.purgeTaps(dir, Date.now()) === 1 && !fs.existsSync(old) && fs.existsSync(path.join(dir, 'claude-zzzz9999-0002.json')), '20 天没动的取数文件清掉，新的留着');
}

console.log('Gemini：账本估算预付余额（Google 没有查余额的接口：锚点 − 锚点之后账本里记的花费）');
{
  const gdir = path.join(TMP, 'glimits'); fs.mkdirSync(gdir, { recursive: true });
  const G = (...a) => { try { return L.geminiLimits(...a); } catch (e) { return { __error: String(e) }; } };   // 没有这个函数也要按「FAIL」报，不是一崩了之
  const lt = (y, mo, d, h, mi, s = 0) => new Date(y, mo - 1, d, h, mi, s).getTime();                            // 本地时间：second-opinion 写 spend.tsv 就是这样，没有时区
  const anchor = (o) => fs.writeFileSync(path.join(gdir, 'gemini-balance.json'), typeof o === 'string' ? o : JSON.stringify(o));
  const lg = (name, text) => { const f = path.join(gdir, name); fs.writeFileSync(f, text); return f; };
  const HEAD = 'time\tsession\tfile\tinput\toutput\tusd\n';
  const row = (t, usd) => t + '\tsess01\t/tmp/x.md\t1000\t2000\t' + usd + '\n';
  const J = (at, usd, extra = {}) => JSON.stringify({ at, usd, ...extra });
  const A0 = lt(2026, 11, 22, 12, 0), CAD = { amount: 8, currency: 'CAD', usdPerUnit: 0.5, at: A0 };   // 汇率 0.5 是夹具，只为算起来好对
  const rows = (g) => g && g.balance && g.balance.rows;

  same(G(path.join(TMP, 'nope'), NOW), null, '数据目录不存在 = 没有这一项');
  same(G(gdir, NOW), null, '目录在、没有 gemini-balance.json = 没有这一项（不猜余额）');
  anchor(CAD);
  let g = G(gdir, NOW);
  ok(g && g.id === 'gemini' && g.provider === 'gemini' && g.account === null && g.plan === null && g.at === A0 && Array.isArray(g.windows) && g.windows.length === 0, '条目：id、来源、没有窗口、at 是锚点的时间', JSON.stringify(g));
  same(g && g.balance, { currency: 'CAD', remaining: 8, start: 8, spent: 0, spentUsd: 0, usdPerUnit: 0.5, anchorAt: A0, estimate: true, rows: 0, bad: 0, ledgers: 0 }, '没给账本：余额就是锚点，并标明是估算；ledgers 0 = 一本账都没接（11/28 加，界面照实说）');

  // spend.tsv 的格式：表头 + 2 行（second-opinion 写的，一行一次调用，分钟精度的本地时间）
  const tsv = lg('spend.tsv', HEAD + '2026-11-22 12:10\tsess01\t/tmp/a.md\t1200\t3400\t0.7\n2026-11-22 12:11\tsess01\t/tmp/b.md\t5600\t7800\t0.1\n');
  g = G(gdir, NOW, { ledgers: [tsv] });
  same(g && g.balance && [g.balance.spentUsd, g.balance.spent, g.balance.remaining, g.balance.rows], [0.8, 1.6, 6.4, 2], '美元合计 0.8（0.7 + 0.1 不出浮点尾巴）、按 1 加元 = 0.5 美元折成 1.6 加元、余额 6.4');
  anchor({ ...CAD, at: lt(2026, 11, 22, 12, 10, 30) });
  same(rows(G(gdir, NOW, { ledgers: [tsv] })), 2, '锚点在 12:10:30：12:10 那行只有分钟、多半在锚点之后，算上（宁可多算一行：估算本来就偏高）');
  anchor({ ...CAD, at: lt(2026, 11, 22, 12, 11, 30) });
  same(rows(G(gdir, NOW, { ledgers: [tsv] })), 1, '锚点在 12:11:30：12:10 那行在锚点之前不算，12:11 那行算');
  anchor({ ...CAD, at: lt(2026, 11, 22, 12, 12) });
  same(rows(G(gdir, NOW, { ledgers: [tsv] })), 0, '锚点在 12:12：两行都在锚点之前，一行都不算');

  // .jsonl（网关回调写的）：at 是毫秒或 ISO 串，锚点之前的不算
  anchor(CAD);
  const jl = lg('calls.jsonl', [J(A0 - 1000, 5), J(A0, 0.1), J(new Date(A0 + 60000).toISOString(), 0.2, { model: 'gemini-4-carbon' }), ''].join('\n'));
  g = G(gdir, NOW, { ledgers: [jl] });
  same(g && g.balance && [g.balance.rows, g.balance.spentUsd], [2, 0.3], '.jsonl：锚点之前 1 秒的不算，正好在锚点那一刻的算；at 毫秒和 ISO 串都认');

  // 两份账本同时给：.jsonl 有了以后，不早于它最早一行的 .tsv 行不再数（网关里每次调用都有，包括 second-opinion 的）
  const tsv2 = lg('spend2.tsv', HEAD + row('2026-11-22 12:10', 0.7) + row('2026-11-22 14:10', 0.1));
  const jl2 = lg('calls2.jsonl', [J(lt(2026, 11, 22, 14, 5), 1), J(lt(2026, 11, 22, 14, 6), 2)].join('\n'));
  for (const order of [[tsv2, jl2], [jl2, tsv2]]) {
    g = G(gdir, NOW, { ledgers: order });
    same(g && g.balance && [g.balance.rows, g.balance.spentUsd], [3, 3.7], '14:05 起有 .jsonl：12:10 的 .tsv 行算（0.7），14:10 的不算（和 .jsonl 重复）；' + (order[0] === tsv2 ? '.tsv 在前' : '.jsonl 在前') + '结果一样');
  }

  // 坏行：数进 bad，不算进花费，也不崩
  const badTsv = lg('bad.tsv', HEAD + 'garbage\n2026-11-22 25:61\ts\tf\t1\t1\t0.1\n2026-11-22 13:50\ts\tf\t1\t1\t-0.5\n2026-11-22 13:51\ts\tf\t1\t1\n2026-11-22 13:52\ts\tf\t1\t1\tabc\n\n2026-11-22 13:53\ts\tf\t1\t1\t0.5\n');
  g = G(gdir, NOW, { ledgers: [badTsv] });
  same(g && g.balance && [g.balance.rows, g.balance.spentUsd, g.balance.bad], [1, 0.5, 5], '.tsv：不是时间、25 点 61 分、负的金额、少一列、金额不是数 各算 1 个坏行；表头和空行不算；好的那行照算');
  const badJl = lg('bad.jsonl', ['not json', J(1795000000, 1), J(A0 + 1000, '0.5'), J(A0 + 1000, -1), '[1,2]', 'null', '{"usd":1}', J(A0 + 1000, 0.25)].join('\n'));
  g = G(gdir, NOW, { ledgers: [badJl] });
  same(g && g.balance && [g.balance.rows, g.balance.spentUsd, g.balance.bad], [1, 0.25, 7], '.jsonl：不是 json、时间写成秒、金额是字符串、负的、数组、null、没有时间 各算 1 个坏行；好的那行照算');

  // 账本文件本身的情形
  g = G(gdir, NOW, { ledgers: [path.join(gdir, 'never.tsv'), path.join(gdir, 'never.jsonl')] });
  same(g && g.balance && [g.balance.rows, g.balance.bad], [0, 0], '账本文件还不在：没有行，不算坏（还没人记过账）');
  const dirp = path.join(gdir, 'dir.tsv'); fs.mkdirSync(dirp, { recursive: true });
  g = G(gdir, NOW, { ledgers: [lg('spend.log', HEAD), dirp] });
  same(g && g.balance && [g.balance.rows, g.balance.bad], [0, 2], '认不出格式（.log）、是文件夹：各算 1 个坏的，不读');
  const big = path.join(gdir, 'big.jsonl'); fs.writeFileSync(big, J(A0 + 1000, 3) + '\n'); fs.truncateSync(big, 16 * 1024 * 1024 + 1);
  g = G(gdir, NOW, { ledgers: [big] });
  same(g && g.balance && [g.balance.rows, g.balance.spentUsd, g.balance.bad], [0, 0, 1], '超过 16 MB 的账本不读（每 30 秒整份读一遍，不能无限长），算 1 个坏的');
  g = G(gdir, NOW, { ledgers: 'not-an-array' }); ok(g && g.balance && g.balance.rows === 0, 'ledgers 不是数组：当没给');
  g = G(gdir, NOW, { ledgers: [null, 42, {}, tsv] }); ok(g && g.balance && g.balance.rows === 2 && g.balance.bad === 0, 'ledgers 里混了不是字符串的：跳过，不崩，后面那份真账本照读（2 行）');

  // 余额的算法
  anchor({ amount: 1, currency: 'USD', at: A0 });
  g = G(gdir, NOW, { ledgers: [lg('three.jsonl', J(A0 + 1000, 3))] });
  same(g && g.balance && [g.balance.remaining, g.balance.spent], [0, 3], '花得比锚点还多：余额封在 0（不出负数），花费照实记 3');
  anchor({ amount: 10, currency: 'USD', usdPerUnit: 99, at: A0 });
  g = G(gdir, NOW, { ledgers: [lg('two.jsonl', J(A0 + 1000, 2))] });
  same(g && g.balance && [g.balance.remaining, g.balance.usdPerUnit], [8, 1], '币种是 USD：汇率恒为 1，写了别的（99）也不理');
  anchor({ amount: 0, currency: 'USD', at: new Date(A0).toISOString() });
  g = G(gdir, NOW); ok(g && g.balance && g.balance.remaining === 0 && g.at === A0, '余额 0 是合法的锚点；时间写成 ISO 串也认');

  // 锚点写坏了：一律没有这一项，不猜
  for (const [name, a] of [['金额是负数', { amount: -1, currency: 'USD', at: A0 }], ['金额是字符串', { amount: '8', currency: 'USD', at: A0 }],
    ['币种小写', { ...CAD, currency: 'cad' }], ['币种不是三个字母', { ...CAD, currency: 'CA$' }],
    ['非美元没写汇率', { amount: 8, currency: 'CAD', at: A0 }], ['汇率是 0', { ...CAD, usdPerUnit: 0 }], ['汇率是字符串', { ...CAD, usdPerUnit: '0.5' }],
    ['时间写成秒', { ...CAD, at: 1795000000 }], ['没有时间', { amount: 8, currency: 'USD' }], ['时间不是时间', { ...CAD, at: 'yesterday' }],
    ['是个数组', '[]'], ['是 null', 'null'], ['不是 json', '{坏']]) { anchor(a); same(G(gdir, NOW), null, '锚点写坏了（' + name + '）= 没有这一项'); }

  // 锚点文件和 Claude 的取数文件在同一个目录里：互不相扰
  clear(); tap('aaaa1111-0001', NOW - 1000, { week: 7 });
  const anc = path.join(dir, 'gemini-balance.json'); fs.writeFileSync(anc, JSON.stringify({ amount: 8, currency: 'USD', at: A0 }));
  const aged = (Date.now() - 30 * 86400000) / 1000; fs.utimesSync(anc, aged, aged);
  ok(L.claudeLimits(dir, NOW).length === 1, '锚点文件放在取数目录里，不会被当成 Claude 的条目');
  ok(G(dir, NOW) && G(dir, NOW).balance && G(dir, NOW).balance.remaining === 8, '同一个目录里读得到锚点');
  ok(L.purgeTaps(dir, Date.now()) === 0 && fs.existsSync(anc), '30 天没动的锚点文件不会被清取数文件的那一步清掉（人写的，不是取数文件）');
  clear();
}

console.log('收起时钉住哪几条（limitPins / parseLimitsPin，11/24 ng 车）');
{
  // 拿旧的 limits.mjs（没有这两个导出）跑红阶段时逐项红，不在第一项就抛出去
  const call = (f, ...a) => { try { return typeof L[f] === 'function' ? L[f](...a) : '<没有 ' + f + '>'; } catch (e) { return '<抛错 ' + e.message + '>'; } };
  const anon = { id: 'claude:w123', provider: 'claude', account: null }, amy = { id: 'claude:amy', provider: 'claude', account: 'amy' }, ben = { id: 'claude:ben', provider: 'claude', account: 'ben' };
  same(call('limitPins', [anon]), ['claude:w123'], '没配 accounts（只有没标账号的那条）：钉住它，收起也看得到自己的额度');
  same(call('limitPins', [amy, ben, anon], { defaultAccount: 'ben' }), ['claude:ben', 'claude:w123'], '默认 = defaultAccount 那条 + 没标账号的那条，先后照条目');
  same(call('limitPins', [amy, ben]), [], '两个号都标了账号、没有 defaultAccount：一条都不钉（不猜哪个是主号）');
  same(call('limitPins', [amy, ben], { defaultAccount: 'nobody' }), [], 'defaultAccount 在额度里没有条目：不拿别的号顶上');
  same(call('limitPins', [amy, ben, anon], { pin: ['claude:main', 'claude:alt'], defaultAccount: 'ben' }), ['claude:main', 'claude:alt'], 'config 写了 limitsPin：照它（作者本机 main + alt），压过默认');
  same(call('limitPins', [anon], { pin: [] }), [], 'limitsPin 写成 []：一条都不钉（明说的，不退回默认）');
  const cfgPin = ['codex'], got = call('limitPins', [], { pin: cfgPin });
  ok(Array.isArray(got) && got !== cfgPin && JSON.stringify(got) === '["codex"]', '回的是拷贝：界面那边改它不会改到 config', JSON.stringify(got));
  same(call('limitPins', undefined), [], '还没有 Claude 条目（undefined）：空数组，不抛');
  clear(); tap('pin00000-0001', NOW - 1000, { week: 7 });
  let real = L.claudeLimits(dir, NOW);
  ok(real.length === 1 && /^claude:w\d+$/.test(real[0].id) && JSON.stringify(call('limitPins', real)) === JSON.stringify([real[0].id]), '真读出来的没标账号那条（id 是 claude:w<周截止分钟>）：默认钉住', JSON.stringify([real, call('limitPins', real)]));
  tap('pin00000-0002', NOW - 1000, { week: 9, account: 'main', weekEnd: WEEK_END + 86400000 });
  real = L.claudeLimits(dir, NOW);
  ok(real.length === 2 && JSON.stringify(call('limitPins', real, { defaultAccount: 'main' })) === JSON.stringify(['claude:main', real[1].id]) && /^claude:w\d+$/.test(real[1].id), '真读出来的 main（标了账号）+ 没标账号那条，defaultAccount 是 main：两条都钉', JSON.stringify([real.map((e) => e.id), call('limitPins', real, { defaultAccount: 'main' })]));
  clear();
  same(call('parseLimitsPin', undefined), { pin: null }, 'config 没写 limitsPin：pin 是 null（服务照默认算）');
  same(call('parseLimitsPin', null), { pin: null }, 'limitsPin 写成 null：同没写');
  same(call('parseLimitsPin', ['claude:main', 'claude:alt', 'codex', 'gemini', 'claude:a.b@c-d_e']), { pin: ['claude:main', 'claude:alt', 'codex', 'gemini', 'claude:a.b@c-d_e'] }, '认得的写法：claude:<账号 id>（账号 id 同 CCBOARD_ACCOUNT 的 [\\w.@-]）、codex、gemini');
  same(call('parseLimitsPin', ['codex', 'codex', 'claude:main']), { pin: ['codex', 'claude:main'] }, '重复的只留一个，先后不变');
  const sixteen = Array.from({ length: 16 }, (_, i) => 'claude:a' + i);
  ok(((call('parseLimitsPin', sixteen) || {}).pin || []).length === 16, '16 个照收（上限是 16）');
  for (const v of ['claude:main', {}, ['main'], ['claude:a b'], [1], [''], ['claude:'], ['claude:' + 'x'.repeat(41)], ['Codex'], [...sixteen, 'claude:b']]) {
    const r = call('parseLimitsPin', v);
    ok(r && typeof r === 'object' && r.pin === null && typeof r.error === 'string' && r.error.length > 0, '写错整项不用、带原因：' + JSON.stringify(v).slice(0, 48), JSON.stringify(r));
  }
  const mixed = call('parseLimitsPin', ['claude:main', 'claude:a b']);
  ok(mixed && mixed.pin === null && /claude:a b/.test(mixed.error || ''), '错的是哪一个写进原因里（日志里看得出改哪）', JSON.stringify(mixed));
}

console.log('Antigravity 订阅额度（11/28）');
{
  const dir = path.join(TMP, 'agy'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  same(L.agyLimits(path.join(TMP, 'agy-nope'), NOW), null, '没有 agy 目录：null（顶栏不画）');
  same(L.agyLimits(dir, NOW), null, '目录是空的：null');
  const iso = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
  // 照 11/28 线上 tap 文件的结构（agy.mjs slimTap 写的）：gemini 两个窗口在用，3p 两个没开始（left 1、resetAt 1970）
  const tapA = (at, q, extra = {}) => ({ at, state: 'idle', model: 'Gemini 4 Neon (High)', plan: 'Google AI Pro', version: '1.5.19', quota: q, ...extra });
  const Q = { '3p-5h': { left: 1, resetAt: '1970-01-01T00:00:00Z', resetIn: 0 }, '3p-weekly': { left: 1, resetAt: '1970-01-01T00:00:00Z', resetIn: 0 },
    'gemini-5h': { left: 0.89739066, resetAt: iso(FIVE_END), resetIn: 3600 }, 'gemini-weekly': { left: 0.9703443, resetAt: iso(WEEK_END), resetIn: 259200 } };
  fs.writeFileSync(path.join(dir, 'ccb-aaaaaa.tap.json'), JSON.stringify(tapA(NOW - 60000, Q)));
  const a = L.agyLimits(dir, NOW);
  same(a && [a.id, a.provider, a.plan, a.account], ['agy', 'antigravity', 'Google AI Pro', null], 'id agy、provider antigravity、带套餐名');
  same(a && a.windows, [{ key: 'five_hour', used: 10.3, resetsAt: FIVE_END }, { key: 'week', used: 3, resetsAt: WEEK_END }], 'left 是剩下的比例：已用 = (1 − left) × 100，取一位小数；重置时间换成毫秒');
  same(a && a.thirdParty, [{ key: 'five_hour', used: 0, resetsAt: null }, { key: 'week', used: 0, resetsAt: null }], '第三方模型那两个另放 thirdParty；1970 的重置时间 = 还没开始计时，记 null、不编一个');
  // 更新的那份赢；.tmp（agy.mjs 写到一半的临时文件）不算
  fs.writeFileSync(path.join(dir, 'ccb-bbbbbb.tap.json'), JSON.stringify(tapA(NOW - 1000, { ...Q, 'gemini-weekly': { left: 0.5, resetAt: iso(WEEK_END) } })));
  fs.writeFileSync(path.join(dir, 'ccb-cccccc.tap.json.292.tmp'), JSON.stringify(tapA(NOW, { ...Q, 'gemini-weekly': { left: 0.01, resetAt: iso(WEEK_END) } })));
  same(L.agyLimits(dir, NOW)?.windows?.[1]?.used, 50, '两个 agy 窗口：取更新的那份（at 大的）；写到一半的 .tmp 不读');
  // 坏的、没有 quota 的跳过
  fs.writeFileSync(path.join(dir, 'ccb-dddddd.tap.json'), '{ 写坏了');
  fs.writeFileSync(path.join(dir, 'ccb-eeeeee.tap.json'), JSON.stringify({ at: NOW, state: 'busy' }));
  same(L.agyLimits(dir, NOW)?.windows?.[1]?.used, 50, '写坏的、还没有 quota 的 tap 文件跳过（不当成最新的）');
  // 过了重置时间的窗口丢掉；比例越界、不是数的丢掉
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'x.tap.json'), JSON.stringify(tapA(NOW - 1000, { 'gemini-5h': { left: 0.2, resetAt: iso(NOW - 60000) }, 'gemini-weekly': { left: 0.7, resetAt: iso(WEEK_END) }, '3p-5h': { left: 1.5, resetAt: iso(FIVE_END) }, '3p-weekly': { left: '0.3', resetAt: iso(WEEK_END) } })));
  const b = L.agyLimits(dir, NOW);
  same(b && b.windows, [{ key: 'week', used: 30, resetsAt: WEEK_END }], '过了重置时间的 5 小时窗口丢掉（和 Claude 那几格一样），周窗口照留');
  same(b && b.thirdParty, [], 'left 大于 1、left 是字符串：都丢掉');
  fs.writeFileSync(path.join(dir, 'x.tap.json'), JSON.stringify(tapA(NOW - 1000, { 'gemini-5h': { left: 0.2, resetAt: iso(NOW - 60000) }, '3p-weekly': { left: 0.3, resetAt: iso(WEEK_END) } })));
  same(L.agyLimits(dir, NOW), null, 'Gemini 窗口一个都不剩（只剩第三方的）：null，不画一格只有提示的空格子');
}

console.log('Claude API 余额：锚点 + 赠金（11/28）');
{
  const dir = path.join(TMP, 'anth'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const anchor = (o) => fs.writeFileSync(L.anthropicAnchorFile(dir), JSON.stringify(o));
  const led = path.join(TMP, 'anth-spend.jsonl'), spend = (...rows) => fs.writeFileSync(led, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const AT = NOW - 86400000, EXP = NOW + 2 * 86400000;
  same(L.anthropicLimits(dir, NOW), null, '没有锚点文件：null');
  ok(path.basename(L.anthropicAnchorFile(dir)) === 'anthropic-balance.json' && L.anthropicAnchorFile(dir) !== L.geminiAnchorFile(dir), '锚点文件叫 anthropic-balance.json，和 Gemini 的分开');
  anchor({ amount: 405, currency: 'USD', at: new Date(AT).toISOString(), grants: [{ name: 'API credit (Ultra)', amount: 200, expiresAt: new Date(EXP).toISOString() }] });
  let r = L.anthropicLimits(dir, NOW);
  same(r && [r.id, r.provider, r.balance.remaining, r.balance.ledgers, r.balance.lost], ['anthropic', 'anthropic', 405, 0, 0], '只有锚点、没接账本：剩 405、ledgers 0（界面照实说「一笔都没减」）');
  same(r && r.balance.grants, [{ name: 'API credit (Ultra)', amount: 200, expiresAt: EXP, left: 200, expired: false }], '赠金原样带出：名字、金额、过期时间（毫秒）、还剩多少、过没过期');
  spend({ at: AT - 1000, usd: 9 }, { at: AT + 1000, usd: 5 });
  r = L.anthropicLimits(dir, NOW, { ledgers: [led] });
  same(r && [r.balance.remaining, r.balance.spent, r.balance.ledgers, r.balance.grants[0].left], [400, 5, 1, 195], '锚点之后花了 5：剩 400；先花赠金，赠金还剩 195；锚点之前那笔 9 不算');
  r = L.anthropicLimits(dir, EXP + 1000, { ledgers: [led] });
  same(r && [r.balance.remaining, r.balance.lost, r.balance.grants[0].expired], [205, 195, true], '赠金过期：没花完的 195 作废，405 − 5 − 195 = 205');
  spend({ at: AT + 1000, usd: 250 });
  same(L.anthropicLimits(dir, EXP + 1000, { ledgers: [led] })?.balance?.remaining, 155, '花得比赠金多（250）：赠金花光、过期也不再扣，405 − 250 = 155');
  // 两笔赠金：先到期的先花
  anchor({ amount: 300, currency: 'USD', at: AT, grants: [{ name: 'late', amount: 100, expiresAt: EXP + 86400000 }, { name: 'soon', amount: 50, expiresAt: EXP }] });
  spend({ at: AT + 1000, usd: 60 });
  r = L.anthropicLimits(dir, NOW, { ledgers: [led] });
  same(r && r.balance.grants.map((g) => [g.name, g.left]), [['soon', 0], ['late', 90]], '两笔赠金：先到期的先花（soon 50 花光，late 再花 10），按到期先后排');
  // 写坏的 grants：整个锚点不认
  for (const g of [{}, 'x', [{ amount: 0, expiresAt: EXP }], [{ amount: 10 }], [{ amount: 10, expiresAt: 'tomorrow' }], [{ amount: 500, expiresAt: EXP }], Array.from({ length: 9 }, () => ({ amount: 1, expiresAt: EXP }))]) {
    anchor({ amount: 405, currency: 'USD', at: AT, grants: g });
    same(L.anthropicLimits(dir, NOW), null, 'grants 写坏了整个锚点不认：' + JSON.stringify(g).slice(0, 44));
  }
  anchor({ amount: 405, currency: 'USD', at: AT });
  same(L.anthropicLimits(dir, NOW)?.balance?.grants, undefined, '没写 grants = 没有赠金（balance 里不带 grants 这个键）');
  // Gemini 那一格不受影响，锚点文件不被取数清理清掉
  ok(L.geminiLimits(dir, NOW) === null, 'Claude API 的锚点不会被当成 Gemini 的');
  fs.writeFileSync(path.join(dir, 'droid-credits.json'), '{}'); const old = (NOW - 30 * 86400000) / 1000;
  for (const f of ['anthropic-balance.json', 'droid-credits.json']) fs.utimesSync(path.join(dir, f), old, old);
  L.purgeTaps(dir, NOW);
  ok(fs.existsSync(path.join(dir, 'anthropic-balance.json')) && fs.existsSync(path.join(dir, 'droid-credits.json')), '30 天没动的 anthropic-balance.json、droid-credits.json 不被 purgeTaps 清掉（只清 claude-*.json）');
}

console.log('Factory Droid 每月的券（11/28）');
{
  const dir = path.join(TMP, 'drl'), ses = path.join(TMP, 'factory-sessions'); for (const d of [dir, ses]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
  const SINCE = NOW - 2 * 86400000, RESET = NOW + 28 * 86400000;
  const anchor = (o) => fs.writeFileSync(L.droidAnchorFile(dir), JSON.stringify(o));
  const put = (sub, name, body, mtime) => { const d = path.join(ses, sub); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, name); fs.writeFileSync(f, typeof body === 'string' ? body : JSON.stringify(body)); fs.utimesSync(f, mtime / 1000, mtime / 1000); };
  same(L.droidLimits(dir, ses, NOW), null, '没有锚点文件：null');
  anchor({ usd: 200, since: new Date(SINCE).toISOString(), resetsAt: new Date(RESET).toISOString() });
  same(L.droidLimits(dir, ses, NOW)?.credits?.used, 0, '有锚点、一个会话都没有：用了 0（不是 null）');
  put('-Users-x', 'a.settings.json', { tokenUsage: { factoryCredits: 100 }, inclusiveTokenUsage: { factoryCredits: 999 } }, NOW - 3600000);
  put('-Users-x', 'b.settings.json', { tokenUsage: { factoryCredits: 50 } }, SINCE - 3600000);
  put('-Users-x', 'a.settings.json.bak', { tokenUsage: { factoryCredits: 70 } }, NOW - 3600000);
  put('-Users-y', 'c.settings.json', { tokenUsage: { factoryCredits: 25.5 } }, NOW - 60000);
  put('-Users-y', 'd.settings.json', { model: 'x' }, NOW - 60000);
  put('-Users-y', 'e.jsonl', '{"factoryCredits":1000}', NOW - 60000);
  let r = L.droidLimits(dir, ses, NOW);
  same(r && [r.id, r.provider, r.credits.used, r.credits.sessions, r.credits.bad], ['droid', 'droid', 125.5, 2, 0], '只加 tokenUsage（不加含子会话的 inclusiveTokenUsage）；券的起点之前就停了的会话、.bak、.jsonl 都不算；没有 tokenUsage 的不算坏');
  same(r && [r.credits.since, r.credits.resetsAt, r.credits.usd, r.credits.total, r.credits.left], [SINCE, RESET, 200, null, null], '没写 total：没有百分比，left 是 null');
  put('-Users-y', 'f.settings.json', '{ 坏', NOW - 60000);
  put('-Users-y', 'g.settings.json', { tokenUsage: { factoryCredits: -5 } }, NOW - 60000);
  same(L.droidLimits(dir, ses, NOW)?.credits && [L.droidLimits(dir, ses, NOW).credits.used, L.droidLimits(dir, ses, NOW).credits.bad], [125.5, 2], '读不懂的文件、负数：不算钱、记进 bad');
  anchor({ usd: 200, since: SINCE, resetsAt: RESET, total: 1000 });
  same(L.droidLimits(dir, ses, NOW)?.credits?.left, 874.5, '写了 total：left = total − used');
  for (const a of [{ since: SINCE }, { usd: 0, since: SINCE }, { usd: 200 }, { usd: 200, since: 'soon' }, { usd: 200, since: SINCE, resetsAt: 'x' }, { usd: 200, since: SINCE, total: -1 }, { usd: 200, since: SINCE, total: '1000' }, []]) {
    anchor(a); same(L.droidLimits(dir, ses, NOW), null, '锚点写坏了不认：' + JSON.stringify(a).slice(0, 44));
  }
  anchor({ usd: 200, since: SINCE });
  same(L.droidLimits(dir, path.join(TMP, 'no-such'), NOW)?.credits?.used, 0, '~/.factory/sessions 不在：用了 0，照样有这一格');
}

console.log('Antigravity 关窗以后留着最后一份（11/28 晚）');
{
  const dir = path.join(TMP, 'agyk'), lim = path.join(TMP, 'agyk-lim'); for (const d of [dir, lim]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }); }
  const keep = L.agyKeepFile(lim), iso = (t) => new Date(t).toISOString();
  ok(path.basename(keep) === 'agy-quota.json' && path.dirname(keep) === lim, '另存的文件叫 <limits>/agy-quota.json');
  const Q = { 'gemini-5h': { left: 0.8, resetAt: iso(FIVE_END) }, 'gemini-weekly': { left: 0.6, resetAt: iso(WEEK_END) }, '3p-weekly': { left: 0.9, resetAt: iso(WEEK_END) } };
  fs.writeFileSync(path.join(dir, 'ccb-k1.tap.json'), JSON.stringify({ at: NOW - 5000, plan: 'Google AI Pro', email: 'x@y.z', cwd: '/secret', quota: Q }));
  const a = L.agyLimits(dir, NOW, { keep });
  same(a && [a.windows.map((w) => w.used), a.saved], [[20, 40], undefined], '有开着的窗口：照读 tap，不带 saved');
  const raw = fs.existsSync(keep) ? fs.readFileSync(keep, 'utf8') : '';
  ok(raw && !/email|x@y|secret|cwd/.test(raw) && JSON.parse(raw).at === NOW - 5000, '另存了一份：只有 at、plan、quota，邮箱和路径不带', raw.slice(0, 120));
  ok((fs.statSync(keep).mode & 0o777) === 0o600, '另存的文件 0600');
  fs.rmSync(path.join(dir, 'ccb-k1.tap.json'));                     // 窗口关了：总控台删 tap 文件
  const b = L.agyLimits(dir, NOW + 1000, { keep });
  same(b && [b.windows.map((w) => w.used), b.thirdParty.map((w) => w.used), b.saved, b.at, b.plan], [[20, 40], [10], true, NOW - 5000, 'Google AI Pro'], '窗口关了：读另存的那份，saved: true，at 是最后一次读到的时间');
  same(L.agyLimits(dir, NOW + 1000), null, '不给 keep（老调用）：窗口关了照旧是 null');
  same(L.agyLimits(path.join(TMP, 'agyk-nope'), NOW + 1000, { keep })?.saved, true, 'agy 目录都不在：照样读另存的');
  const c = L.agyLimits(dir, WEEK_END + 1000, { keep });
  same(c && [c.windows, c.saved], [[], true], '另存的窗口都过了重置时间：格子留着、windows 空（界面写「—」），不是 null');
  // 旧的 tap 不盖新的另存；write: false 不写
  fs.writeFileSync(path.join(dir, 'ccb-k2.tap.json'), JSON.stringify({ at: NOW - 99000, quota: { 'gemini-weekly': { left: 0.1, resetAt: iso(WEEK_END) } } }));
  same(L.agyLimits(dir, NOW, { keep })?.windows?.map((w) => w.used), [20, 40], '比另存的还旧的 tap（at 小）：用另存的，也不拿旧的盖它');
  ok(JSON.parse(fs.readFileSync(keep, 'utf8')).at === NOW - 5000, '另存的没被旧 tap 盖掉');
  fs.writeFileSync(path.join(dir, 'ccb-k3.tap.json'), JSON.stringify({ at: NOW, quota: { 'gemini-weekly': { left: 0.3, resetAt: iso(WEEK_END) } } }));
  L.agyLimits(dir, NOW, { keep, write: false });
  ok(JSON.parse(fs.readFileSync(keep, 'utf8')).at === NOW - 5000, 'write: false（只读服务）：读到更新的 tap 也不写');
  L.agyLimits(dir, NOW, { keep });
  ok(JSON.parse(fs.readFileSync(keep, 'utf8')).at === NOW, '更新的 tap 来了：另存的跟着换');
  fs.writeFileSync(keep, '{ 坏'); fs.rmSync(dir, { recursive: true, force: true });
  same(L.agyLimits(path.join(TMP, 'agyk'), NOW, { keep }), null, '另存的写坏了、也没有窗口：null');
  const old = (NOW - 30 * 86400000) / 1000; fs.writeFileSync(keep, '{}'); fs.utimesSync(keep, old, old); L.purgeTaps(lim, NOW);
  ok(fs.existsSync(keep), '30 天没动的 agy-quota.json 不被 purgeTaps 清掉');
}

console.log('Factory Droid 真额度：/api/billing/limits 的回复（11/28 晚）');
{
  // 照 droid 1.23 里 /limits 读的结构：limits.standard / limits.droidCore，各有 fiveHour / weekly / monthly 的 usedPercent + windowEnd（ISO）
  const iso = (t) => new Date(t).toISOString(), MONTH_END = NOW + 20 * 86400000;
  const resp = { limits: { standard: { fiveHour: { usedPercent: 12.5, windowEnd: iso(FIVE_END) }, weekly: { usedPercent: 40, windowEnd: iso(WEEK_END) }, monthly: { usedPercent: 71, windowEnd: iso(MONTH_END) } },
    droidCore: { fiveHour: { usedPercent: 0, windowEnd: null }, weekly: { unlimited: true, usedPercent: 0, windowEnd: null }, monthly: { usedPercent: 3, windowEnd: iso(MONTH_END) } } },
    overagePreference: 'droidCore', email: 'x@y.z', orgId: 'org_123' };
  const slim = L.slimDroidApi(resp);
  ok(slim && !/x@y|org_123|overage/.test(JSON.stringify(slim)), '削过的回复只剩百分比和截止时间（邮箱、组织号、别的字段都不留）', JSON.stringify(slim));
  same(slim && slim.standard.weekly, { usedPercent: 40, windowEnd: WEEK_END }, 'windowEnd 换成毫秒');
  const e = L.droidApiLimits(slim, NOW - 1000, NOW);
  same(e && [e.id, e.provider, e.at, e.account], ['droid', 'droid', NOW - 1000, null], 'id / provider 都是 droid，at 是问到的时间');
  same(e && e.windows, [{ key: 'five_hour', used: 12.5, resetsAt: FIVE_END }, { key: 'week', used: 40, resetsAt: WEEK_END }, { key: 'month', used: 71, resetsAt: MONTH_END }], 'Standard 三个窗口：5 小时 / 周 / 月（key month）');
  same(e && e.core, [{ key: 'five_hour', used: 0, resetsAt: null }, { key: 'month', used: 3, resetsAt: MONTH_END }], 'Droid Core 另放 core；windowEnd 是 null = 还没开始计，记 null；unlimited 的不画');
  same(L.droidApiLimits(slim, NOW, FIVE_END + 1000)?.windows?.[0], { key: 'five_hour', used: null, resetsAt: null, unknown: true }, '过了 windowEnd 的窗口：不知道新窗口用了多少，记「未知」（不留旧的百分比，也不推成 0%）');
  same(L.droidApiLimits(L.slimDroidApi({ standard: { weekly: { usedPercent: 5, windowEnd: WEEK_END } } }), NOW, NOW)?.windows, [{ key: 'week', used: 5, resetsAt: WEEK_END }], '没包 limits 一层、windowEnd 是毫秒：也认');
  for (const bad of [null, 'x', {}, { limits: {} }, { limits: { standard: {} } }, { limits: { standard: { weekly: { usedPercent: '40' } } } }, { limits: { standard: { weekly: { unlimited: true } } } }]) {
    same(L.droidApiLimits(L.slimDroidApi(bad), NOW, NOW), null, '认不出的回复：null（退回本机估算）：' + JSON.stringify(bad).slice(0, 50));
  }
  same(L.droidApiLimits(slim, undefined, NOW), null, '没有问到的时间：null');
  same(L.parseLimitsPin(['droid']), { pin: ['droid'] }, 'limitsPin 照样认 droid');
}

console.log('收起时钉住：新的三格（11/28）');
{
  same(L.parseLimitsPin(['agy', 'anthropic', 'droid', 'claude:main']), { pin: ['agy', 'anthropic', 'droid', 'claude:main'] }, 'limitsPin 认 agy、anthropic、droid');
  ok(L.parseLimitsPin(['antigravity']).pin === null, '写成 antigravity（provider 名，不是 id）：不认');
}

console.log('取数脚本 statusline-tap.mjs（端到端）');
{
  clear();
  const run = (input, env = {}) => spawnSync(process.execPath, [TAP], { input, encoding: 'utf8', env: { ...process.env, CCBOARD_DATA: TMP, CCBOARD_ACCOUNT: '', ...env } });
  const real = Date.now(), wk = SEC(real + 3 * 86400000), fv = SEC(real + 3600000);
  const payload = JSON.stringify({ session_id: 'e2e00000-0001', cwd: '/Users/Shared/someone/private-project', model: { display_name: 'M' }, transcript_path: '/x/y.jsonl', rate_limits: { five_hour: { used_percentage: 6.4, resets_at: fv }, seven_day: { used_percentage: 1.6, resets_at: wk } } });
  const r = run(payload, { CCBOARD_ACCOUNT: 'ben' });
  ok(r.status === 0 && r.stdout === 'ben · 5h 6% · 7d 2%', '状态栏那一行：账号 · 5h · 7d，百分数四舍五入', JSON.stringify(r.stdout));
  const file = path.join(TMP, 'limits', 'claude-e2e00000-0001.json'); const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  ok(raw && !/private-project|transcript|display_name|cwd/.test(raw), '落盘的只有额度，没有路径 / 模型 / 记录文件');
  const g = L.claudeLimits(path.join(TMP, 'limits'));
  ok(g.length === 1 && g[0].account === 'ben' && g[0].windows.length === 2 && g[0].windows[1].used === 1.6, 'limits.mjs 能把它读回来');
  const none = run(JSON.stringify({ session_id: 'e2e00000-0002', cwd: '/x' }));
  ok(none.status === 0 && none.stdout === '' && !fs.existsSync(path.join(TMP, 'limits', 'claude-e2e00000-0002.json')), '没有 rate_limits：什么都不打、不写');
  const bad = [run('不是 json'), run(''), run(JSON.stringify({ session_id: '../../x', rate_limits: { seven_day: { used_percentage: 1, resets_at: wk } } })), run(JSON.stringify({ rate_limits: { seven_day: { used_percentage: 1, resets_at: wk } } }))];
  ok(bad.every((x) => x.status === 0 && x.stderr === ''), '坏输入、空输入、路径穿越的会话号、没有会话号：退出 0，终端里一个字的错误都不吐');
  ok(!fs.existsSync(path.join(TMP, 'x.json')) && fs.readdirSync(path.join(TMP, 'limits')).length === 1, '路径穿越的、没有会话号的都没有写出任何文件（不会凑出 claude-undefined.json）');
}

console.log('取数脚本：at 是最后一次回复的时刻，不是脚本运行的时刻（12/21）');
{
  clear();
  // 状态栏没有新回复也会重跑（缓存满 1 小时到期、改窗口大小、切权限模式），给的还是上一次回复带来的旧百分数
  const LIM = path.join(TMP, 'limits'), H = 3600000, T0 = Date.now(), wk = SEC(T0 + 3 * 86400000), fv = SEC(T0 + H);
  const W = (used, end = wk) => ({ used_percentage: used, resets_at: end });
  const file = (n) => path.join(LIM, `claude-e2e1221-${n}.json`), read = (n) => JSON.parse(fs.readFileSync(file(n), 'utf8'));
  const seed = (n, o) => {                      // 上次存的：两小时前、ben、周 66。修改时间也拨回去，旧写法的「10 秒内不重写」帮不上忙
    fs.mkdirSync(LIM, { recursive: true });
    fs.writeFileSync(file(n), typeof o === 'string' ? o : JSON.stringify({ v: 1, at: T0 - 2 * H, session: 'e2e1221-' + n, account: 'ben', rate_limits: { seven_day: W(66) }, ...o })); fs.utimesSync(file(n), SEC(T0 - 2 * H), SEC(T0 - 2 * H));
  };
  const tap = (n, o = {}, account = 'ben') => spawnSync(process.execPath, [TAP], { input: JSON.stringify({ session_id: 'e2e1221-' + n, rate_limits: { seven_day: W(66) }, ...o }), encoding: 'utf8', env: { ...process.env, CCBOARD_DATA: TMP, CCBOARD_ACCOUNT: account } });
  const replied = (ago, ttl = '1h', ms = H) => ({ prompt_cache: { warm: ago < ms, ttl, expires_at: Math.floor((Date.now() - ago + ms) / 1000) } });   // 最后一次回复在 ago 毫秒前
  const near = (at, ago) => typeof at === 'number' && Math.abs(Date.now() - ago - at) < 3000;
  const kept = (n) => read(n).at === T0 - 2 * H;

  tap('hour', replied(H)); ok(near(read('hour').at, H), '缓存满 1 小时那一刻重跑：at 是一小时前', String(Date.now() - read('hour').at));
  tap('five', replied(300000, '5m', 300000)); ok(near(read('five').at, 300000), '5 分钟的缓存：按它自己的寿命倒推');
  const old = replied(3 * 86400000); seed('look', { at: T0 - 60000 }); tap('look', old);
  ok(near(read('look').at, 3 * 86400000), '三天前回复过的窗口今天改了大小：at 是三天前；一分钟前盖错的那份也改回来');
  const ino = fs.statSync(file('look')).ino; tap('look', old); ok(fs.statSync(file('look')).ino === ino, '再跑一次、什么都没变：文件不重写');
  seed('live'); tap('live', replied(0)); ok(near(read('live').at, 0), '刚回复完、百分数没涨：at 照样是现在');
  tap('ceil', { prompt_cache: { ttl: '1h', expires_at: SEC(Date.now() + H) + 3 } }); ok(read('ceil').at <= Date.now() && near(read('ceil').at, 0), '到期时刻取整后比现在多出几秒：at 不写到未来');

  // 到期时刻向上取整时，倒推出来会比现在晚几秒：也是刚回复完。上次存的数字一样时最容易看漏（走了退路就留着三天前的时刻）
  seed('up', { at: T0 - 3 * 86400000 }); tap('up', { prompt_cache: { ttl: '1h', expires_at: SEC(Date.now() + H) + 2 } }); ok(near(read('up').at, 0), '到期时刻向上取整、百分数和三天前一样：at 是现在，不留三天前的');
  tap('secs', replied(40000, '90s', 90000)); ok(near(read('secs').at, 40000), '寿命按秒给：照秒算');

  // 同一个会话开着两份进程（同一个文件）：闲着的那份不能把新读数改回旧的
  const twin = (n, a, b) => { tap(n, a); const was = fs.readFileSync(file(n), 'utf8'); tap(n, b); return fs.readFileSync(file(n), 'utf8') === was; };
  const busy = { rate_limits: { seven_day: W(100) }, ...replied(1000) }, stale = { rate_limits: { seven_day: W(66) }, ...replied(3 * 86400000) };
  ok(twin('twin', busy, stale), '在用的那份刚写了 100%，闲了三天的那份带着 66% 重跑：文件一个字都不变');
  ok(twin('twin5', { rate_limits: { five_hour: W(30, fv), seven_day: W(100) }, ...replied(1000) }, { rate_limits: { five_hour: W(30, fv), seven_day: W(66) }, ...replied(H) }), '两个窗口里一个一样、一个更低：也不覆盖');
  ok(!twin('sub', { rate_limits: { seven_day: W(66) }, ...replied(2 * H) }, { rate_limits: { seven_day: W(80) }, ...replied(2 * H) }) && read('sub').rate_limits.seven_day.used_percentage === 80 && near(read('sub').at, 2 * H), '主对话在等子 agent、百分数涨了：数字照写，时刻是主对话最后一次回复（偏旧，不偏新）');
  seed('rise', { at: T0 - 60000 }); tap('rise', { rate_limits: { seven_day: W(80) }, ...replied(2 * H) }); ok(read('rise').rate_limits.seven_day.used_percentage === 80 && near(read('rise').at, 2 * H), '存的那份时刻是旧写法盖错的、数字更低：照写更高的数，时刻改回真的');
  seed('week2', { at: T0 - 60000, rate_limits: { seven_day: W(66, wk - 7 * 86400) } }); tap('week2', { rate_limits: { seven_day: W(3) }, ...replied(600000) }); ok(read('week2').rate_limits.seven_day.used_percentage === 3, '换了一周、数字变小：照写');
  seed('card', { at: T0 - 600000 }); tap('card', { rate_limits: { seven_day: W(0) }, ...replied(1000) }); ok(read('card').rate_limits.seven_day.used_percentage === 0 && near(read('card').at, 1000), '点了「免费重置」、同一期里数字掉下来：这份回复得更晚，照写');

  // 闲着的那份说不出自己什么时候回复的（开了几天、还停在旧版本的进程，或者那次回复没报缓存）
  ok(twin('twinpc', busy, { rate_limits: { seven_day: W(66) } }), '闲着的那份没有缓存信息：也不把 100% 改回 66%');
  ok(twin('twinnull', busy, { rate_limits: { seven_day: W(66) }, prompt_cache: { ttl: '1h', expires_at: null } }), '闲着的那份缓存到期时刻是 null：同上');
  ok(twin('twinsec', busy, { rate_limits: { seven_day: W(66, wk + 20) }, ...replied(3 * 86400000) }), '两份的截止时间差 20 秒：算同一期，不覆盖');
  seed('next5', { at: T0 - 60000, rate_limits: { five_hour: W(90, SEC(T0) - 60), seven_day: W(66) } }); tap('next5', { rate_limits: { five_hour: W(2, SEC(T0) - 60 + 5 * 3600), seven_day: W(66) } });
  ok(read('next5').rate_limits.five_hour.used_percentage === 2, '下一个 5 小时窗口（截止时间差 5 小时）、数字更低、又没有缓存信息：是新的一期，照写');
  const tie = { prompt_cache: { ttl: '1h', expires_at: SEC(T0 + H) - 600 } }; tap('tie', { rate_limits: { seven_day: W(90) }, ...tie }); tap('tie', { rate_limits: { seven_day: W(5) }, ...tie });
  ok(read('tie').rate_limits.seven_day.used_percentage === 5, '回复时刻和存的一样、数字掉下来（免费重置后只有子 agent 在跑）：照写');
  ok(twin('twin5h', { rate_limits: { five_hour: W(95, fv), seven_day: W(100) }, ...replied(1000) }, { rate_limits: { seven_day: W(100) }, ...replied(3 * 86400000) }), '周数字一样，但闲着的那份少了一个还没到点的 5 小时窗口：不把它擦掉');
  ok(!twin('mixed', { rate_limits: { five_hour: W(30, fv), seven_day: W(66) }, ...replied(1000) }, { rate_limits: { five_hour: W(10, fv), seven_day: W(80) }, ...replied(H) }) && read('mixed').rate_limits.seven_day.used_percentage === 80, '一格更低、一格更高：有更高的就写');
  ok(!twin('extra', { rate_limits: { seven_day: W(66) }, ...replied(1000) }, { rate_limits: { five_hour: W(10, fv), seven_day: W(66) }, ...replied(H) }) && !!read('extra').rate_limits.five_hour, '这份多出一个窗口：写');
  const other = (n, a, b) => { tap(n, a, 'ben'); tap(n, b, 'amy'); return read(n).account; };
  ok(other('acctold', busy, { rate_limits: { seven_day: W(90) }, ...replied(H) }) === 'ben', '两份不是同一个号：回复得早的那份不覆盖，数字更高也不行');
  ok(other('acctnew', { rate_limits: { seven_day: W(66) }, ...replied(H) }, { rate_limits: { seven_day: W(3) }, ...replied(1000) }) === 'amy', '两份不是同一个号：回复得晚的那份照写');
  seed('norl', JSON.stringify({ v: 1, at: T0 - 60000, session: 'x', account: 'ben' })); tap('norl', replied(H)); ok(read('norl').rate_limits && near(read('norl').at, H), '存的那份没有 rate_limits（坏的）：照写');

  // 写法：先写临时文件再改名（读的人不会读到半截）；不留临时文件
  const um = process.umask(0o022); seed('swap'); const i0 = fs.statSync(file('swap')).ino; tap('swap', { rate_limits: { seven_day: W(70) }, ...replied(0) }); process.umask(um);   // umask 放宽：不靠跑测试的那个终端本来就是 077
  ok(fs.statSync(file('swap')).ino !== i0 && !fs.readdirSync(LIM).some((n) => n.includes('.tmp')), '内容变了：换成新文件（不是在原文件上改），也没留下临时文件');
  ok((fs.statSync(file('swap')).mode & 0o777) === 0o600, '文件只有本人能读写（0600）');

  // 没有缓存信息（旧版 Claude Code、那次回复没用缓存）：和上次存的比
  seed('same'); tap('same'); ok(kept('same'), '数字没变：留着上次的时刻');
  seed('moved'); tap('moved', { rate_limits: { seven_day: W(67) } }); ok(near(read('moved').at, 0) && read('moved').rate_limits.seven_day.used_percentage === 67, '数字变了：现在');
  seed('gone', { rate_limits: { five_hour: W(6, SEC(T0) - 60), seven_day: W(66) } }); tap('gone'); ok(kept('gone') && !read('gone').rate_limits.five_hour, '5 小时窗口到点没了、周没变：不算新消息，文件里那一格去掉');
  seed('zero', { rate_limits: { seven_day: W(0, wk - 7 * 86400) } }); tap('zero', { rate_limits: { seven_day: W(0) } }); ok(near(read('zero').at, 0), '换了一周、两周都是 0%：截止时间不同就是新消息，现在');
  seed('more'); tap('more', { rate_limits: { five_hour: W(6, fv), seven_day: W(66) } }); ok(near(read('more').at, 0), '多出一个窗口：有新回复，现在');
  seed('acct'); tap('acct', {}, 'amy'); ok(near(read('acct').at, 0) && read('acct').account === 'amy', '换了号：现在');
  seed('broken', '{ 坏'); tap('broken'); ok(near(read('broken').at, 0), '上次的文件是坏的：现在');
  for (const [n, at] of [['future', T0 + H], ['nullat', null], ['strat', '5']]) { seed(n, { at }); tap(n); ok(near(read(n).at, 0), '上次的时刻不能用（' + JSON.stringify(at === T0 + H ? '未来' : at) + '）：现在'); }
  for (const [n, pc] of [['ttl', { ttl: 'forever', expires_at: SEC(T0) }], ['noexp', { ttl: '1h', expires_at: null }], ['strexp', { ttl: '1h', expires_at: String(SEC(T0)) }], ['exp0', { ttl: '1h', expires_at: 0 }], ['ahead', { ttl: '5m', expires_at: SEC(T0 + 2 * H) }], ['pcnull', null]]) {
    seed('pc-' + n); tap('pc-' + n, { prompt_cache: pc }); ok(kept('pc-' + n), '缓存信息认不出（' + JSON.stringify(pc && { ...pc, expires_at: typeof pc.expires_at }) + '）：走退路，不写成现在');
  }
  same(Object.keys(read('hour')).sort(), ['account', 'at', 'rate_limits', 'session', 'v'], '存下来的字段没有多（缓存信息只拿来算时刻，不落盘）');

  // 忙的窗口 10 分钟前报 100%，三天没动的窗口刚被改了大小、手里还是 66%
  clear(); tap('busy', { rate_limits: { seven_day: W(100) }, ...replied(600000) }); tap('idle', replied(3 * 86400000));
  const g = L.claudeLimits(LIM); ok(g.length === 1 && g[0].windows[0].used === 100 && near(g[0].at, 600000), '汇总：周 100%、读数是 10 分钟前的，闲着的窗口既改不了数字也改不了时刻', JSON.stringify(g));
}

console.log('Droid 额度格审查四条：读不准写「未知」、日志键名截长、跳转算 net、钥匙串硬兜底');
{
  const iso = (t) => new Date(t).toISOString(), MONTH_END = NOW + 20 * 86400000;
  const U = (key) => ({ key, used: null, resetsAt: null, unknown: true });
  const std = (o) => L.slimDroidApi({ limits: { standard: o } });
  // ── 1. 「未知」不显示 0% ──
  // 旧写法（改之前跑出来的）：截止时间读不懂 → { used: 0, resetsAt: null }，界面写「已用 0% · 还没开始计时」
  const b = L.droidApiLimits(std({ fiveHour: { usedPercent: 30, windowEnd: 'not-a-date' }, weekly: { usedPercent: 40, windowEnd: iso(WEEK_END) } }), NOW, NOW);
  same(b && b.windows, [U('five_hour'), { key: 'week', used: 40, resetsAt: WEEK_END }], '截止时间是读不懂的字符串：这个窗口记「未知」（used null、unknown true），别的窗口照旧');
  same(L.droidApiLimits(std({ weekly: { usedPercent: 40, windowEnd: 12345 } }), NOW, NOW)?.windows, [U('week')], '截止时间是太小的数（不是毫秒时间）：未知');
  same(L.droidApiLimits(std({ weekly: { usedPercent: 40 } }), NOW, NOW)?.windows, [U('week')], '没给截止时间这个字段：未知（只有明写 null 才算没开始计）');
  const rt = JSON.parse(JSON.stringify(std({ weekly: { usedPercent: 40, windowEnd: 'garbage' } })));
  same(L.droidApiLimits(rt, NOW, NOW)?.windows, [U('week')], '落盘再读回来（droid-api.json）：照样是未知');
  ok(!/garbage/.test(JSON.stringify(rt)), '读不懂的原文不进削过的回复', JSON.stringify(rt));
  // 旧写法：缓存的读数过了截止时间 → 推成新窗口 { used: 0, resetsAt: null }
  const cached = std({ fiveHour: { usedPercent: 55, windowEnd: iso(FIVE_END) }, weekly: { usedPercent: 40, windowEnd: iso(WEEK_END) }, monthly: { usedPercent: 71, windowEnd: iso(MONTH_END) } });
  same(L.droidApiLimits(cached, NOW, FIVE_END + 1000)?.windows, [U('five_hour'), { key: 'week', used: 40, resetsAt: WEEK_END }, { key: 'month', used: 71, resetsAt: MONTH_END }], '缓存的读数过了截止时间：那一格是未知，不推成新窗口的 0%');
  const all = L.droidApiLimits(cached, NOW, MONTH_END + 1000);
  same(all && all.windows, [U('five_hour'), U('week'), U('month')], '三个窗口都过了截止时间：格子留着、三个都是未知（不是 null，也没有一个 0%）');
  same(L.droidApiLimits(cached, NOW, FIVE_END)?.windows?.[0], U('five_hour'), '正好到截止时间那一刻：已经不算在计，未知');
  same(L.droidApiLimits(cached, NOW, NOW)?.windows, [{ key: 'five_hour', used: 55, resetsAt: FIVE_END }, { key: 'week', used: 40, resetsAt: WEEK_END }, { key: 'month', used: 71, resetsAt: MONTH_END }], '正常的读数：百分比和截止时间照旧，不带 unknown');
  const ns = L.droidApiLimits(L.slimDroidApi({ limits: { standard: { weekly: { usedPercent: 40, windowEnd: iso(WEEK_END) } }, droidCore: { fiveHour: { usedPercent: 0, windowEnd: null }, weekly: { usedPercent: 9, windowEnd: 'nope' } } } }), NOW, NOW);
  same(ns && ns.core, [{ key: 'five_hour', used: 0, resetsAt: null }, U('week')], '接口明写 windowEnd: null（还没开始计）照旧记 0、resetsAt null；Droid Core 里读不懂的也是未知');
  same(L.droidApiLimits({ standard: { weekly: { usedPercent: 7, windowEnd: null } } }, NOW, NOW)?.windows, [{ key: 'week', used: 0, resetsAt: null }], '改之前存下的 droid-api.json（windowEnd: null、没有 unknown 标记）：照旧当没开始计');
  // ── 2. 日志里的键名截长 ──
  const SK = typeof L.shapeKeys === 'function' ? L.shapeKeys : null;
  ok(!!SK, 'limits.mjs 导出 shapeKeys');
  const check = (s) => {
    if (typeof s !== 'string' || /[\r\n\u2028\u2029]/.test(s) || s.length > 300) return false;
    const names = s.split(' ').filter(Boolean).flatMap((part) => part.replace(/^(keys|limits)=/, '').split(',')).filter(Boolean);
    return names.length <= 12 && names.every((n) => /^[A-Za-z0-9_.-]{1,40}$/.test(n));
  };
  const weird = { 'evil\nline': 1, 'tab\there': 1, '<script>alert(1)</script>': 1, '中文键': 1, ['k'.repeat(100)]: 1, 'ok_key-1.x': 1,
    limits: { 'x\r\ny': 1, ['L'.repeat(90)]: 1, 'a b c': 1, standardish: 1 } };
  for (let i = 0; i < 30; i++) weird['extra' + i] = i;
  const sw = SK ? SK(weird) : null;
  ok(SK && check(sw), 'shapeKeys：带换行、带奇怪字符、超长、超过 12 个键 → 只剩 [A-Za-z0-9_.-]、每个 ≤ 40 字、≤ 12 个、≤ 300 字、没有换行', JSON.stringify(sw));
  ok(SK && !/[<>\t ]script|中文/.test(sw || '') && /evilline/.test(sw || '') && !(sw || '').includes('k'.repeat(41)), 'shapeKeys：坏字符去掉（evil\\nline → evilline），超长的截到 40', JSON.stringify(sw));
  const long = {}; for (let i = 0; i < 20; i++) long[String.fromCharCode(97 + i).repeat(60)] = 1;
  ok(SK && check(SK(long)) && SK(long).length <= 300, 'shapeKeys：20 个 60 字的键 → 整段不超过 300 字', String(SK && SK(long).length));
  same(SK && SK({ limits: { standard: 1, droidCore: 2 }, email: 'x@y.z' }), 'keys=limits,email limits=standard,droidCore', 'shapeKeys：正常的回复照旧列出两层键名，不带值');
  ok(SK && [null, undefined, 'x', 5, true].every((v) => SK(v) === ''), 'shapeKeys：不是对象 → 空字符串');
  ok(SK && check(SK({ '\n\n': 1, '中': 2 })), 'shapeKeys：键名去掉坏字符后是空的就不列');
  // ── 3、4. server.mjs 导不出来：源码检查 ──
  const SRV = fs.readFileSync(path.join(HERE, '../server.mjs'), 'utf8');
  const fetchLine = SRV.split('\n').find((l) => l.includes("'/api/billing/limits'") && l.includes('fetch(')) || '';
  ok(/redirect:\s*'error'/.test(fetchLine) && /Bearer/.test(fetchLine), "（源码检查）带 Bearer 问 Factory 的那次 fetch 有 redirect: 'error'", fetchLine.trim().slice(0, 160));
  const loop = SRV.slice(SRV.indexOf('async function droidApiLoop'), SRV.indexOf('function fastLoop'));
  ok(/catch\s*(\([^)]*\))?\s*\{\s*st = 'net'/.test(loop) && !/'redirect'/.test(loop), "（源码检查）fetch 抛错（含跳转）记成 'net'，不另起状态字");
  ok(/shapeKeys\(j\)/.test(loop) && !/Object\.keys\(j/.test(loop), '（源码检查）认不出格式时日志用 shapeKeys(j)，不再自己拼 Object.keys');
  const fk = SRV.slice(SRV.indexOf('function factoryKey('), SRV.indexOf('async function droidApiLoop'));
  ok(/timeout:\s*5000/.test(fk) && /killSignal:\s*'SIGTERM'/.test(fk), '（源码检查）factoryKey：5 秒 SIGTERM');
  ok(/'SIGKILL'/.test(fk) && /,\s*7000\)/.test(fk), '（源码检查）factoryKey：7 秒还没退就 SIGKILL');
  ok(/,\s*8000\)/.test(fk) && /finish\(''/.test(fk), "（源码检查）factoryKey：最晚 8 秒一定 resolve ''");
  ok(/if \(keyChild\)/.test(fk), '（源码检查）factoryKey：上一个 security 还没退就不再起新的（同一时间最多一个）');
  ok(/'key-timeout'/.test(loop) && /'nokey'/.test(loop), "（源码检查）日志里「读 key 超时」和「没有 key」分开写：'key-timeout' / 'nokey'");
  const UI = fs.readFileSync(path.join(HERE, '../ui.html'), 'utf8');
  ok(/'key-timeout'/.test(UI), '（源码检查）ui.html 给 key-timeout 配了文字');
}
console.log(fail ? `\n${fail} 项没过，${pass} 项过了` : `\n${pass} 项全过`);
process.exit(fail ? 1 : 0);
