"""HDL 云端接口：登录拿令牌 → 拉住宅列表 → 取住宅本地密钥（localSecret）。

对齐 HDL Studio 的调用方式：
  POST /smart-footstone/region/regionByUserAccount      账号归属区域
  POST /basis-footstone/mgmt/user/oauth/login           账号密码登录
  POST /home-wisdom/program/home/list                   住宅列表（含 localSecret）
  POST /iot-cloud/mgmt/community/houseExtend/applyLocalSecret  申请/查询住宅密钥

签名规则（与 Studio 一致）：参数按 key 升序、跳过空值拼成 k=v&...，
去掉末尾 & 后追加 SECRET_KEY，取 MD5 小写十六进制。
"""

from __future__ import annotations

import hashlib
import time
from typing import Any

import aiohttp
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession

#: Studio 桌面端使用的应用标识
APP_KEY = "HDL-STUDIO-SYSTEM"
APP_SECRET = "SeJ8Y88vbakcnvHDG1tDUqzLWYstuO"

#: 区域查询走中心服务器，登录与后续业务走账号归属区域
CENTRE_URL = "https://nearest.hdlcontrol.com"
DEFAULT_REGION_URL = "https://china-gateway.hdlcontrol.com"

REGION_PATH = "/smart-footstone/region/regionByUserAccount"
LOGIN_PATH = "/basis-footstone/mgmt/user/oauth/login"
HOME_LIST_PATH = "/home-wisdom/program/home/list"
APPLY_SECRET_PATH = "/iot-cloud/mgmt/community/houseExtend/applyLocalSecret"

TIMEOUT = aiohttp.ClientTimeout(total=25)


class HdlCloudError(Exception):
    """云端调用失败。code 用 str，方便直接作为表单错误键。"""

    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(message or code)
        self.code = code
        self.message = message


def _render(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def sign_params(params: dict[str, Any]) -> str:
    """按 Studio 的 GetLoginSign 规则算签名。"""
    parts = []
    for key in sorted(params):
        value = params[key]
        if value is None:
            continue
        text = _render(value)
        if text == "":
            continue
        parts.append(f"{key}={text}")
    return hashlib.md5(("&".join(parts) + APP_SECRET).encode()).hexdigest()


def signed(params: dict[str, Any], secret: str = APP_SECRET) -> dict[str, Any]:
    """补上 appKey / timestamp / sign（sign 用给定密钥，便于自测）。"""
    body = dict(params)
    body["appKey"] = APP_KEY
    body["timestamp"] = int(time.time())
    parts = []
    for key in sorted(body):
        value = body[key]
        if value is None:
            continue
        text = _render(value)
        if text == "":
            continue
        parts.append(f"{key}={text}")
    body["sign"] = hashlib.md5(("&".join(parts) + secret).encode()).hexdigest()
    return body


#: 这些业务码当作「账号/令牌不对」，直接提示重新登录
AUTH_CODES = {10001, 10010, 401, 403}


def _payload(resp: dict[str, Any]) -> Any:
    code = resp.get("code")
    if code not in (0, "0"):
        raw = str(code)
        if raw.isdigit() and int(raw) in AUTH_CODES:
            raise HdlCloudError("cloud_auth_failed", f"code={code} {resp.get('message') or ''}".strip())
        raise HdlCloudError("cloud_error", f"code={code} {resp.get('message') or ''}".strip())
    return resp.get("data")


def extract_secret(data: Any) -> str:
    """applyLocalSecret 的返回值可能是字符串，也可能是带字段的对象。"""
    if isinstance(data, str):
        return data.strip()
    if isinstance(data, dict):
        for key in ("localSecret", "secret", "key", "data"):
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
    return ""


def house_options(data: Any) -> list[dict[str, Any]]:
    """住宅列表 → [{id, home_id, name, secret}]。"""
    items = data
    if isinstance(data, dict):
        for key in ("list", "records", "rows", "homes"):
            if isinstance(data.get(key), list):
                items = data[key]
                break
    if not isinstance(items, list):
        return []
    result = []
    for item in items:
        if not isinstance(item, dict):
            continue
        house_id = item.get("id") or item.get("homeId")
        home_id = item.get("homeId") or item.get("id")
        name = item.get("homeName") or item.get("name") or f"住宅 {house_id}"
        result.append(
            {
                "id": int(house_id) if str(house_id).isdigit() else house_id,
                "home_id": int(home_id) if str(home_id).isdigit() else home_id,
                "name": str(name),
                "secret": str(item.get("localSecret") or "").strip(),
            }
        )
    return result


class HdlCloud:
    """一次会话内的云端调用（令牌只在内存里）。"""

    def __init__(self, hass: HomeAssistant) -> None:
        self._session = async_get_clientsession(hass)
        self._region = DEFAULT_REGION_URL
        self._token = ""

    async def _post(self, url: str, body: dict[str, Any], auth: bool = False) -> Any:
        headers = {"Content-Type": "application/json", "language": "zh"}
        if auth and self._token:
            headers["Authorization"] = self._token
        try:
            async with self._session.post(url, json=body, headers=headers, timeout=TIMEOUT) as resp:
                if resp.status >= 400:
                    raise HdlCloudError("cloud_unavailable", f"HTTP {resp.status}")
                payload = await resp.json(content_type=None)
        except HdlCloudError:
            raise
        except (aiohttp.ClientError, TimeoutError, ValueError) as err:
            raise HdlCloudError("cloud_unavailable", str(err)) from err
        if not isinstance(payload, dict):
            raise HdlCloudError("cloud_unavailable", "响应不是 JSON 对象")
        return _payload(payload)

    async def async_region(self, account: str) -> str:
        body = signed({"account": account})
        data = await self._post(CENTRE_URL + REGION_PATH, body)
        if isinstance(data, dict) and data.get("regionUrl"):
            self._region = str(data["regionUrl"]).rstrip("/")
        return self._region

    async def async_login(self, account: str, password: str) -> str:
        await self.async_region(account)
        body = signed(
            {
                "account": account,
                "loginPwd": password,
                "grantType": "password",
            }
        )
        data = await self._post(self._region + LOGIN_PATH, body)
        if not isinstance(data, dict) or not data.get("accessToken"):
            raise HdlCloudError("cloud_auth_failed", "未返回令牌")
        prefix = str(data.get("headerPrefix") or "")
        token = str(data["accessToken"])
        self._token = token if token.lower().startswith("bearer ") else f"{prefix}{token}"
        return self._token

    async def async_houses(self) -> list[dict[str, Any]]:
        data = await self._post(self._region + HOME_LIST_PATH, {"homeType": "ALL"}, auth=True)
        return house_options(data)

    async def async_apply_secret(self, house_id: Any) -> str:
        body = signed({"houseId": house_id})
        data = await self._post(self._region + APPLY_SECRET_PATH, body, auth=True)
        return extract_secret(data)

    async def async_secret_for_house(self, house: dict[str, Any]) -> str:
        """住宅列表里带密钥就直接用，没有再单独申请一次。"""
        if house.get("secret"):
            return str(house["secret"])
        for candidate in (house.get("home_id"), house.get("id")):
            if candidate in (None, "", 0):
                continue
            secret = await self.async_apply_secret(candidate)
            if secret:
                return secret
        raise HdlCloudError("cloud_no_secret", "该住宅没有可用密钥")

    async def async_secret_for_account(
        self, account: str, password: str, house_id: Any | None = None
    ) -> tuple[str, list[dict[str, Any]]]:
        """登录 → 住宅列表 → 指定（或唯一的）住宅密钥。"""
        await self.async_login(account, password)
        houses = await self.async_houses()
        if not houses:
            raise HdlCloudError("cloud_no_home", "账号下没有住宅")
        if house_id is not None:
            for house in houses:
                if str(house.get("id")) == str(house_id) or str(house.get("home_id")) == str(house_id):
                    return await self.async_secret_for_house(house), houses
            raise HdlCloudError("cloud_no_home", "找不到该住宅")
        if len(houses) == 1:
            return await self.async_secret_for_house(houses[0]), houses
        raise HdlCloudError("cloud_need_house", "账号下有多个住宅，需要选择")
async def async_login_and_houses(
    hass: HomeAssistant, account: str, password: str
) -> tuple[HdlCloud, list[dict[str, Any]]]:
    """登录并返回住宅列表（配置流与选项流共用）。"""
    client = HdlCloud(hass)
    await client.async_login(account, password)
    return client, await client.async_houses()
