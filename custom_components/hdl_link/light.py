"""HDL 照明实体：开关 / 调光 / 色温 / RGB / RGBW / RGBCW / XY。

属性定义取自网关固件 linkSpkAttributes.json：
- 亮度 `brightness` 是 0-100 的百分比整数；
- 色温 `cct` 是 2700-6500 的开尔文整数；
- 颜色 `rgb` / `rgbw` / `rgbcw` / `xy` 是逗号分隔的数值串，刻度随固件而定，
  由 light_codec 解析（读到什么刻度就按什么刻度写回去）。
"""

from __future__ import annotations

from typing import Any

from homeassistant.components.light import (
    ATTR_BRIGHTNESS,
    ATTR_COLOR_TEMP_KELVIN,
    ATTR_HS_COLOR,
    ATTR_RGB_COLOR,
    ATTR_RGBW_COLOR,
    ATTR_RGBWW_COLOR,
    ATTR_TRANSITION,
    ATTR_XY_COLOR,
    ColorMode,
    LightEntity,
    LightEntityFeature,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.restore_state import RestoreEntity

from .const import (
    DOMAIN,
    KEY_BRIGHTNESS,
    KEY_CCT,
    KEY_COLORFUL,
    KEY_CURRENT,
    KEY_FADE_TIME,
    KEY_ON_OFF,
    KEY_RGB,
    KEY_RGBCW,
    KEY_RGBW,
    KEY_XY,
    LIGHT_BRIGHTNESS_SPKS,
    LIGHT_COLOR_MODES,
)
from .coordinator import HdlCoordinator
from .entity import HdlEntity, numeric
from .light_codec import (
    COLOR_KEYS,
    DEFAULT_RGB_FORMAT,
    DEFAULT_XY_FORMAT,
    ChannelFormat,
    clamp01,
    hs_to_rgb,
    kelvin_to_white_mix,
    parse_color,
    format_color,
    rgb_to_hs,
    rgb_to_xy,
    xy_to_rgb,
)

PARALLEL_UPDATES = 0

CCT_MIN_KELVIN = 2700
CCT_MAX_KELVIN = 6500

_MODE_MAP: dict[str, ColorMode] = {
    "onoff": ColorMode.ONOFF,
    "brightness": ColorMode.BRIGHTNESS,
    "color_temp": ColorMode.COLOR_TEMP,
    "rgb": ColorMode.RGB,
    "rgbw": ColorMode.RGBW,
    "rgbww": ColorMode.RGBWW,
    "xy": ColorMode.XY,
}


async def async_setup_entry(
    hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddEntitiesCallback
) -> None:
    coordinator: HdlCoordinator = hass.data[DOMAIN][entry.entry_id]
    entities = [
        HdlLight(coordinator, config)
        for config in coordinator.entities.values()
        if config.get("platform") == "light"
    ]
    async_add_entities(entities)


class HdlLight(HdlEntity, LightEntity, RestoreEntity):
    """HDL 照明：按 spk 暴露对应的色彩模式。"""

    _attr_has_entity_name = True

    def __init__(self, coordinator: HdlCoordinator, config: dict[str, Any]) -> None:
        super().__init__(coordinator, config, "light")
        self._attr_name = self.func_name
        modes = tuple(
            _MODE_MAP[name]
            for name in (LIGHT_COLOR_MODES.get(self.spk) or ("onoff",))
            if name in _MODE_MAP
        )
        self._attr_supported_color_modes = set(modes or (ColorMode.ONOFF,))
        self._mode = (modes or (ColorMode.ONOFF,))[0]
        self._attr_color_mode = self._mode
        self._attr_min_color_temp_kelvin = CCT_MIN_KELVIN
        self._attr_max_color_temp_kelvin = CCT_MAX_KELVIN
        self._dimmable = self.spk in LIGHT_BRIGHTNESS_SPKS
        # 写过一次就记住通道刻度（0-255 / 0-1000 / 0-1），别再靠读值猜
        self._fmt: ChannelFormat | None = None
        # 设备把彩色通道报成 0,0,0（白光模式或关灯时会这样）时，用上次写入的颜色显示
        self._last_color: list[float] | None = None
        # 不声明 TRANSITION 的话 HA 会把 transition 参数丢掉，根本传不到实体里
        features = LightEntityFeature(0)
        if KEY_FADE_TIME in (coordinator.attr_keys.get(self.sid) or set()):
            features |= LightEntityFeature.TRANSITION
        self._attr_supported_features = features

    # ------------------------------------------------------------------ 状态
    async def async_added_to_hass(self) -> None:
        """XY 这类固件不回读颜色，重启后用上次状态把颜色接回来。

        设备要么压根没有颜色回读（light.xy 只报 on_off / brightness），要么在白光
        模式下报 0,0,0，重启后界面与 3D 会退回暖白，看着像"调好的颜色丢了"。
        这里从 HA 的上次状态里恢复最近一次的颜色。
        """
        await super().async_added_to_hass()
        if self._last_color is not None:
            return
        last = await self.async_get_last_state()
        attrs = getattr(last, "attributes", None) or {}
        restore: list[float] | None = None
        if self.spk == "light.xy":
            if attrs.get("xy_color"):
                restore = [round(float(v), 4) for v in attrs["xy_color"]]
        elif self.spk == "light.rgbwaf":
            # 分通道键（R/G/B/W/A/F）本来就能读，不需要兜底
            return
        elif attrs.get("rgbw_color"):
            restore = [round(float(v) / 255, 4) for v in attrs["rgbw_color"]]
        elif attrs.get("rgb_color"):
            restore = [round(float(v) / 255, 4) for v in attrs["rgb_color"]]
        if restore:
            self._last_color = restore
    @property
    def color_mode(self) -> ColorMode | None:
        """同时支持色温和颜色的灯，按「最近一次下发的维度」决定当前模式。

        设备会同时回报 cct 和 rgbw，光看读值分不出用户是在调色温还是调颜色，
        所以这里记住用户最后一次是往哪个方向调的，HA 的前端据此显示对应控件。
        """
        return self._mode
    @property
    def is_on(self) -> bool | None:
        return self.on_state(KEY_ON_OFF)

    @property
    def brightness(self) -> int | None:
        if not self._dimmable:
            return None
        percent = numeric(self.value(KEY_BRIGHTNESS))
        if percent is None:
            # 老固件用 0-1 的 current 表示亮度
            current = numeric(self.value(KEY_CURRENT))
            if current is None:
                return None
            percent = current * 100
        return max(0, min(255, round(percent * 255 / 100)))

    @property
    def color_temp_kelvin(self) -> int | None:
        if ColorMode.COLOR_TEMP not in self._attr_supported_color_modes:
            return None
        kelvin = numeric(self.value(KEY_CCT))
        if kelvin is None or kelvin <= 0:
            return None
        return int(kelvin)

    @property
    def rgb_color(self) -> tuple[int, int, int] | None:
        if self.color_mode is not ColorMode.RGB:
            return None
        unit = self._color_unit()
        if not unit or len(unit) < 3:
            return None
        return tuple(round(value * 255) for value in unit[:3])  # type: ignore[return-value]

    @property
    def rgbw_color(self) -> tuple[int, int, int, int] | None:
        if ColorMode.RGBW not in self._attr_supported_color_modes:
            return None
        if self.color_mode is ColorMode.COLOR_TEMP:
            return None
        unit = self._color_unit()
        if not unit:
            return None
        if len(unit) >= 4:
            rgbw = unit[:4]
        elif len(unit) == 3:
            rgbw = [*unit, 0.0]
        else:
            return None
        return tuple(round(value * 255) for value in rgbw)  # type: ignore[return-value]

    @property
    def rgbww_color(self) -> tuple[int, int, int, int, int] | None:
        if ColorMode.RGBWW not in self._attr_supported_color_modes:
            return None
        if self.color_mode is ColorMode.COLOR_TEMP:
            return None
        unit = self._color_unit()
        if not unit:
            return None
        if len(unit) >= 5:
            values = unit[:5]
        elif len(unit) == 4:
            values = [*unit, 0.0]
        elif len(unit) == 3:
            values = [*unit, 0.0, 0.0]
        else:
            return None
        return tuple(round(value * 255) for value in values)  # type: ignore[return-value]

    @property
    def xy_color(self) -> tuple[float, float] | None:
        if self.color_mode is not ColorMode.XY:
            return None
        unit = self._color_unit()
        if not unit or len(unit) < 2:
            return None
        return unit[0], unit[1]

    @property
    def hs_color(self) -> tuple[float, float] | None:
        rgb = self.rgb_color
        if rgb is None:
            return None
        return rgb_to_hs(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255)

    def _color_unit(self) -> list[float] | None:
        """当前颜色属性的 0-1 归一通道值。

        设备在「白光 / 关灯」状态会把 rgb 报成 ``0,0,0``，全 0 没有信息量，
        这时用最近一次写入的颜色，避免界面显示成纯黑、看着像"没反应"。
        """
        if self.spk == "light.rgbwaf":
            # 这类固件没有 rgbw 复合属性，颜色拆在 R/G/B/W/A/F 六个独立键里
            channels = [numeric(self.value(key)) for key in ("R", "G", "B", "W", "A", "F")]
            if all(value is not None for value in channels):
                unit = [clamp01(float(value) / 255) for value in channels]
                if any(value > 0 for value in unit):
                    return unit
            return self._last_color
        key = COLOR_KEYS.get(self.spk, (None, 0))[0]
        if not key:
            return None
        parsed = parse_color(self.value(key))
        if parsed and any(value > 0 for value in parsed[0]):
            return parsed[0]
        return self._last_color

    def _color_format(self) -> ChannelFormat | None:
        """写入刻度：优先用真实读到的非零值，其次用上次写入记下的刻度。"""
        key = COLOR_KEYS.get(self.spk, (None, 0))[0]
        if not key:
            return None
        parsed = parse_color(self.value(key))
        # 全 0 的值在 0-1 和 0-255 里都合法，拿它推刻度会把 255 写成 1.0，
        # 网关收到后直接忽略（实测 code=0 但颜色不变）——所以只信非零值
        if parsed and any(value > 0 for value in parsed[0]):
            self._fmt = parsed[1]
            return parsed[1]
        if self._fmt is not None:
            return self._fmt
        return DEFAULT_XY_FORMAT if self.spk == "light.xy" else DEFAULT_RGB_FORMAT

    def _has_attr(self, key: str, assumed: tuple[str, ...] = ()) -> bool:
        """网关属性定义里是否有这个键（没有就别发，发错整个 status 会被拒）。

        ``assumed`` 是「属性表没读到时的兜底判断」，用在本类设备必定具备的键上，
        避免网关偶发读不到属性表就直接把功能丢掉。
        """
        keys = self.coordinator.attr_keys.get(self.sid)
        if keys:
            return key in keys
        return self.spk in assumed

    # ------------------------------------------------------------------ 控制
    async def async_turn_on(self, **kwargs: Any) -> None:
        attrs: dict[str, str] = {KEY_ON_OFF: "on"}

        brightness = kwargs.get(ATTR_BRIGHTNESS)
        if self._dimmable and brightness is not None:
            percent = max(0, min(100, round(int(brightness) * 100 / 255)))
            attrs[KEY_BRIGHTNESS] = str(percent)
        elif self._dimmable:
            # 关灯状态下调色，也要把亮度带回去，否则部分固件会停在上次的 0%
            current = self.brightness
            if current:
                attrs[KEY_BRIGHTNESS] = str(max(1, min(100, round(current * 100 / 255))))
            else:
                # 亮度本来就是 0（刚接进来 / 刚关过灯）时只发 on_off 会"开了不亮"
                attrs[KEY_BRIGHTNESS] = "100"

        fade = self._fade_attr(kwargs)
        if fade is not None:
            attrs[KEY_FADE_TIME] = fade

        attrs.update(self._color_attrs(kwargs))
        await self.async_write(**attrs)

    async def async_turn_off(self, **kwargs: Any) -> None:
        attrs: dict[str, str] = {KEY_ON_OFF: "off"}
        fade = self._fade_attr(kwargs)
        if fade is not None:
            attrs[KEY_FADE_TIME] = fade
        await self.async_write(**attrs)

    def _fade_attr(self, kwargs: dict[str, Any]) -> str | None:
        """HA 的 transition（秒）→ 网关 fade_time（0-100 秒）。

        属性表里没有 fade_time 的功能就不发，免得整包被拒。
        """
        transition = kwargs.get(ATTR_TRANSITION)
        if transition is None or not self._has_attr(KEY_FADE_TIME):
            return None
        try:
            seconds = int(round(float(transition)))
        except (TypeError, ValueError):
            return None
        return str(max(0, min(100, seconds)))

    def _color_attrs(self, kwargs: dict[str, Any]) -> dict[str, str]:
        """把 HA 的颜色参数翻译成 HDL 属性。"""
        attrs: dict[str, str] = {}
        fmt = self._color_format()
        modes = self._attr_supported_color_modes

        if ColorMode.COLOR_TEMP in modes and ATTR_COLOR_TEMP_KELVIN in kwargs:
            kelvin = max(CCT_MIN_KELVIN, min(CCT_MAX_KELVIN, int(kwargs[ATTR_COLOR_TEMP_KELVIN])))
            self._mode = ColorMode.COLOR_TEMP
            # rgbw / rgbcw 这类灯有独立的 cct 键，直接写它最准；
            # 只有属性表里没有 cct 的固件才回退到冷暖白混合
            if self._has_attr(KEY_CCT, assumed=("light.cct", "light.rgbw", "light.rgbcw")):
                attrs[KEY_CCT] = str(kelvin)
            elif ColorMode.RGBWW in modes:
                cold, warm = kelvin_to_white_mix(kelvin, CCT_MIN_KELVIN, CCT_MAX_KELVIN)
                channels = [0.0, 0.0, 0.0, cold, warm]
                self._remember(channels, fmt)
                attrs[KEY_RGBCW] = format_color(channels, fmt)
            return attrs

        if ColorMode.RGBWW in modes:
            if ATTR_RGBWW_COLOR in kwargs:
                channels = [value / 255 for value in kwargs[ATTR_RGBWW_COLOR][:5]]
            elif ATTR_RGB_COLOR in kwargs:
                channels = [value / 255 for value in kwargs[ATTR_RGB_COLOR][:3]] + [0.0, 0.0]
            elif ATTR_HS_COLOR in kwargs:
                channels = list(hs_to_rgb(*kwargs[ATTR_HS_COLOR])) + [0.0, 0.0]
            else:
                return attrs
            self._remember(channels, fmt)
            self._mode = ColorMode.RGBWW
            attrs[KEY_RGBCW] = format_color(channels, fmt)
            return attrs

        if self.spk == "light.rgbwaf":
            # 这种固件把颜色拆成 R/G/B/W/A/F 六个整数键，没有 rgbw 复合键
            # （实测发 rgbw 会被拒：code 500001 status内容错误）
            if ATTR_RGBW_COLOR in kwargs:
                channels = [value / 255 for value in kwargs[ATTR_RGBW_COLOR][:4]]
            elif ATTR_RGB_COLOR in kwargs:
                channels = [value / 255 for value in kwargs[ATTR_RGB_COLOR][:3]] + [0.0]
            elif ATTR_HS_COLOR in kwargs:
                channels = list(hs_to_rgb(*kwargs[ATTR_HS_COLOR])) + [0.0]
            else:
                return attrs
            self._remember(channels, None)
            self._mode = ColorMode.RGBW
            for key, value in zip(("R", "G", "B", "W"), channels):
                attrs[key] = str(int(round(clamp01(value) * 255)))
            return attrs

        if ColorMode.RGBW in modes:
            if ATTR_RGBW_COLOR in kwargs:
                channels = [value / 255 for value in kwargs[ATTR_RGBW_COLOR][:4]]
            elif ATTR_RGB_COLOR in kwargs:
                channels = [value / 255 for value in kwargs[ATTR_RGB_COLOR][:3]] + [0.0]
            elif ATTR_HS_COLOR in kwargs:
                channels = list(hs_to_rgb(*kwargs[ATTR_HS_COLOR])) + [0.0]
            else:
                return attrs
            self._remember(channels, fmt)
            self._mode = ColorMode.RGBW
            attrs[KEY_RGBW] = format_color(channels, fmt)
            return attrs

        if ColorMode.XY in modes:
            if ATTR_XY_COLOR in kwargs:
                x, y = kwargs[ATTR_XY_COLOR][0], kwargs[ATTR_XY_COLOR][1]
            elif ATTR_RGB_COLOR in kwargs:
                r, g, b = (value / 255 for value in kwargs[ATTR_RGB_COLOR][:3])
                x, y = rgb_to_xy(r, g, b)
            elif ATTR_HS_COLOR in kwargs:
                x, y = rgb_to_xy(*hs_to_rgb(*kwargs[ATTR_HS_COLOR]))
            else:
                return attrs
            self._remember([x, y], fmt or DEFAULT_XY_FORMAT)
            self._mode = ColorMode.XY
            attrs[KEY_XY] = format_color([x, y], fmt or DEFAULT_XY_FORMAT)
            return attrs

        if ColorMode.RGB in modes:
            if ATTR_RGB_COLOR in kwargs:
                channels = [value / 255 for value in kwargs[ATTR_RGB_COLOR][:3]]
            elif ATTR_HS_COLOR in kwargs:
                channels = list(hs_to_rgb(*kwargs[ATTR_HS_COLOR]))
            else:
                return attrs
            self._remember(channels, fmt)
            self._mode = ColorMode.RGB
            # 只有固件确实定义了 colorful 才发：本工程实测 light.rgb 的属性表里没有
            # 这个键，单独发会被网关整包拒掉（code 500001 status内容错误）
            if self._has_attr(KEY_COLORFUL):
                attrs[KEY_COLORFUL] = "on"
            attrs[KEY_RGB] = format_color(channels, fmt)
            return attrs

        return attrs

    def _remember(self, channels: list[float], fmt: ChannelFormat | None) -> None:
        """记下这次写的颜色与刻度：设备回读不出颜色时界面还能显示对。"""
        self._last_color = list(channels)
        if fmt is not None:
            self._fmt = fmt
