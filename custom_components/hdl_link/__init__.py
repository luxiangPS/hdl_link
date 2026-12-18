

from __future__ import annotations

import asyncio
import logging
from pathlib import Path

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse, callback
from homeassistant.exceptions import ConfigEntryNotReady
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers import device_registry as dr

from . import websocket_api as hdl_ws
from .const import (
    CONF_ENTITIES,
    CONF_GW_ID,
    CONF_HOME_ID,
    CONF_SCENES,
    DOMAIN,
    MANUFACTURER,
    RETIRED_LABEL,
)
from .coordinator import HdlCoordinator
from .protocol import LinkError
from .vad_export import VadExporter

LOGGER = logging.getLogger(__name__)

PLATFORMS: list[Platform] = [
    Platform.BINARY_SENSOR,
    Platform.BUTTON,
    Platform.CLIMATE,
    Platform.COVER,
    Platform.FAN,
    Platform.LIGHT,
    Platform.SENSOR,
    Platform.SWITCH,
]

HEARTBEAT_INTERVAL = 30

FRONTEND_URL = "/hdl_link_static"
FRONTEND_JS = "hdl-link-room-card.js"
PANEL_PATH = "hdl-room"
PANEL_ELEMENT = "hdl-link-room-panel"


DASHBOARD_ID = "hdl_devices"
DASHBOARD_URL = "hdl-devices"
DASHBOARD_STORE = "lovelace_dashboards"
DASHBOARDS_STORE_VERSION = 1

SERVICE_BIND = "bind"
SERVICE_SCENE_LIST = "scene_list"
SERVICE_SCENE_BRIDGE = "scene_bridge"
SERVICE_SCENE_BRIDGE_REMOVE = "scene_bridge_remove"

SCAN_SCHEMA = vol.Schema({vol.Optional("entry_id"): cv.string})
SCENE_BRIDGE_SCHEMA = vol.Schema(
    {
        vol.Required("entity_id"): cv.entity_id,
        vol.Optional("name"): cv.string,
        vol.Optional("entry_id"): cv.string,
    }
)
BIND_SCHEMA = vol.Schema(
    {
        vol.Required("sid"): cv.string,
        vol.Optional("entity_id"): vol.Any(cv.string, None),
        vol.Optional("mode", default="action"): vol.In(["follow", "action"]),
        vol.Optional("action", default="toggle"): cv.string,
        vol.Optional("trigger", default="any"): vol.In(["any", "on", "off"]),
        vol.Optional("spk"): cv.string,
        vol.Optional("name"): cv.string,
    }
)


async def async_setup(hass: HomeAssistant, config: ConfigEntry) -> bool:

    _async_register_services(hass)
    await _async_register_frontend(hass)
    await _async_register_panel(hass)
    return True


def _js_url(front_dir: Path) -> str:

    try:
        ver = int((front_dir / FRONTEND_JS).stat().st_mtime)
    except OSError:
        ver = 0
    return f"{FRONTEND_URL}/{FRONTEND_JS}?v={ver}"


async def _async_register_frontend(hass: HomeAssistant) -> None:

    if hass.data.get(f"{DOMAIN}_frontend_ready"):
        return
    hass.data[f"{DOMAIN}_frontend_ready"] = True

    from homeassistant.components.http import StaticPathConfig
    from homeassistant.components.frontend import add_extra_js_url

    front_dir = Path(__file__).parent / "frontend"
    try:
        await hass.http.async_register_static_paths(
            [StaticPathConfig(FRONTEND_URL, str(front_dir), False)]
        )
    except Exception as err:
        LOGGER.warning("HDL LINK 静态目录注册失败（%s），空间视图将不可用", err)

    add_extra_js_url(hass, _js_url(front_dir))
    hdl_ws.async_register(hass)


async def _async_register_panel(hass: HomeAssistant) -> None:

    if hass.data.get(f"{DOMAIN}_panel_ready"):
        return
    hass.data[f"{DOMAIN}_panel_ready"] = True

    from homeassistant.components import panel_custom

    try:
        await panel_custom.async_register_panel(
            hass,
            frontend_url_path=PANEL_PATH,
            webcomponent_name=PANEL_ELEMENT,
            sidebar_title="HDL 空间",
            sidebar_icon="mdi:home-floor-0",
            module_url=_js_url(Path(__file__).parent / "frontend"),
            embed_iframe=False,
            require_admin=False,
        )
    except ValueError as err:
        LOGGER.debug("侧边栏面板已存在: %s", err)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:


    await _async_register_panel(hass)

    coordinator = HdlCoordinator(hass, entry)

    try:
        await coordinator.async_connect()
    except (LinkError, OSError) as err:
        LOGGER.error("连接 HDL 网关 %s 失败: %s", entry.data.get("host"), err)
        raise ConfigEntryNotReady(f"无法连接 HDL 网关 {entry.data.get('host')}: {err}") from err

    await coordinator.async_config_entry_first_refresh()

    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = coordinator


    device_registry = dr.async_get(hass)
    device_registry.async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(DOMAIN, coordinator.gw_id)},
        manufacturer=MANUFACTURER,
        model="HDL 主网关（LINK）",
        name=coordinator.gw_name,
        configuration_url=f"http://{coordinator.gateway.host}",
    )
    _async_prune_module_devices(hass, entry, coordinator.gw_id)


    _async_restore_retired_entities(hass, entry)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    _async_prune_orphan_entities(hass, entry)
    await _async_purge_spatial(hass)
    await _async_register_site(hass, entry)
    await _async_sync_cloud_space(hass, entry)
    await _async_sync_areas(hass, entry)
    entry.async_on_unload(entry.add_update_listener(_async_update_listener))


    @callback
    def _async_entity_gone(event) -> None:
        if event.data.get("action") != "remove":
            return
        entry.async_create_background_task(
            hass, _async_purge_spatial(hass), f"{DOMAIN}-spatial-purge"
        )

    entry.async_on_unload(hass.bus.async_listen("entity_registry_updated", _async_entity_gone))

    async def _heartbeat_loop() -> None:

        while True:
            await asyncio.sleep(HEARTBEAT_INTERVAL)
            await coordinator.gateway.async_heartbeat()
            try:
                await coordinator.async_poll_now()
            except Exception as err:
                LOGGER.warning("周期刷新失败: %s", err)

    entry.async_create_background_task(hass, _heartbeat_loop(), f"{DOMAIN}-heartbeat")


    exporter = VadExporter(hass, entry, coordinator.gateway.host)
    await exporter.async_start()
    hass.data.setdefault(DOMAIN, {})[f"{entry.entry_id}_vad"] = exporter

    return True


def _mapped_sids(entry: ConfigEntry) -> set[str]:

    sids = {str(i.get("sid")) for i in entry.data.get(CONF_ENTITIES, []) if i.get("sid")}
    sids |= {str(s.get("sid")) for s in entry.data.get(CONF_SCENES, []) if s.get("sid")}
    return sids


def _sid_of(registry_item) -> str:

    parts = str(getattr(registry_item, "unique_id", "") or "").split("-")
    return parts[1] if len(parts) >= 3 else ""


@callback
def _async_prune_orphan_entities(hass: HomeAssistant, entry: ConfigEntry) -> int:

    from homeassistant.helpers import entity_registry as er

    registry = er.async_get(hass)
    keep = _mapped_sids(entry)
    if not keep:
        return 0
    disabled = 0
    for item in list(er.async_entries_for_config_entry(registry, entry.entry_id)):
        if _sid_of(item) in keep or RETIRED_LABEL in (item.labels or set()):
            continue
        registry.async_update_entity(
            item.entity_id,
            disabled_by=er.RegistryEntryDisabler.USER,
            labels=set(item.labels or set()) | {RETIRED_LABEL},
        )
        disabled += 1
    if disabled:
        LOGGER.info("停用了 %d 个已不在映射里的实体（可重新勾选恢复）", disabled)
    return disabled


@callback
def _async_restore_retired_entities(hass: HomeAssistant, entry: ConfigEntry) -> int:

    from homeassistant.helpers import entity_registry as er

    registry = er.async_get(hass)
    keep = _mapped_sids(entry)
    if not keep:
        return 0
    restored = 0
    for item in list(er.async_entries_for_config_entry(registry, entry.entry_id)):
        if _sid_of(item) not in keep or RETIRED_LABEL not in (item.labels or set()):
            continue
        registry.async_update_entity(
            item.entity_id,
            disabled_by=None,
            labels=set(item.labels or set()) - {RETIRED_LABEL},
        )
        restored += 1
    if restored:
        LOGGER.info("恢复了 %d 个重新勾选的实体", restored)
    return restored


def _retired_entities(hass: HomeAssistant, entry: ConfigEntry) -> set[str]:

    from homeassistant.helpers import entity_registry as er

    registry = er.async_get(hass)
    return {
        item.entity_id
        for item in er.async_entries_for_config_entry(registry, entry.entry_id)
        if RETIRED_LABEL in (item.labels or set())
    }


@callback
def _spatial_store(hass: HomeAssistant):

    from .websocket_api import async_register

    return async_register(hass)


async def _async_purge_spatial(hass: HomeAssistant) -> int:

    from homeassistant.helpers import entity_registry as er

    entries = hass.config_entries.async_entries(DOMAIN)
    store = _spatial_store(hass)
    try:
        await store.async_load()
    except Exception as err:
        LOGGER.debug("读取空间配置失败，跳过清理: %s", err)
        return 0

    if not entries:
        if store.sites_payload():
            await store.async_reset()
            LOGGER.info("HDL LINK 配置条目已全部移除，空间布局一并清空")
        return 0

    registry = er.async_get(hass)
    alive: set[str] = set()
    for entry in entries:
        keep = _mapped_sids(entry)
        for item in er.async_entries_for_config_entry(registry, entry.entry_id):

            if _sid_of(item) in keep or RETIRED_LABEL in (item.labels or set()):
                alive.add(item.entity_id)

    known = await store.all_sites_devices()
    gone = [eid for eid in known if eid not in alive]
    if not gone:
        return 0

    removed = await store.async_purge_sites(gone)
    if removed:
        LOGGER.info("空间视图清理了 %d 个已移除的设备", removed)
    return removed


async def _async_register_site(hass: HomeAssistant, entry: ConfigEntry) -> None:


    coordinator = hass.data.get(DOMAIN, {}).get(entry.entry_id)
    gw_id = str(
        getattr(coordinator, "gw_id", "") or entry.data.get(CONF_GW_ID) or ""
    ).strip()
    home_id = str(entry.data.get(CONF_HOME_ID) or "").strip()
    store = _spatial_store(hass)
    try:
        await store.async_use_site(
            store.site_id(home_id, gw_id),
            name=str(getattr(coordinator, "gw_name", "") or entry.title or ""),
            home_id=home_id,
            gw_id=gw_id,
            entry_id=entry.entry_id,
        )
    except Exception as err:
        LOGGER.warning("登记空间归属失败: %s", err, exc_info=True)


async def _async_collect_space(
    hass: HomeAssistant, entry: ConfigEntry
) -> tuple[str, list[dict], list[dict], dict[str, list[str]], list[str], dict[str, str]] | None:

    from .cloud import (
        HdlCloudError,
        async_load_session,
        async_warm_credentials,
        bindings_from_devices,
        room_refs,
    )

    await async_warm_credentials(hass)

    coordinator = hass.data.get(DOMAIN, {}).get(entry.entry_id)
    gateway = getattr(coordinator, "gateway", None)
    if gateway is None:
        LOGGER.debug("网关尚未连接，跳过空间同步")
        return None

    home_id = str(entry.data.get(CONF_HOME_ID) or entry.data.get(CONF_GW_ID) or "").strip()
    platform_home = entry.data.get(CONF_HOME_ID)
    client = await async_load_session(hass) if platform_home else None

    rows: list[dict] = []
    if client is not None:
        try:
            rows = await client.async_rooms(platform_home)
        except HdlCloudError as err:
            LOGGER.warning("从平台拉取住宅空间失败: %s %s", err.code, err.message)
    if not rows:

        try:
            rows = await gateway.async_rooms()
        except Exception as err:
            LOGGER.debug("从网关读取空间表失败: %s", err)
    if not rows:
        LOGGER.debug("平台与网关都没有空间记录，跳过空间同步")
        return None

    sid_map = _sid_entity_map(hass, entry)
    bindings: list[dict] = []
    groups: dict[str, str] = {}
    if client is not None:
        try:
            devices = await client.async_devices(platform_home)
        except HdlCloudError as err:
            LOGGER.warning("从平台读取设备归属失败: %s %s", err.code, err.message)
        else:
            bindings = bindings_from_devices(devices, room_refs(rows))
            groups = _device_groups(devices, sid_map)

    room_uids = [
        str(row.get("uid") or row.get("roomId") or "").strip()
        for row in rows
        if str(row.get("roomType") or "").upper() != "FLOOR"
    ]
    gateway_bindings = await gateway.async_room_bindings([uid for uid in room_uids if uid])
    if gateway_bindings:
        bindings = _merge_bindings(bindings, gateway_bindings)

    entity_ids = [eid for ids in sid_map.values() for eid in ids]
    return home_id, rows, bindings, sid_map, entity_ids, groups


async def _async_sync_cloud_space(hass: HomeAssistant, entry: ConfigEntry) -> None:


    collected = await _async_collect_space(hass, entry)
    if collected is None:
        return
    home_id, rows, bindings, sid_map, entity_ids, groups = collected

    store = _spatial_store(hass)
    try:

        await store.async_use_site(
            store.site_id(home_id, entry.data.get(CONF_GW_ID)),
            name=str(entry.title or ""),
            home_id=home_id,
            gw_id=entry.data.get(CONF_GW_ID) or "",
            entry_id=entry.entry_id,
        )
        result = await store.async_sync_space(
            home_id, rows, bindings, sid_map, entity_ids, groups
        )
    except Exception as err:
        LOGGER.warning("写入住宅空间失败: %s", err)
        _notify(
            hass,
            "HDL LINK 空间同步失败",
            f"读取到住宅空间，但写回布局时出错：{err}\n"
            "3D 视图可能还是上一次的布局。可以到集成选项里点「重新整理空间」重试。",
            "hdl_link_space_sync",
        )
        return
    if result["added"] or result["renamed"] or result["placed"]:
        LOGGER.info(
            "已按住宅同步空间：%d 个房间记录，新增 %d 间、改名 %d 间、落位 %d 个设备",
            len(rows),
            result["added"],
            result["renamed"],
            result["placed"],
        )
    else:
        LOGGER.debug("住宅空间与本地一致，无需改动")
    if bindings and not result["placed"]:

        LOGGER.info("平台与网关都没有可用的房间归属，设备按名称分房")


async def async_resync_cloud_space(hass: HomeAssistant, entry: ConfigEntry) -> dict[str, int]:


    collected = await _async_collect_space(hass, entry)
    if collected is None:
        return {}
    home_id, rows, bindings, sid_map, entity_ids, groups = collected

    store = _spatial_store(hass)
    try:
        await store.async_use_site(
            store.site_id(home_id, entry.data.get(CONF_GW_ID)),
            name=str(entry.title or ""),
            home_id=home_id,
            gw_id=entry.data.get(CONF_GW_ID) or "",
            entry_id=entry.entry_id,
        )
        result = await store.async_resync_space(
            home_id, rows, bindings, sid_map, entity_ids, groups, _retired_entities(hass, entry)
        )
    except Exception as err:
        LOGGER.warning("重新整理空间失败: %s", err)
        _notify(
            hass,
            "HDL LINK 空间整理失败",
            f"整理过程中出错：{err}\n原来的布局没有被改动，可以稍后重试。",
            "hdl_link_space_resync",
        )
        return {}
    LOGGER.info(
        "重新整理空间完成：房间 %d 间，摘掉 %d 个自动落位设备，重放 %d 个，设备库留 %d 个",
        result.get("rooms") or len(rows),
        result.get("kept", 0),
        result.get("placed", 0),
        result.get("parked", 0),
    )
    _notify(
        hass,
        "HDL LINK 空间已重新整理",
        "\n".join(
            [
                f"- 房间 {result.get('rooms') or len(rows)} 间"
                f"（新增 {result.get('added', 0)}，改名 {result.get('renamed', 0)}）",
                f"- 重新落位 {result.get('placed', 0)} 台，重新分房 {result.get('kept', 0)} 台",
                f"- 设备库现有 {result.get('parked', 0)} 台",
                "手动摆过的位置都保留了。",
            ]
        ),
        "hdl_link_space_resync",
    )
    return result


async def async_preview_cloud_space(hass: HomeAssistant, entry: ConfigEntry) -> dict:


    collected = await _async_collect_space(hass, entry)
    if collected is None:
        return {}
    home_id, rows, bindings, sid_map, entity_ids, groups = collected

    store = _spatial_store(hass)
    try:
        await store.async_use_site(
            store.site_id(home_id, entry.data.get(CONF_GW_ID)),
            name=str(entry.title or ""),
            home_id=home_id,
            gw_id=entry.data.get(CONF_GW_ID) or "",
            entry_id=entry.entry_id,
        )
        return await store.async_preview_resync(
            home_id, rows, bindings, sid_map, entity_ids, groups, _retired_entities(hass, entry)
        )
    except Exception as err:
        LOGGER.debug("整理预览计算失败: %s", err)
        return {}


@callback
def _notify(hass: HomeAssistant, title: str, message: str, notification_id: str) -> None:

    from homeassistant.components import persistent_notification

    persistent_notification.async_create(
        hass, message, title, notification_id=f"{DOMAIN}_{notification_id}"
    )


def _merge_bindings(platform: list[dict], gateway_items: list[dict]) -> list[dict]:

    merged: dict[str, list[str]] = {}
    for source in (platform, gateway_items):
        for item in source or []:
            if not isinstance(item, dict):
                continue
            uid = str(item.get("uId") or item.get("uid") or "").strip()
            if not uid:
                continue
            sids = merged.setdefault(uid, [])
            for fn in item.get("functions") or []:
                sid = str((fn or {}).get("sid") or "").strip()
                if sid and sid not in sids:
                    sids.append(sid)
    return [
        {"uId": uid, "functions": [{"sid": sid} for sid in sids]}
        for uid, sids in merged.items()
    ]


def _device_groups(
    devices: list[dict], sid_map: dict[str, list[str]]
) -> dict[str, str]:

    groups: dict[str, str] = {}
    for item in devices or []:
        if not isinstance(item, dict):
            continue
        sid = str(item.get("sid") or "").strip()
        key = str(item.get("oid") or item.get("deviceMac") or "").strip()
        if not sid or not key:
            continue
        for entity_id in sid_map.get(sid, []):
            groups[entity_id] = key
    return groups


def _sid_entity_map(hass: HomeAssistant, entry: ConfigEntry) -> dict[str, list[str]]:

    from homeassistant.helpers import entity_registry as er

    registry = er.async_get(hass)
    mapping: dict[str, list[str]] = {}
    for item in er.async_entries_for_config_entry(registry, entry.entry_id):
        sid = _sid_of(item)
        if sid:
            mapping.setdefault(sid, []).append(item.entity_id)
    return mapping


async def async_remove_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:

    entities = _entry_entity_ids(hass, entry)
    await _async_purge_spatial(hass)

    if hass.config_entries.async_entries(DOMAIN):


        store = _spatial_store(hass)
        try:
            await store.async_detach_entry(
                entry.entry_id, str(entry.data.get(CONF_GW_ID) or "")
            )
        except Exception as err:
            LOGGER.debug("从空间里摘除网关失败: %s", err)
        return

    await _async_remove_panel(hass)
    await _async_clean_dashboard(hass, entities)


def _entry_entity_ids(hass: HomeAssistant, entry: ConfigEntry) -> set[str]:

    from homeassistant.helpers import entity_registry as er

    registry = er.async_get(hass)
    return {
        item.entity_id
        for item in er.async_entries_for_config_entry(registry, entry.entry_id)
    }


async def _async_remove_panel(hass: HomeAssistant) -> None:

    hass.data.pop(f"{DOMAIN}_panel_ready", None)
    try:
        from homeassistant.components import frontend

        frontend.async_remove_panel(hass, PANEL_PATH)
    except (ImportError, KeyError, ValueError) as err:
        LOGGER.debug("移除 HDL 空间面板跳过: %s", err)


def _card_entities(card) -> set[str]:

    found: set[str] = set()
    if not isinstance(card, dict):
        return found
    if isinstance(card.get("entity"), str):
        found.add(card["entity"])
    for key in ("entity_id", "entities"):
        value = card.get(key)
        if isinstance(value, str):
            found.add(value)
        elif isinstance(value, list):
            for item in value:
                if isinstance(item, str):
                    found.add(item)
                elif isinstance(item, dict) and isinstance(item.get("entity"), str):
                    found.add(item["entity"])
    return found


def _strip_cards(cards: list, ours: set[str]) -> tuple[list, int]:

    kept: list = []
    removed = 0
    for card in cards:
        if not isinstance(card, dict):
            kept.append(card)
            continue
        if isinstance(card.get("cards"), list):
            inner, count = _strip_cards(card["cards"], ours)
            removed += count
            card = {**card, "cards": inner}
        new_card, count = _prune_card(card, ours)
        removed += count
        if new_card is not None:
            kept.append(new_card)
    return kept, removed


def _prune_card(card: dict, ours: set[str]) -> tuple[dict | None, int]:

    for key in ("entity", "entity_id"):
        value = card.get(key)
        if isinstance(value, str) and value in ours:
            return None, 1

    entities = card.get("entities")
    if not isinstance(entities, list):
        return card, 0

    kept: list = []
    dropped = 0
    for item in entities:
        name = (
            item
            if isinstance(item, str)
            else item.get("entity") if isinstance(item, dict) else None
        )
        if isinstance(name, str) and name in ours:
            dropped += 1
            continue
        kept.append(item)
    if not dropped:
        return card, 0
    if not kept:
        return None, dropped
    return {**card, "entities": kept}, dropped


def _drop_dangling_headings(cards: list) -> list:

    has_content = any(
        isinstance(card, dict)
        and card.get("type") != "heading"
        and not (isinstance(card.get("cards"), list) and not card["cards"])
        for card in cards
    )
    if has_content:
        return cards
    return [
        card
        for card in cards
        if not (isinstance(card, dict) and card.get("type") == "heading")
    ]


def _clean_dashboard_config(config: dict, ours: set[str]) -> int:

    removed = 0
    for view in config.get("views") or []:
        if not isinstance(view, dict):
            continue
        if isinstance(view.get("cards"), list):
            kept, count = _strip_cards(view["cards"], ours)
            removed += count
            view["cards"] = _drop_dangling_headings(kept)
        for section in view.get("sections") or []:
            if not isinstance(section, dict) or not isinstance(section.get("cards"), list):
                continue
            kept, count = _strip_cards(section["cards"], ours)
            removed += count
            section["cards"] = _drop_dangling_headings(kept)
    return removed


def _dashboard_has_entities(config: dict) -> bool:

    for view in config.get("views") or []:
        if not isinstance(view, dict):
            continue
        for card in view.get("cards") or []:
            if _card_entities(card):
                return True
        for section in view.get("sections") or []:
            if not isinstance(section, dict):
                continue
            for card in section.get("cards") or []:
                if _card_entities(card):
                    return True
    return False


async def _async_clean_dashboard(hass: HomeAssistant, ours: set[str]) -> None:

    if not ours:
        return
    try:
        from homeassistant.components.lovelace.const import LOVELACE_DATA
    except ImportError:
        return

    data = hass.data.get(LOVELACE_DATA)
    dashboards = getattr(data, "dashboards", None) or {}
    dashboard = dashboards.get(DASHBOARD_URL)
    if dashboard is None:
        return

    try:
        config = await dashboard.async_load(force=True)
    except Exception as err:
        LOGGER.debug("读取「HDL 设备」仪表盘失败: %s", err)
        return
    if not isinstance(config, dict):
        return

    removed = _clean_dashboard_config(config, ours)
    if not removed:
        return

    if _dashboard_has_entities(config):
        try:
            await dashboard.async_save(config)
        except Exception as err:
            LOGGER.warning("保存「HDL 设备」仪表盘失败: %s", err)
            return
        LOGGER.info("已从「HDL 设备」仪表盘移除 %d 张 HDL 卡片", removed)
        return

    await _async_delete_dashboard(hass, dashboard)
    LOGGER.info("「HDL 设备」仪表盘只剩 HDL 卡片，已随集成一起删除（%d 张）", removed)


async def _async_delete_dashboard(hass: HomeAssistant, dashboard) -> None:

    try:
        await dashboard.async_delete()
    except Exception as err:
        LOGGER.debug("删除「HDL 设备」仪表盘内容失败: %s", err)

    try:
        from homeassistant.components.lovelace.const import LOVELACE_DATA

        data = hass.data.get(LOVELACE_DATA)
        if data is not None:
            data.dashboards.pop(DASHBOARD_URL, None)
    except ImportError:
        pass

    try:
        from homeassistant.components import frontend

        frontend.async_remove_panel(hass, DASHBOARD_URL)
    except (ImportError, KeyError, ValueError) as err:
        LOGGER.debug("移除 HDL 设备仪表盘面板跳过: %s", err)


    try:
        from homeassistant.helpers.storage import Store

        store = Store(hass, DASHBOARDS_STORE_VERSION, DASHBOARD_STORE)
        raw = await store.async_load()
        items = (raw or {}).get("items") if isinstance(raw, dict) else None
        if isinstance(items, list):
            kept = [
                item
                for item in items
                if not (
                    isinstance(item, dict)
                    and (
                        item.get("id") == DASHBOARD_ID
                        or item.get("url_path") == DASHBOARD_URL
                    )
                )
            ]
            if len(kept) != len(items):
                raw["items"] = kept
                await store.async_save(raw)
    except Exception as err:
        LOGGER.debug("清理仪表盘元数据失败: %s", err)


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:

    exporter = hass.data.get(DOMAIN, {}).pop(f"{entry.entry_id}_vad", None)
    if exporter is not None:
        await exporter.async_stop()
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    coordinator: HdlCoordinator | None = hass.data.get(DOMAIN, {}).pop(entry.entry_id, None)
    if coordinator is not None:
        await coordinator.async_close()
    return unload_ok


async def async_remove_config_entry_device(
    hass: HomeAssistant, entry: ConfigEntry, device_entry: dr.DeviceEntry
) -> bool:

    LOGGER.info("移除 HDL LINK 残留设备: %s", device_entry.name)
    await _async_purge_spatial(hass)
    return True


async def _async_update_listener(hass: HomeAssistant, entry: ConfigEntry) -> None:

    hass.config_entries.async_schedule_reload(entry.entry_id)


@callback
def _async_prune_module_devices(hass: HomeAssistant, entry: ConfigEntry, gw_id: str) -> None:

    registry = dr.async_get(hass)

    keep_ids = {
        str(value).strip().lower()
        for value in (gw_id, entry.data.get(CONF_GW_ID), entry.data.get(CONF_GW_ID, ""))
        if value
    }
    removed = 0
    for device in dr.async_entries_for_config_entry(registry, entry.entry_id):
        own = [ident for ident in device.identifiers if ident[0] == DOMAIN]
        if not own:
            continue
        if any(str(ident[1]).strip().lower() in keep_ids for ident in own):
            continue
        LOGGER.info("清理历史设备条目：%s", device.name)
        registry.async_remove_device(device.id)
        removed += 1
    if removed:
        LOGGER.info("已清理 %d 个历史设备条目（功能与场景改为直接作为实体）", removed)


async def _async_sync_areas(hass: HomeAssistant, entry: ConfigEntry) -> None:

    from homeassistant.helpers import area_registry as ar
    from homeassistant.helpers import entity_registry as er

    store = _spatial_store(hass)
    try:
        await store.async_load()
    except Exception as err:
        LOGGER.debug("读取空间配置失败，跳过区域同步: %s", err)
        return


    await store.async_use_site(
        store.site_id(entry.data.get(CONF_HOME_ID), entry.data.get(CONF_GW_ID)),
        home_id=entry.data.get(CONF_HOME_ID) or "",
        gw_id=entry.data.get(CONF_GW_ID) or "",
        entry_id=entry.entry_id,
    )

    placed = store.all_devices()
    if not placed:
        return


    sites = store.sites_payload()
    prefix = f"{store.site_name()} · " if len(sites) > 1 and store.site_name() else ""

    room_names: dict[str, str] = {}
    for floor in store.floors.values():
        for rid, room in (floor.get("rooms") or {}).items():
            name = str(room.get("name") or rid).strip()
            if name:
                room_names[str(rid)] = name

    areas = ar.async_get(hass)
    entities = er.async_get(hass)
    changed = 0
    for entity_id, (room_id, _pos) in placed.items():
        room_name = room_names.get(str(room_id))
        if not room_name:
            continue
        entry_item = entities.async_get(entity_id)
        if entry_item is None or entry_item.area_id:
            continue
        title = f"{prefix}{room_name}" if prefix else room_name
        area = areas.async_get_area_by_name(title) or areas.async_create(title)
        entities.async_update_entity(entity_id, area_id=area.id)
        changed += 1
    if changed:
        LOGGER.info("已按 HDL 房间把 %d 个实体归入 HA 区域", changed)


def _async_register_services(hass: HomeAssistant) -> None:

    flag_key = f"{DOMAIN}_services_ready"
    if hass.data.get(flag_key):
        return
    hass.data[flag_key] = True

    def _coordinator(entry_id: str | None = None) -> HdlCoordinator | None:
        data = hass.data.get(DOMAIN) or {}
        if entry_id and entry_id in data:
            return data[entry_id]
        return next(iter(data.values())) if data else None

    async def _handle_bind(call: ServiceCall) -> dict:
        from .events import async_set_mapping

        return await async_set_mapping(
            hass,
            str(call.data["sid"]),
            entity_id=call.data.get("entity_id"),
            mode=call.data.get("mode", "action"),
            action=call.data.get("action", "toggle"),
            trigger=call.data.get("trigger", "any"),
            spk=call.data.get("spk"),
            name=call.data.get("name"),
        )

    if not hass.services.has_service(DOMAIN, SERVICE_BIND):
        hass.services.async_register(
            DOMAIN,
            SERVICE_BIND,
            _handle_bind,
            schema=BIND_SCHEMA,
            supports_response=SupportsResponse.OPTIONAL,
        )

    async def _handle_scene_list(call: ServiceCall) -> dict:

        from .events import async_bindings, join_scene_bindings

        coordinator = _coordinator(call.data.get("entry_id"))
        if coordinator is None:
            raise ValueError("HDL LINK 尚未配置")
        scenes = await coordinator.gateway.async_scenes()
        data = await async_bindings(hass)
        return join_scene_bindings(scenes, data.get("sids") or {}, data.get("seen") or [])

    if not hass.services.has_service(DOMAIN, SERVICE_SCENE_LIST):
        hass.services.async_register(
            DOMAIN,
            SERVICE_SCENE_LIST,
            _handle_scene_list,
            schema=SCAN_SCHEMA,
            supports_response=SupportsResponse.OPTIONAL,
        )

    async def _handle_scene_bridge(call: ServiceCall) -> dict:

        from .events import async_set_mapping
        from .scene_bridge import scene_sids

        coordinator = _coordinator(call.data.get("entry_id"))
        if coordinator is None:
            raise ValueError("HDL LINK 尚未配置")
        entity_id = str(call.data["entity_id"])
        state = hass.states.get(entity_id)
        label = str(call.data.get("name") or (state.attributes.get("friendly_name") if state else "") or entity_id)
        sid_on, sid_off = scene_sids(entity_id)
        results = []
        for sid, scene_name, action in (
            (sid_on, f"{label} 开", "turn_on"),
            (sid_off, f"{label} 关", "turn_off"),
        ):
            resp = await coordinator.gateway.async_scene_add(sid, scene_name)
            code = str(resp.get("code") or "")
            results.append({"sid": sid, "name": scene_name, "add_code": code,
                            "add_msg": resp.get("msg")})
            if code not in ("0", "", "500"):
                continue
            await async_set_mapping(
                hass, sid, entity_id=entity_id, mode="action", action=action, name=scene_name
            )
            await asyncio.sleep(1)

        try:
            scenes = await coordinator.gateway.async_scenes()
        except Exception:
            scenes = []
        existing = {str(s.get("sid") or "") for s in scenes}
        for item in results:
            item["present"] = item["sid"] in existing
        return {"entity_id": entity_id, "label": label, "scenes": results}

    async def _handle_scene_bridge_remove(call: ServiceCall) -> dict:

        from .events import async_set_mapping
        from .scene_bridge import scene_sids

        coordinator = _coordinator(call.data.get("entry_id"))
        if coordinator is None:
            raise ValueError("HDL LINK 尚未配置")
        entity_id = str(call.data["entity_id"])
        removed = []
        for sid in scene_sids(entity_id):
            resp = await coordinator.gateway.async_scene_delete(sid)
            removed.append({"sid": sid, "code": str(resp.get("code") or "")})
            await async_set_mapping(hass, sid, entity_id=None)
            await asyncio.sleep(1)
        return {"entity_id": entity_id, "removed": removed}

    if not hass.services.has_service(DOMAIN, SERVICE_SCENE_BRIDGE):
        hass.services.async_register(
            DOMAIN,
            SERVICE_SCENE_BRIDGE,
            _handle_scene_bridge,
            schema=SCENE_BRIDGE_SCHEMA,
            supports_response=SupportsResponse.OPTIONAL,
        )
    if not hass.services.has_service(DOMAIN, SERVICE_SCENE_BRIDGE_REMOVE):
        hass.services.async_register(
            DOMAIN,
            SERVICE_SCENE_BRIDGE_REMOVE,
            _handle_scene_bridge_remove,
            schema=SCENE_BRIDGE_SCHEMA,
            supports_response=SupportsResponse.OPTIONAL,
        )


__all__ = ["async_setup_entry", "async_unload_entry", "CONF_GW_ID"]
