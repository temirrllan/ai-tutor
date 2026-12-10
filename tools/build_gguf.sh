#!/usr/bin/env bash
# HF-модель (папка) → model.gguf для llama.cpp на CPU.
#   bash tools/build_gguf.sh out/sft models/model.gguf [q8_0|q4_k_m|q5_k_m|...]
set -euo pipefail
SRC="$1"; OUT="$2"; QUANT="${3:-q8_0}"
LLAMA="${LLAMA_DIR:-$HOME/llama}"
BIN="$(bash "$(dirname "$0")/setup_llamacpp.sh" "$LLAMA" | tail -n1)"
F16="${OUT%.gguf}.f16.gguf"
PYTHONPATH="$LLAMA/src/gguf-py:${PYTHONPATH:-}" "${PYTHON:-python}" "$LLAMA/src/convert_hf_to_gguf.py" "$SRC" --outtype f16 --outfile "$F16"
if [ "$QUANT" = "f16" ]; then mv "$F16" "$OUT"; else
  LD_LIBRARY_PATH="$BIN" "$BIN/llama-quantize" "$F16" "$OUT" "$QUANT"
  rm -f "$F16"
fi
ls -la "$OUT"
