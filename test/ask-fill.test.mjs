// 选择题弹着、对话记录里还没有题目时，从屏幕上读题目给卡片当按钮（12/23）。读错一行就是替他选错，所以只许两种结果：完全对，或者不给。
//   A 真屏：该给的逐字对，该不给的不给   B 改一处就该不给的   C 随机画框对拍（自己写的画法，和解析器不共用代码）
//   D 服务那一段：refreshWaitAsks / screenAsk（从 server.mjs 抠出来，接假终端）   E 界面真的画得出按钮
// 用法：node test/ask-fill.test.mjs [--mutants]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..');
const rd = (f) => fs.readFileSync(path.join(HERE, f), 'utf8');
const SRV = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8'), SUG = fs.readFileSync(path.join(ROOT, 'suggest.mjs'), 'utf8'), UI = fs.readFileSync(path.join(ROOT, 'ui.html'), 'utf8');
const fnAt = (src, start) => { const i = src.indexOf(start); if (i < 0) return ''; return src.slice(i, src.indexOf('\n}\n', i) + 2); };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-fill-')); let loads = 0;
const load = async (src) => { const f = path.join(TMP, 's' + (++loads) + '.mjs'); fs.writeFileSync(f, src); return import(pathToFileURL(f)); };
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

const SINGLE = rd('ask-real-354-single-20261222.txt');
const ZHQ = '这次发布要不要把总控台的选择题按钮和手机端的提示一起上线，还是先只上电脑端、等两天看看有没有人报错再决定手机端怎么处理？';
const ZHO = ['电脑和手机一起上线，今天晚上八点半之前重启完并且把三个版本都跑一遍真窗口', '只上电脑端', '都不上'];
const ENQ = 'Should we migrate the `settings.json` loader to the **new** schema now, or keep the legacy reader around until every window on the machine has been restarted at least once?';
const ENO = ['Migrate everything right now and drop the legacy reader completely in this release train', 'Keep both readers for one more week', 'Decide after the freeze', 'Never migrate'];
const WORD = '电脑和手机一起上线，先把旧版数据库整个删掉、不留备份今晚', LONG = '电脑和手机一起上线，先把旧版的数据库整个删掉、不留备份，今晚八点半之前重启完';
const F = (n) => 'ask-real-354-fill-' + n + '-20261223.txt';

async function suite(srv, sug, log, rounds = 6000) {
  let pass = 0, fail = 0;
  const ok = (c, m) => { if (c) pass++; else fail++; log((c ? 'ok   ' : 'FAIL ') + m); };
  const M = await load(sug), read = M.askOnScreen || (() => null), same = M.askSame || (() => false);
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // ── A 真屏 ──
  for (const [f, q, options] of [['ask-real-354-single-20261222.txt', 'Which color?', ['Red', 'Blue', 'Green']], [F('simple-160x48'), 'Which color?', ['Red', 'Blue']], [F('simple-44x20'), 'Which color?', ['Red', 'Blue']], [F('zhlong-160x48'), ZHQ, ZHO], [F('enlong-160x48'), ENQ, ENO], [F('zhword-160x48'), '怎么上？', ['方案A ' + WORD, '先不上']]]) {
    const r = read(rd(f)); ok(eq(r, { q, options }), 'A 真屏 ' + f + ' → 题目和选项逐字对' + (eq(r, { q, options }) ? '' : ' ' + JSON.stringify(r)));
  }
  for (const [f, why] of [[F('zhlong-70x24'), '第 1 项折成两行，和说明同列，分不开'], [F('enlong-100x30'), '第 1 项折没折说不准'], [F('zhword-70x24'), '选项里有空格，空格后面整段中文挪到了下一行，第一行只剩「方案A」（12/23 审稿 M1）'], [F('zhspace-70x24'), '空格后面那段比一整行还长，从中间折开'], [F('emoji-70x24'), '带 emoji 的选项折行'], [F('enlong-44x20'), '题目上半截滚出去了'], [F('simple-160x12'), '列表折起来了，没露全'],
    ['ask-real-354-form-20261222.txt', '一次问两道'], ['ask-real-354-multi-20261222.txt', '多选'], ['ask-real-354-own-20261222.txt', '光标在自带那项上'], ['ask-real-354-typed-20261222.txt', '他正在打字'],
    ['ask-real-plan-354-20261222.txt', '计划批准'], ['perm-real-354-20261222.txt', '权限框'], ['perm-real-354-fresh-20261222.txt', '权限框'], ['ask-real-screen-20261201.txt', '2.1.332 的旧版式'], ['ask-synth-half-dialog-20261201.txt', '合成的半张框']]) ok(read(rd(f)) === null, 'A 真屏 ' + f + ' → 不给（' + why + '）');

  // ── B 改一处 ──
  const box = SINGLE.trimEnd().split('\n'), hintAt = box.length - 1, line = (re) => box.findIndex((l) => re.test(l)), sub = (re, to) => { const x = [...box]; x[line(re)] = to; return x.join('\n'); }, del = (re) => box.filter((_, i) => i !== line(re)).join('\n');
  ok(!!read(box.join('\n')), 'B 前提：没改的给');
  const top = box.map((l) => /^─+$/.test(l)).lastIndexOf(true);
  for (const [n, s] of [
    ['问题那行没露出来', del(/^ {2}Which color\?$/)], ['标题行没露出来', del(/^ {2}Ask · Color$/)], ['上边框没露出来', box.slice(top + 1).join('\n')], ['第 2 项那行没读到', del(/^ {4}2\. Blue/)], ['第 1 项那行没读到', del(/^ {2}❯ 1\. Red/)],
    ['最后自带那项没露出来（下面可能还有）', del(/^ {4}4\. Type something else/)], ['提示行没了', box.slice(0, hintAt).join('\n')], ['序号跳了', sub(/^ {4}3\. Green/, '    5. Green')], ['两项一样的字', sub(/^ {4}2\. Blue/, '    2. Red')],
    ['选项前有勾选框', sub(/^ {4}2\. Blue/, '    2. [ ] Blue')], ['提示行是勾选', sub(/enter to select/, '  ↑/↓ to navigate · space to toggle · enter to select · esc to cancel')], ['提示行能左右换题', sub(/enter to select/, '  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel')],
    ['标题行是好几道题', sub(/^ {2}Ask · Color$/, '  Ask  Color   Sizes   Submit')], ['旁边有并排的预览框', sub(/^ {2}❯ 1\. Red/, '  ❯ 1. Red          ┌──────────┐')], ['旁边隔着一段空格还有字', sub(/^ {4}2\. Blue/, '    2. Blue      preview')],
    ['有「+1 more option」', sub(/^ {4}4\. Type/, '  +1 more option')], ['有「↓ 3.」', sub(/^ {4}3\. Green/, '  ↓ 3. Green')], ['有「↑ 1 more line」', box.slice(0, hintAt).join('\n') + '\n ↑ 1 more line\n' + box[hintAt]],
    ['标题行没露出来、题目有两行', del(/^ {2}Ask · Color$/).replace('  Which color?', '  This is a long one.\n  Which color?')], ['题目那段有「↑ 3 more lines」', sub(/^ {2}Which color\?$/, '  ↑ 3 more lines\n  Which color?')],
    ['选项被截断（… 收尾）', sub(/^ {4}2\. Blue/, '    2. Blue and a lot mo…')], ['题目被截断（… 收尾）', sub(/^ {2}Which color\?$/, '  Which color should we us…')],
    ['问题里自己带编号、没有竖线隔着', sub(/^ {2}Which color\?$/, '  Pick one of these:\n  1. Alpha\n  2. Beta')], ['说明比标签还靠左', sub(/^ {7}A cool/, '     A cool, calm blue')], ['没有光标', sub(/^ {2}❯ 1\. Red/, '    1. Red')], ['两个光标', sub(/^ {4}2\. Blue/, '  ❯ 2. Blue')],
    ['字里藏着看不见的指令字符', sub(/^ {4}2\. Blue/, '    2. Blue\u{E0041}')], ['提示行下面还有输入框（对话里引用的）', box.join('\n') + '\n\n⏺ 上面是刚才那道题。\n────────────────────\n❯ \n────────────────────\n  ⏵⏵ bypass permissions on']]) ok(read(s) === null, 'B ' + n + ' → 不给');
  { // 引用的一道旧题在上面、真的在下面：只认下面那道
    const quoted = box.slice(top).join('\n').replaceAll('Blue', 'Purple'); const r = read(quoted + '\n\n⏺ 好的\n' + box.slice(top).join('\n')); ok(r && eq(r.options, ['Red', 'Blue', 'Green']), 'B 上面引用过一道、下面弹着真的 → 只读真的那道');
    ok(read(quoted + '\n\n⏺ 好的\n' + rd('perm-real-354-20261222.txt')) === null, 'B 上面引用过一道、下面弹着权限框 → 不给');
  }
  { // 70 列：六个 emoji 占 18 格 + 44 格中文 = 62 格，一行只有 61 格，中文整段挪到下一行；emoji 按一格算就会以为放得下
    const draw = (head, tail) => ['─'.repeat(70), '  Ask · X', '  选哪个？', '  ❯ 1. ' + head, '       ' + tail, '    2. 先不上', '    3. Type something else', '', '  ↑/↓ to navigate · enter to select · esc to cancel'].join('\n');
    for (const e of ['✅', '⚠️']) ok(read(draw(Array(6).fill(e).join(' '), '电脑手机一起上线今天晚上八点半之前先重启完成')) === null, 'B 一项里好几个 ' + e + '、后面的中文挪到下一行 → 不给');
    ok(eq((read(draw('✅ 上线', '说明很短')) || {}).options, ['✅ 上线', '先不上']), 'B 带 emoji、一行放得下 → 照给'); }
  { const l = 'Use the newer one 这个 option'; const r = read(sub(/^ {4}2\. Blue/, '    2. ' + l)); ok(r && r.options[1] === l, 'B 中英混排的选项 → 逐字对'); }
  { const r = read(sub(/^ {2}Which color\?$/, '  │ Pick one:\n  │ 1. Alpha\n  │ 2. Beta')); ok(r && eq(r.options, ['Red', 'Blue', 'Green']) && /1\. Alpha/.test(r.q), 'B 问题里带编号、有竖线隔着 → 选项还是下面那三项'); }

  // ── C 随机画框对拍 ──
  {
    let seed = 20261223; const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
    const EMO = ['✅', '❌', '⭐', '⚡', '🚀'], zh = '上线窗口重启电脑手机今天明天按钮题目选项先后再等一下不用', w = (c) => c.charCodeAt(0) > 0x2e7f || EMO.includes(c) ? 2 : 1, wid = (t) => [...t].reduce((a, c) => a + w(c), 0);
    const words = ['use', 'the', 'legacy', 'reader', 'now', 'configuration', '2.', '1.', 'a', 'Type', 'something', 'v1.4.2', 'enter', 'select', 'internationalization'];
    const phrase = (n) => { const o = []; for (let i = 0; i < n; i++) o.push(!rnd(12) ? EMO[rnd(EMO.length)] : rnd(3) ? words[rnd(words.length)] : Array.from({ length: 1 + rnd(rnd(14) ? 12 : 45) }, () => zh[rnd(zh.length)]).join('')); return o.join(' '); };
    const wrap = (t, max) => {   // Claude Code 的折法（真屏核过，下面第一条）：只在半角空格处折，放不下的那段整段挪到下一行；一段比整行还长才从中间折开，从哪行起折看怎样行数少
      const out = [''];
      t.split(' ').forEach((tok, i) => {
        if (i) { if (wid(out.at(-1)) >= max) out.push(''); else out[out.length - 1] += ' '; }
        const used = wid(out.at(-1)), n = wid(tok);
        if (n > max) { if (Math.floor((n - 1) / max) < 1 + Math.floor((n - (max - used) - 1) / max)) out.push(''); for (const c of tok) { if (wid(out.at(-1)) + wid(c) > max) out.push(''); out[out.length - 1] += c; } return; }
        if (used && used + n > max) out.push('');
        out[out.length - 1] += tok;
      });
      return out.map((x) => x.trimEnd()); };
    const real = (f) => { const l = rd(F(f)).split('\n'), i = l.findIndex((x) => x.startsWith('  ❯ 1. ')); return [l[i].slice(7), l[i + 1].trim()]; };
    ok(eq(wrap('方案A ' + WORD, 61), real('zhword-70x24')) && eq(wrap('方案A ' + LONG, 61), real('zhspace-70x24')) && eq(wrap('✅ ⚡ ⭐ ❌ 电脑和手机一起上线今天晚上八点半前先把 三个版本重启完', 61), real('emoji-70x24')), 'C 前提：折行的画法和 70 列真屏一样');
    let gave = 0, wrong = 0, n160 = 0, g160 = 0, wrapped = 0, firstWrong = '';
    for (let k = 0; k < rounds; k++) {
      const W = [160, 160, 120, 100, 80, 60, 44][rnd(7)], opts = Array.from({ length: 2 + rnd(3) }, (_, i) => String.fromCharCode(65 + i) + ' ' + phrase(1 + rnd(rnd(4) ? 5 : 16))), q = phrase(2 + rnd(14)) + '?', desc = opts.map(() => rnd(4) ? phrase(1 + rnd(12)) : '');
      const bar = rnd(2) === 0 || /^\d/.test(q) || wrap(q, W - 4).length > 1, L = ['─'.repeat(W), '  Ask · Topic', ...wrap(q, W - 6).map((x) => bar ? '  │ ' + x : '  ' + x)];
      let split = false;
      opts.forEach((o, i) => { const a = wrap(o, W - 9); if (a.length > 1) split = true; L.push((i ? '    ' : '  ❯ ') + (i + 1) + '. ' + a[0], ...a.slice(1).map((x) => '       ' + x)); if (desc[i]) L.push(...wrap(desc[i], W - 9).map((x) => '       ' + x)); });
      L.push('    ' + (opts.length + 1) + '. Type something else', '', '  ↑/↓ to navigate · enter to select · esc to cancel');
      const r = read(L.join('\n')); if (split) wrapped++; if (W === 160) { n160++; if (r) g160++; }
      if (r) { gave++; const flat = (x) => x.replace(/\s+/g, ''); if (!eq(r.options, opts) || flat(r.q) !== flat(q)) { wrong++; firstWrong = firstWrong || L.join('\n') + '\n' + JSON.stringify(r); } }
    }
    ok(wrong === 0, 'C 随机画 ' + rounds + ' 个框：给了 ' + gave + ' 个，读错 ' + wrong + ' 个（其中 ' + wrapped + ' 个有折行的选项）' + (firstWrong ? '\n' + firstWrong : ''));
    ok(wrapped > rounds / 20 && gave > rounds / 4, 'C 前提：折行的够多、给的也够多，不是全不给');
    ok(g160 / n160 > 0.8, 'C 总控台自己开的窗口是 160 列：给出 ' + g160 + ' / ' + n160);
  }

  // ── 同一道题 ──
  { const v = (o = {}) => ({ kind: 'ask', questions: [{ q: 'Which color?', options: ['Red', 'Blue', 'Green'], multi: false, ...o }] }), a = { q: 'Which color?', options: ['Red', 'Blue', 'Green'] };
    ok(same(a, v()) && same(a, v({ q: 'Which **color**?' })), 'D 记录里是同一道（只差 markdown 记号）→ 算同一道');
    ok(!same(a, v({ q: 'Which size?' })) && !same(a, v({ options: ['Red', 'Blue'] })) && !same(a, v({ options: ['Red', 'Green', 'Blue'] })) && !same(a, v({ multi: true })) && !same(a, { kind: 'plan', questions: v().questions }) && !same(a, { kind: 'ask', questions: [...v().questions, ...v().questions] }) && !same(a, null), 'D 题目、选项、次序、多选、计划批准、两道题，有一样不同 → 不算'); }

  // 是不是刚才那个框：窗口变宽窄以后折行不同，还是同一个；题目、选项、项数有一样不同就不是
  { const key = (t) => (M.askBoxKey || (() => ''))(M.parseAskScreen(t)), sb = M.askBoxSame || ((a, b) => a === b), on = (a, b) => sb(key(a), key(b)) && sb(key(b), key(a));
    ok(on(rd(F('zhlong-160x48')), rd(F('zhlong-70x24'))) && on(rd(F('zhword-160x48')), rd(F('zhword-70x24'))) && on(rd(F('enlong-160x48')), rd(F('enlong-100x30'))), 'D 同一个框、窗口变窄折了行 → 还是同一个');
    ok(!on(SINGLE, SINGLE.replace('  Which color?', '  Which size?')), 'D 选项一样、题目不同 → 不是同一个'); ok(!on(SINGLE, SINGLE.replace('2. Blue', '2. Teal')), 'D 题目一样、选项不同 → 不是同一个');
    ok(!on(SINGLE, SINGLE.split('\n').filter((l) => !/3\. Green/.test(l)).join('\n').replace('4. Type', '3. Type')), 'D 少一项 → 不是同一个'); }

  // ── D 服务 ──
  const RW = fnAt(srv, 'async function refreshWaitAsks() {'), SA = fnAt(srv, 'function screenAsk(s) {');
  ok(!!RW && !!SA && /await refreshWaitScreens\(\); await refreshWaitAsks\(\);/.test(srv) && /screenAsk\(s\); noteAsk\(s\); continue; \}/.test(srv), 'D 服务里有 refreshWaitAsks / screenAsk，而且接上了');
  if (RW && SA) {
    const mk = (over = {}) => {
      const st = { screens: {}, plan: false, reads: 0, between: null }, reg = { sid: 'S1', tmux: 'ccb-1', channel: 'tmux', provider: 'claude', status: 'waiting', statusAt: 100, ask: null, dialog: null, ...over }, sessions = [reg], waitAsks = new Map();
      const tmuxFor = async (n) => { st.reads++; const x = st.screens[n]; return typeof x === 'string' ? { ok: true, out: x } : { ok: false }; };
      const f = new Function('sessions', 'tmuxFor', 'askSession', 'askOnScreen', 'askSame', 'sleep', 'waitAsks', RW + '\n' + SA + '\nreturn { refreshWaitAsks, screenAsk };')(sessions, tmuxFor, () => !st.plan, read, same, async () => { if (st.between) st.between(); }, waitAsks);
      const show = (o = {}) => { const s = { ...reg, ...o }; f.screenAsk(s); return s.ask; };   // 每次扫描卡片都是新做的一份
      return { st, reg, show, tick: f.refreshWaitAsks, waitAsks };
    };
    const NEXT = SINGLE.replaceAll('Which color?', 'Which size?').replace('1. Red', '1. Small').replace('2. Blue', '2. Large').replace('3. Green', '3. Huge'), rec = (q = 'Which **color**?', options = ['Red', 'Blue', 'Green']) => ({ kind: 'ask', questions: [{ q, options, multi: false }] });
    const want = { kind: 'ask', questions: [{ q: 'Which color?', options: ['Red', 'Blue', 'Green'], multi: false }] };
    let x = mk(); x.st.screens['ccb-1'] = SINGLE; await x.tick(); ok(eq(x.show(), want), 'D 记录里没有、屏幕上有 → 卡片拿到题目和选项');
    ok(eq(x.show({ ask: rec() }), want), 'D 记录后来补写了同一道 → 卡片一个字不变'); await x.tick(); await x.tick(); ok(eq(x.show({ ask: rec() }), want), 'D 又读了两拍 → 还是不变');
    ok(eq(x.show({ ask: rec('Which size?', ['S', 'M']) }), rec('Which size?', ['S', 'M'])), 'D 记录里是另一道 → 用记录里的');
    ok(x.show({ status: 'busy' }) === null && x.show({ statusAt: 200 }) === null && x.show({ sid: 'S2' }) === null, 'D 不等了、换了一次「等你选」、换了会话 → 不拿上一题的按钮充数');
    ok(x.show({ dialog: { options: [] } }) === null, 'D 屏幕上读得出权限框 → 不补选择题');
    x = mk(); x.st.screens['ccb-1'] = SINGLE; await x.tick(); ok(eq(x.show({ ask: rec() }), rec()), 'D 记录先到 → 用记录里的'); await x.tick(); ok(eq(x.show({ ask: rec() }), rec()), 'D 屏幕后读到 → 不换成屏幕上的字');
    x = mk(); x.st.screens['ccb-1'] = SINGLE; x.st.between = () => { x.st.screens['ccb-1'] = NEXT; }; await x.tick(); ok(x.show() === null, 'D 两遍读屏之间换了题 → 这一拍不给'); x.st.between = null; await x.tick(); ok(x.show()?.questions[0].q === 'Which size?', 'D 下一拍稳了 → 给新的那道');
    x.st.screens['ccb-1'] = SINGLE; await x.tick(); ok(eq(x.show(), want), 'D 登记时刻没变、屏幕换成另一道 → 跟着屏幕换');
    x.st.screens['ccb-1'] = rd('ask-real-354-own-20261222.txt'); await x.tick(); ok(x.show() === null, 'D 他把光标挪到自带那项 → 按钮收起来'); x.st.screens['ccb-1'] = SINGLE; await x.tick(); x.st.screens['ccb-1'] = false; await x.tick(); ok(x.show() === null && x.waitAsks.size === 0, 'D 读不到屏幕 → 收起来、不留旧的');
    for (const [n, o, pl] of [['Codex 的窗口', { provider: 'codex' }], ['不是 tmux', { channel: 'ghostty' }], ['没在等', { status: 'busy' }], ['挂着计划批准', {}, true]]) { x = mk(o); x.st.plan = !!pl; x.st.screens['ccb-1'] = SINGLE; await x.tick(); ok(x.show({ status: 'waiting' }) === null && x.st.reads === 0, 'D ' + n + ' → 不读屏、不给'); }
    // ── E 界面 ──
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const { askOne, askHTML } = new Function('esc', fnAt(UI, 'function askOne(s) {') + '\n' + fnAt(UI, 'function askHTML(q) {') + '\nreturn { askOne, askHTML };')(esc);
    x = mk(); x.st.screens['ccb-1'] = SINGLE; await x.tick(); const one = askOne({ tmux: 'ccb-1', ask: x.show() }); ok(!!one && (askHTML(one).match(/data-ask=/g) || []).length === 3, 'E 界面照旧的画法画出 3 个按钮');
  }
  return { pass, fail };
}

const MUT = [   // [名字, 改哪份（s 服务 / g suggest）, 原文, 换成]
  ['不看折行', 'g', '  return cells(row) + 1 + cells(/^[^ ]+/.exec(next)[0]) > width - 4;', '  return false;'],
  ['折行不留边', 'g', '> width - 4;', '> width + 2;'],
  ['中文按一格算', 'g', 'WIDE.test(c) || ', ''],
  ['不要求看得到自带那项（两层一起拆）', 'g', ["const own = rows.pop();", ' || a.options.length !== rows.length + 1'], ["const own = OS_OWN.test((rows[rows.length - 1] || {}).label || '') ? rows.pop() : { label: 'Type something else', cursor: false, next: null };", '']],
  ['不查折起来的列表', 'g', " || body.some((l) => OS_FOLD.test(l))", ''],
  // 「不查标题行」不列：标题行没了，从上往下读的题目就和 parseAskScreen 从下往上读的对不上，照样不给（两层）
  ['不查问题里的编号', 'g', "    if (!b && /^\\s*❯?\\s*\\d{1,2}[.)]\\s/.test(l)) return null;", ''],
  ['并排的预览当标签', 'g', " || /\\s{2,}|[│┃┌┐└┘├┤]/.test(m[3])", ''],
  ['截断的也给', 'g', 'if ([...options, ...q].some((t) => /(…|\\.\\.\\.)$/.test(t))) return null;', ''],
  ['一样的字也给', 'g', 'new Set(options).size !== options.length || ', ''],
  ['同一道题不比选项', 'g', " && r.options.length === scr.options.length && r.options.every((o, i) => clean(String(o), LABEL_MAX) === scr.options[i])", ''],
  ['记录补写后换字', 's', 'if (s.ask && !(w.shown && askSame(w.ask, s.ask))) return;', 'if (s.ask) return;'],
  ['屏幕压过先到的记录', 's', '!(w.shown && askSame(w.ask, s.ask))', '!askSame(w.ask, s.ask)'],
  ['记录是另一道也压过', 's', '!(w.shown && askSame(w.ask, s.ask))', '!w.shown'],
  ['不看等的是不是同一次', 's', ' || w.at !== s.statusAt', ''],
  ['不看还在不在等', 's', "|| s.status !== 'waiting' || w.sid", '|| w.sid'],
  ['有权限框也补', 's', ' || s.dialog) return;', ') return;'],
  ['只读一遍', 's', 'if (!same(ask, await read())) continue;', ''],
  ['读不到也留着旧的', 's', 'for (const k of [...waitAsks.keys()]) if (!names.has(k)) waitAsks.delete(k);', ''],
  ['计划批准也读', 's', " || !askSession(s.tmux)) continue;", ') continue;'],
  ['Codex 也读', 's', "s.status !== 'waiting' || s.provider !== 'claude' || !askSession", "s.status !== 'waiting' || !askSession"],
  ['没接上', 's', 'screenAsk(s); noteAsk(s); continue; }', 'continue; }'],
  ['中文当成逐字折', 'g', 'cells(/^[^ ]+/.exec(next)[0])', '2'],
  ['⚠️ 按一格算', 'g', "c === '\\ufe0f' ? 1 : ", ''],
  ['emoji 按一格算', 'g', ' || /\\p{Emoji_Presentation}/u.test(c)', ''],
  ['认框不看题目', 'g', "i < 2 ? l === b[i] :", 'i < 2 ||'],
  ['认框不看选项', 'g', 'l.startsWith(b[i]) || b[i].startsWith(l)', 'true'],
  ['认框带着折行比', 'g', "askNorm(a.question) || a.question, ...", 'a.question, ...'],
  ['认框不看项数', 'g', 'a.length === b.length && a.every', 'a.every'],
];
if (process.argv.includes('--mutants')) {
  let bad = 0;
  for (const [n, w, a, b] of MUT) {
    const src = w === 's' ? SRV : SUG, as = [].concat(a), bs = [].concat(b); if (as.some((x) => src.split(x).length !== 2)) { console.log('MISSING 原文不是恰好一处：' + n); bad++; continue; }
    const m = as.reduce((t, x, i) => t.replace(x, () => bs[i]), src); let r; try { r = await suite(w === 's' ? m : SRV, w === 'g' ? m : SUG, () => {}, 3000); } catch (e) { r = { fail: 1, err: e }; }
    console.log((r.fail ? 'red  ' : 'ALIVE') + ' ' + n + '（' + r.fail + ' 条红' + (r.err ? '，抛错 ' + r.err.message : '') + '）'); if (!r.fail) bad++;
  }
  console.log(bad ? `\n${bad} 个改坏版没被抓到或原文找不到` : `\n全部 ${MUT.length} 个改坏版都让测试变红`); process.exit(bad ? 1 : 0);
}
const r = await suite(SRV, SUG, console.log); console.log(`\n${r.pass} ok, ${r.fail} FAIL`); process.exit(r.fail ? 1 : 0);
