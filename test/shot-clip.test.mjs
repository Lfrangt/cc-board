/**
 * [INPUT]: 依赖 ./shot-clip.mjs（inside / clipHas）、./browser.mjs（静音无头 Chromium）；可选第一个参数换 shot-clip.mjs 的路径（改坏版用）
 * [OUTPUT]: 逐项打印 ok / FAIL，最后一行「结果：N 过，M 没过」；全过退 0
 * [POS]: shot-clip.mjs 的已知答案（12/20 除草 U9 截图支）：纯函数一段不开浏览器；浏览器一段起一个静音无头 Chromium、setContent 一页假顶栏 + 面板，
 *        核 clipHas 的判法，并真截图数像素，证明「clipHas 说拍得到」和「图里真有」一致。不起服务、不碰 tmux，约 3 秒
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/shot-clip.test.mjs [shot-clip.mjs 的路径]
// 无头浏览器按 test/CLAUDE.md 的法则算重活：多个窗口共用一台机器时外面包重活锁（先读锁里是谁，长跑全套占着就别排）。
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch } from './browser.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOD = path.resolve(process.argv[2] || path.join(HERE, 'shot-clip.mjs'));
const { inside, clipHas } = await import(pathToFileURL(MOD).href);

let pass = 0, fail = 0;
const ok = (c, name, extra = '') => { if (c) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };

console.log('[1] inside()：纯函数');
const TOP = { x: 0, y: 0, width: 1520, height: 60 };
ok(inside({ x: 1300, y: 12, w: 120, h: 28 }, TOP) === true, '顶栏里的按钮整个在 60 px 的框里');
ok(inside({ x: 1180, y: 72, w: 96, h: 24 }, TOP) === false, '#251：收进面板里的那一格（y 72）不在顶栏 60 px 的框里');
ok(inside({ x: 1180, y: 48, w: 96, h: 24 }, TOP) === false, '一半在框外（下边 72 > 60）也算拍不全');
ok(inside({ x: -10, y: 10, w: 40, h: 20 }, TOP) === false, '左边出框');
ok(inside({ x: 1500, y: 10, w: 40, h: 20 }, TOP) === false, '右边出框（只核左右的旧写法也该抓到这条）');
ok(inside({ x: 100, y: 10, w: 0, h: 20 }, TOP) === false && inside({ x: 100, y: 10, w: 20, h: 0 }, TOP) === false, '宽或高是 0（display:none 量出来就是这样）算拍不到');
ok(inside({ x: 0, y: 0, w: 1520, h: 60 }, TOP) === true && inside({ x: 0.3, y: 0, w: 1520, h: 60.2 }, TOP) === true, '正好贴边、亚像素误差 0.5 以内算在里面');
ok(inside({ x: 0, y: 0, w: 1520, h: 61 }, TOP) === false, '超出 1 px 不算');
ok(inside({ x: 1, y: 1, w: NaN, h: 2 }, TOP) === false && inside(null, TOP) === false && inside({ x: 1, y: 1, w: 2, h: 2 }, { x: 0, y: 0, width: 10 }) === false, '读数不齐（NaN、null、clip 少 height）= 拍不到，不放行');

console.log('[2] clipHas()：真浏览器');
const HTML = `<!doctype html><meta charset=utf-8><style>
  html,body{margin:0;background:#fff} #bar{position:fixed;top:0;left:0;right:0;height:60px;background:#fff}
  #btn{position:absolute;left:1300px;top:12px;width:120px;height:28px;background:#00f}
  #panel{position:absolute;left:1100px;top:64px;width:400px;height:120px;background:#fff}
  #gk{position:absolute;left:80px;top:8px;width:96px;height:24px;background:rgb(255,0,0)}
  .dup{position:absolute;top:100px;width:20px;height:20px;background:#0f0} #d1{left:10px} #d2{left:40px}
  #hid{position:absolute;left:300px;top:20px;width:20px;height:20px;visibility:hidden}
  #fade{position:absolute;left:400px;top:10px;opacity:0} #fade i{display:block;width:20px;height:20px;background:#0f0}
  #tall{height:3000px}
</style><div id=bar><div id=btn>额度</div></div><div id=panel><div id=gk>Grok</div></div>
<div class=dup id=d1>第一</div><div class=dup id=d2>第二</div><div id=hid>藏</div><div id=fade><i id=fi></i></div><div id=tall></div>`;
const PANEL = { x: 1100, y: 60, width: 420, height: 140 };
const browser = await launch();
try {
  const page = await (await browser.newContext({ viewport: { width: 1520, height: 900 }, deviceScaleFactor: 1 })).newPage();
  await page.setContent(HTML);
  const why = (r) => JSON.stringify(r.bad);
  let r = await clipHas(page, TOP, ['#gk']);
  ok(!r.ok && /不在 clip/.test(r.bad[0]?.why || ''), '#251 原样：clip 顶栏 60 px、要拍的是面板里那一格 → 拍不到', why(r));
  r = await clipHas(page, PANEL, ['#gk']); ok(r.ok, '框按面板的实际位置算 → 拍得到', why(r));
  r = await clipHas(page, TOP, ['#btn']); ok(r.ok, '顶栏里的按钮在顶栏框里', why(r));
  r = await clipHas(page, { x: 0, y: 0, width: 1520, height: 220 }, ['#btn', '#gk']); ok(r.ok, '两个都要：框够大两个都在', why(r));
  r = await clipHas(page, TOP, ['#btn', '#gk']); ok(!r.ok && r.bad.length === 1 && r.bad[0].target === '#gk', '两个里有一个拍不到 → 红，只点名拍不到的那个', why(r));
  r = await clipHas(page, TOP, ['#nope']); ok(!r.ok && /没有这个元素/.test(r.bad[0]?.why || ''), '页面里没有 → 红', why(r));
  r = await clipHas(page, { x: 0, y: 0, width: 1520, height: 200 }, ['.dup']); ok(!r.ok && /命中 2 个/.test(r.bad[0]?.why || ''), '#248：选择器命中两个，说不清拍的是哪一个 → 红', why(r));
  r = await clipHas(page, { x: 0, y: 0, width: 1520, height: 200 }, [{ sel: '.dup', text: '第二' }]); ok(r.ok, '按文字挑出正好一个 → 拍得到', why(r));
  r = await clipHas(page, TOP, ['#hid']); ok(!r.ok && /藏着/.test(r.bad[0]?.why || ''), 'visibility:hidden → 红', why(r));
  r = await clipHas(page, TOP, ['#fi']); ok(!r.ok && /opacity/.test(r.bad[0]?.why || ''), '#248：祖先 opacity 0（动画淡完那一刻）→ 红', why(r));
  r = await clipHas(page, TOP, []); ok(!r.ok, '清单是空的 → 红（不许空过）', why(r));
  r = await clipHas(page, TOP, ['##坏']); ok(!r.ok && /选择器写错/.test(r.bad[0]?.why || ''), '选择器写错 → 红，不抛', why(r));
  // 真截图数红点：clipHas 的判法和截出来的图一致（两头各一张）
  const red = async (clip) => {
    const b64 = (await page.screenshot({ clip })).toString('base64');
    return page.evaluate(async (s) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + s; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data; let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] < 60 && d[i + 2] < 60) n++;
      return n;
    }, b64);
  };
  const nTop = await red(TOP), nPanel = await red(PANEL);
  ok(nTop === 0, '截图对照：顶栏 60 px 那张图里一个红点都没有（clipHas 说拍不到，图里确实没有）', String(nTop));
  ok(nPanel >= 96 * 24 * 0.9, '截图对照：面板那张图里有整格红块（clipHas 说拍得到，图里确实有）', String(nPanel));
  await page.evaluate(() => window.scrollTo(0, 50));
  r = await clipHas(page, PANEL, ['#gk']); ok(!r.ok && /滚动过/.test(r.bad[0]?.why || ''), '页面滚动过 → 坐标对不上，算拍不到', why(r));
} finally { await browser.close(); }

console.log(`\n结果：${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
