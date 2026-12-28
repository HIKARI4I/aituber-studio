"""YouTube Live のコメント取得。

YouTube Data API v3 の API キーと、配信の URL（または動画ID）を使う。
- mode: stream … liveChatMessages.streamList (gRPC) で新着をプッシュ受信（推奨・クォータに優しい）
- mode: poll   … liveChatMessages.list を一定間隔で叩く（gRPC が使えない環境向け）
stream が使えなかった場合は自動で poll に切り替わる。
"""

from __future__ import annotations

import asyncio
import logging
import re
import sys
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

from .base import ChatSource, Comment, CommentHandler

log = logging.getLogger("youtube")

API = "https://www.googleapis.com/youtube/v3"
PROTO_DIR = Path(__file__).resolve().parent
PROTO_FILE = "yt_stream_list.proto"

_ID_PATTERNS = [
    re.compile(r"[?&]v=([A-Za-z0-9_-]{11})"),
    re.compile(r"youtu\.be/([A-Za-z0-9_-]{11})"),
    re.compile(r"/(?:live|shorts|embed)/([A-Za-z0-9_-]{11})"),
]

# gRPC の enum 値 → REST の type 名
_GRPC_TYPES = {1: "textMessageEvent", 15: "superChatEvent", 16: "superStickerEvent", 17: "memberMilestoneChatEvent", 7: "newSponsorEvent"}


def parse_video_id(s: str) -> str | None:
    s = (s or "").strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", s):
        return s
    for p in _ID_PATTERNS:
        m = p.search(s)
        if m:
            return m.group(1)
    return None


def parse_time(s: str | None) -> datetime | None:
    if not s:
        return None
    s = s.strip().replace("Z", "+00:00")
    # 小数秒を6桁までに揃える（Python 3.10 の fromisoformat 対策）
    s = re.sub(r"\.(\d{6})\d+", r".\1", s)
    m = re.search(r"\.(\d{1,5})(?=[+-]|$)", s)
    if m:
        s = s[: m.start(1)] + m.group(1).ljust(6, "0") + s[m.end(1) :]
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


class _StreamUnavailable(Exception):
    pass


class _Finished(Exception):
    pass


class YouTubeSource(ChatSource):
    name = "youtube"

    def __init__(self, cfg, on_comment: CommentHandler):
        super().__init__(on_comment)
        self.api_key: str = cfg.get("api_key", "")
        self.video: str = cfg.get("video", "")
        self.mode: str = (cfg.get("mode") or "stream").lower()
        self.poll_interval: float = float(cfg.get("poll_interval") or 6)
        self.started_at = datetime.now(timezone.utc)
        self._seen: OrderedDict[str, None] = OrderedDict()

    # ------------------------------------------------------------------
    async def run(self) -> None:
        if not self.api_key:
            self.status = "APIキー未設定"
            log.warning("YouTube の api_key が設定されていません")
            return
        video_id = parse_video_id(self.video)
        if not video_id:
            self.status = "配信URL未設定"
            log.warning("YouTube の video（配信URL）が読み取れません: %r", self.video)
            return
        try:
            async with httpx.AsyncClient(timeout=20) as http:
                chat_id = await self._wait_chat_id(http, video_id)
                # 接続前の古いコメントには反応しない
                self.started_at = datetime.now(timezone.utc) - timedelta(seconds=5)
                if self.mode == "stream":
                    try:
                        await self._run_stream(chat_id)
                        return
                    except _StreamUnavailable as e:
                        log.warning("gRPC ストリームが使えないため、ポーリングに切り替えます: %s", e)
                await self._run_poll(http, chat_id)
        except _Finished as e:
            self.status = str(e) or "終了"
            log.info("YouTube: %s", self.status)

    # ------------------------------------------------------------------
    async def _wait_chat_id(self, http: httpx.AsyncClient, video_id: str) -> str:
        while True:
            try:
                r = await http.get(
                    f"{API}/videos",
                    params={"part": "liveStreamingDetails,snippet", "id": video_id},
                    headers={"X-Goog-Api-Key": self.api_key},
                )
                if r.status_code != 200:
                    self.status = f"APIエラー {r.status_code}"
                    log.error("YouTube videos.list エラー %s: %s", r.status_code, r.text[:300])
                    await asyncio.sleep(60)
                    continue
                items = r.json().get("items") or []
                if not items:
                    self.status = "動画が見つかりません"
                    log.warning("YouTube: 動画 %s が見つかりません（限定公開/URL を確認）", video_id)
                    await asyncio.sleep(30)
                    continue
                details = items[0].get("liveStreamingDetails") or {}
                title = (items[0].get("snippet") or {}).get("title", "")
                chat_id = details.get("activeLiveChatId")
                if chat_id:
                    log.info("YouTube: 「%s」のチャットに接続します", title)
                    return chat_id
                if details.get("actualEndTime"):
                    raise _Finished("配信は終了しています")
                self.status = "配信開始待ち"
                log.info("YouTube: 配信開始待ち（チャットIDがまだありません）")
                await asyncio.sleep(20)
            except httpx.HTTPError as e:
                self.status = "通信エラー"
                log.warning("YouTube 通信エラー: %s", e)
                await asyncio.sleep(15)

    # ------------------------------------------------------------------
    async def _run_stream(self, chat_id: str) -> None:
        try:
            import grpc
            import grpc.aio
        except ImportError as e:
            raise _StreamUnavailable(f"grpcio が入っていません ({e})") from e
        try:
            if str(PROTO_DIR) not in sys.path:
                sys.path.insert(0, str(PROTO_DIR))
            protos, services = grpc.protos_and_services(PROTO_FILE)
        except Exception as e:  # grpcio-tools が無い等
            raise _StreamUnavailable(f"proto を読み込めません ({e})") from e

        page_token: str | None = None
        backoff = 2.0
        got_any = False
        while True:
            try:
                async with grpc.aio.secure_channel(
                    "dns:///youtube.googleapis.com:443", grpc.ssl_channel_credentials()
                ) as channel:
                    stub = services.V3DataLiveChatMessageServiceStub(channel)
                    kwargs = {"part": ["snippet", "authorDetails"], "live_chat_id": chat_id, "max_results": 200}
                    if page_token:
                        kwargs["page_token"] = page_token
                    req = protos.LiveChatMessageListRequest(**kwargs)
                    self.status = "接続中 (stream)"
                    call = stub.StreamList(req, metadata=(("x-goog-api-key", self.api_key),))
                    async for resp in call:
                        if not got_any:
                            log.info("YouTube: ストリーム受信を開始しました")
                        got_any = True
                        backoff = 2.0
                        self.status = "受信中 (stream)"
                        if resp.next_page_token:
                            page_token = resp.next_page_token
                        for item in resp.items:
                            self._handle(self._from_grpc(item))
                        if resp.offline_at:
                            raise _Finished("配信が終了しました")
                # ストリームが正常に閉じた → 続きから再接続
                await asyncio.sleep(0.5)
            except grpc.aio.AioRpcError as e:
                code = e.code()
                if code == grpc.StatusCode.FAILED_PRECONDITION:
                    raise _Finished("チャットが終了または無効です") from e
                if not got_any and code in (
                    grpc.StatusCode.UNIMPLEMENTED,
                    grpc.StatusCode.UNAUTHENTICATED,
                    grpc.StatusCode.PERMISSION_DENIED,
                    grpc.StatusCode.INVALID_ARGUMENT,
                ):
                    raise _StreamUnavailable(f"{code.name}: {e.details()}") from e
                self.status = f"再接続待ち ({code.name})"
                log.warning("YouTube stream エラー %s: %s（%.0f秒後に再接続）", code.name, e.details(), backoff)
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 60)
            except _Finished:
                raise
            except Exception as e:
                # 環境依存のエラー（イベントループ非対応など）。一度も受信できていなければポーリングへ
                if not got_any:
                    raise _StreamUnavailable(f"{type(e).__name__}: {e}") from e
                self.status = "再接続待ち"
                log.warning("YouTube stream エラー: %s（%.0f秒後に再接続）", e, backoff)
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 60)

    def _from_grpc(self, item) -> dict:
        sn, au = item.snippet, item.author_details
        kind = _GRPC_TYPES.get(int(sn.type), "other")
        text = sn.display_message
        amount = ""
        if sn.HasField("text_message_details") and sn.text_message_details.message_text:
            text = sn.text_message_details.message_text
        if sn.HasField("super_chat_details"):
            text = sn.super_chat_details.user_comment
            amount = sn.super_chat_details.amount_display_string
        return {
            "id": item.id,
            "type": kind,
            "text": text,
            "author": au.display_name,
            "published": sn.published_at,
            "amount": amount,
            "is_owner": au.is_chat_owner,
            "is_mod": au.is_chat_moderator,
        }

    # ------------------------------------------------------------------
    async def _run_poll(self, http: httpx.AsyncClient, chat_id: str) -> None:
        page_token = None
        self.status = "受信中 (poll)"
        log.info("YouTube: ポーリングで受信します（間隔 %.0f 秒〜）", self.poll_interval)
        while True:
            params = {
                "liveChatId": chat_id,
                "part": "snippet,authorDetails",
                "maxResults": 200,
            }
            if page_token:
                params["pageToken"] = page_token
            wait = self.poll_interval
            try:
                r = await http.get(f"{API}/liveChat/messages", params=params, headers={"X-Goog-Api-Key": self.api_key})
                if r.status_code == 200:
                    data = r.json()
                    page_token = data.get("nextPageToken") or page_token
                    for item in data.get("items") or []:
                        self._handle(self._from_rest(item))
                    if data.get("offlineAt"):
                        raise _Finished("配信が終了しました")
                    wait = max(wait, (data.get("pollingIntervalMillis") or 0) / 1000)
                    self.status = "受信中 (poll)"
                else:
                    reason = _error_reason(r)
                    if reason in ("liveChatEnded", "liveChatDisabled", "liveChatNotFound"):
                        raise _Finished(f"チャット終了 ({reason})")
                    if reason == "quotaExceeded":
                        self.status = "クォータ超過"
                        log.error("YouTube API のクォータを使い切りました。5分後に再試行します")
                        wait = 300
                    else:
                        self.status = f"APIエラー {r.status_code}"
                        log.warning("YouTube liveChat エラー %s %s", r.status_code, reason or r.text[:200])
                        wait = max(wait, 15)
            except httpx.HTTPError as e:
                self.status = "通信エラー"
                log.warning("YouTube 通信エラー: %s", e)
                wait = 10
            await asyncio.sleep(wait)

    def _from_rest(self, item: dict) -> dict:
        sn = item.get("snippet") or {}
        au = item.get("authorDetails") or {}
        text = (sn.get("textMessageDetails") or {}).get("messageText") or sn.get("displayMessage") or ""
        amount = ""
        sc = sn.get("superChatDetails")
        if sc:
            text = sc.get("userComment") or ""
            amount = sc.get("amountDisplayString") or ""
        return {
            "id": item.get("id", ""),
            "type": sn.get("type", "other"),
            "text": text,
            "author": au.get("displayName", ""),
            "published": sn.get("publishedAt"),
            "amount": amount,
            "is_owner": bool(au.get("isChatOwner")),
            "is_mod": bool(au.get("isChatModerator")),
        }

    # ------------------------------------------------------------------
    def _handle(self, m: dict) -> None:
        mid = m.get("id") or ""
        if mid:
            if mid in self._seen:
                return
            self._seen[mid] = None
            while len(self._seen) > 5000:
                self._seen.popitem(last=False)
        published = parse_time(m.get("published"))
        if published and published < self.started_at:
            return  # 接続前のコメント
        kind = m.get("type")
        if kind not in ("textMessageEvent", "superChatEvent", "superStickerEvent", "memberMilestoneChatEvent"):
            return
        text = (m.get("text") or "").strip()
        priority = 0
        if kind in ("superChatEvent", "superStickerEvent"):
            priority = 2
            if not text:
                text = "（スーパーチャット）" if kind == "superChatEvent" else "（スーパーステッカー）"
        elif kind == "memberMilestoneChatEvent":
            priority = 1
        if not text:
            return
        self.on_comment(
            Comment(
                author=m.get("author") or "名無し",
                text=text,
                platform="youtube",
                priority=priority,
                amount=m.get("amount") or "",
                is_owner=bool(m.get("is_owner")),
                is_moderator=bool(m.get("is_mod")),
            )
        )


def _error_reason(r: httpx.Response) -> str:
    try:
        errs = r.json().get("error", {}).get("errors") or []
        return errs[0].get("reason", "") if errs else ""
    except Exception:
        return ""
