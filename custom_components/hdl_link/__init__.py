"""HDL LINK 集成入口：一个配置条目 = 一个 HDL 主网关。

纯本地对接模式（对齐 HDL 开放平台的「本地三方应用」方式）：
- 直接与网关建立本地连接，**不在网关侧安装任何驱动**
- 读功能点 / 属性定义 / 场景 / 房间，并下发控制
- 状态靠周期读 + 网关可选的主动上报（配了本地密钥才解得上报）

保留的服务：
- hdl_link.bind        面板按键 / 场景 sid 绑定到 HA 实体或动作
- hdl_link.scene_list  列出网关场景 + 当前绑定情况（排查用）
"""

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

# 仪表盘（侧边栏「HDL 设备」）：删掉集成时把它里面的 HDL 卡片一起收走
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
    """注册服务与前端资源（不依赖连接，启动顺序无关）。"""
    _async_register_services(hass)
    await _async_register_frontend(hass)
    await _async_register_panel(hass)
    return True


def _js_url(front_dir: Path) -> str:
    """带文件时间戳的模块地址：改了 JS 浏览器必定重新拉，不用让人手动清缓存。"""
    try:
        ver = int((front_dir / FRONTEND_JS).stat().st_mtime)
    except OSError:
        ver = 0
    return f"{FRONTEND_URL}/{FRONTEND_JS}?v={ver}"


async def _async_register_frontend(hass: HomeAssistant) -> None:
    """挂静态资源、加载卡片脚本、注册 WebSocket 接口。

    静态目录一次性注册：卡片与侧边栏面板共用同一个 JS 模块，
    Three.js 从 vendor 本地加载，不依赖外网 CDN（HA 主机常在内网）。
    """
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
    except Exception as err:  # noqa: BLE001 - 已注册或宿主不支持时降级
        LOGGER.warning("HDL LINK 静态目录注册失败（%s），空间视图将不可用", err)

    add_extra_js_url(hass, _js_url(front_dir))
    hdl_ws.async_register(hass)


async def _async_register_panel(hass: HomeAssistant) -> None:
    """在侧边栏加一个「HDL 空间」全屏视图（有配置条目时才挂）。"""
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
    """建立 LINK 连接并加载平台。"""
    # 删掉最后一条条目时侧边栏面板会被摘掉，重新接入要能自己回来，
    # 不能等到重启（async_setup 只在集成首次加载时跑一次）
    await _async_register_panel(hass)

    coordinator = HdlCoordinator(hass, entry)

    try:
        await coordinator.async_connect()
    except (LinkError, OSError) as err:
        LOGGER.error("连接 HDL 网关 %s 失败: %s", entry.data.get("host"), err)
        raise ConfigEntryNotReady(f"无法连接 HDL 网关 {entry.data.get('host')}: {err}") from err

    await coordinator.async_config_entry_first_refresh()

    hass.data.setdefault(DOMAIN, {})[entry.entry_id] = coordinator

    # 只保留网关这一个设备（承载连接信息与配置入口）；
    # 功能模块与场景不再建 HA 设备，实体直接属于集成条目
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

    # 勾回来的实体先复活：注册表条目、entity_id、名称、落位都还在，不用重建
    _async_restore_retired_entities(hass, entry)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    _async_prune_orphan_entities(hass, entry)
    await _async_purge_spatial(hass)
    await _async_register_site(hass, entry)
    await _async_sync_cloud_space(hass, entry)
    await _async_sync_areas(hass, entry)
    entry.async_on_unload(entry.add_update_listener(_async_update_listener))

    # 实体页上删掉某个设备（或重新扫描后实体换名）时，空间视图立刻跟着清，
    # 不用等下次重启才把幽灵设备收走
    @callback
    def _async_entity_gone(event) -> None:
        if event.data.get("action") != "remove":
            return
        entry.async_create_background_task(
            hass, _async_purge_spatial(hass), f"{DOMAIN}-spatial-purge"
        )

    entry.async_on_unload(hass.bus.async_listen("entity_registry_updated", _async_entity_gone))

    async def _heartbeat_loop() -> None:
        """心跳保活 + 兜底刷新（网关不主动上报时靠这里把状态拉回来）。"""
        while True:
            await asyncio.sleep(HEARTBEAT_INTERVAL)
            await coordinator.gateway.async_heartbeat()
            try:
                await coordinator.async_poll_now()
            except Exception as err:  # noqa: BLE001 - 保活失败不能中断循环
                LOGGER.warning("周期刷新失败: %s", err)

    entry.async_create_background_task(hass, _heartbeat_loop(), f"{DOMAIN}-heartbeat")

    # 无驱动反向控制（可选）：把勾选的 HA 实体作为一台 LINK 三方设备暴露给网关
    exporter = VadExporter(hass, entry, coordinator.gateway.host)
    await exporter.async_start()
    hass.data.setdefault(DOMAIN, {})[f"{entry.entry_id}_vad"] = exporter

    return True


def _mapped_sids(entry: ConfigEntry) -> set[str]:
    """配置条目里还映射着的 sid（功能 + 场景）。"""
    sids = {str(i.get("sid")) for i in entry.data.get(CONF_ENTITIES, []) if i.get("sid")}
    sids |= {str(s.get("sid")) for s in entry.data.get(CONF_SCENES, []) if s.get("sid")}
    return sids


def _sid_of(registry_item) -> str:
    """唯一的唯一标识格式是 <gw_id>-<sid>-<key>，从中间取 sid。"""
    parts = str(getattr(registry_item, "unique_id", "") or "").split("-")
    return parts[1] if len(parts) >= 3 else ""


@callback
def _async_prune_orphan_entities(hass: HomeAssistant, entry: ConfigEntry) -> int:
    """把配置条目里已经没有映射的实体停用（不是删除）。

    以前这里是物理删注册表条目：用户改过的 entity_id、名称、图标、区域、
    历史和自动化引用会一起没掉，勾回来还得重新配置。现在改成停用并打标签，
    实体从界面和空间视图里消失，但一切设置和落位都留着，勾回来原地复活。
    """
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
    """把重新出现在映射里、之前被停用的实体启用回来。"""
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
    """这条条目下「暂时停用、等着勾回来」的实体，它们的落位要留着。"""
    from homeassistant.helpers import entity_registry as er

    registry = er.async_get(hass)
    return {
        item.entity_id
        for item in er.async_entries_for_config_entry(registry, entry.entry_id)
        if RETIRED_LABEL in (item.labels or set())
    }


@callback
def _spatial_store(hass: HomeAssistant):
    """取共享的空间存储实例。

    整份存储只允许有一个实例：各处自己新建的话，先加载的那个会拿着旧快照
    回写文件，把别的流程刚登记的归属和落位覆盖掉。
    """
    from .websocket_api import async_register

    return async_register(hass)


async def _async_purge_spatial(hass: HomeAssistant) -> int:
    """清掉空间视图里已经不存在的实体（删网关 / 删设备 / 重新扫描后）。

    空间的落位是按 entity_id 存的，实体没了还留着会在 3D 视图和房间计数里
    变成幽灵设备。判活基准必须是「配置条目里还有映射」，不能只看实体注册表：
    取消勾选后注册表条目不会自动删，只看注册表就会把幽灵当成活的留着。
    - 只清 HDL LINK 自己的实体，别的集成不碰
    - 所有配置条目都没了，就把整套楼层房间一起收掉
    """
    from homeassistant.helpers import entity_registry as er

    entries = hass.config_entries.async_entries(DOMAIN)
    store = _spatial_store(hass)
    try:
        await store.async_load()
    except Exception as err:  # noqa: BLE001 - 存储读不出来不影响集成主体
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
            # 停用待恢复的实体也算活的：落位留着，勾回来设备还摆在原处
            if _sid_of(item) in keep or RETIRED_LABEL in (item.labels or set()):
                alive.add(item.entity_id)
    # 判活基准是「所有网关」，清理也要覆盖所有空间：一台网关掉线不能把另一住宅的落位清掉
    known = await store.all_sites_devices()
    gone = [eid for eid in known if eid not in alive]
    if not gone:
        return 0

    removed = await store.async_purge_sites(gone)
    if removed:
        LOGGER.info("空间视图清理了 %d 个已移除的设备", removed)
    return removed


async def _async_register_site(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """把这条条目登记到它的空间（同住宅多网关共用一个空间）。

    空间归属要在同步之前定下来：平台和网关都没有空间表时，界面上的空间视图
    也得知道这些实体属于谁，不然会跑到别的住宅里去。
    """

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
    except Exception as err:  # noqa: BLE001 - 登记失败只影响空间视图默认值
        LOGGER.warning("登记空间归属失败: %s", err, exc_info=True)


async def _async_collect_space(
    hass: HomeAssistant, entry: ConfigEntry
) -> tuple[str, list[dict], list[dict], dict[str, list[str]], list[str], dict[str, str]] | None:
    """拉平台与网关的空间表、设备归属，供首次同步与重新整理共用。"""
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
        # 平台里没有空间表（未做户型）时，网关工程里的房间照样能用
        try:
            rows = await gateway.async_rooms()
        except Exception as err:  # noqa: BLE001 - 网关读失败不能连累集成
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
    """首次接入：按住宅把楼层房间和设备归属同步进来。

    空间以平台为准（登录后按住宅拉）：平台没有记录时才退到网关直读。
    「哪个设备在哪间房」两边都取一遍：平台设备表带房间 uid，网关的房间绑定
    关系更新更及时；两处都没有归属的设备，按名字分一次房，不让它堆在设备库。
    首次同步是合并：房间名跟随平台，尺寸、坐标和用户摆好的设备都保留。
    - 没登录平台 / 没有 homeId：跳过平台这一步，网关侧照常同步
    - 任何失败只记日志，绝不阻断网关连接
    """

    collected = await _async_collect_space(hass, entry)
    if collected is None:
        return
    home_id, rows, bindings, sid_map, entity_ids, groups = collected

    store = _spatial_store(hass)
    try:
        # 先落到「这个住宅」的空间：多网关多住宅时各自的空间互不干扰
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
    except Exception as err:  # noqa: BLE001 - 存储异常不能连累集成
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
        # 平台设备表没有房间归属、网关绑定又是旧编号时走到这里
        LOGGER.info("平台与网关都没有可用的房间归属，设备按名称分房")


async def async_resync_cloud_space(hass: HomeAssistant, entry: ConfigEntry) -> dict[str, int]:
    """用户点「重新整理空间」：重拉空间表，自动落位的设备重新分房，手摆的保留。"""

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
    except Exception as err:  # noqa: BLE001 - 存储异常不能连累集成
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
    """整理前先算一遍，供确认页展示：会新增几间、改名几间、搬几台、进库几台。"""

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
    except Exception as err:  # noqa: BLE001 - 预览失败按「没有可预览的内容」处理
        LOGGER.debug("整理预览计算失败: %s", err)
        return {}


@callback
def _notify(hass: HomeAssistant, title: str, message: str, notification_id: str) -> None:
    """发一条可追溯的通知：同步这种后台动作，结果要能被看见。"""
    from homeassistant.components import persistent_notification

    persistent_notification.async_create(
        hass, message, title, notification_id=f"{DOMAIN}_{notification_id}"
    )


def _merge_bindings(platform: list[dict], gateway_items: list[dict]) -> list[dict]:
    """平台与网关的房间绑定关系合并：同一房间把功能 sid 并起来。"""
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
    """entity_id → 所属模块标识。

    一个模块（RCU、面板）下的灯、温度、按键是同一处的一堆功能，
    没有房间归属时应该整组落到同一间房，而不是被拆散。
    """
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
    """sid → 实体列表。一个功能可能拆成多个实体（空调同时有温控与温度）。"""
    from homeassistant.helpers import entity_registry as er

    registry = er.async_get(hass)
    mapping: dict[str, list[str]] = {}
    for item in er.async_entries_for_config_entry(registry, entry.entry_id):
        sid = _sid_of(item)
        if sid:
            mapping.setdefault(sid, []).append(item.entity_id)
    return mapping


async def async_remove_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """配置条目（网关）被删除：这条集成留下的东西一并收走。

    - 空间视图里这台网关的设备（原有行为）
    - 侧边栏「HDL 空间」面板（只在最后一条条目被删时收）
    - 侧边栏「HDL 设备」仪表盘里指向本集成实体的卡片；卡片被摘空了连仪表盘一起删

    实体注册表要等这个钩子跑完才清，所以先在这里把实体 id 记下来。
    """
    entities = _entry_entity_ids(hass, entry)
    await _async_purge_spatial(hass)

    if hass.config_entries.async_entries(DOMAIN):
        # 还有别的网关：只把这台网关从它的空间里摘掉，其他住宅的布局一动不动

        store = _spatial_store(hass)
        try:
            await store.async_detach_entry(
                entry.entry_id, str(entry.data.get(CONF_GW_ID) or "")
            )
        except Exception as err:  # noqa: BLE001 - 摘不掉不影响删除本身
            LOGGER.debug("从空间里摘除网关失败: %s", err)
        return  # 面板与仪表盘继续留着

    await _async_remove_panel(hass)
    await _async_clean_dashboard(hass, entities)


def _entry_entity_ids(hass: HomeAssistant, entry: ConfigEntry) -> set[str]:
    """这条条目当前占着的实体 id。"""
    from homeassistant.helpers import entity_registry as er

    registry = er.async_get(hass)
    return {
        item.entity_id
        for item in er.async_entries_for_config_entry(registry, entry.entry_id)
    }


async def _async_remove_panel(hass: HomeAssistant) -> None:
    """摘掉侧边栏「HDL 空间」。"""
    hass.data.pop(f"{DOMAIN}_panel_ready", None)
    try:
        from homeassistant.components import frontend

        frontend.async_remove_panel(hass, PANEL_PATH)
    except (ImportError, KeyError, ValueError) as err:  # noqa: BLE001
        LOGGER.debug("移除 HDL 空间面板跳过: %s", err)


def _card_entities(card) -> set[str]:
    """卡片直接引用的实体（tile / entities / glance / entity_id 等写法都覆盖）。"""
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
    """递归摘掉引用本集成实体的卡片，返回 (剩下的卡片, 摘掉的项数)。"""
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
    """单实体卡片整张摘掉；entities 列表只摘我们那几项，别的保留。"""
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
    """一组卡片里只剩标题（heading）时，把标题也去掉，别留个孤零零的分区名。"""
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
    """就地清理仪表盘配置，返回摘掉的卡片数。"""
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
    """仪表盘里还有没有任何引用实体的卡片。"""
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
    """把「HDL 设备」仪表盘里属于本集成的卡片摘掉；摘空了连仪表盘一起删。"""
    if not ours:
        return
    try:
        from homeassistant.components.lovelace.const import LOVELACE_DATA
    except ImportError:  # 没启 Lovelace
        return

    data = hass.data.get(LOVELACE_DATA)
    dashboards = getattr(data, "dashboards", None) or {}
    dashboard = dashboards.get(DASHBOARD_URL)
    if dashboard is None:
        return

    try:
        config = await dashboard.async_load(force=True)
    except Exception as err:  # noqa: BLE001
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
        except Exception as err:  # noqa: BLE001
            LOGGER.warning("保存「HDL 设备」仪表盘失败: %s", err)
            return
        LOGGER.info("已从「HDL 设备」仪表盘移除 %d 张 HDL 卡片", removed)
        return

    await _async_delete_dashboard(hass, dashboard)
    LOGGER.info("「HDL 设备」仪表盘只剩 HDL 卡片，已随集成一起删除（%d 张）", removed)


async def _async_delete_dashboard(hass: HomeAssistant, dashboard) -> None:
    """删掉整个仪表盘：内容、侧边栏面板、以及 lovelace_dashboards 里的元数据。"""
    try:
        await dashboard.async_delete()
    except Exception as err:  # noqa: BLE001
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
    except (ImportError, KeyError, ValueError) as err:  # noqa: BLE001
        LOGGER.debug("移除 HDL 设备仪表盘面板跳过: %s", err)

    # 侧边栏条目来自 lovelace_dashboards，不摘掉的话重启后会再冒出来（空仪表盘）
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
    except Exception as err:  # noqa: BLE001
        LOGGER.debug("清理仪表盘元数据失败: %s", err)


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """卸载：停平台、停反向控制、关连接。"""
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
    """允许在设备页直接删掉网关里已不存在的残留设备（历史会话/换网关留下的影子设备）。"""
    LOGGER.info("移除 HDL LINK 残留设备: %s", device_entry.name)
    await _async_purge_spatial(hass)
    return True


async def _async_update_listener(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """选项/数据变更后重载。

    HA 2026.12 起 ConfigEntry 通知监听器时会直接把它当协程交给
    async_create_task，同步回调（返回 None）会抛
    ``TypeError: a coroutine was expected, got None`` —— 所以这里必须是 async。

    用 async_schedule_reload：在监听回调里直接 await async_reload 会被
    HA 2026.12 视为非法（嵌套重载），调度到事件循环下一轮执行。
    """
    hass.config_entries.async_schedule_reload(entry.entry_id)


@callback
def _async_prune_module_devices(hass: HomeAssistant, entry: ConfigEntry, gw_id: str) -> None:
    """删除旧版本留下的「功能模块 / 场景」设备条目，只留网关设备。

    老版本会按物理模块和场景各建一个设备，区域需要分配在模块上；
    现在改为区域直接分配给功能实体，这些历史条目留着会让设备页一片杂乱。
    """
    registry = dr.async_get(hass)
    # 网关 identifier 连接前后大小写可能不同，统一按小写比对，避免把网关自己也删了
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
    """把空间视图里落位好的功能实体，按房间名归到同名 HA 区域。

    集成本身不建「功能模块」设备，所以实体默认落在「未分配」：
    概览的区域卡片、任意仪表盘的添加卡片面板、设备页都看不到它们的分组。
    这里按 hdl_link.spatial 里房间 → 设备的关系补上区域，
    只填空值，用户手工改过的区域不覆盖。
    """
    from homeassistant.helpers import area_registry as ar
    from homeassistant.helpers import entity_registry as er

    store = _spatial_store(hass)
    try:
        await store.async_load()
    except Exception as err:  # noqa: BLE001 - 读不到空间配置不影响集成主体
        LOGGER.debug("读取空间配置失败，跳过区域同步: %s", err)
        return

    # 只同步这台网关所属空间的房间，别的住宅的区域不掺和
    await store.async_use_site(
        store.site_id(entry.data.get(CONF_HOME_ID), entry.data.get(CONF_GW_ID)),
        home_id=entry.data.get(CONF_HOME_ID) or "",
        gw_id=entry.data.get(CONF_GW_ID) or "",
        entry_id=entry.entry_id,
    )

    placed = store.all_devices()
    if not placed:
        return

    # 多个空间时区域名加空间前缀，免得两个住宅的「客厅」挤在同一个区域里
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
    """注册 bind / scene_list 两个服务（只注册一次）。"""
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
        """列出网关里的场景 + 每个场景的 HA 绑定情况（排查「面板按了没反应」用）。"""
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
        """给一个 HA 实体在网关里建一对「开/关」场景并绑定。

        网关不会把虚拟设备的控制转发给三方设备（实测只回执、不投递），
        但「场景执行」一定会广播 scene/status/up，所以 Studio / App / 面板里点这对
        场景就等于控制 HA 实体，不需要在网关装任何驱动。
        """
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
        # 建完回读一遍，确认两条场景都真的落到网关里（网关会静默丢弃不完整的 add）
        try:
            scenes = await coordinator.gateway.async_scenes()
        except Exception:  # noqa: BLE001
            scenes = []
        existing = {str(s.get("sid") or "") for s in scenes}
        for item in results:
            item["present"] = item["sid"] in existing
        return {"entity_id": entity_id, "label": label, "scenes": results}

    async def _handle_scene_bridge_remove(call: ServiceCall) -> dict:
        """拆掉某个 HA 实体的场景桥：删网关里这对场景，并清掉绑定。"""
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
