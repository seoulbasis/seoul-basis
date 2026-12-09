const maxAge = 45_000;
const drivers = ['Upbit’s KRW price', 'Coinbase’s USD price', 'the USD/KRW reference rate'];
const signed = value => (value >= 0 ? '+' : '') + value.toFixed(3) + ' pp';

function reading(row, asset) {
  const quote = row?.quotes?.[asset];
  const values = [quote?.krw, quote?.usd, row?.fx];
  return values.every(value => Number.isFinite(value) && value > 0) ? values : null;
}

export function premiumMove(rows, asset, windowMs, now) {
  const end = rows.at(-1);
  const after = reading(end, asset);
  if (!after || !Number.isFinite(end.time) || end.time > now || now - end.time > maxAge) return null;
  const target = end.time - windowMs;
  const start = rows.findLast(row => row.time <= target && row.time >= target - maxAge && reading(row, asset));
  if (!start) return null;
  const before = reading(start, asset);
  const logs = after.map((value, index) => Math.log1p((value - before[index]) / before[index]) * (index ? -1 : 1));
  const sum = logs.reduce((total, change) => total + change, 0);
  const previousRatio = before[0] / (before[1] * before[2]);
  // Convert additive log changes to percentage points with a common log-mean factor.
  const scale = 100 * previousRatio * (sum ? Math.expm1(sum) / sum : 1);
  const contributions = logs.map(value => value * scale);
  return { start:start.time, end:end.time, total:scale * sum, contributions };
}

export function mountPremiumMove(panel, getHistory) {
  const form = panel.querySelector('form');
  const { asset, window } = form.elements;
  const status = panel.querySelector('[role=status]');
  const chart = panel.querySelector('[data-move-chart]');
  const time = panel.querySelector('[data-move-time]');
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone:'Asia/Seoul', hour:'2-digit', minute:'2-digit', second:'2-digit' });
  const bars = [...chart.querySelectorAll('li')];
  function refresh() {
    if (!panel.open) return;
    const result = premiumMove(getHistory(), asset.value, Number(window.value) * 60_000, Date.now());
    chart.hidden = time.hidden = !result;
    if (!result) {
      status.textContent = 'Waiting for current and earlier prices for this window. Keep this browser open to collect readings.';
      return;
    }
    const { total, contributions } = result;
    const leading = contributions.reduce((best, value, index) => Math.abs(value) > Math.abs(contributions[best]) ? index : best, 0);
    status.textContent = Math.abs(total) < .0005
      ? asset.value + '’s premium was nearly flat over this window.'
      : asset.value + '’s premium ' + (total > 0 ? 'widened' : 'narrowed') + ' by ' +
        Math.abs(total).toFixed(3) + ' pp. The largest contribution came from ' + drivers[leading] + '.';
    time.textContent = clock.format(result.start) + ' → ' + clock.format(result.end) + ' KST';
    const cumulative = [0];
    for (const value of contributions) cumulative.push(cumulative.at(-1) + value);
    const low = Math.min(-.001, ...cumulative, total);
    const high = Math.max(.001, ...cumulative, total);
    const position = value => (value - low) / (high - low) * 100;
    [...contributions, total].forEach((value, index) => {
      const start = index === 3 ? 0 : cumulative[index];
      const end = start + value;
      const bar = bars[index].querySelector('i');
      bars[index].querySelector('strong').textContent = signed(value);
      bar.style.left = position(Math.min(start, end)) + '%';
      bar.style.width = Math.abs(position(end) - position(start)) + '%';
      bar.dataset.direction = value < 0 ? 'negative' : 'positive';
    });
    chart.style.setProperty('--zero', position(0) + '%');
  }
  form.addEventListener('submit', event => event.preventDefault());
  form.addEventListener('input', refresh);
  panel.addEventListener('toggle', refresh);
  setInterval(() => { if (!document.hidden) refresh(); }, 5000);
  refresh();
  return refresh;
}
