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
    DEFAULT_VAD_OID,
    DOMAIN,
    MAX_POLL_INTERVAL,
    MIN_POLL_INTERVAL,
    NAME,
    PLATFORM_TITLES,
    SPK_PLATFORM,
    SPK_PREFIX_PLATFORM,
)
from .cloud import HdlCloud, HdlCloudError, async_login_and_houses
from .discovery import LAST_SCAN, async_scan, expand_hosts
from .gateway import FunctionInfo, HdlGateway, GatewayInfo
from .protocol import LinkError

LOGGER = logging.getLogger(__name__)

MANUAL_HOST = "__manual__"

#: 密钥步骤的三个入口（菜单项 id 必须同时是 async_step_<id> 方法名）
SECRET_CLOUD = "secret_cloud"
SECRET_MANUAL = "secret_manual"
SECRET_SKIP = "secret_skip"

CONF_CLOUD_ACCOUNT = "account"
CONF_CLOUD_PASSWORD = "password"

#: 云端错误码 → 表单错误键（这几个都会显示成中文提示）
CLOUD_ERRORS = {
    "cloud_auth_failed",
    "cloud_unavailable",
    "cloud_no_home",
    "cloud_no_secret",
    "cloud_error",
}

# 快捷操作用「菜单」实现：菜单项点击即提交，页面立刻按新勾选刷新，
# 不需要先选下拉再点一次提交（HA 的表单不会因为改下拉而重绘）。
QUICK = "quick"
QUICK_ALL_ENTITIES = "全选功能"
QUICK_ALL_SCENES = "全选场景"
QUICK_ALL_BOTH = "全选功能与场景"
QUICK_CLEAR_ENTITIES = "清除已选功能"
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
QUICK_PLAN: dict[str, tuple[set[str], set[str]]] = {
    QUICK_ALL_ENTITIES: ({"entities"}, set()),
    QUICK_ALL_SCENES: ({"scenes"}, set()),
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
        functions = await gateway.async_functions()
        try:
            scenes = await gateway.async_scenes()
        except LinkError:
            scenes = []
    finally:
        await gateway.async_close()
    return info, functions, scenes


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
        # HDL 账号取密钥时的临时状态（密码只在内存里，不进 config entry）
        self._cloud_account: str = ""
        self._cloud_password: str = ""
        self._houses: list[dict[str, Any]] = []

    # ---------------------------------------------------------------- 第 1 步
    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """搜索网关；搜不到时可直接填网关 IP 或网段（跨网段部署靠这一步）。"""
        errors: dict[str, str] = {}
        manual_value = ""

        if user_input is not None:
            manual_value = str(user_input.get("manual_host") or "").strip()
            host = ""
            picked = str(user_input.get("gateway") or "")
            if picked and picked != MANUAL_HOST:
                # 下拉里明确选了一台发现的网关，优先用它
                host = picked
            elif manual_value:
                hosts, is_range = expand_hosts(manual_value)
                if not hosts:
                    errors["base"] = "invalid_host"
                elif is_range:
                    found = await async_scan(hosts, timeout=30)
                    if found:
                        self._found = found
                        if len(found) == 1:
                            host = found[0].host
                        # 命中多台时先不连，回到表单把结果列进下拉，由用户挑一台
                    else:
                        errors["base"] = "cannot_connect"
                        self._async_report_scan(hosts, LAST_SCAN)
                else:
                    host = hosts[0]
            else:
                errors["base"] = "need_host"

            if not errors and host:
                try:
                    self._info, self._functions, self._scenes = await async_load_gateway(host)
                except LinkError as err:
                    LOGGER.warning("连接 %s 失败: %s", host, err)
                    errors["base"] = "cannot_connect"
                else:
                    self._async_check_duplicate(self._info)
                    return await self.async_step_entities()

        if self._found is None:
            self._found = await async_scan([])
        found = self._found

        options = [
            selector.SelectOptionDict(
                value=g.host,
                label=f"{g.name} · {g.host}" + (f" · {g.model}" if g.model else ""),
            )
            for g in found
        ]
        options.append(selector.SelectOptionDict(value=MANUAL_HOST, label="手动输入网关 IP / 网段"))

        schema = vol.Schema(
            {
                vol.Required(
                    "gateway",
                    default=options[0]["value"] if found else MANUAL_HOST,
                ): selector.SelectSelector(
                    selector.SelectSelectorConfig(options=options, mode=selector.SelectSelectorMode.DROPDOWN)
                ),
                vol.Optional(
                    "manual_host",
                    default="" if len(found) > 1 else manual_value,
                ): selector.TextSelector(
                    selector.TextSelectorConfig(type=selector.TextSelectorType.TEXT)
                ),
            }
        )
        return self.async_show_form(
            step_id="user",
            data_schema=schema,
            errors=errors,
            description_placeholders={"count": str(len(found))},
        )

    # ---------------------------------------------------------------- 手动 IP
    async def async_step_manual(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            host = str(user_input[CONF_HOST]).strip()
            try:
                self._info, self._functions, self._scenes = await async_load_gateway(host)
            except LinkError as err:
                LOGGER.warning("连接 %s 失败: %s", host, err)
                errors["base"] = "cannot_connect"
            else:
                self._async_check_duplicate(self._info)
                if not self._functions:
                    errors["base"] = "no_functions"
                else:
                    return await self.async_step_entities()
        return self.async_show_form(
            step_id="manual",
            data_schema=vol.Schema({vol.Required(CONF_HOST, default="192.168.1.150"): str}),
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
            return await self.async_step_secret()

        if user_input is not None:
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
            return await self.async_step_secret()

        # 首屏是批量动作菜单：点一下即提交，回到勾选页时列表已经按新选择刷新
        return self.async_show_menu(
            step_id="entities",
            menu_options=list(MENU_OPTIONS),
            description_placeholders=self._placeholders(supported, scene_options),
        )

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
        if self._clearing:
            names = "、".join(FIELD_TITLES[k] for k in ("entities", "scenes") if k in self._clearing)
            hint = f"已清除「{names}」：现为 {n_e} 个功能、{n_s} 个场景。"
        elif self._bulk:
            hint = f"已按「{self._action}」更新勾选：现为 {n_e} 个功能、{n_s} 个场景。"
        else:
            hint = f"当前已选 {n_e} 个功能、{n_s} 个场景。"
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
        return vol.Schema(schema)

    # ---------------------------------------------------------------- 第 3 步
    async def async_step_secret(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """本地密钥：三条路——HDL 账号自动取、手动填、跳过（纯轮询）。"""
        return self.async_show_menu(
            step_id="secret",
            menu_options=[SECRET_CLOUD, SECRET_MANUAL, SECRET_SKIP],
            description_placeholders={"gateway": self._info.name if self._info else ""},
        )

    async def async_step_secret_manual(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """手动填写 16 位密钥。"""
        if user_input is not None:
            self._local_secret = str(user_input.get(CONF_LOCAL_SECRET) or "").strip()
            return self.async_create_entry(title=self._title(), data=self._entry_data())
        return self.async_show_form(
            step_id="secret_manual",
            data_schema=vol.Schema({vol.Optional(CONF_LOCAL_SECRET, default=""): str}),
            errors={},
        )

    async def async_step_secret_skip(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """不填密钥：只用轮询拿状态。"""
        self._local_secret = ""
        return self.async_create_entry(title=self._title(), data=self._entry_data())

    # ------------------------------------------------------- HDL 账号取密钥
    async def async_step_secret_cloud(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """用 HDL 账号登录云端，取住宅的 localSecret。"""
        errors: dict[str, str] = {}
        if user_input is not None:
            account = str(user_input.get(CONF_CLOUD_ACCOUNT) or "").strip()
            password = str(user_input.get(CONF_CLOUD_PASSWORD) or "")
            if not account or not password:
                errors["base"] = "cloud_need_credentials"
            else:
                cloud = HdlCloud(self.hass)
                try:
                    houses = await self._cloud_login(cloud, account, password)
                except HdlCloudError as err:
                    LOGGER.warning("HDL 云端登录失败: %s %s", err.code, err.message)
                    errors["base"] = err.code if err.code in CLOUD_ERRORS else "cloud_auth_failed"
                else:
                    self._houses = houses
                    if len(houses) == 1:
                        return await self._cloud_finish(cloud, houses[0])
                    return await self.async_step_secret_house()
        return self.async_show_form(
            step_id="secret_cloud",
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

    async def async_step_secret_house(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """账号下有多个住宅时让用户挑一个（住宅决定密钥）。"""
        errors: dict[str, str] = {}
        options = [
            selector.SelectOptionDict(value=str(h.get("id")), label=str(h.get("name")))
            for h in self._houses
        ]
        if user_input is not None:
            picked = str(user_input.get("house") or "")
            house = next((h for h in self._houses if str(h.get("id")) == picked), None)
            if house is None:
                errors["base"] = "cloud_no_home"
            else:
                cloud = HdlCloud(self.hass)
                try:
                    await self._cloud_login(cloud, self._cloud_account, self._cloud_password)
                    return await self._cloud_finish(cloud, house)
                except HdlCloudError as err:
                    LOGGER.warning("HDL 云端取密钥失败: %s %s", err.code, err.message)
                    errors["base"] = err.code if err.code in CLOUD_ERRORS else "cloud_no_secret"
        return self.async_show_form(
            step_id="secret_house",
            data_schema=vol.Schema(
                {
                    vol.Required("house", default=options[0]["value"] if options else ""): (
                        selector.SelectSelector(
                            selector.SelectSelectorConfig(
                                options=options, mode=selector.SelectSelectorMode.DROPDOWN
                            )
                        )
                    )
                }
            ),
            errors=errors,
        )

    async def _cloud_login(self, cloud: HdlCloud, account: str, password: str) -> list[dict[str, Any]]:
        self._cloud_account = account
        self._cloud_password = password
        await cloud.async_login(account, password)
        return await cloud.async_houses()

    async def _cloud_finish(self, cloud: HdlCloud, house: dict[str, Any]) -> ConfigFlowResult:
        try:
            self._local_secret = await cloud.async_secret_for_house(house)
        except HdlCloudError as err:
            LOGGER.warning("住宅 %s 取密钥失败: %s", house.get("name"), err.code)
            return self.async_show_form(
                step_id="secret_cloud",
                data_schema=vol.Schema(
                    {
                        vol.Required(CONF_CLOUD_ACCOUNT, default=self._cloud_account): str,
                        vol.Required(CONF_CLOUD_PASSWORD): selector.TextSelector(
                            selector.TextSelectorConfig(type=selector.TextSelectorType.PASSWORD)
                        ),
                    }
                ),
                errors={"base": err.code if err.code in CLOUD_ERRORS else "cloud_no_secret"},
            )
        LOGGER.info("已从 HDL 云端取到住宅「%s」的本地密钥", house.get("name"))
        return self.async_create_entry(title=self._title(), data=self._entry_data())

    # ---------------------------------------------------------------- 组装
    def _title(self) -> str:
        assert self._info is not None
        return f"{NAME} {self._info.name} ({self._info.host})"

    def _entry_data(self) -> dict[str, Any]:
        assert self._info is not None
        entities = build_entities(self._functions, self._selected)
        scenes = build_scenes(self._scenes, self._scene_sids)
        return {
            CONF_HOST: self._info.host,
            CONF_PORT: DEFAULT_PORT,
            CONF_GW_ID: self._info.oid,
            CONF_GW_NAME: self._info.name,
            CONF_ENTITIES: entities,
            CONF_SCENES: scenes,
            CONF_POLL_INTERVAL: DEFAULT_POLL_INTERVAL,
            CONF_LOCAL_SECRET: self._local_secret,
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
                    return self.async_update_reload_and_abort(
                        entry,
                        title=f"{NAME} {info.name} ({info.host})",
                        data_updates={
                            CONF_HOST: host,
                            CONF_GW_ID: info.oid,
                            CONF_GW_NAME: info.name,
                        },
                    )

        return self.async_show_form(
            step_id="reconfigure",
            data_schema=vol.Schema({vol.Required(CONF_HOST, default=old_host or "192.168.1.150"): str}),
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
        self._cloud_account = ""
        self._cloud_password = ""
        self._cloud_client: HdlCloud | None = None
        self._houses: list[dict[str, Any]] = []

    def _merged(self) -> dict[str, Any]:
        return {**self.config_entry.data, **self.config_entry.options}

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        return self.async_show_menu(
            step_id="init",
            menu_options=["cloud", "rescan", "basic", "vad"],
            description_placeholders={
                "host": str(self.config_entry.data.get(CONF_HOST, "")),
                "count": str(len(self.config_entry.data.get(CONF_ENTITIES, []))),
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

        supported = [f for f in self._functions if platform_of_function(f)]
        scene_options = self._scene_options()
        existing = {str(i.get("sid")) for i in entry.data.get(CONF_ENTITIES, []) if i.get("sid")}
        existing_scenes = {str(s.get("sid")) for s in entry.data.get(CONF_SCENES, []) if s.get("sid")}
        new_count = len([f for f in supported if f.sid not in existing]) + len(
            [s for s in scene_options if s["value"] not in existing_scenes]
        )
        if not self._initialized:
            self._last_entities = sorted(existing)
            self._last_scenes = sorted(existing_scenes)
            self._initialized = True

        placeholders = self._placeholders(data, supported, scene_options, existing, new_count)

        if user_input is not None:
            picked, scenes = self._read_selection(user_input)
            if not picked and not scenes and not self._clearing:
                return self.async_show_form(
                    step_id="rescan",
                    data_schema=self._rescan_schema(supported, scene_options, existing, existing_scenes),
                    errors={"base": "no_selection"},
                    description_placeholders=placeholders,
                )
            entities = build_entities(self._functions, picked)
            new_data = {
                **entry.data,
                CONF_HOST: self._info.host if self._info else data.get(CONF_HOST),
                CONF_GW_ID: (self._info.oid if self._info else data.get(CONF_GW_ID)) or data.get(CONF_GW_ID),
                CONF_GW_NAME: (self._info.name if self._info else data.get(CONF_GW_NAME)) or data.get(CONF_GW_NAME),
                CONF_ENTITIES: entities,
                CONF_SCENES: build_scenes(self._scenes, scenes),
            }
            self.hass.config_entries.async_update_entry(entry, data=new_data)
            LOGGER.info(
                "已同步 HDL 功能清单：%d 个功能、%d 个场景", len(entities), len(new_data[CONF_SCENES])
            )
            return self.async_abort(reason="resync_done")

        if not supported and not scene_options:
            return self.async_abort(reason="no_functions")

        return self.async_show_menu(
            step_id="rescan",
            menu_options=list(MENU_OPTIONS),
            description_placeholders=placeholders,
        )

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
            self._last_entities = [f.sid for f in self._functions if platform_of_function(f)]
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
        supported = [f for f in self._functions if platform_of_function(f)]
        scene_options = self._scene_options()
        existing = {str(i.get("sid")) for i in entry.data.get(CONF_ENTITIES, []) if i.get("sid")}
        existing_scenes = {str(s.get("sid")) for s in entry.data.get(CONF_SCENES, []) if s.get("sid")}
        new_count = len([f for f in supported if f.sid not in existing]) + len(
            [s for s in scene_options if s["value"] not in existing_scenes]
        )
        return self.async_show_form(
            step_id="rescan",
            data_schema=self._rescan_schema(supported, scene_options, existing, existing_scenes),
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
        if self._clearing:
            names = "、".join(FIELD_TITLES[k] for k in ("entities", "scenes") if k in self._clearing)
            hint = f"已清除「{names}」：保存后剩 {n_e} 个功能、{n_s} 个场景。"
        elif self._bulk:
            hint = f"已按「{self._action}」更新勾选：现为 {n_e} 个功能、{n_s} 个场景。"
        else:
            hint = f"当前已选 {n_e} 个功能、{n_s} 个场景。"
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
        """默认带上现有勾选，label 上标出「已接入 / 新增」方便核对。"""
        options = []
        for func in sorted(supported, key=lambda f: (platform_of_function(f), f.name)):
            plat = platform_of_function(func)
            tag = "已接入" if func.sid in existing else "新增"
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
            return self.async_create_entry(data={**self.config_entry.options, **user_input})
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
    async def async_step_cloud(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """已接入的条目也能用 HDL 账号重新取一次密钥（换网关 / 密钥轮换时用）。"""
        errors: dict[str, str] = {}
        if user_input is not None:
            account = str(user_input.get(CONF_CLOUD_ACCOUNT) or "").strip()
            password = str(user_input.get(CONF_CLOUD_PASSWORD) or "")
            if not account or not password:
                errors["base"] = "cloud_need_credentials"
            else:
                try:
                    client, houses = await async_login_and_houses(self.hass, account, password)
                except HdlCloudError as err:
                    LOGGER.warning("HDL 云端登录失败: %s %s", err.code, err.message)
                    errors["base"] = err.code if err.code in CLOUD_ERRORS else "cloud_auth_failed"
                else:
                    self._cloud_account = account
                    self._cloud_password = password
                    self._cloud_client = client
                    self._houses = houses
                    if len(houses) == 1:
                        return await self._cloud_save(houses[0])
                    return await self.async_step_cloud_house()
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

    async def async_step_cloud_house(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        options = [
            selector.SelectOptionDict(value=str(h.get("id")), label=str(h.get("name")))
            for h in self._houses
        ]
        if user_input is not None:
            picked = str(user_input.get("house") or "")
            house = next((h for h in self._houses if str(h.get("id")) == picked), None)
            if house is None:
                errors["base"] = "cloud_no_home"
            else:
                return await self._cloud_save(house)
        return self.async_show_form(
            step_id="cloud_house",
            data_schema=vol.Schema(
                {
                    vol.Required("house", default=options[0]["value"] if options else ""): (
                        selector.SelectSelector(
                            selector.SelectSelectorConfig(
                                options=options, mode=selector.SelectSelectorMode.DROPDOWN
                            )
                        )
                    )
                }
            ),
            errors=errors,
        )

    async def _cloud_save(self, house: dict[str, Any]) -> ConfigFlowResult:
        client = self._cloud_client or HdlCloud(self.hass)
        try:
            secret = await client.async_secret_for_house(house)
        except HdlCloudError as err:
            LOGGER.warning("住宅 %s 取密钥失败: %s", house.get("name"), err.code)
            return self._cloud_form({"base": err.code if err.code in CLOUD_ERRORS else "cloud_no_secret"})
        LOGGER.info("已从 HDL 云端取到住宅「%s」的本地密钥", house.get("name"))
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
            oid = _norm_hex(user_input.get(CONF_VAD_OID) or DEFAULT_VAD_OID)
            secret = str(user_input.get(CONF_VAD_SECRET) or "").strip()
            mac_key = str(user_input.get(CONF_VAD_MAC_KEY) or "").strip()
            entities = [str(e) for e in (user_input.get(CONF_VAD_ENTITIES) or [])]

            # 设备 mac 是平台登记的 16 位十六进制（网关自身 mac 就是 16 位），
            # 填了就必须合法，避免关着开关时把错值静默存进 options
            if mac and len(mac) != 16:
                errors[CONF_VAD_MAC] = "vad_mac"
            if len(oid) != 16:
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
                             default=str(merged.get(CONF_VAD_OID) or DEFAULT_VAD_OID)):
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
                "hint": "secret 与 macKey 填一个即可；被拒时会自动尝试另一种口径",
            },
        )


def _norm_hex(value: str) -> str:
    """把 mac / oid 归一成小写纯 hex（容忍冒号、横线、大写）。"""
    return "".join(ch for ch in str(value).lower() if ch in "0123456789abcdef")
