"""暖通实体：空调 / 中央空调 / 地暖。

属性定义对齐网关固件 linkSpkAttributes.json：
  - 空调 hvac.ac：on_off、mode(cool|heat|fan|auto|dry|sleep)、fan(high|medium|low|auto)、
    set_temp、room_temp
  - 中央空调 hvac.cac：on_off、mode(cool|heat|fan)、set_temp、room_temp
  - 地暖 hvac.floorHeat：on_off、mode_work(heat|cool|economic)、mode(day|night|away|normal|timer)、
    set_temp(16-32)、room_temp
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.climate import (
    ATTR_FAN_MODE,
    ATTR_HVAC_MODE,
    ATTR_PRESET_MODE,
    ATTR_TARGET_TEMP_HIGH,
    ATTR_TARGET_TEMP_LOW,
    ATTR_TEMPERATURE,
    ClimateEntity,
    ClimateEntityFeature,
    HVACAction,
    HVACMode,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import UnitOfTemperature
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN
from .coordinator import HdlCoordinator
from .entity import HdlEntity
from .hvac_codec import (
    AC_FAN_MODES,
    AC_SPKS,
    CAC_MODES,
    FLOOR_PRESETS,
    FLOOR_PRESET_LABELS,
    FLOOR_SPK,
    HVAC_TO_AC_MODE,
    HVAC_TO_FLOOR_WORK,
    ROOM_TEMP_RANGE,
    action_of,
    floor_preset_raw,
    hvac_mode_of,
    plausible,
    preset_of,
    temp_limit,
)

PARALLEL_UPDATES = 0

_CLIMATE_SPKS = (*AC_SPKS, FLOOR_SPK)

_HVAC_ACTION = {
    "off": HVACAction.OFF,
    "heating": HVACAction.HEATING,
    "cooling": HVACAction.COOLING,
    "idle": HVACAction.IDLE,
    "fan": HVACAction.FAN,
}


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    coordinator: HdlCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities = [
        HdlClimate(coordinator, config)
        for config in coordinator.entities.values()
        if config.get("platform") == "climate" and str(config.get("spk")) in _CLIMATE_SPKS
    ]
    async_add_entities(entities)


class HdlClimate(HdlEntity, ClimateEntity):
    """HDL 空调 / 中央空调 / 地暖。"""

    _attr_has_entity_name = True
    _attr_native_temperature_unit = UnitOfTemperature.CELSIUS
    _attr_target_temperature_step = 1.0

    def __init__(self, coordinator: HdlCoordinator, config: dict[str, Any]) -> None:
        super().__init__(coordinator, config, "climate")
        self._is_floor = self.spk == FLOOR_SPK
        self._is_cac = self.spk == "hvac.cac"
        low, high = temp_limit(self.spk)
        self._attr_min_temp = low
        self._attr_max_temp = high

        features = (
            ClimateEntityFeature.TARGET_TEMPERATURE
            | ClimateEntityFeature.TURN_ON
            | ClimateEntityFeature.TURN_OFF
        )
        # 不声明 TURN_ON/TURN_OFF 时，climate.turn_off 会被判成"实体不支持该动作"
        self._last_on_mode = HVACMode.HEAT if self._is_floor else HVACMode.COOL
        if self._is_floor:
            # 网关的 mode_work 只有 heat / cool / economic，写 economic 设备不回，
            # 所以不暴露「自动」模式，避免点了没反应；时段自动走 preset「自动」
            self._attr_hvac_modes = [HVACMode.OFF, HVACMode.HEAT, HVACMode.COOL]
            self._attr_preset_modes = [
                FLOOR_PRESET_LABELS[raw] for raw in FLOOR_PRESETS
            ]
            features |= ClimateEntityFeature.PRESET_MODE
        elif self._is_cac:
            self._attr_hvac_modes = [
                HVACMode.OFF,
                HVACMode.COOL,
                HVACMode.HEAT,
                HVACMode.FAN_ONLY,
            ]
        else:
            self._attr_hvac_modes = [
                HVACMode.OFF,
                HVACMode.COOL,
                HVACMode.HEAT,
                HVACMode.FAN_ONLY,
                HVACMode.AUTO,
                HVACMode.DRY,
            ]
            self._attr_preset_modes = ["sleep"]
            features |= ClimateEntityFeature.FAN_MODE | ClimateEntityFeature.PRESET_MODE
        self._attr_supported_features = features

    # ------------------------------------------------------------------ 状态
    @property
    def hvac_mode(self) -> HVACMode | None:
        raw = hvac_mode_of(self.spk, self.values)
        if not raw:
            return None
        mode = HVACMode(raw)
        if mode != HVACMode.OFF:
            self._last_on_mode = mode
        return mode

    @property
    def native_current_temperature(self) -> float | None:
        return plausible(self.value("room_temp"), *ROOM_TEMP_RANGE)

    @property
    def native_target_temperature(self) -> float | None:
        return plausible(self.value("set_temp"), self._attr_min_temp, self._attr_max_temp)

    @property
    def hvac_action(self) -> HVACAction | None:
        return _HVAC_ACTION.get(action_of(self.spk, self.values))

    @property
    def fan_mode(self) -> str | None:
        if self._is_floor:
            return None
        raw = str(self.value("fan") or "").strip().lower()
        if self._is_cac:
            return None
        return raw if raw in AC_FAN_MODES else None

    @property
    def fan_modes(self) -> list[str] | None:
        if self._is_floor:
            return None
        if self._is_cac:
            return list(CAC_MODES)
        return list(AC_FAN_MODES)

    @property
    def preset_mode(self) -> str | None:
        return preset_of(self.spk, self.values)

    @property
    def available(self) -> bool:
        # 只要求网关回了这个功能的属性；on_off 缺失（部分固件不回）不算离线
        return super().available and bool(self.values)

    # ------------------------------------------------------------------ 动作
    async def async_turn_off(self) -> None:
        """climate.turn_off：等价于把模式切到 off。"""
        await self.async_set_hvac_mode(HVACMode.OFF)

    async def async_turn_on(self) -> None:
        """climate.turn_on：回到关机前的模式（没记录过就用默认制冷/制热）。"""
        await self.async_set_hvac_mode(self._last_on_mode)

    async def async_set_hvac_mode(self, hvac_mode: HVACMode) -> None:
        if hvac_mode == HVACMode.OFF:
            await self.async_write(on_off="off")
            return
        self._last_on_mode = hvac_mode
        mode = str(hvac_mode)
        if self._is_floor:
            work = HVAC_TO_FLOOR_WORK.get(mode)
            await self.async_write(on_off="on", **({"mode_work": work} if work else {}))
            return
        hdl = HVAC_TO_AC_MODE.get(mode)
        await self.async_write(on_off="on", **({"mode": hdl} if hdl else {}))

    async def async_set_temperature(self, **kwargs: Any) -> None:
        value = kwargs.get(ATTR_TEMPERATURE)
        if value is None:
            # 兼容同时传上下限的旧式调用
            value = kwargs.get(ATTR_TARGET_TEMP_HIGH) or kwargs.get(ATTR_TARGET_TEMP_LOW)
        if value is None:
            return
        await self.async_write(set_temp=f"{float(value):g}")

    async def async_set_fan_mode(self, fan_mode: str) -> None:
        if self._is_cac:
            return
        await self.async_write(on_off="on", fan=str(fan_mode))

    async def async_set_preset_mode(self, preset_mode: str) -> None:
        if self._is_floor:
            raw = floor_preset_raw(preset_mode)
            if not raw:
                raise HomeAssistantError(f"不支持的地暖预设：{preset_mode}")
            await self.async_write(mode=raw)
            return
        if preset_mode == "sleep":
            await self.async_write(on_off="on", mode="sleep")