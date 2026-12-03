import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateMetrics, simpleMovingAverage } from '../backend/metrics.mjs';
import { generateSeries, getQuote, listSymbols, SNAPSHOT, SYMBOLS } from '../backend/provider.mjs';
import { handleApi } from '../backend/api.mjs';

const approximate = (actual, expected, tolerance = 1e-10) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`);
const request = (path, method = 'GET') => handleApi(new Request(`https://example.test${path}`, { method }));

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

for (const { symbol } of SYMBOLS) {
  test(`${symbol}: repeatable 200-day OHLCV, valid dates and financial invariants`, () => {
    const rows = generateSeries(symbol);
    assert.deepEqual(rows, generateSeries(symbol));
    assert.equal(rows.length, 200);
    assert.equal(rows.at(-1).date, SNAPSHOT);
    for (const [index, row] of rows.entries()) {
      assert.ok(index === 0 || rows[index - 1].date < row.date);
      assert.ok(![0, 6].includes(new Date(`${row.date}T12:00:00Z`).getUTCDay()));
      assert.ok(row.low > 0 && row.low <= row.open && row.low <= row.close);
      assert.ok(row.high >= row.open && row.high >= row.close);
      assert.ok(Number.isInteger(row.volume) && row.volume >= 0);
      for (const key of ['open', 'high', 'low', 'close']) assert.ok(Number.isFinite(row[key]));
    }
  });
  test(`${symbol}: all windows use same tail, selected-window metrics and correct SMA`, async () => {
    const full = generateSeries(symbol);
    let commonQuote;
    for (const points of [20, 60, 120]) {
      const response = await request(`/api/quote?symbol=${symbol}&points=${points}`);
      assert.equal(response.status, 200);
      const data = await response.json();
      assert.equal(data.symbol, symbol);
      assert.equal(data.meta.mode, 'mock');
      assert.equal(data.meta.snapshot, SNAPSHOT);
      assert.equal(data.meta.points, points);
      assert.equal(data.meta.returnsCount, points - 1);
      assert.match(data.meta.source, /模拟/);
      assert.equal(data.series.length, points);
      assert.deepEqual(data.series.map(({ sma5, sma20, ...row }) => row), full.slice(-points));
      const closes = data.series.map((row) => row.close);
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

test('provider does not return mutable shared instrument state', () => {
  const symbols = listSymbols();
  symbols[0].name = 'changed';
  assert.equal(listSymbols()[0].name, '贵州茅台');
  const quote = getQuote('AAPL');
  quote.series[0].close = -100;
  assert.ok(getQuote('AAPL').series[0].close > 0);
  assert.throws(() => getQuote('FAKE'), RangeError);
  assert.throws(() => getQuote('AAPL', 25), RangeError);
});

test('health and symbols satisfy their contract; responses forbid caching and MIME sniffing', async () => {
  const health = await request('/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, mode: 'mock', snapshot: SNAPSHOT, version: '1.0.0' });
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
  assert.deepEqual(data, getQuote('AAPL', 60));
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
