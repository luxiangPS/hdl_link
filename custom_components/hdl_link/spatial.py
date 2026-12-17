"""空间坐标：楼层 → 房间 → 实体的三级模型。

设计要点
--------
- 楼层层内以米为单位：房间给的是「中心点 + 宽深高」，实体坐标是房间局部坐标
  （以房间中心为原点，x 向右、z 向内、y 从地面起算），渲染时叠上房间偏移即可。
- 与集成配置解耦：放独立的 Store，改坐标不触发集成重载（重载会断开与网关的长连接）。
- 户型模板：一房一厅 / 两房一厅 / 三房两厅 / 自定义，套用后按实体名里的
  房间关键词（客厅、主卧、厨房…）自动分房，分不到的落在第一个房间。
"""

from __future__ import annotations

import copy
import logging
from datetime import datetime, timezone
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store

LOGGER = logging.getLogger(__name__)

# Store 的版本号保持 1：结构升级交给 _split_doc 就地做，免得 HA 在版本号
# 变化时要求单独的迁移函数（老用户升级不会因为缺 migrate 直接读不出存储）。
# 文档里的 schema 版本单独记，用来判断是单空间还是多空间结构。
STORAGE_VERSION = 1
SCHEMA_VERSION = 2
STORAGE_KEY = "hdl_link.spatial"

# 一个空间对应一个住宅；没有住宅号时退到网关号，再退到默认空间
SITE_KEY_HOME = "home:"
SITE_KEY_GW = "gw:"
DEFAULT_SITE_ID = "site:default"

DEFAULT_ROOM_HEIGHT = 2.8
DEFAULT_FLOOR_ID = "f1"
ROOM_GAP = 0.18

# 云端空间只给名称和层级，不给尺寸：首次同步按房间类型给一套常见尺寸，用户在空间视图里再改
CLOUD_ROOM_W = 3.6
CLOUD_ROOM_D = 3.2
CLOUD_ROW_COLS = 3

# 房间类型 → 默认尺寸（宽, 深）。清一色方块会让整层比例失真，按类型给贴近实际的尺寸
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

# 这些房间只收名字或绑定对得上的设备，不接收摊平的陌生设备（否则卫生间会变仓库）
SMALL_ROOM_TYPES = {"bath", "storage", "balcony", "laundry"}

# 自动落位的标记：重新整理时只动带这个标记的，用户手动摆过的位置一律保留
AUTO_FLAG = "auto"

# 实体域 → 默认贴附面。灯和风扇挂天花板，空调/开关上新墙，窗帘挂左墙。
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

# 可移植户型文件：只描述房间几何与家具摆位，不含任何实体/设备信息，
# 这样别的软件（建模、渲染、图纸工具）拿到 JSON 就能直接读。
LAYOUT_FORMAT = "hdl.room-layout"
LAYOUT_VERSION = 1
LAYOUT_MAX_FLOORS = 8
LAYOUT_MAX_ROOMS = 60
LAYOUT_MAX_FURNITURE = 24

# 名字看不出位置的设备，每间房最多自动收这么多台，超了就换下一间
SPREAD_CAP = 6

# 房间类型 → 名字里出现这些词就归到该房间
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

# 户型模板：每一行是从左到右的房间 (名称, 类型, 宽, 深)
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
    """坐标保留两位，避免存储里出现一长串浮点尾巴。"""
    return round(float(value), 2)


def _clamp(value: Any, low: float, high: float, fallback: float) -> float:
    """导入户型时的兜底：坏数据不该让整份布局进不来。"""
    try:
        num = float(value)
    except (TypeError, ValueError):
        return fallback
    if num != num:  # NaN
        return fallback
    return min(high, max(low, num))


def auto_layout(entity_ids: list[str], width: float, depth: float, height: float) -> dict[str, dict]:
    """按域把实体分到各个面，并沿该面均分。

    同一批实体每次调用结果一致（先排序再排布），
    这样用户没动过坐标时，刷新页面设备不会跳来跳去。
    """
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

        else:  # 后墙：上下两排，避免全挤在同一高度
            half = max(1, (count + 1) // 2)
            for i, entity_id in enumerate(items):
                upper = i % 2 == 0
                layout[entity_id] = {
                    "surface": "wall",
                    "x": _r(-width / 2 + width * ((i // 2) + 1) / (half + 1)),
                    "y": _r(height * (0.78 if upper else 0.55)),
                    "z": _r(-depth / 2 + 0.08),
                }

    # 打上自动落位标记：重新整理时只重排这些，用户手动摆过的位置保留
    for item in layout.values():
        item[AUTO_FLAG] = True
    return layout


def build_rooms(rows: list[list[tuple[str, str, float, float]]], height: float) -> list[dict]:
    """把「一行一行的房间」排成不重叠的平面，整体居中到原点。"""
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
    """平台空间表（FLOOR / ROOM + parentId）→ 本地楼层与房间。

    平台只给名称和层级，不给房间尺寸：按房间类型套一套常见尺寸，
    每层 3 间一行铺开；房间名与楼层名直接沿用平台，用户在空间视图里可以再改。
    每间房记住平台侧的 uid，后续按 uid 把设备对进来、避免重名房间串位。
    """
    floors_raw = [row for row in rows if str(row.get("roomType") or "").upper() == "FLOOR"]
    rooms_raw = [row for row in rows if str(row.get("roomType") or "").upper() != "FLOOR"]
    # 住宅里没有楼层这一级时，所有房间都归到唯一的 1 层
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
        # 下级房间的 parentId 可能填楼层的 uid，也可能填楼层的 roomId，两种都认
        for key in ("uid", "roomId"):
            parent = str(row.get(key) or "").strip()
            if parent:
                parent_to_floor[parent] = fid

    counters = {fid: 0 for fid in order}
    pending: dict[str, list[dict]] = {fid: [] for fid in order}
    for row in rooms_raw:
        # parentId 指向楼层；对不上就落到第一层，宁可位置不准也不丢房间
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

    # 尺寸不一样了，位置要按实际宽深重算：每行各自累计宽度，行高取本行最深的房间
    for fid in order:
        _stack_rooms(pending[fid])
        for room in pending[fid]:
            floors[fid]["rooms"][room["id"]] = room

    return {"floors": floors, "order": order, "active": order[0] if order else None}


def _stack_rooms(rooms: list[dict]) -> None:
    """把一层的房间按 3 间一行重排坐标（原地改）：每行累计宽度，行高取本行最深那间。"""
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
    """一行空间记录在平台侧的 uid（房间 uid 有时放在 roomId 里）。"""
    return str(row.get("uid") or row.get("roomId") or "").strip()


def _row_name(row: dict) -> str:
    """一行空间记录的名称。平台接口用 roomName，网关直读用 name。"""
    return str(row.get("roomName") or row.get("name") or "").strip()


def _guess_type(name: str) -> str:
    """按名字里的关键词猜房间类型，用来把云端房间对上本地同类房间。"""
    low = name.lower()
    for room_type, words in ROOM_KEYWORDS.items():
        for word in words:
            if word and word.lower() in low:
                return room_type
    return ""


def _overlaps(x: float, z: float, w: float, d: float, room: dict) -> bool:
    """新房间摆在这一格会不会压到已有房间（刚好挨着不算压，留一条缝即可）。"""
    limit = ROOM_GAP - 0.002
    return abs(float(room.get("x") or 0.0) - x) < (
        float(room.get("w") or 0.0) + w
    ) / 2 + limit and abs(float(room.get("z") or 0.0) - z) < (
        float(room.get("d") or 0.0) + d
    ) / 2 + limit


def _pack_slots(rooms: list[dict], count: int) -> list[tuple[float, float]]:
    """给一批新房间统一排位置：贴着现有布局右侧竖直成列，一列排满再换下一列。

    成批排位而不是一间一间塞空当，新房间才会排成整齐的一条、边线对齐，
    不会零散地围绕在主体四周，看着像两块飞地。
    """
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
    # 一行最多放几间：按主体宽度算，放不下就换到下面一行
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
    """把云端空间并进现有布局，返回 (空间, 新增房间数, 改名房间数)。

    合并而不是覆盖：同名（或同类）房间沿用本地的尺寸、坐标和已摆的设备，
    只把名字同步成云端的；云端多出来的房间按默认尺寸补到空位上；
    本地独有的房间保留，不因为云端没有就删。用户精心调过的户型因此不会被打乱。
    """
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

    # 楼层对楼层：先按平台 uid 认，再按名字，最后按顺序补；多出来的楼层新建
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
            # uid 是平台侧唯一标识：重名的「过道」「书房」靠它才不会串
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

        # 这一层新来的房间统一排位，排成整齐的一列，再逐个建出来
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
    """房间名的几种写法：全名，以及去掉「区/间/室/房」尾缀的简称。"""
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
    """实体名字：状态机 → 实体注册表 → entity_id。

    启动早期状态机里可能还没有名字（网关刚连上那一刻），注册表里的
    original_name 是接入时写下的，稳得多。只信状态机会把设备误判成
    「名字对不上房间」，一股脑丢进设备库。
    """
    state = hass.states.get(entity_id) if hass else None
    name = str((state.attributes.get("friendly_name") if state else "") or "").strip()
    if name:
        return name
    try:
        from homeassistant.helpers import entity_registry as er

        item = er.async_get(hass).async_get(entity_id)
        if item is not None:
            return str(item.original_name or item.name or "").strip() or entity_id
    except Exception:  # noqa: BLE001 - 注册表取不到就退到最后一级
        pass
    return entity_id.split(".", 1)[-1]


def _match_floor(text: str, floor_names: dict[str, str]) -> str | None:
    """设备名里带楼层词（地下室明亮、阁楼温度）就先锁到那一层。"""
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
    """按名字挑房间，挑不到返回 None。

    先认「设备名里直接出现房间名」（女儿房全关、休闲区明亮），
    哪个词在名字里出现得最靠前就用哪个——HDL 命名习惯是「房间_设备功能」，
    「客厅网关场景·地下室观影」这类名字应归客厅而不是地下室。
    一个都对不上再看类别关键词（明亮、窗帘、温度…）。
    """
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
    """房间绑定关系 → {房间 uid: [功能 sid]}。

    网关返回的每项形如 {uId, functions:[{sid}], scenes:[{sid}]}；
    场景不进空间视图（场景是动作，不是设备），这里只取功能。
    """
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
    """新位置与已有设备是否挤在一起（同一个面上才比，间隔按 0.35 米算）。"""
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
    """给房间里的新增设备找位置：先按面均分，撞上已有设备就整体挪一点。"""
    if count <= 0:
        return []
    width = float(room.get("w") or CLOUD_ROOM_W)
    depth = float(room.get("d") or CLOUD_ROOM_D)
    height = float(room.get("h") or DEFAULT_ROOM_HEIGHT)
    # 占位实体按实体名稳定排序，保证每次同步结果一致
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
    """一个空间的初始结构（楼层、房间、设备库都在里面）。"""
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
    """没有网关、没有条目、没有设备落位的空壳空间。

    删掉最后一条配置条目时存储会兜底落一个默认空间，重新接入后它就白占
    着空间下拉一项（界面显示「空间 1 / 0 个房间」）。
    """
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
    """把一份空间整理成 floors/order/active/parked/cloud，兼容 1.x 单房间结构。"""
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
            # 云端空间同步过一次就记住是哪个住宅，重装/重启不再重复拉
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
    """把存储整理成多空间结构；旧版本的单套楼层包成第一个空间。

    幂等：已经是多空间结构的数据原样规整回来，不会重复拆分。
    旧数据没有网关归属，用同步时记住的住宅号当空间键；连住宅号都没有
    （纯手动画的户型）就落到默认空间，接上网关后仍然可用。
    """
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
            # 老数据的设备库没有「自动/手动」之分：一律当自动，给一次重新分房的机会；
            # 用户之后手动收进库的会被单独记成手动，不再被搬动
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
    """楼层 + 房间 + 实体坐标的持久化。"""

    def __init__(self, hass: HomeAssistant) -> None:
        self._hass = hass
        self._store: Store[dict[str, Any]] = Store(
            hass, STORAGE_VERSION, STORAGE_KEY, minor_version=1
        )
        # _doc 是整份存储（多空间），_data 是当前空间那一份：
        # 房间/楼层的读写逻辑不用关心多空间，切换空间只换 _data 的指向
        self._doc: dict[str, Any] = {
            "version": SCHEMA_VERSION,
            "active_site": "",
            "sites": {},
        }
        self._data: dict[str, Any] = _empty_site()
        self._site: str = ""
        self._loaded = False

    # ---- 存取 ----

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
        """兼容 1.x 的单房间存储：把旧的 living 房间升成 1 层 1 房。"""
        return _normalize_space(data)

    async def async_save(self) -> None:
        if not self._site:
            # 还没绑定过任何网关就有人改户型：落成默认空间，别把数据丢在顶层
            self._site = (
                str(self._doc.get("active_site") or "")
                or next(iter(self._doc.get("sites") or {}), "")
                or DEFAULT_SITE_ID
            )
            self._doc.setdefault("sites", {})[self._site] = self._data
        self._doc["sites"][self._site] = self._data
        await self._store.async_save(self._doc)

    # ---- 空间（一个住宅一套） ----

    @staticmethod
    def site_id(home_id: Any = None, gw_id: Any = None) -> str:
        """住宅号优先：同一住宅的多台网关共用一套空间。"""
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
        """上次在界面上看的空间（重启后回去的还是它）。"""
        return str(self._doc.get("active_site") or "")

    def site_entry_ids(self) -> list[str]:
        """当前空间属于哪几条配置条目（也就是哪几台网关）。"""
        return [i for i in (self._data.get("entry_ids") or []) if isinstance(i, str)]

    def site_home_id(self) -> str:
        """当前空间对应的住宅号（平台 homeId）。"""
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
        """切到指定空间，不存在就建。返回是否新建。

        启动时每台网关都会进来登记一次（remember=False，不改「上次看的空间」）；
        只有用户在界面上切空间才传 remember=True。
        """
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
        # 删过网关留下的空壳默认空间：一有真空间就撤掉，别让它占着下拉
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
        """用户主动切空间：记住这个选择，下次打开还是它。"""
        await self.async_load()
        if str(site_id) not in self._doc["sites"]:
            return False
        await self.async_use_site(site_id, remember=True)
        return True

    async def async_rename_site(self, name: str) -> str:
        """当前空间改个名字（界面顶部的空间下拉用）。"""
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
        """空间下拉用：每个空间的名称、网关、房间与已摆设备数。"""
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
        """删掉一条配置条目：把它从各空间摘掉，返回还剩几个空间。

        空间里的房间与手动摆位保留——重新加回同一台网关就能接着用；
        只有既没有条目、也没有任何房间的空间才顺势收掉。
        """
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
        """所有空间里已落位与在设备库的实体（清理判活用）。"""
        await self.async_load()
        found: set[str] = set()
        for site in (self._doc.get("sites") or {}).values():
            for floor in (site.get("floors") or {}).values():
                for room in (floor.get("rooms") or {}).values():
                    found.update((room.get("devices") or {}).keys())
            found.update(site.get("parked") or [])
        return found

    async def async_purge_sites(self, gone: list[str]) -> int:
        """在所有空间里清掉这批实体（不只当前空间）。"""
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

    # ---- 初始化 / 迁移 ----

    async def async_ensure(self, entity_ids: list[str], keep: set[str] | None = None) -> dict:
        """保证至少有一层。房间不预置：由用户自己加，或主动套用户型模板。"""
        await self.async_load()

        if not self.floors:
            # 首次使用只建一层空楼层。以前的版本会自动铺一套「两房一厅」，
            # 把写死的房间名和尺寸当成用户家的真实布局写进存储——
            # 用户看到的客厅/主卧并不是他家，所以这里不再预置任何房间。
            fid = DEFAULT_FLOOR_ID
            self._data = {
                "floors": {fid: {"id": fid, "name": "1 层", "rooms": {}}},
                "order": [fid],
                "active": fid,
                "parked": [],
            }
        elif self.floor() is None:
            # 已有楼层但 active 指向了不存在的层：只把当前层指回第一层，不动已有房间
            order = self.floor_order
            if order:
                self._data["active"] = order[0]

        await self._distribute(entity_ids)
        await self._drop_stale(entity_ids, keep)
        await self.async_save()
        return self._data

    def all_devices(self) -> dict[str, tuple[str, dict]]:
        """entity_id → (room_id, pos)。"""
        found: dict[str, tuple[str, dict]] = {}
        for floor in self.floors.values():
            for room in (floor.get("rooms") or {}).values():
                for eid, pos in (room.get("devices") or {}).items():
                    found[eid] = (room["id"], pos)
        return found

    async def async_sync_cloud(self, home_id: Any, rows: list[dict]) -> int:
        """只同步空间结构（没有设备绑定关系时用），返回改动条数。"""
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
        """按住宅把空间与设备一次同步到位，同一住宅只做一次。

        第一次同步是合并而不是覆盖：房间名称与层级跟着平台走，尺寸、坐标、
        用户已经摆好的设备都保留；平台多出来的房间成排补到空位上。
        随后按「房间 ↔ 功能」的绑定关系把设备放进对应房间——已经摆过的设备
        不会被搬动，用户拖过的位置优先；剩下没对上房间的设备按名字分一次房，
        免得接入后一堆设备堆在设备库里。
        """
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
        """重新整理空间：房间跟着平台走，设备重新落位，手动摆过的位置保留。

        和首次同步的区别：首次只补不搬，这里会把自动落位的设备摘下来重分，
        房间还是旧默认方块的顺便换成按类型的尺寸。
        """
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
        """只算不落盘：这次整理会带来什么变化。

        做法是拿一份深拷贝跑完整流程，跑完把快照还回去。用户点确认之前，
        存储里一个字节都不改；界面上先看到"会搬几台、会进库几台"再决定。
        """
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
            # 无论中间怎么退出，都要把原始数据还回来
            self._data = snapshot

    def _membership(self) -> dict[str, str]:
        """实体 → 它当前所在的房间，用来数这次整理会搬动多少台。"""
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
        """摘掉自动落位的设备，返回摘掉的台数。

        带自动标记的、以及没有标记的老数据都算自动（老版本没写标记）；
        用户手动摆过的位置写了 auto=False，一律保留。
        keep 里是「暂时停用、等着勾回来」的实体：它们的落位原样留着，
        否则一次重新整理就把用户取消勾选的设备位置弄丢了。
        """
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
                # 设备空了别留下悬空的自动家具位置
                if not devices:
                    room["devices"] = {}
        return removed

    def _refresh_room_sizes(self) -> int:
        """把还是旧默认方块（3.6×3.2）的房间换成按类型给的尺寸，改过的楼层重铺坐标。

        用户自己调过尺寸的房间不动，免得把人家摆好的户型再打散。
        """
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
                # 早先同步的房间类型是兜底的 room，按名字重新认一次（公卫 / 洗衣房 / 户外）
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
        """按房间绑定关系落位设备，返回新落位的设备数。"""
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
                    # 已经摆在别处（用户手动拖过）或收进设备库的，都不动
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
        """把还没落位的实体按名字分到对应房间，再按面均分；返回本次落位数。

        groups 是「同一台模块上的一组功能」（entity_id → 模块标识）：
        分房时整组认作一台设备，免得一个模块的灯、传感器、按键被拆到
        不同房间去。
        """
        placed = self.all_devices()
        # 用户主动收进设备库的（删房间时退回来的）不再自动分房；
        # 自动收进库的（parked_auto）下次整理时还能再试一次——
        # 网关刚连上那会儿状态还没就绪，名字拿不到就会误判成「名字对不上房间」
        parked = set(self._data.get("parked") or [])
        parked_auto = set(self._data.get("parked_auto") or [])
        missing = [
            eid
            for eid in entity_ids
            if eid not in placed and eid not in (parked - parked_auto)
        ]
        if not missing:
            return 0

        # 多层都有房间：设备按名字对得上哪间就进哪间，跨层也算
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
        # 已经在房间里的设备也算负载：名字看不出位置的按「房间已经有多少设备」摊开，
        # 全塞进第一间会让 3D 视图一个房间挤上百个设备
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
                # 场景按钮是动作，不是设备：名字里没有房间就别乱塞，收进设备库
                if eid.startswith("button."):
                    to_park.extend(members)
                    continue
                # 看不出位置的：摊到全楼最空的房间，但每间最多再收 SPREAD_CAP 台，
                # 卫生间 / 储物间 / 阳台不接收陌生设备，免得变成仓库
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
            # 记一笔「这些是自动收的」：下次整理还能再试，手动收的才固定不动
            self._data["parked_auto"] = sorted(
                set(self._data.get("parked_auto") or []) | set(to_park)
            )
        # 这次成功落位的不该再留在设备库里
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
        """收进设备库。用户动作：之后不再被自动分房打扰。"""
        parked = self._data.setdefault("parked", [])
        if eid not in parked:
            parked.append(eid)
        auto = self._data.get("parked_auto")
        if auto and eid in auto:
            auto.remove(eid)

    def _unpark(self, eid: str) -> None:
        """从设备库取回来摆好：两边名单一起摘。"""
        parked = self._data.get("parked") or []
        if eid in parked:
            parked.remove(eid)
        auto = self._data.get("parked_auto")
        if auto and eid in auto:
            auto.remove(eid)

    async def _drop_stale(self, entity_ids: list[str], keep: set[str] | None = None) -> None:
        if not entity_ids:
            # 空集合说明「这次拿不到实体」，不是「全都没了」：
            # 多空间下取错空间时会拿到空列表，不能借此把整栋楼的落位清空
            return
        alive = set(entity_ids) | (keep or set())
        for floor in self.floors.values():
            for room in (floor.get("rooms") or {}).values():
                devices = room.get("devices") or {}
                for eid in [e for e in devices if e not in alive]:
                    devices.pop(eid, None)

    # ---- 户型 ----

    async def async_apply_template(
        self, template_id: str, floors: int, entity_ids: list[str], save: bool = True
    ) -> dict:
        """按户型重建楼层结构（会清掉原有房间布局）。"""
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

            # 新楼层照抄当前楼层的房间结构（尺寸、名字、相对位置），
            # 家具/设备留空，等用户从设备库拖进来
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
                # 当前层没有房间时，新层也不预置任何房间，保持两层结构一致
                rooms = {}
            self.floors[fid] = {"id": fid, "name": name or f"{index} 层", "rooms": rooms}
            # 直接写 _data["order"]：floor_order 属性带补写副作用，用它 append 会重复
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
            # 删房间不退设备：这台房间里的设备收进「设备库」，等用户自己再摆
            for eid in (gone.get("devices") or {}):
                self._park(eid)

        elif action == "clear" and room_id in rooms:
            # 一键把房间里的设备全退回设备库：房间保留，设备等用户重新摆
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
            # 平面视图里拖过的家具：只记相对房间的偏移与朝向，
            # 房间搬家或改尺寸时家具跟着走，不用重摆
            room = rooms[room_id]
            box = room.setdefault("furn", {})
            box[str(furn_key)] = {
                "x": _r(furn_x or 0.0),
                "z": _r(furn_z or 0.0),
                "rot": int(furn_rot or 0) % 360,
            }

        await self.async_save()
        return self._data

    # ---- 设备 ----

    async def async_place(self, room_id: str, devices: list[dict]) -> None:
        """把设备放到指定房间（同实体从原房间摘掉）。"""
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
                    # 手动摆的位置：重新整理空间时保留
                    AUTO_FLAG: False,
                }
            # 手动放回来的设备，从「待摆」清单里摘掉
            self._unpark(eid)

        await self.async_save()

    async def async_place_batch(self, items: list[dict]) -> None:
        """批量落位：每项带 room_id。"""
        grouped: dict[str, list[dict]] = {}
        for item in items:
            rid = str(item.get("room_id") or "").strip()
            if rid:
                grouped.setdefault(rid, []).append(item)
        for rid, rows in grouped.items():
            await self.async_place(rid, rows)

    # ---- 清理 ----

    async def async_purge(self, entity_ids) -> int:
        """把指定实体从所有房间和设备库中彻底移除，返回移除数量。"""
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

        # 设备库里（parked）的也要落盘，否则只挂在待落位里的幽灵下次启动又回来了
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
        """配置条目被删光时清空所有空间（房间也一起收掉）。"""
        await self.async_load()
        self._doc = {"version": SCHEMA_VERSION, "active_site": "", "sites": {}}
        self._site = ""
        self._data = _empty_site()
        self._loaded = True
        await self.async_save()

    # ---- 户型文件（可移植导入导出） ----

    def export_layout(self) -> dict:
        """导出户型：只有房间几何与家具摆位，不含任何实体/设备信息。

        单位统一为米，坐标约定写在文件里，别的软件不用问也能读懂。
        """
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
        """用可移植户型替换当前楼层结构。

        设备不会丢：导出文件里没有设备信息，所以导入后按「同名房间」把原设备搬回去，
        剩下的交给 _distribute 按名字/轮询重新分房。
        """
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

        # 先把旧设备按房间名记下来，重建后同名的房间原样接回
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

        # 同名房间先接回设备（重新按房间尺寸均分，避免沿用旧房间的坐标跑出墙外）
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

    # ---- 视图 ----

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
        """所有楼层的房间摊平成一串，每间带上所属楼层。

        前端用它画"整栋住宅"的平面总览：一张图上把每层房间分块摆开，
        不必来回切楼层才能看全。楼层只用来分组，房间坐标仍是各层自己的。
        """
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