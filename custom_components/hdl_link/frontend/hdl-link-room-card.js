import * as THREE from './vendor/three.module.min.js';

const WS_GET = 'hdl_link/spatial/get';
const WS_SET = 'hdl_link/spatial/set';
const WS_TEMPLATE = 'hdl_link/spatial/template';
const WS_FLOOR = 'hdl_link/spatial/floor';
const WS_ROOM = 'hdl_link/spatial/room';
const WS_LAYOUT_EXPORT = 'hdl_link/spatial/layout/export';
const WS_LAYOUT_IMPORT = 'hdl_link/spatial/layout/import';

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

const STATEFUL_DOMAIN = /^(?:light|switch|climate|cover|fan|media_player|lock|vacuum|humidifier|water_heater|valve)\./;

const AUTO_NAME_RE = /^(?:通道|通用开关号|开关号|开关|按键|场景|回路|服务灯|灯光|灯|显示|按钮|传感器)\s*[-_#]?\s*\d+$/;
const isNamedDevice = (name) => {
  const s = String(name || '').trim();
  if (!s) return false;
  if (!/\d/.test(s)) return true;
  return !AUTO_NAME_RE.test(s);
};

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

  .wrap.neon .scene::after {
    content: ''; position: absolute; inset: 0; pointer-events: none;
    background:
      radial-gradient(115% 85% at 50% 45%, transparent 34%, rgba(4,8,14,.42) 72%, rgba(2,4,9,.78) 100%);
  }
  .labels { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }

  .labels.dragging .lbl { opacity: 0 !important; transition: opacity .08s; }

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

    will-change: transform, opacity; backface-visibility: hidden;
  }
  .lbl.on { border-color: color-mix(in srgb, var(--ui-warm) 55%, transparent); color: var(--ui-accent); }
  .lbl.sel { border-color: color-mix(in srgb, #3a78b4 70%, transparent); color: var(--ui-cool); }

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

  .wrap.sided .lbl.ftag { visibility: hidden; }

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

  .ftab.all { color: var(--ui-cool); border-color: color-mix(in srgb, #4a96b2 42%, transparent); }
  .ftab.all.active { color: #fff; background: linear-gradient(180deg, var(--ui-cool), color-mix(in srgb, var(--ui-cool) 72%, #000)); border-color: transparent; font-weight: 600; }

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

  .btn.nameBtn.active {
    color: var(--ui-accent); font-weight: 600;
    background: color-mix(in srgb, var(--ui-warm) 16%, var(--ui-glass));
    border-color: color-mix(in srgb, var(--ui-warm) 50%, transparent);
  }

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
    for (let i = 0; i < 22; i += 1) {
      g.strokeStyle = `rgba(112,78,46,${0.03 + Math.random() * 0.06})`;
      g.lineWidth = Math.random() < 0.3 ? 1.6 : 1;
      const yy = y + 5 + Math.random() * (plankH - 10);
      g.beginPath();
      g.moveTo(0, yy);
      g.bezierCurveTo(170, yy + (Math.random() - 0.5) * 7, 350, yy + (Math.random() - 0.5) * 7, 512, yy);
      g.stroke();
    }
    g.fillStyle = 'rgba(92,64,38,.34)';
    g.fillRect(0, y, 512, 1.6);
    const cut = (row % 2 ? 128 : 384) + Math.round(Math.random() * 24);
    g.fillStyle = 'rgba(92,64,38,.28)';
    g.fillRect(cut, y, 1.6, plankH);
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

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
const SHADOW_TEX = radialTex('rgba(255,255,255,1)', 'rgba(255,255,255,0)');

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
function dropMat(m) {
  if (m && !(m.userData && m.userData.shared)) m.dispose?.();
}

const WARM = new THREE.Color(0xffb066);
const COOL = new THREE.Color(0x6ef2ff);
const OFFLINE = new THREE.Color(0xece9e3);
const POOL_BASE = new THREE.Color(0xffe6c8);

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

function _hsHex(h, s) {
  const hh = ((h % 360) + 360) % 360 / 60;
  const ss = Math.min(1, Math.max(0, s / 100));
  const x = 1 - Math.abs((hh % 2) - 1);
  const seg = [[1, x, 0], [x, 1, 0], [0, 1, x], [0, x, 1], [x, 0, 1], [1, 0, x]][Math.floor(hh) % 6];
  const mixv = (v) => 1 - ss + ss * v;
  const c = (v) => Math.max(0, Math.min(255, Math.round(mixv(v) * 255)));
  return (c(seg[0]) << 16) | (c(seg[1]) << 8) | c(seg[2]);
}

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
    if (r + g + b < 3) return null;
    const c = (v) => Math.max(0, Math.min(255, Math.round(v)));
    return (c(r) << 16) | (c(g) << 8) | c(b);
  };
  const byRgb = fromArray(attrs.rgb_color);
  if (byRgb != null) return byRgb;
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

const NEON_SCENE = {
  bg: 0x070c16,
  wallIn: 0x1b2634,
  wallOut: 0x121a24,
  wallSide: 0x0e1520,
  wallTop: 0x27384a,
  floor: 0x44505c,
  tile: 0x525d68,
  floorPlan: 0x6e7a86,
  tilePlan: 0x77838f,
  edge: 0x4fe3ff,
  planFill: 0x0a1017,
  wallAlpha: 0.14,
  gridColor: 0x2f9fd6,
  gridFade: 0.3,
  ground: 0x060a12,
};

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
        float ndv = abs(dot(normalize(vN), normalize(vV)));
        a *= 0.18 + 0.82 * pow(ndv, 0.8);
        gl_FragColor = vec4(uColor, a * uStrength * uOpacity);
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 6;
  return mesh;
}

const AIR_VERT = `
  attribute vec4 aSeed;
  uniform float uTime;
  uniform float uSize;
  uniform float uDrift;
  uniform vec3 uTravel;
  varying float vA;
  void main() {
    float p = fract(aSeed.z + uTime * aSeed.w);
    vec3 pos = position + uTravel * p;
    pos.x += (aSeed.x - 0.5) * uDrift * 4.0 * p;
    pos.z += (aSeed.y - 0.5) * uDrift * 2.0 * p;
    pos.y += sin(uTime * 1.6 + aSeed.x * 11.0) * uDrift * 0.6 * p;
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
    this.allFloors = false;
    this.floorTags = [];
    this.floorBlocks = [];
    this.showNames = false;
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

    this.renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = NEON_BG;

    this.camera = new THREE.OrthographicCamera(-5, 5, 3, -3, 0.1, 300);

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
    this.panOff = { x: 0, y: 0 };
    this._yawVel = 0;
    this._pitchVel = 0;
    this.pivot = null;
    this.zoom = 1;
    this._wpp = 0.01;
    this._groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this._skyAcc = 99;

    this._bindPointer();
    this._observe();
    this._applySky();
    this._onVisibility = () => this.setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', this._onVisibility);
    this._onPageHide = () => {
      try {
        this.renderer?.forceContextLoss?.();
        this.renderer?.dispose?.();
      } catch (err) {
      }
    };
    window.addEventListener('pagehide', this._onPageHide);
    window.__hdlLink3D = () => ({
      ...this._perf(),
      devices: this.devices.length,
      rooms: this.rooms.length,
    });
    window.__hdlLinkProbe = (on) => {
      this._probeGPU = !!on;
      return this._probeGPU;
    };
    window.__hdlDbg = (fn) => {
      try {
        return fn(this.scene, this.renderer, this.camera, this);
      } catch (e) {
        return 'err:' + (e && e.message);
      }
    };
    this._aliveAt = performance.now();
    this._watchdog = setInterval(() => {
      if (!this.renderer || document.visibilityState === 'hidden') return;
      const el = this.container;
      if (!el || !el.isConnected) return;
      const box = el.getBoundingClientRect();
      if (box.width < 4 || box.height < 4) return;
      if (this._idleStopped && this._idleTimer) return;
      if (performance.now() - (this._aliveAt || 0) < 3000) return;
      this.wake(true);
    }, 2000);
    this._loop();
  }

  _tap(name, t) {
    const now = performance.now();
    if (t) {
      const d = now - t;
      const p = this._tp || (this._tp = {});
      p[name] = (p[name] || 0) + d;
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
      out.sceneS = Math.round((c.d1 || 0) * 10) / 10;
      out.gpuS = Math.round((c.gpu || 0) * 10) / 10;
      out.compS = Math.round((c.d2 || 0) * 10) / 10;
    }
    return out;
  }

  _frameStats() {
    const ft = this._ft;
    if (!ft || ft.length < 6) return null;
    const v = ft.filter((x) => x < 200).slice().sort((a, b) => a - b);
    if (v.length < 6) return null;
    const q = (k) => Math.round(v[Math.min(v.length - 1, Math.floor(v.length * k))] * 10) / 10;
    return { n: v.length, p50: q(0.5), p90: q(0.9), max: Math.round(v[v.length - 1]) };
  }

  _pushPerf(now, force) {
    if (!this.container) return;
    const at = typeof now === 'number' ? now : performance.now();
    if (!force && at - (this._perfAt || 0) < 3000) return;
    this._perfAt = at;
    let snap = null;
    try {
      snap = this._perf();
      this.container.dataset.hdlPerf = JSON.stringify(snap);
    } catch (err) {
    }
    this._tp = null;
    this._tpN = 0;
  }

  _settleQuality(avgMs) {
    if (!avgMs) return;
    const fps = 1000 / avgMs;
    this._lastDragFps = Math.round(fps * 10) / 10;
    this._lastDragMs = Math.round(avgMs * 10) / 10;
    const scale = this._dragScale || 1;
    let next = scale;
    if (fps < 40) next = Math.max(0.75, scale * 0.9);
    else if (fps >= 58 && scale < 1) next = Math.min(1, scale * 1.05);
    if (Math.abs(next - scale) < 0.03) return;
    this._dragScale = next;
  }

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
          texBytes += (im.width || 0) * (im.height || 0) * 4 * 1.34;
        });
      });
    });
    const dom = this.renderer?.domElement;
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
      drawMs: this._drawMs ? Math.round(this._drawMs * 10) / 10 : null,
      ph: this._phases(),
      ft: this._frameStats(),
      fps: this._fpsVal ? Math.round(this._fpsVal * 10) / 10 : null,
      idle: !!this._idleStopped,
      throttled: !!this._throttled,
      dragFps: this._lastDragFps ?? null,
      dragMs: this._lastDragMs ?? null,
      dragK: Math.round((this._dragScale || 1) * 100) / 100,
      dragN: this._dragN || null,
      rsz: this._rszMs ?? null,
      shadow: this.renderer?.shadowMap?.enabled ?? null,
      shadowPending: !!this._shadowPending,
      fov: this._fitVals ? Math.round(this._fitVals.viewH * 1000) / 1000 : null,
      fits: this._fitN || 0,
      zoom: Math.round((this.zoom || 1) * 1000) / 1000,
      pivot: this.pivot ? [Math.round(this.pivot.x * 100) / 100, Math.round(this.pivot.z * 100) / 100] : null,
      view: [
        Math.round(this.viewYaw * 100) / 100,
        Math.round(this.viewPitch * 100) / 100,
        this._interacting ? 1 : 0,
        Math.round((this._yawVel || 0) * 100) / 100,
      ],
      anim: this._animWhy || null,
      mem: this._memEstimate(),
    };
  }

  _applySky() {
    const now = new Date();
    const hour = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
    const sky = skyAt(hour);
    const plan = this.viewMode === 'plan';
    const neon = this.skin === 'neon';
    this.sky = sky;

    if (neon) {
      if (this.scene.background !== NEON_BG) this.scene.background = NEON_BG;
      this.renderer.toneMappingExposure = plan ? 1.08 : 1.2;
      if (this.keyLight) {
        this.keyLight.color.set(0xd6e6ff);
        this.keyLight.intensity = plan ? 2.1 : 2.05;
        this.keyLight.castShadow = !plan;
      }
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
      this.keyLight.intensity = plan ? 2.2 : sky.key;
      this.keyLight.castShadow = !plan;
    }
    if (this.hemiLight) this.hemiLight.intensity = plan ? 0.7 : sky.hemi;
    if (this.ambLight) this.ambLight.intensity = plan ? 0.34 : sky.amb;
    if (this.fillLight) {
      this.fillLight.intensity = plan ? 0.3 : sky.fill;
      this.fillLight.color.setHex(sky.night > 0.5 ? 0xb9cbe6 : 0xdde9f4);
    }
    if (this.hooks.onSky) this.hooks.onSky(sky);
    const planChanged = this._planShadow !== plan;
    this._planShadow = plan;
    if (planChanged) this._dirtyShadow();
  }

  _dirtyShadow() {
    if (!this.renderer || !this.renderer.shadowMap) return;
    const sm = this.renderer.shadowMap;
    sm.enabled = false;
    this._shadowPending = true;
    if (this._shadowTimer) clearTimeout(this._shadowTimer);
    this._shadowTimer = setTimeout(() => {
      this._shadowTimer = null;
      this._shadowPending = false;
      if (!this.renderer) return;
      if (this._interacting) {
        this._dirtyShadow();
        return;
      }
      this.renderer.shadowMap.enabled = !this._noShadow();
      this.renderer.shadowMap.needsUpdate = true;
      this._kick();
    }, 200);
  }

  _observe() {
    this.ro = new ResizeObserver(() => this._resize());
    this.ro.observe(this.container);
    this._resize();
  }

  _resize(force) {
    if (!this.renderer) return;
    const w = this.container.clientWidth || 600;
    const h = this.container.clientHeight || 400;
    if (this._shrunk && document.visibilityState === 'hidden') {
      this.width = w;
      this.height = h;
      this.renderer.setSize(64, 64, false);
      return;
    }
    if (!force && w === this.width && h === this.height && this._ratio) return;
    this.width = w;
    this.height = h;
    const dprNow = window.devicePixelRatio || 1;
    const dprCap = Math.min(dprNow, 2);
    const lo = Math.min(1.15, dprNow);
    const budget = 4.6e6;
    const base = Math.max(lo, Math.min(dprCap, Math.sqrt(budget / Math.max(1, w * h))));
    this._baseRatio = base;
    this._heavyK = 1;
    const full = Math.round(base * this._heavyK * 20) / 20;
    const ratio = Math.max(lo, Math.min(dprCap, full));
    if (!this._ratio || Math.abs(ratio - this._ratio) > 0.06 || force) {
      this._ratio = ratio;
      this.renderer.setPixelRatio(ratio);
    }
    this._dragScaled = false;
    this.renderer.setSize(w, h, false);
    this._initPost();
    const asp = w / Math.max(h, 1);
    if (Math.abs(asp - (this._fitAspect || 0)) > 0.012) this._fitCamera();
    else this._placeCamera(this._fitVals);
  }

  _dragK() {
    if (!this.allFloors || this.viewMode === 'plan') return 1;
    return this._dragScale || 1;
  }

  _dragPixelCap() {
    if (!this.width || !this.height) return 1.15;
    const heavy = this.allFloors && this.viewMode !== 'plan';
    const budget = heavy ? 5.2e5 : 1.15e6;
    const v = Math.sqrt(budget / Math.max(1, this.width * this.height));
    return Math.min(1.2, Math.max(0.42, Math.round(v * 20) / 20));
  }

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
        if (l.userData.batchHeld) return;
        l.visible = !hide && !plan;
      });
    });
    this.devices.forEach((dev) => {
      if (dev.mouth) dev.mouth.visible = !hide;
      if (dev.vent) dev.vent.visible = !hide;
      if (dev.airPad) dev.airPad.visible = !hide && !plan;
    });
  }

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
      if (o.isSprite) {
        ghost.push(o);
        return;
      }
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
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
    };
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
    soft.forEach((bucket) => {
      const base = bucket.base;
      const mat = base.clone();
      mat.userData = {};
      mat.vertexColors = true;
      const mesh = this._bakeBatch(bucket.items, mat, !!base.map);
      if (mesh) made.push(mesh);
    });
    made.forEach((mesh) => {
      mesh.visible = false;
      if (mesh.material.transparent) mesh.renderOrder = 2;
      group.add(mesh);
    });
    shell.add(group);
    this._mBatchGroup = group;
    this._mBatchMeshes = made;
    this._mBatchOrig = orig;
    this._mBatchGhost = ghost;
    if (made.length) {
      this._batchOn(true);
      this._draw();
      this._batchOn(false);
    }
  }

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

  _applyDragRatio() {
    this._dragScaled = false;
  }

  _initPost() {
    const r = this.renderer;
    if (!r) return;
    const size = r.getDrawingBufferSize(new THREE.Vector2());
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
    this._rtMain = new THREE.WebGLRenderTarget(w, h, { ...opts, samples: 2 });
    this._rtFast = new THREE.WebGLRenderTarget(w, h, { ...opts, samples: 0 });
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

  _blit(mat, target) {
    this._postQuad.material = mat;
    this.renderer.setRenderTarget(target || null);
    this.renderer.clear();
    this.renderer.render(this._postScene, this._postCam);
  }

  _draw() {
    const r = this.renderer;
    if (this._matComp && this._rtMain) {
      const u = this._matComp.uniforms;
      u.uAA.value = this._interacting || this._gliding || this._windOnly ? 1 : 0;
      u.uTexel.value.set(1 / this._rtMain.width, 1 / this._rtMain.height);
    }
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
    const fast = (this._interacting || this._gliding || this._windOnly) && this._rtFast;
    if (fast) {
      r.setRenderTarget(this._rtFast);
      r.clear();
      let __d = performance.now();
      r.render(this.scene, this.camera);
      __d = this._tap('d1', __d);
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
      r.setRenderTarget(null);
      r.render(this.scene, this.camera);
      return;
    }
    r.setRenderTarget(this._rtMain);
    r.clear();
    r.render(this.scene, this.camera);
    this._sceneCalls = r.info.render.calls;
    this._sceneTris = r.info.render.triangles;

    if (this.viewMode === 'plan') {
      bloomComp(this._rtMain.texture, 0);
      return;
    }
    bloomComp(this._rtMain.texture, this.allFloors ? 0.9 : 0.8);
  }

  _beginInteract() {
    if (this._interacting) {
      this._interactAt = performance.now();
      return;
    }
    this._interacting = true;
    this._interactAt = performance.now();
    this._dragDt = 0;
    this._dragN = 0;
    this._dragPrev = performance.now();
    if (this.labelHost) this.labelHost.classList.add('dragging');
    if (this._zoomTo) {
      this.zoom = this._zoomTo;
      this._zoomTo = null;
      this._placeCamera(this._fitVals);
    }
    clearTimeout(this._restoreTimer);
    this._applyDragRatio();
    this._motionLite(true);
    const kind = this._interactKind;
    this._batchOn(kind === 'orbit' || kind === 'pan');
    this._kick();
  }

  _endInteract() {
    if (!this._interacting) return;
    this._interacting = false;
    this._motionLite(false);
    if (this.renderer && !this._shadowPending) this.renderer.shadowMap.enabled = !this._noShadow();
    this._labelsBack = !!this.labelHost;
    const dragN = this._dragN || 0;
    if (dragN >= 12) this._settleQuality(this._dragDt / (dragN - 4));
    this._dragDt = 0;
    this._dragN = 0;
    if (this._dragScaled) this._queueRestore(170);
    this._pushPerf(0, true);
    this._lastPaint = performance.now();
    this.wake(true);
  }

  _queueRestore(delay, tries) {
    clearTimeout(this._restoreTimer);
    const n = tries || 0;
    this._restoreTimer = setTimeout(() => {
      if (this._interacting || !this.renderer) return;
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
      const ry = r.y0 || 0;
      y0 = Math.min(y0, ry);
      y1 = Math.max(y1, ry + r.h);
    });
    const b = { x0, x1, z0, z1, h, y0, y1: Math.max(y1, h) };
    this._bCache = { ver: this._roomVer, b };
    return b;
  }

  _viewCenter(b) {
    const c = this._fitCenter || (this._fitCenter = new THREE.Vector3());
    const pv = this.pivot;
    const cy = pv
      ? (pv.y0 || 0) + b.h * 0.3
      : this.allFloors
        ? ((b.y0 || 0) + (b.y1 || b.h)) / 2
        : b.h * 0.42;
    c.set(pv ? pv.x : (b.x0 + b.x1) / 2, cy, pv ? pv.z : (b.z0 + b.z1) / 2);
    return c;
  }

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
      const need = Math.max(
        x1 / f.regionRight,
        x0 / f.regionLeft,
        y1 / f.regionTop,
        y0 / f.regionBottom
      );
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

    const plan3 = this.viewMode === 'plan';
    const bottomY = plan3 ? 0 : b.y0 || 0;
    const topY = plan3
      ? 0.02
      : (b.y0 || 0) + Math.max((b.y1 || b.h) - (b.y0 || 0), 1.2) * 0.92;
    const pv = this.pivot;
    let fitCx;
    let fitCz;
    let fitR;
    if (pv) {
      fitCx = pv.x;
      fitCz = pv.z;
      fitR = (this.viewMode === 'plan' ? 3.4 : 3.8) * 1.12;
    } else {
      fitCx = (b.x0 + b.x1) / 2;
      fitCz = (b.z0 + b.z1) / 2;
      fitR = Math.hypot((b.x1 - b.x0) / 2, (b.z1 - b.z0) / 2);
    }
    fitR = Math.max(fitR, 1);
    const ckey = `${b.x0}|${b.x1}|${b.z0}|${b.z1}|${b.h}|${bottomY}|${topY}|${pv ? pv.x + ',' + pv.z : ''}`;
    if (this._cornerKey !== ckey) {
      this._cornerKey = ckey;
      const cs = [];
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
    const v = this._fitV || (this._fitV = new THREE.Vector3());

    const padTop = Math.min(104, H * 0.24);
    const padBottom = Math.min(62, H * 0.15);
    const padSide = this.viewMode === 'plan' ? Math.min(this.insetLeft || 0, W * 0.42) : 0;
    const padEdge = this.allFloors ? Math.min(30, W * 0.035) : Math.min(22, W * 0.028);
    let regionLeft = -1 + (2 * padEdge) / W;
    let regionRight = 0.90 - (2 * padSide) / W - (2 * padEdge) / W;
    let regionTop = 1 - (2 * padTop) / H;
    let regionBottom = -1 + (2 * padBottom) / H;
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

    const spanY = Math.max(topY - bottomY, b.h);
    const seedH = Math.max(spanY, Math.abs(b.z1 - b.z0) + spanY) * 2.2;
    const ndcInto = (p) => v.copy(p).applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix);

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

    const base = fitAt(this.viewPitch, 0);
    const viewW = base.vw;
    const viewH = base.vh;

    this._fitN = (this._fitN || 0) + 1;
    this._fitAspect = W / Math.max(H, 1);
    this._fitPitch = this.viewPitch;
    this._fitPitchUsed = this.viewPitch;
    this._fitVals = {
      viewW,
      viewH,
      sx: base.sx,
      sy: base.sy,
      cx: center.x,
      cy: center.y,
      cz: center.z,
      regionLeft,
      regionRight,
      regionTop,
      regionBottom,
      regionH,
      regionW,
      aspect,
    };
    this._placeCamera(this._fitVals);
  }

  _clampPan() {    const lim = Math.max(this.width, this.height) * 1.2;
    this.panOff.x = Math.max(-lim, Math.min(lim, this.panOff.x));
    this.panOff.y = Math.max(-lim, Math.min(lim, this.panOff.y));
  }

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
      y0: Number(r.y0) || 0,
      furn: r.furn || {},
      floor_tag: r.floor_tag || '',
    }));
    this.floorBlocks = floor?.blocks || [];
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
    if (this.pivot) {
      this.pivot = null;
      this._paintPivot();
    }
    this._camAt = null;
    this.zoom = 1;
    this._roomVer = (this._roomVer || 0) + 1;
    if (this._selRoomId) this.selRoom = rooms.find((r) => r.id === this._selRoomId) || null;
    const tA = performance.now();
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
    this._pointPool?.forEach((pl) => {
      pl.intensity = 0;
      if (pl.parent !== this.scene) this.scene.add(pl);
    });
    while (this.shell.children.length) {
      const child = this.shell.children.pop();
      const dropGeo = (gg) => {
        if (gg && !gg.userData?.shared) gg.dispose?.();
      };
      child.traverse?.((o) => {
        dropGeo(o.geometry);
        if (o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach((m) => {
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

  _buildFloorTags() {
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
        slab.renderOrder = 9;
        group.add(slab);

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
    base.renderOrder = -20;
    group.add(base);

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
        if (ox > 0.3) {
          const gz = Math.max(a.z0, b.z0) - Math.min(a.z1, b.z1);
          if (gz > 0.005 && gz < 0.9) {
            const sx0 = Math.max(a.x0, b.x0) - 0.02;
            const sx1 = Math.min(a.x1, b.x1) + 0.02;
            bridge(sx0, sx1, Math.min(a.z1, b.z1) - 0.02, Math.max(a.z0, b.z0) + 0.02);
          }
        }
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
    const baseY = room.y0 || 0;
    g.position.set(room.x, baseY, room.z);
    this.shell.add(g);

    const neon = this.skin === 'neon';

    const { w, d, h } = room;
    const X0 = -w / 2, X1 = w / 2, Z0 = -d / 2, Z1 = d / 2;

    const slabH = 0.14;
    const slabSide = std(neon ? 0x0c131c : 0xd8d3ca, { roughness: 0.95 });
    const slabTop = std(neon ? 0x070d13 : 0x2f2b26, { roughness: 0.99 });
    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(w, slabH, d),
      [slabSide, slabSide, slabTop, slabSide, slabSide, slabSide]
    );
    slab.position.y = -slabH / 2;
    slab.receiveShadow = true;
    g.add(slab);

    const type0 = String(room.type || '').toLowerCase();
    const storageRoom = type0 === 'storage';
    const useTile = type0 === 'kitchen' || type0 === 'bath' || storageRoom;
    const texScale = useTile ? 1.2 : 2.4;
    const rx = Math.max(1, w / texScale);
    const ry = Math.max(1, d / texScale);
    const floorGeo = new THREE.PlaneGeometry(w - 0.02, d - 0.02);
    const uv = floorGeo.attributes.uv;
    for (let i = 0; i < uv.count; i += 1) uv.setXY(i, uv.getX(i) * rx, uv.getY(i) * ry);
    uv.needsUpdate = true;
    const flat = neon && this.allFloors;
    const floor = new THREE.Mesh(
      floorGeo,
      new THREE.MeshPhongMaterial({
        color: neon
          ? (this.viewMode === 'plan'
            ? (useTile ? NEON_SCENE.tilePlan : NEON_SCENE.floorPlan)
            : flat ? 0x39464f : storageRoom ? 0x565d64 : useTile ? NEON_SCENE.tile : NEON_SCENE.floor)
          : 0xffffff,
        map: flat ? null : useTile ? TILE_TEX : FLOOR_TEX,
        shininess: neon ? (flat ? 46 : 18) : 14,
        specular: new THREE.Color(neon ? 0x18232b : 0x121212),
      })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0.003;
    floor.receiveShadow = true;
    floor.renderOrder = 0;
    g.add(floor);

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
      rim.renderOrder = 2;
      g.add(rim);
    }

    const nearH = Math.min(0.58, h * 0.21);

    const IN_C = new THREE.Color(neon ? NEON_SCENE.wallIn : WALL_IN_HEX);
    const OUT_C = new THREE.Color(neon ? NEON_SCENE.wallOut : WALL_OUT_HEX);
    const SIDE_C = new THREE.Color(neon ? NEON_SCENE.wallSide : WALL_SIDE_HEX);
    const TOP_C = new THREE.Color(neon ? NEON_SCENE.wallTop : WALL_TOP_HEX);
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
      let wallMat;
      if (neon) {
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
      mesh.castShadow = !neon;
      mesh.receiveShadow = !neon;
      mesh.renderOrder = 3;
      g.add(mesh);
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

    const walls = [
      buildWall([
        { w: w + 0.2, h, d: 0.1, x: 0, y: h / 2, z: Z0 - 0.05, dir: 'back' },
        { w: 0.1, h, d: d + 0.1, x: X0 - 0.05, y: h / 2, z: 0, dir: 'left' },
      ]),
    ];
    const paras = [
      buildWall([
        { w: w + 0.2, h: nearH, d: 0.1, x: 0, y: nearH / 2, z: Z1 + 0.05, dir: 'front' },
        { w: 0.1, h: nearH, d: d + 0.1, x: X1 + 0.05, y: nearH / 2, z: 0, dir: 'right' },
      ]),
    ];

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

    const topLines = [];
    const line = (pts, color, opacity, isTop) => {
      const geo = new THREE.BufferGeometry().setFromPoints(
        pts.map((p) => new THREE.Vector3(p[0], p[1], p[2]))
      );
      const obj = new THREE.Line(
        geo,
        new THREE.LineBasicMaterial({ color, transparent: true, opacity })
      );
      obj.renderOrder = 4;
      g.add(obj);
      if (isTop) topLines.push(obj);
    };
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

      const seg = [
        [X0, h - 0.014, Z0 + 0.02], [X1, h - 0.014, Z0 + 0.02],
        [X0 + 0.02, h - 0.014, Z0], [X0 + 0.02, h - 0.014, Z1],
        [X0, nearH + 0.004, Z1 - 0.02], [X1, nearH + 0.004, Z1 - 0.02],
        [X1 - 0.02, nearH + 0.004, Z0 + 0.02], [X1 - 0.02, nearH + 0.004, Z1 - 0.02],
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

    const furn = buildFurniture(room);
    furn.children.forEach((piece) => {
      piece.userData.roomId = room.id;
      piece.traverse((o) => {
        o.userData.piece = piece;
        o.userData.roomId = room.id;
        if (o.isMesh && !o.material?.transparent) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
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
    let furnNode = furn;
    if (neon && this.allFloors) {
      const merged = this._mergeFurniture(furn);
      if (merged) {
        g.remove(furn);
        furnNode = merged;
        g.add(merged);
      }
    }

    const label = document.createElement('div');
    label.className = 'lbl room';
    label.textContent = room.name;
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
        floor: new THREE.Plane(new THREE.Vector3(0, 1, 0), -baseY),
        ceiling: new THREE.Plane(new THREE.Vector3(0, -1, 0), baseY + h),
        wall: new THREE.Plane(new THREE.Vector3(0, 0, 1), d / 2 - room.z),
        left: new THREE.Plane(new THREE.Vector3(1, 0, 0), w / 2 - room.x),
        right: new THREE.Plane(new THREE.Vector3(-1, 0, 0), room.x + w / 2),
      },
    });
  }

  roomById(id) {
    return this.rooms.find((r) => r.id === id) || this.rooms[0] || null;
  }

  _mergeFurniture(root) {
    if (!root) return null;
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const list = [];
    root.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      const m = o.material;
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
    list.forEach((o) => o.removeFromParent());
    return mesh;
  }

  _worldPos(room, item) {    return new THREE.Vector3(room.x + item.x, item.y + (room.y0 || 0), room.z + item.z);
  }

  setDevices(list) {
    const tDev = performance.now();
    const keep = new Map(this.devices.map((d) => [d.entity_id, d]));
    const next = [];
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
      if (dev.airWorld && dev.air) {
        if (dev.airKind === 'jet') {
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
          dev.air.position.set(dev.targetPos.x, (room.y0 || 0) + 0.02, dev.targetPos.z);
        }
      }
      if (dev.airPadWorld && dev.airPad) {
        const mates = this.devices.filter((d) => d && d.floorHeat && d.room === room).length;
        const ps = Math.min(room.w || 3, room.d || 3) * (mates > 1 ? 0.46 : 0.88);
        dev.airPad.position.set(dev.targetPos.x, (room.y0 || 0) + 0.03, dev.targetPos.z);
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
    label.dataset.raw = '1';
    label.textContent = item.name;
    this.labelHost.appendChild(label);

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
      halo.renderOrder = 7;
      g.add(halo);
      dev.halo = halo;

    } else if (dev.domain === 'light') {
      if (dev.surface === 'wall' || dev.surface === 'left' || dev.surface === 'right') {
        const back = new THREE.Mesh(
          new THREE.BoxGeometry(0.16, 0.34, 0.055),
          std(0xe9e4da, { roughness: 0.5, metalness: 0.12 })
        );
        back.position.set(0, 0, 0.03);
        back.castShadow = true;
        g.add(back);
        dev.body = back;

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
        dev.shadeMix = 0.9;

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

      if (dev.surface === 'left') g.rotation.y = Math.PI / 2;
      else if (dev.surface === 'right') g.rotation.y = -Math.PI / 2;

    } else if (dev.domain === 'climate') {
      dev.floorHeat = /地暖|地热|floor\s*heat|floorheating/i.test(dev.name || '');
      dev.airColor = new THREE.Color(0x9fdcff);
      if (dev.floorHeat) {
        const box = new THREE.Mesh(
          new THREE.BoxGeometry(0.36, 0.26, 0.09),
          std(0xf2f0ec, { roughness: 0.45, metalness: 0.08 })
        );
        box.castShadow = true;
        g.add(box);
        dev.body = box;

        const panel = new THREE.Mesh(
          new THREE.BoxGeometry(0.3, 0.2, 0.012),
          std(0x33404f, { roughness: 0.6, metalness: 0.3 })
        );
        panel.position.z = 0.05;
        g.add(panel);

        const bar = new THREE.Mesh(
          new THREE.BoxGeometry(0.24, 0.018, 0.008),
          std(0x9aa7b4, { roughness: 0.35, metalness: 0.6 })
        );
        bar.position.set(0, 0.058, 0.058);
        g.add(bar);

        [-0.09, -0.03, 0.03, 0.09].forEach((x) => {
          const pipe = new THREE.Mesh(
            new THREE.CylinderGeometry(0.011, 0.011, 0.16, 8),
            std(0xb9c2cb, { roughness: 0.3, metalness: 0.7 })
          );
          pipe.position.set(x, -0.19, 0.042);
          g.add(pipe);
        });
      } else {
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
      }

      const rm = dev.room || {};
      if (dev.floorHeat) {
        const rise = makeAirRise(rm);
        this.scene.add(rise);
        dev.air = rise;
        dev.airWorld = true;
        const pad = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: HALO_TEX, color: 0xff9a4d, transparent: true, opacity: 0,
            blending: THREE.AdditiveBlending, depthWrite: false,
          })
        );
        const padSize = Math.min(rm.w || 3, rm.d || 3) * 0.55;
        pad.scale.set(padSize, padSize, 1);
        pad.position.set(0, 0.03, 0);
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
      dev.panels = [];
      const alongX = dev.surface === 'wall' || dev.surface === 'back' || dev.surface === 'front';
      for (let i = 0; i < 4; i += 1) {
        const m = new THREE.MeshStandardMaterial({
          color: 0xb8c7d6, roughness: 0.95, metalness: 0.0,
          side: THREE.DoubleSide, transparent: true, opacity: 0.86, depthWrite: false,
          emissive: 0x1d2a36, emissiveIntensity: 0.35,
        });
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
        new THREE.BoxGeometry(alongX ? 1.94 : 0.09, 0.07, alongX ? 0.09 : 1.94),
        std(0xaab4bd, { metalness: 0.8, roughness: 0.3 })
      );
      g.add(rod);
      dev.rod = rod;
      dev.coverAlongX = alongX;
      dev.coverPos = -1;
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
    const topW = Math.max(1.2, h - 0.24);
    const botW = 0.08;
    const hh = Math.max(0.6, Math.min(2.45, topW - botW));
    const cy = (topW + botW) / 2 - dev.targetPos.y;
    const alongX = !!dev.coverAlongX;
    const room = dev.room || {};
    const wallLen = (alongX ? Number(room.w) : Number(room.d)) || 3;
    const centerW = alongX ? Number(room.x) || 0 : Number(room.z) || 0;
    const me = alongX ? dev.targetPos.x : dev.targetPos.z;
    let gap = Infinity;
    (this._coverPeers || []).forEach((o) => {
      if (!o || o.id === dev.entity_id) return;
      if (o.ax !== alongX || o.s !== (dev.surface || '')) return;
      if (alongX ? o.w !== wallLen || o.cx !== centerW : o.d !== wallLen || o.cz !== centerW) return;
      const om = alongX ? o.x : o.z;
      gap = Math.min(gap, Math.abs(om - me));
    });
    const span = Math.min(wallLen * 0.78, Number.isFinite(gap) ? gap * 1.04 : Infinity, wallLen - 0.12);
    const FULL = Math.max(0.32, span);
    const pos = typeof dev.coverPos === 'number' && dev.coverPos >= 0 ? dev.coverPos : 0;
    const cover = Math.max(0, Math.min(1, 1 - pos / 100));
    const w = Math.max(0.12, (cover * FULL) / 4);
    const limit = Math.max(0, (wallLen - FULL) / 2 - 0.02);
    const pinned = Math.max(-limit, Math.min(limit, me - centerW));
    const center = pinned - (me - centerW);
    const nx = dev.surface === 'left' ? 0.06 : dev.surface === 'right' ? -0.06 : 0;
    const nz = dev.surface === 'wall' || dev.surface === 'back' ? 0.06 : dev.surface === 'front' ? -0.06 : 0;
    dev.panels.forEach((panel, i) => {
      const side = i < 2 ? -1 : 1;
      const k = i % 2;
      const off = center + side * (FULL / 2 - w * (k + 0.5));
      if (alongX) panel.position.set(off, cy, nz);
      else panel.position.set(nx, cy, off);
      panel.scale.set(w, hh, 1);
    });
    if (dev.rod) {
      const rodLen = Math.min(FULL + 0.12, wallLen - 0.04);
      const rl = rodLen / 1.94;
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
    m.renderOrder = 5;
    return m;
  }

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

  _removeDevice(dev) {
    this.scene.remove(dev.group);
    this.scene.remove(dev.hit);
    dev.hit.geometry.dispose();
    dev.hit.material.dispose();
    dev.label.remove();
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

  pruneDevicePool(aliveIds) {
    if (!this._devPool?.size) return;
    const alive = new Set(aliveIds);
    for (const [eid, dev] of Array.from(this._devPool)) {
      if (alive.has(eid)) continue;
      this._devPool.delete(eid);
      this._removeDevice(dev);
    }
  }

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
          const hex = lightColorHex(state.attributes);
          dev.colorTarget.setHex(hex == null ? 0xffb066 : hex);
        } else if (domain === 'climate') {
          on = state.state !== 'off' && state.state !== 'unavailable';
          const act = String(state.attributes.hvac_action || state.state || '');
          const fan = String(state.attributes.fan_mode || '');
          const boost = /high|turbo|强/.test(fan) ? 1 : /low|低/.test(fan) ? 0.72 : 0.88;
          level = on ? (act === 'idle' ? 0.3 : boost) : 0;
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

  _bindPointer() {
    const el = this.renderer.domElement;
    let orbit = null;
    let drag = null;
    let roomDrag = null;
    let furnDrag = null;
    let moved = false;
    let swallowClick = false;
    let pendSel = null;
    let pendFocus;

    const setPointer = (ev) => {
      const rect = el.getBoundingClientRect();
      this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    };

    const capture = (id) => {
      try {
        el.setPointerCapture?.(id);
      } catch (err) {
      }
    };
    const release = (id) => {
      try {
        el.releasePointerCapture?.(id);
      } catch (err) {
      }
    };

    el.addEventListener('pointermove', (ev) => {
      if (this._interacting) this._interactAt = performance.now();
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
        this._interactKind = orbit.pan ? 'pan' : 'orbit';
        this._beginInteract();
        if (orbit.pan) {
          const px = ev.clientX - orbit.x;
          const py = ev.clientY - orbit.y;
          orbit.x = ev.clientX;
          orbit.y = ev.clientY;
          this.panOff.x -= px;
          this.panOff.y += py;
          this._clampPan();
          this._placeCamera(this._fitVals);
          return;
        }
        const prevYaw = this.targetYaw;
        const prevPitch = this.targetPitch;
        this.targetYaw = orbit.yaw - dx * 0.0030;
        this.targetPitch = THREE.MathUtils.clamp(orbit.pitch + dy * 0.0032, 0.16, 1.46);
        const nowT = performance.now();
        const span = Math.max(8, nowT - (orbit.t || nowT));
        orbit.t = nowT;
        this._yawVel = THREE.MathUtils.clamp(((this.targetYaw - prevYaw) / span) * 1000, -3, 3);
        this._pitchVel = THREE.MathUtils.clamp(((this.targetPitch - prevPitch) / span) * 1000, -2, 2);
        return;
      }

      const hovNow = performance.now();
      if (hovNow - (this._hoverAt || 0) < 45) return;
      this._hoverAt = hovNow;
      setPointer(ev);
      const dev = this._pick(ev);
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
      el.style.cursor = dev ? 'pointer' : 'grab';
    });

    el.addEventListener('dblclick', () => {
      if (this.layoutMode) return;
      if (this.pivot) {
        this.pivot = null;
        this._paintPivot();
      }
      this.panOff.x = 0;
      this.panOff.y = 0;
      this.zoom = 1;
      this._zoomTo = null;
      this.viewYaw = this.targetYaw = Math.PI / 4;
      this.viewPitch = this.targetPitch = 1.1;
      this._cornerKey = null;
      this._camAt = null;
      this._fitCamera();
      this._kick();
    });

    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 && ev.button !== 1 && ev.button !== 2) return;
      const panKey = ev.button !== 0 || ev.shiftKey;
      setPointer(ev);
      moved = false;
      pendFocus = undefined;
      this._yawVel = 0;
      this._pitchVel = 0;
      this._kick();

      if (this.layoutMode && !panKey) {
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

      drag = null;
      if (panKey) {
        orbit = { x: ev.clientX, y: ev.clientY, pan: true };
        capture(ev.pointerId);
        return;
      }
      const dev = this._pick(ev);
      const focus = dev ? null : this._pickFocus(ev.clientX, ev.clientY);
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

    el.addEventListener('contextmenu', (ev) => ev.preventDefault());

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
        this._zoomTo = null;
        this.zoom = next;
        try {
          const rect = el.getBoundingClientRect();
          const nx = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
          const ny = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
          const gain = (1 - k) / k;
          this.panOff.x += nx * gain * this.width * 0.5;
          this.panOff.y += ny * gain * this.height * 0.5;
          this._clampPan();
        } catch (err) {
        }
        this._placeCamera(this._fitVals);
        this._kick();
      },
      { passive: false }
    );

    el.addEventListener('pointerup', (ev) => {
      el.style.cursor = this.layoutMode ? 'move' : '';
      release(ev.pointerId);
      this._endInteract();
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
      if (drag && moved) {
        this.hooks.onDrop?.(drag.dev, drag.dev.targetPos);
      }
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
        const dev = this._pick(ev);
        if (dev) {
          this.hooks.onPick?.(dev);
          return;
        }
        const r = this._pickRoom(ev.clientX, ev.clientY);
        this.selectRoom(r?.room || null);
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

  _projectDevice(dev, pointer2) {
    const room = dev.room || this.rooms[0];
    if (!room) return null;
    const shell = this.roomShells.get(room.id);
    if (!shell) return null;
    const plane = shell.planes[dev.surface] || shell.planes.wall;
    this.ray.setFromCamera(pointer2 || this.pointer, this.camera);
    const hit = new THREE.Vector3();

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

  setViewMode(mode) {
    const plan = mode === 'plan';
    this.viewMode = plan ? 'plan' : '3d';
    this.layoutMode = plan && !this.allFloors;
    this.panOff.x = 0;
    this.panOff.y = 0;
    this.zoom = 1;
    this._camAt = null;
    if (plan) {
      this.pivot = null;
      this._paintPivot();
      this.viewYaw = this.targetYaw = 0;
      this.viewPitch = this.targetPitch = 1.45;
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

  _noShadow() {
    return !!(this.allFloors && this.viewMode !== 'plan');
  }

  _applyViewVisuals() {
    const plan = this.viewMode === 'plan';
    const lean = this.allFloors && !plan;
    this._pointPool.forEach((pl, i) => {
      if (i >= 2) pl.visible = !lean;
    });
    this.devices.forEach((dev) => {
      dev.group.scale.set(plan ? 0.55 : 1, plan ? 0.02 : 1, plan ? 0.55 : 1);
      dev.group.position.y = plan ? 0.02 : dev.targetPos.y;
      if (dev.cone) dev.cone.visible = !plan && !lean;
      if (dev.outer) dev.outer.visible = !plan && !lean;
      if (dev.wallGlow) dev.wallGlow.visible = !plan && !lean;
      if (dev.hit) {
        dev.hit.position.set(
          dev.targetPos.x,
          plan ? 0.02 : dev.targetPos.y,
          dev.targetPos.z
        );
        dev.hit.scale.setScalar(plan ? 1.4 : 1);
      }
      if (dev.pool) {
        dev.pool.position.y = plan ? 0 : dev.poolY;
        dev.pool.visible = !plan;
      }
      if (dev.halo) {
        dev.halo.visible = !plan;
        const hs = lean ? 2.4 : 1.45;
        if (dev.halo.userData.k !== hs) {
          dev.halo.userData.k = hs;
          dev.halo.scale.setScalar(hs);
        }
      }
      if (dev.air && dev.airWorld) dev.air.visible = !plan && dev.level > 0.02;
      if (dev.airPad && dev.airPadWorld) dev.airPad.visible = !plan;
      const txt = plan ? dev.short || dev.name : dev.name;
      if (dev.label.textContent !== txt) dev.label.textContent = txt;
    });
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
      (shell.tops || []).forEach((l) => (l.visible = !plan));
      if (shell.edge) shell.edge.material.opacity = plan ? 0.85 : lean ? 0.72 : 0.5;
    });
    if (this._planFill) this._planFill.visible = plan;
    if (this._site) this._site.visible = !plan;
    const heavy = this.allFloors && !plan;
    if (this.renderer && !this._interacting) {
      this.renderer.shadowMap.enabled = !heavy;
      this._shadowPending = heavy;
    }
    if (this._heavyView !== heavy) {
      this._heavyView = heavy;
      if (this.renderer) this._resize(true);
    }
    this._applySky();
    this.scene?.updateMatrixWorld(true);
  }

  setInsetLeft(px) {
    this.insetLeft = Math.max(0, Number(px) || 0);
    if (this.viewMode === 'plan') this._fitCamera();
  }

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
      const on = (this.layoutMode || this.allFloors) && this.selRoom && this.selRoom.id === id;
      const bad = this._overlapRoom && this._overlapRoom.id === id && this._overlaps(this._overlapRoom) > 0.02;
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
          if (mm.vertexColors) mm.color.set(bad ? 0xffd9cf : on ? 0xfff3df : 0xffffff);
          else mm.color.set(c);
        });
      });
      shell.label?.classList.toggle('sel', !!on);
      if (shell.dim) shell.dim.classList.toggle('on', !!on);
    });
    this._updateLabels();
  }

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

  _pickFocus(clientX, clientY) {
    const piece = this._pickFurn(clientX, clientY);
    if (piece) {
      const p = this._pv || (this._pv = new THREE.Vector3());
      piece.getWorldPosition(p);
      return { kind: 'furn', x: p.x, z: p.z };
    }
    const wall = this._pickWall(clientX, clientY);
    if (wall) return { kind: 'wall', x: wall.x, z: wall.z };
    return null;
  }

  _setPivot(focus) {
    const cur = this.pivot;
    const sameSpot =
      cur && focus && Math.abs(cur.x - focus.x) < 0.05 && Math.abs(cur.z - focus.z) < 0.05;
    if (sameSpot) return;
    if (!cur && !focus) {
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
      this.panOff.x = 0;
      this.panOff.y = 0;
      this._yawVel = 0;
      this._pitchVel = 0;
      this.viewYaw = this.targetYaw = Math.PI / 4;
      this.viewPitch = this.targetPitch = 1.1;
      this._cornerKey = null;
      this._camAt = null;
    }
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

  _paintPivot() {
    if (!this.scene) return;
    if (!this._pivotRing) {
      const g = new THREE.RingGeometry(0.30, 0.36, 48);
      g.rotateX(-Math.PI / 2);
      const m = new THREE.MeshBasicMaterial({
        color: 0x7fe3ff,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        depthTest: false,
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

  _moveRoom(room, x, z) {
    const spot = this._snapRoom(room, x, z);
    room.x = spot.x;
    room.z = spot.z;
    this._roomVer = (this._roomVer || 0) + 1;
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
      const nearZ = Math.abs(nz - o.z) < (o.d + room.d) / 2 + 1.2;
      const nearX = Math.abs(nx - o.x) < (o.w + room.w) / 2 + 1.2;
      if (nearZ) nx = snapAxis(nx, room.w / 2, o.x, o.w / 2);
      if (nearX) nz = snapAxis(nz, room.d / 2, o.z, o.d / 2);
    });
    return { x: nx, z: nz };
  }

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

  freeSpot(w, d) {
    const b = this._bounds();
    if (!this.rooms.length) return { x: 0, z: 0 };
    return { x: b.x1 + w / 2 + 0.3, z: (b.z0 + b.z1) / 2 };
  }

  _updateLabels() {
    if (this.labelHost) {
      this.labelHost.classList.toggle('plan', this.viewMode === 'plan' && !this.allFloors);
    }
    if (this._interacting) return;
    const placed = [];

    this.roomShells.forEach((shell, id) => {
      const room = this.roomById(id);
      if (!room || !shell.label) return;
      if (this.layoutMode) this._tmp.set(room.x, (room.y0 || 0) + 0.02, room.z - Math.min(0.5, room.d * 0.12)).project(this.camera);
      else this._tmp.set(room.x, (room.y0 || 0) + 0.02, room.z + room.d * 0.26).project(this.camera);
      const x = (this._tmp.x * 0.5 + 0.5) * this.width;
      const y = (-this._tmp.y * 0.5 + 0.5) * this.height;
      shell.label.style.transform = `translate(-50%,-50%) translate3d(${x}px,${y}px,0)`;
      const selRoomName = shell.label.classList.contains('sel');
      const showRoomName = !this.allFloors || selRoomName;
      shell.label.style.opacity = !showRoomName
        ? '0'
        : x > -80 && x < this.width + 80
          ? selRoomName ? '1' : this.viewMode === 'plan' ? '0.9' : '0.82'
          : '0';
      if (this.viewMode === 'plan' && showRoomName) placed.push({ x, y });

      if (shell.dim) {
        const dimZ = this.layoutMode
          ? room.z + Math.min(0.6, room.d * 0.16)
          : room.z + room.d / 2 + 0.78;
        this._tmp.set(room.x, (room.y0 || 0) + 0.02, dimZ).project(this.camera);
        const dx = (this._tmp.x * 0.5 + 0.5) * this.width;
        const dy = (-this._tmp.y * 0.5 + 0.5) * this.height;
        shell.dim.style.transform = `translate(-50%,-50%) translate3d(${dx}px,${dy}px,0)`;
      }
    });

    this.floorTags.forEach((t) => {
      this._tmp.set(t.x, t.y || 0.02, t.z).project(this.camera);
      const tx = (this._tmp.x * 0.5 + 0.5) * this.width;
      const ty = (-this._tmp.y * 0.5 + 0.5) * this.height;
      t.el.style.transform = `translate(-50%,-50%) translate3d(${tx}px,${ty}px,0)`;
      t.el.style.opacity = tx > -120 && tx < this.width + 120 ? '1' : '0';
    });

    const plan = this.viewMode === 'plan';
    const order = { light: 0, climate: 1, cover: 2, fan: 3, media_player: 4 };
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

    const gapX = plan ? 88 : 96;
    const gapY = plan ? 15 : 32;
    const stepY = plan ? 15 : 30;

    const free = (px, py) =>
      !placed.some((p) => Math.abs(p.x - px) < gapX && Math.abs(p.y - py) < gapY);

    cand.forEach(({ dev, x: xv, y: y0 }) => {
      const hot = dev === this.hover || dev === this.selected;
      dev.label.classList.toggle('plan', plan);
      dev.label.classList.toggle('hov', hot && !plan);
      if (!visible.has(dev)) {
        dev.label.style.opacity = '0';
        return;
      }
      let x = Math.min(Math.max(xv, 34), Math.max(this.width - 34, 34));
      let y = Math.min(Math.max(y0, 18), Math.max(this.height - 18, 18));
      if (!free(x, y)) {
        const tries = plan ? 4 : 12;
        const reach = plan ? 62 : 150;
        let found = false;
        for (let i = 1; i <= tries && !found; i += 1) {
          const spots = [
            [x, y0 + i * stepY],
            [x, y0 - i * stepY],
            [x + i * gapX, y0],
            [x - i * gapX, y0],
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

  _loop() {
    if (this._running) return;
    this._running = true;
    const clock = new THREE.Clock();
    const tick = () => {
      if (!this.renderer) return;
      this._aliveAt = performance.now();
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
      if (now - (this._ftAt || 0) < 400) {
        const ft = this._ft || (this._ft = []);
        ft.push(now - (this._ftAt || now));
        if (ft.length > 180) ft.shift();
      }
      this._ftAt = now;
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
      if (animating) {
        const cam =
          Math.abs(this.targetYaw - this.viewYaw) > 1e-4 ||
          Math.abs(this.targetPitch - this.viewPitch) > 1e-4 ||
          this.camMoving;
        const wind = this.devices.filter((d) => d.air && d.level > 0.02).length;
        const fade = this.devices.filter((d) => Math.abs(d.target - d.level) > 0.004 || d.flash > 0).length;
        this._animWhy = { cam, wind, fade, shocks: this.shocks.length };
        this._windOnly = !cam && !fade && this.shocks.length === 0 && wind > 0;
      } else {
        this._windOnly = false;
      }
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
      this._throttled = false;
      let __tp = this._tap('t0', 0);
      const glow = 1 + (this.sky ? this.sky.night : 0) * 0.45;

      const ease = this._interacting ? 1 : Math.min(1, dt * 13);
      let refit = false;
      if (!this._interacting && (this._yawVel || this._pitchVel)) {
        const dv = Math.exp(-dt * 9);
        if (this._yawVel) {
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
      if (
        this.viewMode !== 'plan' &&
        Math.abs(this.viewPitch - (this._fitPitchUsed || this.viewPitch)) > 0.03
      ) {
        this._fitCamera();
      }
      if (refit || this.camMoving) this._placeCamera(this._fitVals);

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
        if (dev.color) dev.color.lerp(dev.colorTarget, Math.min(1, dt * 6));
        const tint = dev.domain === 'climate' ? (dev.airColor || COOL) : dev.color;
        const L = Math.min(1, dev.level + dev.flash * 0.35);

        if (dev.face) {
          if (dev.domain === 'light') {
            dev.face.material.color.copy(OFFLINE).lerp(tint, Math.min(1, dev.level * 1.05));
            dev.face.material.color.multiplyScalar(0.45 + 0.55 * dev.level);
          } else {
            dev.face.material.opacity = 0.16 + L * 0.76;
          }
        }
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
          dev.halo.material.opacity =
            dev.domain === 'climate' ? 0.12 + dev.level * 0.3 : dev.level * 0.42;
          dev.halo.material.color.copy(tint);
        }
        if (dev.glowLight) dev.glowLight.intensity = dev.level * 6.4;
        if (dev.vent) dev.vent.material.opacity = 0.12 + dev.level * 0.6;
        if (dev.air) {
          const au = dev.air.material.uniforms;
          au.uTime.value = t;
          au.uColor.value.copy(dev.airColor);
          au.uOpacity.value = dev.level * (dev.floorHeat ? 0.36 : 0.8);
          dev.air.visible = dev.level > 0.02 && this.viewMode !== 'plan';
        }
        if (dev.airPad) {
          dev.airPad.material.opacity = dev.level * (0.085 + Math.sin(t * 0.9) * 0.025) * glow;
          dev.airPad.material.color.copy(dev.airColor);
        }
      });
      __tp = this._tap('dev', __tp);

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

      if (!this._interacting && now - (this._labelsAt || 0) > 66) {
        this._labelsAt = now;
        this._updateLabels();
      }
      if (this._interacting && now - (this._interactAt || 0) > 420) this._endInteract();
      this._skyAcc += dt;
      if (this._skyAcc > 15) {
        this._skyAcc = 0;
        this._applySky();
      }
      if (now - (this._sizeAt || 0) > 900) {
        this._sizeAt = now;
        const cw = this.container ? this.container.clientWidth : 0;
        const ch = this.container ? this.container.clientHeight : 0;
        if (cw > 0 && ch > 0 && (cw !== this.width || ch !== this.height)) this._resize(true);
      }
      this._lastPaint = now;
        this._gliding =
        !!this._yawVel ||
        !!this._pitchVel ||
        Math.abs(this.targetYaw - this.viewYaw) > 0.002 ||
        Math.abs(this.targetPitch - this.viewPitch) > 0.002;
      if (!this._interacting && !this._gliding && this._windOnly) this._batchOn(true);
      if (this._batchState && !this._interacting && !this._gliding && !this._windOnly) this._batchOn(false);
      if (this._labelsBack && !this._interacting && !this._gliding) {
        this._labelsBack = false;
        if (this.labelHost) this.labelHost.classList.remove('dragging');
        this._batchOn(false);
        this._updateLabels();
      }
      const drawStart = performance.now();
      this._draw();
      const drawMs = performance.now() - drawStart;
      const __tpDraw = this._tap('draw', __tp);
      this._drawMs = this._drawMs ? this._drawMs * 0.85 + drawMs * 0.15 : drawMs;
      if (this._interacting) {
        const gap = now - (this._dragPrev || now);
        this._dragPrev = now;
        if (gap > 0 && gap < 200) {
          this._dragN = (this._dragN || 0) + 1;
          if (this._dragN > 4) this._dragDt = (this._dragDt || 0) + gap;
        }
      }
      this._idleStopped = false;
      this._pushPerf(now);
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
        }
      }
      this._tap('post', __tpDraw);
      this._tpN = (this._tpN || 0) + 1;
      this._tpCN = (this._tpCN || 0) + 1;
      } catch (err) {
        this._lastError = String((err && err.stack) || err).slice(0, 300);
        try {
          if (this.container) this.container.dataset.hdlErr = this._lastError;
        } catch (inner) {
        }
      }
    };
    tick();
  }

  setVisible(visible) {
    if (visible === this._visible) return;
    this._visible = visible;
    if (visible) {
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
    if (!visible) {
      if (this._shrinkTimer) clearTimeout(this._shrinkTimer);
      this._shrinkTimer = setTimeout(() => {
        this._shrinkTimer = null;
        if (this._visible || !this.renderer) return;
        try {
          this.renderer.setSize(64, 64, false);
          this._shrunk = true;
        } catch (_e) {
        }
      }, 45000);
    } else if (this._shrinkTimer) {
      clearTimeout(this._shrinkTimer);
      this._shrinkTimer = null;
    }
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

  _prewarmShadowOff() {
    if (this._shadowWarmed || !this.renderer || !this.scene) return;
    const was = this.renderer.shadowMap.enabled;
    if (!was) return;
    this._shadowWarmed = true;
    try {
      this.renderer.shadowMap.enabled = false;
      this.renderer.render(this.scene, this.camera);
    } catch (err) {
    } finally {
      this.renderer.shadowMap.enabled = was && !this._shadowPending;
    }
  }

  wake(force = false) {
    const el = this.container;
    if (!el || !this.renderer) return;
    const box = el.getBoundingClientRect();
    if (box.width < 4 || box.height < 4) return;
    if (this._running && this._raf && !force) return;
    this._wakeAt = performance.now();
    if (!this._visible) this._visible = true;
    this._lastPaint = 0;
    this._perfAt = 0;
    this._lightAt = 0;
    this._resize();
    const wR = performance.now();
    try {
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
      }
    }
    if (force || !this._running || !this._raf) {
      if (this._raf) cancelAnimationFrame(this._raf);
      this._raf = 0;
      this._running = false;
      this._loop();
    }
    this._pushPerf(performance.now());
    this._aliveAt = performance.now();
  }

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
    try {
      this.renderer.forceContextLoss();
    } catch (_e) {
    }
    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.renderer = null;
    window.__hdlLink3D = null;
  }
}

const F_BODY = 0x9a7a58;
const F_TOP = 0xe9e4da;
const F_SOFT = 0x9d8b73;
const F_METAL = 0xb4b8bb;
const F_EDGE = 0x000000;

const GEO_CACHE = new Map();

function roundBoxGeo(w, h, d, r) {
  const W = Math.max(w, 0.02);
  const H = Math.max(h, 0.01);
  const D = Math.max(d, 0.02);
  const lim = Math.min(W / 2 - 0.002, D / 2 - 0.002, H / 2 - 0.002);
  const rad = Math.max(0.0015, Math.min(r == null ? 0.03 : r, lim));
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
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, bev, 0);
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
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  if (o.rx) m.rotation.x = o.rx;
  if (o.ry) m.rotation.y = o.ry;
  if (o.rz) m.rotation.z = o.rz;
  return m;
}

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

function mergeStaticMeshes(group, skip) {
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

  const box = new THREE.Box3().setFromObject(g);
  const sx = Math.max(0.2, box.max.x - box.min.x);
  const sz = Math.max(0.2, box.max.z - box.min.z);
  const cx = (box.min.x + box.max.x) / 2 - g.position.x;
  const cz = (box.min.z + box.max.z) / 2 - g.position.z;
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
  const gap = 0.07;

  if (type === 'living') {
    const L = Math.min(2.1, Math.max(1.4, d * 0.55));
    furnPiece(group, 'sofa', X0 + 0.48 + gap, 0, (g) => {
      const sd = 0.94;
      [-1, 1].forEach((sx) => {
        [-1, 1].forEach((sz) => {
          g.add(furnCyl(0.026, 0.03, 0.11, sx * (sd / 2 - 0.09), 0, sz * (L / 2 - 0.12), 0x6f5a44));
        });
      });
      g.add(furnBox(sd, 0.16, L, 0, 0.11, 0, 0x8e7a63, { r: 0.05 }));
      const seatL = (L - 0.36) / 2;
      [-1, 1].forEach((s) => {
        g.add(
          furnBox(sd - 0.15, 0.17, seatL - 0.03, 0.04, 0.27, s * (seatL / 2 + 0.02), 0xb5a68d, {
            r: 0.065, rough: 0.93,
          })
        );
      });
      g.add(furnBox(0.2, 0.52, L - 0.02, -sd / 2 + 0.14, 0.27, 0, 0x9c8a72, { r: 0.07 }));
      [-1, 1].forEach((s) => {
        g.add(furnBox(sd - 0.1, 0.28, 0.17, 0.03, 0.27, s * (L / 2 - 0.085), 0xa9977e, { r: 0.09 }));
      });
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
      g.add(furnBox(1.9, 0.014, 1.5, 0, 0, 0, 0xd9d3c7, { r: 0.03, rough: 0.96 }));
      g.add(furnBox(1.94, 0.012, 0.045, 0, 0, -0.75, 0xc7bfb0, { r: 0.012, rough: 0.96 }));
      g.add(furnBox(1.94, 0.012, 0.045, 0, 0, 0.75, 0xc7bfb0, { r: 0.012, rough: 0.96 }));
      g.add(furnBox(0.56, 0.045, tl, 0, 0.4, 0, 0xa9825a, { r: 0.03, rough: 0.55 }));
      [-0.22, 0.22].forEach((sx) => {
        [-1, 1].forEach((sz) => {
          g.add(furnCyl(0.019, 0.026, 0.4, sx, 0, sz * (tl / 2 - 0.07), 0x8a6a46));
        });
      });
    });
    furnPiece(group, 'tv', X1 - 0.24 - gap, 0, (g) => {
      const cw = Math.min(1.8, d * 0.5);
      g.add(furnTop(0.42, 0.42, cw, 0, 0, 0, 0xe8e5de, 0xe8e5de, { r: 0.014 }));
      g.add(furnBox(0.006, 0.3, 0.008, -0.208, 0.06, 0, 0xc9c5be, { r: 0.002, rough: 0.8 }));
      g.add(furnBox(0.05, 0.74, Math.min(1.34, d * 0.37), -0.17, 0.52, 0, 0x22252a, { r: 0.012, metal: 0.25 }));
      g.add(furnBox(0.022, 0.62, Math.min(1.26, d * 0.35), -0.2, 0.58, 0, 0x2e343c, { r: 0.006, rough: 0.5 }));
      g.add(furnCyl(0.03, 0.03, 0.1, -0.17, 0.42, 0, 0x3a3f45));
      g.add(furnBox(0.22, 0.018, 0.34, -0.17, 0.42, 0, 0x3a3f45, { r: 0.008 }));
    });
    furnPiece(group, 'plant', X1 - 0.34 - gap, Z1 - 0.34 - gap, (g) => {
      g.add(furnCyl(0.15, 0.11, 0.34, 0, 0, 0, 0xb5735a, { seg: 18, rough: 0.85 }));
      g.add(furnCyl(0.135, 0.135, 0.02, 0, 0.33, 0, 0x4b3a2e, { seg: 18 }));
      g.add(furnCyl(0.022, 0.028, 0.42, 0, 0.32, 0, 0x5c4a36));
      g.add(furnBall(0.24, 0.02, 0.82, 0.02, 0x4e7a4a, { sx: 1.05, sy: 0.92 }));
      g.add(furnBall(0.17, -0.12, 0.72, -0.1, 0x5a8a54));
      g.add(furnBall(0.15, 0.14, 0.75, 0.1, 0x46703f));
      g.add(furnBall(0.13, 0.03, 1.0, -0.02, 0x5f9160));
    });

  } else if (type === 'master' || type === 'bedroom') {
    const bw = Math.min(1.66, Math.max(1.3, w * 0.58));
    const bl = Math.min(2.05, Math.max(1.7, d * 0.64));
    furnPiece(group, 'bed', 0, Z0 + bl / 2 + gap, (g) => {
      [-1, 1].forEach((sx) => {
        [-1, 1].forEach((sz) => {
          g.add(furnCyl(0.03, 0.034, 0.12, sx * (bw / 2 - 0.1), 0, sz * (bl / 2 - 0.12), 0x6f5a44));
        });
      });
      g.add(furnBox(bw, 0.22, bl, 0, 0.12, 0, 0xa9865e, { r: 0.03 }));
      g.add(furnBox(bw - 0.04, 0.22, bl - 0.04, 0, 0.34, 0, 0xd2cabb, { r: 0.075, rough: 0.95 }));
      g.add(furnBox(bw + 0.04, 0.68, 0.1, 0, 0.24, -bl / 2 - 0.01, 0x8f7150, { r: 0.035, rx: -0.05 }));
      g.add(furnBox(bw - 0.06, 0.4, 0.05, 0, 0.4, -bl / 2 + 0.04, 0x9c8060, { r: 0.02, rough: 0.9 }));
      g.add(furnBox(bw + 0.05, 0.13, bl * 0.7, 0, 0.5, bl * 0.14, 0x8399ae, { r: 0.075, rough: 0.95 }));
      g.add(furnBox(bw + 0.05, 0.07, 0.16, 0, 0.6, bl * 0.0, 0xe4ebf0, { r: 0.03, rough: 0.95 }));
      g.add(furnBox(bw + 0.08, 0.1, 0.34, 0, 0.47, bl * 0.37, 0xc08a5f, { r: 0.05, rough: 0.98 }));
      g.add(furnBox(bw + 0.08, 0.26, 0.05, 0, 0.28, bl * 0.37 + 0.17, 0xb87f55, { r: 0.02, rough: 0.98 }));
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
        [-1, 1].forEach((sx) => {
          [-1, 1].forEach((sz) => {
            g.add(furnCyl(0.015, 0.019, 0.12, sx * (nw / 2 - 0.06), 0, sz * (0.17), 0x6f5a44));
          });
        });
        g.add(furnTop(nw, 0.4, 0.4, 0, 0.12, 0, 0xa9865e, 0xb99668, { r: 0.012 }));
        g.add(furnBox(0.4, 0.008, 0.006, 0, 0.3, 0.202, 0x8a6a46, { r: 0.003, rough: 0.7 }));
        g.add(furnCyl(0.008, 0.008, 0.1, 0, 0.31, 0.208, 0xa8a49c, { rx: Math.PI / 2 }));
        g.add(furnCyl(0.062, 0.07, 0.02, 0, 0.52, 0, 0xd8cfc0));
        g.add(furnCyl(0.012, 0.012, 0.2, 0, 0.54, 0, 0xb9b0a0));
        g.add(furnCyl(0.088, 0.115, 0.16, 0, 0.7, 0, 0xf2e8d8, { rough: 0.9 }));
      });
    });
    const dw = Math.min(1.3, d * 0.4);
    furnPiece(group, 'dresser', X0 + 0.23 + gap, Z1 - dw / 2 - 0.3, (g) => {
      const dh = 1.02;
      [-1, 1].forEach((sx) => {
        [-1, 1].forEach((sz) => {
          g.add(furnCyl(0.018, 0.022, 0.1, sx * (0.19), 0, sz * (dw / 2 - 0.08), 0x6f5a44));
        });
      });
      g.add(furnBox(0.44, dh - 0.14, dw, 0, 0.1, 0, 0xb99f82, { r: 0.018, rough: 0.62 }));
      g.add(furnBox(0.47, 0.035, dw + 0.03, 0, dh - 0.05, 0, 0xd9cbb6, { r: 0.01, rough: 0.5 }));
      [0.24, 0.5, 0.76].forEach((y) => {
        g.add(furnBox(0.02, 0.2, dw - 0.08, 0.232, y, 0, 0xe6dbc9, { r: 0.008, rough: 0.55 }));
        g.add(furnBall(0.019, 0.248, y, dw * 0.28, 0xa9a096, { metal: 0.4, rough: 0.35 }));
        g.add(furnBall(0.019, 0.248, y, -dw * 0.28, 0xa9a096, { metal: 0.4, rough: 0.35 }));
      });
      g.add(furnCyl(0.11, 0.11, 0.022, 0.02, dh - 0.03, dw * 0.26, 0xcbb9a2, { seg: 16 }));
      g.add(furnBox(0.2, 0.035, 0.14, 0.02, dh - 0.03, -dw * 0.26, 0x8c6f57, { r: 0.006 }));
      g.add(furnBox(0.18, 0.03, 0.13, 0.02, dh - 0.0, -dw * 0.26, 0xcf8f68, { r: 0.006 }));
    });

  } else if (type === 'kitchen') {
    const cD = 0.6;
    const backW = Math.max(1.2, w - 0.6);
    const lift = 0.06;
    furnPiece(group, 'counter-back', 0, Z0 + cD / 2 + gap, (g) => {
      g.add(furnBox(backW - 0.02, 0.9 - lift - 0.045, cD - 0.06, 0, lift, 0, 0xdcd7cc, { r: 0.012 }));
      g.add(furnBox(backW, 0.045, cD, 0, 0.9 - 0.045, 0, 0xecebe6, { r: 0.012, rough: 0.4 }));
      g.add(furnBox(backW - 0.04, 0.08, 0.02, 0, 0, 0.0, 0xb9b6ae, { r: 0.006 }));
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
      const cw = Math.min(1.7, w * 0.55);
      g.add(furnBox(cw, 0.62, 0.34, 0, 1.46, 0, 0xeceae4, { r: 0.014 }));
      [-1, 0, 1].forEach((s) => {
        g.add(furnBox(0.006, 0.52, 0.008, s * cw * 0.3, 1.5, 0.172, 0xc9c5be, { r: 0.002, rough: 0.8 }));
      });
      g.add(furnBox(cw - 0.08, 0.012, 0.3, 0, 1.45, 0, 0xd6d2c9, { r: 0.006 }));
    });

  } else if (type === 'bath' || type === 'bathroom') {
    furnPiece(group, 'wc', X1 - 0.36 - gap, Z0 + 0.62, (g) => {
      g.add(furnCyl(0.12, 0.1, 0.36, 0, 0, 0.02, 0xf4f2ee, { seg: 18, rough: 0.3 }));
      g.add(furnBox(0.34, 0.2, 0.44, 0, 0.3, 0.02, 0xf4f2ee, { r: 0.06, rough: 0.28 }));
      g.add(furnBox(0.36, 0.16, 0.46, 0, 0.4, 0.02, 0xfaf8f5, { r: 0.09, rough: 0.26 }));
      g.add(furnBox(0.36, 0.04, 0.44, 0, 0.5, 0.02, 0xf2efea, { r: 0.1, rough: 0.24 }));
      g.add(furnBox(0.38, 0.5, 0.18, 0, 0.2, -0.24, 0xf4f2ee, { r: 0.05, rough: 0.3 }));
      g.add(furnBox(0.4, 0.035, 0.2, 0, 0.7, -0.24, 0xf7f5f1, { r: 0.02, rough: 0.3 }));
      g.add(furnCyl(0.02, 0.02, 0.014, 0.12, 0.7, -0.24, 0xb9bec2, { seg: 12 }));
    });
    furnPiece(group, 'sink', X0 + 0.58, Z0 + 0.3 + gap, (g) => {
      const vw = Math.min(0.9, w * 0.55);
      g.add(furnBox(vw - 0.04, 0.66, 0.44, 0, 0.12, 0, 0xece9e3, { r: 0.016 }));
      g.add(furnBox(vw, 0.04, 0.48, 0, 0.78, 0, 0xe4e1da, { r: 0.012, rough: 0.35 }));
      g.add(furnBox(0.006, 0.56, 0.008, 0, 0.16, 0.222, 0xc9c5be, { r: 0.002, rough: 0.8 }));
      g.add(furnCyl(0.15, 0.13, 0.08, 0, 0.78, 0.02, 0xfbfaf7, { seg: 20, rough: 0.26 }));
      g.add(furnCyl(0.12, 0.12, 0.012, 0, 0.83, 0.02, 0xe8e5df, { seg: 20 }));
      g.add(furnCyl(0.016, 0.02, 0.16, 0, 0.82, -0.16, 0xb9bec2, { metal: 0.7, rough: 0.25 }));
      g.add(furnCyl(0.013, 0.013, 0.11, 0, 0.96, -0.11, 0xb9bec2, { rx: Math.PI / 2, metal: 0.7, rough: 0.25 }));
    });
    furnPiece(group, 'shower', X1 - 0.75, Z1 - 0.75, (g) => {
      g.add(furnBox(0.94, 0.05, 0.94, 0, 0, 0, 0xf0eeea, { r: 0.015, rough: 0.4 }));
      g.add(furnBox(0.86, 0.012, 0.86, 0, 0.048, 0, 0xe0ddd6, { r: 0.015, rough: 0.55 }));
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
      g.add(furnBox(0.94, 0.022, 0.022, 0, 1.92, -0.47, 0xb8bec2, { r: 0.006, metal: 0.6, rough: 0.3 }));
      g.add(furnBox(0.022, 0.022, 0.94, -0.47, 1.92, 0, 0xb8bec2, { r: 0.006, metal: 0.6, rough: 0.3 }));
      g.add(furnCyl(0.08, 0.08, 0.018, 0.26, 2.02, -0.3, 0xc8ccd0, { seg: 18, metal: 0.6, rough: 0.28 }));
      g.add(furnCyl(0.013, 0.013, 0.62, 0.26, 1.42, -0.42, 0xc8ccd0, { metal: 0.6, rough: 0.3 }));
      g.add(furnCyl(0.013, 0.013, 0.16, 0.26, 2.02, -0.37, 0xc8ccd0, { rx: Math.PI / 2, metal: 0.6, rough: 0.3 }));
      g.add(furnCyl(0.05, 0.05, 0.06, 0.26, 1.1, -0.42, 0xc8ccd0, { rx: Math.PI / 2, seg: 14, metal: 0.6, rough: 0.3 }));
    });

  } else if (type === 'dining') {
    furnPiece(group, 'table', 0, 0, (g) => {
      const tw = 1.4;
      const td = 0.88;
      g.add(furnBox(tw, 0.045, td, 0, 0.735, 0, 0xb08c62, { r: 0.04, rough: 0.5 }));
      g.add(furnBox(tw - 0.22, 0.07, td - 0.22, 0, 0.66, 0, 0x9a7a55, { r: 0.02 }));
      [-1, 1].forEach((sx) => {
        [-1, 1].forEach((sz) => {
          g.add(furnCyl(0.028, 0.038, 0.735, sx * (tw / 2 - 0.11), 0, sz * (td / 2 - 0.1), 0x9a7a55));
        });
      });
      g.add(furnCyl(0.135, 0.1, 0.075, 0, 0.78, 0, 0xcfc9bd, { seg: 20, rough: 0.45 }));
      g.add(furnBall(0.035, 0.03, 0.86, 0.02, 0xc9705a));
      g.add(furnBall(0.032, -0.05, 0.86, -0.03, 0xd8a24e));
      g.add(furnCyl(0.026, 0.034, 0.14, 0.34, 0.78, 0.12, 0xb9c2c6, { seg: 14, rough: 0.35 }));
      g.add(furnBall(0.05, 0.34, 0.96, 0.12, 0x77836f));
      g.add(furnBall(0.04, 0.38, 1.0, 0.08, 0x8d9a80));
    });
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
        g.add(furnBox(0.46, 0.06, 0.44, 0, 0.44, 0, 0xb08c62, { r: 0.05, rough: 0.55 }));
        g.add(furnBox(0.44, 0.42, 0.05, 0, 0.5, -0.19, 0xa9825a, { r: 0.045, rx: 0.1, rough: 0.5 }));
        g.add(furnBox(0.4, 0.03, 0.05, 0, 0.42, -0.18, 0x9a7a55, { r: 0.012 }));
        [-1, 1].forEach((sx) => {
          [-1, 1].forEach((sz) => {
            g.add(furnCyl(0.017, 0.022, 0.44, sx * 0.18, 0, sz * 0.18, 0x9a7a55));
          });
        });
      });
    });

  } else if (type === 'study') {
    furnPiece(group, 'desk', 0, Z1 - 0.34 - gap, (g) => {
      const dw = Math.min(1.4, w * 0.65);
      g.add(furnBox(dw, 0.045, 0.64, 0, 0.735, 0, 0xb08c62, { r: 0.03, rough: 0.5 }));
      [-1, 1].forEach((s) => {
        g.add(furnBox(0.035, 0.735, 0.58, s * (dw / 2 - 0.06), 0, 0, 0x9a7a55, { r: 0.012 }));
      });
      g.add(furnBox(dw - 0.16, 0.3, 0.03, 0, 0.42, -0.26, 0x9a7a55, { r: 0.01 }));
      g.add(furnBox(0.34, 0.012, 0.24, 0.05, 0.78, 0.02, 0x3a4048, { r: 0.008, metal: 0.3 }));
      g.add(furnBox(0.34, 0.22, 0.012, 0.05, 0.79, -0.1, 0x2e343c, { r: 0.006, rx: -0.2, metal: 0.3 }));
    });
    furnPiece(group, 'chair', 0, Z1 - 1.05, (g) => {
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
    furnPiece(group, 'washer', X0 + 0.4 + gap, Z0 + 0.4 + gap, (g) => {
      g.rotation.y = Math.PI / 2;
      g.add(furnBox(0.62, 0.82, 0.62, 0, 0.02, 0, 0xf0eeea, { r: 0.03, rough: 0.5 }));
      g.add(furnBox(0.64, 0.035, 0.64, 0, 0.84, 0, 0xe4e1da, { r: 0.012, rough: 0.4 }));
      g.add(furnCyl(0.19, 0.19, 0.02, 0, 0.42, 0.31, 0xd3d0c9, { seg: 22, rx: Math.PI / 2, rough: 0.35 }));
      g.add(furnCyl(0.155, 0.155, 0.03, 0, 0.42, 0.325, 0x7d8891, { seg: 22, rx: Math.PI / 2, rough: 0.15, metal: 0.3 }));
      g.add(furnCyl(0.115, 0.115, 0.02, 0, 0.42, 0.335, 0x36414a, { seg: 22, rx: Math.PI / 2, rough: 0.2 }));
      g.add(furnCyl(0.028, 0.028, 0.02, 0.24, 0.86, 0.24, 0x9aa4ab, { seg: 12 }));
      g.add(furnBox(0.12, 0.05, 0.012, 0.24, 0.9, 0.3, 0x5b6a74, { r: 0.004 }));
    });
    furnPiece(group, 'rack', 0, Z1 - 0.3, (g) => {
      g.add(furnLine([[-w / 2 + 0.3, 1.5, 0], [w / 2 - 0.3, 1.5, 0]], 0xb9bec2, 0.85));
      g.add(furnLine([[-w / 2 + 0.3, 1.5, 0], [-w / 2 + 0.3, 0, 0]], 0xb9bec2, 0.5));
      g.add(furnLine([[w / 2 - 0.3, 1.5, 0], [w / 2 - 0.3, 0, 0]], 0xb9bec2, 0.5));
    });

  } else if (type === 'storage') {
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

  const saved = room.furn || {};
  group.children.forEach((piece) => {
    const o = saved[piece.userData.fkey];
    if (!o) return;
    piece.position.set(Number(o.x) || 0, 0, Number(o.z) || 0);
    piece.rotation.y = ((Number(o.rot) || 0) * Math.PI) / 180;
  });

  return group;
}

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
const EN_SORTED = EN_PHRASES.slice().sort((a, b) => b[0].length - a[0].length);
function pickLang(hass) {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch (_e) {
  }
  const code = String(hass?.locale?.language || hass?.language || navigator.language || 'zh').toLowerCase();
  return code.startsWith('zh') ? 'zh' : 'en';
}
function translateText(s, names) {
  if (!s || !/[\u4e00-\u9fa5]/.test(s)) return s;
  let out = s;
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

class RoomView {
  constructor(root, config) {
    this.root = root;
    this.config = config || {};
    this.hass = null;
    this.lang = pickLang(null);
    this.assign = true;
    this._showAll = false;
    this._allFloors = false;
    this._sites = [];
    this._siteId = '';
    this._siteMeta = {};
    this._filter = '';
    this._template = '2b1l';
    this._floors = 1;

    try {
      this.showNames = localStorage.getItem('hdl_link_show_names') === '1';
    } catch (_e) {
      this.showNames = false;
    }

    try {
      const saved = localStorage.getItem('hdl_link_only_named');
      this.onlyNamed = saved === null ? true : saved === '1';
    } catch (_e) {
      this.onlyNamed = true;
    }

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
        this._openDev(dev);
      },
      onSelect: (dev) => {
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

  _applySkyUi(sky) {
    const w = this.el.wrap;
    if (!w) return;
    const neon = this.skin === 'neon';
    const dark = sky.night >= 0.5;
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

  _nameList() {
    const out = [];
    (this._devices || []).forEach((d) => d && d.name && out.push(String(d.name)));
    (this._unplaced || []).forEach((d) => d && d.name && out.push(String(d.name)));
    return Array.from(new Set(out)).sort((a, b) => b.length - a.length);
  }

  _applyLang() {
    this._rawNames = this._nameList();
    localizeTree(this.root, this.lang, this._rawNames);
    this._renderLangs();
  }

  _watchLang() {
    if (this._langObs || !this.root) return;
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
    }
    this._applyLang();
  }

  _setSkin(next) {
    const skin = next === 'day' ? 'day' : 'neon';
    if (skin === this.skin) return;
    this.skin = skin;
    try {
      localStorage.setItem('hdl_link_skin', skin);
    } catch (_e) {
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
    this.scene.wake(true);
    this._status(skin === 'neon' ? '已切到霓虹外观' : '已切到白昼外观', 'cool');
  }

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

  _setView(mode) {
    const plan = mode === 'plan';
    this._plan = plan;
    this.el.segv.classList.toggle('on', !plan);
    this.el.segp.classList.toggle('on', plan);
    this.el.menu.classList.remove('on');
    this._closeDev();
    this.scene.setViewMode(plan ? 'plan' : '3d');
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
    (this.scene?.floorTags || []).forEach((t) => {
      if (t.el) t.el.style.visibility = tab ? 'hidden' : '';
    });
    this.scene?.setInsetLeft(tab ? 286 : 0);
    if (!tab) {
      this.el.side.classList.remove('on');
      this.el.drawerBtn.classList.remove('active');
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

  _renderRoomList() {
    const list = this.el.rlist;
    if (!list) return;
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

  _ws(payload) {
    return this.hass.callWS(
      this._siteId ? { ...payload, site_id: this._siteId } : payload
    );
  }

  _apply(res) {
    if (this.scene) this.scene._tParts = {};
    this._data = res;
    this._sites = res.sites || [];
    this._siteMeta = res.site || {};
    if (this._siteMeta.id) this._siteId = this._siteMeta.id;
    this._online = typeof res.online === 'boolean' ? res.online : null;
    this._floorsMeta = res.floors || [];
    this._floor = res.floor || { rooms: [] };
    this._allRooms = res.all_rooms || [];
    this._devices = res.devices || [];
    this._unplaced = res.unplaced || [];
    if (this._allFloors && this._floorsMeta.length < 2) this._allFloors = false;
    this._rawNames = this._nameList();
    const t0 = performance.now();
    if (this.scene) this.scene.allFloors = this._allFloors;
    this.scene.setFloor(this._floorView());
    const t1 = performance.now();
    this._render();
    const t2 = performance.now();
    this.scene.pruneDevicePool(this._devices.map((d) => d.entity_id));
    const box = this.scene?.container;
    if (box && this.scene?._tParts) {
      try {
        box.dataset.hdlApply = JSON.stringify({
          ws: this._wsMs || 0,
          floor: Math.round(t1 - t0),
          rest: Math.round(t2 - t1),
          ...this.scene._tParts,
        });
      } catch (_e) {
      }
      this._wsMs = 0;
    }
  }

  _activeFloorId() {
    const active = (this._floorsMeta || []).find((f) => f.active);
    return active?.id || this._floor?.id;
  }

  _floorView() {
    if (!this._allFloors) return this._floor || { rooms: [] };
    if (!this._plan) return this._stackedFloors();
    const built = this._allRoomsView();
    return { id: '__all__', name: '', rooms: built.rooms, blocks: built.blocks };
  }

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
    const CUT = 1.15;
    let baseY = 0;
    let idx = -1;
    order.forEach((fid) => {
      idx += 1;
      const rs = groups.get(fid);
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
      baseY += fh + 0.34;
    });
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
    const order = meta.map((f) => f.id).filter((id) => groups.has(id));
    groups.forEach((_rooms, id) => {
      if (!order.includes(id)) order.push(id);
    });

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
    const inFloor = this._allFloors
      ? this._devices
      : this._devices.filter((d) => roomIds.has(d.room_id));

    const rank = (d) => DEVICE_PRIORITY[d.domain] ?? 9;
    const pool = this.onlyNamed ? inFloor.filter((d) => isNamedDevice(d.name)) : inFloor;
    const sorted = [...pool].sort(
      (a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name), 'zh')
    );
    const shown = this._showAll ? sorted : sorted.slice(0, ROOM_CAP);
    const hidden = sorted.length - shown.length;

    this.scene.setDevices(shown);
    this.scene.setStates((eid) => this.hass?.states?.[eid]);
    const tW0 = performance.now();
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

    this.el.nameBtn.textContent = this.onlyNamed ? '已命名' : '全部';
    this.el.nameBtn.classList.toggle('active', this.onlyNamed);
    this._syncNameToggle();

    const tD0 = performance.now();
    this._renderFloors();
    this._renderChips(sorted, shown, hidden);
    this._renderRoomList();
    if (this.el.pDev.classList.contains('on')) this._renderDrawer();
    if (this.scene._tParts) this.scene._tParts.dom = Math.round(performance.now() - tD0);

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

  _toggleNamed() {
    this.onlyNamed = !this.onlyNamed;
    try {
      localStorage.setItem('hdl_link_only_named', this.onlyNamed ? '1' : '0');
    } catch (_e) {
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
      item.addEventListener('click', () => {
        this._pendingEntity = d.entity_id;
        this._status(`已选 ${d.name} · 点房间里的位置放下去`, 'cool');
      });
      list.appendChild(item);
    });
  }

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

  _openDev(dev) {
    this._devOpen = dev;
    this.scene.select(dev);
    this.el.dcard.classList.add('on');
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
    this.style.background = 'var(--primary-background-color, #eef1f3)';
  }

  disconnectedCallback() {
    this._view?.dispose();
    this._view = null;
  }
}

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
