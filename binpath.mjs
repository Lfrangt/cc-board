/**
 * [INPUT]: 服务传入 shell 输出、主目录和可执行文件检查。
 * [OUTPUT]: parseShellPath、parseMarkedPath、mergePath 整理 PATH。refindPath 决定重开时的目录顺序。fallbacks、pickBin 选命令并标明来源。
 * [POS]: server.mjs 启动和开窗共用的纯规则。进程和文件检查留在服务端。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import path from 'node:path';

// 交互配置也能往标准输出写字。只认最后一行以 / 开头的结果。
export function parseShellPath(out) {
  return (out || '').split(/\r?\n/).findLast(line => line.startsWith('/')) || null;
}

// 问登录 shell 的 PATH 时带一个标记：交互配置可能先打印不换行的东西（12/15 审出：~/.zshrc 的 _ghostty_title 写窗口标题 \e]0;…\a，不换行，
// PATH 就粘在同一行后面，按「行首是 /」找会落空）。取最后一个「标记=/…」，遇到换行、BEL、ESC 截断。
export const PATH_MARK = '__CCB_PATH__=';
export function parseMarkedPath(out) {
  let last = null;
  for (const m of String(out || '').matchAll(/__CCB_PATH__=(\/[^\r\n\x07\x1b]*)/g)) last = m[1];
  return last;
}

export function mergePath(base, extra) {
  const dirs = [base, extra].join(':').split(':').filter(Boolean);
  return [...new Set(dirs)].join(':');
}

// 试验场沿用启动时的顺序，只让更新后新出现的目录排在假命令前。
export function refindPath(base, login, sandbox) {
  if (!sandbox) return mergePath(login, base);
  const known = new Set((base || '').split(':'));
  const added = login.split(':').filter(dir => !known.has(dir)).join(':');
  return mergePath(added, base);
}

export function fallbacks(name, home) {
  const dirs = [path.join(home, '.local/npm-global/bin'), path.join(home, '.local/bin')];
  if (name === 'claude') dirs.push(path.join(home, '.claude/local'));
  dirs.push('/opt/homebrew/bin', '/usr/local/bin');
  return dirs.map(dir => path.join(dir, name));
}

// 异步问过 shell 的服务可直接传结果。测试也可注入同步查找函数。
export function pickBin(name, { lookup, exists, home, candidates = fallbacks(name, home) }) {
  const shell = typeof lookup === 'function' ? lookup(name) : lookup;
  if (shell && path.isAbsolute(shell) && exists(shell)) return { path: shell, how: 'shell' };
  const file = candidates.find(p => path.isAbsolute(p) && exists(p));
  return file ? { path: file, how: 'fallback' } : null;
}
