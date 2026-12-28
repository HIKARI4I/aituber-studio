// 配信用スタジオ（3D の背景セット）
// throne 以外はすべてコードで生成しているので、追加の素材ファイルは不要。
// プリセット: neon（ネオンの夜スタジオ） / pastel（パステルの部屋） / gradient（シンプルなグラデーション）
//            throne（魔王の玉座。web/stages/throne.jpg の絵を背景にして、炎・火の粉・照り返しで動かす）
// キャラは原点に立ち +Z 方向（カメラ側）を向いている前提。頭の高さ 1.4m を基準に作り、モデルの大きさに合わせて拡大縮小する。
import * as THREE from 'three';

const FONT = '"BIZ UDPGothic","Yu Gothic UI","Yu Gothic","Meiryo","Hiragino Sans","Noto Sans CJK JP","Noto Sans JP",sans-serif';
const ROUND_FONT = '"M PLUS Rounded 1c","Kosugi Maru","HG丸ｺﾞｼｯｸM-PRO","Yu Gothic UI","Meiryo","Hiragino Maru Gothic ProN","Noto Sans CJK JP",sans-serif';

export const PRESETS = {
  neon: { accent: '#ff3ea5', accent2: '#29e0ff', bg: '#070915', key: Math.PI * 0.8, ambient: 0.1 },
  pastel: { accent: '#ff7eb6', accent2: '#7cc8ff', bg: '#ffeef5', key: Math.PI * 0.8, ambient: 0.2 },
  gradient: { accent: '#7b5cff', accent2: '#ff6fa8', bg: '#120d26', key: Math.PI, ambient: 0.3 },
  // 画像の背景。image を config の stage.image で差し替えられる（web/stages/ に置いた画像）
  throne: { accent: '#ff4a1c', accent2: '#e0b050', bg: '#140405', key: Math.PI * 0.85, keyColor: '#fff2e8', ambient: 0.12, image: '/static/stages/throne.jpg', plate: true,
    // 座る位置（絵のピクセル座標）: at = 座面のまん中、ppm = 1m が何ピクセルか（モデルの大きさ 1.0 のとき）、arms = ひじ掛けの手を置く所（画面の左・右）
    seat: { img: [1672, 941], at: [838, 603], ppm: 380, arms: [[706, 549], [969, 546]] } },
};

export const hasStage = (name) => Object.prototype.hasOwnProperty.call(PRESETS, name);

// ------------------------------------------------------------------ 共通ヘルパー
let rng = Math.random;
export function setStageRandom(fn) {
  rng = fn || Math.random;
}
const rand = (a, b) => a + rng() * (b - a);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const texCache = {};

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  draw(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.userData = { canvas: c, ctx: g };
  return t;
}

function glowTex() {
  return (texCache.glow ||= canvasTex(128, 128, (g, w) => {
    const grd = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.25, 'rgba(255,255,255,0.55)');
    grd.addColorStop(0.6, 'rgba(255,255,255,0.12)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, w, w);
  }));
}

function bokehTex() {
  // ふちが少し明るい、カメラのボケっぽい丸
  return (texCache.bokeh ||= canvasTex(128, 128, (g, w) => {
    const grd = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    grd.addColorStop(0, 'rgba(255,255,255,0.55)');
    grd.addColorStop(0.72, 'rgba(255,255,255,0.7)');
    grd.addColorStop(0.86, 'rgba(255,255,255,0.35)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, w, w);
  }));
}

function starTex() {
  return (texCache.star ||= canvasTex(128, 128, (g, w) => {
    const c = w / 2;
    const grd = g.createRadialGradient(c, c, 0, c, c, c);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.2, 'rgba(255,255,255,0.5)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const r = i % 2 === 0 ? c : c * 0.16;
      const a = (i / 8) * Math.PI * 2 - Math.PI / 2;
      g.lineTo(c + Math.cos(a) * r, c + Math.sin(a) * r);
    }
    g.closePath();
    g.fill();
  }));
}

function ringGlowTex() {
  return (texCache.ring ||= canvasTex(512, 512, (g, w) => {
    const c = w / 2;
    const grd = g.createRadialGradient(c, c, c * 0.55, c, c, c);
    grd.addColorStop(0, 'rgba(255,255,255,0)');
    grd.addColorStop(0.42, 'rgba(255,255,255,0.9)');
    grd.addColorStop(0.5, 'rgba(255,255,255,1)');
    grd.addColorStop(0.58, 'rgba(255,255,255,0.45)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, w, w);
  }));
}

function emberTex() {
  // 芯が明るく、まわりがぼんやり光る火の粉
  return (texCache.ember ||= canvasTex(64, 64, (g, w) => {
    const c = w / 2;
    const grd = g.createRadialGradient(c, c, 0, c, c, c);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.12, 'rgba(255,255,255,0.95)');
    grd.addColorStop(0.3, 'rgba(255,255,255,0.3)');
    grd.addColorStop(0.6, 'rgba(255,255,255,0.07)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, w, w);
  }));
}

function vGlowTex() {
  // 縦長のライトの後光（横方向にぼける）
  return (texCache.vglow ||= canvasTex(64, 256, (g, w, h) => {
    const grd = g.createLinearGradient(0, 0, w, 0);
    grd.addColorStop(0, 'rgba(255,255,255,0)');
    grd.addColorStop(0.5, 'rgba(255,255,255,1)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, w, h);
    const fade = g.createLinearGradient(0, 0, 0, h);
    fade.addColorStop(0, 'rgba(0,0,0,1)');
    fade.addColorStop(0.12, 'rgba(0,0,0,0)');
    fade.addColorStop(0.88, 'rgba(0,0,0,0)');
    fade.addColorStop(1, 'rgba(0,0,0,1)');
    g.globalCompositeOperation = 'destination-out';
    g.fillStyle = fade;
    g.fillRect(0, 0, w, h);
  }));
}

function additive(map, color, opacity = 1) {
  return new THREE.MeshBasicMaterial({
    map,
    color: new THREE.Color(color),
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function glowPlane(w, h, color, opacity = 1, map = glowTex()) {
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), additive(map, color, opacity));
}

function box(w, h, d, mat) {
  return new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
}

function roundRect(g, x, y, w, h, r) {
  if (g.roundRect) return g.roundRect(x, y, w, h, r);
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/** 文字を指定幅に収まるようにフォントサイズを調整して描く */
function fitText(g, text, maxW, size, weight, font) {
  let s = size;
  g.font = `${weight} ${s}px ${font}`;
  while (g.measureText(text).width > maxW && s > 12) {
    s -= 2;
    g.font = `${weight} ${s}px ${font}`;
  }
  return s;
}

function neonTextTex(text, color, w = 1024, h = 256) {
  return canvasTex(w, h, (g) => {
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    fitText(g, text, w * 0.86, h * 0.5, 800, FONT);
    g.shadowColor = color;
    for (const blur of [h * 0.18, h * 0.09, h * 0.04]) {
      g.shadowBlur = blur;
      g.fillStyle = color;
      g.fillText(text, w / 2, h / 2);
    }
    g.shadowBlur = 0;
    g.globalAlpha = 0.85;
    g.fillStyle = '#ffffff';
    g.fillText(text, w / 2, h / 2);
  });
}

/** 浮遊するパーティクル（ボケ・キラキラ） */
function particles(ctx, { count, box: b, colors, size, opacity, speed, map, sway = 0.05 }) {
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const phase = new Float32Array(count);
  const vel = new Float32Array(count);
  const palette = colors.map((c) => new THREE.Color(c));
  for (let i = 0; i < count; i++) {
    pos[i * 3] = rand(b.x[0], b.x[1]);
    pos[i * 3 + 1] = rand(b.y[0], b.y[1]);
    pos[i * 3 + 2] = rand(b.z[0], b.z[1]);
    const c = palette[i % palette.length];
    col.set([c.r, c.g, c.b], i * 3);
    phase[i] = rand(0, Math.PI * 2);
    vel[i] = rand(0.4, 1.2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.PointsMaterial({
    size,
    map,
    vertexColors: true,
    transparent: true,
    opacity,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  ctx.root.add(pts);
  ctx.on((t, dt, level) => {
    const p = geo.attributes.position.array;
    for (let i = 0; i < count; i++) {
      p[i * 3 + 1] += speed * vel[i] * dt;
      p[i * 3] += Math.sin(t * 0.6 + phase[i]) * sway * dt;
      if (p[i * 3 + 1] > b.y[1]) {
        p[i * 3 + 1] = b.y[0];
        p[i * 3] = rand(b.x[0], b.x[1]);
      }
    }
    geo.attributes.position.needsUpdate = true;
    mat.opacity = opacity * (0.85 + 0.15 * Math.sin(t * 1.3)) + level * opacity * 0.4;
  });
  return pts;
}

// ------------------------------------------------------------------ ネオン
function buildNeon(ctx) {
  const { root, accent, accent2, opts } = ctx;
  ctx.scene.fog = new THREE.Fog(ctx.bg, 3.5, 11);

  // 壁と床
  const wallMat = new THREE.MeshStandardMaterial({ color: '#141836', roughness: 0.9, metalness: 0.05 });
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(16, 9), wallMat);
  wall.position.set(0, 3, -2.3);
  root.add(wall);
  const slatMat = new THREE.MeshStandardMaterial({ color: '#1b2046', roughness: 0.75, metalness: 0.1 });
  for (let x = -6; x <= 6; x += 0.5) {
    const s = box(0.44, 7, 0.05, slatMat);
    s.position.set(x, 3, -2.26);
    root.add(s);
  }
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 12),
    new THREE.MeshStandardMaterial({ color: '#0b0d1c', roughness: 0.35, metalness: 0.5 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.z = 1;
  root.add(floor);

  // 床のグリッド（奥ほどフォグで消える）
  const gridTex = canvasTex(256, 256, (g, w) => {
    g.strokeStyle = 'rgba(255,255,255,0.55)';
    g.lineWidth = 3;
    g.strokeRect(0, 0, w, w);
  });
  gridTex.wrapS = gridTex.wrapT = THREE.RepeatWrapping;
  gridTex.repeat.set(16 / 0.5, 12 / 0.5);
  const grid = new THREE.Mesh(new THREE.PlaneGeometry(16, 12), additive(gridTex, accent2, 0.16));
  grid.rotation.x = -Math.PI / 2;
  grid.position.set(0, 0.002, 1);
  root.add(grid);

  // 縦の LED ストリップ（声とウェーブで明滅）
  const strips = [];
  [-2.75, -1.75, -1.25, 1.25, 1.75, 2.75].forEach((x, i) => {
    const color = i % 2 === 0 ? accent : accent2;
    const h = [2.6, 3.4, 2.0, 2.0, 3.4, 2.6][i];
    const tube = box(0.025, h, 0.025, new THREE.MeshBasicMaterial({ color }));
    tube.position.set(x, 0.2 + h / 2, -2.2);
    const halo = glowPlane(0.45, h * 1.12, color, 0.55, vGlowTex());
    halo.position.set(x, 0.2 + h / 2, -2.18);
    const pool = glowPlane(0.9, 0.5, color, 0.25);
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(x, 0.004, -2.0);
    root.add(tube, halo, pool);
    strips.push({ tube, halo, pool, color: new THREE.Color(color), phase: i * 0.9 });
  });

  // キャラの後ろのネオンリング
  const ringY = 1.43;
  const ringZ = -1.35;
  const R = 0.5;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(R, 0.011, 12, 160), new THREE.MeshBasicMaterial({ color: accent }));
  ring.position.set(0, ringY, ringZ);
  const ringHalo = glowPlane(R * 3.05, R * 3.05, accent, 0.6, ringGlowTex());
  ringHalo.position.set(0, ringY, ringZ - 0.01);
  const innerGlow = glowPlane(R * 2.5, R * 2.5, accent, 0.12);
  innerGlow.position.set(0, ringY, ringZ - 0.02);
  root.add(ring, ringHalo, innerGlow);
  const arcs = new THREE.Group();
  arcs.position.set(0, ringY, ringZ + 0.02);
  for (let i = 0; i < 3; i++) {
    const arc = new THREE.Mesh(
      new THREE.TorusGeometry(R + 0.075, 0.006, 8, 80, Math.PI * 0.32),
      new THREE.MeshBasicMaterial({ color: accent2, transparent: true, opacity: 0.9 }),
    );
    arc.rotation.z = (i / 3) * Math.PI * 2;
    arcs.add(arc);
  }
  root.add(arcs);
  // リングの床への映り込み
  const reflect = glowPlane(1.7, 0.9, accent, 0.22);
  reflect.rotation.x = -Math.PI / 2;
  reflect.position.set(0, 0.003, -1.0);
  root.add(reflect);

  // ON AIR サイン
  const onair = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.115), additive(neonTextTex('ON AIR', '#ff2d55', 512, 128), '#ffffff', 1));
  onair.position.set(0.98, 1.98, -2.0);
  const onairBack = box(0.5, 0.15, 0.02, new THREE.MeshBasicMaterial({ color: '#12060c' }));
  onairBack.position.set(0.98, 1.98, -2.03);
  const onairGlow = glowPlane(0.9, 0.42, '#ff2d55', 0.35);
  onairGlow.position.set(0.98, 1.98, -2.06);
  root.add(onairBack, onair, onairGlow);

  // タイトルを映すモニター
  const SW = 640;
  const SH = 384;
  const screenTex = canvasTex(SW, SH, () => {});
  const eq = new Array(28).fill(0);
  const drawScreen = (t, level) => {
    const g = screenTex.userData.ctx;
    const bg = g.createLinearGradient(0, 0, SW, SH);
    bg.addColorStop(0, '#0a0f2e');
    bg.addColorStop(1, '#1d0d33');
    g.fillStyle = bg;
    g.fillRect(0, 0, SW, SH);
    g.strokeStyle = 'rgba(120,140,255,0.08)';
    g.lineWidth = 1;
    for (let y = 0; y < SH; y += 4) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(SW, y);
      g.stroke();
    }
    // LIVE と時刻
    g.fillStyle = '#ff2d55';
    g.beginPath();
    g.arc(36, 38, 9, 0, Math.PI * 2);
    g.globalAlpha = 0.6 + 0.4 * Math.sin(t * 3);
    g.fill();
    g.globalAlpha = 1;
    g.font = `800 26px ${FONT}`;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillStyle = '#ffffff';
    g.fillText('LIVE', 54, 39);
    g.textAlign = 'right';
    g.fillStyle = 'rgba(255,255,255,0.75)';
    let clock;
    if (ctx.clock) {
      clock = ctx.clock();
    } else {
      const now = new Date();
      clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    }
    g.fillText(clock, SW - 26, 39);
    // タイトル
    g.textAlign = 'center';
    g.shadowColor = `#${accent2.getHexString()}`;
    g.shadowBlur = 18;
    g.fillStyle = '#ffffff';
    fitText(g, opts.title, SW - 70, 60, 800, FONT);
    g.fillText(opts.title, SW / 2, 150);
    g.shadowBlur = 0;
    // イコライザー（声に反応）
    const n = eq.length;
    const bw = (SW - 80) / n;
    for (let i = 0; i < n; i++) {
      const target = clamp(level * (0.45 + 0.55 * Math.abs(Math.sin(t * 9 + i * 1.7))) + 0.06 + 0.04 * Math.sin(t * 2 + i), 0, 1);
      eq[i] += (target - eq[i]) * 0.5;
      const h = eq[i] * 130;
      const grd = g.createLinearGradient(0, SH - 40, 0, SH - 40 - 130);
      grd.addColorStop(0, `#${accent2.getHexString()}`);
      grd.addColorStop(1, `#${accent.getHexString()}`);
      g.fillStyle = grd;
      g.fillRect(40 + i * bw + 2, SH - 40 - h, bw - 5, h);
    }
    screenTex.needsUpdate = true;
  };
  const monitor = new THREE.Group();
  const bezel = box(0.7, 0.44, 0.04, new THREE.MeshStandardMaterial({ color: '#05060d', roughness: 0.4, metalness: 0.6 }));
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.66, 0.396), new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false }));
  screen.position.z = 0.021;
  const edge = glowPlane(1.0, 0.75, accent2, 0.28);
  edge.position.z = -0.03;
  monitor.add(edge, bezel, screen);
  monitor.position.set(0.98, 1.08, -1.75);
  monitor.rotation.y = -0.18;
  root.add(monitor);

  // 左奥のネオンサイン（チャットの吹き出し）
  const deco = new THREE.Mesh(
    new THREE.PlaneGeometry(0.5, 0.5),
    additive(
      canvasTex(256, 256, (g, w) => {
        g.strokeStyle = '#ffffff';
        g.fillStyle = '#ffffff';
        g.lineWidth = 7;
        g.lineJoin = 'round';
        g.shadowColor = '#ffffff';
        g.shadowBlur = 12;
        g.beginPath();
        roundRect(g, w * 0.14, w * 0.2, w * 0.72, w * 0.46, w * 0.12);
        g.stroke();
        g.beginPath();
        g.moveTo(w * 0.3, w * 0.66);
        g.lineTo(w * 0.26, w * 0.82);
        g.lineTo(w * 0.44, w * 0.66);
        g.stroke();
        for (const x of [0.36, 0.5, 0.64]) {
          g.beginPath();
          g.arc(w * x, w * 0.43, w * 0.04, 0, Math.PI * 2);
          g.fill();
        }
      }),
      accent2,
      0.9,
    ),
  );
  deco.position.set(-1.0, 1.62, -2.05);
  const decoGlow = glowPlane(1.0, 1.0, accent2, 0.18);
  decoGlow.position.set(-1.0, 1.62, -2.08);
  root.add(decoGlow, deco);

  // 机（任意）: ニュース番組風のカウンター
  if (opts.desk) {
    const deskTop = ctx.anchor.hips - 0.04;
    const top = box(1.5, 0.035, 0.5, new THREE.MeshStandardMaterial({ color: '#141833', roughness: 0.25, metalness: 0.6 }));
    top.position.set(0, deskTop - 0.0175, 0.42);
    const A = `#${accent.getHexString()}`;
    const B = `#${accent2.getHexString()}`;
    const frontTex = canvasTex(1024, 512, (g, w, h) => {
      const bg = g.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, '#11143a');
      bg.addColorStop(1, '#07081a');
      g.fillStyle = bg;
      g.fillRect(0, 0, w, h);
      g.lineWidth = 6;
      for (const [y, c] of [[h * 0.16, A], [h * 0.84, B]]) {
        g.strokeStyle = c;
        g.shadowColor = c;
        g.shadowBlur = 18;
        g.beginPath();
        g.moveTo(w * 0.04, y);
        g.lineTo(w * 0.96, y);
        g.stroke();
      }
      g.shadowBlur = 24;
      g.shadowColor = B;
      g.fillStyle = '#ffffff';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      fitText(g, opts.title, w * 0.8, h * 0.26, 800, FONT);
      g.fillText(opts.title, w / 2, h / 2);
    });
    const front = new THREE.Mesh(new THREE.PlaneGeometry(1.46, deskTop - 0.05), new THREE.MeshBasicMaterial({ map: frontTex }));
    front.position.set(0, (deskTop - 0.05) / 2 + 0.01, 0.672);
    const body = box(1.44, deskTop - 0.04, 0.46, new THREE.MeshStandardMaterial({ color: '#090b1c', roughness: 0.5, metalness: 0.3 }));
    body.position.set(0, (deskTop - 0.04) / 2, 0.42);
    const edgeGlow = glowPlane(0.14, 1.7, accent, 0.55, vGlowTex());
    edgeGlow.rotation.z = Math.PI / 2;
    edgeGlow.position.set(0, deskTop - 0.02, 0.68);
    root.add(body, top, front, edgeGlow);
  }

  // 色付きのリムライト（キャラの輪郭にネオン色が乗る）
  const rimL = new THREE.PointLight(accent, 2.2, 6, 2);
  rimL.position.set(-1.1, 1.9, -0.9);
  const rimR = new THREE.PointLight(accent2, 2.2, 6, 2);
  rimR.position.set(1.1, 1.7, -0.9);
  const wash = new THREE.PointLight(accent, 1.5, 5, 2);
  wash.position.set(0, 1.4, -1.9);
  root.add(rimL, rimR, wash, new THREE.HemisphereLight('#4a56b0', '#120c22', 0.3));

  if (opts.particles) {
    particles(ctx, { count: 140, box: { x: [-3, 3], y: [0, 3.2], z: [-2.1, -0.5] }, colors: [accent, accent2, '#ffffff'], size: 0.045, opacity: 0.55, speed: 0.06, map: glowTex() });
    particles(ctx, { count: 14, box: { x: [-1.6, 1.6], y: [0.3, 2.6], z: [0.35, 0.8] }, colors: [accent, accent2], size: 0.16, opacity: 0.12, speed: 0.02, map: bokehTex(), sway: 0.02 });
  }

  let screenTimer = 0;
  ctx.on((t, dt, level) => {
    const pulse = 0.5 + 0.5 * Math.sin(t * 1.2);
    ring.material.color.copy(accent).multiplyScalar(0.85 + level * 0.4);
    ringHalo.material.opacity = 0.45 + pulse * 0.1 + level * 0.5;
    innerGlow.material.opacity = 0.08 + level * 0.18;
    reflect.material.opacity = 0.16 + level * 0.25;
    arcs.rotation.z = t * 0.25;
    for (const s of strips) {
      const wave = 0.55 + 0.45 * Math.sin(t * 1.6 + s.phase);
      const k = clamp(wave * 0.7 + level * 0.6, 0.15, 1.3);
      s.tube.material.color.copy(s.color).multiplyScalar(0.6 + k * 0.5);
      s.halo.material.opacity = 0.2 + k * 0.45;
      s.pool.material.opacity = 0.08 + k * 0.2;
    }
    onair.material.opacity = 0.88 + 0.12 * Math.sin(t * 2.2);
    rimL.intensity = 2.0 + level * 1.6;
    rimR.intensity = 2.0 + level * 1.6;
    screenTimer -= dt;
    if (screenTimer <= 0) {
      screenTimer = 1 / 15;
      drawScreen(t, level);
    }
  });
}

// ------------------------------------------------------------------ パステル
function buildPastel(ctx) {
  const { root, accent, accent2, opts } = ctx;
  const A = `#${accent.getHexString()}`;

  // 水玉の壁
  const dots = canvasTex(256, 256, (g, w) => {
    g.fillStyle = '#ffdce8';
    g.fillRect(0, 0, w, w);
    g.fillStyle = '#fff0f5';
    for (const [x, y] of [[64, 64], [192, 192], [192, 64 - 64], [64 - 64, 192]]) {
      g.beginPath();
      g.arc(x, y, 17, 0, Math.PI * 2);
      g.fill();
    }
    g.beginPath();
    g.arc(256, 0, 17, 0, Math.PI * 2);
    g.arc(0, 256, 17, 0, Math.PI * 2);
    g.fill();
  });
  dots.wrapS = dots.wrapT = THREE.RepeatWrapping;
  dots.repeat.set(16 / 0.55, 9 / 0.55);
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(16, 9), new THREE.MeshLambertMaterial({ map: dots }));
  wall.position.set(0, 3, -2.05);
  root.add(wall);
  // 腰壁
  const wains = canvasTex(256, 256, (g, w) => {
    g.fillStyle = '#fbe9f0';
    g.fillRect(0, 0, w, w);
    g.fillStyle = '#efd0de';
    for (let x = 0; x < w; x += 64) g.fillRect(x, 0, 8, w);
  });
  wains.wrapS = wains.wrapT = THREE.RepeatWrapping;
  wains.repeat.set(16 / 0.4, 1);
  const wainscot = new THREE.Mesh(new THREE.PlaneGeometry(16, 0.95), new THREE.MeshLambertMaterial({ map: wains }));
  wainscot.position.set(0, 0.475, -2.03);
  const rail = box(16, 0.045, 0.05, new THREE.MeshLambertMaterial({ color: '#ffffff' }));
  rail.position.set(0, 0.96, -2.02);
  root.add(wainscot, rail);

  // 床（木目）とラグ
  const wood = canvasTex(512, 512, (g, w) => {
    g.fillStyle = '#e6c9a8';
    g.fillRect(0, 0, w, w);
    for (let y = 0; y < w; y += 64) {
      g.fillStyle = y % 128 === 0 ? '#e2c29f' : '#ebd1b4';
      g.fillRect(0, y, w, 62);
      g.fillStyle = '#c9a581';
      g.fillRect(0, y + 62, w, 2);
      g.fillRect(((y * 7) % w) | 0, y, 2, 62);
    }
  });
  wood.wrapS = wood.wrapT = THREE.RepeatWrapping;
  wood.repeat.set(8, 6);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(16, 12), new THREE.MeshLambertMaterial({ map: wood }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.z = 1;
  const rugTex = canvasTex(512, 512, (g, w) => {
    const c = w / 2;
    const cols = ['#e9dcff', '#ffe3ef', '#e9dcff', '#ffffff', '#e9dcff'];
    cols.forEach((col, i) => {
      g.fillStyle = col;
      g.beginPath();
      g.arc(c, c, c * (1 - i * 0.18), 0, Math.PI * 2);
      g.fill();
    });
  });
  const rug = new THREE.Mesh(new THREE.CircleGeometry(1.15, 64), new THREE.MeshLambertMaterial({ map: rugTex }));
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0, 0.003, 0.15);
  root.add(floor, rug);

  // キャラの後ろの丸い背景＋電球（女優ミラー風）
  const discY = 1.4;
  const discZ = -1.6;
  const discTex = canvasTex(512, 512, (g, w) => {
    const c = w / 2;
    const grd = g.createRadialGradient(c, c * 0.9, 0, c, c, c);
    grd.addColorStop(0, '#fffdf8');
    grd.addColorStop(0.7, '#ffeef5');
    grd.addColorStop(1, '#ffd0e2');
    g.fillStyle = grd;
    g.beginPath();
    g.arc(c, c, c, 0, Math.PI * 2);
    g.fill();
  });
  const disc = new THREE.Mesh(new THREE.CircleGeometry(0.62, 96), new THREE.MeshBasicMaterial({ map: discTex }));
  disc.position.set(0, discY, discZ);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.64, 0.022, 16, 128), new THREE.MeshLambertMaterial({ color: '#ffffff' }));
  rim.position.set(0, discY, discZ + 0.005);
  root.add(disc, rim);
  const bulbs = [];
  const nb = 24;
  for (let i = 0; i < nb; i++) {
    const a = (i / nb) * Math.PI * 2;
    const x = Math.cos(a) * 0.72;
    const y = Math.sin(a) * 0.72;
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.022, 16, 12), new THREE.MeshBasicMaterial({ color: '#ffe27a' }));
    bulb.position.set(x, discY + y, discZ + 0.03);
    // 明るい背景では加算合成の光が見えないので、普通の半透明で黄色い光をにじませる
    const glow = new THREE.Mesh(
      new THREE.PlaneGeometry(0.12, 0.12),
      new THREE.MeshBasicMaterial({ map: glowTex(), color: '#ffc94d', transparent: true, opacity: 0.6, depthWrite: false }),
    );
    glow.position.set(x, discY + y, discZ + 0.025);
    root.add(bulb, glow);
    bulbs.push({ bulb, glow, phase: i * 0.55 });
  }

  // 窓（左）
  const win = new THREE.Group();
  const skyTex = canvasTex(256, 320, (g, w, h) => {
    const grd = g.createLinearGradient(0, 0, 0, h);
    grd.addColorStop(0, '#8fd0ff');
    grd.addColorStop(0.65, '#cfe9ff');
    grd.addColorStop(1, '#ffd6e8');
    g.fillStyle = grd;
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,0.95)';
    for (const [cx, cy, s] of [[70, 90, 1], [190, 160, 0.8], [110, 230, 0.6]]) {
      for (const [dx, dy, r] of [[0, 0, 26], [24, -10, 22], [48, 2, 20], [-22, 6, 18], [20, 12, 22]]) {
        g.beginPath();
        g.arc(cx + dx * s, cy + dy * s, r * s, 0, Math.PI * 2);
        g.fill();
      }
    }
  });
  const sky = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.8), new THREE.MeshBasicMaterial({ map: skyTex }));
  const frameMat = new THREE.MeshLambertMaterial({ color: '#ffffff' });
  const fw = 0.04;
  for (const [x, y, w, h] of [[0, 0.42, 0.7, fw], [0, -0.42, 0.7, fw], [-0.33, 0, fw, 0.88], [0.33, 0, fw, 0.88], [0, 0, 0.62, 0.025], [0, 0, 0.025, 0.8]]) {
    const b = box(w, h, 0.04, frameMat);
    b.position.set(x, y, 0.02);
    win.add(b);
  }
  const sill = box(0.82, 0.03, 0.12, frameMat);
  sill.position.set(0, -0.455, 0.05);
  win.add(sky, sill);
  const curtainTex = canvasTex(128, 256, (g, w, h) => {
    g.fillStyle = '#ffc3da';
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,0.35)';
    for (let x = 0; x < w; x += 32) g.fillRect(x, 0, 12, h);
  });
  for (const side of [-1, 1]) {
    const cur = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 1.05), new THREE.MeshLambertMaterial({ map: curtainTex, side: THREE.DoubleSide }));
    cur.position.set(side * 0.45, -0.02, 0.07);
    win.add(cur);
  }
  win.position.set(-1.12, 1.48, -2.0);
  root.add(win);

  // 棚（右）
  const shelf = new THREE.Group();
  const plankMat = new THREE.MeshLambertMaterial({ color: '#e3bf98' });
  for (const y of [0, -0.38]) {
    const p = box(0.78, 0.03, 0.2, plankMat);
    p.position.set(0, y, 0);
    shelf.add(p);
  }
  const bookCols = ['#ffb3cf', '#b9e3ff', '#fff1a8', '#c9b8ff', '#bff0d4', '#ffcfb3'];
  let bx = -0.34;
  bookCols.forEach((c, i) => {
    const w = 0.035 + (i % 3) * 0.008;
    const h = 0.17 + ((i * 37) % 5) * 0.012;
    const b = box(w, h, 0.14, new THREE.MeshLambertMaterial({ color: c }));
    b.position.set(bx + w / 2, h / 2 + 0.015, 0);
    if (i === 5) b.rotation.z = -0.25;
    shelf.add(b);
    bx += w + 0.006;
  });
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.045, 0.09, 24), new THREE.MeshLambertMaterial({ color: '#fff4ea' }));
  pot.position.set(0.24, 0.06, 0);
  shelf.add(pot);
  const leafMat = new THREE.MeshLambertMaterial({ color: '#9fdcb2' });
  for (const [x, y, r] of [[0.24, 0.14, 0.05], [0.2, 0.17, 0.04], [0.28, 0.17, 0.04], [0.24, 0.21, 0.035]]) {
    const l = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), leafMat);
    l.position.set(x, y, 0);
    shelf.add(l);
  }
  // ハートのクッション
  const heart = new THREE.Shape();
  heart.moveTo(0, -0.06);
  heart.bezierCurveTo(-0.11, 0.0, -0.07, 0.09, 0, 0.04);
  heart.bezierCurveTo(0.07, 0.09, 0.11, 0.0, 0, -0.06);
  const heartMesh = new THREE.Mesh(
    new THREE.ExtrudeGeometry(heart, { depth: 0.03, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 4 }),
    new THREE.MeshLambertMaterial({ color: A }),
  );
  heartMesh.position.set(-0.12, -0.3, 0);
  shelf.add(heartMesh);
  const yarn = new THREE.Mesh(new THREE.SphereGeometry(0.045, 20, 14), new THREE.MeshLambertMaterial({ color: `#${accent2.getHexString()}` }));
  yarn.position.set(0.16, -0.32, 0);
  shelf.add(yarn);
  shelf.position.set(1.1, 1.0, -1.93);
  root.add(shelf);

  // タイトルの看板
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(0.86, 0.25),
    new THREE.MeshBasicMaterial({
      transparent: true,
      map: canvasTex(1024, 300, (g, w, h) => {
        const r = 60;
        g.fillStyle = '#ffffff';
        g.strokeStyle = A;
        g.lineWidth = 14;
        g.beginPath();
        roundRect(g, 10, 10, w - 20, h - 20, r);
        g.fill();
        g.stroke();
        g.setLineDash([2, 22]);
        g.lineCap = 'round';
        g.lineWidth = 8;
        g.strokeStyle = '#ffd0e2';
        g.beginPath();
        roundRect(g, 34, 34, w - 68, h - 68, r - 20);
        g.stroke();
        g.setLineDash([]);
        g.fillStyle = A;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        fitText(g, opts.title, w - 220, 120, 800, ROUND_FONT);
        g.fillText(opts.title, w / 2, h / 2 + 4);
        g.font = `120px ${FONT}`;
        g.fillText('♡', 90, h / 2 + 4);
        g.fillText('♡', w - 90, h / 2 + 4);
      }),
    }),
  );
  sign.position.set(1.1, 1.72, -1.95);
  root.add(sign);
  for (const sx of [-0.3, 0.3]) {
    const str = box(0.006, 0.42, 0.006, new THREE.MeshLambertMaterial({ color: '#d9a0b9' }));
    str.position.set(1.1 + sx, 1.72 + 0.12 + 0.21, -1.96);
    root.add(str);
  }

  // ガーランド（三角の旗）
  const flagCols = ['#ffb3cf', '#b9e3ff', '#fff1a8', '#c9b8ff', '#bff0d4'];
  const curve = (x) => 2.3 - 0.2 * (1 - (x / 2.4) ** 2);
  const tri = new THREE.Shape();
  tri.moveTo(-0.07, 0);
  tri.lineTo(0.07, 0);
  tri.lineTo(0, -0.15);
  tri.closePath();
  const triGeo = new THREE.ShapeGeometry(tri);
  const flags = [];
  for (let i = 0, x = -2.3; x <= 2.3; x += 0.2, i++) {
    const f = new THREE.Mesh(triGeo, new THREE.MeshLambertMaterial({ color: flagCols[i % flagCols.length], side: THREE.DoubleSide }));
    f.position.set(x, curve(x), -1.98);
    const slope = (curve(x + 0.01) - curve(x - 0.01)) / 0.02;
    f.rotation.z = Math.atan(slope);
    root.add(f);
    flags.push({ f, phase: i * 0.7 });
  }
  const cordPts = [];
  for (let x = -2.4; x <= 2.4; x += 0.1) cordPts.push(new THREE.Vector3(x, curve(x), -1.985));
  root.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cordPts), 64, 0.004, 6), new THREE.MeshLambertMaterial({ color: '#e7a8c2' })));

  // 机（任意）
  if (opts.desk) {
    const deskTop = ctx.anchor.hips - 0.02;
    const desk = box(1.6, 0.05, 0.55, new THREE.MeshLambertMaterial({ color: '#ffffff' }));
    desk.position.set(0, deskTop - 0.025, 0.42);
    const front = box(1.6, deskTop - 0.05, 0.03, new THREE.MeshLambertMaterial({ color: '#ffe3ee' }));
    front.position.set(0, (deskTop - 0.05) / 2, 0.68);
    root.add(desk, front);
  }

  root.add(new THREE.HemisphereLight('#ffffff', '#ffd9e6', 0.75));
  const warm = new THREE.PointLight('#ffe0b8', 1.0, 6, 2);
  warm.position.set(0, 2.2, -0.6);
  root.add(warm);

  if (opts.particles) {
    particles(ctx, { count: 60, box: { x: [-2.6, 2.6], y: [0.2, 2.6], z: [-1.9, -0.4] }, colors: ['#ffffff', A, `#${accent2.getHexString()}`, '#ffe680'], size: 0.06, opacity: 0.75, speed: 0.05, map: starTex(), sway: 0.04 });
  }

  ctx.on((t, dt, level) => {
    for (const b of bulbs) {
      const tw = 0.7 + 0.3 * Math.sin(t * 2.2 + b.phase);
      b.glow.material.opacity = clamp(tw * 0.55 + level * 0.5, 0, 1);
    }
    for (const fl of flags) fl.f.rotation.x = Math.sin(t * 1.4 + fl.phase) * 0.18;
  });
}

// ------------------------------------------------------------------ グラデーション
function buildGradient(ctx) {
  const { root, accent, accent2, opts } = ctx;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uA: { value: accent.clone() },
      uB: { value: accent2.clone() },
      uBg: { value: new THREE.Color(ctx.bg) },
      uLevel: { value: 0 },
    },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `
      varying vec2 vUv; uniform float uTime; uniform vec3 uA; uniform vec3 uB; uniform vec3 uBg; uniform float uLevel;
      void main(){
        vec2 p = vUv * 2.0 - 1.0; p.x *= 1.7;
        float t = uTime * 0.12;
        float a = 0.5 + 0.5 * sin(p.x * 1.3 + t * 2.0 + sin(p.y * 1.7 - t));
        float b = 0.5 + 0.5 * sin(p.y * 1.9 - t * 1.6 + sin(p.x * 1.1 + t * 0.7));
        vec3 col = mix(uBg, uA, smoothstep(0.15, 1.0, a) * 0.75);
        col = mix(col, uB, smoothstep(0.35, 1.0, b) * 0.6);
        float d = length(vec2(p.x * 0.6, p.y + 0.1));
        col += (uA * 0.25 + uB * 0.15) * (0.25 + uLevel * 0.5) * smoothstep(0.9, 0.0, d);
        col *= smoothstep(1.9, 0.4, length(p * vec2(0.6, 0.9)));
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
    depthWrite: false,
  });
  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(16, 10), mat);
  backdrop.position.set(0, 1.6, -3.5);
  root.add(backdrop);
  const halo = glowPlane(2.2, 2.2, accent, 0.3);
  halo.position.set(0, 1.35, -1.2);
  root.add(halo);
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.2, 0.6),
    new THREE.MeshBasicMaterial({ map: glowTex(), color: '#000000', transparent: true, opacity: 0.45, depthWrite: false }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, 0.002, 0);
  root.add(shadow);
  root.add(new THREE.HemisphereLight('#c9c0ff', '#2a1d4a', 0.8));
  const rim = new THREE.PointLight(accent2, 2.0, 6, 2);
  rim.position.set(0.9, 1.9, -0.8);
  root.add(rim);
  if (opts.particles) {
    particles(ctx, { count: 90, box: { x: [-3, 3], y: [0, 3.2], z: [-3, -0.6] }, colors: [accent, accent2, '#ffffff'], size: 0.07, opacity: 0.35, speed: 0.05, map: bokehTex() });
  }
  ctx.on((t, dt, level) => {
    mat.uniforms.uTime.value = t;
    mat.uniforms.uLevel.value += (level - mat.uniforms.uLevel.value) * 0.2;
    halo.material.opacity = 0.22 + level * 0.35;
  });
}

// ------------------------------------------------------------------ 画像の背景（魔王の玉座など）
// 1枚の絵を画面いっぱいに敷き、炎のゆらぎ・陽炎・火の粉・炎の照り返しで動きをつける
function loadImageTex(url) {
  const key = `img:${url}`;
  if (!texCache[key]) {
    const t = new THREE.TextureLoader().load(url);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    texCache[key] = t;
  }
  return texCache[key];
}

/** 座る位置に合わせて絵を置くときの、絵の四すみ（ワールド座標・メートル） */
function seatLayout(seat) {
  if (!seat?.point || !seat.cfg) return null;
  const { img, at, ppm } = seat.cfg;
  const k = ppm / Math.max(0.3, seat.scale || 1); // 1m が絵の何ピクセルか（モデルの大きさで変える）
  const w = img[0] / k;
  const h = img[1] / k;
  const cx = seat.point.x - (at[0] / img[0] - 0.5) * w;
  const cy = seat.point.y - (0.5 - at[1] / img[1]) * h;
  return { w, h, cx, cy, z: seat.point.z, left: cx - w / 2, right: cx + w / 2, bottom: cy - h / 2, top: cy + h / 2, toWorld: (px, py) => new THREE.Vector3(cx + (px / img[0] - 0.5) * w, cy + (0.5 - py / img[1]) * h, seat.point.z) };
}

/**
 * 1枚の絵の背景。ふだんはカメラの子にして画面いっぱいに映す。
 * キャラが座っているときは、絵の椅子の位置がキャラの腰に重なるように、ワールドに置く（カメラが動いてもずれない）
 */
function imageBackdrop(ctx, url, { dim = 0.92, vignette = 0.55, fire = 1, shimmer = 1, zoom = 1.03 } = {}) {
  const map = loadImageTex(url);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      map: { value: map },
      uTime: { value: 0 },
      uLevel: { value: 0 },
      uView: { value: 16 / 9 },
      uImg: { value: 16 / 9 },
      uZoom: { value: zoom },
      uPan: { value: new THREE.Vector2() },
      uDim: { value: dim },
      uVig: { value: vignette },
      uFire: { value: fire },
      uShimmer: { value: shimmer },
      uReady: { value: 0 },
      uWorld: { value: 0 },
    },
    vertexShader: `varying vec2 vUv; varying vec2 vScr;
      void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); vScr = gl_Position.xy / gl_Position.w * 0.5 + 0.5; }`,
    fragmentShader: `
      varying vec2 vUv; varying vec2 vScr;
      uniform sampler2D map; uniform float uTime, uLevel, uView, uImg, uZoom, uDim, uVig, uFire, uShimmer, uReady, uWorld; uniform vec2 uPan;
      // 炎らしい色（明るいオレンジ〜黄色）ほど 1 に近い
      float fireMask(vec3 c){
        float r = c.r;
        return smoothstep(0.12, 0.55, r) * (1.0 - smoothstep(0.38, 0.62, c.b / max(r, 1e-3)));
      }
      void main(){
        vec2 uv = vUv;
        if (uWorld < 0.5) {
          // 絵の縦横比を保ったまま画面を覆う（はみ出した分は切る）
          uv = vUv - 0.5;
          if (uView > uImg) uv.y *= uImg / uView; else uv.x *= uView / uImg;
          uv = uv / uZoom + 0.5 + uPan;
        }
        vec3 base = texture2D(map, uv).rgb;
        float m = fireMask(base) * uFire;
        // 陽炎: 炎のあたりだけ、ゆらゆら揺らす
        vec2 w = vec2(sin(uv.y * 90.0 + uTime * 3.1) + sin(uv.y * 37.0 - uTime * 2.2), cos(uv.x * 70.0 + uTime * 2.6)) * 0.0011 * uShimmer;
        vec3 c = texture2D(map, uv + w * m).rgb;
        // 炎のゆらぎ（場所ごとに少しずつずらす）
        float f = sin(uTime * 7.3 + uv.x * 23.0 + uv.y * 9.0) * 0.5 + sin(uTime * 11.7 - uv.y * 31.0) * 0.3 + sin(uTime * 3.1 + uv.x * 5.0) * 0.2;
        c *= 1.0 + m * (f * 0.22 + uLevel * 0.35);
        // 画面の周辺を暗く（キャラに目が行くように）
        vec2 q = vScr - 0.5;
        float vig = smoothstep(0.95, 0.25, length(q * vec2(1.0, 1.25)));
        c *= mix(1.0, vig, uVig) * uDim;
        gl_FragColor = vec4(c * uReady, 1.0);
        #include <colorspace_fragment>
      }`,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  ctx.attach(mesh);
  const D = 40;
  let fade = map.image?.width ? 1 : 0;
  ctx.on((t, dt, level) => {
    const cam = ctx.camera;
    const u = mat.uniforms;
    mesh.visible = !ctx.stand?.on;
    const lay = ctx.seat.on ? seatLayout(ctx.seat) : null;
    if (lay) {
      // 座っているとき: 絵をワールドに固定（椅子の位置 = キャラの腰）
      if (mesh.parent !== ctx.scene) ctx.scene.add(mesh);
      mesh.position.set(lay.cx, lay.cy, lay.z);
      mesh.scale.set(lay.w, lay.h, 1);
      u.uWorld.value = 1;
    } else {
      if (cam && mesh.parent !== cam) cam.add(mesh);
      const h = 2 * D * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2);
      mesh.position.set(0, 0, -D);
      mesh.scale.set(h * cam.aspect * 1.002, h * 1.002, 1);
      u.uWorld.value = 0;
      // ごくゆっくり寄ったり引いたり（止め絵に見えないように）
      u.uZoom.value = zoom + 0.012 * Math.sin(t * 0.045);
      u.uPan.value.set(Math.sin(t * 0.031) * 0.004, Math.sin(t * 0.023 + 1) * 0.003);
    }
    u.uTime.value = t;
    u.uView.value = cam.aspect;
    if (map.image?.width) {
      u.uImg.value = map.image.width / map.image.height;
      fade = Math.min(1, fade + dt * 2); // 読み込めたらふわっと出す
    }
    u.uReady.value = fade;
    u.uLevel.value += (level - u.uLevel.value) * 0.15;
  });
  return mesh;
}

// ------------------------------------------------------------------ 奥行きのある背景（立つとき）
// 絵の奥行き（Depth Anything の推定から作った「奥行きの網」）に絵を貼って、床・玉座・柱・奥の壁を立体にする。
// 元の絵のカメラの位置から見るとそのまま絵に見え、カメラが動くと手前と奥の動き方がちがう（パースがつく）。
// 足もとの床はキャラが立つ高さ（y=0）にそろえてある
const roomCache = {};
/** 絵の URL（xxx.jpg）の隣の xxx_depth.json / xxx_depth.bin を読む。無ければ null */
function loadRoom(imageUrl) {
  const base = imageUrl.replace(/\.[a-z0-9]+(\?.*)?$/i, '');
  if (!roomCache[base]) {
    roomCache[base] = (async () => {
      try {
        const r = await fetch(`${base}_depth.json`, { cache: 'no-store' });
        if (!r.ok) return null;
        const meta = await r.json();
        const b = await fetch(`${base}_depth.bin`, { cache: 'no-store' });
        if (!b.ok) return null;
        const z = new Float32Array(await b.arrayBuffer());
        if (z.length !== meta.cols * meta.rows) return null;
        return { meta, z };
      } catch (e) {
        return null;
      }
    })();
  }
  return roomCache[base];
}

/** 奥行きの網を作る（キャラの足もと = 原点、床 = y 0。単位はメートル・キャラの頭の高さ 1.4m 基準） */
function roomGeometry(data) {
  const { meta, z } = data;
  const { cols, rows, f, cx, cy } = meta;
  const [W, H] = meta.img;
  const th = THREE.MathUtils.degToRad(meta.pitch);
  const c = Math.cos(th);
  const s = Math.sin(th);
  const ray = (u, v) => {
    const xn = (u - cx) / f;
    const yn = -(v - cy) / f;
    return [xn, yn * c + s, yn * s - c];
  };
  // 足もとの床の点（カメラから見て）
  const fr = ray(meta.feet[0], meta.feet[1]);
  const tF = -meta.height / fr[1];
  const F = [fr[0] * tF, fr[1] * tF, fr[2] * tF];
  const m = 3; // 絵の外側にも少し広げる（カメラが動いたとき、ふちが黒く見えないように）
  const nc = cols + m * 2;
  const nr = rows + m * 2;
  const pos = new Float32Array(nc * nr * 3);
  const uv = new Float32Array(nc * nr * 2);
  const zAt = (i, j) => z[clamp(j, 0, rows - 1) * cols + clamp(i, 0, cols - 1)];
  let p = 0;
  let q = 0;
  for (let j = -m; j < rows + m; j++) {
    for (let i = -m; i < cols + m; i++) {
      const u = (i / (cols - 1)) * (W - 1);
      const v = (j / (rows - 1)) * (H - 1);
      const d = ray(u, v);
      const zz = zAt(i, j) * (i < 0 || i >= cols || j < 0 || j >= rows ? 1.02 : 1);
      pos[p++] = d[0] * zz - F[0];
      pos[p++] = d[1] * zz - F[1];
      pos[p++] = d[2] * zz - F[2];
      uv[q++] = clamp(u / (W - 1), 0, 1);
      uv[q++] = 1 - clamp(v / (H - 1), 0, 1);
    }
  }
  const idx = new Uint32Array((nc - 1) * (nr - 1) * 6);
  let k = 0;
  for (let j = 0; j < nr - 1; j++) {
    for (let i = 0; i < nc - 1; i++) {
      const a = j * nc + i;
      const b = a + 1;
      const d = a + nc;
      const e = d + 1;
      idx[k++] = a;
      idx[k++] = d;
      idx[k++] = b;
      idx[k++] = b;
      idx[k++] = d;
      idx[k++] = e;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  // 元の絵のカメラ（キャラの足もと基準）
  const cam = { pos: new THREE.Vector3(-F[0], -F[1], -F[2]), pitch: th, fov: THREE.MathUtils.radToDeg(2 * Math.atan(H / 2 / f)), aspect: W / H };
  return { geo, cam };
}

/** 絵をぼかしたもの（奥行きのぼけ用）。小さくしてからぼかすので軽い */
function blurredTex(map) {
  const key = `blur:${map.uuid}`;
  if (texCache[key]) return texCache[key];
  const img = map.image;
  const w = Math.max(2, Math.round((img?.width || 2) / 2));
  const h = Math.max(2, Math.round((img?.height || 2) / 2));
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const g = cv.getContext('2d');
  if ('filter' in g) g.filter = `blur(${Math.max(2, Math.round(w / 260))}px)`;
  g.drawImage(img, 0, 0, w, h);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  texCache[key] = t;
  return t;
}

function roomMesh(ctx, url, data, { dim = 0.9, vignette = 0.5, fire = 1, shimmer = 1 } = {}) {
  const map = loadImageTex(url);
  const { geo, cam } = roomGeometry(data);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      map: { value: map },
      blurMap: { value: map },
      uTime: { value: 0 },
      uLevel: { value: 0 },
      uDim: { value: dim },
      uVig: { value: vignette },
      uFire: { value: fire },
      uShimmer: { value: shimmer },
      uReady: { value: 0 },
      uFocus: { value: 4 },
      uAperture: { value: 0 },
    },
    vertexShader: `varying vec2 vUv; varying vec2 vScr; varying float vDist;
      void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position,1.0); vDist = length(mv.xyz); gl_Position = projectionMatrix * mv; vScr = gl_Position.xy / gl_Position.w * 0.5 + 0.5; }`,
    fragmentShader: `
      varying vec2 vUv; varying vec2 vScr; varying float vDist;
      uniform sampler2D map, blurMap; uniform float uTime, uLevel, uDim, uVig, uFire, uShimmer, uReady, uFocus, uAperture;
      float fireMask(vec3 c){
        float r = c.r;
        return smoothstep(0.12, 0.55, r) * (1.0 - smoothstep(0.38, 0.62, c.b / max(r, 1e-3)));
      }
      void main(){
        vec2 uv = vUv;
        vec3 base = texture2D(map, uv).rgb;
        float m = fireMask(base) * uFire;
        vec2 w = vec2(sin(uv.y * 90.0 + uTime * 3.1) + sin(uv.y * 37.0 - uTime * 2.2), cos(uv.x * 70.0 + uTime * 2.6)) * 0.0011 * uShimmer;
        vec3 sharp = texture2D(map, uv + w * m).rgb;
        vec3 soft = texture2D(blurMap, uv + w * m).rgb;
        // 奥行きのぼけ（ピントはキャラ。そこから離れるほどぼかす）
        float b = clamp(abs(1.0 / max(vDist, 0.05) - 1.0 / uFocus) * uAperture, 0.0, 1.0);
        vec3 c = mix(sharp, soft, b);
        float f = sin(uTime * 7.3 + uv.x * 23.0 + uv.y * 9.0) * 0.5 + sin(uTime * 11.7 - uv.y * 31.0) * 0.3 + sin(uTime * 3.1 + uv.x * 5.0) * 0.2;
        c *= 1.0 + m * (f * 0.22 + uLevel * 0.35);
        vec2 q = vScr - 0.5;
        float vig = smoothstep(0.95, 0.25, length(q * vec2(1.0, 1.25)));
        c *= mix(1.0, vig, uVig) * uDim;
        gl_FragColor = vec4(c * uReady, 1.0);
        #include <colorspace_fragment>
      }`,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -5;
  ctx.root.add(mesh);
  let fade = map.image?.width ? 1 : 0;
  ctx.on((t, dt, level) => {
    const u = mat.uniforms;
    mesh.visible = !!ctx.stand.on;
    if (!mesh.visible) return;
    u.uTime.value = t;
    if (map.image?.width) {
      if (u.blurMap.value === map) u.blurMap.value = blurredTex(map);
      fade = Math.min(1, fade + dt * 2);
    }
    u.uReady.value = fade;
    u.uLevel.value += (level - u.uLevel.value) * 0.15;
    u.uFocus.value = Math.max(0.3, ctx.stand.focus || 4);
    u.uAperture.value += ((ctx.stand.aperture || 0) - u.uAperture.value) * Math.min(1, dt * 3);
  });
  return { mesh, cam };
}

/** 火の粉（下から上へ舞い上がって、上のほうで消える。1粒ずつ明滅する） */
function embers(ctx, { count, box: b, size, opacity = 1, speed = 0.25, colors }) {
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const base = [];
  const phase = new Float32Array(count);
  const vel = new Float32Array(count);
  const palette = colors.map((c) => new THREE.Color(c));
  for (let i = 0; i < count; i++) {
    pos[i * 3] = rand(b.x[0], b.x[1]);
    pos[i * 3 + 1] = rand(b.y[0], b.y[1]);
    pos[i * 3 + 2] = rand(b.z[0], b.z[1]);
    base.push(palette[i % palette.length].clone().multiplyScalar(rand(0.7, 1.3)));
    phase[i] = rand(0, 100);
    vel[i] = rand(0.5, 1.4);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.PointsMaterial({ size, map: emberTex(), vertexColors: true, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true, fog: false });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  ctx.root.add(pts);
  const span = b.y[1] - b.y[0];
  ctx.on((t, dt, level) => {
    const p = geo.attributes.position.array;
    const c = geo.attributes.color.array;
    const boost = 1 + level * 0.8;
    for (let i = 0; i < count; i++) {
      const ph = phase[i];
      p[i * 3 + 1] += speed * vel[i] * dt * boost;
      p[i * 3] += (Math.sin(t * 0.9 + ph) * 0.6 + Math.sin(t * 2.3 + ph * 1.7) * 0.4) * 0.12 * dt;
      p[i * 3 + 2] += Math.cos(t * 0.7 + ph) * 0.04 * dt;
      if (p[i * 3 + 1] > b.y[1]) {
        p[i * 3 + 1] = b.y[0];
        p[i * 3] = rand(b.x[0], b.x[1]);
        p[i * 3 + 2] = rand(b.z[0], b.z[1]);
      }
      const k = (p[i * 3 + 1] - b.y[0]) / span;
      const life = Math.min(1, k * 10) * (1 - Math.max(0, (k - 0.45) / 0.55) ** 1.5); // 生まれてすぐ明るく、上のほうで燃えつきる
      const tw = 0.7 + 0.3 * Math.sin(t * (5 + (ph % 4)) + ph);
      const v = life * tw;
      c[i * 3] = base[i].r * v;
      c[i * 3 + 1] = base[i].g * v;
      c[i * 3 + 2] = base[i].b * v;
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
  });
  return pts;
}

const flicker = (t, s) => Math.sin(t * 9.1 + s) * 0.45 + Math.sin(t * 13.7 + s * 2.1) * 0.3 + Math.sin(t * 4.3 + s * 3.3) * 0.25;

function buildThrone(ctx) {
  const { root, accent, opts } = ctx;
  const url = opts.image || PRESETS.throne.image;
  imageBackdrop(ctx, url, { dim: 0.9, vignette: 0.5 });
  if (ctx.stand.data) ctx.stand.cam = roomMesh(ctx, url, ctx.stand.data, { dim: 0.9, vignette: 0.45 }).cam;

  // 足もとの影（全身の構図で浮いて見えないように）
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.1, 0.55),
    new THREE.MeshBasicMaterial({ map: glowTex(), color: '#000000', transparent: true, opacity: 0.6, depthWrite: false }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.set(0, 0.002, 0);
  root.add(shadow);

  // 炎の照り返し: 左右うしろの松明から、オレンジのリムライト
  const FIRE = '#ff6a1f';
  // （VRM の MToon はうしろからの光でも全体に色がのるので、強くしすぎない）
  const rimL = new THREE.PointLight(FIRE, 0.9, 6, 2);
  rimL.position.set(-1.05, 1.55, -0.75);
  const rimR = new THREE.PointLight(FIRE, 0.9, 6, 2);
  rimR.position.set(1.05, 1.45, -0.75);
  // 足もとから、炎の赤い光をうっすら
  const under = new THREE.PointLight('#ff3a12', 0.25, 4, 2);
  under.position.set(0, 0.15, 0.9);
  // 全体の色味（上は暗い赤茶、下は暗い赤）
  const hemi = new THREE.HemisphereLight('#5a4642', '#2a0a08', 0.35);
  root.add(rimL, rimR, under, hemi);

  // 背中のオーラ（ほんのり。声で強くなる）
  const aura = glowPlane(1.6, 2.1, accent, 0.1);
  aura.position.set(0, 1.25, -0.45);
  root.add(aura);

  // 座っているときの影（背もたれと座面に落ちる影。絵の上・キャラのうしろに重ねる）
  const shadowMat = (op) => new THREE.MeshBasicMaterial({ map: glowTex(), color: '#000000', transparent: true, opacity: op, depthWrite: false, fog: false });
  const backShadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), shadowMat(0.5));
  const seatShadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), shadowMat(0.55));
  ctx.world(backShadow);
  ctx.world(seatShadow);

  if (opts.particles) {
    // うしろ（たくさん）と、手前（少しだけ・カメラの近くを横切る）
    embers(ctx, { count: 90, box: { x: [-2.2, 2.2], y: [-0.2, 2.9], z: [-1.5, -0.4] }, size: 0.15, speed: 0.24, colors: ['#ff7a1a', '#ff9a3a', '#ff5a14', '#ffc46b'] });
    embers(ctx, { count: 30, box: { x: [-1.1, 1.1], y: [-0.1, 2.3], z: [-0.6, -0.25] }, size: 0.1, speed: 0.32, colors: ['#ffb347', '#ffd98a'] });
    embers(ctx, { count: 10, box: { x: [-1.3, 1.3], y: [0.2, 2.4], z: [0.35, 0.75] }, size: 0.12, speed: 0.16, opacity: 0.75, colors: ['#ff8a2a', '#ffc46b'] });
  }

  ctx.on((t, dt, level) => {
    const seated = ctx.seat.on && ctx.seat.point;
    const actor = ctx.seat.actor !== false;
    shadow.visible = !seated && actor;
    shadow.material.opacity = ctx.stand.on ? 0.72 : 0.6;
    backShadow.visible = seatShadow.visible = !!seated && actor;
    aura.visible = actor;
    if (seated) {
      const P = ctx.seat.point;
      const k = ctx.seat.scale || 1;
      // 光は画面の右上から来るので、影は少し左下へ
      backShadow.position.set(P.x - 0.05 * k, P.y + 0.36 * k, P.z - 0.16 * k);
      backShadow.scale.set(0.78 * k, 1.0 * k, 1);
      seatShadow.position.set(P.x - 0.02 * k, P.y + 0.005 * k, P.z - 0.12 * k);
      seatShadow.scale.set(0.62 * k, 0.2 * k, 1);
      aura.position.set((P.x - root.position.x) / root.scale.x, (P.y + 0.42 * k) / root.scale.y, (P.z - 0.35 * k - root.position.z) / root.scale.z);
    } else {
      aura.position.set(0, 1.25, -0.45);
    }
    rimL.intensity = 0.85 + flicker(t, 0) * 0.22 + level * 0.45;
    rimR.intensity = 0.85 + flicker(t, 5) * 0.22 + level * 0.45;
    under.intensity = 0.22 + flicker(t, 9) * 0.06 + level * 0.15;
    aura.material.opacity = 0.07 + level * 0.12 + 0.02 * Math.sin(t * 1.3);
  });
}

const BUILDERS = { neon: buildNeon, pastel: buildPastel, gradient: buildGradient, throne: buildThrone };

/**
 * スタジオを作る。
 * @param {string} name プリセット名
 * @param {object} o { scene, keyLight, ambientLight, title, accent, accent2, particles, desk }
 */
export function createStage(name, o) {
  const preset = PRESETS[name];
  // "ff3ea5" のように # なしで書かれても受け付ける
  const color = (v, d) => {
    const str = String(v || '').trim();
    if (!str) return new THREE.Color(d);
    return new THREE.Color(/^[0-9a-f]{6}$/i.test(str) ? `#${str}` : str);
  };
  const accent = color(o.accent, preset.accent);
  const accent2 = color(o.accent2, preset.accent2);
  const updaters = [];
  let root = null;
  let attached = []; // カメラやシーンに直接つけたもの（画面に貼りつく背景など）
  // 座る（絵の椅子にキャラを座らせる）ための状態。作り直しても残す
  const seat = { on: false, point: null, scale: 1, cfg: preset.seat || null };
  // 立つ（奥行きのある背景）ための状態。data: 奥行きの網 cam: 元の絵のカメラ（キャラの足もと基準）
  const stand = { on: false, data: null, cam: null, focus: 4, aperture: 0 };

  o.scene.background = new THREE.Color(preset.bg);
  if (o.keyLight) {
    o.keyLight.intensity = preset.key;
    o.keyLight.color.set(preset.keyColor || '#ffffff');
  }
  if (o.ambientLight) o.ambientLight.intensity = preset.ambient;
  // 画像の指定: "stages/xxx.jpg" や "xxx.jpg" は web/stages/ の中、http から始まればそのまま
  const imageUrl = (() => {
    const s = String(o.image || '').trim().replace(/\\/g, '/');
    if (!s) return null;
    if (/^(https?:|\/)/.test(s)) return s;
    return `/static/stages/${s.replace(/^(web\/)?stages\//, '')}`;
  })();

  const dispose = (obj) => {
    obj.traverse((x) => {
      x.geometry?.dispose?.();
      if (x.material) [].concat(x.material).forEach((m) => {
        if (m.map && !Object.values(texCache).includes(m.map)) m.map.dispose();
        m.dispose();
      });
    });
  };
  let disposed = false;
  const clear = () => {
    if (root) {
      o.scene.remove(root);
      dispose(root);
    }
    for (const a of attached) {
      a.parent?.remove(a);
      dispose(a);
    }
    attached = [];
    updaters.length = 0;
    o.scene.fog = null;
    root = null;
  };
  const build = (anchor) => {
    clear();
    root = new THREE.Group();
    const ctx = {
      root,
      scene: o.scene,
      camera: o.camera,
      accent,
      accent2,
      bg: preset.bg,
      anchor,
      opts: { title: o.title || 'LIVE', particles: o.particles !== false, desk: !!o.desk, image: imageUrl },
      attach: (obj) => {
        (o.camera || o.scene).add(obj);
        attached.push(obj);
      },
      world: (obj) => {
        o.scene.add(obj);
        attached.push(obj);
      },
      seat,
      stand,
      get clock() {
        return o.clock;
      },
      on: (fn) => updaters.push(fn),
    };
    BUILDERS[name](ctx);
    // モデルの大きさ（頭の高さ 1.4m 基準）に合わせて全体を拡大縮小
    const s = clamp(anchor.headY / 1.4, 0.3, 4);
    root.scale.setScalar(s);
    root.position.set(anchor.x || 0, 0, anchor.z || 0);
    o.scene.add(root);
  };

  let lastAnchor = { headY: 1.4, hips: 0.9, x: 0, z: 0 };
  build(lastAnchor);
  // 絵の奥行きがあれば読みこんで作り直す（立ったときに、背景を立体にする）
  const roomImage = imageUrl || preset.image;
  if (roomImage && name === 'throne') {
    loadRoom(roomImage).then((data) => {
      if (disposed || !data) return;
      stand.data = data;
      build(lastAnchor);
      o.onRoomReady?.();
    });
  }

  return {
    name,
    dispose() { disposed = true; clear(); },
    plate: !!preset.plate, // 画面の右上に名札を出すか（3D の看板がないプリセット）
    theme: { accent: `#${accent.getHexString()}`, accent2: `#${accent2.getHexString()}` },
    recolor(a, b) {
      accent.copy(color(a, preset.accent));
      accent2.copy(color(b, preset.accent2));
      this.theme.accent = `#${accent.getHexString()}`;
      this.theme.accent2 = `#${accent2.getHexString()}`;
      build(lastAnchor);
    },
    /** VRM を読み込んだあとに、頭と腰の位置に合わせて作り直す */
    fit(head, hips) {
      const s = clamp(head.y / 1.4, 0.3, 4);
      lastAnchor = { headY: head.y, hips: hips.y / s, x: head.x, z: 0 };
      build(lastAnchor);
    },
    /** モニターの時計の代わりに出す文字（null で現在時刻に戻す） */
    setClock(fn) {
      o.clock = fn || null;
    },
    retitle(title) {
      if ((o.title || 'LIVE') === (title || 'LIVE')) return;
      o.title = title;
      build(lastAnchor);
    },
    get scale() {
      return clamp(lastAnchor.headY / 1.4, 0.3, 4);
    },
    /** 絵の椅子に座れるプリセットか（絵を差し替えたときは座る位置が分からないので座らない） */
    get canSit() {
      return !!seat.cfg && !imageUrl;
    },
    get seated() {
      return seat.on && !!seat.point;
    },
    /** 座る位置（腰の下の座面・ワールド座標）とモデルの大きさを教える → 絵をそこに合わせて置く */
    placeSeat(point, scale) {
      if (!seat.cfg) return;
      seat.point = point.clone();
      seat.scale = scale || 1;
      seat.on = true;
    },
    /** キャラを隠すとき（待機・休憩の画面）は、キャラの影も消す */
    setActorVisible(v) {
      seat.actor = !!v;
    },
    setSeated(on) {
      seat.on = !!on && !!seat.point;
    },
    /** 背景を立体にして立てるか（絵の奥行きがあるとき） */
    get canStand() {
      return !!stand.data && !!stand.cam;
    },
    get standing() {
      return stand.on && !!stand.cam;
    },
    setStanding(on) {
      stand.on = !!on && !!stand.cam;
    },
    /** 元の絵のカメラ（ワールド座標）。この位置から見ると、背景がそのまま絵に見える */
    roomCamera() {
      if (!stand.cam || !root) return null;
      root.updateMatrixWorld(true);
      const pos = stand.cam.pos.clone().applyMatrix4(root.matrixWorld);
      return { pos, pitch: stand.cam.pitch, fov: stand.cam.fov, aspect: stand.cam.aspect, scale: root.scale.x };
    },
    /** 奥行きのぼけ: ピントの距離（m）と、ぼけの強さ（0 でぼかさない） */
    setFocus(dist, aperture) {
      stand.focus = dist;
      stand.aperture = aperture;
    },
    /** 絵の範囲（ワールド座標）。カメラが絵の外を映さないようにするため */
    seatRect() {
      return seat.on ? seatLayout(seat) : null;
    },
    /** 絵の中の場所（ひじ掛けなど）をワールド座標で */
    seatAnchors() {
      const lay = seatLayout(seat);
      if (!lay) return null;
      return { arms: (seat.cfg.arms || []).map(([x, y]) => lay.toWorld(x, y)) };
    },
    update(t, dt, level) {
      for (const fn of updaters) fn(t, dt, level);
    },
  };
}
export { canvasTex, glowTex, vGlowTex, additive, glowPlane, clamp, FONT };
