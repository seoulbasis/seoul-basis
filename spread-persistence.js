const maximumGap = 45_000;
const minute = 60_000;
const horizons = [5, 15, 30];

export function spreadPersistence(rows, series, threshold, direction, now) {
  const durations = [];
  let prior;
  let episode;

  for (const row of rows) {
    if (!Number.isFinite(row.time) || row.time > now || (prior && row.time <= prior.time)) continue;
    if (!Number.isFinite(row[series])) {
      prior = episode = undefined;
      continue;
    }
    const matches = direction === 'below' ? row[series] <= threshold : row[series] >= threshold;
    const connected = prior && row.time - prior.time <= maximumGap;
    if (matches) {
      if (!connected || !prior.matches) {
        episode = { start:row.time, boundedStart:Boolean(connected && !prior.matches) };
      }
    } else {
      if (connected && episode?.boundedStart) durations.push(prior.time - episode.start);
      episode = undefined;
    }
    prior = { time:row.time, matches };
  }

  const fresh = Boolean(prior && now - prior.time <= maximumGap);
  const sorted = durations.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    fresh,
    current: fresh && episode ? { duration:prior.time - episode.start, boundedStart:episode.boundedStart } : null,
    count: durations.length,
    median: sorted.length ? (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2 : null,
    longest: sorted.at(-1) ?? null,
    horizons: horizons.map(minutes => ({ minutes, count:durations.filter(duration => duration >= minutes * minute).length })),
  };
}

function durationLabel(ms) {
  const seconds = Math.floor(ms / 1000);
  return seconds >= 60 ? Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's' : seconds + 's';
}

export function mountSpreadPersistence(panel, getHistory, getSeries) {
  const { threshold, direction } = panel.querySelector('form').elements;
  const cards = panel.querySelector('[data-persistence-results]');
  const status = panel.querySelector('[role=status]');
  const set = (name, text) => cards.querySelector('[data-persistence="' + name + '"]').textContent = text;

  function refresh() {
    if (!panel.open) return;
    const series = getSeries();
    panel.querySelector('[data-persistence-pair]').textContent = (series === 'Spread' ? 'SOL-BTC' : series).replace('-', '–');
    if (!threshold.value || !threshold.checkValidity()) {
      status.textContent = 'Enter a valid threshold in percentage points.';
      cards.hidden = true;
      return;
    }

    const stats = spreadPersistence(getHistory(), series, Number(threshold.value), direction.value, Date.now());
    status.textContent = stats.count ? stats.count + ' completed ' + (stats.count === 1 ? 'episode' : 'episodes') + ' in browser history.' :
      'No completed episodes at this threshold in browser history.';
    cards.hidden = false;
    set('current', !stats.fresh ? 'Awaiting fresh readings' : !stats.current ? 'Outside threshold' :
      (stats.current.boundedStart ? '' : 'At least ') + durationLabel(stats.current.duration));
    set('median', stats.median === null ? '—' : durationLabel(stats.median));
    set('longest', stats.longest === null ? '—' : durationLabel(stats.longest));
    for (const { minutes, count } of stats.horizons) {
      set(minutes, stats.count ? count + ' of ' + stats.count + ' · ' + Math.round(count / stats.count * 100) + '%' : '—');
    }
  }
  panel.querySelector('form').addEventListener('submit', event => event.preventDefault());
  panel.querySelector('form').addEventListener('input', refresh);
  panel.addEventListener('toggle', refresh);
  setInterval(() => { if (!document.hidden) refresh(); }, 5000);
  refresh();
  return refresh;
}
