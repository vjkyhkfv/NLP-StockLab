export function quotePath(symbol, points) {
  return '/api/quote?' + new URLSearchParams({ symbol, points: String(points) });
}

export function validateQuote(data) {
  const finite = v => typeof v === 'number' && Number.isFinite(v);
  if (!data || typeof data.symbol !== 'string' || typeof data.name !== 'string' ||
      !['CNY', 'USD'].includes(data.currency) || data.meta?.mode !== 'mock' ||
      typeof data.market !== 'string' || typeof data.sector !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(data.meta?.snapshot) ||
      ![20, 60, 120].includes(data.meta?.points) || !Array.isArray(data.series) ||
      data.series.length !== data.meta.points || data.meta.returnsCount !== data.meta.points - 1 ||
      !['price', 'change', 'changePercent', 'open', 'high', 'low', 'volume'].every(k => finite(data.quote?.[k])) ||
      !['periodReturn', 'annualizedVolatility', 'maxDrawdown'].every(k => finite(data.metrics?.[k])) ||
      !data.series.every(p => p && typeof p === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(p.date) &&
        ['open','high','low','close','volume'].every(k => finite(p[k])) &&
        ['sma5','sma20'].every(k => p[k] === null || finite(p[k])))) {
    throw new Error('数据服务返回了不完整的结果，请重试。');
  }
  return data;
}

// Request identity, rather than cancellation alone, is the correctness guard.
export class QuoteClient {
  constructor(fetcher = globalThis.fetch.bind(globalThis), timeout = 8000) {
    this.fetcher = fetcher;
    this.timeout = timeout;
    this.sequence = 0;
    this.controller = null;
  }
  async load(symbol, points) {
    const sequence = ++this.sequence;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.timeout);
    try {
      const response = await this.fetcher(quotePath(symbol, points), {signal: controller.signal, cache: 'no-store'});
      if (sequence !== this.sequence) return null;
      let data;
      try { data = await response.json(); }
      catch { throw new Error('数据服务未返回 JSON，请检查后端是否正常启动。'); }
      if (sequence !== this.sequence) return null;
      if (!response.ok) throw new Error(typeof data?.error?.message === 'string' ? data.error.message : `查询失败（HTTP ${response.status}）`);
      const result = validateQuote(data);
      if (result.symbol !== symbol.trim().toUpperCase() || result.meta.points !== points) throw new Error('返回的标的或区间与请求不一致，请重试。');
      return result;
    } catch (error) {
      if (sequence !== this.sequence) return null;
      if (timedOut) throw new Error('查询超过 8 秒，请检查连接后重试。');
      if (error instanceof TypeError) throw new Error('无法连接后端，请检查服务或网络后重试。');
      throw error;
    } finally { clearTimeout(timer); }
  }
}
