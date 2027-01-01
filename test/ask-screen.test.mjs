/**
 * [INPUT]: 依赖 ../suggest.mjs（或命令行给的另一份，比如改坏版）和同目录的 ask-real-screen-20261126.txt（Claude Code 2.1.332 的真选择框，tmux capture-pane -p 原样抓下来的，没改一个字）。
 * [OUTPUT]: 逐项打印 ok / FAIL，退出码 0 = 全过。带 --mutants 时改跑反向对照：造 9 个改坏的 suggest.mjs，每个都必须让本测试变红。
 * [POS]: test/ 的「选择框解析」测试（11/26 手机上选不了的修复）。纯函数，不起服务，一秒内跑完。
 *        测：真屏幕里认得出 4 行编号、说明行不当选项、对话里的编号列表不串进来、askPick 只在「第 idx+1 行正好是这一项」时给数字键、
 *        自带的两项和超过 9 项不按、不是选择框的屏幕（信任框、输入框、选完以后）一律不认。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/ask-screen.test.mjs [suggest.mjs 的路径]      node test/ask-screen.test.mjs --mutants
import path from 'node:path'; import fs from 'node:fs'; import os from 'node:os'; import { spawnSync } from 'node:child_process';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE, '../suggest.mjs'));
const REAL = path.join(HERE, 'ask-real-screen-20261126.txt');
const REAL_OWNT = path.join(HERE, 'ask-real-owntype-typed-20261126.txt'), REAL_OWNE = path.join(HERE, 'ask-real-owntype-empty-20261126.txt');
const REAL_FORM = path.join(HERE, 'ask-real-form-20261126.txt'), REAL_MULTI = path.join(HERE, 'ask-real-multi-20261126.txt'), REAL_MULTI_ON = path.join(HERE, 'ask-real-multi-checked-20261126.txt'), REAL_OWN = path.join(HERE, 'ask-real-owncursor-20261126.txt');

// ── 反向对照：每次只改坏一处规则，本测试必须变红 ──
if (process.argv.includes('--mutants')) {
  const src = fs.readFileSync(SRC, 'utf8'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-mutants-'));
  const M = {
    'no-numbering-check': ['rows.every((r, k) => r.n === k + 1 && r.label))) return null;', 'rows.every((r) => r.label))) return null;'],
    'no-cursor-check':    ['rows.filter((r) => r.cursor).length === 1 && ', ''],
    'no-min-two':         ['rows.length >= 2 && rows.filter', 'rows.length >= 1 && rows.filter'],
    'no-description-skip': ['if (l.length - l.trimStart().length > (col >= 0 ? col : 2)) continue;', ''],
    'no-border-skip':     ['if (BORDER.test(l.trim())) { if (rows.length && belowBorder < 0) belowBorder = rows.length; continue; }', ''],
    'no-column-check':    ['if (col >= 0 && c < col) break;', ''],
    'label-unchecked':    ['row.label !== want', 'false'],
    'own-allowed':        ['if (row.own || a.options.some', 'if (a.options.some'],
    'own-label-off':      ['r.own = ASK_OWN.test(r.label) || (', 'r.own = ('],
    'range-unbounded':    ['idx > 8', 'idx > 98'],
    'no-question-check':  ["if (!askSameQuestion(a.question, q)) return { ok: false, why: 'changed' };", ''],
    'no-below-border':    ['below.length > 2 || below.some((l) => BORDER.test(l.trim()))', 'below.length > 2'],
    'question-prefix-60': ["return String(screenQ).endsWith('…') ? a.length >= 150 && b.startsWith(a) : a === b;", 'return a.startsWith(b.slice(0, 60));'],
    'question-no-prefix': ["return String(screenQ).endsWith('…') ? a.length >= 150 && b.startsWith(a) : a === b;", 'return a === b;'],
    'question-short-ellipsis': ['a.length >= 150 && b.startsWith(a)', 'b.startsWith(a)'],
    'several-threshold-3': ['(head.match(/[☐☒✔✓]/g) || []).length >= 2', '(head.match(/[☐☒✔✓]/g) || []).length >= 3'],
    'no-below-check':     ['if (below.length > 2 || below.some((l) => BORDER.test(l.trim()))) return null;', ''],
    'description-break':  ['if (col >= 0 && c > col) continue;', 'if (col >= 0 && c > col) break;'],
    'no-several':         ["if (a.several) return { ok: false, why: 'several' };", ''],
    'no-multi':           ["if (a.multi) return { ok: false, why: 'multi' };", ''],
    'own-by-position-off': ['(belowBorder > 0 && k >= rows.length - belowBorder - 1)', 'false'],
    '354-head-off':       ['ASK_HEAD_354.test(q[0])', 'false'],
    '354-hint-off':       ['|to\\s+navigate\\s*·.*(?:space\\s+to\\s+toggle|enter\\s+to\\s+submit)/i', '/i'],
    '354-typing-off':     ['for (const r of rows) if (r.cursor) r.own = true;', ';'],
    'own-cursor-unchecked': [' || a.options.some((r) => r.cursor && r.own)', ''],
  };
  let bad = 0;
  for (const [name, [a, b]] of Object.entries(M)) {
    if (src.split(a).length !== 2) { console.log('FAIL ' + name + '：要替换的原文不是正好 1 处'); bad++; continue; }
    const f = path.join(dir, name + '.mjs'); fs.writeFileSync(f, src.replace(a, b));
    const r = spawnSync(process.execPath, [new URL(import.meta.url).pathname, f], { encoding: 'utf8' });
    const red = r.status !== 0; if (!red) bad++;
    console.log((red ? 'ok   ' : 'FAIL ') + name + '：' + (r.stdout.trim().split('\n').pop() || ''));
  }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(bad ? bad + ' 个改坏版没让测试变红' : '全部改坏版都让测试变红');
  process.exit(bad ? 1 : 0);
}

const { parseAskScreen, askPick: rawPick } = await import(SRC);
const askPick = (screen, idx, text, q = 'Which export format?') => rawPick(screen, idx, text, q);
let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };
const same = (got, want, name) => ok(JSON.stringify(got) === JSON.stringify(want), name, JSON.stringify(got));
const labels = (s) => (parseAskScreen(s)?.options || []).map((o) => o.label);

const real = fs.readFileSync(REAL, 'utf8');
const BORDER = '─'.repeat(140);
const HINT = 'Enter to select · ↑/↓ to navigate · Esc to cancel';
// 手搭的屏幕：和真屏幕同一个版式（标题、问题、❯ 1. 标签 + 缩进的说明、自带两项夹一条边框、提示行）
const ask = ({ above = [], title = ' ☐ Export', q = 'Which export format?', items = [['PDF', ['best for sharing']], ['Markdown', ['best for editing']]], hint = HINT, cursor = 0, own = true }) => {
  const rows = items.flatMap(([label, desc], i) => [(i === cursor ? '❯ ' : '  ') + (i + 1) + '. ' + label, ...desc.map((d) => '     ' + d)]);
  const n = items.length;
  return [...above, BORDER, title, '', q, '', ...rows, ...(own ? ['  ' + (n + 1) + '. Type something.', BORDER, '  ' + (n + 2) + '. Chat about this'] : []), '', hint, ''].join('\n');
};

console.log('真屏幕（Claude Code 2.1.332 原样抓的）');
same(labels(real), ['PDF', 'Markdown', 'Type something.', 'Chat about this'], '4 行编号都认得出，说明行不算选项');
same(parseAskScreen(real).options.map((o) => o.n), [1, 2, 3, 4], '编号 1 2 3 4');
same(parseAskScreen(real).options.map((o) => o.cursor), [true, false, false, false], '光标在第 1 项');
same(askPick(real, 1, 'Markdown'), { ok: true, key: '2' }, '点第 2 项 Markdown → 按 2');
same(askPick(real, 0, 'PDF'), { ok: true, key: '1' }, '点第 1 项 PDF → 按 1');

console.log('真屏幕：多问题表单、多选题（11/26 在真 Claude 里抓的）：认得出，但一律不按');
const rform = fs.readFileSync(REAL_FORM, 'utf8'), rmulti = fs.readFileSync(REAL_MULTI, 'utf8'), rmultiOn = fs.readFileSync(REAL_MULTI_ON, 'utf8');
same(parseAskScreen(rform).several, true, '表单的标题行 `← ☐ Format ☐ Folder ✔ Submit →` 有好几个标记');
same(parseAskScreen(real).several, false, '单个问题的标题行只有一个 ☐');
same(askPick(rform, 0, 'PDF', 'Which export format?'), { ok: false, why: 'several' }, '多问题表单：按 1 会答掉第一题再跳到下一题，不按');
same(parseAskScreen(rmulti).options.map((o) => o.label.slice(0, 8)), ['[ ] PDF', '[ ] Mark', '[ ] Type', 'Chat abo'], '多选题每一项前面有 [ ]');
same(askPick(rmulti, 0, '[ ] PDF', 'Which formats do you need?'), { ok: false, why: 'multi' }, '真多选屏幕（标题行 ☐ Formats ✔ Submit 也有两个标记）：说成多选，不说成「好几个问题」');
same(askPick(ask({ items: [['[ ] PDF', ['a']], ['[ ] Markdown', ['b']]], title: ' ☐ Format  ✔ Submit' }), 0, '[ ] PDF').why, 'multi', '多选 + 标题行两个标记：multi 在前');
same(askPick(ask({ title: ' ← ☐ Format  ✔ Submit  → ' }), 0, 'PDF').why, 'several', '标题行有两个标记（标签页）、选项没有勾选框 → 按「多问题」挡（宁可多挡）');
same(parseAskScreen(ask({ title: ' ☐ Format  ✔ Submit' })).several, true, '门槛是两个标记（不是三个）');
same(askPick(rmulti, 0, '[ ] PDF', 'Which formats do you need?').ok, false, '多选题：数字键只是勾选，不按');
same(askPick(ask({ items: [['[ ] PDF', ['a']], ['[ ] Markdown', ['b']]] }), 0, '[ ] PDF'), { ok: false, why: 'multi' }, '标题行只有一个标记、但选项前面有勾选框 → 照样按多选挡（标题行写法变了也不怕）');
same(parseAskScreen(rmultiOn).multi, true, '勾上以后（[✔]）照样认得出是多选');
same(parseAskScreen(rmulti).question, 'Which formats do you need?', '多选题的问题文字');

const rown = fs.readFileSync(REAL_OWN, 'utf8');
same(parseAskScreen(rown).options.map((o) => o.cursor), [false, false, false, true], '真屏幕：光标被挪到了第 4 项 Chat about this');
same(askPick(rown, 0, 'PDF', 'Which export format?'), { ok: false, why: 'own' }, '光标停在自带项上（实测按 2 没反应）→ 不按，免得等 3 秒报「选择框还在」');

const rownE = fs.readFileSync(REAL_OWNE, 'utf8'), rownT = fs.readFileSync(REAL_OWNT, 'utf8');
same(askPick(rownE, 0, 'PDF', 'Which export format?'), { ok: false, why: 'own' }, '真屏幕：光标在 Type something. 上（还没打字）→ 不按');
same(parseAskScreen(rownT).options.map((o) => o.label), ['PDF', 'Markdown', 'abc', 'Chat about this'], '真屏幕：光标在 Type something. 上并已打了 abc，那一行显示的是 abc');
same(parseAskScreen(rownT).options.map((o) => o.own), [false, false, true, true], '按位置认出自带的两项（abc 那一行就是 Type something.）');
same(askPick(rownT, 0, 'PDF', 'Which export format?'), { ok: false, why: 'own' }, '真屏幕：他在 Type something. 里打了半句，手机点第 1 项 → 不按（实测按 1 会变成 abc1）');
same(askPick(rownT, 2, 'abc', 'Which export format?'), { ok: false, why: 'own' }, '点到那一行本身也不按');
same(askPick(real, 0, 'PDF', 'Which export format?'), { ok: true, key: '1' }, '对照：光标在第 1 项时，真屏幕照常按');

console.log('点的和屏幕对不上就不按');
same(askPick(real, 0, 'Markdown'), { ok: false, why: 'changed' }, '点第 1 项却说是 Markdown（屏幕上第 1 行是 PDF）');
same(askPick(real, 1, 'markdown'), { ok: false, why: 'changed' }, '大小写不同也不按（文字要原样）');
same(askPick(real, 1, ''), { ok: false, why: 'changed' }, '空文字不按');
same(askPick(real, 5, 'Markdown'), { ok: false, why: 'changed' }, '屏幕上没有第 6 行');
same(askPick(real, 2, 'Type something.'), { ok: false, why: 'own' }, '自带的 Type something. 不按（手机没法在里面打字）');
same(askPick(real, 3, 'Chat about this'), { ok: false, why: 'own' }, '自带的 Chat about this 不按');
same(askPick(real, 9, 'x').why, 'range', '第 10 项：数字键只有 1–9');
same(askPick(real, -1, 'PDF').why, 'range', '负数下标');
same(askPick(real, 0.5, 'PDF').why, 'range', '小数下标');
same(askPick(real, NaN, 'PDF').why, 'range', 'NaN 下标');

console.log('版式的变化');
const nine = ask({ items: Array.from({ length: 9 }, (_, i) => ['选项' + (i + 1), ['说明' + (i + 1)]]) });
same(askPick(nine, 8, '选项9'), { ok: true, key: '9' }, '第 9 项可以按 9');
same(labels(ask({ cursor: 1 })).slice(0, 2), ['PDF', 'Markdown'], '光标在第 2 项也认');
same(labels(ask({ items: [['A', ['第一行说明', '折行的第二行说明', '再折一行']], ['B', []]] })).slice(0, 2), ['A', 'B'], '说明折成好几行、有的项没有说明');
same(labels(ask({ own: false })), ['PDF', 'Markdown'], '没有自带两项（版本换了）也认');
same(labels(ask({ above: ['⏺ 先说两件事：', '1. 第一件', '2. 第二件', '3. 第三件', ''] })), ['PDF', 'Markdown', 'Type something.', 'Chat about this'], '对话里的编号列表（在问题上面）不串进来');
same(labels(ask({ q: 'Pick one of these:\n1. alpha\n2. beta\n' })), ['PDF', 'Markdown', 'Type something.', 'Chat about this'], '问题文字里自带编号列表（缩进不同）不并进选项');
same(labels(ask({ above: ['\x1b[38;5;245m' + BORDER + '\x1b[39m'] }).replace(/ ☐/, ' \x1b[1m☐')), ['PDF', 'Markdown', 'Type something.', 'Chat about this'], '带颜色码（capture-pane -e）也认');
same(labels(real.replace('❯ 1. PDF', '❯ 1. PDF')), ['PDF', 'Markdown', 'Type something.', 'Chat about this'], '真屏幕再原样过一遍（❯ 后面是普通空格）');
same(labels(ask({ items: [['你好', ['中文说明']], ['世界', ['中文说明']]] })).slice(0, 2), ['你好', '世界'], '中文选项');
same(askPick(ask({ items: [['字'.repeat(200), ['说明']], ['B', ['说明']]] }), 0, '字'.repeat(200)).ok, true, '超长标签两边一起截断，照样对得上');

console.log('换了一道题、字一样的选项：不能替他按');
const del = ask({ q: 'Delete the old branch?', items: [['Yes', ['do it']], ['No', ['keep it']]] });
const push = ask({ q: 'Force push to main now?', items: [['Yes', ['do it']], ['No', ['keep it']]] });
same(askPick(del, 0, 'Yes', 'Delete the old branch?'), { ok: true, key: '1' }, '题目对得上 → 按');
same(askPick(push, 0, 'Yes', 'Delete the old branch?'), { ok: false, why: 'changed' }, '手机还是旧题（删旧分支），屏幕已经换成强推 → 不按');
same(askPick(del, 0, 'Yes', ''), { ok: false, why: 'changed' }, '手机没带题目 → 不按（老手机包不会走到这里）');
same(askPick(del, 0, 'Yes'), { ok: false, why: 'changed' }, '带的是别的题目（默认那道） → 不按');
same(parseAskScreen(real).question, 'Which export format?', '从真屏幕读出问题文字（标题行和第一项之间）');
same(askPick(ask({ q: 'Use foo now?' }), 0, 'PDF', 'Use `foo` now?'), { ok: true, key: '1' }, 'markdown 的反引号屏幕上渲染掉了，照样对得上');
same(askPick(ask({ q: 'A fairly long question that wraps\nonto a second line of the screen?' }), 0, 'PDF', 'A fairly long question that wraps onto a second line of the screen?'), { ok: true, key: '1' }, '折成两行的问题');
same(askPick(ask({ q: '你好，要导出哪种格式？' }), 0, 'PDF', '你好，要导出哪种格式？'), { ok: true, key: '1' }, '中文问题');

console.log('长问题（前 60 个字一样、后面不一样）：不能替他按（11/26 评审）');
const longA = 'I found two stale branches left over from last week experiment. Should I delete feature-alpha now?';
const longB = longA.replace('alpha', 'beta');
same(askPick(ask({ q: longB }), 0, 'PDF', longA), { ok: false, why: 'changed' }, '屏幕是 beta、手机还是 alpha：长问题照样不按');
same(askPick(ask({ q: longA }), 0, 'PDF', longA), { ok: true, key: '1' }, '同一道长问题 → 按');
const huge = (tail) => 'Background paragraph number one explains the situation in detail. '.repeat(8) + tail;   // 超过 400 个字，屏幕读法会截断
same(askPick(ask({ q: huge('Should I delete feature-alpha now?') }), 0, 'PDF', huge('Should I delete feature-alpha now?')), { ok: true, key: '1' }, '超过 400 字：屏幕读法截断、手机是完整的 → 按前缀对上就按');
same(askPick(ask({ q: 'Totally different opening here. ' + huge('Should I delete feature-alpha now?') }), 0, 'PDF', huge('Should I delete feature-alpha now?')), { ok: false, why: 'changed' }, '超长问题开头就不同 → 不按');
same(askPick(ask({ q: 'Continue…' }), 0, 'PDF', 'Continue with the destructive migration'), { ok: false, why: 'changed' }, '本来就以「…」结尾的短问题不当成「被截断」，不放过别的问题');

console.log('光标停在自带的输入项上：数字键会打进那个框');
same(askPick(ask({ cursor: 2, items: [['PDF', ['a']], ['Markdown', ['b']], ['Type something.', []]], own: false }), 0, 'PDF'), { ok: false, why: 'own' }, '光标在 Type something. 上，点第 1 项也不按');

console.log('不在屏幕最底下的选择框不认（对话里引用过的原文）');
const quoted = ['⏺ 上一屏它问过：', ask({}), '', '⏺ 我选了 PDF。', '', BORDER, '❯ ', BORDER].join('\n');
same(parseAskScreen(quoted), null, '提示行下面还有回复和输入框 → 不是正在弹的框');
same(askPick(quoted, 0, 'PDF'), { ok: false, why: 'gone' }, '引用的框不能按');
same(labels(ask({}) + 'esc to interrupt\n').slice(0, 2), ['PDF', 'Markdown'], '提示行下面最多两行（状态栏一类）不影响');
same(parseAskScreen(ask({ hint: HINT + '\n\n' + 'a\nb\nc' })), null, '提示行下面三行字 → 不认');
same(parseAskScreen(ask({}).trimEnd() + '\n' + BORDER), null, '提示行下面只有一条边框线（输入框的上边框）→ 不认（单独验边框这条规则，不靠「最多两行」）');

console.log('说明里自己带编号');
same(labels(ask({ items: [['A', ['  1. 先做这个', '  2. 再做这个']], ['B', ['没有']]] })).slice(0, 2), ['A', 'B'], '说明里的编号行当说明，不当选项');

console.log('不是选择框的屏幕一律不认');
same(parseAskScreen(ask({ hint: 'Enter to confirm · Esc to cancel' })), null, '提示行是 Enter to confirm（信任框、别的弹框）不认');
same(parseAskScreen(['❯ 1. Yes', '  2. No', '', 'Enter to confirm · Esc to cancel'].join('\n')), null, '权限框不认');
same(parseAskScreen(ask({ items: [['只有一项', ['说明']]], own: false })), null, '只有一行编号不认');
same(parseAskScreen(['⏺ 做完了', '', '1. foo', '2. bar', '', HINT].join('\n')), null, '提示行上面是对话里的编号列表（没有 ❯ 光标），不是选项');
same(parseAskScreen(ask({}).replace('❯ 1. PDF', '  1. PDF')), null, '没有任何一行带 ❯ 光标不认');
same(parseAskScreen(ask({}).replace('  2. Markdown', '❯ 2. Markdown')), null, '两行都带 ❯ 光标不认');
same(parseAskScreen(ask({}).replace('❯ 1. PDF', '❯ 2. PDF').replace('  2. Markdown', '  3. Markdown')), null, '编号不从 1 起不认');
same(parseAskScreen(ask({ items: [['正常', []], ['带\u{E0041}tag', []]] })), null, '有一项带 Unicode tag 字符，整屏不认');
same(parseAskScreen(['⏺ Answered Claude\'s questions:', '  ⎿  · Which export format? → Markdown', '✽ Sautéing…', BORDER, '❯ ', BORDER].join('\n')), null, '选完以后的屏幕（没有提示行）不认');
same(parseAskScreen(''), null, '空屏幕');
same(parseAskScreen(undefined), null, 'undefined');
same(askPick('', 0, 'PDF'), { ok: false, why: 'gone' }, '屏幕上没有选择框（已经在终端里选过了）');

// ── 12/22：Claude Code 2.1.354 换了版式（真屏五张，-x 110 抓的）：标题行「Ask · Color」、提示行顺序换了、自带的只剩「Type something else」、没有里面那条边框 ──
console.log('2.1.354 的真屏');
{
  const R = (k) => fs.readFileSync(path.join(HERE, 'ask-real-354-' + k + '-20261222.txt'), 'utf8');
  const a = parseAskScreen(R('single'));
  same(a && [a.question, a.options.map((r) => r.label), a.options.map((r) => r.own), a.several, a.multi], ['Which color?', ['Red', 'Blue', 'Green', 'Type something else'], [false, false, false, true], false, false], '单选：标题行「Ask · Color」不混进问题，最后一项是自带的');
  same(askPick(R('single'), 1, 'Blue', 'Which color?'), { ok: true, key: '2' }, '单选：点 Blue → 按 2（旧：问题里多了「Ask · Color」，一律拒成 changed）');
  same(askPick(R('single'), 1, 'Blue', 'Which size?'), { ok: false, why: 'changed' }, '单选：问题对不上照旧不按');
  same(askPick(R('single'), 3, 'Type something else', 'Which color?'), { ok: false, why: 'own' }, '自带的那项不按');
  const f = parseAskScreen(R('form'));
  same(f && [f.question, f.several], ['Which color?', true], '两个问题的表单认得出是表单');
  same(askPick(R('form'), 0, 'Red', 'Which color?'), { ok: false, why: 'several' }, '表单不按');
  const m = parseAskScreen(R('multi'));
  same(m && [m.question, m.multi, m.several, m.options.length], ['Which formats?', true, false, 4], '多选（提示行只有 space to toggle）认得出是多选');
  same(askPick(R('multi'), 0, '[ ] PDF', 'Which formats?'), { ok: false, why: 'multi' }, '多选不按');
  same(askPick(R('single').replace(/^\s*4\. Type something else.*$/m, ''), 2, 'Green', 'Which color?'), { ok: true, key: '3' }, '没有自带那一项 → 最后一项照样能点');
  // 12/22 审查：光标停在能打字的那一项上（提示行 enter to submit）就不按数字，不管它排第几、标题行认不认得出
  const ty = R('typed'), own1 = { ok: false, why: 'own' };
  same(askPick(ty.replace(/^(\s*)❯ 3\. abc$/m, '$1❯ 3. abc\n$1  4. Chat about this'), 0, 'Red', 'Which color?'), own1, '打字的那项后面还有一项 → 不按');
  same(askPick(ty.replace(/^.*Ask · Color.*$/m, ''), 0, 'Red', 'Which color?'), own1, '标题行没了、问题还在 → 不按');
  same(askPick(ty.replace('Ask · Color', 'Ask · ✔ Color'), 0, 'Red', 'Which color?'), own1, '标题行带 ✔ → 不按');
  for (const k of ['own', 'typed']) same(askPick(R(k), 0, 'Red', 'Which color?'), { ok: false, why: 'own' }, '光标停在自带那项上（' + k + '，提示行是 enter to submit）→ 不按，数字会打进输入框');
}

console.log(`\n${pass} ok, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
