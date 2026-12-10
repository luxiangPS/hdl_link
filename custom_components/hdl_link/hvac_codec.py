"""HDL LINK 暖通属性编解码（纯逻辑，不依赖 Home Assistant，便于单测）。

网关固件 `/hdlFamily/rcuConfig/server/src/config/linkSpkAttributes.json`：

    hvac.ac          on_off, mode(cool|heat|fan|auto|dry|sleep), fan(high|medium|low|auto|lower|higher),
                     set_temp(0-30), room_temp(R), temperature_type(R)
    hvac.cac         on_off, mode(cool|heat|fan), set_temp(0-30), room_temp(R), cac_valve, fh_valve
    hvac.floorHeat   on_off, mode(day|night|away|normal|timer), mode_work(heat|cool|economic),
                     set_temp(16-32), room_temp(R)
    hvac.fan         on_off, fan_speed_percent(1-8)
    hvac.airFresh    on_off, mode(auto|manual|timer|smart|purify|fresh), fan(high|medium|low|auto|stop)
"""

from __future__ import annotations

# ---------------------------------------------------------------- 空调
AC_SPKS = ("hvac.ac", "hvac.cac")

#: HDL 的 mode → HA hvac_mode；sleep 在 HA 里没有对应模式，走 preset
AC_MODE_TO_HVAC = {
    "cool": "cool",
    "heat": "heat",
    "fan": "fan_only",
    "auto": "auto",
    "dry": "dry",
}
HVAC_TO_AC_MODE = {v: k for k, v in AC_MODE_TO_HVAC.items()}

#: 中央空调只支持 制冷 / 制热 / 送风
CAC_MODES = ("cool", "heat", "fan")

#: 只作为状态回读，不作为可设风速（lower / higher 是相对指令）
AC_FAN_MODES = ("high", "medium", "low", "auto")

#: 空调温度范围（℃）
AC_TEMP_MIN = 16.0
AC_TEMP_MAX = 30.0

# ---------------------------------------------------------------- 地暖
FLOOR_SPK = "hvac.floorHeat"

#: 地暖的工作模式（制冷 / 制热 / 节能）
#: 节能（economic）设备侧等同于制热，归到 heat，避免把不在选项里的 auto 显示出来
FLOOR_WORK_TO_HVAC = {"heat": "heat", "cool": "cool", "economic": "heat"}
HVAC_TO_FLOOR_WORK = {"heat": "heat", "cool": "cool", "auto": "economic"}

#: 地暖的时段模式，直接映射成 HA 的 preset
#: 网关固件只认这几个原始值（mode: day|night|away|normal|timer）
FLOOR_PRESETS = ("day", "night", "away", "normal", "timer")

#: 界面上显示的中文，直接对齐 HDL 调试软件里的叫法（模式：白天/晚上/离开/普通/定时）
FLOOR_PRESET_LABELS = {
    "day": "白天",
    "night": "晚上",
    "away": "离开",
    "normal": "普通",
    "timer": "定时",
}
FLOOR_LABEL_TO_PRESET = {label: raw for raw, label in FLOOR_PRESET_LABELS.items()}
#: 早前版本用过的叫法，继续认，避免旧自动化/脚本失效
FLOOR_LABEL_ALIASES = {"离家": "away", "自动": "timer"}


def floor_preset_label(raw: str | None) -> str | None:
    """网关原始 mode → 界面中文 preset。"""
    key = str(raw or "").strip().lower()
    return FLOOR_PRESET_LABELS.get(key)


def floor_preset_raw(value: str | None) -> str | None:
    """界面 preset（中文或原始英文）→ 网关 mode。"""
    text = str(value or "").strip()
    if text.lower() in FLOOR_PRESETS:
        return text.lower()
    return FLOOR_LABEL_TO_PRESET.get(text) or FLOOR_LABEL_ALIASES.get(text)

#: 地暖温度范围（℃）：对齐设备属性 set_temp min 16 / max 35
FLOOR_TEMP_MIN = 16.0
FLOOR_TEMP_MAX = 35.0

# ---------------------------------------------------------------- 风机 / 新风
FAN_SPEED_SPKS = ("hvac.fan", "hvac.fan.tuya_ef101")
FRESH_AIR_SPKS = ("hvac.airFresh", "hvac.airFresh.jinmao", "hvac.air.tuya_epi345")

#: 新风风速百分比（HA 只有百分比，HDL 是 high/medium/low）
FRESH_SPEED_PERCENT = {"low": 33, "medium": 66, "high": 100}
PERCENT_FRESH_SPEED = ((1, 50, "low"), (51, 85, "medium"), (86, 100, "high"))

#: 风速档位上限（fan_speed_percent 的 max）
FAN_SPEED_MAX = {"hvac.fan": 8, "hvac.fan.tuya_ef101": 15}

#: 新风 / 空气净化器的模式（HA preset）
FRESH_PRESETS = ("auto", "manual", "timer", "smart", "purify", "fresh")


def is_on(raw: str | None) -> bool | None:
    if raw is None:
        return None
    return str(raw).strip().lower() == "on"


def hvac_mode_of(spk: str, values: dict[str, str]) -> str | None:
    """网关属性 → HA hvac_mode（off 单独返回 None 由实体判断）。

    部分固件（如空调只报 fan/set_temp/room_temp）不回 on_off，
    此时按「有状态即在运行」处理，避免实体被误判为 unavailable。
    """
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


#: 室温的合理区间，越界视为设备未真正采样（固件会报 0.0）
ROOM_TEMP_RANGE = (1.0, 60.0)


def plausible(raw: str | None, low: float, high: float) -> float | None:
    """把 0.0 之类的占位值过滤成 None，避免界面上出现 0 ℃。"""
    try:
        value = float(str(raw).strip())
    except (TypeError, ValueError):
        return None
    if value < low or value > high:
        return None
    return value


def action_of(spk: str, values: dict[str, str]) -> str:
    """HA 的 action：heating / cooling / idle / fan。"""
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
    """风机 / 新风 → HA 百分比。"""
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
    """HA 百分比 → 网关风速属性。"""
    percent = max(0, min(100, int(percent)))
    if spk in FAN_SPEED_SPKS:
        top = FAN_SPEED_MAX.get(spk, 8)
        level = max(1, min(top, round(percent / 100 * top)))
        return {"on_off": "on", "fan_speed_percent": str(level)}
    for low, high, name in PERCENT_FRESH_SPEED:
        if low <= percent <= high:
            return {"on_off": "on", "fan": name}
    return {"on_off": "on", "fan": "low"}