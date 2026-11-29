import { cash, payout } from './exit-math.js';

export function findRounds(queue, snapshot, { side, budget, funded, now }) {
  const mask = side === 'long' ? 1 : 2;
  const opposite = side === 'long' ? 2 : 1;
  const prices = !snapshot?.stale && now - snapshot?.time <= 45_000 ? snapshot.prices : null;
  return Object.entries(queue).flatMap(([pair, { active }]) => {
    if (!active || active.archived || active.settled || active.expiry * 1000 <= now ||
        active.funded & mask || (funded && !(active.funded & opposite))) return [];
    if (!Number.isInteger(active.strike) || Math.abs(active.strike) > 499 ||
        !Number.isInteger(active.contracts) || active.contracts < 1 || active.contracts > 10000) return [];
    const collateral = payout(active.strike, active.contracts, side === 'long');
    if (collateral > budget) return [];
    const [base, quote] = (pair.includes('-') ? pair : 'SOL-' + pair).split('-');
    const live = prices?.[base]?.premium - prices?.[quote]?.premium;
    return [{ ...active, pair, label: base + '–' + quote, collateral,
      matchedSide: Boolean(active.funded & opposite), distance: live - active.strike / 100 }];
  }).sort((a, b) => Number(b.matchedSide) - Number(a.matchedSide) || a.expiry - b.expiry);
}

export function mountRoundFinder() {
  const panel = document.getElementById('round-finder');
  const form = panel.querySelector('form');
  const refresh = form.querySelector('button');
  const status = panel.querySelector('[role="status"]');
  const cards = panel.querySelector('.round-finder-cards');
  const kst = new Intl.DateTimeFormat('en-GB', { timeZone:'Asia/Seoul', dateStyle:'medium', timeStyle:'short' });
  const element = (tag, text) => Object.assign(document.createElement(tag), {textContent:text});
  let queue;
  let snapshot;
  let checkedAt;
  let pending = false;

  function render() {
    cards.replaceChildren();
    if (!queue || Date.now() - checkedAt > 60_000) {
      status.textContent = pending ? 'Checking Solana mainnet rounds…' : 'Round data unavailable. Refresh to retry.';
      return;
    }
    if (!form.elements.budget.value || !form.elements.budget.checkValidity()) {
      status.textContent = 'Enter a valid maximum collateral in USDC.';
      return;
    }
    const side = form.elements.side.value;
    const now = Date.now();
    let budget;
    try { budget = cash(form.elements.budget.value); }
    catch { status.textContent = 'Enter your USDC budget as a decimal amount.'; return; }
    const results = findRounds(queue, snapshot, {side, budget, funded:form.elements.funded.checked, now});
    status.textContent = results.length ? results.length + (results.length === 1 ? ' matching round' : ' matching rounds') :
      Object.values(queue).some(({active}) => active?.expiry * 1000 > now)
        ? 'No available sides match these filters.' : 'No current rounds are open for funding.';
    const opposite = side === 'long' ? 'Short' : 'Long';
    for (const round of results) {
      const remaining = Math.ceil((round.expiry * 1000 - now) / 60000);
      const hours = Math.floor(remaining / 60);
      const remainingLabel = hours ? hours + 'h ' + remaining % 60 + 'm left' : remaining + 'm left';
      const distance = Number.isFinite(round.distance)
        ? 'Live minus entry: ' + (round.distance >= 0 ? '+' : '') + round.distance.toFixed(2) + ' pp'
        : 'Live spread unavailable';
      const card = element('article', '');
      card.className = 'round-finder-card';
      const link = element('a', 'Review round and vault ↗');
      link.href = '/trade?' + new URLSearchParams({ pair:round.pair, market:round.address }) + '#trade-status';
      card.append(element('h3', round.label),
        element('p', 'Required collateral: ' + (Number(round.collateral) / 1e6).toFixed(2) + ' USDC'),
        element('p', opposite + (round.matchedSide ? ' funded' : ' open') + ' · ' + distance),
        element('p', kst.format(round.expiry * 1000) + ' KST · ' + remainingLabel), link);
      cards.append(card);
    }
  }

  async function load() {
    if (pending) return;
    pending = refresh.disabled = true;
    render();
    const read = async path => {
      const response = await fetch(path, { signal:AbortSignal.timeout(12000) });
      if (!response.ok) throw Error('Data unavailable');
      return response.json();
    };
    const [rounds, prices] = await Promise.allSettled([read('/api/round-queue'), read('/api/market')]);
    queue = rounds.status === 'fulfilled' && rounds.value;
    snapshot = prices.status === 'fulfilled' && prices.value;
    checkedAt = Date.now();
    pending = refresh.disabled = false;
    render();
  }
  form.addEventListener('input', render);
  form.addEventListener('submit', event => event.preventDefault());
  refresh.addEventListener('click', load);
  setInterval(() => { if (!document.hidden) void load(); }, 30000);
  void load();
}
