// Public and offline builds load per-symbol files without a server or cross-origin requests.
window.Edition = (() => {
  const catalog = window.marketCatalog;
  const pending = new Map(), saved = new Map();
  function accept(key, value) {
    saved.set(key, value);
  }
  function sheet(code, period) {
    if (!Object.hasOwn(catalog, code) || !['D','1','5','15','30','60'].includes(period))
      throw Error('本页提供八只股票的收盘存档，请在换股菜单内选择。');
    const key = code + '-' + period;
    if (saved.has(key)) return saved.get(key);
    if (!pending.has(key)) {
      pending.set(key, new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = './data/' + key + '.js';
        script.onload = () => {
          pending.delete(key);
          if (saved.has(key)) resolve(saved.get(key));
          else reject(Error('行情文件校验失败。'));
        };
        script.onerror = () => {
          pending.delete(key);
          reject(Error('行情文件未加载，请检查网络或完整解压看板目录。'));
        };
        document.head.append(script);
      }));
    }
    return pending.get(key);
  }
  async function request(path, signal) {
    const [route, args] = path.split('?');
    const q = new URLSearchParams(args), code = q.get('code'), period = q.get('period');
    if (route === 'replay') return [];
    if (!Object.hasOwn(catalog, code)) throw Error('请从换股菜单选择已收录的八只股票。');
    const stock = catalog[code];
    if (route === 'watch') return stock.watch;
    if (route === 'flows') return stock.flows;
    if (route === 'replay/recent') return stock.replay;
    const full = await sheet(code, period);
    signal?.throwIfAborted();
    if (route === 'news') return structuredClone(full.news);
    const n = period === '1' ? full.rows.length : Number(q.get('limit'));
    return {...full, rows: structuredClone(full.rows.slice(-n)), metrics: full.windows[n]};
  }
  function search(q) {
    return Object.values(catalog).filter(({watch, pinyin}) =>
      watch.code.startsWith(q) || watch.name.includes(q) || pinyin.toLowerCase().startsWith(q.toLowerCase())
    ).map(({watch}) => ({code:watch.code, name:watch.name}));
  }
  function explain(code, focus) {
    const stock = catalog[code];
    const box = document.createElement('dialog');
    box.id = 'reading';
    const heading = document.createElement('h2');
    heading.textContent = stock.watch.name + ' · ' + focus.stamp;
    box.append(heading);
    const write = (str) => {
      const p = document.createElement('p');
      p.textContent = str;
      box.append(p);
    };
    if (focus.kind === 'market') {
      const row = saved.get(code + '-' + focus.period).rows.find(r => r.t === focus.stamp);
      write('开盘 ' + fmt(row.o) + ' 元，收盘 ' + fmt(row.c) + ' 元，较上一周期收盘变动 ' + pct(row.c / row.previous - 1) + '。');
      write('成交量 ' + unit(row.v) + ' 股' + (Number.isFinite(row.ratio) ? '，为前 20 根均量的 ' + fmt(row.ratio) + ' 倍。' : '。'));
      if (row.ma5 != null && row.ma20 != null) write('收盘价相对 MA5 为 ' + pct(row.c / row.ma5 - 1) + '，相对 MA20 为 ' + pct(row.c / row.ma20 - 1) + '。');
      if (row.upper != null) write('布林带上下轨分别为 ' + fmt(row.upper) + ' 元和 ' + fmt(row.lower) + ' 元。');
    } else {
      const r = stock.replay.find(x => x.digest === focus.digest);
      write('模型预计第五个交易日变化 ' + pct(r.change) + '，实际变化 ' + pct(r.realized) + '。');
      write('若每天都用起点收盘价估算，平均绝对误差为 ' + fmt(r.naive,3) + ' 元。模型的平均绝对误差为 ' + fmt(r.mae,3) + ' 元。误差越小，预测越接近实际价格。');
      write('这是用当时可用数据重算的历史案例。单次结果不能证明长期预测能力。');
    }
    const close = document.createElement('button');
    close.textContent = '关闭';
    close.onclick = () => box.close();
    box.addEventListener('close', () => box.remove(), {once:true});
    box.append(close);
    document.body.append(box);
    box.showModal();
  }
  return {accept, request, search, explain};
})();
