/**
 * [INPUT]: 读 ui.html（可用第一个参数替换）、remote-gaps.json 和 remote.mjs 的 allowed。
 * [OUTPUT]: 未登记、失效、重复、定位不唯一都报 FAIL，带原行号。
 * [POS]: 测远程网页的功能缺口。按语句检查，行号只用于报错。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 *
 * 规则：跳过注释和字符串。取条件含 !K 的 if 的真分支（单句或多行块），
 * 以及行内短路、三元和直接赋值。认隐藏、禁用、移除、提示拒用和直接返回。
 * 不算配对跳转、401、显示额外入口、换实现照给功能、列宽 Map 的 K.get。
 * 另对 api('固定路径') 的 GET 查准入表。配对管理只在本机有入口，排除。
 * match 是原文，重复行可连同相邻行取。必须唯一，且仍指向判成缺口的那一行。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { allowed } from '../remote.mjs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const remote = /(?<!!)!\s*K\b(?!\s*\.)/;
// 遮住注释、字符串、模板和正则字面量的内容，保留原来的下标和换行。此处不执行待测脚本。
// 正则字面量要单独认：ui.html 里有带反引号的正则（如 /^\s*`?─{2,}`?\s*$/），当成模板开头会一路遮到下一个反引号，
// 中间几百行的 if (!K) 就扫不到了（12/20 Opus 审 1）。「/ 是正则还是除号」按前一个有效字符判：运算符、括号、逗号、分号、行首或 return 这类关键字之后是正则。
const REGEX_AFTER = new Set('(,=:[!&|?{};+-*%~^<>'.split(''));   // > 管箭头函数 (s) => /…/（12/20 Opus 复核）
const REGEX_KW = /\b(?:return|typeof|case|in|of|delete|void|throw|new|else|do|instanceof|yield|await)\s*$/;
// 整份 HTML 只扫 <script> 里面（12/20 Droid·GPT 审 1）：HTML 正文和注释里的反引号、撇号不是 JS，当成字面量会遮掉后面的脚本。没有 <script> 的（自测片段）整份当脚本。
function mask(s) {
  const out = s.split(''), blank = (a, b) => { for (let j = a; j < b; j++) if (out[j] !== '\n') out[j] = ' '; };
  if (/<script\b/i.test(s)) {
    let from = 0;
    for (const m of s.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
      const a = m.index + m[0].indexOf('>') + 1, b = a + m[1].length;
      blank(from, a); maskJs(s, out, blank, a, b); from = b;
    }
    blank(from, s.length);
  } else maskJs(s, out, blank, 0, s.length);
  return out.join('');
}
function maskJs(s, out, blank, i, stop) {
  let prev = '', prev2 = '';                                     // prev：上一个不是空白的有效字符（注释和字面量不算）；prev2 是它前面那个，认后缀 ++ / --
  while (i < stop) {
    const c = s[i], d = s[i + 1];
    if (c === '/' && d === '/') { const e = s.indexOf('\n', i); const t = e < 0 || e > stop ? stop : e; blank(i, t); i = t; continue; }
    if (c === '/' && d === '*') { const e = s.indexOf('*/', i + 2); const t = e < 0 || e + 2 > stop ? stop : e + 2; blank(i, t); i = t; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1; while (j < stop && s[j] !== c && s[j] !== '\n') j += s[j] === '\\' ? 2 : 1;
      blank(i, Math.min(j + 1, stop)); i = j + 1; prev2 = prev = 'a'; continue;
    }
    if (c === '`') {
      let j = i + 1; while (j < stop && s[j] !== '`') j += s[j] === '\\' ? 2 : 1;
      blank(i, Math.min(j + 1, stop)); i = j + 1; prev2 = prev = 'a'; continue;
    }
    const postfix = (prev === '+' || prev === '-') && prev2 === prev;   // n++ / 2 是除号
    if (c === '/' && !postfix && (prev === '' || REGEX_AFTER.has(prev) || REGEX_KW.test(s.slice(Math.max(0, i - 12), i)))) {
      let j = i + 1, cls = false, ok = false;
      for (; j < stop && s[j] !== '\n'; j++) {
        if (s[j] === '\\') { j++; continue; }
        if (s[j] === '[') cls = true; else if (s[j] === ']') cls = false;
        else if (s[j] === '/' && !cls) { ok = true; break; }
      }
      if (ok) { j++; while (/[a-z]/i.test(s[j] || '')) j++; blank(i, j); i = j; prev2 = prev = 'a'; continue; }
    }
    if (!/\s/.test(c)) { prev2 = prev; prev = c; }
    i++;
  }
}
function end(code, start, left, right) {
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    if (code[i] === left) depth++;
    if (code[i] === right && --depth === 0) return i;
  }
  return code.length;
}
function refuses(body) {
  const code = mask(body);
  if (/\.(hidden|disabled)\s*=\s*(true\b|1\b|!(?!=))|(?<!classList)\.remove\s*\(/.test(code)) return true;
  if (/^\s*\{?\s*return\s*(?:;|$|false\b|null\b|toast\s*\()/.test(code)) return true;
  if (/\btoast\s*\(/.test(code) && (/\breturn\b/.test(code) || /不能|不了|无法|不给|不支持|仅限|不可用|unavailable|not supported/i.test(body))) return true;
  if (/\.style\b|\.set(?:Property|Attribute)\b|\.classList\b/.test(code) &&
      /display\s*[:=,]\s*['"]?none|visibility\s*[:=,]\s*['"]?hidden|['"](?:hidden|disabled|hide|none)['"]/.test(body)) return true;
  return false;
}

function gaps(src) {
  const lines = src.split('\n'), code = mask(src), found = new Map(), conditions = new Set();
  const line = (i) => src.slice(0, i).split('\n').length;
  for (const m of code.matchAll(/\bif\s*\(/g)) {
    const start = m.index + m[0].length - 1, close = end(code, start, '(', ')');
    const cond = code.slice(start + 1, close), at = cond.search(remote);
    if (at < 0) continue;
    const n = line(start + 1 + at);
    conditions.add(n);
    const b = close + 1 + code.slice(close + 1).search(/\S/);
    const stop = code[b] === '{' ? end(code, b, '{', '}') : b + code.slice(b).search(/[;\n]|$/);
    const body = src.slice(b, stop);
    if (/location\.replace\s*\(\s*['"]\/pair/.test(body)) continue;
    if (refuses(body)) found.set(n, '远程隐藏或拒用');
  }
  for (const [i, row] of code.split('\n').entries()) {
    if (!conditions.has(i + 1) && remote.test(row) && refuses(lines[i])) found.set(i + 1, '远程隐藏或拒用');
    // api 的第二个参数是 POST 正文。null 表示只读但要同时取状态码。
    for (const m of row.matchAll(/\bapi\s*\(/g)) {
      const call = lines[i].slice(m.index);
      const path = call.match(/^api\s*\(\s*['"](\/api\/[\w/-]+)(?=[?'"#])/u)?.[1];
      if (!path || path === '/api/remote/devices') continue;
      const open = row.indexOf('(', m.index), args = row.slice(open + 1, end(row, open, '(', ')'));
      if (args.includes(',') && !/,\s*null\b/.test(args)) continue;
      if (!allowed('GET', path)) found.set(i + 1, '远程未放行 GET ' + path);
    }
  }
  return found;
}

function lint(src, table) {
  const found = gaps(src), lines = src.split('\n'), ids = new Set(), errors = [];
  for (const entry of table) {
    const { id, match } = entry;
    if (['id', 'match', 'what', 'why', 'due'].some((key) => typeof entry[key] !== 'string' || !entry[key].trim()) || ids.has(id)) {
      errors.push('登记字段缺失或 id 重复 ' + id); continue;
    }
    ids.add(id);
    const at = src.indexOf(match);
    if (at < 0 || src.lastIndexOf(match) !== at) { errors.push(id + ' 原文不存在或不唯一'); continue; }
    const n = src.slice(0, at + match.length).split('\n').length;
    if (!found.delete(n)) errors.push(id + ' 第 ' + n + ' 行已不是缺口或登记重复');
  }
  for (const [n, why] of found) errors.push('ui.html:' + n + ' 未登记（' + why + '） ' + lines[n - 1].trim().split('   //')[0]);
  return errors;
}

const sample = "if (!K) x.style.display='none'";
const row = { id: 'new', match: sample, what: '隐藏入口', why: '自测', due: '未排' };
assert.match(lint(sample, []).join(''), /未登记/);
assert.deepEqual(lint(sample, [row]), []);
assert.equal(lint('// ' + sample, [row]).length, 1);
assert.equal(lint("if (!K) {\n  x.hidden = true;\n}", []).length, 1);
assert.equal(lint("if (!K) return;", []).length, 1);
assert.equal(lint("if (!K) { toast('还不能打开'); return; }", []).length, 1);
assert.equal(lint("api('/api/fixture-unlisted?days=' + days)", []).length, 1);
assert.deepEqual(lint("if (!K) { useRemote(); return; }", []), []);
assert.deepEqual(lint("if (!K) toast('已经打开');", []), []);
assert.deepEqual(lint("if (!K) { useRemote(); } else { useLocal(); }", []), []);
// 下面每条都要在对应的旧写法上变红才算钉住（12/20 Opus 复核实跑过期望值）：
// 带反引号的正则后面照样要扫到：以前的 mask 把它当模板开头，遮掉后面约 375 行
assert.equal(lint("if (/`/.test(s)) go();\nif (!K) $('#x').hidden = true;\nconst y = `t`;", []).length, 1);
assert.equal(lint("const re = /^\\s*`?─{2,}`?\\s*$/;\nconst x = 1;\nif (!K) $('#x').hidden = true;\nconst y = `t`;", []).length, 1);
// 箭头函数后面的 / 是正则：REGEX_AFTER 少了 > 时为 0
assert.equal(lint("const f = (s) => /\"/.test(s); if (!K) $('#x').hidden = true;", []).length, 1);
// 除号不当正则：改成「每个 / 都当正则」时，同一行的 !K 会被遮掉
assert.equal(lint("const a = b / c; if (!K) x.style.display = 'none'; const d = e / f;", []).length, 1);
// 后缀 ++ 后的 / 是除号（Droid·GPT 审 1）
assert.equal(lint("n = i++ / 2; s = 'a/'; if (!K) $('#x').hidden = true;", []).length, 1);
assert.equal(lint("const v = n++ / (() => {\n  if (!K) button.hidden = true;\n  return 1;\n})() / 2;", []).length, 1);
// 整份 HTML 只扫 <script> 里面：HTML 注释里的反引号不遮后面的脚本；脚本外的字不算
assert.equal(lint("<!-- 说明 ` 未配对 -->\n<p>don't</p>\n<script>\nif (!K) $('#x').hidden = true;\n</script>", []).length, 1);
assert.equal(lint("<p>if (!K) x.hidden = true;</p>\n<script>const a = 1;</script>", []).length, 0);
console.log('ok   自测：新缺口未登记会红，登记后会绿，失效会红，多行隐藏和等价实现能区分');
const table = JSON.parse(read('remote-gaps.json'));
const errors = lint(process.argv[2] ? readFileSync(process.argv[2], 'utf8') : read('../ui.html'), table);
for (const error of errors) console.error('FAIL ' + error);
if (errors.length) process.exitCode = 1;
else console.log('ok   远程缺口 ' + table.length + ' 处，全部登记，未发现过期项');
