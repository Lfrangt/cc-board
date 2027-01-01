/**
 * [INPUT]: 只依赖 node:fs。server.mjs 交进来 Claude 对话记录的路径（或别的线 track 里记下的第一句）。
 * [OUTPUT]: 导出 cleanFirst()、firstFromHead()、readFirst()、FirstBook、plainTitle()、HEAD_BYTES、RETRY_MS
 * [POS]: 窗口「开窗口时说的第一句话」，手机墙标题在 duty 写出来之前的兜底（12/4：最近一句常常只有一两个字）。
 *        Track 读长记录只读最后 4 MB（TAIL_FIRST），看不到开头那句，所以这里单独读文件开头 HEAD_BYTES，每个窗口只读一次。
 *        取的是开头几句里第一句「去掉图片占位、链接、路径、转发头、系统提示以后还剩 2 个字以上」的。
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
import fs from 'node:fs';

export const HEAD_BYTES = 256 << 10;
export const RETRY_MS = 60000;   // 没定论的窗口（还没说出像样的话）同一个至少隔这么久才再读：手机几秒拉一次 /api/state
const MAX_TRIES = 8;          // 开头最多看几句人话

// 去掉不是「他说的话」的部分；剩下不到 2 个字回 ''
export function cleanFirst(text) {
  let t = String(text || '');
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ');
  t = t.replace(/^\s*【总控台转发[^】\n]*】[^\n]*\n?/, '');                         // 转发抬头那一行
  t = t.replace(/^\s*这是别的窗口经总控台转来的话[^\n]*\n?/m, '');                    // 转发的固定说明
  t = t.replace(/<\/?[a-zA-Z][\w-]*(\s[^<>]*)?>/g, ' ');                             // <relayed-message …> 这类标签（只拆标签，留正文）
  t = t.replace(/\[Image #\d+\]/g, ' ');
  t = t.replace(/https?:\/\/[\x21-\x7e]+/g, ' ');                                   // 链接只吃 ASCII：后面紧跟的中文留着
  t = t.replace(/(~|\/Users|\/private|\/tmp|\/Volumes)\/[^\n]*?\.(png|jpe?g|gif|heic|webp|pdf|mov|mp4|m4a|wav|txt|md|json|html|zip)(?![\w.])/gi, ' ');   // 拖进来的文件路径后面直接接话（「…/图.png后面的话」）：只吃到扩展名
  t = t.replace(/^[ \t]*(~|\/Users|\/private|\/tmp|\/Volumes)\/.*$/gm, ' ');            // 单独一行的路径整行去掉（附件路径里常有空格：Application Support）
  t = t.replace(/(^|\s)(~|\/Users|\/private|\/tmp|\/Volumes)\/\S+/g, ' ');
  t = t.replace(/附件（先看这些文件再开始）：?/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  return t.length >= 2 ? t.slice(0, 120) : '';
}

// Claude 记录的一行是不是他（或转发来的）说的话；是就回原文，不是回 null
function humanText(d) {
  if (!d || d.type !== 'user' || d.isMeta || d.isCompactSummary) return null;
  const c = d.message && d.message.content;
  let text;
  if (typeof c === 'string') text = c;
  else if (Array.isArray(c)) {
    if (c.some((x) => x && x.type === 'tool_result')) return null;
    text = c.filter((x) => x && x.type === 'text').map((x) => x.text || '').join('\n');
  } else return null;
  const head = text.trimStart();
  if (!head || head.startsWith('<') || /^This session is being continued/.test(head) || /^Caveat: /.test(head)) return null;
  return text;
}

// 文件开头那一段（可能最后一行是半截）→ { text, final }：text 是第一句像样的话（没有是 ''）；
// final = 结论定了（找到了，或已经看满 MAX_TRIES 句，或 full = 这一段已经是 HEAD_BYTES 满的、后面的不会再看）。没定论的过一会儿再读
export function firstFromHead(chunk, full = false) {
  let tries = 0;
  for (const line of String(chunk || '').split('\n')) {
    if (!line.includes('"user"')) continue;
    let d; try { d = JSON.parse(line); } catch { continue; }
    const text = humanText(d); if (text == null) continue;
    const t = cleanFirst(text); if (t) return { text: t, final: true };
    if (++tries >= MAX_TRIES) return { text: '', final: true };
  }
  return { text: '', final: !!full };
}

export function readFirst(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(HEAD_BYTES), n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0);
    return firstFromHead(buf.subarray(0, n).toString('utf8'), n >= HEAD_BYTES);
  } catch { return null; }                                             // 读不到 = 不知道，下次再试
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}

// 每个窗口的第一句：定了就记住；没定论（只有图片 / 链接、记录还没写、别的线还没读到第一句）不记，同一个窗口隔 RETRY_MS 再看。
// get(sid, src)：src = { file }（Claude 的记录路径）或 { raw }（别的线 track 里记下的第一句原文）。回第一句或 null。
export class FirstBook {
  constructor({ now = () => Date.now(), read = readFirst, max = 2000 } = {}) { this.now = now; this.read = read; this.max = max; this.done = new Map(); this.tried = new Map(); }
  get(sid, src) {
    if (this.done.has(sid)) return this.done.get(sid) || null;
    const t = this.now(), last = this.tried.get(sid);
    if (last !== undefined && t - last < RETRY_MS) return null;
    let r = null;
    if (src && src.file) r = this.read(src.file);                                       // null = 读不到文件
    else if (src && typeof src.raw === 'string' && src.raw.trim()) { const c = cleanFirst(src.raw); r = { text: c, final: true }; }   // 别的线：有原文就是定了（第一句不会变）
    if (r && r.final) {
      if (this.done.size >= this.max) this.done.clear();
      this.done.set(sid, r.text); this.tried.delete(sid); return r.text || null;
    }
    if (this.tried.size >= this.max) this.tried.clear();
    this.tried.set(sid, t);
    return (r && r.text) || null;
  }
}

// 发给界面的 title：别的线（Antigravity 等）的 title 取自第一句原文，转发来开的窗口会是「【总控台转发 · 来自 …」抬头；
// 这种换成第一句正文（12/4）。没有第一句就照旧。
export function plainTitle(title, first) {
  return typeof title === 'string' && /^\s*【总控台转发/.test(title) && first ? first.slice(0, 28) : title;
}
