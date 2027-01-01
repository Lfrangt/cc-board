/**
 * [INPUT]: 依赖 ../server.mjs（或命令行给的另一份）、/bin/sleep；不开 tmux 窗口、不起假 claude、不调模型、不连任何端口
 * [OUTPUT]: 逐条打印 ✓ / ✗，最后一行「archive-wall.test N 项：过 X，红 Y」；有红的退出码 1
 * [POS]: 归档以后墙上当场撤下：/api/archive 里一有它，/api/state 的墙上（sessions）就不能还有它。
 *        [t] 自动收工：watchTidy 在一次扫描末尾调 archiveSession，归档后的 scanSessions() 被 SCAN_GAP_MS 节流排到 250 毫秒以后；
 *        只靠那次扫描过滤的话，5 毫秒一问 /api/archive、一出现就读 /api/state，必定还在墙上。
 *        [1]–[4] 手点归档：/api/archive 的应答本来就等扫描完，是守卫。
 *        做法：本文件既是启动器，也是服务进程的 --import 预加载（AW_ROLE=hook）。预加载截下 http.createServer 建的第一台（本机端口那台），
 *        请求不走 TCP，用 stream.duplexPair() 一端交给 server.emit('connection')，另一端写原始 HTTP（沙盒里连不了 127.0.0.1 也能跑）。
 *        假主目录在 test/tmp/awall-*（tmux 套接字也放在里面，服务只拿它问 tmux、不开窗口），跑完删（AW_KEEP=1 留着）。
 *        用法：node test/archive-wall.test.mjs [server.mjs 的路径]，端口 AW_PORT 默认 9631（服务照样 listen +0、+1、+1000），约 5 秒。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import http from 'node:http'; import { duplexPair } from 'node:stream';
import { spawn } from 'node:child_process';

const SELF = new URL(import.meta.url).pathname, HERE = path.dirname(SELF);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.env.AW_ROLE === 'hook') {
  // ── 服务进程里：截下本机端口那台 server，起来以后跑场景，结果一行一行打 AW 开头的 JSON ──
  const orig = http.createServer; let srv = null;
  http.createServer = function (...a) { const s = orig.apply(this, a); if (!srv) srv = s; return s; };
  const say = (o) => process.stdout.write('AW ' + JSON.stringify(o) + '\n');
  const token = () => fs.readFileSync(path.join(process.env.CCBOARD_DATA, '.token'), 'utf8').trim();
  const call = (method, p, body) => new Promise((resolve, reject) => {
    const [cli, srvSide] = duplexPair(); srv.emit('connection', srvSide);
    const data = body === undefined ? '' : JSON.stringify(body);
    const chunks = []; cli.on('data', (c) => chunks.push(c)); cli.on('error', reject);
    const done = () => {
      const raw = Buffer.concat(chunks), i = raw.indexOf('\r\n\r\n');                 // 长度和分块大小按字节算，正文有中文：在 Buffer 上切
      if (i < 0) return reject(new Error('没有应答：' + raw.toString('utf8', 0, 200)));
      const head = raw.toString('utf8', 0, i); let rest = raw.subarray(i + 4);
      if (/transfer-encoding:\s*chunked/i.test(head)) { const parts = []; for (;;) { const j = rest.indexOf('\r\n'), n = parseInt(rest.toString('latin1', 0, j), 16); if (!n) break; parts.push(rest.subarray(j + 2, j + 2 + n)); rest = rest.subarray(j + 2 + n + 2); } rest = Buffer.concat(parts); }
      const text = rest.toString('utf8');
      try { resolve(JSON.parse(text)); } catch { reject(new Error('不是 JSON：' + head.split('\r\n')[0] + ' ' + text.slice(0, 200))); }
    };
    cli.on('end', done);
    cli.write(`${method} ${p} HTTP/1.1\r\nhost: 127.0.0.1:${process.env.CCBOARD_PORT}\r\nx-ccboard: ${token()}\r\nconnection: close\r\n` + (data ? `content-type: application/json\r\ncontent-length: ${Buffer.byteLength(data)}\r\n` : '') + '\r\n' + data);
  });
  (async () => {
    try {
      for (let i = 0; i < 100 && !(srv && srv.listening); i++) await sleep(50);
      if (!srv || !srv.listening) throw new Error('服务没 listen');
      const sids = JSON.parse(process.env.AW_SIDS);
      let st = null, up = false;
      for (let i = 0; i < 50 && !up; i++) { st = await call('GET', '/api/state?peek=1'); up = sids.every((sid) => st.sessions.some((s) => s.sid === sid)); if (!up) await sleep(200); }
      say({ c: up, name: '[0] 三个夹具会话都在墙上', d: up ? undefined : (st.sessions || []).map((s) => s.sid) });
      // 自动收工（watchTidy 在一次扫描的末尾调 archiveSession）：那次扫描刚开始，归档后的 scanSessions() 必定排到 SCAN_GAP_MS 以后。
      // /api/archive 一出现它就读 /api/state，墙上不能还有它（state.test「之后那次交付说『做完了』→ done → 收」同一条路，不放宽、不等）
      {
        const T = JSON.parse(process.env.AW_TIDY);
        let on = false; for (let i = 0; i < 50 && !on; i++) { const s0 = await call('GET', '/api/state?peek=1'); on = s0.sessions.some((s) => s.sid === T.sid && s.status === 'busy'); if (!on) await sleep(100); }
        await sleep(1500);                                                        // 多过几拍：tmux 窗格对过一次（panesAt），watchTidy 才肯收
        fs.writeFileSync(T.reg, JSON.stringify({ ...T.rec, status: 'idle' }));    // 歇下来：登记一变就提前扫一次，这一拍就到 fyi 线
        let seen = null, n = 0; const t0 = Date.now();
        while (!seen && Date.now() - t0 < 15000) {
          const a = await call('GET', '/api/archive'); n++;
          if (JSON.stringify(a).includes(T.sid)) seen = await call('GET', '/api/state?peek=1'); else await sleep(5);   // 5 毫秒一问，远小于 SCAN_GAP_MS
        }
        const me = seen ? null : (await call('GET', '/api/state?peek=1')).sessions.find((s) => s.sid === T.sid);
        const onWall = !!seen && seen.sessions.some((s) => s.sid === T.sid);
        say({ c: on && !!seen && !onWall, name: '[t] 自动收工：/api/archive 里一出现，马上读 /api/state，墙上已经没有它', d: { busyFirst: on, archived: !!seen, onWall, polls: n, ms: Date.now() - t0, ...(me ? { status: me.status, done: me.done, need: me.digest && me.digest.need, alert: me.alert, resultAt: me.resultAt } : {}) } });
      }
      // 手点归档（/api/archive 的应答本来就等扫描）：连着归档三个，应答回来墙上都已经没有它
      for (const [i, sid] of sids.entries()) {
        const t0 = Date.now(), a = await call('POST', '/api/archive', { sid });
        const s2 = await call('GET', '/api/state?peek=1'), ms = Date.now() - t0;
        const onWall = s2.sessions.some((s) => s.sid === sid);
        say({ c: !!a.ok && !onWall, name: `[${i + 1}] 归档第 ${i + 1} 个：应答回来立刻读 /api/state，墙上已经没有它（${ms} 毫秒）`, d: { a, onWall, ms } });
      }
      const items = JSON.stringify(await call('GET', '/api/archive'));
      say({ c: sids.every((sid) => items.includes(sid)), name: '[4] /api/archive 里三个都有' });
    } catch (e) { say({ c: false, name: '跑到一半出错', d: String((e && e.stack) || e) }); }
    say({ end: true }); process.exit(0);
  })();
} else {
  // ── 启动器：搭假主目录和三个 /bin/sleep 会话，起服务（带自己当预加载），收 AW 行 ──
  const SERVER = path.resolve(process.argv[2] || path.join(HERE, '../server.mjs'));
  const PORT = Number(process.env.AW_PORT || 9631);
  let pass = 0, fail = 0;
  const ok = (c, name, detail) => { if (c) { pass++; console.log('✓ ' + name); } else { fail++; console.log('✗ ' + name + (detail === undefined ? '' : '\n    ' + JSON.stringify(detail).slice(0, 600))); } };
  fs.mkdirSync(path.join(HERE, 'tmp'), { recursive: true });
  const ROOT = fs.mkdtempSync(path.join(HERE, 'tmp', 'awall-'));
  const FH = path.join(ROOT, 'u', 'home'), SESS = path.join(FH, '.claude/sessions'), CWD = path.join(FH, 'work');
  const PROJ = path.join(FH, '.claude/projects', CWD.replace(/[^A-Za-z0-9]/g, '-'));
  const DATA = path.join(FH, 'Library/Application Support/cc-board'), BIN = path.join(ROOT, 'bin'), TD = path.join(ROOT, 't');
  for (const d of [SESS, PROJ, CWD, DATA, BIN, TD]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'config.json'), '{"autoTidy":true}\n');
  fs.writeFileSync(path.join(BIN, 'security'), '#!/bin/sh\nexit 44\n', { mode: 0o755 });
  const kids = [];
  let mid = 0, T = Date.now() - 600000; const ts = () => new Date((T += 1500)).toISOString();
  const human = (text) => ({ type: 'user', message: { role: 'user', content: text }, origin: { kind: 'human' }, timestamp: ts() });
  const final = (text) => ({ type: 'assistant', message: { id: 'm' + ++mid, model: 'claude-x', content: [{ type: 'text', text }], stop_reason: 'end_turn' }, timestamp: ts() });
  const mk = (name, i) => {
    const child = spawn('/bin/sleep', ['300'], { stdio: 'ignore' }); kids.push(child.pid);
    const sid = crypto.randomUUID(), file = path.join(PROJ, sid + '.jsonl');
    fs.writeFileSync(file, [human('夹具任务 ' + i + '：整理一下目录'), final('夹具 ' + i + ' 做完了，目录整理好了。')].map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.writeFileSync(path.join(SESS, child.pid + '.json'), JSON.stringify({ pid: child.pid, sessionId: sid, cwd: CWD, startedAt: Date.now() - 3600000 + i * 1000, kind: 'interactive', entrypoint: 'cli', name: 'w-' + name, nameSource: 'derived', status: 'idle', statusUpdatedAt: Date.now(), updatedAt: Date.now() }));
    return sid;
  };
  const sids = ['a', 'b', 'c'].map(mk);
  // 第四个给自动收工：先登记成 busy（不到线），场景里改成 idle；交付写明「不需要你」= 无需处理，登记时间也放旧，一歇下来就过 fyi 线（CCBOARD_TIDY_FYI_MS 一分钟）
  const tp = spawn('/bin/sleep', ['300'], { stdio: 'ignore' }); kids.push(tp.pid);
  const tsid = crypto.randomUUID(), treg = path.join(SESS, tp.pid + '.json'), old = Date.now() - 1800000;
  fs.writeFileSync(path.join(PROJ, tsid + '.jsonl'), [human('夹具任务 t：回别的窗口一句'), final('回过了，不需要你处理。')].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const trec = { pid: tp.pid, sessionId: tsid, cwd: CWD, startedAt: Date.now() - 3600000, kind: 'interactive', entrypoint: 'cli', name: 'w-t', nameSource: 'derived', status: 'busy', statusUpdatedAt: old, updatedAt: old };
  fs.writeFileSync(treg, JSON.stringify(trec));
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['TMUX', 'TMUX_PANE', 'CLAUDE_CODE_OAUTH_TOKEN'].includes(k) && !k.startsWith('CCBOARD_') && !k.startsWith('AW_')));
  const env = { ...base, HOME: FH, TERM: 'xterm-256color', TMUX_TMPDIR: TD, PATH: BIN + ':/usr/bin:/bin:/usr/sbin:/sbin', CCBOARD_PORT: String(PORT), CCBOARD_PREVIEW_PORT: String(PORT + 1000), CCBOARD_REMOTE_PORT: String(PORT + 1), CCBOARD_TMUX_SOCKET: path.join(TD, 'c.sock'), CCBOARD_DATA: DATA, CCBOARD_SECURITY: path.join(BIN, 'security'), CCBOARD_LOGIN_PATH: '0', CCBOARD_TIDY_FYI_MS: '60000', AW_ROLE: 'hook', AW_SIDS: JSON.stringify(sids), AW_TIDY: JSON.stringify({ sid: tsid, reg: treg, rec: trec }) };
  const logFile = path.join(ROOT, 'server.out');
  const srv = spawn(process.execPath, ['--import', SELF, SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] }); kids.push(srv.pid);
  let log = '', ended = false;
  srv.stdout.on('data', (d) => (log += d)); srv.stderr.on('data', (d) => (log += d));
  const exited = new Promise((r) => srv.on('exit', r));
  await Promise.race([exited, sleep(60000)]);
  fs.writeFileSync(logFile, log);
  for (const line of log.split('\n')) {
    if (!line.startsWith('AW ')) continue;
    const o = JSON.parse(line.slice(3));
    if (o.end) ended = true; else ok(o.c, o.name, o.c ? undefined : o.d);
  }
  if (!ended) ok(false, '服务进程里的场景没跑完', log.slice(-1500));
  for (const pid of kids) if (pid > 1) try { process.kill(pid, 'SIGKILL'); } catch {}
  if (!process.env.AW_KEEP) fs.rmSync(ROOT, { recursive: true, force: true });
  console.log(`archive-wall.test ${pass + fail} 项：过 ${pass}，红 ${fail}`);
  process.exit(fail ? 1 : 0);
}
