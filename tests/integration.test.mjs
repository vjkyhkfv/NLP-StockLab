import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { fixtureResponse, installMarketFixture } from './support/market-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
let worker, child, origin, restoreFetch;

before(async () => {
  // Building before import tests the deployable artifact, rather than the source handler only.
  await promisify(execFile)(process.execPath, ['scripts/build.mjs'], { cwd: root });
  restoreFetch = installMarketFixture();
  worker = (await import(new URL('../dist/server/index.js', import.meta.url))).default;
  const allocator = createServer();
  allocator.listen(0, '127.0.0.1');
  await once(allocator, 'listening');
  const port = allocator.address().port;
  await new Promise((resolve, reject) => allocator.close(error => error ? reject(error) : resolve()));
  origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--import', './tests/support/market-preload.mjs', 'server.mjs'], {
    cwd: root, env: { ...process.env, PORT: String(port) }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  let lastFailure;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Local server exited: ${output}`);
    try {
      const response = await fetch(`${origin}/api/health`);
      if (response.ok) return;
      lastFailure = `${response.status} ${await response.text()}`;
    } catch (error) { lastFailure = `${error.message}: ${error.cause?.message || ''}`; }
    await delay(20);
  }
  throw new Error(`Local server did not become ready: ${output}; ${lastFailure}`);
});

after(async () => {
  restoreFetch?.();
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await Promise.race([exited, delay(2000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
});

function comparePayloads(local, workerData) {
  for (const payload of [local, workerData]) {
    if (!payload.meta) continue;
    assert.ok(Number.isFinite(Date.parse(payload.meta.retrievedAt)));
    delete payload.meta.retrievedAt;
  }
  assert.deepEqual(local, workerData);
}

async function pair(path, method = 'GET') {
  return Promise.all([
    fetch(origin + path, { method }),
    worker.fetch(new Request('https://worker.example' + path, { method })),
  ]);
}

test('real Node HTTP and built Worker agree on all supported quote windows and markets', async () => {
  for (const symbol of ['600519', 'AAPL']) {
    for (const points of [20, 60, 120]) {
      const responses = await pair(`/api/quote?symbol=${symbol}&points=${points}`);
      const bodies = await Promise.all(responses.map(response => response.json()));
      assert.ok(responses.every(response => response.status === 200));
      comparePayloads(bodies[0], bodies[1]);
      assert.equal(bodies[0].symbol, symbol);
      assert.equal(bodies[0].series.length, points);
    }
  }
});

test('real adapters preserve normalization, error statuses, and JSON contracts', async () => {
  for (const [path, method, expectedStatus] of [
    ['/api/quote?symbol=%20aapl%20', 'GET', 200],
    ['/api/quote?symbol=FAKE', 'GET', 404],
    ['/api/quote?symbol=AAPL&points=999999', 'GET', 400],
    ['/api/missing', 'GET', 404],
    ['/api/quote?symbol=AAPL', 'POST', 405],
    ['/api/health', 'GET', 200],
    ['/api/symbols', 'GET', 200],
  ]) {
    const responses = await pair(path, method);
    assert.ok(responses.every(response => response.status === expectedStatus), `${method} ${path}`);
    comparePayloads(await responses[0].json(), await responses[1].json());
    for (const response of responses) {
      assert.match(response.headers.get('content-type'), /application\/json/);
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
  }
});

test('Worker concurrent requests use separate upstream fetches until data is cached', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  const respond = [];
  globalThis.fetch = (input, options) => {
    if (new URL(input).hostname !== 'push2his.eastmoney.com') return original(input, options);
    calls++;
    return new Promise(resolve => respond.push(() => resolve(fixtureResponse(input))));
  };
  try {
    const request = points => worker.fetch(new Request('https://worker.example/api/quote?symbol=NVDA&points=' + points));
    const requests = [request(20), request(60)];
    for (const complete of respond) complete();
    const results = await Promise.all(requests);
    assert.equal(calls, 2);
    assert.ok(results.every(response => response.status === 200));
    assert.equal((await request(120)).status, 200);
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = original;
  }
});

test('built Worker serves the exact saved market records when both providers fail', async () => {
  const snapshot = JSON.parse(await readFile(new URL('../backend/market-snapshot.json', import.meta.url), 'utf8'));
  const original = globalThis.fetch;
  const offlineWorker = (await import(new URL('../dist/server/index.js?offline-test', import.meta.url))).default;
  globalThis.fetch = async () => { throw new TypeError('Test source outage'); };
  try {
    for (const [symbol, saved] of Object.entries(snapshot.symbols)) {
      for (const points of [20, 60, 120]) {
        const res = await offlineWorker.fetch(new Request('https://worker.example/api/quote?symbol=' + symbol + '&points=' + points));
        assert.equal(res.status, 200);
        const quote = await res.json();
        assert.equal(quote.meta.delivery, 'archive');
        assert.equal(quote.meta.source, saved.source);
        assert.equal(quote.meta.sourceUrl, saved.sourceUrl);
        assert.equal(quote.meta.retrievedAt, snapshot.capturedAt);
        assert.equal(quote.meta.snapshot, saved.rows.at(-1)[0]);
        assert.deepEqual(quote.series.map(row => snapshot.fields.map(field => row[field])), saved.rows.slice(-points));
      }
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('deployed frontend bytes match the locally served frontend, including its API client', async () => {
  for (const path of ['/', '/index.html', '/styles.css', '/app.js', '/data-client.mjs', '/favicon.svg']) {
    const responses = await pair(path);
    assert.ok(responses.every(response => response.status === 200), path);
    assert.equal(responses[0].headers.get('content-type'), responses[1].headers.get('content-type'));
    const local = await responses[0].text(), deployed = await responses[1].text();
    assert.ok(local.length > 0, path);
    assert.equal(local, deployed, path);
  }
});

test('static HEAD and unsupported static methods behave identically in both adapters', async () => {
  for (const method of ['HEAD', 'POST']) {
    const responses = await pair('/app.js', method);
    assert.ok(responses.every(response => response.status === (method === 'HEAD' ? 200 : 405)));
    assert.equal(await responses[0].text(), await responses[1].text());
    if (method === 'POST') assert.ok(responses.every(response => response.headers.get('allow') === 'GET, HEAD'));
  }
});

test('only explicit public assets are served; source and local configuration do not leak', async () => {
  for (const path of ['/package.json', '/server.mjs', '/backend/provider.mjs', '/backend/market-snapshot.json', '/.openai/hosting.json', '/no-such-page']) {
    const responses = await pair(path);
    assert.ok(responses.every(response => response.status === 404), path);
    assert.equal(await responses[0].text(), await responses[1].text());
  }
});

test('both deployment adapters apply browser security policy to successes and failures', async () => {
  for (const path of ['/', '/api/health', '/api/unknown', '/no-such-page']) {
    for (const response of await pair(path)) {
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
      assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/);
      assert.match(response.headers.get('content-security-policy'), /object-src 'none'/);
      await response.arrayBuffer();
    }
  }
});
