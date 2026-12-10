"""Синтетические обучающие данные от модели-учителя (дистилляция), чтобы репетитор
переносил навык на темы, которых нет в data/train.csv.

Учитель — сильная открытая модель через OpenAI-совместимый API (мы брали Qwen3.5-27B-FP8
в vLLM). Шаг 1: учитель предлагает темы по предмету и уровню. Шаг 2: по каждой теме
пишет задачи с верным ответом, типичным ответом ученика и эталонным ответом репетитора
в формате train.csv. Каждая запись проверяется: формат, 2–4 шага, язык, нет утечки
верного ответа (app.leak), неверный ответ ученика действительно отличается от верного.

  python -m train.gen_synth --out data/synth.csv --exclude data/train.csv
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import random
import re
from concurrent.futures import ThreadPoolExecutor

import requests

from app.leak import is_same_answer, leaks_answer

SUBJECTS = {"math": "математика", "physics": "физика", "chemistry": "химия", "informatics": "информатика"}
LEVELS = ["старшая школа", "вуз"]
KAZAKH_LETTERS = set("әғқңөұүһі")
FIELDS = ["id", "subject", "level", "topic", "language", "task", "correct_answer", "student_answer",
          "is_correct", "error_type", "ref_diagnosis", "ref_hints", "ref_check"]


def chat(url: str, model: str, prompt: str, temperature: float = 0.7, max_tokens: int = 3000) -> str:
    resp = requests.post(url.rstrip("/") + "/v1/chat/completions", timeout=600, json={
        "model": model, "temperature": temperature, "max_tokens": max_tokens,
        "messages": [{"role": "user", "content": prompt}],
        "chat_template_kwargs": {"enable_thinking": False}})
    resp.raise_for_status()
    return resp.json()["choices"][0]["message"]["content"]


def parse_json(text: str):
    m = re.search(r"(\[.*\]|\{.*\})", text, flags=re.S)
    if not m:
        return None
    try:
        return json.loads(m.group(1))
    except json.JSONDecodeError:
        return None


def gen_topics(url, model, subject, level, n, exclude: set[str]) -> list[str]:
    prompt = (f"Составь список из {n} разных узких тем задач по предмету «{SUBJECTS[subject]}», уровень: {level} "
              "(11 класс и ЕНТ для школы; первый курс университета, как в учебниках OpenStax, для вуза). "
              "Каждая тема — 2–5 слов по-русски, по ней можно составить задачу с одним числовым или коротким ответом. "
              f"Не используй эти темы: {', '.join(sorted(exclude))}. "
              "Ответь только JSON-массивом строк.")
    data = parse_json(chat(url, model, prompt, temperature=0.8))
    if not isinstance(data, list):
        return []
    low = {e.lower() for e in exclude}
    return [t.strip() for t in data if isinstance(t, str) and t.strip() and t.strip().lower() not in low]


def style_examples(rows: list[dict], subject: str, k: int = 2) -> str:
    pool = [r for r in rows if r["subject"] == subject]
    picked = random.sample(pool, min(k, len(pool)))
    return "\n".join(json.dumps({f: r[f] for f in FIELDS[3:]}, ensure_ascii=False) for r in picked)


def gen_examples(url, model, subject, level, topic, lang, n_wrong, n_right, examples) -> list[dict]:
    lang_name = "казахском" if lang == "kk" else "русском"
    prompt = f"""Ты составляешь обучающие данные для ИИ-репетитора по предмету «{SUBJECTS[subject]}», уровень: {level}, тема: «{topic}».
Составь {n_wrong + n_right} РАЗНЫХ задач на {lang_name} языке ({lang}). В {n_wrong} из них ученик ответил неверно (типичная ошибка по теме), в {n_right} — верно.
Для каждой задачи:
- task: условие с конкретными числами, однозначный короткий ответ (число с единицами или короткое выражение); если нужно округление — укажи его в условии;
- correct_answer: верный ответ — ВЫЧИСЛИ ЕГО АККУРАТНО, проверь дважды;
- student_answer: ответ ученика (для неверных — результат конкретной типичной ошибки);
- is_correct: true/false; error_type: короткий английский идентификатор ошибки (snake_case) или "none";
- ref_diagnosis: 1–2 предложения, в чём именно ошибка ученика (или почему ответ верный), обращение на «ты»;
- ref_hints: 2–4 коротких шага к решению, которые НЕ называют и НЕ вычисляют до конца верный ответ;
- ref_check: проверочный вопрос, по которому ученик сам проверит себя (не про эту же задачу с ответом).
Все текстовые поля — на {lang_name} языке. Верный ответ не должен появляться в ref_diagnosis, ref_hints, ref_check.
Пример стиля (другие темы):
{examples}
Ответь только JSON-массивом объектов с полями task, correct_answer, student_answer, is_correct, error_type, ref_diagnosis, ref_hints, ref_check."""
    data = parse_json(chat(url, model, prompt))
    return data if isinstance(data, list) else []


def valid(ex: dict, lang: str) -> dict | None:
    try:
        task, correct, student = str(ex["task"]).strip(), str(ex["correct_answer"]).strip(), str(ex["student_answer"]).strip()
        hints = ex["ref_hints"]
        hints = [str(h).strip() for h in (hints if isinstance(hints, list) else str(hints).split("|")) if str(h).strip()]
        diag, check = str(ex["ref_diagnosis"]).strip(), str(ex["ref_check"]).strip()
    except (KeyError, TypeError):
        return None
    if not (task and correct and student and diag and check) or not 2 <= len(hints) <= 4:
        return None
    right = is_same_answer(student, correct)
    if (str(ex.get("is_correct")).lower() in ("true", "1")) != right:
        return None  # пометка не совпадает с ответами
    text = " ".join([diag, *hints, check])
    if not right and leaks_answer(text, correct, task):
        return None
    if any(ch in KAZAKH_LETTERS for ch in text.lower()) != (lang == "kk"):
        return None
    return {"task": task, "correct_answer": correct, "student_answer": student,
            "is_correct": "true" if right else "false", "error_type": str(ex.get("error_type", "none")),
            "ref_diagnosis": diag, "ref_hints": " | ".join(hints), "ref_check": check}


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--out", default="data/synth.csv")
    p.add_argument("--style", default="data/train.csv", help="откуда брать примеры стиля")
    p.add_argument("--exclude", nargs="*", default=["data/train.csv"], help="CSV, темы которых не повторять")
    p.add_argument("--exclude-topics", nargs="*", default=[], help="ещё темы, которые не брать")
    p.add_argument("--topics-per-level", type=int, default=30)
    p.add_argument("--batches", type=int, default=2, help="запросов на тему и язык (по 4 задачи)")
    p.add_argument("--url", default=os.getenv("TEACHER_URL", "http://127.0.0.1:8001"))
    p.add_argument("--model", default=os.getenv("TEACHER_MODEL", "judge"))
    p.add_argument("--workers", type=int, default=32)
    p.add_argument("--seed", type=int, default=0)
    args = p.parse_args()
    random.seed(args.seed)

    with open(args.style, encoding="utf-8") as f:
        style_rows = [r for r in csv.DictReader(f) if r.get("ref_diagnosis")]
    exclude = set(args.exclude_topics)
    for path in args.exclude:
        with open(path, encoding="utf-8") as f:
            exclude |= {r["topic"] for r in csv.DictReader(f)}

    jobs = [(s, lv) for s in SUBJECTS for lv in LEVELS]
    with ThreadPoolExecutor(args.workers) as ex:
        topic_lists = list(ex.map(lambda j: gen_topics(args.url, args.model, *j, args.topics_per_level, exclude), jobs))
    topics, seen = [], set(e.lower() for e in exclude)
    for (s, lv), ts in zip(jobs, topic_lists):
        for t in ts:
            if t.lower() not in seen:
                seen.add(t.lower())
                topics.append((s, lv, t))
    print(f"тем: {len(topics)}", flush=True)
    with open(os.path.splitext(args.out)[0] + "_topics.json", "w", encoding="utf-8") as f:
        json.dump(topics, f, ensure_ascii=False, indent=1)

    tasks = [(s, lv, t, lang) for s, lv, t in topics for lang in ("ru", "kk") for _ in range(args.batches)]

    def work(job):
        s, lv, t, lang = job
        try:
            raw = gen_examples(args.url, args.model, s, lv, t, lang, 3, 1, style_examples(style_rows, s))
        except Exception:  # noqa: BLE001 — один сбойный запрос не должен ронять генерацию
            return [], 0
        out = [dict(v, subject=s, level=lv, topic=t, language=lang) for v in (valid(e, lang) for e in raw if isinstance(e, dict)) if v]
        return out, len(raw)

    with ThreadPoolExecutor(args.workers) as ex:
        results = list(ex.map(work, tasks))
    rows = [r for out, _ in results for r in out]
    total = sum(n for _, n in results)
    for i, r in enumerate(rows, 1):
        r["id"] = f"s{i}"
    with open(args.out, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)
    print(f"записей: {len(rows)} из {total} сгенерированных (прошли проверку {len(rows) / max(total, 1):.0%}); "
          f"{args.out}", flush=True)


if __name__ == "__main__":
    main()
