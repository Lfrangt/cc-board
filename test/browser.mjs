/**
 * [INPUT]: 依赖 playwright-core（devDependency）；可选环境变量 CCBOARD_CHROMIUM（浏览器可执行文件的路径）；缓存目录 ~/Library/Caches/ms-playwright 里的 headless shell
 * [OUTPUT]: 导出 launch()（静音无头 Chromium）、browserPath()、sleep()
 * [POS]: test/ui-check.mjs 唯一的浏览器入口。不碰真实的 Chrome，不出声。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { chromium } from 'playwright-core';

// 三个静音参数都带：只带 --mute-audio 时，系统仍会打开音频输出设备
const MUTE = ['--mute-audio', '--disable-audio-output', '--disable-speech-api'];

// ~/Library/Caches/ms-playwright 里版本号最大的 headless shell；没有就返回 null
function cachedShell() {
  const root = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  let dirs = [];
  try { dirs = fs.readdirSync(root).filter((d) => d.startsWith('chromium_headless_shell-')); } catch { return null; }
  dirs.sort((a, b) => parseInt(b.split('-')[1], 10) - parseInt(a.split('-')[1], 10));
  for (const d of dirs) {
    const base = path.join(root, d);
    for (const sub of fs.readdirSync(base)) {
      const exe = path.join(base, sub, 'chrome-headless-shell');
      if (fs.existsSync(exe)) return exe;
    }
  }
  return null;
}

// 顺序：环境变量 → 缓存里最新的 headless shell → undefined（交给 playwright 自己找）
export function browserPath() {
  return process.env.CCBOARD_CHROMIUM || cachedShell() || undefined;
}

// 关上下文 / 浏览器之前先把拦截撤掉（ignoreErrors）：页面每 1.2 秒轮询一次 /api/state，拦截回调里的 route.fetch 正好在关的那一刻发出去，
// 就会抛 TargetClosedError，整个 ui-check 当场退出（12/09 PR 的 CI：夹具撑够时间以后，跑到「架构 · 分支负责人」那段红在这里）。这是 Playwright 报错里自己给的办法
const quiet = async (ctx) => { for (const p of ctx.pages()) await p.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {}); await ctx.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {}); };
export async function launch({ args = [], ...rest } = {}) {
  const b = await chromium.launch({ headless: true, executablePath: browserPath(), args: [...MUTE, ...args], ...rest });
  const newContext = b.newContext.bind(b), closeB = b.close.bind(b);
  b.newContext = async (...a) => { const ctx = await newContext(...a), closeC = ctx.close.bind(ctx); ctx.close = async (...x) => { await quiet(ctx); return closeC(...x); }; return ctx; };
  b.close = async (...x) => { for (const ctx of b.contexts()) await quiet(ctx); return closeB(...x); };
  return b;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
