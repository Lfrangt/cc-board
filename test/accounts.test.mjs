/**
 * [INPUT]: 依赖 ../accounts.mjs（或命令行给的另一份，比如改坏版）。不起服务、不碰 tmux、不碰钥匙串。
 * [OUTPUT]: 逐项打印 ok / FAIL，退出码 0 = 全过。带 --mutants 时改跑反向对照：造若干个改坏的 accounts.mjs，每个都必须让本测试变红
 * [POS]: test/ 的「没明说账号时开哪个号」测试（11/22 作者：「我之后新建的任务开到主号」）：parseFallback（config 的 accountFallback 怎么认）、
 *        pickDefault（默认号到顶才退回）。情形照总管 win-4c 11/22 列的：界面新建、主号高于以前的读数、主号到顶、5 小时到顶、重置以后、没有读数。
 *        接口带不带 account、退回的号没 token、日志和退回记录这几条要起服务，在 state.test.mjs 的 [8c]。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/accounts.test.mjs [accounts.mjs 的路径]      node test/accounts.test.mjs --mutants
import path from 'node:path'; import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE, '../accounts.mjs'));

// ── 反向对照：每次只改坏一处规则，本测试必须变红 ──
if (process.argv.includes('--mutants')) {
  const src = fs.readFileSync(SRC, 'utf8'); const dir = fs.mkdtempSync(path.join(HERE, '.tmp-accounts-mut-'));
  const M = {
    'fb-ignores-reset':   ["w.resetsAt > now && w.used >= line", "w.used >= line"],
    'fb-strict-above':    ["&& w.used >= line)", "&& w.used > line)"],
    'fb-week-only':       ["(w.key === 'week' || w.key === 'five_hour') && w.resetsAt", "w.key === 'week' && w.resetsAt"],
    'fb-any-window':      ["(w.key === 'week' || w.key === 'five_hour') && w.resetsAt", "true && w.resetsAt"],
    'fb-any-account':     ["(x) => x && x.account === account", "(x) => x"],
    'fb-target-unchecked': ["  if (full) return", "  if (false) return"],
    'fb-unknown-keys-ok': ["['to', 'at', 'toMax', 'note'].includes(k)", "true"],
    'fb-tomax-default':   ["raw.toMax === undefined ? at : raw.toMax", "raw.toMax === undefined ? 100 : raw.toMax"],
    'fb-tomax-range':     ["toMax < 50 || toMax > 100", "toMax < 0 || toMax > 1000"],
    'fb-no-round':        ["used: Math.round(top.used), resetsAt: top.resetsAt };", "used: top.used, resetsAt: top.resetsAt };"],
    'fb-no-default-95':   ["raw.at === undefined ? 95 : raw.at", "raw.at === undefined ? 90 : raw.at"],
    'fb-to-unchecked':    ["if (!accounts.some((a) => a.id === raw.to)) return bad('to 要是 accounts 里登记过的 id');", ""],
    'fb-to-self-ok':      ["if (raw.to === defaultAccount) return bad('to 和 defaultAccount 是同一个号');", ""],
    'fb-range-open':      ["at < 50 || at > 100", "at < 0 || at > 1000"],
    'fb-note-relative':   ["!path.isAbsolute(raw.note))) return bad('note 要是完整路径');\n  return { fb:", "false)) return bad('note 要是完整路径');\n  return { fb:"],
    // 12/20 accountAuto
    'auto-ignores-reset':   ["const live = (id) => raw(id).filter((w) => w.resetsAt > now);", "const live = (id) => raw(id);"],
    'auto-strict-above':    ["const hit0 = live(id).filter((w) => w.used >= lineOf(w.key))", "const hit0 = live(id).filter((w) => w.used > lineOf(w.key))"],
    'auto-week-only':       ["(w.key === 'week' || w.key === 'five_hour') && typeof", "w.key === 'week' && typeof"],
    'auto-no-token-check':  ["if (!has.has(id)) { skipped.push({ id, why: 'token' }); continue; }", ""],
    'auto-five-week-line':  ["(k === 'week' ? auto.line[id] : auto.five)", "auto.line[id]"],
    'auto-allover-first':   ["over.reduce((a, b) => (b.worst < a.worst ? b : a)).id", "over[0].id"],
    'auto-allover-none':    ["return { id: over.reduce((a, b) => (b.worst < a.worst ? b : a)).id, skipped, allOver: true };", "return { id: '', skipped };"],
    'track-token-forgets':  ["if (!seen.includes(id) || skip.get(id) === 'token') { was.set(id, at); continue; }", "if (!seen.includes(id)) { was.set(id, at); continue; }"],
    'track-seq-ignored':    ["if (!pick || !(seq > st.seq)) return", "if (!pick) return"],
    'track-unseen':         ["const seen = pick.allOver ? order : order.slice(0, order.indexOf(pick.id) + 1);", "const seen = order;"],
    'track-back-drops':     ["if (!skip.has(id)) { back.push([id, at]); was.set(id, at); }", "if (!skip.has(id)) back.push([id, at]);"],
    'auto-noread-ignored':  ["if (auto.hard.includes(id) && !raw(id).some((w) => w.key === 'week') && !(seen && seen.has(id)))", "if (false)"],
    'auto-noread-seen':     ["&& !raw(id).some((w) => w.key === 'week') && !(seen && seen.has(id)))", "&& !raw(id).some((w) => w.key === 'week'))"],
    'track-fresh-always':   ["back: [], fresh: false };", "back: [], fresh: true };"],
    'auto-noread-all':      ["if (auto.hard.includes(id) && !raw(id).some((w) => w.key === 'week') && !(seen", "if (!raw(id).some((w) => w.key === 'week') && !(seen"],
    'auto-noread-expired':  ["if (auto.hard.includes(id) && !raw(id).some((w) => w.key === 'week') && !(seen", "if (auto.hard.includes(id) && !live(id).some((w) => w.key === 'week') && !(seen"],
    'auto-hard-ignored':    ["const wk = auto.hard.includes(id) ? live(id)", "const wk = false ? live(id)"],
    'auto-hard-five-too':   ["live(id).find((w) => w.key === 'week' && w.used >= auto.line[id])", "live(id).find((w) => w.used >= (w.key === 'week' ? auto.line[id] : auto.five))"],
    'auto-hard-strict':     ["live(id).find((w) => w.key === 'week' && w.used >= auto.line[id])", "live(id).find((w) => w.key === 'week' && w.used > auto.line[id])"],
    'auto-hard-reason-max': ["const stop = !!wk, hit = wk || hit0;", "const stop = !!wk, hit = hit0;"],
    'auto-hard-none-picks': ["  if (!over.length) return { id: '', skipped, allOver: true };\n", ""],
    'auto-hard-unchecked':  ["if (!seen.has(id)) return bad('hard 里的", "if (false) return bad('hard 里的"],
    'auto-allover-hit-only': ["over.push({ id, worst: Math.max(...live(id).map((w) => w.used)) });", "over.push({ id, worst: hit.used });"],
    'auto-backat-hit-only': ["const backAt = Math.max(...live(id).filter((w) => w.used >= lineOf(w.key)).map((w) => w.resetsAt));", "const backAt = hit.resetsAt;"],
    'auto-proto-line':      ["Object.hasOwn(line, id) ? line[id] : 95", "id in line ? line[id] : 95"],
    'auto-order-nonstring': ["    if (typeof id !== 'string') return bad('order 里要写号的 id（字符串）');", "    if (false) return bad('order 里要写号的 id（字符串）');"],
    'auto-allover-overshoot': ["over.push({ id, worst: Math.max(...live(id).map((w) => w.used)) });", "over.push({ id, worst: hit.used - lineOf(hit.key) });"],
    'auto-allover-week-only': ["worst: Math.max(...live(id).map((w) => w.used))", "worst: Math.max(...live(id).filter((w) => w.key === 'week').map((w) => w.used))"],
    'auto-any-account':     ["(x) => x && x.account === id", "(x) => x"],
    'auto-no-round':        ["used: Math.round(hit.used)", "used: hit.used"],
    'auto-line-default':    ["Object.hasOwn(line, id) ? line[id] : 95", "Object.hasOwn(line, id) ? line[id] : 90"],
    'auto-five-default':    ["raw.five === undefined ? 95 : raw.five", "raw.five === undefined ? 100 : raw.five"],
    'auto-unknown-keys-ok': ["['order', 'line', 'hard', 'five', 'api', 'judge', 'note'].includes(k)", "true"],
    'auto-dup-ok':          ["if (seen.has(id)) return bad(", "if (false) return bad("],
    'auto-unregistered-ok': ["if (!(accounts || []).some((a) => a.id === id)) return bad(", "if (false) return bad("],
    'auto-line-range':      ["if (!pct(v)) return bad(", "if (false) return bad("],
    'auto-line-not-order':  ["if (!seen.has(id)) return bad('line 里的", "if (false) return bad('line 里的"],
    'auto-api-default-on':  ["api: raw.api === true", "api: raw.api !== false"],
    'auto-judge-default-on': ["judge: raw.judge === true", "judge: raw.judge !== false"],
    'auto-note-relative':   ["if (raw.note !== undefined && (typeof raw.note !== 'string' || !path.isAbsolute(raw.note))) return bad('note 要是完整路径');\n  return { auto:", "return { auto:"],
    'fb-always-on':       ["if (!defaultAccount || !fb) return { id: defaultAccount || '' };", "if (!defaultAccount) return { id: '' }; fb = fb || { to: 'extra', at: 95 };"],
  };
  let caught = 0; const names = Object.keys(M);
  for (const n of names) {
    const [a, b] = M[n]; const hits = src.split(a).length - 1;
    if (hits !== 1) { console.log(`  mutant ${n}: 原文出现 ${hits} 次（要正好 1 次）`); continue; }
    const f = path.join(dir, n + '.mjs'); fs.writeFileSync(f, src.replace(a, b));
    const r = spawnSync(process.execPath, [new URL(import.meta.url).pathname, f], { encoding: 'utf8' });
    const red = r.status !== 0; if (red) caught++;
    console.log(`  ${red ? 'caught' : 'MISSED'} ${n}${red ? '：' + ((r.stdout.match(/^FAIL .*/m) || [''])[0]).slice(0, 110) : ''}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${caught}/${names.length} 个改坏版被抓到`);
  process.exit(caught === names.length ? 0 : 1);
}

const { parseFallback, pickDefault, parseAcctAuto, pickAcctAuto, autoTrack } = await import(SRC);
let pass = 0, fail = 0;
const ok = (c, what, got) => { if (c) { pass++; console.log('ok   ' + what); } else { fail++; console.log('FAIL ' + what + (got === undefined ? '' : '  → ' + got)); } };
const J = JSON.stringify;

// ── config 的 accountFallback ──
const ACC = [{ id: 'main', name: '主号' }, { id: 'alt', name: '副号' }, { id: 'extra', name: '备用号' }];
let r = parseFallback(undefined, ACC, 'main');
ok(r.fb === null && r.error === null, '不写 accountFallback：没有退回，也不算写错（和以前一样）', J(r));
r = parseFallback({ to: 'extra' }, ACC, 'main');
ok(r.fb && r.fb.to === 'extra' && r.fb.at === 95 && r.fb.toMax === 95 && r.fb.note === '' && r.error === null, '只写 to：到顶线默认 95%，退回的号自己的线（toMax）跟着 at', J(r));
r = parseFallback({ to: 'extra', at: 90 }, ACC, 'main');
ok(r.fb && r.fb.at === 90 && r.fb.toMax === 90, '只写 at 90：toMax 跟着是 90', J(r));
r = parseFallback({ to: 'extra', toMax: 78 }, ACC, 'main');
ok(r.fb && r.fb.at === 95 && r.fb.toMax === 78, 'toMax 78（退回的号自己的线）：照写的用', J(r));
r = parseFallback({ to: 'extra', at: 100, note: '/tmp/x/fyi.md' }, ACC, 'main');
ok(r.fb && r.fb.at === 100 && r.fb.note === '/tmp/x/fyi.md', 'at 100、note 完整路径：照写的用', J(r));
r = parseFallback({ to: 'extra', at: 50 }, ACC, 'main');
ok(r.fb && r.fb.at === 50, 'at 50（下界）可以', J(r));
for (const [raw, def, why] of [
  [{ to: 'nobody' }, 'main', 'to 是没登记的号'],
  [{ to: 'main' }, 'main', 'to 和默认号是同一个'],
  [{ to: 'extra' }, '', '没有 defaultAccount'],
  [{ to: 'extra', at: 49, toMax: 78 }, 'main', 'at 低于 50（toMax 写对了也不行）'],
  [{ to: 'extra', at: 101, toMax: 78 }, 'main', 'at 高于 100（toMax 写对了也不行）'],
  [{ to: 'extra', at: '95' }, 'main', 'at 写成字符串'],
  [{ to: 'extra', at: NaN }, 'main', 'at 是 NaN'],
  [{ to: 'extra', note: 'run/fyi.md' }, 'main', 'note 不是完整路径'],
  [{ to: 'extra', note: 3 }, 'main', 'note 不是字符串'],
  [{ to: 'extra', toMax: 49 }, 'main', 'toMax 低于 50'],
  [{ to: 'extra', toMax: '78' }, 'main', 'toMax 写成字符串'],
  [{ to: 'extra', notes: '/tmp/x.md' }, 'main', '不认识的键（note 拼成 notes：不然就悄悄没有记录）'],
  [{ to: 'extra', enabled: true }, 'main', '不认识的键（enabled）'],
  [['extra'], 'main', '写成数组'],
  [true, 'main', '写成 true'],
  [null, 'main', '写成 null'],
]) { const x = parseFallback(raw, ACC, def); ok(x.fb === null && typeof x.error === 'string' && x.error.length > 0, '写错只关这一项、说清原因：' + why, J(x)); }

// ── 没明说账号时开哪个号 ──
// 读数照 limits.mjs 的汇总条目：{ account, windows: [{ key: five_hour | week | other, used, resetsAt }] }。时间钉住，不看真钟
const NOW = Date.UTC(2026, 10, 22, 18, 30);
const H = 3600000, RESET = Date.UTC(2026, 10, 24, 18, 0);      // 主号周窗口的截止时间：离 NOW 约两天
const FB = { to: 'extra', at: 95, note: '' };
const ent = (account, week, five, wReset = RESET) => ({ account, windows: [...(five === undefined ? [] : [{ key: 'five_hour', used: five, resetsAt: NOW + 2 * H }]), { key: 'week', used: week, resetsAt: wReset }] });
const real = [ent('alt', 97, undefined, NOW + 1.5 * 24 * H), ent('extra', 60, undefined, NOW + 4 * 24 * H)];   // 另两个号的读数（alt 97%、extra 60%），主号的读数各条用例自己加
const pick = (entries, fb = FB, def = 'main', now = NOW) => pickDefault(def, fb, entries, now);
const P = (x) => x.id + (x.from ? ` ← ${x.from} ${x.key} ${x.used}%` : '');

let d = pick([...real, ent('main', 77)]);
ok(d.id === 'main' && !d.from, '界面新建，主号 77%：开主号', P(d));
d = pick([...real, ent('main', 90)]);
ok(d.id === 'main' && !d.from, '主号 90%：照开主号（没有「过了某个读数就分流」这回事）', P(d));
d = pick([...real, ent('main', 94, 94)]);
ok(d.id === 'main', '主号周 94%、5 小时 94%：还差 1 点，照开主号', P(d));
d = pick([...real, ent('main', 95)]);
ok(d.id === 'extra' && d.from === 'main' && d.key === 'week' && d.used === 95 && d.resetsAt === RESET, '主号周 95%（正好到线）：退回备用号，带上从哪个号、哪个窗口、读数、几点重置', J(d));
d = pick([...real, ent('main', 100)]);
ok(d.id === 'extra' && d.key === 'week' && d.used === 100, '主号周 100%（真到顶）：退回备用号', P(d));
d = pick([...real, ent('main', 60, 97)]);
ok(d.id === 'extra' && d.key === 'five_hour' && d.used === 97, '主号周 60%、5 小时 97%：5 小时到顶也退回（开出来马上就卡额度）', P(d));
d = pick([...real, ent('main', 99, undefined, NOW - 60000)]);
ok(d.id === 'main' && !d.from, '重置以后：周 99% 那个窗口的截止时间已经过了，读数不算，回到主号', P(d));
d = pick([...real, ent('main', 99, undefined, NOW)]);
ok(d.id === 'main', '截止时间正好是现在：当已经重置', P(d));
d = pick([...real, { account: 'main', windows: [{ key: 'week', used: 30, resetsAt: NOW + 6 * 24 * H }, { key: 'five_hour', used: 99, resetsAt: NOW - 1000 }] }]);
ok(d.id === 'main', '5 小时窗口过了截止时间：不算，照开主号', P(d));
d = pick(real);
ok(d.id === 'main' && !d.from, '主号没有读数（没有窗口说过话）：不知道到没到顶，照开主号', P(d));
d = pick([]); ok(d.id === 'main', '一个读数都没有：开主号', P(d));
d = pick(undefined); ok(d.id === 'main', '读数是 undefined：开主号', P(d));
d = pick([ent('extra', 99), ent('alt', 100)]);
ok(d.id === 'main', '别的号到顶不影响主号', P(d));
d = pick([...real, { account: 'main', windows: [{ key: 'other', used: 100, resetsAt: NOW + H }] }]);
ok(d.id === 'main', '认不出的窗口（other）100%：不算到顶', P(d));
d = pick([...real, { account: 'main' }]);
ok(d.id === 'main', '条目没有 windows：开主号，不抛', P(d));
d = pick([...real, ent('main', 99)], null);
ok(d.id === 'main' && !d.from, '没配 accountFallback：主号 99% 也照开主号（和以前一样）', P(d));
d = pick([...real, ent('main', 99)], FB, '');
ok(d.id === '' && !d.from, '没有默认号：回空（服务照旧用钥匙串当前登录的号）', P(d));
const FB78 = { to: 'extra', at: 95, toMax: 78, note: '' };
d = pick([ent('extra', 79), ent('main', 96)], FB78);
ok(d.id === 'main' && !d.from && d.blocked && d.blocked.key === 'week' && d.blocked.used === 96 && d.blocked.to === 'extra' && d.blocked.toKey === 'week' && d.blocked.toUsed === 79, '主号 96%、备用号自己也到了 78%（它的停放线）：不退，照旧开主号，返回里写明两个号的读数', J(d));
d = pick([ent('extra', 77), ent('main', 96)], FB78);
ok(d.id === 'extra' && d.from === 'main', '主号 96%、备用号 77%（没到 78%）：退回备用号', P(d));
d = pick([ent('extra', 50, 80), ent('main', 96)], FB78);
ok(d.id === 'main' && d.blocked && d.blocked.toKey === 'five_hour', '备用号周 50% 但 5 小时 80%：也算它到顶，不退', J(d));
d = pick([ent('extra', 99, undefined, NOW - 1000), ent('main', 96)], FB78);
ok(d.id === 'extra', '备用号 99% 那个窗口已经过了截止时间：不算，照样退回备用号', P(d));
d = pick([ent('extra', 94), ent('main', 96)]);
ok(d.id === 'extra', '不写 toMax：备用号的线跟着 at（95），94% 照样退', P(d));
d = pick([...real, ent('main', 95.4)]);
ok(d.id === 'extra' && d.used === 95, '读数带小数 95.4：按原数比（≥95 退回），给人看的 used 取整成 95', J(d));
d = pick([...real, ent('main', 94.6)]);
ok(d.id === 'main', '94.6：没到 95，照开主号（不先取整再比）', P(d));
d = pick([...real, ent('main', 96, undefined, NOW + 5 * 24 * H)], { to: 'extra', at: 100, note: '' });
ok(d.id === 'main', 'at 设成 100：96% 不退', P(d));

// ── config 的 accountAuto（12/20）──
const ACC3 = [{ id: 'main', name: '主号' }, { id: 'alt', name: '副号' }, { id: 'extra2', name: '备用2' }, { id: 'extra', name: '备用1' }];
let a = parseAcctAuto(undefined, ACC3);
ok(a.auto === null && a.error === null, '不写 accountAuto：没有 Auto，也不算写错（和以前一样）', J(a));
a = parseAcctAuto({ order: ['main'] }, ACC3);
ok(a.auto && J(a.auto) === J({ order: ['main'], line: { main: 95 }, hard: [], five: 95, api: false, judge: false, note: '' }) && a.error === null, '只写 order：周线 95、没有硬线、5 小时线 95、接口不挑、判官不跟、不记', J(a));
a = parseAcctAuto({ order: ['main', 'alt', 'extra2'], line: { extra2: 80 }, hard: ['extra2'], five: 90, api: true, judge: true, note: '/tmp/x/fyi.md' }, ACC3);
ok(a.auto && J(a.auto.line) === J({ main: 95, alt: 95, extra2: 80 }) && J(a.auto.hard) === J(['extra2']) && a.auto.five === 90 && a.auto.api === true && a.auto.judge === true && a.auto.note === '/tmp/x/fyi.md', '全写：各号的线、硬线、5 小时线、api、judge、note 照写的用（没写线的号 95）', J(a));
a = parseAcctAuto({ order: ['main', 'alt'], line: { main: 50, alt: 100 } }, ACC3);
ok(a.auto && a.auto.line.main === 50 && a.auto.line.alt === 100, '线 50 和 100（上下界）可以', J(a));
const ACCX = [{ id: 'constructor', name: 'c' }, { id: 'toString', name: 't' }, { id: 'main', name: '主号' }];
a = parseAcctAuto({ order: ['constructor', 'toString', 'main'] }, ACCX);
ok(a.auto && a.auto.line.constructor === 95 && a.auto.line.toString === 95, '号名叫 constructor / toString：线照样是 95，不拿到对象自带的函数（Codex 审稿第 3 条）', J(a.auto && a.auto.line));
const AUX = a.auto;
let thrown = null; try { a = parseAcctAuto({ order: [{ toString: 0 }] }, ACC3); } catch (e) { thrown = e; }
ok(!thrown && a.auto === null && /字符串/.test(a.error || ''), 'order 里写了对象（String() 会抛的那种）：不抛，只关这一项、说清原因（Codex 审稿第 4 条）', thrown ? String(thrown) : J(a));
a = parseAcctAuto({ order: [1] }, [{ id: 1, name: 'n' }, ...ACC3]);
ok(a.auto === null && /字符串/.test(a.error || ''), 'order 里写了数字 id：不认', J(a));
thrown = null; try { a = parseAcctAuto({ order: ['main'], hard: [{ toString: 0 }] }, ACC3); } catch (e) { thrown = e; }
ok(!thrown && a.auto === null && /字符串/.test(a.error || ''), 'hard 里写了对象：不抛，只关这一项', thrown ? String(thrown) : J(a));
for (const [raw, why] of [
  [null, '写成 null'], [true, '写成 true'], [['main'], '写成数组'],
  [{ order: ['main'], enabled: true }, '不认识的键（enabled）'],
  [{ order: ['main'], notes: '/tmp/x.md' }, '不认识的键（note 拼成 notes）'],
  [{}, '没有 order'], [{ order: [] }, 'order 是空数组'], [{ order: 'main' }, 'order 写成字符串'],
  [{ order: ['main', 'nobody'] }, 'order 里有没登记的号'], [{ order: ['main', 'main'] }, 'order 里同一个号写两次'],
  [{ order: ['main'], line: [95] }, 'line 写成数组'], [{ order: ['main'], line: { alt: 90 } }, 'line 里的号不在 order 里'],
  [{ order: ['main'], line: { main: 49 } }, 'line 低于 50'], [{ order: ['main'], line: { main: 101 } }, 'line 高于 100'], [{ order: ['main'], line: { main: '80' } }, 'line 写成字符串'],
  [{ order: ['main'], five: 49 }, 'five 低于 50'], [{ order: ['main'], five: '95' }, 'five 写成字符串'], [{ order: ['main'], five: NaN }, 'five 是 NaN'],
  [{ order: ['main'], hard: 'main' }, 'hard 写成字符串'], [{ order: ['main'], hard: ['alt'] }, 'hard 里的号不在 order 里'], [{ order: ['main'], hard: ['main', 'main'] }, 'hard 里同一个号写两次'],
  [{ order: ['main'], api: 'true' }, 'api 写成字符串'], [{ order: ['main'], judge: 1 }, 'judge 写成 1'],
  [{ order: ['main'], note: 'run/fyi.md' }, 'note 不是完整路径'], [{ order: ['main'], note: 3 }, 'note 不是字符串'],
]) { const x = parseAcctAuto(raw, ACC3); ok(x.auto === null && typeof x.error === 'string' && x.error.length > 0, 'accountAuto 写错只关这一项、说清原因：' + why, J(x)); }

// ── Auto 挑哪个号 ──
const AU = parseAcctAuto({ order: ['main', 'alt', 'extra2'], line: { extra2: 80 }, hard: ['extra2'] }, ACC3).auto;   // 备用2 有自己的线 80，而且是硬线
const AU0 = parseAcctAuto({ order: ['main', 'alt', 'extra2'], line: { extra2: 80 } }, ACC3).auto;   // 同一份去掉硬线
const ALL = ['main', 'alt', 'extra2', 'extra'];
const auto = (entries, ready = ALL, au = AU, now = NOW) => pickAcctAuto(au, entries, ready, now);
const AP = (x) => (x.id || '∅') + (x.skipped.length ? ' ⟵ ' + x.skipped.map((s) => s.id + ':' + s.why + (s.used !== undefined ? s.used + '/' + s.line : '')).join(',') : '') + (x.allOver ? ' allOver' : '');
const w4 = NOW + 4 * 24 * H, w6 = NOW + 6 * 24 * H;
let p = auto([ent('main', 77), ent('alt', 50), ent('extra2', 10, undefined, w6)]);
ok(p.id === 'main' && p.skipped.length === 0 && !p.allOver, '主号 77%：开主号，一个都没跳过', AP(p));
p = auto([ent('main', 100, undefined, RESET + H), ent('alt', 96), ent('extra2', 11, undefined, w6)]);
ok(p.id === 'extra2' && J(p.skipped) === J([{ id: 'main', why: 'week', used: 100, line: 95, resetsAt: RESET + H, backAt: RESET + H }, { id: 'alt', why: 'week', used: 96, line: 95, resetsAt: RESET, backAt: RESET }]) && !p.allOver, '一组读数：主号周 100%、副号周 96%、备用2 11%：开备用2，跳过的两个写明哪个窗口、读数、线、几点重置', J(p));
p = auto([ent('main', 100), ent('alt', 50), ent('extra2', 11, undefined, w6)]);
ok(p.id === 'alt' && p.skipped.length === 1 && p.skipped[0].id === 'main', '主号 100%、副号 50%：开副号（按 order，备用2 排在后面）', AP(p));
p = auto([ent('main', 60, 97), ent('alt', 50)]);
ok(p.id === 'alt' && p.skipped[0].why === 'five_hour' && p.skipped[0].used === 97 && p.skipped[0].line === 95, '主号周 60%、5 小时 97%：5 小时到线也跳过（开出来马上卡额度）', AP(p));
p = auto([ent('main', 99, 99), ent('alt', 50)]);
ok(p.id === 'alt' && p.skipped[0].why === 'week' && p.skipped[0].used === 99, '周和 5 小时都到线：记超得多的那个（一样多记周）', AP(p));
p = auto([ent('main', 96, 99), ent('alt', 50)]);
ok(p.skipped[0].why === 'five_hour' && p.skipped[0].used === 99, '周超 1、5 小时超 4：记 5 小时', AP(p));
ok(p.skipped[0].backAt === RESET && p.skipped[0].resetsAt !== RESET, '周和 5 小时都过线：什么时候回得来按晚重置的周算（backAt），不按记下的 5 小时（Codex 审稿第 5 条）', J(p.skipped[0]));
p = auto([ent('main', 60, 99), ent('alt', 50)]);
ok(p.skipped[0].backAt === p.skipped[0].resetsAt && p.skipped[0].why === 'five_hour', '只有 5 小时过线：backAt 就是 5 小时的重置时刻', J(p.skipped[0]));
p = auto([ent('main', 99, undefined, NOW - 60000), ent('alt', 50)]);
ok(p.id === 'main' && p.skipped.length === 0, '主号周 99% 那个窗口过了截止时间（重置了）：读数作废，回到主号', AP(p));
p = auto([ent('main', 99, undefined, NOW), ent('alt', 50)]);
ok(p.id === 'main', '截止时间正好是现在：当已经重置', AP(p));
p = auto([{ account: 'main', windows: [{ key: 'week', used: 30, resetsAt: w6 }, { key: 'five_hour', used: 99, resetsAt: NOW - 1000 }] }]);
ok(p.id === 'main', '5 小时窗口过了截止时间：不算，开主号', AP(p));
p = auto([ent('alt', 99), ent('extra2', 99)]);
ok(p.id === 'main' && p.skipped.length === 0, '主号没有读数：不知道到没到线，当没到，开主号（别的号满了不影响它）', AP(p));
p = auto([]); ok(p.id === 'main', '一个读数都没有：开 order 第一个', AP(p));
p = auto(undefined); ok(p.id === 'main', '读数是 undefined：开 order 第一个，不抛', AP(p));
p = auto([{ account: 'main' }, { account: 'main', windows: 'x' }]); ok(p.id === 'main', '条目没有 windows、windows 不是数组：开主号，不抛', AP(p));
p = auto([{ account: 'main', windows: [{ key: 'other', used: 100, resetsAt: NOW + H }, { key: 'week', used: '99', resetsAt: w6 }, null] }]);
ok(p.id === 'main', '认不出的窗口（other）、读数不是数、空条目：都不算到线', AP(p));
p = auto([ent('main', 100), ent('alt', 50), ent('extra2', 10, undefined, w6)], ['main', 'extra2']);   // 备用2 要有读数：硬线号读不到会被跳过（4c 12/20）
ok(p.id === 'extra2' && J(p.skipped.map((s) => s.id + ':' + s.why)) === J(['main:week', 'alt:token']), '副号钥匙串里没 token：跳过它（写明 token），开备用2', AP(p));
p = auto([ent('main', 100), ent('alt', 96), ent('extra2', 79.9, undefined, w6)]);
ok(p.id === 'extra2' && !p.allOver, '备用2 79.9%：没到它自己的线 80，开它', AP(p));
p = auto([ent('main', 100), ent('alt', 96), ent('extra2', 80, undefined, w6)]);
ok(p.id === 'alt' && p.allOver && p.skipped.length === 3 && p.skipped[2].line === 80 && p.skipped[2].hard === true, '备用2 正好 80%：到它的硬线，三个都到线，兜底开副号（Codex 复审第 3 条：原来只看 allOver）', AP(p));
p = auto([ent('main', 100), ent('alt', 96), ent('extra2', 81, 100, w6)]);
ok(p.id === 'alt' && J(p.skipped[2]) === J({ id: 'extra2', why: 'week', used: 81, line: 80, resetsAt: w6, backAt: w6, hard: true }), '备用2 周 81 过硬线 80、5 小时 100（超得更多）：原因记周、标 hard，不写成「5 小时 100%（硬线）」（Codex 复审第 6 条）', J(p.skipped[2]));
p = auto([ent('main', 100), ent('alt', 96), ent('extra2', 85, undefined, w6)]);
ok(p.id === 'alt' && p.allOver === true && p.skipped[2].hard === true && !p.skipped[0].hard && !p.skipped[1].hard, '全都到线（备用2 过了它的硬线）：兜底不往备用2 落，开剩得最多的副号，带 allOver；跳过记录里备用2 标 hard', AP(p) + ' ' + J(p.skipped.map((x) => !!x.hard)));
p = auto([ent('main', 100), ent('alt', 96), ent('extra2', 85, undefined, w6)], ALL, AU0);
ok(p.id === 'extra2' && p.allOver === true && !p.skipped.some((x) => x.hard), '同一组读数、备用2 不是硬线：开实际剩得最多的备用2（不是超线最少的副号，它只剩 4%）', AP(p));
p = auto([ent('main', 100), ent('alt', 98), ent('extra2', 30, 96, w6)]);
ok(p.id === 'extra2' && p.allOver && !p.skipped[2].hard, '硬线只看周：备用2 周 30、5 小时 96（过了 5 小时线）不算过硬线，兜底照常比剩得多少，开备用2（96 < 副号 98）', AP(p));
p = auto([ent('main', 100), ent('alt', 96), ent('extra2', 85, undefined, w6)], ['extra2']);
ok(p.id === '' && p.allOver === true && J(p.skipped.map((x) => x.id + ':' + x.why)) === J(['main:token', 'alt:token', 'extra2:week']), '主号副号没 token、备用2 过了硬线：回空带 allOver（服务照旧开默认号、记一笔），不往备用2 落', AP(p));
p = auto([ent('main', 97), ent('alt', 97), ent('extra2', 97, undefined, w6)]);
ok(p.id === 'main' && p.allOver, '全都到线、剩得一样多（都是 97）：按 order 开主号', AP(p));
p = auto([ent('main', 85, 99), ent('alt', 97)], ALL, parseAcctAuto({ order: ['main', 'alt'], line: { main: 80 } }, ACC3).auto);
ok(p.id === 'alt' && p.allOver && p.skipped[0].why === 'week', '全都到线：主号周 85（线 80，超 5）、5 小时 99（超 4），记的是周，可剩得多少按 99 算；副号 97 更少，开副号（Codex 审稿第 6 条的反例）', AP(p));
p = pickAcctAuto(AUX, [ent('constructor', 100), ent('toString', 99)], ['constructor', 'toString', 'main'], NOW);
ok(p.id === 'main' && p.skipped.length === 2, '号名叫 constructor / toString、读数 100 / 99：照样跳过，开 main（Codex 审稿第 3 条）', AP(p));
p = auto([ent('main', 60, 99), ent('alt', 97), ent('extra2', 98, undefined, w6)]);
ok(p.id === 'alt' && p.allOver, '全都到线：主号周 60 但 5 小时 99，算 99；副号 97 最少，开副号', AP(p));
p = auto([ent('main', 50), ent('alt', 99), ent('extra2', 90, undefined, w6)], ['alt', 'extra2'], AU0);
ok(p.id === 'extra2' && p.allOver && p.skipped[0].why === 'token', '主号没 token（读数 50 也不算）、副号 99、备用2 90（不是硬线）：开备用2；没 token 的不参加「剩得最多」', AP(p));
p = auto([ent('main', 50), ent('alt', 99), ent('extra2', 90, undefined, w6)], ['alt', 'extra2']);
ok(p.id === 'alt' && p.allOver, '同上、备用2 是硬线：开副号', AP(p));
p = auto([ent('main', 100)], []);
ok(p.id === '' && p.skipped.length === 3 && p.skipped.every((s) => s.why === 'token') && !p.allOver, '一个有 token 的都没有：回空（服务照旧开默认号，由它报没 token）', AP(p));
p = pickAcctAuto(null, [ent('main', 10)], ALL, NOW); ok(p.id === '' && p.skipped.length === 0, 'accountAuto 没开：回空', AP(p));
// 恢复记账（autoTrack，Codex 第五轮第 1、3 条）
{
  const O = ['main', 'alt', 'extra2'], T0 = NOW + 9 * H, T1 = NOW + 30 * H;
  const st0 = { was: new Map(), seq: 0 };
  let st = autoTrack(st0, { id: 'alt', skipped: [{ id: 'main', why: 'week', backAt: T0 }] }, O, 1);
  ok(J([...st.was]) === J([['main', T0]]) && st.back.length === 0 && st.seq === 1 && st.fresh === true, '恢复记账：主号因为额度跳过，记下它和回来的时刻', J([...st.was]));
  let s2 = autoTrack(st, { id: 'alt', skipped: [{ id: 'main', why: 'token' }] }, O, 2);
  ok(s2.back.length === 0 && J([...s2.was]) === J([['main', T0]]), '下一次主号没读到 token：不算恢复，留着旧的（不知道额度）', J([s2.back, [...s2.was]]));
  s2 = autoTrack(s2, { id: 'main', skipped: [] }, O, 3);
  ok(J(s2.back) === J([['main', T0]]) && s2.was.get('main') === T0, '再下一次主号读到了、没到线：这时才算恢复（还留在 was 里，note 写进去了服务才删，写不进下次再报）', J([s2.back, [...s2.was]]));
  s2 = autoTrack(st, { id: 'main', skipped: [] }, O, 1);
  ok(s2.back.length === 0 && s2.seq === 1 && s2.was === st.was && s2.fresh === false, '先挑、后开完的那张（先后号不比上次大）：什么都不改，fresh 为 false（服务连跳过的 note 也不写）', J([s2.back, s2.seq]));
  st = autoTrack(st0, { id: 'extra2', skipped: [{ id: 'main', why: 'week', backAt: T0 }, { id: 'alt', why: 'week', backAt: T1 }] }, O, 1);
  s2 = autoTrack(st, { id: 'main', skipped: [] }, O, 2);
  ok(J(s2.back) === J([['main', T0]]) && J([...s2.was].map(([id]) => id).sort()) === J(['alt', 'main']), '主号回来了、挑主号：副号这次没看，不算恢复，还记着', J([s2.back, [...s2.was]]));
  s2 = autoTrack(st, { id: 'extra2', skipped: [{ id: 'main', why: 'week', backAt: T1 }, { id: 'alt', why: 'week', backAt: T1 }] }, O, 2);
  ok(s2.back.length === 0 && s2.was.get('main') === T1, '又被跳过、回来的时刻变了：换成新的时刻，不算恢复', J([...s2.was]));
}
// 读不到（4c 12/20）：硬线号读不到周额度就跳过，自己的号读不到照派
p = auto([ent('main', 100), ent('alt', 96)]);
ok(p.id === 'alt' && p.allOver && J(p.skipped[2]) === J({ id: 'extra2', why: 'noread', hard: true }), '备用2（硬线号）一份读数都没有：跳过、兜底也不碰，开剩得最多的副号', AP(p));
p = auto([ent('alt', 50), ent('extra2', 10, undefined, w6)]);
ok(p.id === 'main' && p.skipped.length === 0, '主号（不是硬线号）一份读数都没有：照派主号（跳过了就再也读不到）', AP(p));
p = auto([ent('main', 100), ent('alt', 96), { account: 'extra2', windows: [{ key: 'five_hour', used: 5, resetsAt: NOW + 2 * H }] }]);
ok(p.id === 'alt' && J(p.skipped[2]) === J({ id: 'extra2', why: 'noread', hard: true }), '备用2 只有 5 小时读数、周读数没有：也算读不到，跳过', AP(p));
p = auto([ent('main', 100), ent('alt', 96), ent('extra2', 85, undefined, NOW - H)]);
ok(p.id === 'extra2' && p.skipped.length === 2, '备用2 的周读数过了截止时间：算读到过（知道它重置了），照派备用2', AP(p));
p = pickAcctAuto(AU, [ent('main', 100), ent('alt', 96)], ALL, NOW, new Set(['extra2']));
ok(p.id === 'extra2' && p.skipped.length === 2, '服务那边过期窗口已经删了、seen 说备用2 有过周读数：算读到过，照派备用2（Droid 审第 1 条）', AP(p));
p = pickAcctAuto(AU, [ent('main', 100), ent('alt', 96)], ALL, NOW, new Set(['main']));
ok(p.id === 'alt' && J(p.skipped[2]) === J({ id: 'extra2', why: 'noread', hard: true }), 'seen 里没有备用2：照旧读不到、跳过', AP(p));
p = auto([], ALL, parseAcctAuto({ order: ['extra2'], line: { extra2: 80 }, hard: ['extra2'] }, ACC3).auto);
ok(p.id === '' && p.allOver && p.skipped.length === 1 && p.skipped[0].why === 'noread', 'order 只有备用2、它读不到：回空带 allOver（服务照旧开默认号、判官另找或先停）', AP(p));
p = auto([ent('main', 94.6), ent('alt', 10)]);
ok(p.id === 'main', '94.6%：没到 95，开主号（不先取整再比）', AP(p));
p = auto([ent('main', 95.4), ent('alt', 10)]);
ok(p.id === 'alt' && p.skipped[0].used === 95, '95.4%：到线（按原数比），给人看的 used 取整成 95', J(p.skipped));
p = auto([ent('main', 10), ent('alt', 10)], ALL, parseAcctAuto({ order: ['alt', 'main'] }, ACC3).auto);
ok(p.id === 'alt', 'order 写成副号在前：两个都宽裕时开副号（照 order，不按读数高低排）', AP(p));
p = auto([ent('main', 30, 91)], ALL, parseAcctAuto({ order: ['main', 'alt'], five: 90 }, ACC3).auto);
ok(p.id === 'alt' && p.skipped[0].line === 90, 'five 设成 90：主号 5 小时 91% 跳过', AP(p));
p = auto([ent('main', 90), ent('alt', 10)], ALL, parseAcctAuto({ order: ['main', 'alt'], line: { main: 85 } }, ACC3).auto);
ok(p.id === 'alt' && p.skipped[0].line === 85, '主号的线设成 85：90% 跳过', AP(p));

console.log(`\n${pass} 过 ${fail} 没过`);
process.exit(fail ? 1 : 0);
