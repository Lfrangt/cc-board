// 改坏版（mutants.mjs）跟不跟得上 server.mjs：几秒跑完，不起服务、不排锁，test-tree 会自动发现它。
// 用法：node test/mutants-sync.test.mjs [仓库根]（默认本文件上一层；可以指着沙盒副本跑）
//       node test/mutants-sync.test.mjs <某份 mutants.mjs>：拿它代替仓库里的 test/mutants.mjs，其余照旧读仓库（test/mutants.mjs 第四格写 mutants-sync.test.mjs 的改坏版这样交进来）
// 来历（12/5）：踩坑记录里反复出现两种「改坏版白跑」——
//   1. server.mjs 改了一行，mutants.mjs 里那条原文没跟着改：mutants.mjs 启动就 throw，整批不跑（它自己的 585 行守着，但要跑全套才知道）；
//   2. server.mjs 新 import 了一个 ./x.mjs，mutants.mjs 的两份拷贝清单没加：每个改坏版的服务都在 import 那行崩，整批「红」却红在同一个错上。
//   602 行的注释写过第 2 条，12/4 加 firstprompt.mjs 时照样漏了。文字拦不住，所以写成检查。
//   3. 同一个新模块没进 build.sh 的拷贝表：./build.sh update 上线后服务起不来（第 3 节守着）。
//   5. test/ 下往 tmp、.tmp 里 mkdtempSync 之前没先建那一层（12/16 Astra 审 6：push.test --mutants 在新工作树里 ENOENT，第 5 节守着）。
//   4. 原版基线没过时 mutants.mjs 留下临时目录（12/16 Astra 复审第 7 条，第 4 节守着）：原来先建 test/.tmp/mutants-XXXXXX、拷 24 个文件再跑基线，基线红了 process.exit(1) 跳过收尾。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';

const ARG = process.argv[2], MFILE = ARG && ARG.endsWith('.mjs') ? path.resolve(ARG) : null;
const ROOT = path.resolve(ARG && !MFILE ? ARG : path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
let pass = 0; const fails = [];
const ok = (cond, msg) => { if (cond) pass++; else { fails.push(msg); console.log('  FAIL ' + msg); } };

const m = MFILE ? fs.readFileSync(MFILE, 'utf8') : read('test/mutants.mjs');
// 只切出 MUTANTS 的字面量求值，不 import mutants.mjs（import 会真的开跑整批）
const a = m.indexOf('const MUTANTS = {'), b = m.indexOf('\n};', a);
if (a < 0 || b < 0) { console.log('  FAIL 在 test/mutants.mjs 里找不到 const MUTANTS = { … }; 读不懂就停'); process.exit(1); }
const MUTANTS = Function('"use strict"; return ' + m.slice(a + 'const MUTANTS = '.length, b + 2))();
const names = Object.keys(MUTANTS);
ok(names.length > 0, 'MUTANTS 是空的：切片切错了');

// 1. 每条原文在目标文件里恰好一次，替换后确实变了
const SRC = {};
for (const [name, [x, y, f = 'server.mjs']] of Object.entries(MUTANTS)) {
  SRC[f] ??= fs.existsSync(path.join(ROOT, f)) ? read(f) : null;
  if (SRC[f] === null) { ok(false, `${name}：目标文件 ${f} 不存在`); continue; }
  const n = SRC[f].split(x).length - 1;
  ok(n === 1, `${name}：原文在 ${f} 里出现 ${n} 次（应当正好 1 次）`);
  ok(x !== y, `${name}：改坏后和原文一样`);
}

// 2. server.mjs 运行时要的本地模块（递归），都在两份拷贝清单里
const imports = (f) => [...read(f).matchAll(/from\s+['"]\.\/([\w.-]+\.mjs)['"]/g)].map((x) => x[1]);
const need = new Set(); const stack = imports('server.mjs');
while (stack.length) { const g = stack.pop(); if (need.has(g)) continue; need.add(g); if (fs.existsSync(path.join(ROOT, g))) stack.push(...imports(g)); }
const listA = new Set([...m.matchAll(/copyFileSync\(path\.join\(HERE, '\.\.\/([\w.-]+)'\)/g)].map((x) => x[1]));
const arr = m.match(/for \(const g of \[([^\]]*)\]\) fs\.copyFileSync/);
const listB = new Set(arr ? [...arr[1].matchAll(/'([\w.-]+)'/g)].map((x) => x[1]) : []);
ok(listA.size > 0, '读不到第一份拷贝清单（copyFileSync(path.join(HERE, \'../x\')…)）');
ok(arr !== null, '读不到第二份拷贝清单（for (const g of [...]) fs.copyFileSync）');
ok(need.size > 0, 'server.mjs 里一个 ./x.mjs 引用都没读到：正则读不懂就停');
for (const g of need) {
  ok(listA.has(g), `${g}：server.mjs 要用，第一份拷贝清单（改 server.mjs 的那一支）没拷`);
  ok(listB.has(g), `${g}：server.mjs 要用，第二份拷贝清单（改引用文件的那一支）没拷`);
}

// 3. server.mjs 运行时要的本地模块（同上，递归），都在 build.sh 的两张拷贝表里：push_live（./build.sh update 上线）和整包编译往 Contents/Resources/ 拷的那张。
//    少一个，./build.sh update 照样重启服务，server.mjs 在 import 那一行 ERR_MODULE_NOT_FOUND，总控台起不来（12/11 standing.mjs 就漏在这里）
const bsh = fs.existsSync(path.join(ROOT, 'build.sh')) ? read('build.sh') : '';
const words = (s) => new Set(s.trim().split(/\s+/).filter(Boolean));
const liveM = bsh.match(/push_live\(\)\s*\{[^\n]*?\/bin\/cp ([^"\n]*)"\$LIVE\/"/);
const pkgM = bsh.match(/\/bin\/cp ([^"\n]*)"\$STAGE\/Contents\/Resources\/"/);
ok(liveM !== null, '读不到 build.sh 的 push_live 拷贝表（push_live() { … /bin/cp … "$LIVE/"; }）');
ok(pkgM !== null, '读不到 build.sh 的整包拷贝表（/bin/cp … "$STAGE/Contents/Resources/"）');
const liveL = liveM ? words(liveM[1]) : new Set(), pkgL = pkgM ? words(pkgM[1]) : new Set();
for (const g of need) {
  ok(liveL.has(g), `${g}：server.mjs 要用，build.sh 的 push_live 拷贝表（./build.sh update）没拷`);
  ok(pkgL.has(g), `${g}：server.mjs 要用，build.sh 的整包拷贝表（Contents/Resources/）没拷`);
}
// 4. 原版基线没过，不留临时目录（12/16 Astra 复审第 7 条）。把 mutants.mjs 从 const SRC 起的那段放进 vm：假 fs（只真读源码）、假子进程，不起进程、不写盘。
//    点名一个第四格写 *.test.mjs 的改坏版跑两趟：原版基线红 → 退 1、改坏版一个不跑、建过的临时目录都删了（没建也算）；
//    对照：原版基线绿、改坏版红 → 退 0、跑了 1 个、建 1 个临时目录、收尾删掉（证明这一节真把整段跑到了底）
const at = m.indexOf('const SRC = Object.fromEntries');
const named = names.find((n) => typeof MUTANTS[n][3] === 'string' && MUTANTS[n][3].endsWith('.test.mjs'));
ok(at >= 0, '第 4 节：在 mutants.mjs 里找不到 const SRC = Object.fromEntries（从那里切）');
ok(!!named, '第 4 节：MUTANTS 里没有第四格写 *.test.mjs 的改坏版（要点名一个）');
const runner = async (base) => {
  const made = [], gone = [], STOP = {}; let spawned = 0, code = null;
  const ctx = { HERE: path.join(ROOT, 'test'), path, console: { log() {} },
    fs: { readFileSync: fs.readFileSync, mkdirSync() {}, mkdtempSync: (p) => { made.push(p + made.length); return made.at(-1); }, copyFileSync() {}, writeFileSync() {}, rmSync: (p) => { gone.push(p); } },
    process: { execPath: process.execPath, argv: [process.execPath, 'mutants.mjs', named], env: {}, exit: (c) => { code = c; throw STOP; } },
    spawnSync: () => base,
    spawn: () => { spawned++; const p = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
      queueMicrotask(() => { p.stdout.emit('data', '  FAIL 假的一条\n结果：1 过，1 没过\n'); p.emit('close', 1); }); return p; } };
  try { await vm.runInNewContext('(async () => {\n' + m.slice(at) + '\n})()', ctx); } catch (e) { if (e !== STOP) return { err: String((e && e.message) || e) }; }
  return { code, spawned, made: made.length, left: made.filter((d) => !gone.includes(d)).length };
};
if (at >= 0 && named) {
  const red = await runner({ status: 1, stdout: '  FAIL 原版自己的一条\n结果：1 过，1 没过\n' });
  ok(!red.err && red.code === 1 && red.spawned === 0 && red.left === 0, `第 4 节：原版基线没过（点名 ${named}）：要退 1、改坏版一个不跑、建过的临时目录都删掉 → ${JSON.stringify(red)}`);
  const green = await runner({ status: 0, stdout: '结果：2 过，0 没过\n' });
  ok(!green.err && green.code === 0 && green.spawned === 1 && green.made === 1 && green.left === 0, `第 4 节对照：原版基线过了、改坏版红：要退 0、跑 1 个、建 1 个临时目录、收尾删掉 → ${JSON.stringify(green)}`);
}
// 4b. M_STOP_FIRST=1（12/21）：整份 state.test 的改坏版见到第一条「  FAIL」就停掉那份测试，照样算抓到；没红的跑到底、算没抓到；没开这个开关、第四格是测试文件的，都不停。
//     同一段放进 vm，假子进程先吐一段输出，被 kill 才以 143 收尾；没人 kill 就再吐结果行、照 rc 收尾
const whole = names.find((n) => MUTANTS[n][3] === undefined && (MUTANTS[n][2] || 'server.mjs') === 'server.mjs');
ok(!!whole, '第 4b 节：MUTANTS 里没有跑整份 state.test 的改坏版（要点名一个）');
const stopRun = async (name, on, first, rest, rc) => {
  const STOP = {}, log = [], kills = []; let code = null;
  const ctx = { HERE: path.join(ROOT, 'test'), path, setTimeout, clearTimeout, console: { log: (x) => log.push(x) },
    fs: { readFileSync: fs.readFileSync, mkdirSync() {}, mkdtempSync: (p) => p + '1', copyFileSync() {}, writeFileSync() {}, rmSync() {} },
    process: { execPath: process.execPath, argv: [process.execPath, 'mutants.mjs', name], env: on ? { M_STOP_FIRST: '1' } : {}, exit: (c) => { code = c; throw STOP; } },
    spawnSync: () => ({ status: 0, stdout: '结果：2 过，0 没过\n' }),
    spawn: () => { const p = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() }); let done = false;
      p.kill = (s) => { kills.push(s); if (!done) { done = true; setImmediate(() => p.emit('close', 143)); } };
      queueMicrotask(async () => { for (const c of first) p.stdout.emit('data', c); await new Promise((r) => setImmediate(r)); if (done) return; done = true; for (const c of rest) p.stdout.emit('data', c); p.emit('close', rc); }); return p; } };
  try { await vm.runInNewContext('(async () => {\n' + m.slice(at) + '\n})()', ctx); } catch (e) { if (e !== STOP) return { err: String((e && e.message) || e) }; }
  return { code, kills: kills.join(), hit: log.some((l) => l.startsWith('  ok   ' + name)), last: String(log.at(-1)).trim() };
};
if (at >= 0 && whole && named) {
  const END = ['  ok   别的\n结果：9 过，1 没过\n'], one = '1 个改坏版，1 个被测试抓到', none = '1 个改坏版，0 个被测试抓到';
  for (const [say, args, want] of [
    ['开着、红了一条：停一次，算抓到', [whole, true, ['  ok   甲\n', '  FAIL 乙\n', '  ok   丙\n'], END, 1], { code: 0, kills: 'SIGTERM', hit: true, last: one }],
    ['开着、那一行分两截到：到齐才停', [whole, true, ['  ok   甲\n  FA', 'IL 乙', '（后半截）\n'], END, 1], { code: 0, kills: 'SIGTERM', hit: true, last: one }],
    ['开着、一条都没红（名字里带 FAIL 的 ok 行不算）：跑到底，算没抓到', [whole, true, ['  ok   日志里写 FAIL 字样\n'], ['结果：10 过，0 没过\n'], 0], { code: 1, kills: '', hit: false, last: none }],
    ['开着、没起来：不停，照旧算没抓到', [whole, true, ['Error: ERR_MODULE_NOT_FOUND\n'], [], 1], { code: 1, kills: '', hit: false, last: none }],
    ['没开：跑到底，算抓到', [whole, false, ['  FAIL 乙\n'], END, 1], { code: 0, kills: '', hit: true, last: one }],
    ['开着、第四格是测试文件的：不停', [named, true, ['  FAIL 乙\n'], END, 1], { code: 0, kills: '', hit: true, last: one }],
  ]) { const g = await stopRun(...args); ok(!g.err && JSON.stringify(g) === JSON.stringify(want), `第 4b 节 ${say} → ${JSON.stringify(g)}`); }
}
// 5. test/ 下 mkdtempSync(path.join(HERE|here, '<子目录>', …)) 的前面，要先有 mkdirSync(path.join(同一个变量, '<子目录>')…)（12/16 Astra 审 6）：
//    mkdtempSync 只建最后一级，新开的工作树里 test/tmp、test/.tmp 都还没有（被 .gitignore 挡着），push.test --mutants 那段原来直接 ENOENT。
//    按文字先后认：只在后面才建，跑到 mkdtemp 那一刻照样没有。先拿几段已知答案的片段核这个认法本身
const tmpMissing = (text) => {
  const out = [];
  for (const m of text.matchAll(/mkdtempSync\(path\.join\((HERE|here),\s*(['"])([^'"]+)\2\s*,/g)) {
    const pre = text.slice(0, m.index), sub = m[3].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`mkdirSync\\(path\\.join\\(${m[1]},\\s*(['"])${sub}\\1\\s*\\)`).test(pre)) out.push({ line: pre.split('\n').length, sub: m[3] });
  }
  return out;
};
{
  const D = 'fs.mkdtemp' + 'Sync';                                  // 拆开写：本文件自己也在下面被扫，片段原样写在这里会被当成一处真调用
  const T = D + "(path.join(HERE, 'tmp', 'x-'));", MK = "fs.mkdirSync(path.join(HERE, 'tmp'), { recursive: true });\n";
  const cases = [[T, 1, '没建上一层'], [MK + T, 0, '先建了'], [T + '\n' + MK, 1, '建在后面'], ["fs.mkdirSync(path.join(here, 'tmp'));\n" + T, 1, '建的是另一个变量下的'],
    ["fs.mkdirSync(path.join(HERE, '.tmp'));\n" + T, 1, '建的是 .tmp 不是 tmp'], [D + "(path.join(HERE, '.tmp-x-'));", 0, '不带子目录的不管'],
    ["fs.mkdirSync(path.join(here, '.tmp'), { recursive: true }); " + D + "(path.join(here, '.tmp', 'y-'));", 0, '小写 here、.tmp 先建了']];
  for (const [src, want, label] of cases) ok(tmpMissing(src).length === want, `第 5 节认法自检「${label}」：该找出 ${want} 处，找出 ${tmpMissing(src).length} 处`);
  let seen = 0;
  for (const f of fs.readdirSync(path.join(ROOT, 'test')).filter((x) => x.endsWith('.mjs')).sort()) {
    const text = read(path.join('test', f));
    seen += [...text.matchAll(/mkdtempSync\(path\.join\((HERE|here),\s*(['"])[^'"]+\2\s*,/g)].length;
    for (const x of tmpMissing(text)) ok(false, `test/${f}:${x.line} mkdtempSync 放在 ${x.sub}/ 下面，前面没先 mkdirSync 它（新开的工作树里还没有这个文件夹）`);
  }
  ok(seen >= 10, `第 5 节：test/ 里只认出 ${seen} 处带子目录的 mkdtempSync（该有十几处），认法可能失效了`);
  console.log(`第 5 节：test/ 里 ${seen} 处带子目录的 mkdtempSync 核过上一层`);
}
console.log(`mutants-sync：${names.length} 个改坏版，${need.size} 个本地模块`);
console.log(`结果：${pass} 过，${fails.length} 没过`);
process.exit(fails.length ? 1 : 0);
