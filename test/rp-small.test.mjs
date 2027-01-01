/**
 * [INPUT]: ../smallpic.mjs（直接调）、../server.mjs（真起可写试验实例，remote 开着；假 sips 经 CCBOARD_SIPS 注入）、/usr/bin/sips、/usr/sbin/lsof。不开浏览器、不开 tmux 窗口。
 * [OUTPUT]: 逐项打印 ok / FAIL，最后一行「结果：N 过，M 没过」，退出码 0 = 全过。
 * [POS]: test/ 的「手机看图时的小图」（12/22）：GET /rp/<钥匙>/<名字>?w=480。
 *        [A] 不起服务：按文件头认图、宽度只认 480、同时最多 2 个、同一张只做一次、排满回原图、断了的不做、做不出来记 10 分钟、超时、连着卡死就先全给原图、总量上限删最久没用的、临时文件清干净、
 *            临时文件写不进时借来的 fd 还开着、写坏的缓存重做、缓存文件夹跑着的时候换成链接就不用、慢盘上抄不完的记下来不再白等。
 *        [B] 起服务：老网址一个字没变；小图的应答；不多放行一个文件（过期、换登录、撤销、换成链接、换 inode、名字不对，缓存里先有小图也不给）；做的时候别的接口照答；
 *            途中撤销（又配上同号的也算）→ 404；途中同一台设备又列了一次 → 照发；途中换文件 → 小图照发、版本是核过的那一份；断开 50 次 fd 不漏；做不出来（含磁盘写不进）回原图；
 *            原图改写后给新图；作品现成的缩略图不用；列表里的 v。
 * [PROTOCOL]: Update this header on change, then check test/CLAUDE.md
 */
// 用法：node test/rp-small.test.mjs [源码目录]            只停自己起的那一个进程；端口向系统要空的
//       node test/rp-small.test.mjs --mutants [名字…]     每个改坏版拷一份源码改一句，点名的那一条必须变红（别的条红了不算数）；没改的那份一起跑当对照。T_JOBS 几个一起（默认 4）
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net'; import zlib from 'node:zlib'; import http from 'node:http';
import crypto from 'node:crypto'; import { EventEmitter } from 'node:events'; import { spawn, spawnSync, execFileSync } from 'node:child_process';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE, '..'));

if (process.argv.includes('--mutants')) {
  const CHECK = "if (!now || now.dev !== it.dev || now.real !== it.real || !rpKeyOk(now, devices, rem.login, Date.now())) { shut();";
  const M = {
    'small-before-open':   ['server.mjs', "  const o = rpOpen(it.real, it.fid); if (!o) return nope();          //", "  const o = rpOpen(it.real, it.fid) || (wantSmall(u) ? (() => { try { const fd = fs.openSync(it.real, 'r'), s = fs.fstatSync(fd, { bigint: true }); return { fd, size: Number(s.size), ver: rpVer(s) }; } catch { return null; } })() : null); if (!o) return nope();          //", '] 换成了链接：404'],   // 核不过的也照做小图：换成的那个文件就这么发出去了
    'small-no-key':        ['server.mjs', "  if (!rpKeyOk(it, devices, rem.login, Date.now())) { if (it", "  if (!(it && wantSmall(u)) && !rpKeyOk(it, devices, rem.login, Date.now())) { if (it", '不做小图的（视频、网页'],
    'small-any-name':      ['server.mjs', "if (name !== it.name || !type) return nope();", "if ((name !== it.name && !wantSmall(u)) || !type) return nope();", '] 名字不对：404'],
    'small-no-recheck':    ['server.mjs', CHECK, "if (false) { shut();", '做到一半在 Mac 上撤销了这台设备'],
    'small-recheck-key':   ['server.mjs', CHECK, "if (!now || now.real !== it.real || !rpKeyOk(now, devices, rem.login, Date.now())) { shut();", '做到一半撤销了、又配上一台同号的：旧的那一次 404'],   // 不比设备对象：撤销后配上同号的，旧的那一次就放行了
    'small-recheck-same':  ['server.mjs', CHECK, "if (now !== it || !rpKeyOk(it, devices, rem.login, Date.now())) { shut();", '：照发小图'],   // 必须同一个对象：重新打开图集，在途的小图全 404
    'small-recheck-dev':   ['server.mjs', CHECK, "if (!now || now.dev !== it.dev || now.real !== it.real) { shut();", '做到一半在 Mac 上撤销了这台设备'],
    'small-leak-gone':     ['server.mjs', "if (res.destroyed || req.socket.destroyed) return shut();", "if (res.destroyed || req.socket.destroyed) return;", '等的时候断开 50 次'],
    'small-leak-pic':      ['server.mjs', "    if (pic) { shut(); res.writeHead(", "    if (pic) { res.writeHead(", '等的时候断开 50 次'],
    'small-any-width':     ['smallpic.mjs', "return w.length === 1 && w[0] === String(SMALL_PX);", "return w.length === 1 && Number(w[0]) === SMALL_PX;", '宽度只认正好一个'],
    'small-width-twice':   ['smallpic.mjs', "return w.length === 1 && w[0] === String(SMALL_PX);", "return w[0] === String(SMALL_PX);", '宽度只认正好一个'],
    'small-lanes':         ['smallpic.mjs', "lanes: 2, queue: 200,", "lanes: 3, queue: 200,", '5 张一起要：同时只起 2 个 sips'],
    'small-queue':         ['smallpic.mjs', "waiting >= L.lanes + L.queue || ", "", '再来的马上回原图'],
    'small-no-join':       ['smallpic.mjs', "let f = flights.get(o.ver), ended", "let f = null, ended", '同一张的 4 个请求拿到同一份'],
    'small-gone-runs':     ['smallpic.mjs', "w.out = true; f.ws.delete(w); ", "w.out = true; ", '200 个排着的全断了'],   // 只拿掉后面那句 drop 不会红：轮到它时没有人可借 fd，照样不做，只是白排一次队
    'small-no-timeout':    ['smallpic.mjs', "late = true; c.kill('SIGKILL');", "", 'sips 卡住：到点停掉'],
    'small-no-wait':       ['smallpic.mjs', "const t = setTimeout(leave, L.waitMs);", "const t = 0;", '一个请求最多等 waitMs'],
    'small-wait-8s':       ['smallpic.mjs', "waitMs: 5000,", "waitMs: 8000,", '不另给上限时'],
    'small-sips-8s':       ['smallpic.mjs', "sipsMs: 5000,", "sipsMs: 8000,", '不另给上限时'],
    'small-no-bad':        ['smallpic.mjs', "bad.set(v, Date.now() + L.badMs);", "", '做不出来的那一版不再起进程'],
    'small-slow-early':    ['smallpic.mjs', "if (f.ws.size) return true;", "if (f.ws.size && !(Date.now() - t0 > L.waitMs / 2)) return true;", '慢盘上抄不完的那张'],   // 还有人在等，抄过一半时间就自己放弃
    'small-slow-forgets':  ['smallpic.mjs', "if (Date.now() - t0 > L.waitMs / 2) { skip(f.ver);", "if (false) { skip(f.ver);", '慢盘上抄不完的那张'],                   // 慢盘上抄不完的不记：每次都白等满
    'small-slow-late':     ['smallpic.mjs', "{ skip(f.ver); log('抄得太慢", "{ setTimeout(() => skip(f.ver), 3000); log('抄得太慢", '慢盘上停抄就记下'],                       // 摘了牌过一会儿才记：中间另起的那一趟做成了，之后来的还是原图
    'small-slow-queue':    ['smallpic.mjs', ["f = { ver: o.ver, ws: new Set() };", "t0 = Date.now();"], ["f = { ver: o.ver, ws: new Set(), born: Date.now() };", "t0 = f.born;"], '排队占了大半时间'],   // 把排队的时间也算进去：排得久的好图被记
    'small-slow-gap':      ['smallpic.mjs', "let t0 = Infinity;", "let t0 = Date.now();", '比文件夹的那一下人都走了'],                                      // 把比文件夹那一下也算进去：一段都没抄就记成太慢
    'small-slow-hasty':    ['smallpic.mjs', "if (Date.now() - t0 > L.waitMs / 2) { skip(f.ver);", "if (true) { skip(f.ver);", '刚开始抄就划走的不算'],                    // 刚点开就划走的也记：回头再看就没有小图
    'small-no-cap':        ['smallpic.mjs', "if (total > L.cap) await (sweeping", "if (false) await (sweeping", '超了上限：从最久没用的删到线下'],
    'small-cap-newest':    ['smallpic.mjs', "all.sort((a, b) => a.at - b.at);", "all.sort((a, b) => b.at - a.at);", '超了上限：从最久没用的删到线下'],
    'small-no-touch':      ['smallpic.mjs', "'.jpg'), true);", "'.jpg'));", '超了上限：从最久没用的删到线下'],
    'small-tmp-left':      ['smallpic.mjs', "finally { for (const x of [src, out]) await fsp.rm(x, { force: true }).catch(() => {}); }", "finally {}", '临时文件做完就没了'],
    'small-tmp-start':     ['smallpic.mjs', "    for (const n of await fsp.readdir(tmp)) if (TMP.test(n)) await fsp.rm(path.join(tmp, n), { force: true });\n", "", '启动时只清自己上次留下的'],
    'small-tmp-others':    ['smallpic.mjs', "if (TMP.test(n)) await fsp.rm(path.join(tmp, n), { force: true });", "await fsp.rm(path.join(tmp, n), { recursive: true, force: true });", '启动时只清自己上次留下的'],   // 不是自己起的名字也删
    'small-tmp-open':      ['smallpic.mjs', "fsp.open(to, 'wx', 0o600)", "fsp.open(to, 'wx')", '抄出来的临时文件是 0600'],
    'small-copy-stream':   ['smallpic.mjs', "async function copyOut(fd, size, to, wanted) {\n", "async function copyOut(fd, size, to, wanted) {\n  return (await import('node:stream/promises')).pipeline(fs.createReadStream('', { fd, start: 0, end: size - 1, autoClose: false }), fs.createWriteStream(to, { flags: 'wx', mode: 0o600 }));\n", '写不进以后，借来的 fd 还开着'],   // 原来的写法：写不进时把借来的 fd 关了
    'small-half-cached':   ['smallpic.mjs', " || b[size - 2] !== 0xff || b[size - 1] !== 0xd9) return null;", ") return null;", '缓存里那张只剩前半截'],
    'small-moved':         ['smallpic.mjs', "!== self && ready === was) ready = null;", "!== self && false) ready = null;", '链接拿掉以后重新建一个'],
    'small-count-total':   ['smallpic.mjs', "ended = true; waiting--; ", "ended = true; ", '来得比上限多也照做'],                     // 数成一共来过几次：攒满 202 次以后再也不做
    'small-give-unheld':   ['smallpic.mjs', "    if (!(await turn(f))) return null;\n    try { return await make(f, d); }", "    try { if (!(await turn(f))) return null; return await make(f, d); }", '没轮到的走了不还名额'],   // 没轮到的也还名额：同时几个的上限就没了
    'small-off-forever':   ['smallpic.mjs', "off = Date.now() + L.badMs;", "off = Infinity;", '停的时间过了'],
    'small-copy-close':    ['smallpic.mjs', "  } finally { await h.close(); }\n", "  } catch (e) { fs.closeSync(fd); throw e; } finally { await h.close(); }\n", '写到一半盘满以后，借来的 fd 还开着'],   // 写到一半出错时把借来的 fd 关掉
    'small-moved-tmp':     ['smallpic.mjs', "Promise.all([dir, tmp].map((d) => fsp.lstat(d)", "Promise.all([dir].map((d) => fsp.lstat(d)", '只有放临时文件的那个文件夹被换成链接'],
    'small-moved-queue':   ['smallpic.mjs', "      if (await ids() !== self) return null; ", "      await fsp.mkdir(tmp, { recursive: true, mode: 0o700 }); ", '排队的时候文件夹被换成链接'],
    'small-moved-blind':   ['smallpic.mjs', "      if (await ids() !== self) return null; ", "      ", '排队的时候文件夹被换成链接'],
    'small-gap-join':      ['smallpic.mjs', "      if (!wanted()) return null; ", "      ", '比文件夹的那一下人都走了'],                                                         // 比文件夹那一下人都走了，没摘牌：收尾时来的人只等到一个空
    'small-half-self':     ['smallpic.mjs', "if (now.split(' ').includes('')) throw new Error('not-there');", "", '刚建好的临时文件夹马上被删'],
    'small-copy-on':       ['smallpic.mjs', "      if (!wanted()) throw GONE; ", "      ", '没人等了就不接着抄'],
    'small-join-dead':     ['smallpic.mjs', "if (f.ws.size) return true; if (flights.get(f.ver) === f) flights.delete(f.ver);", "if (f.ws.size) return true;", '那一趟还在收尾，又有人来要同一张'],   // 停抄的那一趟还在收尾，这会儿来要的搭上去，只等到一个空
    'small-off-late':      ['smallpic.mjs', "      if (off > Date.now()) return null;             // 读文件头", "      // 读文件头", '说停的时候还在读文件头的那张'],
    'small-no-hung':       ['smallpic.mjs', "else if (++hung >= L.hung) {", "else if (false) {", '连着 2 张卡死：排着的'],
    'small-hung-waits':    ['smallpic.mjs', "for (const x of line.splice(0)) x.res(false); }", "}", '连着 2 张卡死：排着的'],
    'small-hung-cache':    ['smallpic.mjs', "    const have = await readPic(", "    if (off > Date.now()) return null;\n    const have = await readPic(", '之后新的一张都不做'],   // 做好了的也不给
    'small-hung-sticky':   ['smallpic.mjs', "      hung = 0;\n", "", '没有连着的卡死不算'],
    'small-hung-fail':     ['smallpic.mjs', "      if (e.message !== 'timeout') hung = 0;\n      else if (++hung", "      if (e.message === 'timeout' && ++hung", '没有连着的卡死不算'],
    'small-fall-revoked':  ['server.mjs', CHECK, CHECK.replace('if (', 'if (pic && (').replace(') { shut();', ')) { shut();'), '做到一半撤销了、图又没做出来'],   // 只在有小图时核：做不出来的那条路，撤销了照发原图
    'small-fall-stale':    ['server.mjs', "    o.size = Number(st.size); o.ver = rpVer(st); ", "    ", '图又没做出来：给现在这份'],
    'small-fd-early':      ['smallpic.mjs', "if (!w.pins) w.end(null); };", "w.end(null); };", '手上那一段读完才把 fd 还回去'],
    'small-half-new':      ['smallpic.mjs', "return ver(await fstat(fd)) === f.ver; })", "return true; })", '打开以后原图被改写'],
    'small-follow-link':   ['smallpic.mjs', "C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK", "C.O_RDONLY", '缓存那个名字是个链接'],
    'small-apng':          ['smallpic.mjs', "if (t === 'acTL') return null;", "", '按文件头认图'],
    'small-webp-anim':     ['smallpic.mjs', "if (c[8] & 2) return null; ", "", '按文件头认图'],
    'small-upscale':       ['smallpic.mjs', "Math.min(SMALL_PX, Math.max(d.w, d.h))", "SMALL_PX", '本来就不到 480 的不放大'],
    'small-tiny':          ['smallpic.mjs', "o.size <= MIN_BYTES || ", "", '64 KB 以内、超过 1 亿像素'],
    'small-pixels':        ['smallpic.mjs', " || d.w * d.h > MAX_PIXELS", "", '64 KB 以内、超过 1 亿像素'],
    'small-no-mark':       ['server.mjs', ", 'x-rp-small': String(SMALL_PX), ", ", ", '颜色对、小得多'],
    'small-ver-path':      ['server.mjs', "String(SMALL_PX), 'x-file-version': o.ver }", "String(SMALL_PX), 'x-file-version': (() => { try { return rpVer(fs.statSync(it.real, { bigint: true })); } catch { return ''; } })() }", '做到一半换成了另一个文件'],
    'list-no-v':           ['server.mjs', "dir: f.dir, url: rpKey(rem.dev, rem.login, f), v: f.v });", "dir: f.dir, url: rpKey(rem.dev, rem.login, f) });", '列表里的 v（单个、一组、文件夹）'],
    'list-folder-no-v':    ['server.mjs', "out.push({ ...m, id: s.dev + ':' + s.ino, v: rpVer(s) });", "out.push({ ...m, id: s.dev + ':' + s.ino });", '列表里的 v（单个、一组、文件夹）'],
    'list-one-no-v':       ['server.mjs', " r.v = f.v; }", " }", '列表里的 v（单个、一组、文件夹）'],
  };
  const args = process.argv.slice(process.argv.indexOf('--mutants') + 1).filter((a) => !a.startsWith('--')), names = args.length ? args : Object.keys(M);
  const SELF = new URL(import.meta.url).pathname, bad = [], kids = new Set(); let red = 0; fs.mkdirSync(path.join(HERE, '.tmp'), { recursive: true });
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { for (const c of kids) c.kill(); process.exit(4); });
  const run = async (name) => {
    const [file, from, to, want = ''] = M[name] || [], dir = fs.mkdtempSync(path.join(HERE, '.tmp', 'rp-small-mut-'));
    try {
      for (const f of fs.readdirSync(SRC)) if (/\.(mjs|html|json)$/.test(f)) fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
      if (file) {
        let src = fs.readFileSync(path.join(dir, file), 'utf8'); const cuts = [].concat(from), puts = [].concat(to);      // 要改两处才坏的，两处都写成数组
        if (cuts.some((x) => src.split(x).length !== 2)) return { odd: '原文对不上，没改成' };
        cuts.forEach((x, i) => { src = src.replace(x, () => puts[i]); }); fs.writeFileSync(path.join(dir, file), src);
      }
      const out = [], c = spawn(process.execPath, [SELF, dir], { env: { ...process.env, T_STOP_AT: want }, timeout: 300000 }); kids.add(c); for (const s of [c.stdout, c.stderr]) s.on('data', (b) => out.push(b));
      const rc = await new Promise((r) => c.once('close', r)); kids.delete(c); const lines = Buffer.concat(out).toString('utf8').split('\n'), fails = lines.filter((l) => l.startsWith('FAIL'));
      return { rc, lines, fails, hit: want && fails.some((l) => l.includes(want)) };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
  // 对照：一个字没改的那份跟着一起跑，要全绿，而且点名的每一条都正好有一条同名的绿。少了它，「红了」可能是机器忙红的，也可能是名字写错、那一条根本没跑
  const queue = [null, ...names]; let base = null;
  await Promise.all(Array.from({ length: Number(process.env.T_JOBS) || 4 }, async () => {
    while (queue.length) {
      const name = queue.shift(); if (name !== null && !M[name]) { bad.push(name + '（没有这个改坏版）'); continue; }
      const r = await run(name); if (name === null) { base = r; continue; }
      if (r.hit) { red++; const more = r.fails.filter((l) => !l.includes(M[name][3])).length; console.log(`ok   改坏版 ${name}：点名的那条红了（${M[name][3]}${more ? `；在它前面还红了 ${more} 条` : ''}）`); }
      else { bad.push(name); console.log(`FAIL 改坏版 ${name}：${r.odd || `点名的那条没红（${M[name][3]}；rc=${r.rc}，别的红了 ${r.fails.length} 条：${(r.fails[0] || '').slice(5, 90)}）`}`); }
    }
  }));
  const lost = [...new Set(names.filter((n) => M[n]).map((n) => M[n][3]))].filter((w) => base.lines.filter((l) => l.startsWith('ok ') && l.includes(w)).length !== 1), sound = base.rc === 0 && !base.fails.length && !lost.length;
  console.log(sound ? `ok   对照：没改的那份 ${base.lines.filter((l) => l.startsWith('ok ')).length} 条全绿，点名的都在里面` : `FAIL 对照：没改的那份 rc=${base.rc}，红了 ${base.fails.length} 条${base.fails[0] ? '（' + base.fails[0].slice(5, 200) + '）' : ''}${lost.length ? '；点名的在里面找不到、或不止一条：' + lost.join('、') : ''}`);
  if (!sound) bad.push('对照');
  console.log(`\n改坏版：${red} / ${names.length} 红了${bad.length ? '；没红或没改成：' + bad.join('、') : ''}`);
  process.exit(bad.length ? 1 : 0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000) => { for (const end = Date.now() + ms; ;) { if (await fn()) return true; if (Date.now() > end) return false; await sleep(25); } };   // 到点以后还再看最后一眼：整台机器卡一下，不算它没等到
const STOP_AT = process.env.T_STOP_AT;      // 跑改坏版时：点名的那条一红就收尾退出，要的答案已经有了
let pass = 0, fail = 0;
const ok = (c, msg, extra) => { if (c) { pass++; console.log('ok   ' + msg); } else { fail++; console.log('FAIL ' + msg + (extra !== undefined ? ' ← ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)).slice(0, 500) : '')); if (STOP_AT && msg.includes(STOP_AT)) process.exit(3); } };

// ── 造图 ──
const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t, 'latin1'), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
const ihdrOf = (w, h) => { const b = Buffer.alloc(13); b.writeUInt32BE(w, 0); b.writeUInt32BE(h, 4); b[8] = 8; b[9] = 2; return b; };
const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
// 不压缩（level 0）：同样宽高的两张颜色不同、字节数一样，好验「大小没变、内容变了」
const pngOf = (rgb = [200, 60, 60], w = 600, h = 400, mid = []) => { const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * (w * 3 + 1) + 1 + x * 3; raw[i] = rgb[0]; raw[i + 1] = rgb[1]; raw[i + 2] = rgb[2]; } return Buffer.concat([SIG, chunk('IHDR', ihdrOf(w, h)), ...mid, chunk('IDAT', zlib.deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0))]); };
const webp = (parts) => { const body = Buffer.concat([Buffer.from('WEBP'), ...parts.map(([t, d]) => { const l = Buffer.alloc(4); l.writeUInt32LE(d.length); return Buffer.concat([Buffer.from(t), l, d, Buffer.alloc(d.length & 1)]); })]); const l = Buffer.alloc(4); l.writeUInt32LE(body.length); return Buffer.concat([Buffer.from('RIFF'), l, body]); };
const VP8 = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64').subarray(20, 42), VP8L = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64').subarray(20, 33);
const vp8x = (flags, w, h) => { const b = Buffer.alloc(10); b[0] = flags; b.writeUIntLE(w - 1, 4, 3); b.writeUIntLE(h - 1, 7, 3); return b; };
const ANIM = Buffer.from('UklGRlIAAABXRUJQVlA4WAoAAAASAAAAAAAAAAAAQU5JTQYAAAD/////AABBTk1GJgAAAAAAAAAAAAAAAAAAAGQAAABWUDhMDQAAAC8AAAAQBxAREYiI/gcA', 'base64');
const pad = (b, n = 80 * 1024) => Buffer.concat([b, Buffer.alloc(Math.max(0, n - b.length), 32)]);
const ftyp = (...br) => { const b = Buffer.alloc(16 + (br.length - 1) * 4); b.writeUInt32BE(b.length, 0); b.write('ftyp' + br[0], 4, 'latin1'); br.slice(1).forEach((x, i) => b.write(x, 16 + i * 4, 'latin1')); return b; };

const tmpRoot = path.join(HERE, '.tmp'); fs.mkdirSync(tmpRoot, { recursive: true });
const home = fs.realpathSync(fs.mkdtempSync(path.join(tmpRoot, 'rp-small-'))), data = path.join(home, 'data'); fs.mkdirSync(data, { recursive: true });
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };
let srv = null, TMUXDIR = '';
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => process.exit(4));      // 被叫停也走下面这一段
process.on('exit', () => {                   // 半路退出也要收干净：服务停掉，还卡在 gate 里的假 sips 放走
  if (srv && srv.pid > 1) try { process.kill(srv.pid, 'SIGKILL'); } catch {}
  try { go(); } catch {}
  if (STOP_AT !== undefined) for (const d of [TMUXDIR, home]) if (d) try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
});
const sipsRun = (args) => spawnSync('/usr/bin/sips', args, { encoding: 'utf8', timeout: 60000 });
// 一张 JPEG 的宽高和正中那个点的颜色（拿 sips 转成 BMP 再读，不和被测代码用同一种写法）
function look(buf) {
  const j = path.join(home, 'look.jpg'), b = path.join(home, 'look.bmp'); fs.writeFileSync(j, buf); sipsRun(['-s', 'format', 'bmp', j, '--out', b]);
  const d = fs.readFileSync(b), off = d.readUInt32LE(10), w = d.readInt32LE(18), h = Math.abs(d.readInt32LE(22)), n = d.readUInt16LE(28) / 8, i = off + Math.floor(h / 2) * (Math.ceil(w * n / 4) * 4) + Math.floor(w / 2) * n;
  return { w, h, rgb: [d[i + 2], d[i + 1], d[i]] };
}
const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 14);

// 假 sips：mode 文件里写它这一回怎么做；每起一个往 log 里记一行。gate：等到 go 文件出现才真做
const FK = path.join(home, 'fake'); fs.mkdirSync(FK, { recursive: true });
const FAKE = write(path.join(FK, 'sips'), `#!/bin/sh
D='${FK}'; read M < "$D/mode"; echo start >> "$D/log"
case "$M" in
  real) exec /usr/bin/sips "$@";;
  fail) exit 1;;
  hang) exec /bin/sleep 30;;
  gatefail) while [ -d "$D" ] && [ ! -f "$D/go" ]; do /bin/sleep 0.05; done; exit 1;;
  junk) for a in "$@"; do o="$a"; done; echo nonsense > "$o"; exit 0;;
  gate) while [ -d "$D" ] && [ ! -f "$D/go" ]; do /bin/sleep 0.05; done; /usr/bin/sips "$@"; r=$?; echo end >> "$D/log"; exit $r;;
esac
`); fs.chmodSync(FAKE, 0o755);
let doing = ''; const mode = (m) => { doing = m; fs.rmSync(path.join(FK, 'go'), { force: true }); fs.writeFileSync(path.join(FK, 'log'), ''); fs.writeFileSync(path.join(FK, 'mode'), m + '\n'); };
const go = () => fs.writeFileSync(path.join(FK, 'go'), '1');
const logged = (w = 'start') => fs.readFileSync(path.join(FK, 'log'), 'utf8').split('\n').filter((l) => l === w).length;

// ─────────────────────────── [A] 不起服务 ───────────────────────────
let mod = null; try { mod = await import(path.join(SRC, 'smallpic.mjs')); } catch (e) { ok(false, '[A] 读得进 smallpic.mjs', String(e.message)); }
const verOf = (st) => crypto.createHash('sha256').update([st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':')).digest('hex').slice(0, 16);
const openO = (f) => { const fd = fs.openSync(f, 'r'), st = fs.fstatSync(fd, { bigint: true }); return { fd, size: Number(st.size), ver: verOf(st), st }; };
const sock = () => Object.assign(new EventEmitter(), { destroyed: false });
const cut = (s) => { s.destroyed = true; s.emit('close'); };
if (mod) {
  const { picSize, wantSmall, smallPics, SMALL_PX } = mod;
  const size = (b) => picSize(async (p, n) => b.subarray(p, p + n)).then((d) => (d ? d.w + 'x' + d.h : null));
  const big = write(path.join(home, 'a/big.png'), pngOf()), heic = path.join(home, 'a/big.heic'), jpg = path.join(home, 'a/big.jpg');
  sipsRun(['-s', 'format', 'heic', big, '--out', heic]); sipsRun(['-s', 'format', 'jpeg', '-s', 'formatOptions', '100', big, '--out', jpg]);
  const acTL = chunk('acTL', Buffer.alloc(8)), iCCP = chunk('iCCP', Buffer.alloc(100000));
  const HEIC = fs.existsSync(heic); if (!HEIC) console.log('跳过：这台机器的 sips 做不出 HEIC，两项 HEIC 没验');
  const T = [['PNG', pngOf(), '600x400'], ['PNG，画面前面塞了 100 KB 别的', pngOf([1, 2, 3], 600, 400, [iCCP]), '600x400'], ['会动的 PNG', pngOf([1, 2, 3], 600, 400, [acTL]), null], ['会动的 PNG，acTL 在 100 KB 以后', pngOf([1, 2, 3], 600, 400, [iCCP, acTL]), null],
    ['JPEG', fs.readFileSync(jpg), '600x400'], ...(HEIC ? [['HEIC（sips 现做的）', fs.readFileSync(heic), '600x400'], ['HEIC 连拍', Buffer.concat([ftyp('hevc', 'mif1', 'heic'), fs.readFileSync(heic).subarray(32)]), null]] : []), ['AVIF', pad(ftyp('avif', 'mif1')), null], ['MP4', pad(ftyp('isom', 'mp42')), null],
    ['WebP 有损', webp([['VP8 ', VP8]]), '1x1'], ['WebP 无损', webp([['VP8L', VP8L]]), '1x1'], ['WebP 带画布', webp([['VP8X', vp8x(0, 700, 300)], ['VP8L', VP8L]]), '700x300'],
    ['会动的 WebP', ANIM, null], ['会动的 WebP，标志位没写', webp([['VP8X', vp8x(0, 9, 9)], ['ANIM', Buffer.alloc(6)], ['VP8L', VP8L]]), null], ['会动的 WebP，只有标志位', webp([['VP8X', vp8x(2, 9, 9)], ['VP8L', VP8L]]), null],
    ['GIF', pad(Buffer.from('GIF89a')), null], ['SVG', pad(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), null], ['PDF', pad(Buffer.from('%PDF-1.4')), null], ['网页', pad(Buffer.from('<!doctype html>')), null], ['空的', Buffer.alloc(0), null], ['只有 PNG 头', SIG, null],
    ['宽是 0 的 PNG', Buffer.concat([SIG, chunk('IHDR', ihdrOf(0, 9)), chunk('IDAT', Buffer.alloc(9))]), null], ['JPEG 到画面还没写大小', pad(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 4, 0, 0])), null]];
  const got = []; for (const [n, b, want] of T) got.push([n, await size(b), want]);
  ok(got.every(([, a, b]) => a === b), `[A] 按文件头认图：${T.length} 种，静止的 PNG / JPEG / WebP / HEIC 量得出宽高，动图、别的格式、坏的都不认`, got.filter(([, a, b]) => a !== b));
  const W = ['w=480', 'w=0', 'w=-1', 'w=481', 'w=479', 'w=480.0', 'w=4800', 'w=0480', 'w=%20480', 'w=480%20', 'w=+480', 'w=4.8e2', 'w=0x1e0', 'w=abc', 'w=', '', 'W=480', 'w=480&w=481', 'w=481&w=480', 'w=480&w=480', 'x=480'].map((q) => [q, wantSmall(new URL('http://x/rp/a/b?' + q))]);
  ok(W[0][1] === true && W.slice(1).every(([, v]) => v === false), '[A] 宽度只认正好一个 w=480，另外 ' + (W.length - 1) + ' 种写法都当没写', W.filter(([q, v]) => v !== (q === 'w=480')));

  const files = []; for (let i = 0; i < 6; i++) files.push(write(path.join(home, 'a/p' + i + '.png'), pngOf([20 * i, 90, 160])));
  // 「做得完」和「做不完」不拿真时间分：机器忙的时候真 sips 一张要一秒多，卡 700 毫秒就红得没道理（12/22 负载 41 时红过）。两个上限都给一只能拨的表，smallpic.mjs 照旧当数字用：
  // n 是这会儿的毫秒数（也可以给个函数）；hold 开着时上的表不自己到点，等测试 ring()
  const dial = (n) => ({ n, hold: false, got: [], valueOf() { return typeof this.n === 'function' ? this.n() : this.n; }, ring() { for (const f of this.got.splice(0)) f(); } });
  const timer = globalThis.setTimeout; globalThis.setTimeout = (fn, ms, ...a) => (ms && ms.hold ? (ms.got.push(fn), timer(() => {}, 0)) : timer(fn, Number(ms), ...a));
  const SIPS = dial(() => (doing === 'hang' ? 300 : 60000)), LONG = 60000, stuckN = (S) => S.logs.filter((l) => l.includes('timeout')).length;      // 卡住的那几步很快到点，真做图的给足一分钟
  const mk = (name, limits = {}, sips = FAKE) => { const logs = [], dir = path.join(home, 'a', name); return { dir, logs, tmp: () => fs.readdirSync(path.join(dir, 'tmp')), done: () => fs.readdirSync(dir).filter((n) => n.endsWith('.jpg')), s: smallPics({ dir, ver: verOf, sips, log: (m) => logs.push(m), limits: { sipsMs: SIPS, waitMs: LONG, ...limits } }) }; };
  const ask = (S, f, k = sock()) => { const o = typeof f === 'string' ? openO(f) : f; const r = { o, k, done: false }; r.p = S.s.get(o, k).then((b) => { r.done = true; r.b = b; return b; }); return r; };
  const end = (...rs) => { for (const r of rs.flat()) try { fs.closeSync(r.o.fd); } catch {} };

  { // 真 sips，默认参数
    const S = mk('real', {}, '/usr/bin/sips'), a = ask(S, big), h = ask(S, HEIC ? heic : jpg), b = await a.p, hb = await h.p, l = b && look(b);
    ok(l && l.w === SMALL_PX && l.h === 320 && near(l.rgb, [200, 60, 60]) && (!hb || look(hb).w === 480), '[A] 真 sips：600×400 → 480×320 的 JPEG，颜色对', l);
    const st = (p) => (fs.statSync(p).mode & 0o777).toString(8);
    ok(st(S.dir) === '700' && st(path.join(S.dir, 'tmp')) === '700' && st(path.join(S.dir, a.o.ver + '-480.jpg')) === '600' && !S.tmp().length, '[A] 目录 0700、文件 0600，临时文件做完就没了', [st(S.dir), S.tmp()]);
    end(a, h);
    const small = write(path.join(home, 'a/small.png'), pngOf([9, 99, 9], 300, 200)), c = ask(S, small), cl = look((await c.p) || Buffer.alloc(0)); end(c);
    ok(fs.statSync(small).size > 65536 && cl.w === 300 && cl.h === 200, '[A] 本来就不到 480 的不放大（sips -Z 会放大）', cl);
    const tiny = ask(S, write(path.join(home, 'a/tiny.png'), pngOf([9, 9, 9], 100, 100)));
    const wide = ask(S, write(path.join(home, 'a/wide.png'), pad(Buffer.concat([SIG, chunk('IHDR', ihdrOf(20000, 5001)), chunk('IDAT', Buffer.alloc(9))])))), n0 = S.logs.length;
    ok((await tiny.p) === null && (await wide.p) === null && S.logs.length === n0, '[A] 64 KB 以内、超过 1 亿像素：回原图，不起 sips', S.logs);
    const huge = { fd: 0, size: 60 * 1024 * 1024 + 1, ver: 'f'.repeat(16), st: a.o.st }; ok((await S.s.get(huge, sock())) === null, '[A] 超过 60 MB：回原图'); end(tiny, wide);
  }
  { // 线上用的那两个上限（不给 limits）：上表的时候各是多少，直接记下来看
    mode('real'); const ms = [], was = globalThis.setTimeout; globalThis.setTimeout = (fn, m, ...a) => was(fn, m >= 1000 ? (ms.push(m), LONG) : m, ...a);
    try { const S = { s: smallPics({ dir: path.join(home, 'a/plain'), ver: verOf, sips: FAKE }) }, r = ask(S, files[0]); await r.p; ok(!!r.b && ms.join() === '5000,5000', '[A] 不另给上限时，一个请求最多等 5 秒，一张 sips 最多做 5 秒', ms); end(r); } finally { globalThis.setTimeout = was; }
  }
  { // 同时最多 2 个；同一张只做一次；排着的断了就不做；借着用的 fd 不提前还
    mode('gate'); const S = mk('gate'), rs = files.slice(0, 5).map((f) => ask(S, f)), twins = [0, 0, 0].map(() => ask(S, files[0]));
    ok(await until(() => logged() >= 2), '[A] 卡住的假 sips 起来了'); await sleep(500);
    ok(logged() === 2 && S.tmp().length === 2 && !rs.some((r) => r.done), '[A] 5 张一起要：同时只起 2 个 sips', [logged(), S.tmp().length]);      // 忙的时候第三个 sips 可能还没来得及记下一行，它要用的那份已经抄出来了
    ok(S.tmp().every((n) => (fs.statSync(path.join(S.dir, 'tmp', n)).mode & 0o777) === 0o600) && S.tmp().length === 2, '[A] 抄出来的临时文件是 0600', S.tmp());
    // 哪两张先轮到不一定（150 次里有 7 次第 5 张先轮到）：拿临时文件比出在做的是哪两张，断一张真在排着的；第 1 张还有另外 3 个人在等，不挑它
    const busy = S.tmp().map((n) => fs.readFileSync(path.join(S.dir, 'tmp', n))), idle = rs.findLastIndex((_, i) => i > 0 && !busy.some((b) => b.equals(fs.readFileSync(files[i])))), late = rs[idle];
    cut(late.k); ok(await until(() => late.done) && late.b === null, '[A] 排着的那张连接断了：马上放手'); await sleep(300); ok(logged() === 2 && S.tmp().length === 2, '[A] 没轮到的走了不还名额：在做的还是 2 个', [logged(), S.tmp().length]); go();
    const all = await Promise.all([...rs.filter((r) => r !== late), ...twins].map((r) => r.p));
    ok(all.every((b) => b && b[0] === 0xff) && twins.every((r) => r.b === rs[0].b), '[A] 放开以后都拿到小图，同一张的 4 个请求拿到同一份', all.map((b) => b && b.length));
    ok(logged() === 4 && S.done().length === 4, '[A] 一共起了 4 个：同一张没重复做，断了的那张没做', [logged(), S.done().length]); end(rs, twins);
  }
  { // 上限数的是此刻在等的，不是一共来过几次
    mode('real'); const S = mk('count', { lanes: 1, queue: 1 }), seen = []; for (const f of files.slice(0, 4)) { const r = ask(S, f); seen.push(!!(await r.p)); end(r); }
    ok(seen.every(Boolean), '[A] 一张一张来，来得比上限多也照做', seen);
  }
  { // 排满
    mode('gate'); const S = mk('full'), rs = [], one = pngOf([7, 7, 7], 300, 80);
    for (let i = 0; i < 204; i++) write(path.join(home, 'a/many/' + i + '.png'), one);
    for (let i = 0; i < 202; i++) rs.push(ask(S, path.join(home, 'a/many/' + i + '.png')));
    await until(() => logged() >= 2); const t0 = Date.now(), extra = [202, 203].map((i) => ask(S, path.join(home, 'a/many/' + i + '.png')));
    const r = await Promise.all(extra.map((x) => Promise.race([x.p, sleep(1500).then(() => 'late')])));
    ok(r.every((x) => x === null) && !rs.some((x) => x.done), '[A] 2 个在做、200 个排着：再来的马上回原图，排着的不受影响', [r, Date.now() - t0]);
    for (const x of rs) cut(x.k); go(); await Promise.all(rs.map((x) => x.p)); await until(() => !S.tmp().length); await sleep(300); end(rs, extra);      // 两路都在换手的那一瞬间临时文件也是空的：再等一会儿才数
    ok(logged() === 2, '[A] 200 个排着的全断了：一个都没做', logged());
  }
  { // 卡死：到点停掉；记住，不反复起
    mode('hang'); SIPS.hold = true; const S = mk('hang'), a = ask(S, files[0]), mine = () => spawnSync('/bin/ps', ['-axo', 'ppid=,command='], { encoding: 'utf8' }).stdout.split('\n').filter((l) => Number(l.trim().split(/\s+/)[0]) === process.pid && l.includes('sleep 30')).length;
    const up = await until(() => mine() === 1); SIPS.hold = false; SIPS.ring(); const b = await Promise.race([a.p, sleep(15000).then(() => 'late')]);      // 进程表里看得见它了才让它到点
    ok(b === null && logged() === 1 && S.logs.length === 1 && /timeout/.test(S.logs[0]) && !S.tmp().length, '[A] sips 卡住：到点停掉、回原图、临时文件清了', [S.logs, S.tmp()]);
    ok(up && mine() === 0, '[A] 卡住的那个进程真停掉了（停之前进程表里看得见它）', [up, mine()]);
    const again = ask(S, files[0]); ok((await again.p) === null && logged() === 1, '[A] 做不出来的那一版不再起进程', logged());
    mode('real'); const other = ask(S, files[1]); ok((await other.p) !== null, '[A] 别的图照做'); end(a, again, other);
    mode('fail'); const F = mk('fail', { badMs: 300 }), x = ask(F, files[2]); await x.p; await sleep(350); mode('real'); const y = ask(F, files[2]);
    ok(x.b === null && (await y.p) !== null, '[A] 过了记着的时间再试，能做出来就给'); end(x, y);
    mode('hang'); SIPS.hold = true; const Q = mk('wait', { waitMs: 500 }), rs = files.slice(0, 5).map((f) => ask(Q, f)), all = await Promise.race([Promise.all(rs.map((r) => r.p)).then(() => true), sleep(15000)]);
    // 起来的 sips 这会儿都还卡着（表按住了），等得回来只能是 waitMs 到了；放掉以后也没有第三个起来
    const n = logged(); SIPS.hold = false; SIPS.ring(); await until(() => !Q.tmp().length);
    ok(all && rs.every((r) => r.b === null) && n <= 2 && logged() <= 2, '[A] sips 整个坏掉时，一个请求最多等 waitMs 就回原图，不一个等一个', [all, n, logged()]); end(rs);
  }
  { // 连着 2 张到点都没做完：排着的马上放走，之后一张都不做，做好了的照给；中间做成过、或者很快就失败过，重新数
    // 一次只做一张，先后两张到点。两路一起做时，第一路先到点、第二路还差一点的那一小会儿，排着的会补上去一张（那时还没说停，是对的），起了几个要看两路差多少，不能拿来断言
    mode('real'); const S = mk('hung', { lanes: 1 }), hit = ask(S, files[0]); await hit.p; end(hit);
    const opened = fs.promises.open; let copies = 0; fs.promises.open = (f, ...a) => { if (String(f).endsWith('.src')) copies++; return opened.call(fs.promises, f, ...a); };
    mode('hang'); const rs = files.slice(1, 5).map((f) => ask(S, f)), all = await Promise.race([Promise.all(rs.map((r) => r.p)).then(() => true), sleep(15000)]), n = stuckN(S); fs.promises.open = opened;
    ok(all && rs.every((r) => r.b === null) && n === 2 && copies === 2, '[A] 连着 2 张卡死：排着的 2 张马上回原图，不接着等、也不白抄一份', [all, n, copies]); end(rs);
    mode('real'); const next = ask(S, files[5]), kept = ask(S, files[0]); await Promise.all([next.p, kept.p]);
    ok(next.b === null && logged() === 0 && !!kept.b, '[A] 之后新的一张都不做，做好了的照给', [!!next.b, logged(), !!kept.b]); end(next, kept);
    mode('hang'); const H = mk('hung3'), late = openO(files[2]), read = fs.read; let held = null;
    fs.read = (fd, b, off, len, pos, cb) => { if (fd === late.fd && !held) { held = () => read(fd, b, off, len, pos, cb); return; } read(fd, b, off, len, pos, cb); };
    try {
      const l = ask(H, late), two = [ask(H, files[0]), ask(H, files[1])]; await until(() => held); await Promise.all(two.map((r) => r.p)); const n2 = stuckN(H); mode('real'); held(); await l.p;
      ok(n2 === 2 && l.b === null && logged() === 0, '[A] 说停的时候还在读文件头的那张：读完也不再起', [n2, !!l.b, logged()]); end(l, two);
    } finally { fs.read = read; }
    mode('hang'); const B = mk('hung4', { badMs: 600 }), stuck = [ask(B, files[0]), ask(B, files[1])]; await Promise.all(stuck.map((r) => r.p)); mode('real'); await sleep(700);
    const after = ask(B, files[3]); ok((await after.p) !== null && B.logs.some((l) => l.includes('连着 2 张')), '[A] 停的时间过了：自己接着做', B.logs); end(stuck, after);
    const R = mk('hung2'), seen = []; for (const [i, m] of ['hang', 'real', 'hang', 'fail', 'hang', 'real'].entries()) { mode(m); const r = ask(R, files[i]); seen.push(!!(await r.p)); end(r); }
    ok(seen.join() === 'false,true,false,false,false,true', '[A] 没有连着的卡死不算：中间成过一张、很快失败过一张，都重新数', seen);
  }
  { // 临时文件写不进（盘满、没权限）：回原图；借来的 fd 还开着、还是那个文件（原来用流抄，写的那头一出错就把它关了，号码马上归别的文件）
    mode('real'); const S = mk('deny'); await S.s.start(); fs.chmodSync(path.join(S.dir, 'tmp'), 0o500);
    const r = ask(S, files[2]); await r.p; let now = null; try { now = fs.fstatSync(r.o.fd, { bigint: true }); } catch {} fs.chmodSync(path.join(S.dir, 'tmp'), 0o700);
    ok(r.b === null && logged() === 0 && S.logs.some((l) => l.includes('EACCES')), '[A] 临时文件写不进：回原图，记一行', S.logs); ok(now && now.ino === r.o.st.ino && now.dev === r.o.st.dev, '[A] 写不进以后，借来的 fd 还开着、还是那个文件', String(now && now.ino)); end(r);
  }
  { // 写到一半盘满：回原图，借来的 fd 还开着、还是那个文件（上面那条一打开就失败，走不到这里）
    mode('real'); const S = mk('full-disk'), r0 = openO(write(path.join(home, 'a/half.png'), pngOf([5, 90, 200], 2000, 1200))), h = await fs.promises.open(path.join(home, 'x'), 'w'), P = Object.getPrototypeOf(h), put = P.write; await h.close(); let k = 0;
    P.write = function (...a) { if (++k === 4) throw Object.assign(new Error('full'), { code: 'ENOSPC' }); return put.apply(this, a); };
    try { const r = ask(S, r0); await r.p; let now = null; try { now = fs.fstatSync(r0.fd, { bigint: true }); } catch {}
      ok(k === 4 && r.b === null && logged() === 0 && !S.tmp().length && S.logs.some((l) => l.includes('ENOSPC')), '[A] 写到一半盘满：回原图，临时文件清了，记一行', [k, S.logs, S.tmp()]); ok(now && now.ino === r0.st.ino && now.dev === r0.st.dev, '[A] 写到一半盘满以后，借来的 fd 还开着、还是那个文件', String(now && now.ino)); end(r);
    } finally { P.write = put; }
  }
  { // 总量上限
    mode('real'); const S = mk('cap', {}, FAKE), one = ask(S, files[0]); const len = (await one.p).length; end(one);
    const C = mk('cap2', { cap: Math.round(len * 3.5), keep: Math.round(len * 2.5) }), vers = [];
    for (let i = 0; i < 3; i++) { const r = ask(C, files[i]); await r.p; vers.push(r.o.ver); end(r); const t = new Date(Date.now() - (100 - i) * 1000); fs.utimesSync(path.join(C.dir, r.o.ver + '-480.jpg'), t, t); }
    const n3 = C.done().length, hit = ask(C, files[0]); await hit.p; end(hit);                    // 最早做的那张刚又看了一次：最久没用的变成第二张
    ok(n3 === 3 && logged() === 4, '[A] 没超上限不删；做过的直接给，不再起 sips', [n3, logged()]);
    const r4 = ask(C, files[3]); await r4.p; end(r4); const left = C.done().map((n) => n.slice(0, 16));
    ok(left.length === 2 && left.includes(vers[0]) && left.includes(r4.o.ver), '[A] 超了上限：从最久没用的删到线下，刚看过的和刚做的留着', left.map((v) => [...vers, r4.o.ver].indexOf(v)));
  }
  { // 起来时清上次留下的临时文件；缓存里的链接不跟；缓存文件夹本身是链接就不用
    const S = mk('start'); for (const n of ['0a'.repeat(12) + '.src', '0b'.repeat(12) + '.jpg', 'readme.txt', 'box/x.src']) write(path.join(S.dir, 'tmp', n), 'x'); write(path.join(S.dir, 'a'.repeat(16) + '-480.jpg'), 'x'); await S.s.start();
    ok(S.tmp().sort().join() === 'box,readme.txt' && S.done().length === 1, '[A] 启动时只清自己上次留下的临时文件，别的名字和做好的不动', [S.tmp(), S.done()]);
    const secret = path.join(home, 'a/secret.jpg'); sipsRun(['-s', 'format', 'jpeg', files[5], '--out', secret]);
    const o = openO(files[1]), link = path.join(S.dir, o.ver + '-480.jpg'); fs.symlinkSync(secret, link); mode('real');
    const r = ask(S, { ...o }), b = await r.p; ok(b && !b.equals(fs.readFileSync(secret)) && logged() === 1, '[A] 缓存那个名字是个链接：不跟过去，自己重做'); end(r);
    mode('real'); const cutOff = ask(S, files[2]), whole = await cutOff.p; end(cutOff); fs.writeFileSync(path.join(S.dir, cutOff.o.ver + '-480.jpg'), whole.subarray(0, whole.length >> 1)); const redo = ask(S, files[2]), rb = await redo.p;
    ok(rb && rb.equals(whole) && logged() === 2, '[A] 缓存里那张只剩前半截（断电、写坏）：不当好图发，重做一张', [rb && rb.length, whole.length, logged()]); end(redo);
    // 跑着的时候缓存文件夹被挪走、原地换成指到别处的链接：不往那边写、不在那边删；链接拿掉以后自己接着用
    const V = mk('moved', { cap: 1, keep: 0 }); await V.s.start(); const other = path.join(home, 'a/other'), his = write(path.join(other, 'b'.repeat(16) + '-480.jpg'), 'x'); fs.renameSync(V.dir, V.dir + '-was'); fs.symlinkSync(other, V.dir); mode('real');
    const m1 = ask(V, files[3]); await m1.p; ok(m1.b === null && fs.existsSync(his) && fs.readdirSync(other).length === 1, '[A] 跑着的时候缓存文件夹换成了指到别处的链接：不往里写、不删里面的，回原图', fs.readdirSync(other)); fs.rmSync(V.dir);
    const m2 = ask(V, files[4]); ok((await m2.p) !== null && fs.existsSync(path.join(V.dir, 'tmp')), '[A] 链接拿掉以后重新建一个，接着做'); end(m1, m2);
    const U = mk('tmp-moved'); await U.s.start(); const aside = path.join(home, 'a/aside'); fs.mkdirSync(aside); fs.renameSync(path.join(U.dir, 'tmp'), path.join(U.dir, 'was')); fs.symlinkSync(aside, path.join(U.dir, 'tmp')); mode('real');
    const u1 = ask(U, files[3]); await u1.p; ok(u1.b === null && logged() === 0, '[A] 只有放临时文件的那个文件夹被换成链接：原图不往那边抄，回原图', [!!u1.b, logged()]); fs.rmSync(path.join(U.dir, 'tmp'));
    const u2 = ask(U, files[4]); ok((await u2.p) !== null, '[A] 那个链接拿掉以后接着做'); end(u1, u2);
    mode('gate'); const G = mk('swapped'), gs = files.slice(0, 3).map((f) => ask(G, f)), far = path.join(home, 'a/far'); await until(() => logged() === 2); await sleep(200);
    // 那头也有一个 tmp/（把 rp-thumbs 挪走再链回来就是这样）：没有的话往那边写本来就会失败，看不出检查在不在。抄过去的会清掉，所以数的是「开过几个 .src」
    fs.mkdirSync(path.join(far, 'tmp'), { recursive: true }); fs.renameSync(G.dir, G.dir + '-was'); fs.symlinkSync(far, G.dir); const opened = fs.promises.open; let over = 0; fs.promises.open = (f, ...a) => { if (String(f).endsWith('.src')) over++; return opened.call(fs.promises, f, ...a); };
    go(); await Promise.all(gs.map((r) => r.p)); fs.promises.open = opened; const there = [fs.readdirSync(far), fs.readdirSync(path.join(far, 'tmp'))];
    ok(gs.every((r) => r.b === null) && logged() === 2 && over === 0 && there.join(';') === 'tmp;', '[A] 排队的时候文件夹被换成链接：轮到的那张不往那边写，回原图', [gs.map((r) => !!r.b), logged(), over, there]); end(gs);
    // 刚建好 tmp/ 就被删掉：这一张回原图，下一张重新建，不会一直回原图到重启
    const N = mk('half'), list = fs.promises.readdir; let hit = false; fs.promises.readdir = async (p, ...a) => { const r = await list.call(fs.promises, p, ...a); if (!hit && p === path.join(N.dir, 'tmp')) { hit = true; fs.rmdirSync(p); } return r; }; mode('real');
    try { const n1 = ask(N, files[1]); await n1.p; const n2 = ask(N, files[2]); await n2.p; ok(hit && n1.b === null && !!n2.b, '[A] 刚建好的临时文件夹马上被删：这一张回原图，下一张就好', [hit, !!n1.b, !!n2.b]); end(n1, n2); } finally { fs.promises.readdir = list; }
    const L = mk('linked'); fs.mkdirSync(path.join(home, 'a/else')); fs.symlinkSync(path.join(home, 'a/else'), L.dir); const q = ask(L, files[1]);
    ok((await q.p) === null && !fs.readdirSync(path.join(home, 'a/else')).some((n) => n.endsWith('.jpg')), '[A] 缓存文件夹本身是链接：不往里写，回原图', L.logs); end(q);
    ok((await new Promise((res) => { const x = mk('ro'); fs.writeFileSync(x.dir, 'x'); const z = ask(x, files[1]); z.p.then((v) => { end(z); res(v); }); })) === null, '[A] 磁盘写不进：回原图');
  }
  { // fd 在抄的时候请求断了：抄完才放手（不然号码被别的文件拿去）；抄的途中原图被改写：不记在这一版名下
    // 第二段读取扣着不放：不靠「抄得够慢」碰运气，30 MB 几十毫秒就抄完了
    mode('real'); const S = mk('pin'), large = write(path.join(home, 'a/large.png'), pngOf([5, 200, 5], 4000, 2500)), o1 = openO(large), read = fs.read, rm = fs.promises.rm; let held = null, more = 0, letGo = null;
    fs.read = (fd, b, off, len, pos, cb) => { if (fd === o1.fd && pos >= 262144) { if (held) more++; else { held = () => read(fd, b, off, len, pos, cb); return; } } read(fd, b, off, len, pos, cb); };
    fs.promises.rm = (f, o) => (String(f).endsWith('.src') && !letGo ? new Promise((res) => { letGo = () => res(rm.call(fs.promises, f, o)); }) : rm.call(fs.promises, f, o));   // 扣住这一趟的收尾
    try {
      const r = ask(S, o1), copying = await until(() => !!held); cut(r.k); await sleep(50); const early = r.done; if (held) held();
      const back = await Promise.race([r.p.then(() => true), sleep(LONG / 2)]); ok(copying && !early && back === true, '[A] 抄到一半连接断了：手上那一段读完才把 fd 还回去', { copying, early, back });
      ok(await until(() => !!letGo) && more === 0 && logged() === 0, '[A] 没人等了就不接着抄，也不起 sips', [more, logged()]);
      const again = ask(S, large), b2 = await Promise.race([again.p, sleep(LONG / 2).then(() => 'late')]); if (letGo) letGo(); await again.p; ok(b2 && b2 !== 'late', '[A] 那一趟还在收尾，又有人来要同一张：另起一趟，拿得到', b2 && b2.length); end(r, again);
    } finally { fs.read = read; fs.promises.rm = rm; }
    { // 轮到了、正在比文件夹的那一下，最后一个人走了：先摘牌，收尾时再来要的另起一趟。那一下卡过了 waitMs 的一半也不算抄得慢：一段都还没抄
      const W = dial(LONG), S = mk('gap', { waitMs: W }); await S.s.start(); const stat = fs.promises.lstat; let n = 0, back = null, letGo = null;
      fs.promises.lstat = (p, ...a) => (p === path.join(S.dir, 'tmp') && ++n === 2 ? new Promise((res) => { back = () => res(stat.call(fs.promises, p, ...a)); }) : stat.call(fs.promises, p, ...a));   // 第 1 次在开头认文件夹，第 2 次是轮到以后
      fs.promises.rm = (f, o) => (String(f).endsWith('.src') && !letGo ? new Promise((res) => { letGo = () => res(rm.call(fs.promises, f, o)); }) : rm.call(fs.promises, f, o));
      try {
        const a = ask(S, files[1]), stuck = await until(() => !!back); cut(a.k); await a.p; W.n = 2; await sleep(30); if (back) back(); const tail = await until(() => !!letGo); W.n = LONG;
        const c = ask(S, files[1]), got = await Promise.race([c.p, sleep(LONG / 2).then(() => 'late')]); if (letGo) letGo(); await c.p; ok(stuck && tail && got && got !== 'late' && !S.logs.length, '[A] 比文件夹的那一下人都走了：收尾时又来要同一张，拿得到', [stuck, tail, got && got.length, S.logs]); end(a, c);
      } finally { fs.promises.lstat = stat; fs.promises.rm = rm; }
    }
    { // 慢盘：每段读加 150 毫秒，30 MB 抄不完。等满一次就记下，之后直接原图；刚抄几下就划走的不记。「等满了」「抄得久」都拨表来定，不数真时间
      const W = dial(LONG), S = mk('slow', { waitMs: W }); let lag = 150, reads = 0; fs.read = (fd, b, off, len, pos, cb) => { reads++; setTimeout(() => read(fd, b, off, len, pos, cb), lag); };
      const busy = () => fs.existsSync(path.join(S.dir, 'tmp')) && S.tmp().length === 1;
      try {
        const brief = ask(S, files[1]), copying = await until(busy); cut(brief.k); await brief.p; await until(() => !S.tmp().length);
        W.hold = true; const s1 = ask(S, large); W.hold = false; const going = await until(busy); W.n = 2; await sleep(400); const early = s1.done; W.ring(); await s1.p; await until(() => !S.tmp().length); W.n = LONG; reads = 0;      // 早过了一半时间，人还在等：接着抄
        const s2 = ask(S, large); await new Promise(setImmediate); const atOnce = s2.done; if (!atOnce) cut(s2.k); await s2.p; const again = reads; lag = 0; const later = ask(S, files[1]); await later.p;
        ok(going && !early && s1.b === null && atOnce && s2.b === null && again === 0 && S.logs.some((l) => l.includes('抄得太慢')), '[A] 慢盘上抄不完的那张：等满一次，之后不再等，直接原图', [going, early, atOnce, again, S.logs]);
        ok(copying && !!later.b, '[A] 刚开始抄就划走的不算：回头再要照做', [copying, !!later.b]); end(brief, s1, s2, later);
      } finally { fs.read = read; }
    }
    { // 慢盘上停抄的那一趟还在收尾（扣住它关自己的句柄）：这会儿又来要的直接拿原图，不另起一趟。另起的做成了，之后来的却因为记过还是原图
      const W = dial(LONG), S = mk('slowgap', { waitMs: W }); await S.s.start(); const open = fs.promises.open; let letGo = null; fs.read = (fd, b, off, len, pos, cb) => setTimeout(() => read(fd, b, off, len, pos, cb), 60);
      fs.promises.open = async (p, ...a) => { const h = await open.call(fs.promises, p, ...a); if (String(p).endsWith('.src') && !letGo) { const close = h.close.bind(h); h.close = async () => { await new Promise((r) => { letGo = r; }); return close(); }; } return h; };
      try {
        W.hold = true; const a = ask(S, large); W.hold = false; await until(() => S.tmp().length === 1); await sleep(30); W.n = 2; W.ring(); const tail = await until(() => !!letGo); W.n = LONG; fs.read = read; const b = ask(S, large); await b.p; letGo && letGo(); await a.p; await until(() => !S.tmp().length); const c = ask(S, large); await c.p;
        ok(tail && a.b === null && b.b === null && c.b === null && !S.done().length, '[A] 慢盘上停抄就记下：它还在收尾时又来要的直接给原图，不另起一趟', [tail, a.b, b.b && b.b.length, c.b && c.b.length, S.done()]); end(a, b, c);
      } finally { fs.read = read; fs.promises.open = open; }
    }
    { // 一条道，第二张排队排过了 waitMs 的一半、刚轮到就划走：慢的是排队，不是它。再要有小图
      // 「一半」拨到正好落在它来的时候和轮到它的时候中间（mid）：从来的时候算就过半，从开始抄算就没有
      const W = dial(LONG), S = mk('slowq', { waitMs: W, lanes: 1 }), held = []; fs.read = (fd, b, off, len, pos, cb) => (held.length < 2 && pos === 0 && len === 262144 ? held.push(() => read(fd, b, off, len, pos, cb)) : read(fd, b, off, len, pos, cb));   // 两张各扣住第一段
      try {
        const a = ask(S, files[3]), first = await until(() => held.length === 1), b = ask(S, files[4]); await sleep(150); const mid = Date.now(); await sleep(50); held[0] && held[0]();
        const turned = await until(() => held.length === 2); W.n = () => 2 * (Date.now() - mid); cut(b.k); held[1] && held[1](); await Promise.all([a.p, b.p]); await until(() => !S.tmp().length); W.n = LONG; const c = ask(S, files[4]); await c.p;
        ok(first && turned && !!a.b && b.b === null && !!c.b, '[A] 排队占了大半时间、刚抄就到点的不算慢：再要照做', [first, turned, !!a.b, !!b.b, !!c.b, S.logs]); end(a, b, c);
      } finally { fs.read = read; }
    }
    const g = write(path.join(home, 'a/turn.png'), pngOf([5, 5, 200])), W2 = mk('turn'), o = openO(g); fs.writeFileSync(g, pngOf([200, 5, 5]));       // 打开以后、抄以前被原地改写
    const t = ask(W2, o); ok((await t.p) === null && !W2.done().length, '[A] 打开以后原图被改写：半新半旧的不留、不给', W2.done()); end(t);
  }
  globalThis.setTimeout = timer;
}

// ─────────────────────────── [B] 起服务 ───────────────────────────
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const [PORT, PPORT, RPORT] = [await freePort(), await freePort(), await freePort()];
const TS = 'ccb-small.tail1a2b.ts.net', LG = 'tester@example.com', LG2 = 'other@example.com', ORI = 'https://' + TS, SID = 'abababab-1111-4111-8111-abababababab';
const P = path.join(home, 'Projects/demo'), at = (n) => path.join(P, n);
const J90 = (f, src, extra = []) => { fs.mkdirSync(path.dirname(f), { recursive: true }); sipsRun([...extra, '-s', 'format', 'jpeg', '-s', 'formatOptions', '100', src, '--out', f]); return f; };
write(at('one.png'), pngOf([200, 60, 60])); write(at('two.png'), pngOf([60, 160, 60])); write(at('three.png'), pngOf([60, 60, 200]));
write(at('gal/01.png'), pngOf([10, 20, 30])); write(at('gal/02.png'), pngOf([40, 50, 60]));
write(at('really-jpeg.png'), pngOf()); { const t = J90(path.join(home, 'x.jpg'), at('one.png')); fs.writeFileSync(at('really-jpeg.png'), pad(fs.readFileSync(t))); }
write(at('anim.gif'), pad(Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1'))); write(at('anim.png'), pngOf([1, 2, 3], 600, 400, [chunk('acTL', Buffer.from([0, 0, 0, 1, 0, 0, 0, 0]))])); write(at('anim.webp'), pad(ANIM));
write(at('pic.svg'), pad(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'))); write(at('clip.mp4'), pad(ftyp('isom', 'mp42'))); write(at('doc.pdf'), pad(Buffer.from('%PDF-1.4\n'))); write(at('page.html'), '<!doctype html><title>x</title>' + ' '.repeat(80000) + '<p>1</p>');
{ const h = ihdrOf(600, 400); h[8] = 99; write(at('broken.png'), Buffer.concat([SIG, chunk('IHDR', h), chunk('IDAT', crypto.randomBytes(90000))])); }   // 位深写成 99：头认得出、画面谁都解不开
 write(at('fake.png'), pad(Buffer.from('<!doctype html><p>不是图'))); write(at('tiny.png'), pngOf([1, 1, 1], 60, 60));
for (let i = 0; i < 8; i++) write(at('q' + i + '.png'), pngOf([30 * i, 10, 200]));
const NAMES = fs.readdirSync(P).filter((n) => n !== 'gal'), ts = (ms) => new Date(ms).toISOString();
write(path.join(home, '.claude/projects/-demo', SID + '.jsonl'), JSON.stringify({ type: 'user', cwd: P, timestamp: ts(Date.now() - 60000), message: { role: 'user', content: '看图' } }) + '\n' +
  JSON.stringify({ type: 'assistant', timestamp: ts(Date.now() - 50000), message: { id: 'm1', model: 'claude-x', stop_reason: 'end_turn', content: [{ type: 'text', text: '做好了\n' + [...NAMES.map(at), at('gal')].map((p) => '`' + p + '`').join('\n') }] } }) + '\n');
write(path.join(data, 'config.json'), JSON.stringify({ remote: { on: true, hosts: [TS] } }));
write(path.join(data, 'archive.json'), JSON.stringify({ items: { [SID]: { sid: SID, title: '看图', cwd: P, at: Date.now(), file: path.join(home, '.claude/projects/-demo', SID + '.jsonl') } } }));   // 放在归档里：不用给它配一个活着的进程
const LEFT = write(path.join(data, 'rp-thumbs/tmp', 'ab'.repeat(12) + '.src'), 'x');
TMUXDIR = fs.mkdtempSync('/tmp/ccb-tmux-');
const ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !['TMUX', 'TMUX_PANE', 'CLAUDE_CODE_OAUTH_TOKEN'].includes(k) && !k.startsWith('CCBOARD_'))), HOME: home, TMUX_TMPDIR: TMUXDIR, CCBOARD_TMUX_SOCKET: path.join(TMUXDIR, 'ccboard.sock'),
  CCBOARD_LOGIN_PATH: '0', CCBOARD_SECURITY: '/usr/bin/false', CCBOARD_PORT: String(PORT), CCBOARD_PREVIEW_PORT: String(PPORT), CCBOARD_REMOTE_PORT: String(RPORT), CCBOARD_DATA: data, CCBOARD_SIPS: FAKE };
const LOG = path.join(home, 'server.out'), lfd = fs.openSync(LOG, 'a');
const rq = (port, method, p, headers = {}, body, opt = {}) => new Promise((resolve) => {
  const d = body === undefined ? null : Buffer.from(JSON.stringify(body));
  const r = http.request({ host: '127.0.0.1', port, method, path: p, agent: false, headers: { ...headers, ...(d ? { 'content-type': 'application/json', 'content-length': d.length } : {}) } }, (rs) => {
    const b = []; rs.on('data', (c) => b.push(c)); rs.on('error', () => {}); rs.on('end', () => { const buf = Buffer.concat(b); let j = null; try { j = JSON.parse(buf.toString('utf8')); } catch {} resolve({ code: rs.statusCode, headers: rs.headers, buf, body: j || {} }); });
  });
  r.on('error', (e) => resolve({ code: 0, headers: {}, buf: Buffer.alloc(0), body: { error: String(e) } })); r.setTimeout(opt.ms || 60000, () => r.destroy(new Error('timeout'))); if (opt.cut) opt.cut(r);
  r.end(d || undefined);
});
const RH = (x = {}) => ({ host: TS, 'tailscale-user-login': LG, ...x });
// 先于服务跑的一小段，三样都由文件管着，文件不在就和原来一样：
//   SAMEID：crypto.randomBytes(8)（设备号）照它给；AHEAD：服务以为的现在往前拨这么多毫秒（钥匙过期不用真等，忙的时候也不会一张图还没做完就先过期）；
//   假 sips 不是 hang 的时候，5 秒的表放到 1 分钟：一共要做的事在忙的机器上 5 秒做不完，会照规矩回原图，那不是坏了。两个 5 秒、到点真停掉，都是 [A] 看着
const SAMEID = path.join(home, 'same-id'), AHEAD = path.join(home, 'ahead'), PRE = path.join(home, 'pre.mjs');
write(PRE, `import crypto from 'node:crypto'; import fs from 'node:fs'; const say = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return ''; } };
const rb = crypto.randomBytes; crypto.randomBytes = (n, ...a) => { const id = n === 8 && say(${JSON.stringify(SAMEID)}); return id ? Buffer.from(id, 'hex') : rb(n, ...a); };
const now = Date.now; Date.now = () => now() + (fs.existsSync(${JSON.stringify(AHEAD)}) ? Number(say(${JSON.stringify(AHEAD)})) : 0);
const st = globalThis.setTimeout; globalThis.setTimeout = (fn, ms, ...a) => st(fn, ms === 5000 && say(${JSON.stringify(path.join(FK, 'mode'))}) !== 'hang' ? 60000 : ms, ...a);\n`);
const ahead = (ms) => { fs.writeFileSync(AHEAD + '.n', String(ms)); fs.renameSync(AHEAD + '.n', AHEAD); };
async function boot(env = {}) {
  srv = spawn(process.execPath, ['--import', PRE, path.join(SRC, 'server.mjs')], { env: { ...ENV, ...env }, stdio: ['ignore', lfd, lfd] });
  return until(async () => { const h = (await rq(PORT, 'GET', '/health')).body, r = await rq(RPORT, 'GET', '/', RH()); return h.ok && h.pid === srv.pid && r.code === 200; }, 60000);
}
const halt = async () => { const p = srv && srv.pid; if (!p) return; const gone = new Promise((r) => srv.once('exit', r)); srv = null; try { process.kill(p, 'SIGTERM'); } catch {} if (!await Promise.race([gone.then(() => true), sleep(20000)])) try { process.kill(p, 'SIGKILL'); } catch {} };

try {
  mode('real');
  ok(await boot(), '[B] 试验实例起来了（remote 开着）'); const K = fs.readFileSync(path.join(data, '.token'), 'utf8').trim(), LH = { 'x-ccboard': K, origin: 'http://127.0.0.1:' + PORT };
  const pair = async (login = LG) => { const p = await rq(PORT, 'POST', '/api/remote/pair', LH, {}); const c = await rq(RPORT, 'POST', '/api/remote/claim', RH({ origin: ORI, 'tailscale-user-login': login }), { code: String(p.body.url || '').split('#')[1] || '', name: 'phone' }); return String(c.body.device || ''); };
  let CRED = await pair(); const CRED2 = await pair(), CRED3 = await pair(); ok(CRED && CRED2 && CRED3, '[B] 配好三台手机');
  const list = (body, cred = CRED, login = LG) => rq(RPORT, 'POST', '/api/remote/preview', RH({ origin: ORI, 'x-ccboard-device': cred, 'tailscale-user-login': login }), { sid: SID, ...body });
  const url = async (n, cred) => (await list({ path: at(n) }, cred)).body.url || '/rp/none';
  const get = (u, h = {}, opt) => rq(RPORT, 'GET', u, RH(h), undefined, opt), sm = (u) => u + '?w=480';
  const isSmall = (r) => r.code === 200 && r.headers['x-rp-small'] === '480', heads = (r) => { const { date, ...h } = r.headers; return JSON.stringify(Object.entries(h).sort()); };
  const thumbs = () => fs.readdirSync(path.join(data, 'rp-thumbs')).filter((n) => n.endsWith('.jpg'));
  const small = async (n) => { const u = await url(n), r = await get(sm(u)); return { u, r }; };
  await until(() => !fs.existsSync(LEFT));
  ok(!fs.existsSync(LEFT), '[B] 服务起来时清掉上一次留下的临时文件');

  // ── 老网址不变；小图的应答 ──
  const u1 = await url('one.png'), whole = await get(u1), WANT = { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'accept-ranges': 'bytes', 'content-security-policy': "sandbox allow-scripts allow-popups allow-forms; frame-ancestors 'self'", 'content-length': String(fs.statSync(at('one.png')).size) };
  const { date, connection, ...rest } = whole.headers, v1 = (await list({ path: at('one.png') })).body.v;   // 这个底的原图应答不带 x-file-version（7ad13ff 不在这一车），版本从列表里拿
  ok(whole.code === 200 && whole.buf.equals(fs.readFileSync(at('one.png'))) && /^[0-9a-f]{16}$/.test(v1) && JSON.stringify(Object.entries(rest).sort()) === JSON.stringify(Object.entries(WANT).sort()), '[B] 老网址（不带 w）：状态码、每一个头、字节都和原来一样', rest);
  const seg = await get(u1, { range: 'bytes=10-19' }); ok(seg.code === 206 && seg.headers['content-range'] === `bytes 10-19/${whole.buf.length}` && seg.buf.equals(whole.buf.subarray(10, 20)), '[B] 老网址按段取照旧', seg.headers);
  const s1 = await get(sm(u1)), l1 = isSmall(s1) && look(s1.buf);
  ok(l1 && l1.w === 480 && l1.h === 320 && near(l1.rgb, [200, 60, 60]) && s1.headers['content-type'] === 'image/jpeg' && Number(s1.headers['content-length']) === s1.buf.length && s1.buf.length < whole.buf.length / 10, '[B] ?w=480：200、image/jpeg、480×320、颜色对、小得多', [s1.code, s1.headers, l1]);
  ok(s1.headers['x-file-version'] === v1 && s1.headers['content-security-policy'] === WANT['content-security-policy'] && s1.headers['x-content-type-options'] === 'nosniff' && s1.headers['cache-control'] === 'no-store', '[B] 小图带同样的沙盒、nosniff、no-store，版本是原图那一份的', s1.headers);
  const rg = await get(sm(u1), { range: 'bytes=0-9' }); ok(isSmall(rg) && rg.buf.equals(s1.buf) && !rg.headers['content-range'], '[B] 小图不理 Range：整张 200', [rg.code, rg.headers['content-range']]);
  ok(logged() === 1 && thumbs().length === 1, '[B] 第二次直接给做好的', [logged(), thumbs()]);
  const hd = await rq(RPORT, 'HEAD', sm(u1), RH()), hd0 = await rq(RPORT, 'HEAD', u1, RH()); ok(heads(hd) === heads(hd0) && hd.code === hd0.code, '[B] HEAD 带不带 w 一样（远程端口本来就不收 HEAD）', [heads(hd), heads(hd0)]);
  const odd = []; for (const q of ['w=0', 'w=-1', 'w=481', 'w=480.0', 'w=4800', 'w=abc', 'w=', '', 'w=480&w=481', 'w=481&w=480', 'w=480&w=480', 'w=%20480', 'W=480']) { const r = await get(u1 + '?' + q); if (r.code !== 200 || !r.buf.equals(whole.buf) || heads(r) !== heads(whole)) odd.push([q, r.code, r.buf.length]); }
  ok(!odd.length && logged() === 1, '[B] 别的宽度都回原图：头和字节跟不带时一样，不起 sips', odd);
  const rj = await small('really-jpeg.png'), fk = await small('fake.png'); ok(isSmall(rj.r) && !isSmall(fk.r) && fk.r.buf.equals(fs.readFileSync(at('fake.png'))), '[B] 不信后缀：.png 里是 JPEG 照做，.png 里是网页给原文件', [rj.r.code, fk.r.headers]);

  // ── 列表里的 v ──
  const lo = await list({ path: at('one.png') }), lp = await list({ paths: [at('one.png'), at('two.png')] }), lg = await list({ path: at('gal') });
  const vs = []; for (const i of [lo.body, ...(lp.body.items || []), ...(lg.body.items || [])]) vs.push([i.name, i.v, (await get(sm(i.url))).headers['x-file-version']]);
  ok(vs.length === 5 && vs.every(([, a, b]) => a && a === b) && vs[0][1] === v1 && vs[1][1] === v1, '[B] 列表里的 v（单个、一组、文件夹）和小图的 x-file-version 一样；同一份文件同一个值', vs);
  ok(JSON.stringify(Object.keys(lp.body.items[0]).sort()) === '["dir","kind","name","url","v"]' && JSON.stringify(Object.keys(lo.body).sort()) === '["dir","kind","name","ok","url","v"]', '[B] 列表只多了 v，原有字段不动', [Object.keys(lp.body.items[0]), Object.keys(lo.body)]);

  // ── 做不了的回原图 ──
  const diff = []; mode('real'); for (const n of ['anim.gif', 'anim.png', 'anim.webp', 'pic.svg', 'clip.mp4', 'doc.pdf', 'page.html', 'tiny.png']) { const u = await url(n), a = await get(u), b = await get(sm(u)); if (a.code !== 200 || b.code !== 200 || !a.buf.equals(b.buf) || heads(a) !== heads(b)) diff.push([n, a.code, b.code, heads(b)]); }
  ok(!diff.length && logged() === 0, '[B] 动图（GIF、PNG、WebP）、SVG、视频、PDF、网页、很小的图：和不带 w 完全一样，不起 sips', [diff, logged()]);
  { const u = await url('broken.png'), a = await get(u), b = await get(sm(u)), c = await get(sm(u)); ok(b.code === 200 && b.buf.equals(a.buf) && heads(a) === heads(b) && c.buf.equals(a.buf) && logged() === 1, '[B] 坏图：真 sips 做不出来 → 原图，头一样，第二次不再起进程', [b.code, logged()]); }
  for (const [m, n] of [['fail', 'q0.png'], ['junk', 'q1.png']]) { mode(m); const u = await url(n), a = await get(u), b = await get(sm(u)); ok(b.code === 200 && b.buf.equals(a.buf) && heads(a) === heads(b), `[B] sips ${m === 'fail' ? '失败' : '写出来的不是图'} → 原图，头一样`, heads(b)); }
  { mode('hang'); const u = await url('q2.png'), a = await get(u), t0 = Date.now(), b = await get(sm(u)), ms = Date.now() - t0; ok(b.buf.equals(a.buf) && heads(a) === heads(b) && ms > 4000 && ms < 25000, '[B] sips 卡死 → 不等它，给原图，头一样', ms); }

  // ── 做的时候别的接口照答；同时最多 2 个 ──
  { mode('gate'); const us = []; for (const n of ['q3.png', 'q4.png', 'q5.png', 'q6.png']) us.push(await url(n)); let back = 0; const run = us.map((u) => get(sm(u)).finally(() => back++)); await until(() => logged() >= 2); await sleep(300);
    const t0 = Date.now(), side = await Promise.all([rq(PORT, 'GET', '/health'), rq(PORT, 'GET', '/api/state?peek=1', { 'x-ccboard': K }), get(u1), get(sm(u1))]);
    ok(side.every((r) => r.code === 200) && logged('end') === 0 && back === 0, '[B] 2 个 sips 卡着的时候：/health、/api/state、别的原图、做好的小图照答（服务没被卡住）', [side.map((r) => r.code), back, Date.now() - t0]);
    ok(logged() === 2, '[B] 4 张一起要，同时只有 2 个 sips', logged()); go(); ok((await Promise.all(run)).every(isSmall), '[B] 放开以后 4 张都是小图'); }

  // ── 等的时候情况变了 ──
  const during = async (n, change, cred = CRED, m = 'gate') => { mode(m); const u = await url(n, cred), p = get(sm(u)); await until(() => logged() >= 1); const x = await change(u); go(); return { u, x, r: await p }; };
  { fs.writeFileSync(at('two.png'), pngOf([61, 160, 60])); const r = await during('two.png', async () => { const b = await rq(PORT, 'POST', '/api/remote/revoke', LH, { id: CRED2.split('.')[0] }); return b.code; }, CRED2);
    const after = await get(r.u); ok(r.x === 200 && r.r.code === 404 && after.code === 404 && r.r.buf.equals(after.buf), '[B] 做到一半在 Mac 上撤销了这台设备：404，小图、原图都不发，和撤销后不带 w 的应答一样', [r.x, r.r.code, r.r.headers]); }
  { fs.writeFileSync(at('two.png'), pngOf([62, 160, 60])); const r = await during('two.png', () => url('two.png')); ok(r.x === r.u && isSmall(r.r), '[B] 做到一半同一台设备又列了一次（钥匙号没变、重发过）：照发小图', r.r.code); }
  // 撤销以后又配上一台同号的：钥匙号照旧、现在这把本身也有效（它自己来要就给），只有「还是原来那个设备对象吗」拦得住旧的那一次。设备号是随机的，靠 PRE 在重新配对那一下给同一个号
  { fs.writeFileSync(at('two.png'), pngOf([63, 160, 60])); const id = CRED3.split('.')[0], r = await during('two.png', async () => { const rv = await rq(PORT, 'POST', '/api/remote/revoke', LH, { id }); fs.writeFileSync(SAMEID, id); const c = await pair(); fs.rmSync(SAMEID); return { rv: rv.code, c, u: await url('two.png', c) }; }, CRED3);
    ok(r.x.rv === 200 && r.x.c.split('.')[0] === id && r.x.c !== CRED3 && r.x.u === r.u, '[B] （夹具：撤销后重新配上的设备同号、凭证不同，列出来的钥匙号也同）', [r.x.rv, r.x.u === r.u]);
    ok(r.r.code === 404 && isSmall(await get(sm(r.u))), '[B] 做到一半撤销了、又配上一台同号的：旧的那一次 404；新的那台自己来要就给', r.r.code); }
  { const old = await list({ path: at('three.png') }), r = await during('three.png', () => { fs.writeFileSync(at('three.png') + '.n', pngOf([250, 250, 5])); fs.renameSync(at('three.png') + '.n', at('three.png')); });
    const n = await list({ path: at('three.png') }), l = isSmall(r.r) && look(r.r.buf);
    ok(l && near(l.rgb, [60, 60, 200]) && r.r.headers['x-file-version'] === old.body.v && n.body.v && n.body.v !== old.body.v, '[B] 做到一半换成了另一个文件：小图是核过的那一份，版本也是它的', [l, r.r.headers['x-file-version'], old.body.v, n.body.v]);
    ok(near(look((await get(sm(n.body.url))).buf).rgb, [250, 250, 5]), '[B] 再要一次：新文件的小图'); }

  // 图最后没做出来的那条路，一样要再核、要照现在这份发
  { fs.writeFileSync(at('two.png'), pngOf([64, 160, 60])); const c = await pair(), r = await during('two.png', async () => (await rq(PORT, 'POST', '/api/remote/revoke', LH, { id: c.split('.')[0] })).code, c, 'gatefail');
    ok(r.x === 200 && r.r.code === 404, '[B] 做到一半撤销了、图又没做出来：404，原图也不发', [r.x, r.r.code]); }
  { fs.writeFileSync(at('two.png'), pngOf([65, 160, 60])); const now = pngOf([66, 160, 60], 640, 420), r = await during('two.png', () => fs.writeFileSync(at('two.png'), now), CRED, 'gatefail'), a = await get(r.u);
    ok(r.r.code === 200 && r.r.buf.equals(now) && heads(r.r) === heads(a), '[B] 做到一半原图被原地改写成别的大小、图又没做出来：给现在这份，长度也是它的', [r.r.code, r.r.buf.length, now.length, r.r.headers['content-length']]); }

  // ── fd 不漏 ──
  const lsof = () => execFileSync('/usr/sbin/lsof', ['-n', '-P', '-p', String(srv.pid)], { encoding: 'utf8', maxBuffer: 1 << 24, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n'), held = () => lsof().filter((l) => l.includes(P)).length;
  { const fd = fs.openSync(at('one.png'), 'r'); const self = execFileSync('/usr/sbin/lsof', ['-n', '-P', '-p', String(process.pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).includes(at('one.png')); fs.closeSync(fd); ok(self && lsof().length > 5, '[B] （对照：lsof 看得见开着的图）');
    const n0 = lsof().length; mode('gate'); const us = []; for (let i = 0; i < 5; i++) { fs.writeFileSync(at('q' + i + '.png'), pngOf([30 * i, 77, 200])); us.push(await url('q' + i + '.png')); }
    let peak = 0; for (let k = 0; k < 5; k++) { const cuts = [], ps = Array.from({ length: 10 }, (_, i) => get(sm(us[i % 5]), {}, { cut: (r) => cuts.push(r) })); if (k) await sleep(150); else await until(() => (peak = held()) >= 8); for (const r of cuts) r.destroy(); await Promise.all(ps); }
    go(); const zero = await until(() => held() === 0), few = await until(() => lsof().length <= n0 + 2), n1 = lsof().length; ok(peak >= 8 && zero && few, '[B] 等的时候断开 50 次：打开着的图一个不剩，服务打开的文件数没涨', { peak, left: held(), n0, n1 });
    mode('fail'); fs.writeFileSync(at('q7.png'), pngOf([9, 77, 200])); const u = await url('q7.png'); for (let i = 0; i < 20; i++) await get(i % 2 ? sm(u) : u); mode('real'); for (let i = 0; i < 10; i++) await get(sm(u1));
    ok(await until(() => held() === 0), '[B] 回原图 10 次、给小图 10 次以后也没漏', held()); ok((await get(u1)).buf.equals(whole.buf), '[B] 之后老网址照旧'); }

  // ── 原图改写（大小不变）给新图 ──
  { mode('real'); const f = at('one.png'), st = fs.statSync(f); fs.writeFileSync(f, pngOf([20, 30, 220])); const a = await get(sm(u1)); ok(fs.statSync(f).size === st.size && isSmall(a) && near(look(a.buf).rgb, [20, 30, 220]) && a.headers['x-file-version'] !== v1, '[B] 原图原地改写、大小不变：给新图、新版本', a.headers['x-file-version']);
    const s2 = fs.statSync(f); fs.writeFileSync(f, pngOf([220, 220, 30])); fs.utimesSync(f, s2.atime, s2.mtime); const b = await get(sm(u1)); ok(near(look(b.buf).rgb, [220, 220, 30]), '[B] 连修改时间都改回去：照样给新图', look(b.buf).rgb); }

  // ── 临时文件写不进（盘满、没权限）：一张不少地回它自己的原图 ──
  { mode('real'); const T = path.join(data, 'rp-thumbs/tmp'), us = []; for (let i = 0; i < 8; i++) { const b = pngOf([31 * i, 40, 90]); fs.writeFileSync(at('q' + i + '.png'), b); us.push([await url('q' + i + '.png'), b]); }
    fs.chmodSync(T, 0o500); const got = await Promise.all(us.flatMap(([u, b]) => [sm(u), u].map((x) => get(x).then((r) => (r.code === 200 && r.buf.equals(b) && !r.headers['x-rp-small'] ? 'ok' : r.code + '/' + r.buf.length))))); fs.chmodSync(T, 0o700);
    ok(got.every((x) => x === 'ok') && logged() === 0, '[B] 临时文件写不进，8 张小图和 8 张原图一起要：每一张都是它自己的原图', got); }

  // ── 作品扫描做过的缩略图不用：它按路径做，说不清是哪一份内容的 ──
  { mode('real'); fs.writeFileSync(at('two.png'), pngOf([10, 200, 200])); const mark = fs.readFileSync(J90(path.join(home, 'mark.jpg'), at('gal/01.png'), ['-Z', '480']));
    for (const n of ['two.png', 'anim.gif']) { const st = fs.statSync(at(n)); write(path.join(data, 'works/thumbs', crypto.createHash('sha1').update(at(n) + '\0' + st.size + '\0' + Math.floor(st.mtimeMs)).digest('hex').slice(0, 20) + '.jpg'), mark); }
    const a = await get(sm(await url('two.png'))), g = await get(sm(await url('anim.gif')));
    ok(isSmall(a) && near(look(a.buf).rgb, [10, 200, 200]) && g.headers['content-type'] === 'image/gif' && g.buf.equals(fs.readFileSync(at('anim.gif'))), '[B] 作品做过现成的缩略图：不用它，小图自己做，动图照旧给原图', [a.code, g.headers['content-type']]); }

  // ── 不多放行一个文件：缓存里先放好小图，再逐条试，带不带 w 都一样 ──
  { mode('real'); const mk = async (n) => { fs.writeFileSync(at(n), pngOf([crypto.randomInt(255), 1, 2])); const u = await url(n), r = await get(sm(u)); if (!isSmall(r)) throw new Error('缓存没放好 ' + n); return u; };
    const both = async (u, h) => { const a = await get(u, h), b = await get(sm(u), h); return [a.code, b.code, a.buf.equals(b.buf) && heads(a) === heads(b)]; };
    const is = (r, c) => r[0] === c && r[1] === c && r[2]; let r;
    const a = await mk('q0.png'), kid = a.split('/')[2];
    ok(is(r = await both(a, { 'tailscale-user-login': LG2 }), 404), '[B] 别的登录名拿这把钥匙：404', r);
    const plain = []; for (const n of ['clip.mp4', 'page.html', 'doc.pdf', 'anim.gif', 'tiny.png']) plain.push([n, await both(await url(n), { 'tailscale-user-login': LG2 })]); ok(plain.every(([, x]) => is(x, 404)), '[B] 不做小图的（视频、网页、PDF、动图、很小的图）也一样：别的登录名 404', plain);
    ok(is(r = await both(a, { 'tailscale-user-login': '' }), 403), '[B] 没有登录头：403', r); ok(is(r = await both(a, { host: 'other.ts.net' }), 403), '[B] Host 不对：403', r);
    ok(is(r = await both('/rp/' + 'a'.repeat(32) + '/q0.png'), 404), '[B] 编出来的钥匙：404', r); ok(is(r = await both('/rp/' + kid + '/q1.png'), 404), '[B] 名字不对：404', r); ok(is(r = await both('/rp/' + kid + '/..%2Fq0.png'), 404), '[B] 名字里带 ../：404', r);
    const bent = []; for (const q of [`/rp/${kid}/q0.png/`, `/rp/${kid}//q0.png`, `/rp/${kid}/q0.png%00`, `/rp/${kid}/q0%2Epng`, `/rp/${kid}/./q0.png`, `//rp/${kid}/q0.png`, `/rp/${kid}/Q0.PNG`, `/rp/${kid}/%2e%2e/q1.png`, `/rp/${kid}/q0.png;x`, `/rp/${kid.toUpperCase()}/q0.png`, `/rp/${kid}`, `/rp/${kid}/`, `/rp/${kid}/q0.png%2F..%2Fq1.png`, `/rp/${kid.slice(1)}/q0.png`, `/rp/${kid}0/q0.png`, `/rp/__proto__/q0.png`, `/rp/%00/q0.png`]) { const x = await get(q), y = await get(sm(q)); bent.push([q.replace(kid, 'K'), x.code, y.code, x.code === y.code && (x.code === 200 ? isSmall(y) && /q0(\.|%2E)png$/i.test(q) : x.buf.equals(y.buf))]); }
    ok(bent.every((b) => b[3]) && bent.filter((b) => b[1] === 200).length <= 3, `[B] 网址的 ${bent.length} 种歪写法：带不带 w 状态码一样，不多给`, bent);
    const lc = [await rq(PORT, 'GET', a, LH), await rq(PORT, 'GET', sm(a), LH)]; ok(lc[0].code === lc[1].code && lc[0].code !== 200, '[B] 本机端口不给', lc.map((x) => x.code));
    const pp = [await rq(RPORT, 'POST', a, RH({ origin: ORI }), {}), await rq(RPORT, 'POST', sm(a), RH({ origin: ORI }), {})]; ok(pp[0].code === pp[1].code && pp[0].code !== 200, '[B] POST 不给', pp.map((x) => x.code));
    const b = await mk('q1.png'); fs.writeFileSync(at('q3.png'), pngOf([3, 200, 3])); fs.rmSync(at('q1.png')); fs.symlinkSync(at('q3.png'), at('q1.png')); ok(is(r = await both(b), 404), '[B] 换成了链接：404', r); // 重写 q3：前面「写不进」那一段把它的旧版本记成 10 分钟不做了，不换一版，改坏了也看不出来
    const c = await mk('q2.png'), bytes = fs.readFileSync(at('q2.png')); fs.writeFileSync(at('q2.png') + '.n', bytes); fs.renameSync(at('q2.png') + '.n', at('q2.png')); ok(is(r = await both(c), 404), '[B] 换了 inode（内容一样）：404', r);
    const d = await mk('q4.png'); fs.rmSync(at('q4.png')); ok(is(r = await both(d), 404), '[B] 删掉了：404', r);
    const e = await mk('gal/01.png').catch(() => null) || (await list({ path: at('gal') })).body.items[0].url; await get(sm(e)); fs.renameSync(at('gal'), at('gal-was')); fs.mkdirSync(path.join(home, 'else')); fs.writeFileSync(path.join(home, 'else/01.png'), pngOf()); fs.symlinkSync(path.join(home, 'else'), at('gal')); ok(is(r = await both(e), 404), '[B] 上层文件夹换成了指到别处的链接：404', r);
    const own = await both(a); ok(own[0] === 200 && own[1] === 200, '[B] （对照）同一把钥匙本来是给的', own);
    const rv = await rq(PORT, 'POST', '/api/remote/revoke', LH, { id: CRED.split('.')[0] }); ok(rv.code === 200 && is(r = await both(a), 404), '[B] 撤销了这台设备：404', r); }

  // ── 钥匙过期：同一份数据目录重起一份，钥匙活 1 分钟，把服务的钟往前拨过去；缓存里还有上一份服务做好的 ──
  { await halt(); fs.writeFileSync(at('q5.png'), pngOf([99, 1, 2])); ok(await boot({ CCBOARD_RP_TTL_MS: '60000' }), '[B] 换一份钥匙 1 分钟过期的服务'); CRED = await pair(); const u = await url('q5.png'), a = await get(sm(u)), n = thumbs().length; ahead(61000);
    const x = await get(u), y = await get(sm(u)), again = await get(sm(await url('q5.png'))); ok(isSmall(a) && n > 0 && x.code === 404 && y.code === 404 && y.buf.equals(x.buf) && isSmall(again), '[B] 钥匙过期：带不带 w 都 404，缓存里有小图也不给；重新列一次就又给', [a.code, x.code, y.code, again.code]);
    const w = await during('q6.png', async () => { const n = logged(); ahead(122000); return n; }); ok(w.x === 1 && w.r.code === 404, '[B] 做到一半钥匙过期：404', [w.x, w.r.code]); }
  ok(!/uncaught|unhandled|EBADF/i.test(fs.readFileSync(LOG, 'utf8')), '[B] 服务日志里没有没接住的错', (fs.readFileSync(LOG, 'utf8').match(/.*(uncaught|unhandled|EBADF).*/i) || [''])[0]);
} catch (e) {
  fail++; console.log('FAIL 测试自己出错：' + (e && e.stack || e));
} finally {
  await halt();
  try { fs.rmSync(TMUXDIR, { recursive: true, force: true }); } catch {}
  if (!fail || STOP_AT !== undefined) try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
}
console.log(`\n结果：${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
