"""Разговор с учеником по задаче: POST /chat.

Просьбу «скажи ответ» по задаче обрабатывает код; приветствия и болтовню — модель.
Чат без задачи: арифметику код считает сам и дальше ведёт как задачу с известным ответом;
иначе модель задаёт наводящие вопросы и не оценивает ответ, раз верного не знает.
Остальное отвечает та же модель с промптом prompts/chat.txt. Её ответ проверяется на утечку
верного ответа и на язык; если проверка не пройдена, вместо него уходит безопасная фраза.
"""

from __future__ import annotations

import ast
import math
import operator
import re
from fractions import Fraction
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


_OPS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv,
        ast.Pow: operator.pow, ast.USub: operator.neg}
_WORDS = [(r"умнож\w*|көбейт\w*", "*"), (r"раздел\w*|подел\w*|бөл\w*", "/"), (r"плюс|прибав\w*|қос\w*", "+"),
          (r"минус|отн\w*|азайт\w*", "-"), (r"\bна\b|\bи\b|\bжәне\b", " "), (r"×|·|х(?=\s*\d)", "*"), (":", "/"), ("\\^", "**")]


def _calc(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)):
        return Fraction(str(node.value))
    if isinstance(node, ast.BinOp) and type(node.op) in _OPS:
        a, b = _calc(node.left), _calc(node.right)
        if isinstance(node.op, ast.Pow) and (b.denominator != 1 or abs(b) > 10):
            raise ValueError
        return _OPS[type(node.op)](a, b)
    if isinstance(node, ast.UnaryOp) and type(node.op) in _OPS:
        return _OPS[type(node.op)](_calc(node.operand))
    raise ValueError


def _root(m: re.Match) -> str:
    n = int(m.group(1))
    r = math.isqrt(n)
    if r * r != n:
        raise ValueError  # корень не целый — считать не берёмся
    return f" {r} "


_SUFFIX = r"(?:\s*-?\s*[а-яёәғқңөұүһі]{0,4})?"  # «25тің», «3-ке», «81-дің»
_POWERS = [  # корни и степени → числа и **, до замены слов
    (r"(?:квадратн\w*\s+)?корн?\w*\s+(?:квадратн\w*\s+)?(?:из\s+)?(?:числа\s+)?(\d+)", _root),
    (r"√\s*\(?\s*(\d+)\s*\)?", _root),
    (r"(\d+)" + _SUFFIX + r"\s+(?:санының\s+|сан\w*\s+)?(?:квадрат\s+)?түбір\w*", _root),
    (r"(\d+)\s+в\s+квадрат\w*", r" \1**2 "), (r"(\d+)\s+в\s+куб\w*", r" \1**3 "),
    (r"(\d+)\s+в\s+(\d+)" + _SUFFIX + r"\s+степен\w*", r" \1**\2 "),
    (r"(\d+)\s+в\s+степен\w*\s+(\d+)", r" \1**\2 "),
    (r"(\d+)" + _SUFFIX + r"\s+(?:санының\s+)?квадрат\w*", r" \1**2 "),
    (r"(\d+)" + _SUFFIX + r"\s+(?:санының\s+)?куб\w*", r" \1**3 "),
    (r"(\d+)" + _SUFFIX + r"\s+(\d+)" + _SUFFIX + r"\s+дәреже\w*", r" \1**\2 "),
]


def _powers(t: str) -> str | None:
    try:
        for pat, rep in _POWERS:
            t = re.sub(pat, rep, t)
    except ValueError:
        return None
    return t


def arithmetic(text: str) -> str | None:
    """«умножить 6 на 6», «2+2», «1/3 + 1/4», «81 түбірі», «2 в кубе» → точный ответ; всё остальное → None."""
    low = text.lower().replace(",", ".")
    t = _powers(re.sub(r"(\d)-(?=[а-яёәғқңөұүһі])", r"\1 ", low))  # «3-ке» → «3 ке»
    if t is None:
        return None
    rooted = bool(re.search(r"корн?\w*|түбір|√", low))
    for pat, rep in _WORDS:
        t = re.sub(pat, rep, t)
    if re.search(r"[a-z]", t):  # x, y — уравнения и функции считать не берёмся
        return None
    t = re.sub(r"[а-яёәғқңөұүһі]+|[=?!]", " ", t)  # «сколько будет», «қанша», «выйдет», падежи
    if not re.search(r"\d", t) or re.search(r"[^\d\s.+\-*/()]", t):
        return None
    t = " ".join(t.split())
    num = r"(\d+(?:\.\d+)?(?:\*\*\d+)?)"
    t = re.sub(rf"^([*/+\-])\s*{num}\s+{num}$", r"\2\1\3", t)  # «умножить 6 на 6» → «* 6 6»
    t = re.sub(rf"^{num}\s+{num}\s*([*/+\-])$", r"\1\3\2", t)  # «1000 санын 100-ге бөлгенде» → «1000 100 /»
    if not rooted and not re.search(r"\d\s*(\*\*|[+\-*/])\s*[\d(]", t):  # одно число — не задача
        return None
    try:
        v = _calc(ast.parse(t, mode="eval").body)
    except Exception:
        return None
    return str(v.numerator) if v.denominator == 1 else f"{v.numerator}/{v.denominator}"


_PRAISE = re.compile(r"\b(вер(?:н|ен)\w*|правильн\w*|отличн\w*|молодец|точно|дұрыс\w*|керемет)\b", re.I)

FREE_PROMPT = ("Ты дружелюбный школьный репетитор. Отвечай коротко, на языке ученика, 1-3 предложения. "
               "Верного ответа ты не знаешь: никогда не пиши, что ответ верный или неверный. "
               "Если ученик просто здоровается или болтает — ответь по-человечески и спроси, с какой задачей помочь. "
               "Если просит объяснить тему — объясни просто, с примером. Если присылает задачу — не решай её "
               "за него, а задай наводящий вопрос.")


def chat_reply(req: dict, backend) -> dict:
    """req: language, subject, task, correct_answer, student_answer, messages[{role, content}]."""
    turns = req["messages"]
    last = turns[-1]["content"]
    # «6» или «2/7» языка не выдают: берём последнее сообщение ученика, где есть буквы
    wordy = [t["content"] for t in turns if t["role"] == "user" and re.search(r"[^\W\d_]", t["content"])]
    lang = detect_language(wordy[-1] if wordy else last, req.get("language") or "ru")
    # приветствия, «спасибо» и болтовню отвечает модель; кодом — только отказ назвать ответ задачи
    kind = intent(last) if has_task(req) else None
    if kind in ("greet", "thanks"):
        kind = None
    free = not has_task(req)
    # свободный чат: последнюю задачу ученика с числами считает код (вопросы самой модели не в счёт — она их выдумывает)
    solved_now = arithmetic(last) if free else None  # ученик только спросил — ответ ищет сам, не выдаём
    asked = next(((t["content"], a) for t in reversed(turns[:-1]) if t["role"] == "user" and (a := arithmetic(t["content"]))), None) \
        if free and not solved_now else None
    if asked and re.search(r"\d", last):  # ученик отвечает числом на последний вопрос — ответ знает код
        req = {**req, "subject": "math", "task": asked[0], "correct_answer": asked[1],
               "student_answer": re.findall(r"-?\d+(?:[.,/]\d+)?", last)[-1]}
        free = False
    computed = bool(asked) and not free
    if kind:
        return {"reply": PHRASES[kind][lang], "source": "rule"}
    if not hasattr(backend, "complete"):  # rule-бэкенд без модели
        return {"reply": PHRASES["fallback"][lang], "source": "rule"}

    row = {k: str(req.get(k) or "") for k in ("subject", "task", "correct_answer", "student_answer")}
    row["language"] = lang
    recent = turns[-HISTORY:]
    while recent and recent[0]["role"] != "user":
        recent = recent[1:]
    if free:  # свободный чат без задачи: обычный разговор, верного ответа модель не знает — не оценивает
        raw = backend.complete([{"role": "system", "content": FREE_PROMPT}, *recent], max_tokens=MAX_TOKENS, stop=STOP)
        text = " ".join(s for s in re.split(r"(?<=[.!?])\s+", tidy(raw, hide_answer=False))
                        if not _PRAISE.search(s) and not (solved_now and leaks_answer(s, solved_now, last)))
        if text and any(ch in KK_LETTERS for ch in text.lower()) == (lang == "kk"):
            return {"reply": text, "source": "model"}
        return {"reply": PHRASES["fallback"][lang], "source": "fallback"}
    if computed:  # реплики модели до этого — её же выдуманные вопросы: не сбиваем ими разбор
        recent = [turns[-1]]
    raw = backend.complete(build_chat_messages(row, recent), max_tokens=MAX_TOKENS, stop=STOP)
    if computed and not is_same_answer(row["student_answer"], row["correct_answer"]):
        # код знает, что ответ неверный: похвалу модели не пропускаем
        raw = " ".join(x for x in re.split(r"(?<=[.!?])\s+", tidy(raw, hide_answer=True)) if not _PRAISE.search(x))
    # если ученик ответил верно, «это верный ответ» — похвала, а не утечка
    text = tidy(raw, hide_answer=not is_same_answer(row["student_answer"], row["correct_answer"]))
    if acceptable(text, row, lang):
        return {"reply": text, "source": "model"}
    return {"reply": PHRASES["fallback"][lang], "source": "fallback"}
