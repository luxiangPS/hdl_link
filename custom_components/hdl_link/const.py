"""HDL LINK 集成常量：主题索引、SPK 类型映射与实体属性键。"""

from __future__ import annotations

from typing import Final

DOMAIN: Final = "hdl_link"
NAME: Final = "HDL LINK"
MANUFACTURER: Final = "HDL（河东科技）"

#: 取消勾选时被停用的实体都打这个标签：既能和用户自己停用的区分开，
#: 也是「还留着落位、等着勾回来」的判据
RETIRED_LABEL: Final = "hdl_link-retired"

# ------------------------------------------------------------------ 配置键
CONF_HOST: Final = "host"
CONF_PORT: Final = "port"
CONF_HOME_ID: Final = "home_id"      # 云端住宅 id，网关自己被分配的住宅
CONF_GW_ID: Final = "gw_id"          # 网关 oid，LINK topic 中的 ${gw_id}
CONF_GW_NAME: Final = "gw_name"
#: 用户自己起的备注名，用来在同网段多台网关里区分（不影响实体命名）
CONF_GW_NOTE: Final = "gw_note"
CONF_ENTITIES: Final = "entities"    # [{"sid","spk","oid","name"}]
CONF_SCENES: Final = "scenes"        # [{"sid","name"}]
CONF_POLL_INTERVAL: Final = "poll_interval"
CONF_LOCAL_SECRET: Final = "local_secret"   # 可选：网关本地加密密钥，用于解析实时上报

# ---------------------------------------------------------------- 无驱动反向控制
# 把 HA 实体伪装成一台 LINK 本地三方设备（A 设备），Studio / App / 面板可控
CONF_VAD_ENABLED: Final = "vad_enabled"
CONF_VAD_DEVICE_NAME: Final = "vad_device_name"
CONF_VAD_MAC: Final = "vad_mac"           # 平台登记的 mac
CONF_VAD_SECRET: Final = "vad_secret"     # 平台登记的 secret（用于算 mac_key）
CONF_VAD_MAC_KEY: Final = "vad_mac_key"   # 可直接填平台给的 mac_key，留空则由 secret 算
CONF_VAD_OID: Final = "vad_oid"           # 留空则由设备 mac 派生，保证每台 HA 唯一
CONF_VAD_ENTITIES: Final = "vad_entities"  # 要暴露的 HA entity_id 列表

DEFAULT_PORT: Final = 8586
UDP_SEARCH_PORT: Final = 8585           # 本地搜索（广播）端口
# 秒；默认 0 = 不轮询，状态完全依赖网关主动上报（登录时已自动取得本地密钥）
DEFAULT_POLL_INTERVAL: Final = 0
MIN_POLL_INTERVAL: Final = 0           # 0 = 关闭轮询，只靠主动上报（需配本地密钥）
MAX_POLL_INTERVAL: Final = 120

# ------------------------------------------------------------------ LINK 主题
TOPIC_GATEWAY_SEARCH: Final = "/user/all/custom/gateway/search"
TOPIC_GATEWAY_GET: Final = "/user/{gw}/custom/gateway/get"
TOPIC_HEARTBEAT: Final = "/user/{gw}/custom/gateway/heartbeat"
TOPIC_DEVICE_LIST: Final = "/user/{gw}/custom/device/list/get"
TOPIC_FUNCTION_LIST: Final = "/user/{gw}/custom/function/list/get"
TOPIC_FUNCTION_ATTR: Final = "/user/{gw}/custom/function/attribute/get"
TOPIC_ROOM_LIST: Final = "/user/{gw}/custom/room/list/get"
#: 房间与功能/场景的绑定关系（按房间 uid 批量取），用来把设备放进正确的房间
TOPIC_ROOM_BIND: Final = "/user/{gw}/custom/room/bind/list/get"
TOPIC_SCENE_LIST: Final = "/user/{gw}/custom/scene/list/get"
TOPIC_SCENE_ADD: Final = "/user/{gw}/custom/scene/add"
TOPIC_SCENE_DELETE: Final = "/user/{gw}/custom/scene/delete"
TOPIC_SCENE_EXECUTE: Final = "/user/{gw}/custom/scene/execute"
TOPIC_PROPERTY_READ: Final = "/base/{gw}/thing/property/read"
TOPIC_PROPERTY_DOWN: Final = "/base/{gw}/thing/property/down"
# 上行属性上报：网关只认这条主题判定功能点在线（实测：上报后 online=true、status 有值）
TOPIC_PROPERTY_UP: Final = "/base/{gw}/thing/property/up"

# ------------------------------------------------------------------ 类型映射
# spk -> (平台, 展示名)
SPK_PLATFORM: Final[dict[str, tuple[str, str]]] = {
    # 照明（spk 与属性定义对齐网关固件 linkSpkAttributes.json）
    "light.switch": ("light", "开关灯"),
    "light.dimming": ("light", "调光灯"),
    "light.cct": ("light", "色温灯"),
    "light.rgb": ("light", "RGB 灯"),
    "light.rgbw": ("light", "RGBW 灯"),
    "light.rgbcw": ("light", "RGBCW 灯"),
    "light.rgbwaf": ("light", "RGBWAF 灯"),
    "light.rgbwy": ("light", "RGBWY 灯"),
    "light.rgbw.jinmao": ("light", "RGBW 灯（金茂）"),
    "light.xy": ("light", "XY 彩灯"),
    # 开关 / 插座 / 继电器触点
    "panel.socket": ("switch", "插座"),
    "other.common": ("switch", "通用开关"),
    # 传感器
    "sensor.temperature": ("sensor", "温度"),
    "sensor.humidity": ("sensor", "湿度"),
    "sensor.light": ("sensor", "照度"),
    "sensor.co2": ("sensor", "CO₂"),
    "sensor.pm25": ("sensor", "PM2.5"),
    "sensor.pm10": ("sensor", "PM10"),
    "sensor.tvoc": ("sensor", "TVOC"),
    # 空气质量一体机（一个功能点带 温度/湿度/CO₂/PM2.5/TVOC）
    "sensor.environment.hailin": ("sensor", "空气质量"),
    # 二元传感器
    "sensor.pir": ("binary_sensor", "人体感应"),
    "sensor.pir_hold": ("binary_sensor", "人体存在"),
    "sensor.megahealth": ("binary_sensor", "人体存在（毫米波）"),
    "sensor.hdl_mmw_pose": ("binary_sensor", "人体存在（毫米波）"),
    "sensor.doorwindow": ("binary_sensor", "门磁"),
    "sensor.smoke": ("binary_sensor", "烟雾"),
    "sensor.gas": ("binary_sensor", "燃气"),
    "sensor.water": ("binary_sensor", "水浸"),
    "sensor.help": ("binary_sensor", "紧急求助"),
    "sensor.dryContact": ("binary_sensor", "干接点"),
    # 窗帘（spk 与属性定义对齐网关固件 linkSpkAttributes.json）
    "curtain.shades": ("cover", "百叶帘"),
    "curtain.dream": ("cover", "开合帘（梦幻帘）"),
    "curtain.roller": ("cover", "卷帘"),
    "curtain.trietex": ("cover", "开合帘"),
    "curtain.switch": ("cover", "开关停窗帘"),
    # 暖通
    "hvac.ac": ("climate", "空调"),
    "hvac.cac": ("climate", "中央空调"),
    "hvac.floorHeat": ("climate", "地暖"),
    "hvac.fan": ("fan", "风机"),
    "hvac.fan.tuya_ef101": ("fan", "风机（涂鸦）"),
    "hvac.airFresh": ("fan", "新风"),
    "hvac.airFresh.jinmao": ("fan", "新风（金茂）"),
    "hvac.air.tuya_epi345": ("fan", "空气净化（涂鸦）"),
}

# 缺少上表条目时按前缀兜底
SPK_PREFIX_PLATFORM: Final[dict[str, str]] = {
    "light.": "light",
    "panel.": "switch",
    "other.": "switch",
    "sensor.": "sensor",
    "curtain.": "cover",
    "hvac.": "climate",
}

PLATFORM_TITLES: Final[dict[str, str]] = {
    "light": "照明",
    "switch": "开关 / 插座",
    "sensor": "数值传感器",
    "binary_sensor": "二元传感器",
    "cover": "窗帘",
    "climate": "暖通",
    "fan": "风机 / 新风",
    "button": "场景",
}

# ------------------------------------------------------------------ 属性键
KEY_ON_OFF: Final = "on_off"
KEY_DELAY: Final = "delay"
KEY_CURRENT: Final = "current"
KEY_BRIGHTNESS: Final = "brightness"
KEY_COLOR_TEMP: Final = "color_temp"
KEY_CCT: Final = "cct"
KEY_RGB: Final = "rgb"
KEY_RGBW: Final = "rgbw"
KEY_RGBCW: Final = "rgbcw"
KEY_XY: Final = "xy"
KEY_COLORFUL: Final = "colorful"
KEY_FADE_TIME: Final = "fade_time"
KEY_POSITION: Final = "position"
KEY_PERCENT: Final = "percent"
KEY_ANGLE: Final = "angle"

# 窗帘：具备位置百分比（percent 0-100）的 spk
COVER_POSITION_SPKS: Final = (
    "curtain.shades",
    "curtain.dream",
    "curtain.roller",
    "curtain.trietex",
)
# 窗帘：具备叶片角度（angle 0 ~ -360）的 spk
COVER_TILT_SPKS: Final = ("curtain.shades",)
# 窗帘：只有开/关/停三态
COVER_SWITCH_SPKS: Final = ("curtain.switch",)

# 灯：spk -> HA 的色彩模式集合（字符串，避免 const 依赖 HA 组件）
# onoff / brightness / color_temp / rgb / rgbw / rgbww / xy
LIGHT_COLOR_MODES: Final[dict[str, tuple[str, ...]]] = {
    "light.switch": ("onoff",),
    "light.dimming": ("brightness",),
    "light.cct": ("color_temp",),
    "light.rgb": ("rgb",),
    # 真机 rgbw / rgbcw 的属性表里都带 cct(2700-6500)，色温是独立可写键，
    # 不暴露出去的话 HA 只能调颜色、调不了色温
    "light.rgbw": ("rgbw", "color_temp"),
    "light.rgbw.jinmao": ("rgbw",),
    "light.rgbwaf": ("rgbw",),
    "light.rgbwy": ("rgbw",),
    "light.rgbcw": ("rgbww", "color_temp"),
    "light.xy": ("xy",),
}

# 支持亮度调节的灯（brightness 0-100%）
LIGHT_BRIGHTNESS_SPKS: Final = (
    "light.dimming",
    "light.cct",
    "light.rgb",
    "light.rgbw",
    "light.rgbw.jinmao",
    "light.rgbwaf",
    "light.rgbwy",
    "light.rgbcw",
    "light.xy",
)

# 兼容旧名
LIGHT_DIMMING_SPKS: Final = LIGHT_BRIGHTNESS_SPKS

# 各 spk 的状态键 -> 含义
SENSOR_KEYS: Final[dict[str, tuple[str, str, str | None]]] = {
    # spk: (属性键候选, HA device_class, 单位)
    "sensor.temperature": ("temperature", "temperature", "°C"),
    "sensor.humidity": ("humidity", "humidity", "%"),
    "sensor.light": ("illuminance", "illuminance", "lx"),
    "sensor.co2": ("co2", "carbon_dioxide", "ppm"),
    "sensor.pm25": ("pm25", "pm25", "µg/m³"),
    "sensor.pm10": ("pm10", "pm10", "µg/m³"),
    "sensor.tvoc": ("tvoc", None, "µg/m³"),
}

#: 一个功能点带多个数值属性的（一体式空气质量）
MULTI_SENSOR_KEYS: Final[dict[str, tuple[tuple[str, str, str | None, str], ...]]] = {
    "sensor.environment.hailin": (
        ("temperature", "temperature", "°C", "温度"),
        ("humidity", "humidity", "%", "湿度"),
        ("co2", "carbon_dioxide", "ppm", "CO₂"),
        ("pm25", "pm25", "µg/m³", "PM2.5"),
        ("tvoc", None, "µg/m³", "TVOC"),
    ),
}

#: 挂在二元传感器功能点上的附加数值实体（毫米波人体存在带照度）
EXTRA_SENSOR_KEYS: Final[dict[str, tuple[tuple[str, str, str | None, str], ...]]] = {
    "sensor.hdl_mmw_pose": (("lux", "illuminance", "lx", "照度"),),
}

BINARY_SENSOR_KEYS: Final[dict[str, tuple[str, str]]] = {
    # spk: (属性键候选, HA device_class)
    "sensor.pir": ("people_status", "motion"),
    "sensor.pir_hold": ("people_status", "occupancy"),
    "sensor.hdl_mmw_pose": ("people_status", "occupancy"),
    "sensor.megahealth": ("people_status", "occupancy"),
    "sensor.doorwindow": ("door_status", "door"),
    "sensor.smoke": ("smoke_status", "smoke"),
    "sensor.gas": ("gas_status", "gas"),
    "sensor.water": ("water_status", "moisture"),
    "sensor.help": ("help_status", "problem"),
    "sensor.dryContact": ("contact_status", None),
}

LIGHT_DIMMING_SPKS: Final = LIGHT_BRIGHTNESS_SPKS

# 系统 / 诊断类集成：它们产出的实体不是用户想接进 HDL 的真实设备
SYSTEM_INTEGRATIONS: Final[frozenset[str]] = frozenset(
    {
        "sun",
        "backup",
        "hassio",
        "supervisor",
        "analytics",
        "energy",
        "recorder",
        "history",
        "logbook",
        "updater",
        "update",
        "met",
        "cloud",
        "systemmonitor",
        "mobile_app",
        "repairs",
        "trace",
        "homeassistant",
        "hacs",
        "tailscale",
    }
)


ON_VALUES: Final = ("on", "true", "1", "open", "active")
READ_BATCH: Final = 40        # 单次 property/read 携带的 sid 上限
CONNECT_TIMEOUT: Final = 12
SCAN_CONCURRENCY: Final = 64  # 网段扫描并发
SCAN_TIMEOUT: Final = 2.0     # 单机探测超时（跨 NAT / 跨网段时需要更宽裕）

