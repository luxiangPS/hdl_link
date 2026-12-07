"""传感器实体验证：一个功能点拆多实体 + 二元传感器带照度。

运行：docker exec -w /config homeassistant python /tmp/test_sensors.py
"""
import sys

sys.path.insert(0, "/config")

from custom_components.hdl_link import binary_sensor as bs_mod
from custom_components.hdl_link import sensor as se_mod
from custom_components.hdl_link.const import EXTRA_SENSOR_KEYS, MULTI_SENSOR_KEYS

FAIL = []


def check(name, got, want):
    ok = got == want
    print(("  ok   " if ok else "  FAIL ") + name + f" -> {got!r} (期望 {want!r})")
    if not ok:
        FAIL.append(name)


class StubCoordinator:
    def __init__(self, data, devices=None):
        self.data = data
        self.display_names = {}
        self.devices = devices or {}
        self.gw_id = "GW"
        self.last_update_success = True
        self.entities = {}


SID = "010105021773F700000900010000"

# ---------------- 一体式空气质量
print("[sensor.environment.hailin]")
values = {"temperature": "23.4", "humidity": "48", "co2": "612",
          "pm25": "12", "tvoc": "0.35"}
coord = StubCoordinator({SID: values})
seed = {"sid": SID, "spk": "sensor.environment.hailin", "platform": "sensor", "name": "空气质量"}
ents = [se_mod.HdlSensor(coord, seed, spec) for spec in MULTI_SENSOR_KEYS["sensor.environment.hailin"]]
check("实体数", len(ents), 5)
check("名称", [e.name for e in ents],
      ["空气质量 温度", "空气质量 湿度", "空气质量 CO₂", "空气质量 PM2.5", "空气质量 TVOC"])
check("取值", [e.native_value for e in ents], [23.4, 48.0, 612.0, 12.0, 0.35])
check("单位", [str(e.native_unit_of_measurement) for e in ents],
      ["°C", "%", "ppm", "µg/m³", "µg/m³"])
check("CO2 device_class", str(ents[2].device_class), "carbon_dioxide")
check("unique_id 唯一", len({e.unique_id for e in ents}), 5)

# ---------------- 毫米波人体存在 + 照度
print("[sensor.hdl_mmw_pose]")
mmw_sid = "010105021773F700000A00010000"
coord2 = StubCoordinator({mmw_sid: {"people_status": "true", "lux": "180"}})
cfg = {"sid": mmw_sid, "spk": "sensor.hdl_mmw_pose", "platform": "binary_sensor", "name": "走道"}
bin_ent = bs_mod.HdlBinarySensor(coord2, cfg)
check("有人", bin_ent.is_on, True)
check("device_class", str(bin_ent.device_class), "occupancy")
lux = [se_mod.HdlSensor(coord2, cfg, spec) for spec in EXTRA_SENSOR_KEYS["sensor.hdl_mmw_pose"]]
check("照度实体", (len(lux), lux[0].name, lux[0].native_value), (1, "走道 照度", 180.0))

# ---------------- 人数型 people_status
print("[sensor.megahealth]")
mh_sid = "010105021773F700000B00010000"
coord3 = StubCoordinator({mh_sid: {"people_status": "3"}})
mh = bs_mod.HdlBinarySensor(coord3, {"sid": mh_sid, "spk": "sensor.megahealth",
                                     "platform": "binary_sensor", "name": ""})
check("3 人 → 有人", mh.is_on, True)
coord3.data[mh_sid]["people_status"] = "0"
check("0 人 → 无人", mh.is_on, False)
check("无数据 → 不可用", bs_mod.HdlBinarySensor(StubCoordinator({}), {
    "sid": mh_sid, "spk": "sensor.megahealth", "platform": "binary_sensor"}).is_on, None)

print("失败：%d" % len(FAIL))
sys.exit(1 if FAIL else 0)