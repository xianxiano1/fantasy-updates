import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { handleCentralRequest, QUOTA_TIERS, MAX_SNAPSHOT_BYTES, MAX_INLINE_BYTES, UPLOAD_CHUNK_BYTES, meterPlaytime, REPORT_INITIAL_GRACE_MS, MAX_PLAY_MS } from "../src/central.mjs";
import worker, { sealLink, unsealLink, refreshAccessToken, getBearerToken, getCorsHeaders, jsonResponse } from "../src/worker.mjs";

const GiB = 1024 ** 3;
const SESSION = "unit-central-session-secret_0123456789_abcdefghijklmnopqrstuvwxyz";
const OWNER_KEY = "owner-unit-only_0123456789_abcdefghijklmnopqrstuvwxyz";
const ORIGIN = "https://game.example";
class Statement {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args) { return new Statement(this.db, this.sql, args); }
  first() { return this.db.prepare(this.sql).get(...this.args); }
  all() { return { results: this.db.prepare(this.sql).all(...this.args) }; }
  run() { const r = this.db.prepare(this.sql).run(...this.args); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
}
class D1 {
  constructor() { this.raw = new DatabaseSync(":memory:"); }
  prepare(sql) { return new Statement(this.raw, sql); }
  async batch(list) { return list.map(s => s.run()); }
}
function fresh() {
  const db = new D1();
  db.raw.exec(`CREATE TABLE players (uid INTEGER PRIMARY KEY AUTOINCREMENT,key_hash TEXT NOT NULL,key_salt TEXT NOT NULL,quota_bytes INTEGER NOT NULL,used_bytes INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,playtime_ms INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE auth_failures (uid INTEGER PRIMARY KEY,failures INTEGER NOT NULL,last_at INTEGER NOT NULL);
  CREATE TABLE files (id TEXT PRIMARY KEY,player_id TEXT NOT NULL,drive_id TEXT UNIQUE NOT NULL,archive_key TEXT NOT NULL,revision INTEGER NOT NULL,size INTEGER NOT NULL,created_time TEXT NOT NULL,modified_time TEXT NOT NULL,archive_name TEXT NOT NULL,device_id TEXT NOT NULL,drive_name TEXT NOT NULL);
  CREATE INDEX files_owner_archive ON files(player_id,archive_key,revision DESC);
  CREATE TABLE settings (key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
  const env = { DB: db, GOOGLE_CLIENT_ID: "unit-id", GOOGLE_CLIENT_SECRET: "unit-secret_DO_NOT_LEAK", SESSION_SECRET: SESSION, GOOGLE_TOKEN_URL: "https://oauth.example/token", OWNER_TOKEN_HASH: awaitHash(OWNER_KEY), DEBUG_ERRORS: "1" };
  return { db, env };
}
let ownerHashCache;
function awaitHash(v) { if (!ownerHashCache) throw Error("hash cache missing"); return ownerHashCache; }
async function init() { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(OWNER_KEY)); ownerHashCache = [...new Uint8Array(h)].map(b=>b.toString(16).padStart(2,"0")).join(""); return fresh(); }
const ownerLinkData = { v: 1, iat: Math.floor(Date.now()/1000), rt: "unit-owner-refresh_DO_NOT_LEAK", email: "owner@example.test", displayName: "房主" };
const envelope = (n = 200, marker = "unit-ciphertext") => JSON.stringify({ format: "fantasy-drive-envelope-v1", version: 1, kdf: { name: "PBKDF2", iterations: 310000, salt: "c2FsdA==" }, cipher: { name: "AES-GCM", iv: "aXY=", aad: "unit" }, ciphertext: marker + "A".repeat(n) });
const archiveKey = (c = "a") => c.repeat(64);
const device = "0123456789abcdef";
function driveMock() {
  const state = { files: new Map(), seq: 0, uploads: [], deletes: [], refreshes: 0, folder: null, folders: new Map(), sessions: new Map(), moves: [] };
  const original = globalThis.fetch;
  const rootId = "folder-owner-1";
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url); const method = (init.method || "GET").toUpperCase(); const headers = new Headers(init.headers || {});
    if (url.href === "https://oauth.example/token") { state.refreshes++; return Response.json({ access_token: "ya29.unit-owner-access_DO_NOT_LEAK", expires_in: 3600 }); }
    if (!url.hostname.endsWith("googleapis.com")) throw Error("unexpected URL in test: " + url.hostname);
    assert.equal(headers.get("Authorization"), "Bearer ya29.unit-owner-access_DO_NOT_LEAK");
    const q = url.searchParams.get("q") || "";
    if (url.pathname === "/drive/v3/files" && method === "POST") {
      const metadata = JSON.parse(init.body); if (metadata.mimeType === "application/vnd.google-apps.folder") {
        const id = metadata.appProperties?.fantasySyncRole === "root" ? rootId : "folder-player-" + metadata.appProperties?.fantasySyncOwner; if (state.folders.has(id)) return Response.json({ error: { code: 409, message: "duplicate folder" } }, { status: 409 }); const item = { ...metadata, id }; state.folders.set(id, item); if (id === rootId) state.folder = item; return Response.json({ id, name: metadata.name, mimeType: metadata.mimeType, parents: metadata.parents || [] });
      }
      const id = "drive-file-" + (++state.seq); const now = new Date(Date.UTC(2026, 0, 1, 0, 0, state.seq)).toISOString(); const item = { ...metadata, id, createdTime: now, modifiedTime: now }; state.files.set(id, { item, body: "" }); return Response.json(item);
    }
    if (url.pathname === "/upload/drive/v3/files" && method === "POST" && url.searchParams.get("uploadType") === "resumable") {
      const metadata = JSON.parse(init.body); const sid = "session-" + (++state.seq); state.sessions.set(sid, { metadata, parts: [], length: 0, declared: Number(headers.get("X-Upload-Content-Length")) }); return new Response(null, { status: 200, headers: { Location: "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=" + sid } });
    }
    if (url.pathname === "/upload/drive/v3/files" && method === "PUT" && url.searchParams.get("upload_id")) {
      const session = state.sessions.get(url.searchParams.get("upload_id")); assert.ok(session, "upload session exists"); const bytes = Buffer.from(await new Response(init.body).arrayBuffer()); const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers.get("Content-Range")); assert.ok(range); const start = Number(range[1]), end = Number(range[2]), total = Number(range[3]); if (start !== session.length) return Response.json({ error: { code: 400, message: "wrong chunk offset" } }, { status: 400 }); assert.equal(end - start + 1, bytes.length); session.parts.push(bytes); session.length += bytes.length; if (session.length < total) return new Response(null, { status: 308, headers: { Range: "bytes=0-" + (session.length - 1) } });
      const metadata = session.metadata; const id = "drive-file-" + (++state.seq); const now = new Date(Date.UTC(2026, 0, 1, 0, 0, state.seq)).toISOString(); const body = Buffer.concat(session.parts); const item = { ...metadata, id, createdTime: now, modifiedTime: now, size: String(body.length) }; state.files.set(id, { item, body: body.toString() }); state.uploads.push({ metadata, body: body.toString() }); state.sessions.delete(url.searchParams.get("upload_id")); return Response.json(item);
    }
    if (url.pathname.endsWith("/upload/drive/v3/files") && method === "POST") {
      const boundary = headers.get("Content-Type").split("boundary=")[1]; const text = await init.body.text(); const parts = text.split("--" + boundary);
      const metadata = JSON.parse(parts[1].split("\r\n\r\n")[1].trim()); const body = parts[2].split("\r\n\r\n")[1].replace(/\r\n$/, "");
      const id = "drive-file-" + (++state.seq); const now = new Date(Date.UTC(2026, 0, 1, 0, 0, state.seq)).toISOString(); const item = { ...metadata, id, createdTime: now, modifiedTime: now, size: String(Buffer.byteLength(body)) }; state.files.set(id, { item, body }); state.uploads.push({ metadata, body }); return Response.json(item);
    }
    const filePath = /\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (filePath && method === "PATCH") {
      const id = filePath[1]; const patch = JSON.parse(init.body || "{}"); const add = url.searchParams.get("addParents"), remove = url.searchParams.get("removeParents"); const target = state.files.get(id)?.item || state.folders.get(id); assert.ok(target, "patched Drive item exists"); Object.assign(target, patch); if (add || remove) { target.parents = [...new Set([...(target.parents || []).filter(p => p !== remove), ...(add ? [add] : [])])]; state.moves.push({ id, from: remove, to: add }); } return Response.json({ id, name: target.name, parents: target.parents || [] });
    }
    if (filePath && method === "DELETE") {
      const id = filePath[1]; if (state.files.has(id)) { state.deletes.push(id); state.files.delete(id); return new Response(null, { status: 204 }); }
      if (state.folders.has(id)) { const hasChildFile = [...state.files.values()].some(f => (f.item.parents || []).includes(id)); if (hasChildFile) return Response.json({ error: { message: "folder not empty" } }, { status: 409 }); state.folders.delete(id); return new Response(null, { status: 204 }); }
      return Response.json({ error: { code: 404 } }, { status: 404 });
    }
    if (url.pathname === "/upload/drive/v3/files" && method === "DELETE" && url.searchParams.get("upload_id")) { const sid = url.searchParams.get("upload_id"); state.sessions.delete(sid); state.deletes.push(sid); return new Response(null, { status: 499 }); }
    if (url.pathname === "/drive/v3/files" && method === "GET") {
      if (q.includes("fantasySyncRole") && q.includes("root")) return Response.json({ files: [...state.folders.values()].filter(f => f.appProperties?.fantasySyncRole === "root") });
      if (q.includes("fantasySyncOwner")) { const matched = /fantasySyncOwner' and value='([^']+)'/.exec(q)?.[1]; return Response.json({ files: [...state.folders.values()].filter(f => f.appProperties?.fantasySyncRole === "player" && f.appProperties?.fantasySyncOwner === matched) }); }
      if (q.includes("in parents")) { const parent = /^'([^']+)' in parents/.exec(q)?.[1]; const kind = q.includes("fdsStorageMode") ? "legacy" : "child"; const matchedFiles = kind === "legacy" ? [...state.files.values()].map(f => f.item).filter(item => (item.parents || []).includes(parent) && item.appProperties?.fdsStorageMode === "owner-shared") : [...state.files.values()].map(f => f.item).filter(item => (item.parents || []).includes(parent)); return Response.json({ files: matchedFiles }); }
      return Response.json({ files: [...state.folders.values()] });
    }
    if (filePath && method === "GET") { const found = state.files.get(filePath[1]); return found ? new Response(found.body, { status: 200, headers: { "Content-Type": "application/json" } }) : Response.json({ error: { code: 404 } }, { status: 404 }); }
    throw Error("unhandled Drive mock " + method + " " + url.pathname + url.search);
  };
  return { state, restore() { globalThis.fetch = original; } };
}
async function call(env, path, { uid, key, body, origin = ORIGIN, method = "POST" } = {}) {
  const headers = { Origin: origin }; if (uid !== undefined) headers["X-Fantasy-UID"] = String(uid); if (key !== undefined) headers.Authorization = "Bearer " + key; if (body !== undefined) headers["Content-Type"] = "application/json";
  const request = new Request("https://sync.example.test" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const response = await worker.fetch(request, env); const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data, headers: response.headers };
}
async function register(env, key) { return call(env, "/v1/cloud/register", { body: key === undefined ? {} : { key } }); }

test("配额阶梯：1 GiB 起步，最高 30 GiB，档位严格递增", async () => {
  assert.deepEqual(QUOTA_TIERS.map(t => t.quotaBytes / GiB), [1, 2, 4, 8, 15, 30]);
  assert.deepEqual(QUOTA_TIERS.map(t => t.minSeconds / 3600), [0, 2, 10, 25, 50, 100]);
  assert.equal(MAX_SNAPSHOT_BYTES, 768 * 1024 * 1024); assert.equal(MAX_INLINE_BYTES, 32 * 1024 * 1024); assert.equal(UPLOAD_CHUNK_BYTES, 8 * 1024 * 1024);
});

test("注册按顺序发 UID，自定义 KEY 不回读，留空生成高熵 KEY", async () => {
  const { db, env } = await init();
  const a = await register(env, "my custom key 12345"); assert.equal(a.status, 201); assert.equal(a.data.uid, 1); assert.equal(a.data.key, "my custom key 12345"); assert.equal(a.data.generatedKey, false); assert.equal(a.data.quotaBytes, GiB); assert.equal(a.data.role, "player");
  const b = await register(env); assert.equal(b.data.uid, 2); assert.equal(b.data.generatedKey, true); assert.match(b.data.key, /^[A-Za-z0-9_-]{43}$/);
  const c = await register(env, "another-long-key-123"); assert.equal(c.data.uid, 3);
  const rows = db.raw.prepare("SELECT * FROM players ORDER BY uid").all(); assert.deepEqual(rows.map(r => r.uid), [1, 2, 3]);
  for (const [i, key] of [[0, a.data.key], [1, b.data.key], [2, c.data.key]]) { assert.notEqual(rows[i].key_hash, key); assert.ok(!JSON.stringify(rows[i]).includes(key), "plaintext key must not be stored"); assert.match(rows[i].key_hash, /^[a-f0-9]{64}$/); assert.match(rows[i].key_salt, /^[a-f0-9]{32}$/); }
  assert.notEqual(rows[0].key_salt, rows[1].key_salt);
  const noKey = await call(env, "/v1/cloud/status", { uid: 1 });
  assert.equal(noKey.status, 401); assert.ok(!JSON.stringify(noKey.data).includes(a.data.key));
});

test("注册拒绝过短、过长和首尾空格的 KEY，错误不回显 KEY", async () => {
  const { db, env } = await init();
  for (const key of ["short", "", " ", "x".repeat(129), " valid-long-key ", "a".repeat(11)]) {
    if (key === "") { const ok = await register(env, ""); assert.equal(ok.status, 201, "empty means generate"); assert.equal(ok.data.generatedKey, true); continue; }
    const bad = await register(env, key); assert.equal(bad.status, 400, JSON.stringify(key)); assert.equal(bad.data.error, "weak_key"); assert.ok(!JSON.stringify(bad.data).includes(key.trim() === "" ? "never" : key)); if (bad.data.error === "weak_key" && key.trim().length > 2) assert.ok(!bad.data.message.includes(key));
  }
});

test("UID + KEY 才能认证；错 UID、错 KEY、缺失或把 UID 放错都不能串号", async () => {
  const { env } = await init(); const a = await register(env, "key-one-long-enough"); const b = await register(env, "key-two-long-enough");
  const good = await call(env, "/v1/cloud/status", { uid: 1, key: "key-one-long-enough" }); assert.equal(good.status, 200, JSON.stringify(good.data)); assert.equal(good.data.uid, 1); assert.equal(good.data.unlimited, false); assert.ok(!JSON.stringify(good.data).includes("key-one-long-enough"));
  for (const bad of [{ uid: 1, key: "key-two-long-enough" }, { uid: 2, key: "key-one-long-enough" }, { uid: 3, key: "key-one-long-enough" }, { key: "key-one-long-enough" }, { uid: 1 }, { uid: 1, key: "wrong-but-long-key" }]) { const r = await call(env, "/v1/cloud/status", bad); assert.equal(r.status, 401); assert.equal(r.data.error, "unauthorized"); }
  const two = await call(env, "/v1/cloud/status", { uid: "2", key: "key-two-long-enough" }); assert.equal(two.data.uid, 2);
});

test("游玩时长：真实时间预算内按档升级，旧历史进入待核验池，不能一次报满", async () => {
  const { env } = await init(); await register(env, "playtime-test-key"); const auth = { uid: 1, key: "playtime-test-key" }; const base = Date.now() + 1000; env.TEST_NOW = base;
  let before = await call(env, "/v1/cloud/status", auth); assert.equal(before.data.quotaBytes, 1 * GiB); assert.equal(before.data.playtimeMilliseconds, 0); assert.equal(before.data.tier.rank, "初入异界"); assert.equal(before.data.nextTier.quotaBytes, 2 * GiB); assert.equal(before.data.pendingLegacyMilliseconds, 0);
  // Each sample is taken at the corresponding real wall-clock time, so it can be credited in full.
  const points = [[0, 1], [7200000 - 1, 1], [7200000, 2], [36000000, 4], [90000000, 8], [180000000, 15], [360000000, 30]];
  for (const [ms, gib] of points) { env.TEST_NOW = base + ms; const r = await call(env, "/v1/cloud/playtime", { ...auth, body: { playtimeMilliseconds: ms, deviceId: "0123456789abcdef" } }); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.quotaBytes, gib * GiB, String(ms)); assert.equal(r.data.playtimeMilliseconds, ms); }
  env.TEST_NOW = base + 360000000 + 60000; const lower = await call(env, "/v1/cloud/playtime", { ...auth, body: { playtimeMilliseconds: 1000, deviceId: "0123456789abcdef" } }); assert.equal(lower.data.quotaBytes, 30 * GiB); assert.equal(lower.data.playtimeMilliseconds, 360000000); assert.equal(lower.data.nextTier, null); assert.equal(lower.data.tier.rank, "星界行者");
  for (const bad of [-1, "nope", null]) { const r = await call(env, "/v1/cloud/playtime", { ...auth, body: { playtimeMilliseconds: bad } }); assert.equal(r.status, 400); }
});

test("防刷：首次历史只即时计入初始预算，其余逐步核验；改本机数字、重报、回拨时钟都不能瞬间升级", async () => {
  const initial = { creditedMs: 0, budgetMs: REPORT_INITIAL_GRACE_MS, pendingLegacyMs: 0, localSeenMs: 0 }; const h = 3600000; const spoof = 100 * h;
  const first = meterPlaytime(initial, spoof, 0, true); assert.equal(first.creditedMs, REPORT_INITIAL_GRACE_MS); assert.equal(first.pendingLegacyMs, spoof - REPORT_INITIAL_GRACE_MS); assert.equal(first.budgetMs, 0);
  assert.equal(first.creditedMs < 2 * h, true, "100-hour claim must not instantly reach 2h tier");
  // Repeating the same local high-water mark earns only the slow legacy release (4x real elapsed), never a second full credit.
  const oneMinute = meterPlaytime({ ...first }, spoof, 60000, false); assert.equal(oneMinute.consumedMs, 0); assert.equal(oneMinute.creditedMs, REPORT_INITIAL_GRACE_MS + 60000); assert.equal(oneMinute.pendingLegacyMs, first.pendingLegacyMs - 60000);
  // A later inflated delta is limited by saved wall-clock budget, and is never added to legacy bank.
  const budget = { creditedMs: 1000, budgetMs: 5000, pendingLegacyMs: 0, localSeenMs: 1000 };
  const sudden = meterPlaytime(budget, 1000 + 50 * h, 1000, false); assert.equal(sudden.consumedMs, 6000); assert.equal(sudden.creditedMs, 7000); assert.equal(sudden.pendingLegacyMs, 0);
  // Clearing browser data creates a new local high-water mark but the same account budget still meters it.
  const newDevice = meterPlaytime({ creditedMs: 7000, budgetMs: 0, pendingLegacyMs: 0, localSeenMs: 0 }, 20 * h, 2000, false); assert.equal(newDevice.creditedMs, 9000); assert.equal(newDevice.pendingLegacyMs, 0);
  // Clock rollback contributes zero elapsed.
  const back = meterPlaytime({ creditedMs: 5000, budgetMs: 0, pendingLegacyMs: 5000, localSeenMs: 0 }, 50 * h, -999999, false); assert.equal(back.creditedMs, 5000); assert.equal(back.pendingLegacyMs, 5000); assert.equal(back.localSeenMs, 50 * h);
  // End to end: first report of a huge pre-existing local total gives only the grace budget.
  const { env, db } = await init(); await register(env, "anti-farm-long-key"); const auth = { uid: 1, key: "anti-farm-long-key" }; env.TEST_NOW = Date.parse(db.raw.prepare("SELECT created_at FROM players WHERE uid=1").get().created_at);
  const r = await call(env, "/v1/cloud/playtime", { ...auth, body: { playtimeMilliseconds: 100 * h, deviceId: "aaaaaaaaaaaaaaaa" } }); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.quotaBytes, 1 * GiB); assert.equal(r.data.playtimeMilliseconds, REPORT_INITIAL_GRACE_MS); assert.equal(r.data.pendingLegacyMilliseconds, 100 * h - REPORT_INITIAL_GRACE_MS);
  const again = await call(env, "/v1/cloud/playtime", { ...auth, body: { playtimeMilliseconds: 100 * h, deviceId: "aaaaaaaaaaaaaaaa" } }); assert.equal(again.data.playtimeMilliseconds, REPORT_INITIAL_GRACE_MS); // zero elapsed
  // Restored old environment with a big local total does not overwrite or downgrade credited time.
  env.TEST_NOW += 2 * h; const more = await call(env, "/v1/cloud/playtime", { ...auth, body: { playtimeMilliseconds: 100 * h + 2 * h, deviceId: "bbbbbbbbbbbbbbbb" } }); assert.equal(more.status, 200, JSON.stringify(more.data)); assert.equal(more.data.quotaBytes, 2 * GiB); assert.equal(more.data.playtimeMilliseconds <= REPORT_INITIAL_GRACE_MS + 10 * h, true); assert.equal(more.data.playtimeMilliseconds > REPORT_INITIAL_GRACE_MS, true);
});

test("错误 KEY 尝试受限，成功后清零；其他 UID 不受影响", async () => {
  const { db, env } = await init(); await register(env, "correct-long-key"); await register(env, "other-correct-key");
  for (let i = 0; i < 10; i++) { const r = await call(env, "/v1/cloud/status", { uid: 1, key: "incorrect-long-key" }); assert.equal(r.status, 401); }
  const locked = await call(env, "/v1/cloud/status", { uid: 1, key: "correct-long-key" }); assert.equal(locked.status, 429); assert.equal(locked.data.error, "too_many_attempts");
  const other = await call(env, "/v1/cloud/status", { uid: 2, key: "other-correct-key" }); assert.equal(other.status, 200);
  db.raw.prepare("UPDATE auth_failures SET last_at = ? WHERE uid = 1").run(Date.now() - 11 * 60 * 1000);
  const back = await call(env, "/v1/cloud/status", { uid: 1, key: "correct-long-key" }); assert.equal(back.status, 200); assert.equal(db.raw.prepare("SELECT * FROM auth_failures WHERE uid = 1").get(), undefined);
});

test("房主是独立高熵账号：普通 UID 不能绑定房主盘，房主额度无上限且不占玩家配额", async () => {
  const { env, db } = await init(); await register(env, "normal-player-key"); const drive = driveMock();
  try {
    const denied = await call(env, "/v1/cloud/owner/activate", { uid: 1, key: "normal-player-key", body: { link: "fdsk1.bad.bad" } }); assert.equal(denied.status, 403);
    const wrongOwner = await call(env, "/v1/cloud/status", { uid: "owner", key: "wrong-owner-secret-012345678901234567890" }); assert.equal(wrongOwner.status, 401);
    const link = await sealLink(ownerLinkData, SESSION); assert.match(link, /^fdsk1\./); assert.equal((await unsealLink(link, SESSION)).rt, "unit-owner-refresh_DO_NOT_LEAK");
    let config = await call(env, "/v1/cloud/config", { body: {} }); assert.equal(config.data.ownerReady, false);
    const activated = await call(env, "/v1/cloud/owner/activate", { uid: "owner", key: OWNER_KEY, body: { link } }); assert.equal(activated.status, 200); assert.equal(activated.data.ownerReady, true); assert.equal(activated.data.account.email, "owner@example.test"); assert.ok(!JSON.stringify(activated.data).includes("refresh"));
    assert.equal(db.raw.prepare("SELECT value FROM settings WHERE key = 'owner_link'").get().value, link);
    config = await call(env, "/v1/cloud/config", { body: {} }); assert.equal(config.data.ownerReady, true); assert.equal(config.data.initialQuotaBytes, GiB); assert.equal(config.data.maxQuotaBytes, 30 * GiB); assert.equal(config.data.tiers.length, 6);
    const owner = await call(env, "/v1/cloud/status", { uid: "owner", key: OWNER_KEY }); assert.equal(owner.status, 200); assert.equal(owner.data.unlimited, true); assert.equal(owner.data.quotaBytes, null); assert.equal(owner.data.role, "owner");
    const up = await call(env, "/v1/cloud/upload", { uid: "owner", key: OWNER_KEY, body: { archiveKey: archiveKey(), archiveName: "房主专用", deviceId: device, envelopeText: envelope() } }); assert.equal(up.status, 201); assert.equal(up.data.usage.unlimited, true); assert.equal(up.data.usage.quotaBytes, null);
    const list = await call(env, "/v1/cloud/list", { uid: "owner", key: OWNER_KEY, body: {} }); assert.equal(list.data.files.length, 1); assert.equal(list.data.usage.usedBytes, Buffer.byteLength(envelope())); assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM players").get().n, 1);
    const player = await call(env, "/v1/cloud/status", { uid: 1, key: "normal-player-key" }); assert.equal(player.data.unlimited, false); assert.equal(player.data.usedBytes, 0);
  } finally { drive.restore(); }
});

test("UID 0：普通数字登录映射房主，注册仍从 1 发放，普通密钥不能冒用房主", async () => {
  const { env, db } = await init(); const drive = driveMock();
  try {
    const wrong = await call(env, "/v1/cloud/status", { uid: 0, key: "wrong-owner-secret-012345678901234567890" }); assert.equal(wrong.status, 401);
    const noHeader = await call(env, "/v1/cloud/status", { key: OWNER_KEY }); assert.equal(noHeader.status, 401);
    const a = await register(env, "normal-player-key"); assert.equal(a.status, 201); assert.equal(a.data.uid, 1); assert.equal(a.data.role, "player");
    const viaZero = await call(env, "/v1/cloud/register", { uid: 0, key: OWNER_KEY, body: { key: OWNER_KEY } }); assert.equal(viaZero.status, 201); assert.equal(viaZero.data.uid, 2);
    const impostor = await call(env, "/v1/cloud/status", { uid: 0, key: "normal-player-key" }); assert.equal(impostor.status, 401);
    const ordinaryAsZero = await call(env, "/v1/cloud/owner/activate", { uid: 0, key: "normal-player-key", body: { link: "fdsk1.bad.bad" } }); assert.equal(ordinaryAsZero.status, 401);
    const ordinary = await call(env, "/v1/cloud/status", { uid: 1, key: "normal-player-key" }); assert.equal(ordinary.status, 200); assert.equal(ordinary.data.uid, 1); assert.equal(ordinary.data.role, "player"); assert.equal(ordinary.data.unlimited, false);
    const before = await call(env, "/v1/cloud/status", { uid: 0, key: OWNER_KEY }); assert.equal(before.status, 200); assert.strictEqual(before.data.uid, 0); assert.strictEqual(before.data.unlimited, true); assert.strictEqual(before.data.quotaBytes, null); assert.equal(before.data.role, "owner");
    const legacy = await call(env, "/v1/cloud/status", { uid: "owner", key: OWNER_KEY }); assert.equal(legacy.status, 200); assert.strictEqual(legacy.data.uid, 0);
    const link = await sealLink(ownerLinkData, SESSION); const activated = await call(env, "/v1/cloud/owner/activate", { uid: 0, key: OWNER_KEY, body: { link } }); assert.equal(activated.status, 200); assert.equal(activated.data.ownerReady, true);
    const up = await call(env, "/v1/cloud/upload", { uid: 0, key: OWNER_KEY, body: { archiveKey: archiveKey(), archiveName: "数字零房主存档", deviceId: device, envelopeText: envelope() } }); assert.equal(up.status, 201, JSON.stringify(up.data)); assert.strictEqual(up.data.usage.uid, 0); assert.strictEqual(up.data.usage.unlimited, true);
    const dirs = [...drive.state.folders.values()]; assert.equal(dirs.filter(f => f.appProperties?.fantasySyncRole === "root").length, 1); assert.equal(dirs.filter(f => f.appProperties?.fantasySyncOwner === "owner").length, 1); assert.equal(dirs.some(f => f.appProperties?.fantasySyncOwner === "0" || f.appProperties?.fantasySyncOwner === "1"), false);
    const ownerList = await call(env, "/v1/cloud/list", { uid: 0, key: OWNER_KEY, body: {} }); assert.equal(ownerList.status, 200); assert.equal(ownerList.data.files.length, 1); assert.equal(ownerList.data.files[0].appProperties.fdsArchiveName, "数字零房主存档"); assert.strictEqual(ownerList.data.usage.uid, 0);
    const ordinaryList = await call(env, "/v1/cloud/list", { uid: 1, key: "normal-player-key", body: {} }); assert.equal(ordinaryList.status, 200); assert.equal(ordinaryList.data.files.length, 0); assert.equal(ordinaryList.data.usage.usedBytes, 0);
    const ordinaryActivate = await call(env, "/v1/cloud/owner/activate", { uid: 1, key: "normal-player-key", body: { link } }); assert.equal(ordinaryActivate.status, 403);
    const rows = db.raw.prepare("SELECT uid FROM players ORDER BY uid").all().map(r => Number(r.uid)); assert.deepEqual(rows, [1, 2]);
  } finally { drive.restore(); }
});

test("共享快照：招募玩家密文写入房主盘、UID 隔离、列表/下载/删除与三份保留", async () => {
  const { env, db } = await init(); const a = await register(env, "player-a-long-key"); const b = await register(env, "player-b-long-key"); const A = { uid: 1, key: "player-a-long-key" }, B = { uid: 2, key: "player-b-long-key" }; const drive = driveMock();
  try {
    const link = await sealLink(ownerLinkData, SESSION); assert.equal((await call(env, "/v1/cloud/owner/activate", { uid: "owner", key: OWNER_KEY, body: { link } })).status, 200);
    const key = archiveKey("a"); const ids = []; const bodies = [];
    for (let rev = 1; rev <= 4; rev++) { const text = envelope(200 + rev, "rev" + rev + "-"); bodies.push(text); const r = await call(env, "/v1/cloud/upload", { ...A, body: { archiveKey: key, archiveName: "晨曦旅途", deviceId: device, envelopeText: text } }); assert.equal(r.status, 201, JSON.stringify(r.data)); assert.equal(r.data.revision, rev); ids.push(r.data.id); assert.equal(drive.state.uploads.at(-1).body, text, "Drive gets ciphertext unchanged"); assert.ok(!drive.state.uploads.at(-1).body.includes("my plaintext")); assert.equal(drive.state.uploads.at(-1).metadata.appProperties.fdsStorageMode, "owner-shared"); assert.equal(drive.state.uploads.at(-1).metadata.appProperties.fdsPlayerId, "1"); assert.equal(drive.state.uploads.at(-1).metadata.parents[0], "folder-player-1"); assert.equal(drive.state.folders.get("folder-owner-1").name, "异界幻想"); assert.equal(drive.state.folders.get("folder-player-1").name, "1"); }
    // After the 4th upload only the oldest (r1) is pruned; r2, r3, r4 remain (newest three).
    assert.deepEqual(drive.state.deletes, ["drive-file-1"]); assert.equal(drive.state.files.size, 3); assert.ok(drive.state.files.has("drive-file-2") && drive.state.files.has("drive-file-3") && drive.state.files.has("drive-file-4"));
    const list = await call(env, "/v1/cloud/list", { ...A, body: {} }); assert.equal(list.status, 200); assert.deepEqual(list.data.files.map(f => Number(f.appProperties.fdsRevision)), [4, 3, 2]); assert.ok(list.data.files.every(f => f.appProperties.fdsArchiveKey === key && f.appProperties.fdsDevice === device)); assert.equal(list.data.usage.usedBytes, Buffer.byteLength(bodies[1]) + Buffer.byteLength(bodies[2]) + Buffer.byteLength(bodies[3]));
    const got = await call(env, "/v1/cloud/download", { ...A, body: { id: ids[3] } }); assert.equal(got.status, 200); assert.deepEqual(got.data, JSON.parse(bodies[3]));
    const listB = await call(env, "/v1/cloud/list", { ...B, body: {} }); assert.equal(listB.data.files.length, 0); assert.equal(listB.data.usage.usedBytes, 0);
    assert.equal((await call(env, "/v1/cloud/download", { ...B, body: { id: ids[3] } })).status, 404);
    const crossDel = await call(env, "/v1/cloud/delete", { ...B, body: { id: ids[3] } }); assert.equal(crossDel.status, 200); assert.equal(crossDel.data.deleted, false); assert.equal(drive.state.files.size, 3);
    // same archive name on another UID is a separate namespace and revision sequence
    const b1 = await call(env, "/v1/cloud/upload", { ...B, body: { archiveKey: key, archiveName: "晨曦旅途", deviceId: "fedcba9876543210", envelopeText: envelope(50, "b1-") } }); assert.equal(b1.data.revision, 1); assert.equal(drive.state.files.size, 4);
    const del = await call(env, "/v1/cloud/delete", { ...A, body: { id: ids[2] } }); assert.equal(del.data.deleted, true); assert.equal(del.data.usage.usedBytes, Buffer.byteLength(bodies[1]) + Buffer.byteLength(bodies[3])); assert.equal((await call(env, "/v1/cloud/download", { ...A, body: { id: ids[2] } })).status, 404);
    const delAgain = await call(env, "/v1/cloud/delete", { ...A, body: { id: ids[2] } }); assert.equal(delAgain.status, 200); assert.equal(delAgain.data.deleted, false);
    const rows = db.raw.prepare("SELECT uid,used_bytes FROM players ORDER BY uid").all(); assert.equal(rows[0].used_bytes, Buffer.byteLength(bodies[1]) + Buffer.byteLength(bodies[3])); assert.equal(rows[1].used_bytes, Buffer.byteLength(envelope(50, "b1-")));
  } finally { drive.restore(); }
});

test("上传边界与配额：格式无效/超限/没有权限都失败且不扣额度，满额返回明确错误", async () => {
  const { env, db } = await init(); await register(env, "quota-player-key"); const A = { uid: 1, key: "quota-player-key" }; const drive = driveMock();
  try { const link = await sealLink(ownerLinkData, SESSION); await call(env, "/v1/cloud/owner/activate", { uid: "owner", key: OWNER_KEY, body: { link } });
    const good = { archiveKey: archiveKey(), archiveName: "配额测试", deviceId: device, envelopeText: envelope(300) };
    for (const patch of [{ envelopeText: "not json" }, { envelopeText: JSON.stringify({ format: "wrong", ciphertext: "x" }) }, { archiveKey: "bad" }, { archiveName: "" }, { deviceId: "short" }, { envelopeText: JSON.stringify({ format: "fantasy-drive-envelope-v1", ciphertext: 123 }) }]) { const r = await call(env, "/v1/cloud/upload", { ...A, body: { ...good, ...patch } }); assert.equal(r.status, 400); }
    const unauthorized = await call(env, "/v1/cloud/upload", { uid: 1, key: "wrong-long-key-123", body: good }); assert.equal(unauthorized.status, 401);
    assert.equal(drive.state.uploads.length, 0); assert.equal(db.raw.prepare("SELECT used_bytes FROM players WHERE uid=1").get().used_bytes, 0);
    const tooBig = await call(env, "/v1/cloud/upload", { ...A, body: { ...good, envelopeText: envelope(MAX_INLINE_BYTES) } }); assert.equal(tooBig.status, 413); assert.equal(drive.state.uploads.length, 0);
    const first = await call(env, "/v1/cloud/upload", { ...A, body: good }); assert.equal(first.status, 201); const used = Buffer.byteLength(good.envelopeText); const quota = db.raw.prepare("SELECT quota_bytes FROM players WHERE uid=1").get().quota_bytes; assert.equal(quota, GiB);
    db.raw.prepare("UPDATE players SET used_bytes = ? WHERE uid=1").run(quota); const full = await call(env, "/v1/cloud/upload", { ...A, body: { ...good, envelopeText: envelope(400) } }); assert.equal(full.status, 409); assert.equal(full.data.error, "quota-exceeded"); assert.match(full.data.message, /1 GiB/); assert.equal(drive.state.uploads.length, 1);
    // Upgrading by playtime immediately raises the hard limit on the same account.
    env.TEST_NOW = Date.parse(db.raw.prepare("SELECT created_at FROM players WHERE uid=1").get().created_at) + 7200000; const tierUp = await call(env, "/v1/cloud/playtime", { ...A, body: { playtimeMilliseconds: 7200000, deviceId: "0123456789abcdef" } }); assert.equal(tierUp.data.quotaBytes, 2 * GiB, JSON.stringify(tierUp.data)); db.raw.prepare("UPDATE players SET used_bytes = ? WHERE uid=1").run(2 * GiB - 1000); const next = await call(env, "/v1/cloud/upload", { ...A, body: { ...good, envelopeText: envelope(400) } }); assert.equal(next.status, 201); assert.equal(next.data.usage.quotaBytes, 2 * GiB);
  } finally { drive.restore(); }
});

test("共享端点 CORS 与方法守卫、错误响应不带密钥；原 OAuth 端点仍保留", async () => {
  const { env } = await init(); const request = new Request("https://sync.example.test/v1/cloud/status", { method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Headers": "authorization,content-type,x-fantasy-uid" } });
  const response = await worker.fetch(request, env); assert.equal(response.status, 204); assert.equal(response.headers.get("Access-Control-Allow-Origin"), ORIGIN); assert.match(response.headers.get("Access-Control-Allow-Headers"), /X-Fantasy-UID/i);
  const get = await call(env, "/v1/cloud/status", { method: "GET" }); assert.equal(get.status, 405); assert.equal(get.headers.get("Allow"), "POST, OPTIONS");
  const origin = await call(env, "/v1/cloud/status", { body: {}, origin: "http://evil.example" }); assert.equal(origin.headers.get("Access-Control-Allow-Origin"), null);
  const health = await worker.fetch(new Request("https://sync.example.test/health"), env); assert.equal((await health.json()).service, "fantasy-drive-oauth");
  assert.ok(typeof getBearerToken === "function" && typeof refreshAccessToken === "function" && typeof getCorsHeaders === "function" && typeof jsonResponse === "function");
});

test("排行榜昵称认领：按 UID 唯一，先到先得、大小写/全半角折叠，公开表只暴露昵称和 UID", async () => {
  const { env } = await init(); await register(env, "nick-a-long-key"); await register(env, "nick-b-long-key"); await register(env, "nick-c-long-key"); const A = { uid: 1, key: "nick-a-long-key" }, B = { uid: 2, key: "nick-b-long-key" }, C = { uid: 3, key: "nick-c-long-key" };
  let nicks = await call(env, "/v1/cloud/nicks", { body: {} }); assert.equal(nicks.status, 200); assert.deepEqual(nicks.data.claims, []);
  assert.equal((await call(env, "/v1/cloud/status", A)).data.nickname, "");
  const claimed = await call(env, "/v1/cloud/nickname", { ...A, body: { nickname: "  Snowy775852  " } }); assert.equal(claimed.status, 201); assert.equal(claimed.data.uid, 1); assert.equal(claimed.data.nickname, "Snowy775852"); assert.equal(claimed.data.generated, true);
  const statusA = await call(env, "/v1/cloud/status", A); assert.equal(statusA.data.nickname, "Snowy775852"); assert.ok(!JSON.stringify(statusA.data).includes("nick-a-long-key"));
  const again = await call(env, "/v1/cloud/nickname", { ...A, body: { nickname: "Snowy775852" } }); assert.equal(again.status, 200); assert.equal(again.data.unchanged, true);
  const taken = await call(env, "/v1/cloud/nickname", { ...B, body: { nickname: "snowy775852" } }); assert.equal(taken.status, 409); assert.equal(taken.data.error, "nickname_taken"); assert.ok(!JSON.stringify(taken.data).includes("nick-b-long-key"));
  const locked = await call(env, "/v1/cloud/nickname", { ...A, body: { nickname: "另一个昵称" } }); assert.equal(locked.status, 409); assert.equal(locked.data.error, "nickname_locked");
  const second = await call(env, "/v1/cloud/nickname", { ...B, body: { nickname: "旅人_星辰7" } }); assert.equal(second.status, 201); assert.equal(second.data.uid, 2);
  nicks = await call(env, "/v1/cloud/nicks", { body: {} }); assert.deepEqual(nicks.data.claims.map(c => [c.nickname, c.uid]), [["Snowy775852", 1], ["旅人_星辰7", 2]]); assert.ok(!JSON.stringify(nicks.data).includes("-long-key")); assert.ok(!("nicknameKey" in nicks.data.claims[0]));
  for (const bad of ["123456", "http://x", "my password", "AAAAAAAAAAAAAAAAA", "a".repeat(25), "", "abc\ndef"]) { const r = await call(env, "/v1/cloud/nickname", { ...A, body: { nickname: bad } }); assert.ok([400, 409].includes(r.status)); if (r.status === 400) assert.equal(r.data.error, "bad_nickname"); }
  const released = await call(env, "/v1/cloud/nickname/release", { ...A, body: {} }); assert.equal(released.data.released, true);
  const retake = await call(env, "/v1/cloud/nickname", { ...C, body: { nickname: "snowy775852" } }); assert.equal(retake.status, 201); assert.equal(retake.data.uid, 3); assert.equal(retake.data.nickname, "snowy775852");
});

async function chunkCall(env, path, { uid, key, bytes, origin = ORIGIN } = {}) {
  const headers = { Origin: origin, Authorization: "Bearer " + key, "X-Fantasy-UID": String(uid), "Content-Type": "application/octet-stream" }; if (bytes) headers["Content-Length"] = String(bytes.length);
  const response = await worker.fetch(new Request("https://sync.example.test" + path, { method: "POST", headers, body: bytes }), env); const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = text; } return { status: response.status, data, headers: response.headers };
}
test("分块上传：8 MiB 会话分块写入各自 UID 文件夹，完成幂等重放，不给其他 UID 看或删", async () => {
  const { env, db } = await init(); await register(env, "chunk-player-a-key"); await register(env, "chunk-player-b-key"); const A = { uid: 1, key: "chunk-player-a-key" }, B = { uid: 2, key: "chunk-player-b-key" }; const drive = driveMock();
  try {
    const link = await sealLink(ownerLinkData, SESSION); assert.equal((await call(env, "/v1/cloud/owner/activate", { uid: "owner", key: OWNER_KEY, body: { link } })).status, 200);
    const key = archiveKey("c"); const total = 600000; const start = await call(env, "/v1/cloud/upload/start", { ...A, body: { archiveKey: key, archiveName: "大存档验签", deviceId: device, byteLength: total } }); assert.equal(start.status, 201, JSON.stringify(start.data)); assert.equal(start.data.revision, 1); assert.equal(start.data.chunkBytes, UPLOAD_CHUNK_BYTES);
    const id = start.data.uploadId; const first = Buffer.alloc(300000, 0x61); const second = Buffer.alloc(300000, 0x62);
    // Not logged in or another UID cannot continue this upload or inspect its session.
    { const r=await chunkCall(env, "/v1/cloud/upload/chunk?uploadId=" + id + "&offset=0", { uid: 1, key: "wrong-key-long-enough", bytes: first }); assert.equal(r.status,401,JSON.stringify(r.data)); }
    const stolen = await chunkCall(env, "/v1/cloud/upload/chunk?uploadId=" + id + "&offset=0", { ...B, bytes: first }); assert.equal(stolen.status, 404); assert.equal(drive.state.sessions.size, 1); assert.equal(db.raw.prepare("SELECT used_bytes FROM players WHERE uid=1").get().used_bytes, total, "reserved until completion or release");
    const badLength = await chunkCall(env, "/v1/cloud/upload/chunk?uploadId=" + id + "&offset=0", { ...A, bytes: Buffer.alloc(0) }); assert.equal(badLength.status, 400); assert.equal(drive.state.sessions.size, 1);
    const badOffset = await chunkCall(env, "/v1/cloud/upload/chunk?uploadId=" + id + "&offset=1", { ...A, bytes: second }); assert.equal(badOffset.status, 502); assert.equal([...drive.state.sessions.values()][0]?.parts.length || 0, 0, "rejected wrong offset never reaches Drive");
    const part1 = await chunkCall(env, "/v1/cloud/upload/chunk?uploadId=" + id + "&offset=0", { ...A, bytes: first }); assert.equal(part1.status, 200, JSON.stringify(part1.data)); assert.equal(part1.data.complete, false); assert.equal(part1.data.received, 300000); assert.equal(drive.state.files.size, 0);
    const part2 = await chunkCall(env, "/v1/cloud/upload/chunk?uploadId=" + id + "&offset=300000", { ...A, bytes: second }); assert.equal(part2.status, 201, JSON.stringify(part2.data)); assert.equal(part2.data.revision, 1); assert.equal(part2.data.size, total); assert.equal(part2.data.chunks, undefined); assert.equal(drive.state.files.size, 1); assert.equal(drive.state.uploads[0].metadata.parents[0], "folder-player-1"); assert.equal(drive.state.folders.get("folder-player-1").name, "1"); assert.equal(drive.state.folders.get("folder-owner-1").name, "异界幻想"); assert.equal(drive.state.uploads[0].body.length, total);
    const replay = await chunkCall(env, "/v1/cloud/upload/chunk?uploadId=" + id + "&offset=300000", { ...A, bytes: second }); assert.equal(replay.status, 201); assert.equal(replay.data.idempotentReplay, true); assert.equal(replay.data.id, part2.data.id); assert.equal(drive.state.files.size, 1, "idempotent replay never stores a second Drive file");
    const commitAbort = await call(env, "/v1/cloud/upload/abort", { ...A, body: { uploadId: id } }); assert.equal(commitAbort.data.aborted, false); assert.equal(commitAbort.data.committed, true); assert.equal(drive.state.files.size, 1);
    const listA = await call(env, "/v1/cloud/list", { ...A, body: {} }); const listB = await call(env, "/v1/cloud/list", { ...B, body: {} }); assert.equal(listA.data.files.length, 1); assert.equal(listB.data.files.length, 0); assert.equal((await call(env, "/v1/cloud/download", { ...B, body: { id: part2.data.id } })).status, 404); assert.equal((await call(env, "/v1/cloud/delete", { ...B, body: { id: part2.data.id } })).data.deleted, false); assert.equal(drive.state.files.size, 1);
    // The second player gets a separate folder and quota, even when reusing the same archive name/key.
    const startB = await call(env, "/v1/cloud/upload/start", { ...B, body: { archiveKey: key, archiveName: "大存档验签", deviceId: device, byteLength: 20 } }); assert.equal(startB.status, 201); const partB = await chunkCall(env, "/v1/cloud/upload/chunk?uploadId=" + startB.data.uploadId + "&offset=0", { ...B, bytes: Buffer.from("0123456789abcdefghij") }); assert.equal(partB.status, 201); assert.equal(drive.state.files.size, 2); assert.equal(drive.state.uploads[1].metadata.parents[0], "folder-player-2"); assert.equal(drive.state.folders.get("folder-player-2").name, "2"); assert.equal(db.raw.prepare("SELECT used_bytes FROM players WHERE uid=1").get().used_bytes, total); assert.equal(db.raw.prepare("SELECT used_bytes FROM players WHERE uid=2").get().used_bytes, 20);
  } finally { drive.restore(); }
});
test("分块会话：主动取消与过期退回额度，取消/过期后不能继续写入；每个 UID 各有独立文件夹", async () => {
  const { env, db } = await init(); await register(env, "chunk-abort-key"); const A = { uid: 1, key: "chunk-abort-key" }; const drive = driveMock();
  try { const link = await sealLink(ownerLinkData, SESSION); await call(env, "/v1/cloud/owner/activate", { uid: "owner", key: OWNER_KEY, body: { link } }); const key = archiveKey("d"); const base = Date.now(); env.TEST_NOW = base;
    const s1 = await call(env, "/v1/cloud/upload/start", { ...A, body: { archiveKey: key, archiveName: "取消测试", deviceId: device, byteLength: 100000 } }); assert.equal(s1.status, 201); assert.equal(db.raw.prepare("SELECT used_bytes FROM players WHERE uid=1").get().used_bytes, 100000); const aborted = await call(env, "/v1/cloud/upload/abort", { ...A, body: { uploadId: s1.data.uploadId } }); assert.equal(aborted.data.aborted, true); assert.equal(db.raw.prepare("SELECT used_bytes FROM players WHERE uid=1").get().used_bytes, 0); const afterAbort = await chunkCall(env, "/v1/cloud/upload/chunk?uploadId=" + s1.data.uploadId + "&offset=0", { ...A, bytes: Buffer.alloc(20, 0x61) }); assert.equal(afterAbort.status, 404, JSON.stringify(afterAbort.data)); assert.equal(drive.state.files.size, 0);
    const s2 = await call(env, "/v1/cloud/upload/start", { ...A, body: { archiveKey: key, archiveName: "过期测试", deviceId: device, byteLength: 50000 } }); assert.equal(s2.status, 201); assert.equal(db.raw.prepare("SELECT used_bytes FROM players WHERE uid=1").get().used_bytes, 50000); env.TEST_NOW = base + 24 * 3600 * 1000 + 1; const expired = await chunkCall(env, "/v1/cloud/upload/chunk?uploadId=" + s2.data.uploadId + "&offset=0", { ...A, bytes: Buffer.alloc(20, 0x61) }); assert.equal(expired.status, 410); assert.equal(expired.data.error, "upload_expired"); assert.equal(db.raw.prepare("SELECT used_bytes FROM players WHERE uid=1").get().used_bytes, 0); assert.equal(drive.state.files.size, 0); assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM upload_sessions WHERE status='pending'").get().n, 0);
    // Inline and resumable uploads use the same durable per-UID folder; a later archive never creates another UID folder.
    await call(env, "/v1/cloud/upload", { ...A, body: { archiveKey: archiveKey("e"), archiveName: "内联", deviceId: device, envelopeText: envelope(100) } }); await call(env, "/v1/cloud/upload/start", { ...A, body: { archiveKey: key, archiveName: "重试分块", deviceId: device, byteLength: 10 } }); assert.equal([...drive.state.folders.values()].filter(f => f.appProperties?.fantasySyncOwner === "1").length, 1); assert.equal([...drive.state.folders.values()].filter(f => f.appProperties?.fantasySyncRole === "root").length, 1);
  } finally { drive.restore(); }
});
