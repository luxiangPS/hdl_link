

from __future__ import annotations

import hashlib

SCENE_PREFIX = "020103"
SCENE_TAIL = "0001"


def scene_sids(entity_id: str) -> tuple[str, str]:

    digest = hashlib.md5(entity_id.encode("utf-8")).hexdigest()[:12].upper()
    base = f"{SCENE_PREFIX}{digest}01"
    return f"{base}0001{SCENE_TAIL}", f"{base}0002{SCENE_TAIL}"
