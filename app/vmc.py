"""VMC プロトコル（OSC / UDP）で、ほかのアプリからモーションを受け取る（ハンドトラッキング用）。

- Webcam Motion Capture などの「外部アプリに送信（VMC）」の送信先を、このアプリ（127.0.0.1 : 39539）にする
- 受け取ったボーンの回転を、アバター画面へ 1 秒に何十回か送る（手・腕だけ / 上半身 / 全身 を選べる）
- 送られてくるのは、送り側のアプリに読み込んだモデルの「ボーンの回転（Unity の座標）」。
  アバター画面で、こちらのモデルの向き・座標に直して使う（web/vmc.js）
"""

from __future__ import annotations

import asyncio
import logging
import struct
import time

log = logging.getLogger("vmc")

# 手と腕（Unity の HumanBodyBones の名前）
_FINGERS = [f"{s}{f}{j}" for s in ("Left", "Right") for f in ("Thumb", "Index", "Middle", "Ring", "Little") for j in ("Proximal", "Intermediate", "Distal")]
HAND_BONES = [f"{s}{b}" for s in ("Left", "Right") for b in ("Shoulder", "UpperArm", "LowerArm", "Hand")] + _FINGERS
UPPER_BONES = HAND_BONES + ["Spine", "Chest", "UpperChest", "Neck", "Head"]
ALL_BONES = UPPER_BONES + ["Hips"] + [f"{s}{b}" for s in ("Left", "Right") for b in ("UpperLeg", "LowerLeg", "Foot", "Toes")]
APPLY_SETS = {"hands": HAND_BONES, "upper": UPPER_BONES, "all": ALL_BONES}


# ---------------------------------------------------------------------- OSC
def _read_str(data: bytes, i: int) -> tuple[str, int]:
    end = data.index(b"\0", i)
    s = data[i:end].decode("utf-8", "replace")
    return s, (end + 4) & ~3


def _parse_message(data: bytes):
    addr, i = _read_str(data, 0)
    if i >= len(data) or data[i : i + 1] != b",":
        return addr, []
    tags, i = _read_str(data, i)
    args = []
    for t in tags[1:]:
        if t == "f":
            args.append(struct.unpack(">f", data[i : i + 4])[0])
            i += 4
        elif t == "i":
            args.append(struct.unpack(">i", data[i : i + 4])[0])
            i += 4
        elif t == "s":
            s, i = _read_str(data, i)
            args.append(s)
        elif t == "d":
            args.append(struct.unpack(">d", data[i : i + 8])[0])
            i += 8
        elif t == "h":
            args.append(struct.unpack(">q", data[i : i + 8])[0])
            i += 8
        elif t == "b":
            n = struct.unpack(">i", data[i : i + 4])[0]
            i = (i + 4 + n + 3) & ~3
            args.append(None)
        elif t in "TF":
            args.append(t == "T")
        elif t in "NI":
            args.append(None)
        else:
            break  # 知らない型（そこから先は読まない）
    return addr, args


def parse_osc(data: bytes, out: list) -> None:
    """OSC のパケット（バンドルの入れ子も）を (アドレス, 引数) のリストにする"""
    if data.startswith(b"#bundle\0"):
        i = 16  # "#bundle\0" + タイムタグ 8 バイト
        while i + 4 <= len(data):
            n = struct.unpack(">i", data[i : i + 4])[0]
            i += 4
            if n <= 0 or i + n > len(data):
                break
            parse_osc(data[i : i + n], out)
            i += n
    elif data[:1] == b"/":
        out.append(_parse_message(data))


def osc_message(addr: str, *args) -> bytes:
    """OSC のメッセージを作る（テスト用の送信に使う）"""

    def pad(b: bytes) -> bytes:
        return b + b"\0" * (4 - len(b) % 4)

    tags = ","
    body = b""
    for a in args:
        if isinstance(a, float):
            tags += "f"
            body += struct.pack(">f", a)
        elif isinstance(a, int):
            tags += "i"
            body += struct.pack(">i", a)
        else:
            tags += "s"
            body += pad(str(a).encode("utf-8"))
    return pad(addr.encode()) + pad(tags.encode()) + body


def osc_bundle(messages: list[bytes]) -> bytes:
    out = b"#bundle\0" + struct.pack(">Q", 1)
    for m in messages:
        out += struct.pack(">i", len(m)) + m
    return out


# ---------------------------------------------------------------------- 受信
class _Proto(asyncio.DatagramProtocol):
    def __init__(self, owner: "VMCReceiver"):
        self.owner = owner

    def datagram_received(self, data, addr):  # noqa: D401
        self.owner._on_packet(data, addr)


class VMCReceiver:
    def __init__(self, cfg, hub):
        self.cfg = cfg
        self.hub = hub
        self.enabled = bool(cfg.get("enabled"))
        self.host = str(cfg.get("host") or "127.0.0.1")
        self.port = int(cfg.get("port") or 39539)
        self.apply = str(cfg.get("apply") or "hands") if str(cfg.get("apply") or "hands") in APPLY_SETS else "hands"
        self.mirror = bool(cfg.get("mirror", False))
        self.rate = max(5.0, min(60.0, float(cfg.get("rate") or 30)))
        self.transport = None
        self.status = "止まっています"
        self.bones: dict[str, list[float]] = {}  # 名前 → [x, y, z, qx, qy, qz, qw]
        self.dirty = False
        self.last_rx = 0.0
        self.sender = ""
        self.packets = 0
        self._count_t = time.monotonic()
        self._count = 0
        self.pps = 0.0  # 1 秒に何回届いているか
        self.loaded = None  # /VMC/Ext/OK（送り側でモデルを読み込んでいるか）
        self.error = ""

    # ---------------------------------------------------------------- 開始・停止
    async def start(self) -> bool:
        if self.transport:
            return True
        loop = asyncio.get_running_loop()
        try:
            self.transport, _ = await loop.create_datagram_endpoint(lambda: _Proto(self), local_addr=(self.host, self.port))
        except OSError as e:
            self.error = f"ポート {self.port} を使えません（ほかのアプリが使っているかも）: {e}"
            self.status = "受信できません"
            log.error("ハンドトラッキング（VMC）: %s", self.error)
            return False
        self.error = ""
        self.status = "待っています"
        log.info("ハンドトラッキング（VMC）を受け取ります: %s:%d（送り側の「外部アプリに送信」の送信先をここに）", self.host, self.port)
        return True

    def stop(self) -> None:
        if self.transport:
            self.transport.close()
            self.transport = None
        self.status = "止まっています"
        self.bones.clear()

    async def set(self, enabled=None, apply=None, mirror=None) -> dict:
        if apply in APPLY_SETS:
            self.apply = apply
        if mirror is not None:
            self.mirror = bool(mirror)
        if enabled is not None and bool(enabled) != self.enabled:
            self.enabled = bool(enabled)
            if self.enabled:
                await self.start()
            else:
                self.stop()
                log.info("ハンドトラッキング（VMC）を止めました")
                await self.hub.to_avatars({"type": "vmc", "off": True})
        return self.info()

    def info(self) -> dict:
        live = self.enabled and time.monotonic() - self.last_rx < 1.0
        if self.enabled and self.transport:
            self.status = f"受信中（{self.pps:.0f} 回/秒）" if live else "待っています"
        return {
            "type": "vmc",
            "enabled": self.enabled,
            "live": live,
            "status": self.status,
            "host": self.host,
            "port": self.port,
            "apply": self.apply,
            "mirror": self.mirror,
            "sender": self.sender,
            "error": self.error,
            "bones": len(self.bones),
            "loaded": self.loaded,
        }

    # ---------------------------------------------------------------- 受け取る
    def _on_packet(self, data: bytes, addr) -> None:
        if not self.enabled:
            return
        msgs: list = []
        try:
            parse_osc(data, msgs)
        except Exception:
            return  # 壊れたパケットは捨てる
        got = False
        for a, args in msgs:
            if a == "/VMC/Ext/Bone/Pos" and len(args) >= 8 and isinstance(args[0], str):
                self.bones[args[0]] = [float(x) for x in args[1:8]]
                got = True
            elif a == "/VMC/Ext/OK" and args:
                self.loaded = bool(args[0])
        if got:
            self.dirty = True
            now = time.monotonic()
            if not self.last_rx or now - self.last_rx > 3:
                log.info("ハンドトラッキング（VMC）のデータが届きはじめました（%s）", addr[0])
            self.last_rx = now
            self.sender = str(addr[0])
            self.packets += 1
            self._count += 1

    async def run(self) -> None:
        """受け取ったボーンを、決まった間隔でアバター画面へ送る"""
        if self.enabled:
            await self.start()
        was_live = False
        while True:
            await asyncio.sleep(1.0 / self.rate)
            now = time.monotonic()
            if now - self._count_t >= 1.0:
                self.pps = self._count / (now - self._count_t)
                self._count = 0
                self._count_t = now
            live = self.enabled and now - self.last_rx < 1.0
            if was_live and not live:
                log.info("ハンドトラッキング（VMC）のデータが止まりました（手はいつもの動きに戻ります）")
            was_live = live
            if not (self.enabled and self.dirty and self.hub.avatar_count):
                continue
            self.dirty = False
            names = APPLY_SETS[self.apply]
            bones = {n: [round(v, 5) for v in self.bones[n][3:7]] for n in names if n in self.bones}
            if bones:
                await self.hub.to_avatars({"type": "vmc", "bones": bones, "mirror": self.mirror, "apply": self.apply})
