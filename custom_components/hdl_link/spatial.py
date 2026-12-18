

from __future__ import annotations

import copy
import logging
from datetime import datetime, timezone
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store

LOGGER = logging.getLogger(__name__)


STORAGE_VERSION = 1
SCHEMA_VERSION = 2
STORAGE_KEY = "hdl_link.spatial"


SITE_KEY_HOME = "home:"
SITE_KEY_GW = "gw:"
DEFAULT_SITE_ID = "site:default"

DEFAULT_ROOM_HEIGHT = 2.8
DEFAULT_FLOOR_ID = "f1"
ROOM_GAP = 0.18


CLOUD_ROOM_W = 3.6
CLOUD_ROOM_D = 3.2
CLOUD_ROW_COLS = 3


CLOUD_ROOM_SIZE: dict[str, tuple[float, float]] = {
    "living": (5.2, 4.2),
    "dining": (3.4, 3.0),
    "master": (3.8, 3.4),
    "bedroom": (3.6, 3.2),
    "study": (3.0, 2.8),
    "kitchen": (3.0, 2.6),
    "bath": (2.4, 2.0),
    "balcony": (3.0, 1.8),
    "hall": (1.8, 3.6),
    "storage": (2.2, 2.0),
    "laundry": (2.6, 2.2),
    "recreation": (4.0, 3.4),
    "outdoor": (3.0, 2.6),
}


SMALL_ROOM_TYPES = {"bath", "storage", "balcony", "laundry"}


AUTO_FLAG = "auto"


SURFACE_BY_DOMAIN: dict[str, str] = {
    "light": "ceiling",
    "fan": "ceiling",
    "climate": "wall",
    "sensor": "wall",
    "binary_sensor": "wall",
    "switch": "wall",
    "button": "wall",
    "media_player": "wall",
    "cover": "left",
}

SURFACES = ("ceiling", "wall", "left", "right", "floor")


LAYOUT_FORMAT = "hdl.room-layout"
LAYOUT_VERSION = 1
LAYOUT_MAX_FLOORS = 8
LAYOUT_MAX_ROOMS = 60
LAYOUT_MAX_FURNITURE = 24


SPREAD_CAP = 6


ROOM_KEYWORDS: dict[str, tuple[str, ...]] = {
    "living": ("客厅", "起居", "living", "大厅"),
    "dining": ("餐厅", "dining", "餐桌"),
    "master": ("主卧", "主卧室", "master"),
    "bedroom": ("次卧", "客卧", "卧室", "bedroom", "儿童房"),
    "study": ("书房", "study", "工作间"),
    "kitchen": ("厨房", "kitchen", "餐厨"),
    "bath": ("卫生间", "浴室", "洗手间", "主卫", "客卫", "公卫", "卫", "bath"),
    "balcony": ("阳台", "balcony"),
    "hall": ("走廊", "通道", "玄关", "过道", "hall"),
    "storage": ("储物", "储藏", "杂物", "衣帽间", "设备间", "工具间", "storage"),
    "laundry": ("洗衣", "家政", "laundry"),
    "recreation": ("休闲", "娱乐", "影音", "健身", "recreation"),
    "outdoor": ("户外", "露台", "花园", "庭院", "outdoor"),
}


TEMPLATES: dict[str, dict[str, Any]] = {
    "1b1l": {
        "name": "一房一厅",
        "rooms": 4,
        "rows": [
            [("客厅", "living", 4.6, 4.0), ("卧室", "bedroom", 3.6, 3.2)],
            [("厨房", "kitchen", 2.6, 2.2), ("卫生间", "bath", 2.0, 1.9)],
        ],
    },
    "2b1l": {
        "name": "两房一厅",
        "rooms": 5,
        "rows": [
            [("客厅", "living", 5.0, 4.2), ("主卧", "master", 3.8, 3.4)],
            [("次卧", "bedroom", 3.2, 3.0), ("厨房", "kitchen", 2.6, 2.2),
             ("卫生间", "bath", 2.0, 1.9)],
        ],
    },
    "3b2l": {
        "name": "三房两厅",
        "rooms": 8,
        "rows": [
            [("客厅", "living", 5.2, 4.4), ("餐厅", "dining", 3.4, 3.0)],
            [("主卧", "master", 3.8, 3.4), ("次卧", "bedroom", 3.2, 3.0),
             ("书房", "study", 2.8, 2.6)],
            [("厨房", "kitchen", 2.8, 2.4), ("卫生间", "bath", 2.2, 2.0),
             ("阳台", "balcony", 2.4, 1.8)],
        ],
    },
    "custom": {
        "name": "自定义",
        "rooms": 1,
        "rows": [[("客厅", "living", 5.2, 4.2)]],
    },
}


def _r(value: float) -> float:

    return round(float(value), 2)


def _clamp(value: Any, low: float, high: float, fallback: float) -> float:

    try:
        num = float(value)
    except (TypeError, ValueError):
        return fallback
    if num != num:
        return fallback
    return min(high, max(low, num))


def auto_layout(entity_ids: list[str], width: float, depth: float, height: float) -> dict[str, dict]:

    groups: dict[str, list[str]] = {}
    for entity_id in sorted(entity_ids):
        domain = entity_id.split(".", 1)[0]
        groups.setdefault(SURFACE_BY_DOMAIN.get(domain, "wall"), []).append(entity_id)

    layout: dict[str, dict] = {}

    for surface, items in groups.items():
        count = len(items)

        if surface == "ceiling":
            cols = max(2, min(4, int(round(count ** 0.5)) or 2))
            rows = (count + cols - 1) // cols
            for i, entity_id in enumerate(items):
                col = i % cols
                row = i // cols
                layout[entity_id] = {
                    "surface": "ceiling",
                    "x": _r(-width / 2 + width * (col + 1) / (cols + 1)),
                    "y": _r(height - 0.06),
                    "z": _r(-depth / 2 + depth * (row + 1) / (rows + 1)),
                }

        elif surface == "floor":
            cols = max(2, min(4, int(round(count ** 0.5)) or 2))
            rows = (count + cols - 1) // cols
            for i, entity_id in enumerate(items):
                col = i % cols
                row = i // cols
                layout[entity_id] = {
                    "surface": "floor",
                    "x": _r(-width / 2 + width * (col + 1) / (cols + 1)),
                    "y": 0.0,
                    "z": _r(-depth / 2 + depth * (row + 1) / (rows + 1)),
                }

        elif surface == "left":
            for i, entity_id in enumerate(items):
                layout[entity_id] = {
                    "surface": "left",
                    "x": _r(-width / 2 + 0.09),
                    "y": _r(1.5),
                    "z": _r(-depth / 2 + depth * (i + 1) / (count + 1)),
                }

        else:
            half = max(1, (count + 1) // 2)
            for i, entity_id in enumerate(items):
                upper = i % 2 == 0
                layout[entity_id] = {
                    "surface": "wall",
                    "x": _r(-width / 2 + width * ((i // 2) + 1) / (half + 1)),
                    "y": _r(height * (0.78 if upper else 0.55)),
                    "z": _r(-depth / 2 + 0.08),
                }


    for item in layout.values():
        item[AUTO_FLAG] = True
    return layout


def build_rooms(rows: list[list[tuple[str, str, float, float]]], height: float) -> list[dict]:

    rooms: list[dict] = []
    z_cursor = 0.0

    for row in rows:
        row_w = sum(item[2] for item in row) + ROOM_GAP * (len(row) - 1)
        row_d = max(item[3] for item in row)
        x_cursor = -row_w / 2
        for name, rtype, w, d in row:
            rooms.append(
                {
                    "name": name,
                    "type": rtype,
                    "w": float(w),
                    "d": float(d),
                    "x": _r(x_cursor + w / 2),
                    "z": _r(z_cursor + row_d / 2),
                }
            )
            x_cursor += w + ROOM_GAP
        z_cursor += row_d + ROOM_GAP

    total_d = z_cursor - ROOM_GAP if rows else 0.0
    for room in rooms:
        room["z"] = _r(room["z"] - total_d / 2)
        room["h"] = float(height)
    return rooms


def build_cloud_space(rows: list[dict]) -> dict[str, Any]:

    floors_raw = [row for row in rows if str(row.get("roomType") or "").upper() == "FLOOR"]
    rooms_raw = [row for row in rows if str(row.get("roomType") or "").upper() != "FLOOR"]

    if not floors_raw:
        floors_raw = [{"uid": "", "roomName": "1 层"}]

    floors: dict[str, dict] = {}
    order: list[str] = []
    parent_to_floor: dict[str, str] = {}
    for index, row in enumerate(floors_raw, 1):
        fid = f"f{index}"
        name = _row_name(row) or f"{index} 层"
        floors[fid] = {"id": fid, "name": name, "uid": _row_uid(row), "rooms": {}}
        order.append(fid)

        for key in ("uid", "roomId"):
            parent = str(row.get(key) or "").strip()
            if parent:
                parent_to_floor[parent] = fid

    counters = {fid: 0 for fid in order}
    pending: dict[str, list[dict]] = {fid: [] for fid in order}
    for row in rooms_raw:

        fid = parent_to_floor.get(str(row.get("parentId") or "").strip()) or order[0]
        counters[fid] += 1
        seq = counters[fid]
        rid = f"{fid}-r{seq}"
        name = _row_name(row) or f"房间 {seq}"
        rtype = _guess_type(name) or "room"
        width, depth = CLOUD_ROOM_SIZE.get(rtype, (CLOUD_ROOM_W, CLOUD_ROOM_D))
        pending[fid].append(
            {
                "id": rid,
                "name": name,
                "uid": _row_uid(row),
                "type": rtype,
                "w": width,
                "d": depth,
                "h": DEFAULT_ROOM_HEIGHT,
                "x": 0.0,
                "z": 0.0,
                "devices": {},
            }
        )


    for fid in order:
        _stack_rooms(pending[fid])
        for room in pending[fid]:
            floors[fid]["rooms"][room["id"]] = room

    return {"floors": floors, "order": order, "active": order[0] if order else None}


def _stack_rooms(rooms: list[dict]) -> None:

    if not rooms:
        return
    line_depth: dict[int, float] = {}
    for index, room in enumerate(rooms):
        line = index // CLOUD_ROW_COLS
        line_depth[line] = max(line_depth.get(line, 0.0), float(room.get("d") or 0))
    line_z: dict[int, float] = {}
    cursor = 0.0
    for line in sorted(line_depth):
        line_z[line] = cursor
        cursor += line_depth[line] + ROOM_GAP
    line_x: dict[int, float] = {}
    for index, room in enumerate(rooms):
        line = index // CLOUD_ROW_COLS
        width = float(room.get("w") or 0)
        room["x"] = _r(line_x.get(line, 0.0) + width / 2)
        room["z"] = _r(line_z[line])
        line_x[line] = line_x.get(line, 0.0) + width + ROOM_GAP


def _row_uid(row: dict) -> str:

    return str(row.get("uid") or row.get("roomId") or "").strip()


def _row_name(row: dict) -> str:

    return str(row.get("roomName") or row.get("name") or "").strip()


def _guess_type(name: str) -> str:

    low = name.lower()
    for room_type, words in ROOM_KEYWORDS.items():
        for word in words:
            if word and word.lower() in low:
                return room_type
    return ""


def _overlaps(x: float, z: float, w: float, d: float, room: dict) -> bool:

    limit = ROOM_GAP - 0.002
    return abs(float(room.get("x") or 0.0) - x) < (
        float(room.get("w") or 0.0) + w
    ) / 2 + limit and abs(float(room.get("z") or 0.0) - z) < (
        float(room.get("d") or 0.0) + d
    ) / 2 + limit


def _pack_slots(rooms: list[dict], count: int) -> list[tuple[float, float]]:

    if count <= 0:
        return []
    if not rooms:
        return [
            (
                _r((i % CLOUD_ROW_COLS) * (CLOUD_ROOM_W + ROOM_GAP) + CLOUD_ROOM_W / 2),
                _r((i // CLOUD_ROW_COLS) * (CLOUD_ROOM_D + ROOM_GAP)),
            )
            for i in range(count)
        ]

    min_x = min(float(r.get("x") or 0.0) - float(r.get("w") or 0.0) / 2 for r in rooms)
    max_x = max(float(r.get("x") or 0.0) + float(r.get("w") or 0.0) / 2 for r in rooms)
    max_z = max(float(r.get("z") or 0.0) + float(r.get("d") or 0.0) / 2 for r in rooms)

    slots: list[tuple[float, float]] = []
    occupied: list[dict] = list(rooms)
    span = max_x - min_x

    per_line = max(1, int((span + ROOM_GAP) // (CLOUD_ROOM_W + ROOM_GAP)))
    center_x = (min_x + max_x) / 2
    z = max_z + ROOM_GAP + CLOUD_ROOM_D / 2
    guard = 0
    while len(slots) < count and guard < 40:
        guard += 1
        n = min(count - len(slots), per_line)
        total_w = n * (CLOUD_ROOM_W + ROOM_GAP) - ROOM_GAP
        x = center_x - total_w / 2 + CLOUD_ROOM_W / 2
        for _ in range(n):
            if all(
                not _overlaps(x, z, CLOUD_ROOM_W, CLOUD_ROOM_D, room) for room in occupied
            ):
                slots.append((_r(x), _r(z)))
                occupied.append({"x": x, "z": z, "w": CLOUD_ROOM_W, "d": CLOUD_ROOM_D})
            x += CLOUD_ROOM_W + ROOM_GAP
        z += CLOUD_ROOM_D + ROOM_GAP
    return slots


def merge_cloud_space(
    rows: list[dict], current: dict[str, Any]
) -> tuple[dict[str, Any], int, int]:

    floors_now: dict[str, dict] = current.get("floors") or {}
    if not any((floor or {}).get("rooms") for floor in floors_now.values()):
        space = build_cloud_space(rows)
        total = sum(len(f.get("rooms") or {}) for f in space["floors"].values())
        return space, total, 0

    skeleton = build_cloud_space(rows)
    cloud_order = list(skeleton["order"])
    local_order = [fid for fid in (current.get("order") or []) if fid in floors_now]
    for fid in floors_now:
        if fid not in local_order:
            local_order.append(fid)


    mapping: dict[str, str] = {}
    used: set[str] = set()
    for fid in cloud_order:
        uid = str(skeleton["floors"][fid].get("uid") or "")
        name = skeleton["floors"][fid]["name"]
        target = None
        if uid:
            target = next(
                (
                    lid
                    for lid in local_order
                    if lid not in used and str(floors_now[lid].get("uid") or "") == uid
                ),
                None,
            )
        if target is None:
            target = next(
                (
                    lid
                    for lid in local_order
                    if lid not in used and str(floors_now[lid].get("name") or "") == name
                ),
                None,
            )
        if target is None:
            target = next((lid for lid in local_order if lid not in used), None)
        if target is not None:
            mapping[fid] = target
            used.add(target)
            if uid and not str(floors_now[target].get("uid") or ""):
                floors_now[target]["uid"] = uid
    counter = len(floors_now)
    for fid in cloud_order:
        if fid in mapping:
            continue
        counter += 1
        new_id = f"f{counter}"
        while new_id in floors_now:
            counter += 1
            new_id = f"f{counter}"
        floors_now[new_id] = {
            "id": new_id,
            "name": skeleton["floors"][fid]["name"],
            "uid": str(skeleton["floors"][fid].get("uid") or ""),
            "rooms": {},
        }
        mapping[fid] = new_id
        used.add(new_id)

    added = 0
    renamed = 0
    for fid in cloud_order:
        floor = floors_now[mapping[fid]]
        floor["rooms"] = floor.get("rooms") or {}
        cloud_name = skeleton["floors"][fid]["name"]
        if str(floor.get("name") or "") != cloud_name:
            floor["name"] = cloud_name
            renamed += 1
        taken: set[str] = set()
        pending: list[dict] = []
        for cloud_room in skeleton["floors"][fid]["rooms"].values():
            name = cloud_room["name"]
            uid = str(cloud_room.get("uid") or "")
            local = None

            if uid:
                local = next(
                    (
                        room
                        for room in floor["rooms"].values()
                        if room["id"] not in taken and str(room.get("uid") or "") == uid
                    ),
                    None,
                )
            if local is None:
                local = next(
                    (
                        room
                        for room in floor["rooms"].values()
                        if room["id"] not in taken and str(room.get("name") or "") == name
                    ),
                    None,
                )
            if local is None:
                guess = _guess_type(name)
                if guess:
                    local = next(
                        (
                            room
                            for room in floor["rooms"].values()
                            if room["id"] not in taken
                            and str(room.get("type") or "") == guess
                        ),
                        None,
                    )
            if local is not None:
                taken.add(local["id"])
                if uid and str(local.get("uid") or "") != uid:
                    local["uid"] = uid
                if str(local.get("name") or "") != name:
                    local["name"] = name
                    renamed += 1
                continue
            pending.append(cloud_room)


        if not pending:
            continue
        slots = _pack_slots(list(floor["rooms"].values()), len(pending))
        for cloud_room, (x, z) in zip(pending, slots):
            seq = len(floor["rooms"]) + 1
            rid = f"{mapping[fid]}-r{seq}"
            while rid in floor["rooms"]:
                seq += 1
                rid = f"{mapping[fid]}-r{seq}"
            floor["rooms"][rid] = {
                "id": rid,
                "name": cloud_room["name"],
                "uid": str(cloud_room.get("uid") or ""),
                "type": _guess_type(cloud_room["name"]) or "room",
                "w": CLOUD_ROOM_W,
                "d": CLOUD_ROOM_D,
                "h": DEFAULT_ROOM_HEIGHT,
                "x": x,
                "z": z,
                "devices": {},
            }
            added += 1

    order = [lid for lid in local_order if lid in floors_now]
    for lid in floors_now:
        if lid not in order:
            order.append(lid)
    active = current.get("active")
    if active not in floors_now:
        active = order[0] if order else None
    return {"floors": floors_now, "order": order, "active": active}, added, renamed


_ROOM_SUFFIXES = ("区", "间", "室", "房")


def _room_variants(room_name: str) -> list[str]:

    full = str(room_name or "").strip().lower()
    out = [full] if len(full) >= 2 else []
    for suffix in _ROOM_SUFFIXES:
        if full.endswith(suffix):
            short = full[:-1]
            if len(short) >= 2 and short not in out:
                out.append(short)
            break
    return out


def _entity_display_name(hass: HomeAssistant, entity_id: str) -> str:

    state = hass.states.get(entity_id) if hass else None
    name = str((state.attributes.get("friendly_name") if state else "") or "").strip()
    if name:
        return name
    try:
        from homeassistant.helpers import entity_registry as er

        item = er.async_get(hass).async_get(entity_id)
        if item is not None:
            return str(item.original_name or item.name or "").strip() or entity_id
    except Exception:
        pass
    return entity_id.split(".", 1)[-1]


def _match_floor(text: str, floor_names: dict[str, str]) -> str | None:

    lowered = str(text or "").lower()
    best: tuple[str, int] | None = None
    for fid, floor_name in floor_names.items():
        word = str(floor_name or "").strip().lower()
        if not word or word not in lowered:
            continue
        if best is None or len(word) > best[1]:
            best = (fid, len(word))
    return best[0] if best else None


def _match_room(name: str, rooms: list[dict], floor: str | None = None,
                floor_of: dict[str, str] | None = None) -> str | None:

    text = str(name or "").lower()
    if not text:
        return None
    scope = rooms
    if floor and floor_of:
        scoped = [room for room in rooms if floor_of.get(room["id"]) == floor]
        scope = scoped or rooms
    hits: list[tuple[int, int, str]] = []
    for room in scope:
        for word in _room_variants(room.get("name")):
            pos = text.find(word)
            if pos >= 0:
                hits.append((pos, -len(word), room["id"]))
                break
    if hits:
        hits.sort()
        return hits[0][2]
    for room in scope:
        for word in ROOM_KEYWORDS.get(room.get("type", ""), ()):
            if word and word.lower() in text:
                return room["id"]
    return None


def binding_sids(items: list[dict]) -> dict[str, list[str]]:

    out: dict[str, list[str]] = {}
    for item in items or []:
        if not isinstance(item, dict):
            continue
        uid = str(item.get("uId") or item.get("uid") or "").strip()
        if not uid:
            continue
        sids = out.setdefault(uid, [])
        for fn in item.get("functions") or []:
            sid = str((fn or {}).get("sid") or "").strip()
            if sid and sid not in sids:
                sids.append(sid)
    return out


def _too_close(pos: dict, occupied: list[dict]) -> bool:

    for other in occupied:
        if str(other.get("surface") or "") != str(pos.get("surface") or ""):
            continue
        if (
            abs(float(other.get("x") or 0) - float(pos.get("x") or 0)) < 0.35
            and abs(float(other.get("z") or 0) - float(pos.get("z") or 0)) < 0.35
        ):
            return True
    return False


def extra_positions(room: dict, count: int, occupied: list[dict]) -> list[dict]:

    if count <= 0:
        return []
    width = float(room.get("w") or CLOUD_ROOM_W)
    depth = float(room.get("d") or CLOUD_ROOM_D)
    height = float(room.get("h") or DEFAULT_ROOM_HEIGHT)

    base = auto_layout([f"dev{i:03d}.x" for i in range(count)], width, depth, height)
    order = sorted(base)
    attempt = 0
    trial: dict[str, dict] = {}
    while attempt < 10:
        trial = {}
        shift = 0.22 * attempt
        squeeze = 0.18 * (attempt % 3)
        for index, key in enumerate(order):
            pos = dict(base[key])
            pos["x"] = _r(
                max(-width / 2 + 0.25, min(width / 2 - 0.25, float(pos["x"]) + shift))
            )
            pos["z"] = _r(
                max(-depth / 2 + 0.25, min(depth / 2 - 0.25, float(pos["z"]) + squeeze))
            )
            trial[f"slot{index}"] = pos
        if not any(_too_close(pos, occupied) for pos in trial.values()):
            break
        attempt += 1
    return [trial[f"slot{i}"] for i in range(count) if f"slot{i}" in trial]


def _empty_site() -> dict[str, Any]:

    return {
        "name": "",
        "home_id": "",
        "gws": [],
        "entry_ids": [],
        "floors": {},
        "order": [],
        "active": None,
        "parked": [],
        "parked_auto": [],
        "cloud": {},
    }


def _site_is_hollow(site: Any) -> bool:

    if not isinstance(site, dict):
        return True
    if site.get("gws") or site.get("entry_ids") or site.get("parked"):
        return False
    floors = site.get("floors")
    for floor in (floors.values() if isinstance(floors, dict) else []):
        if not isinstance(floor, dict):
            continue
        rooms = floor.get("rooms")
        for room in (rooms.values() if isinstance(rooms, dict) else []):
            if not isinstance(room, dict):
                continue
            if room.get("placed") or room.get("furniture") or room.get("devices"):
                return False
    return True


def _normalize_space(data: Any) -> dict[str, Any]:

    if not isinstance(data, dict):
        return {"floors": {}, "order": [], "active": None, "parked": [], "cloud": {}}

    floors = data.get("floors")
    if isinstance(floors, dict) and floors:
        order = [f for f in data.get("order", []) if f in floors]
        for fid in floors:
            if fid not in order:
                order.append(fid)
        active = data.get("active") if data.get("active") in floors else order[0]
        cloud = data.get("cloud")
        return {
            "floors": floors,
            "order": order,
            "active": active,
            "parked": [e for e in (data.get("parked") or []) if isinstance(e, str)],

            "cloud": cloud if isinstance(cloud, dict) else {},
        }

    rooms = data.get("rooms")
    if isinstance(rooms, dict) and rooms:
        new_rooms: dict[str, dict] = {}
        offset = 0.0
        for rid, room in rooms.items():
            width = float(room.get("w") or 6.4)
            depth = float(room.get("d") or 5.2)
            new_rooms[rid] = {
                "id": rid,
                "name": room.get("name") or rid,
                "type": "living",
                "w": width,
                "d": depth,
                "h": float(room.get("h") or DEFAULT_ROOM_HEIGHT),
                "x": _r(offset + width / 2),
                "z": 0.0,
                "devices": room.get("devices") or {},
            }
            offset += width + ROOM_GAP
        floor = {"id": DEFAULT_FLOOR_ID, "name": "1 层", "rooms": new_rooms}
        return {
            "floors": {DEFAULT_FLOOR_ID: floor},
            "order": [DEFAULT_FLOOR_ID],
            "active": DEFAULT_FLOOR_ID,
            "parked": [e for e in (data.get("parked") or []) if isinstance(e, str)],
            "cloud": data.get("cloud") if isinstance(data.get("cloud"), dict) else {},
        }

    return {"floors": {}, "order": [], "active": None, "parked": [], "cloud": {}}


def _split_doc(data: Any) -> dict[str, Any]:

    if isinstance(data, dict) and isinstance(data.get("sites"), dict) and data["sites"]:
        sites: dict[str, dict] = {}
        for sid, raw in data["sites"].items():
            if not isinstance(raw, dict):
                continue
            site = _empty_site()
            site.update({k: v for k, v in raw.items() if k in site})
            site.update(_normalize_space(raw))
            site["gws"] = [g for g in (raw.get("gws") or []) if isinstance(g, str)]
            site["entry_ids"] = [i for i in (raw.get("entry_ids") or []) if isinstance(i, str)]


            site["parked_auto"] = [
                e
                for e in (
                    raw.get("parked_auto")
                    if isinstance(raw.get("parked_auto"), list)
                    else site["parked"]
                )
                if isinstance(e, str)
            ]
            site["name"] = str(raw.get("name") or "")
            site["home_id"] = str(raw.get("home_id") or "")
            sites[str(sid)] = site
        active = str(data.get("active_site") or "")
        if active not in sites:
            active = next(iter(sites), "")
        return {"version": SCHEMA_VERSION, "active_site": active, "sites": sites}

    space = _normalize_space(data)
    if not space["floors"]:
        return {"version": SCHEMA_VERSION, "active_site": "", "sites": {}}
    home = str((space.get("cloud") or {}).get("home_id") or "").strip()
    sid = f"{SITE_KEY_HOME}{home}" if home else DEFAULT_SITE_ID
    site = _empty_site()
    site.update(space)
    site["home_id"] = home
    site["parked_auto"] = list(site["parked"])
    return {"version": SCHEMA_VERSION, "active_site": sid, "sites": {sid: site}}


class SpatialStore:


    def __init__(self, hass: HomeAssistant) -> None:
        self._hass = hass
        self._store: Store[dict[str, Any]] = Store(
            hass, STORAGE_VERSION, STORAGE_KEY, minor_version=1
        )


        self._doc: dict[str, Any] = {
            "version": SCHEMA_VERSION,
            "active_site": "",
            "sites": {},
        }
        self._data: dict[str, Any] = _empty_site()
        self._site: str = ""
        self._loaded = False


    async def async_load(self) -> None:
        if self._loaded:
            return
        data = await self._store.async_load()
        self._doc = _split_doc(data)
        sites = self._doc["sites"]
        sid = str(self._doc.get("active_site") or "")
        if sid not in sites:
            sid = next(iter(sites), "")
        self._site = sid
        self._data = sites[sid] if sid else _empty_site()
        self._loaded = True

    def _normalize(self, data: Any) -> dict[str, Any]:

        return _normalize_space(data)

    async def async_save(self) -> None:
        if not self._site:

            self._site = (
                str(self._doc.get("active_site") or "")
                or next(iter(self._doc.get("sites") or {}), "")
                or DEFAULT_SITE_ID
            )
            self._doc.setdefault("sites", {})[self._site] = self._data
        self._doc["sites"][self._site] = self._data
        await self._store.async_save(self._doc)


    @staticmethod
    def site_id(home_id: Any = None, gw_id: Any = None) -> str:

        home = str(home_id or "").strip()
        if home:
            return f"{SITE_KEY_HOME}{home}"
        gw = str(gw_id or "").strip()
        if gw:
            return f"{SITE_KEY_GW}{gw}"
        return DEFAULT_SITE_ID

    @property
    def hass(self) -> HomeAssistant:
        return self._hass

    @property
    def site(self) -> str:
        return self._site

    @property
    def active_site(self) -> str:

        return str(self._doc.get("active_site") or "")

    def site_entry_ids(self) -> list[str]:

        return [i for i in (self._data.get("entry_ids") or []) if isinstance(i, str)]

    def site_home_id(self) -> str:

        return str(self._data.get("home_id") or "")

    async def async_use_site(
        self,
        site_id: Any,
        *,
        name: str = "",
        home_id: Any = "",
        gw_id: Any = "",
        entry_id: str = "",
        remember: bool = False,
    ) -> bool:

        await self.async_load()
        sid = str(site_id or DEFAULT_SITE_ID)
        created = False
        if sid != self._site:
            if self._site:
                self._doc["sites"][self._site] = self._data
            site = self._doc["sites"].get(sid)
            if site is None:
                site = _empty_site()
                self._doc["sites"][sid] = site
                created = True
            self._site = sid
            self._data = site

        changed = created

        if sid != DEFAULT_SITE_ID and self._site != DEFAULT_SITE_ID:
            hollow = self._doc["sites"].get(DEFAULT_SITE_ID)
            if hollow is not None and _site_is_hollow(hollow):
                self._doc["sites"].pop(DEFAULT_SITE_ID, None)
                if self._doc.get("active_site") == DEFAULT_SITE_ID:
                    self._doc["active_site"] = sid
                changed = True
        if name and not self._data.get("name"):
            self._data["name"] = str(name)
            changed = True
        if home_id and str(self._data.get("home_id") or "") != str(home_id):
            self._data["home_id"] = str(home_id)
            changed = True
        for key, value in (("gws", gw_id), ("entry_ids", entry_id)):
            value = str(value or "").strip()
            if not value:
                continue
            items = self._data.setdefault(key, [])
            if value not in items:
                items.append(value)
                changed = True
        if remember and self._doc.get("active_site") != sid:
            self._doc["active_site"] = sid
            await self.async_save()
            return created
        if changed:
            await self.async_save()
        return created

    async def async_switch_site(self, site_id: str) -> bool:

        await self.async_load()
        if str(site_id) not in self._doc["sites"]:
            return False
        await self.async_use_site(site_id, remember=True)
        return True

    async def async_rename_site(self, name: str) -> str:

        await self.async_load()
        title = str(name or "").strip()[:40]
        if not title:
            return ""
        self._data["name"] = title
        await self.async_save()
        return title

    def site_name(self, site_id: str | None = None) -> str:
        sid = site_id or self._site
        site = (self._doc.get("sites") or {}).get(sid) or {}
        return str(site.get("name") or "")

    def sites_payload(self) -> list[dict]:

        out: list[dict] = []
        for index, (sid, site) in enumerate((self._doc.get("sites") or {}).items(), start=1):
            floors = site.get("floors") or {}
            rooms = sum(len(floor.get("rooms") or {}) for floor in floors.values())
            placed = sum(
                len(room.get("devices") or {})
                for floor in floors.values()
                for room in (floor.get("rooms") or {}).values()
            )
            gws = [g for g in (site.get("gws") or []) if isinstance(g, str)]
            out.append(
                {
                    "id": sid,
                    "name": str(site.get("name") or "") or f"空间 {index}",
                    "home_id": str(site.get("home_id") or ""),
                    "gws": gws,
                    "gateways": len(gws),
                    "rooms": rooms,
                    "placed": placed,
                    "active": sid == self._site,
                }
            )
        return out

    async def async_detach_entry(self, entry_id: str, gw_id: str = "") -> int:

        await self.async_load()
        sites = self._doc.get("sites") or {}
        for sid in list(sites):
            site = sites[sid]
            site["entry_ids"] = [i for i in site.get("entry_ids") or [] if i != entry_id]
            if gw_id:
                site["gws"] = [g for g in site.get("gws") or [] if g != gw_id]
            if not site["entry_ids"] and not site.get("floors"):
                sites.pop(sid, None)
                if self._site == sid:
                    self._site = ""
                    self._data = _empty_site()
        if not sites:
            self._doc["sites"] = {}
            self._doc["active_site"] = ""
            self._site = ""
            self._data = _empty_site()
        elif self._site not in sites:
            self._site = next(iter(sites))
            self._data = sites[self._site]
            self._doc["active_site"] = self._site
        await self.async_save()
        return len(sites)

    async def all_sites_devices(self) -> set[str]:

        await self.async_load()
        found: set[str] = set()
        for site in (self._doc.get("sites") or {}).values():
            for floor in (site.get("floors") or {}).values():
                for room in (floor.get("rooms") or {}).values():
                    found.update((room.get("devices") or {}).keys())
            found.update(site.get("parked") or [])
        return found

    async def async_purge_sites(self, gone: list[str]) -> int:

        await self.async_load()
        drop = set(gone)
        if not drop:
            return 0
        removed = 0
        for site in (self._doc.get("sites") or {}).values():
            for floor in (site.get("floors") or {}).values():
                for room in (floor.get("rooms") or {}).values():
                    devices = room.get("devices") or {}
                    for eid in [e for e in devices if e in drop]:
                        devices.pop(eid, None)
                        removed += 1
            parked = site.get("parked") or []
            if parked:
                site["parked"] = [e for e in parked if e not in drop]
            auto = site.get("parked_auto") or []
            if auto:
                site["parked_auto"] = [e for e in auto if e not in drop]
        if removed:
            await self.async_save()
        return removed

    @property
    def floors(self) -> dict[str, dict]:
        return self._data.setdefault("floors", {})

    @property
    def floor_order(self) -> list[str]:
        order = self._data.setdefault("order", [])
        clean: list[str] = []
        for fid in order:
            if fid in self.floors and fid not in clean:
                clean.append(fid)
        for fid in self.floors:
            if fid not in clean:
                clean.append(fid)
        if clean != order:
            self._data["order"] = clean
        return clean

    @property
    def active_floor_id(self) -> str | None:
        active = self._data.get("active")
        if active in self.floors:
            return active
        order = self.floor_order
        return order[0] if order else None

    def floor(self, floor_id: str | None = None) -> dict | None:
        fid = floor_id or self.active_floor_id
        return self.floors.get(fid) if fid else None

    def rooms(self, floor_id: str | None = None) -> dict[str, dict]:
        floor = self.floor(floor_id)
        return (floor or {}).get("rooms") or {}


    async def async_ensure(self, entity_ids: list[str], keep: set[str] | None = None) -> dict:

        await self.async_load()

        if not self.floors:


            fid = DEFAULT_FLOOR_ID
            self._data = {
                "floors": {fid: {"id": fid, "name": "1 层", "rooms": {}}},
                "order": [fid],
                "active": fid,
                "parked": [],
            }
        elif self.floor() is None:

            order = self.floor_order
            if order:
                self._data["active"] = order[0]

        await self._distribute(entity_ids)
        await self._drop_stale(entity_ids, keep)
        await self.async_save()
        return self._data

    def all_devices(self) -> dict[str, tuple[str, dict]]:

        found: dict[str, tuple[str, dict]] = {}
        for floor in self.floors.values():
            for room in (floor.get("rooms") or {}).values():
                for eid, pos in (room.get("devices") or {}).items():
                    found[eid] = (room["id"], pos)
        return found

    async def async_sync_cloud(self, home_id: Any, rows: list[dict]) -> int:

        result = await self.async_sync_space(home_id, rows, [], {})
        return result["added"] + result["renamed"]

    async def async_sync_space(
        self,
        home_id: Any,
        rows: list[dict],
        bindings: list[dict],
        sid_map: dict[str, list[str]],
        entity_ids: list[str] | None = None,
        groups: dict[str, str] | None = None,
    ) -> dict[str, int]:

        await self.async_load()
        result = {"added": 0, "renamed": 0, "placed": 0}
        if not rows:
            return result
        synced = self._data.get("cloud")
        if isinstance(synced, dict) and str(synced.get("home_id") or "") == str(home_id):
            return result
        space, added, renamed = merge_cloud_space(rows, self._data)
        if not space["floors"]:
            return result
        self._data["floors"] = space["floors"]
        self._data["order"] = space["order"]
        self._data["active"] = space["active"]
        self._data.setdefault("parked", [])
        placed = self._apply_bindings(bindings, sid_map)
        if entity_ids:
            placed += await self._distribute(entity_ids, groups)
        total = sum(len(floor.get("rooms") or {}) for floor in space["floors"].values())
        self._data["cloud"] = {
            "home_id": str(home_id),
            "rooms": total,
            "added": added,
            "renamed": renamed,
            "placed": placed,
        }
        await self.async_save()
        return {"added": added, "renamed": renamed, "placed": placed}

    async def async_resync_space(
        self,
        home_id: Any,
        rows: list[dict],
        bindings: list[dict],
        sid_map: dict[str, list[str]],
        entity_ids: list[str] | None = None,
        groups: dict[str, str] | None = None,
        keep: set[str] | None = None,
    ) -> dict[str, int]:

        await self.async_load()
        result = {"added": 0, "renamed": 0, "placed": 0, "kept": 0, "parked": 0}
        if not rows:
            return result
        result["kept"] = self._drop_auto_devices(keep)
        space, added, renamed = merge_cloud_space(rows, self._data)
        if not space["floors"]:
            return result
        self._data["floors"] = space["floors"]
        self._data["order"] = space["order"]
        self._data["active"] = space["active"]
        self._data.setdefault("parked", [])
        self._refresh_room_sizes()
        placed = self._apply_bindings(bindings, sid_map)
        if entity_ids:
            placed += await self._distribute(entity_ids, groups)
        total = sum(len(floor.get("rooms") or {}) for floor in space["floors"].values())
        self._data["cloud"] = {
            "home_id": str(home_id),
            "rooms": total,
            "added": added,
            "renamed": renamed,
            "placed": placed,
        }
        await self.async_save()
        return {
            "added": added,
            "renamed": renamed,
            "placed": placed,
            "kept": result["kept"],
            "parked": len(self._data.get("parked") or []),
            "rooms": total,
        }

    async def async_preview_resync(
        self,
        home_id: Any,
        rows: list[dict],
        bindings: list[dict],
        sid_map: dict[str, list[str]],
        entity_ids: list[str] | None = None,
        groups: dict[str, str] | None = None,
        keep: set[str] | None = None,
    ) -> dict[str, Any]:

        await self.async_load()
        empty = {
            "added": 0,
            "renamed": 0,
            "renamed_names": [],
            "kept": 0,
            "sizes": 0,
            "placed": 0,
            "moved": 0,
            "parked": 0,
            "parked_before": 0,
            "rooms": 0,
        }
        if not rows:
            return empty
        snapshot = self._data
        clone = copy.deepcopy(snapshot)
        self._data = clone
        try:
            before = self._membership()
            names_before = self._room_names()
            auto = self._drop_auto_devices(keep)
            space, added, renamed = merge_cloud_space(rows, clone)
            if not space["floors"]:
                return empty
            clone["floors"] = space["floors"]
            clone["order"] = space["order"]
            clone["active"] = space["active"]
            clone.setdefault("parked", [])
            sizes = self._refresh_room_sizes()
            placed = self._apply_bindings(bindings, sid_map)
            if entity_ids:
                placed += await self._distribute(entity_ids, groups)
            after = self._membership()
            names_after = self._room_names()
            moved = sum(1 for eid, rid in after.items() if before.get(eid) not in (None, rid))
            renamed_names = [
                names_after[rid]
                for rid, name in names_after.items()
                if rid in names_before and names_before[rid] != name
            ][:5]
            return {
                "added": added,
                "renamed": renamed,
                "renamed_names": renamed_names,
                "kept": auto,
                "sizes": sizes,
                "placed": placed,
                "moved": moved,
                "parked": len(clone.get("parked") or []),
                "parked_before": len(snapshot.get("parked") or []),
                "rooms": sum(len(f.get("rooms") or {}) for f in space["floors"].values()),
            }
        finally:

            self._data = snapshot

    def _membership(self) -> dict[str, str]:

        out: dict[str, str] = {}
        for floor in self.floors.values():
            for rid, room in (floor.get("rooms") or {}).items():
                for eid in (room.get("devices") or {}):
                    out[eid] = rid
        return out

    def _room_names(self) -> dict[str, str]:
        out: dict[str, str] = {}
        for floor in self.floors.values():
            for rid, room in (floor.get("rooms") or {}).items():
                out[rid] = str(room.get("name") or rid)
        return out

    def _drop_auto_devices(self, keep: set[str] | None = None) -> int:

        removed = 0
        for floor in self.floors.values():
            for room in (floor.get("rooms") or {}).values():
                devices = room.get("devices") or {}
                for eid in [
                    e
                    for e, pos in devices.items()
                    if e not in (keep or ())
                    and (not isinstance(pos, dict) or pos.get(AUTO_FLAG, True))
                ]:
                    devices.pop(eid, None)
                    removed += 1

                if not devices:
                    room["devices"] = {}
        return removed

    def _refresh_room_sizes(self) -> int:

        changed_floors: set[str] = set()
        count = 0
        for fid, floor in self.floors.items():
            for room in (floor.get("rooms") or {}).values():
                try:
                    width = float(room.get("w") or 0)
                    depth = float(room.get("d") or 0)
                except (TypeError, ValueError):
                    continue
                if abs(width - CLOUD_ROOM_W) > 0.01 or abs(depth - CLOUD_ROOM_D) > 0.01:
                    continue
                room_type = str(room.get("type") or "")

                if room_type in ("", "room"):
                    guessed = _guess_type(str(room.get("name") or ""))
                    if guessed:
                        room_type = guessed
                        room["type"] = guessed
                size = CLOUD_ROOM_SIZE.get(room_type)
                if not size:
                    continue
                room["w"], room["d"] = size
                changed_floors.add(fid)
                count += 1
        for fid in changed_floors:
            rooms = list(((self.floors.get(fid) or {}).get("rooms") or {}).values())
            _stack_rooms(rooms)
        return count

    def _apply_bindings(self, bindings: list[dict], sid_map: dict[str, list[str]]) -> int:

        sids_by_room = binding_sids(bindings)
        if not sids_by_room or not sid_map:
            return 0
        rooms_by_uid: dict[str, dict] = {}
        for floor in self.floors.values():
            for room in (floor.get("rooms") or {}).values():
                uid = str(room.get("uid") or "")
                if uid and uid not in rooms_by_uid:
                    rooms_by_uid[uid] = room

        placed_now = self.all_devices()
        parked = set(self._data.get("parked") or [])
        placed = 0
        for uid, sids in sids_by_room.items():
            room = rooms_by_uid.get(uid)
            if room is None:
                continue
            devices = room.setdefault("devices", {})
            taken_in_room = set(devices)
            fresh: list[str] = []
            for sid in sids:
                for entity_id in sid_map.get(sid, []):

                    if (
                        entity_id in placed_now
                        or entity_id in parked
                        or entity_id in taken_in_room
                        or entity_id in fresh
                    ):
                        continue
                    fresh.append(entity_id)
            if not fresh:
                continue
            positions = extra_positions(room, len(fresh), list(devices.values()))
            for index, entity_id in enumerate(fresh):
                if index >= len(positions):
                    break
                pos = dict(positions[index])
                pos[AUTO_FLAG] = True
                devices[entity_id] = pos
                placed += 1
        return placed

    async def _distribute(
        self, entity_ids: list[str], groups: dict[str, str] | None = None
    ) -> int:

        placed = self.all_devices()


        parked = set(self._data.get("parked") or [])
        parked_auto = set(self._data.get("parked_auto") or [])
        missing = [
            eid
            for eid in entity_ids
            if eid not in placed and eid not in (parked - parked_auto)
        ]
        if not missing:
            return 0


        rooms: list[dict] = []
        floor_of: dict[str, str] = {}
        floor_names: dict[str, str] = {}
        for fid in self.floor_order:
            floor_data = self.floors.get(fid) or {}
            floor_names[fid] = str(floor_data.get("name") or fid)
            for rid, room in (floor_data.get("rooms") or {}).items():
                floor_of[rid] = fid
                rooms.append(room)
        if not rooms:
            return 0

        buckets: dict[str, list[str]] = {room["id"]: [] for room in rooms}


        load = {room["id"]: len(room.get("devices") or {}) for room in rooms}
        done: set[str] = set()
        to_park: list[str] = []
        for eid in missing:
            if eid in done:
                continue
            group = str((groups or {}).get(eid) or "")
            members = [item for item in missing if group and (groups or {}).get(item) == group]
            if not members:
                members = [eid]
            done.update(members)
            target = ""
            hint_floor: str | None = None
            for member in members:
                name = _entity_display_name(self._hass, member)
                hint_floor = _match_floor(name, floor_names)
                target = _match_room(name, rooms, hint_floor, floor_of)
                if target:
                    break
            if not target:

                if eid.startswith("button."):
                    to_park.extend(members)
                    continue


                pool = rooms
                if hint_floor:
                    pool = [room for room in rooms if floor_of.get(room["id"]) == hint_floor] or rooms
                candidates = [
                    room for room in pool if str(room.get("type") or "") not in SMALL_ROOM_TYPES
                ]
                if not candidates:
                    candidates = [
                        room
                        for room in rooms
                        if str(room.get("type") or "") not in SMALL_ROOM_TYPES
                    ]
                if not candidates:
                    to_park.extend(members)
                    continue

                def _size(room: dict) -> int:
                    return load[room["id"]] + len(buckets[room["id"]])

                roomy = [room for room in candidates if _size(room) < SPREAD_CAP]
                target = min(roomy or candidates, key=_size)["id"]
            buckets[target].extend(members)

        if to_park:
            self._data["parked"] = sorted(parked | set(to_park))

            self._data["parked_auto"] = sorted(
                set(self._data.get("parked_auto") or []) | set(to_park)
            )

        landed = {eid for room in rooms for eid in (buckets.get(room["id"]) or [])}
        if parked & landed:
            self._data["parked"] = sorted(parked - landed)
            self._data["parked_auto"] = sorted(
                set(self._data.get("parked_auto") or []) - landed
            )
        for room in rooms:
            eids = buckets.get(room["id"]) or []
            if not eids:
                continue
            room.setdefault("devices", {}).update(
                auto_layout(eids, room["w"], room["d"], room["h"])
            )
        return len(missing)

    def _park(self, eid: str) -> None:

        parked = self._data.setdefault("parked", [])
        if eid not in parked:
            parked.append(eid)
        auto = self._data.get("parked_auto")
        if auto and eid in auto:
            auto.remove(eid)

    def _unpark(self, eid: str) -> None:

        parked = self._data.get("parked") or []
        if eid in parked:
            parked.remove(eid)
        auto = self._data.get("parked_auto")
        if auto and eid in auto:
            auto.remove(eid)

    async def _drop_stale(self, entity_ids: list[str], keep: set[str] | None = None) -> None:
        if not entity_ids:


            return
        alive = set(entity_ids) | (keep or set())
        for floor in self.floors.values():
            for room in (floor.get("rooms") or {}).values():
                devices = room.get("devices") or {}
                for eid in [e for e in devices if e not in alive]:
                    devices.pop(eid, None)


    async def async_apply_template(
        self, template_id: str, floors: int, entity_ids: list[str], save: bool = True
    ) -> dict:

        await self.async_load()
        template = TEMPLATES.get(template_id) or TEMPLATES["2b1l"]
        levels = max(1, min(4, int(floors or 1)))

        new_floors: dict[str, dict] = {}
        order: list[str] = []

        for index in range(levels):
            fid = f"f{index + 1}"
            rooms: dict[str, dict] = {}
            for i, spec in enumerate(build_rooms(template["rows"], DEFAULT_ROOM_HEIGHT)):
                rid = f"{fid}-r{i + 1}"
                rooms[rid] = {
                    "id": rid,
                    "name": spec["name"],
                    "type": spec["type"],
                    "w": spec["w"],
                    "d": spec["d"],
                    "h": spec["h"],
                    "x": spec["x"],
                    "z": spec["z"],
                    "devices": {},
                }
            new_floors[fid] = {"id": fid, "name": f"{index + 1} 层", "rooms": rooms}
            order.append(fid)

        self._data = {"floors": new_floors, "order": order, "active": order[0], "parked": []}
        await self._distribute(entity_ids)
        if save:
            await self.async_save()
        return self._data

    async def async_floor_action(
        self, action: str, floor_id: str | None, name: str | None, entity_ids: list[str]
    ) -> dict:
        await self.async_load()

        if action == "add":
            index = len(self.floor_order) + 1
            fid = f"f{index}"
            while fid in self.floors:
                index += 1
                fid = f"f{index}"


            source = self.floor()
            rooms: dict[str, dict] = {}
            if source is not None:
                for old in (source.get("rooms") or {}).values():
                    rid = f"{fid}-r{old['id'].rsplit('-r', 1)[-1]}"
                    rooms[rid] = {
                        "id": rid,
                        "name": old.get("name"),
                        "type": old.get("type"),
                        "w": old.get("w"),
                        "d": old.get("d"),
                        "h": old.get("h"),
                        "x": old.get("x"),
                        "z": old.get("z"),
                        "furn": dict(old.get("furn") or {}),
                        "devices": {},
                    }
            if not rooms:

                rooms = {}
            self.floors[fid] = {"id": fid, "name": name or f"{index} 层", "rooms": rooms}

            self._data.setdefault("order", []).append(fid)
            self._data["active"] = fid

        elif action == "remove" and floor_id and len(self.floors) > 1:
            gone = self.floors.pop(floor_id, None) or {}
            for room in (gone.get("rooms") or {}).values():
                for eid in (room.get("devices") or {}):
                    self._park(eid)
            if floor_id in self._data.get("order", []):
                self._data["order"].remove(floor_id)
            if self._data.get("active") == floor_id:
                self._data["active"] = self.floor_order[0] if self.floor_order else None

        elif action == "rename" and floor_id and name and floor_id in self.floors:
            self.floors[floor_id]["name"] = name

        elif action == "activate" and floor_id in self.floors:
            self._data["active"] = floor_id

        await self.async_save()
        return self._data

    async def async_room_action(
        self,
        action: str,
        floor_id: str | None,
        room_id: str | None,
        *,
        name: str | None = None,
        rtype: str | None = None,
        width: float | None = None,
        depth: float | None = None,
        height: float | None = None,
        x: float | None = None,
        z: float | None = None,
        entity_ids: list[str] | None = None,
        furn_key: str | None = None,
        furn_x: float | None = None,
        furn_z: float | None = None,
        furn_rot: int | None = None,
    ) -> dict:
        await self.async_load()
        floor = self.floor(floor_id)
        if floor is None:
            return self._data
        rooms: dict[str, dict] = floor.setdefault("rooms", {})

        if action == "add":
            index = len(rooms) + 1
            rid = f"{floor['id']}-r{index}"
            while rid in rooms:
                index += 1
                rid = f"{floor['id']}-r{index}"
            rooms[rid] = {
                "id": rid,
                "name": name or f"房间 {index}",
                "type": rtype or "bedroom",
                "w": float(width or 3.4),
                "d": float(depth or 3.2),
                "h": float(height or DEFAULT_ROOM_HEIGHT),
                "x": float(x if x is not None else 0.0),
                "z": float(z if z is not None else 0.0),
                "devices": {},
            }
            if entity_ids:
                rooms[rid]["devices"].update(
                    auto_layout(entity_ids, rooms[rid]["w"], rooms[rid]["d"], rooms[rid]["h"])
                )

        elif action == "remove" and room_id and len(rooms) > 1:
            gone = rooms.pop(room_id, None) or {}

            for eid in (gone.get("devices") or {}):
                self._park(eid)

        elif action == "clear" and room_id in rooms:

            room = rooms[room_id]
            gone = room.get("devices") or {}
            for eid in list(gone):
                self._park(eid)
            room["devices"] = {}

        elif action == "update" and room_id in rooms:
            room = rooms[room_id]
            if name:
                room["name"] = name
            if rtype:
                room["type"] = rtype
            if width:
                room["w"] = _r(min(max(float(width), 1.5), 20.0))
            if depth:
                room["d"] = _r(min(max(float(depth), 1.5), 20.0))
            if height:
                room["h"] = _r(min(max(float(height), 2.0), 6.0))
            if x is not None:
                room["x"] = _r(x)
            if z is not None:
                room["z"] = _r(z)

        elif action == "furniture" and room_id in rooms and furn_key:


            room = rooms[room_id]
            box = room.setdefault("furn", {})
            box[str(furn_key)] = {
                "x": _r(furn_x or 0.0),
                "z": _r(furn_z or 0.0),
                "rot": int(furn_rot or 0) % 360,
            }

        await self.async_save()
        return self._data


    async def async_place(self, room_id: str, devices: list[dict]) -> None:

        await self.async_load()
        target = None
        for floor in self.floors.values():
            if room_id in (floor.get("rooms") or {}):
                target = floor["rooms"][room_id]
                break
        if target is None:
            return

        for item in devices:
            eid = str(item.get("entity_id") or "").strip()
            if not eid:
                continue
            surface = str(
                item.get("surface") or SURFACE_BY_DOMAIN.get(eid.split(".", 1)[0], "wall")
            )
            if surface not in SURFACES:
                surface = "wall"
            for floor in self.floors.values():
                for room in (floor.get("rooms") or {}).values():
                    if room is not target:
                        (room.get("devices") or {}).pop(eid, None)
                target.setdefault("devices", {})[eid] = {
                    "surface": surface,
                    "x": _r(item.get("x", 0)),
                    "y": _r(item.get("y", 1.5)),
                    "z": _r(item.get("z", 0)),

                    AUTO_FLAG: False,
                }

            self._unpark(eid)

        await self.async_save()

    async def async_place_batch(self, items: list[dict]) -> None:

        grouped: dict[str, list[dict]] = {}
        for item in items:
            rid = str(item.get("room_id") or "").strip()
            if rid:
                grouped.setdefault(rid, []).append(item)
        for rid, rows in grouped.items():
            await self.async_place(rid, rows)


    async def async_purge(self, entity_ids) -> int:

        await self.async_load()
        drop = {str(e) for e in (entity_ids or []) if e}
        if not drop:
            return 0

        removed = 0
        for floor in self.floors.values():
            for room in (floor.get("rooms") or {}).values():
                devices = room.get("devices") or {}
                for eid in [e for e in devices if e in drop]:
                    devices.pop(eid, None)
                    removed += 1


        parked = self._data.get("parked")
        parked_changed = False
        if parked:
            left = [e for e in parked if e not in drop]
            if len(left) != len(parked):
                self._data["parked"] = left
                parked_changed = True

        if removed or parked_changed:
            await self.async_save()
        return removed

    async def async_reset(self) -> None:

        await self.async_load()
        self._doc = {"version": SCHEMA_VERSION, "active_site": "", "sites": {}}
        self._site = ""
        self._data = _empty_site()
        self._loaded = True
        await self.async_save()


    def export_layout(self) -> dict:

        floors: list[dict] = []
        total_rooms = 0
        total_area = 0.0

        for index, fid in enumerate(self.floor_order):
            floor = self.floors.get(fid) or {}
            rooms: list[dict] = []
            for room in (floor.get("rooms") or {}).values():
                width = _clamp(room.get("w"), 1.5, 30.0, 3.4)
                depth = _clamp(room.get("d"), 1.5, 30.0, 3.2)
                height = _clamp(room.get("h"), 2.0, 6.0, DEFAULT_ROOM_HEIGHT)
                total_rooms += 1
                total_area += width * depth
                rooms.append(
                    {
                        "name": room.get("name") or room.get("id"),
                        "type": room.get("type") or "bedroom",
                        "w": _r(width),
                        "d": _r(depth),
                        "h": _r(height),
                        "x": _r(_clamp(room.get("x"), -500.0, 500.0, 0.0)),
                        "z": _r(_clamp(room.get("z"), -500.0, 500.0, 0.0)),
                        "furniture": [
                            {
                                "key": key,
                                "x": _r(item.get("x", 0)),
                                "z": _r(item.get("z", 0)),
                                "rot": int(item.get("rot") or 0) % 360,
                            }
                            for key, item in (room.get("furn") or {}).items()
                            if isinstance(item, dict)
                        ],
                    }
                )
            floors.append(
                {
                    "name": floor.get("name") or f"{index + 1} 层",
                    "level": index + 1,
                    "rooms": rooms,
                }
            )

        return {
            "format": LAYOUT_FORMAT,
            "version": LAYOUT_VERSION,
            "unit": "m",
            "generator": "hdl_link (Home Assistant)",
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "coordinate_system": {
                "room": "x/z 为房间中心在楼层里的绝对坐标（米），w/d/h 为房间宽/深/层高",
                "device": "设备局部坐标以房间中心为原点，x 向右、z 向内、y 自地面向上",
                "note": "本文件只描述空间，不包含设备与实体",
            },
            "summary": {
                "floors": len(floors),
                "rooms": total_rooms,
                "area_sqm": round(total_area, 2),
            },
            "floors": floors,
        }

    async def async_import_layout(
        self, layout: Any, entity_ids: list[str], move_devices: bool = True
    ) -> dict:

        if not isinstance(layout, dict):
            raise ValueError("户型文件不是 JSON 对象")

        await self.async_load()

        fmt = layout.get("format")
        if fmt and str(fmt) != LAYOUT_FORMAT:
            raise ValueError(f"不是 HDL 房间布局文件（format={fmt}）")

        try:
            version = int(layout.get("version") or 1)
        except (TypeError, ValueError):
            version = 1
        if version > LAYOUT_VERSION:
            raise ValueError(f"户型文件版本 {version} 高于当前支持的 v{LAYOUT_VERSION}")

        raw_floors = layout.get("floors")
        if not isinstance(raw_floors, list) or not raw_floors:
            raise ValueError("户型文件里没有 floors 数组")


        keep: dict[str, list[str]] = {}
        if move_devices:
            for floor in self.floors.values():
                for room in (floor.get("rooms") or {}).values():
                    name = str(room.get("name") or "").strip()
                    if not name:
                        continue
                    keep.setdefault(name, []).extend(str(e) for e in (room.get("devices") or {}))

        new_floors: dict[str, dict] = {}
        order: list[str] = []

        for fi, raw_floor in enumerate(raw_floors[:LAYOUT_MAX_FLOORS]):
            if not isinstance(raw_floor, dict):
                continue
            fid = f"f{fi + 1}"
            rooms: dict[str, dict] = {}
            for ri, raw in enumerate((raw_floor.get("rooms") or [])[:LAYOUT_MAX_ROOMS]):
                if not isinstance(raw, dict):
                    continue
                rid = f"{fid}-r{ri + 1}"
                width = _clamp(raw.get("w"), 1.5, 30.0, 3.4)
                depth = _clamp(raw.get("d"), 1.5, 30.0, 3.2)
                height = _clamp(raw.get("h"), 2.0, 6.0, DEFAULT_ROOM_HEIGHT)
                furn: dict[str, dict] = {}
                for item in (raw.get("furniture") or [])[:LAYOUT_MAX_FURNITURE]:
                    if not isinstance(item, dict):
                        continue
                    key = str(item.get("key") or "").strip()
                    if not key:
                        continue
                    furn[key] = {
                        "x": _r(_clamp(item.get("x"), -30.0, 30.0, 0.0)),
                        "z": _r(_clamp(item.get("z"), -30.0, 30.0, 0.0)),
                        "rot": int(_clamp(item.get("rot"), 0, 359, 0)),
                    }
                rooms[rid] = {
                    "id": rid,
                    "name": str(raw.get("name") or f"房间 {ri + 1}").strip()[:24],
                    "type": str(raw.get("type") or "bedroom").strip()[:16] or "bedroom",
                    "w": _r(width),
                    "d": _r(depth),
                    "h": _r(height),
                    "x": _r(_clamp(raw.get("x"), -500.0, 500.0, 0.0)),
                    "z": _r(_clamp(raw.get("z"), -500.0, 500.0, 0.0)),
                    "devices": {},
                    "furn": furn,
                }
            if not rooms:
                continue
            new_floors[fid] = {
                "id": fid,
                "name": str(raw_floor.get("name") or f"{len(order) + 1} 层").strip()[:24],
                "rooms": rooms,
            }
            order.append(fid)

        if not new_floors:
            raise ValueError("户型文件里没有可用的房间")

        self._data = {"floors": new_floors, "order": order, "active": order[0], "parked": []}


        if keep:
            used: set[str] = set()
            for floor in self.floors.values():
                for room in (floor.get("rooms") or {}).values():
                    moved = [e for e in keep.get(str(room.get("name") or "").strip(), []) if e not in used]
                    if not moved:
                        continue
                    used.update(moved)
                    room["devices"].update(auto_layout(moved, room["w"], room["d"], room["h"]))

        await self._distribute(entity_ids)
        await self._drop_stale(entity_ids)
        await self.async_save()
        return self._data


    def floor_payload(self, floor_id: str | None = None) -> dict:
        floor = self.floor(floor_id) or {"id": None, "name": "", "rooms": {}}
        rooms = [
            {
                "id": r["id"],
                "name": r.get("name"),
                "type": r.get("type"),
                "w": r.get("w"),
                "d": r.get("d"),
                "h": r.get("h"),
                "x": r.get("x"),
                "z": r.get("z"),
                "furn": r.get("furn") or {},
                "count": len(r.get("devices") or {}),
            }
            for r in (floor.get("rooms") or {}).values()
        ]
        return {"id": floor.get("id"), "name": floor.get("name"), "rooms": rooms}

    def all_rooms_payload(self) -> list[dict]:

        out: list[dict] = []
        for index, fid in enumerate(self.floor_order):
            floor = self.floors.get(fid) or {}
            for r in (floor.get("rooms") or {}).values():
                out.append(
                    {
                        "id": r["id"],
                        "name": r.get("name"),
                        "type": r.get("type"),
                        "w": r.get("w"),
                        "d": r.get("d"),
                        "h": r.get("h"),
                        "x": r.get("x"),
                        "z": r.get("z"),
                        "furn": r.get("furn") or {},
                        "count": len(r.get("devices") or {}),
                        "floor_id": fid,
                        "floor_name": floor.get("name") or fid,
                        "floor_index": index,
                    }
                )
        return out
