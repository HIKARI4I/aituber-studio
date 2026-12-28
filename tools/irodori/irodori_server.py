"""Irodori-TTS を AITuber 用に速く動かすサーバー（FastTTS と同じ API なので、アプリはそのまま使える）

速くするための工夫:
  - MeanFlow 版（Irodori-TTS-v4.1-Small-MF）: 4 ステップで作る（ふつうの版は 40 ステップ）
  - モデルは bf16（Ampere 以降のグラボ）、音声の変換（コーデック）と透かし入れもグラボで
  - 声の見本は起動時に1回だけ変換してとっておく（毎回やると1秒くらいかかる）
  - モデルは読み込んだまま。起動時に何回か合成して温めておく

API（FastTTS 互換）:
  GET /models              → {"models": [{"name", "speakers"(=声), "styles"(=感情)}], "default"}
  GET /tts?text=&speaker=&style=&length=&seed=&steps=   → audio/wav
      &caption=声の説明&ref=off … 見本の声を使わず、声の説明だけで話す（2人目のキャラなど）
  GET /health
  POST /v1/audio/speech    → OpenAI 互換（ほかのツール用）

声（voices フォルダ）:
  - 音声ファイル（wav / mp3 / flac / ogg / m4a）を置くと、その声で話す（ファイル名が声の名前）
  - voices.json で「見本の音声＋声の説明（キャプション）」を組み合わせた声も作れる
  - 何も無いときは、文章で指定した声（--caption）で話す

使い方（Irodori-TTS の環境で）:
  uv run --no-sync python irodori_server.py --port 5066
  uv run --no-sync python irodori_server.py --bench          … 速さを測る
  uv run --no-sync python irodori_server.py --design "声の説明" --count 4   … 声の候補を作って voices/candidates に保存
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import logging
import math
import os
import re
import sys
import threading
import time
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
log = logging.getLogger("irodori")

# Irodori-TTS のソース（setup_irodori.bat が src に入れる）を import できるようにする
# （uv sync はプロジェクト自体を環境に入れないので、ソースの場所を直接教える）
_SRC = Path(os.environ.get("IRODORI_SRC") or (HERE / "src"))
if (_SRC / "irodori_tts").is_dir() and str(_SRC) not in sys.path:
    sys.path.insert(0, str(_SRC))

MODEL_NAME = "irodori"
DEFAULT_CHECKPOINT = "Aratako/Irodori-TTS-v4.1-Small-MF"
DEFAULT_CAPTION = "朗らかで聞き取りやすい案内役の声。"
# セットアップで最初の声を作るときの説明
FIRST_VOICE_NAME = "サンプル・元気"
FIRST_VOICE_CAPTION = "親しみやすい明るい声。言葉をはっきり発音し、自然な速さで話す。"
AUDIO_EXTS = (".wav", ".mp3", ".flac", ".ogg", ".m4a", ".opus")

# 感情（アプリの style）→ 絵文字。Irodori は文中の絵文字で話し方が変わる
STYLE_EMOJI = {
    "Neutral": "",
    "Happy": "😊",
    "Sad": "🥺",
    "Angry": "😠",
    "Surprise": "😲",
    "Relaxed": "😌",
    "Tease": "😏",
    "Smug": "😎",
    "Shy": "🫣",
    "Whisper": "👂",
    "Worried": "😟",
}
# 感情 → 声の説明に足す言葉（キャプションを使う声のとき）
STYLE_CAPTION = {
    "Happy": "嬉しそうに",
    "Sad": "悲しそうに",
    "Angry": "怒って拗ねたように",
    "Surprise": "驚いて",
    "Relaxed": "落ち着いて穏やかに",
    "Tease": "からかうように",
    "Smug": "得意げに",
    "Shy": "恥ずかしそうに",
    "Whisper": "耳元でささやくように",
    "Worried": "不安そうに",
}
_END_PUNCT = "。．.！!？?…〜~ー」』)）"


def add_style_emoji(text: str, style: str, position: str = "end") -> str:
    emo = STYLE_EMOJI.get(style or "Neutral", "")
    if not emo:
        return text
    t = text.rstrip()
    if position == "start":
        return emo + t
    # 文の終わりの句読点の前に入れる（「嬉しい😊！」のように）
    i = len(t)
    while i > 0 and t[i - 1] in _END_PUNCT:
        i -= 1
    if i == 0:
        return emo + t
    return t[:i] + emo + t[i:]


def to_numpy(audio):
    """torch の音でも numpy の音でも (C, T) の float32 の numpy にする"""
    import numpy as np

    a = audio.detach().float().cpu().numpy() if hasattr(audio, "detach") else np.asarray(audio, dtype=np.float32)
    return a.reshape(1, -1) if a.ndim == 1 else a


def trim_silence(audio, sample_rate: int, lead_keep: float = 0.05, tail_keep: float = 0.2, db: float = -42.0):
    """頭と終わりの無音を切る（話し始めが早くなる）。戻り値: ((C, T) の numpy, 頭で切った秒数)

    いちばん大きいところより db だけ小さい音を「無音」とみなす。話し始めの小さな息や子音が
    切れないように、頭は lead_keep 秒、終わりは tail_keep 秒だけ残す。
    """
    import numpy as np

    a = to_numpy(audio)
    hop = max(1, int(sample_rate) // 100)  # 10ms ずつ見る
    n = a.shape[-1] // hop
    if n < 3:
        return a, 0.0
    mono = a.mean(axis=0)[: n * hop].reshape(n, hop)
    e = np.sqrt((mono.astype(np.float64) ** 2).mean(axis=1))
    peak = float(e.max())
    if peak <= 1e-6:
        return a, 0.0
    on = np.nonzero(e > max(peak * 10 ** (db / 20), 3e-4))[0]
    if not len(on):
        return a, 0.0
    start = max(0, int(on[0]) * hop - int(lead_keep * sample_rate))
    end = min(a.shape[-1], (int(on[-1]) + 1) * hop + int(tail_keep * sample_rate))
    if start == 0 and end == a.shape[-1]:
        return a, 0.0
    out = a[:, start:end].copy()
    if start > 0:  # 切り口がプツッといわないように、ほんの少しだけフェード
        f = min(out.shape[-1], int(0.004 * sample_rate))
        out[:, :f] *= np.linspace(0.0, 1.0, f, dtype=np.float32)
    return out, start / sample_rate


class _QuietStdout:
    """透かし（SilentCipher）が1文ごとに出す、毎回同じ注意書きを隠す（ほかの表示はそのまま）"""

    DROP = ("WARNING! Reducing the sampling rate of the original audio", "Using the default SDR of")

    def __init__(self, inner) -> None:
        self._inner = inner
        self._buf = ""
        self._lock = threading.Lock()

    def write(self, s: str) -> int:
        with self._lock:
            self._buf += s
            out = []
            while "\n" in self._buf:
                line, self._buf = self._buf.split("\n", 1)
                if not line.lstrip().startswith(self.DROP):
                    out.append(line + "\n")
        if out:
            self._inner.write("".join(out))
        return len(s)

    def flush(self) -> None:
        with self._lock:
            b = self._buf
            if b and not b.lstrip().startswith(self.DROP) and not any(d.startswith(b.lstrip()) for d in self.DROP):
                self._buf = ""
                self._inner.write(b)
        self._inner.flush()

    def __getattr__(self, name):
        return getattr(self._inner, name)


TUNED_PATH = HERE / "tuned.json"  # 速さのテストで選んだグラボのやり方


def read_tuned() -> dict:
    try:
        return json.loads(TUNED_PATH.read_text(encoding="utf-8"))
    except Exception:
        return {}


class Spoken:
    """合成の結果（無音を切ったあと）"""

    __slots__ = ("audio", "sample_rate", "stage_timings", "lead")

    def __init__(self, audio, sample_rate: int, stage_timings, lead: float = 0.0) -> None:
        self.audio = audio
        self.sample_rate = int(sample_rate)
        self.stage_timings = stage_timings
        self.lead = lead


def wav_bytes(audio, sample_rate: int, out_rate: int | None = None) -> bytes:
    """(1, T) か (T,) の float の音を 16bit PCM の WAV にする"""
    import numpy as np

    if out_rate and out_rate != sample_rate:
        import torch
        import torchaudio

        t = audio if hasattr(audio, "detach") else torch.from_numpy(to_numpy(audio))
        audio = torchaudio.functional.resample(t.detach().float().cpu().reshape(1, -1), sample_rate, out_rate)
        sample_rate = out_rate
    if hasattr(audio, "detach"):
        a = audio.detach().float().cpu().numpy()
    else:
        a = np.asarray(audio, dtype=np.float32)
    if a.ndim == 2:
        a = a.mean(axis=0)
    pcm = (np.clip(a, -1.0, 1.0) * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sample_rate))
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def load_audio_file(path: Path):
    """soundfile で読む（torchaudio の FFmpeg 依存を避ける。mp3 などは soundfile が読めなければ torchaudio）"""
    import torch

    try:
        import soundfile as sf

        data, sr = sf.read(str(path), dtype="float32", always_2d=True)
        return torch.from_numpy(data.T.copy()), int(sr)
    except Exception:
        import torchaudio

        wav, sr = torchaudio.load(str(path))
        return wav, int(sr)


class Engine:
    def __init__(self, args) -> None:
        import torch

        self.args = args
        self.torch = torch
        # ---- グラボの設定（速さ優先）
        # cudnn.benchmark は「形が変わるたびに一番速いやり方を探す」ので、文ごとに長さが違う TTS では
        # 新しい長さのたびに数秒止まってしまう。いつもは切っておく（apply_tuning で設定）
        torch.backends.cudnn.benchmark = False
        if torch.cuda.is_available():
            torch.backends.cuda.matmul.allow_tf32 = True
            torch.backends.cudnn.allow_tf32 = True
        try:
            torch.set_float32_matmul_precision("high")
        except Exception:
            pass
        from irodori_tts.inference_runtime import RuntimeKey, SamplingRequest, download_hf_checkpoint, get_cached_runtime

        self.SamplingRequest = SamplingRequest
        dev = args.device
        if dev == "auto":
            dev = "cuda" if torch.cuda.is_available() else "cpu"
        prec = args.precision
        if prec == "auto":
            prec = "fp32"
            if dev == "cuda" and torch.cuda.get_device_capability(0) >= (8, 0):
                prec = "bf16"  # RTX 30 / 40 / 50 系は bf16 で速く
        self.device = dev
        self.precision = prec
        if dev == "cuda":
            p = torch.cuda.get_device_properties(0)
            self.gpu = f"{p.name}（{p.total_memory / 1024**3:.0f}GB）"
        else:
            self.gpu = "CPU"
            log.warning("グラボ（CUDA）が使えないので CPU で動かします。かなり遅くなります")
        ckpt = args.checkpoint
        if not Path(ckpt).exists():
            log.info("モデルを準備しています: %s（初回はダウンロードに時間がかかります）", ckpt)
            ckpt = download_hf_checkpoint(ckpt)
        t0 = time.perf_counter()
        self.runtime, _ = get_cached_runtime(
            RuntimeKey(
                checkpoint=str(ckpt),
                model_device=dev,
                model_precision=prec,
                codec_device=dev if args.codec_on_gpu else "cpu",
                codec_precision="fp32",
                compile_model=bool(args.compile),
            )
        )
        self.apply_tuning()
        self.meanflow = self.runtime.model_cfg.flow_parameterization == "meanflow"
        self.sample_rate = int(self.runtime.codec.sample_rate)
        log.info(
            "読み込みました（%.1f 秒）: %s / %s / %s / %s / %s",
            time.perf_counter() - t0, Path(args.checkpoint).name or args.checkpoint, self.gpu, prec,
            f"MeanFlow {args.steps or 4} ステップ" if self.meanflow else f"{args.steps or 40} ステップ",
            self.tuning_label,
        )
        self.lock = threading.Lock()
        self.voices: dict[str, dict] = {}
        self.default_voice = ""
        self.load_voices()
        self.last_ms = 0

    # ------------------------------------------------------------------ グラボのやり方（速さのテストで一番速かったもの）
    def apply_tuning(self, attention: str | None = None, cudnn_benchmark: bool | None = None) -> None:
        """attention: cudnn / efficient / math、cudnn_benchmark: 自動チューニング（--attention auto なら tuned.json の値）"""
        if attention is None:
            attention = self.args.attention
            cudnn_benchmark = bool(self.args.cudnn_benchmark)
            if attention == "auto":
                t = read_tuned()
                attention = t.get("attention") or "cudnn"
                cudnn_benchmark = bool(t.get("cudnn_benchmark", cudnn_benchmark))
        self.torch.backends.cudnn.benchmark = bool(cudnn_benchmark)
        try:
            import irodori_tts.attention as A
            from torch.nn.attention import SDPBackend as B

            order = {
                "cudnn": [B.CUDNN_ATTENTION, B.EFFICIENT_ATTENTION, B.MATH],
                "efficient": [B.EFFICIENT_ATTENTION, B.CUDNN_ATTENTION, B.MATH],
                "math": [B.MATH],
            }
            A._SDPA_PRIORITY = order.get(attention, order["cudnn"])
        except Exception as e:  # 古い版など
            log.debug("attention の切り替えをスキップ: %s", e)
        self.attention = attention
        self.cudnn_benchmark = bool(cudnn_benchmark)

    @property
    def tuning_label(self) -> str:
        return f"attention={self.attention}{' +cudnn自動チューニング' if self.cudnn_benchmark else ''}"

    # ------------------------------------------------------------------ 声
    def _latent_for(self, path: Path) -> str:
        """見本の音声を1回だけ変換して .pt にとっておく（次からはそれを使うので速い）"""
        torch = self.torch
        cache = Path(self.args.voices) / ".cache"
        cache.mkdir(parents=True, exist_ok=True)
        h = hashlib.sha1(path.read_bytes() + b"|trim1").hexdigest()[:16]
        out = cache / f"{h}.pt"
        if out.exists():
            return str(out)
        wav, sr = load_audio_file(path)
        # 見本の頭と終わりの無音は切っておく（無音ごとまねて、話し始めが遅くなるのを防ぐ）
        a, _ = trim_silence(wav, sr, lead_keep=0.1, tail_keep=0.25)
        wav = torch.from_numpy(a)
        max_s = float(self.args.max_ref_seconds)
        if wav.shape[1] > sr * max_s:
            wav = wav[:, : int(sr * max_s)]
        with torch.inference_mode():
            lat = self.runtime.codec.encode_waveform(wav.unsqueeze(0), sample_rate=sr, normalize_db=-16.0, ensure_max=True).cpu()
        torch.save(lat[0].contiguous(), out)
        return str(out)

    def load_voices(self) -> None:
        vdir = Path(self.args.voices)
        vdir.mkdir(parents=True, exist_ok=True)
        voices: dict[str, dict] = {}
        for p in sorted(vdir.iterdir()):
            if p.is_file() and p.suffix.lower() in AUDIO_EXTS:
                try:
                    voices[p.stem] = {"latents": [self._latent_for(p)], "caption": None, "seed": None}
                except Exception as e:
                    log.warning("声の見本を読めませんでした: %s（%s）", p.name, e)
        spec_path = vdir / "voices.json"
        if spec_path.exists():
            try:
                spec = json.loads(spec_path.read_text(encoding="utf-8"))
                for vid, s in spec.items():
                    refs = s.get("ref") or s.get("refs") or []
                    if isinstance(refs, str):
                        refs = [refs]
                    lats = [self._latent_for((vdir / r) if not Path(r).is_absolute() else Path(r)) for r in refs]
                    voices[vid] = {"latents": lats, "caption": s.get("caption") or None, "seed": s.get("seed")}
            except Exception as e:
                log.warning("voices.json を読めませんでした: %s", e)
        if not voices:
            # 見本が無いときは、文章で指定した声（キャプション）で話す
            voices["おまかせ"] = {"latents": [], "caption": self.args.caption or DEFAULT_CAPTION, "seed": self.args.seed}
        self.voices = voices
        if self.args.voice and self.args.voice in voices:
            self.default_voice = self.args.voice
        else:
            self.default_voice = next(iter(voices))
        log.info("声: %s（いつもは %s）", ", ".join(voices), self.default_voice)

    # ------------------------------------------------------------------ 合成
    def synth(self, text: str, voice: str | None = None, style: str = "Neutral", length: float = 1.0, seed: int | None = None, steps: int | None = None, caption: str | None = None, emoji: str | None = None, noref: bool = False):
        """noref: 見本の声を使わず、声の説明（caption）だけで話す（2人目のキャラなど）"""
        v = self.voices.get(voice or "") or self.voices[self.default_voice]
        cap = caption if caption is not None else v["caption"]
        if noref and not cap:
            cap = self.args.caption or DEFAULT_CAPTION
        if cap and self.args.style_caption and style in STYLE_CAPTION:
            cap = f"{cap} {STYLE_CAPTION[style]}話している。"
        # emoji: off（付けない）/ start（文の頭）/ end（文の終わり）。指定がなければ起動時の設定
        if emoji in ("start", "end"):
            text2 = add_style_emoji(text, style, emoji)
        elif emoji == "off":
            text2 = text
        else:
            text2 = add_style_emoji(text, style, self.args.emoji_position) if self.args.style_emoji else text
        lat = [] if noref else v["latents"]
        req = self.SamplingRequest(
            text=text2,
            caption=cap,
            ref_latent=lat[0] if len(lat) == 1 else None,
            ref_latents=lat if len(lat) > 1 else None,
            no_ref=not lat,
            num_steps=steps or self.args.steps or None,
            duration_scale=float(length or 1.0),
            seed=seed if seed is not None else (v["seed"] if v["seed"] is not None else self.args.seed),
        )
        with self.lock:  # 1つずつ（グラボの取り合いで遅くならないように）
            t0 = time.perf_counter()
            res = self.runtime.synthesize(req)
            out = self.finish(res)
            ms = (time.perf_counter() - t0) * 1000
        self.last_ms = int(ms)
        return out, ms

    def finish(self, res) -> Spoken:
        """合成した音の頭と終わりの無音を切る（--no-trim で切らない）"""
        if not self.args.trim:
            return Spoken(res.audio, res.sample_rate, list(res.stage_timings or []))
        a, lead = trim_silence(res.audio, res.sample_rate)
        return Spoken(a, res.sample_rate, list(res.stage_timings or []), lead)

    def warmup(self, n: int = 3) -> None:
        texts = ["こんにちは。", "今日も来てくれてありがとう、うれしいな。", "ねえねえ、それってどういうこと？もっと教えてほしいな！"]
        for i in range(n):
            res, ms = self.synth(texts[i % len(texts)], style="Happy" if i % 2 else "Neutral")
            dur = res.audio.shape[-1] / res.sample_rate
            log.info("温めています %d/%d: %.0f ms（%.1f 秒の声）", i + 1, n, ms, dur)


# ---------------------------------------------------------------------- HTTP サーバー
def make_app(eng: Engine):
    from fastapi import FastAPI, HTTPException, Query
    from fastapi.responses import JSONResponse, Response

    app = FastAPI(title="Irodori-TTS for AITuber")
    styles = list(STYLE_EMOJI)

    @app.get("/health")
    def health():
        return {"ok": True, "gpu": eng.gpu, "precision": eng.precision, "meanflow": eng.meanflow, "steps": eng.args.steps or (4 if eng.meanflow else 40), "last_ms": eng.last_ms, "voices": list(eng.voices)}

    @app.get("/models")
    def models():
        # features: このサーバーができること（noref: 見本の声なしで声の説明だけで話せる / emoji: 感情の絵文字の付け方を選べる）
        return {"models": [{"name": MODEL_NAME, "speakers": list(eng.voices), "styles": styles}], "default": MODEL_NAME, "features": ["noref", "emoji"]}

    @app.post("/reload_voices")
    def reload_voices():
        eng.load_voices()
        return {"ok": True, "voices": list(eng.voices)}

    def _speak(text, speaker, style, length, seed, steps, caption, rate, emoji=None, noref=False):
        text = (text or "").strip()
        if not text:
            raise HTTPException(400, "text が空です")
        if speaker and speaker not in eng.voices:
            raise HTTPException(404, f"声 {speaker!r} がありません（{', '.join(eng.voices)}）")
        try:
            res, ms = eng.synth(text, speaker, style or "Neutral", length, seed, steps, caption, emoji, noref)
        except Exception as e:
            log.exception("合成に失敗しました")
            raise HTTPException(500, f"合成に失敗しました: {e}") from e
        data = wav_bytes(res.audio, res.sample_rate, rate or eng.args.out_rate or None)
        dur = res.audio.shape[-1] / res.sample_rate
        cut = f"（頭の無音 {res.lead * 1000:.0f}ms を切った）" if res.lead >= 0.05 else ""
        log.info("%4.0f ms  %.1f秒  %s %s%s%s", ms, dur, style or "", "（説明の声）" if noref else "", text[:40], cut)
        return Response(data, media_type="audio/wav", headers={"X-Synth-Ms": str(int(ms)), "X-Audio-Sec": f"{dur:.2f}"})

    @app.get("/tts")
    def tts(
        text: str,
        model: str | None = None,
        speaker: str | None = None,
        style: str | None = "Neutral",
        length: float = 1.0,
        seed: int | None = None,
        steps: int | None = None,
        caption: str | None = None,
        split: str | None = None,
        rate: int | None = Query(None, description="出力のサンプリング周波数（省略で 48000 か --out-rate）"),
        style_weight: float | None = None,
        sdp_ratio: float | None = None,
        noise: float | None = None,
        noise_w: float | None = None,
        emoji: str | None = Query(None, description="感情の絵文字: off / start / end（省略で起動時の設定）"),
        ref: str | None = Query(None, description="off で見本の声を使わず、caption（声の説明）だけで話す"),
    ):
        # style_weight などは Style-Bert-VITS2 用なので無視する（同じ URL で呼べるように受け取るだけ）
        return _speak(text, speaker, style, length, seed, steps, caption, rate, emoji, str(ref or "").lower() in ("off", "none", "0", "false"))

    @app.post("/v1/audio/speech")
    def openai_speech(payload: dict):
        text = payload.get("input", "")
        voice = payload.get("voice")
        if isinstance(voice, dict):
            voice = voice.get("id")
        speed = float(payload.get("speed") or 1.0)
        return _speak(text, voice if voice in eng.voices else None, payload.get("style") or "Neutral", 1.0 / max(0.25, speed), payload.get("seed"), payload.get("steps"), payload.get("caption"), None)

    @app.exception_handler(Exception)
    async def on_error(request, exc):  # noqa: ARG001
        return JSONResponse({"detail": str(exc)}, status_code=500)

    return app


# ---------------------------------------------------------------------- 速さを測る・声の候補を作る
BENCH_TEXTS = [
    ("Neutral", "こんばんは、今日も来てくれてありがとう。"),
    ("Happy", "わあ、コメントありがとう！すっごくうれしい！"),
    ("Surprise", "えっ、それ本当なの？びっくりしちゃった。"),
    ("Tease", "ふふん、魔王さまに向かってそんなこと言っていいのかな？"),
    ("Neutral", "今日は、最近ハマっているゲームの話をしようと思います。みんなはどんなゲームが好き？"),
]
# 2 ステップの参考用（はじめて話す文で測る）
BENCH_TEXTS2 = [
    ("Happy", "やったー、今日はいい日になりそう！"),
    ("Relaxed", "ゆっくりしていってね。"),
    ("Smug", "当然でしょ、だって私は魔王なんだから。"),
]


# やり方くらべ用（どれも、はじめて話す文。配信中と同じく毎回ちがう長さ）
TUNE_TEXTS = [
    "みんな、こんばんは！",
    "そのコメント、ちょっと面白いね。",
    "今日はね、ずっと楽しみにしてたことがあるんだ。",
    "えー、そんなことないよ？",
    "魔王の私にお願いごとなんて、いい度胸じゃない。",
    "あ、初見さんいらっしゃい！ゆっくりしていってね。",
    "うーん、どうしようかな。",
    "昨日の夜ね、夢の中でお城がお菓子になってたの。食べ放題だったんだよ！",
    "ありがとう、すっごく元気でた！",
    "それじゃあ、次の話題にいってみよっか。",
    "ねえ、みんなは朝ごはん派？それとも抜いちゃう派？",
    "ふふっ、それは秘密です。",
    "このあとも、まだまだ配信続けるから、最後まで見ていってね！",
    "わかった、じゃあ私が決めてあげる。",
    "ちょっと待って、今のもう一回言って？",
]
TUNE_CHOICES = [("cudnn", False), ("efficient", False), ("efficient", True), ("cudnn", True)]


def tune(eng: Engine, per: int = 3) -> dict:
    """グラボのやり方をいくつか試して、はじめて話す文で一番速いものを選ぶ（tuned.json に保存）"""
    import statistics

    print("", flush=True)
    print("=== このグラボで一番速いやり方を探しています ===", flush=True)
    results = []
    texts = list(TUNE_TEXTS)
    for att, bm in TUNE_CHOICES:
        eng.apply_tuning(att, bm)
        if not texts:
            break
        sample, texts = texts[:per], texts[per:]
        ms_list = []
        for i, text in enumerate(sample):
            _, ms = eng.synth(text, style="Neutral" if i % 2 else "Happy")
            ms_list.append(ms)
        med = statistics.median(ms_list)
        worst = max(ms_list)
        results.append({"attention": att, "cudnn_benchmark": bm, "median_ms": round(med), "max_ms": round(worst)})
        print(f"  {eng.tuning_label:34s} ふつう {med:5.0f} ms / いちばん遅くて {worst:5.0f} ms", flush=True)
    # 「いちばん遅いとき」も大事なので、ふつう と いちばん遅い の両方で比べる
    best = min(results, key=lambda r: r["median_ms"] + 0.5 * r["max_ms"])
    best = {**best, "gpu": eng.gpu, "precision": eng.precision, "time": time.strftime("%Y-%m-%d %H:%M:%S"), "all": results}
    TUNED_PATH.write_text(json.dumps(best, ensure_ascii=False, indent=2), encoding="utf-8")
    eng.apply_tuning(best["attention"], best["cudnn_benchmark"])
    print(f"  → {eng.tuning_label} にしました（tuned.json に保存。サーバーは次から自動でこれを使います）", flush=True)
    return best


def bench(eng: Engine) -> None:
    """はじめて話す文で測る（配信中の返事は毎回ちがう文・ちがう長さなので、それと同じ条件）"""
    print("", flush=True)
    print(f"=== 速さのテスト（{eng.gpu} / {eng.precision} / {'MeanFlow' if eng.meanflow else 'RF'} {eng.args.steps or (4 if eng.meanflow else 40)} ステップ / {eng.tuning_label}）===", flush=True)
    rows = []
    out_dir = HERE / "bench_out"  # テストで話した声をとっておく（聞いて確かめられるように）
    out_dir.mkdir(parents=True, exist_ok=True)
    for i, (style, text) in enumerate(BENCH_TEXTS):
        res, ms = eng.synth(text, style=style)
        dur = res.audio.shape[-1] / res.sample_rate
        rows.append((ms, dur, text, dict(res.stage_timings), res.lead))
        (out_dir / f"{i + 1}_{style}.wav").write_bytes(wav_bytes(res.audio, res.sample_rate))
    for ms, dur, text, st, lead in rows:
        detail = " ".join(f"{k}:{v * 1000:.0f}" for k, v in st.items() if v * 1000 >= 5)
        cut = f" 頭の無音{lead * 1000:.0f}ms切った" if lead >= 0.05 else ""
        print(f"  {ms:5.0f} ms で {dur:4.1f} 秒の声（{dur * 1000 / max(ms, 1):4.1f} 倍速） {text[:22]}  [{detail}]{cut}", flush=True)
    avg = sum(r[0] for r in rows) / len(rows)
    rtf = sum(r[0] for r in rows) / 1000 / sum(r[1] for r in rows)
    print(f"  平均 {avg:.0f} ms / 文（いちばん遅くて {max(r[0] for r in rows):.0f} ms）。声の長さの {rtf * 100:.0f}% の時間で作れています（100% より小さければ途切れずに話せます）", flush=True)
    if eng.meanflow and not eng.args.steps:
        # もっと速くしたいとき用に、2 ステップも測っておく
        ms2 = []
        for style, text in BENCH_TEXTS2:
            _, ms = eng.synth(text, style=style, steps=2)
            ms2.append(ms)
        print(f"  参考: 2 ステップなら平均 {sum(ms2) / len(ms2):.0f} ms / 文（config.yaml の tts.irodori.params に steps: 2 と書くと使えます。音質は少し下がるかも）", flush=True)
    print("", flush=True)


_DESIGN_KEYS = re.compile(r"^\s*(ref|ref_shift|seed|count)\s*[:：]\s*(.+?)\s*$", re.I)


def read_design(arg: str) -> dict:
    """--design の値を読む。「@ファイル」ならそのファイル（UTF-8）から

    ファイルの書き方（# で始まる行は読まない）:
      声の説明（何行でも。つなげて1つの説明になる）
      ref: candidates/…/候補5.wav   … この声をもとに、説明に近づける（なくてもOK）
      ref_shift: -1.5                … もとの声を半音いくつぶん低く（高く）してからも使う（低め・大人っぽくしたいとき）
      seed: 1004                     … 候補を作るときの番号（同じ番号だと、前の候補に近くなりやすい）
      count: 8                       … 作る数
    """
    if not arg.startswith("@"):
        return {"caption": arg.strip()}
    path = Path(arg[1:].strip().strip('"'))
    out: dict = {}
    caps = []
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        m = _DESIGN_KEYS.match(line)
        if m:
            out[m.group(1).lower()] = m.group(2).strip().strip('"')
        else:
            caps.append(line.strip())
    out["caption"] = " ".join(caps)
    return out


def read_caption(arg: str) -> str:
    return read_design(arg).get("caption", "")


def shifted_copy(src: Path, dst: Path, semitones: float) -> Path:
    """声を半音 semitones ぶん低く（マイナス）/ 高く（プラス）したコピーを作る

    テープを遅く回すのと同じやり方（高さ・声の響き・話す速さがいっしょに変わる）。
    少し低くすると、落ち着いた大人っぽい声になる
    """
    import torch
    import torchaudio

    wav, sr = load_audio_file(src)
    f = 2 ** (float(semitones) / 12)
    wav = torchaudio.functional.resample(wav.float(), orig_freq=max(8000, int(round(sr * f))), new_freq=sr)
    dst.write_bytes(wav_bytes(wav.mean(dim=0, keepdim=True), sr))
    return dst


def design(eng: Engine, caption: str, count: int, folder: str | None = None, ref: str | None = None, seed: int | None = None, ref_shift: float | None = None) -> list[Path]:
    """声の説明（キャプション）から、声の候補をいくつか作る。気に入ったものを voices に入れると、その声で話す

    folder を指定すると voices/candidates/<folder> に作る（前に作った候補を上書きしないように）
    ref を指定すると「その声をもとに説明へ近づけた声」と「説明だけで作った声」を両方作る
    ref_shift も指定すると「もとの声を低く（高く）してから説明へ近づけた声」も作る
    """
    out = Path(eng.args.voices) / "candidates"
    if folder:
        out = out / folder
    out.mkdir(parents=True, exist_ok=True)
    text = "はじめまして！今日から配信をはじめます。みんな、よろしくね。ふふっ、楽しみにしててね！それじゃあ、さっそく始めよっか。"
    base = 1000 if seed is None else int(seed)
    plan = []  # (ファイル名, seed, もとの声の latent)
    if ref:
        rp = Path(ref)
        if not rp.is_absolute():
            rp = Path(eng.args.voices) / rp
        if not rp.exists():
            raise SystemExit(f"もとにする声が見つかりません: {rp}")
        print(f"もとにする声: {rp}", flush=True)
        groups = [("もとの声ベース", eng._latent_for(rp))]
        if ref_shift:
            word = "低く" if ref_shift < 0 else "高く"
            sp = shifted_copy(rp, out / f"もとの声を{word}した見本.wav", ref_shift)
            groups.append((f"もとの声を{word}", eng._latent_for(sp)))
        n_each = max(1, count // (2 * len(groups))) if len(groups) > 1 else max(1, count // 2)
        for label, lat in groups:
            for j in range(n_each):
                plan.append((f"{label}{j + 1}.wav", base + j * 97, lat))
        for k in range(max(0, count - len(plan))):
            plan.append((f"説明だけ{k + 1}.wav", base + k, None))
    else:
        plan = [(f"候補{i + 1}.wav", base + i, None) for i in range(count)]
    print(f"声の候補を作っています: {caption}", flush=True)
    paths = []
    notes = [f"説明: {caption}", f"もとにした声: {ref or '-'}" + (f"（半音 {ref_shift:+g} も）" if ref and ref_shift else ""), ""]
    for name, sd, lat in plan:
        if lat:
            req = eng.SamplingRequest(text=text, caption=caption, ref_latent=lat, seed=sd)
        else:
            req = eng.SamplingRequest(text=text, caption=caption, no_ref=True, seed=sd)
        res = eng.runtime.synthesize(req)
        a, _ = trim_silence(res.audio, res.sample_rate, lead_keep=0.1, tail_keep=0.3)
        path = out / name
        path.write_bytes(wav_bytes(a, res.sample_rate))
        paths.append(path)
        notes.append(f"{name}: seed {sd}")
        print(f"  {path}  (seed {sd})", flush=True)
    try:
        (out / "作り方.txt").write_text("\n".join(notes) + "\n", encoding="utf-8")
    except Exception:
        pass
    print("気に入った候補を voices フォルダにコピーすると、その声で話すようになります（ファイル名が声の名前）", flush=True)
    return paths


def setup(eng: Engine) -> None:
    """setup_irodori.bat から呼ぶ: モデルを落とし、声が無ければ最初の声を作り、速さを測る"""
    import shutil

    vdir = Path(eng.args.voices)
    has_voice = any(p.is_file() and p.suffix.lower() in AUDIO_EXTS for p in vdir.iterdir())
    if not has_voice:
        cands = design(eng, FIRST_VOICE_CAPTION, 4)
        shutil.copyfile(cands[0], vdir / f"{FIRST_VOICE_NAME}.wav")
        print(f"最初の声として 候補1 を「{FIRST_VOICE_NAME}」にしました（ほかの候補にしたいときは、voices の {FIRST_VOICE_NAME}.wav を差し替えてください）", flush=True)
        eng.load_voices()
    eng.warmup(3)
    if eng.args.attention == "auto":
        tune(eng)
    bench(eng)
    (HERE / ".ready").write_text(time.strftime("%Y-%m-%d %H:%M:%S"), encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser(description="Irodori-TTS を FastTTS と同じ API で動かす（AITuber 用・高速設定）")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=5066)
    ap.add_argument("--checkpoint", default=os.environ.get("IRODORI_CHECKPOINT", DEFAULT_CHECKPOINT), help="Hugging Face のモデル名かファイル")
    ap.add_argument("--device", default="auto", help="auto / cuda / cpu")
    ap.add_argument("--precision", default="auto", help="auto（RTX 30 以降は bf16）/ bf16 / fp32")
    ap.add_argument("--steps", type=int, default=None, help="ステップ数（省略でモデルのおすすめ。MeanFlow は 4）")
    ap.add_argument("--codec-on-gpu", action=argparse.BooleanOptionalAction, default=True, help="音声の変換もグラボで（速い）")
    ap.add_argument("--compile", action="store_true", help="torch.compile で速くする（Windows は triton-windows が必要・初回が遅い）")
    ap.add_argument("--attention", default="auto", choices=["auto", "cudnn", "efficient", "math"], help="注意機構の計算のしかた（auto: 速さのテストで選んだもの = tuned.json）")
    ap.add_argument("--cudnn-benchmark", action="store_true", help="cudnn の自動チューニング（--attention を指定したときだけ。auto なら tuned.json の値）")
    ap.add_argument("--tune", action="store_true", help="一番速いやり方を探して tuned.json に保存して終わる")
    ap.add_argument("--voices", default=str(HERE / "voices"))
    ap.add_argument("--voice", default=os.environ.get("IRODORI_VOICE", ""), help="いつも使う声の名前")
    ap.add_argument("--caption", default=DEFAULT_CAPTION, help="見本の声が無いときの声の説明")
    ap.add_argument("--seed", type=int, default=1234, help="決まった値にすると、声と話し方が毎回そろう")
    ap.add_argument("--max-ref-seconds", type=float, default=30.0)
    ap.add_argument("--style-emoji", action=argparse.BooleanOptionalAction, default=True, help="感情を絵文字で伝える")
    ap.add_argument("--emoji-position", default="end", choices=["end", "start"])
    ap.add_argument("--style-caption", action=argparse.BooleanOptionalAction, default=False, help="感情を声の説明（キャプション）にも足す")
    ap.add_argument("--out-rate", type=int, default=0, help="出力のサンプリング周波数（0 で 48000 のまま）")
    ap.add_argument("--trim", action=argparse.BooleanOptionalAction, default=True, help="声の頭と終わりの無音を切る（話し始めが早くなる）")
    ap.add_argument("--warmup", type=int, default=3)
    ap.add_argument("--bench", action="store_true", help="速さを測って終わる")
    ap.add_argument("--design", metavar="CAPTION", help="声の説明から候補を作って終わる")
    ap.add_argument("--count", type=int, default=4)
    ap.add_argument("--setup", action="store_true", help="セットアップ用（モデルの準備・最初の声・速さのテスト）")
    args = ap.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)-7s [%(name)s] %(message)s", datefmt="%H:%M:%S")
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    sys.stdout = _QuietStdout(sys.stdout)
    for name in ("httpx", "httpcore", "huggingface_hub"):  # ダウンロードの細かい表示は出さない
        logging.getLogger(name).setLevel(logging.WARNING)
    eng = Engine(args)
    if args.setup:
        setup(eng)
        return
    if args.design:
        spec = read_design(args.design)
        caption = spec.get("caption", "")
        if not caption:
            log.error("声の説明が空です")
            sys.exit(1)
        # 候補は「日時_説明のはじめ」のフォルダに作る（ファイル名に使えない文字は _ に）
        head = "".join(c if c.isalnum() else "_" for c in caption[:14]).strip("_")
        count = int(spec.get("count") or args.count)
        seed = int(spec["seed"]) if spec.get("seed") else None
        shift = float(spec["ref_shift"]) if spec.get("ref_shift") else None
        design(eng, caption, count, folder=f"{time.strftime('%m%d-%H%M')}_{head}", ref=spec.get("ref"), seed=seed, ref_shift=shift)
        return
    eng.warmup(args.warmup)
    if args.bench or args.tune:
        if args.attention == "auto":
            tune(eng)
        if args.bench:
            bench(eng)
        return
    import uvicorn

    log.info("Irodori-TTS サーバー: http://%s:%d （AITuber の tts.engine: irodori で使えます）", args.host, args.port)
    uvicorn.run(make_app(eng), host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
