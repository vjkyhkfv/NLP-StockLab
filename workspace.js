// Per-tab navigation and completed research. Never cache blind-test answers.
window.Workspace = (() => {
  const el = (id) => document.getElementById(id);
  const root = el('workbar');
  const page = root.dataset.page;
  const edition = window.Edition;
  const standalone = page === 'intel' && location.pathname !== '/intel';
  const params = new URLSearchParams(location.search);
  const samples = {
    300750: '宁德时代',
    '002594': '比亚迪',
    600519: '贵州茅台',
    '000001': '平安银行',
    601318: '中国平安',
    600036: '招商银行',
    688981: '中芯国际',
    920001: '纬达光电',
  };
  const valid = (x) => /^\d{6}$/.test(x);
  const get = (key, fallback = null) => {
    try {
      return JSON.parse(sessionStorage.getItem('work.' + key)) ?? fallback;
    } catch {
      return fallback;
    }
  };
  const save = (key, v) => {
    try {
      sessionStorage.setItem('work.' + key, JSON.stringify(v));
    } catch {}
  };
  const sharedKey = 'stocklab.active.v4';
  function shared() {
    try {
      return JSON.parse(localStorage.getItem(sharedKey)) || {};
    } catch {
      return {};
    }
  }
  let seen = shared().id;
  let current = params.get('code') || params.get('query')?.match(/^\d{6}/)?.[0] || shared().code || '300750';
  if (!valid(current)) current = '300750';
  if (standalone) {
    root.innerHTML =
      '<div class="workinner"><a class="worklogo" href="/">观澜 StockLab</a><a href="http://127.0.0.1:8787/">行情研究台 ↗</a></div>';
    return { sync() {}, get, save, standalone };
  }
  const tools = root.querySelector('.tools');
  root.innerHTML = `<div class="workinner">
    <a class="worklogo"><img width="32" height="32" src="${edition ? './favicon.svg' : '/assets/favicon.svg'}" alt="">观澜 <span>StockLab</span></a>
    <nav aria-label="主导航">
    <a id="agentLink" data-dest="agent">研究 Agent</a>
    <a id="dashboard" data-dest="market">行情</a>
    <a id="intel" data-dest="intel">资讯</a>
    <a id="studyLink" data-dest="study">预测验证</a>
    <a id="experiment" data-dest="replay">模型回放</a></nav>
    <button id="switchStock" title="切换股票  /" aria-haspopup="dialog">
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
    <b id="workName"></b><span id="workCode"></span><span class="changeStock">换股</span></button>
    </div>`;
  if (edition) {
    if (!edition.online) for (const key of ['agentLink','intel','studyLink']) el(key).remove();
    el('dashboard').textContent = '行情看板';
    el('experiment').textContent = '预测复盘';
  }
  if (tools) root.firstElementChild.append(tools);
  const dlg = document.createElement('dialog');
  dlg.id = 'stockPicker';
  dlg.setAttribute('aria-labelledby', 'pickerTitle');
  dlg.innerHTML = `<div class="picktop"><b id="pickerTitle">切换股票</b><button type="button" id="closePicker" aria-label="关闭选股">×</button></div>
  <input id="search" type="search" autofocus autocomplete="off" aria-label="搜索 A 股" placeholder="输入代码、简称或拼音首字母" maxlength="24">
  <div id="pickNote" role="status"></div><div id="stockChoices"></div>`;
  document.body.append(dlg);
  const search = el('search'),
    choices = el('stockChoices');
  let serial = 0,
    focus = -1,
    handler,
    timer;
  function active(key) {
    for (const link of root.querySelectorAll('[data-dest]')) {
      if (link.dataset.dest === key) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }
  function url(key, code) {
    const p = new URLSearchParams({ code });
    if (edition?.online && ['agent','intel','study'].includes(key)) {
      return './agent.html?' + p + (key==='intel'?'#evidence':key==='study'?'#validation':'');
    }
    if (edition && key !== 'replay') key = 'market';
    if (key === 'intel') {
      const last = get('intel.' + code);
      const recent = last?.stock === code && Date.now() - last.at < 120000;
      return '/intel?' + new URLSearchParams(recent ? last.params : { query: code });
    }
    if (key === 'market' || key === 'replay') {
      const prefs = get('market.' + code, {});
      for (const k of ['period', 'limit', 'ind', 'events', 'case', 'bar'])
        if (prefs[k] != null) p.set(k, prefs[k]);
      return (edition ? (page==='agent'?'./?':'?') : '/?') + p + (key === 'replay' ? '#replay' : '');
    }
    const study = get('study.' + code, {});
    const date = /^\d{4}-\d{2}-\d{2}$/.test(study.anchor) ? study.anchor : null;
    if (key === 'study') {
      p.set('mode', study.mode === 'fixed' && date ? 'fixed' : 'online');
      if (study.anchor) p.set('anchor', study.anchor);
    }
    if (key === 'agent') {
      if (date) {
        p.set('anchor', date);
        p.set('mode', study.mode);
      }
      const last = get('resume.' + code);
      if (last && !last.live && Date.now() - last.at < 600000 && last.anchor === (date || null))
        p.set('resume', last.id);
    }
    return '/' + key + '?' + p;
  }
  function sync(code, name) {
    if (!valid(code)) return;
    current = code;
    const recent = get('recent', []);
    const label = name || samples[code] || recent.find((x) => x.code === code)?.name || code;
    el('workName').textContent = label;
    el('workCode').textContent = code === label ? '' : code;
    el('switchStock').setAttribute('aria-label', '切换股票，当前 ' + label + ' ' + code);
    if (name) save('recent', [{ code, name }, ...recent.filter((x) => x.code !== code)].slice(0, 6));
    for (const link of root.querySelectorAll('[data-dest]')) link.href = url(link.dataset.dest, code);
    root.querySelector('.worklogo').href = url('agent', code);
    if (edition) el('experiment').hidden = !Object.hasOwn(window.marketCatalog,code) && location.hash!=='#replay';
    active(page === 'market' && location.hash === '#replay' ? 'replay' : page);
  }
  function select(code, broadcast = true) {
    if (!valid(code)) return;
    for (const key of ['resume', 'study', 'intel', 'selection']) save(key + '.' + code, null);
    const prefs = get('market.' + code, {});
    delete prefs.bar;
    delete prefs.case;
    save('market.' + code, prefs);
    sync(code);
    if (broadcast) {
      seen = crypto.randomUUID();
      try {
        localStorage.setItem(sharedKey, JSON.stringify({ code, id: seen }));
      } catch {}
    }
  }
  function follow() {
    const next = shared();
    if (!valid(next.code) || seen === next.id) return;
    seen = next.id;
    select(next.code, false);
    const target = page === 'market' && location.hash === '#replay' ? 'replay' : page;
    location.replace(url(target, next.code));
  }
  window.addEventListener('storage', (e) => {
    if (e.key === sharedKey) follow();
  });
  let choosePeer = null;
  function pick(code) {
    if (edition && !edition.online && !Object.hasOwn(window.marketCatalog,code)) {
      el('pickNote').textContent = '该代码未收录，请选择列表中的八只股票。';
      return;
    }
    if (choosePeer && code === current) {
      el('pickNote').textContent = '请选择另一只股票进行对比。';
      return;
    }
    const peer = choosePeer;
    if (!valid(code)) return;
    dlg.close();
    if (peer) peer(code);
    else {
      select(code);
      if (handler) handler(code);
      else location.assign(url(page, code));
    }
  }
  function draw(rows, label) {
    focus = -1;
    el('pickNote').textContent = label;
    choices.replaceChildren();
    for (const r of rows) {
      const b = document.createElement('button'),
        name = document.createElement('b'),
        meta = document.createElement('span');
      name.textContent = r.name;
      meta.textContent = r.code;
      b.dataset.code = r.code;
      b.append(name, meta);
      if (r.code === current) {
        const mark = document.createElement('small');
        mark.textContent = '当前';
        b.append(mark);
      }
      b.onclick = () => pick(r.code);
      choices.append(b);
    }
  }
  function defaults() {
    const all = [...get('recent', []), ...Object.entries(samples).map(([code, name]) => ({ code, name }))];
    draw(
      all.filter((r, i) => all.findIndex((x) => x.code === r.code) === i).slice(0, 10),
      edition ? (edition.online ? '输入代码或简称查询沪深京 A 股' : '收盘存档 · 8 只股票') : '最近浏览与常用股票',
    );
  }
  async function lookup(commit = false) {
    const q = search.value.trim(),
      id = ++serial;
    if (!q) return defaults();
    if (commit && valid(q)) return pick(q);
    draw([], '正在查找…');
    try {
      let rows;
      if (edition) rows = await edition.search(q);
      else {
        const r = await fetch('/api/search?q=' + encodeURIComponent(q));
        if (!r.ok) throw Error();
        rows = await r.json();
      }
      if (id !== serial || !dlg.open) return;
      if (commit && rows.length === 1) return pick(rows[0].code);
      if (commit && rows[0]?.name.replaceAll(' ','') === q.replaceAll(' ','')) return pick(rows[0].code);
      draw(rows, rows.length ? '选择股票 · ↑ ↓ 切换，回车确认' : '未匹配到股票，请核对名称或代码');
    } catch {
      if (id !== serial) return;
      const rows = Object.entries(samples)
        .filter(([c, n]) => c.startsWith(q) || n.includes(q))
        .map(([code, name]) => ({ code, name }));
      draw(rows, '证券目录暂不可用，可输入六位代码或选择固定样本');
    }
  }
  function open(other) {
    choosePeer = typeof other === 'function' ? other : null;
    el('pickerTitle').textContent = choosePeer ? '与' + el('workName').textContent + '对比' : '切换股票';
    search.value = '';
    defaults();
    dlg.showModal();
    search.focus();
  }
  dlg.onclose = () => {
    ++serial;
    clearTimeout(timer);
  };
  dlg.onclick = (e) => {
    if (e.target === dlg) {
      const b = dlg.getBoundingClientRect();
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) dlg.close();
    }
  };
  el('closePicker').onclick = () => dlg.close();
  el('switchStock').onclick = open;
  document.addEventListener('keydown', (e) => {
    if (
      e.key === '/' &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.isComposing &&
      !document.querySelector('dialog[open]') &&
      !e.target.closest('input,textarea,select,[contenteditable]')
    ) {
      e.preventDefault();
      open();
    }
  });
  search.oninput = () => {
    ++serial;
    clearTimeout(timer);
    choices.replaceChildren();
    focus = -1;
    timer = setTimeout(() => lookup(), 160);
  };
  search.onkeydown = (e) => {
    if (e.isComposing) return;
    const rows = Array.from(choices.children);
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(timer);
      if (rows[focus]) rows[focus].click();
      else lookup(true);
    }
    if (rows.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      focus =
        focus < 0
          ? e.key === 'ArrowDown'
            ? 0
            : rows.length - 1
          : (focus + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
      rows.forEach((b, i) => b.classList.toggle('picked', focus === i));
      rows[focus].scrollIntoView({ block: 'nearest' });
    }
  };
  sync(current);
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
      follow();
      sync(current, el('workName').textContent);
    }
  });
  return {
    sync,
    select,
    current: () => current,
    active,
    get,
    save,
    url,
    open,
    standalone,
    ask(code, question, focus) {
      if (edition) return edition.explain(code, focus);
      const token = crypto.randomUUID();
      save('handoff', {
        token,
        code,
        question,
        focus,
        origin: location.pathname + location.search + location.hash,
      });
      location.assign('/agent?' + new URLSearchParams({ code, task: token }));
    },
    onPick(fn) {
      handler = fn;
    },
  };
})();
