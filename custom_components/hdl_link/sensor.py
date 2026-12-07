"""数值传感器实体：温度 / 湿度 / 照度 / CO2 / PM2.5 / PM10 / TVOC 及一体式空气质量。

一个 HDL 功能点可以带多个数值属性（例如海林空气质量一体机同时给温度、湿度、CO₂、
PM2.5、TVOC），这里按属性拆成多个 HA 实体，unique_id 后缀区分。
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from .const import DOMAIN, EXTRA_SENSOR_KEYS, MULTI_SENSOR_KEYS, SENSOR_KEYS
from .coordinator import HdlCoordinator
from .entity import HdlEntity, numeric

PARALLEL_UPDATES = 0

# 单位用普通字符串，避免不同 HA 版本常量位置变化导致导入失败
DEVICE_CLASS_MAP = {
    "temperature": SensorDeviceClass.TEMPERATURE,
    "humidity": SensorDeviceClass.HUMIDITY,
    "illuminance": SensorDeviceClass.ILLUMINANCE,
    "carbon_dioxide": SensorDeviceClass.CO2,
}

TYPE_LABEL = {
    "temperature": "温度",
    "humidity": "湿度",
    "illuminance": "照度",
    "carbon_dioxide": "CO2",
}


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    coordinator: HdlCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities: list[HdlSensor] = []
    for config in coordinator.entities.values():
        spk = str(config.get("spk"))
        platform = config.get("platform")
        if platform == "sensor" and spk in SENSOR_KEYS:
            entities.append(HdlSensor(coordinator, config))
            continue
        # 一个功能点拆多个实体的
        for spec in MULTI_SENSOR_KEYS.get(spk, ()) if platform == "sensor" else ():
            entities.append(HdlSensor(coordinator, config, spec))
        if platform == "binary_sensor":
            for spec in EXTRA_SENSOR_KEYS.get(spk, ()):
                entities.append(HdlSensor(coordinator, config, spec))
    async_add_entities(entities)


class HdlSensor(HdlEntity, SensorEntity):
    """HDL 数值传感器。"""

    _attr_has_entity_name = True
    _attr_state_class = SensorStateClass.MEASUREMENT

    def __init__(
        self,
        coordinator: HdlCoordinator,
        config: dict[str, Any],
        spec: tuple[str, str | None, str | None, str] | None = None,
    ) -> None:
        super().__init__(coordinator, config, f"sensor-{spec[0]}" if spec else "sensor")
        spk = str(config.get("spk"))
        if spec:
            key, device_class, unit, label = spec
            self._attr_name = f"{self.func_name} {label}"
        else:
            key, device_class, unit = SENSOR_KEYS[spk]
            label = ""
            raw = str(config.get("name") or "").strip()
            dev_name = str(
                (coordinator.devices.get(self.oid, {}) or {}).get("device_name") or ""
            ).strip()
            if raw and raw != dev_name:
                self._attr_name = f"{self.func_name} {key}" if unit is None else self.func_name
            else:
                self._attr_name = TYPE_LABEL.get(device_class or "", self.func_name)
        self._key = key
        if device_class in DEVICE_CLASS_MAP:
            self._attr_device_class = DEVICE_CLASS_MAP[device_class]
        if unit:
            self._attr_native_unit_of_measurement = unit
        # 湿度与照度用 0 位小数，温度与 CO2 保留精度
        if device_class in ("temperature", "carbon_dioxide"):
            self._attr_suggested_display_precision = 1 if spk == "sensor.temperature" else 0
        else:
            self._attr_suggested_display_precision = 0
        _ = label

    @property
    def native_value(self) -> float | None:
        return numeric(self.value(self._key))

    @property
    def available(self) -> bool:
        return super().available and self.native_value is not None