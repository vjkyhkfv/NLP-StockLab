import { calculateMetrics, simpleMovingAverage } from './metrics.mjs';
import { marketFreshness, marketQuoteWindow, marketTimeZone } from './market-calendar.mjs';

export const SUPPORTED_POINTS = Object.freeze([20, 60, 120]);
const DEFINITIONS = [
  ['600519', '贵州茅台', 'SSE', 'CNY', '白酒', 1],
  ['000001', '平安银行', 'SZSE', 'CNY', '银行', 0],
  ['300750', '宁德时代', 'SZSE', 'CNY', '新能源', 0],
  ['601318', '中国平安', 'SSE', 'CNY', '保险', 1],
  ['AAPL', '苹果', 'NASDAQ', 'USD', '消费电子', 105],
  ['MSFT', '微软', 'NASDAQ', 'USD', '软件', 105],
  ['NVDA', '英伟达', 'NASDAQ', 'USD', '半导体', 105],
  ['TSLA', '特斯拉', 'NASDAQ', 'USD', '新能源汽车', 105],
];
const INSTRUMENTS = new Map(DEFINITIONS.map(([symbol, name, market, currency, sector, sourceMarket]) =>
  [symbol, { sourceMarket, instrument: Object.freeze({ symbol, name, market, currency, sector }) }]));
export const SYMBOLS = Object.freeze([...INSTRUMENTS.values()].map(({ instrument }) => instrument));

const CALENDAR = '交易所日线';
const KLINE_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
const YAHOO_URL = 'https://query1.finance.yahoo.com/v8/finance/chart/';
const CACHE_MS = 60_000;
const ROW_LIMIT = 121; // 120 display rows plus room for a provider's active session.

export function listSymbols() { return SYMBOLS.map((entry) => ({ ...entry })); }

function eastmoneyPage(instrument) {
  const { symbol, market, currency } = instrument;
  if (currency === 'USD') return 'https://quote.eastmoney.com/us/' + symbol + '.html';
  return 'https://quote.eastmoney.com/' + (market === 'SSE' ? 'sh' : 'sz') + symbol + '.html';
}

function eastmoneyRows(body, instrument, sourceMarket, end) {
  const data = body?.data;
  if (body?.rc !== 0 || data?.code !== instrument.symbol || data.market !== sourceMarket ||
      !Array.isArray(data.klines) || data.klines.length > ROW_LIMIT) {
    throw new Error('Unexpected quote history.');
  }
  const byDate = new Map();
  for (const record of data.klines) {
    const [date, ...fields] = record.split(',');
    const unixDate = Date.parse(date + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(unixDate) ||
        new Date(unixDate).toISOString().slice(0, 10) !== date || byDate.has(date)) {
      throw new Error('Invalid or duplicate trading date.');
    }
    if (date > end) continue;
    if (fields.length < 5 || !fields.slice(0, 5).every((field) => /^\d+(?:\.\d+)?$/.test(field))) {
      throw new Error('Missing daily OHLCV.');
    }
    const [open, close, high, low, sourceVolume] = fields.slice(0, 5).map(Number);
    // Eastmoney's A-share bars report lots (100 shares); its U.S. bars already report shares.
    const volumeInShares = instrument.currency === 'CNY' ? sourceVolume * 100 : sourceVolume;
    const volume = Math.round(volumeInShares);
    if (![open, close, low, high].every(Number.isFinite) || low <= 0 ||
        low > Math.min(open, close) || high < Math.max(open, close) ||
        !Number.isSafeInteger(volume) || Math.abs(volume - volumeInShares) > 0.000001) {
      throw new Error('Invalid daily OHLCV.');
    }
    byDate.set(date, { date, open, high, low, close, volume });
  }
  if (!byDate.size) throw new Error('No completed trading sessions.');
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function yahooSymbol({ symbol, market, currency }) {
  if (currency === 'USD') return symbol;
  return symbol + (market === 'SSE' ? '.SS' : '.SZ');
}

function yahooRows(body, instrument, symbol, end) {
  const result = body?.chart?.result?.[0];
  const quotes = result?.indicators?.quote?.[0];
  const timestamps = result?.timestamp;
  if (result?.meta?.symbol !== symbol || result.meta.currency !== instrument.currency ||
      result.meta.exchangeTimezoneName !== marketTimeZone(instrument.currency) ||
      !quotes || !Array.isArray(timestamps) || timestamps.length > 300) {
    throw new Error('Unexpected quote history.');
  }
  const dateFormat = new Intl.DateTimeFormat('sv-SE', {
    timeZone: marketTimeZone(instrument.currency), year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const byDate = new Map();
  for (const [index, time] of timestamps.entries()) {
    if (!Number.isSafeInteger(time)) throw new Error('Invalid trading timestamp.');
    const date = dateFormat.format(time * 1000);
    if (date > end) continue;
    const { open, high, low, close, volume } = Object.fromEntries(
      ['open', 'high', 'low', 'close', 'volume'].map(field => [field, quotes[field]?.[index]]),
    );
    // Yahoo may include null placeholders when the exchange did not publish an OHLCV bar.
    if ([open, high, low, close, volume].every(value => value === null)) continue;
    if (byDate.has(date) || ![open, high, low, close].every(Number.isFinite) || low <= 0 ||
        low > Math.min(open, close) || high < Math.max(open, close) ||
        !Number.isSafeInteger(volume) || volume < 0) {
      throw new Error('Invalid daily OHLCV.');
    }
    byDate.set(date, {
      date, open: Number(open.toFixed(4)), high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)), close: Number(close.toFixed(4)), volume,
    });
  }
  if (!byDate.size) throw new Error('No completed trading sessions.');
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

async function sourceJson(fetcher, url, timeout) {
  const response = await fetcher(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeout),
    redirect: 'manual',
  });
  if (!response.ok) throw new Error('Upstream HTTP ' + response.status);
  return response.json();
}

export class QuoteHistoryError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fittingHistory(history, end) {
  if (!history || history.rows[0].date > end) return null;
  if (history.rows.at(-1).date <= end) return history;
  return { ...history, rows: history.rows.filter(row => row.date <= end) };
}

function preferHistory(current, alternative, points) {
  if (!alternative) return current;
  if (!current) return alternative;
  const currentFits = current.history.rows.length >= points;
  const alternativeFits = alternative.history.rows.length >= points;
  if (currentFits !== alternativeFits) return alternativeFits ? alternative : current;
  return alternative.history.rows.at(-1).date > current.history.rows.at(-1).date ? alternative : current;
}

export function createQuoteProvider(fetcher = (url, options) => globalThis.fetch(url, options), now = Date.now, {
  shareInFlight = true,
  savedHistories = {},
} = {}) {
  const cache = new Map();
  const pending = new Map();

  async function fetchHistory(instrument, sourceMarket, window) {
    const { end } = window;
    const url = new URL(KLINE_URL);
    url.search = new URLSearchParams({
      secid: sourceMarket + '.' + instrument.symbol,
      fields1: 'f1,f2,f3,f4,f5,f6',
      fields2: 'f51,f52,f53,f54,f55,f56',
      klt: '101',
      fqt: '0',
      end: end.replaceAll('-', ''),
      lmt: String(ROW_LIMIT),
      ut: 'fa5fd1943c7b386f172d6893dbfba10b',
    });
    let primary = null;
    try {
      const payload = await sourceJson(fetcher, url, 3300);
      primary = {
        rows: eastmoneyRows(payload, instrument, sourceMarket, end),
        source: '东方财富', sourceUrl: eastmoneyPage(instrument), adjustment: 'unadjusted',
        retrievedAt: new Date(now()).toISOString(),
      };
      if (primary.rows.length >= 120 && marketFreshness(primary.rows.at(-1).date, window) !== 'delayed') {
        return primary;
      }
    } catch { /* Continue with the second market source. */ }

    const symbol = yahooSymbol(instrument);
    try {
      const fallbackUrl = new URL(YAHOO_URL + symbol);
      fallbackUrl.search = 'range=1y&interval=1d';
      const payload = await sourceJson(fetcher, fallbackUrl, 3300);
      const secondary = {
        rows: yahooRows(payload, instrument, symbol, end),
        source: 'Yahoo Finance', sourceUrl: 'https://finance.yahoo.com/quote/' + symbol + '/history/',
        adjustment: 'split_adjusted', retrievedAt: new Date(now()).toISOString(),
      };
      if (!primary || primary.rows.at(-1).date < secondary.rows.at(-1).date ||
          (primary.rows.length < 120 && secondary.rows.length >= 120 &&
            secondary.rows.at(-1).date >= primary.rows.at(-1).date)) return secondary;
    } catch { /* Preserve any usable rows from the primary source. */ }
    return primary;
  }

  return async function getQuote(symbol, points = 60) {
    const definition = INSTRUMENTS.get(symbol);
    if (!definition) throw new RangeError('Unsupported symbol.');
    if (!SUPPORTED_POINTS.includes(points)) throw new RangeError('Unsupported interval.');
    const { instrument, sourceMarket } = definition;
    const requestedAt = now();
    const window = marketQuoteWindow(instrument.currency, requestedAt);
    const cached = cache.get(symbol);
    let history;
    if (cached?.end === window.end && cached.expires > requestedAt) {
      history = cached.history;
    } else {
      if (!shareInFlight) {
        history = await fetchHistory(instrument, sourceMarket, window);
      } else {
        const key = symbol + ':' + window.end;
        if (!pending.has(key)) {
          const refresh = fetchHistory(instrument, sourceMarket, window).finally(() => pending.delete(key));
          pending.set(key, refresh);
        }
        history = await pending.get(key);
      }
      const saved = cache.get(symbol)?.lastGood;
      const best = preferHistory(history && { history }, saved && { history: saved }, 120)?.history;
      if (history || best || Object.hasOwn(savedHistories, symbol)) {
        cache.set(symbol, { end: window.end, history, expires: now() + CACHE_MS, lastGood: best });
      }
    }

    let result = history && { history, delivery: 'online' };
    const recent = fittingHistory(cache.get(symbol)?.lastGood, window.end);
    if (recent && recent !== history) {
      result = preferHistory(result, { history: recent, delivery: 'cached' }, points);
    }
    const archive = fittingHistory(Object.hasOwn(savedHistories, symbol) ? savedHistories[symbol] : null, window.end);
    if (archive) result = preferHistory(result, { history: archive, delivery: 'archive' }, points);
    if (!result) throw new QuoteHistoryError('QUOTE_SOURCE_UNAVAILABLE', '行情来源暂不可用，请稍后重试。');
    const { rows, ...provenance } = result.history;
    if (rows.length < points) {
      throw new QuoteHistoryError('INSUFFICIENT_HISTORY', '该标的的已收盘日线不足 ' + points + ' 个交易日。');
    }
    const raw = rows.slice(-points);
    const closes = raw.map((row) => row.close);
    const sma5 = simpleMovingAverage(closes, 5);
    const sma20 = simpleMovingAverage(closes, 20);
    const series = raw.map((row, index) => ({ ...row, sma5: sma5[index], sma20: sma20[index] }));
    const last = series.at(-1);
    const previous = series.at(-2);
    return {
      ...instrument,
      meta: {
        mode: 'market', snapshot: last.date, calendar: CALENDAR,
        ...provenance, delivery: result.delivery, expectedDate: window.expectedDate,
        freshness: marketFreshness(last.date, window),
        points, returnsCount: points - 1,
      },
      quote: {
        price: last.close,
        change: Number((last.close - previous.close).toFixed(4)),
        changePercent: last.close / previous.close - 1,
        open: last.open, high: last.high, low: last.low, volume: last.volume,
      },
      metrics: calculateMetrics(closes),
      series,
    };
  };
}

export const getQuote = createQuoteProvider();
