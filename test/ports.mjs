/**
 * [INPUT]: /usr/sbin/lsof（环境变量 T_LSOF 可换成别的可执行文件，只给 ports.test.mjs 和红阶段用）、/bin/ps
 * [OUTPUT]: 导出 SPAN、parseListen(text)、maxLiteralOffset(src)、otherRuns(psText, self)、busyIn(lo, hi, opts)、preflightPorts(port, src, opts)
 * [POS]: test/ 的开跑前端口预检（12/6 除草 U2：#147 #150 #162 #165 四次撞端口）。state.test 一份占 T_PORT 到 T_PORT+SPAN，
 *        起任何服务和 tmux 之前把整段核一遍：有别人在听、或者读不到在听的端口，就说出来。先「只记录」（照 12/5 的规矩③：新闸门先只记录、看过误报再拦），
 *        T_PORT_CHECK=stop 才真拦（退 3）。退 3 时打印的行不以「  FAIL」开头，mutants.mjs 会把它报成「没跑起来」，不会当成「抓到了」。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import { spawnSync } from 'node:child_process';
import net from 'node:net';

// test/CLAUDE.md「并行测试各占一段端口」：一份占 T_PORT 到 T_PORT+1900（[10] 第 6 份服务 +900 的预览端口再 +1000）
export const SPAN = 1900;

// lsof -nP -iTCP -sTCP:LISTEN 的输出 → [{ port, pid, cmd }]。有内容却一行都认不出 → null（格式变了，当不知道）
export function parseListen(text) {
  const lines = String(text || '').split('\n').filter((l) => l.trim() && !/^COMMAND\s/.test(l));
  const rows = [];
  for (const l of lines) {
    const m = /^(\S+)\s+(\d+)\s.*:(\d+)\s+\(LISTEN\)\s*$/.exec(l);
    if (m) rows.push({ cmd: m[1].replace(/\\x20/g, ' '), pid: Number(m[2]), port: Number(m[3]) });
  }
  return lines.length && !rows.length ? null : rows;
}

// 源码里字面写的 `PORT + N` 的最大 N（state.test 加了更远的服务，SPAN 没跟上时自检变红）。
// 管不到算出来的端口（比如 port + 1000 的预览口），那种照 test/CLAUDE.md 手算进 SPAN
export function maxLiteralOffset(src) {
  let max = 0;
  for (const m of String(src).matchAll(/\bPORT\s*\+\s*(\d+)\b/g)) max = Math.max(max, Number(m[1]));
  return max;
}

// ps -axo pid=,command= 的输出里，除了自己以外有几个「node … state.test.mjs」进程。只认 node 直接跑它的那种：
// 命令行里只是提到这个文件名的 shell（比如一条 heredoc 写脚本的命令）不算（12/6 红阶段第一次就数错了一个）
export function otherRuns(text, self) {
  return String(text || '').split('\n').filter((l) => { const f = l.trim().split(/\s+/);
    return f.length > 2 && Number(f[0]) !== self && /(^|\/)node[\d.]*$/.test(f[1]) && f.slice(2).some((a) => /(^|\/)state\.test\.mjs$/.test(a)); }).length;
}

// [lo, hi] 里有谁在听。读不到（lsof 失败、格式认不出、连自己刚开的那个口都看不见）→ null = 不知道
export async function busyIn(lo, hi, { lsof = process.env.T_LSOF || '/usr/sbin/lsof' } = {}) {
  // 正对照：先自己开一个口，lsof 的输出里必须看得见它，才证明这条命令真跑了、看得到本用户的监听
  const probe = net.createServer();
  const own = await new Promise((resolve) => { probe.once('error', () => resolve(0)); probe.listen(0, '127.0.0.1', () => resolve(probe.address().port)); });
  try {
    if (!own) return null;
    const r = spawnSync(lsof, ['-nP', '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8', timeout: 10000 });
    const rows = r.error ? null : parseListen(r.stdout);
    if (!rows || !rows.some((x) => x.port === own && x.pid === process.pid)) return null;
    const seen = new Map();
    for (const x of rows) if (x.port >= lo && x.port <= hi && x.pid !== process.pid) seen.set(x.port + '/' + x.pid, x);
    return [...seen.values()].sort((a, b) => a.port - b.port);
  } finally { probe.close(); }
}

// 开跑前那一下。src = 调用方自己的源码（做偏移自检）。返回 { ok, lines }；mode=stop 且不 ok 时调用方退 3
// waitMs：段里有人在听时最多等这么久再下结论（改坏版同一路上一份刚收尾，它的服务还在关）
export async function preflightPorts(port, src, { mode = process.env.T_PORT_CHECK || 'warn', waitMs = Number(process.env.T_PORT_WAIT_MS || 5000), lsof } = {}) {
  const tag = mode === 'stop' ? '[端口预检]' : '[端口预检·只记录]';
  const lines = [];
  const far = maxLiteralOffset(src);
  if (far > SPAN) lines.push(`${tag} 测试里写了 PORT + ${far}，超出预检的 ${SPAN}：改 test/ports.mjs 的 SPAN 和 test/CLAUDE.md「各占一段端口」`);
  let busy = await busyIn(port, port + SPAN, { lsof });
  for (let t = 0; busy && busy.length && t < waitMs; t += 500) { await new Promise((r) => setTimeout(r, 500)); busy = await busyIn(port, port + SPAN, { lsof }); }
  if (busy === null) lines.push(`${tag} 读不到在听的端口（lsof 失败，或连自己刚开的口都看不见），不知道 ${port}–${port + SPAN} 空不空`);
  else for (const x of busy) lines.push(`${tag} 端口 ${x.port} 被 pid ${x.pid}（${x.cmd}）占着，在本测试的 ${port}–${port + SPAN} 里：换一段 T_PORT`);
  // 别的 state.test 在跑：只提示（它可能用的是另一段端口）
  const others = otherRuns(spawnSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout, process.pid);
  if (others) lines.push(`[端口预检·提示] 本机另有 ${others} 个 state.test.mjs 进程在跑；它们要是和你用同一段端口，会互相打红`);
  const ok = far <= SPAN && Array.isArray(busy) && busy.length === 0;
  return { ok, lines, mode };
}
