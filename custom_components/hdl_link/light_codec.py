"""HDL LINK 灯光属性编解码（纯逻辑，不依赖 Home Assistant，便于单测）。

网关固件 `/hdlFamily/rcuConfig/server/src/config/linkSpkAttributes.json` 给出的灯光属性：

    light.switch   on_off(on|off)
    light.dimming  on_off, brightness(0-100%), fade_time(0-100s)
    light.cct      on_off, brightness(0-100%), cct(2700-6500K), fade_time
    light.rgb      on_off, colorful(on|off), brightness, rgb, colorful_begin/end/time
    light.rgbw     on_off, brightness, rgbw
    light.rgbcw    on_off, brightness, rgbcw
    light.xy       on_off, brightness, xy, delay, fade_time
    light.rgbwaf   on_off, brightness, R/G/B/W/A/F

颜色类属性的值是逗号分隔的数值串（固件里可见 `%d,%d,%d,%d` 格式串）。
不同固件/工程可能用 0-255、0-1000、0-65535 或 0-1 浮点等不同刻度，
因此这里统一「解析到 0-1 归一值 + 记住原始刻度」，写入时按原始刻度回写，
读到什么格式就按什么格式写回去，避免猜错刻度把灯写坏。
"""

from __future__ import annotations

import re
from dataclasses import dataclass

_SEPARATOR = re.compile(r"[,;:/|\s]+")
_HEX = re.compile(r"^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$")

#: 各 spk 的颜色属性名与通道数
COLOR_KEYS: dict[str, tuple[str, int]] = {
    "light.rgb": ("rgb", 3),
    "light.rgbw": ("rgbw", 4),
    "light.rgbcw": ("rgbcw", 5),
    "light.xy": ("xy", 2),
}


@dataclass(frozen=True, slots=True)
class ChannelFormat:
    """一次颜色写入使用的刻度：scale=None 表示 0-1 浮点。"""

    scale: int | None = 255
    decimals: int = 0
    separator: str = ","


DEFAULT_RGB_FORMAT = ChannelFormat(scale=255, decimals=0)
DEFAULT_XY_FORMAT = ChannelFormat(scale=None, decimals=4)


def split_channels(raw: object) -> list[float] | None:
    """把 ``255,128,0`` / ``255 128 0`` / ``#ff8000`` 拆成数值列表。"""
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    match = _HEX.match(text)
    if match:
        body = match.group(1)
        return [float(int(body[i : i + 2], 16)) for i in range(0, len(body), 2)]
    parts = [part for part in _SEPARATOR.split(text) if part]
    if not parts:
        return None
    out: list[float] = []
    for part in parts:
        try:
            out.append(float(part))
        except ValueError:
            return None
    return out


def infer_scale(values: list[float]) -> int | None:
    """按峰值推断数值刻度；返回 None 表示 0-1 浮点。"""
    peak = max((abs(value) for value in values), default=0.0)
    if peak <= 1.0:
        return None
    if peak <= 255:
        return 255
    if peak <= 1000:
        return 1000
    return 65535


def parse_color(raw: object) -> tuple[list[float], ChannelFormat] | None:
    """解析颜色串，返回（0-1 归一通道值, 原始刻度）。"""
    values = split_channels(raw)
    if not values:
        return None
    scale = infer_scale(values)
    if scale is None:
        return [clamp01(value) for value in values], ChannelFormat(None, _decimals_of(raw))
    return [clamp01(value / scale) for value in values], ChannelFormat(scale, 0)


def _decimals_of(raw: object) -> int:
    text = str(raw or "")
    for token in _SEPARATOR.split(text):
        if "." in token:
            return min(4, len(token.split(".", 1)[1]))
    return 4


def format_color(unit_values: list[float], fmt: ChannelFormat | None = None) -> str:
    """把 0-1 归一通道值按指定刻度格式化成网关要的字符串。"""
    fmt = fmt or DEFAULT_RGB_FORMAT
    if fmt.scale is None:
        return fmt.separator.join(f"{clamp01(value):.{fmt.decimals}f}" for value in unit_values)
    return fmt.separator.join(str(int(round(clamp01(value) * fmt.scale))) for value in unit_values)


def clamp01(value: float) -> float:
    return max(0.0, min(1.0, float(value)))


# --------------------------------------------------------------- 颜色空间换算
def rgb_to_xy(red: float, green: float, blue: float) -> tuple[float, float]:
    """sRGB(0-1) → CIE xy（D65 白点），与 HA 的 color util 结果一致。"""

    def gamma(value: float) -> float:
        return ((value + 0.055) / 1.055) ** 2.4 if value > 0.04045 else value / 12.92

    r, g, b = gamma(clamp01(red)), gamma(clamp01(green)), gamma(clamp01(blue))
    if r == g == b == 0:
        return 0.0, 0.0
    big_x = r * 0.664511 + g * 0.154324 + b * 0.162028
    big_y = r * 0.283881 + g * 0.668433 + b * 0.047685
    big_z = r * 0.000088 + g * 0.072310 + b * 0.986039
    total = big_x + big_y + big_z
    if total == 0:
        return 0.0, 0.0
    return round(big_x / total, 4), round(big_y / total, 4)


def xy_to_rgb(x: float, y: float) -> tuple[float, float, float]:
    """CIE xy → sRGB(0-1)，超出色域的分量会被裁剪。"""
    if y == 0:
        return 0.0, 0.0, 0.0
    big_x = x / y
    big_z = (1 - x - y) / y
    r = big_x * 1.656492 - 0.354851 - big_z * 0.255038
    g = -big_x * 0.707196 + 1.655397 + big_z * 0.036152
    b = big_x * 0.051713 - 0.121364 + big_z * 1.011530

    def invert(value: float) -> float:
        value = max(0.0, value)
        return 12.92 * value if value <= 0.0031308 else 1.055 * value ** (1 / 2.4) - 0.055

    r, g, b = invert(r), invert(g), invert(b)
    peak = max(r, g, b, 1.0)
    return clamp01(r / peak), clamp01(g / peak), clamp01(b / peak)


def rgb_to_hs(red: float, green: float, blue: float) -> tuple[float, float]:
    """0-1 RGB → (hue 0-360, saturation 0-100)。"""
    high = max(red, green, blue)
    low = min(red, green, blue)
    delta = high - low
    if delta == 0:
        return 0.0, 0.0
    if high == red:
        hue = 60 * (((green - blue) / delta) % 6)
    elif high == green:
        hue = 60 * ((blue - red) / delta + 2)
    else:
        hue = 60 * ((red - green) / delta + 4)
    saturation = 0.0 if high == 0 else delta / high
    return round(hue, 1), round(saturation * 100, 1)


def hs_to_rgb(hue: float, saturation: float) -> tuple[float, float, float]:
    """(hue 0-360, saturation 0-100) → 0-1 RGB。"""
    hue = float(hue) % 360
    sat = clamp01(float(saturation) / 100)
    chroma = sat
    second = chroma * (1 - abs((hue / 60) % 2 - 1))
    if hue < 60:
        rgb = (chroma, second, 0.0)
    elif hue < 120:
        rgb = (second, chroma, 0.0)
    elif hue < 180:
        rgb = (0.0, chroma, second)
    elif hue < 240:
        rgb = (0.0, second, chroma)
    elif hue < 300:
        rgb = (second, 0.0, chroma)
    else:
        rgb = (chroma, 0.0, second)
    return rgb


def kelvin_to_white_mix(kelvin: float, minimum: int = 2700, maximum: int = 6500) -> tuple[float, float]:
    """色温 → (冷白, 暖白) 占比，两端分别占满。"""
    span = max(1, maximum - minimum)
    ratio = clamp01((float(kelvin) - minimum) / span)
    return ratio, 1.0 - ratio
