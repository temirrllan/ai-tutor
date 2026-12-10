"""Проба режима разговора (POST /chat) на модели: два хода диалога по задачам с неверным ответом.

Фразы ученика здесь другие, чем в обучающих диалогах (train/make_dialogs.py), чтобы не мерить заучивание.
Считает долю ответов модели (а не запасной фразы), время и длину ответа; ответы сохраняет в JSON.

  LLAMA_URL=http://127.0.0.1:8084 python -m tools.chat_probe --csv data/check.csv --limit 40 --out chat_v3.json
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import statistics
import time

from app.chat import chat_reply
from app.tutor import LlamaCppBackend

OPEN = {"ru": "Объясни, что я сделал не так", "kk": "Маған қатемді түсіндірші"}
FOLLOW = {"ru": "А как это сделать?", "kk": "Оны қалай істеймін?"}


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--csv", default="data/check.csv")
    p.add_argument("--limit", type=int, default=40)
    p.add_argument("--out", default="chat_probe.json")
    args = p.parse_args()

    with open(args.csv, encoding="utf-8") as f:
        rows = [r for r in csv.DictReader(f) if r["is_correct"] == "false"][:args.limit]
    backend, log = LlamaCppBackend(), []
    for row in rows:
        req = {k: row[k] for k in ("language", "subject", "task", "correct_answer", "student_answer")}
        turns = [{"role": "user", "content": OPEN[row["language"]]}]
        for follow in (FOLLOW[row["language"]], None):
            t0 = time.perf_counter()
            r = chat_reply({**req, "messages": turns}, backend)
            log.append({"id": row["id"], "language": row["language"], "turn": len(turns) // 2 + 1,
                        "latency": round(time.perf_counter() - t0, 2), **r})
            if follow:
                turns += [{"role": "assistant", "content": r["reply"]}, {"role": "user", "content": follow}]

    def summary(items: list[dict]) -> dict:
        lat = sorted(x["latency"] for x in items)
        return {"replies": len(items),
                "model_share": round(sum(x["source"] == "model" for x in items) / len(items), 3),
                "latency_avg_s": round(statistics.mean(lat), 2),
                "latency_p95_s": lat[max(0, math.ceil(0.95 * len(lat)) - 1)],
                "chars_avg": round(statistics.mean(len(x["reply"]) for x in items))}

    result = {"summary": summary(log),
              "by_language": {lang: summary([x for x in log if x["language"] == lang]) for lang in ("ru", "kk")},
              "replies": log}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)
    print(json.dumps({k: result[k] for k in ("summary", "by_language")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
