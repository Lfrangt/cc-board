/**
 * [INPUT]: 依赖 ../works.mjs（mediaOf / headOf / scanFile / scanWorks / worksView / THUMB_RE / volatile）。主目录换成 test/.tmp 下手搭的（不在 /private/tmp，算「不会被清掉」的位置），
 *          另在系统临时目录（/private/var/folders，算「会被清掉」）放一张图验「留一份」。图是脚本现画的 PNG，视频用 ffmpeg 现做 1 秒无声的（没有 ffmpeg 就跳过那几项并打印出来）。
 * [OUTPUT]: 逐项打印 ok / FAIL / SKIP，退出码 0 = 全过；最后打印执行了多少项。
 * [POS]: test/ 的「作品」索引单元测试：一个路径认成哪些作品（单张、文件夹图集、比稿网页、主目录 / 点开头 / node_modules / 不存在 / 相对路径不收）、交付的一句说明、
 *        读对话记录（同一条消息分几行拼起来、子 agent / 合成的 / 没结束的不算、半行等下次、续读只给新的、名字）、扫一遍（缩略图、留一份、跳过 subagents、记录被挪走后作品还在、
 *        预算用完留到下一趟、同一条消息被读成两半时后半段的图补进来）、给界面的样子（原件在 / 原件没了看留的那份 / 改过了看现在的并标出来 / 都没了只剩缩略图；界面不自己 stat）、
 *        跨块拼行（块边界切在中文字中间）、换了文件从头读（含大小时间都一样只有 inode 变了）、留一份的总量（先腾老的、腾了也放不下就不腾、共用一份按最新那次排队、账按盘上重算、
 *        被删的副本重新留、出 120 天删也不新留、上限 0 不留、散文件删、这段也定时落盘）、单跑锁（scan.lock，空锁、死 pid、pid 被重用）、SIGTERM 当场停、缩略图文件名的规矩、
 *        交付里写的那一级是链接（lk：单张 / 文件夹 / 上一层是链接不算 / 同一次交付也直接写了算直接写的；12/16 以前的旧索引重读一次补核、补核不新收、记录不在的一直算没核过）。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/works.test.mjs [works.mjs 的路径]      node test/works.test.mjs --mutants（造一批改坏的 works.mjs，每个都必须让本测试变红）
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import zlib from 'node:zlib'; import { spawn, spawnSync } from 'node:child_process'; import { pathToFileURL } from 'node:url';
const HERE0 = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE0, '../works.mjs'));

if (process.argv.includes('--mutants')) {
  const src = fs.readFileSync(SRC, 'utf8'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'works-mutants-'));
  for (const dep of ['remote.mjs', 'preview.mjs', 'firstprompt.mjs']) fs.copyFileSync(path.join(path.dirname(SRC), dep), path.join(dir, dep));   // works.mjs 的本地依赖原样拷过去
  const M = {
    'no-sidechain-skip':  [["o.isSidechain || ", '']],
    'no-synthetic-skip':  [["o.message.model === '<synthetic>' || ", '']],
    'no-concat':          [["if (pend && pend.id === id) pend.text += '\\n\\n' + text;", "if (false) pend.text += '';"]],
    'offset-to-eof':      [['st.offset = offset;', 'st.offset = stat.size;']],
    'no-shrink-reset':    [['const same = prev && stat.size >= prev.offset && ', 'const same = prev && ']],
    'no-ino':             [['(prev.ino === undefined || prev.ino === stat.ino)', 'true']],
    'no-carry':           [['if (nl < 0) { carry.push(Buffer.from(chunk.subarray(from))); break; }', 'if (nl < 0) { break; }']],
    'keep-no-budget':     [['if (keepBytes + need <= keepBudget) return true;', 'return true;']],
    'no-evict':           [['while (keepBytes + need > keepBudget && ledger.length && ledger[0].x.ts < ts) {', 'while (false) {']],
    'evict-newer-too':    [['if (o.x.ts >= ts) break; ', ''], ['ledger.length && ledger[0].x.ts < ts) {', 'ledger.length) {']],
    'room-waste':         [['if (keepBytes - can + need > keepBudget) return false;', '']],
    'no-join':            [['if (o) { o.x.its.push(it); if (w.ts > o.x.ts)', 'if (false) { if (w.ts > o.x.ts)']],
    'join-no-ts':         [['if (w.ts > o.x.ts) { o.x.ts = w.ts;', 'if (false) {']],
    'ts-first':           [['x.ts = Math.max(x.ts, w.ts);', 'x.ts = x.ts || w.ts;']],
    'no-missing-rekeep':  [['for (const it of x.its) delete it.kp;', '{}']],
    'keep-old-too':       [['const k = alive && w.ts >= cut && keepBudget > 0', 'const k = alive && keepBudget > 0']],
    'no-thumb-flush':     [['last = Date.now(); log(`thumbs ${made} kept ${kept}`); }', '}']],
    'early-no-ino':       [['prev.mtimeMs === stat.mtimeMs && (!prev.ino || prev.ino === stat.ino)) return prev;', 'prev.mtimeMs === stat.mtimeMs) return prev;']],
    'lock-empty-ok':      [['if (!pid && age < 30000) return { ok: false, pid: 0 };', '']],
    'sigterm-handler':    [["process.on('exit', free);", "process.on('exit', free); process.on('SIGTERM', () => process.exit(143));"]],
    'no-recount':         [['keepBytes += b; ledger.push({ rel, x, b });', 'ledger.push({ rel, x, b });']],
    'no-window-cleanup':  [['if (!x || !(x.ts >= cut)) {', 'if (!x) {']],
    'flat-keep':          [["export const keepRel = (it, raw) => it.id + '/' +", "export const keepRel = (it, raw) => it.id + '-' +"]],
    'keep-stray-ok':      [['if (!e.isDirectory()) { try { fs.rmSync(d, { force: true }); } catch {} continue; }', 'if (!e.isDirectory()) continue;']],
    'lock-never-busy':    [['return { ok: false, pid }; }', '}']],
    'lock-ignore-cmd':    [["if (r.status !== 0 || /works\\.mjs/.test(r.stdout || ''))", 'if (true)']],
    'cli-no-lock':        [['if (!L.ok) {', 'if (false) {']],
    'folder-items-hidden': [["const bad = (r) => hiddenPath(r, homeReal) || r.includes('/node_modules/');", 'const bad = () => false;']],
    'view-changed-null':  [['else if (o === 2) { v = it.p; ch = true; }', 'else if (false) {}']],
    'no-title':           [["if (o.type === 'custom-title' && typeof o.customTitle === 'string') { st.name = o.customTitle.slice(0, 80); continue; }", '']],
    'walk-deep':          [["if (depth < 1 && e.name !== 'subagents')", 'if (depth < 3)'], ["depth === 1) out.push(p)", 'depth >= 1) out.push(p)']],
    'no-hidden':          [["if (hiddenPath(real, homeReal) || real.includes('/node_modules/')) return [];", "if (real.includes('/node_modules/')) return [];"]],
    'no-node-modules':    [["if (hiddenPath(real, homeReal) || real.includes('/node_modules/')) return [];", 'if (hiddenPath(real, homeReal)) return [];']],
    'home-expands':       [['if (hids.includes(idOf(real)) || isTop(real)) return [];', 'if (isTop(real)) return [];']],
    'fid-path-only':      [["update(real + '\\0' + st.size + '\\0' + Math.floor(st.mtimeMs))", 'update(real)']],
    'no-fence':           [['if (/^\\s*```/.test(line)) { fence = !fence; continue; }', '']],
    'no-head-max':        [['slice(0, HEAD_MAX)', 'slice(0, 1000)']],
    'no-more-paths':      [["for (const m of String(text || '').matchAll(MORE_RX))", 'for (const m of [])']],
    'more-paths-anywhere': [['const MORE_RX = /(^|[\\s(（「『【“:：，,*])', 'const MORE_RX = /(^|.)']],
    'keep-everything':    [['if (!volatile(it.p)) return null;', ''], ['if (it.kp === undefined && volatile(it.p))', 'if (it.kp === undefined)'], ['if (it.th !== undefined && (it.kp !== undefined || !volatile(it.p))) continue;', 'if (it.th !== undefined && it.kp !== undefined) continue;']],
    'no-keep':            [['if (it.kp === undefined && volatile(it.p))', 'if (false)']],
    'no-budget':          [['if (Date.now() - t1 >= budgetMs) { pending++; continue; }', '']],
    'no-merge':           [['const old = c.works[key],', 'const old = null,']],
    'view-trusts-path':   [['const o = it.o === undefined ? 1 : it.o;', 'const o = 1;']],
    'view-no-keep':       [['else if (it.kp) { v = path.join(kdir, it.kp); kept = true; }', 'else if (false) {}']],
    'view-old-first':     [['works.sort((a, b) => b.ts - a.ts);', 'works.sort((a, b) => a.ts - b.ts);']],
    'thumb-re-loose':     [['export const THUMB_RE = /^[0-9a-f]{20}\\.jpg$/;', 'export const THUMB_RE = /[0-9a-f]{20}\\.jpg$/;']],
    // 12/16 Astra 审 2：交付里写的那一级是链接（lk）
    'lk-never':           [['return ls.isSymbolicLink() || ls.dev !== s.dev || ls.ino !== s.ino ? 1 : 0; };', 'return 0; };']],
    'lk-parent-counts':   [['lk = linkAt(n, real); }', 'lk = n !== real ? 1 : linkAt(n, real); }']],
    'dir-no-inherit':     [['m.kind, lk || (m.real !== path.join(real, m.name) ? 1 : 0)', 'm.kind, (m.real !== path.join(real, m.name) ? 1 : 0)']],
    'dup-link-wins':      [['if (was && was.lk !== 0 && it.lk === 0) was.lk = 0; else ', '']],
    'no-backfill':        [['else if (was && was.lk === undefined) was.lk = it.lk;', '']],
    'replay-adds':        [['if (media.length >= PER_WORK || w.replay) continue;', 'if (media.length >= PER_WORK) continue;']],
    'no-reread-old':      [['if (c.lk !== 1) {', 'if (false) {']],
    'view-no-uv':         [[': it.lk === undefined ? { uv: true } : {}', ': {}']],
    // 12/16 Astra 复审第 2 条：旧索引升级时，原地改短的记录也要认出变短
    'migrate-no-shrink':  [[' && stat.size >= (prev.re || 0)', '']],
    // 12/16 Astra 复审第 3 条：同一条消息跨在旧读取位置两边，旧段只补核、新段照常收
    'straddle-joined':    [['if (offset <= re) {', 'if (false) {']],
    'straddle-old-adds':  [['text: pend.was, replay: true', 'text: pend.was']],
    'straddle-old-lost':  [['if (pend.was && pend.was.trim()) onWork(', 'if (false) onWork(']],
    // 12/16 Astra 三轮复审第 1 条：补核没做完记录就被改写过，旧索引里已经有的交付编号只补核
    'rewrite-no-known':   [['const known = !same && !!prev && prev.re > 0;', 'const known = false;']],
    'known-adds':         [['if (w.known && old) continue;', '']],
    // 12/16 Astra 复审第 7 条：ln 的那几项记交付里写出来的名字（wn），手机那份用它代替目标的名字
    'no-wn':              [['if (l === 1) it.wn = w; ', '']],
    'dir-wn-item':        [['lk ? path.basename(n) : m.name', 'm.name']],
    'canvas-wn-target':   [['lk ? path.basename(n) : pg.name', 'lk ? path.basename(n) : path.basename(r)']],
    'no-wn-backfill':     [['if (was && was.lk === 1 && was.wn === undefined) was.wn = it.wn; ', '']],
    'view-no-wn':         [['...(it.wn !== undefined ? { wn: it.wn } : {})', '']],
    // 12/16 Astra 三轮复审第 3 条：给手机那份的项目只拿直接写的那几项认
    'rproject-all-paths': [['y = who(sid, st, t.shown)', 'y = who(sid, st, t.paths)']],
    // 12/16 方案甲（总管 4c）：手机只拿得到能证明是新交付的。拿掉判断、读不懂就给、各条证据各拿掉一条
    'proof-off':          [['fresh = !prev || (same && !prev.re && prev.dev === stat.dev && prev.ino === stat.ino && !!prev.fp && prev.fp === tailFp(fd, prev.offset));', 'fresh = true;']],
    'nv-never':           [['const nv = !fresh || pend.old;', 'const nv = false;']],
    'unknown-ok':         [['prev.dev === stat.dev && prev.ino === stat.ino && !!prev.fp && prev.fp === tailFp(fd, prev.offset)', '(prev.dev === undefined || prev.dev === stat.dev) && prev.ino === stat.ino && (!prev.fp || prev.fp === tailFp(fd, prev.offset))']],
    'no-dev-check':       [['prev.dev === stat.dev && prev.ino', 'prev.ino']],
    'no-fp-check':        [['!!prev.fp && prev.fp === tailFp(fd, prev.offset)', 'true']],
    'no-hw':              [['if (at < hw) pend.old = true;', '']],
    'hw-not-kept':        [['st.hw = Math.max(hw, offset);', 'st.hw = offset;']],
    'fp-not-renewed':     [['st.fp = tailFp(fd, offset);', 'st.fp = st.fp || tailFp(fd, offset);']],
    'dev-not-saved':      [[' st.dev = stat.dev;', '']],
    'nv-not-stored':      [['if (w.nv) it.nv = 1;', '']],
    'nv-seen-upgrade':    [['if (w.nv && hid && was && was.lk === 0) was.nv = 1; ', '']],
    'view-no-nv':         [['...(it.nv ? { uv: true } : {}), ', '']],
    'volatile-bare-tmp':  [["export const volatile = (real) => /^\\/private\\/(tmp|var\\/folders)\\//.test(real);", "export const volatile = (real) => /^(\\/private)?\\/(tmp|var\\/folders)\\//.test(real);"]],
  };
  let red = 0; const green = [];
  for (const [name, pairs] of Object.entries(M)) {
    let m = src;
    for (const [from, to] of pairs) { if (!m.includes(from)) { console.log('FAIL 改坏版 ' + name + '：原文里找不到要改的那段，改坏版失效 ← ' + from); process.exit(1); } m = m.replace(from, to); }
    const f = path.join(dir, 'works.mjs'); fs.writeFileSync(f, m);
    const r = spawnSync(process.execPath, [new URL(import.meta.url).pathname, f], { encoding: 'utf8', timeout: 120000 });
    if (r.status !== 0) red++; else green.push(name);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  const n = Object.keys(M).length;
  console.log(green.length ? 'FAIL 改坏版没被抓到：' + green.join('、') : 'ok   改坏版 ' + red + ' / ' + n + ' 个全红');
  process.exit(green.length ? 1 : 0);
}
const { mediaOf, headOf, pathsOf, scanFile, scanWorks, worksView, THUMB_RE, volatile, loadWorks, saveWorks, takeLock } = await import(pathToFileURL(SRC).href);

let pass = 0, fail = 0, skip = 0;
const ok = (c, msg, extra) => { if (c) { pass++; console.log('ok   ' + msg); } else { fail++; console.log('FAIL ' + msg + (extra !== undefined ? ' ← ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); } };
const SKIP = (msg) => { skip++; console.log('SKIP ' + msg); };
const HERE = HERE0;

// 一张 w×h 的纯色 PNG（真能被 sips 读的）
function png(file, w = 40, h = 30, rgb = [10, 125, 125]) {
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb, y * (w * 3 + 1) + 1 + x * 3);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  return file;
}
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };
const FFMPEG = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((p) => fs.existsSync(p));
const mp4 = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const r = spawnSync(FFMPEG, ['-nostdin', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=teal:s=64x48:d=1', '-an', '-pix_fmt', 'yuv420p', f], { stdio: 'ignore', timeout: 30000 }); return r.status === 0 && fs.existsSync(f); };

// 对话记录的一行
const asst = (id, text, o = {}) => JSON.stringify({ type: 'assistant', timestamp: o.ts || '2026-12-14T10:00:00.000Z', isSidechain: !!o.side, message: { id, model: o.model || 'claude-opus-5-5', stop_reason: o.stop || 'end_turn', content: [{ type: 'text', text }] } }) + '\n';
const user = (text, cwd) => JSON.stringify({ type: 'user', cwd, timestamp: '2026-12-14T09:59:00.000Z', message: { role: 'user', content: text } }) + '\n';

fs.mkdirSync(path.join(HERE, '.tmp'), { recursive: true });
const home = fs.mkdtempSync(path.join(HERE, '.tmp', 'works-home-'));                 // 不在 /private/tmp：算「不会被清掉」的位置
const vol = fs.mkdtempSync(path.join(os.tmpdir(), 'works-vol-'));                    // /private/var/folders/…：算「会被清掉」的位置
const homeReal = fs.realpathSync(home), volReal = fs.realpathSync(vol);
try {
  // ── 一个路径 → 作品 ──
  const shots = path.join(home, 'Projects/demo/shots');
  png(path.join(shots, '01-前.png')); png(path.join(shots, '02-后.png'), 40, 30, [200, 120, 0]); png(path.join(shots, '03-后.png'), 40, 30, [0, 0, 0]); write(path.join(shots, 'notes.txt'), 'x');
  const one = mediaOf(path.join(shots, '01-前.png'), { home: homeReal });
  ok(one.length === 1 && one[0].k === 'image' && one[0].n === '01-前.png' && /^[0-9a-f]{20}$/.test(one[0].id) && one[0].sz > 0, '一张图：1 项、种类 image、文件名、20 位的身份', one);
  const dir = mediaOf(shots, { home: homeReal });
  ok(dir.length === 3 && dir.every((x) => x.k === 'image') && dir.map((x) => x.n).sort().join() === '01-前.png,02-后.png,03-后.png', '文件夹（3 张图 + 1 个 txt，图占 75%）：摊开成 3 张', dir.map((x) => x.n));
  const few = path.join(home, 'Projects/demo/mostly-text'); png(path.join(few, 'a.png')); for (const n of ['1', '2', '3', '4', '5']) write(path.join(few, n + '.txt'), 'x');
  ok(mediaOf(few, { home: homeReal }).length === 0, '文件夹里 1 张图 5 个 txt：不算图集，不收', mediaOf(few, { home: homeReal }));
  const pages = path.join(home, 'Projects/demo/mock'); write(path.join(pages, 'v1.html'), '<!doctype html><title>方案一</title><p>1'); write(path.join(pages, 'v2.html'), '<!doctype html><title>方案二</title><p>2');
  const pg = mediaOf(pages, { home: homeReal });
  ok(pg.length === 2 && pg.every((x) => x.k === 'page') && pg.map((x) => x.ti).sort().join() === '方案一,方案二', '比稿文件夹（v1 / v2.html）：2 个网页，各带标题', pg);
  const mock2 = path.join(home, 'Projects/demo/mock2'); write(path.join(mock2, 'v1.html'), '<title>一</title>'); write(path.join(mock2, 'v2.html'), '<title>二</title>'); write(path.join(mock2, '.draft.html'), '<title>草稿</title>'); fs.symlinkSync('.draft.html', path.join(mock2, 'v3.html'));
  const pg2 = mediaOf(mock2, { home: homeReal });
  ok(pg2.length === 2 && !pg2.some((x) => x.p.includes('/.draft')), '比稿文件夹里有个链接指到点开头的文件：摊开时也不收它', pg2.map((x) => x.p.split('/').pop()));
  ok(mediaOf('~/Projects/demo/shots/02-后.png', { home: homeReal }).length === 1, '~ 开头的路径认得', '');
  ok(mediaOf('file://' + encodeURI(path.join(homeReal, 'Projects/demo/shots/02-后.png')), { home: homeReal }).length === 1, 'file:// 网址（中文转义过）认得');
  png(path.join(home, 'top1.png')); png(path.join(home, 'top2.png'), 40, 30, [5, 5, 5]);                     // 主目录顶层真有一组图：摊开就会收
  ok(mediaOf(homeReal, { home: homeReal }).length === 0 && mediaOf(path.join(homeReal, 'top1.png'), { home: homeReal }).length === 1, '主目录本身：不摊开（里面的单张照收）');
  png(path.join(home, '.secret/a.png')); png(path.join(home, '.secret/b.png'));
  ok(mediaOf(path.join(homeReal, '.secret/a.png'), { home: homeReal }).length === 0 && mediaOf(path.join(homeReal, '.secret'), { home: homeReal }).length === 0, '点开头的文件夹里的：不收');
  png(path.join(home, 'Projects/demo/node_modules/x/a.png'));
  ok(mediaOf(path.join(homeReal, 'Projects/demo/node_modules/x/a.png'), { home: homeReal }).length === 0, 'node_modules 里的：不收');
  ok(mediaOf(path.join(homeReal, 'nope.png'), { home: homeReal }).length === 0 && mediaOf('Projects/demo/shots/01-前.png', { home: homeReal }).length === 0 && mediaOf(path.join(shots, 'notes.txt'), { home: homeReal }).length === 0, '不存在的、相对路径、不是图 / 视频 / 网页的：不收');
  const a1 = mediaOf(path.join(shots, '01-前.png'), { home: homeReal })[0].id; png(path.join(shots, '01-前.png'), 41, 30); const a2 = mediaOf(path.join(shots, '01-前.png'), { home: homeReal })[0].id;
  ok(a1 !== a2, '同一个路径被覆盖成新图：身份变了（算新的一张）', [a1, a2]);

  // ── 交付正文里写到的路径（scratchpad 那批裸写的也要认，12/14 量真记录时发现 pathsIn 只认 ~/ 和 /Users/）──
  ok(JSON.stringify(pathsOf('看 /private/tmp/claude-501/x/s.png，还有 /tmp/a.png。')) === '["/private/tmp/claude-501/x/s.png","/tmp/a.png"]', '路径：裸写的 /private/tmp、/tmp 认得，句末标点去掉', pathsOf('看 /private/tmp/claude-501/x/s.png，还有 /tmp/a.png。'));
  ok(JSON.stringify(pathsOf('(/Volumes/T7/x.mp4) /var/folders/ab/T/y.png')) === '["/Volumes/T7/x.mp4","/var/folders/ab/T/y.png"]', '路径：外接盘、$TMPDIR 认得', pathsOf('(/Volumes/T7/x.mp4) /var/folders/ab/T/y.png'));
  ok(pathsOf('http://x.com/private/tmp/a.png 和 /etc/hosts').length === 0, '路径：网址里的一段、/etc 这种不认');
  ok(JSON.stringify(pathsOf('~/Desktop/a.png 和 `/private/tmp/q.png`')) === '["/private/tmp/q.png","~/Desktop/a.png"]' || JSON.stringify(pathsOf('~/Desktop/a.png 和 `/private/tmp/q.png`')) === '["~/Desktop/a.png","/private/tmp/q.png"]', '路径：原来认的（~/、反引号里的）照样认，不重复', pathsOf('~/Desktop/a.png 和 `/private/tmp/q.png`'));

  // ── 一句说明 ──
  ok(headOf('## 作品页做好了\n下面是截图') === '作品页做好了', '说明：去掉标题记号');
  ok(headOf('/Users/Shared/Desktop/a.png\n截图在上面') === '截图在上面', '说明：只有路径的那行跳过');
  ok(headOf('```bash\nnpm run build\n```\n改好了，测试全过') === '改好了，测试全过', '说明：代码块里的不当说明', headOf('```bash\nnpm run build\n```\n改好了，测试全过'));
  ok(headOf('【待审阅】看图\n') === '' && headOf('') === '', '说明：只剩状态行 / 空的：给空字符串');
  ok(Array.from(headOf('长'.repeat(300))).length === 140, '说明：最多 140 字');

  // ── 读一份对话记录 ──
  const tf = path.join(home, 'tx/s1.jsonl');
  write(tf, user('帮我截两张图', '/Users/Shared/x/Projects/demo') + JSON.stringify({ type: 'custom-title', customTitle: 'win-79' }) + '\n' +
    asst('m1', '第一段 ' + path.join(shots, '02-后.png')) + asst('m1', '第二段') +
    asst('m2', '工具调用中', { stop: 'tool_use' }) + asst('m3', '子 agent 的', { side: true }) + asst('m4', '合成的', { model: '<synthetic>' }));
  let got = []; let st = scanFile(tf, null, (k, w) => got.push([k, w.text]));
  ok(got.length === 1 && got[0][0] === 's1:m1' && got[0][1] === '第一段 ' + path.join(shots, '02-后.png') + '\n\n第二段', '同一条消息分两行：拼成一条；没结束的、子 agent 的、合成的不算', got);
  ok(st.name === 'win-79' && st.cwd === '/Users/Shared/x/Projects/demo' && st.offset === fs.statSync(tf).size, '记下了窗口名、开在哪、读到哪', st);
  const same = scanFile(tf, st, () => { throw new Error('不该再给'); });
  ok(same === st, '文件没变：原样返回，不再读');
  fs.appendFileSync(tf, asst('m5', '新的一次交付'));
  fs.appendFileSync(tf, asst('m6', '写了一半').slice(0, 40));                        // 没写完的半行
  got = []; st = scanFile(tf, st, (k, w) => got.push(k));
  ok(got.join() === 's1:m5', '续读：只给新的那条；半行不读', got);
  fs.appendFileSync(tf, asst('m6', '写了一半').slice(40));
  got = []; st = scanFile(tf, st, (k, w) => got.push(k));
  ok(got.join() === 's1:m6', '半行写完了：下一趟读到', got);

  fs.writeFileSync(tf, asst('r1', '重写过的记录'));                                   // 变短了 = 被重写过：从头再读
  got = []; st = scanFile(tf, st, (k) => got.push(k));
  ok(got.join() === 's1:r1' && st.offset === fs.statSync(tf).size, '记录变短（被重写）：从头再读', got);

  // ── 扫一遍 ──
  const root = path.join(home, '.claude/projects'), out = path.join(home, 'works-out');
  const P = (sid) => path.join(root, '-proj', sid + '.jsonl');
  const volPng = png(path.join(vol, 'scratch-shot.png'), 50, 50, [0, 200, 0]);
  const svg = write(path.join(home, 'Projects/demo/logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
  let vid = null; if (FFMPEG && mp4(path.join(home, 'Projects/demo/clip.mp4'))) vid = path.join(homeReal, 'Projects/demo/clip.mp4');
  write(P('aaaa1111'), user('做个作品页', homeReal) + asst('w1', '图在这里：' + shots + '\n' + volPng + '\n' + svg + (vid ? '\n' + vid : '')) + asst('w2', '这次没有图，只有文字'));
  write(P('bbbb2222'), user('比稿', homeReal) + asst('w3', '两版在 ' + pages, { ts: '2026-12-14T11:00:00.000Z' }));
  write(path.join(root, '-proj/aaaa1111/subagents/agent-x.jsonl'), asst('w9', '子 agent 交付 ' + path.join(shots, '02-后.png')));
  let r = scanWorks({ root, out, home: homeReal, budgetMs: 60000 });
  let c = loadWorks(path.join(out, 'index.json'));
  const keys = Object.keys(c.works).sort();
  ok(keys.join() === 'aaaa1111:w1,bbbb2222:w3', '扫一遍：两次带作品的交付；纯文字的、subagents 里的不收', keys);
  const w1 = c.works['aaaa1111:w1'], byN = Object.fromEntries(w1.media.map((x) => [x.n, x]));
  ok(w1.media.length === 3 + 1 + 1 + (vid ? 1 : 0), '第一次交付：文件夹 3 张 + scratchpad 1 张 + svg 1 个' + (vid ? ' + 视频 1 个' : ''), w1.media.map((x) => x.n));
  ok(byN['01-前.png'].th === 1 && fs.existsSync(path.join(out, 'thumbs', byN['01-前.png'].id + '.jpg')), '图：做了缩略图');
  ok(byN['logo.svg'].th === 0, 'SVG：不做缩略图');
  if (vid) ok(byN['clip.mp4'].th === 1 && fs.statSync(path.join(out, 'thumbs', byN['clip.mp4'].id + '.jpg')).size > 0, '视频：取了一帧当缩略图'); else SKIP('视频缩略图（没有 ffmpeg）');
  ok(volatile(byN['scratch-shot.png'].p) && byN['scratch-shot.png'].kp === byN['scratch-shot.png'].id + '/scratch-shot.png' && fs.existsSync(path.join(out, 'keep', byN['scratch-shot.png'].kp)), '会被清掉的位置的图：留了一份到 keep/<id>/<原名>（一个文件一个文件夹）', byN['scratch-shot.png']);
  ok(!volatile(byN['01-前.png'].p) && !byN['01-前.png'].kp && c.keepBytes === fs.statSync(volPng).size, '不会被清掉的位置：不留；留的总量记对了', [byN['01-前.png'].kp, c.keepBytes]);
  ok(r.pending === 0 && r.errors === 0, '这一趟做完了，没有错误', r);

  // 给界面的样子
  let v = worksView(c, { out, who: (sid) => ({ title: sid === 'aaaa1111' ? '做个作品页' : '比稿', project: { key: 'demo', name: 'demo' } }) });
  ok(v.works.length === 2 && v.works[0].sid === 'bbbb2222' && v.tasks.length === 2 && v.tasks[0].title === '比稿', '界面：新的交付在前、任务按最近排', v.works.map((w) => w.sid));
  const vw = (n) => v.works.find((w) => w.sid === 'aaaa1111').media.find((m) => m.n === n);
  ok(vw('01-前.png').v === byN['01-前.png'].p && vw('01-前.png').t === true && !vw('01-前.png').kept, '原件在：看原件、有缩略图');
  fs.rmSync(volPng); fs.rmSync(path.join(shots, '02-后.png'));
  ok(worksView(c, { out, who: () => ({}) }).works.find((w) => w.sid === 'aaaa1111').media.find((m) => m.n === '02-后.png').v !== null, '界面不自己 stat：原件刚删、还没重扫时照旧给原件（在不在由下一趟扫描核）');
  scanWorks({ root, out, home: homeReal, budgetMs: 60000 }); c = loadWorks(path.join(out, 'index.json'));
  v = worksView(c, { out, who: () => ({}) });
  ok(vw('scratch-shot.png').v === path.join(out, 'keep', byN['scratch-shot.png'].kp) && vw('scratch-shot.png').kept === true, 'scratchpad 的原件没了：看留的那份', vw('scratch-shot.png'));
  ok(vw('02-后.png').v === null && vw('02-后.png').t === true, '不会被清掉的位置的原件被删了：没得看，只剩缩略图', vw('02-后.png'));
  ok(v.tasks.find((t) => t.sid === 'aaaa1111').title === '做个作品页', '没给任务名时：用记录里的第一句', v.tasks.map((t) => t.title));
  png(path.join(shots, '01-前.png'), 42, 30);
  scanWorks({ root, out, home: homeReal, budgetMs: 60000 }); c = loadWorks(path.join(out, 'index.json'));
  v = worksView(c, { out, who: () => ({}) });
  ok(vw('01-前.png').v === byN['01-前.png'].p && vw('01-前.png').ch === true && !vw('01-前.png').kept, '原件交付后又改过（不会被清掉的位置、没留）：还能打开现在的，标「改过了」，不说「不在了」', vw('01-前.png'));
  ok(vw('scratch-shot.png').kept === true && !vw('scratch-shot.png').ch, '留了的照旧看留的那份（交付时那份）', vw('scratch-shot.png'));

  // 记录被挪走（满 8 天的归档）：作品还在
  fs.renameSync(P('bbbb2222'), path.join(home, 'moved.jsonl'));
  scanWorks({ root, out, home: homeReal, budgetMs: 60000 }); c = loadWorks(path.join(out, 'index.json'));
  ok(!!c.works['bbbb2222:w3'], '对话记录被挪走以后：这次交付还在作品里');

  // 预算用完：留到下一趟
  png(path.join(home, 'Projects/demo/later/x1.png')); png(path.join(home, 'Projects/demo/later/x2.png'), 40, 30, [1, 2, 3]);
  fs.appendFileSync(P('aaaa1111'), asst('w4', '再来两张 ' + path.join(homeReal, 'Projects/demo/later'), { ts: '2026-12-14T12:00:00.000Z' }));
  r = scanWorks({ root, out, home: homeReal, budgetMs: 0 }); c = loadWorks(path.join(out, 'index.json'));
  ok(r.pending === 2 && c.pending === 2 && c.works['aaaa1111:w4'].media.every((x) => x.th === undefined), '缩略图预算是 0：两张都留到下一趟（pending 2）', r);
  r = scanWorks({ root, out, home: homeReal, budgetMs: 60000 }); c = loadWorks(path.join(out, 'index.json'));
  ok(r.pending === 0 && c.works['aaaa1111:w4'].media.every((x) => x.th === 1), '下一趟：补做完了', r);

  // 同一条消息被读成两半（上一趟正好读到一半）：后半段的图补进来
  const tf2 = P('cccc3333'); png(path.join(home, 'Projects/demo/half/h1.png')); png(path.join(home, 'Projects/demo/half/h2.png'), 40, 30, [9, 9, 9]);
  write(tf2, user('分两段', homeReal) + asst('mm', '前半段的说明 ' + path.join(homeReal, 'Projects/demo/half/h1.png')));
  scanWorks({ root, out, home: homeReal, budgetMs: 60000 });
  fs.appendFileSync(tf2, asst('mm', '后半段的说明 ' + path.join(homeReal, 'Projects/demo/half/h2.png')));
  scanWorks({ root, out, home: homeReal, budgetMs: 60000 }); c = loadWorks(path.join(out, 'index.json'));
  ok(c.works['cccc3333:mm'] && c.works['cccc3333:mm'].media.map((x) => x.n).join() === 'h1.png,h2.png' && c.works['cccc3333:mm'].head === '前半段的说明', '一条消息读成两半：后半段的图补进同一次交付，说明不变', c.works['cccc3333:mm']);

  // ── 跨块拼行：一行比一次读的块长，块的边界正好切在中文字（3 字节）中间 ──
  const tl = path.join(home, 'tx/long.jsonl'), longText = '跨块的一行' + '作'.repeat(200) + ' 结尾';
  write(tl, asst('L1', longText));
  const bytes = fs.readFileSync(tl), textAt = bytes.indexOf(Buffer.from('跨块的一行'));
  const cutsInside = [...Array(Math.floor(bytes.length / 64)).keys()].map((i) => (i + 1) * 64).filter((b) => b > textAt + 15 && b < textAt + 15 + 600 && (b - textAt - 15) % 3 !== 0);
  ok(cutsInside.length > 0, '前提：64 字节一块时，至少一处块边界切在中文字中间', cutsInside.length);
  got = []; scanFile(tl, null, (k, w) => got.push(w.text), 64);
  ok(got.length === 1 && got[0] === longText, '一行跨好多块、边界切在字中间：拼回来一字不差', got.map((t) => t.length));

  // ── 同一个路径换成了另一个文件（不比原来短）：从头读，不从旧位置的半行中间接着读 ──
  const ti = path.join(home, 'tx/swap.jsonl'); write(ti, asst('x1', '原来那份'));
  let sti = scanFile(ti, null, () => {});
  const ti2 = path.join(home, 'tx/swap-new.jsonl'); write(ti2, asst('y1', '换上来的这份，第一条，写得长一点好比原来长') + asst('y2', '第二条'));
  fs.renameSync(ti2, ti);
  got = []; sti = scanFile(ti, sti, (k) => got.push(k));
  ok(got.join() === 'swap:y1,swap:y2', '换了文件（inode 变了）：从头读，两条都认到', got);

  // ── 留一份的总量：放不下时先腾更老的；账按盘上实际的重算；出了 120 天的删掉；旧样子的散文件删掉 ──
  const root2 = path.join(home, 'r2/.claude/projects'), out2 = path.join(home, 'r2/out'), P2 = (sid) => path.join(root2, '-p', sid + '.jsonl');
  const ka = png(path.join(vol, 'keep-a.png'), 60, 60, [1, 2, 3]), kb = png(path.join(vol, 'keep-b.png'), 60, 60, [4, 5, 6]), kc = png(path.join(vol, 'keep-c.png'), 60, 60, [7, 8, 9]);
  const sz = (f) => fs.statSync(f).size, NOW = Date.parse('2026-12-14T12:00:00.000Z');
  const BUD = Math.max(sz(ka), sz(kb), sz(kc)) + 10;                      // 只放得下一张
  write(P2('k1'), asst('a', '旧的 ' + ka, { ts: '2026-12-10T10:00:00.000Z' }) + asst('b', '新的 ' + kb, { ts: '2026-12-12T10:00:00.000Z' }));
  fs.mkdirSync(path.join(out2, 'keep'), { recursive: true }); fs.writeFileSync(path.join(out2, 'keep', 'stray.png'), 'x');   // 旧样子（平铺）的散文件
  r = scanWorks({ root: root2, out: out2, home: homeReal, now: NOW, keepBudget: BUD }); let c2 = loadWorks(path.join(out2, 'index.json'));
  const it2 = (key) => c2.works[key].media[0];
  ok(typeof it2('k1:b').kp === 'string' && it2('k1:a').kp === 0 && c2.keepBytes === sz(kb), '只放得下一张：新的那次留了，旧的没留，账是新那张的大小', [it2('k1:a').kp, it2('k1:b').kp, c2.keepBytes]);
  ok(!fs.existsSync(path.join(out2, 'keep', 'stray.png')), '不是一个文件一个文件夹的散文件：删了');
  fs.appendFileSync(P2('k1'), asst('c', '更新的 ' + kc, { ts: '2026-12-13T10:00:00.000Z' }));
  r = scanWorks({ root: root2, out: out2, home: homeReal, now: NOW, keepBudget: BUD }); c2 = loadWorks(path.join(out2, 'index.json'));
  ok(typeof it2('k1:c').kp === 'string' && it2('k1:b').kp === 0 && !fs.existsSync(path.join(out2, 'keep', it2('k1:b').id)) && c2.keepBytes === sz(kc) && r.evicted === 1, '再来一张更新的：腾掉老的那张（文件夹也删了），留新的', [it2('k1:b').kp, it2('k1:c').kp, c2.keepBytes, r.evicted]);
  const ix = loadWorks(path.join(out2, 'index.json')); ix.keepBytes = 0; saveWorks(path.join(out2, 'index.json'), ix);   // 模拟「上一趟落盘前被杀」：账记少了
  r = scanWorks({ root: root2, out: out2, home: homeReal, now: NOW, keepBudget: BUD }); c2 = loadWorks(path.join(out2, 'index.json'));
  ok(c2.keepBytes === sz(kc) && r.keepBytes === sz(kc), '账被记少了：下一趟按盘上实际的重算回来', c2.keepBytes);
  fs.rmSync(path.join(out2, 'keep', it2('k1:c').id), { recursive: true, force: true });                    // 留的那份被人删了
  r = scanWorks({ root: root2, out: out2, home: homeReal, now: NOW, keepBudget: BUD }); c2 = loadWorks(path.join(out2, 'index.json'));
  ok(typeof it2('k1:c').kp === 'string' && fs.existsSync(path.join(out2, 'keep', it2('k1:c').kp)) && c2.keepBytes === sz(kc), '留的那份被人删了、原件还在：下一趟重新留一份（不指着一个没了的文件）', [it2('k1:c').kp, c2.keepBytes]);
  const root6 = path.join(home, 'r6/.claude/projects'), out6 = path.join(home, 'r6/out'); fs.mkdirSync(path.join(root6, '-p'), { recursive: true }); fs.copyFileSync(P2('k1'), path.join(root6, '-p', 'k1.jsonl'));
  const LATER = new Date(NOW + 125 * 86400000); fs.utimesSync(path.join(root6, '-p', 'k1.jsonl'), LATER, LATER);
  scanWorks({ root: root6, out: out6, home: homeReal, now: NOW + 125 * 86400000, keepBudget: BUD }); const c6 = loadWorks(path.join(out6, 'index.json'));
  ok(Object.keys(c6.works).length === 3 && Object.values(c6.works).every((w) => w.media.every((x) => x.kp === 0)) && fs.readdirSync(path.join(out6, 'keep')).length === 0, '第一次扫到时作品就已经出了 120 天：不留', [Object.keys(c6.works).length, fs.readdirSync(path.join(out6, 'keep'))]);
  r = scanWorks({ root: root2, out: out2, home: homeReal, now: NOW + 125 * 86400000, keepBudget: BUD }); c2 = loadWorks(path.join(out2, 'index.json'));
  ok(it2('k1:c').kp === 0 && c2.keepBytes === 0 && fs.readdirSync(path.join(out2, 'keep')).length === 0, '作品出了 120 天：留的那份删掉、账归零', [it2('k1:c').kp, c2.keepBytes, fs.readdirSync(path.join(out2, 'keep'))]);
  const out3 = path.join(home, 'r2/out0');
  scanWorks({ root: root2, out: out3, home: homeReal, now: NOW, keepBudget: 0 }); const c3 = loadWorks(path.join(out3, 'index.json'));
  ok(Object.values(c3.works).every((w) => w.media.every((x) => x.kp === 0)) && fs.readdirSync(path.join(out3, 'keep')).length === 0, '上限给 0（只读服务）：一张都不留', fs.readdirSync(path.join(out3, 'keep')));

  // ── 腾空间不白腾：比它老的全腾掉也放不下，就一个都不腾 ──
  const html = (n, bytes) => { const f = path.join(vol, n), head = '<!doctype html><title>' + n + '</title>'; fs.writeFileSync(f, head + 'x'.repeat(bytes - Buffer.byteLength(head))); return f; };
  const root4 = path.join(home, 'r4/.claude/projects'), out4 = path.join(home, 'r4/out'), P4 = path.join(root4, '-p', 's.jsonl');
  const hA = html('r4-a.html', 1000), hN = html('r4-n.html', 5000), hX = html('r4-x.html', 2000);
  write(P4, asst('a', '旧的 ' + hA, { ts: '2026-12-01T10:00:00.000Z' }) + asst('n', '新的 ' + hN, { ts: '2026-12-05T10:00:00.000Z' }));
  scanWorks({ root: root4, out: out4, home: homeReal, now: NOW, keepBudget: 6100 }); let c4 = loadWorks(path.join(out4, 'index.json'));
  const it4 = (key) => c4.works[key].media[0];
  ok(typeof it4('s:a').kp === 'string' && typeof it4('s:n').kp === 'string' && c4.keepBytes === 6000, '前提：两份都放得下（共 6000 字节，上限 6100）', [it4('s:a').kp, it4('s:n').kp, c4.keepBytes]);
  fs.appendFileSync(P4, asst('x', '中间那次 ' + hX, { ts: '2026-12-03T10:00:00.000Z' }));
  r = scanWorks({ root: root4, out: out4, home: homeReal, now: NOW, keepBudget: 6100 }); c4 = loadWorks(path.join(out4, 'index.json'));
  ok(typeof it4('s:a').kp === 'string' && fs.existsSync(path.join(out4, 'keep', it4('s:a').kp)) && it4('s:x').kp === 0 && c4.keepBytes === 6000 && r.evicted === 0, '来了一份 2000 的，比它老的只有 1000：腾了也放不下，老的那份不动', [it4('s:a').kp, it4('s:x').kp, c4.keepBytes, r.evicted]);
  const logs = []; scanWorks({ root: root4, out: path.join(home, 'r4/out-flush'), home: homeReal, now: NOW, keepBudget: 6100, flushMs: -1, log: (m) => logs.push(m) });
  ok(logs.some((m) => /^thumbs /.test(m)), '做缩略图 / 留一份这段也按 flushMs 落盘（被杀了不白做）', logs.slice(-3));

  // ── 同一个文件被几次交付提到：共用一份，按最新的那次排队，不被比那次老的挤掉 ──
  const root5 = path.join(home, 'r5/.claude/projects'), out5 = path.join(home, 'r5/out'), P5 = path.join(root5, '-p', 'q.jsonl');
  const hS = html('r5-s.html', 3000), hY = html('r5-y.html', 3000), hZ = html('r5-z.html', 3000);
  write(P5, asst('d1', '第一次 ' + hS, { ts: '2026-12-01T10:00:00.000Z' }));
  scanWorks({ root: root5, out: out5, home: homeReal, now: NOW, keepBudget: 3100 }); let c5 = loadWorks(path.join(out5, 'index.json'));
  const it5 = (key) => c5.works[key].media[0];
  fs.appendFileSync(P5, asst('d3', '又提到它 ' + hS, { ts: '2026-12-13T10:00:00.000Z' }) + asst('d2', '另一份 ' + hY, { ts: '2026-12-12T10:00:00.000Z' }));
  r = scanWorks({ root: root5, out: out5, home: homeReal, now: NOW, keepBudget: 3100 }); c5 = loadWorks(path.join(out5, 'index.json'));
  ok(typeof it5('q:d1').kp === 'string' && it5('q:d3').kp === it5('q:d1').kp && fs.existsSync(path.join(out5, 'keep', it5('q:d1').kp)) && it5('q:d2').kp === 0, '12/13 那次又提到 12/01 留的文件：这份按 12/13 排队，12/12 的放不下也挤不掉它', [it5('q:d1').kp, it5('q:d3').kp, it5('q:d2').kp]);
  fs.appendFileSync(P5, asst('d4', '再一份 ' + hZ, { ts: '2026-12-11T10:00:00.000Z' }));
  r = scanWorks({ root: root5, out: out5, home: homeReal, now: NOW, keepBudget: 3100 }); c5 = loadWorks(path.join(out5, 'index.json'));
  ok(typeof it5('q:d1').kp === 'string' && fs.existsSync(path.join(out5, 'keep', it5('q:d1').kp)) && it5('q:d4').kp === 0, '下一趟从盘上重算账时也按提到它的最新那次（12/13）排队：12/11 的挤不掉它', [it5('q:d1').kp, it5('q:d4').kp]);

  // ── 换上来的文件和原来一样大、修改时间也一样（只有 inode 变了）：照样从头读 ──
  const tq = path.join(home, 'tx/same.jsonl'), tq2 = path.join(home, 'tx/same-new.jsonl'), T0 = new Date('2026-12-01T00:00:00.000Z');
  write(tq, asst('q1', '原来那份AAAAA')); fs.utimesSync(tq, T0, T0);
  let stq = scanFile(tq, null, () => {});
  write(tq2, asst('q2', '换上来那份BB')); fs.utimesSync(tq2, T0, T0);
  ok(fs.statSync(tq2).size === fs.statSync(tq).size, '前提：换上来的和原来一样大', [fs.statSync(tq2).size, fs.statSync(tq).size]);
  fs.renameSync(tq2, tq);
  got = []; stq = scanFile(tq, stq, (k) => got.push(k));
  ok(got.join() === 'same:q2', '大小、时间都一样，只有 inode 变了：从头读，认到新的那条', got);

  // ── 服务的看门狗发 SIGTERM：正在同步扫的子进程当场就停（接了信号要等扫完才轮得到处理，看门狗就杀不动它）──
  const rootT = path.join(home, 'rt/.claude/projects'), outT = path.join(home, 'rt/out'), bigT = path.join(rootT, '-p', 'big.jsonl');
  fs.mkdirSync(path.dirname(bigT), { recursive: true });
  { const L = []; for (let i = 0; i < 60000; i++) L.push(asst('b' + i, '交付 /private/tmp/nope-' + i + '/a.png 和 `~/Projects/nope/' + i + '.png` ' + '字'.repeat(120)).trimEnd()); fs.writeFileSync(bigT, L.join('\n') + '\n'); }
  const kid = spawn(process.execPath, [SRC, 'scan', '--root', rootT, '--out', outT, '--home', homeReal, '--no-thumbs'], { stdio: 'ignore' });
  const gone = new Promise((res) => kid.on('exit', (code, signal) => res({ code, signal, at: Date.now() })));
  for (let i = 0; i < 500 && !fs.existsSync(path.join(outT, 'scan.lock')); i++) await new Promise((res) => setTimeout(res, 10));
  const tk = Date.now(); if (kid.pid > 1) kid.kill('SIGTERM'); const ex = await gone;
  ok(ex.signal === 'SIGTERM' && ex.at - tk < 600, '扫到一半收到 SIGTERM：当场停（被信号结束，不是扫完再退）', { ...ex, ms: ex.at - tk });
  ok(fs.readFileSync(path.join(outT, 'scan.lock'), 'utf8') === String(kid.pid) && takeLock(path.join(outT, 'scan.lock')).ok, '被杀以后锁里留的是死 pid：下一个照样接过来');

  // ── 同一个输出目录同一时间只跑一个（scan.lock）──
  const lk = path.join(home, 'lk/scan.lock');
  ok(takeLock(lk).ok && fs.readFileSync(lk, 'utf8') === String(process.pid), '没人在跑：拿到锁，写的是自己的 pid');
  const fake = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)', 'works.mjs'], { stdio: 'ignore' });
  const other = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
  try {
    await new Promise((res) => setTimeout(res, 300));
    fs.writeFileSync(lk, String(fake.pid));
    const L1 = takeLock(lk);
    ok(!L1.ok && L1.pid === fake.pid && fs.readFileSync(lk, 'utf8') === String(fake.pid), '锁里的 pid 活着、命令行里有 works.mjs：不跑，锁不动', L1);
    const cli = spawnSync(process.execPath, [SRC, 'scan', '--root', root2, '--out', path.dirname(lk), '--home', homeReal], { encoding: 'utf8', timeout: 60000 });
    ok(cli.status === 0 && /"busy":true/.test(cli.stdout) && !fs.existsSync(path.join(path.dirname(lk), 'index.json')), '命令行：有人在跑就回 busy 退出，什么都不写', cli.stdout.trim());
    fs.writeFileSync(lk, String(other.pid));
    ok(takeLock(lk).ok && fs.readFileSync(lk, 'utf8') === String(process.pid), '锁里的 pid 活着但是别的程序（pid 被重用）：当没人，接过来', fs.readFileSync(lk, 'utf8'));
    fs.writeFileSync(lk, '99999999');
    ok(takeLock(lk).ok, '锁里的 pid 已经没了：接过来');
    fs.writeFileSync(lk, '');
    const L3 = takeLock(lk);
    ok(!L3.ok && fs.readFileSync(lk, 'utf8') === '', '锁是空的、刚建（别人刚拿到、pid 还没写进去）：不跑，锁不动', L3);
    const OLD = new Date(Date.now() - 120000); fs.utimesSync(lk, OLD, OLD);
    ok(takeLock(lk).ok && fs.readFileSync(lk, 'utf8') === String(process.pid), '锁是空的、放了两分钟（写到一半死了）：接过来');
    fs.rmSync(lk);
    const cli2 = spawnSync(process.execPath, [SRC, 'scan', '--root', root2, '--out', path.dirname(lk), '--home', homeReal, '--keep-mb', '0'], { encoding: 'utf8', timeout: 60000 });
    ok(cli2.status === 0 && /"works":3/.test(cli2.stdout) && !fs.existsSync(lk), '命令行：正常跑完，锁文件收走', [cli2.stdout.trim(), fs.existsSync(lk)]);
  } finally { fake.kill('SIGKILL'); other.kill('SIGKILL'); }

  // ── 交付里写的那一级本身是链接（12/16 Astra 审 2）：首次扫描时就是链接的，原来只存真身，手机按作品 id 要原件时看不出来 ──
  {
    const L = (p) => path.join(homeReal, 'Projects/lnk', p);
    const target = png(L('other/pic.png'), 40, 30, [9, 90, 9]), plain = png(L('mine/plain.png'), 40, 30, [90, 9, 9]);
    const ref = L('mine/ref.png'); fs.symlinkSync(target, ref);                        // 写的是 ref.png，它指到 other/pic.png
    const viaDir = L('via-dir'); fs.symlinkSync(L('other'), viaDir);                  // 上一层是链接、这一级不是：和远程预览一样不算（/tmp 也是这样）
    const linkDir = L('shots-link'); fs.symlinkSync(shots, linkDir);                  // 写的是一个指到图集文件夹的链接
    const m = (p) => mediaOf(p, { home: homeReal });
    const a = m(ref), b = m(plain), c = m(target), d = m(path.join(viaDir, 'pic.png')), e = m(linkDir), f = m(shots);
    ok(a.length === 1 && a[0].p === target && a[0].lk === 1, '写的是链接（指到别的图）：收的是真身，lk = 1', a);
    ok(b[0] && b[0].lk === 0 && c[0] && c[0].lk === 0, '直接写的图：lk = 0（链接指去的那张自己被直接写到也是 0）', [b, c]);
    ok(d[0] && d[0].p === target && d[0].lk === 0, '上一层是链接、这一级不是：lk = 0（同远程预览 rpResolve，/tmp → /private/tmp 照常）', d);
    ok(e.length >= 2 && e.length === f.length && e.every((x) => x.lk === 1) && f.every((x) => x.lk === 0), '写的是指到图集文件夹的链接：摊开的每一张 lk = 1；直接写那个文件夹：都是 0', [e.map((x) => x.lk), f.map((x) => x.lk)]);
    const view = worksView({ files: {}, works: { k: { sid: 's', ts: Date.now(), head: '', media: [{ ...a[0] }, { ...b[0] }, { ...c[0], lk: undefined }] } } }, { out: path.join(home, 'lnk-out0') }).works[0].media;
    ok(view[0].ln === true && !view[0].uv && !view[1].ln && !view[1].uv && view[2].uv === true && !view[2].ln, '给界面的样子：lk 1 → ln，lk 0 → 都不带，没有 lk（旧索引收的）→ uv', view);

    // 扫一遍：同一次交付里链接和真身都写了，算直接写的；只写了链接的那张 lk = 1
    const rootL = path.join(home, 'lnk-root'), outL = path.join(home, 'lnk-out'), PL = (sid) => path.join(rootL, '-proj', sid + '.jsonl');
    const later = L('mine/later.png');                                               // 交付里写了、扫描时还不在（后来才有）
    write(PL('cccc3333'), user('链接', homeReal) + asst('k1', '图：' + ref + '\n' + plain + '\n' + later, { ts: '2026-12-14T10:00:00.000Z' }) + asst('k2', '两种写法：' + ref + '\n' + target, { ts: '2026-12-14T10:01:00.000Z' }));
    scanWorks({ root: rootL, out: outL, home: homeReal, thumbs: false });
    let cL = loadWorks(path.join(outL, 'index.json'));
    const lkOf = (key, p) => { const w = cL.works['cccc3333:' + key]; const it = w && w.media.find((x) => x.p === p); return it ? it.lk : 'none'; };
    ok(cL.lk === 1 && lkOf('k1', target) === 1 && lkOf('k1', plain) === 0 && lkOf('k2', target) === 0, '扫描：只写了链接的 lk = 1，直接写的 0；同一次交付链接和真身都写了算 0；新索引带 lk: 1', [cL.lk, lkOf('k1', target), lkOf('k1', plain), lkOf('k2', target)]);

    // 旧索引（12/16 以前收的，没有 lk）：下一趟从头重读补核；补核时不新收（later.png 现在有了，那次交付也不多一张），之后新写的交付照常收
    for (const w of Object.values(cL.works)) for (const it of w.media) delete it.lk;
    delete cL.lk; saveWorks(path.join(outL, 'index.json'), cL);
    const nWas = Object.values(cL.works).reduce((n, w) => n + w.media.length, 0), offWas = cL.files[PL('cccc3333')].offset;
    png(later, 40, 30, [1, 1, 1]);
    fs.appendFileSync(PL('cccc3333'), asst('k3', '新的一次：' + ref, { ts: '2026-12-14T10:02:00.000Z' }));
    scanWorks({ root: rootL, out: outL, home: homeReal, thumbs: false });
    cL = loadWorks(path.join(outL, 'index.json'));
    const nNow = Object.values(cL.works).filter((w) => w !== cL.works['cccc3333:k3']).reduce((n, w) => n + w.media.length, 0), st3 = cL.files[PL('cccc3333')];
    ok(cL.lk === 1 && lkOf('k1', target) === 1 && lkOf('k1', plain) === 0 && lkOf('k2', target) === 0, '旧索引：重读一次把 lk 补上（链接 1、直接写的 0）', [cL.lk, lkOf('k1', target), lkOf('k1', plain), lkOf('k2', target)]);
    ok(nNow === nWas && lkOf('k1', later) === 'none', '补核重读不新收：当时不在、现在有了的 later.png 不加进那次交付', [nWas, nNow]);
    ok(lkOf('k3', target) === 1 && st3.offset > offWas && st3.offset === fs.statSync(PL('cccc3333')).size && st3.re === undefined && st3.size > 0, '补核之后新写的交付照常收（lk = 1）；读到结尾，补核标记 re 收掉', [lkOf('k3', target), st3]);
    const cut0 = loadWorks(path.join(outL, 'index.json')); delete cut0.lk; for (const w of Object.values(cut0.works)) for (const it of w.media) delete it.lk;
    cut0.files[PL('gone-0000')] = { offset: 10, size: 10, mtimeMs: 1, sid: 'gone-0000' };
    cut0.works['gone-0000:x'] = { sid: 'gone-0000', ts: Date.now(), head: '', media: [{ ...c[0], lk: undefined }] };
    saveWorks(path.join(outL, 'index.json'), cut0);
    scanWorks({ root: rootL, out: outL, home: homeReal, thumbs: false });
    const cG = loadWorks(path.join(outL, 'index.json'));
    ok(cG.works['gone-0000:x'].media[0].lk === undefined && worksView(cG, { out: outL }).works.find((w) => w.key === 'gone-0000:x').media[0].uv === true, '记录已经不在的旧交付：补不了，一直算没核过（uv，手机不给）', cG.works['gone-0000:x']);
  }

  // ── 旧索引升级时记录被原地改短（12/16 Astra 复审第 2 条）：迁移把 offset 清零、旧读取位置挪进 re，「变短了从头读」原来就失效了，
  //    改短后的记录整份被当成补核（只补 lk、不新收），新交付漏掉，读取位置又存成新长度，下一趟也补不回来 ──
  {
    const M = (p) => path.join(homeReal, 'Projects/mig', p);
    const one = png(M('one.png'), 40, 30, [3, 3, 3]);
    // old：做成 12/16 以前的旧索引（没有 lk）；pend：已经迁移过（c.lk = 1），这份记录还没读到就被杀（还带着 re）；shrink：原地改短（同一个 inode），里面是一条新交付
    const run = (name, { old = false, pend = false, shrink = true }) => {
      const root = path.join(home, 'mig-' + name), out = path.join(home, 'mig-' + name + '-out'), idx = path.join(out, 'index.json'), f = path.join(root, '-proj', 'mig00000.jsonl');
      const two = M(name + '-two.png');
      write(f, asst('1', '原图 ' + one + '\n临时草稿 ' + two + '\n' + 'x'.repeat(300)));   // 交付时 two 还不在；垫一段字，让旧读取位置比改短后的记录长
      scanWorks({ root, out, home: homeReal, thumbs: false });
      const c0 = loadWorks(idx), offWas = c0.files[f].offset, inoWas = fs.statSync(f).ino;
      if (old) { delete c0.lk; for (const w of Object.values(c0.works)) for (const it of w.media) delete it.lk; }
      if (pend) c0.files[f] = { ...c0.files[f], size: -1, offset: 0, re: offWas };
      saveWorks(idx, c0);
      png(two, 40, 30, [4, 4, 4]);                                                   // two 现在有了
      if (shrink) fs.writeFileSync(f, asst('2', '新图 ' + two));
      const pre = { shorter: fs.statSync(f).size < offWas, sameIno: fs.statSync(f).ino === inoWas };
      scanWorks({ root, out, home: homeReal, thumbs: false });
      const c1 = loadWorks(idx);
      scanWorks({ root, out, home: homeReal, thumbs: false });
      const c2 = loadWorks(idx), st = c2.files[f];
      const names = (c, k) => (c.works['mig00000:' + k] ? c.works['mig00000:' + k].media.map((it) => path.basename(it.p) + '/' + it.lk).join() : 'none');
      return { pre, first: names(c1, '2'), second: names(c2, '2'), old1: names(c2, '1'), offset: st.offset === fs.statSync(f).size, re: st.re, lk: c2.lk, two: path.basename(two) };
    };
    const a = run('old-shrink', { old: true });
    ok(a.pre.shorter && a.pre.sameIno && a.first === a.two + '/0' && a.second === a.two + '/0' && a.offset && a.re === undefined && a.lk === 1,
      '旧索引升级：记录在升级前被原地改短（同一个 inode，比旧读取位置短）→ 当重写过的从头照常读，新交付第一趟就收、第二趟还在，读取位置是新长度，re 清掉', a);
    const p = run('pend-shrink', { pend: true });
    ok(p.pre.shorter && p.pre.sameIno && p.first === p.two + '/0' && p.second === p.two + '/0' && p.offset && p.re === undefined,
      '已经迁移、补核还没读到这份就被杀（带着 re），之后被原地改短 → 同样从头照常读，新交付收进来', p);
    const n = run('new-shrink', {});
    ok(n.pre.shorter && n.pre.sameIno && n.first === n.two + '/0' && n.re === undefined, '对照（迁移前，新索引）：原地改短照旧从头读、新交付收进来', n);
    const s = run('old-same', { old: true, shrink: false });
    ok(s.first === 'none' && s.old1 === 'one.png/0' && s.offset && s.re === undefined,
      '对照（旧索引升级、记录没变短）：照旧只补核——当时不在、现在有了的 two 不新收，one 补上 lk 0，读到结尾 re 收掉', s);
  }

  // ── 旧索引升级时记录被截短（12/16 Astra 三轮复审第 1 条）：保留旧消息 1（写了 a、b，当时只有 a）、截掉尾部、再追加一条真正的新交付 c。
  //    二轮的修法认出变短后从头读、re 丢掉，保留下来的旧交付失去补核限制，后来才有的 b 被新收进来（lk 0，手机能读原件）。
  //    旧交付只补核、新交付照常收：旧索引里已经有的交付编号不新收 ──
  {
    const T = (p) => path.join(homeReal, 'Projects/trim', p);
    const a = png(T('a.png'), 40, 30, [21, 22, 23]);
    // old：升级前的旧索引（没有 lk）；pend：已经迁移、补核还没读到这份就被杀（带着 re，作品还没补上 lk）；都不是 = 迁移前的新索引（对照）。
    // how：trim = 原地截短（同一个 inode，比旧读取位置短）、swap = 整份换成另一个文件（新 inode、更长）、grow = 只追加（对照）；same：追加的是同一条消息（同一个 message.id）
    const run = (name, { old = false, pend = false, how = 'trim', same = false }) => {
      const root = path.join(home, 'trm-' + name), out = path.join(home, 'trm-' + name + '-out'), idx = path.join(out, 'index.json'), f = path.join(root, '-proj', 'trm00000.jsonl');
      const b = T(name + '-b.png'), c = T(name + '-c.png');
      const first = asst('1', '原图 ' + a + '\n临时草稿 ' + b), tail = asst('2', '说明'.repeat(150));
      write(f, first + tail);
      scanWorks({ root, out, home: homeReal, thumbs: false });
      const c0 = loadWorks(idx), offWas = c0.files[f].offset, inoWas = fs.statSync(f).ino;
      if (old || pend) for (const w of Object.values(c0.works)) for (const it of w.media) delete it.lk;
      if (old) delete c0.lk;
      if (pend) c0.files[f] = { ...c0.files[f], size: -1, offset: 0, re: offWas };
      saveWorks(idx, c0);
      png(b, 40, 30, [24, 25, 26]); png(c, 40, 30, [27, 28, 29]);                // b、c 现在都有了
      const add = asst(same ? '1' : '3', '新交付 ' + c);
      if (how === 'trim') fs.writeFileSync(f, first + add);
      else if (how === 'swap') { fs.writeFileSync(f + '.new', first + tail + add); fs.renameSync(f + '.new', f); }
      else fs.appendFileSync(f, add);
      const pre = { shorter: fs.statSync(f).size < offWas, sameIno: fs.statSync(f).ino === inoWas };
      scanWorks({ root, out, home: homeReal, thumbs: false });
      const c1 = loadWorks(idx);
      scanWorks({ root, out, home: homeReal, thumbs: false });
      const c2 = loadWorks(idx), nm = (p) => path.basename(p).replace(name + '-', '');
      const all = (cw) => Object.entries(cw.works).flatMap(([k, w]) => w.media.map((it) => k.split(':')[1] + ':' + nm(it.p) + '/' + it.lk)).sort().join();
      const inView = worksView(c2, { out }).works.some((w) => w.media.some((m) => m.v === b));
      return { pre, first: all(c1), second: all(c2), inView, re: c2.files[f].re, offset: c2.files[f].offset === fs.statSync(f).size };
    };
    const want = '1:a.png/0,3:c.png/0';
    const x = run('old-trim', { old: true });
    ok(x.pre.shorter && x.pre.sameIno && x.first === want && x.second === want && !x.inView && x.re === undefined && x.offset,
      '旧索引 + 升级前原地截短（留下旧消息 1、追加新交付 3）：旧交付只补核（a 补上 lk 0，后来才有的 b 不收，手机按 id 也要不到），新交付 c 照常收；第二趟还是这样', x);
    const y = run('pend-trim', { pend: true });
    ok(y.pre.shorter && y.pre.sameIno && y.first === want && y.second === want && !y.inView && y.re === undefined,
      '已经迁移、补核还没读到这份（带着 re），之后原地截短 → 同样旧交付只补核、b 不收，c 照常收', y);
    const z = run('old-swap', { old: true, how: 'swap' });
    ok(!z.pre.sameIno && z.first === want && z.second === want && !z.inView && z.re === undefined,
      '旧索引 + 升级前整份换成另一个文件（新 inode，旧消息原样在里面）→ 旧交付只补核、b 不收，c 照常收', z);
    const s1 = run('old-trim-same', { old: true, same: true });
    ok(s1.pre.shorter && /(^|,)1:a\.png\/0(,|$)/.test(s1.second) && !/b\.png/.test(s1.second) && !s1.inView,
      '旧索引 + 截短后追加的是同一条消息：认不出哪几行是旧的，整条只补核——b 不收（同一条里新写的 c 宁可漏收）', s1);
    const g = run('old-grow', { old: true, how: 'grow' });
    ok(!g.pre.shorter && g.pre.sameIno && g.second === want && !g.inView, '对照（旧索引、没截短、只追加另一条消息）：照旧 b 不收、c 收', g);
    const n = run('new-trim', {});
    ok(n.pre.shorter && /(^|,)1:a\.png\/0(,|$)/.test(n.second) && /(^|,)3:c\.png\/0(,|$)/.test(n.second) && n.re === undefined,
      '对照（迁移前的新索引、原地截短）：照旧从头读，新交付 c 收进来、a 还在（这条路这次没改）', n);
  }

  // ── 同一条消息跨升级追加（12/16 Astra 复审第 3 条）：旧版读到消息 1（写了 a 和 b，当时只有 a），之后 b 有了，同一条消息又追加一行写 c。
  //    升级后补核原来把两段拼成一整段、按最后一行算成新交付，b 被新收进来（lk 0，手机能读）。旧段只补核，新段照常收，并进同一件作品 ──
  {
    const S = (p) => path.join(homeReal, 'Projects/straddle', p);
    const a = png(S('a.png'), 40, 30, [5, 6, 7]);
    // old：升级前的旧索引（没有 lk）；same：追加的那行是不是同一条消息（同一个 message.id）；again：追加的那行自己又写了一次 b；bFirst：消息 1 只写了 b（当时一件都没收）
    const run = (name, { old = true, same = true, again = false, bOnly = false }) => {
      const root = path.join(home, 'sdl-' + name), out = path.join(home, 'sdl-' + name + '-out'), idx = path.join(out, 'index.json'), f = path.join(root, '-proj', 'sdl00000.jsonl');
      const b = S(name + '-b.png'), c = S(name + '-c.png');
      write(f, asst('1', (bOnly ? '' : '原图 ' + a + '\n') + '临时草稿 ' + b));
      scanWorks({ root, out, home: homeReal, thumbs: false });
      const c0 = loadWorks(idx);
      if (old) { delete c0.lk; for (const w of Object.values(c0.works)) for (const it of w.media) delete it.lk; }
      saveWorks(idx, c0);
      png(b, 40, 30, [8, 8, 8]); png(c, 40, 30, [9, 9, 9]);
      fs.appendFileSync(f, asst(same ? '1' : '2', '补图 ' + c + (again ? '\n再写一次 ' + b : '')));
      scanWorks({ root, out, home: homeReal, thumbs: false }); scanWorks({ root, out, home: homeReal, thumbs: false });
      const cw = loadWorks(idx), nm = (p) => path.basename(p).replace(name + '-', '');
      const all = Object.entries(cw.works).flatMap(([k, w]) => w.media.map((it) => k.split(':')[1] + ':' + nm(it.p) + '/' + it.lk)).sort().join();
      const inView = worksView(cw, { out }).works.some((w) => w.media.some((m) => m.v === b));
      return { all, inView, re: cw.files[f].re };
    };
    const x = run('old-same', {});
    ok(x.all === '1:a.png/0,1:c.png/0' && !x.inView && x.re === undefined, '旧索引 + 同一条消息跨升级追加：旧段只补核（a 补上 lk 0、当时不在的 b 不新收，手机按 id 也要不到），新段的 c 照常收进同一件', x);
    const y = run('old-other', { same: false });
    ok(y.all === '1:a.png/0,2:c.png/0' && !y.inView, '对照（旧索引、追加的是另一条消息）：b 照旧不收，c 收进新的那件', y);
    const z = run('new-same', { old: false });
    ok(z.all === '1:a.png/0,1:c.png/0' && !z.inView, '对照（迁移前，新索引、同一条消息追加）：从上次读到的地方续读，b 照旧不收', z);
    const w = run('old-again', { again: true });
    ok(w.all === '1:a.png/0,1:b.png/0,1:c.png/0' && w.inView, '旧索引 + 同一条消息追加的那行自己又写了 b：新段写到的照常收（只拦旧段）', w);
    const v = run('old-bonly', { bOnly: true });
    ok(v.all === '1:c.png/0' && !v.inView, '旧索引 + 消息 1 当时一件都没收（只写了不在的 b）、同一条追加 c：只收 c，b 不收', v);
  }

  // ── 手机不给看的那几项（ln / uv），名字不能是链接指去的目标那份（12/16 Astra 复审第 7 条）：n、ti 都从目标来，本机照旧用；
  //    另记交付里实际写出来的名字 wn，server.mjs worksRemote 发给手机的是它（服务那一侧在 works-remote.test 核）──
  {
    const W = (p) => path.join(homeReal, 'Projects/wn', p);
    const plain = write(W('mine/plain.html'), '<title>普通</title>');
    const target = write(W('other/target.html'), '<title>ONLY_IN_TARGET</title>'), ref = W('mine/ref.html'); fs.symlinkSync(target, ref);
    const gal = W('gal'); png(W('gal/g1.png'), 40, 30, [11, 12, 13]); png(W('gal/g2.png'), 40, 30, [14, 15, 16]);
    const galLink = W('mine/gal-link'); fs.symlinkSync(gal, galLink);                                  // 写的是指到图集文件夹的链接
    const cv = W('cv'); write(path.join(cv, 'v1.html'), '<title>一</title>'); write(path.join(cv, 'v2.html'), '<title>二</title>'); fs.symlinkSync('v1.html', path.join(cv, 'v3.html'));   // 普通文件夹里的一项是链接
    const m = (p) => mediaOf(p, { home: homeReal });
    const a = m(ref), b = m(plain), g = m(galLink), gd = m(gal), c = m(cv);
    ok(a.length === 1 && a[0].lk === 1 && a[0].n === 'target.html' && a[0].ti === 'ONLY_IN_TARGET' && a[0].wn === 'ref.html', '写的是链接：n、ti 照旧是目标的（本机看），另记写出来的名字 wn = ref.html', a);
    ok(b[0] && b[0].lk === 0 && !('wn' in b[0]) && gd.length === 2 && gd.every((x) => x.lk === 0 && !('wn' in x)), '对照：直接写的文件、直接写的图集文件夹：不记 wn', [b, gd]);
    ok(g.length === 2 && g.every((x) => x.lk === 1 && x.wn === 'gal-link'), '写的是指到图集文件夹的链接：每一项的 wn 都是文件夹写出来的名字（里面的文件名是目标那边的）', g);
    const v3 = c.find((x) => x.lk === 1);
    ok(c.length === 3 && v3 && v3.wn === 'v3.html' && v3.n === 'v1.html' && c.filter((x) => x.lk === 0).every((x) => !('wn' in x)), '普通文件夹里的某一项是链接：wn 是它在这个文件夹里的名字，别的项不记', c);
    const view = worksView({ files: {}, works: { k: { sid: 's', ts: Date.now(), head: '', media: [{ ...a[0] }, { ...b[0] }, { ...b[0], id: 'u'.repeat(20), lk: undefined }] } } }, { out: path.join(home, 'wn-out0') }).works[0].media;
    ok(view[0].ln && view[0].wn === 'ref.html' && view[0].n === 'target.html' && view[0].ti === 'ONLY_IN_TARGET' && !('wn' in view[1]) && view[2].uv && !('wn' in view[2]), '给界面的样子：ln 的那项带 wn（本机照旧带目标的名字和标题），直接写的、uv 的不带', view);
    const root = path.join(home, 'wn-root'), out = path.join(home, 'wn-out'), idx = path.join(out, 'index.json'), f = path.join(root, '-proj', 'wn000000.jsonl');
    write(f, asst('1', '网页 ' + ref + '\n图集 ' + galLink + '\n直接写的 ' + plain));
    scanWorks({ root, out, home: homeReal, thumbs: false });
    const c1 = loadWorks(idx), wns = (x) => x.works['wn000000:1'].media.map((it) => it.n + '>' + it.wn + '/' + it.lk).sort().join();
    const before = wns(c1);
    ok(before === 'g1.png>gal-link/1,g2.png>gal-link/1,plain.html>undefined/0,target.html>ref.html/1', '扫描：ln 的那几项记下写出来的名字，直接写的不记', before);
    delete c1.lk; for (const w of Object.values(c1.works)) for (const it of w.media) { delete it.lk; delete it.wn; }   // 12/16 以前的旧索引：没有 lk，也没有 wn
    saveWorks(idx, c1);
    const v0 = worksView(c1, { out }).works[0].media;
    ok(v0.length === 4 && v0.every((x) => x.uv && !('wn' in x)), '旧索引补核前：都是 uv、没有 wn（手机那边只能给空名字，见 works-remote）', v0);
    scanWorks({ root, out, home: homeReal, thumbs: false });
    ok(wns(loadWorks(idx)) === before, '旧索引补核：lk 和写出来的名字 wn 一起补上', wns(loadWorks(idx)));
  }

  // ── 任务所属项目给手机的那份（12/16 Astra 三轮复审第 3 条）：ln、uv 那几项的 p 是链接指去的目标（旧索引的是当时解析到的那份），拿它认项目会带出目标的文件名
  //    或项目文件夹名。有这种项的任务另认一次、只拿直接写的（lk 0），记在 rproject；本机的 project 照旧用全部（server.mjs worksRemote 换上，服务那一侧在 works-remote.test 核）──
  {
    const calls = [], base = (ps) => ps.map((p) => path.basename(p)).join('+');
    const who = (sid, st, paths) => { calls.push(sid + ':' + base(paths)); return { project: { key: 'k', name: base(paths) } }; };
    const item = (ch, p, lk) => ({ id: ch.repeat(20), k: 'image', n: path.basename(p), p, sz: 1, mt: 1, o: 1, ...(lk === undefined ? {} : { lk }) });
    const now = Date.now();
    const c = { files: {}, works: {
      'mix:1': { sid: 'mix', ts: now, head: '', media: [item('a', '/w/Projects/mine/a.png', 0), item('b', '/w/Projects/TARGET_DIR/t.png', 1), item('c', '/w/Projects/OLD_DIR/u.png', undefined)] },
      'plain:1': { sid: 'plain', ts: now, head: '', media: [item('d', '/w/Projects/mine/d.png', 0)] },
      'link:1': { sid: 'link', ts: now, head: '', media: [item('e', '/w/Projects/ONLY_TARGET.html', 1)] },
    } };
    const v = worksView(c, { out: path.join(home, 'rp-out'), who }), T = (sid) => v.tasks.find((t) => t.sid === sid) || {};
    ok(T('mix').project && T('mix').project.name === 'a.png+t.png+u.png' && T('mix').rproject && T('mix').rproject.name === 'a.png',
      '有 ln、uv 项的任务：本机的项目照旧拿全部认，给手机的 rproject 只拿直接写的（lk 0）那几项认', T('mix'));
    ok(T('link').project && T('link').project.name === 'ONLY_TARGET.html' && T('link').rproject && T('link').rproject.name === '',
      '只有 ln 项的任务：给手机的那份一个路径都不拿（项目只能靠标题、工作目录认）', T('link'));
    ok(T('plain').project && !('rproject' in T('plain')) && calls.filter((x) => x.startsWith('plain:')).length === 1, '对照：全是直接写的任务不另认（不带 rproject，只认一次）', [T('plain'), calls]);
  }

  // ── 手机只拿得到能证明是新交付的（12/16 方案甲，总管 4c 定；Astra 三轮复审第 3 条）：能证明 = 和上次扫描是同一个文件（dev + inode）、上次读到的位置前面没被改过、
  //    这条交付落在这份记录读到过的最远位置以后。记录被重写、截短、换了文件、备份还原，旧索引迁移时证明不了的，读取状态读不懂的：扫到的交付照常收（本机作品列表不变），
  //    给手机的那份标 uv（server.mjs 不给原件和缩略图；路由那一侧在 works-phone-table.mjs、works-remote.test 核）。
  //    探针 b：旧交付里写了、当时不在、后来才出现的文件；c：新交付写的。yes = 手机能拿，no = 本机有、手机不给，none = 本机也没收 ──
  {
    const Q = (p) => path.join(homeReal, 'Projects/proof', p);
    const a = png(Q('a.png'), 40, 30, [31, 32, 33]);
    const OLD_KEYS = ['offset', 'size', 'mtimeMs', 'ino', 'sid', 'cwd', 'name', 'first', 'firstTry'];   // 12/16 以前（旧版）每份记录的读取状态只有这几栏
    const run = (name, steps) => {
      const root = path.join(home, 'prf-' + name), out = path.join(home, 'prf-' + name + '-out'), idx = path.join(out, 'index.json'), f = path.join(root, '-proj', 'prf00000.jsonl');
      const b = Q(name + '-b.png'), c = Q(name + '-c.png');
      const scan = () => { scanWorks({ root, out, home: homeReal, thumbs: false }); return loadWorks(idx); };
      const oldIndex = (keepLk) => { const x = loadWorks(idx); if (!keepLk) { delete x.lk; for (const w of Object.values(x.works)) for (const it of w.media) delete it.lk; } for (const [k, st] of Object.entries(x.files)) x.files[k] = Object.fromEntries(Object.entries(st).filter(([y]) => OLD_KEYS.includes(y))); saveWorks(idx, x); };
      const k = { f, b, c, scan, oldIndex, idx, L1: asst('1', '原图 ' + a + '\n草稿 ' + b), T: asst('2', '说明'.repeat(150)), N: asst('3', '新交付 ' + c), more: {} };
      const pre = steps(k);
      scan(); scan();
      const v = worksView(loadWorks(idx), { out }).works.flatMap((w) => w.media);
      const st = (p) => { const m = v.find((x) => x.n === path.basename(p)); return !m ? 'none' : m.uv || m.ln ? 'no' : 'yes'; };
      const r = { pre, a: st(a), b: st(b), c: st(c), all: [...new Set(v.map((x) => x.n.replace(name + '-', '')))].sort().join() };
      for (const [key, p] of Object.entries(k.more)) r[key] = st(p);
      return r;
    };
    const ino = (f) => fs.statSync(f).ino, size = (f) => fs.statSync(f).size;
    const x1 = run('append', (k) => { write(k.f, k.L1 + k.T); k.scan(); png(k.b); png(k.c); fs.appendFileSync(k.f, k.N); });
    ok(x1.b === 'none' && x1.c === 'yes' && x1.a === 'yes', '对照（同一个文件、只在末尾追加）：新交付 c 手机照给；旧交付里后来才有的 b 本来就不重读', x1);
    const x2 = run('rewrite-same', (k) => { write(k.f, k.L1 + k.T); k.scan(); const s0 = size(k.f), i0 = ino(k.f); png(k.b); png(k.c); fs.writeFileSync(k.f, k.L1 + asst('2', '解释'.repeat(150))); const pre = size(k.f) === s0 && ino(k.f) === i0; k.scan(); fs.appendFileSync(k.f, k.N); return pre; });
    ok(x2.pre && x2.b === 'none' && x2.c === 'yes', '原地重写成一样长（什么都没读到），那一趟之后正常追加的 c 照给：指纹每趟按重写后的内容重记', x2);
    const x3 = run('rewrite-longer', (k) => { write(k.f, k.L1 + k.T); k.scan(); const s0 = size(k.f), i0 = ino(k.f); png(k.b); png(k.c); fs.writeFileSync(k.f, user('x'.repeat(s0 + 10), homeReal) + k.L1 + k.T + k.N); return ino(k.f) === i0 && size(k.f) > s0; });
    ok(x3.pre && x3.b === 'no' && x3.c === 'no' && x3.all === 'a.png,b.png,c.png', '原地重写变长（同一个 inode，开头垫一行，旧交付整条挪到上次读到的位置后面）：b、c 本机照收，手机都不给（指纹对不上）', x3);
    const x4 = run('trim', (k) => { write(k.f, k.L1 + k.T); k.scan(); const s0 = size(k.f), i0 = ino(k.f); png(k.b); png(k.c); fs.writeFileSync(k.f, k.L1 + k.N); return ino(k.f) === i0 && size(k.f) < s0; });
    ok(x4.pre && x4.b === 'no' && x4.c === 'no' && x4.all === 'a.png,b.png,c.png', '截短（保留旧消息再追加新交付）：本机照旧从头读、b 和 c 都收，手机都不给', x4);
    const x5 = run('swap', (k) => { write(k.f, k.L1 + k.T); k.scan(); const i0 = ino(k.f); png(k.b); fs.writeFileSync(k.f + '.new', k.L1 + k.T); fs.renameSync(k.f + '.new', k.f); return ino(k.f) !== i0; });
    ok(x5.pre && x5.b === 'no' && x5.a === 'yes', '换了文件（内容逐字节一样、inode 不同）：b 手机不给；a 原来就能看，照旧能看', x5);
    const bak = (k) => { const p = k.f + '.bak'; fs.copyFileSync(k.f, p); return p; };
    const x6 = run('restore', (k) => { write(k.f, k.L1 + k.T); k.scan(); const p = bak(k); fs.appendFileSync(k.f, asst('4', '后来又聊了几句')); k.scan(); const i0 = ino(k.f); png(k.b); fs.copyFileSync(p, k.f + '.r'); fs.rmSync(p); fs.renameSync(k.f + '.r', k.f); return ino(k.f) !== i0; });
    ok(x6.pre && x6.b === 'no', '备份还原（拷回旧版本、换了文件）：旧交付里后来才有的 b 手机不给', x6);
    const x7 = run('restore-cp', (k) => { write(k.f, k.L1 + k.T); k.scan(); const p = bak(k); fs.appendFileSync(k.f, asst('4', '后来又聊了几句')); k.scan(); const i0 = ino(k.f); png(k.b); fs.writeFileSync(k.f, fs.readFileSync(p)); fs.rmSync(p); return ino(k.f) === i0; });
    ok(x7.pre && x7.b === 'no', '备份还原（cp 原地覆盖成旧版本，inode 不变）：b 手机不给', x7);
    const x8 = run('trim-restore', (k) => { const L0 = asst('0', '开头 ' + a); write(k.f, L0 + k.L1 + k.T); k.scan(); const full = fs.readFileSync(k.f), i0 = ino(k.f); fs.writeFileSync(k.f, L0); k.scan(); png(k.b); png(k.c); fs.writeFileSync(k.f, Buffer.concat([full, Buffer.from(k.N)])); return ino(k.f) === i0; });
    ok(x8.pre && x8.b === 'no' && x8.c === 'yes', '截短以后又原地拷回完整备份（前面那段和截短后的一样，指纹对得上）：拷回来的旧交付落在读到过的最远位置以前，b 不给；再往后新写的 c 照给', x8);
    const x9 = run('gallery-swap', (k) => { const G = Q('gal-' + 'x'); png(path.join(G, 'g1.png'), 40, 30, [41, 41, 41]); png(path.join(G, 'g2.png'), 40, 30, [42, 42, 42]); const Lg = asst('1', '图集 ' + G); write(k.f, Lg + k.T); k.scan(); k.more.gb = png(path.join(G, 'gallery-swap-gb.png'), 40, 30, [43, 43, 43]); k.more.g1 = path.join(G, 'g1.png'); fs.writeFileSync(k.f + '.new', Lg + k.T); fs.renameSync(k.f + '.new', k.f); });
    ok(x9.gb === 'no' && x9.g1 === 'yes' && x9.all === 'g1.png,g2.png,gb.png', '交付写的是图集文件夹，后来多一张 + 换了文件：多出来的那张本机照收、手机不给；原来就有的照旧能看', x9);
    const x10 = run('mig-append', (k) => { write(k.f, k.L1 + k.T); k.scan(); k.oldIndex(); png(k.b); png(k.c); fs.appendFileSync(k.f, k.N); });
    ok(x10.a === 'yes' && x10.b === 'none' && x10.c === 'no', '旧索引迁移 + 正常追加：补核补上的 a 照旧能看，补核那一趟新读到的 c 证明不了（旧读取状态没有 dev、指纹），手机不给', x10);
    const x11 = run('mig-trim', (k) => { write(k.f, k.L1 + k.T); k.scan(); k.oldIndex(); png(k.b); png(k.c); fs.writeFileSync(k.f, k.L1 + k.N); return size(k.f) < Buffer.byteLength(k.L1 + k.T); });
    ok(x11.pre && x11.a === 'no' && x11.b === 'none' && x11.c === 'no', '旧索引迁移时截短：b 照旧不收；a 从改写过的记录补上 lk 也不放开（原来手机不能看的不因为这一趟变能看），c 不给', x11);
    const x12 = run('mig-noid', (k) => { const Lb = asst('1', '草稿 ' + k.b); write(k.f, Lb + k.T); k.scan(); k.oldIndex(); png(k.b); png(k.c); fs.writeFileSync(k.f, Lb + k.N); });
    ok(x12.b === 'no' && x12.c === 'no' && x12.all === 'b.png,c.png', '旧索引里没有这个交付编号（交付 1 当时一件没收）+ 迁移时截短：b 本机照收、手机不给（Astra 三轮复审 3a）', x12);
    const x13 = run('old-state', (k) => { write(k.f, k.L1 + k.T); k.scan(); k.oldIndex(true); png(k.b); png(k.c); fs.appendFileSync(k.f, k.N); });
    ok(x13.c === 'no' && x13.a === 'yes', '读取状态是上一版记的（没有 dev、指纹），之后正常追加：读不懂，c 手机不给；a 照旧', x13);
    const x14 = run('dev-changed', (k) => { write(k.f, k.L1 + k.T); k.scan(); const x = loadWorks(k.idx); x.files[k.f].dev = Number(x.files[k.f].dev) + 1; saveWorks(k.idx, x); png(k.b); png(k.c); fs.appendFileSync(k.f, k.N); });
    ok(x14.c === 'no', '读取状态记的 dev 和现在的不一样（换了盘，inode 号碰巧一样）：不算同一个文件，c 手机不给', x14);
    const x15 = run('recover', (k) => { write(k.f, k.L1 + k.T); k.scan(); png(k.b); png(k.c); fs.writeFileSync(k.f, k.L1 + k.N); k.scan(); k.more.d = png(Q('recover-d.png'), 40, 30, [44, 44, 44]); fs.appendFileSync(k.f, 'x'.repeat(5000) + '\n' + asst('5', '再交付 ' + k.more.d)); });
    ok(x15.b === 'no' && x15.c === 'no' && x15.d === 'yes', '截短那一趟以后，正常追加、落在读到过的最远位置以后的新交付 d 照给（不是一被改写就永远关）', x15);
    const x16 = run('first-seen', (k) => { png(k.b); png(k.c); write(k.f, k.L1 + k.T + k.N); });
    ok(x16.b === 'yes' && x16.c === 'yes', '对照（第一次扫到的记录）：照常算新的，b、c 都给（复制来的旧会话认不出，已知没拦）', x16);
    const LT = Q('up/target.png'), LR = Q('up/ref.png'); png(LT, 40, 30, [45, 45, 45]); fs.symlinkSync(LT, LR);
    const x17 = run('link-upgrade', (k) => { write(k.f, asst('1', '图 ' + LR) + k.T); k.scan(); k.more.t = LT; fs.writeFileSync(k.f + '.new', asst('1', '图 ' + LR + '\n' + LT) + k.T); fs.renameSync(k.f + '.new', k.f); });
    ok(x17.t === 'no', '交付写的是链接（手机不能看），换了文件以后同一条交付又直接写了目标：从改写过的记录补成直接写的，也不放开', x17);
  }

  // 缩略图文件名的规矩（/wk/ 只发这种名字）
  ok(THUMB_RE.test('0123456789abcdef0123.jpg') && !THUMB_RE.test('../index.json') && !THUMB_RE.test('0123456789ABCDEF0123.jpg') && !THUMB_RE.test('0123456789abcdef01234.jpg') && !THUMB_RE.test('0123456789abcdef0123.png') && !THUMB_RE.test('0123456789abcdef0123.jpg/..'), '缩略图名字：只认 20 位小写十六进制 + .jpg');
  ok(volatile('/private/tmp/x.png') && volatile('/private/var/folders/ab/x.png') && !volatile('/Users/Shared/x/Desktop/a.png') && !volatile('/tmp/x.png'), '会被清掉的位置：认真身 /private/tmp、/private/var/folders；/Users 下的不算');
} finally {
  fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(vol, { recursive: true, force: true });
}
console.log(`\n执行 ${pass + fail} 项：${pass} 过，${fail} 不过；跳过 ${skip} 项`);
process.exit(fail ? 1 : 0);
