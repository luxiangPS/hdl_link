

from __future__ import annotations

from typing import Any

ON, OFF, STOP = "on", "off", "stop"
ANGLE_SPAN = 360.0


def as_float(raw: Any) -> float | None:

    if raw is None:
        return None
    try:
        return float(str(raw).strip())
    except (TypeError, ValueError):
        return None


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def position_from(values: dict[str, Any], keys: tuple[str, ...] = ("percent", "position")) -> int | None:

    for key in keys:
        raw = as_float(values.get(key))
        if raw is not None:
            return int(round(clamp(raw, 0, 100)))
    return None


def closed_from(values: dict[str, Any], position: int | None) -> bool | None:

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

    angle = as_float(raw)
    if angle is None:
        return None

    span = ANGLE_SPAN
    ratio = abs(angle) / span
    if ratio > 1:

        if abs(angle) <= 100:
            return int(round(abs(angle)))
        ratio = 1.0
    tilt = ratio * 100
    return int(round(clamp(tilt, 0, 100)))


def angle_from_tilt(tilt: int | float) -> str:

    value = clamp(float(tilt), 0, 100) / 100 * ANGLE_SPAN
    return str(-int(round(value)))


def open_command(has_percent: bool) -> dict[str, str]:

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

    pct = int(round(clamp(float(position), 0, 100)))
    if has_percent:
        return {"percent": str(pct)}
    return {}


def tilt_command(tilt: int | float) -> dict[str, str]:
    return {"angle": angle_from_tilt(tilt)}
