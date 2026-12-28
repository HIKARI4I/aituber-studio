"""起動: python -m app [--config config.yaml]"""

from __future__ import annotations

import argparse
import logging
import socket
import sys



import uvicorn

from .config import load_config
from .server import create_app


def _port_in_use(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.5)
        return s.connect_ex((host, port)) == 0


def main() -> None:
    parser = argparse.ArgumentParser(description="AITuber サーバー")
    parser.add_argument("--config", "-c", default="config.yaml", help="設定ファイル（既定: config.yaml）")
    parser.add_argument("--port", type=int, help="ポート番号を上書き")
    parser.add_argument("--debug", action="store_true", help="詳細ログを出す")
    parser.add_argument("--open", action="store_true", help="起動後に操作パネルをブラウザで開く")
    args = parser.parse_args()

    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    logging.basicConfig(
        level=logging.DEBUG if args.debug else logging.INFO,
        format="%(asctime)s %(levelname)-7s [%(name)s] %(message)s",
        datefmt="%H:%M:%S",
    )
    for noisy in ("httpx", "httpx2", "httpcore", "websockets", "anthropic", "openai", "uvicorn.access"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    # ログをファイルにも残す（logs/aituber.log。困ったときに見返せるように）
    try:
        from logging.handlers import RotatingFileHandler

        from .config import ROOT

        (ROOT / "logs").mkdir(exist_ok=True)
        fh = RotatingFileHandler(ROOT / "logs" / "aituber.log", maxBytes=2_000_000, backupCount=3, encoding="utf-8", delay=True)
        fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)-7s [%(name)s] %(message)s"))
        fh.setLevel(logging.INFO)
        logging.getLogger().addHandler(fh)
    except Exception:
        pass

    cfg = load_config(args.config)
    if args.port:
        cfg.server["port"] = args.port
    cfg["_open_browser"] = args.open
    if cfg.server.host != "127.0.0.1" or not 1024 <= int(cfg.server.port) <= 65535:
        sys.exit("server.host は 127.0.0.1、port は 1024〜65535 にしてください。")
    if _port_in_use(cfg.server.host, int(cfg.server.port)):
        logging.error("ポート使用中です。既存のアプリを終了するか server.port を変更してください。")
        sys.exit(1)
    app = create_app(cfg)
    uvicorn.run(app, proxy_headers=False, host=cfg.server.host, port=int(cfg.server.port), log_level="warning")


if __name__ == "__main__":
    main()
