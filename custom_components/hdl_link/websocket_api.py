"""前端用的 WebSocket 接口：楼层 / 房间 / 设备落位。

前端不直接碰存储，统一走这几条命令；以后再加「按区域分房」「房间模板」
之类的能力，也只改这里。
"""

from __future__ import annotations

import logging

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er

from .const import DOMAIN
from .spatial import SpatialStore

LOGGER = logging.getLogger(__name__)

DATA_SPATIAL = "spatial_store"

COMMAND_GET = f"{DOMAIN}/spatial/get"
COMMAND_SET = f"{DOMAIN}/spatial/set"
COMMAND_TEMPLATE = f"{DOMAIN}/spatial/template"
COMMAND_FLOOR = f"{DOMAIN}/spatial/floor"
COMMAND_ROOM = f"{DOMAIN}/spatial/room"
COMMAND_LAYOUT_EXPORT = f"{DOMAIN}/spatial/layout/export"
COMMAND_LAYOUT_IMPORT = f"{DOMAIN}/spatial/layout/import"


@callback
def async_register(hass: HomeAssistant) -> SpatialStore:
    """注册命令并返回存储实例（重复调用安全）。"""
    if DATA_SPATIAL not in hass.data:
        hass.data[DATA_SPATIAL] = SpatialStore(hass)
    store: SpatialStore = hass.data[DATA_SPATIAL]

    if not hass.data.get(f"{DOMAIN}_spatial_ws_ready"):
        hass.data[f"{DOMAIN}_spatial_ws_ready"] = True
        for handler in (
            ws_get,
            ws_set,
            ws_template,
            ws_floor,
            ws_room,
            ws_layout_export,
            ws_layout_import,
        ):
            websocket_api.async_register_command(hass, handler)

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


def _device_rows(hass: HomeAssistant, store: SpatialStore) -> list[dict]:
    rows: list[dict] = []
    states = hass.states
    for entity_id, (room_id, pos) in store.all_devices().items():
        state = states.get(entity_id)
        name = state.attributes.get("friendly_name") if state else None
        rows.append(
            {
                "entity_id": entity_id,
                "name": name or entity_id.split(".", 1)[-1],
                "domain": entity_id.split(".", 1)[0],
                "room_id": room_id,
                "surface": pos.get("surface", "wall"),
                "x": pos.get("x", 0),
                "y": pos.get("y", 1.5),
                "z": pos.get("z", 0),
            }
        )
    rows.sort(key=lambda r: r["entity_id"])
    return rows


@callback
def _payload(hass: HomeAssistant, store: SpatialStore) -> dict:
    entity_ids = _entry_entity_ids(hass)
    placed = store.all_devices()
    unplaced = []
    for eid in entity_ids:
        if eid in placed:
            continue
        state = hass.states.get(eid)
        unplaced.append(
            {
                "entity_id": eid,
                "name": (state.attributes.get("friendly_name") if state else None)
                or eid.split(".", 1)[-1],
                "domain": eid.split(".", 1)[0],
            }
        )
    return {
        "floors": [
            {
                "id": fid,
                "name": store.floors[fid].get("name") or fid,
                "rooms": len(store.floors[fid].get("rooms") or {}),
                "active": fid == store.active_floor_id,
            }
            for fid in store.floor_order
            if fid in store.floors
        ],
        "floor": store.floor_payload(),
        "all_rooms": store.all_rooms_payload(),
        "devices": _device_rows(hass, store),
        "unplaced": unplaced,
    }


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_GET,
        vol.Optional("floor_id"): str,
    }
)
@websocket_api.async_response
async def ws_get(hass: HomeAssistant, connection, msg) -> None:
    """返回楼层、房间、设备坐标，以及还没落位的实体。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    floor_id = msg.get("floor_id")
    if floor_id:
        await store.async_floor_action("activate", floor_id, None, _entry_entity_ids(hass))
    await store.async_ensure(_entry_entity_ids(hass))
    connection.send_result(msg["id"], _payload(hass, store))


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_SET,
        vol.Required("devices"): [
            {
                vol.Required("entity_id"): str,
                vol.Required("room_id"): str,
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
    """保存一批设备的落位（可跨房间搬）。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    await store.async_place_batch(msg["devices"])
    connection.send_result(msg["id"], _payload(hass, store))


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_TEMPLATE,
        vol.Required("template"): vol.In(["1b1l", "2b1l", "3b2l", "custom"]),
        vol.Optional("floors", default=1): vol.Coerce(int),
    }
)
@websocket_api.async_response
async def ws_template(hass: HomeAssistant, connection, msg) -> None:
    """套用户型模板（重建房间，设备按名字重新分房）。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    await store.async_apply_template(msg["template"], msg["floors"], _entry_entity_ids(hass))
    connection.send_result(msg["id"], _payload(hass, store))


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_FLOOR,
        vol.Required("action"): vol.In(["add", "remove", "rename", "activate"]),
        vol.Optional("floor_id"): str,
        vol.Optional("name"): str,
    }
)
@websocket_api.async_response
async def ws_floor(hass: HomeAssistant, connection, msg) -> None:
    """增删楼层 / 改名 / 切换当前楼层。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    await store.async_floor_action(
        msg["action"], msg.get("floor_id"), msg.get("name"), _entry_entity_ids(hass)
    )
    connection.send_result(msg["id"], _payload(hass, store))


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_ROOM,
        vol.Required("action"): vol.In(["add", "remove", "update", "clear", "furniture"]),
        vol.Optional("floor_id"): str,
        vol.Optional("room_id"): str,
        vol.Optional("name"): str,
        vol.Optional("room_type"): str,
        vol.Optional("w"): vol.Coerce(float),
        vol.Optional("d"): vol.Coerce(float),
        vol.Optional("h"): vol.Coerce(float),
        vol.Optional("x"): vol.Coerce(float),
        vol.Optional("z"): vol.Coerce(float),
        vol.Optional("furn_key"): str,
        vol.Optional("furn_x"): vol.Coerce(float),
        vol.Optional("furn_z"): vol.Coerce(float),
        vol.Optional("furn_rot"): vol.Coerce(int),
    }
)
@websocket_api.async_response
async def ws_room(hass: HomeAssistant, connection, msg) -> None:
    """增删房间 / 改房间名、尺寸、位置 / 摆家具。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    await store.async_room_action(
        msg["action"],
        msg.get("floor_id"),
        msg.get("room_id"),
        name=msg.get("name"),
        rtype=msg.get("room_type"),
        width=msg.get("w"),
        depth=msg.get("d"),
        height=msg.get("h"),
        x=msg.get("x"),
        z=msg.get("z"),
        furn_key=msg.get("furn_key"),
        furn_x=msg.get("furn_x"),
        furn_z=msg.get("furn_z"),
        furn_rot=msg.get("furn_rot"),
    )
    connection.send_result(msg["id"], _payload(hass, store))


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_LAYOUT_EXPORT,
    }
)
@websocket_api.async_response
async def ws_layout_export(hass: HomeAssistant, connection, msg) -> None:
    """导出可移植户型：纯空间几何 + 家具摆位，不含任何设备信息。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    await store.async_load()
    connection.send_result(msg["id"], {"layout": store.export_layout()})


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_LAYOUT_IMPORT,
        vol.Required("layout"): dict,
        vol.Optional("move_devices", default=True): bool,
    }
)
@websocket_api.async_response
async def ws_layout_import(hass: HomeAssistant, connection, msg) -> None:
    """导入可移植户型：替换楼层结构，设备按同名房间接回。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    try:
        await store.async_import_layout(
            msg["layout"], _entry_entity_ids(hass), bool(msg.get("move_devices", True))
        )
    except ValueError as err:
        connection.send_error(msg["id"], "invalid_format", str(err))
        return
    connection.send_result(msg["id"], _payload(hass, store))