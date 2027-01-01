/**
 * [INPUT]: 依赖 ../server.mjs（或命令行给的另一份目录）；依赖 tmux（/opt/homebrew/bin/tmux，每份试验服务一个私有套接字）。不碰真 claude、真主目录、线上 4747。
 * [OUTPUT]: 逐项 ok / FAIL；退出码 0 = 全过，1 = 有没过的，2 = 参数不对。
 * [POS]: test/ 的「最短 PATH 起服务也找得到 claude」回归测试（12/15 掉电后开机自启，所有新窗口一开就退）。
 * [PROTOCOL]: 改了 server.mjs 的 loadLoginPath / binOptions / recordBin / findClaude 或 binpath.mjs，同步看这里。
 */
// 用法：node test/minpath.test.mjs [server.mjs 所在目录，默认仓库根] [shell|fallback|both，默认 both]
// 12/15 win-e0 写：复现掉电后开机自启那种最短 PATH（/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin，
// 也就是 .zprofile 只有 brew shellenv 时 zsh -lc 给的），claude 只在 ~/.local/npm-global/bin（只写在 .zshrc 里）。
//   shell：CCBOARD_BIN_FALLBACKS 指到一个空目录，只能靠「问交互登录 shell 的 PATH」找到 claude
//   fallback：CCBOARD_LOGIN_PATH=0 不问，只能靠常见安装位置兜底找到
// 每种情形开一个窗口（POST /api/new），要开得出来、日志里有 claude 的绝对路径。旧代码两种都该红。
// 假主目录、自己的端口和 tmux 套接字（-S 绝对路径），收尾只关这个沙盒里的套接字、只停自己起的服务。
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';

import { fileURLToPath } from 'node:url';
const dir = process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const which = process.argv[3] || 'both';
if (!['shell', 'fallback', 'both'].includes(which)) { console.log('用法：node test/minpath.test.mjs [目录] [shell|fallback|both]'); process.exit(2); }
if (which === 'both') {   // 两种情形各起一份服务，串着跑
  let bad = 0;
  for (const m of ['shell', 'fallback']) { const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), dir, m], { stdio: 'inherit' }); if (r.status !== 0) bad++; }
  console.log(`minpath.test：${bad ? bad + ' 种情形没过' : '两种情形都过'}`);
  process.exit(bad ? 1 : 0);
}
const mode = which;
const TMUX = '/opt/homebrew/bin/tmux';
const SBX = fs.mkdtempSync('/private/tmp/ccb-minpath-');
const HOME = path.join(SBX, 'home'), DATA = path.join(SBX, 'data'), BIN = path.join(HOME, '.local/npm-global/bin');
fs.mkdirSync(BIN, { recursive: true }); fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(path.join(SBX, 'empty'));
const fake = path.join(BIN, 'claude');
fs.writeFileSync(fake, '#!/bin/bash\nif [ "$1" = "--help" ]; then echo "  -n, --name <name>  session name"; exit 0; fi\nexec /bin/sleep 120\n');
fs.chmodSync(fake, 0o755);
// .zshrc 先打印一行杂项（真 .zshrc 也会），再把 npm-global 放进 PATH
fs.writeFileSync(path.join(HOME, '.zshrc'), 'echo "zshrc 打个招呼"\nprint -n "\\e]0;x\\a"\npath=("$HOME/.local/npm-global/bin" $path)\nexport PATH\nprecmd() { print -Pn "\\e]0;%1~\\a" }\n');   // 照真 .zshrc：打印一行，再写一段不换行的窗口标题（12/15 审出它让 PATH 粘在标题后面）
const PORT = 4960 + Math.floor(Math.random() * 20);
const env = {
  HOME, PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin',
  CCBOARD_DATA: DATA, CCBOARD_PORT: String(PORT), CCBOARD_PREVIEW_PORT: String(PORT + 100), CCBOARD_REMOTE_PORT: String(PORT + 200),
  CCBOARD_TMUX_SOCKET: path.join(SBX, 'tmux.sock'),
  ...(mode === 'shell' ? { CCBOARD_BIN_FALLBACKS: path.join(SBX, 'empty') } : { CCBOARD_LOGIN_PATH: '0' }),
};
const outFile = path.join(SBX, 'server.out');
const child = spawn(process.execPath, [path.join(dir, 'server.mjs')], { env, stdio: ['ignore', fs.openSync(outFile, 'w'), fs.openSync(outFile, 'a')] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const req = (method, p, tok, body) => new Promise((res, rej) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: { 'x-ccboard': tok, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) } }, (rs) => {
    let b = ''; rs.on('data', (c) => (b += c)); rs.on('end', () => { try { res(JSON.parse(b)); } catch { rej(new Error('bad json ' + b.slice(0, 120))); } });
  });
  r.on('error', rej); if (data) r.write(data); r.end();
});
const log = () => { try { return fs.readFileSync(outFile, 'utf8'); } catch { return ''; } };
let pass = 0, fail = 0;
const check = (label, ok, got) => { if (ok) pass++; else fail++; console.log((ok ? 'ok   ' : 'FAIL ') + label + (got ? '  → ' + got : '')); };
try {
  let tok = null;
  for (let i = 0; i < 60 && !tok; i++) { await sleep(500); try { tok = fs.readFileSync(path.join(DATA, '.token'), 'utf8').trim(); await req('GET', '/api/state?peek=1', tok); } catch { tok = null; } }
  if (!tok) throw new Error('服务没起来：' + log().slice(-400));
  const r = await req('POST', '/api/new', tok, { prompt: 'hi', cwd: HOME });
  check(`${mode}：最短 PATH 下 /api/new 开得出窗口`, r && r.ok === true, JSON.stringify(r).slice(0, 160));
  const lines = log().split('\n');
  const pathLine = lines.find((l) => l.startsWith('path ')) || '';
  const binLine = lines.find((l) => l.startsWith('bin ') && l.includes(' claude ')) || '';
  if (mode === 'shell') check('shell：日志 path 行写了新增目录', /新增 [1-9]\d* 个目录/.test(pathLine), pathLine.slice(0, 120));
  check(`${mode}：日志写出 claude 的绝对路径、来源是 ${mode}`, binLine.includes(' ' + fake + '（' + mode + '）'), binLine.slice(0, 160));
  const helpLine = lines.find((l) => l.includes('--help 问不出来')) || '';
  check(`${mode}：没有「--help 问不出来」`, !helpLine, helpLine.slice(0, 120));
} catch (e) { fail++; console.log('FAIL 跑不起来：' + e.message); }
finally {
  try { child.kill('SIGTERM'); } catch {}
  for (let i = 0; i < 20 && child.exitCode === null && child.signalCode === null; i++) await sleep(200);
  if (child.exitCode === null && child.signalCode === null) { try { child.kill('SIGKILL'); } catch {} }
  // 只关这个沙盒里的 tmux 套接字
  const socks = [];
  const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isDirectory()) walk(p); else if (n.isSocket()) socks.push(p); } };
  try { walk(SBX); } catch {}
  for (const s of socks) spawnSync(TMUX, ['-S', s, 'kill-server'], { stdio: 'ignore', timeout: 5000 });
  console.log(`收尾：关了沙盒里 ${socks.length} 个 tmux 套接字，服务 pid ${child.pid} 已停`);
  if (process.env.KEEP !== '1') fs.rmSync(SBX, { recursive: true, force: true }); else console.log('留着 ' + SBX);
}
console.log(`${mode}：${pass} 过，${fail} 不过`);
process.exit(fail ? 1 : 0);
