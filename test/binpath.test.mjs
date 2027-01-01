/**
 * [INPUT]: ../binpath.mjs、假命令路径、假文件检查和 ../server.mjs 源码。
 * [OUTPUT]: 逐项报告。--mutants 要求原版全过，每个改坏版都触发断言。
 * [POS]: 检查开机 PATH、重开期间的缓存（含两次重开并发时先开始的不覆盖新结果，12/16）和四种命令的查找顺序。只在隔离环境运行两个查找函数，不启动服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const self = fileURLToPath(import.meta.url);
const here = path.dirname(self);
const mutants = process.argv.includes('--mutants');
const src = mutants || !process.argv[2] ? path.resolve(here, '../binpath.mjs') : path.resolve(process.argv[2]);
const { parseShellPath, parseMarkedPath, PATH_MARK, mergePath, refindPath, fallbacks, pickBin } = await import(pathToFileURL(src));
let pass = 0, fail = 0;
function check(label, got, want) {
  if (isDeepStrictEqual(got, want)) { pass++; console.log('ok   ' + label); }
  else { fail++; console.log('FAIL ' + label, { got, want }); }
}

check('取最后一行绝对路径，忽略前后的提示', parseShellPath('欢迎\n/old\n/new:/bin\n提示\n'), '/new:/bin');
check('保留路径中的空格，去掉回车', parseShellPath('/my bin:/usr/bin\r\n'), '/my bin:/usr/bin');
check('没有绝对路径', parseShellPath('PATH=/bin\n./bin\n'), null);
check('没有输出', parseShellPath(''), null);
check('原 PATH 优先，前后各自重复和交叉重复都去掉', mergePath('/b:/a:/b', '/a:/c:/c:/d'), '/b:/a:/c:/d');
check('去掉空项', mergePath(':/bin::', '::/opt/bin:'), '/bin:/opt/bin');
check('启动时没有 PATH', mergePath(undefined, '/bin:/usr/bin'), '/bin:/usr/bin');
check('两边都空', mergePath('', null), '');

const home = '/home/fixture';
const npm = home + '/.local/npm-global/bin', local = home + '/.local/bin';
const brew = '/opt/homebrew/bin', system = '/usr/local/bin';
const native = home + '/.claude/local/claude';
const first = npm + '/claude', second = local + '/claude', custom = '/custom/claude';
const pick = (name, result, files, candidates) => pickBin(name, {
  home, lookup: cmd => cmd === name ? result : null, exists: file => files.includes(file), candidates,
});
check('Claude 的五个位置顺序固定', fallbacks('claude', home), [first, second, native, brew + '/claude', system + '/claude']);
check('shell 绝对路径优先', pick('claude', custom, [first, custom]), { path: custom, how: 'shell' });
check('服务已拿到 shell 结果', pickBin('claude', { home, lookup: custom, exists: p => p === custom }), { path: custom, how: 'shell' });
check('shell 空时取第一个可用位置', pick('claude', '', [second, native, first]), { path: first, how: 'fallback' });
check('shell 文件已消失，跳过缺失的首项', pick('claude', custom, [second, native]), { path: second, how: 'fallback' });
check('相对路径即使存在也不用', pick('claude', './claude', ['./claude', first]), { path: first, how: 'fallback' });
check('所有位置都缺失', pick('claude', null, []), null);
check('替换位置后不再查默认目录', pick('claude', null, [first], [custom]), null);
check('自定位置只用绝对路径', pick('claude', null, ['claude', custom], ['claude', custom]), { path: custom, how: 'fallback' });
for (const name of ['codex', 'droid', 'agy']) {
  check(name + ' 只查四个通用目录', fallbacks(name, home), [npm, local, brew, system].map(dir => dir + '/' + name));
  const file = system + '/' + name;
  check(name + ' 可以用最后一个位置', pick(name, '', [file]), { path: file, how: 'fallback' });
}

const server = fs.readFileSync(path.join(here, '../server.mjs'), 'utf8');
const asyncBody = fn => server.match(new RegExp('async function ' + fn + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'))?.[0] || '';
check('移除逐个登录的 command -v', /zsh['"],\s*\[\s*['"]-lc['"],\s*['"]command -v/.test(server), false);
for (const [fn, name] of [['Claude', 'claude'], ['Codex', 'codex'], ['Droid', 'droid'], ['Agy', 'agy']]) {
  const body = asyncBody('find' + fn);
  check('find' + fn + ' 调用 pickBin', body.includes("pickBin('" + name + "',"), true);
}
// 12/15 审出：真 ~/.zshrc 的 _ghostty_title 先写 \e]0;wt\a（不换行），PATH 粘在同一行后面
check('标记：窗口标题不换行也取得到', parseMarkedPath('\x1b]0;wt\x07__CCB_PATH__=/a:/b\n'), '/a:/b');
check('标记：有两个取最后一个', parseMarkedPath('__CCB_PATH__=/old\nzshrc 打招呼\n__CCB_PATH__=/new:/c\n'), '/new:/c');
check('标记：后面紧跟 BEL / ESC 截断', parseMarkedPath('__CCB_PATH__=/a:/b\x07\x1b]0;x'), '/a:/b');
check('标记：没有标记 → null', parseMarkedPath('/usr/bin:/bin\n'), null);
check('标记：不是 / 开头 → null', parseMarkedPath('__CCB_PATH__=usr/bin\n'), null);
const startup = server.split('const TMUX_ENV =')[0];
check('在复制会话环境前合并登录 PATH（带标记问、按标记取）', startup.includes('print -r -- "${PATH_MARK}$PATH"') && startup.includes('parseMarkedPath(r.stdout)') && startup.includes('process.env.PATH = SANDBOX ? mergePath(process.env.PATH, extra) : mergePath(extra, process.env.PATH)'), true);
check('测试用的两个环境变量只在试验场认', startup.includes("SANDBOX && process.env.CCBOARD_LOGIN_PATH === '0'") && server.includes('SANDBOX ? process.env.CCBOARD_BIN_FALLBACKS : undefined'), true);
const refind = asyncBody('refindClaude'), find = asyncBody('findClaude'), options = asyncBody('binOptions');
check('重开时异步问登录 PATH，限 5 秒，不同步起进程',
  refind.includes("await runBounded('/bin/zsh', ['-ilc',") &&
  refind.includes('print -r -- "${PATH_MARK}$PATH"') && refind.includes('deadline: 5000') && !refind.includes('spawnSync'), true);
check('重开时只在试验场允许跳过登录 shell', refind.includes("SANDBOX && process.env.CCBOARD_LOGIN_PATH === '0'"), true);
check('重开时按标记取 PATH，只传给这次查找',
  refind.includes('parseMarkedPath(r.out)') && !/process\.env\.PATH\s*=/.test(refind), true);
check('重开时把新 PATH 从 findClaude 传到 whence',
  find.includes("binOptions('claude', searchPath)") && options.includes('PATH: searchPath') &&
  /'whence -p -- "\$1"'.*\{ input: '', env \}/.test(options), true);

// 只取服务的两个函数。假登录 shell 和假命令查找分别记录等待期间其他调用能读到的缓存。
const oldBin = '/fake/claude';
async function retry(sandbox, login) {
  const during = [];
  let searched;
  const ctx = {
    SANDBOX: sandbox, process: { env: { PATH: '/fake:/brew:/bin' } }, claudeBin: oldBin,
    RESPAWN_MS: 0, sleep: async () => {}, console: { log() {} },
    PATH_MARK, parseMarkedPath, mergePath, refindPath, pickBin, recordBin: (_, bin) => bin.path,
    runBounded: async () => { during.push(ctx.claudeBin); return { ok: true, out: PATH_MARK + login }; },
    binOptions: async (_, dirs) => {
      during.push(ctx.claudeBin);
      searched = dirs || ctx.process.env.PATH;
      return { lookup: searched.split(':')[0] + '/claude', candidates: [], exists: () => true };
    },
  };
  const result = await runInNewContext(`${find}\n${refind}\nrefindClaude('test')`, ctx);
  return { searched, during, result, cached: ctx.claudeBin };
}
const login = '/brew:/alt:/bin:/alt:/next:/fake';
const fresh = await retry(true, login);
check('试验场重开只前移新目录，线上仍按登录顺序', [fresh.searched, (await retry(false, login)).searched],
  ['/alt:/next:/fake:/brew:/bin', '/brew:/alt:/bin:/next:/fake']);
check('试验场没有新增目录时假命令仍在 brew 前', (await retry(true, '/brew:/bin:/fake')).searched, '/fake:/brew:/bin');
check('等待登录 PATH 和命令查找时保留旧缓存，查完才换成返回的新路径',
  [fresh.during, fresh.result, fresh.cached], [[oldBin, oldBin], '/alt/claude', '/alt/claude']);

// 12/16 Astra 审 3（首审第 8 条）：两次重开前后脚开始，后开始的那次先问完登录 PATH、先换上新路径；先开始的那次后问完，把缓存盖回旧的。
// 第四次复审后撤掉了查找序号（总管 4c 定甲，这一条记成已知风险）：这里钉住现在的行为，并核下一次重开照常换上新结果。
// 登录 shell 由测试手动放行，先放后开始的那次
async function race() {
  const gates = [];
  const ctx = {
    SANDBOX: false, process: { env: { PATH: '/fake:/bin' } }, claudeBin: oldBin,
    RESPAWN_MS: 0, sleep: async () => {}, console: { log() {} },
    PATH_MARK, parseMarkedPath, mergePath, refindPath, pickBin, recordBin: (_, bin) => bin && bin.path,
    runBounded: () => new Promise((res) => gates.push(res)),
    binOptions: async (_, dirs) => ({ lookup: (dirs || '/fake').split(':')[0] + '/claude', candidates: [], exists: () => true }),
  };
  runInNewContext(`${find}\n${refind}`, ctx);
  const turn = () => new Promise((res) => setImmediate(res));
  const early = ctx.refindClaude('early'), late = ctx.refindClaude('late');
  await turn();
  const waiting = gates.length;
  gates[1]?.({ ok: true, out: PATH_MARK + '/new:/bin' });
  const lateBin = await late;
  gates[0]?.({ ok: true, out: PATH_MARK + '/old:/bin' });
  const earlyBin = await early;
  const cachedAfter = ctx.claudeBin;
  const third = ctx.refindClaude('third'); await turn();
  gates[2]?.({ ok: true, out: PATH_MARK + '/third:/bin' });
  return { waiting, lateBin, earlyBin, cachedAfter, thirdBin: await third, cachedLast: ctx.claudeBin };
}
check('已知风险（首审第 8 条）：两次重开并发，先开始、后查完的那次把缓存盖回它查到的旧路径；下一次重开照常换上新结果',
  await race(), { waiting: 2, lateBin: '/new/claude', earlyBin: '/old/claude', cachedAfter: '/old/claude', thirdBin: '/third/claude', cachedLast: '/third/claude' });

// 12/16 Astra 复审第 4 条：没找到、退回裸 claude 的那次压不掉别的查找找到的有效路径。第四次复审后：没找到的那次自己返回裸 claude、不写缓存（不再按查找序号比）。
// 用服务自己的 recordBin（找到的那次把目录并进 tmux 的 PATH）。登录 shell 由测试放行：ok = 问到 PATH、在 /new 找到；miss = 登录 shell 失败、服务原有 PATH 里也没有 → 退回裸 claude。
// cached：开始前缓存里是不是已经有一个查到的有效路径（服务开机时找到过 = 1 号）
const recordSrc = server.match(/\nfunction recordBin\([^)]*\) \{[\s\S]*?\n\}/)?.[0] || '';
check('取得到服务的 recordBin', recordSrc.includes('TMUX_ENV.PATH = mergePath('), true);
async function race2({ early, late, first, cached = true }) {
  const gates = {};
  const ctx = {
    SANDBOX: false, process: { env: { PATH: '/srv:/bin' } }, TMUX_ENV: { PATH: '/srv:/bin' }, path,
    claudeBin: cached ? oldBin : null,
    RESPAWN_MS: 0, sleep: async () => {}, console: { log() {} },
    PATH_MARK, parseMarkedPath, mergePath, refindPath, pickBin,
    runBounded: () => new Promise((res) => { gates[Object.keys(gates).length ? 'late' : 'early'] = res; }),
    binOptions: async (_, dirs) => ({ name: 'claude', lookup: dirs ? dirs.split(':')[0] + '/claude' : null, candidates: [], exists: () => true }),
  };
  runInNewContext(`${recordSrc}\n${find}\n${refind}`, ctx);
  const turn = () => new Promise((res) => setImmediate(res));
  const go = { early: ctx.refindClaude('early'), late: ctx.refindClaude('late') };
  await turn();
  const open = (who) => gates[who]?.(({ ok: { ok: true, out: PATH_MARK + '/new:/srv:/bin' }, miss: { ok: false } })[who === 'early' ? early : late]);
  const second = first === 'early' ? 'late' : 'early', got = {};
  open(first); got[first] = await go[first];
  open(second); got[second] = await go[second];
  return { earlyBin: got.early, lateBin: got.late, cached: ctx.claudeBin, tmuxPath: ctx.TMUX_ENV.PATH };
}
const NEW = '/new/claude', NEWPATH = '/srv:/bin:/new';
check('反向顺序（复审原场景）：后开始的那次先失败、退回裸 claude、不写缓存；先开始的那次随后找到唯一可用的路径 → 换上它、返回它、目录并进 PATH',
  await race2({ early: 'ok', late: 'miss', first: 'late' }), { earlyBin: NEW, lateBin: 'claude', cached: NEW, tmuxPath: NEWPATH });
check('正向顺序：先开始的那次先找到、后开始的那次后失败 → 失败的那次退回裸 claude，不盖掉找到的路径',
  await race2({ early: 'ok', late: 'miss', first: 'early' }), { earlyBin: NEW, lateBin: 'claude', cached: NEW, tmuxPath: NEWPATH });
check('先开始的失败、后开始的找到，失败的那次先查完 → 失败的那次退回裸 claude；找到的那次随后照常换上',
  await race2({ early: 'miss', late: 'ok', first: 'early' }), { earlyBin: 'claude', lateBin: NEW, cached: NEW, tmuxPath: NEWPATH });
check('先开始的失败、后开始的找到，失败的那次后查完 → 不盖掉刚找到的路径',
  await race2({ early: 'miss', late: 'ok', first: 'late' }), { earlyBin: 'claude', lateBin: NEW, cached: NEW, tmuxPath: NEWPATH });
check('对照：两次都找到同一个路径 → 两次都返回它、缓存是它',
  await race2({ early: 'ok', late: 'ok', first: 'late' }), { earlyBin: NEW, lateBin: NEW, cached: NEW, tmuxPath: NEWPATH });
check('对照：从来没找到过（开机也没有），两次都失败 → 退回裸 claude、不写缓存（下一次照样重新查），PATH 不动',
  await race2({ early: 'miss', late: 'miss', first: 'late', cached: false }), { earlyBin: 'claude', lateBin: 'claude', cached: null, tmuxPath: '/srv:/bin' });

// 12/16 Astra 三轮复审第 2 条：更新时旧程序先挪走、新程序稍后才就位。用服务自己的 findClaude、refindClaude、binOptions、recordBin、claudeGoneMessage，
// 假的只有：哪些文件能执行（files）、whence（按给的 PATH 在 files 里找）、登录 shell（测试放行：给出 login，或失败）。兜底位置用真的 fallbacks（假主目录下都没有）
const goneSrc = (server.match(/\nconst GONE_MSG = [^\n]*/)?.[0] || '') + (server.match(/\nconst claudeGoneMessage = [^\n]*/)?.[0] || '');
check('取得到服务的 claudeGoneMessage', goneSrc.includes('path.isAbsolute(bin)') && goneSrc.includes('const GONE_MSG'), true);
function life(PATH, start) {
  const files = new Set(start), gates = [];
  const ctx = {
    SANDBOX: false, process: { env: { PATH } }, TMUX_ENV: { PATH }, path, HOME: home, claudeBin: null,
    RESPAWN_MS: 0, sleep: async () => {}, console: { log() {} },
    PATH_MARK, parseShellPath, parseMarkedPath, mergePath, refindPath, fallbacks, pickBin,
    executableFile: (p) => files.has(p),
    run: async (_, args, { env } = {}) => {
      ctx.lookups = (ctx.lookups || 0) + 1;
      const hit = ((env && env.PATH) || ctx.process.env.PATH).split(':').map((d) => d + '/' + args[3]).find((p) => files.has(p));
      return hit ? { ok: true, out: hit + '\n' } : { ok: false, out: '' };
    },
    runBounded: () => new Promise((res) => gates.push(res)),
  };
  runInNewContext(`${recordSrc}\n${goneSrc}\n${options}\n${find}\n${refind}`, ctx);
  const turn = () => new Promise((res) => setImmediate(res));
  const login = (out) => (out ? { ok: true, out: PATH_MARK + out } : { ok: false });
  const reopen = async (name, out) => { const p = ctx.refindClaude(name); await turn(); gates[gates.length - 1](login(out)); return p; };
  const gone = (bin) => runInNewContext('claudeGoneMessage(' + JSON.stringify(bin) + ')', ctx);
  return { ctx, files, gates, turn, login, reopen, gone };
}
const OLD = '/old/claude', SRV = '/old:/new:/bin';
{
  const { ctx, files, reopen, gone } = life(SRV, [OLD]);
  const start = await ctx.findClaude();
  files.clear();                                                     // 更新中：旧程序挪走了，新的还没放好；这时重开，查不到
  const miss = await reopen('A', SRV), notFound = /^找不到 claude/.test(gone(miss));
  const gap = await ctx.findClaude();                                // 还在空档里：普通查找也不给已经不在的旧路径
  files.add(NEW);                                                    // 更新完了：新程序在服务原有的 PATH 上
  const next = await ctx.findClaude(), again = await ctx.findClaude();
  check('旧程序消失、重开查不到、新程序稍后出现（复审原场景）：重开那次退回裸 claude、报「找不到 claude」，空档里的普通查找也不给旧路径；之后普通查找拿到新程序、目录并进 tmux 的 PATH',
    { start, miss, notFound, gap, next, again, tmux: ctx.TMUX_ENV.PATH.split(':').includes('/new') },
    { start: OLD, miss: 'claude', notFound: true, gap: 'claude', next: NEW, again: NEW, tmux: true });
}
{
  const { ctx, files } = life(SRV, [OLD]);
  const start = await ctx.findClaude();
  files.delete(OLD); files.add(NEW);                                 // 没有重开：旧程序直接被换走，新程序已经在
  check('旧程序消失、新程序已经在、中间没有重开：普通查找见缓存的路径不能执行了就重查，拿到新程序', { start, next: await ctx.findClaude() }, { start: OLD, next: NEW });
}
{
  const { ctx, files, reopen } = life(SRV, [OLD]);
  await ctx.findClaude();
  files.clear();
  const during = await ctx.findClaude();                             // 空档里来了一次普通查找（自动判断）：查不到
  files.add(NEW);
  const fixed = await reopen('B', SRV), after = await ctx.findClaude();
  check('空档里普通查找也查不到：退回裸 claude、不给已经不在的旧路径；新程序就位后重开拿到它，之后普通查找也是它', { during, fixed, after }, { during: 'claude', fixed: NEW, after: NEW });
}
{
  const { ctx, reopen } = life('/srv:/bin', ['/alt/claude']);
  const first = await reopen('S', '/alt:/srv:/bin');                 // 只有登录 PATH 里有 /alt
  const miss = await reopen('T', null);                              // 这次登录 shell 失败、服务原有的 PATH 里也没有
  const n0 = ctx.lookups, plain = await ctx.findClaude();
  check('对照：缓存里的路径还在、这次重开查找失败 → 这次退回裸 claude（tmux 的 PATH 里有它的目录）、不写缓存；普通查找照用缓存的、不重查',
    { first, miss, tmux: ctx.TMUX_ENV.PATH.split(':').includes('/alt'), plain, lookups: ctx.lookups - n0 }, { first: '/alt/claude', miss: 'claude', tmux: true, plain: '/alt/claude', lookups: 0 });
}
for (const lateFirst of [true, false]) {
  const { ctx, files, gates, turn, login } = life('/old:/srv:/bin', [OLD]);
  await ctx.findClaude();
  files.delete(OLD); files.add(NEW);                                 // 新程序只在登录 PATH 的 /new 里，服务原有的 PATH 里没有
  const early = ctx.refindClaude('early'), late = ctx.refindClaude('late');
  await turn();
  const got = {};
  if (lateFirst) { gates[1](login(null)); got.late = await late; gates[0](login('/new:/srv:/bin')); got.early = await early; }
  else { gates[0](login('/new:/srv:/bin')); got.early = await early; gates[1](login(null)); got.late = await late; }
  check(lateFirst ? '缓存已失效 + 两次重开并发，后开始的那次先失败：它退回裸 claude（不给旧路径），先开始的那次随后找到新程序照常换上'
    : '缓存已失效 + 两次重开并发，先开始的那次先找到：后开始的那次失败、退回裸 claude，不盖掉找到的新程序',
  { ...got, cached: ctx.claudeBin, plain: await ctx.findClaude() }, { early: NEW, late: 'claude', cached: NEW, plain: NEW });
}
// 12/16 Astra 第四次复审第 1 条：服务的 PATH 里没有，靠兜底目录找到；原地更新的空档里连续几次都查不到（开窗时 claudeHasName 和拼启动参数各查一次，
// 一开就退的重开也查不到），程序回到原来的位置以后，不经重开、只做普通查找（自动判断）也要拿到它
{
  const BREW = '/opt/homebrew/bin/claude';
  const { ctx, files, reopen } = life('/usr/bin:/bin', [BREW]);
  const start = await ctx.findClaude();
  files.clear();
  const name = await ctx.findClaude(), args = await ctx.findClaude(), retried = await reopen('R', null);
  files.add(BREW);
  const judge = await ctx.findClaude(), next = await ctx.findClaude();
  check('连续查找失败以后程序回到原位（第四次复审第 1 条）：失败的那几次都退回裸 claude；之后不经重开、普通查找就拿到它',
    { start, name, args, retried, judge, next }, { start: BREW, name: 'claude', args: 'claude', retried: 'claude', judge: BREW, next: BREW });
}
// 退回裸 claude 的那次不写缓存：开机时哪儿都没有，后来装上了，下一次普通查找就重查拿到它
{
  const { ctx, files } = life('/srv:/bin', []);
  const before = await ctx.findClaude();
  files.add('/srv/claude');
  check('从来没找到过、后来装上了：没找到的那次退回裸 claude、不写缓存，下一次普通查找重查拿到它', { before, cached: ctx.claudeBin, after: await ctx.findClaude() }, { before: 'claude', cached: null, after: '/srv/claude' });
}
// 12/16 Astra 第四次复审第 2 条：缓存的旧程序不在了，重开 A 在等登录 shell；这期间普通查找 B 重查，换上一份暂时在的 /temp；/temp 随后也不在了。
// A 查完找到的新程序要能用上，之后的普通查找也是它
{
  const TEMP = '/temp/claude';
  const { ctx, files, gates, turn, login } = life('/old:/temp:/srv:/bin', [OLD]);
  const start = await ctx.findClaude();
  files.delete(OLD);
  const a = ctx.refindClaude('A'); await turn();
  files.add(TEMP);
  const ordinary = await ctx.findClaude();
  files.delete(TEMP); files.add(NEW);                                // 新程序只在登录 PATH 的 /new 里
  gates[0](login('/new:/old:/temp:/srv:/bin'));
  check('缓存里较新的路径也不在了（第四次复审第 2 条）：等着的那次重开找到的新程序照常换上、返回它，之后普通查找也是它',
    { start, ordinary, reopen: await a, next: await ctx.findClaude() }, { start: OLD, ordinary: TEMP, reopen: NEW, next: NEW });
}
// 已知风险（首审第 8 条）的后果：新程序装进只在登录 PATH 里的 /new，旧程序还没删。后开始的重开先查完、换上 /new；先开始的那次登录 shell 失败，
// 用服务原有的 PATH 查到旧程序，把缓存盖回 /old。之后开窗、自动判断都用旧程序，不重查；旧程序删掉以后下一次查找重查（服务 PATH 里没有 /new → 裸 claude，
// tmux 的 PATH 里有 /new）；下一次一开就退的重开问登录 PATH，换回 /new
{
  const { ctx, files, gates, turn, login, reopen } = life('/old:/srv:/bin', [OLD]);
  await ctx.findClaude();
  files.add(NEW);
  const early = ctx.refindClaude('early'), late = ctx.refindClaude('late'); await turn();
  gates[1](login('/new:/old:/srv:/bin')); const lateBin = await late;
  gates[0](login(null)); const earlyBin = await early;
  const n0 = ctx.lookups, use = [await ctx.findClaude(), await ctx.findClaude()], relook = ctx.lookups - n0;
  files.delete(OLD);
  const afterGone = await ctx.findClaude(), tmux = ctx.TMUX_ENV.PATH.split(':').includes('/new');
  const healed = await reopen('heal', '/new:/old:/srv:/bin'), plain = await ctx.findClaude();
  check('已知风险（首审第 8 条）的后果：旧程序还在时一直用它、不重查；旧程序删掉后退回裸 claude（tmux 的 PATH 里有 /new）；下一次重开换回新程序',
    { lateBin, earlyBin, use, relook, afterGone, tmux, healed, plain },
    { lateBin: NEW, earlyBin: OLD, use: [OLD, OLD], relook: 0, afterGone: 'claude', tmux: true, healed: NEW, plain: NEW });
}
console.log(`执行 ${pass + fail} 项：${pass} 过，${fail} 不过`);
if (fail) process.exitCode = 1;
else if (mutants) runMutants();

function runMutants() {
  const edits = [
    ['不检查 shell 文件', ' && exists(shell)', ''],
    ['兜底顺序反了', 'candidates.find(', 'candidates.slice().reverse().find('],
    ['放过相对路径', 'path.isAbsolute(shell) && ', ''],
    ['不去重', '[...new Set(dirs)]', 'dirs'],
    ['取第一行', '.findLast(', '.find('],
    ['不检查兜底文件', ' && exists(p)', ''],
    ['保留空目录', '.filter(Boolean)', ''],
    ['取第一个标记', 'last = m[1]', 'last = last ?? m[1]'],
    ['标记后不截断 BEL / ESC', '[^\\r\\n\\x07\\x1b]*', '[^\\r\\n]*'],
    ['试验场沿用登录顺序', 'if (!sandbox) return mergePath(login, base);', 'return mergePath(login, base);'],
    ['试验场丢掉新增目录', 'return mergePath(added, base);', 'return base;'],
  ];
  const original = fs.readFileSync(src, 'utf8');
  const dir = fs.mkdtempSync(path.join(here, '.binpath-mutants-'));
  const file = path.join(dir, 'binpath.mjs');
  const missed = [];
  try {
    for (const [label, before, after] of edits) {
      if (original.split(before).length !== 2) throw new Error('改坏版找不到唯一原文：' + label);
      fs.writeFileSync(file, original.replace(before, after));
      const r = spawnSync(process.execPath, [self, file], { encoding: 'utf8', timeout: 10000 });
      // 语法错、import 失败、超时都不能当作断言抓到了改坏版。
      if (r.status !== 1 || !/^FAIL /m.test(r.stdout) || !/，[1-9]\d* 不过\s*$/.test(r.stdout)) missed.push(label);
      else console.log('ok   抓到改坏版 ' + label);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log(`${edits.length} 个改坏版，${missed.length ? '有活下来的：' + missed.join('、') : '全红'}`);
  if (missed.length) process.exitCode = 1;
}
