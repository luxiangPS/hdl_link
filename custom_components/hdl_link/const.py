

from __future__ import annotations

from typing import Final

DOMAIN: Final = "hdl_link"
NAME: Final = "HDL LINK"
MANUFACTURER: Final = "HDL（河东科技）"


RETIRED_LABEL: Final = "hdl_link-retired"


CONF_HOST: Final = "host"
CONF_PORT: Final = "port"
CONF_HOME_ID: Final = "home_id"
CONF_GW_ID: Final = "gw_id"
CONF_GW_NAME: Final = "gw_name"

CONF_GW_NOTE: Final = "gw_note"
CONF_ENTITIES: Final = "entities"
CONF_SCENES: Final = "scenes"
CONF_POLL_INTERVAL: Final = "poll_interval"
CONF_LOCAL_SECRET: Final = "local_secret"


CONF_VAD_ENABLED: Final = "vad_enabled"
CONF_VAD_DEVICE_NAME: Final = "vad_device_name"
CONF_VAD_MAC: Final = "vad_mac"
CONF_VAD_SECRET: Final = "vad_secret"
CONF_VAD_MAC_KEY: Final = "vad_mac_key"
CONF_VAD_OID: Final = "vad_oid"
CONF_VAD_ENTITIES: Final = "vad_entities"

DEFAULT_PORT: Final = 8586
UDP_SEARCH_PORT: Final = 8585

DEFAULT_POLL_INTERVAL: Final = 0
MIN_POLL_INTERVAL: Final = 0
MAX_POLL_INTERVAL: Final = 120


TOPIC_GATEWAY_SEARCH: Final = "/user/all/custom/gateway/search"
TOPIC_GATEWAY_GET: Final = "/user/{gw}/custom/gateway/get"
TOPIC_HEARTBEAT: Final = "/user/{gw}/custom/gateway/heartbeat"
TOPIC_DEVICE_LIST: Final = "/user/{gw}/custom/device/list/get"
TOPIC_FUNCTION_LIST: Final = "/user/{gw}/custom/function/list/get"
TOPIC_FUNCTION_ATTR: Final = "/user/{gw}/custom/function/attribute/get"
TOPIC_ROOM_LIST: Final = "/user/{gw}/custom/room/list/get"

TOPIC_ROOM_BIND: Final = "/user/{gw}/custom/room/bind/list/get"
TOPIC_SCENE_LIST: Final = "/user/{gw}/custom/scene/list/get"
TOPIC_SCENE_ADD: Final = "/user/{gw}/custom/scene/add"
TOPIC_SCENE_DELETE: Final = "/user/{gw}/custom/scene/delete"
TOPIC_SCENE_EXECUTE: Final = "/user/{gw}/custom/scene/execute"
TOPIC_PROPERTY_READ: Final = "/base/{gw}/thing/property/read"
TOPIC_PROPERTY_DOWN: Final = "/base/{gw}/thing/property/down"

TOPIC_PROPERTY_UP: Final = "/base/{gw}/thing/property/up"


SPK_PLATFORM: Final[dict[str, tuple[str, str]]] = {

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

    "panel.socket": ("switch", "插座"),
    "other.common": ("switch", "通用开关"),

    "sensor.temperature": ("sensor", "温度"),
    "sensor.humidity": ("sensor", "湿度"),
    "sensor.light": ("sensor", "照度"),
    "sensor.co2": ("sensor", "CO₂"),
    "sensor.pm25": ("sensor", "PM2.5"),
    "sensor.pm10": ("sensor", "PM10"),
    "sensor.tvoc": ("sensor", "TVOC"),

    "sensor.environment.hailin": ("sensor", "空气质量"),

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

    "curtain.shades": ("cover", "百叶帘"),
    "curtain.dream": ("cover", "开合帘（梦幻帘）"),
    "curtain.roller": ("cover", "卷帘"),
    "curtain.trietex": ("cover", "开合帘"),
    "curtain.switch": ("cover", "开关停窗帘"),

    "hvac.ac": ("climate", "空调"),
    "hvac.cac": ("climate", "中央空调"),
    "hvac.floorHeat": ("climate", "地暖"),
    "hvac.fan": ("fan", "风机"),
    "hvac.fan.tuya_ef101": ("fan", "风机（涂鸦）"),
    "hvac.airFresh": ("fan", "新风"),
    "hvac.airFresh.jinmao": ("fan", "新风（金茂）"),
    "hvac.air.tuya_epi345": ("fan", "空气净化（涂鸦）"),
}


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


COVER_POSITION_SPKS: Final = (
    "curtain.shades",
    "curtain.dream",
    "curtain.roller",
    "curtain.trietex",
)

COVER_TILT_SPKS: Final = ("curtain.shades",)

COVER_SWITCH_SPKS: Final = ("curtain.switch",)


LIGHT_COLOR_MODES: Final[dict[str, tuple[str, ...]]] = {
    "light.switch": ("onoff",),
    "light.dimming": ("brightness",),
    "light.cct": ("color_temp",),
    "light.rgb": ("rgb",),


    "light.rgbw": ("rgbw", "color_temp"),
    "light.rgbw.jinmao": ("rgbw",),
    "light.rgbwaf": ("rgbw",),
    "light.rgbwy": ("rgbw",),
    "light.rgbcw": ("rgbww", "color_temp"),
    "light.xy": ("xy",),
}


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


LIGHT_DIMMING_SPKS: Final = LIGHT_BRIGHTNESS_SPKS


SENSOR_KEYS: Final[dict[str, tuple[str, str, str | None]]] = {

    "sensor.temperature": ("temperature", "temperature", "°C"),
    "sensor.humidity": ("humidity", "humidity", "%"),
    "sensor.light": ("illuminance", "illuminance", "lx"),
    "sensor.co2": ("co2", "carbon_dioxide", "ppm"),
    "sensor.pm25": ("pm25", "pm25", "µg/m³"),
    "sensor.pm10": ("pm10", "pm10", "µg/m³"),
    "sensor.tvoc": ("tvoc", None, "µg/m³"),
}


MULTI_SENSOR_KEYS: Final[dict[str, tuple[tuple[str, str, str | None, str], ...]]] = {
    "sensor.environment.hailin": (
        ("temperature", "temperature", "°C", "温度"),
        ("humidity", "humidity", "%", "湿度"),
        ("co2", "carbon_dioxide", "ppm", "CO₂"),
        ("pm25", "pm25", "µg/m³", "PM2.5"),
        ("tvoc", None, "µg/m³", "TVOC"),
    ),
}


EXTRA_SENSOR_KEYS: Final[dict[str, tuple[tuple[str, str, str | None, str], ...]]] = {
    "sensor.hdl_mmw_pose": (("lux", "illuminance", "lx", "照度"),),
}

BINARY_SENSOR_KEYS: Final[dict[str, tuple[str, str]]] = {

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
READ_BATCH: Final = 40
CONNECT_TIMEOUT: Final = 12
SCAN_CONCURRENCY: Final = 64
SCAN_TIMEOUT: Final = 2.0
