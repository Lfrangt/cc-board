/**
 * [INPUT]: 读 ~/.claude/projects 下所有 .jsonl（Claude Code 的对话记录，含 subagents/）里 assistant 消息的 usage；读 ~/.codex/sessions 的 rollout 里 token_count / turn_context 事件（累计 token、当前型号、每周额度百分比 rate_limits）；「还剩」另读 <数据目录>/limits/claude-*.json（statusline-tap 存的额度读数）和 limits.mjs 算好的 claude / codex 额度，由调用方交进来。只读。
 * [OUTPUT]: usage-cache.json（每个文件一份「每天 × 每个模型」和「每小时 × 每个模型」的 token 小计 + 读到哪个字节，只增量读新写的部分；小时桶只留最近 HOURS_KEEP_DAYS 天；Codex 另存每周额度百分比的变化点和当前型号）；buildReport() 把它折成「每天用了多少 token、按官方 API 价折合多少美元」（Claude 按 PRICES，Codex 按 GPT_PRICES）；buildRemain() 把「额度读数 + 该窗口里已花的等值美元」折成「还剩多少等值 API 额度」。
 * [POS]: 顶栏「用量」弹层的数据。server.mjs 的 GET /api/usage 起一个低优先级子进程跑 `node usage.mjs scan`（几十 GB 记录不能在服务进程里同步读），读缓存、出报告和「还剩」。
 *        不在服务里读记录的原因：全量扫一遍实测约 1 分钟 / 20 GB，同步读会让总控台整个卡住。
 *        「还剩」的方法：窗口起点 = 重置时间 − 窗口长度；用「读数那一刻窗口里已花的美元 × 100 ÷ 已用%」反推整窗额度，再减去窗口里全部已花；另用「读数之间的变化」再算一遍，两种差太多就给区间。官方折算不公开，这是估算（见 buildRemain 的注释）。
 * [PROTOCOL]: 改价目表要同步 PRICE_ASOF / GPT_PRICE_ASOF 和出处；改缓存结构要抬 CACHE_V（旧缓存丢掉重扫）；改完跑 test/usage.test.mjs（含 --mutants）和 test/usage-ui.test.mjs。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

// ── 价目表 ─────────────────────────────────────────────────────────────
// 美元 / 百万 token：[输入, 输出, 5 分钟缓存写, 1 小时缓存写, 缓存读]。
// 出处：claude-api 技能里「Current Models」那张表和 shared/models.md、shared/prompt-caching.md（表的缓存日期 2026-11-03）。
// 缓存写 = 输入 × 1.25（5 分钟）/ × 2（1 小时）；缓存读：Fable 5.2 $0.20、Fable 5.1 $0.25、Fable 5 $1、Opus 5.6 / 5.5 $0.20、Sonnet 5.6 / 5.5 $0.10，其余按输入 × 0.1。
// Opus 5.6、Sonnet 5.6（12/21 加）：官方价目表 platform.claude.com/docs/en/about-claude/pricing 12/21 当天读的，五项都和 5.5 一样（$4/$5/$8/$0.20/$20、$2/$2.50/$4/$0.10/$10）。
// est: true 的是技能文档里没有单独写价的（旧代 Opus 4.x / Sonnet 4.x / Haiku 4.5 按它们公开的标价填，没有在文档里逐条核；Haiku 5.5 的缓存读按 0.1× 推），
// 界面脚注会点名说「这几个型号的价是推算的」。文档里写了价的：Fable 5 / 5.1 / 5.2、Opus 5 / 5.5、Sonnet 5 / 5.5、Haiku 5.5 的输入输出（12/13 对着 shared/models.md、model-migration.md 核过）。
export const PRICE_ASOF = '2026-11-03';
const row = (i, o, cr) => [i, o, +(i * 1.25).toFixed(4), +(i * 2).toFixed(4), cr];
const FABLE52 = { fam: 'fable', p: row(8, 40, 0.20) };
const FABLE51 = { fam: 'fable', p: row(10, 50, 0.25) };
const FABLE5 = { fam: 'fable', p: row(10, 50, 1) };
const OPUS55 = { fam: 'opus', p: row(4, 20, 0.20) };
const OPUS5 = { fam: 'opus', p: row(5, 25, 0.50) };
const OPUS4 = { fam: 'opus', p: row(5, 25, 0.50), est: true };
export const PRICES = {
  'claude-fable-5-2': FABLE52, 'claude-mythos-5-2': FABLE52,
  'claude-fable-5-1': FABLE51, 'claude-mythos-5-1': FABLE51,
  'claude-fable-5': FABLE5, 'claude-mythos-5': FABLE5,
  'claude-opus-5-6': OPUS55, 'claude-opus-5-5': OPUS55,
  'claude-opus-5': OPUS5, 'claude-opus-4-8': OPUS4, 'claude-opus-4-7': OPUS4, 'claude-opus-4-6': OPUS4,
  'claude-opus-4-5': { fam: 'opus', p: row(5, 25, 0.50), est: true },
  'claude-sonnet-5-6': { fam: 'sonnet', p: row(2, 10, 0.10) },
  'claude-sonnet-5-5': { fam: 'sonnet', p: row(2, 10, 0.10) },
  'claude-sonnet-5': { fam: 'sonnet', p: row(2, 10, 0.20) },
  'claude-sonnet-4-6': { fam: 'sonnet', p: row(3, 15, 0.30), est: true },
  'claude-sonnet-4-5': { fam: 'sonnet', p: row(3, 15, 0.30), est: true },
  // Haiku 5.5：提示 ≤ 10 万 token 一档、超过按更高一档（按每条消息的提示长度分，所以记成两个模型键）
  'claude-haiku-5-5': { fam: 'haiku', p: row(0.10, 0.50, 0.01), est: true },
  'claude-haiku-5-5|long': { fam: 'haiku', p: row(0.50, 2.50, 0.05), est: true },
  'claude-haiku-4-5': { fam: 'haiku', p: row(1, 5, 0.10), est: true },
};
export const LONG_PROMPT = 100000;

// 模型名归一：去掉日期后缀（claude-haiku-4-5-20251001）和 [1m] 之类的尾巴
export function modelBase(m) { return String(m || '').replace(/\[.*\]$/, '').replace(/-\d{8}$/, ''); }
// 快速模式（usage.speed === 'fast'）按 2 倍价：记成「模型键|fast」，这里把整行乘 2（技能里写的是 2×；本机记录里到现在一条都没有）
export function priceOf(mk) {
  if (Object.prototype.hasOwnProperty.call(PRICES, mk)) return PRICES[mk];
  if (mk.endsWith('|fast')) { const b = priceOf(mk.slice(0, -5)); return b ? { ...b, p: b.p.map((x) => x * 2), est: true } : null; }
  return null;
}

// 一个「模型键」下的 token → 美元。rec = [n, in, cw5, cw1, cr, out]
export function costOf(mk, rec) {
  const pr = priceOf(mk); if (!pr) return null;
  const [pi, po, pw5, pw1, pcr] = pr.p;
  return (rec[1] * pi + rec[2] * pw5 + rec[3] * pw1 + rec[4] * pcr + rec[5] * po) / 1e6;
}

// ── 日期：按这台机器的本地时间分天 ───────────────────────────────────────
const p2 = (n) => String(n).padStart(2, '0');
export function dayOf(ms) { const d = new Date(ms); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }
// 小时桶（12/13 加：「还剩多少额度」要从额度窗口的起点算起，窗口不从零点开始，按天的小计切不开）：键 = 本地时间的「年-月-日T时」，只留最近 HOURS_KEEP_DAYS 天
export const HOURS_KEEP_DAYS = 10;
export function hourOf(ms) { const d = new Date(ms); return dayOf(ms) + 'T' + p2(d.getHours()); }
export function hourStart(key) { const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d)$/.exec(key); return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4]).getTime() : NaN; }
const hourCutOf = (now) => hourOf(now - HOURS_KEEP_DAYS * 86400000);

// ── GPT（Codex）价目表 ──────────────────────────────────────────────────
// 美元 / 百万 token：[输入, 缓存命中的输入, 输出]，标准档、短上下文（输入 ≤ 272K）。
// 出处：developers.openai.com/api/docs/pricing 的 Flagship models 表，2026-12-13 抓的（经工具摘要转述；gpt-6-astra 和 gpt-6-sol 两行另有 help.openai.com 的表对上）。
// 没算的：Fast / 超长上下文档（>272K，而 Codex 的上下文窗口是 258400，用不到）；推理 token 已含在 output_tokens 里，不另算。
export const GPT_PRICE_ASOF = '2026-12-13';
export const GPT_PRICES = {
  'gpt-6.3-astra': [8, 0.4, 40], 'gpt-6.2-astra': [8, 0.4, 40], 'gpt-6-astra': [10, 1, 50],
  'gpt-6.2-sol': [2, 0.1, 10], 'gpt-6.1-sol': [2, 0.1, 10], 'gpt-6-sol': [2, 0.2, 10],
  'gpt-6.1-terra': [1, 0.05, 5], 'gpt-6-luna': [0.1, 0.01, 0.5],
};
export function gptPriceOf(model) {
  const m = String(model || '').toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, '');
  return Object.prototype.hasOwnProperty.call(GPT_PRICES, m) ? GPT_PRICES[m] : null;
}
// rec = [条数, 没命中缓存的输入, 缓存命中的输入, 输出]（和缓存里 Codex 的小计同一个形状）；型号没标价返回 null
export function costOfCodex(model, rec) {
  const pr = gptPriceOf(model); if (!pr) return null;
  return (rec[1] * pr[0] + rec[2] * pr[1] + rec[3] * pr[2]) / 1e6;
}

// ── 折一条 assistant 消息 ───────────────────────────────────────────────
// 一条消息在记录里会因为每个内容块写一行（同一个 message.id + requestId，usage 重复，output_tokens 随流式越来越大），
// 同一个文件里按 (id, requestId) 只算一次、取 output 最大的那条。跨文件的重复（续跑复制历史）实测不到千分之一，不处理。
function recOf(o) {
  const m = o && o.message; const u = m && m.usage;
  if (!o || o.type !== 'assistant' || !m || !u || !m.id) return null;
  const ts = Date.parse(o.timestamp); if (!Number.isFinite(ts)) return null;
  let cw5 = null, cw1 = null; const cc = u.cache_creation;
  if (cc && typeof cc === 'object') { cw5 = cc.ephemeral_5m_input_tokens; cw1 = cc.ephemeral_1h_input_tokens; }
  const cwAll = Number(u.cache_creation_input_tokens) || 0;
  if (cw5 == null && cw1 == null) { cw5 = cwAll; cw1 = 0; }
  const n = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Math.floor(Number(x)) : 0);
  const inp = n(u.input_tokens), c5 = n(cw5), c1 = n(cw1), cr = n(u.cache_read_input_tokens), out = n(u.output_tokens);
  if (inp + c5 + c1 + cr + out === 0) return null;
  let mk = modelBase(m.model);
  if (mk === 'claude-haiku-5-5' && inp + c5 + c1 + cr > LONG_PROMPT) mk += '|long';
  if (u.speed === 'fast') mk += '|fast';
  return { key: m.id + '|' + (o.requestId || ''), day: dayOf(ts), hr: hourOf(ts), mk, v: [inp, c5, c1, cr, out] };
}
function addTo(days, day, mk, v, sign) {
  const d = days[day] || (days[day] = {}); const r = d[mk] || (d[mk] = [0, 0, 0, 0, 0, 0]);
  r[0] += sign; for (let i = 0; i < 5; i++) r[i + 1] += sign * v[i];
  if (r[0] <= 0 && r.every((x) => x === 0)) { delete d[mk]; if (!Object.keys(d).length) delete days[day]; }
}

// ── 读一个文件（从上次读到的地方往后）──────────────────────────────────
const CHUNK = 8 << 20, TAIL_KEEP = 80;
const MARK = Buffer.from('"usage"');
// 返回新状态 st。prev = 缓存里这个文件上次的状态；没变就原样返回。
export function scanClaudeFile(file, prev, { recent = true, hourCut = hourCutOf(Date.now()) } = {}) {
  let stat; try { stat = fs.statSync(file); } catch { return prev || null; }
  if (prev && prev.size === stat.size && prev.mtimeMs === stat.mtimeMs) return prev;
  let st = prev && stat.size >= prev.offset ? prev : null;           // 文件变短了 = 被重写过，从头来
  const days = st ? st.days : {}; const hrs = st && st.hrs ? st.hrs : {};
  const seen = new Map(st && st.tail ? Object.entries(st.tail) : []);  // key → [day, mk, in, cw5, cw1, cr, out, hour]
  let pos = st ? st.offset : 0, offset = pos; let n = 0;
  const fd = fs.openSync(file, 'r');
  try {
    let carry = [], carryLen = 0;
    const buf = Buffer.allocUnsafe(CHUNK);
    for (;;) {
      const got = fs.readSync(fd, buf, 0, CHUNK, pos); if (got <= 0) break;
      const chunk = buf.subarray(0, got); let from = 0;
      for (;;) {
        const nl = chunk.indexOf(10, from);
        if (nl < 0) { const rest = Buffer.from(chunk.subarray(from)); carry.push(rest); carryLen += rest.length; break; }
        let line = chunk.subarray(from, nl);
        if (carryLen) { carry.push(Buffer.from(line)); line = Buffer.concat(carry); carry = []; carryLen = 0; }
        offset += line.length + 1; from = nl + 1;                      // 只有以换行结尾的整行才算「读过」；最后没写完的半行下次再读
        if (line.length < 40 || !line.includes(MARK)) continue;
        let o; try { o = JSON.parse(line.toString('utf8')); } catch { continue; }
        const r = recOf(o); if (!r) continue;
        const old = seen.get(r.key);
        if (old) {
          if (r.v[4] <= old[6]) continue;                              // 同一条消息后来的行 output 不比已记的大：不动
          addTo(days, old[0], old[1], old.slice(2, 7), -1);            // 换成更大的那条：先减掉旧的
          if (old[7] && old[7] >= hourCut) addTo(hrs, old[7], old[1], old.slice(2, 7), -1);
          seen.delete(r.key);
        }
        addTo(days, r.day, r.mk, r.v, +1); n++;
        if (r.hr >= hourCut) addTo(hrs, r.hr, r.mk, r.v, +1);
        seen.set(r.key, [r.day, r.mk, ...r.v, r.hr]);
      }
      pos += got;
    }
  } finally { fs.closeSync(fd); }
  // 尾巴只给还在长的文件留（一个流式消息的几行挨在一起，跨两次读也能认出来）；老文件不再长，不留，缓存才不会膨胀
  const tail = {}; if (recent) for (const [key, val] of [...seen.entries()].slice(-TAIL_KEEP)) tail[key] = val;
  return { size: stat.size, mtimeMs: stat.mtimeMs, offset, days, ...(Object.keys(hrs).length ? { hrs } : {}), ...(recent ? { tail } : {}) };
}

// ── Codex：只数 token，不折美元（没有可核的官方价）──────────────────────
// rollout 里每次模型回复带一条 token_count：total_token_usage 是这个会话到现在的累计。这一天的量 = 相邻两条累计之差。
// 两处要小心（12/13 独立审查查出来的）：
//  ① Codex 把大约 7 天没动的 rollout 压成 .jsonl.zst（旧的几乎全是 .zst），不读它们，一周不开弹层就永远漏掉；
//     缓存里用「去掉 .zst 的路径」当键，同一个会话先以 .jsonl 读过、后来被压缩，接着读不重复；.zst 不会再变，大小 + 修改时间没变就不碰。
//  ② 分叉出来的会话，第一条累计里带着父会话的量，从 0 相减会把整段记在分叉那天；第一条改用这一回合自己的 last_token_usage。
export const ZST_MAX = 200 << 20;                                               // 压缩后超过 200 MB 的不读（整份解开放内存；本机最大 41 MB）
export const codexKey = (file) => file.replace(/\.zst$/, '');
const numTok = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Math.floor(Number(x)) : 0);
export function scanCodexFile(file, prev, { hourCut = hourCutOf(Date.now()) } = {}) {
  const zst = file.endsWith('.zst');
  let stat; try { stat = fs.statSync(file); } catch { return prev || null; }
  if (prev && prev.size === stat.size && prev.mtimeMs === stat.mtimeMs && !!prev.zst === zst) return prev;
  if (zst && stat.size > ZST_MAX) return prev || null;
  const MK = Buffer.from('"token_count"'), MC = Buffer.from('"turn_context"');
  let data = null;                                                              // .zst：整份解开；.jsonl：一块块读
  if (zst) data = zlib.zstdDecompressSync(fs.readFileSync(file));
  const total = zst ? data.length : stat.size;
  const st = prev && total >= prev.offset ? prev : null;                         // 变短了 = 被重写过，从头来
  const days = st ? st.days : {}; const hrs = st && st.hrs ? st.hrs : {}; let last = st ? st.last.slice() : [0, 0, 0];     // [输入(含缓存), 缓存, 输出]
  const pct = st && st.pct ? st.pct.slice() : [];                                // 周额度读数的变化点 [时间, 已用%, 截止秒]：「还剩多少」的边际法要用，每个文件只在百分比变了才记一条
  let model = st && st.model ? st.model : 'unknown';                             // 当前回合用的型号：turn_context 事件里写，token_count 记在最近一条 turn_context 的型号下
  let seen = st ? !!st.seen : false;                                             // 这个文件里见过 token_count 没有（第一条要特殊算）
  let pos = st ? st.offset : 0, offset = pos;
  const eat = (line) => {
    if (!line.includes(MK)) {
      if (line.includes(MC)) { let c; try { c = JSON.parse(line.toString('utf8')); } catch { return; } const m = c && c.payload && c.payload.model; if (typeof m === 'string' && m) model = m.slice(0, 80); }
      return;
    }
    let o; try { o = JSON.parse(line.toString('utf8')); } catch { return; }
    const p = o && o.payload; const info = p && p.type === 'token_count' && p.info; const t = info && info.total_token_usage;
    const ts = Date.parse(o && o.timestamp); if (!t || !Number.isFinite(ts)) return;
    { const rl = p.rate_limits; const w = rl && typeof rl === 'object' && (!rl.limit_id || rl.limit_id === 'codex') ? [rl.primary, rl.secondary].find((x) => x && x.window_minutes === 10080) : null;
      if (w && Number.isFinite(w.used_percent) && Number.isFinite(w.resets_at)) { const l = pct[pct.length - 1]; if (!l || l[1] !== w.used_percent || l[2] !== w.resets_at) { pct.push([ts, w.used_percent, w.resets_at]); if (pct.length > 600) pct.shift(); } } }
    const cur = [Number(t.input_tokens) || 0, Number(t.cached_input_tokens) || 0, Number(t.output_tokens) || 0];
    const lt = info.last_token_usage;
    let d = [cur[0] - last[0], cur[1] - last[1], cur[2] - last[2]];
    if (!seen && lt && typeof lt === 'object') d = [numTok(lt.input_tokens), numTok(lt.cached_input_tokens), numTok(lt.output_tokens)];   // ②
    else if (d[0] < 0 || d[1] < 0 || d[2] < 0) { last = cur; seen = true; return; }   // 累计倒退（会话重来）：只重设基线，不记
    seen = true; last = cur;
    if (d[0] + d[2] === 0) return;
    const v = [1, d[0] - d[1], d[1], d[2]];                                        // [条数, 没命中缓存的输入, 缓存命中的输入, 输出]
    const put = (book, key) => { const m = book[key] || (book[key] = {}); const r = m[model] || (m[model] = [0, 0, 0, 0]); for (let i = 0; i < 4; i++) r[i] += v[i]; };
    put(days, dayOf(ts)); const hr = hourOf(ts); if (hr >= hourCut) put(hrs, hr);
  };
  if (zst) {
    for (;;) {
      const nl = data.indexOf(10, pos); if (nl < 0) break;                       // 只有以换行结尾的整行才算读过
      eat(data.subarray(pos, nl)); pos = nl + 1; offset = pos;
    }
  } else {
    const fd = fs.openSync(file, 'r');
    try {
      let carry = [], carryLen = 0; const buf = Buffer.allocUnsafe(CHUNK);
      for (;;) {
        const got = fs.readSync(fd, buf, 0, CHUNK, pos); if (got <= 0) break;
        const chunk = buf.subarray(0, got); let from = 0;
        for (;;) {
          const nl = chunk.indexOf(10, from);
          if (nl < 0) { const rest = Buffer.from(chunk.subarray(from)); carry.push(rest); carryLen += rest.length; break; }
          let line = chunk.subarray(from, nl);
          if (carryLen) { carry.push(Buffer.from(line)); line = Buffer.concat(carry); carry = []; carryLen = 0; }
          offset += line.length + 1; from = nl + 1;
          eat(line);
        }
        pos += got;
      }
    } finally { fs.closeSync(fd); }
  }
  return { size: stat.size, mtimeMs: stat.mtimeMs, offset, days, last, seen, model, ...(Object.keys(hrs).length ? { hrs } : {}), ...(pct.length ? { pct } : {}), ...(zst ? { zst: true } : {}) };
}

// ── 缓存文件 ───────────────────────────────────────────────────────────
const CACHE_V = 2;                                                              // v2（12/13）：多了小时桶 hrs，Codex 的小计多一层型号；旧版缓存整份不用，重扫一遍
const EMPTY = () => ({ v: CACHE_V, claude: {}, codex: {}, scan: null, scannedAt: 0 });
export function loadCache(file) {
  try { const c = JSON.parse(fs.readFileSync(file, 'utf8')); if (c && c.v === CACHE_V && c.claude && c.codex) return c; } catch {}
  return EMPTY();
}
export function saveCache(file, c) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(c), { mode: 0o600 }); fs.renameSync(tmp, file);
}

function walk(dir, ext, out, depth = 0) {
  let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 6) walk(p, ext, out, depth + 1); }
    else if (e.isFile() && e.name.endsWith(ext)) out.push(p);
  }
  return out;
}

// 扫一遍：新文件、变过的文件读；没变的不碰；消失的文件留着它的小计（对话记录会被清理，历史不能跟着丢）
export function scanAll({ root, codex, cache, horizonDays = 120, now = Date.now(), flushMs = 8000, log = () => {} }) {
  const c = loadCache(cache); const t0 = Date.now();
  const cut = now - horizonDays * 86400000, recentCut = now - 3 * 86400000, hourCut = hourCutOf(now);
  const list = [];
  for (const p of walk(root, '.jsonl', [])) { try { const s = fs.statSync(p); if (s.mtimeMs >= cut || c.claude[p]) list.push({ p, m: s.mtimeMs, kind: 'claude' }); } catch {} }
  if (codex) {                                                                  // Codex：.jsonl 和压缩后的 .jsonl.zst 是同一个会话，缓存里用同一个键；两个都在时读没压缩的
    const by = new Map();
    for (const p of [...walk(codex, '.jsonl', []), ...walk(codex, '.jsonl.zst', [])]) { try { const k = codexKey(p), s = fs.statSync(p); if ((s.mtimeMs >= cut || c.codex[k]) && (!by.has(k) || !p.endsWith('.zst'))) by.set(k, { p, k, m: s.mtimeMs, kind: 'codex' }); } catch {} }
    list.push(...by.values());
  }
  list.sort((a, b) => b.m - a.m);                                              // 新的先读：最近几天最先出数
  let done = 0, last = Date.now(), changed = 0, errors = 0;
  c.scan = { total: list.length, done: 0, startedAt: t0 };
  for (const f of list) {
    const book = f.kind === 'claude' ? c.claude : c.codex; const key = f.k || f.p; const prev = book[key];
    try {                                                                        // 读不了的文件（权限、读到一半被删）跳过，不能让整次扫描失败
      const nx = f.kind === 'claude' ? scanClaudeFile(f.p, prev, { recent: f.m >= recentCut, hourCut }) : scanCodexFile(f.p, prev, { hourCut });
      if (nx && nx !== prev) { book[key] = nx; changed++; }
    } catch (e) { errors++; log(`skip ${f.p}: ${String(e && e.message).slice(0, 80)}`); }
    done++;
    if (Date.now() - last > flushMs) { c.scan.done = done; saveCache(cache, c); last = Date.now(); log(`scan ${done}/${list.length}`); }
  }
  // 只有还在长的文件（最近 3 天动过）才留尾巴；老文件和已被删的文件的尾巴清掉，缓存才不会越长越大
  const live = new Set(list.filter((f) => f.kind === 'claude' && f.m >= recentCut).map((f) => f.p));
  for (const [k, st] of Object.entries(c.claude)) if (st && st.tail && !live.has(k)) delete st.tail;
  for (const book of [c.claude, c.codex]) for (const st of Object.values(book)) {   // 小时桶只留 10 天：没再被读到的老文件也要修剪，缓存才不会越长越大
    if (st && st.pct) { const cutMs = hourStart(hourCut); st.pct = st.pct.filter((x) => x[0] >= cutMs); if (!st.pct.length) delete st.pct; }
    if (!st || !st.hrs) continue;
    for (const k of Object.keys(st.hrs)) if (k < hourCut) delete st.hrs[k];
    if (!Object.keys(st.hrs).length) delete st.hrs;
  }
  c.scan = null; c.scannedAt = Date.now(); c.scannedMs = Date.now() - t0; c.files = list.length; c.errors = errors;
  saveCache(cache, c);
  return { files: list.length, changed, errors, ms: Date.now() - t0 };
}

// ── 出报告 ─────────────────────────────────────────────────────────────
export const FAMS = ['fable', 'opus', 'sonnet', 'haiku', 'other'];
const famOf = (mk) => { const pr = priceOf(mk); if (pr) return pr.fam; const b = mk.split('|')[0]; return /fable|mythos/.test(b) ? 'fable' : /opus/.test(b) ? 'opus' : /sonnet/.test(b) ? 'sonnet' : /haiku/.test(b) ? 'haiku' : 'other'; };
export function lastDays(n, now = Date.now()) { const out = []; const d = new Date(now); d.setHours(12, 0, 0, 0); for (let i = n - 1; i >= 0; i--) { const x = new Date(d); x.setDate(d.getDate() - i); out.push(dayOf(x.getTime())); } return out; }

export function buildReport(c, { days = 30, now = Date.now() } = {}) {
  days = Math.min(Math.max(Math.floor(days) || 30, 1), 365);
  const list = lastDays(days, now); const idx = new Map(list.map((d, i) => [d, i]));
  const rows = list.map((day) => ({ day, usd: 0, msgs: 0, in: 0, cw: 0, cr: 0, out: 0, total: 0, fam: {}, famTok: {}, codex: { msgs: 0, in: 0, cached: 0, out: 0, total: 0, usd: 0, unpriced: 0 } }));
  const models = {}; const unpriced = {}; const estSet = new Set();
  for (const st of Object.values(c.claude || {})) {
    for (const [day, byModel] of Object.entries(st.days || {})) {
      const i = idx.get(day); if (i === undefined) continue; const R = rows[i];
      for (const [mk, rec] of Object.entries(byModel)) {
        const tok = rec[1] + rec[2] + rec[3] + rec[4] + rec[5];
        R.msgs += rec[0]; R.in += rec[1]; R.cw += rec[2] + rec[3]; R.cr += rec[4]; R.out += rec[5]; R.total += tok;
        const usd = costOf(mk, rec); const base = mk.split('|')[0];
        const M = models[base] || (models[base] = { model: base, fam: famOf(mk), usd: 0, tokens: 0, msgs: 0, priced: usd !== null });
        M.tokens += tok; M.msgs += rec[0];
        { const f0 = famOf(mk); R.famTok[f0] = (R.famTok[f0] || 0) + tok; }
        if (usd === null) { unpriced[base] = (unpriced[base] || 0) + tok; continue; }
        M.usd += usd; R.usd += usd; const f = famOf(mk); R.fam[f] = (R.fam[f] || 0) + usd;
        if (priceOf(mk).est) estSet.add(base);
      }
    }
  }
  const cmodels = {};                                                          // Codex 按型号：{ 型号, usd, tokens, msgs, priced }
  for (const st of Object.values(c.codex || {})) {
    for (const [day, byModel] of Object.entries(st.days || {})) {
      const i = idx.get(day); if (i === undefined) continue; const X = rows[i].codex;
      for (const [model, r] of Object.entries(byModel)) {
        const tok = r[1] + r[2] + r[3]; const usd = costOfCodex(model, r);
        X.msgs += r[0]; X.in += r[1]; X.cached += r[2]; X.out += r[3]; X.total += tok;
        const M = cmodels[model] || (cmodels[model] = { model, usd: 0, tokens: 0, msgs: 0, priced: usd !== null });
        M.tokens += tok; M.msgs += r[0]; if (usd !== null) { M.usd += usd; X.usd += usd; } else X.unpriced += tok;
      }
    }
  }
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  const usd = sum('usd');
  const allOf = (r) => r.usd + r.codex.usd;                                    // 一天的合计 = Claude + Codex 折的美元
  const peak = rows.reduce((b, r) => (allOf(r) > (b ? allOf(b) : -1) ? r : b), null);
  const modelList = Object.values(models).sort((a, b) => b.usd - a.usd || b.tokens - a.tokens);
  const codexTotal = rows.reduce((a, r) => a + r.codex.total, 0), codexUsd = rows.reduce((a, r) => a + r.codex.usd, 0), codexUnpriced = rows.reduce((a, r) => a + r.codex.unpriced, 0);
  const allUsd = usd + codexUsd;
  return {
    days, rows,
    sum: { usd, total: sum('total'), in: sum('in'), cw: sum('cw'), cr: sum('cr'), out: sum('out'), msgs: sum('msgs'), codex: codexTotal, codexUsd, codexUnpriced, allUsd, activeDays: rows.filter((r) => r.total > 0 || r.codex.total > 0).length, avg: allUsd / days, peak: peak && allOf(peak) > 0 ? { day: peak.day, usd: allOf(peak) } : null },
    models: modelList, codexModels: Object.values(cmodels).sort((a, b) => b.usd - a.usd || b.tokens - a.tokens), unpriced,
    meta: { priceAsOf: PRICE_ASOF, gptPriceAsOf: GPT_PRICE_ASOF, est: estSet.size > 0, estModels: [...estSet].sort(), scannedAt: c.scannedAt || 0, scanning: c.scan ? { done: c.scan.done, total: c.scan.total } : null, files: Object.keys(c.claude || {}).length },
  };
}

// ── 还剩多少等值额度（12/13，Khalil：「跟 T3 Code 一样」）──────────────────
// 思路：订阅的额度窗口给的是「已用 u%」，我们能算出这个窗口里从起点到现在花了多少等值美元 S。
// 假设已用百分比和等值美元成正比，整个窗口的额度约 S×100/u 美元，还剩 S×(100−u)/u。这是估算，不是官方数：
//   · 官方的额度怎么折算不公开，等值美元只是同一件事的另一把尺；
//   · 网页、手机、别的电脑上的用量吃同一个额度，但不在这台 Mac 的记录里，会让「整周额度」偏小、「还剩」偏少；
//   · 已用 < 5% 时 S 太小，误差会被放大几十倍，不估。
// 窗口起点 = 截止时间 − 窗口长度（周 7 天、5 小时 5 小时）；用量按小时桶切，起点所在那一小时整个算进来（最多多算不到一小时）。
// 读数的时间点 at（状态栏取走那一刻）之后又花的钱，要从「还剩」里扣掉，不然读数旧了会偏多。
// 取数文件的读法和 limits.mjs 的 tapWindows / TAP_PREFIX 一模一样（这里抄一份，扫描子进程要能单独跑，不拖整个 limits.mjs；test/usage.test.mjs 里有一项对着 limits.mjs 核同步）
const TAP_PREFIX = 'claude-';
const numF = (x) => typeof x === 'number' && Number.isFinite(x);
export function tapWindows(rl) {
  const out = [];
  for (const [name, key] of [['five_hour', 'five_hour'], ['seven_day', 'week']]) {
    const w = rl && rl[name]; if (!w || !numF(w.used_percentage) || !numF(w.resets_at)) continue;
    out.push({ key, used: Math.max(0, w.used_percentage), resetsAt: w.resets_at * 1000 });
  }
  return out;
}
export const REMAIN_MIN_USED = 5, REMAIN_MIN_SLOPE = 8;     // 已用 < 5% 不估；边际法要头尾读数至少差 8 个百分点
const WIN_MIN = { week: 10080, five_hour: 300 };
const HOUR_MS = 3600000;
const SID_IN_PATH = /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\.jsonl|\/)/;
export const sidOfPath = (f) => { const m = SID_IN_PATH.exec(String(f)); return m ? m[1] : null; };

// 读 limits 目录里的 claude-<会话号>.json（statusline-tap 写的）：{ sid, account, at, windows }。只读，坏文件跳过。
export function readTapFiles(dir) {
  let names; try { names = fs.readdirSync(dir).sort(); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!n.startsWith(TAP_PREFIX) || !n.endsWith('.json')) continue;
    let d; try { d = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch { continue; }
    if (!d || typeof d !== 'object' || !Number.isFinite(d.at)) continue;
    out.push({ sid: n.slice(TAP_PREFIX.length, -5), account: typeof d.account === 'string' && /^[\w.@-]{1,40}$/.test(d.account) ? d.account : null, at: d.at, windows: tapWindows(d.rate_limits) });
  }
  return out;
}
// 每个会话属于哪一条额度（和 limits.mjs 的 claudeLimits 同一套分组：标了账号的按账号；没标的按周截止时间，同一个截止时间有人标了账号就认给它）
const anchorOfTap = (t) => { const w = t.windows.find((x) => x.key === 'week') || t.windows[0]; return w ? Math.round(w.resetsAt / 60000) : null; };
export function tapGroups(taps) {
  const named = new Map();
  for (const t of taps) { const a = anchorOfTap(t); if (t.account && a !== null) named.set(a, t.account); }
  const gid = new Map();
  for (const t of taps) {
    const a = anchorOfTap(t); const account = t.account || (a !== null ? named.get(a) : null) || null;
    gid.set(t.sid, account ? 'claude:' + account : a !== null ? 'claude:w' + a : null);
  }
  return gid;
}

// 一个窗口：hours = Map(小时键 → 美元)。返回 { start, spentTo, after, perPct, cap, remain, state }
export function windowRemain(hours, { used, resetsAt, minutes, at, now }) {
  const start = resetsAt - minutes * 60000; let to = 0, after = 0;
  for (const [k, usd] of hours) {
    const hs = hourStart(k); if (!Number.isFinite(hs) || hs + HOUR_MS <= start || hs > now) continue;
    if (hs <= at) to += usd; else after += usd;
  }
  const r = { start, spentTo: to, after, spent: to + after, used, resetsAt, perPct: null, cap: null, remain: null, state: 'ok' };
  if (!(used >= REMAIN_MIN_USED)) { r.state = 'low'; return r; }          // 已用太少（含 0 和读不出）：不估
  if (used >= 100) { r.state = 'full'; r.remain = 0; return r; }
  if (!(to > 0)) { r.state = 'none'; return r; }                          // 这个号的记录里没有花费：额度在别处用掉了，估不出
  r.perPct = to / used; r.cap = r.perPct * 100;
  r.remain = Math.max(0, r.cap - r.spent);                                // = to×(100−used)/used − after，写成「整个额度 − 已花」更直观
  return r;
}

// 报告：每条订阅（Claude 每个号一条、Codex 一条）每个窗口还剩多少。
//   c = 缓存；taps = readTapFiles；claude = claudeLimits(dir, now)；codex = codexLimits(home, now) 或 null；name = (account) => 显示名
export function buildRemain(c, { now = Date.now(), taps = [], claude = [], codex = null, name = (a) => a } = {}) {
  const gid = tapGroups(taps);
  const byGroup = new Map(), loose = new Map();                           // 组 → Map(小时键 → 美元)；认不到号的会话
  const bump = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
  for (const [f, st] of Object.entries(c.claude || {})) {
    if (!st || !st.hrs) continue;
    const g = gid.get(sidOfPath(f)) || null; const into = g ? (byGroup.get(g) || byGroup.set(g, new Map()).get(g)) : loose;
    for (const [hk, byModel] of Object.entries(st.hrs)) for (const [mk, rec] of Object.entries(byModel)) { const u = costOf(mk, rec); if (u !== null) bump(into, hk, u); }
  }
  const cx = new Map(); let cxUnpriced = 0;
  for (const st of Object.values(c.codex || {})) {
    if (!st || !st.hrs) continue;
    for (const [hk, byModel] of Object.entries(st.hrs)) for (const [model, rec] of Object.entries(byModel)) { const u = costOfCodex(model, rec); if (u !== null) bump(cx, hk, u); else cxUnpriced += rec[1] + rec[2] + rec[3]; }
  }
  const entries = [];
  const mk = (id, provider, account, e, hours, samplesOf) => {
    const windows = [];
    for (const w of e.windows || []) {
      const minutes = WIN_MIN[w.key]; if (!minutes) continue;
      const r = windowRemain(hours, { used: w.used, resetsAt: w.resetsAt, minutes, at: e.at, now });
      // 第二种算法（边际法）：同一窗口里不同时刻读到的百分比，取「只升不降」的那几个（掉下去的是闲置会话的旧读数），
      // 用头尾两次读数之间多花的钱 ÷ 多涨的百分点。它不受「窗口前半段的花费算错了号」影响（会话中途换过号、历史算给了最后那个号时，累计法会偏大）。
      const pts = [];
      for (const t of (samplesOf || []).slice().sort((x, y) => x.at - y.at)) {
        const tw = t.windows.find((x) => x.key === w.key && Math.abs(x.resetsAt - w.resetsAt) < 120000); if (!tw || !(tw.used >= REMAIN_MIN_USED)) continue;
        if (!pts.length || tw.used > pts[pts.length - 1].used) pts.push({ at: t.at, used: tw.used });
      }
      let slope = null;
      if (r.state === 'ok' && pts.length >= 2) {
        const p0 = pts[0], p1 = pts[pts.length - 1], du = p1.used - p0.used;
        if (du >= REMAIN_MIN_SLOPE) {
          const d = windowRemain(hours, { used: p1.used, resetsAt: w.resetsAt, minutes, at: p1.at, now }).spentTo - windowRemain(hours, { used: p0.used, resetsAt: w.resetsAt, minutes, at: p0.at, now }).spentTo;
          if (d > 0) { const cap = d * 100 / du; slope = { cap, remain: Math.max(0, cap * (100 - r.used) / 100 - r.after), from: p0.used, to: p1.used }; }
        }
      }
      const disagree = !!(slope && r.remain !== null && Math.abs(slope.remain - r.remain) > 0.25 * Math.max(slope.remain, r.remain) && Math.abs(slope.remain - r.remain) > 20);
      const conf = r.state !== 'ok' ? null : disagree ? 'range' : slope ? 'ok' : 'thin';   // ok = 两种算法一致；range = 不一致，给区间；thin = 读数太少没法对照，只供参考
      windows.push({ key: w.key, ...r, points: pts.length, slope, disagree, conf });
    }
    entries.push({ id, provider, account, name: account ? name(account) : null, at: e.at, windows });
  };
  for (const e of claude) {
    if (!e || e.provider !== 'claude') continue;
    mk(e.id, 'claude', e.account || null, e, byGroup.get(e.id) || new Map(), taps.filter((t) => gid.get(t.sid) === e.id));
  }
  if (codex) {
    const ps = [];                                                              // Codex 的读数点：每个文件里周百分比的变化，折成和 Claude 取数文件同一个形状
    for (const st of Object.values(c.codex || {})) for (const x of (st && st.pct) || []) ps.push({ at: x[0], windows: [{ key: 'week', used: x[1], resetsAt: x[2] * 1000 }] });
    mk('codex', 'codex', null, codex, cx, ps);
  }
  let looseUsd = 0, attrUsd = 0; const from = hourOf(now - 7 * 86400000);
  for (const [k, v] of loose) if (k >= from) looseUsd += v;
  for (const m of byGroup.values()) for (const [k, v] of m) if (k >= from) attrUsd += v;
  return { asOf: now, scannedAt: c.scannedAt || 0, entries, attributed: { usd: attrUsd, loose: looseUsd, share: attrUsd + looseUsd > 0 ? attrUsd / (attrUsd + looseUsd) : null, days: 7 }, codexUnpriced: cxUnpriced, minUsed: REMAIN_MIN_USED };
}

// ── 命令行：node usage.mjs scan --root DIR --codex DIR --cache FILE / report --cache FILE --days 30 ──
const isMain = (() => { try { return process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const a = process.argv.slice(2); const cmd = a[0];
  const opt = (k, d) => { const i = a.indexOf('--' + k); return i >= 0 && a[i + 1] ? a[i + 1] : d; };
  const cache = opt('cache', path.join(os.homedir(), 'Library/Application Support/cc-board/usage-cache.json'));
  if (cmd === 'scan') {
    const r = scanAll({ root: opt('root', path.join(os.homedir(), '.claude/projects')), codex: a.includes('--no-codex') ? null : opt('codex', path.join(os.homedir(), '.codex/sessions')), cache, horizonDays: Number(opt('horizon', 120)), log: (s) => console.log(s) });
    console.log(JSON.stringify({ ok: true, ...r }));
  } else if (cmd === 'report') {
    const r = buildReport(loadCache(cache), { days: Number(opt('days', 30)) });
    for (const x of r.rows) console.log(x.day, '$' + x.usd.toFixed(2).padStart(8), String(x.total).padStart(12), 'tok  in', x.in, 'cw', x.cw, 'cr', x.cr, 'out', x.out, 'msgs', x.msgs, ' codex', x.codex.total);
    console.log(JSON.stringify({ sum: r.sum, models: r.models.map((m) => [m.model, +m.usd.toFixed(2), m.tokens]), unpriced: r.unpriced, meta: r.meta }));
  } else if (cmd === 'remain') {                                                  // 不经服务直接看：node usage.mjs remain --cache F --limits DIR [--codex-home DIR]
    const L = await import('./limits.mjs'); const now = Date.now(); const limits = opt('limits', path.join(os.homedir(), 'Library/Application Support/cc-board/limits'));
    const ch = a.includes('--no-codex') ? null : opt('codex-home', path.join(os.homedir(), '.codex'));
    console.log(JSON.stringify(buildRemain(loadCache(cache), { now, taps: readTapFiles(limits), claude: L.claudeLimits(limits, now), codex: ch ? L.codexLimits(ch, now) : null }), null, 1));
  } else { console.log('用法：node usage.mjs scan [--root DIR] [--codex DIR | --no-codex] [--cache FILE] | report [--cache FILE] [--days N] | remain [--cache FILE] [--limits DIR] [--codex-home DIR | --no-codex]'); process.exit(2); }
}
