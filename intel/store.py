import json
import sqlite3
from contextlib import contextmanager
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

from .domain import CHINA_TIME, CODE, Query, RawItem, clean_text, fingerprint, normalize, relevance
from .sources import SourceResult


SCHEMA = """
CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL, stock_code TEXT NOT NULL, publisher TEXT NOT NULL,
  title TEXT NOT NULL, published_at TEXT NOT NULL, url TEXT NOT NULL UNIQUE,
  raw_content TEXT NOT NULL, clean_content TEXT NOT NULL, content_hash TEXT NOT NULL,
  UNIQUE (stock_code, content_hash)
);
CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY,
  query_key TEXT NOT NULL, query_text TEXT NOT NULL, keywords TEXT NOT NULL,
  stock_code TEXT NOT NULL, stock_name TEXT NOT NULL,
  fetched_at TEXT NOT NULL, replay_of INTEGER REFERENCES batches(id),
  fetched INTEGER NOT NULL, inserted INTEGER NOT NULL, skipped INTEGER NOT NULL,
  rejected INTEGER NOT NULL, sources TEXT NOT NULL, raw_batch TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS batches_query ON batches(query_key, id DESC);
CREATE TABLE IF NOT EXISTS batch_articles (
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  article_id INTEGER NOT NULL REFERENCES articles(id),
  PRIMARY KEY (batch_id, article_id)
);
"""

PUBLIC_BATCH = """id, query_text, keywords, stock_code, stock_name, fetched_at,
                  replay_of, fetched, inserted, skipped, rejected, sources"""


class Store:
    def __init__(self, path: Path):
        self.path = path

    @contextmanager
    def connection(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys = ON")
            db.executescript(SCHEMA)
            with db:
                yield db
        finally:
            db.close()

    def ingest(self, query: Query, results: list[SourceResult]) -> dict:
        company = query.company
        return self._write(
            query.key, query.text, query.keywords, company.code if company else "", company.name if company else "",
            [dict(name=result.source, status=result.status, candidates=result.candidates, valid=len(result.items))
             for result in results],
            [item for result in results for item in result.items],
        )

    def _write(self, key: str, text: str, keywords: str, code: str, name: str, sources: list[dict],
               items: list[RawItem], replay_of: int | None = None) -> dict:
        fetched_at = datetime.now(CHINA_TIME).isoformat(timespec="seconds")
        rows = [(item, clean_text(item.raw_content, item.source)) for item in items]
        inserted = skipped = rejected = 0
        article_ids = set()
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            for item, clean in rows:
                if not clean:
                    rejected += 1
                    continue
                digest = fingerprint(item, clean)
                cursor = db.execute(
                    """INSERT INTO articles
                       (source,stock_code,publisher,title,published_at,url,raw_content,clean_content,content_hash)
                       VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING""",
                    (item.source, item.stock_code, item.publisher, normalize(item.title), item.published_at,
                     item.url, item.raw_content, clean, digest),
                )
                if cursor.rowcount:
                    inserted += 1
                    article_ids.add(cursor.lastrowid)
                else:
                    skipped += 1
                    existing = db.execute(
                        """SELECT id FROM articles WHERE url = ? OR (stock_code = ? AND content_hash = ?)
                           ORDER BY (url = ?) DESC,id LIMIT 1""", (item.url, item.stock_code, digest, item.url)
                    ).fetchone()
                    article_ids.add(existing["id"])
            batch_id = db.execute(
                """INSERT INTO batches (query_key,query_text,keywords,stock_code,stock_name,fetched_at,
                        replay_of,fetched,inserted,skipped,rejected,sources,raw_batch)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (key, text, keywords, code, name, fetched_at, replay_of, len(items), inserted, skipped, rejected,
                 json.dumps(sources, ensure_ascii=False), json.dumps([asdict(item) for item in items], ensure_ascii=False)),
            ).lastrowid
            db.executemany("INSERT INTO batch_articles VALUES (?,?)",
                           [(batch_id, article_id) for article_id in sorted(article_ids)])
            row = db.execute(f"SELECT {PUBLIC_BATCH} FROM batches WHERE id = ?", (batch_id,)).fetchone()
        return self.batch_info(row)

    @staticmethod
    def batch_info(row: sqlite3.Row) -> dict:
        result = dict(row)
        result["sources"] = json.loads(result["sources"])
        return result

    def replay(self, batch_id: int) -> dict | None:
        with self.connection() as db:
            row = db.execute("SELECT * FROM batches WHERE id = ?", (batch_id,)).fetchone()
        if row is None:
            return None
        return self._write(
            row["query_key"], row["query_text"], row["keywords"], row["stock_code"], row["stock_name"],
            json.loads(row["sources"]), [RawItem(**record) for record in json.loads(row["raw_batch"])],
            replay_of=row["replay_of"] or batch_id,
        )

    def lookup(self, query: str, source: str, sort: str, batch_id: int | None) -> dict:
        text = normalize(query)
        code = CODE.match(text)
        key = f"{code.group(1)} {text[code.end():].strip()}".strip() if code else text
        with self.connection() as db:
            if batch_id is None:
                batch = db.execute(
                    f"""SELECT {PUBLIC_BATCH} FROM batches
                        WHERE query_key = ? OR query_text = ? COLLATE NOCASE
                              OR (stock_name = ? AND keywords = '')
                        ORDER BY id DESC LIMIT 1""",
                    (key.casefold(), text, text),
                ).fetchone()
            else:
                batch = db.execute(f"SELECT {PUBLIC_BATCH} FROM batches WHERE id = ?", (batch_id,)).fetchone()
            if batch is None:
                return {"batch": None, "items": [], "total": 0}
            rows = db.execute(
                """SELECT a.id,a.source,a.stock_code,a.publisher,a.title,a.published_at,a.url,a.raw_content,a.clean_content
                   FROM articles a JOIN batch_articles b ON b.article_id = a.id
                   WHERE b.batch_id = ? AND (? = 'all' OR a.source = ?)
                   ORDER BY a.published_at DESC,a.id DESC""",
                (batch["id"], source, source),
            )
            items = [dict(row) for row in rows]
        if sort == "relevance":
            words = batch["keywords"] or batch["stock_name"] or batch["query_text"]
            for item in items:
                item["score"] = relevance(item["title"], item["clean_content"], words)
            items.sort(key=lambda item: item["score"], reverse=True)
        return {"batch": self.batch_info(batch), "items": items, "total": len(items)}
