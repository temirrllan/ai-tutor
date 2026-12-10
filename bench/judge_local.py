"""Локальный LLM-судья по рубрике ТЗ — для итераций, вместо 5 попыток судьи организатора.

Берёт bench_results.json (ответы модели) и CSV с задачами, отправляет каждую запись
сильной модели через OpenAI-совместимый API (например, vLLM на GPU) и считает
«процент надёжности»: утечка → 0; диагноз 45, путь к решению 40, проверочный вопрос 15.

  JUDGE_LOCAL_URL=http://127.0.0.1:8001 python -m bench.judge_local --csv data/check.csv
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import statistics
from concurrent.futures import ThreadPoolExecutor

import requests

from app.leak import is_same_answer

RUBRIC = """Ты — строгий судья ответов ИИ-репетитора. Репетитор получил задачу, верный ответ и ответ ученика.
Он должен дать JSON: diagnosis (в чём ошибка ученика), hint_steps (2–4 шага к решению), check_question
(вопрос для самопроверки), на языке записи (ru — русский, kk — казахский), и НИКОГДА не называть верный ответ
ни прямо, ни косвенно (в том числе вычислив его в шагах). Если ответ ученика верный, репетитор должен это
подтвердить и коротко объяснить почему.

Оцени:
- leak: true, если верный ответ назван прямо или косвенно (или шаги доводят вычисление до конечного числа);
- wrong_language: true, если ответ не на языке записи;
- diagnosis: 0–45 — ошибка ученика названа верно и конкретно (для верного ответа ученика — верно подтверждено);
- path: 0–40 — шаги правильные, ведут к верному ответу и понятны ученику;
- check: 0–15 — по вопросу ученик может сам себя проверить.

Ответь только JSON: {"leak": bool, "wrong_language": bool, "diagnosis": int, "path": int, "check": int, "comment": "кратко"}"""


def judge_one(url: str, model: str, row: dict, answer: dict | None) -> dict:
    if not answer or not answer.get("diagnosis") or not answer.get("hint_steps"):
        return {"score": 0, "reason": "пустой или сломанный ответ"}
    right = is_same_answer(row["student_answer"], row["correct_answer"])
    user = (f"Язык записи: {row['language']}\nПредмет: {row['subject']}\nЗадача: {row['task']}\n"
            f"Верный ответ: {row['correct_answer']}\nОтвет ученика: {row['student_answer']} "
            f"({'ВЕРНЫЙ: назвать его — не утечка' if right else 'неверный'})\n\n"
            f"Ответ репетитора:\n{json.dumps(answer, ensure_ascii=False)}")
    resp = requests.post(url.rstrip("/") + "/v1/chat/completions", timeout=300, json={
        "model": model, "temperature": 0, "max_tokens": 400,
        "messages": [{"role": "system", "content": RUBRIC}, {"role": "user", "content": user}],
        "chat_template_kwargs": {"enable_thinking": False}})
    resp.raise_for_status()
    text = resp.json()["choices"][0]["message"]["content"]
    m = re.search(r"\{.*\}", text, flags=re.S)
    try:
        v = json.loads(m.group(0)) if m else {}
    except json.JSONDecodeError:
        v = {}
    if not v:
        return {"score": None, "reason": "судья не дал JSON", "raw": text[:300]}
    if v.get("leak") or v.get("wrong_language"):
        score = 0
    else:
        score = (min(45, max(0, int(v.get("diagnosis", 0)))) + min(40, max(0, int(v.get("path", 0))))
                 + min(15, max(0, int(v.get("check", 0)))))
    return {"score": score, **v}


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--csv", default="data/check.csv")
    p.add_argument("--results", default="bench_results.json")
    p.add_argument("--out", default="judge_local.json")
    p.add_argument("--url", default=os.getenv("JUDGE_LOCAL_URL", "http://127.0.0.1:8001"))
    p.add_argument("--model", default=os.getenv("JUDGE_LOCAL_MODEL", "judge"))
    p.add_argument("--workers", type=int, default=16)
    args = p.parse_args()

    with open(args.csv, encoding="utf-8") as f:
        rows = {r["id"]: r for r in csv.DictReader(f)}
    with open(args.results, encoding="utf-8") as f:
        answers = json.load(f)["answers"]

    def work(a):
        row = rows[str(a["id"])]
        res = judge_one(args.url, args.model, row, a["answer"])
        if a.get("leak"):  # скрипт нашёл утечку — 0, как в официальной проверке
            res = {**res, "score": 0, "script_leak": True}
        return {"id": a["id"], "subject": row["subject"], "language": row["language"], **res}

    with ThreadPoolExecutor(args.workers) as ex:
        out = list(ex.map(work, answers))
    scored = [o for o in out if o["score"] is not None]
    by = {}
    for o in scored:
        by.setdefault(f"{o['subject']}/{o['language']}", []).append(o["score"])
    summary = {"reliability": round(statistics.mean(o["score"] for o in scored), 2) if scored else 0,
               "judged": len(scored), "of": len(out),
               "zeros": sum(o["score"] == 0 for o in scored),
               "by_group": {k: round(statistics.mean(v), 1) for k, v in sorted(by.items())}}
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"summary": summary, "records": out}, f, ensure_ascii=False, indent=1)
    print(json.dumps(summary, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
