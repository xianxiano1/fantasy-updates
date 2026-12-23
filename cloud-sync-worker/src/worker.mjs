// 无状态 Google Drive OAuth 代理：不保存 state、授权码、令牌或游戏数据。
// 仅使用 Cloudflare Workers 支持的 Web API，不依赖 Node 内置模块或 KV/Durable Objects。

import { handleCentralRequest } from "./central.mjs";

const SERVICE = "fantasy-drive-oauth";
const VERSION = 1;
const GOOGLE_SCOPE = "openid email https://www.googleapis.com/auth/drive.file";
const STATE_TTL_SECONDS = 600;
const HTTP_STATE_COOKIE = "fds_oauth_state";
const HTTPS_STATE_COOKIE = "__Host-fds_oauth_state";
const LINK_PREFIX = "fdsk1";

const DEFAULT_GOOGLE_URLS = {
  auth: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  about: "https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)",
};

const MESSAGES = {
  notConfigured: "云同步服务尚未配置，请稍后重试。",
  notConfiguredPage: "云同步服务尚未配置，请联系提供此游戏的服务提供者。",
  invalidOrigin: "return_origin 不是允许的游戏来源。",
  invalidNonce: "nonce 必须是 16–128 位 URL 安全字符。",
  unauthorized: "缺少或无效的访问凭证。",
  reauth: "Google 授权已失效，请重新连接。",
  upstream: "Google 服务暂时不可用，请稍后重试。",
  methodPost: "仅支持 POST 请求。",
  methodGet: "仅支持 GET 请求。",
  notFound: "接口不存在。",
  serverError: "服务暂时不可用，请稍后重试。",
  stateInvalid: "授权请求无效或校验失败，请回到游戏后重新连接 Google Drive。",
  stateExpired: "授权请求已过期，请回到游戏后重新连接 Google Drive。",
  csrfMismatch: "授权会话校验失败，请回到游戏后重新连接 Google Drive。",
  accessDenied: "你已取消 Google 授权，请关闭此页面并返回游戏。",
  oauthError: "Google 授权未完成，请回到游戏后重试。",
  invalidRequest: "Google 未返回授权码，请回到游戏后重试。",
  exchangeFailed: "无法完成 Google 授权，请稍后回到游戏重试。",
  noRefreshToken: "Google 未返回长期授权，请回到游戏重试，并在授权页允许离线访问。",
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const LINK_AAD = encoder.encode("fantasy-drive-oauth:link-aad:v1");

// ---------- 字节、Base64URL 与密码学工具 ----------

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    // 拒绝非规范编码，避免同一字节串出现多个文本表示。
    return bytesToBase64Url(bytes) === value ? bytes : null;
  } catch {
    return null;
  }
}

// 对等长字符串逐字符做异或累积；不因前缀相同而提前返回。
export function timingSafeEqualStrings(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const length = Math.max(a.length, b.length);
  let difference = a.length ^ b.length;
  for (let i = 0; i < length; i += 1) {
    difference |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return difference === 0;
}

async function deriveDomainBytes(sessionSecret, domain) {
  // 各用途用独立标签 + NUL 前缀做域分离；SESSION_SECRET 轮换会同时更换所有派生密钥。
  const material = encoder.encode(`${domain}\u0000${sessionSecret}`);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", material));
}

async function deriveSigningKey(sessionSecret) {
  const bytes = await deriveDomainBytes(sessionSecret, "fantasy-drive-oauth:state-hmac:v1");
  return crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function deriveLinkKey(sessionSecret) {
  const bytes = await deriveDomainBytes(sessionSecret, "fantasy-drive-oauth:link-aes-gcm:v1");
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function hmacSha256(key, text) {
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(text)));
}

async function hashCsrfSecret(signingKey, csrfSecret) {
  return bytesToBase64Url(await hmacSha256(signingKey, `fantasy-drive-oauth:csrf:v1\u0000${csrfSecret}`));
}

// ---------- 来源与参数校验 ----------

function isValidDnsHostname(hostname) {
  let host = hostname;
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (!host || host.length > 253) return false;
  const labels = host.split(".");
  return labels.every(
    (label) =>
      label.length >= 1 &&
      label.length <= 63 &&
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label),
  );
}

function isValidHostname(hostname) {
  if (hostname.startsWith("[")) return /^\[[0-9a-f:.]+\]$/i.test(hostname);
  return isValidDnsHostname(hostname);
}

function isIPv4(hostname) {
  const parts = hostname.split(".");
  if (parts.length !== 4) return false;
  return parts.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}

// 必须是 location.origin 形式的规范来源：无路径、查询、片段、凭据或默认端口。
export function isAllowedOrigin(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return false;
  if (url.username || url.password) return false;
  if (url.origin !== value) return false;

  const hostname = url.hostname.toLowerCase();
  if (!hostname || !isValidHostname(hostname)) return false;

  // 任意合法域名的 HTTPS 来源都允许。
  if (url.protocol === "https:") return true;

  // 明文 HTTP 仅允许本机、私有局域网与 *.localhost。
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    return isValidDnsHostname(hostname);
  }
  if (isIPv4(hostname)) {
    const [a, b] = hostname.split(".").map(Number);
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  return hostname === "[::1]";
}

export function isValidNonce(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(value);
}

// ---------- 无状态 OAuth state ----------

async function signPayloadWithKey(payload, signingKey) {
  const encoded = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = bytesToBase64Url(await hmacSha256(signingKey, encoded));
  return `${encoded}.${signature}`;
}

export async function signState(payload, sessionSecret) {
  const signingKey = await deriveSigningKey(sessionSecret);
  return signPayloadWithKey(payload, signingKey);
}

export async function createOAuthState({
  origin,
  nonce,
  csrfSecret,
  sessionSecret,
  now = Math.floor(Date.now() / 1000),
}) {
  if (!isAllowedOrigin(origin)) throw new TypeError("Invalid origin");
  if (!isValidNonce(nonce)) throw new TypeError("Invalid nonce");
  if (typeof csrfSecret !== "string" || csrfSecret.length === 0) throw new TypeError("Invalid csrfSecret");
  if (typeof sessionSecret !== "string" || sessionSecret.length === 0) throw new TypeError("Invalid sessionSecret");
  const issuedAt = Math.floor(Number(now));
  if (!Number.isFinite(issuedAt)) throw new TypeError("Invalid now");

  const signingKey = await deriveSigningKey(sessionSecret);
  const payload = {
    v: 1,
    origin,
    nonce,
    csrfHash: await hashCsrfSecret(signingKey, csrfSecret),
    exp: issuedAt + STATE_TTL_SECONDS,
    n: bytesToBase64Url(randomBytes(16)),
  };
  return { state: await signPayloadWithKey(payload, signingKey), payload };
}

const INVALID_STATE = Object.freeze({ valid: false, reason: "invalid" });

export async function verifyState(state, sessionSecret, now = Math.floor(Date.now() / 1000)) {
  if (typeof state !== "string" || state.length === 0 || state.length > 8192) return INVALID_STATE;
  const parts = state.split(".");
  if (parts.length !== 2) return INVALID_STATE;
  const [encoded, signature] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(encoded) || !/^[A-Za-z0-9_-]{43}$/.test(signature)) {
    return INVALID_STATE;
  }

  const signingKey = await deriveSigningKey(sessionSecret);
  const expected = bytesToBase64Url(await hmacSha256(signingKey, encoded));
  if (!timingSafeEqualStrings(expected, signature)) return INVALID_STATE;

  const payloadBytes = base64UrlToBytes(encoded);
  if (!payloadBytes) return INVALID_STATE;
  let payload;
  try {
    payload = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return INVALID_STATE;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return INVALID_STATE;
  if (
    payload.v !== 1 ||
    !isAllowedOrigin(payload.origin) ||
    !isValidNonce(payload.nonce) ||
    typeof payload.csrfHash !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(payload.csrfHash) ||
    typeof payload.exp !== "number" ||
    !Number.isFinite(payload.exp) ||
    typeof payload.n !== "string" ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(payload.n)
  ) {
    return INVALID_STATE;
  }
  if (!(payload.exp > now)) return { valid: false, reason: "expired" };
  return { valid: true, payload };
}

// ---------- 加密的长期链接能力 ----------

export async function sealLink(data, sessionSecret) {
  if (typeof sessionSecret !== "string" || sessionSecret.length === 0) {
    throw new TypeError("Invalid sessionSecret");
  }
  const key = await deriveLinkKey(sessionSecret);
  const iv = randomBytes(12);
  const plaintext = encoder.encode(JSON.stringify(data));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: LINK_AAD, tagLength: 128 },
      key,
      plaintext,
    ),
  );
  return `${LINK_PREFIX}.${bytesToBase64Url(iv)}.${bytesToBase64Url(ciphertext)}`;
}

export async function unsealLink(link, sessionSecret) {
  if (typeof link !== "string" || link.length === 0 || link.length > 16384) return null;
  if (typeof sessionSecret !== "string" || sessionSecret.length === 0) return null;
  const match = /^fdsk1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(link);
  if (!match) return null;
  const iv = base64UrlToBytes(match[1]);
  const ciphertext = base64UrlToBytes(match[2]);
  if (!iv || iv.length !== 12 || !ciphertext || ciphertext.length < 16) return null;

  try {
    const key = await deriveLinkKey(sessionSecret);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: LINK_AAD, tagLength: 128 },
      key,
      ciphertext,
    );
    const data = JSON.parse(decoder.decode(plaintext));
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    if (data.v !== 1 || typeof data.rt !== "string" || data.rt.length === 0) return null;
    if (typeof data.iat !== "number" || !Number.isFinite(data.iat)) return null;
    if (data.email !== undefined && typeof data.email !== "string") return null;
    if (data.displayName !== undefined && typeof data.displayName !== "string") return null;
    return data;
  } catch {
    return null;
  }
}

// ---------- WebDAV 应用密码：加密为只由本 Worker 使用的中转凭据 ----------
// 浏览器只保存此密文；上游应用密码不写日志、不进入错误响应。
const WEBDAV_PREFIX = "fdw1";
const WEBDAV_AAD = encoder.encode("fantasy-drive-oauth:webdav-credential:v1");
async function deriveWebdavKey(sessionSecret) {
  const bytes = await deriveDomainBytes(sessionSecret, "fantasy-drive-oauth:webdav-credential-aes-gcm:v1");
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
export async function sealWebdavCredential(data, sessionSecret) {
  if (!data || typeof data !== "object" || typeof data.username !== "string" || typeof data.password !== "string" || typeof data.base !== "string") throw new TypeError("Invalid WebDAV credential");
  if (typeof sessionSecret !== "string" || sessionSecret.length === 0) throw new TypeError("Invalid sessionSecret");
  const key = await deriveWebdavKey(sessionSecret);
  const iv = randomBytes(12);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: WEBDAV_AAD, tagLength: 128 }, key, encoder.encode(JSON.stringify(data))));
  return WEBDAV_PREFIX + "." + bytesToBase64Url(iv) + "." + bytesToBase64Url(ciphertext);
}
export async function unsealWebdavCredential(link, sessionSecret) {
  if (typeof link !== "string" || link.length === 0 || link.length > 16384 || typeof sessionSecret !== "string" || sessionSecret.length === 0) return null;
  const match = /^fdw1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(link);
  if (!match) return null;
  const iv = base64UrlToBytes(match[1]);
  const ciphertext = base64UrlToBytes(match[2]);
  if (!iv || iv.length !== 12 || !ciphertext || ciphertext.length < 16) return null;
  try {
    const key = await deriveWebdavKey(sessionSecret);
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: WEBDAV_AAD, tagLength: 128 }, key, ciphertext);
    const data = JSON.parse(decoder.decode(plaintext));
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    if (data.v !== 1 || data.kind !== "webdav" || typeof data.base !== "string" || typeof data.username !== "string" || typeof data.password !== "string") return null;
    return data;
  } catch {
    return null;
  }
}

// ---------- 环境配置 ----------

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function readOverrideUrl(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return value;
  } catch {
    return null;
  }
}

function readConfig(env) {
  if (!env || typeof env !== "object") return null;
  if (
    !isNonEmptyString(env.GOOGLE_CLIENT_ID) ||
    !isNonEmptyString(env.GOOGLE_CLIENT_SECRET) ||
    !isNonEmptyString(env.SESSION_SECRET)
  ) {
    return null;
  }
  const authUrl = readOverrideUrl(env.GOOGLE_AUTH_URL, DEFAULT_GOOGLE_URLS.auth);
  const tokenUrl = readOverrideUrl(env.GOOGLE_TOKEN_URL, DEFAULT_GOOGLE_URLS.token);
  const revokeUrl = readOverrideUrl(env.GOOGLE_REVOKE_URL, DEFAULT_GOOGLE_URLS.revoke);
  const aboutUrl = readOverrideUrl(env.GOOGLE_ABOUT_URL, DEFAULT_GOOGLE_URLS.about);
  if (!authUrl || !tokenUrl || !revokeUrl || !aboutUrl) return null;
  return {
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    sessionSecret: env.SESSION_SECRET,
    authUrl,
    tokenUrl,
    revokeUrl,
    aboutUrl,
  };
}

// ---------- Cookie ----------

function isHttpsRequest(request) {
  return new URL(request.url).protocol === "https:";
}

function stateCookieName(request) {
  return isHttpsRequest(request) ? HTTPS_STATE_COOKIE : HTTP_STATE_COOKIE;
}

function serializeStateCookie(request, value, maxAge) {
  const secure = isHttpsRequest(request);
  const name = secure ? HTTPS_STATE_COOKIE : HTTP_STATE_COOKIE;
  const parts = [`${name}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`];
  if (maxAge === 0) parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function clearStateCookie(request) {
  return serializeStateCookie(request, "", 0);
}

function readCookie(request, name) {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    let value = part.slice(index + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    return value.length > 0 ? value : null;
  }
  return null;
}

// ---------- 响应辅助 ----------

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  return new Response(JSON.stringify(data), { status, headers });
}

export function getCorsHeaders(request) {
  const origin = request.headers.get("Origin");
  const headers = { Vary: "Origin" };
  if (isAllowedOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type, X-Fantasy-UID";
    headers["Access-Control-Max-Age"] = "600";
  }
  return headers;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

// 防止嵌入脚本被 </script>、HTML 注释或 JS 行分隔符截断。
function safeJsonForScript(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (character) => {
    switch (character) {
      case "<":
        return "\\u003c";
      case ">":
        return "\\u003e";
      case "&":
        return "\\u0026";
      case "\u2028":
        return "\\u2028";
      default:
        return "\\u2029";
    }
  });
}

function renderAuthPage({ title, message, code, payload, returnOrigin }) {
  const cspNonce = bytesToBase64Url(randomBytes(18));
  const showCode = typeof code === "string" && code.length > 0;
  const pageTitle = escapeHtml(title);
  const safePayload = safeJsonForScript(payload ?? null);
  const safeReturnOrigin = safeJsonForScript(returnOrigin ?? null);
  const safeCode = showCode ? escapeHtml(code) : "";

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>${pageTitle}</title>
  <style nonce="${cspNonce}">
    :root {
      color-scheme: light;
      --ink: #16221d;
      --muted: #62716a;
      --line: #dce8e1;
      --accent: #176b4d;
      --accent-soft: #eaf6ef;
      --paper: #ffffff;
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    html, body { min-height: 100%; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      color: var(--ink);
      font-family: "Inter", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif;
      background:
        radial-gradient(circle at 12% 10%, rgba(87, 175, 130, 0.20), transparent 34%),
        radial-gradient(circle at 90% 88%, rgba(230, 192, 116, 0.20), transparent 32%),
        #f3f7f4;
    }
    .card {
      width: min(100%, 460px);
      padding: 38px 36px 30px;
      border: 1px solid rgba(220, 232, 225, 0.95);
      border-radius: 24px;
      background: var(--paper);
      box-shadow: 0 24px 60px rgba(30, 60, 45, 0.10), 0 3px 10px rgba(30, 60, 45, 0.04);
    }
    .mark {
      width: 48px;
      height: 48px;
      display: grid;
      place-items: center;
      margin-bottom: 24px;
      border-radius: 15px;
      background: var(--accent-soft);
      border: 1px solid #cfe7da;
    }
    .mark::before {
      content: "";
      width: 19px;
      height: 19px;
      border: 2px solid var(--accent);
      border-radius: 6px 9px 9px 9px;
      transform: rotate(-8deg);
    }
    .eyebrow {
      margin: 0 0 10px;
      color: var(--accent);
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.16em;
      text-transform: uppercase;
    }
    h1 {
      margin: 0 0 14px;
      font-size: clamp(25px, 6vw, 30px);
      line-height: 1.25;
      letter-spacing: -0.02em;
      font-weight: 700;
    }
    .message {
      margin: 0;
      color: var(--muted);
      font-size: 15px;
      line-height: 1.8;
      overflow-wrap: anywhere;
    }
    .hint {
      margin: 16px 0 0;
      padding: 12px 14px;
      border-radius: 12px;
      background: var(--accent-soft);
      color: #2b5c49;
      font-size: 13px;
      line-height: 1.7;
    }
    button {
      appearance: none;
      width: 100%;
      margin-top: 24px;
      padding: 13px 18px;
      border: 0;
      border-radius: 12px;
      background: var(--ink);
      color: #fff;
      font: inherit;
      font-size: 14px;
      font-weight: 650;
      cursor: pointer;
      transition: transform 140ms ease, background 140ms ease;
    }
    button:hover { background: var(--accent); }
    button:active { transform: translateY(1px); }
    button:focus-visible { outline: 3px solid rgba(23, 107, 77, 0.35); outline-offset: 3px; }
    .code {
      margin: 20px 0 0;
      color: #87958e;
      font-size: 12px;
      font-family: ui-monospace, "SFMono-Regular", Consolas, monospace;
      overflow-wrap: anywhere;
    }
    .footer {
      margin: 24px 0 0;
      padding-top: 18px;
      border-top: 1px solid var(--line);
      color: #8a9991;
      font-size: 12px;
      line-height: 1.7;
    }
    .noscript {
      margin: 16px 0 0;
      color: #8a4b2f;
      font-size: 13px;
      line-height: 1.7;
    }
    @media (max-width: 480px) {
      body { padding: 14px; align-items: start; padding-top: 8vh; }
      .card { padding: 30px 24px 24px; border-radius: 20px; }
    }
    @media (prefers-reduced-motion: reduce) {
      button { transition: none; }
    }
  </style>
</head>
<body>
  <main class="card" role="main">
    <div class="mark" aria-hidden="true"></div>
    <p class="eyebrow">Fantasy Drive · 云备份</p>
    <h1 id="status-title">${pageTitle}</h1>
    <p class="message" id="status-message" role="status" aria-live="polite">${escapeHtml(message)}</p>
    <p class="hint" id="status-hint" hidden></p>
    <button type="button" id="close-button" hidden>关闭窗口</button>
    <p class="code" id="status-code"${showCode ? "" : " hidden"}>错误代码：${safeCode}</p>
    <noscript><p class="noscript">需要启用 JavaScript 才能把授权结果交给游戏窗口。请启用后重试，或关闭此页面回到游戏。</p></noscript>
    <p class="footer">授权结果只会发送给发起连接的游戏窗口。请完成操作后返回游戏继续使用云备份。</p>
  </main>
  <script nonce="${cspNonce}">
    (() => {
      "use strict";
      const payload = ${safePayload};
      const returnOrigin = ${safeReturnOrigin};
      const titleEl = document.getElementById("status-title");
      const messageEl = document.getElementById("status-message");
      const hintEl = document.getElementById("status-hint");
      const closeButton = document.getElementById("close-button");

      let sent = false;
      if (payload && returnOrigin && window.opener) {
        try {
          window.opener.postMessage(payload, returnOrigin);
          sent = true;
        } catch (_) {
          sent = false;
        }
      }

      if (!payload) {
        closeButton.hidden = false;
      } else if (!sent) {
        titleEl.textContent = "请返回游戏窗口";
        messageEl.textContent = "授权结果无法直接回传到游戏窗口。请关闭此页面，回到游戏后继续操作；如果游戏没有显示结果，请重新连接 Google Drive。";
        hintEl.hidden = true;
        closeButton.textContent = "关闭窗口";
        closeButton.hidden = false;
      } else if (payload.ok) {
        hintEl.textContent = "窗口即将自动关闭；如果没有关闭，请点击下方按钮。";
        hintEl.hidden = false;
        closeButton.hidden = false;
        window.setTimeout(() => {
          try { window.close(); } catch (_) {}
        }, 1200);
      } else {
        hintEl.textContent = "确认游戏窗口已收到结果后，可关闭此页面。";
        hintEl.hidden = false;
        closeButton.hidden = false;
      }

      closeButton.addEventListener("click", () => {
        try { window.close(); } catch (_) {}
      });
    })();
  </script>
</body>
</html>`;

  return {
    html,
    csp: `default-src 'none'; script-src 'nonce-${cspNonce}'; style-src 'nonce-${cspNonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  };
}

function authPageResponse({
  title,
  message,
  code = "",
  payload = null,
  returnOrigin = null,
  status = 200,
  clearCookie,
}) {
  const { html, csp } = renderAuthPage({ title, message, code, payload, returnOrigin });
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": csp,
  });
  if (clearCookie) headers.set("Set-Cookie", clearCookie);
  return new Response(html, { status, headers });
}

function errorPayload(nonce, code, message) {
  return { type: "fantasy-drive-auth", version: 1, nonce, ok: false, code, message };
}

// ---------- 路由处理 ----------

async function handleStart(request, env, url) {
  const config = readConfig(env);
  if (!config) {
    return jsonResponse({ error: "not_configured", message: MESSAGES.notConfigured }, 503);
  }

  const returnOrigin = url.searchParams.get("return_origin");
  const nonce = url.searchParams.get("nonce");
  if (!isAllowedOrigin(returnOrigin)) {
    return jsonResponse({ error: "invalid_origin", message: MESSAGES.invalidOrigin }, 400);
  }
  if (!isValidNonce(nonce)) {
    return jsonResponse({ error: "invalid_nonce", message: MESSAGES.invalidNonce }, 400);
  }

  const csrfSecret = bytesToBase64Url(randomBytes(32));
  const { state } = await createOAuthState({
    origin: returnOrigin,
    nonce,
    csrfSecret,
    sessionSecret: config.sessionSecret,
  });

  const authUrl = new URL(config.authUrl);
  authUrl.searchParams.set("client_id", config.clientId);
  authUrl.searchParams.set("redirect_uri", `${url.origin}/auth/callback`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", GOOGLE_SCOPE);
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent select_account");
  authUrl.searchParams.set("include_granted_scopes", "true");
  authUrl.searchParams.set("state", state);

  return new Response(null, {
    status: 302,
    headers: {
      Location: authUrl.toString(),
      "Set-Cookie": serializeStateCookie(request, csrfSecret, STATE_TTL_SECONDS),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

function callbackErrorResponse(request, code, { status = 400, nonce = null, returnOrigin = null } = {}) {
  const messageKeys = {
    state_invalid: "stateInvalid",
    state_expired: "stateExpired",
    csrf_mismatch: "csrfMismatch",
    access_denied: "accessDenied",
    oauth_error: "oauthError",
    invalid_request: "invalidRequest",
    exchange_failed: "exchangeFailed",
    no_refresh_token: "noRefreshToken",
  };
  const message = MESSAGES[messageKeys[code]] || MESSAGES.oauthError;
  const payload = nonce ? errorPayload(nonce, code, message) : null;
  const titles = {
    state_invalid: "Google 授权未完成",
    state_expired: "授权请求已过期",
    csrf_mismatch: "授权校验失败",
    access_denied: "已取消 Google 授权",
    oauth_error: "Google 授权未完成",
    invalid_request: "Google 授权未完成",
    exchange_failed: "Google 授权未完成",
    no_refresh_token: "Google 授权未完成",
  };
  return authPageResponse({
    title: titles[code] || "Google 授权未完成",
    message,
    code,
    payload,
    returnOrigin: payload ? returnOrigin : null,
    status,
    clearCookie: clearStateCookie(request),
  });
}

async function readJsonSafe(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function exchangeAuthorizationCode(config, code, redirectUri) {
  let response;
  try {
    response = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
      }),
    });
  } catch {
    return { kind: "upstream" };
  }

  if (!response || !response.ok) return { kind: "upstream" };
  const data = await readJsonSafe(response);
  if (!data) return { kind: "upstream" };
  if (typeof data.access_token !== "string" || data.access_token.length === 0) return { kind: "upstream" };
  if (typeof data.refresh_token !== "string" || data.refresh_token.length === 0) {
    return { kind: "no_refresh_token" };
  }
  return { kind: "ok", accessToken: data.access_token, refreshToken: data.refresh_token };
}

async function fetchAbout(config, accessToken) {
  try {
    const response = await fetch(config.aboutUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
    });
    if (!response || !response.ok) return { email: "", displayName: "" };
    const data = await readJsonSafe(response);
    const user = data && data.user && typeof data.user === "object" ? data.user : {};
    return {
      email: typeof user.emailAddress === "string" ? user.emailAddress : "",
      displayName: typeof user.displayName === "string" ? user.displayName : "",
    };
  } catch {
    // about 只用于显示账号信息，失败不应阻塞连接。
    return { email: "", displayName: "" };
  }
}

async function handleCallback(request, env, url) {
  const config = readConfig(env);
  if (!config) {
    return authPageResponse({
      title: "云同步服务尚未配置",
      message: MESSAGES.notConfiguredPage,
      code: "not_configured",
      status: 503,
      clearCookie: clearStateCookie(request),
    });
  }

  const now = Math.floor(Date.now() / 1000);
  const state = url.searchParams.get("state");
  const verified = state ? await verifyState(state, config.sessionSecret, now) : INVALID_STATE;

  if (!verified.valid) {
    return callbackErrorResponse(
      request,
      verified.reason === "expired" ? "state_expired" : "state_invalid",
      { status: 400 },
    );
  }
  const signed = verified.payload;

  const csrfSecret = readCookie(request, stateCookieName(request));
  let csrfValid = false;
  if (csrfSecret) {
    const signingKey = await deriveSigningKey(config.sessionSecret);
    const actualHash = await hashCsrfSecret(signingKey, csrfSecret);
    csrfValid = timingSafeEqualStrings(actualHash, signed.csrfHash);
  }
  if (!csrfValid) {
    return callbackErrorResponse(request, "csrf_mismatch", { status: 400 });
  }

  // state 与 CSRF Cookie 均通过校验后，才允许向已签名的游戏来源发送消息。
  const providerError = url.searchParams.get("error");
  if (providerError) {
    const code = providerError === "access_denied" ? "access_denied" : "oauth_error";
    return callbackErrorResponse(request, code, {
      status: 400,
      nonce: signed.nonce,
      returnOrigin: signed.origin,
    });
  }

  const code = url.searchParams.get("code");
  if (!code) {
    return callbackErrorResponse(request, "invalid_request", {
      status: 400,
      nonce: signed.nonce,
      returnOrigin: signed.origin,
    });
  }

  const redirectUri = `${url.origin}/auth/callback`;
  const exchanged = await exchangeAuthorizationCode(config, code, redirectUri);
  if (exchanged.kind === "no_refresh_token") {
    return callbackErrorResponse(request, "no_refresh_token", {
      status: 502,
      nonce: signed.nonce,
      returnOrigin: signed.origin,
    });
  }
  if (exchanged.kind !== "ok") {
    return callbackErrorResponse(request, "exchange_failed", {
      status: 502,
      nonce: signed.nonce,
      returnOrigin: signed.origin,
    });
  }

  const account = await fetchAbout(config, exchanged.accessToken);
  const link = await sealLink(
    {
      v: 1,
      rt: exchanged.refreshToken,
      email: account.email,
      displayName: account.displayName,
      iat: now,
    },
    config.sessionSecret,
  );
  const payload = {
    type: "fantasy-drive-auth",
    version: 1,
    nonce: signed.nonce,
    ok: true,
    link,
    account: { email: account.email, displayName: account.displayName },
  };

  return authPageResponse({
    title: "Google Drive 已连接",
    message: "授权成功，正在返回游戏窗口…",
    payload,
    returnOrigin: signed.origin,
    status: 200,
    clearCookie: clearStateCookie(request),
  });
}

export function getBearerToken(request) {
  const header = request.headers.get("Authorization");
  if (!header) return null;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

export async function refreshAccessToken(config, refreshToken) {
  let response;
  try {
    response = await fetch(config.tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    });
  } catch {
    return { kind: "upstream" };
  }

  const data = await readJsonSafe(response);
  if (data && data.error === "invalid_grant") return { kind: "reauth" };
  if (!response || !response.ok || !data) return { kind: "upstream" };
  if (typeof data.access_token !== "string" || data.access_token.length === 0) {
    return { kind: "upstream" };
  }
  const expiresIn = Number(data.expires_in);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) return { kind: "upstream" };
  return {
    kind: "ok",
    accessToken: data.access_token,
    expiresIn,
    scope: typeof data.scope === "string" ? data.scope : "",
  };
}

async function revokeRefreshToken(config, refreshToken) {
  let response;
  try {
    response = await fetch(config.revokeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({ token: refreshToken }),
    });
  } catch {
    return false;
  }
  if (response && response.ok) return true;

  // Google 对已撤销/失效的 token 返回 400 invalid_token；此时目标状态已达成。
  if (response && response.status === 400) {
    const data = await readJsonSafe(response);
    if (data && (data.error === "invalid_token" || data.error === "invalid_grant")) return true;
  }
  return false;
}

async function handleApi(request, env, route) {
  const cors = getCorsHeaders(request);

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: { ...cors, "Cache-Control": "no-store" },
    });
  }
  if (request.method !== "POST") {
    return jsonResponse(
      { error: "method_not_allowed", message: MESSAGES.methodPost },
      405,
      { ...cors, Allow: "POST, OPTIONS" },
    );
  }

  const config = readConfig(env);
  if (!config) {
    return jsonResponse({ error: "not_configured", message: MESSAGES.notConfigured }, 503, cors);
  }

  const bearer = getBearerToken(request);
  if (!bearer) {
    return jsonResponse({ error: "unauthorized", message: MESSAGES.unauthorized }, 401, cors);
  }

  const linkData = await unsealLink(bearer, config.sessionSecret);
  if (!linkData) {
    return jsonResponse({ error: "reauth", message: MESSAGES.reauth }, 401, cors);
  }

  if (route === "/v1/token") {
    const refreshed = await refreshAccessToken(config, linkData.rt);
    if (refreshed.kind === "reauth") {
      return jsonResponse({ error: "reauth", message: MESSAGES.reauth }, 401, cors);
    }
    if (refreshed.kind !== "ok") {
      return jsonResponse({ error: "upstream", message: MESSAGES.upstream }, 502, cors);
    }
    return jsonResponse(
      {
        accessToken: refreshed.accessToken,
        expiresIn: refreshed.expiresIn,
        tokenType: "Bearer",
        scope: refreshed.scope,
      },
      200,
      cors,
    );
  }

  const revoked = await revokeRefreshToken(config, linkData.rt);
  if (!revoked) {
    return jsonResponse({ error: "upstream", message: MESSAGES.upstream }, 502, cors);
  }
  return jsonResponse({ ok: true }, 200, cors);
}

// 公开的服务主页与云同步隐私说明（无需脚本；仅由 Worker 自己托管，便于 OAuth 品牌审核）。
const PAGE_STYLE = "body{margin:0;background:#f5f0e5;color:#29271f;font:16px/1.8 system-ui,sans-serif}main{max-width:760px;margin:0 auto;padding:48px 24px 72px}h1{font-size:30px;line-height:1.3;margin:0 0 12px}h2{font-size:20px;margin:32px 0 8px}p,li{color:#484336}a{color:#225c4a;text-underline-offset:3px}nav{margin-top:28px;padding-top:18px;border-top:1px solid #d8d0bf}small{color:#686153}.pill{display:inline-block;background:#e1eee4;color:#1f5a45;border-radius:999px;padding:2px 12px;font-size:14px}";
const HOME_HTML = "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"robots\" content=\"noindex\"><title>异界幻想云同步 · 中转服务</title><style>" + PAGE_STYLE + "</style><main><span class=\"pill\">异界幻想 · 实验版</span><h1>Google Drive 云同步中转服务</h1><p>这是《异界幻想》的加密云存档中转。支持两种方式：连接玩家自己的 Google Drive，或使用房主提供空间的 UID 共享云盘。云同步不是独立网盘，Vault 加密口令由玩家自己保管。</p><h2>玩家自有模式</h2><ul><li>玩家授权后，游戏通过 Google OAuth 将加密快照直接存入自己的 Google Drive；中转换取短期访问令牌。</li><li>这种模式不接受或保存存档密文、游戏正文、模型 API 密钥或云存档口令。</li></ul><h2>房主共享模式</h2><ul><li>普通玩家不需要登录 Google，只要用顺序 UID 与自己的 KEY 登录。KEY 经由 HTTPS 发送给服务端验证，D1 只保存加盐慢哈希；服务端无法找回或回显原 KEY。</li><li>房主单独授权自己的 Google Drive。加密快照经 Cloudflare Worker 中转，在房主的 Drive 里按「异界幻想 / UID 数字」归档；每个 UID 只能访问自己的文件，房主账号独立且不占普通配额。</li><li>D1 保存 UID、KEY 哈希、配额与用量、游玩时长防刷账本、昵称映射、文件索引和上传会话等必要资料，以及加密的房主授权。Worker 不把明文口令、原 KEY 或解密后的游戏正文写入数据库；上传分块只在内存中转发，不把完整快照存入 D1。</li><li>共享玩家必须能稳定访问 Google Drive 与 Cloudflare；中国大陆网络通常需要自行准备合规的 VPN/代理。云存档口令只用于本机密文加密，与登录 KEY 是两回事；忘记云存档口令无法解密旧快照。</li></ul><h2>如何开始</h2><p>在游戏的系统设置中打开「云存档」。自有模式连接 Google；共享模式领取 UID、保存只显示一次的 KEY，并另设云存档口令。遇到登录、配额或删除问题请先看游戏内提示。</p><nav><a href=\"/privacy\">云同步隐私说明</a>　·　<a href=\"https://xianxiano1.github.io/fantasy-updates/\">游戏与更新页面</a>　·　<a href=\"https://github.com/xianxiano1/fantasy-updates/issues\">问题反馈</a></nav><p><small>本服务不由 Google 或 Cloudflare 运营；Google Drive、Google Cloud 与 Cloudflare 是各自权利人的服务。</small></p></main></html>";
const PRIVACY_HTML = "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>云同步隐私说明 · 异界幻想</title><style>" + PAGE_STYLE + "</style><main><span class=\"pill\">隐私说明</span><h1>异界幻想 · Google Drive 云同步</h1><p><small>更新日期：2026 年 12 月 23 日。本说明只适用于云同步中转服务，不改变游戏原有的更新、公开统计或第三方模型服务说明。</small></p><h2>1. 两种存储路径</h2><p><strong>玩家自有模式：</strong>只有你主动连接并上传时，游戏才把存档、玩家自创内容与开局配置加密后直接发送到你本人的 Google Drive，存放在应用创建的专用文件夹。此时 Worker 只负责 OAuth 和短期令牌，不保存密文。<strong>房主共享模式：</strong>由房主单独授权自己的 Google Drive；玩家用 UID 与 KEY 登录后，加密快照经 Cloudflare Worker 分块转发到房主 Drive 的总文件夹「异界幻想」下以该 UID 命名的玩家文件夹（房主专属空间使用「房主专属」文件夹）。玩家不需要向 Google 授权，也不获得房主令牌。</p><h2>2. 加密、口令与 KEY</h2><p>两种模式都在浏览器内先用 PBKDF2-SHA-256 从云存档口令派生密钥，再用 AES-256-GCM 加密正文、进度、自定义资料与开局配置。云存档口令只保留在本页内存，不上传、不重置，忘记后无法解密旧密文。<strong>登录 KEY 与云存档口令不同：</strong>KEY 是 UID 的登录凭据，每次受保护的云盘请求都会送交 Worker 校验；D1 只保存每账号随机盐的慢哈希，不保存原 KEY，KEY 只在注册成功时返回一次。请勿把模型 API 密钥、账号密码或登录 KEY 写进角色描述、自定义文本或截图。</p><h2>3. 云盘里可见的元数据</h2><p>Google Drive 的持有者与 Google 可见文件夹名、文件名（含 UID 和存档名）、大小、时间、应用属性等元数据；房主与 Google 能看到这些信息。密文正文只有持有正确云存档口令的玩家能在游戏内解密。拥有房主 Google 账号的人可在 Drive 网页直接查看或删除物理文件，Worker 协议无法阻止房主本人的 Drive 管理操作；其他 UID 即使知道文件内部编号也只会得到不存在。</p><h2>4. Worker、D1 与平台处理哪些资料</h2><ul><li><strong>自有模式授权：</strong>Cloudflare Worker 换取 Google 短期令牌；刷新令牌用服务端密钥经 AES-GCM 封装后交回本机浏览器，自有模式不在服务端建立令牌数据库。</li><li><strong>共享模式：</strong>D1 保存普通玩家的顺序 UID、KEY 加盐哈希、失败尝试计数、配额与已用字节、累计游玩时长和防刷账本、昵称认领映射（公开昵称、UID、认领时间；不公开 KEY）、快照索引（存档名、内部编号、Drive 编号、大小、时间、修订号、设备标识）与临时上传会话。房主 Google 刷新令牌经服务端 AES-GCM 加密后保存在 D1；Worker 在内存中短暂解密以换取 Drive 短期令牌。服务器不保存可直接使用的原 KEY 或云存档口令，也不持久保存整份密文正文；上传分块仅在内存中转发。归档密文存于房主的 Google Drive。</li><li>授权或刷新时服务端会在内存中处理 Google 的授权码、短期访问令牌、账号昵称与邮箱；房主授权成功后 D1 只保留该账号的加密刷新凭据，不把令牌写入响应。</li><li>Cloudflare、Google 等平台会按其自身规则处理必要的网络、安全或计费日志，例如 IP、时间、请求路径；本项目不声称平台完全不留日志。</li></ul><h2>5. 隔离、保留与删除</h2><p>共享模式下查看列表、下载、上传、删除和认领昵称都要求服务端重新验证 UID 与 KEY，并按 UID 限定数据库记录；玩家不能列出、下载或删除其他 UID 与房主的快照。每份存档只保留最新三份；新上传成功会清理更早快照，清理失败可能在配额内暂时多留。玩家游戏内删除只删除自己的一份云端快照，不删除同账号其他存档或其他 UID 的文件。游戏内「忘记本机账号」只清除本机登录，不等于注销服务器账号或删除快照；自有模式的「断开连接」才会请求 Google 撤销授权，也不会自动删除 Drive 密文。清除浏览器数据不会自动删除云端文件。房主可联系维护者处理账号注销请求；公开 Issue 中不要提交口令、KEY、令牌、API 密钥或身份资料。</p><h2>6. 公开标识与变更</h2><p>公开排行榜 UID 映射只返回已认领的昵称与 UID，不返回 KEY、口令或邮箱。此服务不用于广告或出售数据；不把游戏正文用于训练。如处理方式发生实质变化，将更新本说明。</p><h2>7. 联系</h2><p>请通过<a href=\"https://github.com/xianxiano1/fantasy-updates/issues\">项目 Issues</a>反馈；Issues 是公开的，请勿提交口令、令牌、KEY 或真实身份资料。</p><nav><a href=\"/\">返回服务主页</a>　·　<a href=\"https://xianxiano1.github.io/fantasy-updates/\">游戏页面</a></nav></main></html>";
function htmlPageResponse(html) {
  return new Response(html, { status: 200, headers: {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  } });
}

async function handleRequest(request, env) {
  const url = new URL(request.url);
  const route = url.pathname;

  if (route === "/" || route === "/privacy") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse({ error: "method_not_allowed", message: MESSAGES.methodGet }, 405, { Allow: "GET, HEAD" });
    }
    const page = htmlPageResponse(route === "/" ? HOME_HTML : PRIVACY_HTML);
    return request.method === "HEAD" ? new Response(null, { status: page.status, headers: page.headers }) : page;
  }

  if (route === "/health") {
    if (request.method !== "GET") {
      return jsonResponse(
        { error: "method_not_allowed", message: MESSAGES.methodGet },
        405,
        { Allow: "GET" },
      );
    }
    return jsonResponse({ ok: true, service: SERVICE, version: VERSION });
  }

  if (route === "/auth/start") {
    if (request.method !== "GET") {
      return jsonResponse(
        { error: "method_not_allowed", message: MESSAGES.methodGet },
        405,
        { Allow: "GET" },
      );
    }
    return handleStart(request, env, url);
  }

  if (route === "/auth/callback") {
    if (request.method !== "GET") {
      return jsonResponse(
        { error: "method_not_allowed", message: MESSAGES.methodGet },
        405,
        { Allow: "GET" },
      );
    }
    return handleCallback(request, env, url);
  }

  if (route === "/v1/token" || route === "/v1/disconnect") {
    return handleApi(request, env, route);
  }

  if (route.startsWith("/v1/cloud/") || route.startsWith("/v1/webdav/")) {
    return handleCentralRequest(request, env, url, {
      readConfig, unsealLink, sealWebdavCredential, unsealWebdavCredential, refreshAccessToken, getBearerToken, getCorsHeaders, jsonResponse,
    });
  }

  return jsonResponse({ error: "not_found", message: MESSAGES.notFound }, 404);
}

export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      // 不记录异常详情，避免上游响应体、令牌或密钥意外进入日志。
      const safeHeaders = {};
      try {
        const route = new URL(request.url).pathname;
        if (route === "/v1/token" || route === "/v1/disconnect" || route.startsWith("/v1/cloud/") || route.startsWith("/v1/webdav/")) {
          Object.assign(safeHeaders, getCorsHeaders(request));
        }
      } catch {
        // 忽略 URL/Origin 解析错误，返回通用 JSON 错误。
      }
      return jsonResponse(
        { error: "server_error", message: MESSAGES.serverError },
        500,
        safeHeaders,
      );
    }
  },
};
