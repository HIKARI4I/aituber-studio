"""Private VRM library. The browser only selects opaque IDs, never local paths."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import re
import struct
import tempfile
from urllib.parse import unquote

from fastapi import HTTPException, Request

from .config import resolve_path

MAX_BYTES = 150 * 1024 * 1024
ID = re.compile(r"[0-9a-f]{64}")


def validate(path):
    """Check GLB container and VRM metadata before making the file selectable."""
    try:
        with path.open("rb") as f:
            magic, version, total, size, kind = struct.unpack("<4sIII4s", f.read(20))
            if (magic != b"glTF" or version != 2 or total != path.stat().st_size
                    or kind != b"JSON" or size > 16*1024*1024 or size % 4):
                raise ValueError()
            doc = json.loads(f.read(size).decode("utf8"))
            length, tag = struct.unpack("<I4s", f.read(8))
            if tag != b"BIN\0" or length == 0 or length % 4 or length+size+28 != total:
                raise ValueError()
        ext = doc["extensions"]
        model = ext.get("VRMC_vrm") or ext.get("VRM")
        if not (model["humanoid"]["humanBones"] and doc["nodes"] and doc["meshes"]):
            raise ValueError()
        if len(doc["buffers"]) != 1 or not 0 < doc["buffers"][0]["byteLength"] <= length:
            raise ValueError()
        for item in doc["buffers"] + doc.get("images", []):
            if "uri" in item:
                raise HTTPException(400, "画像とバッファを内蔵したVRMを使用してください。")
    except (ValueError, KeyError, TypeError, AttributeError, IndexError, struct.error, RecursionError):
        raise HTTPException(400, "VRM 0.x / 1.0 のファイル形式を確認してください。") from None


class Library:
    def __init__(self, root, cfg):
        self.folder = root / "data" / "vrms"
        self.index = self.folder / "library.json"
        self.cfg = cfg
        self.default = cfg.avatar.vrm
        self.names = {}
        self.active = "default"
        self.lock = asyncio.Lock()
        if self.index.is_file():
            try:
                state = json.loads(self.index.read_text("utf8"))
                self.names = {k: v for k, v in state["names"].items()
                              if ID.fullmatch(k) and isinstance(v, str) and self.path(k).is_file()}
                if state["active"] in ("sample", "default", *self.names):
                    self.active = state["active"]
            except (ValueError, KeyError, TypeError, AttributeError, OSError):
                self.active = "default"
        cfg.avatar.vrm = str(self.path(self.active))

    def path(self, key):
        if key == "default":
            return resolve_path(self.default)
        if key == "sample":
            return self.folder / ".no-model"
        if not ID.fullmatch(key):
            raise HTTPException(400, "モデルIDが無効です。")
        return self.folder / (key + ".vrm")

    def listing(self):
        default = self.path("default")
        items = [{"id": "sample", "name": "サンプルロボット"}]
        if default.is_file():
            items.append({"id": "default", "name": "設定ファイル ・ " + default.name})
        items.extend({"id": k, "name": v} for k, v in self.names.items())
        current = self.active if self.path(self.active).is_file() else "sample"
        return {"active": current, "items": items}

    def install(self, app, director, hub, streamer):
        def idle():
            if streamer.state != "idle":
                raise HTTPException(409, "配信・録画を停止してから切り替えてください。")

        async def select(key, name=None):
            idle()
            if key != "sample" and not self.path(key).is_file():
                raise HTTPException(404, "指定したVRMがありません。")
            names = self.names.copy()
            if name:
                names.setdefault(key, name)
            self.folder.mkdir(parents=True, exist_ok=True)
            tmp = self.index.with_suffix(".tmp")
            tmp.write_text(json.dumps({"names": names, "active": key}, ensure_ascii=False), "utf8")
            tmp.replace(self.index)
            self.active, self.names = key, names
            self.cfg.avatar.vrm = str(self.path(key))
            director.load_prompt()
            await hub.to_avatars({"type": "reload"})
            await hub.to_controls({"type": "models"}, remember=False)
            return self.listing()

        @app.get("/api/models")
        async def models():
            return self.listing()

        @app.post("/api/models/select")
        async def choose(payload: dict):
            async with self.lock:
                key = payload.get("id")
                if not isinstance(key, str) or key not in ("sample", "default", *self.names):
                    raise HTTPException(404, "モデルを選択してください。")
                return await select(key)

        self.choose=choose

        @app.post("/api/models/manage")
        async def manage(payload:dict):
            async with self.lock:
                idle()
                key=str(payload.get("id",""))
                if key not in self.names:raise HTTPException(400,"追加したモデルを選択してください。")
                if payload.get("action")=="delete":
                    if key==self.active:raise HTTPException(409,"別のモデルに切り替えてから削除してください。")
                    if any(p["model"]==key for p in director.studio.profiles.values()):
                        raise HTTPException(409,"プロフィールで使用中です。先にプロフィールを変更してください。")
                    self.path(key).unlink(missing_ok=True)
                    del self.names[key]
                else:
                    name=str(payload.get("name","")).strip()
                    if not name.isprintable() or not 1<=len(name)<=100:raise HTTPException(400,"名前を1〜100文字で入力してください。")
                    self.names[key]=name
                from .studio import save
                save(self.index,{"names":self.names,"active":self.active})
                await hub.to_controls({"type":"models"},remember=False)
                return self.listing()

        @app.get("/api/models/{key}/thumbnail")
        async def thumbnail(key:str):
            if key not in self.names:raise HTTPException(404)
            return await asyncio.to_thread(preview,self.path(key))

        @app.post("/api/models")
        async def upload(request: Request):
            name = unquote(request.headers.get("x-vrm-name", "")).strip()
            if (not name.lower().endswith(".vrm") or not 4 < len(name) <= 160
                    or any(c in name for c in "/\\:") or not name.isprintable()):
                raise HTTPException(400, "有効な .vrm ファイルを選んでください。")
            async with self.lock:
                idle()
                self.folder.mkdir(parents=True, exist_ok=True)
                digest = hashlib.sha256()
                size = 0
                fd, fname = tempfile.mkstemp(dir=self.folder, suffix=".part")
                tmp = Path(fname)
                try:
                    with os.fdopen(fd, "wb") as f:
                        async for chunk in request.stream():
                            size += len(chunk)
                            if size > MAX_BYTES:
                                raise HTTPException(413, "150 MB 以下のVRMを選んでください。")
                            digest.update(chunk)
                            f.write(chunk)
                    await asyncio.to_thread(validate, tmp)
                    idle()
                    key = digest.hexdigest()
                    if not self.path(key).exists():
                        tmp.replace(self.path(key))
                    if key not in self.names and name in self.names.values():
                        name = f"{name[:-4]} ({key[:6]}).vrm"
                    return await select(key, name)
                finally:
                    tmp.unlink(missing_ok=True)

def preview(path):
    """Use VRM 0/1 embedded preview images only; ignore external URIs."""
    from fastapi.responses import Response
    from PIL import Image
    from io import BytesIO
    try:
        with path.open("rb") as f:
            f.seek(12)
            length,kind=struct.unpack("<I4s",f.read(8))
            if length>16*1024**2:raise ValueError
            doc=json.loads(f.read(length))
            ext=doc["extensions"]
            if "VRMC_vrm" in ext:index=ext["VRMC_vrm"]["meta"]["thumbnailImage"]
            else:
                texture=ext["VRM"]["meta"]["texture"]
                if texture<0:raise ValueError
                index=doc["textures"][texture]["source"]
            view=doc["bufferViews"][doc["images"][index]["bufferView"]]
            if not 0<view["byteLength"]<=8*1024**2:raise ValueError
            f.seek(length+28+view.get("byteOffset",0))
            with Image.open(BytesIO(f.read(view["byteLength"])),formats=["PNG","JPEG","WEBP"]) as im:
                if im.width*im.height>16_000_000:raise ValueError
                im.thumbnail((200,200))
                b=BytesIO()
                im.convert("RGB").save(b,"JPEG",quality=85)
                return Response(b.getvalue(),media_type="image/jpeg")
    except (ValueError,IndexError,TypeError,KeyError,OSError,struct.error,Image.DecompressionBombError):
        raise HTTPException(404,"サムネイルはありません。")
