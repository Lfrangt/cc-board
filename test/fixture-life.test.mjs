/**
 * [INPUT]: 依赖 ./fixture-life.mjs（或命令行给的另一份，红阶段拿改坏的副本跑）；自己起一个马上退出的子进程当「死了的夹具」
 * [OUTPUT]: 逐项打印 ok / FAIL，最后一行「结果：N 过，M 没过」；全过退 0
 * [POS]: test/fixture-life.mjs 的已知答案测试（12/6 除草 U3）：寿命怎么算、一趟要多久、旧格式 / 读不懂 = 不知道、进程死了、剩的不够、途中到点。不起服务、不开浏览器，几秒
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/fixture-life.test.mjs [fixture-life.mjs 的路径]
import path from 'node:path'; import { spawn } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const MOD = path.resolve(process.argv[2] || path.join(HERE, 'fixture-life.mjs'));
const { NEED_FULL_S, NEED_ONE_S, lifeFields, needFor, pidAlive, judgeFixture, watchFixture } = await import(MOD);
let pass = 0, fail = 0;
const ok = (c, name, extra = '') => { if (c) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };
const J = JSON.stringify, NOW = Date.parse('2026-01-02T10:00:00Z'), S = 1000;

console.log('[1] 夹具的寿命：假会话的 sleep 和 T_UI_SECONDS 哪个先到');
const a = lifeFields({ fakeT0: NOW - 40 * S, fakeS: 1500, uiSeconds: 1500, now: NOW });
ok(a.born === NOW && a.deadline === NOW - 40 * S + 1500 * S, 'T_UI_SECONDS=1500：假会话先到点（它们早 40 秒起的）', J(a));
const b = lifeFields({ fakeT0: NOW - 40 * S, fakeS: 1500, uiSeconds: 600, now: NOW });
ok(b.deadline === NOW + 600 * S, 'T_UI_SECONDS=600（默认）：夹具服务先到点', J(b));
const c = lifeFields({ fakeT0: 0, fakeS: 1500, uiSeconds: 900, now: NOW });
ok(c.deadline === NOW + 900 * S, '没有假会话（fakeT0=0）：只看 T_UI_SECONDS', J(c));

console.log('\n[2] 这一趟要多久');
ok(needFor({}) === NEED_FULL_S * S && NEED_FULL_S >= 990, '整套：' + NEED_FULL_S + ' 秒（0.3.15–0.3.18 实测 16.0–16.5 分钟，不能比它短）', String(needFor({})));
ok(needFor({ UI_ONLY: 'eta' }) === NEED_ONE_S * S, '单跑一段（UI_ONLY）：' + NEED_ONE_S + ' 秒', String(needFor({ UI_ONLY: 'eta' })));
ok(needFor({ UI_NEED_S: '90' }) === 90 * S && needFor({ UI_ONLY: 'eta', UI_NEED_S: '2000' }) === 2000 * S, 'UI_NEED_S 给了就用它（单跑也一样）');
ok(needFor({ UI_NEED_S: 'abc' }) === NEED_FULL_S * S && needFor({ UI_NEED_S: '0' }) === NEED_FULL_S * S, 'UI_NEED_S 写坏 / 写 0：退回默认，不当成「不用时间」');

console.log('\n[3] 进程在不在');
const dead = spawn('/usr/bin/true'); const DP = dead.pid; await new Promise((r) => dead.on('exit', r)); await new Promise((r) => setTimeout(r, 100));
ok(pidAlive(process.pid) === true, '自己：在');
ok(pidAlive(DP) === false, '刚退出的子进程 ' + DP + '：不在');
ok(pidAlive(0) === false && pidAlive(1) === false && pidAlive(undefined) === false, '0 / 1 / 没写：当不在（不拿 0 去 kill，kill(0) 打整个进程组）');

console.log('\n[4] 判一份夹具');
const alive = () => true, gone = () => false;
const LEGACY = { url: 'http://127.0.0.1:4761/?k=x', home: '/h', pid: process.pid, sids: {} };   // 改之前 state.test 写的样子
const v = (fx, o = {}) => judgeFixture(fx, { now: NOW, needMs: 1200 * S, alive, ...o });
ok(v(LEGACY).verdict === 'unknown', '旧格式（没有 born / deadline）：不知道，不当成够用', J(v(LEGACY)));
ok(v({ ...LEGACY, born: NOW, deadline: NOW - 1 }).verdict === 'unknown', '到点比出生还早：读不懂 = 不知道');
ok(v({ ...LEGACY, born: String(NOW), deadline: String(NOW + 9e6) }).verdict === 'unknown', '写成字符串：读不懂 = 不知道');
ok(v({ ...LEGACY, born: NOW - 60 * S, deadline: NOW + 1400 * S }, { alive: gone }).verdict === 'dead', '进程不在了：dead（哪怕还没到点）');
const sh = v({ ...LEGACY, born: NOW - 400 * S, deadline: NOW + 1060 * S });
ok(sh.verdict === 'short' && sh.leftMs === 1060 * S && /1060 秒/.test(sh.msg) && /1200 秒/.test(sh.msg), '6 分多钟前起的（#140）：剩 1060 秒 < 整套 1200 秒 → short，说出剩多少、要多少', J(sh));
ok(v({ ...LEGACY, born: NOW - 30 * S, deadline: NOW - 1 }).verdict === 'short', '已经过点：short');
ok(v({ ...LEGACY, born: NOW - 30 * S, deadline: NOW + 1200 * S }).verdict === 'ok', '剩的正好等于要的：ok（边界算够）');
ok(v({ ...LEGACY, born: NOW - 30 * S, deadline: NOW + 1430 * S }).verdict === 'ok', '刚起的（剩 1430 秒）：ok');
ok(judgeFixture({ ...LEGACY, born: NOW - 30 * S, deadline: NOW + 300 * S }, { now: NOW, needMs: 240 * S, alive }).verdict === 'ok', '单跑一段只要 240 秒：剩 300 秒够');

console.log('\n[5] 途中看着');
const trip = (fx, o) => new Promise((resolve) => { const stop = watchFixture(fx, (why) => resolve(why), { every: 20, ...o }); setTimeout(() => { stop(); resolve(null); }, 300); });
ok(/到点/.test(await trip({ ...LEGACY, born: NOW, deadline: NOW + 5 * S }, { now: () => NOW + 6 * S, alive })), '过了 deadline：报「到点」');
ok(/没了/.test(await trip({ ...LEGACY, born: NOW, deadline: NOW + 900 * S }, { now: () => NOW, alive: gone })), '进程没了：报「没了」');
ok(await trip({ ...LEGACY, born: NOW, deadline: NOW + 900 * S }, { now: () => NOW, alive }) === null, '活着、没到点：不报');
let n = 0; const stop2 = watchFixture({ ...LEGACY, born: NOW, deadline: NOW + 1 }, () => n++, { every: 20, now: () => NOW + 5 * S, alive });
await new Promise((r) => setTimeout(r, 200)); stop2();
ok(n === 1, '只报一次（不每 5 秒刷一遍）', String(n));
let m = 0; const stop3 = watchFixture({ ...LEGACY, born: NOW, deadline: NOW + 1 }, () => m++, { every: 20, now: () => NOW + 5 * S, alive }); stop3();
await new Promise((r) => setTimeout(r, 100));
ok(m === 0, '停了表就不再报');

console.log(`\n结果：${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
