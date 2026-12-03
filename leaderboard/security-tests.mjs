import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { STATISTICS_URL, MAX_STATISTICS_BYTES, validNickname, validateStatistics,
  parseStatistics, readStatistics, fetchStatistics } from './statistics.mjs';

const player = (nickname = '旅人甲', opens = 3, playSeconds = 7200) =>
  ({ nickname, opens, playSeconds, version: '8.2.2.6exp' });
const snapshot = (players = [player()]) => ({ schemaVersion: 1, frontendVersion: '8.2.2.2exp',
  totals: { installations: players.length, opens: players.reduce((sum, row) => sum + row.opens, 0),
    playSeconds: players.reduce((sum, row) => sum + row.playSeconds, 0) }, players });
const bytes = value => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
function response(value = snapshot(), options = {}) {
  const result = new Response(value instanceof Uint8Array ? value : bytes(value), {
    status: options.status ?? 200,
    headers: { 'Content-Type': options.type ?? 'application/json; charset=utf-8', ...options.headers },
  });
  Object.defineProperty(result, 'url', { value: options.url ?? STATISTICS_URL });
  Object.defineProperty(result, 'redirected', { value: options.redirected ?? false });
  return result;
}
function streamResponse(chunks, headers = {}) {
  const state = { reads: 0, cancelled: false, released: false };
  return { state, ok: true, url: STATISTICS_URL, redirected: false,
    headers: new Headers({ 'Content-Type': 'application/json', ...headers }),
    body: { getReader() { return {
      async read() { const value = chunks[state.reads++]; return value ? { value, done: false } : { done: true }; },
      async cancel() { state.cancelled = true; }, releaseLock() { state.released = true; },
    }; } },
  };
}

test('valid empty/full snapshots preserve public fields and versions', () => {
  for (const data of [snapshot([]), snapshot([player('晨星'), player('旅人乙', 1, 0)])]) {
    assert.deepEqual(validateStatistics(data), data);
    assert.deepEqual(parseStatistics(JSON.stringify(data)), data);
    assert.notEqual(validateStatistics(data).players, data.players);
  }
});

test('exact fields reject extras and omissions at every object level', () => {
  for (const locate of [data => data, data => data.totals, data => data.players[0]]) {
    const original = snapshot();
    for (const key of Object.keys(locate(original))) {
      const data = snapshot(); delete locate(data)[key];
      assert.throws(() => validateStatistics(data), undefined, `missing ${key}`);
    }
    for (const key of ['apiKey', 'installationId', 'writeToken', 'script', '__proto__']) {
      const data = snapshot(); Object.defineProperty(locate(data), key, { value: 'sensitive', enumerable: true });
      assert.throws(() => validateStatistics(data), undefined, `extra ${key}`);
    }
  }
});

test('root, totals, players and records require the expected object/array types', () => {
  for (const value of [null, [], 'text', 1, true]) assert.throws(() => validateStatistics(value));
  for (const value of [null, [], 'text', 1, true]) {
    const data = snapshot(); data.totals = value; assert.throws(() => validateStatistics(data));
  }
  for (const value of [null, {}, 'text', 1]) {
    const data = snapshot(); data.players = value; assert.throws(() => validateStatistics(data));
  }
  for (const value of [null, [], 'text', 1]) {
    const data = snapshot(); data.players[0] = value; assert.throws(() => validateStatistics(data));
  }
  const inherited = snapshot(); inherited.players[0] = Object.create(player());
  assert.throws(() => validateStatistics(inherited));
});

test('duplicate JSON keys are rejected at root, totals and player levels', () => {
  const source = JSON.stringify(snapshot());
  for (const [key, value] of [['schemaVersion', '1'], ['frontendVersion', '"8.2.2.2exp"'],
    ['installations', '1'], ['opens', '3'], ['nickname', '"旅人甲"'], ['version', '"8.2.2.6exp"']]) {
    const repeated = source.replace(`"${key}":`, `"${key}":${value},"${key}":`);
    assert.throws(() => parseStatistics(repeated), /Duplicate/, key);
  }
});

test('numeric bounds, totals consistency and player capacity are enforced', () => {
  for (const key of ['opens', 'playSeconds']) {
    for (const value of [-1, 0.5, '1', null, true, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      const data = snapshot(); data.players[0][key] = value; assert.throws(() => validateStatistics(data));
    }
  }
  for (const mutate of [data => data.players[0].opens = 0, data => data.players[0].opens = 1000000001,
    data => data.players[0].playSeconds = 3155760001, data => data.totals.opens++,
    data => data.totals.playSeconds++, data => data.totals.installations++, data => data.schemaVersion = 2]) {
    const data = snapshot(); mutate(data); assert.throws(() => validateStatistics(data));
  }
  for (const key of ['installations', 'opens', 'playSeconds']) {
    for (const value of [-1, 0.5, '1', null, Infinity, 9007199254740992]) {
      const data = snapshot(); data.totals[key] = value; assert.throws(() => validateStatistics(data));
    }
  }
  const atLimit = snapshot(Array.from({ length: 3000 }, () => player('旅人', 1000000000, 3155760000)));
  assert.deepEqual(validateStatistics(atLimit), atLimit);
  assert.throws(() => validateStatistics(snapshot(Array.from({ length: 3001 }, () => player()))));
});

test('frontend and player versions have the same strict grammar as the service', () => {
  for (const version of ['8.2', 'v8.2.2.6exp', '8.2.2-preview-v2', '8.2stable', '8.2.3.4.5']) {
    const data = snapshot(); data.frontendVersion = data.players[0].version = version;
    assert.doesNotThrow(() => validateStatistics(data));
  }
  for (const version of ['', '8', '8.2\n', '8.2/evil', 'https://bad', null, 8.2, '8.'.repeat(20)]) {
    for (const locate of [data => data, data => data.players[0]]) {
      const data = snapshot(); const target = locate(data);
      target[target === data ? 'frontendVersion' : 'version'] = version;
      assert.throws(() => validateStatistics(data));
    }
  }
});

test('Chinese and multilingual names remain readable; NFKC is screening only', () => {
  for (const name of ['旅人甲', '晨星·月', '小明 旅人', 'Ａｌｉｃｅ', 'Roxy-小洛_7', 'Café', 'かな', '한글', '𠀀'.repeat(24), '中'.repeat(24)]) {
    assert.equal(validNickname(name), true, name);
    assert.equal(validateStatistics(snapshot([player(name)])).players[0].nickname, name);
  }
  for (const name of ['', ' ', '中'.repeat(25), ' 旅人', '旅人 ', '旅人  甲', 'Cafe\u0301']) {
    assert.equal(validNickname(name), false, JSON.stringify(name));
  }
});

test('protocols, credential words and common key prefixes cannot be public nicknames', () => {
  for (const name of ['http', 'https', 'ｈｔｔｐ', 'h t-t_p', 'www', 'javascript', 'api key', 'ＡＰＩ＿ＫＥＹ',
    'apiToken', 'accessToken', 'refreshToken', 'privateKey', 'clientSecret', 'secret', 'password', 'passwd',
    'authorization', 'bearer', 'credential', '我的密钥', '令牌', '密码', '授权',
    'sk-1234', 'pk_abcd', 'rk-1234', 'ghp_abcd', 'gho_abcd', 'ghu_abcd', 'ghs_abcd', 'ghr_abcd',
    'github_pat_abcd', 'xoxb-abcd', 'xoxp_abcd', 'xoxa_abcd', 'xoxr_abcd', 'xoxs_abcd',
    'AIza12345678', 'AKIA12345678', 'ASIA12345678', 'ｓｋ－ａｂｃｄ']) {
    assert.equal(validNickname(name), false, name);
    assert.throws(() => validateStatistics(snapshot([player(name)])), undefined, name);
  }
});

test('long hex/ASCII, Unicode numeric-only names, controls and format characters are rejected', () => {
  for (const name of ['abcdef123456', 'ABCD-1234-ABCD', 'abcdefghijklmnop', '１２３４５６', '١٢٣٤٥٦',
    'ⅰⅱⅲⅳⅴⅵ', '一\n二', '一\t二', '一\0二', '一\u007f二', '一\u0085二', '一\u200b二', '一\u202e二', '一\u2066二',
    '<script>', 'https://evil', 'a@example', 'a.b', 'a:b', '\ud800']) {
    assert.equal(validNickname(name), false, JSON.stringify(name));
  }
});

test('fetch always uses only the fixed source with GET, no credentials/referrer and redirect:error', async () => {
  const previous = globalThis.fetch;
  const signal = new AbortController().signal;
  const calls = [];
  globalThis.fetch = async (...args) => { calls.push(args); return response(); };
  try {
    assert.deepEqual(await fetchStatistics(signal), snapshot());
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], STATISTICS_URL);
    assert.deepEqual(calls[0][1], { method: 'GET', mode: 'cors', cache: 'no-store', credentials: 'omit',
      redirect: 'error', referrerPolicy: 'no-referrer', signal, headers: { Accept: 'application/json' } });
  } finally { globalThis.fetch = previous; }
});

test('failed requests and all actual URL deviations are rejected before reading', async () => {
  for (const options of [{ status: 500 }, { redirected: true }, { url: '' },
    { url: STATISTICS_URL + '?key=secret' }, { url: STATISTICS_URL + '#fragment' },
    { url: STATISTICS_URL + '/' }, { url: STATISTICS_URL.replace('https:', 'http:') },
    { url: STATISTICS_URL.replace('fantasy-stats-service.', 'evil.') },
    { url: STATISTICS_URL.replace('https://', 'https://user:password@') }]) {
    await assert.rejects(readStatistics(response(snapshot(), options)), /Untrusted/);
  }
});

test('only JSON MIME with optional UTF-8 charset is accepted', async () => {
  for (const type of ['application/json', 'application/json; charset=utf-8', 'Application/JSON; Charset="UTF-8"']) {
    assert.deepEqual(await readStatistics(response(snapshot(), { type })), snapshot());
  }
  for (const type of ['', 'text/plain', 'text/html', 'application/javascript', 'text/javascript',
    'application/problem+json', 'application/json; charset=iso-8859-1', 'application/json; charset=utf8',
    'application/json; extra=1', 'application/json; charset=utf-8; charset=ascii']) {
    await assert.rejects(readStatistics(response(snapshot(), { type })), /content type/, type);
  }
});

test('stream byte cap is inclusive and measured independently of Content-Length', async () => {
  const source = bytes(snapshot());
  const exact = new Uint8Array(MAX_STATISTICS_BYTES).fill(32); exact.set(source);
  assert.deepEqual(await readStatistics(response(exact)), snapshot());
  for (const headers of [{}, { 'Content-Length': '1' }]) {
    const result = streamResponse([new Uint8Array(450000).fill(32), new Uint8Array(450000).fill(32),
      new Uint8Array([32]), bytes('never read')], headers);
    await assert.rejects(readStatistics(result), /exceed/);
    assert.equal(result.state.reads, 3);
    assert.equal(result.state.cancelled, true);
    assert.equal(result.state.released, true);
  }
  for (const length of ['900001', '-1', 'Infinity', 'not a number', '1.5']) {
    const result = streamResponse([source], { 'Content-Length': length });
    await assert.rejects(readStatistics(result), /exceed/);
    assert.equal(result.state.reads, 0);
  }
});

test('UTF-8 chunk boundaries work, malformed and truncated UTF-8 fail closed', async () => {
  const source = bytes(snapshot());
  assert.deepEqual(await readStatistics(streamResponse(Array.from(source, byte => new Uint8Array([byte])))), snapshot());
  for (const bad of [new Uint8Array([0xff]), new Uint8Array([0xe4, 0xb8]),
    new Uint8Array([0xc0, 0xaf]), new Uint8Array([0xed, 0xa0, 0x80])]) {
    const result = streamResponse([bad]);
    await assert.rejects(readStatistics(result));
    assert.equal(result.state.cancelled, true);
    assert.equal(result.state.released, true);
  }
  const multibyte = bytes('中'.repeat(300001));
  const result = streamResponse([multibyte]);
  await assert.rejects(readStatistics(result), /exceed/);
});

test('missing streams and JSONP/script/error pages cannot become data or execute', async () => {
  const missing = streamResponse([]); missing.body = null;
  await assert.rejects(readStatistics(missing), /stream/);
  for (const raw of ['', '<script>globalThis.pwned=1</script>', 'globalThis.pwned=1',
    `callback(${JSON.stringify(snapshot())})`, `${JSON.stringify(snapshot())};globalThis.pwned=1`]) {
    await assert.rejects(readStatistics(response(raw)));
  }
  assert.equal(globalThis.pwned, undefined);
});

class Element {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.attributes = {}; this.listeners = {}; this.hidden = false; this.value = ''; }
  set textContent(value) { this.text = String(value); }
  get textContent() { return this.text ?? this.children.map(child => child.textContent).join(''); }
  set innerHTML(_) { throw new Error('Remote HTML sink used'); }
  append(...nodes) { for (const node of nodes) this.children.push(...(node.tagName === '#fragment' ? node.children : [node])); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, listener) { this.listeners[key] = listener; }
}
async function uiFixture(fetchStatistics) {
  const ids = Object.fromEntries(['leaderboard-panel', 'leaderboard-body', 'table-status', 'status-message',
    'retry-button', 'nickname-search', 'nickname-search-form'].map(id => [id, new Element()]));
  const document = { getElementById: id => ids[id], createDocumentFragment: () => new Element('#fragment'),
    createElement(tag) { assert.ok(['tr', 'td', 'span'].includes(tag)); return new Element(tag); } };
  const source = await readFile(new URL('./leaderboard.js', import.meta.url), 'utf8');
  const context = vm.createContext({ document, fetchStatistics, AbortController, Intl, setTimeout, clearTimeout });
  vm.runInContext(source.replace("import { fetchStatistics } from './statistics.mjs';", ''), context);
  await new Promise(resolve => setImmediate(resolve));
  return { ids, context };
}

test('UI renders sorted names as text and preserves search, duration and empty state', async () => {
  const { ids } = await uiFixture(async () => snapshot([player('旅人乙', 1, 0), player('旅人甲', 3, 7200)]));
  const body = ids['leaderboard-body'];
  assert.equal(body.children.length, 2);
  assert.deepEqual(body.children.map(row => row.children[0].textContent), ['旅人甲', '旅人乙']);
  assert.equal(body.children[0].children[1].attributes['aria-label'], '2小时0分0秒');
  assert.equal(ids['leaderboard-panel'].attributes['aria-busy'], 'false');
  ids['nickname-search'].value = '旅人乙'; ids['nickname-search'].listeners.input();
  assert.equal(body.children.length, 1);
  assert.equal(body.children[0].children[0].textContent, '旅人乙');
  ids['nickname-search'].value = '不存在'; ids['nickname-search'].listeners.input();
  assert.equal(body.children.length, 0);
  assert.equal(ids['status-message'].textContent, '没有找到这个昵称。');
});

test('UI rejects hostile records through the actual reader and safely exposes retry', async () => {
  const { ids } = await uiFixture(() => readStatistics(response(snapshot([player('<img onerror=alert(1)>')]))));
  assert.equal(ids['leaderboard-body'].children.length, 0);
  assert.equal(ids['retry-button'].hidden, false);
  assert.equal(ids['status-message'].textContent, '暂时无法读取排行榜，请稍后重试。');
  assert.equal(ids['leaderboard-panel'].attributes['aria-busy'], 'false');
});

test('outdated requests cannot replace a newer UI result', async () => {
  const pending = [];
  const { ids, context } = await uiFixture(signal => new Promise(resolve => pending.push({ signal, resolve })));
  const second = vm.runInContext('load()', context);
  assert.equal(pending[0].signal.aborted, true);
  pending[1].resolve(snapshot([player('新旅人')])); await second;
  pending[0].resolve(snapshot([player('旧旅人')])); await new Promise(resolve => setImmediate(resolve));
  assert.equal(ids['leaderboard-body'].children[0].children[0].textContent, '新旅人');
});

test('static page CSP allows only local executable resources and the exact data endpoint', async () => {
  const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  const directives = Object.fromEntries(policy.split(';').map(part => part.trim().split(/\s+/)).filter(parts => parts[0]).map(([key, ...values]) => [key, values]));
  assert.deepEqual(directives['default-src'], ["'self'"]);
  assert.deepEqual(directives['script-src'], ["'self'"]);
  assert.deepEqual(directives['style-src'], ["'self'"]);
  assert.deepEqual(directives['connect-src'], [STATISTICS_URL]);
  for (const key of ['object-src', 'base-uri', 'form-action']) assert.deepEqual(directives[key], ["'none'"]);
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<script'));
  const scripts = Array.from(html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g));
  assert.equal(scripts.length, 1);
  assert.match(scripts[0][1], /src="\.\/leaderboard\.js"/);
  assert.equal(scripts[0][2], '');
  assert.doesNotMatch(html, /\bon\w+\s*=/i);
});
