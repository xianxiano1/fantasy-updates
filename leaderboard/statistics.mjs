const STATISTICS_URL = 'https://fantasy-stats-service.fantasy-xianxiano1.workers.dev/v1/stats';
const MAX_STATISTICS_BYTES = 900000;
const MAX_PLAYERS = 3000;
const MAX_OPENS = 1000000000;
const MAX_PLAY_SECONDS = 3155760000;
const VERSION = /^v?\d+(?:\.\d+){1,4}(?:-?(?:stable|preview|exp)(?:-v?\d+)?)?(?![\s\S])/;
const ROOT_FIELDS = ['schemaVersion', 'frontendVersion', 'totals', 'players'];
const TOTAL_FIELDS = ['installations', 'opens', 'playSeconds'];
const PLAYER_FIELDS = ['nickname', 'opens', 'playSeconds', 'version'];

function exactFields(value, fields) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).length === fields.length
    && fields.every(key => Object.hasOwn(value, key));
}

function integer(value, minimum, maximum) {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function validVersion(value) {
  return typeof value === 'string' && value.length <= 32 && VERSION.test(value);
}

function validNickname(value) {
  if (typeof value !== 'string' || value.length > 256 || /[\p{Cc}\p{Cf}]/u.test(value)) return false;
  const canonical = value.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (canonical !== value || !/^[\p{L}\p{N}_· -]{1,24}$/u.test(value)) return false;
  // Match the service's screening; compatibility folding never changes the displayed name.
  const folded = value.normalize('NFKC').toLowerCase();
  const compact = folded.replace(/[ _·-]/g, '');
  return !(/^\p{N}{6,}$/u.test(value.replace(/[ _·-]/g, '')) || /^\p{N}{6,}$/u.test(compact)
    || /http|www|javascript|apikey|apitoken|accesstoken|refreshtoken|privatekey|clientsecret|secret|password|passwd|authorization|bearer|credential|密钥|令牌|密码|授权/.test(compact)
    || /(?:(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|xox[baprs])[_-][a-z0-9_-]{4,}|(?:aiza|akia|asia)[a-z0-9]{8,})/.test(folded)
    || /[a-f0-9]{12,}|[a-z0-9]{16,}/.test(compact));
}

function validateStatistics(data) {
  if (!exactFields(data, ROOT_FIELDS) || data.schemaVersion !== 1 || !validVersion(data.frontendVersion)
      || !exactFields(data.totals, TOTAL_FIELDS) || !Array.isArray(data.players) || data.players.length > MAX_PLAYERS) {
    throw new Error('Invalid statistics envelope');
  }
  const { installations, opens, playSeconds } = data.totals;
  if (!integer(installations, 0, MAX_PLAYERS) || installations !== data.players.length
      || !integer(opens, installations, installations * MAX_OPENS)
      || !integer(playSeconds, 0, installations * MAX_PLAY_SECONDS)) {
    throw new Error('Invalid statistics totals');
  }
  let totalOpens = 0;
  let totalPlaySeconds = 0;
  const players = data.players.map(player => {
    if (!exactFields(player, PLAYER_FIELDS) || !validNickname(player.nickname)
        || !integer(player.opens, 1, MAX_OPENS) || !integer(player.playSeconds, 0, MAX_PLAY_SECONDS)
        || !validVersion(player.version)) {
      throw new Error('Invalid public player record');
    }
    totalOpens += player.opens;
    totalPlaySeconds += player.playSeconds;
    return { nickname: player.nickname, opens: player.opens, playSeconds: player.playSeconds, version: player.version };
  });
  if (totalOpens !== opens || totalPlaySeconds !== playSeconds) throw new Error('Inconsistent statistics totals');
  return { schemaVersion: 1, frontendVersion: data.frontendVersion,
    totals: { installations, opens, playSeconds }, players };
}

function parseStatistics(source) {
  const data = validateStatistics(JSON.parse(source));
  // JSON.parse keeps only the final duplicate key. Count fields outside strings as
  // well so repeated keys cannot bypass the exact schema at any object level.
  const structure = source.replace(/"(?:\\.|[^"\\])*"/g, '""');
  if ((structure.match(/:/g) || []).length !== ROOT_FIELDS.length + TOTAL_FIELDS.length + PLAYER_FIELDS.length * data.players.length) {
    throw new Error('Duplicate statistics fields');
  }
  return data;
}

async function readStatistics(response) {
  if (!response.ok || response.redirected || response.url !== STATISTICS_URL) {
    throw new Error('Untrusted statistics response');
  }
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i.test(response.headers.get('Content-Type') || '')) {
    throw new Error('Invalid statistics content type');
  }
  const declaredLength = response.headers.get('Content-Length');
  if (declaredLength !== null && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_STATISTICS_BYTES)) {
    throw new Error('Statistics exceed limit');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing statistics stream');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let length = 0;
  const parts = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_STATISTICS_BYTES) throw new Error('Statistics exceed limit');
      parts.push(decoder.decode(value, { stream: true }));
    }
    parts.push(decoder.decode());
  } catch (error) {
    try { await reader.cancel(); } catch { /* Keep the original validation failure. */ }
    throw error;
  } finally {
    reader.releaseLock();
  }
  return parseStatistics(parts.join(''));
}

async function fetchStatistics(signal) {
  const response = await fetch(STATISTICS_URL, {
    method: 'GET', mode: 'cors', cache: 'no-store', credentials: 'omit', redirect: 'error',
    referrerPolicy: 'no-referrer', signal,
    headers: { Accept: 'application/json' },
  });
  return readStatistics(response);
}

export { STATISTICS_URL, MAX_STATISTICS_BYTES, validNickname, validateStatistics, parseStatistics,
  readStatistics, fetchStatistics };
