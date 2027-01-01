// 常设岗位名单（config 的 org.standing）：名单里的会话不自动收工、不去问小模型。纯函数，不读全局状态，读文件的函数由调用方传进来。
// 名单文件和 org.seats 的点名文件同一种写法：第一行开头是窗口名（只进日志），文件里任何地方的会话号（8-4-4-4-12）都算。
// 名单读不懂（config 有写错的条目、文件读不了、一个会话号都没有）时 ok: false：调用方这一轮谁都不收，不当成「名单是空的」放行。

export const ROLE_RE = /^[\p{L}\p{N}_.:-]{1,40}$/u;
const PATH_RE = /^(?:~\/|\/)./;
// 不限十六进制，同 server.mjs 的 UUID_RE：测试夹具的会话号带字母
const UUID_RE = /[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{12}/gi;
export const HEAD_MAX = 65536;
export const MISSING_EVERY_MS = 24 * 3600000;

// v 是 config 里 org.standing 的原样。写错的那一条丢掉、计进 bad；整个不是对象当没写、bad = 1
export function parseStanding(v) {
  if (v === undefined) return { standing: {}, bad: 0 };
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { standing: {}, bad: 1 };
  const standing = {}; let bad = 0;
  for (const [k, f] of Object.entries(v)) {
    if (ROLE_RE.test(k) && typeof f === 'string' && PATH_RE.test(f)) standing[k] = f; else bad++;
  }
  return { standing, bad };
}

// bad：config 校验时丢掉的条数（parseStanding 的 bad）。写错一条也当读不懂：那个岗位悄悄失去保护，就是名单要堵的事故
export function readStanding(conf, readFile, home, bad = 0) {
  if (bad > 0) return { ok: false, err: `config 的 org.standing 有 ${bad} 条写错`, roles: [] };
  const roles = [];
  for (const [role, file] of Object.entries(conf || {})) {
    let txt;
    try { txt = String(readFile(file.replace(/^~(?=\/)/, home))).slice(0, HEAD_MAX); }
    catch (e) { return { ok: false, err: `岗位「${role}」的名单文件 ${file} 读不了（${e && (e.code || e.message)}）`, roles: [] }; }
    const ids = [...new Set((txt.match(UUID_RE) || []).map((x) => x.toLowerCase()))];
    if (!ids.length) return { ok: false, err: `岗位「${role}」的名单文件 ${file} 里没有会话号`, roles: [] };
    const name = (String(txt.split('\n')[0] || '').trim().match(/^[^\s\[（(]+/) || [''])[0].slice(0, 80);
    roles.push({ role, file, name, ids });
  }
  return { ok: true, err: '', roles };
}

export function standingRole(sid, r) {
  if (!r || !r.ok) return null;
  const id = String(sid || '').toLowerCase();
  for (const x of r.roles) if (x.ids.includes(id)) return x.role;
  return null;
}

// memo：调用方持有的 Map（岗位 + 会话号 → 上次记的时间），同一对 24 小时内只出一次
export function missingLines(r, liveSids, now, memo) {
  const out = [];
  if (!r || !r.ok) return out;
  const live = new Set([...(liveSids || [])].map((x) => String(x).toLowerCase()));
  const iso = new Date(now).toISOString();
  for (const x of r.roles) for (const id of x.ids) {
    if (live.has(id)) continue;
    const k = x.role + '\u0000' + id, last = memo.get(k);
    if (last !== undefined && now - last < MISSING_EVERY_MS) continue;
    memo.set(k, now);
    out.push(`tidy-standing-missing ${iso} ${x.role} ${id.slice(0, 8)} 名单里的会话不在墙上（${x.file}）`);
  }
  return out;
}

// 「不在墙上」去抖：会话登记读坏一拍、刚重启还没扫全时，名单里的会话会短暂不在 liveSids 里，不能当场报。
// seen 是调用方持有的 Map（会话号 → 第一次见到它不在墙上的时间）：在墙上就删掉，不在、又没记过就记 now。
// 按「从第一次不在算起」而不按「离上次在墙上多久」：调用方有 holdMs 以上没调这里（主循环卡住、名单读坏被缓存）时，
// 后者的记录会整体过期，恢复后那一拍要是会话登记又正好读坏，就会当场误报。
// 返回当作在墙上的会话号 = 这一拍在墙上的 ∪ 第一次不在还不满 holdMs 的；服务起来不满 holdMs（now - t0 < holdMs）时名单里的全算在墙上。
// seen 要在那个宽限判断之前刷新：起来第一拍就不在的，从那一拍起算，满 holdMs 照样出。
export const PRESENT_HOLD_MS = 10000;
export function presentIds(r, liveSids, now, seen, t0, holdMs = PRESENT_HOLD_MS) {
  const live = new Set([...(liveSids || [])].map((x) => String(x).toLowerCase()));
  const ids = r && r.ok ? r.roles.flatMap((x) => x.ids) : [];
  const want = new Set(ids);
  for (const id of seen.keys()) if (!want.has(id)) seen.delete(id);
  for (const id of ids) {
    if (live.has(id)) seen.delete(id);
    else if (!seen.has(id)) seen.set(id, now);
  }
  if (now - t0 < holdMs) return new Set([...live, ...ids]);
  const out = new Set(live);
  for (const [id, t] of seen) if (now - t < holdMs) out.add(id);
  return out;
}
