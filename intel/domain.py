import hashlib
import re
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit, urlunsplit

from bs4 import BeautifulSoup


CHINA_TIME = timezone(timedelta(hours=8))
CODE = re.compile(r"^(?:(?:SH|SZ|BJ)[.\s]?)?(\d{6})(?:\.(?:SH|SZ|BJ))?(?=\s|$)", re.I)
CODE_NOISE = re.compile(r"[\W_]+", re.UNICODE)
SOURCE_NAMES = {"cninfo": "巨潮公告", "eastmoney": "东方财富资讯"}
NOISE = (
    re.compile(r"[（(]\s*文章来源[：:][^）)\n]{1,60}[）)]"),
    re.compile(r"^(?:文章来源|责任编辑)[：:][^\n]{1,60}$", re.M),
    re.compile(r"^免责声明[：:]本文仅供参考[，,]不构成投资建议[。.]?$", re.M),
)
PDF_NOTICE = re.compile(r"\s*".join(map(re.escape, "本公司及董事会全体成员保证信息披露的内容真实、准确、完整,没有虚假记载、误导性陈述或重大遗漏。")))
PDF_HEADING = re.compile(r"^(?:[一二三四五六七八九十]+[、.]|证券代码[：:])")


@dataclass(frozen=True)
class Company:
    code: str
    name: str
    org_id: str


@dataclass(frozen=True)
class Query:
    key: str
    text: str
    keywords: str
    company: Company | None

    @property
    def news_keyword(self) -> str:
        return " ".join(part for part in (self.company.name if self.company else "", self.keywords) if part)


@dataclass(frozen=True)
class RawItem:
    source: str
    stock_code: str
    publisher: str
    title: str
    published_at: str
    url: str
    raw_content: str


def normalize(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).split())


def query_value(value: str, companies: dict[str, Company]) -> Query:
    text = normalize(value)
    if not text or len(text) > 60:
        raise ValueError("请输入 A 股代码或不超过 60 字的关键词。")
    match = CODE.match(text)
    if match:
        code = match.group(1)
        if code not in companies:
            raise ValueError(f"{code} 不在 A 股证券目录中。")
        words = text[match.end():].strip()
        return Query(f"{code} {words.casefold()}".strip(), text, words, companies[code])
    named = next((company for company in companies.values()
                  if text == company.name or text.startswith(company.name + " ")), None)
    if named:
        words = text[len(named.name):].strip()
        return Query(f"{named.code} {words.casefold()}".strip(), text, words, named)
    return Query(text.casefold(), text, text, None)


def clean_text(raw: str, source: str) -> str:
    if source == "eastmoney":
        markup = BeautifulSoup(raw, "html.parser")
        for node in markup.find_all(("script", "style", "noscript", "iframe")):
            node.decompose()
        for node in markup.find_all("br"):
            node.replace_with("\n")
        for node in markup.find_all(("p", "div", "li", "section")):
            node.insert_after("\n")
        raw = markup.get_text()
    value = unicodedata.normalize("NFKC", raw).replace("\u200b", "").replace("\ufeff", "")
    value = "\n".join(normalize(line) for line in value.splitlines())
    if source == "cninfo":
        value = PDF_NOTICE.sub("", value)
        lines, previous_line = [], ""
        for line in value.splitlines():
            if not line or re.fullmatch(r"\d{1,3}", line):
                previous_line = ""
                continue
            # Repair wrapped paragraphs and leave short headings on their own lines.
            if (previous_line and len(previous_line) >= 24 and not PDF_HEADING.match(line)
                    and not PDF_HEADING.match(previous_line) and previous_line[-1] not in "。！？；;:："):
                space = " " if previous_line[-1].isascii() and line[0].isascii() else ""
                lines[-1] += space + line
            else:
                lines.append(line)
            previous_line = line
        value = "\n".join(lines)
    for pattern in NOISE:
        value = pattern.sub("", value)
    return "\n".join(line.strip() for line in value.splitlines() if line.strip())


def normalize_date(value: str | int) -> str:
    if isinstance(value, int):
        parsed = datetime.fromtimestamp(value / 1_000, tz=CHINA_TIME)
    else:
        parsed = datetime.fromisoformat(value)
        parsed = parsed.replace(tzinfo=CHINA_TIME) if parsed.tzinfo is None else parsed.astimezone(CHINA_TIME)
    return parsed.isoformat(timespec="seconds")


def article_url(value: str, source: str) -> str:
    parts = urlsplit(value)
    host = parts.hostname or ""
    allowed = host == "static.cninfo.com.cn" if source == "cninfo" else host.endswith(".eastmoney.com")
    scheme_ok = parts.scheme == "https" or (source == "eastmoney" and parts.scheme == "http")
    if not scheme_ok or not allowed or parts.port is not None or parts.username is not None:
        raise ValueError("Invalid source URL")
    return urlunsplit(("https", host, parts.path, parts.query, ""))


def fingerprint(item: RawItem, clean: str) -> str:
    compact = CODE_NOISE.sub("", clean).casefold()
    # Tiny abstracts need their titles to avoid joining unrelated news briefs.
    key = compact if len(compact) >= 48 else f"{normalize(item.title).casefold()}|{compact}"
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def relevance(title: str, body: str, keywords: str) -> int:
    words = set(re.findall(r"[\w\u3400-\u9fff]+", normalize(keywords).casefold()))
    title, body = title.casefold(), body.casefold()
    return sum(5 * min(title.count(word), 2) + 2 * min(body.count(word), 3) for word in words)
