
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "custom_components", "hdl_link"))

import cover_codec as cc

FAILED = []


def check(name, cond, detail=""):
    print(("  ok   " if cond else "  FAIL ") + name + ("" if cond else " " + str(detail)))
    if not cond:
        FAILED.append(name)


def main():
    print("[1] 开 / 关 / 停")
    check("开(带百分比)", cc.open_command(True) == {"on_off": "on", "percent": "100"},
          cc.open_command(True))
    check("开(仅三态)", cc.open_command(False) == {"on_off": "on"})
    check("关(带百分比)", cc.close_command(True) == {"on_off": "off", "percent": "0"},
          cc.close_command(True))
    check("停", cc.stop_command() == {"on_off": "stop"})

    print("[2] 定位")
    check("定位只发 percent", cc.position_command(35, True) == {"percent": "35"},
          cc.position_command(35, True))
    check("定位越界收敛", cc.position_command(150, True) == {"percent": "100"})
    check("三态帘定位不下发", cc.position_command(35, False) == {})

    print("[3] 状态解析")
    check("percent→位置", cc.position_from({"percent": "42"}) == 42)
    check("position 兼容", cc.position_from({"position": "18.6"}) == 19)
    check("无位置返回 None", cc.position_from({}) is None)
    check("pos 兼容", cc.position_from({"pos": "7"}) == 7)
    check("level 兼容", cc.position_from({"level": "63"}) == 63)
    check("value 兼容", cc.position_from({"value": "12"}) == 12)
    check("百分号也能读", cc.position_from({"percent": "55%"}) == 55)
    check("0–1000 刻度首次换算", cc.position_from({"percent": "520"}, sid="A") == 52,
          cc.position_from({"percent": "520"}, sid="A"))
    check("同 sid 低值沿用刻度", cc.position_from({"percent": "40"}, sid="A") == 4,
          cc.position_from({"percent": "40"}, sid="A"))
    check("另一 sid 不受影响", cc.position_from({"percent": "40"}, sid="B") == 40,
          cc.position_from({"percent": "40"}, sid="B"))
    check("percent 0 视为关闭", cc.closed_from({"percent": "0"}, 0) is True)
    check("percent 60 视为打开", cc.closed_from({"percent": "60"}, 60) is False)
    check("off 视为关闭", cc.closed_from({"on_off": "off"}, None) is True)
    check("on 视为打开", cc.closed_from({"on_off": "on"}, None) is False)
    check("stop 时未知", cc.closed_from({"on_off": "stop"}, None) is None)

    print("[4] 百叶角度")
    check("angle 0 → tilt 0", cc.tilt_from_angle("0") == 0)
    check("angle -90 → tilt 25", cc.tilt_from_angle("-90") == 25, cc.tilt_from_angle("-90"))
    check("angle -360 → tilt 100", cc.tilt_from_angle("-360") == 100)
    check("angle 正号也认", cc.tilt_from_angle("180") == 50, cc.tilt_from_angle("180"))
    check("angle 非法返回 None", cc.tilt_from_angle("abc") is None)
    check("tilt 0 → angle 0", cc.tilt_command(0) == {"angle": "0"})
    check("tilt 50 → angle -180", cc.tilt_command(50) == {"angle": "-180"},
          cc.tilt_command(50))
    check("tilt 100 → angle -360", cc.tilt_command(100) == {"angle": "-360"})
    check("往返一致", cc.tilt_from_angle(cc.tilt_command(75)["angle"]) == 75,
          cc.tilt_from_angle(cc.tilt_command(75)["angle"]))

    print("\n结果：%d 项失败" % len(FAILED))
    return 1 if FAILED else 0


if __name__ == "__main__":
    sys.exit(main())
