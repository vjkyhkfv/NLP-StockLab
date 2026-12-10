# StockLab A 股资讯

输入 A 股六位代码、公司简称或关键词，在线获取公告与资讯，清洗后保存到 SQLite。原始文本和清洗结果并排展示，条目链接回原始来源。

## 运行

使用 Python 3.12。在包含 intel 文件夹的项目根目录执行：

    python -m venv .venv
    .\.venv\Scripts\python.exe -m pip install -r intel/requirements.txt
    .\.venv\Scripts\python.exe -m uvicorn intel.main:app --host 127.0.0.1 --port 8798

Windows 上安装依赖后也可双击 intel/start.cmd。用浏览器打开 http://127.0.0.1:8798/。首次抓取需联网，默认数据库是 intel/data/intel.sqlite3，目录和表自动创建。环境变量 STOCKLAB_INTEL_DB 可指定另一个数据库路径，用于空库重测。

本机的「行情研究台」入口对应项目根目录运行 `npm start` 后的 8787 端口。

## 验收步骤

1. 查 300750，确认两种来源及抓取、入库、跳过三项计数。选中一条公告，查看原始/清洗对比和真实发布时间。
2. 点击「复跑同批数据」。它读取库中保存的原始批次并再次完成清洗和写入，可重复验证新增为 0。按「立即抓取」会重新访问上游，上游若发布新条目，新增数量可大于 0。
3. 点击「公告」和「资讯」核对来源过滤。查询「宁德时代 回购」，对照「按时间」与「按相关性」。
4. 换查 000001。原标的和新标的各自从对应批次读取，表格保留真实发布时间。

## 数据与实现

- [巨潮资讯公告检索](https://www.cninfo.com.cn/new/commonUrl?url=disclosure%2Flist%2Fsearch) 提供公告记录和原文 PDF。保存前两页内的原始文本摘录，截取上限为 2,400 个字符。带文字层且可读取的 PDF 才计入抓取结果。
- [东方财富个股资讯](https://emweb.eastmoney.com/PC_HSF10/NewsBulletin/index?code=SZ300750&color=w&type=web) 接入东方财富搜索的公开资讯摘要，保存接口返回的原始摘要。每条资讯保留发布日期、发布机构和原文链接。
- 来源接口各自独立，抓取有超时、数量及 PDF 字节限制。出现来源故障时界面显示该来源状态。抓取批次同时保存上游状态与真实条目。
- 去重使用两个 SQLite 唯一约束，分别覆盖原文 URL 和同一股票下的清洗内容指纹。写入文章、批次和关联在一笔事务内完成。
- 相关性按关键词命中次数计分。标题每次 5 分、每词最多计两次。正文每次 2 分、每词最多计三次。同分时优先发布较新的记录。正文和原始片段通过纯文本方式显示。

## 复测命令

    .\.venv\Scripts\python.exe -X utf8 -m intel.cli 300750 --source cninfo
    .\.venv\Scripts\python.exe -X utf8 -m unittest discover -s intel/tests -v

本地页面与 API 由同一 FastAPI 服务提供，接口文档在 http://127.0.0.1:8798/docs。
