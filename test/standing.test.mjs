// standing.mjs（常设岗位名单）的已知答案测试：不起服务、不用 tmux、不用 node_modules。
// 用法：node test/standing.test.mjs [standing.mjs 的路径]（standing-mutants.mjs 拿改坏版的路径来跑）
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOD = path.resolve(process.argv[2] || path.join(HERE, '..', 'standing.mjs'));
const { parseStanding, readStanding, standingRole, missingLines, presentIds } = await import(pathToFileURL(MOD).href);

let pass = 0, fail = 0;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('  过 ' + name); } else { fail++; console.log('  红 ' + name + (extra ? '  → ' + extra : '')); } };
const J = (x) => JSON.stringify(x);

const A = 'aaaaaaaa-1111-4000-8000-000000000001', B = 'bbbbbbbb-2222-4000-8000-000000000002', C = 'cccccccc-3333-4000-8000-000000000003';
const HOME = '/fake/home';
// 假文件系统：路径 → 内容；不在表里的抛 ENOENT
const fsOf = (files) => (p) => { if (!(p in files)) { const e = new Error('no such file'); e.code = 'ENOENT'; throw e; } return files[p]; };

console.log('[1] config 校验');
{
  const r = parseStanding({ 学业: '~/Projects/school/现任.txt', duty: '/tmp/duty.txt' });
  ok(J(r) === J({ standing: { 学业: '~/Projects/school/现任.txt', duty: '/tmp/duty.txt' }, bad: 0 }), '好的两条（含汉字岗位名）都收下，bad 0', J(r));
  const r2 = parseStanding({ 'bad key!': '/x', 'a/b': '/x', '': '/x', ['x'.repeat(41)]: '/x', 'ok_.:-1': '/y' });
  ok(J(r2.standing) === J({ 'ok_.:-1': '/y' }) && r2.bad === 4, '岗位名带空格 / 叹号 / 斜杠、空的、超过 40 个字符 → 丢掉，计 4 条；_ . : - 数字可以', J(r2));
  ok(Object.keys(parseStanding({ ['学'.repeat(40)]: '/x' }).standing).length === 1 && parseStanding({ ['学'.repeat(41)]: '/x' }).bad === 1, '岗位名 40 个汉字可以，41 个不行');
  const r3 = parseStanding({ a: 'relative/path', b: '~x', c: 5, d: '/', e: '~/ok' });
  ok(J(r3.standing) === J({ e: '~/ok' }) && r3.bad === 4, '路径不是 ~/ 或 / 开头、不是字符串、只有一个 / → 丢掉', J(r3));
  ok([[1, 2], 'str', null, 7].every((v) => J(parseStanding(v)) === J({ standing: {}, bad: 1 })), '整键是数组 / 字符串 / null / 数字 → 当没写，bad 1');
  ok(J(parseStanding(undefined)) === J({ standing: {}, bad: 0 }), '没写这个键 → 空表，bad 0');
  ok(J(parseStanding({})) === J({ standing: {}, bad: 0 }), '空对象 → 空表，bad 0');
}

console.log('[2] readStanding');
{
  const files = { [HOME + '/s/学业.txt']: 'win-3e [abc123]\n会话 ' + A + '\n' };
  const r = readStanding({ 学业: '~/s/学业.txt' }, fsOf(files), HOME);
  ok(r.ok === true && r.roles.length === 1 && r.roles[0].role === '学业' && r.roles[0].file === '~/s/学业.txt' && r.roles[0].name === 'win-3e' && J(r.roles[0].ids) === J([A]),
    '正常两行文件：~/ 换成 home，窗口名到 [ 前为止，会话号一个', J(r));
  const names = ['win-a1（总管）\n' + A, 'win-a2(x)\n' + A, 'win-a3[x]\n' + A].map((t) => readStanding({ r: '/f' }, fsOf({ '/f': t }), HOME).roles[0].name);
  ok(J(names) === J(['win-a1', 'win-a2', 'win-a3']), '窗口名到 （ / ( / [ 为止', J(names));
  const miss = readStanding({ 值班: '/no/such.txt' }, fsOf({}), HOME);
  ok(miss.ok === false && /值班/.test(miss.err) && miss.err.includes('/no/such.txt') && /ENOENT/.test(miss.err), '文件不在 → ok false，err 写明岗位、文件、原因', J(miss));
  const empty = readStanding({ 值班: '/e.txt' }, fsOf({ '/e.txt': '' }), HOME);
  ok(empty.ok === false && /值班/.test(empty.err) && empty.err.includes('/e.txt') && /没有会话号/.test(empty.err), '空文件 → ok false，写明没有会话号', J(empty));
  const noid = readStanding({ 值班: '/n.txt' }, fsOf({ '/n.txt': 'win-9f\n会话 还没定\n' }), HOME);
  ok(noid.ok === false && /没有会话号/.test(noid.err), '有窗口名、没有会话号 → ok false', J(noid));
  const two = readStanding({ r: '/t.txt' }, fsOf({ '/t.txt': 'w\n' + A + '\n旧的 ' + B + '\n又写一遍 ' + A + '\n' }), HOME);
  ok(two.ok && J(two.roles[0].ids) === J([A, B]), '一个文件里两个会话号（重复的去掉）都收下', J(two));
  const up = readStanding({ r: '/u.txt' }, fsOf({ '/u.txt': 'w\n' + A.toUpperCase() + '\n' }), HOME);
  ok(up.ok && J(up.roles[0].ids) === J([A]), '大写会话号 → 小写化', J(up));
  const big = readStanding({ r: '/b.txt' }, fsOf({ '/b.txt': 'w\n' + A + '\n' + 'x'.repeat(70000) + '\n' + B + '\n' }), HOME);
  ok(big.ok && J(big.roles[0].ids) === J([A]), '超过 64 KB：64 KB 以后的会话号不算', J(big.roles && big.roles[0]));
  const bigOnly = readStanding({ r: '/b2.txt' }, fsOf({ '/b2.txt': 'w\n' + 'x'.repeat(70000) + '\n' + B + '\n' }), HOME);
  ok(bigOnly.ok === false && /没有会话号/.test(bigOnly.err), '会话号只在 64 KB 以后 → 当没有会话号', J(bigOnly));
  const one = readStanding({ a: '/a.txt', b: '/missing.txt' }, fsOf({ '/a.txt': 'w\n' + A }), HOME);
  ok(one.ok === false && one.err.includes('/missing.txt') && /「b」/.test(one.err), '两个岗位里一个读不了 → 整份 ok false，err 指着读不了的那个', J(one));
  const both = readStanding({ a: '/a.txt', b: '/b.txt' }, fsOf({ '/a.txt': 'wa\n' + A, '/b.txt': 'wb\n' + B }), HOME);
  ok(both.ok && J(both.roles.map((x) => [x.role, x.ids])) === J([['a', [A]], ['b', [B]]]), '两个岗位各读各的', J(both));
  ok(J(readStanding({}, fsOf({}), HOME)) === J({ ok: true, err: '', roles: [] }) || (readStanding({}, fsOf({}), HOME).ok === true && readStanding({}, fsOf({}), HOME).roles.length === 0), '空 conf → ok true，roles 空');
  const notTilde = readStanding({ r: '/x~/y.txt' }, fsOf({ '/x~/y.txt': A }), HOME);
  ok(notTilde.ok, '只把开头的 ~/ 换成 home，中间的 ~/ 不动', J(notTilde));
}

console.log('[3] standingRole');
{
  const r = readStanding({ 学业: '/a.txt', 值班: '/b.txt' }, fsOf({ '/a.txt': 'w\n' + A, '/b.txt': 'w\n' + B }), HOME);
  ok(standingRole(A, r) === '学业' && standingRole(B, r) === '值班', '命中：返回岗位名');
  ok(standingRole(A.toUpperCase(), r) === '学业', '会话号大写也认');
  ok(standingRole(C, r) === null && standingRole('', r) === null && standingRole(undefined, r) === null, '不在名单 / 空 / undefined → null');
  ok(standingRole(A, { ok: false, err: 'x', roles: [{ role: '学业', ids: [A] }] }) === null && standingRole(A, null) === null, 'r 不 ok（或没有）→ null');
}

console.log('[4] missingLines');
{
  const r = readStanding({ 学业: '/a.txt', 值班: '/b.txt' }, fsOf({ '/a.txt': 'w\n' + A + '\n' + C, '/b.txt': 'w\n' + B }), HOME);
  const T0 = Date.UTC(2026, 11, 11, 3, 0, 0), memo = new Map();
  const l1 = missingLines(r, new Set([C]), T0, memo);
  ok(J(l1) === J(['tidy-standing-missing 2026-12-11T03:00:00.000Z 学业 aaaaaaaa 名单里的会话不在墙上（/a.txt）', 'tidy-standing-missing 2026-12-11T03:00:00.000Z 值班 bbbbbbbb 名单里的会话不在墙上（/b.txt）']),
    'memo 空（刚启动）第一次就出；墙上有的（C）不出；两个岗位各出各的；字样固定', J(l1));
  ok(missingLines(r, new Set([C]), T0 + 60000, memo).length === 0 && missingLines(r, [C], T0 + 24 * 3600000 - 1, memo).length === 0, '24 小时内不重复');
  const l3 = missingLines(r, new Set([C]), T0 + 24 * 3600000, memo);
  ok(l3.length === 2 && l3[0].startsWith('tidy-standing-missing 2026-12-12T03:00:00.000Z 学业 aaaaaaaa '), '满 24 小时再出一次', J(l3));
  const m2 = new Map();
  ok(missingLines(r, new Set([A.toUpperCase(), B, C]), T0, m2).length === 0 && m2.size === 0, '都在墙上（墙上的会话号大写也认）→ 不出、不记 memo');
  const m3 = new Map(); missingLines(r, new Set([A, C]), T0, m3);
  const l4 = missingLines(r, new Set([C]), T0 + 1000, m3);
  ok(l4.length === 1 && /学业 aaaaaaaa/.test(l4[0]), 'A 先在墙上、后来不在了 → 那时才出它那一行（B 已经出过不再出）', J(l4));
  const shared = readStanding({ 学业: '/a.txt', 备岗: '/c.txt' }, fsOf({ '/a.txt': 'w\n' + A, '/c.txt': 'w\n' + A }), HOME);
  ok(missingLines(shared, new Set(), T0, new Map()).length === 2, '同一个会话号在两个岗位里 → 各出一行（按岗位 + 会话号记）');
  const m5 = new Map();
  ok(missingLines({ ok: false, err: 'x', roles: [{ role: '学业', file: '/a.txt', ids: [A] }] }, new Set(), T0, m5).length === 0 && m5.size === 0 && missingLines(null, [], T0, m5).length === 0, 'r 不 ok → 不出');
  ok(missingLines({ ok: true, err: '', roles: [] }, new Set(), T0, new Map()).length === 0, '空名单 → 不出');
}

console.log('[5] presentIds（不在墙上去抖）+ missingLines');
{
  const r = readStanding({ 学业: '/a.txt' }, fsOf({ '/a.txt': 'w\n' + A }), HOME);
  const S0 = Date.UTC(2026, 11, 11, 3, 0, 0), memo = new Map(), seen = new Map();
  const tick = (live, t) => missingLines(r, presentIds(r, live, t, seen, S0), t, memo);
  // 服务起来头 10 秒：名单里的全算在墙上
  ok(tick([], S0).length === 0 && tick([], S0 + 5000).length === 0 && tick([], S0 + 9999).length === 0 && memo.size === 0, '服务起来头 10 秒，A 一直不在 → 不出');
  ok(J([...presentIds(r, [], S0 + 1000, new Map(), S0)]) === J([A]), '头 10 秒 presentIds 返回名单里全部会话号');
  ok(J([...presentIds(r, [], S0 + 5000, new Map([[A, S0 - 60000]]), S0)]) === J([A]), '头 10 秒：seen 里 A 早就不在满 10 秒了，也照样算在墙上（宽限不看 seen）');
  ok(tick([], S0 + 10000).length === 1, '服务起来满 10 秒、A 从没在墙上 → 出');
  // 不在一拍又回来
  const m2 = new Map(), s2 = new Map(), T = S0 + 60000;
  const t2 = (live, t) => missingLines(r, presentIds(r, live, t, s2, S0), t, m2);
  ok(t2([A], T).length === 0 && t2([], T + 1200).length === 0 && t2([A.toUpperCase()], T + 2400).length === 0 && m2.size === 0, '在墙上 → 不在一拍（读坏）→ 又回来：不出、不记 memo');
  ok(!s2.has(A), '回到墙上 → seen 里删掉它（上一段不在的时间不留到下一段）');
  // 又不在了：从 T + 5000（第一次不在）算起
  ok(t2([], T + 5000).length === 0 && t2([], T + 5000 + 9999).length === 0, '又不在了，从第一次不在起不满 10 秒 → 不出');
  ok(s2.get(A) === T + 5000, 'seen 记的是第一次不在的时间，之后不在的拍子不改它', String(s2.get(A)));
  const l3 = t2([], T + 5000 + 10000);
  ok(l3.length === 1 && /学业 aaaaaaaa/.test(l3[0]), '从第一次不在起连续不在满 10 秒 → 出一行', J(l3));
  ok(t2([A], T + 20000).length === 0 && t2([], T + 21000).length === 0 && t2([], T + 21000 + 10000).length === 0 && t2([], T + 3600000).length === 0, '回来以后又不在、又满 10 秒 → 24 小时内不再出（memo）');
  ok(t2([], T + 5000 + 10000 + 24 * 3600000).length === 1, '满 24 小时、还不在 → 再出');
  ok(J([...presentIds(r, [C], T, new Map(), S0)].sort()) === J([A, C]), '名单外的会话照样算在墙上的里面（交给 missingLines 不影响）；A 第一次不在，还在宽限里');
  ok(J([...presentIds(r, [C], T, new Map([[A, T - 10000]]), S0)].sort()) === J([C]), '名单外的 C 在；A 第一次不在已满 10 秒 → 不算在墙上');
  ok(J([...presentIds({ ok: false, err: 'x', roles: [] }, [A], T, new Map(), S0)]) === J([A]), 'r 不 ok → 只有这一拍在墙上的');
  const s3 = new Map(); presentIds(r, [C], T, s3, S0);
  ok(J([...s3.keys()]) === J([A]), 'seen 只记名单里的会话号（名单外的 C 不记）', J([...s3.keys()]));
  const s4 = new Map([[B, T - 5000], [C, T - 1000]]); presentIds(r, [], T, s4, S0);
  ok(J([...s4.keys()]) === J([A]), '名单里已经没有的会话号从 seen 里删掉', J([...s4.keys()]));
  const s5 = new Map(); presentIds(r, [], T, s5, S0); presentIds({ ok: false, err: 'x', roles: [] }, [], T + 1200, s5, S0);
  ok(s5.size === 0, 'r 不 ok（名单读坏）→ seen 清空，恢复后从头算', J([...s5.keys()]));
}

console.log('[5b] presentIds：从第一次不在算起（复审「重点 1」的 B / C / D）');
{
  const r = readStanding({ 学业: '/a.txt' }, fsOf({ '/a.txt': 'w\n' + A }), HOME);
  const S0 = Date.UTC(2026, 11, 11, 3, 0, 0), T = S0 + 60000, STEP = 1200;
  // 一段时间线：[[时间, 墙上的会话号]]，返回每一拍出的行数
  const run = (ticks) => { const seen = new Map(), memo = new Map(); return ticks.map(([t, live]) => [t, missingLines(r, presentIds(r, live, t, seen, S0), t, memo).length]); };
  const onWall = (from, to) => { const o = []; for (let t = from; t <= to; t += STEP) o.push([t, [A]]); return o; };
  const away = (from, to) => { const o = []; for (let t = from; t <= to; t += STEP) o.push([t, []]); return o; };
  const firstOut = (res) => { const x = res.find(([, n]) => n > 0); return x ? x[0] - T : null; };

  // C 真不在：最后一次在墙上是 T + 19.2 秒，之后一直不在（1.2 秒一拍）
  {
    const res = run([...onWall(T, T + 19200), ...away(T + 20400, T + 60000)]);
    const at = firstOut(res);
    ok(at === 31200, 'C 真不在：第一次不在是 20.4 秒，满 10 秒后那一拍（31.2 秒）出', String(at));
    ok(at !== null && at - 20400 >= 10000 && at - STEP - 20400 < 10000, 'C：出的那一拍离第一次不在 ≥ 10 秒，前一拍 < 10 秒', String(at));
    ok(res.filter(([, n]) => n > 0).length === 1, 'C：只出一行', J(res.filter(([, n]) => n > 0)));
  }
  // B 主循环卡了 15 秒没调 presentIds，恢复后第一拍正好不在（会话登记读坏），下一拍又回来
  {
    const res = run([...onWall(T, T + 13200), [T + 28200, []], [T + 29400, [A]], ...onWall(T + 30600, T + 60000)]);
    ok(firstOut(res) === null, 'B：卡了 15 秒、恢复后第一拍不在、下一拍回来 → 不出', J(res.filter(([, n]) => n > 0)));
  }
  {
    const res = run([...onWall(T, T + 13200), ...away(T + 28200, T + 60000)]);
    ok(firstOut(res) === 28200 + 10800, 'B 之后真的一直不在 → 从恢复后第一次不在（28.2 秒）起满 10 秒才出（39.0 秒）', String(firstOut(res)));
  }
  // D 中间 20 秒没调（名单读坏被缓存、读不到会话登记那几拍不数），恢复那拍不在
  {
    const res = run([...onWall(T, T + 13200), [T + 33200, []], ...onWall(T + 34400, T + 60000)]);
    ok(firstOut(res) === null, 'D：中间 20 秒没调、恢复那拍不在、下一拍回来 → 不出', J(res.filter(([, n]) => n > 0)));
  }
  {
    // D 的另一种来路：中间那几拍名单读坏，调用方拿着不 ok 的名单照样调了
    const seen = new Map(), memo = new Map(); const bad = { ok: false, err: 'x', roles: [] }; let n = 0;
    for (let t = T; t <= T + 13200; t += STEP) n += missingLines(r, presentIds(r, [A], t, seen, S0), t, memo).length;
    for (let t = T + 14400; t <= T + 33200; t += STEP) presentIds(bad, [A], t, seen, S0);
    n += missingLines(r, presentIds(r, [], T + 34400, seen, S0), T + 34400, memo).length;
    n += missingLines(r, presentIds(r, [A], T + 35600, seen, S0), T + 35600, memo).length;
    ok(n === 0, 'D′：名单读坏 20 秒（照样调了、名单不 ok），恢复那拍不在 → 不出', String(n));
  }
}

console.log('[6] config 写错也当读不懂');
{
  const files = { '/a.txt': 'w\n' + A };
  const bad = readStanding({ 学业: '/a.txt' }, fsOf(files), HOME, 1);
  ok(bad.ok === false && bad.err === 'config 的 org.standing 有 1 条写错' && standingRole(A, bad) === null, '是：bad 1（另一条写错丢掉了）→ ok false，err「config 的 org.standing 有 1 条写错」，名单里的也不认', J(bad));
  const bad2 = readStanding({}, fsOf({}), HOME, 3);
  ok(bad2.ok === false && /有 3 条写错/.test(bad2.err), '是：整份都写错（剩下空表、bad 3）→ 照样 ok false', J(bad2));
  const p = parseStanding('str'); const bad3 = readStanding(p.standing, fsOf({}), HOME, p.bad);
  ok(bad3.ok === false && /有 1 条写错/.test(bad3.err), '是：整个键不是对象（bad 1）→ ok false', J(bad3));
  const good = readStanding({ 学业: '/a.txt' }, fsOf(files), HOME, 0);
  ok(good.ok === true && standingRole(A, good) === '学业', '否：bad 0 → 照常读', J(good));
  ok(readStanding({ 学业: '/a.txt' }, fsOf(files), HOME).ok === true, '否：不给 bad（老调用法）→ 照常读');
}
console.log(`standing.test：${pass} 过 / ${fail} 红`);
process.exit(fail ? 1 : 0);
