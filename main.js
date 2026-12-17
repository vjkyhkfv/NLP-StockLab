'use strict';
const $ = (id) => document.getElementById(id);
const red = '#dc394d',
  green = '#00937a',
  blue = '#2458d3',
  grey = '#72849b',
  amber = '#b76a00',
  purple = '#7754b8';
const fmt = (v, n = 2) =>
  Number.isFinite(v)
    ? v.toLocaleString('zh-CN', { minimumFractionDigits: n, maximumFractionDigits: n })
    : '—';
const pct = (v) => (Number.isFinite(v) ? (v > 0 ? '+' : '') + fmt(100 * v) + '%' : '—');
const unit = (v) =>
  !Number.isFinite(v)
    ? '—'
    : Math.abs(v) >= 1e8
      ? fmt(v / 1e8) + ' 亿'
      : Math.abs(v) >= 1e4
        ? fmt(v / 1e4) + ' 万'
        : fmt(v, 0);
const tone = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
function el(tag, value, cls = '') {
  const x = document.createElement(tag);
  x.className = cls;
  x.textContent = value;
  return x;
}
function metric(label, value, cls = '') {
  const d = el('div', '', 'metric');
  d.append(el('span', label), el('strong', value, cls));
  return d;
}
function fill(id, nodes) {
  $(id).replaceChildren(...nodes);
}
const charts = {};
function draw(id, option) {
  const c = (charts[id] ??= echarts.init($(id), null, { renderer: 'canvas' }));
  c.setOption(
    { animation: false, textStyle: { fontFamily: 'Segoe UI, Microsoft YaHei, sans-serif' }, ...option },
    true,
  );
  return c;
}
new ResizeObserver(() =>
  Object.entries(charts).forEach(([k, c]) => {
    if ($(k).offsetWidth) c.resize();
  }),
).observe(document.body);
async function api(path, signal) {
  if (window.Edition) return Edition.request(path, signal);
  const r = await fetch('/api/' + path, { signal });
  const d = await r.json();
  if (!r.ok) throw Error(typeof d.detail === 'string' ? d.detail : '请输入有效的 A 股代码。');
  return d;
}
let data,
  seq = 0,
  req,
  period = 'D',
  code = Workspace.current(),
  locked = null,
  focusIndex,
  news = [];
const active = new Set(['MA', 'BOLL', 'MACD']);
const params = new URLSearchParams(location.search);
if (/^\d{6}$/.test(params.get('code'))) code = params.get('code');
let watch = ['300750', '600519', '000001', '002594', '601318'];
try {
  const saved = JSON.parse(localStorage.getItem('stocks.v3'));
  if (Array.isArray(saved)) watch = saved.filter((k) => /^\d{6}$/.test(k));
} catch {}
const watchData = new Map();
function status(msg) {
  $('status').textContent = msg;
}
function quoteFor(d) {
  const s = d.snapshot;
  if (!s || d.tickMeta?.status === '断源存档' || d.tickMeta?.status === '核验存档') return null;
  const date = s.time.slice(0, 10),
    last = d.rows.at(-1);
  if (date !== d.server.slice(0, 10) || date < last.t.slice(0, 10)) return null;
  if (d.period !== 'D' && last.isClosed && s.time.slice(0, 16) < last.t) return null;
  return s;
}
function summary() {
  const rows = data.rows,
    r = rows.at(-1),
    s = data.snapshot;
  const same = s?.time.slice(0, 10) === r.t.slice(0, 10);
  const current = quoteFor(data);
  const remote = data.cloud && !s;
  const firstToday = rows.find(x=>x.t.slice(0,10)===r.t.slice(0,10));
  const previousClose = remote && period !== 'D' && (firstToday !== rows[0] || firstToday.t.endsWith('09:31'))
    ? firstToday.previous : null;
  const price = current ? s.price : r.c,
    prev = current || same ? s.prev : period === 'D' ? r.ref || r.previous : previousClose;
  $('rawLink').href = Workspace.url('intel', code);
  $('name').textContent = data.name;
  $('code').textContent = code;
  $('price').textContent = fmt(price);
  $('change').textContent =
    prev > 0 ? (price > prev ? '+' : '') + fmt(price - prev) + '  ' + pct(price / prev - 1) : '';
  $('price').parentNode.className = 'quote ' + (prev ? tone(price - prev) : '');
  $('star').textContent = watch.includes(code) ? '★' : '☆';
  $('star').setAttribute('aria-label', watch.includes(code) ? '移出自选' : '加入自选');
  const liveDay = current && period === 'D';
  const values = liveDay ? { o: s.opening, h: s.high, l: s.low, v: s.volume, amount: s.amount } : r;
  const bar = period === 'D' ? (liveDay && !window.Edition ? '今日' : '') : '本柱';
  fill('numbers', [
    metric(bar + '开盘', fmt(values.o)),
    metric(bar + '最高', fmt(values.h), 'up'),
    metric(bar + '最低', fmt(values.l), 'down'),
    metric(remote && !prev ? '上根收盘' : '昨收', fmt(prev ?? r.previous)),
    metric(bar + '成交量', values.v == null ? '—' : unit(values.v) + '股'),
    ...(remote ? [
      metric('振幅' + (period==='D' ? '' : '（本柱）'), r.previous ? pct((r.h-r.l)/r.previous).replace('+','') : '—'),
      metric('前20期均量比', r.ratio != null ? fmt(r.ratio)+' 倍' : '—'),
      metric('偏离 MA20', r.ma20 ? pct(price/r.ma20-1) : '—', tone(price-r.ma20)),
    ] : [
    metric(bar + '成交额', unit(values.amount ?? (period === 'D' && same ? s.amount : null))),
    metric('日换手率', (current || same) && s.turnover != null ? fmt(s.turnover) + '%' : '—'),
    metric('涨停 / 跌停', current || same ? fmt(s.upper) + ' / ' + fmt(s.lower) : '—'),
    ]),
  ]);
  const chartStatus =
    (r.isClosed ? '图表截至 ' : '形成中 · 周期结束 ') + data.asof + ' · ' + data.meta.status;
  const tickStale = data.tickMeta?.status === '断源存档';
  const quoteStatus = window.Edition ? (s ? '存档快照 ' + s.time : '采集于 ' + data.observedAt) : current
    ? '腾讯快照 ' + s.time.slice(5) + ' · 报价距抓取约 ' + s.ageSeconds + ' 秒 · ' + data.tickMeta.status
    : tickStale
      ? '快照断源 · 显示图表价格'
      : !s
        ? '快照缺失 · 显示图表价格'
        : '显示图表价格';
  const liveLabel = window.Edition ? data.source : current
    ? '报价 ' +
      s.time.slice(11, 19) +
      (s.ageSeconds > 180 && s.time.slice(11, 16) < '15:00' ? ' · 报价延迟' : '')
    : quoteStatus;
  status(liveLabel + ' · ' + chartStatus);
  $('status').title = quoteStatus + ' / ' + chartStatus;
  $('status').className = tickStale || data.meta.status === '断源存档' ? 'stale' : '';
  $('source').textContent =
    data.source +
    ' · ' +
    data.asof +
    ' · ' +
    data.adjustment +
    ' · ' +
    data.meta.status +
    (r.isClosed ? ' · 已收盘' : ' · 形成中，采集于 ' + data.observedAt.slice(11, 19));
  $('source').title = '抓取于 ' + data.meta.fetched;
}
function legendFields() {
  const arr = [];
  if (active.has('MA')) arr.push(['ma5', 'MA5', amber], ['ma10', 'MA10', blue], ['ma20', 'MA20', purple]);
  if (active.has('BOLL')) {
    if (!active.has('MA')) arr.push(['ma20', '中轨', purple]);
    arr.push(['upper', '上轨', '#65758d'], ['lower', '下轨', '#65758d']);
  }
  return arr;
}
function inspect(i) {
  if (!data?.rows[i]) return;
  focusIndex = i;
  if (locked === i && new URLSearchParams(location.search).get('bar') !== data.rows[i].t) rememberMarket();
  const r = data.rows[i],
    bits = [el('b', r.t + (r.isClosed ? '' : ' · 形成中'))];
  for (const [l, k] of [
    ['开', 'o'],
    ['高', 'h'],
    ['低', 'l'],
    ['收', 'c'],
    ['量', 'v'],
  ]) {
    const s = el('span', l + ' ');
    s.append(el('b', k === 'v' ? unit(r[k]) + '股' : fmt(r[k]), k === 'c' ? tone(r.c - r.o) : ''));
    bits.push(s);
  }
  if (r.events.length) bits.push(el('b', r.events.join(' · ')));
  fill('inspect', bits);
  $('release').hidden = locked == null;
  $('askBar').textContent = locked == null ? '解读最新一根' : '解读所选 K 线';
  const linked = locked === i ? news.filter((n) => n.bar === r.t) : [];
  const details = [];
  if (locked === i && r.events.includes('放量'))
    details.push(el('p', '成交量是前 20 根均量的 ' + fmt(r.ratio) + ' 倍，达到 2 倍标记线。'));
  if (locked === i && r.events.some((v) => v.includes('停')))
    details.push(el('p', '当日快照按限价核对，历史标记按参考价估算。'));
  for (const n of linked) {
    const link = el('a', n.at.slice(5, 16).replace('T', ' ') + '　' + n.title + ' ↗');
    link.href = n.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    details.push(link);
  }
  $('focusEvent').hidden = !details.length;
  fill('focusEvent', details);
  $('markerKey').hidden = !$('events').checked;
  const fields = legendFields();
  if (active.has('MACD'))
    fields.push(['dif', 'DIF', blue], ['dea', 'DEA', amber], ['hist', 'MACD', r.hist >= 0 ? red : green]);
  if (active.has('RSI')) fields.push(['rsi', 'RSI14', purple]);
  fill(
    'legend',
    fields.map(([k, l, color]) => {
      const s = el('span', l + ' ' + fmt(r[k]));
      s.style.color = color;
      return s;
    }),
  );
}
$('expandMetrics').onclick = () => {
  const enabled = $('numbers').classList.toggle('moreMetrics');
  $('expandMetrics').setAttribute('aria-expanded', String(enabled));
  $('expandMetrics').textContent = enabled ? '收起行情 ▴' : '更多行情 ▾';
};
$('askBar').onclick = () => {
  const r = data.rows[locked ?? data.rows.length - 1];
  Workspace.ask(code, data.name + ' ' + r.t + ' 的量价表现如何？', {
    kind: 'market',
    stamp: r.t,
    period,
    base: r.c,
  });
};
$('release').onclick = () => {
  unlock();
  charts.chart.dispatchAction({ type: 'hideTip' });
  charts.chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
  inspect(data.rows.length - 1);
};
function unlock() {
  locked = null;
  if (data && new URLSearchParams(location.search).has('bar')) rememberMarket();
  $('askBar').textContent = '解读最新一根';
  $('release').hidden = true;
  $('focusEvent').hidden = true;
  $('hint').textContent = '滚轮缩放 · 拖动平移 · 点击锁定';
}
function plot(preserve = false) {
  const rows = data.rows,
    minute = period === '1',
    labels = rows.map((r) => r.t);
  const sub = ['MACD', 'RSI'].filter((k) => active.has(k)),
    count = sub.length + 2;
  const old = preserve && charts.chart?.getOption().dataZoom?.[0];
  const height = $('chart').clientHeight,
    low = height - 54;
  const panel = Math.floor((height - 72) * (count === 2 ? 0.24 : count === 3 ? 0.2 : 0.174));
  const first = low - panel * (count - 1) - 10;
  const grid = Array.from({ length: count }, (_, i) => ({
    top: i ? first + 10 + (i - 1) * panel : 12,
    height: i ? panel - 12 : first - 14,
    left: 10,
    right: 65,
    outerBoundsMode: 'none',
  }));
  const lineColor = '#e9eef6';
  const xAxis = grid.map((_, i) => ({
    type: 'category',
    data: labels,
    gridIndex: i,
    boundaryGap: !minute,
    axisLine: { lineStyle: { color: lineColor } },
    axisTick: { show: false },
    axisLabel: {
      show: i === count - 1,
      hideOverlap: true,
      color: grey,
      fontSize: 11,
      formatter: (v) => (minute ? v.slice(11) : period === 'D' ? v.slice(5) : v.slice(5)),
    },
    axisPointer: { label: { show: false } },
  }));
  const yAxis = grid.map((_, i) => ({
    type: 'value',
    gridIndex: i,
    position: 'right',
    scale: true,
    splitNumber: i ? 2 : 5,
    min: i === 1 || (i > 1 && sub[i - 2] === 'RSI') ? 0 : undefined,
    max: i > 1 && sub[i - 2] === 'RSI' ? 100 : undefined,
    axisLabel: {
      color: grey,
      fontSize: 11,
      hideOverlap: true,
      formatter: (v) => (i === 1 ? unit(v) : fmt(v, i ? 1 : 2)),
    },
    splitLine: { lineStyle: { color: lineColor } },
    axisPointer: { show: !i, label: { precision: 2, backgroundColor: blue } },
  }));
  const series = [];
  function line(key, name, color, i = 0, dashed = false) {
    series.push({
      type: 'line',
      name,
      xAxisIndex: i,
      yAxisIndex: i,
      data: rows.map((r) => r[key]),
      showSymbol: false,
      lineStyle: { color, width: 1.45, type: dashed ? 'dashed' : 'solid' },
      itemStyle: { color },
      silent: true,
    });
  }
  const marks = [];
  if ($('events').checked)
    rows.forEach((r, i) => {
      if (r.events.length)
        marks.push({
          name: r.events.join(' '),
          coord: [i, minute ? r.c : r.h],
          value: r.events.includes('放量')
            ? '量'
            : r.events.includes('资讯')
              ? '讯'
              : r.events[0].includes('涨')
                ? '涨'
                : '跌',
          itemStyle: { color: r.events.includes('放量') ? amber : r.events.includes('资讯') ? blue : purple },
        });
    });
  const marker = {
    symbol: 'circle',
    symbolSize: 8,
    symbolOffset: [0, -7],
    data: marks,
    label: { show: false },
    itemStyle: { borderColor: '#fff', borderWidth: 1 },
  };
  series.push(
    minute
      ? {
          name: '分时价',
          type: 'line',
          data: rows.map((r) => r.c),
          lineStyle: { color: blue, width: 1.8 },
          symbol: 'circle',
          showSymbol: true,
          showAllSymbol: true,
          symbolSize: 3,
          itemStyle: { color: blue },
          areaStyle: { color: '#eaf2ff' },
          markPoint: marker,
        }
      : {
          name: 'K 线',
          type: 'candlestick',
          data: rows.map((r) => [r.o, r.c, r.l, r.h]),
          itemStyle: {
            color: red,
            color0: green,
            borderColor: red,
            borderColor0: green,
            borderColorDoji: grey,
          },
          barMaxWidth: 18,
          markPoint: marker,
        },
  );
  for (const [key, name, color] of legendFields())
    line(key, name, color, 0, ['upper', 'lower'].includes(key));
  function bars(key, name, i) {
    series.push({
      name,
      type: 'bar',
      xAxisIndex: i,
      yAxisIndex: i,
      barMaxWidth: 16,
      data: rows.map((r) => ({
        value: r[key],
        itemStyle: {
          color: i === 1 && r.c === r.o ? grey : (i === 1 ? r.c > r.o : r[key] >= 0) ? red : green,
          opacity: i === 1 ? 0.7 : 0.9,
        },
      })),
    });
  }
  bars('v', '成交量', 1);
  sub.forEach((key, j) => {
    if (key === 'MACD') {
      bars('hist', 'MACD', j + 2);
      line('dif', 'DIF', blue, j + 2);
      line('dea', 'DEA', amber, j + 2);
    } else line('rsi', 'RSI14', purple, j + 2);
  });
  const zoom = {
    xAxisIndex: grid.map((_, i) => i),
    start: old ? old.start : 0,
    end: old ? old.end : 100,
    minValueSpan: Math.min(8, rows.length - 1),
    filterMode: 'filter',
  };
  const chart = draw('chart', {
    grid,
    xAxis,
    yAxis,
    series,
    axisPointer: { link: [{ xAxisIndex: 'all' }], triggerOn: 'mousemove|click' },
    tooltip: {
      trigger: 'axis',
      showContent: false,
      axisPointer: { type: 'cross', lineStyle: { color: '#6583ad' } },
    },
    graphic: ['成交量', ...sub].map((x, i) => ({
      type: 'text',
      left: 13,
      top: grid[i + 1].top,
      style: { text: x, fill: grey, font: '11px sans-serif' },
    })),
    dataZoom: [
      { ...zoom, type: 'inside', throttle: 45 },
      {
        ...zoom,
        type: 'slider',
        height: 19,
        bottom: 5,
        showDetail: false,
        brushSelect: false,
        borderColor: '#dde5f2',
        fillerColor: '#2055d521',
      },
    ],
  });
  chart.off('updateAxisPointer');
  chart.on('updateAxisPointer', (ev) => {
    if (locked == null && ev.axesInfo?.length) inspect(ev.axesInfo.find((a) => a.axisDim === 'x')?.value);
  });
  const zr = chart.getZr();
  zr.off('click');
  zr.off('dblclick');
  zr.off('globalout');
  zr.on('click', (e) => {
    if (e.offsetY > low || e.offsetX > chart.getWidth() - 65) return;
    const i = chart.convertFromPixel({ xAxisIndex: 0 }, e.offsetX);
    if (!rows[i]) return;
    if (locked === i) {
      unlock();
      return;
    }
    locked = i;
    inspect(i);
    $('hint').textContent = '已锁定 ' + rows[i].t + ' · 双击解锁';
  });
  zr.on('dblclick', unlock);
  zr.on('globalout', () => {
    if (locked == null) inspect(rows.length - 1);
  });
  inspect(locked ?? rows.length - 1);
}
$('chart').onkeydown = (e) => {
  if (!data || !['ArrowLeft', 'ArrowRight', 'Escape'].includes(e.key)) return;
  e.preventDefault();
  if (e.key === 'Escape') {
    unlock();
    inspect(data.rows.length - 1);
    return;
  }
  locked = Math.min(data.rows.length - 1, Math.max(0, focusIndex + (e.key === 'ArrowLeft' ? -1 : 1)));
  inspect(locked);
  $('hint').textContent = '已锁定 · Esc 解锁';
  charts.chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: locked });
};
function basic(x, series, percent = false) {
  return {
    grid: { top: 36, bottom: 26, left: 8, right: 10, containLabel: true },
    legend: { top: 0, left: 0, icon: 'roundRect', itemWidth: 14, itemHeight: 4, textStyle: { color: grey } },
    tooltip: {
      trigger: 'axis',
      confine: true,
      renderMode: 'richText',
      valueFormatter: (v) => (percent ? pct(v) : fmt(v)),
    },
    xAxis: {
      type: 'category',
      data: x,
      axisTick: { show: false },
      axisLine: { show: false },
      axisLabel: { color: grey, hideOverlap: true, fontSize: 10 },
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLabel: {
        color: grey,
        fontSize: 10,
        formatter: (v) => (percent ? fmt(100 * v, 0) + '%' : fmt(v, 1)),
      },
      splitLine: { lineStyle: { color: '#edf1f8' } },
    },
    series,
  };
}
function curve(name, values, color) {
  return { name, type: 'line', data: values, showSymbol: false, color, lineStyle: { width: 2 } };
}
function compare() {
  const m = data.metrics,
    rows = data.rows.filter((r) => r.index != null);
  fill('stats', [
    metric('区间收益', pct(m.change), tone(m.change)),
    metric('年化波动', pct(m.volatility).replace('+', '')),
    metric('最大回撤', pct(m.drawdown).replace('+', '')),
    metric('超额收益', pct(m.excess), tone(m.excess)),
  ]);
  $('compareLabel').textContent =
    rows.length > 1
      ? '沪深 300 · ' +
        data.benchmark.source +
        ' · ' +
        data.benchmark.meta.status +
        ' · ' +
        rows.length +
        ' 个共同点'
      : '缺少同期指数，暂停比较';
  $('compare').hidden = rows.length < 2;
  if (rows.length < 2) return;
  draw(
    'compare',
    basic(
      rows.map((r) => r.t.slice(5)),
      [
        curve(
          data.name,
          rows.map((r) => r.c / rows[0].c - 1),
          blue,
        ),
        curve(
          '沪深 300',
          rows.map((r) => r.index / rows[0].index - 1),
          amber,
        ),
      ],
      true,
    ),
  );
}
function table() {
  $('total').textContent = data.rows.length + ' 条 · ' + data.source;
  fill(
    'details',
    [...data.rows].reverse().map((r) => {
      const tr = el('tr', '');
      [r.t, fmt(r.o), fmt(r.h), fmt(r.l), fmt(r.c), fmt(r.v, 0), r.events.join(' / ')].forEach((v) =>
        tr.append(el('td', v)),
      );
      return tr;
    }),
  );
}

function funds(f) {
  const latest = f.rows.at(-1),
    small = f.rows.slice(-10);
  $('flowDate').textContent = latest.date + ' · ' + f.meta.status;
  $('flowDate').classList.toggle('stale', f.meta.status.includes('存档'));
  fill('flowInfo', [el('span', '主力净流入  '), el('strong', unit(latest.main) + '元', tone(latest.main))]);
  $('flowChart').hidden = false;
  const option = basic(
    small.map((r) => r.date.slice(5)),
    [
      {
        type: 'bar',
        name: '主力净额（亿元）',
        data: small.map((r) => ({ value: r.main / 1e8, itemStyle: { color: r.main >= 0 ? red : green } })),
      },
    ],
  );
  draw('flowChart', option);
  $('flowLabel').textContent =
    '超大单 ' +
    unit(latest.xl) +
    '元 · 大单 ' +
    unit(latest.large) +
    '元  /  ' +
    f.source +
    ' · 采集于 ' +
    f.meta.fetched.slice(0, 16).replace('T', ' ');
}
function article(item) {
  const a = el('a', item.title, 'newsLink');
  a.href = item.url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.title = item.proof;
  const sub = el('small', item.at.slice(5, 16).replace('T', ' ') + ' · ' + item.source + '  ');
  const tag = el(
    'b',
    item.tag +
      ' ' +
      (item.pos.length + item.neg.length
        ? fmt(item.score, 1) + ' · ' + [...item.pos, ...item.neg].join(' / ')
        : ''),
    tone(item.score),
  );
  sub.append(tag);
  a.append(sub);
  const wrapper = el('div', '', 'newsRow');
  wrapper.append(a);
  const ix = data.rows.findIndex((r) => r.t === item.bar && r.events.includes('资讯'));
  if (ix >= 0) {
    const seek = el('button', '定位 ' + item.bar + ' ↗', 'seek');
    seek.onclick = () => {
      if (!data || data.rows[ix]?.t !== item.bar) return;
      charts.chart.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
      locked = ix;
      inspect(ix);
      $('hint').textContent = '已锁定 ' + item.bar + ' · Esc 解锁';
      charts.chart.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: ix });
      $('chart').focus({ preventScroll: true });
      $('chart').scrollIntoView({ block: 'center' });
    };
    wrapper.append(seek);
  } else wrapper.append(el('small', '未匹配到已收盘的可见周期', 'note'));
  return wrapper;
}
function spark(values) {
  const lo = Math.min(...values),
    hi = Math.max(...values),
    ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'),
    line = document.createElementNS(ns, 'polyline');
  svg.setAttribute('viewBox', '0 0 80 30');
  line.setAttribute(
    'points',
    values
      .map((v, i) => (i * 80) / (values.length - 1 || 1) + ',' + (27 - (24 * (v - lo)) / (hi - lo || 1)))
      .join(' '),
  );
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', values.at(-1) >= values[0] ? red : green);
  line.setAttribute('stroke-width', '1.8');
  svg.append(line);
  return svg;
}
function watchlist() {
  const items = watch.map((k) => {
    const b = el('button', '', 'watchItem' + (k === code ? ' on' : ''));
    b.onclick = () => {
      Workspace.select(k);
      load(k);
    };
    const d = watchData.get(k);
    if (!d) {
      b.textContent = k + ' · ' + (d === null ? '暂无行情' : '读取中…');
      return b;
    }
    const r = d.rows.at(-1),
      tick = quoteFor(d),
      price = tick?.price ?? r.c,
      base = tick?.prev ?? r.ref ?? r.previous;
    const change = base ? price / base - 1 : null;
    const title = el('span', d.name);
    title.append(el('small', k));
    b.title = (tick?.time ?? r.t) + ' · ' + d.meta.status + ' · 近20日收盘价';
    b.append(title, spark(d.rows.map((v) => v.c)), el('b', fmt(price)), el('em', pct(change), tone(change)));
    return b;
  });
  fill('watch', items.length ? items : [el('p', '点击股票名称旁的星标加入自选。', 'note')]);
}
async function updateWatch() {
  watchlist();
  await Promise.all(
    watch
      .filter((k) => k !== code || period !== 'D')
      .map(async (k) => {
        try {
          watchData.set(k, await api('watch?code=' + k));
        } catch {
          watchData.set(k, null);
        }
        watchlist();
      }),
  );
}
$('star').onclick = () => {
  watch = watch.includes(code) ? watch.filter((k) => k !== code) : [code, ...watch];
  try {
    localStorage.setItem('stocks.v3', JSON.stringify(watch));
  } catch {}
  summary();
  updateWatch();
};
async function load(next = code, p = period, auto = false) {
  const id = ++seq;
  if (next !== code || Workspace.current() !== next) {
    code = next;
    data = null;
    Workspace.sync(next);
    history.replaceState({}, '', Workspace.url('market', next));
  }
  req?.abort();
  req = new AbortController();
  const signal = req.signal;
  if (!auto) {
    $('error').hidden = true;
    $('content').hidden = true;
    status('读取 ' + next + ' 行情…');
  }
  try {
    const feed=window.Edition?.online ? Edition.headlines(next).catch(()=>null) : null;
    const d = await api('market?code=' + next + '&period=' + p + '&limit=' + $('window').value, signal);
    if (seq !== id) return;
    code = next;
    period = p;
    data = d;
    news = [];
    const searchParams = new URLSearchParams(location.search);
    const stamp =
      searchParams.get('code') === code && searchParams.get('period') === period
        ? searchParams.get('bar')
        : null;
    unlock();
    const ix = stamp ? d.rows.findIndex((r) => r.t === stamp) : -1;
    if (ix >= 0) {
      locked = ix;
      $('hint').textContent = '已锁定 ' + stamp + ' · Esc 解锁';
    }
    rememberMarket();
    $('content').hidden = false;
    $('error').hidden = true;
    $('window').disabled = p === '1';
    document.querySelectorAll('[data-p]').forEach((b) => b.classList.toggle('on', p === b.dataset.p));
    if(window.Edition) {
      const sample=Object.hasOwn(window.marketCatalog,code);
      $('flowInfo').closest('section').hidden = !sample;
      $('news').closest('section').hidden = !sample && !Edition.online;
      $('rawLink').hidden=!Edition.online;
      $('rawLink').href=Workspace.url('intel',code);
      $('news').nextElementSibling.textContent=d.cloud?'按标题识别事件，点击标题查看原文。':'历史存档，日期和行情以各自标注为准。';
      const notes=document.querySelectorAll('#board details.card p');
      const stamp=Edition.online?'云端连接中断，已改用这只股票的历史快照。':'离线查看八只股票的历史快照。';
      notes[0].textContent='价格以人民币计，不复权。红柱表示收盘高于开盘，绿柱表示低于开盘，灰柱表示持平。'+
        (d.cloud?'日线在收盘后更新，分时与分钟线按需查询。公告与报道按个股获取。资金流与固定复盘只提供八只样本的历史存档。':stamp+'行情和资讯使用存档时间，不随市场更新。');
      notes[2].textContent='日成交量达到前 20 日均量的两倍时标记放量。'+(d.cloud?
        '日线蓝点为已对齐的资讯。没有明确时分的公告及 15:00 起发布的消息，归入下一根有效日线。放量与资讯重合时优先显示金点。':
        '历史涨跌停候选按参考价或前收盘估算，需核对特殊交易规则。蓝点为历史资讯。');
      Edition.label(d);
      const panel=$('compare').closest('section');
      if (!sample) $('watch').closest('section').after(panel);
      else $('details').closest('section').before(panel);
      if (d.cloud) $('markerKey').innerHTML = p==='D' ? '● 资讯　<span>● 放量</span>' : '';
      else $('markerKey').innerHTML = '● 资讯　<span>● 放量</span>　<b>● 涨跌停候选</b>';
    }
    $('flowInfo').textContent = '加载中…';
    $('flowLabel').textContent = '';
    $('flowDate').textContent = '';
    $('flowChart').hidden = true;
    $('news').textContent = '加载中…';
    if (auto || !watchData.size) updateWatch();
    if (period === 'D') watchData.set(code, { ...d, rows: d.rows.slice(-20) });
    summary();
    watchlist();
    plot(auto);
    compare();
    table();
    Object.values(charts).forEach((c) => {
      if (c.getDom().offsetWidth) c.resize();
    });
    if (d.cloud) {
      function attach(r){
        if(id!==seq||signal.aborted)return;
        const missing=!r || r.sources.some(x=>!x.ok);
        const nodes=[];
        if(missing){
          const b=el('button','重试资讯');
          b.onclick=()=>{b.disabled=true;Edition.headlines(code,true).then(attach,()=>attach(null))};
          nodes.push(el('small','部分资讯暂不可用。','note'),b);
        }
        if(r && r.code===code){
          for(const row of d.rows)row.events=row.events.filter(x=>x!=='资讯');
          news=r.items.map(x=>({...x,bar:p==='D'&&r.asof===d.asof?x.day:null,proof:x.source,tag:x.topic,pos:[],neg:[],score:0}));
          for(const item of news){
            const row=d.rows.find(x=>x.t===item.bar);
            if(row&&!row.events.includes('资讯'))row.events.push('资讯');
          }
          if(p==='D'){plot(true);table()}
          for(const item of news.slice(0,6)){
            if(item.bar&&d.rows.some(x=>x.t===item.bar)){nodes.push(article(item));continue}
            const a=el('a',item.title,'newsLink');
            a.href=item.url;a.target='_blank';a.rel='noopener noreferrer';
            a.append(el('small',item.at+' · '+item.kind+' · '+item.topic));nodes.push(a);
          }
        }
        fill('news',nodes.length?nodes:[el('small','暂无可核验的资讯。')]);
      }
      feed.then(attach);
    }
    if (window.Edition && !Object.hasOwn(window.marketCatalog,code)) return;
    api('flows?code=' + code, signal)
      .then((r) => {
        if (id === seq) {
          funds(r);
          charts.flowChart.resize();
        }
      })
      .catch((e) => {
        if (id === seq) $('flowInfo').textContent = e.message;
      });
    if(d.cloud)return;
    api('news?code=' + code + '&period=' + period + '&limit=' + $('window').value, signal)
      .then((r) => {
        if (id !== seq) return;
        news = r.items;
        for (const item of news) {
          const time = item.at.slice(0, 16).replace('T', ' ');
          if (time.slice(0, 10) < d.rows[0].t.slice(0, 10)) continue;
          const row = d.rows.find((x) => {
            const end = (period === 'D' ? x.t + ' 15:00' : x.t) + ':00';
            return (
              x.t === item.bar &&
              end >= item.at.slice(0, 19).replace('T', ' ') &&
              end <= d.server.slice(0, 19).replace('T', ' ')
            );
          });
          if (row) {
            item.bar = row.t;
            if (!row.events.includes('资讯')) row.events.push('资讯');
          }
        }
        fill('news', [
          el(
            'small',
            '东方财富 · ' + r.meta.status + ' · ' + r.meta.fetched.slice(5, 16).replace('T', ' '),
            'note',
          ),
          ...news.map(article),
        ]);
        plot(true);
        table();
      })
      .catch((e) => {
        if (id === seq) $('news').textContent = e.message;
      });
  } catch (e) {
    if (id !== seq) return;
    if (!auto) {
      data = null;
      $('content').hidden = true;
    }
    $('error').hidden = false;
    $('error').textContent = next + ' · ' + e.message + (auto ? ' 保留上次结果。' : '');
    status('刷新失败');
    const retry = el('button', '重试');
    retry.onclick = () => load(next, p);
    $('error').append(retry);
    if (data && !auto) {
      const recover = el('button', '返回 ' + data.name);
      recover.onclick = () => {
        code = data.code;
        period = data.period;
        $('content').hidden = false;
        $('error').hidden = true;
        $('window').disabled = period === '1';
        const limit = Workspace.get('market.' + code)?.limit;
        if (limit) $('window').value = limit;
        rememberMarket();
        summary();
        Object.values(charts).forEach((c) => {
          if (c.getDom().offsetWidth) c.resize();
        });
      };
      $('error').append(recover);
    }
    if (!auto) {
      code = next;
      period = p;
    }
  }
}
Workspace.onPick((k) => {
  if (!$('lab').hidden) {
    location.assign(Workspace.url(window.Edition && !Object.hasOwn(window.marketCatalog,k) ? 'market' : 'replay', k));
    return;
  }
  load(k);
});
$('reload').onclick = () => {
  load();
  updateWatch();
};
$('window').onchange = () => load();
$('periods').onclick = (e) => {
  if (e.target.dataset.p) load(code, e.target.dataset.p);
};
$('reset').onclick = () => {
  unlock();
  plot();
};
$('events').onchange = () => {
  rememberMarket();
  plot(true);
};
$('indicators').onclick = (e) => {
  if (e.target.tagName !== 'BUTTON') return;
  const k = e.target.textContent;
  if (active.has(k)) active.delete(k);
  else active.add(k);
  e.target.classList.toggle('on', active.has(k));
  e.target.setAttribute('aria-pressed', active.has(k));
  rememberMarket();
  plot(true);
};
$('csv').onclick = () => {
  const keys = [
    't',
    'barEnd',
    'isClosed',
    'o',
    'h',
    'l',
    'c',
    'v',
    'ma5',
    'ma10',
    'ma20',
    'upper',
    'lower',
    'dif',
    'dea',
    'hist',
    'rsi',
    'index',
  ];
  const lines = [
    ['code', 'source', 'period', 'observedAt', 'status', 'adjustment', 'volumeUnit', ...keys].join(','),
    ...data.rows.map((r) =>
      [
        code,
        data.source,
        period,
        data.meta.fetched,
        data.meta.status,
        data.adjustment,
        data.volumeUnit,
        ...keys.map((k) => r[k]),
      ].join(','),
    ),
  ];
  const a = el('a', '');
  a.href = URL.createObjectURL(new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv' }));
  a.download = code + '-' + period + '.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
let replayStock, replayRequest;
function rememberMarket() {
  const prefs = {
    period,
    limit: $('window').value,
    ind: [...active].join(','),
    events: $('events').checked ? '1' : '0',
    bar: data?.rows[locked]?.t,
  };

  Workspace.save('market.' + code, prefs);
  const target = Workspace.url($('lab').hidden ? 'market' : 'replay', code);
  const dest = new URL(target, location.href);
  if (!$('lab').hidden && $('cases').value) dest.searchParams.set('case', $('cases').value);
  history.replaceState({}, '', dest);
  if (!$('lab').hidden && replayStock) {
    Workspace.sync(replayStock.code, replayStock.name);
    $('back').textContent = '返回' + replayStock.name + '行情';
  } else Workspace.sync(code, data?.name);
}
async function showLab(open) {
  $('lab').hidden = !open;
  $('board').hidden = open;
  Workspace.active(open ? 'replay' : 'market');
  $('askReplay').disabled = true;
  replayRequest?.abort();
  if (!open) {
    replayStock = null;
    Workspace.sync(code, data?.name);
    if (!data || data.code !== code) load();
    Object.values(charts).forEach((c) => {
      if (c.getDom().offsetWidth) c.resize();
    });
    return;
  }
  $('replayContent').hidden = true;
  const message = $('modelProgress');
  message.hidden = false;
  message.textContent = '正在核对 ' + code + ' 最近五个交易日的预测和实绩…';
  $('back').textContent = '返回' + $('workName').textContent + '行情';
  replayRequest = new AbortController();
  const signal = replayRequest.signal;
  const stock = code;
  try {
    const [recent, archive] = await Promise.allSettled([
      api('replay/recent?code=' + stock, signal),
      api('replay', signal),
    ]);
    if (signal.aborted || $('lab').hidden || stock !== code) return;
    const cases = [
      ...(recent.value || []).filter((r) => r.symbol === code).map((r) => ({ ...r, key: 'day-' + r.anchor })),
      ...(archive.value || [])
        .map((r, i) => ({ ...r, key: 'sample-' + i, index: i }))
        .filter((r) => r.symbol.split('.')[0] === code),
    ];
    if (!cases.length) throw Error(recent.reason?.message || '暂无完整回放，无法用其他股票的样例替代。');
    message.hidden = !!cases[0].daily;
    if (!message.hidden) message.textContent = '暂时无法核对最近五日，以下为本股历史案例。';
    $('replayContent').hidden = false;
    const scale = (r) =>
      ({
        '30m': '30 分钟',
        '1d': '日线',
        '1h': '60 分钟',
        '2h': '120 分钟',
        '15m': '15 分钟',
        '5m': '5 分钟',
      })[r.scale] || '30 分钟';
    fill(
      'cases',
      cases.map((r, i) => {
        const option = el(
          'option',
          r.daily
            ? (i === 0 ? '最近完成 · ' : '') + r.anchor + ' → ' + r.dates.at(-1).slice(5)
            : '历史案例 · ' + scale(r) + ' · ' + r.model,
        );
        option.value = r.key;
        return option;
      }),
    );
    function renderCase() {
      const r = cases.find((c) => c.key === $('cases').value);
      const studyCode = r.symbol.split('.')[0];
      replayStock = { code: studyCode, name: r.name || '宁德时代' };
      Workspace.sync(studyCode, replayStock.name);
      const caseNumber = r.index ?? 0;
      $('askReplay').disabled = false;
      $('askReplay').onclick = () =>
        Workspace.ask(studyCode, (r.name || '宁德时代') + '这次回放比价格持平更准吗？', {
          kind: 'replay',
          case: caseNumber,
          digest: r.digest,
          mode: r.daily ? 'online' : 'fixed',
          model: r.model,
          stamp: r.anchor,
        });
      $('back').textContent = '返回' + replayStock.name + '行情';
      $('caseName').textContent = (r.name || '宁德时代') + ' · ' + r.symbol;
      $('archiveNote').hidden = !!r.daily;
      $('method').textContent = r.daily
        ? '只用 ' + r.anchor + ' 收盘前已知的数据重算预测，再对照随后 5 个交易日的真实收盘价。'
        : r.checks
          ? 'KiT 作者发布的预测路径 · 本地逐日核验并换算为截点实际价格口径'
          : r.folds
            ? '本地计算 · 历史收益、波动和成交量相似度 · 8 个不重叠检验窗口'
            : '本地 KiT 推理 · 训练截止 ' + r.trainThrough + ' · 32 步流匹配采样';
      $('official').hidden = !r.url;
      if (r.url) $('official').href = r.url;
      $('checkTitle').textContent = r.daily
        ? '逐日核对 · 元'
        : r.checks
          ? '收盘收益核验 · ' + r.checks.length + ' 个交易日'
          : r.folds
            ? '滚动检验 · 历史相似窗口'
            : '逐点对照';
      function tr(values, tag = 'td') {
        const row = el('tr', '');
        values.forEach((v) => row.append(el(tag, v)));
        return row;
      }
      fill('checkHead', [
        tr(
          r.checks
            ? ['交易日', '公开样例收益', '独立日线收益', '绝对差（基点）']
            : r.folds
              ? ['输入截止', '窗口结束', '模型误差（元）', '持平误差（元）', '区间覆盖率']
              : ['时点', r.daily ? '组合预测' : '中位数', '实际收盘', '绝对误差'],
          'th',
        ),
      ]);
      fill(
        'checkRows',
        r.checks
          ? r.checks.map((x) =>
              tr([x.date, pct(x.reference), pct(x.daily), fmt(Math.abs(x.reference - x.daily) * 10000, 5)]),
            )
          : r.folds
            ? r.folds.map((x) =>
                tr([
                  x.anchor.slice(0, 10),
                  x.end.slice(0, 10),
                  fmt(x.mae),
                  fmt(x.naive),
                  pct(x.coverage).replace('+', ''),
                ]),
              )
            : r.dates.map((t, i) =>
                tr([
                  t,
                  fmt((r.prediction || r.quantiles[1])[i]),
                  fmt(r.actual[i]),
                  fmt(Math.abs((r.prediction || r.quantiles[1])[i] - r.actual[i])),
                ]),
              ),
      );

      if (r.daily) {
        $('anchor').textContent =
          r.source + ' · ' + r.status + '　巨潮公告 · ' + r.documents + '　实绩截至 ' + r.dates.at(-1);
        fill('replayStats', [
          metric('起点收盘', fmt(r.base) + ' 元'),
          metric('预测涨跌', pct(r.change)),
          metric('实际涨跌', pct(r.realized)),
          metric('末日价差', fmt(Math.abs(r.prediction.at(-1) - r.actual.at(-1))) + ' 元'),
        ]);
        const points = (label, values, color) => ({
          ...curve(label, [r.base, ...values], color),
          showSymbol: true,
          symbol: 'circle',
          symbolSize: 7,
        });
        const baseline = curve('假设价格不变', Array(6).fill(r.base), grey);
        baseline.lineStyle = { type: 'dashed', width: 1.5 };
        const opt = basic(
          [r.anchor, ...r.dates].map((t) => t.slice(5)),
          [points('组合预测', r.prediction, blue), points('实际收盘', r.actual, amber), baseline],
        );
        opt.legend.type = 'scroll';
        opt.yAxis.scale = true;
        draw('fan', opt);
        charts.fan.resize();
      } else {
        $('anchor').textContent =
          '输入截止 ' +
          r.anchor +
          ' · ' +
          r.source +
          ' · ' +
          scale(r) +
          ' · 截点收盘 ' +
          fmt(r.base) +
          ' 元 · ' +
          r.paths.length +
          ' 条路径 · 未来 ' +
          r.dates.length +
          ' 根';
        fill('replayStats', [
          metric('期末收益中位数', pct(r.median)),
          metric('上涨路径占比', pct(r.positive).replace('+', '')),
          metric('期末收益标准差', pct(r.dispersion).replace('+', '')),
          metric('真实期末收益', pct(r.realized)),
        ]);
        const series = r.paths.map((values) => ({
          ...curve('生成路径', values, '#a6bff8'),
          lineStyle: { width: 1, opacity: 0.4 },
          silent: true,
          tooltip: { show: false },
        }));
        const opt = basic(
          r.dates.map((t) => t.slice(5, 16)),
          [
            ...series,
            curve('5% 分位', r.quantiles[0], grey),
            curve('95% 分位', r.quantiles[2], grey),
            curve('中位数', r.quantiles[1], blue),
            curve('真实收盘', r.actual, amber),
          ],
        );
        opt.legend.data = ['生成路径', '5% 分位', '95% 分位', '中位数', '真实收盘'];
        opt.legend.type = 'scroll';
        opt.grid.right = 35;
        draw('fan', opt);
        charts.fan.resize();
      }
      const best =
        r.mae === r.naive ? '两者误差相同' : r.mae < r.naive ? '本次模型误差更小' : '本次持平基线误差更小';
      fill('score', [
        el('strong', best),
        el(
          'span',
          '平均绝对误差　模型 ' +
            r.mae.toFixed(3) +
            ' 元　·　持平 ' +
            r.naive.toFixed(3) +
            ' 元　·　区间覆盖率 ' +
            pct(r.coverage).replace('+', ''),
        ),
      ]);
    }
    const picked = new URLSearchParams(location.search).get('case');
    if (cases.some((r) => r.key === picked)) $('cases').value = picked;
    else if (picked && /^day-/.test(picked)) {
      message.hidden = false;
      message.textContent = '原回放日期已不在窗口内，已切换到可用记录。';
    }
    $('cases').onchange = () => {
      renderCase();
      rememberMarket();
    };
    renderCase();
    rememberMarket();
  } catch (e) {
    if (signal.aborted) return;
    $('replayContent').hidden = true;
    message.hidden = false;
    const retry = el('button', '重新核对');
    retry.onclick = () => showLab(true);
    message.replaceChildren(document.createTextNode(code + ' · ' + e.message + '　'), retry);
  }
}
function routeLab(open, event) {
  if (event?.ctrlKey || event?.metaKey || event?.shiftKey || event?.altKey) return;
  event?.preventDefault();
  if (open === $('lab').hidden) history.pushState({}, '', Workspace.url(open ? 'replay' : 'market', code));
  showLab(open);
  window.scrollTo(0, 0);
}
$('experiment').onclick = (e) => routeLab(true, e);
$('back').onclick = (e) => routeLab(false, e);
$('dashboard').onclick = (e) => {
  if (!replayStock || replayStock.code === code) routeLab(false, e);
};
window.addEventListener('popstate', () => {
  if (new URLSearchParams(location.search).get('code') !== code) location.reload();
  else showLab(location.hash === '#replay');
});
if (window.Edition?.online) $('reload').hidden = false;
if (!window.Edition) setInterval(() => {
  const cn = new Date(Date.now() + 8 * 3600000),
    m = cn.getUTCHours() * 60 + cn.getUTCMinutes();
  if (
    data &&
    !document.hidden &&
    !$('board').hidden &&
    !$('content').hidden &&
    locked == null &&
    cn.getUTCDay() % 6 &&
    ((m >= 570 && m <= 690) || (m >= 780 && m <= 901))
  )
    load(code, period, true);
}, 60000);
if (['1', '5', '15', '30', '60', 'D'].includes(params.get('period'))) period = params.get('period');
if (['20', '60', '120', '240'].includes(params.get('limit'))) $('window').value = params.get('limit');
if (params.has('ind')) {
  active.clear();
  for (const button of $('indicators').children) {
    const enabled = params.get('ind').split(',').includes(button.textContent);
    if (enabled) active.add(button.textContent);
    button.classList.toggle('on', enabled);
    button.setAttribute('aria-pressed', String(enabled));
  }
}
$('events').checked = params.get('events') !== '0';
if (location.hash === '#replay') showLab(true);
else load();
