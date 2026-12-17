"""前端用的 WebSocket 接口：楼层 / 房间 / 设备落位。

前端不直接碰存储，统一走这几条命令；以后再加「按区域分房」「房间模板」
之类的能力，也只改这里。
"""

from __future__ import annotations

import functools
import logging

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er

from .const import DOMAIN, RETIRED_LABEL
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
COMMAND_SITES = f"{DOMAIN}/spatial/sites"
COMMAND_SITE = f"{DOMAIN}/spatial/site"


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
            ws_sites,
            ws_site,
        ):
            websocket_api.async_register_command(hass, handler)

    return store


def _retired_ids(hass: HomeAssistant, store: SpatialStore) -> set[str]:
    """本空间里暂时停用、等着勾回来的实体：它们的落位不能被当成幽灵清掉。"""
    registry = er.async_get(hass)
    entry_ids = store.site_entry_ids() or [
        e.entry_id for e in hass.config_entries.async_entries(DOMAIN)
    ]
    out: set[str] = set()
    for entry_id in entry_ids:
        for item in er.async_entries_for_config_entry(registry, entry_id):
            if RETIRED_LABEL in (getattr(item, "labels", None) or set()):
                out.add(item.entity_id)
    return out


def _live(item) -> bool:
    """启用中的实体才上界面。

    取消勾选改成停用（不删）之后，注册表里会留着一批 disabled 条目；
    它们还带着旧落位，但不能当成"房间里的设备"显示出来。
    """
    return getattr(item, "disabled_by", None) is None


@callback
def _entry_entity_ids(hass: HomeAssistant) -> list[str]:
    """当前所有 HDL LINK 配置条目下启用中的实体。"""
    registry = er.async_get(hass)
    entity_ids: list[str] = []
    for entry in hass.config_entries.async_entries(DOMAIN):
        entity_ids.extend(
            item.entity_id
            for item in er.async_entries_for_config_entry(registry, entry.entry_id)
            if _live(item)
        )
    return sorted(set(entity_ids))


def _with_site(handler):
    """所有空间命令都先按 site_id 切到对应空间，再执行业务。"""

    @functools.wraps(handler)
    async def wrapper(hass: HomeAssistant, connection, msg) -> None:
        store: SpatialStore = hass.data[DATA_SPATIAL]
        await _use_requested_site(store, msg)
        await handler(hass, connection, msg)

    return wrapper


def _site_entity_ids(hass: HomeAssistant, store: SpatialStore) -> list[str]:
    """当前空间（住宅）下的实体：别的住宅的设备不该出现在这个空间里。

    空间还没登记归属时（老数据、首次启动、网关暂时离线）退回全量：
    宁可多显示几台，也不能把取不到归属当成「设备全没了」。
    """
    entry_ids = store.site_entry_ids()
    if not entry_ids:
        return _entry_entity_ids(hass)
    registry = er.async_get(hass)
    entity_ids: list[str] = []
    for entry_id in entry_ids:
        entity_ids.extend(
            item.entity_id
            for item in er.async_entries_for_config_entry(registry, entry_id)
            if _live(item)
        )
    return sorted(set(entity_ids))


async def _use_requested_site(store: SpatialStore, msg) -> None:
    """按前端带的 site_id 切换空间；没带就用上次看的那个。"""
    await store.async_load()
    site_id = str(msg.get("site_id") or store.active_site or store.site or "")
    if site_id:
        await store.async_use_site(site_id)
    if store.site_entry_ids():
        return
    # 归属缺失（老数据升级、网关那次没登记上）：按空间里的住宅号把条目补回来，
    # 否则这个空间算不出自己的实体，界面上会少设备
    home = store.site_home_id()
    if not home:
        return
    from .const import CONF_GW_ID, CONF_HOME_ID

    for entry in store.hass.config_entries.async_entries(DOMAIN):
        if str(entry.data.get(CONF_HOME_ID) or "") == home:
            await store.async_use_site(
                store.site,
                name=str(entry.title or ""),
                home_id=home,
                gw_id=str(entry.data.get(CONF_GW_ID) or ""),
                entry_id=entry.entry_id,
            )


def _device_rows(hass: HomeAssistant, store: SpatialStore, allowed: set[str]) -> list[dict]:
    rows: list[dict] = []
    states = hass.states
    for entity_id, (room_id, pos) in store.all_devices().items():
        if entity_id not in allowed:
            continue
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
def _site_online(hass: HomeAssistant, store: SpatialStore) -> bool | None:
    """本空间任一网关连上就算在线；拿不到网关时返回 None，交给界面自己判断。"""
    pool = hass.data.get(DOMAIN) or {}
    entries = store.site_entry_ids() or [
        eid for eid, item in pool.items() if getattr(item, "gateway", None) is not None
    ]
    known = False
    for eid in entries:
        client = getattr(getattr(pool.get(eid), "gateway", None), "client", None)
        if client is None:
            continue
        known = True
        if client.connected:
            return True
    return False if known else None


def _rooms_with_counts(store: SpatialStore, payload: dict, placed: dict) -> dict:
    """房间设备数按「当前看得见的设备」重算。

    store 里还留着停用设备的旧落位，直接数会把已隐藏的设备算进房间。
    """
    per_room: dict[str, int] = {}
    for _eid, (room_id, _pos) in placed.items():
        per_room[room_id] = per_room.get(room_id, 0) + 1
    for room in payload.get("rooms") or []:
        room["count"] = per_room.get(room.get("id"), 0)
    return payload


def _payload(hass: HomeAssistant, store: SpatialStore) -> dict:
    entity_ids = _site_entity_ids(hass, store)
    allowed = set(entity_ids)
    placed = {eid: pos for eid, pos in store.all_devices().items() if eid in allowed}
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
        "site": {"id": store.site, "name": store.site_name() or "默认空间"},
        "sites": store.sites_payload(),
        # 网关在线与否以链路为准：设备状态里一堆 unknown 只说明模块没上报，
        # 不能据此判断网关掉线（前端原先那样猜会把整层误报成离线）
        "online": _site_online(hass, store),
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
        "floor": _rooms_with_counts(store, store.floor_payload(), placed),
        "all_rooms": _rooms_with_counts(store, {"rooms": store.all_rooms_payload()}, placed)["rooms"],
        "devices": _device_rows(hass, store, allowed),
        "unplaced": unplaced,
    }


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_GET,
        vol.Optional("site_id"): str,
        vol.Optional("floor_id"): str,
    }
)
@websocket_api.async_response
@_with_site
async def ws_get(hass: HomeAssistant, connection, msg) -> None:
    """返回楼层、房间、设备坐标，以及还没落位的实体。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    floor_id = msg.get("floor_id")
    if floor_id:
        await store.async_floor_action("activate", floor_id, None, _site_entity_ids(hass, store))
    await store.async_ensure(_site_entity_ids(hass, store), _retired_ids(hass, store))
    connection.send_result(msg["id"], _payload(hass, store))


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_SET,
        vol.Optional("site_id"): str,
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
@websocket_api.require_admin
@websocket_api.async_response
@_with_site
async def ws_set(hass: HomeAssistant, connection, msg) -> None:
    """保存一批设备的落位（可跨房间搬）。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    await store.async_place_batch(msg["devices"])
    connection.send_result(msg["id"], _payload(hass, store))


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_TEMPLATE,
        vol.Optional("site_id"): str,
        vol.Required("template"): vol.In(["1b1l", "2b1l", "3b2l", "custom"]),
        vol.Optional("floors", default=1): vol.Coerce(int),
    }
)
@websocket_api.require_admin
@websocket_api.async_response
@_with_site
async def ws_template(hass: HomeAssistant, connection, msg) -> None:
    """套用户型模板（重建房间，设备按名字重新分房）。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    await store.async_apply_template(msg["template"], msg["floors"], _site_entity_ids(hass, store))
    connection.send_result(msg["id"], _payload(hass, store))


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_FLOOR,
        vol.Optional("site_id"): str,
        vol.Required("action"): vol.In(["add", "remove", "rename", "activate"]),
        vol.Optional("floor_id"): str,
        vol.Optional("name"): str,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
@_with_site
async def ws_floor(hass: HomeAssistant, connection, msg) -> None:
    """增删楼层 / 改名 / 切换当前楼层。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    await store.async_floor_action(
        msg["action"], msg.get("floor_id"), msg.get("name"), _site_entity_ids(hass, store)
    )
    connection.send_result(msg["id"], _payload(hass, store))


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_ROOM,
        vol.Optional("site_id"): str,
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
@websocket_api.require_admin
@websocket_api.async_response
@_with_site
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
        vol.Optional("site_id"): str,
    }
)
@websocket_api.async_response
@_with_site
async def ws_layout_export(hass: HomeAssistant, connection, msg) -> None:
    """导出可移植户型：纯空间几何 + 家具摆位，不含任何设备信息。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    await store.async_load()
    connection.send_result(msg["id"], {"layout": store.export_layout()})


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_LAYOUT_IMPORT,
        vol.Optional("site_id"): str,
        vol.Required("layout"): dict,
        vol.Optional("move_devices", default=True): bool,
    }
)
@websocket_api.require_admin
@websocket_api.async_response
@_with_site
async def ws_layout_import(hass: HomeAssistant, connection, msg) -> None:
    """导入可移植户型：替换楼层结构，设备按同名房间接回。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    try:
        await store.async_import_layout(
            msg["layout"], _site_entity_ids(hass, store), bool(msg.get("move_devices", True))
        )
    except ValueError as err:
        connection.send_error(msg["id"], "invalid_format", str(err))
        return
    connection.send_result(msg["id"], _payload(hass, store))


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_SITES,
    }
)
@websocket_api.async_response
async def ws_sites(hass: HomeAssistant, connection, msg) -> None:
    """空间列表：几个网关 / 几个住宅一眼看清，界面上用来做空间下拉。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    await store.async_load()
    connection.send_result(
        msg["id"],
        {
            "sites": store.sites_payload(),
            "active": store.site,
            "remembered": store.active_site,
        },
    )


@websocket_api.websocket_command(
    {
        vol.Required("type"): COMMAND_SITE,
        vol.Required("action"): vol.In(["switch", "rename"]),
        vol.Optional("site_id"): str,
        vol.Optional("name"): str,
    }
)
@websocket_api.async_response
async def ws_site(hass: HomeAssistant, connection, msg) -> None:
    """切换 / 重命名空间。切换会记住选择，下次打开还是这个空间。"""
    store: SpatialStore = hass.data[DATA_SPATIAL]
    await store.async_load()
    if msg["action"] == "rename":
        # 改名会改所有人看到的空间名，只有管理员能动；切换只影响自己的视图
        if not getattr(getattr(connection, "user", None), "is_admin", False):
            connection.send_error(msg["id"], "unauthorized", "只有管理员可以重命名空间")
            return
        name = await store.async_rename_site(msg.get("name") or "")
        if not name:
            connection.send_error(msg["id"], "invalid_name", "空间名不能为空")
            return
    else:
        site_id = str(msg.get("site_id") or "")
        if not await store.async_switch_site(site_id):
            connection.send_error(msg["id"], "not_found", f"空间不存在: {site_id}")
            return
    connection.send_result(msg["id"], _payload(hass, store))