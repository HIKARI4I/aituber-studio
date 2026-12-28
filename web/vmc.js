// ハンドトラッキング（VMC プロトコル）: ほかのアプリ（Webcam Motion Capture など）から届いたボーンの回転を、アバターの手・腕にのせる
// - 届くのは、送り側に読み込んだモデルの「ボーンの回転（Unity の座標・ローカル）」
// - こちらのモデルの初めの姿勢（ボーンの向き）を使って、three-vrm の「正規化したボーン」の回転に直す
//   → 送り側に同じ VRM を読み込んでおくと、いちばん正確に同じ形になる
// - データが届いているあいだだけ、いつもの動き（待機モーション）から手の動きへなめらかに切りかわる
import * as THREE from 'three';

const THUMB = { Proximal: 'Metacarpal', Intermediate: 'Proximal', Distal: 'Distal' };

/** Unity の HumanBodyBones の名前 → VRM のボーン名（親指は VRM1 の名前に） */
export function vrmBoneName(unity, mirror = false) {
  let n = String(unity || '');
  if (mirror) n = n.replace(/^Left/, '\u0000').replace(/^Right/, 'Left').replace(/^\u0000/, 'Right');
  const m = n.match(/^(Left|Right)Thumb(Proximal|Intermediate|Distal)$/);
  if (m) return `${m[1].toLowerCase()}Thumb${THUMB[m[2]]}`;
  return n.charAt(0).toLowerCase() + n.slice(1);
}

export function createVMC({ cfg = {}, now = () => performance.now() / 1000 } = {}) {
  const st = {
    target: new Map(), // VRM のボーン名 → 目標の回転（正規化したボーン）
    cur: new Map(), // なめらかにした回転
    raw: {}, // 届いた回転（Unity の座標）
    mirror: false,
    lastAt: -1e9,
    weight: 0,
    restFor: null, // 初めの姿勢を調べたモデル
    rest: new Map(), // ボーン名 → { B: 初めのローカル回転, P: 親の回転（モデルの中で）}
    count: 0,
  };
  const smooth = Math.min(1, Math.max(0, Number(cfg.smooth ?? 0.5)));
  const followRate = 30 + (6 - 30) * smooth; // なめらかさ 0 → すぐ追う / 1 → ゆっくり
  const _q = new THREE.Quaternion();
  const _q2 = new THREE.Quaternion();

  /** モデルの初めの姿勢（生のボーンのローカル回転と、親のモデル内での回転）を調べる */
  function prepareRest(vrm) {
    const h = vrm.humanoid;
    st.rest = new Map();
    st.restFor = vrm;
    if (!h) return;
    // いまの姿勢をとっておいて、初めの姿勢にしてから調べ、もとに戻す
    const saved = new Map();
    for (const name of Object.keys(h.humanBones || {})) {
      const n = h.getNormalizedBoneNode(name);
      if (n) saved.set(n, n.quaternion.clone());
    }
    h.resetNormalizedPose();
    h.update();
    vrm.scene.updateMatrixWorld(true);
    const rootInv = vrm.scene.getWorldQuaternion(new THREE.Quaternion()).invert();
    for (const name of Object.keys(h.humanBones || {})) {
      const raw = h.getRawBoneNode(name);
      if (!raw) continue;
      const P = raw.parent ? rootInv.clone().multiply(raw.parent.getWorldQuaternion(new THREE.Quaternion())) : new THREE.Quaternion();
      st.rest.set(name, { B: raw.quaternion.clone(), Binv: raw.quaternion.clone().invert(), P, Pinv: P.clone().invert() });
    }
    for (const [n, q] of saved) n.quaternion.copy(q);
    h.update();
  }

  /** 届いた回転（Unity）→ 正規化したボーンの回転 */
  function toNormalized(vrm, name, q, isVRM0) {
    let axis = String(cfg.axis || 'auto').toLowerCase();
    if (axis !== 'x' && axis !== 'z') axis = isVRM0 ? 'z' : 'x';
    // Unity は左手系。モデルを読み込んだときの直し方（UniVRM: VRM1 は X 軸、VRM0 は Z 軸を反転）を戻す
    const r = axis === 'x' ? new THREE.Quaternion(q[0], -q[1], -q[2], q[3]) : new THREE.Quaternion(-q[0], -q[1], q[2], q[3]);
    if (String(cfg.bones || 'raw') === 'normalized') return r.normalize();
    const rest = st.rest.get(name);
    if (!rest) return null;
    // three-vrm: 生のボーン = P⁻¹・正規化・P・B → 正規化 = P・(生・B⁻¹)・P⁻¹
    return rest.P.clone().multiply(r).multiply(rest.Binv).multiply(rest.Pinv).normalize();
  }

  function onMessage(msg) {
    if (msg.off) {
      st.lastAt = -1e9;
      return;
    }
    st.raw = msg.bones || {};
    st.mirror = !!msg.mirror;
    st.lastAt = now();
    st.count++;
    st.pending = true;
  }

  /** 毎コマ: いつもの動きを付けたあと、vrm.update の前に呼ぶ */
  function apply(vrm, dt, isVRM0) {
    if (!vrm?.humanoid) return;
    const fresh = now() - st.lastAt < 1.0; // 1 秒とどかなければ、いつもの動きへ戻す
    st.weight += ((fresh ? 1 : 0) - st.weight) * (1 - Math.exp(-dt * (fresh ? 5 : 2.5)));
    if (st.weight < 0.002 && !fresh) {
      st.weight = 0;
      st.cur.clear();
      return;
    }
    if (st.pending) {
      st.pending = false;
      if (st.restFor !== vrm) prepareRest(vrm);
      st.target.clear();
      for (const [unity, q] of Object.entries(st.raw)) {
        if (!Array.isArray(q) || q.length < 4) continue;
        const name = vrmBoneName(unity, false);
        const out = toNormalized(vrm, name, q, isVRM0);
        if (!out) continue;
        if (st.mirror) {
          // 左右を入れかえる: 反対側のボーンへ、鏡に映した回転で
          const mname = vrmBoneName(unity, true);
          st.target.set(mname, new THREE.Quaternion(out.x, -out.y, -out.z, out.w));
        } else {
          st.target.set(name, out);
        }
      }
    }
    const k = 1 - Math.exp(-dt * followRate);
    for (const [name, tgt] of st.target) {
      const node = vrm.humanoid.getNormalizedBoneNode(name);
      if (!node) continue;
      let c = st.cur.get(name);
      if (!c) {
        c = tgt.clone();
        st.cur.set(name, c);
      } else {
        c.slerp(tgt, k);
      }
      _q.copy(node.quaternion); // いつもの動き
      _q2.copy(_q).slerp(c, st.weight);
      node.quaternion.copy(_q2);
    }
  }

  return {
    onMessage,
    apply,
    prepareRest,
    get active() {
      return st.weight > 0.01;
    },
    get weight() {
      return st.weight;
    },
    get debug() {
      return { weight: st.weight, count: st.count, bones: [...st.target.keys()], mirror: st.mirror };
    },
    get targets() {
      return st.target;
    },
  };
}
