"""风机 / 新风实体。

属性定义对齐网关固件 linkSpkAttributes.json：
  - hvac.fan / hvac.fan.tuya_ef101：on_off、fan_speed_percent(1-8 / 1-15)
  - hvac.airFresh：on_off、mode(auto|manual|timer|smart|purify|fresh)、fan(high|medium|low|auto|stop)
  - hvac.airFresh.jinmao / hvac.air.tuya_epi345 同属新风机，模式集合略窄
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.fan import ATTR_PERCENTAGE, FanEntity, FanEntityFeature
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .coordinator import HdlCoordinator
from .entity import HdlEntity
from .hvac_codec import FRESH_AIR_SPKS, FAN_SPEED_SPKS, fan_command_from_percent, fan_percent

PARALLEL_UPDATES = 0

_FAN_SPKS = (*FAN_SPEED_SPKS, *FRESH_AIR_SPKS)

#: 各 spk 支持的 preset（新风模式）
_PRESETS = {
    "hvac.airFresh": ("auto", "manual", "timer", "smart", "purify", "fresh"),
    "hvac.airFresh.jinmao": ("humidification", "fan"),
    "hvac.air.tuya_epi345": ("auto", "sleep", "manual", "strong"),
}


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    coordinator: HdlCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities = [
        HdlFan(coordinator, config)
        for config in coordinator.entities.values()
        if config.get("platform") == "fan" and str(config.get("spk")) in _FAN_SPKS
    ]
    async_add_entities(entities)


class HdlFan(HdlEntity, FanEntity):
    """HDL 风机 / 新风。"""

    _attr_has_entity_name = True
    _attr_speed_count = 3

    def __init__(self, coordinator: HdlCoordinator, config: dict[str, Any]) -> None:
        super().__init__(coordinator, config, "fan")
        features = FanEntityFeature.SET_SPEED | FanEntityFeature.TURN_ON | FanEntityFeature.TURN_OFF
        presets = _PRESETS.get(self.spk)
        if presets:
            self._attr_preset_modes = list(presets)
            features |= FanEntityFeature.PRESET_MODE
        self._attr_supported_features = features

    # ------------------------------------------------------------------ 状态
    @property
    def is_on(self) -> bool | None:
        raw = self.value("on_off")
        if raw is None:
            return None
        return str(raw).strip().lower() == "on"

    @property
    def percentage(self) -> int | None:
        return fan_percent(self.spk, self.values)

    @property
    def preset_mode(self) -> str | None:
        if not self._attr_preset_modes:
            return None
        raw = str(self.value("mode") or "").strip().lower()
        return raw if raw in self._attr_preset_modes else None

    @property
    def available(self) -> bool:
        return super().available and bool(self.values)

    # ------------------------------------------------------------------ 动作
    async def async_turn_on(
        self,
        percentage: int | None = None,
        preset_mode: str | None = None,
        **kwargs: Any,
    ) -> None:
        if preset_mode and self._attr_preset_modes:
            await self.async_write(on_off="on", mode=str(preset_mode))
            return
        if percentage is not None:
            await self.async_set_percentage(percentage)
            return
        await self.async_write(on_off="on")

    async def async_turn_off(self, **kwargs: Any) -> None:
        await self.async_write(on_off="off")

    async def async_set_percentage(self, percentage: int) -> None:
        if percentage <= 0:
            await self.async_write(on_off="off")
            return
        await self.async_write(**fan_command_from_percent(self.spk, percentage))

    async def async_set_preset_mode(self, preset_mode: str) -> None:
        if not self._attr_preset_modes or preset_mode not in self._attr_preset_modes:
            return
        await self.async_write(on_off="on", mode=str(preset_mode))