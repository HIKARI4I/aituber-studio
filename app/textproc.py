"""LLM の出力テキストを「読み上げ用の文」に整える処理。

- ストリーミングで届くテキストを文単位に区切る (SentenceSplitter)
- 文頭の感情タグ [happy] などを取り出す (parse_segment)
- 絵文字・URL・Markdown 記号など読み上げに向かない文字を除く (clean_for_speech)
- TTS の文字数上限に合わせて分割する (split_for_tts)
"""

from __future__ import annotations

import re
import unicodedata

EMOTIONS = ("neutral", "happy", "angry", "sad", "relaxed", "surprised")
_EMOTION_ALIASES = {
    "joy": "happy",
    "fun": "happy",
    "smile": "happy",
    "sorrow": "sad",
    "surprise": "surprised",
    "calm": "relaxed",
    "normal": "neutral",
}

# [happy] ［happy］ どちらも許容
_TAG_RE = re.compile(r"[\[［]\s*([A-Za-z_][A-Za-z0-9_]{1,31})\s*[\]］]")
_TERMINATORS = set("。！？!?♪\n")
_CLOSERS = set("」』）)】〉》\"'”’～〜")
_OPENERS = set("「『（(【〈《")
_BR_CLOSERS = set("」』）)】〉》")
_SOFT_BREAKS = "、，,；;：:　 "
_URL_RE = re.compile(r"https?://\S+")
_MD_RE = re.compile(r"[*_`#>|~^]+")
_THINK_RE = re.compile(r"<think>.*?</think>", re.S)
_WS_RE = re.compile(r"[ \t　]+")


def normalize_emotion(name: str | None) -> str | None:
    if not name:
        return None
    n = name.strip().lower()
    n = _EMOTION_ALIASES.get(n, n)
    return n if n in EMOTIONS else None


class SentenceSplitter:
    """ストリーミングで届くテキストを、句点などで区切って文にする。"""

    def __init__(self, max_len: int = 60):
        self.max_len = max(20, max_len)
        self.buf = ""

    def feed(self, text: str) -> list[str]:
        self.buf += text
        out: list[str] = []
        while True:
            s = self._take_one()
            if s is None:
                break
            if s.strip():
                out.append(s)
        return out

    def flush(self) -> list[str]:
        rest, self.buf = self.buf, ""
        return [rest] if rest.strip() else []

    def _take_one(self) -> str | None:
        buf = self.buf
        depth = 0  # 「」の中にいるか
        for i, ch in enumerate(buf):
            if ch in _OPENERS:
                depth += 1
            elif ch in _BR_CLOSERS:
                depth = max(0, depth - 1)
            if ch in _TERMINATORS:
                # 「何してた？」って… のようなカッコ内の終端記号では区切らない
                # （閉じ忘れ対策として、十分長ければ区切る）
                if depth > 0 and ch != "\n" and i < self.max_len:
                    continue
                j = i + 1
                # 「！？」「。」」など終端記号や閉じカッコが続く場合はまとめる
                while j < len(buf) and (buf[j] in _TERMINATORS or buf[j] in _CLOSERS):
                    j += 1
                if j == len(buf) and buf[i] != "\n":
                    # まだ続き（閉じカッコなど）が来るかもしれないので、次のテキストを待つ
                    # ただし十分長ければ確定させる
                    if len(buf) < self.max_len // 2:
                        return None
                self.buf = buf[j:]
                return buf[:j]
        # 終端記号がないまま長くなったら読点で切る
        if len(buf) > self.max_len:
            cut = self._soft_cut(buf)
            if cut:
                self.buf = buf[cut:]
                return buf[:cut]
        return None

    def _soft_cut(self, buf: str) -> int:
        window = buf[: self.max_len]
        best = -1
        for ch in _SOFT_BREAKS:
            best = max(best, window.rfind(ch))
        if best >= 10:
            return best + 1
        if len(buf) > self.max_len * 2:
            cut = self.max_len
            # タグの途中で切らない
            lb = window.rfind("[")
            if lb > window.rfind("]"):
                cut = lb
            return max(cut, 1)
        return 0


def strip_think(text: str) -> str:
    return _THINK_RE.sub("", text)


class ThinkFilter:
    """ローカルLLMが出す <think>...</think> をストリーム中に取り除く。"""

    def __init__(self) -> None:
        self.inside = False
        self.pending = ""

    def feed(self, text: str) -> str:
        self.pending += text
        out = []
        while self.pending:
            if self.inside:
                end = self.pending.find("</think>")
                if end < 0:
                    # 閉じタグの途中かもしれない末尾だけ残す
                    self.pending = self.pending[-8:]
                    return "".join(out)
                self.pending = self.pending[end + 8 :]
                self.inside = False
            else:
                start = self.pending.find("<think>")
                if start < 0:
                    # "<thi" のように途中で切れている可能性
                    lt = self.pending.rfind("<")
                    if lt >= 0 and "<think>".startswith(self.pending[lt:]):
                        out.append(self.pending[:lt])
                        self.pending = self.pending[lt:]
                    else:
                        out.append(self.pending)
                        self.pending = ""
                    return "".join(out)
                out.append(self.pending[:start])
                self.pending = self.pending[start + 7 :]
                self.inside = True
        return "".join(out)


def parse_segment(sentence: str, current: str = "neutral") -> tuple[str, str]:
    """文から感情タグを取り出し (感情, タグを除いたテキスト) を返す。"""
    emotion, _face, text = parse_segment_face(sentence, current)
    return emotion, text


def parse_segment_face(sentence: str, current: str = "neutral", current_face: str | None = None, faces: dict | None = None) -> tuple[str, str | None, str]:
    """文から感情タグ・表情タグを取り出し (感情, 表情名, タグを除いたテキスト) を返す。

    faces は {タグ（小文字）: 表情}（faces.face_index）。表情タグなら、感情はその表情の元になる感情にする。
    タグのない文は、前の文の感情・表情を引き継ぐ。
    """
    emotion, face = current, current_face
    for m in _TAG_RE.finditer(sentence):
        tag = m.group(1)
        f = (faces or {}).get(tag.strip().lower())
        if f is not None:
            emotion, face = f.emotion, f.name
            break
        e = normalize_emotion(tag) or _face_fallback(tag)
        if e:
            emotion, face = e, None
            break
    text = _TAG_RE.sub("", sentence)
    return emotion, face, text.strip()


def _face_fallback(tag: str) -> str | None:
    """モデルにない表情タグ（[smug] など）は、その表情の元になる感情として扱う"""
    from .faces import LIBRARY

    for name, (_label, emo, _group) in LIBRARY.items():
        if name.lower() == tag.strip().lower():
            return emo
    return None


def _is_emoji_or_symbol(ch: str) -> bool:
    cat = unicodedata.category(ch)
    if cat in ("So", "Sk", "Cs", "Co", "Cn"):
        return True
    cp = ord(ch)
    return 0xFE00 <= cp <= 0xFE0F or cp == 0x200D or 0x1F3FB <= cp <= 0x1F3FF


def clean_for_speech(text: str) -> str:
    """読み上げ・字幕用に、絵文字・URL・Markdown記号・余分な空白を取り除く。"""
    t = strip_think(text)
    t = _URL_RE.sub("URL", t)
    t = _MD_RE.sub("", t)
    t = "".join(ch for ch in t if not _is_emoji_or_symbol(ch))
    t = t.replace("\r", "").replace("\n", " ")
    t = _WS_RE.sub(" ", t).strip()
    # 先頭に残った句読点を除く
    t = t.lstrip("、。,.・ ")
    return t


def is_speakable(text: str) -> bool:
    return any(unicodedata.category(ch)[0] in ("L", "N") for ch in text)


def split_for_tts(text: str, max_chars: int) -> list[str]:
    """TTS の文字数上限を超える文を、読点などで分割する。"""
    max_chars = max(10, int(max_chars or 100))
    if len(text) <= max_chars:
        return [text]
    parts: list[str] = []
    rest = text
    while len(rest) > max_chars:
        window = rest[:max_chars]
        cut = -1
        for ch in "。！？!?" + _SOFT_BREAKS:
            cut = max(cut, window.rfind(ch))
        cut = cut + 1 if cut >= max_chars // 3 else max_chars
        parts.append(rest[:cut].strip())
        rest = rest[cut:]
    if rest.strip():
        parts.append(rest.strip())
    return [p for p in parts if p]


def split_first(text: str, head_max: int = 22, head_min: int = 5) -> list[str]:
    """返事の最初のかたまりを短くする（音声合成が早く終わって、早く話しはじめられる）。
    読点などで、head_min〜head_max*1.6 文字あたりの最初の区切りで2つに分ける。区切りが無ければそのまま"""
    if len(text) <= head_max:
        return [text]
    limit = min(len(text) - 4, int(head_max * 1.6))
    for i, ch in enumerate(text):
        if i < head_min:
            continue
        if i > limit:
            break
        if ch in "、，,…！!？?":
            head, tail = text[: i + 1].strip(), text[i + 1 :].strip()
            if head and len(tail) >= 4:
                return [head, tail]
    return [text]


def estimate_duration(text: str) -> float:
    """音声が無いとき（TTS失敗時など）に字幕を出しておく時間の目安。"""
    return max(1.2, min(12.0, len(text) * 0.14 + 0.4))
