

from __future__ import annotations

import re
from typing import Any

try:
    from .cover_codec import tilt_from_angle
except ImportError:
    from cover_codec import tilt_from_angle

_SEPARATORS = re.compile(r"[,;:/\s]+")


def _channels(raw: Any, count: int) -> list[float] | None:

    text = str(raw or "").strip()
    if not text:
        return None
    parts = [part for part in _SEPARATORS.split(text) if part]
    try:
        values = [float(part) for part in parts]
    except ValueError:
        return None
    peak = max((abs(value) for value in values), default=0.0)
    if peak <= 1.0:
        scale = 1.0
    elif peak <= 255:
        scale = 255.0
    elif peak <= 1000:
        scale = 1000.0
    else:
        scale = 65535.0
    return [max(0.0, min(1.0, value / scale)) for value in values]


def normalize_status(status: Any) -> list[dict[str, str]]:

    out: list[dict[str, str]] = []
    if isinstance(status, list):
        for item in status:
            if isinstance(item, dict) and item.get("key") is not None:
                out.append({"key": str(item["key"]), "value": str(item.get("value"))})
    elif isinstance(status, dict):
        for key, value in status.items():
            out.append({"key": str(key), "value": str(value)})
    return out


EVENT_KINDS = ("scene", "logic")


def is_event_kind(kind: str) -> bool:

    return str(kind) in EVENT_KINDS


def event_values(obj: dict[str, Any]) -> dict[str, str]:

    out: dict[str, str] = {}
    raw = obj.get("status")
    if isinstance(raw, str) and raw:
        out["status"] = raw
    if obj.get("enable") is not None:
        out["enable"] = str(obj.get("enable"))
    return out


def should_fire(trigger: str, values: dict[str, str], status: list[dict[str, str]]) -> bool:

    if trigger in ("on", "off") and values.get("on_off") != trigger:
        return False
    return bool(status)


def service_calls(info: dict[str, Any], status: list[dict[str, Any]]) -> list[dict[str, Any]]:

    entity_id = info.get("entity_id") or ""
    spk = info.get("spk") or ""
    domain = entity_id.split(".")[0] if "." in entity_id else ""
    values = {str(x.get("key")): str(x.get("value")) for x in status if x.get("key")}
    calls: list[dict[str, Any]] = []

    def add(service: str, **data: Any) -> None:
        calls.append({"service": service, "data": {"entity_id": entity_id, **data}})

    if not entity_id:
        return calls

    on_off = values.get("on_off")
    if on_off is not None:
        if spk.startswith("curtain") or domain == "cover":
            if on_off == "stop":
                add("cover.stop_cover")
            elif on_off == "on":
                add("cover.open_cover")
            elif on_off == "off":
                add("cover.close_cover")
        elif domain == "climate":
            add("climate.turn_on" if on_off == "on" else "climate.turn_off")
        elif domain == "lock":

            add("lock.lock" if on_off == "on" else "lock.unlock")
        elif domain == "valve":
            add("valve.open_valve" if on_off == "on" else "valve.close_valve")
        elif domain == "vacuum":
            add("vacuum.start" if on_off == "on" else "vacuum.return_to_base")
        elif on_off == "on":
            add(f"{domain}.turn_on")
        elif on_off == "off":
            add(f"{domain}.turn_off")

    if "brightness" in values and domain == "light":
        try:
            pct = max(0, min(100, int(float(values["brightness"]))))
        except ValueError:
            pct = None
        if pct is not None:
            add("light.turn_on", brightness_pct=pct)

    if "cct" in values and domain == "light":
        try:
            kelvin = int(float(values["cct"]))
        except ValueError:
            kelvin = 0
        if kelvin > 0:
            add("light.turn_on", color_temp_kelvin=kelvin)

    if "rgb" in values and domain == "light":
        parts = [p.strip() for p in values["rgb"].split(",")]
        if len(parts) == 3:
            try:
                r, g, b = (int(p) for p in parts)
                add("light.turn_on", rgb_color=[r, g, b])
            except ValueError:
                pass

    if "rgbw" in values and domain == "light":
        channels = _channels(values["rgbw"], 4)
        if channels:
            add("light.turn_on", rgbw_color=[round(v * 255) for v in channels[:4]])

    if "rgbcw" in values and domain == "light":
        channels = _channels(values["rgbcw"], 5)
        if channels:
            add("light.turn_on", rgbww_color=[round(v * 255) for v in channels[:5]])

    if "xy" in values and domain == "light":
        channels = _channels(values["xy"], 2)
        if channels:
            add("light.turn_on", xy_color=[round(channels[0], 4), round(channels[1], 4)])

    if "percent" in values and domain == "cover":
        try:
            add("cover.set_cover_position", position=int(float(values["percent"])))
        except ValueError:
            pass

    if "set_temp" in values and domain == "climate":
        try:
            add("climate.set_temperature", temperature=float(values["set_temp"]))
        except ValueError:
            pass

    if "mode" in values and domain == "climate":
        mode = values["mode"]
        if mode in ("cool", "heat", "fan", "dry", "auto"):
            add("climate.set_hvac_mode", hvac_mode=mode)

    if "fan" in values and domain == "climate":
        add("climate.set_fan_mode", fan_mode=values["fan"])


    if "fan_speed_percent" in values and domain in ("fan", "climate"):
        try:
            step = int(float(values["fan_speed_percent"]))
        except ValueError:
            step = 0
        if step > 0:
            pct = max(1, min(100, round(step / 8 * 100)))
            if domain == "fan":
                add("fan.turn_on", percentage=pct)
            else:
                add("climate.turn_on")

    if "percentage" in values and domain == "fan":
        try:
            pct = max(0, min(100, int(float(values["percentage"]))))
        except ValueError:
            pct = None
        if pct is not None:
            add("fan.turn_on", percentage=pct)

    if "angle" in values and domain == "cover":
        tilt = tilt_from_angle(values["angle"])
        if tilt is not None:
            add("cover.set_cover_tilt_position", tilt_position=tilt)

    return calls
