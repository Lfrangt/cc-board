/**
 * [INPUT]: 依赖 ../server.mjs（或命令行第一个参数给的改坏版）、本机 tmux、/bin/zsh。
 * [OUTPUT]: 每条断言一行 ok / FAIL，最后一行「没有 locale：N 过，M 没过」；有 FAIL 退出码 1，夹具起不来退出码 2。
 * [POS]: test/ 的「服务环境里没有 UTF-8 locale」专项（12/3 win-ba，1b 派）。服务的 tmux 客户端要带 -u：
 *        不带时 tmux 把 -F 格式输出里的 Tab 和中文都换成 _，refreshPanes 拆不开 list-panes，所有窗口都认不出在哪个窗格里，
 *        发话走不了 tmux、归档报「这个进程不是 Claude Code」。线上那份服务有 LANG=en_US.UTF-8 碰不到；公开安装包装在别人机器上不一定有。
 *        起一份试验服务，环境里去掉 LANG 和所有 LC_*；在中文名的文件夹里开一个假 claude（exec cat，把收到的字写进文件）：
 *        [夹具] 这台机器的 tmux 不带 -u 时真的会把 Tab 换掉（不然这份测试什么都没测）；
 *        [U1] 卡片认出窗格（channel = tmux、tmux = 开出来的会话名）；[U2] /api/send 发中文，cat 收到的原样；
 *        [U3] 归档能停下它（不是「不是 Claude Code」）；[U4] 窗口环境里没有多出 LANG / LC_*（-u 不进窗口环境，守「不改脑子」）。
 *        --mutants：只把 refreshPanes 那一处的 -u 去掉，必须变红。tmuxAt 上的 -u 去掉测不出来（今天经它的 -F 输出都只有 ASCII、没有 Tab，
 *        capture-pane -p、load-buffer、send-keys -l 不带 -u 也原样；12/3 私有套接字实测），是防以后新加的 -F 调用，等价改坏版不进表。
 *        只用自己的端口（T_PORT，默认 9411；预览口 +500）、假主目录、/tmp/ccb-loc-tmux-* 下的私有套接字；不碰真实 ~/.claude、真实 tmux、4747。
 */
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const SERVER = path.resolve(process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : path.join(HERE, '../server.mjs'));
const KEEP = process.argv.includes('--keep'), MUTANTS = process.argv.includes('--mutants');
const PORT = Number(process.env.T_PORT || 9411);
const NODE = process.execPath; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMUX_BIN = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((x) => fs.existsSync(x));
if (!TMUX_BIN) { console.error('ABORT：找不到 tmux'); process.exit(2); }
fs.mkdirSync(path.join(HERE, 'tmp'), { recursive: true });

// 改坏版：[原文, 改成]，原文在 server.mjs 里必须正好 1 处
const MUT = {
  'list-no-u': ["runBounded(TMUX_BIN, ['-u', '-S', sock, 'list-panes', '-a', '-F',", "runBounded(TMUX_BIN, ['-S', sock, 'list-panes', '-a', '-F',"],
};
if (MUTANTS) {
  const REPO = path.join(HERE, '..'), src = fs.readFileSync(SERVER, 'utf8'), names = Object.keys(MUT);
  let caught = 0;
  for (const [k, name] of names.entries()) {
    const [from, to] = MUT[name], n = src.split(from).length - 1;
    if (n !== 1) { console.log(`  BROKEN ${name}：原文在 server.mjs 里有 ${n} 处`); continue; }
    const dir = fs.mkdtempSync(path.join(HERE, 'tmp', 'locm-'));
    for (const e of fs.readdirSync(REPO)) if (!e.startsWith('.') && e !== 'test' && e !== 'node_modules' && e !== 'server.mjs') fs.symlinkSync(path.join(REPO, e), path.join(dir, e));
    fs.writeFileSync(path.join(dir, 'server.mjs'), src.replace(from, to));
    const r = spawnSync(NODE, [path.join(HERE, 'locale.test.mjs'), path.join(dir, 'server.mjs')], { env: { ...process.env, T_PORT: String(PORT + 10 * (k + 1)) }, encoding: 'utf8', timeout: 180000 });
    const fails = (r.stdout || '').split('\n').filter((l) => l.startsWith('  FAIL '));
    if (r.status === 1 && fails.length) { caught++; console.log(`  caught ${name}：红 ${fails.length} 条，第一条「${fails[0].slice(7, 90)}」`); }
    else console.log(`  MISSED ${name}：退出码 ${r.status}${r.status === 2 ? '（没跑起来）\n' + String(r.stderr || '').slice(-400) : ''}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`\n改坏版 ${names.length} 个，抓到 ${caught} 个`);
  process.exit(caught === names.length ? 0 : 1);
}

const ROOT = fs.mkdtempSync(path.join(HERE, 'tmp', 'loc-'));
const TMUXDIR = fs.mkdtempSync('/tmp/ccb-loc-tmux-');
const BIN = path.join(ROOT, 'bin'); fs.mkdirSync(BIN);
const FH = path.join(ROOT, 'home'), DATA = path.join(FH, 'Library/Application Support/cc-board'), ARGV = path.join(ROOT, 'argv');
const WORK = path.join(FH, 'Projects', '中文项目');   // 窗格的工作目录带中文：list-panes 的 pane_current_path 一列也要原样
for (const x of [DATA, path.join(FH, '.claude/sessions'), ARGV, WORK]) fs.mkdirSync(x, { recursive: true });
let pass = 0, fail = 0, proc = null;
const ok = (cond, name, extra = '') => { if (cond) { pass++; console.log('  ok   ' + name); } else { fail++; console.log('  FAIL ' + name + (extra ? '  → ' + extra : '')); } };
const rd = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const until = async (fn, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(200); } return v; };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// 假 claude：--help 里有 --name；别的每次启动在 $T_ARGV/ 写 run.XXXXXX（参数，\0 隔开）、.cwd、.pid、.env（环境），然后 exec cat：收到的字逐行追加进 .in
fs.writeFileSync(path.join(BIN, 'claude'), '#!/bin/sh\ncase "$1" in --help) echo "Usage: claude [options] [command] [prompt]"; echo "  -n, --name <name>  Set a display name for this session"; exit 0;; esac\n'
  + 'f=$(/usr/bin/mktemp "$T_ARGV/run.XXXXXX") || exit 9\n/bin/pwd -P > "$f.cwd"\necho $$ > "$f.pid"\n/usr/bin/env > "$f.env"\nfor a in "$@"; do printf \'%s\\0\' "$a" >> "$f"; done\nexec /bin/cat >> "$f.in"\n', { mode: 0o755 });
fs.writeFileSync(path.join(DATA, 'config.json'), '{}');

// 服务的环境：去掉 LANG 和所有 LC_*（这就是要测的情形），别的照 worktree.test 的规矩隔离
const sock = path.join(TMUXDIR, 'ccboard.sock'), logFile = path.join(ROOT, 'server.log');
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CCBOARD_|ANTHROPIC_|GEMINI_|TMUX|FACTORY|T_|GIT_|LANG$|LC_)/.test(k))),
  HOME: FH, CCBOARD_PORT: String(PORT), CCBOARD_PREVIEW_PORT: String(PORT + 500), CCBOARD_DATA: DATA, CCBOARD_TMUX_SOCKET: sock, TMUX_TMPDIR: TMUXDIR,
  PATH: BIN + ':/usr/bin:/bin:/usr/sbin:/sbin', CCBOARD_CLAUDE_TMP: path.join(ROOT, 'claude-tmp'), CCBOARD_SECURITY: '/usr/bin/false', CCBOARD_RESPAWN_MS: '300', T_ARGV: ARGV };
const tokRe = /^(LANG|LC_[A-Z_]+)=/m;
async function cleanup() {
  const socks = [sock]; try { for (const f of fs.readdirSync(path.join(TMUXDIR, 'tmux'))) socks.push(path.join(TMUXDIR, 'tmux', f)); } catch {}
  for (const s of socks) if (s.startsWith(TMUXDIR + '/') && fs.existsSync(s)) spawnSync(TMUX_BIN, ['-S', s, 'kill-server'], { stdio: 'ignore' });
  if (proc && proc.pid > 1) try { process.kill(proc.pid, 'SIGTERM'); } catch {}
  await sleep(300);
  if (!KEEP) { fs.rmSync(ROOT, { recursive: true, force: true }); fs.rmSync(TMUXDIR, { recursive: true, force: true }); } else console.log('留着：' + ROOT + ' 和 ' + TMUXDIR);
}
for (const [sig, code] of [['SIGTERM', 143], ['SIGINT', 130]]) process.on(sig, async () => { await cleanup(); process.exit(code); });

try {
  if (Object.keys(env).some((k) => k === 'LANG' || k.startsWith('LC_'))) { console.error('ABORT：服务环境里还有 LANG / LC_*'); await cleanup(); process.exit(2); }
  // 服务用登录 shell 找 claude：找到的必须是 BIN 里的假命令，不然不起服务（不能碰真的 claude）
  const found = spawnSync('/bin/zsh', ['-lc', 'command -v claude'], { env, encoding: 'utf8' }).stdout.trim().split('\n').pop();
  if (found !== path.join(BIN, 'claude')) { console.error('ABORT：登录 shell 找到的 claude 是 ' + found + '，不是假命令'); await cleanup(); process.exit(2); }
  const fd = fs.openSync(logFile, 'a');
  proc = spawn(NODE, [SERVER], { env, stdio: ['ignore', fd, fd] });
  let tok = '';
  const up = await until(async () => { try { tok = (rd(path.join(DATA, '.token')) || '').trim(); const h = await (await fetch('http://127.0.0.1:' + PORT + '/health')).json(); return !!(h.ok && tok); } catch { return false; } }, 20000);
  if (!up) { console.error('ABORT：服务起不来\n' + (rd(logFile) || '').slice(-1500)); await cleanup(); process.exit(2); }
  const hdr = { 'x-ccboard': tok, 'content-type': 'application/json' };
  const post = async (p, body) => (await fetch('http://127.0.0.1:' + PORT + p, { method: 'POST', headers: hdr, body: JSON.stringify(body) })).json();
  const state = async () => (await fetch('http://127.0.0.1:' + PORT + '/api/state?peek=1', { headers: hdr })).json();

  console.log('[U] 服务环境里没有 LANG / LC_*：中文文件夹里开一个窗口');
  const n = await post('/api/new', { prompt: '中文任务 CASEU', cwd: WORK });
  const runF = await until(() => fs.readdirSync(ARGV).find((f) => /^run\.[A-Za-z0-9]+$/.test(f) && (rd(path.join(ARGV, f)) || '').includes('CASEU') && rd(path.join(ARGV, f + '.pid'))), 8000);
  if (!n.ok || !runF) { console.error('ABORT：窗口没开出来 ' + JSON.stringify(n) + '\n' + (rd(logFile) || '').slice(-800)); await cleanup(); process.exit(2); }
  const run = path.join(ARGV, runF), pid = Number(rd(run + '.pid')), wsock = path.join(TMUXDIR, 'tmux', n.name + '.sock');
  // 登记成会话（pid 就是 tmux 那一格的进程），写三句他说的话：归档判「留着」
  const sid = crypto.randomUUID(), cwd = (rd(run + '.cwd') || '').trim();
  fs.writeFileSync(path.join(FH, '.claude/sessions', pid + '.json'), JSON.stringify({ pid, sessionId: sid, cwd, startedAt: Date.now(), kind: 'interactive', entrypoint: 'cli', status: 'idle' }));
  const pd = path.join(FH, '.claude/projects', cwd.replace(/[^A-Za-z0-9]/g, '-')); fs.mkdirSync(pd, { recursive: true });
  fs.writeFileSync(path.join(pd, sid + '.jsonl'), [1, 2, 3].map((i) => JSON.stringify({ type: 'user', message: { role: 'user', content: '第 ' + i + ' 句' }, origin: { kind: 'human' }, timestamp: new Date().toISOString(), sessionId: sid, cwd })).join('\n') + '\n');

  // 夹具：同样的环境、不带 -u 问这一格，Tab 真的被换掉了（这台机器的 tmux 不这样的话，下面几条在旧代码上也是绿的，等于没测）
  const raw = spawnSync(TMUX_BIN, ['-S', wsock, 'list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}\t#{pane_current_path}'], { env, encoding: 'utf8' });
  ok(raw.status === 0 && raw.stdout.trim() !== '' && !raw.stdout.includes('\t') && raw.stdout.includes('_'), '夹具：没有 locale、不带 -u 的 tmux 客户端把 list-panes 输出里的 Tab 和中文换成 _', JSON.stringify({ st: raw.status, out: raw.stdout.slice(0, 120), err: (raw.stderr || '').slice(0, 120) }));

  const card = await until(async () => { const st = await state(); const s = (st.sessions || []).find((x) => x.sid === sid); return s && s.channel === 'tmux' ? s : null; }, 12000);
  const st1 = await state(), s1 = (st1.sessions || []).find((x) => x.sid === sid);
  ok(!!card && card.tmux === n.name, '[U1] 卡片认出它住的窗格：channel = tmux、tmux = 开出来的会话名 ' + n.name, JSON.stringify(s1 ? { channel: s1.channel, tmux: s1.tmux } : { found: false, n: (st1.sessions || []).length }));

  const msg = '你好，世界：中文发话 CASEU2';
  const sr = await post('/api/send', { sid, text: msg });
  const got = await until(() => (rd(run + '.in') || '').includes('CASEU2') ? rd(run + '.in') : null, 8000);
  ok(sr.ok === true && !!got && got.split('\n').includes(msg), '[U2] /api/send 发中文：走 tmux 粘贴，窗口里收到的一字不差', JSON.stringify({ sr, got: (got || rd(run + '.in') || '').slice(0, 120) }));

  const ar = await post('/api/archive', { sid, force: true });
  const gone = await until(() => !alive(pid), 25000);
  const notes = ((await state()).notices || []).map((x) => x.text || x.message || JSON.stringify(x)).join(' | ');
  ok(ar.ok === true && gone && !/不是 Claude Code/.test(notes), '[U3] 归档：停得下来（不报「这个进程不是 Claude Code」）', JSON.stringify({ ar, alive: alive(pid), notes: notes.slice(0, 200) }));

  const wenv = rd(run + '.env') || '';
  ok(wenv.includes('HOME=') && !tokRe.test(wenv), '[U4] 窗口环境里没有多出 LANG / LC_*（-u 只管服务那一次的 tmux 客户端，不进窗口：守「不改脑子」）', (wenv.match(/^(LANG|LC_[A-Z_]+)=.*$/gm) || []).join(' ').slice(0, 160));
} catch (e) { fail++; console.log('  FAIL 测试本身出错：' + (e && e.stack || e)); }
await cleanup();
console.log(`\n没有 locale：${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
