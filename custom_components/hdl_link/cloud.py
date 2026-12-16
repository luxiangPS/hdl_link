"""HDL 云端对接：登录拿令牌 → 拉住宅列表 → 取住宅本地密钥。

签名凭据不写进代码：放 HA 配置目录下的 `hdl_link_cloud.json`
（或用环境变量 HDL_CLOUD_APP_KEY / HDL_CLOUD_APP_SECRET），文件不入版本库。
"""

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

#: 签名凭据的来源：配置目录下的这个文件（不入版本库），或两个环境变量
CRED_FILE = "hdl_link_cloud.json"
ENV_APP_KEY = "HDL_CLOUD_APP_KEY"
ENV_APP_SECRET = "HDL_CLOUD_APP_SECRET"

#: 区域查询走中心服务器，登录与后续业务走账号归属区域
CENTRE_URL = "https://nearest.hdlcontrol.com"
DEFAULT_REGION_URL = "https://china-gateway.hdlcontrol.com"

REGION_PATH = "/smart-footstone/region/regionByUserAccount"
LOGIN_PATH = "/basis-footstone/mgmt/user/oauth/login"
HOME_LIST_PATH = "/home-wisdom/program/home/list"
APPLY_SECRET_PATH = "/iot-cloud/mgmt/community/houseExtend/applyLocalSecret"
#: 住宅下的空间表：楼层（FLOOR）与房间（ROOM）同在这张表里，靠 parentId 串
ROOM_LIST_PATH = "/home-wisdom/program/room/list"
#: 网关 mac → 它所属的住宅（当前账号是业主时才有结果）
HOME_BY_MAC_PATH = "/home-wisdom/program/gateway/bindPlaceHome"
#: 住宅下的网关列表
GATEWAY_LIST_PATH = "/home-wisdom/program/gateway/getGatewayList"
#: 住宅下的设备（功能）列表，带所属房间 uid
DEVICE_LIST_PATH = "/home-wisdom/program/device/list"
#: 一次拉满，正常住宅不会超过这个数；真超了按 totalPage 继续翻
ROOM_PAGE_SIZE = 200

TIMEOUT = aiohttp.ClientTimeout(total=25)

#: 令牌落盘位置（config/.storage/hdl_link.cloud），有效期内不再重复登录
STORE_KEY = "hdl_link.cloud"
STORE_VERSION = 1
#: 提前量：临到期 60 秒就当过期，避免刚好卡在边界上
EXPIRY_SKEW = 60

LOGGER = logging.getLogger(__name__)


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


_CRED_CACHE: dict[str, tuple[str, str]] = {}


def load_credentials(config_dir: str | None) -> tuple[str, str]:
    """读签名凭据（appKey / 签名密钥）。先环境变量，再配置目录里的 JSON；读不到返回空。

    结果按配置目录缓存一次：这张文件不会在运行中变，重复读盘没必要，
    也避免在事件循环里反复读文件。
    """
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
        # 文件不存在或坏了也缓存空结果：否则每次签名都会再试一次读盘，
        # 在事件循环里就是一条 blocking call 警告。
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
    """把凭据文件先读到缓存里，别让第一次签名在事件循环里读盘。"""
    config_dir = getattr(getattr(hass, "config", None), "config_dir", None)
    if not config_dir or str(config_dir) in _CRED_CACHE:
        return
    await hass.async_add_executor_job(load_credentials, str(config_dir))


def sign_params(params: dict[str, Any], secret: str) -> str:
    """按云端约定的规则算签名（密钥由调用方提供）。"""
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
    """补上 appKey / timestamp / sign。"""
    body = dict(params)
    body["appKey"] = app_key
    body["timestamp"] = int(time.time())
    body["sign"] = sign_params(body, secret)
    return body


#: 这些业务码当作「账号/令牌不对」，直接提示重新登录
#: 10008 = 用户名或密码错误（登录页填错密码时平台返回的就是它，
#: 不认成账号错误的话，用户只会看到一句「云端返回错误，请稍后重试」）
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


def room_rows(data: Any) -> list[dict[str, Any]]:
    """房间表的响应体 → 原始行数组。"""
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
    """把各种写法的 mac 收敛成平台认的纯大写十六进制。"""
    text = str(mac or "").strip().upper()
    for sep in (":", "-", " ", "."):
        text = text.replace(sep, "")
    return text if len(text) >= 6 and all(ch in "0123456789ABCDEF" for ch in text) else ""


def room_refs(rows: list[dict[str, Any]]) -> dict[str, str]:
    """空间表 → {房间内部 id: 房间 uid}。

    设备的房间引用可能是 uid，也可能是内部 id，统一换回 uid 再和空间对齐。
    """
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
    """平台设备列表 → 与网关一致的「房间绑定关系」形状。

    每台设备带所属房间（roomIds / uids），同一台设备可能属于多个房间，
    这里原样保留，由空间层决定最终归属。房间引用先用 refs 换成房间 uid。
    """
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
    """云端会话：令牌有效期内复用，过期才需要重新登录。"""

    def __init__(self, hass: HomeAssistant | None = None, *, read_creds: bool = True) -> None:
        # hass 允许为空：纯逻辑（令牌/住宅匹配）不需要 HTTP 会话
        self._hass = hass
        self._session = async_get_clientsession(hass) if hass is not None else None
        self._relaxed: aiohttp.ClientSession | None = None
        self._region = DEFAULT_REGION_URL
        self._app_key = ""
        self._app_secret = ""
        # 只读令牌（from_state）时先不碰磁盘：文件读取是阻塞调用，
        # 在事件循环里 open 会被 HA 记一条 blocking call，真正需要签名时再懒加载
        if hass is not None and read_creds:
            self._app_key, self._app_secret = load_credentials(hass.config.config_dir)
        self._token = ""
        self._account = ""
        self._expires_at = 0.0

    # ------------------------------------------------------------ 令牌状态
    @property
    def account(self) -> str:
        return self._account

    @property
    def expires_at(self) -> float:
        return self._expires_at

    def is_valid(self) -> bool:
        """本地还有未过期的令牌就不必再登录。"""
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
            # HDL 云端部分区域用自签证书，严格校验会直接握手失败：退一步不校验证书，仅记一条告警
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
        """签名凭据缺失时给出明确提示，而不是发一个必然被拒的请求。"""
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
        """把签名凭据先读进内存（走 executor），后面签名时就不用在事件循环里读文件。"""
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
        # expiresIn 单位是秒；没给就按 30 分钟算，宁可早一点重登也不要打到 401
        self._expires_at = time.time() + (expires_in or 1800)
        return self._token

    async def async_houses(self) -> list[dict[str, Any]]:
        data = await self._post(self._region + HOME_LIST_PATH, {"homeType": "ALL"}, auth=True)
        return house_options(data)

    async def async_rooms(self, home_id: Any) -> list[dict[str, Any]]:
        """按住宅 id 拉空间表：楼层与房间都在里面，靠 parentId 认层级。"""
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
        """按网关 mac 查它所属的住宅（当前账号必须是该住宅的业主）。"""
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
        """住宅下的网关列表（选网关时用云端结果，比扫局域网更准）。"""
        data = await self._post(
            self._region + GATEWAY_LIST_PATH, self._signed({"homeId": home_id}), auth=True
        )
        items = data.get("list") if isinstance(data, dict) else data
        if not isinstance(items, list):
            return []
        return [item for item in items if isinstance(item, dict)]

    async def async_devices(self, home_id: Any, gateway_id: Any = "") -> list[dict[str, Any]]:
        """住宅下的设备（功能）列表，每项带所属房间的 uid 列表。"""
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

    async def async_secret_for_home(self, home_id: Any) -> str:
        """按网关自己上报的 homeId 在住宅列表里找到对应住宅并取密钥。"""
        houses = await self.async_houses()
        if not houses:
            raise HdlCloudError("cloud_no_home", "账号下没有住宅")
        house = pick_house(houses, home_id)
        if house is None:
            raise HdlCloudError("cloud_no_home", f"账号下找不到 homeId={home_id} 的住宅")
        return await self.async_secret_for_house(house)


def pick_house(houses: list[dict[str, Any]], home_id: Any) -> dict[str, Any] | None:
    """住宅列表里按 homeId 找；没给 homeId 时，只有唯一住宅才敢直接用。"""
    if home_id not in (None, "", 0, "0"):
        for house in houses:
            if str(house.get("home_id")) == str(home_id) or str(house.get("id")) == str(home_id):
                return house
        return None
    return houses[0] if len(houses) == 1 else None


async def async_load_session(hass: HomeAssistant) -> HdlCloud | None:
    """读本地保存的云端会话；没有或已过期都返回 None（需要重新登录）。"""
    store = Store(hass, STORE_VERSION, STORE_KEY)
    try:
        state = await store.async_load()
    except Exception as err:  # noqa: BLE001 - 读不出来就当没登录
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
    """令牌落盘：有效期内再开集成不再要账号密码。"""
    store = Store(hass, STORE_VERSION, STORE_KEY)
    await store.async_save(client.to_state())


async def async_clear_session(hass: HomeAssistant) -> None:
    """令牌失效或账号出错时清掉，避免一直拿坏令牌去请求。"""
    store = Store(hass, STORE_VERSION, STORE_KEY)
    await store.async_remove()


async def async_login_and_houses(
    hass: HomeAssistant, account: str, password: str
) -> tuple[HdlCloud, list[dict[str, Any]]]:
    """登录并返回住宅列表（配置流与选项流共用）。"""
    await async_warm_credentials(hass)
    client = HdlCloud(hass)
    await client.async_login(account, password)
    return client, await client.async_houses()
