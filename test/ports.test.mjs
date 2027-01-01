/**
 * [INPUT]: 依赖 ./ports.mjs（或命令行给的另一份，红阶段拿改坏的副本跑）；/usr/sbin/lsof、/usr/bin/false；自己起一个子进程占端口
 * [OUTPUT]: 逐项打印 ok / FAIL，最后一行「结果：N 过，M 没过」；全过退 0
 * [POS]: test/ports.mjs 的已知答案测试（12/6 除草 U2）：解析 lsof、段的两头、别的进程占着要看见、自己的不算、lsof 坏了 / 看不见自己 = 不知道、偏移自检。不起总控台服务、几秒跑完
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/ports.test.mjs [ports.mjs 的路径]
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { spawn } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const MOD = path.resolve(process.argv[2] || path.join(HERE, 'ports.mjs'));
const { SPAN, parseListen, maxLiteralOffset, otherRuns, busyIn, preflightPorts } = await import(MOD);
let pass = 0, fail = 0;
const ok = (c, name, extra = '') => { if (c) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };
const J = JSON.stringify;

console.log('[1] 解析 lsof 的输出');
const SAMPLE = [
  'COMMAND     PID   USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME',
  'node      12345 someone  12u  IPv4 0x48fe0c6a1b2c3d4d      0t0  TCP 127.0.0.1:8123 (LISTEN)',
  'ControlCe   612 someone   9u  IPv6 0x48fe0c6a1b2c3d4e      0t0  TCP *:7000 (LISTEN)',
  'Google\\x20  801 someone  40u  IPv6 0x48fe0c6a1b2c3d4f      0t0  TCP [::1]:47123 (LISTEN)',
].join('\n');
ok(J(parseListen(SAMPLE)) === J([{ cmd: 'node', pid: 12345, port: 8123 }, { cmd: 'ControlCe', pid: 612, port: 7000 }, { cmd: 'Google ', pid: 801, port: 47123 }]),
  'IPv4、通配 *、IPv6 [::1] 三种都认出端口和进程号（命令名里的 \\x20 还原成空格）', J(parseListen(SAMPLE)));
ok(J(parseListen('')) === '[]', '没有输出 = 没人在听（空表，不是不知道）', J(parseListen('')));
ok(parseListen('lsof: WARNING: something odd\nnot a table') === null, '有输出却一行都认不出 = 不知道（null），不当成空表', J(parseListen('lsof: WARNING: something odd\nnot a table')));

console.log('\n[2] 源码里写的偏移');
ok(maxLiteralOffset("a(PORT + 1700); b(PORT+20); c(UPORT + 9000); d(T_PORT + 8000); e(PORT  +  300)") === 1700, '取 PORT + N 的最大 N；UPORT、T_PORT 不算', String(maxLiteralOffset("a(PORT + 1700); b(PORT+20); c(UPORT + 9000); d(T_PORT + 8000); e(PORT  +  300)")));
ok(SPAN === 1900, 'SPAN 和 test/CLAUDE.md「一份占 T_PORT 到 T_PORT+1900」一致', String(SPAN));
const ST = fs.readFileSync(path.join(HERE, 'state.test.mjs'), 'utf8');
ok(maxLiteralOffset(ST) > 0 && maxLiteralOffset(ST) <= SPAN, '现在的 state.test.mjs 里写的偏移都在 SPAN 以内（' + maxLiteralOffset(ST) + ' ≤ ' + SPAN + '）');

const PS = ['  101 /Users/Shared/x/.local/node/bin/node test/state.test.mjs', '  102 node /a/b/test/state.test.mjs /tmp/m/server.mjs', '  103 /bin/zsh -c cat > e.sh <<EOF node test/state.test.mjs EOF',
  '  104 /usr/bin/grep state.test.mjs', '  105 node test/mutants.mjs', '  106 node test/state.test.mjs.bak', '  107 node24 test/state.test.mjs --ui'].join('\n');
ok(otherRuns(PS, 999) === 3, '别的 state.test：只数 node 直接跑它的（101、102、107），提到文件名的 shell、grep、mutants、.bak 不算', String(otherRuns(PS, 999)));
ok(otherRuns(PS, 101) === 2, '自己（101）不算', String(otherRuns(PS, 101)));

console.log('\n[3] 别的进程占着段里的口');
// 子进程在系统分的空闲口上听，把口号打出来；只停它自己
const kid = spawn(process.execPath, ['-e', "const s=require('net').createServer().listen(0,'127.0.0.1',()=>console.log(s.address().port));setTimeout(()=>{},60000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
const KP = await new Promise((resolve) => { let b = ''; kid.stdout.on('data', (d) => { b += d; if (/\d+\n/.test(b)) resolve(Number(b.trim())); }); setTimeout(() => resolve(0), 5000); });
try {
  ok(KP > 0, '子进程起来了，占着 ' + KP);
  const hit = await busyIn(KP - 3, KP + 3);
  ok(Array.isArray(hit) && hit.some((x) => x.port === KP && x.pid === kid.pid), '段里有别人在听：看得见，带它的进程号', J(hit));
  const lo = await busyIn(KP, KP + 5), hi = await busyIn(KP - 5, KP);
  ok(lo && hi && lo.some((x) => x.port === KP) && hi.some((x) => x.port === KP), '两头都算：口正好在段的头、正好在段的尾都看得见', J({ lo, hi }));
  const out = await busyIn(KP + 1, KP + 6);
  ok(Array.isArray(out) && !out.some((x) => x.port === KP), '段外的口不报', J(out));
  const pf = await preflightPorts(KP - 100, 'x(PORT + 5)', { mode: 'stop', waitMs: 0 });
  ok(pf.ok === false && pf.lines.some((l) => l.includes('端口 ' + KP) && l.includes('pid ' + kid.pid)), 'preflightPorts：段里有人 → 不 ok，点名端口和进程号', J(pf));
  ok(pf.lines.every((l) => !l.startsWith('  FAIL')), '打印的行不以「  FAIL」开头（改坏版会把它报成「没跑起来」，不当成抓到）');
  const t0 = Date.now(); const pw = await preflightPorts(KP - 100, 'x(PORT + 5)', { mode: 'stop', waitMs: 1200 });
  ok(pw.ok === false && Date.now() - t0 >= 1000, '一直占着时等够 waitMs 再下结论，结论不变', (Date.now() - t0) + ' ms');
} finally { try { kid.kill('SIGTERM'); } catch {} }

console.log('\n[4] 自己占的口不算');
const net = await import('node:net');
const mine = net.createServer(); const MP = await new Promise((r) => mine.listen(0, '127.0.0.1', () => r(mine.address().port)));
const self = await busyIn(MP, MP);
ok(Array.isArray(self) && self.length === 0, '本进程自己在听的口不报（正对照开的那个口也一样）', J(self));
mine.close();

console.log('\n[5] 读不到 = 不知道，不放行');
ok(await busyIn(40000, 41900, { lsof: '/usr/bin/false' }) === null, 'lsof 换成 /usr/bin/false：返回 null');
ok(await busyIn(40000, 41900, { lsof: '/nonexistent/lsof' }) === null, 'lsof 路径不存在：返回 null');
// 假 lsof：输出格式正常，但里面没有本进程刚开的那个口（比如只看得到别的用户、或输出是旧的）→ 正对照对不上 → 不知道
const TD = fs.mkdtempSync(path.join(os.tmpdir(), 'ports-test-')); const FAKE = path.join(TD, 'lsof');
fs.writeFileSync(FAKE, '#!/bin/sh\nprintf "COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME\\nnode 1 x 3u IPv4 0x1 0t0 TCP 127.0.0.1:9 (LISTEN)\\n"\n', { mode: 0o755 });
ok(await busyIn(1, 100, { lsof: FAKE }) === null, '假 lsof 看不见本进程刚开的口：返回 null（不能拿它说「段里空着」）');
const pn = await preflightPorts(40000, 'x(PORT + 5)', { mode: 'stop', lsof: '/usr/bin/false', waitMs: 0 });
ok(pn.ok === false && pn.lines.some((l) => l.includes('读不到')), 'preflightPorts：读不到 → 不 ok，说「读不到」', J(pn));
fs.rmSync(TD, { recursive: true, force: true });

console.log('\n[6] 偏移超出 SPAN、整段空着');
const far = await preflightPorts(1, 'x(PORT + ' + (SPAN + 50) + ')', { mode: 'stop', lsof: '/usr/bin/false', waitMs: 0 });
ok(far.ok === false && far.lines.some((l) => l.includes('PORT + ' + (SPAN + 50))), '源码写了 PORT + ' + (SPAN + 50) + ' → 不 ok，点名这个偏移', J(far.lines));
// 找一段真空着的：21000–47000 里往上挑（49152 起是系统分临时口的地方，那里总有人在听），lsof 说空就用
let freeLo = 0; for (let c = 21000; c + SPAN < 47000 && !freeLo; c += 500) { const b = await busyIn(c, c + SPAN); if (b && !b.length) freeLo = c; }
const good = freeLo ? await preflightPorts(freeLo, 'x(PORT + 1700)', { mode: 'stop' }) : { ok: false, lines: ['21000–47000 找不到空段'] };
ok(good.ok === true && good.lines.every((l) => !l.startsWith('[端口预检]')), '整段空着、偏移在 SPAN 以内 → ok，不出拦的行（' + freeLo + '–' + (freeLo + SPAN) + '）', J(good));
delete process.env.T_PORT_CHECK; const warn = await preflightPorts(1, 'x(PORT + 5)', { lsof: '/usr/bin/false', waitMs: 0 });
ok(warn.mode === 'warn' && warn.lines.every((l) => l.startsWith('[端口预检·只记录]') || l.startsWith('[端口预检·提示]')), '默认只记录：行首标「只记录」', J(warn));

console.log(`\n结果：${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
