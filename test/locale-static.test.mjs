/**
 * [INPUT]: 只读 server.mjs 中直接传给 TMUX_BIN 的参数数组，和字符串里拼的 tmux 命令（看护脚本的 "$tm" …、去终端的 `${TMUX_BIN} …`）。
 * [OUTPUT]: 列出缺少 -u 的调用行号。漏传或未找到调用时退出码为 1。
 * [POS]: 补足 locale.test.mjs 未走到的调用路径。不执行 tmux。
 *        12/16 Astra 审 5：字符串里拼的命令原来不查（看护收尾的 list-sessions、去终端的 attach 都漏了 -u）。"$tm" -D 只起服务器、不接客户端（-u 只管客户端），单独列出不算。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import fs from 'node:fs';

const src = fs.readFileSync(process.argv[2] || new URL('../server.mjs', import.meta.url), 'utf8');   // 可以指着另一份 server.mjs 跑（核旧版红不红）
const lineOf = (i) => src.slice(0, i).split('\n').length;
const calls = [...src.matchAll(/\bTMUX_BIN\s*,\s*\[([^\]]*)\]/g)];
if (!calls.length) throw new Error('server.mjs 中未找到 TMUX_BIN 直接调用');
const missing = calls.filter(m => !/(?:^|,)\s*(['"])-u\1\s*(?:,|$)/.test(m[1]));
for (const m of missing) console.log(`FAIL server.mjs:${lineOf(m.index)} TMUX_BIN 参数缺少 -u`);
console.log(`TMUX_BIN 直接调用：${calls.length - missing.length} 过，${missing.length} 没过`);

// 字符串里拼的 tmux 命令：紧跟着的第一个参数要是 -u
const strs = [...src.matchAll(/(?:"\$tm"|\$\{TMUX_BIN\})[ \t]+(\S+)/g)];
const serverOnly = strs.filter(m => m[1] === '-D'), client = strs.filter(m => m[1] !== '-D');
const bad = client.filter(m => m[1] !== '-u');
for (const m of bad) console.log(`FAIL server.mjs:${lineOf(m.index)} 字符串里的 tmux 命令缺少 -u（第一个参数是 ${m[1]}）`);
for (const m of serverOnly) console.log(`note server.mjs:${lineOf(m.index)} "$tm" -D 只起服务器、不接客户端，不要求 -u`);
if (client.length < 2) console.log(`FAIL 字符串里的 tmux 命令只找到 ${client.length} 条（至少该有看护收尾的 list-sessions 和去终端的 attach 两条）：认法可能失效了`);
console.log(`字符串里的 tmux 命令：${client.length - bad.length} 过，${bad.length} 没过`);
if (missing.length || bad.length || client.length < 2) process.exitCode = 1;
