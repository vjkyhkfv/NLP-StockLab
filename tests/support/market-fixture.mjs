// Deliberate test-only OHLCV fixture for offline regression tests.
export function fixtureRows(end, count = 121, market = 105) {
  const cutoff = new Date(Date.UTC(+end.slice(0, 4), +end.slice(4, 6) - 1, +end.slice(6)));
  const dates = [];
  while (dates.length < count) {
    if (![0, 6].includes(cutoff.getUTCDay())) dates.unshift(cutoff.toISOString().slice(0, 10));
    cutoff.setUTCDate(cutoff.getUTCDate() - 1);
  }
  return dates.map((date, index) => {
    const open = 100 + index * 0.25;
    const close = index % 2 ? open - 0.25 : open + 0.5;
    const volume = market === 105 ? 10_000 + index : 100 + index;
    return [date, open, close, open + 1, open - 1, volume].join(',');
  });
}

export function fixtureResponse(input) {
  const url = new URL(input);
  const [market, code] = url.searchParams.get('secid').split('.');
  const klines = fixtureRows(url.searchParams.get('end'), +url.searchParams.get('lmt'), +market);
  return Response.json({ rc: 0, data: { code, market: +market, klines } });
}

export function installMarketFixture() {
  const original = globalThis.fetch;
  globalThis.fetch = (input, options) => {
    if (new URL(input instanceof Request ? input.url : input).hostname === 'push2his.eastmoney.com') {
      return Promise.resolve(fixtureResponse(input));
    }
    return original(input, options);
  };
  return () => { globalThis.fetch = original; };
}
