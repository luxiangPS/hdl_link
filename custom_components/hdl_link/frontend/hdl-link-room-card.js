/* HDL LINK 空间视图
 *
 * 一个模块同时提供两种形态：
 *   hdl-link-room-card    Lovelace 卡片，可拖进任意面板
 *   hdl-link-room-panel   侧边栏全屏视图
 *
 * 数据是「楼层 → 房间 → 设备」三层：一层里多个房间并排铺开，
 * 顶部切楼层；设备从左侧设备库拖进房间，房间内直接拖动调整位置。
 * Three.js 走同目录 vendor 本地加载，不依赖外网。
 */

import * as THREE from './vendor/three.module.min.js';

const WS_GET = 'hdl_link/spatial/get';
const WS_SET = 'hdl_link/spatial/set';
const WS_TEMPLATE = 'hdl_link/spatial/template';
const WS_FLOOR = 'hdl_link/spatial/floor';
const WS_ROOM = 'hdl_link/spatial/room';
const WS_LAYOUT_EXPORT = 'hdl_link/spatial/layout/export';
const WS_LAYOUT_IMPORT = 'hdl_link/spatial/layout/import';

// 进房间的优先顺序：先空间里真有实体的设备，通道按键这类排最后
const DEVICE_PRIORITY = {
  light: 0,
  climate: 1,
  cover: 2,
  fan: 3,
  media_player: 4,
  sensor: 5,
  binary_sensor: 6,
  switch: 7,
  button: 8,
};
const ROOM_CAP = 40;

// 判断「网关是不是掉线」时只认这些有状态语义的域；
// button / scene 执行完不留状态、永远 unknown，拿它们当依据会把在线网关判成离线
const STATEFUL_DOMAIN = /^(?:light|switch|climate|cover|fan|media_player|lock|vacuum|humidifier|water_heater|valve)\./;

// 「通道 01」「通用开关号-100」这类是网关自己编的号，不是人起的名字：
// 只看数字结尾 + 通用词打头的就算自动编号，用来做「只显示已命名设备」的筛选
const AUTO_NAME_RE = /^(?:通道|通用开关号|开关号|开关|按键|场景|回路|服务灯|灯光|灯|显示|按钮|传感器)\s*[-_#]?\s*\d+$/;
const isNamedDevice = (name) => {
  const s = String(name || '').trim();
  if (!s) return false;
  if (!/\d/.test(s)) return true; // 名里没有数字，基本是人自己起的
  return !AUTO_NAME_RE.test(s);
};

// 墙体配色：朝房间那面是暖白乳胶漆，朝外那面稍暗，墙顶压一条浅色收边
const WALL_IN_HEX = 0xe2dbcd;
const WALL_OUT_HEX = 0xd5cfc4;
const WALL_SIDE_HEX = 0xc6c0b4;
const WALL_TOP_HEX = 0xf1eee7;

const SURFACE_OF_DOMAIN = {
  light: 'ceiling',
  fan: 'ceiling',
  climate: 'wall',
  switch: 'wall',
  button: 'wall',
  sensor: 'wall',
  binary_sensor: 'wall',
  media_player: 'wall',
  cover: 'left',
};

const TEMPLATES = [
  { id: '1b1l', label: '一房一厅' },
  { id: '2b1l', label: '两房一厅' },
  { id: '3b2l', label: '三房两厅' },
  { id: 'custom', label: '自定义' },
];

const CSS = `
:host { display: block; }
  .wrap {
    position: relative; width: 100%; height: 100%; overflow: hidden;
    border-radius: var(--ha-card-border-radius, 14px);
    background: linear-gradient(180deg, var(--ui-bg1) 0%, var(--ui-bg2) 60%, var(--ui-bg3) 100%);
    background-color: #eef1f3;
    color: var(--ui-fg); font-family: var(--ha-font-family-body, -apple-system, "PingFang SC", sans-serif);
    -webkit-font-smoothing: antialiased;
  }
  .scene { position: absolute; inset: 0; }
  .scene canvas { display: block; width: 100% !important; height: 100% !important; }
  /* 暗场四周的径向渐隐：屏幕边缘压到近黑，视线自然收到房子上，
     这一层是 CSS 画的，不吃 GPU 也不进渲染管线 */
  .wrap.neon .scene::after {
    content: ''; position: absolute; inset: 0; pointer-events: none;
    background:
      radial-gradient(115% 85% at 50% 45%, transparent 34%, rgba(4,8,14,.42) 72%, rgba(2,4,9,.78) 100%);
  }
  .labels { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
  /* 拖动视角时名字先淡出：跟着 60 帧重排几十个标签比渲染本身还贵 */
  .labels.dragging .lbl { opacity: 0 !important; transition: opacity .08s; }
  /* 平面图里房名兼作"搬整间"的把手：只有它恢复指针事件，其余名字照旧穿透。
     房间里常被家具和设备占满，靠点地板抓不到整间房，抓名字才找得到落点 */
  .labels.plan .lbl.room { pointer-events: auto; cursor: grab; }
  .labels.plan .lbl.room:hover {
    background: color-mix(in srgb, var(--ui-cool) 26%, var(--ui-glass-strong));
    border-color: color-mix(in srgb, var(--ui-cool) 60%, transparent);
    color: var(--ui-ink-strong);
  }
  .labels.plan .lbl.room:active { cursor: grabbing; }

  .lbl {
    position: absolute; left: 0; top: 0; padding: 3px 9px; border-radius: 999px;
    font-size: 11px; white-space: nowrap; transition: opacity .25s, border-color .25s, color .25s;
    background: var(--ui-glass); border: 1px solid var(--ui-brd2);
    color: var(--ui-ink); box-shadow: 0 1px 4px var(--ui-shadow);
    /* 标签每帧都在改 transform：提到独立合成层，避免整页重排 */
    will-change: transform, opacity; backface-visibility: hidden;
  }
  .lbl.on { border-color: color-mix(in srgb, var(--ui-warm) 55%, transparent); color: var(--ui-accent); }
  .lbl.sel { border-color: color-mix(in srgb, #3a78b4 70%, transparent); color: var(--ui-cool); }
  /* 房名做成"水印角标"：去掉胶囊边框、拉宽字距，压在家具上也只是一行淡字，
     不再和设备气泡抢注意力；只有选中房间时才亮起来并带出尺寸 */
  .lbl.room {
    background: color-mix(in srgb, var(--ui-glass) 64%, transparent);
    border: 1px solid transparent; border-radius: 5px;
    color: var(--ui-ink2); font-size: 10.5px; font-weight: 600;
    letter-spacing: .2em; padding: 2px 6px 2px 8px;
    box-shadow: 0 1px 3px var(--ui-shadow); backdrop-filter: blur(3px);
  }
  .lbl.room.sel {
    background: color-mix(in srgb, var(--ui-warm) 20%, var(--ui-glass));
    border-color: color-mix(in srgb, var(--ui-warm) 40%, transparent);
    color: var(--ui-accent);
  }
  /* 整宅图上每块平面的抬头：楼层名 + 房间数，比房名大一级，
     让"这张图是几层拼起来的"一眼看得出来 */
  .lbl.ftag {
    display: flex; align-items: baseline; gap: 6px; white-space: nowrap;
    background: color-mix(in srgb, var(--ui-cool) 22%, var(--ui-glass-strong));
    border: 1px solid color-mix(in srgb, var(--ui-cool) 62%, transparent);
    border-radius: 999px; padding: 3px 12px;
    box-shadow: 0 4px 16px var(--ui-shadow), 0 0 0 1px color-mix(in srgb, var(--ui-cool) 18%, transparent) inset;
    backdrop-filter: blur(6px);
    color: var(--ui-ink-strong); font-size: 11.5px; letter-spacing: .04em;
    pointer-events: none;
  }
  .lbl.ftag b { font-weight: 700; }
  .lbl.ftag i { font-style: normal; font-size: 10px; color: var(--ui-ink2); }
  /* 右侧面板一开，整宅的楼层浮标就让开：两层浮标压在面板下面只会互相打架 */
  .wrap.sided .lbl.ftag { visibility: hidden; }
  /* 悬停/选中才浮出来的设备气泡：比常驻标签更亮、更厚一点 */
  .lbl.hov {
    z-index: 3; font-size: 11.5px; padding: 4px 11px;
    background: var(--ui-glass-strong);
    box-shadow: 0 6px 20px var(--ui-shadow-strong);
  }
  .lbl.dim {
    font-size: 10px; color: var(--ui-ink2); padding: 1px 7px; letter-spacing: .04em;
    background: var(--ui-glass); border: 1px solid var(--ui-brd3);
    opacity: 0; pointer-events: none;
  }
  .lbl.dim.on { opacity: 1; }
  /* 平面图里设备名换成小字签：一屏几十个名字也要读得开，又不把图纸铺满 */
  .lbl.plan {
    padding: 1px 6px; font-size: 10px; letter-spacing: .01em; border-radius: 5px;
    background: color-mix(in srgb, var(--ui-glass) 90%, transparent);
    box-shadow: 0 1px 3px var(--ui-shadow);
  }
  .lbl.plan.on {
    background: color-mix(in srgb, var(--ui-warm) 22%, var(--ui-glass));
    border-color: color-mix(in srgb, var(--ui-warm) 55%, transparent);
  }

  .hud { position: absolute; left: 18px; top: 14px; pointer-events: none; max-width: calc(100% - 220px); }
  .title { font-size: 13px; font-weight: 650; letter-spacing: .08em; color: var(--ui-ink-strong); }
  .title span { color: var(--ui-accent); font-weight: 500; letter-spacing: .1em; }
  .meta { font-size: 11px; color: var(--ui-ink-mute); margin-top: 3px; letter-spacing: .02em; }

  .floors { display: flex; gap: 6px; margin-top: 9px; pointer-events: auto; }
  .ftab {
    font-size: 11px; padding: 3px 10px; border-radius: 8px; cursor: pointer;
    color: var(--ui-ink2); background: var(--ui-glass-soft); border: 1px solid var(--ui-brd);
    transition: .18s; box-shadow: 0 1px 3px var(--ui-shadow);
  }
  .ftab:hover { color: var(--ui-accent); border-color: color-mix(in srgb, var(--ui-warm) 45%, transparent); }
  .ftab.active { color: #fff; background: linear-gradient(180deg, var(--ui-accent), color-mix(in srgb, var(--ui-accent) 72%, #000)); border-color: transparent; font-weight: 600; }
  .ftab.add { border-style: dashed; }
  /* 「整宅」不是某一层，用另一套配色，和楼层标签一眼分开 */
  .ftab.all { color: var(--ui-cool); border-color: color-mix(in srgb, #4a96b2 42%, transparent); }
  .ftab.all.active { color: #fff; background: linear-gradient(180deg, var(--ui-cool), color-mix(in srgb, var(--ui-cool) 72%, #000)); border-color: transparent; font-weight: 600; }
  /* 多网关多住宅时的空间选择：只有一个空间时不出现 */
  .ftab.site {
    appearance: none; -webkit-appearance: none; max-width: 190px; padding-right: 24px;
    text-overflow: ellipsis; background-color: var(--ui-glass-soft);
    background-image: linear-gradient(45deg, transparent 50%, var(--ui-ink-mute) 50%),
      linear-gradient(135deg, var(--ui-ink-mute) 50%, transparent 50%);
    background-position: calc(100% - 13px) center, calc(100% - 8px) center;
    background-size: 5px 5px, 5px 5px; background-repeat: no-repeat;
    color: var(--ui-ink2);
  }
  .ftab.site option { color: #fff; background: #16202b; }

  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; pointer-events: auto; }
  .chip { font-size: 11px; padding: 3px 8px; border-radius: 7px; color: var(--ui-ink2);
    background: var(--ui-glass-soft); border: 1px solid var(--ui-brd); }
  .chip.on { color: var(--ui-accent); border-color: color-mix(in srgb, var(--ui-warm) 45%, transparent); background: var(--ui-accent-soft); }
  .chip.cool.on { color: var(--ui-cool); border-color: color-mix(in srgb, #4a96b2 45%, transparent); background: var(--ui-cool-soft); }
  .chip.more { color: var(--ui-ink-dim); border-style: dashed; cursor: pointer; }
  .chip.more:hover { color: var(--ui-accent); border-color: color-mix(in srgb, var(--ui-warm) 50%, transparent); }

  .tools { position: absolute; right: 16px; top: 14px; display: flex; gap: 8px; }
  .btn { font-size: 11.5px; padding: 6px 11px; border-radius: 8px; cursor: pointer;
    color: var(--ui-ink); background: var(--ui-glass-soft); border: 1px solid var(--ui-brd2);
    transition: .18s; user-select: none; box-shadow: 0 1px 4px var(--ui-shadow); }
  .btn:hover { color: var(--ui-accent); border-color: color-mix(in srgb, var(--ui-warm) 45%, transparent); }
  .btn.active { color: #fff; background: linear-gradient(180deg, var(--ui-accent), color-mix(in srgb, var(--ui-accent) 72%, #000)); border-color: transparent; font-weight: 600; }
  .btn.warm.active { background: linear-gradient(180deg,#e8a86a,#cf8144); }
  /* 筛选按钮是"状态显示"，用淡底区分，别和 3D/平面的分段开关抢眼 */
  .btn.nameBtn.active {
    color: var(--ui-accent); font-weight: 600;
    background: color-mix(in srgb, var(--ui-warm) 16%, var(--ui-glass));
    border-color: color-mix(in srgb, var(--ui-warm) 50%, transparent);
  }

  /* 模式开关：查看 / 设计 */
  .seg {
    display: flex; padding: 2px; border-radius: 9px; gap: 2px;
    background: var(--ui-glass-soft); border: 1px solid var(--ui-brd2);
    box-shadow: 0 1px 4px var(--ui-shadow);
  }
  .seg i {
    font-style: normal; font-size: 11.5px; padding: 4px 10px; border-radius: 7px;
    color: var(--ui-ink2); cursor: pointer; transition: .16s; user-select: none;
  }
  .seg i:hover { color: var(--ui-accent); }
  .seg i.on { color: #fff; background: linear-gradient(180deg, var(--ui-accent), color-mix(in srgb, var(--ui-accent) 72%, #000)); font-weight: 600; }

  .net {
    display: none; margin-top: 7px; font-size: 10.5px; color: var(--ui-accent);
    background: var(--ui-accent-soft); border: 1px solid color-mix(in srgb, var(--ui-warm) 35%, transparent);
    border-radius: 7px; padding: 2px 8px; width: fit-content;
  }
  .net.on { display: block; }

  /* 右侧面板：房间 / 设备 / 选中设备详情都收在这一块里，不再左右各飘一个浮层 */
  .side {
    position: absolute; right: 14px; top: 114px; bottom: 54px; width: 262px;
    padding: 9px 10px 10px;
    background: var(--ui-glass);
    border: 1px solid var(--ui-brd); border-radius: 12px;
    box-shadow: 0 12px 34px var(--ui-shadow-strong);
    transform: translateX(118%); transition: transform .26s cubic-bezier(.4,0,.2,1);
    display: flex; flex-direction: column; z-index: 7;
  }
  .side.on { transform: translateX(0); }
  .stabs { display: flex; align-items: center; gap: 4px; }
  .stabs i {
    font-style: normal; font-size: 11px; padding: 4px 9px; border-radius: 7px; cursor: pointer;
    color: var(--ui-ink2); border: 1px solid transparent;
  }
  .stabs i.on { color: #fff; background: linear-gradient(180deg, var(--ui-accent), color-mix(in srgb, var(--ui-accent) 72%, #000)); font-weight: 600; }
  .stabs .cnt { margin-left: auto; font-size: 10.5px; color: var(--ui-accent); }
  .stabs .sclose { font-size: 14px; color: var(--ui-ink-dim); cursor: pointer; padding: 0 3px; line-height: 1; margin-left: 8px; }
  .stabs .sclose:hover { color: var(--ui-accent); }
  /* 面板展开时让开左上角的设备筛选条，避免半截被压住 */
  .wrap.sided .chips { opacity: 0; visibility: hidden; }
  .spane { display: none; flex: 1; min-height: 0; flex-direction: column; padding-top: 8px; }
  .spane.on { display: flex; }

  .rlist { flex: 1; overflow-y: auto; padding-right: 2px; }
  .rlist::-webkit-scrollbar { width: 5px; }
  .rlist::-webkit-scrollbar-thumb { background: var(--ui-scroll); border-radius: 3px; }
  .ritem {
    border: 1px solid var(--ui-brd); border-radius: 9px; margin-bottom: 6px;
    background: var(--ui-row); overflow: hidden;
  }
  .ritem:hover { border-color: color-mix(in srgb, var(--ui-warm) 40%, transparent); }
  .ritem.sel { border-color: color-mix(in srgb, var(--ui-warm) 65%, transparent); background: var(--ui-accent-soft); }
  .rhit { display: flex; align-items: center; gap: 6px; padding: 7px 8px; cursor: pointer; }
  .rhit .rn { font-size: 11.5px; color: var(--ui-ink-body); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rhit .rs { margin-left: auto; font-size: 10px; color: var(--ui-ink-dim); flex: none; }
  .rhit .rc { font-size: 10px; color: var(--ui-accent); flex: none; min-width: 18px; text-align: right; }
  .redit { display: none; padding: 0 8px 8px; }
  .ritem.sel .redit { display: block; }
  .redit label { display: block; font-size: 10px; color: var(--ui-ink-dim); letter-spacing: .06em; margin-bottom: 5px; }
  .redit input, .redit select {
    width: 100%; box-sizing: border-box; margin-top: 2px; font-size: 11px; padding: 4px 7px;
    border-radius: 6px; color: var(--ui-ink-body); background: var(--ui-field);
    border: 1px solid var(--ui-brd3); outline: none;
  }
  .redit input:focus, .redit select:focus { border-color: color-mix(in srgb, var(--ui-warm) 70%, transparent); }
  .redit .fr { display: flex; gap: 5px; margin-bottom: 5px; }
  .redit .fr label { flex: 1; min-width: 0; margin-bottom: 0; }
  .rdel {
    margin-top: 4px; text-align: center; font-size: 10.5px; padding: 5px 0; border-radius: 7px;
    color: var(--ui-danger); border: 1px solid color-mix(in srgb, var(--ui-danger) 30%, transparent); cursor: pointer;
  }
  .rdel:hover { border-color: color-mix(in srgb, var(--ui-danger) 62%, transparent); }
  .rdel.armed { background: color-mix(in srgb, var(--ui-danger) 90%, transparent); border-color: transparent; color: #fff; }
  .rclear {
    margin-top: 4px; text-align: center; font-size: 10.5px; padding: 5px 0; border-radius: 7px;
    color: var(--ui-ink-body); border: 1px solid var(--ui-brd3); cursor: pointer;
  }
  .rclear:hover { border-color: color-mix(in srgb, var(--ui-warm) 55%, transparent); color: var(--ui-accent); }
  .rclear.armed { background: color-mix(in srgb, var(--ui-warm) 88%, transparent); border-color: transparent; color: #fff; }
  .radd {
    margin-top: 4px; text-align: center; font-size: 11px; padding: 7px 0; border-radius: 8px;
    color: var(--ui-accent); border: 1px dashed color-mix(in srgb, var(--ui-warm) 50%, transparent); cursor: pointer;
  }
  .radd:hover { background: var(--ui-accent-soft); border-color: color-mix(in srgb, var(--ui-warm) 85%, transparent); }

  .menu {
    position: absolute; right: 16px; top: 52px; width: 208px; padding: 10px;
    background: var(--ui-glass-strong); border: 1px solid var(--ui-brd2);
    border-radius: 12px; box-shadow: 0 12px 34px var(--ui-shadow-strong);
    display: none; z-index: 9; backdrop-filter: blur(10px);
  }
  .menu.on { display: block; }
  .menu .h { font-size: 10.5px; color: var(--ui-ink-dim); letter-spacing: .08em; margin: 2px 0 7px; }
  .menu .row { display: flex; gap: 6px; flex-wrap: wrap; }
  .menu .opt { font-size: 11px; padding: 5px 9px; border-radius: 7px; cursor: pointer;
    color: var(--ui-ink); background: var(--ui-row); border: 1px solid var(--ui-brd2); }
  .menu .opt:hover { color: var(--ui-accent); border-color: color-mix(in srgb, var(--ui-warm) 50%, transparent); }
  .menu .opt.sel { color: #fff; background: linear-gradient(180deg, var(--ui-accent), color-mix(in srgb, var(--ui-accent) 72%, #000)); border-color: transparent; }
  .menu .sep { height: 1px; background: var(--ui-brd); margin: 9px 0; }

  /* 设备列表（放在左侧面板的设备页签里） */
  .dsearch { margin-top: 2px; }
  .dsearch input {
    width: 100%; box-sizing: border-box; font-size: 11.5px; padding: 6px 9px; border-radius: 8px;
    color: var(--ui-ink-body); background: var(--ui-field); border: 1px solid var(--ui-brd3); outline: none;
  }
  .dsearch input:focus { border-color: color-mix(in srgb, var(--ui-warm) 70%, transparent); }
  .dlist { margin-top: 10px; overflow-y: auto; flex: 1; min-height: 260px; max-height: 52vh; padding-right: 2px; }
  .dlist::-webkit-scrollbar { width: 5px; }
  .dlist::-webkit-scrollbar-thumb { background: var(--ui-scroll); border-radius: 3px; }
  .dgroup { font-size: 10px; color: var(--ui-ink-mute); letter-spacing: .1em; margin: 10px 0 5px; }
  .ditem {
    display: flex; align-items: center; gap: 7px; padding: 6px 8px; border-radius: 8px;
    font-size: 11.5px; color: var(--ui-ink-body); cursor: grab; user-select: none;
    border: 1px solid transparent; transition: .15s;
  }
  .ditem:hover { background: var(--ui-row-hover); border-color: color-mix(in srgb, var(--ui-warm) 35%, transparent); }
  .ditem.placed { color: var(--ui-ink-dim); }
  .ditem .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--ui-ink-dim); opacity: .55; flex: none; }
  .ditem.placed .dot { background: var(--ui-warm); opacity: .85; }
  .ditem .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ditem .rm { margin-left: auto; font-size: 10px; color: var(--ui-ink-dim); flex: none; }
  .ditem .rm.todo { color: var(--ui-accent); }
  .ditem .rm.mk { margin-left: 0; margin-right: 6px; padding: 1px 5px; border-radius: 5px;
    border: 1px solid var(--ui-brd3); color: var(--ui-ink2); cursor: pointer; }
  .ditem .rm.mk:hover { border-color: color-mix(in srgb, var(--ui-warm) 70%, transparent); color: var(--ui-accent); }
  .dempty { font-size: 11px; color: var(--ui-ink-dim); padding: 10px 4px; }

  .status {
    position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%);
    font-size: 11.5px; color: var(--ui-ink); padding: 6px 14px; border-radius: 999px;
    background: var(--ui-glass); border: 1px solid var(--ui-brd);
    box-shadow: 0 4px 14px var(--ui-shadow-strong);
    display: flex; align-items: center; gap: 7px; white-space: nowrap; max-width: 86%; overflow: hidden;
    backdrop-filter: blur(8px);
  }
  .status i { width: 6px; height: 6px; border-radius: 50%; background: var(--ui-warm); display: block; flex: none; }
  /* 固定提示并进同一根状态条：右下角不再单独挂一行，窄窗口也不会叠字 */
  .status .dhint {
    font-style: normal; font-size: 10.5px; color: var(--ui-ink-dim);
    padding-left: 9px; margin-left: 2px; border-left: 1px solid var(--ui-brd3);
    overflow: hidden; text-overflow: ellipsis;
  }
  .status .stext { overflow: hidden; text-overflow: ellipsis; }
  .status .dhint:empty { display: none; }
  .status.warm { color: var(--ui-accent); border-color: color-mix(in srgb, var(--ui-warm) 40%, transparent); }
  .status.warm i { background: #dd9440; }
  .status.cool { color: var(--ui-cool); border-color: color-mix(in srgb, #4a96b2 40%, transparent); }
  .status.cool i { background: #4a96b2; }

  .empty {
    position: absolute; inset: 0; display: grid; place-items: center;
    font-size: 12px; color: var(--ui-ink-dim); pointer-events: none;
  }

  /* 选中设备后的详情：贴着面板顶部，跟着面板一起滑出，不再是单独的浮卡 */
  .dcard {
    position: static; width: auto; padding: 9px 9px 10px; margin-bottom: 8px;
    background: var(--ui-row); border: 1px solid var(--ui-brd2); border-radius: 10px;
    box-shadow: none; backdrop-filter: none;
    display: none; z-index: auto; flex: 0 0 auto;
  }
  .dcard.on { display: block; }
  .dcard .dh { display: flex; align-items: center; gap: 7px; }
  .dcard .dnm {
    flex: 1; min-width: 0; font-size: 12.5px; font-weight: 620; color: var(--ui-ink-strong);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .dcard .dclose { font-size: 15px; color: var(--ui-ink-dim); cursor: pointer; line-height: 1; padding: 0 2px; }
  .dcard .dclose:hover { color: var(--ui-accent); }
  .dcard .dsub { font-size: 10.5px; color: var(--ui-ink-dim); margin-top: 3px; letter-spacing: .03em; }
  .dcard .drows { margin-top: 8px; display: flex; flex-direction: column; gap: 4px; }
  .dcard .drow { display: flex; align-items: baseline; gap: 8px; font-size: 11px; }
  .dcard .drow em { font-style: normal; color: var(--ui-ink-dim); flex: none; min-width: 42px; }
  .dcard .drow b { font-weight: 560; color: var(--ui-ink-body); }
  .dcard .dacts { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 10px; }
  .dcard .dbtn {
    font-size: 11px; padding: 5px 9px; border-radius: 7px; cursor: pointer;
    color: var(--ui-ink); background: var(--ui-row); border: 1px solid var(--ui-brd2);
    transition: .15s; user-select: none;
  }
  .dcard .dbtn:hover { color: var(--ui-accent); border-color: color-mix(in srgb, var(--ui-warm) 55%, transparent); }
  .dcard .dbtn.on { color: #fff; background: linear-gradient(180deg, var(--ui-accent), color-mix(in srgb, var(--ui-accent) 72%, #000)); border-color: transparent; font-weight: 600; }
  .dcard .dbtn.wide { flex: 1; text-align: center; }
  .dcard .dbtn.pct { flex: 1; min-width: 0; padding: 5px 0; text-align: center; }
  .dcard .dnote { font-size: 11px; color: var(--ui-ink-dim); margin-top: 9px; line-height: 1.5; }

  .dropmask {
    position: absolute; inset: 0; border: 1.5px dashed color-mix(in srgb, var(--ui-warm) 65%, transparent);
    background: var(--ui-accent-soft); border-radius: inherit; display: none;
    align-items: center; justify-content: center; font-size: 12px; color: var(--ui-accent);
    letter-spacing: .05em; pointer-events: none; z-index: 4;
  }
  .dropmask.on { display: flex; }

  /* 霓虹皮肤：只有青色允许发光，别的都往暗处退 */
  .wrap.neon .btn.active,
  .wrap.neon .seg i.on,
  .wrap.neon .stabs i.on,
  .wrap.neon .menu .opt.sel,
  .wrap.neon .dcard .dbtn.on {
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--ui-accent) 30%, transparent),
                0 8px 22px -10px color-mix(in srgb, var(--ui-accent) 70%, transparent);
    text-shadow: 0 0 12px color-mix(in srgb, #000 40%, transparent);
  }
  .wrap.neon .btn:hover,
  .wrap.neon .chip:hover { border-color: var(--ui-brd3); color: var(--ui-ink-strong); }
  .wrap.neon .status i { background: var(--ui-accent); box-shadow: 0 0 8px var(--ui-accent); }
  .wrap.neon .lbl.room { color: color-mix(in srgb, var(--ui-accent) 62%, #dfefff); }
  .wrap.neon .lbl.hov { box-shadow: 0 6px 18px -6px rgba(0,0,0,.9), 0 0 0 1px var(--ui-brd2); }
  .wrap.neon .hud .title { color: var(--ui-ink-strong); }
  .wrap.neon .hud .title span { color: var(--ui-accent); }
`;

/* ---------------- 程序化贴图 ---------------- */
// rgba(...) 换一个 alpha：光晕贴图边缘必须收到 0，否则画布四角会留一圈半透明，
// Sprite 就会渲染成一块方块（空调风、灯光外晕以前就是这么出方块的）
function withAlpha(rgba, alpha) {
  const m = String(rgba).match(/rgba?\(([^)]+)\)/i);
  if (!m) return `rgba(255,255,255,${alpha})`;
  const p = m[1].split(',').map((s) => parseFloat(s));
  return `rgba(${p[0]},${p[1]},${p[2]},${alpha})`;
}

function alphaOf(rgba, fallback) {
  const m = String(rgba).match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  return m ? parseFloat(m[1]) : fallback;
}

function radialTex(inner, outer) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, inner);
  grad.addColorStop(0.45, withAlpha(outer, alphaOf(outer, 0.3)));
  grad.addColorStop(1, withAlpha(outer, 0));
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function ringTex() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 30, 64, 64, 62);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.55, 'rgba(255,255,255,.85)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.beginPath();
  g.arc(64, 64, 62, 0, Math.PI * 2);
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function wallTex() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 256, 256);
  // 乳胶漆的呼吸感：轻微的纵向渐变 + 细颗粒，纯色墙在写实场景里一眼假
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, 'rgba(255,255,255,0)');
  gr.addColorStop(0.62, 'rgba(226,219,206,.28)');
  gr.addColorStop(1, 'rgba(196,186,170,.5)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3200; i += 1) {
    const v = 120 + Math.round(Math.random() * 90);
    g.fillStyle = `rgba(${v},${v - 6},${v - 16},.06)`;
    g.fillRect(Math.random() * 256, Math.random() * 256, 1.4, 1.4);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// 地板：橡木长板，横向铺、板缝错开，木纹是画出来的细曲线
function floorTex() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#b08a5e';
  g.fillRect(0, 0, 512, 512);
  const plankH = 64;
  for (let row = 0; row < 512 / plankH; row += 1) {
    const y = row * plankH;
    const tone = 162 + Math.round(Math.random() * 20);
    g.fillStyle = `rgb(${tone + 12},${tone - 26},${tone - 72})`;
    g.fillRect(0, y + 1.5, 512, plankH - 3);
    // 板内木纹
    for (let i = 0; i < 22; i += 1) {
      g.strokeStyle = `rgba(112,78,46,${0.03 + Math.random() * 0.06})`;
      g.lineWidth = Math.random() < 0.3 ? 1.6 : 1;
      const yy = y + 5 + Math.random() * (plankH - 10);
      g.beginPath();
      g.moveTo(0, yy);
      g.bezierCurveTo(170, yy + (Math.random() - 0.5) * 7, 350, yy + (Math.random() - 0.5) * 7, 512, yy);
      g.stroke();
    }
    // 板缝
    g.fillStyle = 'rgba(92,64,38,.34)';
    g.fillRect(0, y, 512, 1.6);
    // 每行错开一道竖缝
    const cut = (row % 2 ? 128 : 384) + Math.round(Math.random() * 24);
    g.fillStyle = 'rgba(92,64,38,.28)';
    g.fillRect(cut, y, 1.6, plankH);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// 瓷砖：厨房、卫生间用浅灰方砖，缝比木地板细
function tileTex() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#dedbd4';
  g.fillRect(0, 0, 512, 512);
  const step = 128;
  for (let y = 0; y < 512; y += step) {
    for (let x = 0; x < 512; x += step) {
      const v = 232 + Math.round(Math.random() * 10);
      g.fillStyle = `rgb(${v},${v - 2},${v - 8})`;
      g.fillRect(x + 1.5, y + 1.5, step - 3, step - 3);
    }
  }
  g.strokeStyle = 'rgba(150,146,136,.45)';
  g.lineWidth = 2;
  for (let i = 0; i <= 512; i += step) {
    g.beginPath();
    g.moveTo(i, 0);
    g.lineTo(i, 512);
    g.stroke();
    g.beginPath();
    g.moveTo(0, i);
    g.lineTo(512, i);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const HALO_TEX = radialTex('rgba(255,255,255,.95)', 'rgba(200,235,255,.28)');
// 暗场背景：上深蓝、下近黑的竖向渐变。纯色背景会把房子压成一张贴纸，
// 有渐变才有"站在夜空里看一栋楼"的空间感
function bgGradientTex() {
  const c = document.createElement('canvas');
  c.width = 2;
  c.height = 256;
  const g = c.getContext('2d');
  const lg = g.createLinearGradient(0, 0, 0, 256);
  lg.addColorStop(0, '#13233f');
  lg.addColorStop(0.42, '#0a1324');
  lg.addColorStop(1, '#04070d');
  g.fillStyle = lg;
  g.fillRect(0, 0, 2, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const NEON_BG = bgGradientTex();
const GLOW_TEX = radialTex('rgba(255,255,255,1)', 'rgba(170,235,255,.35)');
const RING_TEX = ringTex();
const FLOOR_TEX = floorTex();
const TILE_TEX = tileTex();
const WALL_TEX = wallTex();
// 接触阴影的柔边遮罩：白心到全透明，靠材质的 color+opacity 变暗
const SHADOW_TEX = radialTex('rgba(255,255,255,1)', 'rgba(255,255,255,0)');

// 写实材质工厂：整个场景靠光照和粗糙度出体积，不再用平涂色块
// 材质按参数缓存复用：以前每块网格都 new 一份材质，一个 6 房间的户型会有
// 180 多份材质，three 每帧因为它们来回切换要重刷上百次 uniform（连 8 盏灯的
// 光照数组一起传），转视角的钱就是这么烧掉的。同参数只留一份，切换次数掉一个量级，
// 画面完全一样（材质本身不带位置信息）。需要单独改色/改透明度的调用方传 unique:true。
const _stdCache = new Map();
function _stdMake(color, roughness, metalness, o, side) {
  return new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness,
    ...(o.transparent ? { transparent: true, opacity: o.opacity ?? 1 } : {}),
    ...(o.map ? { map: o.map } : {}),
    ...(side ? { side } : {}),
  });
}
function std(color, opt) {
  const o = opt || {};
  const roughness = o.roughness ?? 0.82;
  const metalness = o.metalness ?? 0.03;
  const side = o.side || 0;
  if (o.unique) {
    const mu = _stdMake(color, roughness, metalness, o, side);
    mu.userData.shared = false;
    return mu;
  }
  const key = [
    color && color.isColor ? color.getHexString() : String(color),
    roughness,
    metalness,
    o.transparent ? 1 : 0,
    o.transparent ? o.opacity ?? 1 : 1,
    side,
    o.map ? o.map.uuid : '',
  ].join('|');
  let m = _stdCache.get(key);
  if (!m) {
    m = _stdMake(color, roughness, metalness, o, side);
    m.userData.shared = true;
    _stdCache.set(key, m);
  }
  return m;
}
// 共享材质不能跟着某一块网格一起 dispose，否则别处用同一份材质的网格会变黑
function dropMat(m) {
  if (m && !(m.userData && m.userData.shared)) m.dispose?.();
}

const WARM = new THREE.Color(0xffb066);
const COOL = new THREE.Color(0x6ef2ff);
const OFFLINE = new THREE.Color(0xece9e3);
// 光池底色：每帧 new Color 会一直制造垃圾对象，这里固定一份循环复用
const POOL_BASE = new THREE.Color(0xffe6c8);
// 窗帘布料：墙面是米色，布料必须偏冷偏深才看得出帘子在哪、开到什么程度
const CURTAIN = new THREE.Color(0x74899f); // 比墙亮一档，深色皮肤下也分得清是布不是墙

/* ---------------- 灯的实际颜色 ----------------
   3D 里的灯以前一律发暖白光，调色只改了网关、画面不动，看不出灯是什么颜色。
   这里把 HA 实体属性里的颜色（RGB / HSV / XY / 色温）还原成发光色，
   色温灯按黑体辐射曲线偏暖偏冷，彩色灯直接用实体颜色。 */
const _colorScratch = new THREE.Color();

function _kelvinHex(kelvin) {
  const t = Math.min(40000, Math.max(1000, kelvin)) / 100;
  let r;
  let g;
  let b;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  const c = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return (c(r) << 16) | (c(g) << 8) | c(b);
}

// HSV（HA 的 hs_color，H 0-360 / S 0-100）→ sRGB hex，饱和度和明度保持 1，
// 亮度交给 dev.level 控制，不然深色灯会被压成黑色看不出是在发光
function _hsHex(h, s) {
  const hh = ((h % 360) + 360) % 360 / 60;
  const ss = Math.min(1, Math.max(0, s / 100));
  const x = 1 - Math.abs((hh % 2) - 1);
  const seg = [[1, x, 0], [x, 1, 0], [0, 1, x], [0, x, 1], [x, 0, 1], [1, 0, x]][Math.floor(hh) % 6];
  const mixv = (v) => 1 - ss + ss * v;
  const c = (v) => Math.max(0, Math.min(255, Math.round(mixv(v) * 255)));
  return (c(seg[0]) << 16) | (c(seg[1]) << 8) | c(seg[2]);
}

// XY（CIE 1931）→ sRGB hex，和 light_codec.py 的 xy_to_rgb 同一套矩阵
function _xyHex(x, y) {
  if (!(y > 0.001) || !Number.isFinite(x)) return null;
  const X = x / y;
  const Y = 1;
  const Z = (1 - x - y) / y;
  let r = X * 3.2406 + Y * -1.5372 + Z * -0.4986;
  let g = X * -0.9689 + Y * 1.8758 + Z * 0.0415;
  let b = X * 0.0557 + Y * -0.204 + Z * 1.057;
  const enc = (v) => {
    const s = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(Math.max(v, 0), 1 / 2.4) - 0.055;
    return Math.max(0, Math.min(255, Math.round(s * 255)));
  };
  return (enc(r) << 16) | (enc(g) << 8) | enc(b);
}

function lightColorHex(attrs) {
  if (!attrs) return null;
  const fromArray = (arr) => {
    if (!Array.isArray(arr) || arr.length < 3) return null;
    const [r, g, b] = arr.slice(0, 3).map(Number);
    if (![r, g, b].every(Number.isFinite)) return null;
    // 全 0 说明设备没回读或者是关灯态，别把灯画成黑色
    if (r + g + b < 3) return null;
    const c = (v) => Math.max(0, Math.min(255, Math.round(v)));
    return (c(r) << 16) | (c(g) << 8) | c(b);
  };
  const byRgb = fromArray(attrs.rgb_color);
  if (byRgb != null) return byRgb;
  // RGBW / RGBWW：只有白通道时用色温，否则取前三通道当 RGB
  const byW = fromArray(attrs.rgbw_color) ?? fromArray(attrs.rgbww_color);
  if (byW != null) return byW;
  if (Array.isArray(attrs.hs_color) && attrs.hs_color.length >= 2) {
    const [h, s] = attrs.hs_color.map(Number);
    if (Number.isFinite(h) && Number.isFinite(s) && s > 1) return _hsHex(h, s);
  }
  if (Array.isArray(attrs.xy_color) && attrs.xy_color.length >= 2) {
    const hex = _xyHex(Number(attrs.xy_color[0]), Number(attrs.xy_color[1]));
    if (hex != null) return hex;
  }
  const k = attrs.color_temp_kelvin;
  if (typeof k === 'number' && k > 0) return _kelvinHex(k);
  return null;
}

/* ---------------- 跟着现实时间走的光线 ----------------
   按当地钟点插值：深夜只剩室内灯，天亮后日光从侧面进来，傍晚偏暖偏斜。
   关键帧之间线性过渡，界面配色也读同一份 night 值，光和界面不会各走各的。 */
const SKY_KEYS = [
  { h: 0.0, bg: '#23262c', exp: 0.9, key: 0.62, keyCol: '#a9bcd8', hemi: 0.3, amb: 0.15, fill: 0.18, night: 1 },
  { h: 5.3, bg: '#282c34', exp: 0.9, key: 0.62, keyCol: '#b3c2d8', hemi: 0.28, amb: 0.13, fill: 0.2, night: 1 },
  { h: 6.9, bg: '#e5d4bf', exp: 0.94, key: 1.15, keyCol: '#ffb97e', hemi: 0.4, amb: 0.16, fill: 0.26, night: 0.4 },
  { h: 8.6, bg: '#e7eaec', exp: 0.95, key: 2.15, keyCol: '#fff1d8', hemi: 0.42, amb: 0.14, fill: 0.34, night: 0 },
  { h: 12.0, bg: '#e4e7e9', exp: 0.95, key: 2.4, keyCol: '#fff6e8', hemi: 0.42, amb: 0.14, fill: 0.36, night: 0 },
  { h: 15.6, bg: '#e6e8e7', exp: 0.95, key: 2.2, keyCol: '#fff0d4', hemi: 0.42, amb: 0.14, fill: 0.34, night: 0 },
  { h: 17.2, bg: '#f0d8c0', exp: 0.95, key: 1.4, keyCol: '#ffb173', hemi: 0.4, amb: 0.15, fill: 0.28, night: 0.28 },
  { h: 17.9, bg: '#6f5a4d', exp: 0.93, key: 1.05, keyCol: '#ffa96a', hemi: 0.34, amb: 0.14, fill: 0.24, night: 0.58 },
  { h: 18.4, bg: '#3a3a41', exp: 0.92, key: 0.78, keyCol: '#a6b7d0', hemi: 0.32, amb: 0.14, fill: 0.2, night: 0.92 },
  { h: 21.0, bg: '#23262c', exp: 0.9, key: 0.62, keyCol: '#a9bcd8', hemi: 0.3, amb: 0.15, fill: 0.18, night: 1 },
  { h: 24.0, bg: '#23262c', exp: 0.9, key: 0.62, keyCol: '#a9bcd8', hemi: 0.3, amb: 0.15, fill: 0.18, night: 1 },
];

const KEY_LIGHT_DAY = new THREE.Color(0xfff6e8);

// 界面配色就两套：白天是白玻璃压浅灰，天黑后换成暖灰深玻璃
const UI_TOKENS = [
  ['--ui-bg1', '#f7f8f9', '#252a31'],
  ['--ui-bg2', '#e9ecee', '#1d2128'],
  ['--ui-bg3', '#e2e6e8', '#171b21'],
  ['--ui-fg', '#2f3439', '#e4e8ec'],
  ['--ui-ink-strong', '#2b3036', '#f2f5f8'],
  ['--ui-ink', '#4d555c', '#c8d0d7'],
  ['--ui-ink2', '#5e666e', '#b4bdc5'],
  ['--ui-ink-body', '#333940', '#dde3e9'],
  ['--ui-ink-dim', '#8b9299', '#9aa4ad'],
  ['--ui-ink-mute', '#79818a', '#9ca6ae'],
  ['--ui-glass', 'rgba(255,255,255,.92)', 'rgba(29,34,41,.9)'],
  ['--ui-glass-soft', 'rgba(255,255,255,.86)', 'rgba(33,38,46,.82)'],
  ['--ui-glass-strong', 'rgba(255,255,255,.97)', 'rgba(25,29,35,.97)'],
  ['--ui-field', '#ffffff', 'rgba(255,255,255,.07)'],
  ['--ui-row', 'rgba(247,248,249,.9)', 'rgba(255,255,255,.05)'],
  ['--ui-row-hover', 'rgba(240,242,244,.95)', 'rgba(255,255,255,.09)'],
  ['--ui-brd', 'rgba(30,40,50,.1)', 'rgba(255,255,255,.13)'],
  ['--ui-brd2', 'rgba(30,40,50,.12)', 'rgba(255,255,255,.16)'],
  ['--ui-brd3', 'rgba(30,40,50,.16)', 'rgba(255,255,255,.2)'],
  ['--ui-shadow', 'rgba(40,55,70,.12)', 'rgba(0,0,0,.4)'],
  ['--ui-shadow-strong', 'rgba(40,55,70,.18)', 'rgba(0,0,0,.55)'],
  ['--ui-scroll', 'rgba(30,40,50,.18)', 'rgba(255,255,255,.2)'],
  ['--ui-accent', '#b0793a', '#e6b076'],
  ['--ui-accent-soft', 'rgba(255,246,233,.95)', 'rgba(230,176,118,.16)'],
  ['--ui-sel', 'rgba(255,248,238,.95)', 'rgba(230,176,118,.22)'],
  ['--ui-warm', '#c6924a', '#e2ab6c'],
  ['--ui-danger', '#b4553a', '#e69a7d'],
  ['--ui-cool', '#2a7392', '#8ec9e2'],
  ['--ui-cool-soft', 'rgba(234,246,250,.95)', 'rgba(120,190,215,.16)'],
];

// 霓虹皮肤：底色近黑、面板是薄薄的冷玻璃，唯一的高饱和留给青色描边
const UI_NEON = [
  ['--ui-bg1', '#0b1118'],
  ['--ui-bg2', '#070c12'],
  ['--ui-bg3', '#04070b'],
  ['--ui-fg', '#cfe4ee'],
  ['--ui-ink-strong', '#eaf8ff'],
  ['--ui-ink', '#b7d2de'],
  ['--ui-ink2', '#8fa9b7'],
  ['--ui-ink-body', '#d2e6ef'],
  ['--ui-ink-dim', '#6f8794'],
  ['--ui-ink-mute', '#7d95a1'],
  ['--ui-glass', 'rgba(10,17,24,.86)'],
  ['--ui-glass-soft', 'rgba(13,21,29,.78)'],
  ['--ui-glass-strong', 'rgba(8,14,20,.96)'],
  ['--ui-field', 'rgba(255,255,255,.06)'],
  ['--ui-row', 'rgba(255,255,255,.045)'],
  ['--ui-row-hover', 'rgba(92,231,255,.10)'],
  ['--ui-brd', 'rgba(120,220,255,.16)'],
  ['--ui-brd2', 'rgba(120,220,255,.22)'],
  ['--ui-brd3', 'rgba(120,220,255,.28)'],
  ['--ui-shadow', 'rgba(0,0,0,.5)'],
  ['--ui-shadow-strong', 'rgba(0,0,0,.7)'],
  ['--ui-scroll', 'rgba(140,220,255,.22)'],
  ['--ui-accent', '#5ce7ff'],
  ['--ui-accent-soft', 'rgba(92,231,255,.14)'],
  ['--ui-sel', 'rgba(92,231,255,.18)'],
  ['--ui-warm', '#63c9e8'],
  ['--ui-danger', '#ff7a6b'],
  ['--ui-cool', '#8fd0ff'],
  ['--ui-cool-soft', 'rgba(120,190,255,.16)'],
];

// 霓虹皮肤下的场景配色：墙是深蓝灰，地板压暗到能反光，描边交给青色
const NEON_SCENE = {
  bg: 0x070c16,
  wallIn: 0x1b2634,
  wallOut: 0x121a24,
  wallSide: 0x0e1520,
  wallTop: 0x27384a,
  floor: 0x44505c,
  tile: 0x525d68,
  // 平面图是图纸不是场景：地面提回原来的亮度，房间轮廓和家具才看得清
  floorPlan: 0x6e7a86,
  tilePlan: 0x77838f,
  edge: 0x4fe3ff,
  planFill: 0x0a1017,
  // 墙体当成"玻璃盒子"：极低不透明度 + 只留棱线，整栋楼能一眼看穿，
  // 这是数字孪生观感和"实心小房子"的分水岭
  wallAlpha: 0.14,
  // 场地网格与远端雾化的地面
  gridColor: 0x2f9fd6,
  gridFade: 0.3,
  ground: 0x060a12,
};

// 当前钟点落在哪两个关键帧之间
function skyAt(hour) {
  const h = Math.max(0, Math.min(24, hour));
  let i = 0;
  while (i < SKY_KEYS.length - 2 && SKY_KEYS[i + 1].h <= h) i += 1;
  const a = SKY_KEYS[i];
  const b = SKY_KEYS[i + 1];
  const k = b.h === a.h ? 0 : (h - a.h) / (b.h - a.h);
  const num = (x, y) => x + (y - x) * k;
  return {
    bg: new THREE.Color(a.bg).lerp(new THREE.Color(b.bg), k),
    keyCol: new THREE.Color(a.keyCol).lerp(new THREE.Color(b.keyCol), k),
    exp: num(a.exp, b.exp),
    key: num(a.key, b.key),
    hemi: num(a.hemi, b.hemi),
    amb: num(a.amb, b.amb),
    fill: num(a.fill, b.fill),
    night: num(a.night, b.night),
  };
}

/* ---------------- 光锥 ---------------- */
function makeCone(radius, height, color, strength) {
  const geo = new THREE.ConeGeometry(radius, height, 64, 1, true);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: 0 },
      uStrength: { value: strength || 0.52 },
    },
    vertexShader: `
      varying float vH;
      varying vec3 vN;
      varying vec3 vV;
      void main(){
        vH = (position.y + ${(height / 2).toFixed(3)}) / ${height.toFixed(3)};
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal);
        vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 uColor; uniform float uOpacity; uniform float uStrength;
      varying float vH;
      varying vec3 vN;
      varying vec3 vV;
      void main(){
        float a = 0.16 + 0.84 * pow(clamp(vH, 0.0, 1.0), 1.45);
        // 掠射角收边：锥体侧影处的法线几乎垂直于视线，让它淡到 0，
        // 光柱边缘才是软的，不会出现一圈硬边和分层色块
        float ndv = abs(dot(normalize(vN), normalize(vV)));
        a *= 0.18 + 0.82 * pow(ndv, 0.8);
        gl_FragColor = vec4(uColor, a * uStrength * uOpacity);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  // 光柱排在墙、地面光斑之上：它是"光"，任何实体面都不该把它截断
  mesh.renderOrder = 6;
  return mesh;
}

/* ---------------- 流动风 ----------------
   空调、地暖这类看不见摸不着的东西，以前是几颗球沿着直线往下飘，像地铁指示灯。
   改成"路径上的气流粒子"：位置、寿命、摆动全部在顶点着色器里由 uTime 算，
   CPU 每帧只写一个 uniform，开十台空调也不会掉帧。
   uTravel = 整段路径的位移（空调朝前吹、地暖往上冒），uDrift = 横向摆动幅度。 */
const AIR_VERT = `
  attribute vec4 aSeed;              // x/y 相位, z 出生偏移, w 速度
  uniform float uTime;
  uniform float uSize;
  uniform float uDrift;
  uniform vec3 uTravel;
  varying float vA;
  void main() {
    float p = fract(aSeed.z + uTime * aSeed.w);
    vec3 pos = position + uTravel * p;
    // 边流边散开：越到后面离轴线越远，风才有体积感，不是一根光柱
    pos.x += (aSeed.x - 0.5) * uDrift * 4.0 * p;
    pos.z += (aSeed.y - 0.5) * uDrift * 2.0 * p;
    pos.y += sin(uTime * 1.6 + aSeed.x * 11.0) * uDrift * 0.6 * p;
    // 出口处淡入、末端淡出，两端都不会突然出现/消失
    vA = smoothstep(0.0, 0.12, p) * (1.0 - smoothstep(0.62, 1.0, p));
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    gl_PointSize = uSize * (1.0 + p * 1.5) * (260.0 / max(0.2, -mv.z));
    gl_Position = projectionMatrix * mv;
  }
`;
const AIR_FRAG = `
  uniform sampler2D uMap;
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vA;
  void main() {
    float a = texture2D(uMap, gl_PointCoord).a;
    gl_FragColor = vec4(uColor, a * vA * uOpacity);
  }
`;

function makeAirFlow(count, travel, drift, size) {
  const pos = new Float32Array(count * 3);
  const seed = new Float32Array(count * 4);
  for (let i = 0; i < count; i += 1) {
    pos[i * 3] = (Math.random() - 0.5) * 0.8;
    pos[i * 3 + 1] = (Math.random() - 0.5) * 0.14;
    pos[i * 3 + 2] = Math.random() * 0.06;
    seed[i * 4] = Math.random();
    seed[i * 4 + 1] = Math.random();
    seed[i * 4 + 2] = Math.random();
    // 每颗粒子速度略有差异，才有"流速"的层次，不会像整齐的传送带
    seed[i * 4 + 3] = 0.22 + Math.random() * 0.2;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uMap: { value: GLOW_TEX },
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(0x9fdcff) },
      uOpacity: { value: 0 },
      uSize: { value: size },
      uDrift: { value: drift },
      uTravel: { value: new THREE.Vector3(...travel) },
    },
    vertexShader: AIR_VERT,
    fragmentShader: AIR_FRAG,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  return pts;
}

// 空调：从出风口朝房间吹。方向在 setDevices 里按"机器→房间中心"算，
// 不假设机器挂在哪面墙（原来固定朝 +z，装在侧墙上的那台会把风对着墙吹）
function makeAirJet() {
  const pts = makeAirFlow(170, [0, 0, 1], 0.2, 0.42);
  const pos = pts.geometry.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    pos.setXYZ(
      i,
      (Math.random() - 0.5) * 0.7,
      (Math.random() - 0.5) * 0.2,
      (Math.random() - 0.5) * 0.16
    );
  }
  pos.needsUpdate = true;
  return pts;
}

// 地暖：整个房间的地面往上冒热气，覆盖面按房间尺寸铺开
function makeAirRise(room) {
  const w = Math.max(1.2, (room.w || 3) - 0.7);
  const d = Math.max(1.2, (room.d || 3) - 0.7);
  const pts = makeAirFlow(300, [0, 1.9, 0], 0.14, 0.5);
  const pos = pts.geometry.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    pos.setXYZ(i, (Math.random() - 0.5) * w, 0.05, (Math.random() - 0.5) * d);
  }
  pos.needsUpdate = true;
  return pts;
}

/* ---------------- 场景 ---------------- */
class RoomScene {
  constructor(container, labels, hooks) {
    this.container = container;
    this.labelHost = labels;
    this.hooks = hooks || {};
    this.devices = [];
    this.shocks = [];
    this.rooms = [];
    this.roomShells = new Map();
    this.assignMode = false;
    this.layoutMode = false;
    // 整宅视图：画的是各层摊平后的房间，坐标带层间偏移，不能拿来拖改
    this.allFloors = false;
    // 整宅图上的楼层标题（DOM + 世界坐标）
    this.floorTags = [];
    this.floorBlocks = [];
    // 3D 里是否常驻显示设备名：默认关，只在悬停/选中时出气泡
    this.showNames = false;
    // 外观：neon / day，和卡片共用同一个 localStorage 键，刷新后保持一致
    try {
      this.skin = localStorage.getItem('hdl_link_skin') === 'day' ? 'day' : 'neon';
    } catch (_e) {
      this.skin = 'neon';
    }
    this.selRoom = null;
    this.selected = null;
    this.roomOf = new Map();
    this._tmp = new THREE.Vector3();
    this._raf = 0;
    this._visible = true;

    // MSAA 打开：细线、墙角、家具轮廓全靠它压锯齿，纯靠像素比撑不住
    // （1.5 倍像素比下斜线照样带毛边）。alpha 关掉，场景自己铺满整屏
    this.renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance' });
    // 2 倍像素比在平板/高分屏上等于四倍像素量，1.75 已经看不出差别，帧率却稳得多
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    // 写实风格靠的是光：没有阴影，再准的配色也像塑料模型
    this.renderer.shadowMap.enabled = true;
    // 软阴影（9 次采样）只在画面静止时才真的被采到：一转视角整张阴影就关掉了
    // （见 _beginInteract），所以这里保留最软的那档，帧率不受影响
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // 房子是静止的：阴影只在户型/设备/灯光骨架变化时重算，不再每帧重画 2048 阴影图
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = NEON_BG;
    // 注意：正交相机的机位离场景很远，任何雾都会把整栋房子染成背景灰，写实场景不要雾

    this.camera = new THREE.OrthographicCamera(-5, 5, 3, -3, 0.1, 300);

    // 写实日照：具体亮度和色温由 _applySky 按当前钟点算，这里只搭骨架
    this.ambLight = new THREE.AmbientLight(0xffffff, 0.14);
    this.scene.add(this.ambLight);
    const hemi = new THREE.HemisphereLight(0xffffff, 0xc7bdb0, 0.42);
    this.scene.add(hemi);
    this.hemiLight = hemi;
    const key = new THREE.DirectionalLight(0xfff6e8, 2.4);
    key.position.set(7.5, 13, 9);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -16;
    key.shadow.camera.right = 16;
    key.shadow.camera.top = 16;
    key.shadow.camera.bottom = -16;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 60;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.02;
    this.scene.add(key);
    this.keyLight = key;
    const fill = new THREE.DirectionalLight(0xdde9f4, 0.36);
    fill.position.set(-8, 6, -7);
    this.scene.add(fill);
    this.fillLight = fill;

    this.shell = new THREE.Group();
    this.scene.add(this.shell);

    // 室内点光池：只保留最亮的 4 盏（见 _loop 里的调度）
    this._pointPool = Array.from(
      { length: 4 },
      () => {
        const pl = new THREE.PointLight(0xffb066, 0, 9, 2);
        this.scene.add(pl);
        return pl;
      }
    );

    this.ray = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();
    this.pointer = new THREE.Vector2();
    this.viewYaw = Math.PI / 4;
    this.viewPitch = 1.10;
    this.targetYaw = this.viewYaw;
    this.targetPitch = this.viewPitch;
    // 平移量按屏幕像素记，_fitCamera 自己换算成世界偏移，
    // 这样转视角/改窗口大小之后平移位置不会被自动居中算回去
    this.panOff = { x: 0, y: 0 };
    // 松手后的角速度（rad/s），衰减到 0 就停
    this._yawVel = 0;
    this._pitchVel = 0;
    // 旋转轴心（世界坐标 x/z）。点中家具或墙体后镜头绕着它转，
    // 空着就是绕房子中心转
    this.pivot = null;
    // 滚轮缩放：拟合算出来的是"刚好装下整层"的基准视锥，zoom 在此基础上叠倍数
    this.zoom = 1;
    this._wpp = 0.01;
    this._groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this._skyAcc = 99;

    this._bindPointer();
    this._observe();
    this._applySky();
    // 页签被切到后台时彻底停帧：长期挂机时 rAF 即使被浏览器降频也仍在烧 GPU
    this._onVisibility = () => this.setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', this._onVisibility);
    // 硬刷新/关页面时浏览器不会等 GC：主动丢上下文，否则同一个标签页反复刷新
    // 会一直占着旧的 WebGL 上下文，攒到浏览器上限（约 16 个）后新画布直接白屏
    this._onPageHide = () => {
      try {
        this.renderer?.forceContextLoss?.();
        this.renderer?.dispose?.();
      } catch (err) {
        /* 页面已经在卸载，这里失败无所谓 */
      }
    };
    window.addEventListener('pagehide', this._onPageHide);
    // 排查长期运行用：控制台执行 __hdlLink3D() 可看到几何体/纹理/程序数、堆占用
    window.__hdlLink3D = () => ({
      ...this._perf(),
      devices: this.devices.length,
      rooms: this.rooms.length,
    });
    // 排查"卡在哪"用：__hdlLinkProbe(true) 让每帧等 GPU 画完，
    // 快照里就会把 GPU 耗时单独记一笔（ph.gpuS），能和提交耗时区分开
    window.__hdlLinkProbe = (on) => {
      this._probeGPU = !!on;
      return this._probeGPU;
    };
    // 场景体检钩子：__hdlDbg((scene, renderer, camera) => ...) 可以直接量
    // 矩阵更新/排序/剔除各占多少——定位"每帧贵在哪"时用，不改画面
    window.__hdlDbg = (fn) => {
      try {
        return fn(this.scene, this.renderer, this.camera, this);
      } catch (e) {
        return 'err:' + (e && e.message);
      }
    };
    // 看门狗：挂机久了 rAF 会被浏览器掐掉（页签被判定不可见、GPU 进程重启、
    // 句柄失效），循环一停画面就冻在最后一帧，看着像"越用越卡"。
    // 每 2 秒确认一次：容器有尺寸、页面可见，却超过 3 秒没画过，就强制重启循环。
    this._aliveAt = performance.now();
    this._watchdog = setInterval(() => {
      if (!this.renderer || document.visibilityState === 'hidden') return;
      const el = this.container;
      if (!el || !el.isConnected) return;
      const box = el.getBoundingClientRect();
      if (box.width < 4 || box.height < 4) return;
      // 静止停机是有意的，_idleTimer 会自己按秒轻唤醒，别在这里抢着重画
      if (this._idleStopped && this._idleTimer) return;
      if (performance.now() - (this._aliveAt || 0) < 3000) return;
      this.wake(true);
    }, 2000);
    this._loop();
  }

  /* ---- 资源快照：看显存/几何/着色器会不会随反复重建往上爬 ---- */
  // 3 秒一次镜像到容器属性：不开 devtools 就能读到几何/纹理/着色器数量。
  // 静止停机时循环不跑，所以 wake() 里也要补一次，否则属性会一直停在旧值
  /* ---- 每帧分段计时 ----
     t 为 0/未传时只返回当前时刻（用来取起点），否则把 now-t 累加到 name 上。
     只做几次 performance.now 差值，不建对象、不写 DOM，摊到每帧是微秒级 */
  _tap(name, t) {
    const now = performance.now();
    if (t) {
      const d = now - t;
      const p = this._tp || (this._tp = {});
      p[name] = (p[name] || 0) + d;
      // 累计值：窗口会被快照重置，累计值不会，两次读数相减就是"这段时间"的真实分布
      const c = this._tpC || (this._tpC = {});
      c[name] = (c[name] || 0) + d;
    }
    return now;
  }

  _phases() {
    const n = this._tpN || 0;
    const p = this._tp;
    const cn = this._tpCN || 0;
    const c = this._tpC;
    const r = (v, k) => Math.round(((v || 0) / k) * 100) / 100;
    const out = {
      n,
      cam: n ? r(p && p.cam, n) : null,
      dev: n ? r(p && p.dev, n) : null,
      light: n ? r(p && p.light, n) : null,
      draw: n ? r(p && p.draw, n) : null,
      post: n ? r(p && p.post, n) : null,
    };
    if (cn) {
      out.cn = cn;
      out.camS = Math.round((c.cam || 0) * 10) / 10;
      out.devS = Math.round((c.dev || 0) * 10) / 10;
      out.lightS = Math.round((c.light || 0) * 10) / 10;
      out.drawS = Math.round((c.draw || 0) * 10) / 10;
      out.postS = Math.round((c.post || 0) * 10) / 10;
      // 绘制内部再拆三层：scene=场景渲染提交 gpu=等 GPU 画完（开了探针才有） comp=合成贴屏
      out.sceneS = Math.round((c.d1 || 0) * 10) / 10;
      out.gpuS = Math.round((c.gpu || 0) * 10) / 10;
      out.compS = Math.round((c.d2 || 0) * 10) / 10;
    }
    return out;
  }

  _frameStats() {
    const ft = this._ft;
    if (!ft || ft.length < 6) return null;
    // 只统计"连着画"的帧：待机压帧/停机那 300~1000 ms 的间隔不是画不动，算进去会误导
    const v = ft.filter((x) => x < 200).slice().sort((a, b) => a - b);
    if (v.length < 6) return null;
    const q = (k) => Math.round(v[Math.min(v.length - 1, Math.floor(v.length * k))] * 10) / 10;
    return { n: v.length, p50: q(0.5), p90: q(0.9), max: Math.round(v[v.length - 1]) };
  }

  _pushPerf(now, force) {
    if (!this.container) return;
    // force：松手、换轴心这种"刚发生的事"要立刻反映到快照里，不能等下一个 3 秒
    const at = typeof now === 'number' ? now : performance.now();
    if (!force && at - (this._perfAt || 0) < 3000) return;
    this._perfAt = at;
    let snap = null;
    try {
      snap = this._perf();
      this.container.dataset.hdlPerf = JSON.stringify(snap);
    } catch (err) {
      /* ignore */
    }
    // 这一窗口结算完了，分段计时从零开始记（帧间隔直方图在 _perf 里自己滚动）
    this._tp = null;
    this._tpN = 0;
  }

  // 换档只看"手在动"的那几秒（见 _settleQuality）：待机时循环被主动压到 30 帧、
  // 甚至停掉 rAF，那会儿的帧率是省电档，不是画不动。拿它判断性能会一路把分辨率
  // 压到下限，画面越看越糊、锯齿越看越硬


  // 按"这一次拖动"的表现定拖动档的分辨率：手在动的时候才看得出拖不拖得动。
  // 只动拖动档，静止时永远是满档——降档只降"手在动"的那几秒，
  // 不会把一张静止的画面糊掉（那正是之前用 _perfScale 一路压下去的毛病）
  _settleQuality(avgMs) {
    if (!avgMs) return;
    const fps = 1000 / avgMs;
    this._lastDragFps = Math.round(fps * 10) / 10;
    this._lastDragMs = Math.round(avgMs * 10) / 10;
    const scale = this._dragScale || 1;
    let next = scale;
    // 这条线压在 40：这套循环自己记的帧间隔比页面 rAF 报的数偏慢几毫秒，
    // 卡在 55~60 帧之间的正常画面也会被算成 48 帧上下；真掉到 40 才是真跑不动，
    // 那时候再降档才有意义，否则只会把一张已经满帧的画面越压越糊
    if (fps < 40) next = Math.max(0.75, scale * 0.9);
    else if (fps >= 58 && scale < 1) next = Math.min(1, scale * 1.05);
    if (Math.abs(next - scale) < 0.03) return;
    this._dragScale = next;
  }

  // 场景自身的显存/内存估算：几何属性、贴图像素、绘制缓冲、阴影图各算多少。
  // 只在几何/纹理数量变化时重算（平时缓存），免得每帧又遍历一遍
  _memEstimate() {
    const info = this.renderer?.info;
    const gcnt = info?.memory?.geometries ?? null;
    const tcnt = info?.memory?.textures ?? null;
    if (this._memCache && this._memCache.g === gcnt && this._memCache.t === tcnt) {
      return this._memCache;
    }
    const geos = new Set();
    const texs = new Set();
    let geoBytes = 0;
    let texBytes = 0;
    const TEX_SLOTS = [
      'map', 'alphaMap', 'emissiveMap', 'normalMap', 'bumpMap',
      'roughnessMap', 'metalnessMap', 'aoMap', 'envMap',
    ];
    this.scene?.traverse((obj) => {
      const g = obj.geometry;
      if (g && !geos.has(g)) {
        geos.add(g);
        const attrs = g.attributes || {};
        Object.keys(attrs).forEach((k) => {
          geoBytes += attrs[k]?.array?.byteLength || 0;
        });
        if (g.index?.array) geoBytes += g.index.array.byteLength;
      }
      const m = obj.material;
      const list = Array.isArray(m) ? m : m ? [m] : [];
      list.forEach((mt) => {
        TEX_SLOTS.forEach((slot) => {
          const t = mt?.[slot];
          if (!t || texs.has(t) || !t.image) return;
          texs.add(t);
          const im = t.image;
          // mipmap 链再多约 1/3
          texBytes += (im.width || 0) * (im.height || 0) * 4 * 1.34;
        });
      });
    });
    const dom = this.renderer?.domElement;
    // 绘制缓冲按 RGBA8 + 深度各一份算
    const fbBytes = dom ? dom.width * dom.height * 4 * 2 : 0;
    const shadowBytes = 1024 * 1024 * 4;
    const toMB = (b) => Math.round((b / 1048576) * 10) / 10;
    this._memCache = {
      g: gcnt,
      t: tcnt,
      geoMB: toMB(geoBytes),
      texMB: toMB(texBytes),
      fbMB: toMB(fbBytes),
      shadowMB: toMB(shadowBytes),
      totalMB: toMB(geoBytes + texBytes + fbBytes + shadowBytes),
      shrunk: !!this._shrunk,
    };
    return this._memCache;
  }

  _perf() {
    const info = this.renderer?.info;
    const gl = this.renderer?.getContext?.();
    let meshes = 0;
    let lights = 0;
    this.scene?.traverse((obj) => {
      if (obj.isMesh || obj.isSprite) meshes += 1;
      if (obj.isLight) lights += 1;
    });
    // 画了多少次调用，得知道这些调用是谁发的：外壳/家具/设备/特效各占多少
    const count = (root) => {
      let n = 0;
      root?.traverse?.((o) => {
        if ((o.isMesh || o.isSprite) && o.visible) n += 1;
      });
      return n;
    };
    let shellMeshes = 0;
    let furnMeshes = 0;
    this.roomShells?.forEach((sh) => {
      shellMeshes += count(sh.group) - count(sh.furn);
      furnMeshes += count(sh.furn);
    });
    let devMeshes = 0;
    this.devices?.forEach((d) => {
      devMeshes += count(d.group);
    });
    const dom = this.renderer?.domElement;
    // 帧率用"两次快照之间画了多少帧"算，不额外挂计数器
    const fr = info?.render?.frame ?? null;
    const at = performance.now();
    if (this._frameMark && fr != null) {
      const secs = (at - this._frameMark.at) / 1000;
      if (secs > 0.05) this._fpsVal = (fr - this._frameMark.frames) / secs;
    }
    if (fr != null) this._frameMark = { frames: fr, at };
    return {
      geometries: info?.memory?.geometries ?? null,
      textures: info?.memory?.textures ?? null,
      programs: info?.programs?.length ?? null,
      calls: this._sceneCalls ?? info?.render?.calls ?? null,
      triangles: this._sceneTris ?? info?.render?.triangles ?? null,
      frames: info?.render?.frame ?? null,
      meshes,
      lights,
      shellMeshes,
      furnMeshes,
      devMeshes,
      shell: this.shell?.children?.length ?? null,
      devices: this.devices?.length ?? null,
      roomCount: this.rooms?.length ?? null,
      visible: this._visible ?? null,
      lastError: this._lastError || null,
      dpr: this._ratio ?? null,
      buffer: dom ? [dom.width, dom.height] : null,
      contextLost: this.renderer ? this.renderer.getContext?.().isContextLost?.() ?? false : null,
      heapMB: performance.memory
        ? Math.round(performance.memory.usedJSHeapSize / 1048576)
        : null,
      // 一帧真正画了多久（毫秒，指数平滑）：静止停机的调优依据
      drawMs: this._drawMs ? Math.round(this._drawMs * 10) / 10 : null,
      // 分段耗时（每帧平均，毫秒）：cam=取景与相机 dev=设备灯光状态机
      // light=点光调度与涟漪 draw=绘制提交 post=遥测/快照。卡在哪一段，一眼就能看见
      ph: this._phases(),
      // 满帧帧间隔的分布：中位数说明"平时多顺"，p90/最长说明"偶尔卡多久"
      ft: this._frameStats(),
      // 每秒实际绘制的帧数：静止时应该掉到 1 左右
      fps: this._fpsVal ? Math.round(this._fpsVal * 10) / 10 : null,
      idle: !!this._idleStopped,
      // 这一帧是"省电档"（待机压帧/停机）还是满帧跑的：fps 低时要能分清是哪一种
      throttled: !!this._throttled,
      // 上一次拖动时手在动的那几秒里，真正画出多少帧（换档就按它判断）
      dragFps: this._lastDragFps ?? null,
      dragMs: this._lastDragMs ?? null,
      // 拖动档的分辨率系数（1 = 没降档）与上一次换缓冲的耗时（毫秒）
      dragK: Math.round((this._dragScale || 1) * 100) / 100,
      dragN: this._dragN || null,
      rsz: this._rszMs ?? null,
      shadow: this.renderer?.shadowMap?.enabled ?? null,
      shadowPending: !!this._shadowPending,
      // 视锥高度：转视角时它应该一动不动（变了就说明又在重新拟合，画面会跟着缩放）
      fov: this._fitVals ? Math.round(this._fitVals.viewH * 1000) / 1000 : null,
      // 拟合次数：只有换层/改尺寸/换轴心才该涨，转动视角不该涨
      fits: this._fitN || 0,
      // 滚轮缩放倍数（1 = 刚好装下整层）
      zoom: Math.round((this.zoom || 1) * 1000) / 1000,
      // 现在的旋转轴心（空=绕房子中心）
      pivot: this.pivot ? [Math.round(this.pivot.x * 100) / 100, Math.round(this.pivot.z * 100) / 100] : null,
      // 视角与手势状态：调手感时用来判断"到底转了多少、有没有卡在拖动里"
      view: [
        Math.round(this.viewYaw * 100) / 100,
        Math.round(this.viewPitch * 100) / 100,
        this._interacting ? 1 : 0,
        Math.round((this._yawVel || 0) * 100) / 100,
      ],
      anim: this._animWhy || null,
      // 3D 这一块自己占多少：几何 / 贴图 / 绘制缓冲 / 阴影图（MB）
      mem: this._memEstimate(),
    };
  }

  /* ---- 按当前钟点换光：日出后光线从侧面进来，入夜就只剩室内灯 ---- */
  _applySky() {
    const now = new Date();
    const hour = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
    const sky = skyAt(hour);
    const plan = this.viewMode === 'plan';
    const neon = this.skin === 'neon';
    this.sky = sky;

    if (neon) {
      // 霓虹皮肤不吃钟点：固定一套冷光，灯亮起来才有对比，才像一张发光的图纸
      // 背景用渐变贴图而不是纯色，切换楼层/换皮肤来回切也不会闪白
      if (this.scene.background !== NEON_BG) this.scene.background = NEON_BG;
      this.renderer.toneMappingExposure = plan ? 1.08 : 1.2;
      if (this.keyLight) {
        this.keyLight.color.set(0xd6e6ff);
        this.keyLight.intensity = plan ? 2.1 : 2.05;
        this.keyLight.castShadow = !plan;
      }
      // 墙做成玻璃之后不再挡光，室内亮度全靠这三盏：环境光托底、半球光给上下色差、
      // 冷补光勾家具的背光面。数值比实心墙时代整体抬高，否则屋里是一团黑
      if (this.hemiLight) this.hemiLight.intensity = plan ? 1.05 : 1.1;
      if (this.ambLight) this.ambLight.intensity = plan ? 0.7 : 0.78;
      if (this.fillLight) {
        this.fillLight.intensity = plan ? 0.5 : 0.8;
        this.fillLight.color.set(0x7fb6ff);
      }
      if (this.hooks.onSky) this.hooks.onSky(sky);
      const planChangedN = this._planShadow !== plan;
      this._planShadow = plan;
      if (planChangedN) this._dirtyShadow();
      return;
    }

    if (this.scene.background && this.scene.background.isColor) {
      this.scene.background.copy(sky.bg);
    } else {
      this.scene.background = sky.bg.clone();
    }
    this.renderer.toneMappingExposure = sky.exp;

    if (this.keyLight) {
      this.keyLight.color.copy(plan ? KEY_LIGHT_DAY : sky.keyCol);
      // 平面图是图纸：亮度钉死，不受钟点影响，夜里也得看得清地面和家具
      this.keyLight.intensity = plan ? 2.2 : sky.key;
      this.keyLight.castShadow = !plan;
    }
    if (this.hemiLight) this.hemiLight.intensity = plan ? 0.7 : sky.hemi;
    if (this.ambLight) this.ambLight.intensity = plan ? 0.34 : sky.amb;
    if (this.fillLight) {
      // 夜里补光改冷色，像窗外的天光，不要把屋子打成暖黄一团
      this.fillLight.intensity = plan ? 0.3 : sky.fill;
      this.fillLight.color.setHex(sky.night > 0.5 ? 0xb9cbe6 : 0xdde9f4);
    }
    if (this.hooks.onSky) this.hooks.onSky(sky);
    // 阴影图只跟几何和灯光「位置」有关：调亮度/色温不用重画 2048 阴影，
    // 15 秒一次的重算纯属浪费。只有切到平面图（关掉投影）这类结构性变化才需要重算
    const planChanged = this._planShadow !== plan;
    this._planShadow = plan;
    if (planChanged) this._dirtyShadow();
  }

  /* ---- 阴影只在几何/光照骨架变化时重算 ---- */
  _dirtyShadow() {
    if (!this.renderer || !this.renderer.shadowMap) return;
    const sm = this.renderer.shadowMap;
    // 重算一次要把整层一百多个网格重画进 2048² 阴影图，是切楼层里最贵的一步
    // （实测 160~390ms）。几何变了先用"无影"的画面立刻顶上去，
    // 等 200ms 后的空档再把影子补齐——用户先看到的是画面，不是转圈
    sm.enabled = false;
    this._shadowPending = true;
    if (this._shadowTimer) clearTimeout(this._shadowTimer);
    this._shadowTimer = setTimeout(() => {
      this._shadowTimer = null;
      this._shadowPending = false;
      if (!this.renderer) return;
      if (this._interacting) {
        // 正拖着就别在这时候重算，等松手
        this._dirtyShadow();
        return;
      }
      this.renderer.shadowMap.enabled = !this._noShadow();
      this.renderer.shadowMap.needsUpdate = true;
      this._kick();
    }, 200);
  }

  /* ---- 尺寸自适应 ---- */
  _observe() {
    this.ro = new ResizeObserver(() => this._resize());
    this.ro.observe(this.container);
    this._resize();
  }

  _resize(force) {
    if (!this.renderer) return;
    const w = this.container.clientWidth || 600;
    const h = this.container.clientHeight || 400;
    // 页面在后台待久了绘制缓冲已经缩成 64×64：后台期间任何唤醒（状态刷新、
    // 定时器）都不许把它放大回去，否则等于白缩，必须先回到前台再还原
    if (this._shrunk && document.visibilityState === 'hidden') {
      this.width = w;
      this.height = h;
      this.renderer.setSize(64, 64, false);
      return;
    }
    if (!force && w === this.width && h === this.height && this._ratio) return;
    this.width = w;
    this.height = h;
    // 像素比按「总像素预算」封顶：绘制缓冲本身就是显存，深度缓冲也按同尺寸走。
    // 整宅以前是 1.9e6 × 0.64（1024 宽的容器只出 920 px 的缓冲），
    // 再被放大到 2 倍屏上就是"糊成一片"。实测把缓冲从 0.9 倍抬到 1.5 倍，
    // 单帧只多 3.8 ms，而转视角那边合批省下来的是 20 ms 级 —— 这笔换得值。
    // 现在按 4.6e6 像素封顶、上限直接放到屏幕自己的 2 倍：合批之后转视角只要
    // 3 ms 量级（整宅 496 次绘制 → 20 次左右），分辨率才是"糊不糊"的唯一变量
    const dprNow = window.devicePixelRatio || 1;
    const dprCap = Math.min(dprNow, 2);
    const lo = Math.min(1.15, dprNow);
    const budget = 4.6e6;
    const base = Math.max(lo, Math.min(dprCap, Math.sqrt(budget / Math.max(1, w * h))));
    this._baseRatio = base;
    this._heavyK = 1;
    // 手在动和静止用同一个像素比：以前按下就降档、松手再升档，
    // 每换一次都要 setSize + 重建三张帧缓冲，实测那一下就是 100~180 ms 的白帧——
    // 手感上正是"一按下去就顿一下"。降档换来的那点帧率，远不如这一次卡顿显眼；
    // 而且降档后分辨率掉到 1:1 以下，画布本身没开 MSAA，边线立刻变成楼梯。
    // 档位只跟"视图"走（整宅 / 单层），跟"手在不在动"无关：拖动期间绝不重建缓冲
    const full = Math.round(base * this._heavyK * 20) / 20;
    const ratio = Math.max(lo, Math.min(dprCap, full));
    if (!this._ratio || Math.abs(ratio - this._ratio) > 0.06 || force) {
      this._ratio = ratio;
      this.renderer.setPixelRatio(ratio);
    }
    this._dragScaled = false;
    this.renderer.setSize(w, h, false);
    this._initPost();
    // 只有画布长宽比真的变了（窗口/侧栏尺寸变了）才重新拟合取景。
    // 以前这里无条件 _fitCamera()，而拖动结束换回满画质也会走 _resize ——
    // 于是"刚松手 170 ms"就按新的朝向又拟合一次，视锥变了，用户看到的就是
    // 旋转过程中画面自己放大缩小。取景只在切楼层/切视图/窗口变形时重算，
    // 转视角靠 _fitCamera 里预留的转动余量 kSafe 兜住
    const asp = w / Math.max(h, 1);
    if (Math.abs(asp - (this._fitAspect || 0)) > 0.012) this._fitCamera();
    else this._placeCamera(this._fitVals);
  }

  /* ---- 拖动档的分辨率：按下即降、松手复原 ----
     只重建画布缓冲，不碰泛光那几张（拖动期间本来就直接出到画布，不走泛光）。
     重建实测 3~5 ms，不是之前设想的"几十毫秒白帧"，按一下不会顿。
     档位只在整宅 3D 上生效：单层本来就满帧，没必要拿清晰度换手感 */
  _dragK() {
    if (!this.allFloors || this.viewMode === 'plan') return 1;
    return this._dragScale || 1;
  }

  /* 拖动时的绘制缓冲硬上限（约 115 万像素）：与 devicePixelRatio 无关，
     否则 4K/2 倍屏上一按下去就是 400 万像素，怎么调都是幻灯片。
     整宅是二十几间房叠在一起，物体数本身就是单层的两倍多，
     给它更小的档（约 62 万像素）——手在动时这点区别看不出来 */
  _dragPixelCap() {
    if (!this.width || !this.height) return 1.15;
    const heavy = this.allFloors && this.viewMode !== 'plan';
    const budget = heavy ? 5.2e5 : 1.15e6;
    const v = Math.sqrt(budget / Math.max(1, this.width * this.height));
    return Math.min(1.2, Math.max(0.42, Math.round(v * 20) / 20));
  }

  /* 转动时收起"只在静止时看得见"的细碎件：墙裙、天花板轮廓、房间顶线。
     每间房 3~4 个网格，整宅二十几间就是上百次 draw call，而手在动的时候
     它们只是一片糊在一起的白线。松手立刻按当前视图摆回来（连显隐规则一起） */
  _motionLite(on) {
    if (this._motionLiteOn === on) return;
    this._motionLiteOn = on;
    const plan = this.viewMode === 'plan';
    const hide = on && this.allFloors && !plan;
    this.roomShells.forEach((shell) => {
      (shell.skirts || []).forEach((m) => {
        m.visible = !hide && !plan;
      });
      (shell.tops || []).forEach((l) => {
        // 已经被合批替身接管的线不能再亮起来，否则同一条线画两遍
        if (l.userData.batchHeld) return;
        l.visible = !hide && !plan;
      });
    });
    // 灯罩口/出风口/地暖光斑在整宅远景里只有几个像素，转动时更是看不出，
    // 但它们每个设备一份，四十台就是上百次 draw call
    this.devices.forEach((dev) => {
      if (dev.mouth) dev.mouth.visible = !hide;
      if (dev.vent) dev.vent.visible = !hide;
      if (dev.airPad) dev.airPad.visible = !hide && !plan;
    });
  }

  /* ---- 转视角时的家具合批（这是"转起来卡"的主因，实测数据见文件顶部的性能说明）----
     一帧要提交 224 个绘制对象，真机上每个对象约 60 µs 的 CPU 提交成本（GPU 只花 0.1 ms），
     合计 13~16 ms，正好把 16.7 ms 的一帧预算吃干；家具 + 它们各自那圈接触阴影就占 130 多个。
     家具只在"被拖去换位置"时才需要各自独立，转视角时完全静止：这里把整层的家具
     烘成 1 块不透明 + 1 块阴影贴图，转视角期间显示这两块、把原件藏起来，
     松手后立刻换回原件——静止画面一个像素都不变，对象数从 224 掉到 90 上下。 */
  _dropMotionBatches() {
    this._mBatchMeshes = [];
    (this._mBatchOrig || []).forEach((o) => {
      o.userData.batchHeld = false;
    });
    this._mBatchOrig = [];
    (this._mBatchGhost || []).forEach((o) => {
      o.visible = true;
    });
    this._mBatchGhost = [];
    this._batchState = false;
    const g = this._mBatchGroup;
    if (!g) return;
    g.traverse((o) => {
      if (o.isMesh || o.isLine || o.isLineSegments) {
        o.geometry?.dispose?.();
        dropMat(o.material);
      }
    });
    g.parent?.remove(g);
    this._mBatchGroup = null;
  }

  /* 把一批网格合成一块：世界坐标（相对外壳）烘进顶点，颜色烘进顶点色。
     顶点直接用预分配的 Float32Array 写：整宅要烘十几万个顶点，
     以前"clone → toNonIndexed → 一个个 push 进普通数组"光是搬数据就一百多毫秒，
     现在是两趟：先数总数、再按下标写，连几何体都不用复制 */
  _bakeBatch(items, mat, useUv) {
    if (!items.length) return null;
    const srcCount = (g) => (g.index ? g.index.count : g.attributes.position.count);
    let total = 0;
    items.forEach((it) => {
      total += srcCount(it.geo);
    });
    if (!total) return null;
    const P = new Float32Array(total * 3);
    const N = new Float32Array(total * 3);
    const C = new Float32Array(total * 3);
    const U = useUv ? new Float32Array(total * 2) : null;
    const v = new THREE.Vector3();
    const nm = new THREE.Matrix3();
    let o3 = 0;
    let o2 = 0;
    items.forEach((it) => {
      const g = it.geo;
      const posA = g.attributes.position;
      if (!posA) return;
      const norA = g.attributes.normal;
      const uvA = g.attributes.uv;
      const colA = g.attributes.color;
      const idx = g.index;
      const cnt = idx ? idx.count : posA.count;
      nm.getNormalMatrix(it.mtx);
      for (let i = 0; i < cnt; i += 1) {
        const vi = idx ? idx.getX(i) : i;
        v.fromBufferAttribute(posA, vi).applyMatrix4(it.mtx);
        P[o3] = v.x;
        P[o3 + 1] = v.y;
        P[o3 + 2] = v.z;
        if (norA) {
          v.fromBufferAttribute(norA, vi).applyMatrix3(nm).normalize();
          N[o3] = v.x;
          N[o3 + 1] = v.y;
          N[o3 + 2] = v.z;
        }
        if (colA) {
          // 顶点色要乘上材质色（和材质不透明度）：灯罩/玻璃是"白色 + 0.14 不透明度"，
          // 只取顶点色会把这层 0.14 丢掉，整片变成刺眼的白
          C[o3] = colA.getX(vi) * it.color.r;
          C[o3 + 1] = colA.getY(vi) * it.color.g;
          C[o3 + 2] = colA.getZ(vi) * it.color.b;
        } else {
          C[o3] = it.color.r;
          C[o3 + 1] = it.color.g;
          C[o3 + 2] = it.color.b;
        }
        if (U) {
          U[o2] = uvA ? uvA.getX(vi) : 0;
          U[o2 + 1] = uvA ? uvA.getY(vi) : 0;
          o2 += 2;
        }
        o3 += 3;
      }
    });
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(P, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(N, 3));
    if (U) merged.setAttribute('uv', new THREE.BufferAttribute(U, 2));
    merged.setAttribute('color', new THREE.BufferAttribute(C, 3));
    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, mat);
    mesh.receiveShadow = !mat.transparent;
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = false;
    mesh.userData.motionBatch = true;
    return mesh;
  }

  /* 房间描边线合成一条 LineSegments：霓虹皮肤下每间房有 4~6 条发光线（房脚轮廓、
     墙棱、顶线），6 间房就是 30 多次 draw call，而它们全都静止不动。
     线不能按点序直接拼（Line/Loop/LineSegments 三种拓扑），统一拆成"点对"再合；
     颜色 × 不透明度烘进顶点色，混合模式（加色/普通）分两桶 */
  _bakeLineBatch(items, additive) {
    if (!items.length) return null;
    const P = [];
    const C = [];
    const v = new THREE.Vector3();
    items.forEach((it) => {
      const pos = it.geo.attributes.position;
      if (!pos) return;
      const n = pos.count;
      const col = it.color;
      const emit = (i, j) => {
        v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(it.mtx);
        P.push(v.x, v.y, v.z);
        v.set(pos.getX(j), pos.getY(j), pos.getZ(j)).applyMatrix4(it.mtx);
        P.push(v.x, v.y, v.z);
        C.push(col.r, col.g, col.b, col.r, col.g, col.b);
      };
      if (it.kind === 'segments') {
        for (let i = 0; i + 1 < n; i += 2) emit(i, i + 1);
      } else if (it.kind === 'loop') {
        for (let i = 0; i < n; i += 1) emit(i, (i + 1) % n);
      } else {
        for (let i = 0; i + 1 < n; i += 1) emit(i, i + 1);
      }
    });
    if (!P.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
    geo.computeBoundingSphere();
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    const line = new THREE.LineSegments(geo, mat);
    line.matrixAutoUpdate = false;
    line.userData.motionBatch = true;
    return line;
  }

  _buildMotionBatches() {
    if (this._interacting || this._gliding) {
      // 手正在动的时候别重建：这一下要遍历整栋、烘十几万顶点，
      // 正好撞在用户拖拽的那一帧上就是一次硬卡。等手停下来再烘
      this._mBatchStale = true;
      return;
    }
    this._dropMotionBatches();
    this._mBatchVer = this._roomVer;
    const shell = this.shell;
    if (!shell) return;
    this.scene.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(shell.matrixWorld).invert();
    const lit = [];
    const soft = new Map();
    const addLines = [];
    const plainLines = [];
    const orig = [];
    const ghost = [];
    const tmp = new THREE.Matrix4();
    const take = (o) => {
      if (Array.isArray(o.material)) return;
      if (!o.visible || !o.material) return;
      const m = o.material;
      o.updateWorldMatrix(true, false);
      tmp.multiplyMatrices(inv, o.matrixWorld);
      // 描边线：房间轮廓/墙棱/顶线，全部静止，按混合模式分两类合成
      if (o.isLine || o.isLineSegments || o.isLineLoop) {
        if (!m.color || !o.geometry?.attributes?.position) return;
        const col = m.color.clone().multiplyScalar(m.opacity ?? 1);
        const item = {
          geo: o.geometry,
          mtx: tmp.clone(),
          color: col,
          kind: o.isLineSegments ? 'segments' : o.isLineLoop ? 'loop' : 'strip',
        };
        (m.blending === THREE.AdditiveBlending ? addLines : plainLines).push(item);
        o.userData.batchHeld = true;
        orig.push(o);
        return;
      }
      // 精灵光晕：转视角时直接收起来（运动帧本来就不走泛光，光点只剩几个像素）
      if (o.isSprite) {
        ghost.push(o);
        return;
      }
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      // 不透明：墙、地板、家具、设备本体 —— Standard/Phong 都并到同一块 Standard 上，
      // 颜色烘进顶点色（几何自带的顶点色照样乘进去，见 _bakeBatch）
      if (
        !m.map &&
        !m.transparent &&
        (m.isMeshStandardMaterial || m.isMeshPhongMaterial || m.isMeshLambertMaterial)
      ) {
        lit.push({ geo: o.geometry, mtx: tmp.clone(), color: m.color || { r: 1, g: 1, b: 1 } });
        o.userData.batchHeld = true;
        orig.push(o);
        return;
      }
      // 其余（灯罩、灯带、光池、光斑、玻璃隔断、接触阴影、带贴图的地毯织物）：
      // 一律照原材质的"贴图 / 单双面 / 混合模式 / 是否半透 / 不透明度"分桶，
      // 材质直接克隆原件 —— 少一样都可能让画面变样：
      // 丢掉光池那张径向贴图，整块面就成了刺眼的白六棱块；透明度没带过去，
      // 0.14 的灯罩口会变成实心白；强制双面会让加色面亮一倍
      if (m.color || m.map) {
        const key = [
          m.map ? m.map.uuid : '-',
          m.side,
          m.blending,
          m.transparent ? 1 : 0,
          (m.opacity ?? 1).toFixed(2),
        ].join('|');
        let bucket = soft.get(key);
        if (!bucket) {
          bucket = { base: m, items: [] };
          soft.set(key, bucket);
        }
        bucket.items.push({ geo: o.geometry, mtx: tmp.clone(), color: m.color || { r: 1, g: 1, b: 1 } });
        o.userData.batchHeld = true;
        orig.push(o);
        return;
      }
      // 其余（自定义着色器的光锥之类）不参与合批，原样留着画
    };
    // 从场景根往下走：房间在 shell 里，设备组和灯罩却是直接挂在场景上的，
    // 只遍历 shell 会漏掉四十台设备的二百来个零件（实测漏掉后仍有 242 次绘制）
    const walk = (node) => {
      const kids = node.children;
      for (let i = 0; i < kids.length; i += 1) {
        const o = kids[i];
        if (!o.visible) continue;
        if (o === this.sky) continue;
        if (o.userData && (o.userData.noBatch || o.userData.motionBatch)) continue;
        if (!Array.isArray(o.material)) take(o);
        if (o.children.length) walk(o);
      }
    };
    walk(this.scene);
    if (!lit.length && !soft.size && !addLines.length && !plainLines.length) {
      this._mBatchGhost = ghost;
      return;
    }
    const group = new THREE.Group();
    const made = [];
    const a = this._bakeBatch(
      lit,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.76, metalness: 0.08 })
    );
    if (a) made.push(a);
    const la = this._bakeLineBatch(addLines, true);
    if (la) made.push(la);
    const lp = this._bakeLineBatch(plainLines, false);
    if (lp) made.push(lp);
    // 其它材质一律"克隆原件 + 打开顶点色"：贴图、混合模式、单双面、透明度
    // 全都照原样，只有几何被并起来。vColor 只带材质色（不预乘不透明度），
    // 透明度留在材质上，半透和加色面的衰减才和原件一模一样
    soft.forEach((bucket) => {
      const base = bucket.base;
      const mat = base.clone();
      mat.userData = {}; // 克隆体自己负责回收（原件那份是共享缓存的，不能 Dispose 它）
      mat.vertexColors = true;
      const mesh = this._bakeBatch(bucket.items, mat, !!base.map);
      if (mesh) made.push(mesh);
    });
    made.forEach((mesh) => {
      mesh.visible = false;
      // 半透/加色的后画：不透明那块先铺深度，替身这一帧的遮挡关系才对
      if (mesh.material.transparent) mesh.renderOrder = 2;
      group.add(mesh);
    });
    shell.add(group);
    this._mBatchGroup = group;
    this._mBatchMeshes = made;
    this._mBatchOrig = orig;
    this._mBatchGhost = ghost;
    // 预热：这十几块替身材质的着色器第一次上屏要现场编译，实测能顶到几百毫秒。
    // 趁现在手还没动、刚烘完的空档先画一帧把它编出来，
    // 用户第一次按下拖动时就不会再撞上那一下
    if (made.length) {
      this._batchOn(true);
      this._draw();
      this._batchOn(false);
    }
  }

  // 转视角/平移期间换成合批替身；手一停（tick 里判到不再动）换回原件
  _batchOn(on) {
    if (this._batchState === on) return;
    const meshes = this._mBatchMeshes || [];
    if (!meshes.length) return;
    this._batchState = on;
    meshes.forEach((m) => {
      m.visible = on;
    });
    (this._mBatchOrig || []).forEach((o) => {
      o.visible = !on;
    });
    (this._mBatchGhost || []).forEach((o) => {
      o.visible = !on;
    });
  }

  // 现在拖动期间不再改像素比（见 _resize 里的说明）：
  // 换档要重建帧缓冲，那 100 ms 白帧比省下来的几毫秒值钱，所以这里只保留接口
  _applyDragRatio() {
    this._dragScaled = false;
  }

  /* ---- 泛光（bloom）----
     场景先画进一张带 MSAA 的 HDR 目标，再抽亮度、四分之一分辨率两次高斯模糊、
     最后叠加合成到屏幕。三步全在小图上跑，代价约 2~3 ms，换来的是灯、边缘线、
     光池自己"发光"的那层氛围——暗场里没有这层，画面就是一块块哑光板子 */
  _initPost() {
    const r = this.renderer;
    if (!r) return;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    // 尺寸按 32 取整：像素比每抖动 0.02 就重建三张帧缓冲，代价是几十毫秒的白帧，
    // 而那点分辨率差根本看不出来。取整之后小幅换档复用同一张缓冲
    const q = (v) => Math.max(32, Math.round(v / 32) * 32);
    const w = q(size.x);
    const h = q(size.y);
    if (this._postW === w && this._postH === h && this._rtMain) return;
    this._postW = w;
    this._postH = h;
    if (this._rtMain) {
      this._rtMain.dispose();
      this._rtA.dispose();
      this._rtB.dispose();
      if (this._rtFast) this._rtFast.dispose();
    }
    const opts = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
    };
    // 采样从 4 降到 2：这张 HDR 目标本身就按 1.5 倍分辨率超采样，4 倍 MSAA 等于
    // 每个像素再算四遍，核显上光这一次 resolve 就要好几毫秒；2 倍在超采样之上
    // 已经看不出边缘差别，带宽却省一半
    this._rtMain = new THREE.WebGLRenderTarget(w, h, { ...opts, samples: 2 });
    // 手在动（含惯性滑行）时用的那张：不开 MSAA。不是为了省分辨率——
    // 分辨率跟静止时一模一样，是为了省掉每帧一次的全屏 resolve（实测 4 ms）。
    // 走它而不是"直出画布"的原因：直出画布和离屏是两套着色器变体，
    // 按下/松手各切一次就要现编译，那一下正好掉 30~100 ms 的帧
    this._rtFast = new THREE.WebGLRenderTarget(w, h, { ...opts, samples: 0 });
    // 显存是懒分配的：这张目标第一次真的往里画时才建 FBO/纹理，那一下正好撞在
    // "第一次按下鼠标"上（实测 60 ms 一帧）。这里先清一次把它摸热
    r.setRenderTarget(this._rtFast);
    r.clear();
    const bw = Math.max(2, Math.floor(w / 4));
    const bh = Math.max(2, Math.floor(h / 4));
    const bopts = { ...opts, depthBuffer: false };
    this._rtA = new THREE.WebGLRenderTarget(bw, bh, bopts);
    this._rtB = new THREE.WebGLRenderTarget(bw, bh, bopts);

    if (!this._postScene) {
      this._postScene = new THREE.Scene();
      this._postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      const geo = new THREE.PlaneGeometry(2, 2);
      const vs = `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
      `;
      this._matBright = new THREE.ShaderMaterial({
        uniforms: { tDiffuse: { value: null }, threshold: { value: 0.58 } },
        vertexShader: vs,
        fragmentShader: `
          uniform sampler2D tDiffuse; uniform float threshold; varying vec2 vUv;
          void main() {
            vec3 c = texture2D(tDiffuse, vUv).rgb;
            float l = max(max(c.r, c.g), c.b);
            float k = max(l - threshold, 0.0) / max(l, 0.0001);
            gl_FragColor = vec4(c * k, 1.0);
          }
        `,
      });
      this._matBlur = new THREE.ShaderMaterial({
        uniforms: { tDiffuse: { value: null }, dir: { value: new THREE.Vector2(1, 0) } },
        vertexShader: vs,
        fragmentShader: `
          uniform sampler2D tDiffuse; uniform vec2 dir; varying vec2 vUv;
          void main() {
            vec3 s = texture2D(tDiffuse, vUv).rgb * 0.227027;
            s += texture2D(tDiffuse, vUv + dir * 1.3846).rgb * 0.316216;
            s += texture2D(tDiffuse, vUv - dir * 1.3846).rgb * 0.316216;
            s += texture2D(tDiffuse, vUv + dir * 3.2308).rgb * 0.070270;
            s += texture2D(tDiffuse, vUv - dir * 3.2308).rgb * 0.070270;
            gl_FragColor = vec4(s, 1.0);
          }
        `,
      });
      this._matComp = new THREE.ShaderMaterial({
        uniforms: {
          tColor: { value: null },
          tBloom: { value: null },
          strength: { value: 0.85 },
          exposure: { value: 0.95 },
          uTexel: { value: new THREE.Vector2(1 / 1024, 1 / 1024) },
          uAA: { value: 0 },
        },
        vertexShader: vs,
        fragmentShader: `
          uniform sampler2D tColor; uniform sampler2D tBloom;
          uniform float strength; uniform float exposure;
          uniform vec2 uTexel; uniform float uAA;
          varying vec2 vUv;
          vec3 aces(vec3 x) {
            return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
          }
          vec3 toSRGB(vec3 c) {
            c = max(c, vec3(0.0));
            return mix(1.055 * pow(c, vec3(0.41666)) - 0.055, c * 12.92, step(c, vec3(0.0031308)));
          }
          /* 运动帧没有 MSAA（那张目标是为了省掉全屏 resolve 特意不开采样的），
             边缘就会是一级级台阶。这里补一道紧凑的 FXAA：只在 uAA=1（手在动）时
             采样四邻域、按亮度差找边方向，沿边做一次加权平均。静止帧 uAA=0，
             一个额外采样都不做，清晰度不受影响。9 次纹理取值在核显上约 0.4 ms */
          vec3 edgeAA(vec2 uv) {
            vec3 m = texture2D(tColor, uv).rgb;
            if (uAA < 0.5) return m;
            vec3 nw = texture2D(tColor, uv + vec2(-1.0, -1.0) * uTexel).rgb;
            vec3 ne = texture2D(tColor, uv + vec2( 1.0, -1.0) * uTexel).rgb;
            vec3 sw = texture2D(tColor, uv + vec2(-1.0,  1.0) * uTexel).rgb;
            vec3 se = texture2D(tColor, uv + vec2( 1.0,  1.0) * uTexel).rgb;
            vec3 lum = vec3(0.299, 0.587, 0.114);
            float lM = sqrt(max(dot(m, lum), 0.0));
            float lNW = sqrt(max(dot(nw, lum), 0.0));
            float lNE = sqrt(max(dot(ne, lum), 0.0));
            float lSW = sqrt(max(dot(sw, lum), 0.0));
            float lSE = sqrt(max(dot(se, lum), 0.0));
            float lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE)));
            float lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
            if (lMax - lMin < 0.055 * lMax + 0.008) return m;
            vec2 dir = vec2(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
            float reduce = max((lNW + lNE + lSW + lSE) * 0.031, 1.0 / 128.0);
            float rcp = 1.0 / (min(abs(dir.x), abs(dir.y)) + reduce);
            dir = clamp(dir * rcp, vec2(-8.0), vec2(8.0)) * uTexel;
            vec3 a = 0.5 * (texture2D(tColor, uv + dir * (1.0 / 3.0 - 0.5)).rgb
                          + texture2D(tColor, uv + dir * (2.0 / 3.0 - 0.5)).rgb);
            vec3 b = a * 0.5 + 0.25 * (texture2D(tColor, uv - dir * 0.5).rgb
                                     + texture2D(tColor, uv + dir * 0.5).rgb);
            float lb = sqrt(max(dot(b, lum), 0.0));
            return (lb < lMin || lb > lMax) ? a : b;
          }
          void main() {
            vec3 c = edgeAA(vUv) + texture2D(tBloom, vUv).rgb * strength;
            gl_FragColor = vec4(toSRGB(aces(c * exposure)), 1.0);
          }
        `,
      });
      this._postQuad = new THREE.Mesh(geo, this._matBright);
      this._postQuad.frustumCulled = false;
      this._postScene.add(this._postQuad);
    }
  }

  // 全屏一 pass：把某个材质贴到屏幕上
  _blit(mat, target) {
    this._postQuad.material = mat;
    this.renderer.setRenderTarget(target || null);
    this.renderer.clear();
    this.renderer.render(this._postScene, this._postCam);
  }

  _draw() {
    const r = this.renderer;
    // 抗锯齿只在"手在动"的那几帧开：静止帧走的是开了采样的目标，再叠一道
    // 边缘平均只会把画面磨软，那正是用户说的"糊"
    if (this._matComp && this._rtMain) {
      const u = this._matComp.uniforms;
      u.uAA.value = this._interacting || this._gliding || this._windOnly ? 1 : 0;
      u.uTexel.value.set(1 / this._rtMain.width, 1 / this._rtMain.height);
    }
    // 泛光流程（提亮 + 横竖两遍模糊 + 合成）：静止帧和运动帧共用同一套，
    // 这样按下/松手只是"降采样 + 省一次 resolve"，亮度和颜色不会跳
    const bloomComp = (srcTex, strength) => {
      if (this.viewMode === 'plan' || !strength) {
        this._matComp.uniforms.tColor.value = srcTex;
        this._matComp.uniforms.tBloom.value = srcTex;
        this._matComp.uniforms.strength.value = 0;
        this._matComp.uniforms.exposure.value = r.toneMappingExposure || 0.95;
        this._blit(this._matComp, null);
        return;
      }
      this._matBright.uniforms.tDiffuse.value = srcTex;
      this._blit(this._matBright, this._rtA);
      const px = 1 / this._rtA.width;
      const py = 1 / this._rtA.height;
      this._matBlur.uniforms.tDiffuse.value = this._rtA.texture;
      this._matBlur.uniforms.dir.value.set(px * 1.4, 0);
      this._blit(this._matBlur, this._rtB);
      this._matBlur.uniforms.tDiffuse.value = this._rtB.texture;
      this._matBlur.uniforms.dir.value.set(0, py * 1.4);
      this._blit(this._matBlur, this._rtA);
      this._matComp.uniforms.tColor.value = srcTex;
      this._matComp.uniforms.tBloom.value = this._rtA.texture;
      this._matComp.uniforms.strength.value = strength;
      this._matComp.uniforms.exposure.value = r.toneMappingExposure || 0.95;
      this._blit(this._matComp, null);
    };
    this._bloomComp = bloomComp;
    // 手在动 / 惯性滑行：场景画进"不开 MSAA"的那张目标，再一道合成贴到屏幕。
    // 分辨率跟静止时一样（不再降档，所以拖动时不会满屏楼梯），省掉的只是
    // 每帧一次的全屏 resolve；更重要的是它和静止走的是同一套着色器变体，
    // 按下、松手都不再因为"直出画布 ↔ 离屏"切换而现编译（那一下就是 30~100 ms）
    const fast = (this._interacting || this._gliding || this._windOnly) && this._rtFast;
    if (fast) {
      r.setRenderTarget(this._rtFast);
      r.clear();
      let __d = performance.now();
      r.render(this.scene, this.camera);
      __d = this._tap('d1', __d);
      // 可选：强制等 GPU 画完，才能把"提交耗时"和"GPU 耗时"分开（定位卡顿用）
      if (this._probeGPU) {
        r.getContext().finish();
        __d = this._tap('gpu', __d);
      }
      this._sceneCalls = r.info.render.calls;
      this._sceneTris = r.info.render.triangles;
      bloomComp(this._rtFast.texture, this.allFloors ? 0.9 : 0.8);
      this._tap('d2', __d);
      return;
    }
    if (!this._rtMain) {
      // 刚挂载、尺寸还没量到：先直出，下一帧就有离屏目标了
      r.setRenderTarget(null);
      r.render(this.scene, this.camera);
      return;
    }
    r.setRenderTarget(this._rtMain);
    r.clear();
    r.render(this.scene, this.camera);
    // 场景这一 pass 的真实开销：泛光会在后面把 info 覆盖成一次全屏 quad，
    // 所以先存一份，性能面板读的是它
    this._sceneCalls = r.info.render.calls;
    this._sceneTris = r.info.render.triangles;

    if (this.viewMode === 'plan') {
      // 平面图纸不需要氛围光，合成时强度 0 = 只过一遍色调映射
      bloomComp(this._rtMain.texture, 0);
      return;
    }
    bloomComp(this._rtMain.texture, this.allFloors ? 0.9 : 0.8);
  }

  /* ---- 拖动档位：转动视角时按"能动就行"渲染，松手立刻回满画质 ---- */
  _beginInteract() {
    if (this._interacting) {
      this._interactAt = performance.now();
      return;
    }
    this._interacting = true;
    this._interactAt = performance.now();
    // 这次拖动跑得怎么样，松手时算总账。时钟用 performance.now 差值：
    // clock.getDelta 会被别处的唤醒调用消费掉，拿它算出来的间隔会小到失真
    this._dragDt = 0;
    this._dragN = 0;
    this._dragPrev = performance.now();
    // 拖动时什么都留着：关阴影会换着色器变体（按下去那一帧现编译 = 卡一下），
    // 关灯光光晕则是"一按灯就灭、松手又亮"的闪。实测这些一起开着照样满帧，
    // 画面连续比省那几毫秒值钱。唯一收起来的是名字标签：
    // 几十个 DOM 每帧重新投影、重排，那才是真正吃主线程的部分
    if (this.labelHost) this.labelHost.classList.add('dragging');
    // 手按下去的瞬间，还没走完的缩放动画要就地收尾：一边转一边缩是最难受的组合。
    // 直接落到目标值（一帧的事），而不是把目标清掉——清掉会把画面卡在半大不小的档上
    if (this._zoomTo) {
      this.zoom = this._zoomTo;
      this._zoomTo = null;
      this._placeCamera(this._fitVals);
    }
    clearTimeout(this._restoreTimer);
    // 按下不再改像素比：换档要重建帧缓冲，那一下就是 100 ms 级的白帧
    this._applyDragRatio();
    this._motionLite(true);
    // 只有"转视角/平移"才换家具合批替身：家具/房间/设备被拖的时候，
    // 被拖的那件必须留着原件，否则拖的是看不见的替身
    const kind = this._interactKind;
    this._batchOn(kind === 'orbit' || kind === 'pan');
    this._kick();
  }

  _endInteract() {
    if (!this._interacting) return;
    this._interacting = false;
    // 转动时收起来的墙裙/顶线按当前视图重新摆回来（这一步就是满画质那一帧）
    this._motionLite(false);
    // 阴影还在等重算（刚切过楼层/搬过设备）就先别开回来，否则会拿上一层楼的
    // 旧阴影图先糊一帧；等定时器到点自己开回来
    if (this.renderer && !this._shadowPending) this.renderer.shadowMap.enabled = !this._noShadow();
    // 名字标签等"画面彻底停住"之后再由主循环放回来（见 tick 里的 _labelsBack）：
    // 松手那一瞬间同时做"泛光恢复 + 66 个标签重排"会连掉两三帧
    this._labelsBack = !!this.labelHost;
    // 拿这次拖动的真实帧率定档位：拖得动就保持高分辨率，拖不动才降一档
    const dragN = this._dragN || 0;
    if (dragN >= 12) this._settleQuality(this._dragDt / (dragN - 4));
    this._dragDt = 0;
    this._dragN = 0;
    // 松手这一帧先按当前（拖动档）尺寸把满画质画出来：绘制缓冲的一次重建
    // 十几毫秒，撞在"松开手"那一下最容易被看出来，等画面稳住再换回满档。
    // 换档本身要重建绘制缓冲（这台机器 5~8 ms），所以必须等惯性滑行彻底停下再换，
    // 否则滑行那几十毫秒里会"顿一下"，看着就是没转顺
    if (this._dragScaled) this._queueRestore(170);
    this._pushPerf(0, true);
    // 松手这一帧不再强制"立刻满画质直出"：阴影、标签都错开了，泛光回来那一帧
    // 多花 2~3 ms 可以摊到下一帧，硬直出反而会挤在同一帧里掉帧
    this._lastPaint = performance.now();
    this.wake(true);
  }

  _queueRestore(delay, tries) {
    clearTimeout(this._restoreTimer);
    const n = tries || 0;
    this._restoreTimer = setTimeout(() => {
      if (this._interacting || !this.renderer) return;
      // 还在滑行就先别换档：再等一小段
      if ((this._yawVel || this._pitchVel) && n < 12) {
        this._queueRestore(90, n + 1);
        return;
      }
      this._dragScaled = false;
      this._resize(true);
      this._kick();
    }, delay);
  }

  _bounds() {
    // 户型是静态的：转动视角时每帧都重算一遍纯属浪费（还制造 GC），
    // 房间集合/尺寸变了才清缓存
    if (this._bCache && this._bCache.ver === this._roomVer) return this._bCache.b;
    if (!this.rooms.length) {
      return { x0: -3, x1: 3, z0: -3, z1: 3, h: 2.8 };
    }
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, h = 0;
    let y0 = 0;
    let y1 = 0;
    this.rooms.forEach((r) => {
      x0 = Math.min(x0, r.x - r.w / 2);
      x1 = Math.max(x1, r.x + r.w / 2);
      z0 = Math.min(z0, r.z - r.d / 2);
      z1 = Math.max(z1, r.z + r.d / 2);
      h = Math.max(h, r.h);
      // 3D 整宅是叠起来的，取景必须知道整栋从哪层地板到哪层墙顶
      const ry = r.y0 || 0;
      y0 = Math.min(y0, ry);
      y1 = Math.max(y1, ry + r.h);
    });
    const b = { x0, x1, z0, z1, h, y0, y1: Math.max(y1, h) };
    this._bCache = { ver: this._roomVer, b };
    return b;
  }

  // 取景中心：默认是这层/这栋房子的中心；点中某件家具、某面墙或某个设备后换成那个对象，
  // 于是"转视角"就成了"绕着它转"，看细节时不用先把房子拖到画面正中
  _viewCenter(b) {
    const c = this._fitCenter || (this._fitCenter = new THREE.Vector3());
    const pv = this.pivot;
    // 看整层时中心抬到层高四成，凑近看家具时压低到三成：家具本身才半米高，
    // 中心还吊在半空就等于把焦点摆在画面下沿
    const cy = pv
      ? (pv.y0 || 0) + b.h * 0.3
      : this.allFloors
        ? ((b.y0 || 0) + (b.y1 || b.h)) / 2
        : b.h * 0.42;
    c.set(pv ? pv.x : (b.x0 + b.x1) / 2, cy, pv ? pv.z : (b.z0 + b.z1) / 2);
    return c;
  }

  // 只重摆相机、不重新拟合：视锥尺寸沿用上一次拟合的结果，转视角时画面不会
  // 一边转一边自己缩放（那正是转起来发晕、觉得不跟手的原因），也省掉每帧两轮
  // 八个角点的投影迭代——那是拖动期账面上最大的一笔 CPU
  _placeCamera(f) {
    if (!f) {
      this._fitCamera();
      return;
    }
    const cam = this.camera;
    const H = Math.max(this.height, 1);
    const cp = Math.cos(this.viewPitch);
    const dir = this._fitDir || (this._fitDir = new THREE.Vector3());
    dir.set(
      Math.sin(this.viewYaw) * cp,
      Math.sin(this.viewPitch),
      Math.cos(this.viewYaw) * cp
    );
    const center = this._fitCenter || (this._fitCenter = new THREE.Vector3());
    // 轴心换人时取景中心是滑过去的（见循环里的 _camAt），不要一下子跳
    const at = this._camAt || (this._camAt = { x: f.cx, z: f.cz });
    center.set(at.x, f.cy, at.z);
    const zoom = this.zoom || 1;
    const px = this.panOff?.x || 0;
    const py = this.panOff?.y || 0;
    const right = this._fitRight || (this._fitRight = new THREE.Vector3());
    const upv = this._fitUp || (this._fitUp = new THREE.Vector3());
    const setFrustum = (w2, h2) => {
      cam.left = -w2 / 2;
      cam.right = w2 / 2;
      cam.top = h2 / 2;
      cam.bottom = -h2 / 2;
      cam.updateProjectionMatrix();
    };
    // 摆相机：先从零位摆到 center + dir*40，再叠加居中偏移和平移量。
    // 每次都从零位重算，不累加，避免多帧之后漂移
    const place = (wpp) => {
      cam.position.copy(center).addScaledVector(dir, 40);
      cam.lookAt(center);
      cam.updateMatrixWorld();
      if (f.sx || f.sy || px || py) {
        const e = cam.matrixWorld.elements;
        right.set(e[0], e[1], e[2]);
        upv.set(e[4], e[5], e[6]);
        cam.position
          .addScaledVector(right, f.sx + px * wpp)
          .addScaledVector(upv, f.sy + py * wpp);
        cam.updateMatrixWorld();
      }
    };

    // 取景是紧着"切视图那一刻的俯仰"算的。俯仰变了以后，同一栋楼在竖直方向占的比例就变了
    // （五层叠起来尤其明显），所以这里按当前朝向实测一遍：装不下就等比放大视锥。
    // 只放大、不缩小，而且水平方向因为角点是外接圆、投影恒定，所以横着转多少圈
    // 画面大小都不会动；往下压到接近平视时，整栋楼会平稳地退一点，不会被上下裁掉
    let s = 1;
    const corners = this._corners;
    const canScale =
      !this.plan && corners && corners.length && f.regionW > 0 && f.regionH > 0 &&
      this.viewMode !== 'plan' &&
      f.regionLeft < 0 && f.regionRight > 0 && f.regionBottom < 0 && f.regionTop > 0;
    if (canScale) {
      setFrustum(f.viewW, f.viewH);
      place(f.viewH / H);
      const v = this._fitV || (this._fitV = new THREE.Vector3());
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let i = 0; i < corners.length; i += 1) {
        v.copy(corners[i]).applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix);
        if (v.x < x0) x0 = v.x;
        if (v.x > x1) x1 = v.x;
        if (v.y < y0) y0 = v.y;
        if (v.y > y1) y1 = v.y;
      }
      // 视锥放大 s 倍，NDC 就整体除以 s：按取景区四条边分别反算，取最大的那个。
      // 这个 s 就是"当前俯仰下刚好塞满取景区"的倍率，所以压低视角时
      // 画面既不会被裁，也不会缩在中间空一大片
      const need = Math.max(
        x1 / f.regionRight,
        x0 / f.regionLeft,
        y1 / f.regionTop,
        y0 / f.regionBottom
      );
      // 上限 2.2 倍（再极端就留点边），下限 0.66 倍（别把镜头怼进户型里）；
      // 乘 1.03 是给"居中偏移不完全对称"留的一点呼吸，免得贴着画布边
      s = Math.min(2.2, Math.max(0.66, need)) * 1.03;
    }

    const vw = f.viewW * s * zoom;
    const vh = f.viewH * s * zoom;
    setFrustum(vw, vh);
    this._wpp = vh / H;
    place(this._wpp);
  }

  _fitCamera() {
    const W = Math.max(this.width, 1);
    const H = Math.max(this.height, 1);
    const aspect = W / H;
    const cam = this.camera;
    const b = this._bounds();

    // 取景框要连墙顶一起算：视角压低时墙会顶出画面，只按半层高拟合会被裁掉一角。
    // 平面视图是俯视图纸，只看地面那一层就够了
    const plan3 = this.viewMode === 'plan';
    const bottomY = plan3 ? 0 : b.y0 || 0;
    const topY = plan3
      ? 0.02
      : (b.y0 || 0) + Math.max((b.y1 || b.h) - (b.y0 || 0), 1.2) * 0.92;
    // 有轴心时只框住它周围一小块：这时候的诉求是"凑近看这件家具/这面墙"，
    // 取景还按整层算的话，围着它转就会把户型拖出画面
    const pv = this.pivot;
    // 取景按"绕一圈都一样大"来算：用外接圆代替矩形的四个角。
    // 用矩形的角算的话，转到斜向 45° 时投影会涨到 1.41 倍，只能靠余量硬兜；
    // 换成外接圆之后任意朝向的投影都相同，机身可以转满 360°，画面也不会裁角
    let fitCx;
    let fitCz;
    let fitR;
    if (pv) {
      // 3.8 米见方：框住一件家具加它左右半间房。再近（3 米上下）就只剩家具本身，
      // 看不出它挨着哪面墙、旁边是什么；再远又跟看整层没区别
      fitCx = pv.x;
      fitCz = pv.z;
      // 留一点余量取外接圆，但不要按正方形的对角（3.8×1.41）算——
      // 那会把家具拉远 40%，凑近看的用处就没了
      fitR = (this.viewMode === 'plan' ? 3.4 : 3.8) * 1.12;
    } else {
      fitCx = (b.x0 + b.x1) / 2;
      fitCz = (b.z0 + b.z1) / 2;
      fitR = Math.hypot((b.x1 - b.x0) / 2, (b.z1 - b.z0) / 2);
    }
    fitR = Math.max(fitR, 1);
    // 角点只跟户型/轴心走，转动视角时每帧重建这些 Vector3 纯属给 GC 添乱
    const ckey = `${b.x0}|${b.x1}|${b.z0}|${b.z1}|${b.h}|${bottomY}|${topY}|${pv ? pv.x + ',' + pv.z : ''}`;
    if (this._cornerKey !== ckey) {
      this._cornerKey = ckey;
      const cs = [];
      // 采样 16 个方向：误差 1-cos(π/16) ≈ 2%，肉眼看不出
      const N = 16;
      for (let i = 0; i < N; i += 1) {
        const a = (i / N) * Math.PI * 2;
        const x = fitCx + Math.cos(a) * fitR;
        const z = fitCz + Math.sin(a) * fitR;
        cs.push(new THREE.Vector3(x, bottomY, z), new THREE.Vector3(x, topY, z));
      }
      this._corners = cs;
    }
    const corners = this._corners;

    const dir = this._fitDir || (this._fitDir = new THREE.Vector3());
    const center = this._viewCenter(b);
    const right = this._fitRight || (this._fitRight = new THREE.Vector3());
    const upv = this._fitUp || (this._fitUp = new THREE.Vector3());
    // 复用一个临时向量做投影，别每帧 new 出十几个
    const v = this._fitV || (this._fitV = new THREE.Vector3());

    const padTop = Math.min(104, H * 0.24);
    const padBottom = Math.min(62, H * 0.15);
    // 面板在右侧：平面图的取景区域从右边收进来，房间才不会被压在面板底下
    const padSide = this.viewMode === 'plan' ? Math.min(this.insetLeft || 0, W * 0.42) : 0;
    // 整宅是把好几层拼在一张图上，边角贴死在画布边会显挤，左右各让出一点；
    // 单层 3D 也留同样一点点呼吸，转到侧向时房子不会死死顶在画布边上
    const padEdge = this.allFloors ? Math.min(30, W * 0.035) : Math.min(22, W * 0.028);
    let regionLeft = -1 + (2 * padEdge) / W;
    let regionRight = 0.90 - (2 * padSide) / W - (2 * padEdge) / W;
    let regionTop = 1 - (2 * padTop) / H;
    let regionBottom = -1 + (2 * padBottom) / H;
    // 取景只在切楼层/切视图时算一次，之后转视角一律沿用（边转边缩放最晕人），
    // 所以"转过去装不装得下"全靠下面按整个俯仰范围采样来兜，这里再留一点点余量
    const kSafe = plan3 ? 1 : 1.02;
    if (kSafe > 1) {
      const mx = (regionLeft + regionRight) / 2;
      const my = (regionTop + regionBottom) / 2;
      const hw = ((regionRight - regionLeft) / kSafe) / 2;
      const hh = ((regionTop - regionBottom) / kSafe) / 2;
      regionLeft = mx - hw;
      regionRight = mx + hw;
      regionTop = my + hh;
      regionBottom = my - hh;
    }
    const regionW = regionRight - regionLeft;
    const regionH = regionTop - regionBottom;

    // 先用一个够大的视锥兜住，再按真实投影框反算缩放，
    // 免得房间多一点、尺寸差一点就要手调系数
    const spanY = Math.max(topY - bottomY, b.h);
    const seedH = Math.max(spanY, Math.abs(b.z1 - b.z0) + spanY) * 2.2;
    const ndcInto = (p) => v.copy(p).applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix);

    // 按某个俯仰角摆好相机，测出投影框并（不传 fixedH 时）反算视锥高度。
    // fixedH 传了就只量居中偏移、不再改缩放——最后一遍用它把视锥定死
    const fitAt = (pitch, fixedH) => {
      const cpp = Math.cos(pitch);
      dir.set(Math.sin(this.viewYaw) * cpp, Math.sin(pitch), Math.cos(this.viewYaw) * cpp);
      cam.position.copy(center).addScaledVector(dir, 40);
      cam.lookAt(center);
      cam.updateMatrixWorld();
      const m = cam.matrixWorld.elements;
      right.set(m[0], m[1], m[2]);
      upv.set(m[4], m[5], m[6]);
      let vh = fixedH || seedH;
      let vw = vh * aspect;
      const setFrustum = () => {
        cam.left = -vw / 2;
        cam.right = vw / 2;
        cam.top = vh / 2;
        cam.bottom = -vh / 2;
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld();
      };
      const boxOf = () => {
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        corners.forEach((c) => {
          const p = ndcInto(c);
          x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
          y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
        });
        return { x0, x1, y0, y1 };
      };
      setFrustum();
      let sx = 0;
      let sy = 0;
      const passes = fixedH ? 1 : 2;
      for (let pass = 0; pass < passes; pass += 1) {
        if (!fixedH) {
          const bb = boxOf();
          const kx = regionW / Math.max(bb.x1 - bb.x0, 1e-3);
          const ky = regionH / Math.max(bb.y1 - bb.y0, 1e-3);
          const k = Math.min(kx, ky);
          vw /= k;
          vh /= k;
          setFrustum();
        }
        const bb2 = boxOf();
        const shiftX = ((bb2.x0 + bb2.x1) / 2 - (regionLeft + regionRight) / 2) * (vw / 2);
        const shiftY = ((bb2.y0 + bb2.y1) / 2 - (regionTop + regionBottom) / 2) * (vh / 2);
        sx += shiftX;
        sy += shiftY;
        cam.position.addScaledVector(right, shiftX).addScaledVector(upv, shiftY);
        cam.updateMatrixWorld();
      }
      return { vw, vh, sx, sy };
    };

    // 取景按"当前俯仰"贴合着算：默认视角永远是紧的，像素一个都不浪费。
    // 俯仰变了以后需要多少空间，交给 _placeCamera 用下面这组量做等比放大——
    // 只放大、绝不缩小，所以水平转转多少圈大小都不动，
    // 往下压到接近平视时整栋楼会自动退一点，不会被上下裁掉
    const base = fitAt(this.viewPitch, 0);
    const viewW = base.vw;
    const viewH = base.vh;

    // 拟合结果留下来给旋转/平移复用（见 _placeCamera）
    this._fitN = (this._fitN || 0) + 1;
    this._fitAspect = W / Math.max(H, 1);
    this._fitPitch = this.viewPitch;
    // 循环里靠它判断"俯仰变了多少才值得重算取景"
    this._fitPitchUsed = this.viewPitch;
    this._fitVals = {
      viewW,
      viewH,
      sx: base.sx,
      sy: base.sy,
      cx: center.x,
      cy: center.y,
      cz: center.z,
      // 取景区在 NDC 里的四边：_placeCamera 用它判断俯仰变化后还装不装得下
      regionLeft,
      regionRight,
      regionTop,
      regionBottom,
      regionH,
      regionW,
      aspect,
    };
    // 平移量必须叠在居中之后：居中每帧都会把户型按投影框重新摆正，
    // 先加偏移会被这一步吃掉。像素→世界用当前视锥高度换算，缩放变了手感才一致
    this._placeCamera(this._fitVals);
  }

  // 取景一律只在"换楼层 / 换视图 / 换轴心 / 换尺寸"时算一次。
  // 转过视角之后再按新朝向重算，就等于转完让房子自己放大缩小——
  // 手感上会以为"卡了一下"或者"被镜头拽了一把"，所以这里不再提供收景入口。
  // 装得下靠 _fitCamera 里预留的转动余量（kSafe）。

  // 允许把图纸拖到视野边上，但不允许拖丢：留一屏多的余量
  _clampPan() {    const lim = Math.max(this.width, this.height) * 1.2;
    this.panOff.x = Math.max(-lim, Math.min(lim, this.panOff.x));
    this.panOff.y = Math.max(-lim, Math.min(lim, this.panOff.y));
  }

  /* ---- 房间外壳 ---- */
  setFloor(floor) {
    const rooms = (floor?.rooms || []).map((r) => ({
      id: r.id,
      name: r.name || '',
      type: r.type || '',
      w: Number(r.w) || 3,
      d: Number(r.d) || 3,
      h: Number(r.h) || 2.8,
      x: Number(r.x) || 0,
      z: Number(r.z) || 0,
      // 3D 整宅叠层时每层抬到自己的高度，单层永远是 0
      y0: Number(r.y0) || 0,
      furn: r.furn || {},
      // 整宅视图才有：房名前面挂的楼层名
      floor_tag: r.floor_tag || '',
    }));
    // 整宅视图的楼层标题（世界坐标），单层时为空
    this.floorBlocks = floor?.blocks || [];
    // 楼层标题是跟着外壳一起建的，切到另一套块（平面摊平 ↔ 3D 叠层）时
    // 外壳可能被缓存直接复用、标题没重建，位置就会停在上一套上——这里按块对齐一次
    if (this.floorTags.length && this.floorTags.length === this.floorBlocks.length) {
      this.floorBlocks.forEach((b, i) => {
        const t = this.floorTags[i];
        t.x = b.x;
        t.z = b.z;
        t.y = b.y;
      });
    }
    const key = JSON.stringify(
      rooms.map((r) => [r.id, r.w, r.d, r.h, r.x, r.z, r.y0, r.name, r.type, r.furn, r.floor_tag])
    );
    if (key === this._floorKey) return;
    const prevKey = this._floorKey;
    this._floorKey = key;
    this.rooms = rooms;
    // 换了一层：上一层的轴心和取景中心都没意义了
    if (this.pivot) {
      this.pivot = null;
      this._paintPivot();
    }
    this._camAt = null;
    // 换层重新按"刚好装下这一层"取景，别把上一层的缩放带过来
    this.zoom = 1;
    this._roomVer = (this._roomVer || 0) + 1;
    if (this._selRoomId) this.selRoom = rooms.find((r) => r.id === this._selRoomId) || null;
    const tA = performance.now();
    // 这一层之前建过就直接挂回去（来回切层是最常见的操作）
    const cached = this._shellCache?.get(key);
    if (cached) {
      this._shellCache.delete(key);
      this._stashShell(prevKey);
      this._restoreShell(cached);
    } else {
      this._stashShell(prevKey);
      this._buildShell();
    }
    const tB = performance.now();
    this._applyViewVisuals();
    this._fitCamera();
    this._paintRooms();
    // 户型刚建好：整宅合批要遍历几百个对象、烘十几万顶点（实测 60~120 ms），
    // 直接在这里做会把"切楼层/进页面"本身拖慢一拍。放到画面画完之后再烘，
    // 烘好之前转视角只是没替身可用，功能不受影响
    clearTimeout(this._mBatchBuildTimer);
    this._mBatchBuildTimer = setTimeout(() => {
      this._mBatchBuildTimer = null;
      if (!this.renderer) return;
      this._buildMotionBatches();
    }, 320);
    const tC = performance.now();
    if (this._tParts) {
      this._tParts.shell = Math.round(tB - tA);
      this._tParts.paint = Math.round(tC - tB);
    }
  }

  _clearShell() {
    // 点光池挂在房间组里，重建外壳前先收回场景根，避免灯光数量抖动引起的着色器重编译
    this._pointPool?.forEach((pl) => {
      pl.intensity = 0;
      if (pl.parent !== this.scene) this.scene.add(pl);
    });
    while (this.shell.children.length) {
      const child = this.shell.children.pop();
      // 缓存里的圆角盒几何是共享的（见 roundBoxGeo）：这里 dispose 掉，
      // 下一个用同尺寸的家具就会拿到已经释放的缓冲
      const dropGeo = (gg) => {
        if (gg && !gg.userData?.shared) gg.dispose?.();
      };
      child.traverse?.((o) => {
        dropGeo(o.geometry);
        if (o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach((m) => {
            // 注意：这里不能 dispose 材质上的 map。地板/墙/光晕这些纹理是模块级
            // 单例，全场景共用；一 dispose 就会被 three 反复重新上传到 GPU，
            // 开关楼层、改房间次数多了之后画面明显变卡
            m.dispose?.();
          });
        }
      });
      dropGeo(child.geometry);
      child.material?.dispose?.();
    }
    this.roomShells.forEach((s) => {
      s.label?.remove();
      s.dim?.remove();
    });
    this.roomShells.clear();
    this.floorTags.forEach((t) => t.el.remove());
    this.floorTags = [];
  }

  _buildShell() {
    this._clearShell();
    this.rooms.forEach((room) => this._buildRoom(room));
    this._buildPlanFill();
    this._buildSite();
    if (this.allFloors) this._buildFloorTags();
    this._dirtyShadow();
  }

  // 整宅图上每层一块，块上方压一枚楼层标题：房间名在这么小的图里排不下，
  // 让"第几层、几间房"常驻，具体房名点一下再看
  _buildFloorTags() {
    // 右侧面板开着时新建的浮标也要让开，不然会重新压到面板下面
    const sided = !!this.el?.side?.classList.contains('on');
    (this.floorBlocks || []).forEach((b) => {
      const el = document.createElement('div');
      el.className = 'lbl ftag';
      el.innerHTML = `<b></b><i></i>`;
      el.querySelector('b').textContent = b.name;
      el.querySelector('i').textContent = `${b.count} 间`;
      if (sided) el.style.visibility = 'hidden';
      this.labelHost.appendChild(el);
      this.floorTags.push({ el, x: b.x, z: b.z, y: b.y });
    });
  }

  /* ---- 楼层外壳缓存 ----
     切层原来是"整层拆了重建"：墙体、地板、二十来件家具，几何要新建、要重新上传
     GPU，光这一步就能卡半秒。房间和家具是死的，切走时把它们从场景上摘下来收着，
     切回来原样挂回去，成本只剩几个数组操作 */
  _stashShell(key) {
    if (!key) return;
    if (!this._shellCache) this._shellCache = new Map();
    const children = [];
    while (this.shell.children.length) {
      const c = this.shell.children[0];
      this.shell.remove(c);
      children.push(c);
    }
    this._pointPool?.forEach((pl) => {
      pl.intensity = 0;
      if (pl.parent !== this.scene) this.scene.add(pl);
    });
    const shells = this.roomShells;
    shells.forEach((s) => {
      if (s.label) s.label.style.display = 'none';
      if (s.dim) s.dim.style.display = 'none';
    });
    if (this._site) this.scene.remove(this._site);
    const tags = this.floorTags;
    tags.forEach((t) => {
      t.el.style.display = 'none';
    });
    const snap = {
      children,
      roomShells: shells,
      site: this._site || null,
      planFill: this._planFill || null,
      floorTags: tags,
    };
    this.roomShells = new Map();
    this.floorTags = [];
    this._site = null;
    this._planFill = null;
    const prev = this._shellCache.get(key);
    if (prev) this._disposeShellSnap(prev);
    this._shellCache.set(key, snap);
    // 只留最近几层：常见住宅 5 层，留 6 层刚好全覆盖
    while (this._shellCache.size > 6) {
      const firstKey = this._shellCache.keys().next().value;
      if (firstKey === key) break;
      const old = this._shellCache.get(firstKey);
      this._shellCache.delete(firstKey);
      this._disposeShellSnap(old);
    }
  }

  _restoreShell(snap) {
    snap.children.forEach((c) => this.shell.add(c));
    this.roomShells = snap.roomShells;
    snap.roomShells.forEach((s) => {
      if (s.label) s.label.style.display = '';
      if (s.dim) s.dim.style.display = '';
    });
    this._site = snap.site;
    if (this._site) this.scene.add(this._site);
    this._planFill = snap.planFill;
    this.floorTags = snap.floorTags || [];
    this.floorTags.forEach((t) => {
      t.el.style.display = '';
    });
    // 外壳是缓存来的，阴影图还是上一层那张，得让它在空闲时补一次
    this._dirtyShadow();
  }

  _disposeShellSnap(snap) {
    snap.children.forEach((child) => {
      child.traverse?.((o) => {
        o.geometry?.dispose?.();
        if (o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach((m) => m.dispose?.());
        }
      });
    });
    snap.roomShells.forEach((s) => {
      s.label?.remove();
      s.dim?.remove();
    });
    (snap.floorTags || []).forEach((t) => t.el.remove());
    if (snap.site) {
      this.scene.remove(snap.site);
      snap.site.traverse?.((o) => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          o.material?.dispose?.();
        }
      });
    }
  }

  /* ---- 场地：发光网格地平线，让房子"落"在一片无边暗场里 ---- */
  _buildSite() {
    if (this._site) {
      this.scene.remove(this._site);
      this._site.traverse((o) => {
        if (o.isMesh) {
          o.geometry.dispose();
          dropMat(o.material);
        }
      });
      this._site = null;
    }
    if (this.skin !== 'neon' || this.viewMode === 'plan' || !this.rooms.length) return;

    let x0 = Infinity;
    let x1 = -Infinity;
    let z0 = Infinity;
    let z1 = -Infinity;
    this.rooms.forEach((r) => {
      x0 = Math.min(x0, r.x - r.w / 2);
      x1 = Math.max(x1, r.x + r.w / 2);
      z0 = Math.min(z0, r.z - r.d / 2);
      z1 = Math.max(z1, r.z + r.d / 2);
    });
    const cx = (x0 + x1) / 2;
    const cz = (z0 + z1) / 2;
    const span = Math.max(x1 - x0, z1 - z0) * 2.3;
    const group = new THREE.Group();

    // 建筑底板：比全部房间外扩 0.55 m 的托盘。房间之间那 0.2~0.6 m 的缝、
    // 走道、门口都落在它上面——没有它，7 间房就是 7 块漂浮的板子
    const pad = 0.55;
    const bw = x1 - x0 + pad * 2;
    const bd = z1 - z0 + pad * 2;
    const tray = new THREE.Mesh(
      new THREE.BoxGeometry(bw, 0.05, bd),
      new THREE.MeshStandardMaterial({ color: 0x1c2836, roughness: 0.9, metalness: 0.06 })
    );
    tray.position.set(cx, -0.065, cz);
    tray.receiveShadow = true;
    tray.renderOrder = -12;
    group.add(tray);
    // 底板外沿一圈亮线，整栋楼在暗场里有了"轮廓线"
    const trayEdge = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(cx - bw / 2, -0.038, cz - bd / 2),
        new THREE.Vector3(cx + bw / 2, -0.038, cz - bd / 2),
        new THREE.Vector3(cx + bw / 2, -0.038, cz + bd / 2),
        new THREE.Vector3(cx - bw / 2, -0.038, cz + bd / 2),
      ]),
      new THREE.LineBasicMaterial({
        color: NEON_SCENE.edge,
        transparent: true,
        opacity: 0.4,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    group.add(trayEdge);
    trayEdge.renderOrder = -11;

    // 3D 整宅：每层套一个线框盒子（上下各一圈 + 四角竖线）。
    // 房间本来就会互相压、层层叠上去又是一片，只有先把"这一层从哪到哪"的框画出来，
    // 一栋楼才数得清是几层
    if (this.allFloors && this.viewMode !== 'plan') {
      const lv = (this.floorBlocks || []).filter((b) => b.by > 0.01 && b.x1 > b.x0);
      lv.forEach((b) => {
        const x0 = b.x0 - 0.35;
        const x1 = b.x1 + 0.35;
        const z0 = b.z0 - 0.35;
        const z1 = b.z1 + 0.35;
        const y0 = b.by - 0.04;
        const y1 = b.by + Math.max(b.fh || 2.4, 1.6);
        const pts = [];
        const quad = (y) => {
          pts.push(
            new THREE.Vector3(x0, y, z0), new THREE.Vector3(x1, y, z0),
            new THREE.Vector3(x1, y, z0), new THREE.Vector3(x1, y, z1),
            new THREE.Vector3(x1, y, z1), new THREE.Vector3(x0, y, z1),
            new THREE.Vector3(x0, y, z1), new THREE.Vector3(x0, y, z0)
          );
        };
        // 只描一圈"楼板边"，不画柱子：画了立线整栋楼就像搭了脚手架
        quad(y1);
        if (b.by <= 0.02) quad(y0);
        const lvBox = new THREE.LineSegments(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({
            color: NEON_SCENE.edge,
            transparent: true,
            opacity: 0.5,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })
        );
        lvBox.renderOrder = -10;
        group.add(lvBox);
      });
    }

    // 屋顶：整栋封一块玻璃顶盖，才有"房子"的轮廓。
    // 单层 3D 是剖切看屋内，头顶本来就该是敞的，这里不铺
    {
      const fb = (this.floorBlocks || []).filter((b) => b.by > 0.01 && b.x1 > b.x0);
      const stacked = this.allFloors && this.viewMode !== 'plan' && fb.length > 0;
      const R = stacked
        ? {
            x0: Math.min(...fb.map((b) => b.x0)) - 0.45,
            x1: Math.max(...fb.map((b) => b.x1)) + 0.45,
            z0: Math.min(...fb.map((b) => b.z0)) - 0.45,
            z1: Math.max(...fb.map((b) => b.z1)) + 0.45,
            y: Math.max(...fb.map((b) => b.by + (b.fh || 1.15))) + 0.12,
          }
        : null;
      if (R) {
        const rw = R.x1 - R.x0;
        const rd = R.z1 - R.z0;
        const rcx = (R.x0 + R.x1) / 2;
        const rcz = (R.z0 + R.z1) / 2;
        const slab = new THREE.Mesh(
          new THREE.BoxGeometry(rw, 0.06, rd),
          new THREE.MeshStandardMaterial({
            color: 0x0b1520,
            roughness: 0.28,
            metalness: 0.55,
            transparent: true,
            opacity: 0.62,
            depthWrite: false,
          })
        );
        slab.position.set(rcx, R.y, rcz);
        // 顶盖是整栋最后一道透明面：它压在所有楼层与灯光之上
        slab.renderOrder = 9;
        group.add(slab);

        // 顶面面板格：横平竖直的细分线，玻璃顶盖才不像一块黑板
        const gp = [];
        const step = 1.4;
        for (let gx = R.x0 + step; gx < R.x1 - 0.01; gx += step) {
          gp.push(new THREE.Vector3(gx, R.y + 0.001, R.z0), new THREE.Vector3(gx, R.y + 0.001, R.z1));
        }
        for (let gz = R.z0 + step; gz < R.z1 - 0.01; gz += step) {
          gp.push(new THREE.Vector3(R.x0, R.y + 0.001, gz), new THREE.Vector3(R.x1, R.y + 0.001, gz));
        }
        if (gp.length) {
          const roofGrid = new THREE.LineSegments(
            new THREE.BufferGeometry().setFromPoints(gp),
            new THREE.LineBasicMaterial({
              color: 0x3f6a86,
              transparent: true,
              opacity: 0.55,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
            })
          );
          roofGrid.renderOrder = 8;
          group.add(roofGrid);
        }
        // 屋檐一圈亮线
        const rim = [];
        [
          [R.x0, R.z0],
          [R.x1, R.z0],
          [R.x1, R.z1],
          [R.x0, R.z1],
        ].forEach(([px, pz]) => {
          rim.push(new THREE.Vector3(px, R.y + 0.002, pz));
        });
        const eave = new THREE.LineLoop(
          new THREE.BufferGeometry().setFromPoints(rim),
          new THREE.LineBasicMaterial({
            color: NEON_SCENE.edge,
            transparent: true,
            opacity: 0.75,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })
        );
        eave.renderOrder = 8;
        group.add(eave);
      }
    }

    // 托底：压到近黑偏青绿的一块面，网格线才有东西可叠。
    // 一点点绿意让地面读成"院子/场地"，而不是模型悬在纯黑里
    const base = new THREE.Mesh(
      new THREE.PlaneGeometry(span, span),
      new THREE.MeshBasicMaterial({
        color: 0x0e2b26,
        transparent: true,
        opacity: 0.94,
        depthWrite: false,
      })
    );
    base.rotation.x = -Math.PI / 2;
    base.position.set(cx, -0.2, cz);
    // 这块托底板比整栋房子大一圈，中心点又正好在房子中间：不指定顺序时
    // three 按距离排透明队列，它会被排到墙和灯光晕后面再画一遍，
    // 于是深绿的场地平面直接糊在房间中段，把玻璃墙、光锥、灯罩光晕整块切掉。
    // 场地永远第一个上屏，剩下的东西才叠得上去
    base.renderOrder = -20;
    group.add(base);

    // 网格：片元里 fract + fwidth 画等距细线，越靠外越淡，边缘自然消融进背景
    const grid = new THREE.Mesh(
      new THREE.PlaneGeometry(span, span),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uColor: { value: new THREE.Color(NEON_SCENE.gridColor) },
          uFade: { value: NEON_SCENE.gridFade },
          uCells: { value: 150 },
        },
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          precision highp float;
          uniform vec3 uColor;
          uniform float uFade;
          uniform float uCells;
          varying vec2 vUv;
          void main() {
            vec2 p = vUv * uCells;
            vec2 g = abs(fract(p) - 0.5) / max(fwidth(p), vec2(1e-4));
            float line = 1.0 - min(min(g.x, g.y), 1.0);
            float d = length(vUv - 0.5) * 2.0;
            float fade = smoothstep(1.0, 0.12, d);
            float a = line * fade * uFade;
            if (a < 0.002) discard;
            gl_FragColor = vec4(uColor * a, a);
          }
        `,
      })
    );
    grid.rotation.x = -Math.PI / 2;
    grid.position.set(cx, -0.185, cz);
    grid.renderOrder = -19;
    group.add(grid);

    this.scene.add(group);
    this._site = group;
    // 场地：底板外再铺一圈"院子"的边线（地面颜色直接给到托底大板，
    // 单独叠一块薄板会在四角露出接缝）
    {
      const yy = -0.192;
      const lw = Math.max(bw, bd) + 6.5;
      const lawnEdge = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(cx - lw / 2, yy + 0.02, cz - lw / 2),
          new THREE.Vector3(cx + lw / 2, yy + 0.02, cz - lw / 2),
          new THREE.Vector3(cx + lw / 2, yy + 0.02, cz + lw / 2),
          new THREE.Vector3(cx - lw / 2, yy + 0.02, cz + lw / 2),
        ]),
        new THREE.LineBasicMaterial({
          color: 0x1f6b57,
          transparent: true,
          opacity: 0.32,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      group.add(lawnEdge);
      lawnEdge.renderOrder = -11;
    }
  }

  // 房间之间留了 0.2~0.6 m 的间距（3D 里正好被墙体填满），俯视成平面图时会露出白缝。
  // 这里只在平面视图补一层"墙厚"色带，把缝按真实墙宽填平，不外扩、不给整层加边框
  _buildPlanFill() {
    if (this._planFill) {
      this.shell.remove(this._planFill);
      this._planFill.traverse((o) => {
        if (o.isMesh) {
          o.geometry.dispose();
          dropMat(o.material);
        }
      });
    }
    const group = new THREE.Group();
    group.visible = this.viewMode === 'plan';
    this.shell.add(group);
    this._planFill = group;

    const mat = std(this.skin === 'neon' ? NEON_SCENE.planFill : WALL_OUT_HEX, { roughness: 0.96, unique: true });
    const boxes = this.rooms.map((r) => ({
      x0: r.x - r.w / 2,
      x1: r.x + r.w / 2,
      z0: r.z - r.d / 2,
      z1: r.z + r.d / 2,
    }));
    const bridge = (x0, x1, z0, z1) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), mat);
      m.rotation.x = -Math.PI / 2;
      m.position.set((x0 + x1) / 2, 0.0018, (z0 + z1) / 2);
      m.receiveShadow = true;
      group.add(m);
    };

    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
        const oz = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0);
        // 竖向相邻：x 方向有重叠，z 方向留了一道缝
        if (ox > 0.3) {
          const gz = Math.max(a.z0, b.z0) - Math.min(a.z1, b.z1);
          if (gz > 0.005 && gz < 0.9) {
            const sx0 = Math.max(a.x0, b.x0) - 0.02;
            const sx1 = Math.min(a.x1, b.x1) + 0.02;
            bridge(sx0, sx1, Math.min(a.z1, b.z1) - 0.02, Math.max(a.z0, b.z0) + 0.02);
          }
        }
        // 横向相邻：z 方向有重叠，x 方向留了一道缝
        if (oz > 0.3) {
          const gx = Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1);
          if (gx > 0.005 && gx < 0.9) {
            const sz0 = Math.max(a.z0, b.z0) - 0.02;
            const sz1 = Math.min(a.z1, b.z1) + 0.02;
            bridge(Math.min(a.x1, b.x1) - 0.02, Math.max(a.x0, b.x0) + 0.02, sz0, sz1);
          }
        }
      }
    }
  }

  _buildRoom(room) {
    const g = new THREE.Group();
    // 3D 整宅里每层有自己的基面高度，房间连同家具一起抬上去
    const baseY = room.y0 || 0;
    g.position.set(room.x, baseY, room.z);
    this.shell.add(g);

    const neon = this.skin === 'neon';

    const { w, d, h } = room;
    const X0 = -w / 2, X1 = w / 2, Z0 = -d / 2, Z1 = d / 2;

    // 房间做成一块有厚度的板：模型感来自这层实体边，而不是贴一张平面
    const slabH = 0.14;
    // 板顶只是"地板下面的承托面"：地板比板小 2cm，四处会露出 1cm 的边，
    // 这层边必须压成暗色，否则米白顶面会在房间四周压出一道亮裙边，
    // 看起来就像地板盖住了墙根和隔壁房的地面
    const slabSide = std(neon ? 0x0c131c : 0xd8d3ca, { roughness: 0.95 });
    const slabTop = std(neon ? 0x070d13 : 0x2f2b26, { roughness: 0.99 });
    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(w, slabH, d),
      [slabSide, slabSide, slabTop, slabSide, slabSide, slabSide]
    );
    slab.position.y = -slabH / 2;
    slab.receiveShadow = true;
    g.add(slab);

    // 地板：木地板为主，厨房卫生间铺瓷砖
    const type0 = String(room.type || '').toLowerCase();
    const storageRoom = type0 === 'storage';
    const useTile = type0 === 'kitchen' || type0 === 'bath' || storageRoom;
    // 以前每个房间 texture.clone() 一份来设 repeat：clone 出来的是各自独立的显存贴图，
    // 7 个房间等于把 512² 的木纹在地上传了 7 遍（约 10MB）。现在共用同一张贴图，
    // 把重复次数烘进这块地板的 UV——画面完全一样，显存只留一份
    const texScale = useTile ? 1.2 : 2.4;
    const rx = Math.max(1, w / texScale);
    const ry = Math.max(1, d / texScale);
    const floorGeo = new THREE.PlaneGeometry(w - 0.02, d - 0.02);
    const uv = floorGeo.attributes.uv;
    for (let i = 0; i < uv.count; i += 1) uv.setXY(i, uv.getX(i) * rx, uv.getY(i) * ry);
    uv.needsUpdate = true;
    // 整宅视角把木纹撤掉：五层叠起来后木纹只剩一片噪点，换成干净的深青灰抛光面
    // 反而更像数字孪生，顺带少一轮纹理采样
    const flat = neon && this.allFloors;
    // 地板是整屏占比最大的一块面：Standard 材质要为每个像素跑一遍 8 盏灯的
    // PBR 循环，核显上转视角时它就是填充率的大头。Phong 只多算一次高光，
    // 抛光面和木纹的观感几乎一样，片元开销却只有 Standard 的三分之一
    const floor = new THREE.Mesh(
      floorGeo,
      new THREE.MeshPhongMaterial({
        color: neon
          ? (this.viewMode === 'plan'
            ? (useTile ? NEON_SCENE.tilePlan : NEON_SCENE.floorPlan)
            : flat ? 0x39464f : storageRoom ? 0x565d64 : useTile ? NEON_SCENE.tile : NEON_SCENE.floor)
          : 0xffffff,
        map: flat ? null : useTile ? TILE_TEX : FLOOR_TEX,
        // 霓虹皮肤下地面当抛光面处理：给一点窄高光才有灯光的反光。
        // 高光要收着给（原来 45/70 的锐度一被吸顶灯直射就整片泛白，
        // 地面的光斑和墙脚的分界全被冲掉，只剩一块发白的地板）
        shininess: neon ? (flat ? 46 : 18) : 14,
        specular: new THREE.Color(neon ? 0x18232b : 0x121212),
      })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0.003;
    floor.receiveShadow = true;
    // 地板永远是这块画面的最底：先画、写深度，光斑/光锥/墙线都叠在它上面
    floor.renderOrder = 0;
    g.add(floor);

    // 房间地脚一圈亮线（霓虹皮肤）：效果图里那种"玻璃盒子里透出来的地面轮廓"，
    // 就靠这一圈线把每间房从暗场里拎出来，成本只有一条 LineLoop
    if (neon) {
      const rimY = 0.012;
      const rim = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(X0, rimY, Z0),
          new THREE.Vector3(X1, rimY, Z0),
          new THREE.Vector3(X1, rimY, Z1),
          new THREE.Vector3(X0, rimY, Z1),
        ]),
        new THREE.LineBasicMaterial({
          color: NEON_SCENE.edge,
          transparent: true,
          opacity: 0.46,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      // 地脚线压在地面之上、光斑之下：地面轮廓先立住，光再铺上来
      rim.renderOrder = 2;
      g.add(rim);
    }

    // 四面都是实体墙（不透明）：远侧的后墙、左墙做到顶，近侧的前墙、右墙只砌到 0.9 m，
    // 这样既有"房间被围起来"的实体感，又不会把屋里挡住；壁灯、开关也有墙可挂
    // 墙分内外两面：朝房间那面压暗，朝外那面提亮，斜面看过去才有体积感
    const nearH = Math.min(0.58, h * 0.21);

    // 一面墙原来是 6 个材质组（内/外/侧/顶各一份），四面墙 = 24 次 draw call，
    // 7 个房间光墙就吃掉 160 多次调用。改成"每面颜色烘进顶点色 + 单一材质"：
    // 观感不变，墙的调用数从 24 降到 2
    const IN_C = new THREE.Color(neon ? NEON_SCENE.wallIn : WALL_IN_HEX);
    const OUT_C = new THREE.Color(neon ? NEON_SCENE.wallOut : WALL_OUT_HEX);
    const SIDE_C = new THREE.Color(neon ? NEON_SCENE.wallSide : WALL_SIDE_HEX);
    const TOP_C = new THREE.Color(neon ? NEON_SCENE.wallTop : WALL_TOP_HEX);
    // BoxGeometry 面序：+x, -x, +y, -y, +z, -z
    const faceColors = (dir) => {
      if (dir === 'back') return [SIDE_C, SIDE_C, TOP_C, SIDE_C, IN_C, OUT_C];
      if (dir === 'left') return [IN_C, SIDE_C, TOP_C, SIDE_C, SIDE_C, SIDE_C];
      if (dir === 'front') return [SIDE_C, SIDE_C, TOP_C, SIDE_C, OUT_C, IN_C];
      return [SIDE_C, IN_C, TOP_C, SIDE_C, SIDE_C, SIDE_C];
    };
    const catF = (arrs) => {
      const total = arrs.reduce((n, a) => n + a.length, 0);
      const out = new Float32Array(total);
      let off = 0;
      arrs.forEach((a) => {
        out.set(a, off);
        off += a.length;
      });
      return out;
    };

    // 把若干长方体烘成一块带顶点色的几何
    const buildWall = (defs) => {
      const P = [];
      const N = [];
      const U = [];
      const C = [];
      defs.forEach((d) => {
        const box = new THREE.BoxGeometry(d.w, d.h, d.d).toNonIndexed();
        box.translate(d.x, d.y, d.z);
        P.push(box.attributes.position.array);
        N.push(box.attributes.normal.array);
        U.push(box.attributes.uv.array);
        const count = box.attributes.position.count;
        const col = new Float32Array(count * 3);
        const cols = faceColors(d.dir);
        for (let f = 0; f < 6; f += 1) {
          const c = cols[f];
          for (let vi = f * 6; vi < Math.min(f * 6 + 6, count); vi += 1) {
            col[vi * 3] = c.r;
            col[vi * 3 + 1] = c.g;
            col[vi * 3 + 2] = c.b;
          }
        }
        C.push(col);
        box.dispose();
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(catF(P), 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(catF(N), 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(catF(U), 2));
      geo.setAttribute('color', new THREE.BufferAttribute(catF(C), 3));
      geo.computeBoundingSphere();
      // 霓虹皮肤下墙是玻璃盒子：几乎透明，只剩棱线和一点表面反光，
      // 这样从任何角度看过去，屋里的灯、家具、气流都透出来
      let wallMat;
      if (neon) {
        // 玻璃墙是半透明面，一层叠一层地混合，是这块画面里最贵的像素：
        // 原来用 Standard 材质，每个片元还要被 8 盏灯各算一遍。0.14 的不透明度下
        // 那点光照梯度根本看不出来，换成不受光的 Basic，颜色早就烘进顶点色里了，
        // 观感一致，片元开销掉一个量级
        wallMat = new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: NEON_SCENE.wallAlpha,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
      } else {
        wallMat = new THREE.MeshStandardMaterial({
          vertexColors: true,
          map: WALL_TEX,
          roughness: 0.93,
          metalness: 0.03,
        });
      }
      const mesh = new THREE.Mesh(geo, wallMat);
      // 玻璃墙不投影：0.14 不透明度的墙投出来是一整块实心黑影，比不投影更脏
      mesh.castShadow = !neon;
      mesh.receiveShadow = !neon;
      // 墙排在场地之后：场地那块托底大板再大，也不该盖到墙上来
      mesh.renderOrder = 3;
      g.add(mesh);
      // 每块墙体的棱边补一道细亮线，透明面才有轮廓，否则整栋楼糊成一团雾
      if (neon) {
        const edgeGeo = new THREE.EdgesGeometry(geo, 24);
        const edgeLine = new THREE.LineSegments(
          edgeGeo,
          new THREE.LineBasicMaterial({
            color: NEON_SCENE.edge,
            transparent: true,
            opacity: 0.26,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          })
        );
        edgeLine.renderOrder = 4;
        g.add(edgeLine);
      }
      return mesh;
    };

    // 远侧两面到顶的墙
    const walls = [
      buildWall([
        { w: w + 0.2, h, d: 0.1, x: 0, y: h / 2, z: Z0 - 0.05, dir: 'back' },
        { w: 0.1, h, d: d + 0.1, x: X0 - 0.05, y: h / 2, z: 0, dir: 'left' },
      ]),
    ];
    // 近侧两面矮墙：参与选中/重叠高亮，所以单独留引用
    const paras = [
      buildWall([
        { w: w + 0.2, h: nearH, d: 0.1, x: 0, y: nearH / 2, z: Z1 + 0.05, dir: 'front' },
        { w: 0.1, h: nearH, d: d + 0.1, x: X1 + 0.05, y: nearH / 2, z: 0, dir: 'right' },
      ]),
    ];

    // 踢脚线：墙脚一圈白条，这是"这是间真房间"最便宜的视觉线索。四条合成一块。
    // 霓虹皮肤下这圈亮白会把墙根和地面光斑一起压平，看着就像地板托出来一道白边，
    // 所以深色皮肤里压成暗色、矮一半，只留一条"地面到墙面"的收口
    const skirtMat = std(neon ? 0x18242e : 0xf5f2ec, { roughness: neon ? 0.85 : 0.6 });
    const skirtBoxes = [];
    const skirt = (sw, sh, sd, sx, sy, sz) => {
      const box = new THREE.BoxGeometry(sw, sh, sd).toNonIndexed();
      box.translate(sx, sy, sz);
      skirtBoxes.push(box);
    };
    const skH = neon ? 0.055 : 0.09;
    skirt(w, skH, 0.016, 0, skH / 2, Z0 + 0.008);
    skirt(0.016, skH, d, X0 + 0.008, skH / 2, 0);
    skirt(w, skH, 0.016, 0, skH / 2, Z1 - 0.008);
    skirt(0.016, skH, d, X1 - 0.008, skH / 2, 0);
    const skirtGeo = new THREE.BufferGeometry();
    skirtGeo.setAttribute('position', new THREE.BufferAttribute(catF(skirtBoxes.map((b) => b.attributes.position.array)), 3));
    skirtGeo.setAttribute('normal', new THREE.BufferAttribute(catF(skirtBoxes.map((b) => b.attributes.normal.array)), 3));
    skirtGeo.setAttribute('uv', new THREE.BufferAttribute(catF(skirtBoxes.map((b) => b.attributes.uv.array)), 2));
    skirtGeo.computeBoundingSphere();
    skirtBoxes.forEach((b) => b.dispose());
    const skirtMesh = new THREE.Mesh(skirtGeo, skirtMat);
    skirtMesh.castShadow = true;
    skirtMesh.receiveShadow = true;
    g.add(skirtMesh);
    const skirts = [skirtMesh];

    // 墙顶那一圈亮面已经由 Box 的顶面给出，这里只留地面描边
    const topLines = [];
    const line = (pts, color, opacity, isTop) => {
      const geo = new THREE.BufferGeometry().setFromPoints(
        pts.map((p) => new THREE.Vector3(p[0], p[1], p[2]))
      );
      const obj = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({ color, transparent: true, opacity })
      );
      // 房间里的线（地脚、墙顶、墙角竖线）都压在墙玻璃之上：
      // 墙是 0.14 不透明度的玻璃盒，它不该把轮廓线吃掉
      obj.renderOrder = 4;
      g.add(obj);
      if (isTop) topLines.push(obj);
    };
    // 房间边界交给墙体和阴影，写实场景里不再描亮线
    // 霓虹皮肤反过来：房间脚下一圈青色描边，才有"发光图纸"的味道
    let edge = null;
    if (neon) {
      const y = 0.025;
      edge = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(X0, y, Z0),
          new THREE.Vector3(X1, y, Z0),
          new THREE.Vector3(X1, y, Z1),
          new THREE.Vector3(X0, y, Z1),
          new THREE.Vector3(X0, y, Z0),
        ]),
        new THREE.LineBasicMaterial({
          color: NEON_SCENE.edge, transparent: true, opacity: 0.5,
          blending: THREE.AdditiveBlending, depthWrite: false,
        })
      );
      edge.renderOrder = 4;
      g.add(edge);

      // 墙顶再压一道更淡的轮廓："整体是个发光盒子"的感觉全靠这几条线
      const seg = [
        [X0, h - 0.014, Z0 + 0.02], [X1, h - 0.014, Z0 + 0.02],
        [X0 + 0.02, h - 0.014, Z0], [X0 + 0.02, h - 0.014, Z1],
        [X0, nearH + 0.004, Z1 - 0.02], [X1, nearH + 0.004, Z1 - 0.02],
        [X1 - 0.02, nearH + 0.004, Z0 + 0.02], [X1 - 0.02, nearH + 0.004, Z1 - 0.02],
        // 四个墙角竖线：玻璃墙的"立体感"就靠这四条立起来的亮线撑着
        [X0 + 0.02, 0, Z0 + 0.02], [X0 + 0.02, h - 0.014, Z0 + 0.02],
        [X1 - 0.02, 0, Z0 + 0.02], [X1 - 0.02, h - 0.014, Z0 + 0.02],
        [X0 + 0.02, 0, Z1 - 0.02], [X0 + 0.02, nearH + 0.004, Z1 - 0.02],
        [X1 - 0.02, 0, Z1 - 0.02], [X1 - 0.02, nearH + 0.004, Z1 - 0.02],
      ];
      const rimGeo = new THREE.BufferGeometry().setFromPoints(
        seg.map((p) => new THREE.Vector3(p[0], p[1], p[2]))
      );
      const rim = new THREE.LineSegments(
        rimGeo,
        new THREE.LineBasicMaterial({
          color: NEON_SCENE.edge, transparent: true, opacity: 0.42,
          blending: THREE.AdditiveBlending, depthWrite: false,
        })
      );
      rim.renderOrder = 4;
      g.add(rim);
    }

    // 家具：按房型摆，跟着房间一起移动；每件家具自己也是一个可拖的组
    const furn = buildFurniture(room);
    furn.children.forEach((piece) => {
      piece.userData.roomId = room.id;
      piece.traverse((o) => {
        o.userData.piece = piece;
        o.userData.roomId = room.id;
        // 统一开阴影：透明的（玻璃隔断等）会投影成一团黑块，跳过
        if (o.isMesh && !o.material?.transparent) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
        // 霓虹皮肤下家具不能是白模，但也不能压成一团黑：保留原来的色相差，
        // 整体偏冷、略压暗，靠金属度和灯光勾轮廓——压太狠就只剩剪影了
        if (neon && o.isMesh && o.material?.color) {
          const m = o.material;
          const { r, g, b } = m.color;
          m.color.setRGB(r * 0.5 + 0.03, g * 0.54 + 0.035, b * 0.66 + 0.05);
          m.roughness = Math.min(1, (m.roughness ?? 0.8) * 0.98 + 0.04);
          m.metalness = Math.max(m.metalness || 0, 0.12);
        }
      });
    });
    g.add(furn);
    // 整宅远景：一间房的家具烘成一个网格。二十几间房、两百多件小盒子，
    // 每件一次 draw call 是这块画面里最亏的一笔——远处根本分不出件，
    // 颜色烘进顶点色后一次画完（单层 3D 不动，那边要能点、要能拖）
    let furnNode = furn;
    if (neon && this.allFloors) {
      const merged = this._mergeFurniture(furn);
      if (merged) {
        g.remove(furn);
        furnNode = merged;
        g.add(merged);
      }
    }

    // 房名标签：楼层归属由整宅图上的楼层标题交代，这里只写房间名
    const label = document.createElement('div');
    label.className = 'lbl room';
    label.textContent = room.name;
    // 房名就是"搬整间"的把手：按住名字拖，房间连家具设备一起走。
    // 名字在 DOM 层，指针事件本来到不了画布，所以这里把它转发给画布；
    // 捕获成功时后续 move/up 会被浏览器直接送到画布，就不再重复转发
    label.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !this.layoutMode || this.allFloors) return;
      ev.preventDefault();
      ev.stopPropagation();
      const cv = this.renderer.domElement;
      const fwd = (type, e) =>
        cv.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            pointerId: e.pointerId,
            pointerType: 'mouse',
            isPrimary: true,
            clientX: e.clientX,
            clientY: e.clientY,
            button: 0,
            buttons: type === 'pointerup' ? 0 : 1,
          })
        );
      this._grabRoom = room;
      fwd('pointerdown', ev);
      let captured = false;
      try {
        captured = !!cv.hasPointerCapture?.(ev.pointerId);
      } catch (err) {
        captured = false;
      }
      if (captured) return;
      const onMove = (e) => fwd('pointermove', e);
      const onUp = (e) => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        fwd('pointerup', e);
      };
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
    });
    this.labelHost.appendChild(label);

    // 尺寸标注：只在选中房间时出现
    const dim = document.createElement('div');
    dim.className = 'lbl dim';
    dim.textContent = `${(w).toFixed(1)} × ${(d).toFixed(1)} m`;
    this.labelHost.appendChild(dim);

    this.roomShells.set(room.id, {
      group: g,
      label,
      dim,
      floor,
      edge,
      paras,
      walls,
      skirts,
      tops: topLines,
      furn: furnNode,
      planes: {
        // 平面都按世界坐标存，射线交点直接可用
        floor: new THREE.Plane(new THREE.Vector3(0, 1, 0), -baseY),
        ceiling: new THREE.Plane(new THREE.Vector3(0, -1, 0), baseY + h),
        wall: new THREE.Plane(new THREE.Vector3(0, 0, 1), d / 2 - room.z),
        left: new THREE.Plane(new THREE.Vector3(1, 0, 0), w / 2 - room.x),
        right: new THREE.Plane(new THREE.Vector3(-1, 0, 0), room.x + w / 2),
      },
    });
  }

  /* ---- 设备 ---- */
  roomById(id) {
    return this.rooms.find((r) => r.id === id) || this.rooms[0] || null;
  }

  /* 把一组的网格烘成单个网格：位置/法线/颜色拼在一起，材质统一走顶点色。
     家具件件都是"一个颜色一块盒子"，合并后观感一致，draw call 从几十降到 1 */
  _mergeFurniture(root) {
    if (!root) return null;
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const list = [];
    root.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      const m = o.material;
      // 带贴图或透明的留在原地：贴图合并要把 UV 和图集对齐，透明要保排序，不值得
      if (!m || m.map || m.transparent) return;
      list.push(o);
    });
    if (list.length < 3) return null;
    const geos = [];
    let total = 0;
    list.forEach((o) => {
      const src = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      src.applyMatrix4(new THREE.Matrix4().copy(inv).multiply(o.matrixWorld));
      const n = src.attributes.position.count;
      if (!src.attributes.normal) {
        const nr = new Float32Array(n * 3);
        for (let i = 0; i < n; i += 1) nr[i * 3 + 1] = 1;
        src.setAttribute('normal', new THREE.BufferAttribute(nr, 3));
      }
      const c = o.material.color || new THREE.Color(0xffffff);
      const col = new Float32Array(n * 3);
      for (let i = 0; i < n; i += 1) {
        col[i * 3] = c.r;
        col[i * 3 + 1] = c.g;
        col[i * 3 + 2] = c.b;
      }
      src.setAttribute('color', new THREE.BufferAttribute(col, 3));
      total += n;
      geos.push(src);
    });
    const pos = new Float32Array(total * 3);
    const nor = new Float32Array(total * 3);
    const col = new Float32Array(total * 3);
    let off = 0;
    geos.forEach((gp) => {
      pos.set(gp.attributes.position.array, off * 3);
      nor.set(gp.attributes.normal.array, off * 3);
      col.set(gp.attributes.color.array, off * 3);
      off += gp.attributes.position.count;
      gp.dispose();
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0.12 })
    );
    mesh.userData.roomId = list[0].userData.roomId;
    mesh.userData.piece = list[0].userData.piece;
    // 烘进合并网格的那些原件从这里摘掉，剩下带贴图/透明的继续留在组里
    list.forEach((o) => o.removeFromParent());
    return mesh;
  }

  _worldPos(room, item) {    return new THREE.Vector3(room.x + item.x, item.y + (room.y0 || 0), room.z + item.z);
  }

  setDevices(list) {
    const tDev = performance.now();
    const keep = new Map(this.devices.map((d) => [d.entity_id, d]));
    const next = [];
    // 同一面墙上常常并排挂着好几路遮阳，布幅得按最近的邻居收窄。逐台建模型时
    // this.devices 还没装齐，先把这一批的挂点和所在墙面算好，布局时照它找邻居
    this._coverPeers = list
      .filter((it) => it.domain === 'cover')
      .map((it) => {
        const rm = this.roomById(it.room_id) || { x: 0, z: 0, w: 3, d: 3 };
        const wp = this._worldPos(rm, it);
        const sf = it.surface || '';
        return {
          id: it.entity_id,
          s: sf,
          ax: sf === 'wall' || sf === 'back' || sf === 'front',
          x: wp.x,
          z: wp.z,
          w: Number(rm.w) || 3,
          d: Number(rm.d) || 3,
          cx: Number(rm.x) || 0,
          cz: Number(rm.z) || 0,
        };
      });

    list.forEach((item) => {
      const room = this.roomById(item.room_id) || { x: 0, z: 0, h: 2.8 };
      const prev = keep.get(item.entity_id);
      let dev = prev;
      const rebuilt = !dev || dev.domain !== item.domain;
      if (rebuilt) {
        if (dev) this._removeDevice(dev);
        dev = this._createDevice(item, room);
      }
      dev.data = item;
      dev.room = room;
      dev.surface = item.surface;
      dev.targetPos.copy(this._worldPos(room, item));
      if (dev.panels) this._layoutCover(dev);
      dev.group.position.copy(dev.targetPos);
      dev.hit.position.copy(dev.targetPos);
      // 地暖的热气围的是整个房间，不是那台设备；空调则是跟着机器走的
      if (dev.airWorld && dev.air) {
        if (dev.airKind === 'jet') {
          // 出风方向按"机器 → 房间中心"算，再略微下压，风才会横扫到房间中部
          dev.air.position.copy(dev.targetPos);
          const dir = new THREE.Vector3(
            (room.x || 0) - dev.targetPos.x,
            -0.3,
            (room.z || 0) - dev.targetPos.z
          );
          if (dir.lengthSq() < 0.04) dir.set(0, -0.2, 1);
          dir.normalize().multiplyScalar(2.1);
          dev.air.material.uniforms.uTravel.value.copy(dir);
        } else {
          dev.air.position.set(room.x || 0, (room.y0 || 0) + 0.02, room.z || 0);
        }
      }
      if (dev.airPadWorld && dev.airPad) {
        const ps = Math.min(room.w || 3, room.d || 3) * 0.96;
        dev.airPad.position.set(room.x || 0, (room.y0 || 0) + 0.03, room.z || 0);
        dev.airPad.scale.set(ps, ps, 1);
      }
      next.push(dev);
    });

    this.devices.forEach((d) => {
      if (!next.includes(d)) this._retireDevice(d);
    });
    this.devices = next;
    this._applyViewVisuals();
    this._dirtyShadow();
    if (this._tParts) this._tParts.dev = Math.round(performance.now() - tDev);
  }

  _shortNameOf(name) {
    const bare = String(name || '').replace(/[（(][^)）]*[)）]/g, '').trim() || String(name || '');
    let s = bare;
    if (bare.length > 11) {
      const cut = bare.slice(0, 11);
      const sp = cut.lastIndexOf(' ');
      s = (sp >= 5 ? cut.slice(0, sp) : cut) + '…';
    }
    return s;
  }

  _createDevice(item, room) {
    // 楼间来回切时同一台设备会反复"移除再创建"：销毁几何/材质是毫秒级的大头
    // （一层 20 台能吃掉半秒）。这里按 entity 留着，下一层切回来直接挂回场景
    const pooled = this._devPool?.get(item.entity_id);
    if (pooled) {
      this._devPool.delete(item.entity_id);
      pooled.room = room;
      if (pooled.label) {
        pooled.label.style.display = '';
        if (pooled.label.textContent !== item.name) pooled.label.textContent = item.name;
      }
      pooled.name = item.name;
      pooled.short = this._shortNameOf(item.name);
      pooled.surface = item.surface;
      // 和新建时一样从暗处亮起：不然会把上一层残留的亮度带进来，看着像错色
      pooled.level = 0;
      pooled.flash = 0;
      pooled.group.visible = true;
      pooled.hit.visible = true;
      this.scene.add(pooled.group);
      this.scene.add(pooled.hit);
      if (pooled.airWorld && pooled.air) this.scene.add(pooled.air);
      if (pooled.airPadWorld && pooled.airPad) this.scene.add(pooled.airPad);
      return pooled;
    }
    const group = new THREE.Group();
    this.scene.add(group);

    const label = document.createElement('div');
    label.className = 'lbl';
    label.dataset.raw = '1'; // 设备名原样显示，不参与中英替换
    label.textContent = item.name;
    this.labelHost.appendChild(label);

    // 平面图里名字要短：去掉「(通用开关号 17)」这类后缀，太长截到词边界上
    const shortName = this._shortNameOf(item.name);

    const dev = {
      entity_id: item.entity_id,
      domain: item.domain,
      name: item.name,
      short: shortName,
      surface: item.surface,
      room,
      group,
      label,
      targetPos: new THREE.Vector3(0, 0, 0),
      level: 0,
      target: 0,
      flash: 0,
      on: false,
      // 发光色：color 是当前渲染用色，colorTarget 由状态同步写入
      color: new THREE.Color(0xffb066),
      colorTarget: new THREE.Color(0xffb066),
    };

    const hit = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 0.55, 0.55),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    hit.userData.device = dev;
    this.scene.add(hit);
    dev.hit = hit;

    this._buildFixture(dev);
    // 设备壳体的静态小块（底座、边条、灯臂、罩身）同材质烘成一块；
    // 灯面/罩口/光锥/光池/光晕/命中盒这些每帧要动的都留在 skip 里
    const keep = new Set();
    Object.keys(dev).forEach((k) => {
      const v = dev[k];
      if (v && v.isObject3D) keep.add(v);
      else if (Array.isArray(v)) v.forEach((x) => x && x.isObject3D && keep.add(x));
    });
    mergeStaticMeshes(dev.group, keep);
    return dev;
  }

  _buildFixture(dev) {
    const h = dev.room.h;
    const g = dev.group;
    const isCeilingLight = dev.domain === 'light' && dev.surface === 'ceiling';

    if (isCeilingLight) {
      // 筒灯位：一圈铜色收边 + 略微下沉的磨砂面板。
      // 从斜上方看下去是一枚细环，而不是一块贴在木地板上的白圆片——
      // 关灯时它应该"退到背景里"，只有点亮才浮出来
      const trim = new THREE.Mesh(
        new THREE.CylinderGeometry(0.152, 0.152, 0.018, 32),
        std(0xb6a888, { roughness: 0.38, metalness: 0.58 })
      );
      trim.position.y = 0.032;
      trim.castShadow = true;
      g.add(trim);

      const plate = new THREE.Mesh(
        new THREE.CylinderGeometry(0.126, 0.126, 0.012, 32),
        std(0xd5cfc2, { roughness: 0.88, metalness: 0.02 })
      );
      plate.position.y = 0.036;
      g.add(plate);

      const face = new THREE.Mesh(
        new THREE.CircleGeometry(0.112, 32),
        new THREE.MeshBasicMaterial({ color: 0xefeade, side: THREE.DoubleSide })
      );
      face.rotation.x = -Math.PI / 2;
      face.position.y = 0.043;
      g.add(face);
      dev.face = face;

      const cone = makeCone(0.95, h, 0xffb066, 0.4);
      cone.position.y = -h / 2;
      g.add(cone);
      dev.cone = cone;

      const outer = makeCone(1.5, h, 0xffb066, 0.12);
      outer.position.y = -h / 2;
      g.add(outer);
      dev.outer = outer;

      const pool = this._makePool(1.15);
      pool.position.y = -dev.targetPos.y + 0.018;
      g.add(pool);
      dev.pool = pool;
      dev.poolY = pool.position.y;

      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: HALO_TEX, color: 0xffb066, transparent: true, opacity: 0.5,
          blending: THREE.AdditiveBlending, depthWrite: false,
        })
      );
      halo.scale.setScalar(1.45);
      // 灯罩光晕放在最上一层：场地、墙、光斑、光柱之后
      halo.renderOrder = 7;
      g.add(halo);
      dev.halo = halo;

      // 这里不再给每盏灯挂 PointLight：点光数量会直接抬高全场景每个材质的
      // 逐像素光照成本，9 盏常驻点光在 40 多台设备上就是纯粹的 GPU 税。
      // 真正照亮房间的点光由 _pointPool 统一调度（只保留最亮的 4 盏）

    } else if (dev.domain === 'light') {
      if (dev.surface === 'wall' || dev.surface === 'left' || dev.surface === 'right') {
        // 壁灯：竖向金属底座贴墙 + 出挑灯臂 + 开口朝下的锥形灯罩，墙上再铺一圈暖光斑
        const back = new THREE.Mesh(
          new THREE.BoxGeometry(0.16, 0.34, 0.055),
          std(0xe9e4da, { roughness: 0.5, metalness: 0.12 })
        );
        back.position.set(0, 0, 0.03);
        back.castShadow = true;
        g.add(back);
        dev.body = back;

        // 背板两侧的细边 + 中间一条细指示条：暗态下也读得出"墙上挂着一块板"
        const trimMat = std(0xc9a86a, { roughness: 0.35, metalness: 0.65 });
        [-0.082, 0.082].forEach((x) => {
          const t = new THREE.Mesh(new THREE.BoxGeometry(0.007, 0.34, 0.058), trimMat);
          t.position.set(x, 0, 0.03);
          g.add(t);
        });
        const strip = new THREE.Mesh(
          new THREE.BoxGeometry(0.012, 0.22, 0.006),
          new THREE.MeshBasicMaterial({ color: 0xffd9a8, transparent: true, opacity: 0.35 })
        );
        strip.position.set(0, -0.02, 0.06);
        g.add(strip);
        dev.strip = strip;

        const arm = new THREE.Mesh(
          new THREE.BoxGeometry(0.045, 0.045, 0.14),
          std(0xc9a86a, { roughness: 0.35, metalness: 0.7 })
        );
        arm.position.set(0, 0.13, 0.11);
        g.add(arm);

        const shade = new THREE.Mesh(
          new THREE.CylinderGeometry(0.09, 0.19, 0.22, 30, 1, true),
          std(0xf0ece4, { roughness: 0.55, side: THREE.DoubleSide })
        );
        shade.position.set(0, -0.005, 0.19);
        shade.castShadow = true;
        g.add(shade);
        dev.face = shade;
        dev.shadeMix = 0.9; // 罩身整体泛光，像磨砂玻璃

        // 罩口朝下，亮起来时是一枚发光圆盘
        const mouth = new THREE.Mesh(
          new THREE.CircleGeometry(0.185, 30),
          new THREE.MeshBasicMaterial({
            color: 0xeeece7, transparent: true, opacity: 0.9, side: THREE.DoubleSide,
          })
        );
        mouth.rotation.x = Math.PI / 2;
        mouth.position.set(0, -0.118, 0.19);
        g.add(mouth);
        dev.mouth = mouth;

        const halo = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: HALO_TEX, color: 0xffb066, transparent: true, opacity: 0.45,
            blending: THREE.AdditiveBlending, depthWrite: false,
          })
        );
        halo.scale.setScalar(0.9);
        halo.position.set(0, -0.11, 0.19);
        halo.renderOrder = 7;
        g.add(halo);
        dev.halo = halo;

        // 墙上的暖光弧：这是"灯挂在墙上"最直观的线索，不亮时权重为 0
        const glow = new THREE.Mesh(
          new THREE.PlaneGeometry(1.0, 1.15),
          new THREE.MeshBasicMaterial({
            map: GLOW_TEX, color: 0xffb066, transparent: true, opacity: 0,
            blending: THREE.AdditiveBlending, depthWrite: false,
          })
        );
        glow.position.set(0, -0.2, 0.004);
        g.add(glow);
        dev.wallGlow = glow;

        // 向下打的短光锥
        const cone = makeCone(0.4, 0.95, 0xffb066, 0.3);
        cone.position.set(0, -0.118 - 0.475, 0.19);
        g.add(cone);
        dev.cone = cone;

        const pool = this._makePool(0.78);
        pool.position.set(0, -dev.targetPos.y + 0.02, 0.175);
        g.add(pool);
        dev.pool = pool;
        dev.poolY = pool.position.y;

      } else {
        const pole = new THREE.Mesh(
          new THREE.CylinderGeometry(0.026, 0.026, 1.34, 12),
          std(0xb9bcc0, { roughness: 0.32, metalness: 0.8 })
        );
        pole.position.y = 0.67;
        pole.castShadow = true;
        g.add(pole);

        const base = new THREE.Mesh(
          new THREE.CylinderGeometry(0.18, 0.2, 0.04, 24),
          std(0x9ea2a6, { roughness: 0.4, metalness: 0.75 })
        );
        base.position.y = 0.02;
        g.add(base);

        const shade = new THREE.Mesh(
          new THREE.CylinderGeometry(0.21, 0.28, 0.38, 20, 1, true),
          std(0xf1ede5, { roughness: 0.6, side: THREE.DoubleSide, transparent: true, opacity: 0.94 })
        );
        shade.position.y = 1.57;
        shade.castShadow = true;
        g.add(shade);
        dev.face = shade;
        dev.shadeMix = 0.9;

        // 罩口和罩顶各一道细金属圈：没开灯时也能看出这是一盏布罩落地灯
        [1.38, 1.76].forEach((y, i) => {
          const ring = new THREE.Mesh(
            new THREE.CylinderGeometry(i ? 0.212 : 0.282, i ? 0.212 : 0.282, 0.012, 24, 1, true),
            std(0xc9b79a, { roughness: 0.35, metalness: 0.6 })
          );
          ring.position.y = y;
          g.add(ring);
        });

        const halo = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: HALO_TEX, color: 0xffb066, transparent: true, opacity: 0.4,
            blending: THREE.AdditiveBlending, depthWrite: false,
          })
        );
        halo.scale.setScalar(1.5);
        halo.position.y = 1.57;
        halo.renderOrder = 7;
        g.add(halo);
        dev.halo = halo;

        const pool = this._makePool(1.0);
        pool.position.y = -dev.targetPos.y + 0.02;
        g.add(pool);
        dev.pool = pool;
        dev.poolY = pool.position.y;
      }

      // 侧墙上的灯要转到朝房间里，不然会插进墙里
      if (dev.surface === 'left') g.rotation.y = Math.PI / 2;
      else if (dev.surface === 'right') g.rotation.y = -Math.PI / 2;

    } else if (dev.domain === 'climate') {
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(1.0, 0.3, 0.22),
        std(0xf2f0ec, { roughness: 0.42, metalness: 0.05 })
      );
      body.castShadow = true;
      g.add(body);
      dev.body = body;

      const vent = new THREE.Mesh(
        new THREE.PlaneGeometry(0.88, 0.05),
        new THREE.MeshBasicMaterial({ color: 0xcfd5d8, transparent: true, opacity: 0.55 })
      );
      vent.position.set(0, -0.12, 0.115);
      g.add(vent);
      dev.vent = vent;

      // 旧方案是"一个半透明圆锥 + 七颗发光球沿直线往下掉"，投影时像手电筒照地板。
      // 现在换成真正的流动风：空调从出风口朝房间吹，地暖铺满房间往上冒，
      // 颜色跟冷热状态走（制冷青、制热橙、送风薄荷），颜色由 setStates 写入。
      dev.floorHeat = /地暖|地热|floor\s*heat|floorheating/i.test(dev.name || '');
      dev.airColor = new THREE.Color(0x9fdcff);
      const rm = dev.room || {};
      if (dev.floorHeat) {
        const rise = makeAirRise(rm);
        this.scene.add(rise);
        dev.air = rise;
        dev.airWorld = true;
        // 地面再压一层暖光，单看粒子容易以为是灰尘，加光斑才像"地在发热"
        const pad = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: HALO_TEX, color: 0xff9a4d, transparent: true, opacity: 0,
            blending: THREE.AdditiveBlending, depthWrite: false,
          })
        );
        // 光斑按房间短边收，别超出墙线：圆形叠加一旦压到墙外，走廊地板会跟着泛红
        const padSize = Math.min(rm.w || 3, rm.d || 3) * 0.96;
        pad.scale.set(padSize, padSize, 1);
        pad.position.set(rm.x || 0, 0.03, rm.z || 0);
        this.scene.add(pad);
        dev.airPad = pad;
        dev.airPadWorld = true;
      } else {
        dev.air = makeAirJet();
        this.scene.add(dev.air);
        dev.airWorld = true;
        dev.airKind = 'jet';
      }

    } else if (dev.domain === 'cover') {
      // 帘子按开合度缩放：以前是四片固定宽度、固定位置，颜色又和墙一样，
      // 站在画面前根本分不出窗帘是开是关
      dev.panels = [];
      // 帘子要贴着它挂的那面墙：侧墙（左/右）沿 z 铺，后墙沿 x 铺
      const alongX = dev.surface === 'wall' || dev.surface === 'back' || dev.surface === 'front';
      for (let i = 0; i < 4; i += 1) {
        const m = new THREE.MeshStandardMaterial({
          color: CURTAIN, roughness: 0.92, metalness: 0.0,
          side: THREE.DoubleSide, transparent: true, opacity: 0.9,
          emissive: 0x18242f, emissiveIntensity: 0.4,
        });
        // 帘面带正弦褶皱：四片的相位首尾相接，合起来是一整幅起伏的布，
        // 而不是四块贴着墙的平板
        const geo = new THREE.PlaneGeometry(1, 1, 10, 1);
        const pa = geo.attributes.position;
        for (let v = 0; v < pa.count; v += 1) {
          const u = pa.getX(v) + 0.5;
          pa.setZ(v, Math.sin(((i + u) / 4) * Math.PI * 4) * 0.026);
        }
        pa.needsUpdate = true;
        geo.computeVertexNormals();
        const panel = new THREE.Mesh(geo, m);
        panel.rotation.y = alongX ? 0 : Math.PI / 2;
        panel.userData.idx = i;
        g.add(panel);
        dev.panels.push(panel);
      }
      const rod = new THREE.Mesh(
        new THREE.BoxGeometry(alongX ? 1.94 : 0.075, 0.055, alongX ? 0.075 : 1.94),
        std(0x8e959b, { metalness: 0.8, roughness: 0.3 })
      );
      g.add(rod);
      dev.rod = rod;
      dev.coverAlongX = alongX;
      dev.coverPos = -1; // -1 = 还没拿到状态，先按全关画
      this._layoutCover(dev);

    } else if (dev.domain === 'sensor' || dev.domain === 'binary_sensor') {
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(0.21, 0.27, 0.05),
        std(0xf4f2ee, { roughness: 0.4, metalness: 0.05 })
      );
      g.add(body);
      const led = new THREE.Mesh(
        new THREE.CircleGeometry(0.026, 14),
        new THREE.MeshBasicMaterial({ color: 0xd6d3cd, transparent: true, opacity: 0.9 })
      );
      led.position.set(0.045, 0.055, 0.024);
      g.add(led);
      dev.face = led;

    } else {
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(0.34, 0.44, 0.07),
        std(0xf4f2ee, { roughness: 0.42, metalness: 0.05 })
      );
      g.add(body);
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(0.27, 0.35),
        new THREE.MeshBasicMaterial({ color: 0xe6e3dd, transparent: true, opacity: 0.9 })
      );
      face.position.z = 0.038;
      g.add(face);
      dev.face = face;
    }
  }

  _layoutCover(dev) {
    if (!dev.panels) return;
    const h = dev.room.h;
    // 帘子按墙高垂下来：挂点只决定窗帘挂在墙面的哪个位置，高度跟着天花走。
    // 以前按挂点高度算，设备摆在 1.5 米就只剩半截帘，像墙上贴了块板
    const topW = Math.max(1.2, h - 0.12);
    const botW = 0.08;
    const hh = Math.max(0.6, Math.min(2.65, topW - botW));
    const cy = (topW + botW) / 2 - dev.targetPos.y;
    // 布幅随墙面长度走，但同一面墙上往往挂着好几路遮阳：按最近邻间距收窄，
    // 否则每路都摊满整面墙——邻居互相压，最外侧还会穿出墙体
    const alongX = !!dev.coverAlongX;
    const room = dev.room || {};
    const wallLen = (alongX ? Number(room.w) : Number(room.d)) || 3;
    const centerW = alongX ? Number(room.x) || 0 : Number(room.z) || 0;
    const me = alongX ? dev.targetPos.x : dev.targetPos.z;
    let gap = Infinity;
    (this._coverPeers || []).forEach((o) => {
      if (!o || o.id === dev.entity_id) return;
      if (o.ax !== alongX || o.s !== (dev.surface || '')) return;
      // 同一间房 = 同一套房间尺寸和中心
      if (alongX ? o.w !== wallLen || o.cx !== centerW : o.d !== wallLen || o.cz !== centerW) return;
      const om = alongX ? o.x : o.z;
      gap = Math.min(gap, Math.abs(om - me));
    });
    // 三种上限取小：墙长七成八、离邻居一半再留缝、墙长本身减一道端距
    // 邻居间距略加成 1.04：相邻两幅窗帘边缘叠一点，缝合起来才像一整面窗帘
    const span = Math.min(wallLen * 0.78, Number.isFinite(gap) ? gap * 1.04 : Infinity, wallLen - 0.12);
    const FULL = Math.max(0.32, span);
    // current_position：100 = 全开、0 = 全关。用开合度决定帘子摊开多宽：
    // 全关铺满，越开越往两侧收，全开只剩两边两摞窄边——远看一眼就知道状态
    const pos = typeof dev.coverPos === 'number' && dev.coverPos >= 0 ? dev.coverPos : 0;
    const cover = Math.max(0, Math.min(1, 1 - pos / 100));
    const w = Math.max(0.04, (cover * FULL) / 4);
    // 挂点贴着墙角时把帘子整体往房间里挪，而不是让布幅穿出去
    const limit = Math.max(0, (wallLen - FULL) / 2 - 0.02);
    // 帘子默认以挂点为中心；挂点靠墙角时才整体内移，移动量按"挂点实际偏移 vs 允许偏移"算
    const pinned = Math.max(-limit, Math.min(limit, me - centerW));
    const center = pinned - (me - centerW);
    // 布料离墙 12cm：贴太近会被墙体本身的深度挤掉（薄墙 + 设备落点只留 3cm 余量）
    const nx = dev.surface === 'left' ? 0.12 : dev.surface === 'right' ? -0.12 : 0;
    const nz = dev.surface === 'wall' || dev.surface === 'back' ? 0.12 : dev.surface === 'front' ? -0.12 : 0;
    dev.panels.forEach((panel, i) => {
      const side = i < 2 ? -1 : 1;
      const k = i % 2;
      const off = center + side * (FULL / 2 - w * (k + 0.5));
      // 褶皱已经做在几何里了，这里只管沿墙排开
      if (alongX) panel.position.set(off, cy, nz);
      else panel.position.set(nx, cy, off);
      panel.scale.set(w, hh, 1);
      // 关得越满布料越厚实；剩下窄边时略透，避免全开时还像一堵蓝色墙
      panel.material.opacity = 0.55 + 0.4 * cover;
    });
    // 轨道跟着布幅一起伸缩，长度同样不能超墙
    if (dev.rod) {
      const rodLen = Math.min(FULL + 0.12, wallLen - 0.04);
      const rl = rodLen / 1.94;
      // 轨道挂在帘顶（天花下沿），不能还留在设备挂点那一米五的高度
      const ry = topW - 0.05 - dev.targetPos.y;
      if (alongX) {
        dev.rod.scale.set(rl, 1, 1);
        dev.rod.position.set(center, ry, 0);
      } else {
        dev.rod.scale.set(1, 1, rl);
        dev.rod.position.set(0, ry, center);
      }
    }
  }

  _makePool(radius) {
    const m = new THREE.Mesh(
      new THREE.CircleGeometry(radius, 40),
      new THREE.MeshBasicMaterial({
        map: GLOW_TEX, transparent: true, opacity: 0, depthWrite: false,
        blending: THREE.AdditiveBlending, color: 0xffb066,
      })
    );
    m.rotation.x = -Math.PI / 2;
    // 地面光斑压在地板之上、光锥之下：地板 → 光斑 → 光柱 → 灯光晕
    m.renderOrder = 5;
    return m;
  }

  // 离开当前楼层：只把对象从场景摘下来收进池子，几何/材质/标签都留着。
  // 真销毁要 traverse + dispose 一整套，一层二十来台就是半秒的卡顿；
  // 而这些对象下一层再切回来时一模一样还能用
  _retireDevice(dev) {
    this.scene.remove(dev.group);
    this.scene.remove(dev.hit);
    if (dev.airWorld && dev.air) this.scene.remove(dev.air);
    if (dev.airPadWorld && dev.airPad) this.scene.remove(dev.airPad);
    if (dev.label) dev.label.style.display = 'none';
    if (this.selected === dev) this.selected = null;
    if (!this._devPool) this._devPool = new Map();
    this._devPool.set(dev.entity_id, dev);
  }

  // 设备真的不在了（被删/改名换了实体）才走这里：连对象一起还给 GPU
  _removeDevice(dev) {
    this.scene.remove(dev.group);
    this.scene.remove(dev.hit);
    dev.hit.geometry.dispose();
    dev.hit.material.dispose();
    dev.label.remove();
    // 地暖的气流和地面光斑直接挂在场景上（要覆盖整间房），不随 group 一起收掉
    if (dev.airWorld && dev.air) {
      this.scene.remove(dev.air);
      dev.air.geometry.dispose();
      dev.air.material.dispose();
      dev.air = null;
    }
    if (dev.airPadWorld && dev.airPad) {
      this.scene.remove(dev.airPad);
      dev.airPad.material.dispose();
      dev.airPad = null;
    }
    dev.group.traverse((obj) => {
      obj.geometry?.dispose?.();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => m.dispose?.());
      }
    });
    if (this.selected === dev) this.selected = null;
  }

  // 池子只留"整个住宅里确实还有"的设备：真被删掉的那些顺手清干净
  pruneDevicePool(aliveIds) {
    if (!this._devPool?.size) return;
    const alive = new Set(aliveIds);
    for (const [eid, dev] of Array.from(this._devPool)) {
      if (alive.has(eid)) continue;
      this._devPool.delete(eid);
      this._removeDevice(dev);
    }
  }

  /* ---- 状态同步 ---- */
  setStates(getState) {
    this.devices.forEach((dev) => {
      const state = getState(dev.entity_id);
      let on = false;
      let level = 0;

      if (state) {
        const domain = dev.domain;
        if (domain === 'light') {
          on = state.state === 'on';
          const bri = state.attributes.brightness;
          level = on ? (typeof bri === 'number' ? Math.max(0.06, bri / 255) : 1) : 0;
          // 灯的真实颜色：调色/调色温后 3D 里的灯要跟着变，不再一律暖白
          const hex = lightColorHex(state.attributes);
          dev.colorTarget.setHex(hex == null ? 0xffb066 : hex);
        } else if (domain === 'climate') {
          on = state.state !== 'off' && state.state !== 'unavailable';
          const act = String(state.attributes.hvac_action || state.state || '');
          // 送风强度也跟着风量档位走：低风一档、高风满格
          const fan = String(state.attributes.fan_mode || '');
          const boost = /high|turbo|强/.test(fan) ? 1 : /low|低/.test(fan) ? 0.72 : 0.88;
          level = on ? (act === 'idle' ? 0.3 : boost) : 0;
          // 风色按动作分：制冷青、制热橙、送风薄荷、除湿淡紫，停着就是灰白
          let hex = 0x9fdcff;
          if (!on || act === 'off') hex = 0xcfd5d8;
          else if (act === 'heating') hex = 0xffa257;
          else if (act === 'cooling') hex = 0x6ef2ff;
          else if (act === 'drying') hex = 0xc3b2ff;
          else if (act === 'fan') hex = 0x8fe8d5;
          dev.airColor.setHex(hex);
        } else if (domain === 'cover') {
          const pos = state.attributes.current_position;
          const opening = state.state === 'opening';
          const closing = state.state === 'closing';
          on = typeof pos === 'number' ? pos > 5 : state.state === 'open' || opening;
          level = typeof pos === 'number' ? pos / 100 : on ? 1 : 0;
          // 帘子按位置摊开；没有位置属性（开关停式遮阳模块）时用开/关状态给两端值，
          // unknown / unavailable 保持上一次的形态，别把帘子瞬间抹平
          let nextPos = null;
          if (typeof pos === 'number') nextPos = pos;
          else if (opening || state.state === 'open') nextPos = 100;
          else if (closing || state.state === 'closed') nextPos = 0;
          if (nextPos !== null && nextPos !== dev.coverPos) {
            dev.coverPos = nextPos;
            this._layoutCover(dev);
          }
        } else if (domain === 'fan') {
          on = state.state === 'on';
          level = on ? 0.7 : 0;
        } else {
          on = state.state === 'on';
          level = on ? 0.5 : 0;
        }
      }

      if (on !== dev.on && this._ready) {
        dev.flash = 1;
        if (on && dev.domain !== 'climate') this._spawnShock(dev.targetPos, dev.colorTarget.getHex(), 1.1);
      }
      dev.on = on;
      dev.target = level;
    });
    this._ready = true;
    // 循环可能已经因为长期静止停掉了，数据一变立刻叫醒
    this._kick();
  }

  _spawnShock(pos, color, radius) {
    while (this.shocks.length > 4) {
      const old = this.shocks.shift();
      this.scene.remove(old.m);
      old.m.geometry.dispose();
      old.m.material.dispose();
    }
    const make = (base, dur, mul) => {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(2, 2),
        new THREE.MeshBasicMaterial({
          map: RING_TEX, color, transparent: true, opacity: 0, depthWrite: false,
          blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        })
      );
      m.rotation.x = -Math.PI / 2;
      m.position.set(pos.x, 0.05, pos.z);
      m.scale.setScalar(0.3);
      this.scene.add(m);
      this.shocks.push({ m, life: 0, base, dur, radius: (radius || 3) * mul });
    };
    make(0.62, 1.05, 1);
    make(0.26, 1.32, 1.28);
  }

  /* ---- 交互 ---- */
  _bindPointer() {
    const el = this.renderer.domElement;
    let orbit = null;
    let drag = null;
    let roomDrag = null;
    let furnDrag = null;
    let moved = false;
    let swallowClick = false;
    // 整宅总览里按下先记住点到的房间/设备，松手没拖动才算"点选"，
    // 否则拖图纸平移会顺手弹出房间面板，挡住整张图
    let pendSel = null;
    // 3D 里按下记下点到的家具/墙：松手没拖动才把它设成旋转轴心，
    // 按住拖动是"绕着当前选中的那个转"，不能因为按在别处就把轴心搬走
    let pendFocus;

    const setPointer = (ev) => {
      const rect = el.getBoundingClientRect();
      this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    };

    // 指针捕获一律走这两个包一层：捕获不到（合成事件、浏览器不认这个 id）时
    // 浏览器会抛异常，一抛就打断后面的"松手落结果"——以前就是这么丢点击的
    const capture = (id) => {
      try {
        el.setPointerCapture?.(id);
      } catch (err) {
        /* 捕获不到就算了，拖动靠 pointermove 也能跑 */
      }
    };
    const release = (id) => {
      try {
        el.releasePointerCapture?.(id);
      } catch (err) {
        /* 没捕获过就没什么可释放的 */
      }
    };

    el.addEventListener('pointermove', (ev) => {
      // 这里不无条件 setPointer、也不无条件做射线拾取：真实鼠标每秒几十到上千条
      // move，每条都量一次 boundingRect（强制同步布局）再拿射线打一遍家具和墙，
      // 主线程排不出帧，手就跟不上画面了。拖动分支只做算术，悬停拾取走节流
      if (this._interacting) this._interactAt = performance.now();
      // 画面静止时渲染循环是停着的，手一动立刻接管
      this._kick();

      if (furnDrag) {
        const dist = Math.hypot(ev.clientX - furnDrag.x, ev.clientY - furnDrag.y);
        if (!moved && dist < 3) return;
        moved = true;
        swallowClick = true;
        el.style.cursor = 'grabbing';
        this._interactKind = 'furn';
        this._beginInteract();
        setPointer(ev);
        this.ray.setFromCamera(this.pointer, this.camera);
        const hit = new THREE.Vector3();
        if (this.ray.ray.intersectPlane(furnDrag.plane, hit)) {
          const spot = this._moveFurn(furnDrag.piece, hit.x - furnDrag.room.x, hit.z - furnDrag.room.z);
          if (spot) this.hooks.onFurnDrag?.(spot.room, furnDrag.piece.userData.fkey, spot.x, spot.z);
        }
        return;
      }

      if (roomDrag) {
        const dist = Math.hypot(ev.clientX - roomDrag.x, ev.clientY - roomDrag.y);
        if (!moved && dist < 4) return;
        moved = true;
        swallowClick = true;
        el.style.cursor = 'grabbing';
        this._interactKind = 'room';
        this._beginInteract();
        setPointer(ev);
        this.ray.setFromCamera(this.pointer, this.camera);
        const hit = new THREE.Vector3();
        if (this.ray.ray.intersectPlane(roomDrag.plane, hit)) {
          this._moveRoom(roomDrag.room, hit.x - roomDrag.dx, hit.z - roomDrag.dz);
          this.hooks.onRoomDrag?.(roomDrag.room);
        }
        return;
      }

      if (drag) {
        const dist = Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y);
        if (!moved && dist < 5) return;
        moved = true;
        swallowClick = true;
        el.style.cursor = 'grabbing';
        this._interactKind = 'dev';
        this._beginInteract();
        setPointer(ev);
        const p = this._projectDevice(drag.dev, this.pointer);
        if (p) {
          drag.dev.targetPos.copy(p);
          // 平面视图里标记压在地面上，别让高度把它顶起来
          const py = this.viewMode === 'plan' ? 0.02 : p.y;
          drag.dev.group.position.set(p.x, py, p.z);
          drag.dev.hit.position.set(p.x, py, p.z);
          this.hooks.onDrag?.(drag.dev, p);
        }
        return;
      }

      if (orbit) {
        const dx = ev.clientX - orbit.x;
        const dy = ev.clientY - orbit.y;
        if (!moved && Math.hypot(dx, dy) < 5) return;
        moved = true;
        swallowClick = true;
        el.style.cursor = 'grabbing';
        // 真正开始拖动才降档：点一下设备控制灯的复选框不该让光锥闪一下
        this._interactKind = orbit.pan ? 'pan' : 'orbit';
        this._beginInteract();
        if (orbit.pan) {
          // 拖地板 = 平移图纸：内容跟着鼠标走，松手位置保留。
          // 这里必须用增量（dx 是从按下点算的累计值，直接往 panOff 上叠会越拖越飞）
          const px = ev.clientX - orbit.x;
          const py = ev.clientY - orbit.y;
          orbit.x = ev.clientX;
          orbit.y = ev.clientY;
          this.panOff.x -= px;
          this.panOff.y += py;
          this._clampPan();
          // 平移只要重摆相机，不必重新拟合（原来每帧跑两轮角点迭代，拖起来发涩）
          this._placeCamera(this._fitVals);
          return;
        }
        // 墙是实心的，转到背面就只剩一堵墙：角度收在正面斜视这一段
        // 方向：抓住房子拖，离手最近的一侧跟着鼠标走（往右拖，近端往右滑、远端往左滑 = 整体顺时针/往右转）
        // 灵敏度按"全屏横扫约 160°"调：原来 0.0052 一扫就是 300°，
        // 手一抖房子就甩到背面，只能来回找角度
        const prevYaw = this.targetYaw;
        const prevPitch = this.targetPitch;
        // 水平方向不再限位：取景按外接圆算，转到任意朝向画面都一样大、不会裁角，
        // 所以可以一直转下去（转多少圈都行）。竖直方向放到 9°~84°：
        // 压到接近平视能站在房子外面看立面，高一点接近俯视看布局；
        // 再往下就贴地平线了，五层玻璃壳会叠成一条，看不出东西
        this.targetYaw = orbit.yaw - dx * 0.0030;
        this.targetPitch = THREE.MathUtils.clamp(orbit.pitch + dy * 0.0032, 0.16, 1.46);
        // 记住最后一段的角速度：松手后按这个速度再滑一小段（几十毫秒就开始衰减，
        // 约 0.3 秒停住），比"手一松画面当场定格"顺得多，也不至于收不住
        const nowT = performance.now();
        const span = Math.max(8, nowT - (orbit.t || nowT));
        orbit.t = nowT;
        this._yawVel = THREE.MathUtils.clamp(((this.targetYaw - prevYaw) / span) * 1000, -3, 3);
        this._pitchVel = THREE.MathUtils.clamp(((this.targetPitch - prevPitch) / span) * 1000, -2, 2);
        return;
      }

      // 悬停拾取是这条事件里唯一的重活：45ms 一次足够跟手，其余时间全留给渲染
      const hovNow = performance.now();
      if (hovNow - (this._hoverAt || 0) < 45) return;
      this._hoverAt = hovNow;
      setPointer(ev);
      const dev = this._pick(ev);
      // 名字默认不常驻，悬停就是唯一入口：一进一出必须立刻刷新标签，
      // 不能等静态帧循环（静止 1.2 秒后 rAF 已经停了）
      const wasHover = this.hover;
      this.hover = dev;
      if (dev !== wasHover) {
        this._updateLabels();
        this._kick();
      }
      if (this.layoutMode) {
        el.style.cursor = dev
          ? 'pointer'
          : this._pickFurn(ev.clientX, ev.clientY)
            ? 'move'
            : this._pickRoom(ev.clientX, ev.clientY)
              ? 'move'
              : 'default';
        return;
      }
      // 3D 里左键到哪都能转，所以整块画布都是兼容的抓取光标，只有设备是手型
      el.style.cursor = dev ? 'pointer' : 'grab';
    });

    // 双击：退出"凑近看某件家具"，回到看整层的默认视角（转累了有个一键复位）
    el.addEventListener('dblclick', () => {
      if (this.layoutMode) return;
      if (this.pivot) {
        this.pivot = null;
        this._paintPivot();
      }
      this.panOff.x = 0;
      this.panOff.y = 0;
      // 滚轮缩放也要一起复位：只回角度的话，缩到最远再双击，房子还是那一小点，
      // 看着像"复位没生效"——复位就该回到"整层刚好装满一屏"那张构图
      this.zoom = 1;
      this._zoomTo = null;
      // 复位要当场到位再拟合：只改 target 的话，_fitCamera 拿到的还是上一帧的
      // 朝向，拟合出来的取景会比真实全景大一档，看着像"复位了但没完全复位"
      this.viewYaw = this.targetYaw = Math.PI / 4;
      this.viewPitch = this.targetPitch = 1.1;
      // 角点缓存和取景中心的平滑值也一并作废：这两样留着，
      // 拟合还会沿用上一张构图，双击之后看着像没回去
      this._cornerKey = null;
      this._camAt = null;
      this._fitCamera();
      this._kick();
    });

    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 && ev.button !== 1 && ev.button !== 2) return;
      // 平移键：右键 / 中键 / Shift+左键。左键单纯转视角——
      // 之前"只有房子外那圈空白能拖平移"在整层铺满屏幕时根本没有落点，
      // 这就是"平移难用"的根源：平移感觉得靠撞运气找空隙
      const panKey = ev.button !== 0 || ev.shiftKey;
      setPointer(ev);
      moved = false;
      pendFocus = undefined;
      // 重新按下就掐掉上一次的滑行，别让两个动作叠在一起
      this._yawVel = 0;
      this._pitchVel = 0;
      this._kick();

      // 平面视图才可以摆东西：设备 → 家具 → 房间，都没打到就平移图纸。
      // 房间里几乎被家具和开关占满，想整间搬走就按住 Alt：这时候不管下面压着什么，
      // 抓到的都是房间本身
      if (this.layoutMode && !panKey) {
        // 从房名按下来的：不用再猜下面压着什么，就是要搬这间房
        const forced = this._grabRoom;
        this._grabRoom = null;
        if (forced) {
          setPointer(ev);
          this.ray.setFromCamera(this.pointer, this.camera);
          const hit = new THREE.Vector3();
          const ok = this.ray.ray.intersectPlane(this._groundPlane, hit);
          this.selectRoom(forced);
          roomDrag = {
            room: forced,
            x: ev.clientX,
            y: ev.clientY,
            // 按下点相对房间中心的偏移：抓的是名字而不是正中心，
            // 不补这一下，房间会在按下的瞬间"跳"到指针底下
            dx: ok ? hit.x - forced.x : 0,
            dz: ok ? hit.z - forced.z : 0,
            plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.0),
          };
          drag = null;
          orbit = null;
          capture(ev.pointerId);
          return;
        }
        const grabRoom = !!ev.altKey;
        const dev0 = grabRoom ? null : this._pick(ev);
        if (dev0) {
          this.select(dev0);
          drag = { dev: dev0, x: ev.clientX, y: ev.clientY };
          capture(ev.pointerId);
          return;
        }
        const piece = grabRoom ? null : this._pickFurn(ev.clientX, ev.clientY);
        if (piece) {
          const room = this.roomById(piece.userData.roomId);
          this.selectRoom(room);
          furnDrag = {
            piece,
            room,
            x: ev.clientX,
            y: ev.clientY,
            plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
          };
          drag = null;
          orbit = null;
          capture(ev.pointerId);
          return;
        }
        const r = this._pickRoom(ev.clientX, ev.clientY);
        if (r) {
          this.selectRoom(r.room);
          roomDrag = {
            room: r.room,
            x: ev.clientX,
            y: ev.clientY,
            // 记录按下点相对房间中心的偏移，拖动时房间不会跳一下
            dx: r.hit.x - r.room.x,
            dz: r.hit.z - r.room.z,
            plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.0),
          };
          drag = null;
          orbit = null;
          capture(ev.pointerId);
          return;
        }
        this.selectRoom(null);
        drag = null;
        orbit = { x: ev.clientX, y: ev.clientY, pan: true };
        capture(ev.pointerId);
        return;
      }

      // 整宅总览：平面里是只读图纸，3D 里是叠起来的整栋——两种都能转/平移着看
      if (this.allFloors) {
        const dev0 = panKey ? null : this._pick(ev);
        const hitRoom = dev0 ? null : this._pickRoom(ev.clientX, ev.clientY);
        pendSel = { dev: dev0 || null, room: hitRoom ? hitRoom.room : null };
        drag = null;
        orbit =
          this.viewMode === 'plan'
            ? { x: ev.clientX, y: ev.clientY, pan: true }
            : {
                x: ev.clientX,
                y: ev.clientY,
                yaw: this.targetYaw,
                pitch: this.targetPitch,
                pan: panKey,
              };
        capture(ev.pointerId);
        return;
      }

      // 3D 视图只负责看状态：左键拖转视角（点房子上也能转，不必找空白），
      // 右键/Shift 拖平移，滚轮缩放；点设备弹面板，点家具/墙绕它转
      drag = null;
      if (panKey) {
        // 平移不拾取：省一次射线，按下去立刻就能拖
        orbit = { x: ev.clientX, y: ev.clientY, pan: true };
        capture(ev.pointerId);
        return;
      }
      const dev = this._pick(ev);
      const focus = dev ? null : this._pickFocus(ev.clientX, ev.clientY);
      // 设备也只记、不当场选中：手指从开关上划过去拖视角时，面板不该跳出来。
      // 家具/墙同理，松手没拖动才换轴心
      pendFocus = dev ? { dev } : focus;
      orbit = {
        x: ev.clientX,
        y: ev.clientY,
        yaw: this.targetYaw,
        pitch: this.targetPitch,
        pan: false,
      };
      capture(ev.pointerId);
    });

    // 右键拖要能拖，得先吃掉浏览器的右键菜单；顺便拦掉页面滚动的默认行为
    el.addEventListener('contextmenu', (ev) => ev.preventDefault());

    // 滚轮缩放：以屏幕中心为准，0.35~3 倍。没有它，"想凑近看这张桌子"
    // 就只能先点中它再转，等于把缩放这件小事也绑在拾取上
    el.addEventListener(
      'wheel',
      (ev) => {
        ev.preventDefault();
        const next = THREE.MathUtils.clamp(
          (this.zoom || 1) * Math.exp(ev.deltaY * 0.0013),
          0.35,
          3
        );
        if (Math.abs(next - this.zoom) < 0.001) return;
        const k = next / (this.zoom || 1);
        // 手动缩放了就别再让收工时的自动收景插一脚
        this._zoomTo = null;
        // 缩放本身一定要生效，锚点补偿是"更好看"的部分：任何一步算不出来都不能
        // 把整次缩放一起吞掉（否则滚轮就像没接上）
        this.zoom = next;
        try {
          // 以光标为锚点：鼠标指着哪张床、哪个开关，放大后它还该在那儿。
          // 只绕屏幕中心缩放的话，想看清的那件东西会被推出画面，得再拖回来。
          // panOff 存的是"像素"，而它乘的是缩放后的每像素米数，所以先除 k 换回
          // 旧尺度，再按 (1-k) 沿右/上方向补回光标偏离中心的那一段
          const rect = el.getBoundingClientRect();
          const nx = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
          const ny = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
          const gain = (1 - k) / k;
          this.panOff.x += nx * gain * this.width * 0.5;
          this.panOff.y += ny * gain * this.height * 0.5;
          this._clampPan();
        } catch (err) {
          /* 补偿失败就按中心缩放 */
        }
        this._placeCamera(this._fitVals);
        this._kick();
      },
      { passive: false }
    );

    el.addEventListener('pointerup', (ev) => {
      el.style.cursor = this.layoutMode ? 'move' : '';
      release(ev.pointerId);
      // 松手立刻回到满画质，别让用户看到低分辨率的画面停在原地
      this._endInteract();
      // 3D 里轻点家具/墙才换轴心，轻点设备才弹面板；按住拖动是绕当前轴心转，
      // 轴心和面板都不跟着手指跑
      if (pendFocus !== undefined) {
        if (!moved) {
          if (pendFocus && pendFocus.dev) this.select(pendFocus.dev);
          else this._setPivot(pendFocus);
        }
        pendFocus = undefined;
      }
      if (this.allFloors && pendSel) {
        if (!moved) {
          if (pendSel.dev) this.select(pendSel.dev);
          else this.selectRoom(pendSel.room);
        }
        // 转过之后不再补取景：视锥跟着朝向重算 = 一转完房子自己放大缩小，
        // 这正是"转起来像缩放"的来源。装得下靠 _fitCamera 里预留的转动余量
        pendSel = null;
        drag = null;
        orbit = null;
        setTimeout(() => { swallowClick = false; }, 0);
        return;
      }
      pendSel = null;
      if (furnDrag) {
        if (moved) {
          const p = furnDrag.piece;
          this.hooks.onFurnMove?.(
            furnDrag.room,
            p.userData.fkey,
            p.position.x,
            p.position.z
          );
        }
        furnDrag = null;
        drag = null;
        orbit = null;
        setTimeout(() => { swallowClick = false; }, 0);
        return;
      }
      if (roomDrag) {
        if (moved) {
          this._fitCamera();
          this.hooks.onRoomMove?.(roomDrag.room);
        }
        roomDrag = null;
        drag = null;
        orbit = null;
        setTimeout(() => { swallowClick = false; }, 0);
        return;
      }
      // 松手不重拟合：一松手视锥突变 = 画面"啪"地跳一下，手感上就是不流畅。
      // 构图偏了用右键拖 / 滚轮找回来，比自动摆正更可预期
      if (drag && moved) {
        this.hooks.onDrop?.(drag.dev, drag.dev.targetPos);
      }
      // 转视角收工不再补取景（原因同上）：转了就是转了，画面大小保持不变，
      // 手感和"抓着一个模型转"一致。构图要重心/要缩放，右键拖和滚轮都能自己调
      drag = null;
      orbit = null;
      setTimeout(() => { swallowClick = false; }, 0);
    });

    el.addEventListener('pointercancel', () => {
      drag = null;
      orbit = null;
      roomDrag = null;
      furnDrag = null;
      pendSel = null;
      el.style.cursor = this.layoutMode ? 'move' : '';
      this._endInteract();
    });

    el.addEventListener('click', (ev) => {
      if (swallowClick) return;
      if (this.layoutMode) {
        // 平面里点设备一样弹详情卡；点空地才是选房间
        const dev = this._pick(ev);
        if (dev) {
          this.hooks.onPick?.(dev);
          return;
        }
        const r = this._pickRoom(ev.clientX, ev.clientY);
        this.selectRoom(r?.room || null);
        // 点空白：关掉详情卡；若手上还有待放的设备，就落在这
        this.hooks.onBlank?.(ev);
        return;
      }
      const dev = this._pick(ev);
      if (dev) this.hooks.onPick?.(dev);
      else this.hooks.onBlank?.(ev);
    });
  }

  _pick(ev) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.mouse.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.ray.setFromCamera(this.mouse, this.camera);
    const hit = this.ray.intersectObjects(this.devices.map((d) => d.hit), false)[0];
    return hit ? hit.object.userData.device : null;
  }

  // 把屏幕坐标投到某个设备所在房间的那个面上，返回世界坐标
  _projectDevice(dev, pointer2) {
    const room = dev.room || this.rooms[0];
    if (!room) return null;
    const shell = this.roomShells.get(room.id);
    if (!shell) return null;
    const plane = shell.planes[dev.surface] || shell.planes.wall;
    this.ray.setFromCamera(pointer2 || this.pointer, this.camera);
    const hit = new THREE.Vector3();

    // 平面视图：设备在当前高度所在的水平面里挪，位置不做边界夹取，
    // 拖到哪间房就归哪间房，房间外也算数（坐标记成该房间的局部值）
    if (this.layoutMode) {
      const y0 = THREE.MathUtils.clamp(dev.targetPos.y, 0, room.h);
      if (!this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y0), hit)) {
        return null;
      }
      const target = this._roomAtWorld(hit.x, hit.z) || dev.room || room;
      if (target !== dev.room) dev.room = target;
      let y = y0;
      if (dev.surface === 'ceiling') y = target.h - 0.06;
      else if (dev.surface === 'floor') y = 0;
      else if (dev.surface === 'wall' || dev.surface === 'left' || dev.surface === 'right') {
        y = THREE.MathUtils.clamp(y0, 0.4, Math.max(0.5, target.h - 0.12));
      }
      return new THREE.Vector3(hit.x, y, hit.z);
    }

    if (!this.ray.ray.intersectPlane(plane, hit)) return null;

    const lx = THREE.MathUtils.clamp(hit.x - room.x, -room.w / 2 + 0.18, room.w / 2 - 0.18);
    const lz = THREE.MathUtils.clamp(hit.z - room.z, -room.d / 2 + 0.18, room.d / 2 - 0.18);
    let ly = THREE.MathUtils.clamp(hit.y, 0.06, room.h - 0.04);

    if (dev.surface === 'ceiling') ly = room.h - 0.06;
    if (dev.surface === 'floor') ly = 0;
    if (dev.surface === 'wall') ly = THREE.MathUtils.clamp(hit.y, 0.4, room.h - 0.12);

    return new THREE.Vector3(room.x + lx, ly, room.z + lz);
  }

  // 世界坐标落在哪间房里；不在任何房间内返回 null
  _roomAtWorld(x, z) {
    let best = null;
    let bestD = Infinity;
    this.rooms.forEach((room) => {
      if (Math.abs(x - room.x) > room.w / 2 || Math.abs(z - room.z) > room.d / 2) return;
      const d = Math.hypot(x - room.x, z - room.z);
      if (d < bestD) {
        bestD = d;
        best = room;
      }
    });
    return best;
  }

  // 从设备库拖进来的落点：返回 {room, surface, x, y, z}（房间局部坐标）
  resolveDrop(clientX, clientY, domain) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const p2 = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    this.ray.setFromCamera(p2, this.camera);

    let best = null;
    let bestDist = Infinity;
    this.rooms.forEach((room) => {
      const shell = this.roomShells.get(room.id);
      if (!shell) return;
      const hit = new THREE.Vector3();
      if (!this.ray.ray.intersectPlane(shell.planes.floor, hit)) return;
      const half = 0.0;
      if (
        hit.x < room.x - room.w / 2 - half || hit.x > room.x + room.w / 2 + half ||
        hit.z < room.z - room.d / 2 - half || hit.z > room.z + room.d / 2 + half
      ) return;
      const dist = this.ray.ray.origin.distanceTo(hit);
      if (dist < bestDist) {
        bestDist = dist;
        best = { room, hit };
      }
    });
    if (!best) return null;

    const { room, hit } = best;
    const lx = THREE.MathUtils.clamp(hit.x - room.x, -room.w / 2 + 0.2, room.w / 2 - 0.2);
    const lz = THREE.MathUtils.clamp(hit.z - room.z, -room.d / 2 + 0.2, room.d / 2 - 0.2);

    let surface = SURFACE_OF_DOMAIN[domain] || 'floor';
    // 灯默认吸顶；但拖到墙边就按壁灯挂墙，靠哪面墙挂哪面
    if (domain === 'light') {
      const edge = 0.6;
      if (lz < -room.d / 2 + edge) surface = 'wall';
      else if (lx < -room.w / 2 + edge) surface = 'left';
      else if (lx > room.w / 2 - edge) surface = 'right';
      else if (lz > room.d / 2 - edge) surface = 'wall';
    }

    let y = 0;
    let x = lx;
    let z = lz;
    if (surface === 'ceiling') y = room.h - 0.06;
    else if (surface === 'wall') {
      y = room.h * 0.62;
      z = -room.d / 2 + 0.03;
    } else if (surface === 'left') {
      y = room.h * 0.62;
      x = -room.w / 2 + 0.03;
    } else if (surface === 'right') {
      y = room.h * 0.62;
      x = room.w / 2 - 0.03;
    }
    return { room, surface, x, y, z };
  }

  setAssignMode(on) {
    this.assignMode = on;
    this.devices.forEach((d) => d.label.classList.toggle('sel', on && d === this.selected));
  }

  select(dev) {
    this.selected = dev;
    this.devices.forEach((d) => d.label.classList.toggle('sel', d === dev));
    this._updateLabels();
    this._kick();
    this.hooks.onSelect?.(dev);
  }

  /* ---- 视图维度：3D 看状态 / 平面做布局 ---- */
  setViewMode(mode) {
    const plan = mode === 'plan';
    this.viewMode = plan ? 'plan' : '3d';
    // 布局能力只给平面视图；整宅总览是只读图纸，拖不动
    this.layoutMode = plan && !this.allFloors;
    // 切视图等于换一张图纸，上一张拖到哪儿不要带过来
    this.panOff.x = 0;
    this.panOff.y = 0;
    this.zoom = 1;
    // 取景中心直接到位，别从上一张图纸那里滑过来
    this._camAt = null;
    if (plan) {
      this.pivot = null;
      this._paintPivot();
      this.viewYaw = this.targetYaw = 0;
      this.viewPitch = this.targetPitch = 1.45; // 几乎正俯视：读起来是平面图，又不会让 lookAt 退化
      this.selected = null;
      this.hover = null;
      this.devices.forEach((d) => d.label.classList.remove('sel', 'on'));
    } else {
      this.viewYaw = this.targetYaw = Math.PI / 4;
      this.viewPitch = this.targetPitch = 1.10;
      this.selectRoom(null);
    }
    this.renderer.domElement.style.cursor = plan ? 'move' : '';
    this._applyViewVisuals();
    this._fitCamera();
    this._paintRooms();
  }

  // 平面视图里设备只剩一个小标记、墙裙收起：读图干净，点位仍然准
  // 整宅 3D 不投影：二十几间房的阴影要再画一遍整个场景，
  // 而正交远景下层层叠叠的影子根本分辨不出，纯亏帧率
  _noShadow() {
    return !!(this.allFloors && this.viewMode !== 'plan');
  }

  _applyViewVisuals() {
    const plan = this.viewMode === 'plan';
    // 整宅：四十来台设备的光锥、外圈光晕、墙面洗光互相叠着画，是这块画面里
    // 最贵的一堆半透明面。远景里它们只是几十团糊在一起的雾，收掉只留光点反而更清楚
    const lean = this.allFloors && !plan;
    // 整宅远景用 2 盏真点光就够：点光在标准材质里是逐像素循环，8 盏叠在一起
    // 每帧要为整屏像素算 8 遍衰减。收掉两盏，灯罩光晕（halo）还在，观感几乎不变，
    // 片元着色器却少掉一大截。visible=false 会让 three 直接从光照列表里摘掉，
    // 切换时只重编译一次
    this._pointPool.forEach((pl, i) => {
      if (i >= 2) pl.visible = !lean;
    });
    this.devices.forEach((dev) => {
      // 高度压到 0：吸顶灯之类原本浮在 2.4m 的标记，俯视时才不会投到房间外面去
      dev.group.scale.set(plan ? 0.55 : 1, plan ? 0.02 : 1, plan ? 0.55 : 1);
      dev.group.position.y = plan ? 0.02 : dev.targetPos.y;
      if (dev.cone) dev.cone.visible = !plan && !lean;
      if (dev.outer) dev.outer.visible = !plan && !lean;
      if (dev.wallGlow) dev.wallGlow.visible = !plan && !lean;
      if (dev.hit) {
        // 命中盒必须跟着一起贴地，否则平面图里点不到设备
        dev.hit.position.set(
          dev.targetPos.x,
          plan ? 0.02 : dev.targetPos.y,
          dev.targetPos.z
        );
        // 命中盒不跟着视觉缩小，平面里还放大一点：设备标记只有 0.55 倍，点中率优先
        dev.hit.scale.setScalar(plan ? 1.4 : 1);
      }
      if (dev.pool) {
        dev.pool.position.y = plan ? 0 : dev.poolY;
        // 图纸上不要"地上的光斑"：那是 3D 的照明假象，会糊到墙外面去
        dev.pool.visible = !plan;
      }
      if (dev.halo) {
        dev.halo.visible = !plan;
        // 整宅收了光锥之后，画面会变得很"硬"：把灯口罩这团光晕放大，
        // 当作每盏灯的泛光替身，暗场里才有参考图那种灯自己会发亮的感觉
        const hs = lean ? 2.4 : 1.45;
        if (dev.halo.userData.k !== hs) {
          dev.halo.userData.k = hs;
          dev.halo.scale.setScalar(hs);
        }
      }
      // 气流和地面光斑挂在场景根上（要覆盖整间房），平面图里要自己收掉
      if (dev.air && dev.airWorld) dev.air.visible = !plan && dev.level > 0.02;
      if (dev.airPad && dev.airPadWorld) dev.airPad.visible = !plan;
      // 图纸上字要短：切平面换短名，回 3D 用全名
      const txt = plan ? dev.short || dev.name : dev.name;
      if (dev.label.textContent !== txt) dev.label.textContent = txt;
    });
    // 整宅叠了五层玻璃：每个像素会被 5 层半透明墙反复混合，靠近看时这是纯填充率的账，
    // 也是以前"越放大越卡"的根源。底下几层的玻璃墙收掉，只留棱线和地板——
    // 观感上它们本来就只是被上层压暗的"幽灵层"，收掉反而更干净，边缘还在，层次没丢
    let glassCutY = Infinity;
    if (lean) {
      const ys = [];
      this.roomShells.forEach((s) => {
        const y = Math.round(s.group.position.y * 20) / 20;
        if (!ys.includes(y)) ys.push(y);
      });
      ys.sort((a, b) => a - b);
      if (ys.length > 2) glassCutY = ys[ys.length - 2];
    }
    this.roomShells.forEach((shell) => {
      // 墙不再整块藏起来：平面图把墙体压成 3 cm 高的"墙线"，
      // 图纸上房间之间就有了该有的分界，不再是几块漂着的木地板
      const flatY = plan ? 0.012 : 1;
      const ghost = shell.group.position.y < glassCutY - 0.01;
      (shell.walls || []).forEach((m) => {
        m.visible = !ghost;
        m.scale.y = flatY;
        m.castShadow = !plan;
      });
      (shell.paras || []).forEach((m) => {
        m.visible = true;
        m.scale.y = flatY;
        m.castShadow = !plan;
      });
      (shell.skirts || []).forEach((m) => (m.visible = !plan));
      // 天花板轮廓会把图纸搅乱，平面视图只留地面那一圈
      (shell.tops || []).forEach((l) => (l.visible = !plan));
      // 霓虹皮肤的轮廓线在图纸上要更实一点，否则深底上房间分不清边界
      if (shell.edge) shell.edge.material.opacity = plan ? 0.85 : lean ? 0.72 : 0.5;
    });
    if (this._planFill) this._planFill.visible = plan;
    // 场地网格是 3D 的地平线，图纸上不该出现（外壳走缓存后要自己控制显隐）
    if (this._site) this._site.visible = !plan;
    // 整宅一次要画二十几个房间、几百件东西：阴影那一遍等于把整个场景再画一次，
    // 二十几层的投影叠加在正交俯视角下本来就分辨不出来，直接关掉换帧率
    const heavy = this.allFloors && !plan;
    if (this.renderer && !this._interacting) {
      this.renderer.shadowMap.enabled = !heavy;
      this._shadowPending = heavy;
    }    // 进出整宅时缓冲档位也跟着换一次（_resize 会重算像素比）
    if (this._heavyView !== heavy) {
      this._heavyView = heavy;
      if (this.renderer) this._resize(true);
    }
    // 平面图是"图纸"：关掉投影，否则家具拖影会把地面弄得脏兮兮
    this._applySky();
    // 改完位置立刻刷新矩阵，否则紧随其后的点击会用旧坐标做射线检测
    this.scene?.updateMatrixWorld(true);
  }

  // 面板占掉的左侧像素：平面图取景要避开
  setInsetLeft(px) {
    this.insetLeft = Math.max(0, Number(px) || 0);
    if (this.viewMode === 'plan') this._fitCamera();
  }

  /* ---- 布局模式：拖房间、选房间 ---- */
  setLayoutMode(on) {
    this.layoutMode = !!on;
    this.renderer.domElement.style.cursor = on ? 'move' : '';
    if (this.layoutMode) {
      this.selected = null;
      this.devices.forEach((d) => d.label.classList.remove('sel'));
    } else {
      this.selectRoom(null);
    }
    this._paintRooms();
  }

  selectRoom(room) {
    this.selRoom = room || null;
    this._selRoomId = room?.id || null;
    if (!room) this._overlapRoom = null;
    this._paintRooms();
    if (room) this.hooks.onRoomSelect?.(room);
  }

  _paintRooms() {
    this.roomShells.forEach((shell, id) => {
      // 整宅总览不能拖，但点中了也要认出来：选中态和平面图里一样会亮起
      const on = (this.layoutMode || this.allFloors) && this.selRoom && this.selRoom.id === id;
      const bad = this._overlapRoom && this._overlapRoom.id === id && this._overlaps(this._overlapRoom) > 0.02;
      // 地板有木纹/瓷砖贴图，color 只做整体染色：常态纯白=原贴图色，选中/重叠各偏一点暖
      const neon = this.skin === 'neon';
      const restFloor = neon
        ? (this.viewMode === 'plan' ? NEON_SCENE.floorPlan : NEON_SCENE.floor)
        : 0xffffff;
      shell.floor?.material.color.set(
        bad ? (neon ? 0x7a3b46 : 0xffd9cf) : on ? (neon ? 0x7b8b9f : 0xfff3df) : restFloor
      );
      (shell.paras || []).forEach((m) => {
        const c = bad ? 0xe8a68e : on ? 0xd9c9a8 : neon ? NEON_SCENE.wallOut : WALL_OUT_HEX;
        const list = Array.isArray(m.material) ? m.material : [m.material];
        list.forEach((mm) => {
          // 墙的颜色已经烘进顶点色，材质色只当整体染色用，常态必须是纯白，否则会二次压暗
          if (mm.vertexColors) mm.color.set(bad ? 0xffd9cf : on ? 0xfff3df : 0xffffff);
          else mm.color.set(c);
        });
      });
      shell.label?.classList.toggle('sel', !!on);
      if (shell.dim) shell.dim.classList.toggle('on', !!on);
    });
    // 房名角标的明暗跟着选中状态走，静态场景下也得立刻刷一次
    this._updateLabels();
  }

  // 射线打到哪个房间的地板（房间局部矩形内），返回最近的房间
  // 3D 里分「在房子上」和「在房子外的地板」：前者拖动转视角，后者拖动平移。
  // 用地面投影 + 户型外扩一圈来判定，比按房间平面更好用：
  // 鼠标落在墙顶、家具、茶几上也算在房子上，不会一拖就跑去平移
  _overHouse(clientX, clientY) {
    if (!this.rooms.length) return false;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.ray.setFromCamera(this.mouse, this.camera);
    const hit = this._overHit || (this._overHit = new THREE.Vector3());
    if (!this.ray.ray.intersectPlane(this._groundPlane, hit)) return false;
    return this.rooms.some(
      (r) =>
        Math.abs(hit.x - r.x) <= r.w / 2 + 0.45 &&
        Math.abs(hit.z - r.z) <= r.d / 2 + 0.45
    );
  }

  _pickRoom(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.ray.setFromCamera(this.mouse, this.camera);
    let best = null;
    let bestDist = Infinity;
    this.rooms.forEach((room) => {
      const shell = this.roomShells.get(room.id);
      if (!shell) return;
      const hit = new THREE.Vector3();
      if (!this.ray.ray.intersectPlane(shell.planes.floor, hit)) return;
      if (
        hit.x < room.x - room.w / 2 || hit.x > room.x + room.w / 2 ||
        hit.z < room.z - room.d / 2 || hit.z > room.z + room.d / 2
      ) return;
      const dist = this.ray.ray.origin.distanceTo(hit);
      if (dist < bestDist) {
        bestDist = dist;
        best = { room, hit };
      }
    });
    return best;
  }

  // 平面视图里打一件家具（返回最近的家具组）
  _pickFurn(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.ray.setFromCamera(this.mouse, this.camera);
    const meshes = [];
    this.roomShells.forEach((shell) => {
      shell.furn?.children.forEach((piece) =>
        piece.traverse((o) => {
          if (o.isMesh) meshes.push(o);
        })
      );
    });
    const hit = this.ray.intersectObjects(meshes, false)[0];
    return hit ? hit.object.userData.piece || null : null;
  }

  // 打墙：只认墙体和墙裙，打到了就把旋转轴心放到那面墙的交点上
  _pickWall(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.ray.setFromCamera(this.mouse, this.camera);
    const meshes = [];
    this.roomShells.forEach((shell) => {
      (shell.walls || []).forEach((m) => meshes.push(m));
      (shell.paras || []).forEach((m) => meshes.push(m));
    });
    const hit = this.ray.intersectObjects(meshes, false)[0];
    return hit ? { x: hit.point.x, z: hit.point.z } : null;
  }

  // 3D 里点中什么就以什么为轴心：家具 > 墙体 > 房间地板。
  // 点空地（房子外）返回 null，表示回到绕房子中心转
  _pickFocus(clientX, clientY) {
    const piece = this._pickFurn(clientX, clientY);
    if (piece) {
      const p = this._pv || (this._pv = new THREE.Vector3());
      piece.getWorldPosition(p);
      return { kind: 'furn', x: p.x, z: p.z };
    }
    const wall = this._pickWall(clientX, clientY);
    if (wall) return { kind: 'wall', x: wall.x, z: wall.z };
    // 光打在房间地板/空地上不算"选中了东西"：那是回全景、继续看整层
    return null;
  }

  // 换轴心：踩在同一个对象上就不重复重拟合（点一下开关灯，镜头不该动）
  _setPivot(focus) {
    const cur = this.pivot;
    const sameSpot =
      cur && focus && Math.abs(cur.x - focus.x) < 0.05 && Math.abs(cur.z - focus.z) < 0.05;
    if (sameSpot) return;
    if (!cur && !focus) {
      // 本来就没聚焦任何东西时点空地，仍然是"回全景"：这时候手上可能是平移过、
      // 转歪过的画面，什么都不做会让人以为点了没反应
      const atBase =
        Math.abs(this.panOff.x) < 0.5 &&
        Math.abs(this.panOff.y) < 0.5 &&
        Math.abs(this.targetYaw - Math.PI / 4) < 0.002 &&
        Math.abs(this.targetPitch - 1.1) < 0.002;
      if (atBase) return;
    }
    this.pivot = focus ? { x: focus.x, z: focus.z, kind: focus.kind } : null;
    this._paintPivot();
    if (!this.pivot) {
      // 点空地 = 回全景：轴心、平移、朝向一起收拾干净，
      // 否则只是"松了轴心"，镜头还歪在刚才那个斜角上，用户会以为没反应
      this.panOff.x = 0;
      this.panOff.y = 0;
      this._yawVel = 0;
      this._pitchVel = 0;
      this.viewYaw = this.targetYaw = Math.PI / 4;
      this.viewPitch = this.targetPitch = 1.1;
      this._cornerKey = null;
      this._camAt = null;
    }
    // 取景要按新中心重算：点家具是"推近看"、点空地是"退回来"，都用 zoom 过渡一次，
    // 免得画面硬切。zoom 只影响最终摆位，不影响拟合结果
    const oldH = this._fitVals ? this._fitVals.viewH : 0;
    this.zoom = 1;
    this._fitCamera();
    const newH = this._fitVals ? this._fitVals.viewH : 0;
    if (oldH > 0 && newH > 0 && Math.abs(oldH / newH - 1) > 0.015) {
      this.zoom = oldH / newH;
      this._zoomTo = 1;
      this._placeCamera(this._fitVals);
    }
    this._pushPerf(0, true);
    this._kick();
  }

  // 轴心标记：脚下一圈淡青色光环，看得见"现在绕谁转"
  _paintPivot() {
    if (!this.scene) return;
    if (!this._pivotRing) {
      // 小环只做"当前绕哪儿转"的定位，不是装饰：直径不到 70cm，
      // 大面积发光环在近景里会把画面压掉一半，看着像加载遮罩
      const g = new THREE.RingGeometry(0.30, 0.36, 48);
      g.rotateX(-Math.PI / 2);
      const m = new THREE.MeshBasicMaterial({
        color: 0x7fe3ff,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        depthTest: false, // 被家具压住就等于没画，宁可让它淡淡地浮在表面
        side: THREE.DoubleSide,
      });
      this._pivotRing = new THREE.Mesh(g, m);
      this._pivotRing.renderOrder = 10;
      this.scene.add(this._pivotRing);
    }
    const ring = this._pivotRing;
    ring.visible = !!this.pivot && this.viewMode !== 'plan';
    if (this.pivot) ring.position.set(this.pivot.x, 0.04, this.pivot.z);
  }

  // 拖家具：整件都要留在房间里（按它自己的占地算，不是只看原点），
  // 存相对房间中心的坐标
  _moveFurn(piece, x, z) {
    const room = this.roomById(piece.userData.roomId);
    if (!room) return null;
    const u = piece.userData;
    const bx0 = Number.isFinite(u.bx0) ? u.bx0 : -0.12;
    const bx1 = Number.isFinite(u.bx1) ? u.bx1 : 0.12;
    const bz0 = Number.isFinite(u.bz0) ? u.bz0 : -0.12;
    const bz1 = Number.isFinite(u.bz1) ? u.bz1 : 0.12;
    const gap = 0.06;
    const lx = THREE.MathUtils.clamp(
      x,
      -room.w / 2 + gap - bx0,
      room.w / 2 - gap - bx1
    );
    const lz = THREE.MathUtils.clamp(
      z,
      -room.d / 2 + gap - bz0,
      room.d / 2 - gap - bz1
    );
    piece.position.set(lx, 0, lz);
    // 家具换了位置：转视角用的合批替身过期了。等手松开再重烘一份，
    // 不能在拖动过程中烘（几十毫秒的合成正好撞在手上的这一帧）
    if (!this._mBatchStale) {
      this._mBatchStale = true;
      clearTimeout(this._mBatchTimer);
      this._mBatchTimer = setTimeout(() => {
        this._mBatchTimer = null;
        if (this._interacting || this._gliding) {
          this._mBatchStale = true;
          return;
        }
        this._mBatchStale = false;
        this._buildMotionBatches();
        this._kick();
      }, 900);
    }
    return { room, x: lx, z: lz };
  }

  // 拖动房间：整体平移，房间里的设备跟着走
  _moveRoom(room, x, z) {
    const spot = this._snapRoom(room, x, z);
    room.x = spot.x;
    room.z = spot.z;
    this._roomVer = (this._roomVer || 0) + 1; // 户型包围盒变了，_bounds 缓存作废
    const shell = this.roomShells.get(room.id);
    if (shell) {
      shell.group.position.set(room.x, 0, room.z);
      this._syncRoomPlanes(room, shell);
    }
    const plan = this.viewMode === 'plan';
    this.devices.forEach((dev) => {
      if (dev.room !== room || !dev.data) return;
      dev.targetPos.set(room.x + dev.data.x, dev.data.y, room.z + dev.data.z);
      dev.group.position.copy(dev.targetPos);
      if (plan) dev.group.position.y = 0.02;
      dev.hit.position.copy(dev.targetPos);
      if (plan) dev.hit.position.y = 0.02;
    });
    this._overlapRoom = room;
    this._paintRooms();
  }

  // 网格 0.1 m + 与相邻房间贴边（差 0.23 m 以内自动靠齐）。
  // 原来候选里还有"对齐到邻居中心"，手一靠近就对穿到人家屋里，看着像"拖不动/乱跳"，去掉了
  _snapRoom(room, x, z) {
    const grid = (v) => Math.round(v / 0.1) * 0.1;
    const snapAxis = (v, half, other, otherHalf) => {
      const cands = [grid(v), other - otherHalf - half, other + otherHalf + half];
      let best = cands[0];
      let bestD = 0.23;
      cands.forEach((c) => {
        const d = Math.abs(c - v);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      });
      return Math.round(best * 100) / 100;
    };
    let nx = grid(x);
    let nz = grid(z);
    this.rooms.forEach((o) => {
      if (o === room) return;
      // 只在另一个方向确实挨着的时候才吸附，免得八竿子打不着的房间也把位置拉过去
      const nearZ = Math.abs(nz - o.z) < (o.d + room.d) / 2 + 1.2;
      const nearX = Math.abs(nx - o.x) < (o.w + room.w) / 2 + 1.2;
      if (nearZ) nx = snapAxis(nx, room.w / 2, o.x, o.w / 2);
      if (nearX) nz = snapAxis(nz, room.d / 2, o.z, o.d / 2);
    });
    return { x: nx, z: nz };
  }

  // 与其它房间重叠的程度（0 = 不重叠）
  _overlaps(room) {
    let worst = 0;
    this.rooms.forEach((o) => {
      if (o === room) return;
      const ox = (room.w + o.w) / 2 - Math.abs(room.x - o.x);
      const oz = (room.d + o.d) / 2 - Math.abs(room.z - o.z);
      if (ox > 0.02 && oz > 0.02) worst = Math.max(worst, Math.min(ox, oz));
    });
    return worst;
  }

  _syncRoomPlanes(room, shell) {
    const { w, d, h } = room;
    shell.planes.ceiling.constant = h;
    shell.planes.wall.constant = d / 2 - room.z;
    shell.planes.left.constant = w / 2 - room.x;
    shell.planes.right.constant = room.x + w / 2;
  }

  refit() {
    this._fitCamera();
  }

  // 给新房间找一个不压住现有房间的位置（放在整层右侧）
  freeSpot(w, d) {
    const b = this._bounds();
    if (!this.rooms.length) return { x: 0, z: 0 };
    return { x: b.x1 + w / 2 + 0.3, z: (b.z0 + b.z1) / 2 };
  }

  /* ---- 标签 ---- */
  _updateLabels() {
    // 平面图里房名要能接住拖拽（搬整间房），所以它得单独拿到指针事件；
    // 整宅总览是只读图纸，房名照旧穿透
    if (this.labelHost) {
      this.labelHost.classList.toggle('plan', this.viewMode === 'plan' && !this.allFloors);
    }
    // 拖动时标签整层淡出（看不见），这时候再去投影、写几十个 transform 只是白白占着
    // 主线程，正好和转视角抢帧。松手时 _endInteract 会补一次完整定位
    if (this._interacting) return;
    const placed = [];

    this.roomShells.forEach((shell, id) => {
      const room = this.roomById(id);
      if (!room || !shell.label) return;
      // 平面图把房名放房间正中；3D 里也落在房间中心（略朝镜头偏一点），
      // 不再贴着墙角跑，读起来像房间自己的一枚水印角标
      if (this.layoutMode) this._tmp.set(room.x, (room.y0 || 0) + 0.02, room.z - Math.min(0.5, room.d * 0.12)).project(this.camera);
      else this._tmp.set(room.x, (room.y0 || 0) + 0.02, room.z + room.d * 0.26).project(this.camera);
      const x = (this._tmp.x * 0.5 + 0.5) * this.width;
      const y = (-this._tmp.y * 0.5 + 0.5) * this.height;
      shell.label.style.transform = `translate(-50%,-50%) translate3d(${x}px,${y}px,0)`;
      // 整宅图上二十几间房挤在一起，房名会糊成一片：只留点中的那间，
      // 其余靠楼层标题认位置
      const selRoomName = shell.label.classList.contains('sel');
      const showRoomName = !this.allFloors || selRoomName;
      shell.label.style.opacity = !showRoomName
        ? '0'
        : x > -80 && x < this.width + 80
          ? selRoomName ? '1' : this.viewMode === 'plan' ? '0.9' : '0.82'
          : '0';
      // 平面图里设备名很多，房名先占住位置，不让设备签压上来
      if (this.viewMode === 'plan' && showRoomName) placed.push({ x, y });

      if (shell.dim) {
        // 平面图里尺寸标注放进房间内侧，否则会压到下一排房间上
        const dimZ = this.layoutMode
          ? room.z + Math.min(0.6, room.d * 0.16)
          : room.z + room.d / 2 + 0.78;
        this._tmp.set(room.x, (room.y0 || 0) + 0.02, dimZ).project(this.camera);
        const dx = (this._tmp.x * 0.5 + 0.5) * this.width;
        const dy = (-this._tmp.y * 0.5 + 0.5) * this.height;
        shell.dim.style.transform = `translate(-50%,-50%) translate3d(${dx}px,${dy}px,0)`;
      }
    });

    // 楼层标题：3D 整宅里它挂在自己那层的高度上，平面摊平时贴地
    this.floorTags.forEach((t) => {
      this._tmp.set(t.x, t.y || 0.02, t.z).project(this.camera);
      const tx = (this._tmp.x * 0.5 + 0.5) * this.width;
      const ty = (-this._tmp.y * 0.5 + 0.5) * this.height;
      t.el.style.transform = `translate(-50%,-50%) translate3d(${tx}px,${ty}px,0)`;
      t.el.style.opacity = tx > -120 && tx < this.width + 120 ? '1' : '0';
    });

    // 3D 默认不挂常驻设备名（十几枚气泡糊在模型上就是"不好看"的来源）：
    // 只有鼠标移上去或点中才浮一个气泡，想全看再按右上「名字」。
    // 平面图是布局图纸，反过来：每个设备都要能读出名字，否则只是一堆点
    const plan = this.viewMode === 'plan';
    const order = { light: 0, climate: 1, cover: 2, fan: 3, media_player: 4 };
    // 一间房里挤了五六台以上时，标签别继续跟着设备原位叠成一团
    // （天花板上十几枚气泡谁也读不出）：从房间中心摊成网格，像一张设备清单
    const spreadPos = new Map();
    if (plan || this.showNames) {
      const perRoom = new Map();
      this.devices.forEach((dev) => {
        const rid = (dev.room && dev.room.id) || '-';
        if (!perRoom.has(rid)) perRoom.set(rid, []);
        perRoom.get(rid).push(dev);
      });
      perRoom.forEach((group) => {
        if (group.length < 5) return;
        const room = group[0].room || {};
        const w = room.w || 3;
        const d = room.d || 3;
        const cols = Math.max(1, Math.ceil(Math.sqrt(group.length)));
        const rows = Math.max(1, Math.ceil(group.length / cols));
        group.forEach((dev, index) => {
          const col = index % cols;
          const row = Math.floor(index / cols);
          const nx = cols === 1 ? 0.5 : col / (cols - 1);
          const nz = rows === 1 ? 0.5 : row / (rows - 1);
          spreadPos.set(dev, {
            x: (room.x || 0) + (nx - 0.5) * w * (plan ? 0.86 : 0.54),
            y: plan ? 0.08 : Math.min(1.15, (room.h || 2.8) * 0.42),
            z: (room.z || 0) + (nz - 0.5) * d * (plan ? 0.86 : 0.5),
          });
        });
      });
    }
    const cand = [];
    this.devices.forEach((dev) => {
      // 平面里设备都被压到地面上，名字也得跟着贴地，否则会飘到房间外
      const py = plan
        ? 0.08
        : dev.targetPos.y + (dev.surface === 'ceiling' ? -0.4 : 0.34);
      const spot = spreadPos.get(dev);
      if (spot) this._tmp.set(spot.x, spot.y, spot.z).project(this.camera);
      else this._tmp.set(dev.targetPos.x, py, dev.targetPos.z).project(this.camera);
      cand.push({
        dev,
        x: (this._tmp.x * 0.5 + 0.5) * this.width,
        y: (-this._tmp.y * 0.5 + 0.5) * this.height,
        rank: order[dev.domain] ?? 9,
      });
    });

    // 整宅总览是看结构，几十台设备名一起贴上来只会糊成一片，这里只留房间名
    const budget =
      plan && this.allFloors ? 0 : plan ? 120 : this.assignMode ? 99 : this.showNames ? 12 : 0;
    const list = cand.filter((c) => c.dev === this.selected || c.dev === this.hover);
    const rest = cand
      .filter((c) => c.dev !== this.selected && c.dev !== this.hover && (plan || c.rank < 9))
      .sort((a, b) => a.rank - b.rank);
    for (const c of rest) {
      if (list.length >= budget) break;
      list.push(c);
    }
    const visible = new Set(list.map((c) => c.dev));

    // 平面标签更窄，避让间距要跟着缩小，不然会被推得太远
    const gapX = plan ? 88 : 96;
    const gapY = plan ? 15 : 32;
    const stepY = plan ? 15 : 30;

    const free = (px, py) =>
      !placed.some((p) => Math.abs(p.x - px) < gapX && Math.abs(p.y - py) < gapY);

    cand.forEach(({ dev, x: xv, y: y0 }) => {
      // 悬停/选中的那台升级成"气泡"：底色更实、带投影，一眼前后关系分明
      const hot = dev === this.hover || dev === this.selected;
      dev.label.classList.toggle('plan', plan);
      dev.label.classList.toggle('hov', hot && !plan);
      if (!visible.has(dev)) {
        dev.label.style.opacity = '0';
        return;
      }
      // 先试原位，被占就上下左右一圈圈找空位：只往下推会在墙角堆成一列
      let x = Math.min(Math.max(xv, 34), Math.max(this.width - 34, 34));
      let y = Math.min(Math.max(y0, 18), Math.max(this.height - 18, 18));
      if (!free(x, y)) {
        // 挪位只在小范围内找：挪太远会跑到别的房间甚至画布外，宁可稍挤一点
        const tries = plan ? 4 : 12;
        const reach = plan ? 62 : 150;
        let found = false;
        for (let i = 1; i <= tries && !found; i += 1) {
          const spots = [
            [x, y0 + i * stepY],
            [x, y0 - i * stepY],
            [x + i * gapX, y0],
            [x - i * gapX, y0],
            // 斜向补几个：房间角落塞满一排设备时，纯上下左右会先撞墙
            [x + i * gapX * 0.82, y0 + i * stepY * 1.8],
            [x - i * gapX * 0.82, y0 - i * stepY * 1.8],
            [x + i * gapX * 0.82, y0 - i * stepY * 1.8],
            [x - i * gapX * 0.82, y0 + i * stepY * 1.8],
          ];
          for (const s of spots) {
            if (Math.hypot(s[0] - xv, s[1] - y0) > reach) continue;
            if (free(s[0], s[1])) {
              x = s[0];
              y = s[1];
              found = true;
              break;
            }
          }
        }
        // 实在排不开就不画：叠成一团字比少显示几个更难认，悬停/选中的除外
        if (!found && !hot) {
          dev.label.style.opacity = '0';
          return;
        }
        if (!found) y = y0;
      }
      placed.push({ x, y });
      dev.label.style.transform = `translate(-50%,-50%) translate3d(${x}px,${y}px,0)`;
      dev.label.style.opacity = x > -60 && x < this.width + 60 ? '1' : '0';
      dev.label.classList.toggle('on', dev.on && dev.domain !== 'sensor');
    });
  }

  /* ---- 渲染循环 ---- */
  _loop() {
    if (this._running) return;
    this._running = true;
    const clock = new THREE.Clock();
    const tick = () => {
      // dispose 之后可能还有一帧在队列里，这里兜住，别对着已释放的 renderer 画
      if (!this.renderer) return;
      this._aliveAt = performance.now();
      // 切到别的页签/页签隐藏时直接停掉 rAF，不要后台空转烧 CPU
      if (!this._visible) {
        this._running = false;
        this._raf = 0;
        return;
      }
      this._raf = requestAnimationFrame(tick);

      try {
      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;
      const now = performance.now();
      // 帧间隔直方图：p50 说明"平时多顺"，p90/最长说明"偶尔卡多久"。
      // 环形缓冲 180 个，滚动保留最近三秒左右的满帧样本（见 _frameStats）
      if (now - (this._ftAt || 0) < 400) {
        const ft = this._ft || (this._ft = []);
        ft.push(now - (this._ftAt || now));
        if (ft.length > 180) ft.shift();
      }
      this._ftAt = now;
      // 换了旋转轴心之后取景中心滑过去：一次性跳会让画面"蹦"一下
      const fv = this._fitVals;
      if (fv) {
        const at = this._camAt || (this._camAt = { x: fv.cx, z: fv.cz });
        const gx = fv.cx - at.x;
        const gz = fv.cz - at.z;
        if (Math.abs(gx) > 2e-3 || Math.abs(gz) > 2e-3) {
          const k = Math.min(1, dt * (this._interacting ? 16 : 9));
          this.camMoving = true;
          at.x += gx * k;
          at.z += gz * k;
        } else if (gx || gz) {
          at.x = fv.cx;
          at.z = fv.cz;
          this.camMoving = true;
        } else {
          this.camMoving = false;
        }
      }
      // 有没有东西在动：相机、设备亮度过渡、风感粒子、点击涟漪
      const animating =
        Math.abs(this.targetYaw - this.viewYaw) > 1e-4 ||
        Math.abs(this.targetPitch - this.viewPitch) > 1e-4 ||
        this.camMoving ||
        !!this._zoomTo ||
        !!this._yawVel ||
        !!this._pitchVel ||
        this.shocks.length > 0 ||
        this.devices.some(
          (d) => Math.abs(d.target - d.level) > 0.004 || d.flash > 0 || (d.air && d.level > 0.02)
        );
      // 谁在动：静止停不下来时，一眼看出是相机、涟漪还是流动风
      if (animating) {
        const cam =
          Math.abs(this.targetYaw - this.viewYaw) > 1e-4 ||
          Math.abs(this.targetPitch - this.viewPitch) > 1e-4 ||
          this.camMoving;
        const wind = this.devices.filter((d) => d.air && d.level > 0.02).length;
        const fade = this.devices.filter((d) => Math.abs(d.target - d.level) > 0.004 || d.flash > 0).length;
        this._animWhy = { cam, wind, fade, shocks: this.shocks.length };
        // 只是"空调风感"在动（没有转视角、没有亮度过渡、没有点击涟漪）时：
        // 这种帧一天到晚都在跑，却只动几缕看不见的气流。走合批替身那条便宜的路，
        // 每帧从 20~35 ms 掉到 3 ms，页面才不会"什么都没干也一直发烫"
        this._windOnly = !cam && !fade && this.shocks.length === 0 && wind > 0;
      } else {
        this._windOnly = false;
      }
      // 全静止时不再空转：先降到 1 帧/秒，再彻底停掉 rAF。
      // 静态页面挂着半小时也不该吃掉半个核，重画交给 _kick()/wake() 按需触发
      if (!animating && !this._interacting) {
        const idleFor = now - (this._lastPaint || 0);
        if (idleFor > 1200) {
          this._throttled = true;
          this._stopLoop();
          return;
        }
        if (idleFor < 800) {
          this._throttled = true;
          clock.getDelta();
          return;
        }
      }
      // 手没在动的时候 30 帧就够：亮度过渡、风感这类动画看不出差别，CPU 直接减半。
      // 空调一直开着时风感粒子会无限地动，单独压到 12 帧，别为一缕小气流养满帧循环。
      // 松手滑行是相机运动，必须满帧，否则那几十毫秒会一顿一顿
      if (!this._interacting && !this._yawVel && !this._pitchVel) {
        const why = this._animWhy;
        const windOnly = !!why && why.wind > 0 && !why.cam && why.fade === 0 && why.shocks === 0;
        this._stepAcc = (this._stepAcc || 0) + dt;
        if (this._stepAcc < (windOnly ? 1 / 12 : 1 / 31)) {
          this._throttled = true;
          return;
        }
      }
      this._stepAcc = 0;
      // 这一帧是满帧跑的：只有这种帧的帧率才代表真实性能（换档判定要用它）
      this._throttled = false;
      // 分段计时：缺帧到底是相机、设备、灯光还是绘制，一帧一帧记在 _tp 里，
      // 每隔几秒结算成"每帧平均毫秒"写进快照（见 _tap / _perf 的 ph 字段）
      let __tp = this._tap('t0', 0);
      // 天越黑，室内的灯光越该抢眼：光池和墙面光弧跟着时间放大一点
      const glow = 1 + (this.sky ? this.sky.night : 0) * 0.45;

      // 手在动时 1:1 跟手（拖动=画面立刻到位，不留"追不上"的拖影）；
      // 点按钮切视角那种才用阻尼，让它滑过去
      const ease = this._interacting ? 1 : Math.min(1, dt * 13);
      let refit = false;
      // 松手后的滑行：速度指数衰减，0.3 秒左右自己停住。它只改目标角度，
      // 画面仍走上面那套插值，所以不会出现"手一松跳一下"
      if (!this._interacting && (this._yawVel || this._pitchVel)) {
        // 衰减 9（约 0.25 秒停住）：原来 7 会再滑将近半秒，手停下画面还在走，
        // 看着就像"跟手性差"。留一点点惯性就够了
        const dv = Math.exp(-dt * 9);
        if (this._yawVel) {
          // 水平不限位（可以一直转）；竖直仍收在斜上方俯视
          this.targetYaw += this._yawVel * dt;
          this._yawVel *= dv;
          if (Math.abs(this._yawVel) < 0.04) this._yawVel = 0;
        }
        if (this._pitchVel) {
          this.targetPitch = THREE.MathUtils.clamp(
            this.targetPitch + this._pitchVel * dt,
            0.16,
            1.46
          );
          this._pitchVel *= dv;
          if (Math.abs(this._pitchVel) < 0.04) this._pitchVel = 0;
        }
      }
      if (Math.abs(this.targetYaw - this.viewYaw) > 1e-4) {
        this.viewYaw += (this.targetYaw - this.viewYaw) * ease;
        refit = true;
      }
      if (Math.abs(this.targetPitch - this.viewPitch) > 1e-4) {
        this.viewPitch += (this.targetPitch - this.viewPitch) * ease;
        refit = true;
      }
      // 俯仰变了：五层叠起来的房子在竖直方向占的比例也跟着变，
      // 这时候按新俯仰重算一次取景（水平转动不触发，所以横着转画面大小全程不变）
      if (
        this.viewMode !== 'plan' &&
        Math.abs(this.viewPitch - (this._fitPitchUsed || this.viewPitch)) > 0.03
      ) {
        this._fitCamera();
      }
      // 转视角不重新拟合：视锥沿用上一次的结果，画面不会跟着一起缩放
      if (refit || this.camMoving) this._placeCamera(this._fitVals);

      // 只有"点家具/点空地"这种明确的换轴心才做缩放过渡（和 _setPivot 里的 zoom 配合）：
      // 转视角一律不缩放，画面大小全程不变
      if (this._zoomTo) {
        const dz = this._zoomTo - (this.zoom || 1);
        if (Math.abs(dz) > 0.004) {
          this.zoom = (this.zoom || 1) + dz * Math.min(1, dt * 9);
          this._placeCamera(this._fitVals);
        } else {
          this.zoom = this._zoomTo;
          this._zoomTo = null;
          this._placeCamera(this._fitVals);
        }
      }
      __tp = this._tap('cam', __tp);

      this.devices.forEach((dev) => {
        dev.level += (dev.target - dev.level) * Math.min(1, dt * 5.2);
        dev.flash = Math.max(0, dev.flash - dt * 1.5);
        // 颜色也跟着慢半拍过去，调色时不会硬切
        if (dev.color) dev.color.lerp(dev.colorTarget, Math.min(1, dt * 6));
        const tint = dev.domain === 'climate' ? (dev.airColor || COOL) : dev.color;
        const L = Math.min(1, dev.level + dev.flash * 0.35);

        if (dev.face) {
          if (dev.domain === 'light') {
            // 先按亮度混出灯色，再整体压暗：亮度低时是"暗一点的颜色"，
            // 而不是越暗越白（那样调光看着像越调越亮）
            dev.face.material.color.copy(OFFLINE).lerp(tint, Math.min(1, dev.level * 1.05));
            dev.face.material.color.multiplyScalar(0.45 + 0.55 * dev.level);
          } else {
            dev.face.material.opacity = 0.16 + L * 0.76;
          }
        }
        // 壁灯罩口比罩身更亮一档，关灯时只剩一圈暗边
        if (dev.mouth) {
          dev.mouth.material.color.copy(OFFLINE).lerp(tint, Math.min(1, dev.level * 1.25));
          dev.mouth.material.color.multiplyScalar(0.5 + 0.5 * dev.level);
          dev.mouth.material.opacity = 0.4 + dev.level * 0.55;
        }
        if (dev.wallGlow) {
          dev.wallGlow.material.opacity = Math.min(1, dev.level * 0.62 * glow);
          dev.wallGlow.material.color.copy(tint);
        }
        if (dev.cone) {
          dev.cone.material.uniforms.uOpacity.value = L * (0.9 + Math.sin(t * 2.1) * 0.04);
          if (dev.domain === 'light') dev.cone.material.uniforms.uColor.value.copy(tint);
        }
        if (dev.outer) {
          dev.outer.material.uniforms.uOpacity.value = L * (0.24 + Math.sin(t * 1.7) * 0.03);
          if (dev.domain === 'light') dev.outer.material.uniforms.uColor.value.copy(tint);
        }
        if (dev.pool) {
          dev.pool.material.opacity = Math.min(1, dev.level * 0.8 * glow);
          dev.pool.scale.setScalar(0.84 + dev.level * 0.28);
          dev.pool.material.color.copy(POOL_BASE).lerp(tint, dev.level);
        }
        if (dev.halo) {
          // 灯的晕圈必须跟着亮度走：关灯后还留一圈彩色，会看成灯还亮着
          dev.halo.material.opacity =
            dev.domain === 'climate' ? 0.12 + dev.level * 0.3 : dev.level * 0.42;
          dev.halo.material.color.copy(tint);
        }
        if (dev.glowLight) dev.glowLight.intensity = dev.level * 6.4;
        if (dev.vent) dev.vent.material.opacity = 0.12 + dev.level * 0.6;
        // 流动风：位置与寿命全在着色器里跑，这里只喂时间、颜色、透明度
        if (dev.air) {
          const au = dev.air.material.uniforms;
          au.uTime.value = t;
          au.uColor.value.copy(dev.airColor);
          au.uOpacity.value = dev.level * (dev.floorHeat ? 0.36 : 0.8);
          dev.air.visible = dev.level > 0.02 && this.viewMode !== 'plan';
        }
        if (dev.airPad) {
          // 地面光斑慢慢呼吸，配合上升的热气才像地暖在工作
          dev.airPad.material.opacity = dev.level * (0.085 + Math.sin(t * 0.9) * 0.025) * glow;
          dev.airPad.material.color.copy(dev.airColor);
        }
      });
      __tp = this._tap('dev', __tp);

      // 点光调度：全屋只保留最亮的 4 盏真点光，其余灯靠光锥/光池/光晕照亮。
      // 池子始终是 4 盏（数量不变 → 不会触发材质重编译），只是挪位置和调亮度
      const litCeil = [];
      this.devices.forEach((d) => {
        if (d.domain === 'light' && d.surface === 'ceiling' && d.level > 0.03) {
          litCeil.push(d);
        }
      });
      if (litCeil.length > 1) litCeil.sort((a, b) => b.level - a.level);
      this._pointPool.forEach((pl, i) => {
        const dev = litCeil[i];
        if (!dev) {
          pl.intensity = 0;
          return;
        }
        if (pl.parent !== dev.group) {
          if (pl.parent) pl.parent.remove(pl);
          pl.position.set(0, -0.3, 0);
          dev.group.add(pl);
        }
        pl.intensity = dev.level * 6.4;
        pl.color.copy(dev.color);
      });

      for (let i = this.shocks.length - 1; i >= 0; i -= 1) {
        const s = this.shocks[i];
        s.life += dt;
        const k = s.life / s.dur;
        if (k >= 1) {
          this.scene.remove(s.m);
          s.m.geometry.dispose();
          s.m.material.dispose();
          this.shocks.splice(i, 1);
          continue;
        }
        const e = 1 - Math.pow(1 - k, 3);
        s.m.scale.setScalar(0.3 + e * s.radius);
        s.m.material.opacity =
          s.base * Math.max(0, Math.min(1, (k - 0.05) * 9)) * (1 - k) * (1 - k);
      }

      __tp = this._tap('light', __tp);

      // 标签是 DOM，60 帧重排 70 多个名字是主要卡顿源：15 帧/秒已看不出迟滞。
      // 拖动时整层已经淡出，干脆一次都不更新
      if (!this._interacting && now - (this._labelsAt || 0) > 66) {
        this._labelsAt = now;
        this._updateLabels();
      }
      // pointerup 偶尔收不到（指针被别处捕获、手势被打断）：拖完没人管就自己收档
      if (this._interacting && now - (this._interactAt || 0) > 420) this._endInteract();
      // 15 秒对一次表：天色是慢慢变的，不需要每帧重算
      this._skyAcc += dt;
      if (this._skyAcc > 15) {
        this._skyAcc = 0;
        this._applySky();
      }
      // ResizeObserver 偶尔漏报（窗口拉伸、侧栏开合、跨屏拖动），
      // 一秒对一次容器尺寸，免得画布比容器宽一截、整幅图被放大
      if (now - (this._sizeAt || 0) > 900) {
        this._sizeAt = now;
        const cw = this.container ? this.container.clientWidth : 0;
        const ch = this.container ? this.container.clientHeight : 0;
        if (cw > 0 && ch > 0 && (cw !== this.width || ch !== this.height)) this._resize(true);
      }
      this._lastPaint = now;
      // 画面还在自己走（惯性滑行 / 阻尼插值没收尾）就按"在动"处理：
      // 绘制走直出那条便宜的路，等彻底停住再切回离屏合成，避免松手后掉到 30 帧
        this._gliding =
        !!this._yawVel ||
        !!this._pitchVel ||
        Math.abs(this.targetYaw - this.viewYaw) > 0.002 ||
        Math.abs(this.targetPitch - this.viewPitch) > 0.002;
      // 彻底停住（连惯性滑行都结束）才把家具从合批替身换回原件：
      // 滑行期间仍在动，换回去就等于把"每帧 224 个对象"重新扛上。
      // 只有风感在动的帧也留着替身：那种帧一秒要画十几次，原件一次就是 20~35 ms
      if (!this._interacting && !this._gliding && this._windOnly) this._batchOn(true);
      if (this._batchState && !this._interacting && !this._gliding && !this._windOnly) this._batchOn(false);
      // 画面停住之后再把名字标签放回来：松手瞬间"泛光恢复 + 66 个标签重排"挤在
      // 同一帧会连掉两三帧，看着就是手一松顿一下。标签本身有 0.08s 淡入，晚一点没感觉
      if (this._labelsBack && !this._interacting && !this._gliding) {
        this._labelsBack = false;
        if (this.labelHost) this.labelHost.classList.remove('dragging');
        // 画面彻底停住：家具从合批替身换回原件（同一帧里顺带，用户看不出来）
        this._batchOn(false);
        this._updateLabels();
      }
      const drawStart = performance.now();
      this._draw();
      // 单帧绘制耗时的指数平滑值：判断是"帧太多"还是"每帧太贵"就看它
      const drawMs = performance.now() - drawStart;
      const __tpDraw = this._tap('draw', __tp);
      this._drawMs = this._drawMs ? this._drawMs * 0.85 + drawMs * 0.15 : drawMs;
      // 拖动期间的帧间隔单独记账：松手后拿它判断"要不要降一档"，
      // 待机时的省电帧率不能用来判断性能
      if (this._interacting) {
        const gap = now - (this._dragPrev || now);
        this._dragPrev = now;
        if (gap > 0 && gap < 200) {
          // 前几帧是"按下"那一帧的尾巴：缓冲刚换过尺寸、标签刚淡出，
          // 把它们算进去会让每一次拖动都显得比实际慢（换档就会越降越低）
          this._dragN = (this._dragN || 0) + 1;
          if (this._dragN > 4) this._dragDt = (this._dragDt || 0) + gap;
        }
      }
      this._idleStopped = false;
      this._pushPerf(now);
      // 灯光遥测（1 秒一次）：点亮到什么程度、发什么颜色。
      // 调色/调亮度对不上画面时，读这个属性就能判断是实体没传到还是渲染没跟，
      // 不用打开 devtools 去摸场景对象。
      if (now - (this._lightAt || 0) > 1000 && this.container) {
        this._lightAt = now;
        try {
          const arr = [];
          this.devices.forEach((d) => {
            if (d.domain === 'light' && d.level > 0.02) {
              arr.push([d.entity_id, Math.round(d.level * 100) / 100, '#' + d.color.getHexString()]);
            }
          });
          this.container.dataset.hdlLights = JSON.stringify(arr);
        } catch (err) {
          /* ignore */
        }
      }
      this._tap('post', __tpDraw);
      this._tpN = (this._tpN || 0) + 1;
      this._tpCN = (this._tpCN || 0) + 1;
      } catch (err) {
        // rAF 里的异常会被吞掉，画面就静悄悄白掉；这里落一条记录，排查时有据可查
        this._lastError = String((err && err.stack) || err).slice(0, 300);
        try {
          if (this.container) this.container.dataset.hdlErr = this._lastError;
        } catch (inner) {
          /* ignore */
        }
      }
    };
    tick();
  }

  setVisible(visible) {
    if (visible === this._visible) return;
    this._visible = visible;
    if (visible) {
      // 后台收缩过绘制缓冲：回前台先还原成满尺寸，否则整幅图是糊的
      if (this._shrunk) {
        this._shrunk = false;
        this._resize(true);
      }
      this._lastPaint = 0;
      this._loop();
    } else if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
      this._running = false;
    }
    // 切到别的标签页之后这一屏没人看：45 秒后把绘制缓冲缩到 64×64，
    // 颜色 + 深度 + 合成层那几十 MB 才算真还回去；回前台再拉满
    if (!visible) {
      if (this._shrinkTimer) clearTimeout(this._shrinkTimer);
      this._shrinkTimer = setTimeout(() => {
        this._shrinkTimer = null;
        if (this._visible || !this.renderer) return;
        try {
          this.renderer.setSize(64, 64, false);
          this._shrunk = true;
        } catch (_e) {
          /* 上下文已丢，忽略 */
        }
      }, 45000);
    } else if (this._shrinkTimer) {
      clearTimeout(this._shrinkTimer);
      this._shrinkTimer = null;
    }
    // IntersectionObserver 在首屏有时只报一次 false（容器还没量出高度），
    // 之后再也不回调，画面就一直空着。这里挂个一次性的复检兜底
    if (!visible && this._recheckTimer === undefined) {
      this._recheckTimer = setTimeout(() => {
        this._recheckTimer = undefined;
        this.wake();
      }, 900);
    }
    if (!visible && this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
  }

  // 拖动时会把阴影整体关掉（见 _beginInteract），那是一套不同的着色器变体。
  // 第一次切换要现场编译所有材质，能卡小半秒——所以趁"这一帧还要接着重画"时
  // 先编好：同一 tick 里画完立刻被满画质那一帧覆盖，用户看不到中间这一帧
  _prewarmShadowOff() {
    if (this._shadowWarmed || !this.renderer || !this.scene) return;
    const was = this.renderer.shadowMap.enabled;
    if (!was) return;
    this._shadowWarmed = true;
    try {
      this.renderer.shadowMap.enabled = false;
      this.renderer.render(this.scene, this.camera);
    } catch (err) {
      /* 预热失败不影响正常显示 */
    } finally {
      this.renderer.shadowMap.enabled = was && !this._shadowPending;
    }
  }

  // 数据到位就立刻画一帧：不依赖 rAF 是否在跑，容器有尺寸就允许画
  wake(force = false) {
    const el = this.container;
    if (!el || !this.renderer) return;
    const box = el.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) return;
    // 渲染循环正在跑的时候，下一帧本来就会重画：这里再同步画一遍等于一帧画两遍场景
    // （实测一遍 8~18 ms）。数据刷新、状态推送经常在拖动中途打进来，那一下就是一次顿挫
    if (this._running && this._raf && !force) return;
    this._wakeAt = performance.now();
    if (!this._visible) this._visible = true;
    this._lastPaint = 0;
    this._perfAt = 0;
    this._lightAt = 0;
    this._resize();
    const wR = performance.now();
    // 这里以前会"预热关阴影的着色器变体"（整场景再画一遍，实测 54 ms）：
    // 现在拖动全程都开着阴影，不存在那套变体，这次预渲染纯粹是一帧的白卡
    try {
      // 这一帧也走合批替身：数据推送（传感器、灯光状态）很频繁，
      // 每次都把整栋 496 个对象直接画一遍就是 20~35 ms 的硬卡，
      // 而下一帧主循环本来就会按当前状态重画一次
      const canBatch = (this._mBatchMeshes || []).length > 0;
      if (canBatch) this._batchOn(true);
      this.renderer.render(this.scene, this.camera);
      if (canBatch) this._batchOn(false);
      const wG = performance.now();
      this._updateLabels();
      if (this._tParts) {
        this._tParts.wResize = Math.round(wR - (this._wakeAt || wR));
        this._tParts.wDraw = Math.round(wG - wR);
        this._tParts.wLabel = Math.round(performance.now() - wG);
      }
      this._wakeAt = 0;
    } catch (err) {
      this._lastError = String((err && err.stack) || err).slice(0, 300);
      try {
        el.dataset.hdlErr = this._lastError;
      } catch (inner) {
        /* ignore */
      }
    }
    // 光看 _running 判断会卡死：rAF 句柄被浏览器掐掉时 _running 还是 true，
    // 循环却再也不会自己回来。force 或句柄失效时直接重建一次循环。
    if (force || !this._running || !this._raf) {
      if (this._raf) cancelAnimationFrame(this._raf);
      this._raf = 0;
      this._running = false;
      this._loop();
    }
    this._pushPerf(performance.now());
    this._aliveAt = performance.now();
  }

  // 静止停机：rAF 停掉，只留 1 秒一次的轻唤醒（天色、标签这类慢变量还得跟）。
  // 用户一有输入就走 _kick() 立刻接管，不用等这一秒
  _stopLoop() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._running = false;
    this._idleStopped = true;
    this._lastPaint = performance.now();
    if (this._idleTimer) clearTimeout(this._idleTimer);
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      if (this._visible) this.wake(true);
    }, 1000);
  }

  // 按需唤醒：循环在跑就什么都不做（不额外多画一帧），停着才重启
  _kick() {
    if (!this.renderer || !this._visible) return;
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    if (this._running && this._raf) return;
    this._idleStopped = false;
    this.wake(true);
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._running = false;
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
    if (this._mBatchTimer) {
      clearTimeout(this._mBatchTimer);
      this._mBatchTimer = null;
    }
    if (this._mBatchBuildTimer) {
      clearTimeout(this._mBatchBuildTimer);
      this._mBatchBuildTimer = null;
    }
    // 看门狗/复检定时器要一起收掉，否则场景销毁后还会被拉起来画
    if (this._watchdog) {
      clearInterval(this._watchdog);
      this._watchdog = null;
    }
    if (this._recheckTimer) {
      clearTimeout(this._recheckTimer);
      this._recheckTimer = null;
    }
    if (this._shrinkTimer) {
      clearTimeout(this._shrinkTimer);
      this._shrinkTimer = null;
    }
    // 页签可见性监听是个全局钩子，不摘掉会把整个场景跟着页面留在内存里
    if (this._onVisibility) {
      document.removeEventListener('visibilitychange', this._onVisibility);
      this._onVisibility = null;
    }
    this.ro?.disconnect();
    this.ro = null;
    if (this._onPageHide) {
      window.removeEventListener('pagehide', this._onPageHide);
      this._onPageHide = null;
    }
    this.devices.forEach((d) => this._removeDevice(d));
    this.devices = [];
    this._clearShell();
    // 关键：主动丢 WebGL 上下文。只调 renderer.dispose() 时上下文要等 GC，
    // 反复进出这个页面会攒到浏览器上限（十几个），之后画面骤慢甚至黑屏
    try {
      this.renderer.forceContextLoss();
    } catch (_e) {
      // 某些内核不支持，忽略
    }
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.renderer = null;
    window.__hdlLink3D = null;
  }
}

/* ---------------- 家具 ---------------- */
// 家具只用低矮实体块表达：顶面比侧面亮一档，跟房间的板式语言一致，
// 高度压在 1.2 m 以内，不抢设备的注意力
// 家具用中性灰蓝（白模感），把高饱和的青留给房间结构与设备，
// 一眼能分出「房子」和「家具」
// 家具用真实家居配色：木、布、石台面、白瓷、哑光金属
const F_BODY = 0x9a7a58;   // 木色柜体
const F_TOP = 0xe9e4da;    // 台面
const F_SOFT = 0x9d8b73;   // 布艺
const F_METAL = 0xb4b8bb;  // 金属
const F_EDGE = 0x000000;   // 已不使用棱边线

// 圆角方块：把矩形沿 Y 挤出并给上下边倒角。家具之前全是直角立方体，
// 俯视像积木；所有棱角收到 1~3 cm 之后立刻有"软家具"的手感
// 圆角盒几何的复用池：同尺寸只造一次（见 roundBoxGeo）
const GEO_CACHE = new Map();

function roundBoxGeo(w, h, d, r) {
  const W = Math.max(w, 0.02);
  const H = Math.max(h, 0.01);
  const D = Math.max(d, 0.02);
  const lim = Math.min(W / 2 - 0.002, D / 2 - 0.002, H / 2 - 0.002);
  const rad = Math.max(0.0015, Math.min(r == null ? 0.03 : r, lim));
  // 同样的圆角盒在整套家具里会反复出现（腿、靠垫、台面…），而每个盒子都要跑一遍
  // 形状 + 挤出的多边形三角化，一间房上百个盒子就是切楼层时那半秒的来源。
  // 按尺寸缓存几何：同规格只造一次，切层重建几乎白拿
  const gk = `${W.toFixed(3)}|${H.toFixed(3)}|${D.toFixed(3)}|${rad.toFixed(4)}`;
  const cached = GEO_CACHE.get(gk);
  if (cached) return cached;
  const x0 = -W / 2;
  const y0 = -D / 2;
  const s = new THREE.Shape();
  s.moveTo(x0 + rad, y0);
  s.lineTo(x0 + W - rad, y0);
  s.quadraticCurveTo(x0 + W, y0, x0 + W, y0 + rad);
  s.lineTo(x0 + W, y0 + D - rad);
  s.quadraticCurveTo(x0 + W, y0 + D, x0 + W - rad, y0 + D);
  s.lineTo(x0 + rad, y0 + D);
  s.quadraticCurveTo(x0, y0 + D, x0, y0 + D - rad);
  s.lineTo(x0, y0 + rad);
  s.quadraticCurveTo(x0, y0, x0 + rad, y0);
  const bev = Math.min(rad, H * 0.42);
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: Math.max(0.002, H - bev * 2),
    bevelEnabled: true,
    bevelThickness: bev,
    bevelSize: bev,
    bevelSegments: rad > 0.018 ? 2 : 1,
    curveSegments: 2,
    steps: 1,
  });
  // 挤出方向是 +Z，转到 +Y；倒角把几何往上顶了 bev，再压回来让底面落在 0
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, bev, 0);
  // 标记共享：清场时不能 dispose，否则下一个用它的人拿到的是空缓冲
  geo.userData.shared = true;
  if (GEO_CACHE.size > 1200) GEO_CACHE.clear();
  GEO_CACHE.set(gk, geo);
  return geo;
}

function furnBox(w, h, d, x, y, z, color, opt) {
  const o = opt && typeof opt === 'object' ? opt : {};
  const geo = roundBoxGeo(w, h, d, o.r ?? Math.min(0.03, h * 0.45, Math.min(w, d) * 0.2));
  const m = new THREE.Mesh(
    geo,
    std(color ?? F_BODY, { roughness: o.rough ?? 0.74, metalness: o.metal ?? 0.04 })
  );
  // roundBoxGeo 出来的几何底边已经在 y=0（挤出后压回过），这里的 y 就是底面高度；
  // 再加 h/2 会让每块盒体整体抬高半层身高，矮柜就成了浮在半空的柜子
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  if (o.rx) m.rotation.x = o.rx;
  if (o.ry) m.rotation.y = o.ry;
  if (o.rz) m.rotation.z = o.rz;
  return m;
}

// 圆柱：桌腿、灯杆、龙头、把手、盆体都靠它，别再用细长方块代替
function furnCyl(rTop, rBot, h, x, y, z, color, opt) {
  const o = opt || {};
  const geo = new THREE.CylinderGeometry(
    Math.max(rTop, 0.004),
    Math.max(rBot, 0.004),
    Math.max(h, 0.006),
    o.seg ?? 16
  );
  const m = new THREE.Mesh(
    geo,
    std(color ?? F_BODY, { roughness: o.rough ?? 0.58, metalness: o.metal ?? 0.1 })
  );
  m.position.set(x, y + h / 2, z);
  m.castShadow = true;
  m.receiveShadow = true;
  if (o.rx) m.rotation.x = o.rx;
  if (o.rz) m.rotation.z = o.rz;
  return m;
}

// 球体：绿植冠、抱枕这类没法用方块交代的形体
function furnBall(r, x, y, z, color, opt) {
  const o = opt || {};
  const seg = o.seg ?? 12;
  const geo = new THREE.SphereGeometry(Math.max(r, 0.01), seg, Math.max(6, Math.round(seg * 0.65)));
  const m = new THREE.Mesh(geo, std(color ?? F_BODY, { roughness: o.rough ?? 0.66, metalness: 0 }));
  m.position.set(x, y, z);
  m.scale.set(o.sx ?? 1, o.sy ?? 1, o.sz ?? 1);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

// 带「台面」的家具：主体比台面小一圈，台面外挑 6 mm——柜门、台面、缝隙这才分得开
function furnTop(w, h, d, x, y, z, body, top, opt) {
  const g = new THREE.Group();
  const lid = Math.min(0.042, h * 0.3);
  g.add(furnBox(w - 0.014, h - lid, d - 0.014, 0, y, 0, body ?? F_BODY, opt));
  g.add(furnBox(w, lid, d, 0, y + h - lid, 0, top ?? F_TOP, { r: 0.014, rough: 0.5, metal: 0.08 }));
  g.position.set(x, 0, z);
  return g;
}

function furnLine(pts, color = 0x59b8d0, opacity = 0.4) {
  const geo = new THREE.BufferGeometry().setFromPoints(
    pts.map((p) => new THREE.Vector3(p[0], p[1], p[2]))
  );
  return new THREE.Line(
    geo,
    new THREE.LineBasicMaterial({ color, transparent: true, opacity })
  );
}

// 一件家具 = 一个可拖的 Group，原点就是这件家具的中心；
// 里面的块用相对坐标，这样拖它、转它只要改 Group 的 transform
// 同材质的小块烘成一块几何：一张床十几个 6 面小盒，一个盒一次 draw call，
// 二十几件家具就是上百次调用。烘完照样能整体拖动，调用数掉到几分之一。
// skip 里的对象（灯罩、光锥、命中盒这类每帧要改的）原样保留。
function mergeStaticMeshes(group, skip) {
  // 关键：每块都 new 了独立的 std() 材质，按材质 uuid 分桶等于一块一桶，合不动。
  // 按"粗糙度 + 金属度"分桶，颜色烘成顶点色：一件家具通常只剩 1~2 个 batch，
  // 而不是按颜色碎成十几块（一套家具上百次 draw call 就是这么来的）
  const bucketOf = (m) => {
    const r = Math.round((m.roughness ?? 0.74) * 5) / 5;
    const met = (m.metalness ?? 0.04) > 0.3 ? 1 : 0;
    return `${r}|${met}`;
  };
  const buckets = new Map();
  const keep = [];
  group.children.forEach((o) => {
    if (!o.isMesh || Array.isArray(o.material)) return;
    if (skip && skip.has(o)) return;
    const mat = o.material;
    // 透明件（玻璃、灯光面）不能按顶点色并进去：排序和混合都要单独走
    if (mat.transparent || mat.map || mat.depthWrite === false) {
      keep.push(o);
      return;
    }
    const key = bucketOf(mat);
    let b = buckets.get(key);
    if (!b) {
      b = { rough: mat.roughness ?? 0.74, metal: mat.metalness ?? 0.04, list: [] };
      buckets.set(key, b);
    }
    b.list.push(o);
  });

  const ATTRS = [['position', 3], ['normal', 3], ['uv', 2]];
  buckets.forEach((b) => {
    if (b.list.length < 2) return;
    const chunks = ATTRS.map(() => []);
    const colors = [];
    let ok = true;
    b.list.forEach((m) => {
      m.updateMatrix();
      let geo = m.geometry.clone();
      if (geo.index) {
        const flat = geo.toNonIndexed();
        geo.dispose();
        geo = flat;
      }
      geo.applyMatrix4(m.matrix);
      ATTRS.forEach(([name], i) => {
        const a = geo.attributes[name];
        if (!a) {
          ok = false;
          return;
        }
        chunks[i].push(a.array);
      });
      const c = m.material.color;
      const n = geo.attributes.position.count;
      for (let i = 0; i < n; i += 1) colors.push(c.r, c.g, c.b);
      geo.dispose();
    });
    if (!ok) return;

    const merged = new THREE.BufferGeometry();
    ATTRS.forEach(([name, size], i) => {
      const total = chunks[i].reduce((n, arr) => n + arr.length, 0);
      const out = new Float32Array(total);
      let off = 0;
      chunks[i].forEach((arr) => {
        out.set(arr, off);
        off += arr.length;
      });
      merged.setAttribute(name, new THREE.BufferAttribute(out, size));
    });
    merged.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    merged.computeBoundingSphere();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, color: 0xffffff, roughness: b.rough, metalness: b.metal,
    });
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = b.list.some((m) => m.castShadow);
    mesh.receiveShadow = b.list.some((m) => m.receiveShadow);
    b.list.forEach((m) => {
      group.remove(m);
      m.geometry.dispose?.();
      dropMat(m.material);
    });
    group.add(mesh);
  });
}

function furnPiece(host, key, x, z, build) {
  const g = new THREE.Group();
  g.userData.fkey = key;
  g.position.set(x, 0, z);
  build(g);
  mergeStaticMeshes(g);

  // 接触阴影：家具落在木地板上的那圈暗，比方向光投影更能让东西"站住"
  const box = new THREE.Box3().setFromObject(g);
  const sx = Math.max(0.2, box.max.x - box.min.x);
  const sz = Math.max(0.2, box.max.z - box.min.z);
  // setFromObject 得到的是世界坐标（g 已经被摆到位），转回本组局部坐标再挂
  const cx = (box.min.x + box.max.x) / 2 - g.position.x;
  const cz = (box.min.z + box.max.z) / 2 - g.position.z;
  // 家具实际占地（相对自己原点）：拖动时要用它来卡边界，
  // 只按"原点别出墙"来卡的话，床这种大件会半个身子悬在墙外
  g.userData.bx0 = box.min.x - g.position.x;
  g.userData.bx1 = box.max.x - g.position.x;
  g.userData.bz0 = box.min.z - g.position.z;
  g.userData.bz1 = box.max.z - g.position.z;
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.5, 28),
    new THREE.MeshBasicMaterial({
      map: SHADOW_TEX, color: 0x3a2f24, transparent: true, opacity: 0.28,
      depthWrite: false, blending: THREE.NormalBlending,
    })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(cx, 0.012, cz);
  shadow.scale.set(sx * 1.35, sz * 1.35, 1);
  shadow.renderOrder = 1;
  g.add(shadow);

  host.add(g);
  return g;
}

function buildFurniture(room) {
  const group = new THREE.Group();
  const { w, d } = room;
  const X0 = -w / 2, X1 = w / 2, Z0 = -d / 2, Z1 = d / 2;
  const type = String(room.type || '').toLowerCase();
  const gap = 0.07; // 家具离墙留一道缝，视觉上不糊在一起

  if (type === 'living') {
    // 沙发靠左墙、沿墙摆；电视柜靠右墙对着沙发；中间一张茶几
    const L = Math.min(2.1, Math.max(1.4, d * 0.55));
    furnPiece(group, 'sofa', X0 + 0.48 + gap, 0, (g) => {
      const sd = 0.94; // 进深
      // 四条短木腿把沙发从地面抬起来，落地沙发看起来会更"假"
      [-1, 1].forEach((sx) => {
        [-1, 1].forEach((sz) => {
          g.add(furnCyl(0.026, 0.03, 0.11, sx * (sd / 2 - 0.09), 0, sz * (L / 2 - 0.12), 0x6f5a44));
        });
      });
      g.add(furnBox(sd, 0.16, L, 0, 0.11, 0, 0x8e7a63, { r: 0.05 })); // 底座
      // 坐垫分两块，中间那道缝是"沙发感"的关键
      const seatL = (L - 0.36) / 2;
      [-1, 1].forEach((s) => {
        g.add(
          furnBox(sd - 0.15, 0.17, seatL - 0.03, 0.04, 0.27, s * (seatL / 2 + 0.02), 0xb5a68d, {
            r: 0.065, rough: 0.93,
          })
        );
      });
      // 靠背 + 两侧扶手（扶手做厚一点，坐进去才有包围感）
      g.add(furnBox(0.2, 0.52, L - 0.02, -sd / 2 + 0.14, 0.27, 0, 0x9c8a72, { r: 0.07 }));
      [-1, 1].forEach((s) => {
        g.add(furnBox(sd - 0.1, 0.28, 0.17, 0.03, 0.27, s * (L / 2 - 0.085), 0xa9977e, { r: 0.09 }));
      });
      // 抱枕：立着斜靠在靠背上，不是平躺在坐垫上
      [-1, 1].forEach((s) => {
        g.add(
          furnBox(0.1, 0.34, 0.34, -sd / 2 + 0.28, 0.44, s * 0.34, 0xc2b29a, {
            r: 0.06, rough: 0.95, rz: 0.18 * s,
          })
        );
      });
    });
    furnPiece(group, 'tea', X0 + 1.5, 0, (g) => {
      const tl = Math.min(1.05, L * 0.6);
      // 地毯：四角收圆、比茶几大一圈
      g.add(furnBox(1.9, 0.014, 1.5, 0, 0, 0, 0xd9d3c7, { r: 0.03, rough: 0.96 }));
      g.add(furnBox(1.94, 0.012, 0.045, 0, 0, -0.75, 0xc7bfb0, { r: 0.012, rough: 0.96 }));
      g.add(furnBox(1.94, 0.012, 0.045, 0, 0, 0.75, 0xc7bfb0, { r: 0.012, rough: 0.96 }));
      // 茶几：薄台面 + 四条锥形木腿
      g.add(furnBox(0.56, 0.045, tl, 0, 0.4, 0, 0xa9825a, { r: 0.03, rough: 0.55 }));
      [-0.22, 0.22].forEach((sx) => {
        [-1, 1].forEach((sz) => {
          g.add(furnCyl(0.019, 0.026, 0.4, sx, 0, sz * (tl / 2 - 0.07), 0x8a6a46));
        });
      });
    });
    furnPiece(group, 'tv', X1 - 0.24 - gap, 0, (g) => {
      const cw = Math.min(1.8, d * 0.5);
      // 电视柜：柜体 + 外挑台面 + 中缝
      g.add(furnTop(0.42, 0.42, cw, 0, 0, 0, 0xe8e5de, 0xe8e5de, { r: 0.014 }));
      g.add(furnBox(0.006, 0.3, 0.008, -0.208, 0.06, 0, 0xc9c5be, { r: 0.002, rough: 0.8 }));
      // 电视：薄屏 + 短颈 + 底座
      g.add(furnBox(0.05, 0.74, Math.min(1.34, d * 0.37), -0.17, 0.52, 0, 0x22252a, { r: 0.012, metal: 0.25 }));
      g.add(furnBox(0.022, 0.62, Math.min(1.26, d * 0.35), -0.2, 0.58, 0, 0x2e343c, { r: 0.006, rough: 0.5 }));
      g.add(furnCyl(0.03, 0.03, 0.1, -0.17, 0.42, 0, 0x3a3f45));
      g.add(furnBox(0.22, 0.018, 0.34, -0.17, 0.42, 0, 0x3a3f45, { r: 0.008 }));
    });
    furnPiece(group, 'plant', X1 - 0.34 - gap, Z1 - 0.34 - gap, (g) => {
      // 陶盆做成上大下小的锥台，冠部用球体堆，别再是三个方块
      g.add(furnCyl(0.15, 0.11, 0.34, 0, 0, 0, 0xb5735a, { seg: 18, rough: 0.85 }));
      g.add(furnCyl(0.135, 0.135, 0.02, 0, 0.33, 0, 0x4b3a2e, { seg: 18 }));
      g.add(furnCyl(0.022, 0.028, 0.42, 0, 0.32, 0, 0x5c4a36));
      g.add(furnBall(0.24, 0.02, 0.82, 0.02, 0x4e7a4a, { sx: 1.05, sy: 0.92 }));
      g.add(furnBall(0.17, -0.12, 0.72, -0.1, 0x5a8a54));
      g.add(furnBall(0.15, 0.14, 0.75, 0.1, 0x46703f));
      g.add(furnBall(0.13, 0.03, 1.0, -0.02, 0x5f9160));
    });

  } else if (type === 'master' || type === 'bedroom') {
    // 床靠后墙（床头贴墙），两侧床头柜，衣柜靠右墙
    const bw = Math.min(1.66, Math.max(1.3, w * 0.58));
    const bl = Math.min(2.05, Math.max(1.7, d * 0.64));
    furnPiece(group, 'bed', 0, Z0 + bl / 2 + gap, (g) => {
      // 床架离地 12 cm（四条腿），床垫坐在床架上，被子盖住下半段并往两侧垂
      [-1, 1].forEach((sx) => {
        [-1, 1].forEach((sz) => {
          g.add(furnCyl(0.03, 0.034, 0.12, sx * (bw / 2 - 0.1), 0, sz * (bl / 2 - 0.12), 0x6f5a44));
        });
      });
      g.add(furnBox(bw, 0.22, bl, 0, 0.12, 0, 0xa9865e, { r: 0.03 })); // 木床架
      g.add(furnBox(bw - 0.04, 0.22, bl - 0.04, 0, 0.34, 0, 0xd2cabb, { r: 0.075, rough: 0.95 })); // 床垫
      // 床头板略后仰，软包才不是一块贴墙的板
      g.add(furnBox(bw + 0.04, 0.68, 0.1, 0, 0.24, -bl / 2 - 0.01, 0x8f7150, { r: 0.035, rx: -0.05 }));
      g.add(furnBox(bw - 0.06, 0.4, 0.05, 0, 0.4, -bl / 2 + 0.04, 0x9c8060, { r: 0.02, rough: 0.9 })); // 软包
      // 被子 + 翻边：比床垫稍宽，垂到床垫两侧
      g.add(furnBox(bw + 0.05, 0.13, bl * 0.7, 0, 0.5, bl * 0.14, 0x8399ae, { r: 0.075, rough: 0.95 }));
      g.add(furnBox(bw + 0.05, 0.07, 0.16, 0, 0.6, bl * 0.0, 0xe4ebf0, { r: 0.03, rough: 0.95 }));
      // 床尾搭一条针织毯：一块暖色横向的带子，把一整片白断开
      g.add(furnBox(bw + 0.08, 0.1, 0.34, 0, 0.47, bl * 0.37, 0xc08a5f, { r: 0.05, rough: 0.98 }));
      g.add(furnBox(bw + 0.08, 0.26, 0.05, 0, 0.28, bl * 0.37 + 0.17, 0xb87f55, { r: 0.02, rough: 0.98 }));
      // 两只枕头，稍微翘起来靠在床头板上
      [-1, 1].forEach((s) => {
        g.add(
          furnBox(bw * 0.4, 0.15, 0.32, s * bw * 0.235, 0.55, -bl * 0.33, 0xfbf9f5, {
            r: 0.07, rough: 0.95, rx: -0.12,
          })
        );
      });
    });
    [-1, 1].forEach((s, i) => {
      furnPiece(group, i ? 'n2' : 'n1', s * (bw / 2 + 0.32), Z0 + 0.32, (g) => {
        const nw = 0.46;
        // 小柜：柜体 + 台面 + 抽屉缝 + 四条细腿
        [-1, 1].forEach((sx) => {
          [-1, 1].forEach((sz) => {
            g.add(furnCyl(0.015, 0.019, 0.12, sx * (nw / 2 - 0.06), 0, sz * (0.17), 0x6f5a44));
          });
        });
        g.add(furnTop(nw, 0.4, 0.4, 0, 0.12, 0, 0xa9865e, 0xb99668, { r: 0.012 }));
        g.add(furnBox(0.4, 0.008, 0.006, 0, 0.3, 0.202, 0x8a6a46, { r: 0.003, rough: 0.7 }));
        g.add(furnCyl(0.008, 0.008, 0.1, 0, 0.31, 0.208, 0xa8a49c, { rx: Math.PI / 2 }));
        // 台灯：细灯杆 + 布艺灯罩
        g.add(furnCyl(0.062, 0.07, 0.02, 0, 0.52, 0, 0xd8cfc0));
        g.add(furnCyl(0.012, 0.012, 0.2, 0, 0.54, 0, 0xb9b0a0));
        g.add(furnCyl(0.088, 0.115, 0.16, 0, 0.7, 0, 0xf2e8d8, { rough: 0.9 }));
      });
    });
    const dw = Math.min(1.3, d * 0.4);
    // 卧室改成矮斗柜（不是顶天衣柜）：1.9m 高柜在这个俯视机位里就是一块方碑，必然挡床。
    // 放左墙、抽屉面朝 +x——机位在右前方，靠右墙的柜子只能看到背板
    furnPiece(group, 'dresser', X0 + 0.23 + gap, Z1 - dw / 2 - 0.3, (g) => {
      const dh = 1.02;
      [-1, 1].forEach((sx) => {
        [-1, 1].forEach((sz) => {
          g.add(furnCyl(0.018, 0.022, 0.1, sx * (0.19), 0, sz * (dw / 2 - 0.08), 0x6f5a44));
        });
      });
      g.add(furnBox(0.44, dh - 0.14, dw, 0, 0.1, 0, 0xb99f82, { r: 0.018, rough: 0.62 }));
      g.add(furnBox(0.47, 0.035, dw + 0.03, 0, dh - 0.05, 0, 0xd9cbb6, { r: 0.01, rough: 0.5 })); // 台面外挑
      // 三层抽屉面板 + 圆把手，正面朝房间内侧（+x）
      [0.24, 0.5, 0.76].forEach((y) => {
        g.add(furnBox(0.02, 0.2, dw - 0.08, 0.232, y, 0, 0xe6dbc9, { r: 0.008, rough: 0.55 }));
        g.add(furnBall(0.019, 0.248, y, dw * 0.28, 0xa9a096, { metal: 0.4, rough: 0.35 }));
        g.add(furnBall(0.019, 0.248, y, -dw * 0.28, 0xa9a096, { metal: 0.4, rough: 0.35 }));
      });
      // 台面摆件：小托盘 + 一摞书
      g.add(furnCyl(0.11, 0.11, 0.022, 0.02, dh - 0.03, dw * 0.26, 0xcbb9a2, { seg: 16 }));
      g.add(furnBox(0.2, 0.035, 0.14, 0.02, dh - 0.03, -dw * 0.26, 0x8c6f57, { r: 0.006 }));
      g.add(furnBox(0.18, 0.03, 0.13, 0.02, dh - 0.0, -dw * 0.26, 0xcf8f68, { r: 0.006 }));
    });

  } else if (type === 'kitchen') {
    // L 形操作台：后墙一段 + 左墙一段，灶在后墙那段上，吊柜挂在后墙上方
    const cD = 0.6;
    const backW = Math.max(1.2, w - 0.6);
    const lift = 0.06; // 踢脚：柜体离地一道缝，橱柜才不像一块石头墩子
    furnPiece(group, 'counter-back', 0, Z0 + cD / 2 + gap, (g) => {
      // 柜体（下柜）比台面窄一圈，台面外挑，正对视线时能看到那条厚度
      g.add(furnBox(backW - 0.02, 0.9 - lift - 0.045, cD - 0.06, 0, lift, 0, 0xdcd7cc, { r: 0.012 }));
      g.add(furnBox(backW, 0.045, cD, 0, 0.9 - 0.045, 0, 0xecebe6, { r: 0.012, rough: 0.4 }));
      g.add(furnBox(backW - 0.04, 0.08, 0.02, 0, 0, 0.0, 0xb9b6ae, { r: 0.006 })); // 踢脚板
      // 柜门缝 + 竖把手
      [-1, 0, 1].forEach((s) => {
        g.add(furnBox(0.006, 0.72, 0.008, s * backW * 0.28, 0.1, cD / 2 - 0.03, 0xc9c5be, { r: 0.002, rough: 0.8 }));
      });
      [-1, 1].forEach((s) => {
        g.add(furnCyl(0.009, 0.009, 0.26, s * 0.055, 0.28, cD / 2 - 0.012, 0xa8a49c, { metal: 0.5, rough: 0.35 }));
      });
    });
    furnPiece(group, 'counter-left', X0 + cD / 2 + gap, 0, (g) => {
      const cd = Math.max(0.8, d - 1.2);
      g.add(furnBox(cD - 0.06, 0.9 - lift - 0.045, cd - 0.02, 0, lift, 0, 0xe8e5de, { r: 0.012 }));
      g.add(furnBox(cD, 0.045, cd, 0, 0.9 - 0.045, 0, 0xdedbd2, { r: 0.012, rough: 0.42 }));
      g.add(furnBox(0.02, 0.08, cd - 0.04, -cD / 2 + 0.02, 0, 0, 0xb9b6ae, { r: 0.006 }));
    });
    furnPiece(group, 'hob', -backW * 0.2, Z0 + cD / 2 + gap, (g) => {
      // 黑晶玻璃灶面 + 两个锅圈 + 旋钮，平铺在台面上
      g.add(furnBox(0.58, 0.012, 0.46, 0, 0.9, 0, 0x24262b, { r: 0.008, rough: 0.18, metal: 0.2 }));
      [-0.13, 0.13].forEach((sx) => {
        g.add(furnCyl(0.085, 0.085, 0.006, sx, 0.912, -0.05, 0x4a4e54, { seg: 20 }));
        g.add(furnCyl(0.05, 0.05, 0.008, sx, 0.914, -0.05, 0x2c3036, { seg: 18 }));
      });
      [-0.16, 0, 0.16].forEach((sx) => {
        g.add(furnCyl(0.014, 0.014, 0.014, sx, 0.912, 0.17, 0x6c727a, { seg: 12 }));
      });
    });
    furnPiece(group, 'cabinet', 0, Z0 + 0.24, (g) => {
      // 吊柜：柜体 + 门板缝 + 底部灯槽
      const cw = Math.min(1.7, w * 0.55);
      g.add(furnBox(cw, 0.62, 0.34, 0, 1.46, 0, 0xeceae4, { r: 0.014 }));
      [-1, 0, 1].forEach((s) => {
        g.add(furnBox(0.006, 0.52, 0.008, s * cw * 0.3, 1.5, 0.172, 0xc9c5be, { r: 0.002, rough: 0.8 }));
      });
      g.add(furnBox(cw - 0.08, 0.012, 0.3, 0, 1.45, 0, 0xd6d2c9, { r: 0.006 }));
    });

  } else if (type === 'bath' || type === 'bathroom') {
    // 马桶靠右墙、洗手台靠后墙、淋浴区占前右角
    furnPiece(group, 'wc', X1 - 0.36 - gap, Z0 + 0.62, (g) => {
      // 白瓷：底座收窄、圈口做椭圆、水箱带盖——一眼能认出是马桶
      g.add(furnCyl(0.12, 0.1, 0.36, 0, 0, 0.02, 0xf4f2ee, { seg: 18, rough: 0.3 }));
      g.add(furnBox(0.34, 0.2, 0.44, 0, 0.3, 0.02, 0xf4f2ee, { r: 0.06, rough: 0.28 }));
      g.add(furnBox(0.36, 0.16, 0.46, 0, 0.4, 0.02, 0xfaf8f5, { r: 0.09, rough: 0.26 }));
      g.add(furnBox(0.36, 0.04, 0.44, 0, 0.5, 0.02, 0xf2efea, { r: 0.1, rough: 0.24 })); // 座圈
      g.add(furnBox(0.38, 0.5, 0.18, 0, 0.2, -0.24, 0xf4f2ee, { r: 0.05, rough: 0.3 })); // 水箱
      g.add(furnBox(0.4, 0.035, 0.2, 0, 0.7, -0.24, 0xf7f5f1, { r: 0.02, rough: 0.3 }));
      g.add(furnCyl(0.02, 0.02, 0.014, 0.12, 0.7, -0.24, 0xb9bec2, { seg: 12 })); // 冲水钮
    });
    furnPiece(group, 'sink', X0 + 0.58, Z0 + 0.3 + gap, (g) => {
      const vw = Math.min(0.9, w * 0.55);
      // 浴室柜（悬空 12 cm）+ 外挑台面 + 圆形台盆 + 龙头
      g.add(furnBox(vw - 0.04, 0.66, 0.44, 0, 0.12, 0, 0xece9e3, { r: 0.016 }));
      g.add(furnBox(vw, 0.04, 0.48, 0, 0.78, 0, 0xe4e1da, { r: 0.012, rough: 0.35 }));
      g.add(furnBox(0.006, 0.56, 0.008, 0, 0.16, 0.222, 0xc9c5be, { r: 0.002, rough: 0.8 }));
      g.add(furnCyl(0.15, 0.13, 0.08, 0, 0.78, 0.02, 0xfbfaf7, { seg: 20, rough: 0.26 }));
      g.add(furnCyl(0.12, 0.12, 0.012, 0, 0.83, 0.02, 0xe8e5df, { seg: 20 }));
      g.add(furnCyl(0.016, 0.02, 0.16, 0, 0.82, -0.16, 0xb9bec2, { metal: 0.7, rough: 0.25 }));
      g.add(furnCyl(0.013, 0.013, 0.11, 0, 0.96, -0.11, 0xb9bec2, { rx: Math.PI / 2, metal: 0.7, rough: 0.25 }));
    });
    furnPiece(group, 'shower', X1 - 0.75, Z1 - 0.75, (g) => {
      // 淋浴区：挡水条 + 两片带框玻璃 + 顶喷，否则整块平板看不出是淋浴房
      g.add(furnBox(0.94, 0.05, 0.94, 0, 0, 0, 0xf0eeea, { r: 0.015, rough: 0.4 }));
      g.add(furnBox(0.86, 0.012, 0.86, 0, 0.048, 0, 0xe0ddd6, { r: 0.015, rough: 0.55 }));
      // 四周挡水条：细长条，四条围一圈
      [[0.94, 0.06, 0.03, 0, 0.05, -0.455], [0.94, 0.06, 0.03, 0, 0.05, 0.455],
        [0.03, 0.06, 0.94, -0.455, 0.05, 0], [0.03, 0.06, 0.94, 0.455, 0.05, 0]].forEach(([w2, h2, d2, x2, y2, z2]) => {
        g.add(furnBox(w2, h2, d2, x2, y2, z2, 0xe8e5de, { r: 0.012, rough: 0.45 }));
      });
      const glass = std(0xbfd8dd, { roughness: 0.08, metalness: 0.0, transparent: true, opacity: 0.26 });
      const g1 = new THREE.Mesh(new THREE.BoxGeometry(0.94, 1.85, 0.012), glass);
      g1.position.set(0, 1.0, -0.47);
      g1.castShadow = false;
      g.add(g1);
      const g2 = new THREE.Mesh(new THREE.BoxGeometry(0.012, 1.85, 0.94), glass);
      g2.position.set(-0.47, 1.0, 0);
      g2.castShadow = false;
      g.add(g2);
      // 玻璃上沿的金属压条：没有这圈线，暗场里玻璃基本看不见
      g.add(furnBox(0.94, 0.022, 0.022, 0, 1.92, -0.47, 0xb8bec2, { r: 0.006, metal: 0.6, rough: 0.3 }));
      g.add(furnBox(0.022, 0.022, 0.94, -0.47, 1.92, 0, 0xb8bec2, { r: 0.006, metal: 0.6, rough: 0.3 }));
      // 顶喷 + 竖管 + 混水阀
      g.add(furnCyl(0.08, 0.08, 0.018, 0.26, 2.02, -0.3, 0xc8ccd0, { seg: 18, metal: 0.6, rough: 0.28 }));
      g.add(furnCyl(0.013, 0.013, 0.62, 0.26, 1.42, -0.42, 0xc8ccd0, { metal: 0.6, rough: 0.3 }));
      g.add(furnCyl(0.013, 0.013, 0.16, 0.26, 2.02, -0.37, 0xc8ccd0, { rx: Math.PI / 2, metal: 0.6, rough: 0.3 }));
      g.add(furnCyl(0.05, 0.05, 0.06, 0.26, 1.1, -0.42, 0xc8ccd0, { rx: Math.PI / 2, seg: 14, metal: 0.6, rough: 0.3 }));
    });

  } else if (type === 'dining') {
    // 餐桌 + 四把椅子，椅子朝桌子摆
    furnPiece(group, 'table', 0, 0, (g) => {
      const tw = 1.4;
      const td = 0.88;
      g.add(furnBox(tw, 0.045, td, 0, 0.735, 0, 0xb08c62, { r: 0.04, rough: 0.5 })); // 桌面（圆角）
      g.add(furnBox(tw - 0.22, 0.07, td - 0.22, 0, 0.66, 0, 0x9a7a55, { r: 0.02 })); // 裙板
      // 桌腿做锥形，往里收一点，比四根直柱稳当得多
      [-1, 1].forEach((sx) => {
        [-1, 1].forEach((sz) => {
          g.add(furnCyl(0.028, 0.038, 0.735, sx * (tw / 2 - 0.11), 0, sz * (td / 2 - 0.1), 0x9a7a55));
        });
      });
      // 桌面中线摆一个果盘 + 两支小花，空桌面最容易看成一块板
      g.add(furnCyl(0.135, 0.1, 0.075, 0, 0.78, 0, 0xcfc9bd, { seg: 20, rough: 0.45 }));
      g.add(furnBall(0.035, 0.03, 0.86, 0.02, 0xc9705a));
      g.add(furnBall(0.032, -0.05, 0.86, -0.03, 0xd8a24e));
      g.add(furnCyl(0.026, 0.034, 0.14, 0.34, 0.78, 0.12, 0xb9c2c6, { seg: 14, rough: 0.35 }));
      g.add(furnBall(0.05, 0.34, 0.96, 0.12, 0x77836f));
      g.add(furnBall(0.04, 0.38, 1.0, 0.08, 0x8d9a80));
    });
    // 餐桌下的地毯：一块压暗的矩形，家具才有"落在地上"的感觉
    furnPiece(group, 'rug', 0, 0, (g) => {
      g.add(furnBox(2.15, 0.01, 1.55, 0, 0, 0, 0x6f6a62, { r: 0.05, rough: 1 }));
    });
    [
      ['chair1', -0.42, -0.86, 0],
      ['chair2', 0.42, -0.86, 0],
      ['chair3', -0.42, 0.86, 180],
      ['chair4', 0.42, 0.86, 180],
    ].forEach(([key, cx, cz, rot]) => {
      furnPiece(group, key, cx, cz, (g) => {
        if (rot) g.rotation.y = (rot * Math.PI) / 180;
        // 坐面 + 微后仰的靠背 + 四条细腿
        g.add(furnBox(0.46, 0.06, 0.44, 0, 0.44, 0, 0xb08c62, { r: 0.05, rough: 0.55 }));
        g.add(furnBox(0.44, 0.42, 0.05, 0, 0.5, -0.19, 0xa9825a, { r: 0.045, rx: 0.1, rough: 0.5 }));
        g.add(furnBox(0.4, 0.03, 0.05, 0, 0.42, -0.18, 0x9a7a55, { r: 0.012 })); // 横撑
        [-1, 1].forEach((sx) => {
          [-1, 1].forEach((sz) => {
            g.add(furnCyl(0.017, 0.022, 0.44, sx * 0.18, 0, sz * 0.18, 0x9a7a55));
          });
        });
      });
    });

  } else if (type === 'study') {
    // 书桌靠前墙、椅子面向书桌、书架靠左墙
    furnPiece(group, 'desk', 0, Z1 - 0.34 - gap, (g) => {
      const dw = Math.min(1.4, w * 0.65);
      g.add(furnBox(dw, 0.045, 0.64, 0, 0.735, 0, 0xb08c62, { r: 0.03, rough: 0.5 }));
      // 两侧板式支撑 + 背板，比两根方腿更像成品书桌
      [-1, 1].forEach((s) => {
        g.add(furnBox(0.035, 0.735, 0.58, s * (dw / 2 - 0.06), 0, 0, 0x9a7a55, { r: 0.012 }));
      });
      g.add(furnBox(dw - 0.16, 0.3, 0.03, 0, 0.42, -0.26, 0x9a7a55, { r: 0.01 }));
      // 笔记本：薄屏 + 键盘面，让桌面不是一块空板
      g.add(furnBox(0.34, 0.012, 0.24, 0.05, 0.78, 0.02, 0x3a4048, { r: 0.008, metal: 0.3 }));
      g.add(furnBox(0.34, 0.22, 0.012, 0.05, 0.79, -0.1, 0x2e343c, { r: 0.006, rx: -0.2, metal: 0.3 }));
    });
    furnPiece(group, 'chair', 0, Z1 - 1.05, (g) => {
      // 办公椅：坐垫 + 靠背 + 气杆 + 五星脚
      g.add(furnBox(0.48, 0.08, 0.46, 0, 0.42, 0, 0x5a6670, { r: 0.06, rough: 0.7 }));
      g.add(furnBox(0.44, 0.46, 0.07, 0, 0.48, -0.2, 0x4e5a64, { r: 0.05, rx: 0.12, rough: 0.7 }));
      g.add(furnCyl(0.03, 0.03, 0.34, 0, 0.08, 0, 0x3d454c, { metal: 0.4, rough: 0.4 }));
      [-0.02, 0.02].forEach((dy) => {
        g.add(furnCyl(0.032, 0.032, 0.02, 0, 0.3 + dy, 0, 0x2f353b, { metal: 0.4 }));
      });
      g.add(furnCyl(0.24, 0.26, 0.035, 0, 0.05, 0, 0x3d454c, { seg: 20, metal: 0.4, rough: 0.45 }));
      for (let i = 0; i < 5; i += 1) {
        const a = (i / 5) * Math.PI * 2;
        g.add(
          furnCyl(0.018, 0.024, 0.05, Math.sin(a) * 0.2, 0.02, Math.cos(a) * 0.2, 0x2f353b, { seg: 8 })
        );
      }
    });
    furnPiece(group, 'shelf', X0 + 0.2 + gap, Z0 + 0.85, (g) => {
      const sl = 1.15;
      // 书架：立板 + 层板 + 几摞书
      g.add(furnBox(0.36, 1.62, 0.035, 0, 0.02, -sl / 2, 0xeceae4, { r: 0.008 }));
      g.add(furnBox(0.36, 1.62, 0.035, 0, 0.02, sl / 2, 0xeceae4, { r: 0.008 }));
      g.add(furnBox(0.36, 0.03, sl, 0, 1.61, 0, 0xf6f4ef, { r: 0.008 }));
      [0.02, 0.4, 0.78, 1.16].forEach((sy) => {
        g.add(furnBox(0.34, 0.028, sl - 0.05, 0, sy, 0, 0xd9d5cd, { r: 0.006 }));
      });
      const books = [
        [0.055, 0.22, 0x8c6f4e, -0.32, 0.42],
        [0.045, 0.2, 0x6d7f8c, -0.2, 0.42],
        [0.06, 0.24, 0x9c7a5a, 0.28, 0.8],
        [0.05, 0.19, 0x7a6a8c, 0.4, 0.8],
      ];
      books.forEach(([t, hh, col, bz, by]) => {
        g.add(furnBox(0.2, hh, t, 0, by, bz, col, { r: 0.004, rough: 0.75 }));
      });
    });

  } else if (type === 'balcony') {
    // 洗衣机 + 晾衣杆
    furnPiece(group, 'washer', X0 + 0.4 + gap, Z0 + 0.4 + gap, (g) => {
      g.rotation.y = Math.PI / 2; // 舱门朝房间里侧，靠墙那面只剩柜体
      // 滚筒机：机身圆角、舱门是圆的（圆环 + 深色玻璃），顶板单独一层
      g.add(furnBox(0.62, 0.82, 0.62, 0, 0.02, 0, 0xf0eeea, { r: 0.03, rough: 0.5 }));
      g.add(furnBox(0.64, 0.035, 0.64, 0, 0.84, 0, 0xe4e1da, { r: 0.012, rough: 0.4 }));
      g.add(furnCyl(0.19, 0.19, 0.02, 0, 0.42, 0.31, 0xd3d0c9, { seg: 22, rx: Math.PI / 2, rough: 0.35 }));
      g.add(furnCyl(0.155, 0.155, 0.03, 0, 0.42, 0.325, 0x7d8891, { seg: 22, rx: Math.PI / 2, rough: 0.15, metal: 0.3 }));
      g.add(furnCyl(0.115, 0.115, 0.02, 0, 0.42, 0.335, 0x36414a, { seg: 22, rx: Math.PI / 2, rough: 0.2 }));
      g.add(furnCyl(0.028, 0.028, 0.02, 0.24, 0.86, 0.24, 0x9aa4ab, { seg: 12 })); // 旋钮
      g.add(furnBox(0.12, 0.05, 0.012, 0.24, 0.9, 0.3, 0x5b6a74, { r: 0.004 })); // 面板
    });
    furnPiece(group, 'rack', 0, Z1 - 0.3, (g) => {
      g.add(furnLine([[-w / 2 + 0.3, 1.5, 0], [w / 2 - 0.3, 1.5, 0]], 0xb9bec2, 0.85));
      g.add(furnLine([[-w / 2 + 0.3, 1.5, 0], [-w / 2 + 0.3, 0, 0]], 0xb9bec2, 0.5));
      g.add(furnLine([[w / 2 - 0.3, 1.5, 0], [w / 2 - 0.3, 0, 0]], 0xb9bec2, 0.5));
    });

  } else if (type === 'storage') {
    // 储物间：两侧各一组通顶柜，靠里一个三层货架，地上两个纸箱
    [-1, 1].forEach((sx) => {
      furnPiece(group, sx < 0 ? 'cab-l' : 'cab-r', sx * (X1 - 0.3 - gap), 0, (g) => {
        const cw = 0.42;
        const ch = 2.05;
        const cd = Math.min(1.9, d - 0.5);
        g.add(furnBox(cw, ch, cd, 0, 0.01, 0, 0xb3aa9c, { r: 0.01, rough: 0.72 }));
        g.add(furnBox(cw + 0.03, 0.03, cd + 0.02, 0, ch, 0, 0xa79e90, { r: 0.008, rough: 0.6 }));
        const doors = Math.max(2, Math.round(cd / 0.5));
        for (let i = 0; i < doors; i += 1) {
          const zz = -cd / 2 + (i + 0.5) * (cd / doors);
          g.add(furnBox(0.012, ch * 0.9, 0.012, sx * (cw / 2 + 0.004), ch * 0.05, zz, 0xa09889, { r: 0.002 }));
          g.add(furnCyl(0.009, 0.009, 0.11, sx * (cw / 2 + 0.022), ch * 0.56, zz, 0x9a9384, { seg: 8, rough: 0.4, metal: 0.2 }));
        }
      });
    });
    furnPiece(group, 'shelf', 0, Z1 - 0.34 - gap, (g) => {
      const sw = Math.min(1.5, w * 0.55);
      const sh = 1.62;
      const sd = 0.36;
      [-1, 1].forEach((sx) => {
        [-1, 1].forEach((sz) => {
          g.add(furnCyl(0.016, 0.018, sh, sx * (sw / 2 - 0.04), 0, sz * (sd / 2 - 0.03), 0x9aa1a6, { seg: 10, rough: 0.35, metal: 0.5 }));
        });
      });
      [0.42, 0.94, 1.44].forEach((by, idx) => {
        g.add(furnTop(sw, 0.03, sd, 0, by, 0, 0xaba294, 0xb3aa9c, { r: 0.008 }));
        const bw = 0.26 - idx * 0.04;
        [-1, 1].forEach((sx) => {
          g.add(furnBox(bw, 0.16 - idx * 0.02, 0.24, sx * (sw / 4), by + 0.02, 0, 0xa89a83, { r: 0.006, rough: 0.8 }));
        });
      });
    });
    furnPiece(group, 'cartons', X0 + 0.9, Z1 - 0.62 - gap, (g) => {
      g.add(furnBox(0.34, 0.28, 0.32, 0, 0.02, 0, 0xb59973, { r: 0.004, rough: 0.85 }));
      g.add(furnBox(0.34, 0.02, 0.06, 0, 0.29, 0, 0x9d7f5c, { r: 0.002, rough: 0.85 }));
      g.add(furnBox(0.28, 0.22, 0.26, 0.06, 0.32, -0.02, 0xab8f68, { r: 0.004, rough: 0.85 }));
    });

  } else {
    // 其他房型：一条矮柜兜底，免得太空
    furnPiece(group, 'low', 0, Z1 - 0.26 - gap, (g) => {
      const lw = Math.min(1.2, w * 0.5);
      g.add(furnTop(lw, 0.84, 0.36, 0, 0.06, 0, 0xeceae4, 0xf6f4ef, { r: 0.014 }));
      [-1, 1].forEach((sx) => {
        [-1, 1].forEach((sz) => {
          g.add(furnCyl(0.018, 0.022, 0.06, sx * (lw / 2 - 0.08), 0, sz * 0.13, 0x6f5a44));
        });
      });
    });
  }

  // 用户拖过的家具：按保存的相对位置还原
  const saved = room.furn || {};
  group.children.forEach((piece) => {
    const o = saved[piece.userData.fkey];
    if (!o) return;
    piece.position.set(Number(o.x) || 0, 0, Number(o.z) || 0);
    piece.rotation.y = ((Number(o.rot) || 0) * Math.PI) / 180;
  });

  return group;
}

/* ---------------- 中英文 ----------------
   HA 的语言是运行时才知道的（hass.language），面板文案又是拼字符串拼出来的，
   所以不做编译期模板：留一张「中文片段 → 英文」表，渲染完把文本节点过一遍。
   好处是新增的中文文案漏翻时最多显示中文，不会把界面搞坏。 */
const LANG_KEY = 'hdl_link_lang';
const EN_PHRASES = [
  ['中文', 'Chinese'],
  ['户型文件 · 不含设备', 'Layout file · rooms only'],
  ['只看已命名', 'Named only'],
  ['这一层都是网关自动编号的通道 · 点右上', 'This floor is all gateway channels · use'],
  ['新房间已加在最右侧 · 按住可拖到想要的位置', 'New room added on the right · drag to place it'],
  ['户型已导入 · 设备已按房间名重新分房', 'Layout imported · devices matched by room name'],
  ['这一层还没有设备 · 右侧', 'No devices on this floor · use'],
  ['网关离线 · 只能看状态，控制要等网关回来', 'Gateway offline · read-only until it is back'],
  ['已命名设备为 0 · 点右上', 'No named devices yet · use'],
  ['再点一次确认删除', 'Click again to delete'],
  ['再点一次移出', 'Click again to remove'],
  ['再点一次把', 'Click again to remove'],
  ['按户型把设备摆进 3D 空间，拖一拖就能调整位置', 'Drop devices into the 3D space by layout, drag to adjust'],
  ['个设备，可在设备库重新摆放', ' devices moved back to the library'],
  ['一个房间 · 按住可拖到想要的位置', ' room · drag to place it'],
  ['只显示已命名设备 · 隐去', 'Named devices only · hiding'],
  ['显示全部设备 · 共', 'Show all devices ·'],
  ['这一层还没有设备', 'No devices on this floor'],
  ['这一层还没有房间', 'No rooms on this floor'],
  ['这个房间没有设备', 'No devices in this room'],
  ['这一层还没有设备', 'No devices on this floor'],
  ['松手保存家具位置', 'release to save furniture'],
  ['松手放到这里的房间', 'Drop here to place in a room'],
  ['没落在房间里 · 拖到某个房间的地面上', 'Missed the room · drop it on a room floor'],
  ['删除房间 · 设备退回设备库', 'Delete room · devices return to library'],
  ['移出房间内所有设备 · 退回设备库', 'Remove all devices in this room'],
  ['已下发，等设备回状态', 'sent, waiting for state'],
  ['网关离线 · 只做设计', 'Gateway offline · design only'],
  ['网关离线，现在只改位置', 'gateway offline, position only'],
  ['未响应 · 检查网关连接', 'no response · check gateway'],
  ['切换楼层失败：', 'Floor switch failed: '],
  ['读取空间失败：', 'Failed to read space: '],
  ['保存家具失败：', 'Failed to save furniture: '],
  ['创建房间失败：', 'Failed to create room: '],
  ['删除失败：', 'Delete failed: '],
  ['保存失败：', 'Save failed: '],
  ['移出失败：', 'Remove failed: '],
  ['落位失败：', 'Placement failed: '],
  ['切换失败：', 'Switch failed: '],
  ['套用失败：', 'Apply failed: '],
  ['导入失败：', 'Import failed: '],
  ['导出失败：', 'Export failed: '],
  ['操作失败：', 'Action failed: '],
  ['控制失败：', 'Control failed: '],
  ['加房间失败：', 'Add room failed: '],
  ['拖设备/家具/房间改位置 · 拖空白平移图纸', 'Drag devices/furniture/rooms to move · drag blank to pan'],
  ['拖设备/家具/房间改位置 · 右键拖平移 · 滚轮缩放', 'Drag devices/furniture/rooms to move · right-drag to pan · wheel to zoom'],
  ['拖设备/家具改位置 · 按住房名拖 = 搬整间房（或 Alt+拖）· 右键拖平移 · 滚轮缩放', 'Drag devices/furniture to move · drag the room name to move a whole room (or Alt-drag) · right-drag to pan · wheel to zoom'],
  ['位置 X', 'Pos X'],
  ['位置 Z', 'Pos Z'],
  ['点家具或墙 = 绕它转 · 拖房子外地板平移 · 点空地回全景', 'Click furniture or a wall to orbit it · drag outside to pan · click empty space to reset'],
  ['拖 = 转视角 · 右键或 Shift 拖 = 平移 · 滚轮缩放 · 点家具/墙绕它转', 'Drag to orbit · right-drag or Shift-drag to pan · wheel to zoom · click furniture or a wall to orbit it'],
  ['拖空白处转视角', 'Drag blank space to orbit'],
  ['拖房子转视角 · 拖房子外的地板平移', 'Drag the house to orbit · drag the floor outside to pan'],
  ['点家具或墙 = 绕它转 · 拖房子外地板平移 · 点空地回全景', 'Click furniture or a wall to orbit it · drag outside to pan · click empty space to reset'],
  ['拖空白处平移', 'Drag blank space to pan'],
  ['拖空白处平移视角', 'Drag blank space to pan'],
  ['空间视图已加载', 'Space loaded'],
  ['点房间里的位置放下去', 'click a spot in the room to place it'],
  ['点一下切换：吸顶灯 / 壁灯', 'click to switch: ceiling / wall light'],
  ['里常驻显示设备名（悬停仍会高亮）', 'always show device names (hover still highlights)'],
  ['里只有悬停或选中设备时才显示名字', 'show names only on hover or selection'],
  ['把「', '「'],
  ['」里的', '」 '],
  ['个设备退回设备库', ' devices back to the library'],
  ['已移出', 'removed '],
  ['已保存', 'saved'],
  ['位置已保存', ' position saved'],
  ['正在读取空间…', 'Reading space…'],
  ['正在读取…', 'Loading…'],
  ['正在下发…', 'sending…'],
  ['正在动作', 'moving'],
  ['正在开', 'opening'],
  ['正在关', 'closing'],
  ['已新增一层', 'Floor added'],
  ['已切到霓虹外观', 'Neon appearance applied'],
  ['已切到白昼外观', 'Daylight appearance applied'],
  ['已删除', 'deleted '],
  ['已切换到', 'switched to '],
  ['已选', 'Selected '],
  ['已套用', 'Applied '],
  ['已导出', 'Exported '],
  ['个房间（不含设备信息）', ' rooms (geometry only)'],
  ['个房间', ' rooms'],
  ['间房 ·', ' rooms ·'],
  ['个房间 ·', ' rooms ·'],
  ['个已命名 /', ' named /'],
  ['个设备已摆进房间', ' devices placed'],
  ['3D 整宅 · 拖 = 转整栋 · 右键或 Shift 拖 = 平移 · 滚轮缩放 · 点房间/设备看详情', '3D whole house · drag to orbit the building · right-drag or Shift-drag to pan · wheel to zoom · click a room or device for details'],
  ['整宅总览 · 点房间看详情 · 切回楼层可编辑', 'Whole-house plan · click a room for details · switch to a floor to edit'],
  ['3D 整宅', '3D whole house'],
  ['台设备已摆进房间', ' devices placed'],
  ['个设备', ' devices'],
  ['至少要留一个房间', 'Keep at least one room'],
  ['新房间', 'New room'],
  ['家 具', 'furniture'],
  ['家具位置已保存', 'furniture position saved'],
  ['房间位置已保存', 'room position saved'],
  ['房间已更新', 'room updated'],
  ['没有匹配的设备', 'No matching devices'],
  ['没有取到户型', 'No layout received'],
  ['没有可放置的设备', 'No devices to place'],
  ['文件不是合法 JSON', 'Not a valid JSON file'],
  ['拖到想要的位置', 'drag to place'],
  ['按住可拖到想要的位置', 'drag to place it'],
  ['设备已退回设备库', 'Device returned to library'],
  ['先把这盏灯放进房间', 'Place this light in a room first'],
  ['这类设备只能看状态，没有可下发的动作', 'Read-only device, no actions available'],
  ['全部', 'All'],
  ['看所有设备', 'All devices'],
  ['只看已命名', 'Named only'],
  ['显示所有通道', 'Show all channels'],
  ['显示全部设备 · 共', 'Show all devices ·'],
  ['就绪', 'Ready'],
  ['收起', 'Collapse'],
  ['展开', 'Expand'],
  ['保存', 'Save'],
  ['取消', 'Cancel'],
  ['删除', 'Delete'],
  ['关闭', 'Close'],
  ['打开', 'Open'],
  ['开灯', 'On'],
  ['关灯', 'Off'],
  ['上锁', 'Lock'],
  ['开锁', 'Unlock'],
  ['已上锁', 'Locked'],
  ['未上锁', 'Unlocked'],
  ['启动', 'Start'],
  ['停止', 'Stop'],
  ['已启动', 'Started'],
  ['已停止', 'Stopped'],
  ['静音', 'Mute'],
  ['暖光', 'Warm'],
  ['自动', 'Auto'],
  ['自定义', 'Custom'],
  ['设定', 'Set'],
  ['状态', 'State'],
  ['类型', 'Type'],
  ['名称', 'Name'],
  ['亮度', 'Brightness'],
  ['色温', 'Color temp'],
  ['风速', 'Fan speed'],
  ['模式', 'Mode'],
  ['档位', 'Level'],
  ['开度', 'Position'],
  ['室温', 'Room temp'],
  ['温度', 'Temperature'],
  ['送风', 'Fan'],
  ['制冷', 'Cool'],
  ['制热', 'Heat'],
  ['除湿', 'Dry'],
  ['低', 'Low'],
  ['中', 'Mid'],
  ['高', 'High'],
  ['强', 'High'],
  ['灯光', 'Lighting'],
  ['场景', 'Scene'],
  ['场景按键', 'Scene key'],
  ['窗帘', 'Curtain'],
  ['传感器', 'Sensor'],
  ['影音', 'Media'],
  ['空调 / 地暖', 'HVAC / floor heat'],
  ['新风 / 风扇', 'Fresh air / fan'],
  ['地暖', 'Floor heat'],
  ['服务灯', 'Service light'],
  ['通用开关号', 'Generic relay'],
  ['通道', 'Channel'],
  ['回路', 'Circuit'],
  ['按键', 'Key'],
  ['按钮', 'Button'],
  ['卡住了', 'Stuck'],
  ['已开', 'on'],
  ['已关', 'off'],
  ['已关闭', 'Closed'],
  ['已打开', 'Opened'],
  ['已切换', 'switched'],
  ['开关与通道', 'Relays & channels'],
  ['开关号', 'Relay no.'],
  ['房间', 'Rooms'],
  ['设备库', 'Device library'],
  ['设备', 'Devices'],
  ['户型', 'Layout'],
  ['层数', 'Floors'],
  ['外观', 'Appearance'],
  ['语言', 'Language'],
  ['平面布局', 'Plan layout'],
  ['平面', 'Plan'],
  ['已命名', 'Named'],
  ['名字', 'Names'],
  ['空间视图', 'Space'],
  ['空间', 'Space'],
  ['主卧', 'Master bedroom'],
  ['次卧', 'Second bedroom'],
  ['卧室', 'Bedroom'],
  ['客厅', 'Living room'],
  ['餐厅', 'Dining'],
  ['书房', 'Study'],
  ['厨房', 'Kitchen'],
  ['卫生间', 'Bathroom'],
  ['阳台', 'Balcony'],
  ['储物间', 'Storage room'],
  ['过道', 'Hallway'],
  ['其他', 'Other'],
  ['全部房间', 'All rooms'],
  ['新房间', 'New room'],
  ['＋ 新房间', '+ New room'],
  ['＋ 加一层', '+ Add floor'],
  ['加一层', 'Add floor'],
  ['搜索设备名', 'Search devices'],
  ['搜索房间', 'Search rooms'],
  ['霓虹 · 冷光', 'Neon · Cool'],
  ['白昼 · 跟随钟点', 'Daylight · follows the hour'],
  ['近黑底 + 青色描边，灯一开就发光', 'Near-black with cyan edges, glows with the lights'],
  ['玻璃随天亮天黑换明暗，偏写实', 'Glass dims with daylight, more lifelike'],
  ['户型文件 · 不含设备', 'Layout file · rooms only'],
  ['只含房间几何与家具，不含设备', 'Room geometry and furniture only'],
  ['导入 JSON', 'Import JSON'],
  ['导出 JSON', 'Export JSON'],
  ['替换当前户型，设备按房间名接回', 'Replaces the layout, devices re-matched by room name'],
  ['挂到墙上', 'Wall mount'],
  ['改回吸顶', 'Back to ceiling'],
  ['吸顶', 'Ceiling'],
  ['壁灯', 'Wall light'],
  ['拖动可改位置', 'drag to move'],
  ['松手保存', 'release to save'],
  ['已套用户型', 'Applied layout'],
  ['一房一厅', '1 bed · 1 living'],
  ['两房一厅', '2 bed · 1 living'],
  ['三房两厅', '3 bed · 2 living'],
  ['全部设备', 'All devices'],
  ['待摆放', 'Unplaced'],
  ['已摆放', 'Placed'],
  ['客厅空间', 'Living space'],
];
const EN_ATTRS = { placeholder: true, title: true, 'aria-label': true };
// 长的短语必须先匹配：「搜索设备名」要抢在「设备」前面，不然会被拆成两段翻
const EN_SORTED = EN_PHRASES.slice().sort((a, b) => b[0].length - a[0].length);
function pickLang(hass) {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch (_e) {
    /* 隐私模式下 localStorage 会抛，退回浏览器语言 */
  }
  const code = String(hass?.locale?.language || hass?.language || navigator.language || 'zh').toLowerCase();
  return code.startsWith('zh') ? 'zh' : 'en';
}
function translateText(s, names) {
  if (!s || !/[\u4e00-\u9fa5]/.test(s)) return s;
  let out = s;
  // 设备名先占位：名字里含词表词汇时，整名翻掉会变成半中半英的乱码
  const bag = [];
  if (names && names.length) {
    for (let i = 0; i < names.length; i += 1) {
      const n = names[i];
      if (n && n.length > 1 && out.indexOf(n) >= 0) {
        out = out.split(n).join(`\u0000${bag.length}\u0000`);
        bag.push(n);
      }
    }
  }
  for (let i = 0; i < EN_SORTED.length; i += 1) {
    const [zh, en] = EN_SORTED[i];
    if (out.indexOf(zh) >= 0) out = out.split(zh).join(en);
  }
  // 纯数字 + 量词的部分短语表管不到，用规则收一下（层号、还有几个、台数）
  out = out
    .replace(/(^|[^A-Za-z])(\d+)\s*层/g, (m, p, n) => `${p}F${n}`)
    .replace(/还有\s*(\d+)\s*个/g, '$1 more')
    .replace(/(\d+)\s*间/g, '$1 rooms')
    .replace(/(\d+)\s*台/g, '$1');
  if (bag.length) {
    for (let i = 0; i < bag.length; i += 1) {
      out = out.split(`\u0000${i}\u0000`).join(bag[i]);
    }
  }
  return out;
}
// 原文存在节点上：切回中文时直接还原，不用重排一遍 DOM
function localizeTree(root, lang, names) {
  if (!root) return;
  const en = lang === 'en';
  const walk = (node) => {
    if (node.nodeType === 3) {
      const raw = node.__zh != null ? node.__zh : node.nodeValue;
      if (node.__zh == null) node.__zh = raw;
      const next = en ? translateText(raw, names) : raw;
      if (node.nodeValue !== next) node.nodeValue = next;
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.tagName === 'SCRIPT' || node.tagName === 'STYLE') return;
    // 设备名、房间自定义名是用户数据：翻译成英文反而看不懂，标了 data-raw 就整块跳过
    if (node.dataset && node.dataset.raw) return;
    if (node.nodeType === 1 && node.attributes) {
      for (const attr of node.attributes) {
        if (!EN_ATTRS[attr.name]) continue;
        const key = `__zh_${attr.name}`;
        if (node[key] == null) node[key] = attr.value;
        const next = en ? translateText(node[key], names) : node[key];
        if (attr.value !== next) attr.value = next;
      }
    }
    node.childNodes.forEach(walk);
  };
  walk(root);
}

/* ---------------- 视图（卡片与面板共用） ---------------- */
class RoomView {
  constructor(root, config) {
    this.root = root;
    this.config = config || {};
    this.hass = null;
    this.lang = pickLang(null);
    this.assign = true;
    this._showAll = false;
    // 整宅视图：平面图里把各层房间摊到一张图上总览，默认只看当前层
    this._allFloors = false;
    // 空间（住宅）：只有一个时界面上不出现切换器
    this._sites = [];
    this._siteId = '';
    this._siteMeta = {};
    this._filter = '';
    this._template = '2b1l';
    this._floors = 1;

    // 3D 里默认不铺设备名（悬停/选中才出气泡），按过右上「名字」就记住选择
    try {
      this.showNames = localStorage.getItem('hdl_link_show_names') === '1';
    } catch (_e) {
      this.showNames = false;
    }

    // 默认只看人起过名字的设备：一百多台里大半是网关自动编号的通道
    try {
      const saved = localStorage.getItem('hdl_link_only_named');
      this.onlyNamed = saved === null ? true : saved === '1';
    } catch (_e) {
      this.onlyNamed = true;
    }

    // 外观：neon（暗色霓虹）/ day（跟钟点走的白昼玻璃）
    try {
      this.skin = localStorage.getItem('hdl_link_skin') === 'day' ? 'day' : 'neon';
    } catch (_e) {
      this.skin = 'neon';
    }

    root.innerHTML = `
      <div class="wrap">
        <div class="scene"></div>
        <div class="labels"></div>
        <div class="hud">
          <div class="title">HDL LINK <span>空间视图</span></div>
          <div class="meta">正在读取…</div>
          <div class="net">网关离线 · 只做设计</div>
          <div class="floors"></div>
          <div class="chips"></div>
        </div>
        <div class="tools">
          <div class="seg"><i class="segv on">3D</i><i class="segp">平面</i></div>
          <div class="btn nameBtn">已命名</div>
          <div class="btn nameToggle">名字</div>
          <div class="btn drawerBtn">设备</div>
          <div class="btn menuBtn">户型</div>
        </div>
        <div class="menu">
          <div class="h">户型</div>
          <div class="row tmpl"></div>
          <div class="sep"></div>
          <div class="h">层数</div>
          <div class="row lvls"></div>
          <div class="sep"></div>
          <div class="h">户型文件 · 不含设备</div>
          <div class="row layrow"></div>
          <input class="layfile" type="file" accept=".json,application/json" hidden>
          <div class="sep"></div>
          <div class="h">外观</div>
          <div class="row skins"></div>
          <div class="sep"></div>
          <div class="h">语言 / Language</div>
          <div class="row langs"></div>
        </div>
        <div class="side">
          <div class="dcard">
            <div class="dh">
              <b class="dnm" data-raw="1"></b>
              <i class="dclose">×</i>
            </div>
            <div class="dsub"></div>
            <div class="drows"></div>
            <div class="dacts"></div>
          </div>
          <div class="stabs">
            <i class="st on" data-tab="rooms">房间</i>
            <i class="st" data-tab="dev">设备</i>
            <b class="cnt"></b>
            <b class="sclose">×</b>
          </div>
          <div class="spane rooms on">
            <div class="rlist"></div>
            <div class="radd">＋ 新房间</div>
          </div>
          <div class="spane dev">
            <div class="dsearch"><input type="search" placeholder="搜索设备名…"></div>
            <div class="dlist"></div>
          </div>
        </div>
        <div class="status"><i></i><span class="stext">正在读取空间…</span><em class="dhint"></em></div>
        <div class="empty" style="display:none">这一层还没有设备</div>
        <div class="dropmask">松手放到这里的房间</div>
      </div>`;

    this.el = {
      wrap: root.querySelector('.wrap'),
      scene: root.querySelector('.scene'),
      labels: root.querySelector('.labels'),
      meta: root.querySelector('.meta'),
      floors: root.querySelector('.floors'),
      chips: root.querySelector('.chips'),
      segv: root.querySelector('.segv'),
      segp: root.querySelector('.segp'),
      net: root.querySelector('.net'),
      side: root.querySelector('.side'),
      stabs: root.querySelectorAll('.stabs .st'),
      sclose: root.querySelector('.sclose'),
      pRooms: root.querySelector('.spane.rooms'),
      pDev: root.querySelector('.spane.dev'),
      rlist: root.querySelector('.rlist'),
      radd: root.querySelector('.radd'),
      cnt: root.querySelector('.cnt'),
      drawerBtn: root.querySelector('.drawerBtn'),
      nameBtn: root.querySelector('.nameBtn'),
      nameToggle: root.querySelector('.nameToggle'),
      menuBtn: root.querySelector('.menuBtn'),
      menu: root.querySelector('.menu'),
      tmpl: root.querySelector('.tmpl'),
      lvls: root.querySelector('.lvls'),
      layrow: root.querySelector('.layrow'),
      layfile: root.querySelector('.layfile'),
      skins: root.querySelector('.skins'),
      langs: root.querySelector('.langs'),
      dlist: root.querySelector('.dlist'),
      search: root.querySelector('.dsearch input'),
      status: root.querySelector('.status'),
      statusText: root.querySelector('.status .stext'),
      dcard: root.querySelector('.dcard'),
      dname: root.querySelector('.dcard .dnm'),
      dsub: root.querySelector('.dcard .dsub'),
      drows: root.querySelector('.dcard .drows'),
      dacts: root.querySelector('.dcard .dacts'),
      hint: root.querySelector('.status .dhint'),
      empty: root.querySelector('.empty'),
      dropmask: root.querySelector('.dropmask'),
    };

    this._applyLang();
    this._watchLang();

    this.scene = new RoomScene(this.el.scene, this.el.labels, {
      onPick: (dev) => {
        // 3D 和平面都先弹详情卡：状态、指标、开关都在卡片上点
        this._openDev(dev);
      },
      onSelect: (dev) => {
        // 只有平面布局里设备才拖得动；3D 里点一下就是看状态，别写"拖动可改位置"误导人
        if (!dev) return;
        this._status(this._plan ? `${dev.name} · 拖动可改位置` : dev.name, 'cool');
      },
      onDrag: (dev, p) => this._status(`${dev.name} · ${this._where(dev, p)}`, 'cool'),
      onDrop: (dev, p) => this._saveOne(dev, p),
      onRoomSelect: (room) => this._selectRoom(room),
      onRoomDrag: (room) => this._status(`${room.name} · ${room.w.toFixed(1)}×${room.d.toFixed(1)} m · 松手保存`, 'cool'),
      onRoomMove: (room) => this._roomSave(room, { x: room.x, z: room.z }),
      onFurnDrag: (room, key) => this._status(`${room.name} · 松手保存家具位置`, 'cool'),
      onFurnMove: (room, key, hx, hz) => this._furnSave(room, key, hx, hz),
      onBlank: (ev) => {
        if (!this._pendingEntity) {
          this._closeDev();
          return;
        }
        const eid = this._pendingEntity;
        this._pendingEntity = null;
        this._dropEntity(eid, ev.clientX, ev.clientY);
      },
      onSky: (sky) => this._applySkyUi(sky),
    });
    this.scene.showNames = this.showNames;

    this._buildMenu();
    this._bindUi();
    this.el.dcard.querySelector('.dclose').addEventListener('click', () => this._closeDev());

    this.observer = new IntersectionObserver(
      (entries) => this.scene.setVisible(entries[0].isIntersecting),
      { threshold: 0.05 }
    );
    this.observer.observe(root);
  }

  // 界面配色跟着钟点走：白天白玻璃、夜里深玻璃。
  // 两套之间不做颜色插值——中间灰底配中间灰字会糊成一片，天黑了就整块换掉
  _applySkyUi(sky) {
    const w = this.el.wrap;
    if (!w) return;
    const neon = this.skin === 'neon';
    const dark = sky.night >= 0.5;
    // 霓虹皮肤是一套独立调色板，不跟钟点走；白昼皮肤仍按天亮天黑换玻璃
    if (this._uiDark === dark && this._uiSkin === this.skin) return;
    this._uiDark = dark;
    this._uiSkin = this.skin;
    w.classList.toggle('neon', neon);
    if (neon) {
      UI_NEON.forEach(([name, value]) => w.style.setProperty(name, value));
      return;
    }
    UI_TOKENS.forEach(([name, day, night]) => {
      w.style.setProperty(name, dark ? night : day);
    });
  }

  _buildMenu() {
    this.el.tmpl.innerHTML = '';
    TEMPLATES.forEach((t) => {
      const opt = document.createElement('div');
      opt.className = `opt${t.id === this._template ? ' sel' : ''}`;
      opt.textContent = t.label;
      opt.addEventListener('click', () => {
        this._template = t.id;
        this._saveRoomUi();
        this._applyTemplate();
      });
      this.el.tmpl.appendChild(opt);
    });
    this._renderLevels();
    this._renderLayoutTools();
    this._renderSkins();
    this._renderLangs();
  }

  _renderSkins() {
    if (!this.el.skins) return;
    this.el.skins.innerHTML = '';
    [
      ['neon', '霓虹 · 冷光', '近黑底 + 青色描边，灯一开就发光'],
      ['day', '白昼 · 跟随钟点', '玻璃随天亮天黑换明暗，偏写实'],
    ].forEach(([id, label, hint]) => {
      const opt = document.createElement('div');
      opt.className = `opt${this.skin === id ? ' sel' : ''}`;
      opt.textContent = label;
      opt.title = hint;
      opt.addEventListener('click', () => this._setSkin(id));
      this.el.skins.appendChild(opt);
    });
  }

  /* ---- 语言：跟随 HA 语言，也可以手动锁成中文/英文 ---- */
  _nameList() {
    const out = [];
    (this._devices || []).forEach((d) => d && d.name && out.push(String(d.name)));
    (this._unplaced || []).forEach((d) => d && d.name && out.push(String(d.name)));
    // 长的先占位，短词抢不到长名里的片段
    return Array.from(new Set(out)).sort((a, b) => b.length - a.length);
  }

  _applyLang() {
    this._rawNames = this._nameList();
    localizeTree(this.root, this.lang, this._rawNames);
    this._renderLangs();
  }

  _watchLang() {
    if (this._langObs || !this.root) return;
    // 面板是随时重建的（详情卡、设备库、状态条），这里只挂一个观察器统一补翻译
    this._langObs = new MutationObserver((recs) => {
      if (this.lang !== 'en') return;
      const names = this._rawNames && this._rawNames.length ? this._rawNames : this._nameList();
      recs.forEach((r) => {
        if (r.type === 'characterData') localizeTree(r.target, 'en', names);
        else r.addedNodes.forEach((n) => localizeTree(n, 'en', names));
      });
    });
    this._langObs.observe(this.root, { childList: true, subtree: true, characterData: true });
  }

  _renderLangs() {
    if (!this.el.langs) return;
    this.el.langs.innerHTML = '';
    [
      ['zh', '中文', '界面用中文'],
      ['en', 'English', 'Interface in English'],
    ].forEach(([id, label, hint]) => {
      const opt = document.createElement('div');
      opt.className = `opt${this.lang === id ? ' sel' : ''}`;
      opt.dataset.lang = id;
      opt.textContent = label;
      opt.title = hint;
      opt.addEventListener('click', () => this._setLang(id));
      this.el.langs.appendChild(opt);
    });
  }

  _setLang(next) {
    const lang = next === 'en' ? 'en' : 'zh';
    if (lang === this.lang) return;
    this.lang = lang;
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch (_e) {
      /* 存不下就只影响这次会话 */
    }
    this._applyLang();
  }

  // 换皮肤要把外壳整块重画：墙/地/描边颜色是烘进顶点色的，光改材质染不回来。
  // 设备组挂在场景根上，不受影响
  _setSkin(next) {
    const skin = next === 'day' ? 'day' : 'neon';
    if (skin === this.skin) return;
    this.skin = skin;
    try {
      localStorage.setItem('hdl_link_skin', skin);
    } catch (_e) {
      /* 隐私模式写不进去也无所谓，这次会话内有效 */
    }
    this.scene.skin = skin;
    this.scene._uiDark = null;
    this.scene._uiSkin = null;
    this.scene._floorKey = null;
    this.scene._buildShell();
    this.scene._applyViewVisuals();
    this.scene._paintRooms();
    this.scene._applySky();
    this._renderSkins();
    // 换肤要立刻重画：重绘入口在场景对象上（RoomView 自己没有 _kick）
    this.scene.wake(true);
    this._status(skin === 'neon' ? '已切到霓虹外观' : '已切到白昼外观', 'cool');
  }

  // 户型文件：导出给别的软件读，或者把别处画好的房间搬进来
  _renderLayoutTools() {
    if (!this.el.layrow) return;
    this.el.layrow.innerHTML = '';
    const mk = (label, hint, fn) => {
      const btn = document.createElement('div');
      btn.className = 'opt';
      btn.textContent = label;
      btn.title = hint;
      btn.addEventListener('click', fn);
      this.el.layrow.appendChild(btn);
    };
    mk('导出 JSON', '只含房间几何与家具，不含设备', () => this._exportLayout());
    mk('导入 JSON', '替换当前户型，设备按房间名接回', () => {
      if (this.el.layfile) this.el.layfile.click();
    });
    if (this.el.layfile) this.el.layfile.onchange = () => this._importLayout();
  }

  async _exportLayout() {
    if (!this.hass) return;
    try {
      const res = await this._ws({ type: WS_LAYOUT_EXPORT });
      const layout = res?.layout;
      if (!layout) throw new Error('没有取到户型');
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      const blob = new Blob([JSON.stringify(layout, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hdl-layout-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      const rooms = layout.summary?.rooms ?? 0;
      this._status(`已导出 ${rooms} 个房间（不含设备信息）`, 'cool');
    } catch (err) {
      this._status('导出失败：' + (err?.message || err), '');
    }
  }

  async _importLayout() {
    const file = this.el.layfile?.files?.[0];
    if (this.el.layfile) this.el.layfile.value = '';
    if (!file || !this.hass) return;
    try {
      const text = await file.text();
      let layout;
      try {
        layout = JSON.parse(text);
      } catch (err) {
        throw new Error('文件不是合法 JSON');
      }
      const res = await this._ws({
        type: WS_LAYOUT_IMPORT,
        layout,
        move_devices: true,
      });
      this._apply(res);
      this.el.menu.classList.remove('on');
      this._status('户型已导入 · 设备已按房间名重新分房', 'cool');
    } catch (err) {
      this._status('导入失败：' + (err?.message || err), '');
    }
  }

  _renderLevels() {
    this.el.lvls.innerHTML = '';
    [1, 2, 3].forEach((n) => {
      const opt = document.createElement('div');
      opt.className = `opt${n === this._floors ? ' sel' : ''}`;
      opt.textContent = `${n} 层`;
      opt.addEventListener('click', () => {
        this._floors = n;
        this._saveRoomUi();
        this._applyTemplate();
      });
      this.el.lvls.appendChild(opt);
    });
  }

  _saveRoomUi() {
    this.el.tmpl.querySelectorAll('.opt').forEach((o, i) => {
      o.classList.toggle('sel', TEMPLATES[i]?.id === this._template);
    });
    this._renderLevels();
  }

  _bindUi() {
    this.el.menuBtn.addEventListener('click', () => {
      this.el.menu.classList.toggle('on');
    });

    this.el.segv.addEventListener('click', () => this._setView('3d'));
    this.el.segp.addEventListener('click', () => this._setView('plan'));
    this.el.nameBtn.addEventListener('click', () => this._toggleNamed());
    this.el.nameToggle.addEventListener('click', () => this._toggleShowNames());
    this.el.drawerBtn.addEventListener('click', () => this._openSide('dev'));
    this.el.sclose.addEventListener('click', () => this._openSide(null));
    this.el.stabs.forEach((st) =>
      st.addEventListener('click', () => this._openSide(st.dataset.tab))
    );
    this.el.radd.addEventListener('click', () => this._roomAdd());
    this.el.search.addEventListener('input', () => {
      this._filter = this.el.search.value.trim().toLowerCase();
      this._renderDrawer();
    });

    const canvas = this.el.scene;

    // 设备库 → 画布：HTML5 拖放
    canvas.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      this.el.dropmask.classList.add('on');
    });
    canvas.addEventListener('dragleave', () => this.el.dropmask.classList.remove('on'));
    canvas.addEventListener('drop', (ev) => {
      ev.preventDefault();
      this.el.dropmask.classList.remove('on');
      const eid = ev.dataTransfer.getData('text/plain');
      if (eid) this._dropEntity(eid, ev.clientX, ev.clientY);
    });
  }

  /* ---- 3D（看状态）/ 平面（摆布局） ---- */
  _setView(mode) {
    const plan = mode === 'plan';
    this._plan = plan;
    this.el.segv.classList.toggle('on', !plan);
    this.el.segp.classList.toggle('on', plan);
    this.el.menu.classList.remove('on');
    this._closeDev();
    this.scene.setViewMode(plan ? 'plan' : '3d');
    // 整宅现在两种视图都有：平面摊开、3D 叠层。切视图时按新的一套重新建，
    // 别把摊平的坐标带进 3D，也别把叠层的高度带回平面
    if (this._allFloors) {
      this.scene.allFloors = true;
      this.scene.setFloor(this._floorView());
      this._render();
    }
    if (plan) this._openSide('rooms');
    else if (this.el.pRooms.classList.contains('on')) this._openSide(null);
    this._syncHint();
    this._renderRoomList();
    this._status(
      plan ? '平面布局' : this._allFloors ? '3D 整宅' : '3D 空间',
      plan ? 'cool' : ''
    );
  }

  _openSide(tab) {
    this.el.wrap.classList.toggle('sided', !!tab);
    // 整宅视图的楼层浮标会压在右侧面板下面，面板一开就让开。
    // 浮标挂在场景上（RoomScene.floorTags），视图层没有这份数据，
    // 原来直接读 this.floorTags 会在这里抛 undefined，切视图就断掉
    (this.scene?.floorTags || []).forEach((t) => {
      if (t.el) t.el.style.visibility = tab ? 'hidden' : '';
    });
    // 面板 252 + 左 14 + 间隙 20：平面图取景避开这块
    this.scene?.setInsetLeft(tab ? 286 : 0);
    if (!tab) {
      this.el.side.classList.remove('on');
      this.el.drawerBtn.classList.remove('active');
      // 详情卡就住在面板里，面板一收它也要跟着收
      this.el.dcard.classList.remove('on');
      this._devOpen = null;
      this.scene?.select(null);
      return;
    }
    this.el.side.classList.add('on');
    Array.from(this.el.stabs).forEach((st) =>
      st.classList.toggle('on', st.dataset.tab === tab)
    );
    this.el.pRooms.classList.toggle('on', tab === 'rooms');
    this.el.pDev.classList.toggle('on', tab === 'dev');
    if (tab === 'rooms') this._renderRoomList();
    else {
      this.el.drawerBtn.classList.add('active');
      this._renderDrawer();
    }
    if (tab === 'rooms') this.el.drawerBtn.classList.remove('active');
  }

  _syncHint() {
    if (!this.el.hint) return;
    this.el.hint.textContent = this._allFloors
      ? this._plan
        ? '整宅总览 · 点房间看详情 · 切回楼层可编辑'
        : '3D 整宅 · 拖 = 转整栋 · 右键或 Shift 拖 = 平移 · 滚轮缩放 · 点房间/设备看详情'
      : this._plan
        ? '拖设备/家具改位置 · 按住房名拖 = 搬整间房（或 Alt+拖）· 右键拖平移 · 滚轮缩放'
        : '拖 = 转视角 · 右键或 Shift 拖 = 平移 · 滚轮缩放 · 点家具/墙绕它转';
  }

  _selectRoom(room) {
    this._renderRoomList();
    if (room) this._status(`${room.name} · ${room.w.toFixed(1)} × ${room.d.toFixed(1)} m`, 'cool');
  }

  // 房间列表：一行一个房间，选中的那行原地展开编辑器
  _renderRoomList() {
    const list = this.el.rlist;
    if (!list) return;
    // 整宅视图用后端给的全屋房间：坐标是各层自己的，改名/改尺寸不会写到摊平后的偏移上
    const rooms = this._allFloors
      ? this._allRooms || []
      : this._floor?.rooms || [];
    const selId = this.scene?.selRoom?.id;
    this.el.cnt.textContent = `${rooms.length} 间`;
    list.innerHTML = '';
    if (!rooms.length) {
      const empty = document.createElement('div');
      empty.className = 'dempty';
      empty.textContent = '这一层还没有房间';
      list.appendChild(empty);
      return;
    }

    rooms.forEach((room) => {
      const item = document.createElement('div');
      item.className = 'ritem' + (room.id === selId ? ' sel' : '');
      item.innerHTML = `
        <div class="rhit">
          <span class="rn"></span>
          <span class="rs">${Number(room.w).toFixed(1)}×${Number(room.d).toFixed(1)}</span>
          <span class="rc">${room.count ?? 0}</span>
        </div>
        <div class="redit">
          <label>名称<input class="f-n" type="text" maxlength="12"></label>
          <label>类型
            <select class="f-t">
              <option value="living">客厅</option>
              <option value="master">主卧</option>
              <option value="bedroom">卧室</option>
              <option value="kitchen">厨房</option>
              <option value="bath">卫生间</option>
              <option value="dining">餐厅</option>
              <option value="study">书房</option>
              <option value="balcony">阳台</option>
              <option value="storage">储物间</option>
              <option value="hallway">过道</option>
            </select>
          </label>
          <div class="fr">
            <label>宽<input class="f-w" type="number" step="0.1" min="1.5" max="20"></label>
            <label>深<input class="f-d" type="number" step="0.1" min="1.5" max="20"></label>
            <label>高<input class="f-h" type="number" step="0.1" min="2" max="6"></label>
          </div>
          <div class="fr f-pos">
            <label>位置 X<input class="f-x" type="number" step="0.1"></label>
            <label>位置 Z<input class="f-z" type="number" step="0.1"></label>
          </div>
          <div class="rclear">移出房间内所有设备 · 退回设备库</div>
          <div class="rdel">删除房间 · 设备退回设备库</div>
        </div>`;

      item.querySelector('.rn').textContent = this._allFloors
        ? `${room.floor_name || ''} ${room.name}`.trim()
        : room.name;
      item.querySelector('.rhit').addEventListener('click', () => {
        if (this.scene.selRoom?.id === room.id) this.scene.selectRoom(null);
        else this.scene.selectRoom(room);
      });

      const name = item.querySelector('.f-n');
      const type = item.querySelector('.f-t');
      const fw = item.querySelector('.f-w');
      const fd = item.querySelector('.f-d');
      const fh = item.querySelector('.f-h');
      name.value = room.name;
      type.value = room.type || 'bedroom';
      fw.value = Number(room.w).toFixed(1);
      fd.value = Number(room.d).toFixed(1);
      fh.value = Number(room.h).toFixed(1);

      const save = (patch) => this._roomSave(room, patch);
      name.addEventListener('change', () => {
        const v = name.value.trim();
        if (v && v !== room.name) save({ name: v });
        else name.value = room.name;
      });
      type.addEventListener('change', () => save({ room_type: type.value }));
      const sizeSave = () =>
        save({
          w: Number(fw.value) || room.w,
          d: Number(fd.value) || room.d,
          h: Number(fh.value) || room.h,
        });
      fw.addEventListener('change', sizeSave);
      fd.addEventListener('change', sizeSave);
      fh.addEventListener('change', sizeSave);

      // 位置也能直接填数：拖拽找不齐 1 厘米的手感，但坐标一定要给得出来——
      // 整宅总览里的坐标是摊平后的偏移，不能往回写，那种情况把这两格藏掉
      const posRow = item.querySelector('.f-pos');
      const fx = item.querySelector('.f-x');
      const fz = item.querySelector('.f-z');
      if (this._allFloors || !posRow || !fx || !fz) {
        posRow?.remove();
      } else {
        fx.value = Number(room.x).toFixed(1);
        fz.value = Number(room.z).toFixed(1);
        const posSave = () =>
          save({ x: Number(fx.value) || 0, z: Number(fz.value) || 0 });
        fx.addEventListener('change', posSave);
        fz.addEventListener('change', posSave);
      }

      const del = item.querySelector('.rdel');
      if (this._delArmed && this.scene.selRoom?.id === room.id) {
        del.classList.add('armed');
        del.textContent = '再点一次确认删除';
      }
      del.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this._roomDelete(room);
      });

      const clr = item.querySelector('.rclear');
      const count = room.count ?? 0;
      if (this._clearArmed === room.id) {
        clr.classList.add('armed');
        clr.textContent = count ? `再点一次移出 ${count} 个设备` : '这个房间没有设备';
      }
      clr.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this._roomClear(room);
      });
      list.appendChild(item);
    });
  }

  async _roomSave(room, patch) {
    if (!this.hass) return;
    const body = {
      type: WS_ROOM,
      action: 'update',
      room_id: room.id,
      name: patch.name ?? room.name,
      room_type: patch.room_type ?? room.type,
      w: patch.w ?? room.w,
      d: patch.d ?? room.d,
      h: patch.h ?? room.h,
      x: patch.x ?? room.x,
      z: patch.z ?? room.z,
    };
    try {
      const res = await this._ws(body);
      this._apply(res);
      const back = (this.scene.rooms || []).find((r) => r.id === room.id);
      if (back) this.scene.selectRoom(back);
      this._renderRoomList();
      this._status(patch.x !== undefined ? '房间位置已保存' : '房间已更新', 'cool');
    } catch (err) {
      this._status('保存失败：' + (err?.message || err), '');
    }
  }

  async _roomAdd() {
    if (!this.hass) return;
    const spot = this.scene.freeSpot(3.4, 3.2);
    try {
      const res = await this._ws({
        type: WS_ROOM,
        action: 'add',
        w: 3.4,
        d: 3.2,
        h: 2.8,
        x: spot.x,
        z: spot.z,
      });
      const before = new Set((this._floor?.rooms || []).map((r) => r.id));
      this._apply(res);
      const fresh = (this.scene.rooms || []).find((r) => !before.has(r.id));
      if (fresh) this.scene.selectRoom(fresh);
      this._status('新房间已加在最右侧 · 按住可拖到想要的位置', 'cool');
    } catch (err) {
      this._status('加房间失败：' + (err?.message || err), '');
    }
  }

  // 家具位置：存相对房间中心的坐标，房间搬家时家具跟着走
  async _furnSave(room, key, x, z, rot) {
    if (!this.hass || !room || !key) return;
    try {
      const res = await this._ws({
        type: WS_ROOM,
        action: 'furniture',
        room_id: room.id,
        furn_key: key,
        furn_x: Number(x.toFixed ? x.toFixed(2) : x),
        furn_z: Number(z.toFixed ? z.toFixed(2) : z),
        furn_rot: rot || 0,
      });
      this._apply(res);
      this._status(`${room.name} · 家具位置已保存`, 'cool');
    } catch (err) {
      this._status('保存家具失败：' + (err?.message || err), '');
    }
  }

  async _roomClear(room) {
    if (!this.hass || !room) return;
    const count = room.count ?? 0;
    if (!count) {
      this._status(`「${room.name}」里没有设备`, '');
      return;
    }
    if (this._clearArmed !== room.id) {
      this._clearArmed = room.id;
      this._renderRoomList();
      this._status(`再点一次把「${room.name}」里的 ${count} 个设备退回设备库`, 'warm');
      clearTimeout(this._clearTimer);
      this._clearTimer = setTimeout(() => {
        this._clearArmed = null;
        this._renderRoomList();
      }, 5000);
      return;
    }
    this._clearArmed = null;
    try {
      const res = await this._ws({
        type: WS_ROOM,
        action: 'clear',
        room_id: room.id,
      });
      this._apply(res);
      const back = (this.scene.rooms || []).find((r) => r.id === room.id);
      if (back) this.scene.selectRoom(back);
      this._renderRoomList();
      this._status(`${room.name} · 已移出 ${count} 个设备，可在设备库重新摆放`, 'cool');
    } catch (err) {
      this._status('移出失败：' + (err?.message || err), '');
    }
  }

  async _roomDelete(room) {
    if (!this.hass || !room) return;
    if ((this._floor?.rooms || []).length <= 1) {
      this._status('至少要留一个房间', '');
      return;
    }
    if (!this._delArmed) {
      this._delArmed = true;
      this._renderRoomList();
      this._status(
        `再点一次删除「${room.name}」· 里面的设备会退回设备库`,
        'warm'
      );
      clearTimeout(this._delTimer);
      this._delTimer = setTimeout(() => {
        this._delArmed = false;
        this._renderRoomList();
      }, 5000);
      return;
    }
    this._delArmed = false;
    clearTimeout(this._delTimer);
    try {
      const res = await this._ws({ type: WS_ROOM, action: 'remove', room_id: room.id });
      this._apply(res);
      this.scene.selectRoom(null);
      this._status(`已删除「${room.name}」· 设备已退回设备库`, '');
    } catch (err) {
      this._status('删除失败：' + (err?.message || err), '');
    }
  }

  setHass(hass) {
    const first = !this.hass;
    this.hass = hass;
    if (first) {
      // 首次拿到 hass 才知道 HA 的界面语言，没手动锁过就跟着它走
      let saved = null;
      try {
        saved = localStorage.getItem(LANG_KEY);
      } catch (_e) {
        saved = null;
      }
      if (!saved) {
        const auto = pickLang(hass);
        if (auto !== this.lang) {
          this.lang = auto;
          this._applyLang();
        }
      }
      this._load();
      return;
    }
    if (!this.scene.devices.length) return;
    // hass 每秒会来好几次（自身 44 个实体轮询 + 其它集成），状态同步按 300ms 节流，
    // 设备详情卡按 800ms 重建，避免长期挂机时空算
    const now = performance.now();
    if (!this._stateAt || now - this._stateAt > 300) {
      this._stateAt = now;
      this.scene.setStates((eid) => hass.states[eid]);
    }
    if (this._devOpen && (!this._cardAt || now - this._cardAt > 800)) {
      this._cardAt = now;
      this._renderDevCard();
    }
  }

  async _load() {
    try {
      const res = await this._ws({ type: WS_GET });
      this._apply(res);
    } catch (err) {
      this._status('读取空间失败：' + (err?.message || err), '');
    }
  }

  // 所有空间命令都带上当前空间：多住宅时后端靠它决定读写哪一套楼层房间
  _ws(payload) {
    return this.hass.callWS(
      this._siteId ? { ...payload, site_id: this._siteId } : payload
    );
  }

  _apply(res) {
    if (this.scene) this.scene._tParts = {};
    this._data = res;
    // 空间：只有一套住宅时下拉不出现，行为与以前完全一致
    this._sites = res.sites || [];
    this._siteMeta = res.site || {};
    if (this._siteMeta.id) this._siteId = this._siteMeta.id;
    // 网关通不通由后端按链路给结论，拿不到才退回下面按设备状态猜
    this._online = typeof res.online === 'boolean' ? res.online : null;
    this._floorsMeta = res.floors || [];
    this._floor = res.floor || { rooms: [] };
    this._allRooms = res.all_rooms || [];
    this._devices = res.devices || [];
    this._unplaced = res.unplaced || [];
    // 楼层被删到只剩一层时，整宅视图没有意义，自动退回单层
    if (this._allFloors && this._floorsMeta.length < 2) this._allFloors = false;
    // 设备名要用来占位，加载完刷新一次
    this._rawNames = this._nameList();
    const t0 = performance.now();
    if (this.scene) this.scene.allFloors = this._allFloors;
    this.scene.setFloor(this._floorView());
    const t1 = performance.now();
    this._render();
    const t2 = performance.now();
    this.scene.pruneDevicePool(this._devices.map((d) => d.entity_id));
    const box = this.scene?.container;
    // 切层/重载的分段耗时：ws 是后端往返，剩下的按场景构建、设备、渲染拆开。
    // 觉得"点一下要等一下"时读这个就知道该往哪看，不用开 devtools 打点
    if (box && this.scene?._tParts) {
      try {
        box.dataset.hdlApply = JSON.stringify({
          ws: this._wsMs || 0,
          floor: Math.round(t1 - t0),
          rest: Math.round(t2 - t1),
          ...this.scene._tParts,
        });
      } catch (_e) {
        /* ignore */
      }
      this._wsMs = 0;
    }
  }

  _activeFloorId() {
    const active = (this._floorsMeta || []).find((f) => f.active);
    return active?.id || this._floor?.id;
  }

  // 场景当前画哪一套房间：单层，或者整宅（平面摊平 / 3D 叠层）
  _floorView() {
    if (!this._allFloors) return this._floor || { rooms: [] };
    // 3D 里整宅不能摊平：摊开就成了"好几栋房子并排躺在地上"。
    // 按真实层高往上叠，看的是这栋楼的立体结构
    if (!this._plan) return this._stackedFloors();
    const built = this._allRoomsView();
    return { id: '__all__', name: '', rooms: built.rooms, blocks: built.blocks };
  }

  // 3D 整宅：楼层从下往上叠，每层用自己的坐标（不改数据），
  // 层与层之间留 0.55 m 空档，好让下一层的墙、家具、灯光都露出来
  _stackedFloors() {
    const list = this._allRooms || [];
    const meta = this._floorsMeta || [];
    const num = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
    const groups = new Map();
    list.forEach((r) => {
      const fid = r.floor_id || '-';
      if (!groups.has(fid)) groups.set(fid, []);
      groups.get(fid).push(r);
    });
    const order = meta.map((f) => f.id).filter((id) => groups.has(id));
    groups.forEach((_rooms, id) => {
      if (!order.includes(id)) order.push(id);
    });
    // 叠层要按真实上下关系排：地下室在最底、阁楼在最顶，
    // 其余按名字里的数字（F1、2F、三层…）。楼层标签的先后只代表建层顺序
    const rankOf = (fid, i) => {
      const nm = String((meta.find((f) => f.id === fid) || {}).name || fid);
      if (/地下|basement|^b\d/i.test(nm)) {
        return -100 + (Number((nm.match(/\d+/) || [])[0]) || 0);
      }
      if (/阁楼|attic|loft|顶层/i.test(nm)) return 900;
      const n = Number((nm.match(/(\d+)/) || [])[1]);
      return Number.isFinite(n) ? n : 100 + i;
    };
    order.sort((a, b) => rankOf(a, order.indexOf(a)) - rankOf(b, order.indexOf(b)));

    const rooms = [];
    const marks = [];
    // 整宅是看结构，不是看实景：墙只砌到 1.15 m（剖切模型），
    // 这样一层只占一格矮盒子，上下叠起来比例才像一栋楼，
    // 也不会各层的墙互相糊成一片
    const CUT = 1.15;
    let baseY = 0;
    let idx = -1;
    order.forEach((fid) => {
      idx += 1;
      const rs = groups.get(fid);
      // 这一层多高：剖切后按这个矮高度算，楼板就压在它头上
      const fh = rs.reduce((m, r) => Math.max(m, Math.min(num(r.h, 2.8), CUT)), CUT);
      let x0 = Infinity;
      let x1 = -Infinity;
      let z0 = Infinity;
      let z1 = -Infinity;
      rs.forEach((r) => {
        const w = num(r.w, 3);
        const d = num(r.d, 3);
        const x = num(r.x, 0);
        const z = num(r.z, 0);
        x0 = Math.min(x0, x - w / 2);
        x1 = Math.max(x1, x + w / 2);
        z0 = Math.min(z0, z - d / 2);
        z1 = Math.max(z1, z + d / 2);
        rooms.push({ ...r, x, z, w, d, h: Math.min(num(r.h, 2.8), CUT), y0: baseY });
      });
      const name = (meta.find((f) => f.id === fid) || {}).name || rs[0].floor_name || fid;
      marks.push({
        name,
        count: rs.length,
        x: x1,
        z: z0,
        y: baseY + fh + 0.08,
        by: baseY,
        fh,
        x0,
        x1,
        z0,
        z1,
      });
      // 层间留 0.34 m 缝：线框盒子在正交视角下要靠这点缝才分得开，
      // 又不能太开，否则整栋楼会斜着甩成一摞悬空板子
      baseY += fh + 0.34;
    });
    // 楼层标题统一挂到最右侧那条竖线上：每层自己的右边界不一样，
    // 各挂各的会因为正交视角的横向分量把上下顺序搅乱，看着像层号排错了
    if (marks.length) {
      const gx = Math.max(...marks.map((m) => m.x1)) + 1.4;
      const gz = Math.min(...marks.map((m) => m.z0)) + 0.1;
      marks.forEach((m) => {
        m.x = gx;
        m.z = gz;
      });
    }
    return { id: '__all__', name: '', rooms, blocks: marks };
  }

  // 整宅排布：每层是一块独立平面，块内房间保持它自己的相对位置不动，
  // 块与块之间按画布比例排成网格（默认一行摆不下就换行），留出的空档放楼层标题。
  // 摊平只发生在显示层，房间仍用各层自己的坐标，不会把层间偏移写回数据
  _allRoomsView() {
    const list = this._allRooms || [];
    if (!list.length) return { rooms: [], blocks: [] };
    const meta = this._floorsMeta || [];
    const num = (v, fb) => (Number.isFinite(Number(v)) ? Number(v) : fb);
    const groups = new Map();
    list.forEach((r) => {
      const fid = r.floor_id || '-';
      if (!groups.has(fid)) groups.set(fid, []);
      groups.get(fid).push(r);
    });
    // 楼层顺序以标签栏为准，后端多出来的楼层排在最后
    const order = meta.map((f) => f.id).filter((id) => groups.has(id));
    groups.forEach((_rooms, id) => {
      if (!order.includes(id)) order.push(id);
    });

    // 先量出每层这块要占多大（沿用层内真实坐标，只是整体平移）
    const blocks = order.map((fid) => {
      const rooms = groups.get(fid);
      let x0 = Infinity;
      let x1 = -Infinity;
      let z0 = Infinity;
      let z1 = -Infinity;
      rooms.forEach((r) => {
        const w = num(r.w, 3);
        const d = num(r.d, 3);
        const x = num(r.x, 0);
        const z = num(r.z, 0);
        x0 = Math.min(x0, x - w / 2);
        x1 = Math.max(x1, x + w / 2);
        z0 = Math.min(z0, z - d / 2);
        z1 = Math.max(z1, z + d / 2);
      });
      return {
        fid,
        rooms,
        x0,
        x1,
        z0,
        z1,
        w: Math.max(0.1, x1 - x0),
        d: Math.max(0.1, z1 - z0),
        name: (meta.find((f) => f.id === fid) || {}).name || rooms[0].floor_name || fid,
      };
    });

    // 列数按画布比例挑：层块排出来越接近画布形状，房间就能画得越大
    const GAP_X = 2.6;
    const GAP_Z = 3.4;
    const aspect = (this.scene?.width || 1200) / (this.scene?.height || 900);
    const layout = (cols) => {
      const colW = [];
      const rowD = [];
      blocks.forEach((b, i) => {
        const c = i % cols;
        const row = Math.floor(i / cols);
        colW[c] = Math.max(colW[c] || 0, b.w);
        rowD[row] = Math.max(rowD[row] || 0, b.d);
      });
      const W = colW.reduce((s, v) => s + v + GAP_X, -GAP_X);
      const H = rowD.reduce((s, v) => s + v + GAP_Z, -GAP_Z);
      return { colW, rowD, W, H };
    };
    let cols = 1;
    let best = Infinity;
    for (let c = 1; c <= blocks.length; c += 1) {
      const { W, H } = layout(c);
      const score = Math.abs(Math.log(W / H) - Math.log(aspect));
      if (score < best - 1e-6) {
        best = score;
        cols = c;
      }
    }
    const { colW, rowD } = layout(cols);

    const colX = [];
    let cx = 0;
    colW.forEach((v) => {
      colX.push(cx);
      cx += v + GAP_X;
    });
    const rowZ = [];
    let cz = 0;
    rowD.forEach((v) => {
      rowZ.push(cz);
      cz += v + GAP_Z;
    });

    const rooms = [];
    const marks = [];
    blocks.forEach((b, i) => {
      const dx = colX[i % cols] - b.x0;
      const dz = rowZ[Math.floor(i / cols)] - b.z0;
      b.rooms.forEach((r) => {
        rooms.push({ ...r, x: num(r.x, 0) + dx, z: num(r.z, 0) + dz, floor_tag: b.name });
      });
      // 楼层标题：贴在这块的上方正中，空档高度刚好放得下
      marks.push({
        name: b.name,
        count: b.rooms.length,
        x: colX[i % cols] + b.w / 2,
        z: rowZ[Math.floor(i / cols)] - 1.15,
      });
    });
    return { rooms, blocks: marks };
  }

  _render() {
    const floor = this._floorView();
    const rooms = floor.rooms || [];
    const roomIds = new Set(rooms.map((r) => r.id));
    // 整宅视图里房间来自所有楼层，设备自然也是全屋的
    const inFloor = this._allFloors
      ? this._devices
      : this._devices.filter((d) => roomIds.has(d.room_id));

    const rank = (d) => DEVICE_PRIORITY[d.domain] ?? 9;
    // 「已命名」模式下先剔掉自动编号的通道：图纸上只留真看得懂的名字
    const pool = this.onlyNamed ? inFloor.filter((d) => isNamedDevice(d.name)) : inFloor;
    const sorted = [...pool].sort(
      (a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name), 'zh')
    );
    const shown = this._showAll ? sorted : sorted.slice(0, ROOM_CAP);
    const hidden = sorted.length - shown.length;

    this.scene.setDevices(shown);
    this.scene.setStates((eid) => this.hass?.states?.[eid]);
    const tW0 = performance.now();
    // 数据到位就画一帧，别等 rAF（首屏 rAF 可能压根没被唤醒）
    this.scene.wake();
    const tW1 = performance.now();
    if (this.scene._tParts) this.scene._tParts.wake = Math.round(tW1 - tW0);

    const area = rooms.reduce((sum, r) => sum + (Number(r.w) || 0) * (Number(r.d) || 0), 0);
    const devText = this.onlyNamed
      ? `${shown.length} 个已命名 / ${inFloor.length} 个设备`
      : `${shown.length}/${inFloor.length} 个设备`;
    this.el.meta.textContent = `${
      this._allFloors ? `${(this._floorsMeta || []).length} 层 · ` : ''
    }${rooms.length} 个房间 · ${area.toFixed(1)} ㎡ · ${devText}`;

    // 顶部按钮就是当前筛选状态的显示器
    this.el.nameBtn.textContent = this.onlyNamed ? '已命名' : '全部';
    this.el.nameBtn.classList.toggle('active', this.onlyNamed);
    this._syncNameToggle();

    const tD0 = performance.now();
    this._renderFloors();
    this._renderChips(sorted, shown, hidden);
    this._renderRoomList();
    if (this.el.pDev.classList.contains('on')) this._renderDrawer();
    if (this.scene._tParts) this.scene._tParts.dom = Math.round(performance.now() - tD0);

    // 网关不在时明确告诉用户：现在看到的是设计稿，不是真实状态。
    // 优先用后端给的链路状态；拿不到才按当前层的状态分布猜。
    // 猜的时候要排除 button / scene：它们执行后不留状态，天然一直是 unknown，
    // 算进来会把在线网关误判成离线（并连带把控制按钮全部拦住）。
    const states = inFloor
      .map((d) => (d.entity_id ? this.hass?.states?.[d.entity_id] : null))
      .filter((s) => s && STATEFUL_DOMAIN.test(String(s.entity_id)));
    const dead = states.filter(
      (s) => s.state === 'unknown' || s.state === 'unavailable'
    ).length;
    this._offline =
      this._online === false ||
      (this._online == null && states.length > 0 && dead / states.length > 0.8);
    this.el.net.classList.toggle('on', this._offline);
    this._syncHint();

    this.el.empty.textContent = !shown.length && this.onlyNamed && inFloor.length
      ? '这一层都是网关自动编号的通道 · 点右上「全部」看所有设备'
      : '这一层还没有设备';
    this.el.empty.style.display = shown.length ? 'none' : 'grid';
    if (!this._plan) {
      const rooms2 = rooms;
      this._status(
        shown.length
          ? `${rooms2.length} 间房 · ${shown.length}/${this._devices.length} 台设备已摆进房间${
              this.onlyNamed ? ' · 只看已命名' : ''
            }`
          : this.onlyNamed && inFloor.length
            ? '已命名设备为 0 · 点右上「全部」显示所有通道'
            : '这一层还没有设备 · 右侧「设备」里拖一台进来',
        ''
      );
    }
  }

  // 「只显示已命名设备 / 全部」：151 台里大半是网关自动编号，一次看全反而读不出重点
  _toggleNamed() {
    this.onlyNamed = !this.onlyNamed;
    try {
      localStorage.setItem('hdl_link_only_named', this.onlyNamed ? '1' : '0');
    } catch (_e) {
      // 隐私模式下写不进去，不影响当前会话
    }
    this._render();
    const hid = (this._devices || []).filter((d) => !isNamedDevice(d.name)).length;
    this._status(
      this.onlyNamed
        ? `只显示已命名设备 · 隐去 ${hid} 台自动编号的通道`
        : `显示全部设备 · 共 ${(this._devices || []).length} 台`,
      'cool'
    );
  }

  // 名字常驻开关：默认关，3D 里只在悬停/选中时浮气泡
  _toggleShowNames() {
    this.showNames = !this.showNames;
    try {
      localStorage.setItem('hdl_link_show_names', this.showNames ? '1' : '0');
    } catch (_e) {}
    if (this.scene) {
      this.scene.showNames = this.showNames;
      this.scene._updateLabels();
      this.scene.wake();
    }
    this._syncNameToggle();
    this._status(
      this.showNames ? '3D 里常驻显示设备名（悬停仍会高亮）' : '3D 里只有悬停或选中设备时才显示名字',
      'cool'
    );
  }

  _syncNameToggle() {
    if (!this.el.nameToggle) return;
    this.el.nameToggle.classList.toggle('active', !!this.showNames);
  }

  _renderFloors() {
    const wrap = this.el.floors;
    wrap.innerHTML = '';
    const sites = this._sites || [];
    // 两个以上空间（多住宅 / 多网关各自一处）才给切换器，单空间不占位置
    if (sites.length > 1) {
      const sel = document.createElement('select');
      sel.className = 'ftab site';
      const active = sites.find((s) => s.active) || sites[0];
      sel.title = `空间：${active.name} · ${active.rooms} 间房 · ${active.placed} 台设备`;
      sites.forEach((s) => {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = s.name;
        opt.selected = s.id === (this._siteId || active.id);
        sel.appendChild(opt);
      });
      sel.addEventListener('change', () => this._switchSite(sel.value));
      wrap.appendChild(sel);
    }
    const meta = this._floorsMeta || [];
    // 多层才给「整宅」：把每层房间摊到一张平面图上，一次看全整栋
    if (meta.length > 1) {
      const all = document.createElement('div');
      all.className = `ftab all${this._allFloors ? ' active' : ''}`;
      all.textContent = '整宅';
      all.title = '把各层平铺到一张平面图上总览';
      all.addEventListener('click', () => this._showAllFloors());
      wrap.appendChild(all);
    }
    meta.forEach((f) => {
      const tab = document.createElement('div');
      tab.className = `ftab${!this._allFloors && f.active ? ' active' : ''}`;
      tab.textContent = f.name;
      tab.addEventListener('click', () => this._switchFloor(f.id));
      wrap.appendChild(tab);
    });
    const add = document.createElement('div');
    add.className = 'ftab add';
    add.textContent = '+ 加一层';
    add.addEventListener('click', () => this._floorAction('add'));
    wrap.appendChild(add);
  }

  // 切空间：所有楼层、房间、设备换一整套，当前视图退回单层
  async _switchSite(siteId) {
    if (!siteId || siteId === this._siteId) return;
    try {
      const res = await this.hass.callWS({
        type: 'hdl_link/spatial/site',
        action: 'switch',
        site_id: siteId,
      });
      this._siteId = siteId;
      this._allFloors = false;
      if (this.scene) this.scene.allFloors = false;
      this._closeDev();
      this._apply(res);
      this._status(`已切换到「${(res.site && res.site.name) || '空间'}」`, 'cool');
    } catch (err) {
      this._status('切换空间失败：' + (err?.message || err), '');
    }
  }

  // 看整栋住宅：平面图本来就有布局能力，整宅摊开后拖房间会把层间偏移写进坐标，
  // 所以只做总览——点「整宅」自动切到平面，切回任意楼层就能继续编辑
  _showAllFloors() {
    if (!this._allFloors && (this._floorsMeta || []).length < 2) return;
    this._allFloors = true;
    if (this.scene) this.scene.allFloors = true;
    this._closeDev();
    this._apply(this._data || {});
    this.el.menu.classList.remove('on');
    this._status(
      `${this._plan ? '整宅总览' : '3D 整宅'} · ${(this._floorsMeta || []).length} 层 ${(this._allRooms || []).length} 间`,
      'cool'
    );
  }

  _hideAllFloors() {
    if (!this._allFloors) return;
    this._allFloors = false;
    this.scene.allFloors = false;
  }

  _renderChips(sorted, shown, hidden) {
    const wrap = this.el.chips;
    wrap.innerHTML = '';
    shown.slice(0, 3).forEach((d) => {
      const chip = document.createElement('div');
      chip.className = 'chip' + (d.domain === 'climate' ? ' cool' : '');
      chip.dataset.raw = '1';
      chip.textContent = d.name;
      chip.addEventListener('click', () => this._controlByEntity(d.entity_id));
      wrap.appendChild(chip);
    });
    if (hidden > 0 || this._showAll) {
      const more = document.createElement('div');
      more.className = 'chip more';
      more.textContent = this._showAll ? '收起' : `还有 ${hidden} 个`;
      more.addEventListener('click', () => {
        this._showAll = !this._showAll;
        this._render();
      });
      wrap.appendChild(more);
    }
  }

  _renderDrawer() {
    const list = this.el.dlist;
    if (!list) return;
    // 整宅视图里设备来自各层，房间名要按全屋的表来查
    const viewRooms = this._allFloors ? this._allRooms || [] : this._floor?.rooms || [];
    const roomName = new Map(viewRooms.map((r) => [r.id, r.name]));
    const kw = this._filter;

    const pool = [];
    this._devices.forEach((d) => {
      if (!kw || String(d.name).toLowerCase().includes(kw)) pool.push({ ...d, placed: true });
    });
    (this._unplaced || []).forEach((d) => {
      if (!kw || String(d.name).toLowerCase().includes(kw)) pool.push({ ...d, placed: false });
    });
    pool.sort((a, b) => {
      const ar = DEVICE_PRIORITY[a.domain] ?? 9;
      const br = DEVICE_PRIORITY[b.domain] ?? 9;
      return ar - br || String(a.name).localeCompare(String(b.name), 'zh');
    });

    this.el.cnt.textContent = `${pool.length} 台`;
    list.innerHTML = '';
    if (!pool.length) {
      const empty = document.createElement('div');
      empty.className = 'dempty';
      empty.textContent = kw ? '没有匹配的设备' : '没有可放置的设备';
      list.appendChild(empty);
      return;
    }

    let groupName = '';
    pool.slice(0, 200).forEach((d) => {
      const gn = DOMAIN_LABEL[d.domain] || '其他';
      if (gn !== groupName) {
        groupName = gn;
        const head = document.createElement('div');
        head.className = 'dgroup';
        head.textContent = gn;
        list.appendChild(head);
      }
      const item = document.createElement('div');
      item.className = 'ditem' + (d.placed ? ' placed' : '');
      item.draggable = true;
      item.innerHTML = `<span class="dot"></span><span class="nm" data-raw="1"></span>`;
      item.querySelector('.nm').textContent = d.name;
      if (d.placed) {
        // 灯可以一键在"吸顶 / 挂墙"之间切换：壁灯要有个明确的入口，光靠拖很难发现
        if (d.domain === 'light') {
          const onWall = !!d.surface && d.surface !== 'ceiling' && d.surface !== 'floor';
          const mk = document.createElement('span');
          mk.className = 'rm mk';
          mk.textContent = onWall ? '壁灯' : '吸顶';
          mk.title = '点一下切换：吸顶灯 / 壁灯';
          mk.addEventListener('click', (ev) => {
            ev.stopPropagation();
            this._toggleMount(d, onWall);
          });
          item.appendChild(mk);
        }
        const rm = document.createElement('span');
        rm.className = 'rm';
        rm.textContent = roomName.get(d.room_id) || '';
        item.appendChild(rm);
      } else {
        const rm = document.createElement('span');
        rm.className = 'rm todo';
        rm.textContent = '待摆放';
        item.appendChild(rm);
      }
      item.addEventListener('dragstart', (ev) => {
        ev.dataTransfer.setData('text/plain', d.entity_id);
        ev.dataTransfer.effectAllowed = 'move';
      });
      // 触屏 / 不方便拖时：点一下选中，再点房间落位
      item.addEventListener('click', () => {
        this._pendingEntity = d.entity_id;
        this._status(`已选 ${d.name} · 点房间里的位置放下去`, 'cool');
      });
      list.appendChild(item);
    });
  }

  // 灯在"吸顶 / 挂墙"之间切换：挂墙时贴后墙、高度取房间层高的 62%
  async _toggleMount(d, onWall) {
    const room = (this._floor?.rooms || []).find((r) => r.id === d.room_id) || this.scene.rooms[0];
    if (!room) {
      this._status('先把这盏灯放进房间', '');
      return;
    }
    const x = Number(d.x) || 0;
    const z = Number(d.z) || 0;
    const item = onWall
      ? { entity_id: d.entity_id, room_id: room.id, surface: 'ceiling', x, y: room.h - 0.06, z }
      : {
          entity_id: d.entity_id, room_id: room.id, surface: 'wall',
          x, y: Math.min(room.h * 0.62, room.h - 0.2), z: -room.d / 2 + 0.03,
        };
    try {
      const res = await this._ws({ type: WS_SET, devices: [item] });
      this._apply(res);
      this._status(`${d.name} → ${onWall ? '改回吸顶' : '挂到墙上'}`, 'cool');
    } catch (err) {
      this._status('切换失败：' + (err?.message || err), '');
    }
  }

  async _dropEntity(entityId, clientX, clientY) {
    const domain = entityId.split('.', 1)[0];
    const spot = this.scene.resolveDrop(clientX, clientY, domain);
    if (!spot) {
      this._status('没落在房间里 · 拖到某个房间的地面上', '');
      return;
    }
    this._place(entityId, domain, spot);
  }

  async _place(entityId, domain, spot) {
    const name = this.hass?.states?.[entityId]?.attributes?.friendly_name || entityId.split('.')[1];
    try {
      const res = await this._ws({
        type: WS_SET,
        devices: [{
          entity_id: entityId,
          room_id: spot.room.id,
          surface: spot.surface,
          x: spot.x,
          y: spot.y,
          z: spot.z,
        }],
      });
      this._apply(res);
      this._status(`${name} → ${spot.room.name}`, 'cool');
    } catch (err) {
      this._status('落位失败：' + (err?.message || err), '');
    }
  }

  async _saveOne(dev, p) {
    const room = dev.room || this.scene.rooms[0];
    if (!room) return;
    const item = {
      entity_id: dev.entity_id,
      room_id: room.id,
      surface: dev.surface,
      x: p.x - room.x,
      y: p.y,
      z: p.z - room.z,
    };
    try {
      const res = await this._ws({ type: WS_SET, devices: [item] });
      this._apply(res);
      this._status(`${dev.name} 已保存`, 'cool');
    } catch (err) {
      this._status('保存失败：' + (err?.message || err), '');
    }
  }

  _where(dev, p) {
    const room = dev.room || { x: 0, z: 0, w: 4, d: 4 };
    const f = (n) => Number(n).toFixed(1);
    if (dev.surface === 'ceiling') return `${room.name} 顶 ${f(p.x - room.x)}, ${f(p.z - room.z)}`;
    if (dev.surface === 'wall') return `${room.name} 后墙 高 ${f(p.y)}m`;
    if (dev.surface === 'left') return `${room.name} 左墙 高 ${f(p.y)}m`;
    return `${room.name} 地面 ${f(p.x - room.x)}, ${f(p.z - room.z)}`;
  }

  async _switchFloor(floorId) {
    const t0 = performance.now();
    this._hideAllFloors();
    try {
      const res = await this._ws({ type: WS_FLOOR, action: 'activate', floor_id: floorId });
      // 后端往返也算进切层耗时：卡在网络上和卡在渲染上，处理方式完全不同
      this._wsMs = Math.round(performance.now() - t0);
      this._apply(res);
    } catch (err) {
      this._status('切换楼层失败：' + (err?.message || err), '');
    }
  }

  _floorAction(action) {
    return this.hass
      .callWS({ type: WS_FLOOR, action })
      .then((res) => {
        this._apply(res);
        this._status('已新增一层', 'cool');
      })
      .catch((err) => this._status('操作失败：' + (err?.message || err), ''));
  }

  async _applyTemplate() {
    this.el.menu.classList.remove('on');
    try {
      const res = await this._ws({
        type: WS_TEMPLATE,
        template: this._template,
        floors: this._floors,
      });
      this._apply(res);
      this._status(`已套用 ${TEMPLATES.find((t) => t.id === this._template)?.label}`, 'warm');
    } catch (err) {
      this._status('套用失败：' + (err?.message || err), '');
    }
  }

  /* ---- 设备详情：点中一台设备先看清它是谁、现在什么状态，再决定怎么动 ---- */
  _openDev(dev) {
    this._devOpen = dev;
    this.scene.select(dev);
    this.el.dcard.classList.add('on');
    // 详情卡长在右侧面板里：选设备时把面板叫出来，别让它孤零零挂在画面上
    const openTab = this.el.side.classList.contains('on')
      ? this.el.pDev.classList.contains('on')
        ? 'dev'
        : 'rooms'
      : 'dev';
    this._openSide(openTab);
    this._renderDevCard();
  }

  _closeDev() {
    if (!this._devOpen) return;
    this._devOpen = null;
    this.el.dcard.classList.remove('on');
    this.scene.select(null);
  }

  _renderDevCard() {
    const dev = this._devOpen;
    if (!dev || !this.el.dcard) return;
    const st = this.hass?.states?.[dev.entity_id];
    const a = st?.attributes || {};
    const on = DEV_ON_STATES.has(st?.state);

    this.el.dname.textContent = a.friendly_name || dev.name || dev.entity_id;
    this.el.dsub.textContent =
      `${DOMAIN_LABEL[dev.domain] || dev.domain}${dev.room?.name ? ` · ${dev.room.name}` : ''}`;

    const rows = [];
    if (dev.domain === 'light') {
      rows.push(['状态', on ? '开' : '关']);
      if (on && a.brightness !== undefined) rows.push(['亮度', `${Math.round(a.brightness / 2.55)}%`]);
      if (a.color_temp_kelvin) rows.push(['色温', `${a.color_temp_kelvin} K`]);
    } else if (dev.domain === 'climate') {
      rows.push(['模式', HVAC_LABEL[st?.state] || st?.state || '—']);
      if (a.temperature !== undefined) rows.push(['设定', `${a.temperature} °C`]);
      if (a.current_temperature !== undefined) rows.push(['室温', `${a.current_temperature} °C`]);
      if (a.fan_mode) rows.push(['风速', FAN_LABEL[a.fan_mode] || a.fan_mode]);
    } else if (dev.domain === 'cover') {
      rows.push(['状态', COVER_LABEL[st?.state] || st?.state || '—']);
      if (a.current_position !== undefined) rows.push(['开度', `${a.current_position}%`]);
    } else if (dev.domain === 'fan') {
      rows.push(['状态', on ? '开' : '关']);
      if (a.percentage !== undefined) rows.push(['档位', `${a.percentage}%`]);
    } else if (dev.domain === 'lock') {
      const LOCK_LABEL = { locked: '已上锁', unlocked: '未上锁', jammed: '卡住了' };
      rows.push(['状态', LOCK_LABEL[st?.state] || st?.state || '—']);
    } else if (dev.domain === 'scene') {
      rows.push(['类型', '场景']);
      rows.push(['房间', dev.room?.name || '—']);
    } else {
      rows.push(['状态', `${st?.state ?? '—'}${a.unit_of_measurement ? ` ${a.unit_of_measurement}` : ''}`]);
    }

    this.el.drows.innerHTML = '';
    rows.forEach(([k, v]) => {
      const row = document.createElement('div');
      row.className = 'drow';
      const key = document.createElement('em');
      key.textContent = k;
      const val = document.createElement('b');
      val.textContent = v;
      row.append(key, val);
      this.el.drows.appendChild(row);
    });

    const add = (label, fn, active) => {
      const b = document.createElement('div');
      b.className = 'dbtn' + (active ? ' on' : '') + (/^[0-9]+%$/.test(label) ? ' pct' : '');
      b.textContent = label;
      b.addEventListener('click', fn);
      this.el.dacts.appendChild(b);
    };
    this.el.dacts.innerHTML = '';
    const eid = dev.entity_id;

    if (dev.domain === 'light') {
      add(on ? '关灯' : '开灯', () => this._devCall('light', on ? 'turn_off' : 'turn_on', { entity_id: eid }), true);
      [25, 50, 75, 100].forEach((p) => {
        add(`${p}%`, () => this._devCall('light', 'turn_on', { entity_id: eid, brightness_pct: p }));
      });
    } else if (dev.domain === 'climate') {
      add(on ? '停止' : '启动', () => this._devCall('climate', on ? 'turn_off' : 'turn_on', { entity_id: eid }), true);
      const t = Math.round(Number(a.temperature) || 24);
      add(`${t - 1}°`, () => this._devCall('climate', 'set_temperature', { entity_id: eid, temperature: t - 1 }));
      add(`${t + 1}°`, () => this._devCall('climate', 'set_temperature', { entity_id: eid, temperature: t + 1 }));
    } else if (dev.domain === 'cover') {
      add('打开', () => this._devCall('cover', 'open_cover', { entity_id: eid }));
      add('停住', () => this._devCall('cover', 'stop_cover', { entity_id: eid }));
      add('关闭', () => this._devCall('cover', 'close_cover', { entity_id: eid }));
    } else if (dev.domain === 'button') {
      add('按下', () => this._devCall('button', 'press', { entity_id: eid }), true);
    } else if (dev.domain === 'switch' || dev.domain === 'fan') {
      add(on ? '关闭' : '打开', () => this._devCall('homeassistant', 'toggle', { entity_id: eid }), true);
    } else if (dev.domain === 'scene') {
      add('激活', () => this._devCall('scene', 'turn_on', { entity_id: eid }), true);
    } else if (dev.domain === 'lock') {
      const locked = st?.state === 'locked';
      add(locked ? '开锁' : '上锁', () => this._devCall('lock', locked ? 'unlock' : 'lock', { entity_id: eid }), true);
    }

    if (!this.el.dacts.children.length) {
      const note = document.createElement('div');
      note.className = 'dnote';
      note.textContent = '这类设备只能看状态，没有可下发的动作';
      this.el.dacts.appendChild(note);
    }
  }

  async _devCall(domain, service, data) {
    if (!this.hass) return;
    if (this._offline) {
      this._status('网关离线 · 只能看状态，控制要等网关回来', '');
      return;
    }
    try {
      await this.hass.callService(domain, service, data);
      this._status(`${this._devOpen?.name || data.entity_id} · 已下发，等设备回状态`, 'cool');
      setTimeout(() => this._renderDevCard(), 750);
    } catch (err) {
      this._status('控制失败：' + (err?.message || err), '');
    }
  }

  _controlByEntity(entityId) {
    const dev = this.scene.devices.find((d) => d.entity_id === entityId);
    if (dev) this._control(dev);
  }

  async _control(dev) {
    if (!this.hass) return;
    if (this._offline) {
      this.scene.select(dev);
      this._status(`${dev.name} · 网关离线，现在只改位置`, '');
      return;
    }
    const state = this.hass.states[dev.entity_id];
    const name = state?.attributes?.friendly_name || dev.name;

    dev.flash = 1;
    const before = state?.state;
    this._status(`${name} · 正在下发…`, 'cool');

    setTimeout(() => {
      const now = this.hass?.states?.[dev.entity_id]?.state;
      if (now === before) this._status(`${name} 未响应 · 检查网关连接`, '');
    }, 3200);

    try {
      if (dev.domain === 'light') {
        if (state?.state === 'on') {
          await this.hass.callService('light', 'turn_off', { entity_id: dev.entity_id });
          this._status(`${name} 已关`, '');
        } else {
          await this.hass.callService('light', 'turn_on', { entity_id: dev.entity_id });
          const k = state?.attributes?.color_temp_kelvin;
          this._status(`${name} 已开${k ? ` · ${k}K 暖光` : ''}`, 'warm');
        }
      } else if (dev.domain === 'climate') {
        const off = state?.state === 'off';
        await this.hass.callService('climate', off ? 'turn_on' : 'turn_off', {
          entity_id: dev.entity_id,
        });
        this._status(`${name} ${off ? '已启动' : '已停止'}`, 'cool');
      } else if (dev.domain === 'cover') {
        await this.hass.callService('cover', 'toggle', { entity_id: dev.entity_id });
        this._status(`${name} 正在动作`, 'cool');
      } else if (dev.domain === 'switch' || dev.domain === 'fan') {
        await this.hass.callService('homeassistant', 'toggle', { entity_id: dev.entity_id });
        this._status(`${name} 已切换`, '');
      } else {
        const val = state ? state.state : '—';
        this._status(`${name} · ${val} ${state?.attributes?.unit_of_measurement || ''}`, 'cool');
      }
    } catch (err) {
      this._status('控制失败：' + (err?.message || err), '');
    }
  }

  _status(text, mode) {
    this.el.status.className = 'status' + (mode ? ` ${mode}` : '');
    this.el.statusText.textContent = text;
    clearTimeout(this._statusTimer);
    this._statusTimer = setTimeout(() => {
      this.el.status.className = 'status';
      // 右侧那段是固定的操作提示，左边只放"现在发生了什么"，不重复说同一句
      this.el.statusText.textContent = '就绪';
    }, 4200);
  }

  dispose() {
    clearTimeout(this._statusTimer);
    this.observer?.disconnect();
    this.scene.dispose();
  }
}

const DEV_ON_STATES = new Set([
  'on', 'open', 'heat', 'cool', 'heat_cool', 'auto', 'dry', 'fan_only', 'playing', 'cleaning',
]);
const HVAC_LABEL = {
  off: '关', heat: '制热', cool: '制冷', heat_cool: '自动', auto: '自动', dry: '除湿', fan_only: '送风',
};
const FAN_LABEL = { auto: '自动', low: '低', medium: '中', high: '高', silent: '静音' };
const COVER_LABEL = { open: '已打开', opening: '正在开', closed: '已关闭', closing: '正在关', stopped: '停住' };

const DOMAIN_LABEL = {
  light: '灯光',
  climate: '空调 / 地暖',
  cover: '窗帘',
  fan: '新风 / 风扇',
  switch: '开关与通道',
  button: '场景按键',
  sensor: '传感器',
  binary_sensor: '传感器',
  media_player: '影音',
};

/* ---------------- Lovelace 卡片 ---------------- */
class HdlLinkRoomCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `<style>${CSS}</style><div class="host"></div>`;
    this._host = this.shadowRoot.querySelector('.host');
  }

  static getStubConfig() {
    return { height: 520 };
  }

  setConfig(config) {
    this._config = config || {};
    this._boot();
  }

  set hass(hass) {
    this._hass = hass;
    this._boot();
    this._view?.setHass(hass);
  }

  _boot() {
    if (this._view || !this._hass || !this._config) return;
    this._host.style.height = `${this._config.height || 520}px`;
    this._host.style.display = 'block';
    this._view = new RoomView(this._host, this._config);
    this._view.setHass(this._hass);
  }

  getCardSize() {
    return 9;
  }

  disconnectedCallback() {
    this._view?.dispose();
    this._view = null;
  }
}

/* ---------------- 侧边栏面板 ---------------- */
class HdlLinkRoomPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `
      <style>${CSS}
        :host { display: block; height: 100vh; }
        .host { height: 100%; }
      </style>
      <div class="host"></div>`;
    this._host = this.shadowRoot.querySelector('.host');
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._view) this._view = new RoomView(this._host, {});
    this._view.setHass(hass);
  }

  set narrow(_v) {}

  connectedCallback() {
    // 背景交还给 HA 主题：写实场景压在纯黑底上会很割裂
    this.style.background = 'var(--primary-background-color, #eef1f3)';
  }

  disconnectedCallback() {
    this._view?.dispose();
    this._view = null;
  }
}

// 同一页面里模块可能被加载两次（extra_js_url + 面板 module_url，或开着旧页签时热更新），
// 重复 define 会抛 "already been used with this registry"，这里做成幂等。
if (!customElements.get('hdl-link-room-card')) {
  customElements.define('hdl-link-room-card', HdlLinkRoomCard);
}
if (!customElements.get('hdl-link-room-panel')) {
  customElements.define('hdl-link-room-panel', HdlLinkRoomPanel);
}

window.customCards = window.customCards || [];
window.customCards.push({
  type: 'hdl-link-room-card',
  name: 'HDL LINK 空间视图',
  description: '按户型把设备摆进 3D 空间，拖一拖就能调整位置',
  preview: false,
});

console.info('%c HDL LINK 空间视图已加载 ', 'color:#6ef2ff;background:#04121a');
