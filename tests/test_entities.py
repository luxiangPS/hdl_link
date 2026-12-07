"""实体验证脚本：在 HA 容器内用桩协调器构造 climate / fan 实体，检查属性与写入指令。

运行：docker exec -w /config homeassistant python /tmp/test_entities.py
"""
import asyncio
import sys

sys.path.insert(0, "/config")

from custom_components.hdl_link import climate as cli
from custom_components.hdl_link import fan as fan_mod

FAIL = []


def check(name, got, want):
    ok = got == want
    print(("  ok   " if ok else "  FAIL ") + name + f" -> {got!r} (期望 {want!r})")
    if not ok:
        FAIL.append(name)


class StubCoordinator:
    def __init__(self, data):
        self.data = data
        self.display_names = {}
        self.gw_id = "GW"
        self.last_update_success = True
        self.writes = []

    async def async_write(self, sid, status):
        self.writes.append((sid, {s["key"]: s["value"] for s in status}))


def make(cls, spk, sid, values):
    coord = StubCoordinator({sid: values})
    ent = cls(coord, {"sid": sid, "spk": spk, "oid": sid[:16], "name": ""})
    return ent, coord


def test_ac():
    print("[hvac.ac]")
    ent, coord = make(cli.HdlClimate, "hvac.ac", "010105021773F700000100010000",
                      {"on_off": "on", "mode": "cool", "fan": "high",
                       "set_temp": "24", "room_temp": "27"})
    check("hvac_mode", ent.hvac_mode, "cool")
    check("current_temperature", ent.native_current_temperature, 27.0)
    check("target_temperature", ent.native_target_temperature, 24.0)
    check("hvac_action", ent.hvac_action, "cooling")
    check("fan_mode", ent.fan_mode, "high")
    check("fan_modes", list(ent.fan_modes), ["high", "medium", "low", "auto"])
    check("min/max", (ent._attr_min_temp, ent._attr_max_temp), (16, 30))

    asyncio.run(ent.async_set_hvac_mode("heat"))
    check("set heat", coord.writes[-1][1], {"on_off": "on", "mode": "heat"})
    asyncio.run(ent.async_set_temperature(temperature=25.5))
    check("set temp", coord.writes[-1][1], {"set_temp": "25.5"})
    asyncio.run(ent.async_set_fan_mode("low"))
    check("set fan", coord.writes[-1][1], {"on_off": "on", "fan": "low"})
    asyncio.run(ent.async_set_preset_mode("sleep"))
    check("sleep preset", coord.writes[-1][1], {"on_off": "on", "mode": "sleep"})
    asyncio.run(ent.async_set_hvac_mode("off"))
    check("off", coord.writes[-1][1], {"on_off": "off"})


def test_floor():
    print("[hvac.floorHeat]")
    ent, coord = make(cli.HdlClimate, "hvac.floorHeat", "010105021773F700000200010000",
                      {"on_off": "on", "mode_work": "heat", "mode": "day",
                       "set_temp": "22", "room_temp": "20"})
    check("hvac_mode", ent.hvac_mode, "heat")
    check("preset", ent.preset_mode, "day")
    check("presets", list(ent.preset_modes), ["day", "night", "away", "normal", "timer"])
    check("min/max", (ent._attr_min_temp, ent._attr_max_temp), (16, 32))
    check("action", ent.hvac_action, "heating")
    asyncio.run(ent.async_set_hvac_mode("auto"))
    check("set auto", coord.writes[-1][1], {"on_off": "on", "mode_work": "economic"})
    asyncio.run(ent.async_set_preset_mode("night"))
    check("set night", coord.writes[-1][1], {"mode": "night"})


def test_cac():
    print("[hvac.cac]")
    ent, coord = make(cli.HdlClimate, "hvac.cac", "010105021773F700000300010000",
                      {"on_off": "on", "mode": "fan", "set_temp": "26", "room_temp": "26"})
    check("hvac_mode", ent.hvac_mode, "fan_only")
    check("hvac_modes", [str(m) for m in ent._attr_hvac_modes], ["off", "cool", "heat", "fan_only"])
    check("action", ent.hvac_action, "fan")


def test_fan():
    print("[hvac.fan]")
    ent, coord = make(fan_mod.HdlFan, "hvac.fan", "010105021773F700000400010000",
                      {"on_off": "on", "fan_speed_percent": "4"})
    check("is_on", ent.is_on, True)
    check("percentage", ent.percentage, 50)
    asyncio.run(ent.async_set_percentage(100))
    check("set 100", coord.writes[-1][1], {"on_off": "on", "fan_speed_percent": "8"})
    asyncio.run(ent.async_set_percentage(0))
    check("set 0 -> off", coord.writes[-1][1], {"on_off": "off"})


def test_airfresh():
    print("[hvac.airFresh]")
    ent, coord = make(fan_mod.HdlFan, "hvac.airFresh", "010105021773F700000500010000",
                      {"on_off": "on", "mode": "fresh", "fan": "medium"})
    check("percentage", ent.percentage, 66)
    check("preset", ent.preset_mode, "fresh")
    check("presets", list(ent._attr_preset_modes),
          ["auto", "manual", "timer", "smart", "purify", "fresh"])
    asyncio.run(ent.async_set_percentage(33))
    check("set 33", coord.writes[-1][1], {"on_off": "on", "fan": "low"})
    asyncio.run(ent.async_set_preset_mode("purify"))
    check("set purify", coord.writes[-1][1], {"on_off": "on", "mode": "purify"})


def test_tuya_fan():
    print("[hvac.fan.tuya_ef101]")
    ent, coord = make(fan_mod.HdlFan, "hvac.fan.tuya_ef101", "010105021773F700000600010000",
                      {"on_off": "on", "fan_speed_percent": "15"})
    check("percentage", ent.percentage, 100)
    asyncio.run(ent.async_set_percentage(50))
    check("set 50", coord.writes[-1][1], {"on_off": "on", "fan_speed_percent": "8"})


test_ac()
test_floor()
test_cac()
test_fan()
test_airfresh()
test_tuya_fan()


def test_ac_no_onoff():
    print("[hvac.ac 只回 fan/set_temp]")
    ent, coord = make(cli.HdlClimate, "hvac.ac", "010105021773F700000700010000",
                      {"fan": "auto", "set_temp": "0.0", "room_temp": "0.0", "swing": "stop"})
    check("可用", ent.available, True)
    check("模式不猜成 off", ent.hvac_mode, None)
    check("0.0 室温过滤", ent.native_current_temperature, None)
    check("set_temp 0.0 过滤", ent.native_target_temperature, None)
    check("fan_mode", ent.fan_mode, "auto")


test_ac_no_onoff()
print("失败：%d" % len(FAIL))
sys.exit(1 if FAIL else 0)