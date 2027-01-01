#!/usr/bin/env node
/**
 * [INPUT]: 启动时从交互登录 zsh 补 PATH。重开时按 ./binpath.mjs 的 refindPath 重新查找 claude，查完再换缓存。./reboot.mjs 按开机编号和时间判重启补记、旧登记和接回结果。
 * [INPUT]: ./route.mjs 的 shouldPokeAfterPost 让不改看板的只读 POST（预览查文件状态、手机要钥匙网址、存粘贴的文件、录音转文字）跳过长轮询强制刷新。
 * [OUTPUT]: /api/state 的 rebootBars 按批列出静默、转发和一天内的过期数。/api/crash 的 dismissExpired 只允许看板确认过期。只放出转发时不要求归档可写。
 * [INPUT]: 依赖 ~/.claude/sessions 的会话登记（进程号、状态）、~/.claude/projects、~/.codex/sessions 和 ~/.factory/sessions（config 的 droid 打开才读）的对话记录（jsonl，只读）；
 *          依赖 tmux（每个窗口一台：-S ~/.cc-board/tmux/<会话名>.sock，11/16 之前开的在 -S ~/.cc-board/tmux.sock；每台由一个 /bin/sh 看护起在前台，退出状态写 <数据目录>/tmux-exit.log）和 Ghostty 的 AppleScript 接口往会话里送字；依赖 osascript 发系统通知；依赖 ./projects.mjs 认会话属于哪个项目；依赖 ./suggest.mjs 读输入框上的预判；依赖 ./limits.mjs 汇总各订阅的周额度；依赖 ./route.mjs 把 /api/new 里声明的档位 tier 翻成模型和强度；依赖 /usr/bin/open 打开正文里的路径（/api/open）；依赖 ./preview.mjs 起内置预览的只读端口；
 *          依赖 ./org.mjs 定「哪个窗口归哪个窗口管」；依赖 /usr/sbin/lsof 和 /bin/ps 认出是哪个会话在调 /api/new（测试用 CCBOARD_LSOF / CCBOARD_PS 换掉）；config.json 的 org.chief 指向的 JSON 文件（只读，点名总管）。
 *          依赖 node:http2 发 APNs；remote.mjs 生成载荷和 JWT；生产在前台推送前异步读 HIDIdleTime，试验场只读空闲夹具文件；首次发送时异步读 cc-board-apns 钥匙串项，试验场改读显式密钥文件。
 * [OUTPUT]: APNs 设备登记与通知合批推送；前台空闲两分钟时额外放行手机推送，Mac 横幅门不变；密钥只在首次发送时异步读，试验场只连显式假地址。
 *           【待审阅】推送（11/25 手表）：只发给登记时带 kinds: ["review"] 的设备，按 config.json 的 reviewBatchSec（默认 30 秒）单独合批，只含 review 的不带 sound；Mac 横幅和 alert / notify 日志不含它，另记 review 行。
 *           对外提供 127.0.0.1:4747 上的页面 /、/health 和 /api/*（state（带 peek=1 只看不取提示；org = 架构视图的上下级）、turns、diff（只读这一轮逐笔补丁）、send、new、archive、unarchive、delete、ack、answer、open、preview…）；
 *           另起 preview.mjs 的只读预览端口（默认 4747 + 1000），/api/preview 给正文里的路径发预览网址和类型（网页、PDF、图、音视频、文本；多半是图 / 视频的文件夹、或 body.paths 里的一批图回 gallery；第一层有 2 个以上网页的文件夹、或 body.paths + canvas: true 的一批网页回 canvas）；/api/preview/stat（12/1 自动刷新）收 {urls} 回每个文件的 {m, s}、null（不在了）或 false（编号不认得，不当成删了），不记日志
 * [POS]: 总控台唯一的服务进程，由 app/main.swift 启动和重启，ui.html 只通过 /api 和它说话。
 *        它把每个会话压成四样：你问了什么 / 它在干嘛 / 它交付了什么 / 它为什么停了（alertOf 是「要不要你跟进」的唯一判断处）。
 *        读记录时把每次工具调用交给 noteTool 记证据，每轮用 classify 给会话、启动中、进程退出的卡片都标上 project。
 *        在某一列列头开的新任务，tmux 名 → 那一列记在 pins.json，classify 拿它当提示分；开工前的「信任这个文件夹」由 autoTrust 替他点（config 打开就点，开在哪个文件夹都一样）。
 *        digest() 从每次交付里取一句结论和要你做的事；中英文状态标记（如【待跟进】或 [Needs you]）优先于正文判断。
 *        换了端口、数据目录或主目录就自认是试验场：不碰 Ghostty（「去终端」只记一行 focus … dry）、不发系统通知。
 *        watchGone 判「一起退出」（10 秒内 ≥ 3 个窗口的进程没了、不是总控台自己停的）：连闲着的一起记成 lost（同一个 crash 编号），当场写 <数据目录>/crash/<时间>/ 快照；
 *        记成 lost 那一刻进程确实没了（ESRCH）、登记里有 startedAt，就在归档条目里记 deadPid / deadStart（号和登记的 startedAt）：scanNow 遇到同号、同起始时间的旧登记不算活着（号被别的进程占了也不复活）；拿不准（进程还活着 / EPERM / 没 startedAt）不记，照旧。
 *        归档保存原账号；接回先核账号可用，再包启动命令，Code Mode 位于账号层内。
 *        首次监听后先补记重启批，再刷 live.json。重启批默认静默。放出后等收件人上墙再投。
 *        /api/crash 的 restore 让 restoreLoop 一个一个接回（看负载、每个隔一阵、总管 / 负责人先），/api/state 的 crash 给界面画横幅。
 *        归档的会话由 purgeSessionTmp 清它在 /tmp/claude-<uid> 下的临时目录：删掉的当场清，留着的归档满 3 天清。
 *        config 的 archiveKeepDays 打开时（12/12）：归档列表只显示这几天内的；purgeDeleted 每 12 小时交给 archive-expire.mjs 一轮：满 8 天的条目删掉，Claude 记录挪到 archiveColdDir（冷盘挂着才挪，不删），其余 provider 只删条目。
 *        suggestLoop 每 2.5 秒读一遍空闲 tmux 会话的屏幕（capture-pane -e，只读），交给 suggest.mjs 取灰字建议和「下一步 1/2/3」，挂在 /api/state 的 suggest 字段上；它们不进对话记录。
 *        limitsLoop 每 30 秒让 limits.mjs 汇总一遍各订阅的周额度（Codex 读它的记录，只在 codex 打开时；Claude 读状态栏取数脚本存在 <数据目录>/limits 的文件），挂在 /api/state 的 limits 字段上，顶栏右上角显示；Claude 条目带上 config.json accounts 里登记的名字（name），和新任务的账号下拉同名。
 *        limits 里还有 gemini：Gemini API 预付余额的估算（<数据目录>/limits/gemini-balance.json 人读的锚点 − config.json geminiLedgers 账本里锚点之后的花费），没有锚点就是 null。
 *        11/28 又加三格：agy（Antigravity 订阅的 5 小时 / 周额度，读 <数据目录>/agy/*.tap.json，config 的 antigravity 打开才读）、anthropic（Claude Console 预付余额的估算，锚点 anthropic-balance.json − anthropicLedgers，可带赠金和过期时间）、
 *        droid（Factory 每月的券用掉的 credits，锚点 droid-credits.json + ~/.factory/sessions 的 tokenUsage.factoryCredits，config 的 droid 打开才读）；没有数据都是 null。
 *        /api/new 先过 route.mjs：开窗口的一方（比如总指挥窗口）声明档位 heavy / standard / light，服务翻成 --model / --effort 再交给 newSession，写错的档位拦下、不开窗口；不声明档位就沿用 settings.json 的默认（界面「新任务 → 默认」走这条）。声明了档位的，应答带 route，日志记一行 route。
 *        /api/new 带了 brief（七栏派活单）的再过 route.mjs 的 briefNew：缺栏、空白、只写「无」、派给和 tier / model 对不上都拒开（日志 brief … reject），齐了按固定版式拼在 prompt 前面（应答带 brief: true，日志 brief … ok）；没带 brief 的一字不差照旧。
 *        Auto 选档第一步（12/9，只记录）：config 的 autoTier 打开时，他本人（带 Origin 或走手机远程端口）开的 Claude 窗口、任务不空、没写 tier / brief 的，开窗成功后不 await 地问一次 claude -p（haiku，route.mjs 的 tierArgs）该是哪一档，
 *        答案只写 <数据目录>/auto-tier.jsonl（任务文字只落 sha256 前 12 位，另记开窗钟点和登记名当找回原话的指针）和日志 autotier 一行，开法一点不变。15 秒到点 SIGTERM、再 0.5 秒 SIGKILL；失败冷却 30 秒；同一段文字 10 分钟复用；同时最多问两个。见 askTier / shadowTier。
 *        FIX-1（11/24 返修）起，请求另带的 prompt 里又写了一张派活单、派活单加 prompt 超过 14000 字节（BRIEF_MAX），也拒；判断都在 briefNew 里，这里只把 prompt 递过去。
 *        每个 Claude 会话记着它最近一条真回复的 model 和 effort（对话记录里每条 assistant 消息自带，跟着 /model、/effort 走），卡片右上角的模型胶囊显示它；Codex 会话用开窗口时给的值。
 *        启动时读一次数据目录里的 config.json（CONFIG）：项目表交给 useRules；autoTrust、codex、droid、autoTidy、tidyJudge、autoTier 六个开关默认关。
 *        autoTidy 打开时，watchTidy() 把「已经交付、歇着、没人在等、没人再理」的会话交给 archiveSession 自动收工（tidyDue 定哪些，tidyVerdict 定删还是留）；
 *        tidyJudge 也打开时，无需处理的交付安静 4 小时，askJudge 用 ./judge.mjs 的参数跑一次 claude -p（haiku）读它最后那段交付：做完了就收，还有要你定的事就不收、卡片改成待跟进（applyJudged）；11/17 car5 起四条线到点都先问、只有 done 才收（它自己还有后续、要你定、判不出来都不收），答案落盘 judged.json；
 *        「你点过审完了」由界面经 /api/processed 告诉它（map 新增 / clear 撤销），落盘 processed.json（重启读回；会话离墙后留 7 天，窗口关掉重开还在），界面每次载入、服务换了一台（重启）时也重发一遍；
 *        /api/state 的 processed 再发回给每个页面（只给墙上的、和现在这一次交付对得上的），所以在一台上点了「审完了」，另一台下一拍也算处理过。
 *        架构视图（谁归谁管）：apply() 从主线记录里记下别的窗口发来的每条消息（按发信人累计）、他本人开了几轮、这一轮是谁开的、上下文多大；
 *        Track.tick 给在跑的会话数正在跑的子 agent；/api/new 当场记下是哪个会话开的窗口（spawn.json：带 Origin 的是他本人，不记；body.from；否则按端口用 lsof 认）；
 *        出 /api/state 时 orgView() 把发信人认成活会话的 sid（先按进程号 + 开的时间，再按名字且唯一），交给 org.mjs 的 buildOrg()，挂在 org 字段上；
 *        认不出、但有进程号的发信人做成 gone 项（sid 'gone:<pid>'）一起交进去，前任归档以后它带的窗口照样跟着岗位归现任（handed）。
 *        「这一轮改了哪些文件」和撞车提示：apply() / applyCodex() 把改文件的工具（Edit / Write / MultiEdit / NotebookEdit、Codex 的 apply_patch 补丁头）交给 noteWrite 记下；
 *        出状态时 markWrites() 给每个会话挂 wrote / wroteMore（这一轮写过的文件，新的一轮开始才清）和 collide（30 分钟内墙上另一个会话也往同一个 git 仓库里写过；仓库 = 最近一层有 .git 的上级文件夹，只用 existsSync，不起 git）。
 *        seat-history.json 保留点名岗位的进程时代；归属跨拍裁剪，启动按日志核验后恢复。
 *        手机远程的预览（/api/remote/preview、/rp/<钥匙>/）：只给这个会话交付里写到的文件；一个路径只解析一次（rpResolve：先按字面规整、再取真身，大小写和 firmlink 别名收成一种写法），
 *        主目录和它的上层按 dev+ino 认；钥匙绑真身和 dev+ino，GET 时按 O_NOFOLLOW 打开、核同一个文件再从这个 fd 发；PDF 按附件发；拒绝日志里的钥匙换成 <key>。
 *        图集列完以后 rpBind() 把工作目录钉在核过的文件夹上（chdir + 核「.」的 dev+ino），按文件名逐张打开、钥匙绑打开出来的 dev+ino，再换回原来的目录（11/24 ng 车）。
 *        手机「作品」（12/16）：远程的 /api/works 不带本机路径（worksRemote，带 s=<scannedAt> 没换过只回状态；是不是同一个文件看编号 f，12/28）；/wk/<id>.jpg 远程认设备凭证、只发作品索引里的；
 *        POST /api/remote/work 按作品 id 发原件的钥匙网址（workFile：规矩同 rpFile，留的副本只认 works/keep 下的），钥匙和远程预览同一套（rpKey / rpServe）。
 *        GET /rp/…?w=480 给一张最长边 480 的 JPEG（12/22，./smallpic.mjs）：钥匙到 rpOpen 的每一道都过了才做，从核过的 fd 做，等完再核一次钥匙；做不了的回原图，有没有 x-rp-small 头分得出来。
 *        GET /api/usage 共用一份扫描缓存。usageRemote 隔离扫描报错和标签中的路径。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
// 只读 ~/.claude/sessions（会话登记）和 ~/.claude/projects（对话记录），不读终端画面（弹着选择框的会话除外）。
// 只监听 127.0.0.1；所有接口要带口令（.token），别的网页调不了。
import http from 'node:http';
import http2 from 'node:http2';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseShellPath, parseMarkedPath, PATH_MARK, mergePath, refindPath, fallbacks, pickBin } from './binpath.mjs';
import { parseBootId, parseBootAt, oldRegistration, classifyArchive, parseLive, snapshotItems, endedNames, rebootPlan, rebootBars, resumeRank, pressureGate, resumeOutcome, breakerStep, autoNext, resumeOn } from './reboot.mjs';
import { parseSuggest, promptEmpty, parseAskScreen, askPick, askOnScreen, askSame, askBoxKey, askBoxSame } from './suggest.mjs';                                   // 输入框上的灰字建议和「下一步 1/2/3」（只从屏幕读）
import { codexLimits, claudeLimits, geminiLimits, agyLimits, agyKeepFile, anthropicLimits, aigwLimits, droidLimits, slimDroidApi, droidApiLimits, shapeKeys, purgeTaps, limitPins, parseLimitsPin, TAP_PREFIX } from './limits.mjs';            // 顶栏右上角的各订阅周额度（Codex 读它自己的记录，Claude 读状态栏取数脚本存的文件），和 Gemini API 余额的估算
import { noteTool, classify, pinnable, useRules } from './projects.mjs';
import { agyStatus, agyReject, paneBeat, fixRegAt, pidGone, runBounded, LIST_DEADLINE_MS, LIST_KILL_MS, agyArgs, agySettings, agyTrustScreen, parseAgyModels, groupAgyModels, agyUserText, agyText, agyTs, transcriptCandidates, agyStepLine, agyEdit, AGY_BUSY } from './agy.mjs';
import { judgeArgs, judgeModelOf, judgeInput, parseJudge, failReason, VERDICTS, WAIT_ONS, waitOnArgs, parseWaitOn } from './judge.mjs';             // 自动收工收之前看一眼：问小模型什么、答案怎么认
import { FirstBook, plainTitle } from './firstprompt.mjs';                                                     // 开窗口时的第一句话（手机墙标题兜底，12/4）
import { routeNew, briefNew, parseDroidModels, droidPick, tierArgs, tierInput, parseTier, autoEligible, autoWatch, AUTO_WATCH_PICKED, autoTierOn, autoOpen, tierMemo, compactAt, shouldPokeAfterPost } from './route.mjs';                               // 新窗口用哪个模型、多大强度：调用方声明档位，这里翻成参数；带了派活单（brief）的，七栏核过再拼进 prompt
import { parseAccounts, parseFallback, pickDefault, parseAcctAuto, pickAcctAuto, autoTrack, accountState, wrapLaunch, wrapBackground, loginLabel } from './accounts.mjs';   // 新任务选账号：token 在钥匙串里，开会话时由一层 zsh 读出来     // 认会话属于哪个项目（按它动过的文件夹 + 标题 + 在哪一列开的）
import { smallPics, wantSmall, SMALL_PX } from './smallpic.mjs';                                                  // 手机看图时的小图（/rp/…?w=480，12/22）
import { startPreview, kindOf, mimeOf, readText, serveFile, listGallery, canon, isTop, homeIds, idOf } from './preview.mjs';                                // 正文里的 HTML 点开在总控台里看（另一个端口，只读）
import { buildOrg } from './org.mjs';
import { parseStanding, readStanding, standingRole, missingLines, presentIds } from './standing.mjs';
import { parkMode, parkRound, scanTimers, waitOnRecord, PARK_ROUND_MS } from './park.mjs';   // 闲窗口停放的影子阶段（12/13）：只判会停谁、只写日志
import { parseArchiveConf, archiveShown, runExpire, expireLine, budgetLine, shouldRetry, coldLine, coldTestPath } from './archive-expire.mjs';   // 归档只留 archiveKeepDays 天；满 8 天的 Claude 记录挪到冷盘（12/12）
import { pathsIn, RP_TTL, RP_KEEP, rpKeyOk, hiddenPath, parseHidIdle, pushWould, parseApns, pushToken, pushEnv, pushKinds, pushItems, pushPayload, apnsJwt, apnsVerdict, parseRemote, gate, allowed, checkDevice, newCode, useCode, newDevice, loadDevices, PAIR_HTML, PAIR_MS } from './remote.mjs';   // 远程准入、配对和推送纯规则
import { parseUpdateConf, createUpdater } from './update.mjs';               // 公开安装包检查新版本、自动下载（只连 github.com，config 的 updateCheck / autoUpdate）
import { parseAudio, createTranscriber, runGroup, voiceEnv, voiceSetup, parseVoiceHotwords, hotwordArg, sweepVoice, MAX_BODY, TOO_LONG, BUSY } from './transcribe.mjs';           // 手机录音转文字：手机只录、传上来，转写在这台 Mac 上本地做（vidscribe，不联网不花钱）
import { qrSvg } from './qr.mjs';                                               // 配对链接画成二维码（零依赖）
import { buildReport, buildRemain, readTapFiles, loadCache } from './usage.mjs';                        // 顶栏「用量」：每天用了多少 token、按官方 API 价折合多少美元（读记录的活在子进程里做）
import { loadWorks, worksView, parseWorksConf, THUMB_RE } from './works.mjs';                            // 顶栏「作品」：各窗口交付过的图 / 视频 / 网页（扫记录、做缩略图的活在子进程里做）
import { parseAutoConfig, autoArgs, autoInput, parseAuto, hardStop, autoMessage, isAutoPrompt, autoBlock, quotaHold, KW_TEXT, isKeepWarm, parseKeepWarm, keepWarmDue, kwPaneGate } from './autopilot.mjs';   // 自动续跑：哪些窗口能替他把灰字建议发出去、先问小模型                                         // 架构视图：哪个窗口归哪个窗口管（规则全在那里，这里只备料）
import { frame, neutralize, isFyi, boxEmpty, gateReason, resolveTarget, senderCheck, findSender, keyedLock, takeHeld, RateBook, RelayGate, RelayQueue, RELAY_PENDING_MAX, relayLine, appendLog, parseRelayConf, isRelayText, turnKind } from './relay.mjs';   // 窗口之间转发：认发件人、清理正文、什么时候能打字

const HOME = os.homedir();
const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.CCBOARD_PORT || 4747);
const PREVIEW_PORT = Number(process.env.CCBOARD_PREVIEW_PORT || PORT + 1000);   // 预览页的端口：另一个源，页面里的脚本碰不到总控台
const SESS_DIR = path.join(HOME, '.claude/sessions');
const PROJ_DIR = path.join(HOME, '.claude/projects');
const DATA = process.env.CCBOARD_DATA || path.join(HOME, 'Library/Application Support/cc-board');
fs.mkdirSync(DATA, { recursive: true });
const TOKEN_FILE = path.join(DATA, '.token');
const ARCHIVE_FILE = path.join(DATA, 'archive.json');
const DELETED_DIR = path.join(DATA, 'deleted');
const UPLOAD_DIR = path.join(DATA, 'uploads');          // 粘贴 / 拖进来的附件存这里，30 天后清
const VOICE_TMP = path.join(DATA, 'voice-tmp');                 // 转写时的临时文件夹（每次一个，转完删）
const UPLOAD_LOG_EXT = new Set(['.jpg', '.jpeg', '.png', '.heic', '.heif', '.gif', '.webp', '.tiff', '.tif', '.bmp', '.mov', '.mp4', '.m4v', '.pdf', '.txt', '.md', '.csv', '.json', '.zip', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.key', '.pages', '.numbers', '.m4a', '.mp3', '.wav']);   // 远程上传的日志只记这些扩展名，别的记 other
const LIMITS_DIR = path.join(DATA, 'limits');           // statusline-tap.mjs 在各个 Claude 会话里取走的额度，一个会话一个文件
const LIMITS_MS = Number(process.env.CCBOARD_LIMITS_MS) || 30000;   // 额度半分钟读一遍：它按「周」算，不用比这更勤
const GRACE = 8000;                      // 归档后这么久才真的停进程，期间可以撤销
const KEEP_DELETED_DAYS = 30;
const TAIL_FIRST = 4 << 20, TAIL_MAX = 48 << 20;
const STALL_MS = Number(process.env.CCBOARD_STALL_MS) || 20 * 60000;   // 显示在运行、却这么久没有任何新记录 = 可能卡住了（实测正常干活最长安静约 11 分钟）
// 不是「你平时用的那一份」（换了端口、换了数据目录或换了主目录）就当成试验场：不碰 Ghostty、不发系统通知。
// 这是它自己的默认行为，不靠调用的人记得带开关。
const REAL_HOME = (() => { try { return os.userInfo().homedir; } catch { return HOME; } })();
const SANDBOX = HOME !== REAL_HOME || PORT !== 4747 || path.resolve(DATA) !== path.join(REAL_HOME, 'Library/Application Support/cc-board');
const READONLY = process.env.CCBOARD_READONLY === '1';                 // 只读：所有会改东西的接口一律拒绝，也不往数据目录写（拿真实会话预览时用）
const USAGE_FILE = path.join(READONLY ? os.tmpdir() : DATA, READONLY ? `ccboard-usage-cache-${crypto.createHash('sha1').update(path.resolve(DATA)).digest('hex').slice(0, 10)}.json` : 'usage-cache.json');   // 每天用量的小计缓存；只读服务不写数据目录，放临时目录，文件名按数据目录定（同一份数据的只读实例共用一份，不按进程号越积越多）
const USAGE_MIN_MS = Number(process.env.CCBOARD_USAGE_MS) || 60000;  // 两次扫描至少隔这么久（扫的是增量，通常几秒；第一次全量约 30 秒–几分钟）
const USAGE_KILL_MS = 15 * 60000;                                    // 子进程跑超过这么久就停掉（只停自己起的这一个）
const WORKS_LIVE = path.join(DATA, 'works');
// 作品索引、缩略图、留的那份。只读服务不写数据目录：线上那份索引在就直接读它、自己不扫（12/14 审查：不然它会把真记录再扫一遍、往系统临时目录拷东西）；
// 没有线上那份（上线前拿真记录预览）才扫到系统临时目录，而且不留副本（--keep-mb 0）
const WORKS_DIR = !READONLY || fs.existsSync(path.join(WORKS_LIVE, 'index.json')) ? WORKS_LIVE : path.join(os.tmpdir(), `ccboard-works-${crypto.createHash('sha1').update(path.resolve(DATA)).digest('hex').slice(0, 10)}`);
const WORKS_SCAN = !READONLY || WORKS_DIR !== WORKS_LIVE;
const WORKS_MIN_MS = Number(process.env.CCBOARD_WORKS_MS) || 60000;  // 两次扫描至少隔这么久（增量，通常一两秒；第一次全量约 30 秒，缩略图分几趟做完）
const WORKS_EVERY_MS = 20 * 60000;                                   // 没人打开也每 20 分钟扫一次：scratchpad 里的图窗口一收就没了，要趁它还在留一份
const WORKS_KILL_MS = 10 * 60000;
// 一个数据目录只许一份能写的服务（11/16 14:23 事故）：窗口环境里继承了线上服务的 CCBOARD_DATA，一份沙盒服务（假主目录、别的端口）照着它起来，
// 它的 tmux 里没有那些窗格，prunePins / pruneSpawns 就把真实的 pins.json、spawn.json 写成了 {}（线上服务 94 秒后写回，没丢东西）。
// 现在：起来前读 <数据目录>/server.json（上一份能写的服务记的端口和进程号）；那个端口不是自己的，它的 /health 又答话、进程号和数据目录都对得上
// = 别的服务正在用这个数据目录，退出（码 3），什么都不写。只读的（CCBOARD_READONLY=1）照常起：它不往数据目录写（见 savePins 等处的 READONLY）。
const SERVER_FILE = path.join(DATA, 'server.json');
const realDir = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
if (!READONLY) {
  let prev = null; try { prev = JSON.parse(fs.readFileSync(SERVER_FILE, 'utf8')); } catch {}
  if (prev && Number.isInteger(prev.port) && prev.port !== PORT && prev.pid !== process.pid) {
    let h = null; try { h = await (await fetch(`http://127.0.0.1:${prev.port}/health`, { signal: AbortSignal.timeout(1500) })).json(); } catch {}
    if (h && h.app === 'cc-board' && h.pid === prev.pid && typeof h.data === 'string' && realDir(h.data) === realDir(DATA)) {
      console.log(`datadir ${new Date().toISOString()} 数据目录 ${DATA} 正被端口 ${prev.port} 的服务（pid ${prev.pid}）用着，这一份不起。要预览就加 CCBOARD_READONLY=1，或者换一个 CCBOARD_DATA（窗口里起沙盒服务先 unset CCBOARD_DATA）`);
      process.exit(3);
    }
  }
}
// 自己单独一个 tmux 服务，不碰用户原有的 tmux 会话。CCBOARD_TMUX_SOCKET（测试用）给一个绝对套接字路径时改用 -S：
// -L 按 TMUX_TMPDIR 找目录，那个目录被删了 tmux 会退回默认的 /tmp/tmux-<uid>/，测试收尾的 kill-server 就打到线上那台（11/16 11:42、12:10 两次全体崩溃）；-S 目录不在只报错
// 11/16 起线上也不用 -L ccboard：默认套接字放在主目录下的 ~/.cc-board/tmux.sock，不在 /tmp/tmux-<uid>/ 里。
// 这样全机那几十份旧测试拷贝（-L ccboard + TMUX_TMPDIR）就算目录被删、退回默认目录，那里也没有线上服务器可杀。
// 测试假主目录下自然是另一个路径；CCBOARD_TMUX_SOCKET 给了就用它。路径不许带引号（「去终端」要把它放进 shell 命令里）
const TMUX_SOCKET = (SANDBOX && process.env.CCBOARD_TMUX_SOCKET) || path.join(HOME, '.cc-board', 'tmux.sock');   // 线上固定用主目录下这个，环境变量只在试验场里认
if (/['"\\]/.test(TMUX_SOCKET)) throw new Error('tmux 套接字路径里不能有引号或反斜杠：' + TMUX_SOCKET);
try { fs.mkdirSync(path.dirname(TMUX_SOCKET), { recursive: true, mode: 0o700 }); } catch (e) { console.log(`tmux ${new Date().toISOString()} 建不了套接字目录 ${path.dirname(TMUX_SOCKET)}：${e.message}`); }
// 每个窗口一台 tmux（P0-0，11/16）：一台服务器死掉只带走一个窗口。新开的（新任务、接回来）住在 <套接字目录>/tmux/<会话名>.sock；
// 11/16 这一版上线之前开的窗口留在 TMUX_SOCKET（tmux.sock）上照常认、不迁移。枚举两处都扫。测试里 TMUX_DIR 跟着 CCBOARD_TMUX_SOCKET 走，也是 -S 绝对路径
const TMUX_DIR = path.join(path.dirname(TMUX_SOCKET), 'tmux');
if (!READONLY) try { fs.mkdirSync(TMUX_DIR, { recursive: true, mode: 0o700 }); } catch (e) { console.log(`tmux ${new Date().toISOString()} 建不了每个窗口的套接字目录 ${TMUX_DIR}：${e.message}`); }
if (!SANDBOX && !READONLY) try { const rd = path.join(path.dirname(TMUX_SOCKET), 'README.txt'); fs.writeFileSync(rd, '这是总控台（cc-board）线上 tmux 的套接字目录。\n每个窗口一台 tmux：tmux/<会话名>.sock（11/16 起新开的）；tmux.sock 是之前开的窗口共用的那一台。不要删这个目录和里面的套接字：删了以后总控台连不上那些窗口。\n看一个窗口：tmux -S ~/.cc-board/tmux/<会话名>.sock ls；老窗口：tmux -S ~/.cc-board/tmux.sock ls（不要用 tmux -L ccboard，那是 11/16 之前的写法）。\ntmux-exit.log 在数据目录里：每台 tmux 是怎么退出的（exit 0 = 自己退的，signal 9 = 被硬杀）。\n'); } catch {}
const sockPath = (name) => path.join(TMUX_DIR, name + '.sock');
// 登录项拿到的 PATH 很短。复制会话环境前只读一次交互配置，保留服务原有的查找顺序。
function loadLoginPath() {
  if (SANDBOX && process.env.CCBOARD_LOGIN_PATH === '0') return '跳过（CCBOARD_LOGIN_PATH=0，只在试验场认），新增 0 个目录';
  const r = spawnSync('/bin/zsh', ['-ilc', `print -r -- "${PATH_MARK}$PATH"`], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, killSignal: 'SIGKILL',
  });
  if (r.error) return r.error.code === 'ETIMEDOUT' ? '没问出 PATH（5 秒超时）' : `没问出 PATH（${r.error.code}）`;
  if (r.status !== 0) return `没问出 PATH（zsh ${r.signal || '退出码 ' + r.status}）`;
  const extra = parseMarkedPath(r.stdout);
  if (!extra) return `没问出 PATH（输出里没有 ${PATH_MARK}）`;
  const base = new Set((process.env.PATH || '').split(':').filter(Boolean));
  // 线上：登录 shell 的顺序排前，窗口里用到的 python3、codex 和他终端里的同一份（审稿第 2 条）。
  // 试验场：服务原来的 PATH 排前，测试放在最前面的假命令不被 path_helper 带进来的真命令盖掉。
  process.env.PATH = SANDBOX ? mergePath(process.env.PATH, extra) : mergePath(extra, process.env.PATH);
  return `新增 ${process.env.PATH.split(':').length - base.size} 个目录`;
}
console.log(`path ${new Date().toISOString()} ${loadLoginPath()}`);
// 起 tmux 的环境：去掉 CLAUDE*（11/16 总控台 App 是从一个 Claude 会话里拉起来的，服务环境里一直带着那个早已不在的会话的变量；
// tmux 服务器起来时把它们带进全局环境，新窗口继承 CLAUDE_CODE_CHILD_SESSION=1 就被当成子会话：不存对话记录、不登记，总控台看不到）。TMUX / TMUX_PANE 同理不往下传
const TMUX_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CCBOARD_)/.test(k) && k !== 'TMUX' && k !== 'TMUX_PANE'));   // CCBOARD_* 同理（11/16 14:23 窗口里继承的 CCBOARD_DATA 让一份沙盒服务写坏了真实数据，cc-board-9e 的 datalock 同样剥）
// Code Mode（11/17 22:3x Khalil 本人要的，khalil-06 定范围）：Claude Code 的实验开关是这个环境变量。只给新任务里勾了开关的那一个窗口、和记录里最后一次是 Code Mode 的接回窗口，
// 不写 settings、不全局开。TMUX_ENV 剥掉了所有 CLAUDE*（规则不改），所以在剥完之后、只对这一个窗口加：套在 claude 的 argv 外面（wrapLaunch 那层 zsh 里面），claude 收到的参数一个不变
const CODE_MODE_ENV = 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';
const withCodeMode = (argv) => ['/usr/bin/env', CODE_MODE_ENV + '=1', ...argv];
const TMUX_EXIT_LOG = path.join(DATA, 'tmux-exit.log');
// 看护：一个脱离会话的 /bin/sh（两次 fork，父进程是 1，服务重启不带走它）让 tmux 留在前台（-D）当它的子进程，wait 拿到退出状态写一行日志。
// 分得清：exit 0 = tmux 自己退的（会话都结束了、kill-server、或收到 SIGTERM——tmux 接住 TERM 也按正常退出，这三种分不开）；signal 9 KILL = 被硬杀（kill -9 或内存不够时系统杀的）；
// 别的信号（6 ABRT、11 SEGV）= tmux 自己崩了；exit 非 0 = 出错退出。服务器退了以后收走它的套接字（名字只有它用）
const WATCH_SH = 'tm=$1; sock=$2; name=$3; log=$4\n' +
  'trap "" HUP INT\n' +
  '"$tm" -D -S "$sock" </dev/null >/dev/null 2>>"$log" &\n' +
  'pid=$!\n' +
  'echo "$(/bin/date +%Y-%m-%dT%H:%M:%S%z) start $name pid=$pid" >> "$log"\n' +
  'wait "$pid"; st=$?\n' +
  'if [ "$st" -gt 128 ]; then how="signal $((st-128)) $(kill -l $((st-128)) 2>/dev/null)"; else how="exit $st"; fi\n' +
  'echo "$(/bin/date +%Y-%m-%dT%H:%M:%S%z) end $name pid=$pid $how" >> "$log"\n' +
  '"$tm" -u -S "$sock" list-sessions >/dev/null 2>&1 || /bin/rm -f "$sock"\n';   // 这个套接字上已经没有服务器在应答才收
const WATCH_SPAWN = '/bin/sh -c "$1" ccb-watch "$2" "$3" "$4" "$5" </dev/null >/dev/null 2>&1 &';   // 外面这层马上退出：看护被 1 号进程收养
// 自动收工的四条线（autoTidy 打开时；smart 线还要 tidyJudge）。11/13 的需求：做完的窗口常常没人去关，要自动判断一个窗口是不是已经结束。
const TIDY_FAST_MS = Number(process.env.CCBOARD_TIDY_FAST_MS) || 10 * 60000;          // 你点了「审完了」之后，它再安静这么久
const TIDY_FYI_MS = Number(process.env.CCBOARD_TIDY_FYI_MS) || 24 * 3600000;          // 无需处理的交付（回给别的窗口的、过程汇报），没人再理它这么久。长期项目的负责窗口大多在回别的窗口，交付总是 fyi：线要跨过一整夜（11/13 定 48 小时；11/15 Khalil 嫌两天前的窗口还挂着，改成 24 小时）
const TIDY_REVIEW_MS = Number(process.env.CCBOARD_TIDY_REVIEW_MS) || 24 * 3600000;    // 待审阅的交付，一直没点「审完了」这么久（11/15 Khalil：「待审阅留 24 小时」）
const TIDY_SMART_MS = Number(process.env.CCBOARD_TIDY_SMART_MS) || 4 * 3600000;       // 无需处理的交付安静这么久，先让小模型看一眼（tidyJudge）：做完了就收，不用等满 TIDY_FYI_MS（11/15 Khalil：「交付了，4 个小时就可以关了」）
// 会话的临时目录：Claude Code 给每个会话一个 <CLAUDE_TMP>/<工作目录编码>/<会话号>/（scratchpad、后台命令的输出、贴进来的图）。
// 归档后它没人管，一个会话能留几百 MB（11/15 已归档的 23 个共 2.5 GB）。删掉的会话当场清；留着的归档这么久以后清，期间接回来还能用。
// 试验场默认指向假主目录里：测试忘了设也碰不到真的 /tmp。
const CLAUDE_TMP = process.env.CCBOARD_CLAUDE_TMP || (SANDBOX ? path.join(HOME, '.claude-tmp') : '/tmp/claude-' + process.getuid());
// 工作目录在某个会话的 scratchpad 里 = 别的窗口起的测试探针。<CLAUDE_TMP>/<工作目录编码>/<会话号>/scratchpad/…，/tmp 在 macOS 上登记成 /private/tmp
const probeCwd = (cwd) => typeof cwd === 'string' && [CLAUDE_TMP, '/private' + CLAUDE_TMP].some((t) => cwd.startsWith(t + '/') && /^\/[^/]+\/[^/]+\/scratchpad(\/|$)/.test(cwd.slice(t.length)));
const KEEP_TMP_MS = Number(process.env.CCBOARD_KEEP_TMP_MS) || 3 * 86400000;
// 架构视图（谁归谁管）用的几个数
const SIDE_MS = 5000;                     // 在跑的会话多久读一次 subagents 文件夹（数子 agent、看「卡住了」）
const SUB_RECENT = 90000;                 // 子 agent 的记录 90 秒内有改动 = 还在跑
const PEER_MAX = 24;                      // 一个会话最多记 24 个发信人，超了丢最久没动静的
const CHIEF_MS = Number(process.env.CCBOARD_CHIEF_MS) || 10000;     // config 里 org.chief 那个文件最多每 10 秒重读一次
const CALLER_MS = 1500;                   // /api/new 认调用方（lsof + ps 往上走）整个过程的时限
const LSOF = process.env.CCBOARD_LSOF || '/usr/sbin/lsof', PS = process.env.CCBOARD_PS || '/bin/ps';   // 测试换掉（和 CCBOARD_SECURITY 一样）

// ───────────── config.json：项目表、自动点信任、Codex ─────────────
// 数据目录里一个文件，启动时读一次（./build.sh update 会重启服务）。没有或读不了就用默认值，记一行日志，不崩。
// 键：projects [{key, name, dir, word}]、neutral、roots（交给 projects.mjs 的 useRules）；autoTrust、codex、autoTidy、tidyJudge（true / false，默认都是 false）；accounts [{id, name}]（accounts.mjs）；
//     org { chief, seats, chiefWords, leadWords, headWords }（架构视图，见 parseOrg）
const CONFIG_FILE = path.join(DATA, 'config.json');
// 架构视图：chief = 点名总管的那个 JSON 文件（~ 或 / 开头；读它的 session_id 和 generation）；chiefWords / leadWords / headWords = 名字或标题里带什么字算总管 / 负责人 / 分支负责人（正则原文，不分大小写）
// headWords（11/17）：「X负责人」，X 是一个汉字、不是「总」（增长负责人、设计负责人），或英文 head of；去掉它以后还带 leadWords 的照旧是负责人，见 org.mjs
//   11/17 22:xx（khalil-49）加第三种：标题以「<至少两个汉字的话题>分支」结尾（后面可以跟 交接 / 接手 / 开工 / 接班），话题不是 git 用语（合并、清理、切到、主…分支）。
//   起因：当晚总指挥开出去的几条分支，标题只写到「…分支」、没有「负责人」三个字，一条也没被认出来，有一条还被画到了它自己手下的窗口下面。
// seats（11/17 khalil-49）：{ 项目 key: 文件路径 }，文件点名这个项目的现任负责人（见 seatsNow）。写错的那一条丢掉、记进 seatsBad，不让整份 config 不用：架构图出错不该连累开窗口。
const BRANCH_TAIL = '(?<=[\\u4e00-\\u9fff]{2})(?<!合并|合进|合入|并入|清理|删除|删掉|切换|切到|新建|新开|拉取|拉出|推送|远程|本地|临时|功能|特性|发布|开发|修复|热修|上线|回滚|[主旧切删拉推建合])分支(?=\\s*(?:交接|接手|开工|接班)?\\s*$)';
const ORG_DEF = { chief: '', seats: {}, seatsBad: 0, standing: {}, standingBad: 0, chiefWords: '总管|chief of staff', leadWords: '总指挥|负责人|(?:^|[^a-z])lead(?:$|[^a-z])', headWords: '(?<=[\\u4e00-\\u9fff])(?<!总)负责人|head of|' + BRANCH_TAIL };
function parseOrg(o) {                   // 写错了就抛出去，和别的键一样：整份 config 不用，记一行日志
  if (o === undefined) return { ...ORG_DEF };
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('org 要是一个对象');
  const out = { ...ORG_DEF, seats: {}, seatsBad: 0, standing: {}, standingBad: 0 };
  if ('seats' in o) {                    // 宽松：整段不是对象、某一条 key / 路径写错，都只丢掉那些，照旧按字样认负责人
    const v = o.seats;
    if (!v || typeof v !== 'object' || Array.isArray(v)) out.seatsBad = 1;
    else for (const [k, f] of Object.entries(v)) {
      if (/^[a-z][a-z0-9_.:-]{0,63}$/i.test(k) && typeof f === 'string' && /^(?:~\/|\/)./.test(f)) out.seats[k] = f; else out.seatsBad++;
    }
  }
  // standing：{ 岗位名: 名单文件 }，名单里的会话不自动收工（见 standing.mjs）。宽松同 seats：写错的那条丢掉、记进 standingBad
  if ('standing' in o) { const p = parseStanding(o.standing); out.standing = p.standing; out.standingBad = p.bad; }
  if ('chief' in o) {
    if (typeof o.chief !== 'string' || (o.chief && !/^(?:~\/|\/)./.test(o.chief))) throw new Error('org.chief 要是 ~/ 或 / 开头的文件路径');
    out.chief = o.chief;
  }
  for (const k of ['chiefWords', 'leadWords', 'headWords']) if (k in o) {
    if (typeof o[k] !== 'string') throw new Error('org.' + k + ' 要是正则的字符串');
    try { new RegExp(o[k], 'i'); } catch { throw new Error('org.' + k + ' 不是合法的正则'); }
    out[k] = o[k];
  }
  return out;
}
// Gemini 当 Claude Code 的模型（11/23，Khalil：「我们在 Claude Code 里用 Gemini 的模型……应该在模型列表里可以选」）。外壳还是 Claude Code：
// config.json 的 gemini 写 claude-gemini 外壳脚本的绝对路径，模型下拉里就多出下面这几个；选了哪个，就用
// `GEMINI_MODEL=<它> bash claude-gemini …` 起窗口（脚本自己起转接层、换环境变量、exec claude --model <它>）。不是第三个「交给谁」，别的行为（项目分组、
// 回话、归档）都不变。模型名是写死的白名单：进命令行的只有这几个字，不会是别人传来的任意字符串。
const GEMINI_MODELS = ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen'];
const isGemini = (m) => typeof m === 'string' && GEMINI_MODELS.includes(m);
// gemini 键：脚本路径（绝对路径或 ~/ 开头）。写错只关这一项、日志一行；不写 = 关
function parseGemini(v) {
  if (v == null || v === false || v === '') return '';
  try {
    if (typeof v !== 'string') throw new Error('要是脚本的路径字符串');
    const p = v.startsWith('~/') ? path.join(HOME, v.slice(2)) : v;
    if (!path.isAbsolute(p) || /[\0\r\n]/.test(p)) throw new Error('要是绝对路径（或 ~/ 开头）');
    if (!fs.existsSync(p)) console.log(`config ${CONFIG_FILE}：gemini 指的脚本现在不在（${p}），脚本到位以前 Gemini 模型不出现`);
    return p;
  } catch (e) { console.log(`config ${CONFIG_FILE}：gemini 不用（${e.message}），Gemini 模型不出现`); return ''; }
}
// geminiLedgers 键（11/23，Khalil：「把 Google 的 API 还剩多少钱也放进去」）：记 Gemini 花费的账本路径（.tsv / .jsonl，绝对路径或 ~/ 开头），
// limits.mjs 拿锚点余额减掉它们记的钱。不是数组只关这一项、日志一行；数组里写错的那一条单独丢掉；不写 = 没有账本（有锚点也只显示锚点读数）
// anthropicLedgers（11/28）：顶栏「Claude API」那格（Claude Console 预付余额）的账本，写法和 geminiLedgers 一模一样，同一个解析
const GEMINI_LEDGERS_MAX = 8;
function parseGeminiLedgers(v, key = 'geminiLedgers') {
  if (v === undefined) return [];
  if (!Array.isArray(v)) { console.log(`config ${CONFIG_FILE}：${key} 不用（要是路径数组），余额只减不到花费`); return []; }
  const list = []; let bad = 0;
  for (const x of v) {
    const p = typeof x === 'string' ? (x.startsWith('~/') ? path.join(HOME, x.slice(2)) : x) : '';
    if (list.length < GEMINI_LEDGERS_MAX && p && path.isAbsolute(p) && !/[\0\r\n]/.test(p) && /\.(tsv|jsonl)$/i.test(p)) list.push(path.normalize(p)); else bad++;
  }
  if (bad) console.log(`config ${CONFIG_FILE}：${key} 丢掉 ${bad} 条（要 .tsv / .jsonl 的绝对路径或 ~/ 开头，最多 ${GEMINI_LEDGERS_MAX} 条）`);
  return list;
}
// reviewBatchSec 键（11/25 手表，总管 khalil-4c 定）：【待审阅】推送的合批窗口（秒）。第一件站稳以后等这么久，期间站稳的几件合成一条推送。
// 要是 1–600 的整数；写错只关这一项（用默认 30 秒）、日志一行，不连累整份（同 gemini / limitsPin）；不写 = 默认
const REVIEW_BATCH_DEF = 30;
function parseReviewBatch(v) {
  if (v === undefined) return REVIEW_BATCH_DEF;
  if (Number.isInteger(v) && v >= 1 && v <= 600) return v;
  console.log(`config ${CONFIG_FILE}：reviewBatchSec 不用（要是 1–600 的整数秒），【待审阅】推送照默认 ${REVIEW_BATCH_DEF} 秒合批`);
  return REVIEW_BATCH_DEF;
}
let CONFIG_OK = false;                  // 启动时 config.json 整份用上了没有。没用上（没有、坏了、某个键写错）就一直用默认值，自动续跑重读也不会把它打开（见 autoConf）
const CONFIG = (() => {
  const def = { autoTrust: false, codex: false, droid: false, antigravity: false, antigravityAuto: false, autoTidy: false, tidyJudge: false, autoTier: false, accounts: [], defaultAccount: '', judgeAccount: '', judgeModel: judgeModelOf(), gemini: '', geminiLedgers: [], anthropicLedgers: [], limitsPin: null, accountFallback: null, accountAuto: null, voiceHotwords: [], org: { ...ORG_DEF }, auto: parseAutoConfig(), remote: parseRemote(), apns: parseApns(), update: parseUpdateConf(), reviewBatchSec: REVIEW_BATCH_DEF, relay: parseRelayConf(), archive: parseArchiveConf() };
  let raw; try { raw = fs.readFileSync(CONFIG_FILE, 'utf8'); } catch { console.log(`config ${CONFIG_FILE}：没有这个文件，用默认值`); return def; }
  try {
    const c = JSON.parse(raw);
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error('不是一个 JSON 对象');
    for (const k of ['autoTrust', 'codex', 'droid', 'antigravity', 'antigravityAuto', 'autoTidy', 'tidyJudge', 'autoTier']) if (k in c && typeof c[k] !== 'boolean') throw new Error(k + ' 要是 true 或 false');
    const accounts = parseAccounts(c.accounts);
    // 没选账号时开哪个号（总管 11/17 17:3x）：只认 accounts 里登记过的 id；写错和别的键一样整份不用，不悄悄退回钥匙串当前登录的号
    if ('defaultAccount' in c && !accounts.some((a) => a.id === c.defaultAccount)) throw new Error('defaultAccount 要是 accounts 里登记过的 id');
    const defaultAccount = c.defaultAccount || '';
    // 判官（judge、自动续跑的小模型）用哪个号（11/20 定）：只认登记过的 id，规矩同 defaultAccount；不写就跟 defaultAccount，两个都没有才是钥匙串当前登录的号
    if ('judgeAccount' in c && !accounts.some((a) => a.id === c.judgeAccount)) throw new Error('judgeAccount 要是 accounts 里登记过的 id');
    const judgeAccount = c.judgeAccount || '';
    const judgeModel = judgeModelOf(c.judgeModel);
    if ('judgeModel' in c && judgeModel !== c.judgeModel) console.log(`config ${CONFIG_FILE}：judgeModel 不像模型名，判官照旧用 ${judgeModel}`);
    const gemini = parseGemini(c.gemini);              // 写错只关这一项（同 remote / apns），不连累整份
    const geminiLedgers = parseGeminiLedgers(c.geminiLedgers);   // 同上
    const anthropicLedgers = parseGeminiLedgers(c.anthropicLedgers, 'anthropicLedgers');   // 同上（11/28 顶栏 Claude API 余额）
    const lp = parseLimitsPin(c.limitsPin); if (lp.error) console.log(`config ${CONFIG_FILE}：limitsPin 不用（${lp.error}），额度收起时照默认钉住`);   // 顶栏额度收起时钉住哪几条（11/24 ng 车）：写错只关这一项
    const vh = parseVoiceHotwords(c.voiceHotwords); if (vh.error) console.log(`config ${CONFIG_FILE}：voiceHotwords 不用（${vh.error}），录音转文字只用默认热词`);   // 录音转文字追加的热词（私人的词放这里，不进代码；11/27 FIX-1）：写错只关这一项
    // 默认号到顶才退回哪个号（11/22 Khalil：「我之后新建的任务开到主号」）：写错只关这一项，不连累整份（同 remote / apns）
    const fbr = parseFallback(c.accountFallback, accounts, defaultAccount);
    if (fbr.error) console.log(`config ${CONFIG_FILE}：accountFallback 不用（${fbr.error}），默认号到顶也不退`);
    // 没明说账号的新任务按额度挑号（12/20）：写错只关这一项，退回 defaultAccount + accountFallback 的老规矩
    const aur = parseAcctAuto(c.accountAuto, accounts);
    if (aur.error) console.log(`config ${CONFIG_FILE}：accountAuto 不用（${aur.error}），没选账号的新任务照旧开默认号`);
    const update = parseUpdateConf(c);                 // updateCheck / autoUpdate 不是布尔就抛：整份不用，和 autoTrust 这些键一样
    const org = parseOrg(c.org);
    const auto = parseAutoConfig(c.autoContinue);
    const r = useRules({ projects: c.projects, neutral: c.neutral, roots: c.roots });
    const wkc = parseWorksConf(c.works, r.list); if (wkc.error) console.log(`config ${CONFIG_FILE}：works 不用（${wkc.error}），「作品」照旧一个窗口归一个项目`);   // 「作品」归到哪几个大项目（12/24），写错只关这一项
    const relay = parseRelayConf(c.relay); if (relay.error) console.log(`config ${CONFIG_FILE}：relay 不用（${relay.error}），窗口之间转发关着`);   // 窗口之间转发：写错只关这一项（同 limitsPin），不连累整份
    const arch = parseArchiveConf(c, HOME); for (const e of arch.errors) console.log(`config ${CONFIG_FILE}：${e}`);   // 归档只留 N 天、冷盘：写错只关这一项（同 relay）
    CONFIG_OK = true;
    console.log(`config ${CONFIG_FILE}：${r.list.length} 个项目，autoTrust=${c.autoTrust === true}，codex=${c.codex === true}，droid=${c.droid === true}，antigravity=${c.antigravity === true}，antigravityAuto=${c.antigravityAuto === true}，autoTidy=${c.autoTidy === true}，tidyJudge=${c.tidyJudge === true}，autoTier=${c.autoTier === true}，accounts=${accounts.length}，defaultAccount=${defaultAccount || '无'}，judgeAccount=${judgeAccount || '跟 defaultAccount'}，judgeModel=${judgeModel}，gemini=${gemini ? '开' : '无'}，geminiLedgers=${geminiLedgers.length}，anthropicLedgers=${anthropicLedgers.length}，accountFallback=${fbr.fb ? `${fbr.fb.to}@${fbr.fb.at}%` : '无'}，accountAuto=${aur.auto ? aur.auto.order.map((id) => `${id}@${aur.auto.line[id]}%${aur.auto.hard.includes(id) ? '硬' : ''}`).join('>') + (aur.auto.api ? '（含接口）' : '') + (aur.auto.judge ? '（含判官）' : '') : '无'}，limitsPin=${lp.pin ? lp.pin.length : '默认'}，voiceHotwords=${vh.list.length}，relay=${relay.on ? `on(owner=${relay.owner})` : 'off'}，org.chief=${org.chief || '无'}，org.seats=${Object.keys(org.seats).length}${org.seatsBad ? `（丢掉 ${org.seatsBad} 条写错的）` : ''}，org.standing=${Object.keys(org.standing).length}${org.standingBad ? `（丢掉 ${org.standingBad} 条写错的）` : ''}，autoContinue=${auto.on ? `on(周<${auto.weekMax}% 5h<${auto.fiveMax}% 连续≤${auto.maxRun})` : 'off'}`);   // 检查新版本是开是关另有一行 update …（见下面 updater）
    return { autoTrust: c.autoTrust === true, codex: c.codex === true, droid: c.droid === true, antigravity: c.antigravity === true, antigravityAuto: c.antigravityAuto === true, autoTidy: c.autoTidy === true, tidyJudge: c.tidyJudge === true, autoTier: c.autoTier === true, accounts, defaultAccount, judgeAccount, judgeModel, gemini, geminiLedgers, anthropicLedgers, accountFallback: fbr.fb, accountAuto: aur.auto, voiceHotwords: vh.list, works: wkc, org, auto, update, remote: parseRemote(c.remote), apns: parseApns(c.apns), limitsPin: lp.pin, reviewBatchSec: parseReviewBatch(c.reviewBatchSec), relay, archive: arch };   // remote / apns / limitsPin / reviewBatchSec 写错各自关闭（回默认），不抛
  } catch (e) { useRules(); console.log(`config ${CONFIG_FILE}：读不了（${e.message}），用默认值`); return def; }
})();

function loadToken() {
  try { const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); if (t.length >= 32) return t; } catch {}
  const t = crypto.randomBytes(24).toString('hex');
  fs.writeFileSync(TOKEN_FILE, t + '\n', { mode: 0o600 });
  return t;
}
const TOKEN = loadToken();

// ───────────── 检查新版本（11/22 Khalil：「已经装了的用户不会自动更新……有新 release 就在界面上提示，点一下就能下 dmg」「默认就是最新版本自动下载」）─────────────
// 只有公开 dmg 装的才有 app/.bundle-version（外壳换代码时写的「0.3.7 (12)」）；build.sh 装的（作者本机、一行安装脚本）没有，就不查、不连网。
// 试验场默认不连：给了 CCBOARD_UPDATE_BASE（测试的假服务器）才查，CCBOARD_UPDATE_CURRENT 顶替版本号。只读服务不查（要写 update.json）。
const UPDATE_CUR = (SANDBOX ? process.env.CCBOARD_UPDATE_CURRENT : '') || (() => { try { return fs.readFileSync(path.join(DIR, '.bundle-version'), 'utf8').trim(); } catch { return ''; } })();
const UPDATE_BASE = SANDBOX ? process.env.CCBOARD_UPDATE_BASE || '' : undefined;
const updater = UPDATE_CUR && CONFIG.update.check && !READONLY && UPDATE_BASE !== ''
  ? createUpdater({ current: UPDATE_CUR, dir: DATA, conf: CONFIG.update, ...(UPDATE_BASE ? { base: UPDATE_BASE } : {}), log: (m) => console.log(`${m.replace(/^update /, 'update ' + new Date().toISOString() + ' ')}`) })
  : null;
console.log(`update ${new Date().toISOString()} ${updater ? `on：本机 ${UPDATE_CUR}，autoUpdate=${CONFIG.update.auto}` : `off（${!UPDATE_CUR ? '不是公开安装包' : !CONFIG.update.check ? 'updateCheck=false' : READONLY ? '只读' : '试验场'}）`}`);

// ───────────── 手机远程（11/17 Khalil 14:13：「先在沙盒里把 server.mjs 的 Host 检查、配对、远程权限收窄做出来」）─────────────
// 只走 Tailscale：remote 开着时服务另听 127.0.0.1:<端口+1>（线上 4748），tailscale serve 把 https://<机器>.ts.net 转到那里；4747 照旧只认本机。
// 两个端口分开（11/17 晚，审查 M3 定的 B）：从远程端口进来的一律按远程认；remote 一关，那个端口就没人听。config.json 的 remote 关着时下面这些一个都不起作用。
// 设备表 remote-devices.json（0600）只存凭证的 sha256；配对码只在内存里。只读服务不写设备表（saveDevices 和所有 POST 一样被 READONLY 挡掉）。
const REMOTE = CONFIG.remote;
const REMOTE_PORT_RAW = String(process.env.CCBOARD_REMOTE_PORT || PORT + 1);
const REMOTE_PORT = /^\d{1,5}$/.test(REMOTE_PORT_RAW) ? Number(REMOTE_PORT_RAW) : 0;
const REMOTE_PORT_BAD = !(REMOTE_PORT >= 1 && REMOTE_PORT <= 65535) || REMOTE_PORT === PORT || REMOTE_PORT === PREVIEW_PORT;   // 写错就不听（只是手机连不上），不能把总控台本身带崩
const REMOTE_RETRY_MS = (SANDBOX && Number(process.env.CCBOARD_REMOTE_RETRY_MS)) || 30000;
let remoteDown = '';                       // 远程端口没听上的原因（被占了 / 写错）：不出配对码，「手机」弹层里写出来
if (REMOTE.on) console.log(`remote ${new Date().toISOString()} on：多认 ${REMOTE.hosts.length} 个名字 ${REMOTE.hosts.join(' ')}${REMOTE.why ? '（' + REMOTE.why + '）' : ''}`);
else if (REMOTE.why) console.log(`remote ${new Date().toISOString()} off：${REMOTE.why}`);
const DEV_FILE = path.join(DATA, 'remote-devices.json');
const PRUNE_MS = (SANDBOX && Number(process.env.CCBOARD_PRUNE_MS)) || 120000;   // 真退出须跨三拍与两分钟，试验场调短
const PAIR_TTL = (SANDBOX && Number(process.env.CCBOARD_PAIR_MS)) || PAIR_MS;   // 测试调短；线上固定 10 分钟
let devices = new Map(); try { devices = loadDevices(fs.readFileSync(DEV_FILE, 'utf8')); } catch {}
const devSeen = new Map();                 // 设备号 → 最近一次请求的时间（只在内存，不为它写盘）
let pairing = null;                        // 当前唯一有效的配对码 { hash, exp }
let devDirty = false;                      // 设备表没写进盘（撤销后写盘失败）：定时重试，免得重启后撤销的设备回来
function saveDevices() {                   // 返回 '' = 写好了；否则是错因（不抛）
  if (READONLY) return '';
  try {
    const tmp = DEV_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ devices: [...devices.values()] }, null, 1) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, DEV_FILE);
    if (devDirty) { remoteLog('devices 设备表补写好了'); try { fs.unlinkSync(DEV_FILE + '.stale'); } catch {} }
    devDirty = false; return '';
  } catch (e) { devDirty = true; return String((e && e.code) || (e && e.message) || e); }
}
const DEV_RETRY_MS = (SANDBOX && Number(process.env.CCBOARD_DEV_RETRY_MS)) || 30000;
if (REMOTE.on && !READONLY) setInterval(() => { if (devDirty) saveDevices(); }, DEV_RETRY_MS).unref();
const remoteSaid = new Map();              // 同一种拒绝一分钟最多记一行：撤销后的手机还在轮询时不刷屏
function remoteLog(m, key) {
  if (key) { const t = remoteSaid.get(key) || 0; if (Date.now() - t < 60000) return; remoteSaid.set(key, Date.now()); }
  console.log(`remote ${new Date().toISOString()} ${m}`);          // 这里永远不写配对码、凭证、配对链接
}
// 日志里的请求路径。远程预览的钥匙（/rp/<32 位十六进制>/…）不进日志（11/22 修）：连着 16 位以上的十六进制（含 %xx 写的）一律换成 <key>，
// 不按 /rp/ 开头认：/x/../rp/<钥匙> 这类写法 URL 规整后照样走 /rp/ 路由
const pathOf = (req) => String(req.url || '').split(/[?#]/)[0].replace(/(?:[0-9a-f]|%(?:3[0-9]|[46][1-6])){16,}/gi, '<key>').slice(0, 80);

// ───────────── APNs：通知合批之后才进来，网络和密钥只留在服务层 ─────────────
const APNS = CONFIG.apns;
const APNS_JWT_MS = 40 * 60000, APNS_KEY_RETRY_MS = 10 * 60000, APNS_REQUEST_MS = 10000;
const apnsSessions = new Map();
let apnsKey = null, apnsKeyTask = null, apnsKeyRetryAt = 0, apnsJWT = '', apnsJWTAt = 0;
const pushLog = (m) => console.log(`push ${new Date().toISOString()} ${m}`);
const pushCode = (e) => String(e?.code ?? 'key').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48) || 'key';
if (APNS.on) pushLog(`on：${APNS.keyId.slice(0, 4)}…`);
else if (APNS.why) pushLog('off：' + APNS.why);
async function pushKey() {
  if (apnsKey) return apnsKey;
  if (Date.now() < apnsKeyRetryAt) return null;
  if (apnsKeyTask) return apnsKeyTask;
  apnsKeyTask = (async () => {
    try {
      let raw;
      if (SANDBOX) {
        if (!process.env.CCBOARD_APNS_KEY_FILE) throw Object.assign(new Error(), { code: 'ENOKEY' });
        raw = await fs.promises.readFile(process.env.CCBOARD_APNS_KEY_FILE, 'utf8');
      } else raw = await new Promise((resolve, reject) => execFile('/usr/bin/security',
        ['find-generic-password', '-s', 'cc-board-apns', '-a', APNS.keyId, '-w'], { timeout: 5000 },
        (e, stdout) => e ? reject(e) : resolve(stdout)));
      const b64 = raw.trim();
      if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw Object.assign(new Error(), { code: 'EBADKEY' });
      const key = crypto.createPrivateKey(Buffer.from(b64, 'base64').toString('utf8'));
      if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw Object.assign(new Error(), { code: 'EBADKEY' });
      apnsKey = key; return key;
    } catch (e) {
      apnsKeyRetryAt = Date.now() + APNS_KEY_RETRY_MS;
      pushLog(`off：读不到密钥（${pushCode(e)}）`); return null;
    }
  })();
  try { return await apnsKeyTask; } finally { apnsKeyTask = null; }
}
function apnsSession(host) {
  let session = apnsSessions.get(host);
  if (session && !session.closed && !session.destroyed) return session;
  session = http2.connect(host); apnsSessions.set(host, session); session.unref();
  const discard = () => { if (apnsSessions.get(host) === session) apnsSessions.delete(host); };
  session.on('error', discard); session.on('close', discard);
  session.on('goaway', () => { discard(); session.close(); });
  return session;
}
function apnsRequest(host, token, jwt, payload) {
  return new Promise((resolve) => {
    let req, timer, status = 0, body = '', ended = false;
    const finish = (code, reason = '') => {
      if (ended) return; ended = true; clearTimeout(timer);
      resolve({ verdict: apnsVerdict(code, reason), status: code, reason });
    };
    try {
      req = apnsSession(host).request({ ':method': 'POST', ':path': '/3/device/' + token,
        authorization: 'bearer ' + jwt, 'apns-topic': APNS.topic, 'apns-push-type': 'alert',
        'apns-priority': '10', 'apns-expiration': String(Math.floor(Date.now() / 1000) + 3600) });
      timer = setTimeout(() => req.destroy(Object.assign(new Error(), { code: 'ETIMEDOUT' })), APNS_REQUEST_MS);
      req.on('response', (h) => { status = Number(h[':status']) || 0; });
      req.setEncoding('utf8'); req.on('data', (s) => { if (body.length < 4096) body += s.slice(0, 4096 - body.length); });
      req.on('end', () => {
        let reason = ''; try { const r = JSON.parse(body).reason; if (typeof r === 'string' && /^[A-Za-z]{1,60}$/.test(r)) reason = r; } catch {}
        finish(status, reason);
      });
      req.on('error', (e) => finish(pushCode(e)));
      req.on('close', () => finish('ECLOSED'));
      req.end(JSON.stringify(payload));
    } catch (e) { finish(pushCode(e)); if (req) req.destroy(); }
  });
}
function pushReady() {
  return APNS.on && REMOTE.on && !READONLY && [...devices.values()].some((d) => d.push);
}
let idleUnknownAt = 0;
async function readHidIdleMs() {
  try {
    if (SANDBOX) {
      const file = SANDBOX && process.env.CCBOARD_IDLE_FILE;
      if (!file) return 0;
      const text = (await fs.promises.readFile(file, 'utf8')).trim(), ms = Number(text);
      if (/^\d+$/.test(text) && Number.isSafeInteger(ms)) return ms;
      throw Object.assign(new Error(), { code: 'EBADIDLE' });
    }
    const text = await new Promise((resolve, reject) => execFile('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4'],
      { timeout: 2000 }, (e, stdout) => e ? reject(e) : resolve(stdout)));
    const ms = parseHidIdle(text);
    if (ms != null) return ms;
    throw Object.assign(new Error(), { code: 'EBADIDLE' });
  } catch (e) {
    if (Date.now() - idleUnknownAt >= APNS_KEY_RETRY_MS) { idleUnknownAt = Date.now(); pushLog('idle-unknown ' + pushCode(e)); }
    return null; // 空闲未知时不额外放行
  }
}
// 按设备算载荷（11/25 待审阅）：没声明 review 的设备（老 App 没有 PUSH_REVIEW_* 的字）滤掉 review，滤完是空的就不发这台。
// 同一份载荷的设备归一组，每组记一行 sent / dry。一批里没有 review 时每台都是同一份、只有一组，载荷和日志都和之前一样
function pushGroups(items) {
  const groups = new Map();
  for (const d of devices.values()) {
    if (!d.push) continue;
    const mine = pushItems(items, d.push); if (!mine.length) continue;
    const payload = pushPayload(mine), j = JSON.stringify(payload);
    if (!groups.has(j)) groups.set(j, { payload, key: payload.aps.alert['loc-key'], targets: [] });
    groups.get(j).targets.push({ d, push: d.push });
  }
  return [...groups.values()];
}
async function sendPush(items) {
  if (!pushReady()) return;
  if (SANDBOX && !process.env.CCBOARD_APNS_URL) { for (const g of pushGroups(items)) pushLog('dry ' + g.key); return; }
  if (!pushGroups(items).length) return;                                       // 只有 review、没有一台声明了 review：不读密钥
  const privateKey = await pushKey(); if (!privateKey) return;
  const groups = pushGroups(items);                                            // 读密钥的这一会儿设备表可能变了：按现在的重分
  if (!groups.length) return;
  if (!apnsJWT || Date.now() - apnsJWTAt >= APNS_JWT_MS) { apnsJWTAt = Date.now(); apnsJWT = apnsJwt(privateKey, APNS.keyId, APNS.teamId, Math.floor(apnsJWTAt / 1000)); }
  const jwt = apnsJWT;
  await Promise.all(groups.map(async ({ payload, key, targets }) => {
    const result = await Promise.all(targets.map(async ({ d, push }) => {
      if (devices.get(d.id) !== d || d.push !== push) return false;
      const { token, env } = push;
      const host = (SANDBOX && process.env.CCBOARD_APNS_URL) || (env === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com');
      const r = await apnsRequest(host, token, jwt, payload);
      if (r.verdict === 'drop' && devices.get(d.id) === d && d.push === push) {
        delete d.push; saveDevices();
        pushLog(`drop ${d.id} ${token.slice(0, 8)} ${r.status} ${r.reason}`);
      } else if (r.verdict === 'err') pushLog(`err ${d.id} ${r.status} ${r.reason}`);
      return r.verdict === 'ok';
    }));
    pushLog(`sent ${result.filter(Boolean).length}/${targets.length} ${key}`);
  }));
}

function run(cmd, args, { input, timeout = 15000, env, maxBuffer = 8 << 20 } = {}) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { timeout, maxBuffer, ...(env ? { env } : {}) }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || '').replace(/\n$/, ''), err: String(stderr || (err && err.message) || '').trim() });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}
const osa = (script, args = [], timeout) => run('/usr/bin/osascript', ['-', ...args], { input: script, timeout });
// 转写工具：vidscribe（Qwen3-ASR，本机跑）。选哪个、超时多久由 voiceSetup 定（试验服务才认 CCBOARD_VIDSCRIBE / CCBOARD_VOICE_TIMEOUT_MS，线上永远是下面这个路径和 90 秒）。
// 起进程的环境显式补 PATH（~/.local/bin、/opt/homebrew/bin）和 HF_HUB_OFFLINE：从 Dock / 登录项 / 重启起来的服务只读 ~/.zprofile，PATH 里没有它们，每段录音都会转失败（11/27 FIX-1 M1）。
const VOICE = voiceSetup({ sandbox: SANDBOX, env: process.env, home: HOME });
const VIDSCRIBE = VOICE.bin;
const voiceLog = (m) => console.log(`voice ${new Date().toISOString()} ${m}`);
const transcriber = createTranscriber({ bin: VIDSCRIBE, exec: (cmd, args, o) => runGroup(cmd, args, { ...o, env: voiceEnv(HOME, process.env) }), workDir: VOICE_TMP, timeoutMs: VOICE.timeoutMs, hotwords: () => hotwordArg(CONFIG.voiceHotwords), log: voiceLog });
// 服务上次被杀 / 崩溃 / 重启时，转写进程（自己当组长，不跟着走）和 voice-tmp/v-* 会留下；启动时清掉（11/27 FIX-1 S1）。只读模式不清：它可能和别的服务共用数据目录。
// 什么时候清（FIX-2 N1）：只在 listen 成功以后（下面 server.listen 的回调里调）。同一个端口、同一个数据目录再起一份（外壳 0.8 秒 /health 没答上就会再起）时，第二份会 EADDRINUSE 退出，
// 它在 listen 之前就清的话，会把第一份正在转的那组杀掉、voice-tmp 清空，手机收到「格式读不了」。ps 多取 ppid：只有组长的父进程是 1（launchd 收养）的才是孤儿，活服务起的组长父进程是 node。
const sweepVoiceAtStart = () => {
  if (READONLY) return;
  let ps = ''; try { ps = execFileSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,pgid=,command='], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }); } catch (e) { voiceLog(`sweep 读不了进程表（${String((e && e.message) || e).slice(0, 80)}），只清临时夹`); }
  sweepVoice({ bin: VIDSCRIBE, workDir: VOICE_TMP, psText: ps, log: voiceLog });
};
let TMUX_BIN = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
// tmux 一律按会话找它住的那台：枚举时记下「会话名 → 套接字」；表里没有（刚开出来、枚举还没轮到）就看 tmux/<名字>.sock 在不在，不在才是老的 tmux.sock
const sockOf = new Map();
const sockFor = (name) => sockOf.get(name) || (fs.existsSync(sockPath(name)) ? sockPath(name) : TMUX_SOCKET);
// -u：这一次的 tmux 客户端按 UTF-8 输出。服务环境里没有 UTF-8 locale（LC_ALL / LC_CTYPE / LANG 都不含 UTF-8）时，tmux 客户端会把 -F 格式输出里的 Tab 和中文
// 都换成 _（12/3 私有套接字实测 3.7c：list-panes 出来是 _______%0），窗格认不出、归档报「不是 Claude Code」。-u 只管这一次调用的客户端，不进窗口环境
// （实测带 -u 开的会话里没有 LANG / LC_*），所以不碰「不改脑子」。capture-pane -p、load-buffer、send-keys -l 不带 -u 也原样，一起带上省得分辨。
const tmuxAt = (sock, args, opt) => run(TMUX_BIN, ['-u', '-S', sock, ...args], { ...opt, env: TMUX_ENV });
const tmuxFor = (name, args, opt) => tmuxAt(sockFor(name), args, opt);
// 旧写法 tmux([... '-t', 会话名 ...]) 照样能用：按 -t 后面的会话名找它住的那台（别的补丁、自动续跑还在用这个写法；[7e-2] 的会话开在它自己那台上，守着这一条）。
// 认不出会话名（没有 -t，或 -t 是 %窗格 / $会话号 / @窗口号）的打到老的 tmux.sock 并记一行：新代码别再用这个写法，用 tmuxFor(名字, …) / tmuxAt(套接字, …)
const tmux = (args, opt) => {
  const i = args.indexOf('-t'), t = i >= 0 ? String(args[i + 1] || '').replace(/^=/, '').split(/[:.]/)[0] : '';
  if (t && !/^[%$@]/.test(t)) return tmuxFor(t, args, opt);
  console.log(`tmux ${new Date().toISOString()} 旧写法 tmux(${args[0]}) 认不出会话名，打到老的 tmux.sock`);
  return tmuxAt(TMUX_SOCKET, args, opt);
};
// 给一个新窗口起它自己的那台 tmux：看护先把 tmux -D 起在前台，等它接得通（最多约 5 秒）再在上面开会话。看护起不来就退回不加看护（tmux 自己转后台）、日志写明
async function startServer(name) {
  const sock = sockPath(name);
  try {                                            // detached = 外层 sh 新开一个会话（setsid）：看护不在服务的进程组里，谁对服务的进程组发信号都碰不到它
    const outer = spawn('/bin/sh', ['-c', WATCH_SPAWN, 'ccb-spawn', WATCH_SH, TMUX_BIN, sock, name, TMUX_EXIT_LOG], { env: TMUX_ENV, detached: true, stdio: 'ignore' });
    outer.on('error', () => {}); outer.unref();
  } catch (e) { console.log(`tmux ${new Date().toISOString()} ${name} 看护没起来：${e.message}`); }
  const end = Date.now() + 5000;                    // 按钟点截止：每次探测各自限时 1 秒，机器很忙时也不会挂上几十秒
  while (Date.now() < end) {
    if ((await tmuxAt(sock, ['list-sessions'], { timeout: 1000 })).ok) return { sock, watched: true };   // -D 的服务器起来了、还没有会话：list-sessions 回 0、空输出
    await sleep(100);
  }
  console.log(`tmux ${new Date().toISOString()} ${name} 看护 5 秒内没把 tmux 起来，退回不加看护`);
  return { sock, watched: false };
}
// 开完要站得住（新开的会话偶尔一开就退）：选了号的那层 zsh 先读钥匙串、再 exec claude，claude 那一秒正被自动更新换掉时 exec 落空，会话 1 秒内才退，
// 这时 has-session 早过了，接口照样回 ok，开窗口的一方以为开成了。所以开完先看一次，之后 SETTLE_MS 里每 200 ms 再看一次（新任务因此多等这么久才回）。
// tmux 的回答分三种：在 / 确定没了（找不到会话、服务器不在、套接字文件不在：11/18 tmux 3.7c 实测的三句；11/19 又补两句：会话一开就退、那台 tmux 正关到一半时连上去，
// 回 server exited unexpectedly（话没说完服务器就没了）或 no current target（服务器还在、会话已经没了），自己的套接字上 1000 次里 19 + 5 次）/ 说不准（超时之类）。
// 只有确定没了才回 gone 让调用方重开；说不准的不算退：机器忙时 has-session 超时就重开，会开出两个一样的窗口
const SETTLE_MS = Number(process.env.CCBOARD_SETTLE_MS || 2000);
const RESPAWN_MS = Number(process.env.CCBOARD_RESPAWN_MS || 3000);
const GONE_RE = /can't find session|no server running|\(No such file or directory\)|server exited unexpectedly|no current target/;
const GONE_MSG = '会话一开就退了（claude 可能正在更新），重开一次也没起来，过一会儿再试';
// 用这次重试的命令判断。别的窗口也能刷新 claudeBin。
const claudeGoneMessage = bin => path.isAbsolute(bin) ? GONE_MSG : '找不到 claude：服务的 PATH 里没有，常见安装位置也没有（看 server.log 的 claude 行）';
// 在它自己那台上开会话。-D 会关掉 exit-empty：开完再打开，会话结束（他 /exit）那台 tmux 就自己退，不留空服务器（会话先退了再打开也一样会退，11/16 实测）
async function openSession(name, args) {
  const sv = await startServer(name);
  const r = await tmuxAt(sv.sock, ['new-session', '-d', '-s', name, ...args]);
  const e = await tmuxAt(sv.sock, ['set', '-g', 'exit-empty', 'on']);   // 不论开没开成、看护起没起来都下：没开成时空的 -D 服务器也自己退
  if (!r.ok) return { ok: false, error: 'tmux：' + r.err };
  if (!e.ok) console.log(`tmux ${new Date().toISOString()} ${name} exit-empty 没打开：${e.err}`);
  const settle = Date.now() + SETTLE_MS;
  for (let i = 0; i === 0 || Date.now() < settle; i++) {
    if (i) await sleep(200);
    const h = await tmuxAt(sv.sock, ['has-session', '-t', name]);
    if (h.ok) continue;
    if (!fs.existsSync(path.dirname(sv.sock))) return { ok: false, error: 'tmux 没开出会话（套接字目录 ' + TMUX_DIR + ' 还在吗？）' };   // -S 的目录不在时 new-session 也回 0；目录在就不是它的事（11/18 以前一律这么说）
    if (GONE_RE.test(h.err)) return { ok: false, gone: true, error: '会话一开就退了' };
    if (!i) return { ok: false, error: 'tmux 没开出会话：' + h.err };   // 刚开完那一下就说不准：照以前算没开成，不重开
  }
  sockOf.set(name, sv.sock);
  return { ok: true, sock: sv.sock };
}
// 新会话名：ccb- + 6 位随机。老的 tmux.sock 上和 tmux/ 下都不能已经有它
function newName() {
  for (;;) { const n = 'ccb-' + crypto.randomBytes(3).toString('hex'); if (!fs.existsSync(sockPath(n)) && !panes.some((p) => p.name === n)) return n; }
}
// 新窗口的名字（ListAgents / SendMessage 认的那个，和上面的 tmux 名是两回事；11/24 ng 车）。
// Claude Code 自己起的（登记里 nameSource 是 derived）是「工作目录最后一段的 slug - 2 位十六进制」，只有 256 种：主目录开的窗口全叫 khalil-xx，
// 11/24 线上同时有两对重名（khalil-62、khalil-f3），发给其中一个的消息会落到另一个。总控台开 Claude 会话时自己挑一个同样写法、现在没人用的，
// 用 --name 交给它（2.1.331 实测：登记成 name=它、nameSource=user；两个窗口给同一个名字，Claude Code 照样都登记成这个名字，不替我们去重）。
// 「没人用」= 活着的会话登记（SESS_DIR/<pid>.json，pid 还在）里没有，也不在 nameHold 里（刚开出去、还没登记的先占着）。
// pickName() 从读登记到记进 nameHold 中间没有 await：两个同时进来的 /api/new 拿不到同一个。256 个都占了换 4 位，再换 6、8 位。
const NAME_HOLD_MS = 10 * 60000;
const nameHold = new Map();      // 规整后的名字 → 占到几点（毫秒）
const normName = (n) => String(n || '').trim().toLowerCase().replace(/\s+/g, '-');   // 照 Claude Code 比名字的写法：去两头空白、小写、空白换成 -
// 照 Claude Code 的 derived 名字前半段：工作目录最后一段，前 4 个词，小写，非 a-z0-9 的连成一个 -，最长 40，去掉两头的 -；什么都不剩写 claude
function nameBase(dir) {
  const b = path.basename(String(dir || HOME)).split(/\s+/).filter(Boolean).slice(0, 4).join(' ').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '');
  return b || 'claude';
}
// 这个名字是不是总控台照 derived 的写法起的（nameSource 是 user，但不是他起的）：卡片标题照旧用 AI 起的标题，不写成 khalil-3a
const autoNamed = (name, cwd) => typeof name === 'string' && name.startsWith(nameBase(cwd) + '-') && /^[0-9a-f]{2,16}$/.test(name.slice(nameBase(cwd).length + 1));
function liveNames() {
  const out = new Set();
  let fl = []; try { fl = fs.readdirSync(SESS_DIR); } catch {}
  for (const f of fl) {
    if (!/^\d+\.json$/.test(f)) continue;
    try { const d = JSON.parse(fs.readFileSync(path.join(SESS_DIR, f), 'utf8')); if (d && typeof d.name === 'string' && d.name.trim() && Number.isInteger(d.pid) && alive(d.pid)) out.add(normName(d.name)); } catch {}
  }
  return out;
}
// 挑一个名字并马上占住。want = 接回时原来的名字：现在没人用就还给它（how = orig）
function pickName(dir, want) {
  const now = Date.now();
  for (const [k, t] of nameHold) if (t <= now) nameHold.delete(k);
  const used = liveNames(); for (const k of nameHold.keys()) used.add(k);
  const take = (n, how) => { nameHold.set(normName(n), now + NAME_HOLD_MS); return { name: n, how }; };
  if (want && !used.has(normName(want))) return take(want, 'orig');
  const base = nameBase(dir);
  for (let w = 2; w <= 8; w += 2) {
    const free = [];
    if (w <= 4) { for (let i = 0; i < 16 ** w; i++) { const c = base + '-' + i.toString(16).padStart(w, '0'); if (!used.has(c)) free.push(c); } }
    else for (let k = 0; k < 64 && !free.length; k++) { const c = base + '-' + crypto.randomBytes(w / 2).toString('hex'); if (!used.has(c)) free.push(c); }
    if (free.length) return take(free[crypto.randomInt(free.length)], w === 2 ? 'new' : 'long');
  }
  return take(base + '-' + crypto.randomBytes(8).toString('hex'), 'long');
}
// 老的 tmux.sock 那台的全局环境里要是有 CLAUDE* / CCBOARD_* 变量（服务器是别人从 Claude 会话里起的，或者起在这个修复之前），拿掉（11/16 cc-board-9e envfix、datalock）。启动时一次，之后每分钟一次；已经开着的窗口不受影响。
// 每个窗口一台以后新窗口不再开在它上面（各自那台起的时候环境就是 TMUX_ENV），这里只管老的那台
async function scrubTmuxEnv() {
  if (READONLY) return;       // 只读的预览不改线上 tmux
  try {
    const r = await tmuxAt(TMUX_SOCKET, ['show-environment', '-g']);
    if (r.ok) for (const line of r.out.split('\n')) {
      const k = line.split('=')[0];
      if (line.includes('=') && /^(CLAUDE[A-Z0-9_]*|CCBOARD_[A-Z0-9_]+)$/.test(k) && (await tmuxAt(TMUX_SOCKET, ['set-environment', '-g', '-u', k])).ok) console.log(`tmux ${new Date().toISOString()} 拿掉全局环境里的 ${k}`);
    }
  } catch {}
  setTimeout(scrubTmuxEnv, 60000);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const screenLines = (text, n) => String(text || '').split('\n').map((l) => l.replace(/\s+$/, ''))
  .filter((l) => l.trim() && !/^[\s─━═│┃╭╮╰╯┌┐└┘▔▁]+$/.test(l)).slice(-n).join('\n');

// ───────────── 对话记录 → 状态 ─────────────

function cleanPrompt(t) {
  return String(t || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<\/?pasted_content[^>]*>/g, '')
    .trim();
}

function toolLine(b) {
  const i = b.input || {};
  const base = (p) => (p ? path.basename(String(p)) : '');
  switch (b.name) {
    case 'Bash': return i.description || String(i.command || '').slice(0, 70);
    case 'Read': return '读 ' + base(i.file_path);
    case 'Edit': case 'Write': case 'NotebookEdit': return '改 ' + base(i.file_path || i.notebook_path);
    case 'Agent': case 'Task': return '派子任务：' + (i.description || '');
    case 'Workflow': return '跑多 agent 流程';
    case 'WebSearch': return '搜索：' + (i.query || '');
    case 'WebFetch': return '读网页';
    case 'Skill': return '用技能 ' + (i.skill || '');
    case 'SendMessage': return '给 ' + (i.to || '别的会话') + ' 发消息';
    case 'AskUserQuestion': return '在问你问题';
    case 'Grep': case 'Glob': return '找文件';
    case 'REPL': return i.description || '跑脚本';                   // Code Mode：模型发的一段 JS，description 是它自己写的一句说明
    default: return String(b.name || '').replace(/^mcp__/, '').replace(/__/g, ' · ').slice(0, 50);
  }
}

function userText(d) {
  const c = d.message && d.message.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.filter((x) => x && x.type === 'text').map((x) => x.text).join('\n');
  return '';
}
function isToolResult(d) {
  const c = d.message && d.message.content;
  return Array.isArray(c) && c.some((x) => x && x.type === 'tool_result');
}
// 是不是用户本人打的字（不是别的 agent 发来的、不是斜杠命令、不是任务通知）
function isHuman(d, text) {
  if (isRelayText(text)) return false;                // 别的窗口经总控台转来的（relay.mjs），终端里看着像他打的
  if (d.origin) return d.origin.kind === 'human';
  if (d.turnOrigin) return d.turnOrigin === 'human';
  return !/^\s*</.test(text);
}

function newState() {
  return { files: new Map(), nHuman: 0, nTools: 0, nEdits: 0, title: null, custom: null, prompt: null, promptAt: null, result: null, resultAt: null, finalId: null,
    note: null, noteAt: null, tool: null, steps: 0, turnAt: null, ask: null, queued: null, lastAt: null, done: false,
    open: false, halt: null,            // open = 这一轮还没收尾；halt = 这一轮为什么停了 {kind, text, at}
    model: null, effort: null,          // 最近一条真回复（不是 <synthetic> 报错）用的模型 id 和强度；老版本、不支持强度的模型没有 effort
    codeMode: false,                    // 记录里最后一条 repl-mode 的 replMode（Code Mode，11/17）；一条都没有 = false
    // 架构视图：peers = 别的窗口发来的消息按发信人累计（键 pid|名字 → {pid, name, n, first, last}，毫秒）；human = 他本人开了几轮、最近一轮的时间；
    // turnPeer = 这一轮是别的窗口开的时，是谁开的（{pid, name, at}）；ctx = 最近一条主线真回复的上下文大小（token）
    peers: new Map(), human: null, turnPeer: null, ctx: null };
}
// 别的窗口发来的一条消息（记录里 origin.kind === 'peer'）记到发信人名下。每条都算，不只算开了一轮的那条。
// 记录里的样子：origin { kind:'peer', from:'uds:/tmp/cc-socks/<进程号>.sock', verifiedPeerPid: <进程号>, name:'<它当时的名字>', msg_id, body, … }
// 键是 pid + 名字：窗口改名后名字变了、进程号没变，两条照样在出状态时认成同一个会话、合在一起；进程号被别的窗口重用时名字多半不同，不会混进同一条。
function notePeer(st, d) {
  const o = d.origin || {};
  const pid = Number.isInteger(o.verifiedPeerPid) && o.verifiedPeerPid > 1 ? o.verifiedPeerPid : null;
  const name = typeof o.name === 'string' ? o.name.trim().slice(0, 80) : '';
  if (!pid && !name) return null;
  const at = Date.parse(d.timestamp) || 0, key = (pid || '') + '|' + name;
  let p = st.peers.get(key);
  if (!p) {
    if (st.peers.size >= PEER_MAX) {                 // 满了：丢最久没动静的那个
      let old = null; for (const [k, v] of st.peers) if (!old || v.last < old[1].last) old = [k, v];
      st.peers.delete(old[0]);
    }
    p = { pid, name, n: 0, first: at, last: at }; st.peers.set(key, p);
  }
  p.n++; if (at > p.last) p.last = at; if (at && (!p.first || at < p.first)) p.first = at;
  return p;
}
// 按了 Esc 之后，记录里会多一条 user 消息，内容就是这句标记。它不是你说的话。
const isInterrupt = (text) => /^\s*\[Request interrupted by user/.test(text);
// API 报错在记录里是一条 model 为 <synthetic> 的 assistant 消息，error 字段说是哪一类
function haltOf(d, m) {
  const text = m.content.filter((b) => b && b.type === 'text' && b.text).map((b) => b.text).join('\n').trim();
  // 安全检查拦下这条消息（11/13 Khalil 定单独标出来）：error 是 invalid_request、stop_reason 是 refusal，正文是「<模型>'s safeguards flagged this message」。
  // 11/12 12:00 起本机 22 条 API 报错里 18 条是它。上下文过长也是 invalid_request，但 stop_reason 是 stop_sequence，不能认成它
  const flagged = m.stop_reason === 'refusal' || /safeguards flagged/i.test(text);
  const kind = flagged ? 'flagged' : d.error === 'rate_limit' ? 'limit' : d.error === 'authentication_failed' ? 'auth' : 'error';
  return { kind, text: text.slice(0, 600), at: d.timestamp };
}

function apply(st, d, off) {
  switch (d.type) {
    case 'ai-title': if (d.aiTitle) st.title = d.aiTitle; return;
    case 'custom-title': st.custom = d.customTitle || d.title || st.custom; return;
    case 'repl-mode': st.codeMode = d.replMode === true; return;   // Code Mode：每次保存都写一条，他中途关掉会写 false；只认最后一条（Claude Code 自己读回也是 last-wins）
    case 'queue-operation':
      if (d.operation === 'enqueue' && d.content && !isKeepWarm(String(d.content))) st.queued = { text: String(d.content), at: d.timestamp };
      return;
    case 'user': {
      if (d.isSidechain) return;
      if (isToolResult(d)) {
        if (st.inKw) return;                                 // 保温那一轮里它还是调了工具：结果也不算
        if (st.ask && d.message.content.some((x) => x && x.tool_use_id === st.ask.id)) st.ask = null;
        st.lastAt = d.timestamp; return;
      }
      if (st.idleSubs) {                                   // 收到「闲下来通知」：订阅都算了结（认不出是哪一个，宁可多清：漏判只会让 E13 少拦一次，其余条件照样在）
        const c = d.message && d.message.content, txt = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join(' ') : '';
        if (/Cross-session idle notice/.test(txt)) st.idleSubs = null;
      }
      if (d.origin && d.origin.kind === 'peer') {          // 别的窗口发来的话
        st.inKw = false; st.kwN = 0; st.kwErr = false;       // 有人说话了：保温从头数
        const p = notePeer(st, d);                         // 每条都记到发信人名下（架构视图：谁在给它派活）
        if (!st.open) { st.turnBy = 'peer'; st.turnPeer = p ? { pid: p.pid, name: p.name, at: Date.parse(d.timestamp) || 0 } : null; }   // 它开了这一轮：这一轮交付的是给它的，不是给你的
        if (!st.open) newTurnWrites(st, off);                   // 它开了新的一轮：「这一轮改了哪些文件」从这里重新数；一轮做到一半发来的不算
        return;
      }
      if (d.isMeta || d.isCompactSummary) return;            // 压缩对话时自动写的摘要，不是你说的话
      const text = userText(d);
      // 总控台保温（11/20 khalil-99，见 autopilot.mjs 的 KW_MARK）：只为续缓存打的一句，整轮不算——卡片上的话、交付、状态行、时间、轮数都不动，
      // 只记这一次保温的时间和连着第几次。总管 khalil-4c 11/20 23:07 的条件：它回的那个点不能顶掉卡片上挂着的【待跟进】/【待审阅】。
      // 只在没有一轮开着时认（11/21 1b 审查 M4）：万一插进了正在做的一轮，这一句本身不算（不上卡片、不算轮数），后面的回复照常算那一轮的，不被当成保温的回复吞掉
      if (isKeepWarm(text)) { if (st.open) return; st.inKw = true; st.kwAt = d.timestamp; st.kwN = (st.kwN || 0) + 1; st.kwErr = false; return; }
      const wasKw = st.inKw; st.inKw = false; st.kwN = 0; st.kwErr = false;   // 别的话（他本人、后台通知、斜杠命令）：保温从头数
      if (isInterrupt(text)) {                               // 一轮做到一半被打断：记下来；没在做事时按的 Esc 不算
        if (wasKw) return;                                   // 打断的是保温那一轮：不算停住
        if (st.open) { st.halt = { kind: 'interrupt', text: '', at: d.timestamp }; st.open = false; st.ask = null; }
        st.lastAt = d.timestamp; return;
      }
      const kind = turnKind(text, isHuman(d, text));        // 别的窗口经总控台转来的（relay.mjs）：和他本人一样开新的一轮，但这一轮是别的窗口开的
      if (!kind) {
        if (!/^\s*<(command-|local-command)/.test(text)) { st.turnAt = d.timestamp; st.steps = 0; st.open = true; }   // halt 不清：被后台通知叫醒不等于它真的往下走了
        return;
      }
      st.prompt = cleanPrompt(text); st.promptAt = d.timestamp; st.turnAt = d.timestamp;
      if (isAutoPrompt(text)) { st.turnBy = 'auto'; st.turnPeer = null; }   // 总控台自动续跑发的：卡片上照样显示，但不算他本人说的话（不计轮数、架构视图不算他接手）
      else if (kind === 'relay') { st.turnBy = 'peer'; st.turnPeer = null; }      // 转发的：这次交付是回给别的窗口的，不计他说了几轮；卡片上的「转发自」由界面从抬头里取
      else {
        st.nHuman++; st.turnBy = 'human'; st.turnPeer = null;
        st.human = { n: st.nHuman, last: Date.parse(d.timestamp) || 0 };   // 架构视图：他本人开了几轮、最近一轮什么时候（他接连说话 = 他把这个窗口接过去了）
      }
      st.steps = 0; st.note = null; st.tool = null; st.done = false; st.ask = null; st.lastAt = d.timestamp;
      st.open = true; st.halt = null;
      newTurnWrites(st, off);                                     // 他本人开了新的一轮：上一轮改过的文件到这里才清
      return;
    }
    case 'assistant': {
      if (d.isSidechain) return;
      const m = d.message;
      if (!m || !Array.isArray(m.content)) return;
      if (st.inKw) {                                         // 保温那一轮的回复：只记上下文多大、有没有报错，交付和状态都不动
        if (m.model === '<synthetic>' && d.isApiErrorMessage) { st.kwErr = true; st.inKw = false; return; }   // 报错（额度用完、登录过期）：不再保温，等下一次有人说话
        if (m.model === '<synthetic>') return;                // 别的合成记录（Code Mode 的虚拟调用之类）不算回复
        if (m.usage && typeof m.usage === 'object') { const u = m.usage, c = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((a, k) => a + (Number.isFinite(u[k]) && u[k] > 0 ? u[k] : 0), 0); if (c > 0) st.ctx = c; }
        if (m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence') st.inKw = false;   // 这一轮完了：之后的记录照常
        return;
      }
      if (m.model === '<synthetic>') {                       // 额度用完、登录过期、请求被拒：这一轮到此为止
        if (d.isApiErrorMessage) {
          const h = haltOf(d, m);                            // 同一种错连着报（额度没恢复时每次被叫醒都会再报一遍）算同一次停住，时间记第一次的
          if (st.halt && st.halt.kind === h.kind) st.halt.text = h.text; else st.halt = h;
          st.open = false; st.ask = null; st.lastAt = d.timestamp;
        } else if (d.isVirtual === true) noteVirtual(st, d, m);   // Code Mode 脚本里真正跑的工具（见 noteVirtual）
        return;
      }
      if (typeof m.model === 'string' && m.model) { st.model = m.model.slice(0, 60); st.effort = typeof d.effort === 'string' && /^[a-z]{2,10}$/.test(d.effort) ? d.effort : null; }   // 模型和强度跟着最近一条真回复走：/model、/effort 改了，下一条回复就是新的
      if (m.usage && typeof m.usage === 'object') {          // 上下文多大：这条回复读进去的全部输入（新的 + 缓存读 + 缓存写）；没有 usage 的不记，留着上一条的
        const u = m.usage, c = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].reduce((a, k) => a + (Number.isFinite(u[k]) && u[k] > 0 ? u[k] : 0), 0);
        if (c > 0) st.ctx = c;
      }
      const final = m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence';
      st.halt = null; st.open = !final;                      // 它又开口了 = 这一轮在往下走
      for (const b of m.content) {
        if (b.type === 'text' && b.text && b.text.trim()) {
          const eta = etaIn(b.text); if (eta) st.eta = { at: d.timestamp, mins: eta };   // 它自己报的预计（见 etaIn）：这一轮最新的一行算数
          if (final) {
            st.result = (st.finalId === m.id && st.result) ? st.result + '\n\n' + b.text : b.text;
            st.finalId = m.id; st.resultAt = d.timestamp; st.note = null; st.tool = null; st.done = true;
            st.resultBy = st.turnBy || 'human';             // 这次交付是给谁的：你本人开的头，还是别的窗口
          } else { st.note = b.text; st.noteAt = d.timestamp; st.done = false; }
        } else if (b.type === 'tool_use') {
          st.steps++; if (b.name !== 'Poll') st.tool = toolLine(b); st.done = false; noteTool(st.files, b.input);   // Poll（Code Mode 等后台脚本）不顶掉上一条：卡片上留着 REPL 那句说明
          st.nTools++; if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(b.name)) st.nEdits++;
          if (WRITE_TOOLS.test(b.name) && b.input) noteWrite(st, b.input.file_path || b.input.notebook_path, d.timestamp);   // 这一轮改了哪些文件 + 撞车提示（记录里的时间）
          if (b.name === 'Bash' && b.input) for (const dir of bashWriteDirs(b.input.command, d.cwd)) noteWriteDir(st, dir, d.timestamp);   // Bash 里的 git / 重定向 / cp：只进撞车
          if (b.name === 'AskUserQuestion' || b.name === 'ExitPlanMode') st.ask = { id: b.id, name: b.name, input: b.input || {} };
          if (b.name === 'SendMessage' && b.input) {        // 闲窗口停放（影子）：它自己给别的窗口发过话（E5），订了谁的「闲下来通知」（E13）
            const t = Date.parse(d.timestamp) || 0; if (t > (st.sentAt || 0)) st.sentAt = t;
            if (b.input.notify_when_idle === true && typeof b.input.to === 'string') { if (!st.idleSubs) st.idleSubs = new Map(); if (st.idleSubs.size < 50) st.idleSubs.set(b.input.to.trim().slice(0, 200), t); }
          }
        }
      }
      st.lastAt = d.timestamp;
    }
  }
}
// Code Mode 的虚拟调用（11/17）：模型发的是一个 REPL（input.code 是一段 JS），脚本里真正跑的 Bash / Read / Write / Edit 各自另记一条 assistant：
// model 是 <synthetic>、isVirtual: true、isApiErrorMessage: false、stop_reason 'stop_sequence'，content 里是普通的 tool_use。
// 它们在 REPL 返回之后才一批写进记录（写的先后和时间戳的先后不一定一致），所以只交给计数和「这一轮改了哪些文件 / 撞车」：
// 不碰这一轮的状态（open / done / final / result / halt / ask）和卡片上的当前工具（留着 REPL 的说明）。stop_reason 是 stop_sequence，当成普通回复会被认成「交付了」。
function noteVirtual(st, d, m) {
  for (const b of m.content) {
    if (!b || b.type !== 'tool_use') continue;
    st.steps++; noteTool(st.files, b.input);
    st.nTools++; if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(b.name)) st.nEdits++;
    if (WRITE_TOOLS.test(b.name) && b.input) noteWrite(st, b.input.file_path || b.input.notebook_path, d.timestamp);
    if (b.name === 'Bash' && b.input) for (const dir of bashWriteDirs(b.input.command, d.cwd)) noteWriteDir(st, dir, d.timestamp);
  }
}

// ── 这一轮改了哪些文件（wrote）、两个窗口往同一个仓库里写（collide）──
// 「写」只认改文件的工具：Claude 的 Edit / Write / MultiEdit / NotebookEdit（input.file_path / notebook_path），一次调用算一次（MultiEdit 改五处也是一次）；
// Codex 的 apply_patch 补丁头（*** Add / Update / Delete File:、*** Move to:），一个补丁里每个文件算一次，路径可能是相对 cwd 的。
// Bash 里认得出的写（bashWriteDirs()：git 的写子命令、重定向、tee、cp / mv）只进撞车、不进 wrote：git 命令不说写了哪些文件。sed -i、脚本落盘这类猜不准，不认。
// 子 agent 的写在它自己的记录里（subagents/），这里读不到。
// st.wrote：这一轮写过的文件（写法原样 → { n 写了几次, seq 最后一次是第几个写 }）。新的一轮开始时清：他本人说话（一轮做到一半插话也算）、或别的窗口在上一轮收尾之后发来消息
//           （和 turnBy 同一处）、Codex 他说了新的一句；被后台任务通知、定时任务叫醒不算新的一轮。交付以后照旧留着：待审阅的卡片还要列出那一轮改了什么。
// st.writes：最近写过的文件夹（写法原样 → 记录里那条的时间，毫秒），跨轮次，只给撞车提示用。只按记录里的时间算（服务第一次读尾巴时读到的旧写不算新的），没有时间的不记。
const WROTE_MAX = 20;                                // 给界面最多列这么多个，多出来的只给个数（wroteMore）
const WROTE_KEEP = 1000, WRITES_KEEP = 256;          // 内存里一轮最多记这么多个文件、撞车最多看最近这么多个（一个补丁写几千个文件也不涨内存）
const COLLIDE_MS = Number(process.env.CCBOARD_COLLIDE_MS) || 30 * 60000;   // 两个窗口这么久之内都往同一个仓库里写过 = 撞车（多窗口时最常见的事故；宁可多报，不能漏）
const WRITE_TOOLS = /^(Edit|MultiEdit|Write|NotebookEdit)$/;
// 窗口自己报的「预计多久交付」（11/18 Khalil 定，全局规矩「开工报预计」）：回复里单独一行 `【预计】N 分钟`，N 是从写这一行起到交付还要多久。
// 只认行首（前面只许空白和最多两个 ` 或 *），正文里提到这条规矩、举例写「【预计】20 分钟」的不算；一段话里有几行取最后一行；
// 前面可以带「还要 / 还需 / 再」「约 / ~」；写成范围（20–30 分钟）取大的那头；小时换成分钟；不在 (0, 1440] 的不认（卡片按「今天 / 明天」写钟点，超过一天写不对）。
const ETA_RE = /^[ \t]*[`*]{0,2}【预计】[ \t]*(?:还要|还需要?|还得|再)?[ \t]*(?:约|大约|大概|~|～)?[ \t]*(\d+(?:\.\d+)?)(?:[ \t]*(?:-|–|—|~|～|到|至)[ \t]*(\d+(?:\.\d+)?))?[ \t]*(分钟|分|小时|min(?:ute)?s?|h(?:ours?|rs?)?)(?![A-Za-z])/gm;
function etaIn(text) {
  if (typeof text !== 'string' || !text.includes('【预计】')) return null;
  let out = null;
  for (const m of text.matchAll(ETA_RE)) {
    const n = Number(m[2] || m[1]) * (/^(小时|h)/.test(m[3]) ? 60 : 1);
    if (n > 0 && n <= 1440) out = Math.round(n * 10) / 10;
  }
  return out;
}
// 新的一轮从这里算：「这一轮改了哪些文件」和它报的预计都清掉（被后台任务叫醒、一轮做到一半别的窗口发来的话都不走这里，预计照旧算数）
function newTurnWrites(st, off) { st.wrote = null; st.wroteOver = 0; st.turnOff = off; st.eta = null; }
function noteWrite(st, file, ts) {
  if (typeof file !== 'string' || !(file = file.trim()) || file.length > 1024) return;
  if (!st.wrote) st.wrote = new Map();
  st.wseq = (st.wseq || 0) + 1;
  const w = st.wrote.get(file);
  if (w) { w.n++; w.seq = st.wseq; }
  else if (st.wrote.size < WROTE_KEEP) st.wrote.set(file, { n: 1, seq: st.wseq });
  else st.wroteOver = (st.wroteOver || 0) + 1;      // 超出内存上限的写只计数（这时 wroteMore 按写的次数算，是个约数）
  noteWriteDir(st, path.dirname(file), ts);          // 撞车只看写在哪个文件夹（相对路径的 dirname 照样相对，出状态时再按工作目录补全）
}
function noteWriteDir(st, dir, ts) {
  const at = Date.parse(ts) || 0; if (!at || typeof dir !== 'string' || !dir) return;
  if (!st.writes) st.writes = new Map();
  st.writes.delete(dir); st.writes.set(dir, at);     // Map 按插入先后：最近写的在最后，满了丢最前面（最久没写的）
  if (st.writes.size > WRITES_KEEP) st.writes.delete(st.writes.keys().next().value);
}
// Codex 一次工具调用里补丁头写到的文件。补丁可能直接是 input（apply_patch 工具），也可能包在 exec 的 JS 源码、function_call 的 JSON 参数里（换行是 \n 两个字符）。
// 补丁头只认行首（真换行之后、或 \n 两个字符之后）：源码、grep 命令、说明文字里提到「*** Update File:」的不算
function patchFiles(...xs) {
  const out = new Set();
  for (const x of xs) {
    const s = typeof x === 'string' ? x : x ? JSON.stringify(x) : '';
    if (!s.includes('*** Begin Patch')) continue;
    for (const m of s.matchAll(/(?:^|[\n\r]|(?<!\\)\\n)\*\*\* (?:(?:Add|Update|Delete) File|Move to): ([^\n\r\\"]+)/g)) if (m[1].trim()) out.add(m[1].trim());
  }
  return out;
}
// Bash 里认得出的写在哪个文件夹（11/16 评审：本机 24 小时的真实记录里，撞车 6 段有 4 段只有 Bash 里的 git / cp 才看得出来，合补丁的窗口恰好全靠它）。只给撞车用。
// 认：git 的写子命令（仓库 = -C 给的，或当时所在的文件夹）；重定向 > >>（/dev/ 下的不算）；tee 的文件；cp / mv 的目标（最后一个参数）。
// 「当时所在的文件夹」从这条记录的 cwd 起，跟着命令里的 cd 走；cd 到认不出的地方（带 $、cd -）以后，相对路径和不带 -C 的 git 都不认。
// 先去掉 heredoc 的正文（<<EOF … EOF 里是写进文件、交给 python 的字，不是命令），再按引号分词；带 $ 变量、反引号、通配符的路径猜不准，不认。
const GIT_WRITE = new Set(['add', 'commit', 'checkout', 'switch', 'merge', 'apply', 'am', 'reset', 'rebase', 'cherry-pick', 'revert', 'stash', 'restore', 'rm', 'mv', 'pull']);
const SH_WRAP = new Set(['sudo', 'command', 'env', 'nohup', 'time', 'exec']);
function bashWriteDirs(cmd, cwd) {
  const out = new Set();
  if (typeof cmd !== 'string' || !cmd || cmd.length > 20000) return out;
  const kept = []; let end = null;
  for (const l of cmd.split('\n')) {
    if (end !== null) { if (l.replace(/^\t+/, '').trimEnd() === end) end = null; continue; }
    kept.push(l); const m = l.match(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/); if (m) end = m[2];
  }
  const s = kept.join('\n'), toks = []; let cur = null, q = null;
  const word = () => { if (cur !== null) { toks.push(cur); cur = null; } };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === q) q = null; else if (ch === '\\' && q === '"' && /["\\$`]/.test(s[i + 1] || '')) cur += s[++i]; else cur += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; if (cur === null) cur = ''; continue; }
    if (ch === '\\') { if (s[i + 1] === '\n') i++; else if (i + 1 < s.length) cur = (cur || '') + s[++i]; continue; }
    if (ch === ' ' || ch === '\t') { word(); continue; }
    const op = /^(?:&&|\|\||>>|[;\n|()&<>])/.exec(s.slice(i, i + 2));
    if (op) { if (op[0][0] === '>' && cur !== null && /^\d$/.test(cur)) cur = null; word(); toks.push({ op: op[0] }); i += op[0].length - 1; continue; }   // 2> 的 2 是文件描述符
    cur = (cur || '') + ch;
  }
  word();
  let dir = typeof cwd === 'string' && path.isAbsolute(cwd) ? path.resolve(cwd) : null, w = [];
  const abs = (p, from = dir) => (typeof p !== 'string' || !p || /[$`*?{}]/.test(p) ? null : /^~(?=\/|$)/.test(p) ? path.resolve(HOME + p.slice(1)) : path.isAbsolute(p) ? path.resolve(p) : from ? path.resolve(from, p) : null);
  const note = (p, asIs) => { const a = abs(p); if (a && !/^\/dev(\/|$)/.test(a)) out.add(asIs ? a : path.dirname(a)); };
  const run = () => {
    const a = w; w = [];
    let i = 0; while (i < a.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a[i]) || SH_WRAP.has(a[i]))) i++;   // 前面的 VAR=值、sudo / env 这类
    const c = a[i] ? path.basename(a[i]) : '', r = a.slice(i + 1);
    if (c === 'cd') { dir = !r.length ? HOME : r[0] === '-' ? null : abs(r[0]); return; }
    if (c === 'git') {
      let repo = dir, k = 0;
      while (k < r.length && r[k].startsWith('-')) { if (r[k] === '-C') { repo = abs(r[k + 1], repo); k += 2; } else if (/^(-c|--git-dir|--work-tree|--namespace)$/.test(r[k])) k += 2; else k++; }
      if (repo && GIT_WRITE.has(r[k])) out.add(repo);
      return;
    }
    if (c === 'tee') { for (const x of r) if (!x.startsWith('-')) note(x); return; }
    if (c === 'cp' || c === 'mv') { const xs = r.filter((x) => !x.startsWith('-')); if (xs.length >= 2) note(xs[xs.length - 1], true); }   // 目标可能是文件夹也可能是文件：从它本身往上找仓库
  };
  for (let t = 0; t < toks.length; t++) {
    const x = toks[t];
    if (typeof x === 'string') { w.push(x); continue; }
    if (x.op === '>' || x.op === '>>') { if (typeof toks[t + 1] === 'string') { note(toks[t + 1]); t++; } continue; }
    if (x.op === '<') { if (typeof toks[t + 1] === 'string') t++; continue; }
    run();                                           // ; && || | 换行 ( ) & 都是一条命令的边界
  }
  run();
  return out;
}
const wrotePath = (p, cwd) => tildeOf(absOf(p, cwd) || p);
const tildeOf = (p) => (p === HOME ? '~' : p.startsWith(HOME + '/') ? '~' + p.slice(HOME.length) : p);
function absOf(p, cwd) {                             // 写法原样的路径 → 完整路径；相对路径按会话的工作目录算，没有工作目录就不算
  if (/^~(?=\/|$)/.test(p)) return path.resolve(HOME + p.slice(1));
  if (path.isAbsolute(p)) return path.resolve(p);
  return cwd && path.isAbsolute(cwd) ? path.resolve(cwd, p) : null;
}
// 仓库 = 最近一层有 .git 的上级文件夹（.git 是文件夹 = 普通仓库；是文件 = worktree、子模块，各算各的）。只用 existsSync 往上走，不起 git。
// 主目录和更上层不算：有人把整个主目录放进 git 时，不能让所有窗口互相撞车。结果缓存一分钟（之后才 git init 的也认得出）。
const repoCache = new Map(), REPO_TTL = 60000;
function repoOf(dir) {
  const now = Date.now(), c = repoCache.get(dir);
  if (c && now - c.at < REPO_TTL) return c.repo;
  let repo = null;
  for (let d = dir; d !== HOME && !HOME.startsWith(d + '/') && d !== path.dirname(d); d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) { repo = d; break; }
  }
  if (repo) try { repo = fs.realpathSync(repo); } catch {}   // 经符号链接写进同一个仓库的（link → repo、/tmp → /private/tmp）认成同一个
  if (repoCache.size > 4000) repoCache.clear();
  repoCache.set(dir, { repo, at: now });
  return repo;
}
// 出状态时调：all 里每个会话挂 wrote / wroteMore；wall（墙上的会话）两两比，30 分钟内往同一个仓库里写过的互相挂 collide。
// wrote：[{ path（~ 开头的缩写；相对路径按会话的工作目录补全，没有工作目录才原样）, n }]，写得多的在前，一样多的最近写的在前，最多 20 个；wroteMore = 没列出来的个数（0 = 都列了）。
// collide：[{ repo: '~/Projects/x', with: [{ sid, name（卡片上的标题） }] }]，没有撞车是 null。同一个会话写几次都只算它自己一个，不会撞自己。
function markWrites(all, wall) {
  const stOf = (o) => { const tr = (o.provider === 'codex' ? codexTracks : o.provider === 'droid' ? droidTracks : o.provider === 'antigravity' ? agyTracks : tracks).get(o.sid); return tr ? tr.st : null; };
  for (const o of all) {
    // 相对路径（Codex 补丁头常见）按会话的工作目录补全，界面上每一行都点得开；补全后是同一个文件的（一次写相对、一次写绝对）合成一行
    const st = stOf(o), cwd = String(o.cwd || '').replace(/^~(?=$|\/)/, HOME), m = new Map();
    if (st && st.wrote) for (const [p, w] of st.wrote) { const k = wrotePath(p, cwd), x = m.get(k); if (x) { x.n += w.n; x.seq = Math.max(x.seq, w.seq); } else m.set(k, { n: w.n, seq: w.seq }); }
    const list = [...m].sort((a, b) => (b[1].n - a[1].n) || (b[1].seq - a[1].seq));
    o.wrote = list.slice(0, WROTE_MAX).map(([p, w]) => ({ path: p, n: w.n }));
    o.wroteMore = Math.max(0, list.length - WROTE_MAX) + ((st && st.wroteOver) || 0);
    o.collide = null;
  }
  const now = Date.now(), byRepo = new Map();       // 仓库 → 这段时间里往里写过的会话（sid → 会话）
  for (const o of wall) {
    const st = stOf(o); if (!st || !st.writes) continue;
    const cwd = String(o.cwd || '').replace(/^~(?=$|\/)/, HOME);
    for (const [p, at] of st.writes) {
      if (now - at > COLLIDE_MS) continue;           // 只按记录里那条的时间算，不按服务读到它的时间
      const abs = absOf(p, cwd); if (!abs) continue;
      const repo = repoOf(abs); if (!repo) continue;  // st.writes 记的是文件夹；不在任何仓库里的不算
      let m = byRepo.get(repo); if (!m) byRepo.set(repo, (m = new Map()));
      m.set(o.sid, o);
    }
  }
  for (const [repo, m] of byRepo) {
    if (m.size < 2) continue;
    for (const o of m.values()) (o.collide || (o.collide = [])).push({ repo: tildeOf(repo), with: [...m.values()].filter((x) => x !== o).map((x) => ({ sid: x.sid, name: x.title })) });
  }
}

// 按需从已扫描的这一轮读取；状态只存轮首字节，不缓存补丁或文件内容。
const DIFF_MAX = 512 * 1024;
function patchTexts(value, depth = 0) {
  if (depth > 8 || value == null) return [];
  if (typeof value === 'object') return Object.values(value).flatMap(x => patchTexts(x, depth + 1));
  if (typeof value !== 'string' || !value.includes('*** Begin Patch')) return [];
  if (value.startsWith('*** Begin Patch\n') || value.startsWith('*** Begin Patch\r\n')) return [value];
  try { const parsed = JSON.parse(value); if (parsed !== value) return patchTexts(parsed, depth + 1); } catch {}
  const quoted = [...value.matchAll(/"(?:\\.|[^"\\])*"/g)].flatMap(m => { try { return patchTexts(JSON.parse(m[0]), depth + 1); } catch { return []; } });
  return quoted.length ? quoted : [value.replace(/(?<!\\)\\n/g, '\n')];
}
function filePatches(patch, wanted, cwd) {
  const blocks = [], re = /^\*\*\* (?:Add|Update|Delete) File: (.+)\r?$/gm;
  const heads = [...patch.matchAll(re)];
  for (let i = 0; i < heads.length; i++) {
    const h = heads[i], stop = /^\*\*\* End Patch\r?$/m.exec(patch.slice(h.index));
    const end = Math.min(heads[i + 1]?.index ?? patch.length, stop ? h.index + stop.index : patch.length);
    const block = patch.slice(h.index, end);
    const files = [h[1].trim(), ...[...block.matchAll(/^\*\*\* Move to: (.+)\r?$/gm)].map(m => m[1].trim())];
    if (files.some(f => wrotePath(f, cwd) === wanted)) blocks.push(block);
  }
  return blocks;
}
function capDiff(out) {
  const size = () => Buffer.byteLength(JSON.stringify(out));
  if (size() <= DIFF_MAX) return out;
  out.truncated = true;
  const full = out.items; out.items = [];
  for (const item of full) {
    out.items.push(item);
    if (size() <= DIFF_MAX) continue;
    // 最后能容下的一笔只给前面几行；后面的笔不再给。
    const last = { ...item }; out.items[out.items.length - 1] = last;
    if (typeof item.patch === 'string') {
      let lo = 0, hi = item.patch.length;
      while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); last.patch = item.patch.slice(0, mid); if (size() <= DIFF_MAX) lo = mid; else hi = mid - 1; }
      last.patch = item.patch.slice(0, lo);
    } else if (Array.isArray(item.hunks)) {
      last.hunks = [];
      for (const h of item.hunks) {
        const hh = { ...h, lines: [] }; last.hunks.push(hh);
        if (size() > DIFF_MAX) { last.hunks.pop(); break; }
        let lo = 0, hi = h.lines.length;
        while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); hh.lines = h.lines.slice(0, mid); if (size() <= DIFF_MAX) lo = mid; else hi = mid - 1; }
        hh.lines = h.lines.slice(0, lo); if (lo < h.lines.length) break;
      }
    }
    if (size() > DIFF_MAX) out.items.pop();
    break;
  }
  return out;
}
function readDiff(tr, wanted, cwd) {
  const items = [], calls = new Map();
  // 轮首消息不含补丁；尾巴起点与状态扫描一样跳过首行。
  scanRange(tr.file, tr.st.turnOff, tr.pos, tr.st.turnOff > 0, null, (d) => {
    if (d.isSidechain) return;
    const content = d.message && d.message.content;
    if (!tr.codex && d.type === 'assistant' && Array.isArray(content) && (d.message.model !== '<synthetic>' || d.isVirtual === true)) {
      for (const b of content) if (b && b.type === 'tool_use' && WRITE_TOOLS.test(b.name) && b.input) {
        const file = b.input.file_path || b.input.notebook_path;
        if (typeof file === 'string') calls.set(b.id, { tool: b.name, at: d.timestamp, file: wrotePath(file, cwd) });
      }
    } else if (!tr.codex && d.type === 'user' && Array.isArray(content)) {
      for (const b of content) {
        const call = b && b.type === 'tool_result' && calls.get(b.tool_use_id);
        if (!call || call.file !== wanted) continue;
        const item = { at: call.at, tool: call.tool, hunks: [] }, result = d.toolUseResult;
        if (b.is_error || !result) item.failed = true;
        else if (Array.isArray(result.structuredPatch) && result.structuredPatch.length) item.hunks = result.structuredPatch;
        else if (call.tool === 'Write' && result.type === 'create' && typeof result.content === 'string') {
          const lines = result.content === '' ? [] : result.content.replace(/\r\n/g, '\n').split('\n');
          if (lines.length && lines[lines.length - 1] === '') lines.pop();
          item.create = true; item.hunks = [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: lines.map(x => '+' + x) }];
        } else item.nopatch = true;
        items.push(item);
      }
    } else if (tr.codex && d.type === 'response_item') {
      const p = d.payload || {};
      if (/_call$/.test(p.type || '')) for (const patch of [...patchTexts(p.input), ...patchTexts(p.arguments)]) {
        for (const block of filePatches(patch, wanted, cwd)) items.push({ at: d.timestamp, tool: 'apply_patch', patch: block });
      }
    }
  });
  return capDiff({ ok: true, path: wanted, items, truncated: false });
}

// ── Codex CLI 的会话记录（~/.codex/sessions/年/月/日/rollout-*.jsonl）──
function codexText(content) {
  return Array.isArray(content) ? content.filter((x) => x && typeof x.text === 'string').map((x) => x.text).join('\n') : '';
}
// Codex 会把 AGENTS.md、环境信息也记成「用户消息」，这些不是你说的话
const codexInjected = (t) => /^\s*</.test(t) || /^\s*# AGENTS\.md instructions/.test(t) || /<INSTRUCTIONS>/.test(t.slice(0, 300));
function newCodexState() {
  return { files: new Map(), nHuman: 0, nTools: 0, nEdits: 0, title: null, prompt: null, promptAt: null, firstPrompt: null, result: null, resultAt: null, note: null, noteAt: null,
    tool: null, steps: 0, turnAt: null, busy: false, done: false, lastText: null, lastAt: null, queued: null, halt: null };
}
function applyCodex(st, d, off) {
  const p = d.payload || {};
  if (d.type === 'event_msg') {
    if (p.type === 'task_started') { st.busy = true; st.turnAt = d.timestamp; st.steps = 0; st.note = null; st.tool = null; st.done = false; st.lastText = null; st.halt = null; }
    else if (p.type === 'task_complete') {
      st.busy = false; const text = (p.last_agent_message && String(p.last_agent_message)) || st.lastText;
      if (text) { st.result = text; st.resultAt = d.timestamp; st.done = true; st.halt = null; }
      st.note = null; st.tool = null;
    } else if (p.type === 'turn_aborted') { st.busy = false; st.halt = { kind: 'interrupt', text: '', at: d.timestamp }; }
    else if (p.type === 'error' && p.message) { st.halt = { kind: 'error', text: String(p.message).slice(0, 600), at: d.timestamp }; }
    else if (p.type === 'agent_message' && p.message) { st.note = String(p.message); st.noteAt = d.timestamp; st.lastText = st.note; const eta = etaIn(st.note); if (eta) st.eta = { at: d.timestamp, mins: eta }; }
  } else if (d.type === 'response_item') {
    if (p.type === 'message' && p.role === 'user') {
      const text = codexText(p.content);
      if (text.trim() && !codexInjected(text)) { st.prompt = cleanPrompt(text); st.promptAt = d.timestamp; if (!isRelayText(text)) st.nHuman++; if (!st.firstPrompt) st.firstPrompt = st.prompt; }
      if (text.trim() && !codexInjected(text)) newTurnWrites(st, off);   // 他说了新的一句：「这一轮改了哪些文件」从这里重新数
    } else if (p.type === 'message' && p.role === 'assistant') {
      const text = codexText(p.content);
      if (text.trim()) { st.lastText = text; if (st.busy) { st.note = text; st.noteAt = d.timestamp; } const eta = etaIn(text); if (eta) st.eta = { at: d.timestamp, mins: eta }; }
    } else if (/_call$/.test(p.type || '')) {
      st.steps++; st.tool = String(p.name || p.type || '').replace(/_/g, ' ').slice(0, 40); noteTool(st.files, p.arguments || p.input || ''); st.nTools++; if (/apply_patch/.test(p.name || '')) st.nEdits++;
      for (const f of patchFiles(p.input, p.arguments)) noteWrite(st, f, d.timestamp);   // 补丁头写到的文件（这一轮改了哪些 + 撞车提示）
    }
  }
  st.lastAt = d.timestamp || st.lastAt;
}
function readCodexTurns(file, want) {
  const size = fs.statSync(file).size; let span = Math.min(size, 8 << 20), turns = [];
  for (;;) {
    turns = []; let cur = null, lastText = null;
    scanRange(file, size - span, size, span < size, null, (d) => {
      const p = d.payload || {};
      if (d.type === 'response_item' && p.type === 'message' && p.role === 'user') {
        const text = codexText(p.content);
        if (text.trim() && !codexInjected(text)) { cur = { prompt: cleanPrompt(text), at: d.timestamp, results: [], steps: 0 }; turns.push(cur); lastText = null; }
      } else if (!cur) { return; }
      else if (d.type === 'response_item' && p.type === 'message' && p.role === 'assistant') { const t = codexText(p.content); if (t.trim()) lastText = t; }
      else if (d.type === 'response_item' && /_call$/.test(p.type || '')) cur.steps++;
      else if (d.type === 'event_msg' && p.type === 'task_complete') { const t = (p.last_agent_message && String(p.last_agent_message)) || lastText; if (t) cur.results.push({ text: t, at: d.timestamp }); }
    });
    if (turns.length >= want || span >= size || span >= (64 << 20)) break;
    span = Math.min(size, span * 4);
  }
  return turns.slice(-want);
}

// 逐行读文件的一段，把每行 JSON 交给 onObj；体积大的记账行不解析
function scanRange(file, from, to, dropFirst, carry, onObj, carryOff = from - (carry ? carry.length : 0)) {
  const fd = fs.openSync(file, 'r');
  let rest = carry || Buffer.alloc(0), restOff = carryOff;
  try {
    const CH = 1 << 20;
    let off = from, first = dropFirst;
    while (off < to) {
      const n = Math.min(CH, to - off);
      const b = Buffer.allocUnsafe(n);
      const r = fs.readSync(fd, b, 0, n, off);
      if (r <= 0) break;
      let chunkOff = off; off += r;
      let chunk = r < n ? b.subarray(0, r) : b;
      if (first) {                       // 从文件中间开始读：丢掉开头那半行
        const nl = chunk.indexOf(10);
        if (nl < 0) continue;
        chunk = chunk.subarray(nl + 1); chunkOff += nl + 1; first = false;
      }
      const dataOff = rest.length ? restOff : chunkOff;
      let data = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      let start = 0;
      for (;;) {
        const nl = data.indexOf(10, start);
        if (nl < 0) break;
        const lineOff = dataOff + start;
        const line = data.subarray(start, nl); start = nl + 1;
        if (line.length < 12) continue;
        const head = line.subarray(0, 24).toString('latin1');
        if (head.startsWith('{"type":"api-request') || head.startsWith('{"type":"file-history')) continue;
        let d; try { d = JSON.parse(line.toString('utf8')); } catch { continue; }
        if (d && typeof d === 'object') onObj(d, lineOff);
      }
      rest = Buffer.from(data.subarray(start)); restOff = dataOff + start;
    }
  } finally { fs.closeSync(fd); }
  return rest;
}

function locate(sid, cwd) {
  const cand = path.join(PROJ_DIR, String(cwd || '').replace(/[^A-Za-z0-9]/g, '-'), sid + '.jsonl');
  if (fs.existsSync(cand)) return cand;
  try {
    for (const d of fs.readdirSync(PROJ_DIR)) {
      const p = path.join(PROJ_DIR, d, sid + '.jsonl');
      if (fs.existsSync(p)) return p;
    }
  } catch {}
  return null;
}

class Track {
  constructor(sid, cwd, codexFile, droid = false) { this.sid = sid; this.cwd = cwd; this.file = codexFile || null; this.pos = 0; this.rest = null; this.restOff = 0;   // droid：记录是 Droid 的格式（读法另一套，不读 subagents）
    this.codex = !!codexFile; this.mk = droid ? newCodexState : this.codex ? newCodexState : newState; this.ap = droid ? applyDroid : this.codex ? applyCodex : apply; this.st = this.mk(); this.loaded = false;
    this.quiet = 0; this.mark = ''; this.sideM = 0; this.sideAt = 0; this.sub = 0; }
  // 「显示在运行、却没有新记录」累计了多久。只在服务自己醒着的时候累计（电脑睡一觉不算），有新记录就清零。
  // 派出去的子任务写在旁边的 subagents 文件夹里，那里有动静也算。
  // live = 在跑（busy / shell）：只对它们每 SIDE_MS 读一次 subagents 文件夹（side()），同一次 readdir 既给这里看最新的改动时间，也数正在跑的子 agent（sub）；歇着的不读，sub 记 0。
  tick(busy, dt, live = busy) {
    if (!live) this.sub = 0;
    else if (!this.codex && this.file && Date.now() - this.sideAt > SIDE_MS) this.side();
    const mark = this.pos + ':' + this.sideM;            // 子 agent 有新动静 → sideM 变了 → 和有新记录一样清零
    if (!busy || mark !== this.mark) { this.mark = mark; this.quiet = 0; return 0; }
    this.quiet += dt;
    return this.quiet;
  }
  side() {
    const now = Date.now(); this.sideAt = now; let m = 0, n = 0;
    try {
      const dir = this.file.replace(/\.jsonl$/, '') + '/subagents';
      for (const f of fs.readdirSync(dir)) {
        let t = 0; try { t = fs.statSync(path.join(dir, f)).mtimeMs; } catch { continue; }
        if (t > m) m = t;
        if (f.endsWith('.jsonl') && now - t < SUB_RECENT) n++;           // 子 agent 的记录 90 秒内有改动 = 还在跑（旁边的 .meta.json 不算）
      }
    } catch {}
    this.sub = n; if (m > this.sideM) this.sideM = m;
  }
  refresh() {
    if (!this.file) { this.file = locate(this.sid, this.cwd); if (!this.file) return; }
    let size; try { size = fs.statSync(this.file).size; } catch { this.file = null; return; }
    if (this.loaded && size < this.pos) this.loaded = false;
    if (!this.loaded) {
      let span = Math.min(size, TAIL_FIRST);
      for (;;) {                          // 先读尾巴；没读到用户的话就再往前多读
        this.st = this.mk(); this.st.turnOff = size - span;
        this.rest = scanRange(this.file, size - span, size, span < size, null, (d, off) => this.ap(this.st, d, off));
        if (this.st.prompt || span >= size || span >= TAIL_MAX) break;
        span = Math.min(size, TAIL_MAX, span * 4);
      }
      this.restOff = size - this.rest.length; this.pos = size; this.loaded = true; return;
    }
    if (size > this.pos) {
      this.rest = scanRange(this.file, this.pos, size, false, this.rest, (d, off) => this.ap(this.st, d, off), this.restOff);
      this.restOff = size - this.rest.length; this.pos = size;
    }
  }
}

// 干净的对话：每轮只留「你说的」和「它交付的」
function readTurns(file, want) {
  const size = fs.statSync(file).size;
  let span = Math.min(size, 8 << 20), turns = [];
  for (;;) {
    turns = []; let cur = null, finalId = null, kw = false, open = false;   // open：有一轮开着、还没收尾（和 apply() 的 st.open 一样，保温那句插在一轮中间时不认）
    scanRange(file, size - span, size, span < size, null, (d) => {
      if (d.isSidechain) return;
      if (kw && d.type === 'assistant') {                 // 保温那一轮的回复（含它还是调了的工具）：不算步数、不算交付；这一轮的最后一条（或报错）之后照常
        const m = d.message || {};
        if (d.isApiErrorMessage || (d.isVirtual !== true && (m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence'))) kw = false;
        return;
      }
      if (d.type === 'assistant' && d.message) {          // 和 apply() 一样：报错收尾；它开口了就看这一条是不是最后一条（Code Mode 的虚拟调用不算开口）
        if (d.isApiErrorMessage) open = false;
        else if (d.message.model !== '<synthetic>') open = !(d.message.stop_reason === 'end_turn' || d.message.stop_reason === 'stop_sequence');
      }
      if (d.type === 'user' && !isToolResult(d) && !d.isMeta && !d.isCompactSummary) {
        const text = userText(d);
        if (isKeepWarm(text)) { if (!open) kw = true; return; }   // 总控台保温那一轮：不算一轮，它回的点也不算交付；插在一轮中间的不认，这一句本身也不算
        kw = false;
        if (isInterrupt(text)) open = false;
        else if (isHuman(d, text) || (!(d.origin && d.origin.kind === 'peer') && !/^\s*<(command-|local-command)/.test(text))) open = true;   // 他开了一轮、后台通知叫醒它；别的窗口的话和斜杠命令不动（apply() 也不动）
        if (turnKind(text, isHuman(d, text)) && !isInterrupt(text)) { cur = { prompt: cleanPrompt(text), at: d.timestamp, results: [], steps: 0 }; turns.push(cur); finalId = null; }
      } else if (d.type === 'assistant' && cur && d.message && Array.isArray(d.message.content) && d.message.model !== '<synthetic>') {
        const m = d.message, final = m.stop_reason === 'end_turn' || m.stop_reason === 'stop_sequence';
        for (const b of m.content) {
          if (b.type === 'tool_use') cur.steps++;
          else if (b.type === 'text' && b.text && b.text.trim() && final) {
            if (finalId === m.id && cur.results.length) cur.results[cur.results.length - 1].text += '\n\n' + b.text;
            else cur.results.push({ text: b.text, at: d.timestamp });
            finalId = m.id;
          }
        }
      } else if (d.type === 'assistant' && cur && d.isVirtual === true && !d.isApiErrorMessage && d.message && d.message.model === '<synthetic>' && Array.isArray(d.message.content)) {
        for (const b of d.message.content) if (b && b.type === 'tool_use') cur.steps++;   // Code Mode 脚本里真正跑的工具：只算步数，不当交付（见 noteVirtual）
      }
    });
    if (turns.length >= want || span >= size || span >= (64 << 20)) break;
    span = Math.min(size, span * 4);
  }
  return turns.slice(-want);
}

// ───────────── 会话登记 ─────────────

const tracks = new Map();
let sessions = [];       // 给界面的列表（不含已归档）
let sessionsScanned = false;           // 启动恢复须等会话登记至少读过一轮
let allSessions = [];    // 所有活着的会话
let otherCount = 0;
let notices = [];        // 给界面弹一次的提示
const waiters = new Set(); let pokeT = null;   // 挂着的长轮询（/api/state?wait=，见 stateWait）；放在前面：启动时的第一次扫描就会 pokeState

function readDataFile(file) {
  try { return { text: fs.readFileSync(file, 'utf8') }; }
  catch (e) { return { code: e.code || 'read' }; }
}
const p2 = (n) => String(n).padStart(2, '0');
function fileStamp(at) {
  const d = new Date(at);
  return d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds());
}
const archiveRead = classifyArchive(readDataFile(ARCHIVE_FILE));
let archiveBad = null;
if (archiveRead.state === 'bad') {
  archiveBad = { why: archiveRead.why, copy: null };
  if (!READONLY) try {
    const dest = ARCHIVE_FILE + '.bad-' + fileStamp(Date.now()) + '-' + process.pid;
    fs.copyFileSync(ARCHIVE_FILE, dest, fs.constants.COPYFILE_EXCL);
    archiveBad.copy = path.basename(dest);
  } catch (e) { console.error('archive copy', e.code); }
}
const archive = archiveRead.data || { items: {} };
// 一起退出的记录（P0-0）：{ 编号: { id, at, last, sids, state, done, failed, … } }。读进来先核形状，坏的丢掉
archive.crashes = Object.fromEntries(Object.entries(archive.crashes && typeof archive.crashes === 'object' && !Array.isArray(archive.crashes) ? archive.crashes : {})
  .filter(([k, c]) => c && typeof c === 'object' && c.id === k && Number.isFinite(c.at) && Array.isArray(c.sids) && Array.isArray(c.failed) && Number.isFinite(c.done)));
// 旧版把静默绑在最近十起历史上。升级时只接管最后一次重启的名单。
if (!Array.isArray(archive.rebootPause?.sids) || typeof archive.rebootPause.id !== 'string') {
  delete archive.rebootPause;
  const last = Object.values(archive.crashes).filter(c => c.reboot).sort((a, b) => b.at - a.at)[0];
  if (last?.quiet) archive.rebootPause = { id: last.id, sids: [...last.sids] };
}
const archiveBlocked = archiveBad && !archiveBad.copy ? '归档原件没能另存，已停止写入' : null;
function saveSynced(file, data) {
  const tmp = file + '.tmp', bytes = Buffer.from(JSON.stringify(data, null, 1));
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    for (let i = 0; i < bytes.length;) {
      const n = fs.writeSync(fd, bytes, i, bytes.length - i);
      if (!n) throw new Error('写入中断');
      i += n;
    }
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
function saveArchive() {
  if (READONLY) return;
  // 手动操作在改动前回错。后台扫描保留内存结果，不能覆盖坏件。
  if (archiveBlocked) { console.error('archive save', archiveBlocked); return; }
  saveSynced(ARCHIVE_FILE, archive);
  if (unsavedBatch && archive.crashes[unsavedBatch]) {
    unsavedBatch = null;
    liveReady = true;
    if (rebootNote?.why === 'save') rebootNote = null;
  }
}
const stopTimers = new Map();
const processed = new Map();   // 你点过「审完了」的：sid → { at: 那一次交付的时间, seenAt: 服务第一次知道的时间 }。界面发来，落盘 processed.json；离墙太久的由 sweepProcessed 清掉
// 落盘：线上服务一天会重启好几次（数 server.log 的 tmux -S 启动行就知道）。只在内存的话，手机上点的「审完了」、重启时手机又没开着，
// Mac 上那几张就回到待审阅，直到手机再打开重发。读回来的 seenAt 记成起服务的时刻：自动收工的 fast 线从这时起再等 10 分钟，和以前靠页面重发时一样，不会因为落盘收得更早
const PROCESSED_FILE = path.join(DATA, 'processed.json'), PROC_T0 = Date.now();
// 上过墙的（wall）离开墙以后还留这么久：窗口关掉重开（换模型、换号、接回）时会话会离墙几秒，以前当场就删，回来以后手机上又成了待审阅，
// 电脑靠自己的 ccb_done 照旧算处理过，两边对不上（12/21 Khalil：手机 7 件、电脑 2 件；那天下午重开过的 7 张全丢了）
const PROC_KEEP_MS = Number(process.env.CCBOARD_PROC_KEEP_MS) || 7 * 86400000;
try {
  const j = JSON.parse(fs.readFileSync(PROCESSED_FILE, 'utf8'));
  if (j && typeof j === 'object' && !Array.isArray(j)) for (const [k, at] of Object.entries(j)) if (/^[\w-]{8,64}$/.test(k) && typeof at === 'string') processed.set(k, { at, seenAt: PROC_T0, wall: true, away: j._away && j._away[k] > 0 ? Number(j._away[k]) : 0, click: j._click && j._click[k] > 0 ? Number(j._click[k]) : 0, back: !!(j._back && j._back[k]) });
} catch {}
// 每拍扫一遍。away = 从什么时候起不在墙上；上过墙的变了就存盘（processed.json 的 _away），不然服务一重启 7 天从头数，一天重启好几次就永远删不掉。从没上过墙的照旧当场删（页面载入时把 ccb_done 整份发来，里面几百个早就归档了的）；
// 回到墙上：标记照旧算（手机和电脑都不再冒出来）；自动收工另看 click 和 back（tidyDue 的 fast 线）。back = 点过以后离墙超过 1 分钟又回来，存盘（_back）：
// 同一个进程里 /clear 走开又 /resume 回来、旧窗格被领回，进程启动时刻都不变，只能从离墙认；读会话漏一两拍只有几秒，不算
function sweepProcessed(live, now) {
  let ch = 0;
  for (const [k, p] of processed) {
    if (live.has(k)) { if (p.away) { if (now - p.away > 60000) p.back = true; p.away = 0; p.seenAt = now; ch++; } p.wall = true; continue; }
    if (!p.away) { p.away = now; ch++; }
    if (!p.wall || now - p.away > PROC_KEEP_MS) { processed.delete(k); ch++; }
  }
  if (ch) saveProcessed();
}
// 记一笔「审完了」。click = 服务第一次收到这一笔的时刻（存盘，processed.json 的 _click）：自动收工拿它和窗口进程的启动时刻比，点过之后又重开过的不走 10 分钟线。
// 同一笔重发（页面载入、服务重启）不动它；又交付一次、或撤销了重点，才是新的一笔
function markProcessed(sid, at, now, onWall) {
  const prev = processed.get(sid); if (prev && prev.at === String(at)) return false;
  processed.set(sid, { at: String(at), seenAt: now, click: now, wall: !!(prev && prev.wall) || onWall.has(sid) }); return true;
}
function saveProcessed() {
  if (READONLY) return;
  const out = {}, away = {}, click = {}, back = {}; for (const [k, p] of processed) { out[k] = p.at; if (p.away) away[k] = p.away; if (p.click) click[k] = p.click; if (p.back) back[k] = 1; }
  if (Object.keys(back).length) out._back = back;
  if (Object.keys(click).length) out._click = click;
  if (Object.keys(away).length) out._away = away;      // 键名不到 8 个字符、值不是字符串：老版本的服务读到会跳过，回滚也不丢别的
  try { const tmp = PROCESSED_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(out)); fs.renameSync(tmp, PROCESSED_FILE); } catch (e) { console.log(`processed ${new Date().toISOString()} 写不进 processed.json：${e.message}`); }
}
// /api/state 的 processed：{ sid: 那一次交付的时间 }。只给墙上的、记的时间和它现在的 resultAt 对得上的（它又交付了一次，旧的那笔就不算）；
// 按 sid 排，会话先后变了不算「变了」（只回变过的那套按 JSON 比）。几台设备（Mac 窗口、手机）都读它：一台点了「审完了」，别的下一拍跟着算处理过
function processedView(list) {
  const o = {};
  for (const x of [...list].sort((a, b) => (a.sid < b.sid ? -1 : a.sid > b.sid ? 1 : 0))) { const p = processed.get(x.sid); if (p && x.resultAt && p.at === String(x.resultAt)) o[x.sid] = p.at; }
  return o;
}

const CODEX_HOME = path.join(HOME, '.codex');
const AGENTS_FILE = path.join(DATA, 'agents.json');   // 总控台起的 Codex 会话：tmux 名 → {cwd, at, prompt, sid, rollout}
let agents = {};
try { agents = JSON.parse(fs.readFileSync(AGENTS_FILE, 'utf8')) || {}; } catch {}
function saveAgents() { if (READONLY) return; const tmp = AGENTS_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(agents, null, 1)); fs.renameSync(tmp, AGENTS_FILE); }
const codexTracks = new Map();
function findRollout(a) {                                  // 启动之后新出现的、文件夹对得上的那份记录
  const claimed = new Set(Object.values(agents).map((x) => x.rollout).filter(Boolean));
  for (const off of [0, 86400000]) {
    const dt = new Date(a.at + off);
    const dir = path.join(CODEX_HOME, 'sessions', String(dt.getFullYear()), p2(dt.getMonth() + 1), p2(dt.getDate()));
    let files = []; try { files = fs.readdirSync(dir).filter((f) => f.startsWith('rollout-') && f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const fp = path.join(dir, f); if (claimed.has(fp)) continue;
      let head = '';
      try { if (fs.statSync(fp).birthtimeMs < a.at - 4000) continue; const fd = fs.openSync(fp, 'r'); const b = Buffer.alloc(65536); const n = fs.readSync(fd, b, 0, 65536, 0); fs.closeSync(fd); head = b.subarray(0, n).toString('utf8'); } catch { continue; }
      const cwd = (head.match(/"cwd":"((?:[^"\\]|\\.)*)"/) || [])[1];
      const id = (head.match(/"session_id":"([^"]+)"/) || head.match(/"id":"([0-9a-f-]{30,})"/) || [])[1];
      if (!id || !cwd) continue;
      let real = cwd; try { real = JSON.parse('"' + cwd + '"'); } catch {}
      const same = (x, y) => { try { return fs.realpathSync(x) === fs.realpathSync(y); } catch { return x === y; } };
      if (same(real, a.cwd)) return { rollout: fp, sid: id };
    }
  }
  return null;
}
function codexSessions(seen) {
  const out = []; let dirty = false;
  for (const [name, a] of Object.entries(agents)) {
    const pane = panes.find((x) => x.name === name);
    if (!pane) { if (panesAt > a.at + 6000) { delete agents[name]; if (a.sid) codexTracks.delete(a.sid); dirty = true; } continue; }
    if (!a.rollout) { const f = findRollout(a); if (!f) continue; a.rollout = f.rollout; a.sid = f.sid; dirty = true; }
    let tr = codexTracks.get(a.sid);
    if (!tr) { tr = new Track(a.sid, a.cwd, a.rollout); codexTracks.set(a.sid, tr); }
    try { tr.refresh(); } catch {}
    const st = tr.st; seen.add(a.sid);
    const first = a.prompt || st.firstPrompt || 'Codex 会话';
    const ws = waitScreens.get(name);
    const o = { sid: a.sid, provider: 'codex', pid: pane.pid, cwd: a.cwd, startedAt: a.at, status: ws && ws.dialog ? 'waiting' : st.busy ? 'busy' : 'idle', statusAt: null,
      screen: ws ? ws.screen : null, dialog: ws ? ws.dialog : null,
      regName: name, userNamed: false, title: first.replace(/\s+/g, ' ').slice(0, 28), aiTitle: null, custom: null,
      prompt: st.prompt || a.prompt || null, promptAt: st.promptAt, ...deliver(st.result), resultAt: st.resultAt, done: st.done,
      note: st.note, noteAt: st.noteAt, tool: st.tool, steps: st.steps, turnAt: st.turnAt, lastAt: st.lastAt, ask: null,
      channel: 'tmux', tmux: name, order: 5e5, model: a.model || null, effort: a.effort || null, ctx: null, sub: 0, halt: st.halt, file: tr.file, codeMode: false, eta: st.eta || null };   // Codex 读不到上下文和子 agent；Code Mode 只有 Claude Code 有
    o.quiet = tr.tick(o.status === 'busy', scanDt); o.alert = alertOf(o);
    o.project = classify(st.files, { title: o.title, prompt: o.prompt, cwd: o.cwd, home: HOME, pin: pinOf(name) });
    out.push(o);
  }
  if (dirty) saveAgents();
  return out;
}
// ── Factory Droid CLI（config.json 的 droid 打开才读 ~/.factory）：总控台起在 tmux 里的，记录在 ~/.factory/sessions/<工作目录把 / 换成 -> /<会话号>.jsonl ──
// 开窗口（模型 / 强度经 --settings，见 newDroid）、墙上的忙 / 闲、接回归档。没有额度、档位、账号、派活单。忙 / 闲只看记录：最后一条 agent_turn_outcome = 闲，之后又来了他的话 = 忙；屏幕只读选择框
const DROID_HOME = path.join(HOME, '.factory');
const DROIDS_FILE = path.join(DATA, 'droids.json');   // 总控台起的 Droid 会话：tmux 名 → {cwd, at, prompt, sid, file, auto}。在数据目录里，关着也读：以前起的 Droid 窗格不当成「启动中」
// 登记读进来时 at 不是有限数字的改成读入的时间（agy.mjs 的 fixRegAt），从这时起照常走宽限；改前这种登记永远不删
function fixAtOnLoad(kind, regs, save) {
  const fixed = fixRegAt(regs, Date.now());
  for (const [k, v] of fixed) console.log(`${kind}-at ${new Date().toISOString()} ${String(k).slice(0, 40)} 登记的 at 不是数字（${String(JSON.stringify(v)).slice(0, 40)}），改成读入的时间`);
  if (fixed.length) try { save(); } catch (e) { console.error(kind + '-at', e); }
}
// Droid / Antigravity 窗口每拍在不在（pruneWins 写，droidSessions / agySessions / pendingLaunches 读）
let droidBeat = {}, agyBeat = {};
let paneOff = new Map();   // 名字 → 下墙时它的 pid（0 = 列表里本来就没有）：登记删了以后窗格还沿用在列表里（那台一直超时）也不当成「启动中」
const offHas = (pane) => { const p = paneOff.get(pane.name); return p !== undefined && (p === 0 || p === pane.pid); };
let droids = {};
try { droids = JSON.parse(fs.readFileSync(DROIDS_FILE, 'utf8')) || {}; } catch {}
fixAtOnLoad('droid', droids, saveDroids);
function saveDroids() { if (READONLY) return; const tmp = DROIDS_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(droids, null, 1)); fs.renameSync(tmp, DROIDS_FILE); }
const droidTracks = new Map();
// Droid 的模型和强度（--settings 文件）：开窗口时给了才写，记在 droids.json；卡片上的模型以 Factory 自己记的 <会话号>.settings.json 为准（它会把请求的模型名换掉）
let droidModels = { models: [], defaultModel: null };        // droid exec --help 读出的清单（findDroid 里读一次）
const DROID_SET_DIR = path.join(DATA, 'droid-settings');
const droidSetBody = (k) => JSON.stringify({ ...(k.model ? { model: k.model } : {}), ...(k.effort ? { reasoningEffort: k.effort } : {}) });
function writeDroidSettings(file, k) { fs.mkdirSync(DROID_SET_DIR, { recursive: true }); fs.writeFileSync(file, droidSetBody(k), { mode: 0o600 }); }
// 归档 / 进程退出时带上它开窗口时给的模型和强度，只给卡片显示。接回不带 --settings：会话自己的 <会话号>.settings.json 说了算（11/27 真 droid 1.23.0 实测：接回时给 --settings 也不换模型）
const droidKeep = (tmux) => { const a = tmux && Object.hasOwn(droids, tmux) ? droids[tmux] : null; return a && (a.model || a.effort) ? { droid: { model: a.model || null, effort: a.effort || null, settings: a.settings || null } } : {}; };
// 设置文件只在开窗口那一下有用：窗口停了（归档、删除、自动删、进程没了被清掉）就删。只认 DROID_SET_DIR 下的 ccb-*.json，还有别的条目指着它就不删
const droidSetOk = (f) => typeof f === 'string' && path.dirname(f) === DROID_SET_DIR && /^ccb-[\w-]+\.json$/.test(path.basename(f));
function dropDroidSettings(f) {
  if (READONLY || !droidSetOk(f) || Object.values(droids).some((x) => x && x.settings === f)) return false;
  try { fs.rmSync(f, { force: true }); return true; } catch { return false; }
}
// config 的 droid 关着时不碰 ~/.factory 里的东西（删除、自动删都只处理总控台自己的归档条目）
const droidOff = (f) => !CONFIG.droid && typeof f === 'string' && (f === DROID_HOME || f.startsWith(DROID_HOME + '/'));
// 挪 Droid 的 <会话号>.jsonl 时，旁边 Factory 记模型的 <会话号>.settings.json 一起挪
function moveDroidSide(file, base) {
  if (typeof file !== 'string' || !file.startsWith(DROID_HOME + '/')) return;
  const side = file.replace(/\.jsonl$/, '.settings.json'); if (side === file) return;
  try { if (fs.lstatSync(side).isFile()) fs.renameSync(side, base + '.settings.json'); } catch {}
}
const droidSetCache = new Map();                               // 记录文件 → { mt, model, effort }
function droidSettingsOf(file) {
  const fp = String(file || '').replace(/\.jsonl$/, '.settings.json'); if (!file || fp === file) return {};
  let mt = 0; try { mt = fs.statSync(fp).mtimeMs; } catch { droidSetCache.delete(file); return {}; }
  const c = droidSetCache.get(file); if (c && c.mt === mt) return c;
  let j = null; try { j = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch {}
  const ok = (v, re) => (typeof v === 'string' && re.test(v) ? v : null);
  const out = { mt, model: ok(j && j.model, /^[\w.:\-]{1,80}$/), effort: ok(j && j.reasoningEffort, /^[a-z]{2,10}$/) };
  droidSetCache.set(file, out); return out;
}
const droidName = (id) => { const x = id ? droidModels.models.find((m) => m.id === id) : null; return x ? x.name : null; };
const droidModelFields = (a, file) => { const d = droidSettingsOf(file), model = d.model || a.model || null; return { model, effort: d.effort || a.effort || null, modelName: droidName(model) }; };
const droidDirs = (cwd) => { const out = new Set([cwd]); try { out.add(fs.realpathSync(cwd)); } catch {} return [...out].map((d) => path.join(DROID_HOME, 'sessions', d.replace(/\//g, '-'))); };
const droidHead = (fp, max) => { try { const fd = fs.openSync(fp, 'r'); try { const b = Buffer.alloc(max); const n = fs.readSync(fd, b, 0, max, 0); return b.subarray(0, n).toString('utf8'); } finally { fs.closeSync(fd); } } catch { return null; } };
const droidStart = (fp) => {                              // 记录开头的 session_start：{ id, cwd }
  const head = droidHead(fp, 65536); if (head == null) return null;
  for (const l of head.split('\n')) { let j; try { j = JSON.parse(l); } catch { continue; } if (j && j.type === 'session_start') return typeof j.id === 'string' && SID_RE.test(j.id) && typeof j.cwd === 'string' ? j : null; }
  return null;
};
// 记录里他的第一句话（认法和 applyDroid / readDroidTurns 同一个 droidHuman：真 Droid 第一条 user 消息全是 llm_only 的 <system-reminder>，他的话在后面那条）。还没写到就是 null
function droidFirstHuman(fp) {
  const head = droidHead(fp, 256 << 10); if (head == null) return null;
  for (const l of head.split('\n')) {
    let d; try { d = JSON.parse(l); } catch { continue; }
    if (!d || d.type !== 'message' || !d.message || typeof d.message !== 'object') continue;
    const m = d.message, c = Array.isArray(m.content) ? m.content : [];
    if (droidHuman(m, c)) return droidClean(droidText(c));
  }
  return null;
}
const droidNorm = (t) => cleanPrompt(t).replace(/\s+/g, ' ').trim();
const droidAmbig = new Set();                                // 认领不了（几份都对得上）已经记过日志的窗口
// 窗口开出来之后才出现的、工作目录对得上、还没被别的窗口认领的那份记录。信任框挂着时它不写记录，这段时间同一个文件夹里别处开的 droid（终端、droid exec、另一个窗口）
// 也会冒出记录，所以：带了任务的，要记录里他的第一句话和开窗口时的任务对得上；对得上的有两份以上，这一拍不认，下一拍再看。
// 没带任务的取开窗口以后建得最早的那份（第一句话是另一个还没认领的窗口的任务的不算）
function findDroidSession(a, name) {
  const claimed = new Set(Object.values(droids).map((x) => x.file).filter(Boolean)), ids = new Set(), cands = [];
  for (const dir of droidDirs(a.cwd)) {
    let files = []; try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const fp = path.join(dir, f); if (claimed.has(fp)) continue;
      let bt = 0; try { bt = fs.statSync(fp).birthtimeMs; } catch { continue; }
      if (bt < a.at - 1000) continue;
      const s = droidStart(fp);
      if (!s || !sameDir(s.cwd, a.cwd) || ids.has(s.id)) continue;
      ids.add(s.id); cands.push({ file: fp, sid: s.id, bt });
    }
  }
  const want = droidNorm(a.prompt);
  let pick = null;
  if (want) {
    const hit = cands.filter((c) => droidNorm(droidFirstHuman(c.file)) === want);
    if (hit.length > 1) {
      if (!droidAmbig.has(name)) { droidAmbig.add(name); console.log(`droid ${new Date().toISOString()} ${name} 认领不了：${hit.length} 份记录的第一句话都是这条任务（${hit.map((c) => c.sid.slice(0, 8)).join(' ')}），等下一拍`); }
      return null;
    }
    pick = hit[0] || null;
  } else {
    const others = new Set(Object.entries(droids).filter(([n, x]) => n !== name && x && !x.file && !x.sid && droidNorm(x.prompt)).map(([, x]) => droidNorm(x.prompt)));
    pick = cands.filter((c) => { const h = droidNorm(droidFirstHuman(c.file)); return !h || !others.has(h); }).sort((x, y) => x.bt - y.bt)[0] || null;
  }
  return pick ? { file: pick.file, sid: pick.sid } : null;
}
function droidFileOf(sid, cwd) {                          // 接回的：会话号已知，记录还是原来那份
  for (const dir of droidDirs(cwd)) { const fp = path.join(dir, sid + '.jsonl'); if (fs.existsSync(fp)) return fp; }
  return null;
}
const droidText = (c) => (Array.isArray(c) ? c.filter((x) => x && x.type === 'text' && typeof x.text === 'string').map((x) => x.text).join('\n') : typeof c === 'string' ? c : '');
// 他的话：role user、有文字、不是工具结果、不是只给模型看的（llm_only，系统附的提示）
// 他的话：真 Droid 1.23.0 会把任务里的 <system-reminder> 标签转义成 &lt;system-reminder&gt; 再存（11/27 实测：别的 & < > 引号都原样存，只转这个标签），
// 总控台在主目录开窗时附的找文件夹说明就成了 &lt;…&gt;，cleanPrompt 去不掉，认领时第一句话对不上任务。只还原这一个标签再交给 cleanPrompt
const droidClean = (t) => cleanPrompt(String(t || '').replace(/&lt;(\/?)system-reminder&gt;/g, '<$1system-reminder>'));
// Droid 自己的系统提示（额度用完 / 恢复、换模型）也记成 role user，带 systemNotice: true、visibility: 'user_only'。不是他的话：不开新的一轮、不清掉这一轮的交付（见过最后一句话之后插了一条额度恢复的提示，手机上那一轮的交付就没了）
const droidHuman = (m, c) => m.role === 'user' && m.visibility !== 'llm_only' && m.visibility !== 'user_only' && m.systemNotice !== true && !c.some((x) => x && x.type === 'tool_result') && droidText(c).trim() !== '';
const DROID_EDIT = /^(Edit|Create|MultiEdit|ApplyPatch|Write)$/;
function applyDroid(st, d) {
  const ts = typeof d.timestamp === 'string' ? d.timestamp : null;
  if (d.type === 'message' && d.message && typeof d.message === 'object') {
    const m = d.message, c = Array.isArray(m.content) ? m.content : [];
    if (m.role === 'user' && m.visibility !== 'user_only') {   // 只给人看的（本地命令的输出）不叫醒模型，后面不会有 outcome，不算开了一轮
      if (droidHuman(m, c)) {
        st.turnAt = ts; st.steps = 0; st.note = null; st.tool = null; st.done = false; st.lastText = null; st.halt = null;
        st.prompt = droidClean(droidText(c)); st.promptAt = ts; if (!isRelayText(st.prompt)) st.nHuman++; if (!st.firstPrompt) st.firstPrompt = st.prompt;   // 转发来的话照样上卡片，不算他说了几轮
      }
      st.busy = true;
    } else if (m.role === 'assistant') {
      const text = droidText(c);
      if (text.trim()) { st.lastText = text; if (st.busy) { st.note = text; st.noteAt = ts; } const eta = etaIn(text); if (eta) st.eta = { at: ts, mins: eta }; }
      for (const b of c) if (b && b.type === 'tool_use') {
        st.steps++; st.nTools++; st.tool = String(b.name || 'tool').slice(0, 40); noteTool(st.files, b.input || '');
        if (DROID_EDIT.test(String(b.name || ''))) st.nEdits++;
      }
    }
  } else if (d.type === 'agent_turn_outcome') {
    st.busy = false; st.note = null; st.tool = null;
    const at = ts || st.lastAt;
    if (!d.reason || d.reason === 'completed') { if (st.lastText) { st.result = st.lastText; st.resultAt = at; st.done = true; st.halt = null; } }
    else st.halt = { kind: d.reason === 'model_usage_exhausted' ? 'limit' : d.reason === 'permission_rejected' ? 'interrupt' : 'error', text: String(d.reason).slice(0, 80), at };
  }
  st.lastAt = ts || st.lastAt;
}
function readDroidTurns(file, want) {
  const size = fs.statSync(file).size, turns = []; let cur = null, lastText = null;
  scanRange(file, Math.max(0, size - (8 << 20)), size, size > (8 << 20), null, (d) => {
    if (d.type === 'message' && d.message && typeof d.message === 'object') {
      const m = d.message, c = Array.isArray(m.content) ? m.content : [];
      if (droidHuman(m, c)) { cur = { prompt: droidClean(droidText(c)), at: d.timestamp || null, results: [], steps: 0 }; turns.push(cur); lastText = null; }
      else if (cur && m.role === 'assistant') { const t = droidText(c); if (t.trim()) lastText = t; cur.steps += c.filter((x) => x && x.type === 'tool_use').length; }
    } else if (cur && d.type === 'agent_turn_outcome' && lastText) { cur.results.push({ text: lastText, at: d.timestamp || null }); lastText = null; }
  });
  return turns.slice(-want);
}
function droidSessions(seen) {
  const out = []; let dirty = false;
  for (const [name, a] of Object.entries(droids)) {
    const pane = panes.find((x) => x.name === name);
    if (!pane || offHas(pane)) continue;   // 这一拍不上墙；登记删不删由 pruneWins 定
    if (!a.file) {
      const f = a.sid ? { file: droidFileOf(a.sid, a.cwd), sid: a.sid } : findDroidSession(a, name);
      if (!f || !f.file) continue;
      droidAmbig.delete(name);
      a.file = f.file; a.sid = f.sid; dirty = true;
    }
    if (a.restored && archivedClaim(name, a.sid)) continue;   // 按日志领回、后来才认出记录的：是归档里的就不上墙
    let tr = droidTracks.get(a.sid);
    if (!tr) { tr = new Track(a.sid, a.cwd, a.file, true); droidTracks.set(a.sid, tr); }
    try { tr.refresh(); } catch {}
    const st = tr.st; seen.add(a.sid);
    if (!a.prompt && st.firstPrompt) { a.prompt = st.firstPrompt; dirty = true; }   // 空会话：他在终端里补的第一句当标题，记进 droids.json
    const first = a.prompt || st.firstPrompt || 'Droid 会话';
    const ws = waitScreens.get(name);
    const o = { sid: a.sid, provider: 'droid', pid: pane.pid, cwd: a.cwd, startedAt: a.at, status: ws && ws.dialog ? 'waiting' : st.busy ? 'busy' : 'idle', statusAt: null,
      screen: ws ? ws.screen : null, dialog: ws ? ws.dialog : null,
      regName: name, userNamed: false, title: first.replace(/\s+/g, ' ').slice(0, 28), aiTitle: null, custom: null,
      prompt: st.prompt || a.prompt || null, promptAt: st.promptAt, ...deliver(st.result), resultAt: st.resultAt, done: st.done,
      note: st.note, noteAt: st.noteAt, tool: st.tool, steps: st.steps, turnAt: st.turnAt, lastAt: st.lastAt, ask: null,
      channel: 'tmux', tmux: name, order: 5e5, ...droidModelFields(a, tr.file), ctx: null, sub: 0, halt: st.halt, file: tr.file, codeMode: false, eta: st.eta || null };
    o.quiet = tr.tick(o.status === 'busy', scanDt); o.alert = alertOf(o);
    o.project = classify(st.files, { title: o.title, prompt: o.prompt, cwd: o.cwd, home: HOME, pin: pinOf(name) });
    out.push(o);
  }
  if (dirty) saveDroids();
  return out;
}

// ── Google Antigravity CLI（agy，config.json 的 antigravity 打开才起作用）。规则和状态栏取数脚本在 agy.mjs，合规的来龙去脉见那个文件开头 ──
// 只做：他本人开窗口 / 发话、墙上的忙 / 闲 / 交付、归档接回。忙闲看状态栏 tap（agy 自己报的 agent_state），交付的正文看 agy 的对话记录。
// 会话号 = agy 的 conversation_id：第一次说话以后才有，之前这个窗口留在「启动中」（屏幕照常给）
const AGY_HOME = path.join(HOME, '.gemini');
const AGY_DIR = path.join(DATA, 'agy');                  // 每个窗口的 --settings 文件和 tap 文件：<tmux 名>.settings.json / <tmux 名>.tap.json
const AGYS_FILE = path.join(DATA, 'agys.json');          // 总控台起的 agy 窗口：tmux 名 → {cwd, at, prompt, cid, file, model, sent}。关着也读：以前起的窗格不当成「启动中」
let agys = {};
try { agys = JSON.parse(fs.readFileSync(AGYS_FILE, 'utf8')) || {}; } catch {}
fixAtOnLoad('agy', agys, saveAgys);
function saveAgys() { if (READONLY) return; const tmp = AGYS_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(agys, null, 1)); fs.renameSync(tmp, AGYS_FILE); }
const agyTracks = new Map();
const isAgyFile = (f) => typeof f === 'string' && f.startsWith(AGY_HOME + '/');
const agyTapFile = (name) => path.join(AGY_DIR, name + '.tap.json');
const agySetFile = (name) => path.join(AGY_DIR, name + '.settings.json');
function readAgyTap(name) { try { return JSON.parse(fs.readFileSync(agyTapFile(name), 'utf8')); } catch { return null; } }
function ensureAgySettings(name) {   // 领回的窗格补回本窗口的设置文件（dropAgyFiles、下一次接回都认这个路径）
  if (READONLY || fs.existsSync(agySetFile(name))) return;
  try { fs.mkdirSync(AGY_DIR, { recursive: true }); fs.writeFileSync(agySetFile(name), JSON.stringify(agySettings(process.execPath, path.join(DIR, 'agy.mjs'), agyTapFile(name)))); } catch {}
}
// 领回登记丢了的窗格之前先问归档：会话号（或日志里只记的前 8 位）是归档 / 删掉过的那条，或归档记着这个窗格名，一律不领回，要他自己点「接回」。
// 放行的只有「正接回到这个窗格」的那一条（state restoring、tmux 是它、会话号也对得上），和还在 8 秒撤销期里的 archiving（卡片照旧在墙上，到点 stopSession 要从墙上找到它）
function archivedClaim(name, id, prefix) {
  const hit = (k) => typeof k === 'string' && (id ? k === id : !!prefix && k.startsWith(prefix));
  if ((archive.dropped || []).some((x) => x && hit(x.sid))) return true;
  for (const [k, it] of Object.entries(archive.items)) {
    if (!it || it.state === 'archiving') continue;
    if (it.state === 'archived' && it.lost) continue;   // 记成「进程退出」的：窗格其实还活着（卡片一时没读出来），就该领回；真退出的窗格本来就不在，领不到
    if (it.state === 'restoring' && it.tmux === name) { if (!hit(k)) return true; }
    else if (hit(k) || it.tmux === name) return true;
  }
  return false;
}
// 登记丢了的活窗格（旧版一拍找不到就删过登记）能不能领：总控台起的名字、活着、这一拍在、三家登记和 Claude / Codex 都不认它
const orphanPane = (p, claudePanes) => /^ccb-[\w-]+$/.test(p.name) && !offHas(p) && alive(p.pid) && !Object.hasOwn(agys, p.name) && !Object.hasOwn(droids, p.name) && !Object.hasOwn(agents, p.name)
  && !claudePanes.has(p.name) && !allSessions.some((s) => s.pid === p.pid);
// 同一段对话有几个活窗格（接回过不止一次、旧的没死，见过一段开出三个、另一段两个）：只领回最新有动静的那个
// （tmux 的 window_activity，Antigravity 再比 tap 的时间），其余的记一行 *-dup、「启动中」卡片上带 dup，不关：关 Antigravity 窗口只有他本人能点
const bornAt = (x) => (x.p ? x.p.created : x.created) || 0;
const newestFirst = (list) => list.sort((a, b) => (b.act - a.act) || (bornAt(b) - bornAt(a)));   // window_activity 只到秒：一样新时后开的那个优先，不由枚举顺序定
const dupPanes = new Map();   // 窗格名 → { kind: droid | agy | claude | codex, sid, keep }
function noteDups(kind, sid, keep, names) {
  for (const n of names) {
    const was = dupPanes.get(n);
    if (was && was.keep === keep && was.sid === sid) continue;
    dupPanes.set(n, { kind, sid, keep });
    console.log(`${kind}-dup ${new Date().toISOString()} ${n} ${String(sid || '-').slice(0, 8)} 同一段对话领回到 ${keep}，这个窗格不领回、不关`);
  }
}
// 起窗格的命令（tmux 的 pane_start_command，参数里的制表符、换行它自己转义成 \t \n，所以放在 cwd 前面不会拆错）开头的 `<…/droid> --resume <会话号>`：
// 旧版接回 Droid 不写 `droid … resume` 日志行、归档也不记 was，登记丢了以后只剩这个认得出窗格是哪段对话。
// 只认开头：任务原文也在 argv 里（Claude 新窗口在最后、Droid 新窗口在 -- 后面），原文里贴的一行「droid --resume X --cwd …」不能把别的窗格认成 X。
// 总控台接回 Droid 一直是 droidBin, '--resume', sid, '--cwd', dir；路径带空格时 tmux 给它加双引号
const resumeOf = (cmd) => { const m = /^(?:"[^"]*\/droid"|(?:\S*\/)?droid)\s+--resume\s+([\w-]+)(?=\s|$)/.exec(cmd || ''); return m && SID_RE.test(m[1]) ? m[1] : null; };
// 这段对话现在登记在哪个还在的窗格上（有就是它在用，孤儿窗格都算重复份）
function liveHolder(kind, sid) {
  const reg = kind === 'droid' ? droids : agys, key = kind === 'droid' ? 'sid' : 'cid';
  return Object.keys(reg).find((k) => reg[k] && reg[k][key] === sid && panes.some((p) => p.name === k && !offHas(p))) || null;
}
// cands：[{ kind, p, sid, act, … }]。按会话号分组（认不出会话号的各算各的），每组只把最新有动静的交给 claim；已经有活窗格登记着这段对话的，一个都不领
function claimNewest(cands, claim) {
  const groups = new Map();
  for (const c of cands) { const k = c.kind + ':' + (c.sid || '@' + c.p.name); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); }
  for (const list of groups.values()) {
    const held = list[0].sid ? liveHolder(list[0].kind, list[0].sid) : null;
    newestFirst(list);
    const win = held ? null : list[0];
    if (list[0].sid) noteDups(list[0].kind, list[0].sid, held || win.p.name, list.filter((x) => x !== win).map((x) => x.p.name));
    if (win) claim(win);
  }
}
function dropAgyFiles(name) { if (READONLY) return; for (const f of [agyTapFile(name), agySetFile(name)]) try { fs.unlinkSync(f); } catch {} }
const agyOfSid = (sid) => Object.keys(agys).find((k) => agys[k].cid === sid) || null;
// agyReject 的 human（「只认他本人」那道门）过不过：他本人过；config.json 的 antigravityAuto 打开时别的窗口和总控台的自动化也过（默认关，见 agy.mjs 开头）
const agyHuman = (human) => human === true || CONFIG.antigravityAuto === true;
// 关 Antigravity 窗口（「启动中」的取消、墙上的归档）只结束本机进程、不碰 Google 的服务，不归上面那道合规闸管：
// 他本人照旧直接关；别的窗口照他的话关，要在请求里写 why（他的原话或理由，2–300 字），过了记一行日志「agy … <窗口> close agent why=…」；
// 没写 why 的照旧拒：总控台的自动收工、清理脚本不会顺手关掉他的窗口。开、发话、点选择框、接回、删归档不在这里，照旧只认他本人。
// 12/11：旧的 Antigravity 卡也要能让别的窗口代关，不用本人一张张点
function agyCloseGate(body, human) {
  if (agyHuman(human)) return { bad: '', why: '' };
  const why = typeof body.why === 'string' ? body.why.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim() : '';   // 控制、格式（零宽、方向）字符先换成空格：看不见的 why 不算，日志也切不成两行
  const n = [...why].length;   // 按字数（码点），一个 emoji 算 1 个字
  if (n < 2 || n > 300) return { bad: 'Antigravity 窗口只能由他本人从总控台界面停掉；别的窗口照他的话关，请求里要带 why（他的原话或理由，2–300 字），会记进日志', why: '' };
  return { bad: '', why };
}
const agyCloseLog = (what, why) => console.log(`agy ${new Date().toISOString()} ${what} close agent why=${JSON.stringify(why)}`);
const agySkip = (human) => human !== true && CONFIG.antigravityAuto === true;   // 不是他本人开的窗口跟前没人点「允许」：加 --dangerously-skip-permissions
// 自动开的 Antigravity 窗口的机械上限（12/9，总管 khalil-4c：常开 antigravityAuto 之前先有一个不靠各窗口自觉的上限；lane.py 读 /api/state 的 agyAuto 照着显示）。
// 不是他本人开 / 接回的：先现读内存压力（kern.memorystatus_vm_pressure_level），按它定上限（agyAutoCap：1 档 2 个、2 档 1 个，4 档、别的值、读不到、读不懂、超时都是 0，不知道就停）；
// 再数自动开的、还活着或正在开的有几个，到上限就拒。上限不进 config：不给自动化一个能自己调大的口子。
// 数和占位必须在调用方的第一个 await 之前同步做完：两个同时来的请求，后一个要数得到前一个的占位。宁多数不少数。
const AGY_AUTO_CAP = 2, AGY_HOLD_MS = 60000, AGY_VIEW_MS = 30000;
const agyHolds = new Map();   // 正在开的自动窗口：tmux 名 → 占位的时间。只在内存；launches 里那份在窗格出现之前可能被 pendingLaunches 清掉，所以另记一份
let agyPressure = { pressure: null, at: null };   // 最近一次读数（/api/state 的 agyAuto 用它）
const parseVmPressure = (s) => (typeof s === 'string' && /^\s*\d{1,3}\s*$/.test(s) ? Number(s.trim()) : null);
function readBootId() {
  if (SANDBOX && process.env.CCBOARD_BOOT_ID_FILE) return parseBootId(readDataFile(process.env.CCBOARD_BOOT_ID_FILE).text);
  try {
    const r = spawnSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], { encoding: 'utf8', timeout: 2000 });
    if (!r.error && r.status === 0) return parseBootId(r.stdout);
  } catch {}
  return null;
}
function readBootAt() {
  if (SANDBOX) return parseBootAt(process.env.CCBOARD_BOOT_AT);
  try {
    const r = spawnSync('/usr/sbin/sysctl', ['-n', 'kern.boottime'], { encoding: 'utf8', timeout: 2000 });
    if (!r.error && r.status === 0) return parseBootAt(r.stdout);
  } catch {}
  return null;
}
function readVmPressure() {
  let out = null;
  if (SANDBOX && process.env.CCBOARD_VMPRESSURE_FILE) { try { out = fs.readFileSync(process.env.CCBOARD_VMPRESSURE_FILE, 'utf8'); } catch {} }   // 只有试验服务认（同 CCBOARD_LOADAVG_FILE）：线上设了也照读 sysctl
  else try { const r = spawnSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { encoding: 'utf8', timeout: 2000 }); if (!r.error && r.status === 0) out = r.stdout; } catch {}
  agyPressure = { pressure: parseVmPressure(out), at: Date.now() };
  return agyPressure.pressure;
}
const agyCmdAuto = (cmd) => String(cmd || '').includes('--dangerously-skip-permissions');   // 登记丢了再领回的窗格：起它的命令带跳过确认 = 自动开的
function agyAutoOpen(now = Date.now()) {
  const live = new Set(panes.map((p) => p.name)), n = new Set();
  for (const k of Object.keys(agys)) if (agys[k] && agys[k].auto === true && live.has(k)) n.add(k);
  for (const [k, at] of [...agyHolds]) {
    if (now - at >= AGY_HOLD_MS || (live.has(k) && Object.hasOwn(agys, k) && !agys[k].opening)) agyHolds.delete(k);   // 过了宽限，或窗格已经起来、登记好了（上面按 agys 数）
    else n.add(k);
  }
  for (const [k, L] of launches) if (L && L.provider === 'antigravity' && L.auto === true && !(Object.hasOwn(agys, k) && !agys[k].opening)) n.add(k);   // 正在开、还没登记的
  return n.size;
}
// 上限按内存压力分档（12/9 总管定「丙」）：1 档 AGY_AUTO_CAP（2）个，2 档 1 个，4 档、别的值、读不到 0 个（拒）。
// 总控台刚启动、还没扫过一遍窗格时也是 0（审查 F1）：panes 还是空的，活着的自动窗口一个都数不到，计数是 0 会放行；同 watchTidy、relayAttempt 里的 !panesAt，不知道就停。
// 压力和上限的对应只写在这里：闸（agyAutoGate）和 /api/state 的 agyAuto.cap 都用它，lane.py 只看 open 和 cap。no：上限是 0 时拒的原因
function agyAutoCap(p) {
  if (p === null) return { cap: 0, no: '读不到内存压力，不开新的自动窗口' };
  if (!panesAt) return { cap: 0, no: '总控台刚启动、还没数清窗口，稍后再开' };
  const cap = p === 1 ? AGY_AUTO_CAP : p === 2 ? 1 : 0;
  return { cap, no: cap > 0 ? '' : '内存压力 ' + p + ' 档，不开新的自动窗口' };
}
function agyAutoGate() {
  const p = readVmPressure(), { cap, no } = agyAutoCap(p);
  if (no) return no;
  const n = agyAutoOpen();
  if (n >= cap) return cap < AGY_AUTO_CAP ? '内存压力 ' + p + ' 档，自动开的 Antigravity 窗口最多 ' + cap + ' 个，已有 ' + n + ' 个' : '自动开的 Antigravity 窗口已有 ' + n + ' 个（上限 ' + cap + '）';
  return '';
}
function agyHold(name, L) { agyHolds.set(name, Date.now()); launches.set(name, { ...L, at: Date.now(), provider: 'antigravity', auto: true }); }
function agyUnhold(name) { agyHolds.delete(name); const L = launches.get(name); if (L && L.auto === true) launches.delete(name); }
function agyAutoView() {   // 开关开着时读数旧过 AGY_VIEW_MS 才重读；关着只在头一次读一下（读数的时间不跟着变，只回变过的那套不会每半分钟多给一次 agyAuto）。cap 按这次的读数分档（0 / 1 / 2），没数清窗口时 0
  if (agyPressure.at === null || (CONFIG.antigravityAuto === true && !(Date.now() - agyPressure.at < AGY_VIEW_MS))) readVmPressure();
  return { on: CONFIG.antigravityAuto === true, open: agyAutoOpen(), cap: agyAutoCap(agyPressure.pressure).cap, pressure: agyPressure.pressure, at: agyPressure.at };
}
const isAgySid = (sid) => !!sid && (!!agyOfSid(sid) || archive.items[sid]?.provider === 'antigravity' || allSessions.some((x) => x.sid === sid && x.provider === 'antigravity'));
// 开在主目录的（界面新任务都是 ~）：改开在 ~/Projects。agy 的信任名单里只有 ~/Projects（主目录会先弹「信任这个文件夹吗」），它也不认 FOLDER_NOTE 那种附注
const agyDir = (dir) => (sameDir(dir, HOME) && fs.existsSync(path.join(HOME, 'Projects')) ? path.join(HOME, 'Projects') : dir);
// 他的话：USER_INPUT 里 <USER_REQUEST> 那段。模型的话：PLANNER_RESPONSE / ASK_QUESTION 的正文；别的 MODEL 步骤（改文件、跑命令……）各算一步。
// 一轮的交付 = 这一轮最后一段模型的话，到 tap 报回 idle 才算（agySessions 里收）。step_index 只认往前走的：记录在 CHECKPOINT 会整份重写，重读不重复算
function applyAgy(st, d) {
  if (typeof d.step_index === 'number') { if (st.lastStep != null && d.step_index <= st.lastStep) return; st.lastStep = d.step_index; }
  const ts = agyTs(d.created_at);
  if (d.type === 'USER_INPUT' && d.source !== 'MODEL') {
    const text = cleanPrompt(agyUserText(d.content));
    if (text) {
      if (st.lastText) { st.result = st.lastText; st.resultAt = st.lastTextAt; }   // 上一轮最后那段话 = 上一轮的交付（它停下来之前他又说了一句也一样）
      st.turnAt = ts; st.steps = 0; st.note = null; st.tool = null; st.done = false; st.lastText = null; st.lastTextAt = null; st.halt = null;
      st.prompt = text; st.promptAt = ts; if (!isRelayText(text)) st.nHuman++; if (!st.firstPrompt) st.firstPrompt = text;
    }
  } else if (d.source === 'MODEL') {
    const calls = Array.isArray(d.tool_calls) ? d.tool_calls.filter((x) => x && typeof x === 'object') : [];
    const talk = d.type === 'PLANNER_RESPONSE' || d.type === 'ASK_QUESTION';
    const text = talk ? agyText(d.content).trim() : '';
    if (text) { st.lastText = text; st.lastTextAt = ts; st.note = text; st.noteAt = ts; const eta = etaIn(text); if (eta) st.eta = { at: ts, mins: eta }; }
    for (const c of calls) noteTool(st.files, c.args || '');
    if (!talk && d.type !== 'CHECKPOINT') { st.steps++; st.nTools++; st.tool = agyStepLine(d) || String(d.type || 'step').slice(0, 40); if (!calls.length) noteTool(st.files, d.content || ''); if (agyEdit(d)) st.nEdits++; }
    else if (calls.length) st.tool = agyStepLine(d) || st.tool;
  }
  st.lastAt = ts || st.lastAt;
}
// 最后一行没有换行结尾（agy 在 CHECKPOINT 整份重写时可能这样写）：试着当一整条读；下次接着读时从这一行开头重读，step_index 去重
function agyRest(st, rest) { if (!rest || rest.length < 12) return; let d; try { d = JSON.parse(rest.toString('utf8')); } catch { return; } if (d && typeof d === 'object') applyAgy(st, d); }
// 读法（FIX-1）：同一个文件变长了 → 从上次读到的地方接着读；整份重写（inode 换了 / 变小了）→ 只扫最后 TAIL_FIRST，交给原来的状态（step_index 去重），不往前扩；
// 第一次读才在读不到他的话时往前扩（每条记录只扩这一次）。原来每次变化都整段重读、还会扩到 16 / 48 MB，跑在 1.2 秒一拍的 scanSessions 里
class AgyTrack extends Track {
  constructor(sid, cwd, file) { super(sid, cwd, null); this.file = file || null; this.codex = true; this.mk = newCodexState; this.ap = applyAgy; this.st = this.mk(); this.key = ''; this.tapAt = 0; }
  refresh() {
    if (!this.file) return;
    let stt; try { stt = fs.statSync(this.file); } catch { return; }       // 还没写出来：留着上一份
    const key = stt.size + ':' + stt.mtimeMs + ':' + stt.ino; if (key === this.key) return;
    this.key = key;
    const tail = (st, from, drop) => { const rest = scanRange(this.file, from, stt.size, drop, null, (d) => applyAgy(st, d)); agyRest(st, rest); return rest.length; };
    if (this.loaded && stt.ino === this.ino && stt.size >= this.pos) { this.pos = stt.size - tail(this.st, this.pos, false); return; }   // 接着写的
    if (this.loaded) { const from = Math.max(0, stt.size - TAIL_FIRST); this.pos = stt.size - tail(this.st, from, from > 0); this.ino = stt.ino; return; }   // 整份重写
    let span = Math.min(stt.size, TAIL_FIRST), left = 0;
    for (;;) {
      const st = this.mk(); left = tail(st, stt.size - span, span < stt.size); this.st = st;
      if (st.prompt || span >= stt.size || span >= TAIL_MAX) break;
      span = Math.min(stt.size, TAIL_MAX, span * 4);
    }
    this.pos = stt.size - left; this.ino = stt.ino; this.loaded = true;
  }
  tick(busy, dt) {                                        // 「在忙却没动静」：记录和 tap 都没变才累计
    const mark = this.key + ':' + this.tapAt;
    if (!busy || mark !== this.mark) { this.mark = mark; this.quiet = 0; return 0; }
    this.quiet += dt; return this.quiet;
  }
}
function readAgyTurns(file, want) {
  const size = fs.statSync(file).size, turns = []; let cur = null, last = -1;
  const one = (d) => {
    if (typeof d.step_index === 'number') { if (d.step_index <= last) return; last = d.step_index; }
    if (d.type === 'USER_INPUT' && d.source !== 'MODEL') { const t = cleanPrompt(agyUserText(d.content)); if (t) { cur = { prompt: t, at: agyTs(d.created_at), results: [], steps: 0, last: null }; turns.push(cur); } }
    else if (cur && d.source === 'MODEL') {
      if (d.type === 'PLANNER_RESPONSE' || d.type === 'ASK_QUESTION') { const t = agyText(d.content).trim(); if (t) cur.last = { text: t, at: agyTs(d.created_at) }; }
      else if (d.type !== 'CHECKPOINT') cur.steps++;
    }
  };
  const rest = scanRange(file, Math.max(0, size - (8 << 20)), size, size > (8 << 20), null, one);
  if (rest.length >= 12) { let d; try { d = JSON.parse(rest.toString('utf8')); } catch {} if (d && typeof d === 'object') one(d); }   // 最后一行没有换行结尾
  for (const t of turns) { if (t.last) t.results.push(t.last); delete t.last; }   // 每轮只留最后一段（中间的是边做边说）
  return turns.slice(-want);
}
function agySessions(seen) {
  const out = []; let dirty = false;
  const claudePanes = new Set(panePid.values()), cands = [];
  for (const p of panes) {   // 有 tap.json、而且比这个窗格新：它就是 agy 窗口（tap 命令只挂在总控台开的 agy 上），领回上墙
    if (!orphanPane(p, claudePanes)) continue;
    const tap = readAgyTap(p.name);
    if (!tap || typeof tap.at !== 'number' || tap.at < (p.created || 0) - 5000) continue;
    const cid = typeof tap.cid === 'string' && SID_RE.test(tap.cid) ? tap.cid : null;
    if (archivedClaim(p.name, cid)) continue;
    cands.push({ kind: 'agy', p, sid: cid, act: Math.max(tap.at, p.act || 0), tap });
  }
  claimNewest(cands, ({ p, sid: cid, tap }) => {   // 同一个会话号的几个孤儿窗格只领回最新有动静的那个
    agys[p.name] = { cwd: typeof tap.cwd === 'string' && tap.cwd ? tap.cwd : p.cwd, at: p.created || Date.now(), prompt: '', cid, file: null, model: typeof tap.model === 'string' ? tap.model : null, restored: 'tap', ...(agyCmdAuto(p.cmd) ? { auto: true } : {}) };
    ensureAgySettings(p.name); dirty = true;
    console.log(`agy-restore ${new Date().toISOString()} ${p.name} ${String(cid || '-').slice(0, 8)} tap`);
  });
  for (const [name, a] of Object.entries(agys)) try {   // 一条坏了（记录读不了、tap 写坏）不中断整次 scanSessions
    const pane = panes.find((x) => x.name === name);
    if (!pane || offHas(pane)) continue;   // 这一拍不上墙；登记删不删由 pruneWins 定（opening 的宽限也在那里）
    const tap = readAgyTap(name), sv = agyStatus(tap);
    if (a.restored && archivedClaim(name, (tap && typeof tap.cid === 'string' && SID_RE.test(tap.cid) ? tap.cid : null) || a.cid)) continue;   // 领回时还不知道会话号、后来才报出来的：是归档里的就不上墙
    if (tap && tap.cid && tap.cid !== a.cid && SID_RE.test(tap.cid)) { if (a.cid) agyTracks.delete(a.cid); a.cid = tap.cid; a.file = null; dirty = true; }   // 第一次说话以后才有会话号；在 agy 里换了一段对话也跟着换
    if (!a.cid || !sv) continue;
    if (!a.file || !fs.existsSync(a.file)) { const f = transcriptCandidates(HOME, a.cid, tap.transcript).find((x) => fs.existsSync(x)); if (f && f !== a.file) { a.file = f; dirty = true; } }
    let tr = agyTracks.get(a.cid);
    if (!tr) { tr = new AgyTrack(a.cid, a.cwd, a.file); agyTracks.set(a.cid, tr); }
    if (a.file && tr.file !== a.file) { tr.file = a.file; tr.key = ''; }
    try { tr.refresh(); } catch {}
    tr.tapAt = tap.at || 0;
    const st = tr.st; seen.add(a.cid);
    if (!a.prompt && st.firstPrompt) { a.prompt = st.firstPrompt; dirty = true; }   // 空会话、领回的窗格：记录里他的第一句当标题，记进 agys.json
    if (!sv.busy && st.lastText) { st.result = st.lastText; st.resultAt = st.lastTextAt; st.done = true; st.note = null; st.tool = null; }   // tap 报回 idle：这一轮最后那段话就是交付
    const sent = a.sent && a.sent.at > (Date.parse(st.promptAt || '') || 0) ? a.sent : null;   // 记录没写出来（或比发的那句旧）：卡片上先写总控台替他发的那句
    const first = a.prompt || st.firstPrompt || 'Antigravity 会话';
    const ws = waitScreens.get(name);
    const o = { sid: a.cid, provider: 'antigravity', pid: pane.pid, cwd: a.cwd, startedAt: a.at, status: ws && ws.dialog ? 'waiting' : sv.status, statusAt: null,
      screen: ws ? ws.screen : null, dialog: ws ? ws.dialog : null,
      regName: name, userNamed: false, title: first.replace(/\s+/g, ' ').slice(0, 28), aiTitle: null, custom: null,
      prompt: sent ? sent.text : st.prompt || a.prompt || null, promptAt: sent ? new Date(sent.at).toISOString() : st.promptAt, ...deliver(st.result), resultAt: st.resultAt, done: st.done,
      note: st.note, noteAt: st.noteAt, tool: st.tool, steps: st.steps, turnAt: st.turnAt, lastAt: st.lastAt, ask: null,
      channel: 'tmux', tmux: name, order: 5e5, model: tap.modelName || tap.model || a.model || null, effort: null, ctx: null, sub: 0, halt: sv.halt || st.halt, file: tr.file, eta: st.eta || null, codeMode: false };   // ctx 不填：agy 报的是百分比，Claude 那格是 token 数
    o.quiet = tr.tick(o.status === 'busy', scanDt); o.alert = alertOf(o);
    o.project = classify(st.files, { title: o.title, prompt: o.prompt, cwd: o.cwd, home: HOME, pin: pinOf(name) });
    out.push(o);
  } catch (e) { agyWarn(name, e); }
  if (dirty) saveAgys();
  return out;
}
const agyWarned = new Set();
function agyWarn(name, e) { const k = name + ':' + (e && e.message); if (agyWarned.has(k)) return; agyWarned.add(k); if (agyWarned.size > 200) agyWarned.clear(); console.error(`agy ${new Date().toISOString()} ${name} card ${String((e && e.message) || e).slice(0, 160)}`); }

function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } }

// ───────────── 停住了要让人知道 ─────────────
// 一个会话现在要不要你去跟进。key 相同 = 同一件事：界面上点过「先不管」、系统通知发过一次，就不再重复。
// ── 交付摘要：它这一轮最后那段话里，扫一眼就要知道的事 ──
// head = 一句结论；ask = 要你做的那一件事；need = reply（待跟进：要你本人做决定或动手）| review（待审阅：给你的结果）| fyi（无需处理：回给别的窗口的、过程汇报）| bg（它说还在后台跑）。
// Khalil 11/12 16:05 定的：「待跟进的意思就是 Agent 做完，需要我做决定」「有时候是交付给其他 Agent 的，并不是交给我的，要分清楚」。
// 它自己在最后写了一行【待跟进】/【待审阅】/【进展】（旧写法【在跑】）就以它为准（tag = true），那一行从正文里拿掉；没写就按正文猜：
// 问你、请你定 / 选 / 回一句 → 待跟进；写明「不需要你…」或这一轮是别的窗口开的头（by = 'peer'）→ 无需处理；其余 → 待审阅。
// skip = 正文开头那一段已经整段当成 head 显示了，界面从这里往后显示，同一句话不出现两遍。
// 英文的 [Needs you] / [Review] / [FYI]（公开仓库 PR #8）只认代码块外的最后一个非空行：正文中间一行 [FYI] 会抢走结尾问你的话（卡片变灰，问题容易漏看），
// 代码块里举例写的不算，`[Review](网址)` 这种链接也不算（后面紧跟「(」）。中文的照旧从下往上找。
const DG_TAG = /^\s*(?:\*\*)?(?:【(待跟进|待审阅|在跑|进展)】|\[(needs you|review|fyi)\](?!\())(?:\*\*)?\s*[:：]?\s*(.+?)\s*$/i;
const DG_STATUS = { 待跟进: 'reply', 待审阅: 'review', 在跑: 'bg', 进展: 'fyi', 'needs you': 'reply', review: 'review', fyi: 'fyi' };
const DG_TRIO = /^\s*(?:[-*]\s*)?(?:\*\*)?(做了什么|怎么做的|一个新词)(?:\*\*)?\s*[:：]/;
const DG_LEAD = /^(结论|一句话|总结|TL;?DR|简单说|先说结论)\s*[:：]\s*/i;
const DG_COND = /的话|如果|要是|假如|万一|不满意|有问题|不对劲|随时|想要|想停|想换|不急|有空|\bif\b|(错|不对|不行|不是|没有|没出现|看不到|卡住|失败|打不开)了?[，,]?\s*(就|再)?(告诉我|跟我说|说一声|叫我)/i;
const DG_LATER = /(出来|跑完|做完|合完|验完|好了|出图)(以?后|之后|，|我)|到时|点头后|点头了再/;
const DG_NONE = /不用你|不需要你|无需你|你不用|不用管|不需要做什么|不用做什么|不用回|\bno (?:further )?(?:action|reply) (?:is )?(?:needed|required)\b|\byou (?:do not|don't) need to reply\b|nothing for you/i;
const DG_STRONG = /请你|麻烦你|需要你|要你(定|选|确认|回|做|点|看|拍板|决定|处理)|你(来)?定[。！？，]|你选(?![的了过中])|你决定(?![的了过])|你拍板|你点头|等你(回|定|选|点头|确认|拍板|说|决定|的)|回(我)?一句|回我|你自己来|你自己点|交给你|留给你|\bplease (?:confirm|choose|pick|decide|reply|approve)\b|\bi need your (?:approval|decision|input|reply)\b|\bwaiting (for|on) you\b|\byour call\b/i;
const DG_QWORD = /你|要不要|行不行|好不好|可不可以|可以吗|对吗|吗[？?]|呢[？?]|哪个|哪种|哪一|还是|\byou\b|\bshould I\b|\bwhich (?:option|approach|one)\b/i;
const dgPlain = (s) => s.replace(/`([^`]*)`/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1$2')
  .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/, '').replace(/\s+/g, ' ').trim();
const dgSentences = (p) => (p.match(/[^。！？!?]+[。！？!?]?/g) || []).map((x) => x.trim()).filter(Boolean);
const dgClip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
function digest(src, by) {
  const all = String(src || '').replace(/\r/g, '').split('\n');
  let tag = null, ti = -1, last = -1, fenced = false;
  all.forEach((l, i) => { if (/^\s*```/.test(l)) fenced = !fenced; else if (!fenced && l.trim()) last = i; });   // 代码块外的最后一个非空行
  for (let i = all.length - 1; i >= 0; i--) {
    const m = all[i].match(DG_TAG);
    if (m && (m[1] || i === last)) { tag ={ need: DG_STATUS[m[1] ?? m[2].toLowerCase()], t: dgPlain(m[3]) }; ti = i; break; }
  }
  const lines = ti < 0 ? all : all.filter((_, i) => i !== ti); const text = lines.join('\n').trimEnd();
  const blocks = []; let buf = null, fence = false;
  const push = () => { if (buf) { blocks.push(buf); buf = null; } };
  const add = (i) => { if (!buf) buf = { a: i, b: i, t: [] }; buf.b = i; buf.t.push(lines[i]); };
  lines.forEach((l, i) => {
    if (/^\s*```/.test(l)) { fence = !fence; push(); return; }
    if (fence || DG_TRIO.test(l)) { push(); return; }
    if (!l.trim() || /^\s*\|/.test(l) || /^\s*>/.test(l) || /^\s*([-*_])\s*\1\s*\1[-*_\s]*$/.test(l)) { push(); return; }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(l) || /^\s*#{1,6}\s/.test(l)) { push(); add(i); push(); return; }
    add(i);
  });
  push();
  const paras = blocks.map((b) => ({ ...b, p: dgPlain(b.t.join(' ')) })).filter((b) => b.p);
  let head = null, skip = 0;
  if (paras.length) {
    const p0 = paras[0], full = p0.p.replace(DG_LEAD, '').replace(/[：:]$/, ''), ss = dgSentences(full);
    head = ss[0] || full; if (head.length < 14 && ss[1]) head += ss[1];
    if (head.length < 14 && !ss[1] && paras[1]) { const nx = dgSentences(paras[1].p.replace(DG_LEAD, ''))[0]; if (nx) head += nx; }
    head = head.replace(/[：:]$/, '');
    if (head.length >= full.length && head.length <= 90 && lines.slice(0, p0.a).every((l) => !l.trim())) skip = lines.slice(0, p0.b + 1).join('\n').length;
    head = dgClip(head, 90);
  }
  if (tag) {
    const reply = tag.need === 'reply';
    return { text, tag: true, need: tag.need, head: reply ? head : dgClip(tag.t, 90), skip: reply ? skip : 0, ask: reply ? dgClip(tag.t, 90) : null };
  }
  const ss = []; paras.forEach((b, pi) => dgSentences(b.p).forEach((x) => ss.push({ x, pi })));
  const none = ss.some((o) => DG_NONE.test(o.x) && !DG_COND.test(o.x));
  let ask = null, score = 0;
  if (!none) for (const o of ss) {
    const u = o.x.replace(/「[^」]*」|『[^』]*』|“[^”]*”|"[^"\n]*"/g, '「」'); if (DG_COND.test(u) || DG_LATER.test(u) || DG_NONE.test(u)) continue;
    const sc = (/[？?]$/.test(u) && DG_QWORD.test(u)) || DG_STRONG.test(u) ? 2 : 0;     // 「……了告诉我」这类顺口的不算：待跟进只给要你做决定的
    if (sc && sc >= score) { score = sc; let t = o.x; if ((/[：:]$/.test(t) || t.length < 10) && paras[o.pi + 1]) t += ' ' + paras[o.pi + 1].p; ask = dgClip(t.replace(/^[，,、\s]+/, ''), 90); }
  }
  return { text, tag: false, need: ask ? 'reply' : none || by === 'peer' ? 'fyi' : 'review', head, skip, ask };
}
const digestMemo = new Map();
function deliver(src, by) {                     // 交给界面的交付：去掉状态行的正文 + 摘要。同一段话只算一次
  if (!src) return { result: null, digest: null };
  const key = (by || '') + '\u0001' + src; let d = digestMemo.get(key);
  if (!d) { d = digest(src, by); digestMemo.set(key, d); if (digestMemo.size > 300) digestMemo.delete(digestMemo.keys().next().value); }
  return { result: d.text.length > 30000 ? d.text.slice(0, 30000) + '\n\n…（太长，剩下的去终端看）' : d.text || null,
    digest: { head: d.head, ask: d.ask, need: d.need, tag: d.tag, skip: d.skip } };
}

function alertOf(s) {
  if (s.ask || s.status === 'waiting') return null;                    // 「等你选」是另一种状态，卡片上本来就写明
  if (s.status === 'busy') return s.quiet >= STALL_MS ? { kind: 'stall', key: 'stall@' + (s.turnAt || s.promptAt || ''), text: '', at: null } : null;
  if (s.halt) return { kind: s.halt.kind, key: s.halt.kind + '@' + s.halt.at, text: s.halt.text || '', at: s.halt.at };
  if (s.done && s.result) return null;
  if (!(s.note || s.steps)) return null;
  if (s.status === 'shell') return null;                               // 它放到后台的活还在跑，跑完会自己接着做，不算「没做完就停了」
  const since = s.statusAt || Date.parse(s.lastAt || '') || 0;         // 刚停下的头 3 秒先不算：最后一句话可能还没落盘
  if (Date.now() - since < 3000) return null;
  return { kind: 'unfinished', key: 'unfinished@' + (s.noteAt || s.turnAt || s.promptAt || ''), text: '', at: s.lastAt || null };
}

let scanAt = 0, scanDt = 0;
// 两次扫描至少隔 SCAN_GAP_MS：1.2 秒那一拍、记录一写就提前扫（scanSoon）、发话前那次、归档 / 接回之后那次，都从 scanSessions() 进来。
// 离上一次开始不到 SCAN_GAP_MS 的排到够了那一刻，排着的时候再来的都并进这一次；要用扫完的结果的 await 它（发话前、转发前、保温前那几次）。
// 几十个窗口一起在写时最多每秒 4 拍。时钟往回拨时最多等 SCAN_GAP_MS，不会停扫
const SCAN_GAP_MS = 250;
let scanT = null, scanQ = [];
function scanSessions(min = 0) {
  return new Promise((resolve) => {
    scanQ.push(resolve);
    if (scanT) return;
    const due = Math.max(min, Math.min(SCAN_GAP_MS, SCAN_GAP_MS - (Date.now() - scanAt)));
    if (due > 0) scanT = setTimeout(scanRun, due); else scanRun();
  });
}
function scanRun() {
  scanT = null; const q = scanQ; scanQ = [];
  try { scanNow(); } catch (e) { console.error('scan', e); }
  for (const r of q) r();
}
const lastLive = new Map();    // 上一轮还活着的会话：sid → {title, cwd, provider, file, prompt, resultAt, mid, role, lastAt, tmux, sock}；mid = 当时一轮做到一半；role = 那时架构视图里的职级
const goneSince = new Map();   // 不见了的：sid → 第一次发现不见的时间
const leaving = new Map();     // 总控台自己停掉的（归档、删除）：sid → 时间。这些不算「意外退出」
// 一起退出（P0-0，11/16 11:42、12:10 两次 19–20 个窗口一起没了）：10 秒内 ≥ 3 个会话的进程没了、又不是总控台自己停的，算一起。
// 这时连闲着的一起记成「进程退出」（同一个 crash 编号），当场留一份快照，墙顶给一条「全部接回」。单个闲着的自己退出（他 /exit）照旧不记
const CRASH_N = 3, CRASH_WIN = 10000;
const goneLog = [];            // 最近不见了的（不算总控台自己停的）：{ sid, at, p }，留 60 秒
const goneCrash = new Map();   // sid → 它算进的那一起的编号
let crashOpen = null;          // 正在成形的那一起：它最后一个之后 10 秒内又不见的也算进去（一串慢慢倒下的不拆成两起）
let roleOf = new Map();        // sid → 架构视图里的职级（chief / lead / head / former / member）：接回时总管、负责人、分支负责人先
function noteRoles(org) { try { roleOf = new Map(Object.entries((org && org.nodes) || {}).map(([sid, n]) => [sid, n.role])); } catch {} }
// 做到一半、进程没了（终端被关、崩溃、重启）：卡片以前是直接消失。现在记进归档并标成 lost，界面上留一张卡告诉你。
function watchGone(out, seen) {
  const now = Date.now(); let dirty = false;
  for (const [sid, p] of lastLive) {
    if (seen.has(sid)) { goneSince.delete(sid); dropGone(sid); continue; }                // 又出现了（恢复会话时进程号会换，中间有个空档）
    if (archive.items[sid] || leaving.has(sid)) { lastLive.delete(sid); goneSince.delete(sid); dropGone(sid); continue; }   // 总控台自己停的（归档、删除）
    if (paneHolds(p, sid)) { goneSince.delete(sid); dropGone(sid); continue; }   // 卡片读不出来、窗格还在：不算退出
    if (!goneSince.has(sid)) { goneSince.set(sid, now); goneLog.push({ sid, at: now, p }); }
  }
  clusterGone(now);
  for (const [sid, p] of lastLive) {
    if (seen.has(sid) || !goneSince.has(sid)) continue;
    const since = goneSince.get(sid);
    if (now - since < 6000) continue;                                  // 等 6 秒：恢复会话时进程号会换，中间有个空档
    const cid = goneCrash.get(sid);
    if (!p.mid && !cid) { if (now - since > CRASH_WIN + 2000) { lastLive.delete(sid); goneSince.delete(sid); } continue; }   // 闲着的：等过了「一起退出」的窗口还是单个，就不记
    archive.items[sid] = { sid, provider: p.provider, ...lostDetails(sid, p),
      archivedAt: now, state: 'archived', lost: true, lostAt: since, role: p.role || null, lastAt: p.lastAt || 0, ...(cid ? { crash: cid, idle: !p.mid } : {}),
      ...(p.pid > 1 && Number.isFinite(p.startedAt) && !alive(p.pid) ? { deadPid: p.pid, deadStart: p.startedAt } : {}),   // 这一刻进程真没了（ESRCH）、登记里有 startedAt 才记：留下的旧登记以后号被别的进程占了，scanNow 认得出是它（EPERM / 还活着 / 没 startedAt = 说不准，不记，照旧）
      ...(p.tmux ? { was: { tmux: p.tmux, sock: p.sock || null, pid: p.panePid || null } } : {}) };   // 接回前拿它去问旧窗格真死了没有（keepOld）
    dirty = true; lastLive.delete(sid); goneSince.delete(sid);
    if (cid) {                                                         // 记成 lost 以后就不再挂在 goneCrash 上：它被接回、又上墙时不该把自己从这一起里拿掉（不然横幅的总数越接越小）
      goneCrash.delete(sid); for (let i = goneLog.length - 1; i >= 0; i--) if (goneLog[i].sid === sid) goneLog.splice(i, 1);
      const c = archive.crashes && archive.crashes[cid];
      if (c && !c.alerted) { c.alerted = true; queueAlert(c.sids.length + ' 个窗口', 'crash'); }   // 合成一条，等真记成进程退出了再发（看不到会话登记的那一轮不算）
    } else queueAlert(p.title, 'gone', sid);
  }
  for (const s of out) {
    const tr = tracks.get(s.sid) || codexTracks.get(s.sid) || droidTracks.get(s.sid) || agyTracks.get(s.sid);
    lastLive.set(s.sid, { ...(s.provider === 'claude' ? { pid: s.pid, startedAt: s.startedAt } : {}), title: s.title, cwd: s.cwd, provider: s.provider || 'claude', model: isGemini(s.model) && s.provider !== 'droid' && s.provider !== 'antigravity' ? s.model : null, ...(s.provider === 'droid' ? droidKeep(s.tmux) : {}), file: (tr && tr.file) || s.file || null, prompt: s.prompt, resultAt: s.resultAt, project: s.project, regName: s.regName, userNamed: s.userNamed, aiTitle: s.aiTitle || null, firstPrompt: firstPromptOf(s.sid),
      mid: s.status === 'busy' || s.status === 'waiting', role: roleOf.get(s.sid) || null, lastAt: Math.max(Date.parse(s.lastAt || '') || 0, s.statusAt || 0), tmux: s.tmux || null, sock: s.tmux ? sockFor(s.tmux) : null, panePid: s.tmux ? (panes.find((q) => q.name === s.tmux) || {}).pid || null : null });
  }
  for (const [sid, t] of leaving) if (now - t > 120000) leaving.delete(sid);
  if (dirty) saveArchive();
}
// Droid / Antigravity 的卡片这一拍没出来（tap 读不到、记录一时找不到、登记丢了），窗格却还在 tmux 里、窗格进程也在：不算进程退出，不记进归档、不排进「全部接回」。
// 只有窗格不在列表里了（那台枚举成功没它 / 套接字文件不在 / pid 死了时 refreshPanes 就不留它）、确定下墙（offHas）或窗格进程 ESRCH 才算。
// 窗格里已经换成别的会话（登记的会话号不是它）的，照旧按退出算。Claude 不走这里：它的「在不在」本来就看会话登记里那个进程活没活
function paneHolds(p, sid) {
  if (!p.tmux || (p.provider !== 'droid' && p.provider !== 'antigravity')) return false;
  const q = panes.find((x) => x.name === p.tmux);
  if (!q || offHas(q) || pidGone(q.pid)) return false;
  const reg = p.provider === 'droid' ? (Object.hasOwn(droids, p.tmux) ? droids[p.tmux] : null) : (Object.hasOwn(agys, p.tmux) ? agys[p.tmux] : null);
  const cur = reg ? (p.provider === 'droid' ? reg.sid : reg.cid) : null;
  return !cur || cur === sid;
}
function dropGone(sid) {
  for (let i = goneLog.length - 1; i >= 0; i--) if (goneLog[i].sid === sid) goneLog.splice(i, 1);
  const cid = goneCrash.get(sid); goneCrash.delete(sid);
  const c = cid && archive.crashes && archive.crashes[cid];
  if (c && !(archive.items[sid] && archive.items[sid].crash === cid)) { c.sids = c.sids.filter((x) => x !== sid); saveArchive(); }   // 还没记成进程退出就回来了：不算这一起
}
function clusterGone(now) {
  for (let i = goneLog.length - 1; i >= 0; i--) if (now - goneLog[i].at > 60000) goneLog.splice(i, 1);
  if (archiveBlocked) {
    if (goneLog.length >= CRASH_N) { console.error('crash skip', archiveBlocked); goneLog.length = 0; }
    return;
  }
  const open = crashOpen && archive.crashes && archive.crashes[crashOpen];
  if (open) {
    for (const g of [...goneLog]) if (!goneCrash.has(g.sid) && g.at >= open.at && g.at - open.last <= CRASH_WIN) joinCrash(open, g);
    if (now - open.last > CRASH_WIN) { crashOpen = null; closeCrash(open); }
    return;
  }
  crashOpen = null;
  const free = goneLog.filter((g) => !goneCrash.has(g.sid)).sort((a, b) => a.at - b.at);
  for (let i = 0; i < free.length; i++) {
    const win = free.filter((g) => g.at >= free[i].at && g.at - free[i].at <= CRASH_WIN);
    if (win.length >= CRASH_N) { crashOpen = newCrash(win).id; return; }
  }
}
function joinCrash(c, g) {
  if (!c.sids.includes(g.sid)) c.sids.push(g.sid); c.last = Math.max(c.last, g.at);
  const it = archive.items[g.sid];
  if (it && it.lost) {                              // 做到一半的那几个可能在这一起成形之前已经记成进程退出了：补上编号，不再挂在 goneCrash 上
    if (!it.crash) it.crash = c.id;
    for (let i = goneLog.length - 1; i >= 0; i--) if (goneLog[i].sid === g.sid) goneLog.splice(i, 1);
  } else goneCrash.set(g.sid, c.id);
  saveArchive();
}
// 这一起合上（最后一个之后 10 秒没有新的）时重写 crash.json：成形之后才并进来的也在里面
function closeCrash(c) {
  if (!c || !c.dir) return;
  try { fs.writeFileSync(path.join(c.dir, 'crash.json'), JSON.stringify({ id: c.id, at: new Date(c.at).toISOString(), last: new Date(c.last).toISOString(),
    sessions: c.sids.map((sid) => { const it = archive.items[sid] || {}; return { sid, title: it.title || null, idle: it.idle === true, role: it.role || null, lastAt: it.lastAt ? new Date(it.lastAt).toISOString() : null, lostAt: it.lostAt ? new Date(it.lostAt).toISOString() : null }; }) }, null, 1)); } catch {}
}
const CRASH_DIR = path.join(DATA, 'crash');
function newCrash(win) {
  archive.crashes = archive.crashes || {};
  const at = win[0].at, id = 'c' + at.toString(36);
  const c = { id, at, last: at, sids: [], state: 'new', done: 0, failed: [], why: null, load: null, next: null, dir: null };
  archive.crashes[id] = c;
  for (const g of win) joinCrash(c, g);
  const keep = Object.values(archive.crashes).sort((a, b) => b.at - a.at).slice(0, 10).map((x) => x.id);   // 只留最近 10 起
  for (const k of Object.keys(archive.crashes)) if (!keep.includes(k)) delete archive.crashes[k];
  c.dir = READONLY ? null : snapDir(at); saveArchive();   // 只读的预览不写快照
  console.log(`crash ${new Date().toISOString()} ${id} n=${c.sids.length} ${c.dir || 'dry'}`);
  if (c.dir) snapCrash(c, win).catch((e) => console.log(`crash ${new Date().toISOString()} ${id} 快照没写完：${e.message}`));
  return c;
}
// 当场快照：<数据目录>/crash/<时间>/。判定一起退出的那一轮就写（log show 限时 30 秒、最多 2 MB），只留最近 10 份
const LOGSHOW = SANDBOX ? process.env.CCBOARD_LOGSHOW || null : '/usr/bin/log';   // 试验场里不跑真的 log show（测试给一个假命令）
function snapDir(at) {
  const base = fileStamp(at);
  let dir = path.join(CRASH_DIR, base), k = 1;
  while (fs.existsSync(dir)) dir = path.join(CRASH_DIR, base + '-' + ++k);
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  try { const old = fs.readdirSync(CRASH_DIR).filter((f) => /^\d{8}-\d{6}(-\d+)?$/.test(f)).sort(); for (const f of old.slice(0, Math.max(0, old.length - 10))) fs.rmSync(path.join(CRASH_DIR, f), { recursive: true, force: true }); } catch {}
  return dir;
}
function tailLines(file, n, distinguishMissing = false) {
  try { const fd = fs.openSync(file, 'r'); try { const size = fs.fstatSync(fd).size, len = Math.min(size, 256 << 10), buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len); return buf.toString('utf8').split('\n').filter((l, i, a) => l || i < a.length - 1).slice(-n).join('\n') + '\n'; } finally { fs.closeSync(fd); } } catch (e) { return distinguishMissing && e.code === 'ENOENT' ? '' : null; }
}

const LIVE_FILE = path.join(DATA, 'live.json'), bootIgnore = new Map();
let bootNow = null, bootAt = null, rebootNote = null, liveReady = false, lastLiveKey = null, liveAt = 0;
let unsavedBatch = null, autoBatch = null;   // 本次服务启动最多自动排一次。熔断后等下次启动。
function writeLive() {
  if (!liveReady || READONLY || !sessionsScanned || !bootNow) return;
  const items = snapshotItems(lastLive, { archived: archive.items, leaving });
  const key = JSON.stringify(Object.keys(items).sort()), now = Date.now();
  if (key === lastLiveKey && now >= liveAt && now - liveAt < 60000) return;
  try {
    saveSynced(LIVE_FILE, { v: 1, boot: bootNow, at: now, items });
    lastLiveKey = key; liveAt = now;
  } catch (e) { console.error('live save', e.code || e.message); }
}
function lostDetails(sid, p) {
  const account = readTap(sid)?.account;
  return { ...(typeof account === 'string' && account.trim() ? { account } : {}),
    title: p.title, cwd: p.cwd, file: p.file, prompt: p.prompt, ...titleKeep(p.aiTitle, p.firstPrompt),
    resultAt: p.resultAt, project: p.project, ...(isGemini(p.model) ? { gemini: p.model } : {}),
    ...(p.droid ? { droid: p.droid } : {}), ...nameOf(p) };
}
function recordReboot(plan, snap, now) {
  const { id, add, why } = plan, sids = Object.keys(add);
  for (const sid of sids) archive.items[sid] = { ...add[sid], ...lostDetails(sid, snap.items[sid]) };
  if (archive.rebootPause) clearPause(archive.rebootPause.id);
  archive.crashes[id] = { id, reboot: true, boot: bootNow, at: now, last: now, snapAt: snap.at,
    sids, failed: [], done: 0, state: why ? 'stopped' : 'new', why, load: null, next: null,
    autoAtRecord: plan.autoAtRecord, auto: { trips: 0 }, quiet: true };
  archive.rebootPause = { id, sids: [...sids] };
  relayQ.hold(new Set(sids), id, now);
  saveArchive();
}
function rebootAtStart() {
  bootAt = readBootAt();
  bootNow = readBootId();
  const raw = readDataFile(LIVE_FILE), live = raw.code ? raw : parseLive(raw.text);
  const exits = tailLines(TMUX_EXIT_LOG, 2000, true);
  const stand = standingNow(), now = Date.now(), on = resumeConf();
  const plan = rebootPlan({ archive: archiveRead, live, bootNow, now, on, archived: archive.items,
    crashes: archive.crashes, leaving, ended: exits == null ? null : endedNames(exits),
    chief: chiefNow().sid, standing: stand.ok ? sid => standingRole(sid, stand) : null });
  const snap = live.data, count = snap ? Object.keys(snap.items).length : 0;
  // 整批都已归档时也要忽略旧登记，否则第一次扫描会把原归档删掉。
  if (plan.record || plan.skip.archived.length || plan.skip.leaving.length) {
    for (const [sid, p] of Object.entries(snap.items)) if (p.pid) bootIgnore.set(sid, p.pid);
  }
  let why = archiveBlocked ? 'save' : plan.why;
  try {
    if (plan.record) recordReboot(plan, snap, now);
    else if (why) {
      if (why !== 'boot' || count) rebootNote = { why, at: now, ...(archiveBlocked ? { blocked: true } : {}), ...(archiveBad?.copy ? { file: archiveBad.copy } : {}) };
      if (plan.aside) fs.renameSync(LIVE_FILE, LIVE_FILE + '.held-' + now);
    }
    if (!archiveBlocked) liveReady = true;
    if (live.ok && !why && archive.crashes[plan.id]?.boot === bootNow) autoBatch = plan.id;
  } catch (e) {
    if (plan.record) {
      why = 'save'; rebootNote = { why, at: now };
      unsavedBatch = plan.id;
    }
    console.error('reboot-save', e.code || e.message);
  }
  const batch = autoBatch && archive.crashes[autoBatch];
  const auto = why || (plan.auto || (batch && autoNext(batch, { bootNow, now, on })) ? 'on' : batch?.why || 'off');
  console.log(`reboot ${new Date(now).toISOString()} ${plan.id || '-'} boot=${bootNow?.slice(0, 8) || '-'} snap=${raw.code === 'ENOENT' ? 'none' : count} rec=${Object.keys(plan.add).length} skip=${plan.skip.archived.length}/${plan.skip.leaving.length} ended=${plan.ended.length} agy=${plan.agy.length} auto=${auto}${exits === '' ? ' exitlog=none' : ''}${stand.ok ? '' : ' standing=unknown'}`);
}
function rebootQuiet(sid) {
  return archive.rebootPause?.sids.includes(sid) === true;
}
function clearPause(id) {
  if (archive.rebootPause?.id === id) delete archive.rebootPause;
  const c = archive.crashes[id];
  if (c?.reboot) c.quiet = false;
}
function resumeAfterSend(sid) {
  if (!rebootQuiet(sid)) return;
  const pause = archive.rebootPause;
  pause.sids = pause.sids.filter(s => s !== sid);
  if (!pause.sids.length) clearPause(pause.id);
  // 发话已经成功。不能因归档写失败让界面重发同一句。
  try { saveArchive(); } catch (e) { console.error('reboot-unmute', e.code || e.message); }
}

async function snapCrash(c, win) {
  const put = (f, t) => { try { fs.writeFileSync(path.join(c.dir, f), t); } catch {} };
  put('crash.json', JSON.stringify({ id: c.id, at: new Date(c.at).toISOString(), sessions: win.map((g) => ({ sid: g.sid, title: g.p.title, mid: g.p.mid, role: g.p.role, lastAt: g.p.lastAt ? new Date(g.p.lastAt).toISOString() : null, goneAt: new Date(g.at).toISOString(), tmux: g.p.tmux, sock: g.p.sock })) }, null, 1));
  const ml = tailLines(path.join(DATA, 'machine.log'), 120); if (ml !== null) put('machine.log.txt', ml);
  const xl = tailLines(TMUX_EXIT_LOG, 200); if (xl !== null) put('tmux-exit.txt', xl);
  const jobs = [
    ['swapusage.txt', '/usr/sbin/sysctl', ['vm.swapusage']],
    ['loadavg.txt', '/usr/sbin/sysctl', ['vm.loadavg']],
    ['memory_pressure.txt', '/usr/bin/memory_pressure', ['-Q'], (o) => o.trim().split('\n').pop()],
    ['ps.txt', '/bin/ps', ['-axm', '-o', 'pid,rss,%cpu,comm'], (o) => o.split('\n').slice(0, 31).join('\n')],   // -m 按内存排，表头 + 前 30
  ];
  if (LOGSHOW) jobs.push(['log.txt', LOGSHOW, ['show', '--last', '2m', '--style', 'compact', '--predicate', 'process == "kernel" OR sender == "jetsam"'], (o) => (o.length > (2 << 20) ? o.slice(-(2 << 20)) : o), 30000, 16 << 20]);   // 超 2 MB 留最后的（离出事最近）
  else put('log.txt', '试验场里不跑 log show\n');
  await Promise.all(jobs.map(async ([f, cmd, args, fmt, timeout, maxBuffer]) => {
    const r = await run(cmd, args, { timeout: timeout || 10000, maxBuffer: maxBuffer || 2 << 20 });
    const o = (fmt ? fmt(r.out || '') : r.out || '').slice(0, 2 << 20);
    put(f, o + '\n' + (r.ok ? '' : '[' + String(r.err || '').slice(0, 300) + ']\n'));
  }));
}
// 「全部接回」：服务端排队一个一个接。每接一个之前读 1 分钟负载，≥ 30 就等（15 秒看一次，最多 30 分钟，等不到就停下）；接一个之后隔 ≥ 20 秒。
// 顺序：总管 / 负责人先，再按最后动静从新到旧。手点单张卡片的「接回来」不排队（他自己点的）
const LOAD_MAX = 30;
const RESTORE_GAP = Number(process.env.CCBOARD_RESTORE_GAP_MS) || 20000;
const LOAD_POLL = Number(process.env.CCBOARD_LOAD_POLL_MS) || 15000;
const LOAD_WAIT = Number(process.env.CCBOARD_LOAD_WAIT_MS) || 30 * 60000;
function loadNow() {
  if (SANDBOX && process.env.CCBOARD_LOADAVG_FILE) { try { const v = Number(fs.readFileSync(process.env.CCBOARD_LOADAVG_FILE, 'utf8').trim()); if (Number.isFinite(v)) return v; } catch {} }
  return os.loadavg()[0];
}
function restoreOrder(c, human = c.human === true) {   // human：按他本人点的算（横幅看「他点一下还能接回几个」时传 true）
  const tried = c.tried || [];                      // 每个只接一次：接过又倒下的记进 failed，不再排进来（不然一个起来就退的窗口会让队列每 20 秒重接它一次）
  return c.sids.filter((sid) => { const it = archive.items[sid]; return it && it.state === 'archived' && it.lost && it.crash === c.id && !c.failed.includes(sid) && !tried.includes(sid) && (human || (it.provider !== 'antigravity' && !it.ended)); })   // 不是他本人点的：Antigravity 和有退出记录的不排进来（不试、不记失败，他本人再点照样接）   // 点过「知道了」的、后来另外归档的不接
    .sort((a, b) => { const x = archive.items[a], y = archive.items[b]; return (resumeRank(x) - resumeRank(y)) || ((y.lastAt || 0) - (x.lastAt || 0)); });
}
let restoreBusy = null;        // 正在排队接回的那一起（一次只排一起）
function autoResumeTick(id = autoBatch) {
  if (!autoBatch || id !== autoBatch || !sessionsScanned || !panesAt || restoreBusy || !liveReady || READONLY) return false;
  const c = archive.crashes[autoBatch];
  if (!autoNext(c, { bootNow, now: Date.now(), on: resumeConf() }) || crashView()?.id !== c.id) return false;
  startRestore(c, false);
  return true;
}
function startRestore(c, human) {
  if (autoBatch === c.id) autoBatch = null;
  c.stop = false; c.state = 'running'; c.why = null; c.human = human === true;
  c.mem = null;
  try { saveArchive(); }
  catch (e) { c.state = 'stopped'; c.why = 'error'; throw e; }
  restoreBusy = c.id;
  restoreLoop(c).catch((e) => { console.error('restore', e); c.state = 'stopped'; c.why = 'error'; }).finally(() => { restoreBusy = null; try { saveArchive(); } catch (e) { console.error('restore', e); } });
}
function crashAction(id, action, human = false) {
  if (id === 'reboot' && action === 'dismiss') { rebootNote = null; return { ok: true }; }
  if (action === 'dismissExpired') {
    if (human !== true || !id) return { ok: false };
    relayQ.dismissExpired(id);
    return { ok: true };
  }
  // 只有放出本批静默时才要写归档。先判定，避免只放出一半。
  if (archiveBlocked && (action !== 'release' || archive.rebootPause?.id === id)) return { ok: false, error: archiveBlocked };
  const c = archive.crashes && Object.prototype.hasOwnProperty.call(archive.crashes, id) ? archive.crashes[id] : null;
  if (action === 'release') {
    if (human !== true || (!c?.reboot && archive.rebootPause?.id !== id && !relayQ.holdCount(id))) return { ok: false };
    relayQ.release(id, Date.now(), findSession);
    if (archive.rebootPause?.id === id) {
      const pause = archive.rebootPause;
      clearPause(id);
      try { saveArchive(); }
      catch (e) { archive.rebootPause = pause; if (c) c.quiet = true; throw e; }
    }
    return { ok: true };
  }
  if (!c || c.id === unsavedBatch) return { ok: false, error: '没有这一起' };
  if (action === 'dismiss') { c.state = 'dismissed'; c.stop = true; saveArchive(); return { ok: true }; }
  if (action === 'stop') { c.stop = true; if (restoreBusy !== id && c.state !== 'done') { c.state = 'stopped'; c.why = 'user'; } saveArchive(); return { ok: true }; }
  if (action !== 'restore') return { ok: false, error: '不认识的动作' };
  if (c.reboot && !human) return { ok: autoResumeTick(id) };
  if (restoreBusy === id) return { ok: true, already: true };
  if (restoreBusy) return { ok: false, error: '另一起还在接回，等它接完或先停下它' };
  startRestore(c, human);
  return { ok: true };
}
async function pause(c, ms) { const end = Date.now() + ms; while (Date.now() < end && !c.stop) await sleep(Math.min(250, end - Date.now())); }
// 开窗返回 ok 只代表启动命令成功。扫描要等满 12 秒再认登记。
async function checkResume(c) {
  const sid = c.auto.pending, until = (archive.items[sid]?.restoreAt ?? 0) + 22000;
  while (!c.stop && archive.items[sid]?.state === 'restoring' && Date.now() < until) await pause(c, Math.min(250, until - Date.now()));
  delete c.auto.pending;
  if (c.stop) return false;
  const outcome = c.failed.includes(sid) ? 'fail' : !archive.items[sid] ? 'ok' : 'none';
  if (outcome === 'none') console.log(`resume none ${sid.slice(0, 8)}`);
  const streak = c.auto.streak || [];
  const step = breakerStep({ fails: streak.length }, outcome);
  if (outcome === 'fail') streak.push(sid);
  c.auto.streak = step.fails && !step.stop ? streak : [];
  if (step.stop) {
    c.state = 'stopped'; c.why = 'breaker'; c.auto.trips++;
    c.failed = c.failed.filter(s => !streak.includes(s));
    c.tried = c.tried.filter(s => !streak.includes(s));
    c.next = c.done + c.failed.length + 1;
  }
  saveArchive();
  return step.stop;
}
async function restoreLoop(c) {
  const auto = c.reboot && !c.human;
  let held = null;   // 轮到它时别处（他手点的接回）正在接：不记 done 也不记 failed，等那边有结局再算
  for (;;) {
    if (held && !c.stop) {
      const h = archive.items[held];
      if (h && h.state === 'restoring' && h.guarding) { await pause(c, 1000); continue; }   // 那边还在问旧窗格
      if (!h || h.state !== 'archived') { c.done++; console.log(`restore ${new Date().toISOString()} ${c.id} ${held.slice(0, 8)} ok 别处接回了 ${c.done + c.failed.length}/${c.sids.length}`); saveArchive(); }
      held = null;   // 还是 archived（那边说不准、没开成）：照旧排进来，队列自己再接
    }
    if (c.stop) {
      delete c.auto?.pending;
      if (c.state !== 'dismissed') { c.state = 'stopped'; c.why = 'user'; c.next = c.done + c.failed.length + 1; }
      return;
    }
    if (auto && c.auto.pending) {
      if (await checkResume(c)) return;
      if (c.stop) continue;
    }
    const todo = restoreOrder(c);
    if (!todo.length && restoreOrder(c, true).length) { c.state = 'stopped'; c.why = 'human'; c.next = c.done + c.failed.length + 1; c.load = null; console.log(`restore ${new Date().toISOString()} ${c.id} stop human next=${c.next}`); return; }   // 剩下的要他本人点：停下等他点，不报「都接回了」
    if (!todo.length) { c.state = 'done'; c.next = null; c.load = null; console.log(`restore ${new Date().toISOString()} ${c.id} done ${c.done}/${c.sids.length}`); return; }
    c.next = c.done + c.failed.length + 1;
    const gapLeft = (c.restoredAt || 0) + RESTORE_GAP - Date.now();   // 上一个接完到这一个至少隔 RESTORE_GAP（新会话起来要吃一阵 CPU）；记在这一起上，跨「停下 → 接着接回」、跨服务重启也算
    if (gapLeft > 0) { await pause(c, gapLeft); if (c.stop) continue; }
    const readings = [];   // 每个窗口单独取两次压力读数。
    const t0 = Date.now(); let load = loadNow();
    let memSince = null;
    while (load >= LOAD_MAX || auto) {
      if (auto && !resumeConf()) { c.state = 'stopped'; c.why = 'off'; return; }
      if (auto) {
        const p = readVmPressure(), now = Date.now();
        readings.push({ p, at: now });
        if (readings.length > 2) readings.shift();
        const gate = pressureGate(readings, now, { span: LOAD_POLL });
        c.mem = gate.act === 'go' ? null : gate.p;
        if (gate.act === 'go') {
          memSince = null;
          if (load < LOAD_MAX) break;
        } else {
          memSince ??= now;
          if (gate.act === 'stop' || now - memSince >= LOAD_WAIT) {
            c.state = 'stopped'; c.why = 'memory'; return;
          }
        }
      }
      if (c.state !== 'waiting') console.log(`restore ${new Date().toISOString()} ${c.id} wait load=${load} mem=${c.mem ?? '-'}`);
      c.state = 'waiting'; c.load = Math.round(load * 10) / 10; c.waitSince = memSince ?? t0;
      if (load >= LOAD_MAX && Date.now() - t0 >= LOAD_WAIT) { c.state = 'stopped'; c.why = 'load'; console.log(`restore ${new Date().toISOString()} ${c.id} stop load=${c.load} next=${c.next}`); return; }
      await pause(c, LOAD_POLL);
      if (c.stop) break;
      load = loadNow();
    }
    if (c.stop) continue;
    c.state = 'running'; c.load = Math.round(load * 10) / 10; c.waitSince = null;
    const sid = todo[0];
    if (!restoreOrder(c).includes(sid)) { held = sid; continue; }   // 等间隔、等负载那会儿被别处接走了（手点领回、开了新窗格、正在问旧窗格）：不再去接，看它的结局
    if (auto) c.auto.pending = sid;
    (c.tried = c.tried || []).push(sid);
    saveArchive();
    const r = await unarchive(sid, c.human === true);
    c.restoredAt = Date.now();
    if (auto && (r.guarding || r.unsure)) delete c.auto.pending;
    if (r.guarding) {   // 上面核过以后才被占住的（兜底）：同上，拿出 tried、隔 1 秒再看
      c.tried = c.tried.filter((x) => x !== sid); held = sid;
      console.log(`restore ${new Date().toISOString()} ${c.id} ${sid.slice(0, 8)} held 别处正在看旧窗格`);
      await pause(c, 1000); continue;
    }
    if (r.unsure) {   // 旧窗格说不准死没死（那台 tmux 没应答，多半过载）：不算失败、不开新的，停下、横幅写是哪个旧窗格，他再点「接着接回」时重问
      c.tried = c.tried.filter((x) => x !== sid); c.state = 'stopped'; c.why = 'unsure'; c.old = r.old || null; c.next = c.done + c.failed.length + 1;
      console.log(`restore ${new Date().toISOString()} ${c.id} ${sid.slice(0, 8)} stop unsure ${String(r.error || '').replace(/\s+/g, ' ').slice(0, 80)} next=${c.next}`);
      saveArchive(); return;
    }
    // 命令成功后仍要观察。即使轮询超时，迟到的扫描也能单独结算这一个。
    if (auto && r.ok && archive.items[sid]?.state === 'restoring') {
      archive.items[sid].observing = true;
      saveArchive(); continue;
    }
    if (r.ok) c.done++; else if (!c.failed.includes(sid)) c.failed.push(sid);
    console.log(`restore ${new Date().toISOString()} ${c.id} ${sid.slice(0, 8)} ${r.ok ? 'ok ' + (r.name || '-') : 'fail ' + String(r.error || '').replace(/\s+/g, ' ').slice(0, 80)} ${c.done + c.failed.length}/${c.sids.length}`);
    saveArchive();
  }
}
function crashView() {
  const idle = (x) => !x.quiet && (x.state === 'new' || x.state === 'stopped') && !restoreOrder(x, true).length;   // 一个个都自己接回、删掉了：横幅没事可做
  const busy = restoreBusy && archive.crashes && archive.crashes[restoreBusy];                    // 正在接的那一起先给（停得了它）
  const c = busy || Object.values(archive.crashes || {}).filter((x) => x.state !== 'dismissed' && x.id !== unsavedBatch && Date.now() - x.at < 24 * 3600000 && !idle(x)).sort((a, b) => b.at - a.at)[0];
  if (!c) return null;
  const left = c.reboot ? restoreOrder(c, true).map(sid => archive.items[sid]) : [];
  const agy = left.filter(it => it.provider === 'antigravity').length, ended = left.filter(it => it.ended).length;
  return { id: c.id, at: c.at, n: c.sids.length, done: c.done, fail: c.failed.length, state: c.state, why: c.why || null, old: c.why === 'unsure' ? c.old || null : null, load: c.load ?? null, waitSince: c.waitSince || null, next: c.next ?? (c.done + c.failed.length + 1), max: LOAD_MAX,
    reboot: !!c.reboot, snapAt: c.snapAt, agy, ended, manual: left.filter(it => it.ended || it.provider === 'antigravity').length,
    held: c.reboot ? relayQ.holdCount(c.id) : 0, quiet: !!c.quiet, mem: c.mem ?? null, trips: c.auto?.trips || 0, human: !!c.human };
}

// ───────────── 「先放着」带时间 ─────────────
// 待跟进的卡点「先放着」，选 1 小时 / 今晚 / 明早 9 点：推迟的是「这一次交付」，记在服务（<数据目录>/snooze.json），服务重启照样记得、到点照样醒。
// 推迟中只有两种情形提前醒：又交付了一次而且是【待跟进】（要他拍板的新事），或停下来等他选（选择框 / 弹框）。
// 【进展】【待审阅】、在跑都不叫醒：长任务会自己交付好几次，不能因此把推迟了的卡又翻上来。停住了（alert）不归这里管，卡片照常显示。
// 刚发了话、这一轮还没交付的不让推迟：要推迟的那次交付还没来。
const SNOOZE_FILE = path.join(DATA, 'snooze.json');
const SNOOZE_MAX_MS = 48 * 3600e3;
let snoozes = {};   // sid → { until（毫秒）, at（推迟的那一次交付的 resultAt）, setAt }
try {
  const j = JSON.parse(fs.readFileSync(SNOOZE_FILE, 'utf8'));
  if (j && typeof j === 'object' && !Array.isArray(j)) for (const [sid, z] of Object.entries(j)) if (/^[\w-]{8,64}$/.test(sid) && z && Number.isFinite(z.until) && typeof z.at === 'string') snoozes[sid] = { until: z.until, at: z.at, setAt: Number(z.setAt) || 0, ask: typeof z.ask === 'string' ? z.ask : '' };
} catch {}
function saveSnoozes() { if (READONLY) return; const tmp = SNOOZE_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(snoozes, null, 1)); fs.renameSync(tmp, SNOOZE_FILE); }
function snoozeWake(s, z, now = Date.now()) {      // 该醒了回原因（due 到点 / ask 等你选 / reply 新的待跟进），没到回 null
  if (!(now < z.until)) return 'due';
  if (s.status === 'waiting' || s.ask) return 'ask';
  if (s.promptAt && Date.parse(s.promptAt) > Date.parse(z.at) && !isAutoPrompt(s.prompt || '')) return 'you';   // 他自己回了它（终端里或卡片上）：推迟作废，之后它交回来的照常显示
  if (s.done && s.resultAt && String(s.resultAt) !== z.at && s.digest && s.digest.need === 'reply') return 'reply';
  return null;
}
// 到点醒来时，推迟的那件事已经被后来的交付（【进展】【待审阅】）盖住了：把现在这一次交付改回待跟进、带推迟时那件事（和小模型判 yours 一样的改法）。
// 它再交付一次就作废（只认 at 这一次）。只在内存：服务在这中间重启，卡片照最新交付算。
const raised = new Map();   // sid → { at, ask }
function applyRaised(o) {
  const r = raised.get(o.sid);
  if (!r || r.at !== String(o.resultAt) || !o.digest || o.digest.need === 'reply') return;
  o.digest = { ...o.digest, need: 'reply', ask: r.ask || o.digest.ask || null, raised: true };
}
function watchSnooze() {          // 每轮扫描后：该醒的从表里拿掉、记一行日志。不在墙上的会话只等到点（服务刚起、还没扫到它时不能当它没了）
  const now = Date.now(), by = new Map(allSessions.map((x) => [x.sid, x])); let dirty = false;
  for (const [sid, z] of Object.entries(snoozes)) {
    const s = by.get(sid), why = !(now < z.until) ? 'due' : s ? snoozeWake(s, z, now) : null;
    if (!why) continue;
    delete snoozes[sid]; dirty = true;
    if (why === 'due' && s && s.done && s.resultAt && String(s.resultAt) !== z.at && s.digest && s.digest.need !== 'reply') { raised.set(sid, { at: String(s.resultAt), ask: z.ask || '' }); applyRaised(s); }
    console.log(`snooze ${new Date().toISOString()} ${sid.slice(0, 8)} wake ${why}${raised.has(sid) && why === 'due' ? ' raise' : ''}`);
  }
  for (const [sid, r] of raised) { const s = by.get(sid); if (!s || String(s.resultAt) !== r.at) raised.delete(sid); }
  if (dirty) try { saveSnoozes(); } catch (e) { console.log(`snooze ${new Date().toISOString()} 写不进 snooze.json：${e.message}`); }
}
const withSnooze = (o) => { const z = snoozes[o.sid]; return z && !snoozeWake(o, z) ? { ...o, snooze: { until: z.until, at: z.at } } : o; };   // 给界面：推迟中的会话多一个 snooze

// 系统通知：你不在总控台前面时才发；几个窗口一起停（比如额度用完）合成一条。
// 发三类：停住了（alert）、【待跟进】（reply：交付了、要你本人定）、停下来等你选（ask）。11/25 加第四类【待审阅】（review：做好了，等你看），只推手机 / 手表、不弹 Mac 横幅，见 queueReview。门：
// 没见过的会话当下的几件只记账不发（服务刚起的第一轮全是；后来才上墙的、接回来的也是）；同一件事只发一次（每类记一个 key）；
// 站稳才发（停住了 4 秒、没做完 15 秒、等你选 4 秒、待跟进 5 秒：这期间它又动了——自动续跑、后台通知把它叫醒——就不发）；
// 推迟中（先放着、没到点、没被叫醒）的不发，推迟期间出现的也不补发；被打断不发。
const WHY = { limit: '额度用完了', auth: '登录过期了', flagged: '被安全检查拦了', error: '报错了', interrupt: '被打断了', unfinished: '没做完就停了', stall: '可能卡住了', gone: '进程退出了', crash: '一起退出了', reply: '要你回', ask: '等你选' };
const alerted = new Map();     // sid → { alert, reply, ask, review }：每类已经提醒过（或算作已知道）的那一件的 key（review 不进 notified.json）
const alertHold = new Map();   // sid + ' ' + 类 → {key, since}：站稳才算，免得状态闪一下就打扰你
const alertGone = new Map();   // sid → 第一次不在墙上的时间：一两轮读不到会话登记（文件正在写）不算没见过，60 秒后才忘
const askEp = new Map();       // sid → 这一段「等你选」的 key：一直停在选择框上就是同一件，离开再进来才算新的一件
const ALERT_FORGET_MS = 60000;
const REPLY_SHELL_MS = Number(process.env.CCBOARD_REPLY_SHELL_MS) || 60000;   // 交付了待跟进、后台命令还在跑（shell）：跑完它多半自己接着做，多等一会儿；一直不完也要告诉他
// 【待跟进】发过（或算作已知道）的那件记在 notified.json，服务重启也认得：重启前刚交付、还没站稳的，和重启后小模型才第一次判成待跟进的，照常发；已经发过的不重发。
// 停住了、等你选不存：重启后照旧只记账。
const NOTIFIED_FILE = path.join(DATA, 'notified.json');
const replyDisk = new Map();   // sid → 盘上记的 reply key（null = 记过、那时还没交付）
try { const j = JSON.parse(fs.readFileSync(NOTIFIED_FILE, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) for (const [sid, k] of Object.entries(j)) if (/^[\w-]{8,64}$/.test(sid) && (k === null || (typeof k === 'string' && k.length < 200))) replyDisk.set(sid, k); } catch {}
let replySaved = null;
const ALERT_BOOT = Date.now();
function saveNotified() {
  const early = process.uptime() < ALERT_FORGET_MS / 1000;
  if (!early && replyDisk.size) replyDisk.clear();                           // 过了头 60 秒，盘上那份只当刚起来时的底：之后才上墙的（接回来的）照旧只记账
  if (READONLY) return;
  const o = {}; for (const [sid, d] of alerted) o[sid] = d.reply ?? null;
  if (early) for (const [sid, k] of replyDisk) if (!(sid in o)) o[sid] = k;  // 刚起来、还没扫到的会话先留着（不在墙上 60 秒以后才忘，和内存里一样）
  const j = JSON.stringify(o); if (j === replySaved) return;
  try { const tmp = NOTIFIED_FILE + '.tmp'; fs.writeFileSync(tmp, j); fs.renameSync(tmp, NOTIFIED_FILE); replySaved = j; } catch (e) { console.log(`notified ${new Date().toISOString()} 写不进 notified.json：${e.message}`); replySaved = j; }
}
let alertQueue = [], alertTimer = null, uiFocusAt = 0;
// 【待审阅】（做好了，等你看）只推手机 / 手表（11/25 手表；规则是总管 khalil-4c 定的）：单独一条队列，第一件进来后等 config.json 的 reviewBatchSec 秒（默认 30）合成一条推送。
// 这期间待跟进 / 等你选 / 停住了那一批（2.5 秒）先发了，就把排着的 review 一起带上（一条推送、响），review 的计时器清掉。
// Mac 横幅和 alert / notify 两行日志不含 review（他人在 Mac 前，看板上看得到）；每次推 review 另记一行 review <时间> <push|ui> n=<件数> <会话号前八位,…>[ +alert]。
let reviewQueue = [], reviewTimer = null;
function queueReview(sid) {
  if (!pushReady()) return;                                                      // 没有能推的设备（没配 apns、只读、一个令牌都没有）：不排队、不记日志
  reviewQueue.push({ kind: 'review', sid });
  if (!reviewTimer) reviewTimer = setTimeout(flushReviews, CONFIG.reviewBatchSec * 1000);
}
function takeReviews() { clearTimeout(reviewTimer); reviewTimer = null; const r = reviewQueue; reviewQueue = []; return r; }
const reviewLog = (how, r, also = '') => console.log(`review ${new Date().toISOString()} ${how} n=${r.length} ${r.map((x) => x.sid ? x.sid.slice(0, 8) : '-').join(',')}${also ? ' +' + also : ''}`);
async function flushReviews() {                   // 只有 review 的一批：不弹 Mac 横幅；放行门和 flushAlerts 的推送一样（没看着总控台 6 秒，或看着但 Mac 空闲 ≥ 2 分钟）
  const r = takeReviews(); if (!r.length || !pushReady()) return;
  let how = Date.now() - uiFocusAt < 6000 ? 'ui' : 'push';
  if (how === 'ui' && pushWould(Date.now() - uiFocusAt, await readHidIdleMs()) === 'sent') how = 'push';
  reviewLog(how, r);
  if (how === 'push') void sendPush(r);
}
function queueAlert(title, kind, sid = '', text = '') {
  alertQueue.push({ title: String(title || '').replace(/\s+/g, ' ').slice(0, 24), kind, sid, text: String(text || '').replace(/\s+/g, ' ').slice(0, 80) });
  if (!alertTimer) alertTimer = setTimeout(flushAlerts, 2500);
}
const asking = (s) => s.status === 'waiting' || !!s.ask;
function askKey(s) {
  let k = askEp.get(s.sid);
  if (!k) { const tr = tracks.get(s.sid); k = 'ask@' + ((tr && tr.st.ask && tr.st.ask.id) || s.statusAt || s.lastAt || Date.now()); askEp.set(s.sid, k); }
  return k;
}
function needsOf(s) {          // 这个会话此刻要你处理的事，每类至多一件：{ slot, kind, key, wait, text }
  const out = [];
  if (s.alert) out.push({ slot: 'alert', kind: s.alert.kind, key: s.alert.key, wait: s.alert.kind === 'unfinished' ? 15000 : 4000 });   // 原因不明的多等一会儿
  if (asking(s)) out.push({ slot: 'ask', kind: 'ask', key: askKey(s), wait: 4000, text: (s.ask && s.ask.questions && s.ask.questions[0] && s.ask.questions[0].q) || '' });
  else if (!s.alert && s.done && s.resultAt && s.digest && s.digest.need === 'reply' && !s.digest.raised && s.status !== 'busy') out.push({ slot: 'reply', kind: 'reply', key: 'reply@' + s.resultAt, wait: s.status === 'shell' ? REPLY_SHELL_MS : 5000, text: s.digest.ask || '' });
  // 【待审阅】（11/25 手表）：条件照待跟进那条（不在跑、没停住、不在等你选），只推手机 / 手表，不弹 Mac 横幅（见 flushAlerts）
  if (!asking(s) && !s.alert && s.digest && s.digest.need === 'review' && s.done && s.resultAt && s.status !== 'busy' && !s.digest.raised)
    out.push({ slot: 'review', kind: 'review', key: 'review@' + s.resultAt, wait: s.status !== 'shell' ? 5000 : REPLY_SHELL_MS, text: '' });
  return out;                  // raised（先放着到点、翻回来的那件）不另发：推迟的那件他已经知道
}
function baseOf(s) {           // 没见过的会话：当下的几件记成已知道。待跟进先看盘上（重启前的那一份服务记的）；盘上没有，当下这一次交付不论是不是待跟进都记上（头一回见到它，之后小模型再把它判成待跟进也不算新的）
  const b = { alert: s.alert ? s.alert.key : null, reply: s.resultAt ? 'reply@' + s.resultAt : null, ask: asking(s) ? askKey(s) : null };
  const stale = s.digest && s.digest.need === 'reply' && Date.parse(s.resultAt) < ALERT_BOOT - 120000;   // 服务停着的时候早就交付了的待跟进（停了很久、回滚到不写这个文件的旧版跑过一阵）：算旧的，不看盘
  if (replyDisk.has(s.sid) && !stale) b.reply = replyDisk.get(s.sid);
  b.review = s.resultAt ? 'review@' + s.resultAt : null;                 // 【待审阅】不存盘：没见过的会话当下这次交付一律算已知道（重启后不对旧交付补推）
  return b;
}
function watchAlerts() {
  const now = Date.now(); const live = new Set();
  for (const s of sessions) {
    live.add(s.sid); alertGone.delete(s.sid);
    if (!asking(s)) askEp.delete(s.sid);
    const done = alerted.get(s.sid);
    if (!done) { alerted.set(s.sid, baseOf(s)); continue; }                   // 没见过的会话：当下的几件只记账不发
    const ns = needsOf(s), z = snoozes[s.sid];
    if (z && !snoozeWake(s, z, now)) {                                        // 推迟中：都不发。推迟的那件待跟进记成已知道（醒了也不补）；停住了不记，醒来时还停着就照常发
      const r = ns.find((n) => n.slot === 'reply'); if (r) done.reply = r.key;
      const v = ns.find((n) => n.slot === 'review'); if (v) done.review = v.key;   // 推迟中的【待审阅】也记成已知道，和待跟进一样
      for (const n of ['alert', 'reply', 'ask', 'review']) alertHold.delete(s.sid + ' ' + n);
      continue;
    }
    for (const slot of ['alert', 'reply', 'ask', 'review']) {
      const n = ns.find((x) => x.slot === slot), hk = s.sid + ' ' + slot;
      if (!n) { alertHold.delete(hk); continue; }
      if (done[slot] === n.key) continue;                                     // 同一件事只发一次
      if (slot === 'review' && done.reply === 'reply@' + s.resultAt) { done.review = n.key; alertHold.delete(hk); continue; }   // 这一次交付已经按待跟进发过（或算作已知道）：改判成待审阅不再补发「做好了」
      if (slot === 'ask' && (s.provider === 'codex' || s.provider === 'droid') && process.uptime() < 60) { done.ask = n.key; continue; }   // Codex / Droid 的弹框要等读屏（slowLoop）才知道，服务起来 60 秒内读到的算已有的
      const h = alertHold.get(hk);
      if (!h || h.key !== n.key || h.wait !== n.wait) { alertHold.set(hk, { key: n.key, since: now, wait: n.wait }); continue; }   // 要等多久变了（后台跑完 shell → idle）从头站稳
      if (now - h.since < n.wait) continue;
      done[slot] = n.key; alertHold.delete(hk);
      if (slot === 'review') { queueReview(s.sid); continue; }                // 【待审阅】走自己的队列：只推手机 / 手表
      if (n.kind !== 'interrupt') queueAlert(s.title, n.kind, s.sid, n.text); // 被打断是你自己按的 Esc，界面上标出来就够了
    }
  }
  for (const k of [...alerted.keys()]) if (!live.has(k)) { const g = alertGone.get(k); if (!g) alertGone.set(k, now); else if (now - g > ALERT_FORGET_MS) { alerted.delete(k); alertGone.delete(k); askEp.delete(k); } }
  for (const k of [...alertHold.keys()]) if (!live.has(k.split(' ')[0])) alertHold.delete(k);
  saveNotified();
}
async function flushAlerts() {
  alertTimer = null; const q = alertQueue; alertQueue = []; if (!q.length) return;
  const rv = takeReviews();                                                      // 排着的【待审阅】跟这一批一起推（一条、响），不再等它自己的合批窗口；横幅和下面两行日志里没有它们
  const title = q.length === 1 ? (q[0].kind === 'crash' ? q[0].title + WHY.crash : '「' + q[0].title + '」' + WHY[q[0].kind]) : q.length + (q.every((x) => x.kind === 'reply' || x.kind === 'ask') ? ' 个窗口在等你' : q.some((x) => x.kind === 'reply' || x.kind === 'ask') ? ' 个窗口要你处理' : ' 个窗口停住了');
  const body = q.length === 1 ? q[0].text || '打开总控台跟进一下' : q.slice(0, 3).map((x) => '「' + x.title + '」' + WHY[x.kind]).join('；') + (q.length > 3 ? ' 等' : '');
  const would = Date.now() - uiFocusAt < 6000 ? 'ui' : 'sent';                    // ui = 你正看着总控台，界面自己会提示
  const how = SANDBOX ? 'dry:' + would : would;                                  // 试验场里只写日志，不真发
  console.log(`alert ${new Date().toISOString()} ${how} n=${q.length} ${q.map((x) => x.kind).join(',')}`);
  console.log(`notify ${new Date().toISOString()} ${how} ${q.map((x) => x.kind + ':' + (x.sid ? x.sid.slice(0, 8) : '-')).join(',')} | ${title} | ${body}`);   // 本来会发 / 发了什么（试验场里测试读这一行）
  const items = [...q, ...rv].map(({ kind, sid }) => ({ kind, sid }));          // 推送只带类别和会话号；review 排在后面，载荷按每台设备再滤（sendPush）
  let pushed = would === 'sent';
  if (pushed) void sendPush(items);
  else if (pushReady()) {
    const idleMs = await readHidIdleMs();
    if (pushWould(Date.now() - uiFocusAt, idleMs) === 'sent') { pushed = true; void sendPush(items); }
  }
  if (rv.length) reviewLog(pushed ? 'push' : 'ui', rv, 'alert');
  if (how !== 'sent') return;
  await new Promise((resolve) => execFile('/usr/bin/osascript', ['-e', 'display notification (system attribute "CCB_BODY") with title (system attribute "CCB_TITLE")'],
    { timeout: 8000, env: { ...process.env, CCB_TITLE: '总控台 · ' + title, CCB_BODY: body } }, () => resolve()));
}

function scanNow() {
  const t0 = Date.now(); scanDt = scanAt ? Math.min(5000, t0 - scanAt) : 0; scanAt = t0;
  let files = [], readOk = true;
  try { files = fs.readdirSync(SESS_DIR).filter((f) => /^\d+\.json$/.test(f)); } catch { readOk = false; }
  const out = []; let others = 0; const seen = new Set();
  for (const f of files) {
    let d; try { d = JSON.parse(fs.readFileSync(path.join(SESS_DIR, f), 'utf8')); } catch { continue; }
    if (!d || !d.sessionId || !d.pid || oldRegistration(d, bootAt) || bootIgnore.get(d.sessionId) === d.pid || !alive(d.pid)) continue;
    const dead = archive.items[d.sessionId];   // 记成进程退出时已经死了的那个进程留下的登记（同号、同 startedAt）：号被别的进程占着（kill 0 回活着 / EPERM）也不算它活着，不上墙、不删 lost。接回的新进程 startedAt 不同，照常
    if (dead && Number.isFinite(dead.deadStart) && dead.deadPid === d.pid && dead.deadStart === d.startedAt) continue;   // deadStart 不是数字（旧数据、手改过）一律不跳：只比号会把真接回来的当成死的
    if (!(d.kind === 'interactive' && d.entrypoint === 'cli')) { others++; continue; }   // 别的程序起的 agent 不上墙
    if (probeHidden(d)) { others++; continue; }   // 别的窗口在自己 scratchpad 里起的测试会话（探针）不上墙：不然测试用的选择框会被当成真的去点。住在总控台自己 tmux 里的（/api/new 开在 scratchpad）照常上墙，不然一直「启动中」（12/1 审查 3；第二次审查 1：判法见 probeHidden）
    seen.add(d.sessionId);
    let tr = tracks.get(d.sessionId);
    if (!tr) { tr = new Track(d.sessionId, d.cwd); tracks.set(d.sessionId, tr); }
    try { tr.refresh(); } catch (e) { /* 读不到就先显示登记信息 */ }
    const st = tr.st;
    const named = !!d.nameSource && d.nameSource !== 'derived' && !(d.nameSource === 'user' && autoNamed(d.name, d.cwd));   // 总控台照 derived 写法起的（--name）不算他起的名字
    const o = {
      sid: d.sessionId, provider: 'claude', pid: d.pid, cwd: d.cwd, startedAt: d.startedAt, status: d.status || 'idle',
      statusAt: d.statusUpdatedAt || d.updatedAt || null,
      regName: d.name || '', userNamed: named,
      title: st.custom || (named ? d.name : null) || st.title || d.name || d.sessionId.slice(0, 8),
      aiTitle: st.title, custom: st.custom,
      prompt: st.prompt, promptAt: st.promptAt,
      ...deliver(st.result, st.resultBy),
      resultAt: st.resultAt, done: st.done,
      note: st.note, noteAt: st.noteAt, tool: st.tool, steps: st.steps, turnAt: st.turnAt, lastAt: st.lastAt,
      ask: st.ask ? askView(st.ask) : null, halt: st.halt, model: st.model, effort: st.effort, ctx: st.ctx,
      ctxMax: st.ctx ? compactAt(claudeSettings(), st.model) : null,   // 到多少 token 自动压缩（卡片上下文百分比的分母，route.mjs 的 compactAt）；不知道是 null
      codeMode: st.codeMode === true,                     // 记录里最后一条 repl-mode（卡片上模型胶囊前面的「Code」）
      eta: st.eta || null,                                // 它自己报的预计 { at, mins }（见 etaIn），这一轮没报是 null
    };
    o.quiet = tr.tick(o.status === 'busy', scanDt, o.status === 'busy' || o.status === 'shell'); o.alert = alertOf(o);
    o.sub = tr.sub;                                        // 正在跑的子 agent 数（只数在跑的会话）
    o.project = classify(st.files, { title: o.title, prompt: o.prompt, cwd: o.cwd, home: HOME, pin: pinOf(panePid.get(d.pid)) });
    out.push(o);
  }
  attachChannels(out);
  if (CONFIG.codex) for (const c of codexSessions(seen)) out.push(c);   // codex 没打开：总控台起过的 Codex 会话和它们的记录都不读
  if (CONFIG.droid) for (const c of droidSessions(seen)) out.push(c);   // droid 同上：关着就不碰 ~/.factory
  if (CONFIG.antigravity) for (const c of agySessions(seen)) out.push(c);   // antigravity 同上：关着就不碰 ~/.gemini
  if (readOk) watchGone(out, seen);                        // 要在清掉 tracks 之前：记「它当时的对话记录在哪」。读不到会话登记的那一轮不判（不然所有窗口同一拍「不见」）
  for (const k of [...tracks.keys()]) if (!seen.has(k)) tracks.delete(k);
  for (const o of out) { applyJudged(o); applyAuto(o); }
  for (const o of out) applyRaised(o);                                       // 先放着到点、那件事被后来的交付盖住了：改回待跟进
  out.sort((a, b) => (a.order - b.order) || (a.startedAt - b.startedAt));
  let dirty = false;
  for (const [sid, it] of Object.entries(archive.items)) {
    if (it.state === 'archived' && seen.has(sid)) { delete archive.items[sid]; dirty = true; continue; }
    if (it.state !== 'restoring' || !Number.isFinite(it.restoreAt)) continue;
    const c = it.crash && archive.crashes[it.crash];
    const auto = c?.reboot && (it.observing || (c.auto?.pending === sid && restoreBusy === c.id));
    if (auto && !it.observing) continue;
    const outcome = resumeOutcome({ seen: seen.has(sid), auto, elapsed: Date.now() - it.restoreAt,
      pane: panes.some(p => p.name === it.tmux && (!auto || alive(p.pid))) });
    if (outcome === 'ok') {
      delete archive.items[sid]; dirty = true;
      if (auto) c.done++;
    }
    else if (outcome === 'fail') {
      it.state = 'archived'; delete it.observing; dirty = true;
      if (c && (c.tried || []).includes(sid) && !c.failed.includes(sid)) {
        c.failed.push(sid);
        if (!auto) c.done = Math.max(0, c.done - 1);
      }
    }
    if (auto && outcome !== 'wait') console.log(`restore ${new Date().toISOString()} ${c.id} ${sid.slice(0, 8)} ${outcome} ${c.done + c.failed.length}/${c.sids.length}`);
  }
  if (dirty) saveArchive();
  allSessions = out; if (readOk) sessionsScanned = true; otherCount = others;
  if (readOk) try { writeLive(); } catch (e) { console.error('live write', e); }
  sessions = out.filter((x) => !archive.items[x.sid]);
  try { markWrites(out, sessions); } catch (e) { console.error('writes', e); }   // 这一轮改了哪些文件；墙上的会话两两比撞车（出错不拖垮这一轮扫描）
  watchSnooze();
  watchAlerts();
  tidyReadOk = readOk;                                       // 读不到会话登记的那一拍，watchTidy 不数常设名单里谁不在墙上
  watchTidy();
  pokeState();
}

function askView(ask) {
  if (ask.name === 'ExitPlanMode') return { kind: 'plan', questions: [{ q: '它写好了计划，等你批准', options: [] }] };
  const qs = Array.isArray(ask.input.questions) ? ask.input.questions : [];
  return { kind: 'ask', questions: qs.map((q) => ({ q: q.question || '', options: (q.options || []).map((o) => o.label || ''), multi: !!q.multiSelect })) };   // multi：多选题数字键只是勾选，手机不给按钮（11/26）
}

// ───────────── 往会话里发话的两条通道 ─────────────
// 1) 你原来开在 Ghostty 标签里的会话：用 Ghostty 自带的脚本接口往那个标签里「粘贴 + 回车」
// 2) 从总控台新开的会话：跑在没有窗口的 tmux 里，用 tmux 往里送字

const ENUM = `
set sep to (character id 9)
set out to ""
tell application "Ghostty"
  set wids to id of every window
  repeat with widRef in wids
    set wid to widRef as text
    set w to a reference to (first window whose id is wid)
    set n to count of tabs of w
    repeat with i from 1 to n
      set t to a reference to (tab i of w)
      set tids to id of every terminal of t
      set tnames to name of every terminal of t
      repeat with j from 1 to (count of tids)
        set out to out & wid & sep & i & sep & (item j of tids) & sep & (item j of tnames) & linefeed
      end repeat
    end repeat
  end repeat
end tell
return out
`;

let terms = [], ghosttyOk = false, termsAt = 0;
let panes = [], panesAt = 0;          // [{name, pid}]

const stripGlyph = (name) => { const m = String(name).match(/^([^\p{L}\p{N}\s])\s+(.*)$/u); return m ? m[2] : String(name); };

async function refreshTerms() {
  if (SANDBOX) { terms = []; ghosttyOk = false; return; }
  const running = await run('/usr/bin/pgrep', ['-x', 'ghostty']);
  if (!running.ok) { terms = []; ghosttyOk = false; return; }
  const r = await osa(ENUM, [], 8000);
  if (!r.ok) { ghosttyOk = false; return; }       // 读到一半窗口变了：保留上一次的结果
  const list = []; let k = 0;
  for (const line of r.out.split('\n')) {
    const f = line.split('\t');
    if (f.length < 4) continue;
    list.push({ win: f[0], tab: Number(f[1]), id: f[2], name: f[3], title: stripGlyph(f[3]), order: k++ });
  }
  terms = list; ghosttyOk = true; termsAt = Date.now();
}

// 枚举老的 tmux.sock 与独立套接字。超时保留上一拍；独立死套接字只保留仍活着的窗格。确实退出交给跨拍裁剪。
// 看护会收走它自己那台的套接字，没看护的（退回的、看护被杀的）留下的死套接字连续 1 小时连不上再删（老的 tmux.sock 不删）
const DEAD_SOCK = /no server running|\(No such file or directory\)/;   // 只有这两种算「服务器没了」；别的 error connecting（资源不够之类）当一时没应答
const deadSince = new Map();   // 套接字 → 第一次连不上的时间
function winSocks() {
  try { return fs.readdirSync(TMUX_DIR).filter((f) => /^ccb-[\w-]+\.sock$/.test(f)).sort().map((f) => path.join(TMUX_DIR, f)); } catch { return []; }
}
// 11/18 线上 5 条活窗口的记录被删：单台死套接字报错仍能是活窗格，按上一拍的 pid 保留，不拖住全局 sure。
// 路径暂时消失交给跨拍裁剪；一小时清死套接字的原规则不变。
// 每台的枚举走 runBounded：到 LIST_DEADLINE_MS 没回就当这台这一拍不确定（沿用上一拍的窗格），子进程 SIGTERM、还在再 SIGKILL，一台卡住不挡别的台和整个列表。
// 一次只跑一份（paneChain）：/api/new、接回也会叫它，两份交错时晚回的旧结果会盖掉新的。
let paneChain = Promise.resolve();
function refreshPanes() { const p = paneChain.then(refreshPanesOnce, refreshPanesOnce); paneChain = p.catch(() => {}); return p; }
async function refreshPanesOnce() {
  const socks = [TMUX_SOCKET, ...winSocks()];
  const prev = new Map(); for (const p of panes) { if (!prev.has(p.sock)) prev.set(p.sock, []); prev.get(p.sock).push(p); }
  const res = await Promise.all(socks.map((sock) => runBounded(TMUX_BIN, ['-u', '-S', sock, 'list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}\t#{session_created}\t#{window_activity}\t#{pane_start_command}\t#{pane_current_path}'], { env: TMUX_ENV, deadline: LIST_DEADLINE_MS, killAfter: LIST_KILL_MS }).then((r) => ({ sock, r }))));
  const list = [], map = new Map(), obs = {}; let sure = true;
  for (const { sock, r } of res) {
    if (r.ok) {
      deadSince.delete(sock); const rows = [];
      for (const l of r.out.split('\n').filter(Boolean)) { const [name, pid, created, act, cmd, ...rest] = l.split('\t'); const q = { name, pid: Number(pid), created: Number(created) * 1000, act: Number(act) * 1000 || 0, cmd: cmd || '', cwd: rest.join('\t'), sock }; list.push(q); rows.push(q); if (!map.has(name)) map.set(name, sock); }   // act：窗口最后一次有输出（重复份选最新有动静的那个）
      obs[sock] = { ok: true, panes: rows };
      continue;
    }
    obs[sock] = sockMissing(sock) ? { gone: true } : { unsure: true };
    if (DEAD_SOCK.test(r.err || '')) {   // 老的 tmux.sock 也一样：文件不在（新装的机器从来没有它）= 那台不存在，不然 sure 永远是 false、钉住和谁开的永远不清
      if (sock === TMUX_SOCKET || !/no server running/i.test(r.err || '')) continue;   // 1 小时删套接字只对「文件在、没人应答」计时
      if (!deadSince.has(sock)) deadSince.set(sock, Date.now());
      else if (!READONLY && Date.now() - deadSince.get(sock) > 3600000) { try { if (fs.lstatSync(sock).isSocket()) { fs.unlinkSync(sock); console.log(`tmux ${new Date().toISOString()} 删掉 1 小时连不上的套接字 ${path.basename(sock)}`); } } catch {} deadSince.delete(sock); }
      if (fs.existsSync(sock)) for (const q of prev.get(sock) || []) if (alive(q.pid)) { list.push(q); if (!map.has(q.name)) map.set(q.name, sock); }
    } else { sure = false; for (const q of prev.get(sock) || []) { list.push(q); if (!map.has(q.name)) map.set(q.name, sock); } }   // 一时没应答：不算会话没了，沿用上一轮这台的窗格
  }
  for (const k of [...deadSince.keys()]) if (!socks.includes(k)) deadSince.delete(k);
  panes = list; sockOf.clear(); for (const [k, v] of map) sockOf.set(k, v);
  panesAt = Date.now();
  if (sure) { restoreSpawns(); restoreProviders(); prunePins(); pruneSpawns(); }
  try { pruneWins(obs, panesAt); } catch (e) { console.error('prune', e); }
}

// ── Droid / Antigravity 窗口的登记什么时候删（规则是 agy.mjs 的 paneBeat，这里只接线）──
// 每拍把每台套接字的观察（枚举成功的列表 / 套接字文件不在 / 不确定）和上次见到的 pid 死活交进去；只看窗口自己那台，别的台成不成与它无关。
// 确定不在的那一拍就下墙（paneOff：droidSessions / agySessions / pendingLaunches 都跳过）；连续三拍确定不在、跨过 PRUNE_MS、过了登记宽限才删登记，
// 设置文件、droidAmbig、droidTracks / tap 和设置文件、agyTracks 一起删，记一行 droid-drop / agy-drop。计数只在内存，重启从头数（只会晚删）。
function sockMissing(f) { try { fs.lstatSync(f); return false; } catch (e) { return !!e && (e.code === 'ENOENT' || e.code === 'ENOTDIR'); } }
function pruneWins(obs, now) {
  const listed = new Set(); for (const o of Object.values(obs)) if (o.ok) for (const p of o.panes) listed.add(p.name);
  const next = new Map();
  for (const [n, pid] of paneOff) if (!Object.hasOwn(droids, n) && !Object.hasOwn(agys, n) && !listed.has(n) && panes.some((p) => p.name === n && p.pid === pid)) next.set(n, pid);
  const step = (regs, st, grace) => {
    const rg = {};
    for (const [k, a] of Object.entries(regs)) { const home = sockPath(k); if (!Object.hasOwn(obs, home)) obs[home] = sockMissing(home) ? { gone: true } : { unsure: true }; rg[k] = { at: a && a.at, grace: grace(a), home }; }
    const dead = [...new Set(Object.values(st).map((x) => x && x.pid))].filter(pidGone);
    const r = paneBeat(st, { regs: rg, socks: obs, dead, now, pruneMs: PRUNE_MS });
    for (const n of r.off) { const p = panes.find((x) => x.name === n); next.set(n, p ? p.pid : 0); }
    return r;
  };
  const why = (d) => `不在 tmux 里 ${d.n} 拍 / ${Math.floor((now - d.first) / 1000)} 秒`;
  if (CONFIG.droid) {
    const r = step(droids, droidBeat, () => 6000); droidBeat = r.state;
    for (const d of r.drop) {
      const a = droids[d.name]; delete droids[d.name]; droidAmbig.delete(d.name); dropDroidSettings(a && a.settings); if (a && a.sid) droidTracks.delete(a.sid);
      console.log(`droid-drop ${new Date(now).toISOString()} ${d.name} ${why(d)}`);
    }
    if (r.drop.length) saveDroids();
  }
  if (CONFIG.antigravity) {
    const r = step(agys, agyBeat, (a) => (a && a.opening ? 60000 : 6000)); agyBeat = r.state;   // opening：newAgy / unarchiveAgy 先写的占位，窗口还在开
    for (const d of r.drop) {
      const a = agys[d.name]; delete agys[d.name]; if (a && a.cid) agyTracks.delete(a.cid); dropAgyFiles(d.name);
      console.log(`agy-drop ${new Date(now).toISOString()} ${d.name} ${why(d)}`);
    }
    if (r.drop.length) saveAgys();
  }
  paneOff = next;
}

const ppidCache = new Map();
async function ppidOf(pid) {
  if (ppidCache.has(pid)) return ppidCache.get(pid);
  const r = await run('/bin/ps', ['-o', 'ppid=', '-p', String(pid)]);
  const v = r.ok ? Number(r.out.trim()) : 0;
  ppidCache.set(pid, v); return v;
}
let panePid = new Map();     // 会话 pid → tmux 会话名
const probePids = new Set();   // scanSessions 当探针先藏起来的 pid。它们进不了 allSessions，这里也得拿去对窗格表，不然总控台自己开在 scratchpad 的窗口永远藏着（12/1 第二次审查 1）
async function resolvePanes() {
  for (const pid of [...probePids]) if (!alive(pid)) probePids.delete(pid);
  const next = new Map();   // 算完再整张换
  for (const pid of [...allSessions.map((s) => s.pid), ...probePids]) {
    let hit = panes.find((p) => p.pid === pid);
    if (!hit && panes.length) { const pp = await ppidOf(pid); hit = panes.find((p) => p.pid === pp); }
    if (hit) next.set(pid, hit.name);
  }
  panePid = next;   // 中间有 await：先清再填的话，这期间的扫描会把住在窗格里的探针目录窗口藏掉一拍
}
// 工作目录在别人的 scratchpad 里、又不住在总控台的 tmux 窗格里 → 别的窗口起的测试会话，不上墙
function probeHidden(d) {
  if (!probeCwd(d.cwd)) return false;
  probePids.add(d.pid);   // 住在窗格里、已上墙的也留着（进程死了 resolvePanes 才清）：每轮都拿它去对窗格表，不靠它这一拍在不在 allSessions
  return !panePid.has(d.pid);
}

// 标题对得上、而且一对一，才认这个标签是这个会话的
function attachChannels(list) {
  const byTitle = new Map();
  for (const t of terms) { if (!byTitle.has(t.title)) byTitle.set(t.title, []); byTitle.get(t.title).push(t); }
  const claim = new Map();
  for (const s of list) {
    s.channel = null; s.term = null; s.order = 1e6;
    const tm = panePid.get(s.pid);
    if (tm) { s.channel = 'tmux'; s.tmux = tm; s.order = 5e5; const ws = waitScreens.get(tm); s.screen = ws ? ws.screen : null; s.dialog = ws ? ws.dialog : null; screenAsk(s); noteAsk(s); continue; }
    const cands = [...new Set([s.custom, s.userNamed ? s.regName : null, s.aiTitle].filter(Boolean))];
    for (const c of cands) {
      const arr = byTitle.get(c);
      if (arr && arr.length === 1) { s.term = arr[0].id; s.termTitle = arr[0].title; s.order = arr[0].order; break; }
    }
    if (s.term) { if (!claim.has(s.term)) claim.set(s.term, []); claim.get(s.term).push(s); }
  }
  for (const arr of claim.values()) {
    if (arr.length > 1) for (const s of arr) { s.term = null; s.order = 1e6; }
    else arr[0].channel = 'ghostty';
  }
}

const SEND_GHOSTTY = `
on run argv
  set tid to item 1 of argv
  tell application "Ghostty"
    set t to (first terminal whose id is tid)
    set nm to name of t
    repeat with i from 2 to (count of argv)
      input text (item i of argv) to t
      delay 0.45
    end repeat
    delay 0.15
    send key "enter" to t
    return nm
  end tell
end run
`;
const FOCUS_GHOSTTY = `
on run argv
  tell application "Ghostty"
    activate
    focus (first terminal whose id is (item 1 of argv))
  end tell
end run
`;
const OPEN_TMUX = `
on run argv
  tell application "Ghostty"
    activate
    set cfg to new surface configuration
    set command of cfg to (item 1 of argv)
    if (count of windows) > 0 then
      new tab in front window with configuration cfg
    else
      new window with configuration cfg
    end if
  end tell
end run
`;

// 「去终端」：已经有终端 attach 着这个会话就聚焦那个标签，没有才新开一个（11/15 21:41 同一个会话挂过 7 个、11/16 12:05 挂过 5 个 attach：
// 以前每点一次都 new tab）。认标签靠 tty：tmux list-clients 给每个客户端的 tty，Ghostty 的 terminal 有 tty 属性（11/16 拿线上 4 个客户端核过，都对得上）。
// attach 的是那个会话自己住的那台（老窗口 tmux.sock，新窗口 tmux/<名字>.sock）。试验场里不碰 Ghostty，只记一行
const FOCUS_TTY = `
on run argv
  tell application "Ghostty"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with term in terminals of t
          set y to ""
          try
            set y to (tty of term) as text
          end try
          if argv contains y then
            activate
            focus term
            return "ok"
          end if
        end repeat
      end repeat
    end repeat
  end tell
  return "none"
end run
`;
async function openAttach(name) {
  if (!/^ccb-[\w-]+$/.test(String(name || ''))) return { ok: false, error: '不是总控台开的会话' };   // 名字要拼进 shell 命令
  const sock = sockFor(name);
  const cl = await tmuxAt(sock, ['list-clients', '-t', name, '-F', '#{client_tty}']);
  const ttys = cl.ok ? [...new Set(cl.out.split('\n').map((x) => x.trim()).filter((x) => /^\/dev\/tty\w+$/.test(x)))] : [];
  if (SANDBOX) { console.log(`focus ${new Date().toISOString()} dry:${ttys.length ? 'reuse' : 'open'} ${name} ${ttys.length ? ttys.join(',') : '-S ' + sock}`); return { ok: true, dry: true }; }
  if (ttys.length) {
    const f = await osa(FOCUS_TTY, ttys, 8000);
    if (f.ok && f.out.trim() === 'ok') return { ok: true, reused: true };
  }
  const r = await osa(OPEN_TMUX, [`${TMUX_BIN} -u -S '${sock}' attach -t ${name}`]);
  return r.ok ? { ok: true } : { ok: false, error: r.err };
}

// 正文里的路径点了做什么。路径是模型写的，所以只有「看的东西」直接打开：普通文件夹（访达里打开），网页、图、音视频、PDF、文档、文本（默认程序打开）。
// 能执行的（.app、.command、.sh、.py…）、看着像文件夹的程序包（.app、.pkg）、认不出的，一律只在访达里选中。按符号链接指向的真身判断。
const OPEN_EXT = new Set(['html', 'htm', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'svg', 'bmp', 'tif', 'tiff', 'mp4', 'mov', 'm4v', 'webm', 'mkv', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'aif', 'aiff', 'ogg',
  'txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log', 'rtf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'key', 'pages', 'numbers', 'srt', 'vtt']);
function openAction(p) {
  let real, st; try { real = fs.realpathSync(p); st = fs.statSync(real); } catch { return null; }
  const ext = path.extname(real).slice(1).toLowerCase();
  if (st.isDirectory()) return ext ? 'reveal' : 'open';
  return OPEN_EXT.has(ext) ? 'open' : 'reveal';
}
// 正文里点的路径（file://…、~/…、完整路径）→ 磁盘上的完整路径。/api/open 和 /api/preview 共用。
function localPath(raw) {
  let p = String(raw || '').trim();
  if (/^file:\/\//i.test(p)) { try { p = decodeURIComponent(p.replace(/^file:\/\/(localhost)?/i, '')); } catch { return { error: '路径的编码不对' }; } }
  p = p.replace(/^~(?=$|\/)/, HOME);
  return path.isAbsolute(p) ? { p } : { error: '不是完整路径' };
}
function findSession(sid) { return sessions.find((s) => s.sid === sid); }

// ───────────── 远程预览（C1，11/21，remote-full-brief §3.2）─────────────
// 手机传 { sid, path }：服务先 realpath，再核这个真身出现在这个会话的交付正文、或「这一轮改的文件」里；不在就 404。
// 他本人说的话不算证据（远程能 /api/send，自己打一句路径就能自证）。手机自己编的路径、../、链接指到外面，真身都对不上。
// 11/22 修（1b 验收）：一个路径只解析一次（rpResolve），之后每道判断、发出去的都是这同一份真身，中间不再按原来的写法解析第二次。
// 真身收成一种写法：大小写不同的写法（/Users/Khalil）、firmlink 别名（/System/Volumes/Data/Users/khalil）都收成同一个；「是不是主目录 / 它的上层」按 dev+ino 比，不按字面
// 「真身怎么取」（canon）、「哪些算顶层」（isTop）、「主目录和上层」（homeIds，按 dev+ino）都在 preview.mjs，本机预览和这里共用一份（11/25 起；之前这里一份、preview.mjs 一份，
// 本机那份没跟上 11/22 的修）。HOME_REAL 也传给 startPreview 当本机预览的主目录
const HOME_REAL = (() => { try { return canon(HOME); } catch { return HOME; } })();
// 一个完整路径 → 只解析这一次。先按字面规整（path.resolve：结尾的 /.、/..、重复的 / 都收掉），「它本身是不是链接」看的是规整后的这一级；
// 再取真身。link：这一级本身是链接（lstat 到的和真身不是同一个东西）。取不到真身回 { n }
function rpResolve(p) {
  const n = path.resolve(p); let ls, real, st;
  try { ls = fs.lstatSync(n, { bigint: true }); real = canon(n); st = fs.statSync(real, { bigint: true }); } catch { return { n }; }
  return { n, real, st, id: st.dev + ':' + st.ino, link: ls.isSymbolicLink() || ls.dev !== st.dev || ls.ino !== st.ino };
}
const RP_MS = (SANDBOX && Number(process.env.CCBOARD_RP_TTL_MS)) || RP_TTL;   // 钥匙多久作废；试验场可调短，线上不认
const rpKeys = new Map();                          // 钥匙 → { dev, login, real, name, fid（发钥匙时核过的 dev:ino）, exp }
const rpByFile = new Map();                        // 设备号 + 真身 → 钥匙（同一台再点同一个文件，网址不变、续期）
function rpEvidence(sid) {
  const tr = tracks.get(sid) || codexTracks.get(sid) || droidTracks.get(sid) || agyTracks.get(sid);
  const file = (tr && tr.file) || (Object.hasOwn(archive.items, sid) && archive.items[sid].file);
  if (!file || !fs.existsSync(file) || (file.includes('/.codex/') && !CONFIG.codex) || (file.startsWith(DROID_HOME + '/') && !CONFIG.droid) || (isAgyFile(file) && !CONFIG.antigravity)) return null;
  const raws = [];
  for (const t of file.includes('/.codex/') ? readCodexTurns(file, 40) : file.startsWith(DROID_HOME + '/') ? readDroidTurns(file, 40) : isAgyFile(file) ? readAgyTurns(file, 40) : readTurns(file, 40)) for (const r of t.results || []) raws.push(...pathsIn(r.text));
  const cur = sessions.find((x) => x.sid === sid);
  if (tr && tr.st && tr.st.wrote && cur) { const cwd = String(cur.cwd || '').replace(/^~(?=$|\/)/, HOME); for (const w of tr.st.wrote.keys()) { const a = absOf(w, cwd); if (a) raws.push(a); } }
  const abs = new Set(), real = new Set(), linked = new Set();
  for (const r of raws) { const { p } = localPath(r); if (!p) continue; const x = rpResolve(p); abs.add(x.n); if (x.real) (x.link ? linked : real).add(x.real); }   // 写到的是链接：它指去的地方不算写到（11/22 修：原来把链接的真身放进了证据，直接要它指去的那个就给了）
  return { abs, real, linked };
}
// 一个路径 → 能不能给。先核「对话里出现过」再说别的，不让手机拿「不在 / 不是文件」探出本机有哪些文件
function rpFile(raw, ev) {
  const { p } = localPath(raw); if (!p) return { why: 'bad-path' };
  const x = rpResolve(p);
  if (!x.real) return { why: ev.abs.has(x.n) ? 'missing' : 'not-in-conversation' };
  if (x.link) return { why: ev.real.has(x.real) || ev.linked.has(x.real) ? 'link' : 'not-in-conversation' };   // 要的这一级本身是链接（指到别处）不给，和本机预览「链接指到文件夹外面 404」同一条；上层文件夹是链接（/tmp）照常。只对写到过的说「是链接」
  if (!ev.real.has(x.real)) return { why: 'not-in-conversation' };
  const { real, st, id } = x;
  if (hiddenPath(real, HOME_REAL)) return { why: 'hidden' };
  if (!st.isFile()) return st.isDirectory() ? { why: 'folder', real, id } : { why: 'no-preview' };   // 文件夹带上真身和 dev:ino：单个路径点的是文件夹时走 rpGallery（C1.1）
  const kind = kindOf(path.extname(real).slice(1));
  return kind ? { real, id, v: rpVer(st), size: Number(st.size), kind, name: path.basename(real), dir: path.dirname(real) } : { why: 'no-preview' };
}
// 文件夹 → 图集（C1.1，11/21 Khalil 本人要的）。文件夹本身要在交付里写到过（rpFile 已经核过：真身在证据里、本身不是链接、主目录以下没有点开头的段）；
// 只写到文件夹里某个文件不算写到这个文件夹。主目录、它的上层、/tmp 这种顶层不列。只列第一层、真放在里面的图和视频（链接一律不列），
// 达标线、排法、上限和本机图集一样（listGallery）；应答只带列出来的媒体文件名，文件夹里别的文件名不露
// 每张图的钥匙绑在真放在这个文件夹里的那个文件上（rpBind，11/24 ng 车修）：原来列完再逐张按路径 lstat，中间本机另一个进程把文件夹换成指到外面的链接，
// 钥匙就绑到外面那张图（11/22 留的已知会红用例 preview-gallery-race）；只把核文件夹挪到 lstat 后面不算修好（换过去、核之前再换回来照样过）
function rpGallery(dir, id) {
  const home = homeIds(HOME_REAL);
  if (id === home[0]) return { why: 'shallow' };                      // 主目录本身（按 dev+ino 比：/Users/Khalil、firmlink 别名都认得出，11/22 修）
  if (home.slice(1).includes(id)) return { why: 'shallow' };          // 主目录的上层
  if (isTop(dir)) return { why: 'shallow' };                          // 顶层（/tmp 的真身是 /private/tmp，外接盘根是 /Volumes/<盘>）：和本机预览同一个 isTop
  const g = listGallery(dir, { direct: true });
  if (g.error) return { why: g.error === 'missing' ? 'missing' : 'not-gallery' };
  if (idOf(dir) !== id) return { why: 'missing' };                    // 列的时候文件夹被换掉了：不给
  const media = rpBind(dir, id, g.media);                             // 每张带上它的 dev:ino，钥匙绑这个
  if (!media || !media.length) return { why: 'missing' };            // 钉住的不是核过的那个文件夹（被换掉了），或者一张都打不开
  return { ...g, media };                                             // total 仍是列出来的张数：列完到绑钥匙之间被换成链接、删掉的那几张不减（只在被人动过时才不一样）
}
// 先 chdir 进文件夹，问内核 cwd 现在在哪（要正好是 dir 这个路径），再核「.」就是核过的那个（dev+ino），然后按文件名相对打开：cwd 钉住的是文件夹本身（inode），
// 不是路径。堵住的是 rpFile 之后文件夹「本身」被换的那一段：之后路径被换成链接、换成别的文件夹、连上层一起挪走再挪回来，相对打开的都还是这个文件夹里的那一项。
// cwd === dir（11/24 返修 S1）：rpResolve 按路径查了三次（lstat → realpath → stat），在这几次之间换「上一层」，核出来的 dev+ino 本身就是外面那个，
// 「核 .」也会对得上；chdir 以后内核给的 cwd 是外面那个文件夹的位置，和 dir 不一样，这一道认得出（state.test [10] 的 P）。单个文件那条路没走这里，换上一层照样漏，见 CLAUDE.md「还开着的」。
// O_NOFOLLOW：这一项本身是链接打不开；O_NONBLOCK：管道不卡。
// Node 没有 openat，这是拿到「相对一个文件夹 inode 打开」的唯一办法。全程同步、中间不 await，做完马上 chdir 回去，别的 JS 插不进来；
// 代价：这几毫秒里线程池里正在跑、又用相对路径的异步 fs 调用会按这个文件夹解析（服务里的路径都是完整路径）。回不去就退到 /，记一行。
// 不用 O_NOFOLLOW_ANY：它只挡链接、挡不住真文件夹被挪走换上另一个；而且和 O_NOFOLLOW 一起给是 EINVAL（11/24 在 Darwin 27 实测）
function rpBind(dir, id, list) {
  let back; try { back = process.cwd(); } catch { back = '/'; }      // 服务自己的工作目录没了（被删、Node 又没缓存）：做完退到 /，图集照给（11/24 返修 S3）
  try { process.chdir(dir); } catch { return null; }
  try {
    let here = ''; try { here = process.cwd(); } catch {}
    if (here !== dir) return null;                                     // 内核说现在在别处：上一层在核的时候被换过（11/24 返修 S1）。问不出来也不给
    if (idOf('.') !== id) return null;
    const out = [];
    for (const m of list) {
      if (!m.name || m.name.includes('/')) continue;                   // 只认这一层的一个名字（readdir 给的本来就是）
      let fd; try { fd = fs.openSync(m.name, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { continue; }
      try { const s = fs.fstatSync(fd, { bigint: true }); if (s.isFile()) out.push({ ...m, id: s.dev + ':' + s.ino, v: rpVer(s) }); } catch {} finally { fs.closeSync(fd); }
    }
    return out;
  } finally {
    try { process.chdir(back); } catch (e) { try { process.chdir('/'); } catch {} console.log(`rpreview ${new Date().toISOString()} 回不到原来的工作目录（${e.code || e.message}），退到 /`); }
  }
}
function rpKey(dev, login, f) {
  const k = dev.id + '\0' + f.real; let id = rpByFile.get(k);
  if (id && rpKeys.has(id)) rpKeys.delete(id); else id = crypto.randomBytes(16).toString('hex');
  rpKeys.set(id, { dev, login, real: f.real, name: f.name, fid: f.id, exp: Date.now() + RP_MS }); rpByFile.set(k, id);
  while (rpKeys.size > RP_KEEP) { const [old, it] = rpKeys.entries().next().value; rpKeys.delete(old); rpByFile.delete(it.dev.id + '\0' + it.real); }
  return '/rp/' + id + '/' + encodeURIComponent(f.name);
}
const rpVer = (st) => crypto.createHash('sha256').update([st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':')).digest('hex').slice(0, 16);   // 一份 stat（bigint）→ 这一份内容的版本：x-file-version、图集每一项的 v、小图的文件名都用它
// 发之前按那一份真身打开，核打开的就是当时核过的那个文件（dev+ino），发的就是这个打开的 fd：核和发之间不再按路径解析第二次（11/22 修）。
// O_NOFOLLOW：最后一级被换成链接就打不开；O_NONBLOCK：被换成管道也不会卡住整个服务。对不上回 null
function rpOpen(real, fid) {
  let fd; try { fd = fs.openSync(real, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  let st = null; try { st = fs.fstatSync(fd, { bigint: true }); } catch {}
  if (!st || !st.isFile() || st.dev + ':' + st.ino !== fid) { fs.closeSync(fd); return null; }
  return { fd, size: Number(st.size), ver: rpVer(st) };
}
const rpName = (s) => String(s).replace(/[\x00-\x1f\x7f\s]/g, '_').slice(0, 80);   // 日志里只记文件名，换行伪造不出日志行
// PDF 按附件发（11/22 Khalil 定：远程不画 PDF，界面给一个下载链接）。文件名两份：ASCII 那份把别的字换成 _，filename* 那份 RFC 5987 编码
const rpAttach = (name) => 'attachment; filename="' + String(name).replace(/[^\x20-\x7e]|["\\]/g, '_') + '"; filename*=UTF-8\'\'' + encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
// 小图：只读服务不写数据目录，不做，一律给原图。假 sips 只有试验场认
const small = READONLY ? null : smallPics({ dir: path.join(DATA, 'rp-thumbs'), ver: rpVer, sips: (SANDBOX && process.env.CCBOARD_SIPS) || '/usr/bin/sips', log: (m) => console.log(`rpsmall ${new Date().toISOString()} ${m}`) });
const RP_CSP = "sandbox allow-scripts allow-popups allow-forms; frame-ancestors 'self'";
// 远程端口上发钥匙对应的那一个文件。一律套 CSP 沙盒（不给 allow-same-origin）：远程端口和总控台界面同源，不沙盒的话预览页能读走 localStorage 里的设备凭证。
// PDF 原来不套沙盒（沙盒里浏览器的 PDF 阅读器不显示），11/22 起远程不画 PDF、按附件发，就一起套上
function rpServe(req, res, u, rem) {
  const nope = () => reply(res, 404, { error: 'not found' });
  const m = /^\/rp\/([0-9a-f]{32})\/([^/]+)$/.exec(u.pathname); if (!m) return nope();
  const it = rpKeys.get(m[1]);
  if (!rpKeyOk(it, devices, rem.login, Date.now())) { if (it && it.exp <= Date.now()) rpKeys.delete(m[1]); { const why = it ? (it.exp <= Date.now() ? 'expired' : it.login !== rem.login ? 'other-login' : 'device-gone') : 'unknown'; remoteLog(`deny rp-key ${why} GET /rp/`, 'rp:' + why); } return nope(); }
  let name; try { name = decodeURIComponent(m[2]); } catch { return nope(); }
  const type = mimeOf(path.extname(it.real).slice(1));
  if (name !== it.name || !type) return nope();
  const o = rpOpen(it.real, it.fid); if (!o) return nope();          // 发钥匙以后文件被换成链接、换了一个文件、上层文件夹被换掉：不发
  devSeen.set(it.dev.id, Date.now());
  const whole = () => serveFile(req, res, { real: it.real, fd: o.fd, type, size: o.size }, { 'content-security-policy': RP_CSP, ...(type === 'application/pdf' ? { 'content-disposition': rpAttach(it.name) } : {}) });
  if (!small || req.method !== 'GET' || !type.startsWith('image/') || !wantSmall(u)) return whole();
  // 小图（12/22）：上面每一条都过了才到这里，图从核过的那个 fd 做，见 smallpic.mjs。做的时候要等，等完、写应答头之前同步拿现在这把钥匙再核一次：
  // 途中撤销了还照样发，前面那几道就白核了。比的是设备对象（撤销后重新配对的同号设备不算）和真身，不比钥匙对象：同一台设备重开图集、自动刷新重列一次，
  // 钥匙号不变、对象换新（rpKey），那时在途的小图照发，不然格子里全是「预览链接已过期」。换过文件的不影响：手里这个 fd 还是核过的那一份，版本也写它的。
  // fd 只关一次：发原图时交给 serveFile 关（它自己开的读流读完关），别的三条路在这里关。连接已经断了不能再交给它：res 不会再有 close 事件，读流停在半路，fd 就漏了
  small.get(o, req.socket).then((pic) => {
    const shut = () => { try { fs.closeSync(o.fd); } catch {} };
    if (res.destroyed || req.socket.destroyed) return shut();
    const now = rpKeys.get(m[1]);
    if (!now || now.dev !== it.dev || now.real !== it.real || !rpKeyOk(now, devices, rem.login, Date.now())) { shut(); remoteLog('deny rp-key changed-in-flight GET /rp/', 'rp:inflight'); return nope(); }
    if (pic) { shut(); res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': pic.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': RP_CSP, 'x-rp-small': String(SMALL_PX), 'x-file-version': o.ver }); return res.end(pic); }
    let st; try { st = fs.fstatSync(o.fd, { bigint: true }); } catch { shut(); return nope(); }
    if (st.dev + ':' + st.ino !== it.fid) return nope();             // 这个号码已经不是核过的那个文件了（按理不会，见 smallpic.mjs 的 copyOut）：不发，也不关，那是别人的
    o.size = Number(st.size); o.ver = rpVer(st);                     // 等的时候这个文件可能被原地改写过：长度和版本按现在的写，和这时不带 ?w 来要的一样
    whole();
  }).catch((e) => { console.error('rpsmall', e); res.destroy(); });
}

async function waitDelivered(sid, text, since, files = []) {
  const key = text.replace(/\s+/g, ' ').trim().slice(0, 24);
  const names = files.map((f) => path.basename(f));
  const hit = (v) => { if (!v) return false; const t = String(v).replace(/\s+/g, ' ');
    return key ? t.includes(key) : (/\[Image #\d+\]/.test(t) || names.some((n) => t.includes(n))); };
  for (let i = 0; i < 47; i++) {
    await sleep(i < 30 ? 100 : 400);                                  // 前 3 秒每 0.1 秒看一眼（多数一两秒内就进记录，✓✓ 早点亮），之后照旧 0.4 秒；总共还是约 10 秒
    const ag = agyOfSid(sid), t = ag ? readAgyTap(ag) : null;
    if (t && t.at >= since - 500 && (AGY_BUSY.has(t.state) || t.queued > 0)) return true;   // agy：发完以后 tap 报了在忙（或排上了队）= 送到了（它的记录可能还没写）
    const tr = tracks.get(sid) || codexTracks.get(sid) || droidTracks.get(sid) || agyTracks.get(sid); if (!tr) break;
    try { tr.refresh(); } catch {}
    const st = tr.st;
    if (st.promptAt && Date.parse(st.promptAt) >= since - 2000 && hit(st.prompt)) return true;
    if (st.queued && Date.parse(st.queued.at) >= since - 2000 && hit(st.queued.text)) return true;
    if (isKeepWarm(text) && st.kwAt && Date.parse(st.kwAt) >= since - 2000) return true;   // 保温那句不进 st.prompt（整轮跳过），看保温的时间
  }
  return false;
}

const paneLock = keyedLock();                     // tmux 会话名 → 往它里面打字的排队
async function sendTo(sid, text, rawFiles, human = false, via = '', hooks = {}) {   // human：他本人发的（界面 / 配过对的手机）。只有 /api/send 会给 true；自动续跑、保温都不给。via：只有 watchRelay 给 'relay'。hooks.accepted：收下了（会话在、没在等你选）那一刻调一次，/api/send 的 stream 读法据此先回 ✓
  const files = await cleanFiles(rawFiles);
  if (!text && !files.length) return { ok: false, error: '没有内容' };
  const s0 = findSession(sid);
  if (!s0) return { ok: false, error: '这个会话已经不在了' };
  if (via === 'relay') human = true;              // human 在这里只管 Antigravity「只认他本人」那道门；转发的发件人和对方的状态在 relayAttempt 里核过，不走这道门
  if (s0.provider === 'antigravity') { const bad = agyReject({}, agyHuman(human)); if (bad) return { ok: false, error: bad }; }
  if (s0.ask || s0.status === 'waiting') return { ok: false, error: '它弹了一个选择框在等你选，直接打字会替你乱选，请点「终端」去回答' };
  const since = Date.now();
  if (hooks.accepted) try { hooks.accepted(); } catch {}
  if (s0.channel === 'tmux') {
    // 往同一个窗口打字的（保温、自动续跑、/api/send、转发）按窗口排队，一个粘贴 + 回车做完才轮到下一个；缓冲区每次一个新名字，互相覆盖不了
    const bad = await paneLock(s0.tmux, async () => {
      await scanSessions();
      const s1 = findSession(sid);
      if (!s1 || s1.ask || s1.status === 'waiting') return { ok: false, error: '它弹了一个选择框在等你选，请点「终端」去回答' };
      const scr = await tmuxFor(s0.tmux, ['capture-pane', '-p', '-t', s0.tmux]);     // 屏幕上真有选择框就不发（登记的状态可能慢半拍）
      if (!scr.ok) return { ok: false, error: '这个会话已经不在了' };
      if (parseDialog(scr.out, true) || parseAskScreen(scr.out)) return { ok: false, error: '它弹了一个选择框在等你选，先在卡片上选完再发' };
      if (via === 'relay') {                          // 排队的这一会儿它可能转忙、进了 copy-mode、多了窗格、有人打了字，或者 sid 换了 tmux：拿到锁以后整套再核一次，不过就什么都不粘贴，下一拍再来
        const s1 = findSession(sid);
        if (!s1 || s1.tmux !== s0.tmux) return { ok: false, error: 'moved', retry: true };
        const why = await relayGateNow(sid, s0.tmux);
        if (why) return { ok: false, error: why, retry: true };
      }
      for (const piece of pieces(s0, text, files)) {
        const buf = 'ccb-in-' + crypto.randomBytes(4).toString('hex');
        const a = await tmuxFor(s0.tmux, ['load-buffer', '-b', buf, '-'], { input: piece });   // 缓冲区是每台服务器自己的：放在目标会话那台上
        if (!a.ok) return { ok: false, error: 'tmux：' + a.err };
        const b = await tmuxFor(s0.tmux, ['paste-buffer', '-p', '-d', '-b', buf, '-t', s0.tmux]);
        if (!b.ok) { await tmuxFor(s0.tmux, ['delete-buffer', '-b', buf]); return { ok: false, error: 'tmux：' + b.err }; }
        await sleep(files.length ? 450 : 0);                      // 图片要等它读进来变成 [Image #n]
      }
      await sleep(500);
      const en = await tmuxFor(s0.tmux, ['send-keys', '-t', s0.tmux, 'Enter']);
      // 只有转发看回车的结果：字已经粘进输入框、没提交，不能报发出去了；输入框里留着字，下一拍锁内重核的「输入框不空」（typed）会拦住，不会再粘一遍。
      // 别的调用方（/api/send、保温、自动续跑）照旧往下走：界面那一路失败会把草稿放回去，再点一次就把同一段字粘两遍
      if (!en.ok && via === 'relay') return { ok: false, error: 'tmux：回车没按上 ' + en.err };
      if (s0.provider === 'antigravity' && agys[s0.tmux]) { agys[s0.tmux].sent = { text: [text, ...files].filter(Boolean).join(' ').slice(0, 4000), at: since }; saveAgys(); }
      return null;
    });
    if (bad) return bad;
  } else {
    await refreshTerms(); await scanSessions();      // 发之前重新对一次，标题变了就不发
    const s = findSession(sid);
    if (s && (s.ask || s.status === 'waiting')) return { ok: false, error: '它弹了一个选择框在等你选，请点「终端」去回答' };
    if (!s || s.channel !== 'ghostty' || !s.term) return { ok: false, error: '没对上它在 Ghostty 里的标签（标题重名或还没生成），请去终端里回' };
    const r = await osa(SEND_GHOSTTY, [s.term, ...pieces(s, text, files)], 30000);
    if (!r.ok) return { ok: false, error: 'Ghostty：' + r.err };
  }
  const delivered = await waitDelivered(sid, text, since, files);
  return { ok: true, delivered };
}

async function focusSession(sid) {
  const s = findSession(sid);
  if (!s) return { ok: false, error: '这个会话已经不在了' };
  if (s.channel === 'tmux') return openAttach(s.tmux);
  if (!s.term) return { ok: false, error: '没对上它的终端（不在总控台里，Ghostty 标签也没认出来），没法跳过去' };   // 12/1：原来那句他看不懂（点的是别的窗口在自己私有 tmux 里起的测试会话）
  const r = await osa(FOCUS_GHOSTTY, [s.term]);
  return r.ok ? { ok: true } : { ok: false, error: r.err };
}

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const isImage = (p) => IMAGE_EXT.has(path.extname(p).toLowerCase());
const SIPS = '/usr/bin/sips';
function uploadPath(name) {
  const d = new Date(); const dir = path.join(UPLOAD_DIR, d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()));
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(String(name || 'file')).replace(/[^\w.\-\u4e00-\u9fff]+/g, '_').replace(/^_+|_+$/g, '').slice(-60) || 'file';
  const stamp = p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds()) + '-';
  // 先排他地占住这个名字再交出去（11/25 B6）：同一秒、同名、2 字节随机又撞上时换一个随机重来，绝不覆盖已有的附件。
  for (let i = 0; i < 8; i++) {
    const p = path.join(dir, stamp + crypto.randomBytes(2).toString('hex') + '-' + base);
    try { fs.closeSync(fs.openSync(p, 'wx', 0o600)); return p; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw new Error('附件起不了名字：同一秒同名的太多');
}
// 手机照片常是 HEIC，Claude Code 不认；太大的图也先缩一下。原文件不动，转出来的放进 uploads。
async function normalizeFile(p) {
  let st; try { st = fs.statSync(p); } catch { return null; }
  if (!st.isFile()) return null;
  const ext = path.extname(p).toLowerCase();
  if (ext === '.heic' || ext === '.heif' || ext === '.tiff' || ext === '.tif' || ext === '.bmp') {
    let out; try { out = uploadPath(path.basename(p, path.extname(p)) + '.jpg'); } catch { return p; }   // 占不到名字就照原文件发，别连文字一起丢
    const r = await run(SIPS, ['-s', 'format', 'jpeg', '-Z', '2400', p, '--out', out], { timeout: 60000 });
    if (r.ok && fs.statSync(out, { throwIfNoEntry: false })?.size) return out;
    fs.rmSync(out, { force: true });                 // uploadPath 先占了一个空文件，转不出来就删掉
    return p;
  }
  if (isImage(p) && ext !== '.gif' && st.size > 5 * 1024 * 1024) {
    let out; try { out = uploadPath(path.basename(p, path.extname(p)) + '.jpg'); } catch { return p; }   // 占不到名字就照原文件发，别连文字一起丢
    const r = await run(SIPS, ['-s', 'format', 'jpeg', '-Z', '2400', p, '--out', out], { timeout: 60000 });
    if (r.ok && fs.statSync(out, { throwIfNoEntry: false })?.size) return out;
    fs.rmSync(out, { force: true });
  }
  return p;
}
function fileInfo(p) { let size = 0; try { size = fs.statSync(p).size; } catch {} return { path: p, name: path.basename(p), size, image: isImage(p) }; }
async function cleanFiles(list) {
  const out = [];
  for (const f of Array.isArray(list) ? list.slice(0, 12) : []) {
    const p = String(f || ''); if (!path.isAbsolute(p)) continue;
    const n = await normalizeFile(p); if (n) out.push(n);
  }
  return out;
}
// 图片单独贴一段原始路径，Claude Code 会把它变成 [Image #n]；别的文件带引号当文字；最后才是你的话
function pieces(s, text, files) {
  const q = (f) => (isImage(f) ? f : '"' + f + '"');
  if (s.provider === 'codex' || s.provider === 'droid' || s.provider === 'antigravity') return [[...files.map((f) => '"' + f + '"'), text].filter(Boolean).join(' ')];
  const out = [];
  files.forEach((f, i) => { if (i) out.push(' '); out.push(q(f)); });
  if (text) out.push((files.length ? ' ' : '') + text);
  return out;
}
const PICK_FILES = `
on run argv
  tell me to activate
  set fs to choose file with prompt (item 1 of argv) with multiple selections allowed
  set out to ""
  repeat with f in fs
    set out to out & (POSIX path of f) & linefeed
  end repeat
  return out
end run
`;
function purgeUploads() {
  if (READONLY) return;
  try {
    for (const d of fs.readdirSync(UPLOAD_DIR)) {
      const full = path.join(UPLOAD_DIR, d); const st = fs.statSync(full);
      if (Date.now() - st.mtimeMs > KEEP_DELETED_DAYS * 86400000) fs.rmSync(full, { recursive: true, force: true });
    }
  } catch {}
}

const CLOSE_TERM = `
on run argv
  tell application "Ghostty" to close (first terminal whose id is (item 1 of argv))
end run
`;

// ── tabclose begin（11/26 Khalil 09:43：归档完 Ghostty 那边一堆标签没关）
// 根因：「去终端」（openAttach）为一个 ccb- 会话另开 Ghostty 标签，里面跑的是 tmux attach。归档时 kill-session 把会话杀了，
// attach 进程退出，标签却停在「Process exited. Press any key」没人关（stopSession 以前只关 channel === 'ghostty' 的标签）。
// 标签认 tty（和 FOCUS_TTY 同一个办法）：先在 kill-session 之前问 tmux 这个会话的 client 在哪些 tty 上，杀完以后只关「tty 上已经没有任何进程」的。
// 里面还有 shell 的（他在自己的 zsh 标签里手敲 tmux attach）不动；ps 读不出来 = 不知道 = 不动。
const CLOSE_TTYS = `
on run argv
  set ids to {}
  tell application "Ghostty"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with term in terminals of t
          set y to ""
          try
            set y to (tty of term) as text
          end try
          if y is not "" and argv contains y then set end of ids to (id of term)
        end repeat
      end repeat
    end repeat
    set n to 0
    repeat with i in ids
      try
        close (first terminal whose id is (i as text))
        set n to n + 1
      end try
    end repeat
  end tell
  return n as text
end run
`;
// 这个会话现在有哪些终端 attach 着（tty）。必须在 kill-session 之前调：杀了就没有 client 可问了
async function attachTtys(name) {
  if (!/^ccb-[\w-]+$/.test(String(name || ''))) return [];
  const cl = await tmuxFor(name, ['list-clients', '-t', name, '-F', '#{client_tty}']);
  return cl.ok ? [...new Set(cl.out.split('\n').map((x) => x.trim()).filter((x) => /^\/dev\/tty\w+$/.test(x)))] : [];
}
// 现在有进程的 tty 集合（名字不带 /dev/）。不用 `ps -t <tty>`：tty 存在但没进程时它退出码是 1、stdout 和 stderr 都空（11/26 在 60 个 tty 上实测，
// 其中 2 个没进程），和「ps 出错」分不开；这里一次 `ps -A -o tty=` 拿全集，该列带尾随空格要 trim。ps 失败、或一个 ttysN 都认不出 = 不知道，回 null
async function liveTtys() {
  const p = await run('/bin/ps', ['-A', '-o', 'tty=']);
  if (!p.ok) return null;
  const set = new Set(p.out.split('\n').map((x) => x.trim()).filter((x) => /^ttys\d+$/.test(x)));
  return set.size ? set : null;
}
// 归档停掉会话以后，关掉它留下的 attach 标签。回关掉了几个；绝不抛错（归档本身已经成功了）
async function closeAttachTabs(ttys, name) {
  if (!ttys || !ttys.length) return 0;
  if (SANDBOX) { console.log(`tabclose ${new Date().toISOString()} dry ${name} ${ttys.join(',')}`); return 0; }   // 试验场不碰 Ghostty
  let dead = [];
  for (let i = 0; i < 10; i++) {                      // kill-session 之后 attach 进程几十毫秒内退出；最多等 2 秒让它退干净
    const live = await liveTtys();
    if (live) dead = ttys.filter((t) => fs.existsSync(t) && !live.has(t.replace(/^\/dev\//, '')));
    if (live && dead.length === ttys.length) break;
    await sleep(200);
  }
  const kept = ttys.filter((t) => !dead.includes(t));
  let n = 0, err = '';
  if (dead.length) {
    // Ghostty 没开着就不叫它：tell application "Ghostty" 会把它拉起来、弹出一个新窗口（和 refreshTerms 同一道闸；11/26 审查）。
    // 那时的死 tty 是别的终端留下的（比如 Terminal.app 进程退了窗口不关），本来也没有 Ghostty 标签可关
    if (!(await run('/usr/bin/pgrep', ['-x', 'ghostty'])).ok) err = ' ghostty=off';
    else {
      const r = await osa(CLOSE_TTYS, dead, 8000);
      if (r.ok) n = parseInt(r.out, 10) || 0; else err = ` err=${r.err.slice(0, 80)}`;
    }
  }
  console.log(`tabclose ${new Date().toISOString()} ${name} closed=${n}/${ttys.length}${dead.length ? ' dead=' + dead.join(',') : ''}${kept.length ? ' kept=' + kept.join(',') : ''}${err}`);
  return n;
}
// ── tabclose end

// 停掉一个会话的进程。只认「登记里这个进程号现在还是这个会话」；不强杀。
async function stopSession(s) {
  leaving.set(s.sid, Date.now());                   // 是我们自己停的，别当成「意外退出」来提醒
  if (s.provider === 'codex' || s.provider === 'droid' || s.provider === 'antigravity') {   // Codex / Droid / Antigravity 会话都是总控台自己起在 tmux 里的
    if (!/^ccb-[\w-]+$/.test(s.tmux || '')) return { ok: false, error: '不是总控台开的会话' };
    const ttys = await attachTtys(s.tmux);          // 要在 kill-session 之前问：杀了就没有 client 可查
    await tmuxFor(s.tmux, ['kill-session', '-t', s.tmux]);
    for (let i = 0; i < 25 && alive(s.pid); i++) await sleep(200);
    if (s.provider === 'droid') { const was = droids[s.tmux]; delete droids[s.tmux]; saveDroids(); droidTracks.delete(s.sid); if (was) dropDroidSettings(was.settings); }
    else if (s.provider === 'antigravity') { delete agys[s.tmux]; saveAgys(); agyTracks.delete(s.sid); dropAgyFiles(s.tmux); }
    else { delete agents[s.tmux]; saveAgents(); codexTracks.delete(s.sid); }
    if (alive(s.pid)) return { ok: false, error: '它没停下来' };
    closeAttachTabs(ttys, s.tmux).catch(() => 0);   // 不等它：「删除」在等 stopSession 回话，关标签最多多等约 2 秒 + osascript 8 秒；关了几个也没人读（11/26 审查）
    return { ok: true };
  }
  let reg = null;
  try { reg = JSON.parse(fs.readFileSync(path.join(SESS_DIR, s.pid + '.json'), 'utf8')); } catch {}
  if (!reg || reg.sessionId !== s.sid) return alive(s.pid) ? { ok: false, error: '进程号和会话对不上，没动它' } : { ok: true };
  let ttys = [];
  if (s.channel === 'tmux' && /^ccb-[\w-]+$/.test(s.tmux || '')) {
    ttys = await attachTtys(s.tmux);                // 要在 kill-session 之前问：杀了就没有 client 可查
    await tmuxFor(s.tmux, ['kill-session', '-t', s.tmux]);
  } else {
    const cmd = await run('/bin/ps', ['-o', 'command=', '-p', String(s.pid)]);
    if (!/claude/.test(cmd.out)) return { ok: false, error: '这个进程不是 Claude Code，没动它' };
    try { process.kill(s.pid, 'SIGTERM'); } catch {}
  }
  for (let i = 0; i < 40 && alive(s.pid); i++) await sleep(200);
  if (alive(s.pid)) return { ok: false, error: '它没停下来（我不强杀），请去终端里输入 /exit' };
  let tabClosed = false;
  if (s.channel === 'ghostty' && s.term) {          // 标签的标题确实变了（不再是这个会话）才关标签
    await sleep(700); await refreshTerms();
    const t = terms.find((x) => x.id === s.term);
    if (t && t.title !== s.termTitle) { const r = await osa(CLOSE_TERM, [s.term]); tabClosed = r.ok; }
  }
  closeAttachTabs(ttys, s.tmux).catch(() => 0);     // 「去终端」为它另开的 attach 标签（tmux 路径才有；ghostty 通道 ttys 是空的）。不等它，理由同上
  return { ok: true, tabClosed };
}

function scheduleStop(sid) {
  const it = archive.items[sid]; if (!it) return;
  clearTimeout(stopTimers.get(sid));
  stopTimers.set(sid, setTimeout(async () => {
    stopTimers.delete(sid);
    const cur = archive.items[sid];
    if (!cur || cur.state !== 'archiving') return;
    const s = allSessions.find((x) => x.sid === sid);
    const r = s ? await stopSession(s) : { ok: true };
    if (r.ok && cur.drop) { dropArchived(sid, cur); return; }
    if (r.ok) { cur.state = 'archived'; delete cur.stopAt; }
    else { delete archive.items[sid]; notices.push({ id: crypto.randomBytes(4).toString('hex'), text: '「' + cur.title + '」没归档成：' + r.error }); }
    saveArchive(); scanSessions();
  }, Math.max(0, it.stopAt - Date.now())));
}

// 「归档」一个按钮（11/13 Khalil：「我就直接点一个归档，你就自己觉得该删的删，该记下来的记下来」）。
// 删：没留下东西的——一句话没说过；或者没改过文件、工具用了不到 4 次、你只说过一两句。其余留着（能接回来）。
// 在等你决定的（待跟进）一律留着。只看对话记录读进来的那一段（最近的 4 MB 起），长会话照样算「做了很多事」。
function tidyVerdict(s, st) {
  if (s.digest && s.digest.need === 'reply') return { keep: true, why: '它在等你决定' };
  if (!st.nHuman && !st.result) return { keep: false, why: '一句话都没说过' };
  if (!st.nEdits && st.nTools <= 3 && st.nHuman <= 2) return { keep: false, why: '只聊了几句，没改过文件' };
  return { keep: true, why: st.nEdits ? '改过 ' + st.nEdits + ' 次文件' : '用了 ' + st.nTools + ' 次工具' };
}
// 归档时记一笔：属于哪个项目、最后交付的那句结论、要你做的事、动过哪几个文件夹。归档列表里直接看得到
function tidyNote(s, st) {
  const roots = [...(st.files || new Map())].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([r]) => r.replace(/^Projects\//, ''));
  const dg = s.digest || {};
  return { project: s.project ? s.project.name : null, head: dg.head || null, ask: dg.need === 'reply' ? dg.ask || null : null, roots, human: st.nHuman, tools: st.nTools, edits: st.nEdits };
}
// 归档时记下它在 ListAgents 里的名字：接回时现在没人用就还给它（名字 + 是不是他自己起的）。Codex 没有这个名字
// 归档存下 aiTitle 和开窗口第一句：手机归档页标题走墙上同一条链（12/4 khalil-62：只存 title 时 750 条里 200 条落到归档那一刻的最近一句，21 条 ≤6 字）
const titleKeep = (aiTitle, firstPrompt) => ({ ...(aiTitle ? { aiTitle } : {}), ...(firstPrompt ? { firstPrompt } : {}) });
// 发给界面的归档行：存的 name / named 按会话的字段名发成 regName / userNamed，手机的 CardName 链认这两个
const archiveNames = (x) => ({ aiTitle: x.aiTitle || null, firstPrompt: x.firstPrompt || null, regName: x.name || null, userNamed: x.named === true });
const nameOf = (s) => (s && s.provider !== 'codex' && s.provider !== 'droid' && s.provider !== 'antigravity' && typeof s.regName === 'string' && s.regName.trim() ? { name: s.regName.slice(0, 120), ...(s.userNamed ? { named: true } : {}) } : {});
function archiveSession(sid, force, auto) {      // auto = 自动收工的理由（字符串）；手点的不带
  if (archiveBlocked) return { ok: false, error: archiveBlocked };
  const s = allSessions.find((x) => x.sid === sid);
  if (!s) return { ok: false, error: '这个会话已经不在了' };
  if (archive.items[sid]) return { ok: true, grace: GRACE };
  if (s.status === 'busy' && !force) return { ok: false, needConfirm: true, error: '它还在做事，归档会打断它。' };
  const tr = tracks.get(sid) || codexTracks.get(sid) || droidTracks.get(sid) || agyTracks.get(sid), st = tr ? tr.st : newState(), v = tidyVerdict(s, st);
  const why = auto ? auto + '，' + v.why : v.why;
  const account = readTap(sid)?.account;
  archive.items[sid] = { sid, provider: s.provider || 'claude', ...(typeof account === 'string' && account.trim() ? { account } : {}), title: s.title, cwd: s.cwd, file: tr ? tr.file : null, prompt: s.prompt, ...titleKeep(s.aiTitle, firstPromptOf(sid)), resultAt: s.resultAt, ...(isGemini(s.model) && s.provider !== 'droid' ? { gemini: s.model } : {}), ...(s.provider === 'droid' ? droidKeep(s.tmux) : {}), ...nameOf(s),
    archivedAt: Date.now(), state: 'archiving', stopAt: Date.now() + GRACE, note: tidyNote(s, st), why, ...(auto ? { auto: true } : {}), ...(v.keep ? {} : { drop: true }) };
  processed.delete(sid);
  sessions = sessions.filter((x) => x.sid !== sid);   // 墙上当场撤下：scanSessions() 有节流，可能排到 SCAN_GAP_MS 之后才跑
  saveArchive(); scheduleStop(sid); scanSessions();
  return { ok: true, grace: GRACE, keep: v.keep, why };
}

// ── 自动收工：这个窗口结束了没？（Khalil 11/13 16:10：「有些 Tab 我打完我就懒得关……自动分析当前窗口结束了没，然后你关掉」）──
// 「结束了」= 这一轮已经交付、现在歇着、没有人在等它、也没有人再理它。拿不准就不收：多留一个标签的代价是他现状，误关一个还在等他的窗口才是事故。
// 四条线（谁来收拾 → archiveSession；删还是留 → tidyVerdict，和手点「归档」同一套）：
//   fast   待审阅，他点过「审完了」，之后安静 TIDY_FAST_MS（他明说看完了）；点完以后窗口关掉重开过的不算，走 review
//   fyi    无需处理的交付（回给别的窗口的、过程汇报），没人再理它 TIDY_FYI_MS
//   smart  同上，才安静 TIDY_SMART_MS，但小模型看过说「做完了」（tidyJudge 打开时；见下面 askJudge）
//   review 待审阅却一直没点「审完了」，TIDY_REVIEW_MS（他显然丢开了；归档笔记里留着那句结论）
// 绝不收：在跑 / 等你选 / 停住了（有 alert）/ 待跟进 / 它说后台还在跑 / 这一轮没收尾 / 还没交付过。
// 11/17 起还不收（watchTidy 里挡）：总管 / 负责人 / 分支负责人（car4，khalil-49）、它开的窗口还在墙上（car5）；
// 开着 tidyJudge 时四条线到点都先问小模型，只有明说 done 才收：waiting（它自己还有后续：在等别的窗口，或说了到点、明早、某件事之后由它来做、定了定时）、yours、判不出来都不收（car5）。
const tidySpan = (ms) => (ms < 90000 ? '几十秒' : ms < 5400000 ? Math.round(ms / 60000) + ' 分钟' : Math.round(ms / 3600000) + ' 小时');
function tidyDue(s, now) {
  if (s.provider === 'antigravity') return null;                                             // Antigravity 不自动收、不问判官（合规：总控台的自动化不碰它，见 agy.mjs 开头）
  if (snoozes[s.sid]) return null;                                                          // 先放着的不收：它推迟中又交付了【进展】，到点要回来
  if (s.status !== 'idle' || s.ask || s.alert || !s.done || !s.result || !s.digest) return null;
  const need = s.digest.need;                                                                // 下面四条线各认自己的 need：reply（待跟进）、bg（后台还在跑）哪条都不沾
  const t0 = Date.parse(s.resultAt || ''); if (!t0) return null;
  const last = Math.max(t0, Date.parse(s.lastAt || '') || 0, s.statusAt || 0);              // 交付之后它又有过什么动静，从那时算起
  const quiet = now - last, p = processed.get(s.sid);
  // 他点过「审完了」之后窗口又重开过（换模型、换号、接回）：多半还要用，不走 10 分钟线，等 24 小时的 review 线（12/21 规则表审）。拿进程启动时刻和点的时刻比，不看「离过墙没有」：
  // 读会话偶尔漏一拍也像离墙，会把没重开的也算进去。不知道哪刻点的（老版本存的）按交付那一刻算；不知道哪刻起的当成重开过（拿不准就晚收）。
  // 启动时刻只认像样的毫秒数（2017 年以后）：读成秒、负数、"0" 会比点的时刻早，反而被当成没重开（12/21 独立审）
  const born = typeof s.startedAt === 'number' && s.startedAt > 1.5e12 ? s.startedAt : Infinity, again = !!p && (!!p.back || born > Math.max(t0, p.click || 0));
  let d = null;
  if (need === 'review' && p && !again && p.at === String(s.resultAt) && now - Math.max(last, p.seenAt) >= TIDY_FAST_MS) d = { line: 'fast', why: '你点过「审完了」' };
  else if (need === 'fyi' && quiet >= TIDY_FYI_MS) d = { line: 'fyi', why: '无需处理的交付，' + tidySpan(quiet) + '没人理它' };
  else if (need === 'fyi' && quiet >= TIDY_SMART_MS && judgeOn()) d = { line: 'smart', why: '无需处理的交付，' + tidySpan(quiet) + '没人理它，看过没有要你定的事' };
  else if (need === 'review' && quiet >= TIDY_REVIEW_MS) d = { line: 'review', why: '待审阅的交付，' + tidySpan(quiet) + (again && p.at === String(s.resultAt) ? '没人理它（点过「审完了」以后重开过）' : '没点「审完了」') };
  if (!d || !judgeOn()) return d;                                                            // 没开小模型：照旧按时间（岗位和带着下级的在 watchTidy 里挡）
  // 开着小模型时，四条线收之前都先看这次交付的判断（11/17 car5，khalil-f7）。Khalil 11/17 22:4x：「我们以后不能在归档的时候，就把该做的直接自动收工了」。
  // 起因：一个总管窗口走 fast 线被收：他点过那次交付的「审完了」，而它那轮刚答应第二天早上还要替他做一件事、定了一次性定时，进程一停定时也没了；
  // 一个增长负责人窗口走 smart 线被收（小模型判 done，理由是要他本人动手的都是以后的事）。原来只有 smart 线问小模型，fast / fyi / review 只看时间。
  const j = judged.get(s.sid);
  if (!j || j.at !== String(s.resultAt)) return { line: 'judge', from: d.line };           // 这次交付还没问过：交给 watchTidy 去问（每次交付只问一次）
  if (j.v === 'pending') return null;
  if (!j.v && now - (j.failAt || 0) >= JUDGE_RETRY_MS) return { line: 'judge', from: d.line };   // 判不出来的隔一段再问（额度用完、登录过期，回来以后不能一直卡着；car5 复审 #5）
  // 只有明说做完了（done）才收。waiting = 它自己还有后续；yours = 还有要他定的事（三种答案互斥，同时有后续和问题时它可能只报 yours，所以 yours 也不收）；
  // 判不出来（命令失败、答非所问）= 保护性的判断拿不准，落在「不收」。离线考的数见 CLAUDE.md「还有后续的不收」
  const v = j.v ? j.v.verdict : null;
  if (v !== 'done') return { line: 'hold', from: d.line, why: v === 'waiting' ? '它自己还有后续：' + (j.v.why || '在等') : v === 'yours' ? '还有要你定的事：' + (j.v.ask || j.v.why || '') : j.quota ? '判官没额度，拿不准就不收（' + (j.failWhy || '') + '）' : '判不出来，拿不准就不收' };
  return d;
}
// ── 收之前看一眼（tidyJudge）：无需处理的交付安静了 TIDY_SMART_MS，让小模型读一遍它最后那段交付 ──
// Khalil 11/15：「交付了，4 个小时就可以关了……你可以智能地看看这个窗口还有没有什么值得我进一步定的；没有的话，就可以把它关了」。
// 只看状态行不够：11/15 量了过去 4 天安静 ≥ 4 小时的 27 次「进展」交付，正文里常留着要他本人做的事（过目一页、回一句话），
// 也常在等别的窗口（等另一个窗口给出快照号再重做）；按关键词分不开（「等你看过再定」里也有「等」字）。
// 三种答案（judge.mjs）：done → 收（smart 线不用等满 TIDY_FYI_MS）；waiting（它自己还有后续）→ 不收；yours → 不收，fyi 的卡片改成待跟进、亮出那件事（applyJudged）。
// 判不出来（命令失败、超时、答非所问）记成 null，不收，隔 JUDGE_RETRY_MS 再问（car5 起；之前是照旧等满 TIDY_FYI_MS 再收）。
// 每次交付只问一次（judged 按 resultAt 记，交付变了就重新问），一次只问一个。待审阅的交付不在 4 小时问（11/15 Khalil：「待审阅留 24 小时」），
// 11/17 car5 起在它到 fast 线（点了「审完了」）或 review 线（24 小时）时才问，问的是同一件事：它自己还有没有后续。
// 调用：claude -p，haiku，不读设置文件（没有 hook、插件、CLAUDE.md）、不带工具、不存会话。11/15 拿 27 次真实交付跑：平均 1818 token、4.3 秒，0 次判不出来。
// 试验场不调真的 claude：没给 CCBOARD_JUDGE（测试里的假命令）就当没打开。
// sid → { at: 那次交付的 resultAt, v: 'pending' | { verdict, ask, why } | null（判不出来）, failAt?, owed?: { at, why, tail }, seen }
// 落盘（judged.json，car5 复审 #2）：只放内存的话，服务一重启、会话登记读坏一轮它短暂不在墙上，hold 就没了，再问一次等于重掷一次。
// owed（复审 #1）：判成 waiting 的那次交付的结尾，之后每次交付都带给小模型（<earlier_followup>），直到某次判成 done 才清掉。
//   不带的话，「定了 08:04 定时，明早我做」之后它又回了别的窗口一句「收到」，只拿这句去问就是 done，照收。
const JUDGED_FILE = path.join(DATA, 'judged.json');
const JUDGE_RETRY_MS = Number(process.env.CCBOARD_JUDGE_RETRY_MS) || 3600000;
const JUDGED_KEEP_MS = 6 * 3600000;      // 不在墙上这么久才删（短暂读不到、刚归档又接回来的都还在）
const okVerdict = (v) => v === null || (v && typeof v === 'object' && VERDICTS.includes(v.verdict));
const judged = new Map();
try {
  const j = JSON.parse(fs.readFileSync(JUDGED_FILE, 'utf8'));
  if (j && typeof j === 'object' && !Array.isArray(j)) for (const [k, x] of Object.entries(j)) {
    if (!/^[\w-]{8,80}$/.test(k) || !x || typeof x.at !== 'string' || !okVerdict(x.v)) continue;   // 同 SID_RE（它定义在下面）
    const owed = x.owed && typeof x.owed.tail === 'string' ? { at: String(x.owed.at || ''), why: String(x.owed.why || ''), tail: x.owed.tail.slice(-1500) } : null;
    judged.set(k, { at: x.at, v: x.v, failAt: Number(x.failAt) || 0, quota: x.quota === true, failWhy: typeof x.failWhy === 'string' ? x.failWhy.slice(0, 160) : '', owed, seen: Date.now() });
  }
} catch {}
function saveJudged() {
  if (READONLY) return;
  const out = {}; for (const [k, x] of judged) if (x.v !== 'pending') out[k] = { at: x.at, v: x.v, ...(x.failAt ? { failAt: x.failAt } : {}), ...(x.quota ? { quota: true, failWhy: x.failWhy || '' } : {}), ...(x.owed ? { owed: x.owed } : {}) };
  try { const tmp = JUDGED_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(out, null, 1)); fs.renameSync(tmp, JUDGED_FILE); } catch (e) { console.log(`judged ${new Date().toISOString()} 写不进 judged.json：${e.message}`); }
}
// 判官（judge、自动续跑）用哪个号：config.judgeAccount，不写就跟 defaultAccount（新窗口的默认号），都没写才是钥匙串当前登录的号。
// 起因：判官一直走钥匙串当前登录的号，那个号周额度用完以后，自动收工很长一段时间一个都没收。
// 登记的号这会儿用不了（钥匙串里没有它的 token）：这一次算判不出来、照旧不收，不悄悄退回当前登录的号（同 defaultAccount 的规矩）
// 服务刚起、号表还没读完（refreshAccounts 没 await）：这一拍先不问，什么都不记，下一拍再来。不然会记成假的「号不可用」、一小时后才重问（审查 #3）
const smallModelWaits = () => !!(CONFIG.judgeAccount || CONFIG.defaultAccount || judgeAuto()) && !acctLoaded;
// accountAuto.judge 打开（12/20）：判官和没明说账号的新任务挑同一个号（pickAcctAuto），压过 judgeAccount。起因：默认号到顶时，判官走 judgeAccount 会一直「没额度」，只能手动换号、重置后再换回来。
// 开关放在 accountAuto 里而不是让 judgeAccount 认 "auto"：没这一版的旧服务读到 judgeAccount: "auto" 会整份 config 不用（autoTrust、codex 全关），读到不认识的 accountAuto 只是不理它。
// 一个有 token 的号都挑不出来：照 judgeAccount / defaultAccount
const autoPick = () => pickAcctAuto(CONFIG.accountAuto, LIMITS.claude, acctList.filter((a) => a.ready).map((a) => a.id), Date.now(), LIMITS_SEEN);   // LIMITS_SEEN：有过周读数的号（含过期的），某个号周重置了不算读不到
const judgeAuto = () => !!(CONFIG.accountAuto && CONFIG.accountAuto.judge);
const JUDGE_HELD = Symbol('judge-held');
const judgeId = () => {
  if (judgeAuto()) {
    const p = autoPick(); if (p.id) return p.id;
    // 能兜底的只剩过了硬线的号：新任务是他要开的，照旧开默认号；判官是后台的，不往过了硬线的号上派——默认号、judgeAccount 里挑第一个没过硬线的，都过了就这一次不问（Codex 第二、三轮第 1 条）
    // 默认号没 token 时别停在它身上：先挑有 token 的，都没有才照旧报「号不可用」（12/21 跨家族审）
    if (p.allOver) {
      const out = new Set(p.skipped.filter((x) => x.hard).map((x) => x.id)), left = [CONFIG.defaultAccount, CONFIG.judgeAccount].filter((x) => x && !out.has(x));
      return left.find((x) => acctList.some((a) => a.id === x && a.ready)) || left[0] || JUDGE_HELD;
    }
  }
  return CONFIG.judgeAccount || CONFIG.defaultAccount;
};
function smallModelLaunch(cmd, args) {
  const id = judgeId();
  if (id === JUDGE_HELD) return { error: '判官先停：Auto 的号都过了硬线' };
  if (!id) return { argv: [cmd, ...args] };
  const a = acctList.find((x) => x.id === id);
  if (!a || !a.ready) return { error: '号不可用：' + String(id).slice(0, 40) + '（钥匙串里没有它的 token）' };
  return { argv: wrapBackground(a, [cmd, ...args]) };
}
// ── Auto 选档 · 第一步只记录（12/9 khalil-82；护栏是总管 khalil-4c 定的，见 route.mjs 的 Auto 一节）──
// 他本人在新任务里开 Claude 窗口（autoWatch，选没选模型都算；4c 12/9 15:1x 定 A）时，窗口照旧按他选的或默认开；开完以后在后台问一次小模型「该是哪一档」，结果只写 <数据目录>/auto-tier.jsonl，不改这次开的模型，也不让开窗等它。
// 学 Magpie 的意图路由：15 秒硬时限（runTier：到点 SIGTERM、再 0.5 秒 SIGKILL，子进程不理 SIGTERM 也不会拖住，11/21 审查 A6）；没问成一次，30 秒内直接按兜底记、不再问；同一段任务文字 10 分钟内复用上次的答案。
// 日志不落任务原文：只落 sha256 前 12 位和字数，why 也只写类别；要对回原文凭开窗钟点 + 登记名去群聊记录找。攒够 20 条或满两天交 4c 看过，才做第二步（默认改成 Auto）。
const TIER_TIMEOUT_MS = Number(process.env.CCBOARD_TIER_TIMEOUT_MS) || 15000;
const TIER_LOG = path.join(DATA, 'auto-tier.jsonl');
const tierMem = tierMemo({ coolMs: Number(process.env.CCBOARD_TIER_COOL_MS) || 30000, keepMs: 600000, max: 200 });
const TIER_MAX_BUSY = 2;             // 同时最多问两个：连开一串新任务时不一下起一串 claude -p
let tierBusy = 0;
const tierOn = () => autoTierOn({ on: CONFIG.autoTier, readonly: READONLY, sandbox: SANDBOX, fake: process.env.CCBOARD_TIER_JUDGE });   // config.json 的 autoTier 打开才问（默认关）；试验场里不调真的 claude：没给假命令就整个不问、不记
const tierClean = (x) => String(x || '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);   // 进日志的原因去掉控制字符和方向字符（审查 A7）
async function askTier(text, key) {
  const t0 = Date.now(), done = (o) => ({ answered: null, cached: false, cooled: false, why: '', ...o, ms: Date.now() - t0 });
  const hit = tierMem.cached(key, t0); if (hit) return done({ answered: hit, cached: true });
  if (tierMem.cooling(t0)) return done({ cooled: true, why: '上次没问成，冷却中' });
  if (smallModelWaits()) return done({ why: '号表还没读完' });
  if (tierBusy >= TIER_MAX_BUSY) return done({ why: '已经有 ' + TIER_MAX_BUSY + ' 个在问' });
  tierBusy++;
  let why = '', freed = false;
  const free = () => { if (!freed) { freed = true; tierBusy--; } };   // 只减一次：子进程真退出时减（审查 S3：放手不等于进程没了）；没起成子进程的路径在 finally 里减
  try {
    const cmd = process.env.CCBOARD_TIER_JUDGE || await findClaude();
    const L = smallModelLaunch(cmd, tierArgs());
    if (L.error) why = L.error;
    else {
      const r = await runTier(L.argv, tierInput(text), free);
      const v = parseTier(r.out);
      if (v) { tierMem.remember(key, v.tier, Date.now()); return done({ answered: v.tier }); }
      // why 只写类别和退出码，不写判官的 stderr / result 原话（复审 15:2x：那是唯一能把外部自由文字带进日志的口子，「绝不落原文」不能靠 claude 不回显输入来保证）
      const f = r.late ? null : failReason(r);
      why = r.late ? '超过 ' + TIER_TIMEOUT_MS / 1000 + ' 秒没答' : f.kind === 'quota' ? '没额度' : f.kind ? '命令失败' + (r.signal ? '（信号 ' + r.signal + '）' : r.code != null ? '（退出码 ' + r.code + '）' : '') : '解析不了';
    }
  } catch (e) { why = '出错'; console.log(`autotier ${new Date().toISOString()} askTier 出错：${tierClean(e && e.message)}`); }
  finally { if (!tierChild.has(free)) free(); }
  tierMem.failed(Date.now());
  return done({ why });
}
// 问判官的那一下（审查 S3）：到 TIER_TIMEOUT_MS 发 SIGTERM，再过 0.5 秒还没退就 SIGKILL 并放手（回 late）。不用 run()：它的 timeout 只发一次 SIGTERM，
// 子进程不理就一直挂着，Promise.race 放了手进程还在，TIER_MAX_BUSY 也就限不住活着的 claude -p。onExit 在子进程真退出时调（tierBusy 在那里减）。
const tierChild = new Set();
function runTier(argv, input, onExit) {
  return new Promise((resolve) => {
    let settled = false, timedOut = false, t1, t2;
    const fin = (x) => { if (!settled) { settled = true; clearTimeout(t1); clearTimeout(t2); resolve(x); } };
    let child;
    try { child = execFile(argv[0], argv.slice(1), { maxBuffer: 1 << 20 }, (err, stdout, stderr) => fin({ ok: !err, out: String(stdout || '').replace(/\n$/, ''), err: String(stderr || (err && err.message) || '').trim(), code: err && typeof err.code === 'number' ? err.code : null, signal: (err && err.signal) || null, late: timedOut })); }
    catch (e) { fin({ ok: false, out: '', err: String((e && e.message) || e) }); return; }
    tierChild.add(onExit);
    child.on('exit', () => { tierChild.delete(onExit); onExit(); });
    child.on('error', () => { tierChild.delete(onExit); onExit(); });   // 起不来（ENOENT 这类）时不会有 exit：这里也放手，不然 tierBusy 漏减，两次以后永远「已经有 2 个在问」
    if (child.stdin) { child.stdin.on('error', () => {}); child.stdin.end(input); }   // 子进程不读 stdin 就退出时，写入会 EPIPE：吞掉，不让它抛到顶层
    t1 = setTimeout(() => { timedOut = true; try { child.kill('SIGTERM'); } catch {} }, TIER_TIMEOUT_MS);   // 记下「是到点杀的」：真 claude 收到 SIGTERM 就退，回调先到，不记的话会被当成「命令失败」（复审 15:2x）
    t2 = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} fin({ ok: false, out: '', err: '', late: true }); }, TIER_TIMEOUT_MS + 500);
  });
}
// meta：opened（开窗钟点）、claudeName（窗口登记名，khalil-xx）、picked（他这次在弹窗里选的模型 / 强度，'' = 默认）、eligible（都没选、Auto 会接手的那种）。
// 4c 12/9 15:1x 定：开窗钟点 + 登记名是找回原话的指针（凭它们去群聊记录里找他那一句），任务原文不另存。
function shadowTier(prompt, name, rt, meta = {}) {
  if (!tierOn()) return;
  const text = String(prompt || '').trim(), key = crypto.createHash('sha256').update(text).digest('hex');
  return askTier(text, key).then((a) => {
    const o = autoOpen(a.answered), pv = providers().claude || {};
    const row = { at: new Date().toISOString(), opened: meta.opened || '', name, claudeName: tierClean(meta.claudeName).slice(0, 60), hash: key.slice(0, 12), len: text.length, picked: meta.picked || { model: '', effort: '' }, eligible: meta.eligible === true,
      answered: a.answered, would: o.tier, capped: o.capped,
      actual: { model: rt.model || pv.defaultModel || '', effort: rt.effort || pv.defaultEffort || '', viaDefault: !rt.model }, ms: a.ms, fallback: !a.answered, cached: a.cached, cooled: a.cooled, ...(a.why ? { why: tierClean(a.why) } : {}) };
    try { fs.appendFileSync(TIER_LOG, JSON.stringify(row) + '\n'); } catch (e) { console.log(`autotier ${row.at} ${name} 写不进 auto-tier.jsonl：${e.message}`); }
    console.log(`autotier ${row.at} ${name} ${a.answered || '-'} → ${o.tier}${o.capped ? '（heavy 封顶）' : ''} ${a.ms}ms ${a.cached ? 'cached' : a.answered ? 'judged' : 'fallback ' + (row.why || '')}`);
  }).catch((e) => console.log(`autotier ${new Date().toISOString()} ${name} 出错：${tierClean(e && e.message)}`));   // 审查 S4：then 的回调里抛的也接住，不让没人接的 rejection 带倒服务
}
let judgeBusy = false;
const judgeOn = () => CONFIG.tidyJudge && (!SANDBOX || !!process.env.CCBOARD_JUDGE);
async function askJudge(s) {
  if (smallModelWaits()) return;
  const at = String(s.resultAt), tr = tracks.get(s.sid) || codexTracks.get(s.sid) || droidTracks.get(s.sid) || agyTracks.get(s.sid), prev = judged.get(s.sid), owed = (prev && prev.owed) || null;
  const text = (tr && tr.st.result) || s.result;
  judgeBusy = true; judged.set(s.sid, { at, v: 'pending', owed, seen: Date.now() });
  let v = null, err = '', quota = false, failWhy = '';
  try {
    const cmd = process.env.CCBOARD_JUDGE || await findClaude();
    const L = smallModelLaunch(cmd, judgeArgs(CONFIG.judgeModel));
    if (L.error) err = L.error;
    else {
      const r = await run(L.argv[0], L.argv.slice(1), { input: judgeInput({ title: s.title, prompt: s.prompt, text, earlier: owed ? owed.tail : '' }), timeout: 90000 });
      v = parseJudge(r.out);
      if (!v) { const f = failReason(r); quota = f.kind === 'quota'; failWhy = f.text; err = quota ? '判官没额度：' + f.text : f.kind ? '命令失败：' + f.text : '答非所问'; }
    }
  } catch (e) { err = e.message; }
  // owed：判 done 清掉；之前没欠着、这次判 waiting → 记下这次的结尾；别的（yours、判不出来、已经欠着又判 waiting）原样带着最早没了结的那次
  const next = v && v.verdict === 'done' ? null : owed || (v && v.verdict === 'waiting' ? { at, why: v.why, tail: String(text || '').slice(-1500) } : null);
  judged.set(s.sid, { at, v, failAt: v ? 0 : Date.now(), quota: !v && quota, failWhy: !v && quota ? failWhy : '', owed: next, seen: Date.now() });
  saveJudged();
  judgeBusy = false;
  console.log(`judge ${new Date().toISOString()} ${s.sid.slice(0, 8)} ${v ? v.verdict + ' ' + (v.ask || v.why) : 'fail ' + err}`);
}
function applyJudged(o) {        // 小模型说还有事要你定：这一次交付在墙上改成待跟进，那件事放进「要你做的事」
  const j = judged.get(o.sid);
  if (!j || !j.v || j.v === 'pending' || j.v.verdict !== 'yours' || j.at !== String(o.resultAt) || !o.digest || o.digest.need !== 'fyi') return;
  o.digest = { ...o.digest, need: 'reply', ask: j.v.ask, judged: true };
}
let tidyBusy = false;
const tidyLogged = new Set();   // 只读预览时每个会话只记一次「会收」，别每 1.2 秒刷一行
// 常设岗位名单（config 的 org.standing）：学业、值班这类常设、但不带人的窗口，架构认不出岗位，交付又常被判做完，不能自动收。
// 名单文件最多每 CHIEF_MS 真读一次；读不懂时这一轮谁都不收（同 orgBad：名单坏了不能等于放行）。config 里有写错的条目也算读不懂。
let standingMemo = { at: 0, r: { ok: true, err: '', roles: [] } }, standingBadAt = 0, tidyReadOk = true;
const standingMiss = new Map(), standingSeen = new Map();
const STANDING_BAD_MS = 600000;
const standingOn = () => Object.keys(CONFIG.org.standing || {}).length > 0 || (CONFIG.org.standingBad || 0) > 0;
function readHead(f) { const fd = fs.openSync(f, 'r'); try { const b = Buffer.alloc(65536); return b.subarray(0, fs.readSync(fd, b, 0, b.length, 0)).toString('utf8'); } finally { fs.closeSync(fd); } }
function standingNow() {
  if (Date.now() - standingMemo.at < CHIEF_MS) return standingMemo.r;
  const r = readStanding(CONFIG.org.standing || {}, readHead, HOME, CONFIG.org.standingBad || 0);
  standingMemo = { at: Date.now(), r }; return r;
}
function watchTidy() {
  const live = new Set(sessions.map((x) => x.sid));
  if (Date.now() - PROC_T0 > 10000) sweepProcessed(live, Date.now());     // 离墙太久的会话，它的「审完了」不用再记；起服务的头 10 秒不清（从盘上读回来的，别让还没扫全的头几轮当成都不在了）
  { const now0 = Date.now(); let gone = 0;                                     // 小模型的答案：在墙上的记一下时间；不在墙上满 JUDGED_KEEP_MS 才删（car5 复审 #2：读坏一轮、刚归档又接回来都还在）
    for (const [k, x] of judged) { if (live.has(k)) x.seen = now0; else if (now0 - (x.seen || 0) > JUDGED_KEEP_MS) { judged.delete(k); gone++; } }
    if (gone) saveJudged(); }
  // 名单里的会话不在墙上：每个（岗位, 会话号）每天一行。等对过一次 tmux 窗格、墙上会话对齐了才数（sessions 已经去掉归档的）。
  // 去抖（presentIds）：连续不在墙上满 10 秒、服务起来满 10 秒才算；读不到会话登记的那一拍不数（同 watchGone）。名单读不懂在这里记，autoTidy 关着、没人到点也看得到。
  // 只读预览不写这两种告警行（它和线上共用日志时会多出一行）
  if (panesAt && standingOn() && !READONLY) {
    const r = standingNow(), t = Date.now();
    if (!r.ok) { if (t - standingBadAt >= STANDING_BAD_MS) { standingBadAt = t; console.log(`tidy-standing-bad ${new Date(t).toISOString()} ${r.err}`); } }
    else if (tidyReadOk) for (const l of missingLines(r, presentIds(r, live, t, standingSeen, PROC_T0), t, standingMiss)) console.log(l);
  }
  if (!CONFIG.autoTidy || tidyBusy) return;              // archiveSession 里会再扫一遍：tidyBusy 挡住那一层
  const now = Date.now(), watching = now - uiFocusAt < 6000;   // 他正看着总控台：卡片不在他眼前消失，等他离开再收
  // 他看着的时候小模型照问（11/17 car5）：问不会让卡片消失；fast 线也要先问了，离开那一刻同一拍到点的能一起收，不用再一个个等回答
  const due = [];
  // 坐在岗位上的窗口（总管 / 负责人 / 分支负责人，架构视图 org.mjs 认的）不自动收，也不去问小模型（11/17 khalil-49）。
  // 起因：自动收拾曾经把一个分支负责人收掉了（它最后一条交付是好几个小时没动静的【进展】，小模型判成做完了），
  // 图上那个岗位就这么空了。长期带人的窗口交付多半是回别的窗口的【进展】，按交付判不出它还要不要在。
  // 架构算不出来（orgView 抛错）就这一轮谁都不收（car5 复审 #4：orgSafe 出错回空表，等于把岗位放行）
  let held = null, orgBad = false;
  const seated = (sid) => { if (!held) { let N = {}; try { N = orgView().nodes || {}; } catch (e) { orgBad = true; if (Date.now() - orgErrAt > 60000) { orgErrAt = Date.now(); console.error('org', e); } } held = new Map(Object.entries(N).filter(([, x]) => x && ['chief', 'lead', 'head'].includes(x.role)).map(([k, x]) => [k, x.role])); } return held.get(sid) || null; };
  // 它开出来的窗口还在墙上也不收（11/17 car5）：子窗口先收，下一轮再轮到它。认的是 spawn.json（/api/new 当场记的「谁开的」），不是架构里的 via spawn：
  // 架构里别的证据（他对子窗口说过话、负责人给它发过消息、钉到别的项目）会压过 spawn（复审 #4）。只认开窗口：发过几条消息太弱，会把顺手回过话的窗口一直钉着
  let kids = null;
  const spawned = (sid) => { if (!kids) { kids = new Map(); for (const x of sessions) { const by = spawnedBy(x.tmux); if (by && by !== x.sid) kids.set(by, (kids.get(by) || 0) + 1); } } return kids.get(sid) || 0; };
  const hold = (s, line, why) => { const k = 'hold:' + s.sid + '@' + s.resultAt + ':' + why.slice(0, 6); if (!tidyLogged.has(k)) { tidyLogged.add(k); console.log(`tidy ${new Date().toISOString()} hold ${s.sid.slice(0, 8)} ${line} 不收：${why}`); } };
  if (!panesAt) return;                                  // 还没对过一次 tmux 窗格：谁开的谁还认不出（复审 #4：重启头几秒父窗口会被收），这一拍先不收也不问
  let stand = null;
  for (const s of sessions) {
    const d = tidyDue(s, now); if (!d) continue;
    const role = seated(s.sid); if (orgBad) return;
    if (role) { const k = 'seat:' + s.sid + '@' + s.resultAt; if (!tidyLogged.has(k)) { tidyLogged.add(k); console.log(`tidy ${new Date().toISOString()} seat ${s.sid.slice(0, 8)} ${d.from || d.line} 不收：它是${{ chief: '总管', lead: '负责人', head: '分支负责人' }[role]}`); } continue; }
    if (standingOn()) {
      if (!stand) stand = standingNow();
      if (!stand.ok) return;                               // 名单读不懂：这一轮谁都不收（tidy-standing-bad 在上面每拍那一块记）
      const sr = standingRole(s.sid, stand);
      if (sr) { const k = 'standing:' + s.sid + '@' + s.resultAt; if (!tidyLogged.has(k)) { tidyLogged.add(k); console.log(`tidy ${new Date().toISOString()} standing ${s.sid.slice(0, 8)} ${d.from || d.line} 不收：常设岗位（${sr}）`); } continue; }
    }
    const nk = spawned(s.sid); if (nk) { hold(s, d.from || d.line, '它开的 ' + nk + ' 个窗口还在墙上'); continue; }
    if (d.line === 'hold') { hold(s, d.from, d.why); continue; }
    if (d.line === 'judge') { if (!judgeBusy) askJudge(s); continue; }                     // 一次只问一个，问完下一轮扫描再看答案
    due.push({ s, d });
  }
  if (!due.length || watching) return;
  tidyBusy = true;
  try {
    const kept = [], dropped = [];
    for (const { s, d } of due) {
      const tag = `${s.sid.slice(0, 8)} ${d.line}`;
      if (READONLY) { const k = s.sid + '@' + s.resultAt; if (!tidyLogged.has(k)) { tidyLogged.add(k); console.log(`tidy ${new Date().toISOString()} dry ${tag} ${d.why}`); } continue; }
      const r = archiveSession(s.sid, false, d.why);
      console.log(`tidy ${new Date().toISOString()} ${r.ok ? (r.keep ? 'keep' : 'drop') : 'fail'} ${tag} ${r.ok ? r.why : r.error}`);
      if (r.ok) (r.keep ? kept : dropped).push(s.title);
    }
    const all = kept.concat(dropped);
    if (all.length) notices.push({ id: crypto.randomBytes(4).toString('hex'),
      text: '自动收工：留了 ' + kept.length + ' 个，删了 ' + dropped.length + ' 个（' + all.slice(0, 3).map((t) => '「' + String(t).replace(/\s+/g, ' ').slice(0, 14) + '」').join('') + (all.length > 3 ? ' 等' : '') + '）' });
  } finally { tidyBusy = false; }
}

// 接回时要不要带 Code Mode：记录里**最后一条** repl-mode 的 replMode（他中途在 Claude Code 里关掉会再写一条 false，Claude Code 自己读回也是 last-wins）。
// 从文件尾往前一块块读，找到就停；一条都没有 = 普通会话，不带。找不到记录、读不了、那一行坏了 → 一律不带，日志写一行（宁可少开，不替他开）。
// 只认整行就是 {"type":"repl-mode",…} 的：别的记录正文里提到这串字（比如一次 grep 的输出）不算。
const REPL_TAG = Buffer.from('"type":"repl-mode"');
const REPL_CHUNK = Math.max(16, Number(process.env.CCBOARD_REPL_CHUNK) || 256 << 10);   // 一块读多少字节；测试给 64，让夹具里的接回走跨块那几步（拼半行、超长行、切点）
async function lastReplMode(file, sid) {
  const say = (why) => { console.log(`codemode ${new Date().toISOString()} ${String(sid).slice(0, 8)} ${why}，接回不带 Code Mode`); return false; };
  if (!file) return say('找不到它的对话记录');
  let fh = null;
  try {
    fh = await fs.promises.open(file, 'r');
    const size = (await fh.stat()).size, CH = REPL_CHUNK;
    let end = size, carry = Buffer.alloc(0);           // carry：上一块（更靠后）开头那半行，接到这一块后面
    while (end > 0) {
      const start = Math.max(0, end - CH), buf = Buffer.alloc(end - start);
      const { bytesRead } = await fh.read(buf, 0, buf.length, start);
      if (bytesRead !== buf.length) return say('对话记录读到一半变短了');
      const all = Buffer.concat([buf, carry]);
      const cut = start > 0 ? all.indexOf(10) : -1;    // 这一块的第一行可能不完整：留给下一块（更靠前）接上
      if (start > 0 && cut < 0) { carry = all; end = start; continue; }
      const body = all.subarray(cut + 1);
      let i = body.lastIndexOf(REPL_TAG);
      while (i >= 0) {                                  // 从后往前一行一行看带这串字的行；不是 repl-mode 记录的整行跳过
        const a = body.lastIndexOf(10, i) + 1, z = body.indexOf(10, i), line = body.subarray(a, z < 0 ? body.length : z).toString('utf8').trim();
        let d = null; try { d = JSON.parse(line); } catch { if (line.startsWith('{"type":"repl-mode"')) return say('最后一条 repl-mode 那一行坏了'); }
        if (d && d.type === 'repl-mode') return d.replMode === true;
        i = a > 0 ? body.lastIndexOf(REPL_TAG, a - 1) : -1;
      }
      carry = start > 0 ? all.subarray(0, cut) : Buffer.alloc(0); end = start;
    }
    return false;                                       // 从来没开过
  } catch (e) { return say('读不了对话记录（' + (e.code || e.message) + '）'); }
  finally { if (fh) await fh.close().catch(() => {}); }
}

// ── 接回之前先看旧窗格真死了没有（12/1、12/3、12/4 三次「全部接回」时 load 157 / 440 / 181：同一段对话开出三个窗格、另一段两个，旧的都还活着，成了永远「启动中」的孤儿）──
// 旧窗格 = 记成进程退出时记下的那个（it.was），加上现在登记 / tap 里会话号就是它的窗格。每个只问它自己那台 tmux（带截止，同 refreshPanes）：
//   · 枚举成功、列表里有它、窗格进程在 → 活着；
//   · 枚举成功列表里没有它、套接字文件不在、或窗格进程确定死了（ESRCH）→ 死了；
//   · 其余（超时、连不上又看不出进程死活）→ 说不准。过载时套接字超时不算死。
async function paneFate(name, sock, pid) {
  const s = sock || sockFor(name);
  const r = await runBounded(TMUX_BIN, ['-u', '-S', s, 'list-panes', '-a', '-F', '#{session_name}\t#{pane_pid}\t#{window_activity}\t#{session_created}'], { env: TMUX_ENV, deadline: LIST_DEADLINE_MS, killAfter: LIST_KILL_MS });
  if (r.ok) {
    const row = r.out.split('\n').map((l) => l.split('\t')).find((x) => x[0] === name);
    if (!row) return { fate: 'dead', why: 'tmux 里没有它' };
    const p = Number(row[1]);
    if (pidGone(p)) return { fate: 'dead', why: '窗格的进程不在了' };
    return { fate: 'alive', sock: s, pid: p, act: (Number(row[2]) || 0) * 1000, created: (Number(row[3]) || 0) * 1000 };
  }
  if (sockMissing(s)) return { fate: 'dead', why: '套接字文件不在' };
  if (pidGone(pid)) return { fate: 'dead', why: '窗格的进程不在了' };
  // macOS 上 tmux 的监听队列（128）满了，connect 也回 ECONNREFUSED，tmux 打印的正是 no server running：过载时 tmux 其实还在。
  // 所以只有窗格进程号不知道时才按「连接被拒 / 没有服务」判死；进程号知道、还活着的落到下面「说不准」
  if (!(pid > 1) && /no server running|Connection refused/i.test(String(r.err || ''))) return { fate: 'dead', why: '那台 tmux 已经不在（' + (/refused/i.test(r.err) ? '连接被拒' : '没有服务') + '）' };
  return { fate: 'unsure', why: r.timedOut ? 'tmux 枚举超时' : 'tmux 没应答：' + String(r.err || '').replace(/\s+/g, ' ').trim().slice(0, 60) };
}
const provKind = (it) => (it.provider === 'droid' ? 'droid' : it.provider === 'antigravity' ? 'agy' : it.provider === 'codex' ? 'codex' : 'claude');
// 活着的：把登记领回到最新有动静的那个、删掉归档那条、不开新窗格（其余活着的记 *-dup，不关）；说不准的：不开新的、也不算死，回错等他过一会儿再点；都死了（或没有旧窗格）交回 null 照旧开新窗格。
// 调用方已经同步占住（state = restoring），说不准时这里放回 archived
async function keepOld(sid, it, dir) {
  const kind = provKind(it), now = () => new Date().toISOString(), s8 = sid.slice(0, 8);
  const cand = new Map(), claudePanes = new Set(panePid.values());
  if (it.was && typeof it.was.tmux === 'string' && /^ccb-[\w-]+$/.test(it.was.tmux)) cand.set(it.was.tmux, { sock: typeof it.was.sock === 'string' && it.was.sock ? it.was.sock : null, pid: Number(it.was.pid) || 0 });
  for (const p of panes) {
    if (cand.has(p.name)) continue;
    const mine = kind === 'droid' ? (Object.hasOwn(droids, p.name) ? droids[p.name].sid === sid   // 登记丢了的：按起它的命令里 --resume <会话号> 认；登记成别家（Antigravity / Codex / 有 Claude 会话）的窗格不认，同 orphanPane
        : !Object.hasOwn(agys, p.name) && !Object.hasOwn(agents, p.name) && !claudePanes.has(p.name) && resumeOf(p.cmd) === sid)
      : kind === 'agy' ? (Object.hasOwn(agys, p.name) && agys[p.name].cid === sid) || (readAgyTap(p.name) || {}).cid === sid : false;
    if (mine) cand.set(p.name, { sock: p.sock, pid: p.pid });
  }
  if (!cand.size) return null;
  const seen = await Promise.all([...cand].map(async ([name, c]) => ({ name, ...(await paneFate(name, c.sock, c.pid)) })));
  for (const x of seen) if (x.fate === 'alive' && (kind === 'claude' || kind === 'codex')) {   // Claude / Codex：窗格里已经换成别的会话（他在里面 /resume 了别的）就不算这段对话的窗格
    let d = null; try { d = JSON.parse(fs.readFileSync(path.join(SESS_DIR, x.pid + '.json'), 'utf8')); } catch {}
    if (d && d.sessionId && d.sessionId !== sid) { x.fate = 'dead'; x.why = '窗格里换成了别的会话'; }
    else if (kind === 'claude' && !(d && d.sessionId === sid)) { x.fate = 'unsure'; x.why = '窗格在，读不到里面 claude 的会话登记'; }   // Claude 回不回得到墙上只看这份登记：读不到就领回，卡片哪儿都不在、归档那条也删了。Codex 没有这份登记，照旧按窗格活着算
  }
  for (const x of seen) if (x.fate === 'alive' && (kind === 'droid' || kind === 'agy')) {   // 登记着别的会话号的窗格不是这段对话的
    const reg = kind === 'droid' ? (Object.hasOwn(droids, x.name) ? droids[x.name].sid : null) : (Object.hasOwn(agys, x.name) ? agys[x.name].cid : null);
    if (reg && reg !== sid) { x.fate = 'dead'; x.why = '窗格登记的是别的会话'; }
  }
  const alive = newestFirst(seen.filter((x) => x.fate === 'alive')), unsure = seen.filter((x) => x.fate === 'unsure');
  if (alive.length) {
    const w = alive[0];
    noteDups(kind, sid, w.name, alive.slice(1).map((x) => x.name));
    if (kind === 'droid' && !Object.hasOwn(droids, w.name)) {
      const k = it.droid && typeof it.droid === 'object' ? it.droid : null;
      droids[w.name] = { cwd: dir, at: Date.now(), prompt: it.prompt || '', sid, file: it.file || null, ...(k && (k.model || k.effort) ? { model: k.model || null, effort: k.effort || null } : {}), restored: 'reclaim' }; saveDroids();
    } else if (kind === 'agy' && !Object.hasOwn(agys, w.name)) {
      agys[w.name] = { cwd: dir, at: Date.now(), prompt: it.prompt || '', cid: sid, file: it.file || null, model: null, restored: 'reclaim', ...(agyCmdAuto((panes.find((p) => p.name === w.name) || {}).cmd) ? { auto: true } : {}) }; ensureAgySettings(w.name); saveAgys();
    } else if (kind === 'codex' && !Object.hasOwn(agents, w.name)) { agents[w.name] = { cwd: dir, at: Date.now(), prompt: it.prompt || '', sid, rollout: it.file }; saveAgents(); }
    if (archive.items[sid] === it) { delete archive.items[sid]; saveArchive(); }
    sockOf.set(w.name, w.sock);
    console.log(`${kind}-reclaim ${now()} ${w.name} ${s8} 旧窗格还活着：领回它，不开新的`);
    await refreshPanes();
    return { ok: true, resumed: true, reclaimed: true, name: w.name };
  }
  if (unsure.length) {
    if (archive.items[sid] === it) { it.state = 'archived'; delete it.tmux; delete it.restoreAt; saveArchive(); }   // 问旧窗格那几秒里别处可能把 restoring 写进了盘
    console.log(`${kind}-unsure ${now()} ${unsure.map((x) => x.name).join(',')} ${s8} 旧窗格说不准死没死（${unsure[0].why}）：先不开新的`);
    return { ok: false, unsure: true, old: unsure[0].name, error: '旧窗格 ' + unsure[0].name + ' 还说不准在不在（' + unsure[0].why + '），先不开新的，过一会儿再点接回' };
  }
  for (const x of seen) console.log(`${kind}-was ${now()} ${x.name} ${s8} 旧窗格真死了（${x.why}）：开新窗格接回`);
  return null;
}
// 先同步占住再去问旧窗格（问一次最多约 5 秒）：这期间再点接回、排队接回拿到的是 restoring，不会两边都去开。
// guarding 标着「还在问」：这时它还没接成（问完可能是说不准、放回归档），再来的接回不能回「接回了」。不可枚举，存盘时不写进 archive.json
async function guardOld(sid, it, dir) {
  it.state = 'restoring'; delete it.restoreAt; delete it.observing;
  if (it.was && typeof it.was.tmux === 'string') it.tmux = it.was.tmux;
  Object.defineProperty(it, 'guarding', { value: true, writable: true, configurable: true, enumerable: false });
  try { return await keepOld(sid, it, dir); } finally { delete it.guarding; }
}

// 清理期间继续占住条目，扫描不能提前结算。只用本次开窗成功返回的套接字，绝不回退到旧窗格。
async function rollbackRestore(sid, it, name, opened) {
  delete it.restoreAt;
  if (opened?.ok && opened.sock) {
    try {
      const r = await tmuxAt(opened.sock, ['kill-session', '-t', '=' + name]);
      if (!r.ok) console.error('restore cleanup', name, r.err);
    } catch (e) { console.error('restore cleanup', name, e); }
    if (sockOf.get(name) === opened.sock) sockOf.delete(name);
    launches.delete(name);
    try {
      if (it.provider === 'codex' && agents[name]?.sid === sid) { delete agents[name]; saveAgents(); }
      if (it.provider === 'droid' && droids[name]?.sid === sid) { delete droids[name]; saveDroids(); }
    } catch (e) { console.error('restore registration', name, e); }
  }
  if (archive.items[sid] !== it || it.state !== 'restoring') return;
  it.state = 'archived'; delete it.tmux;
  try { saveArchive(); } catch (e) { console.error('restore rollback', name, e); }
}

async function unarchive(sid, human = false) {   // human：/api/unarchive 按 Origin / 配对手机给；排队接回按点「全部接回」的那一下是不是他本人（c.human）。默认不放行（FIX-1：原来默认 true，没带 Origin 的 /api/crash restore 能替他把 agy 接回）
  if (archiveBlocked) return { ok: false, error: archiveBlocked };
  const it = archive.items[sid];
  if (!it) return { ok: false, error: '归档里没有它' };
  if (it.state === 'archiving') {                   // 还没真停：直接放回墙上
    clearTimeout(stopTimers.get(sid)); stopTimers.delete(sid);
    delete archive.items[sid]; saveArchive(); scanSessions();
    return { ok: true, resumed: false };
  }
  if (it.state === 'restoring') return it.guarding ? { ok: false, guarding: true, error: '正在看旧窗格在不在，稍等再点' } : { ok: true, resumed: true, name: it.tmux };
  const dir = it.cwd && fs.existsSync(it.cwd) ? it.cwd : HOME;   // 已经停了：在后台把这段对话重新接上
  if (it.provider === 'codex' && !CONFIG.codex) return { ok: false, error: 'Codex 没有打开（config.json 的 codex）' };
  if (it.provider === 'droid') return CONFIG.droid ? unarchiveDroid(sid, it, dir) : { ok: false, error: 'Droid 没有打开（config.json 的 droid）' };
  if (it.provider === 'antigravity') return CONFIG.antigravity ? unarchiveAgy(sid, it, agyDir(dir), human) : { ok: false, error: 'Antigravity 没有打开（config.json 的 antigravity）' };
  // 它当初是 Gemini 模型开的：接回也走 claude-gemini，不悄悄换成 Claude 的模型（占 Max 额度、模型也变了）；脚本没开 / 不在就不接，说清原因
  const gemM = it.provider !== 'codex' && isGemini(it.gemini) ? it.gemini : null;
  if (gemM && !geminiOn()) return { ok: false, error: '这个会话是用 Gemini 模型开的，config.json 的 gemini 没开或脚本不在，接回会变成 Claude 的模型，所以没接' };
  // 接回沿用原来的账号，否则会落到钥匙串当前登录的账号。
  let acct = null, accountSource = '';
  if (it.provider !== 'codex' && !gemM) {
    for (const [id, source] of [[it.account, 'archive'], [readTap(sid)?.account, 'tap']]) {
      if (typeof id !== 'string') continue;
      const found = acctList.find((a) => a.id === id);
      if (found) { acct = found; accountSource = source; break; }
    }
    if (!acct && CONFIG.defaultAccount) {
      acct = acctList.find((a) => a.id === CONFIG.defaultAccount); accountSource = 'default';
      if (!acct) return { ok: false, error: '没有这个账号：' + String(CONFIG.defaultAccount).slice(0, 40) };
    }
    if (acct && !acct.ready) return { ok: false, error: '钥匙串里还没有「' + acct.name + '」的 token' };
  }
  let name, r, nm;
  try {
    const kept = await guardOld(sid, it, dir); if (kept) return kept;   // 旧窗格还活着（领回）或说不准（不开新的）
    name = newName();
    it.tmux = name;   // 先存名字防止重复开窗。开窗成功后再开始计时。
    saveArchive();
    const cm = it.provider !== 'codex' && !gemM && await lastReplMode(it.file || locate(sid, it.cwd), sid);   // 所有接回（单张卡、一起退出后的排队接回）都从这里过：上次是 Code Mode 的，接回来还是
    // 名字（11/24）：原来那个现在没人用就还给它。原来是 derived 写法、可工作目录已经不在（退回主目录开）的，照现在的目录另起一个，写法和目录对得上
    nm = it.provider === 'codex' || !(await claudeHasName()) ? null : pickName(dir, typeof it.name === 'string' && (it.named || autoNamed(it.name, dir)) ? it.name : null);
    const tail = nm ? ['--name', nm.name, '--resume', sid] : ['--resume', sid];   // --name 在 --resume 前面；Gemini 的外壳原样经 "$@" 交给 claude。claude 不认 --name 就是原来的 --resume <sid>（S2）
    const cl = it.provider === 'codex' ? null : [await findClaude(), ...tail];   // Codex 不找 claude（第一次找可能等到 15 秒，接回的看护是 12 秒）
    let cmd = it.provider === 'codex' ? [codexBin || 'codex', 'resume', sid] : gemM ? geminiArgv(gemM, cl[0], tail) : wrapLaunch(acct, cm ? withCodeMode(cl) : cl);
    r = await openSession(name, ['-x', '160', '-y', '48', '-c', dir, ...cmd]);   // 接回来的也是自己一台 tmux
    if (r.gone && cl) {                               // 一开就退了：和 newSession 一样重开一次。先存新名字。
      const was = name; name = newName(); if (archive.items[sid] === it) { it.tmux = name; saveArchive(); }
      if (gemM) cmd = geminiArgv(gemM, await refindClaude(was), tail); else cmd[cmd.length - cl.length] = await refindClaude(was);   // 名字不换：前一个已经退了，它还占着
      r = await openSession(name, ['-x', '160', '-y', '48', '-c', dir, ...cmd]);
    }
    if (!r.ok) { if (archive.items[sid] === it) { it.state = 'archived'; delete it.tmux; delete it.restoreAt; saveArchive(); } return r.gone ? { ok: false, error: gemM ? GONE_GEM_MSG : cl ? claudeGoneMessage(cmd[cmd.length - cl.length]) : '会话一开就退了' } : r; }
    if (it.provider === 'codex') { agents[name] = { cwd: dir, at: Date.now(), prompt: it.prompt || '', sid, rollout: it.file }; saveAgents(); }
    else if (CONFIG.autoTrust) autoTrust(name).catch(() => {});   // 11/15：恢复出来的窗口也要过信任框（主目录的信任不存）和可能有的首次向导，以前只有 newSession 点
    launches.set(name, { at: Date.now(), prompt: '恢复「' + it.title + '」', cwd: dir });
    if (acct) console.log(`account ${new Date().toISOString()} ${name} ${acct.id} ${accountSource} resume`);
    if (cm) console.log(`codemode ${new Date().toISOString()} ${name} resume ${sid.slice(0, 8)} on`);
    if (gemM) console.log(`gemini ${new Date().toISOString()} ${name} resume ${sid.slice(0, 8)} ${gemM}`);
    if (nm) console.log(`name ${new Date().toISOString()} ${name} ${rpName(nm.name)} resume ${sid.slice(0, 8)} ${nm.how}${it.name && nm.how !== 'orig' ? ' (原来的 ' + rpName(it.name) + (it.named || autoNamed(it.name, dir) ? ' 有人在用' : ' 和现在的目录对不上') + ')' : ''}`);
    it.state = 'restoring'; it.tmux = name; it.restoreAt = Date.now(); saveArchive();
  } catch (e) {
    await rollbackRestore(sid, it, name, r);
    throw e;
  }
  await refreshPanes();
  return { ok: true, resumed: true, name, ...(nm ? { claudeName: nm.name } : {}) };
}

// 接回 Droid：droid --resume <会话号> --cwd <文件夹>，记录还是原来那份。不带 --settings（11/27 真 droid 1.23.0 实测：接回时模型以会话自己的 <会话号>.settings.json 为准，
// 给了 --settings 也不换；他在 Droid 里用 /model 换过的不会被盖回去，下线了的模型也不照传）。归档里记的模型 / 强度只给卡片显示
async function unarchiveDroid(sid, it, dir) {
  if (!droidBin) return { ok: false, error: '这台机器上没找到 droid 命令' };
  if (!SID_RE.test(sid)) return { ok: false, error: '会话号的写法不对' };
  let name, r;
  try {
    const kept = await guardOld(sid, it, dir); if (kept) return kept;
    name = newName();
    const k = it.droid && typeof it.droid === 'object' ? { model: typeof it.droid.model === 'string' ? it.droid.model : '', effort: typeof it.droid.effort === 'string' ? it.droid.effort : '' } : null;
    it.tmux = name;
    saveArchive();
    const at = Date.now();
    r = await openSession(name, ['-x', '160', '-y', '48', '-c', dir, droidBin, '--resume', sid, '--cwd', dir]);
    if (!r.ok) { if (archive.items[sid] === it) { it.state = 'archived'; delete it.tmux; delete it.restoreAt; saveArchive(); } return r.gone ? { ok: false, error: '会话一开就退了' } : r; }
    droids[name] = { cwd: dir, at, prompt: it.prompt || '', sid, file: it.file || null, ...(k && (k.model || k.effort) ? { model: k.model || null, effort: k.effort || null } : {}) }; saveDroids();
    launches.set(name, { at, prompt: '恢复「' + it.title + '」', cwd: dir, provider: 'droid' });
    it.state = 'restoring'; it.tmux = name; it.restoreAt = Date.now(); saveArchive();
  } catch (e) {
    await rollbackRestore(sid, it, name, r);
    throw e;
  }
  console.log(`droid ${new Date().toISOString()} ${name} resume ${sid.slice(0, 8)}`);   // restoreProviders 认这一行
  await refreshPanes();
  return { ok: true, resumed: true, name };
}

// 接回 Antigravity：agy --conversation <会话号>，只重开终端、不往里打字。tap 照样挂上（新的 tmux 名、新的设置文件）
async function unarchiveAgy(sid, it, dir, human) {
  const bad = agyReject({}, agyHuman(human)); if (bad) return { ok: false, error: bad };
  if (!agyBin) return { ok: false, error: '这台机器上没找到 agy 命令' };
  if (!SID_RE.test(sid)) return { ok: false, error: '会话号的写法不对' };
  const auto = human !== true, name = newName();   // 不是他本人接回的：和 newAgy 同一道机械上限、同一个计数，在 guardOld（第一个 await）之前数、占位
  const capNo = auto ? agyAutoGate() : ''; if (capNo) { console.log(`agy ${new Date().toISOString()} - reject cap resume ${sid.slice(0, 8)} ${capNo}`); return { ok: false, error: capNo }; }
  if (auto) agyHold(name, { prompt: '恢复「' + it.title + '」', cwd: dir });
  const kept = await guardOld(sid, it, dir);
  if (kept) { if (auto) { agyUnhold(name); if (kept.reclaimed && Object.hasOwn(agys, kept.name) && agys[kept.name].auto !== true) { agys[kept.name].auto = true; saveAgys(); } } return kept; }   // 领回旧窗格：不开新的，占位还掉；自动领回的照样算进自动的
  it.tmux = name;
  const at = Date.now();
  agys[name] = { cwd: dir, at, prompt: it.prompt || '', cid: sid, file: it.file || null, model: null, opening: true, ...(auto ? { auto: true } : {}) };   // 占位：开窗口这两秒里闸也认得出它（接回）
  const skip = agySkip(human);
  const r = await openAgy(name, dir, { cid: sid, skip });
  if (!r.ok) { delete agys[name]; agyUnhold(name); if (archive.items[sid] === it) { it.state = 'archived'; delete it.tmux; delete it.restoreAt; saveArchive(); } return r.gone ? { ok: false, error: '会话一开就退了' } : r; }
  if (agys[name]) delete agys[name].opening; saveAgys();
  launches.set(name, { at, prompt: '恢复「' + it.title + '」', cwd: dir, provider: 'antigravity', ...(auto ? { auto: true } : {}) });
  it.state = 'restoring'; it.tmux = name; it.restoreAt = Date.now(); saveArchive();
  console.log(`agy ${new Date().toISOString()} ${name} resume ${sid.slice(0, 8)}`);
  if (skip) trustAgyNoted(name);   // 接回同样：文件夹可能已经不在他的信任表里
  await refreshPanes();
  return { ok: true, resumed: true, name };
}
async function deleteSession(sid) {
  if (archiveBlocked) return { ok: false, error: archiveBlocked };
  const s = allSessions.find((x) => x.sid === sid);
  const it = archive.items[sid];
  if (!s && !it) return { ok: false, error: '找不到这个会话' };
  clearTimeout(stopTimers.get(sid)); stopTimers.delete(sid);
  const anyTr = tracks.get(sid) || codexTracks.get(sid) || droidTracks.get(sid) || agyTracks.get(sid);
  const agy = (s && s.provider === 'antigravity') || (it && it.provider === 'antigravity');   // agy 的对话记录在它自己的 brain 里、文件名都叫 transcript.jsonl：不挪，只拿掉卡片
  const file = agy ? null : (it && it.file) || (anyTr && anyTr.file) || (s && s.provider !== 'codex' && locate(sid, s.cwd));
  if (s) { const r = await stopSession(s); if (!r.ok) return r; }
  let moved = false;
  if (file && !droidOff(file) && fs.existsSync(file)) {                // 对话记录不直接删：挪到暂存处，30 天后清
    fs.mkdirSync(DELETED_DIR, { recursive: true });
    const base = path.join(DELETED_DIR, Date.now() + '-' + sid);
    fs.renameSync(file, base + '.jsonl'); moved = true;
    const side = file.replace(/\.jsonl$/, '');
    try { if (fs.statSync(side).isDirectory()) fs.renameSync(side, base + '.d'); } catch {}
    moveDroidSide(file, base);
  }
  if (it && it.droid) dropDroidSettings(it.droid.settings);
  delete archive.items[sid]; saveArchive(); tracks.delete(sid); droidTracks.delete(sid); agyTracks.delete(sid); scanSessions();
  purgeSessionTmp(sid);
  return { ok: true, moved };
}

function moveToDeleted(file) {                   // 对话记录不直接删：挪到暂存处，30 天后清
  if (!file || droidOff(file) || !fs.existsSync(file)) return false;
  fs.mkdirSync(DELETED_DIR, { recursive: true });
  const base = path.join(DELETED_DIR, Date.now() + '-' + path.basename(file, '.jsonl'));
  fs.renameSync(file, base + '.jsonl');
  const side = file.replace(/\.jsonl$/, '');
  try { if (fs.statSync(side).isDirectory()) fs.renameSync(side, base + '.d'); } catch {}
  moveDroidSide(file, base);
  return true;
}
function dropArchived(sid, it) {
  const moved = it.provider === 'antigravity' ? false : moveToDeleted(it.file);   // 同 deleteSession：agy 的记录不挪
  if (it.droid) dropDroidSettings(it.droid.settings);
  delete archive.items[sid];
  archive.dropped = (archive.dropped || []).filter((x) => Date.now() - x.at < KEEP_DELETED_DAYS * 86400000);
  archive.dropped.unshift({ sid, title: it.title, cwd: it.cwd || null, prompt: it.prompt, ...archiveNames(it), why: it.why, note: it.note, at: Date.now(), moved });   // cwd：手机认「目录名 + 十六进制」的自动名要它（12/4）
  archive.dropped = archive.dropped.slice(0, 200);
  saveArchive(); tracks.delete(sid); codexTracks.delete(sid); droidTracks.delete(sid); agyTracks.delete(sid); scanSessions();
  purgeSessionTmp(sid);
}
function purgeDeleted(expire = true) {
  if (READONLY) return;
  try {
    for (const f of fs.readdirSync(DELETED_DIR)) {
      const ts = Number(f.split('-')[0]);
      if (ts && Date.now() - ts > KEEP_DELETED_DAYS * 86400000) fs.rmSync(path.join(DELETED_DIR, f), { recursive: true, force: true });
    }
  } catch {}
  for (const it of Object.values(archive.items)) {          // 留着的：归档满 KEEP_TMP_MS 再清临时目录（还在归档中 / 正在接回的不碰）
    if (it.state === 'archived' && Date.now() - (it.archivedAt || 0) > KEEP_TMP_MS) purgeSessionTmp(it.sid);
  }
  if (expire) expireArchive();
}

// ───────────── 归档只留 N 天（12/9 Khalil：「我觉得只用保留三天内的就够了吧」）─────────────
// 规则全在 archive-expire.mjs；这里只接线：删条目、写日志、存一次盘。列表（/api/archive、/api/state 的 archived）只算 archiveKeepDays 天内的。
// 试验场不跑（只读的在 purgeDeleted 开头就回了），除非给了只给测试用的 CCBOARD_COLD_TEST：它的值是测试的「冷盘挂载点」，挂载判断只认这一个路径；只在假主目录里认
const COLD_TEST = coldTestPath({ sandbox: SANDBOX, home: HOME, realHome: REAL_HOME, value: process.env.CCBOARD_COLD_TEST || '' });
if (COLD_TEST) console.log(`archive-expire cold-test ${COLD_TEST}`);
// 启动那一轮等外壳连上以后再跑；一轮有 budget 留下、又挪成过东西的，隔几分钟再跑一轮过期（不等 12 小时；没进展就等 12 小时那一轮）。试验场可以改短
const EXPIRE_DELAY_MS = (SANDBOX && Number(process.env.CCBOARD_EXPIRE_DELAY_MS)) || 60_000;
const EXPIRE_RETRY_MS = (SANDBOX && Number(process.env.CCBOARD_EXPIRE_RETRY_MS)) || 5 * 60_000;
let expireRetry = null;
const archShown = (x) => archiveShown(x, Date.now(), CONFIG.archive);
function expireArchive() {
  if (READONLY || (SANDBOX && !COLD_TEST) || !CONFIG.archive.keepDays) return null;
  const io = { alive: sidAlive, locate, ...(COLD_TEST ? { mounted: (m) => path.resolve(m) === path.resolve(COLD_TEST) } : {}) };
  let r;
  try { r = runExpire({ items: archive.items, now: Date.now(), conf: CONFIG.archive, io, projDir: PROJ_DIR }); }
  catch (e) { console.log(`archive-expire error ${String(e && e.message).replace(/[\r\n]/g, ' ')}`); return null; }
  if (r.cold && !r.cold.ok) console.log(coldLine(CONFIG.archive.coldMount, r.cold.why));
  for (const n of r.notes) console.log(`archive-expire kept ${n}`);
  if (r.budget) console.log(budgetLine(r));
  for (const sid of r.drop) {
    const it = archive.items[sid]; if (!it) continue;
    if (it.droid) dropDroidSettings(it.droid.settings);
    delete archive.items[sid]; tracks.delete(sid); codexTracks.delete(sid); droidTracks.delete(sid); agyTracks.delete(sid);
  }
  if (r.drop.length) saveArchive();
  for (const sid of r.drop) purgeSessionTmp(sid);
  console.log(expireLine(r));
  if (shouldRetry(r) && !expireRetry) { expireRetry = setTimeout(() => { expireRetry = null; expireArchive(); }, EXPIRE_RETRY_MS); expireRetry.unref(); }
  return r;
}

// ───────────── 会话的临时目录 ─────────────
// 只删 <CLAUDE_TMP>/<任一工作目录编码>/<会话号> 这一层。三道闸：名字是完整的会话号（挡路径穿越），
// 进程已经不在（接回来又在跑的不碰），是真目录（链接不跟）。别的窗口放在 CLAUDE_TMP 下的沙盒、worktree 名字不是会话号，碰不到。
const SID_RE = /^[\w-]{8,80}$/;   // 会话号只有字母、数字、- 和 _：没有 / 和 .，拼不出上一层
function purgeSessionTmp(sid) {
  if (READONLY) return 0;
  if (!SID_RE.test(sid || '') || sidAlive(sid)) return 0;
  let dirs = [];
  try { dirs = fs.readdirSync(CLAUDE_TMP, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { return 0; }
  let n = 0;
  for (const d of dirs) {
    const p = path.join(CLAUDE_TMP, d.name, sid);
    try { if (!fs.lstatSync(p).isDirectory()) continue; } catch { continue; }
    try { fs.rmSync(p, { recursive: true, force: true }); n++; } catch {}
  }
  if (n) console.log(`tmp ${new Date().toISOString()} ${sid.slice(0, 8)} 清掉临时目录 ${n} 个`);
  return n;
}
function sidAlive(sid) {           // 不只看 allSessions：服务刚起时它还是空的（启动那次 purgeDeleted 在第一轮扫描之前），直接读会话登记
  if (allSessions.some((x) => x.sid === sid && bootIgnore.get(sid) !== x.pid && alive(x.pid))) return true;
  let regs = []; try { regs = fs.readdirSync(SESS_DIR).filter((f) => /^\d+\.json$/.test(f)); } catch {}
  for (const f of regs) {
    if (!alive(Number(f.slice(0, -5)))) continue;
    try {
      const d = JSON.parse(fs.readFileSync(path.join(SESS_DIR, f), 'utf8'));
      if (d.sessionId === sid && !oldRegistration(d, bootAt) && bootIgnore.get(d.sessionId) !== (d.pid ?? Number(f.slice(0, -5)))) return true;
    } catch {}
  }
  return false;
}

function executableFile(file) {
  try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); }
  catch { return false; }
}
async function binOptions(name, searchPath) {
  // 用合并后的 PATH 查外部命令。-f 跳过用户启动文件，避免再次覆盖 PATH。
  const env = searchPath ? { ...process.env, PATH: searchPath } : undefined;
  const r = await run('/bin/zsh', ['-fc', 'whence -p -- "$1"', 'cc-board', name], { input: '', env });
  const dirs = SANDBOX ? process.env.CCBOARD_BIN_FALLBACKS : undefined;   // 换兜底清单只在试验场认（线上设成空串会关掉全部兜底）
  const candidates = dirs === undefined ? fallbacks(name, HOME) : dirs.split(':').filter(Boolean).map(dir => path.join(dir, name));
  return { name, lookup: r.ok ? parseShellPath(r.out) : null, exists: executableFile, candidates };
}
function recordBin({ name, lookup, candidates }, bin) {
  const prefix = `${name} ${new Date().toISOString()}`;
  if (!bin) {
    const tried = [lookup || 'PATH', ...candidates].join('、');
    console.log(name === 'claude' ? `${prefix} 找不到 claude（试过：${tried}）` : `bin ${new Date().toISOString()} ${name} 没找到（试过：${tried}）`);
    return null;
  }
  // 登录 shell 没给出这个目录时，同一目录里的工具也要能在新会话中调用。
  TMUX_ENV.PATH = mergePath(TMUX_ENV.PATH, path.dirname(bin.path));
  console.log(`bin ${new Date().toISOString()} ${name} ${bin.path}（${bin.how}）`);   // 单独一行：droid / agy 原来那行（droid … bin <路径>、agy … bin <路径> models N）格式不变，测试和看守按它认
  return bin.path;
}

// 12/16 第四次复审后：撤掉第 2、3 轮的查找序号，回到旧版的写法，只加两条：
// 缓存里只放查到的绝对路径，每次用之前确认它还能执行，不能执行就当没缓存、重新查（更新时旧程序先挪走）；
// 没找到、退回裸 claude 的那次不写缓存，下一次照样重新查。已知风险（首审第 8 条）：两次重开并发时谁后查完谁写缓存，较早开始的旧结果可能盖掉新结果
let claudeBin = null;
async function findClaude({ refresh = false, searchPath } = {}) {
  if (claudeBin && !refresh && executableFile(claudeBin)) return claudeBin;
  const opts = await binOptions('claude', searchPath);
  const bin = recordBin(opts, pickBin('claude', opts));
  if (bin) claudeBin = bin;
  return bin || 'claude';
}
// 脚本在、config 里也开着，Gemini 模型才出现在下拉里、才能开
const geminiOn = () => !!CONFIG.gemini && fs.existsSync(CONFIG.gemini);
// 起一个 Gemini 窗口的命令行（argv，不过 shell）：env 设模型和 PATH，再 bash 跑外壳脚本，rest 是交给 claude 的其余参数（提示词、--resume <sid>）。
// PATH 加上 claude 所在的文件夹：脚本最后 exec "$(command -v claude)"，tmux 里的 PATH 不一定有它（总控台是从 App 起的，服务的 PATH 很短）
function geminiArgv(model, claude, rest) {
  const bin = path.isAbsolute(claude) ? path.dirname(claude) + ':' : '';
  return ['/usr/bin/env', 'GEMINI_MODEL=' + model, 'PATH=' + bin + (process.env.PATH || '/usr/bin:/bin'), '/bin/bash', CONFIG.gemini, ...rest];
}
const GONE_GEM_MSG = 'Gemini 会话一开就退了（claude 可能正在更新，或 claude-gemini 没起来：看 claude-gemini 转接层的日志），重开一次也没起来，过一会儿再试';
// 新开的会话一开就退了：多半是 claude 那一刻正被自动更新换掉（不止一次撞上过）。等 RESPAWN_MS 让更新写完，
// 重开绕过缓存，等登录 PATH 和命令查找都结束才换掉旧值，其他调用在这期间仍能读缓存。
// 不用原来的名字：那台 tmux 的看护在它退出后会 rm -f 那个套接字路径，同名新服务器的套接字可能被它删掉
async function refindClaude(name) {
  console.log(`launch ${new Date().toISOString()} ${name} 一开就退了，${RESPAWN_MS} ms 后重新找 claude、换个名字再开一次`);
  await sleep(RESPAWN_MS);
  let searchPath;
  if (!(SANDBOX && process.env.CCBOARD_LOGIN_PATH === '0')) {
    const r = await runBounded('/bin/zsh', ['-ilc', `print -r -- "${PATH_MARK}$PATH"`], { deadline: 5000 });
    const extra = r.ok && parseMarkedPath(r.out);
    if (extra) searchPath = refindPath(process.env.PATH, extra, SANDBOX);
    else {
      const why = r.ok ? `输出里没有 ${PATH_MARK}` : r.timedOut ? '5 秒超时' : 'zsh 执行失败';
      console.log(`path ${new Date().toISOString()} 重开前没问出 PATH（${why}），用服务原有的 PATH 重新找 claude`);
    }
  }
  return findClaude({ refresh: true, searchPath });
}
// --name 认不认（11/24 返修 S2）：--name 不是硬依赖。第一次要用时跑一次 `<claude> --help`（实测 0.2 秒，最多等 5 秒），看帮助里有没有 --name；按 claude 的路径缓存，
// 自动更新换了位置（claudeBin 变了）就重问一次。没有 --name → 不传，走原来的老路（新开只带任务原文，接回只带 --resume <sid>），名字照旧由 Claude Code 自己起。
// 问不出来（退出码不是 0、超时）：这一次不传、不缓存，下一次再问。一开就退的那次重开（refindClaude）不重问：名字和第一次一样，
// --name X --resume <sid> 在 2.1.331 上实测过能接回（11/24 M1），重开再拿掉它只会把重名悄悄带回来，还盖住真的毛病。
let nameFlag = { bin: null, has: false };
async function claudeHasName() {
  const bin = await findClaude();
  if (nameFlag.bin === bin) return nameFlag.has;
  const r = await run(bin, ['--help'], { timeout: 5000 });
  const has = r.ok && /(^|[\s,])--name\b/m.test(r.out);
  if (r.ok) nameFlag = { bin, has };
  console.log(`name ${new Date().toISOString()} ${bin} --help ${r.ok ? (has ? '有 --name' : '没有 --name，不传') : '问不出来，这次不传'}`);
  return has;
}

const BORDER = /^[\s─━═│┃╭╮╰╯┌┐└┘▔▁╌]+$/;   // ╌：2.1.332 权限框里命令块上下的虚线
// 选择框底下的提示行：老的写「Enter to confirm / select」；2.1.332 的权限框只写「Esc to cancel · Tab to amend · …」（12/5 真屏 test/perm-real-subagent-bash-20261205.txt）。
// Esc 那种只认行首、后面跟「·」或到行尾：用量上限的「Continuing shortly · Esc to cancel」、正文里的「Esc to cancel.」都不算
// 2.1.354 又换了写法（12/22 真屏 test/perm-real-354-20261222.txt）：「tab to amend · ctrl+x r to report unwanted prompt · esc to cancel」，Esc 挪到最后，窄窗口里会折行。
// 所以再认两种：行首就是「tab to amend ·」；整行都是「某键 to 做什么 ·」、最后是 esc to cancel（「Continuing shortly · Esc to cancel」没有 to，照旧不算）
// 按「·」拆开一段一段看，不写成一条大正则：一行里 to 多了会来回试，288 个字就卡主线程 300 毫秒（12/22 Codex 审出来的）
function dialogHint(l) {
  if (/enter\s+(to\s+)?(confirm|select)|^\s*tab to amend\s*·/i.test(l)) return true;
  if (!/esc to cancel/i.test(l)) return false;
  const seg = l.split('·').map((x) => x.trim()), e = seg.findIndex((x) => /^esc to cancel$/i.test(x));
  return e >= 0 && seg.slice(0, e).every((x) => { const w = x.split(/\s+/), t = w.findIndex((y) => y.toLowerCase() === 'to'); return t >= 1 && t <= 4 && w.length > t + 1; });
}
// 权限框点一下就会真跑一条命令，多两道。怎么认：框里有 tab to amend / Do you want to / 倒数那句之一（窄窗口里提示行会折行，不能只看那一行）；Codex 的「Press enter to confirm」不算
//   PERM_TOP：框的上沿是顶格的一整条 ─（命令里的字都缩进一格，不会混）。看不见上沿 = 命令没显示全，不给按钮，去终端看全了再定；看得见就把整个框都放进 question，不只截 10 行
//   PERM_LEFT：2 分钟没人点它自己拒绝的倒数。秒数不进 question（要拿它核是不是同一个框）；只剩 3 秒以内就不按了，回车会落到框没了以后的输入框里
const PERM_SIGN = /tab\s+to\s+amend|(?:^|\n)\s*do\s+you\s+want\s+to|automatically\s+block\s+this\s+request/i, PERM_TOP = /^─{20,}$/;
// 真的倒数独占一段、下面紧跟着「Do you want to」；命令里自己写着同样的字，不满足这一条，不动它
const PERM_LEFT = /automatically\s+block\s+this\s+request\s+in\s+(\d+):(\d\d)(?=,\s+to\s+avoid\s+holding\s+up\s+an\s+unattended\s+session\s*\n\s*Do\s+you\s+want\s+to)/;
const dropTimer = (x) => x.replace(new RegExp(PERM_LEFT, 'g'), (m) => m.replace(/\s+in\s+\d+:\d\d$/, ''));
// 核对用：一个字、一个空格、一处换行都不放过（echo "a b" 和 echo "a  b" 不是一条命令）。窗口宽窄变了会重新折行，那就对不上，等卡片换成新的再点一次，不猜。
// 只有倒数那一段不算：框上按过任何一个键它就取消倒数、整段消失（12/22 真屏 test/perm-real-354-{fresh,down}-*.txt），点 No 要先按一下「下」
const PERM_TIMER = /(?:^|\n)\s*⚠\s+Claude\s+Code\s+will\s+automatically\s+block\s+this\s+request(?:\s+in\s+\d+:\d\d)?,\s+to\s+avoid\s+holding\s+up\s+an\s+unattended\s+session(?=\n\s*Do\s+you\s+want\s+to)/;
const dialogKey = (q) => String(q || '').replace(PERM_TIMER, '').replace(/\n\s*(?=Do\s+you\s+want\s+to[^\n]*(?:\n[^\n]+)*$)/i, '\n');   // 倒数那段消失，最后一句前面的空行数会变，只有这一处空行不算（问句自己可能折成几行）
// any：只问「屏幕上有没有框」（往窗口里打字、转发之前核）。认得出但不敢给按钮的（命令没显示全、计划批准）也要算有：当成没有，粘进去的那一下回车就替他批准了
function parseDialog(text, any) {
  const lines = String(text || '').split('\n').map((l) => l.replace(/\s+$/, ''));
  if (any === true) {
    const k = lines.findLastIndex((l) => /^\s*[❯›]/.test(l)), e = k < 0 || (k > 0 && /^─{20,}/.test(lines[k - 1])) ? -1 : lines.findIndex((l, i) => i > k && /\besc to cancel\b/i.test(l));
    if (e > 0 && !lines.slice(k, e).some((l) => PERM_TOP.test(l)) && lines.slice(e + 1).filter((l) => l.trim()).length <= 2) return { question: '', options: [], cursor: 0 };   // 真框是屏幕的最后一块；对话里引用的框下面还有输入框，不算
  }
  let hint = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (dialogHint(lines[i])) { hint = i; break; }
  if (hint < 0) return null;
  const below = lines.slice(hint + 1).filter((l) => l.trim());
  if (below.some((l) => /^\s*[❯›]/.test(l))) return null;   // 下面还有光标：这是对话里引用的框，真正在等的是下面那个（认不出的计划批准框、或者输入框）
  let ci = -1;
  for (let i = hint - 1; i >= Math.max(0, hint - 14); i--) if (/[❯›]/.test(lines[i])) { ci = i; break; }   // ❯ 是 Claude Code 的光标，› 是 Codex 的
  if (ci < 0) return null;
  const strip = (l) => l.replace(/[❯›]/, ' ');
  const col = (l) => { const t = strip(l); return t.length - t.trimStart().length; };
  const c = col(lines[ci]);
  let a = ci, b = ci;
  while (a > 0 && lines[a - 1].trim() && col(lines[a - 1]) === c) a--;
  while (b + 1 < hint && lines[b + 1].trim() && col(lines[b + 1]) === c) b++;
  const options = [];
  for (let i = a; i <= b; i++) options.push(strip(lines[i]).trim());
  if (options.length < 2 || options.length > 8) return null;
  const enterHint = /enter\s+(to\s+)?(confirm|select)/i.test(lines[hint]);
  if (!enterHint && lines.slice(ci + 1).some((l) => /\bto (navigate|toggle|submit)\s*(·|$)/i.test(l))) return null;   // 提问框（窄窗口里折了行，那行可能和选项对齐、被当成一个选项）：归 parseAskScreen 管，不许漏到「挪光标 + 回车」
  let from = a - 1; while (from >= 0 && !/^[─▔]{20,}$/.test(lines[from])) from--;
  if (from < 0) from = Math.max(0, a - 10);                 // 只看这个框自己（从最近一条顶格的上沿起），上文里的话不算：额度上限框的「What do you want to do?」、对话里提到的都不是权限框
  const perm = !/press\s+enter/i.test(lines[hint]) && !/^▔/.test(lines[from]) && PERM_SIGN.test(lines.slice(from).join('\n'));   // Claude 老版的「Enter to confirm」也算；「Press enter to confirm」是 Codex 的，它的框上面有走着的秒数，不核；权限框的上沿是 ─，▔ 的是菜单、额度上限框
  if (perm && below.length > 2) return null;                // 真框是屏幕的最后一块
  if (!enterHint && !perm) return null;                    // 不是「enter to …」、又认不出是权限框（计划批准、折了行的提问框）：不给一点就按的按钮，去终端看全了再定
  let top = Math.max(0, a - 10);
  if (perm) { top = a - 1; while (top >= 0 && !PERM_TOP.test(lines[top])) top--; if (top < 0) return any === true ? { question: '', options, cursor: ci - a } : null; }
  const body = lines.slice(top, a).filter((l) => (perm ? !l || /^\s/.test(l) || !BORDER.test(l) : l.trim() && !BORDER.test(l)));   // 权限框里的空行、命令自己写的横线都留着（少一个空行就可能是另一条命令），只去掉顶格的框线
  const question = perm ? dropTimer(body.map((l) => l.replace(/^ /, '')).join('\n') + '\n').replace(/^\n+/, '').trimEnd() : body.map((l) => l.trim()).join('\n');   // 权限框只去掉框自己缩进的那一格：命令里的空格都留着
  const d = { question, options, cursor: ci - a, ...(perm ? { perm: true } : {}) }, left = perm && body.join('\n').match(PERM_LEFT);
  if (left) Object.defineProperty(d, 'left', { value: Number(left[1]) * 60 + Number(left[2]) });   // 只取这个框里的倒数；不可枚举：不跟着发到卡片上，不然每秒重画
  return d;
}
// Droid 的选择框：光标是行首的「>」，选项写成「N. 文字」（parseDialog 只认 ❯ / ›），框线「│」在行首。先照 Claude / Codex 的认，认不出再按这个认
const DROID_OPT = /^\s*(>)?\s*(\d+)\.\s+(\S.*)$/;
function parseDroidDialog(text) {
  const d = parseDialog(text); if (d) return d;
  const lines = String(text || '').split('\n').map((l) => l.replace(/^(\s*)[│┃]/, '$1 ').replace(/[\s│┃]+$/, ''));
  let hint = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/enter\s+(to\s+)?(confirm|select)/i.test(lines[i])) { hint = i; break; }
  if (hint < 0) return null;
  let ci = -1;
  for (let i = hint - 1; i >= Math.max(0, hint - 14); i--) { const m = lines[i].match(DROID_OPT); if (m && m[1]) { ci = i; break; } }
  if (ci < 0) return null;
  let a = ci, b = ci;
  while (a > 0 && DROID_OPT.test(lines[a - 1])) a--;
  while (b + 1 < hint && DROID_OPT.test(lines[b + 1])) b++;
  const options = [];
  for (let i = a; i <= b; i++) options.push(lines[i].match(DROID_OPT)[3].trim());
  if (options.length < 2 || options.length > 8) return null;
  const question = lines.slice(Math.max(0, a - 10), a).filter((l) => l.trim() && !BORDER.test(l)).map((l) => l.trim()).join('\n');
  return { question, options, cursor: ci - a };
}
// dq：点的人看到的那个框的原文（dialog.question）。权限框的选项永远是 Yes / No，只核选项的字，会把晚到的一下 Yes 批给后来弹出的另一条命令（12/22 总管问出来的）
async function answerDialog(name, idx, text, parse = parseDialog, guard = false, dq, noDq = '') {   // guard：askSession(name)，由 answerRoute 给；noDq：没带原文时回的话
  if (dq !== undefined && dq.length > 20000) return { ok: false, error: '选择框的内容变了，再看一眼再选', why: 'changed' };   // 一屏到不了这么长；核对的正则遇到几万个换行会卡住主线程
  // 同一个窗口正在处理一次点选：第二下不排队。排着的那一下会在屏幕还没重画时照旧框再按一次回车，批掉紧跟着弹出、谁都没看过的下一条命令（12/23 小车审稿审出来的）
  if (askBusy.has(name)) return { ok: false, error: ASK_WHY.busy, why: 'busy' };   // dialog
  askBusy.add(name);   // dialog
  try {
    return await paneLock(name, async () => {   // dialog
    const md = await paneModeWhy(name); if (md) return md;   // dialog
  let was = -1, waits = 0;                                  // was：上一次按方向键之前光标在哪
  for (let i = 0; i < 60; i++) {
    const cap = await tmuxFor(name, ['capture-pane', '-p', '-t', name]);
    if (!cap.ok) return { ok: false, error: '这个会话已经不在了' };
    if (guard && parseAskScreen(cap.out)) return { ok: false, error: ASK_WHY.changed, why: 'changed' };   // 排队等锁这会儿屏幕换成了 AskUserQuestion：老路径不核问题，不按（12/1 第二次复审 B）
    const d = parse(cap.out);
    if (!d) return { ok: false, error: '屏幕上已经没有选择框了（也许刚在终端里选过），刷新看看', why: 'gone' };   // why：手机据它显示本地化的话（和 answerAsk 一套码）
    if (d.options[idx] !== text) return { ok: false, error: '选择框的内容变了，再看一眼再选', why: 'changed' };
    // 只核权限框：Codex / Droid / Antigravity 的框上面带着会走的秒数，一核就永远对不上，照老样子
    // 权限框的核对都在锁里、用按键前这一次读到的屏幕：锁外先看一眼不算数，等锁的时候框会换（12/22 Codex 审出来的）
    if (d.perm && dq === undefined) return { ok: false, error: noDq || '这个页面是旧的，刷新一下再选', why: 'changed' };   // 没带「看到的是哪个框」，就不知道他点的是哪一条命令
    if (d.perm && dialogKey(d.question) !== dialogKey(dq)) return { ok: false, error: '已经换成另一个选择框了，看清楚这一个再选', why: 'changed' };
    const st = d.perm && askStuck.get(name);
    if (st && st.key === dialogKey(d.question) && Date.now() < st.until) return { ok: false, error: ASK_WHY.stuck, why: 'stuck' };   // 上一下的回车已经发出去、终端还没反应：再按会落到紧跟着弹出的下一个框上
    const p = d.perm && permSeen.get(name);
    if (p && p.key === dialogKey(d.question) && p.swapped && Date.now() - p.since < 1500) return { ok: false, error: '刚换上另一个选择框，看清楚这一个再点一次', why: 'changed' };   // 手指正往下按、卡片刚好换掉
    if (!d.perm && dq !== undefined && claudePane(name) && PERM_SIGN.test(dq) && dialogKey(dq) !== dialogKey(d.question)) return { ok: false, error: '已经换成另一个选择框了，看清楚这一个再选', why: 'changed' };   // 看着权限框点的，屏幕上已经是别的框
    if (d.left !== undefined && d.left <= 3) return { ok: false, error: '这个框马上要自动拒绝了，来不及按', why: 'gone' };
    if (d.cursor === idx) {
      const hold = () => { if (d.perm) askStuck.set(name, { key: dialogKey(d.question), until: Date.now() + 15000 }); };
      const r = await tmuxFor(name, ['send-keys', '-t', name, 'Enter']);
      if (!r.ok) { hold(); return { ok: false, error: r.err }; }   // 报失败不等于没发出去（超时那种多半已经发了）
      let blind = 0;
      for (let k = 0; k < 20; k++) {                     // 等这个框没了或换成别的才放锁，最多读 20 次屏（平时约 3 秒，机器忙时更久）：不等的话，紧跟着进来的一下读到的还是旧框
        await sleep(150);
        const c = await tmuxFor(name, ['capture-pane', '-p', '-t', name]);
        if (!c.ok) { if (++blind > 2) break; continue; }   // 读不到不等于框没了；累计 3 次读不到就收手，不占着锁
        const n = parse(c.out);
        if (!n || dialogKey(n.question) !== dialogKey(d.question)) return { ok: true };
      }
      hold();
      return d.perm ? { ok: false, error: ASK_WHY.stuck, why: 'stuck' } : { ok: true };   // 别的框（信任文件夹、Codex / Droid）照老样子：键发出去就算按上
    }
    // 一次只按一下，看见光标动了才按下一下：终端慢的时候补按，光标会绕回去，点 No 落到 Yes（12/22 真终端：在第一项按「上」会跳到最后一项）
    if (d.cursor === was) { if (++waits > 12) break; await sleep(150); continue; }
    was = d.cursor; waits = 0;
    await tmuxFor(name, ['send-keys', '-t', name, d.cursor < idx ? 'Down' : 'Up']);
    await sleep(250);
  }
  return { ok: false, error: '光标没挪到那一项，请点「终端」手动选' };
    });
  } finally { askBusy.delete(name); }   // dialog
}
// AskUserQuestion 的选择框：手机点一项，按那一项的数字键（实测 2.1.332 按 2 一步就选中第 2 项，不用挪光标）。
// 按之前拿屏幕核一遍：此刻第 idx+1 行正好是手机点的那一项才按（askPick）；按完等选择框消失才算选上。
// 只管单问题、单选：手机据 ask.questions 的长度和 multi 决定给不给按钮，多问题和多选去终端里答。
const ASK_WHY = {
  gone: '屏幕上已经没有选择框了（也许刚在终端里选过），刷新看看', changed: '选择框的内容变了，再看一眼再选',
  range: '这一项要到终端里选（手机只能选前 9 项）', own: '这一项要到终端里选',
  several: '这是一次问了好几个问题的表单，要到终端里答', multi: '这题可以多选，要到终端里选',
  busy: '上一次点选还没处理完，等一下', stuck: '按了键，选择框还在，请到终端里看一眼',
  mode: '那个终端正往上翻着看（复制模式），按键会被吃掉：到终端里按 q 退出再选',
};
// 按键之前（在 paneLock 里）核窗格是不是在复制模式：那时数字会当成重复次数、回车拿去复制，选择框收不到（12/1 第二次审查 3；和 sendTo 转发那条同一个 list-panes 查法）。读不出也不按
async function paneModeWhy(name) {
  const pg = await tmuxFor(name, ['list-panes', '-s', '-t', name, '-F', 'P #{pane_in_mode}']);
  if (!pg.ok) return { ok: false, error: '这个会话已经不在了', why: 'gone' };
  const rows = pg.out.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!rows.length || rows.some((l) => l !== 'P 0')) return { ok: false, error: ASK_WHY.mode, why: 'mode' };
  return null;
}
const askBusy = new Set();                              // 正在按键的会话名：同一个会话同一时刻只处理一次点选（手机和 Mac 同时点、连点两下，第二个数字会落进输入框）
const askStuck = new Map();                             // 权限框和选择题：按过键、框一直没动的会话名 → { 哪个框, 到什么时候才许再按 }。卡得比这还久仍有缝，只能更窄
async function answerAsk(name, idx, text, q) {
  if (askBusy.has(name)) return { ok: false, error: ASK_WHY.busy, why: 'busy' };
  askBusy.add(name);
  try {
    return await paneLock(name, async () => {   // ask
    const md = await paneModeWhy(name); if (md) return md;   // ask
    const cap = await tmuxFor(name, ['capture-pane', '-p', '-t', name]);
    if (!cap.ok) return { ok: false, error: '这个会话已经不在了', why: 'gone' };
    const p = askPick(cap.out, idx, text, q);
    if (!p.ok) return { ok: false, error: ASK_WHY[p.why] || ASK_WHY.changed, why: p.why };   // why 是稳定的码，手机据它显示本地化的话；error 是给 Mac 界面看的中文
    const key = askBoxKey(parseAskScreen(cap.out)), st = askStuck.get(name);
    if (st && askBoxSame(st.key, key) && Date.now() < st.until) return { ok: false, error: ASK_WHY.stuck, why: 'stuck' };   // 上一下的数字已经发出去、终端还没反应：再按会落到下一题上（12/23，和权限框同一个洞）
    const seen = askSeen.get(name);
    if (seen && seen.swapped && Date.now() - seen.since < 1500) return { ok: false, error: '刚换上另一道题，看清楚这一道再点一次', why: 'changed' };   // 手指正往下按、卡片刚好换掉（和权限框同一个数）
    const hold = () => askStuck.set(name, { key, until: Date.now() + 15000 });
    const r = await tmuxFor(name, ['send-keys', '-t', name, p.key]);
    if (!r.ok) { hold(); return { ok: false, error: r.err }; }   // 报失败不等于没发出去
    let blind = 0;
    for (let i = 0; i < 10; i++) {                       // 选上了选择框就没了、或换成下一题：最多等 3 秒再看一眼
      await sleep(300);
      const c = await tmuxFor(name, ['capture-pane', '-p', '-t', name]);
      if (!c.ok) { if (++blind > 2) { hold(); return { ok: false, error: '这个会话已经不在了', why: 'gone' }; } continue; }   // 一次读不到不等于窗口没了；累计 3 次才收手
      const n = parseAskScreen(c.out);
      if (!n || !askBoxSame(askBoxKey(n), key)) return { ok: true };
    }
    hold();
    return { ok: false, error: ASK_WHY.stuck, why: 'stuck' };
    });
  } finally { askBusy.delete(name); }
}
// /api/answer 分路（12/1 从 handle 里挪出来，好单独测）
// 屏幕上是 AskUserQuestion 的框（parseAskScreen 读得出）就一律走核对问题的 answerAsk，没带 q 的它会拒（changed）：
// 以前「字正好对上 parseDialog 读出的那一项」就走老路径，而 parseDialog 会把相邻两项没说明的 AskUserQuestion 读成半张框，老路径不核问题（12/1 第二次审查 2）。
// 带了 q 的也只走 answerAsk。其余（权限框、信任框、Codex / Droid）照老路径。
async function answerRoute(name, body, rem) {   // rem：从配过对的手机来的（带 dev）
  const idx = Number(body.option), text = String(body.text || ''), parse = Object.hasOwn(droids, name) ? parseDroidDialog : parseDialog;
  const cap = await tmuxFor(name, ['capture-pane', '-p', '-t', name]);
  const guard = askSession(name);
  const ask = body.q !== undefined || (guard && cap.ok && !!parseAskScreen(cap.out));
  if (ask) return answerAsk(name, idx, text, String(body.q || ''));
  // 老版手机 App 不带 dq：手机此刻手里有哪个框，说明不了路上那一下是冲着哪个框点的，所以权限框一律不收（12/22 定的窄版），等 App 带上 dq 再放开
  return answerDialog(name, idx, text, parse, guard, body.dq === undefined ? undefined : String(body.dq), rem && rem.dev ? '手机 App 还不能点这种权限框，请到电脑上的总控台点' : '');
}
// 每个窗口最近发到卡片上的权限框：{ key, since, swapped }。只在换成另一条命令时动；框没了也留着（好知道下一个是换上来的），一小时没动的清掉
const permSeen = new Map();
function notePerm(name, dialog, now = Date.now()) {
  if (!dialog || !dialog.perm) return;
  for (const [k, v] of permSeen) if (now - v.at > 3600e3) permSeen.delete(k);
  const p = permSeen.get(name), key = dialogKey(dialog.question);
  if (p && p.key === key) { p.at = now; return; }
  permSeen.set(name, { key, since: now, at: now, swapped: !!p });
}
// 每个窗口最近画到卡片上的单选题，规矩和 permSeen 一样：换成另一道才动。题目按去掉标点空白的字比，记录后来补写同一道不算换
const askSeen = new Map();
function noteAsk(s, now = Date.now()) {
  const q = s.status === 'waiting' && !s.dialog && s.ask && s.ask.kind === 'ask' && s.ask.questions.length === 1 ? s.ask.questions[0] : null;
  if (!q) return;
  for (const [k, v] of askSeen) if (now - v.at > 3600e3) askSeen.delete(k);
  const p = askSeen.get(s.tmux), key = askBoxKey({ question: q.q, options: q.options.map((label) => ({ label: String(label) })) });
  if (p && p.key === key) { p.at = now; return; }
  askSeen.set(s.tmux, { key, since: now, at: now, swapped: !!p });
}
// 这个窗口的屏幕要不要按 AskUserQuestion 认（分路、answerDialog 锁里、refreshWaitScreens、pendingLaunches 共用，12/1 第二次复审 A / C）：
// 只认 Claude 的窗口（Codex / Droid / Antigravity 的选择框照老路径），而且它此刻挂着的不是计划批准（ExitPlanMode）。
// 12/1 在 Claude Code 2.1.332 上抓的计划批准真屏（test/ask-real-plan-20261201.txt）没有「Enter to …」提示行，两个解析器都读不出；这道门防的是以后版本加上提示行。
function claudePane(name) {
  if (Object.hasOwn(droids, name) || Object.hasOwn(agys, name) || Object.hasOwn(agents, name)) return false;
  const s = sessions.find((x) => x.tmux === name);
  return !(s && s.provider && s.provider !== 'claude');
}
function askSession(name) {
  const s = sessions.find((x) => x.tmux === name);
  return claudePane(name) && !(s && s.ask && s.ask.kind === 'plan');
}
function askScreenOn(name, out) { return askSession(name) && !!parseAskScreen(out); }
const waitScreens = new Map();   // tmux 会话名 → 弹框时屏幕上的字
async function refreshWaitScreens() {
  const names = new Set();
  for (const s of sessions) {
    if (s.channel !== 'tmux' || (s.status !== 'waiting' && s.provider !== 'codex' && s.provider !== 'droid' && s.provider !== 'antigravity')) continue;   // Codex / Droid / Antigravity 的选择框不进记录，只能看屏幕
    const cap = await tmuxFor(s.tmux, ['capture-pane', '-p', '-t', s.tmux]);
    if (!cap.ok) continue;
    cap.out = dropTimer(cap.out);   // 2.1.354 的权限框每秒倒数（2 分钟没人点就自动拒）：秒数抹掉，不然卡片跟着每 4 秒重画，正要点的按钮会被换掉
    // AskUserQuestion 的框 parseDialog 可能只读出半张（相邻两项没有说明行时，光标那几行同列），按钮会走不核对问题的老路径（12/1 审查 1）：认得出是它，就不给 dialog，界面用 ask 的按钮
    const dialog = s.provider === 'droid' ? parseDroidDialog(cap.out) : askScreenOn(s.tmux, cap.out) ? null : parseDialog(cap.out);   // 和 answerRoute 同一个判法：s.ask 还没跟上（null）的那一拍也不画半张框（12/1 第二次复审 C）
    if ((s.provider === 'codex' || s.provider === 'droid' || (s.provider === 'antigravity' && s.status !== 'waiting')) && !dialog) continue;   // agy 的 tap 报了「等你点允许」：认不出选择框也留屏幕
    notePerm(s.tmux, dialog);
    names.add(s.tmux);
    waitScreens.set(s.tmux, { screen: screenLines(cap.out, 14), dialog });
  }
  for (const k of [...waitScreens.keys()]) if (!names.has(k)) waitScreens.delete(k);
}
// 选择题弹着、记录里还没有题目：从屏幕上读（12/23，为什么见 suggest.mjs 的 askOnScreen）。只补选择题，权限框不走这里。
// at = 这个框弹出来的时刻（登记里的 statusAt），换了一次「等你选」就作废，不会把上一题的按钮画到下一题上。shown = 卡片已经照屏幕画过
const waitAsks = new Map();      // tmux 会话名 → { sid, at, ask: { q, options }, shown }
async function refreshWaitAsks() {
  const names = new Set();
  for (const s of sessions) {
    if (s.channel !== 'tmux' || s.status !== 'waiting' || s.provider !== 'claude' || !askSession(s.tmux)) continue;
    const at = s.statusAt, read = async () => { const c = await tmuxFor(s.tmux, ['capture-pane', '-p', '-t', s.tmux]); return c.ok ? askOnScreen(c.out) : null; };
    const same = (a, b) => !!a && !!b && a.q === b.q && a.options.join('\n') === b.options.join('\n');
    const old = waitAsks.get(s.tmux), was = old && old.sid === s.sid && old.at === at ? old : null;
    const ask = await read(); if (!ask) continue;
    if (!was || !same(was.ask, ask)) { await sleep(150); if (!same(ask, await read())) continue; }   // 新读到的题隔一会儿再读一遍：正画到一半的屏幕不算数
    names.add(s.tmux); waitAsks.set(s.tmux, was && same(was.ask, ask) ? was : { sid: s.sid, at, ask, shown: false });
  }
  for (const k of [...waitAsks.keys()]) if (!names.has(k)) waitAsks.delete(k);
}
// 记录里有题目就用记录里的；没有才用屏幕上的。已经照屏幕画出去的，记录后来补上同一道题也不换字：正要点的按钮不能在手指底下变
function screenAsk(s) {
  const w = waitAsks.get(s.tmux);
  if (!w || s.provider !== 'claude' || s.status !== 'waiting' || w.sid !== s.sid || w.at !== s.statusAt || s.dialog) return;
  if (s.ask && !(w.shown && askSame(w.ask, s.ask))) return;
  w.shown = true; s.ask = { kind: 'ask', questions: [{ q: w.ask.q, options: w.ask.options, multi: false }] };
}
// ───────────── 输入框上的「预判」：灰字建议 + 下一步 1/2/3 ─────────────
// Khalil 11/13 16:10：原生 Claude Code 的输入框里有灰字（Tab 收下），next-steps 插件在输入框上方给「1 / 2 / 3」，总控台卡片的输入框也要有。
// 两样都只画在终端屏幕上、不写进对话记录（拿真实记录 grep 过），所以只能读屏幕，由 suggest.mjs 解析。读屏只读，不碰会话的输入框，不调模型。
// 只看 tmux 里的 Claude 会话、状态是 idle 或 shell、已经交付过一轮的：忙着的没有预判；没交付过的新会话输入框里的 Try "…" 也是暗色字。
const SUGGEST_MS = Number(process.env.CCBOARD_SUGGEST_MS || 2500);
const SUGGEST_STATUS = new Set(['idle', 'shell']);    // shell = 放到后台的命令还在跑，终端里照样能回话、照样显示建议
const suggests = new Map();   // tmux 会话名 → { ghost, options: [{ n, label }] }
async function refreshSuggest() {
  const names = new Set();
  for (const s of sessions) {
    if (s.channel !== 'tmux' || s.provider !== 'claude' || !SUGGEST_STATUS.has(s.status) || s.ask || !s.resultAt) continue;
    const cap = await tmuxFor(s.tmux, ['capture-pane', '-p', '-e', '-t', s.tmux]);
    const g = cap.ok ? parseSuggest(cap.out) : null;
    if (g) { suggests.set(s.tmux, g); names.add(s.tmux); }
  }
  for (const k of [...suggests.keys()]) if (!names.has(k)) suggests.delete(k);
}
const withSuggest = (s) => (SUGGEST_STATUS.has(s.status) && s.tmux && suggests.has(s.tmux) ? { ...s, suggest: suggests.get(s.tmux) } : s);   // 刚转忙的那一两秒不再带

// ───────────── 自动续跑（11/16 khalil-97）─────────────
// Khalil 11/16 11:09：「它这个 Tab 的决策就挺好的，那你为什么还要让我去点这个 Tab？你不能让它直接自己实现继续跑吗？……
// 总管们应该持续帮我继续跟进，而不是让我主动去催你们」。
// 一个总控台 tmux 里的 Claude 窗口交付完（无需处理），输入框里有灰字建议：
//   1. 够不够格：autopilot.mjs 的 autoBlock（歇着、没停住、交付是无需处理、不是总管和值班、交付在 2 小时内、他没取消、没连着自动发满几轮）和 quotaHold（这个号的额度）
//   2. 灰字稳住 AUTO_SETTLE_MS：next-steps 插件出建议要一会儿，别拿半截的去问
//   3. 第一道闸 hardStop() 按字面拦（对外、花钱、提审、删除、终端命令、替他下结论或放行）；过了再问小模型（askAuto，一次只问一个，每次交付 + 每句建议只问一次）
//   4. go → 卡片上倒数 AUTO_DELAY_MS，他可以取消或马上发；到点再读一遍屏幕，灰字没变才经 sendTo 发出去。发的是固定的 autoMessage()（AUTO_MARK 开头），不是灰字
//      yours（不论哪道闸说的）→ 不发，这一次交付在墙上改成待跟进（applyAuto）；wait / 判不出来 → 不发，卡片上一行灰字写为什么
// 全局 AUTO_GAP_MS 内最多自动发一次：上线那一刻十几个窗口一起醒，额度和机器都扛不住。手点「现在发」不受它限。
// 只存内存；服务重启后清空，交付还在 2 小时内的会重新问一遍。试验场里不调真的 claude：没给 CCBOARD_AUTO_JUDGE 就当没打开。
// 开关不用重启（11/17 修法 c）：config.json 里 autoContinue 这一个键最多每 AUTO_CFG_MS 重读一次（autoConf），删掉这个键 10 秒内就停，在倒数的一起撤掉。
// 11/16 23:42 上线后夜里要关，只能删键 + 用脚本代点「不发了」，再重启一次服务。
const AUTO_CFG_MS = Number(process.env.CCBOARD_AUTO_CFG_MS) || 10000;
const AUTO_DELAY_MS = Number(process.env.CCBOARD_AUTO_DELAY_MS) || 30000;
const AUTO_SETTLE_MS = Number(process.env.CCBOARD_AUTO_SETTLE_MS) || 5000;
const AUTO_GAP_MS = Number(process.env.CCBOARD_AUTO_GAP_MS) || 60000;
const AUTO_FRESH_MS = Number(process.env.CCBOARD_AUTO_FRESH_MS) || 2 * 3600000;
let autoCfg = { at: Date.now(), v: CONFIG.auto };
const autoDesc = (a) => (a.on ? `on(周<${a.weekMax}% 5h<${a.fiveMax}% 连续≤${a.maxRun})` : 'off');
function autoConf() {            // 现在的 autoContinue。读不了、不是对象、这个键写错 → 关（保护性的判断落到停）；启动时整份 config 没用上 → 一直关
  if (Date.now() - autoCfg.at < AUTO_CFG_MS) return autoCfg.v;
  let v = parseAutoConfig(), why = '';
  if (CONFIG_OK) try {
    const c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (!c || typeof c !== 'object' || Array.isArray(c)) throw new Error('不是一个 JSON 对象');
    v = parseAutoConfig(c.autoContinue);
    if (!v.on) why = 'autoContinue' in c ? 'autoContinue 写的是关' : 'config.json 里没有 autoContinue';
  } catch (e) { v = parseAutoConfig(); why = '读不了（' + e.message + '）'; }
  const was = autoCfg.v; autoCfg = { at: Date.now(), v };
  if (autoDesc(v) !== autoDesc(was) || v.skip !== was.skip) console.log(`config ${new Date().toISOString()} autoContinue ${autoDesc(was)} → ${autoDesc(v)}${why ? '（' + why + '）' : ''}`);
  return v;
}
let resumeCfg = { at: 0, on: false };
function resumeConf() {
  const now = Date.now();
  if (now >= resumeCfg.at && now - resumeCfg.at < 10000) return resumeCfg.on;
  let on = false;
  if (CONFIG_OK) try { on = resumeOn(JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))); } catch {}
  resumeCfg = { at: now, on };
  return on;
}
const autoOn = () => autoConf().on && (!SANDBOX || !!process.env.CCBOARD_AUTO_JUDGE);
const autoSeen = new Map();       // sid → { at, ghost, since }：这一次交付的这句建议从什么时候起没变过
const autoJudged = new Map();     // sid → { at, ghost, v: 'pending' | { verdict, ask, why, hard? } | null（判不出来） }
const autoArmed = new Map();      // sid → { at, ghost, fireAt }：在倒数
const autoCanceled = new Map();   // sid → 他取消（或发不出去）的那次交付的 resultAt：这一次交付不再自动发
const autoRuns = new Map();       // sid → { n, at, said }：他没说话以来自动发了几轮、最后一次什么时候、发的那一刻最近一句话的时间（said）；冒出一句别的、不带记号的话 = 他自己说了，清掉
const autoHold = new Map();       // sid → { at, why }：不够格、值得写在卡片上的原因（额度、发满了几轮、他取消了）
let autoAsking = false, autoFiring = false, autoLastFire = 0, autoSkipSrc = null, autoSkipRe = null;
const autoSkip = () => { const k = autoConf().skip; if (autoSkipSrc !== k) { autoSkipSrc = k; autoSkipRe = autoSkipSrc ? new RegExp(autoSkipSrc, 'i') : null; } return autoSkipRe; };
const autoLog = (s, what) => console.log(`auto ${new Date().toISOString()} ${s.sid.slice(0, 8)} ${String(what).replace(/\s+/g, ' ')}`);
function readTap(sid) { if (!SID_RE.test(sid)) return null; try { return JSON.parse(fs.readFileSync(path.join(LIMITS_DIR, TAP_PREFIX + sid + '.json'), 'utf8')); } catch { return null; } }
function watchAuto() {
  const live = new Set(sessions.map((x) => x.sid));
  for (const m of [autoSeen, autoJudged, autoArmed, autoCanceled, autoRuns, autoHold]) for (const k of [...m.keys()]) if (!live.has(k)) m.delete(k);
  if (!autoOn()) { for (const sid of autoArmed.keys()) autoLog({ sid }, 'disarm 自动续跑关了'); autoArmed.clear(); autoHold.clear(); return; }
  const now = Date.now(), chief = chiefNow().sid, skip = autoSkip(), cf = autoConf();
  for (const s0 of sessions) {
    const s = withSuggest(s0), at = String(s.resultAt), run0 = autoRuns.get(s.sid);
    if (rebootQuiet(s.sid)) {
      if (!autoSeen.has(s.sid)) { autoLog(s, 'skip reboot'); autoSeen.set(s.sid, { at, ghost: '', since: now, reboot: true }); }
      continue;
    }
    if (autoSeen.get(s.sid)?.reboot) { autoSeen.delete(s.sid); autoLog(s, 'resume reboot'); }
    if (run0 && s.prompt && !isAutoPrompt(s.prompt) && String(s.promptAt) !== run0.said) autoRuns.delete(s.sid);   // 他自己说了一句（最近那句话换了、不是我们发的）：重新数。不比时钟：对话记录里的时间和服务的钟不一定对得上
    const ghost = (s.suggest && s.suggest.ghost) || '';
    const b = autoBlock(s, { now, fresh: AUTO_FRESH_MS, maxRun: cf.maxRun, runs: (autoRuns.get(s.sid) || {}).n || 0, canceled: autoCanceled.get(s.sid), skip, chief });
    const q = b ? null : quotaHold(readTap(s.sid), LIMITS.claude, now, cf);
    if (b || q) {
      if (autoArmed.delete(s.sid)) autoLog(s, 'disarm ' + (q || b.code));
      const why = q || b.why;
      if (why) autoHold.set(s.sid, { at, why }); else autoHold.delete(s.sid);
      continue;
    }
    autoHold.delete(s.sid);
    const seen = autoSeen.get(s.sid);
    if (!seen || seen.at !== at || seen.ghost !== ghost) { autoSeen.set(s.sid, { at, ghost, since: now }); autoArmed.delete(s.sid); continue; }
    if (now - seen.since < AUTO_SETTLE_MS) continue;
    const j = autoJudged.get(s.sid);
    if (!j || j.at !== at || j.ghost !== ghost) {
      const h = hardStop(ghost);
      if (h) {
        const verdict = h.kind === 'yours' ? 'yours' : 'wait';
        autoJudged.set(s.sid, { at, ghost, v: { verdict, ask: h.ask || null, why: h.why, hard: true } });
        autoLog(s, `${verdict} hard ${h.why}`);
      } else if (!autoAsking) askAuto(s, at, ghost);
      continue;
    }
    if (!j.v || j.v === 'pending' || j.v.verdict !== 'go') continue;
    const a = autoArmed.get(s.sid);
    if (!a || a.at !== at || a.ghost !== ghost) { autoArmed.set(s.sid, { at, ghost, fireAt: now + AUTO_DELAY_MS }); autoLog(s, `arm ${Math.round(AUTO_DELAY_MS / 1000)}s ${ghost.slice(0, 80)}`); continue; }
    if (now < a.fireAt || autoFiring || now - autoLastFire < AUTO_GAP_MS) continue;
    fireAuto(s, a, false);
  }
}
async function askAuto(s, at, ghost) {
  if (smallModelWaits()) return;
  const tr = tracks.get(s.sid);
  autoAsking = true; autoJudged.set(s.sid, { at, ghost, v: 'pending' });
  let v = null, err = '';
  try {
    const cmd = process.env.CCBOARD_AUTO_JUDGE || await findClaude();
    const L = smallModelLaunch(cmd, autoArgs());
    if (L.error) err = L.error;
    else {
      const r = await run(L.argv[0], L.argv.slice(1), { input: autoInput({ title: s.title, prompt: s.prompt, text: (tr && tr.st.result) || s.result, next: ghost }), timeout: 90000 });
      v = parseAuto(r.out);
      if (!v) { const f = failReason(r); err = f.kind === 'quota' ? '判官没额度：' + f.text : f.kind ? '命令失败：' + f.text : '答非所问'; }
    }
  } catch (e) { err = e.message; }
  const cur = autoJudged.get(s.sid);
  if (cur && cur.at === at && cur.ghost === ghost) autoJudged.set(s.sid, { at, ghost, v });   // 问的这段时间里交付或建议变了：答案作废，下一轮重新问
  autoAsking = false;
  autoLog(s, v ? `${v.verdict} ${v.ask || v.why}` : `fail ${err}`);
}
async function fireAuto(s, a, byHand) {
  autoFiring = true; autoLastFire = Date.now(); autoArmed.delete(s.sid);
  try {
    const cap = await tmux(['capture-pane', '-e', '-p', '-t', s.tmux]);          // 到点再读一遍屏幕：灰字还是那一句（他在终端里打了字，灰字就没了）
    const g = cap.ok ? parseSuggest(cap.out) : null;
    if (!g || g.ghost !== a.ghost) { autoLog(s, 'skip 屏幕上的建议变了'); return; }
    if (rebootQuiet(s.sid)) { autoLog(s, 'skip reboot'); return; }
    if (!autoOn()) { autoLog(s, 'skip 自动续跑关了'); return; }                  // 读屏幕的这一下里 config 被改成关了
    if (READONLY) { autoCanceled.set(s.sid, a.at); autoLog(s, 'dry ' + a.ghost.slice(0, 80)); return; }
    const p = autoRuns.get(s.sid); autoRuns.set(s.sid, { n: (p ? p.n : 0) + 1, at: Date.now(), said: String(s.promptAt) });   // 先记一轮再发：sendTo 要等送达确认（最多约 10 秒），这期间下一次交付来了也不会多发一轮
    const r = await sendTo(s.sid, autoMessage());                                // 固定的一句，不带灰字（11/17 修法 f）
    if (!r.ok) autoCanceled.set(s.sid, a.at);                                    // 发不出去（弹了选择框之类）：这一次交付不再试，卡片上照常给他
    autoLog(s, r.ok ? `fire${byHand ? ' 手点' : ''}${r.delivered ? '' : '（没核到送达）'} ${a.ghost.slice(0, 80)}` : 'fail ' + r.error);   // 日志里记的是依据（灰字）：发出去的那句是固定的
  } catch (e) { autoLog(s, 'fail ' + e.message); }
  finally { autoFiring = false; }
}
function applyAuto(o) {          // 第一道闸或小模型说这一步要他本人来：这一次交付在墙上改成待跟进，那件事放进「要你做的事」。自动续跑关着时不改
  if (!autoOn()) return;
  const j = autoJudged.get(o.sid);
  if (!j || !j.v || j.v === 'pending' || j.v.verdict !== 'yours' || j.at !== String(o.resultAt) || !o.digest || o.digest.need !== 'fyi') return;
  o.digest = { ...o.digest, need: 'reply', ask: j.v.ask, judged: true };
}
function withAuto(o) {           // 给界面：在倒数（armed：text 是真要发的那句，basis 是依据的灰字）、在问（judging）、不自动发的原因（held）
  if (!autoOn()) return o;
  const at = String(o.resultAt), a = autoArmed.get(o.sid);
  if (a && a.at === at) return { ...o, auto: { state: 'armed', text: autoMessage(), basis: a.ghost, fireIn: Math.max(0, a.fireAt - Date.now()) } };
  const ghost = o.suggest && o.suggest.ghost, j = autoJudged.get(o.sid);
  if (ghost && j && j.at === at && j.ghost === ghost && o.digest && o.digest.need !== 'reply') {
    if (j.v === 'pending') return { ...o, auto: { state: 'judging' } };
    if (!j.v) return { ...o, auto: { state: 'held', why: '没判断出来，先不自动发' } };
    if (j.v.verdict === 'wait') return { ...o, auto: { state: 'held', why: j.v.why || '先不接着做' } };
  }
  const h = autoHold.get(o.sid);
  if (h && h.at === at && ghost) return { ...o, auto: { state: 'held', why: h.why } };
  return o;
}

const launches = new Map();   // tmux 会话名 → {at, prompt, cwd}
let codexBin = null;
async function findCodex() {
  const opts = await binOptions('codex');
  codexBin = recordBin(opts, pickBin('codex', opts));
}
let droidBin = null;
async function findDroid() {
  const opts = await binOptions('droid');
  droidBin = recordBin(opts, pickBin('droid', opts));
  console.log(`droid ${new Date().toISOString()} bin ${droidBin || '没找到'}`);
  if (droidBin) await findDroidModels();
}
// 模型清单：问一次 droid exec --help（不经 shell、10 秒为限）。读不出来就是空清单，Droid 只能「默认」
async function findDroidModels() {
  const h = await run(droidBin, ['exec', '--help'], { timeout: 10000 });
  const p = h.ok ? parseDroidModels(h.out) : null;
  droidModels = p && p.models.length ? p : { models: [], defaultModel: null };
  console.log(`droid ${new Date().toISOString()} models ${p && p.models.length ? p.models.length + ' default ' + (p.defaultModel || '-') : '读不到（' + (h.ok ? '帮助里没有模型清单' : String(h.err || '命令失败').slice(0, 80)) + '），只能用默认'}`);
}

let agyBin = null, agyModels = null;                    // agyModels：{ids, labels, at}，agy models 的结果
const AGY_MODELS_FILE = path.join(AGY_DIR, 'models.json'), AGY_MODELS_MS = 24 * 3600000;
// 模型表一天最多问 agy 一次（agy models 是它自己的命令、不发对话；仍然少问）。只读预览只用存着的
async function findAgy() {
  const opts = await binOptions('agy');
  agyBin = recordBin(opts, pickBin('agy', opts));
  try { const j = JSON.parse(fs.readFileSync(AGY_MODELS_FILE, 'utf8')); if (j && Array.isArray(j.ids) && j.ids.length) agyModels = j; } catch {}
  if (agyBin && !READONLY && (!agyModels || Date.now() - (agyModels.at || 0) > AGY_MODELS_MS)) {
    const m = await run(agyBin, ['models'], { timeout: 20000, env: TMUX_ENV, input: '' });
    const got = m.ok ? parseAgyModels(m.out) : null;
    if (got) { agyModels = { ...got, at: Date.now() }; try { fs.mkdirSync(AGY_DIR, { recursive: true }); const tmp = AGY_MODELS_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(agyModels)); fs.renameSync(tmp, AGY_MODELS_FILE); } catch {} }
  }
  console.log(`agy ${new Date().toISOString()} bin ${agyBin || '没找到'} models ${agyModels ? agyModels.ids.length : '没取到'}`);
}
// 账号表和「当前登录的是谁」放在内存里，每 30 秒刷新一次：providers() 每次轮询都要调，不能每次都读钥匙串和 170 KB 的 ~/.claude.json
let acctList = [], loginNow = null, acctLoaded = false, acctBusy = null;   // acctLoaded：号表读完过一次（判官换号、Auto 挑号要等它，见 smallModelWaits）
function refreshAccounts() {
  return acctBusy || (acctBusy = (async () => {
    try { acctList = await accountState(CONFIG.accounts, run); loginNow = acctList.length ? loginLabel(HOME) : null; acctLoaded = true; } finally { acctBusy = null; }
  })());
}
// Codex 的模型清单（12/15）：读 Codex 自己按账号拉下来的目录 ~/.codex/models_cache.json，取 visibility 是 "list" 的、按 priority 排。
// 以前下拉里只放 config.toml 里的那一个 model（12/15 是 gpt-6.2-sol），Codex 出了 gpt-6.3-astra 也看不到。
// 文件 600 KB 多、providers() 每次轮询都调，所以按 mtime 缓存；读不到、坏了就回空清单，由 providers() 退回 config.toml 那一个。
let codexCat = { mtime: -1, models: [], labels: {} };
function codexCatalog() {
  let mt;
  try { mt = fs.statSync(path.join(CODEX_HOME, 'models_cache.json')).mtimeMs; } catch { codexCat = { mtime: -1, models: [], labels: {} }; return codexCat; }
  if (mt === codexCat.mtime) return codexCat;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(CODEX_HOME, 'models_cache.json'), 'utf8'));
    const ms = (Array.isArray(j.models) ? j.models : []).filter((m) => m && m.visibility === 'list' && typeof m.slug === 'string' && /^[A-Za-z0-9._-]{1,60}$/.test(m.slug))
      .sort((a, b) => (Number.isFinite(a.priority) ? a.priority : 1e9) - (Number.isFinite(b.priority) ? b.priority : 1e9));
    codexCat = { mtime: mt, models: ms.map((m) => m.slug), labels: Object.fromEntries(ms.map((m) => [m.slug, typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim().slice(0, 40) : m.slug])) };
  } catch { codexCat = { mtime: mt, models: [], labels: {} }; }   // 记下坏文件的 mtime：它不变就不用每次轮询重读重解析
  return codexCat;
}
// ~/.claude/settings.json 给卡片上下文百分比用（compactAt）：每次扫描每个会话都要，5 秒内不重读，文件没改不重新解析；读不到、解析不了 = null（卡片退回只写 token 数）
let ccSet = { at: 0, mtime: -1, j: null };
function claudeSettings() {
  const now = Date.now(); if (now - ccSet.at < 5000) return ccSet.j; ccSet.at = now;
  const f = path.join(HOME, '.claude/settings.json');
  try { const m = fs.statSync(f).mtimeMs; if (m !== ccSet.mtime) { ccSet.mtime = m; ccSet.j = null; ccSet.j = JSON.parse(fs.readFileSync(f, 'utf8')); } } catch { ccSet.j = null; }
  return ccSet.j;
}
function providers() {
  let cm = null, ce = null, xm = null, xe = null;
  try { const j = JSON.parse(fs.readFileSync(path.join(HOME, '.claude/settings.json'), 'utf8')); cm = j.model || null; ce = j.effortLevel || null; } catch {}
  try { const t = fs.readFileSync(path.join(CODEX_HOME, 'config.toml'), 'utf8');
    xm = (t.match(/^model\s*=\s*"([^"]+)"/m) || [])[1] || null; xe = (t.match(/^model_reasoning_effort\s*=\s*"([^"]+)"/m) || [])[1] || null; } catch {}
  const gem = geminiOn() ? GEMINI_MODELS : [];   // Gemini 模型放在 Claude Code 的模型列表里；geminiModels 告诉界面哪几个是 Gemini（分一组、不接强度、不接账号）
  return {
    claude: { label: 'Claude Code', ok: true, models: ['fable', 'opus', 'sonnet', 'haiku', ...gem], ...(gem.length ? { geminiModels: gem } : {}), efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultModel: cm, defaultEffort: ce,
      accounts: acctList, login: acctList.length ? loginNow : null, defaultAccount: CONFIG.defaultAccount || null, ...(CONFIG.accountAuto ? { accountAuto: CONFIG.accountAuto.order } : {}) },   // accountAuto：界面把「默认」写成「Auto（按额度挑）」
    ...(CONFIG.codex ? (() => { const cat = codexCatalog(), has = cat.models.length > 0;
      return { codex: { label: 'Codex', ok: !!codexBin, models: has ? (xm && !cat.models.includes(xm) ? [xm, ...cat.models] : cat.models) : xm ? [xm] : [], ...(has ? { modelLabels: cat.labels } : {}),   // config 默认的那个不在清单里（被藏起来的老模型）也留在下拉里；界面认 modelLabels 当显示名
        efforts: ['low', 'medium', 'high', 'xhigh'], defaultModel: xm, defaultEffort: xe } }; })() : {}),
    ...(CONFIG.droid ? { droid: { label: 'Droid', ok: !!droidBin, models: droidModels.models.map((m) => m.id), modelNames: Object.fromEntries(droidModels.models.map((m) => [m.id, m.name])),
      effortsByModel: Object.fromEntries(droidModels.models.map((m) => [m.id, m.efforts])), defaultEffortByModel: Object.fromEntries(droidModels.models.map((m) => [m.id, m.defaultEffort])),
      efforts: [], defaultModel: droidModels.defaultModel, defaultEffort: null, autos: ['low', 'medium'] } } : {}),   // 强度跟着模型走（effortsByModel）；auto 只认 low / medium
    ...(CONFIG.antigravity ? { antigravity: { label: 'Antigravity', ok: !!agyBin, models: agyModels ? agyModels.ids : [], modelLabels: agyModels ? agyModels.labels : {}, modelGroups: agyModels ? groupAgyModels(agyModels.ids, agyModels.labels) : [], efforts: [], defaultModel: null, defaultEffort: null } } : {}),   // 强度写在模型名里（…-high）；modelGroups 给界面按「先模型、再强度」拆开选；没有账号、Code Mode
  };
}
// ───────────── 在某一列列头开的新任务：记住它属于哪一列 ─────────────
// Khalil 11/13：「在每一个主题下面再放一个新任务」。tmux 名 → {key, name, at}。存文件是因为 ./build.sh update 会重启服务，
// 刚开的会话还没动过文件，提示一丢就跳回「其他」。tmux 里没了这个会话就删掉（开出来 1 分钟以内的先留着，它可能还没出现在列表里）。
const PINS_FILE = path.join(DATA, 'pins.json');
let pins = {}; try { pins = JSON.parse(fs.readFileSync(PINS_FILE, 'utf8')) || {}; } catch {}
function savePins() { if (READONLY) return; const tmp = PINS_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(pins, null, 1)); fs.renameSync(tmp, PINS_FILE); }
const pinOf = (name) => (name && pins[name] ? { key: pins[name].key, name: pins[name].name } : null);
// 11/18 线上 5 条活窗口的记录被删：连续三拍完整枚举都没看见，且跨过 PRUNE_MS 才裁剪；出现即清零。
// sure=false 的拍不调用这里，不计数、不清零。计数只在内存，重启只会晚删。
const pinMissing = new Map(), spawnMissing = new Map();
function missingRecord(missing, key, present, now) {
  if (present) { missing.delete(key); return null; }
  const m = missing.get(key) || { first: now, n: 0 }; m.n++; missing.set(key, m);
  return m.n >= 3 && now - m.first >= PRUNE_MS ? m : null;
}
function prunePins() {
  let dirty = false; const now = Date.now();
  for (const [k, v] of Object.entries(pins)) {
    const m = missingRecord(pinMissing, k, panes.some((p) => p.name === k), now);
    if (!m || now - ((v && v.at) || 0) <= 60000) continue;
    delete pins[k]; pinMissing.delete(k); dirty = true;
    console.log(`pin-drop ${new Date(now).toISOString()} ${k} ${v && v.key || '-'} 不在 tmux 里 ${m.n} 拍 / ${Math.floor((now - m.first) / 1000)} 秒`);
  }
  if (dirty) savePins();
}
// ───────────── 架构视图：谁归谁管 ─────────────
// Khalil 11/15 22:3x：「我这个 Khalil Assistant 它会往下面去分配其他的窗口……做一个可视化的窗口上下级关系，模拟公司」。
// 规则全在 org.mjs 的 buildOrg()；这里只备料：谁开的这个窗口（spawn.json）、发信人是哪个活会话、哪个会话是点名的总管。

// 谁开的这个窗口：/api/new 当场记下。tmux 名 → { by: 开它的那个会话的 sid, at }。存文件是因为 ./build.sh update 会重启服务；
// 生命周期照 pins.json：开出来超过 1 分钟、连续三拍完整枚举不在、且跨过 PRUNE_MS 才删。
const SPAWN_FILE = path.join(DATA, 'spawn.json');
let spawns = {}; try { const j = JSON.parse(fs.readFileSync(SPAWN_FILE, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) spawns = j; } catch {}
// spawn.json 有、但读坏了（不是「没有」）：只做旁路标志给闲窗口停放的影子看（谁开的谁认不全，整轮不判）。spawns 的取值、pruneSpawns / saveSpawns 照旧
const spawnsBad = (() => { try { const j = JSON.parse(fs.readFileSync(SPAWN_FILE, 'utf8')); return !(j && typeof j === 'object' && !Array.isArray(j)); } catch (e) { return e.code !== 'ENOENT'; } })();
function saveSpawns() { if (READONLY) return; const tmp = SPAWN_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(spawns, null, 1)); fs.renameSync(tmp, SPAWN_FILE); }
// 与 pins 共用跨拍判定，各自保留计数。11/18 线上 5 条活窗口的记录被删，删除必须留下原因。
function pruneSpawns() {
  let dirty = false; const now = Date.now();
  for (const [k, v] of Object.entries(spawns)) {
    const m = missingRecord(spawnMissing, k, panes.some((p) => p.name === k), now);
    if (!m || now - ((v && v.at) || 0) <= 60000) continue;
    delete spawns[k]; spawnMissing.delete(k); dirty = true;
    console.log(`spawn-drop ${new Date(now).toISOString()} ${k} ${String(v && v.by || '-').slice(0, 8)} 不在 tmux 里 ${m.n} 拍 / ${Math.floor((now - m.first) / 1000)} 秒`);
  }
  if (dirty) { try { saveSpawns(); } catch {} }
}
// 11/18 线上 5 条活窗口的记录被删：启动只按最后 4 MiB 的 spawn 原日志补一次。
// 等第一拍完整窗格与会话清单，窗口时代和唯一 sid8 同时对上才恢复；旧格式供外部工具读取，保持不变。
let spawnsRestored = false;
function restoreSpawns() {
  if (spawnsRestored || !sessionsScanned) return;
  spawnsRestored = true;
  let fd, text;
  try {
    fd = fs.openSync(path.join(DATA, 'server.log'), 'r'); const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - 4 * 1024 * 1024), buf = Buffer.alloc(size - start);
    const n = fs.readSync(fd, buf, 0, buf.length, start); text = buf.subarray(0, n).toString('utf8');
    if (start) text = text.slice(text.indexOf('\n') + 1);
  } catch { return; } finally { if (fd !== undefined) fs.closeSync(fd); }
  const latest = new Map();
  for (const line of text.split('\n')) {
    const m = /^spawn (\S+Z) (ccb-[\w-]+) ([\w-]{8}) (?:from|lsof)$/.exec(line);
    if (m) { const at = Date.parse(m[1]); if (Number.isFinite(at)) latest.set(m[2], { at, prefix: m[3] }); }
  }
  let dirty = false;
  for (const p of panes) {
    if (Object.hasOwn(spawns, p.name)) continue;
    const row = latest.get(p.name); if (!row || Math.abs(p.created - row.at) > 120000) continue;
    const hits = allSessions.filter((x) => String(x.sid).slice(0, 8) === row.prefix);
    if (hits.length !== 1) continue;
    spawns[p.name] = { by: hits[0].sid, at: row.at }; dirty = true;
    console.log(`spawn-restore ${new Date().toISOString()} ${p.name} ${row.prefix} server.log`);
  }
  if (dirty) { try { saveSpawns(); } catch {} }
}
function findAgyCidByPrefix(prefix) {
  if (!prefix || prefix.length < 8) return null;
  const hits = new Set();
  for (const d of ['antigravity-cli', 'antigravity']) {
    try { for (const e of fs.readdirSync(path.join(HOME, '.gemini', d, 'brain'))) if (e.startsWith(prefix) && SID_RE.test(e)) hits.add(e); } catch {}
  }
  return hits.size === 1 ? [...hits][0] : null;
}
function findDroidByPrefix(cwd, prefix) {
  if (!prefix || prefix.length < 8) return null;
  const hits = new Map();
  for (const dir of droidDirs(cwd)) {
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.jsonl') || !f.startsWith(prefix)) continue;
        const sid = f.slice(0, -6);
        if (SID_RE.test(sid) && !hits.has(sid)) hits.set(sid, path.join(dir, f));
      }
    } catch {}
  }
  if (hits.size !== 1) return null;
  const [sid, file] = hits.entries().next().value;
  return { sid, file };
}
// 登记丢了、Antigravity 也没有 tap 的活窗格：启动只按最后 4 MiB 的 server.log 补一次（同 restoreSpawns：等第一拍完整窗格与会话清单，
// 名字和窗格开的时间对得上 2 分钟内才认）。登记删不删照旧只由 pruneWins 定
let providersRestored = false;
function restoreProviders() {
  if (providersRestored || !sessionsScanned) return;
  providersRestored = true;
  if (!CONFIG.droid && !CONFIG.antigravity) return;
  let fd, text;
  try {
    fd = fs.openSync(path.join(DATA, 'server.log'), 'r'); const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - 4 * 1024 * 1024), buf = Buffer.alloc(size - start);
    const n = fs.readSync(fd, buf, 0, buf.length, start); text = buf.subarray(0, n).toString('utf8');
    if (start) text = text.slice(text.indexOf('\n') + 1);
  } catch { text = ''; } finally { if (fd !== undefined) fs.closeSync(fd); }   // 没有日志也往下走：旧版接回的 Droid 窗格还能按起它的命令认
  const latest = new Map();
  for (const line of text.split('\n')) {
    let m = /^agy (\S+Z) (ccb-[\w-]+) (?:new model=(\S+)(?: auto)?|resume ([\w-]{8}))$/.exec(line);
    if (m) { const at = Date.parse(m[1]); if (Number.isFinite(at)) latest.set(m[2], { kind: 'antigravity', at, model: m[3] || null, cid8: m[4] || null }); continue; }
    m = /^droid (\S+Z) (ccb-[\w-]+) (?:new auto=(\S+) model=(\S+) effort=(\S+)|resume ([\w-]{8}))$/.exec(line);
    if (m) { const at = Date.parse(m[1]); if (Number.isFinite(at)) latest.set(m[2], { kind: 'droid', at, auto: m[3] || null, model: m[4] || null, effort: m[5] || null, sid8: m[6] || null }); }
  }
  const claudePanes = new Set(panePid.values()), val = (v) => (v && v !== '-' ? v : null), cands = [];
  let agyDirty = false, droidDirty = false;
  for (const p of panes) {
    if (!orphanPane(p, claudePanes)) continue;
    const row = latest.get(p.name);
    if (!row || !(Math.abs(p.created - row.at) <= 120000)) {   // 同名窗口开过不止一次：只认窗格开的时间对得上的那一行
      // 没有对得上的日志行（旧版接回 Droid 不写 resume 那一行）：按起它的命令里 --resume <会话号> 认，这个文件夹的 Droid 记录里要正好有这一份
      const rs = CONFIG.droid ? resumeOf(p.cmd) : null, hit = rs ? findDroidByPrefix(p.cwd, rs) : null;
      if (!hit || hit.sid !== rs || archivedClaim(p.name, hit.sid, null)) continue;
      cands.push({ kind: 'droid', p, row: { kind: 'droid', at: p.created, auto: null, model: null, effort: null, src: 'start-command' }, sid: hit.sid, hit, act: p.act || 0 });
      continue;
    }
    if (row.kind === 'antigravity' && CONFIG.antigravity) {
      const tap = readAgyTap(p.name);
      const cid = (tap && typeof tap.cid === 'string' && SID_RE.test(tap.cid) ? tap.cid : null) || findAgyCidByPrefix(row.cid8);
      if (archivedClaim(p.name, cid, row.cid8)) continue;
      cands.push({ kind: 'agy', p, row, sid: cid, tap, act: Math.max(p.act || 0, (tap && Number(tap.at)) || 0) });
    } else if (row.kind === 'droid' && CONFIG.droid) {
      const hit = findDroidByPrefix(p.cwd, row.sid8);
      if (row.sid8 && !hit) continue;   // 接回的那份记录认不准（没有或不止一份）：不猜，留在「启动中」
      if (archivedClaim(p.name, hit && hit.sid, row.sid8)) continue;
      cands.push({ kind: 'droid', p, row, sid: hit ? hit.sid : null, hit, act: p.act || 0 });
    }
  }
  claimNewest(cands, ({ kind, p, row, sid, tap, hit }) => {   // 同一段对话接回过几次、几个窗格都活着：只领回最新有动静的那个
    if (kind === 'agy') {
      agys[p.name] = { cwd: (tap && typeof tap.cwd === 'string' && tap.cwd) || p.cwd, at: row.at, prompt: '', cid: sid, file: null, model: (tap && typeof tap.model === 'string' && tap.model) || val(row.model), restored: 'server.log', ...(agyCmdAuto(p.cmd) ? { auto: true } : {}) };
      ensureAgySettings(p.name); agyDirty = true;
      console.log(`agy-restore ${new Date().toISOString()} ${p.name} ${String(sid || row.cid8 || '-').slice(0, 8)} server.log`);
    } else {
      const model = val(row.model), effort = val(row.effort);
      droids[p.name] = { cwd: p.cwd, at: row.at, prompt: '', sid: hit ? hit.sid : null, file: hit ? hit.file : null, auto: val(row.auto), ...(model || effort ? { model, effort } : {}), restored: row.src || 'server.log' };
      droidDirty = true;
      console.log(`droid-restore ${new Date().toISOString()} ${p.name} ${String((hit && hit.sid) || '-').slice(0, 8)} ${row.src || 'server.log'}`);
    }
  });
  if (agyDirty) { try { saveAgys(); } catch {} }
  if (droidDirty) { try { saveDroids(); } catch {} }
}
const spawnedBy = (tm) => { const v = tm && Object.hasOwn(spawns, tm) ? spawns[tm] : null; return v && typeof v.by === 'string' && v.by ? v.by : null; };

// 调用 /api/new 的是哪个会话：按它连过来的端口找出连着这个端口的进程（去掉服务自己），沿父进程往上走最多 15 层，
// 第一个出现在会话登记（~/.claude/sessions/<pid>.json）里的就是。curl → Bash 工具的 shell → claude 本身，一般两三层就到。
// 整个过程限时 1.5 秒；认不出、超时、命令失败都当成「不知道」，绝不让 /api/new 失败或变慢。
function regSid(pid) {
  try { const d = JSON.parse(fs.readFileSync(path.join(SESS_DIR, pid + '.json'), 'utf8')); return d && d.pid === pid && typeof d.sessionId === 'string' && d.sessionId ? d.sessionId : null; } catch { return null; }
}
async function callerOf(port) {
  if (!Number.isInteger(port) || port <= 0) return null;
  const r = await run(LSOF, ['-nP', '-a', '-iTCP:' + port, '-sTCP:ESTABLISHED', '-Fp'], { timeout: CALLER_MS });
  const pids = [...new Set(String(r.out || '').split('\n').map((l) => /^p(\d+)$/.exec(l.trim())).filter(Boolean).map((m) => Number(m[1])))].filter((p) => p !== process.pid);
  for (const p0 of pids.slice(0, 4)) {
    let p = p0;
    for (let i = 0; i < 15 && p > 1; i++) {
      const sid = regSid(p); if (sid) return sid;
      const q = await run(PS, ['-o', 'ppid=', '-p', String(p)], { timeout: CALLER_MS });   // 不用 ppidOf 的缓存：进程号会被重用
      const pp = q.ok ? Number(q.out.trim()) : 0;
      if (!Number.isInteger(pp) || pp <= 1 || pp === p) break;
      p = pp;
    }
  }
  return null;
}
const findCaller = (port) => Promise.race([callerOf(port).catch(() => null), sleep(CALLER_MS).then(() => null)]);

// ───────────── 总管保温（11/20 khalil-99）─────────────
// Khalil 11/20 23:01：「你直接把保温和压缩后装回章程的 SessionStart 钩子做出来」。账和理由在 autopilot.mjs 的 KW_MARK 一节。
// 每一拍（suggestLoop，约 2.5 秒）看点名的会话（org.chief 的总管 + keepWarm.sids）：keepWarmDue 说该打了，再读一次屏幕确认输入框是空的，
// 经 sendTo 打 KW_TEXT。一次只打一个；同一个会话打过以后 KW_GAP_MS 内不再打（万一记录里一直没认出那一句，也不会每拍都打）。
// 开关不用重启：config.json 的 keepWarm 这一个键最多每 KW_CFG_MS 重读一次；写错或读不了 → 关，日志写一行。启动时不读它，写错不连累整份 config。
// 发之前（11/21 1b 审查 M1、M4）：同一次 tmux 查询核他是不是正对着这个窗口（kwPaneGate：只有一个窗格、不在 copy-mode、没有客户端 KW_QUIET_S 秒内按过键），
// 再重新扫一次会话登记、用最新的状态把 keepWarmDue 过一遍（读屏这一会儿它可能被叫醒了）。粘贴到 Enter 那 0.5 秒是 sendTo 本来就有的（/api/send 也一样），不在这里管。
// 真打字只在线上服务（M3）：只读预览可能指着线上数据目录和真窗口；试验服务（换了端口、数据目录或主目录）主目录没换、又没给私有套接字时看得到所有真窗口，
// 会和线上服务同时往真总管里打（11/16 两次总控台全体崩溃就是测试碰了线上 tmux）。试验场要真打：CCBOARD_KW_SANDBOX=1，并且 CCBOARD_TMUX_SOCKET 指着 ~/.cc-board 以外的私有套接字。
// 日志：kw <时间> <会话号前 8 位> fire n=<第几次> ctx=<上下文> delivered|sent-unconfirmed|fail …；只读服务、试验服务记 dry n=… <哪道闸> 不打；不打的原因变了才记一行 skip <原因>。
const KW_CFG_MS = Number(process.env.CCBOARD_KW_CFG_MS) || 10000;
const KW_GAP_MS = Number(process.env.CCBOARD_KW_GAP_MS) || 10 * 60000;
let kwCfg = { at: 0, v: parseKeepWarm(), desc: 'off' }, kwFiring = false;   // 起点当作 off：没开保温的机器启动时不多记一行（「写坏的 config 只有一行说明」）
const kwSent = new Map(), kwWhy = new Map();   // sid → 上次打的时刻（服务的钟）；sid → 上次记的不打原因
const kwLog = (sid, what) => console.log(`kw ${new Date().toISOString()} ${sid.slice(0, 8)} ${what}`);
const KW_RO = READONLY ? '只读' : '';
const KW_SB = SANDBOX && !(process.env.CCBOARD_KW_SANDBOX === '1' && process.env.CCBOARD_TMUX_SOCKET && !TMUX_SOCKET.startsWith(path.join(REAL_HOME, '.cc-board') + path.sep)) ? '试验服务' : '';
function kwConf() {
  if (Date.now() - kwCfg.at < KW_CFG_MS) return kwCfg.v;
  let v = parseKeepWarm(), why = '';
  if (CONFIG_OK) try {
    const c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    v = parseKeepWarm(c && typeof c === 'object' && !Array.isArray(c) ? c.keepWarm : undefined);
  } catch (e) { v = parseKeepWarm(); why = '（读不了或写错：' + e.message + '）'; }
  const desc = v.on ? `on(空闲 ${v.idleMin}–${v.idleMax} 分、上下文≥${v.minCtx}、连续≤${v.maxRun}${v.chief ? '、总管' : ''}${v.sids.length ? '、另 ' + v.sids.length + ' 个' : ''})` : 'off';
  if (desc + why !== kwCfg.desc) console.log(`config ${new Date().toISOString()} keepWarm → ${desc}${why}`);
  kwCfg = { at: Date.now(), v, desc: desc + why }; return v;
}
async function watchKeepWarm() {
  const cf = kwConf();
  if (!cf.on || kwFiring || relayLock) return;   // 转发正在往某个窗口里打字：这一拍不打（1b 11/28，两边不同时往一个窗口里粘贴）
  const chief = chiefNow().sid, live = new Set(sessions.map((x) => x.sid));
  for (const m of [kwSent, kwWhy]) for (const k of [...m.keys()]) if (!live.has(k)) m.delete(k);
  const skip = (sid, why) => { if (kwWhy.get(sid) !== why) { kwWhy.set(sid, why); kwLog(sid, 'skip ' + why); } };
  for (const s of sessions) {
    if (!((cf.chief && chief && s.sid === chief) || cf.sids.includes(s.sid))) continue;
    if (rebootQuiet(s.sid)) { skip(s.sid, 'reboot'); continue; }
    const tr = tracks.get(s.sid); if (!tr) continue;
    const pre = keepWarmDue(s, tr.st, cf, { now: Date.now(), chief, box: true });   // 别的条件都过了才去读屏幕
    if (pre !== null) { skip(s.sid, pre); continue; }
    if (Date.now() - (kwSent.get(s.sid) || 0) < KW_GAP_MS) { skip(s.sid, 'gap'); continue; }
    const cap = await tmuxFor(s.tmux, ['capture-pane', '-e', '-p', '-t', s.tmux]);   // -e 带颜色：promptEmpty 靠暗色认灰字
    const box = cap.ok ? promptEmpty(cap.out) : null;
    const why = keepWarmDue(s, tr.st, cf, { now: Date.now(), chief, box });
    if (why !== null) { skip(s.sid, why); continue; }
    const pg = await tmuxFor(s.tmux, ['list-panes', '-s', '-t', s.tmux, '-F', 'P #{pane_in_mode}', ';', 'list-clients', '-t', s.tmux, '-F', 'C #{client_activity}']);
    const near = pg.ok ? kwPaneGate(pg.out, Date.now() / 1000) : 'tmux-unknown';
    if (near !== null) { skip(s.sid, near); continue; }
    await scanSessions();                          // 读屏、查 tmux 这一会儿它可能被叫醒了：用最新的登记再过一遍
    const s2 = sessions.find((x) => x.sid === s.sid), again = s2 ? keepWarmDue(s2, tr.st, cf, { now: Date.now(), chief, box }) : 'gone';
    if (again !== null) { skip(s.sid, again); continue; }
    const n = (tr.st.kwN || 0) + 1;
    if (relayLock) { skip(s.sid, 'relay'); return; }   // 上面几次 await 的时候转发开始送了：不记成打过，下一拍再看
    kwSent.set(s.sid, Date.now()); kwWhy.delete(s.sid);
    if (KW_RO || KW_SB) { kwLog(s.sid, `dry n=${n} ctx=${s.ctx} ${KW_RO || KW_SB}`); return; }   // 只读预览、试验服务只记不打（见上面 M3）
    kwFiring = true;
    try {
      const r = await sendTo(s.sid, KW_TEXT);
      kwLog(s.sid, `fire n=${n} ctx=${s.ctx} ${r.ok ? (r.delivered ? 'delivered' : 'sent-unconfirmed') : 'fail ' + String(r.error || '').replace(/\s+/g, ' ')}`);
    } finally { kwFiring = false; }
    return;                                        // 一拍只打一个
  }
}

// ───────────── 窗口之间转发（relay.mjs）─────────────
// 任何总控台窗口经 POST /api/relay { to, text } 给墙上另一个窗口发一段话。发件人按连过来的整条连接认（relaySender / relay.mjs 的 findSender），不信请求里自己报的。
// 能打字的条件（gateReason）：对方 idle、没弹框、输入框是空的、只有一个窗格不在 copy-mode、没有客户端 KW_QUIET_S 秒内按过键；不然排队，watchRelay 每拍（suggestLoop）再看。
// 一拍只送一条；保温正在打字（kwFiring）时不送。「知会，不用回」（isFyi）不打字，攒着跟下一条一起带过去。
// 只读服务、试验服务只记 dry、不打字（同保温的 M3）；试验场要真打：CCBOARD_RELAY_SANDBOX=1，并且 CCBOARD_TMUX_SOCKET 指着 ~/.cc-board 以外的私有套接字。
// 日志：relay <时间> <发件人>(<名字>) → <收件人> <状态> <原因> | <第一行>，同时追加进 <数据目录>/relay.log（只读服务不写）；队列存 <数据目录>/relay.json。
const RELAY_RO = READONLY ? '只读' : '';
const RELAY_SB = SANDBOX && !(process.env.CCBOARD_RELAY_SANDBOX === '1' && process.env.CCBOARD_TMUX_SOCKET && !TMUX_SOCKET.startsWith(path.join(REAL_HOME, '.cc-board') + path.sep)) ? '试验服务' : '';
const RELAY_LOG = path.join(DATA, 'relay.log');
const RELAY_GONE_MS = 60000;                      // 收件人一两轮不在墙上（会话登记正写到一半）不算没了，同 ALERT_FORGET_MS
const RELAY_FAILS = 3;                            // sendTo 连着失败这么多次才算 failed
const relayQ = new RelayQueue(READONLY ? null : path.join(DATA, 'relay.json')).load();
const relayRates = new RateBook();
const relayWhy = new Map(), relayGoneAt = new Map(), relayFails = new Map();   // 条目 id → 上次记的不送原因；收件人 sid → 第一次不在墙上的时刻；条目 id → sendTo 失败次数
let relayLock = false;
const relayGate = new RelayGate();                // 认发件人（lsof / ps）之前的全局门：同时最多 4 个在认，所有 POST 每分钟最多 120 个
function relayLog(e, state, why) {
  const line = relayLine({ at: Date.now(), from: e.from, to: e.to, state, why, body: e.body });
  console.log(line);
  if (!READONLY) appendLog(RELAY_LOG, line);        // 超过 2 MB 换成 relay.log.1
}
const relayPeer = (s) => ({ sid: s.sid, tmux: s.tmux || null, name: s.regName || s.title || '', provider: s.provider || 'claude' });
// 发件人：按整条连接（对方端口 + 服务端口）找出客户端那一头的进程，沿父进程往上走；规则在 relay.mjs 的 findSender（lsof / ps 失败就拒、登记要对上 pid、一个 tmux 会话几个窗格就拒）
function relaySenderOf(port, local) {
  return findSender({ port, local, selfPid: process.pid, panes, sessions, regSid,
    lsof: (p) => run(LSOF, ['-nP', '-a', '-iTCP:' + p, '-sTCP:ESTABLISHED', '-Fpn'], { timeout: CALLER_MS }),
    ppid: (p) => run(PS, ['-o', 'ppid=', '-p', String(p)], { timeout: CALLER_MS }),   // 不用 ppidOf 的缓存：进程号会被重用
  }).then((s) => (s ? relayPeer(s) : null));
}
// 调用方先 relayGate.enter() 占一个位子；这里等 lsof / ps 真的跑完才放（外面超时先回 null，位子照样占到命令结束）
const relaySender = (port, local) => Promise.race([relaySenderOf(port, local).catch(() => null).finally(() => relayGate.leave()), sleep(CALLER_MS).then(() => null)]);
const relayWho = (req) => { const busy = relayGate.enter(); return busy ? Promise.resolve({ busy }) : relaySender(req.socket.remotePort, req.socket.localPort).then((you) => ({ you })); };

// 现在能不能往这个窗口打字：读屏认输入框和弹框、查窗格和客户端，再扫一遍登记用最新的状态核一次。回不送的原因，null = 能送。
// relayAttempt 送之前、sendTo 拿到窗口的锁以后各调一次（排队等锁的这一会儿，前面那次的结论可能已经过期）
async function relayGateNow(sid, tmux) {
  const s = sessions.find((x) => x.sid === sid);
  const prov = (s && s.provider) || 'claude';
  const cap = await tmuxFor(tmux, ['capture-pane', '-e', '-p', '-t', tmux]);   // -e 带颜色：靠暗色认提示字
  const box = cap.ok ? boxEmpty(prov, cap.out) : null;
  const plain = await tmuxFor(tmux, ['capture-pane', '-p', '-t', tmux]);
  const dialog = plain.ok ? (prov === 'droid' ? parseDroidDialog : parseDialog)(plain.out, true) : null;
  const pg = await tmuxFor(tmux, ['list-panes', '-s', '-t', tmux, '-F', 'P #{pane_in_mode}', ';', 'list-clients', '-t', tmux, '-F', 'C #{client_activity}']);
  const pane = pg.ok ? kwPaneGate(pg.out, Date.now() / 1000) : 'tmux-unknown';
  let why = gateReason({ s, box, dialog, pane });
  if (why) return why;
  await scanSessions();                            // 读屏、查 tmux 这一会儿它可能被叫醒了
  why = gateReason({ s: sessions.find((x) => x.sid === sid), box, dialog, pane });
  if (why) return why === 'gone' ? 'gone?' : why;
  const s2 = sessions.find((x) => x.sid === sid);   // 这次扫描里 sid 可能换到了别的窗口：屏幕和窗格是按 tmux 读的，对不上就不能往这个 tmux 粘贴
  if (!s2 || s2.channel !== 'tmux' || s2.tmux !== tmux) return 'moved';
  return null;
}

// 试送一条：回 'sent' / 'dry' / 'gone' / 'fail' 或不送的原因（条目留在 queued，原因变了才记日志）
async function relayAttempt(e) {
  const note = (why) => { if (relayWhy.get(e.id) !== why) { relayWhy.set(e.id, why); relayQ.mark(e.id, 'queued', why); relayLog(e, 'wait', why); } return why; };
  if (relayLock || kwFiring) return note('busy');
  const s = sessions.find((x) => x.sid === e.to.sid);
  if (!s) {
    if (!sessionsScanned || !panesAt) return note('not-ready');
    const t0 = relayGoneAt.get(e.to.sid) || Date.now(); relayGoneAt.set(e.to.sid, t0);
    if (Date.now() - t0 < RELAY_GONE_MS) return note('gone?');
    for (const x of [e, ...relayQ.heldFor(e.to.sid)]) { relayQ.mark(x.id, 'expired', 'gone'); relayWhy.delete(x.id); relayLog(x, 'expired', 'gone'); }
    return 'gone';
  }
  relayGoneAt.delete(e.to.sid);
  if (s.channel !== 'tmux' || !s.tmux) return note('no-tmux');
  const pre = gateReason({ s, box: true, pane: null });   // 别的都过了才去读屏幕
  if (pre) return note(pre);
  relayLock = true;
  try {
    const why = await relayGateNow(s.sid, s.tmux);
    if (why) return note(why);
    if (kwFiring) return note('busy');
    const held = takeHeld(relayQ.heldFor(s.sid), Array.from(e.body).length).take;   // 攒着的知会带得下多少带多少，剩下的等下一条
    const text = frame({ from: e.from, body: e.body, held, owner: CONFIG.relay.owner });
    if (RELAY_RO || RELAY_SB) { relayQ.mark(e.id, 'failed', 'dry ' + (RELAY_RO || RELAY_SB)); relayWhy.delete(e.id); relayLog(e, 'dry', (RELAY_RO || RELAY_SB) + (held.length ? ' 带 ' + held.length + ' 条知会' : '')); return 'dry'; }
    const r = await sendTo(s.sid, text, undefined, false, 'relay');
    if (!r.ok && r.retry) return note(r.error || 'typed');   // 拿到窗口的锁以后再核一次没过：什么都没粘贴，不算失败
    if (r.ok) {
      const how = r.delivered ? 'delivered' : 'sent-unconfirmed';
      relayQ.mark(e.id, 'sent', how); relayWhy.delete(e.id); relayFails.delete(e.id); relayLog(e, 'sent', how + (held.length ? ' 带 ' + held.length + ' 条知会' : ''));
      for (const h of held) { relayQ.mark(h.id, 'sent', 'with ' + e.id); relayLog(h, 'sent', 'with ' + e.id); }
      return 'sent';
    }
    const n = (relayFails.get(e.id) || 0) + 1, err = String(r.error || '').replace(/\s+/g, ' ');
    if (n < RELAY_FAILS) { relayFails.set(e.id, n); note('send ' + err); return 'fail'; }
    relayFails.delete(e.id); relayWhy.delete(e.id); relayQ.mark(e.id, 'failed', err); relayLog(e, 'failed', err);
    return 'fail';
  } finally { relayLock = false; }
}
async function watchRelay() {
  if (!CONFIG.relay.on || kwFiring || relayLock) return;
  for (const e of relayQ.expire()) { relayWhy.delete(e.id); relayLog(e, 'expired', 'ttl'); }
  relayQ.arrive(findSession);
  const live = new Set(relayQ.items.map((e) => e.id));
  for (const m of [relayWhy, relayFails]) for (const k of [...m.keys()]) if (!live.has(k)) m.delete(k);
  const skip = new Set();
  for (let i = 0; i < 8; i++) {                    // 排在前面的收件人送不了，后面别的收件人的照样能送；一拍最多打一条
    const e = relayQ.next({ skip }); if (!e) return;
    skip.add(e.to.sid);
    const r = await relayAttempt(e);
    if (r === 'sent' || r === 'dry' || r === 'fail') return;
  }
}

// /api/relay、/api/relay/peers、/api/relay/status：只认本机端口、不带 Origin 的（命令行），口令在 handle() 里核过
async function relayApi(req, u, rem) {
  const no = (error, code = 200) => ({ code, body: { ok: false, error } });
  if (READONLY) return no('只读服务不转发', 403);   // 预览之类的只读服务连通讯录也不给（1b 11/28）
  const get = req.method === 'GET' && (u.pathname === '/api/relay/peers' || u.pathname === '/api/relay/status');
  if (get) {
    if (rem) return no('手机端口不能转发', 403);
    if (req.headers.origin !== undefined) return no('页面不能当发件人', 403);   // 空的 Origin 头也算带了
    if (!CONFIG.relay.on) return no('转发没有打开（config.json 的 relay）');
  }
  if (req.method === 'GET' && u.pathname === '/api/relay/peers') {
    const w = await relayWho(req);
    if (w.busy) return no(w.busy);
    const you = w.you;
    const peers = sessions.filter((s) => s.channel === 'tmux' && s.tmux).map((s) => ({ ...relayPeer(s), status: s.status, self: !!you && you.sid === s.sid,
      why: you ? (you.sid === s.sid ? '你自己' : senderCheck({ sender: you, target: s })) : null }));
    return { body: { ok: true, you, peers } };
  }
  if (req.method === 'GET' && u.pathname === '/api/relay/status') {
    const e = relayQ.get(String(u.searchParams.get('id') || '')), w = e ? await relayWho(req) : { you: null };
    if (w.busy) return no(w.busy);
    const you = w.you;
    if (!e || !you || !e.from || e.from.sid !== you.sid) return no('没有这一条（id 不对、已经清掉了，或者不是你发的）');   // 只给发件人自己看（1b 11/28：不让别的窗口按 id 查别人发的）
    return { body: { ok: true, id: e.id, state: e.state, why: e.why, fyi: e.fyi, at: e.at, sentAt: e.sentAt, from: { tmux: e.from.tmux, name: e.from.name }, to: { tmux: e.to.tmux } } };
  }
  if (u.pathname !== '/api/relay') return no('not found', 404);
  if (req.method !== 'POST') return no('method', 405);
  const flood = relayGate.admit();                 // 所有 POST 每分钟最多 120 个：在读请求体、跑 lsof 之前就拦
  if (flood) { relayLog({ from: {}, to: {}, body: '' }, 'rejected', flood); return no(flood); }
  let body; try { body = await readBody(req, 64000); } catch { relayLog({ from: {}, to: {}, body: '' }, 'rejected', 'bad-body'); return no('请求体读不了（要 JSON，不超过 64 KB）'); }
  const draft = { from: { tmux: null, name: '' }, to: { tmux: body && typeof body === 'object' ? String(body.to ?? '').slice(0, 64) : null }, body: body && typeof body === 'object' ? String(body.text ?? '') : '' };
  const reject = (why, e = draft) => { relayLog(e, 'rejected', why); return no(why); };
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reject('请求体要是 JSON 对象 { to, text }');
  let why = senderCheck({ body, origin: req.headers.origin, remote: !!rem });
  if (why) return reject(why);
  if (!CONFIG.relay.on) return reject('转发没有打开（config.json 的 relay）');
  const w = await relayWho(req);
  if (w.busy) return reject(w.busy);
  const from = w.you;
  draft.from = from || draft.from;
  why = senderCheck({ body, sender: from });
  if (why) return reject(why);
  const t = resolveTarget(body.to, sessions);
  if (t.error) return reject(t.error);
  draft.to = { sid: t.s.sid, tmux: t.s.tmux || null };
  why = senderCheck({ body, sender: from, target: t.s });
  if (why) return reject(why);
  if (t.s.channel !== 'tmux' || !t.s.tmux) return reject('它不在总控台的 tmux 里（开在 Ghostty 标签里的读不了屏幕），转不过去');
  if (relayQ.pendingFor(t.s.sid) >= RELAY_PENDING_MAX) return reject('对方那边排的太多了（排着 ' + RELAY_PENDING_MAX + ' 条以上），等它收一收再发');
  why = relayRates.check(from.sid, t.s.sid);
  if (why) return reject(why);
  const n = neutralize(body.text);
  if (!n.ok) return reject(n.error);
  relayRates.note(from.sid, t.s.sid);
  const fyi = isFyi(n.text);
  const e = relayQ.add({ from, to: draft.to, body: n.text, fyi });
  relayLog(e, e.state, fyi ? 'fyi' : null);
  if (fyi) return { body: { ok: true, id: e.id, state: 'held' } };
  const r = await relayAttempt(e);
  const cur = relayQ.get(e.id) || e;
  return { body: { ok: true, id: e.id, state: cur.state === 'sent' ? 'sent' : cur.state === 'queued' ? 'queued' : cur.state, why: cur.state === 'sent' ? null : cur.why || r } };
}
// config 里 org.chief 指向的文件（比如总管窗口自己维护的 state.json）：读 session_id 和 generation，最多每 10 秒读一次。
// 文件不在、不是 JSON、没有 session_id 都当成「没点名」，org.mjs 就按名字里的总管字样认。不往这个文件里写任何东西。
let chiefMemo = { at: 0, sid: null, gen: null };
function chiefNow() {
  const f = CONFIG.org.chief; if (!f) return { sid: null, gen: null };
  if (Date.now() - chiefMemo.at < CHIEF_MS) return chiefMemo;
  let sid = null, gen = null;
  try { const j = JSON.parse(fs.readFileSync(f.replace(/^~(?=\/)/, HOME), 'utf8')); if (j && typeof j.session_id === 'string' && j.session_id) { sid = j.session_id; gen = Number.isFinite(j.generation) ? j.generation : null; } } catch {}
  chiefMemo = { at: Date.now(), sid, gen }; return chiefMemo;
}

// config 里 org.seats 指的文件（11/17 khalil-49）：每个项目一份，点名这个项目的现任负责人，最多每 10 秒读一次，不往里写。
//   例：一份纯文本，第一行是「窗口名 [短号]」，会话号（UUID）在下面随便哪一行。
//   认法：JSON 带 session_id 的用它；文本取第一行开头的窗口名（到空格 / [ / （ 为止）和文件里所有的会话号（前 64 KB）。
// seatSids() 把它认成墙上的会话：会话号在文件里、名字也对得上的那一个（名字可以是登记名，或登记名末尾括号里的短名）；
//   文件里没写会话号 → 名字对得上的正好一个；没写名字 → 文件里第一个在墙上的会话号；两样都写了却对不上同一个会话 → 认不出。
//   文件不在、读坏、认不出、点名的不在墙上，都当这个项目没点名：org.mjs 照旧按字样认，整份 config 照常用。认的结果变了记一行日志。
let seatMemo = { at: 0, map: {} }, seatLog = '';
// 会话号的样子：8-4-4-4-12。真会话号是十六进制的 UUID；不限十六进制，是因为测试夹具的会话号带字母（unfin000-0000-…），限了会认不出、两样对不上时也退不回去（11/17 state.test 抓到的）
const UUID_RE = /[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{12}/gi;
// 历任名单保存会话与进程时代。11/18 17:4x 线上，换班后归档前任，gone 短名丢失岗位证据。
// 文件缺失或结构损坏当空表；每项目 40 任，每任 8 个 pid，last 仅在内存更新。
const SEAT_HISTORY_FILE = path.join(DATA, 'seat-history.json');
function loadSeatHistory() {
  try {
    const j = JSON.parse(fs.readFileSync(SEAT_HISTORY_FILE, 'utf8'));
    if (!j || typeof j !== 'object' || Array.isArray(j)) return {};
    for (const rows of Object.values(j)) {
      if (!Array.isArray(rows)) return {};
      for (const r of rows) if (!r || typeof r.sid !== 'string' || !r.sid || typeof r.name !== 'string' || !Array.isArray(r.procs) ||
        !r.procs.every((p) => Array.isArray(p) && p.length === 2 && Number.isInteger(p[0]) && p[0] > 0 && Number.isFinite(p[1]) && p[1] >= 0) ||
        !Number.isFinite(r.first) || !Number.isFinite(r.last)) return {};
    }
    return Object.fromEntries(Object.entries(j).map(([k, rows]) => [k, rows.sort((a, b) => a.first - b.first).slice(-40).map((r) => ({ ...r, procs: r.procs.slice(-8) }))]));
  } catch { return {}; }
}
const seatHistory = loadSeatHistory();
function saveSeatHistory() { if (READONLY) return; const tmp = SEAT_HISTORY_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(seatHistory, null, 1)); fs.renameSync(tmp, SEAT_HISTORY_FILE); }
function rememberSeat(dept, hit) {
  const now = Date.now(), rows = Object.hasOwn(seatHistory, dept) ? seatHistory[dept] : (seatHistory[dept] = []);
  let row = rows.find((r) => r.sid === hit.sid), dirty = false;
  if (!row) { row = { sid: hit.sid, name: hit.regName || '', procs: [], first: now, last: now }; rows.push(row); dirty = true; }
  const started = Number(hit.startedAt);
  if (Number.isInteger(hit.pid) && hit.pid > 0 && Number.isFinite(started) && started >= 0 && !row.procs.some(([pid, at]) => pid === hit.pid && at === started)) { row.procs.push([hit.pid, started]); row.procs = row.procs.slice(-8); dirty = true; }
  row.name = hit.regName || ''; row.last = now;
  if (rows.length > 40) seatHistory[dept] = rows.sort((a, b) => a.first - b.first).slice(-40);
  return dirty;
}
// 只按 sid / pid 和消息时代映射历任。名字可重复，不作为岗位证据。
function pastSeats(live, ghosts) {
  const liveIds = new Set(live.map((x) => x.sid)), past = {};
  for (const [dept, rows] of Object.entries(seatHistory)) {
    const ids = new Set();
    for (const row of rows) {
      if (liveIds.has(row.sid)) ids.add(row.sid);
      for (const [pid, started] of row.procs) {
        const g = ghosts.get(pid); if (!g) continue;
        const last = Math.max(0, ...[...g.depts.values()].map((d) => d.last));
        if (last >= started) ids.add(GONE + pid);
      }
    }
    past[dept] = [...ids];
  }
  return past;
}
function seatsNow() {
  const conf = CONFIG.org.seats || {}, keys = Object.keys(conf); if (!keys.length) return {};
  if (Date.now() - seatMemo.at < CHIEF_MS) return seatMemo.map;
  const map = {};
  for (const k of keys) {
    let txt; try { txt = fs.readFileSync(conf[k].replace(/^~(?=\/)/, HOME), 'utf8').slice(0, 65536); } catch (e) { map[k] = { err: '读不了文件（' + (e.code || e.message) + '）' }; continue; }
    let ids = null, name = '';
    try { const j = JSON.parse(txt); if (j && typeof j === 'object') { if (typeof j.session_id === 'string' && j.session_id) ids = [j.session_id.toLowerCase()]; if (typeof j.window === 'string') name = j.window; } } catch {}
    if (!ids) ids = [...new Set((txt.match(UUID_RE) || []).map((x) => x.toLowerCase()))];
    name = (String(name || txt.split('\n')[0] || '').trim().match(/^[^\s\[（(]+/) || [''])[0].slice(0, 80);
    map[k] = { ids, name };
  }
  seatMemo = { at: Date.now(), map }; return map;
}
function seatSids(live) {
  const out = {}, notes = []; let historyDirty = false;
  const nameIs = (x, n) => { const r = String(x.regName || ''); return !!n && (r === n || r.endsWith('（' + n + '）') || r.endsWith('(' + n + ')')); };
  for (const [k, p] of Object.entries(seatsNow())) {
    let hit = null, why = p.err || '';
    if (!why) {
      const byId = p.ids.map((id) => live.find((x) => String(x.sid).toLowerCase() === id)).filter(Boolean);
      if (p.ids.length && p.name) hit = byId.find((x) => nameIs(x, p.name)) || null;
      else if (p.name) { const c = live.filter((x) => nameIs(x, p.name)); hit = c.length === 1 ? c[0] : null; }
      else hit = byId[0] || null;
      if (!hit) why = p.ids.length || p.name ? '点名的窗口不在墙上，或名字和会话号对不上（' + (p.name || '没写名字') + ' / ' + (p.ids[0] ? p.ids[0].slice(0, 8) : '没写会话号') + '）' : '文件里没有窗口名和会话号';
    }
    if (hit) { out[k] = hit.sid; if (rememberSeat(k, hit)) historyDirty = true; }
    notes.push(k + ' → ' + (hit ? (hit.regName || '?') + '（' + String(hit.sid).slice(0, 8) + '）' : '认不出：' + why));
  }
  if (historyDirty) { try { saveSeatHistory(); } catch (e) { console.error('seat-history', e); } }
  const line = notes.join('；');
  if (line !== seatLog) { seatLog = line; if (line) console.log(`org ${new Date().toISOString()} 点名负责人 ${line}`); }
  return out;
}

// 发信人 → 活会话的 sid。先按进程号：活着、pid 相同、而且在那条消息之前就开了（防进程号被别的进程重用）；窗口会改名，所以不拿名字核 pid
// （khalil-a5 发消息时叫 khalil-a5，后来改名成「总指挥 · Fable（khalil-a5）」）。
// pid 认不出、也不是名单上的历任进程，再按名字：活会话里 regName 包含这个名字、或这个名字包含 regName 的正好一个才算（真实数据里有两个窗口都叫 khalil-0b，重名的不认）。
// 历任名单里的进程（11/19 评审必改 2）：活会话按 pid 认不出、这个 pid 在某一任的进程时代里（消息不早于它启动），只认名单上那个会话：
//   它在墙上就归它，不在就返回 null，交给 orgView 做成 gone 项给 pastSeats 认，不走名字兜底。不然前任归档后墙上另有一个重名窗口（短名只有 256 种），
//   前任的消息按名字算到那个窗口头上，gone 项不产生，队伍不跟岗位。同一个 pid 在名单里出现几次（进程号复用），取启动时间最晚、又不晚于消息的那一任。
function seatProcSid(pid, at) {
  let best = null, bt = -1;
  for (const rows of Object.values(seatHistory)) for (const r of rows) for (const [q, started] of r.procs) if (q === pid && started <= at && started > bt) { best = r.sid; bt = started; }
  return best;
}
function peerSid(p, at, live) {
  if (p.pid) { const hit = live.find((x) => x.pid === p.pid && Number(x.startedAt) <= at); if (hit) return hit.sid; }
  const hs = p.pid ? seatProcSid(p.pid, at) : null;
  if (hs) return live.some((x) => x.sid === hs) ? hs : null;
  if (p.name) { const c = live.filter((x) => x.regName && (x.regName.includes(p.name) || p.name.includes(x.regName))); if (c.length === 1) return c[0].sid; }
  return null;
}
// /api/state 的 org：{ chief, gen, nodes: { sid: { role, boss, via, n, last, from: [[sid, n, last]…], for } } }
// role / boss / via / n / last 原样来自 buildOrg；from = 认出了是谁的发信人（新的在前，最多 8 个，界面靠 last 变大画「消息飞过去」）；
// for = 这一轮是谁开的：他本人 'you'、别的窗口是它的 sid（认不出 null）、不知道 null。gen 只在总管真是文件点名的那个时给。
// 这里不缓存：会话不到几十个，每次出状态时算一遍（毫秒级），和 org.mjs 文件头写的一样。
// 已经不在的发信人（认不出是哪个活会话、但记录里有它的进程号）：做成一个 gone 项交给 buildOrg，sid 是 'gone:<pid>'（不会和真会话号撞）。
// 它名字里带负责人 / 总管字样时，org.mjs 把它算成那个岗位的前任，听它的窗口跟着岗位归现任（11/15：a5 归档后 9d、3b 掉队）。
// 同一个进程号改过名的几条合成一个；name = 它用过的名字（最近的在前，去重，最多 3 个，空格连起来）；
// dept = 收到它消息条数最多的那个项目（一样多取最近一条更晚的）。没有进程号的认不出的发信人照旧给 sid: null。
const GONE = 'gone:';
function ghostItems(ghosts) {
  const out = [];
  for (const [pid, g] of ghosts) {
    const names = [...g.names].sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0]);
    let dept = '', top = null;
    for (const [d, v] of g.depts) if (!top || v.n > top.n || (v.n === top.n && v.last > top.last)) { top = v; dept = d; }
    out.push({ sid: GONE + pid, name: names.join(' '), title: '', dept, startedAt: 0, human: null, from: [], by: null, gone: true });
  }
  return out;
}
function orgView() {
  const now = Date.now(), live = allSessions, list = [], extra = new Map();
  const ghosts = new Map();                         // pid → { names: Map(名字 → 最近一条), depts: Map(项目 → { n, last }) }
  for (const s of sessions) {
    const tr = s.provider === 'codex' ? null : tracks.get(s.sid), st = tr ? tr.st : null;    // Codex 的对话记录不取证据，字段缺着
    const dept = s.project ? s.project.key : '';
    const from = [], known = new Map(), gone = new Map();
    const add = (m, sid, p) => { const f = m.get(sid); if (f) { f.n += p.n; f.last = Math.max(f.last, p.last); } else { const g = { sid, n: p.n, last: p.last }; m.set(sid, g); from.push(g); } };
    if (st && st.peers) for (const p of st.peers.values()) {
      const sid = peerSid(p, p.first, live);        // 用这个发信人最早一条的时间核：它得在那之前就开了
      if (sid) { add(known, sid, p); continue; }
      if (!p.pid) { from.push({ sid: null, n: p.n, last: p.last }); continue; }     // 认不出、也没有进程号：照样给，它算分母
      add(gone, GONE + p.pid, p);                   // 认不出、有进程号：已经不在的窗口
      const g = ghosts.get(p.pid) || { names: new Map(), depts: new Map() }; ghosts.set(p.pid, g);
      if (p.name && !(g.names.get(p.name) >= p.last)) g.names.set(p.name, p.last);
      const d = g.depts.get(dept) || { n: 0, last: 0 }; d.n += p.n; d.last = Math.max(d.last, p.last); g.depts.set(dept, d);
    }
    list.push({ sid: s.sid, name: s.regName, title: s.title, dept, startedAt: s.startedAt, human: st ? st.human : null, from, by: spawnedBy(s.tmux) });
    const turn = !st ? null : st.turnBy === 'human' ? 'you' : st.turnBy === 'peer' && st.turnPeer ? peerSid(st.turnPeer, st.turnPeer.at, live) : null;
    extra.set(s.sid, { from: [...known.values()].sort((a, b) => b.last - a.last).slice(0, 8).map((f) => [f.sid, f.n, f.last]), turn });   // 给界面的只有活会话
  }
  for (const g of ghostItems(ghosts)) list.push(g);
  const ch = chiefNow(), seats = seatSids(sessions), past = pastSeats(sessions, ghosts);
  const o = buildOrg(list, { now, chief: ch.sid, seats, past, chiefWords: CONFIG.org.chiefWords, leadWords: CONFIG.org.leadWords, headWords: CONFIG.org.headWords });
  const nodes = {};
  for (const [sid, n] of Object.entries(o.nodes)) {
    if (sid.startsWith(GONE)) continue;             // org.mjs 本来就不出 gone 项；这里再挡一道，界面拿到的键都是活会话
    const x = extra.get(sid) || { from: [], turn: null }; nodes[sid] = { role: n.role, boss: n.boss, via: n.via, n: n.n, last: n.last, handed: !!n.handed, from: x.from, for: x.turn };
  }
  return { chief: o.chief, gen: ch.sid && o.chief === ch.sid ? ch.gen : null, nodes };
}
let orgErrAt = 0;
function orgSafe() {           // 架构视图出错不能把整个 /api/state 拖垮：出错给空的，日志一分钟最多一行
  try { return orgView(); } catch (e) { if (Date.now() - orgErrAt > 60000) { orgErrAt = Date.now(); console.error('org', e); } return { chief: null, gen: null, nodes: {} }; }
}

function pinNote(p) {          // 换掉 FOLDER_NOTE：项目他已经指了，不用它再猜
  const where = p.key.startsWith('dir:') ? '项目文件夹是 ~/Projects 下以「' + p.name + '」开头的那个' : '先查记忆和 ~/Projects 下的文件夹，找到这个项目的文件夹';
  return '\n\n<system-reminder>这条任务是在总控台「' + p.name + '」那一列里新建的，属于「' + p.name + '」这个项目。工作目录是主目录。' + where + '，在那里做，不要问放在哪。不要把工程文件直接放在主目录。</system-reminder>';
}

// ───────────── 开工前的「信任这个文件夹」：替他点 ─────────────
// Khalil 11/13：「新建的时候还要点一下那个 Trust……我感觉这个多余，直接帮我点了呀」。
// 主目录的信任 Claude Code 不存（~/.claude.json 里主目录一直是 false），所以每开一个都问，默认光标还停在「No, exit」。
// 11/15 Khalil：「为什么让 Agent 去新建一个窗口的时候，它还是要让我去按 Trust this folder……你可以自动的 Trust」。
// Agent 开窗口走 /api/new，几乎都带一个项目或沙盒文件夹的 cwd；11/13 那版只在主目录点，这些一个都没点到。
// 调这个接口的是他自己的 Agent，它本来就能在他的机器上跑任意命令，信任框拦不住它；所以不再看文件夹，config 打开就点。
// 只替总控台自己刚开的会话点，只认「Yes, I trust this folder」这一项；屏幕上是别的选择框就停手，照旧交给他在卡片上选。
const TRUST_OPT = /^yes,? i trust this folder$/i;
const TRUST_WAIT = Number(process.env.CCBOARD_TRUST_MS || 60000);    // 机器忙时 Claude Code 起得慢，多等一会儿
// 首次启动向导（11/15 23:19 Khalil：「每次总管他们新开窗口都会出现这种情况……我不想自己手动进去点」）。
// Claude Code 每次 /logout、/login 都把 ~/.claude.json 的 hasCompletedOnboarding 清成 false；到有人把向导走完之前，
// 新起的每个 claude（新任务、恢复归档）都先走一遍：Welcome + 选主题 → [选登录方式] → Security notes → [终端设置] → 信任框。
// 11/15 22:10–22:26 一共 5 个恢复出来的窗口卡在「选主题」上。只认下面三屏，每屏要屏幕上写死的几句话同时出现；
// 「选登录方式」「贴授权码」「API key」一概不碰（11/15 拿临时配置目录实测：在「选登录方式」回车会真的开始一次 OAuth 登录）。
// 选主题回车 = 接受光标所在那项（已有主题时光标就在它上面）；终端设置回车 = 改他的终端配置，所以按 Esc 跳过。
const ONBOARD = [
  { id: 'theme',          key: 'Enter',  all: [/Let's get started\./, /Choose the text style that looks best with your terminal/] },
  { id: 'security',       key: 'Enter',  all: [/Security notes:/, /Claude can make mistakes/] },
  { id: 'terminal-setup', key: 'Escape', all: [/Use Claude Code's terminal setup\?/, /No, maybe later/] },
];
async function autoTrust(name) {
  const end = Date.now() + TRUST_WAIT;
  const pressed = new Map();                   // 向导每一屏：按过几次、最近一次的时间。同一屏最多按 3 次，按完等 1.5 秒看它换屏
  while (Date.now() < end) {
    await sleep(400);
    const cap = await tmuxFor(name, ['capture-pane', '-p', '-t', name]);
    if (!cap.ok) return { ok: false, why: 'gone' };
    if (/bypass permissions on|\? for shortcuts/i.test(cap.out)) return { ok: true, why: 'no-dialog' };   // 已经到输入框了：这次没问
    const ob = ONBOARD.find((s) => s.all.every((re) => re.test(cap.out)));
    if (ob) {
      const p = pressed.get(ob.id) || { n: 0, at: 0 };
      if (p.n >= 3) return { ok: false, why: 'onboarding-stuck' };
      if (Date.now() - p.at < 1500) continue;
      const r = await tmuxFor(name, ['send-keys', '-t', name, ob.key]);
      pressed.set(ob.id, { n: p.n + 1, at: Date.now() });
      console.log(`onboard ${new Date().toISOString()} ${name} ${ob.id} ${ob.key} ${r.ok ? 'ok' : 'fail ' + r.err}`);
      continue;
    }
    const d = parseDialog(cap.out);
    if (!d) continue;
    const i = d.options.findIndex((o) => TRUST_OPT.test(o));
    if (i < 0) return { ok: false, why: 'other-dialog' };
    const r = await answerDialog(name, i, d.options[i]);
    console.log(`trust ${new Date().toISOString()} ${name} ${r.ok ? 'yes' : 'fail ' + r.error}`);
    return { ...r, why: 'answered' };
  }
  return { ok: false, why: 'timeout' };
}

// Droid 的「信任这个文件夹」（11/27 真 Droid 1.23.0 截下来的样子）：
//   │ Trust this folder? / │ <路径> / > 1. Trust this folder / 2. Exit without trusting / Enter to confirm · Esc to exit
// 光标默认在 1，回车 = 信任。三句同时在屏幕上、光标正停在「1. Trust this folder」上才按一次 Enter；别的屏一个键都不按，照旧留给他在卡片上选。
// 点之前它不写会话记录，所以认领到记录 = 已经过了这一屏，不用再看
const DROID_TRUST = [/Trust this folder\?/, /^[\s│┃]*>\s*1\.\s*Trust this folder[\s│┃]*$/m, /Exit without trusting/];
const droidTrustScreen = (t) => DROID_TRUST.every((re) => re.test(String(t || '')));
// 按完回车隔 1.5 秒再看一眼：还是这一屏（回车没被收下）就再按，最多按 3 次，每次都记一行日志
const DROID_TRUST_TRIES = 3, DROID_TRUST_RECHECK = 1500;
async function autoTrustDroid(name) {
  const end = Date.now() + TRUST_WAIT;
  let n = 0;
  while (Date.now() < end && n < DROID_TRUST_TRIES) {
    await sleep(n ? DROID_TRUST_RECHECK : 400);
    if (!Object.hasOwn(droids, name) || droids[name].file) return { ok: true, why: n ? 'answered' : 'no-dialog' };
    const cap = await tmuxFor(name, ['capture-pane', '-p', '-t', name]);
    if (!cap.ok) return { ok: false, why: 'gone' };
    if (!droidTrustScreen(cap.out)) { if (n) return { ok: true, why: 'answered' }; continue; }
    const r = await tmuxFor(name, ['send-keys', '-t', name, 'Enter']); n++;
    console.log(`trust ${new Date().toISOString()} ${name} droid ${r.ok ? 'yes' : 'fail ' + r.err}${n > 1 ? '（第 ' + n + ' 次）' : ''}`);
    if (!r.ok) return { ok: false, why: 'answered' };
  }
  return { ok: false, why: n ? 'still-dialog' : 'timeout' };
}
// Antigravity 的信任屏只替自动开的窗口点（agySkip 成立的：config 的 antigravityAuto 开着、不是他本人开的）。
// 带了 --dangerously-skip-permissions，agy 1.5.20 在没信任过的文件夹里照样先弹这一屏；任务在屏后面照跑，但屏一直挡着输入框，后续发话和转发都打不进去。
// 信任记在 agy 全局的 settings.json（trustedWorkspaces），总控台不写它的全局设置，所以按屏幕点。他本人开的照旧他自己点
async function autoTrustAgy(name) {
  const end = Date.now() + TRUST_WAIT;
  let n = 0;
  while (Date.now() < end && n < DROID_TRUST_TRIES) {
    await sleep(n ? DROID_TRUST_RECHECK : 400);
    if (!Object.hasOwn(agys, name)) return { ok: false, why: 'gone' };
    const cap = await tmuxFor(name, ['capture-pane', '-p', '-t', name]);
    if (!cap.ok) return { ok: false, why: 'gone' };
    if (!agyTrustScreen(cap.out)) { if (n) return { ok: true, why: 'answered' }; if (/\? for shortcuts/.test(cap.out)) return { ok: true, why: 'no-dialog' }; continue; }
    const cap2 = await tmuxFor(name, ['capture-pane', '-p', '-t', name]);   // 按之前再抓一次：两次之间屏幕换了（别的框、他在打字），就这一轮不按
    if (!cap2.ok) return { ok: false, why: 'gone' };
    if (!agyTrustScreen(cap2.out)) continue;
    const r = await tmuxFor(name, ['send-keys', '-t', name, 'Enter']); n++;
    console.log(`trust ${new Date().toISOString()} ${name} agy ${r.ok ? 'yes' : 'fail ' + r.err}${n > 1 ? '（第 ' + n + ' 次）' : ''}`);
    if (!r.ok) return { ok: false, why: 'answered' };
  }
  return { ok: false, why: n ? 'still-dialog' : 'timeout' };
}
// 调用方不等它（卡片先出来），没点成只能靠日志看出来；返回值照旧不交给调用方
function trustAgyNoted(name) {
  const fail = (why) => console.log(`trust ${new Date().toISOString()} ${name} agy fail ${String(why).replace(/\s+/g, ' ').slice(0, 200)}`);
  autoTrustAgy(name).then((t) => { if (!t || !t.ok) fail(t && t.why); }, (e) => fail((e && e.message) || e));
}
const SAFE_ARG = /^[\w.\-:\[\]\/]{1,64}$/;
// 新任务不问「放哪个文件夹」（Khalil 11/12：「我也懒得去管……你就应该自己很聪明的去找应该在哪个项目文件夹，甚至新开一个文件夹」）。
// 会话一律开在主目录：共用的记忆和规矩只有在这里才读得到，它靠这些才找得对项目。再附下面这一段让它自己定文件夹；
// 包在 system-reminder 里，cleanPrompt 会把它滤掉，卡片上「你」那一行只显示他说的话。
const FOLDER_NOTE = '\n\n<system-reminder>这条任务是从总控台新建的，工作目录是主目录。用户没有指定文件夹，也不想被问放在哪里。请自己判断它属于哪个现有项目（先查记忆和 ~/Projects 下的文件夹），在那个项目的文件夹里做；是全新的东西就在 ~/Projects 下新建一个文件夹。不要把工程文件直接放在主目录。</system-reminder>';
const sameDir = (a, b) => { try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return a === b; } };
async function newSession(prompt, cwd, opt = {}) {
  let dir = String(cwd || '~').trim().replace(/^~(?=$|\/)/, HOME);
  if (!path.isAbsolute(dir)) dir = path.join(HOME, dir);
  try { if (!fs.statSync(dir).isDirectory()) throw new Error(); } catch { return { ok: false, error: '没有这个文件夹：' + dir }; }
  if (opt.provider === 'droid') return newDroid(prompt, dir, opt);
  if (opt.provider === 'antigravity') return newAgy(prompt, agyDir(dir), opt);
  if (opt.provider === 'codex' && !CONFIG.codex) return { ok: false, error: 'Codex 没有打开（config.json 的 codex）' };
  const provider = opt.provider === 'codex' ? 'codex' : 'claude';
  if (opt.codeMode === true && provider !== 'claude') return { ok: false, error: 'Code Mode 只有 Claude Code 有' };   // 报错不忽略：悄悄不开，调用方会以为开了（和写错档位同一个理由）
  const model = String(opt.model || '').trim(), effort = String(opt.effort || '').trim();
  if ((model && !SAFE_ARG.test(model)) || (effort && !SAFE_ARG.test(effort))) return { ok: false, error: '模型或强度的写法不对' };
  const gem = provider === 'claude' && isGemini(model);   // 选了 Gemini 模型：外壳还是 Claude Code，经 claude-gemini 脚本起。下面三样不接：报错不忽略（悄悄丢掉，调用方会以为生效了）
  if (gem) {
    if (!CONFIG.gemini) return { ok: false, error: 'Gemini 没有打开（config.json 的 gemini）' };
    if (!fs.existsSync(CONFIG.gemini)) return { ok: false, error: '找不到 claude-gemini 脚本：' + CONFIG.gemini };
    if (effort) return { ok: false, error: 'Gemini 模型没有强度这一项（用档位开窗口时档位会带强度，Gemini 别带档位）' };
    if (opt.account) return { ok: false, error: 'Gemini 模型不用 Claude 的账号' };
    if (opt.codeMode === true) return { ok: false, error: 'Code Mode 只有 Claude 的模型有' };
  }
  let acct = null;                                    // 选了账号：只认 config 里登记过、钥匙串里有 token 的
  let want = opt.account || (provider === 'claude' && !gem ? CONFIG.defaultAccount : '');   // 没选：config 有 defaultAccount 就用它（照样要钥匙串里有 token），没有才是钥匙串当前登录的号
  // 他从界面（含手机远程）新建、没明说账号的（「默认」、⌘T）：默认号这周或这 5 小时的读数到了 accountFallback.at 才退回 accountFallback.to（11/22）。
  // 只认带 Origin 的界面请求（opt.fromUi）：接口不带 account 的照旧开默认号（总管 4c：「保持现状」）；明说了账号的一律照明说的。
  // 退回的号钥匙串里没 token、或它自己也到了 toMax：照旧开默认号，不因为退不了就不开
  let fell = null, picked = null, autoHard = null, pickSeq = 0;   // autoHard：Auto 因为硬线一个都不派（照旧开默认号，也不再走 accountFallback）
  // accountAuto（12/20）：没明说账号的 Claude 新任务按 order 挑第一个没到线的号，代替下面的 defaultAccount + accountFallback。
  // 只管他本人从界面（含手机远程）开的；api: true 时别的窗口经接口开、没带 account 的也挑。明说了账号的一律照明说的。
  // 挑不出（号表还没读完、一个有 token 的都没有、全都到线而能兜底的只剩过了硬线的号）就照旧走下面那条。名字别叫 autoOn：模块里已有一个 autoOn()（自动续跑开关，审稿小事）
  const acctAuto = !opt.account && provider === 'claude' && !gem && CONFIG.accountAuto && (opt.fromUi === true || CONFIG.accountAuto.api);
  if (acctAuto && !acctLoaded) { try { await refreshAccounts(); } catch (e) { console.log(`account ${new Date().toISOString()} - accountAuto 等号表没等到：${e.message}`); } }   // Codex 审稿第 1 条：刚起的服务号表还空着，不等就会绕过 Auto（钥匙串每个号限时 5 秒）
  if (acctAuto) {
    const p = autoPick(); pickSeq = ++autoSeq;   // 挑号的先后：开完的先后可能反过来（Codex 第五轮第 3 条）
    if (p.id) { want = p.id; picked = p; }
    else if (!acctLoaded) console.log(`account ${new Date().toISOString()} - accountAuto 先不挑：服务刚起，钥匙串的号表还没读完，照旧开 ${want || '钥匙串当前登录的号'}`);   // 审稿第 7 条：别说成「没 token」，把人引去查钥匙串
    else if (p.allOver) { autoHard = p; console.log(`account ${new Date().toISOString()} - Auto 挑号：全都到线${nrd(p)}、能兜底的只剩过了硬线${nrd(p)}的号，照旧开 ${want || '钥匙串当前登录的号'}`); }   // note 等开成了再写（复审第 4 条）
    else console.log(`account ${new Date().toISOString()} - accountAuto 一个号都挑不出来（${p.skipped.map((x) => x.id + ' ' + x.why).join('，')}），照旧开 ${want || '钥匙串当前登录的号'}`);
  }
  if (!picked && !autoHard && want && !opt.account && opt.fromUi === true && provider === 'claude' && CONFIG.accountFallback) {
    const d = pickDefault(CONFIG.defaultAccount, CONFIG.accountFallback, LIMITS.claude, Date.now()), kw = (k) => (k === 'week' ? '周' : '5 小时');
    const to = d.from ? acctList.find((a) => a.id === d.id) : null;
    if (to && to.ready) { want = d.id; fell = d; }
    else if (d.from) console.log(`account ${new Date().toISOString()} - 默认号 ${d.from} ${kw(d.key)}额度 ${d.used}%，该退回 ${d.id}，但它${to ? '钥匙串里没有 token' : '还不在号表里'}，照旧开 ${d.from}`);
    else if (d.blocked) {
      const b = d.blocked, s = `默认号 ${CONFIG.defaultAccount} ${kw(b.key)}额度 ${b.used}%，该退回的 ${b.to} ${kw(b.toKey)}额度也到了 ${b.toUsed}%（线 ${CONFIG.accountFallback.toMax}%），照旧开 ${CONFIG.defaultAccount}`;
      console.log(`account ${new Date().toISOString()} - ${s}`); noteOnce('blocked|' + b.key + '|' + b.resetsAt, s, CONFIG.accountFallback.note);
    }
  }
  if (want && provider === 'claude') {
    acct = acctList.find((a) => a.id === String(want));
    if (!acct) return { ok: false, error: '没有这个账号：' + String(want).slice(0, 40) };
    if (!acct.ready) return { ok: false, error: '钥匙串里还没有「' + acct.name + '」的 token' };
  }
  const files = await cleanFiles(opt.files);
  let text = (prompt || '').trim();
  if (files.length) text = (text ? text + '\n\n' : '') + '附件（先看这些文件再开始）：\n' + files.join('\n');
  const shown = text;                                 // 卡片上显示的那一份，不带下面附的那段
  const pin = opt.project ? pinnable(opt.project.key, opt.project.name) : null;   // 在哪一列的列头开的；核不过就当右上角开的
  if (text && sameDir(dir, HOME)) text += pin ? pinNote(pin) : FOLDER_NOTE;   // 明确指定了别的文件夹（界面上已经没有这一格，接口还认）就不附
  let name = newName(), cl = null, gemMk = null;
  const nm = provider === 'claude' && await claudeHasName() ? pickName(dir) : null;   // ListAgents 里的名字：同样写法、现在没人用的（Codex 没有这个名字；claude 不认 --name 也没有，S2）
  const args = ['-x', '160', '-y', '48', '-c', dir];                // openSession 在它自己那台 tmux 上 new-session -d -s <名字> 加上这些
  const base = args.length;
  if (provider === 'codex') {
    if (!codexBin) return { ok: false, error: '这台机器上没找到 codex 命令' };
    args.push(codexBin); if (model) args.push('-m', model); if (effort) args.push('-c', 'model_reasoning_effort="' + effort + '"');
    if (text) args.push(text);
  } else if (gem) {
    gemMk = (claude) => geminiArgv(model, claude, [...(nm ? ['--name', nm.name] : []), ...(text ? [text] : [])]);   // 没有账号包装、没有 Code Mode：脚本自己设环境，不让 Claude 的登录混进来。--name 在任务原文前面
    args.push(...gemMk(await findClaude()));
  } else {
    cl = [await findClaude()]; if (model) cl.push('--model', model); if (effort) cl.push('--effort', effort);
    if (nm) cl.push('--name', nm.name);                              // 名字在任务原文前面
    if (text) cl.push(text);
    args.push(...wrapLaunch(acct, opt.codeMode === true ? withCodeMode(cl) : cl));   // 没选账号原样不变；选了就在外面包一层读钥匙串的 zsh。Code Mode 套在这一层里面
  }
  let r = await openSession(name, args);             // 每个窗口一台 tmux（P0-0）
  if (r.gone && cl) { args[args.length - cl.length] = await refindClaude(name); name = newName(); r = await openSession(name, args); }   // 一开就退了：重开一次。claude 那段总在 argv 最后（选号的 zsh、Code Mode 的 env 都包在它外面），只换它的路径
  if (r.gone && gemMk) { args.length = base; args.push(...gemMk(await refindClaude(name))); name = newName(); r = await openSession(name, args); }   // Gemini 窗口同样重开一次
  if (!r.ok) return r.gone ? { ok: false, error: gem ? GONE_GEM_MSG : cl ? claudeGoneMessage(args[args.length - cl.length]) : '会话一开就退了' } : r;
  launches.set(name, { at: Date.now(), prompt: shown, cwd: dir, provider });
  const kwOf = (k) => (k === 'week' ? '周' : k === 'five_hour' ? '5 小时' : '');
  const skipText = (p) => p.skipped.map((x) => x.why === 'token' ? `${x.id} 钥匙串里没读到 token` : x.why === 'noread' ? `${x.id} 读不到周额度（硬线号，读不到不派）` : `${x.id} ${kwOf(x.why)} ${x.used}%（线 ${x.line}%${x.hard ? '，硬线' : ''}）`).join('，');
  if (acct) console.log(`account ${new Date().toISOString()} ${name} ${acct.id}${opt.account ? '' : picked ? ' auto' : ' default'}${fell ? ` fallback ${fell.from} ${fell.key} ${fell.used}%` : ''}${picked && picked.skipped.length ? ` skip ${picked.skipped.map((x) => x.why === 'token' || x.why === 'noread' ? x.id + ' ' + x.why : `${x.id} ${x.why} ${x.used}%`).join(' ')}${picked.allOver ? ' all-over' : ''}` : ''}`);
  // 挑到 order 第一个以外的号、或全都到线：往 accountAuto.note 追加一行给总管看；同一个号、同一个让它跳过的额度窗口只写一次
  // 先后号不比上次大（并发时先挑、后开完的那张）：跳过、兜底、恢复的 note 都不写，记账也不动，不然 note 停在过时的状态上（Droid 审第 3 条）
  const ap = picked || autoHard, tr = ap ? autoTrack(autoSt, ap, CONFIG.accountAuto.order, pickSeq) : null;
  const ek = (x) => x.id + ':' + x.why + ':' + (x.backAt || '') + ':' + (autoEp.get(x.id) || 0);   // 去重键带「这个号第几轮」：读不到没有回来的时刻，恢复以后再读不到、再恢复，键不变就漏写（Droid 审第 2 条）
  if (tr && tr.fresh && picked && picked.skipped.length) {
    const back = picked.skipped.filter((x) => x.backAt).map((x) => x.backAt).sort((a, b) => a - b)[0];   // 跳过的号里最早「所有过线窗口都重置」的那一刻：过了它，新任务自己回到前面的号
    noteOnce('auto|' + picked.id + '|' + picked.skipped.map(ek).join(','),
      picked.allOver ? `Auto 挑号：${skipText(picked)}，全都到线${nrd(picked)}，新任务从 ${name} 起开在剩得最多的 ${picked.id}（开出来可能会卡额度）`
        : `Auto 挑号：${skipText(picked)}，新任务从 ${name} 起开在 ${picked.id}${back ? `；${hmOf(back)} 起有号重置，之后的新任务自己回到前面的号` : ''}`,
      CONFIG.accountAuto.note);
  }
  if (tr && tr.fresh && autoHard) noteOnce('autohard|' + autoHard.skipped.map(ek).join(','),
    `Auto 挑号：${skipText(autoHard)}，全都到线${nrd(autoHard)}、能兜底的只剩过了硬线${nrd(autoHard)}的号，新任务从 ${name} 起照旧开 ${acct ? acct.id : '钥匙串当前登录的号'}`, CONFIG.accountAuto.note);   // 开成了才写，写的是真开在哪（复审第 4 条）
  if (tr) {   // 号恢复了也写一行；记账规则见 accounts.mjs 的 autoTrack。写进去了才从记账里删、这个号进下一轮
    autoSt = tr;
    for (const [id, at] of autoSt.back) if (noteOnce('autoback|' + id + '|' + (at || '') + '|' + (autoEp.get(id) || 0), `Auto 挑号：${id} 的额度回到线下了，新任务从 ${name} 起又会挑它`, CONFIG.accountAuto.note)) { autoSt.was.delete(id); autoEp.set(id, (autoEp.get(id) || 0) + 1); }
  }
  if (fell) noteOnce(fell.from + '|' + fell.key + '|' + fell.resetsAt, `默认号 ${fell.from} ${fell.key === 'week' ? '周' : '5 小时'}额度 ${fell.used}%（到了 ${CONFIG.accountFallback.at}%），新任务从 ${name} 起开在 ${fell.id}；${hmOf(fell.resetsAt)} 重置后回到 ${fell.from}`, CONFIG.accountFallback.note);
  const codeMode = provider === 'claude' && opt.codeMode === true;
  if (codeMode) console.log(`codemode ${new Date().toISOString()} ${name} new on`);
  if (gem) console.log(`gemini ${new Date().toISOString()} ${name} new ${model}`);
  if (nm) console.log(`name ${new Date().toISOString()} ${name} ${rpName(nm.name)} new ${nm.how}`);   // 名字过一遍 rpName：本机 /rename 起的名字里有换行也拆不出假日志行（11/24 返修 S4）
  if (pin) { pins[name] = { ...pin, at: Date.now() }; savePins(); }
  if (provider === 'codex') { agents[name] = { cwd: dir, at: Date.now(), prompt: shown, sid: null, rollout: null, model, effort }; saveAgents(); }
  else if (CONFIG.autoTrust) autoTrust(name).catch(() => {});   // config 里打开就替他点，开在哪个文件夹都一样；不等它，卡片先出来
  return { ok: true, name, ...(nm ? { claudeName: nm.name } : {}), project: pin, account: acct ? acct.id : null, codeMode, ...(gem ? { gemini: model } : {}), ...(fell ? { fallback: { from: fell.from, key: fell.key, used: fell.used } } : {}), ...(picked ? autoReply(picked) : autoHard ? autoReply(autoHard, true) : {}) };
}
// Droid 新窗口：droid --cwd <文件夹> [--auto low|medium] [--settings <文件>] -- "<任务>"（任务前一律加 --：以 - 开头的任务不会被当成参数）。不接的一律报错、不开（悄悄丢掉，调用方会以为生效了；和写错档位同一个理由）
// 模型和强度：交互版 droid 没有 -m / -r，只能写进 --settings 的文件（只在这个进程里合进它的设置）。model 要在 droid exec --help 的清单里，effort 要是这个模型认的（droidPick）
function droidReject(o) {
  if (!CONFIG.droid) return 'Droid 没有打开（config.json 的 droid）';
  for (const [k, what] of [['tier', '档位'], ['account', '账号'], ['brief', '派活单']]) if (o[k] != null && o[k] !== '') return 'Droid 不接' + what + '（' + k + '）';
  if (o.codeMode != null && o.codeMode !== false) return 'Code Mode 只有 Claude Code 有';
  if (o.auto != null && o.auto !== '' && o.auto !== 'low' && o.auto !== 'medium') return 'Droid 的 auto 只能是 low 或 medium';
  const pk = droidPick({ model: o.model, effort: o.effort }, droidModels);
  return pk.ok ? '' : pk.error;
}
async function newDroid(prompt, dir, opt) {
  const bad = droidReject(opt); if (bad) return { ok: false, error: bad };
  if (!droidBin) return { ok: false, error: '这台机器上没找到 droid 命令' };
  const pk = droidPick({ model: opt.model, effort: opt.effort }, droidModels);
  const files = await cleanFiles(opt.files);
  let text = (prompt || '').trim();
  if (files.length) text = (text ? text + '\n\n' : '') + '附件（先看这些文件再开始）：\n' + files.join('\n');
  const shown = text;
  const pin = opt.project ? pinnable(opt.project.key, opt.project.name) : null;
  if (text && sameDir(dir, HOME)) text += pin ? pinNote(pin) : FOLDER_NOTE;
  const name = newName(), at = Date.now();
  const settings = pk.model || pk.effort ? path.join(DROID_SET_DIR, name + '.json') : null;
  if (settings) try { writeDroidSettings(settings, pk); } catch (e) { return { ok: false, error: '写不了 Droid 的设置文件：' + (e.code || e.message) }; }
  const r = await openSession(name, ['-x', '160', '-y', '48', '-c', dir, droidBin, '--cwd', dir, ...(opt.auto ? ['--auto', opt.auto] : []), ...(settings ? ['--settings', settings] : []), ...(text ? ['--', text] : [])]);
  if (!r.ok) { if (settings) fs.rmSync(settings, { force: true }); return r.gone ? { ok: false, error: '会话一开就退了' } : r; }
  launches.set(name, { at, prompt: shown, cwd: dir, provider: 'droid' });
  if (pin) { pins[name] = { ...pin, at: Date.now() }; savePins(); }
  droids[name] = { cwd: dir, at, prompt: shown, sid: null, file: null, auto: opt.auto || null, ...(settings ? { model: pk.model || null, effort: pk.effort || null, settings } : {}) }; saveDroids();
  console.log(`droid ${new Date().toISOString()} ${name} new auto=${opt.auto || '-'} model=${pk.model || '-'} effort=${pk.effort || '-'}`);
  if (CONFIG.autoTrust) autoTrustDroid(name).catch(() => {});   // 和 Claude 一样不等它，卡片先出来
  return { ok: true, name, project: pin, account: null, codeMode: false, ...(opt.auto ? { auto: opt.auto } : {}), ...(pk.model ? { model: pk.model } : {}), ...(pk.effort ? { effort: pk.effort } : {}) };
}

// Antigravity 新窗口：agy [--model <id>] --settings <本窗口的设置文件> [-i "<任务>"]。任务原文照他写的，不附 FOLDER_NOTE（开在 ~/Projects，见 agyDir）
async function openAgy(name, dir, { model, text, cid, skip } = {}) {
  const settings = agySetFile(name);
  try { fs.mkdirSync(AGY_DIR, { recursive: true }); fs.writeFileSync(settings, JSON.stringify(agySettings(process.execPath, path.join(DIR, 'agy.mjs'), agyTapFile(name)))); }
  catch (e) { return { ok: false, error: '写不了 agy 的设置文件：' + (e.code || e.message) }; }
  const r = await openSession(name, ['-x', '160', '-y', '48', '-c', dir, ...agyArgs({ bin: agyBin, model, settings, text, cid, skip })]);
  if (!r.ok) dropAgyFiles(name);
  return r;
}
async function newAgy(prompt, dir, opt) {
  if (!CONFIG.antigravity) return { ok: false, error: 'Antigravity 没有打开（config.json 的 antigravity）' };
  const bad = agyReject(opt, agyHuman(opt.human), agyModels && agyModels.ids); if (bad) return { ok: false, error: bad };
  if (!agyBin) return { ok: false, error: '这台机器上没找到 agy 命令' };
  const auto = opt.human !== true, name = newName();   // auto：不是他本人开的（agySkip 成立的那种），过机械上限、计数；他本人开的不查不数
  const capNo = auto ? agyAutoGate() : ''; if (capNo) { console.log(`agy ${new Date().toISOString()} - reject cap ${capNo}`); return { ok: false, error: capNo }; }
  if (auto) agyHold(name, { prompt: '', cwd: dir });   // 数和占位都在第一个 await 之前
  const files = await cleanFiles(opt.files);
  let text = (prompt || '').trim();
  if (files.length) text = (text ? text + '\n\n' : '') + '附件（先看这些文件再开始）：\n' + files.join('\n');
  const pin = opt.project ? pinnable(opt.project.key, opt.project.name) || null : null;   // 钉住：和 newSession 同一个规矩（写法不同是为了不和改坏版 pin-trusts-client 的原文撞）
  const model = String(opt.model || '').trim();
  const at = Date.now();
  agys[name] = { cwd: dir, at, prompt: text, cid: null, file: null, model: model || null, opening: true, ...(auto ? { auto: true } : {}) };   // 占位：开窗口这两秒里闸也认得出它
  const skip = agySkip(opt.human);
  const r = await openAgy(name, dir, { model, text, skip });
  if (!r.ok) { delete agys[name]; agyUnhold(name); return r.gone ? { ok: false, error: '会话一开就退了' } : r; }
  launches.set(name, { at, prompt: text, cwd: dir, provider: 'antigravity', ...(auto ? { auto: true } : {}) });
  if (pin) { pins[name] = { ...pin, at }; savePins(); }
  if (agys[name]) delete agys[name].opening; saveAgys();
  console.log(`agy ${new Date().toISOString()} ${name} new model=${model || '-'}${skip ? ' auto' : ''}`);
  if (skip) trustAgyNoted(name);   // 自动开的才替它点信任屏；不等它，卡片先出来
  return { ok: true, name, project: pin, account: null, codeMode: false, ...(model ? { model } : {}) };
}
// 退回时让总管知道（总管 khalil-4c 11/22 要的）：config 的 accountFallback.note 写了文件就追加一行。同一件事（同一个号、同一个额度窗口）只写一次（只记在内存：服务重启后可能再写一次）。
// 试验服务只往它自己的数据目录里写：拿真 config 拷贝起的试验服务不能往总管的 fyi.md 写假记录（11/22 审查）
const fellNoted = new Set();
const autoEp = new Map();   // 号 → 第几轮（每写一次「恢复」加一），进 note 的去重键
const nrd = (p) => (p.skipped.some((x) => x.why === 'noread') ? '或读不到' : '');   // 有号读不到时别只说「到线」（Droid 审第 5 条）
let autoSt = { was: new Map(), seq: 0 }, autoSeq = 0;   // Auto 挑号的恢复记账（autoTrack）；autoSeq 给每次挑号编先后
const hmOf = (ms) => { const d = new Date(ms), z = (n) => String(n).padStart(2, '0'); return `${d.getMonth() + 1}/${d.getDate()} ${z(d.getHours())}:${z(d.getMinutes())}`; };
// file：写到哪（accountFallback.note 或 accountAuto.note）；没写就不记
function noteOnce(k, text, file) {
  if (!file || READONLY || fellNoted.has(k)) return true;   // 回 true = 不用再试（写进去了、早写过、不用写）
  if (SANDBOX && !path.resolve(file).startsWith(path.resolve(DATA) + path.sep)) { fellNoted.add(k); console.log(`account ${new Date().toISOString()} - 试验服务只往自己的数据目录里写退回记录，不写 ${file}`); return true; }
  try { fs.appendFileSync(file, `- ${hmOf(Date.now())} 总控台：${text}\n`); fellNoted.add(k); return true; } catch (e) { console.log(`account ${new Date().toISOString()} - 退回的记录写不进 ${file}：${e.code || e.message}（下次再试）`); return false; }   // 写进去了才算记过（Codex 审稿第 5 条）
}
// 应答里怎么说 Auto 挑的号：auto 一栏给界面和调用方看跳过了谁、为什么；跳过的号里有带读数的，再带一个和 accountFallback 一样的 fallback（取第一个有读数的），界面现成的提示条（「主号周额度用了 100%，这个任务开在了备用2」）直接用
function autoReply(p, held = false) {
  const back = p.allOver ? p.skipped.filter((x) => x.backAt).map((x) => x.backAt).sort((a, b) => a - b)[0] : 0;   // 全都到线：最早有号回来的那一刻，界面提示条说「最早几点有号恢复」（4c 12/20）
  const out = { auto: { skipped: p.skipped.map((x) => ({ id: x.id, why: x.why, ...(x.used !== undefined ? { used: x.used, line: x.line } : {}), ...(x.hard ? { hard: true } : {}) })), ...(p.allOver ? { allOver: true } : {}), ...(held ? { held: true } : {}), ...(back ? { back } : {}) } };
  if (held) return out;   // 能兜底的只剩过了硬线的号、照旧开了默认号：不是「从哪个号退到哪个号」，不带 fallback
  const f = p.skipped.find((x) => x.why !== 'token' && x.why !== 'noread' && x.id !== p.id);   // 没 token 的没有读数，提示条说不出「用了多少」，从第一个有读数的算起；全都到线兜底兜回它自己时不算「退」
  if (f) out.fallback = { from: f.id, key: f.why, used: f.used };
  return out;
}

// 新开的会话如果卡在「是否信任这个文件夹」，界面上给一个确认按钮
async function pendingLaunches() {
  // 待处理 = 我们这个 tmux 里有、但还没作为会话出现在墙上的（多半卡在开工前的选择框）
  const out = [];
  const onWall = new Set(allSessions.filter((x) => x.tmux).map((x) => x.tmux));
  for (const k of [...launches.keys()]) if (!panes.some((p) => p.name === k)) launches.delete(k);
  for (const k of [...dupPanes.keys()]) if (!panes.some((p) => p.name === k)) dupPanes.delete(k);
  for (const pane of panes) {
    if (onWall.has(pane.name)) { launches.delete(pane.name); continue; }
    if (offHas(pane)) continue;                                 // 确定不在的 Droid / Antigravity 窗格（那台一直超时、pid 已死）：不当成「启动中」
    if (agents[pane.name] && !CONFIG.codex) continue;           // codex 没打开：以前起的 Codex 窗格不当成「启动中」
    if (droids[pane.name] && !CONFIG.droid) continue;
    if ((agys[pane.name] || fs.existsSync(agyTapFile(pane.name))) && !CONFIG.antigravity) continue;   // 登记丢了、只剩 tap 的 agy 窗格同样不当成「启动中」
    const L = launches.get(pane.name) || { at: pane.created, prompt: '', cwd: pane.cwd };
    const cap = await tmuxAt(pane.sock, ['capture-pane', '-p', '-t', pane.name]);
    const screen = cap.ok ? cap.out : '';
    out.push({ name: pane.name, prompt: L.prompt, cwd: L.cwd, at: L.at, provider: L.provider || (agents[pane.name] ? 'codex' : droids[pane.name] ? 'droid' : agys[pane.name] ? 'antigravity' : 'claude'), dialog: Object.hasOwn(droids, pane.name) ? parseDroidDialog(screen) : askScreenOn(pane.name, screen) ? null : parseDialog(screen),   // AskUserQuestion 不读成半张框（12/1 第二次审查 2；判法和 answerRoute 同一个）
      screen: Date.now() - L.at > 20000 ? screenLines(screen, 12) : '', ...(dupPanes.has(pane.name) ? { dup: dupPanes.get(pane.name).keep } : {}) });   // dup：同一段对话的重复份，领回的是 dup 这个窗格
  }
  return out;
}

// ───────────── 循环 ─────────────

let pending = [], pendN = 0, pendDone = 0;
// /api/new 开完当场算一次「启动中」（不等 4 秒的 slowLoop）。两份交错时晚开始的赢：先开始、后算完的那份（没看到新窗格）不盖掉新的
async function refreshPending() { const n = ++pendN; const p = await pendingLaunches(); if (n > pendDone) { pendDone = n; pending = p; } }
// park:start ── 闲窗口停放：影子阶段（12/13）──
// 内存压力 2、4 档时，每 PARK_TICK_MS 把墙上的会话过一遍停放条件（park.mjs 的 parkRound），只写日志：会停谁（park-shadow … would）、为什么不停（… hold）。
// 这一段只读：不停进程、不打字、不写归档条目、不改转发和判官的答案，也没有钩子健康检查（那是真停放阶段的事）。test/park.test.mjs 按源码核这一段里没有那些入口。
// 开关是 config.json 的 autoPark：'shadow' 跑影子；'on' 还没实现，也按 shadow 跑；别的值、没写都是 off。PARK_CFG_MS 热读一次，改了不用重启。
// 只多写两份文件：waiton.json（小模型答的「在等谁」）和 park-scan.json（定时扫描的续扫位置），都是先写临时文件再 rename。
const PARK_TICK_MS = (SANDBOX && Number(process.env.CCBOARD_PARK_TICK_MS)) || 60000;
const PARK_CFG_MS = 10000;
const PARK_SUB_MS = 24 * 3600000;           // 「闲下来通知」的订阅一天没清掉就不算了
let parkCfg = { at: 0, v: { mode: 'off', peer: false }, desc: 'off', onNoteAt: 0 };   // 起点当作 off（同 kwCfg）：没写 autoPark 的机器启动时不多记一行（「写坏的 config 只有一行说明」）
function parkConf() {
  const now = Date.now();
  if (now - parkCfg.at < PARK_CFG_MS) return parkCfg.v;
  let v = { mode: 'off', peer: false }, raw, why = '';
  if (CONFIG_OK) try {
    const c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (c && typeof c === 'object' && !Array.isArray(c)) { raw = c.autoPark; v = { mode: parkMode(raw), peer: c.parkWaitingPeer === true }; }
  } catch (e) { why = '（读不了或写错：' + e.message + '）'; }
  const desc = v.mode + (v.peer ? '、parkWaitingPeer' : '') + why;
  if (desc !== parkCfg.desc || (!parkCfg.at && raw !== undefined)) console.log(`config ${new Date(now).toISOString()} autoPark → ${desc}`);   // 第一次读：写了 autoPark 就记（写错的 "ON" 也看得到按 off）；没写、默认 off 不记
  let onNoteAt = parkCfg.onNoteAt;
  if (raw === 'on' && now - onNoteAt >= 86400000) { onNoteAt = now; console.log(`config ${new Date(now).toISOString()} autoPark 写的是 on：真停放还没实现，按 shadow 跑`); }
  parkCfg = { at: now, v, desc, onNoteAt }; return v;
}
const WAITON_FILE = path.join(DATA, 'waiton.json');
const PARK_SCAN_FILE = path.join(DATA, 'park-scan.json');
const waitOn = new Map();       // sid → { at: 那次交付的 resultAt, v: 'pending' | peer | time | external | unknown, why, failAt, seen }
const parkScan = new Map();     // sid → scanTimers 的续扫位置和计数
const parkLoad = (file, keep) => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (j && typeof j === 'object' && !Array.isArray(j)) for (const [k, x] of Object.entries(j)) if (SID_RE.test(k) && x && typeof x === 'object') keep(k, x); } catch {} };
parkLoad(WAITON_FILE, (k, x) => { if (typeof x.at === 'string' && WAIT_ONS.includes(x.v)) waitOn.set(k, { at: x.at, v: x.v, why: String(x.why || '').slice(0, 120), failAt: Number(x.failAt) || 0, seen: Date.now() }); });
parkLoad(PARK_SCAN_FILE, (k, x) => { if (typeof x.file === 'string' && Number.isFinite(x.off)) parkScan.set(k, { ...x, seen: Number(x.seen) || Date.now() }); });
function parkSave(file, map, skip) {
  if (READONLY) return;
  const out = {}; for (const [k, x] of map) if (!skip || !skip(x)) out[k] = x;
  try { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(out)); fs.renameSync(tmp, file); } catch (e) { console.log(`park ${new Date().toISOString()} 写不进 ${path.basename(file)}：${e.message}`); }
}
// 问小模型「它在等谁」：只对判官判成 waiting、别的条件都过了的候选问，同一次交付只问一次。和自动收工共用 judgeBusy（一次只问一个）、同一个号（smallModelLaunch）。
// judgeBusy 在第一个 await 之前同步占住，finally 里放开：中途抛错也不会把自动收工的判官永远挡住。
// 认不出、命令失败：记成 unknown + failAt，隔 JUDGE_RETRY_MS 再问；unknown 不停。
async function askWaitOn(s) {
  judgeBusy = true;
  const at = String(s.resultAt);
  try {
    waitOn.set(s.sid, { at, v: 'pending', why: '', failAt: 0, seen: Date.now() });
    let v = null, err = '';
    try {
      const tr = tracks.get(s.sid), text = (tr && tr.st.result) || s.result, j = judged.get(s.sid), owed = j && j.owed;
      const cmd = process.env.CCBOARD_JUDGE || await findClaude();
      const L = smallModelLaunch(cmd, waitOnArgs());
      if (L.error) err = L.error;
      else {
        const r = await run(L.argv[0], L.argv.slice(1), { input: judgeInput({ title: s.title, prompt: s.prompt, text, earlier: (owed && owed.tail) || '' }), timeout: 90000 });
        v = parseWaitOn(r.out); if (!v) err = r.ok ? '答非所问' : '命令失败：' + failReason(r).text;
      }
    } catch (e) { err = e.message; }
    waitOn.set(s.sid, waitOnRecord(at, v, err, Date.now()));   // 答出 unknown 也记 failAt（park.mjs）
    parkSave(WAITON_FILE, waitOn, (x) => x.v === 'pending');
    console.log(`park-waiton ${new Date().toISOString()} ${s.sid.slice(0, 8)} ${v ? v.on + ' ' + v.why : 'fail ' + err}`);
  } finally { judgeBusy = false; }
}
// 记录旁边的 subagents / workflows 文件夹 30 分钟内有动静：算后台还在跑。读不了（不是「没有」）也算（拿不准就不停）
function parkBgDirs(file, sid) {
  if (!file) return true;
  for (const sub of ['subagents', 'workflows']) {
    try { if (Date.now() - fs.statSync(path.join(path.dirname(file), sid, sub)).mtimeMs < 1800000) return true; }
    catch (e) { if (e.code !== 'ENOENT') return true; }
  }
  return false;
}
// 有没有活着的窗口订了它的「闲下来通知」（apply() 记在 st.idleSubs：收件人写法 → 时刻）
function parkSubscribed(s, live) {
  const now = Date.now(), sock = '/' + s.pid + '.sock';
  for (const x of live) {
    if (x.sid === s.sid) continue;
    const tr = tracks.get(x.sid), subs = tr && tr.st.idleSubs; if (!subs) continue;
    for (const [to, at] of subs) if (now - at < PARK_SUB_MS && (to === s.regName || to === s.title || to === s.sid || to.endsWith(sock))) return true;
  }
  return false;
}
let parkBusy = false, parkLast = { at: 0, key: '', logAt: 0, mode: 'off', pressure: null, skip: null, cands: 0, would: [] };
const parkSeen = new Map();         // sid → 上一次记的结论（kind:code@resultAt）：变了才写一行
const parkPane = new Map();         // sid → 上一次读窗格的时刻（影子不真停：轮着读）
async function watchPark() {
  const cf = parkConf();
  if (cf.mode === 'off' || parkBusy || !panesAt) return;
  parkBusy = true;
  try {
    const now = Date.now(), live = sessions.slice(), iso = new Date(now).toISOString();
    for (const [k, x] of waitOn) if (live.some((s) => s.sid === k)) x.seen = now; else if (now - (x.seen || 0) > JUDGED_KEEP_MS) waitOn.delete(k);
    for (const [k, x] of parkScan) if (live.some((s) => s.sid === k)) x.seen = now; else if (now - (x.seen || 0) > JUDGED_KEEP_MS) parkScan.delete(k);
    let orgN = null, orgBad = false, stand = null;
    const seat = (sid) => { if (!orgN) { try { orgN = orgView().nodes || {}; } catch { orgBad = true; orgN = {}; } } const x = orgN[sid]; return x && ['chief', 'lead', 'head'].includes(x.role) ? x.role : null; };
    const kids = new Map(); for (const x of live) { const by = spawnedBy(x.tmux); if (by && by !== x.sid) kids.set(by, (kids.get(by) || 0) + 1); }
    const chief = chiefNow().sid, kw = kwConf(), kwSids = new Set(kw.on ? kw.sids : []);
    const r = await parkRound({
      mode: cf.mode, now, sessions: live, lastPane: parkPane, deadline: now + PARK_ROUND_MS,
      pressure: () => readVmPressure(),
      skip: () => {
        if (!judgeOn()) return 'judge-off';
        if (smallModelWaits()) return 'accounts-loading';
        if (spawnsBad) return 'spawns-bad';
        if (!standingOn()) return 'standing-unset';                      // C5：常设岗位名单没配，认不出谁是常设的，整轮不判
        stand = standingNow(); if (!stand.ok) return 'standing-bad';
        seat(''); if (orgBad) return 'org-bad';
        return null;
      },
      ctx: (s) => {
        const tr = tracks.get(s.sid), st = tr && tr.st, a = autoArmed.get(s.sid), tap = readTap(s.sid);
        let peerAt = st && st.sentAt || 0; if (st && st.peers) for (const p of st.peers.values()) if (p.last > peerAt) peerAt = p.last;
        return {
          now, tmux: !!s.tmux, watching: now - uiFocusAt < 6000, snoozed: !!snoozes[s.sid], seat: seat(s.sid), chief: s.sid === chief,
          standing: stand && stand.ok ? standingRole(s.sid, stand) : null, keepWarm: kwSids.has(s.sid), kids: kids.get(s.sid) || 0,
          autoArmed: !!(a && a.at === String(s.resultAt)), subscribed: parkSubscribed(s, live), relayPending: relayQ.pendingFor(s.sid), peerAt,
          account: tap && typeof tap.account === 'string' && tap.account ? tap.account : null, cwdOk: !!s.cwd && fs.existsSync(s.cwd),
          bgDirs: parkBgDirs(tr && tr.file, s.sid), judged: judged.get(s.sid) || null, waitOn: waitOn.get(s.sid) || null,
          waitingPeerOn: cf.peer, retryMs: JUDGE_RETRY_MS, timers: undefined,
        };
      },
      scan: async (s, deadline) => { const tr = tracks.get(s.sid); const x = await scanTimers(tr && tr.file, parkScan.get(s.sid), { now: Date.now(), deadline }); if (x.st) parkScan.set(s.sid, { ...x.st, seen: Date.now() }); return x.state; },
      canAsk: () => !judgeBusy,
      askWaitOn: (s) => { askWaitOn(s).catch((e) => console.log(`park-waiton ${new Date().toISOString()} ${s.sid.slice(0, 8)} 出错：${e && e.message}`)); },
      pane: async (s) => {
        const cap = await tmuxFor(s.tmux, ['capture-pane', '-e', '-p', '-t', s.tmux]);
        const pg = await tmuxFor(s.tmux, ['list-panes', '-s', '-t', s.tmux, '-F', 'P #{pane_in_mode}', ';', 'list-clients', '-t', s.tmux, '-F', 'C #{client_activity}']);
        return { ok: cap.ok && pg.ok, out: pg.out, box: cap.ok ? promptEmpty(cap.out) : null };
      },
    });
    parkSave(PARK_SCAN_FILE, parkScan);
    const rk = `${r.pressure}|${r.skip}|${r.cands}|${r.would.length}`;
    if (rk !== parkLast.key || now - parkLast.logAt >= 600000) { parkLast.logAt = now; console.log(`park-round ${iso} pressure=${r.pressure} cands=${r.cands} would=${r.would.length} mode=${r.mode}${r.skip ? ' skip=' + r.skip : ''}`); }
    const note = (s, kind, code, why) => { const k = kind + ':' + code + '@' + s.resultAt; if (parkSeen.get(s.sid) === k) return; parkSeen.set(s.sid, k); console.log(`park-shadow ${iso} ${kind} ${s.sid.slice(0, 8)} ${code} ${why}`); };
    for (const w of r.would) { const j = judged.get(w.s.sid), wo = waitOn.get(w.s.sid); note(w.s, 'would', 'ok', `quiet=${(w.quiet / 3600000).toFixed(1)}h need=${w.s.digest.need} verdict=${j && j.v && j.v.verdict || '-'} on=${wo && j && j.v && j.v.verdict === 'waiting' ? wo.v : '-'}`); }
    for (const h of r.holds) if (h.hold !== 'later') note(h.s, 'hold', h.hold, h.why);
    for (const m of [parkSeen, parkPane]) for (const k of m.keys()) if (!live.some((s) => s.sid === k)) m.delete(k);
    parkLast = { at: now, key: rk, logAt: parkLast.logAt, mode: r.mode, pressure: r.pressure, skip: r.skip, cands: r.cands, would: r.would.map((w) => w.s.sid.slice(0, 8)) };
  } finally { parkBusy = false; }
}
async function parkLoop() {
  try { await watchPark(); } catch (e) { console.error('park', e); }
  setTimeout(parkLoop, PARK_TICK_MS).unref();
}
// /api/state 的 park 字段：本机界面和脚本用；手机端口不给
const parkView = () => ({ mode: parkConf().mode, at: parkLast.at, pressure: parkLast.pressure, skip: parkLast.skip, cands: parkLast.cands, would: parkLast.would });
// park:end
async function slowLoop() {
  try { await refreshTerms(); } catch {}
  try { await refreshPanes(); await resolvePanes(); await refreshPending(); await refreshWaitScreens(); await refreshWaitAsks(); } catch {}
  try { watchRecords(); } catch {}
  pokeState();
  noteRoles(orgSafe());                             // 界面没开着时也记着各窗口的职级：一起退出时按它排接回的先后
  setTimeout(slowLoop, 4000);
}
async function suggestLoop() {
  try { await refreshSuggest(); } catch {}
  try { watchAuto(); } catch (e) { console.error('auto', e); }      // 读完屏幕马上看要不要自动续跑：灰字是它唯一的输入
  try { await watchKeepWarm(); } catch (e) { console.error('kw', e); }   // 总管空闲快到 1 小时：打一句续上缓存
  try { await watchRelay(); } catch (e) { console.error('relay', e); }   // 别的窗口转来的话：对方空下来、输入框空着才打进去
  setTimeout(suggestLoop, SUGGEST_MS);
}
// 各订阅的周额度。Codex 只在 config.json 的 codex 打开时读（和「交给谁」同一个开关）；Claude 永远读，没人取数就是空数组。
// 顶栏写号的名字，和「新任务」的账号下拉同一个来源：config.json 的 accounts。没登记的 id 原样写；没标号的条目 name 是 null
const limitName = (id) => (id ? (CONFIG.accounts.find((a) => a.id === id) || { name: id }).name : null);
// Gemini 是 API 预付余额的估算（limits.mjs 的 geminiLimits）：没有锚点文件就是 null，顶栏不画。单独 try：它坏了不连累 Claude / Codex 那几格
let LIMITS_SEEN = null;   // accountAuto 开着时：取数文件里有过周读数的号（过没过期都算），见 pickAcctAuto 的 seen
let LIMITS = { claude: [], codex: null, gemini: null, agy: null, anthropic: null, aigw: null, droid: null, pin: limitPins([], { pin: CONFIG.limitsPin }) };      // pin：顶栏额度收起时钉住哪几条（limits.mjs 的 limitPins）
// 开了但一次都没读到（没开过 Antigravity 窗口 / 没有 Factory key 也没有锚点）：照样给一格，界面写「—」并在提示里说怎么接上，不让这一格整个不见
const NO_READING = (id, provider) => ({ id, provider, account: null, plan: null, at: null, windows: [], none: true });
// ── 每天用量（顶栏「用量」）──────────────────────────────────────────────
// 几十 GB 的对话记录不能在服务进程里同步读：起一个低优先级子进程（nice 10）跑 usage.mjs scan，它只读新写的部分、把小计写进 USAGE_FILE；
// 这里只读那份小文件出报告。界面打开弹层才会来问，问到了才起扫描；扫描中间也会落盘（报告里 meta.scanning 带进度）。
let usageProc = null, usageStarted = 0, usageEnded = 0, usageErr = '', usageMem = { mtime: 0, size: 0, cache: null };
function usageKick() {
  if (usageProc || Date.now() - usageEnded < USAGE_MIN_MS) return;
  usageStarted = Date.now(); usageErr = '';
  let child;
  try {
    child = spawn('/usr/bin/nice', ['-n', '10', process.execPath, path.join(DIR, 'usage.mjs'), 'scan', '--root', PROJ_DIR, ...(CONFIG.codex ? ['--codex', path.join(CODEX_HOME, 'sessions')] : ['--no-codex']), '--cache', USAGE_FILE], { stdio: ['ignore', 'ignore', 'pipe'] });   // Codex 没打开就连它的记录目录也不读（和别处一致）
  } catch (e) { usageErr = String(e.message).slice(0, 120); usageEnded = Date.now(); return; }
  usageProc = child; let err = '';
  child.stderr.on('data', (d) => { if (err.length < 400) err += d; });
  const killer = setTimeout(() => { try { child.kill('SIGTERM'); } catch {} }, USAGE_KILL_MS); killer.unref();
  const done = (why) => { clearTimeout(killer); if (usageProc === child) { usageProc = null; usageEnded = Date.now(); if (why) usageErr = why; } };
  child.on('error', (e) => done(String(e.message).slice(0, 120)));
  child.on('close', (code, sig) => done(code === 0 ? '' : `scan exited ${sig || code}: ${err.replace(/\s+/g, ' ').slice(0, 160)}`));   // close 而不是 exit：等 stderr 读完，报错文字才不缺一截
}
function usageView(days) {
  let c = null;
  try { const st = fs.statSync(USAGE_FILE); if (usageMem.cache && usageMem.mtime === st.mtimeMs && usageMem.size === st.size) c = usageMem.cache; else { c = loadCache(USAGE_FILE); usageMem = { mtime: st.mtimeMs, size: st.size, cache: c }; } } catch { c = loadCache('/nonexistent'); }
  const cc = CONFIG.codex ? c : { ...c, codex: {} };                           // Codex 没打开：缓存里以前读过的 Codex 数也不显示
  const r = buildReport(cc, { days });
  r.meta.running = !!usageProc; r.meta.error = usageErr || null; r.meta.now = Date.now();
  // 「还剩多少等值额度」：额度窗口的已用百分比（和顶栏同一份读数）÷ 窗口里花的等值美元。读不出来不影响上面的用量
  try { const now = Date.now(), cx = CONFIG.codex ? codexLimits(CODEX_HOME, now) : null; r.remain = buildRemain(cc, { now, taps: readTapFiles(LIMITS_DIR), claude: claudeLimits(LIMITS_DIR, now), codex: cx, name: limitName }); }
  catch (e) { r.remain = null; console.error('usage remain', e); }
  return r;
}

// 每次 usageView 都新建报告。只改这次远程应答，不动扫描缓存。
// 子进程的 stderr 可能包含绝对路径。型号和账号显示名来自记录和配置，不能假定一定是短名。
function usageRemote(r) {
  const label = (s) => /[\\/]/.test(s) ? '…' : s;
  if (r.meta.error) r.meta.error = 'scan failed';
  r.meta.estModels = r.meta.estModels.map(label);
  for (const m of [...r.models, ...r.codexModels]) m.model = label(m.model);
  for (const e of r.remain?.entries || []) e.name = label(e.name);
  for (const [model, tokens] of Object.entries(r.unpriced)) {
    if (label(model) === model) continue;
    delete r.unpriced[model];
    r.unpriced['…'] = (r.unpriced['…'] || 0) + tokens;
  }
  return r;
}

// ── 作品（顶栏「作品」，12/5 Khalil 提、v2 比稿，12/14 上）────────────────────────
// 和用量同一个路子：起一个 nice 10 的子进程跑 works.mjs scan（只读新写的记录、做缩略图、给 scratchpad 里的留一份），这里只读它写的 works/index.json。
// 打开「作品」时问一次；没人打开也每 20 分钟扫一次（scratchpad 窗口一收就没了，晚了留不住）。
let worksProc = null, worksEnded = 0, worksErr = '', worksMem = { mtime: 0, size: 0, cache: null };
function worksKick() {
  if (!WORKS_SCAN || worksProc || Date.now() - worksEnded < WORKS_MIN_MS) return;
  worksErr = '';
  let child;
  try { child = spawn('/usr/bin/nice', ['-n', '10', process.execPath, path.join(DIR, 'works.mjs'), 'scan', '--root', PROJ_DIR, '--out', WORKS_DIR, '--home', HOME, '--budget-ms', '120000', ...(READONLY ? ['--keep-mb', '0'] : [])], { stdio: ['ignore', 'ignore', 'pipe'] }); }
  catch (e) { worksErr = String(e.message).slice(0, 120); worksEnded = Date.now(); return; }
  worksProc = child; let err = '';
  child.stderr.on('data', (d) => { if (err.length < 400) err += d; });
  const killer = setTimeout(() => { try { child.kill('SIGTERM'); } catch {} }, WORKS_KILL_MS); killer.unref();
  const done = (why) => { clearTimeout(killer); if (worksProc === child) { worksProc = null; worksEnded = Date.now(); if (why) worksErr = why; } };
  child.on('error', (e) => done(String(e.message).slice(0, 120)));
  child.on('close', (code, sig) => done(code === 0 ? '' : `scan exited ${sig || code}: ${err.replace(/\s+/g, ' ').slice(0, 160)}`));
}
const NAME_ONLY = /^[\w.-]{1,40}$/;   // 「win-79」「demo-car」这种只是窗口名，不当任务名
// 一个任务（一个窗口）叫什么、属于哪个项目：墙上的用墙上的标题和分组；归档里的用归档时记的；都没有的用记录里的第一句，项目按收进来的作品放在哪个文件夹 + 开在哪认
function worksWho(sid, st, paths) {
  const s = sessions.find((x) => x.sid === sid);
  if (s) return { title: plainTitle(s.title, firstPromptOf(sid)), name: s.regName || '', project: s.project, live: true };
  const a = Object.hasOwn(archive.items, sid) ? archive.items[sid] : null;
  const pick = (...xs) => xs.find((t) => typeof t === 'string' && t.trim() && !NAME_ONLY.test(t.trim())) || '';
  const title = pick(a && a.title, a && a.firstPrompt, st.first, st.firstTry, a && a.prompt);
  const files = new Map(); for (const p of paths || []) noteTool(files, p);
  const project = classify(files, { title, prompt: (a && a.prompt) || st.first || '', cwd: (a && a.cwd) || st.cwd || '', home: HOME });
  return { title: title.slice(0, 80), name: (a && a.name) || st.name || '', project };
}
function worksData() {
  let c = null;
  const idx = path.join(WORKS_DIR, 'index.json');
  try { const st = fs.statSync(idx); if (worksMem.cache && worksMem.mtime === st.mtimeMs && worksMem.size === st.size) c = worksMem.cache; else { c = loadWorks(idx); worksMem = { mtime: st.mtimeMs, size: st.size, cache: c }; } } catch { c = loadWorks('/nonexistent'); }
  // 拼一次不碰文件系统（原件在不在由扫描写进索引），但每个任务要认一次项目：索引没变就 10 秒内复用，弹层轮询不每次都重算
  if (!worksMem.view || worksMem.view.c !== c || Date.now() - worksMem.view.at > 10000) worksMem.view = { c, at: Date.now(), r: worksView(c, { out: WORKS_DIR, who: worksWho, main: CONFIG.works ? CONFIG.works.main : null, also: CONFIG.works ? CONFIG.works.also : null }) };
  return { ...worksMem.view.r, running: !!worksProc, error: worksErr || null, now: Date.now() };
}
// ── 手机「作品」（12/16）：远程那份不带本机路径；原件按作品 id 取钥匙网址 ──
// 远程的 /api/works：每一项去掉 v（本机路径），原件不在了写 gone: true；kept / ch 照旧。手机按 id 要原件（POST /api/remote/work），用不着路径，
// 也省流量（真数据 7 千多项，路径占大半）。手机带 s=<上次的 scannedAt>：索引没换过就只回 { same: true, …状态 }，不重发整份
function worksRemote(r, s) {
  const error = r.error ? String(r.error).split(HOME_REAL).join('~').split(HOME).join('~') : r.error;   // 扫描出错那句话带 stderr（对话记录路径、堆栈）：主目录换成 ~ 再给手机
  const head = { scannedAt: r.scannedAt, pending: r.pending, scanning: r.scanning, running: r.running, error, now: r.now };
  if (s && Number(s) === r.scannedAt && r.scannedAt > 0) return { same: true, ...head };
  // 不给看的那几项（remoteNo）不让手机去要缩略图；名字和网页标题也不给链接指去的目标那份（12/16 Astra 复审第 7 条）：ti 不带，n 换成交付里写出来的名字（wn），
  // 不知道写的是什么的（旧索引没核过的 uv、上一版扫的没有 wn 的）给空名字。能看的那几项照旧；wn 只在这里用，不发给手机
  // g、s（12/24）：归哪类一律用手机那份（rg，和本机不一样时才有；同一个窗口里能看的那几件也会带出链接指去的项目），不给看的不说和哪张叠在一起；能看的那几项的摞号换成这一摞里头一个能看的 id，不指到不给看的那张
  const lead = new Map(); for (const w of r.works) for (const m of w.media) if (!remoteNo(m) && !lead.has(m.s || m.id)) lead.set(m.s || m.id, m.id);
  const pub = ({ s: sk, rg, ...x }) => { const m = rg ? { ...x, g: rg } : x; if (remoteNo(m)) return m; const h = lead.get(sk || m.id); return h === m.id ? m : { ...m, s: h }; };
  // f（12/28 Codex 审 3）：是不是同一个文件。远程没有路径，界面原来拿文件名猜，两个文件夹里各有一张 home.png 时就丢掉一张。一个文件一个从 1 起的号，只在这份应答里算数，看不出路径；不给看的、原件没了的不带
  const nos = new Map(), no = (m) => { if (!m.v || remoteNo(m)) return m; if (!nos.has(m.v)) nos.set(m.v, nos.size + 1); return { ...m, f: nos.get(m.v) }; };
  const works = r.works.map((w) => ({ ...w, media: w.media.map(no) })).map((w) => ({ ...w, media: w.media.map(({ v, ...m }) => (v ? m : { ...m, gone: true })).map((m) => (remoteNo(m) ? { ...m, t: false } : m)).map(pub)
    .map(({ ti, wn, ...m }) => (remoteNo(m) ? { ...m, n: wn || '' } : { ...m, ...(ti ? { ti } : {}) })) }));
  // 任务所属项目用只拿直接写的那几项认的那份（rproject，见 works.mjs worksView）：ln、uv 那几项的目标会带出目标的文件名或项目文件夹名（12/16 Astra 三轮复审第 3 条）
  const tasks = r.tasks.map(({ rproject, ...t }) => (rproject ? { ...t, project: rproject } : t));
  return { ...(r.groups ? { groups: r.groups } : {}), tasks, works, ...head };
}
// 作品 id → 这一项（作品索引里 120 天内的交付写到过的；同一个文件被几次交付写到时取最新那次的样子）。跟着 worksData 的 10 秒缓存走
function workById(id) {
  worksData();
  const v = worksMem.view; if (!v || !v.r) return null;
  if (!v.byId) { v.byId = new Map(); for (const w of v.r.works) for (const m of w.media) if (!v.byId.has(m.id) || (remoteNo(v.byId.get(m.id)) && !remoteNo(m))) v.byId.set(m.id, m); }   // 同一个文件好几次交付都写到：有一次是直接写的（不是链接）就用那一项
  return v.byId.get(id) || null;
}
const WORK_ID = /^[0-9a-f]{20}$/;
// 留的副本该在的真身（12/16 Astra 审 3）：<作品目录的真身>/keep/<这个作品 id>/<名字>，名字不以点开头、只有一层（同 works.mjs 的 keepRel）。
// keep 本身被换成链接、kp 多一层、换成别的作品的 id、点开头的，真身都对不上 → 回 ''
function keepReal(id, v) {
  const seg = path.relative(path.join(WORKS_DIR, 'keep'), v).split(path.sep);
  if (seg.length !== 2 || seg[0] !== id || !seg[1] || seg[1].startsWith('.')) return '';
  try { return path.join(canon(WORKS_DIR), 'keep', id, seg[1]); } catch { return ''; }
}
// 按核过的身份读（12/16 Astra 审 2，缩略图用）：同钥匙网址的 rpOpen（不跟链接、不等管道、dev+ino 要和解析时一样），缩略图超过 2 MB 不读。
// 拦得住「事先换好的」链接；核完到打开之间上一层被来回换的竞态没拦（同 rpFile 记着的那条）
const THUMB_MAX = 2 * 1024 * 1024;
function readSame(x) {
  const o = rpOpen(x.real, x.id); if (!o) throw new Error('changed');
  try {
    if (o.size > THUMB_MAX) throw new Error('too big');
    const buf = Buffer.alloc(o.size); let n = 0;           // 按核过的大小读：核完以后同一个文件被写大也不多读（12/16 第二次复审）
    while (n < o.size) { const r = fs.readSync(o.fd, buf, n, o.size - n, n); if (!r) break; n += r; }
    return buf.subarray(0, n);
  }
  finally { fs.closeSync(o.fd); }
}
// 作品这一项手机能不能看（12/16 Astra 审 2）：交付里写的那一级本身是链接（ln，扫描时记的 lk）不给，和远程预览「写到的是链接，指去的地方不算写到」一样；
// 旧索引收的、没核过的（uv）也不给——宁可先拦，扫描补核（works.mjs）以后自己放开。回 '' = 能看
// 12/16 方案甲：证明不了是新交付的（记录被重写、截短、换了文件以后扫到的，旧索引迁移时证明不了的；works.mjs 记 nv）worksView 也标 uv，同样拦
const remoteNo = (m) => (m.ln ? 'link' : m.uv ? 'unverified' : '');
// 一个作品 id → 能不能给手机看原件。规矩同远程预览（rpFile）：只解析一次（rpResolve），这一级本身是链接不给，主目录以下有点开头的段不给，要真是文件；
// 原件不在了、改过又没留的照作品页看到的那份（v）给。留的副本只认 works/keep/<这个作品 id>/<一个不以点开头的名字>（keepReal）。
// 12/16 Astra 审 1：原件的真身要和扫描收的那条（v，扫描时就是真身）一字不差——上级哪一层事先换成了链接，最后一级不是链接也拦得住。
// 已知会误拦：上层目录只改了大小写（扫描核 o 不分大小写、v 还是旧写法），要等这次交付过了 120 天；硬链接不查（同一个用户拷一份效果一样）
function workFile(id) {
  const m = workById(id); if (!m) return { why: 'not-in-works' };
  if (remoteNo(m)) return { why: remoteNo(m) };                     // 交付里写的那一级是链接、或旧索引没核过：原件和留的副本都不给（12/16 Astra 审 2）
  if (!m.v) return { why: 'missing' };
  const x = rpResolve(m.v);
  if (!x.real) return { why: 'missing' };
  if (x.link) return { why: 'link' };
  if (m.kept) { if (x.real !== keepReal(id, m.v)) return { why: 'not-in-works' }; }
  else if (x.real !== m.v) return { why: 'link' };
  else if (hiddenPath(x.real, HOME_REAL)) return { why: 'hidden' };
  if (!x.st.isFile()) return { why: 'no-preview' };
  const kind = kindOf(path.extname(x.real).slice(1));
  if (kind !== 'image' && kind !== 'video' && kind !== 'page') return { why: 'no-preview' };
  return { real: x.real, id: x.id, v: rpVer(x.st), name: path.basename(x.real), kind };
}
if (!SANDBOX && !READONLY) { setTimeout(worksKick, 90000).unref(); setInterval(worksKick, WORKS_EVERY_MS).unref(); }

function limitsLoop() {
  try { const now = Date.now(), claude = claudeLimits(LIMITS_DIR, now, { keep: CONFIG.accounts.map((a) => a.id), order: CONFIG.accountAuto ? CONFIG.accountAuto.order : [] }).map((e) => ({ ...e, name: limitName(e.account) })); LIMITS = { claude, codex: CONFIG.codex ? codexLimits(CODEX_HOME, now) : null, gemini: LIMITS.gemini, agy: LIMITS.agy, anthropic: LIMITS.anthropic, aigw: LIMITS.aigw, droid: LIMITS.droid, pin: limitPins(claude, { pin: CONFIG.limitsPin, defaultAccount: CONFIG.defaultAccount }) }; } catch (e) { console.error('limits', e); }
  try { LIMITS_SEEN = CONFIG.accountAuto ? new Set(claudeLimits(LIMITS_DIR, 0).filter((e) => e.account && e.windows.some((w) => w.key === 'week')).map((e) => e.account)) : null; } catch (e) { console.error('limits seen', e); LIMITS_SEEN = null; }   // now 传 0：过期的窗口也留着（Droid 审第 1 条）
  try { LIMITS.gemini = geminiLimits(LIMITS_DIR, Date.now(), { ledgers: CONFIG.geminiLedgers }); } catch (e) { console.error('limits gemini', e); LIMITS.gemini = null; }
  // 11/28 三格：各自一个 try，一格坏了不连累别的格
  try { LIMITS.agy = CONFIG.antigravity ? agyLimits(AGY_DIR, Date.now(), { keep: agyKeepFile(LIMITS_DIR), write: !READONLY }) || NO_READING('agy', 'antigravity') : null; } catch (e) { console.error('limits agy', e); LIMITS.agy = null; }   // Antigravity 订阅：读 agy 窗口的状态栏取数文件；窗口关了读另存的最后一份
  try { LIMITS.anthropic = anthropicLimits(LIMITS_DIR, Date.now(), { ledgers: CONFIG.anthropicLedgers }); } catch (e) { console.error('limits anthropic', e); LIMITS.anthropic = null; }   // Claude Console 预付余额：没有锚点文件就是 null
  try { LIMITS.aigw = aigwLimits(LIMITS_DIR); } catch (e) { console.error('limits aigw', e); LIMITS.aigw = null; }   // aigw 网关的额度（12/17）：aigw-usage.json 由外面的同步脚本写，没有就是 null
  // Factory Droid：有 API key 读到过真额度（droidApiLoop）就用它（5 小时 / 周 / 月三个窗口）；没有就退回本机 credits 的估算（锚点 droid-credits.json）。api 是最近一次问接口的结果，界面提示里照实说
  try {
    const now = Date.now();
    LIMITS.droid = CONFIG.droid ? (DROID_API && droidApiLimits(DROID_API.slim, DROID_API.at, now)) || droidLimits(LIMITS_DIR, path.join(DROID_HOME, 'sessions'), now) || NO_READING('droid', 'droid') : null;
    if (LIMITS.droid) LIMITS.droid.api = DROID_API_STATE;
  } catch (e) { console.error('limits droid', e); LIMITS.droid = null; }
  setTimeout(limitsLoop, LIMITS_MS);
}
// Factory Droid 的真额度（11/28）：Droid 的 /limits 读的是 GET <api>/api/billing/limits，
// 拿他自己建的 Factory API key（钥匙串 ccboard-factory-key，Bearer）问，5 分钟一次。没有 key 就不联网。回复只留百分比和截止时间（slimDroidApi），存 <数据目录>/limits/droid-api.json，重启后先用它。
// 试验场不碰真钥匙串和真接口：key 从 CCBOARD_FACTORY_KEY、地址从 CCBOARD_FACTORY_API 来。
const FACTORY_API = (SANDBOX && process.env.CCBOARD_FACTORY_API) || 'https://api.factory.ai';
const DROID_API_MS = (SANDBOX && Number(process.env.CCBOARD_DROID_API_MS)) || 5 * 60000;
const DROID_API_FILE = path.join(LIMITS_DIR, 'droid-api.json');
let DROID_API = (() => { try { const d = JSON.parse(fs.readFileSync(DROID_API_FILE, 'utf8')); return d && Number.isFinite(d.at) && d.slim ? d : null; } catch { return null; } })();
let DROID_API_STATE = '';            // '' 还没问过；ok / nokey（钥匙串里没有）/ key-timeout（读钥匙串超时）/ http <码> / net（含遇到跳转）/ format
// 读钥匙串：5 秒 SIGTERM，7 秒还没退就 SIGKILL；不管它退没退，最晚 8 秒一定回 ''（当没有 key），keyTimedOut 记下是超时不是没有。
// 同一时间最多一个 security：上一个还没退（连 SIGKILL 都没收掉）就不再起新的，这一轮也算超时。
let keyChild = null, keyTimedOut = false;
function factoryKey() {
  keyTimedOut = false;
  if (SANDBOX) return Promise.resolve(process.env.CCBOARD_FACTORY_KEY || '');
  if (keyChild) { keyTimedOut = true; return Promise.resolve(''); }
  return new Promise((res) => {
    let done = false, kill = null, cap = null, child = null;
    const finish = (v, slow) => { if (done) return; done = true; clearTimeout(cap); if (slow) keyTimedOut = true; res(v); };
    const gone = () => { clearTimeout(kill); if (keyChild === child) keyChild = null; };
    try {
      child = execFile('/usr/bin/security', ['find-generic-password', '-s', 'ccboard-factory-key', '-w'], { timeout: 5000, killSignal: 'SIGTERM' },
        (err, out) => finish(err ? '' : String(out).trim(), !!(err && (err.killed || err.signal))));
    } catch { finish(''); return; }
    keyChild = child;
    child.on('exit', gone); child.on('error', gone);
    kill = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) try { child.kill('SIGKILL'); } catch {} }, 7000);
    cap = setTimeout(() => finish('', true), 8000);
  });
}
async function droidApiLoop() {
  if (CONFIG.droid) {
    let st = '', shape = '';
    try {
      const key = await factoryKey();
      if (!key) st = keyTimedOut ? 'key-timeout' : 'nokey';
      else {
        const r = await fetch(FACTORY_API + '/api/billing/limits', { headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000) });   // 带 Bearer 的请求不跟跳转：跳到别处会把 key 一起带过去；跳转让 fetch 抛错，记成 net
        if (!r.ok) st = 'http ' + r.status;
        else {
          const j = await r.json(), slim = slimDroidApi(j);
          if (!slim) { st = 'format'; const k = shapeKeys(j); shape = k ? ' ' + k : ''; }   // 只记键名（清过、截过），不记值：认不出格式时看得出要改哪
          else { st = 'ok'; DROID_API = { at: Date.now(), slim }; if (!READONLY) try { fs.writeFileSync(DROID_API_FILE, JSON.stringify(DROID_API), { mode: 0o600 }); } catch {} }
        }
      }
    } catch { st = 'net'; }
    if (st !== DROID_API_STATE) console.log(`droid-limits ${new Date().toISOString()} ${st}${shape}`);
    DROID_API_STATE = st;
  }
  setTimeout(droidApiLoop, DROID_API_MS);
}
function fastLoop() {
  try { scanSessions(); autoResumeTick(); } catch (e) { console.error('scan', e); }
  setTimeout(fastLoop, 1200);
}
// 记录和登记一有写入就提前扫一遍（不等 1.2 秒那一拍），只在有界面挂着长轮询时才提前：没人看就照旧 1.2 秒。
// 节流在 scanSessions()（和别处的扫描共用 SCAN_GAP_MS）；至少等 20 毫秒，一口气写好几行的并成一次。只看 Claude 的登记和记录（~/.claude/sessions、~/.claude/projects）；Codex / Droid / Antigravity 照旧等那一拍
const recWatch = new Map();
function scanSoon() { if (waiters.size) scanSessions(20); }
function watchRecords() {
  for (const [dir, recursive] of [[SESS_DIR, false], [PROJ_DIR, true]]) {
    if (recWatch.has(dir)) continue;
    try {
      const w = fs.watch(dir, { recursive, persistent: false }, scanSoon);
      w.on('error', () => { try { w.close(); } catch {} recWatch.delete(dir); });   // 文件夹被删了之类：下一次 slowLoop 再装
      recWatch.set(dir, w);
    } catch {}                                                        // 还没有这个文件夹（新机器）：slowLoop 每拍再试
  }
}

// ───────────── HTTP ─────────────

// 只接受总控台自己的页面发来的请求；预览页在另一个端口，也算外人。不带 Origin 的（curl、外壳）照旧靠口令
function fromBoard(req) { const og = req.headers.origin; return !og || og === 'http://127.0.0.1:' + PORT || og === 'http://localhost:' + PORT; }
function reply(res, code, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(data);
}
// soft（只给 /api/transcribe 用，FIX-2 d）：超过上限不立刻掐断连接，让调用的人能回一句「录音太长了」——没有 Content-Length 的（chunked）请求事先看不出多长，只能读到超了才知道；
// 之后的内容读掉丢掉（不存），最多再读 64 MiB，再多就掐断。
function readBody(req, max = 400000, soft = false) {
  return new Promise((resolve, reject) => {
    let n = 0, big = false; const parts = [];
    req.on('data', (c) => {
      n += c.length;
      if (big) { if (n > max + 64 * 1024 * 1024) req.destroy(); return; }
      if (n > max) { big = true; parts.length = 0; reject(Object.assign(new Error('too big'), { tooBig: true })); if (!soft) req.destroy(); }
      else parts.push(c);
    });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

// ───────────── /api/state?v=：只回变过的 ─────────────
// 界面每 1.5 秒拉一次，60 个窗口的整份约 300 KB，两次之间多数会话一个字都没变。带版本号来拉，服务只回这之后变过的：
//   v=<启动号>.<序号>。启动号每次起服务换一个；拿着上一台的、认不出的（v=0）、比忘掉的还早的，回整份（full: true）。
//   会话：变过的整个给（changed）；不见了的给名单（gone）；先后或成员变了给 ids（墙上的先后）。
//   quiet（在跑的会话多久没动静）每一拍都在涨，不算「变了」，不是 0 的单独放在 q 里。
//   全局字段（limits、org、crash、lost…）各自比，变了才给；now、notices 每次都给（notices 照旧只有不带 peek 的取走）。
// 不带 v 的老读法一个字段都不变：总管、值班、各种脚本都用 ?peek=1 读整份。
// 记账只在带 v 的请求里做：同一份 out 里每个会话跟上一次比，变了记下这一次的序号。几个页面同时拉也一样（每个页面带自己的 v）。
const ST_BOOT = crypto.randomBytes(4).toString('hex');
const ST_KEEP = new Set(['now', 'sessions', 'notices', 'peek']);     // 每次都给，或者另算
const ST_GONE_MAX = Number(process.env.CCBOARD_STATE_GONE_MAX) || 500;   // 不见了的名单最多记这么多；更早的忘掉，拿着更早版本号来的回整份（测试调小）
// 记账按读的一方分开：本机一份、远程（手机网页）一份。两边的整份本来就不一样（update、remote 只给本机），共用一张表时每被对方算一次就翻一次，
// 两边挂着的长轮询互相叫醒、一直空转。序号 stSeq 两份共用，版本号照旧单调；每份记各自的「忘掉的最早一次」（floor）
const books = [0, 1].map(() => ({ stSess: new Map(), stGlob: new Map(), stGone: new Map(), floor: 0 }));   // stSess：sid → { j, at }；stGlob：字段名 → { j, at }；stGone：sid → 不见了的那一次
let stSeq = 0;
// 总控台用 --name khalil-xx 开窗口，Claude Code 把它记成 custom-title：发给界面的 custom 跟登记名一样时当没有（12/4 Khalil：手机墙满屏 khalil-xx，
// 54 个窗口里 48 个 custom == regName，手机 0.2.15 的标题链把 custom 当「他起的名字」放第一位）。只改发出去的这份，服务内部（Ghostty 标签对名字）照旧。
// 开窗口时的第一句话：手机墙标题在「负责什么」（duty）写出来之前用它兜底，比最近一句稳（12/4：最近一句常常只有一两个字）。
// Claude 的 Track 长记录只读最后 4 MB，看不到开头，所以单独读文件开头（firstprompt.mjs）；别的线 track 里本来就记着第一句。
// 定了就记住；没定论的（只有图片 / 链接、记录还没写、别的线还没读到第一句）同一个窗口隔 60 秒再看（firstprompt.mjs 的 FirstBook）。
const firstBook = new FirstBook();
function firstPromptOf(sid) {
  const ctr = tracks.get(sid);
  if (ctr) return ctr.file ? firstBook.get(sid, { file: ctr.file }) : null;
  const tr = codexTracks.get(sid) || droidTracks.get(sid) || agyTracks.get(sid);
  return tr ? firstBook.get(sid, { raw: tr.st.firstPrompt || '' }) : null;
}
function dropAutoCustom(x) { return x && x.custom && x.custom === x.regName ? { ...x, custom: null } : x; }
function stateSince(out, v, rem) {
  const bk = books[rem ? 1 : 0], { stSess, stGlob, stGone } = bk;
  let bumped = false; const at = () => (bumped ? stSeq : (bumped = true, ++stSeq));
  const seen = new Set();
  for (const s of out.sessions) {
    seen.add(s.sid); stGone.delete(s.sid);
    const j = JSON.stringify({ ...s, quiet: undefined }), c = stSess.get(s.sid);
    if (!c || c.j !== j) stSess.set(s.sid, { j, at: at() });
  }
  for (const sid of [...stSess.keys()]) if (!seen.has(sid)) { stSess.delete(sid); stGone.set(sid, at()); }
  while (stGone.size > ST_GONE_MAX) { const [sid, a] = stGone.entries().next().value; stGone.delete(sid); bk.floor = Math.max(bk.floor, a); }
  const stFloor = bk.floor;
  const glob = { ids: out.sessions.map((s) => s.sid) };
  for (const k of Object.keys(out)) if (!ST_KEEP.has(k)) glob[k] = out[k];
  for (const k of new Set([...Object.keys(glob), ...stGlob.keys()])) {
    const j = k in glob ? JSON.stringify(glob[k]) : undefined, c = stGlob.get(k);
    if (!c || c.j !== j) stGlob.set(k, { j, at: at() });
  }
  const now = ST_BOOT + '.' + stSeq;
  const m = /^([0-9a-f]{8})\.(\d{1,15})$/.exec(v || ''), base = m && m[1] === ST_BOOT ? Number(m[2]) : -1;
  if (base < stFloor || base > stSeq) return { ...out, v: now, full: true };
  const d = { now: out.now, v: now, base: v, changed: [], gone: [], q: {}, notices: out.notices };
  for (const s of out.sessions) {
    if (stSess.get(s.sid).at > base) d.changed.push(s);
    if (typeof s.quiet === 'number' && s.quiet !== 0) d.q[s.sid] = s.quiet;
  }
  for (const [sid, a] of stGone) if (a > base) d.gone.push(sid);
  for (const [k, c] of stGlob) if (c.at > base) d[k] = glob[k] ?? null;          // 没了的（或值是 undefined、整份里不出现的）给 null：不给的话界面会留着旧值
  if (out.peek) d.peek = true;
  return d;
}

// /api/state 的整份（不带 v 的老读法原样回它；带 v 的交给 stateSince）。不在这里清 notices：长轮询挂着时要反复拼，真回出去的那一次才取走
function stateOut(rem, peek) {
  const live = new Set(allSessions.filter((x) => x.tmux).map((x) => x.tmux));     // 已经上墙的就不再算「启动中」
  const lost = Object.values(archive.items).filter((x) => x.lost && x.state === 'archived')
    .map((x) => ({ sid: x.sid, provider: x.provider, title: x.title, cwd: x.cwd, prompt: x.prompt, ...archiveNames(x), lostAt: x.lostAt, crash: x.crash || null, idle: x.idle === true, project: x.project || classify(null, { title: x.title, prompt: x.prompt, cwd: x.cwd, home: HOME }) }));
  const out = { now: Date.now(), sessions: sessions.map((x) => withAuto(withSuggest(x))).map(dropAutoCustom).map((x) => { const fp = firstPromptOf(x.sid); return { ...x, title: plainTitle(x.title, fp), firstPrompt: fp }; }), others: otherCount, ghostty: ghosttyOk, pending: pending.filter((x) => !live.has(x.name)).map((x) => ({ ...x, project: classify(null, { prompt: x.prompt, cwd: x.cwd, home: HOME, pin: pinOf(x.name) }) })), home: HOME, notices, providers: providers(),
    archived: Object.values(archive.items).filter((x) => x.state !== 'restoring' && archShown(x)).length, lost, crash: crashView(), reboot: rebootNote, stallMs: STALL_MS, sandbox: SANDBOX, limits: LIMITS };
  if (!rem) out.rebootBars = rebootBars(archive.rebootPause, relayQ.items, out.now, relayQ.heldTtlMs);
  out.sessions = out.sessions.map(withSnooze);                                                       // 先放着带时间：推迟中（没到点、没被叫醒）的会话多一个 snooze
  const uv = updater && !rem ? updater.view() : null; if (uv) out.update = uv;                                 // 有新版时界面顶栏出「安装 / 下载 X.Y.Z」；没有就不给这个键（老读法字段一个不变，同 remote）；只回变过的读法里没了给 null
  out.processed = processedView(out.sessions);                                                       // 「审完了」跨设备：本机端口、远程端口都给（见 processedView）
  if (REMOTE.on && !rem) out.remote = { hosts: REMOTE.hosts, devices: devices.size, port: REMOTE_PORT, ...(remoteDown ? { down: remoteDown } : {}) };      // 本机界面据此显示「手机」按钮；关着时没有这个键，和以前一样
  out.agyAuto = agyAutoView();                                                                          // 自动开的 Antigravity 窗口：开关、开着几个、上限（按压力分档）、内存压力（lane.py 读它；peek 不 peek 一样）
  if (!rem) out.park = parkView();                                                                     // 闲窗口停放的影子：模式、最后一轮的压力和会停谁（只给本机；手机端口不给）
  out.org = orgSafe(); noteRoles(out.org);                                                             // 架构视图：谁归谁管（只读，peek 不 peek 一样）
  if (peek) out.peek = true;
  return out;
}

// ───────────── 推送：/api/state?v=…&wait=<毫秒> 长轮询 ─────────────
// 带 v 的读法上加 wait：这之后什么都没变就先挂着，有变化（扫描、窗格刷新、POST 之后 pokeState）马上回；挂满 wait 也回一份（now、q 照样更新）。
// 为什么不用 SSE：EventSource 带不了 x-ccboard / x-ccboard-device 头，口令只能放进网址；长轮询就是原来的 fetch + 原来的 v 增量，鉴权、peek、notices 的规矩一条不改。
// 回的那一份带 push: 1，界面据此知道服务认 wait（老服务不认，立刻回，界面退回 1.5 / 4 秒定时拉）。
const WAIT_MAX = 25000;
function stateDirty(d, peek) {
  if (d.full || d.changed.length || d.gone.length) return true;
  if (!peek && d.notices && d.notices.length) return true;            // peek 不取走提示：它要是也算「变了」，挂着的 peek 每次都会立刻回
  for (const k of Object.keys(d)) if (!['now', 'v', 'base', 'changed', 'gone', 'q', 'notices', 'peek'].includes(k)) return true;
  return false;
}
// 便宜的指纹：每拍扫描完都 pokeState，多数时候什么都没变。先比它，没变就不拼整份（stateOut 里的 orgSafe、读两份设置文件，再给每个挂着的请求 stringify 一遍每个会话）。
// 会话那一截按扫描出来的数组只算一次（不含 quiet，同 stateSince），另一截是 stateOut 会用到的几样常变的小东西。
// 指纹盖不到的（设置里的默认模型、架构点名的文件、第一句话的补读）最多晚 FP_MAX_MS；需要通知的 POST 之后（pokeState(true)）和挂满 wait 的那一次不看指纹
const FP_MAX_MS = 3000;
let fpSess = null, fpSessJ = '', fpLast = null, fpAt = 0;
const noQuiet = (k, v) => (k === 'quiet' ? undefined : v);
function stateFp() {
  if (fpSess !== sessions) { fpSess = sessions; fpSessJ = JSON.stringify(sessions, noQuiet); }
  const now = Date.now();
  return [fpSessJ, JSON.stringify([notices.map((n) => n.id), pending, otherCount, ghosttyOk, Object.values(archive.items).map((x) => x.sid + ':' + x.state + (x.lost ? ':lost' : '')), LIMITS,
    [...suggests], [...autoJudged], [...autoHold], [...autoArmed].map(([k, a]) => [k, a.at, Math.ceil((a.fireAt - now) / 1000)]), [...processed], snoozes, devices.size, remoteDown, crashView(), updater ? updater.view() : null])];
}
function stateFlush(force, full) {
  const now = Date.now();
  for (const w of waiters) if (w.focus) uiFocusAt = now;              // 挂着的界面一直看着：和原来每 1.5 秒带一次 f=1 一样。要在指纹早退之前：早退时也得刷新，否则刷新间隔跟着 FP_MAX_MS 走，调大它 uiFocusAt 就会过 6 秒
  const fp = stateFp();
  if (!force && !full && fpLast && fp[0] === fpLast[0] && fp[1] === fpLast[1] && Date.now() - fpAt < FP_MAX_MS) return;
  fpLast = fp; fpAt = Date.now();
  const built = new Map();                                            // 同一拍里 rem / peek 一样的几个挂着的请求共用一份整份
  for (const w of [...waiters]) {
    if (w.rem && !devLive(w.rem)) { waitGone(w); continue; }          // 挂着的时候这台被撤销了：不拼、不回状态（12/16 Astra 审 1）
    const key = (w.rem ? 'r' : 'l') + (w.peek ? 'p' : '');
    let out = built.get(key); if (!out) { out = stateOut(w.rem, w.peek); built.set(key, out); }
    const d = stateSince(out, w.v, w.rem);
    if (!(force === w || stateDirty(d, w.peek))) continue;
    waiters.delete(w); clearTimeout(w.t);
    if (!w.peek) { notices = []; if (out.notices.length) built.set(key, { ...out, notices: [] }); }   // 提示被这一份取走了：同一拍里后面那几份不带 peek 的不再拿（原生窗口和浏览器标签不各弹一次）
    reply(w.res, 200, { ...d, push: 1 });
  }
}
let pokeFull = false;
function pokeState(full) {
  if (!waiters.size) return;
  if (full === true) pokeFull = true;
  if (pokeT) return;
  pokeT = setTimeout(() => { pokeT = null; const f = pokeFull; pokeFull = false; try { stateFlush(null, f); } catch (e) { console.error('push', e); } }, 15);
}
// 远程长轮询挂着的那台设备还认不认（12/16 Astra 审 1）：最长挂 25 秒，这中间可能在 Mac 上撤销了它。
// 撤销时当场结束它挂着的请求（endDeviceWaits）；回状态之前再核一次（stateFlush、stateWait 都过 devLive），和 POST 拿到正文以后再核（审查 M1）同一个意思。
// 认的是同一个对象：撤销后重新配对的同号设备也不算（同 rpKeyOk）
const devLive = (rem) => !!(rem && rem.dev) && devices.get(rem.dev.id) === rem.dev;
function waitGone(w) {
  waiters.delete(w); clearTimeout(w.t);
  remoteLog(`deny revoked-in-flight ${w.rem.dev.id} GET /api/state`, 'd:inflight:' + w.rem.dev.id);
  reply(w.res, 401, { error: 'device', why: 'unknown device' });
}
function endDeviceWaits(dev) { let n = 0; for (const w of [...waiters]) if (w.rem && w.rem.dev === dev) { waitGone(w); n++; } return n; }
function stateWait(req, res, w) {
  w.res = res;
  if (w.rem && !devLive(w.rem)) return reply(res, 401, { error: 'device', why: 'unknown device' });
  const out = stateOut(w.rem, w.peek), d = stateSince(out, w.v, w.rem);
  if (stateDirty(d, w.peek)) { if (!w.peek) notices = []; return reply(res, 200, { ...d, push: 1 }); }
  waiters.add(w);
  w.t = setTimeout(() => { if (waiters.has(w)) try { stateFlush(w); } catch (e) { waiters.delete(w); reply(res, 500, { error: String(e.message || e) }); } }, w.wait);
  res.on('close', () => { if (waiters.has(w)) { waiters.delete(w); clearTimeout(w.t); } });   // 界面换了一次请求（失焦 / 回到前台）、页面关了：不再往这条连接写
}

const handle = async (req, res, via) => {
  try {
    if ((req.socket.localPort === REMOTE_PORT) !== (via === 'remote')) return reply(res, 403, { error: 'bad port' });   // 进来的端口和按哪一支判必须对得上
    const g = gate(req.headers, REMOTE, req.method, via);             // 第一道：本机端口只认本机（带代理头的也拒）；远程端口只认名单里的 *.ts.net + 登录头
    if (g.deny) { if (REMOTE.on) remoteLog(`deny ${g.deny} ${via === 'remote' ? '' : 'local-port '}${req.method} ${pathOf(req)}`, 'g:' + via + g.deny); return reply(res, 403, { error: g.deny }); }
    const rem = g.kind === 'remote' ? g : null;
    const u = new URL(req.url, 'http://127.0.0.1');
    if (rem) {                                                        // 第二、三道：远程只给页面、配对和白名单里的接口；接口要这台设备自己的凭证
      if (req.method === 'GET' && u.pathname === '/') {             // 不放口令：界面见到空口令就改带设备凭证。不许被别的页面嵌进去
        const html = fs.readFileSync(path.join(DIR, 'ui.html'), 'utf8').replace('__TOKEN__', '');   // 先读再写头：读失败时由外层 catch 回 500，不会在写过头以后再写一次头把服务弄崩
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "frame-ancestors 'none'" });
        return res.end(html);
      }
      if (req.method === 'GET' && u.pathname === '/pair') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" });
        return res.end(PAIR_HTML);
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && u.pathname.startsWith('/rp/')) return rpServe(req, res, u, rem);   // 远程预览的文件：网址里的钥匙就是凭证（媒体、iframe 带不了设备头）
      if (!(req.method === 'POST' && u.pathname === '/api/remote/claim')) {
        if (!allowed(req.method, u.pathname)) { remoteLog(`deny not-allowed ${req.method} ${pathOf(req)}`, 'a'); return reply(res, 403, { error: 'remote: not allowed' }); }   // 限流键固定：路径由对方定，不能每个新路径记一行
        const c = checkDevice(devices, req.headers['x-ccboard-device'], rem.login);
        if (c.deny) { remoteLog(`deny ${c.deny} ${req.method} ${pathOf(req)}`, 'd:' + c.deny); return reply(res, 401, { error: 'device', why: c.deny }); }
        rem.dev = c.dev; devSeen.set(c.dev.id, Date.now());
      }
    }
    if (u.pathname === '/health') return reply(res, 200, { ok: true, pid: process.pid, data: DATA, app: 'cc-board', sandbox: SANDBOX, readonly: READONLY, waiting: waiters.size });   // waiting：挂着的长轮询有几条（断开的应当马上清掉）
    if (u.pathname === '/') {
      if (u.searchParams.get('k') !== TOKEN) return reply(res, 403, '用 ccboard 命令打开这个页面。', 'text/plain; charset=utf-8');
      const html = fs.readFileSync(path.join(DIR, 'ui.html'), 'utf8').replace('__TOKEN__', TOKEN);
      return reply(res, 200, html, 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && u.pathname.startsWith('/wk/')) {                         // 作品的缩略图（<img> 带不了口令头，口令放在网址里，和页面本身 /?k= 一样）；只发 works/thumbs 里按名字规矩生成的那些
      if (!rem && u.searchParams.get('k') !== TOKEN) return reply(res, 403, { error: 'no token' });   // 手机（12/16）不带口令：上面已经核过这台设备的凭证（App 用请求头带）
      const name = u.pathname.slice(4);
      if (!THUMB_RE.test(name)) return reply(res, 404, { error: 'not found' });
      { const wm = rem && workById(name.slice(0, 20)); if (wm && remoteNo(wm)) { remoteLog(`deny wk ${remoteNo(wm)} ${rem.dev.id}`, 'wk:' + remoteNo(wm)); return reply(res, 404, { error: 'not found' }); } }   // 交付里写的那一级是链接、旧索引没核过：缩略图也是它的内容，不给（12/16 Astra 审 2）
      if (rem && !workById(name.slice(0, 20))) { remoteLog(`deny wk not-in-works ${rem.dev.id}`, 'wk'); return reply(res, 404, { error: 'not found' }); }   // 手机只拿得到作品索引里还有的（120 天内交付里写到过的）；盘上留着的旧缩略图不给
      let buf; try {
        const tf = path.join(WORKS_DIR, 'thumbs', name);
        if (!rem) buf = fs.readFileSync(tf);
        else {                                                                          // 手机（12/16 Astra 审 2）：缩略图的真身要就在 <作品目录>/thumbs/ 下面、不是链接，按核过的身份读
          const x = rpResolve(tf);
          if (!x.real || x.link || x.real !== path.join(canon(WORKS_DIR), 'thumbs', name)) throw new Error('moved');
          buf = readSame(x);
        }
      } catch (e) {
        // 手机拿不到时记一行（每分钟最多一行）：thumbs 被挪走再用链接接回来时，手机上缩略图全没了，原来日志里查不到（12/16 第二次复审）
        if (rem) remoteLog(`deny wk ${e && e.code === 'ENOENT' ? 'missing' : e && e.message === 'moved' ? 'moved-or-link' : 'unreadable'} ${rem.dev.id}`, 'wk:read');
        return reply(res, 404, { error: 'not found' });
      }
      res.writeHead(200, { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
      return res.end(buf);
    }
    if (!u.pathname.startsWith('/api/')) return reply(res, 404, { error: 'not found' });
    if (!rem && req.headers['x-ccboard'] !== TOKEN) return reply(res, 403, { error: 'no token' });   // 远程的已经在上面核过设备凭证
    if (req.method === 'POST' && (!rem || rem.dev) && shouldPokeAfterPost(u.pathname)) res.on('finish', () => pokeState(true));   // 已准入的操作完成后立即刷新看板，不改看板的几条只读 POST 除外（route.mjs 的 NO_POKE）

    if (req.method === 'GET' && u.pathname === '/api/state') {
      const focus = u.searchParams.get('f') === '1' && !rem;
      if (focus) uiFocusAt = Date.now();                                             // 你正看着总控台：停住了由界面提示，不另发系统通知（手机上看着不算）
      const peek = u.searchParams.get('peek') === '1' || !!rem;                      // 只看不取：后台守望脚本读状态，提示留给界面弹；手机读也不取走本机界面的提示
      const wait = u.searchParams.has('v') && u.searchParams.has('wait') ? Math.min(WAIT_MAX, Math.max(0, Number(u.searchParams.get('wait')) || 0)) : 0;
      if (wait > 0) return stateWait(req, res, { rem, peek, focus, v: u.searchParams.get('v'), wait });
      const out = stateOut(rem, peek);
      if (!peek) notices = [];
      if (u.searchParams.has('v')) return reply(res, 200, stateSince(out, u.searchParams.get('v'), rem));   // 界面：只回变过的（见 stateSince）
      return reply(res, 200, out);
    }
    if (req.method === 'GET' && u.pathname === '/api/usage') {                          // 每天用量：本机和已配对的远程设备共用扫描进程和最短间隔
      usageKick();
      const report = usageView(Number(u.searchParams.get('days')) || 30);
      return reply(res, 200, rem ? usageRemote(report) : report);
    }
    if (req.method === 'GET' && u.pathname === '/api/works') {                          // 作品：各窗口交付过的图 / 视频 / 网页。手机（12/16）拿不带本机路径的那份（worksRemote）
      worksKick();
      return reply(res, 200, rem ? worksRemote(worksData(), u.searchParams.get('s')) : worksData());
    }
    if (req.method === 'GET' && u.pathname === '/api/archive') {
      const items = Object.values(archive.items).filter(archShown).sort((a, b) => b.archivedAt - a.archivedAt)
        .map((x) => ({ sid: x.sid, title: x.title, cwd: x.cwd, prompt: x.prompt, ...archiveNames(x), resultAt: x.resultAt, archivedAt: x.archivedAt, state: x.state, note: x.note || null, why: x.why || null, auto: x.auto === true }));
      const dropped = (archive.dropped || []).filter((x) => Date.now() - x.at < KEEP_DELETED_DAYS * 86400000);
      return reply(res, 200, { items, dropped, keepDays: KEEP_DELETED_DAYS });
    }
    if (req.method === 'GET' && u.pathname === '/api/diff') {
      const sid = u.searchParams.get('sid') || '', wanted = u.searchParams.get('path') || '';
      const tr = tracks.get(sid) || (CONFIG.codex && codexTracks.get(sid)) || (CONFIG.droid && droidTracks.get(sid));
      const current = sessions.find(x => x.sid === sid);
      if (!tr || !tr.file || !fs.existsSync(tr.file) || !current) return reply(res, 404, { ok: false, error: '没有这段对话记录' });
      const cwd = String(current.cwd || '').replace(/^~(?=$|\/)/, HOME);
      if (!tr.st.wrote || ![...tr.st.wrote.keys()].some(p => wrotePath(p, cwd) === wanted)) return reply(res, 404, { ok: false, error: '这个文件不在这一轮的清单里' });
      try { return reply(res, 200, readDiff(tr, wanted, cwd)); }
      catch (e) { console.error('diff 读记录失败：' + String(e.message).replace(/[\r\n]/g, ' ')); return reply(res, 500, { ok: false, error: '没读到改动' }); }
    }
    if (req.method === 'GET' && u.pathname === '/api/turns') {
      const sid = u.searchParams.get('sid') || '';
      const tr = tracks.get(sid) || codexTracks.get(sid) || droidTracks.get(sid) || agyTracks.get(sid);
      const file = (tr && tr.file) || (archive.items[sid] && archive.items[sid].file);
      if (!file || !fs.existsSync(file) || (file.includes('/.codex/') && !CONFIG.codex) || (file.startsWith(DROID_HOME + '/') && !CONFIG.droid) || (isAgyFile(file) && !CONFIG.antigravity)) return reply(res, 404, { error: '没有这段对话记录' });
      const n = Math.min(40, Number(u.searchParams.get('n')) || 12);
      return reply(res, 200, { turns: file.includes('/.codex/') ? readCodexTurns(file, n) : file.startsWith(DROID_HOME + '/') ? readDroidTurns(file, n) : isAgyFile(file) ? readAgyTurns(file, n) : readTurns(file, n) });
    }
    if (REMOTE.on && !rem && req.method === 'GET' && u.pathname === '/api/remote/devices') {   // 配对管理只在本机：列出已配对的设备（不给哈希）
      if (!fromBoard(req)) return reply(res, 403, { ok: false, error: '只接受总控台自己的页面' });
      return reply(res, 200, { ok: true, hosts: REMOTE.hosts, dirty: devDirty, down: remoteDown || null, pairing: pairing && pairing.exp > Date.now() ? { exp: pairing.exp } : null,
        devices: [...devices.values()].sort((a, b) => b.at - a.at).map((d) => ({ id: d.id, name: d.name, login: d.login, at: d.at, seenAt: devSeen.get(d.id) || null })) });
    }
    if (u.pathname === '/api/relay' || u.pathname.startsWith('/api/relay/')) { const r = await relayApi(req, u, rem); return reply(res, r.code || 200, r.body); }   // 在只读检查之前：只读服务收下、只记 dry 不打字
    if (req.method !== 'POST') return reply(res, 405, { error: 'method' });
    if (READONLY) return reply(res, 403, { ok: false, error: '只读模式，不能改东西' });
    if (u.pathname === '/api/transcribe') {         // 先看够不够格再收正文（11/27 FIX-1 S3 / S4）：忙着就别把几 MB 的 base64 收下来、解码、存盘再说「忙」；声明的长度就超了，也不收
      if (transcriber.full) { if (rem && rem.dev) remoteLog(`act ${rem.dev.id} ${rem.login} POST ${pathOf(req)} busy`); return reply(res, 200, { ok: false, busy: true, error: BUSY }); }
      if (Number(req.headers['content-length']) > MAX_BODY) return reply(res, 200, { ok: false, error: TOO_LONG });
    }
    let body;
    try { body = await readBody(req, u.pathname === '/api/upload' ? 48 * 1024 * 1024 : u.pathname === '/api/transcribe' ? MAX_BODY : 400000, u.pathname === '/api/transcribe'); }   // 录音的体上限 = 允许的最大录音转成 base64 的长度，不再和照片一样放到 48 MiB
    catch (e) { if (e && e.tooBig && u.pathname === '/api/transcribe') return reply(res, 200, { ok: false, error: TOO_LONG }); throw e; }   // 没写 Content-Length 的也要回「太长」（FIX-2 d）
    if (rem && rem.dev) {                            // 等正文的时候这台可能刚被撤销（审查 M1）：拿到正文再核一次，撤销了就不办
      if (devices.get(rem.dev.id) !== rem.dev) { remoteLog(`deny revoked-in-flight ${rem.dev.id} POST ${pathOf(req)}`, 'd:inflight:' + rem.dev.id); return reply(res, 401, { error: 'device', why: 'unknown device' }); }
      const sid8 = (/^[\w-]{1,8}/.exec(typeof body.sid === 'string' ? body.sid : '') || [''])[0];   // 只取字母数字横杠：正文里的换行不能伪造日志行
      let meta = '';                                 // B6 上传：只多记大小和扩展名，不记原名和内容
      if (u.pathname === '/api/upload' || u.pathname === '/api/transcribe') {
        const d = typeof body.data === 'string' ? body.data : '';   // 只量长度，不对几十 MB 的正文再跑正则、复制
        const n = d.startsWith('data:') ? d.length - d.indexOf(',') - 1 : d.length;
        const pad = d.endsWith('==') ? 2 : d.endsWith('=') ? 1 : 0;
        const ext = path.extname(String(body.name || '')).toLowerCase();
        meta = ` bytes=${Math.max(0, Math.floor(n * 3 / 4) - pad)} ext=${UPLOAD_LOG_EXT.has(ext) ? ext : 'other'}`;   // 扩展名只认常见的，别把名字尾巴带进日志
      }
      remoteLog(`act ${rem.dev.id} ${rem.login} POST ${pathOf(req)}${sid8 ? ' ' + sid8 : ''}${meta}`);   // 远程做了什么留一行（不记正文）
    }
    if (rem && u.pathname === '/api/remote/push') {
      const d = rem.dev;
      const { token, env } = body;
      const review = pushKinds(body.kinds).includes('review');   // 这台 App 有没有 PUSH_REVIEW_* 的字（11/25）。kinds 写错只当没声明，不拒整次登记（见 remote.mjs pushKinds）
      if (token !== null && !pushToken(token)) return reply(res, 400, { ok: false, error: 'bad token' });
      if (token !== null && !pushEnv(env)) return reply(res, 400, { ok: false, error: 'bad env' });
      let changed = false;
      if (token === null) { if (d.push) { delete d.push; changed = true; } }
      else {
        for (const other of devices.values()) if (other !== d && other.push?.token === token) { delete other.push; changed = true; }
        const same = d.push?.token === token && d.push?.env === env;   // 只改了 kinds（同一个令牌）：也算变了、要落盘；at 留着登记令牌的那一刻
        if (!same || (d.push.review === true) !== review) { d.push = { token, env, at: same ? d.push.at : Date.now(), ...(review ? { review: true } : {}) }; changed = true; }
      }
      if (!changed) return reply(res, 200, { ok: true });
      const se = saveDevices();
      if (token !== null) {
        pushLog(`token ${d.id} ${env} ${token.slice(0, 8)}${d.push.review ? ' +review' : ''}`);
      } else pushLog(`token ${d.id} cleared`);
      return reply(res, se ? 500 : 200, se ? { ok: false, error: 'save' } : { ok: true });
    }
    if (rem && u.pathname === '/api/remote/claim') {  // 手机打开配对链接：一次性的码换成这台设备自己的凭证。核对和作废之间没有 await
      const now = Date.now(), r = useCode(pairing, body.code, now);
      if (r.burn) pairing = null;                    // 过期了：这个码不再认
      if (!r.ok) { remoteLog(`claim deny ${r.deny} ${rem.login}`, 'c:' + r.deny); return reply(res, 403, { ok: false, error: r.deny }); }
      pairing = null;                                // 用一次就作废
      const { cred, dev } = newDevice(body.name, rem.login, now);
      devices.set(dev.id, dev);
      const se = saveDevices();
      if (se) { devices.delete(dev.id); remoteLog(`claim 设备表写不进去（${se}），这台没配上`); return reply(res, 500, { ok: false, error: 'save' }); }   // 没记进盘就不给凭证：免得重启后它凭空失效
      remoteLog(`claim ok ${dev.id} ${dev.name} ${rem.login}`);
      return reply(res, 200, { ok: true, device: cred, id: dev.id });
    }
    if (REMOTE.on && !rem && u.pathname === '/api/remote/pair') {   // 本机出配对码（再出一个，旧的就作废；cancel = 关掉弹层时作废）
      if (!fromBoard(req)) return reply(res, 403, { ok: false, error: '只接受总控台自己的页面' });
      if (body.cancel === true) { pairing = null; return reply(res, 200, { ok: true }); }
      if (remoteDown) return reply(res, 200, { ok: false, error: '远程端口没听上，手机现在连不上，先不出配对码' });   // 端口被别人占着时手机的请求会落到它那里：不让凭证往那儿送
      const host = REMOTE.hosts[0];
      if (!host) return reply(res, 200, { ok: false, error: 'config.json 的 remote.hosts 是空的' });
      const n = newCode(Date.now(), PAIR_TTL); pairing = n.slot;
      const url = 'https://' + host + '/pair#' + n.code;
      remoteLog(`pair 出了一个配对码（${Math.round(PAIR_TTL / 1000)} 秒内有效，用一次作废）`);
      return reply(res, 200, { ok: true, url, exp: n.slot.exp, ttl: PAIR_TTL, qr: qrSvg(url) });
    }
    if (REMOTE.on && !rem && u.pathname === '/api/remote/revoke') {   // 撤销一台设备：从表里删掉，它下一次请求就是 unknown device；挂着的长轮询当场回 401
      if (!fromBoard(req)) return reply(res, 403, { ok: false, error: '只接受总控台自己的页面' });
      const id = String(body.id || ''), d = devices.get(id);
      if (!d) return reply(res, 200, { ok: false, error: '没有这台设备' });
      devices.delete(id); devSeen.delete(id);        // 先从内存删：这一刻起就不认它
      endDeviceWaits(d);                             // 它挂着的 /api/state 不再等新交付（12/16 Astra 审 1：原来最长 25 秒内还会把新交付推给它）
      const se = saveDevices();
      remoteLog(`revoke ${id} ${d.name} ${d.login}${se ? `（设备表没写进去：${se}，每 ${Math.round(DEV_RETRY_MS / 1000)} 秒重试）` : ''}`);
      if (se) {                                      // 审查 M2 / 复审 N2：别让界面以为撤干净了；旧表挪开，补写之前重启就是空表（宁可全部重配，不让撤掉的回来）
        try { fs.renameSync(DEV_FILE, DEV_FILE + '.stale'); } catch {}
        return reply(res, 200, { ok: false, error: '已经不认这台了，但设备表没写进盘，正在重试；写好之前重启，所有手机都要重新配对' });
      }
      return reply(res, 200, { ok: true });
    }
    if (u.pathname === '/api/crash') {              // 墙顶横幅：一起退出的那一起「全部接回」（restore）/「停下」（stop）/「先不管」「知道了」（dismiss）
      if (String(body.action) === 'dismissExpired' && !fromBoard(req)) return reply(res, 403, { ok: false, error: '只接受总控台自己的页面' });
      return reply(res, 200, crashAction(String(body.id || ''), String(body.action || ''), !!req.headers.origin));   // /api/crash 远程端口不给（remote.mjs 的名单），只看 Origin
    }
    if (u.pathname === '/api/ack') {                // 「知道了」：意外退出的那张卡收起来，对话留在归档里
      if (archiveBlocked) return reply(res, 200, { ok: false, error: archiveBlocked });
      const it = archive.items[String(body.sid || '')];
      if (it && it.lost) { delete it.lost; saveArchive(); }
      return reply(res, 200, { ok: true });
    }
    if (u.pathname === '/api/auto') {               // 卡片上的自动续跑：cancel = 这一次交付不自动发了；now = 不等倒数，马上发
      const sid = String(body.sid || ''), s = sessions.find((x) => x.sid === sid);
      if (!s) return reply(res, 200, { ok: false, error: '这个会话已经不在了' });
      const a = autoArmed.get(sid), at = String(s.resultAt);
      if (body.op === 'cancel') { autoArmed.delete(sid); autoCanceled.set(sid, at); autoLog(s, 'cancel 你取消了'); return reply(res, 200, { ok: true }); }
      if (body.op === 'now') {
        if (!a || a.at !== at) return reply(res, 200, { ok: false, error: '它已经不在倒数了' });
        if (autoFiring) return reply(res, 200, { ok: false, error: '正在发另一条，过几秒再点' });
        fireAuto(withSuggest(s), a, true);
        return reply(res, 200, { ok: true });
      }
      return reply(res, 400, { error: 'op 要是 cancel 或 now' });
    }
    if (u.pathname === '/api/snooze') {             // 「先放着」带时间：{ sid, until（毫秒）} 推迟它这一次交付；{ sid, clear: true } 撤销
      const sid = String(body.sid || ''), s = sessions.find((x) => x.sid === sid), now = Date.now();
      if (!s) return reply(res, 400, { ok: false, error: '墙上没有这个会话' });
      if (body.clear === true) {
        if (snoozes[sid]) { delete snoozes[sid]; saveSnoozes(); console.log(`snooze ${new Date().toISOString()} ${sid.slice(0, 8)} clear`); }
        return reply(res, 200, { ok: true });
      }
      const until = Number(body.until);
      if (typeof body.until !== 'number' || !Number.isFinite(until) || until <= now || until > now + SNOOZE_MAX_MS) return reply(res, 400, { ok: false, error: '时间不对：要在现在之后、48 小时以内' });
      if (s.status === 'waiting' || s.ask) return reply(res, 200, { ok: false, error: '它在等你选，先放着会马上醒' });
      // 刚发了话、这一轮还没交付：记录里他的话一进来这一轮就没收尾（done 是 false），在跑的是 busy；他的话比交付新也算（兜底）
      if (s.status === 'busy' || !(s.done && s.result && s.resultAt) || (s.promptAt && Date.parse(s.promptAt) > Date.parse(s.resultAt))) return reply(res, 200, { ok: false, error: '刚发了话、它还没做完这一轮，不能先放着' });
      if (body.at !== undefined && String(body.at) !== String(s.resultAt)) return reply(res, 200, { ok: false, error: '它刚又交付了一次，先看一眼新的' });   // 界面看到的那一次和现在的不是同一次
      const ask = String((s.digest && (s.digest.ask || s.digest.head)) || '').slice(0, 300);
      snoozes[sid] = { until: Math.round(until), at: String(s.resultAt), setAt: now, ask }; saveSnoozes();
      console.log(`snooze ${new Date().toISOString()} ${sid.slice(0, 8)} set ${new Date(until).toISOString()}`);
      return reply(res, 200, { ok: true, until: snoozes[sid].until });
    }
    if (u.pathname === '/api/processed') {          // 界面把「审完了」告诉服务：map 新增 / 更新，clear 撤销。只增不整份替换：几个页面同时开着，后开的空页面不会把别人的清掉
      const okSid = (x) => typeof x === 'string' && /^[\w-]{8,64}$/.test(x);
      const m = body.map && typeof body.map === 'object' && !Array.isArray(body.map) ? body.map : {}; let ch = false;
      const onWall = new Set(sessions.map((x) => x.sid));      // 点的时候就在墙上：当场记成上过墙，不等下一拍扫描（点完马上关窗的也留得住）
      for (const [sid, at] of Object.entries(m).slice(0, 2000)) {
        if (!okSid(sid) || (typeof at !== 'string' && typeof at !== 'number')) continue;
        if (markProcessed(sid, at, Date.now(), onWall)) ch = true;
      }
      for (const sid of (Array.isArray(body.clear) ? body.clear : []).slice(0, 2000)) if (okSid(sid) && processed.delete(sid)) ch = true;
      if (ch) saveProcessed();                       // 变了才写（页面载入时整份重发，多半一笔都没变）
      return reply(res, 200, { ok: true, n: processed.size });
    }
    if (u.pathname === '/api/send') {
      const sid = String(body.sid || ''), human = !!req.headers.origin || !!rem;   // 带 Origin 的界面、配过对的手机 = 他本人（Antigravity 只认这两种）
      const args = [sid, String(body.text || '').trim(), body.files, human];
      const sent = (r) => { if (human && r.ok) resumeAfterSend(sid); return r; };   // 本人发话成功才解除这个窗口的重启静默：老读法和 stream 走同一处（reboot.test 按这一句核）
      if (body.stream !== true) return reply(res, 200, sent(await sendTo(...args)));
      // stream：一行一个 JSON。收下了先回 {"stage":"accepted"}（界面亮 ✓），最后一行和不带 stream 的应答一字不差（ok / delivered / error）。不带 stream 的老读法（手机、脚本）不变
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      let r; try { r = await sendTo(...args, '', { accepted: () => res.write(JSON.stringify({ stage: 'accepted' }) + '\n') }); }
      catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }      // 头已经发出去了，不能再走外层的 reply
      try { sent(r); } catch (e) { console.error('reboot-unmute', (e && (e.code || e.message)) || e); }      // 同上：解除静默出错只记日志，发话本身已经成了
      return res.end(JSON.stringify(r) + '\n');
    }
    if (u.pathname === '/api/upload') {             // 粘贴 / 拖进来的文件：存到 uploads，回它的路径
      const m = String(body.data || '').match(/^(?:data:[^;,]*;base64,)?([A-Za-z0-9+/=\s]+)$/);
      if (!m) return reply(res, 200, { ok: false, error: '文件内容读不出来' });
      const buf = Buffer.from(m[1], 'base64');
      if (!buf.length || buf.length > 30 * 1024 * 1024) return reply(res, 200, { ok: false, error: '单个文件最大 30 MB' });
      let dest;
      try { dest = uploadPath(body.name || 'file'); } catch (e) { return reply(res, 200, { ok: false, error: String(e.message || e) }); }
      fs.writeFileSync(dest, buf, { mode: 0o600 });
      return reply(res, 200, { ok: true, ...fileInfo((await normalizeFile(dest)) || dest) });
    }
    if (u.pathname === '/api/transcribe') {         // 手机录的音：存到 uploads（转不出来时还在，能重试），在这台 Mac 上转成文字，回给手机放进输入框当草稿（不自动发）
      const au = parseAudio(body);
      if (!au.ok) return reply(res, 200, { ok: false, error: au.error });
      let dest;
      try { dest = uploadPath('voice' + au.ext); } catch (e) { return reply(res, 200, { ok: false, error: String(e.message || e) }); }
      fs.writeFileSync(dest, au.buf, { mode: 0o600 });
      const ac = new AbortController();              // 手机断开了（锁屏、切走、网断）：没人收结果，别再占着 2 GB 的模型（11/27 FIX-1 S2）。用 res 的 close：req 的 close 在请求读完就响，不代表连接断了
      res.on('close', () => { if (!res.writableEnded) ac.abort(); });
      const t = await transcriber.transcribe(dest, { signal: ac.signal });
      if (t.cancelled) return;                        // 连接已经没了，没处可回；音频还留在 uploads
      return reply(res, 200, t.ok ? { ok: true, text: t.text, ms: t.ms, ...(t.truncated ? { truncated: true } : {}), ...fileInfo(dest) } : { ok: false, busy: t.busy === true, error: t.error, ...fileInfo(dest) });
    }
    if (u.pathname === '/api/pick') {               // 弹系统的选文件框；选的是磁盘上已有的文件，不用再传一遍
      const r = await osa(PICK_FILES, [String(body.prompt || '选要发给它的文件')], 600000);
      if (!r.ok) return reply(res, 200, { ok: true, files: [] });            // 取消也走这里
      const out = [];
      for (const line of r.out.split('\n').map((x) => x.trim()).filter(Boolean)) { const n = await normalizeFile(line); if (n) out.push(fileInfo(n)); }
      return reply(res, 200, { ok: true, files: out });
    }
    if (u.pathname === '/api/focus') return reply(res, 200, await focusSession(String(body.sid || '')));
    if (u.pathname === '/api/delete' && isAgySid(String(body.sid || ''))) { const bad = agyReject({}, agyHuman(!!req.headers.origin || !!rem)); if (bad) return reply(res, 200, { ok: false, error: bad }); }   // 删掉 agy 的归档只认他本人
    // 这三个里面的 scanSessions() 被节流后可能排在 250 毫秒以后：等它扫完再回，回完马上读 /api/state 的照旧看到新的墙（和节流之前一样）
    if (u.pathname === '/api/archive') {
      const sid = String(body.sid || ''); let closeWhy = '';
      if (isAgySid(sid)) { const g = agyCloseGate(body, !!req.headers.origin || !!rem); if (g.bad) return reply(res, 200, { ok: false, error: g.bad }); closeWhy = g.why; }   // 停掉 agy 窗口：他本人，或别的窗口带 why（agyCloseGate）
      const r = archiveSession(sid, body.force === true);
      if (closeWhy && r.ok && r.keep !== undefined) agyCloseLog(sid.slice(0, 8) + ' archive' + (body.force === true ? ' force' : ''), closeWhy);   // 只记这一次真归档的（已经在归档里的重试也回 ok、不带 keep）；打断在跑的写 force
      await scanSessions();
      return reply(res, 200, r);
    }
    if (u.pathname === '/api/unarchive') { const r = await unarchive(String(body.sid || ''), !!req.headers.origin || !!rem); await scanSessions(); return reply(res, 200, r); }
    if (u.pathname === '/api/delete') { const r = await deleteSession(String(body.sid || '')); await scanSessions(); return reply(res, 200, r); }
    if (u.pathname === '/api/new') {
      // 开窗口的一方（比如总指挥窗口）可以只说档位 tier（heavy / standard / light），由 route.mjs 翻成模型和强度；不说档位就和以前一样。
      // 档位写错在这里直接拦下，不开窗口：悄悄退回默认，调用方会以为已经省了钱。账号（account）是另一维，和档位互不影响。
      // 谁开的这个窗口（架构视图）：带 Origin 的是界面自己发的 = 他本人，不记；body.from 正好是一个活会话的 sid 就用它；
      // 否则现在就按端口去认（趁调用方的 curl 还连着；newSession 要好几秒），newSession 成功以后再等结果。认不出就不记，/api/new 照常。
      const fromOk = typeof body.from === 'string' && allSessions.some((x) => x.sid === body.from);
      const who = req.headers.origin ? null : fromOk ? Promise.resolve({ sid: body.from, how: 'from' }) : findCaller(req.socket.remotePort).then((sid) => (sid ? { sid, how: 'lsof' } : null), () => null);
      if (body.provider === 'droid') { const bad = droidReject(body); if (bad) return reply(res, 200, { ok: false, error: bad }); }   // 要在 routeNew 之前：它把 codex 以外的都当 claude 翻档位
      if (body.provider === 'antigravity') {                 // 同上，而且整个不走 routeNew / 派活单 / 认调用方：只有他本人开（见 agy.mjs）
        if (!CONFIG.antigravity) return reply(res, 200, { ok: false, error: 'Antigravity 没有打开（config.json 的 antigravity）' });
        const human = !!req.headers.origin || !!rem, bad = agyReject(body, agyHuman(human), agyModels && agyModels.ids);
        if (bad) { console.log(`agy ${new Date().toISOString()} - reject ${agyHuman(human) ? 'param' : 'not-human'}`); return reply(res, 200, { ok: false, error: bad }); }
        const r = await newSession(String(body.prompt || ''), String(body.cwd || '~'), { provider: 'antigravity', model: body.model || '', human, files: body.files, project: body.project && typeof body.project === 'object' ? body.project : null });
        if (r.ok) { await refreshPanes(); try { await refreshPending(); } catch {} pokeState(); }
        return reply(res, 200, r);
      }
      const rt = routeNew({ provider: body.provider, model: body.model, effort: body.effort, tier: body.tier });
      if (!rt.ok) return reply(res, 200, rt);
      if (body.codeMode != null && typeof body.codeMode !== 'boolean') return reply(res, 200, { ok: false, error: 'codeMode 只能是 true 或 false' });   // "1"、1 这类写法不猜：只有 true 才开
      // 派活单（brief，11/24 brief-v2）：带了才核。缺栏、空白、只写「无」、派给和 tier / model 对不上，都和写错档位一样：报错、不开窗口，不悄悄忽略。
      // prompt 也递给 briefNew（FIX-1）：prompt 里又写一张派活单要拒，长度上限算的是派活单加 prompt。"" / false / 0 也算带了（!= null），由 briefNew 报「要是一个对象」。
      // brief 是 undefined 或 null = 没带，prompt 和以前一字不差（界面新任务、⌘T、手机远程、newwin.py、auto.py 都不带）。齐了拼在 prompt 前面，prompt 也给了就接在后面。
      let prompt = String(body.prompt || '');
      const withBrief = body.brief != null;
      if (withBrief) {
        const bf = briefNew(body.brief, rt, prompt);
        if (!bf.ok) { console.log(`brief ${new Date().toISOString()} - reject missing=${bf.missing.join(',') || '-'} problems=${bf.problems.length}`); return reply(res, 200, bf); }
        prompt = bf.text + (prompt.trim() ? '\n\n' + prompt.trim() : '');
      }
      const r = await newSession(prompt, String(body.cwd || '~'), { provider: body.provider, model: rt.model, effort: rt.effort, account: body.account, fromUi: !!req.headers.origin, files: body.files, project: body.project && typeof body.project === 'object' ? body.project : null, codeMode: body.codeMode === true, ...(body.provider === 'droid' ? { auto: body.auto } : {}) });
      if (r.ok) { await refreshPanes(); try { await refreshPending(); } catch {} pokeState(); if (rt.tier) console.log(`route ${new Date().toISOString()} ${r.name} ${rt.tier} ${body.provider === 'codex' ? 'codex' : 'claude'} ${rt.model || '-'} ${rt.effort}`); if (withBrief) console.log(`brief ${new Date().toISOString()} ${r.name} ok`); }
      // Auto 选档第一步（12/9）：他本人开的 Claude 窗口（AUTO_WATCH_PICKED：选没选模型都算），开完再在后台问一次档位，只写日志（不 await：开窗口不等它）
      if (r.ok) { const ao = { human: !!req.headers.origin || !!rem, provider: body.provider, model: body.model, effort: body.effort, tier: body.tier, brief: body.brief, prompt: body.prompt };
        const sv = (x) => (typeof x === 'string' ? x.trim().slice(0, 40) : '');
        if (AUTO_WATCH_PICKED ? autoWatch(ao) : autoEligible(ao)) shadowTier(body.prompt, r.name, rt, { opened: new Date().toISOString(), claudeName: r.claudeName || '', picked: { model: sv(body.model), effort: sv(body.effort) }, eligible: autoEligible(ao) }); }
      if (r.ok && withBrief) r.brief = true;               // 带了派活单才带 brief: true；没带的应答和以前一样
      if (r.ok && who) {
        const w = await who;
        if (w) {
          spawns[r.name] = { by: w.sid, at: Date.now() }; try { saveSpawns(); } catch {}
          console.log(`spawn ${new Date().toISOString()} ${r.name} ${w.sid.slice(0, 8)} ${w.how}`);
          r.by = w.sid;                                    // 应答里带上：调用方看得到自己被记成了谁
        }
      }
      return reply(res, 200, r.ok && rt.tier ? { ...r, route: { tier: rt.tier, model: rt.model, effort: rt.effort, why: rt.why } } : r);   // 声明了档位才带 route：调用方看得到最后用了什么
    }
    if (u.pathname === '/api/update/open') {        // 顶栏「安装 X.Y.Z」：打开下好、核过 sha256 的 dmg（不在远程白名单里，手机点不了）
      if (!fromBoard(req)) return reply(res, 403, { ok: false, error: '只接受总控台自己的页面' });
      const st = updater && updater.state(), v = updater && updater.view();
      if (!v || !v.ready || !st.file || !fs.existsSync(st.file)) return reply(res, 200, { ok: false, error: '新版还没下好', page: v ? v.page : null });
      if (SANDBOX) { console.log(`update ${new Date().toISOString()} dry:open ${st.file}`); return reply(res, 200, { ok: true, dry: true }); }
      const r = await run('/usr/bin/open', [st.file]);
      console.log(`update ${new Date().toISOString()} open ${st.fileVer} ${r.ok ? 'ok' : r.err}`);
      return reply(res, 200, { ok: r.ok, error: r.err });
    }
    if (u.pathname === '/api/update/check') {       // 「检查更新」：马上查一次（不等一天）；测试也走它
      if (!fromBoard(req)) return reply(res, 403, { ok: false, error: '只接受总控台自己的页面' });
      if (!updater) return reply(res, 200, { ok: false, error: '这台没开检查更新' });
      await updater.tick(true);
      return reply(res, 200, { ok: true, update: updater.view(), error: updater.state().error });
    }
    if (u.pathname === '/api/open') {               // 正文里的本机路径被点了（11/12 Khalil：「把资料直接把链接给我，我可以直接点进去」）
      if (!fromBoard(req)) return reply(res, 403, { ok: false, error: '只接受总控台自己的页面' });
      const { p, error } = localPath(body.path); if (error) return reply(res, 200, { ok: false, error });
      let action = openAction(p);
      if (!action) return reply(res, 200, { ok: false, error: '这个文件不在了：' + p });
      if (body.reveal === true) { try { action = fs.statSync(fs.realpathSync(p)).isDirectory() ? 'open' : 'reveal'; } catch {} }   // 预览顶栏「在访达中显示」（11/25 Khalil）：文件在访达里选中，文件夹直接打开，不管类型表怎么说
      if (SANDBOX) { console.log(`open ${new Date().toISOString()} dry:${action} ${p}`); return reply(res, 200, { ok: true, action, dry: true }); }   // 试验场里只写日志，不真打开
      const r = await run('/usr/bin/open', action === 'open' ? [p] : ['-R', p]);
      return reply(res, 200, { ok: r.ok, action, error: r.err });
    }
    if (u.pathname === '/api/preview') {            // 正文里的路径点了：网页、PDF、图、音视频、文本在总控台里看（11/15 Khalil：「点 HTML 还要到浏览器里」「访达里的这种文件预览，也直接在我们的 APP 里打开」）
      if (!fromBoard(req)) return reply(res, 403, { ok: false, error: '只接受总控台自己的页面' });
      if (body.paths !== undefined) {               // 一条交付里写了好几个图片路径：合成一个图集（11/15 Khalil：「直接把这些照片做成一个合集，我就不要一个一个去点开」）
        if (!Array.isArray(body.paths)) return reply(res, 200, { ok: false, error: '不是路径列表' });
        const list = body.paths.slice(0, 400).map((x) => localPath(x).p).filter(Boolean);                       // 不是完整路径的直接丢掉
        const cv = body.canvas === true;           // 好几个网页路径（界面的「画布 · N 个」、vN.html 的「并排看全部版本」）：摆成一张画布（11/24 Khalil 批）
        const many = cv ? preview.registerCanvas(list) : preview.registerMany(list);
        if (many.ok) console.log(`preview ${new Date().toISOString()} ${many.kind} ${many.items.length} 个文件（${new Set(many.items.map((i) => i.dir)).size} 个文件夹${many.otherDirs ? `，别的文件夹另有 ${many.otherDirs} 个没摆` : ''}）`);
        return reply(res, 200, many.ok ? many : { ok: false, reason: many.error, error: many.error === 'not-ready' ? '预览还没准备好，过一秒再点' : cv ? (many.split ? '这些网页不在同一个文件夹，画布只摆同一个文件夹里的' : '这些网页凑不齐两个能打开的') : '这些图都打不开了' });
      }
      const { p, error } = localPath(body.path); if (error) return reply(res, 200, { ok: false, error });
      const r = preview.register(p);
      if (r.ok) console.log(r.kind === 'gallery' || r.kind === 'canvas' ? `preview ${new Date().toISOString()} ${r.kind} ${r.dir} ${r.items.length}/${r.total}` : `preview ${new Date().toISOString()} ${r.kind} ${r.dir}/${r.name}`);
      return reply(res, 200, r.ok ? r : { ok: false, reason: r.error, error: r.error === 'missing' ? '这个文件不在了：' + p : r.error === 'not-ready' ? '预览还没准备好，过一秒再点' : '这个文件不能在这里预览' });   // reason 不是 not-ready 时界面改走 /api/open（no-preview：文件夹、Word 这类；missing：由 /api/open 报同一句错）
    }
    if (u.pathname === '/api/preview/stat') {       // 自动刷新（12/1）：图、PDF、音视频、文本、图集开着时，界面每 1.5 秒问一次这几个网址的文件变了没有。只回 mtime 和大小（preview.mjs 的 stat：同一把钥匙），不在了回 null，编号不认得（被挤掉、服务重启过）回 false；不记日志（一秒多一次）
      if (!fromBoard(req)) return reply(res, 403, { ok: false, error: '只接受总控台自己的页面' });
      if (!Array.isArray(body.urls)) return reply(res, 200, { ok: false, error: '不是网址列表' });
      return reply(res, 200, { ok: true, stats: body.urls.slice(0, 400).map((x) => preview.stat(x)) });
    }
    if (u.pathname === '/api/remote/preview') {     // 手机远程的预览（C1）：只给这个会话对话里出现过的文件，见 rpEvidence / rpFile
      if (!rem || !rem.dev) return reply(res, 403, { ok: false, error: '只给手机远程用' });
      const sid = typeof body.sid === 'string' ? body.sid : '', sid8 = (/^[\w-]{1,8}/.exec(sid) || [''])[0];
      const ev = sid ? rpEvidence(sid) : null;
      const no = (why, code, reason, error) => { remoteLog(`rpreview ${rem.dev.id} ${sid8 || '-'} deny ${why}`); return reply(res, code, { ok: false, reason, error }); };
      if (!ev) return no('no-session', 404, 'missing', '没有这段对话记录');
      if (body.paths !== undefined) {
        if (!Array.isArray(body.paths)) return no('bad-paths', 400, 'bad', '不是路径列表');
        const seen = new Set(), items = []; let skipped = 0;
        for (const raw of body.paths.slice(0, 400)) {
          const f = rpFile(raw, ev);
          if (f.why || (f.kind !== 'image' && f.kind !== 'video')) { skipped++; continue; }
          if (seen.has(f.real)) continue; seen.add(f.real);
          if (items.length < 200) items.push({ name: f.name, kind: f.kind, dir: f.dir, url: rpKey(rem.dev, rem.login, f), v: f.v });   // v：这一份内容的版本，和取到时的 x-file-version 一样（12/22）
        }
        if (!items.length) return no('gallery-empty', 404, 'no-preview', '这些图不在这段对话里，或者打不开了');
        remoteLog(`rpreview ${rem.dev.id} ${sid8} ok gallery ${items.length}`);
        return reply(res, 200, { ok: true, kind: 'gallery', total: seen.size, truncated: seen.size > items.length, skipped, items });
      }
      const f = rpFile(body.path, ev);
      if (f.why === 'folder') {
        const g = rpGallery(f.real, f.id);
        if (g.why === 'missing') return no('folder-missing', 404, 'missing', '这个文件夹不在了');
        if (g.why) return no('folder-' + g.why, 200, 'no-preview', g.why === 'shallow' ? '主目录这一层的文件夹远程不列' : '这个文件夹里不是一组图或视频，远程看不了');
        const items = g.media.map((m) => ({ name: m.name, kind: m.kind, dir: f.real, url: rpKey(rem.dev, rem.login, { real: m.real, name: m.name, id: m.id }), v: m.v }));
        remoteLog(`rpreview ${rem.dev.id} ${sid8} ok folder ${items.length}`);
        return reply(res, 200, { ok: true, kind: 'gallery', name: path.basename(f.real), dir: f.real, total: g.total, truncated: g.truncated, items });
      }
      if (f.why === 'no-preview') return no(f.why, 200, 'no-preview', '这种文件远程预览不了');
      if (f.why === 'missing') return no(f.why, 404, 'missing', '这个文件不在了');
      if (f.why === 'link' || f.why === 'hidden') return no(f.why, 404, 'not-in-conversation', f.why === 'link' ? '这是指到别处的链接，远程不给看' : '点开头的文件夹（.ssh、.git 这类）远程不给看');
      if (f.why) return no(f.why, 404, 'not-in-conversation', '这个文件不在这段对话里，远程不给看');
      const r = { ok: true, kind: f.kind, name: f.name, dir: f.dir };
      if (f.kind === 'text' || f.kind === 'markdown') { const o = rpOpen(f.real, f.id), t = o && readText(f.real, o.size, o.fd); if (o) fs.closeSync(o.fd); if (!t) return no('missing', 404, 'missing', '这个文件不在了'); r.text = t.text; r.truncated = t.truncated; }   // 从核过的那个 fd 读（11/22）
      else { r.url = rpKey(rem.dev, rem.login, f); r.v = f.v; }
      remoteLog(`rpreview ${rem.dev.id} ${sid8} ok ${f.kind} ${rpName(f.name)}`);
      return reply(res, 200, r);
    }
    if (u.pathname === '/api/remote/work') {        // 手机「作品」（12/16）：按作品 id 取原件的钥匙网址（钥匙同远程预览：绑这台设备、登录名、真身和 dev+ino，30 分钟）。只给作品索引里的，见 workFile
      if (!rem || !rem.dev) return reply(res, 403, { ok: false, error: '只给手机远程用' });
      const one = typeof body.id === 'string', ids = one ? [body.id] : body.ids;
      if (!Array.isArray(ids) || !ids.length || ids.length > 60 || !ids.every((x) => typeof x === 'string' && WORK_ID.test(x))) { remoteLog(`rwork ${rem.dev.id} deny bad-ids`, 'rw:bad'); return reply(res, 400, { ok: false, reason: 'bad', error: '不是作品编号（一次最多 60 个）' }); }
      const items = [], why = {}; let skipped = 0;
      for (const id of [...new Set(ids)]) {
        const f = workFile(id);
        if (f.why) { skipped++; why[f.why] = (why[f.why] || 0) + 1; continue; }
        items.push({ id, name: f.name, kind: f.kind, url: rpKey(rem.dev, rem.login, f), v: f.v });
      }
      const whyLine = Object.entries(why).map(([k, n]) => k + ':' + n).join(',');
      if (one) {
        if (!items.length) { const k = Object.keys(why)[0]; remoteLog(`rwork ${rem.dev.id} deny ${k}`); return reply(res, k === 'no-preview' ? 200 : 404, { ok: false, reason: k === 'missing' ? 'missing' : k === 'no-preview' ? 'no-preview' : 'not-in-works', error: k === 'missing' ? '原件不在了' : k === 'link' ? '这是指到别处的链接，远程不给看' : k === 'unverified' ? '这一项没法确认是新交付的（旧版作品索引收的，或者对话记录被改写、换过文件以后才收进来），远程先不给看' : k === 'hidden' ? '点开头的文件夹（.ssh、.git 这类）远程不给看' : k === 'no-preview' ? '这种文件远程预览不了' : '这个作品不在作品索引里了' }); }
        remoteLog(`rwork ${rem.dev.id} ok ${items[0].kind} ${rpName(items[0].name)}`);
        return reply(res, 200, { ok: true, kind: items[0].kind, name: items[0].name, url: items[0].url, v: items[0].v });
      }
      remoteLog(`rwork ${rem.dev.id} ok many ${items.length}${skipped ? ' skip ' + whyLine : ''}`);
      return reply(res, 200, { ok: true, kind: 'gallery', total: items.length, truncated: false, skipped, items });   // total 同远程预览（能给的个数）：跳过的另记 skipped，手机「全部存」不重复算
    }
    if (u.pathname === '/api/reveal') {             // 只在访达里选中，不直接打开（路径是模型写的，不能当命令跑）
      let p = String(body.path || '').trim().replace(/^~(?=$|\/)/, HOME);
      if (!path.isAbsolute(p)) return reply(res, 200, { ok: false, error: '不是完整路径' });
      if (!fs.existsSync(p)) return reply(res, 200, { ok: false, error: '这个文件不在了：' + p });
      const r = await run('/usr/bin/open', ['-R', p]);
      return reply(res, 200, { ok: r.ok, error: r.err });
    }
    if (u.pathname === '/api/answer') {             // 用户在卡片上点了选择框里的某一项（只对总控台自己开的后台会话）
      const name = String(body.name || '');
      if (!/^ccb-[\w-]+$/.test(name)) return reply(res, 400, { ok: false, error: '不是总控台开的会话' });
      if (Object.hasOwn(agys, name)) { const bad = agyReject({}, agyHuman(!!req.headers.origin || !!rem)); if (bad) return reply(res, 200, { ok: false, error: bad }); }   // agy 的选择框（多半是「允许跑这条命令吗」）也只有他本人能点
      return reply(res, 200, await answerRoute(name, body, rem));
    }
    if (u.pathname === '/api/attach') {             // 把后台会话接到一个终端标签里看
      const name = String(body.name || '');
      if (!/^ccb-[\w-]+$/.test(name)) return reply(res, 400, { ok: false, error: '不是总控台开的会话' });
      return reply(res, 200, await openAttach(name));
    }
    if (u.pathname === '/api/cancel') {             // 取消一个还没跑起来的新会话（只关自己开的）
      const name = String(body.name || '');
      if (!/^ccb-[\w-]+$/.test(name) || !pending.some((p) => p.name === name)) return reply(res, 404, { ok: false, error: '没有这个待处理的新任务' });
      let closeWhy = '';
      if (Object.hasOwn(agys, name) || fs.existsSync(agyTapFile(name))) { const g = agyCloseGate(body, !!req.headers.origin || !!rem); if (g.bad) return reply(res, 200, { ok: false, error: g.bad }); closeWhy = g.why; }   // 取消「启动中」的 Antigravity：他本人，或别的窗口带 why（agyCloseGate）；登记丢了只剩 tap 的（重复份）也是 Antigravity
      const r = await tmuxFor(name, ['kill-session', '-t', name]);
      if (closeWhy && r.ok) agyCloseLog(name + ' cancel', closeWhy);
      launches.delete(name);
      if (r.ok) dupPanes.delete(name);
      if (r.ok) {   // 当场清掉，不等 pruneWins 数拍：卡片立刻消失，设置文件不留到下一次同名窗口
        pending = pending.filter((p) => p.name !== name);
        pendDone = ++pendN;   // 取消这一刻已经开始、还没算完的那次 refreshPending 从此算旧：它算完不会把刚取消的这个窗格写回 pending（12/8 换底，审查「换底」第 5 条）
        if (Object.hasOwn(droids, name)) { const a = droids[name]; delete droids[name]; droidAmbig.delete(name); dropDroidSettings(a && a.settings); if (a && a.sid) droidTracks.delete(a.sid); saveDroids(); }
        else if (Object.hasOwn(agys, name)) { const a = agys[name]; delete agys[name]; if (a && a.cid) agyTracks.delete(a.cid); dropAgyFiles(name); saveAgys(); }
      }
      return reply(res, 200, { ok: r.ok, error: r.err });
    }
    return reply(res, 404, { error: 'not found' });
  } catch (e) {
    reply(res, 500, { error: String((e && e.message) || e) });
  }
};
const server = http.createServer((req, res) => handle(req, res, 'local'));

server.on('error', (e) => { console.error('listen', e.message); process.exit(1); });
const preview = startPreview({ port: PREVIEW_PORT, home: HOME_REAL, log: (m) => console.log(`preview ${new Date().toISOString()} ${m}`) });
server.listen(PORT, '127.0.0.1', () => {
  console.log(`cc-board ${new Date().toISOString()} http://127.0.0.1:${PORT}/?k=${TOKEN} pid=${process.pid}`);
  if (small) small.start();                          // 清掉上一次留下的临时小图。同一条：端口是自己的了才清
  sweepVoiceAtStart();                               // 端口是自己的了才清上一次留下的转写进程组（FIX-2 N1）
  if (REMOTE.on && REMOTE_PORT_BAD) { remoteDown = 'bad port'; remoteLog(`listen 远程端口写错（${REMOTE_PORT_RAW.slice(0, 20)}），不听，手机连不上`); }
  else if (REMOTE.on) {                              // 远程端口：只在 remote 开着时听，也只听 127.0.0.1（tailscale serve 在本机转过来）。听不上不连累总控台本身
    const rs = http.createServer((req, res) => handle(req, res, 'remote'));
    rs.requestTimeout = 180000; rs.headersTimeout = 10000; rs.maxConnections = 64;   // 远程的连接比本机收紧：没配对的设备挂不住连接（头 10 秒）；整个请求放到 180 秒，B6 手机在慢网上传几十 MB 的附件要这么久，没配对的在读正文之前就被拦掉
    const tryListen = () => { try { rs.listen(REMOTE_PORT, '127.0.0.1'); } catch (e) { remoteDown = String((e && e.code) || e); } };
    rs.on('listening', () => { remoteDown = ''; remoteLog(`listen 127.0.0.1:${REMOTE_PORT}（tailscale serve 指向这里）`); });
    rs.on('error', (e) => {                          // 被占着（别的进程先听了这个端口）：手机的请求会落到它那里，所以不出码；隔一阵再试，占着的走了就接上
      remoteDown = String((e && e.code) || (e && e.message) || e);
      remoteLog(`listen 127.0.0.1:${REMOTE_PORT} 没听上（${remoteDown}），手机连不上，${Math.round(REMOTE_RETRY_MS / 1000)} 秒后再试`, 'listen:' + remoteDown);
      setTimeout(tryListen, REMOTE_RETRY_MS).unref();
    });
    tryListen();
  }
  console.log(`tmux ${new Date().toISOString()} -S ${TMUX_SOCKET}`);
  if (!READONLY) for (const [sid, it] of Object.entries(archive.items)) if (it.state === 'archiving') scheduleStop(sid);   // 上次没来得及停的，接着办
  if (!READONLY) for (const c of Object.values(archive.crashes || {})) if (c.state === 'running' || c.state === 'waiting') {
    c.state = 'stopped'; c.why = c.reboot && c.stop ? 'user' : 'restart'; c.stop = false;
  }
  if (!READONLY) {
    // 上次服务可能在存好名字后中断。原开窗回调已不在，改由本次扫描观察，不能重复开。
    for (const [sid, it] of Object.entries(archive.items)) if (it.state === 'restoring') {
      if (!Number.isFinite(it.restoreAt)) it.restoreAt = Date.now();
      if (archive.crashes[it.crash]?.auto?.pending === sid) it.observing = true;
    }
    for (const c of Object.values(archive.crashes)) if (c.reboot && c.why === 'restart' && Array.isArray(c.tried)) {
      c.tried = c.tried.filter(sid => archive.items[sid]?.state !== 'archived' || c.failed.includes(sid));
      if (c.auto?.pending && !c.tried.includes(c.auto.pending)) delete c.auto.pending;
      const observing = c.tried.filter(sid => archive.items[sid]?.state === 'restoring' && (archive.items[sid].observing || c.auto?.pending === sid));
      c.done = Math.max(c.done, c.tried.length - c.failed.length - observing.length);
    }
    try {
      rebootAtStart();
    } catch (e) { console.error('reboot-start', e.code || e.message); }
  }
  if (!READONLY) try { if (fs.statSync(TMUX_EXIT_LOG).size > 1 << 20) fs.writeFileSync(TMUX_EXIT_LOG, tailLines(TMUX_EXIT_LOG, 2000)); } catch {}   // 看护写的日志超过 1 MB 留最后 2000 行
  if (!READONLY) { purgeDeleted(false); setTimeout(expireArchive, EXPIRE_DELAY_MS).unref(); purgeUploads(); purgeTaps(LIMITS_DIR); setInterval(() => { purgeDeleted(); purgeUploads(); purgeTaps(LIMITS_DIR); }, 12 * 3600 * 1000); }
  if (!READONLY) try { fs.writeFileSync(SERVER_FILE, JSON.stringify({ pid: process.pid, port: PORT, at: Date.now() }) + '\n'); } catch (e) { console.log(`datadir ${new Date().toISOString()} 记不了 ${SERVER_FILE}：${e.message}`); }
  if (CONFIG.codex) findCodex();
  if (CONFIG.droid) findDroid();
  if (CONFIG.antigravity) findAgy();
  refreshAccounts(); setInterval(refreshAccounts, 30000);
  if (updater) { setTimeout(() => updater.tick(), (SANDBOX && Number(process.env.CCBOARD_UPDATE_DELAY_MS)) || 60000).unref(); setInterval(() => updater.tick(), 3600000).unref(); }   // 起来一分钟后查一次，之后每小时看一眼（一天只真连一次）
  fastLoop(); slowLoop(); suggestLoop(); droidApiLoop(); limitsLoop(); scrubTmuxEnv(); parkLoop(); watchRecords();
});
