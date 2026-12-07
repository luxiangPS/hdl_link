"""云端取密钥的纯逻辑单测（不联网）。

运行：docker exec -w /config homeassistant python /tmp/test_cloud.py
"""
import sys

sys.path.insert(0, "/config")

from custom_components.hdl_link import cloud as C

FAIL = []


def check(name, got, want):
    ok = got == want
    print(("  ok   " if ok else "  FAIL ") + name + f" -> {got!r} (期望 {want!r})")
    if not ok:
        FAIL.append(name)


print("[1] 签名")
check("空值被跳过、bool 转小写、key 升序",
      C.sign_params({"b": None, "a": 1, "c": True, "appKey": "HDL-STUDIO-SYSTEM"}),
      C.sign_params({"appKey": "HDL-STUDIO-SYSTEM", "a": 1, "c": True}))
check("固定向量",
      C.sign_params({"appKey": "HDL-STUDIO-SYSTEM", "timestamp": 1700000000}),
      "0d3795d959b4ae9bdca3a23fa9f0df73")
check("空字符串被跳过", C.sign_params({"a": "", "b": 2}) == C.sign_params({"b": 2}), True)
signed = C.signed({"houseId": 123})
check("signed 带上 appKey/timestamp/sign",
      sorted(k for k in signed) == ["appKey", "houseId", "sign", "timestamp"], True)
check("重复签名稳定", C.sign_params(dict(signed)) == C.sign_params(dict(signed)), True)

print("[2] 返回值解析")
check("字符串直给", C.extract_secret("e6d2815fdb485d3c"), "e6d2815fdb485d3c")
check("对象 localSecret", C.extract_secret({"localSecret": "abc123"}), "abc123")
check("对象 secret 兜底", C.extract_secret({"secret": "xyz"}), "xyz")
check("空对象", C.extract_secret({}), "")

print("[3] 住宅列表")
homes = C.house_options([
    {"id": 11, "homeId": 22, "homeName": "珠江新城", "localSecret": "aaa"},
    {"id": 33, "homeId": 44, "name": "番禺"},
])
check("条数", len(homes), 2)
check("名称与密钥", (homes[0]["name"], homes[0]["secret"], homes[0]["id"]), ("珠江新城", "aaa", 11))
check("缺 homeName 时用 name", homes[1]["name"], "番禺")
check("包裹在 list 字段里", len(C.house_options({"list": [{"id": 1, "homeName": "A"}]})), 1)
check("空数据", C.house_options(None), [])

print("[4] 错误码")
try:
    C._payload({"code": 10001, "message": "token expired"})
except C.HdlCloudError as err:
    check("令牌失效算账号问题", err.code, "cloud_auth_failed")
else:
    check("令牌失效算账号问题", "no raise", "cloud_auth_failed")
try:
    C._payload({"code": 10010, "message": "用户不存在"})
except C.HdlCloudError as err:
    check("用户不存在算账号问题", err.code, "cloud_auth_failed")
else:
    check("用户不存在算账号问题", "no raise", "cloud_auth_failed")
try:
    C._payload({"code": 50000, "message": "boom"})
except C.HdlCloudError as err:
    check("其它码算云端错误", err.code, "cloud_error")
else:
    check("其它码算云端错误", "no raise", "cloud_error")
check("code 字符串 0 也算成功", C._payload({"code": "0", "data": "ok"}), "ok")

print("失败：%d" % len(FAIL))
sys.exit(1 if FAIL else 0)