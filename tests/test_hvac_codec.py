"""暖通编解码单测：直接跑 python tests\\test_hvac_codec.py（不依赖 Home Assistant）。"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "custom_components" / "hdl_link"))

import hvac_codec as H  # noqa: E402

FAIL = 0


def check(name, cond, detail=""):
    global FAIL
    if cond:
        print(f"  ok   {name}")
    else:
        FAIL += 1
        print(f"  FAIL {name}  {detail}")


print("[1] 空调模式映射")
check("cool→cool", H.hvac_mode_of("hvac.ac", {"on_off": "on", "mode": "cool"}) == "cool")
check("fan→fan_only", H.hvac_mode_of("hvac.ac", {"on_off": "on", "mode": "fan"}) == "fan_only")
check("sleep→auto", H.hvac_mode_of("hvac.ac", {"on_off": "on", "mode": "sleep"}) == "auto")
check("off 时返回 off", H.hvac_mode_of("hvac.ac", {"on_off": "off", "mode": "cool"}) == "off")
check("sleep 走 preset", H.preset_of("hvac.ac", {"mode": "sleep"}) == "sleep")
check("cool 无 preset", H.preset_of("hvac.ac", {"mode": "cool"}) is None)

print("[2] 中央空调")
check("cac heat", H.hvac_mode_of("hvac.cac", {"on_off": "on", "mode": "heat"}) == "heat")

print("[3] 地暖")
floor = {"on_off": "on", "mode": "night", "mode_work": "heat", "set_temp": "24", "room_temp": "20"}
check("mode_work=heat→heat", H.hvac_mode_of("hvac.floorHeat", floor) == "heat")
check("mode_work=cool→cool", H.hvac_mode_of("hvac.floorHeat", {**floor, "mode_work": "cool"}) == "cool")
check("mode_work=economic→auto",
      H.hvac_mode_of("hvac.floorHeat", {**floor, "mode_work": "economic"}) == "auto")
check("时段模式当 preset", H.preset_of("hvac.floorHeat", floor) == "night")
check("地暖温区 16-32", H.temp_limit("hvac.floorHeat") == (16.0, 32.0))
check("空调温区 16-30", H.temp_limit("hvac.ac") == (16.0, 30.0))

print("[4] 冷暖动作")
check("制热中", H.action_of("hvac.floorHeat", {**floor, "set_temp": "26"}) == "heating")
check("制热达标闲置", H.action_of("hvac.floorHeat", {**floor, "set_temp": "18"}) == "idle")
check("制冷中", H.action_of("hvac.ac", {"on_off": "on", "mode": "cool", "set_temp": "22", "room_temp": "27"}) == "cooling")
check("关机", H.action_of("hvac.ac", {"on_off": "off"}) == "off")
check("送风", H.action_of("hvac.ac", {"on_off": "on", "mode": "fan"}) == "fan")

print("[5] 风机 / 新风风速")
check("风机 8 档 → 100%", H.fan_percent("hvac.fan", {"fan_speed_percent": "8"}) == 100)
check("风机 4/8 → 50%", H.fan_percent("hvac.fan", {"fan_speed_percent": "4"}) == 50)
check("涂鸦 15 档 → 100%", H.fan_percent("hvac.fan.tuya_ef101", {"fan_speed_percent": "15"}) == 100)
check("新风 high → 100%", H.fan_percent("hvac.airFresh", {"fan": "high"}) == 100)
check("新风自动无百分比", H.fan_percent("hvac.airFresh", {"fan": "auto"}) is None)
check("新风 30% → low", H.fan_command_from_percent("hvac.airFresh", 30) == {"on_off": "on", "fan": "low"})
check("新风 90% → high", H.fan_command_from_percent("hvac.airFresh", 90) == {"on_off": "on", "fan": "high"})
check("风机 50% → 4 档", H.fan_command_from_percent("hvac.fan", 50) == {"on_off": "on", "fan_speed_percent": "4"})
check("风机 0% 仍给最低档", H.fan_command_from_percent("hvac.fan", 0)["fan_speed_percent"] == "1")

print("[6] 缺 on_off 的固件回读")
check("无 on_off 按模式回读", H.hvac_mode_of("hvac.ac", {"mode": "cool"}) == "cool")
check("无 on_off 有 on_off=on", H.hvac_mode_of("hvac.ac", {"on_off": "on", "mode": "heat"}) == "heat")
check("空属性不猜模式", H.hvac_mode_of("hvac.ac", {}) is None)
check("动作按模式推断", H.action_of("hvac.ac", {"mode": "cool", "set_temp": "22", "room_temp": "27"}) == "cooling")

print("[7] 温度占位值过滤")
check("0.0 室温视为无效", H.plausible("0.0", *H.ROOM_TEMP_RANGE) is None)
check("26.5 室温有效", H.plausible("26.5", *H.ROOM_TEMP_RANGE) == 26.5)
check("set_temp 0 视为无效", H.plausible("0.0", 16, 30) is None)
check("set_temp 24 有效", H.plausible("24.0", 16, 30) == 24.0)

print("失败：%d" % FAIL)
sys.exit(1 if FAIL else 0)