"""Полное дообучение (SFT) Qwen3.5-0.8B на эталонных ответах репетитора.

Вход — тот же промпт, что у сервиса (app.tutor.build_messages без few-shot),
цель — эталонный JSON (ref_diagnosis, ref_hints, ref_check). Лосс только по ответу.
Работает на любом GPU: bf16 там, где он есть (A100/H100), иначе fp16 (Kaggle T4).

  python -m train.finetune --csv data/train.csv --out out/sft
  python -m train.finetune --csv data/train.csv --dialogs data/dialogs.jsonl --out out/sft  # + режим /chat
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import random

from app.tutor import DEFAULT_MODEL_ID, build_messages, reference_json


def load_rows(paths: list[str]) -> list[dict]:
    rows = []
    for path in paths:
        with open(path, encoding="utf-8") as f:
            rows += [r for r in csv.DictReader(f) if r.get("ref_diagnosis")]
    return rows


def load_model(model_id: str, dtype):
    try:
        from transformers import AutoModelForCausalLM
        return AutoModelForCausalLM.from_pretrained(model_id, torch_dtype=dtype)
    except (ValueError, KeyError):
        # Qwen3.5 опубликована как image-text-to-text
        from transformers import AutoModelForImageTextToText
        return AutoModelForImageTextToText.from_pretrained(model_id, torch_dtype=dtype)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--csv", nargs="+", default=["data/train.csv"])
    p.add_argument("--dialogs", default="", help="JSONL с диалогами для POST /chat (train/make_dialogs.py)")
    p.add_argument("--out", default="out/sft")
    p.add_argument("--model", default=os.getenv("MODEL_ID", DEFAULT_MODEL_ID))
    p.add_argument("--epochs", type=float, default=3)
    p.add_argument("--lr", type=float, default=2e-5)
    p.add_argument("--batch", type=int, default=16, help="эффективный размер батча")
    p.add_argument("--micro", type=int, default=8, help="примеров на шаг GPU")
    p.add_argument("--max-len", type=int, default=1024)
    p.add_argument("--seed", type=int, default=0)
    # для GPU на 16 ГБ (Kaggle T4): 8-битный AdamW и пересчёт активаций, иначе полное дообучение не влезает
    p.add_argument("--optim", default="adamw_torch", help="adamw_torch (H100) или adamw_bnb_8bit (T4)")
    p.add_argument("--grad-ckpt", action="store_true", help="gradient checkpointing: меньше памяти, медленнее")
    args = p.parse_args()

    import torch
    from transformers import AutoTokenizer, Trainer, TrainingArguments

    random.seed(args.seed)
    bf16 = torch.cuda.is_available() and torch.cuda.is_bf16_supported()
    dtype = torch.bfloat16 if bf16 else torch.float32  # на T4: веса fp32 + autocast fp16
    tok = AutoTokenizer.from_pretrained(args.model)
    model = load_model(args.model, dtype)
    model.config.use_cache = False
    end = "<|im_end|>"

    def encode(row: dict) -> dict:
        prompt = tok.apply_chat_template(build_messages(row, []), tokenize=False,
                                         add_generation_prompt=True, enable_thinking=False)
        p_ids = tok(prompt, add_special_tokens=False)["input_ids"]
        t_ids = tok(reference_json(row) + end, add_special_tokens=False)["input_ids"]
        ids = (p_ids + t_ids)[:args.max_len]
        labels = ([-100] * len(p_ids) + t_ids)[:args.max_len]
        return {"input_ids": ids, "labels": labels}

    def encode_dialog(messages: list[dict]) -> list[dict]:
        # по примеру на каждую реплику репетитора; промпт — как в сервисе при генерации
        out = []
        for i, m in enumerate(messages):
            if m["role"] != "assistant":
                continue
            prompt = tok.apply_chat_template(messages[:i], tokenize=False,
                                             add_generation_prompt=True, enable_thinking=False)
            p_ids = tok(prompt, add_special_tokens=False)["input_ids"]
            t_ids = tok(m["content"] + end, add_special_tokens=False)["input_ids"]
            out.append({"input_ids": (p_ids + t_ids)[:args.max_len],
                        "labels": ([-100] * len(p_ids) + t_ids)[:args.max_len]})
        return out

    rows = load_rows(args.csv)
    random.shuffle(rows)
    data = [encode(r) for r in rows]
    if args.dialogs:
        with open(args.dialogs, encoding="utf-8") as f:
            dialog_data = [x for line in f if line.strip() for x in encode_dialog(json.loads(line)["messages"])]
        print(f"реплик из диалогов: {len(dialog_data)}", flush=True)
        data += dialog_data
        random.shuffle(data)
    print(f"примеров: {len(data)}; макс. длина: {max(len(d['input_ids']) for d in data)} токенов", flush=True)

    pad = tok.pad_token_id if tok.pad_token_id is not None else tok.eos_token_id

    def collate(batch: list[dict]) -> dict:
        # длина кратна 128: меньше разных форм — ядра triton не перенастраиваются на каждом шаге
        n = -(-max(len(b["input_ids"]) for b in batch) // 128) * 128
        ids = [b["input_ids"] + [pad] * (n - len(b["input_ids"])) for b in batch]
        lab = [b["labels"] + [-100] * (n - len(b["labels"])) for b in batch]
        att = [[1] * len(b["input_ids"]) + [0] * (n - len(b["input_ids"])) for b in batch]
        return {"input_ids": torch.tensor(ids), "labels": torch.tensor(lab),
                "attention_mask": torch.tensor(att)}

    targs = TrainingArguments(
        output_dir=args.out + "_ckpt", num_train_epochs=args.epochs, learning_rate=args.lr,
        per_device_train_batch_size=args.micro,
        gradient_accumulation_steps=max(1, args.batch // args.micro),
        lr_scheduler_type="cosine", weight_decay=0.0,
        warmup_steps=max(1, int(0.03 * args.epochs * len(data) / args.batch)),
        bf16=bf16, fp16=torch.cuda.is_available() and not bf16,
        logging_steps=10, save_strategy="no", report_to=[], seed=args.seed,
        remove_unused_columns=False, dataloader_num_workers=2,
        optim=args.optim, gradient_checkpointing=args.grad_ckpt)
    trainer = Trainer(model=model, args=targs, train_dataset=data, data_collator=collate)
    result = trainer.train()

    model.config.use_cache = True
    model.save_pretrained(args.out, safe_serialization=True)
    tok.save_pretrained(args.out)
    stats = {"examples": len(data), **vars(args), "train_loss": result.training_loss,
             "runtime_s": result.metrics.get("train_runtime"),
             "log": trainer.state.log_history}
    with open(os.path.join(args.out, "train_stats.json"), "w", encoding="utf-8") as f:
        json.dump(stats, f, ensure_ascii=False, indent=1)
    print(f"модель сохранена в {args.out}; loss {result.training_loss:.4f}", flush=True)


if __name__ == "__main__":
    main()
