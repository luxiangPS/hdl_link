"""配置流：广播/网段搜索网关 → 读取网关内功能与场景 → 勾选接入。"""

from __future__ import annotations

import logging
from typing import Any

import voluptuous as vol

from homeassistant.components import persistent_notification
from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.data_entry_flow import SectionConfig, section
from homeassistant.helpers import selector

from .const import (
    CONF_ENTITIES,
    CONF_GW_ID,
    CONF_GW_NAME,
    CONF_GW_NOTE,
    CONF_HOME_ID,
    CONF_HOST,
    CONF_LOCAL_SECRET,
    CONF_POLL_INTERVAL,
    CONF_PORT,
    CONF_SCENES,
    CONF_VAD_DEVICE_NAME,
    CONF_VAD_ENABLED,
    CONF_VAD_ENTITIES,
    CONF_VAD_MAC,
    CONF_VAD_MAC_KEY,
    CONF_VAD_OID,
    CONF_VAD_SECRET,
    DEFAULT_POLL_INTERVAL,
    DEFAULT_PORT,
    DOMAIN,
    MAX_POLL_INTERVAL,
    MIN_POLL_INTERVAL,
    NAME,
    PLATFORM_TITLES,
    SPK_PLATFORM,
    SPK_PREFIX_PLATFORM,
)
from .cloud import (
    HdlCloud,
    HdlCloudError,
    async_clear_session,
    async_load_session,
    async_save_session,
    async_warm_credentials,
    pick_house,
)
from .discovery import LAST_SCAN, async_scan, expand_hosts
from .gateway import FunctionInfo, HdlGateway, GatewayInfo
from .protocol import LinkError

LOGGER = logging.getLogger(__name__)

MANUAL_HOST = "__manual__"

#: 表单里的「返回上一步」开关：HA 表单本身没有返回按钮，用它退回上一屏
BACK_FIELD = "back"
#: 菜单里的「返回上一步」项（菜单项 id 必须同时是 async_step_<id> 方法名）
BACK_STEP = "step_back"

#: 登录页上的"我没有账号，跳过登录"开关：关掉就按普通账号登录，打开则直接去填密钥
AUTH_CLOUD = "auth_cloud"
AUTH_MANUAL = "auth_manual"
AUTH_SKIP = "auth_skip"
AUTH_OPTIONS = (AUTH_CLOUD, AUTH_MANUAL, AUTH_SKIP)

CONF_CLOUD_ACCOUNT = "account"
CONF_CLOUD_PASSWORD = "password"
CONF_SKIP_LOGIN = "skip_login"

#: 云端错误码 → 表单错误键（这几个都会显示成中文提示）
CLOUD_ERRORS = {
    "cloud_auth_failed",
    "cloud_unavailable",
    "cloud_rate_limited",
    "cloud_not_configured",
    "cloud_no_home",
    "cloud_no_secret",
    "cloud_error",
}

# 快捷操作用「菜单」实现：菜单项点击即提交，页面立刻按新勾选刷新，
# 不需要先选下拉再点一次提交（HA 的表单不会因为改下拉而重绘）。
QUICK = "quick"
QUICK_ALL_ENTITIES = "全选功能点"
QUICK_ALL_SCENES = "全选场景"
QUICK_ALL_BOTH = "全选功能点与场景"
QUICK_CLEAR_ENTITIES = "清除已选功能点"
QUICK_CLEAR_SCENES = "清除已选场景"
QUICK_CLEAR_ALL = "全部清除已选"
QUICK_OPTIONS = (
    QUICK_ALL_ENTITIES,
    QUICK_ALL_SCENES,
    QUICK_ALL_BOTH,
    QUICK_CLEAR_ENTITIES,
    QUICK_CLEAR_SCENES,
    QUICK_CLEAR_ALL,
)
# 动作 → (要全选的字段, 要清空的字段)
# 「全选功能」= 只留功能：场景一定跟着清空，避免点了全选功能却发现场景也全勾上；
# 「全选场景」同理。要两边都留就用「全选功能与场景」。
QUICK_PLAN: dict[str, tuple[set[str], set[str]]] = {
    QUICK_ALL_ENTITIES: ({"entities"}, {"scenes"}),
    QUICK_ALL_SCENES: ({"scenes"}, {"entities"}),
    QUICK_ALL_BOTH: ({"entities", "scenes"}, set()),
    QUICK_CLEAR_ENTITIES: (set(), {"entities"}),
    QUICK_CLEAR_SCENES: (set(), {"scenes"}),
    QUICK_CLEAR_ALL: (set(), {"entities", "scenes"}),
}

# 菜单项 → 动作（菜单项 id 必须同时是 async_step_<id> 方法名）
BULK_STEPS: dict[str, str] = {
    "bulk_all_entities": QUICK_ALL_ENTITIES,
    "bulk_all_scenes": QUICK_ALL_SCENES,
    "bulk_all_both": QUICK_ALL_BOTH,
    "bulk_clear_entities": QUICK_CLEAR_ENTITIES,
    "bulk_clear_scenes": QUICK_CLEAR_SCENES,
    "bulk_clear_all": QUICK_CLEAR_ALL,
}
BULK_PICK = "bulk_pick"
MENU_OPTIONS = (*BULK_STEPS, BULK_PICK)

# 首次接入的菜单：只有「一步接入」和「手动挑」两种意图，点一下就到结果
FINISH_ALL = "bulk_finish_both"
FINISH_FUNCS = "bulk_finish_entities"
FINISH_SCENES = "bulk_finish_scenes"
SETUP_MENU = (FINISH_ALL, FINISH_FUNCS, FINISH_SCENES, BULK_PICK, BACK_STEP)

# 功能 / 场景各自放在可折叠分组里，已选数量多的时候默认收起，点开才看全部
SECTION_FUNCS = "功能"
SECTION_SCENES = "场景"
COLLAPSE_AT = 10
FIELD_TITLES = {"entities": "功能", "scenes": "场景"}


def platform_of(spk: str) -> str:
    """SPK → HA 平台。未知类型返回空串（不生成实体）。"""
    if spk in SPK_PLATFORM:
        return SPK_PLATFORM[spk][0]
    for prefix, plat in SPK_PREFIX_PLATFORM.items():
        if spk.startswith(prefix):
            return plat
    return ""


def platform_of_function(func: FunctionInfo) -> str:
    return platform_of(func.spk)


def entity_label(func: FunctionInfo) -> str:
    type_name = SPK_PLATFORM.get(func.spk, (None, func.spk))[1]
    return f"{func.name}（{type_name}）"


async def async_load_gateway(host: str, oid: str = "") -> tuple[GatewayInfo, list[FunctionInfo], list[dict[str, Any]]]:
    """连接网关并读取功能清单与场景列表。"""
    gateway = HdlGateway(host, oid or None, DEFAULT_PORT)
    try:
        info = await gateway.async_connect()
        # homeId 决定云端密钥归属哪个住宅：连上后的报文里带，两种来源都兜一下
        home_id = str(info.raw.get("homeId") or info.home_id or "")
        try:
            detail = await gateway.async_gateway_detail()
        except LinkError:
            detail = {}
        if isinstance(detail, dict) and detail:
            if not home_id:
                home_id = str(detail.get("homeId") or "")
            info.raw = {**info.raw, **detail}
        info.home_id = home_id
        functions = await gateway.async_functions()
        try:
            scenes = await gateway.async_scenes()
        except LinkError:
            scenes = []
    finally:
        await gateway.async_close()
    return info, functions, scenes


async def async_load_device_oids(host: str, oid: str = "") -> set[str]:
    """读网关的物理模块清单，只取 oid 集合。

    功能点可能指向已经不存在的模块（换模块、重导工程后都会留下这种幽灵），
    拿这个集合做对账就能把它们排除掉。读不到就返回空集，调用方据此不做过滤。
    """
    gateway = HdlGateway(host, oid or None, DEFAULT_PORT)
    oids: set[str] = set()
    try:
        await gateway.async_connect()
        # 一次可能返回不全（模块多的工程尤其明显），重复取并取并集，
        # 读漏一个模块就会把它的功能点误判成幽灵，代价太大
        for _ in range(5):
            try:
                devices = await gateway.async_devices()
            except (LinkError, OSError) as err:
                LOGGER.debug("读取物理模块清单失败，跳过幽灵功能点过滤: %s", err)
                return set()
            batch = {str(d.get("oid", "")).strip().upper() for d in devices if d.get("oid")}
            if batch <= oids:
                break
            oids |= batch
    except (LinkError, OSError) as err:
        LOGGER.debug("读取物理模块清单失败，跳过幽灵功能点过滤: %s", err)
        return set()
    finally:
        await gateway.async_close()
    return oids


def ghost_sids(functions: list[FunctionInfo], device_oids: set[str]) -> set[str]:
    """指向已不存在物理模块的功能点 sid。"""
    if not device_oids:
        return set()
    return {
        f.sid
        for f in functions
        if platform_of_function(f) and str(f.oid or "").strip().upper() not in device_oids
    }


def build_entities(functions: list[FunctionInfo], sids: list[str]) -> list[dict[str, Any]]:
    """勾选的功能 sid → 配置条目里的功能实体清单（去重、丢弃已消失的 sid）。"""
    by_sid = {f.sid: f for f in functions}
    out: list[dict[str, Any]] = []
    for sid in dict.fromkeys(str(s) for s in sids if s):
        func = by_sid.get(sid)
        if func is None or not platform_of_function(func):
            continue
        out.append(
            {
                "sid": func.sid,
                "spk": func.spk,
                "oid": func.oid,
                "name": func.name,
                "platform": platform_of_function(func),
            }
        )
    return out


def build_scenes(scenes: list[dict[str, Any]], sids: list[str]) -> list[dict[str, Any]]:
    picked = {str(s) for s in sids if s}
    return [
        {"sid": str(s.get("sid")), "name": str(s.get("name") or s.get("sid"))}
        for s in scenes
        if str(s.get("sid")) in picked
    ]


class HdlLinkConfigFlow(ConfigFlow, domain=DOMAIN):
    """首次接入。"""

    VERSION = 1

    def __init__(self) -> None:
        self._info: GatewayInfo | None = None
        self._functions: list[FunctionInfo] = []
        self._scenes: list[dict[str, Any]] = []
        self._selected: list[str] = []
        self._scene_sids: list[str] = []
        self._bulk: set[str] = set()
        self._clearing: set[str] = set()
        # 上一次执行的快捷操作（用于在提示里回显，避免用户以为没反应）
        self._action: str = ""
        # 上一轮的勾选结果：批量动作只影响它涉及的字段，另一个字段原样保留
        self._last_entities: list[str] = []
        self._last_scenes: list[str] = []
        self._local_secret: str = ""
        self._found: list[GatewayInfo] | None = None
        self._note: str = ""
        # HDL 账号取密钥时的临时状态（密码只在内存里，不进 config entry）
        self._cloud_account: str = ""
        self._cloud_password: str = ""
        self._cloud_client: HdlCloud | None = None
        # 密钥状态：在勾选页回显，让用户清楚到底有没有拿到密钥
        self._key_state: str = ""

    # ---------------------------------------------------------------- 第 1 步
    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """第一步：有未过期的云端令牌就直接搜网关，没有就直接去登录。

        不做菜单：用户点"添加网关"就是想把网关接进来，而接网关前提是拿到本地密钥，
        密钥来自 HDL 账号，所以没登录时一律先落在登录页，登录成功拿到令牌再往下走。
        """
        session = await async_load_session(self.hass) if not user_input else None
        if session is not None:
            self._cloud_client = session
            self._cloud_account = session.account
            LOGGER.info("复用 HDL 云端令牌（账号 %s），无需重新登录", session.account)
            return await self.async_step_gateway()
        return await self.async_step_auth_cloud()

    async def async_step_gateway(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """选一台搜到的网关；没搜到就转去手动填地址（单独一屏，不在这页重复输入）。"""
        errors: dict[str, str] = {}

        # 进到这一步先把局域网搜一遍并缓存：后面反复渲染表单不用重搜
        if user_input is None and self._found is None:
            self._found = await async_scan([])

        if user_input is not None:
            self._note = str(user_input.get("note") or "").strip()[:48]
            picked = str(user_input.get("gateway") or "")
            # 返回上一步做成下拉里的一项：选它提交就回登录页，不用再找一个开关
            if picked == BACK_STEP:
                return await self.async_step_auth_cloud()
            if picked == MANUAL_HOST:
                return await self.async_step_manual()
            if not picked:
                errors["base"] = "need_host"
            else:
                result = await self._async_connect(picked, errors)
                if result is not None:
                    return result

        if self._found is None:
            self._found = await async_scan([])
        found = self._found

        options = []
        for gateway in found:
            label = f"{gateway.name} · {gateway.host}"
            # 型号与名字相同时不重复显示（同一台网关常是这样）
            if gateway.model and gateway.model != gateway.name:
                label += f" · {gateway.model}"
            options.append(selector.SelectOptionDict(value=gateway.host, label=label))
        options.append(selector.SelectOptionDict(value=MANUAL_HOST, label="手动输入网关 IP / 网段"))
        options.append(selector.SelectOptionDict(value=BACK_STEP, label="← 返回上一步（换账号重新登录）"))

        schema = vol.Schema(
            {
                vol.Required(
                    "gateway",
                    default=options[0]["value"] if found else MANUAL_HOST,
                ): selector.SelectSelector(
                    selector.SelectSelectorConfig(options=options, mode=selector.SelectSelectorMode.DROPDOWN)
                ),
                vol.Optional("note", default=self._note): selector.TextSelector(
                    selector.TextSelectorConfig(type=selector.TextSelectorType.TEXT)
                ),
            }
        )
        return self.async_show_form(
            step_id="gateway",
            data_schema=schema,
            errors=errors,
            description_placeholders={"account_note": self._account_note()},
        )

    async def _async_connect(self, host: str, errors: dict[str, str]) -> ConfigFlowResult | None:
        """连一台网关并读清单；出错时写进 errors 并返回 None，由调用方重绘当前步骤。"""
        try:
            self._info, self._functions, self._scenes = await async_load_gateway(host)
        except LinkError as err:
            LOGGER.warning("连接 %s 失败: %s", host, err)
            errors["base"] = "cannot_connect"
            return None
        if not self._functions and not self._scenes:
            # 连上了但网关里没有功能也没场景：多半选错了网关，留在原步骤让用户换一台
            LOGGER.warning("网关 %s 没有读到功能与场景", host)
            errors["base"] = "no_functions"
            return None
        self._async_check_duplicate(self._info)
        # 知道是哪台网关之后，按它上报的 homeId 自动取密钥，不问用户
        await self._apply_cloud_key()
        return await self.async_step_entities()

    # ---------------------------------------------------------------- 手动 IP
    async def async_step_manual(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """手动填网关 IP 或整个网段（跨网段部署）；也可以退回上一步。"""
        errors: dict[str, str] = {}
        if user_input is not None:
            if bool(user_input.get(BACK_FIELD)):
                return await self.async_step_gateway()
            raw = str(user_input.get(CONF_HOST) or "").strip()
            hosts, is_range = expand_hosts(raw)
            if not raw:
                errors["base"] = "need_host"
            elif not hosts:
                errors["base"] = "invalid_host"
            elif is_range:
                found = await async_scan(hosts, timeout=30)
                if not found:
                    errors["base"] = "cannot_connect"
                    self._async_report_scan(hosts, LAST_SCAN)
                elif len(found) > 1:
                    # 网段里有多台：把结果带进选择页，由用户挑一台
                    self._found = found
                    return await self.async_step_gateway()
                else:
                    result = await self._async_connect(found[0].host, errors)
                    if result is not None:
                        return result
            else:
                result = await self._async_connect(hosts[0], errors)
                if result is not None:
                    return result
        return self.async_show_form(
            step_id="manual",
            data_schema=vol.Schema(
                {
                    vol.Optional(CONF_HOST, default=""): selector.TextSelector(
                        selector.TextSelectorConfig(type=selector.TextSelectorType.TEXT)
                    ),
                    vol.Optional(BACK_FIELD, default=False): selector.BooleanSelector(),
                }
            ),
            errors=errors,
        )

    # ---------------------------------------------------------------- 第 2 步
    @callback
    def _async_report_scan(self, hosts: list[str], diag: dict) -> None:
        """扫描失败时把诊断信息发到通知栏，便于现场判断是网络还是扫描问题。"""
        try:
            self.hass.async_create_task(
                persistent_notification.async_create(
                    self.hass,
                    "目标地址 {} 个\nUDP 本地搜索：命中 {}，参数 {}\nTCP 探测：{}".format(
                        len(hosts),
                        diag.get("udp", 0),
                        diag.get("udp_last", {}),
                        diag.get("tcp", {}),
                    ),
                    title="HDL LINK 扫描诊断",
                    notification_id="hdl_link_scan_diag",
                )
            )
        except Exception:  # noqa: BLE001 - 诊断失败不影响主流程
            LOGGER.debug("写入扫描诊断通知失败", exc_info=True)

    async def async_step_entities(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """一步选定要接入的功能与场景（勾选项就是以后的实体，不涉及任何设备/模块）。"""
        assert self._info is not None
        supported = [f for f in self._functions if platform_of_function(f)]
        unsupported = len(self._functions) - len(supported)
        scene_options = self._scene_options()

        if not supported and not scene_options:
            # 网关里暂时没有可选的功能点（纯场景网关 / 设备还没上线）：直接进密钥步骤
            return await self._finish()

        if user_input is not None:
            if bool(user_input.get(BACK_FIELD)):
                return await self.async_step_gateway()
            picked, scenes = self._read_selection(user_input)
            if not picked and not scenes:
                return self.async_show_form(
                    step_id="entities",
                    data_schema=self._entities_schema(supported, scene_options),
                    errors={"base": "no_selection"},
                    description_placeholders=self._placeholders(supported, scene_options),
                )
            self._selected = picked
            self._scene_sids = scenes
            return await self._finish()

        # 首屏是「一步接入」菜单：全部接入 / 只要功能 / 只要场景 / 手动挑
        return self.async_show_menu(
            step_id="entities",
            menu_options=list(SETUP_MENU),
            description_placeholders=self._placeholders(supported, scene_options),
        )

    # ------------------------------------------------ 一步接入（点一下即完成）
    async def async_step_step_back(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """第 3 步退回第 2 步换一台网关（已搜到的列表仍在缓存里，不用重搜）。"""
        return await self.async_step_gateway()

    async def _finish_with(self, entities: bool, scenes: bool) -> ConfigFlowResult:
        if entities:
            self._selected = [f.sid for f in self._functions if platform_of_function(f)]
        if scenes:
            self._scene_sids = [str(o["value"]) for o in self._scene_options()]
        return await self._finish()

    async def async_step_bulk_finish_both(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        return await self._finish_with(True, True)

    async def async_step_bulk_finish_entities(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        return await self._finish_with(True, False)

    async def async_step_bulk_finish_scenes(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        return await self._finish_with(False, True)

    # ------------------------------------------------------- 菜单里的批量动作
    async def async_step_bulk_pick(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """不动勾选，直接进勾选页逐个挑选。"""
        return await self._async_show_selection_form()

    async def async_step_bulk_all_entities(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        self._apply_quick(QUICK_ALL_ENTITIES)
        return await self._async_show_selection_form()

    async def async_step_bulk_all_scenes(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        self._apply_quick(QUICK_ALL_SCENES)
        return await self._async_show_selection_form()

    async def async_step_bulk_all_both(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        self._apply_quick(QUICK_ALL_BOTH)
        return await self._async_show_selection_form()

    async def async_step_bulk_clear_entities(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        self._apply_quick(QUICK_CLEAR_ENTITIES)
        return await self._async_show_selection_form()

    async def async_step_bulk_clear_scenes(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        self._apply_quick(QUICK_CLEAR_SCENES)
        return await self._async_show_selection_form()

    async def async_step_bulk_clear_all(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        self._apply_quick(QUICK_CLEAR_ALL)
        return await self._async_show_selection_form()

    def _apply_quick(self, action: str) -> None:
        """只动动作涉及的字段，另一个字段原样保留。"""
        bulk, clearing = QUICK_PLAN[action]
        self._bulk = set(bulk)
        self._clearing = set(clearing)
        self._action = action
        if "entities" in self._clearing:
            self._last_entities = []
        elif "entities" in self._bulk:
            self._last_entities = [f.sid for f in self._functions if platform_of_function(f)]
        if "scenes" in self._clearing:
            self._last_scenes = []
        elif "scenes" in self._bulk:
            self._last_scenes = [str(o["value"]) for o in self._scene_options()]

    async def _async_show_selection_form(self) -> ConfigFlowResult:
        supported = [f for f in self._functions if platform_of_function(f)]
        scene_options = self._scene_options()
        return self.async_show_form(
            step_id="entities",
            data_schema=self._entities_schema(supported, scene_options),
            description_placeholders=self._placeholders(supported, scene_options),
        )

    def _read_selection(self, user_input: dict[str, Any]) -> tuple[list[str], list[str]]:
        """从分组表单取值；分组没提交（收起状态）时沿用上一轮的勾选。"""
        picked: list[str] | None = None
        scenes: list[str] | None = None
        for key, value in user_input.items():
            if not isinstance(value, dict):
                continue
            if str(key).startswith(SECTION_FUNCS):
                picked = [str(s) for s in value.get("entities") or [] if s]
            elif str(key).startswith(SECTION_SCENES):
                scenes = [str(s) for s in value.get("scenes") or [] if s]
        if picked is None:
            raw = user_input.get("entities")
            picked = (
                [str(s) for s in raw if s]
                if isinstance(raw, list)
                else [s for s in self._last_entities if s]
            )
        if scenes is None:
            raw = user_input.get("scenes")
            scenes = (
                [str(s) for s in raw if s]
                if isinstance(raw, list)
                else [s for s in self._last_scenes if s]
            )
        return picked, scenes

    def _counts(
        self,
        supported: list[FunctionInfo],
        scene_options: list[selector.SelectOptionDict],
    ) -> tuple[int, int]:
        """按当前批量/清除状态算出下方列表实际已选的数量。"""
        if "entities" in self._clearing:
            n_e = 0
        elif "entities" in self._bulk:
            n_e = len([o for o in supported if platform_of_function(o)])
        else:
            sids = {str(f.sid) for f in supported if platform_of_function(f)}
            n_e = len(sids & {str(s) for s in self._last_entities})
        if "scenes" in self._clearing:
            n_s = 0
        elif "scenes" in self._bulk:
            n_s = len(scene_options)
        else:
            n_s = len({str(o["value"]) for o in scene_options} & {str(s) for s in self._last_scenes})
        return n_e, n_s

    def _placeholders(
        self,
        supported: list[FunctionInfo],
        scene_options: list[selector.SelectOptionDict],
    ) -> dict[str, str]:
        assert self._info is not None
        hint = ""
        n_e, n_s = self._counts(supported, scene_options)
        if self._bulk and self._clearing:
            kept = "、".join(FIELD_TITLES[k] for k in ("entities", "scenes") if k in self._bulk)
            gone = "、".join(FIELD_TITLES[k] for k in ("entities", "scenes") if k in self._clearing)
            hint = f"已按「{self._action}」更新：{kept}全选、{gone}已清空，现为 {n_e} 个功能点、{n_s} 个场景。"
        elif self._clearing:
            names = "、".join(FIELD_TITLES[k] for k in ("entities", "scenes") if k in self._clearing)
            hint = f"已清除「{names}」：现为 {n_e} 个功能点、{n_s} 个场景。"
        elif self._bulk:
            hint = f"已按「{self._action}」更新勾选：现为 {n_e} 个功能点、{n_s} 个场景。"
        else:
            hint = f"当前已选 {n_e} 个功能点、{n_s} 个场景。"
            if not n_e and not n_s:
                hint = "选「全部接入」一步完成；也可以只接功能点、只接场景，或手动挑。"
        return {
            "host": self._info.host,
            "oid": self._info.oid,
            "total": str(len(self._functions)),
            "supported": str(len(supported)),
            "unsupported": str(len(self._functions) - len(supported)),
            "scene_count": str(len(scene_options)),
            "e_chosen": str(n_e),
            "e_total": str(len(supported)),
            "s_chosen": str(n_s),
            "s_total": str(len(scene_options)),
            "key_state": self._key_text(),
            "hint": hint,
        }

    def _scene_options(self) -> list[selector.SelectOptionDict]:
        return [
            selector.SelectOptionDict(
                value=str(s.get("sid")),
                label=f"{s.get('name') or s.get('sid')}（场景）",
            )
            for s in self._scenes
            if s.get("sid")
        ]

    def _entities_schema(
        self,
        supported: list[FunctionInfo],
        scene_options: list[selector.SelectOptionDict] | None = None,
    ) -> vol.Schema:
        options = []
        for func in sorted(supported, key=lambda f: (platform_of_function(f), f.name)):
            plat = platform_of_function(func)
            options.append(
                selector.SelectOptionDict(
                    value=func.sid, label=f"[{PLATFORM_TITLES.get(plat, plat)}] {entity_label(func)}"
                )
            )
        schema: dict[Any, Any] = {}
        if options:
            default = [] if "entities" in self._clearing else [
                o["value"] for o in options
                if "entities" in self._bulk or o["value"] in self._last_entities
            ]
            schema[vol.Required(SECTION_FUNCS)] = section(
                vol.Schema(
                    {
                        vol.Optional("entities", default=default): selector.SelectSelector(
                            selector.SelectSelectorConfig(
                                options=options,
                                multiple=True,
                                mode=selector.SelectSelectorMode.DROPDOWN,
                            )
                        )
                    }
                ),
                SectionConfig(collapsed=len(options) > COLLAPSE_AT),
            )
        if scene_options:
            default_scenes = [] if "scenes" in self._clearing else [
                o["value"] for o in scene_options
                if "scenes" in self._bulk or o["value"] in self._last_scenes
            ]
            schema[vol.Required(SECTION_SCENES)] = (
                section(
                    vol.Schema(
                        {
                            vol.Optional("scenes", default=default_scenes): selector.SelectSelector(
                                selector.SelectSelectorConfig(
                                    options=scene_options,
                                    multiple=True,
                                    mode=selector.SelectSelectorMode.DROPDOWN,
                                )
                            )
                        }
                    ),
                    SectionConfig(collapsed=len(scene_options) > COLLAPSE_AT),
                )
            )
        if schema:
            schema[vol.Optional(BACK_FIELD, default=False)] = selector.BooleanSelector()
        return vol.Schema(schema)

    # ------------------------------------------------- 登录 / 密钥（第一步）
    async def async_step_auth_cloud(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """登录 HDL 账号；令牌存下来，有效期内不再要求重复登录。"""
        errors: dict[str, str] = {}
        if user_input is not None:
            if bool(user_input.get(CONF_SKIP_LOGIN)):
                # 没有账号的人也得有出口：去填部署方给的 16 位密钥，留空就只用轮询
                return await self.async_step_auth_manual()
            account = str(user_input.get(CONF_CLOUD_ACCOUNT) or "").strip()
            password = str(user_input.get(CONF_CLOUD_PASSWORD) or "")
            # 失败后重绘表单时要带着账号，省得用户每次重输一遍；密码不回填
            self._cloud_account = account
            if not account or not password:
                errors["base"] = "cloud_need_credentials"
            else:
                try:
                    await async_warm_credentials(self.hass)
                    client = HdlCloud(self.hass)
                    await client.async_login(account, password)
                except HdlCloudError as err:
                    LOGGER.warning("HDL 云端登录失败: %s %s", err.code, err.message)
                    errors["base"] = err.code if err.code in CLOUD_ERRORS else "cloud_auth_failed"
                else:
                    self._cloud_client = client
                    self._cloud_account = account
                    await async_save_session(self.hass, client)
                    return await self.async_step_gateway()
        return self._auth_cloud_form(errors)

    def _auth_cloud_form(self, errors: dict[str, str]) -> ConfigFlowResult:
        return self.async_show_form(
            step_id=AUTH_CLOUD,
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_CLOUD_ACCOUNT, default=self._cloud_account): selector.TextSelector(
                        selector.TextSelectorConfig(type=selector.TextSelectorType.TEXT)
                    ),
                    vol.Required(CONF_CLOUD_PASSWORD): selector.TextSelector(
                        selector.TextSelectorConfig(type=selector.TextSelectorType.PASSWORD)
                    ),
                    vol.Optional(CONF_SKIP_LOGIN, default=False): selector.BooleanSelector(),
                }
            ),
            errors=errors,
        )

    async def _apply_cloud_key(self) -> None:
        """按网关归属的住宅取密钥，不弹住宅选择；失败只记日志，不阻塞接入。

        住宅 id 先看网关自己上报的；网关没上报（还没入网的新网关）时，
        用网关 mac 向平台反查一次，这样用户不必手工去找住宅 id。
        """
        client = self._cloud_client
        if client is None or not client.is_valid() or self._info is None:
            if not self._key_state:
                self._key_state = "none"
            return
        home_id = self._info.home_id
        if not home_id:
            home_id = await self._home_by_mac()
            if home_id:
                self._info.home_id = home_id
        if not home_id:
            LOGGER.info("网关 %s 既未上报住宅，也无法按 mac 反查到住宅", self._info.host)
            self._key_state = "no_home"
            return
        try:
            self._local_secret = await client.async_secret_for_home(home_id)
        except HdlCloudError as err:
            LOGGER.warning("取住宅密钥失败: %s %s", err.code, err.message)
            self._key_state = f"failed:{err.code}"
            if err.code in ("cloud_token_expired", "cloud_auth_failed"):
                await async_clear_session(self.hass)
        else:
            LOGGER.info("已按网关归属的住宅取到本地密钥")
            self._key_state = "auto"
            await async_save_session(self.hass, client)

    async def _home_by_mac(self) -> str:
        """用网关 mac 反查所属住宅（当前账号须为该住宅业主）。"""
        client = self._cloud_client
        info = self._info
        if client is None or info is None:
            return ""
        try:
            home = await client.async_home_by_mac(info.mac)
        except HdlCloudError as err:
            LOGGER.debug("按网关 mac 反查住宅失败: %s %s", err.code, err.message)
            return ""
        return str(home.get("homeId") or "").strip()

    async def async_step_auth_manual(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """手动填部署方给的 16 位密钥。"""
        if user_input is not None:
            self._local_secret = str(user_input.get(CONF_LOCAL_SECRET) or "").strip()
            self._key_state = "manual" if self._local_secret else "none"
            return await self.async_step_gateway()
        return self.async_show_form(
            step_id=AUTH_MANUAL,
            data_schema=vol.Schema({vol.Optional(CONF_LOCAL_SECRET, default=""): str}),
            errors={},
        )

    async def async_step_auth_skip(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """不设密钥：只用轮询拿状态。"""
        self._local_secret = ""
        self._key_state = "none"
        return await self.async_step_gateway()

    def _lang(self) -> str:
        """这段文案用哪种语言。

        不能用 hass.config.language：那是「服务器默认语言」（装完机通常是 en），
        和用户在界面里选的语言经常不是一回事，结果中文界面里蹦出英文句子。
        表单正文由前端按用户语言翻，这里只负责拼动态片段，所以默认跟随
        strings.json 的主语言（中文）；只有流程上下文明确带了英文才走英文。
        """
        lang = str(self.context.get("lang") or "").strip().lower()
        return lang if lang else "zh"

    def _t(self, zh: str, en: str) -> str:
        return en if self._lang().startswith("en") else zh

    def _key_text(self) -> str:
        """把密钥状态翻成一句话，显示在勾选页顶部。"""
        state = self._key_state
        if state == "auto":
            return self._t("已自动获取（按网关上报的住宅匹配）", "fetched automatically from the reported property")
        if state == "manual":
            return self._t("已手动填写", "entered manually")
        if state == "no_home":
            return self._t(
                "未设置：网关没有上报住宅信息，可在集成「配置」里手动填",
                "not set: the gateway reports no property; enter it under Configure",
            )
        if state.startswith("failed:"):
            code = state.split(":", 1)[1]
            return self._t(
                f"未取到，可在集成「配置」里重试或手动填（{code}）",
                f"not fetched - retry or enter it under Configure ({code})",
            )
        return self._t("未设置（只按轮询取状态）", "not set (polling only)")

    def _mask_account(self) -> str:
        """账号脱敏：只在界面上回显"登录的是谁"，不完整显示。"""
        acc = self._cloud_account.strip()
        if not acc:
            return ""
        if "@" in acc:
            name, _, domain = acc.partition("@")
            head = name[:2] if len(name) > 2 else name[:1]
            return f"{head}***@{domain}"
        if len(acc) >= 7:
            return f"{acc[:3]}****{acc[-4:]}"
        return acc

    def _account_note(self) -> str:
        masked = self._mask_account()
        if masked:
            return self._t(
                f"已登录 {masked}。",
                f"Signed in as {masked}.",
            )
        return self._t(
            "未登录 HDL 账号：这台网关只能手动填密钥或先跳过。",
            "Not signed in to HDL: for this gateway you can only enter the key manually or skip.",
        )

    async def _finish(self) -> ConfigFlowResult:
        return self.async_create_entry(title=self._title(), data=self._entry_data())

    # ---------------------------------------------------------------- 组装
    def _title(self) -> str:
        assert self._info is not None
        label = self._note or self._info.name
        return f"{NAME} {label} ({self._info.host})"

    def _entry_data(self) -> dict[str, Any]:
        assert self._info is not None
        entities = build_entities(self._functions, self._selected)
        scenes = build_scenes(self._scenes, self._scene_sids)
        return {
            CONF_HOST: self._info.host,
            CONF_PORT: DEFAULT_PORT,
            CONF_GW_ID: self._info.oid,
            CONF_GW_NAME: self._info.name,
            CONF_GW_NOTE: self._note,
            CONF_ENTITIES: entities,
            CONF_SCENES: scenes,
            CONF_POLL_INTERVAL: DEFAULT_POLL_INTERVAL,
            CONF_LOCAL_SECRET: self._local_secret,
            CONF_HOME_ID: self._info.home_id,
        }

    # ---------------------------------------------------------------- 去重
    def _async_check_duplicate(self, info: GatewayInfo) -> None:
        self._async_abort_entries_match({CONF_GW_ID: info.oid})

    async def async_step_import(self, import_data: dict[str, Any]) -> ConfigFlowResult:
        return self.async_abort(reason="not_supported")

    # ---------------------------------------------------------------- 重新配置
    async def async_step_reconfigure(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """网关换了 IP 时，只改地址并重载，已接入的功能与实体保持不变。"""
        errors: dict[str, str] = {}
        entry = self._get_reconfigure_entry()
        old_host = str(entry.data.get(CONF_HOST, ""))
        old_oid = str(entry.data.get(CONF_GW_ID, ""))

        if user_input is not None:
            host = str(user_input.get(CONF_HOST, "")).strip() or old_host
            try:
                info, functions, _ = await async_load_gateway(host, old_oid)
            except LinkError as err:
                LOGGER.warning("重新配置：连接 %s 失败: %s", host, err)
                errors["base"] = "cannot_connect"
            else:
                if old_oid and info.oid and info.oid != old_oid:
                    errors["base"] = "wrong_gateway"
                else:
                    title = f"{NAME} {info.name} ({info.host})"
                    updates = {
                        CONF_HOST: host,
                        CONF_GW_ID: info.oid,
                        CONF_GW_NAME: info.name,
                    }
                    if entry.update_listeners:
                        # 条目上挂着 update listener 时，改完 data 它就会自动重载；
                        # 再走 async_update_reload_and_abort 会触发 HA 的弃用告警（2026.12 起不再隐式重载）
                        self.hass.config_entries.async_update_entry(
                            entry, title=title, data={**entry.data, **updates}
                        )
                        return self.async_abort(reason="reconfigure_successful")
                    return self.async_update_reload_and_abort(
                        entry, title=title, data_updates=updates
                    )

        return self.async_show_form(
            step_id="reconfigure",
            data_schema=vol.Schema({vol.Required(CONF_HOST, default=old_host or ""): str}),
            errors=errors,
            description_placeholders={
                "host": old_host,
                "gw": str(entry.data.get(CONF_GW_NAME, "")),
                "count": str(len(entry.data.get(CONF_ENTITIES, []))),
            },
        )

    # ---------------------------------------------------------------- 选项
    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return HdlLinkOptionsFlow()


class HdlLinkOptionsFlow(OptionsFlow):
    """已接入后的再配置：同步新功能 / 轮询与密钥 / 反向控制。"""

    def __init__(self) -> None:
        self._functions: list[FunctionInfo] = []
        self._scenes: list[dict[str, Any]] = []
        self._info: GatewayInfo | None = None
        self._loaded = False
        self._bulk: set[str] = set()
        self._clearing: set[str] = set()
        self._action: str = ""
        self._last_entities: list[str] = []
        self._last_scenes: list[str] = []
        self._initialized = False
        # 指向已不存在物理模块的功能点 sid：同步时默认不接入，避免又造一批幽灵实体
        self._ghosts: set[str] = set()
        # 取消勾选走两步：先把影响摊开给用户看，确认后才写进配置
        self._pending: tuple[list[str], list[str]] | None = None
        self._gone: dict[str, Any] = {}
        self._cloud_account = ""
        self._cloud_password = ""
        self._cloud_client: HdlCloud | None = None

    def _merged(self) -> dict[str, Any]:
        return {**self.config_entry.data, **self.config_entry.options}

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        return self.async_show_menu(
            step_id="init",
            menu_options=["cloud", "rescan", "space", "basic", "vad"],
            description_placeholders={
                "host": str(self.config_entry.data.get(CONF_HOST, "")),
                "count": str(len(self.config_entry.data.get(CONF_ENTITIES, []))),
            },
        )

    # ---------------------------------------------------------------- 重新整理空间
    async def async_step_space(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """按平台空间表重排：先算一遍会动多少，确认后再落盘。"""
        if user_input is not None:
            from . import async_resync_cloud_space

            result = await async_resync_cloud_space(self.hass, self.config_entry)
            if not result:
                return self.async_abort(reason="cannot_connect")
            return self.async_abort(reason="space_resync_done")

        from . import async_preview_cloud_space

        preview = await async_preview_cloud_space(self.hass, self.config_entry)
        if not preview:
            return self.async_abort(reason="space_unavailable")
        names = preview.get("renamed_names") or []
        return self.async_show_form(
            step_id="space",
            data_schema=vol.Schema({}),
            description_placeholders={
                "host": str(self.config_entry.data.get(CONF_HOST, "")),
                "rooms": str(preview.get("rooms", 0)),
                "added": str(preview.get("added", 0)),
                "renamed": str(preview.get("renamed", 0)),
                "renamed_names": ("（" + "、".join(names) + "）") if names else "",
                "kept": str(preview.get("kept", 0)),
                "moved": str(preview.get("moved", 0)),
                "parked": str(preview.get("parked", 0)),
                "parked_before": str(preview.get("parked_before", 0)),
            },
        )

    # ---------------------------------------------------------------- 同步清单
    async def async_step_rescan(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """重新读网关的功能与场景清单，把新增的接进来（也可顺手取消不再需要的）。"""
        entry = self.config_entry
        data = self._merged()

        if not self._loaded:
            try:
                info, functions, scenes = await async_load_gateway(
                    str(data.get(CONF_HOST, "")), str(data.get(CONF_GW_ID, ""))
                )
            except LinkError as err:
                LOGGER.warning("同步功能清单失败: %s", err)
                return self.async_abort(reason="cannot_connect")
            self._functions = functions
            self._scenes = scenes
            self._loaded = True
            self._info = info
            # 对账一次物理模块：功能点指向已不存在的模块时，说明是残留的幽灵，
            # 默认不接入（否则又会造一套重复实体 + 重复落位）
            device_oids = await async_load_device_oids(
                str(data.get(CONF_HOST, "")), str(data.get(CONF_GW_ID, ""))
            )
            self._ghosts = ghost_sids(self._functions, device_oids)
            if self._ghosts:
                LOGGER.warning(
                    "HDL 网关里有 %d 个功能点指向已不存在的物理模块，已默认不接入", len(self._ghosts)
                )

        supported_all = [f for f in self._functions if platform_of_function(f)]
        # 全掉的情况多半是模块清单没读全，别把用户的功能点清空
        if self._ghosts and len(self._ghosts) >= len(supported_all):
            LOGGER.warning("物理模块清单可能不完整，本次不做幽灵过滤")
            self._ghosts = set()
        # supported 只用于计数与默认勾选；表单选项仍用 supported_all，
        # 幽灵项以「幽灵」标记留在列表里，用户真想保留可以自己勾回来
        supported = [f for f in supported_all if f.sid not in self._ghosts]
        scene_options = self._scene_options()
        existing = {str(i.get("sid")) for i in entry.data.get(CONF_ENTITIES, []) if i.get("sid")}
        existing_scenes = {str(s.get("sid")) for s in entry.data.get(CONF_SCENES, []) if s.get("sid")}
        new_count = len([f for f in supported if f.sid not in existing]) + len(
            [s for s in scene_options if s["value"] not in existing_scenes]
        )
        if not self._initialized:
            self._last_entities = sorted(existing - self._ghosts)
            self._last_scenes = sorted(existing_scenes)
            self._initialized = True

        placeholders = self._placeholders(data, supported, scene_options, existing, new_count)

        if user_input is not None:
            picked, scenes = self._read_selection(user_input)
            if not picked and not scenes and not self._clearing:
                return self.async_show_form(
                    step_id="rescan",
                    data_schema=self._rescan_schema(
                        supported_all, scene_options, existing, existing_scenes
                    ),
                    errors={"base": "no_selection"},
                    description_placeholders=placeholders,
                )
            gone = self._dropped(existing, existing_scenes, picked, scenes)
            if gone["entities"] or gone["scenes"]:
                # 取消勾选等于停用一批设备：写盘前先把"会少哪些"摆出来
                self._pending = (picked, scenes)
                self._gone = gone
                return await self.async_step_rescan_confirm()
            return await self._async_apply_rescan(picked, scenes)

        if not supported and not scene_options:
            return self.async_abort(reason="no_functions")

        return self.async_show_menu(
            step_id="rescan",
            menu_options=list(MENU_OPTIONS),
            description_placeholders=placeholders,
        )

    def _dropped(
        self,
        existing: set[str],
        existing_scenes: set[str],
        picked: list[str],
        scenes: list[str],
    ) -> dict[str, Any]:
        """这次保存会让哪些已接入的功能点 / 场景下线。

        幽灵功能点（所属模块已不在工程里）默认就不勾选，它们自动下线是常规清理，
        不拿来打扰用户；只有用户主动取消的勾选才需要确认。
        """
        keep_e = {str(s) for s in picked}
        gone_e = sorted((existing - keep_e) - self._ghosts)
        gone_s = sorted(existing_scenes - {str(s) for s in scenes})
        names_e = [entity_label(f) for f in self._functions if f.sid in set(gone_e)][:6]
        names_s = [
            str(s.get("name") or s.get("sid"))
            for s in self._scenes
            if str(s.get("sid")) in set(gone_s)
        ][:6]
        return {
            "entities": gone_e,
            "scenes": gone_s,
            "entity_names": names_e,
            "scene_names": names_s,
        }

    async def async_step_rescan_confirm(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """停用前的影响确认：看清会少什么、能怎么回来，再决定保存。"""
        gone = self._gone or {}
        names_e = "、".join(gone.get("entity_names") or [])
        names_s = "、".join(gone.get("scene_names") or [])
        rest_e = len(gone.get("entities") or []) - len(gone.get("entity_names") or [])
        rest_s = len(gone.get("scenes") or []) - len(gone.get("scene_names") or [])
        if rest_e > 0:
            names_e += f" 等 {len(gone.get('entities') or [])} 个"
        if rest_s > 0:
            names_s += f" 等 {len(gone.get('scenes') or [])} 个"
        return self.async_show_menu(
            step_id="rescan_confirm",
            menu_options={
                "apply_rescan": "确认：停用这些设备并保存",
                "rescan": "返回修改勾选",
            },
            description_placeholders={
                "n_entities": str(len(gone.get("entities") or [])),
                "n_scenes": str(len(gone.get("scenes") or [])),
                "entities": names_e or "—",
                "scenes": names_s or "—",
            },
        )

    async def async_step_apply_rescan(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        if self._pending is None:
            # 直接进来（没经过勾选确认）时不能写空清单，否则会把全部设备停用
            return await self.async_step_rescan()
        picked, scenes = self._pending
        self._pending = None
        self._gone = {}
        return await self._async_apply_rescan(picked, scenes)

    async def _async_apply_rescan(
        self, picked: list[str], scenes: list[str]
    ) -> ConfigFlowResult:
        entry = self.config_entry
        data = self._merged()
        entities = build_entities(self._functions, picked)
        new_data = {
            **entry.data,
            CONF_HOST: self._info.host if self._info else data.get(CONF_HOST),
            CONF_GW_ID: (self._info.oid if self._info else data.get(CONF_GW_ID))
            or data.get(CONF_GW_ID),
            CONF_GW_NAME: (self._info.name if self._info else data.get(CONF_GW_NAME))
            or data.get(CONF_GW_NAME),
            CONF_ENTITIES: entities,
            CONF_SCENES: build_scenes(self._scenes, scenes),
        }
        self.hass.config_entries.async_update_entry(entry, data=new_data)
        LOGGER.info(
            "已同步 HDL 功能点清单：%d 个功能点、%d 个场景",
            len(entities),
            len(new_data[CONF_SCENES]),
        )
        return self.async_abort(reason="resync_done")

    # ------------------------------------------------------ 菜单里的批量动作
    async def async_step_bulk_pick(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        return await self._async_show_rescan_form()

    async def async_step_bulk_all_entities(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        self._apply_quick(QUICK_ALL_ENTITIES)
        return await self._async_show_rescan_form()

    async def async_step_bulk_all_scenes(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        self._apply_quick(QUICK_ALL_SCENES)
        return await self._async_show_rescan_form()

    async def async_step_bulk_all_both(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        self._apply_quick(QUICK_ALL_BOTH)
        return await self._async_show_rescan_form()

    async def async_step_bulk_clear_entities(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        self._apply_quick(QUICK_CLEAR_ENTITIES)
        return await self._async_show_rescan_form()

    async def async_step_bulk_clear_scenes(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        self._apply_quick(QUICK_CLEAR_SCENES)
        return await self._async_show_rescan_form()

    async def async_step_bulk_clear_all(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        self._apply_quick(QUICK_CLEAR_ALL)
        return await self._async_show_rescan_form()

    def _apply_quick(self, action: str) -> None:
        bulk, clearing = QUICK_PLAN[action]
        self._bulk = set(bulk)
        self._clearing = set(clearing)
        self._action = action
        if "entities" in self._clearing:
            self._last_entities = []
        elif "entities" in self._bulk:
            # 全选也不带上幽灵功能点
            self._last_entities = [
                f.sid for f in self._functions if platform_of_function(f) and f.sid not in self._ghosts
            ]
        if "scenes" in self._clearing:
            self._last_scenes = []
        elif "scenes" in self._bulk:
            self._last_scenes = [str(o["value"]) for o in self._scene_options()]

    def _read_selection(self, user_input: dict[str, Any]) -> tuple[list[str], list[str]]:
        picked: list[str] | None = None
        scenes: list[str] | None = None
        for key, value in user_input.items():
            if not isinstance(value, dict):
                continue
            if str(key).startswith(SECTION_FUNCS):
                picked = [str(s) for s in value.get("entities") or [] if s]
            elif str(key).startswith(SECTION_SCENES):
                scenes = [str(s) for s in value.get("scenes") or [] if s]
        if picked is None:
            raw = user_input.get("entities")
            picked = (
                [str(s) for s in raw if s]
                if isinstance(raw, list)
                else [s for s in self._last_entities if s]
            )
        if scenes is None:
            raw = user_input.get("scenes")
            scenes = (
                [str(s) for s in raw if s]
                if isinstance(raw, list)
                else [s for s in self._last_scenes if s]
            )
        return picked, scenes

    async def _async_show_rescan_form(self) -> ConfigFlowResult:
        entry = self.config_entry
        data = self._merged()
        supported_all = [f for f in self._functions if platform_of_function(f)]
        supported = [f for f in supported_all if f.sid not in self._ghosts]
        scene_options = self._scene_options()
        existing = {str(i.get("sid")) for i in entry.data.get(CONF_ENTITIES, []) if i.get("sid")}
        existing_scenes = {str(s.get("sid")) for s in entry.data.get(CONF_SCENES, []) if s.get("sid")}
        new_count = len([f for f in supported if f.sid not in existing]) + len(
            [s for s in scene_options if s["value"] not in existing_scenes]
        )
        return self.async_show_form(
            step_id="rescan",
            data_schema=self._rescan_schema(supported_all, scene_options, existing, existing_scenes),
            description_placeholders=self._placeholders(
                data, supported, scene_options, existing, new_count
            ),
        )

    def _counts(
        self,
        supported: list[FunctionInfo],
        scene_options: list[selector.SelectOptionDict],
    ) -> tuple[int, int]:
        if "entities" in self._clearing:
            n_e = 0
        elif "entities" in self._bulk:
            n_e = len([o for o in supported if platform_of_function(o)])
        else:
            sids = {str(f.sid) for f in supported if platform_of_function(f)}
            n_e = len(sids & {str(s) for s in self._last_entities})
        if "scenes" in self._clearing:
            n_s = 0
        elif "scenes" in self._bulk:
            n_s = len(scene_options)
        else:
            n_s = len({str(o["value"]) for o in scene_options} & {str(s) for s in self._last_scenes})
        return n_e, n_s

    def _placeholders(
        self,
        data: dict[str, Any],
        supported: list[FunctionInfo],
        scene_options: list[selector.SelectOptionDict],
        existing: set[str],
        new_count: int,
    ) -> dict[str, str]:
        hint = ""
        n_e, n_s = self._counts(supported, scene_options)
        if self._bulk and self._clearing:
            kept = "、".join(FIELD_TITLES[k] for k in ("entities", "scenes") if k in self._bulk)
            gone = "、".join(FIELD_TITLES[k] for k in ("entities", "scenes") if k in self._clearing)
            hint = (
                f"已按「{self._action}」更新：{kept}全选、{gone}已清空，"
                f"保存后为 {n_e} 个功能点、{n_s} 个场景。"
            )
        elif self._clearing:
            names = "、".join(FIELD_TITLES[k] for k in ("entities", "scenes") if k in self._clearing)
            hint = f"已清除「{names}」：保存后剩 {n_e} 个功能点、{n_s} 个场景。"
        elif self._bulk:
            hint = f"已按「{self._action}」更新勾选：现为 {n_e} 个功能点、{n_s} 个场景。"
        else:
            hint = f"当前已选 {n_e} 个功能点、{n_s} 个场景。"
        if self._ghosts:
            hint += (
                f"\n另有 {len(self._ghosts)} 个功能点所属模块已不在工程里，已自动排除；"
                "确实要保留就重新勾上。"
            )
        offline = sum(1 for f in supported if f.online is False)
        if offline:
            hint += (
                f"\n这 {len(supported)} 个里有 {offline} 个当前不在线，"
                "接入后会显示为不可用，不影响其它设备。"
            )
        if not new_count and not self._bulk and not self._clearing:
            hint += "\n网关里没有新功能点，直接关闭即可。"
        return {
            "host": str(data.get(CONF_HOST, "")),
            "total": str(len(supported)),
            "scenes": str(len(scene_options)),
            "existing": str(len(existing)),
            "new": str(new_count),
            "e_chosen": str(n_e),
            "e_total": str(len(supported)),
            "s_chosen": str(n_s),
            "s_total": str(len(scene_options)),
            "hint": hint,
        }

    def _scene_options(self) -> list[selector.SelectOptionDict]:
        return [
            selector.SelectOptionDict(
                value=str(s.get("sid")),
                label=f"{s.get('name') or s.get('sid')}（场景）",
            )
            for s in self._scenes
            if s.get("sid")
        ]

    def _rescan_schema(
        self,
        supported: list[FunctionInfo],
        scene_options: list[selector.SelectOptionDict],
        existing: set[str],
        existing_scenes: set[str],
    ) -> vol.Schema:
        """默认带上现有勾选，label 上标出「已接入 / 新增 / 幽灵」方便核对。"""
        options = []
        for func in sorted(supported, key=lambda f: (platform_of_function(f), f.name)):
            plat = platform_of_function(func)
            if func.sid in self._ghosts:
                tag = "幽灵"
            elif func.sid in existing:
                tag = "已接入"
            else:
                tag = "新增"
            options.append(
                selector.SelectOptionDict(
                    value=func.sid,
                    label=f"[{tag}] [{PLATFORM_TITLES.get(plat, plat)}] {entity_label(func)}",
                )
            )
        scene_items = [
            selector.SelectOptionDict(
                value=item["value"],
                label=("[已接入] " if item["value"] in existing_scenes else "[新增] ") + item["label"],
            )
            for item in scene_options
        ]
        schema: dict[Any, Any] = {}
        if options:
            default = [] if "entities" in self._clearing else [
                o["value"] for o in options
                if "entities" in self._bulk or o["value"] in self._last_entities
            ]
            schema[vol.Required(SECTION_FUNCS)] = section(
                vol.Schema(
                    {
                        vol.Optional("entities", default=default): selector.SelectSelector(
                            selector.SelectSelectorConfig(
                                options=options,
                                multiple=True,
                                mode=selector.SelectSelectorMode.DROPDOWN,
                            )
                        )
                    }
                ),
                SectionConfig(collapsed=len(options) > COLLAPSE_AT),
            )
        if scene_items:
            default_scenes = [] if "scenes" in self._clearing else [
                s["value"] for s in scene_items
                if "scenes" in self._bulk or s["value"] in self._last_scenes
            ]
            schema[vol.Required(SECTION_SCENES)] = (
                section(
                    vol.Schema(
                        {
                            vol.Optional("scenes", default=default_scenes): selector.SelectSelector(
                                selector.SelectSelectorConfig(
                                    options=scene_items,
                                    multiple=True,
                                    mode=selector.SelectSelectorMode.DROPDOWN,
                                )
                            )
                        }
                    ),
                    SectionConfig(collapsed=len(scene_items) > COLLAPSE_AT),
                )
            )
        return vol.Schema(schema)

    # ---------------------------------------------------------------- 基本项
    async def async_step_basic(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            patch = dict(user_input)
            merged = self._merged()
            # 密钥留空＝保持不变（表单里是掩码，用户看不到原值，不能把留空当成清空）
            if not str(patch.get(CONF_LOCAL_SECRET) or "").strip() and merged.get(CONF_LOCAL_SECRET):
                patch.pop(CONF_LOCAL_SECRET, None)
            return self.async_create_entry(data={**self.config_entry.options, **patch})
        merged = self._merged()
        current = merged.get(CONF_POLL_INTERVAL, DEFAULT_POLL_INTERVAL)
        secret = merged.get(CONF_LOCAL_SECRET, "")
        return self.async_show_form(
            step_id="basic",
            data_schema=vol.Schema(
                {
                    vol.Optional(CONF_POLL_INTERVAL, default=current): selector.NumberSelector(
                        selector.NumberSelectorConfig(
                            min=MIN_POLL_INTERVAL, max=MAX_POLL_INTERVAL, step=1,
                            unit_of_measurement="秒", mode=selector.NumberSelectorMode.BOX,
                        )
                    ),
                    vol.Optional(CONF_LOCAL_SECRET, default=secret or ""): str,
                }
            ),
            description_placeholders={"host": self.config_entry.data.get(CONF_HOST, "")},
        )

    # ---------------------------------------------------------------- 云端取密钥
    async def _home_id(self) -> str:
        """条目里记的 homeId；老条目没有就现连网关读一次，仍没有则按 mac 反查。"""
        home_id = str(self.config_entry.data.get(CONF_HOME_ID) or "")
        if home_id:
            return home_id
        host = str(self._merged().get(CONF_HOST, ""))
        if not host:
            return ""
        try:
            info, _, _ = await async_load_gateway(host)
        except LinkError:
            return ""
        if info.home_id:
            return info.home_id
        client = self._cloud_client
        if client is not None and client.is_valid():
            try:
                home = await client.async_home_by_mac(info.mac)
            except HdlCloudError as err:
                LOGGER.debug("按网关 mac 反查住宅失败: %s %s", err.code, err.message)
            else:
                return str(home.get("homeId") or "").strip()
        return ""

    async def async_step_cloud(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """已接入的条目重新取密钥：本地令牌还有效就直接用，不必再输账号密码。"""
        errors: dict[str, str] = {}
        if not user_input and self._cloud_client is None:
            session = await async_load_session(self.hass)
            if session is not None:
                self._cloud_client = session
                self._cloud_account = session.account
                result = await self._cloud_save()
                if result is not None:
                    return result

        if user_input is not None:
            account = str(user_input.get(CONF_CLOUD_ACCOUNT) or "").strip()
            password = str(user_input.get(CONF_CLOUD_PASSWORD) or "")
            # 失败后重绘表单时要带着账号，省得用户每次重输一遍；密码不回填
            self._cloud_account = account
            if not account or not password:
                errors["base"] = "cloud_need_credentials"
            else:
                try:
                    await async_warm_credentials(self.hass)
                    client = HdlCloud(self.hass)
                    await client.async_login(account, password)
                except HdlCloudError as err:
                    LOGGER.warning("HDL 云端登录失败: %s %s", err.code, err.message)
                    errors["base"] = err.code if err.code in CLOUD_ERRORS else "cloud_auth_failed"
                else:
                    self._cloud_account = account
                    self._cloud_client = client
                    await async_save_session(self.hass, client)
                    result = await self._cloud_save()
                    if result is not None:
                        return result
        return self._cloud_form(errors)

    def _cloud_form(self, errors: dict[str, str]) -> ConfigFlowResult:
        return self.async_show_form(
            step_id="cloud",
            data_schema=vol.Schema(
                {
                    vol.Required(CONF_CLOUD_ACCOUNT, default=self._cloud_account): selector.TextSelector(
                        selector.TextSelectorConfig(type=selector.TextSelectorType.TEXT)
                    ),
                    vol.Required(CONF_CLOUD_PASSWORD): selector.TextSelector(
                        selector.TextSelectorConfig(type=selector.TextSelectorType.PASSWORD)
                    ),
                }
            ),
            errors=errors,
        )

    async def _cloud_save(self) -> ConfigFlowResult | None:
        """按 homeId 定位住宅取密钥写回 options；返回 None 表示需要用户登录。"""
        client = self._cloud_client
        if client is None or not client.is_valid():
            self._cloud_client = None
            return None
        home_id = await self._home_id()
        if not home_id:
            LOGGER.warning("条目 %s 没有 homeId，无法自动定位住宅", self.config_entry.entry_id)
            return self._cloud_form({"base": "cloud_no_home"})
        try:
            houses = await client.async_houses()
            house = pick_house(houses, home_id)
            if house is None:
                raise HdlCloudError("cloud_no_home", f"找不到 homeId={home_id} 的住宅")
            secret = await client.async_secret_for_house(house)
        except HdlCloudError as err:
            LOGGER.warning("homeId=%s 取密钥失败: %s %s", home_id, err.code, err.message)
            # 只有账号/令牌失效才清本地会话；网络错误、限流不该让用户重新登录
            if err.code == "cloud_auth_failed":
                await async_clear_session(self.hass)
            return self._cloud_form({"base": err.code if err.code in CLOUD_ERRORS else "cloud_no_secret"})
        LOGGER.info("已按 homeId=%s 取到本地密钥", home_id)
        await async_save_session(self.hass, client)
        return self.async_create_entry(
            data={**self.config_entry.options, CONF_LOCAL_SECRET: secret}
        )

    # ---------------------------------------------------------------- 反向控制
    async def async_step_vad(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """无驱动反向控制：填平台登记的 mac / secret（或 macKey），勾要暴露的 HA 实体。"""
        # 校验失败重绘表单时，沿用用户刚填的值，避免清空已输入的 mac / secret
        merged = {**self._merged(), **(user_input or {})}
        errors: dict[str, str] = {}

        if user_input is not None:
            enabled = bool(user_input.get(CONF_VAD_ENABLED, False))
            mac = _norm_hex(user_input.get(CONF_VAD_MAC) or "")
            oid = _norm_hex(user_input.get(CONF_VAD_OID) or mac)
            secret = str(user_input.get(CONF_VAD_SECRET) or "").strip()
            mac_key = str(user_input.get(CONF_VAD_MAC_KEY) or "").strip()
            entities = [str(e) for e in (user_input.get(CONF_VAD_ENTITIES) or [])]

            # 设备 mac 是平台登记的 16 位十六进制（网关自身 mac 就是 16 位），
            # 填了就必须合法，避免关着开关时把错值静默存进 options
            if mac and len(mac) != 16:
                errors[CONF_VAD_MAC] = "vad_mac"
            if oid and len(oid) != 16:
                errors[CONF_VAD_OID] = "vad_oid"
            if enabled:
                if not mac:
                    errors[CONF_VAD_MAC] = "vad_mac"
                if not mac_key and not secret:
                    errors[CONF_VAD_SECRET] = "vad_key"
                if not entities:
                    errors[CONF_VAD_ENTITIES] = "vad_entities"
            if not errors:
                # macKey 优先原样用（平台给的就是 auth.mac_key）；只给 secret 时也先原样，
                # 被网关拒绝时 vad.py 会自动退回另一种密钥口径
                if not mac_key and secret:
                    mac_key = secret
                payload = {
                    CONF_VAD_ENABLED: enabled,
                    CONF_VAD_DEVICE_NAME: str(user_input.get(CONF_VAD_DEVICE_NAME) or "HA Bridge"),
                    CONF_VAD_MAC: mac.upper(),
                    CONF_VAD_OID: oid.upper(),
                    CONF_VAD_SECRET: secret,
                    CONF_VAD_MAC_KEY: mac_key,
                    CONF_VAD_ENTITIES: entities,
                }
                return self.async_create_entry(data={**self.config_entry.options, **payload})

        schema = vol.Schema(
            {
                vol.Optional(CONF_VAD_ENABLED, default=bool(merged.get(CONF_VAD_ENABLED))):
                    selector.BooleanSelector(),
                vol.Optional(CONF_VAD_DEVICE_NAME,
                             default=str(merged.get(CONF_VAD_DEVICE_NAME) or "HA Bridge")):
                    selector.TextSelector(),
                vol.Optional(CONF_VAD_MAC, default=str(merged.get(CONF_VAD_MAC) or "")):
                    selector.TextSelector(
                        selector.TextSelectorConfig(type=selector.TextSelectorType.TEXT)
                    ),
                vol.Optional(CONF_VAD_SECRET, default=str(merged.get(CONF_VAD_SECRET) or "")):
                    selector.TextSelector(
                        selector.TextSelectorConfig(type=selector.TextSelectorType.PASSWORD)
                    ),
                vol.Optional(CONF_VAD_MAC_KEY, default=str(merged.get(CONF_VAD_MAC_KEY) or "")):
                    selector.TextSelector(
                        selector.TextSelectorConfig(type=selector.TextSelectorType.PASSWORD)
                    ),
                vol.Optional(CONF_VAD_OID,
                             default=str(merged.get(CONF_VAD_OID) or "")):
                    selector.TextSelector(),
                vol.Optional(CONF_VAD_ENTITIES, default=list(merged.get(CONF_VAD_ENTITIES) or [])):
                    selector.EntitySelector(
                        selector.EntitySelectorConfig(
                            domain=["light", "switch", "input_boolean", "fan", "cover",
                                    "sensor", "binary_sensor"],
                            multiple=True,
                        )
                    ),
            }
        )
        return self.async_show_form(
            step_id="vad",
            data_schema=schema,
            errors=errors,
            description_placeholders={
                "host": str(self.config_entry.data.get(CONF_HOST, "")),
                "hint": "设备 MAC 加平台密钥或 macKey 二选一；对不上时会自动换另一个再试",
            },
        )


def _norm_hex(value: str) -> str:
    """把 mac / oid 归一成小写纯 hex（容忍冒号、横线、大写）。"""
    return "".join(ch for ch in str(value).lower() if ch in "0123456789abcdef")
