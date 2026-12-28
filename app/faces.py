"""モデルに追加した表情（独自の表情）を、AI が会話の中で使えるようにする。

- VRM ファイルの中を読んで、どんな表情が入っているかを調べる
- 知っている表情名には、AI 向けの説明と「元になる感情」（声のスタイル・体の動きに使う）を付ける
- config.yaml の avatar.faces で、使う表情を増やしたり、止めたり（false）できる
"""

from __future__ import annotations

import json
import logging
import struct
from dataclasses import dataclass
from pathlib import Path

log = logging.getLogger("faces")

BASE_EMOTIONS = ("neutral", "happy", "angry", "sad", "relaxed", "surprised")

# 表情名: (AI 向けの説明, 元になる感情, グループ)
LIBRARY: dict[str, tuple[str, str, str]] = {
    # うれしい
    "brightSmile": ("満面の笑み", "happy", "うれしい"),
    "heartyLaugh": ("大笑い", "happy", "うれしい"),
    "bashful": ("照れる", "happy", "うれしい"),
    "cuteWink": ("ウインク", "happy", "うれしい"),
    "kissyFace": ("ちゅーの口", "happy", "うれしい"),
    # 得意げ・いたずら
    "smug": ("ドヤ顔", "relaxed", "得意げ"),
    "schemingGrin": ("悪だくみのにやり", "relaxed", "得意げ"),
    "catSmile": ("ねこ口でにんまり", "relaxed", "得意げ"),
    "cheekyTongue": ("あっかんべー", "relaxed", "得意げ"),
    # おだやか
    "relieved": ("ほっとする", "relaxed", "おだやか"),
    "sleepyYawn": ("眠そうなあくび", "relaxed", "おだやか"),
    "skeptical": ("ジト目・うたがう", "neutral", "おだやか"),
    "confused": ("こまり顔・よくわからない", "neutral", "おだやか"),
    # 怒り
    "puffedPout": ("ほっぺをふくらませてむくれる", "angry", "怒り"),
    "angryGlare": ("にらむ", "angry", "怒り"),
    "grittedTeeth": ("くやしくて歯を食いしばる", "angry", "怒り"),
    "furiousShout": ("ブチギレて叫ぶ", "angry", "怒り"),
    "disgust": ("うわっと引く", "angry", "怒り"),
    # かなしい
    "bittersweet": ("苦笑い", "sad", "かなしい"),
    "quietSadness": ("しょんぼり", "sad", "かなしい"),
    "puppyEyes": ("うるうるおねだり", "sad", "かなしい"),
    "sobbing": ("号泣", "sad", "かなしい"),
    "exhausted": ("ぐったり", "sad", "かなしい"),
    "scrunchedFace": ("><の顔でぎゅっとがまん", "sad", "かなしい"),
    # おどろき
    "surprisedOh": ("おおっと驚く", "surprised", "おどろき"),
    "frightened": ("おびえる", "surprised", "おどろき"),
    "goofyBlank": ("ぽかーん", "surprised", "おどろき"),
    # ふざける（たまにだけ）
    "crossEyed": ("寄り目でふざける", "happy", "ふざける"),
    "fishFace": ("おちょぼ口の変顔", "happy", "ふざける"),
    "sneeze": ("くしゃみ", "surprised", "ふざける"),
}
# 例文（AI へのルールの例に使う）
EXAMPLES = {
    "smug": "ふふん、あたしの勝ちね。",
    "bashful": "べ、別にうれしくなんかないし。",
    "puffedPout": "もう、ひどいじゃない。",
    "surprisedOh": "おおっ、それはすごいかも。",
}
GROUP_ORDER = ("うれしい", "得意げ", "おだやか", "怒り", "かなしい", "おどろき", "ふざける", "そのほか")


@dataclass
class Face:
    name: str  # VRM の表情名
    label: str  # 説明
    emotion: str  # 元になる感情（声のスタイル・体の動き）
    group: str


def read_vrm_expressions(path: Path) -> list[str]:
    """VRM（.vrm / .glb）の中にある、独自の表情（custom）の名前"""
    with open(path, "rb") as f:
        head = f.read(20)
        if len(head) < 20 or head[:4] != b"glTF":
            return []
        clen, ctype = struct.unpack("<I4s", head[12:20])
        if ctype != b"JSON":
            return []
        j = json.loads(f.read(clen))
    ext = j.get("extensions") or {}
    if "VRMC_vrm" in ext:  # VRM 1.0
        return list(((ext["VRMC_vrm"].get("expressions") or {}).get("custom") or {}).keys())
    if "VRM" in ext:  # VRM 0.x（プリセットでない表情）
        groups = (ext["VRM"].get("blendShapeMaster") or {}).get("blendShapeGroups") or []
        return [g.get("name") for g in groups if g.get("name") and (g.get("presetName") or "unknown") == "unknown"]
    return []


def load_faces(vrm_path: Path, setting) -> list[Face]:
    """使える表情の一覧。setting は config の avatar.faces（auto / false / {表情名: 説明}）"""
    if setting is False or (isinstance(setting, str) and setting.lower() in ("false", "off", "none")):
        return []
    try:
        names = read_vrm_expressions(vrm_path) if vrm_path.exists() else []
    except Exception as e:  # 壊れたファイルなど
        log.warning("モデルの表情を読めませんでした（%s）: %s", vrm_path.name, e)
        names = []
    extra = setting if isinstance(setting, dict) else {}
    faces: list[Face] = []
    for n in names:
        if n in extra:
            continue
        if n in LIBRARY:
            label, emo, group = LIBRARY[n]
            faces.append(Face(n, label, emo, group))
    # config で書いた表情（説明を変える・知らない表情を使う）
    for n, v in extra.items():
        if v in (False, None):
            faces = [f for f in faces if f.name != n]
            continue
        if n not in names:
            log.warning("avatar.faces の「%s」はモデルにない表情なので使いません", n)
            continue
        if isinstance(v, dict):
            label = str(v.get("label") or v.get("desc") or n)
            emo = str(v.get("emotion") or "neutral")
        else:
            label, emo = str(v), (LIBRARY.get(n, ("", "neutral", ""))[1])
        if emo not in BASE_EMOTIONS:
            emo = "neutral"
        faces.append(Face(n, label, emo, LIBRARY.get(n, ("", "", "そのほか"))[2] or "そのほか"))
    faces.sort(key=lambda f: (GROUP_ORDER.index(f.group) if f.group in GROUP_ORDER else 99))
    return faces


def faces_prompt(faces: list[Face]) -> str:
    if not faces:
        return ""
    groups: dict[str, list[Face]] = {}
    for f in faces:
        groups.setdefault(f.group, []).append(f)
    lines = [
        "- 感情タグの代わりに、次の「表情タグ」も使えます（顔がその表情になります）。気持ちにぴったり合うときに使ってください。",
    ]
    for g, fs in groups.items():
        lines.append(f"  {g}: " + " ".join(f"[{f.name}]{f.label}" for f in fs))
    lines.append("  同じ表情タグばかり続けず、ふつうの感情タグとも混ぜてください。" + ("「ふざける」の表情は、たまにだけ使います。" if "ふざける" in groups else ""))
    ex = sorted((f for f in faces if f.name in EXAMPLES), key=lambda f: list(EXAMPLES).index(f.name))[:2]
    if len(ex) == 2:
        lines.append(f"  例: [{ex[0].name}]{EXAMPLES[ex[0].name]}[neutral]で、キミはどうなの？[{ex[1].name}]{EXAMPLES[ex[1].name]}")
    return "\n".join(lines)


def face_index(faces: list[Face]) -> dict[str, Face]:
    """タグ（小文字）→ 表情"""
    return {f.name.lower(): f for f in faces}
