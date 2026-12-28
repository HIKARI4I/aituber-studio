from __future__ import annotations

import time
import uuid
from dataclasses import asdict, dataclass, field
from typing import Callable


@dataclass
class Comment:
    author: str
    text: str
    platform: str = "manual"  # youtube | twitch | manual
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    received_at: float = field(default_factory=time.time)
    priority: int = 0  # スパチャ・ビッツなどは 1 以上
    amount: str = ""  # "¥500" など
    is_owner: bool = False
    is_moderator: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


CommentHandler = Callable[[Comment], None]


class ChatSource:
    """コメント取得元の共通インターフェース。"""

    name = "source"

    def __init__(self, on_comment: CommentHandler):
        self.on_comment = on_comment
        self.status = "停止中"

    async def run(self) -> None:  # pragma: no cover - interface
        raise NotImplementedError
