import * as THREE from 'three';
const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const sstep = (t) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};
// ------------------------------------------------------------------ 手の形・向き
export const PALM = { IN: [-1, 0, 0.15], FWD: [0, 0.1, 1], DOWN: [0, -1, 0.2], UP: [0.1, 1, 0.3], BACK: [0, 0, -1], FACE: [-0.75, 0, -0.55] };
export const POLE = { DEF: [0.9, -0.6, -0.45], OUT: [1, -0.1, -0.25], DOWN: [0.4, -1, -0.2], UPOUT: [1, 0.25, -0.1], FRONT: [0.6, -0.5, 0.5] };
export const FING = {
  OPEN: [0.05, 0.05, 0.05, 0.08, 0.12],
  RELAX: [0.25, 0.22, 0.28, 0.34, 0.4],
  SOFT: [0.35, 0.45, 0.55, 0.6, 0.65],
  FIST: [0.75, 1, 1, 1, 1],
  CAT: [0.4, 0.95, 1.0, 1.0, 1.0],
  POINT: [0.7, 0, 1, 1, 1],
  PEACE: [0.75, 0, 0, 1, 1],
  HEART: [0.3, 0.55, 0.75, 0.85, 0.9],
};

/** 体の大きさに合わせた手の位置。sw: 肩幅の半分 fy: 首の付け根の高さ（どちらも腕の長さが単位） */
export function armSet(sw, fy) {
  return {
    HANG: [sw + 0.06, -0.93, 0.03],
    HANG_FWD: [sw + 0.02, -0.86, 0.28],
    HANG_BACK: [sw + 0.04, -0.88, -0.2],
    HIP: [sw + 0.03, -0.64, -0.06],
    BEHIND: [sw - 0.08, -0.66, -0.24],
    CLASP_LOW: [0.07, -0.76, 0.24],
    CLASP_CHEST: [0.06, -0.36, 0.3],
    CHEEK: [0.27, fy + 0.07, 0.15],
    CAT: [0.25, fy - 0.1, 0.34],
    CAT_UP: [0.29, fy + 0.08, 0.32],
    HEART: [0.06, -0.14, 0.46],
    HEART_PUSH: [0.06, -0.08, 0.6],
    HEART_BIG: [0.1, 1.0, -0.12],
    POINT: [sw - 0.02, 0.24, 0.9],
    KIRA: [sw + 0.2, fy + 0.16, 0.3],
    BUNNY: [0.18, fy + 0.45, 0.02],
    SHH: [0.05, fy - 0.05, 0.33],
    BECKON: [sw + 0.12, -0.05, 0.62],
    KISS: [0.05, fy - 0.06, 0.3],
    KISS_THROW: [sw + 0.12, 0.28, 0.92],
    WAVE: [sw + 0.16, fy + 0.04, 0.28],
    ROLL: [0.06, -0.22, 0.44],
    ROLL_HIGH: [0.06, fy + 0.35, 0.36],
    CLAP: [0.07, -0.3, 0.44],
    CLAP_OPEN: [0.3, -0.27, 0.4],
    CLAP_SIDE_OUT: [0.36, fy + 0.02, 0.3],
    CLAP_SIDE_IN: [-0.1, fy + 0.02, 0.36],
    OVER_CLAP: [0.12, 0.92, 0.22],
    OVER_OPEN: [0.38, 0.84, 0.18],
    V: [sw + 0.46, 0.8, 0.16],
    ONEGAI: [0.04, fy - 0.2, 0.26],
    REACH: [sw + 0.1, 0.06, 0.95],
    PEACE_EYE: [sw + 0.12, fy + 0.12, 0.26],
    WIDE: [sw + 0.6, 0.15, 0.2],
  };
}
// ------------------------------------------------------------------ 骨格（IK つき）
const PARENTS = {
  spine: ['hips'],
  chest: ['spine'],
  upperChest: ['chest'],
  neck: ['upperChest', 'chest', 'spine'],
  head: ['neck', 'upperChest', 'chest', 'spine'],
  leftShoulder: ['upperChest', 'chest', 'spine'],
  rightShoulder: ['upperChest', 'chest', 'spine'],
  leftUpperArm: ['leftShoulder', 'upperChest', 'chest', 'spine'],
  rightUpperArm: ['rightShoulder', 'upperChest', 'chest', 'spine'],
  leftLowerArm: ['leftUpperArm'],
  rightLowerArm: ['rightUpperArm'],
  leftHand: ['leftLowerArm'],
  rightHand: ['rightLowerArm'],
  leftUpperLeg: ['hips'],
  rightUpperLeg: ['hips'],
  leftLowerLeg: ['leftUpperLeg'],
  rightLowerLeg: ['rightUpperLeg'],
  leftFoot: ['leftLowerLeg'],
  rightFoot: ['rightLowerLeg'],
  leftToes: ['leftFoot'],
  rightToes: ['rightFoot'],
};
const FINGER_NAMES = ['Thumb', 'Index', 'Middle', 'Ring', 'Little'];
const FINGER_JOINTS = { Thumb: [['Metacarpal', 0.35], ['Proximal', 0.55], ['Distal', 0.7]], other: [['Proximal', 1.25], ['Intermediate', 1.45], ['Distal', 1.0]] };

const _v = () => new THREE.Vector3();
const AX = { X: new THREE.Vector3(1, 0, 0), Y: new THREE.Vector3(0, 1, 0), Z: new THREE.Vector3(0, 0, 1) };

export class AvatarRig {
  constructor(vrm, flip) {
    this.vrm = vrm;
    this.flip = flip;
    const h = vrm.humanoid;
    h.resetNormalizedPose();
    vrm.scene.updateMatrixWorld(true);
    this.n = {};
    this.rest = {};
    const names = ['hips', ...Object.keys(PARENTS)];
    for (const s of ['left', 'right']) {
      for (const f of FINGER_NAMES) {
        for (const [j] of f === 'Thumb' ? FINGER_JOINTS.Thumb : FINGER_JOINTS.other) names.push(`${s}${f}${j}`);
      }
    }
    for (const b of names) {
      const node = h.getNormalizedBoneNode(b);
      if (node) {
        this.n[b] = node;
        this.rest[b] = node.getWorldPosition(_v());
      }
    }
    this.par = {};
    this.off = {};
    for (const b of Object.keys(PARENTS)) {
      if (!this.n[b]) continue;
      this.par[b] = PARENTS[b].find((p) => this.n[p]) || 'hips';
      this.off[b] = this.rest[b].clone().sub(this.rest[this.par[b]]);
    }
    this.hips0 = this.n.hips.position.clone();
    const R = this.rest;
    const dist = (a, b) => (R[a] && R[b] ? R[a].distanceTo(R[b]) : 0);
    this.arm = {};
    this.leg = {};
    for (const [k, s, side] of [['l', 'left', 1], ['r', 'right', -1]]) {
      const a = dist(`${s}UpperArm`, `${s}LowerArm`);
      const b = dist(`${s}LowerArm`, `${s}Hand`);
      this.arm[k] = { up: `${s}UpperArm`, lo: `${s}LowerArm`, hand: `${s}Hand`, sh: this.n[`${s}Shoulder`] ? `${s}Shoulder` : null, side, a, b, ...this._restFrames(`${s}UpperArm`, `${s}LowerArm`, `${s}Hand`, AX.Z) };
      const la = dist(`${s}UpperLeg`, `${s}LowerLeg`);
      const lb = dist(`${s}LowerLeg`, `${s}Foot`);
      this.leg[k] = { up: `${s}UpperLeg`, lo: `${s}LowerLeg`, foot: `${s}Foot`, toes: this.n[`${s}Toes`] ? `${s}Toes` : null, side, a: la, b: lb, ...this._restFrames(`${s}UpperLeg`, `${s}LowerLeg`, `${s}Foot`, new THREE.Vector3(0, 0, -1)) };
    }
    this.L = this.arm.l.a + this.arm.l.b || 0.45;
    this.Lg = this.leg.l.a + this.leg.l.b || 0.75;
    this.shoulderMid = R.leftUpperArm.clone().add(R.rightUpperArm).multiplyScalar(0.5);
    this.SW = Math.abs(R.leftUpperArm.x - this.shoulderMid.x) / this.L;
    this.FY = ((R.neck || R.head).y - this.shoulderMid.y) / this.L; // 首の付け根の高さ
    this.frameBone = this.n.upperChest ? 'upperChest' : this.n.chest ? 'chest' : 'spine';
    this.headY = R.head.y;
    this.hipsY = R.hips.y;
    const u = Math.max(0.15, this.headY - this.hipsY);
    this.top = this.headY + u * 0.62;
    this.W = {};
    this.P = {};
    this.loc = {};
    this.headPos = new THREE.Vector3();
    // 作業用
    this._q = new THREE.Quaternion();
    this._q2 = new THREE.Quaternion();
    this._e = new THREE.Euler();
    this._m = new THREE.Matrix4();
  }

  _restFrames(up, lo, end, secHint) {
    const R = this.rest;
    if (!R[up] || !R[lo] || !R[end]) return {};
    const rU = R[lo].clone().sub(R[up]).normalize();
    const rL = R[end].clone().sub(R[lo]).normalize();
    const sU = secHint.clone().addScaledVector(rU, -secHint.dot(rU)).normalize();
    const sL = secHint.clone().addScaledVector(rL, -secHint.dot(rL)).normalize();
    return { invU: this._frame(rU, sU).invert(), invL: this._frame(rL, sL).invert() };
  }

  _frame(prim, sec, out = new THREE.Quaternion()) {
    const third = _v().crossVectors(prim, sec);
    const m = new THREE.Matrix4().makeBasis(prim, sec, third);
    return out.setFromRotationMatrix(m);
  }

  _euler(v, out = new THREE.Quaternion()) {
    return out.setFromEuler(this._e.set(v[0], v[1], v[2]));
  }

  _fk(b) {
    const p = this.par[b];
    if (!this.loc[b]) this.loc[b] = new THREE.Quaternion();
    this.W[b] = this.W[p].clone().multiply(this.loc[b]);
    this.P[b] = this.P[p].clone().add(this.off[b].clone().applyQuaternion(this.W[p]));
  }

  _pos(b) {
    // 自分の回転に関係なく決まる位置（関節の位置）
    const p = this.par[b];
    return this.P[p].clone().add(this.off[b].clone().applyQuaternion(this.W[p]));
  }

  /** 2本の骨の IK。S: 根元 T: 目標 pole: 関節を出す向き。戻り値: 上の骨・下の骨のワールド回転 */
  _ik(S, T, limb, pole) {
    const { a, b } = limb;
    const dv = T.clone().sub(S);
    let d = dv.length();
    const dirT = d > 1e-6 ? dv.multiplyScalar(1 / d) : new THREE.Vector3(0, -1, 0);
    d = clamp(d, 0.08 * (a + b), 0.9995 * (a + b));
    const cosA = clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
    const A = Math.acos(cosA);
    const pn = pole.clone().addScaledVector(dirT, -pole.dot(dirT));
    if (pn.lengthSq() < 1e-8) pn.set(0, 0, 1).addScaledVector(dirT, -dirT.z);
    pn.normalize();
    const u = dirT.clone().multiplyScalar(cosA).addScaledVector(pn, Math.sin(A));
    const f = dirT.clone().multiplyScalar(Math.sin(A)).addScaledVector(pn, -cosA);
    const E = S.clone().addScaledVector(u, a);
    const l = S.clone().addScaledVector(dirT, d).sub(E).normalize();
    const h = _v().crossVectors(u, f).normalize();
    const fl = _v().crossVectors(h, l).normalize();
    const Wu = this._frame(u, f).multiply(limb.invU);
    const Wl = this._frame(l, fl).multiply(limb.invL);
    return { Wu, Wl, l };
  }

  /** 姿勢 p をモデルに反映する。look: 顔をカメラへ向ける量など */
  apply(p, extra = {}) {
    const { W, P, loc, L, Lg } = this;
    const qFace = new THREE.Quaternion().setFromAxisAngle(AX.Y, p.facing);

    // 腰
    loc.hips = qFace.clone().multiply(this._euler(p.hipRot));
    W.hips = loc.hips.clone();
    const hipOff = new THREE.Vector3(p.hip[0] * Lg, p.hip[1] * Lg, p.hip[2] * Lg).applyQuaternion(qFace);
    P.hips = this.rest.hips.clone().add(hipOff);

    // 背骨〜頭
    const chestSplit = this.n.upperChest ? 0.5 : 1;
    const set = (b, v, k = 1) => {
      if (this.n[b]) loc[b] = this._euler([v[0] * k, v[1] * k, v[2] * k]);
    };
    set('spine', p.spine);
    set('chest', p.chest, chestSplit);
    set('upperChest', p.chest, 0.5);
    const look = extra.look || [0, 0];
    const neckV = [p.neck[0] + look[1] * 0.4, p.neck[1] + look[0] * 0.4, p.neck[2]];
    const headV = [p.head[0] + look[1] * 0.6, p.head[1] + look[0] * 0.6, p.head[2]];
    if (this.n.neck) {
      set('neck', neckV);
      set('head', headV);
    } else {
      set('head', add3(neckV, headV));
    }
    for (const b of ['spine', 'chest', 'upperChest', 'neck', 'head']) if (this.n[b]) this._fk(b);
    this.headPos.copy(P.head);

    // 腕
    const fr = this.frameBone;
    const Wf = W[fr];
    const origin = P[fr].clone().add(this.shoulderMid.clone().sub(this.rest[fr]).applyQuaternion(Wf));
    for (const k of ['l', 'r']) {
      const arm = this.arm[k];
      const side = arm.side;
      const tgt = [...p[`${k}h`]];
      // AITuberの胸元・袖・スカートの外側に手首を保ち、肘の伸び切りを避ける。
      const skirt = sstep((-tgt[1] - .32) / .36);
      tgt[0] = Math.max(tgt[0], this.SW + .055);
      const outside = sstep((tgt[0] - .39) / .29);
      tgt[2] = Math.max(tgt[2], .59 + .13 * skirt - outside*.34);
      tgt[0] = Math.min(tgt[0],this.SW+.52);
      tgt[2] = Math.min(tgt[2],.8);
      const reach = Math.hypot(tgt[0]-this.SW, tgt[1], tgt[2]);
      if (reach > .965) tgt[1] = Math.sign(tgt[1]) * Math.sqrt(Math.max(0,.965**2 - (tgt[0]-this.SW)**2 - tgt[2]**2));
      const raise = clamp((tgt[1] + 0.15) / 1.0, 0, 1);
      const fwd = clamp(tgt[2] - 0.4, 0, 1);
      if (arm.sh) {
        loc[arm.sh] = this._euler([0, -side * fwd * 0.18, side * raise * 0.2]);
        this._fk(arm.sh);
      }
      const S0 = this._pos(arm.up);
      const T = origin.clone().add(new THREE.Vector3(side * tgt[0] * L, tgt[1] * L, tgt[2] * L).applyQuaternion(Wf));
      const pv = p[`${k}pole`];
      const pole = new THREE.Vector3(side * pv[0], pv[1], pv[2]).applyQuaternion(Wf).normalize();
      const { Wu, Wl, l } = this._ik(S0, T, arm, pole);
      // 手のひらの向き（前腕をひねる）
      const pa = p[`${k}palm`];
      const want = new THREE.Vector3(side * pa[0], pa[1], pa[2]).applyQuaternion(Wf);
      const cur = new THREE.Vector3(0, -1, 0).applyQuaternion(Wl);
      want.addScaledVector(l, -want.dot(l));
      cur.addScaledVector(l, -cur.dot(l));
      let tw = 0;
      if (want.lengthSq() > 1e-6 && cur.lengthSq() > 1e-6) {
        want.normalize();
        cur.normalize();
        tw = clamp(Math.atan2(l.dot(_v().crossVectors(cur, want)), cur.dot(want)), -2.3, 2.3);
      }
      const WlT = new THREE.Quaternion().setFromAxisAngle(l, tw * 0.5).multiply(Wl);
      const wr = p[`${k}wrist`];
      const Wh = new THREE.Quaternion().setFromAxisAngle(l, tw).multiply(Wl).multiply(this._euler([wr[0], side * wr[1], side * wr[2]]));
      const Wp = W[this.par[arm.up]];
      loc[arm.up] = Wp.clone().invert().multiply(Wu);
      loc[arm.lo] = Wu.clone().invert().multiply(WlT);
      loc[arm.hand] = WlT.clone().invert().multiply(Wh);
      W[arm.up] = Wu;
      W[arm.lo] = WlT;
      W[arm.hand] = Wh;

      // 指
      const curl = p[`${k}fing`];
      const s = side > 0 ? 'left' : 'right';
      FINGER_NAMES.forEach((fname, i) => {
        const joints = fname === 'Thumb' ? FINGER_JOINTS.Thumb : FINGER_JOINTS.other;
        for (const [j, amt] of joints) {
          const b = `${s}${fname}${j}`;
          if (!this.n[b]) continue;
          if (fname === 'Thumb') loc[b] = this._euler([0, side * 0.35 * curl[0] * (j === 'Metacarpal' ? 1 : 0.3), -side * amt * curl[0]]);
          else loc[b] = this._euler([0, 0, -side * amt * curl[i]]);
        }
      });
    }

    // 脚（足は床に固定して、ひざを曲げる）
    for (const k of ['l', 'r']) {
      const leg = this.leg[k];
      const side = leg.side;
      const fv = p[`${k}f`];
      this.W.hips = W.hips;
      const Sh = this._pos(leg.up);
      const foot0 = this.rest[leg.foot];
      const T = new THREE.Vector3(foot0.x + side * fv[0] * Lg, foot0.y + fv[1] * Lg, foot0.z + fv[2] * Lg).applyQuaternion(qFace);
      const yawQ = new THREE.Quaternion().setFromAxisAngle(AX.Y, side * fv[3]);
      // ひざを出す向き（座って脚を組むときなどは、ひざの向きを直接指定できる。キャラの向き基準・左右は鏡写しにしない）
      const kp = p[`${k}kpole`];
      const pole = kp ? new THREE.Vector3(kp[0], kp[1], kp[2]).applyQuaternion(qFace).normalize() : new THREE.Vector3(side * 0.12, 0, 1).applyQuaternion(yawQ).applyQuaternion(qFace).normalize();
      const { Wu, Wl } = this._ik(Sh, T, leg, pole);
      const Wfoot = qFace.clone().multiply(yawQ).multiply(new THREE.Quaternion().setFromAxisAngle(AX.X, fv[4]));
      loc[leg.up] = W.hips.clone().invert().multiply(Wu);
      loc[leg.lo] = Wu.clone().invert().multiply(Wl);
      loc[leg.foot] = Wl.clone().invert().multiply(Wfoot);
      if (leg.toes) loc[leg.toes] = new THREE.Quaternion().setFromAxisAngle(AX.X, -fv[4] * 0.8);
    }

    // 書き込み（VRM0 は向きが逆なので変換）
    for (const [b, q] of Object.entries(loc)) {
      const node = this.n[b];
      if (!node) continue;
      if (this.flip) node.quaternion.set(-q.x, q.y, -q.z, q.w);
      else node.quaternion.copy(q);
    }
    const hp = this.n.hips.position.copy(this.hips0);
    if (this.flip) hp.add(new THREE.Vector3(-hipOff.x, hipOff.y, -hipOff.z));
    else hp.add(hipOff);
  }
}
