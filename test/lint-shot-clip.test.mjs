/**
 * [INPUT]: 依赖 <仓库根>/test/*.mjs 的原文（只读，不 import）和 test/lint-shot-clip.baseline.json（已有的那批，冻住）
 * [OUTPUT]: 逐项打印 ok / FAIL，最后一行「结果：N 过，M 没过」；全过退 0。--update-baseline 把现在没核的全部写进基线（合入的人审过才用）
 * [POS]: 截图框的棘轮检查（12/20 除草 U9 截图支）：带 clip 的 page.screenshot 前面 12 行内要有一次 clipHas(…)（./shot-clip.mjs），
 *        已有的冻在基线里，新写一条不核的就红。不起服务、不开浏览器，一秒内
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/lint-shot-clip.test.mjs [仓库根] [--update-baseline]
// 来历（踩坑记录 U9 簇的截图那一支，2 次）：#251（12/16）grokChipSeg 29 条断言全绿，截图 clip 写死顶栏 60 px，被测那一格在下面的面板里，
//   四张图一张都没拍到，22:3x 逐张打开才发现；#248（12/16）预览截图拍到悬停框、nth-of-type 选错节、动画拍在淡完那一刻。
//   两次都是「断言读 DOM 是绿的，图里没有要看的东西」。文字写过「截图测试里拍到的样子要单独断言」，下一次照样只看断言。
// 看什么：test/*.mjs 里每一处 .screenshot(…)，调用里带 clip（clip: {…}、{ clip }、{ path, clip }）的才算；
//   往上 12 行（含本行，注释行不算）里有 clipHas( 就算核过。只认有没有调，不判调得对不对；对不对由 clipHas 自己在跑的时候判。
// 已有的没核的按「文件 + 这一行去空白后的 sha1 前 12 位」冻进基线；改了这一行也算新的（碰到了就顺手补 clipHas）。基线里的行没了只提示，不算红。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const UPDATE = args.includes('--update-baseline');
const ROOT = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(HERE, '..'));
const SKIP = new Set(['lint-shot-clip.test.mjs', 'shot-clip.mjs', 'shot-clip.test.mjs']);   // 自己和 helper 的已知答案（那里故意截不核的图）
const BASE = path.join(ROOT, 'test', 'lint-shot-clip.baseline.json');
const WINDOW = 12;

let pass = 0, fail = 0;
const ok = (c, name, extra = '') => { if (c) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };
const isComment = (l) => /^\s*(\/\/|\*|\/\*)/.test(l);

// 从 lines[i] 的 at 处（.screenshot( 的左括号）起，按括号配对取整个调用的原文，最多跨 15 行；配不上就取到第 15 行为止
function callText(lines, i, at) {
  let d = 0, out = '';
  for (let k = i; k < Math.min(lines.length, i + 15); k++) {
    const l = k === i ? lines[k].slice(at) : lines[k];
    for (let j = 0; j < l.length; j++) {
      const ch = l[j]; out += ch;
      if (ch === '(') d++;
      else if (ch === ')') { d--; if (d === 0) return out; }
    }
    out += '\n';
  }
  return out;
}

// 一份源码里每一处带 clip 的截图：{ line（从 1 起）, covered, text }
export function shotSites(src) {
  const lines = src.split('\n'), out = [];
  for (let i = 0; i < lines.length; i++) {
    if (isComment(lines[i])) continue;
    let at = -1;
    while ((at = lines[i].indexOf('.screenshot(', at + 1)) >= 0) {
      const call = callText(lines, i, at + '.screenshot'.length);
      if (!/\bclip\s*[:,}]/.test(call)) continue;
      let covered = false;
      for (let k = Math.max(0, i - WINDOW); k <= i && !covered; k++) {
        if (isComment(lines[k])) continue;
        const l = k === i ? lines[k].slice(0, at) : lines[k];
        if (/\bclipHas\(/.test(l.replace(/\/\/.*$/, ''))) covered = true;
      }
      out.push({ line: i + 1, covered, text: lines[i] });
    }
  }
  return out;
}
const hashOf = (file, text) => crypto.createHash('sha1').update(file + '\n' + text.replace(/\s+/g, '')).digest('hex').slice(0, 12);

console.log('[1] 场景（已知答案）');
const S = (lines) => shotSites(lines.join('\n'));
const SHOT = "    await page.screenshot({ path: path.join(OUT, 'grok.png'), clip: { x: 0, y: 0, width: 1520, height: 60 } });";
let r = S(['  ok(r.inView, \'Grok 那一格在面板里\');', SHOT]);
ok(r.length === 1 && !r[0].covered, '#251 原样：clip 写死 60 px、前面只有读 DOM 的断言 → 没核', JSON.stringify(r));
r = S(["  const cs = await clipHas(page, CLIP, ['#limits .gk']); ok(cs.ok, '拍得到');", '  // 再截', SHOT]);
ok(r.length === 1 && r[0].covered, '截图前两行调了 clipHas → 核过', JSON.stringify(r));
r = S(["  await page.screenshot({ path: path.join(OUT, 'full.png'), fullPage: true });", "  await page.screenshot({ path: p });"]);
ok(r.length === 0, '不带 clip 的整页 / 整屏截图不管', JSON.stringify(r));
r = S(['  await page.screenshot({', "    path: path.join(OUT, 'x.png'),", '    clip: { x: 0, y: 0, width: 100, height: 60 },', '  });']);
ok(r.length === 1 && r[0].line === 1 && !r[0].covered, '跨行写的调用，clip 在第三行 → 认得出、记在 .screenshot( 那一行', JSON.stringify(r));
r = S(["  ok((await clipHas(page, C, ['#a'])).ok, 'a');", ...Array(15).fill('  await sleep(10);'), SHOT]);
ok(r.length === 1 && !r[0].covered, 'clipHas 在 16 行以前（超出 12 行的窗口）→ 没核', JSON.stringify(r));
r = S(['  const clip = { x: 0, y: 0, width: 10, height: 10 };', '  await page.screenshot({ path: p, clip });', '  await page.screenshot({ clip, path: q });']);
ok(r.length === 2 && r.every((x) => !x.covered), '简写 { path, clip } / { clip, path } 也算带 clip', JSON.stringify(r));
r = S(['  // await page.screenshot({ path: p, clip: { x: 0, y: 0, width: 1, height: 1 } });', '   * page.screenshot({ clip }) 的用法见上']);
ok(r.length === 0, '注释里提到的截图不算', JSON.stringify(r));
r = S(['  // 这里该调 clipHas(page, CLIP, sel)', SHOT]);
ok(r.length === 1 && !r[0].covered, '只在注释里写了 clipHas( 不算核过', JSON.stringify(r));
r = S([SHOT + " // clipHas(page, C, ['#a'])"]);
ok(r.length === 1 && !r[0].covered, '同一行截图后面的注释里写 clipHas( 不算核过', JSON.stringify(r));
r = S(["  const ch = await clipHas(page, A, ['#a', '#b']); ok(ch.ok, '两张都拍得到');", SHOT, SHOT.replace('grok', 'grok2')]);
ok(r.length === 2 && r.every((x) => x.covered), '一次 clipHas 后面紧跟两张截图 → 都算核过（窗口内）', JSON.stringify(r));
r = S(["  await el.screenshot({ path: p });", "  const clipX = 3; await page.screenshot({ path: q, scale: 'css' });"]);
ok(r.length === 0, '元素截图不带 clip、变量名里有 clip 字样都不算', JSON.stringify(r));

console.log('[2] 扫 test/*.mjs');
const files = fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.mjs') && !SKIP.has(f)).sort();
const now = [];
let sites = 0, covered = 0;
for (const f of files) {
  for (const s of shotSites(fs.readFileSync(path.join(ROOT, 'test', f), 'utf8'))) {
    sites++;
    if (s.covered) { covered++; continue; }
    now.push({ file: 'test/' + f, line: s.line, hash: hashOf('test/' + f, s.text), head: s.text.trim().slice(0, 140) });
  }
}
console.log(`  扫了 ${files.length} 个文件，带 clip 的截图 ${sites} 处：核过 ${covered}，没核 ${now.length}`);
ok(files.length > 0 && sites > 0, '真扫到了带 clip 的截图（扫描器没瞎：ui-check.mjs 里本来就有）', `${files.length} 个文件 ${sites} 处`);

if (UPDATE) {
  fs.writeFileSync(BASE, JSON.stringify({
    note: '已有的、截图前没调 clipHas 的带 clip 截图，冻住不再增加。改了其中一行就在前面补 clipHas（见 test/shot-clip.mjs），从这里删掉；不要往这里加新行，除非合入的人审过。生成：node test/lint-shot-clip.test.mjs --update-baseline',
    hits: now.map(({ file, hash, head }) => ({ file, hash, head })),
  }, null, 1) + '\n');
  console.log(`  基线已重写：${now.length} 条（${path.relative(ROOT, BASE)}）`);
}
let base = null;
try { base = JSON.parse(fs.readFileSync(BASE, 'utf8')); } catch (e) { base = null; ok(false, '读得到基线 ' + path.relative(ROOT, BASE), e.message); }
if (base) {
  const left = new Map();
  for (const h of base.hits || []) { const k = h.file + ' ' + h.hash; left.set(k, (left.get(k) || 0) + 1); }
  const fresh = [];
  for (const h of now) { const k = h.file + ' ' + h.hash; if (left.get(k) > 0) left.set(k, left.get(k) - 1); else fresh.push(h); }
  for (const h of fresh) ok(false, `新的带 clip 截图前面没调 clipHas：${h.file}:${h.line}`, h.head);
  if (!fresh.length) ok(true, `没核的 ${now.length} 处都在基线里（基线 ${(base.hits || []).length} 条），没有新加的`);
  const gone = [...left.values()].reduce((a, b) => a + b, 0);
  if (gone) console.log(`  提示：基线里有 ${gone} 条现在找不到了（改好了或改过那一行），合入的人审过可以 --update-baseline 收紧`);
}

console.log(`\n结果：${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
