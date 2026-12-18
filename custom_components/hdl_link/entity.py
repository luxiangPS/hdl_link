

from __future__ import annotations

from typing import Any

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import ON_VALUES
from .coordinator import HdlCoordinator


class HdlEntity(CoordinatorEntity[HdlCoordinator]):


    _attr_has_entity_name = True

    def __init__(self, coordinator: HdlCoordinator, config: dict[str, Any], key: str) -> None:
        super().__init__(coordinator)
        self.sid: str = str(config["sid"])
        self.spk: str = str(config.get("spk") or "")
        self.oid: str = str(config.get("oid") or "")
        raw_name = str(config.get("name") or "").strip()

        self.func_name = coordinator.display_names.get(self.sid) or ""
        if not self.func_name:
            if raw_name:
                self.func_name = raw_name
            else:

                channel = channel_from_sid(self.sid)
                self.func_name = f"通道 {channel:02d}" if channel is not None else self.sid
        self._attr_unique_id = f"{coordinator.gw_id}-{self.sid}-{key}"
        self._attr_name = self.func_name
        self._last_signature: tuple | None = None

    def _handle_coordinator_update(self) -> None:

        try:


            attrs = self.state_attributes or self.extra_state_attributes or {}
            signature = (
                self.state,
                tuple(sorted((str(k), str(v)) for k, v in attrs.items())),
            )
        except Exception:
            signature = None
        if signature is not None and signature == self._last_signature:
            return
        self._last_signature = signature
        super()._handle_coordinator_update()


    @property
    def device_info(self) -> None:
        return None


    @property
    def values(self) -> dict[str, str]:
        return (self.coordinator.data or {}).get(self.sid) or {}

    @property
    def online(self) -> bool:

        return self.coordinator.online.get(self.sid, True)

    @property
    def available(self) -> bool:

        return bool(super().available) and self.online

    def value(self, *keys: str) -> str | None:
        for key in keys:
            if key in self.values:
                return self.values[key]
        return None

    def on_state(self, *keys: str) -> bool | None:

        raw = self.value(*(keys or ("on_off",)))
        if raw is None:
            return None
        return str(raw).strip().lower() in ON_VALUES


    async def async_write(self, **attrs: str) -> None:
        status = [{"key": k, "value": str(v)} for k, v in attrs.items() if v is not None]
        if not status:
            return
        ok = await self.coordinator.async_write(self.sid, status)

        self.coordinator.online[self.sid] = ok
        if not ok:


            self.async_write_ha_state()
            raise HomeAssistantError(
                f"HDL 网关未执行控制：{self.func_name} 当前不在线（模块或总线离线）"
            )


def channel_from_sid(sid: str) -> int | None:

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
