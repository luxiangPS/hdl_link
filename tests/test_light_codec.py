"""灯光属性编解码自测：分隔符 / 刻度 / 颜色空间 / 色温混合（不依赖 HA）。"""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "custom_components", "hdl_link"))
import light_codec as lc  # noqa: E402

FAILED = []


def check(name, ok):
    print(("  ok   " if ok else "  FAIL ") + name)
    if not ok:
        FAILED.append(name)


def close(a, b, tol=0.01):
    return abs(a - b) <= tol


print("[1] 通道拆分")
check("逗号", lc.split_channels("255,128,0") == [255.0, 128.0, 0.0])
check("空格", lc.split_channels("255 128 0") == [255.0, 128.0, 0.0])
check("冒号", lc.split_channels("255:128:0") == [255.0, 128.0, 0.0])
check("混合分隔", lc.split_channels("255, 128;0") == [255.0, 128.0, 0.0])
check("浮点", lc.split_channels("0.31,0.33") == [0.31, 0.33])
check("#RRGGBB", lc.split_channels("#ff8000") == [255.0, 128.0, 0.0])
check("#RRGGBBAA", lc.split_channels("#ff8000ff") == [255.0, 128.0, 0.0, 255.0])
check("空串", lc.split_channels("") is None)
check("非数字", lc.split_channels("abc,1,2") is None)
check("None", lc.split_channels(None) is None)

print("\n[2] 刻度推断")
check("0-1", lc.infer_scale([0.3, 1.0]) is None)
check("0-255", lc.infer_scale([255, 12, 0]) == 255)
check("0-1000", lc.infer_scale([1000, 20]) == 1000)
check("0-65535", lc.infer_scale([65535, 20000]) == 65535)
check("全 0 按 0-1", lc.infer_scale([0, 0, 0]) is None)

print("\n[3] 颜色解析与回写")
parsed = lc.parse_color("255,128,0")
check("解析成功", parsed is not None)
unit, fmt = parsed
check("归一值", [round(v, 3) for v in unit] == [1.0, 0.502, 0.0])
check("刻度=255", fmt.scale == 255)
check("原样回写", lc.format_color(unit, fmt) == "255,128,0")

parsed = lc.parse_color("0.3127,0.3290")
unit2, fmt2 = parsed
check("浮点刻度", fmt2.scale is None)
check("浮点回写保留位数", lc.format_color(unit2, fmt2) == "0.3127,0.3290")

parsed = lc.parse_color("65535,30000")
unit3, fmt3 = parsed
check("65535 刻度", fmt3.scale == 65535)
check("65535 回写", lc.format_color(unit3, fmt3).split(",")[0] in ("65535", "65536"))

check("默认 255 刻度", lc.format_color([1.0, 0.5, 0.0]) == "255,128,0")
check("RGBW 四通道", lc.format_color([1.0, 0.0, 0.0, 0.5]) == "255,0,0,128")
check("RGBCW 五通道", lc.format_color([1.0, 0.0, 0.0, 0.3, 0.7]) == "255,0,0,76,178")

print("\n[4] 颜色空间")
x, y = lc.rgb_to_xy(1.0, 0.0, 0.0)
check("纯红 xy 落在红区", x > 0.6 and y < 0.35)
r, g, b = lc.xy_to_rgb(x, y)
check("红 xy 转回 RGB 以红为主", r > 0.9 and g < 0.2 and b < 0.2)

r, g, b = lc.xy_to_rgb(0.3127, 0.3290)
check("D65 白点转回近似中性色", min(r, g, b) > 0.85)

h, s = lc.rgb_to_hs(1.0, 0.0, 0.0)
check("红色色相 0", close(h, 0, 0.5) and close(s, 100, 0.5))
h, s = lc.rgb_to_hs(0.0, 1.0, 0.0)
check("绿色色相 120", close(h, 120, 0.5))
r, g, b = lc.hs_to_rgb(120, 100)
check("色相 120 转回纯绿", close(r, 0) and close(g, 1) and close(b, 0))
r, g, b = lc.hs_to_rgb(240, 100)
check("色相 240 转回纯蓝", close(r, 0) and close(g, 0) and close(b, 1))
check("灰阶无色相", lc.rgb_to_hs(0.5, 0.5, 0.5) == (0.0, 0.0))

print("\n[5] 色温 → 冷暖白")
cold, warm = lc.kelvin_to_white_mix(2700, 2700, 6500)
check("2700K 全暖白", close(cold, 0) and close(warm, 1))
cold, warm = lc.kelvin_to_white_mix(6500, 2700, 6500)
check("6500K 全冷白", close(cold, 1) and close(warm, 0))
cold, warm = lc.kelvin_to_white_mix(4600, 2700, 6500)
check("中点各半", close(cold, 0.5, 0.02) and close(warm, 0.5, 0.02))
cold, warm = lc.kelvin_to_white_mix(9999, 2700, 6500)
check("超上限被裁剪", close(cold, 1) and close(warm, 0))

print()
if FAILED:
    print(f"失败 {len(FAILED)} 项: {FAILED}")
    sys.exit(1)
print("全部通过")
