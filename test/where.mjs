/**
 * [INPUT]: 测试文件自己所在的目录（HERE）；环境变量 T_WHERE_CHECK
 * [OUTPUT]: 导出 BAD_ROOTS、badRoot(dir, opts)、placeCheck(here, opts)
 * [POS]: test/ 的「这棵树放在哪」预检（12/6 除草 U5：#156 #158 两次在 /private/tmp 下跑，[10] 远程预览多红 21、26 条，和改动无关）。
 *        state.test、ui-check 开头调一次：真实路径落在 /private/tmp、/private/var/folders（scratchpad、mktemp、$TMPDIR）下就说出来。
 *        先只记录（新闸门先只记录、看过误报再拦），T_WHERE_CHECK=stop 才退 2。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs';

// realpath 以后的前缀（/tmp、/var 在 macOS 上是 /private/tmp、/private/var 的链接，realpath 会走过去；不走 realpath 的写法也一并认）
export const BAD_ROOTS = ['/private/tmp/', '/private/var/folders/', '/tmp/', '/var/folders/'];

// dir 的真实路径落在哪个临时根下：返回那个根；不在任何一个下返回 ''；realpath 失败返回 null（不知道）
export function badRoot(dir, { realpath = fs.realpathSync } = {}) {
  let real;
  try { real = realpath(dir); } catch { return null; }
  const p = String(real).replace(/\/?$/, '/');
  return BAD_ROOTS.find((r) => p.startsWith(r)) || '';
}

// 开跑前那一下 → { ok, lines, mode }；mode=stop 且不 ok 时调用方退 2
export function placeCheck(here, { mode = process.env.T_WHERE_CHECK || 'warn', realpath } = {}) {
  const tag = mode === 'stop' ? '[测试位置]' : '[测试位置·只记录]';
  const r = badRoot(here, { realpath });
  if (r === '') return { ok: true, lines: [], mode };
  if (r === null) return { ok: false, mode, lines: [`${tag} 读不到 ${here} 的真实路径，不知道这棵树放在哪`] };
  return { ok: false, mode, lines: [`${tag} 这棵测试树在 ${r} 下（${here}）：state.test [10] 远程预览、ui-check 的预览段会多红二十来条、和改动无关（#156 #158）。拷到 ~/Projects/board-wip/ 下再跑`] };
}
