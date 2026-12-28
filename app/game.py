"""ゲーム実況: ゲームの画面をときどき撮って、AI に見せる（キャラが画面を見て実況・ツッコミをする）。

画面の取り方（操作パネルの「ゲーム実況」で選べる）:
  screen … モニターまるごと（monitor: 1 がメインのモニター）
  window … ウィンドウのタイトルの一部で探して、その範囲だけ（ゲームを前に出しておく）
  obs    … OBS のソース（obs-websocket。全画面のゲームでも、OBS に映っているとおりに撮れる）
  file   … 画像ファイル（動作確認用）
撮った画面は小さくして JPEG にする。前に見た画面とほとんど同じなら「変化なし」として知らせる。
設定（ゲーム名・取り方・間隔など）は data/game.json に残る（ON/OFF は起動するたびに OFF から）。
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import logging
import sys
import time
from pathlib import Path

from .config import resolve_path

log = logging.getLogger("game")

SOURCES = ("screen", "window", "obs", "file")
KEEP = ("title", "source", "monitor", "window", "obs_source", "interval", "role", "player", "file")


class CaptureError(Exception):
    pass


# ---------------------------------------------------------------------- 画面を撮る
def _pil():
    try:
        from PIL import Image  # noqa: F401

        return Image
    except ImportError as e:  # start.bat が入れる（requirements.txt）
        raise CaptureError("画像の部品（Pillow）が入っていません。start.bat で起動し直してください") from e


def _grab_screen(monitor: int):
    Image = _pil()
    try:
        import mss
    except ImportError as e:
        raise CaptureError("画面を撮る部品（mss）が入っていません。start.bat で起動し直してください") from e
    with mss.mss() as sct:
        mons = sct.monitors  # 0: 全部のモニター / 1〜: それぞれ
        if not mons or len(mons) < 2:
            raise CaptureError("モニターが見つかりません")
        i = monitor if 0 <= monitor < len(mons) else 1
        shot = sct.grab(mons[i])
        return Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")


def find_window(query: str):
    """タイトルに query をふくむ、見えているウィンドウのうち、いちばん大きいもの → (タイトル, 左, 上, 右, 下)。Windows だけ"""
    if sys.platform != "win32":
        raise CaptureError("ウィンドウを選ぶ撮り方は Windows だけです")
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.windll.user32
    dwm = ctypes.windll.dwmapi
    q = query.strip().lower()
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def each(hwnd, _):
        if not user32.IsWindowVisible(hwnd) or user32.IsIconic(hwnd):
            return True
        n = user32.GetWindowTextLengthW(hwnd)
        if n <= 0:
            return True
        buf = ctypes.create_unicode_buffer(n + 1)
        user32.GetWindowTextW(hwnd, buf, n + 1)
        title = buf.value
        if q not in title.lower():
            return True
        r = wintypes.RECT()
        # 影をふくまない、見えている範囲（DWMWA_EXTENDED_FRAME_BOUNDS = 9）
        if dwm.DwmGetWindowAttribute(hwnd, 9, ctypes.byref(r), ctypes.sizeof(r)) != 0:
            user32.GetWindowRect(hwnd, ctypes.byref(r))
        w, h = r.right - r.left, r.bottom - r.top
        if w > 80 and h > 80:
            found.append((w * h, title, r.left, r.top, r.right, r.bottom))
        return True

    user32.EnumWindows(each, 0)
    if not found:
        return None
    found.sort(reverse=True)
    return found[0][1:]


def _grab_window(query: str):
    Image = _pil()
    try:
        import mss
    except ImportError as e:
        raise CaptureError("画面を撮る部品（mss）が入っていません。start.bat で起動し直してください") from e
    if not query.strip():
        raise CaptureError("ウィンドウのタイトル（の一部）を入れてください")
    with mss.mss() as sct:  # 先に作る（高 DPI の画面でも、本当の大きさで位置を測れるように）
        win = find_window(query)
        if not win:
            raise CaptureError(f"「{query}」というウィンドウが見つかりません（最小化していると撮れません）")
        _title, left, top, right, bottom = win
        shot = sct.grab({"left": left, "top": top, "width": max(1, right - left), "height": max(1, bottom - top)})
        return Image.frombytes("RGB", shot.size, shot.bgra, "raw", "BGRX")


async def obs_screenshot(url: str, password: str, source: str, width: int) -> bytes:
    """obs-websocket（v5）で、OBS のソースか今のシーンの画面をもらう"""
    import websockets

    try:
        ws = await asyncio.wait_for(websockets.connect(url, max_size=32 * 1024 * 1024, open_timeout=4), 5)
    except Exception as e:
        raise CaptureError(f"OBS につながりません（OBS の「ツール → WebSocket サーバー設定」で有効にしてください）: {e}") from e
    try:
        hello = json.loads(await asyncio.wait_for(ws.recv(), 5))
        ident = {"op": 1, "d": {"rpcVersion": 1, "eventSubscriptions": 0}}
        auth = (hello.get("d") or {}).get("authentication")
        if auth:
            if not password:
                raise CaptureError("OBS の WebSocket にパスワードがかかっています。config.yaml の game.obs.password に書いてください")
            secret = base64.b64encode(hashlib.sha256((password + auth["salt"]).encode()).digest()).decode()
            ident["d"]["authentication"] = base64.b64encode(hashlib.sha256((secret + auth["challenge"]).encode()).digest()).decode()
        await ws.send(json.dumps(ident))
        try:
            msg = json.loads(await asyncio.wait_for(ws.recv(), 5))
        except websockets.ConnectionClosed as e:
            raise CaptureError("OBS の WebSocket のパスワードがちがうようです（config.yaml の game.obs.password）") from e
        if msg.get("op") != 2:
            raise CaptureError("OBS の WebSocket とうまくつながりませんでした")

        async def request(kind: str, data: dict | None = None) -> dict:
            rid = f"{kind}-{time.time()}"
            await ws.send(json.dumps({"op": 6, "d": {"requestType": kind, "requestId": rid, "requestData": data or {}}}))
            while True:
                m = json.loads(await asyncio.wait_for(ws.recv(), 8))
                if m.get("op") == 7 and m["d"].get("requestId") == rid:
                    st = m["d"].get("requestStatus") or {}
                    if not st.get("result"):
                        raise CaptureError(f"OBS: {st.get('comment') or st.get('code')}")
                    return m["d"].get("responseData") or {}

        name = source.strip()
        if not name:  # ソースを決めていなければ、いま配信に出ているシーン
            cur = await request("GetCurrentProgramScene")
            name = cur.get("currentProgramSceneName") or cur.get("sceneName") or ""
        try:
            r = await request("GetSourceScreenshot", {"sourceName": name, "imageFormat": "jpg", "imageWidth": int(width), "imageCompressionQuality": 80})
        except CaptureError as e:
            raise CaptureError(f"OBS のソース「{name}」を撮れません（名前を確かめてください）: {e}") from e
        data = str(r.get("imageData") or "")
        if "," in data:
            data = data.split(",", 1)[1]
        return base64.b64decode(data)
    finally:
        await ws.close()


# ---------------------------------------------------------------------- ゲーム実況の状態
class GameWatch:
    def __init__(self, cfg):
        self.cfg = cfg or {}
        self.path = resolve_path("data/game.json")
        self.on = False
        self.title = str(self.cfg.get("title") or "")
        self.source = str(self.cfg.get("source") or "screen")
        self.monitor = int(self.cfg.get("monitor") or 1)
        self.window = str(self.cfg.get("window") or "")
        obs = self.cfg.get("obs") or {}
        self.obs_url = str(obs.get("url") or "ws://127.0.0.1:4455")
        self._obs_password = str(obs.get("password") or "")  # 人に見せない（ログ・画面に出さない）
        self.obs_source = str(obs.get("source") or "")
        self.file = str(self.cfg.get("file") or "")
        self.interval = float(self.cfg.get("interval") or 20)
        self.role = str(self.cfg.get("role") or "watch")  # watch: プレイヤーを横で見る / play: キャラが遊んでいるていで
        self.player = str(self.cfg.get("player") or "プレイヤー")
        self.width = int(self.cfg.get("image_width") or 960)
        self.see_on_reply = bool(self.cfg.get("see_on_reply", True))
        self.min_change = float(self.cfg.get("min_change", 2.5))
        self.last_jpeg: bytes | None = None
        self.last_at = 0.0
        self.last_error = ""
        self.last_change = None  # 前に AI に見せた画面からの変わり具合（0〜255）
        self._seen_thumb = None  # 前に AI に見せた画面（小さい白黒）
        self._lock = asyncio.Lock()
        self.vision_ok = True  # AI が画像を読めるか（読めないと分かったら False）
        self._load()

    # ---------------------------------------------------------------- 設定
    def _load(self) -> None:
        try:
            d = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return
        for k in KEEP:
            if k in d:
                self._set(k, d[k])

    def _save(self) -> None:
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps({k: getattr(self, k) for k in KEEP}, ensure_ascii=False, indent=1), encoding="utf-8")
        except OSError as e:
            log.warning("data/game.json に保存できませんでした: %s", e)

    def _set(self, k: str, v) -> None:
        if v is None:
            return
        if k == "source" and v in SOURCES:
            self.source = v
        elif k == "monitor":
            try:
                self.monitor = max(0, int(v))
            except (TypeError, ValueError):
                pass
        elif k == "interval":
            try:
                self.interval = max(5.0, min(600.0, float(v)))
            except (TypeError, ValueError):
                pass
        elif k == "role" and v in ("watch", "play"):
            self.role = v
        elif k in ("title", "player"):
            setattr(self, k, str(v).strip()[:80])
        elif k in ("window", "obs_source", "file"):
            setattr(self, k, str(v).strip()[:260])

    def update(self, **kw) -> dict:
        changed = False
        for k in KEEP:
            if k in kw and kw[k] is not None:
                self._set(k, kw[k])
                changed = True
        if changed:
            self._save()
        if kw.get("on") is not None and bool(kw["on"]) != self.on:
            self.on = bool(kw["on"])
            self._seen_thumb = None
            self.vision_ok = True
            log.info("ゲーム実況: %s%s", "ON" if self.on else "OFF", f"（{self.title}）" if self.on and self.title else "")
        return self.info()

    def info(self) -> dict:
        return {
            "type": "game",
            "on": self.on,
            "title": self.title,
            "source": self.source,
            "monitor": self.monitor,
            "window": self.window,
            "obs_source": self.obs_source,
            "obs_password_set": bool(self._obs_password),
            "interval": self.interval,
            "role": self.role,
            "player": self.player,
            "frame_at": self.last_at,
            "change": self.last_change,
            "error": self.last_error,
            "vision_ok": self.vision_ok,
        }

    # ---------------------------------------------------------------- 撮る
    async def capture(self) -> bytes:
        """いまの画面を撮って、小さい JPEG にする"""
        async with self._lock:
            try:
                if self.source == "obs":
                    raw = await obs_screenshot(self.obs_url, self._obs_password, self.obs_source, self.width)
                    jpeg = await asyncio.to_thread(self._shrink_bytes, raw)
                else:
                    jpeg = await asyncio.to_thread(self._grab_local)
            except CaptureError as e:
                self.last_error = str(e)
                raise
            except Exception as e:  # 思わぬエラーも、理由が分かるように
                self.last_error = f"画面を撮れませんでした: {e}"
                raise CaptureError(self.last_error) from e
            self.last_error = ""
            self.last_jpeg = jpeg
            self.last_at = time.time()
            return jpeg

    def _grab_local(self) -> bytes:
        if self.source == "window":
            img = _grab_window(self.window)
        elif self.source == "file":
            Image = _pil()
            p = resolve_path(self.file) if self.file else None
            if not p or not p.exists():
                raise CaptureError(f"画像ファイルが見つかりません: {self.file}")
            img = Image.open(p).convert("RGB")
        else:
            img = _grab_screen(self.monitor)
        return self._encode(img)

    def _shrink_bytes(self, data: bytes) -> bytes:
        Image = _pil()
        return self._encode(Image.open(io.BytesIO(data)).convert("RGB"))

    def _encode(self, img) -> bytes:
        w, h = img.size
        if w > self.width:
            img = img.resize((self.width, max(1, round(h * self.width / w))))
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=78)
        return buf.getvalue()

    # ---------------------------------------------------------------- 変わり具合
    def change_from_seen(self, jpeg: bytes) -> float:
        """前に AI に見せた画面からどれくらい変わったか（0〜255。初めてなら 255）"""
        Image = _pil()
        small = Image.open(io.BytesIO(jpeg)).convert("L").resize((48, 27))
        px = list(small.getdata())
        if self._seen_thumb is None or len(self._seen_thumb) != len(px):
            d = 255.0
        else:
            d = sum(abs(a - b) for a, b in zip(px, self._seen_thumb)) / len(px)
        self.last_change = round(d, 1)
        return d

    def mark_seen(self, jpeg: bytes) -> None:
        Image = _pil()
        self._seen_thumb = list(Image.open(io.BytesIO(jpeg)).convert("L").resize((48, 27)).getdata())

    @staticmethod
    def b64(jpeg: bytes) -> str:
        return base64.b64encode(jpeg).decode()


def monitor_list() -> list[dict]:
    """モニターの一覧（操作パネルで選ぶ用）"""
    try:
        import mss

        with mss.mss() as sct:
            return [{"index": i, "width": m["width"], "height": m["height"]} for i, m in enumerate(sct.monitors) if i > 0]
    except Exception:
        return []


def file_exists(p: str) -> bool:
    return bool(p) and Path(resolve_path(p)).exists()
