"""NGワードフィルタ。コメント（入力）とキャラの発言（出力）の両方に使う。"""

from __future__ import annotations

import logging
import unicodedata
from pathlib import Path

log = logging.getLogger("filter")


def _kata_to_hira(s: str) -> str:
    return "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in s)


def normalize(s: str) -> str:
    """全角/半角・大文字/小文字・カタカナ/ひらがなの違いを吸収し、空白を除く。"""
    s = unicodedata.normalize("NFKC", s).lower()
    s = _kata_to_hira(s)
    return "".join(s.split())


class NGFilter:
    def __init__(self, words: list[str] | None = None, file: Path | None = None):
        self.base_words = list(words or [])
        self.file = file
        self.words: list[tuple[str, str]] = []
        self.reload()

    def reload(self) -> int:
        words = list(self.base_words)
        if self.file and self.file.exists():
            for line in self.file.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#"):
                    words.append(line)
        self.words = [(w, normalize(w)) for w in words if normalize(w)]
        log.info("NGワード %d 件を読み込みました", len(self.words))
        return len(self.words)

    def find(self, text: str) -> str | None:
        """NGワードが含まれていればそのワードを返す。"""
        if not self.words:
            return None
        n = normalize(text)
        for raw, w in self.words:
            if w in n:
                return raw
        return None
