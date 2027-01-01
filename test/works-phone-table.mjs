/**
 * [INPUT]: <源码目录>/works.mjs（真的 scanWorks / mediaOf / worksView / loadWorks / saveWorks）、preview.mjs、remote.mjs；<源码目录>/server.mjs 里按原文切出来的
 *          worksData / worksRemote / workById / keepReal / remoteNo / workFile / rpResolve / rpKey / rpOpen / readSame，和 POST /api/remote/work、GET /wk/<id>.jpg 两个分支的原文。
 *          不起服务：切出来的原文放进 vm 跑，reply / remoteLog 换成记录返回值的替身。主目录搭在 test/.tmp 下（真文件、真 inode；不放 /private/tmp，那里算会被清掉的位置）。
 * [OUTPUT]: 每种情形一行 JSON：旧交付里后来才出现的文件（b）、新交付的文件（c）手机拿不拿得到原件（/api/remote/work 的回码 + workFile 的理由）和缩略图（/wk/ 的回码），本机作品列表；
 *           --table 改前.jsonl 改后.jsonl → markdown 表；--expect：按方案甲的已知答案核这一份，不对就退 1。
 * [POS]: 合车 方案甲（12/16 总管 4c 定）的改前改后实测：手机只拿得到能证明是新交付的。和 works.test.mjs（只核 works.mjs 给界面的标记）、works-remote.test.mjs（起服务端到端）互补。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/works-phone-table.mjs [源码目录] [--expect] > 一份.jsonl        node test/works-phone-table.mjs --table 改前.jsonl 改后.jsonl
import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib'; import crypto from 'node:crypto'; import vm from 'node:vm'; import { pathToFileURL } from 'node:url';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const LABEL = {
  'append': '正常追加（同一个文件、只在末尾加）',
  'rewrite-same': '原地重写，长度不变（之后再正常追加）',
  'rewrite-longer': '原地重写，变长（旧交付挪到上次读到的位置后面）',
  'trim': '被截短（保留旧消息，再追加新交付）',
  'swap': '换了文件（内容一样、inode 不同）',
  'restore': '备份还原：拷回旧版本，换了文件',
  'restore-cp': '备份还原：cp 原地覆盖成旧版本',
  'trim-restore': '截短以后又原地拷回完整备份（再追加新交付）',
  'gallery-swap': '交付写的是图集文件夹，后来多一张 + 换了文件',
  'mig-append': '旧索引迁移 + 正常追加',
  'mig-trim': '旧索引迁移时截短',
  'mig-noid': '旧索引里没有这个交付编号 + 迁移时截短',
  'old-state': '上一版（5265250）记的读取状态 + 正常追加（读不懂）',
  'first-seen': '第一次扫到的记录，里面是旧交付（复制来的旧会话；已知没拦）',
};

if (process.argv[2] === '--table') {
  const load = (f) => new Map(fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).filter((r) => r.case).map((r) => [r.case, r]));
  const A = load(process.argv[3]), B = load(process.argv[4]);
  const arrow = (x, y) => (x === y ? x + ' → 同' : x + ' → ' + y);
  const cell = (a, b, k) => ['b', 'c'].filter((p) => a[p] || b[p]).map((p) => p + '：' + arrow(a[p] ? a[p][k] : '—', b[p] ? b[p][k] : '—')).join('<br>');
  console.log('| 情形 | 手机拿原件（改前→改后） | 手机拿缩略图（改前→改后） | 本机作品列表（改前→改后） |');
  console.log('|---|---|---|---|');
  for (const [k, a] of A) { const b = B.get(k); if (!b) { console.log(`| ${k} | 改后没有这一行 | | |`); continue; } console.log(`| ${LABEL[k] || k}（${a.how}） | ${cell(a, b, 'orig')} | ${cell(a, b, 'thumb')} | ${arrow(a.local, b.local)} |`); }
  process.exit(0);
}

const SRC = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE, '..'));
const W = await import(pathToFileURL(path.join(SRC, 'works.mjs')).href);
const P = await import(pathToFileURL(path.join(SRC, 'preview.mjs')).href);
const R = await import(pathToFileURL(path.join(SRC, 'remote.mjs')).href);
const S = fs.readFileSync(path.join(SRC, 'server.mjs'), 'utf8');

// ── 按原文切 server.mjs：标记必须正好出现一次，切出来的必须能编译；对不上就停（不拿猜的代码去跑）──
const once = (marker) => { const i = S.indexOf(marker); if (i < 0 || S.indexOf(marker, i + 1) >= 0) throw new Error('server.mjs 里找不到、或不止一处：' + marker); return i; };
const line = (marker) => { const i = once(marker); if (i > 0 && S[i - 1] !== '\n') throw new Error('不在行首：' + marker); return S.slice(i, S.indexOf('\n', i)); };
// 从 { 走到配对的 }：跳过字符串、模板（${} 里的照样配对）、注释。这几段里没有正则字面量（切完 new vm.Script 编译一遍兜底）
function match(src, k) {
  let d = 0;
  for (; k < src.length; k++) {
    const ch = src[k];
    if (ch === '/' && src[k + 1] === '/') { k = src.indexOf('\n', k); continue; }
    if (ch === '/' && src[k + 1] === '*') { k = src.indexOf('*/', k) + 1; continue; }
    if (ch === "'" || ch === '"') { for (k++; src[k] !== ch; k++) if (src[k] === '\\') k++; continue; }
    if (ch === '`') { for (k++; src[k] !== '`'; k++) { if (src[k] === '\\') k++; else if (src[k] === '$' && src[k + 1] === '{') k = match(src, k + 1); } continue; }
    if (ch === '{') d++;
    else if (ch === '}' && --d === 0) return k;
  }
  throw new Error('括号配不上');
}
const block = (marker) => { if (!marker.endsWith('{')) throw new Error('标记要以 { 结尾'); const i = once(marker); return S.slice(i, match(S, i + marker.length - 1) + 1); };
const CODE = [
  line('const rpName ='), block('function rpResolve(p) {'), block('function rpKey(dev, login, f) {'), block('function rpOpen(real, fid) {'),
  line('const THUMB_MAX ='), block('function readSame(x) {'), block('function worksData() {'), block('function worksRemote(r, s) {'),
  block('function workById(id) {'), line('const WORK_ID ='), block('function keepReal(id, v) {'), line('const remoteNo ='), block('function workFile(id) {'),
  'function apiWork(body, rem, res) { const u = { pathname: "/api/remote/work" };\n' + block("if (u.pathname === '/api/remote/work') {") + '\nreturn { code: -1, body: "没进分支" }; }',
  'function apiWk(name, rem) { const req = { method: "GET" }, u = new URL("http://127.0.0.1/wk/" + name), res = { writeHead(c) { this.c = c; }, end(b) { return { code: this.c, bytes: b.length }; } };\n' +
    block("if (req.method === 'GET' && u.pathname.startsWith('/wk/')) {") + '\nreturn { code: -1 }; }',
  'this.api = { worksData, worksRemote, workFile, apiWork, apiWk };',
].join('\n');
new vm.Script(CODE);                                                   // 切坏了在这里就报错
function server(home, out) {
  const ctx = { fs, path, crypto, Buffer, URL, Date, Map, Set, console, HOME: home, HOME_REAL: P.canon(home), WORKS_DIR: out, TOKEN: 'tok',
    loadWorks: W.loadWorks, worksView: W.worksView, THUMB_RE: W.THUMB_RE, canon: P.canon, kindOf: P.kindOf, hiddenPath: R.hiddenPath, RP_MS: 60000, RP_KEEP: R.RP_KEEP,
    worksProc: null, worksErr: '', worksMem: { mtime: 0, size: 0, cache: null }, worksWho: () => ({}), rpKeys: new Map(), rpByFile: new Map(),
    remoteLog() {}, reply: (_res, code, body) => ({ code, body }) };
  vm.runInNewContext(CODE, ctx);
  return ctx.api;
}

// ── 夹具 ──
function png(file, rgb = [10, 125, 125]) {
  const crcT = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcT[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const w = 24, h = 16, ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb, y * (w * 3 + 1) + 1 + x * 3);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
  return file;
}
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); return f; };
const asst = (id, text) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { id, model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text }] } }) + '\n';
const user = (text) => JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: text } }) + '\n';
const OLD_KEYS = ['offset', 'size', 'mtimeMs', 'ino', 'sid', 'cwd', 'name', 'first', 'firstTry'];   // 12/16 以前（旧版）索引里每份记录的读取状态只有这几栏

fs.mkdirSync(path.join(HERE, '.tmp'), { recursive: true });
const rows = [];
async function one(name, steps) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(HERE, '.tmp', 'works-table-')));
  try {
    const root = path.join(home, 'records'), out = path.join(home, 'out'), idx = path.join(out, 'index.json'), f = path.join(root, '-proj', 'A.jsonl');
    const art = (n) => path.join(home, 'Projects', 'art', n);
    const scan = () => { const r = W.scanWorks({ root, out, home, thumbs: false }); if (r.errors) throw new Error('扫描出错 ' + r.errors); return W.loadWorks(idx); };
    const stat = () => fs.statSync(f);
    // 旧索引：作品没有 lk、索引没有 lk: 1，每份记录的读取状态只留旧的几栏（old-state 只去掉读取状态里新加的，保留 lk）
    const oldIndex = ({ keepLk = false } = {}) => { const c = W.loadWorks(idx); if (!keepLk) { delete c.lk; for (const w of Object.values(c.works)) for (const it of w.media) delete it.lk; } for (const [k, s] of Object.entries(c.files)) c.files[k] = Object.fromEntries(Object.entries(s).filter(([x]) => OLD_KEYS.includes(x))); W.saveWorks(idx, c); };
    const k = { home, f, art, scan, stat, oldIndex, a: png(art('a.png'), [1, 2, 3]), b: art('b.png'), c: art('c.png') };
    const how = await steps(k);
    scan(); scan();                                                     // 两趟：第二趟核读取状态存下来以后还是这样
    const c = W.loadWorks(idx);
    for (const w of Object.values(c.works)) for (const it of w.media) { fs.mkdirSync(path.join(out, 'thumbs'), { recursive: true }); fs.writeFileSync(path.join(out, 'thumbs', it.id + '.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9])); }   // 缩略图当它做好了（/wk/ 只看名字、索引和这个文件）
    const api = server(home, out), local = api.worksData(), rem = { dev: { id: 'demo' }, login: 'demo@example.com' };
    const probe = (file) => {
      if (!file || !fs.existsSync(file)) return null;
      const id = (W.mediaOf(file, { home })[0] || {}).id; if (!id) return { orig: '认不出', thumb: '认不出', inLocal: false };
      const x = api.apiWork({ id }, rem, {}), why = api.workFile(id).why;
      const t = api.apiWk(id + '.jpg', rem);
      return { orig: x.code === 200 && x.body.ok && x.body.url ? '200 给' : x.code + ' ' + (why || x.body.reason || ''), thumb: t.code === 200 ? '200 给' : String(t.code), inLocal: local.works.some((w) => w.media.some((m) => m.id === id)) };
    };
    const names = [...new Set(local.works.flatMap((w) => w.media.map((m) => m.n)))].sort().join(',') || '（空）';
    const row = { case: name, how, b: probe(k.probeB || k.b), c: k.noC ? null : probe(k.c), local: names };
    rows.push(row); console.log(JSON.stringify(row));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}
const sz = (k) => k.stat().size, ino = (k) => k.stat().ino;
const L1 = (k) => asst('1', '原图 ' + k.a + '\n草稿 ' + k.b), T = asst('2', '说明'.repeat(150)), N = (k) => asst('3', '新交付 ' + k.c);
const same = (k, size0, ino0) => (ino(k) === ino0 ? '同 inode' : 'inode 变了') + '，' + size0 + '→' + sz(k) + ' 字节';

await one('append', (k) => { write(k.f, L1(k) + T); k.scan(); const s0 = sz(k), i0 = ino(k); png(k.b); png(k.c); fs.appendFileSync(k.f, N(k)); return same(k, s0, i0); });
await one('rewrite-same', (k) => {
  write(k.f, L1(k) + T); k.scan(); const s0 = sz(k), i0 = ino(k); png(k.b); png(k.c);
  fs.writeFileSync(k.f, L1(k) + asst('2', '解释'.repeat(150))); const h = same(k, s0, i0); k.scan();   // 同样长：「说明」「解释」都是 6 个字节
  fs.appendFileSync(k.f, N(k)); return h + '，重写那趟之后再追加';
});
await one('rewrite-longer', (k) => {
  write(k.f, L1(k) + T); k.scan(); const s0 = sz(k), i0 = ino(k); png(k.b); png(k.c);
  fs.writeFileSync(k.f, user('x'.repeat(s0 + 10)) + L1(k) + T + N(k)); return same(k, s0, i0);   // 开头垫一行比原来整份还长的：旧交付整条落到上次读到的位置后面
});
await one('trim', (k) => { write(k.f, L1(k) + T); k.scan(); const s0 = sz(k), i0 = ino(k); png(k.b); png(k.c); fs.writeFileSync(k.f, L1(k) + N(k)); return same(k, s0, i0); });
await one('swap', (k) => {
  write(k.f, L1(k) + T); k.scan(); const s0 = sz(k), i0 = ino(k); png(k.b); png(k.c);
  fs.writeFileSync(k.f + '.new', L1(k) + T); fs.renameSync(k.f + '.new', k.f); k.noC = true; return same(k, s0, i0) + '，内容逐字节一样';
});
await one('restore', (k) => {
  write(k.f, L1(k) + T); k.scan(); const bak = path.join(k.home, 'backup', 'A.jsonl'); fs.mkdirSync(path.dirname(bak), { recursive: true }); fs.copyFileSync(k.f, bak);
  fs.appendFileSync(k.f, asst('4', '后来又聊了几句')); k.scan(); const s0 = sz(k), i0 = ino(k); png(k.b); png(k.c);
  fs.copyFileSync(bak, k.f + '.r'); fs.renameSync(k.f + '.r', k.f); k.noC = true; return same(k, s0, i0);
});
await one('restore-cp', (k) => {
  write(k.f, L1(k) + T); k.scan(); const bak = path.join(k.home, 'backup', 'A.jsonl'); fs.mkdirSync(path.dirname(bak), { recursive: true }); fs.copyFileSync(k.f, bak);
  fs.appendFileSync(k.f, asst('4', '后来又聊了几句')); k.scan(); const s0 = sz(k), i0 = ino(k); png(k.b); png(k.c);
  fs.writeFileSync(k.f, fs.readFileSync(bak)); k.noC = true; return same(k, s0, i0);   // 和 cp 一样：打开原来那个文件截断再写
});
await one('trim-restore', (k) => {
  const L0 = asst('0', '开头 ' + k.a); write(k.f, L0 + L1(k) + T); k.scan(); const full = fs.readFileSync(k.f), i0 = ino(k);
  fs.writeFileSync(k.f, L0); k.scan(); png(k.b); png(k.c); const s0 = sz(k);
  fs.writeFileSync(k.f, Buffer.concat([full, Buffer.from(N(k))])); return same(k, s0, i0) + '，截短那趟之后';
});
await one('gallery-swap', (k) => {
  const G = k.art('gal'); png(path.join(G, 'g1.png'), [4, 4, 4]); png(path.join(G, 'g2.png'), [5, 5, 5]);
  const Lg = asst('1', '图集 ' + G); write(k.f, Lg + T); k.scan(); const s0 = sz(k), i0 = ino(k);
  k.probeB = png(path.join(G, 'b.png'), [6, 6, 6]); fs.writeFileSync(k.f + '.new', Lg + T); fs.renameSync(k.f + '.new', k.f); k.noC = true; return same(k, s0, i0) + '，b 在图集文件夹里';
});
await one('mig-append', (k) => { write(k.f, L1(k) + T); k.scan(); k.oldIndex(); const s0 = sz(k), i0 = ino(k); png(k.b); png(k.c); fs.appendFileSync(k.f, N(k)); return same(k, s0, i0); });
await one('mig-trim', (k) => { write(k.f, L1(k) + T); k.scan(); k.oldIndex(); const s0 = sz(k), i0 = ino(k); png(k.b); png(k.c); fs.writeFileSync(k.f, L1(k) + N(k)); return same(k, s0, i0); });
await one('mig-noid', (k) => {
  const Lb = asst('1', '草稿 ' + k.b); write(k.f, Lb + T); k.scan(); k.oldIndex(); const s0 = sz(k), i0 = ino(k); png(k.b); png(k.c);
  fs.writeFileSync(k.f, Lb + N(k)); return same(k, s0, i0) + '，交付 1 当时一件没收';
});
await one('old-state', (k) => { write(k.f, L1(k) + T); k.scan(); k.oldIndex({ keepLk: true }); const s0 = sz(k), i0 = ino(k); png(k.b); png(k.c); fs.appendFileSync(k.f, N(k)); return same(k, s0, i0); });
await one('first-seen', (k) => { png(k.b); png(k.c); write(k.f, L1(k) + T + N(k)); return '没扫过这份'; });

if (process.argv.includes('--expect')) {
  // 方案甲的已知答案：b（旧交付里后来才出现的）除了根本没被读到的三种，一律原件、缩略图都不给；c（新交付）只在能证明是新追加的几种给
  const NO_B = ['rewrite-longer', 'trim', 'swap', 'restore', 'restore-cp', 'trim-restore', 'gallery-swap', 'mig-trim', 'mig-noid'];
  const C_OK = ['append', 'rewrite-same', 'trim-restore', 'first-seen'], C_NO = ['rewrite-longer', 'trim', 'mig-append', 'mig-trim', 'mig-noid', 'old-state'];
  const bad = [];
  for (const r of rows) {
    if (NO_B.includes(r.case) && (!r.b || r.b.orig.startsWith('200') || r.b.thumb.startsWith('200'))) bad.push(r.case + ' 的 b 给了');
    if (NO_B.includes(r.case) && r.b && !r.b.inLocal && r.case !== 'mig-trim') bad.push(r.case + ' 的 b 本机也没收（夹具没造出来）');
    if (C_OK.includes(r.case) && (!r.c || !r.c.orig.startsWith('200') || !r.c.thumb.startsWith('200'))) bad.push(r.case + ' 的 c 没给');
    if (C_NO.includes(r.case) && (!r.c || r.c.orig.startsWith('200') || r.c.thumb.startsWith('200'))) bad.push(r.case + ' 的 c 给了');
  }
  if (rows.length !== Object.keys(LABEL).length) bad.push('只跑了 ' + rows.length + ' 种');
  console.log(bad.length ? 'FAIL 已知答案对不上：' + bad.join('；') : 'ok   已知答案 ' + rows.length + ' 种全对');
  process.exit(bad.length ? 1 : 0);
}
