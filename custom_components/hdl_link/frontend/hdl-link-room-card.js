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
    background:
      radial-gradient(120% 90% at 50% 0%, #0b1c2e 0%, #060b14 55%, #04070c 100%);
    color: #dbe7f2; font-family: var(--ha-font-family-body, -apple-system, "PingFang SC", sans-serif);
    -webkit-font-smoothing: antialiased;
  }
  .scene { position: absolute; inset: 0; }
  .scene canvas { display: block; width: 100% !important; height: 100% !important; }
  .labels { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }

  .lbl {
    position: absolute; left: 0; top: 0; padding: 3px 9px; border-radius: 999px;
    font-size: 11px; white-space: nowrap; transition: opacity .25s, border-color .25s, color .25s;
    background: rgba(9,20,32,.74); border: 1px solid rgba(110,242,255,.22);
    color: #a9d8e8; backdrop-filter: blur(8px);
  }
  .lbl.on { border-color: rgba(255,176,102,.55); color: #ffd9b0; }
  .lbl.sel { border-color: rgba(110,242,255,.9); color: #bdf6ff; }
  .lbl.room {
    background: rgba(6,16,24,.55); border: 1px solid rgba(110,242,255,.14);
    color: #8fc4d8; font-size: 11px; letter-spacing: .1em; padding: 2px 10px;
  }
  .lbl.room.sel { background: rgba(16,52,68,.85); border-color: rgba(110,242,255,.75); color: #d7f6ff; }
  .lbl.dim {
    font-size: 10px; color: #bdf6ff; padding: 1px 7px; letter-spacing: .04em;
    background: rgba(6,32,44,.9); border: 1px solid rgba(110,242,255,.4);
    opacity: 0; pointer-events: none;
  }
  .lbl.dim.on { opacity: 1; }

  .hud { position: absolute; left: 18px; top: 14px; pointer-events: none; max-width: calc(100% - 220px); }
  .title { font-size: 13px; font-weight: 650; letter-spacing: .08em; color: #cfe6f3; }
  .title span { color: #6ef2ff; font-weight: 500; letter-spacing: .1em; }
  .meta { font-size: 11px; color: #628ba2; margin-top: 3px; letter-spacing: .02em; }

  .floors { display: flex; gap: 6px; margin-top: 9px; pointer-events: auto; }
  .ftab {
    font-size: 11px; padding: 3px 10px; border-radius: 8px; cursor: pointer;
    color: #7ba6bb; background: rgba(10,24,36,.72); border: 1px solid rgba(90,140,170,.18);
    transition: .18s;
  }
  .ftab:hover { color: #bdf6ff; border-color: rgba(110,242,255,.35); }
  .ftab.active { color: #061318; background: linear-gradient(180deg,#7fe9ff,#3fb6d6); border-color: transparent; font-weight: 600; }
  .ftab.add { border-style: dashed; }

  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; pointer-events: auto; }
  .chip { font-size: 11px; padding: 3px 8px; border-radius: 7px; color: #86b0c4;
    background: rgba(12,26,38,.78); border: 1px solid rgba(90,140,170,.2); }
  .chip.on { color: #ffc894; border-color: rgba(255,176,102,.36); background: rgba(46,32,18,.6); }
  .chip.cool.on { color: #9eefff; border-color: rgba(110,242,255,.36); background: rgba(12,44,56,.6); }
  .chip.more { color: #7fb6cf; border-style: dashed; cursor: pointer; }
  .chip.more:hover { color: #bdf6ff; border-color: rgba(110,242,255,.5); }

  .tools { position: absolute; right: 16px; top: 14px; display: flex; gap: 8px; }
  .btn { font-size: 11.5px; padding: 6px 11px; border-radius: 8px; cursor: pointer;
    color: #a7cfe0; background: rgba(12,28,40,.82); border: 1px solid rgba(90,140,170,.24);
    transition: .18s; user-select: none; }
  .btn:hover { color: #d8f6ff; border-color: rgba(110,242,255,.45); }
  .btn.active { color: #061318; background: linear-gradient(180deg,#7fe9ff,#3fb6d6); border-color: transparent; font-weight: 600; }
  .btn.warm.active { background: linear-gradient(180deg,#ffcf9e,#f0954a); }

  /* 模式开关：查看 / 设计 */
  .seg {
    display: flex; padding: 2px; border-radius: 9px; gap: 2px;
    background: rgba(10,24,36,.86); border: 1px solid rgba(90,140,170,.24);
  }
  .seg i {
    font-style: normal; font-size: 11.5px; padding: 4px 10px; border-radius: 7px;
    color: #7ba6bb; cursor: pointer; transition: .16s; user-select: none;
  }
  .seg i:hover { color: #cdeffb; }
  .seg i.on { color: #061318; background: linear-gradient(180deg,#7fe9ff,#3fb6d6); font-weight: 600; }

  .net {
    display: none; margin-top: 7px; font-size: 10.5px; color: #ffc18a;
    background: rgba(46,28,12,.6); border: 1px solid rgba(255,176,102,.3);
    border-radius: 7px; padding: 2px 8px; width: fit-content;
  }
  .net.on { display: block; }

  /* 左侧面板：房间 / 设备 两个页签共用一块地方 */
  .side {
    position: absolute; left: 14px; top: 114px; bottom: 54px; width: 252px;
    padding: 9px 10px 10px;
    background: linear-gradient(180deg, rgba(8,19,29,.97), rgba(5,11,18,.97));
    border: 1px solid rgba(90,140,170,.2); border-radius: 12px;
    box-shadow: 0 18px 50px rgba(0,0,0,.5);
    transform: translateX(-118%); transition: transform .26s cubic-bezier(.4,0,.2,1);
    display: flex; flex-direction: column; z-index: 7;
  }
  .side.on { transform: translateX(0); }
  .stabs { display: flex; align-items: center; gap: 4px; }
  .stabs i {
    font-style: normal; font-size: 11px; padding: 4px 9px; border-radius: 7px; cursor: pointer;
    color: #7ba6bb; border: 1px solid transparent;
  }
  .stabs i.on { color: #061318; background: linear-gradient(180deg,#7fe9ff,#3fb6d6); font-weight: 600; }
  .stabs .cnt { margin-left: auto; font-size: 10.5px; color: #6ef2ff; }
  .stabs .sclose { font-size: 14px; color: #5f8ba0; cursor: pointer; padding: 0 3px; line-height: 1; margin-left: 8px; }
  .stabs .sclose:hover { color: #bdf6ff; }
  /* 面板展开时让开左上角的设备筛选条，避免半截被压住 */
  .wrap.sided .chips { opacity: 0; visibility: hidden; }
  .spane { display: none; flex: 1; min-height: 0; flex-direction: column; padding-top: 8px; }
  .spane.on { display: flex; }

  .rlist { flex: 1; overflow-y: auto; padding-right: 2px; }
  .rlist::-webkit-scrollbar { width: 5px; }
  .rlist::-webkit-scrollbar-thumb { background: rgba(110,242,255,.2); border-radius: 3px; }
  .ritem {
    border: 1px solid rgba(90,140,170,.16); border-radius: 9px; margin-bottom: 6px;
    background: rgba(11,26,38,.6); overflow: hidden;
  }
  .ritem:hover { border-color: rgba(110,242,255,.32); }
  .ritem.sel { border-color: rgba(110,242,255,.6); background: rgba(14,42,56,.72); }
  .rhit { display: flex; align-items: center; gap: 6px; padding: 7px 8px; cursor: pointer; }
  .rhit .rn { font-size: 11.5px; color: #cfe6f3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rhit .rs { margin-left: auto; font-size: 10px; color: #5f8ba0; flex: none; }
  .rhit .rc { font-size: 10px; color: #6ef2ff; flex: none; min-width: 18px; text-align: right; }
  .redit { display: none; padding: 0 8px 8px; }
  .ritem.sel .redit { display: block; }
  .redit label { display: block; font-size: 10px; color: #5f8ba0; letter-spacing: .06em; margin-bottom: 5px; }
  .redit input, .redit select {
    width: 100%; box-sizing: border-box; margin-top: 2px; font-size: 11px; padding: 4px 7px;
    border-radius: 6px; color: #cfe6f3; background: rgba(8,20,30,.95);
    border: 1px solid rgba(90,140,170,.24); outline: none;
  }
  .redit input:focus, .redit select:focus { border-color: rgba(110,242,255,.55); }
  .redit .fr { display: flex; gap: 5px; margin-bottom: 5px; }
  .redit .fr label { flex: 1; min-width: 0; margin-bottom: 0; }
  .rdel {
    margin-top: 4px; text-align: center; font-size: 10.5px; padding: 5px 0; border-radius: 7px;
    color: #ffb692; border: 1px solid rgba(255,130,100,.24); cursor: pointer;
  }
  .rdel:hover { color: #ffd0bd; border-color: rgba(255,130,100,.55); }
  .rdel.armed { background: rgba(96,32,22,.9); border-color: rgba(255,130,100,.7); color: #ffd9c9; }
  .radd {
    margin-top: 4px; text-align: center; font-size: 11px; padding: 7px 0; border-radius: 8px;
    color: #9eefff; border: 1px dashed rgba(110,242,255,.4); cursor: pointer;
  }
  .radd:hover { background: rgba(110,242,255,.08); border-color: rgba(110,242,255,.7); }

  .menu {
    position: absolute; right: 16px; top: 52px; width: 208px; padding: 10px;
    background: rgba(8,18,28,.96); border: 1px solid rgba(90,140,170,.26);
    border-radius: 12px; box-shadow: 0 18px 48px rgba(0,0,0,.55);
    display: none; z-index: 6; backdrop-filter: blur(10px);
  }
  .menu.on { display: block; }
  .menu .h { font-size: 10.5px; color: #6f9fb4; letter-spacing: .08em; margin: 2px 0 7px; }
  .menu .row { display: flex; gap: 6px; flex-wrap: wrap; }
  .menu .opt { font-size: 11px; padding: 5px 9px; border-radius: 7px; cursor: pointer;
    color: #a7cfe0; background: rgba(14,32,46,.9); border: 1px solid rgba(90,140,170,.2); }
  .menu .opt:hover { color: #bdf6ff; border-color: rgba(110,242,255,.45); }
  .menu .opt.sel { color: #061318; background: linear-gradient(180deg,#7fe9ff,#3fb6d6); border-color: transparent; }
  .menu .sep { height: 1px; background: rgba(90,140,170,.18); margin: 9px 0; }

  /* 设备列表（放在左侧面板的设备页签里） */
  .dsearch { margin-top: 2px; }
  .dsearch input {
    width: 100%; box-sizing: border-box; font-size: 11.5px; padding: 6px 9px; border-radius: 8px;
    color: #cfe6f3; background: rgba(12,26,38,.9); border: 1px solid rgba(90,140,170,.24); outline: none;
  }
  .dsearch input:focus { border-color: rgba(110,242,255,.5); }
  .dlist { margin-top: 10px; overflow-y: auto; flex: 1; padding-right: 2px; }
  .dlist::-webkit-scrollbar { width: 5px; }
  .dlist::-webkit-scrollbar-thumb { background: rgba(110,242,255,.2); border-radius: 3px; }
  .dgroup { font-size: 10px; color: #577f95; letter-spacing: .1em; margin: 10px 0 5px; }
  .ditem {
    display: flex; align-items: center; gap: 7px; padding: 6px 8px; border-radius: 8px;
    font-size: 11.5px; color: #b6d6e5; cursor: grab; user-select: none;
    border: 1px solid transparent; transition: .15s;
  }
  .ditem:hover { background: rgba(20,44,60,.72); border-color: rgba(110,242,255,.28); }
  .ditem.placed { color: #7fa3b6; }
  .ditem .dot { width: 6px; height: 6px; border-radius: 50%; background: #2f6f8f; flex: none; }
  .ditem.placed .dot { background: #ffb066; }
  .ditem .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ditem .rm { margin-left: auto; font-size: 10px; color: #5f8ba0; flex: none; }
  .ditem .rm.todo { color: #ffb066; }
  .dempty { font-size: 11px; color: #5f8ba0; padding: 10px 4px; }

  .status {
    position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%);
    font-size: 11.5px; color: #8fb9cc; padding: 6px 14px; border-radius: 999px;
    background: rgba(8,18,28,.86); border: 1px solid rgba(90,140,170,.22);
    display: flex; align-items: center; gap: 7px; white-space: nowrap; max-width: 86%; overflow: hidden;
    backdrop-filter: blur(8px);
  }
  .status i { width: 6px; height: 6px; border-radius: 50%; background: #3fb6d6; display: block; flex: none; }
  .status.warm { color: #ffd0a4; border-color: rgba(255,176,102,.35); }
  .status.warm i { background: #ffb066; }
  .status.cool { color: #9eefff; border-color: rgba(110,242,255,.35); }
  .status.cool i { background: #6ef2ff; }

  .hint {
    position: absolute; right: 16px; bottom: 16px; font-size: 10.5px; color: #5f8ba0;
    text-align: right; line-height: 1.7; opacity: 0; transition: .3s; }
  .hint.on { opacity: 1; }

  .empty {
    position: absolute; inset: 0; display: grid; place-items: center;
    font-size: 12px; color: #5f8ba0; pointer-events: none;
  }

  .dropmask {
    position: absolute; inset: 0; border: 1.5px dashed rgba(110,242,255,.55);
    background: rgba(110,242,255,.05); border-radius: inherit; display: none;
    align-items: center; justify-content: center; font-size: 12px; color: #bdf6ff;
    letter-spacing: .05em; pointer-events: none; z-index: 4;
  }
  .dropmask.on { display: flex; }
`;

/* ---------------- 程序化贴图 ---------------- */
function radialTex(inner, outer) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, inner);
  grad.addColorStop(1, outer);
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
  c.width = 8;
  c.height = 256;
  const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, 'rgba(64,144,180,.46)');
  gr.addColorStop(0.5, 'rgba(28,78,104,.28)');
  gr.addColorStop(1, 'rgba(8,24,36,.05)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 8, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// 地板：细密的地砖缝，比纯网格更耐看
function floorTex() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#1d4a5e';
  g.fillRect(0, 0, 256, 256);
  // 每格再叠一层很淡的斜向高光，地砖有反光感
  const sheen = g.createLinearGradient(0, 0, 256, 256);
  sheen.addColorStop(0, 'rgba(150,225,255,.10)');
  sheen.addColorStop(0.5, 'rgba(150,225,255,0)');
  sheen.addColorStop(1, 'rgba(150,225,255,.08)');
  g.fillStyle = sheen;
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = 'rgba(140,235,255,.42)';
  g.lineWidth = 2;
  for (let i = 0; i <= 4; i += 1) {
    const p = (i / 4) * 256;
    g.beginPath();
    g.moveTo(p, 0);
    g.lineTo(p, 256);
    g.stroke();
    g.beginPath();
    g.moveTo(0, p);
    g.lineTo(256, p);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const HALO_TEX = radialTex('rgba(255,255,255,.95)', 'rgba(200,235,255,.28)');
const GLOW_TEX = radialTex('rgba(255,255,255,1)', 'rgba(170,235,255,.35)');
const RING_TEX = ringTex();
const FLOOR_TEX = floorTex();

const WARM = new THREE.Color(0xffb066);
const COOL = new THREE.Color(0x6ef2ff);
const OFFLINE = new THREE.Color(0x16323f);

/* ---------------- 光锥 ---------------- */
function makeCone(radius, height, color, strength) {
  const geo = new THREE.ConeGeometry(radius, height, 36, 1, true);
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
      void main(){
        vH = (position.y + ${(height / 2).toFixed(3)}) / ${height.toFixed(3)};
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uColor; uniform float uOpacity; uniform float uStrength;
      varying float vH;
      void main(){
        float a = 0.16 + 0.84 * pow(clamp(vH, 0.0, 1.0), 1.45);
        gl_FragColor = vec4(uColor, a * uStrength * uOpacity);
      }`,
  });
  return new THREE.Mesh(geo, mat);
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
    this.selRoom = null;
    this.selected = null;
    this.roomOf = new Map();
    this._tmp = new THREE.Vector3();
    this._raf = 0;
    this._visible = true;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x04070d, 0.0085);

    this.camera = new THREE.OrthographicCamera(-5, 5, 3, -3, 0.1, 300);

    this.scene.add(new THREE.HemisphereLight(0x4f97b8, 0x081420, 1.7));
    const key = new THREE.DirectionalLight(0x9bdcf4, 1.05);
    key.position.set(6, 11, 8);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0x2f6f8f, 0.45);
    fill.position.set(-7, 4, -6);
    this.scene.add(fill);

    this.shell = new THREE.Group();
    this.scene.add(this.shell);

    this.ray = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();
    this.pointer = new THREE.Vector2();
    this.viewYaw = Math.PI / 4;
    this.viewPitch = 0.6;
    this.targetYaw = this.viewYaw;
    this.targetPitch = this.viewPitch;

    this._bindPointer();
    this._observe();
    this._loop();
  }

  /* ---- 尺寸自适应 ---- */
  _observe() {
    this.ro = new ResizeObserver(() => this._resize());
    this.ro.observe(this.container);
    this._resize();
  }

  _resize() {
    const w = this.container.clientWidth || 600;
    const h = this.container.clientHeight || 400;
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    this._fitCamera();
  }

  _bounds() {
    if (!this.rooms.length) {
      return { x0: -3, x1: 3, z0: -3, z1: 3, h: 2.8 };
    }
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, h = 0;
    this.rooms.forEach((r) => {
      x0 = Math.min(x0, r.x - r.w / 2);
      x1 = Math.max(x1, r.x + r.w / 2);
      z0 = Math.min(z0, r.z - r.d / 2);
      z1 = Math.max(z1, r.z + r.d / 2);
      h = Math.max(h, r.h);
    });
    return { x0, x1, z0, z1, h };
  }

  _fitCamera() {
    const W = Math.max(this.width, 1);
    const H = Math.max(this.height, 1);
    const aspect = W / H;
    const cam = this.camera;
    const b = this._bounds();

    // 取景只按「地面 + 半层高」算：房间现在没有整面墙，
// 用天花板顶点去拟合会白白留出一大块空白
    const corners = [];
    for (const x of [b.x0, b.x1]) for (const y of [0, b.h * 0.5]) for (const z of [b.z0, b.z1]) {
      corners.push(new THREE.Vector3(x, y, z));
    }

    const cp = Math.cos(this.viewPitch);
    const dir = new THREE.Vector3(
      Math.sin(this.viewYaw) * cp,
      Math.sin(this.viewPitch),
      Math.cos(this.viewYaw) * cp
    );
    const center = new THREE.Vector3((b.x0 + b.x1) / 2, b.h * 0.42, (b.z0 + b.z1) / 2);

    cam.position.copy(center).addScaledVector(dir, 40);
    cam.lookAt(center);
    cam.updateMatrixWorld();

    // 先用一个够大的视锥兜住，再按真实投影框反算缩放，
    // 免得房间多一点、尺寸差一点就要手调系数
    let viewH = Math.max(b.h, Math.abs(b.z1 - b.z0) + b.h) * 2.2;
    let viewW = viewH * aspect;

    const padTop = Math.min(104, H * 0.24);
    const padBottom = Math.min(62, H * 0.15);
    const regionTop = 1 - (2 * padTop) / H;
    const regionBottom = -1 + (2 * padBottom) / H;
    const regionW = 0.86 * 2;
    const regionH = regionTop - regionBottom;

    const apply = () => {
      cam.left = -viewW / 2;
      cam.right = viewW / 2;
      cam.top = viewH / 2;
      cam.bottom = -viewH / 2;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
    };
    const ndc = (p) => p.clone().applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix);

    apply();
    for (let pass = 0; pass < 2; pass += 1) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      corners.forEach((c) => {
        const v = ndc(c);
        x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x);
        y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
      });
      const kx = regionW / Math.max(x1 - x0, 1e-3);
      const ky = regionH / Math.max(y1 - y0, 1e-3);
      const k = Math.min(kx, ky);

      viewW /= k;
      viewH /= k;
      apply();

      let x0b = Infinity, x1b = -Infinity, y0b = Infinity, y1b = -Infinity;
      corners.forEach((c) => {
        const v = ndc(c);
        x0b = Math.min(x0b, v.x); x1b = Math.max(x1b, v.x);
        y0b = Math.min(y0b, v.y); y1b = Math.max(y1b, v.y);
      });
      const shiftX = ((x0b + x1b) / 2) * (viewW / 2);
      const shiftY = ((y0b + y1b) / 2 - (regionTop + regionBottom) / 2) * (viewH / 2);

      const e = cam.matrixWorld.elements;
      const right = new THREE.Vector3(e[0], e[1], e[2]);
      const upv = new THREE.Vector3(e[4], e[5], e[6]);
      cam.position.addScaledVector(right, shiftX).addScaledVector(upv, shiftY);
      cam.updateMatrixWorld();
    }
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
    }));
    const key = JSON.stringify(rooms.map((r) => [r.id, r.w, r.d, r.h, r.x, r.z, r.name]));
    if (key === this._floorKey) return;
    this._floorKey = key;
    this.rooms = rooms;
    if (this._selRoomId) this.selRoom = rooms.find((r) => r.id === this._selRoomId) || null;
    this._buildShell();
    this._fitCamera();
    this._paintRooms();
  }

  _clearShell() {
    while (this.shell.children.length) {
      const child = this.shell.children.pop();
      child.traverse?.((o) => {
        o.geometry?.dispose?.();
        if (o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          mats.forEach((m) => m.map?.dispose?.(), m.dispose?.());
        }
      });
      child.geometry?.dispose?.();
      child.material?.dispose?.();
    }
    this.roomShells.forEach((s) => {
      s.label?.remove();
      s.dim?.remove();
    });
    this.roomShells.clear();
  }

  _buildShell() {
    this._clearShell();
    this.rooms.forEach((room) => this._buildRoom(room));
  }

  _buildRoom(room) {
    const g = new THREE.Group();
    g.position.set(room.x, 0, room.z);
    this.shell.add(g);

    const { w, d, h } = room;
    const X0 = -w / 2, X1 = w / 2, Z0 = -d / 2, Z1 = d / 2;

    // 房间做成一块有厚度的板：模型感来自这层实体边，而不是贴一张平面
    const slabH = 0.14;
    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(w, slabH, d),
      new THREE.MeshBasicMaterial({ color: 0x0a1c27 })
    );
    slab.position.y = -slabH / 2;
    g.add(slab);

    // 地板：细砖缝，靠底色和描边出体积，不铺大面积玻璃
    const tex = FLOOR_TEX.clone();
    tex.needsUpdate = true;
    tex.repeat.set(Math.max(1, w / 1.6), Math.max(1, d / 1.6));
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(w - 0.02, d - 0.02),
      new THREE.MeshBasicMaterial({ map: tex, color: 0x9fd8ea })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0.003;
    g.add(floor);

    // 墙裙：矮墙给房间"厚度"，高度只到 0.3m，不挡视线
    const paraH = Math.min(0.3, h * 0.13);
    const paraMat = new THREE.MeshBasicMaterial({ color: 0x2b6478 });
    const paras = [];
    const addPara = (len, px, pz, ry) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(len, paraH, 0.06), paraMat);
      m.position.set(px, paraH / 2, pz);
      m.rotation.y = ry;
      g.add(m);
      paras.push(m);
    };
    addPara(w, 0, Z0, 0);
    addPara(w, 0, Z1, 0);
    addPara(d, X0, 0, Math.PI / 2);
    addPara(d, X1, 0, Math.PI / 2);

    // 墙面不糊整面玻璃：只留四根角柱 + 顶面轮廓，房间高度读得出来又不挡视线
    const line = (pts, color, opacity) => {
      const geo = new THREE.BufferGeometry().setFromPoints(
        pts.map((p) => new THREE.Vector3(p[0], p[1], p[2]))
      );
      g.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity })));
    };
    line([[X0, paraH, Z0], [X0, h, Z0]], 0x5fd8f5, 0.26);
    line([[X1, paraH, Z0], [X1, h, Z0]], 0x5fd8f5, 0.26);
    line([[X0, paraH, Z1], [X0, h, Z1]], 0x5fd8f5, 0.12);
    line([[X1, paraH, Z1], [X1, h, Z1]], 0x5fd8f5, 0.12);
    line([[X0, 0.004, Z0], [X1, 0.004, Z0]], 0x6fe6ff, 0.85);
    line([[X0, 0.004, Z1], [X1, 0.004, Z1]], 0x6fe6ff, 0.5);
    line([[X0, 0.004, Z0], [X0, 0.004, Z1]], 0x6fe6ff, 0.5);
    line([[X1, 0.004, Z0], [X1, 0.004, Z1]], 0x6fe6ff, 0.5);
    line([[X0, h, Z0], [X1, h, Z0]], 0x3aa8c9, 0.3);
    line([[X0, h, Z0], [X0, h, Z1]], 0x3aa8c9, 0.22);
    line([[X1, h, Z0], [X1, h, Z1]], 0x3aa8c9, 0.16);
    line([[X0, h, Z1], [X1, h, Z1]], 0x3aa8c9, 0.1);

    // 家具：按房型摆，跟着房间一起移动
    g.add(buildFurniture(room));

    // 房名标签
    const label = document.createElement('div');
    label.className = 'lbl room';
    label.textContent = room.name;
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
      paras,
      planes: {
        // 平面都按世界坐标存，射线交点直接可用
        floor: new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.0),
        ceiling: new THREE.Plane(new THREE.Vector3(0, -1, 0), h),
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

  _worldPos(room, item) {
    return new THREE.Vector3(room.x + item.x, item.y, room.z + item.z);
  }

  setDevices(list) {
    const keep = new Map(this.devices.map((d) => [d.entity_id, d]));
    const next = [];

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
      next.push(dev);
    });

    this.devices.forEach((d) => {
      if (!next.includes(d)) this._removeDevice(d);
    });
    this.devices = next;
  }

  _createDevice(item, room) {
    const group = new THREE.Group();
    this.scene.add(group);

    const label = document.createElement('div');
    label.className = 'lbl';
    label.textContent = item.name;
    this.labelHost.appendChild(label);

    const dev = {
      entity_id: item.entity_id,
      domain: item.domain,
      name: item.name,
      surface: item.surface,
      room,
      group,
      label,
      targetPos: new THREE.Vector3(0, 0, 0),
      level: 0,
      target: 0,
      flash: 0,
      on: false,
    };

    const hit = new THREE.Mesh(
      new THREE.BoxGeometry(0.55, 0.55, 0.55),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    hit.userData.device = dev;
    this.scene.add(hit);
    dev.hit = hit;

    this._buildFixture(dev);
    return dev;
  }

  _buildFixture(dev) {
    const h = dev.room.h;
    const g = dev.group;
    const isCeilingLight = dev.domain === 'light' && dev.surface === 'ceiling';

    if (isCeilingLight) {
      const plate = new THREE.Mesh(
        new THREE.CylinderGeometry(0.3, 0.31, 0.055, 40),
        new THREE.MeshStandardMaterial({ color: 0x14313f, metalness: 0.45, roughness: 0.55 })
      );
      plate.position.y = 0.052;
      g.add(plate);

      const face = new THREE.Mesh(
        new THREE.CircleGeometry(0.275, 40),
        new THREE.MeshBasicMaterial({ color: 0x16323f, side: THREE.DoubleSide })
      );
      face.rotation.x = -Math.PI / 2;
      face.position.y = 0.081;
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

      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: HALO_TEX, color: 0xffb066, transparent: true, opacity: 0.5,
          blending: THREE.AdditiveBlending, depthWrite: false,
        })
      );
      halo.scale.setScalar(1.45);
      g.add(halo);
      dev.halo = halo;

      const light = new THREE.PointLight(0xffb066, 0, 9, 2);
      light.position.y = -0.3;
      g.add(light);
      dev.light = light;

    } else if (dev.domain === 'light') {
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.022, 0.022, 1.36, 12),
        new THREE.MeshStandardMaterial({ color: 0x1d3d4d, metalness: 0.7, roughness: 0.35 })
      );
      pole.position.y = 0.68;
      g.add(pole);

      const shade = new THREE.Mesh(
        new THREE.CylinderGeometry(0.19, 0.24, 0.32, 20, 1, true),
        new THREE.MeshBasicMaterial({
          color: 0x16323f, transparent: true, opacity: 0.8, side: THREE.DoubleSide,
        })
      );
      shade.position.y = 1.55;
      g.add(shade);
      dev.face = shade;

      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: HALO_TEX, color: 0xffb066, transparent: true, opacity: 0.4,
          blending: THREE.AdditiveBlending, depthWrite: false,
        })
      );
      halo.scale.setScalar(1.5);
      halo.position.y = 1.55;
      g.add(halo);
      dev.halo = halo;

      const pool = this._makePool(1.0);
      pool.position.y = -dev.targetPos.y + 0.02;
      g.add(pool);
      dev.pool = pool;

    } else if (dev.domain === 'climate') {
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(1.0, 0.3, 0.22),
        new THREE.MeshStandardMaterial({ color: 0x0e2130, metalness: 0.55, roughness: 0.42 })
      );
      g.add(body);
      dev.body = body;

      const vent = new THREE.Mesh(
        new THREE.PlaneGeometry(0.88, 0.05),
        new THREE.MeshBasicMaterial({ color: 0x6ef2ff, transparent: true, opacity: 0.15 })
      );
      vent.position.set(0, -0.12, 0.115);
      g.add(vent);
      dev.vent = vent;

      const windCone = makeCone(0.52, 1.7, 0x9fdcff, 0.7);
      windCone.rotation.x = -Math.PI / 2 + 0.25;
      windCone.position.set(0, -0.33, 0.94);
      g.add(windCone);
      dev.windCone = windCone;

      dev.windLines = [];
      for (let k = 0; k < 3; k += 1) {
        const pts = [];
        for (let i = 0; i < 9; i += 1) pts.push(new THREE.Vector3(0, 0, 0));
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({
            color: 0xcdefff, transparent: true, opacity: 0, depthWrite: false,
            blending: THREE.AdditiveBlending,
          })
        );
        g.add(line);
        dev.windLines.push({ line, phase: k * 0.8 });
      }

      dev.wind = [];
      for (let i = 0; i < 7; i += 1) {
        const sp = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: GLOW_TEX, color: 0xd9f6ff, transparent: true, opacity: 0,
            blending: THREE.AdditiveBlending, depthWrite: false,
          })
        );
        sp.userData.phase = i / 7;
        sp.userData.lane = (i - 2) * 0.2;
        sp.scale.setScalar(0.24);
        g.add(sp);
        dev.wind.push(sp);
      }

    } else if (dev.domain === 'cover') {
      dev.panels = [];
      const mat = new THREE.MeshStandardMaterial({
        color: 0x3f8bab, roughness: 0.62, metalness: 0.05,
        side: THREE.DoubleSide, transparent: true, opacity: 0.46,
      });
      for (let i = 0; i < 4; i += 1) {
        const m = mat.clone();
        m.opacity = i % 2 ? 0.3 : 0.58;
        const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 1), m);
        panel.rotation.y = Math.PI / 2;
        panel.userData.baseZ = -0.51 + i * 0.34;
        panel.position.z = panel.userData.baseZ;
        g.add(panel);
        dev.panels.push(panel);
      }
      const rod = new THREE.Mesh(
        new THREE.BoxGeometry(0.075, 0.055, 1.94),
        new THREE.MeshStandardMaterial({ color: 0x4f8ba3, metalness: 0.65, roughness: 0.3 })
      );
      g.add(rod);
      this._layoutCover(dev);

    } else if (dev.domain === 'sensor' || dev.domain === 'binary_sensor') {
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(0.21, 0.27, 0.05),
        new THREE.MeshStandardMaterial({ color: 0x0e2231, metalness: 0.6, roughness: 0.4 })
      );
      g.add(body);
      const led = new THREE.Mesh(
        new THREE.CircleGeometry(0.026, 14),
        new THREE.MeshBasicMaterial({ color: 0x6ef2ff, transparent: true, opacity: 0.5 })
      );
      led.position.set(0.045, 0.055, 0.024);
      g.add(led);
      dev.face = led;

    } else {
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(0.34, 0.44, 0.07),
        new THREE.MeshStandardMaterial({ color: 0x0d2231, metalness: 0.65, roughness: 0.35 })
      );
      g.add(body);
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(0.27, 0.35),
        new THREE.MeshBasicMaterial({ color: 0x1d6f8c, transparent: true, opacity: 0.6 })
      );
      face.position.z = 0.038;
      g.add(face);
      dev.face = face;
    }
  }

  _layoutCover(dev) {
    if (!dev.panels) return;
    const h = dev.room.h;
    const top = Math.min(dev.targetPos.y, h - 0.06);
    const hh = Math.max(0.7, Math.min(2.0, top - 0.1));
    dev.panels.forEach((panel) => {
      panel.scale.y = hh;
      panel.position.y = -hh / 2;
    });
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
    return m;
  }

  _removeDevice(dev) {
    this.scene.remove(dev.group);
    this.scene.remove(dev.hit);
    dev.hit.geometry.dispose();
    dev.hit.material.dispose();
    dev.label.remove();
    dev.group.traverse((obj) => {
      obj.geometry?.dispose?.();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => m.dispose?.());
      }
    });
    if (this.selected === dev) this.selected = null;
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
          level = on ? (typeof bri === 'number' ? Math.max(0.12, bri / 255) : 1) : 0;
        } else if (domain === 'climate') {
          on = state.state !== 'off' && state.state !== 'unavailable';
          level = on ? 0.75 : 0;
        } else if (domain === 'cover') {
          const pos = state.attributes.current_position;
          on = typeof pos === 'number' ? pos > 5 : state.state === 'open';
          level = typeof pos === 'number' ? pos / 100 : on ? 1 : 0;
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
        if (on && dev.domain !== 'climate') this._spawnShock(dev.targetPos, 0xffb066, 1.1);
      }
      dev.on = on;
      dev.target = level;
    });
    this._ready = true;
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
    let moved = false;
    let swallowClick = false;

    const setPointer = (ev) => {
      const rect = el.getBoundingClientRect();
      this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    };

    el.addEventListener('pointermove', (ev) => {
      setPointer(ev);

      if (roomDrag) {
        const dist = Math.hypot(ev.clientX - roomDrag.x, ev.clientY - roomDrag.y);
        if (!moved && dist < 4) return;
        moved = true;
        swallowClick = true;
        el.style.cursor = 'grabbing';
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
        const p = this._projectDevice(drag.dev, this.pointer);
        if (p) {
          drag.dev.targetPos.copy(p);
          drag.dev.group.position.copy(p);
          drag.dev.hit.position.copy(p);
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
        this.targetYaw = orbit.yaw + dx * 0.0085;
        this.targetPitch = THREE.MathUtils.clamp(orbit.pitch + dy * 0.0068, 0.1, 0.95);
        return;
      }

      const dev = this._pick(ev);
      this.hover = dev;
      if (this.layoutMode) {
        el.style.cursor = this._pickRoom(ev.clientX, ev.clientY) ? 'move' : 'default';
        return;
      }
      el.style.cursor = dev ? 'pointer' : 'default';
    });

    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      setPointer(ev);
      moved = false;

      // 布局模式：先看是不是要搬房间
      if (this.layoutMode) {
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
          el.setPointerCapture?.(ev.pointerId);
          return;
        }
        this.selectRoom(null);
      }

      const dev = this._pick(ev);
      if (dev && (this.assignMode || dev.draggable !== false)) {
        this.select(dev);
        drag = { dev, x: ev.clientX, y: ev.clientY };
      } else {
        drag = null;
        orbit = { x: ev.clientX, y: ev.clientY, yaw: this.targetYaw, pitch: this.targetPitch };
      }
      el.setPointerCapture?.(ev.pointerId);
    });

    el.addEventListener('pointerup', (ev) => {
      el.style.cursor = this.layoutMode ? 'move' : '';
      el.releasePointerCapture?.(ev.pointerId);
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
      el.style.cursor = this.layoutMode ? 'move' : '';
    });

    el.addEventListener('click', (ev) => {
      if (swallowClick) return;
      if (this.layoutMode) {
        const r = this._pickRoom(ev.clientX, ev.clientY);
        this.selectRoom(r?.room || null);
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
    if (!this.ray.ray.intersectPlane(plane, hit)) return null;

    const lx = THREE.MathUtils.clamp(hit.x - room.x, -room.w / 2 + 0.18, room.w / 2 - 0.18);
    const lz = THREE.MathUtils.clamp(hit.z - room.z, -room.d / 2 + 0.18, room.d / 2 - 0.18);
    let ly = THREE.MathUtils.clamp(hit.y, 0.06, room.h - 0.04);

    if (dev.surface === 'ceiling') ly = room.h - 0.06;
    if (dev.surface === 'floor') ly = 0;
    if (dev.surface === 'wall') ly = THREE.MathUtils.clamp(hit.y, 0.4, room.h - 0.12);

    return new THREE.Vector3(room.x + lx, ly, room.z + lz);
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
    const surface = SURFACE_OF_DOMAIN[domain] || 'floor';
    const lx = THREE.MathUtils.clamp(hit.x - room.x, -room.w / 2 + 0.2, room.w / 2 - 0.2);
    const lz = THREE.MathUtils.clamp(hit.z - room.z, -room.d / 2 + 0.2, room.d / 2 - 0.2);
    let y = 0;
    if (surface === 'ceiling') y = room.h - 0.06;
    else if (surface === 'wall') y = room.h * 0.62;
    else if (surface === 'left') y = room.h * 0.62;
    return { room, surface, x: lx, y, z: lz };
  }

  setAssignMode(on) {
    this.assignMode = on;
    this.devices.forEach((d) => d.label.classList.toggle('sel', on && d === this.selected));
  }

  select(dev) {
    this.selected = dev;
    this.devices.forEach((d) => d.label.classList.toggle('sel', d === dev));
    this.hooks.onSelect?.(dev);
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
      const on = this.layoutMode && this.selRoom && this.selRoom.id === id;
      const bad = this._overlapRoom && this._overlapRoom.id === id && this._overlaps(this._overlapRoom) > 0.02;
      shell.floor?.material.color.set(bad ? 0xff9d7a : on ? 0xd7f4ff : 0x9fd8ea);
      (shell.paras || []).forEach((m) => m.material.color.set(bad ? 0xe8734e : on ? 0x49b6d4 : 0x2b6478));
      shell.label?.classList.toggle('sel', !!on);
      if (shell.dim) shell.dim.classList.toggle('on', !!on);
    });
  }

  // 射线打到哪个房间的地板（房间局部矩形内），返回最近的房间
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

  // 拖动房间：整体平移，房间里的设备跟着走
  _moveRoom(room, x, z) {
    const spot = this._snapRoom(room, x, z);
    room.x = spot.x;
    room.z = spot.z;
    const shell = this.roomShells.get(room.id);
    if (shell) {
      shell.group.position.set(room.x, 0, room.z);
      this._syncRoomPlanes(room, shell);
    }
    this.devices.forEach((dev) => {
      if (dev.room !== room || !dev.data) return;
      dev.targetPos.set(room.x + dev.data.x, dev.data.y, room.z + dev.data.z);
      dev.group.position.copy(dev.targetPos);
      dev.hit.position.copy(dev.targetPos);
    });
    this._overlapRoom = room;
    this._paintRooms();
  }

  // 网格 0.1 m + 与相邻房间的边/中心对齐（差 0.22 m 以内自动贴齐）
  _snapRoom(room, x, z) {
    const grid = (v) => Math.round(v / 0.1) * 0.1;
    const snapAxis = (v, half, other, otherHalf) => {
      const cands = [grid(v), other, other - otherHalf - half, other + otherHalf + half];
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
    const placed = [];

    this.roomShells.forEach((shell, id) => {
      const room = this.roomById(id);
      if (!room || !shell.label) return;
      this._tmp.set(room.x, 0.02, room.z + room.d / 2 - 0.25).project(this.camera);
      const x = (this._tmp.x * 0.5 + 0.5) * this.width;
      const y = (-this._tmp.y * 0.5 + 0.5) * this.height;
      shell.label.style.transform = `translate(-50%,-50%) translate(${x}px,${y}px)`;
      shell.label.style.opacity = x > -80 && x < this.width + 80 ? '0.9' : '0';

      if (shell.dim) {
        this._tmp
          .set(room.x, 0.02, room.z + room.d / 2 + 0.78)
          .project(this.camera);
        const dx = (this._tmp.x * 0.5 + 0.5) * this.width;
        const dy = (-this._tmp.y * 0.5 + 0.5) * this.height;
        shell.dim.style.transform = `translate(-50%,-50%) translate(${dx}px,${dy}px)`;
      }
    });

    // 一屏只挂有限个设备名：选中/悬停的必显示，其余按重要度补，
    // 排到名额以外的只在悬停时冒出来，避免几十个标签糊成一团
    const order = { light: 0, climate: 1, cover: 2, fan: 3, media_player: 4 };
    const cand = [];
    this.devices.forEach((dev) => {
      this._tmp
        .set(
          dev.targetPos.x,
          dev.targetPos.y + (dev.surface === 'ceiling' ? -0.4 : 0.34),
          dev.targetPos.z
        )
        .project(this.camera);
      cand.push({
        dev,
        x: (this._tmp.x * 0.5 + 0.5) * this.width,
        y: (-this._tmp.y * 0.5 + 0.5) * this.height,
        rank: order[dev.domain] ?? 9,
      });
    });

    const budget = this.assignMode ? 99 : 12;
    const list = cand.filter((c) => c.dev === this.selected || c.dev === this.hover);
    const rest = cand
      .filter((c) => c.dev !== this.selected && c.dev !== this.hover && c.rank < 9)
      .sort((a, b) => a.rank - b.rank);
    for (const c of rest) {
      if (list.length >= budget) break;
      list.push(c);
    }
    const visible = new Set(list.map((c) => c.dev));

    cand.forEach(({ dev, x, y: y0 }) => {
      if (!visible.has(dev)) {
        dev.label.style.opacity = '0';
        return;
      }
      let y = y0;
      for (let i = 0; i < 8; i += 1) {
        const clash = placed.some((p) => Math.abs(p.x - x) < 92 && Math.abs(p.y - y) < 24);
        if (!clash) break;
        y += 26;
      }
      placed.push({ x, y });
      dev.label.style.transform = `translate(-50%,-50%) translate(${x}px,${y}px)`;
      dev.label.style.opacity = x > -60 && x < this.width + 60 ? '1' : '0';
      dev.label.classList.toggle('on', dev.on && dev.domain !== 'sensor');
    });
  }

  /* ---- 渲染循环 ---- */
  _loop() {
    const clock = new THREE.Clock();
    const tick = () => {
      this._raf = requestAnimationFrame(tick);
      if (!this._visible) return;

      const dt = Math.min(clock.getDelta(), 0.05);
      const t = clock.elapsedTime;

      const ease = Math.min(1, dt * 13);
      let refit = false;
      if (Math.abs(this.targetYaw - this.viewYaw) > 1e-4) {
        this.viewYaw += (this.targetYaw - this.viewYaw) * ease;
        refit = true;
      }
      if (Math.abs(this.targetPitch - this.viewPitch) > 1e-4) {
        this.viewPitch += (this.targetPitch - this.viewPitch) * ease;
        refit = true;
      }
      if (refit) this._fitCamera();

      this.devices.forEach((dev) => {
        dev.level += (dev.target - dev.level) * Math.min(1, dt * 5.2);
        dev.flash = Math.max(0, dev.flash - dt * 1.5);
        const L = Math.min(1, dev.level + dev.flash * 0.35);

        if (dev.face) {
          if (dev.domain === 'light') {
            dev.face.material.color.copy(OFFLINE).lerp(WARM, dev.level);
          } else {
            dev.face.material.opacity = 0.16 + L * 0.76;
          }
        }
        if (dev.cone) {
          dev.cone.material.uniforms.uOpacity.value = L * (0.9 + Math.sin(t * 2.1) * 0.04);
        }
        if (dev.outer) {
          dev.outer.material.uniforms.uOpacity.value = L * (0.24 + Math.sin(t * 1.7) * 0.03);
        }
        if (dev.pool) {
          dev.pool.material.opacity = dev.level * 0.8;
          dev.pool.scale.setScalar(0.84 + dev.level * 0.28);
          dev.pool.material.color.copy(COOL).lerp(WARM, dev.level);
        }
        if (dev.halo) {
          dev.halo.material.opacity = 0.12 + dev.level * 0.3;
          dev.halo.material.color.copy(dev.domain === 'climate' ? COOL : WARM);
        }
        if (dev.light) dev.light.intensity = dev.level * 9;
        if (dev.vent) dev.vent.material.opacity = 0.12 + dev.level * 0.6;
        if (dev.wind) {
          if (dev.windCone) dev.windCone.material.uniforms.uOpacity.value = dev.level * 0.7;
          if (dev.windLines) {
            dev.windLines.forEach((w) => {
              const arr = w.line.geometry.attributes.position.array;
              for (let i = 0; i < 9; i += 1) {
                const u = i / 8;
                arr[i * 3] = Math.sin(u * 4.2 + t * 2.4 + w.phase) * 0.3 * u;
                arr[i * 3 + 1] =
                  -0.12 - u * 0.88 + Math.sin(u * 2.6 + t * 1.8 + w.phase) * 0.1;
                arr[i * 3 + 2] = 0.12 + u * 1.3 + Math.sin(u * 3 + t * 1.2) * 0.08;
              }
              w.line.geometry.attributes.position.needsUpdate = true;
              w.line.material.opacity = dev.level * 0.34;
            });
          }
          dev.wind.forEach((sp) => {
            const ph = (t * 0.38 + sp.userData.phase) % 1;
            sp.position.set(
              sp.userData.lane + Math.sin(ph * 6.3 + sp.userData.phase * 7) * 0.16,
              -0.16 - ph * 0.95,
              0.16 + ph * 1.8
            );
            sp.scale.setScalar(0.26 + ph * 0.5);
            sp.material.opacity = dev.level * Math.sin(ph * Math.PI) * 0.85;
          });
        }
        if (dev.panels) {
          dev.panels.forEach((panel) => {
            const dir = panel.userData.baseZ > 0 ? 1 : -1;
            panel.position.z = panel.userData.baseZ + dev.level * 0.5 * dir;
          });
        }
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

      this._updateLabels();
      this.renderer.render(this.scene, this.camera);
    };
    tick();
  }

  setVisible(visible) {
    this._visible = visible;
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this.ro?.disconnect();
    this.devices.forEach((d) => this._removeDevice(d));
    this.devices = [];
    this._clearShell();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

/* ---------------- 家具 ---------------- */
// 家具只用低矮实体块表达：顶面比侧面亮一档，跟房间的板式语言一致，
// 高度压在 1.2 m 以内，不抢设备的注意力
// 家具用中性灰蓝（白模感），把高饱和的青留给房间结构与设备，
// 一眼能分出「房子」和「家具」
const F_BODY = 0x33454e;
const F_TOP = 0x536f7b;
const F_SOFT = 0x3d5158;
const F_METAL = 0x5a7681;
const F_EDGE = 0xa8c8d4;

function furnBox(w, h, d, x, y, z, color, noEdge) {
  const geo = new THREE.BoxGeometry(Math.max(w, 0.04), Math.max(h, 0.03), Math.max(d, 0.04));
  const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: color ?? F_BODY }));
  m.position.set(x, y + h / 2, z);
  // 细棱边让家具在大俯视角下也有实体轮廓，不至于糊成一块地板
  if (!noEdge) {
    m.add(
      new THREE.LineSegments(
        new THREE.EdgesGeometry(geo),
        new THREE.LineBasicMaterial({ color: F_EDGE, transparent: true, opacity: 0.32 })
      )
    );
  }
  return m;
}

// 带「台面」的家具：主体 + 一层 3 cm 亮顶
function furnTop(w, h, d, x, y, z, body, top) {
  const g = new THREE.Group();
  g.add(furnBox(w, h - 0.03, d, 0, y, 0, body ?? F_BODY));
  g.add(furnBox(w, 0.03, d, 0, y + h - 0.03, 0, top ?? F_TOP));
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

function buildFurniture(room) {
  const group = new THREE.Group();
  const { w, d } = room;
  const X0 = -w / 2, X1 = w / 2, Z0 = -d / 2, Z1 = d / 2;
  const type = String(room.type || '').toLowerCase();

  if (type === 'living') {
    // 沙发（靠左墙）+ 茶几 + 电视柜（后墙）
    const sw = Math.min(2.0, w * 0.55);
    const sx = X0 + 0.62;
    const sz = Z0 + 0.95;
    group.add(furnTop(sw, 0.38, 0.86, sx, 0, sz, F_SOFT, 0x455b64));
    group.add(furnBox(sw, 0.42, 0.16, sx, 0.38, sz - 0.35, F_SOFT));
    group.add(furnBox(0.16, 0.24, 0.86, sx - sw / 2 + 0.08, 0.38, sz, F_SOFT));
    group.add(furnBox(0.16, 0.24, 0.86, sx + sw / 2 - 0.08, 0.38, sz, F_SOFT));
    group.add(furnTop(Math.min(1.05, w * 0.3), 0.3, 0.55, -0.1, 0, sz + 1.05));
    group.add(furnTop(Math.min(1.8, w * 0.5), 0.4, 0.34, 0.2, 0, Z1 - 0.24, F_METAL, 0x5f7f8b));
    group.add(furnBox(Math.min(1.3, w * 0.36), 0.62, 0.05, 0.2, 0.5, Z1 - 0.11, 0x0e2a36));
    // 沙发坐垫分缝
    group.add(furnBox(0.02, 0.1, 0.72, sx - sw * 0.17, 0.34, sz, 0x27363c));
    group.add(furnBox(0.02, 0.1, 0.72, sx + sw * 0.17, 0.34, sz, 0x27363c));
    // 绿植：盆 + 冠
    group.add(furnTop(0.3, 0.34, 0.3, X1 - 0.32, 0, Z1 - 0.34, 0x1b4a44, 0x2f7a68));
    group.add(furnBox(0.34, 0.46, 0.34, X1 - 0.32, 0.34, Z1 - 0.34, 0x2c6b52));

  } else if (type === 'master' || type === 'bedroom') {
    // 双人床靠后墙 + 两个床头柜 + 衣柜靠左墙
    const bw = Math.min(1.62, w * 0.5);
    const bl = Math.min(2.0, d * 0.55);
    const bx = (type === 'master' ? 0.35 : 0.2);
    group.add(furnTop(bw, 0.44, bl, bx, 0, Z0 + bl / 2 + 0.22, 0x33454e, 0x51707c));
    group.add(furnBox(bw, 0.62, 0.1, bx, 0.44, Z0 + 0.26, 0x2b3a42));
    // 被子 + 两个枕头，让床一眼能认出来
    group.add(furnBox(bw * 0.94, 0.1, bl * 0.62, bx, 0.44, Z0 + 0.22 + bl * 0.7, 0x7fa9b8));
    group.add(furnBox(bw * 0.36, 0.12, 0.3, bx - bw * 0.22, 0.44, Z0 + 0.5, 0xb6d2dc));
    group.add(furnBox(bw * 0.36, 0.12, 0.3, bx + bw * 0.22, 0.44, Z0 + 0.5, 0xb6d2dc));
    group.add(furnTop(0.42, 0.4, 0.38, bx - bw / 2 - 0.32, 0, Z0 + 0.42, F_BODY));
    group.add(furnTop(0.42, 0.4, 0.38, bx + bw / 2 + 0.32, 0, Z0 + 0.42, F_BODY));
    group.add(furnTop(0.56, 1.25, Math.min(1.7, d * 0.5), X0 + 0.3, 0, Z1 - 0.95, 0x2b3a42, 0x41555e));

  } else if (type === 'kitchen') {
    // L 形操作台 + 吊柜
    group.add(furnTop(w - 0.5, 0.85, 0.58, 0.05, 0, Z1 - 0.3, F_BODY, 0x5c7d89));
    group.add(furnTop(0.58, 0.85, Math.max(0.8, d - 1.0), X0 + 0.3, 0, Z0 + (d - 1.0) / 2, F_BODY, 0x5c7d89));
    group.add(furnBox(0.42, 0.3, 0.36, X0 + 0.3, 0.85, Z0 + 0.55, 0x0f2b36)); // 灶
    group.add(furnBox(Math.min(1.6, w * 0.45), 0.62, 0.34, 0.3, 1.5, Z1 - 0.19, 0x384b54));

  } else if (type === 'bath' || type === 'bathroom') {
    // 马桶 + 洗手台 + 淋浴区
    group.add(furnTop(0.4, 0.4, 0.62, X1 - 0.34, 0, Z0 + 0.55, 0x33454e, 0x51707c));
    group.add(furnBox(0.4, 0.34, 0.16, X1 - 0.34, 0.4, Z0 + 0.3, 0x33454e));
    group.add(furnTop(0.92, 0.8, 0.46, X0 + 0.5, 0, Z0 + 0.3, F_BODY, 0x5c7d89));
    group.add(furnBox(0.9, 0.03, 1.25, X1 - 0.5, 0.02, Z1 - 0.7, 0x0f2b36));
    group.add(furnLine([[X1 - 1.0, 0, Z1 - 0.08], [X1 - 1.0, 1.1, Z1 - 0.08]], 0x6fe6ff, 0.3));
    group.add(furnLine([[X1 - 0.06, 0, Z1 - 0.08], [X1 - 1.0, 0, Z1 - 0.08]], 0x6fe6ff, 0.18));

  } else if (type === 'dining') {
    // 餐桌 + 四把椅子
    group.add(furnTop(1.3, 0.74, 0.85, 0, 0, 0.1, F_BODY, 0x5c7d89));
    [[-0.42, 0], [0.42, 0], [0, -0.68], [0, 0.88]].forEach(([cx, cz]) => {
      group.add(furnTop(0.4, 0.44, 0.4, cx, 0, cz + 0.1, 0x33454e, 0x455b64));
      const back = cz > 0 ? 0.18 : -0.18;
      group.add(furnBox(0.4, 0.36, 0.06, cx, 0.44, cz + 0.1 + back, 0x33454e));
    });

  } else if (type === 'study') {
    // 书桌 + 椅子 + 书架
    group.add(furnTop(Math.min(1.4, w * 0.6), 0.74, 0.6, 0, 0, Z1 - 0.4, F_BODY, 0x5c7d89));
    group.add(furnTop(0.42, 0.46, 0.42, 0, 0, Z1 - 1.0, 0x33454e, 0x455b64));
    group.add(furnTop(0.36, 1.35, 1.1, X0 + 0.28, 0, Z0 + 0.9, 0x2b3a42, 0x41555e));

  } else if (type === 'balcony') {
    // 洗衣机 + 晾衣线
    group.add(furnTop(0.62, 0.85, 0.62, X0 + 0.45, 0, Z0 + 0.45, F_BODY, 0x5c7d89));
    group.add(furnLine([[X0 + 0.2, 1.5, Z1 - 0.2], [X1 - 0.2, 1.5, Z1 - 0.2]], 0x6fe6ff, 0.35));
    group.add(furnLine([[X0 + 0.2, 1.5, Z1 - 0.2], [X0 + 0.2, 0, Z1 - 0.2]], 0x6fe6ff, 0.16));
    group.add(furnLine([[X1 - 0.2, 1.5, Z1 - 0.2], [X1 - 0.2, 0, Z1 - 0.2]], 0x6fe6ff, 0.16));

  } else {
    // 其他：一条矮柜，保证空房间不至于完全空着
    group.add(furnTop(Math.min(1.1, w * 0.45), 0.86, 0.34, 0, 0, Z1 - 0.26, F_BODY, 0x5c7d89));
  }

  return group;
}

/* ---------------- 视图（卡片与面板共用） ---------------- */
class RoomView {
  constructor(root, config) {
    this.config = config || {};
    this.hass = null;
    this.assign = true;
    this._showAll = false;
    this._filter = '';
    this._template = '2b1l';
    this._floors = 1;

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
          <div class="seg"><i class="segv on">查看</i><i class="segd">设计</i></div>
          <div class="btn drawerBtn">设备</div>
          <div class="btn menuBtn">户型</div>
        </div>
        <div class="menu">
          <div class="h">户型</div>
          <div class="row tmpl"></div>
          <div class="sep"></div>
          <div class="h">层数</div>
          <div class="row lvls"></div>
        </div>
        <div class="side">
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
        <div class="status"><i></i><span>正在读取空间…</span></div>
        <div class="hint">拖动空白处旋转 · 拖动设备改位置 · 从设备库拖进房间</div>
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
      segd: root.querySelector('.segd'),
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
      menuBtn: root.querySelector('.menuBtn'),
      menu: root.querySelector('.menu'),
      tmpl: root.querySelector('.tmpl'),
      lvls: root.querySelector('.lvls'),
      dlist: root.querySelector('.dlist'),
      search: root.querySelector('.dsearch input'),
      status: root.querySelector('.status'),
      statusText: root.querySelector('.status span'),
      hint: root.querySelector('.hint'),
      empty: root.querySelector('.empty'),
      dropmask: root.querySelector('.dropmask'),
    };

    this.scene = new RoomScene(this.el.scene, this.el.labels, {
      onPick: (dev) => this._control(dev),
      onSelect: (dev) => this._status(`${dev.name} · 拖动可改位置`, 'cool'),
      onDrag: (dev, p) => this._status(`${dev.name} · ${this._where(dev, p)}`, 'cool'),
      onDrop: (dev, p) => this._saveOne(dev, p),
      onRoomSelect: (room) => this._selectRoom(room),
      onRoomDrag: (room) => this._status(`${room.name} · ${room.w.toFixed(1)}×${room.d.toFixed(1)} m · 松手保存`, 'cool'),
      onRoomMove: (room) => this._roomSave(room, { x: room.x, z: room.z }),
      onBlank: (ev) => {
        if (!this._pendingEntity) return;
        const eid = this._pendingEntity;
        this._pendingEntity = null;
        this._dropEntity(eid, ev.clientX, ev.clientY);
      },
    });

    this._buildMenu();
    this._bindUi();

    this.observer = new IntersectionObserver(
      (entries) => this.scene.setVisible(entries[0].isIntersecting),
      { threshold: 0.05 }
    );
    this.observer.observe(root);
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

    this.el.segv.addEventListener('click', () => this._setMode('view'));
    this.el.segd.addEventListener('click', () => this._setMode('design'));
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

  /* ---- 查看 / 设计 两种模式 ---- */
  _setMode(mode) {
    const design = mode === 'design';
    this._layout = design;
    this.el.segv.classList.toggle('on', !design);
    this.el.segd.classList.toggle('on', design);
    this.el.menu.classList.remove('on');
    this.scene.setLayoutMode(design);
    if (design) this._openSide('rooms');
    else if (this.el.pRooms.classList.contains('on')) this._openSide(null);
    this._syncHint();
    this._renderRoomList();
    this._status(
      design
        ? '设计模式 · 按住房间拖动摆位，左侧列表可改名改尺寸'
        : '查看模式 · 点设备控制，拖空白处转视角',
      design ? 'cool' : ''
    );
  }

  _openSide(tab) {
    this.el.wrap.classList.toggle('sided', !!tab);
    if (!tab) {
      this.el.side.classList.remove('on');
      this.el.drawerBtn.classList.remove('active');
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
    this.el.hint.textContent = this._layout
      ? '按住房间拖动摆位 · 边缘会自动贴合 · 重叠会变红'
      : '拖动空白处旋转 · 拖动设备改位置 · 设备里可拖入设备';
    this.el.hint.classList.add('on');
  }

  _selectRoom(room) {
    this._renderRoomList();
    if (room) this._status(`${room.name} · ${room.w.toFixed(1)} × ${room.d.toFixed(1)} m`, 'cool');
  }

  // 房间列表：一行一个房间，选中的那行原地展开编辑器
  _renderRoomList() {
    const list = this.el.rlist;
    if (!list) return;
    const rooms = this._floor?.rooms || [];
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
              <option value="hallway">过道</option>
            </select>
          </label>
          <div class="fr">
            <label>宽<input class="f-w" type="number" step="0.1" min="1.5" max="20"></label>
            <label>深<input class="f-d" type="number" step="0.1" min="1.5" max="20"></label>
            <label>高<input class="f-h" type="number" step="0.1" min="2" max="6"></label>
          </div>
          <div class="rdel">删除房间 · 设备退回设备库</div>
        </div>`;

      item.querySelector('.rn').textContent = room.name;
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

      const del = item.querySelector('.rdel');
      if (this._delArmed && this.scene.selRoom?.id === room.id) {
        del.classList.add('armed');
        del.textContent = '再点一次确认删除';
      }
      del.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this._roomDelete(room);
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
      const res = await this.hass.callWS(body);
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
      const res = await this.hass.callWS({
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
      const res = await this.hass.callWS({ type: WS_ROOM, action: 'remove', room_id: room.id });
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
    if (first) this._load();
    else if (this.scene.devices.length) {
      this.scene.setStates((eid) => hass.states[eid]);
    }
    this.observer.observe(this.el.wrap);
  }

  async _load() {
    try {
      const res = await this.hass.callWS({ type: WS_GET });
      this._apply(res);
    } catch (err) {
      this._status('读取空间失败：' + (err?.message || err), '');
    }
  }

  _apply(res) {
    this._data = res;
    this._floorsMeta = res.floors || [];
    this._floor = res.floor || { rooms: [] };
    this._devices = res.devices || [];
    this._unplaced = res.unplaced || [];
    this.scene.setFloor(this._floor);
    this._render();
  }

  _activeFloorId() {
    const active = (this._floorsMeta || []).find((f) => f.active);
    return active?.id || this._floor?.id;
  }

  _render() {
    const floor = this._floor || { rooms: [] };
    const rooms = floor.rooms || [];
    const roomIds = new Set(rooms.map((r) => r.id));
    const inFloor = this._devices.filter((d) => roomIds.has(d.room_id));

    const rank = (d) => DEVICE_PRIORITY[d.domain] ?? 9;
    const sorted = [...inFloor].sort(
      (a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name), 'zh')
    );
    const shown = this._showAll ? sorted : sorted.slice(0, ROOM_CAP);
    const hidden = sorted.length - shown.length;

    this.scene.setDevices(shown);
    this.scene.setStates((eid) => this.hass?.states?.[eid]);

    const area = rooms.reduce((sum, r) => sum + (Number(r.w) || 0) * (Number(r.d) || 0), 0);
    this.el.meta.textContent =
      `${rooms.length} 个房间 · ${area.toFixed(1)} ㎡ · ${shown.length}/${inFloor.length} 个设备`;

    this._renderFloors();
    this._renderChips(sorted, shown, hidden);
    this._renderRoomList();
    if (this.el.pDev.classList.contains('on')) this._renderDrawer();

    // 网关不在时明确告诉用户：现在看到的是设计稿，不是真实状态
    const states = inFloor
      .map((d) => this.hass?.states?.[d.entity_id])
      .filter(Boolean);
    const dead = states.filter(
      (s) => s.state === 'unknown' || s.state === 'unavailable'
    ).length;
    this._offline = states.length > 0 && dead / states.length > 0.8;
    this.el.net.classList.toggle('on', this._offline);
    this._syncHint();

    this.el.empty.style.display = shown.length ? 'none' : 'grid';
    if (!this._layout) {
      const rooms = this._floor?.rooms || [];
      this._status(
        shown.length
          ? `${rooms.length} 间房 · ${shown.length}/${this._devices.length} 台设备已摆进房间`
          : '这一层还没有设备 · 右侧「设备」里拖一台进来',
        ''
      );
    }
  }

  _renderFloors() {
    const wrap = this.el.floors;
    wrap.innerHTML = '';
    (this._floorsMeta || []).forEach((f) => {
      const tab = document.createElement('div');
      tab.className = `ftab${f.active ? ' active' : ''}`;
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

  _renderChips(sorted, shown, hidden) {
    const wrap = this.el.chips;
    wrap.innerHTML = '';
    shown.slice(0, 8).forEach((d) => {
      const chip = document.createElement('div');
      chip.className = 'chip' + (d.domain === 'climate' ? ' cool' : '');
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
    const roomName = new Map((this._floor?.rooms || []).map((r) => [r.id, r.name]));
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
      item.innerHTML = `<span class="dot"></span><span class="nm"></span>`;
      item.querySelector('.nm').textContent = d.name;
      if (d.placed) {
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
      const res = await this.hass.callWS({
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
      const res = await this.hass.callWS({ type: WS_SET, devices: [item] });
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
    try {
      const res = await this.hass.callWS({ type: WS_FLOOR, action: 'activate', floor_id: floorId });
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
      const res = await this.hass.callWS({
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
      this.el.statusText.textContent = this._layout
        ? '布局模式 · 拖房间摆位'
        : '拖动旋转 · 拖动设备改位置';
    }, 4200);
  }

  dispose() {
    clearTimeout(this._statusTimer);
    this.observer?.disconnect();
    this.scene.dispose();
  }
}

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
    this.style.background = '#03060a';
  }

  disconnectedCallback() {
    this._view?.dispose();
    this._view = null;
  }
}

customElements.define('hdl-link-room-card', HdlLinkRoomCard);
customElements.define('hdl-link-room-panel', HdlLinkRoomPanel);

window.customCards = window.customCards || [];
window.customCards.push({
  type: 'hdl-link-room-card',
  name: 'HDL LINK 空间视图',
  description: '按户型把设备摆进 3D 空间，拖一拖就能调整位置',
  preview: false,
});

console.info('%c HDL LINK 空间视图已加载 ', 'color:#6ef2ff;background:#04121a');