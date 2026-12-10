import http from 'node:http';
import { readSettlementReview } from './settlement-review-server.mjs';
import { readRoundQueue } from './round-queue.mjs';
import { readFile } from 'node:fs/promises';
import { serveGiwaLaunchpad } from './giwa-launchpad.mjs';

const page = await readFile(new URL('./index.html', import.meta.url));
const engraving = await readFile(new URL('./seoul-engraving.jpg', import.meta.url));
const seal = await readFile(new URL('./seoul-seal.svg', import.meta.url));
let cached;
let pending;
async function json(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw Error('Price source unavailable');
  return response.json();
}
async function snapshot() {
  const symbols = ['BTC', 'SOL', 'ETH', 'XRP', 'DOGE'];
  const [kr, fx, ...quotes] = await Promise.all([
    json('https://api.upbit.com/v1/ticker?markets=' + symbols.map(symbol => 'KRW-' + symbol).join(',')),
    json('https://api.frankfurter.dev/v1/latest?base=USD&symbols=KRW'),
    ...symbols.map(symbol => json('https://api.coinbase.com/v2/prices/' + symbol + '-USD/spot').catch(() => null)),
  ]);
  const rate = fx.rates.KRW;
  const prices = {};
  for (const [index, symbol] of symbols.entries()) {
    const krw = kr.find(row => row.market === 'KRW-' + symbol)?.trade_price;
    const usd = Number(quotes[index]?.data.amount);
    if ([rate, usd, krw].every(value => Number.isFinite(value) && value > 0)) {
      prices[symbol] = { krw, usd, premium: (krw / (usd * rate) - 1) * 100 };
    }
  }
  if (!prices.SOL || !prices.BTC) throw Error('Core prices unavailable');
  return { prices, rate, fxDate: fx.date, time: Date.now() };
}
let depthCache;
let depthRequest;
async function executableBooks() {
  const [upbit, coinbase, fx] = await Promise.all([
    json('https://api.upbit.com/v1/orderbook?markets=KRW-SOL'),
    json('https://api.exchange.coinbase.com/products/SOL-USD/book?level=2'),
    json('https://api.frankfurter.dev/v1/latest?base=USD&symbols=KRW'),
  ]);
  const levels = (rows, buy) => rows.map(([price, amount]) => [Number(price), Number(amount)])
    .filter(row => row.every(value => Number.isFinite(value) && value > 0))
    .sort((a,b) => buy ? a[0]-b[0] : b[0]-a[0]).slice(0, 150);
  const kr = upbit[0];
  const normalize = (asks, bids, time) => {
    const book = { asks:levels(asks,true), bids:levels(bids,false), time };
    if (!book.asks.length || !book.bids.length || !Number.isFinite(time) ||
        time > Date.now()+5000 || Date.now()-time > 30000 || book.bids[0][0] > book.asks[0][0]) {
      throw Error('Invalid or stale order book');
    }
    return book;
  };
  if (kr.market !== 'KRW-SOL' || !Number.isFinite(fx.rates.KRW) || fx.rates.KRW <= 0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(fx.date)) throw Error('Invalid market or FX reference');
  return {
    upbit: normalize(kr.orderbook_units.map(row => [row.ask_price,row.ask_size]),
      kr.orderbook_units.map(row => [row.bid_price,row.bid_size]), kr.timestamp),
    coinbase: normalize(coinbase.asks,coinbase.bids,Date.parse(coinbase.time)),
    rate:fx.rates.KRW, fxDate:fx.date,
  };
}
let deploymentRpcQueue = Promise.resolve();
async function deploymentRpc(method, params) {
  const request = deploymentRpcQueue.then(async () => {
    for (let attempt = 0; ; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 420));
      const response = await fetch('https://api.mainnet-beta.solana.com', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(15000),
      });
      const body = await response.text();
      const limited = response.status === 429 || /too many requests/i.test(body);
      if (!limited || attempt === 3) return { status: response.status, body };
      const seconds = Number(response.headers.get('retry-after')) || 2 ** (attempt + 1);
      await new Promise(resolve => setTimeout(resolve, Math.min(seconds, 15) * 1000));
    }
  });
  deploymentRpcQueue = request.catch(() => {});
  return request;
}
const roundConfig = JSON.parse(await readFile(new URL('./mainnet.json', import.meta.url), 'utf8'));
let roundCache;
let roundRequest;
async function queueRpc(method, params) {
  const response = await fetch('https://api.mainnet-beta.solana.com', {
    method:'POST', headers:{'Content-Type':'application/json'}, signal:AbortSignal.timeout(8000),
    body:JSON.stringify({jsonrpc:'2.0', id:1, method, params}),
  });
  const result = await response.json();
  if (!response.ok || result.error) throw Error('Round lookup failed');
  return result.result;
}

const basisMint = '9Fu2BFSu97a3dRcrQuWuJnF2h91XiZXqUsy3kntS3XLu';
async function scoutEligibility(wallet) {
  const [prices, response] = await Promise.all([
    json('https://api.jup.ag/price/v3?ids=' + basisMint),
    fetch('https://api.mainnet-beta.solana.com', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({jsonrpc:'2.0', id:1, method:'getTokenAccountsByOwner',
        params:[wallet, {mint:basisMint}, {encoding:'jsonParsed', commitment:'confirmed'}]}),
      signal: AbortSignal.timeout(8000),
    }),
  ]);
  const price = prices[basisMint]?.usdPrice;
  if (!Number.isFinite(price) || price <= 0 || !response.ok) throw Error('Valuation unavailable');
  const {result} = await response.json();
  if (!Array.isArray(result?.value)) throw Error('Balance unavailable');
  const raw = result.value.reduce((sum, row) => {
    const info = row.account.data.parsed.info;
    if (info.owner !== wallet || info.mint !== basisMint || info.tokenAmount.decimals !== 6) {
      throw Error('Unexpected token account');
    }
    return sum + BigInt(info.tokenAmount.amount);
  }, 0n);
  const usd = Number(raw) / 1e6 * price;
  return { eligible: usd >= 20, usd };
}
export default async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/launchpad' || url.pathname.startsWith('/launchpad/')) return serveGiwaLaunchpad(req, res, url);
  if (req.method === 'GET' && url.pathname === '/api/executable-premium') {
    const headers = {'Content-Type':'application/json', 'Cache-Control':'no-store'};
    try {
      if (!depthCache || Date.now() >= depthCache.until) {
        depthRequest ??= executableBooks().then(value => {
          depthCache = {value, until:Date.now()+8000};
        }).finally(() => {depthRequest = undefined;});
        await depthRequest;
      }
      res.writeHead(200, headers).end(JSON.stringify(depthCache.value));
    } catch {
      res.writeHead(503, headers).end(JSON.stringify({error:'SOL order books or FX reference unavailable.'}));
    }
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/scout-pro') {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    const wallet = url.searchParams.get('wallet') || '';
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) {
      res.writeHead(400).end(JSON.stringify({error:'Invalid Solana wallet address.'}));
      return;
    }
    try {
      res.end(JSON.stringify(await scoutEligibility(wallet)));
    } catch {
      res.writeHead(503).end(JSON.stringify({error:'Unable to verify BASIS balance or USD price. Try again shortly.'}));
    }
    return;
  }
  const replayUrl = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && replayUrl.pathname === '/api/settlement-replay') {
    const key = replayUrl.searchParams.get('key') || '';
    const base58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
    const options = { commitment: 'finalized' };
    const request = {
      history: ['getSignaturesForAddress', [key, { ...options, limit: 24 }], 32, 44],
      proof: ['getTransaction', [key, { ...options, encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }], 64, 88],
    }[replayUrl.searchParams.get('read')];
    res.setHeader('Content-Type', 'application/json');
    if (!Array.isArray(request) || !base58.test(key) || key.length < request[2] || key.length > request[3]) {
      res.writeHead(400).end(JSON.stringify({ error: 'Invalid settlement lookup' }));
      return;
    }
    try {
      const upstream = await fetch('https://api.mainnet-beta.solana.com', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: request[0], params: request[1] }),
        signal: AbortSignal.timeout(8000),
      });
      const data = await upstream.json();
      if (!upstream.ok || data.error) throw Error('RPC unavailable');
      res.setHeader('Cache-Control', data.result === null ? 'no-store' : 'public, s-maxage=30');
      res.end(JSON.stringify(data.result));
    } catch {
      res.writeHead(503).end(JSON.stringify({ error: 'Mainnet transaction history is unavailable. Try again shortly.' }));
    }
    return;
  }
  if (req.url === '/api/round-queue' && req.method === 'GET') {
    try {
      if (!roundCache || Date.now() >= roundCache.until) {
        roundRequest ??= readRoundQueue(roundConfig, queueRpc).then(value => {
          roundCache = {value, until:Date.now()+12000};
        }).finally(() => { roundRequest = undefined; });
        await roundRequest;
      }
      res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'public, s-maxage=10'}).end(JSON.stringify(roundCache.value));
    } catch {
      res.writeHead(503, {'Content-Type':'application/json', 'Cache-Control':'no-store'}).end(JSON.stringify({error:'Round queue temporarily unavailable.'}));
    }
    return;
  }
  if (req.method === 'GET' && req.url.startsWith('/api/settlement-review?')) {
    const market = new URL(req.url, 'http://localhost').searchParams.get('market');
    const sendReview = (code, body) => res.writeHead(code, {'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(body));
    if (!market || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(market)) return sendReview(400,{error:'Invalid market address.'});
    try {
      const review = await readSettlementReview(market, roundConfig, queueRpc);
      return review ? sendReview(200,review) : sendReview(404,{error:'Market not found.'});
    } catch {
      return sendReview(503,{error:'Settlement review temporarily unavailable.'});
    }
  }
  if (req.url === '/deploy-rpc' && req.method === 'POST') {
    try {
      let input = '';
      for await (const chunk of req) {
        input += chunk;
        if (input.length > 4096) throw Error('Request too large');
      }
      const { method, params } = JSON.parse(input);
      if (!['getLatestBlockhash', 'getBlockHeight', 'getAccountInfo', 'getMultipleAccounts', 'getMinimumBalanceForRentExemption',
        'getSignatureStatuses', 'simulateTransaction', 'sendTransaction'].includes(method)) throw Error('Unsupported RPC method');
      const upstream = await deploymentRpc(method, params);
      res.writeHead(upstream.status, { 'Content-Type': 'application/json' }).end(upstream.body);
    } catch (error) {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: error.message } }));
    }
    return;
  }
  const deploymentFiles = {
    '/settlement-replay': ['./settlement-replay.html', 'text/html; charset=utf-8'],
    '/settlement-replay.js': ['./settlement-replay.js', 'text/javascript'],
    '/wallet.js': ['./wallet.js', 'text/javascript'],
    '/spread-lock.js': ['./spread-lock.js', 'text/javascript'],
    '/trading.js': ['./trading.js', 'text/javascript'],
    '/settlement-window.js': ['./settlement-window.js', 'text/javascript'],
    '/executable-premium.js': ['./executable-premium.js', 'text/javascript'],
    '/premium-move.js': ['./premium-move.js', 'text/javascript'],
    '/premium-divergence.js': ['./premium-divergence.js', 'text/javascript'],
    '/spread-persistence.js': ['./spread-persistence.js', 'text/javascript'],
    '/spread-sessions.js': ['./spread-sessions.js', 'text/javascript'],
    '/spread-vaults.js': ['./spread-vaults.js', 'text/javascript'],
    '/settlement-review.js': ['./settlement-review.js', 'text/javascript'],
    '/round-finder.js': ['./round-finder.js', 'text/javascript'],
    '/round-queue.js': ['./round-queue.js', 'text/javascript'],
    '/round-impact.js': ['./round-impact.js', 'text/javascript'],
    '/round-depth.js': ['./round-depth.js', 'text/javascript'],
    '/exit-planner.js': ['./exit-planner.js', 'text/javascript'],
    '/exit-math.js': ['./exit-math.js', 'text/javascript'],
    '/mainnet.json': ['./mainnet.json', 'application/json'],
    '/deploy': ['./deploy.html', 'text/html'],
    '/deploy.js': ['./deploy.js', 'text/javascript'],
    '/deploy-web3.js': [process.env.VERCEL ? './solana-web3.js' : '../shadowpool-solana/app/dist/vendor/solana-web3.iife.min.js', 'text/javascript'],
    '/deploy-program.so': ['./program/target/deploy/seoul_basis.so', 'application/octet-stream'],
  };
  if (req.method === 'GET' && Object.hasOwn(deploymentFiles, req.url.split('?')[0])) {
    const [path, type] = deploymentFiles[req.url.split('?')[0]];
    try {
      const file = await readFile(new URL(path, import.meta.url));
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(file);
    } catch {
      res.writeHead(404).end();
    }
    return;
  }
  if (req.method !== 'GET') { res.writeHead(405).end(); return; }
  if (['/', '/trade', '/settlement'].includes(new URL(req.url, 'http://localhost').pathname)) { res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}).end(page); return; }
  if (req.url === '/seoul-engraving.jpg') { res.writeHead(200, {'Content-Type':'image/jpeg'}).end(engraving); return; }
  if (req.url === '/seoul-seal.svg') { res.writeHead(200, {'Content-Type':'image/svg+xml'}).end(seal); return; }
  if (req.url === '/api/research') {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { spot, at, rolling, last, expiries } = await json('https://hwan.io/api/index');
      res.end(JSON.stringify({ spot, at, rolling: rolling?.value, last: last && {upbit: {value: last.upbit?.value}, bithumb: {value: last.bithumb?.value}, fx: last.fx, value: last.value}, expiries: expiries?.upcoming }));
    } catch {
      res.writeHead(503).end(JSON.stringify({ error: 'Premium feed unavailable.' }));
    }
    return;
  }
  if (req.url !== '/api/market') { res.writeHead(404).end(); return; }
  res.setHeader('Content-Type','application/json');
  res.setHeader('Cache-Control','no-store');
  try {
    if (!cached || Date.now() - cached.time > 12000) {
      pending ??= snapshot().then(value => cached = value).finally(() => pending = undefined);
      await pending;
    }
    res.end(JSON.stringify(cached));
  } catch {
    if (cached) { res.end(JSON.stringify({...cached, stale:true})); return; }
    res.writeHead(503).end(JSON.stringify({error:'Live prices are temporarily unavailable.'}));
  }
}

if (!process.env.VERCEL) http.createServer(handler).listen(Number(process.env.PORT || 3469), '127.0.0.1');
