/**
 * [INPUT]: 依赖 ../usage.mjs（或命令行给的另一份，比如改坏版）。对话记录夹具照真实 assistant 行的结构手搭（message.id / requestId / usage.cache_creation 两档 / speed）。
 * [OUTPUT]: 逐项打印 ok / FAIL，退出码 0 = 全过。带 --mutants 时造一批改坏的 usage.mjs，每个都必须让本测试变红。
 * [POS]: test/ 的「每天用量」测试。不起服务，在临时目录里造假对话记录，几秒内跑完。
 *        测：价格（每个模型各一个手算的已知答案：输入 / 输出 / 5 分钟缓存写 / 1 小时缓存写 / 缓存读五项都进去）、Haiku 5.5 长提示换价、快速模式 2 倍、
 *        同一条消息写了几行只算一次（取 output 最大的）、续读（追加后只读新的、半行不算、补完才算、文件变短从头来）、行跨过 8 MB 读块、
 *        没有价的模型（gemini）记 token 不记钱、记录被清掉后历史还在、按本地时间分天（洛杉矶 / 上海各跑一次）、Codex 累计相减与倒退重设、报告里合计 = 每天之和。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/usage.test.mjs [usage.mjs 的路径]      node test/usage.test.mjs --mutants
import path from 'node:path'; import fs from 'node:fs'; import os from 'node:os'; import zlib from 'node:zlib'; import { spawnSync } from 'node:child_process'; import { pathToFileURL } from 'node:url';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE, '../usage.mjs'));

if (process.argv.includes('--mutants')) {
  const src = fs.readFileSync(SRC, 'utf8'); const dir = path.join(os.tmpdir(), 'usage-mutants-' + process.pid); fs.mkdirSync(dir, { recursive: true });
  const M = {
    'no-dedup':           ["if (r.v[4] <= old[6]) continue;", ''],
    'dedup-keeps-first':  ["addTo(days, old[0], old[1], old.slice(2, 7), -1);", 'continue;'],
    'dedup-no-subtract':  ["addTo(days, old[0], old[1], old.slice(2, 7), -1);", ''],
    'cache-read-as-input': ['rec[4] * pcr', 'rec[4] * pi'],
    'cw1-as-cw5':         ['rec[3] * pw1', 'rec[3] * pw5'],
    'output-as-input':    ['rec[5] * po', 'rec[5] * pi'],
    'no-long-tier':       ["if (mk === 'claude-haiku-5-5' && inp + c5 + c1 + cr > LONG_PROMPT) mk += '|long';", ''],
    'no-fast':            ["if (u.speed === 'fast') mk += '|fast';", ''],
    'offset-to-eof':      ["return { size: stat.size, mtimeMs: stat.mtimeMs, offset, days, ...(Object.keys(hrs).length", "return { size: stat.size, mtimeMs: stat.mtimeMs, offset: stat.size, days, ...(Object.keys(hrs).length"],
    'no-tail':            ["const tail = {}; if (recent) for", "const tail = {}; if (false) for"],
    'no-shrink-reset':    ['stat.size >= prev.offset ? prev : null;           // 文件变短了', 'true ? prev : null;           // 文件变短了'],
    'utc-day':            ["return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());", "return d.toISOString().slice(0, 10);"],
    'no-famtok':          ["{ const f0 = famOf(mk); R.famTok[f0] = (R.famTok[f0] || 0) + tok; }", ''],
    'no-persist':         ["const c = loadCache(cache); const t0 = Date.now();", "const c = { v: 1, claude: {}, codex: {}, scan: null, scannedAt: 0 }; const t0 = Date.now();"],
    'unpriced-as-zero-ok': ['if (usd === null) { unpriced[base] = (unpriced[base] || 0) + tok; continue; }', 'if (usd === null) continue;'],
    'codex-no-baseline':  ["else if (d[0] < 0 || d[1] < 0 || d[2] < 0) { last = cur; seen = true; return; }", 'else if (d[0] < 0 || d[1] < 0 || d[2] < 0) return;'],
    'codex-cumulative':   ['let d = [cur[0] - last[0], cur[1] - last[1], cur[2] - last[2]];', 'let d = cur;'],
    'codex-fork-total':   ["if (!seen && lt && typeof lt === 'object') d =", "if (false && lt && typeof lt === 'object') d ="],
    'codex-first-always': ["if (!seen && lt && typeof lt === 'object') d =", "if (lt && typeof lt === 'object') d ="],
    'codex-seen-not-kept': ["offset, days, last, seen, model, ...(Object.keys(hrs).length", "offset, days, last, model, ...(Object.keys(hrs).length"],
    'codex-no-zst':       ["...walk(codex, '.jsonl.zst', [])", "...[]"],
    'codex-zst-own-key':  ["export const codexKey = (file) => file.replace(/\\.zst$/, '');", "export const codexKey = (file) => file;"],
    'ismain-pathname':    ["fs.realpathSync(fileURLToPath(import.meta.url))", "fs.realpathSync(new URL(import.meta.url).pathname)"],
    'tail-kept-forever':  ["if (st && st.tail && !live.has(k)) delete st.tail;", "if (false) delete st.tail;"],
    'no-per-file-try':    ["} catch (e) { errors++;", "} catch (e) { throw e; errors++;"],
    'haiku45-not-est':    ["'claude-haiku-4-5': { fam: 'haiku', p: row(1, 5, 0.10), est: true },", "'claude-haiku-4-5': { fam: 'haiku', p: row(1, 5, 0.10) },"],
    'hours-no-old-subtract': ["if (old[7] && old[7] >= hourCut) addTo(hrs, old[7], old[1], old.slice(2, 7), -1);", ''],
    'hours-keep-all':     ["if (r.hr >= hourCut) addTo(hrs, r.hr, r.mk, r.v, +1);", "addTo(hrs, r.hr, r.mk, r.v, +1);"],
    'hours-not-pruned':   ["for (const k of Object.keys(st.hrs)) if (k < hourCut) delete st.hrs[k];", ''],
    'hour-utc':           ["return dayOf(ms) + 'T' + p2(d.getHours());", "return dayOf(ms) + 'T' + p2(d.getUTCHours());"],
    'gpt-cached-as-input': ['rec[2] * pr[1]', 'rec[2] * pr[0]'],
    'gpt-output-as-input': ['rec[3] * pr[2]', 'rec[3] * pr[0]'],
    'gpt-proto':          ["Object.prototype.hasOwnProperty.call(GPT_PRICES, m) ? GPT_PRICES[m] : null", "GPT_PRICES[m] || null"],
    'codex-model-ignored': ["model = m.slice(0, 80); }", "}"],
    'codex-model-not-kept': ["let model = st && st.model ? st.model : 'unknown';", "let model = 'unknown';"],
    'codex-pct-every-event': ["if (!l || l[1] !== w.used_percent || l[2] !== w.resets_at)", "if (true)"],
    'codex-pct-any-limit': ["(!rl.limit_id || rl.limit_id === 'codex') ?", "true ?"],
    'codex-pct-any-window': ["x.window_minutes === 10080)", "x.window_minutes > 0)"],
    'codex-unpriced-lost': ["else X.unpriced += tok;", ""],
    'all-usd-claude-only': ["const allUsd = usd + codexUsd;", "const allUsd = usd;"],
    'cache-v1':           ["const CACHE_V = 2;", "const CACHE_V = 1;"],
    'remain-start-excl':  ["hs + HOUR_MS <= start", "hs <= start"],
    'remain-at-swap':     ["if (hs <= at) to += usd; else after += usd;", "if (hs > at) to += usd; else after += usd;"],
    'remain-no-after':    ["r.remain = Math.max(0, r.cap - r.spent);", "r.remain = Math.max(0, r.cap - r.spentTo);"],
    'remain-min-used-4':  ["REMAIN_MIN_USED = 5,", "REMAIN_MIN_USED = 4,"],
    'remain-min-used-6':  ["REMAIN_MIN_USED = 5,", "REMAIN_MIN_USED = 6,"],
    'remain-no-clamp':    ["r.remain = Math.max(0, r.cap - r.spent);", "r.remain = r.cap - r.spent;"],
    'remain-full-gt':     ["if (used >= 100) {", "if (used > 100) {"],
    'remain-low-zero':    ["if (!(used >= REMAIN_MIN_USED)) { r.state = 'low'; return r; }", "if (used < REMAIN_MIN_USED) { r.state = 'low'; return r; }"],
    'tap-no-named':       ["const account = t.account || (a !== null ? named.get(a) : null) || null;", "const account = t.account || null;"],
    'sid-no-subagent':    ["(?:\\.jsonl|\\/)/;", "(?:\\.jsonl)/;"],
    'slope-no-monotone':  ["tw.used > pts[pts.length - 1].used", "true"],
    'slope-min-delta-0':  ["du >= REMAIN_MIN_SLOPE", "du > 0"],
    'disagree-never':     ["Math.abs(slope.remain - r.remain) > 20);", "false);"],
    'attr-all-loose':     ["const g = gid.get(sidOfPath(f)) || null;", "const g = null;"],
  };
  let red = 0, green = [];
  for (const [name, [from, to]] of Object.entries(M)) {
    if (!src.includes(from)) { console.log('FAIL 改坏版 ' + name + '：原文里找不到要改的那段，改坏版失效'); process.exit(1); }
    const f = path.join(dir, name + '.mjs'); fs.writeFileSync(f, src.replace(from, to));
    const r = spawnSync(process.execPath, [new URL(import.meta.url).pathname, f], { encoding: 'utf8', timeout: 120000 });
    if (r.status !== 0) red++; else green.push(name);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`改坏版 ${red}/${Object.keys(M).length} 个变红` + (green.length ? '，没红的：' + green.join('、') : ''));
  process.exit(green.length ? 1 : 0);
}

const U = await import(SRC);
let pass = 0, fail = 0;
const ok = (c, msg, extra) => { if (c) { pass++; console.log('ok   ' + msg); } else { fail++; console.log('FAIL ' + msg + (extra !== undefined ? ' ← ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : '')); } };
const near = (a, b, e = 1e-9) => Math.abs(a - b) < e;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-test-'));
const line = (o) => JSON.stringify(o) + '\n';
const TS = (day, h = 12) => `${day}T${String(h).padStart(2, '0')}:00:00.000Z`;
// 一条 assistant 记录。v = [输入, 5 分钟缓存写, 1 小时缓存写, 缓存读, 输出]
const asst = (id, model, v, day = '2026-12-10', extra = {}) => line({ type: 'assistant', timestamp: TS(day), requestId: 'req_' + id, message: { id: 'msg_' + id, model, usage: { input_tokens: v[0], cache_creation_input_tokens: v[1] + v[2], cache_read_input_tokens: v[3], output_tokens: v[4], cache_creation: { ephemeral_5m_input_tokens: v[1], ephemeral_1h_input_tokens: v[2] }, ...extra } } });

// ① 价格：同一份用量（输入 1000、5 分钟写 2000、1 小时写 3000、缓存读 100 万、输出 500）在各模型上的手算答案
const V = [1000, 2000, 3000, 1000000, 500]; const rec = [1, ...V];
ok(near(U.costOf('claude-opus-5-5', rec), (1000 * 4 + 2000 * 5 + 3000 * 8 + 1e6 * 0.2 + 500 * 20) / 1e6), 'Opus 5.5：五项各按各的价 = $0.248', U.costOf('claude-opus-5-5', rec));
ok(near(U.costOf('claude-fable-5-2', rec), 0.296), 'Fable 5.2 = $0.296（缓存读 $0.20、输出 $40）', U.costOf('claude-fable-5-2', rec));
ok(near(U.costOf('claude-sonnet-5-5', rec), 0.124), 'Sonnet 5.5 = $0.124（缓存读 $0.10）', U.costOf('claude-sonnet-5-5', rec));
ok(near(U.costOf('claude-opus-5-6', rec), 0.248) && !U.PRICES['claude-opus-5-6'].est, 'Opus 5.6 = 和 5.5 同价 $0.248（12/21 官方价目表），不算推算价', U.costOf('claude-opus-5-6', rec));
ok(near(U.costOf('claude-sonnet-5-6', rec), 0.124) && U.PRICES['claude-sonnet-5-6'].fam === 'sonnet', 'Sonnet 5.6 = 和 5.5 同价 $0.124，记在 sonnet 一族', U.costOf('claude-sonnet-5-6', rec));
ok(near(U.costOf('claude-opus-4-8', rec), (1000 * 5 + 2000 * 6.25 + 3000 * 10 + 1e6 * 0.5 + 500 * 25) / 1e6), 'Opus 4.8：缓存读按输入的 0.1 倍 = $0.5', U.costOf('claude-opus-4-8', rec));
ok(near(U.costOf('claude-haiku-5-5', [1, 1000, 2000, 3000, 1000, 500]), 0.00121), 'Haiku 5.5（提示 ≤ 10 万）= $0.00121', U.costOf('claude-haiku-5-5', [1, 1000, 2000, 3000, 1000, 500]));
ok(near(U.costOf('claude-haiku-5-5|long', [1, 1000, 2000, 3000, 200000, 500]), 0.016), 'Haiku 5.5（提示 > 10 万）= $0.016', U.costOf('claude-haiku-5-5|long', [1, 1000, 2000, 3000, 200000, 500]));
ok(U.costOf('gemini-4-neon', rec) === null && U.costOf('<synthetic>', rec) === null, '没有价的模型给 null，不给 0');
ok(near(U.costOf('claude-opus-5-5|fast', rec), 0.496), '快速模式 = 2 倍价 $0.496', U.costOf('claude-opus-5-5|fast', rec));
ok(U.modelBase('claude-haiku-4-5-20251001') === 'claude-haiku-4-5' && U.modelBase('claude-opus-5-5[1m]') === 'claude-opus-5-5', '模型名去掉日期后缀和 [1m]');

// ② 读文件：同一条消息写了几行只算一次
const f1 = path.join(tmp, 'a.jsonl');
fs.writeFileSync(f1, asst('A', 'claude-opus-5-5', [3, 100, 0, 1000, 10]) + asst('A', 'claude-opus-5-5', [3, 100, 0, 1000, 50]) + asst('A', 'claude-opus-5-5', [3, 100, 0, 1000, 50])
  + line({ type: 'user', timestamp: TS('2026-12-10'), message: { content: 'hi' } }) + 'not json at all "usage"\n' + asst('B', 'claude-opus-5-5', [1, 0, 0, 0, 7]) + asst('Z', '<synthetic>', [0, 0, 0, 0, 0]));
let st = U.scanClaudeFile(f1, null);
let d = st.days['2026-12-10']['claude-opus-5-5'];
ok(JSON.stringify(d) === JSON.stringify([2, 4, 100, 0, 1000, 57]), '三行同一条消息只算一次、取 output 最大的（50），另一条另算；坏行、user 行、全 0 的 synthetic 不算', d);
ok(U.scanClaudeFile(f1, st) === st, '文件没变：原样返回、不重读');

// ②b 同一条消息后到的行 output 更小（乱序）：不能把大的换成小的；缓存层的 haiku 长提示 / 快速模式要在读文件这条路上也生效
const f1b = path.join(tmp, 'b.jsonl');
fs.writeFileSync(f1b, asst('D', 'claude-opus-5-5', [1, 0, 0, 0, 50]) + asst('D', 'claude-opus-5-5', [1, 0, 0, 0, 10])
  + asst('H1', 'claude-haiku-5-5', [1000, 0, 0, 200000, 500]) + asst('H2', 'claude-haiku-5-5', [1000, 0, 0, 1000, 500])
  + asst('F1', 'claude-opus-5-5', [1000, 0, 0, 0, 500], '2026-12-10', { speed: 'fast' }));
const sb = U.scanClaudeFile(f1b, null).days['2026-12-10'];
ok(sb['claude-opus-5-5'][5] === 50, '后到的行 output 更小：保留大的（50），不被小的（10）换掉', sb['claude-opus-5-5']);
ok(sb['claude-haiku-5-5|long'] && sb['claude-haiku-5-5|long'][4] === 200000 && sb['claude-haiku-5-5'][4] === 1000, '读文件这条路上：Haiku 5.5 提示 > 10 万的记进 long 档，短的留在普通档', Object.keys(sb));
ok(sb['claude-opus-5-5|fast'] && sb['claude-opus-5-5|fast'][5] === 500, '读文件这条路上：speed=fast 的记成「|fast」', Object.keys(sb));

// ③ 续读：追加一行更大的同一条消息 + 一条新消息 + 半行
const half = asst('C', 'claude-opus-5-5', [5, 0, 0, 0, 5]);
fs.appendFileSync(f1, asst('B', 'claude-opus-5-5', [1, 0, 0, 0, 20]) + asst('N', 'claude-sonnet-5-5', [2, 0, 0, 0, 2], '2026-12-11') + half.slice(0, 60));
const off0 = st.offset; st = U.scanClaudeFile(f1, st);
d = st.days['2026-12-10']['claude-opus-5-5'];
ok(JSON.stringify(d) === JSON.stringify([2, 4, 100, 0, 1000, 70]), '续读：跨两次读的同一条消息（B 的 output 7 → 20）换成大的、不重复', d);
ok(st.days['2026-12-11']['claude-sonnet-5-5'][1] === 2, '续读：新消息记进它自己的那一天');
ok(st.offset > off0 && st.offset < fs.statSync(f1).size, '半行没写完：不算，读到的位置停在它前面', { off: st.offset, size: fs.statSync(f1).size });
fs.appendFileSync(f1, half.slice(60)); st = U.scanClaudeFile(f1, st);
ok(st.days['2026-12-10']['claude-opus-5-5'][0] === 3 && st.offset === fs.statSync(f1).size, '半行补完以后才算，位置到文件尾', st.days['2026-12-10']);
const whole = U.scanClaudeFile(f1, null);
ok(JSON.stringify(whole.days) === JSON.stringify(st.days), '一次读完 = 分三次读完（合计一模一样）');
// 文件变短 = 被重写：从头来，不叠加
fs.writeFileSync(f1, asst('Q', 'claude-opus-5-5', [1, 0, 0, 0, 1])); st = U.scanClaudeFile(f1, st);
ok(JSON.stringify(st.days) === JSON.stringify({ '2026-12-10': { 'claude-opus-5-5': [1, 1, 0, 0, 0, 1] } }), '文件变短：丢掉旧小计、从头读', st.days);

// ④ 一行跨过 8 MB 读块：消息正好卡在块边界上
const f2 = path.join(tmp, 'big.jsonl'); const CH = 8 << 20;
const a1 = asst('X1', 'claude-fable-5-2', [1, 0, 0, 0, 100]); const a2 = asst('X2', 'claude-fable-5-2', [1, 0, 0, 0, 200]);
const junk = (n) => line({ type: 'user', message: { content: 'x'.repeat(n) } });
const j1 = junk(CH - 100 - 40); const pad = CH - 25 - Buffer.byteLength(j1);   // 让 a1 从块尾前 25 字节开始
fs.writeFileSync(f2, j1 + 'y'.repeat(Math.max(0, pad - 1)) + '\n' + a1 + junk(CH + 1000) + a2 + '{"type":"user"}');
const big = U.scanClaudeFile(f2, null);
ok(JSON.stringify(big.days['2026-12-10']['claude-fable-5-2']) === JSON.stringify([2, 2, 0, 0, 0, 300]), '消息跨 8 MB 读块边界、中间还隔着一行比读块还长的：照样一条不少', big.days);

// ⑤ 全量扫描：没价的模型记 token 不记钱；多文件；记录被清掉后历史还在
const root = path.join(tmp, 'projects'); fs.mkdirSync(path.join(root, 'p1/sub/subagents'), { recursive: true });
const cache = path.join(tmp, 'cache.json');
const t = Date.now(); const today = U.dayOf(t); const iso = (n) => new Date(t - n * 86400000).toISOString();
const mk = (id, model, v, ago) => line({ type: 'assistant', timestamp: iso(ago), requestId: 'r' + id, message: { id: 'm' + id, model, usage: { input_tokens: v[0], cache_creation_input_tokens: 0, cache_read_input_tokens: v[3], output_tokens: v[4] } } });
fs.writeFileSync(path.join(root, 'p1/s1.jsonl'), mk(1, 'claude-opus-5-5', [1000, 0, 0, 1000000, 500], 0) + mk(2, 'gemini-4-neon', [500, 0, 0, 0, 500], 0) + mk(3, 'claude-fable-5-2', [1000, 0, 0, 0, 1000], 2));
fs.writeFileSync(path.join(root, 'p1/sub/subagents/agent-1.jsonl'), mk(4, 'claude-haiku-4-5-20251001', [1000, 0, 0, 0, 1000], 0));
const r1 = U.scanAll({ root, codex: null, cache, now: t });
ok(r1.files === 2, '扫到两个文件（含 subagents 里的）', r1);
let rep = U.buildReport(U.loadCache(cache), { days: 7, now: t });
const last = rep.rows[6];
ok(last.day === today, '最后一行是今天');
const opus = (1000 * 4 + 1e6 * 0.2 + 500 * 20) / 1e6, haiku = (1000 * 1 + 1000 * 5) / 1e6, fable = (1000 * 8 + 1000 * 40) / 1e6;
ok(near(last.usd, opus + haiku, 1e-9), '今天 = Opus + Haiku 4.5（日期后缀去掉后认得）两笔手算之和，gemini 不进钱', { got: last.usd, want: opus + haiku });
ok(near(rep.rows[4].usd, fable, 1e-9), '两天前那一笔记在两天前', rep.rows[4]);
ok(rep.unpriced['gemini-4-neon'] === 1000 && rep.models.every((m) => m.model !== 'gemini-4-neon' || !m.priced), 'gemini 的 1000 token 记进「没折价」、不当 0 元', rep.unpriced);
ok(near(rep.sum.usd, rep.rows.reduce((a, r) => a + r.usd, 0)) && rep.sum.total === rep.rows.reduce((a, r) => a + r.total, 0), '合计 = 每天之和（钱和 token 各自核）');
ok(rep.rows.length === 7 && rep.rows[0].usd === 0 && rep.sum.activeDays === 2, '没用的日子补成 0，一共 7 行、有用量的 2 天', rep.sum.activeDays);
ok(rep.rows.every((r) => near(Object.values(r.fam).reduce((x, y) => x + y, 0), r.usd) && Object.values(r.famTok).reduce((x, y) => x + y, 0) === r.total), '每天：按模型系列拆的钱之和 = 当天的钱、拆的 token 之和 = 当天的 token（gemini 的 token 记在「other」）');
ok(rep.rows[6].famTok.other >= 500 + 500 && rep.rows[6].fam.other === undefined, 'gemini 的 token 进「other」系列的 token，但不进它的钱', [rep.rows[6].famTok, rep.rows[6].fam]);
// 记录被清理：文件删了，历史小计还在
fs.rmSync(path.join(root, 'p1/s1.jsonl')); U.scanAll({ root, codex: null, cache, now: t });
rep = U.buildReport(U.loadCache(cache), { days: 7, now: t });
ok(near(rep.rows[6].usd, opus + haiku, 1e-9) && near(rep.rows[4].usd, fable, 1e-9), '对话记录文件被清掉以后，已经数过的天数还在', rep.rows.map((r) => r.usd));
// 续读走缓存：追加一条，只多这一条
fs.appendFileSync(path.join(root, 'p1/sub/subagents/agent-1.jsonl'), mk(5, 'claude-sonnet-5-5', [1000, 0, 0, 0, 1000], 0));
U.scanAll({ root, codex: null, cache, now: t }); rep = U.buildReport(U.loadCache(cache), { days: 7, now: t });
ok(near(rep.rows[6].usd, opus + haiku + (1000 * 2 + 1000 * 10) / 1e6, 1e-9), '追加一条再扫：只多这一条的钱', rep.rows[6].usd);
ok(rep.meta.scanning === null && rep.meta.scannedAt > 0 && U.loadCache(cache).scan === null, '扫完：scan 标记清掉、记了完成时间');

// ⑥ 按本地时间分天：同一个 UTC 时刻，洛杉矶是前一天、上海是后一天
const dayIn = (tz) => spawnSync(process.execPath, ['-e', `import(${JSON.stringify(SRC)}).then(m=>console.log(m.dayOf(Date.parse('2026-12-13T03:00:00Z'))))`], { env: { ...process.env, TZ: tz }, encoding: 'utf8' }).stdout.trim();
ok(dayIn('America/Los_Angeles') === '2026-12-12' && dayIn('Asia/Shanghai') === '2026-12-13', '2026-12-13 03:00 UTC：洛杉矶算 12/12（前一晚）、上海算 12/13', [dayIn('America/Los_Angeles'), dayIn('Asia/Shanghai')]);

// ⑦ Codex：累计相减；累计倒退只重设基线
const cx = path.join(tmp, 'rollout.jsonl'); const ev = (ts, i, c, o) => line({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: i, cached_input_tokens: c, output_tokens: o } } } });
fs.writeFileSync(cx, ev(TS('2026-12-10'), 1000, 0, 100) + ev(TS('2026-12-10'), 3000, 1000, 150) + ev(TS('2026-12-10'), 3000, 1000, 150) + line({ timestamp: TS('2026-12-10'), type: 'event_msg', payload: { type: 'token_count', info: null } }) + ev(TS('2026-12-11'), 500, 0, 10) + ev(TS('2026-12-11'), 900, 100, 30));
const cs = U.scanCodexFile(cx, null);
ok(JSON.stringify(cs.days['2026-12-10'].unknown) === JSON.stringify([2, 2000 - 1000 + 1000, 1000, 150]), 'Codex：一天的量 = 累计之差（输入分「没命中缓存 / 命中」、输出）；重复的累计、info 为空的行不算', cs.days['2026-12-10'].unknown);
ok(JSON.stringify(cs.days['2026-12-11'].unknown) === JSON.stringify([1, 300, 100, 20]), 'Codex：累计倒退（500 < 3000）只重设基线、不记；之后照常相减', cs.days['2026-12-11'].unknown);

// ⑧ 缓存文件损坏 / 版本不对：当成空的，不崩
fs.writeFileSync(path.join(tmp, 'bad.json'), '{"v":99,'); ok(U.loadCache(path.join(tmp, 'bad.json')).v === 2 && Object.keys(U.loadCache(path.join(tmp, 'bad.json')).claude).length === 0, '缓存文件写坏：当空的');
ok(U.buildReport(U.loadCache(path.join(tmp, 'nope.json')), { days: 30 }).rows.length === 30, '没有缓存：照样出 30 天的空报告');

// ⑦b Codex：分叉出来的会话（第一条累计带着父会话的量）、压缩成 .zst 的 rollout、.jsonl 和 .zst 同时在 / 先读后压缩
const ev2 = (ts, tot, lastU) => line({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: tot[0], cached_input_tokens: tot[1], output_tokens: tot[2] }, ...(lastU ? { last_token_usage: { input_tokens: lastU[0], cached_input_tokens: lastU[1], output_tokens: lastU[2] } } : {}) } } });
const fk = path.join(tmp, 'fork.jsonl');
fs.writeFileSync(fk, ev2(TS('2026-12-10'), [73630000, 70000000, 100000], [5000, 4000, 200]) + ev2(TS('2026-12-10'), [73631000, 70000800, 100050], [1000, 800, 50]));
const fks = U.scanCodexFile(fk, null);
ok(JSON.stringify(fks.days['2026-12-10'].unknown) === JSON.stringify([2, 1200, 4800, 250]), 'Codex 分叉：第一条用这一回合自己的 last_token_usage（5000 / 4000 / 200），不把父会话的 7363 万记在分叉那天；第二条照常相减', fks.days);
// 第一条 token_count 还没出现前就被读过一次、之后才追加：追加进来的第一条仍然算「第一条」
const fk2 = path.join(tmp, 'fork2.jsonl'); fs.writeFileSync(fk2, line({ type: 'session_meta', payload: { id: 'x' } }));
let fs2 = U.scanCodexFile(fk2, null); ok(fs2.seen === false && Object.keys(fs2.days).length === 0, 'Codex：还没有 token_count 的文件读过一次，记着「还没见过」', fs2);
fs.appendFileSync(fk2, ev2(TS('2026-12-10'), [50000000, 49000000, 10000], [300, 200, 20])); fs2 = U.scanCodexFile(fk2, fs2);
ok(JSON.stringify(fs2.days['2026-12-10'].unknown) === JSON.stringify([1, 100, 200, 20]) && fs2.seen === true, 'Codex：分两次读，追加进来的第一条照样用 last_token_usage', fs2.days);
fs.appendFileSync(fk2, ev2(TS('2026-12-10'), [50000500, 49000100, 10030], [500, 100, 10])); fs2 = U.scanCodexFile(fk2, fs2);
ok(JSON.stringify(fs2.days['2026-12-10'].unknown) === JSON.stringify([2, 100 + 400, 200 + 100, 20 + 30]), 'Codex：第二条起回到累计相减（500 / 100 / 30 加上第一条的 100 / 200 / 20）', fs2.days);
// .zst：内容和 .jsonl 一样，读出来的天数必须一样；键是去掉 .zst 的路径
const cxd = path.join(tmp, 'codex-dir/2026/12/10'); fs.mkdirSync(cxd, { recursive: true });
const body = ev(TS('2026-12-10'), 1000, 0, 100) + ev(TS('2026-12-10'), 3000, 1000, 150) + ev(TS('2026-12-11'), 3600, 1000, 200);
const zf = path.join(cxd, 'rollout-z.jsonl.zst'); fs.writeFileSync(zf, zlib.zstdCompressSync(Buffer.from(body)));
const plainF = path.join(tmp, 'plain.jsonl'); fs.writeFileSync(plainF, body);
const zs = U.scanCodexFile(zf, null), ps = U.scanCodexFile(plainF, null);
ok(JSON.stringify(zs.days) === JSON.stringify(ps.days) && zs.zst === true && zs.offset === Buffer.byteLength(body), '.jsonl.zst 解开读出来的天数 = 同样内容的 .jsonl；读到的位置 = 解压后的长度', { z: zs.days, p: ps.days });
ok(U.scanCodexFile(zf, zs) === zs, '.zst 大小和修改时间没变：原样返回、不再解压');
const cxCache = path.join(tmp, 'cx-cache.json'); const cxRoot = path.join(tmp, 'cx-root'); fs.mkdirSync(cxRoot, { recursive: true });
U.scanAll({ root: cxRoot, codex: path.join(tmp, 'codex-dir'), cache: cxCache });
let cc = U.loadCache(cxCache);
ok(Object.keys(cc.codex).length === 1 && Object.keys(cc.codex)[0] === path.join(cxd, 'rollout-z.jsonl') && JSON.stringify(cc.codex[path.join(cxd, 'rollout-z.jsonl')].days) === JSON.stringify(ps.days), '全量扫描：只有 .zst 的 rollout 也读进来，缓存键是去掉 .zst 的路径', Object.keys(cc.codex));
// 同一个会话 .jsonl 和 .jsonl.zst 同时在：只算一份
fs.writeFileSync(path.join(cxd, 'rollout-z.jsonl'), body); U.scanAll({ root: cxRoot, codex: path.join(tmp, 'codex-dir'), cache: cxCache }); cc = U.loadCache(cxCache);
ok(Object.keys(cc.codex).length === 1 && JSON.stringify(cc.codex[path.join(cxd, 'rollout-z.jsonl')].days) === JSON.stringify(ps.days), '.jsonl 和 .jsonl.zst 同时在：只算一份、不翻倍', cc.codex);
// 先以 .jsonl 读过、之后被压缩（.jsonl 没了、只剩 .zst）：接着读，不重复
const cxd2 = path.join(tmp, 'codex-dir2/2026/12/10'); fs.mkdirSync(cxd2, { recursive: true }); const cxCache2 = path.join(tmp, 'cx-cache2.json');
const pj = path.join(cxd2, 'rollout-p.jsonl'); fs.writeFileSync(pj, ev(TS('2026-12-10'), 1000, 0, 100));
U.scanAll({ root: cxRoot, codex: path.join(tmp, 'codex-dir2'), cache: cxCache2 });
const more = ev(TS('2026-12-10'), 3000, 1000, 150); fs.writeFileSync(pj + '.zst', zlib.zstdCompressSync(Buffer.from(ev(TS('2026-12-10'), 1000, 0, 100) + more))); fs.rmSync(pj);
U.scanAll({ root: cxRoot, codex: path.join(tmp, 'codex-dir2'), cache: cxCache2 }); cc = U.loadCache(cxCache2);
ok(Object.keys(cc.codex).length === 1 && JSON.stringify(cc.codex[pj].days['2026-12-10'].unknown) === JSON.stringify([2, 2000, 1000, 150]), '先读 .jsonl、后来被压缩成 .zst：接着读压缩里新增的部分，不把前面的再算一遍', cc.codex[pj] && cc.codex[pj].days);

// ⑨ 命令行入口：路径里有空格（线上装在「Application Support」里）也要真的跑起来 —— 12/13 独立审查：用 URL.pathname 会把空格变成 %20，scan 什么都不做、退出码还是 0
const spDir = path.join(tmp, 'with space', 'Application Support'); fs.mkdirSync(spDir, { recursive: true });
fs.copyFileSync(SRC, path.join(spDir, 'usage.mjs'));
const spRoot = path.join(tmp, 'sp-root'); fs.mkdirSync(path.join(spRoot, 'p'), { recursive: true }); fs.writeFileSync(path.join(spRoot, 'p/a.jsonl'), asst('SP', 'claude-opus-5-5', [1000, 0, 0, 0, 1000], U.dayOf(Date.now()).replace(/^/, '')));
const spCache = path.join(tmp, 'sp-cache.json');
const spr = spawnSync(process.execPath, [path.join(spDir, 'usage.mjs'), 'scan', '--root', spRoot, '--no-codex', '--cache', spCache], { encoding: 'utf8', timeout: 60000 });
const spc = fs.existsSync(spCache) ? JSON.parse(fs.readFileSync(spCache, 'utf8')) : null;
ok(spr.status === 0 && spc && Object.keys(spc.claude).length === 1 && /"ok":true/.test(spr.stdout), '路径带空格：命令行 scan 真的读了文件并写出缓存（不是静默什么都没做）', { status: spr.status, out: spr.stdout.slice(0, 120), err: spr.stderr.slice(0, 120) });
ok(spawnSync(process.execPath, [path.join(spDir, 'usage.mjs'), 'scan', '--root', spRoot, '--no-codex', '--cache', spCache + '.2'], { encoding: 'utf8' }).stdout.includes('"errors":0'), '扫描结果里带 errors 计数（0）');

// ⑩ 尾巴：只给最近 3 天动过的文件留；老文件、被删的文件的尾巴清掉，缓存不会越长越大
const tRoot = path.join(tmp, 'tail-root'); fs.mkdirSync(path.join(tRoot, 'p'), { recursive: true }); const tCache = path.join(tmp, 'tail-cache.json'); const tf = path.join(tRoot, 'p/t.jsonl'); const tf2 = path.join(tRoot, 'p/t2.jsonl');
fs.writeFileSync(tf, asst('T1', 'claude-opus-5-5', [1, 0, 0, 0, 5]) + asst('T2', 'claude-opus-5-5', [1, 0, 0, 0, 5])); fs.writeFileSync(tf2, asst('T3', 'claude-opus-5-5', [1, 0, 0, 0, 5]));
const tNow = Date.now(); U.scanAll({ root: tRoot, codex: null, cache: tCache, now: tNow }); let tc = U.loadCache(tCache);
ok(Object.keys(tc.claude[tf].tail).length === 2, '刚写过的文件：留着尾巴（一个流式消息的几行跨两次读也认得出来）', tc.claude[tf]);
fs.rmSync(tf2); U.scanAll({ root: tRoot, codex: null, cache: tCache, now: tNow + 10 * 86400000 }); tc = U.loadCache(tCache);
ok(tc.claude[tf].tail === undefined && tc.claude[tf2].tail === undefined, '10 天后再扫：没变的老文件和已删的文件，尾巴都清掉', [tc.claude[tf].tail, tc.claude[tf2].tail]);
ok(tc.claude[tf].days && tc.claude[tf2].days && Object.keys(tc.claude[tf2].days).length === 1, '尾巴清掉不影响已数的天数（已删的文件的小计还在）', tc.claude[tf2]);

// ⑪ 读不了的文件：跳过，不让整次扫描失败；排在它后面的旧文件照样读到
const uRoot = path.join(tmp, 'unread-root'); fs.mkdirSync(path.join(uRoot, 'p'), { recursive: true }); const uCache = path.join(tmp, 'unread-cache.json');
const bad1 = path.join(uRoot, 'p/bad.jsonl'), good1 = path.join(uRoot, 'p/good.jsonl'), old1 = path.join(uRoot, 'p/old.jsonl');
fs.writeFileSync(bad1, asst('U1', 'claude-opus-5-5', [1, 0, 0, 0, 5])); fs.writeFileSync(good1, asst('U2', 'claude-opus-5-5', [1, 0, 0, 0, 5])); fs.writeFileSync(old1, asst('U3', 'claude-opus-5-5', [1, 0, 0, 0, 5]));
fs.utimesSync(old1, new Date(Date.now() - 5 * 86400000), new Date(Date.now() - 5 * 86400000)); fs.chmodSync(bad1, 0);
let ur = null, uerr = null; try { ur = U.scanAll({ root: uRoot, codex: null, cache: uCache }); } catch (e) { uerr = e; }
fs.chmodSync(bad1, 0o644); const uc = U.loadCache(uCache);
ok(!uerr && ur && ur.errors === 1 && Object.keys(uc.claude).length === 2 && uc.scan === null && uc.errors === 1, '一个读不了的文件（权限 000）：跳过并记一个错误；其余两个照样读、扫描标记清掉', { uerr: uerr && uerr.message, ur, keys: Object.keys(uc.claude) });

// ⑫ 价是推算的型号要点名（脚注里会列出来）
const eRoot = path.join(tmp, 'est-root'); fs.mkdirSync(path.join(eRoot, 'p'), { recursive: true }); const eCache = path.join(tmp, 'est-cache.json');
fs.writeFileSync(path.join(eRoot, 'p/e.jsonl'), mk('E1', 'claude-haiku-4-5-20251001', [1000, 0, 0, 0, 1000], 0) + mk('E2', 'claude-opus-5-5', [1000, 0, 0, 0, 1000], 0));
U.scanAll({ root: eRoot, codex: null, cache: eCache }); const er = U.buildReport(U.loadCache(eCache), { days: 7 });
ok(er.meta.est === true && JSON.stringify(er.meta.estModels) === JSON.stringify(['claude-haiku-4-5']), '价没有在文档里逐条核过的型号（Haiku 4.5）被点名；文档里写了价的（Opus 5.5）不算', er.meta.estModels);

// ⑬ 12/13 加：小时桶、GPT 价、Codex 按型号、「还剩多少等值额度」（手算答案）
const H1 = 3600000, NOW = Date.now(), agoMs = (k) => NOW - k * H1;
const asstAt = (id, model, v, ms, extra) => asst(id, model, v, '2026-12-10', extra).replace(TS('2026-12-10'), new Date(ms).toISOString());
{ // 小时桶：键是本地时间的「年-月-日T时」，同一条消息后来的行换到下一小时也只留一份；早于 hourCut 的不记
  const A = Date.UTC(2026, 11, 10, 20, 15), B = A + 2 * H1;                       // 两个不同的小时
  const hf = path.join(tmp, 'hours.jsonl'); fs.writeFileSync(hf, asstAt('HA', 'claude-opus-5-5', [1000, 0, 0, 0, 10], A) + asstAt('HB', 'claude-opus-5-5', [2000, 0, 0, 0, 20], B));
  const hs = U.scanClaudeFile(hf, null, { hourCut: U.hourOf(A) });
  ok(JSON.stringify(Object.keys(hs.hrs).sort()) === JSON.stringify([U.hourOf(A), U.hourOf(B)].sort()) && hs.hrs[U.hourOf(A)]['claude-opus-5-5'][1] === 1000 && hs.hrs[U.hourOf(B)]['claude-opus-5-5'][1] === 2000, '小时桶：两条消息落在各自那一小时', hs.hrs);
  ok(U.hourStart(U.hourOf(A)) <= A && A < U.hourStart(U.hourOf(A)) + H1 && Number.isNaN(U.hourStart('2026-12-10')), 'hourStart 和 hourOf 互逆（落在那一小时里）；认不得的键给 NaN');
  const hc = U.scanClaudeFile(hf, null, { hourCut: U.hourOf(B) });
  ok(Object.keys(hc.hrs).length === 1 && hc.hrs[U.hourOf(B)] && Object.keys(hc.days).length >= 1 && JSON.stringify(hc.days) === JSON.stringify(hs.days), '早于 hourCut 的小时不记，但按天的小计一份不少', hc);
  const hf2 = path.join(tmp, 'hours2.jsonl');                                   // 流式消息：先在 A 小时写了一行（output 10），后来在 B 小时又写了一行（output 40）
  fs.writeFileSync(hf2, asstAt('HX', 'claude-opus-5-5', [1000, 0, 0, 0, 10], A)); let h2 = U.scanClaudeFile(hf2, null, { hourCut: U.hourOf(A) });
  fs.appendFileSync(hf2, asstAt('HX', 'claude-opus-5-5', [1000, 0, 0, 0, 40], B)); h2 = U.scanClaudeFile(hf2, h2, { hourCut: U.hourOf(A) });
  ok(Object.keys(h2.hrs).length === 1 && h2.hrs[U.hourOf(B)]['claude-opus-5-5'][5] === 40 && h2.hrs[U.hourOf(B)]['claude-opus-5-5'][0] === 1, '同一条消息后来的行换到另一小时：旧小时的那份减掉，只在新小时留一份', h2.hrs);
  // 修剪：很久以后再扫，没再动的文件的小时桶清掉，天的小计还在
  const pr = path.join(tmp, 'prune-root'); fs.mkdirSync(path.join(pr, 'p'), { recursive: true }); const prc = path.join(tmp, 'prune.json'); const pf = path.join(pr, 'p/x.jsonl');
  fs.writeFileSync(pf, asstAt('PR', 'claude-opus-5-5', [1000, 0, 0, 0, 10], NOW - 3600000)); U.scanAll({ root: pr, codex: null, cache: prc, now: NOW }); let pc = U.loadCache(prc);
  ok(pc.claude[pf].hrs && Object.keys(pc.claude[pf].hrs).length === 1, '刚写的消息：小时桶有一份', pc.claude[pf]);
  U.scanAll({ root: pr, codex: null, cache: prc, now: NOW + 11 * 86400000 }); pc = U.loadCache(prc);
  ok(pc.claude[pf].hrs === undefined && Object.keys(pc.claude[pf].days).length === 1, '11 天后再扫：没动的文件的小时桶被修剪，天的小计还在', pc.claude[pf]);
}
{ // GPT 价：手算
  ok(near(U.costOfCodex('gpt-6.1-sol', [1, 1e6, 2e6, 5e5]), 2 * 1 + 0.1 * 2 + 10 * 0.5), 'gpt-6.1-sol：1M 新输入 $2 + 2M 缓存 $0.2 + 0.5M 输出 $5 = $7.2', U.costOfCodex('gpt-6.1-sol', [1, 1e6, 2e6, 5e5]));
  ok(near(U.costOfCodex('gpt-6.3-astra', [1, 1e6, 1e6, 1e6]), 8 + 0.4 + 40) && near(U.costOfCodex('GPT-6-Luna-2026-12-01', [1, 1e6, 1e6, 1e6]), 0.1 + 0.01 + 0.5), 'gpt-6.3-astra = $48.4；型号大小写和日期后缀不影响（gpt-6-luna = $0.61）');
  ok(U.costOfCodex('unknown', [1, 1, 1, 1]) === null && U.costOfCodex('gpt-5.1', [1, 1, 1, 1]) === null && U.costOfCodex('toString', [1, 1, 1, 1]) === null && U.gptPriceOf('__proto__') === null, '没标价的型号（含 unknown、旧型号、原型链上的名字）给 null，不给 0');
}
{ // Codex：型号跟着最近一条 turn_context；追加读时沿用；周百分比只在变了才记；别的限额、非周窗口不记
  const tc = (ts, model) => line({ timestamp: ts, type: 'turn_context', payload: { model } });
  const evr = (ts, i, c, o, rl) => line({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: i, cached_input_tokens: c, output_tokens: o } }, rate_limits: rl } });
  const wk = (u, r) => ({ limit_id: 'codex', primary: { used_percent: u, window_minutes: 10080, resets_at: r }, secondary: null });
  const cf = path.join(tmp, 'rollout-model.jsonl'); const t0 = agoMs(5), t1 = agoMs(4), t2 = agoMs(3), t3 = agoMs(2);
  const iso = (ms) => new Date(ms).toISOString();
  fs.writeFileSync(cf, tc(iso(t0), 'gpt-6.1-sol') + evr(iso(t0), 1000, 200, 50, wk(10, 1900000000)) + evr(iso(t1), 3000, 200, 90, wk(10, 1900000000)) + tc(iso(t2), 'gpt-6-luna') + evr(iso(t2), 4000, 1200, 120, wk(11, 1900000000)));
  let cm = U.scanCodexFile(cf, null, { hourCut: U.hourOf(t0) }); const dd = U.dayOf(t0);
  const sumDay = (d, m) => d[m] || [0, 0, 0, 0];
  const allDays = Object.values(cm.days).reduce((a, d) => { for (const [m, r] of Object.entries(d)) { a[m] = (a[m] || [0, 0, 0, 0]).map((x, i) => x + r[i]); } return a; }, {});
  ok(JSON.stringify(allDays['gpt-6.1-sol']) === JSON.stringify([2, 800 + 2000, 200, 90]) && JSON.stringify(allDays['gpt-6-luna']) === JSON.stringify([1, 0 + 0, 1000, 30]) , 'Codex 按型号记：前两条记在 gpt-6.1-sol 下（第 1 条 800 + 0，第 2 条 2000 新输入），换了 turn_context 后的第 3 条记在 gpt-6-luna 下', allDays);
  ok(JSON.stringify(cm.pct.map((x) => x[1])) === JSON.stringify([10, 11]) && cm.pct[0][2] === 1900000000, '周百分比：只在变了才记一条（10、10、11 → 10、11），带截止秒', cm.pct);
  ok(Object.keys(cm.hrs).length >= 1 && Object.values(cm.hrs).every((m) => Object.keys(m).every((k) => k.startsWith('gpt-'))), '小时桶也按型号分', cm.hrs);
  fs.appendFileSync(cf, evr(iso(t3), 5000, 1200, 150, wk(11, 1900000000))); cm = U.scanCodexFile(cf, cm, { hourCut: U.hourOf(t0) });
  const luna2 = Object.values(cm.days).reduce((a, d) => a + ((d['gpt-6-luna'] || [0, 0, 0, 0])[1]), 0);
  ok(cm.model === 'gpt-6-luna' && luna2 === 1000, '追加读：没有新的 turn_context 时沿用上次的型号（第 4 条记在 gpt-6-luna 下）', { model: cm.model, luna2 });
  ok(cm.pct.length === 2, '百分比没变的追加不多记', cm.pct);
  const cf2 = path.join(tmp, 'rollout-other.jsonl'); fs.writeFileSync(cf2, evr(iso(t0), 1000, 0, 10, { limit_id: 'codex_bengalfox', primary: { used_percent: 50, window_minutes: 10080, resets_at: 1900000000 } }) + evr(iso(t1), 2000, 0, 20, { limit_id: 'codex', primary: { used_percent: 7, window_minutes: 300, resets_at: 1800000000 }, secondary: { used_percent: 33, window_minutes: 10080, resets_at: 1900000000 } }) + evr(iso(t2), 3000, 0, 30, null));
  const co = U.scanCodexFile(cf2, null, { hourCut: U.hourOf(t0) });
  ok(JSON.stringify((co.pct || []).map((x) => x[1])) === JSON.stringify([33]), '别的限额（limit_id 不是 codex）不记；5 小时窗口不记；周窗口在 secondary 里也认；rate_limits 为 null 不记', co.pct);
  // 报告：Codex 美元按型号折，没标价的型号单列 token
  const rr = path.join(tmp, 'rep-codex'); fs.mkdirSync(rr, { recursive: true }); const rc = path.join(tmp, 'rep-codex.json');
  fs.writeFileSync(path.join(rr, 'rollout-r1.jsonl'), tc(iso(t0), 'gpt-6.1-sol') + evr(iso(t0), 1000000, 0, 0, null) + tc(iso(t1), 'gpt-9-mystery') + evr(iso(t1), 1500000, 0, 0, null));
  U.scanAll({ root: path.join(tmp, 'no-such-root'), codex: rr, cache: rc, now: NOW }); const rp = U.buildReport(U.loadCache(rc), { days: 7, now: NOW });
  ok(near(rp.sum.codexUsd, 2) && rp.sum.codexUnpriced === 500000 && near(rp.sum.allUsd, 2) && near(rp.sum.avg, 2 / 7) && rp.codexModels.length === 2 && rp.codexModels.find((m) => m.model === 'gpt-9-mystery').priced === false, 'Codex 折美元：1M × $2 = $2；没标价的型号 50 万 token 单列、不计美元；allUsd = Claude + Codex', { sum: rp.sum, cm: rp.codexModels });
}
{ // windowRemain：手算
  const T = new Date(2026, 11, 20, 11, 30).getTime();                          // 周窗口截止 12/20 11:30 → 起点 12/13 11:30
  const hrs = (o) => new Map(Object.entries(o)); const base = { resetsAt: T, minutes: 10080, now: new Date(2026, 11, 15, 12, 0).getTime() };
  const at = new Date(2026, 11, 14, 12, 10).getTime();
  const m = hrs({ '2026-12-13T10': 999, '2026-12-13T11': 10, '2026-12-14T09': 90, '2026-12-14T12': 20, '2026-12-14T13': 6, '2026-12-15T11': 4 });
  const r = U.windowRemain(m, { ...base, used: 50, at });
  ok(near(r.spentTo, 100 + 20) && near(r.after, 6 + 4) && near(r.spent, 130) && r.start === T - 7 * 86400000, '窗口起点 = 截止 − 7 天；起点所在那一小时（11 点）算进来、10 点不算；读数那一小时（12 点）算「到读数」、之后算「读数之后」', r);
  ok(near(r.cap, 240) && near(r.remain, 240 - 130) && r.state === 'ok', '已用 50%：到读数花了 $120 → 整周约 $240；还剩 = 240 − 已花 130 = $110（读数之后的 $10 要扣）', r);
  ok(U.windowRemain(m, { ...base, used: 4.9, at }).state === 'low' && U.windowRemain(m, { ...base, used: 4.9, at }).remain === null, '已用 4.9% < 5%：不估（remain 是 null，不是 0）');
  ok(U.windowRemain(m, { ...base, used: 5, at }).state === 'ok' && near(U.windowRemain(m, { ...base, used: 5, at }).cap, 2400), '已用恰好 5%：估（边界）');
  ok(U.windowRemain(m, { ...base, used: 100, at }).state === 'full' && U.windowRemain(m, { ...base, used: 100, at }).remain === 0 && U.windowRemain(m, { ...base, used: 130, at }).state === 'full', '已用 100% 以上：已用满，还剩 0');
  ok(U.windowRemain(new Map(), { ...base, used: 50, at }).state === 'none' && U.windowRemain(m, { ...base, used: NaN, at }).state === 'low', '记录里没有花费：none；读不出百分比（NaN）：当 low，不当 ok');
  const over = U.windowRemain(hrs({ '2026-12-14T12': 20, '2026-12-15T11': 500 }), { ...base, used: 50, at });
  ok(over.remain === 0 && near(over.cap, 40), '读数之后又花超了整周额度：还剩夹到 0，不出负数', over);
}
{ // 分组：和 limits.mjs 的 claudeLimits 同一套；取数文件的读法和 limits.mjs 的 tapWindows 同步
  const L = await import(pathToFileURL(path.join(HERE, '../limits.mjs')).href);
  const ld = path.join(tmp, 'limits-g'); fs.mkdirSync(ld, { recursive: true }); const nowS = Math.floor(NOW / 1000);
  const tap = (sid, o) => fs.writeFileSync(path.join(ld, 'claude-' + sid + '.json'), JSON.stringify({ at: NOW - (o.age || 0) * 60000, ...(o.account ? { account: o.account } : {}), rate_limits: { seven_day: { used_percentage: o.used, resets_at: o.reset }, ...(o.five ? { five_hour: { used_percentage: o.five, resets_at: nowS + 7200 } } : {}) } }));
  const X = nowS + 3 * 86400, Y = nowS + 5 * 86400;
  tap('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { account: 'main', used: 40, reset: X }); tap('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', { used: 38, reset: X, age: 3 }); tap('cccccccc-cccc-4ccc-8ccc-cccccccccccc', { used: 12, reset: Y }); tap('dddddddd-dddd-4ddd-8ddd-dddddddddddd', { account: 'alt', used: 70, reset: Y + 3600 }); fs.writeFileSync(path.join(ld, 'claude-broken00-0000.json'), '{nope');
  const taps = U.readTapFiles(ld); const g = U.tapGroups(taps); const lim = L.claudeLimits(ld, NOW);
  ok(taps.length === 4 && taps.every((t) => t.windows.length >= 1), '读取取数文件：4 个好的、坏的跳过', taps.length);
  ok(JSON.stringify([...new Set([...g.values()])].sort()) === JSON.stringify(lim.map((e) => e.id).sort()) && g.get('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb') === 'claude:main' && g.get('cccccccc-cccc-4ccc-8ccc-cccccccccccc').startsWith('claude:w'), '分组和 claudeLimits 的条目 id 一致：没标账号、截止时间和 main 相同的会话认给 main；没标又对不上的按截止时间自成一组', { mine: [...new Set(g.values())], theirs: lim.map((e) => e.id) });
  const rl = { five_hour: { used_percentage: 12.5, resets_at: 1900000100 }, seven_day: { used_percentage: 3, resets_at: 1900000200 } };
  ok(JSON.stringify(U.tapWindows(rl)) === JSON.stringify(L.tapWindows(rl)) && JSON.stringify(U.tapWindows({ seven_day: { used_percentage: 'x', resets_at: 1 } })) === JSON.stringify(L.tapWindows({ seven_day: { used_percentage: 'x', resets_at: 1 } })) && JSON.stringify(U.tapWindows(null)) === JSON.stringify(L.tapWindows(null)), 'tapWindows 和 limits.mjs 里的同一份读法给同样的结果（抄了一份，这里核同步）');
}
{ // 端到端：对话记录 → 缓存 → 还剩多少。手算：Opus 5.5 输入 $4 / 百万
  const L = await import(pathToFileURL(path.join(HERE, '../limits.mjs')).href);
  const S1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', S2 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', S3 = '99999999-9999-4999-8999-999999999999', S0 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const root = path.join(tmp, 'e2e-root'); fs.mkdirSync(path.join(root, 'proj', S1, 'subagents'), { recursive: true }); fs.mkdirSync(path.join(root, 'proj2'), { recursive: true });
  const M = (k, id, ms) => asstAt(id, 'claude-opus-5-5', [k * 1e6, 0, 0, 0, 0], ms);
  fs.writeFileSync(path.join(root, 'proj', S1 + '.jsonl'), M(1, 'e1', agoMs(6 * 24)) + M(2.5, 'e2', agoMs(30)) + M(1, 'e3', agoMs(5)));   // main：窗口前 $4（不算）、$10、$4（读数之前）
  fs.writeFileSync(path.join(root, 'proj', S1, 'subagents', 'agent-x.jsonl'), M(1, 'e4', agoMs(0.3)));                                      // main 的子 agent：$4，在读数之后
  fs.writeFileSync(path.join(root, 'proj2', S2 + '.jsonl'), M(5, 'e5', agoMs(20)));                                                      // alt：$20
  fs.writeFileSync(path.join(root, 'proj2', S3 + '.jsonl'), M(2, 'e6', agoMs(10)));                                                      // 没有取数文件：$8，认不到号
  const cx = path.join(tmp, 'e2e-codex'); fs.mkdirSync(cx, { recursive: true });
  const iso = (ms) => new Date(ms).toISOString(); const evc = (ms, i) => line({ timestamp: iso(ms), type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: i, cached_input_tokens: 0, output_tokens: 0 } } } });
  fs.writeFileSync(path.join(cx, 'rollout-e.jsonl'), line({ timestamp: iso(agoMs(30)), type: 'turn_context', payload: { model: 'gpt-6.1-sol' } }) + evc(agoMs(30), 1e6) + evc(agoMs(8), 2e6) + evc(agoMs(0.3), 3e6));   // 各 $2：读数前 $4、读数后 $2
  const cache = path.join(tmp, 'e2e.json'); U.scanAll({ root, codex: cx, cache, now: NOW }); const c = U.loadCache(cache);
  const ld = path.join(tmp, 'limits-e'); fs.mkdirSync(ld, { recursive: true }); const nowS = Math.floor(NOW / 1000), reset = nowS + 3 * 86400;
  const tap = (sid, o) => fs.writeFileSync(path.join(ld, 'claude-' + sid + '.json'), JSON.stringify({ at: o.at, ...(o.account ? { account: o.account } : {}), rate_limits: { seven_day: { used_percentage: o.used, resets_at: reset } } }));
  tap(S1, { account: 'main', used: 30, at: agoMs(1.5) }); tap(S2, { account: 'alt', used: 3, at: agoMs(1.5) });
  const claude = L.claudeLimits(ld, NOW); const codex = { id: 'codex', provider: 'codex', account: null, plan: 'pro', at: agoMs(1.5), windows: [{ key: 'week', used: 10, resetsAt: (nowS + 2 * 86400) * 1000 }] };
  const rem = U.buildRemain(c, { now: NOW, taps: U.readTapFiles(ld), claude, codex, name: (a) => a.toUpperCase() });
  const E = (id) => rem.entries.find((e) => e.id === id), W = (id) => E(id).windows[0];
  ok(rem.entries.length === 3 && E('claude:main').name === 'MAIN', '三条：main、alt、codex；名字走调用方给的 name', rem.entries.map((e) => e.id));
  ok(near(W('claude:main').spentTo, 14) && near(W('claude:main').after, 4) && near(W('claude:main').spent, 18), 'main 已花：窗口前那一笔（6 天前）不算；$10 + $4 在读数之前、子 agent 的 $4 在读数之后 → 到读数 $14、之后 $4', W('claude:main'));
  ok(near(W('claude:main').cap, 14 / 30 * 100) && near(W('claude:main').remain, 14 / 30 * 70 - 4) && W('claude:main').conf === 'thin', 'main：已用 30% → 整周约 $46.67；还剩 = 46.67 × 0.7 − 读数后的 $4 = $28.67；只有一个读数，标「仅供参考」', W('claude:main'));
  ok(W('claude:alt').state === 'low' && W('claude:alt').remain === null && near(W('claude:alt').spentTo, 20), 'alt 已用 3%：不估，但已花 $20 照样列出', W('claude:alt'));
  ok(near(W('codex').spentTo, 4) && near(W('codex').after, 2) && near(W('codex').cap, 40) && near(W('codex').remain, 40 - 6), 'Codex：到读数 $4、之后 $2；已用 10% → 整周约 $40；还剩 $34', W('codex'));
  ok(near(rem.attributed.usd, 4 + 10 + 4 + 4 + 20) && near(rem.attributed.loose, 8) && near(rem.attributed.share, 42 / 50), '近 7 天认得到号的比例：42 / 50（main 的 6 天前那笔 $4 也算；没有取数文件的 $8 单列）', rem.attributed);
  // 边际法：同一个号再加几个不同时刻、不同百分比的读数
  tap('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', { account: 'main', used: 10, at: agoMs(35) }); tap('ffffffff-ffff-4fff-8fff-ffffffffffff', { account: 'main', used: 20, at: agoMs(25) }); tap('77777777-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { account: 'main', used: 15, at: agoMs(10) });   // 最后这个是闲置会话的旧读数（比前面的低）
  fs.writeFileSync(path.join(root, 'proj', S1 + '.jsonl'), M(1, 'e1', agoMs(6 * 24)) + M(2.5, 'e2', agoMs(30)) + M(1, 'e3', agoMs(5)) + M(2.5, 'e7', agoMs(40)));   // 再加一笔更早的 $10
  U.scanAll({ root, codex: cx, cache, now: NOW }); const rem2 = U.buildRemain(U.loadCache(cache), { now: NOW, taps: U.readTapFiles(ld), claude: L.claudeLimits(ld, NOW), codex: null });
  const w2 = rem2.entries.find((e) => e.id === 'claude:main').windows[0];
  ok(rem2.entries.length === 2 && w2.points === 3 && w2.slope && w2.slope.from === 10 && w2.slope.to === 30, '读数点：35 小时前 10%、25 小时前 20%、1.5 小时前 30%，三个只升不降的点；没有 codex 就没有 codex 条', w2);
  ok(near(w2.slope.cap, 70) && near(w2.cap, 80) && near(w2.remain, 80 - 28) && near(w2.slope.remain, 70 * 0.7 - 4) && w2.disagree === false && w2.conf === 'ok', '边际法：10% → 30% 之间多花了 $24 − $10 = $14 → 整周约 $70；累计法 $24 ÷ 30% = $80；两个还剩 $52 / $45，差得不到 25%：算一致（conf ok）', w2);
  // 前半段花费算错了号的情形：最早的读数（41 小时前、12%）之前这个号其实没花钱，累计法会把后面的钱全算在这 12% 上
  fs.rmSync(path.join(ld, 'claude-ffffffff-ffff-4fff-8fff-ffffffffffff.json')); tap('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', { account: 'main', used: 12, at: agoMs(41) });
  const rem3 = U.buildRemain(U.loadCache(cache), { now: NOW, taps: U.readTapFiles(ld), claude: L.claudeLimits(ld, NOW), codex: null }); const w3 = rem3.entries.find((e) => e.id === 'claude:main').windows[0];
  ok(near(w3.slope.cap, 24 / 18 * 100) && w3.disagree === true && w3.conf === 'range', '两种算法差很多（累计 $52 vs 边际约 $89）：disagree，conf = range，界面给区间', w3);
  // 头尾读数只差 3 个百分点（17% → 20%）：差太小，边际法不算（slope 是 null），只用累计法
  tap('88888888-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { account: 'alt', used: 17, at: agoMs(20) }); tap(S2, { account: 'alt', used: 20, at: agoMs(1.5) });
  fs.writeFileSync(path.join(root, 'proj2', S2 + '.jsonl'), M(5, 'e5', agoMs(20)) + M(1, 'e8', agoMs(10)));
  U.scanAll({ root, codex: cx, cache, now: NOW }); const w4 = U.buildRemain(U.loadCache(cache), { now: NOW, taps: U.readTapFiles(ld), claude: L.claudeLimits(ld, NOW), codex: null }).entries.find((e) => e.id === 'claude:alt').windows[0];
  ok(w4.state === 'ok' && w4.slope === null && w4.points === 2 && near(w4.spentTo, 24) && w4.conf === 'thin', 'alt：读数 17% → 20% 只差 3 个百分点，边际法不算；累计法 $24 ÷ 20%', w4);
  ok(U.buildRemain(c, { now: NOW, taps: [], claude: [], codex: null }).entries.length === 0 && U.buildRemain(U.loadCache('/nonexistent-usage-cache'), { now: NOW }).entries.length === 0, '没有任何额度读数：没有条目（不报错）');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass} 项过、${fail} 项挂`); process.exit(fail ? 1 : 0);
