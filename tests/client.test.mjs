import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { QuoteClient, validateQuote } from '../frontend/data-client.mjs';
import { createQuoteProvider } from '../backend/provider.mjs';
import { fixtureResponse } from './support/market-fixture.mjs';

const getQuote = createQuoteProvider(async url => fixtureResponse(url));

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});
const responseFor = async (symbol = 'AAPL', points = 20) => json(await getQuote(symbol, points));

test('client makes a real API request and accepts a normalized matching response', async () => {
  let seen;
  const client = new QuoteClient(async (url, options) => {
    seen = { url: new URL(url, 'https://test.invalid'), options };
    return responseFor();
  });
  const result = await client.load(' aapl ', 20);
  assert.equal(result.symbol, 'AAPL');
  assert.equal(seen.url.pathname, '/api/quote');
  assert.equal(seen.url.searchParams.get('symbol').trim().toUpperCase(), 'AAPL');
  assert.equal(seen.url.searchParams.get('points'), '20');
  assert.equal(seen.options.cache, 'no-store');
  assert.ok(seen.options.signal instanceof AbortSignal);
});

test('request identity suppresses late success even if transport ignores cancellation', async () => {
  const a = deferred(), b = deferred();
  const signals = [];
  const client = new QuoteClient((url, { signal }) => {
    signals.push(signal);
    return new URL(url, 'https://test.invalid').searchParams.get('symbol') === 'AAPL' ? a.promise : b.promise;
  });
  const oldRequest = client.load('AAPL', 20);
  const newRequest = client.load('MSFT', 20);
  assert.equal(signals[0].aborted, true);
  b.resolve(responseFor('MSFT'));
  assert.equal((await newRequest).symbol, 'MSFT');
  a.resolve(responseFor('AAPL'));
  assert.equal(await oldRequest, null);
});

test('identity is checked again after asynchronous JSON body parsing', async () => {
  const parsed = deferred();
  let parsingStarted;
  const started = new Promise(resolve => { parsingStarted = resolve; });
  const client = new QuoteClient(async url => {
    if (url.includes('AAPL')) return { ok: true, json() { parsingStarted(); return parsed.promise; } };
    return responseFor('MSFT');
  });
  const oldRequest = client.load('AAPL', 20);
  await started;
  assert.equal((await client.load('MSFT', 20)).symbol, 'MSFT');
  parsed.resolve(await getQuote('AAPL', 20));
  assert.equal(await oldRequest, null);
});

test('a stale transport failure cannot replace a newer successful request', async () => {
  const old = deferred();
  const client = new QuoteClient(url => url.includes('AAPL') ? old.promise : Promise.resolve(responseFor('MSFT')));
  const first = client.load('AAPL', 20);
  assert.equal((await client.load('MSFT', 20)).symbol, 'MSFT');
  old.reject(new TypeError('offline'));
  assert.equal(await first, null);
});

test('HTML from a missing API route is diagnosed as a non-JSON backend response', async () => {
  const client = new QuoteClient(async () => new Response('<html>proxy error</html>', { status: 502 }));
  await assert.rejects(client.load('AAPL', 20), /未返回 JSON/);
});

test('structured API errors preserve the actionable server message', async () => {
  const client = new QuoteClient(async () => json({ error: { code: 'SYMBOL_NOT_FOUND', message: '该代码暂未收录' } }, 404));
  await assert.rejects(client.load('FAKE', 20), /该代码暂未收录/);
});

test('an unstructured HTTP error still preserves its status', async () => {
  const client = new QuoteClient(async () => json({}, 503));
  await assert.rejects(client.load('AAPL', 20), /HTTP 503/);
});

test('a null JSON error body is an HTTP error, not a network failure', async () => {
  const client = new QuoteClient(async () => json(null, 502));
  await assert.rejects(client.load('AAPL', 20), /HTTP 502/);
});

test('actual fetch TypeError is classified as connection failure', async () => {
  const client = new QuoteClient(async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(client.load('AAPL', 20), /无法连接后端/);
});

test('request timeout aborts fetch and returns a recovery message', async () => {
  let signal;
  const client = new QuoteClient((_url, options) => new Promise((_resolve, reject) => {
    signal = options.signal;
    signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
  }), 15);
  await assert.rejects(client.load('AAPL', 20), /查询超过.*重试/);
  assert.equal(signal.aborted, true);
});

test('completed requests clear timeout timers', async () => {
  let signal;
  const client = new QuoteClient(async (_url, options) => { signal = options.signal; return responseFor(); }, 15);
  await client.load('AAPL', 20);
  await delay(30);
  assert.equal(signal.aborted, false);
});

test('a failed request can be retried without reloading the application', async () => {
  let attempts = 0;
  const client = new QuoteClient(async () => {
    if (++attempts === 1) throw new TypeError('offline');
    return responseFor();
  });
  await assert.rejects(client.load('AAPL', 20), /无法连接后端/);
  assert.equal((await client.load('AAPL', 20)).symbol, 'AAPL');
});

const malformed = [
  ['mock mode', d => { d.meta.mode = 'mock'; }],
  ['unsafe source URL', d => { d.meta.sourceUrl = 'javascript:alert(1)'; }],
  ['wrong as-of date', d => { d.meta.snapshot = '2026-01-01'; }],
  ['missing quote', d => { delete d.quote; }],
  ['wrong row count', d => { d.series.pop(); }],
  ['wrong return sample count', d => { d.meta.returnsCount = 20; }],
  ['nonfinite price', d => { d.quote.price = NaN; }],
  ['null row', d => { d.series[0] = null; }],
  ['missing row field', d => { delete d.series[0].volume; }],
];
for (const [label, mutate] of malformed) {
  test(`malformed response: ${label} is reported as incomplete data`, async () => {
    const data = await getQuote('AAPL', 20);
    mutate(data);
    assert.throws(() => validateQuote(data), /不完整/);
    const client = new QuoteClient(async () => ({ ok: true, json: async () => data }));
    await assert.rejects(client.load('AAPL', 20), /不完整/);
  });
}

test('a valid quote for the wrong symbol cannot be displayed', async () => {
  const client = new QuoteClient(async () => responseFor('MSFT'));
  await assert.rejects(client.load('AAPL', 20), /与请求不一致/);
});

test('a valid quote for the wrong observation window cannot be displayed', async () => {
  const client = new QuoteClient(async () => responseFor('AAPL', 60));
  await assert.rejects(client.load('AAPL', 20), /与请求不一致/);
});
