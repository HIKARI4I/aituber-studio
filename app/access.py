"""Local session boundaries for the operator, OBS and the optional X bridge."""
import hashlib
import re
import secrets
from fastapi import Request
from fastapi.responses import FileResponse, JSONResponse, Response
from .config import ROOT


def matches(value, secret):
    return bool(value and value.isascii() and secrets.compare_digest(value, secret))


class Access:
    def __init__(self, cfg):
        if cfg.server.host != "127.0.0.1":
            raise ValueError("Only 127.0.0.1 is supported")
        self.host = f"127.0.0.1:{int(cfg.server.port)}"
        self.origin = "http://" + self.host
        self.cookie = f"aituber_{int(cfg.server.port)}_"
        self.output = secrets.token_urlsafe(32)
        self.output_login = secrets.token_urlsafe(32)
        self.admin = secrets.token_urlsafe(32)
        self.admin_login = secrets.token_urlsafe(32)
        folder = ROOT / "data"
        folder.mkdir(exist_ok=True)
        path = folder / "viewer.key"
        if not path.exists():
            with path.open("x", encoding="ascii") as f:
                f.write(secrets.token_urlsafe(32))
            path.chmod(0o600)
        self.view_login = path.read_text(encoding="ascii").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{43}", self.view_login):
            raise ValueError("data/viewer.key is invalid")
        self.viewer = hashlib.sha256(("obs-session:" + self.view_login).encode()).hexdigest()
        ext = str(cfg.chat.x.get("extension_id", ""))
        self.extension = ("chrome-extension://" + ext if cfg.chat.x.enabled
                          and re.fullmatch("[a-p]{32}", ext) else None)

    def role(self, req):
        for name in ("admin", "output", "viewer"):
            if matches(req.cookies.get(self.cookie + name), getattr(self, name)):
                return name
        return None

    def local(self, req):
        return (req.client and req.client.host in {"127.0.0.1", "::1"}
                and req.headers.getlist("host") == [self.host])

    def websocket(self, ws):
        if not self.local(ws) or ws.headers.get("origin") != self.origin:
            return False
        return self.role(ws) == "admin" or (
            (ws.url.path == "/ws/avatar" and self.role(ws) in ("viewer", "output")) or
            (ws.url.path == "/ws/stream" and self.role(ws) == "output"))

    def install(self, app):
        @app.middleware("http")
        async def protect(request: Request, call_next):
            path, verb = request.url.path, request.method
            origin = request.headers.get("origin")
            deny = Response(status_code=403)
            if not self.local(request):
                return deny
            if origin and origin == self.extension:
                if path == "/api/external/comment" and verb == "POST":
                    return await call_next(request)
                if path == "/api/bridge/ping" and verb == "POST":
                    return JSONResponse({"type": "status"})
                return deny
            if origin not in (None, self.origin) or request.headers.get("sec-fetch-site") == "cross-site":
                return deny
            if verb not in ("GET", "HEAD") and origin != self.origin:
                return deny
            role = self.role(request)
            if path == "/session" and verb == "POST":
                token = request.headers.get("x-aituber-login")
                if matches(token, self.admin_login):
                    role = "admin"
                    self.admin_login = secrets.token_urlsafe(32)
                elif matches(token, self.output_login):
                    role = "output"
                elif matches(token, self.view_login):
                    role = "viewer"
                else:
                    return deny
                result = Response(status_code=204)
                result.set_cookie(self.cookie + role, getattr(self, role), httponly=True, samesite="strict")
            elif path in ("/", "/control", "/avatar") and verb == "GET" and (
                    not role or (role != "admin" and path != "/avatar")):
                result = FileResponse(ROOT / "web" / "login.html")
            elif role == "admin":
                result = await call_next(request)
            elif role in ("viewer", "output") and verb == "GET" and (
                    path in ("/avatar", "/vrm", "/api/avatar-config")
                    or path.startswith(("/static/", "/audio/", "/bgm/", "/api/backgrounds/"))):
                result = await call_next(request)
            else:
                return deny
            result.headers["Referrer-Policy"] = "no-referrer"
            result.headers["X-Content-Type-Options"] = "nosniff"
            result.headers["X-Frame-Options"] = "SAMEORIGIN"
            if not path.startswith("/static/"):
                result.headers["Cache-Control"] = "no-store"
            return result
