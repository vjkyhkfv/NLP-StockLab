import json
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta
from functools import lru_cache
from io import BytesIO

import httpx
from bs4 import BeautifulSoup
from pypdf import PdfReader
from pypdf.errors import PdfReadError

from .domain import CHINA_TIME, Company, Query, RawItem, article_url, normalize, normalize_date


CNINFO = "https://www.cninfo.com.cn"
EASTMONEY = "https://search-api-web.eastmoney.com/search/jsonp"
PDF_PATH = re.compile(r"finalpage/\d{4}-\d{2}-\d{2}/\d+\.pdf", re.I)
CLIENT_TIMEOUT = httpx.Timeout(8, connect=5)
MAX_PDF_BYTES = 3 * 1024 * 1024
TARGET = 12


@dataclass(frozen=True)
class SourceResult:
    source: str
    items: list[RawItem]
    candidates: int
    status: str


def client(referer: str) -> httpx.Client:
    return httpx.Client(timeout=CLIENT_TIMEOUT, headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
        "Referer": referer,
    })


def checked_json(response: httpx.Response) -> dict:
    response.raise_for_status()
    data = response.json()
    if not isinstance(data, dict):
        raise ValueError("Unexpected JSON response")
    return data


@lru_cache(maxsize=1)
def companies() -> dict[str, Company]:
    with client(CNINFO + "/") as web:
        rows = checked_json(web.get(CNINFO + "/new/data/szse_stock.json"))["stockList"]
    result = {
        row["code"]: Company(row["code"], normalize(row["zwjc"]), row["orgId"])
        for row in rows
        if row.get("category") == "A股" and re.fullmatch(r"\d{6}", row.get("code", ""))
        and row.get("zwjc") and row.get("orgId")
    }
    if not result:
        raise ValueError("Empty stock directory")
    return result


def cninfo_pdf(web: httpx.Client, row: dict) -> RawItem | None:
    try:
        path = row["adjunctUrl"]
        if not isinstance(path, str) or not PDF_PATH.fullmatch(path):
            return None
        if int(row.get("adjunctSize") or 0) > MAX_PDF_BYTES // 1024:
            return None
        url = article_url("https://static.cninfo.com.cn/" + path, "cninfo")
        with web.stream("GET", url) as response:
            response.raise_for_status()
            body = bytearray()
            for chunk in response.iter_bytes():
                body.extend(chunk)
                if len(body) > MAX_PDF_BYTES:
                    return None
        if not body.startswith(b"%PDF-"):
            return None
        pdf = PdfReader(BytesIO(body))
        parts = []
        for page in pdf.pages[:2]:
            parts.append(page.extract_text() or "")
            if sum(map(len, parts)) >= 2_400:
                break
        raw = "\n".join(parts).strip()[:2_400]
        if len(normalize(raw)) < 45:
            return None
        return RawItem("cninfo", row["secCode"], row["secName"], row["announcementTitle"],
                       normalize_date(row["announcementTime"]), url, raw)
    except (httpx.HTTPError, PdfReadError, ValueError, KeyError, TypeError, RecursionError):
        return None


def cninfo(query: Query) -> SourceResult:
    now = datetime.now(CHINA_TIME).date()
    company = query.company
    fields = {
        "pageNum": 1, "pageSize": 40, "column": "sse" if company and company.code.startswith("6") else "szse",
        "tabName": "fulltext", "stock": f"{company.code},{company.org_id}" if company else "",
        "searchkey": query.keywords, "seDate": f"{now - timedelta(days=180)}~{now}", "isHLtitle": "false",
    }
    with client(CNINFO + "/") as web:
        feed = checked_json(web.post(CNINFO + "/new/hisAnnouncement/query", data=fields))
        if "announcements" not in feed:
            raise ValueError("Unexpected CNINFO response")
        candidates = [
            row for row in (feed["announcements"] or [])
            if row.get("adjunctUrl") and re.fullmatch(r"\d{6}", row.get("secCode", ""))
            and (not company or row["secCode"] == company.code)
            and row.get("announcementTitle")
            and not row["announcementTitle"].startswith(("H股公告", "海外监管公告"))
        ][:16]
        with ThreadPoolExecutor(max_workers=4) as pool:
            items = [item for item in pool.map(lambda row: cninfo_pdf(web, row), candidates) if item]
    return SourceResult("cninfo", items[:TARGET], len(candidates),
                        "ok" if items else "unavailable" if candidates else "empty")


def eastmoney(query: Query) -> SourceResult:
    search = {"uid": "", "keyword": query.news_keyword, "type": ["cmsArticleWebOld"], "client": "web",
              "clientType": "web", "clientVersion": "curr", "param": {"cmsArticleWebOld": {
                  "searchScope": "default", "sort": "default", "pageIndex": 1, "pageSize": 16,
                  "preTag": "<em>", "postTag": "</em>",
              }}}
    with client("https://so.eastmoney.com/") as web:
        response = web.get(EASTMONEY, params={"cb": "stocklab", "param": json.dumps(search, ensure_ascii=False)})
        response.raise_for_status()
        wrapped = response.text.strip().removesuffix(";")
        if not (wrapped.startswith("stocklab(") and wrapped.endswith(")")):
            raise ValueError("Unexpected Eastmoney JSONP response")
        payload = json.loads(wrapped[len("stocklab("):-1])
        if payload.get("code") != 0:
            raise ValueError("Eastmoney search did not succeed")
        rows = payload["result"]["cmsArticleWebOld"] or []
    items = []
    for row in rows:
        try:
            title = BeautifulSoup(row["title"], "html.parser").get_text()
            raw = row["content"].strip()[:1_200]
            if not title or len(raw) < 20:
                continue
            plain = title + BeautifulSoup(raw, "html.parser").get_text()
            if query.company and query.company.name not in plain and query.company.code not in plain:
                continue
            items.append(RawItem("eastmoney", query.company.code if query.company else "",
                                 row.get("mediaName") or "东方财富", title, normalize_date(row["date"]),
                                 article_url(row["url"], "eastmoney"), raw))
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
    return SourceResult("eastmoney", items[:TARGET], len(rows),
                        "ok" if items else "unavailable" if rows else "empty")


def fetch(query: Query, selected: str = "all") -> list[SourceResult]:
    adapters = {"cninfo": cninfo, "eastmoney": eastmoney}

    def fetch_one(name: str) -> SourceResult:
        try:
            return adapters[name](query)
        except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError):
            return SourceResult(name, [], 0, "unavailable")

    if selected != "all":
        return [fetch_one(selected)]
    with ThreadPoolExecutor(max_workers=2) as pool:
        return list(pool.map(fetch_one, adapters))
