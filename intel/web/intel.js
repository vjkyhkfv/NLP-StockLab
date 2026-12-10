if (['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)) {
  document.getElementById('research-link').href = 'http://127.0.0.1:8787/';
}

const $ = (id) => document.getElementById(id);
const sourceNames = { cninfo: "巨潮公告", eastmoney: "东方财富资讯" };
const state = { batch: null, source: "all", selected: null, view: "both", busy: false, read: 0 };
const filterButtons = [...document.querySelectorAll("[data-source]")];
const viewButtons = [...document.querySelectorAll("[data-view]")];

function node(tag, value = "", className = "") {
  const element = document.createElement(tag);
  element.textContent = value;
  if (className) element.className = className;
  return element;
}

function dateLabel(value) {
  return value.slice(0, 19).replace("T", " ");
}

function status(value, error = false) {
  $("status").textContent = value;
  $("status").classList.toggle("error", error);
}

async function request(path, options = {}) {
  const result = await fetch(path, { ...options, signal: AbortSignal.timeout(60_000) });
  const data = await result.json();
  if (!result.ok) throw new Error(typeof data.detail === "string" ? data.detail : "请求参数无效或服务暂不可用。");
  return data;
}

function originalLink(item, anchor) {
  const url = new URL(item.url);
  if (url.protocol !== "https:" ||
      !(url.hostname === "static.cninfo.com.cn" || url.hostname.endsWith(".eastmoney.com"))) return;
  anchor.href = url.href;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
}

function batchStats(batch) {
  state.batch = batch;
  for (const key of ["fetched", "inserted", "skipped"]) $(key).textContent = batch?.[key] ?? "—";
  $("replay").disabled = state.busy || !batch;
  if (!batch) return;
  const symbol = [batch.stock_name, batch.stock_code].filter(Boolean).join(" ") || batch.query_text;
  $("batch").textContent = batch.replay_of
    ? symbol + " · 复跑 #" + batch.replay_of
    : symbol + " · 在线抓取 #" + batch.id;
  const sourceStatus = { empty: "无匹配", unavailable: "暂不可用" };
  $("sources").textContent = batch.sources.map(({ name, status: sourceState, valid }) =>
    sourceNames[name] + " " + (sourceStatus[sourceState] ?? valid + " 条")).join(" · ");
}

function renderView() {
  $("comparison").classList.toggle("single", state.view !== "both");
  $("raw-panel").hidden = state.view === "clean";
  $("clean-panel").hidden = state.view === "raw";
  for (const button of viewButtons) button.setAttribute("aria-pressed", String(button.dataset.view === state.view));
}

function headers(item) {
  return [
    node("span", sourceNames[item.source], "badge " + item.source),
    node("span", item.stock_code),
    node("time", dateLabel(item.published_at)),
  ];
}

function showDetail(item) {
  state.selected = item?.id ?? null;
  $("detail-title").textContent = item?.title ?? "选择一条资讯";
  $("detail-meta").replaceChildren(...(item ? [...headers(item), node("span", item.publisher)] : []));
  $("detail-actions").hidden = !item;
  $("comparison").hidden = !item;
  $("detail-empty").hidden = !!item;
  for (const result of $("results").children) {
    const active = Number(result.dataset.id) === state.selected;
    result.classList.toggle("selected", active);
    result.querySelector("button")?.setAttribute("aria-pressed", String(active));
  }
  if (!item) return;
  originalLink(item, $("origin"));
  $("raw-note").textContent = item.source === "cninfo" ? "来源 PDF 原始文本摘录" : "来源返回的原始摘要";
  $("raw-text").textContent = item.raw_content;
  $("clean-text").textContent = item.clean_content;
  renderView();
}

function renderList(items) {
  $("result-count").textContent = items.length + " 条";
  $("results").replaceChildren(...items.map((item) => {
    const article = node("article", "", "result");
    article.dataset.id = item.id;
    const meta = node("div", "", "metadata");
    meta.append(...headers(item));
    const title = node("a", item.title, "result-title");
    originalLink(item, title);
    const select = node("button", "查看对比");
    select.type = "button";
    select.addEventListener("click", () => showDetail(item));
    article.append(meta, title, node("p", item.clean_content), select);
    return article;
  }));
  if (!items.length) $("results").append(node("p", "暂无匹配结果", "empty-list"));
  showDetail(items.find((item) => item.id === state.selected) || items[0]);
}

async function readList(query = $("query").value, batch = state.batch?.id) {
  const generation = ++state.read;
  const params = new URLSearchParams({ query, source: state.source, sort: $("sort").value });
  if (batch) params.set("batch_id", batch);
  const result = await request("/api/intel?" + params);
  if (generation !== state.read) return;
  batchStats(result.batch);
  renderList(result.items);
}

function setBusy(value) {
  state.busy = value;
  for (const control of [$("fetch"), $("query"), $("sort"), ...filterButtons]) control.disabled = value;
  $("replay").disabled = value || !state.batch;
  $("results").setAttribute("aria-busy", String(value));
}

function selectFilter(source) {
  state.source = source;
  for (const button of filterButtons) button.setAttribute("aria-pressed", String(button.dataset.source === source));
}

async function run(replay) {
  if (state.busy) return;
  const previous = state.batch;
  setBusy(true);
  status(replay ? "用本地保存的原始批次复跑…" : "正在抓取真实资讯并清洗入库…");
  try {
    const path = replay ? "/api/intel/batches/" + previous.id + "/replay" : "/api/intel/fetch";
    const options = { method: "POST" };
    if (!replay) {
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify({ query: $("query").value });
    }
    const batch = await request(path, options);
    if (!replay) {
      selectFilter("all");
      state.selected = null;
    }
    await readList(batch.query_text, batch.id);
    $("query").value = batch.query_text;
    history.replaceState(null, "", "/?" + new URLSearchParams({ query: batch.query_text }));
    const failed = batch.sources.some((result) => result.status === "unavailable");
    const rejected = batch.rejected ? "，丢弃空文本 " + batch.rejected + " 条" : "";
    status((replay ? "复跑批次完成" : "在线抓取完成") + "，新增 " + batch.inserted + " 条，重复跳过 " +
           batch.skipped + " 条" + rejected + "。" + (failed ? "部分来源暂不可用。" : ""));
  } catch (error) {
    status(error.message + (previous ? " 已保留上次结果。" : ""), true);
  } finally {
    setBusy(false);
  }
}

$("search").addEventListener("submit", (event) => {
  event.preventDefault();
  run(false);
});
$("replay").addEventListener("click", () => run(true));
for (const button of filterButtons) button.addEventListener("click", () => {
  selectFilter(button.dataset.source);
  if (state.batch) readList().catch((error) => status(error.message, true));
});
$("sort").addEventListener("change", () => {
  if (state.batch) readList().catch((error) => status(error.message, true));
});
for (const button of viewButtons) button.addEventListener("click", () => {
  state.view = button.dataset.view;
  renderView();
});

const initial = new URLSearchParams(location.search).get("query");
if (initial) {
  $("query").value = initial;
  readList(initial).then(() => {
    if (state.batch) status("已读取入库结果。点击「立即抓取」可更新。");
  }).catch((error) => status(error.message, true));
}
