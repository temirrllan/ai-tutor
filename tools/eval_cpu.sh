#!/usr/bin/env bash
# Бенч модели как в контейнере ТЗ: llama-server на 4 ядрах CPU, сервис в процессе, data/check.csv.
#   bash tools/eval_cpu.sh models/model.gguf [доп. аргументы run_bench]
set -euo pipefail
GGUF="$1"; shift || true
LLAMA="${LLAMA_DIR:-$HOME/llama}"
BIN="$(bash "$(dirname "$0")/setup_llamacpp.sh" "$LLAMA" | tail -n1)"
PORT="${PORT:-8081}"
LD_LIBRARY_PATH="$BIN" taskset -c "${CPUS:-0-3}" "$BIN/llama-server" -m "$GGUF" --host 127.0.0.1 --port "$PORT" \
  -t 4 -c 4096 ${LLAMA_ARGS:-} --log-disable &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT
for _ in $(seq 1 120); do curl -sf "http://127.0.0.1:$PORT/health" >/dev/null && break; sleep 1; done
TUTOR_BACKEND=llamacpp LLAMA_URL="http://127.0.0.1:$PORT" FEWSHOT_K="${FEWSHOT_K:-0}" \
  python -m bench.run_bench --csv data/check.csv --examples 2 "$@"
