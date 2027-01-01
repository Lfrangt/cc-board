// 「审完了」什么时候忘掉（server.mjs 的 sweepProcessed）、重开过的窗口走自动收工哪条线（tidyDue）、存盘读回：从源码里取出那几段，拿假时钟、假文件跑，不起服务，一秒内。端到端在 state.test 的 [3p]。
// 用法：node test/processed.test.mjs [server.mjs 的路径]（mutants.mjs 给改坏版的路径）
// 起因（12/21）：窗口关掉重开时会话离墙几秒，服务当场把「审完了」删了；电脑自己记着、手机只认服务，两边对不上。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const src = fs.readFileSync(process.argv[2] || process.env.T_SERVER || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs'), 'utf8');
const fn = /^function sweepProcessed\(live, now\) \{\n[\s\S]*?^\}/m.exec(src);
const keep = /^const PROC_KEEP_MS = .*\|\| ([\d* ]+);/m.exec(src);
let n = 0, bad = 0;
const ok = (c, name, got) => { n++; if (!c) bad++; console.log((c ? '  ok   ' : '  FAIL ') + name + (c ? '' : '  → ' + JSON.stringify(got))); };
ok(fn && keep, '取得到 sweepProcessed 和 PROC_KEEP_MS', { fn: !!fn, keep: !!keep });
if (fn && keep) {
  const KEEP = keep[1].split('*').reduce((a, x) => a * Number(x), 1), DAY = 86400000, T = 1e12;
  const mk = (p) => { const m = new Map([['s', { at: 'A', seenAt: T, ...p }]]), saved = { n: 0 }; const sweep = new Function('processed', 'PROC_KEEP_MS', 'saveProcessed', fn[0] + '\nreturn sweepProcessed;')(m, KEEP, () => saved.n++); return { m, saved, on: (t) => sweep(new Set(['s']), t), off: (t) => sweep(new Set(), t), e: () => m.get('s') }; };
  ok(KEEP === 7 * DAY, '留 7 天', KEEP);
  let x = mk({}); x.off(T + 1000);
  ok(!x.e() && x.saved.n === 1, '从没上过墙的（页面载入时发来的旧账）：第一拍就删，存一次盘', x.e());
  x = mk({}); x.on(T); x.on(T + 60000);
  ok(x.e()?.seenAt === T && x.saved.n === 0, '一直在墙上：seenAt 不动、不写盘（自动收工的 10 分钟照常走）', x.e());
  x = mk({}); x.on(T); x.off(T + 1000); x.off(T + 5000);
  ok(x.e() && x.e().away === T + 1000 && x.saved.n === 1, '上过墙、离墙几秒：还在；离墙时间存一次盘，之后每拍不再写', { e: x.e(), saved: x.saved.n });
  x.on(T + 9000);
  ok(x.e() && x.e().at === 'A' && x.e().seenAt === T + 9000 && !x.e().away, '又回到墙上：还是那一次交付，seenAt 从回来那一刻重记', x.e());
  x.on(T + 20000);
  ok(x.e()?.seenAt === T + 9000, '回来以后一直在墙上：seenAt 不再往后推', x.e());
  x = mk({ wall: true }); x.off(T); x.off(T + KEEP);
  ok(!!x.e(), '离墙正好 7 天：还在（从盘上读回来的也算上过墙）', x.e());
  x.off(T + KEEP + 1);
  ok(!x.e() && x.saved.n === 2, '离墙超过 7 天：删（离墙、删各存一次盘）', { e: x.e(), saved: x.saved.n });
  x = mk({ wall: true, away: T - KEEP }); x.off(T + 1);
  ok(!x.e(), '服务重启读回来的带着离墙时间：7 天接着数，不从重启那一刻重来', x.e());
  x = mk({ wall: true }); x.off(T); x.on(T + 6 * DAY); x.off(T + 6 * DAY + 1000); x.off(T + 8 * DAY);
  ok(!!x.e(), '离墙 6 天回来过一次：7 天从最近一次离墙算起', x.e());
}
// ── 点过「审完了」以后又重开的窗口走哪条线（12/21 规则表审）：标记留着只给几台设备对账，不能把它从 24 小时线挪到 10 分钟线 ──
const cut = (re) => { const m = re.exec(src); return m && m[0]; };
const P = { span: cut(/^const tidySpan = .*$/m), mark: cut(/^function markProcessed\([^)]*\) \{\n[\s\S]*?^\}/m), save: cut(/^function saveProcessed\(\) \{\n[\s\S]*?^\}/m), sweep: fn && fn[0],
  due: cut(/^function tidyDue\(s, now\) \{\n[\s\S]*?^\}/m), io: cut(/^try \{\n  const j = JSON\.parse\(fs\.readFileSync\(PROCESSED_FILE[\s\S]*?^\} catch \{\}/m) };
const lost = Object.keys(P).filter((k) => !P[k]);
ok(!lost.length, '取得到 markProcessed、saveProcessed、sweepProcessed、tidyDue 和读盘那一段', lost);
if (!lost.length) {
  const MIN = 60000, H = 3600000, T = Date.parse('2026-12-21T10:00:00Z'), AT = new Date(T).toISOString(), SID = 'sess-0001';
  const world = (disk, t0 = T) => {
    const processed = new Map(), judged = new Map([[SID, { at: AT, v: { verdict: 'done' } }]]), file = { text: disk == null ? null : disk };
    const fake = { readFileSync: () => { if (file.text == null) throw new Error('ENOENT'); return file.text; }, writeFileSync: (_, t) => { file.text = t; }, renameSync: () => {} };
    const f = new Function('fs', 'processed', 'judged', 'PROC_T0', 'console', "const PROCESSED_FILE = 'p', READONLY = false, PROC_KEEP_MS = 7 * 86400000, snoozes = {}, judgeOn = () => true, TIDY_FAST_MS = 600000, TIDY_FYI_MS = 86400000, TIDY_REVIEW_MS = 86400000, TIDY_SMART_MS = 14400000, JUDGE_RETRY_MS = 3600000;\n"
      + Object.values(P).join('\n') + '\nreturn { sweepProcessed, tidyDue, saveProcessed, markProcessed };')(fake, processed, judged, t0, console);
    return { processed, file, on: (t) => f.sweepProcessed(new Set([SID]), t), off: (t) => f.sweepProcessed(new Set(), t),
      click: (t, at = AT) => { const c = f.markProcessed(SID, at, t, new Set([SID])); if (c) f.saveProcessed(); return c; }, undo: () => { processed.delete(SID); f.saveProcessed(); },
      line: (t, born) => { const d = f.tidyDue({ sid: SID, provider: 'claude', status: 'idle', done: true, result: 'x', digest: { need: 'review' }, resultAt: AT, lastAt: AT, statusAt: Math.max(T, born || 0), startedAt: born }, t); return d ? d.line : null; } };
  };
  const B0 = T - H, R = T + 5 * MIN;             // B0 = 交付之前就在跑的进程；R = 重开的时刻
  let w = world(); w.click(T + MIN); w.on(T + MIN);
  ok(w.line(T + 5 * MIN, B0) === null && w.line(T + 11 * MIN, B0) === 'fast', '没重开：点「审完了」满 10 分钟走 fast（照旧）', [w.line(T + 5 * MIN, B0), w.line(T + 11 * MIN, B0)]);
  w.off(T + 2 * MIN); w.on(T + 2 * MIN + 2000);
  ok(w.line(T + 13 * MIN, B0) === 'fast', '没重开、只是读会话漏了一拍：10 分钟线还在（只从回来那一刻重数）', w.line(T + 13 * MIN, B0));
  w = world(); w.click(T + MIN); w.on(T + MIN); w.off(T + 3 * MIN); w.on(R);
  ok(w.processed.get(SID) && w.line(R + 11 * MIN, R) === null && w.line(R + 23 * H, R) === null && w.line(R + 24 * H, R) === 'review', '点了「审完了」又重开：标记还在，10 分钟不收，24 小时才走 review', [w.line(R + 11 * MIN, R), w.line(R + 23 * H, R), w.line(R + 24 * H, R)]);
  ok(w.click(R + MIN) === false && w.line(R + 12 * MIN, R) === null, '页面重新载入、同一笔重发：不算又点了一次，照旧 24 小时', w.line(R + 12 * MIN, R));
  const w2 = world(w.file.text, R + MIN);
  ok(w2.processed.get(SID) && w2.line(R + 12 * MIN, R) === null && w2.line(R + 25 * H, R) === 'review', '重开以后服务又重启（读回 processed.json）：照旧 24 小时', { file: w.file.text, line: w2.line(R + 12 * MIN, R) });
  w = world(); w.click(T + MIN); w.on(T + MIN);
  ok(w.line(R + 11 * MIN, R) === null, '重开得快、服务一拍都没看到它离墙（刚重启的头 10 秒）：一样认得出重开过', w.line(R + 11 * MIN, R));
  w.undo(); ok(w.click(R + MIN) === true && w.line(R + 12 * MIN, R) === 'fast', '重开以后他撤销再点一次：新的一笔，10 分钟走 fast', w.line(R + 12 * MIN, R));
  const w5 = world(w.file.text, R + 2 * MIN);
  ok(w5.line(R + 13 * MIN, R) === 'fast', '重开以后才点的，服务重启读回来还是 fast', { file: w.file.text, line: w5.line(R + 13 * MIN, R) });
  w = world(); w.click(R + MIN);
  ok(w.line(R + 12 * MIN, R) === 'fast', '交付以后先重开、他后来才第一次点「审完了」：10 分钟走 fast（照旧）', w.line(R + 12 * MIN, R));
  const old = world(JSON.stringify({ [SID]: AT }), R);
  ok(old.line(R + 11 * MIN, B0) === 'fast' && old.line(R + 11 * MIN, R) === null, '老版本存的（没有点的时刻）：没重开的 fast，交付以后重开过的 24 小时', [old.line(R + 11 * MIN, B0), old.line(R + 11 * MIN, R)]);
  w = world(); w.click(T + MIN);
  ok(w.line(T + 12 * MIN, undefined) === null, '不知道进程哪刻起的：拿不准就不走 10 分钟线', w.line(T + 12 * MIN, undefined));
  // 标记只认点的那一次交付：旧标记配新交付不走 10 分钟线；清理那一拍真的接在每轮扫描里（端到端在 state.test 的 [3p]）
  w = world(); w.click(T + MIN, new Date(T - H).toISOString()); w.on(T + MIN);
  ok(w.line(T + 12 * MIN, B0) === null, '点的是上一次交付，之后又交付了一次：旧标记不算，10 分钟不收', w.line(T + 12 * MIN, B0));
  ok(/^\s*if \(Date\.now\(\) - PROC_T0 > 10000\) sweepProcessed\(/m.test(src), '每轮扫描都调 sweepProcessed（起服务 10 秒以后）', '没找到');
  // 启动时刻读坏了：一律当成重开过（12/21 独立审：秒、负数、"0" 会落到 10 分钟线）
  for (const [name, v] of [['秒', Math.floor(R / 1000)], ['秒的字符串', String(Math.floor(R / 1000))], ['毫秒的字符串', String(R)], ['0', 0], ['"0"', '0'], ['"1"', '1'], ['负数', -5], ['true', true], ['NaN', NaN], ['空串', ''], ['null', null], ['只有日期', '2026-12-01'], ['"pid 5"', 'pid 5'], ['对象', {}]]) {
    w = world(); w.click(T + MIN); w.on(T + MIN); const L = [w.line(R + 11 * MIN, v), w.line(R + 23 * H, v)];
    ok(L.every((x) => x === null), '启动时刻读成' + name + '：10 分钟不收，满 24 小时之前都不收', L);
  }
  // 进程没换、会话离过墙：超过 1 分钟算重开过，漏读几拍不算
  w = world(); w.click(T + MIN); w.on(T + MIN); w.off(T + 2 * MIN); w.on(T + 2 * MIN + 60000);
  ok(w.line(T + 14 * MIN, B0) === 'fast', '离墙正好 1 分钟就回来：不算重开，10 分钟线还在', w.line(T + 14 * MIN, B0));
  w = world(); w.click(T + MIN); w.on(T + MIN); w.off(T + 2 * MIN); w.on(T + 2 * MIN + 60001);
  ok(w.line(T + 14 * MIN, B0) === null && w.line(T + 25 * H, B0) === 'review', '离墙超过 1 分钟才回来、进程还是老的（/resume 走开又回来、旧窗格领回）：24 小时', [w.line(T + 14 * MIN, B0), w.line(T + 25 * H, B0)]);
  const w6 = world(w.file.text, T + 5 * MIN); w6.on(T + 5 * MIN);
  ok(w6.line(T + 16 * MIN, B0) === null && Object.entries(JSON.parse(w.file.text || '{}')).every(([k, v]) => typeof v === 'string' || k.length < 8), '离过墙这件事跟着存盘（_back，键名不到 8 个字符）：服务重启以后还是 24 小时', { file: w.file.text, line: w6.line(T + 16 * MIN, B0) });
  w.undo(); w.click(T + 6 * MIN);
  ok(w.line(T + 17 * MIN, B0) === 'fast', '回来以后他撤销再点一次：新的一笔，10 分钟走 fast', w.line(T + 17 * MIN, B0));
  w = world(); w.click(T); w.on(T); w.off(T + MIN); const j = JSON.parse(w.file.text || '{}'), extra = Object.keys(j).filter((k) => typeof j[k] !== 'string');
  ok(world(w.file.text).processed.get(SID)?.away === T + MIN, '离墙时间跟着存盘读回', w.file.text);
  ok(extra.length === 2 && extra.every((k) => k.length < 8), '盘上多出来两个键（_away、_click），都不到 8 个字符：老版本读到会跳过，回滚不出错', extra);
}
console.log(`\n结果：${n - bad} 过，${bad} 没过`); process.exit(bad ? 1 : 0);
