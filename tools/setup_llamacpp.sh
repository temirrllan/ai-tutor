#!/usr/bin/env bash
# llama.cpp той же версии, что в базовом образе организатора (b13075):
# готовая CPU-сборка (llama-server, llama-quantize) + исходники для convert_hf_to_gguf.py.
#   bash tools/setup_llamacpp.sh [папка]
set -euo pipefail
TAG="${LLAMA_TAG:-b13075}"
DEST="${1:-$HOME/llama}"
mkdir -p "$DEST/bin"
if [ ! -f "$DEST/bin/.done" ]; then
  curl -fsSL "https://github.com/ggml-org/llama.cpp/releases/download/${TAG}/llama-${TAG}-bin-ubuntu-x64.tar.gz" \
    | tar xz -C "$DEST/bin"
  find "$DEST/bin" -type f -exec chmod +x {} +
  touch "$DEST/bin/.done"
fi
[ -d "$DEST/src" ] || git clone -q --depth 1 --branch "$TAG" https://github.com/ggml-org/llama.cpp "$DEST/src"
BIN="$(dirname "$(find "$DEST/bin" -type f -name llama-server | head -n1)")"
echo "$BIN"
