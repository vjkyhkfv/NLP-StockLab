import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateMetrics, simpleMovingAverage } from '../backend/metrics.mjs';
import { createQuoteProvider, listSymbols, SYMBOLS } from '../backend/provider.mjs';
import { handleApi } from '../backend/api.mjs';
import { fixtureResponse, fixtureRows } from './support/market-fixture.mjs';

const approximate = (actual, expected, tolerance = 1e-10) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
const request = (path, method = 'GET') => handleApi(new Request(`https://example.test${path}`, { method }), loadQuote);

test('hand calculation: 100 → 110 → 99, simple returns, sample variance and drawdown', () => {
  const result = calculateMetrics([100, 110, 99]);
  approximate(result.periodReturn, -0.01);
  approximate(result.annualizedVolatility, Math.sqrt(0.02 * 252));
  approximate(result.maxDrawdown, 0.1);
});
test('drawdown follows running peak, not merely first price', () => {
  approximate(calculateMetrics([100, 80, 120, 90]).maxDrawdown, 0.25);
});
test('flat and singleton prices produce zero risk and return', () => {
  assert.deepEqual(calculateMetrics([100]), { periodReturn: 0, annualizedVolatility: 0, maxDrawdown: 0 });
  assert.deepEqual(calculateMetrics([100, 100, 100]), { periodReturn: 0, annualizedVolatility: 0, maxDrawdown: 0 });
  approximate(calculateMetrics([100, 110, 121]).annualizedVolatility, 0);
});
test('metrics reject empty, nonfinite, nonpositive and malformed prices', () => {
  for (const invalid of [[], [0], [-2], [NaN], [Infinity], [100, undefined], '100']) assert.throws(() => calculateMetrics(invalid), TypeError);
});
test('SMA hand calculation and insufficient-window nulls', () => {
  assert.deepEqual(simpleMovingAverage([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  assert.throws(() => simpleMovingAverage([1], 0), TypeError);
});

let upstreamCalls = 0;
const clock = () => Date.parse('2026-12-10T06:00:00Z'); // Both today's sessions are still ineligible.
const loadQuote = createQuoteProvider(async (url, options) => {
  assert.equal(options.redirect, 'manual');
  upstreamCalls++;
  return fixtureResponse(url);
}, clock);

for (const { symbol, currency, market } of SYMBOLS) {
  test(symbol + ': all windows preserve source trading dates, pricing, units and computed metrics', async () => {
    const sourceMarket = currency === 'USD' ? 105 : market === 'SSE' ? 1 : 0;
    const full = fixtureRows('20261209', 121, sourceMarket);
    let commonQuote;
    for (const points of [20, 60, 120]) {
      const response = await request('/api/quote?symbol=' + symbol + '&points=' + points);
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.symbol, symbol);
      assert.deepEqual(data.meta, {
        mode: 'market', snapshot: '2026-12-09', calendar: '交易所日线',
        source: '东方财富', sourceUrl: data.meta.sourceUrl, adjustment: 'unadjusted', points, returnsCount: points - 1,
      });
      assert.match(data.meta.sourceUrl, /^https:\/\/quote\.eastmoney\.com\//);
      const expected = full.slice(-points).map(record => {
        const [date, ...fields] = record.split(',');
        const [open, close, high, low, volume] = fields.map(Number);
        return { date, open, high, low, close, volume: currency === 'CNY' ? volume * 100 : volume };
      });
      assert.deepEqual(data.series.map(({ sma5, sma20, ...row }) => row), expected);
      const closes = data.series.map(row => row.close);
      assert.deepEqual(data.metrics, calculateMetrics(closes));
      assert.equal(data.quote.price, closes.at(-1));
      approximate(data.quote.change, closes.at(-1) - closes.at(-2));
      approximate(data.quote.changePercent, closes.at(-1) / closes.at(-2) - 1);
      assert.ok(data.metrics.annualizedVolatility >= 0 && data.metrics.maxDrawdown >= 0 && data.metrics.maxDrawdown < 1);
      for (const [index, row] of data.series.entries()) {
        if (index < 4) assert.equal(row.sma5, null);
        else approximate(row.sma5, closes.slice(index - 4, index + 1).reduce((a, b) => a + b, 0) / 5);
        if (index < 19) assert.equal(row.sma20, null);
        else approximate(row.sma20, closes.slice(index - 19, index + 1).reduce((a, b) => a + b, 0) / 20);
      }
      if (commonQuote) assert.deepEqual(data.quote, commonQuote);
      commonQuote = data.quote;
    }
  });
}

test('quote data and instrument metadata are isolated from caller mutation', async () => {
  const symbols = listSymbols();
  symbols[0].name = 'changed';
  assert.equal(listSymbols()[0].name, '贵州茅台');
  const quote = await loadQuote('AAPL');
  quote.series[0].close = -100;
  assert.ok((await loadQuote('AAPL')).series[0].close > 0);
  await assert.rejects(loadQuote('FAKE'), RangeError);
  await assert.rejects(loadQuote('AAPL', 25), RangeError);
  assert.equal(upstreamCalls, SYMBOLS.length);
});

test('same-symbol requests share an in-flight lookup and failed lookups can retry', async () => {
  let calls = 0;
  let now = clock();
  const provider = createQuoteProvider(async url => {
    calls++;
    return fixtureResponse(url);
  }, () => now);
  const responses = await Promise.all([provider('AAPL', 20), provider('AAPL', 120)]);
  assert.equal(calls, 1);
  assert.equal(responses[0].meta.snapshot, responses[1].meta.snapshot);
  now += 60_001;
  await provider('AAPL', 60);
  assert.equal(calls, 2);

  let offline = true;
  const fetchQuote = createQuoteProvider(async url => {
    if (offline) return new Response(null, { status: 503 });
    return fixtureResponse(url);
  }, clock);
  const outage = await handleApi(new Request('https://example.test/api/quote?symbol=AAPL'), fetchQuote);
  assert.equal(outage.status, 503);
  assert.equal(outage.headers.get('retry-after'), '60');
  assert.equal((await outage.json()).error.code, 'QUOTE_SOURCE_UNAVAILABLE');
  offline = false;
  assert.equal((await fetchQuote('AAPL')).meta.mode, 'market');
});

test('completed-session cutoff is based on the exchange timezone and ignores live bars', async () => {
  const observed = [];
  let now = Date.parse('2026-07-14T19:58:00Z'); // 15:58 in New York, already July 15 in Shanghai.
  const provider = createQuoteProvider(async url => {
    observed.push(url.searchParams.get('end'));
    const res = await fixtureResponse(url).json();
    res.data.klines.shift();
    res.data.klines.push('2026-07-14,193,194,196,192,45000');
    return Response.json(res);
  }, () => now);
  assert.equal((await provider('AAPL', 20)).meta.snapshot, '2026-07-13');
  now = Date.parse('2026-07-14T20:20:00Z');
  const settledProvider = createQuoteProvider(async url => {
    observed.push(url.searchParams.get('end'));
    return fixtureResponse(url);
  }, () => now);
  assert.equal((await settledProvider('AAPL', 20)).meta.snapshot, '2026-07-14');
  assert.deepEqual(observed, ['20260713', '20260714']);
});

test('malformed primary data falls back to one real-source contract with distinct provenance', async () => {
  const records = fixtureRows('20261210', 121).map(record => record.split(','));
  const load = createQuoteProvider(async url => {
    if (url.hostname === 'push2his.eastmoney.com') {
      return Response.json({ rc: 0, data: { code: 'MSFT', market: 105, klines: [] } });
    }
    assert.equal(url.pathname, '/v8/finance/chart/AAPL');
    const quotes = Object.fromEntries(['open', 'close', 'high', 'low', 'volume'].map((field, index) =>
      [field, records.map(record => Number(record[index + 1]))]));
    return Response.json({ chart: { result: [{
      meta: { symbol: 'AAPL', currency: 'USD', exchangeTimezoneName: 'America/New_York' },
      timestamp: records.map(([date]) => Date.parse(date + 'T14:30:00Z') / 1000),
      indicators: { quote: [quotes] },
    }] } });
  }, clock);
  const data = await load('AAPL', 120);
  assert.equal(data.meta.snapshot, '2026-12-09');
  assert.equal(data.meta.source, 'Yahoo Finance');
  assert.equal(data.meta.adjustment, 'split_adjusted');
  assert.equal(data.series.at(-1).volume, 10_119);
});

test('a short history cannot fabricate observations to fill the requested window', async () => {
  const getShort = createQuoteProvider(async () =>
    Response.json({ rc: 0, data: { code: 'AAPL', market: 105, klines: fixtureRows('20261209', 5) } }), clock);
  await assert.rejects(getShort('AAPL', 20), { code: 'INSUFFICIENT_HISTORY' });
});

test('health and symbols satisfy their contract; responses forbid caching and MIME sniffing', async () => {
  const health = await request('/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, mode: 'market', version: '2.0.0' });
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
  assert.match(health.headers.get('content-type'), /application\/json/);
  assert.deepEqual((await (await request('/api/symbols')).json()).symbols, listSymbols());
});
test('default interval, case and outer whitespace normalization are stable', async () => {
  const response = await request('/api/quote?symbol=%20aapl%20');
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.symbol, 'AAPL');
  assert.equal(data.series.length, 60);
  assert.deepEqual(data, await loadQuote('AAPL', 60));
});

const invalidRequests = [
  ['/api/quote', 400, 'INVALID_SYMBOL'],
  ['/api/quote?symbol=', 400, 'INVALID_SYMBOL'],
  ['/api/quote?symbol=%20%20', 400, 'INVALID_SYMBOL'],
  ['/api/quote?symbol=%3Cscript%3E', 400, 'INVALID_SYMBOL'],
  ['/api/quote?symbol=60051', 400, 'INVALID_SYMBOL'],
  ['/api/quote?symbol=AA.PL', 400, 'INVALID_SYMBOL'],
  ['/api/quote?symbol=AAPL&symbol=MSFT', 400, 'INVALID_PARAMETERS'],
  ['/api/quote?symbol=AAPL&points=20&points=60', 400, 'INVALID_PARAMETERS'],
  ['/api/quote?symbol=AAPL&callback=x', 400, 'INVALID_PARAMETERS'],
  ['/api/quote?symbol=ABCDEFGHIJKLMNOPQ', 400, 'INVALID_PARAMETERS'],
  ['/api/quote?symbol=AAPL&points=19', 400, 'INVALID_POINTS'],
  ['/api/quote?symbol=AAPL&points=060', 400, 'INVALID_POINTS'],
  ['/api/quote?symbol=AAPL&points=', 400, 'INVALID_POINTS'],
  ['/api/quote?symbol=AAPL&points=20.0', 400, 'INVALID_POINTS'],
  ['/api/quote?symbol=FAKE', 404, 'SYMBOL_NOT_FOUND'],
  ['/api/quote?symbol=999999', 404, 'SYMBOL_NOT_FOUND'],
  ['/api/health?extra=x', 400, 'INVALID_PARAMETERS'],
  ['/api/symbols?symbol=AAPL', 400, 'INVALID_PARAMETERS'],
  ['/api/unknown', 404, 'NOT_FOUND'],
];
for (const [path, status, code] of invalidRequests) {
  test(`error contract ${status} ${path}`, async () => {
    const response = await request(path);
    assert.equal(response.status, status);
    const body = await response.json();
    assert.equal(body.error.code, code);
    assert.equal(typeof body.error.message, 'string');
  });
}
for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) {
  test(`${method} is rejected with 405 and Allow header`, async () => {
    const response = await request('/api/quote?symbol=AAPL', method);
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET');
    assert.equal((await response.json()).error.code, 'METHOD_NOT_ALLOWED');
  });
}
test('overlong URL rejects before processing', async () => {
  const response = await request(`/api/quote?symbol=AAPL&unused=${'x'.repeat(2050)}`);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, 'INVALID_REQUEST');
});
