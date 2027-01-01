#!/usr/bin/env node
/**
 * [INPUT]: 依赖 Claude Code 往状态栏命令的 stdin 里给的 JSON（session_id、rate_limits、prompt_cache 的 ttl 和 expires_at）；依赖环境变量 CCBOARD_DATA（数据目录，默认和服务一样）和可选的 CCBOARD_ACCOUNT（这个会话是用哪个号开的）。
 * [OUTPUT]: 往 <数据目录>/limits/claude-<session_id>.json 写 { v, at, session, account, rate_limits }，at = 这组百分数从官方回复里来的时刻，不是脚本运行的时刻；往 stdout 打一行 `main · 5h 6% · 7d 1%`（没有 rate_limits 就什么也不打）。永远退出码 0，出什么错都不往终端吐。
 * [POS]: Claude 周额度的取数口。Claude Code 不把额度写进对话记录，只在状态栏 JSON 里给，所以挂成状态栏命令（settings.json 的 statusLine）。
 *        只存 rate_limits 两个窗口的百分比和截止时间，不存状态栏 JSON 里的其它东西（路径、费用、模型、对话内容），不读登录凭据，不联网。
 *        文件名由 limits.mjs 的 tapFile() 定，汇总也在 limits.mjs；这里只管写，内容没变、或存着的那份更新（同一个会话开着两份进程），就不写。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 状态栏不只在有新回复时跑：缓存满 1 小时到期、窗口改大小、切权限模式都会重跑一次，那时给的 rate_limits 还是上一次回复带来的旧数。
// 12/21 以前 at 一律写「现在」，闲着的窗口就把几小时、几天前的数冒充最新：实测约一半的读数正好在最后回复满 1 小时那一刻被重写过，
// 按这种假读数会把活派到快满的号上，读数也会凭空从高掉到低。
// 最后一次回复的时刻从主对话的缓存算：每次回复都让缓存重新计时，所以 到期 − 寿命 = 上一次回复（prompt_cache，Claude Code 2.1.251 起）。
// 算不出来（旧版、这次回复没用缓存、寿命的写法变了、时钟不对）回 null。
const TTL_MS = { s: 1000, m: 60000, h: 3600000 };
function repliedAt(pc, now) {
  const m = /^(\d+)([smh])$/.exec((pc && pc.ttl) || ''); if (!m || typeof pc.expires_at !== 'number') return null;
  const t = pc.expires_at * 1000 - m[1] * TTL_MS[m[2]];
  return t > 0 && t < now + 5000 ? Math.min(t, now) : null;      // expires_at 是整秒，刚回复完时会比现在多出不到 1 秒
}
// 算不出来时的退路：和上次存的比。同一个号、数字都没变 = 没有新消息，留着上次的时刻；少了一个窗口，只有它真到点了才不算新消息
const usable = (prev, now) => !!prev && typeof prev.at === 'number' && prev.at > 0 && prev.at <= now && !!prev.rate_limits && typeof prev.rate_limits === 'object';
const nothingNew = (prev, next, now) => usable(prev, now) && prev.account === next.account
  && Object.entries(next.rate_limits).every(([k, w]) => JSON.stringify(w) === JSON.stringify(prev.rate_limits[k]))
  && Object.entries(prev.rate_limits).every(([k, p]) => !!next.rate_limits[k] || !(p && p.resets_at * 1000 > now));
// 同一个会话开着两份进程时，两份写的是同一个文件，闲着的那份手里是更早的数（12/21 独立审提的）。说不出自己回复得更晚、同一期里又没有一格更高，就不覆盖存着的那份。
// 数字更高的照写：主对话在等子 agent 时，数字会涨、主对话最后一次回复的时刻不动，at 会偏旧，不会偏新。
// 同一期：截止时间差 60 秒以内，和 limits.mjs 的 PERIOD_SLACK_MS 一样。两份不是同一个号时数字不能比，只看谁回复得晚
const behind = (prev, next, t, now) => {
  if (!usable(prev, now) || (t !== null && t >= prev.at)) return false;
  if (prev.account !== next.account) return t !== null;
  return Object.entries(next.rate_limits).every(([k, w]) => { const p = prev.rate_limits[k]; return !!p && Math.abs(p.resets_at - w.resets_at) <= 60 && p.used_percentage >= w.used_percentage; });
};

const pct = (w) => (w && typeof w.used_percentage === 'number' ? Math.round(w.used_percentage) + '%' : '');

async function main() {
  const input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  const rl = input && input.rate_limits; if (!rl || typeof rl !== 'object') return;
  const five = rl.five_hour, seven = rl.seven_day; if (!five && !seven) return;
  const account = /^[\w.@-]{1,40}$/.test(process.env.CCBOARD_ACCOUNT || '') ? process.env.CCBOARD_ACCOUNT : null;
  const dir = path.join(process.env.CCBOARD_DATA || path.join(os.homedir(), 'Library/Application Support/cc-board'), 'limits');
  try {
    const { tapFile } = await import('./limits.mjs');
    const file = tapFile(dir, input.session_id);
    if (file) {
      const keep = {}; if (five) keep.five_hour = { used_percentage: five.used_percentage, resets_at: five.resets_at }; if (seven) keep.seven_day = { used_percentage: seven.used_percentage, resets_at: seven.resets_at };
      const now = Date.now(); let old = '', prev = null; try { old = fs.readFileSync(file, 'utf8'); prev = JSON.parse(old); } catch {}
      const next = { v: 1, at: now, session: input.session_id, account, rate_limits: keep };
      const t = repliedAt(input.prompt_cache, now), same = nothingNew(prev, next, now);
      next.at = t ?? (same ? prev.at : now);
      const body = JSON.stringify(next);
      if (body !== old && (same || !behind(prev, next, t, now))) { fs.mkdirSync(dir, { recursive: true }); const tmp = file + '.tmp' + process.pid; fs.writeFileSync(tmp, body, { mode: 0o600 }); fs.renameSync(tmp, file); }
    }
  } catch {}
  process.stdout.write([account, pct(five) && '5h ' + pct(five), pct(seven) && '7d ' + pct(seven)].filter(Boolean).join(' · '));
}
main().catch(() => {});      // 不调 process.exit：管道里的输出还没写完就退出会被截断；自然退出码就是 0
