import test from "node:test";
import assert from "node:assert/strict";
import worker, {
  createOAuthState,
  isAllowedOrigin,
  isValidNonce,
  sealLink,
  signState,
  timingSafeEqualStrings,
  unsealLink,
  verifyState,
} from "../src/worker.mjs";

// 全部为测试占位值；测试用 mock fetch 拦截 Google 调用，不访问网络。
const WORKER_ORIGIN = "https://sync.example.test";
const GAME_ORIGIN = "https://game.example";
const NONCE = "nonce_ABCDEFGHIJKLMNOP";
const CLIENT_ID = "unit-test-client-id.apps.googleusercontent.com";
const CLIENT_SECRET = "unit-test-client-secret_DO_NOT_LEAK";
const SESSION_SECRET = "unit-test-session-secret_0123456789_abcdefghijklmnopqrstuvwxyz";
const REFRESH_TOKEN = "1//unit-test-refresh-token_DO_NOT_LEAK";
const ACCESS_TOKEN = "ya29.unit-test-access-token_DO_NOT_LEAK";
const EMAIL = "player@example.test";
const PLAYER = "测试玩家";
const SCOPE = "openid email https://www.googleapis.com/auth/drive.file";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const ABOUT_URL = "https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)";

const baseEnv = Object.freeze({
  GOOGLE_CLIENT_ID: CLIENT_ID,
  GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SESSION_SECRET,
});

const nowSeconds = () => Math.floor(Date.now() / 1000);

// ---------- 测试辅助 ----------

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

async function withMockFetch(handler, run) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init.headers || {});
    let params = null;
    if (init.body instanceof URLSearchParams) params = new URLSearchParams(init.body);
    else if (typeof init.body === "string") params = new URLSearchParams(init.body);
    const call = {
      url: rawUrl,
      method: (init.method || "GET").toUpperCase(),
      headers,
      params,
      rawBody: init.body,
    };
    calls.push(call);
    return handler(call, calls);
  };
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function parseSetCookie(response) {
  const raw = response.headers.get("Set-Cookie");
  assert.ok(raw, "expected Set-Cookie");
  const parts = raw.split(";").map((part) => part.trim());
  const first = parts.shift();
  const equals = first.indexOf("=");
  const name = first.slice(0, equals);
  const value = first.slice(equals + 1);
  const attrs = new Map();
  for (const part of parts) {
    const index = part.indexOf("=");
    if (index === -1) attrs.set(part.toLowerCase(), true);
    else attrs.set(part.slice(0, index).toLowerCase(), part.slice(index + 1));
  }
  return { raw, name, value, attrs };
}

function startUrl({
  origin = GAME_ORIGIN,
  nonce = NONCE,
  workerOrigin = WORKER_ORIGIN,
  omitOrigin = false,
  omitNonce = false,
} = {}) {
  const url = new URL("/auth/start", workerOrigin);
  if (!omitOrigin) url.searchParams.set("return_origin", origin);
  if (!omitNonce) url.searchParams.set("nonce", nonce);
  return url;
}

async function beginFlow({
  env = baseEnv,
  origin = GAME_ORIGIN,
  nonce = NONCE,
  workerOrigin = WORKER_ORIGIN,
} = {}) {
  const response = await worker.fetch(new Request(startUrl({ origin, nonce, workerOrigin })), env);
  assert.equal(response.status, 302, "start should redirect in a valid flow");
  const location = new URL(response.headers.get("Location"));
  const state = location.searchParams.get("state");
  assert.ok(state, "start should include state");
  return { response, location, state, cookie: parseSetCookie(response) };
}

function callbackUrl(state, params = {}, workerOrigin = WORKER_ORIGIN) {
  const url = new URL("/auth/callback", workerOrigin);
  if (state !== undefined && state !== null) url.searchParams.set("state", state);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url;
}

function callbackRequest(url, cookie = null) {
  const headers = {};
  if (cookie) headers.Cookie = `${cookie.name}=${cookie.value}`;
  return new Request(url.toString(), { headers });
}

function apiRequest(
  path,
  { method = "POST", origin = GAME_ORIGIN, bearer, headers = {}, workerOrigin = WORKER_ORIGIN } = {},
) {
  const finalHeaders = new Headers(headers);
  if (origin !== null && origin !== undefined) finalHeaders.set("Origin", origin);
  if (bearer !== undefined) finalHeaders.set("Authorization", `Bearer ${bearer}`);
  return new Request(new URL(path, workerOrigin).toString(), { method, headers: finalHeaders });
}

function decodeStatePayload(state) {
  const [encoded, signature] = state.split(".");
  assert.ok(encoded && signature);
  return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
}

function flipChar(value, index) {
  const replacement = value[index] === "A" ? "B" : "A";
  return value.slice(0, index) + replacement + value.slice(index + 1);
}

function tamperLink(link) {
  const secondDot = link.indexOf(".", 4);
  assert.ok(secondDot > 0);
  return flipChar(link, secondDot + 2);
}

function extractPage(html) {
  const payloadMatch = /^\s*const payload = (.+);$/m.exec(html);
  const originMatch = /^\s*const returnOrigin = (.+);$/m.exec(html);
  assert.ok(payloadMatch, "auth page should embed a payload constant");
  assert.ok(originMatch, "auth page should embed a returnOrigin constant");
  return { payload: JSON.parse(payloadMatch[1]), returnOrigin: JSON.parse(originMatch[1]) };
}

function assertSecureHtmlResponse(response, html) {
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");

  const csp = response.headers.get("content-security-policy");
  assert.ok(csp, "CSP header is required");
  assert.ok(!/unsafe-inline|unsafe-eval/i.test(csp), "CSP must not allow unsafe script/style");
  const directives = new Map();
  for (const raw of csp.split(";")) {
    const parts = raw.trim().split(/\s+/);
    if (parts[0]) directives.set(parts[0], parts.slice(1).join(" "));
  }
  assert.equal(directives.get("default-src"), "'none'");
  assert.equal(directives.get("base-uri"), "'none'");
  assert.equal(directives.get("form-action"), "'none'");
  assert.equal(directives.get("frame-ancestors"), "'none'");

  const scriptNonce = /<script nonce="([^"]+)">/.exec(html)?.[1];
  const styleNonce = /<style nonce="([^"]+)">/.exec(html)?.[1];
  assert.ok(scriptNonce, "script should carry a nonce");
  assert.ok(styleNonce, "style should carry a nonce");
  assert.equal(directives.get("script-src"), `'nonce-${scriptNonce}'`);
  assert.equal(directives.get("style-src"), `'nonce-${styleNonce}'`);
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.ok(html.includes("window.opener.postMessage(payload, returnOrigin);"));
}

function stripScripts(html) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
}

function assertNoPlaintextSecrets(text, values = [CLIENT_SECRET, REFRESH_TOKEN, ACCESS_TOKEN, SESSION_SECRET]) {
  for (const value of values) {
    assert.ok(!text.includes(value), "protected value must not appear in response/log text");
  }
}

function assertCorsHeaders(response, expectedOrigin) {
  if (expectedOrigin === null) {
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  } else {
    assert.equal(response.headers.get("access-control-allow-origin"), expectedOrigin);
  }
  assert.match(response.headers.get("vary") || "", /(?:^|,\s*)Origin(?:,|$)/i);
  assert.equal(response.headers.get("access-control-allow-credentials"), null);
}

function assertApiJson(response, { origin = GAME_ORIGIN } = {}) {
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assertCorsHeaders(response, origin);
}

function makeLink(overrides = {}) {
  return sealLink(
    {
      v: 1,
      rt: REFRESH_TOKEN,
      email: EMAIL,
      displayName: PLAYER,
      iat: nowSeconds(),
      ...overrides,
    },
    SESSION_SECRET,
  );
}

function tokenSuccessBody(overrides = {}) {
  return {
    access_token: ACCESS_TOKEN,
    refresh_token: REFRESH_TOKEN,
    expires_in: 3599,
    token_type: "Bearer",
    scope: SCOPE,
    ...overrides,
  };
}

function aboutSuccessBody() {
  return { user: { displayName: PLAYER, emailAddress: EMAIL } };
}

// 正常回调流程的 Google mock：只允许换码 + about 两个调用。
function callbackGoogleHandler(call) {
  if (call.url === TOKEN_URL && call.method === "POST") return jsonResponse(tokenSuccessBody());
  if (call.url === ABOUT_URL && call.method === "GET") return jsonResponse(aboutSuccessBody());
  throw new Error(`unexpected fetch in test: ${call.method} ${call.url}`);
}

// ---------- 测试 ----------

test("GET /health 返回固定 JSON，且不依赖任何配置", async () => {
  const response = await worker.fetch(new Request(`${WORKER_ORIGIN}/health`), {});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(await response.json(), { ok: true, service: "fantasy-drive-oauth", version: 1 });

  const wrongMethod = await worker.fetch(new Request(`${WORKER_ORIGIN}/health`, { method: "POST" }), {});
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get("allow"), "GET");
  assert.deepEqual(await wrongMethod.json(), { error: "method_not_allowed", message: "仅支持 GET 请求。" });
});

test("来源校验：任意 HTTPS 来源，明文 HTTP 仅本机/私网/localhost", () => {
  const allowed = [
    "https://game.example",
    "https://sub.domain.example:8443",
    "https://intranet",
    "https://localhost:3000",
    "https://127.0.0.1:8443",
    "https://[::1]:8443",
    "http://localhost:3000",
    "http://localhost",
    "http://app.localhost:5173",
    "http://a.b.localhost",
    "http://127.0.0.1:8787",
    "http://127.255.255.254",
    "http://10.0.0.1",
    "http://10.255.255.254:8080",
    "http://192.168.0.1",
    "http://192.168.255.254:5173",
    "http://172.16.0.1",
    "http://172.31.255.254",
    "http://[::1]:8787",
  ];
  for (const origin of allowed) assert.equal(isAllowedOrigin(origin), true, `应允许 ${origin}`);

  const rejected = [
    "",
    "null",
    "game.example",
    "ftp://game.example",
    "javascript:alert(1)",
    "http://game.example",
    "http://example.com:8080",
    "http://8.8.8.8",
    "http://11.0.0.1",
    "http://172.15.255.255",
    "http://172.32.0.1",
    "http://192.169.0.1",
    "http://[::2]",
    "http://[::ffff:127.0.0.1]",
    "http://127.0.0.1.nip.io",
    "http://localhost.evil.example",
    "http://foo.localhost.evil.example",
    "https://user:pass@game.example",
    "https://user@game.example",
    "https://game.example/",
    "https://game.example/path",
    "https://game.example?x=1",
    "https://game.example#frag",
    "https://game.example:443",
    "http://127.0.0.1:80",
    "https://-bad.example",
    "https://bad_.example",
    "https://bad..example",
    "https://例子.测试",
  ];
  for (const origin of rejected) assert.equal(isAllowedOrigin(origin), false, `应拒绝 ${origin}`);
});

test("GET /auth/start 构造正确的 Google 授权 URL、签名 state 与 __Host- Cookie", async () => {
  const before = nowSeconds();
  const { response, location, state, cookie } = await beginFlow();
  const after = nowSeconds();

  assert.equal(response.status, 302);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(location.origin + location.pathname, AUTH_URL);
  assert.equal(location.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(location.searchParams.get("redirect_uri"), `${WORKER_ORIGIN}/auth/callback`);
  assert.equal(location.searchParams.get("response_type"), "code");
  assert.equal(location.searchParams.get("scope"), SCOPE);
  assert.equal(location.searchParams.get("access_type"), "offline");
  assert.equal(location.searchParams.get("prompt"), "consent select_account");
  assert.equal(location.searchParams.get("include_granted_scopes"), "true");
  assert.equal(location.searchParams.get("state"), state);

  const parts = state.split(".");
  assert.equal(parts.length, 2);
  assert.match(parts[0], /^[A-Za-z0-9_-]+$/);
  assert.match(parts[1], /^[A-Za-z0-9_-]{43}$/);
  const payload = decodeStatePayload(state);
  assert.deepEqual(Object.keys(payload).sort(), ["csrfHash", "exp", "n", "nonce", "origin", "v"]);
  assert.equal(payload.v, 1);
  assert.equal(payload.origin, GAME_ORIGIN);
  assert.equal(payload.nonce, NONCE);
  assert.ok(payload.exp >= before + 600 && payload.exp <= after + 600);
  assert.match(payload.csrfHash, /^[A-Za-z0-9_-]{43}$/);
  assert.match(payload.n, /^[A-Za-z0-9_-]{22}$/);
  assert.ok(await verifyState(state, SESSION_SECRET, before));
  assert.equal((await verifyState(state, "wrong-session-secret", before)).valid, false);

  assert.equal(cookie.name, "__Host-fds_oauth_state");
  assert.match(cookie.value, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(cookie.attrs.get("httponly"), true);
  assert.equal(cookie.attrs.get("samesite"), "Lax");
  assert.equal(cookie.attrs.get("path"), "/");
  assert.equal(cookie.attrs.get("max-age"), "600");
  assert.equal(cookie.attrs.get("secure"), true);
  assert.equal(cookie.attrs.has("domain"), false);
  assert.notEqual(cookie.value, payload.csrfHash);
});

test("HTTP 本机 Worker：Cookie 回退为非前缀名且不加 Secure，边界 nonce 可用", async () => {
  const env = baseEnv;
  const httpWorker = "http://127.0.0.1:8787";
  const localOrigin = "http://localhost:5173";
  const nonce16 = "a".repeat(16);
  const first = await beginFlow({ env, origin: localOrigin, nonce: nonce16, workerOrigin: httpWorker });
  assert.equal(first.response.status, 302);
  assert.equal(first.location.origin + first.location.pathname, AUTH_URL);
  assert.equal(first.location.searchParams.get("redirect_uri"), `${httpWorker}/auth/callback`);
  assert.equal(first.cookie.name, "fds_oauth_state");
  assert.match(first.cookie.value, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(first.cookie.attrs.get("httponly"), true);
  assert.equal(first.cookie.attrs.get("samesite"), "Lax");
  assert.equal(first.cookie.attrs.get("path"), "/");
  assert.equal(first.cookie.attrs.get("max-age"), "600");
  assert.equal(first.cookie.attrs.has("secure"), false);
  assert.equal(first.cookie.attrs.has("domain"), false);

  const second = await beginFlow({ env, origin: localOrigin, nonce: "b".repeat(128), workerOrigin: httpWorker });
  assert.equal(second.response.status, 302);
  assert.equal(second.cookie.name, "fds_oauth_state");

  // 明文 HTTP 回调也应清除同名非前缀 Cookie，且不带 Secure。
  await withMockFetch(
    () => {
      throw new Error("provider error callback must not call fetch");
    },
    async (calls) => {
      const response = await worker.fetch(
        callbackRequest(
          callbackUrl(first.state, { error: "access_denied" }, httpWorker),
          first.cookie,
        ),
        env,
      );
      assert.equal(response.status, 400);
      const cleared = parseSetCookie(response);
      assert.equal(cleared.name, "fds_oauth_state");
      assert.equal(cleared.value, "");
      assert.equal(cleared.attrs.get("max-age"), "0");
      assert.equal(cleared.attrs.has("secure"), false);
      assert.equal(calls.length, 0);
    },
  );
});

test("GET /auth/start 拒绝非白名单来源与非法 nonce，不设置 Cookie", async () => {
  const invalidOrigins = [
    "http://game.example",
    "http://172.15.0.1",
    "https://game.example/",
    "https://user:pass@game.example",
    "null",
  ];
  for (const origin of invalidOrigins) {
    const response = await worker.fetch(new Request(startUrl({ origin })), baseEnv);
    assert.equal(response.status, 400, `origin=${origin}`);
    assert.equal(response.headers.get("location"), null);
    assert.equal(response.headers.get("set-cookie"), null);
    const body = await response.json();
    assert.equal(body.error, "invalid_origin");
    assert.equal(JSON.stringify(body).includes(origin), false);
  }

  const missingOrigin = await worker.fetch(new Request(startUrl({ omitOrigin: true, nonce: NONCE })), baseEnv);
  assert.equal(missingOrigin.status, 400);
  assert.equal((await missingOrigin.json()).error, "invalid_origin");

  const invalidNonces = [
    null,
    "",
    "a".repeat(15),
    "b".repeat(129),
    "short",
    "nonce with spaces 1234",
    "nonce.with.dots.123456",
    "nonce/with/slashes/123",
    "nonce+with+plus+12345",
    "é".repeat(16),
  ];
  for (const nonce of invalidNonces) {
    assert.equal(isValidNonce(nonce), false, `nonce=${String(nonce)}`);
    const response = await worker.fetch(
      new Request(startUrl({ omitNonce: nonce === null, nonce: nonce ?? NONCE })),
      baseEnv,
    );
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("location"), null);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal((await response.json()).error, "invalid_nonce");
  }
  assert.equal(isValidNonce("a".repeat(16)), true);
  assert.equal(isValidNonce("Z".repeat(128)), true);
});

test("配置缺失：start/API 返回安全 503 JSON，callback 返回安全 503 HTML", async () => {
  const missingEnv = { ...baseEnv, GOOGLE_CLIENT_SECRET: "", SESSION_SECRET: "" };
  assert.equal((await worker.fetch(new Request(`${WORKER_ORIGIN}/health`), missingEnv)).status, 200);

  const start = await worker.fetch(new Request(startUrl()), missingEnv);
  assert.equal(start.status, 503);
  assert.equal(start.headers.get("location"), null);
  assert.equal(start.headers.get("set-cookie"), null);
  assert.equal(start.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(start.headers.get("cache-control"), "no-store");
  const startText = await start.text();
  assert.equal(JSON.parse(startText).error, "not_configured");
  assert.ok(!startText.includes(CLIENT_ID));
  assert.ok(!startText.includes(CLIENT_SECRET));
  assert.ok(!startText.includes(SESSION_SECRET));

  const callback = await worker.fetch(
    callbackRequest(
      callbackUrl("untouched-state-token", { code: "untouched-code" }),
      { name: "__Host-fds_oauth_state", value: "untouched-cookie-value" },
    ),
    missingEnv,
  );
  assert.equal(callback.status, 503);
  const callbackHtml = await callback.text();
  assertSecureHtmlResponse(callback, callbackHtml);
  assert.equal(extractPage(callbackHtml).payload, null);
  assert.ok(callbackHtml.includes("云同步服务尚未配置"));
  assert.ok(callbackHtml.includes("not_configured"));
  assert.ok(!callbackHtml.includes("untouched-state-token"));
  assert.ok(!callbackHtml.includes("untouched-cookie-value"));
  assertNoPlaintextSecrets(callbackHtml);
  assert.equal(parseSetCookie(callback).attrs.get("max-age"), "0");

  const callbackMissing = { GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: CLIENT_SECRET, SESSION_SECRET: "" };
  const startMissingSecret = await worker.fetch(new Request(startUrl()), callbackMissing);
  assert.equal(startMissingSecret.status, 503);

  const badOverrideEnv = { ...baseEnv, GOOGLE_TOKEN_URL: "not a valid url" };
  const badOverride = await worker.fetch(new Request(startUrl()), badOverrideEnv);
  assert.equal(badOverride.status, 503);
  assert.equal((await badOverride.json()).error, "not_configured");

  await withMockFetch(
    () => {
      throw new Error("configured-missing endpoints must not call fetch");
    },
    async (calls) => {
      for (const [path, method] of [["/v1/token", "POST"], ["/v1/disconnect", "POST"]]) {
        const response = await worker.fetch(apiRequest(path, { method, bearer: "fdsk1.irrelevant.value" }), missingEnv);
        assert.equal(response.status, 503);
        assertApiJson(response, { origin: GAME_ORIGIN });
        const body = await response.json();
        assert.equal(body.error, "not_configured");
        assertNoPlaintextSecrets(JSON.stringify(body));
      }
      assert.equal(calls.length, 0);
    },
  );
});

test("OAuth 回调 happy path：换码 + about，严格 CSP 页面发送协议消息与不透明链接", async () => {
  const { state, cookie } = await beginFlow();

  await withMockFetch(callbackGoogleHandler, async (calls) => {
    const response = await worker.fetch(
      callbackRequest(callbackUrl(state, { code: "auth-code-123", scope: SCOPE }), cookie),
      baseEnv,
    );
    const html = await response.text();
    assert.equal(response.status, 200);
    assertSecureHtmlResponse(response, html);

    const { payload, returnOrigin } = extractPage(html);
    assert.equal(returnOrigin, GAME_ORIGIN);
    assert.deepEqual(Object.keys(payload).sort(), ["account", "link", "nonce", "ok", "type", "version"]);
    assert.equal(payload.type, "fantasy-drive-auth");
    assert.equal(payload.version, 1);
    assert.equal(payload.nonce, NONCE);
    assert.equal(payload.ok, true);
    assert.deepEqual(payload.account, { email: EMAIL, displayName: PLAYER });
    assert.match(payload.link, /^fdsk1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
    assert.ok(!payload.link.includes(REFRESH_TOKEN));
    assert.ok(!payload.link.includes(CLIENT_SECRET));
    assert.ok(!payload.link.includes(ACCESS_TOKEN));
    assertNoPlaintextSecrets(html);
    assert.ok(!html.includes(REFRESH_TOKEN));
    assert.ok(!html.includes(ACCESS_TOKEN));
    // 链接只出现在脚本数据里，不在可见页面文本中。
    assert.ok(!stripScripts(html).includes(payload.link));

    const decrypted = await unsealLink(payload.link, SESSION_SECRET);
    assert.ok(decrypted, "link should decrypt with the configured SESSION_SECRET");
    assert.deepEqual(Object.keys(decrypted).sort(), ["displayName", "email", "iat", "rt", "v"]);
    assert.equal(decrypted.v, 1);
    assert.equal(decrypted.rt, REFRESH_TOKEN);
    assert.equal(decrypted.email, EMAIL);
    assert.equal(decrypted.displayName, PLAYER);
    assert.ok(Number.isFinite(decrypted.iat));
    assert.equal(await unsealLink(payload.link, "another-session-secret"), null);

    const cleared = parseSetCookie(response);
    assert.equal(cleared.name, "__Host-fds_oauth_state");
    assert.equal(cleared.value, "");
    assert.equal(cleared.attrs.get("max-age"), "0");
    assert.equal(cleared.attrs.get("path"), "/");
    assert.equal(cleared.attrs.get("httponly"), true);
    assert.equal(cleared.attrs.get("samesite"), "Lax");
    assert.equal(cleared.attrs.get("secure"), true);

    assert.equal(calls.length, 2);
    const [tokenCall, aboutCall] = calls;
    assert.equal(tokenCall.url, TOKEN_URL);
    assert.equal(tokenCall.method, "POST");
    assert.equal(tokenCall.headers.get("content-type"), "application/x-www-form-urlencoded");
    assert.deepEqual(
      Object.fromEntries(tokenCall.params.entries()),
      {
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        code: "auth-code-123",
        grant_type: "authorization_code",
        redirect_uri: `${WORKER_ORIGIN}/auth/callback`,
      },
    );
    assert.equal(tokenCall.params.has("refresh_token"), false);

    assert.equal(aboutCall.url, ABOUT_URL);
    assert.equal(aboutCall.method, "GET");
    assert.equal(aboutCall.headers.get("authorization"), `Bearer ${ACCESS_TOKEN}`);
    assert.equal(aboutCall.headers.get("accept"), "application/json");
  });
});

test("about 失败时仍完成连接，account 降级为空字符串且不泄露 provider 响应", async () => {
  const marker = "ABOUT_PROVIDER_BODY_DO_NOT_ECHO";
  const { state, cookie } = await beginFlow();
  await withMockFetch(
    (call) => {
      if (call.url === TOKEN_URL) return jsonResponse(tokenSuccessBody());
      if (call.url === ABOUT_URL) {
        return jsonResponse({ error: "backendError", error_description: marker }, 500);
      }
      throw new Error(`unexpected fetch: ${call.url}`);
    },
    async (calls) => {
      const response = await worker.fetch(
        callbackRequest(callbackUrl(state, { code: "auth-code-about-fail" }), cookie),
        baseEnv,
      );
      const html = await response.text();
      assert.equal(response.status, 200);
      assertSecureHtmlResponse(response, html);
      assert.equal(calls.length, 2);
      const { payload } = extractPage(html);
      assert.equal(payload.ok, true);
      assert.deepEqual(payload.account, { email: "", displayName: "" });
      assert.ok(!html.includes(marker));
      assertNoPlaintextSecrets(html);
      const decrypted = await unsealLink(payload.link, SESSION_SECRET);
      assert.equal(decrypted.rt, REFRESH_TOKEN);
      assert.equal(decrypted.email, "");
      assert.equal(decrypted.displayName, "");
    },
  );
});

test("Google 取消授权：校验 state/CSRF 后发送安全 access_denied 消息，不调用 Google", async () => {
  const { state, cookie } = await beginFlow();
  const maliciousDescription = '"><script>alert("provider-description")</script>_DO_NOT_ECHO';
  await withMockFetch(
    () => {
      throw new Error("cancelled callback must not call fetch");
    },
    async (calls) => {
      const response = await worker.fetch(
        callbackRequest(
          callbackUrl(state, {
            error: "access_denied",
            error_description: maliciousDescription,
            error_uri: "https://provider.invalid/error?secret=DO_NOT_ECHO",
          }),
          cookie,
        ),
        baseEnv,
      );
      const html = await response.text();
      assert.equal(response.status, 400);
      assertSecureHtmlResponse(response, html);
      const { payload, returnOrigin } = extractPage(html);
      assert.equal(returnOrigin, GAME_ORIGIN);
      assert.deepEqual(payload, {
        type: "fantasy-drive-auth",
        version: 1,
        nonce: NONCE,
        ok: false,
        code: "access_denied",
        message: "你已取消 Google 授权，请关闭此页面并返回游戏。",
      });
      assert.deepEqual(Object.keys(payload).sort(), ["code", "message", "nonce", "ok", "type", "version"]);
      assert.ok(!html.includes("provider-description"));
      assert.ok(!html.includes("DO_NOT_ECHO"));
      assert.ok(!html.includes("error_uri"));
      assert.ok(!html.includes("payload.link"));
      assert.ok(html.includes("你已取消 Google 授权"));
      assert.equal(calls.length, 0);
      const cleared = parseSetCookie(response);
      assert.equal(cleared.name, "__Host-fds_oauth_state");
      assert.equal(cleared.value, "");
      assert.equal(cleared.attrs.get("max-age"), "0");
    },
  );
});

test("其他 Google 错误与缺少 code：使用固定的 oauth_error / invalid_request", async () => {
  const marker = "GOOGLE_ERROR_DESCRIPTION_LEAK";
  await withMockFetch(
    () => {
      throw new Error("error callbacks must not call fetch");
    },
    async (calls) => {
      const first = await beginFlow();
      const oauthError = await worker.fetch(
        callbackRequest(
          callbackUrl(first.state, { error: "server_error", error_description: marker }),
          first.cookie,
        ),
        baseEnv,
      );
      const oauthHtml = await oauthError.text();
      assert.equal(oauthError.status, 400);
      assertSecureHtmlResponse(oauthError, oauthHtml);
      const oauthPayload = extractPage(oauthHtml).payload;
      assert.equal(oauthPayload.code, "oauth_error");
      assert.equal(oauthPayload.ok, false);
      assert.equal(oauthPayload.nonce, NONCE);
      assert.equal(oauthPayload.message, "Google 授权未完成，请回到游戏后重试。");
      assert.ok(!oauthHtml.includes(marker));

      const second = await beginFlow();
      const missingCode = await worker.fetch(
        callbackRequest(callbackUrl(second.state, {}), second.cookie),
        baseEnv,
      );
      const missingHtml = await missingCode.text();
      assert.equal(missingCode.status, 400);
      assertSecureHtmlResponse(missingCode, missingHtml);
      const missingPayload = extractPage(missingHtml).payload;
      assert.equal(missingPayload.code, "invalid_request");
      assert.equal(missingPayload.ok, false);
      assert.equal(missingPayload.nonce, NONCE);
      assert.equal(calls.length, 0);
    },
  );
});

test("回调换码失败：502 安全错误页，不泄露 Google 响应体、令牌或密钥", async () => {
  const marker = "PROVIDER_BODY_SECRET_MARKER";
  const providerBody = JSON.stringify({
    error: "invalid_grant",
    error_description: `${marker} ${CLIENT_SECRET} ${REFRESH_TOKEN} ${ACCESS_TOKEN} <script>alert("leak")</script>`,
  });
  const { state, cookie } = await beginFlow();
  await withMockFetch(
    (call) => {
      assert.equal(call.url, TOKEN_URL);
      return new Response(providerBody, { status: 500, headers: { "Content-Type": "application/json" } });
    },
    async (calls) => {
      const response = await worker.fetch(
        callbackRequest(callbackUrl(state, { code: "bad-code" }), cookie),
        baseEnv,
      );
      const html = await response.text();
      assert.equal(response.status, 502);
      assertSecureHtmlResponse(response, html);
      const { payload, returnOrigin } = extractPage(html);
      assert.equal(returnOrigin, GAME_ORIGIN);
      assert.equal(payload.type, "fantasy-drive-auth");
      assert.equal(payload.version, 1);
      assert.equal(payload.nonce, NONCE);
      assert.equal(payload.ok, false);
      assert.equal(payload.code, "exchange_failed");
      assert.equal(payload.message, "无法完成 Google 授权，请稍后回到游戏重试。");
      assert.deepEqual(Object.keys(payload).sort(), ["code", "message", "nonce", "ok", "type", "version"]);
      assert.ok(!html.includes(marker));
      assert.ok(!html.includes("invalid_grant"));
      assert.ok(!html.includes("<script>alert"));
      assertNoPlaintextSecrets(html);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].params.get("grant_type"), "authorization_code");
    },
  );
});

test("回调缺失 refresh_token：发送 no_refresh_token 错误页，不访问 about/不生成链接", async () => {
  const { state, cookie } = await beginFlow();
  await withMockFetch(
    (call) => {
      if (call.url === TOKEN_URL) {
        return jsonResponse({ access_token: ACCESS_TOKEN, expires_in: 3600, token_type: "Bearer", scope: SCOPE });
      }
      throw new Error(`unexpected fetch: ${call.url}`);
    },
    async (calls) => {
      const response = await worker.fetch(
        callbackRequest(callbackUrl(state, { code: "no-refresh" }), cookie),
        baseEnv,
      );
      const html = await response.text();
      assert.equal(response.status, 502);
      assertSecureHtmlResponse(response, html);
      const { payload } = extractPage(html);
      assert.equal(payload.ok, false);
      assert.equal(payload.code, "no_refresh_token");
      assert.equal(payload.nonce, NONCE);
      assert.equal(payload.message, "Google 未返回长期授权，请回到游戏重试，并在授权页允许离线访问。");
      assert.equal("link" in payload, false);
      assert.equal("account" in payload, false);
      assert.ok(!html.includes(ACCESS_TOKEN));
      assert.ok(!html.includes("fdsk1."));
      assertNoPlaintextSecrets(html);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, TOKEN_URL);
    },
  );
});

test("回调校验：缺失/错误 Cookie、缺失/篡改 state 一律拒绝且不回传消息", async () => {
  await withMockFetch(
    () => {
      throw new Error("invalid callback must not call fetch");
    },
    async (calls) => {
      const assertRejectedPage = async (response, expectedCode = null) => {
        const html = await response.text();
        assert.equal(response.status, 400);
        assertSecureHtmlResponse(response, html);
        const { payload, returnOrigin } = extractPage(html);
        assert.equal(payload, null);
        assert.equal(returnOrigin, null);
        assert.ok(!html.includes(NONCE));
        assert.ok(!html.includes(GAME_ORIGIN));
        assert.ok(!html.includes("fdsk1."));
        if (expectedCode) assert.ok(html.includes(expectedCode));
        const cleared = parseSetCookie(response);
        assert.equal(cleared.name, "__Host-fds_oauth_state");
        assert.equal(cleared.value, "");
        assert.equal(cleared.attrs.get("max-age"), "0");
      };

      const flow = await beginFlow();
      // 1) 缺少 Cookie
      await assertRejectedPage(
        await worker.fetch(
          callbackRequest(callbackUrl(flow.state, { code: "missing-cookie" })),
          baseEnv,
        ),
        "csrf_mismatch",
      );

      // 2) Cookie 值不匹配 state 中的 csrfHash
      const wrongCookie = { name: flow.cookie.name, value: "A".repeat(43) };
      await assertRejectedPage(
        await worker.fetch(
          callbackRequest(callbackUrl(flow.state, { code: "wrong-cookie" }), wrongCookie),
          baseEnv,
        ),
        "csrf_mismatch",
      );

      // 3) 篡改 state 签名
      const tamperedSignature = flipChar(flow.state, flow.state.length - 1);
      await assertRejectedPage(
        await worker.fetch(
          callbackRequest(callbackUrl(tamperedSignature, { code: "bad-signature" }), flow.cookie),
          baseEnv,
        ),
        "state_invalid",
      );

      // 4) 篡改 state payload（保留原签名）
      const [encoded, signature] = flow.state.split(".");
      const tamperedEncoded = flipChar(encoded, Math.floor(encoded.length / 2));
      await assertRejectedPage(
        await worker.fetch(
          callbackRequest(callbackUrl(`${tamperedEncoded}.${signature}`, { code: "bad-payload" }), flow.cookie),
          baseEnv,
        ),
        "state_invalid",
      );

      // 5) 缺少 state 参数
      await assertRejectedPage(
        await worker.fetch(
          callbackRequest(callbackUrl(undefined, { code: "missing-state" }), flow.cookie),
          baseEnv,
        ),
        "state_invalid",
      );

      // 6) 格式非法的 state / Cookie 均不影响安全性
      await assertRejectedPage(
        await worker.fetch(
          callbackRequest(callbackUrl("only-one-part", { code: "garbage" }), flow.cookie),
          baseEnv,
        ),
        "state_invalid",
      );

      // 7) 即使带着 error=access_denied，没有有效 state/CSRF 也不能向任意 opener 发送消息
      await assertRejectedPage(
        await worker.fetch(
          callbackRequest(callbackUrl(undefined, { error: "access_denied" }), flow.cookie),
          baseEnv,
        ),
      );

      assert.equal(calls.length, 0);
    },
  );
});

test("回调 Cookie 回放：首次回调清除 Cookie，重复使用 state 时因缺少 Cookie 被拒绝", async () => {
  const { state, cookie } = await beginFlow();
  await withMockFetch(callbackGoogleHandler, async (calls) => {
    const first = await worker.fetch(
      callbackRequest(callbackUrl(state, { code: "one-time-code" }), cookie),
      baseEnv,
    );
    assert.equal(first.status, 200);
    const firstHtml = await first.text();
    assert.equal(extractPage(firstHtml).payload.ok, true);
    const cleared = parseSetCookie(first);
    assert.equal(cleared.name, cookie.name);
    assert.equal(cleared.attrs.get("max-age"), "0");
    assert.equal(calls.length, 2);

    // 浏览器 Cookie jar：收到 Max-Age=0 后删除对应 Cookie。
    const jar = cleared.attrs.get("max-age") === "0" ? null : cleared;
    const replay = await worker.fetch(
      callbackRequest(callbackUrl(state, { code: "one-time-code" }), jar),
      baseEnv,
    );
    const replayHtml = await replay.text();
    assert.equal(replay.status, 400);
    assertSecureHtmlResponse(replay, replayHtml);
    assert.equal(extractPage(replayHtml).payload, null);
    assert.ok(replayHtml.includes("csrf_mismatch"));
    assert.equal(calls.length, 2, "replayed callback must not trigger another token exchange");
  });
});

test("回调过期 state（600 秒 TTL）被拒绝，不换码、不发送消息", async () => {
  const current = nowSeconds();
  const csrfSecret = "csrf-secret-created-for-expired-state";
  const { state, payload } = await createOAuthState({
    origin: GAME_ORIGIN,
    nonce: NONCE,
    csrfSecret,
    sessionSecret: SESSION_SECRET,
    now: current - 601,
  });
  assert.equal(payload.exp, current - 1);
  const expiredCookie = { name: "__Host-fds_oauth_state", value: csrfSecret };

  await withMockFetch(
    () => {
      throw new Error("expired state must not call fetch");
    },
    async (calls) => {
      const response = await worker.fetch(
        callbackRequest(callbackUrl(state, { code: "expired-code" }), expiredCookie),
        baseEnv,
      );
      const html = await response.text();
      assert.equal(response.status, 400);
      assertSecureHtmlResponse(response, html);
      assert.equal(extractPage(html).payload, null);
      assert.equal(extractPage(html).returnOrigin, null);
      assert.ok(html.includes("state_expired"));
      assert.ok(html.includes("授权请求已过期"));
      assert.ok(!html.includes(NONCE));
      assert.ok(!html.includes(GAME_ORIGIN));
      assert.ok(!html.includes("fdsk1."));
      assert.equal(parseSetCookie(response).attrs.get("max-age"), "0");
      assert.equal(calls.length, 0);
    },
  );
});

test("signState/verifyState 纯函数：测试可控制 exp，签名与内容绑定", async () => {
  const now = 2_000_000_000;
  const csrfSecret = "fixed-csrf-secret";
  const { state } = await createOAuthState({
    origin: GAME_ORIGIN,
    nonce: NONCE,
    csrfSecret,
    sessionSecret: SESSION_SECRET,
    now,
  });
  // exp 为严格上界：到期时刻本身即失效（与 JWT exp 语义一致）。
  const valid = await verifyState(state, SESSION_SECRET, now + 599);
  assert.equal(valid.valid, true);
  assert.equal(valid.payload.exp, now + 600);
  const atBoundary = await verifyState(state, SESSION_SECRET, now + 600);
  assert.equal(atBoundary.valid, false);
  assert.equal(atBoundary.reason, "expired");

  // 用导出签名函数重新签发一个已过期载荷，验证时间边界而不是等待。
  const expiredPayload = { ...valid.payload, exp: now - 1 };
  const expiredState = await signState(expiredPayload, SESSION_SECRET);
  assert.deepEqual(await verifyState(expiredState, SESSION_SECRET, now), { valid: false, reason: "expired" });
  assert.equal((await verifyState(`${expiredState}x`, SESSION_SECRET, now)).valid, false);
  assert.equal((await verifyState(state, SESSION_SECRET, now)).valid, true);
  assert.equal(timingSafeEqualStrings("same-value", "same-value"), true);
  assert.equal(timingSafeEqualStrings("same-value", "same-valuE"), false);
  assert.equal(timingSafeEqualStrings("short", "longer"), false);
});

test("POST /v1/token：用解密出的 refresh token 换短时令牌，表单与 CORS 正确", async () => {
  const link = await makeLink();
  assert.match(link, /^fdsk1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(!link.includes(REFRESH_TOKEN));

  await withMockFetch(
    (call) => {
      if (call.url === TOKEN_URL) {
        return jsonResponse({
          access_token: ACCESS_TOKEN,
          expires_in: 3599,
          token_type: "Bearer",
          scope: SCOPE,
        });
      }
      throw new Error(`unexpected fetch: ${call.url}`);
    },
    async (calls) => {
      const response = await worker.fetch(apiRequest("/v1/token", { bearer: link }), baseEnv);
      const text = await response.text();
      assert.equal(response.status, 200);
      assertApiJson(response, { origin: GAME_ORIGIN });
      assert.equal(
        response.headers.get("access-control-allow-methods"),
        "POST, OPTIONS",
      );
      assert.equal(response.headers.get("access-control-allow-headers"), "Authorization, Content-Type, X-Fantasy-UID");
      assert.equal(response.headers.get("access-control-max-age"), "600");
      assert.deepEqual(JSON.parse(text), {
        accessToken: ACCESS_TOKEN,
        expiresIn: 3599,
        tokenType: "Bearer",
        scope: SCOPE,
      });
      assert.ok(!text.includes(CLIENT_SECRET));
      assert.ok(!text.includes(REFRESH_TOKEN));
      assert.ok(!text.includes(SESSION_SECRET));
      assert.equal(calls.length, 1);
      const call = calls[0];
      assert.equal(call.url, TOKEN_URL);
      assert.equal(call.method, "POST");
      assert.equal(call.headers.get("content-type"), "application/x-www-form-urlencoded");
      assert.deepEqual(Object.fromEntries(call.params.entries()), {
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        refresh_token: REFRESH_TOKEN,
        grant_type: "refresh_token",
      });
      assert.equal(call.params.has("code"), false);
    },
  );
});

test("POST /v1/token：invalid_grant -> 401 reauth；缺失 bearer、坏链接、篡改和换密钥 -> 401", async () => {
  const link = await makeLink();
  const providerDescription = `TOKEN_PROVIDER_BODY ${REFRESH_TOKEN} ${CLIENT_SECRET}`;

  await withMockFetch(
    (call) => {
      assert.equal(call.url, TOKEN_URL);
      return jsonResponse({ error: "invalid_grant", error_description: providerDescription }, 400);
    },
    async (calls) => {
      const response = await worker.fetch(apiRequest("/v1/token", { bearer: link }), baseEnv);
      const text = await response.text();
      assert.equal(response.status, 401);
      assertApiJson(response, { origin: GAME_ORIGIN });
      assert.deepEqual(JSON.parse(text), {
        error: "reauth",
        message: "Google 授权已失效，请重新连接。",
      });
      assert.ok(!text.includes(providerDescription));
      assertNoPlaintextSecrets(text);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, "POST");
      assert.equal(calls[0].params.get("refresh_token"), REFRESH_TOKEN);
    },
  );

  await withMockFetch(
    () => {
      throw new Error("invalid credentials must not call fetch");
    },
    async (calls) => {
      const missing = await worker.fetch(apiRequest("/v1/token", { origin: GAME_ORIGIN }), baseEnv);
      assert.equal(missing.status, 401);
      assertApiJson(missing, { origin: GAME_ORIGIN });
      assert.deepEqual(await missing.json(), { error: "unauthorized", message: "缺少或无效的访问凭证。" });

      const wrongSchemeHeaders = { Authorization: "Basic Zm9vOmJhcg==" };
      const wrongScheme = await worker.fetch(
        apiRequest("/v1/token", { headers: wrongSchemeHeaders }),
        baseEnv,
      );
      assert.equal(wrongScheme.status, 401);
      assert.equal((await wrongScheme.json()).error, "unauthorized");

      const tampered = await worker.fetch(apiRequest("/v1/token", { bearer: tamperLink(link) }), baseEnv);
      assert.equal(tampered.status, 401);
      assertApiJson(tampered, { origin: GAME_ORIGIN });
      assert.deepEqual(await tampered.json(), { error: "reauth", message: "Google 授权已失效，请重新连接。" });

      for (const malformed of ["not-a-link", "fdsk1.", "fdsk1.a.b", "fdsk2.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA", "fdsk1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA"]) {
        const response = await worker.fetch(apiRequest("/v1/token", { bearer: malformed }), baseEnv);
        assert.equal(response.status, 401, malformed);
        assert.equal((await response.json()).error, "reauth", malformed);
      }

      const rotatedEnv = { ...baseEnv, SESSION_SECRET: "rotated-session-secret-for-test" };
      const rotated = await worker.fetch(apiRequest("/v1/token", { bearer: link }), rotatedEnv);
      assert.equal(rotated.status, 401);
      assert.equal((await rotated.json()).error, "reauth");

      // 非法 Origin 不获得 ACAO；这里用缺失 bearer 验证连错误响应也不会回显未批准来源。
      const badOrigin = await worker.fetch(
        apiRequest("/v1/token", { origin: "http://evil.example" }),
        baseEnv,
      );
      assert.equal(badOrigin.status, 401);
      assertCorsHeaders(badOrigin, null);
      assert.equal((await badOrigin.json()).error, "unauthorized");

      assert.equal(calls.length, 0);
    },
  );
});

test("POST /v1/token：refresh 上游 5xx、非 invalid_grant 错误、网络异常或坏响应 -> 502 upstream", async () => {
  const link = await makeLink();
  const leakMarker = "UPSTREAM_BODY_SECRET_MARKER";
  const scenarios = [
    {
      name: "503 with provider body",
      handler: () =>
        jsonResponse(
          { error: "backend", error_description: `${leakMarker} ${REFRESH_TOKEN} ${CLIENT_SECRET}` },
          503,
        ),
    },
    {
      name: "400 invalid_client",
      handler: () =>
        jsonResponse(
          { error: "invalid_client", error_description: `${leakMarker} ${CLIENT_SECRET}` },
          400,
        ),
    },
    {
      name: "network failure",
      handler: () => {
        throw new TypeError(`network failed: ${leakMarker} ${REFRESH_TOKEN}`);
      },
    },
    {
      name: "200 without access_token",
      handler: () => jsonResponse({ expires_in: 3600, scope: SCOPE, debug: `${leakMarker} ${ACCESS_TOKEN}` }),
    },
    {
      name: "200 with invalid expires_in",
      handler: () => jsonResponse({ access_token: ACCESS_TOKEN, expires_in: "NaN", scope: SCOPE }),
    },
    {
      name: "200 with non-JSON body",
      handler: () => new Response(`not-json ${leakMarker} ${ACCESS_TOKEN}`, { status: 200 }),
    },
  ];

  for (const scenario of scenarios) {
    await withMockFetch(scenario.handler, async (calls) => {
      const response = await worker.fetch(apiRequest("/v1/token", { bearer: link }), baseEnv);
      const text = await response.text();
      assert.equal(response.status, 502, scenario.name);
      assertApiJson(response, { origin: GAME_ORIGIN });
      assert.deepEqual(JSON.parse(text), {
        error: "upstream",
        message: "Google 服务暂时不可用，请稍后重试。",
      });
      assert.ok(!text.includes(leakMarker), scenario.name);
      assertNoPlaintextSecrets(text);
      assert.equal(text.includes(ACCESS_TOKEN), false, scenario.name);
      assert.equal(calls.length, 1, scenario.name);
    });
  }
});

test("POST /v1/disconnect：表单撤销解密出的 refresh token；已失效视为成功", async () => {
  const link = await makeLink();

  await withMockFetch(
    (call) => {
      assert.equal(call.url, REVOKE_URL);
      return jsonResponse({});
    },
    async (calls) => {
      const response = await worker.fetch(apiRequest("/v1/disconnect", { bearer: link }), baseEnv);
      const text = await response.text();
      assert.equal(response.status, 200);
      assertApiJson(response, { origin: GAME_ORIGIN });
      assert.deepEqual(JSON.parse(text), { ok: true });
      assertNoPlaintextSecrets(text);
      assert.equal(calls.length, 1);
      const call = calls[0];
      assert.equal(call.url, REVOKE_URL);
      assert.equal(call.method, "POST");
      assert.equal(call.headers.get("content-type"), "application/x-www-form-urlencoded");
      assert.equal(call.headers.get("authorization"), null);
      assert.deepEqual(Object.fromEntries(call.params.entries()), { token: REFRESH_TOKEN });
    },
  );

  await withMockFetch(
    () => jsonResponse({ error: "invalid_token", error_description: "Token expired or revoked" }, 400),
    async (calls) => {
      const response = await worker.fetch(apiRequest("/v1/disconnect", { bearer: link }), baseEnv);
      assert.equal(response.status, 200);
      assertApiJson(response, { origin: GAME_ORIGIN });
      assert.deepEqual(await response.json(), { ok: true });
      assert.equal(calls.length, 1);
    },
  );

  await withMockFetch(
    () => jsonResponse({ error: "invalid_grant", error_description: "not anymore" }, 400),
    async (calls) => {
      const response = await worker.fetch(apiRequest("/v1/disconnect", { bearer: link }), baseEnv);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true });
      assert.equal(calls.length, 1);
    },
  );
});

test("POST /v1/disconnect：坏 bearer -> 401；上游 5xx/网络/其他 4xx -> 502 且不泄露正文", async () => {
  const link = await makeLink();
  const leakMarker = "REVOKE_PROVIDER_BODY_MARKER";

  await withMockFetch(
    () => {
      throw new Error("bad bearer must not call fetch");
    },
    async (calls) => {
      const missing = await worker.fetch(apiRequest("/v1/disconnect", { origin: GAME_ORIGIN }), baseEnv);
      assert.equal(missing.status, 401);
      assert.deepEqual(await missing.json(), { error: "unauthorized", message: "缺少或无效的访问凭证。" });

      const bad = await worker.fetch(apiRequest("/v1/disconnect", { bearer: tamperLink(link) }), baseEnv);
      assert.equal(bad.status, 401);
      assertApiJson(bad, { origin: GAME_ORIGIN });
      assert.deepEqual(await bad.json(), { error: "reauth", message: "Google 授权已失效，请重新连接。" });
      assert.equal(calls.length, 0);
    },
  );

  const scenarios = [
    {
      name: "500",
      handler: () =>
        jsonResponse(
          { error: "backendError", error_description: `${leakMarker} ${REFRESH_TOKEN} ${CLIENT_SECRET}` },
          500,
        ),
    },
    {
      name: "400 other error",
      handler: () => jsonResponse({ error: "invalid_request", error_description: `${leakMarker} ${REFRESH_TOKEN}` }, 400),
    },
    {
      name: "network",
      handler: () => {
        throw new TypeError(`network failed: ${leakMarker} ${REFRESH_TOKEN}`);
      },
    },
    {
      name: "429",
      handler: () => new Response(`rate limited ${leakMarker}`, { status: 429 }),
    },
  ];
  for (const scenario of scenarios) {
    await withMockFetch(scenario.handler, async (calls) => {
      const response = await worker.fetch(apiRequest("/v1/disconnect", { bearer: link }), baseEnv);
      const text = await response.text();
      assert.equal(response.status, 502, scenario.name);
      assertApiJson(response, { origin: GAME_ORIGIN });
      assert.deepEqual(JSON.parse(text), {
        error: "upstream",
        message: "Google 服务暂时不可用，请稍后重试。",
      });
      assert.ok(!text.includes(leakMarker), scenario.name);
      assertNoPlaintextSecrets(text);
      assert.equal(calls.length, 1, scenario.name);
    });
  }
});

test("CORS：OPTIONS 204 预检、允许/拒绝 Origin、无 Allow-Credentials、不匹配时不回显", async () => {
  for (const path of ["/v1/token", "/v1/disconnect"]) {
    await withMockFetch(
      () => {
        throw new Error("preflight must not call fetch");
      },
      async (calls) => {
        const preflight = await worker.fetch(
          apiRequest(path, {
            method: "OPTIONS",
            origin: GAME_ORIGIN,
            headers: {
              "Access-Control-Request-Method": "POST",
              "Access-Control-Request-Headers": "authorization,content-type",
            },
          }),
          baseEnv,
        );
        assert.equal(preflight.status, 204, path);
        assert.equal(await preflight.text(), "");
        assert.equal(preflight.headers.get("cache-control"), "no-store");
        assertCorsHeaders(preflight, GAME_ORIGIN);
        assert.equal(preflight.headers.get("access-control-allow-methods"), "POST, OPTIONS");
        assert.equal(preflight.headers.get("access-control-allow-headers"), "Authorization, Content-Type, X-Fantasy-UID");
        assert.equal(preflight.headers.get("access-control-max-age"), "600");

        const noOrigin = await worker.fetch(apiRequest(path, { method: "OPTIONS", origin: null }), baseEnv);
        assert.equal(noOrigin.status, 204);
        assertCorsHeaders(noOrigin, null);

        const invalidOrigin = await worker.fetch(
          apiRequest(path, { method: "OPTIONS", origin: "http://evil.example" }),
          baseEnv,
        );
        assert.equal(invalidOrigin.status, 204);
        assertCorsHeaders(invalidOrigin, null);
        assert.equal(invalidOrigin.headers.get("access-control-allow-methods"), null);
        assert.equal(calls.length, 0);
      },
    );
  }

  await withMockFetch(
    () => {
      throw new Error("missing bearer must not call fetch");
    },
    async (calls) => {
      // 本机 HTTP 来源也被允许并原样回显。
      const localOrigin = "http://localhost:5173";
      const local = await worker.fetch(apiRequest("/v1/token", { origin: localOrigin }), baseEnv);
      assert.equal(local.status, 401);
      assertApiJson(local, { origin: localOrigin });

      const lanOrigin = "http://192.168.1.20:8000";
      const lan = await worker.fetch(apiRequest("/v1/disconnect", { origin: lanOrigin }), baseEnv);
      assert.equal(lan.status, 401);
      assertApiJson(lan, { origin: lanOrigin });

      // 未批准的明文 HTTP 公网来源：无 ACAO，不能带凭据。
      for (const blocked of ["http://game.example", "https://evil.example/", "null", "http://172.15.0.1"]) {
        const response = await worker.fetch(apiRequest("/v1/token", { origin: blocked }), baseEnv);
        assert.equal(response.status, 401, blocked);
        assertApiJson(response, { origin: null });
        assert.equal(response.headers.get("access-control-allow-origin"), null);
      }

      // 无 Origin 的服务器到服务器请求仍可正常工作，只是不返回 ACAO。
      const noOrigin = await worker.fetch(apiRequest("/v1/token", { origin: null }), baseEnv);
      assert.equal(noOrigin.status, 401);
      assertApiJson(noOrigin, { origin: null });
      assert.equal(calls.length, 0);
    },
  );
});

test("受保护路由与方法守卫：非 POST/OPTIONS 返回 405，保留合法 CORS 且不执行业务", async () => {
  const link = await makeLink();
  await withMockFetch(
    () => {
      throw new Error("method guard must run before fetch");
    },
    async (calls) => {
      for (const [path, method] of [
        ["/v1/token", "GET"],
        ["/v1/token", "PUT"],
        ["/v1/disconnect", "GET"],
        ["/v1/disconnect", "DELETE"],
      ]) {
        const response = await worker.fetch(apiRequest(path, { method, bearer: link }), baseEnv);
        assert.equal(response.status, 405, `${method} ${path}`);
        assert.equal(response.headers.get("allow"), "POST, OPTIONS");
        assertApiJson(response, { origin: GAME_ORIGIN });
        assert.deepEqual(await response.json(), {
          error: "method_not_allowed",
          message: "仅支持 POST 请求。",
        });
      }

      const postStart = await worker.fetch(new Request(startUrl().toString(), { method: "POST" }), baseEnv);
      assert.equal(postStart.status, 405);
      assert.equal(postStart.headers.get("allow"), "GET");
      assert.equal(postStart.headers.get("location"), null);
      assert.equal(postStart.headers.get("set-cookie"), null);
      assert.equal(postStart.headers.get("cache-control"), "no-store");
      assert.equal((await postStart.json()).error, "method_not_allowed");

      const postCallback = await worker.fetch(
        new Request(callbackUrl("irrelevant", { code: "irrelevant" }).toString(), { method: "POST" }),
        baseEnv,
      );
      assert.equal(postCallback.status, 405);
      assert.equal(postCallback.headers.get("allow"), "GET");

      const unknown = await worker.fetch(new Request(`${WORKER_ORIGIN}/v1/unknown`), baseEnv);
      assert.equal(unknown.status, 404);
      assert.equal(unknown.headers.get("cache-control"), "no-store");
      assert.equal((await unknown.json()).error, "not_found");
      assert.equal(calls.length, 0);
    },
  );
});

test("加密链接：随机 IV、可逆、密文不含明文刷新令牌；篡改/换密钥/换版本均失败", async () => {
  const first = await makeLink();
  const second = await makeLink();
  assert.match(first, /^fdsk1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$/);
  assert.notEqual(first, second, "AES-GCM 每次应使用随机 IV");
  assert.equal(first.includes(REFRESH_TOKEN), false);
  assert.equal(first.includes(CLIENT_SECRET), false);
  assert.equal(first.includes(EMAIL), false);
  assert.equal(first.includes(PLAYER), false);

  const opened = await unsealLink(first, SESSION_SECRET);
  assert.equal(opened.rt, REFRESH_TOKEN);
  assert.equal(opened.email, EMAIL);
  assert.equal(opened.displayName, PLAYER);
  assert.equal(opened.v, 1);
  assert.equal(typeof opened.iat, "number");

  assert.equal(await unsealLink(tamperLink(first), SESSION_SECRET), null);
  assert.equal(await unsealLink(first, `${SESSION_SECRET}-rotated`), null);
  assert.equal(await unsealLink(first.replace(/^fdsk1\./, "fdsk2."), SESSION_SECRET), null);
  assert.equal(await unsealLink(first.replace(/^fdsk1\./, "fdsk1.."), SESSION_SECRET), null);
  assert.equal(await unsealLink(first.replace(/^fdsk1\./, "fdsk1.AAAA."), SESSION_SECRET), null);
  assert.equal(await unsealLink("", SESSION_SECRET), null);
  assert.equal(await unsealLink(null, SESSION_SECRET), null);
  assert.equal(await unsealLink(first, ""), null);

  // 篡改一个明显影响解码字节的密文字符，而不是仅改到 Base64 填充位。
  const parts = first.split(".");
  const middle = Math.floor(parts[2].length / 2);
  const changed = flipChar(parts[2], middle);
  assert.notEqual(changed, parts[2]);
  assert.equal(await unsealLink(`fdsk1.${parts[1]}.${changed}`, SESSION_SECRET), null);
});

test("可选 Google 端点覆盖变量仅用于测试：授权、换码、about、刷新与撤销都走覆盖地址", async () => {
  const overrideEnv = {
    ...baseEnv,
    GOOGLE_AUTH_URL: "https://auth.mock.test/authorize?existing=1",
    GOOGLE_TOKEN_URL: "https://token.mock.test/exchange",
    GOOGLE_REVOKE_URL: "https://revoke.mock.test/revoke",
    GOOGLE_ABOUT_URL: "https://about.mock.test/about",
  };
  const start = await beginFlow({ env: overrideEnv });
  assert.equal(start.location.origin + start.location.pathname, "https://auth.mock.test/authorize");
  assert.equal(start.location.searchParams.get("existing"), "1");
  assert.equal(start.location.searchParams.get("redirect_uri"), `${WORKER_ORIGIN}/auth/callback`);

  await withMockFetch(
    (call) => {
      if (call.url === "https://token.mock.test/exchange" && call.method === "POST") {
        if (call.params?.get("grant_type") === "authorization_code") return jsonResponse(tokenSuccessBody());
        if (call.params?.get("grant_type") === "refresh_token") {
          return jsonResponse({ access_token: ACCESS_TOKEN, expires_in: 1800, scope: SCOPE });
        }
        return jsonResponse({ error: "unsupported_grant_type" }, 400);
      }
      if (call.url === "https://about.mock.test/about" && call.method === "GET") {
        return jsonResponse(aboutSuccessBody());
      }
      if (call.url === "https://revoke.mock.test/revoke" && call.method === "POST") return jsonResponse({});
      throw new Error(`unexpected override call: ${call.method} ${call.url}`);
    },
    async (calls) => {
      const callback = await worker.fetch(
        callbackRequest(callbackUrl(start.state, { code: "override-code" }), start.cookie),
        overrideEnv,
      );
      const html = await callback.text();
      assert.equal(callback.status, 200);
      const { payload } = extractPage(html);
      assert.equal(payload.ok, true);
      assert.ok(payload.link);

      const token = await worker.fetch(apiRequest("/v1/token", { bearer: payload.link }), overrideEnv);
      assert.equal(token.status, 200);
      assert.deepEqual(await token.json(), {
        accessToken: ACCESS_TOKEN,
        expiresIn: 1800,
        tokenType: "Bearer",
        scope: SCOPE,
      });

      const disconnect = await worker.fetch(apiRequest("/v1/disconnect", { bearer: payload.link }), overrideEnv);
      assert.equal(disconnect.status, 200);
      assert.deepEqual(await disconnect.json(), { ok: true });

      assert.equal(calls.length, 4);
      assert.deepEqual(
        calls.map((call) => `${call.method} ${call.url}`),
        [
          "POST https://token.mock.test/exchange",
          "GET https://about.mock.test/about",
          "POST https://token.mock.test/exchange",
          "POST https://revoke.mock.test/revoke",
        ],
      );
    },
  );
});

test("敏感值不进入错误响应或 console：换码失败、about 失败、刷新失败、撤销失败全链路检查", async () => {
  const leakMarker = "PROVIDER_LEAK_MARKER_9f2a7c";
  const logs = [];
  const originalConsole = {};
  const consoleMethods = ["log", "info", "warn", "error", "debug"];

  let exchangeFails = true;
  let refreshFailsAsInvalidGrant = true;
  const handler = (call) => {
    if (call.url === TOKEN_URL) {
      if (call.params?.get("grant_type") === "authorization_code") {
        if (exchangeFails) {
          return jsonResponse(
            { error: "invalid_grant", error_description: `${leakMarker} ${CLIENT_SECRET} ${REFRESH_TOKEN}` },
            400,
          );
        }
        return jsonResponse(tokenSuccessBody());
      }
      if (call.params?.get("grant_type") === "refresh_token") {
        if (refreshFailsAsInvalidGrant) {
          return jsonResponse({ error: "invalid_grant", error_description: `${leakMarker} ${REFRESH_TOKEN}` }, 400);
        }
        return jsonResponse(
          { error: "backendError", error_description: `${leakMarker} ${ACCESS_TOKEN} ${REFRESH_TOKEN}` },
          503,
        );
      }
      throw new Error("unknown token grant in test");
    }
    if (call.url === ABOUT_URL) {
      return jsonResponse({ error: "backendError", error_description: `${leakMarker} ${ACCESS_TOKEN} ${CLIENT_SECRET}` }, 500);
    }
    if (call.url === REVOKE_URL) {
      return jsonResponse({ error: "backendError", error_description: `${leakMarker} ${REFRESH_TOKEN} ${CLIENT_SECRET}` }, 500);
    }
    throw new Error(`unexpected call in log test: ${call.url}`);
  };

  for (const method of consoleMethods) {
    originalConsole[method] = console[method];
    console[method] = (...args) => {
      logs.push(args.map((value) => String(value)).join(" "));
    };
  }

  try {
    await withMockFetch(handler, async () => {
      // 1) 换码失败页
      const first = await beginFlow();
      const failedCallback = await worker.fetch(
        callbackRequest(callbackUrl(first.state, { code: "log-exchange-fail" }), first.cookie),
        baseEnv,
      );
      assert.equal(failedCallback.status, 502);
      const failedHtml = await failedCallback.text();
      assertSecureHtmlResponse(failedCallback, failedHtml);
      assert.ok(!failedHtml.includes(leakMarker));
      assertNoPlaintextSecrets(failedHtml);

      // 2) about 失败的正常页面（链接按设计包含密文，但不应包含任何明文字段）
      exchangeFails = false;
      const second = await beginFlow();
      const aboutFailed = await worker.fetch(
        callbackRequest(callbackUrl(second.state, { code: "log-exchange-ok" }), second.cookie),
        baseEnv,
      );
      assert.equal(aboutFailed.status, 200);
      const aboutHtml = await aboutFailed.text();
      assertSecureHtmlResponse(aboutFailed, aboutHtml);
      assert.ok(!aboutHtml.includes(leakMarker));
      assertNoPlaintextSecrets(aboutHtml);
      const link = extractPage(aboutHtml).payload.link;
      assert.ok(link);

      // 3) 刷新 invalid_grant -> 401，且响应不含 provider 描述
      const invalidGrant = await worker.fetch(apiRequest("/v1/token", { bearer: link }), baseEnv);
      assert.equal(invalidGrant.status, 401);
      const invalidGrantText = await invalidGrant.text();
      assert.ok(!invalidGrantText.includes(leakMarker));
      assertNoPlaintextSecrets(invalidGrantText);

      // 4) 刷新上游 503 -> 502，且响应不含 access/refresh token 或密钥
      refreshFailsAsInvalidGrant = false;
      const refreshUpstream = await worker.fetch(apiRequest("/v1/token", { bearer: link }), baseEnv);
      assert.equal(refreshUpstream.status, 502);
      const refreshUpstreamText = await refreshUpstream.text();
      assert.ok(!refreshUpstreamText.includes(leakMarker));
      assertNoPlaintextSecrets(refreshUpstreamText);

      // 5) 撤销上游 500 -> 502，且响应不含 provider 正文
      const revokeUpstream = await worker.fetch(apiRequest("/v1/disconnect", { bearer: link }), baseEnv);
      assert.equal(revokeUpstream.status, 502);
      const revokeUpstreamText = await revokeUpstream.text();
      assert.ok(!revokeUpstreamText.includes(leakMarker));
      assertNoPlaintextSecrets(revokeUpstreamText);
    });
  } finally {
    for (const method of consoleMethods) console[method] = originalConsole[method];
  }

  assert.deepEqual(logs, [], "Worker must not write provider bodies, tokens or secrets to console");
});

test("公开主页与云同步隐私页：中文无脚本 HTML，安全响应头，无配置依赖，不暴露密钥", async () => {
  for (const [route, marker] of [["/", "Google Drive 云同步中转服务"], ["/privacy", "云同步隐私说明"]]) {
    const response = await worker.fetch(new Request(`${WORKER_ORIGIN}${route}`), {});
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.match(response.headers.get("content-security-policy"), /default-src 'none'.*frame-ancestors 'none'/);
    const html = await response.text();
    assert.ok(html.startsWith("<!doctype html>"));
    assert.ok(html.includes(marker));
    assert.ok(!/<script/i.test(html), "static pages must not use scripts");
    assert.ok(!/<(img|iframe|form|object)/i.test(html));
    assertNoPlaintextSecrets(html);
    assert.ok(!html.includes("<style>\n"));
    for (const method of ["POST", "PUT", "DELETE"]) {
      const denied = await worker.fetch(new Request(`${WORKER_ORIGIN}${route}`, { method }), {});
      assert.equal(denied.status, 405);
      assert.equal(denied.headers.get("allow"), "GET, HEAD");
    }
    const head = await worker.fetch(new Request(`${WORKER_ORIGIN}${route}`, { method: "HEAD" }), {});
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    assert.equal(head.headers.get("content-type"), "text/html; charset=utf-8");
  }
  const denial = await worker.fetch(new Request(`${WORKER_ORIGIN}/privacy/other`), {});
  assert.equal(denial.status, 404);
});
