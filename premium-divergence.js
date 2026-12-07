const assets = ['SOL', 'BTC', 'ETH', 'XRP', 'DOGE'];
const maximumGap = 45_000;
const sustainedTime = 60_000;

const signed = (value, suffix) => (value > 0 ? '+' : '') + value.toFixed(2) + suffix;

export function measureDivergence(rows, asset, threshold, now) {
  if (!assets.includes(asset) || !Number.isFinite(threshold) || threshold <= 0) return null;
  const peers = assets.filter(symbol => symbol !== asset);
  let lastTime = -Infinity;
  let current;
  let start;
  for (const row of rows) {
    if (!Number.isFinite(row.time) || row.time <= lastTime || row.time > now) continue;
    const previousTime = lastTime;
    lastTime = row.time;
    if (!assets.every(symbol => Number.isFinite(row[symbol]))) {
      current = undefined;
      start = undefined;
      continue;
    }
    const peerValues = peers.map(symbol => row[symbol]).sort((a, b) => a - b);
    const median = (peerValues[1] + peerValues[2]) / 2;
    const gap = row[asset] - median;
    const direction = gap >= threshold ? 1 : gap <= -threshold ? -1 : 0;
    if (!direction) start = undefined;
    else if (!current || current.direction !== direction || row.time - previousTime > maximumGap) start = row.time;
    current = { time:row.time, premium:row[asset], median, gap, direction,
      duration:start === undefined ? 0 : row.time - start,
      peers:peers.map(symbol => ({symbol, premium:row[symbol]})) };
  }
  return current && now - current.time <= maximumGap ? current : null;
}

export function mountPremiumDivergence(panel, getHistory) {
  const form = panel.querySelector('form');
  const { asset, threshold } = form.elements;
  const status = panel.querySelector('[role=status]');
  const results = panel.querySelector('[data-radar-results]');
  const set = (field, value) => { results.querySelector('[data-radar="' + field + '"]').textContent = value; };
  function refresh() {
    if (!panel.open) return;
    const valid = threshold.checkValidity();
    const current = valid ? measureDivergence(getHistory(), asset.value, Number(threshold.value), Date.now()) : null;
    results.hidden = !current;
    if (!current) {
      status.textContent = valid ? 'Waiting for a fresh reading across all five assets.' : 'Enter a positive threshold in percentage points.';
      return;
    }
    const seconds = Math.floor(current.duration / 1000);
    const duration = seconds >= 60 ? Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's' : seconds + 's';
    const comparison = Math.abs(current.gap).toFixed(2) + ' pp ' + (current.gap >= 0 ? 'above' : 'below') + ' peers';
    status.textContent = !current.direction ? asset.value + ' is within the selected threshold.' :
      asset.value + ' is ' + comparison + ' · ' + (current.duration >= sustainedTime ? 'Sustained divergence' : 'Watching for confirmation');
    set('premium', signed(current.premium, '%'));
    set('median', signed(current.median, '%'));
    set('gap', signed(current.gap, ' pp'));
    set('duration', current.direction ? duration : '—');
    set('peers', current.peers.map(({symbol, premium}) => symbol + ' ' + signed(premium, '%')).join(' · '));
  }
  form.addEventListener('submit', event => event.preventDefault());
  form.addEventListener('input', refresh);
  panel.addEventListener('toggle', refresh);
  setInterval(() => { if (!document.hidden) refresh(); }, 5000);
  refresh();
  return refresh;
}
