"""音声合成クライアント（Style-Bert-VITS2 系・Irodori-TTS）。

対応しているサーバー:
  sbv2    … Style-Bert-VITS2 標準の API サーバー（server_fastapi.py / Server.bat、既定ポート 5000）
  fasttts … fast_tts.py（FastTTS.bat、既定ポート 5050）。GPU 常駐で速い
  irodori … tools/irodori/irodori_server.py（start_irodori.bat、既定ポート 5066）。FastTTS と同じ API
api: auto にすると、サーバーの /openapi.json を見てどちらか自動で判別する。
engine: auto にすると、Irodori-TTS をセットアップ済みなら Irodori、まだなら Style-Bert-VITS2 を使う。

感情タグ（[happy] など）→ スタイル名は、モデルにあるスタイル名から自動で対応付ける
（Happy / NeutralHappy などを探す）。config の emotion_styles で上書きもできる。
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
import struct
import subprocess
import time
from pathlib import Path

import httpx

from .config import resolve_path

log = logging.getLogger("tts")

ENGINES = {"silent": "字幕のみ", "sbv2": "Style-Bert-VITS2", "irodori": "Irodori-TTS"}
IRODORI_DEFAULTS = {"url": "http://127.0.0.1:5066", "launch": "tools/irodori/start_irodori.bat"}


class TTSError(Exception):
    pass


# 感情 → 探すスタイル名の候補（上から順に、モデルにあるものを使う。大文字小文字は区別しない）
EMOTION_STYLE_CANDIDATES: dict[str, list[str]] = {
    "neutral": ["Neutral", "Normal", "Default"],
    "happy": ["Happy", "NeutralHappy", "Joy", "Fun", "Smile", "Laugh"],
    "sad": ["Sad", "NeutralSad", "Sorrow", "Down"],
    "angry": ["Angry", "NeutralAngry", "Anger"],
    "surprised": ["Surprise", "Surprised", "NeutralSurprise"],
    "relaxed": ["Relaxed", "Calm", "Gentle", "Whisper"],
}


def wav_duration(data: bytes) -> float:
    """WAV のバイト列から再生時間（秒）を求める。PCM / float どちらでもOK。"""
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        return 0.0
    pos = 12
    rate = channels = bits = 0
    while pos + 8 <= len(data):
        cid = data[pos : pos + 4]
        size = struct.unpack("<I", data[pos + 4 : pos + 8])[0]
        body = pos + 8
        if cid == b"fmt ":
            _fmt, channels, rate = struct.unpack("<HHI", data[body : body + 8])
            bits = struct.unpack("<H", data[body + 14 : body + 16])[0]
        elif cid == b"data":
            if rate and channels and bits:
                size = min(size, len(data) - body)
                return size / (rate * channels * (bits / 8))
            return 0.0
        pos = body + size + (size & 1)
    return 0.0


def _model_dir_name(config_path: str) -> str:
    parts = [p for p in re.split(r"[\\/]", str(config_path)) if p]
    return parts[-2] if len(parts) >= 2 else ""


def auto_emotion_styles(styles: list[str]) -> dict[str, str]:
    lower = {s.lower(): s for s in styles}
    out: dict[str, str] = {}
    for emo, cands in EMOTION_STYLE_CANDIDATES.items():
        for c in cands:
            if c.lower() in lower:
                out[emo] = lower[c.lower()]
                break
    return out


class StyleBertVITS2:
    def __init__(self, cfg):
        self.cfg = cfg
        self.http = httpx.AsyncClient(timeout=cfg.timeout)
        self.last_ms = 0
        self.booting = False  # アプリの起動直後、音声合成サーバーを起動・確認している間 True
        self._check_lock = asyncio.Lock()
        self._configure(self.resolve_engine(str(cfg.get("engine") or "auto")))

    # ------------------------------------------------------------------ エンジン（Style-Bert-VITS2 / Irodori-TTS）
    def _icfg(self) -> dict:
        return {**IRODORI_DEFAULTS, **{k: v for k, v in dict(self.cfg.get("irodori") or {}).items() if v not in (None, "")}}

    def irodori_ready(self) -> bool:
        """setup_irodori.bat が最後まで終わっていれば、start_irodori.bat の隣に .ready ができている"""
        launch = str(self._icfg().get("launch") or "")
        return bool(launch) and (resolve_path(launch).parent / ".ready").exists()

    def resolve_engine(self, want: str) -> str:
        want = (want or "auto").lower()
        if want == "auto":
            return "irodori" if self.irodori_ready() else "sbv2"
        return want if want in ENGINES else "sbv2"

    def _configure(self, engine: str) -> None:
        cfg = self.cfg
        self.engine = engine
        if engine == "irodori":
            ic = self._icfg()
            self.base = str(ic["url"]).rstrip("/")
            self.launch = str(ic.get("launch") or "")
            self.api = "fasttts"  # Irodori のサーバーは FastTTS と同じ API
            self.model = "irodori"
            self.speaker = str(ic.get("voice") or "")
            self.style = str(ic.get("style") or "Neutral")
            self.params = dict(ic.get("params") or {})
            self.emotion_styles = dict(ic.get("emotion_styles") or {})
            # 感情を声に付けるか。Irodori は感情を絵文字で受け取るが、文の終わりに絵文字を付けると
            # 「ひゃー」「ひー」のような声（息・笑い・叫び）を足すことがあるので、ふだんは付けない
            em = ic.get("emotion_emoji", "off")
            em = "end" if em is True else "off" if em in (False, None) else str(em).lower()
            self.emoji_mode = em if em in ("off", "start", "end") else "off"
        else:
            self.base = cfg.url.rstrip("/")
            self.launch = str(cfg.get("launch") or "")
            self.api = str(cfg.get("api") or "auto").lower()
            # 現在の声（操作パネルから一時的に変えられる）
            self.model = cfg.model_name or ""
            self.speaker = cfg.speaker_name or ""
            self.style = cfg.style or "Neutral"
            self.params = dict(cfg.params or {})
            self.emotion_styles = dict(cfg.emotion_styles or {})
        if engine != "irodori":
            self.emoji_mode = "off"
        self.models: list[dict] = []  # [{name, id, speakers, styles}]
        self.features: list[str] = []  # サーバーができること（Irodori: noref = 見本の声なしで、声の説明だけで話せる）
        self.styles: list[str] = []
        self.speakers: list[str] = []
        self.emotion_map: dict[str, str] = {}
        self.status = "字幕のみ" if engine == "silent" else "未確認"

    async def switch(self, engine: str) -> bool:
        """操作パネルからエンジンを切り替える（聞き比べ用。再起動すると config.yaml の設定に戻る）"""
        self._configure(self.resolve_engine(engine))
        log.info("音声合成を %s に切り替えます", ENGINES[self.engine])
        if self.engine == "silent": return True
        ok = await self.ensure_running() and await self.check()
        if ok and self.cfg.warmup:
            await self.warmup()
        return ok

    @property
    def fast_start(self) -> bool:
        """返事の最初の文を読点で短く切って、早く話しはじめる（auto: Irodori のとき）"""
        v = self.cfg.get("fast_start", "auto")
        if isinstance(v, str) and v.lower() == "auto":
            return self.engine == "irodori"
        return bool(v)

    @property
    def model_label(self) -> str:
        if self.engine == "silent": return "字幕のみ"
        if self.engine == "irodori":
            return f"Irodori / {self.speaker or (self.speakers[0] if self.speakers else '-')}"
        return self.model or f"model_id={self.cfg.model_id}"

    async def close(self) -> None:
        await self.http.aclose()

    # ------------------------------------------------------------------ 接続・起動
    async def _detect_api(self) -> str | None:
        """サーバーの種類を判別する。応答が無ければ None。"""
        try:
            r = await self.http.get(f"{self.base}/openapi.json", timeout=5)
            paths = r.json().get("paths", {}) if r.status_code == 200 else {}
        except Exception:
            paths = None
        if paths is None:
            # openapi が無効化されている場合もあるので、エンドポイントを直接見る
            for api, path in (("sbv2", "/models/info"), ("fasttts", "/models")):
                try:
                    r = await self.http.get(f"{self.base}{path}", timeout=5)
                    if r.status_code == 200:
                        return api
                except Exception:
                    pass
            return None
        if "/tts" in paths and "/models" in paths:
            return "fasttts"
        if "/voice" in paths:
            return "sbv2"
        return "sbv2"

    async def ensure_running(self) -> bool:
        """サーバーが応答しなければ、config の launch に書いたバッチを起動して待つ。"""
        if await self._detect_api():
            return True
        launch = str(self.launch or "").strip()
        if not launch:
            return False
        path = resolve_path(launch)
        if not path.exists():
            log.error("tts.launch のファイルが見つかりません: %s", path)
            return False
        log.info("音声合成サーバーが起動していないので起動します: %s（別ウィンドウ）", path)
        self.status = "起動中"
        env = os.environ.copy()
        env["FASTTTS_NO_BROWSER"] = "1"  # FastTTS がブラウザを開かないように
        try:
            if os.name == "nt":
                subprocess.Popen(
                    ["cmd.exe", "/c", str(path)],
                    cwd=str(path.parent),
                    env=env,
                    creationflags=subprocess.CREATE_NEW_CONSOLE,
                )
            else:
                subprocess.Popen([str(path)], cwd=str(path.parent), env=env, start_new_session=True)
        except Exception as e:
            log.error("起動に失敗しました: %s", e)
            self.status = "起動失敗"
            return False
        t0 = time.monotonic()
        limit = float(self.cfg.get("launch_timeout") or 180)
        while time.monotonic() - t0 < limit:
            await asyncio.sleep(1.5)
            if await self._detect_api():
                log.info("音声合成サーバーが起動しました（%.0f 秒）", time.monotonic() - t0)
                return True
        log.error("音声合成サーバーが %.0f 秒待っても応答しません。起動したウィンドウのエラーを確認してください", limit)
        self.status = "接続できません"
        return False

    async def _fetch_models(self) -> list[dict]:
        if self.api == "fasttts":
            r = await self.http.get(f"{self.base}/models", timeout=30)
            r.raise_for_status()
            data = r.json()
            self.features = [str(x) for x in data.get("features") or []]
            out = []
            for m in data.get("models", []):
                if m.get("error"):
                    continue
                out.append({"name": m["name"], "id": None, "speakers": m.get("speakers") or [], "styles": m.get("styles") or []})
            if not self.model and data.get("default"):
                self.model = data["default"]
            return out
        r = await self.http.get(f"{self.base}/models/info", timeout=30)
        r.raise_for_status()
        out = []
        for key, v in sorted(r.json().items(), key=lambda kv: int(kv[0])):
            out.append(
                {
                    "name": _model_dir_name(v.get("config_path", "")) or f"model{key}",
                    "id": int(key),
                    "speakers": list((v.get("spk2id") or {}).keys()),
                    "styles": list((v.get("style2id") or {}).keys()),
                }
            )
        return out

    async def check(self) -> bool:
        """サーバーにつながるか確認し、モデル・話者・スタイルの一覧を取得する。"""
        if self.engine == "silent":
            return False
        async with self._check_lock:
            detected = await self._detect_api()
            if not detected:
                self.status = "接続できません"
                log.error("音声合成サーバー (%s) に接続できません。FastTTS.bat / Server.bat を起動してください", self.base)
                return False
            if self.api == "auto":
                self.api = detected
                log.info("音声合成サーバーの種類: %s", "FastTTS" if detected == "fasttts" else "Style-Bert-VITS2 API")
            if self.engine == "irodori":
                log.info("音声合成: Irodori-TTS（%s）", self.base)
            try:
                self.models = await self._fetch_models()
            except Exception as e:
                self.status = "エラー"
                log.error("モデル一覧を取得できません: %s", e)
                return False
            if not self.models:
                self.status = "モデルなし"
                log.error("音声合成サーバーにモデルがありません")
                return False
            return self._apply_model(log_it=True)

    def _apply_model(self, log_it: bool = False) -> bool:
        entry = None
        if self.model:
            entry = next((m for m in self.models if m["name"] == self.model), None)
            if entry is None:
                log.error("モデル %r がありません。使えるモデル: %s", self.model, ", ".join(m["name"] for m in self.models))
        else:
            entry = next((m for m in self.models if m["id"] == int(self.cfg.model_id or 0)), self.models[0])
        if entry is None:
            self.status = "モデルが見つかりません"
            return False
        self.model = entry["name"]
        self.styles = entry["styles"]
        self.speakers = entry["speakers"]
        if self.speaker and self.speaker not in self.speakers:
            log.warning("話者 %r はこのモデルにありません（%s を使います）", self.speaker, self.speakers[0] if self.speakers else "-")
            self.speaker = ""
        if self.style not in self.styles:
            fallback = "Neutral" if "Neutral" in self.styles else (self.styles[0] if self.styles else "Neutral")
            if log_it:
                log.warning("スタイル %r はこのモデルにありません（%s を使います）", self.style, fallback)
            self.style = fallback
        # 感情 → スタイル: 自動の対応付けに、config の emotion_styles（モデルにあるものだけ）を上書き
        emap = auto_emotion_styles(self.styles)
        for emo, st in (self.emotion_styles or {}).items():
            if st and st in self.styles:
                emap[emo] = st
            elif st and log_it:
                log.warning("emotion_styles.%s=%r はこのモデルにないので自動で選びます", emo, st)
        emap.pop("neutral", None)
        if self.engine == "irodori" and self.emoji_mode == "off":
            emap = {}  # 感情は声に付けない（emotion_emoji: off）。表情と体の動きは感情どおりに変わる
            if log_it:
                log.info("声の感情: オフ（tts.irodori.emotion_emoji: off。文の終わりに変な声が入るのを防ぐため）")
        self.emotion_map = emap
        if log_it:
            shown = len(self.styles)
            log.info(
                "声: %s / 話者: %s / 基本スタイル: %s（スタイル %d 種）",
                self.model,
                self.speaker or (self.speakers[0] if self.speakers else "-"),
                self.style,
                shown,
            )
            if emap:
                log.info("感情→スタイル: %s", ", ".join(f"{k}→{v}" for k, v in emap.items()))
        self.status = "OK"
        return True

    def set_voice(self, model: str | None = None, speaker: str | None = None, style: str | None = None) -> bool:
        if model is not None and model != self.model:
            self.model = model
            self.speaker = ""
        if speaker is not None:
            self.speaker = speaker
        if style is not None:
            self.style = style
        return self._apply_model(log_it=True)

    def voice_info(self) -> dict:
        return {
            "engine": self.engine,
            "last_ms": self.last_ms,
            "engines": [{"id": k, "label": v, "ready": k != "irodori" or self.irodori_ready()} for k, v in ENGINES.items()],
            "api": self.api,
            "status": self.status,
            "model": self.model,
            "speaker": self.speaker or (self.speakers[0] if self.speakers else ""),
            "style": self.style,
            "emotion_map": self.emotion_map,
            "emotion_emoji": getattr(self, "emoji_mode", "off"),
            "models": [{"name": m["name"], "speakers": m["speakers"], "styles": m["styles"]} for m in self.models],
        }

    # ------------------------------------------------------------------ 合成
    def style_for(self, emotion: str) -> str:
        return self.emotion_map.get(emotion) or self.style

    async def synth(self, text: str, emotion: str = "neutral") -> tuple[bytes, float]:
        style = self.style_for(emotion)
        extra = {k: v for k, v in (self.params or {}).items() if v is not None}
        if self.api == "fasttts":
            params: dict = {"text": text, "style": style, "split": "false"}
            if self.model:
                params["model"] = self.model
            if self.speaker:
                params["speaker"] = self.speaker
            if "noisew" in extra:
                extra["noise_w"] = extra.pop("noisew")
            for k in ("length", "style_weight", "sdp_ratio", "noise", "noise_w", "steps", "seed"):  # steps / seed は Irodori 用
                if k in extra:
                    params[k] = extra[k]
            if self.engine == "irodori" and self.emoji_mode in ("start", "end") and style != "Neutral":
                params["emoji"] = self.emoji_mode  # 感情の絵文字を文のどこに付けるか
            method, url = "GET", f"{self.base}/tts"
        else:
            params = {"text": text, "language": self.cfg.language, "style": style}
            entry = next((m for m in self.models if m["name"] == self.model), None)
            if entry and entry["id"] is not None:
                params["model_id"] = entry["id"]
            elif self.model:
                params["model_name"] = self.model
            else:
                params["model_id"] = int(self.cfg.model_id or 0)
            if self.speaker:
                params["speaker_name"] = self.speaker
            else:
                params["speaker_id"] = int(self.cfg.speaker_id or 0)
            params.update(extra)
            method, url = "POST", f"{self.base}/voice"
        t0 = time.perf_counter()
        try:
            r = await self.http.request(method, url, params=params)
        except httpx.HTTPError as e:
            self.status = "接続できません"
            raise TTSError(f"音声合成サーバーに接続できません: {e}") from e
        if r.status_code != 200:
            raise TTSError(f"音声合成エラー {r.status_code}: {r.text[:300]}")
        self.status = "OK"
        self.last_ms = int((time.perf_counter() - t0) * 1000)
        data = r.content
        return data, wav_duration(data)

    async def warmup(self) -> None:
        """最初の1回はモデル読み込みで遅いので、起動時に一度合成しておく。"""
        try:
            t0 = time.perf_counter()
            await self.synth("あ")
            log.info("音声合成のウォームアップ完了 (%.1f 秒)", time.perf_counter() - t0)
        except Exception as e:
            log.warning("音声合成のウォームアップ失敗: %s", e)
