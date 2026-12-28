"""FastAPI サーバー: アバター画面・操作パネルの配信と、各種 API / WebSocket。"""

from __future__ import annotations

import asyncio
import io
import hashlib
import re
from PIL import Image
import importlib.util
import json
import logging
import os
import sys
import time
import webbrowser
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Body, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles

from .config import ROOT, Cfg, resolve_path
from .director import Director, Job
from .filters import NGFilter
from .hub import AudioStore, AvatarClient, Hub, HubLogHandler
from .llm import LLM
from .sources import Comment
from .sources.dummy import DummyFeed
from .sources.twitch import TwitchSource
from .sources.xbridge import XBridgeSource
from .sources.youtube import YouTubeSource
from .streamer import Streamer
from .tts import StyleBertVITS2
from .vmc import VMCReceiver

log = logging.getLogger("server")
BOOT_ID = os.urandom(6).hex()  # 起動ごとに変わる印（アプリを起動し直したら、開いている画面が自動で読み込み直す）
WEB = ROOT / "web"


AUDIO_EXTS = (".wav", ".mp3", ".flac", ".m4a", ".ogg", ".aac")
STEM_NAMES = {"vocals", "drums", "instrumental", "backing", "bass"}


def create_app(cfg: Cfg, minimal: bool = False) -> FastAPI:
    """minimal=True … 音声合成・LLM・コメント取得を動かさない（動画の書き出し用）"""
    from .access import Access
    from .studio import Studio
    studio = Studio(ROOT,cfg)
    access = Access(cfg)
    from .models import Library
    library = Library(ROOT, cfg)
    hub = Hub()
    audio = AudioStore()
    ng = NGFilter(cfg.filter.ng_words, resolve_path(cfg.filter.ng_words_file) if cfg.filter.ng_words_file else None)
    llm = LLM(cfg.llm)
    tts = StyleBertVITS2(cfg.tts)
    director = Director(cfg, hub, llm, tts, ng, audio)
    director.studio=studio
    llm.charge=studio.charge
    ng.base_words=list(cfg.filter.ng_words or [])+studio.opt["ng"].splitlines()
    ng.reload()
    background: list[asyncio.Task] = []
    stage_path = ROOT / "data" / "stage.json"
    pictures = ROOT / "data" / "backgrounds"
    picture_id = re.compile(r"[a-f0-9]{32}\.(?:jpg|png|webp)")
    presets = {"neon", "pastel", "gradient", "throne", "none", "photo", "solid"}
    stage_override = {}
    if stage_path.exists():
        try:
            saved = json.loads(stage_path.read_text("utf-8"))
            if saved.get("preset") in presets:
                stage_override.update(saved)
        except (OSError, ValueError, AttributeError):
            log.warning("背景設定を読めないため初期設定を使用します")
    if stage_override.get("preset") == "photo" and not (pictures / str(stage_override.get("photo", ""))).is_file():
        stage_override.clear()
    STAGE_KEYS = {"preset", "title", "photo", "color", "accent", "accent2", "reactive", "particles", "desk", "sit", "camera_motion"}
    xsrc = XBridgeSource(director.add_comment)  # X ライブのコメント（拡張機能から届く）
    dummy = DummyFeed(director.add_comment)  # 練習用のダミーコメント（操作パネルから流す）
    vmc = VMCReceiver(cfg.get("vmc") or {}, hub)  # ハンドトラッキング（VMC プロトコルで受け取る）

    # ---- OBS なしの配信・シーン・BGM
    recording=False
    def stream_changed() -> None:
        nonlocal recording
        if streamer.state=="starting" and not recording:
            studio.reset()
            recording=True
        elif streamer.state=="idle" and recording:
            recording=False
            studio.finish()
        asyncio.ensure_future(hub.broadcast(streamer.status()))

    streamer = Streamer(cfg, hub, on_change=stream_changed)
    streamer.output_login = access.output_login
    SCENES = ("live", "starting", "break", "ending")
    SCENE_LABEL = {"live": "本編", "starting": "まもなく開始", "break": "休憩中", "ending": "おわり"}
    scene: dict = {"name": "live", "message": "", "until": None, "since": time.time(), "paused_by_scene": False, "pending": None}
    bgm_dir = resolve_path(cfg.bgm.dir)
    bgm_dir.mkdir(parents=True, exist_ok=True)
    bgm: dict = {
        "playing": False, "track": None, "shuffle": bool(cfg.bgm.shuffle), "volume": float(cfg.bgm.volume),
        "live_volume": float(cfg.bgm.live_volume), "duck": float(cfg.bgm.duck), "started": 0.0, "order": [],
    }

    def current_stage() -> dict:
        return {**dict(cfg.avatar.stage), **stage_override}

    # ---- カメラ（ショット・トリミング・自動切り替え）と透過文字。data/screen.json に保存して、再起動しても残す
    screen_path = resolve_path("data/screen.json")
    SHOTS = ("full", "knee", "upper", "bust", "face")
    TEXT_POS = ("tl", "tc", "tr", "ml", "mc", "mr", "bl", "bc", "br")

    def num(v, d: float, lo: float, hi: float) -> float:
        try:
            x = float(v)
        except (TypeError, ValueError):
            return d
        return max(lo, min(hi, x)) if x == x else d

    def clean_text_item(it: dict, i: int) -> dict:
        color = lambda v, d: v if isinstance(v, str) and len(v) in (4, 7) and v.startswith("#") else d  # noqa: E731
        return {
            "id": str(it.get("id") or f"t{int(time.time() * 1000)}{i}")[:40],
            "text": str(it.get("text") or "")[:400],
            "visible": bool(it.get("visible", True)),
            "pos": it.get("pos") if it.get("pos") in TEXT_POS else "bl",
            "dx": num(it.get("dx"), 0, -0.5, 0.5),
            "dy": num(it.get("dy"), 0, -0.5, 0.5),
            "size": num(it.get("size"), 48, 10, 220),
            "weight": int(num(it.get("weight"), 800, 100, 900)),
            "font": it.get("font") if it.get("font") in ("gothic", "sans", "round", "mincho") else "gothic",
            "color": color(it.get("color"), "#ffffff"),
            "opacity": num(it.get("opacity"), 0.7, 0, 1),
            "outline": bool(it.get("outline", False)),
            "outline_color": color(it.get("outline_color"), "#000000"),
            "box": bool(it.get("box", False)),
            "box_color": color(it.get("box_color"), "#000000"),
            "box_opacity": num(it.get("box_opacity"), 0.35, 0, 1),
            "scroll": num(it.get("scroll"), 0, 0, 600),
        }

    def load_screen() -> dict:
        saved: dict = {}
        try:
            saved = json.loads(screen_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            pass
        except Exception as e:  # 壊れていても起動はする
            log.warning("data/screen.json を読めませんでした（初期値にします）: %s", e)
        ac = dict(cfg.avatar.get("auto_camera") or {})
        cam = {
            "shot": cfg.avatar.shot if cfg.avatar.shot in SHOTS else "bust",
            "crop": {"zoom": 1.0, "x": 0.0, "y": 0.0},
            "motion": float(current_stage().get("camera_motion", 1.0) or 0),
            "auto": bool(ac.get("enabled", False)),
            "interval": float(ac.get("interval", 20) or 20),
            "shots": [x for x in (ac.get("shots") or ["full", "knee", "upper", "bust"]) if x in SHOTS] or ["full", "upper"],
        }
        for k, v in (saved.get("camera") or {}).items():
            if k in cam:
                cam[k] = v
        texts = [clean_text_item(it, i) for i, it in enumerate(saved.get("texts") or []) if isinstance(it, dict)]
        return {"camera": cam, "texts": texts[:16]}

    screen = load_screen()

    # ---- 雑談のテーマ。操作パネルで選んだテーマは data/talk.json に残す
    talk_path = resolve_path("data/talk.json")

    def load_talk() -> None:
        saved: dict = {}
        try:
            saved = json.loads(talk_path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            pass
        except Exception as e:
            log.warning("data/talk.json を読めませんでした: %s", e)
        theme = str(saved.get("theme", cfg.director.get("theme") or "") or "")
        topics = [str(t) for t in saved.get("topics") or [] if t] if saved.get("theme") == theme else []
        if not topics and theme in director.themes:
            topics = director.themes[theme]
        if theme:
            director.set_theme(theme, topics, quiet=True)
            log.info("雑談のテーマ: %s（話題 %d 個）", theme, len(topics))

    def save_talk() -> None:
        try:
            talk_path.parent.mkdir(parents=True, exist_ok=True)
            talk_path.write_text(json.dumps({"theme": director.theme, "topics": director.theme_topics}, ensure_ascii=False, indent=1), encoding="utf-8")
        except Exception as e:
            log.warning("data/talk.json に保存できませんでした: %s", e)

    load_talk()

    def theme_msg() -> dict:
        return {"type": "theme", "theme": director.theme, "topics": director.theme_topics, "presets": list(director.themes), "ratio": director.theme_ratio}
    auto_cam = {"last": time.time(), "i": 0}

    def save_screen() -> None:
        try:
            screen_path.parent.mkdir(parents=True, exist_ok=True)
            screen_path.write_text(json.dumps(screen, ensure_ascii=False, indent=1), encoding="utf-8")
        except Exception as e:
            log.warning("data/screen.json に保存できませんでした: %s", e)

    def camera_msg() -> dict:
        return {"type": "camera", **screen["camera"], "pose": None}

    def texts_msg() -> dict:
        return {"type": "texts", "items": screen["texts"]}

    async def auto_camera_loop() -> None:
        """カメラの自動切り替え（本編 でないときだけ）"""
        while True:
            await asyncio.sleep(1.0)
            cam = screen["camera"]
            if not cam.get("auto") or scene["name"] != "live":
                auto_cam["last"] = time.time()
                continue
            if time.time() - auto_cam["last"] < max(5.0, float(cam.get("interval") or 20)):
                continue
            shots = [x for x in cam.get("shots") or [] if x in SHOTS] or ["full", "upper"]
            nxt = shots[(shots.index(cam["shot"]) + 1) % len(shots)] if cam["shot"] in shots else shots[0]
            auto_cam["last"] = time.time()
            if nxt != cam["shot"]:
                cam["shot"] = nxt
                await hub.broadcast(camera_msg())

    chats=[]
    def start_chats():
        for task in chats:task.cancel()
        chats.clear()
        director.sources.clear()
        if cfg.chat.youtube.enabled:
            director.sources.append(YouTubeSource(cfg.chat.youtube, director.add_comment))
        if cfg.chat.twitch.enabled:
            director.sources.append(TwitchSource(cfg.chat.twitch, director.add_comment))
        if cfg.chat.x.enabled:director.sources.append(xsrc)
        for src in director.sources:
            task=asyncio.create_task(_guard(src.run(),src.name))
            background.append(task)
            chats.append(task)

    async def activate(keys):
        nonlocal llm
        prefixes={k.split(".")[0] for k in keys}
        if "chat" in prefixes:
            ext=cfg.chat.x.get("extension_id","")
            access.extension="chrome-extension://"+ext if cfg.chat.x.enabled and re.fullmatch("[a-p]{32}",ext) else None
            start_chats()
        if "llm" in prefixes:
            llm=LLM(cfg.llm)
            director.llm=llm
            llm.charge=studio.charge
            director.clear_history()
            background.append(asyncio.create_task(llm.prepare()))
        if "director.idle_talk" in keys or "director.idle_interval" in keys:
            director.set_idle(cfg.director.idle_talk,cfg.director.idle_interval)
        if "studio.ng" in keys:
            ng.base_words=list(cfg.filter.ng_words or [])+studio.opt["ng"].splitlines()
            ng.reload()
        if "character" in prefixes:
            director.load_prompt()
            director.clear_history()
        if "tts" in prefixes:
            async def voice():
                try:await tts.switch(cfg.tts.engine)
                finally:await hub.to_controls({"type":"voice",**tts.voice_info()},remember=False)
            background.append(asyncio.create_task(voice()))
        if "avatar" in prefixes or "studio.gesture" in keys or "stream" in prefixes:
            await hub.to_avatars({"type":"reload"})
        await hub.to_controls(streamer.status(),remember=False)
        await hub.to_controls(director.status(),remember=False)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        loop = asyncio.get_running_loop()
        logging.getLogger().addHandler(HubLogHandler(hub, loop))

        if minimal:
            yield
            return
        if not cfg._exists:
            log.warning("config.yaml が見つかりません。config.example.yaml をコピーして設定してください（今は初期値で動作中）")

        async def tts_boot() -> None:
            try:
                await tts.ensure_running()
                if await tts.check() and cfg.tts.warmup:
                    await tts.warmup()
            finally:
                tts.booting = False  # ここまでは、ディレクターが話しはじめるのを待つ
            await hub.to_controls({"type": "voice", **tts.voice_info()}, remember=False)

        if tts.engine != "silent":
            tts.booting = True
            background.append(asyncio.create_task(tts_boot()))
        background.append(asyncio.create_task(_guard(auto_camera_loop(), "camera")))
        background.append(asyncio.create_task(llm.prepare()))
        start_chats()
        background.append(asyncio.create_task(_guard(director.run(), "director")))
        background.append(asyncio.create_task(_guard(dummy.run(), "dummy")))
        background.append(asyncio.create_task(_guard(vmc.run(), "vmc")))

        async def status_loop() -> None:
            while True:
                await asyncio.sleep(3)
                studio.prune()
                await hub.to_controls(director.status(), remember=False)
                await hub.to_controls(vmc.info(), remember=False)
                await hub.to_controls(director.game.info(), remember=False)

        background.append(asyncio.create_task(status_loop()))

        async def stream_loop() -> None:
            # 配信中は1秒ごとに状態（経過時間・fps・画質）を操作パネルと配信画面に送る
            n = 0
            while True:
                await asyncio.sleep(1)
                if streamer.state != "idle":
                    n += 1
                    if n % 30 == 0:
                        streamer.ack_ok()
                    await hub.broadcast(streamer.status())

        background.append(asyncio.create_task(stream_loop()))

        async def llm_watch() -> None:
            # Ollama が後から起動された場合などに、自動でつなぎ直す
            while True:
                await asyncio.sleep(20)
                if llm.status == "接続できません":
                    await llm.prepare()

        background.append(asyncio.create_task(llm_watch()))
        url = access.origin + "/control#access=" + access.admin_login
        if cfg.get("_open_browser"):
            loop.call_later(1.0, webbrowser.open, url)
        else:
            print("操作パネルの初回接続用 URL（共有禁止）", url, flush=True)
        yield
        if studio.task and not studio.task.done():
            studio.task.cancel()
            await asyncio.gather(studio.task,return_exceptions=True)
        for t in background:
            t.cancel()
        await tts.close()

    app = FastAPI(title="AITuber", lifespan=lifespan)
    app.state.director = director
    app.state.access = access
    access.install(app)
    library.install(app, director, hub, streamer)
    app.mount("/static", StaticFiles(directory=WEB), name="static")
    app.mount("/bgm", StaticFiles(directory=bgm_dir), name="bgm")

    @app.middleware("http")
    async def revalidate_static(request, call_next):
        # OBS のブラウザソースが古い JS をキャッシュし続けないように、毎回更新チェックさせる
        response = await call_next(request)
        if request.url.path.startswith("/static/"):
            response.headers.setdefault("Cache-Control", "no-cache")
        return response

    # ------------------------------------------------------------------ pages
    @app.get("/", include_in_schema=False)
    async def index():
        return RedirectResponse("/control")

    @app.get("/control", include_in_schema=False)
    async def control_page():
        page = (WEB / "control.html").read_text(encoding="utf8")
        return Response(page.replace("__VIEW_KEY__", access.view_login), media_type="text/html")

    @app.get("/avatar", include_in_schema=False)
    async def avatar_page():
        return FileResponse(WEB / "avatar.html", headers={"Cache-Control": "no-store"})

    @app.get("/vrm", include_in_schema=False)
    async def vrm_file():
        path = resolve_path(cfg.avatar.vrm)
        if not path.is_file():
            raise HTTPException(404, "VRM が見つかりません。")
        return FileResponse(path, media_type="model/gltf-binary", headers={"Cache-Control": "no-cache"})

    @app.get("/audio/{seg_id}.wav", include_in_schema=False)
    async def audio_file(seg_id: str):
        data = audio.get(seg_id)
        if data is None:
            raise HTTPException(404)
        return Response(data, media_type="audio/wav", headers={"Cache-Control": "no-store"})

    # ------------------------------------------------------------------ API
    @app.get("/api/avatar-config")
    async def avatar_config():
        a = cfg.avatar
        path = resolve_path(a.vrm)
        version = path.stat().st_mtime_ns if path.is_file() else 0
        return {
            "vrm_url": f"/vrm?v={version}" if path.is_file() else None,
            "vrm_path": path.name if path.is_file() else "",
            "shot": a.shot,
            "camera": a.camera,
            "background": a.background,
            "subtitles": a.subtitles,
            "show_comment": a.show_comment,
            "emotion_strength": a.emotion_strength,
            "emotion_hold": a.emotion_hold,
            "expression_map": a.expression_map,
            "lipsync_gain": a.lipsync_gain,
            "volume": a.volume,
            "look_at_camera": a.look_at_camera,
            "motion": a.motion,
            "gesture": studio.opt["gesture"],
            "idle_motion": a.get("idle_motion", "natural"),
            "lipsync_over_emotion": a.lipsync_over_emotion,
            "smooth_expressions": a.smooth_expressions,
            "stage": current_stage(),
            "character": cfg.character.name,
            "vmc": {k: (cfg.get("vmc") or {}).get(k) for k in ("bones", "axis", "smooth")},
            # 配信画面の大きさ（配信先の URL・キーはブラウザに渡さない）
            "stream": {"width": int(cfg.stream.width), "height": int(cfg.stream.height), "fps": int(cfg.stream.fps)},
        }

    @app.get("/api/status")
    async def status():
        return director.status()

    @app.post("/api/comment")
    async def post_comment(payload: dict = Body(...)):
        text = str(payload.get("text", "")).strip()
        if not text:
            raise HTTPException(400, "text が空です")
        director.add_comment(Comment(author=str(payload.get("author") or "テスト").strip(), text=text, platform="manual"))
        return {"ok": True}

    @app.get("/api/game")
    async def get_game():
        from .game import monitor_list

        return {**director.game.info(), "monitors": await asyncio.to_thread(monitor_list)}

    @app.post("/api/game")
    async def post_game(payload: dict = Body(default={})):
        """ゲーム実況: {"on": true/false, "title": ゲーム名, "source": screen|window|obs|file, "monitor": 1, "window": タイトルの一部,
        "obs_source": OBS のソース名, "interval": 秒, "role": watch|play, "player": 呼び方}"""
        keys = ("on", "title", "source", "monitor", "window", "obs_source", "interval", "role", "player", "file")
        r = director.game.update(**{k: payload.get(k) for k in keys if k in payload})
        if payload.get("on"):
            director.last_activity = time.monotonic() - director.game.interval + 3  # ON にしたら、すぐ（3 秒後に）1 回目
        director.wake.set()
        await hub.to_controls(r, remember=False)
        return r

    @app.post("/api/game/test")
    async def post_game_test():
        """いまの設定で画面を撮ってみる（AI には見せない。操作パネルのプレビュー用）"""
        from .game import CaptureError

        try:
            await director.game.capture()
        except CaptureError as e:
            r = {**director.game.info(), "error": str(e)}
            await hub.to_controls(r, remember=False)
            return r
        r = director.game.info()
        await hub.to_controls(r, remember=False)
        return r

    @app.post("/api/game/look")
    async def post_game_look():
        """いますぐ画面を見て話す"""
        if not director.game.on:
            raise HTTPException(400, "ゲーム実況が OFF です")
        director.jobs.append(Job("game", text="now"))
        director.wake.set()
        return {"ok": True}

    @app.get("/api/game/frame.jpg", include_in_schema=False)
    async def game_frame():
        """最後に撮ったゲームの画面（AI に見せたもの）"""
        if not director.game.last_jpeg:
            raise HTTPException(404)
        return Response(director.game.last_jpeg, media_type="image/jpeg", headers={"Cache-Control": "no-store"})

    @app.get("/api/vmc")
    async def get_vmc():
        return vmc.info()

    @app.post("/api/vmc")
    async def post_vmc(payload: dict = Body(default={})):
        """ハンドトラッキング（VMC）: {"enabled": true/false, "apply": "hands"|"upper"|"all", "mirror": true/false}"""
        r = await vmc.set(enabled=payload.get("enabled"), apply=payload.get("apply"), mirror=payload.get("mirror"))
        await hub.to_controls(r, remember=False)
        return r

    @app.get("/api/dummy")
    async def get_dummy():
        return dummy.info()

    @app.post("/api/dummy")
    async def post_dummy(payload: dict = Body(default={})):
        """ダミーコメント: {"enabled": true/false, "interval": 秒, "lines": [...] か改行区切りの文字列}"""
        r = dummy.update(enabled=payload.get("enabled"), interval=payload.get("interval"), lines=payload.get("lines"))
        await hub.to_controls(r, remember=False)
        return r

    @app.post("/api/external/comment")
    async def external_comment(payload: dict = Body(...)):
        """ブラウザ拡張機能などからコメントを受け取る。{"platform": "x", "via": "ws", "comments": [{"id", "author", "text"}]}"""
        if not cfg.chat.x.enabled:
            raise HTTPException(403)
        items = payload.get("comments")
        if not isinstance(items, list):
            items = [payload]
        n = xsrc.receive(items, platform=str(payload.get("platform") or "x")[:16], via=str(payload.get("via") or ""))
        if xsrc not in director.sources:
            # 設定で有効にしていなくても、届いたら状態表示に出して、状態の更新も始める
            director.sources.append(xsrc)
            background.append(asyncio.create_task(_guard(xsrc.run(), xsrc.name)))
            log.info("X のコメントを受け取りはじめました（ブラウザ拡張機能から）")
        return {"ok": True, "accepted": n}

    @app.post("/api/say")
    async def post_say(payload: dict = Body(...)):
        text = str(payload.get("text", "")).strip()
        if not text:
            raise HTTPException(400, "text が空です")
        emotion = str(payload.get("emotion") or "").strip()
        if emotion and not text.startswith("["):
            text = f"[{emotion}]{text}"
        director.say(text)
        return {"ok": True}

    @app.post("/api/instruct")
    async def post_instruct(payload: dict = Body(...)):
        text = str(payload.get("text", "")).strip()
        if not text:
            raise HTTPException(400, "text が空です")
        director.instruct(text)
        return {"ok": True}

    @app.post("/api/skip")
    async def post_skip():
        await director.skip()
        return {"ok": True}

    @app.post("/api/pause")
    async def post_pause(payload: dict = Body(default={})):
        director.set_paused(bool(payload.get("paused", not director.paused)))
        return {"ok": True, "paused": director.paused}

    @app.post("/api/idle")
    async def post_idle(payload: dict = Body(default={})):
        """{"enabled": bool} で ON/OFF、{"interval": 秒} で間隔、{"now": true} ですぐ雑談させる"""
        enabled = payload.get("enabled")
        if enabled is None and "interval" not in payload and not payload.get("now"):
            enabled = not director.idle_enabled  # 何も指定が無ければ ON/OFF 切り替え
        interval = payload.get("interval")
        director.set_idle(enabled=enabled, interval=float(interval) if interval is not None else None, now=bool(payload.get("now")))
        return {"ok": True, "idle_enabled": director.idle_enabled, "idle_interval": director.idle_interval}

    @app.post("/api/clear")
    async def post_clear():
        return {"ok": True, "cleared": director.clear_queue()}

    @app.post("/api/reset-history")
    async def post_reset_history():
        director.clear_history()
        return {"ok": True}

    @app.post("/api/emotion")
    async def post_emotion(payload: dict = Body(...)):
        emotion = str(payload.get("emotion") or "neutral")
        face = director.face_idx.get(str(payload.get("face") or "").lower())
        await hub.to_avatars({"type": "emotion", "emotion": face.emotion if face else emotion, "face": face.name if face else None})
        return {"ok": True}

    @app.get("/api/faces")
    async def get_faces():
        """モデルに追加した表情（AI が使える表情タグ）"""
        return {"faces": [{"name": f.name, "label": f.label, "emotion": f.emotion, "group": f.group} for f in director.faces], "model": Path(str(cfg.avatar.vrm)).name}

    @app.get("/api/tts/voices")
    async def get_voices():
        return tts.voice_info()

    @app.post("/api/tts/engine")
    async def post_tts_engine(payload: dict = Body(...)):
        """音声合成のエンジンを切り替える（sbv2 / irodori）。再起動すると config.yaml の設定に戻る"""
        ok = await tts.switch(str(payload.get("engine") or "auto"))
        info = tts.voice_info()
        await hub.to_controls({"type": "voice", **info}, remember=False)
        await hub.to_controls(director.status(), remember=False)
        if not ok:
            raise HTTPException(400, f"{info.get('engine')} につながりません: {tts.status}")
        return info

    @app.post("/api/tts/voice")
    async def post_voice(payload: dict = Body(...)):
        if not tts.models:
            await tts.check()
        if tts.engine == "silent":
            return tts.voice_info()
        ok = tts.set_voice(payload.get("model"), payload.get("speaker"), payload.get("style"))
        info = tts.voice_info()
        await hub.to_controls({"type": "voice", **info}, remember=False)
        await hub.to_controls(director.status(), remember=False)
        if not ok:
            raise HTTPException(400, "その声は使えません")
        return info

    @app.get("/api/backgrounds")
    async def list_backgrounds():
        paths = sorted((p for p in pictures.glob("*") if picture_id.fullmatch(p.name)),
                       key=lambda p: p.stat().st_mtime, reverse=True)
        return {"photos": [p.name for p in paths]}

    @app.get("/api/backgrounds/{name}")
    async def background_image(name: str):
        if not picture_id.fullmatch(name) or not (pictures / name).is_file():
            raise HTTPException(404)
        return FileResponse(pictures / name, headers={"Cache-Control": "private, max-age=86400"})

    def store_background(raw):
        try:
            with Image.open(io.BytesIO(raw), formats=["JPEG", "PNG", "WEBP"]) as im:
                if im.width * im.height > 32000000 or getattr(im, "is_animated", False):
                    raise ValueError()
                ext = {"JPEG":"jpg", "PNG":"png", "WEBP":"webp"}[im.format]
                im.verify()
            with Image.open(io.BytesIO(raw)) as im:
                im.load()
        except (ValueError, OSError, SyntaxError, Image.DecompressionBombError):
            raise HTTPException(400, "3200万画素以下の静止画（JPEG・PNG・WebP）を選んでください")
        name = hashlib.sha256(raw).hexdigest()[:32] + "." + ext
        pictures.mkdir(parents=True, exist_ok=True)
        path = pictures / name
        if not path.exists():
            path.write_bytes(raw)
        return name

    @app.post("/api/backgrounds")
    async def upload_background(request: Request):
        if request.headers.get("x-aituber") != "background":
            raise HTTPException(400)
        raw = bytearray()
        async for chunk in request.stream():
            if len(raw) + len(chunk) > 20 * 1024 * 1024:
                raise HTTPException(413, "20 MB以下の画像を選んでください")
            raw.extend(chunk)
        return {"photo": await asyncio.to_thread(store_background, raw)}

    @app.get("/api/stage")
    async def get_stage():
        return current_stage()

    @app.post("/api/stage")
    async def post_stage(payload: dict = Body(...)):
        changes = {k: v for k, v in payload.items() if k in STAGE_KEYS}
        updated = {**stage_override, **changes}
        preset = updated.get("preset", cfg.avatar.stage.preset)
        if not isinstance(preset, str) or preset not in presets:
            raise HTTPException(400, "背景の種類を確認してください")
        if "photo" in updated or preset == "photo":
            name = str(updated.get("photo", ""))
            if not picture_id.fullmatch(name) or not (pictures / name).is_file():
                raise HTTPException(400, "登録済みの画像を選んでください")
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", str(updated.get("color", "#ffe5ef"))):
            raise HTTPException(400, "背景色を確認してください")
        tmp = stage_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(updated, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(stage_path)
        stage_override.update(updated)
        await hub.broadcast({"type": "stage", "stage": current_stage()}, remember=False)
        return current_stage()

    # ------------------------------------------------------------------ カメラ・トリミング・透過文字（操作パネルから。画面は再読み込みしない）
    @app.get("/api/camera")
    async def get_camera():
        return camera_msg()

    @app.post("/api/camera")
    async def post_camera(payload: dict = Body(...)):
        cam = screen["camera"]
        msg_pose = None
        if payload.get("shot") in SHOTS:
            cam["shot"] = payload["shot"]
            auto_cam["last"] = time.time()  # 手で選んだら、自動切り替えの時計をはじめから
        if isinstance(payload.get("crop"), dict):
            c = payload["crop"]
            cam["crop"] = {"zoom": num(c.get("zoom"), 1, 1, 4), "x": num(c.get("x"), 0, -1, 1), "y": num(c.get("y"), 0, -1, 1)}
        if "motion" in payload:
            cam["motion"] = num(payload.get("motion"), 1, 0, 3)
            stage_override["camera_motion"] = cam["motion"]
        if "auto" in payload:
            cam["auto"] = bool(payload["auto"])
            auto_cam["last"] = time.time()
        if "interval" in payload:
            cam["interval"] = num(payload.get("interval"), 20, 5, 600)
        if isinstance(payload.get("shots"), list):
            cam["shots"] = [x for x in payload["shots"] if x in SHOTS] or cam["shots"]
        if payload.get("pose") in ("stand", "sit"):
            msg_pose = payload["pose"]
            stage_override["sit"] = msg_pose == "sit"  # 画面を開きなおしても同じに（再起動で config.yaml の値に戻る）
        save_screen()
        await hub.broadcast({**camera_msg(), "pose": msg_pose})
        return camera_msg()

    @app.get("/api/theme")
    async def get_theme():
        return theme_msg()

    @app.post("/api/theme")
    async def post_theme(payload: dict = Body(...)):
        """雑談のテーマを決める。用意したテーマ（themes.txt）ならその話題、ほかは AI に話題を考えてもらう"""
        if "ratio" in payload:
            director.theme_ratio = num(payload.get("ratio"), 0.75, 0, 1)
        if "theme" in payload:
            theme = str(payload.get("theme") or "").strip()[:60]
            topics: list[str] = []
            if theme in director.themes:
                topics = director.themes[theme]
            elif theme:
                topics = [str(t).strip() for t in payload.get("topics") or [] if str(t).strip()][:30]
                if not topics and llm.status == "OK":
                    try:
                        topics = await asyncio.wait_for(director.make_theme_topics(theme), timeout=90)
                    except Exception as e:
                        log.warning("テーマの話題を作れませんでした（テーマ名だけで話します）: %s", e)
                    if topics:
                        log.info("テーマ「%s」の話題を作りました: %s", theme, " / ".join(topics))
            director.set_theme(theme, topics)
            save_talk()
        msg = theme_msg()
        await hub.broadcast(msg)
        return msg

    @app.get("/api/texts")
    async def get_texts():
        return texts_msg()

    @app.post("/api/texts")
    async def post_texts(payload: dict = Body(...)):
        items = payload.get("items")
        if not isinstance(items, list):
            raise HTTPException(400, "items がありません")
        screen["texts"] = [clean_text_item(it, i) for i, it in enumerate(items) if isinstance(it, dict)][:16]
        save_screen()
        await hub.broadcast(texts_msg())
        return texts_msg()

    @app.post("/api/reload")
    async def post_reload():
        director.load_prompt()
        n = ng.reload()
        ok = tts.engine != "silent" and await tts.ensure_running() and await tts.check()
        if llm.status != "OK":
            await llm.prepare()
        await hub.to_avatars({"type": "reload"})
        await hub.to_controls({"type": "voice", **tts.voice_info()}, remember=False)
        log.info("キャラ設定・NGワード（%d件）を再読み込みしました。TTS: %s", n, "OK" if ok else tts.status)
        return {"ok": True}

    # ------------------------------------------------------------------ OBS なしの配信
    def base_url() -> str:
        host = "127.0.0.1" if cfg.server.host in ("0.0.0.0", "::") else cfg.server.host
        return f"http://{host}:{cfg.server.port}"

    @app.get("/api/stream")
    async def get_stream():
        return streamer.status()

    @app.post("/api/stream/window")
    async def stream_window():
        try:
            r = await asyncio.to_thread(streamer.open_window, base_url())
        except Exception as e:
            raise HTTPException(400, str(e))
        return {"ok": True, "result": r}

    @app.post("/api/stream/start")
    async def stream_start(payload: dict = Body(default={})):
        return await launch_stream(payload)

    async def launch_stream(payload,scheduled=False):
        if not scheduled and studio.schedule:
            raise HTTPException(409,"先に予約を解除してください。")
        if payload.get("mode")!="record" and payload.get("confirmed") is not True:
            raise HTTPException(400,"配信先を確認してください。")
        mode = "record" if payload.get("mode") == "record" else "stream"
        if not streamer.out_windows:
            # 配信画面が開いていなければ開いて、つながるのを待つ
            try:
                await asyncio.to_thread(streamer.open_window, base_url())
            except Exception as e:
                raise HTTPException(400, str(e))
            for _ in range(60):
                await asyncio.sleep(0.5)
                if streamer.out_windows:
                    await asyncio.sleep(2.0)  # モデルの読み込みを少し待つ
                    break
        try:
            await streamer.start(mode)
        except Exception as e:
            raise HTTPException(400, str(e))
        return streamer.status()

    @app.post("/api/stream/stop")
    async def stream_stop():
        await streamer.stop()
        return streamer.status()

    # ------------------------------------------------------------------ シーン（まもなく開始・休憩中・おわり）
    def scene_texts() -> dict:
        sc = cfg.scenes
        out = {}
        for name in ("starting", "break", "ending"):
            d = dict(sc.get(name) or {})
            out[name] = {k: d.get(k) for k in ("label", "title", "message", "hide_avatar")}
        return out

    def scene_msg() -> dict:
        return {
            "type": "scene", "name": scene["name"], "message": scene["message"], "until": scene["until"], "since": scene["since"],
            "pending": scene["pending"], "stream_title": scene.get("stream_title", cfg.scenes.stream_title or ""), "texts": scene_texts(),
            "now": time.time(),
        }

    async def apply_scene(name: str) -> None:
        prev = scene["name"]
        scene["name"] = name
        scene["since"] = time.time()
        scene["pending"] = None
        if name == "live":
            if scene["paused_by_scene"]:
                scene["paused_by_scene"] = False
                director.set_paused(False)
        else:
            if not director.paused:
                scene["paused_by_scene"] = True
                director.set_paused(True)
            if name in ("starting", "break"):
                await director.skip()
            # 待機・休憩・おわりの画面では BGM を流す（設定でオフにもできる）
            if (cfg.scenes.get(name) or {}).get("bgm", True) and not bgm["playing"] and bgm_tracks():
                await bgm_play(None)
        log.info("シーン: %s → %s", SCENE_LABEL.get(prev, prev), SCENE_LABEL.get(name, name))
        await hub.broadcast(scene_msg())

    async def wait_turn(timeout: float = 60) -> None:
        """いま頼んだ「あいさつ」を話し終えるまで待つ"""
        t0 = time.monotonic()
        while director.jobs and time.monotonic() - t0 < timeout:
            await asyncio.sleep(0.3)
        await asyncio.sleep(0.5)
        while (director.current is not None or director.state != "idle") and time.monotonic() - t0 < timeout:
            await asyncio.sleep(0.3)
        await asyncio.sleep(1.2)

    @app.get("/api/scene")
    async def get_scene():
        return scene_msg()

    @app.post("/api/scene")
    async def post_scene(payload: dict = Body(...)):
        name = str(payload.get("name", "live"))
        if name not in SCENES:
            raise HTTPException(400, "シーンは live / starting / break / ending のどれかです")
        if "message" in payload:
            scene["message"] = str(payload.get("message") or "")[:120]
        if "stream_title" in payload:
            scene["stream_title"] = str(payload.get("stream_title") or "")[:80]
        minutes = payload.get("minutes")
        if name == "starting":
            scene["until"] = time.time() + float(minutes) * 60 if minutes not in (None, "", 0, "0") else None
        prev = scene["name"]
        llm_ok = llm.status == "OK"
        if name == "ending" and payload.get("farewell", (cfg.scenes.ending or {}).get("farewell", True)) and prev != "ending" and llm_ok:
            # お礼のあいさつをしてから、おわりの画面へ
            scene["pending"] = "ending"
            await hub.broadcast(scene_msg())
            director.instruct(str(cfg.scenes.farewell_prompt))

            async def later() -> None:
                await wait_turn()
                if scene["pending"] == "ending":
                    await apply_scene("ending")

            background.append(asyncio.create_task(later()))
            return {"ok": True, "pending": "ending"}
        await apply_scene(name)
        if name == "live" and prev == "starting" and payload.get("greet", (cfg.scenes.live or {}).get("greet", True)) and llm_ok:
            await asyncio.sleep(1.2)  # 画面が切り替わってから話しはじめる
            director.instruct(str(cfg.scenes.greet_prompt))
        return {"ok": True}

    # ------------------------------------------------------------------ BGM
    BGM_EXTS = (".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac", ".opus")

    def bgm_tracks() -> list[str]:
        return sorted(p.name for p in bgm_dir.iterdir() if p.is_file() and p.suffix.lower() in BGM_EXTS)

    def bgm_msg() -> dict:
        return {"type": "bgm", **{k: v for k, v in bgm.items() if k != "order"}, "tracks": bgm_tracks(), "dir": str(bgm_dir)}

    async def bgm_play(track: str | None) -> None:
        tracks = bgm_tracks()
        if not tracks:
            raise HTTPException(400, f"BGM がありません。{bgm_dir} に mp3 や wav を入れてください")
        if track and track not in tracks:
            raise HTTPException(404, "その曲が見つかりません")
        if not track:
            track = bgm_pick(tracks)
        bgm.update(playing=True, track=track, started=time.time())
        log.info("BGM: %s", track)
        await hub.broadcast(bgm_msg())

    def bgm_pick(tracks: list[str]) -> str:
        if not bgm["shuffle"]:
            cur = bgm["track"]
            return tracks[(tracks.index(cur) + 1) % len(tracks)] if cur in tracks else tracks[0]
        import random

        if not bgm["order"]:
            bgm["order"] = random.sample(tracks, len(tracks))
            if len(tracks) > 1 and bgm["order"][0] == bgm["track"]:
                bgm["order"].append(bgm["order"].pop(0))
        nxt = bgm["order"].pop(0)
        return nxt if nxt in tracks else tracks[0]

    async def bgm_next() -> None:
        tracks = bgm_tracks()
        if not tracks:
            bgm.update(playing=False, track=None)
            await hub.broadcast(bgm_msg())
            return
        await bgm_play(bgm_pick(tracks))

    @app.get("/api/bgm")
    async def get_bgm():
        return bgm_msg()

    @app.post("/api/bgm")
    async def post_bgm(payload: dict = Body(default={})):
        action = str(payload.get("action") or "set")
        for k in ("volume", "live_volume", "duck"):
            if k in payload:
                bgm[k] = max(0.0, min(1.0, float(payload[k])))
        if "shuffle" in payload:
            bgm["shuffle"] = bool(payload["shuffle"])
            bgm["order"] = []
        if action == "play":
            await bgm_play(payload.get("track") or None)
            return bgm_msg()
        if action == "next":
            await bgm_next()
            return bgm_msg()
        if action == "stop":
            bgm.update(playing=False)
            log.info("BGM を止めました")
        await hub.broadcast(bgm_msg())
        return bgm_msg()

    # ------------------------------------------------------------------ WebSocket
    @app.websocket("/ws/avatar")
    async def ws_avatar(ws: WebSocket):
        if not access.websocket(ws):
            await ws.close(code=1008)
            return
        await ws.accept()
        client = AvatarClient(ws=ws, audio=ws.query_params.get("audio", "1") != "0", out=ws.query_params.get("out") == "1")
        if hub.avatar_count == 0:
            director.last_activity = time.monotonic()  # 画面を開いた直後にいきなり雑談を始めない
        hub.add_avatar(client)
        await hub.to_controls(director.status(), remember=False)
        await hub._send(ws, json.dumps({"type": "hello", "boot": BOOT_ID}))
        # いまのシーン・BGM・配信の状態を伝える（あとから開いた画面もそろうように）
        for m in (scene_msg(), bgm_msg(), streamer.status(), camera_msg(), texts_msg()):
            await hub._send(ws, json.dumps(m, ensure_ascii=False))
        if client.out:
            await hub.to_controls(streamer.status(), remember=False)
        try:
            while True:
                msg = json.loads(await ws.receive_text())
                if msg.get("type") == "ready":
                    client.audio = bool(msg.get("audio", client.audio))
                if msg.get("type") == "bgm_ended":
                    if bgm["playing"] and msg.get("track") == bgm["track"] and time.time() - bgm["started"] > 2:
                        await bgm_next()
                    continue
                if msg.get("type") == "bgm_error":
                    log.warning("BGM を再生できませんでした: %s", msg.get("track"))
                    if bgm["playing"] and msg.get("track") == bgm["track"] and time.time() - bgm["started"] > 2:
                        await bgm_next()
                    continue
                director.on_avatar_event(msg)
        except (WebSocketDisconnect, RuntimeError):
            pass
        except Exception as e:
            log.debug("avatar ws error: %s", e)
        finally:
            hub.remove_avatar(ws)
            if hub.avatar_count == 0:
                director.on_avatars_gone()
            await hub.to_controls(director.status(), remember=False)
            if client.out:
                await hub.to_controls(streamer.status(), remember=False)

    @app.websocket("/ws/stream")
    async def ws_stream(ws: WebSocket):
        if not access.websocket(ws):
            await ws.close(code=1008)
            return
        await ws.accept()
        await streamer.handle_ws(ws)

    @app.websocket("/ws/control")
    async def ws_control(ws: WebSocket):
        if not access.websocket(ws):
            await ws.close(code=1008)
            return
        await ws.accept()
        hub.add_control(ws)
        try:
            await ws.send_text(json.dumps({"type": "history", "logs": list(hub.recent_logs), "events": list(hub.recent_events)}, ensure_ascii=False))
            await ws.send_text(json.dumps(director.status(), ensure_ascii=False))
            for m in (scene_msg(), bgm_msg(), streamer.status(), camera_msg(), texts_msg(), theme_msg(), dummy.info(), vmc.info(), director.game.info()):
                await ws.send_text(json.dumps(m, ensure_ascii=False))
            while True:
                await ws.receive_text()  # 受信は使わない（操作は REST API）
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            hub.remove_control(ws)

    studio.attach(app,director,library,streamer,launch_stream,current_stage,post_stage,activate)
    return app


async def _guard(coro, name: str) -> None:
    try:
        await coro
    except asyncio.CancelledError:
        raise
    except Exception:
        logging.getLogger(name).exception("%s が停止しました", name)

