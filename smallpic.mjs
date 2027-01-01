/**
 * [INPUT]: 依赖 /usr/bin/nice、/usr/bin/sips。原图只从调用方给的、已经核过的 fd 读，这里不按原图路径打开任何东西。
 * [OUTPUT]: wantSmall(url)：网址里写的是不是那一档小图（只认正好一个 w=480）；picSize(read)：按文件头认图、量像素（纯函数，动图和认不出的回 null）；
 *           smallPics({ dir, ver, sips, log }) → { start(), get(o, sock) }：get 回一张 480 的 JPEG（Buffer），做不了、不该做、等太久回 null，不抛。
 * [POS]: 手机看图时的小图（12/22）。server.mjs 的 rpServe 在钥匙、设备、登录、名字、类型、rpOpen 全过了以后才叫它；它只管「这个 fd 里的图缩成多小」，不管能不能给谁看，
 *        等完以后能不能发由 rpServe 再核一次。拿到 null 就用同一个 fd 发原图。
 *        <dir>/<版本>-480.jpg 是做好的，<dir>/tmp/ 是抄出来的原图和刚做好的（0700 / 0600，做完就删，服务启动时清上一次留下的）。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
// 为什么要它：手机、iPad 打开一组图，每个小格子都在下整张原图，一组中位 10.2 MB；480 的 JPEG 单张中位 26 KB。
// 全程异步：服务进程同时管着聊天，这里不许同步起进程、不许同步读大文件。
// 不借「作品」现成的缩略图：它按路径做，说不清是哪一份内容的，两路审查都拿它做出了错图（12/22）；自己做一张只要几十毫秒，省不下什么。
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

export const SMALL_PX = 480;
const MIN_BYTES = 64 * 1024, MAX_BYTES = 60 * 1024 * 1024, MAX_PIXELS = 1e8;   // 本来就小的不值得做；太大的解开要吃掉几百 MB 内存
const OUT_MAX = 2 * 1024 * 1024;                                               // 小图不会有这么大（同 server.mjs 的 THUMB_MAX）
const LIMITS = {
  sipsMs: 5000,                                    // 一张最多做这么久（平时几十毫秒）
  waitMs: 5000,                                    // 一个请求最多等这么久就回原图：再等下去，直接下原图都下完了（正借着它的 fd 读的，等手上这一段读完；同一张还有别人在等，就等整张抄完）
  badMs: 10 * 60000,                               // 做不出来的那一版，这么久以内不再试
  hung: 2,                                         // 连着这么多张到点都没做完 = sips 整个坏了：排着的马上放走，badMs 以内一张都不做。远程端口同时只收 64 条连接，全挂在这里会连累聊天
  lanes: 2, queue: 200,                            // 同时几个 sips；最多排几个
  cap: 100 * 1024 * 1024, keep: 80 * 1024 * 1024,  // 做好的加起来超过 cap，从最久没用的删到 keep
};
const NAME = /^[0-9a-f]{16}-480\.jpg$/, TMP = /^[0-9a-f]{24}\.(src|jpg)$/;   // 自己起的名字：清理只删这两种
const fsp = fs.promises, C = fs.constants;

// 宽度只有 480 这一档：没写、写了别的、写了两次，都当没写
export const wantSmall = (u) => { const w = u.searchParams.getAll('w'); return w.length === 1 && w[0] === String(SMALL_PX); };

// ── 按文件头认图（后缀会骗人）─────────────────────────────────────────
// 只认静止的 PNG、JPEG、WebP、HEIC，回 { w, h }；动图、别的格式、读不懂的一律回 null（给原图）。read(位置, 长度) → Buffer，读到头了就短
const MAX_STEPS = 4096;                              // 一个文件最多走这么多段：坏文件不能让它走个没完
export async function picSize(read) {
  const b = await read(0, 32); if (b.length < 32) return null;
  const tag = (i) => b.toString('latin1', i, i + 4);
  const d = b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a ? await pngSize(read, b)
    : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? await jpegSize(read)
    : tag(0) === 'RIFF' && tag(8) === 'WEBP' ? await webpSize(read)
    : tag(4) === 'ftyp' ? await heicSize(read, b.readUInt32BE(0)) : null;
  return d && d.w > 0 && d.h > 0 ? d : null;
}
async function pngSize(read, b) {
  if (b.toString('latin1', 12, 16) !== 'IHDR') return null;
  for (let pos = 8, n = 0; n < MAX_STEPS; n++) {
    const c = await read(pos, 8); if (c.length < 8) return null;
    const t = c.toString('latin1', 4, 8);
    if (t === 'acTL') return null;                   // 会动的 PNG：这一段一定在画面数据（IDAT）前面
    if (t === 'IDAT') return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    pos += 12 + c.readUInt32BE(0);
  }
  return null;
}
async function jpegSize(read) {
  for (let pos = 2, n = 0; n < MAX_STEPS; n++) {
    const c = await read(pos, 9); if (c.length < 9 || c[0] !== 0xff) return null;
    const m = c[1];
    if (m === 0xff) { pos++; continue; }             // 段与段之间的填充
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { pos += 2; continue; }
    if (m === 0xd9 || m === 0xda) return null;       // 画面都开始了还没说多大
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: c.readUInt16BE(7), h: c.readUInt16BE(5) };
    const len = c.readUInt16BE(2); if (len < 2) return null;
    pos += 2 + len;
  }
  return null;
}
async function webpSize(read) {
  let cv = null;                                     // VP8X 里写的画布
  for (let pos = 12, n = 0; n < MAX_STEPS; n++) {
    const c = await read(pos, 18); if (c.length < 18) return null;
    const t = c.toString('latin1', 0, 4), len = c.readUInt32LE(4);
    if (t === 'ANIM' || t === 'ANMF') return null;   // 会动的
    if (t === 'VP8X') { if (c[8] & 2) return null; cv = { w: 1 + c.readUIntLE(12, 3), h: 1 + c.readUIntLE(15, 3) }; }
    let d = null;
    if (t === 'VP8 ') { if (c[11] !== 0x9d || c[12] !== 0x01 || c[13] !== 0x2a) return null; d = { w: c.readUInt16LE(14) & 0x3fff, h: c.readUInt16LE(16) & 0x3fff }; }
    if (t === 'VP8L') { if (c[8] !== 0x2f) return null; const v = c.readUInt32LE(9); d = { w: 1 + (v & 0x3fff), h: 1 + ((v >>> 14) & 0x3fff) }; }
    if (d) return cv ? { w: Math.max(d.w, cv.w), h: Math.max(d.h, cv.h) } : d;
    pos += 8 + len + (len & 1);
  }
  return null;
}
const STILL = ['heic', 'heix', 'heim', 'heis'], MOVING = ['hevc', 'hevx', 'hevm', 'hevs', 'msf1'];   // 后一组是连拍、会动的那种
async function heicSize(read, ftyp) {
  if (ftyp < 16 || ftyp > 512) return null;
  const f = await read(0, ftyp); if (f.length < ftyp) return null;
  const brands = [f.toString('latin1', 8, 12)]; for (let i = 16; i + 4 <= ftyp; i += 4) brands.push(f.toString('latin1', i, i + 4));
  if (!brands.some((x) => STILL.includes(x)) || brands.some((x) => MOVING.includes(x))) return null;
  for (let pos = ftyp, n = 0; n < 64; n++) {
    const c = await read(pos, 16); if (c.length < 16) return null;
    let len = c.readUInt32BE(0); if (len === 1) len = Number(c.readBigUInt64BE(8)); if (len < 8) return null;
    if (c.toString('latin1', 4, 8) !== 'meta') { pos += len; continue; }
    if (len > 4 * 1024 * 1024) return null;
    const m = await read(pos, len); if (m.length < len) return null;
    const kids = (from, to, want) => { const out = []; for (let i = from; i + 8 <= to;) { const l = m.readUInt32BE(i); if (l < 8 || i + l > to) break; if (m.toString('latin1', i + 4, i + 8) === want) out.push([i + 8, i + l]); i += l; } return out; };
    let best = null;                                 // 一张 HEIC 由很多小块拼成，每块和整张各写一份大小：取最大的那份
    for (const [a, z] of kids(12, len, 'iprp')) for (const [a2, z2] of kids(a, z, 'ipco')) for (const [i, e] of kids(a2, z2, 'ispe')) {
      if (e - i < 12) continue;
      const d = { w: m.readUInt32BE(i + 4), h: m.readUInt32BE(i + 8) }; if (!best || d.w * d.h > best.w * best.h) best = d;
    }
    return best;
  }
  return null;
}

// ── 从 fd 读 ──────────────────────────────────────────────────────────
// 都写明从哪个位置读：不挪 fd 自己的读写位置，之后 serveFile 拿同一个 fd 从头发
const pread = (fd, pos, len) => new Promise((res, rej) => { const b = Buffer.alloc(len); fs.read(fd, b, 0, len, pos, (e, n) => (e ? rej(e) : res(b.subarray(0, n)))); });
async function reader(fd) { const head = await pread(fd, 0, 65536); return async (pos, len) => (pos + len <= head.length ? head.subarray(pos, pos + len) : pread(fd, pos, len)); }
const idOf = (s) => (s ? s.dev + ':' + s.ino : '');
const fstat = (fd) => new Promise((res, rej) => fs.fstat(fd, { bigint: true }, (e, s) => (e ? rej(e) : res(s))));
// 不用流：写的那一头出错（盘满、没权限）时 pipeline 会把读流 destroy 掉，autoClose: false 也照关 fd。这个 fd 是借来的，关了号码马上归别的文件，调用方再拿它发原图，发的就是别人的内容（12/22 两路审查都复现了）
async function copyOut(fd, size, to, wanted) {
  const h = await fsp.open(to, 'wx', 0o600);
  try {
    for (let at = 0; at < size;) {
      if (!wanted()) throw GONE;                     // 没人等了就不抄了：慢盘上，最后一个等满时间的只再等手上这一段读完
      const b = await pread(fd, at, Math.min(256 * 1024, size - at)); if (!b.length) break;
      for (let n = 0; n < b.length;) n += (await h.write(b, n, b.length - n)).bytesWritten;
      at += b.length;
    }
  } finally { await h.close(); }
}

// 读一张做好的小图。不跟链接、不等管道、太大的不要；头和尾都是 JPEG 才算（只看头，断电剩下半张的会一直当好图发）；touch：记一下刚用过（按它决定先删谁）
async function readPic(file, touch = false) {
  let h; try { h = await fsp.open(file, C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK); } catch { return null; }
  try {
    const s = await h.stat(), size = s.size;
    if (!s.isFile() || size < 4 || size > OUT_MAX) return null;
    const b = Buffer.alloc(size); let n = 0;
    while (n < size) { const { bytesRead } = await h.read(b, n, size - n, n); if (!bytesRead) return null; n += bytesRead; }
    if (b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff || b[size - 2] !== 0xff || b[size - 1] !== 0xd9) return null;
    if (touch) { const t = new Date(); await h.utimes(t, t).catch(() => {}); }
    return b;
  } catch { return null; } finally { await h.close().catch(() => {}); }
}

const GONE = new Error('gone');                      // 等这张图的人都走了
// dir：做好的放哪；ver：一份 stat（bigint）→ 这一份内容的版本，和 x-file-version 同一个算法；limits 只给测试改
export function smallPics({ dir, ver, sips = '/usr/bin/sips', log = () => {}, limits = {} }) {
  const L = { ...LIMITS, ...limits }, tmp = path.join(dir, 'tmp');
  const flights = new Map();                         // 版本 → 正在做的那一趟；同一张图同时被要多次，都等这一趟
  const bad = new Map();                             // 版本 → 到什么时候为止不再试
  const line = []; let running = 0, waiting = 0, total = 0, ready = null, sweeping = null, self = '', hung = 0, off = 0;   // self：缓存文件夹和 tmp 的真身；hung：连着几张到点没做完；off：到什么时候为止一张都不做

  // 目录要真是目录（不是指到别处的链接），只有自己能进；上一次留下的临时文件清掉
  async function init() {
    for (const d of [dir, tmp]) { await fsp.mkdir(d, { recursive: true, mode: 0o700 }); if (!(await fsp.lstat(d)).isDirectory()) throw new Error('not-a-folder'); await fsp.chmod(d, 0o700); }
    for (const n of await fsp.readdir(tmp)) if (TMP.test(n)) await fsp.rm(path.join(tmp, n), { force: true });
    const now = await ids(); if (now.split(' ').includes('')) throw new Error('not-there');   // 刚建好就被删掉一个：记下半份的话，以后每次比都一样，再也没人去建
    self = now; await sweep();
  }
  const ids = async () => (await Promise.all([dir, tmp].map((d) => fsp.lstat(d).then(idOf, () => '')))).join(' ');
  const open = () => (ready ??= init().then(() => true, (e) => { ready = null; log('小图的文件夹用不了（' + (e.code || e.message) + '），先给原图'); return false; }));
  // 每次用之前看一眼还是不是那两个文件夹：跑着的时候被挪走、换成指到别处的链接，就重新认一遍（是链接就不用，给原图），不往别处写、不在别处删
  const start = async () => {
    const was = ready;
    if (was && await was && await ids() !== self && ready === was) ready = null;
    return open();
  };

  // 点一遍一共多大；超过 cap 从最久没用的删到 keep。平时只加数（total），超了才真点：一组几十张，每张都点几千个文件会拖住服务
  async function sweep() {
    const all = [];
    for (const n of await fsp.readdir(dir)) { if (!NAME.test(n)) continue; const s = await fsp.lstat(path.join(dir, n)).catch(() => null); if (s) all.push({ n, size: s.size, at: s.mtimeMs }); }
    total = all.reduce((a, x) => a + x.size, 0); if (total <= L.cap) return;
    all.sort((a, b) => a.at - b.at);
    for (const x of all) { if (total <= L.keep) break; await fsp.rm(path.join(dir, x.n), { force: true }); total -= x.size; }
  }

  // 借一个还在等的请求的 fd 用。用着的时候那个请求走不了（见 leave）：它一走 rpServe 就关 fd，号码马上会被别的文件拿去，抄出来的就是别人的内容
  async function use(f, fn) {
    const [w] = f.ws; if (!w) throw GONE;
    w.pins++;
    try { return await fn(w.o.fd, w.o); } finally { if (!--w.pins && w.out) w.end(null); }
  }
  const turn = (f) => new Promise((res) => { if (running < L.lanes) { running++; res(true); } else line.push({ f, res }); });
  const release = () => { running--; while (line.length && running < L.lanes) { running++; line.shift().res(true); } };
  const drop = (f) => { const i = line.findIndex((x) => x.f === f); if (i < 0) return; flights.delete(f.ver); line.splice(i, 1)[0].res(false); };   // 排着的这一张没人等了：不做

  // nice 会原地换成 sips，进程号不变，到点停的就是它
  const shrink = (src, out, px) => new Promise((res, rej) => {
    let late = false;
    const c = spawn('/usr/bin/nice', ['-n', '10', sips, '-s', 'format', 'jpeg', '-s', 'formatOptions', '72', '-Z', String(px), src, '--out', out], { stdio: 'ignore' });
    const t = setTimeout(() => { late = true; c.kill('SIGKILL'); }, L.sipsMs);
    c.once('error', (e) => { clearTimeout(t); rej(e); });
    c.once('exit', (code) => { clearTimeout(t); if (code === 0 && !late) res(); else rej(new Error(late ? 'timeout' : 'sips-' + code)); });
  });
  const skip = (v) => { if (bad.size > 1000) for (const [k, t] of bad) if (t <= Date.now()) bad.delete(k); bad.set(v, Date.now() + L.badMs); };   // 这一版先不试了
  async function make(f, d) {
    const id = crypto.randomBytes(12).toString('hex'), src = path.join(tmp, id + '.src'), out = path.join(tmp, id + '.jpg'), mins = Math.round(L.badMs / 60000); let t0 = Infinity;
    // 没人等了：和 drop 一样先摘牌，这会儿再来要的另起一趟，不搭这一趟。慢盘上抄了好一阵还没抄完的，同一步就记下：不记的话这一张以后每次都白等满 waitMs；
    // 晚一步记，中间另起的那一趟做成了，之后来的也只拿得到原图。从开始抄算起，排队、比文件夹的时间不算；刚点开就划走的不记
    const wanted = () => {
      if (f.ws.size) return true; if (flights.get(f.ver) === f) flights.delete(f.ver);
      if (Date.now() - t0 > L.waitMs / 2) { skip(f.ver); log('抄得太慢，没等到，这一版 ' + mins + ' 分钟内先给原图'); }
      return false;
    };
    try {
      if (await ids() !== self) return null;         // 排队的几秒里文件夹被换掉了：这一张给原图，下一张来时重新认
      if (!wanted()) return null;                    // 比文件夹的那一下人都走了
      t0 = Date.now();                               // 从这里才算在抄
      // 抄完再核一次版本：抄的途中原图被改写，抄到的是半新半旧，不能记在这一版名下（也不算做不出来，下次再试）
      if (!(await use(f, async (fd, o) => { await copyOut(fd, o.size, src, wanted); return ver(await fstat(fd)) === f.ver; }))) return null;
      if (off > Date.now()) return null;             // 读文件头、排队、抄的时候别的两张刚好卡死：说了停就不再起新的
      await shrink(src, out, Math.min(SMALL_PX, Math.max(d.w, d.h)));   // sips 的 -Z 会把小的放大（12/22 实测 300×200 → 480×320），本来就不到 480 的只转格式
      await fsp.chmod(out, 0o600);
      const pic = await readPic(out); if (!pic) throw new Error('bad-output');
      hung = 0;
      await fsp.rename(out, path.join(dir, f.ver + '-' + SMALL_PX + '.jpg'));
      total += pic.length;
      if (total > L.cap) await (sweeping ??= sweep().catch(() => {}).finally(() => { sweeping = null; }));
      return pic;
    } catch (e) {
      if (e === GONE) return null;
      if (e.message !== 'timeout') hung = 0;
      else if (++hung >= L.hung) { hung = 0; off = Date.now() + L.badMs; log('连着 ' + L.hung + ' 张到点都没做完，' + mins + ' 分钟内都先给原图'); for (const x of line.splice(0)) x.res(false); }
      skip(f.ver); log('没做成（' + (e.code || e.message) + '），给原图，这一版 ' + mins + ' 分钟内不再试');
      return null;
    } finally { for (const x of [src, out]) await fsp.rm(x, { force: true }).catch(() => {}); }
  }
  async function fly(f) {
    if (!(await start())) return null;
    const have = await readPic(path.join(dir, f.ver + '-' + SMALL_PX + '.jpg'), true); if (have) return have;
    if (off > Date.now()) return null;
    const d = await use(f, async (fd) => picSize(await reader(fd))); if (!d || d.w * d.h > MAX_PIXELS) return null;
    if (!(await turn(f))) return null;
    try { return await make(f, d); } finally { release(); }
  }

  // o = rpOpen 给的 { fd, size, ver }，sock = 这个请求的连接。
  // 回来以前 fd 归这里读，回来以后这里不再碰它；fd 一直由调用方关
  function get(o, sock) {
    if (o.size <= MIN_BYTES || o.size > MAX_BYTES || (bad.get(o.ver) || 0) > Date.now() || waiting >= L.lanes + L.queue || sock.destroyed) return Promise.resolve(null);
    return new Promise((resolve) => {
      let f = flights.get(o.ver), ended = false; const fresh = !f;
      if (fresh) { f = { ver: o.ver, ws: new Set() }; flights.set(o.ver, f); }
      const w = { o, pins: 0, out: false, end(pic) { if (ended) return; ended = true; waiting--; clearTimeout(t); sock.removeListener('close', leave); resolve(pic); } };
      const leave = () => { if (w.out || ended) return; w.out = true; f.ws.delete(w); if (!f.ws.size) drop(f); if (!w.pins) w.end(null); };   // 连接断了、等太久了：不等了；正借着它的 fd 就等用完
      const t = setTimeout(leave, L.waitMs);
      waiting++; f.ws.add(w); sock.once('close', leave);
      if (fresh) fly(f).catch(() => null).then((pic) => { if (flights.get(f.ver) === f) flights.delete(f.ver); for (const x of [...f.ws]) x.end(pic); });
    });
  }
  return { start, get };
}
