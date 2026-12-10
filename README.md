# 观澜 StockLab

第二阶段的真实 A 股文本抓取、清洗与展示实现在 [A 股资讯模块](intel/README.md)。

本地行情入口为 <http://127.0.0.1:8787/>。既有 Cloudflare 项目地址为 <https://nlp-stocklab.pages.dev/>，发布后可在 `/api/health` 核对版本和数据模式。

自然语言处理课程大作业阶段一：输入股票代码，通过真实 HTTP 请求访问后端，在前端查看行情图表、基础统计和数据表。

**行情使用真实历史日线。** 优先读取东方财富不复权 OHLCV，来源不可用时使用 Yahoo Finance 的拆股调整日线。每次查询保留单一来源，页面和 CSV 显示来源、价格口径和最后交易日期。成交量统一以股为单位。

## 本地运行

需要 Node.js 22 或更新版本。项目运行不依赖第三方 npm 包，无需 `npm install`。Windows也可双击 `start.cmd`，再打开其中打印的地址。

```powershell
npm start
```

打开终端打印的地址，默认为 <http://127.0.0.1:8787>。需要运行服务，不能通过双击 HTML 文件代替前后端链路。停止服务时在启动终端按 `Ctrl+C`。

若提示 `EADDRINUSE`，已有程序占用了端口。先结束自己已启动的服务，或使用另一个端口：

```powershell
$env:PORT = "8788"
npm start
```

前端和 API 同源。服务需联网访问行情来源。如果网络已配置 HTTP 代理，可使用 Node.js 24 的标准代理支持：

```powershell
$env:HTTPS_PROXY = 'http://127.0.0.1:7890'  # 改为本机已有代理地址
$env:NO_PROXY = '127.0.0.1,localhost'
node --use-env-proxy --use-system-ca server.mjs
```

## 操作方式

- 输入示例代码，或点击内置标的按钮查询；可切换 20 / 60 / 120 个交易日。
- 查询成功后，地址栏记录标的和窗口。启动本地服务后可直接打开示例 <http://127.0.0.1:8787/?symbol=AAPL&points=120>。
- 走势中的每个实心圆点对应一个观察日的收盘价。悬停可预览，点击可固定该日读数，左右方向键也可选择。日期和开盘、最高、最低、收盘、成交量显示在图表上方。右轴的蓝色标签显示最新已收盘价格，灰字是价格和成交量的刻度。
- 查看收盘价、均线、成交量、区间收益、样本年化波动率和最大回撤。
- 成交量柱的高度对应当日成交量。收盘价大于或等于当日开盘价时为绿色，低于当日开盘价时为红色。
- 查看行情表格或导出 CSV。导出内容包含数据来源、原文地址、价格口径和截至日期。
- 输入非法或未支持代码，可验证错误提示；网络失败时可重试。
- 使用 Tab 移动焦点、Enter 提交表单。涨跌同时通过文字与正负号表达，不能仅靠颜色判断。

支持的标的以页面与 `/api/symbols` 返回列表为准。A 股使用六位代码，美股示例包含 AAPL、MSFT、NVDA、TSLA；本项目没有覆盖证券市场全部代码。

## 架构

```text
frontend/                  HTML / CSS / JavaScript 浏览器界面
     │ Fetch HTTP JSON
backend/                   参数校验、行情源适配、统计指标、API 路由
server.mjs                 Node.js 本地 HTTP 适配
scripts/build.mjs          生成标准 Fetch Worker 部署入口
```

前后端按目录和 HTTP JSON 契约分离，同域部署。业务后端使用标准 `Request` / `Response`，由本地 Node 适配器和部署 Worker 共用；前端不计算或伪造行情响应。`dist/` 是构建产物，不是需要手动维护的源码。

## API

| 请求 | 用途 |
| --- | --- |
| `GET /api/health` | 服务健康状态 |
| `GET /api/symbols` | 已收录的示例标的 |
| `GET /api/quote?symbol=600519&points=60` | 查询指定标的最近 20 / 60 / 120 条已收盘日线 |

行情响应由 `meta`、`quote`、`metrics`、`series` 四部分组成；比例值 `0.1` 表示 `10%`，不是 `0.1%`。具体字段以接口契约与后端实现为准。基本约定：

- 查询代码必须属于预设标的列表；区间仅允许 20、60、120，避免无界计算。
- 成功响应包含所选标的、日期、OHLCV、统计结果和可查看的来源链接。`meta.snapshot` 为最后一条已收盘日线日期。
- 非法或重复参数返回400；未收录代码或未知API路由返回404；非GET方法返回405。行情来源均不可用或交易日不足返回 503，前端提示重试。
- 不接受用户提供的上游 URL，不包含任何行情服务密钥。

## 指标口径

所有指标从返回区间的收盘价计算。设收盘价为 \(P_0,\ldots,P_{n-1}\)，收益率为 \(r_t=P_t/P_{t-1}-1\)：

- 区间收益：`lastClose / firstClose - 1`。
- 样本年化波动率：收益率样本标准差乘以 `sqrt(252)`；年化基数按 252 估算。
- 最大回撤：各日收盘价相对此前运行最高收盘价的跌幅中最大值，以非负比例表示。
- SMA5 / SMA20：区间内连续 5 / 20 个收盘价的算术平均；不足窗口的数据返回 `null`，不使用区间外数据填补。

统计量反映所选时间窗的历史价格。按上交所、深交所和纳斯达克所在时区筛除未收盘日线，并在常规收盘后留出更新时间。日期直接来自源站的交易记录。同标的在 60 秒内切换窗口时会复用已读取的行情。Cloudflare Worker 的每次上游请求使用自己的请求上下文。

## 验证与构建

```powershell
npm test
npm run build
```

2026-12-10 实测 75 项行情测试和 8 项资讯测试通过。用真实上游数据逐一核对 8 个标的的 3 种窗口，并在浏览器检查来源链接、图表、数据表和 CSV。构建生成 `dist/server/index.js`。详见 [验证记录](docs/verification.md)。

## 部署到 Cloudflare

Cloudflare Pages 上传包将 `npm run build` 生成的 `dist/server/index.js` 放在根目录并命名为 `_worker.js`，由它提供行情页面和行情 API。A 股资讯独立使用 [FastAPI 服务](intel/README.md)。发布后查看 `/api/health`，市场数据版为 `mode: "market"`、`version: "2.0.0"`。

仓库也支持 Cloudflare Workers。使用 Node.js 22 或更新版本，在项目根目录执行下列命令，并在浏览器中完成 Cloudflare 登录授权。

```powershell
npx wrangler login
npx wrangler deploy
```

`wrangler.jsonc` 会先执行 `npm run build`，再部署 `dist/server/index.js`。上线后打开终端返回的 `workers.dev` 地址，查询 `300750` 并切换到 `AAPL`，验证在线页面和行情 API。

## 提交材料

| 材料 | 状态 / 位置 |
| --- | --- |
| 可运行项目源码 | 本目录 |
| 一页课程报告 | 随本地课程提交包提供，按课程平台要求填写姓名和学号后单独提交 |
| 代码仓库链接 | [vjkyhkfv/NLP-StockLab](https://github.com/vjkyhkfv/NLP-StockLab) |
| 部署在线链接 | [nlp-stocklab.pages.dev](https://nlp-stocklab.pages.dev/) |

提交前在未登录的浏览器里打开正式网址，并查询一个股票代码，确认老师可以体验完整流程。
