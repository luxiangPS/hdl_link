"""数据协调器：一个配置条目一个网关连接；状态由网关主动上报驱动。"""

from __future__ import annotations

import logging
from datetime import timedelta
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .const import (
    CONF_ENTITIES,
    CONF_GW_ID,
    CONF_GW_NAME,
    CONF_HOST,
    CONF_LOCAL_SECRET,
    CONF_POLL_INTERVAL,
    CONF_PORT,
    DEFAULT_POLL_INTERVAL,
    DEFAULT_PORT,
    DOMAIN,
)
from .gateway import HdlGateway
from .protocol import LinkError

LOGGER = logging.getLogger(__name__)


class HdlCoordinator(DataUpdateCoordinator[dict[str, dict[str, str]]]):
    """持有网关连接与全部实体的实时属性。"""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        data = {**entry.data, **entry.options}
        raw_interval = data.get(CONF_POLL_INTERVAL)
        try:
            interval = int(raw_interval) if raw_interval not in (None, "") else DEFAULT_POLL_INTERVAL
        except (TypeError, ValueError):
            interval = DEFAULT_POLL_INTERVAL
        # 0 表示不做周期轮询：网关会主动上报状态变化，实体只在收到上报或手动刷新时更新
        super().__init__(
            hass,
            LOGGER,
            name=f"{DOMAIN}-{data.get(CONF_HOST)}",
            update_interval=timedelta(seconds=interval) if interval > 0 else None,
        )
        self.entry = entry
        self.gw_id: str = str(data.get(CONF_GW_ID) or "")
        self.gw_name: str = str(data.get(CONF_GW_NAME) or data.get(CONF_HOST))
        self.gateway = HdlGateway(
            str(data[CONF_HOST]),
            self.gw_id,
            int(data.get(CONF_PORT, DEFAULT_PORT)),
            local_secret=str(data.get(CONF_LOCAL_SECRET) or "") or None,
        )
        # sid -> 实体配置
        self.entities: dict[str, dict[str, Any]] = {
            str(item["sid"]): item for item in data.get(CONF_ENTITIES, []) if item.get("sid")
        }
        # 场景列表
        self.scenes: list[dict[str, Any]] = list(data.get("scenes") or [])
        # sid -> 展示名（同一设备下重名时自动补通道号，避免出现一堆同名实体）
        self.display_names: dict[str, str] = self._build_display_names()
        # oid -> 物理模块信息
        self.devices: dict[str, dict[str, Any]] = {}
        # 网关里真实存在的功能点 sid（用来判断"这个 sid 是否还在网关里"）
        self.function_sids: set[str] = set()
        # sid -> 网关报的在线状态（模块 / 总线掉线的功能点是 False；没读到过的按在线）
        self.online: dict[str, bool] = {}
        # sid -> 网关属性定义里的键集合（写属性前先看设备支持什么，避免整包被拒）
        self.attr_keys: dict[str, set[str]] = {}

    @staticmethod
    def _channel_of(sid: str) -> int | None:
        """从 sid 取通道号：<oid:16><模块:4><通道:4><后缀:4>。"""
        if len(sid) < 24:
            return None
        try:
            return int(sid[20:24], 16)
        except ValueError:
            return None

    def _build_display_names(self) -> dict[str, str]:
        """给每个 sid 一个可读且在同一设备内唯一的名称。"""
        seen: dict[tuple[str, str], int] = {}
        out: dict[str, str] = {}
        for sid, item in self.entities.items():
            channel = self._channel_of(sid)
            raw = str(item.get("name") or "").strip()
            base = raw or (f"通道 {channel:02d}" if channel is not None else sid)
            key = (str(item.get("oid") or ""), base)
            count = seen.get(key, 0) + 1
            seen[key] = count
            if count == 1:
                out[sid] = base
            elif channel is not None:
                out[sid] = f"{base}（通道 {channel:02d}）"
            else:
                out[sid] = f"{base} #{count}"
        return out

    # ------------------------------------------------------------------ 连接
    async def async_connect(self) -> None:
        # 网关主动上报（已解密）直接并入实体状态；默认不轮询，只在启动与手动刷新时读取全量
        self.gateway.client.push_handler = self._on_push
        self.gateway.client.event_handler = self._on_event
        info = await self.gateway.async_connect()
        if info and info.oid:
            self.gw_id = info.oid
        try:
            for item in await self.gateway.async_devices():
                oid = str(item.get("oid") or "")
                if oid:
                    self.devices[oid] = item
        except LinkError as err:
            LOGGER.debug("读取物理模块列表失败（不影响实体）: %s", err)
        await self.async_refresh_attr_keys()
        # 顺手记下每个功能点的在线状态：模块掉线时实体要显示不可用，而不是照旧显示上一次的值
        await self.async_refresh_function_sids()

    async def async_refresh_attr_keys(self) -> None:
        """读一次灯类功能的属性定义，记下每个功能到底有哪些可写键。

        设备属性表因固件/工程而异（本工程 light.rgb 就没有 colorful），
        写一个不存在的键会被网关整包拒掉，所以控制前先对表。
        """
        targets = [sid for sid, cfg in self.entities.items() if str(cfg.get("spk", "")).startswith("light.")]
        if not targets:
            return
        try:
            objects = await self.gateway.async_function_attributes(targets)
        except LinkError as err:
            LOGGER.debug("读取功能属性定义失败（沿用上次结果）: %s", err)
            return
        for obj in objects:
            sid = str(obj.get("sid") or "")
            keys = {
                str(attr.get("key"))
                for attr in obj.get("attributes") or []
                if isinstance(attr, dict) and attr.get("key") is not None
            }
            if sid and keys:
                self.attr_keys[sid] = keys

    async def async_refresh_function_sids(self) -> set[str]:
        """读网关现有的功能点清单：sid 集合 + 每个功能点的在线状态。"""
        try:
            functions = await self.gateway.async_functions()
        except LinkError as err:
            LOGGER.debug("读取功能点列表失败（沿用上次结果）: %s", err)
            return self.function_sids
        self.function_sids = {f.sid for f in functions if f.sid}
        self.online = {f.sid: bool(f.online) for f in functions if f.sid}
        return self.function_sids

    async def async_close(self) -> None:
        await self.gateway.async_close()

    def _on_push(self, objects: list[dict[str, Any]]) -> None:
        """处理网关上报：把 status 合并进实体状态并推给实体。"""
        data = dict(self.data or {})
        changed = False
        for obj in objects:
            sid = str(obj.get("sid") or "")
            if not sid or sid not in self.entities:
                continue
            status = obj.get("status") or []
            values = {str(x.get("key")): str(x.get("value")) for x in status if x.get("key")}
            if not values:
                continue
            current = dict(data.get(sid) or {})
            if current == {**current, **values}:
                continue
            current.update(values)
            data[sid] = current
            changed = True
        if changed:
            self.async_set_updated_data(data)

    def _on_event(self, topic: str, body: dict[str, Any]) -> None:
        """HDL 上行事件 → 直接功能绑定。

        两条上行通道都走这里：
        - 功能点状态上报（加密）；
        - 场景 / 逻辑执行事件。
        统一按 **标识** 判断：命中绑定表就直接下发 HA 控制，命不中只记 seen。
        """
        objects = body.get("objects")
        items = objects if isinstance(objects, list) else ([objects] if isinstance(objects, dict) else [])
        if not items:
            return
        kind = body.get("kind") or ("scene" if "scene" in topic else "logic")
        hass = getattr(self, "hass", None)
        for item in items:
            if not isinstance(item, dict):
                continue
            sid = str(item.get("sid") or item.get("id") or "")
            payload = {
                "gateway": self.gw_id or "",
                "kind": kind,
                "sid": sid,
                "name": item.get("name") or "",
                "raw": item,
            }
            LOGGER.debug("HDL 上行: %s", payload)
            if kind == "down":
                # 用 WARNING 级别：HA 默认只把 WARNING 以上写进日志页，INFO 会被过滤
                LOGGER.warning("HDL LINK 收到网关下行控制 sid=%s status=%s", sid, item.get("status"))
            if hass is not None:
                hass.bus.async_fire(f"{DOMAIN}_hdl_event", payload)
        if hass is None:
            return
        try:
            from .events import async_handle

            hass.async_create_task(
                async_handle(hass, items, kind=kind, own_sids=set(self.entities.keys()))
            )
        except Exception as err:  # noqa: BLE001 - 事件处理失败不能打断读线程
            LOGGER.debug("处理功能绑定失败: %s", err)

    # ------------------------------------------------------------------ 轮询
    async def _async_update_data(self) -> dict[str, dict[str, str]]:
        sids = list(self.entities.keys())
        if not sids:
            return {}
        try:
            values = await self.gateway.async_read_properties(sids)
        except LinkError as err:
            raise UpdateFailed(str(err)) from err
        # 合并最近一次已知值，避免网关偶发漏报导致实体变空
        merged = dict(self.data or {})
        for sid, values in values.items():
            # 网关对部分通道（RCU 调光偶发）会回一个空 status，空值不能覆盖
            # 上一次的已知值，否则实体直接变成 unknown
            if values:
                merged[sid] = {**merged.get(sid, {}), **values}
        return {sid: merged.get(sid, {}) for sid in sids}

    async def async_poll_now(self) -> None:
        await self.async_refresh()

    # ------------------------------------------------------------------ 控制
    async def async_write(self, sid: str, status: list[dict[str, str]]) -> bool:
        """下发属性并立即回读该功能，保证 UI 状态跟手。"""
        ok = await self.gateway.async_set_property(sid, status)
        fresh: dict[str, str] = {}
        try:
            fresh = (await self.gateway.async_read_properties([sid])).get(sid) or {}
        except LinkError:
            pass
        patch = dict(fresh)
        if ok:
            # 有些通道（实测 RCU 调光）property/read 永远回空，只能拿写下去的值
            # 先顶上，否则实体一直停在 unknown，用户分不清"到底是开还是关"
            for item in status:
                key = str(item.get("key") or "")
                if key and key not in patch:
                    patch[key] = str(item.get("value"))
        if patch:
            data = dict(self.data or {})
            # 只覆盖带回来的键，别把颜色 / 色温等没回报的键清空
            data[sid] = {**data.get(sid, {}), **patch}
            self.async_set_updated_data(data)
        return ok
