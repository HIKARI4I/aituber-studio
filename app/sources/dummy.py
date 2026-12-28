"""練習用のダミーコメント: 決めた間隔で、用意したコメントを1つずつ流す（操作パネルの「ダミーコメント」）。

- ダミーコメントは「雑談と交互」に答える（1つ答えたら、次は雑談をはさむ）。本物のコメントが先
- 配信画面のコメント欄には「ダミー」と小さく出る（視聴者が本物のコメントと思わないように）
- コメントの一覧と間隔は data/dummy.json に残る（流すかどうかは、起動するたびに「止まっている」から始まる）
"""

from __future__ import annotations

import asyncio
import json
import logging
import random
import time

from ..config import resolve_path
from .base import ChatSource, Comment

log = logging.getLogger("dummy")

DEFAULT_LINES = [
    "こんばんは！",
    "初見です、よろしくお願いします",
    "今日もかわいいね",
    "今日のおすすめは？",
    "好きな食べ物は？",
    "最近なんのゲームしてるの？",
    "今日はどんな一日だった？",
    "最近ハマっていることは？",
    "次の配信も楽しみ！",
]
DEFAULT_NAMES = ["みかん", "ゆうと", "さくら", "もちこ", "ねこまる", "りく", "あおい", "カイ", "しずく", "たまご", "ぽんず", "ハル"]


class DummyFeed(ChatSource):
    name = "ダミー"

    def __init__(self, on_comment) -> None:
        super().__init__(on_comment)
        self.path = resolve_path("data/dummy.json")
        self.enabled = False
        self.interval = 10.0
        self.lines: list[str] = list(DEFAULT_LINES)
        self.names: list[str] = list(DEFAULT_NAMES)
        self.sent = 0
        self._bag: list[str] = []
        self._next_at = 0.0
        self._load()
        self.status = "止まっています"

    # ------------------------------------------------------------------ 設定
    def _load(self) -> None:
        try:
            d = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        lines = [str(x).strip() for x in d.get("lines") or [] if str(x).strip()]
        if lines:
            self.lines = lines
        try:
            self.interval = max(3.0, min(600.0, float(d.get("interval") or self.interval)))
        except (TypeError, ValueError):
            pass

    def _save(self) -> None:
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps({"interval": self.interval, "lines": self.lines}, ensure_ascii=False, indent=1), encoding="utf-8")
        except OSError as e:
            log.warning("ダミーコメントの設定を保存できませんでした: %s", e)

    def info(self) -> dict:
        return {"type": "dummy", "enabled": self.enabled, "interval": self.interval, "lines": self.lines, "sent": self.sent}

    def update(self, enabled=None, interval=None, lines=None) -> dict:
        if lines is not None:
            if isinstance(lines, str):
                lines = lines.splitlines()
            cleaned = [str(x).strip() for x in lines if str(x).strip()]
            self.lines = cleaned[:500] or list(DEFAULT_LINES)
            self._bag = []
        if interval is not None:
            try:
                self.interval = max(3.0, min(600.0, float(interval)))
            except (TypeError, ValueError):
                pass
        if lines is not None or interval is not None:
            self._save()
        if enabled is not None and bool(enabled) != self.enabled:
            self.enabled = bool(enabled)
            self._next_at = time.monotonic() + 2.0  # 押してすぐ1つ目
            log.info("ダミーコメントを%s（%g 秒おき）", "流しはじめました" if self.enabled else "止めました", self.interval)
        self.status = f"流しています（{self.interval:g} 秒おき）" if self.enabled else "止まっています"
        return self.info()

    # ------------------------------------------------------------------ 流す
    def _pick_line(self) -> tuple[str, str]:
        if not self._bag:
            self._bag = list(self.lines)
            random.shuffle(self._bag)
        line = self._bag.pop()
        # 「名前: コメント」と書いてあれば、その名前で出す
        for sep in (":", "："):
            head, _, rest = line.partition(sep)
            if rest.strip() and 0 < len(head.strip()) <= 16:
                return head.strip(), rest.strip()
        return random.choice(self.names), line

    async def run(self) -> None:
        while True:
            await asyncio.sleep(0.5)
            if not self.enabled or time.monotonic() < self._next_at:
                continue
            author, text = self._pick_line()
            self.on_comment(Comment(author=author, text=text, platform="dummy"))
            self.sent += 1
            # 間隔は少しだけばらつかせる（ぴったり同じ間隔だと機械っぽいので）
            self._next_at = time.monotonic() + self.interval * random.uniform(0.75, 1.25)
