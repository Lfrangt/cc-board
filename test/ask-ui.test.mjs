// 卡片上直接点 AskUserQuestion（12/1）：ui.html 里 askOne() 决定给不给按钮，askHTML() 画按钮，点了带 q 发 /api/answer；
// 对不上终端的卡不给「去终端」。不起服务、不开浏览器：从 ui.html 源码里抠出这几个函数跑已知答案。
// 用法：node test/ask-ui.test.mjs [ui.html 的路径]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(process.argv[2] || path.join(HERE, '..', 'ui.html'), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('ok   ' + m); } else { fail++; console.log('FAIL ' + m); } };
const grab = (start) => { const i = src.indexOf(start); if (i < 0) return null; let j = src.indexOf('\n}\n', i); return src.slice(i, j + 2); };

const parts = [src.match(/const NO_TERM = [^\n]*/)?.[0], grab('function askOne(s) {'), grab('function askHTML(q) {')];
ok(parts.every(Boolean), '找得到 NO_TERM / askOne / askHTML');
if (!parts.every(Boolean)) { console.log(`\n${pass} ok, ${fail} FAIL`); process.exit(1); }
const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const { askOne, askHTML, NO_TERM } = new Function('esc', parts.join('\n') + '\nreturn { askOne, askHTML, NO_TERM };')(esc);

const Q = (o = {}) => ({ q: 'Which export format?', options: ['PDF', 'Markdown', 'HTML'], multi: false, ...o });
const S = (o = {}) => ({ tmux: 'ccb-ab12', channel: 'tmux', ask: { kind: 'ask', questions: [Q()] }, ...o });

// 该给按钮的
ok(askOne(S()) && askOne(S()).q === 'Which export format?', '总控台终端里一个单选题 → 给按钮');
ok(!!askOne(S({ ask: { kind: 'ask', questions: [Q({ options: Array.from({ length: 9 }, (_, i) => 'o' + i) })] } })), '9 个选项 → 给（数字键一位）');
// 不该给的
ok(askOne(S({ ask: { kind: 'ask', questions: [Q(), Q({ q: 'Second?' })] } })) === null, '一次两个问题 → 不给（服务会拒 several）');
ok(askOne(S({ ask: { kind: 'ask', questions: [Q({ multi: true })] } })) === null, '多选题 → 不给（服务会拒 multi）');
ok(askOne(S({ ask: { kind: 'plan', questions: [{ q: '它写好了计划，等你批准', options: [] }] } })) === null, '计划批准 → 不给（走屏幕读出的 dialog）');
ok(askOne(S({ tmux: null, channel: 'ghostty' })) === null, 'Ghostty 标签里的会话 → 不给（服务只认 ccb- 的 tmux）');
ok(askOne(S({ tmux: 'work', channel: 'tmux' })) === null, '不是 ccb- 开头的 tmux → 不给（/api/answer 回 400）');
ok(askOne(S({ ask: { kind: 'ask', questions: [Q({ options: Array.from({ length: 10 }, (_, i) => 'o' + i) })] } })) === null, '10 个选项 → 不给（第 10 项按不出来）');
ok(askOne(S({ ask: { kind: 'ask', questions: [Q({ options: ['只有一项'] })] } })) === null, '只有 1 项 → 不给');
ok(askOne(S({ ask: null })) === null, '没有 ask → 不给');

// 画出来的按钮
const h = askHTML(Q({ options: ['PDF', 'A <b>&"x'] }));
ok(/data-ask="0">PDF</.test(h) && /data-ask="1">A &lt;b&gt;&amp;&quot;x</.test(h), '按钮带下标、字转义');
ok(h.includes('Which export format?'), '按钮上面写着问题');

// 接线（源码检查）
const body = grab('function bodyHTML(s, v) {') || '';
ok(/const one = s\.dialog \? null : askOne\(s\)/.test(body), 'bodyHTML：屏幕上读得出的 dialog 优先，其次才是 askOne');
ok(/s\.dialog \? dialogHTML\(s\.dialog\) : one \? askHTML\(one\)/.test(body), 'bodyHTML：有 dialog 画 dialog 的按钮（以前 ask 压住了它，两样都在时一个按钮都没有）');
ok(/s\.dialog \|\| one \? '' : s\.channel \?/.test(body) && body.includes('NO_TERM'), 'bodyHTML：有按钮就不给「去终端回答」；对不上终端写 NO_TERM 不给按钮');
ok(/text: s\.dialog\.options\[i\], dq: s\.dialog\.question \}\)/.test(src) && /text: q\.dialog\.options\[\+a\.dataset\.ans\], dq: q\.dialog\.question \}\)/.test(src), '点权限框的两处按钮：都带 dq（看到的那个框的原文），服务拿它核是不是同一个框');
ok(/api\('\/api\/answer', \{ name: s\.tmux, option: i, text: q1\.options\[i\], q: q1\.q \}\)/.test(src), '点按钮：带 q（问题原文）发 /api/answer，服务拿它核屏幕');
ok(/fb\.hidden = !s\.channel/.test(src) && /\.chead \.go\[hidden\]\{display:none\}/.test(src), '卡头「去终端」：对不上终端就藏起来（CSS 让 hidden 生效）');
ok(src.includes("'" + NO_TERM + "':"), 'NO_TERM 有英文');

// 12/1 审查后补的（服务端，源码 + 真解析器）
const srv = fs.readFileSync(process.argv[3] || path.join(HERE, '..', 'server.mjs'), 'utf8');
ok(/askScreenOn\(s\.tmux, cap\.out\) \? null : parseDialog\(cap\.out\)/.test(srv), '审查 1：屏幕上是 AskUserQuestion 就不给 dialog（不让半张框走老路径；行为见 ask-gates.test）');
ok(/const ask = body\.q !== undefined \|\| /.test(srv), '审查 1：带 q 的点选只走 answerAsk（行为见 ask-gates.test）');
ok(/if \(probeHidden\(d\)\) \{ others\+\+; continue; \}/.test(srv), '审查 3：探针怎么判交给 probeHidden（行为见 ask-gates.test）');
ok(/s\.channel \|\| '', s\.tmux \|\| ''/.test(src), '审查 2：正文缓存 key 带 channel、tmux');
ok(/const alertRow = \(v, s\) => .*s\.channel \?/.test(src) && !/alertRow\(v\)/.test(src), '审查 5：对不上终端的卡不给「去终端看」');
{ // 合成屏幕：相邻两项没有说明行、光标在 Blue（由 12/1 真屏改的）。parseDialog 读出半张带编号的框 —— 这正是要挡的
  const a = srv.indexOf('const BORDER ='), b = srv.indexOf('// Droid 的选择框');
  const pd = new Function(srv.slice(a, b) + ';return parseDialog;')();
  const half = fs.readFileSync(path.join(HERE, 'ask-synth-half-dialog-20261201.txt'), 'utf8');
  const { parseAskScreen } = await import(path.join(HERE, '..', 'suggest.mjs'));
  const d = pd(half), q = parseAskScreen(half);
  ok(d && d.options.length < 5 && /^\d\. /.test(d.options[0]), '合成屏：parseDialog 只读出半张（' + (d ? d.options.join(' / ') : 'null') + '）');
  ok(q && q.options.length === 5 && q.options[1].label === 'Blue', '合成屏：parseAskScreen 读全 5 项 → 服务据此不给 dialog');
}

console.log(`\n${pass} ok, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
