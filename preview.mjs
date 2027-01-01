/**
 * [INPUT]: 依赖 node:http / fs / path / crypto；不依赖 server.mjs 的任何状态
 * [OUTPUT]: 对外提供 startPreview({ port, home（canon 过的主目录）, log }) → { register(file), registerMany(files), registerCanvas(files), port() }；canon(路径)（真身：收掉链接、大小写、firmlink 别名）、isTop(真身)（顶层，纯函数）、homeIds(主目录)、idOf(路径)、FIRM（本机预览和 server.mjs 的远程预览共用这一份）；kindOf(ext)（能预览的类型：page / pdf / image / video / audio / text / markdown；register 对「多半是图 / 视频的文件夹」另回 gallery，图集不成立、第一层有 2 个以上网页的文件夹回 canvas）；listCanvas(dir)（画布的规则，纯函数）；ESC_HOOK（发 HTML 时加在末尾的 Esc 转发脚本）；mimeOf(ext)、readText(真身, 大小[, 已打开的 fd])、serveFile(req, res, 文件（可带已打开、核过的 fd）, 额外的头)、TEXT_MAX：远程预览（server.mjs 的 /rp/ 和 /api/remote/preview）用同一套类型表、文本上限和发文件的头
 * [POS]: 总控台「内置预览」的唯一出口。server.mjs 的 /api/preview 调 register()、registerMany() 或 registerCanvas() 拿网址和类型，ui.html 按类型显示：网页、PDF 用 iframe，图和音视频用自己的元素，文本由 register() 直接读出内容，gallery（文件夹 / 一批图）排成格子墙，canvas（文件夹 / 一批网页）活着摆在一张画布上。
 *        预览页跑在另一个端口（另一个源），所以页面里的脚本读不到总控台的口令、localStorage 和 /api；
 *        网址里的随机编号就是钥匙：一个编号只开一个文件夹，只发白名单里的文件类型，不进点开头的文件夹，不顺着符号链接出去。
 *        自动刷新（12/1）：GET <网址>?__m 只回 {m: mtime 毫秒, s: 字节数}（同一把钥匙、同一张白名单，钥匙外 404，编号不认得 410）；发出去的网页在 </body> 前塞 pageHooks(f) = [ESC_HOOK, refreshHook(f), pickHook()]，
 *        refreshHook 是 pageRefresh() 原样转成字符串的一段脚本（带发出去时的 stamp、请求路径、滚动位置的键 tag）：页面在前台时每秒问一次，变了隔 300 ms 再问、两次一样才刷新并留住滚动位置，不在了只给父页面发一次 {ccb:'preview-gone'}。
 *        pickHook 把 pagePick 放进本机网页。真实 ⌥ 点或父页开启的一次指认只回传类型、文字和位置。文件名、引用和发送归 ui.html。
 *        withHook(html, hooks) 只改响应。serveFile 默认只有 ESC_HOOK，手机远程的 /rp/ 不刷新、不指认。
 *        startPreview 另回 stat(网址)：界面问图 / PDF / 音视频 / 文本 / 图集变没变（只认 127.0.0.1:本端口，白名单放宽到能预览的文本类型，不发内容；编号认得但文件不在回 null，不是本端口的、编号不认得的回 false）；register / 图集的每一格带 stamp。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// ───────────── 发哪些文件 ─────────────
// 什么文件能预览、按哪一类显示（11/15 Khalil：「访达里的这种文件预览，也直接在我们的 APP 里打开」）。不在表里的（Word、Excel、Keynote、程序）照旧交给系统打开。
// 网址只发 MIME 表里的类型：网页引用的 CSS、脚本、字体也走它；文本类不走网址，内容由 register() 直接读给界面。
const KIND = {
  page: ['html', 'htm'], pdf: ['pdf'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg', 'heic', 'heif', 'tif', 'tiff'],
  video: ['mp4', 'm4v', 'mov', 'webm'], audio: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'aif', 'aiff'],
  markdown: ['md', 'markdown'],
  text: ['txt', 'json', 'csv', 'tsv', 'log', 'srt', 'vtt', 'yaml', 'yml', 'toml', 'ini', 'xml', 'py', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'sh', 'zsh', 'swift', 'css', 'sql', 'diff', 'patch'],
};
const KIND_OF = Object.fromEntries(Object.entries(KIND).flatMap(([k, exts]) => exts.map((e) => [e, k])));
export const kindOf = (ext) => KIND_OF[String(ext).toLowerCase()] || null;
const TEXT_MAX = 1024 * 1024;                     // 文本类最多读 1 MiB 给界面，再大的只看开头
const MIME = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8', map: 'application/json; charset=utf-8', wasm: 'application/wasm',
  txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8', vtt: 'text/vtt; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp',
  heic: 'image/heic', heif: 'image/heif', tif: 'image/tiff', tiff: 'image/tiff', aif: 'audio/aiff', aiff: 'audio/aiff',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', flac: 'audio/flac',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  pdf: 'application/pdf',
};
const KEEP = 64;                                  // 最多记住 64 个预览；再多就忘掉最早的那个
// 图集（11/15 Khalil：「直接把这些照片做成一个合集，我就不要一个一个去点开」「打开预览的时候，不想切到外面去看」）：
// 点一个文件夹、或一条交付里提到的好几张图，在总控台里排成一面格子墙。只放图和视频；一个图集最多 GALLERY_MAX 个。
const GALLERY_MAX = 200;
// 文件夹要「多半是图 / 视频」才当图集：至少 2 个，且占这个文件夹里文件的 60% 以上。
// 不然 ~/Projects/某项目/ 里只要躺着一个 logo.png，他点文件夹想进访达，却看到一面只有 logo 的墙。
const GALLERY_MIN = 2, GALLERY_SHARE = 0.6;
const isMedia = (kind) => kind === 'image' || kind === 'video';

// 焦点在预览页里时，按键只到预览页，到不了总控台（两个源）。所以发 HTML 时在末尾加这一小段：
// 页面自己没用掉的 Esc（没 preventDefault）告诉父页面，由总控台关预览。磁盘上的文件不动。
// 挂在 window 的冒泡阶段：页面自己在元素、document 上的 Esc 处理先跑，它拦下了就不关。
export const ESC_HOOK = '<script>addEventListener("keydown",function(e){if(e.key==="Escape"&&!e.defaultPrevented&&parent!==window)parent.postMessage({ccb:"preview-esc"},"*")});</script>';

// 自动刷新（12/1 Khalil：「我只关心交付」）：开着的预览，文件在磁盘上被改了，页面自己换成新的，不用点「重新载入」，不闪白、不跳回页顶、不弹提示。
// 发网页时再塞一段：每 REFRESH_EVERY 毫秒向预览端口自己（同源）问一次这个文件的 mtime 和大小（同一个网址加 ?__m，只回两个数），
// 变了以后隔 REFRESH_SETTLE 毫秒再问，连着两次一样才算写完（agent 常分几次写，不载写了一半的页）；存下滚动位置再 location.reload()，载入后滚回去。
// 文件不在了（404）不刷新、旧画面留着，告诉父页面一次（preview-gone）；问不到（服务重启、断开）这一轮算了，下一秒接着问；编号不认得（410）停下不再问。
// 问的是发页面时的那个路径的绝对地址（预览端口自己）：页面有 <base href> 时不往外站问，单页原型 pushState 改了地址也照样问原来那个文件、刷新回原来那个文件。
// 只在框里跑（预览弹层、画布的每一格各问各的）；页面在后台（visibilityState 不是 visible）时一次都不问，切回来再接着问。
// 这个函数不在服务里跑：refreshHook() 把它的源码原样塞进页面。所以它只用参数 w（页面的 window）和自己的局部变量；函数体里只写 ASCII（页面写了别的字符集也不乱）
const REFRESH_EVERY = 1000, REFRESH_SETTLE = 300, REFRESH_TRIES = 10;
export function pageRefresh(w, stamp, every, settle, tries, at, tag) {
  var d = w.document, loc = w.location, home = loc.protocol + '//' + loc.host, ask = home + at + '?__m', key = 'ccb-scroll:' + tag,
    last = stamp, timer = 0, busy = false, told = false, done = false;
  try {
    var ss = w.sessionStorage, kept = ss.getItem(key);
    if (kept !== null) {
      ss.removeItem(key);
      var pos = JSON.parse(kept);
      if (pos && typeof pos.x === 'number' && typeof pos.y === 'number') {
        var back = function () { w.scrollTo(pos.x, pos.y); };
        back(); if (d.readyState !== 'complete') w.addEventListener('load', back);
      }
    }
    for (var i = ss.length - 1; i >= 0; i--) {
      var k = ss.key(i), old = null;
      if (!k || k.indexOf('ccb-scroll:') !== 0) continue;
      try { old = JSON.parse(ss.getItem(k)); } catch (e) {}
      if (!old || typeof old.t !== 'number' || !(Math.abs(Date.now() - old.t) < 10000)) ss.removeItem(k);
    }
  } catch (e) {}
  if (w.parent === w || typeof w.fetch !== 'function') return;
  function seen() { return d.visibilityState === 'visible'; }
  function same(a, b) { return a === b || (!!a && !!b && a.m === b.m && a.s === b.s); }
  function later(ms) { return new Promise(function (r) { w.setTimeout(r, ms); }); }
  function read() {
    return w.fetch(ask, { cache: 'no-store' }).then(function (r) {
      if (r.status === 404) return null;
      if (r.status === 410) return false;
      return r.ok ? r.json().then(function (j) { return j && typeof j.m === 'number' && typeof j.s === 'number' ? { m: j.m, s: j.s } : undefined; }) : undefined;
    }).catch(function () { return undefined; });
  }
  async function check() {
    var a = await read();
    if (a === false) { done = true; return; }
    if (a === undefined || same(a, last)) return;
    for (var n = 0; n < tries; n++) {
      await later(settle);
      if (!seen()) return;
      var b = await read();
      if (b === false) { done = true; return; }
      if (b === undefined) return;
      if (!same(a, b)) { a = b; continue; }
      if (b === null) { last = null; if (!told) { told = true; w.parent.postMessage({ ccb: 'preview-gone' }, '*'); } return; }
      try { w.sessionStorage.setItem(key, JSON.stringify({ x: w.scrollX, y: w.scrollY, t: Date.now() })); } catch (e) {}
      done = true;
      if (loc.pathname === at) loc.reload(); else loc.replace(home + at);
      return;
    }
  }
  function arm() { if (!timer && !busy && !done && seen()) timer = w.setTimeout(tick, every); }
  function tick() {
    timer = 0; if (!seen()) return;
    busy = true;
    var end = function () { busy = false; arm(); };
    check().then(end, end);
  }
  d.addEventListener('visibilitychange', function () { if (seen()) arm(); else if (timer) { w.clearTimeout(timer); timer = 0; } });
  arm();
}
const REFRESH_SRC = String(pageRefresh);
// f 是 resolve() 给的 { real, mtime, size, at }：发出去时这个文件的样子（页面里的脚本拿它比）、请求的路径 at（以后都问这个路径，页面自己 pushState 改了地址也不跟着走）。
// 滚动位置存在 sessionStorage 里，同一个标签页里同源的页面都读得到（每个文件夹的钥匙编号不同，源是同一个预览端口）：
// 所以键里不放路径和编号，放 tag = 文件真身对一个进程内随机钥匙的 HMAC 前 16 位，别的页面拿到键也推不出编号（12/1 审查第 1 条）
const SCROLL_SALT = crypto.randomBytes(16);
const scrollTag = (real) => crypto.createHmac('sha256', SCROLL_SALT).update(String(real)).digest('hex').slice(0, 16);
const lit = (v) => JSON.stringify(v).replace(/[^\x20-\x7e]|[<>&]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));   // 进页面的字面量只用 ASCII，也拼不出 </script>
export const refreshHook = (f) => '<script>(' + REFRESH_SRC + ')(window,' + lit({ m: f.mtime, s: f.size }) + ',' + REFRESH_EVERY + ',' + REFRESH_SETTLE + ',' + REFRESH_TRIES + ',' + lit(String(f.at)) + ',' + lit(scrollTag(f.real)) + ');</script>';
// 和 pageRefresh 一样，函数源码直接进网页，只用 ASCII。悬停只画在本页，点了才回传。
export function pagePick(w, armMs) {
  if (w.parent === w) return;
  const doc = w.document, post = (data) => w.parent.postMessage(data, '*');
  let until = 0, timer, alt = false, pointer, mouse, hover, box, label, style;
  const armed = () => w.Date.now() < until;
  const kinds = { button: '\u6309\u94ae', link: '\u94fe\u63a5', heading: '\u6807\u9898', image: '\u56fe\u7247',
    tag: '\u6807\u7b7e', para: '\u6bb5\u843d', input: '\u8f93\u5165\u6846', other: '\u5176\u4ed6' };
  function kindOf(el) {
    const tag = el.tagName.toLowerCase(), role = el.getAttribute('role');
    if (tag === 'input') return /^(button|submit|reset)$/.test(el.type) ? 'button' : 'input';
    if (tag === 'textarea' || tag === 'select') return 'input';
    if (tag === 'button' || role === 'button') return 'button';
    if (tag === 'a') return 'link';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (/^(img|svg|picture|canvas)$/.test(tag) || role === 'img') return 'image';
    if (tag === 'li') return 'tag';
    if (tag === 'p') return 'para';
  }
  function describe(target) {
    if (target?.nodeType !== 1) return null;
    let el = target, kind;
    while (el && el !== doc.body && el !== doc.documentElement) {
      kind = kindOf(el);
      if (kind) break;
      el = el.parentElement;
    }
    if (!kind) { el = target; kind = 'other'; }
    if (!el || el === doc.body || el === doc.documentElement) return null;
    // First non-blank attribute: a blank aria-label must not hide a real title, nor stop the climb to the button (12/16 Astra round 2 #7, round 3 #2)
    const first = (e, ...ks) => { for (const k of ks) { const v = (e.getAttribute(k) || '').trim(); if (v) return v; } return ''; };
    if (kind === 'image' && !first(el, 'aria-label', 'alt', 'title')) {
      for (let up = el.parentElement; up && up !== doc.body && up !== doc.documentElement; up = up.parentElement) {
        const k = kindOf(up);
        if (k === 'button' || k === 'link') { el = up; kind = k; break; }
      }
    }
    const text = kind === 'image' ? first(el, 'aria-label', 'alt', 'title')
      : kind === 'input' ? first(el, 'aria-label', 'placeholder', 'name')
      : el.tagName === 'INPUT' ? el.value : el.innerText;
    // Icon-only button / link: no visible text, the name lives in aria-label / title (12/16 second reviews: otherwise two different icon buttons both quote as empty and the second is taken as a duplicate)
    const name = (text || '').trim() || (kind === 'button' || kind === 'link' ? first(el, 'aria-label', 'title') : '');
    return { kind, text: (name || '').slice(0, 2000), rect: el.getBoundingClientRect() };
  }
  function draw() {
    const hit = style?.enabled !== false && (alt || armed()) && describe(hover);
    if (!hit) { if (box) box.hidden = true; return; }
    if (!box) {
      const host = doc.createElement('div');
      host.setAttribute('data-ccb-pick', '');
      host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;overflow:hidden!important';
      box = doc.createElement('div'); label = doc.createElement('span');
      box.style.cssText = 'position:absolute;pointer-events:none';
      label.style.cssText = 'position:absolute;left:-2px;padding:4px 6px;font:11px/1 monospace;white-space:nowrap;max-width:min(320px,90vw);overflow:hidden;text-overflow:ellipsis';
      box.appendChild(label);
      host.attachShadow({ mode: 'closed' }).appendChild(box);
      doc.documentElement.appendChild(host);
    }
    const r = hit.rect;
    box.hidden = false;
    Object.assign(box.style, { left: r.left - 3 + 'px', top: r.top - 3 + 'px', width: r.width + 6 + 'px', height: r.height + 6 + 'px',
      borderRadius: style?.radius, outline: '2px solid ' + (style?.accent || 'currentColor') });
    const right = r.left > w.innerWidth / 2;
    Object.assign(label.style, { top: r.top < 27 ? '5px' : '-24px', left: right ? 'auto' : '-2px', right: right ? '-2px' : 'auto',
      background: style?.hud, color: style?.ink, borderRadius: style?.badge });
    label.textContent = (style?.kinds || kinds)[hit.kind] + '\u300c' + (hit.text.trim() || style?.empty || '\uff08\u6ca1\u6709\u6587\u5b57\uff09') + '\u300d';
  }
  function arm(on) {
    w.clearTimeout(timer);
    until = on ? w.Date.now() + armMs : 0;
    if (on) timer = w.setTimeout(() => arm(false), armMs);
    draw();
  }
  w.addEventListener('message', (e) => {
    if (!e.isTrusted || e.source !== w.parent || !e.data) return;
    if (e.data.ccb === 'preview-arm') arm(e.data.on === true);
    if (e.data.ccb === 'preview-pick-style') { style = e.data; draw(); }
    if (e.data.ccb === 'preview-alt') { alt = e.data.down === true; draw(); }
  });
  function setAlt(down, press = false) {
    if (alt === down && !press) return;
    alt = down;
    post({ ccb: 'preview-alt', down });
    draw();
  }
  for (const type of ['keydown', 'keyup']) w.addEventListener(type, (e) => {
    if (e.isTrusted && e.key === 'Alt' && !e.repeat) setAlt(type === 'keydown');
  }, true);
  w.addEventListener('blur', () => { pointer = mouse = hover = null; setAlt(false); draw(); });
  w.addEventListener('mousemove', (e) => {
    if (!e.isTrusted || (hover === e.target && alt === e.altKey)) return;
    hover = e.target;
    if (alt !== e.altKey) setAlt(e.altKey);
    else if (alt || armed()) draw();
  }, true);
  w.addEventListener('mouseout', (e) => { if (!e.relatedTarget) { hover = null; draw(); } }, true);
  w.addEventListener('scroll', draw, true);
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) w.addEventListener(type, (e) => {
    if (!e.isTrusted || e.button !== 0 || style?.enabled === false) return;
    if (type === 'pointerdown') { pointer = e; mouse = null; if (e.altKey) setAlt(true, true); }
    if (type === 'mousedown') { mouse = e; if (!pointer && e.altKey) setAlt(true, true); }
    if (armed()) stop(e);
  }, true);
  w.addEventListener('click', (e) => {
    if (!e.isTrusted || style?.enabled === false) return;
    const owned = e.defaultPrevented || pointer?.defaultPrevented || mouse?.defaultPrevented;
    pointer = mouse = null;
    const once = armed();
    if (!once && !e.altKey) return;
    if (!once && owned) { post({ ccb: 'preview-pick-owned' }); return; }
    stop(e);
    if (once) arm(false);
    const hit = describe(e.target);
    if (!hit) { if (once) post({ ccb: 'preview-pick-empty' }); return; }
    const { kind, text, rect: r } = hit;
    const pos = { x: Math.round(r.left + w.scrollX), y: Math.round(r.top + w.scrollY), w: Math.round(r.width), h: Math.round(r.height) };
    post({ ccb: 'preview-pick', kind, text, pos });
  }, true);
}
export const pickHook = () => '<script>(' + pagePick + ')(window,30000);</script>';
// 远程预览（server.mjs 的 /rp/）走 serveFile 的默认 hooks，只有 ESC_HOOK
export const pageHooks = (f) => [ESC_HOOK, refreshHook(f), pickHook()];
export function withHook(html, hooks = [ESC_HOOK]) {
  const add = hooks.join(''), i = html.toLowerCase().lastIndexOf('</body');   // 最后一个 </body> 前面；没有就接在末尾
  return i < 0 ? html + add : html.slice(0, i) + add + html.slice(i);
}
const stampOf = (st) => ({ m: st.mtimeMs, s: st.size });
const stampAt = (p) => { try { return stampOf(fs.statSync(p)); } catch { return null; } };   // 图集每一格发出去时的样子（界面拿它当底，开图集到第一次问之间改的也换）   // 「变了没有」只看这两个数：mtime（毫秒，带小数）和字节数

const inside = (root, p) => p === root || p.startsWith(root + path.sep);
// ── 真身和「哪些文件夹不往下钻」：本机预览（这个文件）和手机远程预览（server.mjs 的 rpResolve / rpGallery）共用这一份（11/25 起）。
// 之前两边各一份：远程 11/22 修了大小写和 firmlink，本机这边还是 JS 版 realpathSync + 按字面比主目录，交付里把主目录换个大小写、或写成 firmlink 写法就拿到往下钻的钥匙。
export const FIRM = '/System/Volumes/Data';               // macOS 的数据卷：/Users、/private、/Volumes 这些在它下面另有一份同一个东西的写法（firmlink）
export const idOf = (p) => { try { const s = fs.statSync(p, { bigint: true }); return s.dev + ':' + s.ino; } catch { return ''; } };
// 真身：realpathSync.native 收掉链接和大小写（JS 版 realpathSync 照抄给的大小写）；firmlink 别名它收不掉，去掉前缀后是同一个东西（dev+ino）就用去掉前缀的那个。不在就抛错
export function canon(p) {
  const r = fs.realpathSync.native(p);
  if (!r.startsWith(FIRM + '/')) return r;
  const id = idOf(r);
  try { const t = fs.realpathSync.native(r.slice(FIRM.length)); if (id && idOf(t) === id) return t; } catch {}
  return r;
}
// 顶层：只看字符串的纯函数，dir 要是 canon() 给的真身。去掉 FIRM 前缀后，/private 和 /Volumes 下面 3 段以内（/private/tmp、外接盘根 /Volumes/T7）、
// 其余 2 段以内（/tmp、/Users、/）算顶层；数据卷下没有短写法的也按去掉前缀算（/System/Volumes/Data/mnt 也是顶层）
export function isTop(dir) {
  const top = dir === FIRM ? '/' : dir.startsWith(FIRM + '/') ? dir.slice(FIRM.length) : dir;
  return top.split(path.sep).length <= (/^\/(private|Volumes)\//.test(top) ? 3 : 2);
}
// 主目录和它的上层：[主目录, 上一级, …, /] 的 dev+ino，按 dev+ino 比（换大小写、firmlink 别名都认得出），每次现查。home 要是 canon() 给的真身
export const homeIds = (home) => { const ids = []; for (let a = home; ; a = path.dirname(a)) { ids.push(idOf(a)); if (a === path.dirname(a)) return ids; } };

// 手机远程（C1，11/21）也用这几样：远程端口发对话里出现过的单个文件时，类型表、文本上限、发法（Range、HTML 加 Esc 那段）和本机一样
export const mimeOf = (ext) => MIME[String(ext).toLowerCase()] || null;
export { TEXT_MAX };
export function readText(real, size, fd0) {      // 文本类最多读 TEXT_MAX 给界面；读不了回 null。fd0：调用方已经打开、核过的 fd（远程预览），从它读、不关
  const buf = Buffer.alloc(Math.min(size, TEXT_MAX)); let fd = fd0;
  try { if (fd === undefined) fd = fs.openSync(real, 'r'); fs.readSync(fd, buf, 0, buf.length, 0); } catch { return null; } finally { if (fd0 === undefined && fd !== undefined) fs.closeSync(fd); }
  return { text: buf.toString('utf8'), truncated: size > TEXT_MAX };
}
// f = { real, type, size, fd? }；extra 是另加的响应头（远程加 CSP 沙盒）。
// f.fd（远程预览，11/22）：调用方已经打开、核过是同一个文件的 fd，从它读、发完关掉，不再按 f.real 打开；没有 fd 时和以前一样按路径打开（本机预览）
// hooks：不给 = 只有 ESC_HOOK（远程预览）。本机预览给 pageHooks(f)，再加自动刷新和指认。
export function serveFile(req, res, f, extra = {}, hooks = [ESC_HOOK]) {
  const own = f.fd !== undefined, done = () => { if (own) try { fs.closeSync(f.fd); } catch {} };
  const head = {
    'content-type': f.type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',            // 页面去外网取东西时不把带编号的网址带出去
    'accept-ranges': 'bytes', ...extra,
  };
  if (f.type.startsWith('text/html')) {          // 网页整份发（不按段），末尾带上 Esc。本机另加自动刷新和指认。
    let body; try { body = Buffer.from(withHook(fs.readFileSync(own ? f.fd : f.real, 'utf8'), hooks), 'utf8'); } catch { done(); res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); return res.end('404'); }
    done();
    delete head['accept-ranges']; head['content-length'] = body.length;
    res.writeHead(200, head); return res.end(req.method === 'HEAD' ? undefined : body);
  }
  // 音视频要按段取（WebKit 的 <video> / <audio> 先要 bytes=0-1，不回 206 就不播）
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0, end = f.size - 1, code = 200;
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = +m[1]; if (m[2]) end = Math.min(+m[2], end); } else { start = Math.max(0, f.size - +m[2]); }
    if (start > end || start >= f.size) { done(); res.writeHead(416, { 'content-range': `bytes */${f.size}` }); return res.end(); }
    code = 206; head['content-range'] = `bytes ${start}-${end}/${f.size}`;
  }
  head['content-length'] = f.size ? end - start + 1 : 0;
  res.writeHead(code, head);
  if (req.method === 'HEAD' || !f.size) { done(); return res.end(); }
  const rs = fs.createReadStream(f.real, own ? { fd: f.fd, start, end } : { start, end });   // 给了 fd 时读它、读完自己关（autoClose）
  if (own) res.on('close', () => rs.destroy());
  rs.on('error', () => res.destroy()).pipe(res);
}

// 一个文件夹里能排成图集的图和视频（本机预览的 gallery() 和手机远程的文件夹图集共用，C1.1）。只看第一层；点开头的不列；
// 达标线：至少 GALLERY_MIN 个、占文件的 GALLERY_SHARE 以上；按数字排，最多 GALLERY_MAX 个。
// direct：只认文件夹里真放着的文件（真身就是 文件夹/名字，链接一律不列）；不给时和本机一样，链接指到文件夹里面的照列
export function listGallery(dir, { direct = false } = {}) {
  let names; try { names = fs.readdirSync(dir); } catch { return { error: 'missing' }; }
  let files = 0; const media = [];
  for (const name of names) {
    if (name.startsWith('.')) continue;
    let real, st; try { real = canon(path.join(dir, name)); st = fs.statSync(real); } catch { continue; }
    if (!st.isFile()) continue;
    files++;
    const kind = kindOf(path.extname(real).slice(1));
    if (isMedia(kind) && (direct ? real === path.join(dir, name) : inside(dir, real))) media.push({ name, kind, real });
  }
  if (media.length < GALLERY_MIN || media.length < files * GALLERY_SHARE) return { error: 'no-preview' };
  media.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));   // 01、02、…、10：按数字排，不是按字母排
  const shown = media.slice(0, GALLERY_MAX);
  return { total: media.length, truncated: media.length > shown.length, media: shown };
}

// 画布（11/24 定：默认摆成画布；网格版另放一个按钮）：一次交付里有 2 个以上网页时，
// 所有网页按真尺寸活着摆在一张画布上，点一个推近（界面在 ui.html 的 renderCanvas）。这里只定「哪些网页、叫什么、按手机还是浏览器的框摆」。
const CANVAS_MIN = 2, CANVAS_MAX = 12;            // 至少 2 个网页才摆画布；最多 12 个活的 iframe，多出来的只报个数（more）
const CANVAS_HEAD = 64 * 1024;                    // 每页只读开头 64 KiB 取标题和说明：几 MB 的单文件网页不整份读
const PHONE_NAME = /phone|mobile|(?<![a-z])ios(?![a-z])|手机/i;      // 没写 <meta name="ccb:frame"> 时，文件名里有这几个词就按手机框摆；ios 只认整词（scenarios、studios 不算）
const isPage = (kind) => kind === 'page';
const byNumber = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });   // v2 在 v10 前面
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', middot: '·', hellip: '…' };
const ch = (n) => (n > 0 && n < 0x110000 && !(n >= 0xd800 && n < 0xe000) ? String.fromCodePoint(n) : '');
const unent = (t) => t.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, d, x, w) => (d ? ch(+d) : x ? ch(parseInt(x, 16)) : Object.hasOwn(NAMED, w.toLowerCase()) ? NAMED[w.toLowerCase()] : m));   // 只认 NAMED 自己的键：&constructor; 这种原型上的名字照原样留着
const clean = (t, n) => Array.from(unent(String(t || '')).replace(/\s+/g, ' ').trim()).slice(0, n).join('');   // 按字符截（Array.from），不切半个 emoji
// 一页的标签：<title>、<meta name="description">、<meta name="ccb:frame">（phone / browser）。只看开头 CANVAS_HEAD 字节；读不了回 null
export function pageMeta(real, name = path.basename(real)) {
  const buf = Buffer.alloc(CANVAS_HEAD); let n = 0, fd;
  try { fd = fs.openSync(real, 'r'); n = fs.readSync(fd, buf, 0, CANVAS_HEAD, 0); } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
  const head = buf.subarray(0, n).toString('utf8');
  const t = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head);
  const meta = {};
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const at = {}; for (const a of m[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) at[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4];
    const k = (at.name || '').toLowerCase(); if (k && at.content !== undefined && !(k in meta)) meta[k] = at.content;
  }
  const fr = String(meta['ccb:frame'] || '').trim().toLowerCase();
  return { title: t ? clean(t[1], 160) : '', note: clean(meta.description, 240), frame: fr === 'phone' || fr === 'browser' ? fr : PHONE_NAME.test(name) ? 'phone' : 'browser' };
}
// 「这一层的版本」：名字是 vN.html / vN.htm，真身是网页、在这个文件夹里、是普通文件；几个名字指到同一个真身（v2 链到 v1）只算一个，留按数字排在前面的名字。
// 链到 .txt 的 vN.html 不算（不然两个链到文本的 vN 就让比例门槛失效）。versionsOf() 和 listCanvas() 的版本例外共用这一个判断；回按数字排的文件名
const VERSION = /^v\d+\.html?$/i;
function versionsIn(root, names) {
  const seen = new Set(), out = [];
  for (const n of names.filter((x) => VERSION.test(x)).sort(byNumber)) {
    let r; try { r = canon(path.join(root, n)); if (!fs.statSync(r).isFile()) r = null; } catch { r = null; }
    if (r && inside(root, r) && isPage(kindOf(path.extname(r).slice(1))) && !seen.has(r)) { seen.add(r); out.push(n); }
  }
  return out;
}
// 一个文件夹能不能摆成画布（本机预览的 canvas() 用）。不管图集，调用方先问 gallery()（folder() 就是这样），这里不再扫一遍图。
// 只看第一层的 .html / .htm；点开头的不列；符号链接要真身还在这个文件夹里才算网页。这一层有 package.json 或 .git 的不摊开（不把整个项目仓库摊开）。
// 成为画布：至少 CANVAS_MIN 个网页，并且网页占第一层文件（不算点开头的、不算文件夹）的一半以上，或者这一层有 CANVAS_MIN 个以上 vN.html
// （版本文件夹：旁边常放 SPEC.md、STATE.md 和脚本，不受比例限制）。~/Desktop 这种放成品的地方网页占不到一半，照旧进访达。按数字排，最多 CANVAS_MAX 个，多出来的写进 more。
// dir 要是真身（register 给的就是）：比的是 realpath 以后还在不在 dir 里面
export function listCanvas(dir) {
  let names; try { names = fs.readdirSync(dir); } catch { return { error: 'missing' }; }
  if (names.includes('package.json') || names.includes('.git')) return { error: 'no-preview' };
  const pages = []; let files = 0;
  for (const name of names) {
    if (name[0] === '.') continue;                                     // 点开头的（.DS_Store、.env）不摆，也不算进文件数
    let real, st; try { real = canon(path.join(dir, name)); st = fs.statSync(real); } catch { continue; }
    if (!st.isFile()) continue;
    files++;
    if (isPage(kindOf(path.extname(real).slice(1))) && inside(dir, real)) pages.push({ name, real });
  }
  if (pages.length < CANVAS_MIN) return { error: 'no-preview' };
  const versions = versionsIn(dir, names).length;
  if (!(pages.length * 2 > files || versions >= CANVAS_MIN)) return { error: 'no-preview' };   // 网页没过半，又不是版本文件夹
  pages.sort((a, b) => byNumber(a.name, b.name));
  const shown = pages.slice(0, CANVAS_MAX).map((p) => ({ ...p, ...(pageMeta(p.real, p.name) || { title: '', note: '', frame: PHONE_NAME.test(p.name) ? 'phone' : 'browser' }) }));
  return { total: pages.length, more: pages.length - shown.length, pages: shown };
}
// 一页是 vN.html 时，同一层的 v1…vK（ui-workbench 的版本，11/24 SPEC 入口第 3 条「并排看全部版本」）：按数字排的文件名；不到 2 个回 null。
// 超过 CANVAS_MAX 个时留最新的 CANVAS_MAX 个（比版本，最新的那几个最要紧）
function versionsOf(root, entry) {
  if (!VERSION.test(entry)) return null;
  let names; try { names = fs.readdirSync(root); } catch { return null; }
  const vs = versionsIn(root, names);
  return vs.length >= CANVAS_MIN ? vs.slice(-CANVAS_MAX) : null;
}

export function startPreview({ port, home, log = () => {} }) {
  const byId = new Map();                         // 编号 → { root, entry, shallow }
  const byFile = new Map();                       // 文件真身 → 编号（同一个文件再点，网址不变）
  let bound = 0;

  // 页面就在主目录或更上层（/Users、/）、或者在顶层（/tmp 的真身 /private/tmp、外接盘根 /Volumes/T7）时，只发和它同一层的文件，不往下钻：
  // 不然一张页面就能读走整个主目录、整块盘。主目录和上层按 dev+ino 比，顶层看 isTop，和远程预览是同一份；root 是 canon() 给的真身，home 是 server.mjs 传来的真身
  const isShallow = (root) => homeIds(home).includes(idOf(root)) || isTop(root);
  const evict = () => { while (byId.size > KEEP) { const old = byId.keys().next().value; const it = byId.get(old); byId.delete(old); byFile.delete(path.join(it.root, it.entry)); } };
  // 一个文件夹一把钥匙：图集里这个文件夹的每一张图共用它（entry 空着，byFile 的键就是文件夹自己）
  function claimDir(root) {
    let id = byFile.get(root);
    if (!id || !byId.has(id)) { id = crypto.randomBytes(16).toString('hex'); byId.set(id, { root, entry: '', shallow: isShallow(root) }); byFile.set(root, id); evict(); }
    return id;
  }
  const mediaUrl = (id, name) => `http://127.0.0.1:${bound}/${id}/${encodeURIComponent(name)}`;

  // 一个文件夹 → 图集。多半是图 / 视频才算（见 GALLERY_SHARE）；主目录、/tmp 这种顶层不当图集。
  // 列文件的规矩和 resolve() 一致：点开头的不列，符号链接指到文件夹外面的不列（列出来也是 404）。
  function gallery(dir) {
    if (!bound) return { ok: false, error: 'not-ready' };
    if (isShallow(dir)) return { ok: false, error: 'no-preview' };
    const g = listGallery(dir); if (g.error) return { ok: false, error: g.error };
    const id = claimDir(dir);
    return { ok: true, kind: 'gallery', name: path.basename(dir), dir, total: g.total, truncated: g.truncated,
      items: g.media.map((m) => ({ name: m.name, kind: m.kind, url: mediaUrl(id, m.name), stamp: stampAt(m.real) })) };
  }

  // 一批文件 → 图集（一条交付里写了好几个图片路径）。不在了的、不是图 / 视频的、点开头的跳过，同一个文件只放一次；
  // 同一个文件夹里的图共用一把钥匙。
  function registerMany(files) {
    if (!bound) return { ok: false, error: 'not-ready' };
    const seen = new Set(), items = []; let skipped = 0;
    for (const f of files) {
      let real, st; try { real = canon(f); st = fs.statSync(real); } catch { skipped++; continue; }
      const kind = kindOf(path.extname(real).slice(1)), name = path.basename(real);
      if (!st.isFile() || !isMedia(kind) || name.startsWith('.')) { skipped++; continue; }
      if (seen.has(real)) continue; seen.add(real);
      if (items.length < GALLERY_MAX) items.push({ name, kind, url: mediaUrl(claimDir(path.dirname(real)), name), dir: path.dirname(real), stamp: stampOf(st) });
    }
    if (!items.length) return { ok: false, error: 'no-preview' };
    return { ok: true, kind: 'gallery', total: seen.size, truncated: seen.size > items.length, skipped, items };
  }

  // 一个文件夹 → 画布（图集不成立时才问到这里）。和 gallery() 一样：主目录、/tmp 这种顶层不摊开；一个文件夹一把钥匙，每页的网址走预览端口（发 HTML 时带 ESC_HOOK）
  function canvas(dir) {
    if (!bound) return { ok: false, error: 'not-ready' };
    if (isShallow(dir)) return { ok: false, error: 'no-preview' };   // 主目录、/tmp 不摊开
    const c = listCanvas(dir); if (c.error) return { ok: false, error: c.error };
    const id = claimDir(dir);
    return { ok: true, kind: 'canvas', name: path.basename(dir), dir, total: c.total, more: c.more,
      items: c.pages.map((p) => ({ name: p.name, title: p.title, note: p.note, frame: p.frame, url: mediaUrl(id, p.name), dir })) };
  }
  // 文件夹：先看是不是图集，图集不成立（no-preview）再看是不是画布；别的错（not-ready、missing）照原样回
  const folder = (dir) => { const g = gallery(dir); return g.ok || g.error !== 'no-preview' ? g : canvas(dir); };

  // 一批文件 → 画布（一条交付里写了好几个网页路径，界面的「画布 · N 个」）。一张画布 = 一个文件夹 = 一把钥匙：画布上的 iframe 同源、没有 sandbox，
  // 一个网页读得到兄弟 iframe 的网址，网址里就是那个文件夹的钥匙，所以只摆同一个文件夹（按真身）里的网页。按真身所在的文件夹分组，摆网页最多的那组
  // （一样多时取正文里先出现的那组）；别的文件夹的网页不发钥匙、不读标题，只把个数写进 otherDirs。
  // 组里按给的顺序摆（和 registerMany 一样，正文里怎么排就怎么摆）；不在了的、不是网页的、点开头的跳过，同一个文件只放一次，最多 CANVAS_MAX 个。
  // 摆不出 2 个回 no-preview；网页够数、只是分在几个文件夹里时带 split（服务据此说明为什么）
  function registerCanvas(files) {
    if (!bound) return { ok: false, error: 'not-ready' };
    const seen = new Set(), groups = new Map(); let skipped = 0;
    for (const f of files) {
      let real, st; try { real = canon(f); st = fs.statSync(real); } catch { skipped++; continue; }
      const name = path.basename(real), dir = path.dirname(real);
      if (!st.isFile() || !isPage(kindOf(path.extname(real).slice(1))) || name.startsWith('.')) { skipped++; continue; }
      if (seen.has(real)) continue;                                  // 同一个文件只放一次
      seen.add(real);
      let g = groups.get(dir); if (!g) groups.set(dir, (g = []));    // 按真身所在的文件夹分组
      g.push({ name, real, dir });
    }
    let pick = [];
    for (const g of groups.values()) if (g.length > pick.length) pick = g;   // Map 按放进去的顺序走；用 > 不用 >=：一样多时留先出现的那组
    const keep = []; let more = 0;
    for (const p of pick) {
      if (keep.length >= CANVAS_MAX) { more++; continue; }
      const m = pageMeta(p.real, p.name); if (!m) { skipped++; continue; }   // 读不了的跳过，后面的补上
      keep.push({ ...p, m });
    }
    if (keep.length < CANVAS_MIN) return { ok: false, error: 'no-preview', split: groups.size > 1 && seen.size >= CANVAS_MIN };
    return { ok: true, kind: 'canvas', total: keep.length + more, more, otherDirs: seen.size - pick.length, skipped,
      items: keep.map((p) => ({ name: p.name, ...p.m, url: mediaUrl(claimDir(p.dir), p.name), dir: p.dir })) };
  }

  // 一个文件 → 预览网址和类型。只认真实存在、类型在 KIND 表里的普通文件，按符号链接的真身算。文本类顺带读出内容（最多 TEXT_MAX）。
  // 文件夹交给 folder()：多半是图 / 视频的是图集，第一层网页过半（或有 2 个以上 vN.html）的是画布，其余照旧 no-preview，界面改走 /api/open。
  function register(file) {
    let real, st;
    try { real = canon(file); st = fs.statSync(real); } catch { return { ok: false, error: 'missing' }; }
    const kind = st.isFile() ? kindOf(path.extname(real).slice(1)) : null;
    if (!kind) return st.isDirectory() ? folder(real) : { ok: false, error: 'no-preview' };
    if (!bound) return { ok: false, error: 'not-ready' };
    let id = byFile.get(real);
    if (!id || !byId.has(id)) {
      id = crypto.randomBytes(16).toString('hex');
      const root = path.dirname(real);
      byId.set(id, { root, entry: path.basename(real), shallow: isShallow(root) }); byFile.set(real, id);
      evict();
    }
    const it = byId.get(id);
    const r = { ok: true, kind, url: `http://127.0.0.1:${bound}/${id}/${encodeURIComponent(it.entry)}`, name: it.entry, dir: it.root, stamp: stampOf(st) };   // stamp：界面拿它比「变了没有」（图、PDF、音视频、文本）
    if (kind === 'text' || kind === 'markdown') {
      // 正文和 stamp 取自同一个打开着的文件：原来先 stat 再按路径打开，中间被换成同样大小的另一版时，回的是旧版的 stamp 配新版的正文，
      // 界面把新版记成旧版，文件改回旧版时就一直显示新版（12/16 Astra 第二轮第 4 条）。读的时候被原地改了（读前读后 fstat 不一样）：
      // 正文可能是半截的，stamp 给一个对不上任何一版的，界面下一轮再读
      // O_NONBLOCK：stat 以后被换成命名管道（FIFO）时 open 不卡住，接着按「不是普通文件」回 missing（12/16 Opus 第三轮小问题 4，旧底就有）
      let fd; try { fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); } catch { return { ok: false, error: 'missing' }; }
      try {
        const a = fs.fstatSync(fd); if (!a.isFile()) return { ok: false, error: 'missing' };
        const t = readText(real, a.size, fd), b = fs.fstatSync(fd);
        if (!t) return { ok: false, error: 'missing' };
        r.text = t.text; r.truncated = t.truncated;
        r.stamp = a.mtimeMs === b.mtimeMs && a.size === b.size ? stampOf(b) : { m: -1, s: -1 };
      } catch { return { ok: false, error: 'missing' }; } finally { fs.closeSync(fd); }
    }
    if (kind === 'page') { const vs = versionsOf(it.root, it.entry); if (vs) r.versions = vs; }   // vN.html 有兄弟版本：界面顶栏放「并排看全部版本」
    return r;
  }

  // 请求路径 /<编号>/<文件夹里的相对路径> → 磁盘上的真身；不合规矩的一律 null（对外都是 404，不说为什么）
  // loose（12/1）：只给 stat()（界面问「变了没有」）用，MIME 表外但能预览的类型（yaml、py 这类，register() 直接读内容给界面）也认；预览端口上一律不 loose
  function resolve(pathname, loose = false) {
    const segs = pathname.split('/').slice(1);
    const it = byId.get(segs.shift());
    if (!it || !segs.length) return null;
    let parts;
    try { parts = segs.map((s) => decodeURIComponent(s)); } catch { return null; }
    if (parts.some((s) => !s || /[\\/\0]/.test(s))) return null;                     // 空段、带斜杠的
    // 点开头的（..、.git、.env、.ssh）都不发。只有一个例外：loose（界面问「变了没有」）问的正是他点开的那个文件本身（.eslintrc.json 这类，register() 认它）（12/1 审查第 2 条）
    if (parts.some((s) => s.startsWith('.')) && !(loose && it.entry && parts.length === 1 && parts[0] === it.entry)) return null;
    if (it.shallow && parts.length > 1) return null;
    let real;
    try { real = canon(path.join(it.root, ...parts)); } catch { return null; }
    if (!inside(it.root, real)) return null;                                          // 符号链接指到文件夹外面
    const type = MIME[path.extname(real).slice(1).toLowerCase()];
    let st; try { st = fs.statSync(real); } catch { return null; }
    return (type || (loose && kindOf(path.extname(real).slice(1)))) && st.isFile() ? { real, type, size: st.size, mtime: st.mtimeMs, at: pathname } : null;
  }

  function sendStamp(req, res, f) {
    const body = JSON.stringify(stampOf({ mtimeMs: f.mtime, size: f.size }));
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(body) });
    res.end(req.method === 'HEAD' ? undefined : body);
  }
  // 界面问「这几个文件变了没有」（server.mjs 的 /api/preview/stat；图、PDF、音视频、文本、图集里没法塞脚本，由界面每 1.5 秒问）：
  // 只认这个预览端口发出去的网址，回 { m, s }；编号认得、但文件不在了（或钥匙外、类型不认）回 null，界面只对 null 写「已被删除」；
  // 不是这个端口的、编号不认得的（一次开了 64 个以上的预览被挤掉、服务重启过）回 false：「不知道」，界面不当成删了（12/1 审查第 6 条）
  const knownId = (pathname) => byId.has(String(pathname).split('/')[1]);
  function stat(url) {
    let u; try { u = new URL(String(url)); } catch { return false; }
    if (!bound || u.origin !== 'http://127.0.0.1:' + bound || !knownId(u.pathname)) return false;
    const f = resolve(u.pathname, true); return f ? stampOf({ mtimeMs: f.mtime, size: f.size }) : null;
  }

  const server = http.createServer((req, res) => {
    const nope = (code) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); res.end(String(code)); };
    if (req.headers.host !== '127.0.0.1:' + bound && req.headers.host !== 'localhost:' + bound) return nope(403);   // 挡 DNS 重绑定
    if (req.method !== 'GET' && req.method !== 'HEAD') return nope(405);
    let u, f;
    try { u = new URL(req.url, 'http://127.0.0.1'); f = resolve(u.pathname); } catch { return nope(400); }   // 网址解析不了（比如 `GET //[`）：以前异常逃出这里，和服务同一个进程，整个总控台跟着退出
    // 自动刷新（12/1）：页面里的脚本每秒问一次「这个文件变了没有」。同一个 resolve（同一把钥匙、同一张白名单），只回 mtime 和大小，不回内容；钥匙外、不在了的和取文件一样 404。
    // 编号不认得（被挤掉、服务重启过）回 410：页面停下不再问，不报「删了」（12/1 审查第 6 条）。只有 ?__m 分开回，取文件照旧一律 404
    if (u.searchParams.has('__m')) return f ? sendStamp(req, res, f) : nope(knownId(u.pathname) ? 404 : 410);
    if (!f) return nope(404);
    serveFile(req, res, f, {}, pageHooks(f));
  });

  // 端口被占（比如两份服务同时开着）就让系统随便给一个，预览照样能用
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE' && port) { log(`port ${port} busy, using a free one`); port = 0; server.listen(0, '127.0.0.1'); }
    else log(e.message);
  });
  server.on('listening', () => { bound = server.address().port; log(`http://127.0.0.1:${bound}`); });
  server.listen(port, '127.0.0.1');

  return { register, registerMany, registerCanvas, stat, port: () => bound };
}
