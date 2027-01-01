/**
 * [INPUT]: 依赖 `tmux capture-pane -p -e` 给出的屏幕文本（带样式码）。不读文件，不起进程，不联网。
 * [OUTPUT]: 导出 parseSuggest(screen) → { ghost, options: [{ n, label }] } | null；promptEmpty(screen) → true | false | null（输入框是不是空的，11/20 总管保温用）
 *          GHOST_FG、hasPasted（建议句的灰是几号、框里有没有贴进去的占位块，relay.mjs 也用）
 *          parseAskScreen(screen) → { options: [{ n, label, cursor }], question, several（多问题表单）, multi（多选题）} | null（选择框 AskUserQuestion 的编号选项，11/26 手机上选择用）；askPick(screen, idx, text, q) → { ok, key } | { ok: false, why }（点的那一项、点的那道题和屏幕上此刻的第 idx+1 行、此刻的问题都对得上才给数字键）
 *          askOnScreen(screen) → { q, options } | null（记录里还没有题目时，从屏幕上读一道单选题给卡片当按钮，拿不准一律 null，12/23）；askSame(scr, view)（和记录里的是不是同一道）；askBoxKey(parsed) / askBoxSame(k1, k2)（还是不是刚才那个框）
 * [POS]: 输入框上「预判」的唯一解析器。server.mjs 隔几秒读一次空闲会话的屏幕交给它，界面只收结果。
 *        两样东西都只画在终端上，不写进对话记录，所以只能从屏幕读：
 *        · 灰字：输入框第一行 ❯ 后面的暗色字（SGR 2；Claude Code 2.1.354 起是前景色 240 号灰）。Claude Code 自己的建议，或 next-steps 类插件放进去的第 1 条完整 prompt。
 *        · 1 / 2 / 3：输入框上边框之上的 `n: 标签` 行，以 `0:` 行收尾（next-steps 类插件）。屏幕上只有标签，第 2、3 条的完整 prompt 看不到。
 *        字是模型写的，读进来先过 clean()：只留人眼看得见的字，带 Unicode tag 字符的整条拒收（它们只能用来藏指令）。
 *        识别靠结构（两条边框夹住以 ❯ 开头的行）不靠字面，所以插件换了「下一步：」这类文字也认得。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */

const ANSI = /\x1b\[[0-9;:?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const BORDER = /^[─━═]{12,}$|^[─━═]{4,} .+ [─━═]{4,}$/;     // 输入框的上下边框；带名字的边框也算
const CHIP = /^\s{1,8}([0-3]): (\S.*)$/;                      // `  1: 标签`
const NAMED = /^─{20,} \S.* ─+$/;                            // 现在的 Claude Code：上边框右端嵌着窗口名，名字后面只剩一两个 ─。只有 parseSuggest 认它；promptEmpty（保温用）照旧回 null = 不打，要不要放开另定
const CONFIRM = /enter\s+(to\s+)?(confirm|select)/i;          // 选择框的提示行：屏幕上有它，就不是普通输入框
const PROMPT = '❯';
const GHOST_MAX = 600, LABEL_MAX = 80;
const UNSEEN = /[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Cs}\p{Variation_Selector}ᅟᅠㅤﾠ]/gu;
const TAGS = /[\u{E0000}-\u{E007F}]/u;
const BLANK = /[\s ]/g;

function clean(text, max) {
  if (TAGS.test(text)) return '';
  const s = text.replace(/\s+/g, ' ').replace(UNSEEN, '').replace(/ {2,}/g, ' ').trim();
  const points = [...s];
  return points.length > max ? points.slice(0, max - 1).join('') + '…' : s;
}

// 输入框里那行建议的颜色：以前是暗色（ESC[2m），Claude Code 2.1.354 起改成前景色 240 号灰（12/23 量了 101 个窗口，58 个是这种）。
// 只认这一号：别的灰（241、244–246）是边框、提示和忙时的 ❯。
// 每个片段两个记号：dim = 暗色（promptEmpty 还是只认它，保温因此和以前一字不差）；ghost = 建议句的样子（只给 parseSuggest 认建议用）。
export const GHOST_FG = 240;
// 贴进去的一大段、图片、别的占位块在框里是「[Pasted text #1 +12 lines]」「[Image #2]」「[⧉ …]」这种字，不管什么颜色都是他的。
// 把框里各行去掉样式接起来再看：光标的反显会把它拆成几段，长的会折行，中间可能是不换行空格。建议句里真有「[… #3]」也会被当成占位块，那只是不显示，偏安全。
const BLOCK = /\[[^\]]*#\s*\d|\[\s*⧉/;
export const hasPasted = (rows) => BLOCK.test(rows.map((l) => l.replace(ANSI, '')).join('\n'));
// 一行拆成「同一种样式的片段」，只关心是不是建议句的样子。38/48/58 后面跟的颜色参数里也有 2（真彩色的 38;2;r;g;b），要跳过。
function runs(line) {
  const out = []; let faint = false, grey = false, last = 0;
  const push = (text) => out.push({ text, dim: faint, ghost: faint || grey });
  const re = /\x1b\[([0-9;:]*)m|\x1b\[[0-9;:?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
  for (let m; (m = re.exec(line)); ) {
    if (m.index > last) push(line.slice(last, m.index));
    last = re.lastIndex;
    if (m[1] === undefined) continue;
    const ps = m[1].split(/[;:]/).map(Number);
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i] || 0;
      if (p === 38 || p === 48 || p === 58) {
        if (p === 38) grey = ps[i + 1] === 5 && ps[i + 2] === GHOST_FG;
        i += ps[i + 1] === 5 ? 2 : ps[i + 1] === 2 ? 4 : 0;
      }
      else if (p === 0) faint = grey = false;
      else if (p === 22) faint = false;
      else if (p === 2) faint = true;
      else if (p === 39 || (p >= 30 && p <= 37) || (p >= 90 && p <= 97)) grey = false;
    }
  }
  if (last < line.length) push(line.slice(last));
  return out;
}

function afterPrompt(rs) {                                   // 第一行：去掉 ❯ 和它前面的东西
  const out = []; let seen = false;
  for (const r of rs) {
    let t = r.text;
    if (!seen) { const k = t.indexOf(PROMPT); if (k < 0) continue; seen = true; t = t.slice(k + 1); }
    out.push({ text: t, dim: r.dim, ghost: r.ghost });
  }
  return out;
}

// 长建议在终端里折成几行：两边只要有一边是中日韩字就直接接，否则补一个空格
const joinWrapped = (parts) => parts.reduce((a, b) => (!a ? b : /[^\x00-\x7f]$/.test(a) || /^[^\x00-\x7f]/.test(b) ? a + b : a + ' ' + b), '');

function ghostOf(top, bot, raw) {
  if (hasPasted(raw.slice(top + 1, bot))) return '';
  const parts = [];
  for (let i = top + 1; i < bot; i++) {
    const segs = i === top + 1 ? afterPrompt(runs(raw[i])) : runs(raw[i]);
    if (segs.some((s) => !s.ghost && s.text.replace(BLANK, ''))) return '';     // 有正常颜色的字 = 他自己在这个框里打的字，不是建议
    const t = segs.map((s) => s.text).join('').replace(/ /g, ' ').trim();
    if (t) parts.push(t);
  }
  const g = clean(joinWrapped(parts), GHOST_MAX);
  return /^Try "/.test(g) ? '' : g;                          // 新会话空输入框里的示例 Try "…" 也是暗色字，不是预判
}

function optionsOf(top, pl) {
  let i = top - 1, skip = 0;
  while (i >= 0 && !CHIP.test(pl[i]) && skip < 3) { i--; skip++; }   // 边框和 0 行之间可能隔着空行或右对齐的小提示
  const zero = i >= 0 ? CHIP.exec(pl[i]) : null;
  if (!zero || zero[1] !== '0') return [];
  const rows = [];
  for (i--; i >= 0; i--) {
    const m = CHIP.exec(pl[i]);
    if (!m || m[1] === '0') break;
    rows.unshift({ n: Number(m[1]), label: clean(m[2], LABEL_MAX) });
  }
  return rows.length && rows.every((r, k) => r.n === k + 1 && r.label) ? rows.slice(0, 3) : [];   // 必须是 1 2 (3)，有一条字不干净就整组不要（数字键和位置要对得上）
}

export function parseSuggest(screen) {
  const raw = String(screen || '').split('\n');
  const pl = raw.map((l) => l.replace(ANSI, '').replace(/ /g, ' ').replace(/\s+$/, ''));
  if (pl.some((l) => CONFIRM.test(l))) return null;
  let bot = -1, top = -1;
  for (let i = pl.length - 1; i >= 0 && top < 0; i--) if (BORDER.test(pl[i].trim()) || (bot >= 0 && NAMED.test(pl[i].trim()))) { if (bot < 0) bot = i; else top = i; }
  if (top < 0 || bot - top < 2 || !pl[top + 1].startsWith(PROMPT)) return null;   // 输入框 = 最下面两条边框夹住、以 ❯ 开头的那段
  const ghost = ghostOf(top, bot, raw), options = optionsOf(top, pl);
  return ghost || options.length ? { ghost, options } : null;
}

// 输入框是不是空的（11/20 总管保温用）：true = 框里只有暗色的灰字或什么都没有；false = 有正常颜色的字（他或谁在里面打了字）；
// null = 屏幕上认不出输入框（选择框、没有两条边框夹住的 ❯ 行）。认法和 parseSuggest 同一套：最下面两条边框夹住、以 ❯ 开头的那段。
// 往别人的输入框里打字之前先问它：只有 true 才打，null 落到不打。
export function promptEmpty(screen) {
  const raw = String(screen || '').split('\n');
  const pl = raw.map((l) => l.replace(ANSI, '').replace(/ /g, ' ').replace(/\s+$/, ''));
  if (pl.some((l) => CONFIRM.test(l))) return null;
  let bot = -1, top = -1;
  for (let i = pl.length - 1; i >= 0 && top < 0; i--) if (BORDER.test(pl[i].trim())) { if (bot < 0) bot = i; else top = i; }
  if (top < 0 || bot - top < 2 || !pl[top + 1].startsWith(PROMPT)) return null;
  for (let i = top + 1; i < bot; i++) {
    const segs = i === top + 1 ? afterPrompt(runs(raw[i])) : runs(raw[i]);
    if (segs.some((s) => !s.dim && s.text.replace(BLANK, '').replace(UNSEEN, ''))) return false;
  }
  return true;
}

// ───────────── 选择框（AskUserQuestion）：手机上选得了，靠这两个 ─────────────
//   ☐ Export
//
//   Which export format?
//
//   ❯ 1. PDF
//        best for sharing
//     2. Markdown
//        best for editing
//     3. Type something.
//   ─────────────────────────────
//     4. Chat about this
//
//   Enter to select · ↑/↓ to navigate · Esc to cancel
// 11/26 手机上点不了选项的根因：server.mjs 的 parseDialog 要「选项同列、连续」，而这里每项下面缀着一行更深缩进的说明，它一直回 null，
// 于是卡片上没有 dialog，手机把选项当普通文字（和 Claude Code 2.1.332 的真屏幕对过）。
// 认法：从提示行 `Enter to select` 往上走，编号行是选项（同一列），更深缩进的是说明（可折行），空行和边框跳过，碰到别的（问题、标题）就停。
// 真选择框恰有一行带 ❯（光标），对话里的编号列表没有，靠这一条分开。
// 末尾「Type something.」和边框下面的「Chat about this」是 Claude Code 自带的两项，也读出来、编号接着排；哪些是模型给的，由调用方拿文字对。
// 12/22：2.1.354 的提示行跟着光标和题型变：单选「↑/↓ to navigate · enter to select · esc to cancel」，多选「… space to toggle …」，光标停在自带那项上「… enter to submit …」（真屏 test/ask-real-354-*.txt）。
// 后两种只认同一行里还有「to navigate」的：正文里单独一句「press enter to submit」不算
const ASK_HINT = /enter\s+to\s+select|to\s+navigate\s*·.*(?:space\s+to\s+toggle|enter\s+to\s+submit)/i;
const ASK_ROW = /^(\s*)(❯?)(\s*)(\d{1,2})\.\s+(\S.*)$/;
const ASK_OWN = /^(type something( else)?\.?|chat about this)$/i;
const ASK_HEAD = /[☐☒✔✓]/;                                   // 标题行里的标记：☐ Export（多问题的表单一行里有好几个）
// 2.1.354 的标题行没有 ☐ 了：一道题「Ask · Color」，好几道「Ask  Color   Sizes   Submit」（中间是连着的空格）。只认边框底下紧挨着的那一行
const ASK_HEAD_354 = /^Ask(?: · |\s{2,})\S/;
const ASK_BOX = /^\[[ xX✓✔]?\]/;                              // 多选题每一项前面的勾选框
// 手机发来的问题和屏幕上的问题比：只留字母和数字再比（markdown 的反引号、星号、标点屏幕上会渲染掉）。
// 屏幕上读出来的问题过了 clean(…,400)：太长会被截断并带「…」，这时手机那头是完整的，只能比前缀（前缀要够长，免得一句本来就以「…」结尾的短问题放过别的问题）；
// 没截断就必须整句相等（11/26 评审：只比前 60 个字时，前 60 字一样、结尾不同的两道长题会被当成同一题）。
const askNorm = (t) => String(t || '').normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '');
const askSameQuestion = (screenQ, phoneQ) => {
  const a = askNorm(screenQ), b = askNorm(phoneQ);
  if (!a || !b) return false;
  return String(screenQ).endsWith('…') ? a.length >= 150 && b.startsWith(a) : a === b;
};
export function parseAskScreen(screen) {
  const lines = String(screen || '').replace(ANSI, '').split('\n').map((l) => l.replace(/\s+$/, ''));
  let hint = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (ASK_HINT.test(lines[i])) { hint = i; break; }
  if (hint < 0) return null;
  // 真选择框是屏幕的最后一块：提示行下面最多再有两行字、不能有边框（输入框有）。对话里引用过的选择框原文，下面还跟着回复和输入框，不算。
  const below = lines.slice(hint + 1).filter((l) => l.trim());
  if (below.length > 2 || below.some((l) => BORDER.test(l.trim()))) return null;
  const rows = []; let col = -1, top = -1, belowBorder = -1;
  for (let i = hint - 1; i >= 0; i--) {
    const l = lines[i];
    if (BORDER.test(l.trim())) { if (rows.length && belowBorder < 0) belowBorder = rows.length; continue; }   // 自带的两项被一条边框隔开：边框下面的是 Chat about this
    if (!l.trim()) continue;
    const m = ASK_ROW.exec(l);
    if (m) {
      const c = m[1].length + m[2].length + m[3].length;       // 数字所在的列：❯ 那一行和别的行要对齐
      if (col >= 0 && c > col) continue;                       // 比选项更深的缩进：上一项的说明（说明里自己带编号也算说明）
      if (col >= 0 && c < col) break;
      col = c; top = i; rows.unshift({ n: Number(m[4]), label: clean(m[5], LABEL_MAX), cursor: m[2] !== '' }); continue;
    }
    if (l.length - l.trimStart().length > (col >= 0 ? col : 2)) continue;   // 比数字更深的缩进：上一项的说明（还没见到编号行时，缩进 3 格以上的先当说明，免得末尾没有自带两项时认不出）
    break;
  }
  if (!(rows.length >= 2 && rows.filter((r) => r.cursor).length === 1 && rows.every((r, k) => r.n === k + 1 && r.label))) return null;   // 必须从 1 起连着排、恰有一行带 ❯ 光标（对话里贴着提示行的编号列表没有），有一项字不干净就整屏不认
  // 自带两项按位置认，不按字认：光标停在 Type something. 上并打了字以后，那一行显示的是他打的字（真屏幕 `❯ 3. abc`），字认不出了。
  // 位置：边框下面的 Chat about this，和紧挨在边框上面的那一行（Type something.）。没有边框（版本换了）才退回按字认。
  rows.forEach((r, k) => { r.own = ASK_OWN.test(r.label) || (belowBorder > 0 && k >= rows.length - belowBorder - 1); });
  // 标题行和问题：选项上面、标题行（☐ Export）下面的字
  const q = []; let head = '', atBorder = false;
  for (let i = top - 1, n = 0; i >= 0 && n < 30; i--, n++) {
    const l = lines[i];
    if (BORDER.test(l.trim())) { atBorder = true; break; }
    if (ASK_HEAD.test(l)) { head = l; break; }
    if (l.trim()) q.unshift(l.trim());
  }
  const v354 = !head && atBorder && q.length > 1 && ASK_HEAD_354.test(q[0]);
  const tabs = v354 && !q.shift().startsWith('Ask · ');
  if (/enter\s+to\s+submit/i.test(lines[hint])) for (const r of rows) if (r.cursor) r.own = true;   // 提示行是 enter to submit = 光标在能打字的那一项上（他打了字，那一行就是他打的字，按字认不出），不管它排第几、标题行还在不在
  return { options: rows, question: clean(q.join(' '), 400), several: tabs || (head.match(/[☐☒✔✓]/g) || []).length >= 2, multi: rows.some((r) => ASK_BOX.test(r.label)) };
}

// 手机点了第 idx 项（0 起）、文字是 text、问的是 q：屏幕上此刻是不是正好这个问题、第 idx+1 行是不是正好这一项？是，才给出要按的那个数字键。
// 两边用同一把尺子（clean）量；对不上（屏幕变了、换了一道选项字一样的新题、文字被折行截断、点的是自带的两项、超过 9 项）一律不按。
// 多问题的表单、多选题（数字键只是勾选）、光标正停在「Type something.」上（数字键会打进那个输入框，哪怕他已经打了半句）也不按：手机不给这几种按钮，这里再挡一次。
export function askPick(screen, idx, text, q) {
  const a = parseAskScreen(screen);
  if (!a) return { ok: false, why: 'gone' };
  if (!Number.isInteger(idx) || idx < 0 || idx > 8) return { ok: false, why: 'range' };
  const row = a.options.find((r) => r.n === idx + 1), want = clean(String(text || ''), LABEL_MAX);
  if (!row || !want || row.label !== want) return { ok: false, why: 'changed' };
  if (!askSameQuestion(a.question, q)) return { ok: false, why: 'changed' };
  if (a.multi) return { ok: false, why: 'multi' };         // 单题多选的标题行也有两个标记（☐ Formats ✔ Submit），先判多选，免得被说成「好几个问题的表单」
  if (a.several) return { ok: false, why: 'several' };
  if (row.own || a.options.some((r) => r.cursor && r.own)) return { ok: false, why: 'own' };
  return { ok: true, key: String(idx + 1) };
}

// ───────────── 记录里没有题目时，从屏幕上读（12/23）─────────────
// 2.1.354 / 2.1.356 真窗口实测：选择题弹着的时候，题目那一行多半还没写进对话记录，要等答完才一起落盘（12/23 走查 354 弹 17 次有 15 次没写进）。卡片只从记录里拿题目，于是只剩「去终端回答」。
// 屏幕上读的题目要给他当按钮点，读错一行就是替他选错，所以这里另写一遍、从上往下逐行认，再和 parseAskScreen（从下往上认）对一次，两遍说的不一样就不给。拿不准一律回 null，卡片照旧「去终端回答」。
// 只认 2.1.354 起的版式（真屏 test/ask-real-354-*.txt）：
//   ────────（整宽边框）
//     Ask · Color                    ← 只有一道题；好几道是「Ask  Color   Sizes   Submit」
//     Which color?                   ← 长题每行前面有一条「│ 」
//     ❯ 1. Red                       ← 数字恰在第 5 列
//          A warm, bold red          ← 说明和标签同列（第 8 列）
//       2. Blue
//       3. Type something else       ← 自带的最后一项：看得到它，才说明选项列表露全了
//     ↑/↓ to navigate · enter to select · esc to cancel
// 窗口矮的时候列表会折起来（「↓ 2. Blue」「+1 more option」「↑ 1 more line」）；多选有 [ ]；光标停在自带那项上数字键会打进输入框：都不给。
const OS_HEAD = /^ {2}Ask · \S/, OS_ROW = /^ {2}([ ❯]) (\d)\. (\S.*)$/, OS_OWN = /^Type something else\.?$/;
const OS_FOLD = /^\s*[↑↓]|^\s*\+\d+ more\b/;
const WIDE = /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;
const cells = (t) => { let n = 0; for (const c of t) n += c === '\ufe0f' ? 1 : /[\p{M}\u200b-\u200f]/u.test(c) ? 0 : WIDE.test(c) || /\p{Emoji_Presentation}/u.test(c) ? 2 : 1; return n; };   // ⚠️ 这种后面跟 FE0F 的也占两格
// 标签太长会折到下一行，下一行和说明同列，光看缩进分不开。折行的规矩是「放不下才折」：下一行开头那一段要是本来放得下，那一行就不是折下来的。
// 一段 = 到半角空格为止：Claude Code 只在半角空格处折，空格后面的整段中文放不下就整段挪下去（12/23 真屏 ask-real-354-fill-zhword-70x24），不是逐字折
// 右边多留几格；放不放得下说不准，就当分不清
function mayBeWrapped(row, next, width) {
  if (!next) return false;
  return cells(row) + 1 + cells(/^[^ ]+/.exec(next)[0]) > width - 4;
}
export function askOnScreen(screen) {
  const a = parseAskScreen(screen);
  if (!a || a.several || a.multi || !a.question) return null;
  const lines = String(screen || '').replace(ANSI, '').split('\n').map((l) => l.replace(/\s+$/, ''));
  let hint = -1, top = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (ASK_HINT.test(lines[i])) { hint = i; break; }
  if (hint < 0 || !/enter\s+to\s+select/i.test(lines[hint]) || /to\s+(toggle|submit|switch)/i.test(lines[hint])) return null;
  for (let i = hint - 1; i >= 0; i--) if (BORDER.test(lines[i].trim())) { top = i; break; }
  if (top < 0 || !/^─+$/.test(lines[top])) return null;
  const width = lines[top].length, body = lines.slice(top + 1, hint).filter((l) => l.trim());
  if (!body.length || !OS_HEAD.test(body[0]) || body.some((l) => OS_FOLD.test(l))) return null;
  const q = [], rows = []; let bar = null;
  for (let i = 1; i < body.length; i++) {
    const l = body[i], m = OS_ROW.exec(l);
    if (m) {
      if (Number(m[2]) !== rows.length + 1 || /\s{2,}|[│┃┌┐└┘├┤]/.test(m[3])) return null;   // 序号要接着排；连着的空格和竖线是并排的预览框，不是标签
      rows.push({ label: m[3], cursor: m[1] === '❯', next: null, line: l }); continue;
    }
    if (rows.length) {                                        // 选项下面的说明：和标签同列或更深
      if (!/^ {7}/.test(l)) return null;
      const r = rows[rows.length - 1]; if (r.next === null) r.next = l.trim();
      continue;
    }
    const b = /^ {2}│( |$)/.test(l);                          // 问题：要么每行都有「│」，要么一行都没有
    if (!/^ {2}\S/.test(l) || (bar !== null && bar !== b)) return null;
    if (!b && /^\s*❯?\s*\d{1,2}[.)]\s/.test(l)) return null;   // 问题里自己带编号、又没有竖线隔着：分不清从哪行起是选项
    bar = b; q.push(l.replace(/^ {2}(│ ?)?/, '').trim());
  }
  const own = rows.pop();
  if (!own || !OS_OWN.test(own.label) || own.cursor || own.next !== null) return null;
  if (rows.length < 2 || rows.length > 8 || rows.filter((r) => r.cursor).length !== 1) return null;
  if (rows.some((r) => OS_OWN.test(r.label) || mayBeWrapped(r.line, r.next, width))) return null;
  const options = rows.map((r) => r.label), text = clean(joinWrapped(q.filter(Boolean)), 2000);
  if ([...options, ...q].some((t) => /(…|\.\.\.)$/.test(t))) return null;   // 以省略号收尾：可能是画不下截掉的，看不到全文就不给
  if (new Set(options).size !== options.length || a.options.length !== rows.length + 1) return null;
  if (!options.every((o, i) => { const p = askPick(screen, i, o, text); return p.ok && p.key === String(i + 1); })) return null;   // 每个按钮照点一遍：对不上、按不了的，整题不给
  return { q: text, options };
}
// 屏幕上读的这道题，和记录里后来补写的是不是同一道（多问题、多选、计划批准都算不同）
export function askSame(scr, view) {
  const r = view && view.kind === 'ask' && view.questions.length === 1 ? view.questions[0] : null;
  return !!(scr && r && !r.multi && askSameQuestion(scr.q, r.q) && r.options.length === scr.options.length && r.options.every((o, i) => clean(String(o), LABEL_MAX) === scr.options[i]));
}
// 认「还是不是刚才那个选择框」：题目和模型给的选项。光标、自带那两项上打的字不算；窗口变宽窄会换个地方折行，所以题目去掉空白和竖线再比，选项只露出第一行时按开头比
export const askBoxKey = (a) => ['ask', askNorm(a.question) || a.question, ...a.options.filter((r) => !r.own).map((r) => r.label.replace(/\s+/g, ''))].join('\n');
export function askBoxSame(x, y) {
  const a = x.split('\n'), b = y.split('\n');
  return a.length === b.length && a.every((l, i) => i < 2 ? l === b[i] : l.startsWith(b[i]) || b[i].startsWith(l));
}
