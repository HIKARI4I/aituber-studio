"""ブラウザ（アバター画面・操作パネル）との WebSocket 接続を管理する。"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections import OrderedDict, deque
from dataclasses import dataclass, field

from fastapi import WebSocket

log = logging.getLogger("hub")


@dataclass
class AvatarClient:
    ws: WebSocket
    audio: bool = True
    out: bool = False  # 配信画面（OBS なしで配信するときのウィンドウ）
    connected_at: float = field(default_factory=time.time)


class Hub:
    def __init__(self) -> None:
        self.avatars: list[AvatarClient] = []
        self.controls: list[WebSocket] = []
        self.recent_logs: deque[dict] = deque(maxlen=200)
        self.recent_events: deque[dict] = deque(maxlen=300)

    # --- 接続管理 -------------------------------------------------------
    def add_avatar(self, client: AvatarClient) -> None:
        self.avatars.append(client)
        log.info("アバター画面が接続しました（音声%s, 接続数 %d）", "あり" if client.audio else "なし", len(self.avatars))

    def remove_avatar(self, ws: WebSocket) -> None:
        self.avatars = [c for c in self.avatars if c.ws is not ws]
        log.info("アバター画面が切断しました（接続数 %d）", len(self.avatars))

    def add_control(self, ws: WebSocket) -> None:
        self.controls.append(ws)

    def remove_control(self, ws: WebSocket) -> None:
        self.controls = [c for c in self.controls if c is not ws]

    @property
    def avatar_count(self) -> int:
        return len(self.avatars)

    # --- 送信 -----------------------------------------------------------
    async def _send(self, ws: WebSocket, text: str) -> bool:
        try:
            await ws.send_text(text)
            return True
        except Exception:
            return False

    async def to_avatars(self, msg: dict) -> None:
        if not self.avatars:
            return
        text = json.dumps(msg, ensure_ascii=False)
        results = await asyncio.gather(*(self._send(c.ws, text) for c in list(self.avatars)))
        for c, ok in zip(list(self.avatars), results):
            if not ok:
                self.remove_avatar(c.ws)

    async def to_controls(self, msg: dict, remember: bool = True) -> None:
        if remember and msg.get("type") != "status":
            self.recent_events.append(msg)
        if not self.controls:
            return
        text = json.dumps(msg, ensure_ascii=False)
        results = await asyncio.gather(*(self._send(ws, text) for ws in list(self.controls)))
        for ws, ok in zip(list(self.controls), results):
            if not ok:
                self.remove_control(ws)

    async def broadcast(self, msg: dict, remember: bool = True) -> None:
        # 配信・シーン・BGM の状態はつないだときに送り直すので、履歴には残さない
        if msg.get("type") in ("stream", "scene", "bgm", "camera", "texts", "theme"):
            remember = False
        await asyncio.gather(self.to_avatars(msg), self.to_controls(msg, remember=remember))


class HubLogHandler(logging.Handler):
    """Python のログを操作パネルにも流す。"""

    def __init__(self, hub: Hub, loop: asyncio.AbstractEventLoop):
        super().__init__(level=logging.INFO)
        self.hub = hub
        self.loop = loop

    def emit(self, record: logging.LogRecord) -> None:
        try:
            entry = {
                "type": "log",
                "level": record.levelname.lower(),
                "name": record.name,
                "message": record.getMessage(),
                "time": record.created,
            }
            self.hub.recent_logs.append(entry)
            self.loop.call_soon_threadsafe(
                lambda: asyncio.ensure_future(self.hub.to_controls(entry, remember=False))
            )
        except Exception:
            pass


class AudioStore:
    """合成した音声を一時的に保持し、/audio/{id}.wav で配信する。"""

    def __init__(self, capacity: int = 64):
        self.capacity = capacity
        self.items: OrderedDict[str, bytes] = OrderedDict()

    def put(self, key: str, data: bytes) -> None:
        self.items[key] = data
        while len(self.items) > self.capacity:
            self.items.popitem(last=False)

    def get(self, key: str) -> bytes | None:
        return self.items.get(key)
