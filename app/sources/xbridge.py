"""X（旧Twitter）ライブのコメント: ブラウザ拡張機能（extensions/x-chat-bridge）から届いたものを受け取る。

X には配信コメントを読む公式の手段がないため、ブラウザで開いた配信ページのコメントを
拡張機能が拾って、このアプリの /api/external/comment に送ってくる。
"""

from __future__ import annotations

import asyncio
import time
from collections import OrderedDict

from .base import ChatSource, Comment


class XBridgeSource(ChatSource):
    name = "X"

    def __init__(self, on_comment):
        super().__init__(on_comment)
        self.status = "拡張機能の接続待ち"
        self.last = 0.0
        self.count = 0
        self.via = ""
        self._seen: OrderedDict[str, float] = OrderedDict()

    def receive(self, items: list[dict], platform: str = "x", via: str = "") -> int:
        """拡張機能から届いたコメントを取り込む。戻り値: 新しく受け取った数"""
        n = 0
        now = time.time()
        for it in items[:50]:
            if not isinstance(it, dict):
                continue
            text = str(it.get("text") or "").strip()
            author = str(it.get("author") or it.get("handle") or "X のひと").strip()[:40]
            if not text:
                continue
            cid = str(it.get("id") or "")
            tkey = f"{author}|{text}"
            # 一度受け取ったコメントは、もう読まない（画面の書き直しで同じコメントがまた届くことがあるため）。
            # 同じ人の同じ文面は、アプリを起動しているあいだは1回だけ読む
            dup = (cid and f"id:{cid}" in self._seen) or tkey in self._seen
            if cid:
                self._seen[f"id:{cid}"] = now
            self._seen[tkey] = now
            self._seen.move_to_end(tkey)
            while len(self._seen) > 20000:
                self._seen.popitem(last=False)
            if dup:
                continue
            self.on_comment(Comment(author=author, text=text, platform=platform))
            n += 1
        self.last = now
        self.count += n
        if via:
            self.via = via
        self._update()
        return n

    def _update(self) -> None:
        if not self.last:
            self.status = "拡張機能の接続待ち"
            return
        ago = time.time() - self.last
        how = {"ws": "自動", "dom": "指定した欄", "test": "テスト"}.get(self.via, "")
        if ago < 90:
            self.status = f"受信中（{self.count}件{f'・{how}' if how else ''}）"
        else:
            self.status = f"接続待ち（最後 {int(ago // 60)}分前）"

    async def run(self) -> None:
        while True:
            self._update()
            await asyncio.sleep(5)
