#!/usr/bin/env node
/**
 * [INPUT]: 读 <数据目录>/.token（CCBOARD_DATA，没设就是 ~/Library/Application Support/cc-board），连 127.0.0.1:<CCBOARD_PORT，默认 4747> 的总控台服务。不带 Origin。
 * [OUTPUT]: list 每个窗口一行；send 打一行 <id> <state>；status 打这一条现在的状态。服务回 ok:false 或连不上：原因写到 stderr，退出码 1。
 * [POS]: 「窗口之间转发」的命令行（规则在 relay.mjs，接口在 server.mjs 的 relayApi）。发件人由服务按连接认，这里不报、也不能报。
 *        用法：relay-cli.mjs list | send <to> 文字… | send <to> -f 文件 | send <to> -（从 stdin 读）| status <id>
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const DATA = process.env.CCBOARD_DATA || path.join(os.homedir(), 'Library/Application Support/cc-board');
const PORT = Number(process.env.CCBOARD_PORT || 4747);
const USAGE = '用法：relay-cli.mjs list | send <to> 文字… | send <to> -f 文件 | send <to> - | status <id>';

const die = (msg) => { process.stderr.write(String(msg).replace(/\s+$/, '') + '\n'); process.exit(1); };

function token() {
  let t = '';
  try { t = fs.readFileSync(path.join(DATA, '.token'), 'utf8').trim(); } catch (e) { die('读不了总控台的口令文件（' + e.code + '）：总控台没装或没起过？'); }
  if (!t) die('口令文件是空的');
  return t;
}

function call(method, p, body) {
  const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, method, path: p, timeout: 30000,
      headers: { 'x-ccboard': token(), ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) } }, (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(parts).toString('utf8');
        let j; try { j = JSON.parse(raw); } catch { return reject(new Error('服务回的不是 JSON（HTTP ' + res.statusCode + '）')); }
        resolve(j && typeof j === 'object' ? j : {});
      });
    });
    req.on('timeout', () => req.destroy(new Error('等了 30 秒没回')));
    req.on('error', (e) => reject(new Error('连不上 127.0.0.1:' + PORT + '（' + (e.code || e.message) + '）')));
    if (data) req.write(data);
    req.end();
  });
}

const okOr = (j) => { if (!j || j.ok !== true) die((j && (j.error || j.why)) || '服务没说 ok'); return j; };

async function readStdin() {
  const parts = [];
  for await (const c of process.stdin) parts.push(c);
  return Buffer.concat(parts).toString('utf8');
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'list') {
    const j = okOr(await call('GET', '/api/relay/peers'));
    for (const p of j.peers || []) {
      const flag = p.self ? '  ← 你' : p.why ? '  （' + p.why + '）' : '';
      console.log(`${p.tmux}\t${p.provider}\t${p.status}\t${p.name}${flag}`);
    }
    if (!j.you) process.stderr.write('（没认出你是哪个总控台窗口：在总控台开的窗口里跑才能 send）\n');
    return;
  }
  if (cmd === 'send') {
    const [to, ...words] = rest;
    if (!to) die(USAGE);
    let text;
    if (words.length === 1 && words[0] === '-') text = await readStdin();
    else if (words[0] === '-f') {
      if (words.length !== 2) die(USAGE);
      try { text = fs.readFileSync(words[1], 'utf8'); } catch (e) { die('读不了 ' + words[1] + '（' + e.code + '）'); }
    } else text = words.join(' ');
    if (!String(text).trim()) die('没有内容');
    const j = okOr(await call('POST', '/api/relay', { to, text }));
    console.log(`${j.id} ${j.state}${j.why ? ' ' + j.why : ''}`);
    return;
  }
  if (cmd === 'status') {
    const [id] = rest;
    if (!id) die(USAGE);
    const j = okOr(await call('GET', '/api/relay/status?id=' + encodeURIComponent(id)));
    console.log(`${j.id} ${j.state}${j.why ? ' ' + j.why : ''} → ${(j.to && j.to.tmux) || '?'}`);
    return;
  }
  die(USAGE);
}

main(process.argv.slice(2)).catch((e) => die(e.message || e));
