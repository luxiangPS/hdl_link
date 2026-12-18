

from __future__ import annotations

import re
from dataclasses import dataclass

_SEPARATOR = re.compile(r"[,;:/|\s]+")
_HEX = re.compile(r"^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$")


COLOR_KEYS: dict[str, tuple[str, int]] = {
    "light.rgb": ("rgb", 3),
    "light.rgbw": ("rgbw", 4),
    "light.rgbcw": ("rgbcw", 5),
    "light.xy": ("xy", 2),
}


@dataclass(frozen=True, slots=True)
class ChannelFormat:


    scale: int | None = 255
    decimals: int = 0
    separator: str = ","


DEFAULT_RGB_FORMAT = ChannelFormat(scale=255, decimals=0)
DEFAULT_XY_FORMAT = ChannelFormat(scale=None, decimals=4)


def split_channels(raw: object) -> list[float] | None:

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

    peak = max((abs(value) for value in values), default=0.0)
    if peak <= 1.0:
        return None
    if peak <= 255:
        return 255
    if peak <= 1000:
        return 1000
    return 65535


def parse_color(raw: object) -> tuple[list[float], ChannelFormat] | None:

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

    fmt = fmt or DEFAULT_RGB_FORMAT
    if fmt.scale is None:
        return fmt.separator.join(f"{clamp01(value):.{fmt.decimals}f}" for value in unit_values)
    return fmt.separator.join(str(int(round(clamp01(value) * fmt.scale))) for value in unit_values)


def clamp01(value: float) -> float:
    return max(0.0, min(1.0, float(value)))


def rgb_to_xy(red: float, green: float, blue: float) -> tuple[float, float]:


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

    span = max(1, maximum - minimum)
    ratio = clamp01((float(kelvin) - minimum) / span)
    return ratio, 1.0 - ratio
