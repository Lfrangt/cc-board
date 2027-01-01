// 闲窗口停放影子阶段的改坏版：每个把一句规则改坏（park.mjs、server.mjs 的 park 段、judge.mjs 的「在等谁」、build.sh），park.test.mjs 必须变红。
// 用法：node test/park-mutants.mjs [名字…]（不给名字就全跑）。不起服务、不碰 tmux、不调模型。
// 编号对 规则表：MS1 影子误动东西、MS2 扫描卡住服务、MS4 不热读、MS5 autoPark 别的值不当 off、M58 没问在等谁当 peer、M59 改了判官的答案、
// M61 压力写成 === 2、M6 spawn.json 读坏当没有、M119 服务端 waitingPeerOn 写死成 true、M120 答出 unknown 记 failAt: 0（12/13 代码审稿第 1 条）、M69 判官关着照判、M70 没配常设岗位照判、M90 build.sh 漏 park.mjs、M97 不原子写。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const FILES = { park: 'park.mjs', server: 'server.mjs', judge: 'judge.mjs', build: 'build.sh', eval: 'test/waiton-eval.mjs' };
const SRC = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, fs.readFileSync(path.join(ROOT, f), 'utf8')]));
const TEST = path.join(HERE, 'park.test.mjs');
const off = (cond) => [`if (${cond}) return`, 'if (false) return'];

const MUTANTS = {
  // ── park.mjs：开关和压力 ──
  'MS5-mode-loose':      ['park', ["if (v === 'shadow' || v === 'on') return 'shadow';", "if (v) return 'shadow';"]],
  'MS5-mode-case':       ['park', ["if (v === 'shadow' || v === 'on') return 'shadow';", "if (String(v).toLowerCase() === 'shadow' || v === 'on') return 'shadow';"]],
  'M61-pressure-eq2':    ['park', ['export const pressureGo = (p) => p === 2 || p === 4;', 'export const pressureGo = (p) => p === 2;']],
  'pressure-ge2':        ['park', ['export const pressureGo = (p) => p === 2 || p === 4;', 'export const pressureGo = (p) => p >= 2;']],
  // ── park.mjs：规则 ──
  'C6-provider':         ['park', ["if (!s || s.provider !== 'claude') return H('provider'", "if (!s) return H('provider'"]],
  'E7-not-tmux':         ['park', ["if (!s.tmux || !c.tmux) return H('not-tmux'", "if (false) return H('not-tmux'"]],
  'C1-busy':             ['park', ["if (s.status !== 'idle' || s.ask", 'if (s.ask']],
  'C1-not-done':         ['park', ['|| !s.done || !s.result || !s.digest) return', '|| !s.result || !s.digest) return']],
  'C4-reply':            ['park', ["if (need === 'reply') return H('yours'", "if (false) return H('yours'"]],
  'C1-need-any':         ['park', ["if (need !== 'fyi' && need !== 'review') return H('need'", "if (need === 'reply') return H('need'"]],
  'snoozed':             ['park', off('c.snoozed')],
  'E2-quiet-0':          ['park', ['export const PARK_QUIET_MS = 2 * 3600000;', 'export const PARK_QUIET_MS = 0;']],
  'E2-last-ignored':     ['park', ["const last = Math.max(t0, Date.parse(s.lastAt || '') || 0, Number(s.statusAt) || 0);", 'const last = t0;']],
  'E4-watching':         ['park', off('c.watching')],
  'E1-seat':             ['park', off('c.seat')],
  'M67-chief':           ['park', off('c.chief')],
  'C5-standing':         ['park', off('c.standing')],
  'E10-keepwarm':        ['park', off('c.keepWarm')],
  'C3-kids':             ['park', off('c.kids > 0')],
  'M66-auto':            ['park', off('c.autoArmed')],
  'M73-subscribed':      ['park', off('c.subscribed')],
  'E5-relay':            ['park', off('c.relayPending > 0')],
  'E5-peer-0':           ['park', ['export const PARK_PEER_MS = 2 * 3600000;', 'export const PARK_PEER_MS = 0;']],
  'E6-account':          ['park', off('!c.account')],
  'M64-cwd':             ['park', off('!c.cwdOk')],
  'C2-bgdirs':           ['park', off('c.bgDirs')],
  'C4-judge-missing':    ['park', ["if (!j || j.at !== String(s.resultAt) || !j.v || j.v === 'pending') return H('judge'", "if (!j || !j.v || j.v === 'pending') return H('judge'"]],
  'C4-judge-yours':      ['park', ["if (v === 'yours') return H('yours'", "if (false) return H('yours'"]],
  'C2-timers-unknown':   ['park', ["if (c.timers !== 'none') return H('timers'", "if (c.timers === 'has') return H('timers'"]],
  'C2-no-scan':          ['park', ["if (c.timers === undefined) return { need: 'scan' };", '']],
  'M58-waiton-missing':  ['park', ["if (!w || w.at !== String(s.resultAt) || (w.v === 'unknown' && c.now - (Number(w.failAt) || 0) >= c.retryMs)) return { need: 'ask' };", 'if (!w) return { ok: true, quiet };']],
  'C4b-waiting-other':   ['park', ["if (w.v !== 'peer') return H('waiting'", "if (w.v === 'unknown') return H('waiting'"]],
  'C4b-peer-off':        ['park', off('!c.waitingPeerOn')],
  'C4b-retry-now':       ['park', ["(w.v === 'unknown' && c.now - (Number(w.failAt) || 0) >= c.retryMs)", "(w.v === 'unknown')"]],
  'C4b-pending-ok':      ['park', ["if (w.v === 'pending') return H('waiton'", "if (false) return H('waiton'"]],
  // ── park.mjs：定时扫描 ──
  'scan-cron':           ['park', ["if (st.cc > st.cd || st.bg > st.tn) return 'has';", "if (st.bg > st.tn) return 'has';"]],
  'scan-bg':             ['park', ["if (st.cc > st.cd || st.bg > st.tn) return 'has';", "if (st.cc > st.cd) return 'has';"]],
  'scan-wake':           ['park', ["  if (st.wake && now - st.wake < WAKE_WINDOW_MS) return 'has';\n", '']],
  'scan-wake-stop':      ['park', ['if (inp.stop !== true && ts > st.wake) st.wake = ts;', 'if (ts > st.wake) st.wake = ts;']],
  'scan-monitor':        ['park', ["  if (st.mon && now - st.mon < MONITOR_WINDOW_MS) return 'has';\n", '']],
  'scan-monitor-forever':['park', ['export const MONITOR_WINDOW_MS = 24 * 3600000;', 'export const MONITOR_WINDOW_MS = Infinity;']],
  'scan-tn-assistant':   ['park', ["} else if (o.type === 'user') {", "} if (o.type === 'user' || o.type === 'assistant') {"]],
  'scan-shrink':         ['park', ['st0.ino === stat.ino && stat.size >= st0.off ?', 'st0.ino === stat.ino ?']],
  'scan-ino':            ['park', ['st0.file === file && st0.ino === stat.ino && stat.size', 'st0.file === file && stat.size']],
  'scan-deadline':       ['park', ["      if (Date.now() > deadline) return { state: 'unknown', st };\n", '']],
  'scan-off-carry':      ['park', ['st.off = pos - (carry ? carry.length : 0);', 'st.off = pos;']],
  'scan-carry-drop':     ['park', ['carry = nl + 1 < data.length ? Buffer.from(data.subarray(nl + 1)) : null;', 'carry = null;']],
  'scan-linemax':        ['park', ["if (carry.length > lineMax) return { state: 'unknown', st };", '']],
  'scan-missing-none':   ['park', ["let fh; try { fh = await fs.promises.open(file, 'r'); } catch { return { state: 'unknown'", "let fh; try { fh = await fs.promises.open(file, 'r'); } catch { return { state: 'none'"]],
  'MS2-sync-read':       ['park', ['const { bytesRead } = await fh.read(buf, 0, Math.min(chunk, stat.size - pos), pos);', 'const bytesRead = fs.readSync(fh.fd, buf, 0, Math.min(chunk, stat.size - pos), pos);'],
                                  ['      await new Promise((r) => setImmediate(r));\n', '']],
  // ── park.mjs：窗格和轮换 ──
  'pane-client':         ['park', ["  if (clients.length) return 'client';\n", '']],
  'pane-split':          ['park', ["  if (panes.length > 1) return 'split';\n", '']],
  'pane-mode':           ['park', ["  if (panes[0] !== 0) return 'pane-mode';\n", '']],
  'pane-input':          ['park', ["if (box !== true) return 'input';", "if (box === false) return 'input';"]],
  'pane-garbage':        ['park', ["if (!m) return 'tmux-unknown';\n    (m[1] === 'P' ? panes : clients)", "if (!m) continue;\n    (m[1] === 'P' ? panes : clients)"]],
  'pane-tmux-fail':      ['park', ["  if (!ok) return 'tmux-unknown';\n", '']],
  'batch-no-rotate':     ['park', ['sort((a, b) => ((lastPane.get(a.s.sid) || 0) - (lastPane.get(b.s.sid) || 0)) || (b.quiet - a.quiet))', 'sort((a, b) => (b.quiet - a.quiet))']],
  // ── park.mjs：一轮 ──
  'round-mode-off':      ['park', ["  if (d.mode !== 'shadow') return out;\n", '']],
  'round-no-pressure':   ['park', ['  if (!pressureGo(out.pressure)) return out;', '']],
  'round-skip-ignored':  ['park', ['out.skip = d.skip(); if (out.skip) return out;', 'out.skip = d.skip();']],
  'round-ask-many':      ['park', ['if (!out.asked && d.canAsk())', 'if (d.canAsk())']],
  'round-ask-busy':      ['park', ['if (!out.asked && d.canAsk())', 'if (!out.asked)']],
  'round-deadline':      ['park', ["if (Date.now() > d.deadline) r = H('timers', '这一轮时间到了，下一轮再扫');\n      else { c.timers", '{ c.timers']],
  'round-batch-99':      ['park', ['export const PARK_BATCH = 3;', 'export const PARK_BATCH = 99;']],
  'round-pane-ignored':  ['park', ['if (why) out.holds.push', 'if (false) out.holds.push']],
  'MS1-park-writes':     ['park', ['    return { state: timerState(st, now), st };', "    fs.writeFileSync(file + '.parked.json', '{}');\n    return { state: timerState(st, now), st };"]],
  // ── server.mjs 的 park 段 ──
  'MS1-srv-stop':        ['server', ["    for (const h of r.holds) if (h.hold !== 'later') note(h.s, 'hold', h.hold, h.why);\n", "    for (const h of r.holds) if (h.hold !== 'later') note(h.s, 'hold', h.hold, h.why);\n    for (const w of r.would) stopSession(w.s.sid);\n"]],
  'MS1-srv-archive':     ['server', ["    for (const h of r.holds) if (h.hold !== 'later') note(h.s, 'hold', h.hold, h.why);\n", "    for (const h of r.holds) if (h.hold !== 'later') note(h.s, 'hold', h.hold, h.why);\n    for (const w of r.would) archive.items[w.s.sid] = { sid: w.s.sid, state: 'parked' };\n"]],
  'MS1-srv-sendkeys':    ['server', ["const cap = await tmuxFor(s.tmux, ['capture-pane', '-e', '-p', '-t', s.tmux]);\n", "const cap = await tmuxFor(s.tmux, ['send-keys', '-t', s.tmux, 'Enter']);\n"]],
  'MS1-srv-relay':       ['server', ["    for (const h of r.holds) if (h.hold !== 'later') note(h.s, 'hold', h.hold, h.why);\n", "    for (const h of r.holds) if (h.hold !== 'later') note(h.s, 'hold', h.hold, h.why);\n    for (const w of r.would) relayQ.mark(w.s.sid, 'held');\n"]],
  'MS1-srv-snooze':      ['server', ["    for (const h of r.holds) if (h.hold !== 'later') note(h.s, 'hold', h.hold, h.why);\n", "    for (const h of r.holds) if (h.hold !== 'later') note(h.s, 'hold', h.hold, h.why);\n    for (const w of r.would) snoozes[w.s.sid] = { until: 0 };\n"]],
  'M59-srv-judged':      ['server', ["    parkSave(WAITON_FILE, waitOn, (x) => x.v === 'pending');\n", "    parkSave(WAITON_FILE, waitOn, (x) => x.v === 'pending');\n    if (v) judged.set(s.sid, { at, v: { verdict: 'done' } });\n"]],
  '甲4-busy-late':       ['server', ['async function askWaitOn(s) {\n  judgeBusy = true;\n  const at = String(s.resultAt);\n  try {\n', 'async function askWaitOn(s) {\n  const at = String(s.resultAt);\n  try {\n    await null; judgeBusy = true;\n']],
  '甲4-no-finally':      ['server', ['  } finally { judgeBusy = false; }\n}\n// 记录旁边', '    judgeBusy = false;\n  } catch {}\n}\n// 记录旁边']],
  '甲4-fail-unrecorded': ['park', ["why: v ? v.why : String(err || '').slice(0, 120), failAt: now, seen: now };", "why: v ? v.why : String(err || '').slice(0, 120), failAt: 0, seen: now };"]],
  'M120-answered-unknown':['park', ["if (v && v.on !== 'unknown') return { at, v: v.on, why: v.why, failAt: 0, seen: now };", "if (v) return { at, v: v.on, why: v.why, failAt: 0, seen: now };"]],
  'M120-srv-inline':     ['server', ['waitOn.set(s.sid, waitOnRecord(at, v, err, Date.now()));', "waitOn.set(s.sid, v ? { at, v: v.on, why: v.why, failAt: 0, seen: Date.now() } : { at, v: 'unknown', why: String(err).slice(0, 120), failAt: Date.now(), seen: Date.now() });"]],
  'M119-srv-peer-on':    ['server', ['waitingPeerOn: cf.peer,', 'waitingPeerOn: true,']],
  '甲4-not-saved':       ['server', ["    parkSave(WAITON_FILE, waitOn, (x) => x.v === 'pending');\n", '']],
  '甲4-ask-busy':        ['server', ['canAsk: () => !judgeBusy,', 'canAsk: () => true,']],
  '甲2c-rem':            ['server', ['if (!rem) out.park = parkView();', 'out.park = parkView();']],
  'M6-spawns-bad':       ['server', ["        if (spawnsBad) return 'spawns-bad';\n", '']],
  '甲2a-spawns-changed': ['server', ["if (j && typeof j === 'object' && !Array.isArray(j)) spawns = j; } catch {}\n", "if (j && typeof j === 'object') spawns = j; } catch {}\n"]],
  '甲2a-missing-bad':    ['server', ["} catch (e) { return e.code !== 'ENOENT'; } })();", '} catch (e) { return true; } })();']],
  'M70-standing-unset':  ['server', ["        if (!standingOn()) return 'standing-unset';", "        if (false) return 'standing-unset';"]],
  'M69-judge-off':       ['server', ["        if (!judgeOn()) return 'judge-off';\n", '']],
  'org-bad':             ['server', ["        seat(''); if (orgBad) return 'org-bad';\n", '']],
  'M97-nonatomic':       ['server', ["try { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(out)); fs.renameSync(tmp, file); }", 'try { fs.writeFileSync(file, JSON.stringify(out)); }']],
  '甲3-reentrant':       ['server', ["if (cf.mode === 'off' || parkBusy || !panesAt) return;", "if (cf.mode === 'off' || !panesAt) return;"]],
  '甲3-busy-stuck':      ['server', ['  } finally { parkBusy = false; }\n}', '  } catch {}\n  parkBusy = false;\n}']],
  '甲3-no-deadline':     ['server', ['deadline: now + PARK_ROUND_MS,', 'deadline: Infinity,']],
  'MS4-not-hot':         ['server', ['if (now - parkCfg.at < PARK_CFG_MS) return parkCfg.v;', 'if (parkCfg.at) return parkCfg.v;']],
  'MS5-srv-raw':         ['server', ['v = { mode: parkMode(raw)', "v = { mode: raw ? 'shadow' : 'off'"]],
  'srv-no-loop':         ['server', ['scrubTmuxEnv(); parkLoop();', 'scrubTmuxEnv();']],
  'E13-no-sub':          ['server', ["if (b.input.notify_when_idle === true && typeof b.input.to === 'string')", 'if (false)']],
  // ── judge.mjs ──
  'judge-prompt-moved':  ['judge', ["'拿不准时选 waiting。why 用一句中文写理由，30 字以内。',", "'拿不准时选 done。why 用一句中文写理由，30 字以内。',"]],
  'waiton-any':          ['judge', ["if (!o || typeof o !== 'object' || !WAIT_ONS.includes(o.on)) return null;", "if (!o || typeof o !== 'object') return null;"]],
  'waiton-wrong-prompt': ['judge', ["'--system-prompt', WAIT_ON_PROMPT];", "'--system-prompt', JUDGE_PROMPT];"]],
  // ── test/waiton-eval.mjs 的判分（M87）──
  'M87-recall-only':     ['eval', ['pass: falsePeer.length === 0 && rows.length === cases.length', 'pass: hit.length === peers.length']],
  'M87-external-only':   ['eval', ["const falsePeer = rows.filter((r) => r.want !== 'peer' && r.on === 'peer');", "const falsePeer = rows.filter((r) => r.want === 'external' && r.on === 'peer');"]],
  'M87-no-parse':        ['eval', ["typeof a === 'string' ? J.parseWaitOn(a) :", "typeof a === 'string' ? null :"]],
  // ── build.sh ──
  'M90b-no-check':       ['build', ['  "$NODE" --check park.mjs         # 同上：闲窗口停放的影子（12/13）；少拷它，server.mjs 的 import 失败，整个服务起不来\n', '']],
  'M90-no-live':         ['build', [' standing.mjs park.mjs archive-expire.mjs', ' standing.mjs archive-expire.mjs', 1]],
  'M90-no-pkg':          ['build', [' standing.mjs park.mjs archive-expire.mjs', ' standing.mjs archive-expire.mjs', 2]],
};

const only = process.argv.slice(2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'park-mut-'));
let caught = 0, n = 0; const missed = [], broken = [];
try {
  // 事件循环那一段的大记录：建一份给所有改坏版共用（格式同 park.test.mjs 自己建的那份）
  const lag = path.join(dir, 'lag.jsonl');
  { const pad = Array.from({ length: 60 }, (_, i) => ({ k: 'v' + i, n: i, CronCreate: false }));
    const line = JSON.stringify({ type: 'assistant', timestamp: new Date(Date.parse('2026-12-13T20:00:00Z') - 9e6).toISOString(), message: { content: [{ type: 'tool_use', id: 'x', name: 'Read', input: { pad } }] } }) + '\n';
    const fd = fs.openSync(lag, 'w'); const block = line.repeat(Math.ceil((1 << 20) / line.length)); for (let i = 0; i < 200; i++) fs.writeSync(fd, block); fs.closeSync(fd); }   // 200 MB，同 park.test.mjs 的 LAG_MB
  // 没改的代码先得是绿的，不然抓到的都不算数
  const base = spawnSync(process.execPath, [TEST], { encoding: 'utf8', timeout: 120000, env: { ...process.env, PARK_LAG_FIXTURE: lag } });
  if (base.status !== 0) { console.log('没改的代码 park.test 就是红的，改坏版不跑：\n' + (base.stdout || '').split('\n').filter((l) => l.startsWith('  红 ')).join('\n')); process.exit(2); }
  for (const [name, [kind, ...pairs]] of Object.entries(MUTANTS)) {
    if (only.length && !only.includes(name)) continue;
    n++;
    let src = SRC[kind], bad = '';
    for (const [from, to, nth] of pairs) {
      const parts = src.split(from);
      if (nth ? parts.length - 1 < nth : parts.length !== 2) { bad = `原文在 ${FILES[kind]} 里出现 ${parts.length - 1} 次`; break; }
      const k = nth || 1; src = parts.slice(0, k).join(from) + to + parts.slice(k).join(from);
    }
    if (bad || src === SRC[kind]) { broken.push(name); console.log(`  ?? ${name}：${bad || '改坏后和原文一样'}`); continue; }
    const sub = path.join(dir, name.replace(/[^\w-]/g, '_')); fs.mkdirSync(sub);
    const paths = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, path.join(ROOT, f)]));
    paths[kind] = path.join(sub, path.basename(FILES[kind])); fs.writeFileSync(paths[kind], src);
    const r = spawnSync(process.execPath, [TEST, paths.park, paths.server, paths.judge, paths.build, paths.eval], { encoding: 'utf8', timeout: 120000, env: { ...process.env, PARK_LAG_FIXTURE: lag } });
    const reds = (r.stdout || '').split('\n').filter((l) => l.startsWith('  红 '));
    if (r.status !== 0) { caught++; console.log(`  抓到 ${name}（退出 ${r.status}，${reds.length} 条红${reds[0] ? '：' + reds[0].slice(4, 70) : '；' + String(r.stderr || '').split('\n').find((l) => /Error/.test(l)) }）`); }
    else { missed.push(name); console.log(`  没抓到 ${name}`); }
  }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
if (broken.length) console.log('原文对不上：' + broken.join('、'));
if (missed.length) console.log('没抓到：' + missed.join('、'));
console.log(`park 改坏版：抓到 ${caught} / ${n}`);
process.exit(caught === n && !broken.length ? 0 : 1);
