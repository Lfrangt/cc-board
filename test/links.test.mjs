/**
 * [INPUT]: 从 ui.html 取 inline() 和它用到的几条正则、小函数，原样真跑。命令行可以给另一份 ui.html
 * [OUTPUT]: 正文不管怎么写，渲染出来的标签都是页面自己写的那几种：写死的几条 + 固定种子随机拼的 40000 条。失败时退出码为 1
 * [POS]: 在 Node 中验证卡片正文的链接渲染。不开浏览器，不起服务
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import fs from 'node:fs';

const ui = fs.readFileSync(process.argv[2] || new URL('../ui.html', import.meta.url), 'utf8');
const grab = (re, n) => { const m = ui.match(re); if (!m) throw new Error('找不到 ui.html 的 ' + n); return m[0]; };
const parts = ['esc', 'URL_RE', 'FILE_URL_RE', 'PATH_RE', 'WIN_RUN', 'trimPath', 'fromFileUrl', 'tilde'].map((n) => grab(new RegExp('^const ' + n + ' = .*$', 'm'), n));
parts.push(grab(/^function trimUrl\(.*$/m, 'trimUrl'), grab(/^function inline\([\s\S]*?^}/m, 'inline'));
const make = (off) => new Function('"use strict"; const HOME = "/Users/Shared/demo"; let fileSink = []; const winOff = ' + off + ', winIdx = new Map([["worker-2c", []]]);\n' + parts.join('\n') + '\nreturn inline;')();
const wall = make(false), plain = make(true);

let pass = 0, fail = 0;
const ok = (c, name, extra) => { if (c) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '\n         ' + String(extra).slice(0, 400) : '')); } };

// 页面自己写的标签只有这几种；<a> 的属性值里不许有引号、尖括号和占位符（<code> 是最后一步写进去的，不会再被替换，留着控制字符没关系）。
// 把它们拿掉以后，剩下的字里不该再有 < > "（正文里的都已经转义）
const V = '[^"<>\\u0001-\\u0004]*';
const OWN = new RegExp('<a href="https?://' + V + '" target="_blank" rel="noopener noreferrer" title="' + V + '">|<a class="(?:win|file)" data-(?:win|path)="' + V + '" title="[^"<>]*">|<code class="(?:win|file)" data-(?:win|path)="[^"<>]*" title="[^"<>]*">|<(?:code|b|i)>|</(?:a|code|b|i)>', 'g');
const clean = (h) => !/[<>"]/.test(h.replace(OWN, ''));

// 这条检查自己先过一遍已知答案
ok(clean('看 <a href="https://a.example/" target="_blank" rel="noopener noreferrer" title="https://a.example/">这里</a> &quot;x&quot;') && clean('<code class="file" data-path="/tmp/a b" title="点开">/tmp/a b</code><b>x</b>'), '检查自己：正常的标签放过');
ok(!clean('<a href="https://a.example/"x=1 target="_blank" rel="noopener noreferrer" title="">x</a>') && !clean('<a href="javascript:1" target="_blank" rel="noopener noreferrer" title="">x</a>') && !clean('<img src=x>') && !clean('<a class="file" data-path="\u00010\u0001" title="点开">x</a>'), '检查自己：不是页面自己写的那几种，都拦得住');

// 正常写法出来的样子不变
const A = (t, u) => '<a href="' + u + '" target="_blank" rel="noopener noreferrer" title="' + u + '">' + t + '</a>', F = (t, p) => '<a class="file" data-path="' + p + '" title="点开">' + t + '</a>';
for (const [src, want, name] of [
  ['看 [这里](https://a.example/x?b=1)', '看 ' + A('这里', 'https://a.example/x?b=1'), '网址链接'],
  ['https://a.example/x。', A('https://a.example/x', 'https://a.example/x') + '。', '直接贴的网址'],
  ['[图](/tmp/a b.png) 和 ~/c.png', F('图', '/tmp/a b.png') + ' 和 ' + F('~/c.png', '~/c.png'), '路径链接、直接写的路径'],
  ['[用 `x` 的](https://a.example/)', '<a href="https://a.example/" target="_blank" rel="noopener noreferrer" title="https://a.example/">用 <code>x</code> 的</a>', '链接的字里夹反引号'],
  ['[搜](https://a.example/搜索?q=中文&b=2#第三节)', A('搜', 'https://a.example/搜索?q=中文&amp;b=2#第三节'), '地址里有中文、& 和 #'],
  ["[引](https://a.example/?q='a'\"b\")", '<a href="https://a.example/?q=&#39;a&#39;&quot;b&quot;" target="_blank" rel="noopener noreferrer" title="https://a.example/?q=&#39;a&#39;&quot;b&quot;">引</a>', '地址里有单双引号'],
  ['[库](https://a.example/wiki/A_(b)', A('库', 'https://a.example/wiki/A_(b'), '地址里有左括号'],
  ['[档](</Users/Shared/demo/我的 文件/a&b.md>)', F('档', '/Users/Shared/demo/我的 文件/a&amp;b.md'), '路径里有中文、空格和 &'],
  ['[档](file:///Users/Shared/demo/%E6%88%91%20a%26b.md)', F('档', '/Users/Shared/demo/我 a&amp;b.md'), 'file:// 地址里有百分号编码'],
  ['`https://a.example/`', '<a href="https://a.example/" target="_blank" rel="noopener noreferrer" title="https://a.example/"><code>https://a.example/</code></a>', '反引号里的网址'],
]) { const got = plain(src); ok(got === want, '样子不变：' + name, got); }

// 地址里夹着反引号、夹着路径链接：地址还原成原文；原文里的控制字符去掉，不抛错
ok(plain('[x](https://a.example/`b`c)') === '<a href="https://a.example/`b`c" target="_blank" rel="noopener noreferrer" title="https://a.example/`b`c">x</a>', '地址里夹着反引号：还原成原文', plain('[x](https://a.example/`b`c)'));
ok(plain('[x](/tmp/`b`.png)') === F('x', '/tmp/`b`.png'), '路径里夹着反引号：还原成原文', plain('[x](/tmp/`b`.png)'));
let threw = ''; const ctl = ['\u00010\u0001', '\u00023\u0002', '\u00039\u0003', '\u00041\u0004'].map((s) => { try { return wall('a' + s + 'b'); } catch (e) { threw = e.message; return ''; } });
ok(!threw && ctl.every((h) => /^a\d+b$/.test(h)), '原文里带着占位符用的控制字符：去掉，不抛错', threw || JSON.stringify(ctl));

{ const W = [(x) => '[a](file:///' + x + ')', (x) => ' file:///' + x, (x) => '[a](<file://localhost/' + x + '>)'], over = []; let top = 0; for (const w of W) for (const [d, n, c] of [[1, 5, 150], [2, 8, 0]]) { let s = (c ? '`' + 'x'.repeat(c) + '`' : '') + '[a](/x)'; for (let i = 0; i < n; i++) s += w(('%0' + d + (d === 1 ? 0 : i) + '%0' + d).repeat(3)); const h = plain(s); top = Math.max(top, h.length / s.length); if (h.length >= s.length * 6) over.push(s.length + ' 字 → ' + h.length + ' 字'); } ok(!over.length, '许多个 file:// 地址，三种写法、两种编号：出来的字数跟原文走（最多 ' + top.toFixed(1) + ' 倍）', over.join('；')); }
// 固定种子随机拼
let x = 20261222; const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }, pick = (a) => a[Math.floor(rnd() * a.length)];
const T = ['`', '`', '[', ']', '](', ')', '(', '<', '>', ' ', ' ', '*', '**', '"', "'", '&', '=', '|', 'k=v', '/k=v', '" k="v', '><hr k=v>', 'https://a.example/', 'http://b', 'file:///tmp/a', 'file:///x%22%20y', '/Users/Shared/demo/a', '~/b.png', '/tmp/c', 'worker-2c', '0', '1', '%010%01', '%020%02', '%030%03', '%22', '%3E', '%60', '\u0001', '\u00010\u0001', '\u00020\u0002', '中', '，'];
const bits = () => { let s = ''; for (let n = Math.floor(rnd() * 5); n >= 0; n--) s += pick(T); return s; };
const some = (d) => (d > 0 && rnd() < .55 ? nest(d - 1) : bits());
const nest = (d) => pick([() => '[' + some(d) + '](https://a' + some(d) + ')', () => '[' + some(d) + '](/p' + some(d) + ')', () => '[' + some(d) + '](file:///q' + some(d) + ')', () => '[' + some(d) + '](<https://c' + some(d) + '>)', () => '`' + some(d) + '`', () => 'https://b.example/' + some(d), () => ' ~/r' + some(d) + ' ', () => '**' + some(d) + '**', bits])();
let n = 0, bad = 0, tags = 0, first = '';
for (; n < 40000; n++) { let s = ''; for (let k = Math.floor(rnd() * 3); k >= 0; k--) s += nest(3); let h = '<'; try { h = (n % 2 ? wall : plain)(s); } catch {} tags += (h.match(OWN) || []).length; if (!clean(h)) { bad++; if (!first || s.length < first.length) first = s; } }
ok(tags > 40000, '随机拼的正文真的拼出了链接（' + n + ' 条，' + tags + ' 个标签）');
ok(bad === 0, '随机拼 ' + n + ' 条：标签都是页面自己写的那几种', bad + ' 条不对，最短的一条 ' + JSON.stringify(first));

console.log('\n结果：' + pass + ' 过，' + fail + ' 没过');
process.exit(fail ? 1 : 0);
