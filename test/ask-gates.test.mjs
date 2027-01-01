// 卡片上答 AskUserQuestion 的几道门（12/1 第二次审查）：行为测试，不起服务、不碰真 tmux。
// 从 server.mjs / ui.html 源码里抠出函数，接上假终端（假 tmuxFor：屏幕、复制模式、按了哪些键）跑已知答案：
//   1 探针过滤：工作目录在 scratchpad、但住在总控台 tmux 窗格里的照常上墙；真探针藏；resolvePanes 算的时候不闪
//   2 /api/answer 分路：屏幕上是 AskUserQuestion 就只走核对问题的 answerAsk（不带 q 拒）；pendingLaunches 不把它读成半张框
//   3 answerAsk / answerDialog 在 paneLock 里按键，按之前核复制模式
//   5 界面：点了一项，这一排按钮先禁用；失败、请求出错、或 15 秒没换掉都放开
// 用法：node test/ask-gates.test.mjs [--mutants]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as SG from '../suggest.mjs';
const { parseAskScreen, askPick, promptEmpty } = SG, askBoxKey = SG.askBoxKey || (() => ''), askBoxSame = SG.askBoxSame || ((a, b) => a === b);
import { keyedLock, boxEmpty } from '../relay.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRV = fs.readFileSync(path.join(HERE, '..', 'server.mjs'), 'utf8');
const UI = fs.readFileSync(path.join(HERE, '..', 'ui.html'), 'utf8');
const ASK = fs.readFileSync(path.join(HERE, 'ask-real-screen-20261201.txt'), 'utf8');        // 真屏：Which color? Red / Blue / Green，光标在 Red
const HALF = fs.readFileSync(path.join(HERE, 'ask-synth-half-dialog-20261201.txt'), 'utf8');  // 合成屏：parseDialog 读成「1. Red / 2. Blue / 3. Green」半张
const PLAN = fs.readFileSync(path.join(HERE, 'ask-real-plan-20261201.txt'), 'utf8');        // 真屏：Claude Code 2.1.332 的计划批准（ExitPlanMode），没有「Enter to …」提示行
const PLAN_HINT = PLAN.replace(/\n+$/, '') + '\n\n Enter to select · ↑/↓ to navigate · Esc to cancel\n';   // 假设以后的版本加上提示行：两个解析器都读得出
const DLG3 = [' Pick a color for the badge', ' ❯ 1. Red', '   2. Blue', '   3. Green', '', ' Enter to confirm · Esc to cancel'].join('\n');   // 不是 AskUserQuestion 的老式框，选项字和 HALF 一样
const PERM = ['─'.repeat(60), ' Bash command', '', '   rm -rf build', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No, and tell Claude what to do differently (esc)', '', ' Enter to confirm · Esc to cancel'].join('\n');
const DONE = '❯ \n';
// 照 12/5 一张屏的结构写的（内容是编的）：Claude Code 2.1.332 子 agent 的 Bash 权限框。提示行是「Esc to cancel · Tab to amend · …」，没有「Enter to confirm」：
// 以前 parseDialog 只认 Enter to 那行，整框读不出，手机显示「这里看不到选择框的内容」、Mac 卡片也没按钮
const PERM_REAL = fs.readFileSync(path.join(HERE, 'perm-real-subagent-bash-20261205.txt'), 'utf8');
// 不是选择框、但有「Esc to cancel」字样的屏：他以前发的话在记录里也带 ❯ 前缀（这条恰好是两行编号），
// 底下是用量上限的等待行（Esc to cancel 不在行首）和正文里以「Esc to cancel.」开头的一句。提示行不锚行首就会把那条旧话读成选择框
// 12/22 真屏：Claude Code 2.1.354 的 Bash 权限框（自带的「危险删除」检查弹的，bypass 也弹）。提示行换成 Tab 打头、Esc 在最后，还多了一行倒数
const PERM_354 = fs.readFileSync(path.join(HERE, 'perm-real-354-20261222.txt'), 'utf8');
const NOT_DLG = ['❯ 1. 先做这个', '  2. 再做那个', '', '⏺ 好的。', '  Continuing shortly · Esc to cancel', '────────', '❯ ', '────────', '  ⏵⏵ bypass permissions on'].join('\n');
const NOT_DLG2 = ['❯ 1. 先做这个', '  2. 再做那个', '', '⏺ 推送要你点头。', 'Esc to cancel.', '────────', '❯ ', '────────'].join('\n');
const Qtext = parseAskScreen(ASK).question;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const between = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i + 1); return i < 0 || j < 0 ? null : src.slice(i, j); };
const fnAt = (src, start) => { const i = src.indexOf(start); if (i < 0) return null; const j = src.indexOf('\n}\n', i); return src.slice(i, j + 2); };

async function suite(srv, ui, log) {
  let pass = 0, fail = 0;
  const ok = (c, m) => { if (c) pass++; else fail++; log((c ? 'ok   ' : 'FAIL ') + m); };
  const pd = new Function(between(srv, 'const BORDER =', '// Droid 的选择框') + ';return parseDialog;')();

  // ── 1 探针过滤 ──
  {
    const TMP = '/tmp/claude-501';
    const probeLine = (srv.match(/const probeCwd = [^\n]*/) || [])[0];
    const block = between(srv, 'const ppidCache = new Map();', '// 标题对得上');
    const cond = (srv.match(/\n\s*if \(([^\n]*probe[^\n]*?)\) \{ others\+\+; continue; \}/i) || [])[1];
    ok(probeLine && block && cond, '1 找得到 probeCwd / resolvePanes / scanSessions 里的探针那行');
    if (probeLine && block && cond) {
      const panes = [{ name: 'ccb-a1', pid: 400 }, { name: 'ccb-a2', pid: 450 }];
      const allSessions = [], dead = new Set();
      let psGate = null;
      const PPID = { 500: 400, 600: 1, 700: 1, 450: 1, 800: 1 };
      const run = async (cmd, args) => { if (psGate) await psGate; return { ok: true, out: String(PPID[Number(args[args.length - 1])] ?? 1) + '\n' }; };
      const alive = (pid) => !dead.has(pid);
      const W = new Function('CLAUDE_TMP', 'panes', 'allSessions', 'run', 'alive',
        probeLine + ';\n' + block + '\nreturn { resolvePanes, hidden: (d) => !!(' + cond + '), pp: () => panePid, probes: () => (typeof probePids === "undefined" ? null : probePids) };')(TMP, panes, allSessions, run, alive);
      const sp = TMP + '/-Users-user01/00000000-0000-0000-0000-000000000000/scratchpad';
      const board = { pid: 500, cwd: sp + '/proj' };      // 总控台 /api/new 开在 scratchpad 的窗口：父进程是 ccb-a1 窗格里的 shell
      const direct = { pid: 450, cwd: sp };               // claude 就是窗格进程本身
      const probe = { pid: 600, cwd: sp + '/askcap' };    // 别的窗口自己起的探针：不在任何窗格里
      const normal = { pid: 700, cwd: '/Users/Shared/user01/Projects/x' };
      W.hidden(board); W.hidden(direct); W.hidden(probe); W.hidden(normal);   // 第一次扫描：还没对过窗格
      await W.resolvePanes();
      ok(!W.hidden(board), '1 scratchpad 里、父进程是总控台窗格 → 对过一次窗格表后上墙（旧写法永远藏：探针进不了 allSessions，panePid 里没有它）');
      ok(!W.hidden(direct), '1 scratchpad 里、自己就是窗格进程 → 上墙');
      ok(W.hidden(probe), '1 scratchpad 里、不在任何窗格 → 藏（探针）');
      ok(!W.hidden(normal), '1 工作目录不在 scratchpad → 照常上墙');
      let open; psGate = new Promise((r) => { open = r; });   // 下一轮 resolvePanes 卡在 ps 上：这期间扫描不能把已上墙的又藏起来
      allSessions.push({ pid: 800 });                         // 墙上新来一个、父进程还没查过的会话：resolvePanes 先在它的 ps 上等
      const again = W.resolvePanes();
      await wait(5);
      ok(!W.hidden(board), '1 resolvePanes 算到一半时扫描 → 已上墙的不闪（算完再整张换）');
      open(); await again; psGate = null;
      ok(!W.hidden(board) && W.hidden(probe), '1 算完：窗口在、探针仍藏');
      ok(W.probes() && W.probes().has(600), '1 探针记着（每轮拿去对窗格表）');
      dead.add(600); await W.resolvePanes();
      ok(W.probes() && !W.probes().has(600) && W.probes().has(500), '1 探针死了就不再记着、不再去对窗格表；活着的还记着');
    }
  }

  // ── 2 / 3 分路、锁、复制模式 ──
  const blk = between(srv, 'async function answerDialog(', 'const waitScreens = new Map();');
  ok(!!blk && /async function answerRoute\(/.test(blk), '2 找得到 answerDialog / answerAsk / answerRoute');
  if (blk && /async function answerRoute\(/.test(blk)) {
    const T = new Map();
    const tmuxFor = async (name, args) => {
      const t = T.get(name); if (!t) return { ok: false, err: 'no session' };
      if (args[0] === 'capture-pane') { const x = t.screen; return x === false ? { ok: false, err: 'capture' } : { ok: true, out: x }; }
      if (args[0] === 'list-panes') return { ok: true, out: typeof t.mode === 'string' ? t.mode : 'P ' + t.mode + '\n' };   // 字符串 = 原样回这段
      if (args[0] === 'send-keys' && t.nosend) { t.keys.push(args[args.length - 1]); return { ok: false, err: 'timeout' }; }
      if (args[0] === 'send-keys') { const k = args[args.length - 1]; t.keys.push(k); if (!t.mode && (/^\d$/.test(k) || k === 'Enter')) t.screen = DONE; return { ok: true, out: '' }; }
      return { ok: false, err: 'unexpected ' + args[0] };
    };
    const paneLock = keyedLock();
    let clock = 1e6;                                       // 假钟：核「刚换过框」那几秒
    const dropT = new Function(between(srv, 'const BORDER =', '// Droid 的选择框') + '\nreturn typeof dropTimer === "function" ? dropTimer : (x) => x;')();
    const permBits = new Function(between(srv, 'const BORDER =', '// Droid 的选择框') + '\nreturn [typeof dialogKey === "function" ? dialogKey : (q) => q, typeof PERM_SIGN === "undefined" ? /$^/ : PERM_SIGN, typeof PERM_LEFT === "undefined" ? /$^/ : PERM_LEFT];')();
    const sessions = [], agys = { 'ccb-ag': {} }, agents = { 'ccb-cx': {} };
    const B = new Function('tmuxFor', 'sleep', 'parseDialog', 'parseDroidDialog', 'parseAskScreen', 'askPick', 'askBoxKey', 'askBoxSame', 'paneLock', 'droids', 'agys', 'agents', 'sessions', 'dialogKey', 'PERM_SIGN', 'PERM_LEFT', 'Date',
      blk + '\nreturn { answerRoute, askScreenOn: typeof askScreenOn === "function" ? askScreenOn : null, answerDialog, noteAsk: typeof noteAsk === "function" ? noteAsk : () => {}, notePerm: typeof notePerm === "function" ? notePerm : () => {}, noteBoxes: typeof noteBoxes === "function" ? noteBoxes : () => {}, noteDevVer: typeof noteDevVer === "function" ? noteDevVer : () => {} };')(tmuxFor, () => wait(1), pd, () => null, parseAskScreen, askPick, askBoxKey, askBoxSame, paneLock, {}, agys, agents, sessions, ...permBits, { now: () => clock });
    const route = B.answerRoute;
    globalThis.__askScreenOn = B.askScreenOn;
    const term = (name, screen, mode = 0) => { const t = { screen, mode, keys: [] }; T.set(name, t); return t; };

    { // 2r 选择题：窗口卡住、第一下回了「框还在」以后再点（12/23，和权限框 2q 同一个洞）；下一题紧跟着弹
      const single = fs.readFileSync(path.join(HERE, 'ask-real-354-single-20261222.txt'), 'utf8'), q = parseAskScreen(single).question, next = single.replaceAll('Which color?', 'Which size?').replace('1. Red', '1. Small').replace('2. Blue', '2. Large').replace('3. Green', '3. Huge');
      const pick = { option: 1, text: 'Blue', q }, tl = (x) => { clock += x; };
      let u = term('ccb-r1', ''); let live = single; Object.defineProperty(u, 'screen', { get: () => live, set: () => {} });   // 冻住：键收下了，屏幕不动
      let y = await route('ccb-r1', pick); ok(!y.ok && y.why === 'stuck' && u.keys.join() === '2', '2r 前提：窗口冻住，点一下 → 按了 2、回 stuck');
      y = await route('ccb-r1', pick); ok(!y.ok && y.why === 'stuck' && u.keys.join() === '2', '2r 紧接着再点同一题 → 不再按（' + u.keys.join() + '）');
      live = single.replace('  ❯ 1. Red', '    1. Red').replace('    2. Blue', '  ❯ 2. Blue'); y = await route('ccb-r1', pick); ok(!y.ok && u.keys.join() === '2', '2r 只是光标动了 → 还是同一题、不再按');
      live = single; tl(14000); y = await route('ccb-r1', pick); ok(!y.ok && u.keys.join() === '2', '2r 14 秒后还是同一题 → 还不按');
      tl(1500); y = await route('ccb-r1', pick); ok(u.keys.join() === '2,2', '2r 过了 15 秒 → 许再按');
      live = next; y = await route('ccb-r1', { option: 0, text: 'Small', q: 'Which size?' }); ok(u.keys.join() === '2,2,1', '2r 换成下一题 → 照按，不被上一题的 stuck 拦');
      u = term('ccb-r2', ''); Object.defineProperty(u, 'screen', { get: () => u.keys.length ? next : single, set: () => {} });
      y = await route('ccb-r2', pick); ok(y.ok && u.keys.join() === '2', '2r 按完马上换成下一题 → 算按上了（' + JSON.stringify(y) + '）');
      y = await route('ccb-r2', pick); ok(!y.ok && y.why === 'changed' && u.keys.join() === '2', '2r 拿上一题再点 → 拒、不按进下一题');
      for (const [nm, bad, want] of [['ccb-r3', 2, true], ['ccb-r4', 99, false]]) {   // 读屏失败
        u = term(nm, ''); let miss = 0; Object.defineProperty(u, 'screen', { get: () => !u.keys.length ? single : ++miss <= bad ? false : DONE, set: () => {} });
        y = await route(nm, pick); ok(y.ok === want && u.keys.join() === '2', '2r 按完读屏失败 ' + bad + ' 次 → ' + (want ? '接着读，算按上' : '收手'));
        if (!want) { ok(miss === 3, '2r 累计 3 次就收手（读了 ' + miss + ' 次）'); }
      }
      u = term('ccb-r5', ''); let gone = false; Object.defineProperty(u, 'screen', { get: () => u.keys.length === 0 || gone ? single : false, set: () => {} });
      await route('ccb-r5', pick); gone = true; y = await route('ccb-r5', pick); ok(!y.ok && y.why === 'stuck' && u.keys.join() === '2', '2r 读不到屏幕收手以后再点 → 不再按');
      u = term('ccb-r6', single); u.nosend = true; await route('ccb-r6', pick); u.nosend = false; y = await route('ccb-r6', pick); ok(!y.ok && y.why === 'stuck' && u.keys.join() === '2', '2r 选择题发键那一步报失败 → 也不许马上再按（' + u.keys.join() + '）');
      const pf = fs.readFileSync(path.join(HERE, 'perm-real-354-fresh-20261222.txt'), 'utf8'), pq = { option: 0, text: pd(pf).options[0], dq: pd(pf).question };
      u = term('ccb-r7', pf); u.nosend = true; await route('ccb-r7', pq); u.nosend = false; y = await route('ccb-r7', pq); ok(!y.ok && y.why === 'stuck' && u.keys.join() === 'Enter', '2r 权限框发回车那一步报失败 → 也不许马上再按（' + u.keys.join() + '）');
      // 权限框读屏坏、好、坏、好、坏：累计 3 次就收手，第 5 次读完停
      u = term('ccb-r8', ''); let rd = 0; Object.defineProperty(u, 'screen', { get: () => u.keys.length ? (++rd % 2 ? false : pf) : pf, set: () => {} });
      y = await route('ccb-r8', pq); ok(!y.ok && y.why === 'stuck' && rd === 5, '2r 权限框读屏坏好坏好坏 → 累计 3 次收手（读了 ' + rd + ' 次）');
    }

    { // 2r 窗口同时变宽窄；2s 刚换上来的题 1.5 秒内不收（12/23 审稿建议 1、2，和权限框 2g 同一个道理）
      const fx = (n) => fs.readFileSync(path.join(HERE, 'ask-real-354-fill-' + n + '-20261223.txt'), 'utf8'), wide = fx('zhword-160x48'), slim = fx('zhword-70x24'), zp = { option: 1, text: '先不上', q: parseAskScreen(wide).question };
      let u = term('ccb-s1', ''); Object.defineProperty(u, 'screen', { get: () => u.keys.length ? slim : wide, set: () => {} });
      let y = await route('ccb-s1', zp); ok(!y.ok && y.why === 'stuck' && u.keys.join() === '2', '2r 按完没动、窗口刚好变窄 → 不说按上了（' + JSON.stringify(y) + '）');
      y = await route('ccb-s1', zp); ok(!y.ok && u.keys.join() === '2', '2r 变窄以后再点 → 不再按');
      const single = fs.readFileSync(path.join(HERE, 'ask-real-354-single-20261222.txt'), 'utf8'), next = single.replaceAll('Which color?', 'Which size?').replace('1. Red', '1. Small').replace('2. Blue', '2. Large').replace('3. Green', '3. Huge');
      const c1 = { q: 'Which color?', options: ['Red', 'Blue', 'Green'], multi: false }, c2 = { q: 'Which size?', options: ['Small', 'Large', 'Huge'], multi: false }, card = (n, q, o = {}) => B.noteAsk({ tmux: n, status: 'waiting', ask: q && { kind: 'ask', questions: [q] }, dialog: null, ...o }, clock), a2 = { option: 1, text: 'Large', q: 'Which size?' };
      u = term('ccb-s2', single); card('ccb-s2', c1); y = await route('ccb-s2', { option: 1, text: 'Blue', q: 'Which color?' }); ok(y.ok, '2s 这个窗口的第一道题 → 马上能点');
      u = term('ccb-s3', next); card('ccb-s3', c1); clock += 9000; card('ccb-s3', c2); clock += 1000; y = await route('ccb-s3', a2); ok(!y.ok && y.why === 'changed' && !u.keys.length, '2s 换上来 1 秒就点 → 不按（' + JSON.stringify(y) + '）');
      card('ccb-s3', { ...c2, q: 'Which **size**?' }); clock += 600; card('ccb-s3', c2); y = await route('ccb-s3', a2); ok(y.ok && u.keys.join() === '2', '2s 过了 1.5 秒 → 能点；中间又扫了几拍、记录补写了同一道都不重新算');
      u = term('ccb-s4', next); card('ccb-s4', c2); clock += 9000; card('ccb-s4', c1, { dialog: { options: [] } }); card('ccb-s4', c1, { status: 'busy' }); card('ccb-s4', null); card('ccb-s4', c2); y = await route('ccb-s4', a2); ok(y.ok, '2s 卡片上画的是权限框、不在等、没有题目 → 都不算换题');
      ok(/screenAsk\(s\); noteAsk\(s\); continue; \}/.test(srv), '2s 服务里接上了');
    }

    const half = pd(HALF);
    ok(half && half.options[0] === '1. Red', '2 前提：合成屏上 parseDialog 读出半张（' + (half ? half.options.join(' / ') : 'null') + '）');
    let t = term('ccb-h1', HALF);
    let r = await route('ccb-h1', { option: 0, text: '1. Red' });   // 老手机包 / 半张框按钮：不带 q、字正好对上半张框
    ok(!r.ok && t.keys.length === 0, '2 AskUserQuestion 屏、不带 q、字对上半张框 → 拒、一个键没按（旧：走 answerDialog 挪光标回车，' + t.keys.join(',') + '）');
    t = term('ccb-h2', HALF);
    r = await route('ccb-h2', { option: 0, text: 'Red', q: Qtext });
    ok(r.ok && t.keys.join() === '1', '2 同一屏带 q → 核对后按 1');
    t = term('ccb-p1', PERM);
    ok(pd(PERM) && pd(PERM).options[0] === '1. Yes', '2 前提：权限框 parseDialog 读得出、parseAskScreen 不认（' + String(parseAskScreen(PERM)) + '）');
    r = await route('ccb-p1', { option: 0, text: '1. Yes', dq: pd(PERM).question });
    ok(r.ok && t.keys.join() === 'Enter', '2 权限框带着原文、不带 q → 老路径回车（不退化）');
    t = term('ccb-p2', PERM);
    r = await route('ccb-p2', { option: 0, text: '1. Yes', q: 'Do you want to proceed?' });
    ok(!r.ok && t.keys.length === 0, '2 权限框却带了 q → 不按（answerAsk 读不出 AskUserQuestion）');

    // 2b 2.1.332 真权限框（提示行只有 Esc to cancel）
    const pr = pd(PERM_REAL);
    ok(pr && pr.options.join(' / ') === '1. Yes / 2. No' && pr.cursor === 0, '2b 真权限框（Esc to cancel 提示行）parseDialog 读得出 1. Yes / 2. No、光标在第一项（' + (pr ? pr.options.join(' / ') : 'null') + '）');
    ok(pr && pr.question.includes('Do you want to proceed?') && !/╌/.test(pr.question), '2b 问题里有 Do you want to proceed?、不带 ╌ 虚线');
    ok(!parseAskScreen(PERM_REAL), '2b 真权限框 parseAskScreen 不认');
    ok(!pd(NOT_DLG), '2b 用量上限那行（Esc to cancel 不在行首）不当提示行，上面带 ❯ 的旧话不读成选择框');
    ok(!pd(NOT_DLG2), '2b 正文里以「Esc to cancel.」开头的句子不当提示行');
    t = term('ccb-p3', PERM_REAL);
    r = await route('ccb-p3', { option: 0, text: '1. Yes', dq: (pd(PERM_REAL) || {}).question });
    ok(r.ok && t.keys.join() === 'Enter', '2b 真权限框点 Yes → 老路径回车（' + JSON.stringify(r) + ' ' + t.keys.join(',') + '）');
    t = term('ccb-p4', PERM_REAL);
    r = await route('ccb-p4', { option: 0, text: '1. Yes', q: 'Do you want to proceed?' });
    ok(!r.ok && t.keys.length === 0, '2b 真权限框却带了 q → 不按');

    // 2c 2.1.354 真权限框（提示行 tab to amend · … · esc to cancel）
    const p4 = pd(PERM_354);
    ok(p4 && p4.options.join(' / ') === '1. Yes / 2. No' && p4.cursor === 0, '2c 2.1.354 真权限框 parseDialog 读得出 1. Yes / 2. No（' + (p4 ? p4.options.join(' / ') : 'null') + '）');
    ok(p4 && p4.question.includes("can't rule out a dangerous removal") && p4.question.includes('for x in ${(f)f}'), '2c 问题里带着那条命令和拦下来的原因，不用去终端就能看懂');
    const wrapped = PERM_354.replace(/^ tab to amend.*$/m, ' tab to amend · ctrl+x r to report unwanted\n prompt · esc to cancel');
    ok(wrapped !== PERM_354 && pd(wrapped), '2c 窄窗口里提示行折成两行也读得出');
    ok(!parseAskScreen(PERM_354) && promptEmpty(PERM_354) !== true && boxEmpty('claude', PERM_354) !== true, '2c 这张屏不当提问框，也不当「输入框是空的」（保温、转发不会往里打字）');
    t = term('ccb-p5', PERM_354);
    r = await route('ccb-p5', { option: 0, text: '1. Yes', dq: p4 && p4.question });
    ok(r.ok && t.keys.join() === 'Enter', '2c 点 Yes → 回车（' + JSON.stringify(r) + '）');
    t = term('ccb-p6', PERM_354);
    r = await route('ccb-p6', { option: 1, text: '1. Yes' });
    ok(!r.ok && t.keys.length === 0, '2c 点的字和那一项对不上 → 一个键不按');
    const rwT = fnAt(srv, 'async function refreshWaitScreens() {'), seenT = [];
    for (const left of ['1:58', '1:07']) {
      const ws = new Map();
      await new Function('sessions', 'tmuxFor', 'parseDroidDialog', 'parseAskScreen', 'parseDialog', 'screenLines', 'waitScreens', 'askScreenOn', 'notePerm', 'dropTimer', rwT + '\nreturn refreshWaitScreens;')(
        [{ tmux: 'ccb-t1', channel: 'tmux', status: 'waiting', provider: 'claude' }], async () => ({ ok: true, out: PERM_354.replace('1:58', left) }), pd, parseAskScreen, pd, (x) => x, ws, () => false, () => {}, dropT)();
      seenT.push(JSON.stringify(ws.get('ccb-t1')));
    }
    ok(/1\. Yes/.test(seenT[0]) && seenT[0] === seenT[1] && /automatically block this request, to avoid/.test(seenT[0]), '2c 倒数的秒数抹掉：同一个框隔几秒读两次一样，卡片不会跟着重画、把正要点的按钮换掉');

    const PLAN0 = fs.readFileSync(path.join(HERE, 'ask-real-plan-354-20261222.txt'), 'utf8');
    // 2e 晚到的一下 Yes：上一个框到点自动拒绝了（12/22）。选项永远是 Yes / No，只核字会批给另一条命令
    const OTHER = PERM_354.replace(/f=\$\(echo a b\); for x in \$\{\(f\)f\}; do echo "\$x"; done/g, 'rm -rf $R/$d/w');
    ok(OTHER !== PERM_354 && pd(OTHER) && pd(OTHER).options.join() === p4.options.join() && pd(OTHER).question !== p4.question, '2e 前提：两个框选项的字一模一样，只有命令不同');
    const say = async (n, screen, body, label, keys, rem) => { const x = term(n, screen); const y = await route(n, body, rem); ok((keys ? y.ok : !y.ok) && x.keys.join() === (keys || ''), label + '（' + JSON.stringify(y) + ' 按了 [' + x.keys.join() + ']）'); };
    const yes = { option: 0, text: '1. Yes' }, dq = p4.question;
    await say('ccb-l1', OTHER, { ...yes, dq }, '2e 看着甲框点 Yes、屏幕已经换成乙框 → 一个键不按');
    await say('ccb-l2', DONE, { ...yes, dq }, '2e 框已经自动拒绝、回到输入框 → 一个键不按');
    await say('ccb-l3', PERM_354.replace('1:58', '0:03'), { ...yes, dq }, '2e 只剩 3 秒 → 不按（回车会落进框没了以后的输入框）');
    await say('ccb-l4', PERM_354.replace('1:58', '0:04'), { ...yes, dq }, '2e 还剩 4 秒、框对得上 → 照按（秒数不算换框）', 'Enter');
    ok(pd(PERM_354.replace('1:58', '1:07')).question === dq && /automatically block this request, to/.test(dq), '2e question 里不带秒数（启动阶段的框直接拿它当重画的钥匙）');
    await say('ccb-l5', PERM_354.replace(' │ Read the command, and', ' │ Read the command,\n │ and'), { ...yes, dq }, '2e 窗口变窄重新折行、对不上 → 不猜，不按（卡片换成新的再点）');
    { // 挪光标的中途换框
      const x = term('ccb-l6', PERM_354), real = x.keys.push.bind(x.keys);
      x.keys.push = (k) => { real(k); if (k === 'Down') x.screen = OTHER.replace('❯ 1. Yes', '  1. Yes').replace('  2. No', '❯ 2. No'); return x.keys.length; };
      const y = await route('ccb-l6', { option: 1, text: '2. No', dq }); ok(!y.ok && x.keys.join() === 'Down', '2e 挪光标的中途换了框 → 不回车（' + x.keys.join() + '）');
    }
    { // 真屏一对：按过任何一个键，Claude Code 就取消倒数，「自动拒绝」那一行整行没了（点 No 要先按一下「下」）
      const F = (k) => fs.readFileSync(path.join(HERE, 'perm-real-354-' + k + '-20261222.txt'), 'utf8'), fresh = F('fresh'), down = F('down');
      ok(/automatically block/.test(fresh) && !/automatically block/.test(down) && /❯ 2\. No/.test(down), '2e 前提：按了「下」以后倒数那行没了');
      {
        const x = term('ccb-m1', fresh), real = x.keys.push.bind(x.keys);
        x.keys.push = (k) => { real(k); if (k === 'Down') x.screen = down; return x.keys.length; };
        const y = await route('ccb-m1', { option: 1, text: '2. No', dq: pd(fresh).question }); ok(y.ok && x.keys.join() === 'Down,Enter', '2e 点 No：下、回车，倒数那行消失不算换框（' + JSON.stringify(y) + ' ' + x.keys.join() + '）');
      }
      await say('ccb-m9', down.replace('❯ 2. No', '  2. No').replace('  1. Yes', '❯ 1. Yes'), { ...yes, dq: pd(fresh).question }, '2e 有人在终端里碰过这个框、卡片还是旧样子，点 Yes → 照按', 'Enter');
    }
    // 2g 真的读屏循环连着跑：刚换过框的 1.5 秒
    {
      const RW = fnAt(srv, 'async function refreshWaitScreens() {'), N = 'ccb-ph', ws = new Map(), sess = [{ tmux: N, channel: 'tmux', status: 'waiting', provider: 'claude' }];
      const scan = async () => { clock += 4000; await new Function('sessions', 'tmuxFor', 'parseDroidDialog', 'parseAskScreen', 'parseDialog', 'screenLines', 'waitScreens', 'askScreenOn', 'notePerm', 'dropTimer', RW + '\nreturn refreshWaitScreens;')(sess, tmuxFor, pd, parseAskScreen, pd, (x) => x, ws, () => false, B.notePerm, dropT)(); };
      const show = (scr) => { T.set(N, { screen: scr, mode: 0, keys: [] }); }, dqO = pd(OTHER).question;
      show(PERM_354); await scan(); show(DONE); await scan(); show(OTHER); await scan(); clock += 1000;
      await say(N, OTHER, { ...yes, dq: dqO }, '2g 甲 → 没框 → 乙，1 秒内带 dq → 不按');
      clock += 1000; await say(N, OTHER, { ...yes, dq: dqO }, '2g 过了 2 秒 → 照按', 'Enter');
      show(DONE); await scan(); show(OTHER); await scan(); clock += 100;
      await say(N, OTHER, { ...yes, dq: dqO }, '2g 同一个框中间有一拍没读到 → 不算换过框，照按', 'Enter');
      clock += 1000; show(false); await scan(); show(OTHER); await scan(); await say(N, OTHER, { ...yes, dq: dqO }, '2g 中间有一拍没抓到屏幕 → 照按', 'Enter');
    }
    // 2k Codex 12/22 审出来的「点给甲、按到乙」
    {
      const seq = async (frames, body, label, keys, rem) => { const x = term('ccb-k', ''); let i = 0; Object.defineProperty(x, 'screen', { get: () => frames[Math.min(i++, frames.length - 1)], set: () => {} }); const y = await route('ccb-k', body, rem); ok((keys ? y.ok : !y.ok) && x.keys.join() === (keys || ''), label + '（' + JSON.stringify(y) + ' 按了 [' + x.keys.join() + ']）'); return y; };
      const ph = { dev: { id: 'ph1' } };
      for (const [k, first] of [['读到乙框', OTHER], ['正好没框', DONE], ['没读到屏幕', false]]) {
        await seq([first, OTHER], yes, '2k ① 手机不带原文、锁外那一眼' + k + '、锁里是乙框 → 不按', '', ph);
        await seq([first, OTHER], { ...yes, dq }, '2k ① 带甲框原文、锁外那一眼' + k + '、锁里是乙框 → 不按');
      }
      await seq([PERM_354, false], { ...yes, dq }, '2k ① 锁里没读到屏幕 → 不按');
      clock += 3600e3; let y = await seq([PERM_354], yes, '2k ② 手机不带原文，隔多久都不收权限框', '', ph); ok(/手机 App 还不能点/.test(y.error || ''), '2k ② 告诉手机去电脑上点');
      y = await seq([PERM_354], yes, '2k ② 没刷新的旧网页不带原文 → 不按'); ok(/刷新/.test(y.error || ''), '2k ② 告诉旧网页刷新');
      const cm = (c) => PERM_354.replace(/^ f=.*$/m, () => ' ' + c), legacy = (c) => PERM.replace('rm -rf build', c);
      for (const [k, a, b] of [['引号里多一个空格', cm('echo "one two"'), cm('echo "one  two"')], ['一行变两行', cm('echo one echo two'), cm('echo one\n echo two')], ['行首缩进不同', cm('if x:\n   a\n   b'), cm('if x:\n   a\n b')], ['老版 Enter to confirm 的框', legacy('echo A'), legacy('echo B')]]) {
        ok(pd(a).perm === true && pd(b).perm === true, '2k 前提：' + k + '，两张都当权限框');
        await say('ccb-k3', b, { ...yes, dq: pd(a).question }, '2k ③⑥ 只差' + k + ' → 不按'); await say('ccb-k4', b, { ...yes, dq: pd(b).question }, '2k ③⑥ ' + k + '、原文对得上 → 照按', 'Enter');
      }
      ok(!pd(PERM.split('\n').slice(3).join('\n')), '2k ⑥ 老版的框看不见上沿 → 也不给按钮');
      // ⑤ 上面引用过一个权限框，下面才是真的
      const ln = PERM_354.split('\n'), quote = ln.slice(ln.findIndex((l) => /^─{20,}$/.test(l))).join('\n').trimEnd(), idle2 = '⏺ done\n' + '─'.repeat(60) + '\n❯ \n' + '─'.repeat(60) + '\n  ⏵⏵ bypass permissions on\n';
      ok(pd(quote), '2k ⑤ 前提：引用的那个框单独看读得出');
      for (const [k, x] of [['认不出的计划批准框', quote + '\n' + PLAN0.replace(/\n{4,}/g, '\n\n')], ['输入框', quote + '\n' + idle2], ['好几行别的字', quote + '\n说明一\n说明二\n说明三\n']]) await say('ccb-k5', x, { ...yes, dq }, '2k ⑤ 引用的框下面是' + k + ' → 不按');
      ok(pd(DLG3) && !pd(DLG3 + '\n' + idle2), '2k ⑤ 引用的是「Enter to confirm」老式框、下面是输入框 → 也不给按钮');
      const cxw = (n) => ' Working (' + n + 's)\n Do you want to run this command?\n\n› 1. Yes\n  2. No\n\n Press enter to confirm or esc to cancel\n';
      ok(pd(cxw(3)) && !pd(cxw(3)).perm, '2k Codex 的框写着 Do you want to → 不当 Claude 权限框'); await say('ccb-cx', cxw(9), { ...yes, dq: pd(cxw(3)).question }, '2k Codex 那种框、秒数在走 → 照老样子按', 'Enter');
      const own = '⚠ Claude Code will automatically block this request, to avoid holding up an unattended session';
      await say('ccb-k7', cm('cat <<E\n x\n E'), { ...yes, dq: pd(cm('cat <<E\n ' + own + '\n x\n E')).question }, '2k ③ 甲命令里自己写着整句倒数、乙没有 → 不按');
      const D0 = fs.readFileSync(path.join(HERE, 'perm-real-354-down-20261222.txt'), 'utf8').replace('❯ 2. No', '  2. No').replace('  1. Yes', '❯ 1. Yes'), dm = (c) => D0.replace(/^ f=.*$/m, () => ' ' + c);   // 有人按过键、真倒数已经没了
      await say('ccb-k8', dm('cat <<E\n x\n E'), { ...yes, dq: pd(dm('cat <<E\n ' + own + '\n x\n E')).question }, '2k ③ 真倒数没了、只有甲命令里写着整句倒数 → 不按');
      for (const [k, a, b] of [['续行后面多一个空行', cm('rm -rf build \\\n dist'), cm('rm -rf build \\\n\n dist')], ['多一行横线', cm('cat <<E\n x\n E'), cm('cat <<E\n ' + '─'.repeat(12) + '\n x\n E')]]) {
        await say('ccb-n1', b, { ...yes, dq: pd(a).question }, '2n 只差' + k + ' → 不按'); await say('ccb-n2', b, { ...yes, dq: pd(b).question }, '2n ' + k + '、原文对得上 → 照按', 'Enter');
      }
      // 误伤方向：额度上限框、上文提到 Do you want to 的菜单，都不是权限框
      for (const top of ['▔'.repeat(80), '─'.repeat(80), '']) {
        const lim = (top ? '⏺ 改好了。\n  Do you want to run the tests now?\n\n' : '⏺ 改好了。\n\n') + top + '\n   What do you want to do?\n\n   ❯ 1. Stop and wait for limit to reset\n     2. Wait here, then continue automatically at Mar 3 at 9am\n     3. Switch to usage credits\n\n   Enter to confirm · Esc to cancel\n', dl = pd(lim);
        ok(dl && dl.options.length === 3 && (!top || !dl.perm), '2n 额度上限框（上沿「' + top.slice(0, 1) + '」）→ 有按钮、不当权限框');
        if (top && dl) { await say('ccb-n3', lim, { option: 0, text: dl.options[0], dq: dl.question }, '2n 额度上限框、网页点 → 照按', 'Enter'); await say('ccb-n4', lim, { option: 0, text: dl.options[0] }, '2n 额度上限框、手机点 → 照按', 'Enter', { dev: { id: 'p' } }); }
      }
      globalThis.__model = '⏺ 改好了。\n  Do you want to run the tests now?\n\n' + '▔'.repeat(80) + '\n   Select model\n\n   ❯ 1. Opus\n     2. Sonnet\n\n   Enter to confirm · Esc to exit\n';
      await say('ccb-n5', globalThis.__model.replace('1. Opus', '1. Yes'), { ...yes, dq }, '2n 看着权限框点 Yes、屏幕换成别的 Enter to confirm 框 → 不按');
      const q02 = quote.replace('1:58', '0:02'), q58 = quote;
      await say('ccb-n6', q02 + '\n' + PERM_354.slice(PERM_354.search(/^─{20,}$/m)), { ...yes, dq }, '2n 上文引用的倒数剩 2 秒、真的剩 1:58 → 照按', 'Enter');
      await say('ccb-n7', q58 + '\n' + PERM_354.slice(PERM_354.search(/^─{20,}$/m)).replace('1:58', '0:02'), { ...yes, dq }, '2n 上文引用的剩 1:58、真的剩 2 秒 → 不按');
      ok(!('left' in JSON.parse(JSON.stringify(pd(PERM_354)))) && pd(PERM_354).left === 118, '2n 倒数读得出、但不跟着发到卡片上');
      ok(dropT(q58 + '\n' + PERM_354) === dropT(q58 + '\n' + PERM_354.replace('1:58', '1:07')), '2n 上文引用过倒数 → 真倒数在走，卡片屏幕也不变');
      { // 终端慢：按了「下」，前几次读屏还是老样子；多按会绕回第一项
        const f0 = fs.readFileSync(path.join(HERE, 'perm-real-354-fresh-20261222.txt'), 'utf8'), d2 = fs.readFileSync(path.join(HERE, 'perm-real-354-down-20261222.txt'), 'utf8'), d1 = d2.replace('❯ 2. No', '  2. No').replace('  1. Yes', '❯ 1. Yes');
        for (const [lag, want] of [[1, 'Down,Enter'], [4, 'Down,Enter'], [99, 'Down']]) {
          const x = term('ccb-n8', ''), downs = []; let reads = 0; const real = x.keys.push.bind(x.keys); x.keys.push = (k) => { if (k === 'Down') downs.push(reads); return real(k); };
          Object.defineProperty(x, 'screen', { get: () => { reads++; if (x.keys.includes('Enter')) return DONE; const n = downs.filter((r) => reads - r > lag).length; return n === 0 ? f0 : n % 2 ? d2 : d1; }, set: () => {} });
          const y = await route('ccb-n8', { option: 1, text: '2. No', dq: pd(f0).question }); ok(x.keys.join() === want && y.ok === (lag < 99), '2n 按了「下」、慢 ' + lag + ' 次读屏才动 → 不补按（' + x.keys.join() + ' ' + JSON.stringify(y) + '）');
        }
      }
      { // 问句折成两行：按一下「下」倒数消失，空行数变了，还得认得出是同一个框
        const wrap = (x) => x.replace(/^ Do you want to .*$/m, ' Do you want to make this edit to\n settings.local.json?'), f0 = wrap(fs.readFileSync(path.join(HERE, 'perm-real-354-fresh-20261222.txt'), 'utf8')), d2 = wrap(fs.readFileSync(path.join(HERE, 'perm-real-354-down-20261222.txt'), 'utf8'));
        const x = term('ccb-n9', ''); Object.defineProperty(x, 'screen', { get: () => x.keys.includes('Enter') ? DONE : x.keys.includes('Down') ? d2 : f0, set: () => {} });
        const y = await route('ccb-n9', { option: 1, text: '2. No', dq: pd(f0).question }); ok(f0.includes('settings.local') && d2.includes('settings.local') && x.keys.join() === 'Down,Enter' && y.ok, '2n 问句折成两行、点 No → 一次成（' + x.keys.join() + ' ' + JSON.stringify(y) + '）');
      }
      { // 四项的框、终端慢：从第一项到第三项，一下一下来
        const at = (n) => '▔'.repeat(80) + '\n   Pick one\n\n' + ['A', 'B', 'C', 'D'].map((o, i) => (i === n ? '   ❯ ' : '     ') + (i + 1) + '. ' + o).join('\n') + '\n\n   Enter to confirm · Esc to cancel\n';
        for (const lag of [1, 4]) {
          const x = term('ccb-n10', ''), downs = []; let reads = 0; const real = x.keys.push.bind(x.keys); x.keys.push = (k) => { if (k === 'Down') downs.push(reads); return real(k); };
          Object.defineProperty(x, 'screen', { get: () => { reads++; return x.keys.includes('Enter') ? DONE : at(downs.filter((r) => reads - r > lag).length % 4); }, set: () => {} });
          const y = await route('ccb-n10', { option: 2, text: '3. C', dq: pd(at(0)).question }); ok(x.keys.join() === 'Down,Down,Enter' && y.ok, '2n 四项的框、慢 ' + lag + ' 次读屏 → 按两下「下」再回车（' + x.keys.join() + '）');
        }
      }
      { // 标题就是 Do you want to、上沿 ▔ 或看不见：不是权限框，也不能往里发话
        const key = (top) => top + '\n   Do you want to use this API key?\n\n   ❯ 1. Yes\n     2. No\n\n   Enter to confirm · Esc to exit\n', k1 = key('▔'.repeat(80));
        ok(pd(k1) && !pd(k1).perm && pd(k1).options.length === 2, '2n 上沿 ▔、标题是 Do you want to → 有按钮、不当权限框');
        globalThis.__lastRow = ' ❯ 2. No\n\n tab to amend · ctrl+x r to report unwanted prompt · esc to cancel';
        globalThis.__key1 = k1; globalThis.__key2 = key('');
        sessions.push({ tmux: 'ccb-n11', provider: 'claude', ask: { kind: 'plan' } });
        await say('ccb-n11', k1, { ...yes, dq }, '2n 挂着计划批准、看着权限框点 Yes、屏幕是别的框 → 不按');
        await say('ccb-n12', PERM_354, { ...yes, dq: dq.replace(/\n(?=Do you want)/, '\n'.repeat(30000)) }, '2n 原文长得离谱 → 不按');
        const lq = '⏺ 改好了。\n ⚠ Claude Code will automatically block this request in 1:58, to avoid holding up an unattended session\n Do you want to proceed?\n' + k1; ok(pd(lq) && pd(dropT(lq)), '2n 上文引用过倒数的非权限框读得出');
        await say('ccb-n13', lq, { ...yes, dq: pd(dropT(lq)).question }, '2n 非权限框、上文引用过倒数，卡片那份抹了秒数 → 照按', 'Enter');
      }
      globalThis.__quoteIdle = quote + '\n' + idle2; globalThis.__firstRow = ln.slice(ln.findIndex((l) => /❯ 1\. Yes/.test(l))).join('\n').trimEnd();
      // ⑧ 一行里很多个 to；⑨ 命令里自己写着倒数那句，只抹真的那一处
      let worst = 0; for (const u of ['a to a·', 'a to a to a·', 'to to to to·', 'a a a a to ']) for (const tail of ['', 'esc to cancel', 'esc to cancel x']) { const x = u.repeat(400) + tail, t0 = performance.now(); pd('❯ a\n  b\n' + Array(48).fill(x.slice(0, 300 - tail.length) + tail).join('\n')); worst = Math.max(worst, performance.now() - t0); }
      ok(worst < 100, '2k ⑧ 300 列 × 48 行全是「to」，最慢一屏 ' + worst.toFixed(1) + ' ms');
      const full = 'echo "automatically block this request in 1:00, to avoid holding up an unattended session"', scr = cm(full), ws = new Map();
      await new Function('sessions', 'tmuxFor', 'parseDroidDialog', 'parseAskScreen', 'parseDialog', 'screenLines', 'waitScreens', 'askScreenOn', 'notePerm', 'dropTimer', rwT + '\nreturn refreshWaitScreens;')([{ tmux: 'x', channel: 'tmux', status: 'waiting', provider: 'claude' }], async () => ({ ok: true, out: scr }), pd, parseAskScreen, pd, (x) => x, ws, () => false, () => {}, dropT)();
      const q9 = ws.get('x').dialog.question; ok(q9.includes(full) && !/1:58/.test(q9), '2k ⑨ 卡片上的命令一个字没改，真倒数抹掉了'); await say('ccb-k9', scr, { ...yes, dq: q9 }, '2k ⑨ 拿卡片上的原文点 → 照按', 'Enter');
    }
    { // 2p 同一个框收到两下（电脑、手机各点一次，或按钮放开后又点一次），按完回车屏幕还没重画：第二下不许批掉紧跟着弹出的下一个框
      // 假终端：回车马上算数（记下批的是哪个框、批的哪一项），屏幕要再读 lag 次才换样子；挪光标马上看得见
      const at = (scr, n) => (n ? scr.replace('❯ 1. Yes', '  1. Yes').replace('  2. No', '❯ 2. No') : scr), no = { option: 1, text: '2. No' };
      const two = (name, lag) => {
        const x = term(name, ''), boxes = [PERM_354, OTHER], hit = []; let cur = 0, reads = 0, shown = 0, since = 0;
        x.keys.push = (k) => { Array.prototype.push.call(x.keys, k); if (k === 'Down') cur = 1; if (k === 'Up') cur = 0; if (k === 'Enter') { hit.push(hit.length + ':' + (cur ? 'No' : 'Yes')); cur = 0; since = reads; } return x.keys.length; };
        let curShown = 0;
        Object.defineProperty(x, 'screen', { set: () => {}, get: () => { reads++; if (shown < hit.length && reads - since > lag) shown = hit.length; if (shown === hit.length) curShown = cur; return shown < boxes.length ? at(boxes[shown], curShown) : DONE; } });
        x.hit = hit; return x;
      };
      ok(pd(at(PERM_354, 1)).cursor === 1 && pd(OTHER).cursor === 0, '2p 前提：光标在 No 的甲框、光标在 Yes 的乙框都读得出');
      for (const [k, body, want] of [['Yes', yes, '0:Yes'], ['No', no, '0:No']]) {
        for (const lag of [1, 3, 8, 18]) {
          let x = two('ccb-p1', lag); const [a, b] = await Promise.all([route('ccb-p1', { ...body, dq }), route('ccb-p1', { ...body, dq })]);
          ok(x.hit.join() === want && a.ok && !b.ok && b.why === 'busy', '2p 两下 ' + k + ' 同时到、慢 ' + lag + ' 次读屏才重画 → 只批甲框，第二下回 busy（批了 [' + x.hit.join() + '] ' + JSON.stringify(b) + '）');
          x = two('ccb-p2', lag); const c = await route('ccb-p2', { ...body, dq }), d = await route('ccb-p2', { ...body, dq });
          ok(x.hit.join() === want && c.ok && !d.ok && d.why === 'changed', '2p 第一下一回来就又点一下 ' + k + '、慢 ' + lag + ' 次 → 只批甲框，第二下回 changed（批了 [' + x.hit.join() + '] ' + JSON.stringify(d) + '）');
        }
      }
      let x = two('ccb-p3', 1e9); const [e, f] = await Promise.all([route('ccb-p3', { ...yes, dq }), route('ccb-p3', { ...yes, dq })]);
      ok(x.hit.join() === '0:Yes' && !e.ok && e.why === 'stuck' && f.why === 'busy', '2p 一直没重画 → 第一下照实说框还在、第二下不按（批了 [' + x.hit.join() + '] ' + JSON.stringify([e, f]) + '）');
      x = term('ccb-p4', PERM_354); const g = await route('ccb-p4', { ...yes, dq: pd(OTHER).question }), h = await route('ccb-p4', { ...yes, dq });
      ok(!g.ok && h.ok && x.keys.join() === 'Enter', '2p 上一下被拒了 → 马上放开，再点照按（' + JSON.stringify([g, h]) + '）');
      const p5 = term('ccb-p5', PERM_354), p6 = term('ccb-p6', PERM_354), both = await Promise.all([route('ccb-p5', { ...yes, dq }), route('ccb-p6', { ...yes, dq })]);
      ok(both.every((r) => r.ok) && p5.keys.join() + p6.keys.join() === 'EnterEnter', '2p 两个窗口同时各点一下 → 互不耽误');
      const tr = term('ccb-p7', ''); Object.defineProperty(tr, 'screen', { get: () => DLG3, set: () => {} }); const t7 = await route('ccb-p7', { option: 0, text: '1. Red' });
      ok(t7.ok && tr.keys.join() === 'Enter', '2p 不是权限框的老式框、按完没重画 → 照老样子算按上（信任文件夹那一步靠它）');
    }
    { // 2q 按完回车、终端冻住或读屏出岔子：回车可能还排着，再按一次会落到紧跟着弹出的下一个框上（12/23 小车第二轮审稿）
      const at = (scr, n) => (n ? scr.replace('❯ 1. Yes', '  1. Yes').replace('  2. No', '❯ 2. No') : scr), no = { option: 1, text: '2. No' };
      const calm = (s) => s.split('\n').filter((l) => !/automatically block this request/.test(l)).join('\n');   // 按过键以后倒数那行没了，框还是同一个
      // 假终端：回车先排着，第一次回车以后第 n 次读屏的样子由 after(n) 给；回车落在当时真停着的那个框上（thaw 次读屏以后甲才被第一个回车关掉，第二个回车落到乙）
      const cold = (name, after) => {
        const x = term(name, ''); let cur = 0, n = -1; x.enter = 0; x.reads = 0;
        x.keys.push = (k) => { Array.prototype.push.call(x.keys, k); if (k === 'Down') cur = 1; if (k === 'Up') cur = 0; if (k === 'Enter') { x.enter++; if (n < 0) n = 0; } return x.keys.length; };
        Object.defineProperty(x, 'screen', { set: () => {}, get: () => { if (n < 0) return at(PERM_354, cur); n++; x.reads++; return after(n, cur); } });
        return x;
      };
      ok(pd(calm(PERM_354)) && pd(calm(PERM_354)).question !== dq && permBits[0](pd(calm(PERM_354)).question) === permBits[0](dq), '2q 前提：倒数那行没了，整段原文变了、还认得是同一个框');
      for (const [k, body] of [['Yes', yes], ['No', no]]) {
        const n = 'ccb-z' + k, x = cold(n, (i, cur) => (i <= 26 ? at(PERM_354, cur) : OTHER));
        const a = await route(n, { ...body, dq }), b = await route(n, { ...body, dq });
        ok(a.why === 'stuck' && b.why === 'stuck' && x.enter === 1, '2q 第一下回 stuck、马上又点 ' + k + ' → 不再按回车（按了 [' + x.keys.join() + '] ' + JSON.stringify([a, b]) + '）');
      }
      let x = cold('ccb-z3', (i, cur) => at(PERM_354, cur)); let a = await route('ccb-z3', { ...yes, dq }), b = await route('ccb-z3', { ...no, dq });
      ok(a.why === 'stuck' && b.why === 'stuck' && x.keys.join() === 'Enter', '2q 第一下 Yes 回 stuck、又点 No → 连方向键也不按（按了 [' + x.keys.join() + ']）');
      clock += 14000; b = await route('ccb-z3', { ...yes, dq }); ok(b.why === 'stuck' && x.enter === 1, '2q 过了 14 秒框还在 → 还不按');
      clock += 2000; b = await route('ccb-z3', { ...yes, dq }); ok(b.why === 'stuck' && x.enter === 2, '2q 过了 16 秒框还在 → 可以再按一次，不会一直点不了（按了 [' + x.keys.join() + ']）');
      x = cold('ccb-z4', (i) => (x.enter > 1 ? DONE : i <= 20 ? PERM_354 : OTHER)); a = await route('ccb-z4', { ...yes, dq }); b = await route('ccb-z4', { ...yes, dq: pd(OTHER).question });
      ok(a.why === 'stuck' && b.ok && x.enter === 2, '2q 回 stuck 以后换成了另一个框、点的就是那一个 → 照按，不连累下一个框（' + JSON.stringify([a, b]) + '）');
      x = cold('ccb-z5', (i, cur) => (i <= 6 ? calm(at(PERM_354, cur)) : OTHER)); a = await route('ccb-z5', { ...yes, dq }); b = await route('ccb-z5', { ...yes, dq });
      ok(a.ok && !b.ok && b.why === 'changed' && x.enter === 1, '2q 按完先是倒数那行没了、框还在 → 不当成框没了（按了 ' + x.enter + ' 次回车 ' + JSON.stringify([a, b]) + '）');
      x = cold('ccb-z6', (i, cur) => (i <= 2 ? false : i <= 6 ? at(PERM_354, cur) : OTHER)); a = await route('ccb-z6', { ...yes, dq }); b = await route('ccb-z6', { ...yes, dq });
      ok(a.ok && !b.ok && b.why === 'changed' && x.enter === 1, '2q 按完有两次没读到屏幕 → 不当成框没了，接着等（按了 ' + x.enter + ' 次回车 ' + JSON.stringify([a, b]) + '）');
      x = cold('ccb-z7', () => false); a = await route('ccb-z7', { ...yes, dq });
      ok(!a.ok && a.why === 'stuck' && x.reads <= 3, '2q 按完一直读不到屏幕 → 读 3 次就收手、不说按上了（读了 ' + x.reads + ' 次 ' + JSON.stringify(a) + '）');
      x = cold('ccb-z8', (i) => (i <= 3 ? PERM_354 : DONE)); [a, b] = await Promise.all([route('ccb-z8', { ...yes, dq }), route('ccb-z8', { option: 0, text: 'Red', q: Qtext })]);
      ok(a.ok && b.why === 'busy' && x.keys.join() === 'Enter', '2q 权限框正在按、选择题那条路又来一下 → 回 busy，两条路共用一个「正在按」（' + JSON.stringify([a, b]) + '）');
    }
    // 2h 窄窗口的真屏（53、58 列）：倒数「in 1:59」会折成两行
    for (const w of [53, 58]) {
      const N = fs.readFileSync(path.join(HERE, 'perm-real-354-w' + w + '-20261222.txt'), 'utf8'), d = pd(N), q = d && d.question;
      ok(d && d.perm === true && /f=\$\(echo aa1\)/.test(q) && !/1:59/.test(q) && /in\s*\n\s*1:59|request\s*\n\s*in 1:59/.test(N), '2h ' + w + ' 列：读得出、当权限框、命令在里面、折了行的秒数也抹掉');
      await say('ccb-w' + w, N.replace('1:59', '0:02'), { ...yes, dq: q }, '2h ' + w + ' 列、只剩 2 秒（折了行）→ 不按');
      await say('ccb-x' + w, N.replace(/aa1/g, 'zz9'), { ...yes, dq: q }, '2h ' + w + ' 列、换成另一条命令 → 不按');
      await say('ccb-y' + w, N, { ...yes, dq: q }, '2h ' + w + ' 列、同一个框 → 照按', 'Enter');
      const ws = new Map(); await new Function('sessions', 'tmuxFor', 'parseDroidDialog', 'parseAskScreen', 'parseDialog', 'screenLines', 'waitScreens', 'askScreenOn', 'notePerm', 'dropTimer', rwT + '\nreturn refreshWaitScreens;')([{ tmux: 'x', channel: 'tmux', status: 'waiting', provider: 'claude' }], async () => ({ ok: true, out: N }), pd, parseAskScreen, pd, (x) => x, ws, () => false, () => {}, dropT)();
      ok(!/1:59/.test(JSON.stringify(ws.get('x'))), '2h ' + w + ' 列：发到卡片上的屏幕里也没有秒数');
    }
    { // 提示行里没有 tab to amend 的权限框（合成：三项、光标在中间）也要当权限框管
      const mid = (scr) => scr.replace(' ❯ 1. Yes', '   1. Yes').replace('   2. No', " ❯ 2. Yes, and don't ask again\n   3. No").replace(/^ tab to amend.*$/m, ' ctrl+x r to report unwanted prompt · esc to cancel');
      ok(pd(mid(PERM_354)) && pd(mid(PERM_354)).perm === true && pd(mid(PERM_354)).options.length === 3, '2h 提示行没有 tab to amend 的三项框：读得出、当权限框');
      await say('ccb-md', mid(OTHER), { option: 1, text: "2. Yes, and don't ask again", dq: pd(mid(PERM_354)).question }, '2h 看着甲框点第 2 项、屏幕是乙框 → 不按');
    }
    { // 核对用的尺子
      const cmd = (c) => PERM_354.replace(/^ f=.*$/m, ' ' + c), key = permBits[0];
      ok(key(pd(cmd('rm -rf /tmp/build')).question) !== key(pd(cmd('rm -rf / tmp/build')).question), '2h 只差一个空格的两条命令不算同一个框');
      const inj = (x) => cmd('echo "⚠ Claude Code will automatically block this request ' + x + ', to avoid holding up an unattended session"');
      ok(key(pd(inj('$(rm -rf ~)')).question) !== key(pd(inj('in 1:00')).question), '2h 命令里自己写着倒数那句 → 不会被当成倒数行抹掉');
      const t0 = Date.now(); pd('❯ a\n  b\n' + 'a to a·'.repeat(40)); ok(Date.now() - t0 < 2000, '2h 一行里重复 40 遍「a to a·」不会把服务卡住（旧：280 列约 19 秒；这次 ' + (Date.now() - t0) + ' ms）');
      const cx = (sec) => ' Working (' + sec + 's)\n Run this command?\n\n› 1. Yes\n  2. No\n\n Press enter to confirm or esc to cancel\n';
      await say('ccb-cx', cx(9), { ...yes, dq: pd(cx(3)).question }, '2h Codex 那种框：上面的秒数在走，带着旧原文点 → 照老样子按', 'Enter');
      ok(!pd('Pick sizes\n❯ 1. [ ] Small\n  2. [ ] Large\n  ↑/↓ to navigate · space to toggle ·\n  esc to cancel\n') && !pd(PLAN0.replace(/^ *ctrl\+g to edit in Vim.*$/m, '   ctrl+g to edit in Vim · esc to cancel')), '2h 折了行的多选框、提示行变短的计划批准框（第一项是跳过权限）→ 都不给按钮');
      const PS = PLAN0.replace(/^ *ctrl\+g to edit in Vim.*$/m, '   ctrl+g to edit in Vim · esc to cancel');
      for (const w of ['Yes, and use auto mode', 'Yes, auto-accept edits']) ok(PS.includes('switch to BYPASS') && !pd(PS.replace(/1\. Yes, and switch to BYPASS.*$/m, '1. ' + w)), '2h 计划批准框第一项写成「' + w + '」→ 也不给按钮');
      const bar = '─'.repeat(60) + '\n';   // 问题里正好写着 Do you want to、上面又有顶格的横线：字样和上沿都对得上，只剩这两道能认出不是权限框
      ok(!pd(bar + ' Do you want to pick sizes?\n❯ 1. [ ] Small\n  2. [ ] Large\n  ↑/↓ to navigate · space to toggle ·\n  esc to cancel\n'), '2h 折了行的多选框、问题里写着 Do you want to → 不给按钮');
      ok(!pd(bar + ' do you want to go on\n❯ 先看一下\n  再说\n\n  Continuing shortly · Esc to cancel\n'), '2h 用量上限那行、上文写着 do you want to → 不当框');
      // PERM_SIGN 三种字样，各只留一种也要当权限框
      const noHint = (x) => x.replace(/^ tab to amend.*$/m, ' ctrl+x r to report unwanted prompt · esc to cancel'), DOWN = fs.readFileSync(path.join(HERE, 'perm-real-354-down-20261222.txt'), 'utf8');
      const only = { 'do you want to': noHint(DOWN), 'tab to amend': DOWN.replace('Do you want to proceed?', 'Proceed?'), '倒数那句': noHint(PERM_354).replace('Do you want to proceed?', 'Proceed?') };
      for (const [k, x] of Object.entries(only)) ok((pd(x) || {}).perm === true, '2h 只剩「' + k + '」这一种字样 → 仍当权限框');
      const said = cmd('echo "will automatically block this request in 1:59"'); ok(pd(said).question.includes('request in 1:59"') && !/request in 1:58/.test(pd(said).question), '2h 命令里自己写着 in 1:59 → 命令原样给人看，只抹真的倒数');
      await say('ccb-q1', said.replace('1:58', '0:02'), { ...yes, dq: pd(said).question }, '2h 命令里写着 in 1:59、真的只剩 2 秒 → 不按');
      await say('ccb-q2', cmd('echo "automatically block this request in 0:02"'), { ...yes, dq: pd(cmd('echo "automatically block this request in 0:02"')).question }, '2h 命令里写着 0:02、真的还剩 1:58 → 照按', 'Enter');
      const t159 = ' echo "will automatically block this request in 1:59"', dn = DOWN.replace(/^ f=.*$/m, t159), fr = fs.readFileSync(path.join(HERE, 'perm-real-354-fresh-20261222.txt'), 'utf8').replace(/^ f=.*$/m, t159);   // 同一次弹框的真屏一对
      ok(dn.includes(t159) && fr.includes(t159) && key(pd(dn).question) === key(pd(fr).question), '2h 命令里写着 in 1:59、按过「下」真倒数没了 → 仍是同一个框（点 No 点得成）');
      const paint = dropT;
      ok(paint(said) === paint(said.replace('1:58', '1:07')) && paint(said).includes('request in 1:59"'), '2h 命令里写着 in 1:59 → 真倒数在走，发到卡片上的屏幕不变');
      // 2i 往窗口里发话：认得出有框、但不敢给按钮的，也要拦下（粘进去的回车会替他批准）
      const ST = fnAt(srv, 'async function sendTo(').replace(/^/, ''), cut = PERM_354.split('\n').slice(PERM_354.split('\n').findIndex((l) => /^─{20,}$/.test(l)) + 1).join('\n');
      const idle = '⏺ done\n' + '─'.repeat(60) + '\n❯ \n' + '─'.repeat(60) + '\n  ⏵⏵ bypass permissions on\n', quoted = '⏺ 它弹的框是这样：\n  ❯ 1. Yes\n    2. No\n  esc to cancel 那一行\n' + idle;
      for (const [k, scr, want] of [['普通权限框', PERM_354, 0], ['命令没显示全的权限框', cut, 0], ['计划批准框（真屏）', PLAN0, 0], ['提示行变短的计划批准框', PS, 0], ['空闲的输入框', idle, 1], ['上面引用过一个完整的权限框、下面是空闲的输入框', globalThis.__quoteIdle, 1], ['第一行就是光标的权限框', globalThis.__firstRow, 0], ['/model 那种菜单、上文提到 Do you want to', globalThis.__model, 0], ['标题是 Do you want to、上沿 ▔', globalThis.__key1, 0], ['标题是 Do you want to、看不见上沿', globalThis.__key2, 0], ['只露出最后一项的权限框', globalThis.__lastRow, 0], ['对话里引用过一个框、下面是输入框', quoted, 1], ['Codex 空闲、他上一句以「1. 」开头、回复里有 esc to cancel', '› 1. 看一下提示行\n\n• 那行写的是 esc to cancel\n\n› \n\n  gpt · ~/x\n', 1], ['Droid 空闲（输入框是「>」）、对话里引用过一个框', '⏺ 它弹的框：\n  ❯ 1. Yes\n    2. No\n  esc to cancel\n\n 以上就是全部。\n\n╭──────╮\n│ >    │\n╰──────╯\n  ? for help\n', 1], ['多选框、光标停在 Submit', '─'.repeat(60) + '\n Pick sizes\n   1. [x] Small\n   2. [ ] Large\n ❯ Submit\n\n enter to submit · esc to cancel\n', 0], ['输入框里的草稿写着 esc to cancel', '─'.repeat(60) + '\n❯ 1. 看一下\n  esc to cancel\n' + '─'.repeat(60) + '\n  ⏵⏵ on\n', 1]]) {
        const keys = [], S0 = { sid: 's', tmux: 'x', channel: 'tmux', status: 'busy', provider: 'claude' };
        const f = new Function('cleanFiles', 'findSession', 'paneLock', 'scanSessions', 'tmuxFor', 'parseDialog', 'parseAskScreen', 'pieces', 'crypto', 'sleep', ST + '\nreturn sendTo;')(async () => [], () => S0, (n, g) => g(), async () => {}, async (n, a) => { if (a[0] === 'capture-pane') return { ok: true, out: scr }; keys.push(a[0]); return { ok: true, out: '' }; }, pd, parseAskScreen, (a, b) => [b], { randomBytes: () => Buffer.from('ab') }, async () => {});
        let e = ''; try { const y = await f('s', '继续', []); e = y && y.error || ''; } catch (x) { e = x.message; }
        ok(want ? keys.includes('send-keys') : keys.length === 0 && /选择框/.test(e), '2i 发话时屏幕上是' + k + ' → ' + (want ? '照发' : '一个键不按') + '（' + keys.join() + ' ' + e + '）');
      }
      ok(/parseDroidDialog : parseDialog\)\(plain\.out, true\)/.test(srv), '2i 转发前也按「有没有框」问');
      // 2j 手机那条路的接线
      ok(/answerRoute\(name, body, rem\)/.test(between(srv, "u.pathname === '/api/answer') {", "u.pathname === '/api/attach'") || ''), '2j /api/answer 把「哪台手机」交给 answerRoute');
    }
    B.notePerm('ccb-n4', p4, clock); B.notePerm('ccb-n4', pd(OTHER), clock); clock += 1000;
    await say('ccb-n4', OTHER, { ...yes, dq: pd(OTHER).question }, '2e 带 dq、但卡片 1 秒前刚换掉 → 不按（手指是冲着上一个框去的）'); clock += 1000;
    await say('ccb-n4', OTHER, { ...yes, dq: pd(OTHER).question }, '2e 带 dq、换了 2 秒 → 照按', 'Enter');

    // 2f 屏幕认不全 → 不给按钮，只剩「去终端回答」
    const L4 = PERM_354.split('\n'), topAt = L4.findIndex((l) => /^─{20,}$/.test(l));
    ok(topAt > 0 && pd(L4.slice(topAt).join('\n')) && !pd(L4.slice(topAt + 1).join('\n')), '2f 框的上沿滚出屏幕（命令没显示全）→ 读不出；上沿刚好在第一行 → 读得出');
    const longCmd = PERM_354.replace(/^ f=.*$/m, (l) => Array.from({ length: 30 }, (_, k) => ' echo line' + k + (k === 9 ? '\n ' + '─'.repeat(40) : '')).join('\n') + '\n' + l);
    ok(pd(longCmd) && /line0\n/.test(pd(longCmd).question) && /line29\n/.test(pd(longCmd).question), '2f 30 行的命令：整条都在 question 里，不只最后 10 行（命令里自己带一条横线也不会当成上沿）');
    ok(!pd(PERM_354.replace(/^ tab to amend.*$/m, '')) && !pd(PERM_354.replace(/^ ❯ 1\. Yes$/m, '')) && !pd(PERM_354.replace(/^   2\. No$/m, '')), '2f 少了提示行、少了 Yes 那行、只剩一项 → 都读不出');
    const PLAN = fs.readFileSync(path.join(HERE, 'ask-real-plan-354-20261222.txt'), 'utf8');
    ok(/Would you like to proceed/.test(PLAN) && !pd(PLAN) && !parseAskScreen(PLAN) && promptEmpty(PLAN) !== true && boxEmpty('claude', PLAN) !== true, '2f 2.1.354 的计划批准框：两个解析器都读不出（照旧去终端），也不当「输入框是空的」');

    // 2d 2.1.354 的提问框（五张真屏）：都归 parseAskScreen 管，不许漏到「挪光标 + 回车」那条老路径
    for (const k of ['single', 'form', 'multi', 'own', 'typed']) {
      const scr = fs.readFileSync(path.join(HERE, 'ask-real-354-' + k + '-20261222.txt'), 'utf8');
      const bare = scr.split('\n').filter((l) => !/^ {7,}[A-Z]/.test(l) || /Submit/.test(l)).join('\n');   // 去掉每项下面的说明：选项同列相邻，最容易被读成半张框
      ok(!!parseAskScreen(scr) && !!parseAskScreen(bare), '2d 提问框 ' + k + '：parseAskScreen 认得出（带说明、不带说明都试），askScreenOn 才会把老路径挡住');
      t = term('ccb-q-' + k, bare);
      r = await route('ccb-q-' + k, { option: 0, text: '1. Red' });
      ok(!r.ok && t.keys.length === 0, '2d ' + k + '：不带 q → 一个键没按（' + t.keys.join(',') + '）');
    }

    // 3 复制模式
    t = term('ccb-m1', ASK, 1);
    r = await route('ccb-m1', { option: 1, text: 'Blue', q: Qtext });
    ok(!r.ok && r.why === 'mode' && t.keys.length === 0, '3 AskUserQuestion：窗格在复制模式 → why=mode、一个键没按（' + JSON.stringify(r) + '）');
    t = term('ccb-m2', PERM, 1);
    r = await route('ccb-m2', { option: 0, text: '1. Yes' });
    ok(!r.ok && r.why === 'mode' && t.keys.length === 0, '3 权限框：窗格在复制模式 → why=mode、没按回车（' + JSON.stringify(r) + '）');
    for (const [out, what] of [['', '读出来是空的'], ['P 0\nP 1\n', '两个窗格、有一个在复制模式'], ['garbled\n', '认不出的一行']]) {
      t = term('ccb-m4', ASK, out);
      r = await route('ccb-m4', { option: 1, text: 'Blue', q: Qtext });
      ok(!r.ok && r.why === 'mode' && t.keys.length === 0, '3 list-panes ' + what + ' → 拿不准就不按（' + JSON.stringify(r) + '）');
    }
    t = term('ccb-m3', ASK, 0);
    r = await route('ccb-m3', { option: 1, text: 'Blue', q: Qtext });
    ok(r.ok && t.keys.join() === '2', '3 不在复制模式 → 照常按 2');

    // A 计划批准、别家的窗口照老路径
    ok(!pd(PLAN) && !parseAskScreen(PLAN), 'A 2.1.332 计划批准真屏：parseDialog、parseAskScreen 都读不出（没有 Enter to 提示行）→ 卡片本来就没有它的按钮');
    t = term('ccb-pl0', PLAN);
    r = await route('ccb-pl0', { option: 0, text: '1. Yes, and use auto mode' });
    ok(!r.ok && t.keys.length === 0, 'A 计划批准真屏上点 → 不按（' + (r.why || r.error) + '），和线上一样只能去终端');
    ok(pd(PLAN_HINT) && parseAskScreen(PLAN_HINT), 'A 前提：加上提示行的计划批准两个解析器都读得出');
    sessions.push({ tmux: 'ccb-pl1', provider: 'claude', ask: { kind: 'plan', questions: [] } });
    t = term('ccb-pl1', PLAN_HINT);
    r = await route('ccb-pl1', { option: 0, text: '1. Yes, and use auto mode' });
    ok(r.ok && t.keys.join() === 'Enter', 'A 会话挂着计划批准、屏幕也读得出 → 走 answerDialog 回车（' + JSON.stringify(r) + ' ' + t.keys.join(',') + '）');
    for (const nm of ['ccb-ag', 'ccb-cx']) {
      t = term(nm, HALF);
      r = await route(nm, { option: 1, text: '2. Blue' });
      ok(r.ok && t.keys.join() === 'Enter', 'A ' + (nm === 'ccb-ag' ? 'Antigravity' : 'Codex') + ' 窗口：不带 q → 老路径回车，不被当成 AskUserQuestion 拒掉（' + JSON.stringify(r) + '）');
    }
    t = term('ccb-h3', HALF);
    r = await route('ccb-h3', { option: 1, text: '2. Blue' });
    ok(!r.ok && t.keys.length === 0, 'A Claude 窗口同一屏不带 q → 仍然拒（审查 2 不退）');

    // B 排队等锁时屏幕换成了 AskUserQuestion：老路径锁里再看一眼
    {
      t = term('ccb-b1', DLG3);
      ok(pd(DLG3) && !parseAskScreen(DLG3), 'B 前提：老式框 parseDialog 读得出、parseAskScreen 不认');
      let release; const held = paneLock('ccb-b1', () => new Promise((res) => { release = res; }));
      const p = route('ccb-b1', { option: 0, text: '1. Red' });   // 分路时是老式框 → answerDialog，在锁外排队
      await wait(20);
      t.screen = HALF;                                             // 排队这会儿弹出了 AskUserQuestion，选项字一样
      release(); await held;
      r = await p;
      ok(!r.ok && r.why === 'changed' && t.keys.length === 0, 'B 锁里抓屏发现是 AskUserQuestion → changed、一个键没按（' + JSON.stringify(r) + ' ' + t.keys.join(',') + '）');
      t = term('ccb-b2', DLG3);
      r = await route('ccb-b2', { option: 0, text: '1. Red' });
      ok(r.ok && t.keys.join() === 'Enter', 'B 屏幕没换 → 老式框照常回车');
    }

    // C refreshWaitScreens：s.ask 还没跟上的那一拍不画半张框
    {
      const rw = fnAt(srv, 'async function refreshWaitScreens() {');
      ok(!!rw, 'C 找得到 refreshWaitScreens');
      if (rw) {
        const ws = new Map(), sess = [
          { tmux: 'ccb-w1', channel: 'tmux', status: 'waiting', provider: 'claude', ask: null },
          { tmux: 'ccb-w2', channel: 'tmux', status: 'waiting', provider: 'claude', ask: { kind: 'plan', questions: [] } },
          { tmux: 'ccb-ag', channel: 'tmux', status: 'waiting', provider: 'antigravity', ask: null },
          { tmux: 'ccb-w4', channel: 'tmux', status: 'waiting', provider: 'claude', ask: null },
        ];
        term('ccb-w1', HALF); term('ccb-w2', PLAN_HINT); term('ccb-ag', HALF); term('ccb-w4', PERM);
        sessions.length = 0; sessions.push(...sess);
        await new Function('sessions', 'tmuxFor', 'parseDroidDialog', 'parseAskScreen', 'parseDialog', 'screenLines', 'waitScreens', 'askScreenOn', 'notePerm', 'dropTimer', rw + '\nreturn refreshWaitScreens;')(
          sess, tmuxFor, () => null, parseAskScreen, pd, () => '', ws, B.askScreenOn || (() => false), () => {}, dropT)();
        const dg = (n) => (ws.get(n) ? ws.get(n).dialog : 'none');
        ok(dg('ccb-w1') === null, 'C Claude、s.ask 还是 null、屏上是 AskUserQuestion → 不给 dialog（旧：半张「' + (dg('ccb-w1') && dg('ccb-w1').options ? dg('ccb-w1').options.join(' / ') : '') + '」）');
        ok(dg('ccb-w2') && dg('ccb-w2').options, 'C 挂着计划批准（读得出时）→ 照旧给 dialog');
        ok(dg('ccb-ag') && dg('ccb-ag').options, 'C Antigravity → 照旧给 dialog');
        ok(dg('ccb-w4') && dg('ccb-w4').options, 'C 权限框 → 照旧给 dialog');
      }
    }

    // 3 锁：别人（保温、转发、/api/send）正在往这个窗口打字时不插队
    for (const [nm, scr, body, want] of [['ccb-l1', ASK, { option: 2, text: 'Green', q: Qtext }, '3'], ['ccb-l2', PERM, { option: 0, text: '1. Yes', dq: pd(PERM).question }, 'Enter']]) {
      t = term(nm, scr);
      let release; const held = paneLock(nm, () => new Promise((res) => { release = res; }));
      const p = route(nm, body);
      await wait(30);
      ok(t.keys.length === 0, '3 ' + nm + '：paneLock 被占着 → 还没按（' + t.keys.join(',') + '）');
      release(); await held;
      r = await p;
      ok(r.ok && t.keys.join() === want, '3 ' + nm + '：锁放开后按 ' + want + '（' + t.keys.join(',') + '）');
    }
  }

  // ── 2 pendingLaunches 也不把 AskUserQuestion 读成半张框 ──
  {
    const pl = fnAt(srv, 'async function pendingLaunches() {');
    ok(!!pl, '2 找得到 pendingLaunches');
    if (pl) {
      const scr = { 'ccb-n1': HALF, 'ccb-n2': PERM };
      const panes = [{ name: 'ccb-n1', pid: 1, created: 0, cwd: '/x', sock: 'a' }, { name: 'ccb-n2', pid: 2, created: 0, cwd: '/x', sock: 'b' }];
      const f = new Function('allSessions', 'launches', 'panes', 'offHas', 'agents', 'droids', 'agys', 'CONFIG', 'tmuxAt', 'parseDroidDialog', 'parseDialog', 'parseAskScreen', 'screenLines', 'askScreenOn', 'dupPanes', 'fs', 'agyTapFile',
        pl + '\nreturn pendingLaunches;')([], new Map(), panes, () => false, {}, {}, {}, {}, async (sock, a) => ({ ok: true, out: scr[a[a.length - 1]] }), () => null, pd, parseAskScreen, () => '', globalThis.__askScreenOn || ((n, o) => !!parseAskScreen(o)),
        new Map(), { existsSync: () => false }, (n) => '/nonexistent/' + n + '.tap.json');
      const out = await f();
      const by = Object.fromEntries(out.map((x) => [x.name, x]));
      ok(by['ccb-n1'] && by['ccb-n1'].dialog === null, '2 启动中的窗格停在 AskUserQuestion → 不给 dialog（旧：半张「' + (by['ccb-n1'] && by['ccb-n1'].dialog ? by['ccb-n1'].dialog.options.join(' / ') : '') + '」）');
      ok(by['ccb-n2'] && by['ccb-n2'].dialog && by['ccb-n2'].dialog.options.length === 2, '2 启动中的窗格停在权限框 / 信任框 → 照旧给 dialog');
    }
  }

  // ── 5 界面：点了先禁用这一排 ──
  {
    const rb = fnAt(ui, 'function rowBusy(b, on) {');
    ok(!!rb, '5 找得到 rowBusy');
    if (rb) {
      const timers = [];
      const rowBusy = new Function('setTimeout', rb + '\nreturn rowBusy;')((fn, ms) => { timers.push({ fn, ms }); return timers.length; });
      const mk = () => { const row = { btns: [] }; for (let i = 0; i < 3; i++) row.btns.push({ disabled: false, isConnected: true, closest: (sel) => (sel === '.row' ? row : null) }); row.querySelectorAll = () => row.btns; return row; };
      let row = mk();
      rowBusy(row.btns[1], true);
      ok(row.btns.every((b) => b.disabled), '5 点了第 2 个 → 这一排 3 个都禁用（连点、点旁边那个都发不出第二次）');
      rowBusy(row.btns[1], false);
      ok(row.btns.every((b) => !b.disabled), '5 失败时放开 → 3 个都能再点');
      row = mk(); timers.length = 0;
      rowBusy(row.btns[0], true);
      const tm = timers.find((x) => x.ms >= 5000);
      ok(!!tm, '5 禁用时排了一个兜底放开（' + (tm ? tm.ms : '无') + ' ms）');
      if (tm) { tm.fn(); ok(row.btns.every((b) => !b.disabled), '5 兜底到点、按钮还在页面上 → 放开（同一题又问一遍时卡片不会永远点不了）'); }
      row = mk(); timers.length = 0; rowBusy(row.btns[0], true);
      for (const b of row.btns) b.isConnected = false;
      const tm2 = timers.find((x) => x.ms >= 5000); if (tm2) tm2.fn();
      ok(row.btns.every((b) => b.disabled), '5 兜底到点时这一排已经被新正文换掉 → 不动');
    }
    const pend = (ui.match(/const q = c\.p; const a = e\.target\.closest[^\n]*\n[^\n]*\n[^\n]*/) || [''])[0];
    ok(/if \(!a \|\| a\.disabled\) return;/.test(pend) && /if \(pick\) rowBusy\(a, true\)/.test(pend) && /if \(!r\.ok\) \{ if \(pick\) rowBusy\(a, false\)/.test(pend) && /\(\) => \{ if \(pick\) rowBusy\(a, false\)/.test(pend), 'C「启动中」卡的选项按钮也套 rowBusy（已禁用不发、失败和出错放开）');
    const ask = (ui.match(/const ak = e\.target\.closest\('\[data-ask\]'\)[^\n]*\n[^\n]*/) || [''])[0];
    const ans = (ui.match(/if \(ans && s\.dialog && s\.tmux\)[^\n]*/) || [''])[0];
    for (const [nm, line, el] of [['ask 按钮', ask, 'ak'], ['dialog 按钮', ans, 'ans']]) {
      ok(new RegExp('if \\(' + el + '\\.disabled\\) return').test(line) && new RegExp('rowBusy\\(' + el + ', true\\)').test(line), '5 ' + nm + '：已禁用就不发；发之前 rowBusy(' + el + ', true)');
      ok(new RegExp('if \\(!r\\.ok\\) \\{ rowBusy\\(' + el + ', false\\)').test(line) && new RegExp('\\(\\) => \\{ rowBusy\\(' + el + ', false\\)').test(line), '5 ' + nm + '：失败、请求出错都放开');
    }
  }
  return { pass, fail };
}

// 改坏版：每道新门改坏一处，上面的测试必须变红
const MUTANTS = [
  ['1 resolvePanes 不对探针', 's', '...allSessions.map((s) => s.pid), ...probePids]', '...allSessions.map((s) => s.pid)]'],
  ['1 resolvePanes 先清再算（会闪）', 's', 'const next = new Map();   // 算完再整张换', 'const next = panePid; next.clear();'],
  ['1 探针死了不清', 's', 'for (const pid of [...probePids]) if (!alive(pid)) probePids.delete(pid);', ''],
  // 分路和 answerDialog 锁里那行（B）是两层，任一层在都不按：这个改坏版两层一起拆（只拆分路那层由 B 兜住，只拆 B 见下面 B 那条）
  ['2 分路回到「字对上半张框就走老路」+ 拆掉 B', 's', ['const ask = body.q !== undefined || (guard && cap.ok && !!parseAskScreen(cap.out));', "    if (guard && parseAskScreen(cap.out)) return { ok: false, error: ASK_WHY.changed, why: 'changed' };"], ['const dlg = cap.ok ? parse(cap.out) : null, ask = body.q !== undefined || (!(dlg && dlg.options[idx] === text) && guard && cap.ok && !!parseAskScreen(cap.out));', '']],
  ['2b 提示行只认 Enter to', 's', 'if (/enter\\s+(to\\s+)?(confirm|select)|^\\s*tab to amend\\s*·/i.test(l)) return true;', 'return /enter\\s+(to\\s+)?(confirm|select)/i.test(l);'],
  ['2b esc 提示行不锚行首', 's', 'if (!/esc to cancel/i.test(l)) return false;', 'return /esc to cancel/i.test(l);'],
  ['2c 提示行只认 Esc 打头（12/22 以前那版）', 's', 'if (/enter\\s+(to\\s+)?(confirm|select)|^\\s*tab to amend\\s*·/i.test(l)) return true;', 'return /enter\\s+(to\\s+)?(confirm|select)|^\\s*esc to cancel(\\s*·|\\s*$)/i.test(l);'],
  ['2h 提示行只认「tab to amend」打头那种', 's', 'return e >= 0 && seg.slice(0, e)', 'return e === 0 && seg.slice(0, e)'],
  ['2h 折了行的倒数读不出', 's', 'PERM_LEFT = /automatically\\s+block\\s+this\\s+request\\s+in\\s+(', 'PERM_LEFT = /automatically block this request in ('],
  ['2e 倒数那行算进核对', 's', ".replace(PERM_TIMER, '')", ''],
  ['2h 折了行的提问框漏到老路径', 's', "if (!enterHint && lines.slice(ci + 1).some(", 'if (false && lines.slice(ci + 1).some('],
  ['2h 认不出是权限框的也给按钮', 's', '  if (!enterHint && !perm) return null; ', '  '],
  ['2h PERM_SIGN 少了 tab to amend', 's', 'PERM_SIGN = /tab\\s+to\\s+amend|', 'PERM_SIGN = /'],
  ['2h PERM_SIGN 少了 do you want to', 's', '|(?:^|\\n)\\s*do\\s+you\\s+want\\s+to|', '|'],
  ['2h PERM_SIGN 少了倒数那句', 's', '|automatically\\s+block\\s+this\\s+request/i, PERM_TOP', '/i, PERM_TOP'],
  ['2i 发话前只认给得出按钮的框', 's', 'if (parseDialog(scr.out, true) ||', 'if (parseDialog(scr.out) ||'],
  ['2i 引用的框也算', 's', '.length <= 2) return { question', '.length <= 99) return { question'],
  ['2i 转发前只认给得出按钮的框', 's', 'parseDialog)(plain.out, true)', 'parseDialog)(plain.out)'],
  ['2j 点选不带是哪台手机', 's', 'await answerRoute(name, body, rem)', 'await answerRoute(name, body)'],
  ['2c 发到卡片上的屏幕不抹秒数', 's', 'cap.out = dropTimer(cap.out);', ''],
  ['2e 秒数算进 question', 's', "dropTimer(body.map((l) => l.replace(/^ /, '')).join('\\n') + '\\n').replace(/^\\n+/, '').trimEnd()", "body.map((l) => l.replace(/^ /, '')).join('\\n')"],
  ['2k 倒数不看后面是不是 Do you want', 's', '(?=,\\s+to\\s+avoid\\s+holding\\s+up\\s+an\\s+unattended\\s+session\\s*\\n\\s*Do\\s+you\\s+want\\s+to)/;\nconst dropTimer', '(?=,\\s+to\\s+avoid)/;\nconst dropTimer'],
  ['2h 核对的倒数不看后面', 's', '\\s+session(?=\\n\\s*Do\\s+you\\s+want\\s+to)/', '\\s+session/'],
  ['2k 核对时空白压成一个', 's', "replace(PERM_TIMER, '')", "replace(PERM_TIMER, '').replace(/\\s+/g, ' ')"],
  ['2k 行首缩进不算', 's', "body.map((l) => l.replace(/^ /, ''))", 'body.map((l) => l.trim())'],
  ['2k 没带原文的拿屏幕上的顶', 's', "if (d.perm && dq === undefined) return { ok: false,", "if (d.perm && dq === undefined) dq = d.question; if (false) return { ok: false,"],
  ['2k 老版 Enter to confirm 不核', 's', '!/press\\s+enter/i.test(lines[hint]) && !/^▔/', '!enterHint && !/^▔/'],
  ['2k Codex 的框也核', 's', '!/press\\s+enter/i.test(lines[hint]) && !/^▔/', '!/^▔/'],
  ['2k 下面还有光标也当框', 's', 'if (below.some((l) => /^\\s*[❯›]/.test(l))) return null;', ''],
  ['2k 下面还有好几行也当框', 's', 'if (perm && below.length > 2) return null;', ''],
  ['2k 提示行 to 前面不限字数', 's', 't >= 1 && t <= 4 && w.length > t + 1', 'true'],
  ['2g 刚换过框照收', 's', 'Date.now() - p.since < 1500', 'false'],
  ['2i 光标行要有编号才算框', 's', '/^\\s*[❯›]/.test(l)), e = k < 0', '/^\\s*[❯›] ?\\d+\\. /.test(l)), e = k < 0'],
  ['2i 输入框也算框', 's', 'k < 0 || (k > 0 && /^─{20,}/.test(lines[k - 1])) ? -1', 'k < 0 ? -1'],
  ['2i 光标在第一行不算框', 's', 'e = k < 0 ||', 'e = k < 1 ||'],
  ['2e 分路不把 dq 交下去', 's', 'body.dq === undefined ? undefined : String(body.dq)', 'undefined'],
  ['B 分路不把 guard 交给 answerDialog', 's', 'idx, text, parse, guard, body.dq', 'idx, text, parse, false, body.dq'],
  ['2n do you want to 不锚行首', 's', '|(?:^|\\n)\\s*do\\s+you\\s+want', '|do\\s+you\\s+want'],
  ['2n 认权限框时看到上文去', 's', 'PERM_SIGN.test(lines.slice(from).join', 'PERM_SIGN.test(lines.slice(Math.max(0, a - 10)).join'],
  ['2n 命令里的空行不算', 's', '(perm ? !l || /^\\s/.test(l) || !BORDER.test(l)', '(perm ? l.trim() && (/^\\s/.test(l) || !BORDER.test(l))'],
  ['2n 命令里的横线不算', 's', '(perm ? !l || /^\\s/.test(l) || !BORDER.test(l)', '(perm ? !l || !BORDER.test(l)'],
  ['2n 最后一句前的空行也核', 's', ".replace(/\\n\\s*(?=Do\\s+you\\s+want\\s+to[^\\n]*(?:\\n[^\\n]+)*$)/i, '\\n')", ''],
  ['2n 权限框换成别的框也按', 's', 'if (!d.perm && dq !== undefined && claudePane(name) &&', 'if (false &&'],
  ['2n 挂着计划批准就不核', 's', 'claudePane(name) && PERM_SIGN.test(dq)', 'guard && PERM_SIGN.test(dq)'],
  ['2n 问句折行就对不上', 's', '[^\\n]*(?:\\n[^\\n]+)*$)/i', '[^\\n]*$)/i'],
  ['2n ▔ 的框也当权限框', 's', '!/^▔/.test(lines[from]) && ', ''],
  ['2n 看不见上沿就说没有框', 's', "return any === true ? { question: '', options, cursor: ci - a } : null; }", 'return null; }'],
  ['2n 原文不限长', 's', 'dq.length > 20000', 'false'],
  ['2n 非权限框核原文时不抹倒数', 's', 'dialogKey(dq) !== dialogKey(d.question)) return', 'dq !== d.question) return'],
  ['2n 倒数发到卡片上', 's', "Object.defineProperty(d, 'left', { value: ", 'Object.assign(d, { left: '],
  ['2n 只抹第一处倒数', 's', "new RegExp(PERM_LEFT, 'g')", 'PERM_LEFT'],
  ['2n 光标没动就补按', 's', 'if (d.cursor === was) {', 'if (false) {'],
  ['2h 别家的框也核原文', 's', 'if (d.perm && dialogKey(d.question) !== dialogKey(dq))', 'if (dq !== undefined && dialogKey(d.question) !== dialogKey(dq))'],
  ['2e 不核是不是同一个框', 's', 'if (d.perm && dialogKey(d.question) !== dialogKey(dq))', 'if (false)'],
  ['2g 读屏时不记换过框（接线）', 's', '    notePerm(s.tmux, dialog);\n', ''],
  ['2e 只剩几秒也按', 's', '<= 3) return', '<= -1) return'],
  ['2f 看不见上沿也给按钮', 's', "if (top < 0) return any === true ? { question: '', options, cursor: ci - a } : null;", 'if (top < 0) top = Math.max(0, a - 10);'],
  ['2f 命令里的横线当上沿', 's', 'PERM_TOP = /^─{20,}$/', 'PERM_TOP = /^\\s*─{20,}$/'],
  ['2b 问题不滤 ╌', 's', "const BORDER = /^[\\s─━═│┃╭╮╰╯┌┐└┘▔▁╌]+$/;", "const BORDER = /^[\\s─━═│┃╭╮╰╯┌┐└┘▔▁]+$/;"],
  ['2 pendingLaunches 不屏蔽', 's', 'askScreenOn(pane.name, screen) ? null : parseDialog(screen)', 'parseDialog(screen)'],
  ['A 计划批准也当 AskUserQuestion', 's', "return claudePane(name) && !(s && s.ask && s.ask.kind === 'plan');", 'return claudePane(name);'],
  ['A Antigravity / Codex 也当 AskUserQuestion', 's', "  if (Object.hasOwn(droids, name) || Object.hasOwn(agys, name) || Object.hasOwn(agents, name)) return false;", "  if (Object.hasOwn(droids, name)) return false;"],
  ['B answerDialog 锁里不再看是不是 AskUserQuestion', 's', "    if (guard && parseAskScreen(cap.out)) return { ok: false, error: ASK_WHY.changed, why: 'changed' };", ''],
  ['C refreshWaitScreens 回到只看 s.ask', 's', 'askScreenOn(s.tmux, cap.out) ? null : parseDialog(cap.out)', "s.ask && s.ask.kind === 'ask' && parseAskScreen(cap.out) ? null : parseDialog(cap.out)"],
  ['C 启动中卡失败不放开', 'u', "if (!r.ok) { if (pick) rowBusy(a, false);", 'if (!r.ok) {'],
  ['3 answerAsk 不核复制模式', 's', "    const md = await paneModeWhy(name); if (md) return md;   // ask", ''],
  ['3 answerDialog 不核复制模式', 's', "    const md = await paneModeWhy(name); if (md) return md;   // dialog", ''],
  ['3 answerAsk 不进锁', 's', 'paneLock(name, async () => {   // ask', '((n, f) => f())(name, async () => {   // ask'],
  ['3 answerDialog 不进锁', 's', 'paneLock(name, async () => {   // dialog', '((n, f) => f())(name, async () => {   // dialog'],
  ['2p 第二下点选照旧排队', 's', "  if (askBusy.has(name)) return { ok: false, error: ASK_WHY.busy, why: 'busy' };   // dialog", ''],
  ['2p 按完回车不等框消失就放锁', 's', 'for (let k = 0; k < 20; k++) {', 'for (let k = 0; k < 0; k++) {'],
  ['2p 框还在也说按上了', 's', "return d.perm ? { ok: false, error: ASK_WHY.stuck, why: 'stuck' } : { ok: true };", 'return { ok: true };'],
  ['2p 信任文件夹那种框没重画也算没按上', 's', "return d.perm ? { ok: false, error: ASK_WHY.stuck, why: 'stuck' } : { ok: true };", "return { ok: false, error: ASK_WHY.stuck, why: 'stuck' };"],
  ['2p 点完不放开', 's', '} finally { askBusy.delete(name); }   // dialog', '} finally { }   // dialog'],
  ['2p 所有窗口共用一个「正在按」', 's', ["  if (askBusy.has(name)) return { ok: false, error: ASK_WHY.busy, why: 'busy' };   // dialog", '  askBusy.add(name);   // dialog', '} finally { askBusy.delete(name); }   // dialog'], ["  if (askBusy.has('*')) return { ok: false, error: ASK_WHY.busy, why: 'busy' };   // dialog", "  askBusy.add('*');   // dialog", "} finally { askBusy.delete('*'); }   // dialog"]],
  ['2q stuck 以后照样再按', 's', "    if (st && st.key === dialogKey(d.question) && Date.now() < st.until) return { ok: false, error: ASK_WHY.stuck, why: 'stuck' };", ''],
  ['2q 不记回过 stuck', 's', 'const hold = () => { if (d.perm) askStuck.set(name, { key: dialogKey(d.question), until: Date.now() + 15000 }); };', 'const hold = () => {};'],
  ['2q stuck 以后一直不许按', 's', 'until: Date.now() + 15000 }', 'until: Infinity }'],
  ['2q stuck 只拦 5 秒', 's', 'until: Date.now() + 15000 }', 'until: Date.now() + 5000 }'],
  ['2q stuck 以后换了框也不许按', 's', 'if (st && st.key === dialogKey(d.question) && Date.now() < st.until)', 'if (st && Date.now() < st.until)'],
  ['2q 只等 12 次读屏', 's', 'for (let k = 0; k < 20; k++) {', 'for (let k = 0; k < 12; k++) {'],
  ['2q 等的时候比整段原文', 's', 'if (!n || dialogKey(n.question) !== dialogKey(d.question)) return { ok: true };', 'if (!n || n.question !== d.question) return { ok: true };'],
  ['2q 读不到屏幕当成框没了', 's', 'if (!c.ok) { if (++blind > 2) break; continue; }', 'if (!c.ok) return { ok: true };'],
  ['2q 读不到屏幕一直等', 's', 'if (!c.ok) { if (++blind > 2) break; continue; }', 'if (!c.ok) continue;'],
  ['2q 选择题那条路不看权限框正在按', 's', "async function answerAsk(name, idx, text, q) {\n  if (askBusy.has(name)) return { ok: false, error: ASK_WHY.busy, why: 'busy' };", 'async function answerAsk(name, idx, text, q) {'],
  ['2r 选择题 stuck 以后照样再按', 's', "    if (st && askBoxSame(st.key, key) && Date.now() < st.until) return { ok: false, error: ASK_WHY.stuck, why: 'stuck' };", ''],
  ['2r 选择题 stuck 以后换了题也不许按', 's', 'if (st && askBoxSame(st.key, key) && Date.now() < st.until)', 'if (st && Date.now() < st.until)'],
  ['2r 选择题 stuck 一直不许按', 's', 'askStuck.set(name, { key, until: Date.now() + 15000 })', 'askStuck.set(name, { key, until: Infinity })'],
  ['2r 选择题 stuck 只拦 5 秒', 's', 'askStuck.set(name, { key, until: Date.now() + 15000 })', 'askStuck.set(name, { key, until: Date.now() + 5000 })'],
  ['2r 换成下一题当成没按上', 's', 'if (!n || !askBoxSame(askBoxKey(n), key)) return { ok: true };', 'if (!n) return { ok: true };'],
  ['2r 窗口变宽窄就当成换了框', 's', 'if (!n || !askBoxSame(askBoxKey(n), key))', 'if (!n || askBoxKey(n) !== key)'],
  ['2s 刚换上的题不等', 's', 'if (seen && seen.swapped && Date.now() - seen.since < 1500)', 'if (false)'],
  ['2s 第一道题也要等', 's', 'if (seen && seen.swapped && Date.now()', 'if (seen && Date.now()'],
  ['2s 一直不收', 's', 'Date.now() - seen.since < 1500', 'true'],
  ['2s 同一道每拍重新算', 's', 'if (p && p.key === key) { p.at = now; return; }\n  askSeen', 'askSeen'],
  ['2s 有权限框时也记成选择题', 's', "s.status === 'waiting' && !s.dialog && s.ask", "s.status === 'waiting' && s.ask"],
  ['2s 没接上', 's', 'noteAsk(s); continue; }', 'continue; }'],
  ['2r 选择题读一次失败就放手', 's', "if (!c.ok) { if (++blind > 2) { hold(); return { ok: false, error: '这个会话已经不在了', why: 'gone' }; } continue; }", "if (!c.ok) return { ok: false, error: '这个会话已经不在了', why: 'gone' };"],
  ['2r 选择题读不到收手时不记', 's', 'if (++blind > 2) { hold(); return', 'if (++blind > 2) { return'],
  ['2r 选择题发键报失败不记', 's', "    if (!r.ok) { hold(); return { ok: false, error: r.err }; }   // 报失败不等于没发出去\n", "    if (!r.ok) return { ok: false, error: r.err };\n"],
  ['2r 权限框发回车报失败不记', 's', "      if (!r.ok) { hold(); return { ok: false, error: r.err }; }", "      if (!r.ok) return { ok: false, error: r.err };"],
  ['3 复制模式读不出也放行', 's', "if (!rows.length || rows.some((l) => l !== 'P 0'))", "if (rows.some((l) => l === 'P 1'))"],
  ['5 只禁用点的那一个', 'u', "for (const x of row.querySelectorAll('button')) x.disabled = on;", 'b.disabled = on;'],
  ['5 没有兜底放开', 'u', 'if (on) setTimeout(() => { if (b.isConnected) rowBusy(b, false); }, 15000);', ''],
  ['5 兜底不看还在不在', 'u', 'if (b.isConnected) rowBusy(b, false);', 'rowBusy(b, false);'],
  ['5 ask 按钮失败不放开', 'u', "if (!r.ok) { rowBusy(ak, false);", 'if (!r.ok) {'],
];

if (process.argv.includes('--mutants')) {
  let bad = 0;
  for (const [name, which, from, to] of MUTANTS) {
    const src = which === 's' ? SRV : UI;
    const froms = [].concat(from), tos = [].concat(to);
    if (!froms.every((f) => src.includes(f))) { console.log('MISSING 原文找不到：' + name); bad++; continue; }
    let m = src; froms.forEach((f, k) => { m = m.replace(f, tos[k]); });
    let r; try { r = await suite(which === 's' ? m : SRV, which === 'u' ? m : UI, () => {}); } catch (e) { r = { pass: 0, fail: 1 }; }
    console.log((r.fail ? 'red  ' : 'ALIVE') + ' ' + name + '（' + r.fail + ' 条红）');
    if (!r.fail) bad++;
  }
  console.log(bad ? `\n${bad} 个改坏版没被抓到或原文找不到` : `\n全部 ${MUTANTS.length} 个改坏版都让测试变红`);
  process.exit(bad ? 1 : 0);
}
const { pass, fail } = await suite(SRV, UI, console.log);
console.log(`\n${pass} ok, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
