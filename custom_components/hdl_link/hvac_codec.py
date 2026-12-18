

from __future__ import annotations


AC_SPKS = ("hvac.ac", "hvac.cac")


AC_MODE_TO_HVAC = {
    "cool": "cool",
    "heat": "heat",
    "fan": "fan_only",
    "auto": "auto",
    "dry": "dry",
}
HVAC_TO_AC_MODE = {v: k for k, v in AC_MODE_TO_HVAC.items()}


CAC_MODES = ("cool", "heat", "fan")


AC_FAN_MODES = ("high", "medium", "low", "auto")


AC_TEMP_MIN = 16.0
AC_TEMP_MAX = 30.0


FLOOR_SPK = "hvac.floorHeat"


FLOOR_WORK_TO_HVAC = {"heat": "heat", "cool": "cool", "economic": "heat"}
HVAC_TO_FLOOR_WORK = {"heat": "heat", "cool": "cool", "auto": "economic"}


FLOOR_PRESETS = ("day", "night", "away", "normal", "timer")


FLOOR_PRESET_LABELS = {
    "day": "白天",
    "night": "晚上",
    "away": "离开",
    "normal": "普通",
    "timer": "自动",
}
FLOOR_LABEL_TO_PRESET = {label: raw for raw, label in FLOOR_PRESET_LABELS.items()}

FLOOR_LABEL_ALIASES = {"离家": "away", "定时": "timer"}


def floor_preset_label(raw: str | None) -> str | None:

    key = str(raw or "").strip().lower()
    return FLOOR_PRESET_LABELS.get(key)


def floor_preset_raw(value: str | None) -> str | None:

    text = str(value or "").strip()
    if text.lower() in FLOOR_PRESETS:
        return text.lower()
    return FLOOR_LABEL_TO_PRESET.get(text) or FLOOR_LABEL_ALIASES.get(text)


FLOOR_TEMP_MIN = 16.0
FLOOR_TEMP_MAX = 35.0


FAN_SPEED_SPKS = ("hvac.fan", "hvac.fan.tuya_ef101")
FRESH_AIR_SPKS = ("hvac.airFresh", "hvac.airFresh.jinmao", "hvac.air.tuya_epi345")


FRESH_SPEED_PERCENT = {"low": 33, "medium": 66, "high": 100}
PERCENT_FRESH_SPEED = ((1, 50, "low"), (51, 85, "medium"), (86, 100, "high"))


FAN_SPEED_MAX = {"hvac.fan": 8, "hvac.fan.tuya_ef101": 15}


FRESH_PRESETS = ("auto", "manual", "timer", "smart", "purify", "fresh")


def is_on(raw: str | None) -> bool | None:
    if raw is None:
        return None
    return str(raw).strip().lower() == "on"


def hvac_mode_of(spk: str, values: dict[str, str]) -> str | None:

    raw_on = values.get("on_off")
    if raw_on is not None and str(raw_on).strip().lower() != "on":
        return "off"
    if spk == FLOOR_SPK:
        work = str(values.get("mode_work", "")).strip().lower()
        return FLOOR_WORK_TO_HVAC.get(work)
    raw = str(values.get("mode", "")).strip().lower()
    if raw == "sleep":
        return "auto"
    return AC_MODE_TO_HVAC.get(raw)


def preset_of(spk: str, values: dict[str, str]) -> str | None:
    if spk == FLOOR_SPK:
        return floor_preset_label(values.get("mode"))
    raw = str(values.get("mode", "")).strip().lower()
    return "sleep" if raw == "sleep" else None


def temp_limit(spk: str) -> tuple[float, float]:
    if spk == FLOOR_SPK:
        return FLOOR_TEMP_MIN, FLOOR_TEMP_MAX
    return AC_TEMP_MIN, AC_TEMP_MAX


ROOM_TEMP_RANGE = (1.0, 60.0)


def plausible(raw: str | None, low: float, high: float) -> float | None:

    try:
        value = float(str(raw).strip())
    except (TypeError, ValueError):
        return None
    if value < low or value > high:
        return None
    return value


def action_of(spk: str, values: dict[str, str]) -> str:

    mode = hvac_mode_of(spk, values)
    if mode in (None, "off"):
        return "off"
    if mode == "fan_only":
        return "fan"
    try:
        room = float(str(values.get("room_temp", "")).strip())
        target = float(str(values.get("set_temp", "")).strip())
    except (TypeError, ValueError):
        return "idle"
    if mode == "heat":
        return "heating" if target > room else "idle"
    if mode == "cool":
        return "cooling" if target < room else "idle"
    return "idle"


def fan_percent(spk: str, values: dict[str, str]) -> int | None:

    if spk in FAN_SPEED_SPKS:
        try:
            speed = int(str(values.get("fan_speed_percent", "")).strip())
        except (TypeError, ValueError):
            return None
        top = FAN_SPEED_MAX.get(spk, 8)
        return max(0, min(100, round(speed / top * 100)))
    raw = str(values.get("fan", "")).strip().lower()
    return FRESH_SPEED_PERCENT.get(raw)


def fan_command_from_percent(spk: str, percent: int) -> dict[str, str]:

    percent = max(0, min(100, int(percent)))
    if spk in FAN_SPEED_SPKS:
        top = FAN_SPEED_MAX.get(spk, 8)
        level = max(1, min(top, round(percent / 100 * top)))
        return {"on_off": "on", "fan_speed_percent": str(level)}
    for low, high, name in PERCENT_FRESH_SPEED:
        if low <= percent <= high:
            return {"on_off": "on", "fan": name}
    return {"on_off": "on", "fan": "low"}
