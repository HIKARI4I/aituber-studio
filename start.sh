#!/usr/bin/env bash
# macOS / Linux 用の起動スクリプト
set -e
cd "$(dirname "$0")"

if [ ! -x ".venv/bin/python" ]; then
  echo "[setup] Python 仮想環境を作成します..."
  python3 -m venv .venv
  .venv/bin/python -m pip install --upgrade pip
fi
.venv/bin/python -m app.deps

if [ ! -f "config.yaml" ]; then
  cp config.example.yaml config.yaml
fi

exec .venv/bin/python -m app --open "$@"
