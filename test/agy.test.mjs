/**
 * [INPUT]: 依赖 ../agy.mjs（Antigravity 接入的纯规则 + 状态栏取数命令 node agy.mjs tap <文件>）；依赖 /bin/sh。不碰真的 agy，不起服务。
 * [OUTPUT]: 逐项打印 ok / FAIL；退出码 0 = 全过。
 * [POS]: test/ 的 Antigravity 规则专测（11/27 起）。服务端到端（假 agy 开窗口、忙闲、交付、接回、只认他本人）在 state.test.mjs 的 [7d-3] 和 [8]。
 *        每条规则都有「该拦的」和「该过的」两种已知答案；tap 命令真用 sh -c 跑，路径里带空格（线上数据目录是 Application Support）。
 * [PROTOCOL]: 改了 agy.mjs 的规则要同步改这里；加断言前先在旧代码上跑出红。
 */
// 用法：node test/agy.test.mjs
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as A from '../agy.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const ok = (cond, name, info) => { let v; try { v = typeof cond === 'function' ? cond() : cond; } catch (e) { v = false; info = 'threw: ' + e.message; }
  if (v) { pass++; console.log('ok   ' + name); } else { fail++; console.log('FAIL ' + name + (info !== undefined ? '  ← ' + (typeof info === 'string' ? info : JSON.stringify(info)) : '')); } };

// 照 11/27 本机 agy 1.5.18 状态栏真给的那份 JSON 的栏位（值换成假的；email 是假的）
const RAW = { agent_state: 'working', conversation_id: '7f1c2a9e-1111-4222-8333-944455556666', session_id: 'sess-1', transcript_path: '/Users/Shared/x/.gemini/antigravity/brain/7f1c2a9e-1111-4222-8333-944455556666/.system_generated/logs/transcript.jsonl',
  cwd: '/Users/Shared/x/Projects/demo', workspace: '/Users/Shared/x/Projects/demo', model: { id: 'Gemini 4 Neon (High)', display_name: 'Gemini 4 Neon (High)', effort: 'high' }, context_window: { used_percentage: 12.6 },
  quota: { 'gemini-5h': { remaining_fraction: 0.83, reset_time: '2026-11-27T23:00:00Z', reset_in_seconds: 3600 }, 'gemini-weekly': { remaining_fraction: 0.5 }, 'bad key!': { remaining_fraction: 1 } },
  plan_tier: 'Google AI Pro', cycle_mode: 'auto', task_count: 2, pending_input_count: 1, tool_confirmation_pending: false, email: 'someone@example.com', version: '1.5.18', product: 'agy', sandbox: false, terminal_width: 160 };

console.log('\n[A] slimTap：只留要的栏，邮箱不要');
const T = A.slimTap(RAW, 1000);
ok(T && T.state === 'working' && T.cid === RAW.conversation_id && T.transcript === RAW.transcript_path && T.modelName === 'Gemini 4 Neon (High)' && T.ctx === 12.6 && T.queued === 1 && T.tasks === 2 && T.at === 1000, '认得的栏都在', T);
ok(!JSON.stringify(T).includes('someone@example.com') && !('email' in T), '邮箱不进 tap 文件', T);
ok(T.quota['gemini-5h'].left === 0.83 && T.quota['gemini-weekly'].left === 0.5 && !('bad key!' in T.quota), '额度：名字写法不对的那一栏丢掉', T.quota);
ok(A.slimTap({ ...RAW, conversation_id: '' }, 1).cid === null, '会话号为空（还没说第一句）= null', A.slimTap({ ...RAW, conversation_id: '' }, 1).cid);
ok(A.slimTap(null) === null && A.slimTap([1]) === null && A.slimTap('x') === null, '不是对象 = null');

console.log('\n[B] agyStatus：tap → 卡片状态');
const S = (o) => A.agyStatus({ at: 1, ...o });
ok(A.agyStatus(null) === null && A.agyStatus({}) === null, '没有 tap / 没有状态 = null（不上墙）');
ok(S({ state: 'working' }).status === 'busy' && S({ state: 'tool_use' }).status === 'busy' && S({ state: 'reviewing' }).status === 'busy', 'working / tool_use / reviewing = 在忙');
ok(S({ state: 'idle' }).status === 'idle' && S({ state: 'idle' }).busy === false && S({ state: 'initializing' }).status === 'idle' && S({ state: 'authenticating' }).status === 'idle', 'idle / initializing / authenticating = 闲着');
ok(S({ state: 'error' }).status === 'idle' && S({ state: 'error' }).halt && S({ state: 'error' }).halt.kind === 'error', 'error = 闲着带报错');
ok(S({ state: 'working', confirm: true }).status === 'waiting' && S({ state: 'idle', confirm: true }).status === 'waiting', '工具在等他点允许 = waiting（不管 agent_state）');
ok(S({ state: 'something-new' }).status === 'idle' && S({ state: 'something-new' }).halt === null, '没见过的状态名：当闲着、不报错');

console.log('\n[C] agyReject：只认他本人；不接的参数报错');
ok(/只能由他本人/.test(A.agyReject({}, false)), '不是他本人（没 Origin、不是手机）：拒');
ok(A.agyReject({}, true) === '', '他本人、什么都没带：过');
ok(A.agyReject({ model: '', effort: '', account: '', codeMode: false }, true) === '', '界面带的空值（""、false）不算带了');
for (const [k, v, re] of [['tier', 'light', /档位/], ['effort', 'high', /强度/], ['account', 'good', /账号/], ['brief', {}, /派活单/], ['auto', 'low', /auto/], ['codeMode', true, /Code Mode/]])
  ok(new RegExp(re).test(A.agyReject({ [k]: v }, true)), k + ' 给了就报错', A.agyReject({ [k]: v }, true));
ok(/写法不对/.test(A.agyReject({ model: 'a b' }, true)) && /写法不对/.test(A.agyReject({ model: 5 }, true)), '模型名写法不对：拒');
ok(/写法不对/.test(A.agyReject({ model: '-x' }, true)) && /写法不对/.test(A.agyReject({ model: '--settings' }, true)) && A.agyReject({ model: 'gemini-4.1-pro_x' }, true) === '', '模型名 - 开头（会被 agy 当成旗子）：拒；字母数字开头、带 . - _ 的过');
ok(/没有这个模型/.test(A.agyReject({ model: 'gpt-9' }, true, ['gemini-4-neon-high'])) && A.agyReject({ model: 'gemini-4-neon-high' }, true, ['gemini-4-neon-high']) === '', '有模型表：表里的过，表外的拒');
ok(A.agyReject({ model: 'gemini-4-neon-high' }, true, null) === '', '还没取到模型表：写法对就过（交给 agy 自己认）');
ok(/只能由他本人/.test(A.agyReject({ tier: 'light' }, false)), '不是他本人又带了档位：先报「只认他本人」');

console.log('\n[D] agyArgs / agySettings / shq');
ok(JSON.stringify(A.agyArgs({ bin: '/b/agy', settings: '/d/s.json' })) === JSON.stringify(['/b/agy', '--settings', '/d/s.json']), '空会话：只有 --settings');
ok(JSON.stringify(A.agyArgs({ bin: 'agy', model: 'm1', settings: 's', text: '做个事' })) === JSON.stringify(['agy', '--model', 'm1', '--settings', 's', '-i', '做个事']), '新任务：--model、--settings、-i <任务>');
ok(JSON.stringify(A.agyArgs({ bin: 'agy', settings: 's', cid: 'c-12345678' })) === JSON.stringify(['agy', '--conversation', 'c-12345678', '--settings', 's']), '接回：--conversation <会话号>');
ok(JSON.stringify(A.agyArgs({ bin: 'agy', model: 'm1', settings: 's', text: '做个事', skip: true })) === JSON.stringify(['agy', '--model', 'm1', '--settings', 's', '--dangerously-skip-permissions', '-i', '做个事']), '自动开的新任务（antigravityAuto）：--settings 后面加 --dangerously-skip-permissions，再 -i <任务>');
ok(JSON.stringify(A.agyArgs({ bin: 'agy', settings: 's', cid: 'c-12345678', skip: true })) === JSON.stringify(['agy', '--conversation', 'c-12345678', '--settings', 's', '--dangerously-skip-permissions']), '自动接回：同样加 --dangerously-skip-permissions');
ok(!A.agyArgs({ bin: 'agy', settings: 's', text: 't', skip: false }).includes('--dangerously-skip-permissions'), 'skip 是 false：不加');
const tricky = "/x/Application Support/it's $HOME `id`.json";
const echo = spawnSync('/bin/sh', ['-c', 'printf %s ' + A.shq(tricky)], { encoding: 'utf8' });
ok(echo.stdout === tricky, 'shq：空格、单引号、$、反引号经 sh -c 原样回来', echo.stdout);

// 信任屏：11/29 真 agy 1.5.20 在新文件夹里截下来的整屏（带了 --dangerously-skip-permissions 也弹）
const TRUST_REAL = 'Accessing workspace:\n/Users/Shared/x/Projects/trial\nDo you trust the contents of this project?\nAntigravity CLI requires permission to read, edit, and execute files here.\n> Yes, I trust this folder\n  No, exit\n  ↑/↓ Navigate · enter Confirm\n                                                   auto · Gemini 3.8 Flash · low\n';
ok(A.agyTrustScreen(TRUST_REAL) === true, '信任屏：真机那一屏认得出（光标在 Yes 上）');
ok(A.agyTrustScreen(TRUST_REAL.replace('> Yes', '  Yes').replace('  No, exit', '> No, exit')) === false, '信任屏：光标挪到「No, exit」上就不算（按回车会退出）');
ok(A.agyTrustScreen('> 做个事\n● Ran (ls)\n? for shortcuts\n') === false && A.agyTrustScreen('Do you trust the contents of this project?\n') === false && A.agyTrustScreen(null) === false, '信任屏：输入框、只有半句、空屏都不算');
// 屏幕上方残留旧的信任屏、下面已经是别的框：只认最后一个框，否则回车会落在别的框上
const TRUST_OLD = 'Do you trust the contents of this project?\nAntigravity CLI requires permission to read, edit, and execute files here.\n> Yes, I trust this folder\n  No, exit\n';
ok(A.agyTrustScreen(TRUST_OLD + '\nAllow this command?\n> Allow once\n  Deny\nenter Confirm\n') === false, '信任屏：旧信任文字 + 下面是权限框（Allow once / Deny）→ 不算');
ok(A.agyTrustScreen(TRUST_OLD + '  ↑/↓ Navigate · enter Confirm\n\n> 帮小王把测试跑一遍\n? for shortcuts\n') === false, '信任屏：旧信任文字 + 下面是输入框（打了字、? for shortcuts）→ 不算');
ok(A.agyTrustScreen(TRUST_REAL + '\n' + TRUST_REAL.replace('> Yes', '  Yes').replace('  No, exit', '> No, exit')) === false, '信任屏：两个信任框，最后一个光标在 No 上 → 不算（看的是最后那个）');
ok(A.agyTrustScreen(TRUST_REAL.replace('> Yes', '  Yes').replace('  No, exit', '> No, exit') + '\n' + TRUST_REAL) === true, '信任屏：两个信任框，最后一个光标在 Yes 上 → 算');
ok(A.agyTrustScreen('│ Do you trust the contents of this project?\n│ > Yes, I trust this folder\n│   No, exit\n│   ↑/↓ Navigate · enter Confirm\n╰──────────────╯\n\n\n') === true, '信任屏：干净的一屏（带边框、底下空行），光标在 Yes 上 → 算');
ok(A.agyTrustScreen(TRUST_REAL.replace('  No, exit\n', '  No, exit\n  Allow once\n')) === false, '信任屏：No 行和提示之间多出别的字 → 不算');
ok(A.agyTrustScreen(TRUST_REAL.replace('  ↑/↓ Navigate · enter Confirm\n', '')) === false, '信任屏：没有「Navigate · enter Confirm」提示（框没画完整）→ 不算');
ok(A.agyTrustScreen(TRUST_REAL.replace('  No, exit\n', '> No, exit\n')) === false, '信任屏：Yes、No 两行都带 > → 不算');
ok(A.agyTrustScreen(TRUST_REAL + '> 帮小王把测试跑一遍\n') === false, '信任屏：状态栏下面还有输入框里的字 → 不算');
const set = A.agySettings('/n/node', '/p/agy.mjs', '/d d/ccb-1.tap.json');
ok(set.statusLine && set.statusLine.type === 'command' && set.statusLine.command === "'/n/node' '/p/agy.mjs' 'tap' '/d d/ccb-1.tap.json'", '设置文件：只挂一个 statusLine 命令', set);

console.log('\n[E] parseAgyModels');
const M = A.parseAgyModels('gemini-4-neon-high\tGemini 4 Neon (High)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\n\nnot a model line\ngemini-4-neon-high\tdup\n');
ok(M && JSON.stringify(M.ids) === JSON.stringify(['gemini-4-neon-high', 'claude-opus-5-5-high']) && M.labels['gemini-4-neon-high'] === 'Gemini 4 Neon (High)', '一行一个 id<Tab>名字；重复的、认不出的跳过', M);
ok(A.parseAgyModels('') === null && A.parseAgyModels('Error: not logged in') === null && A.parseAgyModels(null) === null, '一行都没认出 = null（当没取到）');
const M2 = A.parseAgyModels('--help\tHelp\n-x\tX\ngemini-4-neon-high\tGemini 4 Neon (High)\n');
ok(M2 && JSON.stringify(M2.ids) === '["gemini-4-neon-high"]', 'agy models 里 - 开头的行不当模型', M2);

console.log('\n[E2] groupAgyModels：先选模型，再选强度');
const REAL = A.parseAgyModels([
  'gemini-4-neon-high\tGemini 4 Neon (High)',
  'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)',
  'gemini-4-neon-medium\tGemini 4 Neon (Medium)',
  'gemini-4-neon-low\tGemini 4 Neon (Low)',
  'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
  'gemini-4-carbon-high\tGemini 4 Carbon (High)',
  'gemini-4-carbon-low\tGemini 4 Carbon (Low)',
  'gemini-pro-orchestrator-neon\tOrchestrator (Neon)',
  'gemini-pro-orchestrator\tOrchestrator (Carbon)',
  'claude-opus-5-5-low\tClaude Opus 5.5 (Low)',
  'claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)',
  'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
  'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)',
].join('\n'));
const G = A.groupAgyModels(REAL.ids, REAL.labels);
const byG = (id) => G.find((x) => x.id === id);
ok(G.map((x) => x.label).join('|') === 'Gemini 4 Neon|Gemini 4 Carbon|Orchestrator (Neon)|Orchestrator (Carbon)|Claude Opus 5.5|GPT-OSS 120B', '按基础模型归组、保留顺序；括号里不是强度词的（Orchestrator）不拆', G.map((x) => x.label));
ok(JSON.stringify(byG('gemini-4-neon').efforts) === '["low","medium","high","xhigh"]' && byG('gemini-4-neon').defaultEffort === 'high' && byG('gemini-4-neon').byEffort.xhigh === 'gemini-4-neon-xhigh', 'Gemini 4 Neon：强度按 low → xhigh 排，默认沿用 agy 排第一的 high，映射回真实 id', byG('gemini-4-neon'));
ok(JSON.stringify(byG('gemini-4-carbon').efforts) === '["low","medium","high"]' && byG('gemini-4-carbon').defaultEffort === 'medium', 'Gemini 4 Carbon：默认沿用 agy 排第一的 medium', byG('gemini-4-carbon'));
ok(byG('gemini-pro-orchestrator-neon').efforts.length === 0 && byG('gemini-pro-orchestrator-neon').directId === 'gemini-pro-orchestrator-neon' && byG('gemini-pro-orchestrator').directId === 'gemini-pro-orchestrator', 'Orchestrator：没有强度可选，directId 是原 id', byG('gemini-pro-orchestrator-neon'));
ok(JSON.stringify(byG('claude-opus-5-5').efforts) === '["low","medium","high"]' && byG('claude-opus-5-5').defaultEffort === 'high', 'Claude Opus 5.5：纯升序列表默认优先 high（不落到 low）', byG('claude-opus-5-5'));
ok(JSON.stringify(byG('gpt-oss-120b').efforts) === '["medium"]' && byG('gpt-oss-120b').defaultEffort === 'medium' && byG('gpt-oss-120b').byEffort.medium === 'gpt-oss-120b-medium', '单强度模型：归出 medium 并映射回原 id', byG('gpt-oss-120b'));
ok(A.groupAgyModels([]).length === 0 && A.groupAgyModels(null).length === 0, '空输入 = 空数组');
const GNoLbl = A.groupAgyModels(['gemini-4-neon-high', 'gemini-4-neon-low']);
ok(GNoLbl.length === 1 && GNoLbl[0].id === 'gemini-4-neon' && JSON.stringify(GNoLbl[0].efforts) === '["low","high"]', '没有 labels 时按 id 后缀兜底归组', GNoLbl);

console.log('\n[F] agyUserText / agyText / agyTs');
ok(A.agyUserText('<USER_REQUEST>\n帮我看看\n</USER_REQUEST>\n<ADDITIONAL_METADATA>cursor…</ADDITIONAL_METADATA>') === '帮我看看', '只取 <USER_REQUEST> 里面');
ok(A.agyUserText('  直接的话  ') === '直接的话' && A.agyUserText([{ text: 'a' }, 'b']) === 'a\nb' && A.agyUserText(null) === '', '没有标签原样；数组拼起来；别的 = 空');
ok(A.agyTs('2026-11-27T10:00:00Z') === '2026-11-27T10:00:00Z' && A.agyTs(1795553457508) === new Date(1795553457508).toISOString() && A.agyTs(1795553457) === new Date(1795553457000).toISOString(), '时间：ISO 原样、毫秒、秒');
ok(A.agyTs('不是时间') === null && A.agyTs(-1) === null && A.agyTs(undefined) === null, '认不出的时间 = null');
ok(A.agyTs(1795553457508000) === new Date(1795553457508).toISOString() && A.agyTs(1795553457508000000) === new Date(1795553457508).toISOString(), '时间：微秒、纳秒按量级换成毫秒');
let tsErr = null, tsOdd = null; try { tsOdd = [A.agyTs(1e300), A.agyTs(NaN), A.agyTs(Infinity), A.agyTs(0)]; } catch (e) { tsErr = e.message; }
ok(!tsErr && tsOdd.every((x) => x === null), '超出 Date 范围的数字、NaN、Infinity、0 = null，不抛 RangeError', tsErr || tsOdd);

console.log('\n[G] transcriptCandidates');
const CID = RAW.conversation_id;
const C = A.transcriptCandidates('/Users/Shared/x', CID, RAW.transcript_path);   // tap 给的路径在 /Users/Shared/x/.gemini 下：主目录要对上（FIX-1 #7）
ok(C[0] === RAW.transcript_path && C.includes('/Users/Shared/x/.gemini/antigravity-cli/brain/' + CID + '/.system_generated/logs/transcript.jsonl') && C.includes('/Users/Shared/x/.gemini/antigravity/brain/' + CID + '/.system_generated/logs/transcript.jsonl'), 'tap 给的路径优先，再拼两种目录写法', C);
ok(A.transcriptCandidates('/h', '', '/h/.gemini/antigravity/brain/.system_generated/logs/transcript.jsonl').length === 0, '没有会话号：一个都不认（tap 那时给的是拼漏了的路径）');
ok(!A.transcriptCandidates('/h', CID, '/h/.gemini/antigravity/brain/OTHER/x.jsonl').includes('/h/.gemini/antigravity/brain/OTHER/x.jsonl'), 'tap 的路径里没有这个会话号：不认');
ok(!A.transcriptCandidates('/h', CID, '/h/' + CID + '/../../etc/x.jsonl').some((x) => x.includes('..')) && A.transcriptCandidates('/h', '../x', null).length === 0, '带 .. 的路径、写法不对的会话号：不认');
ok(!A.transcriptCandidates('/h', CID, '/tmp/' + CID + '/transcript.jsonl').includes('/tmp/' + CID + '/transcript.jsonl') && !A.transcriptCandidates('/h', CID, '/h/.geminix/' + CID + '/t.jsonl').some((x) => x.startsWith('/h/.geminix')), 'tap 给的路径不在 ~/.gemini/ 下（带着会话号也不行）：不认，只用自己拼的');

console.log('\n[H] tap 命令（sh -c 真跑，路径带空格）');
const TD = fs.mkdtempSync(path.join(os.tmpdir(), 'agy tap '));
const tf = path.join(TD, 'sub dir', 'ccb-abc.tap.json');
const cmd = A.agySettings(process.execPath, path.join(HERE, '..', 'agy.mjs'), tf).statusLine.command;
const r1 = spawnSync('/bin/sh', ['-c', cmd], { input: JSON.stringify(RAW), encoding: 'utf8' });
let got = null; try { got = JSON.parse(fs.readFileSync(tf, 'utf8')); } catch {}
ok(r1.status === 0 && got && got.state === 'working' && got.cid === CID, '写出 tap 文件（目录不在就建）', { rc: r1.status, err: r1.stderr, got });
ok(got && !fs.readFileSync(tf, 'utf8').includes('someone@example.com'), 'tap 文件里没有邮箱');
ok(/Gemini 4 Neon \(High\)/.test(r1.stdout) && /5h 剩 83%/.test(r1.stdout) && /周剩 50%/.test(r1.stdout), '打印一行状态给 agy 显示', r1.stdout);
ok(fs.readdirSync(path.dirname(tf)).every((f) => !f.endsWith('.tmp')), '没留下临时文件', fs.readdirSync(path.dirname(tf)));
const before = fs.readFileSync(tf, 'utf8');
const r2 = spawnSync('/bin/sh', ['-c', cmd], { input: 'not json', encoding: 'utf8' });
ok(r2.status === 0 && r2.stdout === '' && fs.readFileSync(tf, 'utf8') === before, '坏输入：退出 0、什么都不打印、上一份 tap 不动', { rc: r2.status, out: r2.stdout });
const r3 = spawnSync(process.execPath, [path.join(HERE, '..', 'agy.mjs'), 'tap', path.join(TD, 'x.json')], { input: JSON.stringify(RAW), encoding: 'utf8' });
ok(r3.status === 0 && fs.existsSync(path.join(TD, 'x.json')), '直接用 node 跑也一样', r3.stderr);
const r4 = spawnSync(process.execPath, ['-e', "import('" + path.join(HERE, '..', 'agy.mjs') + "').then(() => console.log('imported'))", 'tap', path.join(TD, 'y.json')], { input: JSON.stringify(RAW), encoding: 'utf8' });
ok(r4.stdout.trim() === 'imported' && !fs.existsSync(path.join(TD, 'y.json')), '被别的模块 import 时不当成 tap 命令跑（server.mjs import 它）', r4.stdout + r4.stderr);
fs.rmSync(TD, { recursive: true, force: true });

console.log('\n[I] Droid / Antigravity 窗口的登记什么时候删（paneBeat：每台套接字各看各的）');
const safe = (fn) => { try { return fn(); } catch (e) { return { threw: e.message }; } };   // 改之前 agy.mjs 里没有这些函数：记成 FAIL，不让整份测试停在这里
const PR = 120000, STEP = 4000, T0 = Date.parse('2026-01-02T03:00:00Z'), MIN30 = 30 * 60000;
const NAME = 'ccb-a1b2c3', HOME = '/t/tmux/ccb-a1b2c3.sock', SHARED = '/t/tmux.sock', PID = 4242, PID2 = 4343;
// 一拍的写法：home = 目标那台套接字这一拍怎样（in 列表里有它 / out 列表里没有它 / renamed 列表里只有改了名的它 / gone 套接字文件不在 /
//   timeout 超时或别的报错 / noserver 文件在、no server running / unlisted 读套接字目录出错、这台没枚举到）；
//   other = 无关的老 tmux.sock（ok / timeout）；pid = 目标窗格进程这一拍死活；panePid = 列表里它的 pid；restart = 这一拍之前服务重启过；
//   scan = 改前的墙这一拍有没有扫到（审查 B1：扫描都落在列表恢复之后）
const paneOf = (b, prev) => b.home === 'in' ? { pid: b.panePid ?? PID } : b.home === 'timeout' ? prev : b.home === 'noserver' ? (prev && b.pid === 'alive' ? prev : null) : null;   // refreshPanes 的窗格列表（这次不改）：超时沿用上一拍，no server running 只留活 pid
// 改前 droidSessions / agySessions 里那一句：这一拍窗格列表里没有它，且 panesAt > a.at + 6000（opening 60000）就当场删
function oldRun(beats, reg) {
  let prev = null; const wall = [];
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i]; if (b.restart) prev = null;
    const pane = paneOf(b, prev); prev = pane; wall.push(!!pane);
    if (!pane && b.scan !== false && b.t > reg.at + reg.grace) return { drop: i, wall };
  }
  return { drop: -1, wall };
}
// 第一版（没上线）：全局 sure + paneMiss。只用来证明 B1 的调度这里抓得到
function v1Run(beats, reg) {
  let prev = null, rec = null;
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i]; if (b.restart) { prev = null; rec = null; }
    const pane = paneOf(b, prev); prev = pane;
    const sure = b.home !== 'timeout' && b.other !== 'timeout';
    if (!sure) continue;
    if (pane) { rec = null; continue; }
    rec = rec ? { first: rec.first, n: rec.n + 1 } : { first: b.t, n: 1 };
    if (rec.n >= 3 && b.t - rec.first >= PR && b.t - (Number(reg.at) || 0) > reg.grace) return i;
  }
  return -1;
}
// 改后：refreshPanes 每拍把每台套接字的观察交给 paneBeat（窗格列表本身照旧）
function newRun(beats, reg0) {
  const reg = { ...reg0 }, fixed = safe(() => A.fixRegAt({ [NAME]: reg }, beats[0].t));
  let st = {}, prev = null, offAt = -1; const wall = [];
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i]; if (b.restart) { st = {}; prev = null; }
    const pane = paneOf(b, prev); prev = pane;
    const socks = { [SHARED]: b.other === 'timeout' ? { unsure: true } : { ok: true, panes: [{ name: 'ccb-other', pid: 77 }] } };
    socks[HOME] = b.home === 'in' ? { ok: true, panes: [{ name: NAME, pid: b.panePid ?? PID }] } : b.home === 'out' ? { ok: true, panes: [] } : b.home === 'renamed' ? { ok: true, panes: [{ name: 'ccb-renamed', pid: b.panePid ?? PID }] } : b.home === 'gone' ? { gone: true } : { unsure: true };
    const dead = b.pid === 'dead' ? [b.deadPid ?? PID] : [];
    const r = safe(() => A.paneBeat(st, { regs: { [NAME]: { at: reg.at, grace: reg.grace, home: HOME } }, socks, dead, now: b.t, pruneMs: PR }));
    if (!r || r.threw) return { drop: -2, wall, offAt, err: r && r.threw, fixed };
    st = r.state; const off = r.off.includes(NAME);
    if (off && offAt < 0) offAt = i;
    wall.push(!!pane && !off);
    if (r.drop.some((d) => d.name === NAME)) return { drop: i, wall, offAt, fixed, at: reg.at };
  }
  return { drop: -1, wall, offAt, fixed, at: reg.at };
}
const N = 470;   // 470 拍 × 4 秒 ≈ 31 分钟
const seq = (f, n = N) => Array.from({ length: n }, (_, i) => ({ t: T0 + i * STEP, other: 'ok', pid: 'alive', ...f(i) }));
const IN = { home: 'in', pid: 'alive' };
const B1 = seq((i) => (i === 0 || i === 15 || i === 30 ? { home: 'out', scan: false } : { home: 'in', other: 'timeout' }));   // 审查 B1：0 / 60 / 120 秒各漏一拍（那一拍别的套接字都好），其余拍目标在、别的套接字失败
const CASES = [
  // [名字, 拍, 真关了从第几拍起（null = 窗口一直活着 / 只是改名）, 改后该不该删]
  ['真关了', seq((i) => (i < 5 ? IN : { home: 'out', pid: 'dead' })), 5, true],
  ['窗格还在', seq(() => IN), null, false],
  ['目标套接字一直超时 · pid 死', seq((i) => (i < 5 ? IN : { home: 'timeout', pid: 'dead' })), 5, true],
  ['目标套接字一直超时 · pid 活', seq((i) => (i < 5 ? IN : { home: 'timeout' })), null, false],
  ['目标套接字一直超时 · pid 未知（重启后从没见过它）', seq((i) => ({ home: 'timeout', pid: 'dead', restart: i === 0 })), 0, false],
  ['无关套接字一直不确定 · 目标确定不在', seq((i) => (i < 5 ? { ...IN, other: 'timeout' } : { home: 'out', pid: 'dead', other: 'timeout' })), 5, true],
  ['B1 调度：漏拍夹在别的套接字失败的拍之间', B1, null, false],
  ['漏一拍又回来', seq((i) => (i === 5 ? { home: 'out' } : IN)), null, false],
  ['服务重启（关了 60 秒后重启）', seq((i) => (i < 5 ? IN : { home: 'out', pid: 'dead', restart: i === 20 })), 5, true],
  ['服务重启 · 目标套接字头几拍超时（窗口活着）', seq((i) => (i < 10 ? { home: 'timeout', restart: i === 0 } : IN)), null, false],
  ['正在打开：套接字还没建出来，三拍后出现', seq((i) => (i < 3 ? { home: 'gone' } : IN)), null, false],
  ['窗格改名', seq((i) => (i < 5 ? IN : { home: 'renamed' })), 5, true],
  ['同名重开（关了 20 秒又开，之后再关）', seq((i) => (i < 5 ? IN : i < 10 ? { home: 'out', pid: 'dead' } : i < 15 ? { home: 'in', panePid: PID2 } : { home: 'out', pid: 'dead', deadPid: PID2 })), 15, true],
  ['同名反复重开（每 84 秒出现一拍）', seq((i) => (i % 21 === 20 ? { home: 'in', panePid: PID2 } : { home: 'out', pid: 'dead' })), null, false],
  ['套接字文件消失 · pid 活', seq((i) => (i < 5 ? IN : { home: 'gone' })), 5, true],
  ['套接字文件消失 · pid 死', seq((i) => (i < 5 ? IN : { home: 'gone', pid: 'dead' })), 5, true],
  ['读套接字目录出错（这台没枚举到）· 窗口活着', seq((i) => (i < 5 || i > 40 ? IN : { home: 'unlisted' })), null, false],
  ['死套接字 no server running · pid 活', seq((i) => (i < 5 ? IN : { home: 'noserver' })), null, false],
  ['死套接字 no server running · pid 死', seq((i) => (i < 5 ? IN : { home: 'noserver', pid: 'dead' })), 5, true],
  ['枚举卡住（每拍到截止都没回）· pid 活', seq((i) => (i < 5 ? IN : { home: 'timeout' })), null, false],
];
const AT_CASES = [['at 是数字字符串', String(T0 - 600000)], ['at 缺失', undefined], ['at 是 NaN', NaN], ['at 是 null（JSON 里的 NaN）', null]];
const KINDS = [['Droid', (at) => ({ at, grace: 6000 })], ['Antigravity', (at) => ({ at, grace: 6000 })], ['Antigravity opening', (at) => ({ at, grace: 60000 })]];
// 例外（改后删、改前不删）只许这几条，名字点出来：at 迁移（要求第 4 条）和目标套接字一直超时、pid 已死（审查 C1：pid ESRCH，不是活窗口）
const EXCEPT = new Set([...['at 是数字字符串', 'at 缺失', 'at 是 NaN'].flatMap((n) => KINDS.map(([k]) => k + ' · ' + n)), ...KINDS.map(([k]) => k + ' · 目标套接字一直超时 · pid 死')]);
const runs = [];
for (const [kind, mk] of KINDS) {
  const baseAt = kind === 'Antigravity opening' ? T0 : T0 - 600000;   // opening：刚写下占位；其余开了 10 分钟
  for (const [name, beats, closeAt, shouldDrop] of CASES) runs.push({ id: kind + ' · ' + name, kind, beats, closeAt, shouldDrop, old: oldRun(beats, mk(baseAt)), now: newRun(beats, mk(baseAt)) });
  const closed = seq((i) => (i < 5 ? IN : { home: 'out', pid: 'dead' }));
  for (const [name, at] of AT_CASES) runs.push({ id: kind + ' · ' + name, kind, beats: closed, closeAt: 5, shouldDrop: true, atCase: true, old: oldRun(closed, mk(at)), now: newRun(closed, mk(at)) });
}
const tOf = (r, i) => (i >= 0 ? (r.beats[i].t - T0) / 1000 + ' 秒' : '不删');
for (const r of runs) {
  const nd = r.now.drop;
  if (nd === -2) { ok(false, r.id + '：paneBeat 能跑', r.now.err); continue; }
  if (!r.shouldDrop) ok(nd === -1, r.id + '：登记不删', { new: tOf(r, nd) });
  else {
    const outs = r.beats.slice(0, nd + 1).filter((b, i) => i >= r.closeAt).length;
    ok(() => nd >= 0 && r.beats[nd].t - r.beats[r.closeAt].t >= PR && outs >= 3, r.id + '：照规则删（第一次确定不在起满 3 拍、过 PRUNE_MS）', { new: tOf(r, nd) });
  }
  if (r.closeAt !== null) {
    const lastOn = r.now.wall.lastIndexOf(true);
    ok(() => lastOn < Math.max(r.closeAt, 0) || r.beats[lastOn].t - r.beats[r.closeAt].t <= MIN30, r.id + '：真关了以后墙上最多挂 30 分钟（这里是第一次确定不在就下墙）', { lastOn, closeAt: r.closeAt });
  }
}
ok(() => runs.filter((r) => r.closeAt !== null && r.shouldDrop && !r.id.includes('pid 未知')).every((r) => r.now.offAt >= 0 && r.now.offAt <= r.closeAt && r.now.wall.slice(r.closeAt).every((w) => !w)), '真关了的：第一次确定不在那一拍就下墙，之后不再上墙', runs.filter((r) => r.closeAt !== null && r.shouldDrop && !(r.now.offAt >= 0 && r.now.offAt <= r.closeAt && r.now.wall.slice(r.closeAt).every((w) => !w))).map((r) => r.id));
ok(() => runs.filter((r) => r.id.endsWith('pid 活') || r.id.endsWith('窗格还在') || r.id.endsWith('窗口活着')).every((r) => r.old.wall.every((w, i) => w === r.now.wall[i])), '窗口活着的：改前删登记之前，墙上在不在和改前一样（改前删了以后就再上不了墙）', runs.filter((r) => (r.id.endsWith('pid 活') || r.id.endsWith('窗格还在') || r.id.endsWith('窗口活着')) && !r.old.wall.every((w, i) => w === r.now.wall[i])).map((r) => r.id));
ok(() => { const r = runs.find((x) => x.id === 'Droid · B1 调度：漏拍夹在别的套接字失败的拍之间'); return r.old.drop === -1 && v1Run(r.beats, { at: T0 - 600000, grace: 6000 }) === 30 && r.now.drop === -1; }, 'B1 调度：改前不删、第一版在 120 秒那一拍删（审查复现）、改后不删');
ok(() => runs.filter((r) => r.atCase).every((r) => r.now.fixed && r.now.fixed.length === 1 && r.now.at === T0), 'at 坏的：迁移成读入那一刻的时间，fixRegAt 交回这一条（记日志用）');
ok(() => runs.filter((r) => r.atCase).every((r) => r.now.drop >= 0 && r.beats[r.now.drop].t - T0 >= PR), 'at 坏的：从读入起照常走宽限，不会比正常登记更早删');
// 对照：改后删的，改前也删，而且不更早。例外只有上面点名的几条
const diff = runs.filter((r) => r.old.drop !== r.now.drop);
console.log('     改前改后结果不同的用例（改前 → 改后）：');
for (const r of diff) console.log('       ' + r.id + '：' + tOf(r, r.old.drop) + ' → ' + tOf(r, r.now.drop));
const worse = runs.filter((r) => r.now.drop >= 0 && (r.old.drop < 0 || r.beats[r.now.drop].t < r.beats[r.old.drop].t)).map((r) => r.id);
ok(worse.length === EXCEPT.size && worse.every((id) => EXCEPT.has(id)), '改后删的改前也删、且不更早；例外正好是点名的 ' + EXCEPT.size + ' 条（at 迁移 9 条、目标套接字一直超时且 pid 已死 3 条）', worse);
ok(() => runs.filter((r) => EXCEPT.has(r.id) && !r.atCase).every((r) => r.beats.slice(r.closeAt).every((b) => b.pid === 'dead')), '非 at 迁移的例外：窗格进程确实已死（ESRCH），不是活窗口');

console.log('\n[I2] paneBeat 单拍规则');
const reg1 = { [NAME]: { at: T0 - 600000, grace: 6000, home: HOME } };
const st1 = safe(() => A.paneBeat({}, { regs: reg1, socks: { [HOME]: { ok: true, panes: [] }, [SHARED]: { unsure: true } }, dead: [], now: T0, pruneMs: PR }));
ok(st1.state && st1.state[NAME] && st1.state[NAME].n === 1 && st1.state[NAME].first === T0 && st1.off.includes(NAME) && st1.drop.length === 0, '自己那台枚举成功、列表里没有：确定不在，计一拍、下墙；别的套接字失败不碍事', st1);
const st2 = safe(() => A.paneBeat(st1.state, { regs: reg1, socks: { [HOME]: { unsure: true }, [SHARED]: { ok: true, panes: [] } }, dead: [], now: T0 + STEP, pruneMs: PR }));
ok(st2.state && st2.state[NAME].n === 1 && st2.state[NAME].first === T0 && !st2.off.includes(NAME), '自己那台不确定（pid 不知死活）：不计数、不清零、不下墙', st2);
const st3 = safe(() => A.paneBeat(st1.state, { regs: reg1, socks: { [HOME]: { ok: true, panes: [{ name: NAME, pid: PID }] }, [SHARED]: { unsure: true } }, dead: [], now: T0 + STEP, pruneMs: PR }));
ok(st3.state && st3.state[NAME] && !('n' in st3.state[NAME]) && st3.state[NAME].pid === PID && st3.state[NAME].sock === HOME, '枚举成功、列表里有它：确定在，计数清零（别的套接字失败照样清），记下 pid 和它住的那台', st3);
const st4 = safe(() => A.paneBeat({ [NAME]: { pid: PID, sock: HOME } }, { regs: reg1, socks: { [HOME]: { unsure: true } }, dead: [PID], now: T0, pruneMs: PR }));
ok(st4.state && st4.state[NAME].n === 1 && st4.off.includes(NAME), '自己那台超时、上次见到的 pid 已死：确定不在', st4);
const st5 = safe(() => A.paneBeat({ [NAME]: { pid: PID, sock: SHARED } }, { regs: reg1, socks: { [HOME]: { gone: true }, [SHARED]: { unsure: true } }, dead: [], now: T0, pruneMs: PR }));
ok(st5.state && !st5.state[NAME].n && !st5.off.includes(NAME), '上次是在老的 tmux.sock 上看到它：看那一台（不确定），不看 tmux/<名字>.sock 在不在', st5);
const st6 = safe(() => A.paneBeat({ [NAME]: { pid: PID, first: T0 - PR, n: 2 } }, { regs: reg1, socks: { [HOME]: { gone: true } }, dead: [], now: T0, pruneMs: PR }));
ok(st6.drop && st6.drop.length === 1 && st6.drop[0].name === NAME && st6.drop[0].n === 3 && st6.drop[0].first === T0 - PR && !(NAME in st6.state) && st6.off.includes(NAME), '套接字文件不在、第三拍且过了 PRUNE_MS：删，交回拍数和第一次不在的时间；状态里不再留它', st6);
const st7 = safe(() => A.paneBeat({ [NAME]: { first: T0 - PR, n: 5 }, 'ccb-gone1': { n: 1, first: T0 } }, { regs: { [NAME]: { at: NaN, grace: 6000, home: HOME } }, socks: { [HOME]: { gone: true } }, dead: [], now: T0, pruneMs: PR }));
ok(st7.drop && st7.drop.length === 0 && st7.state && !('ccb-gone1' in st7.state), 'at 不是有限数字（没迁移到的）：不删；不在登记里的名字从状态里清掉', st7);
const st8 = safe(() => A.paneBeat({}, { regs: reg1, socks: { [SHARED]: { ok: true, panes: [{ name: NAME, pid: PID }] } }, dead: [], now: T0, pruneMs: PR }));
ok(st8.state && st8.state[NAME] && st8.state[NAME].sock === SHARED && !st8.off.includes(NAME), '在别的一台的列表里看到它：也算在', st8);
const before8 = JSON.stringify(st1.state); safe(() => A.paneBeat(st1.state, { regs: reg1, socks: { [HOME]: { ok: true, panes: [] } }, dead: [], now: T0 + STEP, pruneMs: PR }));
ok(JSON.stringify(st1.state) === before8, 'paneBeat 不改传进来的上一拍状态');
const regs9 = { a: { at: 'x' }, b: {}, c: { at: NaN }, d: { at: null }, e: { at: 123 }, f: null, g: { at: Infinity } };
const fx9 = safe(() => A.fixRegAt(regs9, T0));
ok(Array.isArray(fx9) && fx9.map((x) => x[0]).join() === 'a,b,c,d,g' && regs9.a.at === T0 && regs9.b.at === T0 && regs9.c.at === T0 && regs9.d.at === T0 && regs9.g.at === T0 && regs9.e.at === 123 && regs9.f === null && fx9[0][1] === 'x', 'fixRegAt：不是有限数字的 at 改成读入的时间并交回原值；数字的、不是对象的不动', fx9);
ok(() => A.pidGone(process.pid) === false && A.pidGone(1) === false, 'pidGone：活的（自己）、没权限的（1 号进程，EPERM）都不算死');
const dz = spawnSync('/usr/bin/true'); ok(() => dz.pid > 1 && A.pidGone(dz.pid) === true, 'pidGone：已经退出的进程（ESRCH）算死', dz.pid);
ok(() => A.LIST_DEADLINE_MS >= 2000 && A.LIST_DEADLINE_MS <= 10000 && A.LIST_KILL_MS > 0 && A.LIST_KILL_MS <= 3000, '枚举截止 / 强杀间隔的常量写在 agy.mjs，几秒', [A.LIST_DEADLINE_MS, A.LIST_KILL_MS]);

console.log('\n[I3] runBounded：枚举的截止时间（一台卡住不挡别的台）');
{
  const TD2 = fs.mkdtempSync(path.join(os.tmpdir(), 'agy bounded ')), mark = path.join(TD2, 'term');
  const { spawn } = await import('node:child_process');
  const bystander = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
  const waitDead = async (pid, ms) => { const end = Date.now() + ms; while (Date.now() < end) { try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') return true; } await new Promise((r) => setTimeout(r, 50)); } return false; };
  const stuck = "process.on('SIGTERM', () => require('fs').writeFileSync(process.env.MARK, 'TERM')); setInterval(() => {}, 1000)";   // 收到 SIGTERM 也不退：只有 SIGKILL 收得掉
  const t0 = Date.now();
  const res = await Promise.all([
    typeof A.runBounded === 'function' ? A.runBounded(process.execPath, ['-e', stuck], { env: { ...process.env, MARK: mark }, deadline: 800, killAfter: 500 }) : Promise.resolve({ threw: 'no runBounded' }),
    typeof A.runBounded === 'function' ? A.runBounded('/bin/echo', ['ccb-x\t42'], { deadline: 800, killAfter: 500 }) : Promise.resolve({ threw: 'no runBounded' }),
  ]);
  const took = Date.now() - t0;
  ok(res[0].ok === false && res[0].timedOut === true && took < 800 + 700, '永远不回的假枚举：到截止照样出结果（不确定），整个 Promise.all 不卡', { r: res[0], took });
  ok(res[1].ok === true && res[1].out === 'ccb-x\t42', '同一拍别的台照常出结果', res[1]);
  const pid0 = res[0].pid || 0;
  const killed = pid0 > 1 && await waitDead(pid0, 3000);
  ok(killed && fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === 'TERM', '超时的子进程先收到 SIGTERM，不退再 SIGKILL，真收掉了', { pid0, killed, term: fs.existsSync(mark) });
  let byAlive = false; try { process.kill(bystander.pid, 0); byAlive = true; } catch {}
  ok(byAlive, '只杀自己起的那个 pid：旁边别的进程还活着');
  if (bystander.pid > 1) try { process.kill(bystander.pid, 'SIGKILL'); } catch {}
  const t1 = Date.now();
  const polite = typeof A.runBounded === 'function' ? await A.runBounded('/bin/sleep', ['30'], { deadline: 400, killAfter: 2000 }) : { threw: 'no runBounded' };
  const goneSoon = polite.pid > 1 && await waitDead(polite.pid, 1200);
  ok(polite.timedOut === true && goneSoon && Date.now() - t1 < 2000, '听 SIGTERM 的子进程：SIGTERM 就收掉，不等 SIGKILL', { polite, goneSoon });
  const bad = typeof A.runBounded === 'function' ? await A.runBounded('/bin/sh', ['-c', 'echo "no server running on /x" >&2; exit 1'], { deadline: 2000 }) : { threw: 'no runBounded' };
  ok(bad.ok === false && !bad.timedOut && /no server running/.test(bad.err), '命令报错：ok 为假、err 是 stderr（DEAD_SOCK 照旧认得出）', bad);
  const nobin = typeof A.runBounded === 'function' ? await A.runBounded(path.join(TD2, 'no-such-bin'), [], { deadline: 2000 }) : { threw: 'no runBounded' };
  ok(nobin.ok === false && !nobin.timedOut, '命令不存在：ok 为假，不抛', nobin);
  fs.rmSync(TD2, { recursive: true, force: true });
}

console.log('\n[J] server.mjs 的接线（源码检查）');
const SRC = fs.readFileSync(path.join(HERE, '..', 'server.mjs'), 'utf8');
const body = (name) => { const m = new RegExp('\\n(?:async )?function ' + name + '\\(').exec(SRC); if (!m) return ''; const rest = SRC.slice(m.index + 1); const e = rest.search(/\n(?:async )?function |\n\/\/ ─/); return e < 0 ? rest : rest.slice(0, e); };
const dS = body('droidSessions'), aS = body('agySessions'), cS = body('codexSessions'), rP = body('refreshPanesOnce') || body('refreshPanes'), pL = body('pendingLaunches');
ok(dS && aS && !/delete droids\[/.test(dS) && !/delete agys\[/.test(aS) && !/panesAt\s*>\s*a\.at/.test(dS + aS), 'droidSessions / agySessions 不再自己删登记');
ok(/offHas\(pane\)/.test(dS) && /offHas\(pane\)/.test(aS) && /offHas\(pane\)/.test(pL) && /const offHas = [^\n]*paneOff\.get/.test(SRC), '确定不在的窗格不上墙，也不当成「启动中」');
ok(cS.includes('if (panesAt > a.at + 6000) { delete agents[name];'), 'Codex 那处原样不动（这次不改）');
ok(/import\s*\{[^}]*\bpaneBeat\b[^}]*\}\s*from\s*'\.\/agy\.mjs'/.test(SRC) && /import\s*\{[^}]*\brunBounded\b[^}]*\}\s*from\s*'\.\/agy\.mjs'/.test(SRC) && /import\s*\{[^}]*\bfixRegAt\b[^}]*\}\s*from\s*'\.\/agy\.mjs'/.test(SRC), 'server.mjs 从 agy.mjs import paneBeat、runBounded、fixRegAt');
ok(/runBounded\(TMUX_BIN/.test(rP) && /LIST_DEADLINE_MS/.test(rP) && !/tmuxAt\(sock, \['list-panes'/.test(rP), 'refreshPanes：每台套接字的枚举走 runBounded（有截止、会强杀）');
ok(/pruneWins\(/.test(rP), 'refreshPanes 每拍把每台套接字的观察交给 pruneWins');
const pW = body('pruneWins');
ok(/paneBeat\(/.test(pW) && /delete droids\[/.test(pW) && /dropDroidSettings\(/.test(pW) && /droidAmbig\.delete\(/.test(pW) && /droidTracks\.delete\(/.test(pW) && /delete agys\[/.test(pW) && /dropAgyFiles\(/.test(pW) && /agyTracks\.delete\(/.test(pW) && /opening\s*\?\s*60000/.test(pW), 'pruneWins：调 paneBeat，删登记和附带文件在一起；opening 60 秒宽限照旧');
ok(/function fixAtOnLoad\([^)]*\)\s*\{[^}]*fixRegAt\(regs/.test(SRC) && /fixAtOnLoad\('droid', droids, saveDroids\)/.test(SRC) && /fixAtOnLoad\('agy', agys, saveAgys\)/.test(SRC), '读 droids.json / agys.json 时迁移坏的 at');
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
