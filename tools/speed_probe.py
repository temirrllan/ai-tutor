"""Скорость как у жюри: токены ответа / время ответа (с учётом обработки промпта), медиана по записям.

Шлёт промпт сервиса (app.tutor.build_messages, без few-shot) прямо в llama-server и считает tok/s.
  python -m tools.speed_probe --url http://127.0.0.1:8081 --csv data/check.csv --limit 40
"""

from __future__ import annotations

import argparse
import csv
import statistics
import time

import requests

from app.tutor import build_messages


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--url", default="http://127.0.0.1:8081")
    p.add_argument("--csv", default="data/check.csv")
    p.add_argument("--limit", type=int, default=40)
    args = p.parse_args()
    rows = list(csv.DictReader(open(args.csv, encoding="utf-8")))[: args.limit]
    speeds, times = [], []
    for r in rows:
        t0 = time.time()
        j = requests.post(args.url + "/v1/chat/completions", timeout=120, json={
            "messages": build_messages(r, []), "temperature": 0, "max_tokens": 256,
            "chat_template_kwargs": {"enable_thinking": False}}).json()
        dt = time.time() - t0
        speeds.append(j["usage"]["completion_tokens"] / dt)
        times.append(dt)
    print(f"tok/s median {statistics.median(speeds):.1f}  mean time {statistics.mean(times):.2f}s  n={len(rows)}")


if __name__ == "__main__":
    main()
