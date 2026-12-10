"""Probe a live provider without touching the application database."""

import argparse
import json
from dataclasses import asdict
from pathlib import Path

from . import sources
from .domain import query_value


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("query")
    parser.add_argument("--source", choices=("all", "cninfo", "eastmoney"), default="all")
    parser.add_argument("--snapshot", type=Path)
    args = parser.parse_args()
    query = query_value(args.query, sources.companies())
    results = sources.fetch(query, args.source)
    items = [item for result in results for item in result.items]
    for item in items:
        print(f"{item.source} | {item.published_at} | {item.title} | {item.url}")
        print("  原文片段:", " ".join(item.raw_content.split())[:85])
    print(f"有效记录：{len(items)}")
    if args.snapshot:
        args.snapshot.write_text(json.dumps([asdict(item) for item in items], ensure_ascii=False, indent=2),
                                 encoding="utf-8")
    return 0 if items else 1


if __name__ == "__main__":
    raise SystemExit(main())
