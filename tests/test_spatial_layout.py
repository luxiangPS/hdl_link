"""空间坐标单测：自动排布的落位规则与边界。

只测纯逻辑（auto_layout），不依赖完整 HA 运行时——
在导入前给 homeassistant 打桩，store 部分用空壳替代。
"""
import os
import sys
import types

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "custom_components", "hdl_link"))


def _stub(name, attrs):
    module = types.ModuleType(name)
    for key, value in attrs.items():
        setattr(module, key, value)
    sys.modules[name] = module
    return module


_stub("homeassistant", {})
_stub("homeassistant.core", {"HomeAssistant": object})
_stub("homeassistant.helpers", {})


class _Store:
    def __init__(self, *args, **kwargs):
        pass


_stub("homeassistant.helpers.storage", {"Store": _Store})

import spatial  # noqa: E402

FAILED = []


def check(name, cond, detail=""):
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else " " + str(detail)))
    if not cond:
        FAILED.append(name)


W, D, H = 6.4, 5.2, 2.8

entities = [
    "light.zhu_deng",
    "light.tong_deng_1",
    "light.tong_deng_2",
    "light.deng_dai",
    "climate.kong_diao",
    "cover.chuang_lian",
    "sensor.wen_shi_du",
    "switch.cha_zuo",
    "fan.xin_feng",
]
layout = spatial.auto_layout(entities, W, D, H)

check("全部实体都有坐标", set(layout) == set(entities), set(entities) - set(layout))

check(
    "灯挂天花板",
    all(layout[e]["surface"] == "ceiling" for e in entities if e.startswith("light.")),
    {e: layout[e]["surface"] for e in entities if e.startswith("light.")},
)
check("空调上墙", layout["climate.kong_diao"]["surface"] == "wall")
check("窗帘挂左墙", layout["cover.chuang_lian"]["surface"] == "left")

inside = True
for entity_id, pos in layout.items():
    if not (-W / 2 - 1e-6 <= pos["x"] <= W / 2 + 1e-6):
        inside = False
    if not (-D / 2 - 1e-6 <= pos["z"] <= D / 2 + 1e-6):
        inside = False
    if not (0 <= pos["y"] <= H + 1e-6):
        inside = False
check("坐标不越出房间", inside)

check("天花板设备贴合顶面", abs(layout["light.zhu_deng"]["y"] - (H - 0.06)) < 1e-6)

ceiling_pos = [
    (round(layout[e]["x"], 2), round(layout[e]["z"], 2))
    for e in entities
    if layout[e]["surface"] == "ceiling"
]
check("天花板设备不重叠", len(set(ceiling_pos)) == len(ceiling_pos), ceiling_pos)

again = spatial.auto_layout(list(reversed(entities)), W, D, H)
check("排布结果稳定（与输入顺序无关）", again == layout)

single = spatial.auto_layout(["light.only_one"], W, D, H)
check(
    "单个设备落在面中心",
    abs(single["light.only_one"]["x"]) < 1e-6 and abs(single["light.only_one"]["z"]) < 1e-6,
    single,
)

empty = spatial.auto_layout([], W, D, H)
check("空列表返回空结果", empty == {})

print()
if FAILED:
    print("失败项:", FAILED)
    sys.exit(1)
print("总计失败: 0")