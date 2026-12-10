export function decodeMarketSnapshot({ capturedAt, symbols }) {
  return Object.fromEntries(Object.entries(symbols).map(([symbol, { rows, ...source }]) => [symbol, {
    ...source,
    retrievedAt: capturedAt,
    rows: rows.map(([date, open, high, low, close, volume]) => ({ date, open, high, low, close, volume })),
  }]));
}
