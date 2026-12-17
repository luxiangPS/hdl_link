"""实体基类：状态取自协调器缓存。

集成**不为功能模块创建 HA 设备**：HA 里只有「功能（实体）」和「场景（按钮）」，
区域、名称、图标都直接作用在功能实体上。
"""

from __future__ import annotations

from typing import Any

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import ON_VALUES
from .coordinator import HdlCoordinator


class HdlEntity(CoordinatorEntity[HdlCoordinator]):
    """所有 HDL 实体的公共部分。"""

    _attr_has_entity_name = True

    def __init__(self, coordinator: HdlCoordinator, config: dict[str, Any], key: str) -> None:
        super().__init__(coordinator)
        self.sid: str = str(config["sid"])
        self.spk: str = str(config.get("spk") or "")
        self.oid: str = str(config.get("oid") or "")
        raw_name = str(config.get("name") or "").strip()
        # 优先用协调器算好的唯一展示名（同一设备内重名会自动补通道号）
        self.func_name = coordinator.display_names.get(self.sid) or ""
        if not self.func_name:
            if raw_name:
                self.func_name = raw_name
            else:
                # 工程里没给功能起名时，用通道号生成可读名称，避免出现 48 位 sid
                channel = channel_from_sid(self.sid)
                self.func_name = f"通道 {channel:02d}" if channel is not None else self.sid
        self._attr_unique_id = f"{coordinator.gw_id}-{self.sid}-{key}"
        self._attr_name = self.func_name
        self._last_signature: tuple | None = None

    def _handle_coordinator_update(self) -> None:
        """状态没变就不写 state。

        协调器每 5 秒轮询一次，网关绝大多数时间回报的是同一份值。如果每次都
        无条件 async_write_ha_state，状态机、recorder 数据库和前端都会白忙：
        44 个实体 × 每 5 秒 ≈ 每天 76 万次无意义写入，挂机几天后 HA 和浏览器
        都会越跑越慢。这里按「状态 + 属性」做一次指纹比对，真变了才推。
        """
        try:
            # 必须带上 state_attributes（灯光的亮度/颜色、空调的温度…）：
            # 只比开/关的话，调色、改亮度时状态仍是 on，指纹不变直接被跳过，
            # 界面就永远停在旧值上，看着像"控制了没反应"
            attrs = self.state_attributes or self.extra_state_attributes or {}
            signature = (
                self.state,
                tuple(sorted((str(k), str(v)) for k, v in attrs.items())),
            )
        except Exception:  # noqa: BLE001 - 取属性出错就按「变了」处理，别卡住更新
            signature = None
        if signature is not None and signature == self._last_signature:
            return
        self._last_signature = signature
        super()._handle_coordinator_update()

    # ------------------------------------------------------------------ 设备
    # 不创建「功能模块」设备：HA 里只保留功能实体与场景按钮，区域直接分配给功能
    @property
    def device_info(self) -> None:
        return None

    # ------------------------------------------------------------------ 状态
    @property
    def values(self) -> dict[str, str]:
        return (self.coordinator.data or {}).get(self.sid) or {}

    @property
    def online(self) -> bool:
        """网关自己报的在线状态；没读到过就按在线处理，别让实体凭空变灰。"""
        return self.coordinator.online.get(self.sid, True)

    @property
    def available(self) -> bool:
        """连接正常但功能点离线（模块或总线掉了）时显示不可用。"""
        return bool(super().available) and self.online

    def value(self, *keys: str) -> str | None:
        for key in keys:
            if key in self.values:
                return self.values[key]
        return None

    def on_state(self, *keys: str) -> bool | None:
        """按 on_off 类键判断开/关（不与实体的 is_on 属性冲突）。"""
        raw = self.value(*(keys or ("on_off",)))
        if raw is None:
            return None
        return str(raw).strip().lower() in ON_VALUES

    # ------------------------------------------------------------------ 写属性
    async def async_write(self, **attrs: str) -> None:
        status = [{"key": k, "value": str(v)} for k, v in attrs.items() if v is not None]
        if not status:
            return
        ok = await self.coordinator.async_write(self.sid, status)
        # 写入结果顺手当成在线状态的判据：失败就是网关这路没执行
        self.coordinator.online[self.sid] = ok
        if not ok:
            # 网关明确回了失败（最常见 505002 该Sid不在线）：
            # 不能装作写成功，否则界面显示"已开"而实物没动。
            self.async_write_ha_state()
            raise HomeAssistantError(
                f"HDL 网关未执行控制：{self.func_name} 当前不在线（模块或总线离线）"
            )


def channel_from_sid(sid: str) -> int | None:
    """从功能 sid 里取出通道号：<oid:16><模块:4><通道:4><后缀:4>。"""
    if len(sid) < 24:
        return None
    try:
        return int(sid[20:24], 16)
    except ValueError:
        return None


def numeric(raw: str | None) -> float | None:
    if raw is None:
        return None
    try:
        return float(raw)
    except (TypeError, ValueError):
        return None
