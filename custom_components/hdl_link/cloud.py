

from __future__ import annotations

import hashlib
import json
import logging
import os
import time
from typing import Any

import aiohttp
from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.storage import Store


CRED_FILE = "hdl_link_cloud.json"
ENV_APP_KEY = "HDL_CLOUD_APP_KEY"
ENV_APP_SECRET = "HDL_CLOUD_APP_SECRET"


CENTRE_URL = "https://nearest.hdlcontrol.com"
DEFAULT_REGION_URL = "https://china-gateway.hdlcontrol.com"

REGION_PATH = "/smart-footstone/region/regionByUserAccount"
LOGIN_PATH = "/basis-footstone/mgmt/user/oauth/login"
HOME_LIST_PATH = "/home-wisdom/program/home/list"
APPLY_SECRET_PATH = "/iot-cloud/mgmt/community/houseExtend/applyLocalSecret"

ROOM_LIST_PATH = "/home-wisdom/program/room/list"

HOME_BY_MAC_PATH = "/home-wisdom/program/gateway/bindPlaceHome"

GATEWAY_LIST_PATH = "/home-wisdom/program/gateway/getGatewayList"

DEVICE_LIST_PATH = "/home-wisdom/program/device/list"

ROOM_PAGE_SIZE = 200

TIMEOUT = aiohttp.ClientTimeout(total=25)


STORE_KEY = "hdl_link.cloud"
STORE_VERSION = 1

EXPIRY_SKEW = 60

LOGGER = logging.getLogger(__name__)


class HdlCloudError(Exception):


    def __init__(self, code: str, message: str = "") -> None:
        super().__init__(message or code)
        self.code = code
        self.message = message


def _render(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


_CRED_CACHE: dict[str, tuple[str, str]] = {}


def load_credentials(config_dir: str | None) -> tuple[str, str]:

    app_key = os.environ.get(ENV_APP_KEY, "").strip()
    app_secret = os.environ.get(ENV_APP_SECRET, "").strip()
    if app_key and app_secret:
        return app_key, app_secret
    if not config_dir:
        return "", ""
    cache_key = str(config_dir)
    if cache_key in _CRED_CACHE:
        return _CRED_CACHE[cache_key]
    path = os.path.join(config_dir, CRED_FILE)
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):


        _CRED_CACHE[cache_key] = ("", "")
        return "", ""
    if not isinstance(data, dict):
        _CRED_CACHE[cache_key] = ("", "")
        return "", ""
    creds = (
        str(data.get("app_key") or "").strip(),
        str(data.get("app_secret") or "").strip(),
    )
    _CRED_CACHE[cache_key] = creds
    return creds


async def async_warm_credentials(hass) -> None:

    config_dir = getattr(getattr(hass, "config", None), "config_dir", None)
    if not config_dir or str(config_dir) in _CRED_CACHE:
        return
    await hass.async_add_executor_job(load_credentials, str(config_dir))


def sign_params(params: dict[str, Any], secret: str) -> str:

    parts = []
    for key in sorted(params):
        value = params[key]
        if value is None:
            continue
        text = _render(value)
        if text == "":
            continue
        parts.append(f"{key}={text}")
    return hashlib.md5(("&".join(parts) + secret).encode()).hexdigest()


def signed(params: dict[str, Any], secret: str, app_key: str) -> dict[str, Any]:

    body = dict(params)
    body["appKey"] = app_key
    body["timestamp"] = int(time.time())
    body["sign"] = sign_params(body, secret)
    return body


AUTH_CODES = {10001, 10008, 10010, 401, 403}


def _payload(resp: dict[str, Any]) -> Any:
    code = resp.get("code")
    if code not in (0, "0"):
        raw = str(code)
        if raw.isdigit() and int(raw) in AUTH_CODES:
            raise HdlCloudError("cloud_auth_failed", f"code={code} {resp.get('message') or ''}".strip())
        raise HdlCloudError("cloud_error", f"code={code} {resp.get('message') or ''}".strip())
    return resp.get("data")


def extract_secret(data: Any) -> str:

    if isinstance(data, str):
        return data.strip()
    if isinstance(data, dict):
        for key in ("localSecret", "secret", "key", "data"):
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
    return ""


def house_options(data: Any) -> list[dict[str, Any]]:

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


def room_rows(data: Any) -> list[dict[str, Any]]:

    items = data
    if isinstance(data, dict):
        for key in ("list", "records", "rows"):
            if isinstance(data.get(key), list):
                items = data[key]
                break
    if not isinstance(items, list):
        return []
    return [row for row in items if isinstance(row, dict)]


def _as_int(value: Any) -> int:
    try:
        return int(str(value))
    except (TypeError, ValueError):
        return 0


def normalize_mac(mac: Any) -> str:

    text = str(mac or "").strip().upper()
    for sep in (":", "-", " ", "."):
        text = text.replace(sep, "")
    return text if len(text) >= 6 and all(ch in "0123456789ABCDEF" for ch in text) else ""


def room_refs(rows: list[dict[str, Any]]) -> dict[str, str]:

    refs: dict[str, str] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        uid = str(row.get("uid") or "").strip()
        if not uid:
            continue
        refs[uid] = uid
        for key in ("roomId", "id"):
            value = str(row.get(key) or "").strip()
            if value:
                refs[value] = uid
    return refs


def bindings_from_devices(
    items: list[dict[str, Any]], refs: dict[str, str] | None = None
) -> list[dict[str, Any]]:

    lookup = refs or {}
    out: list[dict[str, Any]] = []
    for item in items:
        sid = str(item.get("sid") or "").strip()
        if not sid:
            continue
        owners = item.get("roomIds") or item.get("uids") or []
        if isinstance(owners, str):
            owners = [owners]
        for owner in owners:
            text = str(owner or "").strip()
            if not text:
                continue
            out.append({"uId": lookup.get(text, text), "functions": [{"sid": sid}]})
    return out


class HdlCloud:


    def __init__(self, hass: HomeAssistant | None = None, *, read_creds: bool = True) -> None:

        self._hass = hass
        self._session = async_get_clientsession(hass) if hass is not None else None
        self._relaxed: aiohttp.ClientSession | None = None
        self._region = DEFAULT_REGION_URL
        self._app_key = ""
        self._app_secret = ""


        if hass is not None and read_creds:
            self._app_key, self._app_secret = load_credentials(hass.config.config_dir)
        self._token = ""
        self._account = ""
        self._expires_at = 0.0


    @property
    def account(self) -> str:
        return self._account

    @property
    def expires_at(self) -> float:
        return self._expires_at

    def is_valid(self) -> bool:

        return bool(self._token) and time.time() < self._expires_at - EXPIRY_SKEW

    def to_state(self) -> dict[str, Any]:
        return {
            "account": self._account,
            "token": self._token,
            "expires_at": self._expires_at,
            "region": self._region,
        }

    @classmethod
    def from_state(cls, hass: HomeAssistant | None, state: dict[str, Any]) -> "HdlCloud":
        client = cls(hass, read_creds=False)
        client._account = str(state.get("account") or "")
        client._token = str(state.get("token") or "")
        client._expires_at = float(state.get("expires_at") or 0)
        client._region = str(state.get("region") or DEFAULT_REGION_URL).rstrip("/")
        return client

    async def _post(self, url: str, body: dict[str, Any], auth: bool = False) -> Any:
        headers = {"Content-Type": "application/json", "language": "zh"}
        if auth and self._token:
            headers["Authorization"] = self._token
        if self._session is None:
            raise HdlCloudError("cloud_unavailable", "缺少 HTTP 会话（未绑定 hass）")
        try:
            payload = await self._send(self._session, url, body, headers)
        except aiohttp.ClientConnectorCertificateError as err:

            LOGGER.warning("HDL 云端证书校验失败，改用不校验证书的连接: %s", err)
            self._session = self._relaxed_session()
            try:
                payload = await self._send(self._session, url, body, headers)
            except HdlCloudError:
                raise
            except (aiohttp.ClientError, TimeoutError, ValueError) as err2:
                raise HdlCloudError("cloud_unavailable", str(err2)) from err2
        except HdlCloudError:
            raise
        except (aiohttp.ClientError, TimeoutError, ValueError) as err:
            raise HdlCloudError("cloud_unavailable", str(err)) from err
        if not isinstance(payload, dict):
            raise HdlCloudError("cloud_unavailable", "响应不是 JSON 对象")
        return _payload(payload)

    @staticmethod
    async def _send(
        session: aiohttp.ClientSession, url: str, body: dict[str, Any], headers: dict[str, str]
    ) -> Any:
        async with session.post(url, json=body, headers=headers, timeout=TIMEOUT) as resp:
            if resp.status in (401, 403):
                raise HdlCloudError("cloud_auth_failed", f"HTTP {resp.status} 令牌无效或已过期")
            if resp.status == 429:
                raise HdlCloudError("cloud_rate_limited", "HTTP 429 请求太频繁")
            if resp.status >= 400:
                raise HdlCloudError("cloud_unavailable", f"HTTP {resp.status}")
            return await resp.json(content_type=None)

    def _relaxed_session(self) -> aiohttp.ClientSession:
        if self._relaxed is None:
            self._relaxed = async_get_clientsession(self._hass, verify_ssl=False)
        return self._relaxed

    def _require_credentials(self) -> None:

        if not self._app_key or not self._app_secret:
            if self._hass is not None:
                self._app_key, self._app_secret = load_credentials(self._hass.config.config_dir)
        if not self._app_key or not self._app_secret:
            raise HdlCloudError(
                "cloud_not_configured",
                f"缺少签名凭据：请在配置目录放置 {CRED_FILE}，或设置 {ENV_APP_KEY} / {ENV_APP_SECRET}",
            )

    def _signed(self, params: dict[str, Any]) -> dict[str, Any]:
        self._require_credentials()
        return signed(params, self._app_secret, self._app_key)

    async def async_prepare(self) -> None:

        if self._app_key and self._app_secret:
            return
        if self._hass is None:
            return
        self._app_key, self._app_secret = await self._hass.async_add_executor_job(
            load_credentials, self._hass.config.config_dir
        )

    async def async_region(self, account: str) -> str:
        await self.async_prepare()
        body = self._signed({"account": account})
        data = await self._post(CENTRE_URL + REGION_PATH, body)
        if isinstance(data, dict) and data.get("regionUrl"):
            self._region = str(data["regionUrl"]).rstrip("/")
        return self._region

    async def async_login(self, account: str, password: str) -> str:
        await self.async_region(account)
        body = self._signed(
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
        self._account = account
        try:
            expires_in = float(data.get("expiresIn") or 0)
        except (TypeError, ValueError):
            expires_in = 0.0

        self._expires_at = time.time() + (expires_in or 1800)
        return self._token

    async def async_houses(self) -> list[dict[str, Any]]:
        data = await self._post(self._region + HOME_LIST_PATH, {"homeType": "ALL"}, auth=True)
        return house_options(data)

    async def async_rooms(self, home_id: Any) -> list[dict[str, Any]]:

        rows: list[dict[str, Any]] = []
        page = 1
        while page <= 20:
            body = self._signed(
                {
                    "homeId": home_id,
                    "pageNo": page,
                    "pageSize": ROOM_PAGE_SIZE,
                    "sort": "id",
                    "order": "ascending",
                }
            )
            data = await self._post(self._region + ROOM_LIST_PATH, body, auth=True)
            page_rows = room_rows(data)
            rows.extend(page_rows)
            total_page = _as_int(data.get("totalPage")) if isinstance(data, dict) else 0
            if not page_rows or page >= max(1, total_page) or len(page_rows) < ROOM_PAGE_SIZE:
                break
            page += 1
        return rows

    async def async_home_by_mac(self, mac: str) -> dict[str, Any]:

        target = normalize_mac(mac)
        if not target:
            raise HdlCloudError("cloud_no_home", "网关没有上报 mac")
        data = await self._post(
            self._region + HOME_BY_MAC_PATH, self._signed({"mac": target}), auth=True
        )
        if not isinstance(data, dict) or not data.get("homeId"):
            raise HdlCloudError("cloud_no_home", "该网关未绑定住宅，或当前账号不是业主")
        return data

    async def async_gateways(self, home_id: Any) -> list[dict[str, Any]]:

        data = await self._post(
            self._region + GATEWAY_LIST_PATH, self._signed({"homeId": home_id}), auth=True
        )
        items = data.get("list") if isinstance(data, dict) else data
        if not isinstance(items, list):
            return []
        return [item for item in items if isinstance(item, dict)]

    async def async_devices(self, home_id: Any, gateway_id: Any = "") -> list[dict[str, Any]]:

        body: dict[str, Any] = {"homeId": home_id, "searchType": "ALL"}
        if gateway_id not in (None, "", 0, "0"):
            body["gatewayId"] = str(gateway_id)
        data = await self._post(self._region + DEVICE_LIST_PATH, self._signed(body), auth=True)
        items = data.get("list") if isinstance(data, dict) else data
        if not isinstance(items, list):
            return []
        return [item for item in items if isinstance(item, dict)]

    async def async_apply_secret(self, house_id: Any) -> str:
        body = self._signed({"houseId": house_id})
        data = await self._post(self._region + APPLY_SECRET_PATH, body, auth=True)
        return extract_secret(data)

    async def async_secret_for_house(self, house: dict[str, Any]) -> str:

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

    async def async_secret_for_home(self, home_id: Any) -> str:

        houses = await self.async_houses()
        if not houses:
            raise HdlCloudError("cloud_no_home", "账号下没有住宅")
        house = pick_house(houses, home_id)
        if house is None:
            raise HdlCloudError("cloud_no_home", f"账号下找不到 homeId={home_id} 的住宅")
        return await self.async_secret_for_house(house)


def pick_house(houses: list[dict[str, Any]], home_id: Any) -> dict[str, Any] | None:

    if home_id not in (None, "", 0, "0"):
        for house in houses:
            if str(house.get("home_id")) == str(home_id) or str(house.get("id")) == str(home_id):
                return house
        return None
    return houses[0] if len(houses) == 1 else None


async def async_load_session(hass: HomeAssistant) -> HdlCloud | None:

    store = Store(hass, STORE_VERSION, STORE_KEY)
    try:
        state = await store.async_load()
    except Exception as err:
        LOGGER.warning("读取 HDL 云端会话失败，按未登录处理: %s", err)
        return None
    LOGGER.debug("已读取云端会话: %s", store.path)
    if not isinstance(state, dict) or not state.get("token"):
        return None
    client = HdlCloud.from_state(hass, state)
    if client.is_valid():
        return client
    LOGGER.info("HDL 云端令牌已过期，需要重新登录")
    await async_clear_session(hass)
    return None


async def async_save_session(hass: HomeAssistant, client: HdlCloud) -> None:

    store = Store(hass, STORE_VERSION, STORE_KEY)
    await store.async_save(client.to_state())


async def async_clear_session(hass: HomeAssistant) -> None:

    store = Store(hass, STORE_VERSION, STORE_KEY)
    await store.async_remove()


async def async_login_and_houses(
    hass: HomeAssistant, account: str, password: str
) -> tuple[HdlCloud, list[dict[str, Any]]]:

    await async_warm_credentials(hass)
    client = HdlCloud(hass)
    await client.async_login(account, password)
    return client, await client.async_houses()
