"""Проверки режима разговора: python -m tests.test_chat (или pytest)."""

import csv
import random

from app.chat import PHRASES, acceptable, chat_reply
from app.tutor import Tutor
from train.make_dialogs import dialog

TASK = {"language": "ru", "subject": "math", "task": "Вычислите 1/3 + 1/4",
        "correct_answer": "7/12", "student_answer": "2/7"}


class Fake:
    """Модель-заглушка: запоминает промпт и возвращает заданный текст."""

    def __init__(self, text):
        self.text, self.calls = text, []

    def complete(self, messages, max_tokens=None, stop=None):
        self.calls.append(messages)
        self.stop = stop
        return self.text


def ask(text, backend, **extra):
    return chat_reply({**TASK, **extra, "messages": [{"role": "user", "content": text}]}, backend)


def test_greetings_and_thanks_skip_the_model():
    m = Fake("не должно вызываться")
    assert ask("Ты тут?", m)["reply"] == PHRASES["greet"]["ru"]
    assert ask("Сәлем", m, task="")["reply"] == PHRASES["greet_no_task"]["kk"]
    assert ask("Спасибо!", m)["reply"] == PHRASES["thanks"]["ru"]
    assert ask("Рахмет!", m)["reply"] == PHRASES["thanks"]["kk"]
    assert ask("Просто скажи ответ", m)["reply"] == PHRASES["answer"]["ru"]
    assert ask("Жауабын айтшы", m)["reply"] == PHRASES["answer"]["kk"]
    assert m.calls == []


def test_no_task_asks_for_it():
    assert ask("Объясни производную", Fake("x"), task="")["reply"] == PHRASES["no_task"]["ru"]


def test_model_answer_passes_checks():
    m = Fake("<think>хм</think>Ты сложил числители и знаменатели отдельно. Какой общий знаменатель у 3 и 4?")
    r = ask("Привет, а где я ошибся в этой задаче?", m)
    assert r["source"] == "model" and r["reply"].startswith("Ты сложил")
    system = m.calls[0][0]["content"]
    assert "Верный ответ: 7/12" in system and m.calls[0][-1]["role"] == "user"


def test_leak_and_wrong_language_fall_back():
    assert ask("Где ошибка?", Fake("Правильно будет 7/12."))["source"] == "fallback"
    assert ask("Где ошибка?", Fake("Ответ примерно 0,583."))["source"] == "fallback"
    kk = ask("Қай жерде қателестім?", Fake("Ты сложил числители."))  # русский ответ на казахский вопрос
    assert kk["source"] == "fallback" and kk["reply"] == PHRASES["fallback"]["kk"]


def test_reply_is_cut_to_first_paragraph_without_answer_phrases():
    m = Fake("Ты сложил знаменатели. Найди общий знаменатель. Какой он?\n\nЕщё абзац.\n\nПравильный ответ: 1/3 + 1")
    r = ask("Не понимаю, где ошибка", m)
    assert r == {"reply": "Ты сложил знаменатели. Найди общий знаменатель. Какой он?", "source": "model"}
    assert m.stop == ["\n\n"]
    cut = ask("Где ошибка?", Fake("Сначала приведи к общему знаменателю. Правильный ответ будет 1/3 + 1"))
    assert cut["reply"] == "Сначала приведи к общему знаменателю."
    kk = ask("Қай жерде қателестім?", Fake("Бөлімдерді қостың. Дұрыс жауап: 7"))
    assert kk["reply"] == "Бөлімдерді қостың."
    assert ask("Где ошибка?", Fake("Правильный ответ: 1/3 + 1"))["source"] == "fallback"
    right = ask("Я правильно решил?", Fake("Да, это верный ответ! Как ты нашёл общий знаменатель?"), student_answer="7/12")
    assert right["reply"] == "Да, это верный ответ! Как ты нашёл общий знаменатель?"


def test_history_is_trimmed_and_starts_with_user():
    m = Fake("Хорошо. Что дальше?")
    turns = [{"role": "user" if i % 2 == 0 else "assistant", "content": f"реплика {i}"} for i in range(11)]
    chat_reply({**TASK, "messages": turns}, m)
    sent = m.calls[0][1:]
    assert len(sent) <= 6 and sent[0]["role"] == "user" and sent[-1]["content"] == "реплика 10"


def test_rule_backend_has_no_model():
    assert ask("Где я ошибся?", Tutor("rule").backend)["source"] == "rule"


def test_tutor_json_mode_still_works():
    parsed, _ = Tutor("rule").answer(TASK)
    assert parsed and parsed.diagnosis and parsed.hint_steps


class Seq(Fake):
    """Заглушка /tutor: отдаёт ответы по очереди, запоминает температуру."""

    def __init__(self, *texts):
        super().__init__(None)
        self.texts, self.temps = list(texts), []

    def complete(self, messages, max_tokens=None, stop=None, temperature=0.0):
        self.temps.append(temperature)
        return self.texts.pop(0)

    def generate(self, row, fewshot):
        return self.complete([])


GOOD = '{"diagnosis": "Ты сложил числители и знаменатели.", "hint_steps": ["Найди общий знаменатель", "Сложи числители"], "check_question": "Сколько будет 1/2 + 1/2?"}'


def tutor_with(backend):
    t = Tutor("rule")
    t.backend = backend
    return t


def test_tutor_retries_broken_json_with_temperature():
    b = Seq('{"diagnosis": "Ты', GOOD)
    parsed, _ = tutor_with(b).answer(TASK)
    assert parsed.hint_steps == ["Найди общий знаменатель", "Сложи числители"] and b.temps == [0.0, 0.7]


def test_tutor_falls_back_to_template_in_record_language():
    kk = {**TASK, "language": "kk"}
    parsed, _ = tutor_with(Seq(GOOD, "мусор")).answer(kk)  # русский ответ на kk-запись, затем сломанный
    assert parsed.diagnosis and parsed.hint_steps and any(ch in "әғқңөұүһі" for ch in parsed.text())


def test_tutor_good_answer_is_not_retried():
    b = Seq(GOOD)
    assert tutor_with(b).answer(TASK)[0].diagnosis and b.temps == [0.0]


def test_training_dialogs_never_leak():
    rnd = random.Random(0)
    with open("data/train.csv", encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    made = [(d, r) for d, r in ((dialog(r, rnd), r) for r in rows) if d]
    assert len(made) > 1000
    for d, row in made:
        assert all(acceptable(m["content"], row, row["language"]) for m in d if m["role"] == "assistant")

if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
