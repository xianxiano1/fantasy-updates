// Central encrypted snapshot relay for the owner-provided Google Drive.
// Owner OAuth refresh material is stored only in D1 as an AES-GCM sealed bearer link.
// Players authenticate with a sequential UID and their own key; only salted key hashes are stored.
// All snapshot bodies remain encrypted envelopes produced by the game client.

const GIB = 1024 * 1024 * 1024;
// Quota ladder is decided only on the server from cumulative foreground playtime.
// The values are GiB (1 GiB = 1024^3 bytes). Playtime never downgrades a tier.
export const QUOTA_TIERS = Object.freeze([
  Object.freeze({ level: 0, rank: "初入异界", minSeconds: 0, quotaBytes: 1 * GIB }),
  Object.freeze({ level: 1, rank: "见习旅人", minSeconds: 2 * 3600, quotaBytes: 2 * GIB }),
  Object.freeze({ level: 2, rank: "远行冒险者", minSeconds: 10 * 3600, quotaBytes: 4 * GIB }),
  Object.freeze({ level: 3, rank: "资深探索者", minSeconds: 25 * 3600, quotaBytes: 8 * GIB }),
  Object.freeze({ level: 4, rank: "传奇旅人", minSeconds: 50 * 3600, quotaBytes: 15 * GIB }),
  Object.freeze({ level: 5, rank: "星界行者", minSeconds: 100 * 3600, quotaBytes: 30 * GIB }),
]);
export const INITIAL_QUOTA_BYTES = QUOTA_TIERS[0].quotaBytes;
export const MAX_PLAY_MS = 100 * 365.25 * 24 * 3600 * 1000;
export const REPORT_INITIAL_GRACE_MS = 120000;
export const LEGACY_RELEASE_RATE = 1;
// Envelope text is base64 inside JSON (~4/3 of ciphertext). Inline legacy endpoint stays small;
// large snapshots use resumable chunks so a Worker never buffers a whole save in memory.
export const MAX_INLINE_BYTES = 32 * 1024 * 1024;
export const MAX_SNAPSHOT_BYTES = 768 * 1024 * 1024;
export const UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
export const UPLOAD_SESSION_TTL_MS = 24 * 3600 * 1000;
export function tierForPlaytime(ms) {
  const seconds = Math.max(0, Number(ms) || 0) / 1000;
  let tier = QUOTA_TIERS[0];
  for (const candidate of QUOTA_TIERS) if (seconds >= candidate.minSeconds) tier = candidate;
  return tier;
}
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const HEX64_RE = /^[a-f0-9]{64}$/;
const KEY_MIN_LENGTH = 12;
const KEY_MAX_LENGTH = 128;
// Each WebCrypto call stays at Workers' documented per-call ceiling; chaining gives 300000 PBKDF2-HMAC-SHA256 rounds.
const KEY_ITERATIONS = 100000;
const KEY_ROUNDS = 3;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 10 * 60 * 1000;
const encoder = new TextEncoder();
let ownerTokenCache = null;

function json(data, status, cors) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...cors } });
}
function bytesToBase64Url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function randomBytes(n) { const b = new Uint8Array(n); crypto.getRandomValues(b); return b; }
async function sha256Hex(text) {
  const b = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
  return [...b].map(x => x.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
function error(code, message) { return Object.assign(new Error(message), { safeCode: code }); }

function bytesHex(bytes) { return [...bytes].map(b => b.toString(16).padStart(2, "0")).join(""); }
function hexBytes(hex) { const out = new Uint8Array(hex.length / 2); for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16); return out; }
async function keyHash(key, saltHex) {
  // Workers WebCrypto caps one PBKDF2 call at 100000 iterations. Chain three
  // independently stretched 256-bit rounds (300000 total) without exceeding it.
  const salt = hexBytes(saltHex);
  let material = await crypto.subtle.importKey("raw", encoder.encode(key), "PBKDF2", false, ["deriveBits"]);
  let bits;
  for (let round = 0; round < KEY_ROUNDS; round++) {
    bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: KEY_ITERATIONS, hash: "SHA-256" }, material, 256);
    if (round + 1 < KEY_ROUNDS) material = await crypto.subtle.importKey("raw", new Uint8Array(bits), "PBKDF2", false, ["deriveBits"]);
  }
  return bytesHex(new Uint8Array(bits));
}
function validateCustomKey(key) {
  if (typeof key !== "string" || key.length < KEY_MIN_LENGTH || key.length > KEY_MAX_LENGTH) throw error("weak_key", "自定义 KEY 需为 " + KEY_MIN_LENGTH + "–" + KEY_MAX_LENGTH + " 个字符；也可以留空由服务端生成强密钥。");
  if (key !== key.trim()) throw error("weak_key", "自定义 KEY 首尾不能有空格。");
}
// Pure metering step. Wall-clock time is the only source of new budget.
// A first report may contain playtime accumulated before binding a UID. Only the small budget is credited now;
// the surplus becomes legacyPending and is unlocked at 1x real elapsed time on later reports; it can never accelerate progress.
export function meterPlaytime(state, reportedMs, elapsedMs, firstReport) {
  const elapsed = Math.max(0, Math.min(MAX_PLAY_MS, Number(elapsedMs) || 0));
  const reported = Math.max(0, Math.min(MAX_PLAY_MS, Math.floor(Number(reportedMs) || 0)));
  const localSeen = Math.max(0, Number(state.localSeenMs) || 0); const delta = Math.max(0, reported - localSeen);
  const available = Math.min(MAX_PLAY_MS, Math.max(0, Number(state.budgetMs) || 0) + elapsed);
  const consumed = Math.min(delta, available); const budgetMs = available - consumed; const surplus = delta - consumed;
  let pendingLegacyMs = Math.max(0, Number(state.pendingLegacyMs) || 0) + (firstReport ? surplus : 0);
  const released = Math.min(pendingLegacyMs, Math.floor(elapsed * LEGACY_RELEASE_RATE)); pendingLegacyMs -= released;
  const creditedMs = Math.min(MAX_PLAY_MS, Math.max(0, Number(state.creditedMs) || 0) + consumed + released);
  return { creditedMs, budgetMs, pendingLegacyMs, localSeenMs: Math.max(localSeen, reported), releasedMs: released, consumedMs: consumed };
}
async function ensureSchema(env) {
  if (!env?.DB || typeof env.DB.prepare !== "function") throw error("not-configured", "共享云盘服务尚未配置数据库。");
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS players (uid INTEGER PRIMARY KEY AUTOINCREMENT, key_hash TEXT NOT NULL, key_salt TEXT NOT NULL, quota_bytes INTEGER NOT NULL, used_bytes INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, playtime_ms INTEGER NOT NULL DEFAULT 0)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS auth_failures (uid INTEGER PRIMARY KEY, failures INTEGER NOT NULL, last_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, player_id TEXT NOT NULL, drive_id TEXT UNIQUE NOT NULL, archive_key TEXT NOT NULL, revision INTEGER NOT NULL, size INTEGER NOT NULL, created_time TEXT NOT NULL, modified_time TEXT NOT NULL, archive_name TEXT NOT NULL, device_id TEXT NOT NULL, drive_name TEXT NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS files_owner_archive ON files(player_id, archive_key, revision DESC)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS nicknames (nickname_key TEXT PRIMARY KEY, nickname TEXT NOT NULL, uid INTEGER NOT NULL UNIQUE, claimed_at TEXT NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS playtime_meter (uid INTEGER PRIMARY KEY, budget_ms INTEGER NOT NULL, last_report_at INTEGER NOT NULL, legacy_pending_ms INTEGER NOT NULL DEFAULT 0, reports INTEGER NOT NULL DEFAULT 0)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS playtime_devices (uid INTEGER NOT NULL, device_id TEXT NOT NULL, local_seen_ms INTEGER NOT NULL, PRIMARY KEY(uid, device_id))"),
    env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS files_owner_revision ON files(player_id, archive_key, revision)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS upload_sessions (id TEXT PRIMARY KEY, player_id TEXT NOT NULL, archive_key TEXT NOT NULL, archive_name TEXT NOT NULL, device_id TEXT NOT NULL, revision INTEGER NOT NULL, size INTEGER NOT NULL, drive_name TEXT NOT NULL, session_uri TEXT NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL, result_json TEXT NOT NULL DEFAULT '', created_time TEXT NOT NULL)"),

  ]);
}
async function authenticate(request, env, deps) {
  const key = deps.getBearerToken(request);
  const uidHeader = String(request.headers.get("X-Fantasy-UID") || "").trim();
  if (!key) return null;
  if (uidHeader === "0" || uidHeader === "owner") {
    if (key.length < 32 || key.length > 256) return null;
    const hash = await sha256Hex(key);
    const ownerHash = typeof env.OWNER_TOKEN_HASH === "string" ? env.OWNER_TOKEN_HASH.trim().toLowerCase() : "";
    return HEX64_RE.test(ownerHash) && safeEqual(hash, ownerHash) ? { id: "owner", role: "owner", quota_bytes: null, used_bytes: 0, playtime_ms: 0 } : null;
  }
  if (!/^[1-9][0-9]{0,14}$/.test(uidHeader) || key.length < KEY_MIN_LENGTH || key.length > KEY_MAX_LENGTH) return null;
  const uid = Number(uidHeader);
  const row = await env.DB.prepare("SELECT uid,key_hash,key_salt,quota_bytes,used_bytes,playtime_ms FROM players WHERE uid = ?").bind(uid).first();
  if (!row) { await keyHash(key, "000102030405060708090a0b0c0d0e0f"); return null; }
  const failure = await env.DB.prepare("SELECT failures,last_at FROM auth_failures WHERE uid = ?").bind(uid).first();
  const now = Date.now();
  if (failure && Number(failure.failures) >= MAX_FAILURES && now - Number(failure.last_at) < FAILURE_WINDOW_MS) throw error("too_many_attempts", "UID 或 KEY 尝试次数过多，请 " + Math.ceil((FAILURE_WINDOW_MS - (now - Number(failure.last_at))) / 60000) + " 分钟后再试。");
  const candidate = await keyHash(key, row.key_salt);
  if (!safeEqual(candidate, row.key_hash)) {
    await env.DB.prepare("INSERT INTO auth_failures(uid,failures,last_at) VALUES(?,1,?) ON CONFLICT(uid) DO UPDATE SET failures = CASE WHEN last_at < ? THEN 1 ELSE failures + 1 END, last_at = excluded.last_at").bind(uid, now, now - FAILURE_WINDOW_MS).run();
    return null;
  }
  await env.DB.prepare("DELETE FROM auth_failures WHERE uid = ?").bind(uid).run();
  return { id: String(row.uid), uid: Number(row.uid), role: "player", quota_bytes: Number(row.quota_bytes), used_bytes: Number(row.used_bytes || 0), playtime_ms: Number(row.playtime_ms || 0) };
}
function canonicalNickname(value) {
  if (typeof value !== "string" || value.length > 256 || /[\p{Cc}\p{Cf}]/u.test(value)) throw error("bad_nickname", "昵称格式无效：最多 24 个可见字符，可含文字、数字、下划线、点、连字符和空格。");
  const result = value.normalize("NFC").trim().replace(/\s+/g, " "); const folded = result.normalize("NFKC").toLowerCase(); const compact = folded.replace(/[ _·-]/g, "");
  const bad = !/^[\p{L}\p{N}_· -]{1,24}$/u.test(result) || /^\p{N}{6,}$/u.test(result.replace(/[ _·-]/g, "")) || /^\p{N}{6,}$/u.test(compact) || /http|www|javascript|apikey|apitoken|accesstoken|refreshtoken|privatekey|clientsecret|secret|password|passwd|authorization|bearer|credential|密钥|令牌|密码|授权/.test(compact) || /(?:(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|xox[baprs])[_-][a-z0-9_-]{4,}|(?:aiza|akia|asia)[a-z0-9]{8,})/.test(folded) || /[a-f0-9]{12,}|[a-z0-9]{16,}/.test(compact);
  if (bad) throw error("bad_nickname", "这个昵称不符合公开规则：不能是纯长数字、链接或像密钥的内容，也不能与游戏原有公开昵称规则冲突。");
  return { nickname: result, key: folded };
}
function publicPlayer(p) {
  if (p.role === "owner") return { uid: 0, role: "owner", unlimited: true, quotaBytes: null, usedBytes: Number(p.used_bytes || 0), playtimeMilliseconds: null, tier: null, nextTier: null };
  const ms = Math.max(0, Number(p.playtime_ms) || 0); const tier = tierForPlaytime(ms); const next = QUOTA_TIERS.find(t => t.level === tier.level + 1) || null;
  return { uid: Number(p.uid || p.id), role: "player", unlimited: false, quotaBytes: tier.quotaBytes, usedBytes: Number(p.used_bytes || 0), playtimeMilliseconds: ms,
    tier: { level: tier.level, rank: tier.rank, minSeconds: tier.minSeconds, quotaBytes: tier.quotaBytes }, nextTier: next ? { level: next.level, rank: next.rank, minSeconds: next.minSeconds, quotaBytes: next.quotaBytes } : null };
}
async function usage(env, p) {
  if (p.role === "owner") { let total = 0; try { const sum = await env.DB.prepare("SELECT COALESCE(SUM(size),0) AS used FROM files WHERE player_id = 'owner'").bind().first(); total = Number(sum?.used || 0); } catch {} return publicPlayer({ ...p, used_bytes: total }); }
  let fresh = null; try { fresh = await env.DB.prepare("SELECT uid,quota_bytes,used_bytes,playtime_ms FROM players WHERE uid = ?").bind(Number(p.id)).first(); } catch {}
  return publicPlayer(fresh ? { uid: fresh.uid, role: "player", quota_bytes: Number(fresh.quota_bytes), used_bytes: Number(fresh.used_bytes || 0), playtime_ms: Number(fresh.playtime_ms || 0) } : p);
}
async function statusWithNickname(env, p) {
  const base = await usage(env, p); if (p.role !== "player") return base;
  const row = await env.DB.prepare("SELECT nickname FROM nicknames WHERE uid = ?").bind(Number(p.id)).first();
  const meter = await env.DB.prepare("SELECT legacy_pending_ms FROM playtime_meter WHERE uid = ?").bind(Number(p.id)).first();
  return { ...base, nickname: row?.nickname || "", pendingLegacyMilliseconds: Number(meter?.legacy_pending_ms || 0) };
}
async function reportPlaytime(env, p, rawMilliseconds, deviceId) {
  if (p.role === "owner") return statusWithNickname(env, p);
  if (typeof rawMilliseconds !== "number" || !Number.isFinite(rawMilliseconds) || rawMilliseconds < 0 || rawMilliseconds > MAX_PLAY_MS) throw error("bad_request", "游玩时间格式无效。");
  const reported = Math.floor(rawMilliseconds);
  const device = typeof deviceId === "string" && /^[a-f0-9]{16,64}$/.test(deviceId) ? deviceId : "legacy-default-device";
  const uid = Number(p.id);
  for (let attempt = 0; attempt < 5; attempt++) {
    const now = env.TEST_NOW !== undefined ? Number(env.TEST_NOW) : Date.now(); if (!Number.isFinite(now)) throw error("server_error", "时钟暂不可用。");
    const player = await env.DB.prepare("SELECT playtime_ms,created_at FROM players WHERE uid = ?").bind(uid).first(); if (!player) throw error("server_error", "账号不存在。");
    let meter = await env.DB.prepare("SELECT budget_ms,last_report_at,legacy_pending_ms,reports FROM playtime_meter WHERE uid = ?").bind(uid).first();
    let created = false;
    if (!meter) { created = true; const registeredAt = Date.parse(String(player.created_at || "")); meter = { budget_ms: REPORT_INITIAL_GRACE_MS, last_report_at: Number.isFinite(registeredAt) ? registeredAt : now, legacy_pending_ms: 0, reports: 0 }; }
    const dev = await env.DB.prepare("SELECT local_seen_ms FROM playtime_devices WHERE uid = ? AND device_id = ?").bind(uid, device).first();
    const elapsed = Math.max(0, now - Number(meter.last_report_at));
    const oldLocal = dev ? Number(dev.local_seen_ms || 0) : 0;
    const next = meterPlaytime({ creditedMs: Number(player.playtime_ms) || 0, budgetMs: meter.budget_ms, pendingLegacyMs: meter.legacy_pending_ms, localSeenMs: oldLocal }, reported, elapsed, Number(meter.reports) === 0);
    try {
      if (created) await env.DB.prepare("INSERT INTO playtime_meter(uid,budget_ms,last_report_at,legacy_pending_ms,reports) VALUES(?,?,?,?,1)").bind(uid, next.budgetMs, now, next.pendingLegacyMs).run();
      else { const upd = await env.DB.prepare("UPDATE playtime_meter SET budget_ms = ?, last_report_at = ?, legacy_pending_ms = ?, reports = reports + 1 WHERE uid = ? AND reports = ? AND last_report_at = ?").bind(next.budgetMs, now, next.pendingLegacyMs, uid, meter.reports, meter.last_report_at).run(); if (Number(upd.meta?.changes) !== 1) continue; }
    } catch (e) { if (env.DEBUG_ERRORS === "1") throw e; continue; }
    // Only the request that advanced the meter may update the credited high-water mark and its tier.
    const localUpdate = await env.DB.prepare("UPDATE playtime_devices SET local_seen_ms = MAX(local_seen_ms, ?) WHERE uid = ? AND device_id = ?").bind(reported, uid, device).run();
    if (Number(localUpdate.meta?.changes) !== 1) { if (dev) await env.DB.prepare("UPDATE playtime_devices SET local_seen_ms = MAX(local_seen_ms, ?) WHERE uid = ? AND device_id = ?").bind(reported, uid, device).run(); else await env.DB.prepare("INSERT OR IGNORE INTO playtime_devices(uid,device_id,local_seen_ms) VALUES(?,?,?)").bind(uid, device, reported).run(); }
    const tier = tierForPlaytime(next.creditedMs);
    await env.DB.prepare("UPDATE players SET playtime_ms = ?, quota_bytes = ? WHERE uid = ?").bind(next.creditedMs, tier.quotaBytes, uid).run();
    return statusWithNickname(env, p);
  }
  throw error("busy", "游玩时间正在同时结算，请稍后重试。");
}
function corsHeaders(deps, request) { return deps.getCorsHeaders(request); }
function preflight(deps, request) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...corsHeaders(deps, request), "Cache-Control": "no-store" } });
  if (request.method !== "POST") return json({ error: "method_not_allowed", message: "仅支持 POST 请求。" }, 405, { ...corsHeaders(deps, request), Allow: "POST, OPTIONS" });
  return null;
}
async function jsonBody(request, limit = 65536) {
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > limit) throw error("too_large", "请求内容过大。");
  const text = await request.text();
  if (encoder.encode(text).length > limit) throw error("too_large", "请求内容过大。");
  let data; try { data = JSON.parse(text || "{}"); } catch { throw error("bad_request", "请求格式无效。"); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw error("bad_request", "请求格式无效。");
  return data;
}

async function config(env, deps) {
  const cfg = deps.readConfig(env);
  if (!cfg || !env.DB) throw error("not-configured", "共享云盘服务尚未配置。");
  await ensureSchema(env);
  const link = await env.DB.prepare("SELECT value FROM settings WHERE key = 'owner_link'").bind().first();
  return { cfg, ownerReady: Boolean(link?.value) };
}
async function ownerLink(env, cfg) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'owner_link'").bind().first();
  if (!row?.value) throw error("owner-not-connected", "房主尚未连接共享云盘，请稍后再试。");
  const data = await deps_unseal(row.value, cfg.sessionSecret);
  if (!data?.rt) throw error("owner-reauth", "房主云盘授权已失效，需要房主重新连接。");
  return data;
}
let deps_unseal;
async function ownerAccess(env, cfg, force = false) {
  if (!force && ownerTokenCache && ownerTokenCache.expiresAt > Date.now() + 5000) return ownerTokenCache.token;
  const data = await ownerLink(env, cfg);
  const refreshed = await deps_refresh(cfg, data.rt);
  if (refreshed.kind !== "ok") throw error(refreshed.kind === "reauth" ? "owner-reauth" : "drive-upstream", refreshed.kind === "reauth" ? "房主云盘授权已失效，需要房主重新授权。" : "房主 Google Drive 暂时不可用，请稍后再试。");
  const seconds = Math.max(60, Math.min(3600, Number(refreshed.expiresIn) || 3600));
  ownerTokenCache = { token: refreshed.accessToken, expiresAt: Date.now() + seconds * 1000 };
  return refreshed.accessToken;
}
let deps_refresh;
async function driveError(response) {
  const status = response.status;
  let reason = "", msg = "";
  try { const data = await response.json(); reason = String(data?.error?.errors?.[0]?.reason || data?.error?.status || ""); msg = String(data?.error?.message || ""); } catch {}
  if (status === 429 || status === 403 && /quota|ratelimit|limitexceeded|storagequota/i.test(reason + " " + msg)) throw error("drive-quota", "房主 Google Drive 容量或接口配额不足，请联系房主。");
  if (status === 404) throw error("file-not-found", "云端快照不存在，可能已被删除。");
  throw error("drive-upstream", "Google Drive 暂时不可用（" + status + "），请稍后重试。");
}
async function ownerFetch(env, cfg, url, options = {}, retry = true) {
  let token = await ownerAccess(env, cfg, false);
  let response;
  try { response = await fetch(url, { ...options, headers: { ...(options.headers || {}), Authorization: "Bearer " + token } }); }
  catch { throw error("drive-upstream", "无法连接 Google Drive，请稍后重试。"); }
  if (response.status === 401 && retry) { ownerTokenCache = null; token = await ownerAccess(env, cfg, true); try { response = await fetch(url, { ...options, headers: { ...(options.headers || {}), Authorization: "Bearer " + token } }); } catch { throw error("drive-upstream", "无法连接 Google Drive，请稍后重试。"); } }
  if (!response.ok) await driveError(response);
  return response;
}
const SHARED_ROOT_NAME = "异界幻想";
const OWNER_FOLDER_NAME = "房主专属";
async function putSettingOnce(env, key, value) {
  await env.DB.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(key, value).run();
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  return String(row?.value || value);
}
async function ownerFolder(env, cfg) {
  const existing = await env.DB.prepare("SELECT value FROM settings WHERE key = 'owner_folder_id'").bind().first();
  if (existing?.value) {
    const named = await env.DB.prepare("SELECT value FROM settings WHERE key = 'owner_root_named'").bind().first();
    if (!named?.value) {
      // Earlier candidates stored their root under a longer name. Keep the same Drive folder and migrate its visible name.
      await ownerFetch(env, cfg, DRIVE_API + "/files/" + encodeURIComponent(existing.value) + "?fields=" + encodeURIComponent("id,name"), { method: "PATCH", headers: { "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify({ name: SHARED_ROOT_NAME }) });
      await env.DB.prepare("INSERT INTO settings(key,value) VALUES('owner_root_named','1') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
    }
    return existing.value;
  }
  const q = "appProperties has { key='fantasySyncRole' and value='root' } and trashed = false";
  const search = await ownerFetch(env, cfg, DRIVE_API + "/files?q=" + encodeURIComponent(q) + "&spaces=drive&pageSize=10&orderBy=" + encodeURIComponent("createdTime asc") + "&fields=" + encodeURIComponent("files(id,name,createdTime)"));
  const found = await search.json();
  let folderId = Array.isArray(found.files) && found.files[0]?.id;
  if (!folderId) {
    const created = await ownerFetch(env, cfg, DRIVE_API + "/files?fields=" + encodeURIComponent("id,name,mimeType"), { method: "POST", headers: { "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify({ name: SHARED_ROOT_NAME, description: "异界幻想的全部共享加密云存档。每个玩家在本文件夹下有且仅有一个以 UID 命名的子文件夹；存档密文只保存于对应玩家自己的 UID 文件夹，Worker 无法读取正文。", mimeType: "application/vnd.google-apps.folder", appProperties: { fantasySyncRole: "root" } }) });
    const data = await created.json();
    folderId = data.id;
    if (!folderId) throw error("drive-upstream", "Google Drive 没有返回共享存档文件夹。");
  } else if (found.files[0].name !== SHARED_ROOT_NAME) {
    await ownerFetch(env, cfg, DRIVE_API + "/files/" + encodeURIComponent(folderId) + "?fields=" + encodeURIComponent("id,name"), { method: "PATCH", headers: { "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify({ name: SHARED_ROOT_NAME }) });
  }
  folderId = await putSettingOnce(env, "owner_folder_id", folderId);
  await env.DB.prepare("INSERT INTO settings(key,value) VALUES('owner_root_named','1') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  return folderId;
}
/** Resolve exactly one Drive folder per identity beneath 异界幻想. D1 chooses the winner if two requests create simultaneously. */
async function ownerPlayerFolder(env, cfg, uid) {
  const id = String(uid);
  if (id !== "owner" && !/^[1-9][0-9]{0,14}$/.test(id)) throw error("bad_request", "UID 无效，无法建立玩家云端文件夹。");
  const key = "owner_player_folder_" + id;
  const cached = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
  if (cached?.value) return cached.value;
  const rootId = await ownerFolder(env, cfg);
  const folderName = id === "owner" ? OWNER_FOLDER_NAME : id;
  const q = "appProperties has { key='fantasySyncRole' and value='player' } and appProperties has { key='fantasySyncOwner' and value='" + id + "' } and trashed = false";
  const search = await ownerFetch(env, cfg, DRIVE_API + "/files?q=" + encodeURIComponent(q) + "&spaces=drive&pageSize=10&orderBy=" + encodeURIComponent("createdTime asc") + "&fields=" + encodeURIComponent("files(id,name,parents,createdTime)"));
  const found = await search.json();
  let folderId = Array.isArray(found.files) && found.files[0]?.id;
  let createdNew = false;
  if (!folderId) {
    const created = await ownerFetch(env, cfg, DRIVE_API + "/files?fields=" + encodeURIComponent("id,name,mimeType,parents"), { method: "POST", headers: { "Content-Type": "application/json; charset=UTF-8" }, body: JSON.stringify({ name: folderName, description: "UID " + id + " 的《异界幻想》专属云端数据文件夹。只保存这位玩家自己的加密存档；其他 UID 不能读写。", mimeType: "application/vnd.google-apps.folder", parents: [rootId], appProperties: { fantasySyncRole: "player", fantasySyncOwner: id } }) });
    folderId = (await created.json()).id;
    if (!folderId) throw error("drive-upstream", "Google Drive 没有返回玩家存档文件夹。"); createdNew = true;
  }
  folderId = await putSettingOnce(env, key, folderId);
  if (createdNew) {
    const winner = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first();
    const canonical = String(winner?.value || folderId);
    if (canonical !== folderId) { try { await ownerDelete(env, cfg, folderId); } catch {} folderId = canonical; }
  }
  // One-time tidy-up for candidates that placed snapshots directly in the root before per-UID folders existed.
  const migratedKey = "owner_layout_v2_" + id;
  const migrated = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(migratedKey).first();
  if (!migrated?.value) {
    const legacyQuery = "'" + rootId + "' in parents and appProperties has { key='fdsStorageMode' and value='owner-shared' } and appProperties has { key='fdsPlayerId' and value='" + id + "' } and trashed = false";
    const listed = await ownerFetch(env, cfg, DRIVE_API + "/files?q=" + encodeURIComponent(legacyQuery) + "&spaces=drive&pageSize=100&fields=" + encodeURIComponent("files(id,name,parents),nextPageToken"));
    const body = await listed.json(); const rows = Array.isArray(body.files) ? body.files : [];
    if (body.nextPageToken) throw error("drive-upstream", "旧存档目录迁移尚未完成，请联系房主处理后再上传。");
    for (const row of rows) {
      await ownerFetch(env, cfg, DRIVE_API + "/files/" + encodeURIComponent(row.id) + "?addParents=" + encodeURIComponent(folderId) + "&removeParents=" + encodeURIComponent(rootId) + "&fields=id,parents", { method: "PATCH", headers: { "Content-Type": "application/json; charset=UTF-8" }, body: "{}" });
    }
    await env.DB.prepare("INSERT INTO settings(key,value) VALUES(?, '1') ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(migratedKey).run();
  }
  return folderId;
}
async function ownerUpload(env, cfg, metadata, envelopeText) {
  const size = encoder.encode(envelopeText).length;
  const boundary = "fds-" + [...randomBytes(12)].map(b => b.toString(16).padStart(2, "0")).join("");
  const body = new Blob(["--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n", JSON.stringify(metadata), "\r\n--" + boundary + "\r\nContent-Type: application/json\r\n\r\n", envelopeText, "\r\n--" + boundary + "--\r\n"], { type: "multipart/related; boundary=" + boundary });
  const fields = encodeURIComponent("id,name,size,createdTime,modifiedTime,appProperties");
  const response = await ownerFetch(env, cfg, DRIVE_UPLOAD + "?uploadType=multipart&fields=" + fields, { method: "POST", headers: { "Content-Type": "multipart/related; boundary=" + boundary }, body });
  const created = await response.json();
  if (!created?.id) throw error("drive-upstream", "Google Drive 没有返回新快照编号。");
  return { ...created, size: Number(created.size) || size };
}
async function ownerDelete(env, cfg, driveId) {
  let response;
  let token = await ownerAccess(env, cfg, false);
  try { response = await fetch(DRIVE_API + "/files/" + encodeURIComponent(driveId), { method: "DELETE", headers: { Authorization: "Bearer " + token } }); }
  catch { throw error("drive-upstream", "无法连接 Google Drive 删除快照。"); }
  if (response.status === 401) { ownerTokenCache = null; token = await ownerAccess(env, cfg, true); try { response = await fetch(DRIVE_API + "/files/" + encodeURIComponent(driveId), { method: "DELETE", headers: { Authorization: "Bearer " + token } }); } catch { throw error("drive-upstream", "无法连接 Google Drive 删除快照。"); } }
  if (response.ok || response.status === 404) return;
  await driveError(response);
}
function virtualFile(row) { return { id: row.id, name: row.drive_name, size: String(row.size), createdTime: row.created_time, modifiedTime: row.modified_time, appProperties: { fdsVersion: "1", fdsArchiveKey: row.archive_key, fdsRevision: String(row.revision), fdsArchiveName: row.archive_name, fdsDevice: row.device_id } }; }
async function release(env, playerId, bytes) {
  await env.DB.prepare("UPDATE players SET used_bytes = MAX(0, used_bytes - ?) WHERE uid = ?").bind(bytes, Number(playerId)).run();
}
async function reserve(env, cfg, p, bytes, reclaim) {
  if (p.role === "owner") return;
  // Keep up to two older snapshots when rotating the third; their released bytes can be reserved for the new head.
  const pRes = await env.DB.prepare("UPDATE players SET used_bytes = used_bytes + ? WHERE uid = ? AND used_bytes + ? - ? <= quota_bytes").bind(bytes, Number(p.id), bytes, reclaim).run();
  if (Number(pRes.meta?.changes) !== 1) throw error("quota-exceeded", "你的共享云盘配额不足（当前档位 " + Math.round((Number(p.quota_bytes) || 0) / GIB) + " GiB）。达到下一档所需游玩时长会自动升级；也可以删除不需要的快照后重试。");
}

// ---------- 通用 WebDAV 中转（坚果云 / Nextcloud / 其他兼容服务） ----------
// 应用密码仅封装在 Worker 加密的 fdw1 凭据中。客户端不能指定目标主机，只能对连接时验证过的 base 做限定操作。
const WEBDAV_NUTSTORE_BASE = "https://dav.jianguoyun.com/dav/";
const WEBDAV_METHODS = new Set(["PROPFIND", "GET", "PUT", "MKCOL", "DELETE"]);
const MAX_WEBDAV_ENVELOPE_BYTES = 32 * 1024 * 1024;
const WEBDAV_PROPERTY_REQUEST = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>';
function bytesToBasicUtf8(text) { return btoa([...encoder.encode(text)].map(b => String.fromCharCode(b)).join("")); }
function normalizedWebdavBase(raw, provider, allowLocal) {
  if (provider !== "nutstore" && provider !== "webdav") throw error("bad_request", "请选择受支持的 WebDAV 服务。");
  let text = provider === "nutstore" ? WEBDAV_NUTSTORE_BASE : raw;
  if (typeof text !== "string" || text.length < 1 || text.length > 1024) throw error("bad_request", "请填写有效的 WebDAV 地址。");
  let u; try { u = new URL(text); } catch { throw error("bad_request", "WebDAV 地址格式无效。"); }
  if (u.username || u.password || u.search || u.hash) throw error("bad_request", "WebDAV 地址不能包含账号、密码、查询参数或片段。");
  const h = u.hostname.toLowerCase();
  const localTest = allowLocal && u.protocol === "http:" && (h === "127.0.0.1" || h === "localhost" || h === "[::1]");
  if (u.protocol !== "https:" && !localTest) throw error("bad_request", "WebDAV 地址必须使用 HTTPS。");
  if (!localTest) {
    if (!h.includes(".") || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".home.arpa") || /^[0-9a-f:.]+$/i.test(h)) throw error("bad_request", "WebDAV 地址必须是公网域名，不能是本机、内网或 IP 地址。");
  }
  let path = u.pathname || "/"; if (!path.endsWith("/")) path += "/";
  return u.origin + path;
}
function normalizedWebdavPath(path) {
  if (typeof path !== "string" || path.length > 600 || path.startsWith("/") || path.includes("\\") || /[\u0000-\u001f\u007f]/.test(path)) throw error("bad_request", "WebDAV 路径无效。");
  if (path === "") return "";
  const parts = path.split("/"); if (parts.some(part => !part || part === "." || part === "..")) throw error("bad_request", "WebDAV 路径无效。");
  return parts.join("/");
}
async function webdavUpstream(base, username, password, method, path, { depth = "0", body, contentType } = {}) {
  const normalized = normalizedWebdavPath(path); const parts = normalized === "" ? [] : normalized.split("/");
  const target = base + parts.map(encodeURIComponent).join("/");
  const headers = { Authorization: "Basic " + bytesToBasicUtf8(username + ":" + password) };
  if (method === "PROPFIND") { headers.Depth = depth; headers["Content-Type"] = "application/xml; charset=utf-8"; }
  if (method === "PUT") headers["Content-Type"] = contentType || "application/json";
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 30000);
  try { return await fetch(target, { method, headers, body: method === "PUT" ? body : method === "PROPFIND" ? WEBDAV_PROPERTY_REQUEST : undefined, redirect: "manual", signal: controller.signal }); }
  catch { throw error("webdav_unreachable", "无法连接这个 WebDAV 服务，请检查地址与网络后重试。"); }
  finally { clearTimeout(timer); }
}
function webdavHttpError(status) {
  if (status === 401 || status === 403) throw error("webdav_unauthorized", "云盘账号或应用密码验证失败。坚果云请在网页版账户安全中创建应用密码，不要填网页登录密码。");
  if (status === 404) throw error("webdav_not_found", "云盘中的这个路径不存在，可能已被移动或删除。");
  if (status === 409) throw error("webdav_conflict", "云盘路径状态冲突，请刷新后重试。");
  if (status === 423) throw error("webdav_locked", "云盘文件暂时被锁定，请稍后重试。");
  if (status === 429) throw error("webdav_rate_limited", "云盘请求过于频繁，请稍后重试。");
  if (status === 507) throw error("webdav_full", "云盘空间不足，请清理空间或更换云盘。");
  if (status >= 300 && status < 400) throw error("webdav_upstream", "云盘返回了重定向，请核对 WebDAV 地址后重试。");
  throw error("webdav_upstream", "云盘服务暂时不可用（" + status + "），请稍后重试。");
}
async function webdavConnect(request, env, deps, cors) {
  const body = await jsonBody(request, 16384);
  const provider = body.provider === "nutstore" ? "nutstore" : "webdav";
  const base = normalizedWebdavBase(body.base, provider, env.WEBDAV_TEST_ALLOW_LOCAL === "1");
  if (typeof body.username !== "string" || !body.username.trim() || body.username.length > 256 || /[\u0000-\u001f\u007f:]/.test(body.username)) throw error("bad_request", "请填写云盘登录账号（坚果云为注册邮箱）。");
  if (typeof body.password !== "string" || body.password.length < 1 || body.password.length > 256) throw error("bad_request", "请填写云盘应用密码（不是网页登录密码）。");
  const username = body.username.trim();
  let response; try { response = await webdavUpstream(base, username, body.password, "PROPFIND", "", { depth: "0" }); } catch (e) { throw e; }
  try { if (!response.ok) webdavHttpError(response.status); } finally { try { await response.body?.cancel(); } catch {} }
  const token = await deps.sealWebdavCredential({ v: 1, kind: "webdav", iat: Date.now(), provider, base, username, password: body.password }, deps.readConfig(env).sessionSecret);
  return json({ ok: true, token, provider, base, username, label: provider === "nutstore" ? "坚果云 WebDAV" : "WebDAV" }, 200, cors);
}
async function webdavOperation(request, env, deps, cors) {
  const cfg = deps.readConfig(env); if (!cfg) throw error("not-configured", "云同步中转尚未配置。");
  const token = deps.getBearerToken(request); const credential = token ? await deps.unsealWebdavCredential(token, cfg.sessionSecret) : null;
  if (!credential) return json({ error: "webdav_unauthorized", message: "云盘登录已失效，请重新连接。" }, 401, cors);
  const body = await jsonBody(request, MAX_WEBDAV_ENVELOPE_BYTES + 65536);
  const method = body.method; if (!WEBDAV_METHODS.has(method)) throw error("bad_request", "不支持的 WebDAV 操作。");
  let upload = null;
  if (method === "PUT") { if (typeof body.data !== "string" || encoder.encode(body.data).length > MAX_WEBDAV_ENVELOPE_BYTES) throw error("too_large", "这份快照太大，超过 WebDAV 中转单次 32 MiB 的加密封包上限。"); upload = body.data; }
  const response = await webdavUpstream(credential.base, credential.username, credential.password, method, body.path || "", { depth: body.depth === "1" ? "1" : "0", body: upload, contentType: "application/json; charset=utf-8" });
  if (method === "PROPFIND") {
    if (response.status !== 207 && response.status !== 200) { try { await response.body?.cancel(); } catch {} webdavHttpError(response.status); }
    return new Response(await response.text(), { status: response.status, headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "no-store", ...cors } });
  }
  if (method === "GET") {
    if (response.status !== 200) { try { await response.body?.cancel(); } catch {} webdavHttpError(response.status); }
    return new Response(response.body, { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...cors } });
  }
  try { await response.body?.cancel(); } catch {}
  if (method === "MKCOL" && response.status === 405) return json({ ok: true, status: 405 }, 200, cors);
  if (!response.ok) webdavHttpError(response.status);
  return json({ ok: true, status: response.status }, 200, cors);
}
async function central(request, env, url, deps) {
  deps_unseal = deps.unsealLink; deps_refresh = deps.refreshAccessToken;
  const route = url.pathname; const cors = corsHeaders(deps, request); const pre = preflight(deps, request); if (pre) return pre;
  try {
    if (route === "/v1/webdav/connect") return await webdavConnect(request, env, deps, cors);
    if (route === "/v1/webdav/op") return await webdavOperation(request, env, deps, cors);
    const { cfg, ownerReady } = await config(env, deps);
    if (route === "/v1/cloud/config") {
      return json({ ok: true, available: true, ownerReady, initialQuotaBytes: INITIAL_QUOTA_BYTES, maxQuotaBytes: QUOTA_TIERS[QUOTA_TIERS.length - 1].quotaBytes, maxSnapshotBytes: MAX_SNAPSHOT_BYTES, maxInlineUploadBytes: MAX_INLINE_BYTES, uploadChunkBytes: UPLOAD_CHUNK_BYTES, tiers: QUOTA_TIERS }, 200, cors);
    }
    if (route === "/v1/cloud/register") {
      const body = await jsonBody(request); let key, generatedKey = false;
      if (body.key === undefined || body.key === null || body.key === "") { key = bytesToBase64Url(randomBytes(32)); generatedKey = true; } else { validateCustomKey(body.key); key = body.key; }
      const salt = bytesHex(randomBytes(16)); const hash = await keyHash(key, salt);
      const inserted = await env.DB.prepare("INSERT INTO players(key_hash,key_salt,quota_bytes,used_bytes,created_at,playtime_ms) VALUES(?,?,?,0,?,0)").bind(hash, salt, INITIAL_QUOTA_BYTES, new Date().toISOString()).run();
      const uid = Number(inserted.meta?.last_row_id); if (!Number.isSafeInteger(uid) || uid < 1) throw error("server_error", "服务端没有返回 UID，请重试。");
      // This is the only response that ever contains a player's key. Existing keys can never be read back.
      return json({ ok: true, uid, key, generatedKey, ...publicPlayer({ uid, role: "player", quota_bytes: INITIAL_QUOTA_BYTES, used_bytes: 0, playtime_ms: 0 }) }, 201, cors);
    }
    if (route === "/v1/cloud/nicks") {
      const rows = await env.DB.prepare("SELECT nickname,uid,claimed_at FROM nicknames ORDER BY uid LIMIT 10000").bind().all();
      return json({ ok: true, claims: (rows.results || []).map(r => ({ nickname: r.nickname, uid: Number(r.uid), claimedAt: r.claimed_at })) }, 200, cors);
    }
    const p = await authenticate(request, env, deps);
    if (!p) return json({ error: "unauthorized", message: "UID 或 KEY 不正确。KEY 不会由服务端找回；请使用首次注册时保存的 UID 和 KEY。" }, 401, cors);
    if (route === "/v1/cloud/status") return json({ ok: true, ...(await statusWithNickname(env, p)) }, 200, cors);
    if (route === "/v1/cloud/nickname") {
      if (p.role !== "player") return json({ error: "forbidden", message: "昵称认领仅支持普通 UID 账号。" }, 403, cors);
      const body = await jsonBody(request); const { nickname, key } = canonicalNickname(body.nickname); const uid = Number(p.id);
      const owned = await env.DB.prepare("SELECT * FROM nicknames WHERE uid = ?").bind(uid).first();
      if (owned) { if (owned.nickname_key === key) return json({ ok: true, uid, nickname: owned.nickname, unchanged: true }, 200, cors); return json({ error: "nickname_locked", message: "UID " + uid + " 已认领昵称「" + owned.nickname + "」。请先解除认领再换一个。" }, 409, cors); }
      const taken = await env.DB.prepare("SELECT uid FROM nicknames WHERE nickname_key = ?").bind(key).first();
      if (taken) return json({ error: "nickname_taken", message: "昵称「" + nickname + "」已被其他玩家认领。" }, 409, cors);
      try { await env.DB.prepare("INSERT INTO nicknames(nickname_key,nickname,uid,claimed_at) VALUES(?,?,?,?)").bind(key, nickname, uid, new Date().toISOString()).run(); }
      catch { return json({ error: "nickname_taken", message: "昵称「" + nickname + "」刚刚被其他玩家认领，请换一个。" }, 409, cors); }
      return json({ ok: true, uid, nickname, generated: true }, 201, cors);
    }
    if (route === "/v1/cloud/nickname/release") {
      if (p.role !== "player") return json({ error: "forbidden", message: "昵称认领仅支持普通 UID 账号。" }, 403, cors);
      const result = await env.DB.prepare("DELETE FROM nicknames WHERE uid = ?").bind(Number(p.id)).run(); return json({ ok: true, released: Number(result.meta?.changes) === 1 }, 200, cors);
    }
    if (route === "/v1/cloud/playtime") {
      const body = await jsonBody(request); return json({ ok: true, ...(await reportPlaytime(env, p, body.playtimeMilliseconds, body.deviceId)) }, 200, cors);
    }
    if (route === "/v1/cloud/owner/activate") {
      if (p.role !== "owner") return json({ error: "forbidden", message: "仅房主账号可以绑定共享云盘。" }, 403, cors);
      const body = await jsonBody(request); if (typeof body.link !== "string" || !/^fdsk1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(body.link)) throw error("bad_request", "授权凭据格式无效。");
      const data = await deps.unsealLink(body.link, cfg.sessionSecret); if (!data?.rt) throw error("bad_request", "房主 Google 授权凭据无效。");
      await env.DB.prepare("INSERT INTO settings(key,value) VALUES('owner_link',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(body.link).run(); ownerTokenCache = null;
      return json({ ok: true, ownerReady: true, account: { email: String(data.email || ""), displayName: String(data.displayName || "") } }, 200, cors);
    }
    if (route === "/v1/cloud/list") {
      const rows = await env.DB.prepare("SELECT * FROM files WHERE player_id = ? ORDER BY revision DESC, created_time DESC LIMIT 5000").bind(p.id).all();
      return json({ ok: true, files: (rows.results || []).map(virtualFile), usage: await usage(env, p) }, 200, cors);
    }
    if (route === "/v1/cloud/download") {
      const body = await jsonBody(request); if (typeof body.id !== "string" || !body.id) throw error("bad_request", "缺少快照编号。");
      const row = await env.DB.prepare("SELECT drive_id FROM files WHERE id = ? AND player_id = ?").bind(body.id, p.id).first(); if (!row) return json({ error: "not-found", message: "快照不存在，或不属于当前恢复码。" }, 404, cors);
      const response = await ownerFetch(env, cfg, DRIVE_API + "/files/" + encodeURIComponent(row.drive_id) + "?alt=media"); const data = await response.arrayBuffer();
      return new Response(data, { status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...cors } });
    }
    if (route === "/v1/cloud/delete") {
      const body = await jsonBody(request); if (typeof body.id !== "string" || !body.id) throw error("bad_request", "缺少快照编号。");
      const row = await env.DB.prepare("SELECT * FROM files WHERE id = ? AND player_id = ?").bind(body.id, p.id).first(); if (!row) return json({ ok: true, deleted: false }, 200, cors);
      await ownerDelete(env, cfg, row.drive_id); const del = await env.DB.prepare("DELETE FROM files WHERE id = ? AND player_id = ?").bind(row.id, p.id).run(); if (Number(del.meta?.changes) === 1) await release(env, p.id, Number(row.size));
      return json({ ok: true, deleted: true, usage: await usage(env, p) }, 200, cors);
    }
    if (route === "/v1/cloud/upload/start") {
      if (p.role !== "owner" && !ownerReady) throw error("owner-not-connected", "房主尚未连接共享云盘，请稍后再试。");
      const body = await jsonBody(request); const { archiveKey, archiveName, deviceId } = body; const totalBytes = Number(body.byteLength);
      if (!HEX64_RE.test(String(archiveKey || "")) || typeof archiveName !== "string" || !archiveName.trim() || archiveName.length > 200 || !/^[a-f0-9]{16,64}$/.test(String(deviceId || "")) || !Number.isSafeInteger(totalBytes) || totalBytes < 1 || totalBytes > MAX_SNAPSHOT_BYTES) throw error("too_large", "单份快照需为 1 B–768 MiB，且参数必须完整。");
      const uid = p.id; const active = await env.DB.prepare("SELECT COUNT(*) AS n FROM upload_sessions WHERE player_id = ? AND status = 'pending'").bind(uid).first(); if (Number(active?.n || 0) >= 4) return json({ error: "too_many_uploads", message: "同时进行的上传过多，请先完成或取消之前的存档上传。" }, 429, cors);
      const existing = await env.DB.prepare("SELECT revision,size FROM files WHERE player_id = ? AND archive_key = ? ORDER BY revision DESC, created_time DESC LIMIT 100").bind(uid, archiveKey).all(); const rows = existing.results || []; const nextRevision = Math.max(0, ...rows.map(r => Number(r.revision))) + 1; const reclaim = rows.slice(2).reduce((sum, r) => sum + Number(r.size), 0);
      await reserve(env, cfg, p, totalBytes, reclaim);
      const now = env.TEST_NOW !== undefined ? Number(env.TEST_NOW) : Date.now(); const id = crypto.randomUUID(); const displayName = archiveName.trim().slice(0, 200); const driveName = "异界幻想共享云存档 · " + String(uid).slice(0, 8) + " · " + displayName.slice(0, 72) + " · r" + nextRevision + ".fdrive"; let sessionUri = "";
      try {
        const folderId = await ownerPlayerFolder(env, cfg, p.id); const token = await ownerAccess(env, cfg, false); const meta = { name: driveName, description: "UID " + p.id + " 的异界幻想加密共享云存档 r" + nextRevision + "。只有玩家口令可以解密；房主与 Google 可见文件元数据。", mimeType: "application/json", parents: [folderId], appProperties: { fdsVersion: "1", fdsArchiveKey: archiveKey, fdsRevision: String(nextRevision), fdsArchiveName: displayName, fdsDevice: deviceId, fdsPlayerId: uid, fdsBackupId: id, fdsStorageMode: "owner-shared" } };
        const started = await fetch(DRIVE_UPLOAD + "?uploadType=resumable&fields=" + encodeURIComponent("id,name,size,createdTime,modifiedTime,appProperties"), { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": "application/json", "X-Upload-Content-Length": String(totalBytes) }, body: JSON.stringify(meta) }); if (!started.ok) await driveError(started); const location = started.headers.get("Location") || started.headers.get("location"); let valid = null; try { valid = new URL(location || ""); } catch {} if (!valid || valid.protocol !== "https:" || !(valid.hostname === "googleapis.com" || valid.hostname.endsWith(".googleapis.com") || valid.hostname === "google.com" || valid.hostname.endsWith(".google.com"))) { if (started.body) await started.body.cancel().catch(() => {}); throw error("drive-upstream", "Google Drive 没有返回有效上传会话。"); } if (started.body) await started.body.cancel().catch(() => {}); sessionUri = valid.href;
        await env.DB.prepare("INSERT INTO upload_sessions(id,player_id,archive_key,archive_name,device_id,revision,size,drive_name,session_uri,expires_at,status,created_time) VALUES(?,?,?,?,?,?,?,?,?,?,'pending',?)").bind(id, uid, archiveKey, displayName, deviceId, nextRevision, totalBytes, driveName, sessionUri, now + UPLOAD_SESSION_TTL_MS, new Date(now).toISOString()).run();
      } catch (e) { await release(env, uid, totalBytes); throw e; }
      return json({ ok: true, uploadId: id, revision: nextRevision, totalBytes, chunkBytes: UPLOAD_CHUNK_BYTES, expiresAt: now + UPLOAD_SESSION_TTL_MS }, 201, cors);
    }
    if (route === "/v1/cloud/upload/chunk") {
      const uploadId = url.searchParams.get("uploadId") || ""; const offsetRaw = url.searchParams.get("offset") || ""; if (!/^[A-Za-z0-9-]{8,64}$/.test(uploadId) || !/^[0-9]{1,15}$/.test(offsetRaw)) throw error("bad_request", "分块上传参数无效。"); const offset = Number(offsetRaw);
      const session = await env.DB.prepare("SELECT * FROM upload_sessions WHERE id = ? AND player_id = ?").bind(uploadId, p.id).first(); if (!session) return json({ error: "upload_not_found", message: "上传会话不存在或已结束。" }, 404, cors);
      if (session.status === "committed") { try { return json({ ...JSON.parse(session.result_json), idempotentReplay: true }, 201, cors); } catch {} }
      if (session.status !== "pending") return json({ error: "upload_not_found", message: "上传会话不存在或已结束。" }, 404, cors);
      const total = Number(session.size); const now = env.TEST_NOW !== undefined ? Number(env.TEST_NOW) : Date.now();
      if (now > Number(session.expires_at)) { try { const token = await ownerAccess(env, cfg, false); await fetch(session.session_uri, { method: "DELETE", headers: { Authorization: "Bearer " + token } }).catch(() => null); } catch {} await env.DB.prepare("DELETE FROM upload_sessions WHERE id = ? AND status = 'pending'").bind(uploadId).run(); await release(env, session.player_id, total); return json({ error: "upload_expired", message: "上传会话已过期，额度已退回，请重新上传。" }, 410, cors); }
      const declared = Number(request.headers.get("Content-Length") || 0); if (declared > UPLOAD_CHUNK_BYTES || offset >= total) throw error("too_large", "分块超出大小限制。"); const chunk = new Uint8Array(await request.arrayBuffer()); if (!chunk.length || chunk.length > UPLOAD_CHUNK_BYTES || offset + chunk.length > total) throw error("bad_request", "分块长度或偏移量不正确。"); const end = offset + chunk.length - 1; const finalChunk = offset + chunk.length === total;
      let token = await ownerAccess(env, cfg, false); let response = await fetch(session.session_uri, { method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "Content-Length": String(chunk.length), "Content-Range": "bytes " + offset + "-" + end + "/" + total }, body: chunk }).catch(() => null);
      if (!response) return json({ error: "drive-upstream", message: "连接 Google Drive 中断；请用同一偏移量重试这个分块。" }, 502, cors);
      if (response.status === 308) { if (finalChunk) return json({ error: "drive-upstream", message: "Google Drive 尚未接收完整，请稍后重试末尾分块。" }, 502, cors); const range = response.headers.get("Range"); return json({ ok: true, complete: false, received: offset + chunk.length, range: range || "" }, 200, cors); }
      if (!response.ok) { await driveError(response); }
      if (!finalChunk) return json({ error: "drive-upstream", message: "Google Drive 提前结束上传，请重试。" }, 502, cors);
      const created = await response.json(); let driveId = typeof created?.id === "string" ? created.id : ""; let driveSize = Number(created?.size);
      if (!driveId || !Number.isFinite(driveSize)) { try { const check = await fetch(DRIVE_API + "/files/" + encodeURIComponent(driveId) + "?fields=id,size,createdTime,modifiedTime,appProperties", { headers: { Authorization: "Bearer " + token } }); if (check.ok) { const got = await check.json(); driveId = got.id || driveId; driveSize = Number(got.size); created.createdTime ||= got.createdTime; created.modifiedTime ||= got.modifiedTime; } } catch {} }
      if (!driveId || driveSize !== total) { if (driveId) { try { await ownerDelete(env, cfg, driveId); } catch {} } await env.DB.prepare("DELETE FROM upload_sessions WHERE id = ? AND status = 'pending'").bind(uploadId).run(); await release(env, session.player_id, total); throw error("drive-upstream", "Google Drive 返回的文件大小与上传不一致，未保存这份快照，额度已退回。"); }
      const localId = crypto.randomUUID(); const createdAt = String(created.createdTime || new Date(now).toISOString()); const modifiedAt = String(created.modifiedTime || createdAt);
      try { await env.DB.prepare("INSERT INTO files(id,player_id,drive_id,archive_key,revision,size,created_time,modified_time,archive_name,device_id,drive_name) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(localId, p.id, driveId, session.archive_key, Number(session.revision), total, createdAt, modifiedAt, session.archive_name, session.device_id, session.drive_name).run(); } catch (e) { try { await ownerDelete(env, cfg, driveId); } catch {} await env.DB.prepare("DELETE FROM upload_sessions WHERE id = ? AND status = 'pending'").bind(uploadId).run(); await release(env, session.player_id, total); throw error("upload_conflict", "同一修订已由另一次上传完成，这次未保存，额度已退回。"); }
      const cleanupFailed = []; const all = await env.DB.prepare("SELECT * FROM files WHERE player_id = ? AND archive_key = ? ORDER BY revision DESC, created_time DESC").bind(p.id, session.archive_key).all();
      for (const old of (all.results || []).filter(r => r.id !== localId).slice(2)) { try { await ownerDelete(env, cfg, old.drive_id); const del = await env.DB.prepare("DELETE FROM files WHERE id = ? AND player_id = ?").bind(old.id, p.id).run(); if (Number(del.meta?.changes) === 1) await release(env, p.id, Number(old.size)); } catch { cleanupFailed.push(old.id); } }
      const result = { ok: true, id: localId, fileId: localId, revision: Number(session.revision), size: total, usage: await usage(env, p), cleanupFailed };
      await env.DB.prepare("UPDATE upload_sessions SET status = 'committed', result_json = ? WHERE id = ?").bind(JSON.stringify(result), uploadId).run();
      return json(result, 201, cors);
    }
    if (route === "/v1/cloud/upload/abort") {
      const body = await jsonBody(request); const uploadId = String(body.uploadId || ""); if (!/^[A-Za-z0-9-]{8,64}$/.test(uploadId)) throw error("bad_request", "上传会话编号无效。"); const session = await env.DB.prepare("SELECT * FROM upload_sessions WHERE id = ? AND player_id = ?").bind(uploadId, p.id).first(); if (!session) return json({ ok: true, aborted: false }, 200, cors); if (session.status === "committed") return json({ ok: true, aborted: false, committed: true }, 200, cors);
      const del = await env.DB.prepare("DELETE FROM upload_sessions WHERE id = ? AND player_id = ? AND status = 'pending'").bind(uploadId, p.id).run(); if (Number(del.meta?.changes) !== 1) return json({ ok: true, aborted: false }, 200, cors); try { const token = await ownerAccess(env, cfg, false); await fetch(session.session_uri, { method: "DELETE", headers: { Authorization: "Bearer " + token } }).catch(() => null); } catch {} await release(env, p.id, Number(session.size)); return json({ ok: true, aborted: true }, 200, cors);
    }
    if (route === "/v1/cloud/upload") {
      if (!ownerReady && p.role !== "owner") throw error("owner-not-connected", "房主尚未连接共享云盘，请稍后再试。");
      const len = Number(request.headers.get("Content-Length") || 0); if (len > MAX_SNAPSHOT_BYTES + 100000) throw error("too_large", "单份快照上限为 32 MiB，这份存档过大。");
      const body = await jsonBody(request, MAX_SNAPSHOT_BYTES + 200000);
      const { archiveKey, archiveName, deviceId, envelopeText } = body;
      if (!HEX64_RE.test(String(archiveKey || "")) || typeof archiveName !== "string" || !archiveName.trim() || typeof envelopeText !== "string" || !/^[a-f0-9]{16,64}$/.test(String(deviceId || ""))) throw error("bad_request", "快照参数无效。");
      const size = encoder.encode(envelopeText).length; if (!size || size > MAX_INLINE_BYTES) throw error("too_large", "这份存档请使用分块上传接口；内联接口仅支持不超过 32 MiB 的密文。");
      let envelope; try { envelope = JSON.parse(envelopeText); } catch { throw error("bad_request", "加密快照不是有效内容。"); }
      if (!envelope || envelope.format !== "fantasy-drive-envelope-v1" || typeof envelope.ciphertext !== "string") throw error("bad_request", "加密快照格式不受支持。");
      const existing = await env.DB.prepare("SELECT * FROM files WHERE player_id = ? AND archive_key = ? ORDER BY revision DESC, created_time DESC LIMIT 100").bind(p.id, archiveKey).all();
      const rows = existing.results || []; const nextRevision = Math.max(0, ...rows.map(r => Number(r.revision))) + 1; const reclaim = rows.slice(2).reduce((sum, r) => sum + Number(r.size), 0);
      await reserve(env, cfg, p, size, reclaim);
      let created = null; const now = new Date().toISOString(); const id = crypto.randomUUID(); const displayName = archiveName.trim().slice(0, 200);
      try {
        const folderId = await ownerPlayerFolder(env, cfg, p.id);
        const driveName = "异界幻想 · UID " + p.id + " · " + String(p.id).slice(0, 8) + " · " + displayName.slice(0, 72) + " · r" + nextRevision + ".fdrive";
        created = await ownerUpload(env, cfg, { name: driveName, description: "UID " + p.id + " 的异界幻想加密共享云存档 r" + nextRevision + "。只有玩家口令可以解密；房主与 Google 可见文件元数据。", mimeType: "application/json", parents: [folderId], appProperties: { fdsVersion: "1", fdsArchiveKey: archiveKey, fdsRevision: String(nextRevision), fdsArchiveName: displayName, fdsDevice: deviceId, fdsPlayerId: p.id, fdsBackupId: id, fdsStorageMode: "owner-shared" } }, envelopeText);
        await env.DB.prepare("INSERT INTO files(id,player_id,drive_id,archive_key,revision,size,created_time,modified_time,archive_name,device_id,drive_name) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(id, p.id, created.id, archiveKey, nextRevision, size, String(created.createdTime || now), String(created.modifiedTime || now), displayName, deviceId, driveName).run();
      } catch (e) {
        if (p.role !== "owner") await release(env, p.id, size);
        if (created?.id) { try { await ownerDelete(env, cfg, created.id); } catch {} }
        throw e;
      }
      const cleanupFailed = [];
      for (const old of rows.slice(2)) {
        try { await ownerDelete(env, cfg, old.drive_id); const del = await env.DB.prepare("DELETE FROM files WHERE id = ? AND player_id = ?").bind(old.id, p.id).run(); if (Number(del.meta?.changes) === 1) await release(env, p.id, Number(old.size)); }
        catch { cleanupFailed.push(old.id); }
      }
      return json({ ok: true, id, fileId: id, revision: nextRevision, size, usage: await usage(env, p), cleanupFailed }, 201, cors);
    }
    return json({ error: "not_found", message: "接口不存在。" }, 404, cors);
  } catch (e) {
    const safe = e?.safeCode;
    if (safe && safe.startsWith("webdav")) { const statuses = { webdav_unauthorized: 401, webdav_not_found: 404, webdav_conflict: 409, webdav_locked: 423, webdav_rate_limited: 429, webdav_full: 507, webdav_unreachable: 502, webdav_upstream: 502 }; return json({ error: safe, message: e.message }, statuses[safe] || 502, cors); }
    if (safe) { const status = safe === "quota-exceeded" || safe === "shared-full" ? 409 : safe === "busy" ? 503 : safe === "too_large" ? 413 : safe === "bad_request" || safe === "weak_key" || safe === "bad_nickname" ? 400 : safe === "too_many_attempts" ? 429 : safe === "not-found" || safe === "file-not-found" ? 404 : safe === "forbidden" ? 403 : safe === "owner-not-connected" || safe === "owner-reauth" || safe === "not-configured" ? 503 : 502; return json({ error: safe, message: e.message }, status, cors); }
    return json({ error: "server_error", message: "共享云盘服务暂时不可用，请稍后重试。" }, 500, cors);
  }
}
export async function handleCentralRequest(request, env, url, deps) { return central(request, env, url, deps); }