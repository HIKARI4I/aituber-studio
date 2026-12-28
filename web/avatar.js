import {createGuide} from './guide.js';
// AITuber アバター画面（OBS のブラウザソース用）
// - VRM を表示し、サーバーから届いた音声を順番に再生しながら口パク・表情・待機モーションをつける
// - URL パラメータ: ?audio=0（音を鳴らさないプレビュー） ?debug=1（カメラ調整） ?bg=green ?shot=upper ?subtitles=0 ?comment=0
//                  ?stage=neon|pastel|gradient|throne|none（スタジオ） ?title=... ?accent=%23ff3ea5 ?image=stages/xxx.jpg ?sit=0（玉座に座らない）
//                  ?out=1（OBS なしで配信するときの配信画面。操作パネルの「配信画面を開く」で開く）
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { createStage, hasStage } from './stage.js';
import { AvatarRig, PALM, POLE, FING } from './rig.js';
import { createBGM } from './bgm.js';
import { createScenes } from './scenes.js';
import { createOutput } from './output.js';
import { makeTheme } from './draw2d.js';
import { createStandIdle } from './idle.js';
import { createTexts } from './texts.js';
import { createVMC } from './vmc.js';

const params = new URLSearchParams(location.search);
const DEBUG = params.get('debug') === '1';
const AUDIO = params.get('audio') !== '0';
const OUT = params.get('out') === '1'; // 配信画面（OBS なしで配信）
// 画面の大きさに関係なく、決まった解像度で描く（録画・配信用。表示は窓に合わせて縮小）
let FIX_W = Math.round(Number(params.get('w')) || 0);
let FIX_H = Math.round(Number(params.get('h')) || 0);
let FIXED = FIX_W > 0 && FIX_H > 0;
// 配信画面で、このPCのスピーカーからも音を出すか（ウィンドウ右上のボタンで切り替え）
const outPrefs = { monitor: true };
try {
  outPrefs.monitor = localStorage.getItem('aituber-out-monitor') !== '0';
} catch (e) {
  /* noop */
}
const viewSize = () => (FIXED ? [FIX_W, FIX_H] : [window.innerWidth, window.innerHeight]);
function fitCanvas(el) {
  if (!FIXED || !el) return;
  const k = Math.min(window.innerWidth / FIX_W, window.innerHeight / FIX_H);
  Object.assign(el.style, { position: 'fixed', width: `${FIX_W * k}px`, height: `${FIX_H * k}px`, left: `${(window.innerWidth - FIX_W * k) / 2}px`, top: `${(window.innerHeight - FIX_H * k) / 2}px`, inset: 'auto' });
}
const $ = (id) => document.getElementById(id);
const ui = { subtitle: $('subtitle'), comment: $('comment'), notice: $('notice'), debug: $('debug'), drop: $('drop') };
const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ------------------------------------------------------------------ 設定
let cfg = {};
try {
  cfg = await (await fetch('/api/avatar-config', { cache: 'no-store' })).json();
} catch (e) {
  console.error('設定を取得できませんでした', e);
}
const pget = (k) => (params.has(k) ? params.get(k) : null);
if (OUT && !FIXED) {
  FIX_W = Math.round(num(cfg.stream?.width, 1920));
  FIX_H = Math.round(num(cfg.stream?.height, 1080));
  FIXED = true;
}
if (OUT) document.body.classList.add('out');
document.body.dataset.scene = 'live';
cfg.shot = pget('shot') ?? cfg.shot ?? 'bust';
cfg.background = pget('bg') ?? cfg.background ?? 'transparent';
if (pget('subtitles') !== null) cfg.subtitles = pget('subtitles') !== '0';
if (pget('comment') !== null) cfg.show_comment = pget('comment') !== '0';
cfg.subtitles = cfg.subtitles !== false;
cfg.show_comment = cfg.show_comment !== false;
cfg.camera = Object.assign({ offset_x: 0, offset_y: 0, zoom: 1, fov: 30, manual: null }, cfg.camera || {});
for (const k of ['offset_x', 'offset_y', 'zoom', 'fov']) if (pget(k) !== null) cfg.camera[k] = num(pget(k), cfg.camera[k]);
cfg.stage = Object.assign({ preset: 'none', title: '', image: '', sit: true, accent: '', accent2: '', reactive: true, particles: true, desk: false, camera_motion: 1.0 }, cfg.stage || {});
if (pget('stage') !== null) cfg.stage.preset = pget('stage');
if (pget('title') !== null) cfg.stage.title = pget('title');
if (pget('accent') !== null) cfg.stage.accent = pget('accent');
if (pget('image') !== null) cfg.stage.image = pget('image');
if (pget('sit') !== null) cfg.stage.sit = pget('sit') !== '0';
if (pget('desk') !== null) cfg.stage.desk = pget('desk') !== '0';

const EMO_STRENGTH = num(cfg.emotion_strength, 0.8);
const EMO_HOLD = num(cfg.emotion_hold, 2.5);
const LIP_GAIN = num(cfg.lipsync_gain, 1.0);
const VOLUME = num(cfg.volume, 1.0);
const MOTION = num(cfg.motion, 1.0);

// ------------------------------------------------------------------ three.js
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(FIXED ? 1 : Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(...viewSize(), !FIXED);
fitCanvas(renderer.domElement);
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(num(cfg.camera.fov, 30), viewSize()[0] / viewSize()[1], 0.05, 100);
scene.add(camera);

const keyLight = new THREE.DirectionalLight(0xffffff, Math.PI);
keyLight.position.set(0.6, 1.2, 1.6).normalize();
scene.add(keyLight);
const ambientLight = new THREE.AmbientLight(0xffffff, 0.3);
scene.add(ambientLight);

function applyBackground(bg) {
  const named = { green: '#00ff00', blue: '#0000ff', black: '#000000', white: '#ffffff' };
  if (!bg || bg === 'transparent') {
    scene.background = null;
    renderer.setClearColor(0x000000, 0);
    document.body.style.background = 'transparent';
  } else {
    const color = named[bg] || bg;
    scene.background = new THREE.Color(color);
    document.body.style.background = color;
  }
}
// ------------------------------------------------------------------ スタジオ（3D 背景セット）
let stage = null;
let photoTexture = null;
let stageChange = 0;
function fitPhoto() {
  if (!photoTexture) return;
  const image = photoTexture.image;
  const ratio = camera.aspect / (image.width / image.height);
  const x = Math.min(1, ratio), y = Math.min(1, 1 / ratio);
  photoTexture.repeat.set(x, y);
  photoTexture.offset.set((1 - x) / 2, (1 - y) / 2);
}
function buildStudio() {
if (hasStage(cfg.stage.preset)) {
  stage = createStage(cfg.stage.preset, {
    scene,
    camera,
    keyLight,
    ambientLight,
    image: cfg.stage.image,
    title: cfg.stage.title || cfg.character || 'LIVE',
    accent: cfg.stage.accent,
    accent2: cfg.stage.accent2,
    particles: cfg.stage.particles !== false,
    desk: !!cfg.stage.desk,
    // 絵の奥行きを読みこめたら、立っているときは背景を立体にする
    onRoomReady() {
      if (!vrm || sit) return;
      stage.setStanding(true);
      frameCamera(false);
    },
  });
  renderer.setClearColor(0x000000, 1);
  document.body.dataset.theme = cfg.stage.preset;
  const rgba = (hex, a) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  };
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--accent', stage.theme.accent);
  rootStyle.setProperty('--accent2', stage.theme.accent2);
  rootStyle.setProperty('--accent-a', rgba(stage.theme.accent, 0.45));
  rootStyle.setProperty('--accent2-a', rgba(stage.theme.accent2, 0.45));
  if (cfg.stage.preset === 'gradient' || stage.plate) {
    const plate = $('stage-title');
    const name = cfg.stage.title || cfg.character || '';
    plate.innerHTML = stage.plate ? `<span class="live">LIVE</span><span class="name">${esc(name)}</span>` : esc(name);
    plate.classList.toggle('show', !!name);
  }
} else {
  if (photoTexture) {
    scene.background = photoTexture;
    fitPhoto();
  } else {
    applyBackground(cfg.stage.preset === 'solid' ? cfg.stage.color : cfg.background);
  }
}
}
async function switchStudio(next) {
  const id = ++stageChange;
  let photo = null;
  if (next.preset === 'photo') {
    try {
      photo = await new THREE.TextureLoader().loadAsync('/api/backgrounds/' + encodeURIComponent(next.photo));
      photo.colorSpace = THREE.SRGBColorSpace;
    } catch {
      if (id === stageChange) showNotice('背景画像を読み込めませんでした');
      return;
    }
    if (id !== stageChange) { photo.dispose(); return; }
  }
  if (sit) exitSit();
  stage?.dispose();
  stage = null;
  photoTexture?.dispose();
  photoTexture = photo;
  scene.background = null;
  keyLight.color.set(0xffffff);
  keyLight.intensity = Math.PI;
  ambientLight.intensity = 0.3;
  $('stage-title').classList.remove('show');
  delete document.body.dataset.theme;
  for (const k of ['--accent','--accent2','--accent-a','--accent2-a']) document.documentElement.style.removeProperty(k);
  cfg.stage = { ...cfg.stage, ...next };
  buildStudio();
  if (!vrm) {
    stage?.fit(new THREE.Vector3(0,1.4,0),new THREE.Vector3(0,.85,0));
    frameCamera(false);
  }
  if (vrm) {
    const rest = standIK?.rig.rest;
    const pos = n => vrm.humanoid.getRawBoneNode(n)?.getWorldPosition(new THREE.Vector3());
    const head = rest?.head || pos('head'), hips = rest?.hips || pos('hips');
    if (stage && head && hips) stage.fit(head, hips);
    stage?.setActorVisible(actorVisible);
    updatePosture();
    frameCamera(false);
  }
}
let controls = null;
if (DEBUG) {
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  ui.debug.classList.add('show');
}

// 目線のターゲット（カメラの少し周辺を見る）
const lookTarget = new THREE.Object3D();
camera.add(lookTarget);

// ------------------------------------------------------------------ VRM 読み込み
const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));
let vrm = null;
let rig = {};
let currentVrmUrl = null;

const _mainHead = new THREE.Vector3();

// ハンドトラッキング（VMC プロトコル。Webcam Motion Capture などから）
const vmc = createVMC({ cfg: cfg.vmc || {} });

function showNotice(html, clickable = false) {
  if (!html) {
    ui.notice.classList.remove('show');
    return;
  }
  ui.notice.querySelector('.box').innerHTML = html;
  ui.notice.style.cursor = clickable ? 'pointer' : 'default';
  ui.notice.classList.add('show');
}

async function loadVRM(source) {
  let gltf;
  try {
    gltf = typeof source === 'string' ? await loader.loadAsync(source) : await loader.parseAsync(source, '');
  } catch (e) {
    console.error(e);
    showNotice(`VRM を読み込めませんでした<br><code>${esc(e?.message || e)}</code>`);
    return;
  }
  const v = gltf.userData.vrm;
  if (!v) {
    showNotice('VRM ファイルではないようです（.vrm を指定してください）');
    return;
  }
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  if (VRMUtils.combineSkeletons) VRMUtils.combineSkeletons(gltf.scene);
  VRMUtils.rotateVRM0(v); // VRM0.x は向きが逆なので回す
  v.scene.traverse((o) => {
    o.frustumCulled = false;
  });
  if (vrm) {
    scene.remove(vrm.scene);
    VRMUtils.deepDispose(vrm.scene);
  }
  vrm = v;
  currentVrmUrl = typeof source === 'string' ? source : null;
  isVRM0 = vrm.meta?.metaVersion === '0';
  scene.add(vrm.scene);
  if (vrm.lookAt && cfg.look_at_camera !== false) vrm.lookAt.target = lookTarget;
  rig = {};
  for (const n of ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm', 'leftHand', 'rightHand']) {
    rig[n] = vrm.humanoid?.getNormalizedBoneNode(n) || null;
  }
  prepareExpressions();
  expr.reset();
  sit = null;
  applyPose(0, 0);
  vrm.update(0);
  if (stage) {
    // スタジオの大きさは立った姿勢で合わせる
    vrm.scene.updateMatrixWorld(true);
    const head = vrm.humanoid.getRawBoneNode('head')?.getWorldPosition(new THREE.Vector3());
    const hips = vrm.humanoid.getRawBoneNode('hips')?.getWorldPosition(new THREE.Vector3());
    if (head && hips) stage.fit(head, hips);
  }
  standIK = null;
  updatePosture();
  frameCamera();
  showNotice(null);
  window.__vrmLoaded = true;
  if (DEBUG) {
    const names = (vrm.expressionManager?.expressions || []).map((e) => e.expressionName);
    $('debug-info').textContent = `表情: ${names.join(', ')}`;
  }
}

// 喋らせる用途に合わせて表情の設定を調整する
// - 多くの VRM1.0 モデルは「感情の表情中は口の形をブロック」（overrideMouth: block）になっていて、
//   そのままだと笑顔で喋っている間は口パクが止まる → 口パクを優先する
// - isBinary（0/1でしか切り替わらない）表情は、口パクがパクパクと不自然になる → なめらかに動かす
const VISEME_NAMES = new Set(['aa', 'ih', 'ou', 'ee', 'oh']);
const NOT_EMOTION = new Set(['aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight', 'lookUp', 'lookDown', 'lookLeft', 'lookRight', 'neutral']);
function prepareExpressions() {
  for (const e of vrm.expressionManager?.expressions || []) {
    // 感情の表情（モデルに追加した表情も）の間も口パクさせる
    if (cfg.lipsync_over_emotion !== false && !NOT_EMOTION.has(e.expressionName)) e.overrideMouth = 'none';
    // smooth_expressions: auto（既定）… 口の形（あいうえお）だけ。true / all … 感情の表情も。false … モデルの設定のまま
    const sm = cfg.smooth_expressions;
    if (sm === true || sm === 'all' || (sm !== false && sm !== 'none' && VISEME_NAMES.has(e.expressionName))) e.isBinary = false;
  }
}

// ------------------------------------------------------------------ カメラ
// ショット（全身 full・ひざ上 knee・上半身 upper・バストアップ bust・顔 face）に合わせて、カメラの位置・向き・画角を決める。
// ショットを変えるときは、なめらかに寄ったり引いたりする。スタジオがあるときは、ほんの少しゆらして奥行きを感じさせる
const camGoal = { pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: num(cfg.camera.fov, 30), focus: 4, aperture: 0 };
const camCur = { pos: new THREE.Vector3(), target: new THREE.Vector3(), fov: num(cfg.camera.fov, 30), focus: 4, aperture: 0 };
const camAnim = { from: null, t: 1, dur: 1.4, start: 0 }; // 進み具合は実際の時間で（描く速さが遅くても同じ時間で終わる）
let camReady = false;

function setCamGoal(pos, target, fov, { smooth = false, focus = 4, aperture = 0 } = {}) {
  if (smooth && camReady) {
    camAnim.from = { pos: camCur.pos.clone(), target: camCur.target.clone(), fov: camCur.fov, focus: camCur.focus, aperture: camCur.aperture };
    camAnim.t = 0;
    camAnim.dur = 1.5;
    camAnim.start = performance.now();
  } else {
    camAnim.from = null;
    camAnim.t = 1;
  }
  camGoal.pos.copy(pos);
  camGoal.target.copy(target);
  camGoal.fov = fov;
  camGoal.focus = focus;
  camGoal.aperture = aperture;
  if (!camAnim.from) {
    camCur.pos.copy(pos);
    camCur.target.copy(target);
    camCur.fov = fov;
    camCur.focus = focus;
    camCur.aperture = aperture;
  }
  camReady = true;
  if (controls) {
    camera.position.copy(pos);
    camera.fov = fov;
    camera.updateProjectionMatrix();
    controls.target.copy(target);
    controls.update();
  }
  if (!camAnim.from || DEBUG) placeCamera(0);
}

function frameCamera(smooth = false) {
  if (!vrm) {
    const dist = {face:.94,bust:1.32,upper:1.56,knee:1.88,full:2.12}[cfg.shot] || 1.32;
    const aspect = Math.min(1,camera.aspect*1.24);
    setCamGoal(new THREE.Vector3(0,1.35,dist/aspect),new THREE.Vector3(0,1.35,0),30,{smooth});
    return;
  }
  const man = cfg.camera.manual;
  if (man && Array.isArray(man.position) && Array.isArray(man.target)) {
    setCamGoal(new THREE.Vector3().fromArray(man.position), new THREE.Vector3().fromArray(man.target), num(cfg.camera.fov, 30), { smooth });
    return;
  }
  vrm.scene.updateMatrixWorld(true);
  const headNode = vrm.humanoid.getRawBoneNode('head');
  const hipsNode = vrm.humanoid.getRawBoneNode('hips');
  if (!headNode || !hipsNode) return;
  const head = headNode.getWorldPosition(new THREE.Vector3());
  const hips = hipsNode.getWorldPosition(new THREE.Vector3());
  // 立っているときは、体を動かす前の姿勢（AvatarRig が覚えている立ち姿）で構図を決める（動いても構図がゆれないように）
  if (standIK) {
    head.copy(standIK.rig.rest.head);
    hips.copy(standIK.rig.rest.hips);
  }
  const u = Math.max(0.15, head.y - hips.y); // 頭〜腰の長さを基準にする（等身が違っても同じ構図に）
  const rect = sit ? stage?.seatRect?.() : null;
  if (rect) {
    frameSeated(head, hips, u, rect, smooth);
    return;
  }
  const rc = stage?.standing ? stage.roomCamera() : null;
  if (rc) {
    frameRoom(head, hips, u, rc, smooth);
    return;
  }
  const hy = head.y;
  let top = hy + u * 0.62; // 頭頂＋髪のボリューム＋少し余白
  let bottom;
  switch (cfg.shot) {
    case 'face':
      top = hy + u * 0.64;
      bottom = head.y - u * 0.3;
      break;
    case 'upper':
      bottom = hips.y - u * 0.12;
      break;
    case 'knee': // ひざ上（背景もよく見える）
      bottom = hips.y - u * 0.85;
      break;
    case 'full':
      bottom = Math.min(0, hips.y - u * 1.9) - u * 0.08;
      break;
    default: // bust
      bottom = head.y - u * 0.8;
  }
  const fov = num(cfg.camera.fov, 30);
  let height = (top - bottom) / Math.max(0.1, num(cfg.camera.zoom, 1));
  const cy = (top + bottom) / 2 - num(cfg.camera.offset_y, 0) * height;
  const cx = head.x - num(cfg.camera.offset_x, 0) * height * camera.aspect;
  const dist = height / 2 / Math.tan(THREE.MathUtils.degToRad(fov) / 2);
  setCamGoal(new THREE.Vector3(cx, cy, head.z + dist), new THREE.Vector3(cx, cy, head.z), fov, { smooth, focus: dist });
}

// 座っているとき: 絵の椅子に合わせた構図。絵の外が映らないように、カメラが動ける範囲を絵の中にとどめる
function frameSeated(head, hips, u, rect, smooth) {
  const footY = Math.min(
    ...['leftFoot', 'rightFoot'].map((n) => vrm.humanoid.getRawBoneNode(n)?.getWorldPosition(new THREE.Vector3()).y ?? hips.y - u),
  );
  let top = head.y + u * 0.62;
  let bottom;
  switch (cfg.shot) {
    case 'face':
      top = head.y + u * 0.55;
      bottom = head.y - u * 0.3;
      break;
    case 'bust':
      bottom = head.y - u * 0.8;
      break;
    case 'upper': // ひざまで
      bottom = hips.y - u * 0.35;
      break;
    case 'full': // 絵のほぼ全体
      top = rect.top;
      bottom = rect.bottom;
      break;
    default: // knee: 玉座のてっぺんから足先（くつ）まで
      top = head.y + u * 1.1;
      bottom = footY - u * 0.55; // 足首の骨より下に、くつの厚みとつま先のぶん
  }
  const asp = camera.aspect;
  const fov = num(cfg.camera.fov, 30);
  let height = (top - bottom) / Math.max(0.1, num(cfg.camera.zoom, 1));
  const mg = (h) => h * 0.03; // カメラのゆれのぶんの余白
  height = Math.min(height, (rect.h - 2 * mg(height)) * 0.999, (rect.w - 2 * mg(height)) / asp);
  let cy = (top + bottom) / 2 - num(cfg.camera.offset_y, 0) * height;
  let cx = head.x - num(cfg.camera.offset_x, 0) * height * asp;
  const m = mg(height);
  cy = THREE.MathUtils.clamp(cy, rect.bottom + height / 2 + m, rect.top - height / 2 - m);
  cx = THREE.MathUtils.clamp(cx, rect.left + (height * asp) / 2 + m, rect.right - (height * asp) / 2 - m);
  const dist = height / 2 / Math.tan(THREE.MathUtils.degToRad(fov) / 2);
  setCamGoal(new THREE.Vector3(cx, cy, rect.z + dist), new THREE.Vector3(cx, cy, rect.z), fov, { smooth });
}

// 立っているとき（背景が立体）: 元の絵のカメラから、キャラへ近づいて撮る。
// 全身は元の絵とまったく同じ見え方。寄るほどカメラを胸の高さへ上げて、うしろをぼかす
const ROOM_SHOTS = {
  knee: { k: 0.3, h: 0.5, ap: 1.2 },
  upper: { k: 0.47, h: 0.85, ap: 2.6 },
  bust: { k: 0.55, h: 0.95, ap: 3.6 },
  face: { k: 0.62, h: 1.0, ap: 4.6 },
};
function frameRoom(head, hips, u, rc, smooth) {
  const asp = camera.aspect;
  // 画面の縦横比が絵とちがうときも、絵の外が映らない画角
  const coverFov = (fov) => {
    const t = Math.tan(THREE.MathUtils.degToRad(fov) / 2) * Math.min(1, rc.aspect / asp);
    return THREE.MathUtils.radToDeg(2 * Math.atan(t));
  };
  const chest = new THREE.Vector3(head.x, (head.y + hips.y) / 2, head.z);
  const shot = ROOM_SHOTS[cfg.shot] ? cfg.shot : 'full';
  if (shot === 'full') {
    const dir = new THREE.Vector3(0, Math.sin(rc.pitch), -Math.cos(rc.pitch));
    const fov = coverFov(rc.fov) * 0.955 / Math.max(1, num(cfg.camera.zoom, 1)); // ゆれても絵のふちが見えないように少しだけ寄る
    setCamGoal(rc.pos, rc.pos.clone().addScaledVector(dir, 5 * rc.scale), fov, { smooth, focus: rc.pos.distanceTo(chest), aperture: 0 });
    return;
  }
  const S = ROOM_SHOTS[shot];
  const hy = head.y;
  let top = hy + u * 0.9; // 角・王冠・髪のぶん、頭の上を広めに
  let bottom;
  if (shot === 'knee') bottom = hips.y - u * 0.85;
  else if (shot === 'upper') bottom = hips.y - u * 0.12;
  else if (shot === 'bust') bottom = head.y - u * 0.8;
  else {
    top = hy + u * 0.75;
    bottom = head.y - u * 0.3;
  }
  let height = (top - bottom) / Math.max(0.1, num(cfg.camera.zoom, 1));
  const cy = (top + bottom) / 2 - num(cfg.camera.offset_y, 0) * height;
  const cx = head.x - num(cfg.camera.offset_x, 0) * height * asp;
  const tgt = new THREE.Vector3(cx, cy, head.z);
  const pos = rc.pos.clone().lerp(new THREE.Vector3(tgt.x, rc.pos.y, tgt.z), S.k);
  pos.y = THREE.MathUtils.lerp(rc.pos.y, cy, S.h);
  const dist = pos.distanceTo(tgt);
  const fov = THREE.MathUtils.radToDeg(2 * Math.atan(height / 2 / dist));
  setCamGoal(pos, tgt, fov, { smooth, focus: dist, aperture: S.ap });
}

// 毎コマ: ショットの切り替え（なめらかに）と、スタジオのゆれ
const _right = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const easeIO = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
function placeCamera(t, dt = 0) {
  if (!camReady) return;
  if (camAnim.from) {
    camAnim.t = Math.min(1, (performance.now() - camAnim.start) / 1000 / camAnim.dur);
    const k = easeIO(camAnim.t);
    const a = camAnim.from;
    camCur.pos.lerpVectors(a.pos, camGoal.pos, k);
    camCur.target.lerpVectors(a.target, camGoal.target, k);
    camCur.fov = THREE.MathUtils.lerp(a.fov, camGoal.fov, k);
    camCur.focus = THREE.MathUtils.lerp(a.focus, camGoal.focus, k);
    camCur.aperture = THREE.MathUtils.lerp(a.aperture, camGoal.aperture, k);
    if (camAnim.t >= 1) camAnim.from = null;
  }
  if (DEBUG) return; // 調整モードはマウスで動かす
  if (Math.abs(camera.fov - camCur.fov) > 1e-4) {
    camera.fov = camCur.fov;
    camera.updateProjectionMatrix();
  }
  const room = !!stage?.standing && !sit;
  const m = stage ? num(cfg.stage.camera_motion, 1) * (sit ? 0.35 : 1) : 0; // 座っているときは絵の外が映らないように小さく
  camera.position.copy(camCur.pos);
  if (m > 0) {
    const dist = Math.min(camCur.pos.distanceTo(camCur.target), room ? 4 * (stage.scale || 1) : 1e9);
    _right.subVectors(camCur.pos, camCur.target).cross(_up).normalize();
    const side = room ? 0.022 : 0.035;
    camera.position
      .addScaledVector(_right, Math.sin(t * 0.13) * side * dist * m)
      .addScaledVector(_up, Math.sin(t * 0.09 + 1) * 0.01 * dist * m);
  }
  camera.lookAt(camCur.target);
  stage?.setFocus?.(camCur.focus, room ? camCur.aperture : 0);
}

// 画面のトリミング（拡大して、見せる範囲を選ぶ）。3D を描く範囲そのものを変えるので、拡大してもぼやけない
const crop = { zoom: 1, x: 0, y: 0 };
function applyCrop() {
  const z = Math.max(1, num(crop.zoom, 1));
  if (z <= 1.0001) {
    if (camera.view?.enabled) camera.clearViewOffset();
    return;
  }
  const w = 1 / z;
  const x = THREE.MathUtils.clamp(num(crop.x, 0), -1, 1);
  const y = THREE.MathUtils.clamp(num(crop.y, 0), -1, 1);
  camera.setViewOffset(1, 1, ((1 - w) / 2) * (1 + x), ((1 - w) / 2) * (1 - y), w, w);
}

// 操作パネルからのカメラの指示（ショット・トリミング・ゆれ・立つ/座る）
let cameraSeen = false;
function onCameraMessage(msg) {
  const first = !cameraSeen;
  cameraSeen = true;
  let reframe = false;
  if (msg.shot && msg.shot !== cfg.shot) {
    cfg.shot = msg.shot;
    reframe = true;
  }
  if (msg.motion !== undefined && msg.motion !== null) cfg.stage.camera_motion = num(msg.motion, 1);
  if (msg.crop) {
    Object.assign(crop, msg.crop);
    applyCrop();
  }
  if (msg.pose === 'sit' || msg.pose === 'stand') {
    const want = msg.pose === 'sit';
    if (want !== (cfg.stage.sit !== false)) {
      cfg.stage.sit = want;
        updatePosture();
        reframe = true;
    }
  }
  if (reframe) frameCamera(!first);
}

window.addEventListener('resize', () => {
  if (FIXED) {
    fitCanvas(renderer.domElement);
    return;
  }
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  fitPhoto();
  camera.updateProjectionMatrix();
  applyCrop();
  if (!DEBUG) frameCamera();
});

// ------------------------------------------------------------------ 表情
const EMO_TO_EXPR = { happy: 'happy', angry: 'angry', sad: 'sad', relaxed: 'relaxed', surprised: 'surprised', neutral: null };
const hasExpr = (name) => !!(name && vrm?.expressionManager?.getExpression(name));

const expr = {
  emotion: 'neutral',
  face: null,
  current: {},
  target: {},
  talkMul: 1,
  // emotion: 元になる感情（体の動きにも使う）/ face: モデルに追加した表情の名前（表情タグ）。あればそちらの顔にする
  set(emotion, strength = EMO_STRENGTH, face = null) {
    this.emotion = emotion || 'neutral';
    this.target = {};
    this.face = hasExpr(face) ? face : null;
    if (this.face) {
      this.target[this.face] = strength;
      return;
    }
    const map = cfg.expression_map || {};
    const name = Object.prototype.hasOwnProperty.call(map, this.emotion) ? map[this.emotion] : EMO_TO_EXPR[this.emotion];
    if (hasExpr(name)) this.target[name] = strength;
  },
  reset() {
    this.emotion = 'neutral';
    this.face = null;
    this.current = {};
    this.target = {};
  },
  update(dt) {
    const em = vrm.expressionManager;
    if (!em) return;
    // 喋っている間は感情の表情を少し弱めて、口の形と重なりすぎないようにする
    const talking = mainTalking() || dbg.mouth !== null;
    this.talkMul += ((talking ? 0.7 : 1) - this.talkMul) * (1 - Math.exp(-dt * 4));
    const k = 1 - Math.exp(-dt * 7);
    for (const n of new Set([...Object.keys(this.current), ...Object.keys(this.target)])) {
      const cur = this.current[n] ?? 0;
      // 0/1 で切り替わる表情（isBinary）は弱めると消えてしまうので、喋っている間も弱めない
      const binary = em.getExpression(n)?.isBinary;
      const tgt = (this.target[n] ?? 0) * (binary ? 1 : this.talkMul);
      const v = cur + (tgt - cur) * k;
      if (tgt === 0 && v < 0.002) {
        delete this.current[n];
        em.setValue(n, 0);
      } else {
        this.current[n] = v;
        em.setValue(n, v);
      }
    }
  },
};

// ------------------------------------------------------------------ 口パク
const VOWELS = ['aa', 'ih', 'ou', 'ee', 'oh'];
const VOWEL_WEIGHTS = { aa: 0.42, oh: 0.2, ih: 0.14, ee: 0.14, ou: 0.1 };
const mouth = { level: 0, vowel: 'aa', open: false, w: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 } };
let audioPlaying = false;
let fakeTalking = false;
const dbg = { mouth: null, vowel: null, talk: false }; // テスト用: 口の開きを固定する / 話しているふり
const mainTalking = () => audioPlaying || fakeTalking;

function pickVowel(prev) {
  for (let i = 0; i < 3; i++) {
    let r = Math.random();
    for (const v of VOWELS) {
      r -= VOWEL_WEIGHTS[v];
      if (r <= 0) {
        if (v !== prev || i === 2) return v;
        break;
      }
    }
  }
  return 'aa';
}

function updateMouth(t, dt) {
  let raw = 0;
  if (audioPlaying && analyser) {
    analyser.getFloatTimeDomainData(tdBuf);
    let sum = 0;
    for (let i = 0; i < tdBuf.length; i++) sum += tdBuf[i] * tdBuf[i];
    const rms = Math.sqrt(sum / tdBuf.length);
    // 母音で大きく、子音や息で小さく。開きすぎると不自然なので上限 0.9
    raw = Math.min(0.9, Math.max(0, (rms - 0.012) * 7 * LIP_GAIN));
  } else if (fakeTalking || dbg.talk) {
    // 音が無いとき（プレビュー等）は、それっぽく動かす
    raw = Math.max(0, 0.15 + 0.6 * Math.sin(t * 11 + Math.sin(t * 3.7) * 2)) * 0.9;
  }
  if (dbg.mouth !== null) raw = dbg.mouth;
  const rate = raw > mouth.level ? 32 : 14;
  mouth.level += (raw - mouth.level) * (1 - Math.exp(-dt * rate));
  if (!mouth.open && mouth.level > 0.2) {
    mouth.open = true;
    mouth.vowel = dbg.vowel || pickVowel(mouth.vowel);
  } else if (mouth.open && mouth.level < 0.08) {
    mouth.open = false;
  }
  const em = vrm.expressionManager;
  const k = 1 - Math.exp(-dt * 24);
  for (const v of VOWELS) {
    const tgt = v === mouth.vowel ? mouth.level : 0;
    mouth.w[v] += (tgt - mouth.w[v]) * k;
    if (em && hasExpr(v)) em.setValue(v, Math.min(1, mouth.w[v]));
  }
}

// ------------------------------------------------------------------ まばたき・目線
const blink = { next: 2 + Math.random() * 3, t: -1 };
function updateBlink(dt) {
  let w = 0;
  blink.next -= dt;
  if (blink.t < 0 && blink.next <= 0) blink.t = 0;
  if (blink.t >= 0) {
    blink.t += dt;
    const d = 0.16;
    w = blink.t < d / 2 ? blink.t / (d / 2) : Math.max(0, 1 - (blink.t - d / 2) / (d / 2));
    if (blink.t >= d) {
      blink.t = -1;
      blink.next = Math.random() < 0.15 ? 0.18 : 1.8 + Math.random() * 4.2; // たまに2連続
    }
  }
  if (hasExpr('blink')) vrm.expressionManager.setValue('blink', w);
}

const gaze = { timer: 0, target: new THREE.Vector3(), cur: new THREE.Vector3() };
function updateLook(dt) {
  gaze.timer -= dt;
  if (gaze.timer <= 0) {
    const talking = mainTalking();
    const spread = talking ? 0.04 : 0.1;
    gaze.target.set((Math.random() - 0.5) * spread * 2, (Math.random() - 0.5) * spread, 0);
    gaze.timer = talking ? 1.5 + Math.random() * 2 : 0.8 + Math.random() * 2.5;
  }
  gaze.cur.lerp(gaze.target, 1 - Math.exp(-dt * 12));
  lookTarget.position.copy(gaze.cur);
}

// ------------------------------------------------------------------ 待機モーション
const EMO_POSE = {
  neutral: { nx: 0, nz: 0, sx: 0 },
  happy: { nx: -0.02, nz: 0.07, sx: -0.02 },
  relaxed: { nx: 0.02, nz: -0.05, sx: 0 },
  sad: { nx: 0.13, nz: 0.03, sx: 0.05 },
  angry: { nx: 0.05, nz: 0, sx: 0.04 },
  surprised: { nx: -0.08, nz: 0, sx: -0.04 },
};
const pose = { nx: 0, nz: 0, sx: 0, nod: 0 };
const wave = (t, s) => Math.sin(t + s) * 0.5 + Math.sin(t * 2.3 + s * 1.7) * 0.3 + Math.sin(t * 0.37 + s * 0.3) * 0.2;
const ARM_DOWN = 1.3; // T ポーズから腕を下ろす角度（ラジアン）

// VRM0.x は正面の向きが VRM1.0 と逆なので、X・Z 回転の符号を反転する
let isVRM0 = false;
function setRot(bone, x, y, z) {
  if (!bone) return;
  if (isVRM0) bone.rotation.set(-x, y, -z);
  else bone.rotation.set(x, y, z);
}

function applyPose(t, dt) {
  const m = MOTION;
  const goal = EMO_POSE[expr.emotion] || EMO_POSE.neutral;
  const k = 1 - Math.exp(-dt * 4);
  pose.nx += (goal.nx - pose.nx) * k;
  pose.nz += (goal.nz - pose.nz) * k;
  pose.sx += (goal.sx - pose.sx) * k;
  pose.nod += (mouth.level * 0.07 - pose.nod) * (1 - Math.exp(-dt * 6));
  if (sit) {
    sitPose(t, dt);
    return;
  }
  if (standIK) {
    standPose(t, dt);
    return;
  }

  const breath = Math.sin(t * 1.6);
  setRot(rig.spine, pose.sx + breath * 0.008 * m, wave(t * 0.35, 1) * 0.03 * m, wave(t * 0.5, 2) * 0.015 * m);
  setRot(rig.chest, -breath * 0.012 * m, 0, 0);
  setRot(rig.neck, pose.nx * 0.5 + pose.nod * 0.5 + wave(t * 0.6, 3) * 0.02 * m, wave(t * 0.3, 4) * 0.06 * m, pose.nz * 0.4);
  setRot(rig.head, pose.nx * 0.5 + pose.nod * 0.5 + wave(t * 0.8, 5) * 0.015 * m, wave(t * 0.45, 6) * 0.04 * m, pose.nz * 0.6 + wave(t * 0.4, 7) * 0.02 * m);
  const armSway = breath * 0.012 * m;
  setRot(rig.leftUpperArm, 0, 0, -ARM_DOWN + armSway);
  setRot(rig.rightUpperArm, 0, 0, ARM_DOWN - armSway);
  setRot(rig.leftLowerArm, 0, -0.32, 0);
  setRot(rig.rightLowerArm, 0, 0.32, 0);
  setRot(rig.leftHand, 0, 0, 0.1);
  setRot(rig.rightHand, 0, 0, -0.1);
}

// ------------------------------------------------------------------ 立ちポーズ（自然に手足を動かす）
// IK つきの骨格で、重心の移動・腕のポーズ・話すときの身ぶり・まわりを見る動きをつける（idle.js）
let standIK = null; // 立っているあいだ { rig, idle }
function makeStand() {
  if (!vrm || cfg.idle_motion === 'simple') return null;
  try {
    const rig = new AvatarRig(vrm, isVRM0);
    return { rig, idle: createStandIdle(rig) };
  } catch (e) {
    console.warn('立ちポーズの骨格を作れませんでした（かんたんな動きにします）', e);
    return null;
  }
}
function standPose(t, dt) {
  const talking = mainTalking() || dbg.talk;
  const p = standIK.idle.update(t, dt, { talking, level: mouth.level, emotion: expr.emotion, motion: MOTION, nx: pose.nx, nz: pose.nz, sx: pose.sx, nod: pose.nod });
  standIK.rig.apply(p);
}
/** 座る / 立つ を、設定（玉座に座る）に合わせる */
function updatePosture() {
  if (!vrm) return;
  if (enterSit()) {
    standIK = null;
    stage?.setStanding?.(false);
  } else {
    if (!standIK) standIK = makeStand();
    stage?.setStanding?.(!!stage?.canStand);
  }
  applyPose(0, 0);
  vrm.update(0);
}

// ------------------------------------------------------------------ 座りポーズ（玉座の絵に座る）
// IK つきの骨格で、腰を座面に下ろし、右脚を上にして脚を組む。手はひじ掛けに置き、上の足先をゆらゆらさせる
let sit = null; // 座っているあいだだけ { rig, drop, back, ... }
const wantSit = () => !!stage?.canSit && cfg.stage.sit !== false;
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

function enterSit() {
  if (!vrm || !wantSit()) {
    if (sit) exitSit();
    return false;
  }
  const rig = new AvatarRig(vrm, isVRM0); // 立った姿勢（T ポーズ）の骨の位置を覚える
  const R = rig.rest;
  const a = rig.leg.l.a;
  const b = rig.leg.l.b;
  const s = stage.scale || 1;
  const drop = a * 0.95; // 腰を下ろす量（腿の長さぶん）
  const back = a * 0.9; // 腰を後ろへ（足先はほぼ元の位置）
  const hipJ = R.leftUpperLeg.clone().add(R.rightUpperLeg).multiplyScalar(0.5);
  // 座面 = 脚の付け根の少し下（腿の厚みのぶん）
  const seatPt = new THREE.Vector3(R.hips.x, hipJ.y - drop - 0.07 * s, hipJ.z - back);
  stage.placeSeat(seatPt, s);
  stage.setSeated(true);
  sit = { rig, a, b, s, drop, back, anchors: stage.seatAnchors() };
  return true;
}

function exitSit() {
  sit = null;
  stage?.setSeated(false);
  vrm?.humanoid?.resetNormalizedPose();
}

/** ワールドの点を、AvatarRig の手の目標（両肩の中心が原点・胸の向き・腕の長さが単位・外側が +）に直す */
function handTarget(rig, world, side, hipOff, lean) {
  const R = rig.rest;
  const q = _q.setFromEuler(_e.set(lean, 0, 0));
  const origin = rig.shoulderMid.clone().sub(R.hips).applyQuaternion(q).add(R.hips).add(hipOff);
  const v = world.clone().sub(origin).applyQuaternion(q.clone().invert()).multiplyScalar(1 / rig.L);
  return [v.x * side, v.y, v.z];
}

function sitPose(t, dt) {
  const { rig, a, b, s } = sit;
  const R = rig.rest;
  const Lg = rig.Lg;
  const m = MOTION;
  const breath = Math.sin(t * 1.6);
  const talking = mainTalking();
  const hipRot = [-0.07, 0, 0]; // 背もたれに少しもたれる
  const spine = [pose.sx + 0.03 + breath * 0.008 * m, wave(t * 0.35, 1) * 0.025 * m, wave(t * 0.5, 2) * 0.012 * m];
  const chest = [-breath * 0.012 * m, 0, 0];
  const lean = hipRot[0] + spine[0] + chest[0];
  const hipOff = new THREE.Vector3(0, -sit.drop, -sit.back);

  // 手: ひじ掛けの上（無ければひざの上）
  const hand = (k, side) => {
    const w = sit.anchors?.arms?.[k === 'l' ? 1 : 0]; // キャラの左手 = 画面の右のひじ掛け
    if (w) {
      const tgt = w.clone();
      tgt.y += 0.035 * s + breath * 0.003 * s; // 手のひらの厚みぶん上
      tgt.z += 0.16 * s; // ひじ掛けの前のほう（前腕が前へのびる）
      return handTarget(rig, tgt, side, hipOff, lean);
    }
    return [0.1, -0.72, 0.5];
  };

  // 脚: 右脚を上にして組む（下の左脚は腿がほぼ水平・すねは下へ。上の右脚はひざを左ひざに乗せ、足先をゆらゆら）
  const hjL = R.leftUpperLeg.clone().add(hipOff);
  const hjR = R.rightUpperLeg.clone().add(hipOff);
  const kneeL = hjL.clone().add(new THREE.Vector3(0.01 * s, -0.04 * a, 0.97 * a));
  const footL = kneeL.clone().add(new THREE.Vector3(-0.07 * s, -0.95 * b, 0.24 * b)); // 下の脚のすねは少し右へ
  const kneeR = kneeL.clone().add(new THREE.Vector3(-0.02 * s, 0.13 * s, 0.01 * s));
  const kick = (talking ? 0.04 : 0.1) * m * Math.sin(t * 1.9) + 0.02 * Math.sin(t * 0.6);
  const ang = 0.45 + kick; // 上の脚のすねは前へ傾けて、下の脚と交差させる（足先は左へ）
  const footR = kneeR.clone().add(new THREE.Vector3(0.17 * s, -b * Math.cos(ang), b * Math.sin(ang)));
  const legFV = (foot, foot0, yaw, pitch) => [0, (foot.y - foot0.y) / Lg, (foot.z - foot0.z) / Lg, yaw, pitch];
  // AvatarRig の足の横位置は「外側が +」なので、左右で符号を変える
  const fvL = legFV(footL, R.leftFoot, -0.05, 0.5);
  fvL[0] = (footL.x - R.leftFoot.x) / Lg;
  const fvR = legFV(footR, R.rightFoot, 0.25, 0.75);
  fvR[0] = -(footR.x - R.rightFoot.x) / Lg;
  // ひざの向き = 付け根と足先を結ぶ線から、ひざへ向かう向き
  const kpole = (hj, knee, foot) => {
    const mid = hj.clone().add(foot).multiplyScalar(0.5);
    const d = knee.clone().sub(mid).normalize();
    return [d.x, d.y, d.z];
  };

  const p = {
    hip: [hipOff.x / Lg, hipOff.y / Lg, hipOff.z / Lg],
    hipRot,
    spine,
    chest,
    neck: [pose.nx * 0.5 + pose.nod * 0.5 + 0.04 + wave(t * 0.6, 3) * 0.02 * m, wave(t * 0.3, 4) * 0.06 * m, pose.nz * 0.4],
    head: [pose.nx * 0.5 + pose.nod * 0.5 + wave(t * 0.8, 5) * 0.015 * m, wave(t * 0.45, 6) * 0.04 * m, pose.nz * 0.6 + wave(t * 0.4, 7) * 0.02 * m],
    lh: hand('l', 1),
    rh: hand('r', -1),
    lpole: POLE.DEF,
    rpole: POLE.DEF,
    lpalm: PALM.DOWN,
    rpalm: PALM.DOWN,
    lwrist: [0, 0, 0],
    rwrist: [0, 0, 0],
    lfing: FING.SOFT,
    rfing: FING.SOFT,
    lf: fvL,
    rf: fvR,
    lkpole: kpole(hjL, kneeL, footL),
    rkpole: kpole(hjR, kneeR, footR),
    facing: 0,
  };
  rig.apply(p);
}

// ------------------------------------------------------------------ 音声再生
let actx = null;
let analyser = null;
let tdBuf = null;

// 音のまとめ役: 声・BGM → master → 手元のスピーカー（monitor）と、配信（streamDest）
let master = null;
let monitor = null;
let streamDest = null;
function ensureAudio() {
  if (actx) return actx;
  const AC = window.AudioContext || window.webkitAudioContext;
  actx = new AC();
  master = actx.createGain();
  monitor = actx.createGain();
  monitor.gain.value = OUT && !outPrefs.monitor ? 0 : 1;
  master.connect(monitor);
  monitor.connect(actx.destination);
  analyser = actx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.2;
  tdBuf = new Float32Array(analyser.fftSize);
  const gain = actx.createGain();
  gain.gain.value = VOLUME;
  analyser.connect(gain);
  gain.connect(master);
  return actx;
}
function audioStreamForOutput() {
  ensureAudio();
  if (!streamDest) {
    streamDest = actx.createMediaStreamDestination();
    master.connect(streamDest);
  }
  return streamDest.stream;
}

function audioReady() {
  return AUDIO && actx && actx.state === 'running';
}

async function unlockAudio() {
  if (!AUDIO) return;
  ensureAudio();
  try {
    await actx.resume();
  } catch (e) {
    /* noop */
  }
  if (actx.state === 'running') showNotice(null);
}

if (AUDIO) {
  ensureAudio();
  actx.resume().catch(() => {});
  setTimeout(() => {
    if (actx.state !== 'running') {
      showNotice('クリックすると音声が有効になります<br><small>（OBS のブラウザソースでは自動で有効になります）</small>', true);
    }
  }, 600);
  ui.notice.addEventListener('click', unlockAudio);
  window.addEventListener('pointerdown', unlockAudio);
  window.addEventListener('keydown', unlockAudio);
}

const player = { queue: [], current: null, source: null, hideTimer: null };
let turnOpen = false;
let emotionTimer = null;
let commentTimer = null;

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

function enqueueSpeak(msg) {
  const item = { msg, audio: null, resolve: null, timer: null };
  if (AUDIO && msg.url) {
    // 取得・デコードが固まっても再生キューが止まらないようにタイムアウトをつける
    item.audio = withTimeout(
      fetch(msg.url)
        .then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.arrayBuffer();
        })
        .then((ab) => ensureAudio().decodeAudioData(ab)),
      10000,
    );
    item.audio.catch(() => {});
  }
  player.queue.push(item);
  if (!player.current) playNext();
}

async function playNext() {
  const item = player.queue.shift();
  if (!item) {
    player.current = null;
    if (!turnOpen) finishTurn();
    return;
  }
  player.current = item;
  const { msg } = item;
  clearTimeout(player.hideTimer);
  clearTimeout(emotionTimer);
  window.spokenGesture=cfg.gesture===false ? "" : /こんにちは|ようこそ|またね|おはよう/.test(msg.text)?"welcome":/ありがとう|嬉し|やった/.test(msg.text)?"delight":/どうぞ|こちら|紹介/.test(msg.text)?"offer":/[！!]/.test(msg.text)?"accent":"";
  showSubtitle(msg.text);
  expr.set(msg.emotion || 'neutral', EMO_STRENGTH, msg.face);
  send({ type: 'started', id: msg.id });

  // 親ページ（操作パネル）での操作で再生が許可されている場合があるので、止まっていたら再開を試す
  if (AUDIO && actx && actx.state !== 'running') {
    try {
      await withTimeout(actx.resume(), 300);
    } catch (e) {
      /* noop */
    }
    if (actx.state === 'running') showNotice(null);
  }
  let buffer = null;
  if (item.audio && audioReady()) {
    try {
      buffer = await item.audio;
    } catch (e) {
      console.warn('音声の取得に失敗しました', e);
    }
  }
  if (player.current !== item) return; // 途中でスキップされた

  if (buffer) {
    const src = actx.createBufferSource();
    await new Promise((resolve) => {
      src.buffer = buffer;
      src.connect(analyser);
      src.onended = resolve;
      item.resolve = resolve;
      // onended が来ない場合（コンテキスト停止など）の保険
      item.timer = setTimeout(resolve, (buffer.duration + 2) * 1000);
      player.source = src;
      audioPlaying = true;
      src.start();
    });
    clearTimeout(item.timer);
    if (player.source === src) {
      player.source = null;
      audioPlaying = false;
    }
  } else {
    fakeTalking = true;
    await new Promise((resolve) => {
      item.resolve = resolve;
      item.timer = setTimeout(resolve, Math.max(0.3, num(msg.duration, 2)) * 1000);
    });
    if (player.current === item) fakeTalking = false;
  }
  if (player.current !== item) return;
  send({ type: 'ended', id: msg.id });
  playNext();
}

function stopAll() {
  player.queue = [];
  const cur = player.current;
  player.current = null;
  if (player.source) {
    try {
      player.source.onended = null;
      player.source.stop();
    } catch (e) {
      /* noop */
    }
    player.source = null;
  }
  audioPlaying = false;
  fakeTalking = false;
  if (cur) {
    clearTimeout(cur.timer);
    cur.resolve?.();
  }
}

// ------------------------------------------------------------------ 字幕・コメント表示
function showSubtitle(text) {
  if (!cfg.subtitles) return;
  clearTimeout(player.hideTimer);
  ui.subtitle.textContent = text;
  ui.subtitle.classList.add('show');
}

function showThinking() {
  if (!cfg.subtitles || player.current) return;
  clearTimeout(player.hideTimer);
  ui.subtitle.innerHTML = '<span class="dots"><span>・</span><span>・</span><span>・</span></span>';
  ui.subtitle.classList.add('show');
}

function hideSubtitle(delay) {
  clearTimeout(player.hideTimer);
  player.hideTimer = setTimeout(() => ui.subtitle.classList.remove('show'), delay);
}

function showComments(list) {
  clearTimeout(commentTimer);
  if (!cfg.show_comment || !list || !list.length) {
    ui.comment.classList.remove('show');
    return;
  }
  ui.comment.innerHTML = list
    .map(
      (c) =>
        `<div class="item"><div class="who">${esc(c.author)}${c.amount ? `<span class="amount">${esc(c.amount)}</span>` : ''}${c.platform === 'dummy' ? '<span class="tag">ダミー</span>' : ''}</div><div class="text">${esc(c.text)}</div></div>`,
    )
    .join('');
  ui.comment.classList.add('show');
}

function finishTurn() {
  hideSubtitle(1500);
  clearTimeout(commentTimer);
  commentTimer = setTimeout(() => ui.comment.classList.remove('show'), 2500);
  clearTimeout(emotionTimer);
  emotionTimer = setTimeout(() => {
    expr.set('neutral');
  }, EMO_HOLD * 1000);
}

// ------------------------------------------------------------------ サーバーとの通信
let ws = null;
let bootId = null; // つないだアプリの起動の印
function send(m) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
}

function handle(msg) {
  switch (msg.type) {
    case 'hello':
      // アプリが起動し直していたら（モデルやプログラムが新しくなっているかもしれないので）読み込み直す
      if (bootId && msg.boot !== bootId && !output?.capturing) location.reload();
      bootId = msg.boot;
      break;
    case 'turn_start':
      turnOpen = true;
      if (msg.kind === 'reply') showComments(msg.comments);
      else showComments(null);
      break;
    case 'state':
      if (msg.state === 'thinking') showThinking();
      break;
    case 'speak':
      enqueueSpeak(msg);
      break;
    case 'drop': {
      // まだ話していない文を取りやめる（雑談の途中でコメントが来たとき）。いま話している文は最後まで
      const ids = new Set(msg.ids || []);
      const keep = [];
      for (const it of player.queue) {
        if (ids.has(it.msg.id)) send({ type: 'ended', id: it.msg.id });
        else keep.push(it);
      }
      player.queue = keep;
      break;
    }
    case 'turn_end':
      turnOpen = false;
      if (!player.current && !player.queue.length) finishTurn();
      break;
    case 'stop':
      stopAll();
      turnOpen = false;
      finishTurn();
      hideSubtitle(0);
      break;
    case 'emotion':
      clearTimeout(emotionTimer);
      expr.set(msg.emotion, EMO_STRENGTH, msg.face);
      emotionTimer = setTimeout(() => {
        expr.set('neutral');
      }, 3000);
      break;
    case 'vmc':
      vmc.onMessage(msg);
      break;
    case 'reload':
      if (!output?.capturing) location.reload();
      break;
    case 'scene':
      if (scenes) {
        scenes.set({ ...msg, initial: !sceneSeen });
        sceneSeen = true;
      }
      break;
    case 'bgm':
      bgm?.set(msg);
      break;
    case 'stage':
      if (!params.has('stage')) switchStudio(msg.stage);
      break;
    case 'camera':
      onCameraMessage(msg);
      break;
    case 'texts':
      texts?.set(msg.items || []);
      break;
    case 'stream':
      if (OUT) onStreamMessage(msg);
      break;
  }
}

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws/avatar?audio=${AUDIO ? 1 : 0}${OUT ? '&out=1' : ''}`);
  ws.onopen = () => send({ type: 'ready', audio: AUDIO });
  ws.onmessage = (ev) => {
    try {
      handle(JSON.parse(ev.data));
    } catch (e) {
      console.error(e);
    }
  };
  ws.onclose = () => setTimeout(connect, 2000);
}
connect();

// ------------------------------------------------------------------ VRM のドラッグ＆ドロップ（お試し用）
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  ui.drop.classList.add('show');
});
window.addEventListener('dragleave', () => ui.drop.classList.remove('show'));
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  ui.drop.classList.remove('show');
  const file = e.dataTransfer?.files?.[0];
  if (file) await loadVRM(await file.arrayBuffer());
});

// ------------------------------------------------------------------ 調整モード
if (DEBUG) {
  const fmt = (v) => `[${v.toArray().map((n) => n.toFixed(3)).join(', ')}]`;
  $('debug-copy').addEventListener('click', async () => {
    const text = `  camera:\n    manual:\n      position: ${fmt(camera.position)}\n      target: ${fmt(controls.target)}\n`;
    try {
      await navigator.clipboard.writeText(text);
      $('debug-copy').textContent = 'コピーしました';
    } catch (e) {
      $('debug-copy').textContent = '下の文字を選択してコピー';
    }
  });
  const trial = document.createElement('button');
  $('debug-reset').after(trial);
  function setTrial(value) {
    dbg.talk = value;
    trial.textContent = value ? '身振りを停止' : '身振りを試す';
    trial.setAttribute('aria-pressed', String(value));
  }
  setTrial(params.get('gesture') === '1');
  trial.onclick = () => setTrial(!dbg.talk);
  $('debug-reset').addEventListener('click', () => {
    cfg.camera.manual = null;
    frameCamera();
    placeCamera(0);
  });
  setInterval(() => {
    $('debug-cam').textContent = `position: ${fmt(camera.position)}\ntarget:   ${fmt(controls.target)}`;
  }, 300);
}

// ------------------------------------------------------------------ 起動
const guide = !cfg.vrm_url ? createGuide(scene) : null;
switchStudio(cfg.stage);
if (cfg.vrm_url) {
  loadVRM(cfg.vrm_url);
}

// ------------------------------------------------------------------ シーン（まもなく開始・休憩中・おわり）・BGM・配信画面
const themeCache = { key: '', theme: null };
function theme2d() {
  const preset = stage ? cfg.stage.preset : 'none';
  const a = stage?.theme.accent || '#ff6fa8';
  const b = stage?.theme.accent2 || '#29e0ff';
  const key = `${preset}|${a}|${b}`;
  if (themeCache.key !== key) {
    themeCache.key = key;
    themeCache.theme = makeTheme(preset, a, b);
  }
  return themeCache.theme;
}

// 待機・休憩の画面ではキャラを隠す（玉座は空席になる）
let actorVisible = true;
let sceneSeen = false;
let scenes = null;
{
  const sc = document.createElement('canvas');
  sc.id = 'scene-canvas';
  document.body.insertBefore(sc, ui.notice);
  scenes = createScenes({
    canvas: sc,
    getTheme: theme2d,
    viewSize,
    styleCanvas: fitCanvas,
    getBGM: () => bgm?.track || null,
    onAvatarVisible(v) {
      actorVisible = v;
      stage?.setActorVisible?.(v);
    },
  });
}

let texts = null;
{
  const tc = document.createElement('canvas');
  tc.id = 'text-canvas';
  document.body.insertBefore(tc, ui.notice);
  texts = createTexts({ canvas: tc, viewSize, styleCanvas: fitCanvas, getTheme: theme2d });
}

const bgm = AUDIO ? createBGM({ ensureAudio, getBus: () => master, send, isTalking: () => audioPlaying || fakeTalking, getScene: () => scenes?.target || 'live' }) : null;

// 配信画面（?out=1）
let output = null;
let streamStatus = null;
if (OUT) {
  output = createOutput({
    W: FIX_W,
    H: FIX_H,
    styleCanvas: fitCanvas,
    getTheme: theme2d,
    getLayers: () => ({ gl: renderer.domElement, scene: document.getElementById('scene-canvas'), sceneActive: scenes?.active, text: document.getElementById('text-canvas'), textActive: texts?.active }),
  });
  const badge = document.createElement('div');
  badge.id = 'out-badge';
  badge.innerHTML = '<span class="dot"></span><span class="txt">配信画面</span><button type="button" class="mon" title="このPCのスピーカーで音を聞く / 聞かない"></button><div class="hint">このウィンドウは閉じたり最小化したりしないでください（ほかのウィンドウの下になるのは大丈夫）</div>';
  document.body.append(badge);
  const mon = badge.querySelector('.mon');
  const setMon = () => {
    mon.textContent = outPrefs.monitor ? '🔊' : '🔇';
    if (monitor) monitor.gain.value = outPrefs.monitor ? 1 : 0;
  };
  mon.onclick = (e) => {
    e.stopPropagation();
    outPrefs.monitor = !outPrefs.monitor;
    try {
      localStorage.setItem('aituber-out-monitor', outPrefs.monitor ? '1' : '0');
    } catch (err) {
      /* noop */
    }
    setMon();
  };
  setMon();
  window.addEventListener('resize', () => fitCanvas(output.canvas));
}

async function onStreamMessage(msg) {
  if (!msg.action) {
    streamStatus = msg;
    return;
  }
  try {
    if (msg.action === 'start' || msg.action === 'restart') {
      ensureAudio();
      try {
        await actx.resume();
      } catch (e) {
        /* noop */
      }
      await output.start(msg, audioStreamForOutput());
    } else if (msg.action === 'stop') {
      output.stop();
    }
  } catch (e) {
    console.error(e);
    showNotice(`配信の映像を送れませんでした<br><code>${esc(e.message || e)}</code>`);
  }
}

const fmtTime = (s) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
let badgeTimer = 0;
function updateBadge() {
  const now = performance.now();
  if (now - badgeTimer < 250) return;
  badgeTimer = now;
  const b = document.getElementById('out-badge');
  if (!b) return;
  const st = streamStatus || {};
  const on = output.capturing && (st.state === 'live' || st.state === 'reconnecting' || st.state === 'starting');
  b.dataset.state = on ? st.state : 'idle';
  const what = st.mode === 'record' ? '録画中' : '配信中';
  let txt = '配信画面（待機中）';
  if (on && st.state === 'reconnecting') txt = `つなぎ直し中… ${st.error || ''}`;
  else if (on) txt = `${what} ${fmtTime(st.elapsed || 0)}${st.fps ? `・${st.fps}fps` : ''}${st.kbps ? `・${(st.kbps / 1000).toFixed(1)}Mbps` : ''}`;
  else if (actx && actx.state !== 'running') txt = '配信画面（クリックで音を有効に）';
  b.querySelector('.txt').textContent = txt;
}

const timer = new THREE.Timer();
let lastFrameAt = 0;
function tick() {
  requestAnimationFrame(tick);
  frame();
}
// 配信画面: ウィンドウが隠れて（最小化されて）ブラウザが描くのを止めても、タイマーで描きつづける（配信の映像が止まらないように）
if (OUT) {
  setInterval(() => {
    if (performance.now() - lastFrameAt > 150) frame();
  }, 1000 / 30);
}
function frame() {
  lastFrameAt = performance.now();
  timer.update(lastFrameAt); // rAF とタイマーの両方から呼ばれるので、時刻はいつも performance.now() でそろえる
  const dt = Math.min(timer.getDelta(), 0.1);
  const t = timer.getElapsed();
  bgm?.update(dt);
  if (guide) guide(t,actorVisible && !vrm,mainTalking());
  if (vrm) vrm.scene.visible = actorVisible;
  if (vrm) {
    if (vrm.lookAt && cfg.look_at_camera !== false) vrm.lookAt.target = lookTarget;
    applyPose(t, dt);
    vmc.apply(vrm, dt, isVRM0); // ハンドトラッキングの手・腕をのせる
    updateLook(dt);
    updateBlink(dt);
    expr.update(dt);
    updateMouth(t, dt);
    vrm.update(dt);
  }
  placeCamera(t, dt);
  if (stage) stage.update(t, dt, cfg.stage.reactive !== false ? Math.min(1, mouth.level * 1.3) : 0);
  if (controls) controls.update();
  renderer.render(scene, camera);
  afterRender(t, dt);
}

// 描いたあと: シーンの画面と、配信画面ならまとめた1枚
function afterRender(t, dt) {
  const sceneActive = scenes ? scenes.draw(t, dt) : false;
  texts?.draw(t);
  if (output) output.compose(t, sceneActive);
  if (OUT) updateBadge();
}
requestAnimationFrame(tick);

window.__avatar = { get vrm() { return vrm; }, vmc, expr, mouth, player, camera, frameCamera, loadVRM, cfg, get stage() { return stage; }, dbg, get sit() { return sit; }, get bgm() { return bgm; }, get scenes() { return scenes; }, get stand() { return standIK; }, onCameraMessage, get texts() { return texts; }, crop };

