// Query one instrument at a time. Local files are limited to the archived examples.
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
  const endpoint = 'https://guanlan-quotes-ashare.bushybetta65.chatgpt.site/v1/';
  const online = location.protocol === 'https:' || location.protocol === 'http:';
  const latest = new Map();
  const feedCache = new Map();
  function headlines(code, force=false) {
    const existing=feedCache.get(code);
    if(!force && existing && Date.now()-existing.at<90000)return existing.promise;
    const promise=query('intel?code='+code).then(data=>{
      if(data.code!==code)throw Error('股票代码不匹配');
      if(!data.sources.every(s=>s.ok))feedCache.delete(code);
      return data;
    }).catch(e=>{feedCache.delete(code);throw e});
    if(feedCache.size>=8)feedCache.delete(feedCache.keys().next().value);
    feedCache.set(code,{at:Date.now(),promise});
    return promise;
  }
  let validatedAt=0,health;
  function coverage(){
    if(!health||Date.now()-validatedAt>60000){
      validatedAt=Date.now();health=query('quality').catch(()=>null);
    }
    return health;
  }
  let labelVersion=0;
  function label(d) {
    const tag = document.querySelector('#board .tag');
    const ticket=++labelVersion;tag.title = '';
    if (!online || !['云端日线','分时查询'].includes(d.meta.status)) {
      tag.textContent = online ? '连接中断 · 历史快照' : '离线 · 历史快照';
      return;
    }
    tag.textContent = '沪深京 A 股';
    coverage().then(s => {
      if (ticket!==labelVersion || !s?.ready || tag.textContent !== '沪深京 A 股') return;
      const day=d.asof.slice(0,10);
      const hint=d.period==='D'?(day<s.asof?'个股日线 '+day.slice(5):s.phase==='pending'?'日线待更新':day>s.asof?'正在同步':''):(day!==s.asof?'日线 '+s.asof.slice(5):'');
      tag.textContent = hint || '沪深京 · ' + s.count + ' 只';
      tag.title = '全市场日线截至 ' + s.asof + '，当日有成交 ' + s.traded + ' 只';
    });
  }
  async function query(path, signal) {
    const timer = AbortSignal.timeout(path.startsWith('experiment?')?16000:11000);
    const res = await fetch(endpoint + path, {
      signal: signal ? AbortSignal.any([timer, signal]) : timer, credentials:'omit',
      referrerPolicy:'no-referrer', cache:'no-store'
    });
    if (!res.ok) throw Error(res.status === 404 ? '暂未收录此代码，请核对股票代码。' : '云端暂时无法返回该周期。');
    return res.json();
  }
  function statistics(rows,period) {
    const first = rows[0].c, last = rows.at(-1).c;
    const matched = rows.filter(row => row.index != null);
    let peak = first, drawdown = 0;
    const changes = [];
    rows.forEach((r,i) => {
      peak = Math.max(peak, r.c);
      drawdown = Math.max(drawdown,1-r.c/peak);
      if(i) changes.push(r.c/rows[i-1].c-1);
    });
    const mean = changes.reduce((a,b)=>a+b,0) / Math.max(1,changes.length);
    const variance = changes.reduce((sum,x)=>sum+(x-mean)**2,0) / Math.max(1,changes.length-1);
    const volatility = changes.length>1 ? Math.sqrt(variance*252*(period==='D'?1:240/Number(period))) : null;
    const excess = matched.length>1 ? matched.at(-1).c/matched[0].c - matched.at(-1).index/matched[0].index : null;
    return {change:last/first-1, drawdown, volatility, excess, matched:matched.length};
  }
  const bench = new Map();
  async function cloud(code,period,limit,signal,watchOnly=false) {
    const key='&period='+period+'&limit='+limit;
    const one=(k,s)=>query('quote?code='+k+key,s);
    if (!watchOnly && (!bench.has(key)||Date.now()-bench.get(key).at>90000))
      bench.set(key,{at:Date.now(),value:one('CSI300').catch(()=>null)});
    const d = await one(code,signal);
    const index=watchOnly?null:await Promise.race([bench.get(key).value,new Promise(resolve=>setTimeout(()=>resolve(null),1500))]);
    if (signal?.aborted) signal.throwIfAborted();
    if (d.code!==code || !d.rows?.length || d.period!==period) throw Error('未取得完整记录。');
    const mapping = new Map((index?.rows||[]).map(x=>[x.t,x.c]));
    for (const r of d.rows) r.index = mapping.get(r.t) ?? null;
    const meta={status:period==='D'?'云端日线':'分时查询',fetched:d.updated};
    const result={...d,meta,cloud:true,adjustment:'不复权',volumeUnit:'股',observedAt:d.updated,history:d.rows.length,
      benchmark:index?{name:'沪深300',source:index.source,meta:{status:meta.status}}:null,
      metrics:statistics(d.rows,period)};
    if (!watchOnly) latest.set(code+'-'+period,result);
    return result;
  }
  async function request(path, signal) {
    const [route, args] = path.split('?');
    const q = new URLSearchParams(args), code = q.get('code'), period = q.get('period');
    if (route === 'replay') return [];
    if (online && (route === 'market' || route === 'watch')) {
      const watchOnly=route==='watch';
      try {
        return await cloud(code,watchOnly?'D':period,watchOnly?20:Number(q.get('limit')),signal,watchOnly);
      } catch(err) {
        if (signal?.aborted) throw err;
        if (!Object.hasOwn(catalog,code)) throw Error(err.message.includes('代码') ? err.message : '该股票当前周期暂不可用，请重试或切换日线。');
      }
    }
    if (!Object.hasOwn(catalog, code)) throw Error(online?'该功能仅提供八只样本股的历史存档。':'离线版提供八只股票，请在联网看板查询其他股票。');
    const stock = catalog[code];
    if (route === 'watch') return stock.watch;
    if (route === 'flows') return stock.flows;
    if (route === 'replay/recent') return stock.replay;
    const full = await sheet(code, period);
    if(route==='market') latest.delete(code+'-'+period);
    signal?.throwIfAborted();
    if (route === 'news') return structuredClone(full.news);
    const n = period === '1' ? full.rows.length : Number(q.get('limit'));
    return {...full, cloud:false,meta:online?{...full.meta,status:'断源存档'}:full.meta, rows: structuredClone(full.rows.slice(-n)), metrics: full.windows[n]};
  }
  async function search(q) {
    if(online) {
      try {return await query('search?q='+encodeURIComponent(q));} catch {}
    }
    return Object.values(catalog).filter(({watch, pinyin}) =>
      watch.code.startsWith(q) || watch.name.includes(q) || pinyin.toLowerCase().startsWith(q.toLowerCase())
    ).map(({watch}) => ({code:watch.code, name:watch.name}));
  }
  function explain(code, focus) {
    const stock = catalog[code];
    const box = document.createElement('dialog');
    box.id = 'reading';
    const heading = document.createElement('h2');
    heading.textContent = (latest.get(code+'-'+focus.period)?.name || stock?.watch.name || code) + ' · ' + focus.stamp;
    box.append(heading);
    const write = (str) => {
      const p = document.createElement('p');
      p.textContent = str;
      box.append(p);
    };
    if (focus.kind === 'market') {
      const row = (latest.get(code + '-' + focus.period) || saved.get(code + '-' + focus.period)).rows.find(r => r.t === focus.stamp);
      write('开盘 ' + fmt(row.o) + ' 元，收盘 ' + fmt(row.c) + ' 元，较上一周期收盘变动 ' + (row.previous ? pct(row.c / row.previous - 1) : '暂无数据') + '。');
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
  return {accept, request, search, explain, online, label, query, headlines};
})();
