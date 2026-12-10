import { getQuote, listSymbols, QuoteHistoryError, SUPPORTED_POINTS } from './provider.mjs';

function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extraHeaders },
  });
}
const fail = (status, code, message, headers) => json({ error: { code, message } }, status, headers);

/** Fetch-standard boundary shared by the local Node adapter and the hosted Worker. */
export async function handleApi(request, loadQuote = getQuote) {
  if (request.url.length > 2048) return fail(400, 'INVALID_REQUEST', '请求地址过长。');
  let url;
  try { url = new URL(request.url); }
  catch { return fail(400, 'INVALID_REQUEST', '请求地址无效。'); }
  if (request.method !== 'GET') return fail(405, 'METHOD_NOT_ALLOWED', '此接口仅支持 GET 请求。', { allow: 'GET' });
  const knownRoutes = ['/api/health', '/api/symbols', '/api/quote'];
  if (!knownRoutes.includes(url.pathname)) return fail(404, 'NOT_FOUND', '接口不存在。');
  const allowed = url.pathname === '/api/quote' ? ['symbol', 'points'] : [];
  for (const [key, value] of url.searchParams) {
    if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1 || value.length > 16) {
      return fail(400, 'INVALID_PARAMETERS', '查询参数未知、重复或过长。');
    }
  }
  if (url.pathname === '/api/health') return json({ ok: true, mode: 'market', version: '2.1.1' });
  if (url.pathname === '/api/symbols') return json({ symbols: listSymbols() });
  const rawSymbol = url.searchParams.get('symbol');
  const symbol = rawSymbol?.trim().toUpperCase() ?? '';
  if (!/^(?:\d{6}|[A-Z]{1,5})$/.test(symbol)) return fail(400, 'INVALID_SYMBOL', '请输入六位 A 股代码或 1～5 位英文字母代码。');
  const pointsText = url.searchParams.get('points') ?? '60';
  if (!/^(20|60|120)$/.test(pointsText)) return fail(400, 'INVALID_POINTS', '区间仅支持 20、60 或 120 个交易日。');
  const points = Number(pointsText);
  if (!SUPPORTED_POINTS.includes(points)) return fail(400, 'INVALID_POINTS', '区间无效。');
  if (!listSymbols().some((item) => item.symbol === symbol)) return fail(404, 'SYMBOL_NOT_FOUND', '该代码暂未收录，请选择支持列表中的标的。');
  try {
    return json(await loadQuote(symbol, points));
  } catch (error) {
    if (!(error instanceof QuoteHistoryError)) throw error;
    return fail(503, error.code, error.message, { 'retry-after': '60' });
  }
}
