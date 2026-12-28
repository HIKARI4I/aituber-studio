"""OBS なしで配信・録画する。

しくみ:
  配信画面（ブラウザのウィンドウ /avatar?out=1）が、画面と音をまとめて動画にして（MediaRecorder）、
  WebSocket /ws/stream でこのサーバーに送る → ffmpeg が X などの配信サーバー（RTMP）へ送る・録画ファイルに書く。
  配信のキーはこのサーバーの中だけで使い、ブラウザには渡さない。
"""

from __future__ import annotations

import asyncio
import glob
import logging
import os
import queue
import re
import shutil
import subprocess
import sys
import threading
import time
from collections import deque
from datetime import datetime
from pathlib import Path

from .config import ROOT, resolve_path

log = logging.getLogger("stream")

# 映像の変換（エンコーダー）: 使えるものを上から順に試す
ENCODERS = {
    "nvenc": "h264_nvenc",  # NVIDIA のグラボ
    "qsv": "h264_qsv",  # Intel の内蔵グラフィック
    "amf": "h264_amf",  # AMD のグラボ
    "x264": "libx264",  # CPU（どの PC でも動くが重い）
}
ENCODER_LABEL = {"h264_nvenc": "NVIDIA (NVENC)", "h264_qsv": "Intel (QSV)", "h264_amf": "AMD (AMF)", "libx264": "CPU (x264)"}

# この秒数たっても次へ進まなければ「つながらない」とみなす
STALL_INPUT_SEC = 30  # 配信画面の映像を受け取って読み取るまで
STALL_SEC = 20  # 配信サーバーにつながって送りはじめるまで
STALL_RUN_SEC = 12  # 送っている途中で、映像がこの秒数進まなければ止まったとみなす
# ffmpeg のログの行の頭: [tee @ 0000...] [error] のような印
_FF_LEVEL = re.compile(r"^((?:\[[^\]]*\]\s*)*?)\[(trace|debug|verbose|info|warning|error|fatal|panic)\]\s?(.*)$")


def find_ffmpeg(pref: str = "") -> str | None:
    if pref:
        p = resolve_path(pref)
        return str(p) if p.exists() else None
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg  # pip install imageio-ffmpeg（ffmpeg 本体が入っている）

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def find_browser(pref: str = "") -> str | None:
    if pref:
        return pref if Path(pref).exists() or shutil.which(pref) else None
    cands: list[str] = []
    if sys.platform == "win32":
        pf = os.environ.get("ProgramFiles", r"C:\Program Files")
        pf86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
        lad = os.environ.get("LOCALAPPDATA", "")
        cands += [
            rf"{pf}\Google\Chrome\Application\chrome.exe",
            rf"{pf86}\Google\Chrome\Application\chrome.exe",
            rf"{lad}\Google\Chrome\Application\chrome.exe",
            rf"{pf86}\Microsoft\Edge\Application\msedge.exe",
            rf"{pf}\Microsoft\Edge\Application\msedge.exe",
        ]
    elif sys.platform == "darwin":
        cands += ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"]
    else:
        for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"):
            w = shutil.which(name)
            if w:
                cands.append(w)
        base = os.environ.get("PLAYWRIGHT_BROWSERS_PATH", os.path.expanduser("~/.cache/ms-playwright"))
        cands += sorted(glob.glob(os.path.join(base, "chromium-*", "chrome-linux*", "chrome")), reverse=True)
    return next((c for c in cands if c and Path(c).exists()), None)


def _hidden() -> dict:
    """Windows で ffmpeg の黒いウィンドウを出さない"""
    if sys.platform == "win32":
        return {"creationflags": 0x08000000}  # CREATE_NO_WINDOW
    return {}


class Streamer:
    def __init__(self, cfg, hub, on_change=None) -> None:
        self.cfg = cfg
        self.hub = hub
        self.on_change = on_change
        self.state = "idle"  # idle | starting | live | reconnecting | stopping
        self.mode: str | None = None  # stream（配信＋録画）| record（録画だけ）
        self.error = ""
        self.started_at: float | None = None
        self.stats: dict = {}
        self.encoder: str | None = None
        self.encoder_checked = False
        self.record_path: str | None = None
        self.record_files: list[str] = []
        self.session = 0
        self.part = 0
        self.retries = 0
        self.proc: subprocess.Popen | None = None
        self.q: queue.Queue | None = None
        self.tail: deque[str] = deque(maxlen=40)
        self.rtmp_failed = False
        self.window: subprocess.Popen | None = None
        self.bytes_in = 0
        # いまどこまで進んだか: wait_input（配信画面の映像を待っている）→ wait_server（配信サーバーにつないでいる）→ sending（送っている）
        self.phase = ""
        self.stall = ""  # 途中で止まっていたときの理由
        self.conn_bytes = 0
        self.spawned_at = 0.0
        self.phase_at = 0.0
        self.frames = 0  # ffmpeg が書き出したコマ数
        self.frames_at = 0.0  # コマ数が最後に増えた時刻
        self.bytes_at = 0.0  # 配信画面から最後に映像が届いた時刻
        self.out_stat: dict = {}  # 配信画面からの報告（隠れていないか・描けているか）
        self._ff_lines = 0
        self._stop_requested = False
        self._lock = threading.Lock()

    # ------------------------------------------------------------------ 状態
    @property
    def scfg(self):
        return self.cfg.stream

    @property
    def out_windows(self) -> int:
        return sum(1 for a in self.hub.avatars if getattr(a, "out", False))

    def _out_kbps(self):
        """送っている画質（tee で2か所に出すと ffmpeg が bitrate を出さないので、録画ファイルの増え方から計る）"""
        kb = self.stats.get("kbps")
        if kb:
            return kb
        path = self.record_path
        if not path or self.state != "live":
            return None
        try:
            size = os.path.getsize(path)
        except OSError:
            return None
        now = time.time()
        hist = self._size_hist = [h for h in getattr(self, "_size_hist", []) if now - h[0] < 6 and h[2] == path] + [(now, size, path)]
        if len(hist) < 2 or hist[-1][0] - hist[0][0] < 2:
            return None
        return round((hist[-1][1] - hist[0][1]) * 8 / (hist[-1][0] - hist[0][0]) / 1000)

    def status(self) -> dict:
        s = self.scfg
        return {
            "type": "stream",
            "state": self.state,
            "mode": self.mode,
            "error": self.error,
            "elapsed": round(time.time() - self.started_at) if self.started_at else 0,
            "phase": self.phase,
            "out_hidden": bool(self.out_stat.get("hidden")) and self.state == "live",
            "fps": self.stats.get("fps"),
            "kbps": self._out_kbps(),
            "speed": self.stats.get("speed"),
            "encoder": ENCODER_LABEL.get(self.encoder or "", self.encoder),
            "record": self.record_path and Path(self.record_path).name,
            "record_dir": str(resolve_path(s.record_dir)),
            "windows": self.out_windows,
            "has_target": bool(str(s.url or "").strip() and str(s.key or "").strip()),
            "target_host": _host(str(s.url or "")),
            "ffmpeg": bool(find_ffmpeg(str(s.ffmpeg or ""))),
            "size": f"{int(s.width)}x{int(s.height)}",
            "fps_target": int(s.fps),
        }

    def _changed(self) -> None:
        if self.on_change:
            self.on_change()

    # ------------------------------------------------------------------ 配信画面（ブラウザのウィンドウ）
    def open_window(self, base_url: str) -> str:
        if self.window and self.window.poll() is None and self.out_windows:
            return "already"
        exe = find_browser(str(self.scfg.browser or ""))
        if not exe:
            raise RuntimeError("Chrome か Edge が見つかりません。config.yaml の stream.browser にブラウザの場所を書いてください")
        profile = ROOT / ".stream-browser"  # いつものブラウザとは別のプロファイル（設定やログインを混ぜない）
        profile.mkdir(exist_ok=True)
        args = [
            exe,
            f"--app={base_url}/avatar?out=1#access={self.output_login}",
            f"--user-data-dir={profile}",
            "--window-size=1000,620",
            "--no-first-run",
            "--no-default-browser-check",
            "--autoplay-policy=no-user-gesture-required",
            # ほかのウィンドウに隠れても、描くのをやめない（配信が止まらないように）
            "--disable-features=CalculateNativeWinOcclusion",
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            "--disable-background-timer-throttling",
            "--hide-crash-restore-bubble",
            *[str(a) for a in (self.scfg.browser_args or [])],
        ]
        self.window = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        log.info("配信画面を開きました（%s）", Path(exe).name)
        return "opened"

    # ------------------------------------------------------------------ エンコーダーを選ぶ
    def _detect_encoder(self, ff: str) -> str:
        pref = str(self.scfg.encoder or "auto").lower()
        order = [ENCODERS[pref]] if pref in ENCODERS else list(ENCODERS.values())
        if "libx264" not in order:
            order.append("libx264")
        for enc in order:
            try:
                r = subprocess.run(
                    [ff, "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=640x360:r=30", "-frames:v", "8", "-c:v", enc, "-f", "null", "-"],
                    capture_output=True, timeout=20, **_hidden(),
                )
                if r.returncode == 0:
                    return enc
            except Exception:
                pass
        return "libx264"

    async def ensure_encoder(self) -> str:
        ff = find_ffmpeg(str(self.scfg.ffmpeg or ""))
        if not ff:
            raise RuntimeError("ffmpeg が見つかりません。start.bat を起動し直すと自動で入ります（または pip install imageio-ffmpeg）")
        if not self.encoder_checked:
            self.encoder = await asyncio.to_thread(self._detect_encoder, ff)
            self.encoder_checked = True
            log.info("映像の変換: %s", ENCODER_LABEL.get(self.encoder, self.encoder))
        return ff

    # ------------------------------------------------------------------ 開始・停止
    async def start(self, mode: str) -> None:
        if self.state not in ("idle",):
            raise RuntimeError("もう配信（録画）中です")
        s = self.scfg
        if mode == "stream" and not (str(s.url or "").strip() and str(s.key or "").strip()):
            raise RuntimeError("配信先が設定されていません。config.yaml の stream: に url と key を書いてください")
        if not self.out_windows:
            raise RuntimeError("配信画面が開いていません。「配信画面を開く」を押してください")
        await self.ensure_encoder()
        self.mode = mode
        self.error = ""
        self.stats = {}
        self.part = 0
        self.retries = 0
        self.record_files = []
        self.started_at = None
        self._stop_requested = False
        self.session += 1
        self.state = "starting"
        log.info("%sを始めます（%s・%sfps・%skbps）", "配信" if mode == "stream" else "録画", f"{int(s.width)}x{int(s.height)}", int(s.fps), int(s.bitrate))
        await self._tell_window("start")
        self._changed()

    async def stop(self) -> None:
        if self.state == "idle":
            return
        self._stop_requested = True
        self.state = "stopping"
        self._changed()
        await self._tell_window("stop")
        # 画面から最後のデータが届くのを少し待ってから閉じる
        for _ in range(40):
            if self.proc is None:
                break
            await asyncio.sleep(0.25)
        self._close_ffmpeg()
        self._finish("停止しました")

    def _finish(self, why: str) -> None:
        if self.state == "idle":
            return
        dur = time.time() - self.started_at if self.started_at else 0
        files = ", ".join(Path(f).name for f in self.record_files if _size(f) > 0) or "なし"
        log.info("%s（%d分%02d秒・録画: %s）", why, dur // 60, dur % 60, files)
        self.state = "idle"
        self.phase = ""
        self.mode = None
        self.started_at = None
        self.stats = {}
        self._changed()

    async def _tell_window(self, action: str) -> None:
        s = self.scfg
        msg = {
            "type": "stream",
            "action": action,
            "session": self.session,
            "fps": int(s.fps),
            "vbps": int(s.bitrate) * 1000 * 2,  # 画面→サーバーは高めの画質で送って、ffmpeg で配信用に変換する
            "width": int(s.width),
            "height": int(s.height),
        }
        targets = [a for a in self.hub.avatars if getattr(a, "out", False)]
        if action == "start":
            targets = targets[-1:]  # 配信画面が2つ開いていたら、最後に開いたほうだけ
        for a in targets:
            await self.hub._send(a.ws, _json(msg))

    # ------------------------------------------------------------------ ffmpeg
    def _outputs(self) -> tuple[list[str], str | None]:
        s = self.scfg
        outs: list[str] = []
        rec = None
        if self.mode == "record" or s.record:
            d = resolve_path(s.record_dir)
            d.mkdir(parents=True, exist_ok=True)
            stamp = datetime.now().strftime("%Y-%m-%d_%H%M%S")
            rec = str(d / f"{stamp}{'_' + str(self.part + 1) if self.part else ''}.mp4")
        if self.mode == "stream":
            url = str(s.url).strip().rstrip("/")
            key = str(s.key).strip()
            outs.append(f"[f=flv:onfail=ignore:flvflags=no_duration_filesize]{_tee_escape(url + '/' + key)}")
        if rec:
            # tee の中では「\」が特別な文字なので、Windows の場所も「/」で書く
            outs.append(f"[f=mp4:movflags=+frag_keyframe+empty_moov+default_base_moof]{_tee_escape(Path(rec).as_posix())}")
        return outs, rec

    def _ffmpeg_cmd(self, ff: str) -> tuple[list[str], str | None]:
        s = self.scfg
        fps = int(s.fps)
        br = int(s.bitrate)
        g = max(1, int(round(fps * float(s.keyframe_sec or 2))))
        enc = self.encoder or "libx264"
        venc = ["-c:v", enc, "-b:v", f"{br}k", "-maxrate", f"{br}k", "-bufsize", f"{br * 2}k", "-g", str(g), "-pix_fmt", "yuv420p"]
        if enc == "h264_nvenc":
            venc += ["-preset", "p4", "-tune", "hq", "-rc", "cbr", "-profile:v", "high"]
        elif enc == "h264_qsv":
            venc += ["-preset", "faster", "-profile:v", "high"]
        elif enc == "h264_amf":
            venc += ["-quality", "speed", "-rc", "cbr"]
        else:
            venc += ["-preset", str(s.x264_preset or "veryfast"), "-profile:v", "high", "-x264-params", f"keyint={g}:min-keyint={g}:scenecut=0"]
        outs, rec = self._outputs()
        cmd = [
            ff, "-hide_banner", "-loglevel", "level+info", "-nostats", "-progress", "pipe:1", "-stats_period", "1",
            "-fflags", "+genpts+discardcorrupt", "-analyzeduration", "2000000", "-probesize", "8000000", "-thread_queue_size", "1024", "-i", "pipe:0",
            "-map", "0:v:0", "-map", "0:a:0?",
            "-vf", f"scale={int(s.width)}:{int(s.height)}:flags=bicubic,fps={fps}",
            *venc,
            "-c:a", "aac", "-b:a", f"{int(s.audio_bitrate)}k", "-ar", "48000", "-ac", "2",
            "-flags", "+global_header",
            "-f", "tee", "|".join(outs),
        ]
        return cmd, rec

    def _spawn_ffmpeg(self) -> None:
        ff = find_ffmpeg(str(self.scfg.ffmpeg or ""))
        cmd, rec = self._ffmpeg_cmd(ff)
        self.tail.clear()
        self.rtmp_failed = False
        self.phase = "wait_input"
        self.stall = ""
        self.conn_bytes = 0
        self.spawned_at = self.phase_at = self.frames_at = self.bytes_at = time.monotonic()
        self.frames = 0
        self.out_stat = {}
        self._ff_lines = 0
        self.q = queue.Queue(maxsize=2000)
        self.proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **_hidden())
        self.record_path = rec
        if rec:
            self.record_files.append(rec)
        proc, q = self.proc, self.q
        threading.Thread(target=self._writer, args=(proc, q), daemon=True).start()
        threading.Thread(target=self._progress, args=(proc,), daemon=True).start()
        threading.Thread(target=self._errors, args=(proc,), daemon=True).start()

    def _writer(self, proc: subprocess.Popen, q: queue.Queue) -> None:
        while True:
            data = q.get()
            if data is None:
                break
            try:
                proc.stdin.write(data)
            except Exception:
                break
        try:
            proc.stdin.close()
        except Exception:
            pass

    def _progress(self, proc: subprocess.Popen) -> None:
        cur: dict = {}
        for raw in proc.stdout:
            line = raw.decode("utf-8", "replace").strip()
            if "=" not in line:
                continue
            k, v = line.split("=", 1)
            cur[k] = v
            if k == "progress":
                try:
                    kbps = float(cur.get("bitrate", "0").replace("kbits/s", "") or 0)
                except ValueError:
                    kbps = 0
                self.stats = {"fps": _num(cur.get("fps")), "kbps": round(kbps), "speed": cur.get("speed", "").replace("x", "").strip()}
                # ffmpeg 7 は止まっていても毎秒報告を出すので、実際に送ったコマ数で見る
                frames = int(_num(cur.get("frame")) or 0)
                if proc is self.proc:
                    if frames > self.frames:
                        self.frames = frames
                        self.frames_at = time.monotonic()
                    if frames > 0:
                        self._set_phase("sending")

    def _errors(self, proc: subprocess.Popen) -> None:
        for raw in proc.stderr:
            line = raw.decode("utf-8", "replace").rstrip()
            if not line:
                continue
            key = str(self.scfg.key or "").strip()
            if key and key in line:
                line = line.replace(key, "****")  # エラーにストリームキーが出ても、ログや画面には出さない
            m = _FF_LEVEL.match(line)
            level, line = (m.group(2), (m.group(1) + m.group(3)).strip()) if m else ("warning", line)
            if level in ("trace", "debug", "verbose"):
                continue
            body = re.sub(r"^(?:\[[^\]]*\]\s*)+", "", line)
            if proc is self.proc:
                if body.startswith("Input #"):
                    self._set_phase("wait_server" if self.mode == "stream" else "wait_output")
                elif body.startswith("Output #"):
                    self._set_phase("sending")
            if level == "info":
                # 入力・出力の説明だけログに残す（細かい情報は省く）
                if body.startswith(("Input #", "Output #", "Stream #")):
                    log.info("ffmpeg: %s", line)
                else:
                    log.debug("ffmpeg: %s", line)
                continue
            self.tail.append(line)
            low = line.lower()
            if "slave muxer" in low or "connection refused" in low or "failed to connect" in low or "broken pipe" in low or "error number -10053" in low or "end of file" in low and "rtmp" in low:
                self.rtmp_failed = True
            # 警告・エラーは、1回の接続につき最初の 30 行までログに残す（同じ警告が何千回も出ることがあるので）
            self._ff_lines += 1
            if self._ff_lines <= 30:
                log.warning("ffmpeg: %s", line)
            else:
                log.debug("ffmpeg: %s", line)

    def _set_phase(self, phase: str) -> None:
        with self._lock:
            if self.phase == phase or self.phase == "sending":
                return
            self.phase = phase
            self.phase_at = time.monotonic()
            if phase == "sending":
                self.frames_at = self.phase_at  # ここから「映像が進んでいるか」を見はじめる
        if phase == "wait_server":
            log.info("配信画面の映像を受け取りました。配信サーバー（%s）につないでいます…", _host(str(self.scfg.url or "")))
        elif phase == "sending":
            if self.mode == "stream":
                log.info("配信サーバー（%s）につながって、映像を送っています", _host(str(self.scfg.url or "")))
            else:
                log.info("録画ファイルに書いています")

    def _run_stall_reason(self) -> str:
        """送っている途中で止まったときの理由"""
        host = _host(str(self.scfg.url or "")) or "配信サーバー"
        if self.out_stat.get("hidden"):
            return "配信画面が最小化されていて、映像が止まりました（配信画面を元の大きさに戻してください）"
        if time.monotonic() - self.bytes_at > STALL_RUN_SEC - 4:
            return "配信画面からの映像が止まりました"
        if self.mode == "stream":
            return f"{host} への送信が止まりました（X 側が受け取っていません）"
        return "録画の書き込みが止まりました"

    def _on_stat(self, text: str) -> None:
        """配信画面からの報告"""
        try:
            st = __import__("json").loads(text)
        except ValueError:
            return
        if st.get("type") != "stat":
            return
        was = self.out_stat
        self.out_stat = st
        if st.get("hidden") and not was.get("hidden"):
            log.warning("配信画面が最小化されています。映像が止まることがあるので、元の大きさに戻してください（ほかのウィンドウの後ろに隠れるのは大丈夫です）")
            self._changed()
        elif was.get("hidden") and not st.get("hidden"):
            log.info("配信画面が元に戻りました")
            self._changed()

    def _stall_reason(self) -> str:
        host = _host(str(self.scfg.url or "")) or "配信サーバー"
        if self.conn_bytes == 0:
            return "配信画面から映像が届いていません（配信画面のウィンドウを最小化していたら、元の大きさに戻してください）"
        if self.phase == "wait_input":
            return f"配信画面の映像を読み取れません（{self.conn_bytes // 1024} KB 受け取りました）"
        if self.phase == "wait_server":
            why = f"{host} から返事がありません。config.yaml の url と key が、X の「ソース」に表示されているものと同じか確認してください"
            if str(self.scfg.url or "").strip().lower().startswith("rtmps://"):
                why += "（rtmps でつながらないときは、X に rtmp:// の URL もあれば、そちらを試してください）"
            return why
        return "映像を送りはじめられませんでした" if self.mode == "stream" else "録画を始められませんでした"

    def _close_ffmpeg(self, wait: float = 10) -> None:
        proc, q = self.proc, self.q
        self.proc = None
        self.q = None
        if q:
            try:
                q.put_nowait(None)
            except queue.Full:
                pass
        if proc:
            try:
                proc.wait(timeout=wait)
            except subprocess.TimeoutExpired:
                proc.kill()

    # ------------------------------------------------------------------ 画面からの映像（WebSocket）
    async def handle_ws(self, ws) -> None:
        """配信画面が MediaRecorder のデータを送ってくる。1回つながるごとに ffmpeg を1つ起動する。"""
        session = int(ws.query_params.get("session") or 0)
        if session != self.session or self.state not in ("starting", "live", "reconnecting"):
            await ws.close()
            return
        self._spawn_ffmpeg()
        proc = self.proc
        if self.state == "starting":
            self.started_at = time.time()
        if self.state == "reconnecting":
            log.info("つなぎ直しました")
            self.error = ""
        self.state = "live"
        self._changed()
        last_check = time.monotonic()
        last_phase = self.phase
        beat_at, beat_bytes = time.monotonic(), 0
        try:
            while True:
                try:
                    msg = await asyncio.wait_for(ws.receive(), timeout=1.0)
                except asyncio.TimeoutError:
                    msg = {}  # 映像が来なくても、下の見張りは続ける
                if msg.get("type") == "websocket.disconnect":
                    break
                if msg.get("text"):
                    self._on_stat(msg["text"])
                data = msg.get("bytes")
                if data:
                    self.bytes_in += len(data)
                    self.conn_bytes += len(data)
                    self.bytes_at = time.monotonic()
                    q = self.q
                    if q is not None and self.proc is proc:
                        try:
                            q.put_nowait(data)
                        except queue.Full:
                            self.stall = "映像の変換が追いついていません（PC の負荷が高いかもしれません）"
                            break
                if time.monotonic() - last_check > 2:
                    last_check = time.monotonic()
                    if proc.poll() is not None or (self.mode == "stream" and self.rtmp_failed):
                        break
                    if self.phase != last_phase:
                        last_phase = self.phase
                        self._changed()
                    now = time.monotonic()
                    limit = STALL_INPUT_SEC if self.phase == "wait_input" else STALL_SEC
                    if self.phase != "sending" and now - self.phase_at > limit:
                        self.stall = self._stall_reason()
                        break
                    if self.phase == "sending" and now - self.frames_at > STALL_RUN_SEC:
                        self.stall = self._run_stall_reason()
                        break
                    if self.phase == "sending" and now - beat_at > 60:
                        # 1 分ごとに、ちゃんと送れているかをログに残す
                        mb = (self.conn_bytes - beat_bytes) * 8 / (now - beat_at) / 1e6
                        log.info("送信中: %s fps・配信画面から %.2f Mbps 受信・%d コマ%s", self.stats.get("fps"), mb, self.frames,
                                 f"・配信画面 {self.out_stat.get('fps')} fps" if self.out_stat else "")
                        beat_at, beat_bytes = now, self.conn_bytes
        except Exception as e:
            log.debug("stream ws: %s", e)
        # このつながりの ffmpeg を閉じる
        died = proc.poll() is not None or self.rtmp_failed
        if self.proc is proc:
            # 止まった ffmpeg は終わるのを待たない（待つあいだ、ほかの動きが止まらないよう別のスレッドで）
            await asyncio.to_thread(self._close_ffmpeg, 2 if self.stall else 10)
        if self._stop_requested or self.state in ("stopping", "idle"):
            return
        # 途中で切れた → つなぎ直す（配信サーバーとの接続が切れた・画面が閉じられた など）
        why = self._why(died)
        if not self.out_windows:
            self.error = "配信画面が閉じられたので止めました"
            self._finish(self.error)
            return
        self.retries += 1
        if self.retries > int(self.scfg.max_retries or 10):
            self.error = f"つなぎ直せませんでした: {why}"
            log.error(self.error)
            self._finish("止まりました")
            return
        self.state = "reconnecting"
        self.error = why
        self.part += 1
        wait = min(30, 2 * self.retries)
        if self.stall and self.phase != "sending":
            log.warning("うまく送れませんでした: %s。%d 秒後にやりなおします（%d 回目）", why, wait, self.retries)
        else:
            log.warning("配信が切れました（%s）。%d 秒後につなぎ直します（%d 回目）", why, wait, self.retries)
        self._changed()
        await asyncio.sleep(wait)
        if self.state == "reconnecting":
            self.session += 1
            await self._tell_window("restart")

    def _why(self, died: bool) -> str:
        text = "\n".join(self.tail).lower()
        if self.stall:
            return self.stall
        if "403" in text or "unauthorized" in text or "authentication" in text:
            return "配信サーバーに断られました（キーが違うかもしれません）"
        if "connection refused" in text or "failed to connect" in text or "could not resolve" in text or "timed out" in text:
            return "配信サーバーにつながりません（URL・ネットを確認）"
        if self.rtmp_failed:
            # つないですぐ（30 秒以内）に配信サーバー側から切られるのは、たいてい同じキーで別のソフトが配信しているとき
            if self.mode == "stream" and self.phase == "sending" and time.monotonic() - self.phase_at < 30 and "end of file" in text:
                return "配信サーバーに切られました（OBS など、ほかのソフトが同じキーで配信していると、交互に切られます）"
            return "配信サーバーとの接続が切れました"
        if died:
            last = next((t for t in reversed(self.tail) if t.strip()), "")
            return f"ffmpeg が止まりました: {last[-160:]}" if last else "ffmpeg が止まりました"
        return "配信画面からの映像が途切れました"

    def ack_ok(self) -> None:
        """しばらく問題なく続いたら、つなぎ直しの回数を戻す"""
        if self.state == "live" and self.retries and self.started_at and self.stats.get("fps"):
            self.retries = max(0, self.retries - 1)


def _num(v):
    try:
        return round(float(v), 1)
    except (TypeError, ValueError):
        return None


def _tee_escape(text: str) -> str:
    """ffmpeg の tee の中で特別な意味を持つ文字（\\ ' | [ ]）の前に \\ をつける"""
    return re.sub(r"([\\'|\[\]])", r"\\\1", text)


def _size(path: str) -> int:
    try:
        return os.path.getsize(path)
    except OSError:
        return 0


def _host(url: str) -> str:
    m = re.match(r"^[a-z]+://([^/:]+)", url.strip(), re.I)
    return m.group(1) if m else ""


def _json(msg: dict) -> str:
    import json

    return json.dumps(msg, ensure_ascii=False)
