import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from intel import sources
from intel.domain import Company, RawItem, article_url, clean_text, normalize_date, query_value
from intel.main import create_app
from intel.store import Store


CATALOG = {"300750": Company("300750", "宁德时代", "demo")}
BASE = "https://finance.eastmoney.com/a/"
FIRST = RawItem(
    "eastmoney", "300750", "测试来源", "宁德时代例题",
    "2026-12-01T10:00:00+08:00", BASE + "test-1.html",
    "<p>宁德时代　示例文本</p><p>更多正文。（文章来源：测试来源）</p><script>doNotExecute()</script>",
)
SECOND = RawItem(
    "eastmoney", "300750", "测试来源", "宁德时代回购",
    "2026-11-30T10:00:00+08:00", BASE + "test-2.html",
    "<p>测试使用的另一条内容，包含回购。</p>",
)


class CleaningTests(unittest.TestCase):
    def test_strip_noise_and_active_markup_preserve_original(self):
        output = clean_text(FIRST.raw_content, FIRST.source)
        self.assertEqual(output, "宁德时代 示例文本\n更多正文。")
        self.assertIn("<script>", FIRST.raw_content)

    def test_pdf_removes_boilerplate_with_wrap(self):
        self.assertEqual(clean_text(
            "1\n 本公司及董事会全体成员保证信息披露的内容真实、准确、完整，\n没有虚假记载、误导性陈述或重大遗漏。\n结果。",
            "cninfo",
        ), "结果。")

    def test_query_variants(self):
        expected = query_value("300750 回购", CATALOG)
        self.assertEqual(query_value("ＳＺ３００７５０ 回购", CATALOG).key, expected.key)
        self.assertEqual(query_value("宁德时代 回购", CATALOG).key, expected.key)
        self.assertEqual(query_value("300750.SZ 回购", CATALOG).key, expected.key)
        self.assertIsNone(query_value("储能", CATALOG).company)
        with self.assertRaises(ValueError):
            query_value("999999", CATALOG)

    def test_urls_and_china_time(self):
        with self.assertRaises(ValueError):
            article_url("https://finance.eastmoney.com.example.org/a.html", "eastmoney")
        with self.assertRaises(ValueError):
            article_url("https://stranger@finance.eastmoney.com/a.html", "eastmoney")
        self.assertEqual(article_url(FIRST.url + "#anchor", "eastmoney"), FIRST.url)
        self.assertEqual(article_url(FIRST.url.replace("https:", "http:"), "eastmoney"), FIRST.url)
        self.assertEqual(normalize_date("2026-12-01T02:00:00+00:00"), FIRST.published_at)

    def test_pdf_heading_and_company_name_remain_separate_from_body(self):
        body = "上市公司名称\n关于股份回购的公告\n一、公司基本情况\n这是原公告正文。"
        self.assertEqual(clean_text(body, "cninfo"), body)


class IntegrationTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "missing" / "intel.sqlite3"

    def test_empty_database_ingest_and_exact_replay(self):
        client = TestClient(create_app(self.path))
        fake = sources.SourceResult("eastmoney", [FIRST, SECOND], 2, "ok")
        with patch.object(sources, "companies", return_value=CATALOG), patch.object(sources, "fetch", return_value=[fake]):
            response = client.post("/api/intel/fetch", json={"query": "300750 回购"})
        self.assertTrue(response.is_success, response.text)
        first = response.json()
        self.assertEqual((first["fetched"], first["inserted"], first["skipped"]), (2, 2, 0))
        self.assertTrue(self.path.is_file())
        with patch.object(sources, "fetch", side_effect=AssertionError("replay must not use a provider")):
            replay = client.post(f"/api/intel/batches/{first['id']}/replay").json()
        self.assertEqual((replay["inserted"], replay["skipped"]), (0, 2))
        self.assertEqual(replay["replay_of"], first["id"])
        reopened = TestClient(create_app(self.path))
        result = reopened.get("/api/intel", params={"query": "300750 回购", "sort": "relevance"}).json()
        self.assertEqual(result["items"][0]["title"], SECOND.title)
        typed = reopened.get("/api/intel", params={"query": "300750 回购", "source": "cninfo"}).json()
        self.assertEqual(typed["total"], 0)
        self.assertIn("<p>", result["items"][1]["raw_content"])
        self.assertNotIn("<p>", result["items"][1]["clean_content"])

    def test_duplicate_urls_scope_and_batch_membership(self):
        store = Store(self.path)
        result = sources.SourceResult("eastmoney", [FIRST, FIRST], 2, "ok")
        first = store.ingest(query_value("300750", CATALOG), [result])
        alias = store.ingest(query_value("储能", CATALOG), [result])
        self.assertEqual((first["inserted"], first["skipped"]), (1, 1))
        self.assertEqual((alias["inserted"], alias["skipped"]), (0, 2))
        self.assertEqual(store.lookup("储能", "all", "time", None)["total"], 1)

    def test_http_errors_and_headers(self):
        client = TestClient(create_app(self.path))
        self.assertEqual(client.get("/").status_code, 200)
        self.assertEqual(client.get("/assets/favicon.svg").status_code, 200)
        self.assertIn("frame-ancestors 'none'", client.get("/").headers["Content-Security-Policy"])
        self.assertEqual(client.post("/api/intel/batches/10/replay").status_code, 404)
        with patch.object(sources, "companies", return_value=CATALOG):
            self.assertEqual(client.post("/api/intel/fetch", json={"query": "   "}).status_code, 422)
            down = sources.SourceResult("cninfo", [], 0, "unavailable")
            with patch.object(sources, "fetch", return_value=[down]):
                self.assertEqual(client.post("/api/intel/fetch", json={"query": "300750"}).status_code, 502)
