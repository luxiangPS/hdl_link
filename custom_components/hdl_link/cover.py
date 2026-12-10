"""窗帘实体：开合帘 / 卷帘 / 百叶帘 / 开关停帘。

属性定义对齐网关固件 linkSpkAttributes.json：
  - 全部帘 on_off ∈ {on, off, stop}（on=开到底，off=关到底，stop=停）
  - 位置帘 percent 0-100（100=全开）
  - 百叶帘 angle 0 ~ -360（叶片翻转角度）
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.cover import (
    ATTR_POSITION,
    ATTR_TILT_POSITION,
    CoverDeviceClass,
    CoverEntity,
    CoverEntityFeature,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.restore_state import RestoreEntity

from .const import COVER_POSITION_SPKS, COVER_TILT_SPKS, DOMAIN
from .coordinator import HdlCoordinator
from .cover_codec import (
    closed_from,
    close_command,
    open_command,
    position_command,
    position_from,
    stop_command,
    tilt_command,
    tilt_from_angle,
)
from .entity import HdlEntity

PARALLEL_UPDATES = 0

_NONE_FEATURES = (
    CoverEntityFeature.OPEN | CoverEntityFeature.CLOSE | CoverEntityFeature.STOP
)
_TILT_FEATURES = (
    CoverEntityFeature.SET_TILT_POSITION
    | CoverEntityFeature.OPEN_TILT
    | CoverEntityFeature.CLOSE_TILT
)


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    coordinator: HdlCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities = [
        HdlCover(coordinator, config)
        for config in coordinator.entities.values()
        if config.get("platform") == "cover"
    ]
    async_add_entities(entities)


class HdlCover(HdlEntity, CoverEntity, RestoreEntity):
    """HDL 窗帘（开合 / 卷帘 / 百叶 / 开关停）。"""

    _attr_has_entity_name = True
    _attr_device_class = CoverDeviceClass.CURTAIN

    def __init__(self, coordinator: HdlCoordinator, config: dict[str, Any]) -> None:
        super().__init__(coordinator, config, "cover")
        self._attr_name = self.func_name
        self._has_percent = self.spk in COVER_POSITION_SPKS
        self._has_tilt = self.spk in COVER_TILT_SPKS
        # 行程开关式遮阳模块只回 on_off=stop，永远不知道开到底还是关到底，
        # 状态会一直 unknown。这里按最后一次指令记住开/关（可恢复）。
        self._last_closed: bool | None = None
        features = _NONE_FEATURES
        if self._has_percent:
            features |= CoverEntityFeature.SET_POSITION
        if self._has_tilt:
            features |= _TILT_FEATURES
        self._attr_supported_features = features

    async def async_added_to_hass(self) -> None:
        """重启后接着上次的开/关判断，别又变回 unknown。"""
        await super().async_added_to_hass()
        if self._last_closed is not None:
            return
        last = await self.async_get_last_state()
        if last is None:
            return
        if last.state == "open":
            self._last_closed = False
        elif last.state == "closed":
            self._last_closed = True

    # ------------------------------------------------------------------ 状态
    @property
    def current_cover_position(self) -> int | None:
        if not self._has_percent:
            return None
        return position_from(self.values)

    @property
    def is_closed(self) -> bool | None:
        # 设备能报就先信设备；报不出（stop / 没有 on_off）就用最后一次指令的结果
        real = closed_from(self.values, self.current_cover_position)
        return real if real is not None else self._last_closed

    @property
    def current_cover_tilt_position(self) -> int | None:
        if not self._has_tilt:
            return None
        return tilt_from_angle(self.values.get("angle"))

    # ------------------------------------------------------------------ 动作
    async def async_open_cover(self, **kwargs: Any) -> None:
        self._assume(False)
        await self.async_write(**open_command(self._has_percent))

    async def async_close_cover(self, **kwargs: Any) -> None:
        self._assume(True)
        await self.async_write(**close_command(self._has_percent))

    async def async_stop_cover(self, **kwargs: Any) -> None:
        await self.async_write(**stop_command())

    async def async_set_cover_position(self, **kwargs: Any) -> None:
        position = kwargs[ATTR_POSITION]
        self._assume(int(position) == 0)
        command = position_command(position, self._has_percent)
        if command:
            await self.async_write(**command)

    def _assume(self, closed: bool) -> None:
        """记下这次是开还是关，并立刻推一次状态（设备不回读，只能乐观）。"""
        if self._has_percent:
            return
        self._last_closed = closed
        if self.hass is not None:
            self.async_write_ha_state()

    async def async_set_cover_tilt_position(self, **kwargs: Any) -> None:
        await self.async_write(**tilt_command(kwargs[ATTR_TILT_POSITION]))

    async def async_open_cover_tilt(self, **kwargs: Any) -> None:
        await self.async_write(**tilt_command(100))

    async def async_close_cover_tilt(self, **kwargs: Any) -> None:
        await self.async_write(**tilt_command(0))
