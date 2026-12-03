/** All returns are ratios: 0.1 means 10%. This module uses closing prices only. */
export function calculateMetrics(closes) {
  if (!Array.isArray(closes) || closes.length === 0 || closes.some((price) => !Number.isFinite(price) || price <= 0)) {
    throw new TypeError('Closing prices must be a nonempty array of finite positive numbers.');
  }
  const returns = closes.slice(1).map((price, index) => price / closes[index] - 1);
  const mean = returns.length ? returns.reduce((sum, value) => sum + value, 0) / returns.length : 0;
  const sampleVariance = returns.length > 1
    ? returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1)
    : 0;
  let peak = closes[0];
  let maxDrawdown = 0;
  for (const price of closes) {
    peak = Math.max(peak, price);
    maxDrawdown = Math.max(maxDrawdown, 1 - price / peak);
  }
  return {
    periodReturn: closes.at(-1) / closes[0] - 1,
    annualizedVolatility: Math.sqrt(sampleVariance) * Math.sqrt(252),
    maxDrawdown,
  };
}

/** Windows start at the selected interval; insufficient observations produce null. */
export function simpleMovingAverage(closes, window) {
  if (!Number.isInteger(window) || window < 1) throw new TypeError('Window must be a positive integer.');
  return closes.map((_, index) => index + 1 < window
    ? null
    : closes.slice(index + 1 - window, index + 1).reduce((sum, price) => sum + price, 0) / window);
}
