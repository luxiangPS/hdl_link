"""窗帘属性换算（纯逻辑，不依赖 HA，便于单测）。

权威属性（源：网关固件 linkSpkAttributes.json）
  - 全部帘：on_off ∈ {on, off, stop}（on=开到底/上升，off=关到底/下降，stop=停）
  - 位置帘：percent 0-100（100=全开）
  - 百叶：  angle 0 ~ -360（叶片翻转角度，负值）
"""

from __future__ import annotations

from typing import Any

ON, OFF, STOP = "on", "off", "stop"
ANGLE_SPAN = 360.0


def as_float(raw: Any) -> float | None:
    """把网关回报的字符串安全转成浮点；非法值返回 None。"""
    if raw is None:
        return None
    try:
        return float(str(raw).strip())
    except (TypeError, ValueError):
        return None


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def position_from(values: dict[str, Any], keys: tuple[str, ...] = ("percent", "position")) -> int | None:
    """状态字典 → HA 位置 0-100。percent 优先，position 兼容旧工程。"""
    for key in keys:
        raw = as_float(values.get(key))
        if raw is not None:
            return int(round(clamp(raw, 0, 100)))
    return None


def closed_from(values: dict[str, Any], position: int | None) -> bool | None:
    """由位置或 on_off 推断是否已关闭；停在半路/stop 时返回 None（未知）。"""
    if position is not None:
        return position == 0
    raw = values.get("on_off")
    if raw is None:
        return None
    text = str(raw).strip().lower()
    if text == OFF:
        return True
    if text == ON:
        return False
    return None


def tilt_from_angle(raw: Any) -> int | None:
    """angle(0~-360) → HA tilt_position(0-100)。"""
    angle = as_float(raw)
    if angle is None:
        return None
    # 兼容正负号相反的固件：统一按绝对值判方向，再按符号折算
    span = ANGLE_SPAN
    ratio = abs(angle) / span
    if ratio > 1:
        # 有些工程直接写 0-100 的百分比
        if abs(angle) <= 100:
            return int(round(abs(angle)))
        ratio = 1.0
    tilt = ratio * 100
    return int(round(clamp(tilt, 0, 100)))


def angle_from_tilt(tilt: int | float) -> str:
    """HA tilt_position(0-100) → angle 字符串（0 ~ -360）。"""
    value = clamp(float(tilt), 0, 100) / 100 * ANGLE_SPAN
    return str(-int(round(value)))


def open_command(has_percent: bool) -> dict[str, str]:
    """开到底：驱动三态 + 位置同时下发，固件按自身支持取用。"""
    cmd = {"on_off": ON}
    if has_percent:
        cmd["percent"] = "100"
    return cmd


def close_command(has_percent: bool) -> dict[str, str]:
    cmd = {"on_off": OFF}
    if has_percent:
        cmd["percent"] = "0"
    return cmd


def stop_command() -> dict[str, str]:
    return {"on_off": STOP}


def position_command(position: int | float, has_percent: bool) -> dict[str, str]:
    """定位：支持百分比的帘只发 percent，避免 on_off 抢动作。"""
    pct = int(round(clamp(float(position), 0, 100)))
    if has_percent:
        return {"percent": str(pct)}
    return {}


def tilt_command(tilt: int | float) -> dict[str, str]:
    return {"angle": angle_from_tilt(tilt)}
