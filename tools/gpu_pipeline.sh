#!/usr/bin/env bash
# Полный цикл v6 на одном GPU-сервере (H100 80 ГБ): учитель в vLLM → synth3 → SFT (проверочная модель
# без отложенных тем + финальная) → GGUF q5_k_m → бенч на 4 ядрах CPU → локальный судья.
#   bash tools/gpu_pipeline.sh            (из корня репозитория; логи в logs/)
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p logs out
export PATH="$HOME/.local/bin:$PATH"
TEACHER="${TEACHER:-Qwen/Qwen3.5-27B-FP8}"
command -v uv >/dev/null || curl -LsSf https://astral.sh/uv/install.sh | sh

# 1. учитель / судья
if [ ! -d .venv-vllm ]; then uv venv -q -p 3.12 .venv-vllm && uv pip install -q -p .venv-vllm vllm; fi
nohup .venv-vllm/bin/vllm serve "$TEACHER" --served-model-name judge --port 8001 \
  --max-model-len 8192 --max-num-seqs 256 --gpu-memory-utilization 0.90 > logs/vllm.log 2>&1 &

# 2. окружение обучения (параллельно с загрузкой учителя)
if [ ! -d .venv-train ]; then
  uv venv -q -p 3.12 .venv-train
  uv pip install -q -p .venv-train torch -r requirements.txt
  uv pip install -q -p .venv-train -r requirements-train.txt --no-build-isolation || \
    uv pip install -q -p .venv-train "transformers>=5" accelerate safetensors sentencepiece flash-linear-attention
fi
PY=.venv-train/bin/python
until curl -sf localhost:8001/v1/models >/dev/null; do sleep 10; done
echo "teacher up $(date)"

# 3. третья порция синтетики по новым темам
[ -s data/synth3.csv ] || $PY -m train.gen_synth --out data/synth3.csv \
  --exclude data/train.csv data/synth.csv data/synth2.csv --topics-per-level 40 --batches 1 --seed 2 --workers 160 \
  2>&1 | tee logs/synth3.log

# 4. SFT: учитель больше не нужен до судейства — освобождаем GPU и учим две модели параллельно:
#    проверочную (без 8 отложенных тем) и финальную v6 — как v5, плюс synth3
pkill -f "vllm serve" || true; sleep 15
SYN="data/synth.csv data/synth2.csv data/synth3.csv"
[ -f out/ho6/train_stats.json ] || $PY -m train.finetune --csv data/ho_train.csv data/ho_train.csv $SYN \
  --dialogs data/dialogs.jsonl --seed 1 --out out/ho6 > logs/train_ho6.log 2>&1 &
[ -f out/v6/train_stats.json ] || $PY -m train.finetune --csv data/train.csv data/train.csv $SYN \
  --dialogs data/dialogs.jsonl --seed 1 --out out/v6 > logs/train_v6.log 2>&1 &
wait
nohup .venv-vllm/bin/vllm serve "$TEACHER" --served-model-name judge --port 8001 \
  --max-model-len 8192 --max-num-seqs 128 --gpu-memory-utilization 0.85 > logs/vllm2.log 2>&1 &

# 5. GGUF + бенч на CPU (4 ядра, как в ТЗ) + судья
until curl -sf localhost:8001/v1/models >/dev/null; do sleep 10; done &
for m in ho6 v6; do [ -f out/$m.gguf ] || PYTHON=$PY bash tools/build_gguf.sh out/$m out/$m.gguf q5_k_m; done
run_eval() {  # имя gguf csv cpus port
  local d="out/eval_$1_$(basename "$3" .csv)"; rm -rf "$d"; mkdir -p "$d"
  cp -r app bench prompts tools data "$d/"
  (cd "$d" && PATH="$PWD/../../.venv-train/bin:$PATH" CPUS=$4 PORT=$5 LLAMA_ARGS="--spec-type ngram-mod" \
     bash tools/eval_cpu.sh "../$2" --csv "$3" > bench.log 2>&1 && \
   ../../.venv-train/bin/python -m bench.judge_local --csv "$3" --out judge.json > judge.log 2>&1)
  echo "== $1 $3"; tail -n 12 "$d/judge.log"
}
run_eval ho6 ho6.gguf data/ho_eval.csv 0-3 8091 &
run_eval v6 v6.gguf data/check.csv 4-7 8092 &
wait
echo "PIPELINE DONE $(date)"
