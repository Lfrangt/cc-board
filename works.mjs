/**
 * [INPUT]: remote.mjs 的 pathsIn / hiddenPath（从交付正文里抽本机路径、点开头的段不收），preview.mjs 的 kindOf / listGallery / listCanvas / pageMeta / canon / isTop / homeIds / idOf，
 *          firstprompt.mjs 的 readFirst（窗口第一句，当任务名的兜底）。缩略图用 /usr/bin/sips（图）和 ffmpeg（视频，找得到才用）。
 * [OUTPUT]: WORKS_V、loadWorks / saveWorks、mediaOf（一个路径 → 作品）、scanFile（读一份对话记录的新内容）、scanWorks（扫一遍 + 缩略图 + 留一份）、
 *           worksView（缓存 → 界面要的 { tasks, works }）、thumbName / THUMB_RE、volatile（会被系统清掉的位置）；还是命令 `node works.mjs scan …`。
 * [POS]: 顶栏「作品」（各窗口做过的图、视频、网页能回头找到，手机上也要能看：
 *        一个「作品」按钮进去，相册 / 项目 / 任务三个标签）。server.mjs 起一个 nice 10 的子进程跑 scan，结果写 <数据目录>/works/index.json，/api/works 只读这份。
 *        一件作品 = 一次交付（end_turn 那段话）里写到的、当时还在的图 / 视频 / 网页（写到文件夹的，按内置预览的图集 / 画布规矩摊开第一层）。
 *        对话记录满 8 天会被挪走，所以索引自己留着：记过的交付不会因为记录没了就从作品里消失。
 *        /private/tmp 这类重启就清的位置（scratchpad）：图另存一份 1600 像素的、小视频和单文件网页原样拷一份到 works/keep/<id>/<原名>（「留一份」，有总量上限；
 *        一个文件一个文件夹：点开留下的网页时预览只放行它自己那个文件夹，读不到别的留存）。满了先腾掉更老的；不在 120 天里的作品留的那份删掉。
 *        原件现在还在不在、改没改过，也由这个子进程每趟核一次写进索引（o）：界面那边不在主线程上 stat（掉线的网络盘会卡住整个服务）。
 *        同一个输出目录同一时间只跑一个（scan.lock）：服务重启时上一个子进程可能还在跑。
 *        交付里写的那一级本身是链接的（12/16 Astra 审 2）：每项记 lk（1 = 是链接、0 = 不是），本机照常看，手机远程不给原件和缩略图（server.mjs workFile）。
 *        12/16 以前收的旧索引没有 lk：第一次用新版扫时每份还在的记录从头重读一次补核（只补 lk，不新收、不改作品列表）；记录已经不在的那几项一直算没核过，手机不给。
 *        12/24 Khalil：「就分四大类就行」「如果重复的话，你可以把它叠起来」：config 写了 works.main（几个大项目的 key）时，每件作品自己认归哪一类（groupsOf），认不出的归「其他」；
 *        同一画面重拍的、中英 / 深浅 / 改前改后同一屏的、同一个文件改过几次的，记同一个 sk（stackAll），界面叠成一摞。只记号，不删任何一件。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pathsIn, hiddenPath } from './remote.mjs';
import { kindOf, listGallery, listCanvas, pageMeta, canon, isTop, homeIds, idOf } from './preview.mjs';
import { readFirst } from './firstprompt.mjs';
import { roots, projectOfRoot, rules, OTHER } from './projects.mjs';

export const WORKS_V = 1;
const KINDS = new Set(['image', 'video', 'page']);
export const PER_WORK = 60;                 // 一次交付最多收 60 个（写了整个大文件夹的，只收前 60 个）
const HEAD_MAX = 140;                       // 交付的一句说明：取正文第一行像样的话，最多 140 字
const HORIZON_DAYS = 120;                   // 只读 120 天内动过的记录
const MARK = Buffer.from('"end_turn"'), MARK2 = Buffer.from('"stop_sequence"'), TITLE_MARK = Buffer.from('"custom-title"'), NAME_MARK = Buffer.from('"agent-name"');
export const CHUNK = 8 << 20;
export const THUMB_PX = 480, BIG_PX = 1600;
export const KEEP_BUDGET = 2 * 1024 ** 3;   // 留一份最多占 2 GiB（主盘紧的机器也放得下）；满了就只剩缩略图
const KEEP_RAW_MAX = { image: 600 * 1024, video: 40 * 1024 ** 2, page: 5 * 1024 ** 2 };   // 图小于 600 KB 原样拷，大的另存 1600 像素 JPEG；视频 40 MB、网页 5 MB 以内原样拷
export const THUMB_RE = /^[0-9a-f]{20}\.jpg$/;
export const thumbName = (id) => id + '.jpg';

export const EMPTY = () => ({ v: WORKS_V, files: {}, works: {}, keepBytes: 0, scannedAt: 0, lk: 1 });   // lk: 1 = 每项都核过「写的那一级是不是链接」（见 mediaOf）；旧索引没有它
export function loadWorks(file) {
  try { const c = JSON.parse(fs.readFileSync(file, 'utf8')); if (c && c.v === WORKS_V && c.files && c.works) return c; } catch {}
  return EMPTY();
}
export function saveWorks(file, c) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(c), { mode: 0o600 }); fs.renameSync(tmp, file);
}

// 重启或系统清理就会没的位置：scratchpad（/private/tmp/claude-501/…）、/private/var/folders（系统临时目录）
export const volatile = (real) => /^\/private\/(tmp|var\/folders)\//.test(real);
// 一个文件的身份 = 真身 + 大小 + 修改时间：同一个路径被覆盖成新图，算新的一张
const fid = (real, st) => crypto.createHash('sha1').update(real + '\0' + st.size + '\0' + Math.floor(st.mtimeMs)).digest('hex').slice(0, 20);

// 交付里写的这一级本身是不是链接（12/16 Astra 审 2）：和远程预览 server.mjs 的 rpResolve 同一个认法——lstat 到的和真身不是同一个东西就算；上层文件夹是链接（/tmp）不算。
// 原来只存真身，首次扫描时就是链接的，手机按作品 id 要原件时已经看不出来（workFile 只核得到「真身后来变没变」）
const linkAt = (n, real) => { const ls = fs.lstatSync(n, { bigint: true }), s = fs.statSync(real, { bigint: true }); return ls.isSymbolicLink() || ls.dev !== s.dev || ls.ino !== s.ino ? 1 : 0; };
// 交付里写到的一个路径 → 作品列表（每项 { p 真身, k 种类, n 文件名, sz, id, lk 写的那一级是不是链接, wn?, ti? }）。主目录、它的上层、顶层文件夹、点开头的、node_modules 里的都不收。
// wn：lk 1 的那几项，交付里实际写出来的名字（12/16 Astra 复审第 7 条：n 和 ti 是从链接指去的目标来的，手机不给看的那几项不能把它们发过去，server.mjs worksRemote 换成 wn）。
// 单个文件：写的那个名字；文件夹本身是链接：里面每一项都记文件夹写的那个名字（里面的文件名也是目标那边的）；普通文件夹里的某一项是链接：记它在这个文件夹里的名字
export function mediaOf(raw, { home, homeReal = home, hids = homeIds(homeReal) }) {
  let p = String(raw || '').trim();
  if (/^file:\/\//i.test(p)) { try { p = decodeURIComponent(p.replace(/^file:\/\/(localhost)?/i, '')); } catch { return []; } }
  p = p.replace(/^~(?=$|\/)/, home);
  if (!path.isAbsolute(p)) return [];
  const n = path.resolve(p);
  let real, st, lk; try { real = canon(n); st = fs.statSync(real); lk = linkAt(n, real); } catch { return []; }
  if (hiddenPath(real, homeReal) || real.includes('/node_modules/')) return [];
  const one = (r, s, kind, l, w) => { const it = { p: r, k: kind, n: path.basename(r), sz: s.size, mt: Math.floor(s.mtimeMs), id: fid(r, s), lk: l }; if (l === 1) it.wn = w; if (kind === 'page') { try { const m = pageMeta(r); if (m.title) it.ti = m.title; } catch {} } return it; };
  if (st.isFile()) { const k = kindOf(path.extname(real).slice(1)); return KINDS.has(k) ? [one(real, st, k, lk, path.basename(n))] : []; }
  if (!st.isDirectory()) return [];
  if (hids.includes(idOf(real)) || isTop(real)) return [];               // 主目录、它的上层、/tmp 这种顶层：不摊开
  const out = [];
  const g = listGallery(real, { direct: true });                         // 一组图 / 视频（至少 2 个、占六成以上）
  const bad = (r) => hiddenPath(r, homeReal) || r.includes('/node_modules/');   // 文件夹里的链接可能指到别处：摊开的每一项也过一遍
  if (!g.error) for (const m of g.media) { if (bad(m.real)) continue; try { out.push(one(m.real, fs.statSync(m.real), m.kind, lk || (m.real !== path.join(real, m.name) ? 1 : 0), lk ? path.basename(n) : m.name)); } catch {} }   // 文件夹本身是链接：里面每一项都算；摊开的这一项是链接也算
  else { const c = listCanvas(real); if (!c.error) for (const pg of c.pages) { const r = pg.real || path.join(real, pg.name); if (bad(r)) continue; try { out.push(one(r, fs.statSync(r), 'page', lk || (r !== path.join(real, pg.name) ? 1 : 0), lk ? path.basename(n) : pg.name)); } catch {} } }   // 一组网页（比稿 v1/v2…）
  return out.slice(0, PER_WORK);
}

// 交付正文 → 写到的路径。pathsIn 跟界面的 inline() 一样只认裸写的 ~/… 和 /Users/<名>/…（/private/tmp 这些要包在反引号里），它还管着手机远程预览的准入，不动它；
// 作品这边另认裸写的 scratchpad（/private/tmp/…）、$TMPDIR（/var/folders/…）和外接盘（/Volumes/…）：这些正是窗口一收就会没的那批图（12/14 量真记录时发现全漏了）
const MORE_RX = /(^|[\s(（「『【“:：，,*])((?:\/private\/(?:tmp|var\/folders)|\/tmp|\/var\/folders|\/Volumes)\/[^\s<>"'`）」』】》，。、；！？*]*)/g;
export function pathsOf(text) {
  const out = new Set(pathsIn(text));
  for (const m of String(text || '').matchAll(MORE_RX)) { const p = m[2].replace(/[.,;:!?)\]]+$/, ''); if (p) out.add(p); }
  return [...out];
}

// 交付正文 → 一句说明：去掉 markdown 记号和路径，取第一行像样的话
export function headOf(text) {
  let fence = false;
  for (let line of String(text || '').split('\n')) {
    if (/^\s*```/.test(line)) { fence = !fence; continue; }          // 代码块里的不当说明
    if (fence) continue;
    line = line.replace(/`([^`]*)`/g, '$1').replace(/\*\*|__|^#+\s*|^\s*[-*>]\s+|^\s*\d+\.\s+/g, '')
      .replace(/(~|\/Users|\/private|\/tmp|\/Volumes)\/\S+/g, '').replace(/【[^】]*】.*$/, '').replace(/\s+/g, ' ').trim();
    if (line.replace(/[\s:：,，。.;；\-—()（）]/g, '').length >= 4) return Array.from(line).slice(0, HEAD_MAX).join('');
  }
  return '';
}

// ── 读一份 Claude 对话记录（从上次读到的地方往后）──────────────────────
// 上次读到的位置前面那 4 KB 的指纹（12/16 方案甲）：下一趟核它没变，才算「只在末尾追加」。原地重写成一样长、更长的，大小和 inode 都看不出来（cp 覆盖就是这样），
// 只有内容认得出：前面插了一行，旧交付整条挪到上次读到的位置后面，就会被当成新写的读进来。读不出来回 null（当对不上）
const FP_BYTES = 4096;
function tailFp(fd, end) {
  try {
    const n = Math.min(end, FP_BYTES), b = Buffer.alloc(n); let got = 0;
    while (got < n) { const r = fs.readSync(fd, b, got, n - got, end - n + got); if (r <= 0) break; got += r; }
    return got === n ? crypto.createHash('sha1').update(b).digest('hex').slice(0, 20) : null;
  } catch { return null; }
}
// prev = 缓存里这个文件上次的状态；没变就原样返回。新认出的交付交给 onWork(key, { sid, ts, text })。
// 同一条消息（message.id）分好几行写：同一个 id 的正文拼起来（和 server.mjs readTurns 一样），所以一条消息全读完才交出去（attach 到下一条不同 id 或读到结尾）
export function scanFile(file, prev, onWork, chunkSize = CHUNK) {
  let stat; try { stat = fs.statSync(file); } catch { return prev || null; }
  if (prev && prev.size === stat.size && prev.mtimeMs === stat.mtimeMs && (!prev.ino || prev.ino === stat.ino)) return prev;   // 大小和时间都没变、也还是那个文件：不用读
  // 变短了、或换了一个文件（归档挪走又放回、被别的文件顶替）= 重写过，从头来。旧索引补核时 offset 清零了，旧读取位置在 re 里：比它短也算变短，
  // 从头来的这份不带 re（旧索引里没有的交付照常收，已经有的见下面 known）——原来只比 offset，迁移后缩短检查失效，原地重写过的记录整份被当成补核漏收（12/16 Astra 复审第 2 条）
  const same = prev && stat.size >= prev.offset && stat.size >= (prev.re || 0) && (prev.ino === undefined || prev.ino === stat.ino);
  const st = same ? { ...prev } : { offset: 0, sid: path.basename(file, '.jsonl') };
  // 补核还没做完（带着 re）记录就被改写过（变短了、换了一个文件）：从头读，可读取位置对不上了，分不出哪几行旧版读过。交出去的都标 known：
  // 旧索引里已经有的交付编号同补核，只补 lk、不新收；没有的照常收。原来从头读就丢了补核限制，改短后留下来的旧交付把当时不在、后来才有的文件
  // 新收进来，手机能读原件（12/16 Astra 三轮复审第 1 条）。已知认不出的：旧版当时一件都没收到的交付，旧索引里没有它的编号
  const known = !same && !!prev && prev.re > 0;
  let pos = st.offset, offset = pos, pend = null;
  const re = st.re || 0;                                               // 补核重读（12/16，见 scanWorks）：这个位置以前写完的行，上一趟已经交出去过，交出去时标 replay
  // 手机只拿得到能证明是新交付的（12/16 方案甲，总管 4c 定；Astra 三轮复审第 3 条）。能证明 = 和上次扫描是同一个文件（dev + inode 都没变）、上次读到的位置前面没被改过
  // （tailFp 对得上）、这一趟不是旧索引补核（re），而且这条交付整条落在这份记录读到过的最远位置（hw）以后。截短以后又原地拷回完整备份：前面那段和截短后的一样，
  // 指纹对得上，可拷回来的旧交付落在 hw 以前。没扫过的记录（没有 prev）照常算新的。证明不了的交给 scanWorks 时标 nv，收进来的几项记 nv（本机照常看，worksView 给手机标 uv）。
  // 上一版记的读取状态没有 dev / fp：读不懂，同样当证明不了
  const hw = prev ? Math.max(prev.hw || 0, prev.offset || 0, prev.re || 0) : 0;
  let fresh = false;
  // 同一条消息跨在 re 两边（升级前读了前半，之后同一条又追加了几行）：re 以前的那段（was）标 replay 先交、只补核，以后的那段（text）照常交；
  // 两次用同一个 key，scanWorks 并进同一件作品。原来拼成一整段、按最后一行算，旧段里当时不在、后来才有的文件被新收进来，手机也能读（12/16 Astra 复审第 3 条）
  const flush = () => {
    if (pend) {
      const key = st.sid + ':' + pend.id, base = { sid: st.sid, ts: pend.ts };
      if (pend.was && pend.was.trim()) onWork(key, { ...base, text: pend.was, replay: true });
      const nv = !fresh || pend.old;
      if (pend.text.trim()) onWork(key, { ...base, text: pend.text, ...(known ? { known: true } : {}), ...(nv ? { nv: true } : {}) });
    }
    pend = null;
  };
  const fd = fs.openSync(file, 'r');
  try {
    fresh = !prev || (same && !prev.re && prev.dev === stat.dev && prev.ino === stat.ino && !!prev.fp && prev.fp === tailFp(fd, prev.offset));
    let carry = []; const buf = Buffer.allocUnsafe(chunkSize);
    for (;;) {
      const got = fs.readSync(fd, buf, 0, chunkSize, pos); if (got <= 0) break;
      const chunk = buf.subarray(0, got); let from = 0;
      for (;;) {
        const nl = chunk.indexOf(10, from);
        if (nl < 0) { carry.push(Buffer.from(chunk.subarray(from))); break; }
        let line = chunk.subarray(from, nl);
        if (carry.length) { carry.push(Buffer.from(line)); line = Buffer.concat(carry); carry = []; }
        const at = offset;                                             // 这一行从哪个字节开始（和 hw 比）
        offset += line.length + 1; from = nl + 1;                      // 没写完的半行下次再读
        if (!st.cwd && line.length < 200000) { const m = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(line.toString('utf8', 0, Math.min(line.length, 4000))); if (m) { try { st.cwd = JSON.parse('"' + m[1] + '"'); } catch {} } }
        const isTitle = line.includes(TITLE_MARK) || line.includes(NAME_MARK);
        if (!isTitle && !line.includes(MARK) && !line.includes(MARK2)) continue;
        let o; try { o = JSON.parse(line.toString('utf8')); } catch { continue; }
        if (o.type === 'custom-title' && typeof o.customTitle === 'string') { st.name = o.customTitle.slice(0, 80); continue; }
        if (o.type === 'agent-name' && typeof o.agentName === 'string') { st.name = o.agentName.slice(0, 80); continue; }
        if (o.type !== 'assistant' || o.isSidechain || !o.message || o.message.model === '<synthetic>' || !Array.isArray(o.message.content)) continue;
        const m = o.message; if (m.stop_reason !== 'end_turn' && m.stop_reason !== 'stop_sequence') continue;
        const text = m.content.filter((b) => b && b.type === 'text' && b.text).map((b) => b.text).join('\n\n');
        if (!text.trim()) continue;
        const id = m.id || o.uuid || String(offset);
        if (offset <= re) {                                            // 这一行在旧读取位置以前就写完了：归旧段
          if (pend && pend.id === id) pend.was = (pend.was || '') + '\n\n' + text;
          else { flush(); pend = { id, ts: Date.parse(o.timestamp) || stat.mtimeMs, text: '', was: text }; }
          continue;
        }
        if (pend && pend.id === id) pend.text += '\n\n' + text;
        else { flush(); pend = { id, ts: Date.parse(o.timestamp) || stat.mtimeMs, text }; }
        if (at < hw) pend.old = true;                                  // 这一段落在读到过的最远位置以前：不是新写的
      }
      pos += got;
    }
    st.fp = tailFp(fd, offset);                                        // 每趟按这次读到的位置重记（原地重写过的，下一趟从重写后的内容接着认）
  } finally { fs.closeSync(fd); }
  flush();
  st.size = stat.size; st.mtimeMs = stat.mtimeMs; st.offset = offset; st.ino = stat.ino; st.dev = stat.dev; st.hw = Math.max(hw, offset); delete st.re;   // 读到了结尾：补核这一趟做完了
  if (!st.first && st.first !== '') { const r = readFirst(file); if (r && r.final) st.first = r.text || ''; else if (r && r.text) st.firstTry = r.text; }
  return st;
}

// ── 缩略图和「留一份」────────────────────────────────────────────────
const FFMPEG = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find((p) => { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; } }) || null;
function sips(src, out, px) {
  const tmp = out + '.part.jpg';
  const r = spawnSync('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '72', '-Z', String(px), src, '--out', tmp], { stdio: 'ignore', timeout: 30000 });
  if (r.status === 0 && fs.existsSync(tmp)) { fs.renameSync(tmp, out); return true; }
  try { fs.rmSync(tmp, { force: true }); } catch {} return false;
}
function frame(src, out, px) {
  if (!FFMPEG) return false;
  const tmp = out + '.part.jpg';
  for (const ss of ['0.5', null]) {                                       // 短于半秒的视频 -ss 0.5 取不到帧：再从头取一次
    const r = spawnSync(FFMPEG, ['-nostdin', '-loglevel', 'error', '-y', ...(ss ? ['-ss', ss] : []), '-i', src, '-frames:v', '1', '-vf', `scale='min(${px},iw)':-2`, '-q:v', '5', tmp], { stdio: 'ignore', timeout: 30000 });
    if (r.status === 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 0) { fs.renameSync(tmp, out); return true; }
  }
  try { fs.rmSync(tmp, { force: true }); } catch {} return false;
}
// 一项作品的缩略图（图：sips；视频：ffmpeg 取一帧；SVG 和网页不出）。已经有了就不再做。回 true = 有缩略图
export function ensureThumb(it, dir) {
  const out = path.join(dir, thumbName(it.id));
  if (fs.existsSync(out)) return true;
  if (it.k === 'image' && !/\.svg$/i.test(it.p)) return sips(it.p, out, THUMB_PX);
  if (it.k === 'video') return frame(it.p, out, THUMB_PX);
  return false;
}
// 留一份：只给会被清掉的位置的作品，放在 keep/<id>/<原名>（一个文件一个文件夹）。room(字节数) 回 true = 放得下（放不下时它先腾掉更老的）。
// 回 { rel: 'id/原名', bytes }；bytes 为 0 = 已经有了（同一个文件在两次交付里都写到，身份相同、共用一份）
export const keepRel = (it, raw) => it.id + '/' + (raw ? it.n : it.n.replace(/\.[^.]*$/, '') + '.jpg');
export function keepCopy(it, dir, room) {
  if (!volatile(it.p)) return null;
  const raw = it.sz <= (KEEP_RAW_MAX[it.k] || 0);
  if (!raw && (it.k !== 'image' || /\.svg$/i.test(it.p))) return null;     // 大视频、大网页不留（只剩缩略图）
  const rel = keepRel(it, raw), out = path.join(dir, rel), sub = path.dirname(out);
  if (fs.existsSync(out)) return { rel, bytes: 0 };
  const drop = () => { try { fs.rmSync(sub, { recursive: true, force: true }); } catch {} };
  try { fs.mkdirSync(sub, { recursive: true }); } catch { return null; }
  if (raw) {
    if (!room(it.sz)) { drop(); return null; }
    try { fs.copyFileSync(it.p, out + '.part'); fs.renameSync(out + '.part', out); return { rel, bytes: it.sz }; } catch { drop(); return null; }
  }
  if (!sips(it.p, out, BIG_PX)) { drop(); return null; }
  const b = fs.statSync(out).size; if (!room(b)) { drop(); return null; }
  return { rel, bytes: b };
}

// ── 叠起来（12/24）────────────────────────────────────────────────────
// 每件作品记 sk = 这一摞里最早收的那件的 id；自己一张的 sk 就是自己。认法（判过一次不再改，别的机器、下一趟看到的都是同一摞）：
//   同一个路径（文件改过几次，画面没有大变）→ 一摞；同一个文件夹里只差版本号的网页（v1.html、v2.html）→ 一摞；
//   图：形状一样，画面几乎一模一样（SAME）→ 一摞；拍的是同一屏（名字去掉编号、中英、深浅、改前改后以后一样）而且画面像（ALIKE）→ 一摞。
//   视频只取了开头一帧，不同的片子开头常常一样：光画面一样不算，还要字节数一样；或者走「同一屏」那条。
// 门槛是按样本缩略图配对看出来的
export const STACK_V = 1, SIG_PX = 32;
const SIG_BYTES = SIG_PX * SIG_PX * 3, SAME = 0.25, SAME_MAX = 12, ALIKE = 6, ALIKE_FAR = 2.5;   // 平均每个像素每个通道差多少（0–255）；SAME_MAX：差得最多的那一点
export const shotKey = (n) => String(n || '').replace(/\.[^.]*$/, '').normalize('NFC').toLowerCase()
  .replace(/改前|改后|上一版|这次的?|新版|旧版|简体中文|中文|英文|深色|浅色|(?<![a-z])(before|after|english|chinese|dark|light|en|zh|cn)(?![a-z])/g, ' ')
  .replace(/(?<![a-z])v\d+(\.\d+)*(?![a-z])/g, ' ').replace(/\d{3,4}x\d{3,4}/g, ' ').replace(/^[\s\d_.-]*\d[a-z]?(?=[\s_.-])/, ' ').replace(/[\s_.·，、（）()-]+/g, ' ').trim();
// 离作品最近的「这批东西」的文件夹：Projects/app-sandbox/demo-01/gallery/x.png → …/demo-01。两张图名字一样但不在同一批里，要更像才算
const batchOf = (p) => { const a = path.dirname(p).split('/'); const i = a.lastIndexOf('Projects'); return i >= 0 ? a.slice(0, i + 3).join('/') : a.slice(0, 6).join('/'); };
function jpegShape(file) {                                               // 缩略图的宽高比（JPEG 头里读），读不出回 0
  const b = fs.readFileSync(file); let i = 2;
  while (i + 9 < b.length) { if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1]; if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) { const h = b.readUInt16BE(i + 5), w = b.readUInt16BE(i + 7); return h ? w / h : 0; } i += 2 + b.readUInt16BE(i + 2); }
  return 0;
}
function bmpSig(file) {                                                  // sips 出的 32×32 BMP → 3072 个字节；别的样子一律不认
  const b = fs.readFileSync(file); if (b.toString('latin1', 0, 2) !== 'BM') return null;
  const off = b.readUInt32LE(10), w = b.readInt32LE(18), h = Math.abs(b.readInt32LE(22)), bpp = b.readUInt16LE(28) / 8;
  if (w !== SIG_PX || h !== SIG_PX || (bpp !== 3 && bpp !== 4)) return null;
  const row = Math.ceil(w * bpp / 4) * 4, out = Buffer.alloc(SIG_BYTES); if (b.length < off + row * h) return null;
  for (let y = 0, k = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) out[k++] = b[off + y * row + x * bpp + c];
  return out;
}
export function sigDiff(a, b, limit) {                                    // [平均差, 最大差]；平均差超过 limit 就提前收手回 null
  let s = 0, mx = 0; const stop = limit * SIG_BYTES;
  for (let i = 0; i < SIG_BYTES; i++) { const d = a[i] > b[i] ? a[i] - b[i] : b[i] - a[i]; s += d; if (d > mx) mx = d; if ((i & 255) === 255 && s > stop) return null; }
  return s > stop ? null : [s / SIG_BYTES, mx];
}
export function alike(a, b) {                                             // a、b：{ k, sz, key, batch, shape, sig }
  if (a.k !== b.k || !a.sig || !b.sig || !a.shape || !b.shape || Math.abs(a.shape / b.shape - 1) > 0.02) return false;
  const named = a.key.length > 1 && a.key === b.key, d = sigDiff(a.sig, b.sig, named ? (a.batch === b.batch ? ALIKE : ALIKE_FAR) : SAME);
  if (!d) return false;
  return named || (d[1] <= SAME_MAX && (a.k !== 'video' || a.sz === b.sz));
}
// 小样存 works/sigs.bin（一条 = id 的 10 个字节 + 3072 字节）：重启、下一趟不用重做；坏了、半条的丢掉重做
const REC = 10 + SIG_BYTES;
function loadSigs(file) { const m = new Map(); let b; try { b = fs.readFileSync(file); } catch { return m; } for (let i = 0; i + REC <= b.length; i += REC) m.set(b.toString('hex', i, i + 10), b.subarray(i + 10, i + REC)); return m; }
function saveSigs(file, m) { const tmp = file + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, Buffer.concat([...m].map(([id, s]) => Buffer.concat([Buffer.from(id, 'hex'), s]))), { mode: 0o600 }); fs.renameSync(tmp, file); }
export function makeSigs(ids, tdir, sigs) {                               // 一次给 sips 200 张；某一张坏了只少它自己
  let made = 0;
  if (ids.length) for (const d of fs.readdirSync(tdir)) if (d.startsWith('.sig-')) fs.rmSync(path.join(tdir, d), { recursive: true, force: true });   // 上一趟半路被杀留下的
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200), tmp = fs.mkdtempSync(path.join(tdir, '.sig-'));
    try {
      spawnSync('/usr/bin/sips', ['-z', String(SIG_PX), String(SIG_PX), '-s', 'format', 'bmp', ...part.map((id) => path.join(tdir, thumbName(id))), '--out', tmp], { stdio: 'ignore', timeout: 60000 });
      for (const id of part) { let s = null; try { s = bmpSig(path.join(tmp, id + '.bmp')); } catch {} if (s) { sigs.set(id, s); made++; } }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  return made;
}
// 给还没认过的作品认摞。旧的先认；一摞只拿最早那件和最近那件去比（不拿中间的一件带一件连下去，免得越连越远）
export function stackAll(c, out, { log = () => {} } = {}) {
  const tdir = path.join(out, 'thumbs'), sf = path.join(out, 'sigs.bin');
  if (c.skv !== STACK_V) { for (const w of Object.values(c.works)) for (const it of w.media) delete it.sk; c.skv = STACK_V; }
  const byId = new Map();                                                 // 同一件在好几次交付里：最早那次算它的时间
  for (const w of Object.values(c.works)) for (const it of w.media) { if (it.k !== 'page' && it.th === undefined) continue; const x = byId.get(it.id) || { it, ts: w.ts, all: [] }; x.ts = Math.min(x.ts, w.ts); x.all.push(it); byId.set(it.id, x); }
  const list = [...byId.values()].sort((a, b) => a.ts - b.ts || (a.it.id < b.it.id ? -1 : 1));
  for (const x of list) { x.sk = (x.all.find((it) => it.sk) || {}).sk; if (x.sk) for (const it of x.all) it.sk = x.sk; }
  const todo = list.filter((x) => !x.sk); if (!todo.length) return 0;
  const sigs = loadSigs(sf), need = list.filter((x) => x.it.th === 1 && !sigs.has(x.it.id) && fs.existsSync(path.join(tdir, thumbName(x.it.id)))).map((x) => x.it.id);
  const gone = [...sigs.keys()].filter((id) => !byId.has(id)); for (const id of gone) sigs.delete(id);
  if (makeSigs(need, tdir, sigs) || gone.length) saveSigs(sf, sigs);
  const heads = new Map(), byPath = new Map(), byPage = new Map();        // sk → { first, last }
  const feat = (x) => { const it = x.it; let shape = 0; if (it.th === 1) try { shape = jpegShape(path.join(tdir, thumbName(it.id))); } catch {} return { k: it.k, sz: it.sz, key: shotKey(it.n), batch: batchOf(it.p), shape, sig: sigs.get(it.id) || null }; };
  const pageKey = (it) => path.dirname(it.p) + '\0' + shotKey(it.n.replace(/^v?\d+(\.\d+)*(?=\.[^.]*$)/i, ''));
  const put = (x, sk) => { const f = feat(x), h = heads.get(sk); if (h) { h.last = f; if (f.sig) h.pic = f.sig; } else heads.set(sk, { first: f, last: f, pic: f.sig }); byPath.set(x.it.p, sk); if (x.it.k === 'page' && /(^|[^a-z])v\d+/i.test(x.it.n) && !byPage.has(pageKey(x.it))) byPage.set(pageKey(x.it), sk); return f; };
  for (const x of list) if (x.sk) put(x, x.sk);
  // 同一个文件改过几次 → 一摞；可是图换成了明显不同的画面就各自一格：旧的那张常常只剩缩略图，叠进去就再也看不到了（12/24 审）
  const samePic = (x, sk) => { if (!sk || x.it.k === 'page') return sk; const a = sigs.get(x.it.id), h = heads.get(sk); return !a || !h.pic || sigDiff(a, h.pic, ALIKE) ? sk : null; };
  let joined = 0;
  for (const x of todo) {
    let sk = samePic(x, byPath.get(x.it.p)) || (x.it.k === 'page' && /(^|[^a-z])v\d+/i.test(x.it.n) ? byPage.get(pageKey(x.it)) : null);
    if (!sk && x.it.k !== 'page') { const f = feat(x); if (f.sig) for (const [k, h] of heads) if (alike(f, h.last) || alike(f, h.first)) { sk = k; break; } }
    if (sk) joined++; else sk = x.it.id;
    for (const it of x.all) it.sk = sk; put(x, sk);
  }
  log(`stacks +${todo.length} joined ${joined}`);
  return joined;
}

// 记忆插件（claude-mem）的记录员会话：后台把别的窗口的输出压短，回话里复述的路径不是谁的交付。12/28 真数据：631 个「任务」里 371 个是它，多出 250 件、还把投票带歪。
// 新的不再读；索引里已经收了的不显示（不删：换回旧版照样能用）
const NOTES_DIR = /--claude-mem(-|$)/, NOTES_CWD = /(^|\/)\.claude-mem(\/|$)/;
export const isNotes = (st) => !!st && NOTES_CWD.test(st.cwd || '');

function walk(dir, out, depth = 0) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 1 && e.name !== 'subagents' && !NOTES_DIR.test(e.name)) walk(p, out, depth + 1); }   // 只读每个项目目录下的会话记录本身（子 agent 的记录在 <sid>/subagents/，不算交付）
    else if (e.isFile() && e.name.endsWith('.jsonl') && depth === 1) out.push(p);
  }
  return out;
}

// 手机不给看的那几项：交付里写的那一级是链接（lk 1）、旧索引没核过（没有 lk）、证明不了是新交付的（nv）。和 server.mjs 的 remoteNo 是同一条（那边看给界面的 ln / uv）。
// 给手机的那份里，任务归属、归类、投票都只认能看的；原来几处各写各的，漏了 nv，它在哪个项目的文件夹从别的作品的归类里看得出来（12/28 Codex 审 2）
const phoneHid = (it) => it.lk !== 0 || !!it.nv;

// ── 扫一遍 ─────────────────────────────────────────────────────────────
// root：~/.claude/projects；out：<数据目录>/works（index.json、thumbs/、keep/）。budgetMs：这一趟最多做多久缩略图（做不完的下次接着做）。
// keepBudget：留一份的总量上限（只读服务给 0：不往系统临时目录拷大东西）；chunk：一次读多少字节（测试拿小的验跨块拼行）
export function scanWorks({ root, out, home, now = Date.now(), budgetMs = 120000, flushMs = 8000, thumbs = true, keepBudget = KEEP_BUDGET, chunk = CHUNK, log = () => {} }) {
  const idx = path.join(out, 'index.json'), tdir = path.join(out, 'thumbs'), kdir = path.join(out, 'keep');
  fs.mkdirSync(tdir, { recursive: true }); fs.mkdirSync(kdir, { recursive: true });
  const c = loadWorks(idx); const t0 = Date.now(); const cut = now - HORIZON_DAYS * 86400000;
  // 旧索引（12/16 以前收的，没有 lk）：每份记录从头重读一次，把读过的那段标成 re——这段里的交付只补核 lk、不新收（scanFile 标 replay）；
  // 半路被杀也不要紧：没读完的那几份还带着 re，下一趟接着读。记录已经不在的，那几项一直没有 lk，手机不给原件（server.mjs workFile）。
  // 升级前（或补核读到它之前）记录被原地改短的：scanFile 拿 re 当旧读取位置照样认出变短，从头读、清掉 re；这一遍旧索引里已经有的交付编号只补核（known）
  if (c.lk !== 1) { for (const [f, s] of Object.entries(c.files)) if (s && s.offset > 0) c.files[f] = { ...s, size: -1, offset: 0, re: Math.max(s.offset, s.re || 0) }; c.lk = 1; }
  const homeReal = (() => { try { return canon(home); } catch { return home; } })(); const hids = homeIds(homeReal);
  const list = [];
  for (const p of walk(root, [])) { try { const s = fs.statSync(p); if (s.mtimeMs >= cut || c.files[p]) list.push({ p, m: s.mtimeMs }); } catch {} }
  list.sort((a, b) => b.m - a.m);                                       // 新的先读
  let done = 0, last = Date.now(), added = 0, errors = 0;
  c.scan = { total: list.length, done: 0, startedAt: t0 };
  for (const f of list) {
    try {
      const nx = scanFile(f.p, c.files[f.p], (key, w) => {
        // 记过的交付不重认：已经收的那几项原样留着（文件后来被改，作品里还是当时那份）；只补上次没收到的路径。
        // 两种情况会再来同一个 key：记录被重写、从头再读；一条消息分几行写，上一趟正好读到一半（后半段的图补进来）
        const old = c.works[key], seen = new Set(old ? old.media.map((it) => it.p) : []), media = old ? old.media : [];
        for (const raw of pathsOf(w.text)) for (const it of mediaOf(raw, { home, homeReal, hids })) {
          // 写到过的再写一次、补核重读：有一次是直接写的（lk 0）就算直接写的；旧索引收的（没有 lk）在这里补上
          if (seen.has(it.p)) { const was = media.find((x) => x.p === it.p), hid = !was || phoneHid(was); if (was && was.lk !== 0 && it.lk === 0) was.lk = 0; else if (was && was.lk === undefined) was.lk = it.lk; if (was && was.lk === 1 && was.wn === undefined) was.wn = it.wn; if (w.nv && hid && was && was.lk === 0) was.nv = 1; continue; }   // 补核补上 lk 1 的，写出来的名字一起补
          if (media.length >= PER_WORK || w.replay) continue;             // 补核重读到的老交付：只补核，不新收（作品列表不因为补核变样）
          if (w.known && old) continue;                                   // 补核没做完记录就被改写过、旧索引里已经有这个交付编号（scanFile 标 known）：同补核，不新收
          // 证明不了是新交付的（scanFile 标 nv，12/16 方案甲）：照常收、本机照常看，这一项记 nv，手机不给原件和缩略图。已经在里面的项：手机原来能看的照旧，
          // 原来不能看的（链接、旧索引没核过、nv）不因为这一趟把 lk 补成 0 就放开（上面 hid）
          if (w.nv) it.nv = 1;
          seen.add(it.p); media.push(it);
        }
        if (old) { if (!old.head) old.head = headOf(w.text); return; }
        if (!media.length) return;
        c.works[key] = { sid: w.sid, ts: w.ts, head: headOf(w.text), media }; added++;
      }, chunk);
      if (nx) { if (c.files[f.p] && c.files[f.p].first && !nx.first) nx.first = c.files[f.p].first; c.files[f.p] = nx; }
    } catch (e) { errors++; log(`skip ${f.p}: ${String(e && e.message).slice(0, 80)}`); }
    done++;
    if (Date.now() - last > flushMs) { c.scan.done = done; saveWorks(idx, c); last = Date.now(); log(`scan ${done}/${list.length}`); }
  }

  // 留的那份：账每趟按盘上实际的重算（上一趟中途被杀、两份并发、索引坏了重来，都不会让账少记）。
  // 索引里没人指着的、作品已经出了 120 天的，删掉；还要的按作品新旧排好，放不下新的时先腾最老的
  const want = new Map();                                                // 'id/原名' → { its, ts }
  for (const w of Object.values(c.works)) for (const it of w.media) if (it.kp) { const x = want.get(it.kp) || { its: [], ts: 0 }; x.its.push(it); x.ts = Math.max(x.ts, w.ts); want.set(it.kp, x); }
  let keepBytes = 0, evicted = 0; const ledger = [];
  let kents = []; try { kents = fs.readdirSync(kdir, { withFileTypes: true }); } catch {}
  for (const e of kents) {
    const d = path.join(kdir, e.name);
    if (!e.isDirectory()) { try { fs.rmSync(d, { force: true }); } catch {} continue; }   // 不是一个文件一个文件夹的（半截的、旧样子的）：删
    let fl = []; try { fl = fs.readdirSync(d); } catch {}
    for (const f of fl) {
      const rel = e.name + '/' + f, x = want.get(rel);
      if (!x || !(x.ts >= cut)) { try { fs.rmSync(path.join(d, f), { force: true }); } catch {} if (x) { for (const it of x.its) it.kp = 0; evicted++; } continue; }
      let b = 0; try { b = fs.statSync(path.join(d, f)).size; } catch { continue; }
      keepBytes += b; ledger.push({ rel, x, b });
    }
    try { fs.rmdirSync(d); } catch {}                                     // 空了的文件夹顺手删（不空会失败，正好）
  }
  for (const [rel, x] of want) if (!fs.existsSync(path.join(kdir, rel))) for (const it of x.its) delete it.kp;   // 留的那份被人删了：当没留过，原件还在就下面重新留
  ledger.sort((a, b) => a.x.ts - b.x.ts);                                 // 最老的在前
  const room = (need, ts) => {
    if (keepBytes + need <= keepBudget) return true;
    let can = 0; for (const o of ledger) { if (o.x.ts >= ts) break; can += o.b; }
    if (keepBytes - can + need > keepBudget) return false;                // 比它老的全腾掉也放不下：一个都不腾（不白删）
    while (keepBytes + need > keepBudget && ledger.length && ledger[0].x.ts < ts) {
      const o = ledger.shift(); try { fs.rmSync(path.join(kdir, path.dirname(o.rel)), { recursive: true, force: true }); } catch {}
      for (const it of o.x.its) it.kp = 0; keepBytes -= o.b; evicted++;
    }
    return keepBytes + need <= keepBudget;
  };

  // 缩略图和留一份：新的交付先做；这一趟做到 budgetMs 为止，没做完的 pending 留给下一趟
  let made = 0, kept = 0, pending = 0;
  if (thumbs) {
    const t1 = Date.now();
    const ws = Object.values(c.works).sort((a, b) => b.ts - a.ts);
    for (const w of ws) for (const it of w.media) {
      if (it.th !== undefined && (it.kp !== undefined || !volatile(it.p))) continue;
      if (Date.now() - t1 >= budgetMs) { pending++; continue; }
      let alive = false; try { const s = fs.statSync(it.p); alive = s.size === it.sz && Math.floor(s.mtimeMs) === it.mt; } catch {}
      if (it.th === undefined) { it.th = alive && ensureThumb(it, tdir) ? 1 : 0; if (it.th) made++; }
      if (it.kp === undefined && volatile(it.p)) {
        const k = alive && w.ts >= cut && keepBudget > 0 ? keepCopy(it, kdir, (b) => room(b, w.ts)) : null;   // 上限 0（只读服务）：连转图都不转
        it.kp = k ? k.rel : 0;
        if (k && k.bytes) { keepBytes += k.bytes; kept++; const e = { rel: k.rel, x: { its: [it], ts: w.ts }, b: k.bytes }; const i = ledger.findIndex((o) => o.x.ts > w.ts); if (i < 0) ledger.push(e); else ledger.splice(i, 0, e); }
        else if (k) { const o = ledger.find((o) => o.rel === k.rel); if (o) { o.x.its.push(it); if (w.ts > o.x.ts) { o.x.ts = w.ts; ledger.sort((a, b) => a.x.ts - b.x.ts); } } }   // 同一个文件又被更新的交付提到：按更新的那次排队
      }
      if (Date.now() - last > flushMs) { c.keepBytes = keepBytes; saveWorks(idx, c); last = Date.now(); log(`thumbs ${made} kept ${kept}`); }   // 做缩略图这段也隔一会儿落一次盘：被杀了不白做
    }
  }
  c.keepBytes = keepBytes; if (thumbs) saveWorks(idx, c);   // 认摞要叫 sips：先把收到的存下，卡住被杀也不丢
  c.scan = null; c.scannedAt = Date.now(); c.scannedMs = Date.now() - t0; c.errors = errors; c.pending = pending;
  if (thumbs) { try { stackAll(c, out, { log }); } catch (e) { log(`stack failed: ${String(e && e.message).slice(0, 80)}`); } }   // 认摞出错不连累整理：没有 sk 的各自一格
  saveWorks(idx, c);   // 先落一次「整理完了」：下面逐个核原件要碰 /Volumes，万一卡住被看门狗杀掉，前面做的照样算数（o 留上一趟的）

  // 原件现在怎样（o）：1 = 还在且没变，2 = 还在但改过，0 = 没了。界面按它挑能看的那份，不自己 stat
  for (const w of Object.values(c.works)) {
    if (!(w.ts >= cut)) continue;
    for (const it of w.media) {
      let o = 0; try { const s = fs.statSync(it.p); o = s.size === it.sz && Math.floor(s.mtimeMs) === it.mt ? 1 : 2; } catch {}
      it.o = o;
    }
  }
  c.scannedAt = Date.now(); c.scannedMs = Date.now() - t0;
  saveWorks(idx, c);
  return { files: list.length, added, works: Object.keys(c.works).length, made, kept, evicted, pending, keepBytes, errors, ms: Date.now() - t0 };
}

// config 的 works：main = 几个大项目的 key，要在项目表里；also = { key: [文件夹名…] }，名字看不出归属的文件夹归哪个大项目（可不写）。写错只关这一项（回 error，照旧一个窗口一个项目）
export function parseWorksConf(v, list = rules().list) {
  if (v === undefined) return { main: null, also: null };
  const m = v && typeof v === 'object' ? v.main : null;
  if (!Array.isArray(m) || !m.length || m.length > 8 || new Set(m).size !== m.length || !m.every((k) => list.some((p) => p.key === k))) return { main: null, also: null, error: 'main 要是项目表里的 key，1–8 个、不重复' };
  const also = new Map();
  if (v.also !== undefined) {
    if (!v.also || typeof v.also !== 'object' || Array.isArray(v.also)) return { main: null, also: null, error: 'also 要写成 { key: [文件夹名] }' };
    for (const [k, fs2] of Object.entries(v.also)) {
      if (!m.includes(k) || !Array.isArray(fs2) || !fs2.every((f) => typeof f === 'string' && f && !f.includes('/') && !also.has(f) && also.set(f, k))) return { main: null, also: null, error: 'also 的 key 要在 main 里，文件夹名是不带 / 的字、不重复' };
    }
  }
  return { main: [...m], also };
}
// ── 归到几个大项目（12/24）────────────────────────────────────────────
// 原来一个窗口一个项目、没登记的文件夹自成一组：真数据上摊出 39 组，同一个项目的东西散在好几组里（总管窗口交的图会散到别的组）。
// 现在一件一件认：路径里从外往里第一个认得出的文件夹（或文件名）说了算；认得出是别的项目的、桌面上他自己的截屏录屏 → 其他；
// 没登记的文件夹看它里面的东西多半是哪个大项目的窗口交的；临时目录这种看不出来的，跟着交它的那个窗口走，再不行看交付那句话。
// 这两种里的网页先看标题：标题里写着哪个大项目就归它。写着别的项目的不管（「转谱考试成绩」是 FretFlow 的，不是学习的，12/28 审）。
export function groupOfPath(p, main, also = null) {                                    // 回 大项目的 key、'other'、{ folder } 或 null（路径上看不出来）
  const R = rules(), segs = String(p || '').split('/').filter(Boolean), isMain = (k) => main.includes(k);
  const base = segs.pop() || '';
  const start = segs[2] === 'Library' && segs[3] === 'Application Support' ? segs.length   // App 的数据目录：文件夹名说的是哪个 App 存的，不是画的什么（他传给窗口的图都在 cc-board/uploads 里）
    : segs[0] === 'Users' ? 2 : segs[0] === 'Volumes' ? 2 : segs[0] === 'private' || segs[0] === 'tmp' || segs[0] === 'var' ? segs.length : 0;
  for (let i = start; i < segs.length; i++) {
    const s = segs[i]; if (/^(Projects|Desktop|Documents|Downloads|shared|Library)$/.test(s)) continue;
    const roots2 = ['Projects/' + s, 'Projects/shared/' + s, segs.slice(Math.max(start, i - 1), i + 1).join('/')];
    if (roots2.some((r) => R.neutral.test(r))) continue;
    const hit = R.list.find((x) => x.dir && roots2.some((r) => x.dir.test(r))) || R.list.find((x) => x.word && x.word.test(s));
    if (hit) return isMain(hit.key) ? hit.key : 'other';
  }
  const named = R.list.find((x) => x.word && x.word.test(base)); if (named) return isMain(named.key) ? named.key : 'other';
  if (also) for (let i = start; i < segs.length; i++) if (also.has(segs[i])) return also.get(segs[i]);
  if (segs[2] === 'Desktop' && segs[0] === 'Users') return 'other';                    // 桌面上的（多半是截屏）
  const r = [...roots(p)][0]; if (r && !R.neutral.test(r)) { const o = projectOfRoot(r); if (o) return !o.key.startsWith('dir:') ? (isMain(o.key) ? o.key : 'other') : { folder: o.key }; }   // 登记过的项目（临时目录里拷出来的一份 …/Projects/alpha/…）直接归，不投票
  return null;
}
// works：[{ sid, head, media: [{ p, ti, hid }] }]（ti 网页标题：路径上看不出来的网页先看它）；taskOf(sid) → 那个窗口自己的项目 key。回每件的类，和 works、media 同样的顺序。hid（链接指去的、没核过的）另给一份不看路径的 r：手机那份用它，不带出目标在哪
// phone：给手机的那份。不给看的那几项（hid）当成什么都不知道，taskOf 也由调用的一方换成只看能看的那几项认出来的项目：同一个窗口里能看的那几件也不能带出链接指去哪个项目（12/24 审）
const VOTE_MIN = 3;                                                       // 一两件说明不了一个文件夹是哪个项目的（12/28：一张驾照照片因为交它的窗口常改总控台，进了「总控台」）。数的是不同的文件：一张图被三个窗口各交一次还是一件
export function groupsOf(works, main, taskOf, also = null, phone = false) {
  const R = rules(), isMain = (k) => main.includes(k);
  const raw = works.map((w) => w.media.map((it) => (phone && it.hid ? null : groupOfPath(it.p, main, also))));
  const vote = new Map(), files = new Map();                              // 没登记的文件夹 → 各类几票（一个窗口交一个文件算一票，交几次都是一票）；→ 里面几个不同的文件
  const seen = new Set();
  works.forEach((w, i) => w.media.forEach((it, j) => { const g = raw[i][j]; if (!g || !g.folder || it.hid || seen.has(it.p + '\0' + w.sid)) return; seen.add(it.p + '\0' + w.sid); const v = vote.get(g.folder) || new Map(); vote.set(g.folder, v); const t = taskOf(w.sid), k = isMain(t) ? t : 'other'; v.set(k, (v.get(k) || 0) + 1); files.set(g.folder, (files.get(g.folder) || new Set()).add(it.p)); }));
  const folder = (f) => { const v = vote.get(f); if (!v || files.get(f).size < VOTE_MIN) return 'other'; let n = 0; for (const x of v.values()) n += x; for (const [k, x] of v) if (k !== 'other' && x / n >= 0.6) return k; return 'other'; };
  return works.map((w, i) => {
    const t = taskOf(w.sid); let loose = isMain(t) ? t : null;
    if (!loose) { const h = R.list.find((x) => x.word && x.word.test(w.head || '')); loose = h && isMain(h.key) ? h.key : 'other'; }
    return w.media.map((it, j) => { const g = raw[i][j], ti = (g === null || g.folder) && it.ti && !(phone && it.hid) ? R.list.find((x) => isMain(x.key) && x.word && x.word.test(it.ti)) : null; return ti ? ti.key : g === null ? loose : g.folder ? folder(g.folder) : g; });
  });
}

// ── 给界面的样子 ───────────────────────────────────────────────────────
// who(sid, fileState, paths) → { title, name, project: { key, name }, live }：server.mjs 按墙上 / 归档里的会话给，认项目时把这个任务收进来的作品路径也当证据；
// 都没有的用记录里的第一句和名字。每项作品带：现在能看哪一份（v）、缩略图有没有（t）。v：原件没变就是原件；原件改过或没了、有留的那份就看留的（kept，是交付时那份）；
// 改过又没留的看现在的原件（ch：已经不是交付时那份了）；没了又没留的是 null。不碰文件系统（原件的状况 o 和留的那份 kp 由扫描核好），所以在服务主线程上调也不会被网络盘卡住
// main（config 的 works.main，几个大项目的 key）：有它时回 groups（大项目按写的顺序 + 其他），每件带 g，任务的项目也换成这几类里的一个（它交的东西多半是哪类）；没有就照旧一个窗口一个项目。
// 每件的 s = 这一摞的号（和自己的 id 一样时不写）
export function worksView(c, { out, who = () => ({}), days = 120, now = Date.now(), main = null, also = null }) {
  const cut = now - days * 86400000, kdir = path.join(out, 'keep');
  const fileOf = new Map(); for (const st of Object.values(c.files)) if (st && st.sid) fileOf.set(st.sid, st);
  const per = new Map(), works = [];
  for (const [key, w] of Object.entries(c.works)) {
    if (!(w.ts >= cut) || isNotes(fileOf.get(w.sid))) continue;
    const media = w.media.map((it) => {
      const o = it.o === undefined ? 1 : it.o;                            // 还没核过的（刚收进来那一趟）当它在
      let v = null, kept = false, ch = false;
      if (o === 1) v = it.p;
      else if (it.kp) { v = path.join(kdir, it.kp); kept = true; }
      else if (o === 2) { v = it.p; ch = true; }
      return { id: it.id, k: it.k, n: it.n, ...(it.ti ? { ti: it.ti } : {}), ...(it.lk === 1 ? { ln: true, ...(it.wn !== undefined ? { wn: it.wn } : {}) } : it.lk === undefined ? { uv: true } : {}), ...(it.nv ? { uv: true } : {}), v, t: it.th === 1, ...(it.sk && it.sk !== it.id ? { s: it.sk } : {}), ...(kept ? { kept: true } : {}), ...(ch ? { ch: true } : {}) };
    });
    works.push({ key, sid: w.sid, ts: w.ts, head: w.head, media });
    const t = per.get(w.sid) || { last: 0, n: 0, works: 0, paths: [], shown: [], hid: false }; per.set(w.sid, t);
    t.last = Math.max(t.last, w.ts); t.n += media.length; t.works++;
    for (const it of w.media) { if (t.paths.length < 200) t.paths.push(it.p); if (phoneHid(it)) t.hid = true; else if (t.shown.length < 200) t.shown.push(it.p); }
  }
  const tasks = [...per].map(([sid, t]) => {
    const st = fileOf.get(sid) || {}; let x = {}; try { x = who(sid, st, t.paths) || {}; } catch {}
    // 给手机那份的项目（rproject，server.mjs worksRemote 换上）：ln、uv（含 nv）那几项的 p 是链接指去的目标（旧索引的是当时解析到的那份），拿它认项目，
    // 项目名会带出目标的文件名或项目文件夹名（12/16 Astra 三轮复审第 3 条）。有这种项的任务只拿手机能看的那几项再认一次；本机照旧用全部
    let rp = null; if (t.hid) { let y = {}; try { y = who(sid, st, t.shown) || {}; } catch {} rp = y.project || { key: 'other', name: '其他' }; }
    return { sid, title: x.title || st.first || st.firstTry || st.name || sid.slice(0, 8), name: x.name || st.name || '', project: x.project || { key: 'other', name: '其他' }, ...(rp ? { rproject: rp } : {}), live: !!x.live, last: t.last, n: t.n, works: t.works };
  });
  let groups = null;
  if (main && main.length) {
    const own = new Map(tasks.map((t) => [t.sid, t.project.key]));
    const src = works.map((w) => ({ sid: w.sid, head: w.head, media: c.works[w.key].media.map((it) => ({ p: it.p, ti: it.ti, hid: phoneHid(it) })) }));
    const got = groupsOf(src, main, (sid) => own.get(sid), also);
    const rown = new Map(tasks.map((t) => [t.sid, (t.rproject || t.project).key])), rgot = src.some((w) => w.media.some((it) => it.hid)) ? groupsOf(src, main, (sid) => rown.get(sid), also, true) : got;
    const name = new Map(rules().list.map((p) => [p.key, p.name])), proj = (k) => (k === 'other' ? { ...OTHER } : { key: k, name: name.get(k) || k });
    const tally = new Map();                                              // sid → { g: 各类几件, r: 手机那份 }
    works.forEach((w, i) => w.media.forEach((m, j) => { const g = got[i][j], r = rgot[i][j]; m.g = g; if (r !== g) m.rg = r; const t = tally.get(w.sid) || { g: new Map(), r: new Map() }; tally.set(w.sid, t); t.g.set(g, (t.g.get(g) || 0) + 1); if (!src[i].media[j].hid) t.r.set(r, (t.r.get(r) || 0) + 1); }));   // 手机那份只数能看的：不给看的一律写「其他」，跟着数会把任务也拖成「其他」（12/28 二轮审 2）
    const top = (m, t, own) => [...m].sort((a, b) => b[1] - a[1] || (b[0] === own.get(t.sid)) - (a[0] === own.get(t.sid)) || main.indexOf(a[0]) - main.indexOf(b[0]))[0][0];
    for (const t of tasks) { const x = tally.get(t.sid); t.project = proj(top(x.g, t, own)); const rp = proj(x.r.size ? top(x.r, t, rown) : 'other'); if (t.rproject || rp.key !== t.project.key) t.rproject = rp; }
    groups = [...main, 'other'].map(proj);
  }
  works.sort((a, b) => b.ts - a.ts);
  return { ...(groups ? { groups } : {}), tasks: tasks.sort((a, b) => b.last - a.last), works, scannedAt: c.scannedAt || 0, pending: c.pending || 0, scanning: c.scan || null };
}

// 同一个输出目录同一时间只跑一个：服务重启（./build.sh update 只杀服务）时上一个子进程可能还在跑，新服务 90 秒后又起一个，两个一起写同一份索引。
// 锁文件里是 pid；那个 pid 还活着、命令行里有 works.mjs 才算有人在跑（pid 被别的程序重用了不算）
export function takeLock(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try { fs.writeFileSync(file, String(process.pid), { flag: 'wx' }); return { ok: true }; }
  catch (e) { if (e.code !== 'EEXIST') throw e; }
  let pid = 0, age = Infinity; try { pid = Number(fs.readFileSync(file, 'utf8').trim()) || 0; age = Date.now() - fs.statSync(file).mtimeMs; } catch {}
  if (!pid && age < 30000) return { ok: false, pid: 0 };                  // 空的、刚建：别人刚拿到锁、pid 还没写进去
  if (pid > 0 && pid !== process.pid) {
    let alive = false; try { process.kill(pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
    if (alive) { const r = spawnSync('/bin/ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 }); if (r.status !== 0 || /works\.mjs/.test(r.stdout || '')) return { ok: false, pid }; }   // ps 问不出来：当它在跑
  }
  // 接过期的锁不是排他的：两个同时接，都写了，晚写的那个算数。等一下再读，不是自己就让（服务只起一个子进程，这只防重启那一下）
  fs.writeFileSync(file, String(process.pid)); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  let now = 0; try { now = Number(fs.readFileSync(file, 'utf8').trim()) || 0; } catch {}
  return now === process.pid ? { ok: true, stale: pid } : { ok: false, pid: now };
}

const isMain = (() => { try { return process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const a = process.argv.slice(2); const arg = (k, d) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : d; };
  if (a[0] !== 'scan' || !arg('--root') || !arg('--out')) { process.stderr.write('用法：node works.mjs scan --root ~/.claude/projects --out <数据目录>/works --home ~ [--budget-ms 120000] [--keep-mb 2048] [--no-thumbs]\n'); process.exit(2); }
  const out = arg('--out'), lock = path.join(out, 'scan.lock');
  const L = takeLock(lock);
  if (!L.ok) { process.stdout.write(JSON.stringify({ busy: true, pid: L.pid }) + '\n'); process.exit(0); }
  const free = () => { try { if (Number(fs.readFileSync(lock, 'utf8').trim()) === process.pid) fs.rmSync(lock, { force: true }); } catch {} };
  // 不接 SIGTERM：整趟是同步跑的，接了信号要等跑完才轮得到处理，服务的 10 分钟看门狗就杀不动它（12/14 第二次审查实测）。被杀时锁里留个死 pid，下一个照样接过来
  process.on('exit', free);
  const mb = Number(arg('--keep-mb', KEEP_BUDGET / 1048576));
  const r = scanWorks({ root: arg('--root'), out, home: arg('--home', process.env.HOME), budgetMs: Number(arg('--budget-ms', 120000)), keepBudget: Number.isFinite(mb) && mb >= 0 ? mb * 1048576 : KEEP_BUDGET, thumbs: !a.includes('--no-thumbs'), log: (m) => process.stderr.write(m + '\n') });
  process.stdout.write(JSON.stringify(r) + '\n');
}
