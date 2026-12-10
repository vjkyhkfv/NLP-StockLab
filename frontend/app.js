import {QuoteClient} from './data-client.mjs';
const $ = id => document.getElementById(id);
const initialQuery = new URLSearchParams(location.search);
const defaultPoints = ['20', '60', '120'].includes(initialQuery.get('points'))
  ? Number(initialQuery.get('points')) : 60;
const state = {
  market: 'ALL',
  symbol: initialQuery.get('symbol')?.slice(0, 24) ?? '600519',
  points: defaultPoints,
  chart: 'line',
  data: null,
  querySequence: 0,
};
const watchButtons = new Map();
const lastPricing = new Map();
const client = new QuoteClient();
const narrowWorkspace = matchMedia('(max-width: 760px)');
const watchPanel = $('watch-panel');
watchPanel.open = !narrowWorkspace.matches;
narrowWorkspace.addEventListener('change', () => {
  watchPanel.open = !narrowWorkspace.matches;
});
const fmt = (v, digits=2) => new Intl.NumberFormat('zh-CN',{minimumFractionDigits:digits,maximumFractionDigits:digits}).format(v);
const pct = (v, signed=false) => `${signed && v >= 0 ? '+' : ''}${fmt(v*100)}%`;
const text = (id,value) => { $(id).textContent = value; };
const priceBasis = ({ adjustment }) => adjustment === 'unadjusted' ? '不复权' : '拆股调整';
const closingLabel = ({ delivery, freshness }) =>
  delivery !== 'online' ? '存档收盘' : freshness === 'current' ? '最新收盘' : '来源收盘';
function selectButtons(selector, selected, attribute) {
  document.querySelectorAll(selector).forEach(button => {
    const active = button.dataset[attribute] === String(selected);
    button.classList.toggle('selected',active); button.setAttribute('aria-pressed',String(active));
  });
}
function updateWatchlist() {
  for (const [symbol, button] of watchButtons) {
    const isSelected = state.symbol === symbol;
    button.classList.toggle('selected', isSelected);
    button.setAttribute('aria-pressed', String(isSelected));
    button.hidden = state.market !== 'ALL' && state.market !== button.dataset.market;
  }
}
function renderWatchlist(symbols) {
  const fragment = document.createDocumentFragment();
  for (const s of symbols) {
    const button = document.createElement('button');
    button.type='button'; button.className='watch-item';
    button.dataset.market = s.currency === 'CNY' ? 'CN' : 'US';
    button.setAttribute('aria-label',`查询${s.name} ${s.symbol}`);
    const icon = document.createElement('span'); icon.className='watch-icon'; icon.textContent=s.currency==='CNY'?s.name.slice(0,1):s.symbol.slice(0,2);
    const copy = document.createElement('span');
    const name = document.createElement('span'); name.className='watch-name'; name.textContent=s.name;
    const code = document.createElement('span'); code.className='watch-code'; code.textContent=s.symbol;
    copy.append(name,code);
    const market = document.createElement('span'); market.className='watch-market'; market.textContent=s.currency==='CNY'?'A 股':'US';
    button.append(icon,copy,market);
    button.addEventListener('click', () => {
      if (narrowWorkspace.matches) {
        watchPanel.open = false;
        watchPanel.querySelector('summary').focus({preventScroll: true});
      }
      query(s.symbol);
    });
    watchButtons.set(s.symbol, button);
    fragment.append(button);
  }
  $('watchlist').replaceChildren(fragment);
  updateWatchlist();
}
function updateWindowButtons() { selectButtons('[data-points]',state.points,'points'); }
function renderQuoteStatus({ symbol, meta }) {
  const { snapshot, source, sourceUrl, adjustment, delivery, freshness, expectedDate } = meta;
  const sourceLink = $('quote-source');
  sourceLink.href = sourceUrl;
  sourceLink.textContent = source + ' ↗';
  sourceLink.hidden = false;
  $('status').className = 'status success';
  const deliveryLabel = delivery === 'archive' ? '本地存档' : delivery === 'cached' ? '上次获取' : '已收盘';
  text('status', `${snapshot} · ${deliveryLabel} · ${priceBasis(meta)}`);

  const notices = [];
  if (delivery !== 'online') notices.push('暂未取得可用的新行情，当前展示已保存的真实日线。');
  if (freshness === 'delayed') notices.push(expectedDate
    ? `行情未更新至预期交易日 ${expectedDate}，也可能是标的当天无成交。`
    : '行情日期较早，需核对最新交易日。');
  if (freshness === 'unknown') notices.push('当前交易日历未核实，无法确认行情是否最新。');
  const previous = lastPricing.get(symbol);
  if (previous && (previous.source !== source || previous.adjustment !== adjustment)) {
    notices.push(`数据来源已从 ${previous.source} 切换到 ${source}，价格、成交量及指标可能变化。`);
  } else if (!previous && delivery === 'online' && source === 'Yahoo Finance') {
    notices.push('当前使用备用来源 Yahoo Finance，价格和成交量按该来源口径展示。');
  }
  lastPricing.set(symbol, { source, adjustment });
  const panel = $('quote-notice');
  panel.classList.toggle('source-change', delivery === 'online' && freshness === 'current');
  panel.textContent = notices.join(' ');
  panel.hidden = !notices.length;
}

async function query(symbol = state.symbol, {updateInput = true} = {}) {
  const sequence=++state.querySequence;
  const clean = String(symbol).trim().toUpperCase();
  state.symbol=clean; state.data=null;
  if (updateInput) $('symbol').value=clean;
  $('results').hidden=true; $('error-panel').hidden=true;
  $('pending').hidden = false;
  $('results').setAttribute('aria-busy','true');
  $('status').className='status loading';
  text('status','正在查询行情…');
  $('quote-source').hidden = true;
  $('quote-notice').hidden = true;
  updateWatchlist();
  const points = state.points;
  try {
    const data=await client.load(clean,points);
    if (!data || sequence !== state.querySequence) return;
    state.data=data;
    renderResult();
    const url = new URL(location.href);
    url.searchParams.set('symbol', data.symbol);
    url.searchParams.set('points', String(data.meta.points));
    history.replaceState(null, '', url);
    renderQuoteStatus(data);
  } catch(error) {
    if (sequence !== state.querySequence) return;
    state.data = null;
    $('results').hidden = true;
    $('status').className='status'; text('status','行情查询失败');
    text('error-text',error.message); $('error-panel').hidden=false;
  } finally {
    if (sequence === state.querySequence) {
      $('pending').hidden = true;
      $('results').setAttribute('aria-busy','false');
    }
  }
}
function renderResult() {
  const d=state.data, m=d.metrics;
  text('stock-name',d.name); text('stock-icon',d.currency==='CNY'?d.name.slice(0,1):d.symbol.slice(0,2));
  text('stock-market',d.market); text('stock-detail',`${d.symbol} · ${d.sector}`);
  text('quote-caption', closingLabel(d.meta));
  text('price',fmt(d.quote.price)); text('currency',d.currency);
  text('change',`${d.quote.change>=0?'+':''}${fmt(d.quote.change)} (${pct(d.quote.changePercent,true)})`);
  const changeComment = document.createElement('span');
  changeComment.className = 'quote-change-comment';
  changeComment.textContent = '较上一收盘';
  $('change').append(changeComment);
  $('change').className=`quote-change ${d.quote.change>=0?'positive':'negative'}`;
  text('period-return',pct(m.periodReturn,true)); $('period-return').className=m.periodReturn>=0?'positive':'negative';
  text('return-caption',`${d.series[0].date} 至 ${d.series.at(-1).date}`);
  text('volatility',pct(m.annualizedVolatility)); text('drawdown',pct(m.maxDrawdown));
  text('sample-count',`${d.meta.points} 日`); text('sample-caption',`${d.meta.returnsCount} 个日收益样本`);
  text('point-announcement', '');
  text('table-caption',`${d.name} ${d.symbol} · ${d.meta.points} 个交易日 · ${d.currency} · ${d.meta.source} · ${priceBasis(d.meta)}`);
  const fragment=document.createDocumentFragment();
  [...d.series].reverse().forEach(p=>{const tr=document.createElement('tr');[p.date,...['open','high','low','close'].map(k=>fmt(p[k])),fmt(p.volume,0)].forEach(value=>{const td=document.createElement('td');td.textContent=value;tr.append(td);});fragment.append(tr);});
  $('table-body').replaceChildren(fragment);
  updateWindowButtons();
  $('results').hidden=false;
  drawChart();
}
const NS = 'http://www.w3.org/2000/svg';
const chartColors = {price: '#2358d5', up: 'var(--chart-up)', negative: 'var(--chart-down)', sma5: '#16866f', sma20: '#965f0f'};
let chartSelection = {symbol: null, date: null};
function svgNode(tag, attributes = {}, content) {
  const element = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  if (content !== undefined) element.textContent = content;
  return element;
}
function inspect(index) {
  const point = state.data.series[index];
  const date = $('inspect-date');
  date.dateTime = point.date;
  date.textContent = point.date;
  for (const key of ['open', 'high', 'low', 'close']) text(`inspect-${key}`, fmt(point[key]));
  text('inspect-volume', fmt(point.volume / 10000));
}
function drawChart() {
  if (!state.data) return;
  const container = $('chart');
  const width = container.clientWidth;
  const height = container.clientHeight;
  if (width < 100 || height < 100) return;
  const hadFocus = container.contains(document.activeElement);
  const {series, symbol, name} = state.data;
  const left = 7, right = 78, top = 26, bottom = 27;
  const plotRight = width - right;
  const plotWidth = plotRight - left;
  const pointSpacing = plotWidth / (series.length - 1);
  const volumeBottom = height - bottom;
  const volumeTop = volumeBottom - Math.max(54, Math.min(76, height * .22));
  const priceBottom = volumeTop - 28;
  const volumeHeight = volumeBottom - volumeTop - 15;
  const values = series.flatMap(point => state.chart === 'candle'
    ? [point.high, point.low, point.sma5, point.sma20]
    : [point.close, point.sma5, point.sma20]).filter(value => value !== null);
  const padding = Math.max((Math.max(...values) - Math.min(...values)) * .12, Math.max(...values) * .004);
  const minimum = Math.min(...values) - padding;
  const maximum = Math.max(...values) + padding;
  const x = index => left + index * pointSpacing;
  const y = value => top + (maximum - value) / (maximum - minimum) * (priceBottom - top);
  const svg = svgNode('svg', {
    viewBox: `0 0 ${width} ${height}`, role: 'img', tabindex: 0,
    'aria-label': `${name}历史日线及成交量，价格单位${state.data.currency}。点击观察点可固定读数。也可用左右方向键选择，或按 Home 和 End 跳至首末点。`,
  });
  const defs = svgNode('defs');
  const gradient = svgNode('linearGradient', {id: 'price-fill', x1: 0, y1: 0, x2: 0, y2: 1});
  gradient.append(
    svgNode('stop', {offset: '0%', 'stop-color': chartColors.price, 'stop-opacity': .18}),
    svgNode('stop', {offset: '100%', 'stop-color': chartColors.price, 'stop-opacity': 0}),
  );
  defs.append(gradient);
  const plot = svgNode('g', {class: 'plot-area'});
  plot.append(
    svgNode('rect', {x: 0, y: top - 6, width: plotRight + 5, height: volumeBottom - top + 11, fill: 'transparent'}),
    svgNode('rect', {x: left, y: volumeTop - 4, width: plotWidth, height: volumeBottom - volumeTop + 4, fill: '#f3f6fb'}),
  );
  svg.append(defs, plot);
  const axisLabel = (level, label, className = 'axis-caption') =>
    svgNode('text', {x: width - 4, y: level, 'text-anchor': 'end', class: className}, label);
  svg.append(axisLabel(12, `价格 · ${state.data.currency}`));
  text('price-legend', state.chart === 'candle' ? 'K 线' : '收盘价');
  text('chart-help', state.chart === 'candle' ? '点击 K 线固定该日读数' : '点击圆点固定该日读数');
  const last = series.at(-1);
  const lastY = y(last.close);
  const tagHeight = 36;
  const tagY = Math.max(top - 6, Math.min(priceBottom - 13, lastY - tagHeight / 2));
  const tickCount = width < 500 ? 4 : 5;
  for (let tick = 0; tick < 5; tick++) {
    const value = maximum - (maximum - minimum) * tick / 4;
    const level = y(value);
    plot.append(svgNode('line', {x1: left, x2: plotRight, y1: level, y2: level, stroke: '#e0e7f1', 'stroke-width': 1}));
    if (level < tagY - 9 || level > tagY + tagHeight + 9) {
      svg.append(axisLabel(level + 4, fmt(value), 'price-tick'));
    }
  }
  for (let tick = 0; tick < tickCount; tick++) {
    const index = Math.round((series.length - 1) * tick / (tickCount - 1));
    plot.append(svgNode('line', {x1: x(index), x2: x(index), y1: top, y2: volumeBottom, stroke: '#e4eaf3', 'stroke-width': 1}));
    svg.append(svgNode('text', {x: x(index), y: height - 4, 'text-anchor': tick === 0 ? 'start' : tick === tickCount - 1 ? 'end' : 'middle'}, series[index].date.slice(5)));
  }
  plot.append(svgNode('line', {x1: left, x2: plotRight, y1: volumeTop - 11, y2: volumeTop - 11, stroke: '#dce4ef'}));
  const maxVolume = Math.max(1, ...series.map(point => point.volume));
  svg.append(
    axisLabel(volumeTop, '成交量'),
    axisLabel(volumeTop + 17, `${fmt(maxVolume / 10000, 0)} 万股`, 'volume-axis'),
    axisLabel(volumeBottom, '0', 'volume-axis'),
  );
  const barWidth = Math.max(1, Math.min(10, plotWidth / series.length * .65));
  series.forEach((point, index) => {
    const barHeight = point.volume / maxVolume * volumeHeight;
    plot.append(svgNode('rect', {
      x: x(index) - barWidth / 2, y: volumeBottom - barHeight, width: barWidth, height: barHeight,
      fill: point.close >= point.open ? chartColors.up : chartColors.negative, opacity: .52,
    }));
  });
  function pathFor(key) {
    let path = '', connected = false;
    series.forEach((point, index) => {
      if (point[key] === null) { connected = false; return; }
      path += `${connected ? 'L' : 'M'}${x(index).toFixed(2)},${y(point[key]).toFixed(2)} `;
      connected = true;
    });
    return path;
  }
  if (state.chart === 'line') {
    const path = pathFor('close');
    plot.append(
      svgNode('path', {d: `${path}L${x(series.length - 1)},${priceBottom} L${left},${priceBottom} Z`, fill: 'url(#price-fill)'}),
      svgNode('path', {d: path, fill: 'none', stroke: chartColors.price, 'stroke-width': Math.min(1.8, Math.max(.75, pointSpacing * .2)), 'stroke-linejoin': 'round', 'stroke-linecap': 'round'}),
    );
  } else {
    series.forEach((point, index) => {
      const color = point.close >= point.open ? chartColors.up : chartColors.negative;
      plot.append(
        svgNode('line', {x1: x(index), x2: x(index), y1: y(point.high), y2: y(point.low), stroke: color}),
        svgNode('rect', {x: x(index) - barWidth / 2, y: Math.min(y(point.open), y(point.close)), width: barWidth, height: Math.max(1, Math.abs(y(point.open) - y(point.close))), fill: color}),
      );
    });
  }
  for (const key of ['sma5', 'sma20']) {
    const path = pathFor(key);
    if (!path) continue;
    plot.append(svgNode('path', {d: path, fill: 'none', stroke: chartColors[key], 'stroke-width': 1.35, opacity: .9}));
    const available = series.flatMap((point, index) => point[key] === null ? [] : [index]);
    if (available.length === 1) plot.append(svgNode('circle', {cx: x(available[0]), cy: y(series[available[0]][key]), r: 3, fill: chartColors[key]}));
  }
  if (state.chart === 'line') {
    const radius = Math.min(4, Math.max(1, pointSpacing * .39));
    series.forEach((point, index) => {
      plot.append(svgNode('circle', {
        cx: x(index), cy: y(point.close), r: radius, class: 'line-point',
        'data-observation': index, fill: chartColors.price,
      }));
    });
  } else {
    plot.append(svgNode('circle', {cx: plotRight, cy: lastY, r: 3.5, fill: chartColors.price}));
  }
  const tagX = plotRight + 7;
  const tagWidth = right - 10;
  const tagCenter = tagX + tagWidth / 2;
  svg.append(
    svgNode('line', {x1: plotRight + 2, x2: tagX, y1: lastY, y2: lastY, stroke: chartColors.price}),
    svgNode('rect', {x: tagX, y: tagY, width: tagWidth, height: tagHeight, rx: 5, fill: chartColors.price}),
    svgNode('text', {x: tagCenter, y: tagY + 13, 'text-anchor': 'middle', class: 'last-price-caption'}, closingLabel(state.data.meta)),
    svgNode('text', {x: tagCenter, y: tagY + 28, 'text-anchor': 'middle', class: 'last-price-label'}, fmt(last.close)),
  );
  const crosshair = svgNode('line', {y1: top, y2: volumeBottom, class: 'point-guide', stroke: '#70829c', 'stroke-width': 1, 'stroke-dasharray': '3 4', visibility: 'hidden'});
  const dot = svgNode('circle', {r: 5, class: 'point-guide', fill: chartColors.price, stroke: '#fff', 'stroke-width': 2, visibility: 'hidden'});
  plot.append(crosshair, dot);
  let selected = chartSelection.symbol === symbol ? series.findIndex(point => point.date === chartSelection.date) : -1;
  let hasSelection = selected >= 0;
  if (selected < 0) selected = series.length - 1;
  let shownIndex = -1;
  const clampIndex = index => Math.max(0, Math.min(series.length - 1, index));
  function showPoint(index, showCursor) {
    const point = series[index];
    crosshair.setAttribute('x1', x(index));
    crosshair.setAttribute('x2', x(index));
    dot.setAttribute('cx', x(index));
    dot.setAttribute('cy', y(point.close));
    crosshair.setAttribute('visibility', showCursor ? 'visible' : 'hidden');
    dot.setAttribute('visibility', showCursor ? 'visible' : 'hidden');
    if (shownIndex !== index) inspect(index);
    shownIndex = index;
  }
  function selectPoint(index) {
    selected = clampIndex(index);
    hasSelection = true;
    const point = series[selected];
    chartSelection = {symbol, date: point.date};
    showPoint(selected, true);
    text('point-announcement', `${point.date}，收盘价 ${fmt(point.close)} ${state.data.currency}`);
  }
  function pointerIndex(event) {
    const marker = event.target.getAttribute('data-observation');
    if (marker !== null) return Number(marker);
    const bounds = svg.getBoundingClientRect();
    const position = (event.clientX - bounds.left) * width / bounds.width;
    return clampIndex(Math.round((position - left) / plotWidth * (series.length - 1)));
  }
  plot.addEventListener('pointermove', event => {
    if (event.pointerType === 'mouse') showPoint(pointerIndex(event), true);
  });
  plot.addEventListener('click', event => selectPoint(pointerIndex(event)));
  plot.addEventListener('pointerleave', () => showPoint(selected, hasSelection));
  svg.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    selectPoint(event.key === 'Home' ? 0 : event.key === 'End' ? series.length - 1 : shownIndex + (event.key === 'ArrowLeft' ? -1 : 1));
  });
  container.replaceChildren(svg);
  showPoint(selected, hasSelection || hadFocus);
  if (hadFocus) svg.focus({preventScroll: true});
}
function exportCSV() {
  const d=state.data;if(!d)return;
  const fields = ['date', 'open', 'high', 'low', 'close', 'volume', 'sma5', 'sma20'];
  const rows = [
    ['data_mode', 'source', 'source_url', 'adjustment', 'delivery', 'freshness', 'retrieved_at', 'expected_trade_date', 'as_of', 'symbol', 'currency', ...fields],
    ...d.series.map(p => [d.meta.mode, d.meta.source, d.meta.sourceUrl, d.meta.adjustment, d.meta.delivery, d.meta.freshness, d.meta.retrievedAt, d.meta.expectedDate ?? '', d.meta.snapshot, d.symbol, d.currency, ...fields.map(k => p[k] ?? '')]),
  ];
  const csv=rows.map(r=>r.map(v=>`"${String(v).replaceAll('"','""')}"`).join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob(['\uFEFF'+csv],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download=`StockLab_${d.symbol}_${d.meta.points}.csv`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
$('search-form').addEventListener('submit',e=>{e.preventDefault();query($('symbol').value);});
$('retry').addEventListener('click', () => {
  $('status').focus({preventScroll:true});
  query();
});
document.querySelectorAll('.market-filter [data-market]').forEach(b=>b.addEventListener('click',()=>{
  state.market = b.dataset.market;
  selectButtons('.market-filter [data-market]', state.market, 'market');
  updateWatchlist();
}));
document.querySelectorAll('[data-points]').forEach(b=>b.addEventListener('click',()=>{
  const points = Number(b.dataset.points);
  if (points === state.points && state.data) return;
  state.points = points;
  updateWindowButtons();
  query(state.symbol, {updateInput:false});
}));
document.querySelectorAll('[data-chart]').forEach(b=>b.addEventListener('click',()=>{state.chart=b.dataset.chart;selectButtons('[data-chart]',state.chart,'chart');drawChart();}));
$('toggle-table').addEventListener('click',()=>{const show=$('table-wrap').hidden;$('table-wrap').hidden=!show;$('toggle-table').setAttribute('aria-expanded',String(show));text('toggle-table',show?'收起数据表':'展开数据表');});
$('export').addEventListener('click',exportCSV);
new ResizeObserver(()=>{if(state.data)drawChart();}).observe($('chart'));
async function loadWatchlist(retryButton) {
  const fallback = document.createElement('p');
  fallback.className = 'watch-message';
  fallback.setAttribute('role', 'status');
  fallback.textContent = '正在读取标的…';
  if (retryButton) {
    retryButton.disabled = true;
    $('watchlist').firstElementChild.textContent = fallback.textContent;
  }
  try {
    const response = await fetch('/api/symbols', {signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error('标的列表读取失败');
    const data = await response.json();
    if (!Array.isArray(data?.symbols) || !data.symbols.length ||
        !data.symbols.every(symbol => symbol && typeof symbol.symbol === 'string' &&
          typeof symbol.name === 'string' && ['CNY', 'USD'].includes(symbol.currency))) {
      throw new Error('标的列表格式错误');
    }
    renderWatchlist(data.symbols);
    if (retryButton) watchButtons.get(state.symbol)?.focus({preventScroll:true});
  } catch {
    fallback.textContent = '标的列表暂不可用，可直接查询代码。';
    const button = retryButton ?? document.createElement('button');
    button.className = 'secondary watch-retry';
    button.type = 'button';
    button.textContent = '重试标的列表';
    button.disabled = false;
    if (retryButton) $('watchlist').firstElementChild.textContent = fallback.textContent;
    else {
      button.addEventListener('click', () => loadWatchlist(button));
      $('watchlist').replaceChildren(fallback, button);
    }
  }
}
updateWindowButtons();
query();
loadWatchlist();
