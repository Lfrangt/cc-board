/**
 * [INPUT]: server.mjs、tmux、假主目录 / 配置 / Claude 命令（只记 cwd 和 argv）。
 * [OUTPUT]: 从 /api/new 核对新会话的目录、附注、列头 pin 和原有默认值。
 * [POS]: 隔离的启动测试，不碰真实会话或终端。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const SERVER = path.resolve(process.argv[2] || fileURLToPath(new URL('../server.mjs', import.meta.url)));
const prompt = 'Fix the test';
const project = { key: 'acme', name: 'Untrusted label' };
const config = { projects: [{ key: 'acme', name: 'Acme', word: 'Acme' }] };
const legacyNote = '\n\n<system-reminder>这条任务是从总控台新建的，工作目录是主目录。用户没有指定文件夹，也不想被问放在哪里。请自己判断它属于哪个现有项目（先查记忆和 ~/Projects 下的文件夹），在那个项目的文件夹里做；是全新的东西就在 ~/Projects 下新建一个文件夹。不要把工程文件直接放在主目录。</system-reminder>';

async function until(read, message) {
  for (let i = 0; i < 100; i++) {
    const value = await read();
    if (value) return value;
    await sleep(50);
  }
  assert.fail(message);
}

async function fixture(t, settings) {
  const home = fs.mkdtempSync('/tmp/ccb-new-');
  const data = path.join(home, 'data'), bin = path.join(home, 'bin');
  const launchFile = path.join(home, 'launch'), socket = path.join(home, 'ccb.sock');
  const start = path.join(home, 'Work Hub');
  for (const dir of [data, bin, start, path.join(home, 'Team Repos')]) fs.mkdirSync(dir);
  const fake = path.join(bin, 'claude');
  fs.writeFileSync(fake, '#!/bin/sh\n[ "$1" != --help ] || exit 0\nprintf "%s\\0" "$PWD" "$@" > "$T_NEW_LAUNCH"\nexec /bin/sleep 30\n', { mode: 0o755 });
  fs.writeFileSync(path.join(home, '.zprofile'), 'export PATH="' + bin + ':$PATH"\n');
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ ...config, ...settings, updateCheck: false }));
  const pick = net.createServer().listen(0, '127.0.0.1');
  await once(pick, 'listening');
  const port = pick.address().port;
  await new Promise((resolve, reject) => pick.close((error) => error ? reject(error) : resolve()));
  const env = { HOME: home, ZDOTDIR: home, PATH: bin + ':/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
    T_NEW_LAUNCH: launchFile, TERM: 'xterm-256color', CCBOARD_DATA: data, CCBOARD_PORT: String(port),
    CCBOARD_PREVIEW_PORT: '0', CCBOARD_TMUX_SOCKET: socket };
  let server;
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit'); server.kill(); await exited;
    }
    const sockets = path.join(home, 'tmux');
    if (fs.existsSync(sockets)) for (const s of fs.readdirSync(sockets)) {
      spawnSync('tmux', ['-S', path.join(sockets, s), 'kill-server'], { env });
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  assert.equal(execFileSync('/bin/zsh', ['-lc', 'command -v claude'], { env, encoding: 'utf8' }).trim(), fake);
  const base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [SERVER], { env, stdio: 'ignore' });
  await until(async () => {
    const h = await fetch(base + '/health', { signal: AbortSignal.timeout(500) }).then((r) => r.json()).catch(() => null);
    return h?.pid === server.pid && h.sandbox && h.data === data;
  }, 'isolated server did not start');
  const headers = { 'x-ccboard': fs.readFileSync(path.join(data, '.token'), 'utf8').trim(),
    'content-type': 'application/json', origin: base };
  return { home, start,
    pin: (name) => JSON.parse(fs.readFileSync(path.join(data, 'pins.json'), 'utf8'))[name],
    async launch(body, shouldOpen = true) {
      fs.rmSync(launchFile, { force: true });
      const r = await fetch(base + '/api/new', { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
      assert.equal(r.status, 200);
      const result = await r.json();
      assert.equal(result.ok, shouldOpen, JSON.stringify(result));
      if (!shouldOpen) { assert.ok(!fs.existsSync(launchFile)); return result; }
      const capture = await until(() => fs.existsSync(launchFile) && fs.readFileSync(launchFile, 'utf8'), 'fake Claude did not run');
      const [cwd, ...args] = capture.slice(0, -1).split('\0');
      return { result, cwd: fs.realpathSync(cwd), args };
    } };
}

test('omitting the new keys preserves the home directory and exact Chinese note', async (t) => {
  const f = await fixture(t, {});
  const r = await f.launch({ prompt });
  assert.equal(r.cwd, fs.realpathSync(f.home));
  assert.deepEqual(r.args, [prompt + legacyNote]);
  const p = await f.launch({ prompt, cwd: '~', project });
  assert.equal(p.cwd, fs.realpathSync(f.home));
  assert.deepEqual(p.args, [prompt + '\n\n<system-reminder>这条任务是在总控台「Acme」那一列里新建的，属于「Acme」这个项目。工作目录是主目录。先查记忆和 ~/Projects 下的文件夹，找到这个项目的文件夹，在那里做，不要问放在哪。不要把工程文件直接放在主目录。</system-reminder>']);
  assert.equal(f.pin(p.result.name).key, 'acme');
});

test('English can be enabled without changing either default directory', async (t) => {
  const f = await fixture(t, { newSessionNoteLanguage: 'en' });
  const r = await f.launch({ prompt });
  assert.equal(r.cwd, fs.realpathSync(f.home));
  assert.match(r.args[0], /The working directory is your home directory\..*find.*~\/Projects.*create.*~\/Projects/);
});

test('configured start directory and project root reach Claude with the English note', async (t) => {
  const f = await fixture(t, { newSessionCwd: '~/Work Hub', projectRoot: '~/Team Repos', newSessionNoteLanguage: 'en' });
  const r = await f.launch({ prompt });
  await t.test('launches in the configured directory', () => assert.equal(r.cwd, fs.realpathSync(f.start)));
  await t.test('appends English find/create instructions using the configured project root', () => {
    assert.equal(r.args.length, 1);
    assert.match(r.args[0], /^Fix the test\n\n<system-reminder>.*find.*~\/Team Repos.*create.*~\/Team Repos.*<\/system-reminder>$/i);
    assert.doesNotMatch(r.args[0], /[\p{Script=Han}]|~\/Projects/u);
  });
  await t.test('pin note uses the server project name and preserves pins.json', async () => {
    const p = await f.launch({ prompt, project });
    assert.equal(p.cwd, fs.realpathSync(f.start));
    assert.match(p.args[0], /<system-reminder>.*Acme.*~\/Team Repos.*<\/system-reminder>$/);
    assert.doesNotMatch(p.args[0], /Untrusted label|[\p{Script=Han}]/u);
    assert.deepEqual([f.pin(p.result.name).key, f.pin(p.result.name).name], ['acme', 'Acme']);
  });
  await t.test('folder-backed pin identifies its folder under the configured root', async () => {
    const p = await f.launch({ prompt, project: { key: 'dir:tone-lab', name: 'Tone-Lab' } });
    assert.match(p.args[0], /~\/Team Repos.*starts with.*Tone-Lab/);
    assert.equal(f.pin(p.result.name).key, 'dir:tone-lab');
  });
  await t.test('explicit cwd wins without a note', async () => {
    const override = await f.launch({ prompt, cwd: '~' });
    assert.equal(override.cwd, fs.realpathSync(f.home));
    assert.deepEqual(override.args, [prompt]);
  });
  await t.test('blank session uses the default without a note', async () => {
    const blank = await f.launch({});
    assert.equal(blank.cwd, fs.realpathSync(f.start));
    assert.deepEqual(blank.args, []);
  });
});

test('a configured directory that does not exist is rejected before launch', async (t) => {
  const f = await fixture(t, { newSessionCwd: '~/missing' });
  const r = await f.launch({ prompt }, false);
  assert.ok(r.error.endsWith('/missing'), r.error);
});
