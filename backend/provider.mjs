import { calculateMetrics, simpleMovingAverage } from './metrics.mjs';

export const SNAPSHOT = '2026-12-01';
export const SUPPORTED_POINTS = Object.freeze([20, 60, 120]);
const DEFINITIONS = [
  ['600519', '贵州茅台', 'SSE', 'CNY', '白酒', 1450],
  ['000001', '平安银行', 'SZSE', 'CNY', '银行', 11.8],
  ['300750', '宁德时代', 'SZSE', 'CNY', '新能源', 260],
  ['601318', '中国平安', 'SSE', 'CNY', '保险', 48],
  ['AAPL', '苹果', 'NASDAQ', 'USD', '消费电子', 225],
  ['MSFT', '微软', 'NASDAQ', 'USD', '软件', 420],
  ['NVDA', '英伟达', 'NASDAQ', 'USD', '半导体', 135],
  ['TSLA', '特斯拉', 'NASDAQ', 'USD', '新能源汽车', 280],
];
export const SYMBOLS = Object.freeze(DEFINITIONS.map(([symbol, name, market, currency, sector]) => Object.freeze({ symbol, name, market, currency, sector })));

export function listSymbols() { return SYMBOLS.map((entry) => ({ ...entry })); }

function randomSource(seedText) {
  let state = 2166136261;
  for (const char of seedText) state = Math.imul(state ^ char.charCodeAt(0), 16777619) >>> 0;
  state ||= 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}
const cents = (number) => Math.round(number * 100) / 100;

/** Synthetic weekdays only. Weekday filtering is deliberately NOT an exchange calendar. */
function simulationDates() {
  const dates = [];
  const date = new Date(`${SNAPSHOT}T12:00:00Z`);
  while (dates.length < 200) {
    if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) dates.unshift(date.toISOString().slice(0, 10));
    date.setUTCDate(date.getUTCDate() - 1);
  }
  return dates;
}

export function generateSeries(symbol) {
  const definition = DEFINITIONS.find((entry) => entry[0] === symbol);
  if (!definition) throw new RangeError('Unsupported symbol.');
  const random = randomSource(`${symbol}:${SNAPSHOT}:v1`);
  let previous = definition[5];
  return simulationDates().map((date, index) => {
    const open = cents(previous * (1 + (random() - 0.5) * 0.009));
    const seasonal = Math.sin(index / 14 + definition[0].length) * 0.003;
    const close = cents(Math.max(0.01, open * (1 + (random() - 0.49) * 0.037 + seasonal)));
    const high = cents(Math.max(open, close) * (1 + random() * 0.012));
    const low = cents(Math.max(0.01, Math.min(open, close) * (1 - random() * 0.012)));
    const volume = Math.round(500000 + random() * 14000000);
    previous = close;
    return { date, open, high, low, close, volume };
  });
}

export function getQuote(symbol, points = 60) {
  const instrument = SYMBOLS.find((entry) => entry.symbol === symbol);
  if (!instrument) throw new RangeError('Unsupported symbol.');
  if (!SUPPORTED_POINTS.includes(points)) throw new RangeError('Unsupported interval.');
  const raw = generateSeries(symbol).slice(-points);
  const closes = raw.map((row) => row.close);
  const sma5 = simpleMovingAverage(closes, 5);
  const sma20 = simpleMovingAverage(closes, 20);
  const series = raw.map((row, index) => ({ ...row, sma5: sma5[index], sma20: sma20[index] }));
  const last = series.at(-1);
  const previous = series.at(-2);
  return {
    ...instrument,
    meta: {
      mode: 'mock', snapshot: SNAPSHOT,
      calendar: '模拟工作日，非交易日历',
      source: '确定性模拟数据，非实时行情',
      points, returnsCount: points - 1,
    },
    quote: {
      price: last.close,
      change: cents(last.close - previous.close),
      changePercent: last.close / previous.close - 1,
      open: last.open, high: last.high, low: last.low, volume: last.volume,
    },
    metrics: calculateMetrics(closes),
    series,
  };
}
