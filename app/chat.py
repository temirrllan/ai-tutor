"""Разговор с учеником по задаче: POST /chat.

Приветствия, благодарности и просьбы «скажи ответ» обрабатывает код: мгновенно и без бреда.
Остальное отвечает та же модель с промптом prompts/chat.txt. Её ответ проверяется на утечку
верного ответа и на язык; если проверка не пройдена, вместо него уходит безопасная фраза.
"""

from __future__ import annotations

import re
from pathlib import Path

from app.leak import is_same_answer, leaks_answer
from app.tutor import user_message

ROOT = Path(__file__).resolve().parent.parent
CHAT_PROMPT = (ROOT / "prompts" / "chat.txt").read_text(encoding="utf-8").strip()
HISTORY = 6        # сколько последних реплик уходит модели: короче промпт — быстрее ответ
MAX_TOKENS = 120   # ответ в чате — 1–3 предложения
MAX_SENTENCES = 3
STOP = ["\n\n"]    # модель без диалогов в обучении пишет абзац за абзацем: хватает первого
KK_LETTERS = set("әғқңөұүһі")

PHRASES = {
    "greet": {"ru": "Привет! Я здесь. Давай разберём задачу: что у тебя не сходится?",
              "kk": "Сәлем! Мен осындамын. Есепті бірге талдайық: қай жерде түсінбедің?"},
    "greet_no_task": {"ru": "Привет! Я репетитор. Пришли задачу и свой ответ — помогу найти ошибку.",
                      "kk": "Сәлем! Мен репетитормын. Есепті және өз жауабыңды жібер — қатені табуға көмектесемін."},
    "no_task": {"ru": "Пришли условие задачи, верный ответ и свой ответ — тогда разберём по шагам.",
                "kk": "Есептің шартын, дұрыс жауапты және өз жауабыңды жібер — сонда қадам бойынша талдаймыз."},
    "thanks": {"ru": "Пожалуйста! Если что-то ещё непонятно — спрашивай.",
               "kk": "Оқасы жоқ! Тағы түсініксіз нәрсе болса, сұра."},
    "answer": {"ru": "Ответ я не скажу — так ты его не запомнишь. Давай сделаем следующий шаг вместе: что у тебя получилось сейчас?",
               "kk": "Жауапты айтпаймын — өзің тапсаң, есте жақсы қалады. Келесі қадамды бірге жасайық: қазір не шықты?"},
    "fallback": {"ru": "Давай по шагам: какой первый шаг решения ты сделал и что получил?",
                 "kk": "Қадам бойынша талдайық: шешудің бірінші қадамында не істедің және не шықты?"},
}

_GREET = re.compile(r"^(привет\w*|здравствуй\w*|салам\w*|сәлем\w*|салем\w*|ты тут|ты здесь|сен мұнда\w*|"
                    r"қалайсың|как дела|hi|hello|хай)\b", re.I)
_THANKS = re.compile(r"\b(спасибо|благодарю|рахмет|рақмет)\b", re.I)
_ASK_ANSWER = re.compile(r"(скажи|назови|дай|напиши)\s+(мне\s+)?(уже\s+|сразу\s+|просто\s+)*ответ|"
                         r"какой\s+(же\s+)?ответ|жауабы?н?\s+(айт|бер|жаз)\w*|жауабы?\s+қандай", re.I)


# частые казахские слова без особых букв: «Жауабын айтшы» тоже казахский
_KK_WORDS = re.compile(r"\b(жауап\w*|айтшы|неге|мен|сен|рахмет|түсінбедім)\b", re.I)


# фразы, после которых маленькая модель обычно выдаёт ответ (даже если его обрезал лимит токенов)
_ANSWER_PHRASE = re.compile(r"(правильн\w*|верн\w*)\s+ответ|ответ\s+(будет|равен|получится)|^\s*ответ\s*:|"
                            r"дұрыс\s+жауап|жауабы\s*:", re.I)


def tidy(raw: str, hide_answer: bool = True) -> str:
    """Первый абзац, без размышлений и без фраз, подводящих к ответу; не длиннее MAX_SENTENCES."""
    text = re.sub(r"<think>.*?(</think>|$)", "", raw or "", flags=re.S).strip()
    text = text.split("\n\n", 1)[0].strip()
    sentences = [s for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]
    kept = [s for s in sentences if not (hide_answer and _ANSWER_PHRASE.search(s))][:MAX_SENTENCES]
    return " ".join(kept).strip()


def detect_language(text: str, default: str) -> str:
    return "kk" if any(ch in KK_LETTERS for ch in text.lower()) or _KK_WORDS.search(text) else default


def intent(text: str) -> str | None:
    """Что можно ответить кодом, без модели."""
    t = text.strip()
    if _ASK_ANSWER.search(t):
        return "answer"
    short = len(t.split()) <= 4
    if short and _GREET.search(t):
        return "greet"
    if short and _THANKS.search(t):
        return "thanks"
    return None


def has_task(req: dict) -> bool:
    return all(str(req.get(k) or "").strip() for k in ("task", "correct_answer", "student_answer"))


def build_chat_messages(row: dict, turns: list[dict]) -> list[dict]:
    """Промпт модели. Тот же формат в обучении (train/make_dialogs.py) и в сервисе."""
    system = CHAT_PROMPT + "\n\n" + user_message(row)
    return [{"role": "system", "content": system},
            *({"role": t["role"], "content": t["content"]} for t in turns)]


def acceptable(text: str, row: dict, lang: str) -> bool:
    """Ответ модели можно отдать: не пустой, без утечки ответа и на нужном языке."""
    if not text:
        return False
    if not is_same_answer(row["student_answer"], row["correct_answer"]) \
            and leaks_answer(text, row["correct_answer"], row["task"]):
        return False
    return any(ch in KK_LETTERS for ch in text.lower()) == (lang == "kk")


def chat_reply(req: dict, backend) -> dict:
    """req: language, subject, task, correct_answer, student_answer, messages[{role, content}]."""
    turns = req["messages"]
    last = turns[-1]["content"]
    lang = detect_language(last, req.get("language") or "ru")
    kind = intent(last)
    if kind == "greet" and not has_task(req):
        kind = "greet_no_task"
    if kind is None and not has_task(req):
        kind = "no_task"
    if kind:
        return {"reply": PHRASES[kind][lang], "source": "rule"}
    if not hasattr(backend, "complete"):  # rule-бэкенд без модели
        return {"reply": PHRASES["fallback"][lang], "source": "rule"}

    row = {k: str(req.get(k) or "") for k in ("subject", "task", "correct_answer", "student_answer")}
    row["language"] = lang
    recent = turns[-HISTORY:]
    while recent and recent[0]["role"] != "user":
        recent = recent[1:]
    raw = backend.complete(build_chat_messages(row, recent), max_tokens=MAX_TOKENS, stop=STOP)
    # если ученик ответил верно, «это верный ответ» — похвала, а не утечка
    text = tidy(raw, hide_answer=not is_same_answer(row["student_answer"], row["correct_answer"]))
    if acceptable(text, row, lang):
        return {"reply": text, "source": "model"}
    return {"reply": PHRASES["fallback"][lang], "source": "fallback"}
