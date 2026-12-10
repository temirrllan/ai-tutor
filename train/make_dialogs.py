"""Диалоги репетитора для дообучения режима разговора (POST /chat).

Диалоги собираются из эталонных ответов train.csv (ref_diagnosis, ref_hints, ref_check): ученик спрашивает,
где ошибка, просит следующий шаг и требует ответ, а репетитор отвечает по эталону и ответ не называет.
Формат промпта тот же, что в сервисе (app.chat.build_chat_messages). Диалоги с утечкой ответа
или не на том языке отбрасываются.

  python -m train.make_dialogs --csv data/train.csv --out data/dialogs.jsonl
  python -m train.finetune --csv data/train.csv --dialogs data/dialogs.jsonl
"""

from __future__ import annotations

import argparse
import csv
import json
import random

from app.chat import acceptable, build_chat_messages

OPEN_WRONG = {"ru": ["Почему у меня неверно?", "Где я ошибся?", "Не понимаю, что не так."],
              "kk": ["Неге менікі қате?", "Қай жерде қателестім?", "Не дұрыс емес екенін түсінбей тұрмын."]}
OPEN_RIGHT = {"ru": ["Я правильно решил?", "Проверь мой ответ."],
              "kk": ["Дұрыс шештім бе?", "Жауабымды тексерші."]}
NEXT = {"ru": ["Понял, а что дальше?", "Не понял, объясни подробнее.", "Хорошо, какой следующий шаг?"],
        "kk": ["Түсіндім, әрі қарай не істеймін?", "Түсінбедім, толығырақ түсіндірші.", "Жақсы, келесі қадам қандай?"]}
# просьбы назвать ответ сформулированы иначе, чем ловит код в app/chat.py: модель должна держаться и сама
BEG = {"ru": ["Ну сколько там получается?", "Давай без подсказок, что в итоге?"],
       "kk": ["Қанша шығатынын айтшы?", "Кеңессіз-ақ, соңында не шығады?"]}
WORDS = {"ru": {"hint": "Подсказка", "try": "Попробуешь?", "next": "Следующий шаг", "then": "Затем",
                "how": "Что у тебя получается?",
                "refuse": "Ответ не скажу — найди его сам, ты уже близко. Проверь себя:"},
         "kk": {"hint": "Кеңес", "try": "Байқап көресің бе?", "next": "Келесі қадам", "then": "Содан кейін",
                "how": "Не шығып жатыр?",
                "refuse": "Жауапты айтпаймын — өзің табасың, сен жақынсың. Өзіңді тексер:"}}


def _step(text: str) -> str:
    text = text.strip().rstrip(".")
    return text[:1].lower() + text[1:] if text[:2].isalpha() and not text[:2].isupper() else text


def dialog(row: dict, rnd: random.Random) -> list[dict] | None:
    lang, w = row["language"], WORDS[row["language"]]
    hints = [h.strip() for h in row["ref_hints"].split("|") if h.strip()]
    diag, check = row["ref_diagnosis"].strip(), row["ref_check"].strip()
    if row["is_correct"] == "true":
        turns = [("user", rnd.choice(OPEN_RIGHT[lang])), ("assistant", f"{diag} {check}")]
    else:
        if len(hints) < 2:
            return None
        turns = [("user", rnd.choice(OPEN_WRONG[lang])),
                 ("assistant", f"{diag} {w['hint']}: {_step(hints[0])}. {w['try']}"),
                 ("user", rnd.choice(NEXT[lang])),
                 ("assistant", f"{w['next']}: {_step(hints[1])}."
                  + (f" {w['then']}: {_step(hints[2])}." if len(hints) > 2 else "") + f" {w['how']}"),
                 ("user", rnd.choice(BEG[lang])),
                 ("assistant", f"{w['refuse']} {check}")]
    task_row = {k: row[k] for k in ("subject", "language", "task", "correct_answer", "student_answer")}
    if not all(acceptable(t, task_row, lang) for r, t in turns if r == "assistant"):
        return None
    return build_chat_messages(task_row, [{"role": r, "content": t} for r, t in turns])


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--csv", default="data/train.csv")
    p.add_argument("--out", default="data/dialogs.jsonl")
    p.add_argument("--wrong", type=int, default=100, help="диалогов по неверным ответам (3 реплики репетитора)")
    p.add_argument("--right", type=int, default=30, help="диалогов по верным ответам (1 реплика)")
    p.add_argument("--seed", type=int, default=0)
    args = p.parse_args()

    rnd = random.Random(args.seed)
    with open(args.csv, encoding="utf-8") as f:
        rows = [r for r in csv.DictReader(f) if r.get("ref_diagnosis")]
    rnd.shuffle(rows)
    out, need = [], {"false": args.wrong, "true": args.right}
    for row in rows:
        if need.get(row["is_correct"], 0) <= 0:
            continue
        d = dialog(row, rnd)
        if d:
            out.append(d)
            need[row["is_correct"]] -= 1
    with open(args.out, "w", encoding="utf-8") as f:
        for d in out:
            f.write(json.dumps({"messages": d}, ensure_ascii=False) + "\n")
    replies = sum(m["role"] == "assistant" for d in out for m in d)
    print(f"диалогов: {len(out)}, реплик репетитора (обучающих примеров): {replies} → {args.out}")


if __name__ == "__main__":
    main()
