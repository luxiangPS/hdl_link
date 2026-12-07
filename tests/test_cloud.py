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


SECRET = "dummy-secret-for-tests"
APP_KEY = "dummy-app"

print("[1] 签名")
check("空值被跳过、bool 转小写、key 升序",
      C.sign_params({"b": None, "a": 1, "c": True, "appKey": APP_KEY}, SECRET),
      C.sign_params({"appKey": APP_KEY, "a": 1, "c": True}, SECRET))
check("空字符串被跳过",
      C.sign_params({"a": "", "b": 2}, SECRET) == C.sign_params({"b": 2}, SECRET), True)
check("签名是 32 位十六进制", len(C.sign_params({"a": 1}, SECRET)), 32)
check("密钥不同签名不同",
      C.sign_params({"a": 1}, SECRET) == C.sign_params({"a": 1}, SECRET + "x"), False)
signed = C.signed({"houseId": 123}, SECRET, APP_KEY)
check("signed 带上 appKey/timestamp/sign",
      sorted(k for k in signed) == ["appKey", "houseId", "sign", "timestamp"], True)
check("appKey 来自参数", signed["appKey"], APP_KEY)
check("重复签名稳定", C.sign_params(dict(signed), SECRET) == C.sign_params(dict(signed), SECRET), True)

print("[2] 返回值解析")
check("字符串直给", C.extract_secret("abc123"), "abc123")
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

print("[4] 按 homeId 自动匹配住宅")
raw_homes = C.house_options([
    {"id": 11, "homeId": 900000000000000001, "homeName": "自宅", "localSecret": "aaa"},
    {"id": 33, "homeId": 44, "homeName": "别处", "localSecret": "bbb"},
])
picked = C.pick_house(raw_homes, "900000000000000001")
check("命中 homeId 取到对应住宅", picked and picked["secret"], "aaa")
check("未命中返回 None", C.pick_house(raw_homes, "999"), None)
check("homeId 为空返回 None", C.pick_house(raw_homes, ""), None)
check("数字 homeId 也能匹配", C.pick_house(raw_homes, 44)["secret"], "bbb")
check("唯一住宅时无需 homeId", C.pick_house(raw_homes[:1], "")["secret"], "aaa")

print("[5] 令牌会话")
client = C.HdlCloud()
check("未登录不算有效", client.is_valid(), False)
client._token = "t"
client._prefix = "Bearer"
client._expires_at = C.time.time() + 600
check("有令牌且未过期", client.is_valid(), True)
state = client.to_state()
check("落盘字段", sorted(k for k in state), ["account", "expires_at", "region", "token"])
back = C.HdlCloud.from_state(None, state)
check("回读令牌", (back._token, back._region.startswith("http")), ("t", True))
check("回读后仍有效", back.is_valid(), True)
client._expires_at = C.time.time() + 10
check("不足 60 秒视为过期", client.is_valid(), False)
check("空状态登录不出令牌", C.HdlCloud.from_state(None, {}).is_valid(), False)

print("[6] 凭据加载")
import json as _json
import os as _os
import tempfile

_os.environ.pop(C.ENV_APP_KEY, None)
_os.environ.pop(C.ENV_APP_SECRET, None)
_tmp = tempfile.mkdtemp()
check("没有凭据文件返回空", C.load_credentials(_tmp), ("", ""))
with open(_os.path.join(_tmp, C.CRED_FILE), "w", encoding="utf-8") as _f:
    _f.write(_json.dumps({"app_key": "k1", "app_secret": "s1"}))
check("从文件读到凭据", C.load_credentials(_tmp), ("k1", "s1"))
_os.environ[C.ENV_APP_KEY] = "ek"
_os.environ[C.ENV_APP_SECRET] = "es"
check("环境变量优先", C.load_credentials(_tmp), ("ek", "es"))
_os.environ.pop(C.ENV_APP_KEY, None)
_os.environ.pop(C.ENV_APP_SECRET, None)
try:
    C.HdlCloud()._require_credentials()
except C.HdlCloudError as err:
    check("没凭据时明确报错", err.code, "cloud_not_configured")
else:
    check("没凭据时明确报错", "no raise", "cloud_not_configured")

print("[7] 错误码")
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