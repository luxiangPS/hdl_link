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
    _attr_has_entity_name = True
    _attr_device_class = CoverDeviceClass.CURTAIN

    def __init__(self, coordinator: HdlCoordinator, config: dict[str, Any]) -> None:
        super().__init__(coordinator, config, "cover")
        self._attr_name = self.func_name
        self._has_percent = self.spk in COVER_POSITION_SPKS
        self._has_tilt = self.spk in COVER_TILT_SPKS
        self._last_closed: bool | None = None
        self._last_position: int | None = None

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        last = await self.async_get_last_state()
        if last is None:
            return
        if self._last_closed is None:
            if last.state == "open":
                self._last_closed = False
            elif last.state == "closed":
                self._last_closed = True
        restored = (last.attributes or {}).get("current_position")
        if self._last_position is None and isinstance(restored, (int, float)):
            self._last_position = int(restored)

    def _handle_coordinator_update(self) -> None:
        live = self._live_position
        if live is not None:
            self._last_position = live
            if live == 0:
                self._last_closed = True
            else:
                self._last_closed = False
        super()._handle_coordinator_update()

    @property
    def _live_position(self) -> int | None:
        return position_from(self.values, sid=self.sid)

    @property
    def _writable_percent(self) -> bool:
        return self._has_percent or self._live_position is not None

    @property
    def supported_features(self) -> CoverEntityFeature:
        features = _NONE_FEATURES
        if self._writable_percent:
            features |= CoverEntityFeature.SET_POSITION
        if self._has_tilt:
            features |= _TILT_FEATURES
        return features

    @property
    def current_cover_position(self) -> int | None:
        live = self._live_position
        return live if live is not None else self._last_position

    @property
    def is_closed(self) -> bool | None:
        real = closed_from(self.values, self._live_position)
        return real if real is not None else self._last_closed

    @property
    def current_cover_tilt_position(self) -> int | None:
        if not self._has_tilt:
            return None
        return tilt_from_angle(self.values.get("angle"))

    async def async_open_cover(self, **kwargs: Any) -> None:
        self._assume(False)
        await self.async_write(**open_command(self._writable_percent))

    async def async_close_cover(self, **kwargs: Any) -> None:
        self._assume(True)
        await self.async_write(**close_command(self._writable_percent))

    async def async_stop_cover(self, **kwargs: Any) -> None:
        await self.async_write(**stop_command())

    async def async_set_cover_position(self, **kwargs: Any) -> None:
        position = kwargs[ATTR_POSITION]
        self._assume(int(position) == 0)
        command = position_command(position, self._writable_percent)
        if command:
            await self.async_write(**command)

    def _assume(self, closed: bool) -> None:
        if self._writable_percent:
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
