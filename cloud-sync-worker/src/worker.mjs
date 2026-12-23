// 无状态 Google Drive OAuth 代理：不保存 state、授权码、令牌或游戏数据。
// 仅使用 Cloudflare Workers 支持的 Web API，不依赖 Node 内置模块或 KV/Durable Objects。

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

function jsonResponse(data, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  return new Response(JSON.stringify(data), { status, headers });
}

function getCorsHeaders(request) {
  const origin = request.headers.get("Origin");
  const headers = { Vary: "Origin" };
  if (isAllowedOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "POST, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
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

function getBearerToken(request) {
  const header = request.headers.get("Authorization");
  if (!header) return null;
  const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

async function refreshAccessToken(config, refreshToken) {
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
const HOME_HTML = "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"robots\" content=\"noindex\"><title>异界幻想云同步 · 中转服务</title><style>" + PAGE_STYLE + "</style><main><span class=\"pill\">异界幻想 · 实验版</span><h1>Google Drive 云同步中转服务</h1><p>这是《异界幻想》玩家自有 Google Drive 存档同步的授权中转。云同步不是独立网盘，也不保存你的游戏数据。</p><h2>它做什么</h2><ul><li>只在你自己授权后，向 Google 获取云同步所需的访问权限。</li><li>存档、自定义内容与开局配置先在游戏内加密，再直接存入<strong>你自己的 Google Drive</strong>。</li><li>中转服务只负责 OAuth 授权与换取短期访问令牌，不接收存档密文、游戏正文、模型 API 密钥或云同步口令。</li></ul><h2>如何开始</h2><p>请在游戏中打开「云同步」，连接 Google 账号并设置仅自己记住的加密口令。你也可以在游戏内断开连接，服务端授权随即撤销。</p><nav><a href=\"/privacy\">云同步隐私说明</a>　·　<a href=\"https://xianxiano1.github.io/fantasy-updates/\">游戏与更新页面</a>　·　<a href=\"https://github.com/xianxiano1/fantasy-updates/issues\">问题反馈</a></nav><p><small>本服务独立于 Google；Google Drive 是 Google LLC 的服务。</small></p></main></html>";
const PRIVACY_HTML = "<!doctype html><html lang=\"zh-CN\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>云同步隐私说明 · 异界幻想</title><style>" + PAGE_STYLE + "</style><main><span class=\"pill\">隐私说明</span><h1>异界幻想 · Google Drive 云同步</h1><p><small>更新日期：2026 年 12 月 23 日。本说明只适用于云同步中转服务，不改变游戏原有的更新、统计或第三方模型服务说明。</small></p><h2>1. 保存到哪里</h2><p>只有你主动连接并上传时，游戏才把存档、玩家自创内容与开局配置加密后直接发送到<strong>你本人的 Google Drive</strong>，存放在该应用创建的专用文件夹（<code>Fantasy Drive Sync</code>）。中转服务没有存档数据库，也不转发或存储这些密文。</p><h2>2. 加密与口令</h2><p>同步包在浏览器中用 AES-GCM 加密，密钥由你的同步口令经 PBKDF2 派生。口令只保留在内存中，不上传，不重置。忘记口令无法恢复。<strong>云同步不会上传模型 API 密钥、网页账号密码或连接凭据</strong>；但请也不要把密钥写进角色描述等自由文本，或以截图形式放入自定义图片。</p><h2>3. Google Drive 上可见的信息</h2><p>Google Drive 自身可见文件名（含存档名）、大小、创建与修改时间、应用属性等元数据；同步密文及这些元数据可见于你的 Drive 与 Google。同步口令错误或密文被篡改时无法恢复内容。Google 对数据的处理适用其自身隐私政策。</p><h2>4. 授权中转处理什么</h2><ul><li>中转服务使用 Google OAuth 获取你的基本账号资料（昵称、邮箱）与仅限应用创建文件的 <code>drive.file</code> 权限。</li><li>授权时，服务端在内存中处理 Google 返回的授权码、刷新令牌与短期访问令牌。刷新令牌用服务端密钥经 AES-GCM 加密后交给游戏保存在本机浏览器；服务端不建立令牌数据库，也不写业务日志。</li><li>为换取短期访问令牌或断开连接，服务端会短暂解密所需令牌并向 Google 发起请求；不会读取你的游戏存档内容，也不向其他玩家提供访问。</li><li>Cloudflare 作为托管平台会按平台规则处理必要的网络与安全日志，例如 IP、请求时间与路径；这些日志由平台按其政策管理，本项目不声称平台完全不留日志。</li></ul><h2>5. 保留、断开与删除</h2><p>游戏内「断开连接」会请求 Google 撤销刷新令牌，并清除本机保存的连接。云同步快照保存在你的 Google Drive，可由你在游戏内删除同步版本，或在 Google Drive 中删除对应文件。<strong>断开 OAuth 授权不等于删除 Drive 里的加密存档。</strong>清除浏览器数据不会自动删除 Drive 文件；请先确认不再需要它们。</p><h2>6. 公开共享与变更</h2><p>请勿公开分享含个人内容的同步密文或口令。此服务不用于广告或出售数据。如处理方式发生实质变化，将更新本说明。</p><h2>7. 联系</h2><p>请通过<a href=\"https://github.com/xianxiano1/fantasy-updates/issues\">项目 Issues</a>反馈；Issues 是公开的，请勿提交口令、令牌、API 密钥或真实身份资料。</p><nav><a href=\"/\">返回服务主页</a>　·　<a href=\"https://xianxiano1.github.io/fantasy-updates/\">游戏页面</a></nav></main></html>";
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

  return jsonResponse({ error: "not_found", message: MESSAGES.notFound }, 404);
}

export default {
  async fetch(request, env) {
    try {
      return await handleRequest(request, env);
    } catch {
      // 不记录异常详情，避免上游响应体、令牌或密钥意外进入日志。
      const safeHeaders = {};
      try {
        const route = new URL(request.url).pathname;
        if (route === "/v1/token" || route === "/v1/disconnect") {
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
