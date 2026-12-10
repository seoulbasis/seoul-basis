import { cash, payout, stateMode, targetTick } from './exit-math.js';

const get = name => document.getElementById('impact-' + name);
const marketInput = document.getElementById('market');
const number = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const money = amount => number.format(Number(amount) / 1_000_000) + ' USDC';
const spread = value => (value > 0 ? '+' : '') + value.toFixed(2) + ' pp';

let round;
let snapshot;

function render() {
  const results = get('results');
  results.replaceChildren();
  get('status').textContent = '';
  get('baseline').textContent = '';
  get('inputs').disabled = !round;
  const closed = round && !['matched', 'unmatched'].includes(stateMode(round, Date.now() / 1000));
  get('source').textContent = round
    ? round.pair + ' · ' + round.contracts + ' contract(s) · Entry ' + spread(round.strike / 100) +
      (closed ? ' · Closed round, hypothetical only' : '')
    : 'View a round to load its on-chain terms.';
  if (!round) return;

  const [base, quote] = round.pair.split('–');
  get('base-label').textContent = base + ' premium move (pp)';
  get('quote-label').textContent = quote + ' premium move (pp)';
  const premiums = [base, quote].map(symbol => snapshot?.prices?.[symbol]?.premium);
  if (!snapshot || snapshot.stale || Date.now() - snapshot.time > 45000 || !premiums.every(Number.isFinite)) {
    get('status').textContent = 'Waiting for fresh premium readings for both assets.';
    return;
  }

  const [basePremium, quotePremium] = premiums;
  get('baseline').textContent = base + ' ' + spread(basePremium) + ' · ' + quote + ' ' +
    spread(quotePremium) + ' · ' + new Date(snapshot.time).toLocaleTimeString('en-GB', { timeZone: 'Asia/Seoul' }) + ' KST';
  const inputs = ['base', 'quote', 'cost'].map(get);
  if (inputs.some(input => !input.value || !input.validity.valid)) {
    get('status').textContent = 'Enter valid premium moves and costs.';
    return;
  }

  const [baseMove, quoteMove] = inputs.slice(0, 2).map(input => input.valueAsNumber);
  const scenario = basePremium + baseMove - quotePremium - quoteMove;
  const tick = Math.round(scenario * 100);
  if (Math.abs(tick) > 500) {
    get('status').textContent = 'Scenario spread ' + spread(scenario) + ' is outside the ±5 pp settlement band.';
    return;
  }

  const long = get('side').value === 'long';
  const cost = cash(get('cost').valueAsNumber.toFixed(6));
  const collateral = payout(round.strike, round.contracts, long);
  const gross = payout(tick, round.contracts, long);
  const net = gross - collateral - cost;
  const lost = gross < collateral ? collateral - gross : 0n;
  const breakEven = targetTick(round.strike, round.contracts, long, cost, 0n);
  const metrics = [
    ['Scenario settlement spread', spread(tick / 100)],
    ['Break-even spread after costs', breakEven === null ? 'Outside settlement band' : spread(breakEven / 100)],
    ['Entry collateral', money(collateral)],
    ['Estimated payout before costs', money(gross)],
    ['Net profit or loss after costs', (net > 0n ? '+' : '') + money(net)],
    ['Collateral lost in this scenario', money(lost)],
  ];

  for (const [label, value] of metrics) {
    const item = document.createElement('div');
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = label;
    detail.textContent = value;
    item.append(term, detail);
    results.append(item);
  }
}

window.addEventListener('seoul-impact-prices', event => {
  snapshot = event.detail;
  render();
});
window.addEventListener('seoul-market-inspected', ({ detail }) => {
  if (!Number.isInteger(detail.funded) || detail.market !== marketInput.value.trim()) return;
  round = detail;
  render();
});
const clearRound = () => {
  round = undefined;
  render();
};
window.addEventListener('seoul-market-unavailable', clearRound);
marketInput.addEventListener('input', clearRound);
get('inputs').addEventListener('input', render);
