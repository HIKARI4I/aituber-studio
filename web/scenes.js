// シーンの画面（まもなく開始・休憩中・おわり）を、アバター画面の上のキャンバスに描く
// - 切り替えは「いったん暗くして、切り替えて、明るくする」
// - スタジオのテーマ（色・フォント）に合わせたカード。まもなく開始はカウントダウン、休憩中は経過時間を出す
import { clamp, fitFont, panel, spaced, wrapBalanced } from './draw2d.js';

const pad2 = (n) => String(Math.max(0, Math.floor(n))).padStart(2, '0');
const mmss = (s) => (s >= 3600 ? `${Math.floor(s / 3600)}:${pad2((s % 3600) / 60)}:${pad2(s % 60)}` : `${pad2(s / 60)}:${pad2(s % 60)}`);
const DIM = { live: 0, starting: 0.5, break: 0.55, ending: 0.32 };

export function createScenes({ canvas, getTheme, onAvatarVisible, getBGM, viewSize, styleCanvas }) {
  const g = canvas.getContext('2d');
  let shown = { name: 'live', texts: {} }; // いま映っているシーン
  let want = shown; // 切り替え先
  let phase = null; // null | 'out'（暗くしている途中）| 'in'（明るくしている途中）
  let fade = 0; // 暗さ 0..1
  let dim = 0; // シーンの暗さ（ゆっくり変える）
  let clockOffset = 0; // サーバーの時計とのずれ
  let dirty = true;
  let lastSize = '';
  let lastMs = 0;

  function resize() {
    const [w, h] = viewSize();
    const key = `${w}x${h}`;
    if (key === lastSize) return;
    lastSize = key;
    canvas.width = w;
    canvas.height = h;
    styleCanvas?.(canvas);
    dirty = true;
  }

  const visibleFor = (sc) => !(sc.texts?.[sc.name]?.hide_avatar ?? false) || sc.name === 'live';

  function set(msg) {
    if (msg.now) clockOffset = msg.now - Date.now() / 1000;
    const next = { ...msg, texts: msg.texts || shown.texts || {} };
    if (next.name === shown.name && !phase) {
      shown = next;
      want = next;
      dirty = true;
      return;
    }
    want = next;
    if (!phase) phase = 'out';
    // 最初の1回（画面を開いたとき）は、暗転せずにそのまま
    if (msg.initial) {
      shown = next;
      want = next;
      phase = null;
      fade = 0;
      dim = DIM[next.name] || 0;
      onAvatarVisible(visibleFor(next));
    }
    document.body.dataset.scene = phase ? document.body.dataset.scene : next.name;
    dirty = true;
  }

  function drawCard(th, W, H, t) {
    const sc = shown;
    const tx = sc.texts?.[sc.name] || {};
    const k = H / 1080;
    const now = Date.now() / 1000 + clockOffset;
    const ending = sc.name === 'ending';
    const cw = Math.min(W * 0.86, (ending ? 1100 : 1040) * k);
    const ch = (ending ? 300 : 470) * k;
    const cx = W / 2;
    const cy = ending ? H * 0.75 : H * 0.5;
    const x = cx - cw / 2;
    const y = cy - ch / 2;
    const st = th.card;
    // 枠をほんのり光らせる（脈打つように）
    const pulse = 0.85 + 0.15 * Math.sin(t * 1.6);
    g.save();
    g.globalAlpha = 1;
    panel(g, x, y, cw, ch, { ...st, r: st.r * k, px: true }, 40 * k * pulse, t); // 角の丸みは 1080p のときのピクセル数
    g.restore();

    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const font = th.font;
    // ラベル（STARTING SOON など）
    g.fillStyle = st.label;
    g.font = `700 ${Math.round(24 * k)}px ${font}`;
    spaced(g, tx.label || '', cx, y + (ending ? 52 : 70) * k, 9 * k);
    // 飾りの線
    g.strokeStyle = st.label;
    g.globalAlpha = 0.5;
    g.lineWidth = Math.max(1, 1.5 * k);
    const lw = 120 * k;
    const ly = y + (ending ? 52 : 70) * k;
    const half = (g.measureText(tx.label || '').width + (tx.label || '').length * 9 * k) / 2 + 22 * k;
    if (tx.label) {
      g.beginPath();
      g.moveTo(cx - half - lw, ly);
      g.lineTo(cx - half, ly);
      g.moveTo(cx + half, ly);
      g.lineTo(cx + half + lw, ly);
      g.stroke();
    }
    g.globalAlpha = 1;
    // タイトル
    const titleY = y + (ending ? 128 : 165) * k;
    fitFont(g, tx.title || '', cw - 120 * k, Math.round((ending ? 64 : 78) * k), 800, font);
    if (st.glow) {
      g.shadowColor = st.glow;
      g.shadowBlur = 22 * k;
    }
    g.fillStyle = st.title;
    g.fillText(tx.title || '', cx, titleY);
    g.shadowBlur = 0;
    // 小さい文字（配信タイトル・メッセージ）
    const msg = (sc.message || '').trim() || tx.message || '';
    let sub = msg;
    let extra = '';
    if (sc.name === 'starting' && (sc.stream_title || '').trim()) {
      sub = sc.stream_title.trim();
      extra = msg;
    }
    g.fillStyle = st.text;
    g.font = `600 ${Math.round(34 * k)}px ${font}`;
    const subLines = wrapBalanced(g, sub, cw - 140 * k).slice(0, 2);
    const subY = y + (ending ? 210 : 248) * k;
    subLines.forEach((l, i) => g.fillText(l, cx, subY + i * 44 * k));
    // 時間
    if (sc.name === 'starting') {
      if (sc.until) {
        const left = Math.ceil(sc.until - now);
        g.fillStyle = st.num;
        if (st.glow) {
          g.shadowColor = st.glow;
          g.shadowBlur = 18 * k;
        }
        if (left > 0) {
          g.font = `800 ${Math.round(80 * k)}px ${font}`;
          g.fillText(mmss(left), cx, y + 375 * k);
        } else {
          g.font = `800 ${Math.round(46 * k)}px ${font}`;
          g.fillText('まもなく始まります', cx, y + 375 * k);
        }
        g.shadowBlur = 0;
      } else if (extra) {
        g.font = `600 ${Math.round(30 * k)}px ${font}`;
        g.fillText(extra, cx, y + 370 * k);
      } else {
        // 時計
        const d = new Date(now * 1000);
        g.fillStyle = st.num;
        g.font = `800 ${Math.round(64 * k)}px ${font}`;
        g.fillText(`${pad2(d.getHours())}:${pad2(d.getMinutes())}`, cx, y + 372 * k);
      }
    } else if (sc.name === 'break') {
      const el = now - (sc.since || now);
      g.fillStyle = st.num;
      g.font = `800 ${Math.round(66 * k)}px ${font}`;
      g.fillText(mmss(el), cx, y + 372 * k);
    }
  }

  function drawBgmTag(th, W, H) {
    const name = getBGM();
    if (!name) return;
    const k = H / 1080;
    const label = `♪ ${name.replace(/\.[a-z0-9]+$/i, '')}`;
    g.font = `600 ${Math.round(22 * k)}px ${th.font}`;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    const w = Math.min(W * 0.5, g.measureText(label).width);
    g.fillStyle = 'rgba(0,0,0,0.35)';
    g.fillRect(28 * k, H - 64 * k, w + 36 * k, 40 * k);
    g.fillStyle = th.card.label;
    g.save();
    g.beginPath();
    g.rect(28 * k, H - 64 * k, w + 36 * k, 40 * k);
    g.clip();
    g.fillText(label, 46 * k, H - 44 * k);
    g.restore();
  }

  return {
    set,
    get name() {
      return shown.name;
    },
    get target() {
      return want.name;
    },
    get active() {
      return shown.name !== 'live' || !!phase || fade > 0.001 || dim > 0.001;
    },
    /** 毎フレーム呼ぶ（切り替えの速さは、描く速さに関係なく実際の時間で進める） */
    draw(t) {
      const nowMs = performance.now();
      const dt = Math.min(1, (nowMs - (lastMs || nowMs)) / 1000);
      lastMs = nowMs;
      resize();
      // 切り替えの進み具合
      if (phase === 'out') {
        fade = Math.min(1, fade + dt / 0.45);
        if (fade >= 1) {
          shown = want;
          onAvatarVisible(visibleFor(shown));
          document.body.dataset.scene = shown.name;
          phase = 'in';
        }
      } else if (phase === 'in') {
        fade = Math.max(0, fade - dt / 0.6);
        if (fade <= 0) phase = want.name !== shown.name ? 'out' : null;
      }
      const target = DIM[shown.name] || 0;
      dim += (target - dim) * (1 - Math.exp(-dt * 6));
      if (Math.abs(target - dim) < 0.001) dim = target;
      const W = canvas.width;
      const H = canvas.height;
      const idle = shown.name === 'live' && !phase && fade <= 0 && dim <= 0.001;
      if (idle) {
        if (dirty) {
          g.clearRect(0, 0, W, H);
          dirty = false;
        }
        return false;
      }
      dirty = true;
      const th = getTheme();
      g.clearRect(0, 0, W, H);
      if (dim > 0) {
        g.fillStyle = th.dim.replace('ALPHA', dim.toFixed(3));
        g.fillRect(0, 0, W, H);
        // 周辺を少し暗く
        const vg = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.95);
        vg.addColorStop(0, 'rgba(0,0,0,0)');
        vg.addColorStop(1, `rgba(0,0,0,${(dim * 0.6).toFixed(3)})`);
        g.fillStyle = vg;
        g.fillRect(0, 0, W, H);
      }
      if (shown.name !== 'live') {
        drawCard(th, W, H, t);
        drawBgmTag(th, W, H);
      }
      if (fade > 0) {
        g.fillStyle = `rgba(0,0,0,${(clamp(fade, 0, 1) * 0.92).toFixed(3)})`;
        g.fillRect(0, 0, W, H);
      }
      return true;
    },
  };
}
