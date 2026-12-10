"""HTTP-сервис репетитора: POST /tutor (JSON для оценки) и POST /chat (разговор по задаче).

Запуск: uvicorn app.server:app --host 0.0.0.0 --port 8000
"""

from typing import Literal

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from app.chat import chat_reply
from app.tutor import Tutor

app = FastAPI(title="AI Tutor")
tutor = Tutor()


class TutorRequest(BaseModel):
    id: str | int | None = None
    subject: str
    language: str
    task: str
    correct_answer: str
    student_answer: str


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/tutor")
def answer(req: TutorRequest):
    parsed, _ = tutor.answer(req.model_dump())
    if parsed is None:
        # формат сломан: возвращаем пустой ответ, проверка засчитает 0
        return {"diagnosis": "", "hint_steps": [], "check_question": ""}
    return parsed.to_dict()


class ChatTurn(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class ChatRequest(BaseModel):
    language: Literal["ru", "kk"] = "ru"
    subject: str = Field("", max_length=50)
    task: str = Field("", max_length=4000)
    correct_answer: str = Field("", max_length=500)
    student_answer: str = Field("", max_length=500)
    messages: list[ChatTurn] = Field(min_length=1, max_length=20)


@app.post("/chat")
def chat(req: ChatRequest):
    data = req.model_dump()
    if data["messages"][-1]["role"] != "user":
        raise HTTPException(422, "последняя реплика должна быть от ученика")
    return chat_reply(data, tutor.backend)
