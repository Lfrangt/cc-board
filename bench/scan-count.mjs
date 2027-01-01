/**
 * [INPUT]: 环境变量 SCAN_COUNT_FILE（写到哪）、HOME（认 ~/.claude/sessions）
 * [OUTPUT]: 每秒把「服务每次扫描的时刻」写进 SCAN_COUNT_FILE：{ n, at: [毫秒, …] }（最多记最近 5000 次）
 * [POS]: bench/cpu.mjs 和 test/push.test.mjs 用 `node --import <这个文件>` 挂在试验服务上数扫描；服务的代码一个字不改，所以改前 / 改后两份 server.mjs 用同一把尺子。
 *        认法：scanSessions() 一开头读一次 ~/.claude/sessions（fs.readdirSync），调用栈里有 scanSessions / scanNow 的那一次才算（别处也读这个文件夹）。
 *        线上不会带 --import，这份文件也不在 build.sh 的拷贝表里。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT = process.env.SCAN_COUNT_FILE, SESS = path.join(process.env.HOME || '', '.claude', 'sessions');
if (OUT) {
  const orig = fs.readdirSync, at = []; let n = 0, dirty = false;
  fs.readdirSync = function (p, ...rest) {
    if (p === SESS && /\bat (?:scanSessions|scanNow) /.test(new Error().stack || '')) { n++; at.push(Date.now()); if (at.length > 5000) at.shift(); dirty = true; }
    return orig.call(this, p, ...rest);
  };
  const dump = () => { if (!dirty) return; dirty = false; try { fs.writeFileSync(OUT + '.tmp', JSON.stringify({ n, at })); fs.renameSync(OUT + '.tmp', OUT); } catch {} };
  setInterval(dump, 500).unref();
  process.on('exit', dump);
}
