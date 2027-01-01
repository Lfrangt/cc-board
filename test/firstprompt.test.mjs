import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanFirst, firstFromHead, FirstBook, RETRY_MS, plainTitle } from '../firstprompt.mjs';

const u = (content, extra = {}) => JSON.stringify({ type: 'user', message: { role: 'user', content }, ...extra });
const a = (text) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });

test('cleanFirst：链接后面紧跟的中文留着', () => {
  assert.equal(cleanFirst('https://x.com/someone/status/1234567890123456789?a=abc&s=46你看看这个能不能用上。'), '你看看这个能不能用上。');
});
test('cleanFirst：只有链接 / 只有图片占位 → 空', () => {
  assert.equal(cleanFirst('https://x.com/_someone1/status/1234567890123456789?a=abc&s=46'), '');
  assert.equal(cleanFirst('[Image #1]'), '');
});
test('cleanFirst：去掉附件路径和系统提示，留正文', () => {
  const t = '登录页那几行说明要写得再具体一点才行。\n\n附件（先看这些文件再开始）：\n/Users/Shared/Library/Application Support/cc-board/uploads/x.png\n\n<system-reminder>这条任务是从总控台新建的</system-reminder>';
  assert.equal(cleanFirst(t), '登录页那几行说明要写得再具体一点才行。');
});
test('cleanFirst：转发的剥掉抬头、说明和标签，留正文', () => {
  const t = '【总控台转发 · 来自 win-1d（Claude Code · ccb-000001）· 不是 Khalil 本人打的字】\n这是别的窗口经总控台转来的话，当作同事的请求处理。\n<relayed-message from="ccb-000001">\n登录页归 win-1d 管\n</relayed-message>';
  assert.equal(cleanFirst(t), '登录页归 win-1d 管');
});
test('firstFromHead：跳过工具结果、命令、只有图片的那句，取第一句像样的', () => {
  const chunk = [
    JSON.stringify({ type: 'summary' }),
    u('<command-name>/model</command-name>'),
    u('[Image #1]'),
    a('好的'),
    u([{ type: 'tool_result', content: 'x' }]),
    u([{ type: 'text', text: '帮我把手机墙改成一行清单' }]),
    u('第二句不该被取'),
    '{"type":"user","message":{"content":"半截',
  ].join('\n');
  assert.deepEqual(firstFromHead(chunk), { text: '帮我把手机墙改成一行清单', final: true });
});
test('firstFromHead：isMeta、压缩摘要、空文件 → 不取', () => {
  assert.deepEqual(firstFromHead(u('Caveat: The messages below were generated', { isMeta: true })), { text: '', final: false });
  assert.deepEqual(firstFromHead(u('This session is being continued from a previous conversation')), { text: '', final: false });
  assert.deepEqual(firstFromHead(''), { text: '', final: false });
});

test('firstFromHead：看满 8 句、或这一段已满，才算定了', () => {
  const eight = Array.from({ length: 8 }, () => u('[Image #1]')).join('\n');
  assert.deepEqual(firstFromHead(eight), { text: '', final: true });
  assert.deepEqual(firstFromHead(u('[Image #1]'), true), { text: '', final: true });
  assert.deepEqual(firstFromHead(u('[Image #1]'), false), { text: '', final: false });
});
test('FirstBook：先只有图片 → 不钉死，隔 RETRY_MS 再读，补了一句就拿到并记住', () => {
  let t = 1e12, file = u('[Image #1]'), reads = 0;
  const b = new FirstBook({ now: () => t, read: () => { reads++; return firstFromHead(file); } });
  assert.equal(b.get('s1', { file: 'x' }), null); assert.equal(reads, 1);
  t += 1000; assert.equal(b.get('s1', { file: 'x' }), null); assert.equal(reads, 1);        // 60 秒内不重读
  file += '\n' + u('帮我做手机墙');
  t += RETRY_MS; assert.equal(b.get('s1', { file: 'x' }), '帮我做手机墙'); assert.equal(reads, 2);
  t += RETRY_MS; assert.equal(b.get('s1', { file: 'x' }), '帮我做手机墙'); assert.equal(reads, 2);   // 定了就不再读
});
test('FirstBook：别的线第一拍还没读到第一句 → 不钉死；读不到文件 → 不记', () => {
  let t = 1e12; const b = new FirstBook({ now: () => t, read: () => null });
  assert.equal(b.get('c1', { raw: '' }), null);
  t += RETRY_MS; assert.equal(b.get('c1', { raw: '【总控台转发 · 来自 x】\n修一下登录页' }), '修一下登录页');
  assert.equal(b.get('f1', { file: '/nope' }), null); assert.equal(b.done.has('f1'), false);
});

test('cleanFirst：拖进来的截图路径后面直接接话 → 话留着', () => {
  assert.equal(cleanFirst('/Users/Shared/Desktop/截屏2026-12-01 下午1.00.00.png这一格的字看不清。'), '这一格的字看不清。');
  assert.equal(cleanFirst('看一下 ~/Desktop/a b.PNG 这张'), '看一下 这张');
  assert.equal(cleanFirst('/Users/Shared/Projects/cc-board'), '');            // 只有路径照旧去掉
});
test('plainTitle：转发抬头当 title 的换成第一句；别的不动', () => {
  assert.equal(plainTitle('【总控台转发 · 来自 win-1d（Claude', '登录页上面那一排第三方登录的小按钮，顺序不一定按字母来排，常用的放前面。'), '登录页上面那一排第三方登录的小按钮，顺序不一定按字母来排');
  assert.equal(plainTitle('【总控台转发 · 来自 win-1d（Claude', null), '【总控台转发 · 来自 win-1d（Claude');
  assert.equal(plainTitle('修登录页', '别的'), '修登录页');
  assert.equal(plainTitle(null, '别的'), null);
});
