import os
from pathlib import Path
from threading import BoundedSemaphore
from typing import Literal

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import sources
from .domain import query_value
from .store import Store


ROOT = Path(__file__).resolve().parent
Source = Literal["all", "cninfo", "eastmoney"]


class FetchBody(BaseModel):
    query: str = Field(min_length=1, max_length=80)
    source: Source = "all"


def create_app(db_path: Path | None = None) -> FastAPI:
    database = Store(db_path or Path(os.environ.get("STOCKLAB_INTEL_DB", ROOT / "data" / "intel.sqlite3")))
    import_slots = BoundedSemaphore(2)
    app = FastAPI(title="StockLab A 股资讯", version="2.0.0")

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        if not request.url.path.startswith(("/docs", "/redoc")):
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
            )
        return response

    @app.get("/", include_in_schema=False)
    def home():
        return FileResponse(ROOT / "web" / "index.html")

    @app.get("/api/health")
    def health():
        return {"ok": True, "service": "ashare-intel"}

    @app.post("/api/intel/fetch")
    def live(body: FetchBody):
        if not import_slots.acquire(blocking=False):
            raise HTTPException(429, "抓取任务正在运行，请稍后重试。")
        try:
            try:
                catalog = sources.companies()
            except (httpx.HTTPError, ValueError, KeyError, TypeError) as error:
                raise HTTPException(502, "暂时无法读取巨潮证券目录，已有结果仍可查看。") from error
            try:
                query = query_value(body.query, catalog)
            except ValueError as error:
                raise HTTPException(422, str(error)) from error
            results = sources.fetch(query, body.source)
            if all(result.status == "unavailable" for result in results):
                raise HTTPException(502, "所选来源暂时无法返回正文，请稍后重试。")
            return database.ingest(query, results)
        finally:
            import_slots.release()

    @app.post("/api/intel/batches/{batch_id}/replay")
    def replay(batch_id: int):
        result = database.replay(batch_id)
        if result is None:
            raise HTTPException(404, "找不到对应的原始批次。")
        return result

    @app.get("/api/intel")
    def list_items(
        query: str = "", source: Source = "all", sort: Literal["time", "relevance"] = "time",
        batch_id: int | None = None,
    ):
        return database.lookup(query[:80], source, sort, batch_id)

    @app.get("/assets/favicon.svg", include_in_schema=False)
    def favicon():
        return FileResponse(ROOT.parent / "frontend" / "favicon.svg", media_type="image/svg+xml")

    app.mount("/assets", StaticFiles(directory=ROOT / "web"), name="assets")
    return app


app = create_app()
