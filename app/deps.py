"""requirements.txt が変わっていたら、足りない部品を入れる（start.bat が起動のたびに呼ぶ。変わっていなければ一瞬で終わる）"""

import hashlib
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def main() -> None:
    req = ROOT / "requirements.txt"
    if not req.exists():
        return
    mark = Path(sys.prefix) / ".aituber-requirements"
    digest = hashlib.sha256(req.read_bytes()).hexdigest()
    if mark.exists() and mark.read_text(encoding="utf-8").strip() == digest:
        return
    print("[setup] Installing new packages (only once)...", flush=True)
    r = subprocess.run([sys.executable, "-m", "pip", "install", "-q", "--disable-pip-version-check", "-r", str(req)])
    if r.returncode == 0:
        mark.write_text(digest, encoding="utf-8")
    else:
        sys.exit("Could not install packages. Check your connection and restart.")


if __name__ == "__main__":
    main()
