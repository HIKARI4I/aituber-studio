"""話のバリエーションを保つための仕組み。

- TopicBag     … 雑談の話題をシャッフルして順に出す（全部使い切るまで同じ話題は出ない）
- load_themes  … 雑談のテーマ（[テーマ名] の下に話題を並べたファイル）を読む
- RecentLines  … 最近しゃべった文を覚えておき、ほぼ同じ文を見分ける / プロンプトに「最近言ったこと」を渡す
"""

from __future__ import annotations

import random
import unicodedata
from collections import deque
from pathlib import Path

# 雑談の「話し方」。毎回ちがう入り方をさせて、決まり文句になるのを防ぐ
IDLE_STYLES = [
    "ふと思い出したように切り出す",
    "視聴者への質問から入る",
    "ちょっとした告白っぽく打ち明ける",
    "テンション高めに語る",
    "しみじみと語る",
    "自分の失敗談をまじえて笑いながら",
    "「ねえねえ」と話しかけるように",
    "ひとりごとっぽくつぶやいてから視聴者に振る",
]

# 同じ話題を続けるときの「角度」
FOLLOW_ANGLES = [
    "具体的なエピソードを1つ",
    "意外な一面やこだわり",
    "視聴者だったらどうするかを問いかける形",
    "もしもの話や例え話",
    "自分なりのランキングやベスト3",
    "ちょっとした失敗談やオチ",
    "反対の意見もあるよね、という形",
]


def _norm(text: str) -> str:
    t = unicodedata.normalize("NFKC", text).lower()
    return "".join(ch for ch in t if unicodedata.category(ch)[0] in ("L", "N"))


def _bigrams(s: str) -> set[str]:
    return {s[i : i + 2] for i in range(len(s) - 1)} if len(s) > 1 else {s}


class TopicBag:
    def __init__(self, topics: list[str]):
        seen = set()
        self.topics = [t for t in topics if t and not (t in seen or seen.add(t))]
        self.bag: list[str] = []
        self.recent: deque[str] = deque(maxlen=max(1, min(5, len(self.topics) // 2)))

    @classmethod
    def from_sources(cls, file: Path | None, extra: list[str] | None) -> "TopicBag":
        topics: list[str] = []
        if file and file.exists():
            for line in file.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#"):
                    topics.append(line)
        topics.extend(t for t in (extra or []) if t)
        return cls(topics)

    def __len__(self) -> int:
        return len(self.topics)

    def next(self) -> str | None:
        if not self.topics:
            return None
        if not self.bag:
            self.bag = self.topics[:]
            random.shuffle(self.bag)
            # 引き直した直後に、さっき話した話題が来ないようにする
            if len(self.bag) > len(self.recent):
                while self.bag and self.bag[-1] in self.recent:
                    self.bag.insert(0, self.bag.pop())
        t = self.bag.pop()
        self.recent.append(t)
        return t


def load_themes(file: Path | None) -> dict[str, list[str]]:
    """themes.txt を読む。[テーマ名] の行のあとに、そのテーマの話題を1行に1つ。# で始まる行は無視"""
    themes: dict[str, list[str]] = {}
    if not file or not file.exists():
        return themes
    cur: str | None = None
    for line in file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("[") and line.endswith("]"):
            cur = line[1:-1].strip()
            if cur:
                themes.setdefault(cur, [])
            continue
        if cur:
            themes[cur].append(line)
    return {k: v for k, v in themes.items() if v}


def parse_topic_lines(text: str, limit: int = 16) -> list[str]:
    """LLM が書いた話題のリストを1行ずつに分ける（番号・記号・感情タグは取る）"""
    import re

    out: list[str] = []
    for line in text.splitlines():
        t = re.sub(r"\[[a-z]+\]", "", line)
        t = re.sub(r"^[\s\-・*•●○◯\d０-９.．、)）:：]+", "", t).strip().strip("「」『』\"'")
        if "。" in t or t.endswith(("！", "!")):  # 話題ではなく、あいさつなどの文
            continue
        if 2 <= len(t) <= 40 and t not in out:
            out.append(t)
        if len(out) >= limit:
            break
    return out


class RecentLines:
    def __init__(self, window: int = 40, threshold: float = 0.65):
        self.lines: deque[tuple[str, str, set[str]]] = deque(maxlen=max(5, window))
        self.threshold = threshold

    def is_repeat(self, text: str) -> bool:
        n = _norm(text)
        if len(n) < 5:
            return False  # 「えっ」「うん」など短い相づちは何度でもOK
        grams = _bigrams(n)
        for _raw, other, og in self.lines:
            if n == other:
                return True
            if len(n) >= 6 and len(other) >= 6 and (n in other or other in n):
                return True
            if len(n) >= 8 and len(other) >= 8:
                inter = len(grams & og)
                if inter and inter / len(grams | og) >= self.threshold:
                    return True
        return False

    def add(self, text: str) -> None:
        n = _norm(text)
        if n:
            self.lines.append((text, n, _bigrams(n)))

    def recent(self, k: int = 8, max_chars: int = 36) -> list[str]:
        out: list[str] = []
        for raw, _n, _g in reversed(self.lines):
            s = raw if len(raw) <= max_chars else raw[: max_chars - 1] + "…"
            if s not in out:
                out.append(s)
            if len(out) >= k:
                break
        return list(reversed(out))

    def clear(self) -> None:
        self.lines.clear()
