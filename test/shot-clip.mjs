/**
 * [INPUT]: 依赖调用方给的 Playwright page（只用 page.evaluate）；不 import 别的模块
 * [OUTPUT]: 导出 inside(rect, clip)、clipHas(page, clip, targets)
 * [POS]: 截图框核对（12/20 除草 U9 截图支）：page.screenshot({ clip }) 之前核「要看的元素真的拍得进去」。lint-shot-clip.test 管新写的 clip 截图前面有没有调它，shot-clip.test 是它的已知答案
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 来历：#251（12/16）ui-check 的 grokChipSeg 29 条断言全绿，截图却是 clip { y: 0, height: 60 } 只截了顶栏，
//   被测那一格 11/29 起收进「额度」按钮下面的面板里，四张图一张都没拍到；断言读 DOM，inView 只核了左右。
//   #248（12/16）预览截图拍到悬停框、nth-of-type 选错了节、动画拍在已经淡完的那一刻。
// 用法（截图前一两行）：
//   const CLIP = { x: 0, y: 0, width: 1520, height: 120 };
//   const cs = await clipHas(page, CLIP, ['#limits .gk']); ok(cs.ok, '截图框里拍得到 Grok 那一格', JSON.stringify(cs.bad));
//   await page.screenshot({ path: …, clip: CLIP });
// targets：选择器字符串，或 { sel, text }（同一个选择器命中好几个时，按文字挑；挑完必须正好一个）。
// 判「拍不进去」的情形：页面里没有、命中不止一个、display / visibility 藏着、自己或祖先 opacity 为 0、宽或高是 0、
//   元素框有一部分在 clip 外、页面滚动过（clip 和元素框的坐标系对不上，算不知道）、清单是空的。读不到 = 拍不进去。

const SLACK = 0.5;   // 亚像素取整的余量

// rect { x, y, w, h }（视口坐标），clip { x, y, width, height }：元素框整个落在 clip 里才是 true；数字不齐 = false
export function inside(rect, clip) {
  const n = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!rect || !clip || ![rect.x, rect.y, rect.w, rect.h, clip.x, clip.y, clip.width, clip.height].every(n)) return false;
  if (rect.w <= 0 || rect.h <= 0 || clip.width <= 0 || clip.height <= 0) return false;
  return rect.x >= clip.x - SLACK && rect.y >= clip.y - SLACK
    && rect.x + rect.w <= clip.x + clip.width + SLACK && rect.y + rect.h <= clip.y + clip.height + SLACK;
}

const fmt = (r) => `x ${Math.round(r.x)} y ${Math.round(r.y)} 宽 ${Math.round(r.w)} 高 ${Math.round(r.h)}`;

export async function clipHas(page, clip, targets) {
  const list = (Array.isArray(targets) ? targets : [targets]).filter((t) => t != null);
  if (!list.length) return { ok: false, bad: [{ target: '(空)', why: '没给要核的元素' }] };
  const want = list.map((t) => (typeof t === 'string' ? { sel: t } : { sel: t.sel, text: t.text }));
  const got = await page.evaluate((ws) => ({
    sx: window.scrollX, sy: window.scrollY,
    rs: ws.map(({ sel, text }) => {
      let els;
      try { els = [...document.querySelectorAll(sel)]; } catch (e) { return { err: '选择器写错了：' + e.message }; }
      if (text != null) els = els.filter((e) => (e.textContent || '').includes(text));
      if (els.length !== 1) return { count: els.length };
      const e = els[0], r = e.getBoundingClientRect(), cs = getComputedStyle(e);
      let op = 1;
      for (let a = e; a && a.nodeType === 1; a = a.parentElement) op *= Number(getComputedStyle(a).opacity);
      return { count: 1, x: r.left, y: r.top, w: r.width, h: r.height, hidden: cs.display === 'none' || cs.visibility !== 'visible', op };
    }),
  }), want);
  const bad = [];
  if (got.sx || got.sy) bad.push({ target: '(页面)', why: `页面滚动过（${got.sx}, ${got.sy}），clip 和元素框对不上，先滚回顶` });
  want.forEach((w, i) => {
    const r = got.rs[i], target = w.text != null ? `${w.sel}「${w.text}」` : w.sel;
    if (!r || r.err) bad.push({ target, why: (r && r.err) || '读不到' });
    else if (r.count !== 1) bad.push({ target, why: r.count ? `命中 ${r.count} 个，说不清拍的是哪一个` : '页面里没有这个元素' });
    else if (r.hidden) bad.push({ target, why: '元素藏着（display / visibility）' });
    else if (!(r.op > 0)) bad.push({ target, why: '元素看不见（自己或祖先 opacity 为 0）' });
    else if (!inside(r, clip)) bad.push({ target, why: `元素框 ${fmt(r)} 不在 clip（x ${clip.x} y ${clip.y} 宽 ${clip.width} 高 ${clip.height}）里` });
  });
  return { ok: bad.length === 0, bad };
}
