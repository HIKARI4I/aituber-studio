"""LLM クライアント（ストリーミング）。

provider:
  anthropic … Claude（ANTHROPIC_API_KEY）
  openai    … OpenAI と、OpenAI 互換 API（LM Studio / Gemini / OpenRouter / Groq など。base_url を指定）
  ollama    … ローカルの Ollama（APIキー不要。base_url 省略時は http://localhost:11434/v1）
  dummy     … API を使わない動作確認用。決まった返事をそれっぽく返す
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import random
import re
import shutil
import subprocess
import time
from typing import AsyncIterator
from urllib.parse import urlparse

import httpx

from .textproc import ThinkFilter

log = logging.getLogger("llm")


class LLMError(Exception):
    pass


class VisionError(LLMError):
    """モデルが画像を読めない（ゲーム実況で画面を見せようとしたとき）"""


def _with_images(msg: dict, images: list[str], provider: str) -> dict:
    """メッセージに画像（JPEG の base64）を付ける。書き方は LLM の種類ごとにちがう"""
    text = msg.get("content") or ""
    if provider == "ollama":
        return {**msg, "images": list(images)}
    if provider == "anthropic":
        parts = [{"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": b}} for b in images]
        return {**msg, "content": [*parts, {"type": "text", "text": text}]}
    parts = [{"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b}"}} for b in images]
    return {**msg, "content": [{"type": "text", "text": text}, *parts]}


OLLAMA_UPDATE_MSG = "この Ollama は古くて、このモデルを動かせません。ollama.com から最新版をインストールして、もう一度起動してください"


def _needs_newer_ollama(err: str) -> bool:
    e = (err or "").lower()
    return any(k in e for k in ("newer version", "unknown model architecture", "unsupported model", "update ollama"))


class LLM:
    def __init__(self, cfg):
        self.cfg = cfg
        self.provider = (cfg.provider or "anthropic").lower()
        self.model = cfg.model
        self.base_url = (cfg.base_url or "").rstrip("/")
        if self.provider == "openai" and self.base_url and urlparse(self.base_url).port == 11434:
            self.provider = "ollama"  # Ollama の URL なら、Ollama 本来の API で話す（思考を確実に止められる）
        self.is_ollama = self.provider == "ollama"
        if self.is_ollama:
            root = self.base_url or "http://localhost:11434"
            self.ollama_root = root[:-3] if root.endswith("/v1") else root
        self._client = None
        self._max_tokens_param = "max_tokens"
        self._think_param_ok = True
        self._warned_thinking = False
        self._preparing = False
        self.last_finish = "stop"  # 直近の返答の終わり方: stop（ふつう）| length（文字数の上限で切れた）
        local = self.is_ollama or (self.provider == "openai" and self.base_url)
        self.status = "未確認" if local else "OK"

    @property
    def label(self) -> str:
        if self.provider == "dummy":
            return "dummy（テスト用）"
        return f"{self.provider}:{self.model}"

    @property
    def no_think(self) -> bool:
        """Qwen3 などの「考える」モデルの思考を止めるか（止めると返事が速く、途中で切れにくい）"""
        v = self.cfg.get("no_think", "auto")
        if isinstance(v, bool):
            return v
        return self.is_ollama or "qwen3" in str(self.model).lower()

    # ------------------------------------------------------------------ 起動時の準備（ローカルLLM向け）
    async def prepare(self) -> None:
        """ローカルの LLM（Ollama 等）なら、接続確認・モデル名の解決・ウォームアップをする。"""
        if not (self.is_ollama or (self.provider == "openai" and self.base_url)):
            return
        if self._preparing:
            return  # ダウンロード中などで、すでに準備中
        self._preparing = True
        try:
            await self._prepare()
        finally:
            self._preparing = False

    async def _prepare(self) -> None:
        ids = await self._list_models()
        if ids is None and self.is_ollama and await self._start_ollama():
            ids = await self._list_models()
        if ids is None:
            self.status = "接続できません"
            if self.is_ollama:
                log.error("Ollama に接続できません。スタートメニューから Ollama を起動してから「設定を再読込」を押してください")
            else:
                log.error("LLM サーバー (%s) に接続できません", self.base_url)
            return
        resolved = self._resolve_model(ids) if ids else None
        if resolved is None and self.is_ollama and self.model and self.cfg.get("auto_pull", True):
            # 指定のモデルが入っていなければ、Ollama にダウンロードさせる
            if await self._ollama_pull(str(self.model)):
                ids = await self._list_models() or []
                resolved = self._resolve_model(ids)
        if not ids:
            self.status = "モデルなし"
            log.error("LLM サーバーにモデルがありません（Ollama なら「ollama pull qwen3.5:9b」などで入れてください）")
            return
        if resolved is None:
            self.status = "モデルなし"
            log.error("モデル %r が見つかりません。使えるモデル: %s", self.model, ", ".join(ids))
            return
        if resolved != self.model:
            log.info("LLM モデル %r → %r を使います（候補: %s）", self.model, resolved, ", ".join(ids))
            self.model = resolved
        self.status = "OK"
        await self._warmup()

    async def _list_models(self) -> list[str] | None:
        if self.is_ollama:
            try:
                async with httpx.AsyncClient(timeout=8) as http:
                    r = await http.get(f"{self.ollama_root}/api/tags")
                    if r.status_code != 200:
                        return None
                    models = sorted(r.json().get("models", []), key=lambda m: m.get("modified_at", ""), reverse=True)
                    return [m.get("name") or m.get("model") for m in models if m.get("name") or m.get("model")]
            except Exception:
                return None
        headers = {"Authorization": f"Bearer {self.cfg.api_key}"} if self.cfg.api_key else {}
        try:
            async with httpx.AsyncClient(timeout=8) as http:
                r = await http.get(f"{self.base_url}/models", headers=headers)
                if r.status_code != 200:
                    return None
                return [m.get("id", "") for m in r.json().get("data", []) if m.get("id")]
        except Exception:
            return None

    async def _ollama_pull(self, name: str) -> bool:
        log.info("Ollama にモデル %s が無いので、ダウンロードします（数GB・数分かかります。進み具合はここに出ます）", name)
        self.status = "ダウンロード中"
        logged: dict[str, int] = {}
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(None, connect=10)) as http:
                async with http.stream("POST", f"{self.ollama_root}/api/pull", json={"model": name, "name": name, "stream": True}) as r:
                    if r.status_code != 200:
                        err = (await r.aread()).decode("utf-8", "replace")
                        log.error("モデルのダウンロードに失敗しました: %s", err[:300])
                        self.status = "ダウンロード失敗"
                        return False
                    async for line in r.aiter_lines():
                        if not line.strip():
                            continue
                        d = json.loads(line)
                        if d.get("error"):
                            log.error("モデルのダウンロードに失敗しました: %s", d["error"])
                            self.status = "ダウンロード失敗"
                            return False
                        total, done = d.get("total") or 0, d.get("completed") or 0
                        if total > 50_000_000 and done:  # 大きい本体ファイルだけ進み具合を出す
                            pct = int(done * 100 / total)
                            key = d.get("digest", "")
                            if pct >= logged.get(key, -10) + 10:
                                logged[key] = pct - pct % 10
                                self.status = f"ダウンロード中 {pct}%"
                                log.info("ダウンロード中… %d%%（%.1f / %.1f GB）", pct, done / 1e9, total / 1e9)
                        if d.get("status") == "success":
                            log.info("モデル %s のダウンロードが完了しました", name)
                            return True
        except Exception as e:
            log.error("モデルのダウンロードに失敗しました: %s", e)
            self.status = "ダウンロード失敗"
            return False
        return False

    def _resolve_model(self, ids: list[str]) -> str | None:
        want = str(self.model or "").strip()
        if not want:
            return ids[0]
        if want in ids:
            return want
        if ":" not in want:
            if f"{want}:latest" in ids:
                return f"{want}:latest"
            for i in ids:  # Ollama は最近使った順に並ぶので、先頭の一致を使う
                if i.startswith(want + ":"):
                    return i
        low = want.lower()
        return next((i for i in ids if i.lower().startswith(low)), None)

    async def _start_ollama(self) -> bool:
        exe = shutil.which("ollama")
        if not exe and os.name == "nt":
            cand = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Ollama", "ollama.exe")
            exe = cand if os.path.exists(cand) else None
        if not exe:
            return False
        log.info("Ollama が起動していないので起動します")
        try:
            flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
            subprocess.Popen([exe, "serve"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)
        except Exception as e:
            log.warning("Ollama を起動できませんでした: %s", e)
            return False
        for _ in range(30):
            await asyncio.sleep(1)
            if await self._list_models() is not None:
                return True
        return False

    async def _warmup(self) -> None:
        """初回はモデルを VRAM に読み込むので遅い。起動時に一度だけ短く呼んでおく。"""
        t0 = time.perf_counter()
        if self.is_ollama:
            try:
                body = self._ollama_body("短く返事して。", [{"role": "user", "content": "こんにちは"}], stream=False)
                body["options"]["num_predict"] = 4
                async with httpx.AsyncClient(timeout=180) as http:
                    r = await http.post(f"{self.ollama_root}/api/chat", json=body)
                    if r.status_code != 200 and "think" in body and "think" in r.text.lower():
                        self._think_param_ok = False
                        body.pop("think")
                        r = await http.post(f"{self.ollama_root}/api/chat", json=body)
                    if r.status_code != 200:
                        if _needs_newer_ollama(r.text):
                            self.status = "要更新"
                            log.error("%s（%s）", OLLAMA_UPDATE_MSG, r.text[:200])
                        else:
                            self.status = "エラー"
                            log.error("モデル %s を動かせませんでした: %s", self.model, r.text[:300])
                        return
                log.info("LLM の準備完了: %s（%.1f 秒）", self.model, time.perf_counter() - t0)
            except Exception as e:
                log.warning("LLM のウォームアップに失敗: %s", e)
            return
        try:
            client = self._get_client()
            system = "短く返事して。" + ("\n/no_think" if self.no_think else "")
            await client.chat.completions.create(
                model=self.model,
                messages=[{"role": "system", "content": system}, {"role": "user", "content": "こんにちは"}],
                max_tokens=8,
                timeout=180,
            )
            log.info("LLM の準備完了: %s（%.1f 秒）", self.model, time.perf_counter() - t0)
        except Exception as e:
            log.warning("LLM のウォームアップに失敗: %s", e)

    def _get_client(self):
        if self._client is not None:
            return self._client
        if self.provider in ("dummy", "ollama"):
            return None
        if self.provider == "anthropic":
            import anthropic

            if not self.cfg.api_key:
                raise LLMError("Anthropic の APIキーがありません（config.yaml の llm.api_key か 環境変数 ANTHROPIC_API_KEY）")
            self._client = anthropic.AsyncAnthropic(api_key=self.cfg.api_key, timeout=self.cfg.timeout)
        elif self.provider == "openai":
            import openai

            kwargs = {"timeout": self.cfg.timeout}
            if self.base_url:
                kwargs["base_url"] = self.base_url
            # ローカルLLM（Ollama等）はキー不要だが、SDK が空文字を嫌うのでダミーを入れる
            kwargs["api_key"] = self.cfg.api_key or ("not-needed" if self.base_url else "")
            if not kwargs["api_key"]:
                raise LLMError("OpenAI の APIキーがありません（config.yaml の llm.api_key か 環境変数 OPENAI_API_KEY）")
            self._client = openai.AsyncOpenAI(**kwargs)
        elif self.provider != "dummy":
            raise LLMError(f"未対応の provider です: {self.provider}")
        return self._client

    async def stream(self, system: str, messages: list[dict], max_tokens: int | None = None, images: list[str] | None = None) -> AsyncIterator[str]:
        """返答テキストを少しずつ yield する。max_tokens で、この1回だけ長さの上限を変えられる。
        images: 最後のメッセージに付ける画像（JPEG の base64。ゲーム実況で画面を見せる）"""
        if hasattr(self,"charge"):self.charge()
        mt = int(max_tokens or self.cfg.max_tokens)
        if images and messages and self.provider != "dummy":
            messages = [*messages[:-1], _with_images(messages[-1], images, self.provider)]
        if str(self.status).startswith("ダウンロード中"):
            raise LLMError(f"LLM のモデルをダウンロード中です（{self.status}）。終わるまで返事できません")
        think = ThinkFilter()
        self.last_finish = "stop"
        if self.no_think and self.provider in ("openai", "ollama") and re.search(r"qwen3(?![.\d])", str(self.model).lower()):
            # Qwen3 はこの合図でも思考を止める（think: false を知らない古い Ollama 向けの保険）
            system = system + "\n\n/no_think"
        if self.provider == "dummy":
            gen = self._dummy(messages, system)
        elif self.provider == "anthropic":
            gen = self._anthropic(system, messages, mt)
        elif self.provider == "ollama":
            gen = self._ollama(system, messages, mt)
        else:
            gen = self._openai(system, messages, mt)
        async for chunk in gen:
            out = think.feed(chunk)
            if out:
                yield out

    # ------------------------------------------------------------------
    async def _anthropic(self, system: str, messages: list[dict], mt: int | None = None) -> AsyncIterator[str]:
        import anthropic

        client = self._get_client()
        kwargs = {}
        if self.cfg.temperature is not None:
            kwargs["temperature"] = min(1.0, float(self.cfg.temperature))
        try:
            async with client.messages.stream(
                model=self.model,
                max_tokens=int(mt or self.cfg.max_tokens),
                system=system,
                messages=messages,
                **kwargs,
            ) as stream:
                async for text in stream.text_stream:
                    yield text
                final = await stream.get_final_message()
                if final.stop_reason == "max_tokens":
                    self.last_finish = "length"
        except anthropic.APIError as e:
            raise LLMError(f"Anthropic API エラー（{type(e).__name__}）。キー・モデル名・利用上限を確認してください。") from None

    async def _openai(self, system: str, messages: list[dict], mt: int | None = None) -> AsyncIterator[str]:
        import openai

        client = self._get_client()
        kwargs = {
            "model": self.model,
            "messages": [{"role": "system", "content": system}, *messages],
            "stream": True,
            self._max_tokens_param: int(mt or self.cfg.max_tokens),
        }
        if self.cfg.temperature is not None:
            kwargs["temperature"] = float(self.cfg.temperature)
        for attempt in range(2):
            try:
                stream = await client.chat.completions.create(**kwargs)
                async for chunk in stream:
                    if not chunk.choices:
                        continue
                    choice = chunk.choices[0]
                    text = getattr(choice.delta, "content", None)
                    if text:
                        yield text
                    if choice.finish_reason == "length":
                        self.last_finish = "length"
                return
            except openai.BadRequestError as e:
                # 新しめのモデルは max_tokens ではなく max_completion_tokens を要求する
                if attempt == 0 and "max_completion_tokens" in str(e) and self._max_tokens_param == "max_tokens":
                    self._max_tokens_param = "max_completion_tokens"
                    kwargs["max_completion_tokens"] = kwargs.pop("max_tokens")
                    log.info("max_completion_tokens で再試行します")
                    continue
                raise LLMError(f"OpenAI API エラー（{type(e).__name__}）。キー・モデル名・利用上限を確認してください。") from None
            except openai.APIConnectionError as e:
                self.status = "接続できません"
                where = "Ollama" if self.is_ollama else "LLM サーバー"
                raise LLMError(f"{where}に接続できません（起動していますか？）: {e}") from e
            except openai.APIError as e:
                raise LLMError(f"LLM API エラー（{type(e).__name__}）。キー・モデル名・利用上限を確認してください。") from None

    def _ollama_body(self, system: str, messages: list[dict], stream: bool = True, mt: int | None = None) -> dict:
        options: dict = {
            "num_predict": int(mt or self.cfg.max_tokens),
            "num_ctx": int(self.cfg.get("num_ctx") or 8192),
        }
        if self.cfg.temperature is not None:
            options["temperature"] = float(self.cfg.temperature)
        body = {
            "model": self.model,
            "messages": [{"role": "system", "content": system}, *messages],
            "stream": stream,
            "options": options,
            "keep_alive": self.cfg.get("keep_alive") or "30m",
        }
        if self.no_think and self._think_param_ok:
            body["think"] = False
        return body

    async def _ollama(self, system: str, messages: list[dict], mt: int | None = None) -> AsyncIterator[str]:
        """Ollama の /api/chat でストリーミング。think: false で「考える」を止める。"""
        body = self._ollama_body(system, messages, mt=mt)
        timeout = httpx.Timeout(float(self.cfg.timeout or 60), connect=5)
        for attempt in range(2):
            try:
                async with httpx.AsyncClient(timeout=timeout) as http:
                    async with http.stream("POST", f"{self.ollama_root}/api/chat", json=body) as r:
                        if r.status_code != 200:
                            err = (await r.aread()).decode("utf-8", "replace")
                            if attempt == 0 and "think" in body and "think" in err.lower():
                                # 古い Ollama は think を知らないので外して再試行
                                self._think_param_ok = False
                                body.pop("think")
                                log.info("この Ollama は think 指定に未対応のため、外して再試行します")
                                continue
                            if r.status_code == 404:
                                self.status = "モデルなし"
                                raise LLMError(f"Ollama にモデル {self.model} がありません: {err[:200]}")
                            if _needs_newer_ollama(err):
                                self.status = "要更新"
                                raise LLMError(OLLAMA_UPDATE_MSG)
                            if any(m.get("images") for m in messages) and re.search(r"image|vision|multimodal|projector", err, re.I):
                                raise VisionError(f"このモデル（{self.model}）は画像を読めないようです: {err[:200]}")
                            raise LLMError(f"Ollama エラー {r.status_code}: {err[:300]}")
                        thinking = 0
                        async for line in r.aiter_lines():
                            if not line.strip():
                                continue
                            data = json.loads(line)
                            if data.get("error"):
                                raise LLMError(f"Ollama エラー: {data['error']}")
                            msg = data.get("message") or {}
                            if msg.get("thinking"):
                                thinking += len(msg["thinking"])
                            if msg.get("content"):
                                yield msg["content"]
                            if data.get("done"):
                                if data.get("done_reason") == "length":
                                    self.last_finish = "length"
                        if thinking and not self._warned_thinking:
                            self._warned_thinking = True
                            log.warning("モデルが返事の前に考えています（%d 文字）。返事が遅く、途中で切れやすくなります", thinking)
                        self.status = "OK"
                        return
            except httpx.ConnectError as e:
                self.status = "接続できません"
                raise LLMError("Ollama に接続できません（起動していますか？）") from e
            except httpx.HTTPError as e:
                raise LLMError(f"Ollama 通信エラー: {e}") from e

    async def _dummy(self, messages: list[dict], system: str = "") -> AsyncIterator[str]:
        last = messages[-1]["content"] if messages else ""
        comment = ""
        lines = last.splitlines()
        if lines and lines[0].startswith("【コメント】") and len(lines) > 1 and ": " in lines[1]:
            comment = lines[1].split(": ", 1)[1].strip()[:30]
        game = last.startswith("【ゲーム実況】")
        if game:
            templates = [
                "[surprised]おっ、今のうまいじゃん！[smug]まあ、あたしならもっとうまくやるけどね。",
                "[happy]がんばれー！そこ、右だよ右！",
                "[puffedPout]えー、そっち行っちゃうの？絶対あぶないって。",
            ]
        elif comment:
            templates = [
                f"[happy]コメントありがとう！[neutral]「{comment}」かあ、なるほどね。[relaxed]そういう話、けっこう好きだよ。",
                f"[surprised]えっ、{comment}？[happy]それ面白いね！もっと聞かせて。",
                f"[neutral]ふむふむ、{comment}ね。[sad]ちょっと難しいけど、[happy]考えてみるよ！",
            ]
        else:
            templates = [
                "[relaxed]ちょっと静かになったね。[happy]みんな、今日は何してた？[neutral]よかったらコメントで教えてね。",
                "[neutral]そういえば最近、新しい衣装のこと考えてるんだ。[happy]どんなのが似合うと思う？",
            ]
        text = random.choice(templates)
        await asyncio.sleep(0.4)  # 考えている時間っぽく
        i = 0
        while i < len(text):
            n = random.randint(2, 6)
            yield text[i : i + n]
            i += n
            await asyncio.sleep(0.03)
