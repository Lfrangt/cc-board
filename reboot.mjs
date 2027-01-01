/**
 * [INPUT]: server.mjs 提供归档、存活快照、开机编号、退出记录、岗位及采样时刻。
 * [OUTPUT]: rebootPlan 判补记。oldRegistration 只比较登记毫秒。rebootBars 汇总静默、转发和一天内的过期数。
 *           autoNext、resumeRank、pressureGate、resumeOutcome、breakerStep 判自动接回。
 * [POS]: 重启恢复的纯规则。服务负责读写、轮询、扣住转发和开窗。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export const SNAP_MAX_AGE = 6 * 3600000, PRESSURE_MAX_AGE = 120000;
export const BREAKER_N = 3, TRIPS_MAX = 3;
const object = x => !!x && typeof x === 'object' && !Array.isArray(x);

export function parseBootId(text) {
  const id = typeof text === 'string' ? text.trim() : '';
  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ? id.toUpperCase() : null;
}
export function batchId(uuid) {
  const id = parseBootId(uuid);
  return id && 'r' + id.replaceAll('-', '').slice(0, 12).toLowerCase();
}
// sysctl 的秒和微秒换成登记用的毫秒。试验场也接受毫秒时间戳。
export function parseBootAt(text) {
  const m = /\bsec\s*=\s*(\d+)\s*,\s*usec\s*=\s*(\d+)\b/.exec(text);
  if (m) return Number(m[1]) * 1000 + Math.floor(Number(m[2]) / 1000);
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? (n < 1e11 ? n * 1000 : n) : null;
}
export function oldRegistration(d, bootAt) {
  // procStart 没有时区。只比较两个毫秒时间戳。
  return Number.isFinite(d.startedAt) && d.startedAt > 0 && d.startedAt < bootAt;
}

// 静默名单和消息都有自己的批号。横幅过期或历史被裁剪不影响放出。
export function rebootBars(pause, messages, now, heldTtlMs = 24 * 3600000) {
  const rows = new Map();
  const row = id => {
    if (!rows.has(id)) rows.set(id, { id, quiet: 0, held: 0, waiting: 0, expired: 0 });
    return rows.get(id);
  };
  if (pause?.sids.length) row(pause.id).quiet = pause.sids.length;
  for (const e of messages) {
    const id = e.hold || e.waitFor;
    if (!id) continue;
    if (e.state === 'expired') {
      // 两种标记都只随 held 到期。旧队列也能从 at 推回到期时刻。
      const age = now - e.at - heldTtlMs;
      // 按实际到期时刻算。停机超过一天后，expire() 刚标记但已过期满一天的消息也不再提示。
      if (age >= 0 && age < 24 * 3600000) row(id).expired++;
    } else if (e.state === 'held') row(id)[e.hold ? 'held' : 'waiting']++;
  }
  return [...rows.values()];
}
export function classifyArchive({ code, text }) {
  if (code === 'ENOENT') return { state: 'missing' };
  if (code) return { state: 'bad', why: code };
  let data;
  try { data = JSON.parse(text); } catch { return { state: 'bad', why: 'json' }; }
  if (!object(data) || !object(data.items)) return { state: 'bad', why: 'items' };
  return { state: 'ok', data };
}
export function parseLive(text) {
  let data;
  try { data = JSON.parse(text); } catch { return { ok: false, why: 'json' }; }
  if (!object(data) || data.v !== 1 || !object(data.items)) return { ok: false, why: 'snapshot' };
  if (typeof data.boot !== 'string') return { ok: false, why: 'boot', data };
  // 清单结构完好、时间无效时只准补记，不能把 null 当成 1970 年。
  if (!Number.isFinite(data.at)) return { ok: false, why: 'clock', data };
  return { ok: true, data };
}
export function snapshotItems(entries, { archived, leaving }) {
  return Object.fromEntries([...entries].filter(([sid]) => !Object.hasOwn(archived, sid) && !leaving.has(sid)));
}
export function endedNames(text) {
  const ended = new Set();
  for (const line of text.split('\n')) {
    const m = /^\S+\s+(start|end)\s+(\S+)\s+pid=\d+(?:\s|$)/.exec(line);
    if (!m) continue;
    if (m[1] === 'end') ended.add(m[2]);
    else ended.delete(m[2]);
  }
  return ended;
}

// 先认整批，再筛成员。ended 为 null 表示读失败，文件不存在则传空集合。
export function rebootPlan({ archive, live, bootNow, now, on = false, archived = archive.data?.items || {},
  crashes = archive.data?.crashes || {}, leaving = new Set(), ended = new Set(), chief, standing }) {
  const id = batchId(bootNow);
  const plan = { record: false, id, add: {}, skip: { archived: [], leaving: [] }, ended: [], agy: [], autoAtRecord: on === true, auto: false, why: null, aside: false };
  const unknown = why => ({ ...plan, why, aside: live.code !== 'ENOENT' });
  if (archive.state === 'bad') return unknown('archive');
  if (live.code === 'ENOENT') return plan;
  if (!live.ok && !(live.why === 'clock' && live.data)) return unknown(live.why === 'boot' ? 'boot' : 'snapshot');
  const { boot, at, items } = live.data;
  const before = parseBootId(boot);
  if (!id || !before) return unknown('boot');
  if (before === parseBootId(bootNow) || Object.hasOwn(crashes, id)) return plan;
  const rows = Object.entries(items);
  if (rows.some(([sid, p]) => !object(p) || !/^[\w-]+$/.test(sid) || Object.hasOwn(Object.prototype, sid))) return unknown('snapshot');
  const age = now - at;
  if (!live.ok || !Number.isFinite(age) || age < 0) plan.why = 'clock';
  else if (age > SNAP_MAX_AGE) plan.why = 'old';
  else if (!ended && rows.some(([, p]) => p.tmux)) plan.why = 'exitlog';
  for (const [sid, p] of rows) {
    if (Object.hasOwn(archived, sid)) { plan.skip.archived.push(sid); continue; }
    if (leaving.has(sid)) { plan.skip.leaving.push(sid); continue; }
    const it = { sid, provider: p.provider, state: 'archived', archivedAt: now, lost: true, lostAt: now,
      crash: id, idle: !p.mid, role: sid === chief ? 'chief' : p.role || null, lastAt: p.lastAt || 0 };
    if (p.tmux) it.was = { tmux: p.tmux, sock: p.sock || null, pid: null };
    if (standing?.(sid)) it.standing = true;
    if (p.tmux && ended?.has(p.tmux)) { it.ended = true; plan.ended.push(sid); }
    if (p.provider === 'antigravity') plan.agy.push(sid);
    plan.add[sid] = it;
  }
  plan.record = Object.keys(plan.add).length > 0;
  if (!plan.record) plan.why = null;
  plan.auto = plan.record && !plan.why && plan.autoAtRecord;
  return plan;
}

export function resumeRank(it) {
  if (it.role === 'chief') return 0;
  return it.role === 'lead' || it.role === 'head' || it.standing ? 1 : 2;
}
export function pressureGate(readings, now, { span, maxAge = PRESSURE_MAX_AGE }) {
  const last = readings.at(-1), prev = readings.at(-2), p = last?.p ?? null;
  if (p !== 1 && p !== 2) return { act: 'stop', p };
  const age = now - last.at;
  const ready = p === 1 && prev?.p === 1 && last.at - prev.at >= span && age >= 0 && age <= maxAge;
  return { act: ready ? 'go' : 'wait', p };
}
// 自动接回先留住归档。登记一闪而过不能把连续失败清零。
export function resumeOutcome({ seen, pane, elapsed, auto }) {
  if (auto && elapsed < 12000) return 'wait';
  if (seen) return 'ok';
  return elapsed >= 12000 && !pane ? 'fail' : 'wait';
}
export function breakerStep(state, outcome) {
  let fails = state.fails || 0;
  if (outcome === 'fail') fails++;
  if (outcome === 'ok') fails = 0;
  return { fails, stop: fails >= BREAKER_N };
}
export function autoNext(c, { bootNow, now, on }) {
  if (on !== true || c?.reboot !== true || c.autoAtRecord !== true || !parseBootId(bootNow) || c.boot !== bootNow || c.stop || c.dismissed) return false;
  const trips = c.auto?.trips;
  if (!Number.isInteger(trips) || trips < 0 || !Number.isFinite(c.at)) return false;
  const age = now - c.at;
  if (!Number.isFinite(age) || age < 0 || age >= 24 * 3600000) return false;
  if (c.state === 'new') return !c.why;
  if (c.state !== 'stopped') return false;
  return c.why === 'restart' || (c.why === 'breaker' && trips < TRIPS_MAX);
}
export function resumeOn(cfg) { return cfg?.autoResume === true; }
