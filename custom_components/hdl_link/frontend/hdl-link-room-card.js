/* HDL LINK 空间视图
 *
 * 一个模块同时提供两种形态：
 *   hdl-link-room-card    Lovelace 卡片，可拖进任意面板
 *   hdl-link-room-panel   侧边栏全屏视图
 *
 * 房间与设备坐标由后端 WebSocket 提供（hdl_link/spatial/*），
 * Three.js 走同目录 vendor 本地加载，不依赖外网。
 */

import * as THREE from './vendor/three.module.min.js';

const WS_GET = 'hdl_link/spatial/get';
const WS_SET = 'hdl_link/spatial/set';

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
const ROOM_CAP = 26;

const CSS = `
  :host { display: block; }
  .wrap {
    position: relative; width: 100%; height: 100%; overflow: hidden;
    border-radius: var(--ha-card-border-radius, 14px);
    background: radial-gradient(120% 90% at 50% 6%, #0a1a2b 0%, #05090f 58%, #03060a 100%);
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
  .lbl.sel { border-color: rgba(110,242,255,.9); color: #bdf6ff;
    box-shadow: 0 0 0 3px rgba(110,242,255,.12), 0 0 18px rgba(110,242,255,.35); }

  .hud { position: absolute; left: 16px; top: 14px; display: flex; flex-direction: column; gap: 10px;
    max-width: 46%; }
  .title { display: flex; align-items: center; gap: 8px; font-size: 13px; letter-spacing: .06em;
    color: #e8f4ff; font-weight: 600; }
  .title span { font-weight: 400; color: #7fb4c9; letter-spacing: .02em; }
  .meta { font-size: 10.5px; color: #5d7e93; letter-spacing: .04em; }

  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 2px; }
  .chip { font-size: 11px; padding: 3px 8px; border-radius: 7px; color: #86b0c4;
    background: rgba(12,26,38,.78); border: 1px solid rgba(90,140,170,.2); }
  .chip.on { color: #ffc894; border-color: rgba(255,176,102,.36); background: rgba(46,32,18,.6); }
  .chip.cool.on { color: #9eefff; border-color: rgba(110,242,255,.36); background: rgba(12,44,56,.6); }
  .chip.more { color: #7fb6cf; border-style: dashed; cursor: pointer; }
  .chip.more:hover { color: #bdf6ff; border-color: rgba(110,242,255,.5); }

  .tools { position: absolute; right: 16px; top: 14px; display: flex; gap: 8px; }
  .btn { font-size: 11.5px; padding: 6px 11px; border-radius: 8px; cursor: pointer;
    color: #9fd8e8; background: rgba(12,26,38,.8); border: 1px solid rgba(110,242,255,.22);
    transition: .2s; user-select: none; }
  .btn:hover { background: rgba(110,242,255,.12); border-color: rgba(110,242,255,.5); }
  .btn.active { color: #c9f6ff; background: rgba(110,242,255,.15);
    border-color: rgba(110,242,255,.68); box-shadow: inset 0 0 18px rgba(60,220,255,.18); }

  .status { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%);
    display: flex; align-items: center; gap: 8px; padding: 8px 16px; border-radius: 999px;
    font-size: 12px; color: #9dbccd; white-space: nowrap; max-width: 90%;
    background: rgba(10,22,34,.8); border: 1px solid rgba(90,140,170,.22);
    backdrop-filter: blur(10px); transition: .35s; }
  .status i { width: 6px; height: 6px; border-radius: 50%; background: #4b8ba3; flex: none;
    box-shadow: 0 0 10px rgba(75,139,163,.9); transition: .3s; }
  .status.warm { color: #ffd2a4; border-color: rgba(255,176,102,.4); }
  .status.warm i { background: #ffb066; box-shadow: 0 0 14px #ffb066; }
  .status.cool { color: #adeeff; border-color: rgba(110,242,255,.4); }
  .status.cool i { background: #6ef2ff; box-shadow: 0 0 14px #6ef2ff; }

  .hint { position: absolute; right: 16px; bottom: 18px; font-size: 10.5px; color: #55788d;
    text-align: right; line-height: 1.7; opacity: 0; transition: .3s; }
  .hint.on { opacity: 1; }
  .hint b { color: #bdf6ff; font-weight: 500; }

  .empty { position: absolute; inset: 0; display: grid; place-items: center;
    font-size: 12.5px; color: #5d7e93; }
`;

/* ---------------- 纹理 ---------------- */
function radialTex(inner, mid) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gr.addColorStop(0, inner);
  gr.addColorStop(0.42, mid || 'rgba(255,255,255,.24)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function ringTex() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gr.addColorStop(0, 'rgba(255,255,255,0)');
  gr.addColorStop(0.56, 'rgba(255,255,255,0)');
  gr.addColorStop(0.74, 'rgba(255,255,255,.75)');
  gr.addColorStop(0.86, 'rgba(255,255,255,.26)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, 256, 256);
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
  gr.addColorStop(0, '#24536d');
  gr.addColorStop(0.34, '#1a4257');
  gr.addColorStop(0.72, '#102b3c');
  gr.addColorStop(1, '#07131d');
  g.fillStyle = gr;
  g.fillRect(0, 0, 8, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const HALO_TEX = radialTex('rgba(255,255,255,.95)', 'rgba(200,235,255,.28)');
const GLOW_TEX = radialTex('rgba(255,255,255,1)', 'rgba(170,235,255,.35)');
const RING_TEX = ringTex();
const WALL_TEX = wallTex();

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
    this.room = { w: 6.4, d: 5.2, h: 2.8 };
    this.assignMode = false;
    this.selected = null;
    this.placed = [];
    this._tmp = new THREE.Vector3();
    this._raf = 0;
    this._visible = true;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x04070d, 0.016);

    this.camera = new THREE.OrthographicCamera(-5, 5, 3, -3, 0.1, 200);

    this.scene.add(new THREE.HemisphereLight(0x4a8fae, 0x081420, 1.62));
    const key = new THREE.DirectionalLight(0x8fd6f0, 1.0);
    key.position.set(5, 9, 7);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0x2f6f8f, 0.5);
    fill.position.set(-6, 4, -4);
    this.scene.add(fill);

    this.shell = new THREE.Group();
    this.scene.add(this.shell);

    this.ray = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();
    this.pointer = new THREE.Vector2();
    // 轨道视角：目标值由拖拽写入，实际值缓动跟随
    this.viewYaw = Math.PI / 4;
    this.viewPitch = 0.3;
    this.targetYaw = this.viewYaw;
    this.targetPitch = this.viewPitch;
    this.surfaces = {};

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

  _fitCamera() {
    const { w, d, h } = this.room;
    const W = Math.max(this.width, 1);
    const H = Math.max(this.height, 1);
    const aspect = W / H;
    const cam = this.camera;

    const X0 = -w / 2, X1 = w / 2, Z0 = -d / 2, Z1 = d / 2;
    const corners = [];
    for (const x of [X0, X1]) for (const y of [0, h]) for (const z of [Z0, Z1]) {
      corners.push(new THREE.Vector3(x, y, z));
    }

    // 观察方向固定（45° 斜角 + 23° 俯角），与房间尺寸无关；
    // 视锥和画面位置全部按包围盒反算，因此任何尺寸的房间都会正居中、不留偏侧的空白
    const cp = Math.cos(this.viewPitch);
    const dir = new THREE.Vector3(
      Math.sin(this.viewYaw) * cp,
      Math.sin(this.viewPitch),
      Math.cos(this.viewYaw) * cp
    );
    const center = new THREE.Vector3(0, h * 0.45, 0);

    cam.position.copy(center).addScaledVector(dir, 26);
    cam.lookAt(center);
    cam.updateMatrixWorld();

    const inv = new THREE.Matrix4().copy(cam.matrixWorld).invert();
    const v = new THREE.Vector3();
    let cx0 = Infinity, cx1 = -Infinity, cy0 = Infinity, cy1 = -Infinity;
    corners.forEach((c) => {
      v.copy(c).applyMatrix4(inv);
      if (v.x < cx0) cx0 = v.x;
      if (v.x > cx1) cx1 = v.x;
      if (v.y < cy0) cy0 = v.y;
      if (v.y > cy1) cy1 = v.y;
    });

    const spanCx = Math.max(cx1 - cx0, 1e-3);
    const spanCy = Math.max(cy1 - cy0, 1e-3);

    // 顶部给 HUD、底部给状态条留出空间
    const padTop = Math.min(110, H * 0.24);
    const padBottom = Math.min(78, H * 0.18);
    const pv = Math.max((H - padTop - padBottom) / H, 0.3);

    const viewH = Math.max(spanCy / pv, spanCx / 0.88 / aspect);
    const viewW = viewH * aspect;

    cam.left = -viewW / 2;
    cam.right = viewW / 2;
    cam.top = viewH / 2;
    cam.bottom = -viewH / 2;

    // 把包围盒中心推到可用区域的中心
    const e = cam.matrixWorld.elements;
    const right = new THREE.Vector3(e[0], e[1], e[2]);
    const upv = new THREE.Vector3(e[4], e[5], e[6]);
    const targetY = 1 - (padTop + (H - padBottom)) / H;
    cam.position
      .addScaledVector(right, (cx0 + cx1) / 2)
      .addScaledVector(upv, (cy0 + cy1) / 2 - (targetY * viewH) / 2);

    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }

  /* ---- 房间外壳 ---- */
  setRoom(room) {
    const changed =
      !this.room ||
      room.w !== this.room.w ||
      room.d !== this.room.d ||
      room.h !== this.room.h;
    this.room = { w: room.w, d: room.d, h: room.h };
    if (changed || !this.shell.children.length) {
      this._buildShell();
      this._fitCamera();
    }
  }

  _buildShell() {
    while (this.shell.children.length) {
      const child = this.shell.children.pop();
      child.geometry?.dispose?.();
      if (child.material) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        mats.forEach((m) => m.dispose?.());
      }
    }

    const { w, d, h } = this.room;
    const X0 = -w / 2;
    const X1 = w / 2;
    const Z0 = -d / 2;
    const Z1 = d / 2;

    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      new THREE.MeshStandardMaterial({ color: 0x101d29, roughness: 0.8, metalness: 0.28 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.userData.surface = 'floor';
    this.shell.add(floor);

    // 地面网格按房间实际长宽生成（GridHelper 只能是正方形，会溢出房间边界）
    const pts = [];
    for (let x = -w / 2; x <= w / 2 + 1e-6; x += 0.8) pts.push(x, 0, -d / 2, x, 0, d / 2);
    for (let z = -d / 2; z <= d / 2 + 1e-6; z += 0.8) pts.push(-w / 2, 0, z, w / 2, 0, z);
    const gridGeo = new THREE.BufferGeometry();
    gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    const grid = new THREE.LineSegments(
      gridGeo,
      new THREE.LineBasicMaterial({ color: 0x27607d, transparent: true, opacity: 0.42 })
    );
    grid.position.y = 0.004;
    this.shell.add(grid);

    const wallMat = new THREE.MeshBasicMaterial({ map: WALL_TEX, side: THREE.DoubleSide });
    const back = new THREE.Mesh(new THREE.PlaneGeometry(w, h), wallMat);
    back.position.set(0, h / 2, Z0);
    back.userData.surface = 'wall';
    this.shell.add(back);

    const left = new THREE.Mesh(new THREE.PlaneGeometry(d, h), wallMat);
    left.rotation.y = Math.PI / 2;
    left.position.set(X0, h / 2, 0);
    left.userData.surface = 'left';
    this.shell.add(left);

    const ceil = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      new THREE.MeshBasicMaterial({
        color: 0x0d1f2e,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.1,
      })
    );
    ceil.rotation.x = Math.PI / 2;
    ceil.position.y = h;
    ceil.userData.surface = 'ceiling';
    this.shell.add(ceil);


    const glass = new THREE.Mesh(
      new THREE.PlaneGeometry(d, h),
      new THREE.MeshBasicMaterial({
        color: 0x2a6d8c,
        transparent: true,
        opacity: 0.05,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    glass.rotation.y = -Math.PI / 2;
    glass.position.set(X1, h / 2, 0);
    this.shell.add(glass);

    const front = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({
        color: 0x2a6d8c,
        transparent: true,
        opacity: 0.035,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    );
    front.position.set(0, h / 2, Z1);
    this.shell.add(front);

    this.surfaces = { floor, wall: back, left, ceiling: ceil };

    const line = (pts, color, opacity) => {
      const geo = new THREE.BufferGeometry().setFromPoints(
        pts.map((p) => new THREE.Vector3(p[0], p[1], p[2]))
      );
      this.shell.add(
        new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity }))
      );
    };

    line([[X0, 0, Z0], [X1, 0, Z0]], 0x5fd8f5, 0.45);
    line([[X0, 0, Z1], [X1, 0, Z1]], 0x5fd8f5, 0.2);
    line([[X0, 0, Z0], [X0, 0, Z1]], 0x5fd8f5, 0.2);
    line([[X1, 0, Z0], [X1, 0, Z1]], 0x5fd8f5, 0.2);
    line([[X0, 0, Z0], [X0, h, Z0]], 0x2fd3f5, 0.22);
    line([[X1, 0, Z0], [X1, h, Z0]], 0x2fd3f5, 0.12);
    line([[X0, 0, Z1], [X0, h, Z1]], 0x2fd3f5, 0.1);
    line([[X0, h, Z0], [X1, h, Z0]], 0x3aa8c9, 0.22);
    line([[X0, h, Z0], [X0, h, Z1]], 0x3aa8c9, 0.18);
    line([[X1, h, Z0], [X1, h, Z1]], 0x3aa8c9, 0.12);
    line([[X0, h, Z1], [X1, h, Z1]], 0x3aa8c9, 0.07);
  }

  /* ---- 设备 ---- */
  setDevices(list) {
    // 已存在且域相同的复用，避免每帧重建
    const keep = new Map(this.devices.map((d) => [d.entity_id, d]));
    const next = [];

    list.forEach((item) => {
      const prev = keep.get(item.entity_id);
      let dev = prev;
      if (!dev || dev.domain !== item.domain) {
        if (dev) this._removeDevice(dev);
        dev = this._createDevice(item);
      }
      dev.data = item;
      dev.targetPos.set(item.x, item.y, item.z);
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

  _createDevice(item) {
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
      group,
      label,
      targetPos: new THREE.Vector3(item.x, item.y, item.z),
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
    const h = this.room.h;
    const g = dev.group;
    const isCeilingLight = dev.domain === 'light' && dev.surface === 'ceiling';

    if (isCeilingLight) {
      // 吸顶底盘：贴顶面吊装，底沿与灯面齐平
      const plate = new THREE.Mesh(
        new THREE.CylinderGeometry(0.3, 0.31, 0.055, 40),
        new THREE.MeshStandardMaterial({ color: 0x14313f, metalness: 0.45, roughness: 0.55 })
      );
      plate.position.y = 0.052;
      g.add(plate);

      // 灯面朝下，从上方俯视时不会被盘体挡住
      const face = new THREE.Mesh(
        new THREE.CircleGeometry(0.275, 40),
        new THREE.MeshBasicMaterial({
          color: 0x16323f,
          side: THREE.DoubleSide,
        })
      );
      face.rotation.x = -Math.PI / 2;
      face.position.y = 0.081;
      g.add(face);
      dev.face = face;

      const cone = makeCone(1.15, h, 0xffb066, 0.58);
      cone.position.y = -h / 2;
      g.add(cone);
      dev.cone = cone;

      const outer = makeCone(1.85, h, 0xffb066, 0.22);
      outer.position.y = -h / 2;
      g.add(outer);
      dev.outer = outer;

      const pool = this._makePool(1.35);
      pool.position.y = -dev.targetPos.y + 0.018;
      g.add(pool);
      dev.pool = pool;

      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: HALO_TEX,
          color: 0xffb066,
          transparent: true,
          opacity: 0.5,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      halo.scale.setScalar(1.9);
      g.add(halo);
      dev.halo = halo;

      const light = new THREE.PointLight(0xffb066, 0, 9, 2);
      light.position.y = -0.3;
      g.add(light);
      dev.light = light;

    } else if (dev.domain === 'light') {
      // 立式灯：细杆 + 罩体，落点在地面
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.022, 0.022, 1.36, 12),
        new THREE.MeshStandardMaterial({ color: 0x1d3d4d, metalness: 0.7, roughness: 0.35 })
      );
      pole.position.y = 0.68;
      g.add(pole);

      const shade = new THREE.Mesh(
        new THREE.CylinderGeometry(0.19, 0.24, 0.32, 20, 1, true),
        new THREE.MeshBasicMaterial({
          color: 0x16323f,
          transparent: true,
          opacity: 0.8,
          side: THREE.DoubleSide,
        })
      );
      shade.position.y = 1.55;
      g.add(shade);
      dev.face = shade;

      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: HALO_TEX,
          color: 0xffb066,
          transparent: true,
          opacity: 0.4,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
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

      // 出风口的风：几缕冷色光点向外下方飘散，仅在运行时可见
      const windCone = makeCone(0.52, 1.7, 0x9fdcff, 0.7);
      windCone.rotation.x = -Math.PI / 2 + 0.25;
      windCone.position.set(0, -0.33, 0.94);
      g.add(windCone);
      dev.windCone = windCone;

      // 三条飘动的气流线，比纯光点更像风
      dev.windLines = [];
      for (let k = 0; k < 3; k += 1) {
        const pts = [];
        for (let i = 0; i < 9; i += 1) pts.push(new THREE.Vector3(0, 0, 0));
        const line = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({
            color: 0xcdefff,
            transparent: true,
            opacity: 0,
            depthWrite: false,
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
            map: GLOW_TEX,
            color: 0xd9f6ff,
            transparent: true,
            opacity: 0,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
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
        color: 0x3f8bab,
        roughness: 0.62,
        metalness: 0.05,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.46,
      });
      // 四片布错落，透明度交替，暗场里也能看出褶皱走向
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

  // 帘布从落点向下垂，高度按房间净高收敛，避免穿出天花板
  _layoutCover(dev) {
    if (!dev.panels) return;
    const h = this.room.h;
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
        map: GLOW_TEX,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        color: 0xffb066,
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

  /* ---- 冲击波 ---- */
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
          map: RING_TEX,
          color,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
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
    let drag = null;
    let moved = false;
    let swallowClick = false;

    el.addEventListener('pointermove', (ev) => {
      const rect = el.getBoundingClientRect();
      this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;

      if (drag) {
        const dx = ev.clientX - drag.x;
        const dy = ev.clientY - drag.y;
        if (!moved && Math.hypot(dx, dy) < 5) return;
        moved = true;
        swallowClick = true;
        el.style.cursor = 'grabbing';
        this.targetYaw = drag.yaw + dx * 0.009;
        this.targetPitch = THREE.MathUtils.clamp(drag.pitch + dy * 0.007, 0.08, 0.95);
        return;
      }

      if (this.assignMode && this.selected) {
        const p = this._projectToSurface(this.selected.surface);
        if (p) {
          this.selected.targetPos.copy(p);
          this.selected.group.position.copy(p);
          this.selected.hit.position.copy(p);
          if (this._ghost) {
            this._ghost.visible = true;
            this._ghost.position.set(p.x, 0.03, p.z);
          }
          if (this._dropLine) {
            this._dropLine.visible = true;
            this._dropLine.geometry.setFromPoints([
              p.clone(),
              new THREE.Vector3(p.x, 0, p.z),
            ]);
            this._dropLine.geometry.attributes.position.needsUpdate = true;
          }
          this.hooks.onDrag?.(this.selected, p);
        }
      }
    });

    el.addEventListener('pointerdown', (ev) => {
      if (this.assignMode || ev.button !== 0) return;
      drag = { x: ev.clientX, y: ev.clientY, yaw: this.targetYaw, pitch: this.targetPitch };
      moved = false;
      el.setPointerCapture?.(ev.pointerId);
    });

    el.addEventListener('pointerup', (ev) => {
      if (!drag) return;
      drag = null;
      el.style.cursor = '';
      el.releasePointerCapture?.(ev.pointerId);
      // click 紧跟 pointerup 触发，延后一帧再放开，避免把拖拽当成点击
      setTimeout(() => {
        swallowClick = false;
      }, 0);
    });

    el.addEventListener('pointercancel', () => {
      drag = null;
      el.style.cursor = '';
    });

    el.addEventListener('click', (ev) => {
      if (swallowClick) return;
      const dev = this._pick(ev);
      if (this.assignMode) {
        if (dev) {
          this.select(dev);
        } else if (this.selected) {
          this.hooks.onPlace?.(this.selected, this.selected.targetPos);
        }
        return;
      }
      if (dev) this.hooks.onPick?.(dev);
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

  _projectToSurface(surface) {
    this.ray.setFromCamera(this.pointer, this.camera);
    const target = this.surfaces[surface] || this.surfaces.wall;
    const hit = this.ray.intersectObject(target, false)[0];
    if (!hit) return null;

    const { w, d, h } = this.room;
    const p = hit.point.clone();
    p.x = THREE.MathUtils.clamp(p.x, -w / 2 + 0.25, w / 2 - 0.25);
    p.z = THREE.MathUtils.clamp(p.z, -d / 2 + 0.12, d / 2 - 0.25);
    p.y = THREE.MathUtils.clamp(p.y, 0.1, h - 0.04);

    if (surface === 'ceiling') p.y = h - 0.06;
    if (surface === 'wall') p.z = -d / 2 + 0.08;
    if (surface === 'left') p.x = -w / 2 + 0.09;
    if (surface === 'floor') p.y = 0;
    return p;
  }

  setAssignMode(on) {
    this.assignMode = on;
    if (on) {
      if (!this._ghost) {
        this._ghost = new THREE.Mesh(
          new THREE.RingGeometry(0.16, 0.2, 30),
          new THREE.MeshBasicMaterial({
            color: 0x6ef2ff,
            transparent: true,
            opacity: 0.85,
            depthWrite: false,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
          })
        );
        this._ghost.rotation.x = -Math.PI / 2;
        this._ghost.visible = false;
        this.scene.add(this._ghost);
      }
      if (!this._dropLine) {
        this._dropLine = new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
          new THREE.LineBasicMaterial({ color: 0x6ef2ff, transparent: true, opacity: 0.4 })
        );
        this._dropLine.visible = false;
        this.scene.add(this._dropLine);
      }
    } else {
      if (this._ghost) this._ghost.visible = false;
      if (this._dropLine) this._dropLine.visible = false;
      this.selected = null;
      this.devices.forEach((d) => d.label.classList.remove('sel'));
    }
  }

  select(dev) {
    this.selected = dev;
    this.devices.forEach((d) => d.label.classList.toggle('sel', d === dev));
    this.hooks.onSelect?.(dev);
  }

  /* ---- 标签 ---- */
  _updateLabels() {
    const placed = [];
    const showAll = this.assignMode;
    this.devices.forEach((dev) => {
      this._tmp
        .set(
          dev.targetPos.x,
          dev.targetPos.y + (dev.surface === 'ceiling' ? -0.4 : 0.34),
          dev.targetPos.z
        )
        .project(this.camera);

      const x = (this._tmp.x * 0.5 + 0.5) * this.width;
      let y = (-this._tmp.y * 0.5 + 0.5) * this.height;

      const primary = dev.domain === 'light' || dev.domain === 'climate' || dev.domain === 'cover';
      if (!showAll && !primary) {
        dev.label.style.opacity = '0';
        return;
      }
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

      // 视角缓动：拖拽写入目标值，实际角度追上去，避免生硬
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
          dev.pool.material.opacity = dev.level * 1.0;
          dev.pool.scale.setScalar(0.84 + dev.level * 0.28);
          dev.pool.material.color.copy(COOL).lerp(WARM, dev.level);
        }
        if (dev.halo) {
          dev.halo.material.opacity = 0.2 + dev.level * 0.5;
          dev.halo.material.color.copy(dev.domain === 'climate' ? COOL : WARM);
        }
        if (dev.light) dev.light.intensity = dev.level * 14;
        if (dev.body) dev.body.material.opacity = 1;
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
        s.m.material.opacity = s.base * Math.max(0, Math.min(1, (k - 0.05) * 9)) * (1 - k) * (1 - k);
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
    this._buildShell();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

/* ---------------- 视图（卡片与面板共用） ---------------- */
class RoomView {
  constructor(root, config) {
    this.config = config || {};
    this.roomId = this.config.room || 'living';
    this.hass = null;
    this.assign = false;

    root.innerHTML = `
      <div class="wrap">
        <div class="scene"></div>
        <div class="labels"></div>
        <div class="hud">
          <div class="title">HDL LINK <span class="room">空间视图</span></div>
          <div class="meta">—</div>
          <div class="chips"></div>
        </div>
        <div class="tools">
          <div class="btn assign">编辑位置</div>
        </div>
        <div class="status"><i></i><span>正在读取空间…</span></div>
        <div class="hint">点击设备选中 · 移动鼠标定位 · <b>单击落位</b></div>
        <div class="empty" style="display:none">该房间还没有可放置的设备</div>
      </div>`;

    this.el = {
      wrap: root.querySelector('.wrap'),
      scene: root.querySelector('.scene'),
      labels: root.querySelector('.labels'),
      room: root.querySelector('.room'),
      meta: root.querySelector('.meta'),
      chips: root.querySelector('.chips'),
      assign: root.querySelector('.assign'),
      status: root.querySelector('.status'),
      statusText: root.querySelector('.status span'),
      hint: root.querySelector('.hint'),
      empty: root.querySelector('.empty'),
    };

    this.scene = new RoomScene(this.el.scene, this.el.labels, {
      onPick: (dev) => this._control(dev),
      onSelect: (dev) => this._status(`${dev.name} · 移动鼠标定位`, 'cool'),
      onDrag: (dev, p) => this._status(`${dev.name} · ${this._where(dev.surface, p)}`, 'cool'),
      onPlace: (dev, p) => this._save(dev, p),
    });

    this.el.assign.addEventListener('click', () => this._toggleAssign());

    this.observer = new IntersectionObserver(
      (entries) => this.scene.setVisible(entries[0].isIntersecting),
      { threshold: 0.05 }
    );
    this.observer.observe(root);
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
      const res = await this.hass.callWS({ type: WS_GET, room_id: this.roomId });
      this._apply(res);
    } catch (err) {
      this._status('读取空间失败：' + (err?.message || err), '');
    }
  }

  _apply(res) {
    this.room = res.room;
    this._all = res.devices || [];
    this.scene.setRoom(res.room);
    this._render();
  }

  // 一个客厅可能挂着上百个通道按键，全塞进房间会糊成一片：
  // 按「先灯空调窗帘、后通道按键」的优先级取前若干个进房间，
  // 其余折叠成一个计数，点一下才展开，保证默认视角永远清爽。
  _render() {
    const all = this._all || [];
    const rank = (d) => DEVICE_PRIORITY[d.domain] ?? 9;
    const sorted = [...all].sort(
      (a, b) => rank(a) - rank(b) || String(a.name).localeCompare(String(b.name), 'zh')
    );
    const shown = this._showAll ? sorted : sorted.slice(0, ROOM_CAP);
    const hidden = sorted.length - shown.length;

    this.scene.setDevices(shown);
    this.scene.setStates((eid) => this.hass?.states?.[eid]);

    this.el.room.textContent = `· ${this.room.name}`;
    this.el.meta.textContent =
      `${this.room.w} × ${this.room.d} × ${this.room.h} m · ${shown.length}/${all.length} 个设备`;

    this.el.chips.innerHTML = '';
    shown.slice(0, 8).forEach((d) => {
      const chip = document.createElement('div');
      chip.className = 'chip' + (d.domain === 'climate' ? ' cool' : '');
      chip.textContent = d.name;
      chip.dataset.entity = d.entity_id;
      chip.addEventListener('click', () => this._controlByEntity(d.entity_id));
      this.el.chips.appendChild(chip);
    });
    if (hidden > 0 || this._showAll) {
      const more = document.createElement('div');
      more.className = 'chip more';
      more.textContent = this._showAll ? '收起' : `还有 ${hidden} 个`;
      more.addEventListener('click', () => {
        this._showAll = !this._showAll;
        this._render();
      });
      this.el.chips.appendChild(more);
    }

    this.el.empty.style.display = all.length ? 'none' : 'grid';
    this._status(all.length ? '拖动旋转 · 点击控制' : '没有可放置的设备', '');
  }

  _controlByEntity(entityId) {
    const dev = this.scene.devices.find((d) => d.entity_id === entityId);
    if (dev) this._control(dev);
  }

  async _control(dev) {
    if (!this.hass) return;
    const state = this.hass.states[dev.entity_id];
    const name = state?.attributes?.friendly_name || dev.name;

    // 不等服务返回，先给一帧视觉反馈，避免点了没反应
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

  _toggleAssign() {
    this.assign = !this.assign;
    this.el.assign.classList.toggle('active', this.assign);
    this.el.hint.classList.toggle('on', this.assign);
    this.scene.setAssignMode(this.assign);
    this._status(
      this.assign ? '编辑位置 · 点设备后移动鼠标，单击落位' : '位置已保存',
      this.assign ? 'cool' : ''
    );
  }

  async _save(dev, p) {
    this.scene._spawnShock(p, 0x6ef2ff, 1.4);
    const payload = {
      type: WS_SET,
      room_id: this.roomId,
      devices: [
        {
          entity_id: dev.entity_id,
          surface: dev.surface,
          x: p.x,
          y: p.y,
          z: p.z,
        },
      ],
    };
    try {
      await this.hass.callWS(payload);
      this._status(`已落位 · ${dev.name} → ${this._where(dev.surface, p)}`, 'cool');
    } catch (err) {
      this._status('保存失败：' + (err?.message || err), '');
    }
  }

  _where(surface, p) {
    const f = (n) => Number(n).toFixed(1);
    if (surface === 'ceiling') return `天花板 (${f(p.x)}, ${f(p.z)})`;
    if (surface === 'wall') return `后墙 高 ${f(p.y)}m 左 ${f(p.x + this.room.w / 2)}m`;
    if (surface === 'left') return `左墙 高 ${f(p.y)}m 深 ${f(p.z + this.room.d / 2)}m`;
    return `地面 (${f(p.x)}, ${f(p.z)})`;
  }

  _status(text, mode) {
    this.el.status.className = 'status' + (mode ? ` ${mode}` : '');
    this.el.statusText.textContent = text;
    clearTimeout(this._statusTimer);
    this._statusTimer = setTimeout(() => {
      this.el.status.className = 'status';
      this.el.statusText.textContent = '拖动旋转 · 点击控制';
    }, 4200);
  }

  dispose() {
    clearTimeout(this._statusTimer);
    this.observer?.disconnect();
    this.scene.dispose();
  }
}

/* ---------------- Lovelace 卡片 ---------------- */
class HdlLinkRoomCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `<style>${CSS}</style><div class="host"></div>`;
    this._host = this.shadowRoot.querySelector('.host');
  }

  static getStubConfig() {
    return { room: 'living' };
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
    this._host.style.height = `${this._config.height || 460}px`;
    this._host.style.display = 'block';
    this._view = new RoomView(this._host, this._config);
    this._view.setHass(this._hass);
  }

  getCardSize() {
    return 8;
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
    if (!this._view) {
      this._view = new RoomView(this._host, { room: 'living' });
    }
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
  description: '按真实尺寸把设备摆进 3D 房间，点哪控哪',
  preview: false,
});

console.info('%c HDL LINK 空间视图已加载 ', 'color:#6ef2ff;background:#04121a');