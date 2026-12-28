"""設定ファイル (config.yaml) の読み込み。未指定の項目は DEFAULTS で補う。"""

from __future__ import annotations

import copy
import os
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parent.parent

DEFAULTS: dict[str, Any] = {
    "server": {"host": "127.0.0.1", "port": 8876},
    "character": {
        "name": "アイ",
        "prompt_file": "character/prompt.md",
    },
    "llm": {
        # anthropic | openai | dummy
        "provider": "dummy",
        "model": "claude-haiku-4-5-20251001",
        "api_key": "",
        "base_url": "",
        "temperature": None,
        "max_tokens": 400,
        "history_turns": 8,
        "timeout": 60,
        "no_think": "auto",
        "num_ctx": 8192,
        "keep_alive": "30m",
    },
    "tts": {
        "engine": "silent",  # auto（Irodori-TTS をセットアップ済みなら Irodori）| sbv2 | irodori
        "fast_start": "auto",  # 返事の最初の文を読点で短く切って早く話しはじめる（auto: Irodori のとき）
        "irodori": {
            "url": "http://127.0.0.1:5066",
            "launch": "tools/irodori/start_irodori.bat",
            "voice": "",  # 声の名前（tools/irodori/voices のファイル名）。空ならサーバーのいつもの声
            "style": "Neutral",
            "params": {},  # length: 1.0（大きいほどゆっくり）など
            "emotion_styles": {},
            "emotion_emoji": "off",  # 感情を絵文字で声に付ける: off / start / end（end は文の終わりに「ひゃー」などが入りやすい）
        },
        "api": "auto",
        "url": "http://127.0.0.1:5000",
        "launch": "",
        "launch_timeout": 180,
        "model_name": "",
        "model_id": 0,
        "speaker_name": "",
        "speaker_id": 0,
        "style": "Neutral",
        "language": "JP",
        "params": {},
        "emotion_styles": {},
        "max_chars": 100,
        "timeout": 30,
        "warmup": True,
    },
    "chat": {
        "youtube": {
            "enabled": False,
            "api_key": "",
            "video": "",
            "mode": "stream",
            "poll_interval": 6,
        },
        "twitch": {"enabled": False, "channel": ""},
        "x": {"enabled": False},  # X ライブ（ブラウザ拡張機能 extensions/x-chat-bridge から受け取る）
    },
    "director": {
        "comments_per_turn": 1,
        "pick": "newest",
        "max_queue": 30,
        "max_comment_age": 90,
        "max_comment_chars": 150,
        "ignore_prefixes": ["#", "＃"],
        "ignore_users": [],
        "superchat_first": True,
        "idle_talk": False,
        "idle_after": 20,
        "idle_interval": 8,
        "idle_chain": 1,
        "idle_topics_file": "character/topics.txt",
        "themes_file": "character/themes.txt",  # 雑談のテーマ（[テーマ名] の下に話題）。操作パネルの「雑談のテーマ」で選ぶ
        "theme": "",  # 起動したときのテーマ（空でテーマなし。操作パネルで選んだテーマは data/talk.json に残る）
        "theme_ratio": 0.75,  # テーマがあるとき、雑談の話題をテーマから選ぶ割合（残りはいつもの話題）
        "idle_topics": [],
        "avoid_repeat": True,
        "repeat_window": 40,
        "recent_in_prompt": 8,
        "turn_gap": 0.8,
    },
    "filter": {"ng_words_file": "filters/ng_words.txt", "ng_words": []},
    # ゲーム実況: ゲームの画面をときどき撮って AI に見せ、キャラが画面を見て話す（README「ゲーム実況」）
    "game": {
        "title": "",  # ゲーム名（操作パネルで変えられる）
        "source": "screen",  # 画面の取り方: screen（モニター）| window（ウィンドウ）| obs（OBS のソース）
        "monitor": 1,  # screen のとき: 何番目のモニターか（1 がメイン）
        "window": "",  # window のとき: ウィンドウのタイトルの一部
        "obs": {"url": "ws://127.0.0.1:4455", "password": "", "source": ""},  # obs のとき（OBS の「ツール → WebSocket サーバー設定」）
        "interval": 20,  # 何秒ごとに画面を見て話すか
        "role": "watch",  # watch: プレイヤーをとなりで見て実況 / play: キャラが自分で遊んでいるていで
        "player": "プレイヤー",  # watch のとき、プレイヤー（配信者）の呼び方
        "image_width": 960,  # AI に見せる画面の大きさ（横のドット数）
        "see_on_reply": True,  # コメントに答えるときも画面を見る
        "min_change": 2.5,  # 画面がこれより変わっていなければ、実況のかわりに雑談（0〜255）
    },
    # ハンドトラッキング: VMC プロトコルでモーションを受け取る（Webcam Motion Capture など。README「ハンドトラッキング」）
    "vmc": {
        "enabled": False,
        "host": "127.0.0.1",  # ほかの PC から受け取るなら 0.0.0.0
        "port": 39539,  # 送り側の「外部アプリに送信」の送信先ポート（VMC の標準は 39539）
        "apply": "hands",  # 動かす場所: hands（手と腕）| upper（上半身も）| all（全身）
        "mirror": False,  # 左右を入れかえる（鏡のように動かしたいとき）
        "bones": "raw",  # 受け取る回転の種類: raw（モデルのボーンそのまま。VMC の標準）| normalized
        "axis": "auto",  # Unity の座標からの直し方: auto | x | z（手の向きがおかしいときだけ変える）
        "smooth": 0.5,  # なめらかさ（0〜1。大きいほどなめらかで、少し遅れる）
        "rate": 30,  # アバター画面へ送る回数（1 秒あたり）
    },
    # OBS なしで配信・録画する（操作パネルの「配信」）
    "stream": {
        "url": "",  # 配信サーバーの URL（X の「サーバー URL」。rtmp:// か rtmps://）
        "key": "",  # ストリームキー（人に見せない）
        "width": 1920,
        "height": 1080,
        "fps": 30,
        "bitrate": 6000,  # 映像の画質（kbps）
        "audio_bitrate": 128,  # X は 128kbps まで
        "keyframe_sec": 3,  # X のおすすめは 3 秒ごと
        "encoder": "auto",  # auto | nvenc | qsv | amf | x264
        "x264_preset": "veryfast",
        "record": True,  # 配信と同時に録画する
        "record_dir": "recordings",
        "max_retries": 10,  # 切れたときにつなぎ直す回数
        "ffmpeg": "",  # 空なら自動（PATH → imageio-ffmpeg）
        "browser": "",  # 配信画面を開くブラウザ（空なら Chrome / Edge を自動で探す）
        "browser_args": [],
    },
    # 待機・休憩・おわりの画面
    "scenes": {
        "stream_title": "",  # 「まもなく開始」の画面に出す今日の配信タイトル
        "starting": {"label": "STARTING SOON", "title": "まもなく配信開始", "message": "ゆっくり待っててね", "hide_avatar": True, "bgm": True},
        "break": {"label": "BREAK TIME", "title": "休憩中", "message": "すぐ戻ります", "hide_avatar": True, "bgm": True},
        "ending": {"label": "THANK YOU FOR WATCHING", "title": "ご視聴ありがとうございました", "message": "またね！", "hide_avatar": False, "bgm": True, "farewell": True},
        "live": {"greet": True},
        "greet_prompt": "（配信が始まりました。見に来てくれた人に、配信開始のあいさつを短く元気にしてください）",
        "farewell_prompt": "（そろそろ配信を終わります。見てくれた人にお礼を言って、またねと短くあいさつしてください）",
    },
    # BGM（bgm フォルダの mp3 / wav / ogg / m4a）
    "bgm": {
        "dir": "bgm",
        "volume": 0.5,  # 待機・休憩・おわりの画面での音量
        "live_volume": 0.12,  # 配信中の音量（0 で配信中は流さない）
        "duck": 0.4,  # しゃべっている間は、配信中の音量をこの倍率に下げる
        "shuffle": True,
    },
    "avatar": {
        "vrm": "models/avatar.vrm",
        "shot": "bust",
        "camera": {"offset_x": 0.0, "offset_y": 0.0, "zoom": 1.0, "fov": 30, "manual": None},
        "background": "transparent",
        "subtitles": True,
        "show_comment": True,
        "emotion_strength": 0.8,
        "emotion_hold": 2.5,
        "expression_map": {},
        "faces": "auto",  # モデルに追加した表情を AI に使わせる（auto / false / {表情名: 説明}）
        "lipsync_gain": 1.0,
        "volume": 1.0,
        "look_at_camera": True,
        "motion": 1.0,
        "idle_motion": "natural",  # natural（重心移動・腕のポーズ・話すときの身ぶり）| simple（上半身だけ少し動く）
        # カメラの自動切り替え（全身・ひざ上・上半身・バストアップを順に。操作パネルでも切り替えられます）
        "auto_camera": {"enabled": False, "interval": 20, "shots": ["full", "knee", "upper", "bust"]},
        "lipsync_over_emotion": True,
        "smooth_expressions": "auto",
        "stage": {
            "preset": "none",
            "title": "",
            "image": "",
            "accent": "",
            "accent2": "",
            "reactive": True,
            "particles": True,
            "sit": True,
            "desk": False,
            "camera_motion": 1.0,
        },
    },
}


class Cfg(dict):
    """dict を属性アクセス (cfg.llm.model) でも読めるようにしたもの。"""

    def __getattr__(self, key: str) -> Any:
        try:
            return self[key]
        except KeyError as e:
            raise AttributeError(key) from e

    def __setattr__(self, key: str, value: Any) -> None:
        self[key] = value


def _wrap(obj: Any) -> Any:
    if isinstance(obj, dict):
        return Cfg({k: _wrap(v) for k, v in obj.items()})
    if isinstance(obj, list):
        return [_wrap(v) for v in obj]
    return obj


def _deep_merge(base: dict, over: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in (over or {}).items():
        if v is None and k in out:
            # 「emotion_styles:」のように中身が空（コメントだけ）の項目は既定値のままにする
            continue
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def resolve_path(p: str | os.PathLike) -> Path:
    path = Path(p)
    return path if path.is_absolute() else (ROOT / path)


def load_config(path: str | os.PathLike | None = None) -> Cfg:
    cfg_path = resolve_path(path or "config.yaml")
    user: dict = {}
    if cfg_path.exists():
        with open(cfg_path, encoding="utf-8") as f:
            user = yaml.safe_load(f) or {}
    merged = _deep_merge(DEFAULTS, user)

    # APIキーは空なら環境変数から
    llm = merged["llm"]
    if not llm.get("api_key"):
        env = {"anthropic": "ANTHROPIC_API_KEY", "openai": "OPENAI_API_KEY"}.get(llm.get("provider", ""))
        if env and not (llm.get("provider") == "openai" and llm.get("base_url")):
            llm["api_key"] = os.environ.get(env, "")
    yt = merged["chat"]["youtube"]
    if not yt.get("api_key"):
        yt["api_key"] = os.environ.get("YOUTUBE_API_KEY", "")

    if not merged["stream"].get("key"):
        merged["stream"]["key"] = os.environ.get("AITUBER_STREAM_KEY", "")
    cfg = _wrap(merged)
    cfg["_path"] = str(cfg_path)
    cfg["_exists"] = cfg_path.exists()
    return cfg
