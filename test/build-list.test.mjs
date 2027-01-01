/**
 * [INPUT]: 依赖 ../server.mjs（它 import 了哪些本地 .mjs）、../build.sh（拷贝清单和 --check 清单）、../.github/workflows/ci.yml（有就查）。
 * [OUTPUT]: 逐项打印 ok / FAIL，退出码 0 = 全过。
 * [POS]: test/ 的「上线清单」检查。server.mjs 每多 import 一个本地模块，build.sh 的三处清单（push_live、打包、update 里的 --check）必须跟着多一个，
 *        否则 ./build.sh update 把新 server.mjs 拷上去、新模块没拷，服务一起来就 import 失败（12/13 用量功能的独立审查抓到过：补丁漏了 usage.mjs）。
 *        用 mutants：从 build.sh 里去掉任何一个模块名，本检查必须变红（见 --mutants）。
 *        ci.yml 有的话：node --check 一行带上几个新模块，且跑 cite-ui、locale-static 两份静态测试（12/16 Astra 审 7；删掉或注释掉那一步都算缺，--mutants 核）。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
// 用法：node test/build-list.test.mjs        node test/build-list.test.mjs --mutants
import path from 'node:path'; import fs from 'node:fs';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(HERE, '..');

// 把 server.mjs 里 `from './x.mjs'` 的 x.mjs 列出来（只认本地相对路径）
export function localImports(src) { return [...new Set([...src.matchAll(/\bfrom\s+'\.\/([A-Za-z0-9_-]+\.mjs)'/g)].map(m => m[1]))].sort(); }
// build.sh 里：push_live 那一行、打包那一行（拷到 $STAGE 的）、--check 行各自提到了哪些模块
export function buildLists(sh) {
  const lines = sh.split('\n');
  const names = (l) => new Set([...l.matchAll(/\b([A-Za-z0-9_-]+\.mjs)\b/g)].map(m => m[1]));
  const live = lines.find(l => l.includes('push_live()') && l.includes('/bin/cp ')) || '';
  const stage = lines.find(l => l.includes('/bin/cp ') && l.includes('$STAGE/Contents/Resources/')) || '';
  const check = new Set(lines.filter(l => /^\s*"\$NODE" --check /.test(l)).flatMap(l => [...names(l)].slice(0, 1)));
  return { live: names(live), stage: names(stage), check };
}
export function missing(imports, lists) {
  const out = [];
  for (const m of imports) for (const [k, set] of Object.entries(lists)) if (!set.has(m)) out.push(`${m} 不在 build.sh 的 ${k} 清单里`);
  return out;
}

let n = 0, bad = 0;
const ok = (name, cond, extra = '') => { n++; if (cond) console.log('ok   ' + name); else { bad++; console.log('FAIL ' + name + (extra ? '  ' + extra : '')); } };

const server = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
const sh = fs.readFileSync(path.join(ROOT, 'build.sh'), 'utf8');
const imports = localImports(server);
const lists = buildLists(sh);

// 先证明读得对：清单不是空的，且 server.mjs 里已知的几个确实被读到了
ok('读到了 server.mjs 的本地 import（至少 10 个，含 limits.mjs / remote.mjs / park.mjs / usage.mjs）', imports.length >= 10 && ['limits.mjs', 'remote.mjs', 'park.mjs', 'usage.mjs'].every(x => imports.includes(x)), imports.join(' '));
ok('读到了 build.sh 的三份清单（每份至少 10 个）', lists.live.size >= 10 && lists.stage.size >= 10 && lists.check.size >= 10, `live ${lists.live.size} stage ${lists.stage.size} check ${lists.check.size}`);
const miss = missing(imports, lists);
// 点名：闲窗口停放（park.mjs）、用量（usage.mjs）、作品（works.mjs）、命令查找（binpath.mjs）、重启补记（reboot.mjs）这几个新文件，三处清单里都得认得出来
for (const m of ['park.mjs', 'usage.mjs', 'works.mjs', 'binpath.mjs', 'reboot.mjs']) ok(m + ' 在 push_live / 打包 / --check 三处都认得出', lists.live.has(m) && lists.stage.has(m) && lists.check.has(m), `live ${lists.live.has(m)} stage ${lists.stage.has(m)} check ${lists.check.has(m)}`);
ok('server.mjs 引用的每个本地模块都在 build.sh 的 push_live / 打包 / --check 三处', miss.length === 0, miss.join('；'));
// ci.yml 在公开仓库里才有；有就查它的语法检查那一行也带上用量、作品、命令查找和重启补记模块
const ciPath = path.join(ROOT, '.github/workflows/ci.yml');
// 不起服务、几秒跑完的静态测试也要在 CI 里跑（12/16 Astra 审 7：cite-ui、locale-static 原来只在本机跑）。只认顶格的 `- run: node test/<名字>.test.mjs`，注释掉的不算
const CI_TESTS = ['cite-ui', 'locale-static'];
const ciMissing = (ci) => CI_TESTS.filter((t) => !new RegExp('^\\s*- run: node test/' + t + '\\.test\\.mjs(\\s|$)', 'm').test(ci));
const ciText = fs.existsSync(ciPath) ? fs.readFileSync(ciPath, 'utf8') : null;
if (ciText !== null) {
  for (const m of ['usage.mjs', 'works.mjs', 'binpath.mjs', 'reboot.mjs']) ok('ci.yml 的 node --check 一行带 ' + m, new RegExp('node --check ' + m.replace('.', '\\.')).test(ciText));
  for (const t of CI_TESTS) ok('ci.yml 跑 test/' + t + '.test.mjs', !ciMissing(ciText).includes(t));
}

if (process.argv.includes('--mutants')) {
  // 已知答案：从 build.sh 去掉一个模块名，必须被抓到；三处各去一次
  let mm = 0, mbad = 0;
  const esc = (m) => m.replace(/[.]/g, '\\.');
  const cases = [];
  for (const m of ['usage.mjs', 'park.mjs', 'works.mjs', 'binpath.mjs', 'reboot.mjs']) {
    cases.push([m + ' live', (t) => t.split('\n').map((l) => (l.includes('push_live()') && l.includes('/bin/cp ') ? l.replace(' ' + m, '') : l)).join('\n')]);
    cases.push([m + ' stage', (t) => t.split('\n').map((l) => (l.includes('/bin/cp ') && l.includes('$STAGE/Contents/Resources/') ? l.replace(' ' + m, '') : l)).join('\n')]);
    cases.push([m + ' check', (t) => t.split('\n').filter((l) => !new RegExp('^\\s*"\\$NODE" --check ' + esc(m) + '(\\s|$)').test(l)).join('\n')]);
  }
  // ci.yml 少了那一步、那一步被注释掉：必须被抓到
  if (ciText !== null) for (const t of CI_TESTS) for (const [how, cut] of [['删掉', (l) => ''], ['注释掉', (l) => l.replace('- run:', '# - run:')]]) {
    mm++; const mut = ciText.split('\n').map((l) => (l.includes('node test/' + t + '.test.mjs') ? cut(l) : l)).join('\n');
    if (mut !== ciText && ciMissing(mut).includes(t)) console.log('ok   改坏版 ci.yml ' + how + ' ' + t + ' 被抓到'); else { mbad++; console.log('FAIL 改坏版 ci.yml ' + how + ' ' + t + (mut === ciText ? ' 没改动' : ' 没被抓到')); }
  }
  for (const [name, f] of cases) {
    mm++; const mut = f(sh);
    const changed = mut !== sh;
    const red = changed && missing(imports, buildLists(mut)).length > 0;
    if (red) console.log('ok   改坏版 ' + name + ' 被抓到'); else { mbad++; console.log('FAIL 改坏版 ' + name + (changed ? ' 没被抓到' : ' 没改动（模式没匹配上）')); }
  }
  console.log(`改坏版 ${mm - mbad}/${mm} 变红`); bad += mbad; n += mm;
}
console.log(`\n${n - bad}/${n} 过`);
process.exit(bad ? 1 : 0);
