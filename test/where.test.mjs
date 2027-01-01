/**
 * [INPUT]: 依赖 ./where.mjs（或命令行给的另一份，红阶段拿改坏的副本跑）；真的 realpath、os.tmpdir()、/tmp，和 test/.tmp 里临时建的一条链接
 * [OUTPUT]: 逐项打印 ok / FAIL，最后一行「结果：N 过，M 没过」；全过退 0
 * [POS]: test/where.mjs 的已知答案测试（12/6 除草 U5）：哪些真实路径算临时根、链接走到底再判、读不到 = 不知道、只记录和拦下两种写法。不起服务，一秒内
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/where.test.mjs [where.mjs 的路径]
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const MOD = path.resolve(process.argv[2] || path.join(HERE, 'where.mjs'));
const { badRoot, placeCheck } = await import(MOD);
let pass = 0, fail = 0;
const ok = (c, name, extra = '') => { if (c) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };
const as = (real) => ({ realpath: () => real });           // 假 realpath：直接回给定的真实路径

console.log('[1] 认哪些根（给定真实路径）');
const CASES = [
  ['/private/tmp/claude-501/-Users-x/scratchpad/tree/test', '/private/tmp/'],      // #156：会话 scratchpad
  ['/private/var/folders/ab/xyz/T/tmp.Q1/test', '/private/var/folders/'],          // mktemp -d、$TMPDIR
  ['/private/tmp', '/private/tmp/'],                                               // 正好是根本身
  ['/Users/Shared/someone/Projects/app-wip/garden-x/test', ''],                      // 该放的地方
  ['/Users/Shared/someone/tmp/test', ''],                                                 // 名字里带 tmp 不算
  ['/private/tmpfoo/test', ''],                                                    // 前缀要到「/」为止
  ['/Volumes/T7/cc-board/test', ''],
];
const bad1 = CASES.filter(([p, want]) => badRoot('/x', as(p)) !== want).map(([p, want]) => [p, want, badRoot('/x', as(p))]);
ok(bad1.length === 0, CASES.length + ' 条真实路径：scratchpad / mktemp / 根本身算，/Users 下、名字带 tmp、/private/tmpfoo、/Volumes/T7 不算', JSON.stringify(bad1));
ok(badRoot('/x', { realpath: () => { throw Object.assign(new Error('nope'), { code: 'ENOENT' }); } }) === null, 'realpath 抛错：null（不知道），不当成「放对了」');

console.log('\n[2] 真的走一遍 realpath（链接走到底再判）');
ok(badRoot(HERE) === '' || HERE.startsWith('/private/') || HERE.startsWith('/tmp/'), '这份测试自己所在的目录：' + (badRoot(HERE) === '' ? '不在临时根下' : '在 ' + badRoot(HERE) + ' 下（这一趟本身就跑在临时目录里）'), HERE);
ok(badRoot('/tmp') === '/private/tmp/', '/tmp（链接，真身 /private/tmp）：认出来', String(badRoot('/tmp')));
ok(badRoot(os.tmpdir()) === '/private/var/folders/' || badRoot(os.tmpdir()) === '/private/tmp/', 'os.tmpdir()（' + os.tmpdir() + '）：认出来', String(badRoot(os.tmpdir())));
const LD = path.join(HERE, '.tmp'); fs.mkdirSync(LD, { recursive: true });
const LINK = path.join(LD, 'where-link-' + process.pid);
try {
  fs.symlinkSync(os.tmpdir(), LINK);
  ok(badRoot(LINK) !== '' && badRoot(LINK) !== null, '/Users 下的一条链接指到 $TMPDIR：按真身认出来（不看字面）', String(badRoot(LINK)));
} finally { try { fs.unlinkSync(LINK); } catch {} }
ok(badRoot(path.join(LD, 'no-such-dir-' + process.pid)) === null, '不存在的目录：null（不知道）');

console.log('\n[3] 开跑前那一下怎么说');
const W = '/private/tmp/claude-501/s/tree/test';
const okc = placeCheck('/u/test', { mode: 'warn', ...as('/Users/Shared/a/test') });
ok(okc.ok === true && okc.lines.length === 0, '放对了：ok，一行都不打', JSON.stringify(okc));
const warn = placeCheck(W, { mode: 'warn', ...as(W) });
ok(warn.ok === false && warn.mode === 'warn' && warn.lines.length === 1 && warn.lines[0].startsWith('[测试位置·只记录] ') && warn.lines[0].includes('/private/tmp/') && warn.lines[0].includes(W), '只记录：一行「[测试位置·只记录]」，说出是哪个根、哪条路径', JSON.stringify(warn.lines));
const stop = placeCheck(W, { mode: 'stop', ...as(W) });
ok(stop.ok === false && stop.mode === 'stop' && stop.lines[0].startsWith('[测试位置] '), 'T_WHERE_CHECK=stop：标签换成「[测试位置]」，mode=stop（调用方退 2）', JSON.stringify(stop));
const unk = placeCheck(W, { mode: 'stop', realpath: () => { throw new Error('x'); } });
ok(unk.ok === false && /读不到/.test(unk.lines[0]), '读不到真实路径：不 ok、说「读不到」（不知道就不放行）', JSON.stringify(unk));
ok(![...warn.lines, ...stop.lines, ...unk.lines].some((l) => l.startsWith('  FAIL')), '打的行都不以「  FAIL」开头（mutants.mjs 不会把它当成「抓到」）');
const saved = process.env.T_WHERE_CHECK; delete process.env.T_WHERE_CHECK;
const dflt = placeCheck(W, as(W));
if (saved !== undefined) process.env.T_WHERE_CHECK = saved;
ok(dflt.mode === 'warn' && dflt.lines[0].startsWith('[测试位置·只记录]'), '不给 T_WHERE_CHECK：默认只记录', JSON.stringify(dflt.mode));

console.log(`\n结果：${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
