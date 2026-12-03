# 观澜 StockLab · UI Prompt 设计说明

## 设计提示词

Design a desktop-first Chinese stock research workspace for a university course demo. Use a white canvas, cool gray surfaces, ink typography, and one cobalt accent. Keep search and a visible simulated-data label near the top. Use a compact horizontal strip of sample symbols instead of a persistent sidebar. Make the price chart the dominant surface, with an aligned volume pane, last-close label, and line/candlestick control. Place period return, annualized volatility, maximum drawdown, and observation count in one horizontal summary row beneath the plot. Provide a compact detail table, raw JSON link, and CSV export. Collapse the symbol list on phones and use two columns for the metrics. Preserve keyboard navigation, chart units, and a stable loading area. Render only values returned by the existing backend. Use the current HTML, CSS and JavaScript stack.

## 参考

- AIPromptReel 目录返回了 [Stocks Dashboard](https://mcp.21st.dev/@moumensoliman/components/stocks-dashboard-shadcnui)（`21st-15734`）和 Chart（`21st-26243`）。第一项参考摘要、明细的层次，第二项参考固定加载区域和图表对应表格。
- 目录检索成功。组件源码接口返回 HTTP 401 `ip_not_allowed`。此版根据目录说明和公开预览独立设计，沿用项目自己的图表、接口与数据。
