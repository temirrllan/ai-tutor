"""Диалоги свободного чата (POST /chat без привязанной задачи) от модели-учителя.

Ученик пишет что угодно по предмету («2+2 сколько?», «что такое производная», «объясни закон Ома»),
репетитор отвечает по делу, коротко (1–3 предложения) и заканчивает наводящим вопросом.
Промпт — ровно тот, что строит app.chat для свободного чата, поэтому обучение и сервис совпадают.
Каждая реплика проверяется: язык записи, длина. Выход — JSONL в формате data/dialogs.jsonl.

  python -m train.gen_chat --out data/dialogs_free.jsonl
"""

from __future__ import annotations

import argparse
import json
import os
import random
from concurrent.futures import ThreadPoolExecutor

from app.chat import build_chat_messages
from train.gen_synth import KAZAKH_LETTERS, SUBJECTS, chat, parse_json

LANGS = {"ru": "русском", "kk": "казахском"}


def gen_openers(url, model, subject, lang, n) -> list[str]:
    prompt = (f"Придумай {n} РАЗНЫХ первых сообщений, которые школьник или студент пишет ИИ-репетитору в чат "
              f"по предмету «{SUBJECTS[subject]}» на {LANGS[lang]} языке. Смешай: очень простые вопросы "
              "(например «2+2 сколько?», «сколько будет 7*8»), вопросы «что такое …», «объясни …», "
              "«как решать …», условия задач целиком с просьбой помочь, «я не понимаю тему …». "
              "Пиши как реальные ученики: коротко, иногда без знаков препинания. Ответь только JSON-массивом строк.")
    data = parse_json(chat(url, model, prompt, temperature=0.9))
    return [s.strip() for s in data if isinstance(s, str) and s.strip()] if isinstance(data, list) else []


def gen_dialog(url, model, subject, lang, opener) -> list[dict] | None:
    prompt = f"""Напиши диалог ИИ-репетитора с учеником на {LANGS[lang]} языке, предмет «{SUBJECTS[subject]}».
Первое сообщение ученика: «{opener}»
Правила для реплик репетитора:
- отвечает ПО СУТИ вопроса, без отговорок и без просьб прислать условие; факты и формулы — строго верные;
- если это вопрос-понятие («что такое», «объясни») — коротко и ясно объясняет с маленьким примером;
- если это задача или пример на вычисление (в том числе «2+2») — не пишет итоговое число, а даёт метод и первый шаг
  так, чтобы ученик сам получил ответ за минуту, и просит назвать результат;
- 1–3 предложения, обращение на «ты», в конце — один наводящий вопрос;
- когда ученик называет верный результат — подтверждает и коротко объясняет, почему верно; когда неверный — показывает, где ошибка.
Сделай 2 или 3 реплики репетитора (ученик отвечает между ними, иногда ошибается).
Ответь только JSON-массивом сообщений вида {{"role": "user"|"assistant", "content": "..."}}, первым — сообщение ученика выше."""
    data = parse_json(chat(url, model, prompt, temperature=0.7, max_tokens=1200))
    if not isinstance(data, list) or len(data) < 2:
        return None
    turns = [{"role": m.get("role"), "content": str(m.get("content", "")).strip()} for m in data if isinstance(m, dict)]
    if not turns or turns[0]["role"] != "user" or any(t["role"] not in ("user", "assistant") or not t["content"] for t in turns):
        return None
    for t in turns:
        if t["role"] == "assistant":
            kk = any(ch in KAZAKH_LETTERS for ch in t["content"].lower())
            if kk != (lang == "kk") or len(t["content"]) > 400 or "\n\n" in t["content"]:
                return None
    while turns and turns[-1]["role"] != "assistant":
        turns.pop()
    if len(turns) < 2:
        return None
    # тот же промпт, что app.chat строит для свободного чата
    row = {"language": lang, "subject": subject, "task": turns[0]["content"],
           "correct_answer": "не дан", "student_answer": "ученик ещё не решал"}
    return build_chat_messages(row, turns)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--out", default="data/dialogs_free.jsonl")
    p.add_argument("--per-group", type=int, default=60, help="первых сообщений на предмет и язык")
    p.add_argument("--url", default=os.getenv("TEACHER_URL", "http://127.0.0.1:8001"))
    p.add_argument("--model", default=os.getenv("TEACHER_MODEL", "judge"))
    p.add_argument("--workers", type=int, default=96)
    p.add_argument("--seed", type=int, default=0)
    args = p.parse_args()
    random.seed(args.seed)

    groups = [(s, lang) for s in SUBJECTS for lang in LANGS] * 2
    with ThreadPoolExecutor(args.workers) as ex:
        openers = list(ex.map(lambda g: [(g[0], g[1], o) for o in
                                         gen_openers(args.url, args.model, *g, args.per_group // 2)], groups))
    jobs = [j for js in openers for j in js]
    print(f"первых сообщений: {len(jobs)}", flush=True)

    def work(j):
        try:
            return gen_dialog(args.url, args.model, *j)
        except Exception:  # noqa: BLE001 — один сбойный запрос не роняет генерацию
            return None

    with ThreadPoolExecutor(args.workers) as ex:
        dialogs = [d for d in ex.map(work, jobs) if d]
    with open(args.out, "w", encoding="utf-8") as f:
        for d in dialogs:
            f.write(json.dumps({"messages": d}, ensure_ascii=False) + "\n")
    print(f"диалогов: {len(dialogs)} из {len(jobs)}; {args.out}", flush=True)


if __name__ == "__main__":
    main()
