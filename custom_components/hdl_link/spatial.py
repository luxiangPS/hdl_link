"""空间坐标：3D 房间视图里，每个实体在物理空间中的位置。

设计要点
--------
- 存的是「米」：房间以中心为原点，x 向右、z 向外、y 从地面起算，
  这样前端拿到就能用正交相机一比一还原，不需要再猜比例。
- 与集成配置解耦：放独立的 Store，不进 config entry options，
  改坐标不会触发集成重载（重载会断开与网关的长连接）。
- 首次打开自动排布：按实体域分到天花板 / 墙面 / 地面并沿该面均分，
  用户不用先填一遍坐标就能看到房间；不满意再拖。
"""

from __future__ import annotations

import logging
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store

LOGGER = logging.getLogger(__name__)

STORAGE_VERSION = 1
STORAGE_KEY = "hdl_link.spatial"

DEFAULT_ROOM_WIDTH = 6.4
DEFAULT_ROOM_DEPTH = 5.2
DEFAULT_ROOM_HEIGHT = 2.8
DEFAULT_ROOM_ID = "living"
DEFAULT_ROOM_NAME = "客厅"

# 实体域 → 默认贴附面。灯和风扇挂天花板，空调/传感器上新墙，窗帘挂左墙。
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

SURFACES = ("ceiling", "wall", "left", "floor")


def _r(value: float) -> float:
    """坐标保留两位，避免存储里出现一长串浮点尾巴。"""
    return round(float(value), 2)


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
            cols = 2 if count > 2 else max(count, 1)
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
            for i, entity_id in enumerate(items):
                layout[entity_id] = {
                    "surface": "floor",
                    "x": _r(-width / 4 + width / 2 * ((i + 0.5) / max(count, 1))),
                    "y": 0.0,
                    "z": _r(depth / 4),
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
            for i, entity_id in enumerate(items):
                upper = i % 2 == 0
                layout[entity_id] = {
                    "surface": "wall",
                    "x": _r(-width / 2 + width * ((i // 2) + 1) / ((count + 1) // 2 + 1)),
                    "y": _r(height * (0.78 if upper else 0.55)),
                    "z": _r(-depth / 2 + 0.08),
                }

    return layout


class SpatialStore:
    """房间尺寸 + 实体坐标的持久化。"""

    def __init__(self, hass: HomeAssistant) -> None:
        self._hass = hass
        self._store: Store[dict[str, Any]] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
        self._data: dict[str, Any] = {"rooms": {}}
        self._loaded = False

    async def async_load(self) -> None:
        if self._loaded:
            return
        data = await self._store.async_load()
        if isinstance(data, dict) and isinstance(data.get("rooms"), dict):
            self._data = data
        self._loaded = True

    @property
    def rooms(self) -> dict[str, dict]:
        return self._data.setdefault("rooms", {})

    def room(self, room_id: str) -> dict | None:
        room = self.rooms.get(room_id)
        return dict(room) if room else None

    async def async_ensure_room(
        self, room_id: str, entity_ids: list[str], name: str | None = None
    ) -> dict:
        """取房间；不存在就按默认尺寸建一个，并把没定过位的实体自动排进去。"""
        await self.async_load()
        room = self.rooms.get(room_id)
        if room is None:
            room = {
                "id": room_id,
                "name": name or (DEFAULT_ROOM_NAME if room_id == DEFAULT_ROOM_ID else room_id),
                "w": DEFAULT_ROOM_WIDTH,
                "d": DEFAULT_ROOM_DEPTH,
                "h": DEFAULT_ROOM_HEIGHT,
                "devices": {},
            }
            self.rooms[room_id] = room

        devices: dict[str, dict] = room.setdefault("devices", {})
        missing = [eid for eid in entity_ids if eid not in devices]
        if missing:
            devices.update(
                auto_layout(missing, room["w"], room["d"], room["h"])
            )
            await self.async_save()

        # 已经不在集成里的实体，顺手清掉，免得房间越积越脏
        alive = set(entity_ids)
        stale = [eid for eid in list(devices) if eid not in alive]
        for eid in stale:
            devices.pop(eid, None)
        if stale:
            await self.async_save()

        return dict(room)

    async def async_update_room(
        self,
        room_id: str,
        *,
        name: str | None = None,
        width: float | None = None,
        depth: float | None = None,
        height: float | None = None,
        devices: list[dict] | None = None,
    ) -> dict:
        await self.async_load()
        room = self.rooms.setdefault(
            room_id,
            {
                "id": room_id,
                "name": name or room_id,
                "w": DEFAULT_ROOM_WIDTH,
                "d": DEFAULT_ROOM_DEPTH,
                "h": DEFAULT_ROOM_HEIGHT,
                "devices": {},
            },
        )

        if name:
            room["name"] = name
        if width:
            room["w"] = _r(min(max(float(width), 2.0), 30.0))
        if depth:
            room["d"] = _r(min(max(float(depth), 2.0), 30.0))
        if height:
            room["h"] = _r(min(max(float(height), 2.0), 12.0))

        if devices:
            stored: dict[str, dict] = room.setdefault("devices", {})
            for item in devices:
                entity_id = str(item.get("entity_id") or "").strip()
                if not entity_id:
                    continue
                surface = str(item.get("surface") or "wall")
                if surface not in SURFACES:
                    surface = "wall"
                stored[entity_id] = {
                    "surface": surface,
                    "x": _r(item.get("x", 0)),
                    "y": _r(item.get("y", 1.5)),
                    "z": _r(item.get("z", 0)),
                }

        await self.async_save()
        return dict(room)

    async def async_save(self) -> None:
        await self._store.async_save(self._data)