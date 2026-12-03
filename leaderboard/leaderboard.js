import { fetchStatistics } from './statistics.mjs';
const panel = document.getElementById('leaderboard-panel');
const body = document.getElementById('leaderboard-body');
const status = document.getElementById('table-status');
const message = document.getElementById('status-message');
const retry = document.getElementById('retry-button');
const search = document.getElementById('nickname-search');
const form = document.getElementById('nickname-search-form');
const nameOrder = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
let players = [];
let loaded = false;
let requestId = 0;
let controller;

function appendDuration(cell, totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds % 3600 / 60);
  const seconds = totalSeconds % 60;
  const parts = hours ? [[hours, '小时'], [minutes, '分']]
    : minutes ? [[minutes, '分'], [seconds, '秒']] : [[seconds, '秒']];
  cell.setAttribute('aria-label', `${hours}小时${minutes}分${seconds}秒`);
  for (const [value, unit] of parts) {
    const part = document.createElement('span');
    part.className = 'duration-part';
    const number = document.createElement('span');
    number.textContent = value.toLocaleString('zh-CN');
    const label = document.createElement('span');
    label.className = 'duration-unit';
    label.textContent = unit;
    part.append(number, label);
    cell.append(part);
  }
}

function showStatus(text, canRetry = false) {
  message.textContent = text;
  retry.hidden = !canRetry;
  status.hidden = false;
}

function render() {
  if (!loaded) return;
  const query = search.value.trim().normalize('NFKC').toLocaleLowerCase('zh-CN');
  const filtered = query ? players.filter(player => player.nickname.normalize('NFKC')
    .toLocaleLowerCase('zh-CN').includes(query)) : players;
  const fragment = document.createDocumentFragment();
  for (const player of filtered) {
    const row = document.createElement('tr');
    const nickname = document.createElement('td');
    nickname.className = 'nickname';
    nickname.textContent = player.nickname;
    const duration = document.createElement('td');
    duration.className = 'duration';
    appendDuration(duration, player.playSeconds);
    const opens = document.createElement('td');
    opens.className = 'number-column';
    opens.textContent = player.opens.toLocaleString('zh-CN');
    row.append(nickname, duration, opens);
    fragment.append(row);
  }
  body.replaceChildren(fragment);
  if (filtered.length) {
    status.hidden = true;
    retry.hidden = true;
  } else {
    showStatus(query ? '没有找到这个昵称。' : '还没有公开的旅人记录。');
  }
}

async function load() {
  controller?.abort();
  controller = new AbortController();
  const currentController = controller;
  const id = ++requestId;
  const timeout = setTimeout(() => currentController.abort(), 15000);
  loaded = false;
  body.replaceChildren();
  panel.setAttribute('aria-busy', 'true');
  showStatus('正在读取旅人记录…');
  try {
    const data = await fetchStatistics(currentController.signal);
    const next = data.players.sort((a, b) => b.playSeconds - a.playSeconds || b.opens - a.opens
      || nameOrder.compare(a.nickname, b.nickname));
    if (id !== requestId) return;
    players = next;
    loaded = true;
    render();
  } catch {
    if (id !== requestId) return;
    players = [];
    showStatus('暂时无法读取排行榜，请稍后重试。', true);
  } finally {
    clearTimeout(timeout);
    if (id === requestId) {
      panel.setAttribute('aria-busy', 'false');
      controller = undefined;
    }
  }
}

search.addEventListener('input', render);
form.addEventListener('submit', event => { event.preventDefault(); render(); });
retry.addEventListener('click', load);
void load();
