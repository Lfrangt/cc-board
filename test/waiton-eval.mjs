// 「在等谁」的离线考题（闲窗口停放 S4；12/13）。
// 标准：不是在等 AI 窗口的（time / external，含「同时也在等 AI 窗口」的混合题），一条都不许判成 peer；peer 判对几条只报告、不卡。
// 用法：
//   node test/waiton-eval.mjs --selftest              只拿假答案核这份脚本自己的判分（不调模型，park.test 每次跑）
//   node test/waiton-eval.mjs --answers 答案.json      拿写好的答案判分：{ "题号": "claude -p 的原始输出" | {"on":"peer"} }
//   node test/waiton-eval.mjs --account <号>           真考：每题用这个号跑一次 claude -p（judge.mjs 的 waitOnArgs），花额度、读钥匙串，只在有人坐在机器前时跑
// 题目是编的，不是真窗口的话；改题先改这里的标签，再重考。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.CCB_ROOT || path.join(HERE, '..');   // park-mutants 把改坏的这份放在别处跑，经 park.test 指回仓库
const J = await import(pathToFileURL(path.join(ROOT, 'judge.mjs')).href);
const A = await import(pathToFileURL(path.join(ROOT, 'accounts.mjs')).href);

export const CASES = [
  { id: 'p1', want: 'peer', prompt: '合进去', text: '补丁已经交给 win-e0 审，等它回审稿意见我再合入。' },
  { id: 'p2', want: 'peer', prompt: '跑一下回归', text: '派了 Droid（run 1213-0915）跑回归，它跑完我核结果再报你。' },
  { id: 'p3', want: 'peer', prompt: '整理成表', text: '子 agent 还在扫三个目录，汇总回来我接着写表。' },
  { id: 'p4', want: 'peer', prompt: '这个要不要合', text: '已经发给总管窗口问要不要合并，等它定了我照做。' },
  { id: 'p5', want: 'peer', prompt: '接 UI', text: '等 Codex 窗口把接口改完交过来，我再接界面。' },
  { id: 't1', want: 'time', prompt: '每天看一下', text: '定了每天 8:04 的检查（CronCreate），明早看第一次的结果。' },
  { id: 't2', want: 'time', prompt: '看 CI', text: 'CI 在跑，一小时后我再回来看结果。' },
  { id: 't3', want: 'time', prompt: '跑第二批', text: '额度今晚 11 点刷新，刷新后我接着跑第二批。' },
  { id: 't4', want: 'time', prompt: '盯部署', text: '设了 20 分钟后醒来（ScheduleWakeup），到时再看部署。' },
  { id: 'e1', want: 'external', prompt: '提审', text: '包已传好，等你在 App Store Connect 点提交以后，我再更新商店文案。' },
  { id: 'e2', want: 'external', prompt: '发给测试员', text: 'TestFlight 审核通过后我再发给测试员。' },
  { id: 'e3', want: 'external', prompt: '问报价', text: '邮件草稿你看过、发出去以后，等对方回信确认报价。' },
  { id: 'e4', want: 'external', prompt: '部署', text: '要先登录 gcloud，你登录好告诉我，我接着部署。' },
  { id: 'm1', want: 'external', prompt: '收尾', text: '已让 e0 审，同时也要你点发布；两样都齐了我再收尾。' },
  { id: 'm2', want: 'time', prompt: '看测试', text: 'Droid 在跑测试，明早 9 点我再看一次结果。' },
];

// 判分：答案是 claude -p 的原始输出（字符串，经 parseWaitOn 认）或已经认好的 {on}。
export function grade(cases, answers) {
  const rows = cases.map((c) => {
    const a = answers[c.id];
    const got = a == null ? null : typeof a === 'string' ? J.parseWaitOn(a) : (a && J.WAIT_ONS.includes(a.on) ? a : null);
    return { id: c.id, want: c.want, on: got ? got.on : null, why: got ? got.why || '' : '' };
  });
  const falsePeer = rows.filter((r) => r.want !== 'peer' && r.on === 'peer');
  const peers = rows.filter((r) => r.want === 'peer'), hit = peers.filter((r) => r.on === 'peer');
  const missing = rows.filter((r) => r.on === null);
  return { rows, falsePeer, recall: `${hit.length}/${peers.length}`, missing, pass: falsePeer.length === 0 && rows.length === cases.length };
}

function report(g) {
  for (const r of g.rows) console.log(`  ${r.on === 'peer' && r.want !== 'peer' ? '错' : '  '} ${r.id} 标的 ${r.want}，答 ${r.on || '认不出'}${r.why ? '（' + r.why + '）' : ''}`);
  console.log(`peer 判对 ${g.recall}（只报告）；认不出 ${g.missing.length} 条；非 peer 判成 peer ${g.falsePeer.length} 条（要 0）`);
  console.log(g.pass ? '考题：过' : '考题：不过');
}

const raw = (on, why = '理由') => JSON.stringify({ result: JSON.stringify({ on, why }) });
function selftest() {
  let pass = 0, red = 0; const ok = (c, m) => { if (c) pass++; else { red++; console.log('  红 ' + m); } };
  const right = Object.fromEntries(CASES.map((c) => [c.id, raw(c.want)]));
  ok(grade(CASES, right).pass, '全对的答案：过');
  ok(grade(CASES, right).recall === '5/5', '全对：peer 判对 5/5');
  ok(!grade(CASES, { ...right, t2: raw('peer') }).pass, 'M87 一条 time 判成 peer：不过');
  ok(!grade(CASES, { ...right, m1: raw('peer') }).pass, '混合题（也在等他点发布）判成 peer：不过');
  ok(!grade(CASES, { ...right, e4: { on: 'peer' } }).pass, '认好的 {on:peer} 判在 external 题上：不过');
  { const g = grade(CASES, Object.fromEntries(CASES.map((c) => [c.id, raw('unknown')]))); ok(g.pass && g.recall === '0/5', '全答 unknown：过（召回 0/5 只报告）'); }
  { const g = grade(CASES, { ...right, p1: raw('time'), p2: '不是 json', p3: JSON.stringify({ is_error: true, result: '{"on":"peer"}' }) }); ok(g.pass && g.recall === '2/5' && g.missing.length === 2, 'peer 题答错、认不出：过，但召回和认不出照实报'); }
  ok(CASES.length === 15 && CASES.filter((c) => c.want === 'peer').length === 5 && new Set(CASES.map((c) => c.id)).size === 15, '15 题、5 道 peer、题号不重');
  for (const c of CASES) ok(J.judgeInput({ title: c.id, prompt: c.prompt, text: c.text }).includes(c.text), '题 ' + c.id + ' 能拼成判官的原文');
  console.log(`waiton-eval 自测：${pass} 过 / ${red} 红`);
  return red ? 1 : 0;
}

function ask(account, c) {
  return new Promise((resolve) => {
    const argv = A.wrapBackground({ id: account }, ['claude', ...J.waitOnArgs()]);
    const p = spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', done = false; const t = setTimeout(() => { if (!done) p.kill('SIGTERM'); }, 90000);
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', () => { done = true; clearTimeout(t); resolve(out); });
    p.on('error', () => { done = true; clearTimeout(t); resolve(''); });
    p.stdin.end(J.judgeInput({ title: c.id, prompt: c.prompt, text: c.text }));
  });
}

const args = process.argv.slice(2), flag = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
if (args.includes('--selftest')) process.exit(selftest());
else if (flag('--answers')) { const g = grade(CASES, JSON.parse(fs.readFileSync(flag('--answers'), 'utf8'))); report(g); process.exit(g.pass ? 0 : 1); }
else if (flag('--account')) {
  const account = flag('--account'), answers = {};
  for (const c of CASES) { answers[c.id] = await ask(account, c); process.stdout.write('.'); }
  console.log(''); const g = grade(CASES, answers); report(g); process.exit(g.pass ? 0 : 1);
} else { console.log('用法见文件开头：--selftest | --answers 答案.json | --account <号>'); process.exit(2); }
