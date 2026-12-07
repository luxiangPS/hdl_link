"""前端用的 WebSocket 接口：读 / 写 3D 房间的空间坐标。

前端（Lovelace 卡片、侧边栏面板）不直接碰存储，统一走这两条命令，
后续要做「多房间一起展示」或「按区域自动分房」，只改这里即可。
"""

from __future__ import annotations

import logging

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er

from .const import DOMAIN
from .spatial import DEFAULT_ROOM_ID, SpatialStore

LOGGER = logging.getLogger(__name__)

DATA_SPATIAL = "spatial_store"

COMMAND_GET = f"{DOMAIN}/spatial/get"
COMMAND_SET = f"{DOMAIN}/spatial/set"


@callback
def async_register(hass: HomeAssistant) -> SpatialStore:
    """注册命令并返回存储实例（重复调用安全）。"""
    if DATA_SPATIAL not in hass.data:
        hass.data[DATA_SPATIAL] = SpatialStore(hass)
    store: SpatialStore = hass.data[DATA_SPATIAL]

    if not hass.data.get(f"{DOMAIN}_spatial_ws_ready"):
        hass.data[f"{DOMAIN}_spatial_ws_ready"] = True
        websocket_api.async_register_command(hass, ws_get)
        websocket_api.async_register_command(hass, ws_set)

    return store


@callback
def _entry_entity_ids(hass: HomeAssistant) -> list[str]:
    """当前所有 HDL LINK 配置条目下的实体。"""
    registry = er.async_get(hass)
    entity_ids: list[str] = []
    for entry in hass.config_entries.async_entries(DOMAIN):
        entity_ids.extend(
            item.entity_id for item in er.async_entries_for_config_entry(registry, entry.entry_id)
        )
    return sorted(set(entity_ids))


@callback
def _room_summary(room: dict) -> dict:
    return {
        "id": room.get("id"),
        "name": room.get("name"),
        "w": room.get("w"),
        "d": room.get("d"),
        "h": room.get("h"),
    }


def _device_rows(hass: HomeAssistant, room: dict) -> list[dict]:
    rows: list[dict] = []
    states = hass.states
    for entity_id, pos in (room.get("devices") or {}).items():
        state = states.get(entity_id)
        name = None
        if state is not None:
            name = state.attributes.get("friendly_name")
        rows.append(
            {
                "entity_id": entity_id,
                "name": name or entity_id.split(".", 1)[-1],
                "domain": entity_id.split(".", 1)[0],
                "surface": pos.get("surface", "wall"),
                "x": pos.get("x", 0),
                "y": pos.get("y", 1.5),
                "z": pos.get("z", 0),
            }
        )
    rows.sort(key=lambda r: r["entity_id"])
    return rows


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_GET,
        vol.Optional("room_id"): str,
    }
)
@websocket_api.async_response
async def ws_get(hass: HomeAssistant, connection, msg) -> None:
    """返回房间尺寸、实体坐标，以及所有可选房间。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    entity_ids = _entry_entity_ids(hass)

    room_id = msg.get("room_id") or DEFAULT_ROOM_ID
    room = await store.async_ensure_room(room_id, entity_ids)

    connection.send_result(
        msg["id"],
        {
            "rooms": [_room_summary(r) for r in store.rooms.values()],
            "room": _room_summary(room),
            "devices": _device_rows(hass, room),
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_SET,
        vol.Required("room_id"): str,
        vol.Optional("name"): str,
        vol.Optional("w"): vol.Coerce(float),
        vol.Optional("d"): vol.Coerce(float),
        vol.Optional("h"): vol.Coerce(float),
        vol.Optional("devices"): [
            {
                vol.Required("entity_id"): str,
                vol.Optional("surface"): str,
                vol.Optional("x"): vol.Coerce(float),
                vol.Optional("y"): vol.Coerce(float),
                vol.Optional("z"): vol.Coerce(float),
            }
        ],
    }
)
@websocket_api.async_response
async def ws_set(hass: HomeAssistant, connection, msg) -> None:
    """保存房间尺寸或某个实体的落位。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    room = await store.async_update_room(
        msg["room_id"],
        name=msg.get("name"),
        width=msg.get("w"),
        depth=msg.get("d"),
        height=msg.get("h"),
        devices=msg.get("devices"),
    )
    connection.send_result(
        msg["id"],
        {"room": _room_summary(room), "devices": _device_rows(hass, room)},
    )