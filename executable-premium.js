const positive = value => Number.isFinite(value) && value > 0;

function walk(levels, target, byCost) {
  let remaining = target;
  let quantity = 0;
  let cost = 0;
  for (const [price, available] of levels) {
    if (!positive(price) || !positive(available)) continue;
    const fill = Math.min(available, byCost ? remaining / price : remaining);
    quantity += fill;
    cost += fill * price;
    remaining -= byCost ? fill * price : fill;
    if (remaining <= target * 1e-12) return { quantity, cost, average: cost / quantity };
  }
  return null;
}

export function executablePremium(book, usd, buyVenue, upbitFee, coinbaseFee) {
  if (!positive(usd) || !positive(book.rate)) return null;
  const isUpbit = buyVenue === 'upbit';
  const buyBook = isUpbit ? book.upbit : book.coinbase;
  const sellBook = isUpbit ? book.coinbase : book.upbit;
  const buyRate = isUpbit ? book.rate : 1;
  const sellRate = isUpbit ? 1 : book.rate;
  const buy = walk(buyBook.asks, usd * buyRate, true);
  if (!buy) return null;
  const sell = walk(sellBook.bids, buy.quantity, false);
  if (!sell) return null;
  const buyFee = isUpbit ? upbitFee : coinbaseFee;
  const sellFee = isUpbit ? coinbaseFee : upbitFee;
  const proceeds = sell.cost / sellRate;
  const netUsd = proceeds * (1 - sellFee / 100) - usd * (1 + buyFee / 100);
  return {
    buy, sell, netUsd,
    top: (sellBook.bids[0][0] / sellRate / (buyBook.asks[0][0] / buyRate) - 1) * 100,
    gross: (proceeds / usd - 1) * 100,
    net: netUsd / usd * 100,
  };
}

export function mountExecutablePremium(panel) {
  const form = panel.querySelector('form');
  const { size, slider, direction, upbit, coinbase } = form.elements;
  const status = panel.querySelector('[role="status"]');
  const output = panel.querySelector('[data-results]');
  const refresh = form.querySelector('button');
  const dollars = new Intl.NumberFormat('en-US', { style:'currency', currency:'USD' });
  const won = new Intl.NumberFormat('ko-KR', { style:'currency', currency:'KRW' });
  const signed = value => (value >= 0 ? '+' : '') + value.toFixed(3) + '%';
  let book, busy;

  function render() {
    output.hidden = true;
    if (!book) return;
    const now = Date.now();
    const upbitAge = now - book.upbit.time;
    const coinbaseAge = now - book.coinbase.time;
    if (Math.max(upbitAge, coinbaseAge) > 30_000) {
      status.textContent = 'Order book data is stale. Refresh to update the estimate.';
      return;
    }
    if (!form.checkValidity()) {
      status.textContent = 'Enter a valid trade size and taker fees.';
      return;
    }
    const trade = executablePremium(book, Number(size.value), direction.value, Number(upbit.value), Number(coinbase.value));
    const ages = 'Upbit ' + Math.max(0, Math.floor(upbitAge / 1000)) + 's ago · Coinbase ' +
      Math.max(0, Math.floor(coinbaseAge / 1000)) + 's ago · USD/KRW ' +
      book.rate.toLocaleString('en-US') + ' (' + book.fxDate + ')';
    status.textContent = trade ? ages : 'Insufficient visible order-book depth for this size. ' + ages;
    if (!trade) return;
    output.hidden = false;
    const isUpbit = direction.value === 'upbit';
    const set = (key, text) => output.querySelector('[data-value="' + key + '"]').textContent = text;
    set('top', signed(trade.top));
    set('gross', signed(trade.gross));
    set('net', signed(trade.net));
    set('value', dollars.format(trade.netUsd));
    set('fills', trade.buy.quantity.toFixed(4) + ' SOL · Buy ' +
      (isUpbit ? 'Upbit ' + won.format(trade.buy.average) : 'Coinbase ' + dollars.format(trade.buy.average)) +
      ' · Sell ' + (isUpbit ? 'Coinbase ' + dollars.format(trade.sell.average) : 'Upbit ' + won.format(trade.sell.average)) + ' per SOL');
  }

  async function load() {
    if (busy) return;
    busy = refresh.disabled = true;
    if (!book) status.textContent = 'Loading both SOL order books…';
    try {
      const response = await fetch('/api/executable-premium', { signal:AbortSignal.timeout(12000) });
      if (!response.ok) throw Error('Order books unavailable');
      book = await response.json();
      render();
    } catch {
      book = null;
      output.hidden = true;
      status.textContent = 'Order books or FX reference are unavailable. Try refreshing.';
    } finally { busy = refresh.disabled = false; }
  }

  form.addEventListener('input', event => {
    if (event.target === slider) size.value = slider.value;
    if (event.target === size && size.validity.valid) slider.value = size.value;
    render();
  });
  form.addEventListener('submit', event => event.preventDefault());
  refresh.onclick = load;
  panel.addEventListener('toggle', () => { if (panel.open) void load(); });
  setInterval(() => { if (panel.open && !document.hidden) render(); }, 1000);
  setInterval(() => { if (panel.open && !document.hidden) void load(); }, 15000);
  if (panel.open) void load();
}
