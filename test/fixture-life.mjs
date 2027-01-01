/**
 * [INPUT]: state.test.mjs --ui 写的 .tmp/ui-fixture.json（born / deadline / pid）；环境变量 UI_ONLY、UI_NEED_S、UI_FIXTURE_CHECK
 * [OUTPUT]: 导出 NEED_FULL_S、NEED_ONE_S、lifeFields()、needFor()、pidAlive()、judgeFixture()、watchFixture()
 * [POS]: test/ 的界面夹具寿命（12/6 除草 U3：#124 #127 #129 #131 #140 #173 六次「夹具到点、界面整片散红」）。
 *        夹具的寿命 = 假会话 /bin/sleep（mk() 的 FAKE_S）和 T_UI_SECONDS 哪个先到；state.test 把它写进 ui-fixture.json，
 *        ui-check 开跑前拿「这一趟要跑多久」去比，跑的途中每 5 秒看一次夹具进程在不在、到没到点。
 *        先只记录（新闸门先只记录、看过误报再拦），UI_FIXTURE_CHECK=stop 才退 2。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */

// 一趟要多久：整套 ui-check 在 0.3.15–0.3.18 出包时从夹具好了到跑完 16.0–16.5 分钟（release-live/runs/*/tests/run.log），留一成多余量；
// 单跑一段（UI_ONLY）一般一两分钟。量出来更长了就改这里，或者跑的时候给 UI_NEED_S
export const NEED_FULL_S = 1200;
export const NEED_ONE_S = 240;

// state.test --ui 写夹具时用：fakeT0 = 第一个假会话起来的时刻，fakeS = 它们 sleep 的秒数，uiSeconds = 夹具服务自己留多久
export function lifeFields({ fakeT0, fakeS, uiSeconds, now = Date.now() }) {
  const ends = [now + uiSeconds * 1000];
  if (fakeT0 > 0) ends.push(fakeT0 + fakeS * 1000);
  return { born: now, deadline: Math.min(...ends) };
}

export function needFor(env = process.env) {
  if (env.UI_NEED_S && Number(env.UI_NEED_S) > 0) return Number(env.UI_NEED_S) * 1000;
  return (env.UI_ONLY ? NEED_ONE_S : NEED_FULL_S) * 1000;
}

export function pidAlive(pid) {
  if (!(Number(pid) > 1)) return false;          // 0 / 1 / 没写：不拿它去 kill（kill(0) 打的是整个进程组）
  try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const hm = (ms) => new Date(ms).toTimeString().slice(0, 8);

// 判一份夹具够不够这一趟用 → { verdict: 'ok' | 'short' | 'dead' | 'unknown', leftMs, msg }
// 读不懂（没写 born / deadline、不是数、到点比出生还早）一律 unknown，按「不知道」处理，不当成够用
export function judgeFixture(fx, { now = Date.now(), needMs = needFor(), alive = pidAlive } = {}) {
  const born = fx && fx.born, deadline = fx && fx.deadline;
  if (!Number.isFinite(born) || !Number.isFinite(deadline) || deadline <= born)
    return { verdict: 'unknown', leftMs: null, msg: 'ui-fixture.json 没写夹具的寿命（born / deadline），不知道还剩多久：用这棵树的 state.test.mjs --ui 重起夹具' };
  if (!alive(fx.pid)) return { verdict: 'dead', leftMs: 0, msg: `夹具进程 ${fx.pid} 已经不在了（${hm(born)} 起的）：重起夹具` };
  const leftMs = deadline - now;
  if (leftMs < needMs) return { verdict: 'short', leftMs, msg: `夹具 ${hm(born)} 起的，${hm(deadline)} 到点，只剩 ${Math.max(0, Math.round(leftMs / 1000))} 秒，这一趟预计要 ${Math.round(needMs / 1000)} 秒：重起夹具（或者 UI_NEED_S 给实际要的秒数）` };
  return { verdict: 'ok', leftMs, msg: `夹具 ${hm(born)} 起的，还剩 ${Math.round(leftMs / 1000)} 秒，这一趟预计要 ${Math.round(needMs / 1000)} 秒` };
}

// 跑的途中看着：夹具进程没了，或者过了 deadline，就调一次 onTrip(原因)。返回停表的函数。定时器 unref，不拖住进程退出
export function watchFixture(fx, onTrip, { every = 5000, now = () => Date.now(), alive = pidAlive } = {}) {
  let done = false;
  const t = setInterval(() => {
    if (done) return;
    const why = !alive(fx.pid) ? `夹具进程 ${fx.pid} 在 ${hm(now())} 没了` : Number.isFinite(fx.deadline) && now() >= fx.deadline ? `夹具在 ${hm(fx.deadline)} 到点了（假会话陆续退出）` : '';
    if (why) { done = true; clearInterval(t); onTrip(why); }
  }, every);
  if (t.unref) t.unref();
  return () => { done = true; clearInterval(t); };
}
