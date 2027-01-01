/**
 * [INPUT]: 从 ui.html 取 CITE_MAX、citeClean 和 insertCite。用两张卡和假回话框代替页面。
 *          另取 ⌘K 群发的 sendPicked、paintPick（12/16 补），用三张卡、假输入框和假 /api/send 代替页面。
 * [OUTPUT]: 逐项报告引用来源和截断结果，和群发发到一半抛错以后状态放没放开。失败时退出码为 1。
 * [POS]: 在 Node 中验证 A 引 B 的实际插入文本、群发抛错后还能接着发。不开浏览器，不起服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildOrg } from '../org.mjs';

const wantMutants = process.argv.includes('--mutants');     // 改坏版，见文末 runMutants
const ui = fs.readFileSync(process.argv.slice(2).find((a) => a !== '--mutants') || new URL('../ui.html', import.meta.url), 'utf8');
const block = ui.match(/^const CITE_MAX = [\s\S]*?^function insertCite\([\s\S]*?^}/m);
if (!block) throw new Error('找不到 ui.html 的引用函数');
const makeInsert = new Function('cards', '$', 'when', 'toast',
  '"use strict"; let jumpFor;\n' + block[0] + '\nreturn insertCite;');

const draft = '请看 @ 后文';
function cite(selected) {
  const ta = { value: draft, focus() {}, setSelectionRange() {}, dispatchEvent() {} };
  const cards = new Map([['A', { el: { _rp: ta }, s: { result: 'A 的交付', resultAt: 'A 的时间' } }]]);
  if (selected) cards.set('B', selected);
  const $ = (selector, root) => selector === '#jumpDlg' ? { close() {} } : root;
  const insertCite = makeInsert(cards, $, at => at, () => {});
  insertCite({ sid: 'A', at: draft.indexOf('@') }, { id: 'B', title: '卡 B' });
  return ta.value;
}

let pass = 0, fail = 0;
function check(name, actual, expected) {
  if (actual === expected) { pass++; console.log('ok   ' + name); }
  else { fail++; console.log('FAIL ' + name + '，实际 ' + JSON.stringify(actual.slice(0, 80))); }
}
const quoted = body => '请看 【引自 卡 B 的交付 · B 的时间】\n' + body + '\n【引完】 后文';
check('A 引 B 使用 B 的交付和时间', cite({ s: { result: 'B 的交付', resultAt: 'B 的时间' } }), quoted('B 的交付'));
const limit = '字'.repeat(1499) + '🎸';
check('正好 1500 个码点不截断', cite({ x: { result: limit, resultAt: 'B 的时间' } }), quoted(limit));
check('超出 1500 个码点保留完整末字并标记截断', cite({ s: { result: limit + '尾', resultAt: 'B 的时间' } }), quoted(limit + '\n…（截了）'));
check('选中的 B 已移除时保留原稿', cite(null), draft);

// ── ⌘K 群发 sendPicked：发到一半抛了意外的错（这里让第二张卡的 shortName 抛一次），jumpSending、输入框、按钮都要放开 ──
// 旧写法循环没包 try/finally：抛错以后 jumpSending 一直是 true，这个框再也勾不了、发不了，输入框和按钮一直灰着，只能重新载入。
const sendSrc = ['sendPicked', 'paintPick'].map((n) => {
  const m = ui.match(new RegExp('^(?:async )?function ' + n + '\\(\\) \\{[\\s\\S]*?^}', 'm'));
  if (!m) throw new Error('找不到 ui.html 的 ' + n);
  return m[0];
}).join('\n');
function jumpBox(boom) {
  const el = (o) => ({ hidden: false, disabled: false, value: '', textContent: '', placeholder: '', closed: false, focus() {}, close() { this.closed = true; }, classList: { toggle() {} }, ...o });
  const els = { '#jMsg': el({ value: '大家先停一下' }), '#jGo': el(), '#jSend': el(), '.jrow': el(), '#jNote': el(), '#jumpDlg': el() };
  const cards = new Map(['A', 'B', 'C'].map((id) => [id, { s: { sid: id, title: '卡 ' + id, channel: 'tmux', resultAt: id + ' 的交付时间' } }]));
  const calls = [], stored = {}, toasts = [];
  const env = {
    $: (sel) => els[sel], cards, LANG: 'zh', T: (x) => x, last: null, sentAt: {}, done: {}, lastSent: {},
    pickWhy: () => '', paint() {}, refresh() {}, paintJump() {}, jumpNote: (t) => { els['#jNote'].textContent = t; }, toast: (t) => { toasts.push(t); },
    shortName: (s) => { if (boom.delete(s.sid)) throw new TypeError('卡片数据坏了（测试造的意外错）'); return 'khalil-' + s.sid; },
    api: async (p, b) => { calls.push(b.sid); return { ok: true, delivered: true }; },
    store: (k, v) => { stored[k] = JSON.parse(JSON.stringify(v)); },
  };
  const make = new Function('env', '"use strict"; const { $, cards, LANG, T, last, sentAt, done, lastSent, pickWhy, paint, refresh, paintJump, jumpNote, toast, shortName, api, store } = env;\n' +
    'let jumpPick = new Set(["A", "B", "C"]), jumpSending = false, jumpGen = 0;\n' + sendSrc + '\nreturn { sendPicked, st: () => ({ sending: jumpSending, picked: [...jumpPick] }) };');
  return { ...make(env), els, calls, stored, toasts };
}
{
  const j = jumpBox(new Set(['B']));
  let thrown = '';
  try { await j.sendPicked(); } catch (e) { thrown = String(e && e.message); }
  check('群发抛错：确实是第二张卡那一下抛的（造的错生效了）', thrown + ' / 发过 ' + j.calls.join(','), '卡片数据坏了（测试造的意外错） / 发过 A');
  check('群发抛错以后 jumpSending 放开', String(j.st().sending), 'false');
  check('群发抛错以后输入框、按钮不再灰着，字还在', JSON.stringify([j.els['#jMsg'].disabled, j.els['#jGo'].disabled, j.els['#jMsg'].value]), JSON.stringify([false, false, '大家先停一下']));
  check('群发抛错以后按钮字换回「发给 N 个」，不卡在「发送中」', j.els['#jGo'].textContent, '发给 2 个');
  check('群发抛错前发出去的 A 记下了（ccb_done、ccb_last）', JSON.stringify([j.stored.ccb_done && j.stored.ccb_done.A, j.stored.ccb_last && j.stored.ccb_last.A && j.stored.ccb_last.A.t]), JSON.stringify(['A 的交付时间', '大家先停一下']));
  await j.sendPicked();
  check('群发抛错以后再按一次：接着发剩下的 B、C，发完关框', JSON.stringify([j.calls, j.st(), j.els['#jumpDlg'].closed, j.toasts]),
    JSON.stringify([['A', 'B', 'C'], { sending: false, picked: [] }, true, ['已发给 2 个窗口']]));
}

// ── 卡片带 ⌥ 指认发送 send(sid)：中途抛了意外的错（paintYou / paint / drawPicks），hold.sendingPicks、输入框、发送/附件/麦克风按钮都要放开 ──
// 旧写法中间几步在 try 外面：抛错以后 hold.sendingPicks 一直是 true，四个控件一直灰着，这张卡再也发不出去；发完后 paintYou 抛错还漏记 ccb_last。
const cardSendM = ui.match(/^async function send\(sid\) \{[\s\S]*?^}/m);
if (!cardSendM) throw new Error('找不到 ui.html 的 send');
// 「你」那一行（outboxOf / youHTML / paintYou）照 ui.html 真的跑：12/16 二轮审第 1 条，原来换成空函数，漏了 paintYou 删回执 outbox[sid] 那条路
const youSrc = [[/^const esc = .*$/m, 'esc'], [/^const cut = .*$/m, 'cut'], [/^const ST_MARK = .*$/m, 'ST_MARK'], [/^const saidKey = .*$/m, 'saidKey'],
  [/^function outboxOf\(s\) \{[\s\S]*?^\}/m, 'outboxOf'], [/^function youHTML\(s, ob\) \{[\s\S]*?^\}/m, 'youHTML'], [/^function paintYou\(sid\) \{.*$/m, 'paintYou']]
  .map(([re, n]) => { const m = ui.match(re); if (!m) throw new Error('找不到 ui.html 的 ' + n); return m[0]; }).join('\n');
// 四个控件的算法（paint 和 send() 收尾共用，二轮第 8 条才抽出来）：旧版 ui.html 里没有，send() 也不调，就不放
const replySrc = [/^const canReply = .*$/m, /^function syncReply\(el, can\) \{[\s\S]*?^\}/m].map((re) => (ui.match(re) || [''])[0]).join('\n');
function cardBox({ boomAt = '', reply = { ok: true, delivered: true } } = {}) {
  let armed = boomAt;
  const ta = { value: '把这个按钮改大', disabled: false, style: { height: '' }, blur() {} };
  const bt = { disabled: false }, cl = { disabled: false }, mc = { disabled: false }, box = {};
  const rp = { classList: { remove() {} } };
  const hold = { picks: [{ q: { text: '按钮「保存」' } }], atts: [], sendingPicks: false };
  const el = { _rp: rp, _att: hold, _mark() {} };
  const cards = new Map([['A', { el, s: { sid: 'A', channel: 'tmux', resultAt: 'A 的交付时间' }, v: { k: 'idle' } }]]);
  const calls = [], stored = {}, outbox = {}, done = {}, sentAt = {}, lastSent = {}, flashes = [];
  const ctl = { textarea: ta, '.send': bt, '.clip': cl, '.mic': mc, '.atts': box, '.you': { dataset: {}, innerHTML: '' }, '#detail': { open: false } };
  const env = {
    $: (sel) => ctl[sel], document: { activeElement: null }, cards, T: (x) => x, outbox, done, sentAt, lastSent, last: { sessions: [] },
    mode: 'wall', detailSid: null,
    pickCompose: (qs, t) => [qs.map((q) => q.text).join(' '), t].filter(Boolean).join('\n'),
    drawAtts() {}, saveDraft() {}, openDetail() {}, refresh() {},
    flash: (sid, k, m) => { flashes.push([sid, k, m]); },
    drawPicks() { if (armed === 'drawPicks') { armed = ''; throw new TypeError('画指认标签坏了（测试造的意外错）'); } },
    paint() {
      const writable = !hold.sendingPicks;
      ta.disabled = !writable; bt.disabled = !writable; cl.disabled = !writable; mc.disabled = !writable;
      if (armed === 'paint') { armed = ''; throw new TypeError('画卡片坏了（测试造的意外错）'); }
    },
    uploadAtts: async () => [],
    sendStream: async (body) => { calls.push(body); return reply; },
    youBoom() { if (armed === 'paintYou') { armed = ''; throw new TypeError('画你说的那一行坏了（测试造的意外错）'); } },
    store: (k, v) => { stored[k] = JSON.parse(JSON.stringify(v)); },
  };
  const make = new Function('env', '"use strict"; const { $, document, cards, T, outbox, done, sentAt, lastSent, last, mode, detailSid, pickCompose, drawAtts, saveDraft, openDetail, refresh, flash, drawPicks, paint, uploadAtts, sendStream, youBoom, store } = env;\n' +
    'let navAt = 0, cur = null, curAt = 0, pickNext = null, micSess = null;\n' +
    youSrc.replace('function paintYou(sid)', 'function paintYouReal(sid)') + '\nfunction paintYou(sid) { youBoom(); paintYouReal(sid); }\n' + replySrc + '\n' + cardSendM[0] + '\nreturn { send };');
  return { ...make(env), ta, bt, cl, mc, hold, calls, stored, outbox, sentAt, flashes, disabled: () => [ta.disabled, bt.disabled, cl.disabled, mc.disabled] };
}
{
  const b = cardBox({ boomAt: 'paintYou' });
  let thrown = '';
  try { await b.send('A'); } catch (e) { thrown = String(e && e.message); }
  check('卡片带指认发送后 paintYou 抛错：错照样往外抛、这次已经发出去了', thrown + ' / 发过 ' + b.calls.length, '画你说的那一行坏了（测试造的意外错） / 发过 1');
  check('卡片带指认抛错以后 hold.sendingPicks 放开', String(b.hold.sendingPicks), 'false');
  check('卡片带指认抛错以后输入框、发送、附件、麦克风按钮都不再灰着', JSON.stringify(b.disabled()), JSON.stringify([false, false, false, false]));
  check('卡片带指认抛错前发出去的那次照样记下了（ccb_done、ccb_last）',
    JSON.stringify([b.stored.ccb_done && b.stored.ccb_done.A, b.stored.ccb_last && b.stored.ccb_last.A && b.stored.ccb_last.A.t]),
    JSON.stringify(['A 的交付时间', '把这个按钮改大']));
  b.ta.value = '再改一下颜色'; b.hold.picks = [{ q: { text: '按钮「取消」' } }];
  await b.send('A');
  check('卡片带指认抛错以后再发一次：能正常发出去、状态放开',
    JSON.stringify([b.calls.length, b.hold.sendingPicks, b.disabled(), b.stored.ccb_last && b.stored.ccb_last.A && b.stored.ccb_last.A.t]),
    JSON.stringify([2, false, [false, false, false, false], '再改一下颜色']));
}
{
  const b = cardBox({ boomAt: 'paint' });
  let thrown = '';
  try { await b.send('A'); } catch (e) { thrown = String(e && e.message); }
  check('卡片带指认发送前 paint 抛错：错照样往外抛、sendingPicks 和四个控件放开、不误记 ccb_last 和发送中',
    JSON.stringify([thrown, b.calls.length, b.hold.sendingPicks, b.disabled(), !!b.stored.ccb_last, !!b.outbox.A]),
    JSON.stringify(['画卡片坏了（测试造的意外错）', 0, false, [false, false, false, false], false, false]));
  b.ta.value = '重试一次'; b.hold.picks = [{ q: { text: '按钮「保存」' } }];
  await b.send('A');
  check('卡片带指认发送前抛错以后再发一次：能正常发出去',
    JSON.stringify([b.calls.length, b.hold.sendingPicks, b.disabled()]),
    JSON.stringify([1, false, [false, false, false, false]]));
}
{
  const b = cardBox({ boomAt: 'drawPicks' });
  let thrown = '';
  try { await b.send('A'); } catch (e) { thrown = String(e && e.message); }
  const afterThrow = [thrown, b.calls.length, b.hold.sendingPicks, b.disabled()];
  b.ta.value = '画完再发'; b.hold.picks = [{ q: { text: '按钮「保存」' } }];
  await b.send('A');
  check('卡片带指认 drawPicks 抛错：错照样往外抛、放开后能接着发',
    JSON.stringify([afterThrow, b.calls.length, b.hold.sendingPicks, b.disabled()]),
    JSON.stringify([['画指认标签坏了（测试造的意外错）', 0, false, [false, false, false, false]], 1, false, [false, false, false, false]]));
}
// ── 合车 审稿第 3 条：群发 sendPicked 期间长轮询换进新交付，不能把新交付误标成处理过 ──
const grab = (re, label) => { const m = ui.match(re); if (!m) throw new Error('找不到 ui.html 的 ' + label); return m[0]; };
const viewSrc = grab(/^const isDone = .*$/m, 'isDone') + '\n' + grab(/^function view\(s\) \{[\s\S]*?^\}/m, 'view');
{
  const oldAt = '2026-12-16T10:00:00Z', newAt = '2026-12-16T10:00:10Z', newAtB = '2026-12-16T10:00:20Z';
  function runBroadcastRace(initCards, onSend) {
    const el = (o) => ({ hidden: false, disabled: false, value: '', textContent: '', placeholder: '', closed: false, focus() {}, close() { this.closed = true; }, classList: { toggle() {} }, ...o });
    const els = { '#jMsg': el({ value: '继续' }), '#jGo': el(), '#jSend': el(), '.jrow': el(), '#jNote': el(), '#jumpDlg': el() };
    const cards = new Map(initCards);
    const done = {}, sentAt = {}, lastSent = {}, srvDone = {}, undone = {}, ack = {};
    const env = {
      $: (sel) => els[sel], cards, LANG: 'zh', T: (x) => x, ms: Date.parse, last: null,
      sentAt, done, lastSent, srvDone, undone, ack,
      pickWhy: () => '', paint() {}, refresh() {}, paintJump() {}, jumpNote() {}, toast() {},
      shortName: (s) => s.sid, store() {},
      api: async (_p, b) => { onSend(b.sid, cards); return { ok: true, delivered: true }; },
    };
    const make = new Function('env', '"use strict"; const { $, cards, LANG, T, ms, last, sentAt, done, lastSent, srvDone, undone, ack, pickWhy, paint, refresh, paintJump, jumpNote, toast, shortName, api, store } = env;\n' +
      'let jumpPick = new Set(' + JSON.stringify([...cards.keys()]) + '), jumpSending = false, jumpGen = 0;\n' +
      viewSrc + '\n' + sendSrc + '\nreturn { sendPicked, view };');
    return { ...make(env), cards, done, sentAt };
  }
  // 1a：发送等待期间 A 收到新交付 -> done.A 只记发送前的 oldAt，新交付仍是待审阅
  const r1 = runBroadcastRace([['A', { s: { sid: 'A', channel: 'tmux', done: true, result: '旧交付', resultAt: oldAt, status: 'idle' } }]], (sid, cards) => {
    cards.get(sid).s = { sid, channel: 'tmux', done: true, result: '新交付', resultAt: newAt, status: 'idle' };
  });
  await r1.sendPicked();
  r1.sentAt.A = Date.now() - 20000;
  check('群发期间新交付上墙：done 只记发前那次交付时间', String(r1.done.A), oldAt);
  check('群发期间新交付上墙：新交付保持待审阅，不标成处理过', r1.view(r1.cards.get('A').s).label, '待审阅');

  // 1b：发送前 A 还没有交付，期间到了首条交付 -> done.A 不写，新交付仍是待审阅
  const r2 = runBroadcastRace([['A', { s: { sid: 'A', channel: 'tmux', done: false, result: '', resultAt: '', status: 'idle' } }]], (sid, cards) => {
    cards.get(sid).s = { sid, channel: 'tmux', done: true, result: '刚到的交付', resultAt: newAt, status: 'idle' };
  });
  await r2.sendPicked();
  r2.sentAt.A = Date.now() - 20000;
  check('群发前无交付、途中首条交付到达：不误写 done，保持待审阅', JSON.stringify([r2.done.A === undefined, r2.view(r2.cards.get('A').s).label]), JSON.stringify([true, '待审阅']));

  // 1c：多卡群发 [A, B]，发 A 期间 B 来了新交付 -> B 也只记整轮开始前的 oldAt
  const r3 = runBroadcastRace([
    ['A', { s: { sid: 'A', channel: 'tmux', done: true, result: 'A旧', resultAt: oldAt, status: 'idle' } }],
    ['B', { s: { sid: 'B', channel: 'tmux', done: true, result: 'B旧', resultAt: oldAt, status: 'idle' } }],
  ], (sid, cards) => {
    if (sid === 'A') cards.get('B').s = { sid: 'B', channel: 'tmux', done: true, result: 'B新', resultAt: newAtB, status: 'idle' };
  });
  await r3.sendPicked();
  r3.sentAt.B = Date.now() - 20000;
  check('多卡群发发前一张期间后一张来了新交付：只记开群发前的交付时间', JSON.stringify([r3.done.B, r3.view(r3.cards.get('B').s).label]), JSON.stringify([oldAt, '待审阅']));
}

// ── 合车 审稿第 4 条：发送失败/抛错回滚不盖掉新输入、保留找回入口（空框按 ↑），done 只在真成功时记 ──
{
  const oldAt = '2026-12-16T10:00:00Z';
  function cardSendTest({ picks = [], atts = [], typed = '初稿', boomAt = '', defer = false, reply = { ok: false, error: 'failed' } } = {}) {
    let armed = boomAt, resolveSend, readySend;
    const sendReady = new Promise((r) => { readySend = r; });
    const ta = { value: typed, disabled: false, style: { height: '' }, blur() {}, focus() {}, setSelectionRange() {}, dispatchEvent() {} };
    const bt = { disabled: false }, cl = { disabled: false }, mc = { disabled: false }, box = {};
    const rp = { classList: { remove() {} } };
    const hold = { picks: picks.slice(), atts: atts.slice(), sendingPicks: false };
    const el = { _rp: rp, _att: hold, _mark() {}, _fit() {} };
    const cards = new Map([['A', { el, s: { sid: 'A', channel: 'tmux', done: true, result: '旧交付', resultAt: oldAt, status: 'idle' }, v: { k: 'idle' } }]]);
    const stored = {}, outbox = {}, done = {}, srvDone = {}, undone = {}, ack = {}, sentAt = {}, lastSent = {}, flashes = [], savedDrafts = [];
    const ctl = { textarea: ta, '.send': bt, '.clip': cl, '.mic': mc, '.atts': box, '.you': { dataset: {}, innerHTML: '' }, '#detail': { open: false } };
    const env = {
      $: (sel) => ctl[sel], document: { activeElement: null }, cards, T: (x) => x, ms: Date.parse, outbox, done, srvDone, undone, ack, sentAt, lastSent, last: { sessions: [] },
      mode: 'wall', detailSid: null,
      pickCompose: (qs, t) => [qs.map((q) => q.text).join(' '), t].filter(Boolean).join('\n'),
      drawAtts() {}, saveDraft: (_sid, t) => { savedDrafts.push(t); }, openDetail() {}, refresh() {},
      flash: (sid, k, m) => { flashes.push([sid, k, m]); },
      drawPicks() { if (armed === 'drawPicks') { armed = ''; throw new TypeError('drawPicks 抛错'); } },
      paint() {
        const writable = !hold.sendingPicks;
        ta.disabled = !writable; bt.disabled = !writable; cl.disabled = !writable; mc.disabled = !writable;
        if (armed === 'paint') { armed = ''; throw new TypeError('paint 抛错'); }
      },
      uploadAtts: async () => [],
      sendStream: () => defer ? new Promise((r) => { resolveSend = r; readySend(); }) : Promise.resolve(reply),
      store: (k, v) => { stored[k] = JSON.parse(JSON.stringify(v)); },
    };
    const make = new Function('env', '"use strict"; const { $, document, cards, T, ms, outbox, done, srvDone, undone, ack, sentAt, lastSent, last, mode, detailSid, pickCompose, drawAtts, saveDraft, openDetail, refresh, flash, drawPicks, paint, uploadAtts, sendStream, store } = env;\n' +
      'let navAt = 0, cur = null, curAt = 0, pickNext = null, micSess = null;\n' + viewSrc + '\n' + youSrc + '\n' + replySrc + '\n' + cardSendM[0] + '\nreturn { send, view };');
    return { ...make(env), ta, hold, cards, done, stored, flashes, savedDrafts, ready: () => sendReady, resolve: (r) => resolveSend(r) };
  }

  // 2a：普通发送途中用户写了新草稿、加了新附件 -> 失败不盖新内容、提示「上一条没发出去」、保留失败快照、不误标处理过
  const s1 = cardSendTest({ typed: '初稿', atts: [{ name: 'old.png' }], defer: true });
  const j1 = s1.send('A');
  await s1.ready();
  s1.ta.value = '下一条草稿'; s1.hold.atts.push({ name: 'next.png' });
  s1.resolve({ ok: false, error: 'failed' });
  await j1;
  check('发送失败但用户已写新草稿和附件：不盖掉新输入框和新附件',
    JSON.stringify([s1.ta.value, s1.hold.atts.map((x) => x.name)]),
    JSON.stringify(['下一条草稿', ['next.png']]));
  check('发送失败但用户已写新内容：卡上提示「上一条没发出去」、旧快照留着可找回、不盖草稿',
    JSON.stringify([s1.flashes.some((f) => /上一条没发出去/.test(f[2])), !!(s1.hold.failed && s1.hold.failed.typed === '初稿' && s1.hold.failed.atts.length === 1), s1.savedDrafts.includes('初稿')]),
    JSON.stringify([true, true, false]));
  check('发送失败：不把原交付标成处理过（done 为空、保持待审阅）',
    JSON.stringify([s1.done.A === undefined, !!s1.stored.ccb_done, s1.view(s1.cards.get('A').s).label]),
    JSON.stringify([true, false, '待审阅']));

  // 2b：带指认发送途中语音转写写入新口述 -> 失败不盖掉语音转写，旧指认不混回去，快照留着可找回
  const s2 = cardSendTest({ typed: '初稿', picks: [{ q: { text: '按钮「保存」' } }], defer: true });
  const j2 = s2.send('A');
  await s2.ready();
  s2.ta.value = '新口述';
  s2.resolve({ ok: false, error: 'failed' });
  await j2;
  check('带指认发送失败但语音转写已落字：不盖掉新口述，旧指认放进失败快照',
    JSON.stringify([s2.ta.value, s2.hold.picks.length, !!(s2.hold.failed && s2.hold.failed.typed === '初稿' && s2.hold.failed.picks.length === 1)]),
    JSON.stringify(['新口述', 0, true]));

  // 2c：发送前 paint 抛错（输入框未动过）-> 原字、附件、指认都要还回来，且不记 done
  const s3 = cardSendTest({ typed: '初稿', atts: [{ name: 'a.png' }], picks: [{ q: { text: '按钮「保存」' } }], boomAt: 'paint' });
  let err3 = '';
  try { await s3.send('A'); } catch (e) { err3 = e.message; }
  check('发送前抛错：原字、附件、指认还回输入框，且不记 done',
    JSON.stringify([err3, s3.ta.value, s3.hold.atts.length, s3.hold.picks.length, s3.done.A === undefined]),
    JSON.stringify(['paint 抛错', '初稿', 1, 1, true]));

  // 2d：发送失败且用户没动过输入框 -> 正常还回原字、附件、指认，且不记 done
  const s4 = cardSendTest({ typed: '初稿', atts: [{ name: 'a.png' }], picks: [{ q: { text: '按钮「保存」' } }], reply: { ok: false, error: '服务忙' } });
  await s4.send('A');
  check('发送失败且未再输入：原字、附件、指认完整还回，不误标处理过',
    JSON.stringify([s4.ta.value, s4.hold.atts.length, s4.hold.picks.length, s4.done.A === undefined, s4.view(s4.cards.get('A').s).label]),
    JSON.stringify(['初稿', 1, 1, true, '待审阅']));

  // 2e：空框按 ↑ 从 hold.failed 找回上一条失败的字、附件、指认
  const arrowSrc = grab(/^    if \(e\.key === 'ArrowUp'[\s\S]*?^    \}/m, 'ArrowUp');
  const ta = { value: '', focus() {} }, rp = {}, el = {}, hold = { atts: [], picks: [], failed: { typed: '找回的初稿', atts: [{ name: 'old.png' }], picks: [{ q: { text: '按钮「保存」' } }] } };
  let filled = '', drawnAtts = 0, drawnPicks = 0;
  const runArrow = new Function('e', 'ta', 'hold', 'rp', 'el', 'sid', 'lastSent', '$', 'drawAtts', 'drawPicks', 'fillDraft', 'fit', 'mark', '"use strict";\n' + arrowSrc);
  runArrow({ key: 'ArrowUp', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 38, preventDefault() {} },
    ta, hold, rp, el, 'A', {}, () => ({}), () => { drawnAtts++; }, () => { drawnPicks++; }, (_sid, t) => { filled = t; ta.value = t; }, () => {}, () => {});
  check('空框按 ↑ 找回上一条没发出去的字、附件和指认，找回后清掉 failed',
    JSON.stringify([filled, hold.atts.map((x) => x.name), hold.picks.length, hold.failed, drawnAtts, drawnPicks]),
    JSON.stringify(['找回的初稿', ['old.png'], 1, null, 1, 1]));
}

// ── 合车 审稿第 5 条：预览和放大窗口里点麦克风不能报 TypeError ──
{
  const micWire = grab(/^  \$\('\.mic', .*?micToggle\(.*?\)\);$/m, 'mic click');
  const dockSrc = [
    grab(/^const canDock = .*$/m, 'canDock'),
    grab(/^function undock\(\) \{[\s\S]*?^\}/m, 'undock'),
    grab(/^function syncDock\(\) \{[\s\S]*?^\}/m, 'syncDock'),
  ].join('\n');
  for (const modal of ['detail', 'preview']) {
    let click, moved = false, gotBtn = null, err = '';
    const mic = { addEventListener: (_t, fn) => { click = fn; }, classList: { contains: () => false } };
    const ta = {};
    const rp = { contains: () => false, querySelector: (k) => (k === '.mic' ? mic : null) };
    const el = { _rp: rp, _ap: {}, _sg: {}, _fit() {}, querySelector: (k) => (!moved && k === '.mic' ? mic : null) };
    const dock = { dataset: {}, hidden: true, querySelector: () => null, querySelectorAll: () => [], append: (...a) => { moved = a.includes(el._rp); } };
    const document = { activeElement: null, querySelector: (k) => (k.endsWith('Dock') ? dock : { open: k === '#' + modal }) };
    const $ = (s, r = document) => r.querySelector(s);
    const cards = new Map([['A', { el, s: { sid: 'A', title: '卡 A' } }]]);
    const micToggle = (btn) => { if (btn.classList.contains('busy')) return; gotBtn = btn; };
    const run = new Function('$', 'document', 'cards', 'el', 'rp', 'ta', 'sid', 'micToggle', 'pickReset', 'cardTitle',
      '"use strict"; let detailSid = sid, previewSid = sid, docked = null;\n' + dockSrc + '\n' + micWire + '\nsyncDock();');
    run($, document, cards, el, rp, ta, 'A', micToggle, () => {}, () => '卡 A');
    try { click({ currentTarget: mic }); } catch (e) { err = String(e); }
    check('弹层(' + modal + ')挪走回话框后点麦克风：不报 TypeError，拿到真实按钮',
      JSON.stringify([moved, err, gotBtn === mic]),
      JSON.stringify([true, '', true]));
  }
}

// ── Opus 审第 3 条：sendPicked 拿到空列表直接返回；群发途中按 Esc 再开 @ 框，收尾不关 @ 框、不写 note、不抢焦点 ──
{
  const jumpOpsSrc = [
    grab(/^function openJump\(cite\) \{[\s\S]*?^\}/m, 'openJump'),
    grab(/^\$\('#jumpDlg'\)\.addEventListener\('close',[\s\S]*?^\}\);/m, 'jumpDlg close'),
    sendSrc,
  ].join('\n');
  function jumpRaceBox({ initPick = ['A'], reply = { ok: true, delivered: true }, defer = false } = {}) {
    let resolveApi, onClose = null;
    const focused = [];
    const mk = (name, o = {}) => ({
      name, open: true, hidden: false, disabled: false, value: '', textContent: '', placeholder: '',
      classList: { toggle() {} },
      focus() { focused.push(name); },
      showModal() { this.open = true; },
      close() { if (this.open) { this.open = false; if (onClose) onClose(); } },
      addEventListener(ev, fn) { if (ev === 'close') onClose = fn; },
      ...o,
    });
    const els = {
      '#jMsg': mk('#jMsg', { value: '一起停一下' }), '#jGo': mk('#jGo'), '#jSend': mk('#jSend'),
      '.jrow': mk('.jrow'), '#jNote': mk('#jNote'), '#jQ': mk('#jQ'),
      '#jumpDlg': mk('#jumpDlg'), '#jumpDlg .jfoot': mk('.jfoot'),
    };
    const cards = new Map([['A', { el: { _rp: { querySelector: () => mk('taA') } }, s: { sid: 'A', title: '卡 A', channel: 'tmux', resultAt: 'T1' } }]]);
    const calls = [], toasts = [], notes = [];
    const env = {
      $: (sel, r) => (r && r.querySelector ? r.querySelector(sel) : els[sel]),
      document: { querySelector: () => null },
      cards, LANG: 'zh', T: (x) => x, last: null, sentAt: {}, done: {}, lastSent: {},
      pickWhy: () => '', paint() {}, refresh() {}, paintJump() {},
      jumpNote: (t) => { notes.push(t); els['#jNote'].textContent = t; },
      toast: (t) => { toasts.push(t); },
      shortName: (s) => s.sid, store() {},
      api: (_p, b) => { calls.push(b.sid); return defer ? new Promise((r) => { resolveApi = r; }) : Promise.resolve(reply); },
    };
    const make = new Function('env', '"use strict"; const { $, document, cards, LANG, T, last, sentAt, done, lastSent, pickWhy, paint, refresh, paintJump, jumpNote, toast, shortName, api, store } = env;\n' +
      'let jumpHits = [], jumpSel = 0, jumpFor = null, jumpPick = new Set(' + JSON.stringify(initPick) + '), jumpSending = false, jumpGen = 0;\n' +
      jumpOpsSrc + '\nreturn { sendPicked, openJump, dlg: els_dlg => els_dlg, state: () => ({ open: $("#jumpDlg").open, jumpFor, sending: jumpSending }) };');
    return { ...make(env), els, calls, toasts, notes, focused, resolve: (r) => resolveApi(r) };
  }

  // 4a：空列表调 sendPicked 直接返回
  const j0 = jumpRaceBox({ initPick: [] });
  await j0.sendPicked();
  check('sendPicked 拿到空列表：直接返回，不发请求、不关框、不弹提示',
    JSON.stringify([j0.calls.length, j0.els['#jumpDlg'].open, j0.els['#jMsg'].value, j0.toasts.length]),
    JSON.stringify([0, true, '一起停一下', 0]));

  // 4b：群发途中按 Esc 关框、再开 @ 框，群发全成功结束 -> 不关 @ 框、不写 note、不抢焦点
  const j1 = jumpRaceBox({ initPick: ['A'], defer: true });
  const p1 = j1.sendPicked();
  j1.els['#jumpDlg'].close();
  j1.openJump({ sid: 'A', at: 0 });
  j1.focused.length = 0;
  j1.resolve({ ok: true, delivered: true });
  await p1;
  check('群发途中 Esc 再开 @ 框（全部成功）：不关 @ 框、不写 note、不抢焦点',
    JSON.stringify([j1.els['#jumpDlg'].open, !!j1.state().jumpFor, j1.notes.length, j1.focused.includes('#jMsg')]),
    JSON.stringify([true, true, 0, false]));

  // 4c：群发途中按 Esc 关框、再开 @ 框，群发有失败项 -> 不把 note 写到 @ 框、不抢焦点，改走 toast
  const j2 = jumpRaceBox({ initPick: ['A'], defer: true });
  const p2 = j2.sendPicked();
  j2.els['#jumpDlg'].close();
  j2.openJump({ sid: 'A', at: 0 });
  j2.focused.length = 0;
  j2.resolve({ ok: false, error: '失败了' });
  await p2;
  check('群发途中 Esc 再开 @ 框（有失败项）：不往 @ 框写 note、不抢焦点，用 toast 提醒',
    JSON.stringify([j2.els['#jumpDlg'].open, j2.notes.length, j2.focused.includes('#jMsg'), j2.toasts.some((t) => /没发出去/.test(t))]),
    JSON.stringify([true, 0, false, true]));
}

// ── 合车 审稿第 9 条：架构列表检查整个下级分支，不把第三层/第四层等你的窗口折进「无需处理」 ──
{
  const orgListSrc = [
    grab(/^const esc = .*$/m, 'esc'),
    viewSrc,
    grab(/^function orgModel\(st\) \{[\s\S]*?^\}/m, 'orgModel'),
    grab(/^const VST = .*$/m, 'VST'),
    grab(/^function vBoard\(M\) \{[\s\S]*?^\}/m, 'vBoard'),
    grab(/^function vMember\([\s\S]*?^\}/m, 'vMember'),
    grab(/^function vMembers\(g\) \{[\s\S]*?^\}/m, 'vMembers'),
  ].join('\n');
  function evalList(sessions) {
    const org = buildOrg(sessions);
    const env = {
      order: sessions.map((s) => s.sid), st: { sessions, org }, cards: new Map(), OTHER_P: { key: 'other', name: '其他' },
      ov: { open: new Set(), den: 1, B: null },
      done: {}, srvDone: {}, undone: {}, ack: {}, sentAt: {}, T: (x) => x, ms: Date.parse,
      coverOf: () => ({}), shortName: (x) => x.sid, dispTitle: (x) => x.sid, vNode: (x) => '[' + x.id + ']',
    };
    const make = new Function('env', '"use strict"; const { order, st, cards, OTHER_P, ov, done, srvDone, undone, ack, sentAt, T, ms, coverOf, shortName, dispTitle, vNode } = env;\n' +
      orgListSrc + '\nov.B = vBoard(orgModel(st));\nconst g = ov.B.groups[0];\nreturn { split: ov.B.listSplit(g.members), html: vMembers(g).replace(/<[^>]+>/g, "") };');
    return make(env);
  }
  const l3 = evalList([{ sid: 'A' }, { sid: 'B', by: 'A' }, { sid: 'C', by: 'B', status: 'waiting' }]);
  check('架构列表 3 层 A>B>C（C 等你选）：A 留在展开列表里，不折进无需处理',
    JSON.stringify([l3.split, l3.html]),
    JSON.stringify([{ loud: ['A'], quiet: [] }, '[A][B][C]']));

  const l4 = evalList([{ sid: 'A' }, { sid: 'B', by: 'A' }, { sid: 'C', by: 'B' }, { sid: 'D', by: 'C', done: true, result: '新交付', resultAt: '2026-12-16T10:00:00Z' }]);
  check('架构列表 4 层 A>B>C>D（D 待审阅）：整条分支不折叠',
    JSON.stringify(l4.split),
    JSON.stringify({ loud: ['A'], quiet: [] }));

  const lq = evalList([{ sid: 'A' }, { sid: 'B', by: 'A' }, { sid: 'C', by: 'B' }]);
  check('架构列表 3 层全空闲：照常折进无需处理',
    JSON.stringify(lq.split),
    JSON.stringify({ loud: [], quiet: ['A'] }));
}

// ── 合车 审稿第 10 条：⌘J（nextUpQueue / nextUp）能跳到启动阶段在等你选的窗口 ──
{
  const nextUpSrc = (ui.match(/^let nextUpPending = .*$/m) ? grab(/^let nextUpPending = .*$/m, 'nextUpPending') + '\n' : 'let nextUpPending = null;\n') +
    grab(/^function nextUpQueue\(\) \{[\s\S]*?^\}/m, 'nextUpQueue') + '\n' +
    grab(/^function nextUp\(\) \{[\s\S]*?^\}/m, 'nextUp');
  function nextUpBox(cardList, initMode = 'wall') {
    const cards = new Map(cardList);
    const toasts = [], zoomed = [], gone = [], modes = [];
    const detail = { id: 'detail', open: false, close() { this.open = false; } };
    const jumpDlg = { id: 'jumpDlg', open: false, close() { this.open = false; } };
    const dNext = { textContent: '', hidden: true };
    const document = { activeElement: null, querySelectorAll: () => (detail.open ? [detail] : []) };
    const env = {
      cards, LANG: 'zh', T: (x) => x, ms: Date.parse, document, last: {}, calm: { matches: true },
      $: (sel, r) => (r && r.querySelector ? r.querySelector(sel) : ({ '#detail': detail, '#jumpDlg': jumpDlg, '#dNext': dNext })[sel]),
      toast: (t) => { toasts.push(t); },
      go: (id) => { gone.push(id); },
      paint() {},
      setMode: (m) => { modes.push(m); env.mode = m; },
      zoomCard: (id) => {
        const c = cards.get(id); if (!c || !(c.s || c.x)) return false;
        zoomed.push(id); detail.open = true; setDetailSid(id); return true;
      },
    };
    let setDetailSid;
    const make = new Function('env', 'bind', '"use strict"; const { cards, LANG, T, ms, document, last, calm, $, toast, go, paint, setMode, zoomCard } = env;\n' +
      'let mode = ' + JSON.stringify(initMode) + ', filter = "all", detailSid = null;\n' +
      'bind(v => { detailSid = v; });\n' +
      nextUpSrc + '\nreturn { nextUpQueue, nextUp, getMode: () => mode };');
    const api = make(env, (fn) => { setDetailSid = fn; });
    return { ...api, detail, toasts, zoomed, gone, modes };
  }
  const makePendingEl = () => {
    let scrolled = 0, focused = 0;
    const btn = { focus() { focused++; } };
    const el = {
      scrollIntoView() { scrolled++; },
      querySelector: (sel) => (sel === '[data-ans]' ? btn : null),
      contains: () => false,
      stat: () => ({ scrolled, focused }),
    };
    return el;
  };

  // 6a：只有一张启动阶段弹出选择框的卡 -> 进队列、按 ⌘J 滚到卡上并聚焦选项按钮，不误报「都处理完了」
  const pel = makePendingEl();
  const n1 = nextUpBox([['p:boot1', { p: { name: 'boot1', dialog: { options: ['允许', '拒绝'] }, at: 1000 }, v: { k: 'ask', label: '等你选' }, el: pel }]]);
  const q1 = n1.nextUpQueue();
  n1.nextUp();
  check('⌘J 启动阶段等你选的卡：进入队列（r=0）', JSON.stringify([q1.length, q1[0] && q1[0].id, q1[0] && q1[0].r]), JSON.stringify([1, 'p:boot1', 0]));
  check('⌘J 启动阶段等你选的卡：滚到该卡并聚焦选项，不报「都处理完了」',
    JSON.stringify([pel.stat(), n1.toasts.some((t) => /都处理完了/.test(t))]),
    JSON.stringify([{ scrolled: 1, focused: 1 }, false]));

  // 6b：没有 dialog 的普通启动卡不进队列
  const n2 = nextUpBox([['p:boot2', { p: { name: 'boot2', at: 1000 }, v: { k: 'busy', label: '启动中' }, el: makePendingEl() }]]);
  check('⌘J 普通启动中（无选择框）的卡不进队列', String(n2.nextUpQueue().length), '0');

  // 6c：混合队列（启动等你选 + 普通待审阅），在架构视图按 ⌘J 能切回墙跳到启动卡，再按 ⌘J 切到普通卡，再按回到启动卡并关掉大窗口
  const pel3 = makePendingEl();
  const n3 = nextUpBox([
    ['p:boot1', { p: { name: 'boot1', dialog: { options: ['是'] }, at: 1000 }, v: { k: 'ask', label: '等你选' }, el: pel3 }],
    ['S1', { s: { sid: 'S1', lastAt: '2026-12-16T10:00:00Z' }, v: { k: 'done', rank: 3, t: 2000 } }],
  ], 'org');
  n3.nextUp();
  const step1 = [n3.modes[0], pel3.stat().scrolled, n3.zoomed.length];
  n3.nextUp();
  const step2 = [n3.zoomed[0], n3.detail.open];
  n3.nextUp();
  const step3 = [n3.detail.open, pel3.stat().scrolled];
  check('⌘J 混合队列（启动卡 + 普通卡）：架构视图切回墙→跳启动卡→跳普通卡→关大窗口回启动卡',
    JSON.stringify([step1, step2, step3]),
    JSON.stringify([['wall', 1, 0], ['S1', true], [false, 2]]));
}

// ── 合车 二轮审第 1、8、5 条：卡片 send() 的收尾。send、paintYou、outboxOf、view 都照 ui.html 真的跑 ──
// 长轮询那一拍用下面的 paint() 模拟：照 paint 的规矩换上新状态、算 view、设四个控件、画「你」那一行（outboxOf 在这里也会删回执）。
// 四个控件那句是照 paint 独立写的，不调 ui.html 的 syncReply：检查和被检查的不用同一种写法
{
  // 12/16 三轮审第 5 条：上面这个 paint() 自己算四个控件，ui.html 里 paint 每拍那句 syncReply(el, can) 删掉，48 项照样全过。
  // realPaint: true 换成 ui.html paint 逐个会话画卡的循环里真的那几句：逐行挑出提到 canReply( / syncReply( 的（现在是「const can = canReply(s, v), au = …」和「syncReply(el, can);」），
  // 前面只补循环开头的几个名字（s、el、v，c.v 照 paint 记下）和画「你」那一行的 outboxOf。哪句在 ui.html 里被删了，这里就少一句、照样跑，由断言变红，不报找不到
  const paintLoop = grab(/^function paint\(st\) \{[\s\S]*?^\}/m, 'paint').match(/^  for \(const s of st\.sessions\) \{\n([\s\S]*?)^  \}$/m);
  if (!paintLoop) throw new Error('找不到 ui.html paint 里逐个会话画卡的循环');
  const replyLines = paintLoop[1].split('\n').filter((l) => /\b(?:canReply|syncReply)\(/.test(l));
  if (!replyLines.some((l) => /^\s*const can = canReply\(s, v\)/.test(l))) throw new Error('找不到 ui.html paint 里算 can 的那句');
  const realPaintSrc = 'function paint() { for (const [, c] of cards) { const s = c.s, el = c.el, v = c.v = view(s); outboxOf(s);\n' + replyLines.join('\n') + '\n} }\n';
  function liveCard({ picks = [{ q: { text: '按钮「保存」' } }], atts = [{ name: 'demo.txt', path: '/demo/demo.txt' }], typed = '把这个按钮改大', realPaint = false } = {}) {
    const ta = { value: typed, disabled: false, style: { height: '' }, blur() {}, focus() {}, setSelectionRange() {}, dispatchEvent() {} };
    const bt = { disabled: false }, cl = { disabled: false }, mc = { disabled: false };
    const hold = { picks: picks.slice(), atts: atts.slice() };
    const el = { _rp: { classList: { remove() {} } }, _att: hold, _mark() {}, _fit() {} };
    const card = { el, s: { sid: 'A', title: '卡 A', provider: 'codex', channel: 'tmux', status: 'idle', done: true, result: '旧交付', resultAt: '2026-12-16T10:00:00Z', prompt: '上一轮说的话', promptAt: '2026-12-16T09:59:00Z' } };
    const ctl = { textarea: ta, '.send': bt, '.clip': cl, '.mic': mc, '.atts': {}, '.you': { dataset: {}, innerHTML: '' }, '#detail': { open: false } };
    const calls = [], outbox = {};
    const env = {
      $: (sel) => ctl[sel], document: { activeElement: null }, cards: new Map([['A', card]]), T: (x) => x, ms: Date.parse,
      outbox, done: {}, srvDone: {}, undone: {}, ack: {}, sentAt: {}, lastSent: {}, last: { sessions: [] }, mode: 'wall', detailSid: null,
      pickCompose: (qs, t) => [qs.map((q) => q.text).join(' '), t].filter(Boolean).join('\n'),
      drawAtts() {}, drawPicks() {}, saveDraft() {}, openDetail() {}, refresh() {}, store() {}, flash() {},
      uploadAtts: async (list) => list.map((x) => x.path),
      sendStream: (body, onStage) => new Promise((resolve) => { calls.push({ body, resolve }); onStage('accepted'); }),
    };
    const make = new Function('env', '"use strict"; const { $, document, cards, T, ms, outbox, done, srvDone, undone, ack, sentAt, lastSent, last, mode, detailSid, pickCompose, drawAtts, drawPicks, saveDraft, openDetail, refresh, store, flash, uploadAtts, sendStream } = env;\n' +
      'let navAt = 0, cur = null, curAt = 0, pickNext = null, micSess = null;\n' + viewSrc + '\n' + youSrc + '\n' + replySrc + '\n' + cardSendM[0] + '\n' +
      (realPaint ? realPaintSrc :
      'function paint() { for (const [, c] of cards) { const s = c.s, v = c.v = view(s), w = !!s.channel && v.k !== "ask" && !c.el._att.sendingPicks;\n' +
      '  for (const k of ["textarea", ".send", ".clip", ".mic"]) $(k, c.el._rp).disabled = !w; outboxOf(s); } }\n') +
      'paint();\nreturn { send, paint };');
    const api = make(env);
    return { ...api, card, ta, hold, calls, outbox,
      start: async () => { const job = api.send('A'); await new Promise((r) => setImmediate(r)); return { job, call: calls.at(-1) }; },
      disabled: () => [ta, bt, cl, mc].map((x) => +!!x.disabled).join('') };
  }

  // 二轮第 1 条：带指认和附件发给 Codex，上传和排队超过一秒。长轮询先把这句上墙（Codex 记录里是「"附件路径" 正文」，附件在前），
  // paintYou 用 startsWith 认不出是同一句；回执随后到，paintYou 把回执 outbox[sid] 删了。旧写法收尾要 outbox[sid] === ob 才解锁，锁就再也解不开
  {
    const L = liveCard();
    const { job, call } = await L.start();
    const lockedMid = !!L.hold.sendingPicks;
    L.card.s = { ...L.card.s, status: 'busy', prompt: '"/demo/demo.txt" ' + call.body.text, promptAt: new Date(Date.now() + 1500).toISOString() };
    L.paint();
    call.resolve({ ok: true, delivered: true }); await job;
    const afterAck = [!('A' in L.outbox), lockedMid, L.hold.sendingPicks, L.disabled()];
    L.card.s = { ...L.card.s, status: 'idle' }; L.paint();     // 过一会儿它空闲了，长轮询再画一拍
    L.ta.value = '下一条'; await L.start();
    check('带指认和附件发给 Codex、长轮询先上墙回执后到：回执被 paintYou 删掉以后照样解锁、四个控件放开、还能再发一次',
      JSON.stringify([afterAck, L.disabled(), L.calls.length]),
      JSON.stringify([[true, true, false, '0000'], '0000', 2]));
  }

  // 二轮第 8 条：发送途中它弹了选择框（等你选），长轮询把四个控件灰掉。回执随后到（带指认发成功 / 普通发成功 / 普通发失败三种），
  // 收尾按最新状态算，还灰着；选完回到空闲、长轮询再画一拍才放开。旧写法收尾无条件放开（失败那路收尾后面还有一次 paint，旧写法也灰着，留着守住这条路）
  {
    const rows = [];
    for (const [picks, reply] of [[[{ q: { text: '按钮「保存」' } }], { ok: true, delivered: true }], [[], { ok: true, delivered: true }], [[], { ok: false, error: '失败' }]]) {
      const L = liveCard({ picks, atts: [] });
      const { job, call } = await L.start();
      L.card.s = { ...L.card.s, status: 'waiting' }; L.paint();
      const before = L.disabled();
      call.resolve(reply); await job;
      const afterAck = L.disabled();
      L.card.s = { ...L.card.s, status: 'idle' }; L.paint();
      rows.push([before, afterAck, L.hold.sendingPicks || false, L.disabled()]);
    }
    check('发送途中弹了选择框：带指认发成功、普通发成功、普通发失败，收尾都按最新状态还灰着；选完空闲了再放开',
      JSON.stringify(rows), JSON.stringify([['1111', '1111', false, '0000'], ['1111', '1111', false, '0000'], ['1111', '1111', false, '0000']]));
  }

  // 二轮第 5 条：连着两次没发出去，每次等的时候都写了下一条。两次的正文和附件都要留着：空框按 ↑ 一次找回一条（最近的先回），清空再按取更早的
  {
    const L = liveCard({ picks: [], typed: '初稿' });
    const fail = async (next) => { const { job, call } = await L.start(); L.ta.value = next; call.resolve({ ok: false, error: '失败' }); await job; };
    await fail('第二条'); await fail('第三条');
    const arrowSrc = grab(/^    if \(e\.key === 'ArrowUp'[\s\S]*?^    \}/m, 'ArrowUp');
    const runArrow = new Function('e', 'ta', 'hold', 'rp', 'el', 'sid', 'lastSent', '$', 'drawAtts', 'drawPicks', 'fillDraft', 'fit', 'mark', '"use strict";\n' + arrowSrc);
    const key = { key: 'ArrowUp', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 38, preventDefault() {} };
    const got = [];
    for (let i = 0; i < 3; i++) {
      L.ta.value = ''; L.hold.atts = []; L.hold.picks = [];     // 清空输入框再按 ↑
      runArrow(key, L.ta, L.hold, {}, {}, 'A', {}, () => ({}), () => {}, () => {}, (_sid, t) => { L.ta.value = t; }, () => {}, () => {});
      got.push([L.ta.value, L.hold.atts.map((x) => x.name)]);
    }
    check('连着两次没发出去：空框按 ↑ 先找回第二条，清空再按找回初稿和它的附件，都找回以后不再有',
      JSON.stringify([got, L.hold.failed]), JSON.stringify([[['第二条', []], ['初稿', ['demo.txt']], ['', []]], null]));
  }

  // 三轮审第 5 条 ①：长轮询每拍按会话状态重算四个控件，走 ui.html paint 里真的 canReply / syncReply。
  // 删掉 paint 里的 syncReply(el, can)，控件就停在上一拍的样子：等你选、终端断了、别的发送上着锁都不灰
  {
    const L = liveCard({ picks: [], atts: [], realPaint: true });
    const tick = (patch) => { L.card.s = { ...L.card.s, ...patch }; L.paint(); return L.disabled(); };
    const rows = [tick({ status: 'waiting' }), tick({ status: 'idle' }), tick({ channel: '' }), tick({ channel: 'tmux' })];
    L.hold.sendingPicks = 7; rows.push(tick({}));
    L.hold.sendingPicks = false; rows.push(tick({}), tick({ status: 'busy' }));
    check('长轮询每拍按会话状态重算四个控件（走 ui.html paint 里真的 canReply / syncReply）：等你选灰、选完放开、终端断了灰、接上放开、别的发送上着锁灰、解锁放开、在忙照样能写',
      JSON.stringify(rows), JSON.stringify(['1111', '0000', '1111', '0000', '1111', '0000', '0000']));
  }

  // 三轮审第 5 条 ②：普通发送还没回，接着发了一条带指认的（上了锁）；先发的那条先回来，不能放开后一条的锁。
  // send 收尾只解自己上的锁（发送序号 my）；去掉序号判断，先回的那条就把四个控件放开了。paint 也走 ui.html 里真的那几句
  {
    const L = liveCard({ picks: [], atts: [], typed: '第一条', realPaint: true });
    const a1 = await L.start();
    const plainMid = L.disabled();     // 普通发送不上锁：send 里那拍 paint 把控件放开，能接着写下一条
    L.ta.value = '第二条'; L.hold.picks = [{ q: { text: '按钮「取消」' } }];
    const a2 = await L.start();
    const lockedMid = [L.calls.length, !!L.hold.sendingPicks, L.disabled()];
    a1.call.resolve({ ok: true, delivered: true }); await a1.job;
    const afterFirst = [!!L.hold.sendingPicks, L.disabled()];
    L.paint();     // 长轮询再画一拍：锁还在就还灰着
    const afterPoll = L.disabled();
    if (a2.call !== a1.call) { a2.call.resolve({ ok: true, delivered: true }); await a2.job; }
    check('普通发送没回、后一条带指认的已上锁：先发的先回来不放开后一条的锁，长轮询一拍也不放开；后一条回来才放开',
      JSON.stringify([plainMid, lockedMid, afterFirst, afterPoll, !!L.hold.sendingPicks, L.disabled(), L.calls.map((x) => x.body.text)]),
      JSON.stringify(['0000', [2, true, '1111'], [true, '1111'], '1111', false, '0000', ['第一条', '按钮「取消」\n第二条']]));
  }
}

// ── 合车 二轮审第 6 条：⌘J 跳到收起项目里的启动卡。先展开那个项目（同点「展开」，记进 ccb_fold），卡看得见、排进可见顺序，再滚过去聚焦 ──
// go、toggleFold、setGroups、byProject、nextUpQueue、nextUp 和 paint 里算可见顺序的两句照 ui.html 真的跑；paint 其余部分只模拟「逐卡显示、排序、封面里当前卡不在顺序里就换第一张」
{
  const foldSrc = [
    grab(/^const OTHER_P = .*$/m, 'OTHER_P'),
    grab(/^const slotsAcross = .*$/m, 'slotsAcross'),
    grab(/^function go\(id, manual\) \{.*$/m, 'go'),
    grab(/^function toggleFold\(k\) \{.*$/m, 'toggleFold'),
    grab(/^function setGroups\(ids\) \{[\s\S]*?^\}/m, 'setGroups'),
    grab(/^function byProject\(ids\) \{[\s\S]*?^\}/m, 'byProject'),
    grab(/^let nextUpPending = .*$/m, 'nextUpPending'),
    grab(/^function nextUpQueue\(\) \{[\s\S]*?^\}/m, 'nextUpQueue'),
    grab(/^function nextUp\(\) \{[\s\S]*?^\}/m, 'nextUp'),
  ].join('\n');
  const orderSrc = grab(/^  if \(mode === 'flow'\) for \(const id of sorted\) if \(foldOn\.has[^\n]*$/m, 'paint 封面藏收起的') + '\n' +
    grab(/^  const next = typing && mode === 'wall' \?[^\n]*$/m, 'paint 可见顺序');
  function foldBox(initMode, initFolds) {
    const mkEl = () => {
      let scrolled = 0, focused = 0;
      const btn = { focus() { focused++; } };
      return { hidden: false, scrollIntoView() { scrolled++; }, querySelector: (sel) => (sel === '[data-ans]' ? btn : null), contains: () => false, stat: () => ({ scrolled, focused }) };
    };
    const pel = mkEl();
    const cards = new Map([
      ['p:boot', { p: { name: 'boot', project: { key: 'P', name: 'P' }, dialog: { options: ['同意', '不同意'] }, at: 1000 }, v: { k: 'ask', label: '等你选' }, el: pel }],
      ['B', { s: { sid: 'B', project: { key: 'B', name: 'B' } }, v: { k: 'busy', rank: 4 }, el: mkEl() }],
      ['C', { s: { sid: 'C', project: { key: 'C', name: 'C' } }, v: { k: 'busy', rank: 4 }, el: mkEl() }],
    ]);
    const stored = {}, toasts = [];
    const dlg = { '#detail': { open: false, close() { this.open = false; } }, '#jumpDlg': { open: false, close() {} }, '#dNext': { textContent: '', hidden: true } };
    const env = {
      cards, LANG: 'zh', T: (x) => x, ms: Date.parse, innerWidth: 1600, calm: { matches: true },
      document: { activeElement: null, querySelectorAll: () => [], body: { classList: { toggle() {} } } },
      $: (sel, r) => (r && r.querySelector ? r.querySelector(sel) : dlg[sel]),
      toast: (t) => { toasts.push(t); }, store: (k, v) => { stored[k] = v; }, layout() {}, setMode() {}, zoomCard: () => false,
    };
    const make = new Function('env', '"use strict"; const { cards, LANG, T, ms, innerWidth, calm, document, $, toast, store, layout, setMode, zoomCard } = env;\n' +
      'let mode = ' + JSON.stringify(initMode) + ', filter = "all", groupBy = "project", detailSid = null, last = {}, folds = new Set(' + JSON.stringify(initFolds) + '),\n' +
      '  foldOn = new Set(), foldList = [], jumpGroup = null, peek = null, nGroups = 0, order = [], cur = null, curAt = 0, navAt = 0;\n' +
      foldSrc + '\n' +
      'function paint() {\n  for (const [, c] of cards) c.el.hidden = false;\n  const typing = null, keep = new Set(cards.keys()), sorted = [...cards.keys()];\n  setGroups(sorted);\n' + orderSrc + '\n  order = next;\n' +
      '  if (mode === "flow") { if (jumpGroup) { const id = order.find((x) => cards.get(x).g.key === jumpGroup); if (id) cur = id; jumpGroup = null; } if (!cur || !order.includes(cur)) cur = order[0] || null; }\n}\n' +
      'paint();\nreturn { nextUp, paint, st: () => ({ order, cur, foldOn: [...foldOn], folds: [...folds], peek }) };');
    return { ...make(env), pel, stored, toasts };
  }
  // 封面：P 收起（不进轮播、卡藏着），B、C 展开
  const f = foldBox('flow', ['P']);
  const before = [f.pel.hidden, f.st().order.join(',')];
  f.nextUp();
  const s1 = f.st(), after = [f.pel.hidden, s1.order.includes('p:boot'), s1.cur, f.pel.stat(), s1.folds, f.stored.ccb_fold];
  f.paint();     // 下一拍长轮询重画：还停在这张卡上
  check('封面 ⌘J 跳到收起项目 P 里等你选的启动卡：先展开 P，卡显示、排进顺序、当前卡是它、滚过去聚焦选项，下一拍重画还在',
    JSON.stringify([before, after, [f.st().cur, f.pel.hidden], f.toasts]),
    JSON.stringify([[true, 'B,C'], [false, true, 'p:boot', { scrolled: 1, focused: 1 }, [], []], ['p:boot', false], ['开工前等你选']]));
  // 墙：P、C 都收起，⌘J 只展开目标所在的 P（同点「展开」让一格给它），C 照旧收着
  const w = foldBox('wall', ['P', 'C']);
  const wBefore = w.st().foldOn;
  w.nextUp();
  const ws = w.st();
  check('墙上 ⌘J 跳到收起项目 P 里的启动卡：只展开 P（让一格给它、记进 ccb_fold），C 照旧收着，滚过去聚焦选项',
    JSON.stringify([wBefore, ws.foldOn, ws.folds, w.stored.ccb_fold, ws.peek, w.pel.stat()]),
    JSON.stringify([['P', 'C'], ['C'], ['C'], ['C'], 'P', { scrolled: 1, focused: 1 }]));
}

// ── 合车 二轮审第 9 条：英文界面里发送失败的原因不夹中文。server.mjs 的 sendTo、/api/upload 可能回的原话逐条过 T()：
// 单独显示（还回输入框时的提示、回执上的原因）和包进「上一条没发出去：…（空框按 ↑ 可找回）」都核。'tmux：' + 工具原话这种拼的，接一句英文原话代入 ──
{
  const Ten = new Function('LANG', '"use strict";\n' + grab(/\/\* i18n:start \*\/[\s\S]*?\/\* i18n:end \*\//, 'i18n') + '\n' + grab(/^function T\(s\) \{[\s\S]*?^\}/m, 'T') + '\nreturn T;')('en');
  const srv = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const bodies = [srv.match(/^async function sendTo\([\s\S]*?^\}/m), srv.match(/if \(u\.pathname === '\/api\/upload'\) \{[\s\S]*?\n    \}/)].map((m) => (m ? m[0] : ''));
  const said = bodies.flatMap((b) => [...b.matchAll(/error: '([^']*)'(\s*\+)?/g)].map((m) => m[1] + (m[2] ? "can't find pane: ccb-demo" : '')));
  const reasons = [...new Set([...said, '总控台服务没应答', '没发出去', '附件没传上去'])];     // 后三句是界面自己补的（服务没应答、没给原因、附件没传上去）
  const cjk = /[　-〿㐀-鿿＀-￯]/;
  const known = said.length >= 10 && said.includes('这个会话已经不在了') && said.includes('它弹了一个选择框在等你选，先在卡片上选完再发') && said.includes('单个文件最大 30 MB');
  check('英文界面：服务端发送失败的原因（sendTo、/api/upload 共 ' + said.length + ' 处）单独显示时没有中文',
    JSON.stringify([known, reasons.filter((e) => cjk.test(Ten(e)))]), JSON.stringify([true, []]));
  check('英文界面：「上一条没发出去：…（空框按 ↑ 可找回）」包着这些原因时整句没有中文',
    JSON.stringify(reasons.filter((e) => cjk.test(Ten('上一条没发出去：' + e + '（空框按 ↑ 可找回）'))).map((e) => Ten('上一条没发出去：' + e + '（空框按 ↑ 可找回）'))), '[]');
}

console.log(`卡片引用 + ⌘K 群发 + 卡片发送 + 合车 界面修补：${pass} 过，${fail} 没过`);
if (fail) process.exitCode = 1;
if (!fail && wantMutants) runMutants();

// ── --mutants（12/16 三轮审第 5 条）：发送锁两处关键逻辑的改坏版，各自点名的那条检查必须变红。`node test/cite-ui.test.mjs [ui.html 的路径] --mutants`
// 原版先得全过才跑。改坏的 ui.html 从管道交给自己（/dev/stdin），不写临时文件；崩了、超时、点名那条没红都不算抓到
function runMutants() {
  const edits = [
    ['noGuard', 'if (hold.sendingPicks === my) hold.sendingPicks = false;', 'hold.sendingPicks = false;',     // send 收尾不认发送序号：先回的那次放开后一次的锁
      '普通发送没回、后一条带指认的已上锁：先发的先回来不放开后一条的锁，长轮询一拍也不放开；后一条回来才放开'],
    ['noPaint', '    syncReply(el, can);', '    // disabled for check',     // paint 每拍不再按会话状态重算四个控件
      '长轮询每拍按会话状态重算四个控件（走 ui.html paint 里真的 canReply / syncReply）：等你选灰、选完放开、终端断了灰、接上放开、别的发送上着锁灰、解锁放开、在忙照样能写'],
  ];
  const self = fileURLToPath(import.meta.url), missed = [];
  for (const [name, before, after, label] of edits) {
    if (ui.split(before).length !== 2) { missed.push(name + '（原文不是正好一处）'); console.log('FAIL 改坏版 ' + name + ' 的原文在 ui.html 里不是正好一处'); continue; }
    const r = spawnSync(process.execPath, [self, '/dev/stdin'], { input: ui.replace(before, after), encoding: 'utf8', timeout: 30000 });
    const out = String(r.stdout || ''), red = out.split('\n').filter((l) => l.startsWith('FAIL '));
    if (r.status !== 1 || !red.some((l) => l.startsWith('FAIL ' + label + '，实际 ')) || !/，[1-9]\d* 没过\s*$/.test(out)) {
      missed.push(name); console.log('FAIL 改坏版 ' + name + ' 活下来了（退出码 ' + r.status + '）' + String(r.stderr || '').split('\n').slice(0, 3).join(' / '));
    } else console.log('ok   抓到改坏版 ' + name);
    for (const l of red) console.log('       ' + l);
  }
  console.log(edits.length + ' 个改坏版，' + (missed.length ? '漏掉 ' + missed.join('、') : '全红'));
  if (missed.length) process.exitCode = 1;
}
