"""Twitch チャットの取得（匿名・読み取り専用の IRC over WebSocket）。

ログインやトークンは不要。チャンネル名だけで読める。
"""

from __future__ import annotations

import asyncio
import logging
import random

import websockets

from .base import ChatSource, Comment, CommentHandler

log = logging.getLogger("twitch")

IRC_URL = "wss://irc-ws.chat.twitch.tv:443"


def _unescape_tag(v: str) -> str:
    return (
        v.replace("\\s", " ")
        .replace("\\:", ";")
        .replace("\\r", "\r")
        .replace("\\n", "\n")
        .replace("\\\\", "\\")
    )


def parse_irc(line: str) -> dict:
    """IRC の1行を {tags, prefix, command, params} に分解する。"""
    tags: dict[str, str] = {}
    prefix = ""
    rest = line
    if rest.startswith("@"):
        raw, _, rest = rest[1:].partition(" ")
        for kv in raw.split(";"):
            k, _, v = kv.partition("=")
            tags[k] = _unescape_tag(v)
    if rest.startswith(":"):
        prefix, _, rest = rest[1:].partition(" ")
    trailing = None
    if " :" in rest:
        rest, _, trailing = rest.partition(" :")
    parts = rest.split()
    command = parts[0] if parts else ""
    params = parts[1:]
    if trailing is not None:
        params.append(trailing)
    return {"tags": tags, "prefix": prefix, "command": command, "params": params}


class TwitchSource(ChatSource):
    name = "twitch"

    def __init__(self, cfg, on_comment: CommentHandler):
        super().__init__(on_comment)
        self.channel = (cfg.get("channel") or "").strip().lstrip("#").lower()
        if "twitch.tv/" in self.channel:
            self.channel = self.channel.rstrip("/").rsplit("/", 1)[-1]

    async def run(self) -> None:
        if not self.channel:
            self.status = "チャンネル未設定"
            log.warning("Twitch の channel が設定されていません")
            return
        backoff = 2.0
        while True:
            try:
                self.status = "接続中"
                async with websockets.connect(IRC_URL, open_timeout=15) as ws:
                    nick = f"justinfan{random.randint(10000, 99999)}"
                    await ws.send("CAP REQ :twitch.tv/tags twitch.tv/commands")
                    await ws.send("PASS SCHMOOPIIE")
                    await ws.send(f"NICK {nick}")
                    await ws.send(f"JOIN #{self.channel}")
                    log.info("Twitch: #%s に接続しました", self.channel)
                    self.status = "受信中"
                    backoff = 2.0
                    async for raw in ws:
                        if isinstance(raw, bytes):
                            raw = raw.decode("utf-8", "replace")
                        for line in raw.split("\r\n"):
                            if not line:
                                continue
                            if await self._handle_line(ws, line) == "reconnect":
                                raise ConnectionError("サーバーから再接続要求")
            except asyncio.CancelledError:
                raise
            except Exception as e:
                self.status = "再接続待ち"
                log.warning("Twitch 接続が切れました: %s（%.0f秒後に再接続）", e, backoff)
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 60)

    async def _handle_line(self, ws, line: str) -> str | None:
        msg = parse_irc(line)
        cmd = msg["command"]
        if cmd == "PING":
            await ws.send("PONG :" + (msg["params"][-1] if msg["params"] else "tmi.twitch.tv"))
        elif cmd == "RECONNECT":
            return "reconnect"
        elif cmd == "NOTICE":
            log.warning("Twitch NOTICE: %s", msg["params"][-1] if msg["params"] else line)
        elif cmd == "PRIVMSG" and len(msg["params"]) >= 2:
            tags = msg["tags"]
            text = msg["params"][-1]
            if text.startswith("\x01ACTION ") and text.endswith("\x01"):
                text = text[8:-1]
            author = tags.get("display-name") or msg["prefix"].split("!", 1)[0]
            badges = tags.get("badges", "")
            bits = tags.get("bits", "")
            self.on_comment(
                Comment(
                    author=author or "名無し",
                    text=text.strip(),
                    platform="twitch",
                    priority=2 if bits else 0,
                    amount=f"{bits} bits" if bits else "",
                    is_owner="broadcaster/" in badges,
                    is_moderator=tags.get("mod") == "1",
                )
            )
        return None
