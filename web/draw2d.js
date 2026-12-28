// 2D キャンバスに字幕・コメント・シーンの画面を描くための道具（配信画面・待機画面で使う）
// 見た目は avatar.html の CSS（スタジオごとのテーマ）に合わせている

export const FONTS = {
  gothic: '"BIZ UDPGothic","Hiragino Kaku Gothic ProN","Yu Gothic UI","Meiryo","Noto Sans CJK JP","Noto Sans JP",sans-serif',
  round: '"M PLUS Rounded 1c","Kosugi Maru","HG丸ｺﾞｼｯｸM-PRO","BIZ UDPGothic","Yu Gothic UI","Noto Sans CJK JP",sans-serif',
  serif: '"Yu Mincho","YuMincho","Hiragino Mincho ProN","Noto Serif JP","Noto Serif CJK JP","BIZ UDPMincho","MS PMincho",serif',
};

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function rgba(hex, a) {
  const h = String(hex || '#ffffff').replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

export function roundRect(g, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, rr);
  else {
    g.moveTo(x + rr, y);
    g.arcTo(x + w, y, x + w, y + h, rr);
    g.arcTo(x + w, y + h, x, y + h, rr);
    g.arcTo(x, y + h, x, y, rr);
    g.arcTo(x, y, x + w, y, rr);
    g.closePath();
  }
}

// ---------------------------------------------------------------- 日本語の折り返し（行頭に「、。」などが来ないように）
const NO_START = new Set('、。，．,.・：:；;？?！!ー－)）]］}｝」』】〉》〕’”ゝゞ々ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ…‥〜～'.split(''));
const NO_END = new Set('(（[［{｛「『【〈《〔‘“'.split(''));

function tokens(text) {
  // 英数字のかたまりは途中で切らない
  return String(text).match(/[A-Za-z0-9@#$%&*+=_\-/'".:]+[ ]?|\s+|./gsu) || [];
}

export function wrap(g, text, maxW) {
  const lines = [];
  for (const para of String(text ?? '').split('\n')) {
    const tk = tokens(para);
    let line = '';
    for (let i = 0; i < tk.length; i++) {
      const t = tk[i];
      if (!line && /^\s+$/.test(t)) continue;
      const next = line + t;
      if (line && g.measureText(next).width > maxW) {
        if (NO_START.has(t[0])) {
          // 句読点はぶら下げる（行からはみ出しても前の行に入れる）
          line = next;
          continue;
        }
        let carry = '';
        if (NO_END.has(line[line.length - 1])) {
          carry = line[line.length - 1];
          line = line.slice(0, -1);
        }
        lines.push(line.trimEnd());
        line = carry + t.trimStart();
      } else {
        line = next;
      }
    }
    if (line || !lines.length) lines.push(line.trimEnd());
  }
  return lines;
}

/** 行の長さがそろうように、なるべく狭い幅で折り返す（2行が「長い行＋1文字」にならないように） */
export function wrapBalanced(g, text, maxW) {
  const first = wrap(g, text, maxW);
  if (first.length < 2) return first;
  let lo = maxW * 0.4;
  let hi = maxW;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    if (wrap(g, text, mid).length > first.length) lo = mid;
    else hi = mid;
  }
  return wrap(g, text, hi);
}

export function fitFont(g, text, maxW, size, weight, family, min = 12) {
  let s = size;
  g.font = `${weight} ${s}px ${family}`;
  while (g.measureText(text).width > maxW && s > min) {
    s -= Math.max(1, s * 0.05);
    g.font = `${weight} ${s}px ${family}`;
  }
  return s;
}

/** 字間をあけた文字（ラベル用） */
export function spaced(g, text, x, y, spacing, align = 'center') {
  if ('letterSpacing' in g) {
    const prev = g.letterSpacing;
    g.letterSpacing = `${spacing}px`;
    const w = g.measureText(text).width;
    const old = g.textAlign;
    g.textAlign = 'left';
    const sx = align === 'center' ? x - (w - spacing) / 2 : align === 'right' ? x - w : x;
    g.fillText(text, sx, y);
    g.textAlign = old;
    g.letterSpacing = prev;
    return;
  }
  g.fillText(text, x, y);
}

// ---------------------------------------------------------------- テーマ
/** スタジオのプリセット名とメイン・サブの色から、2D で描くときの見た目を作る */
export function makeTheme(preset, accent = '#ff6fa8', accent2 = '#29e0ff') {
  const A = accent;
  const B = accent2;
  const base = {
    name: preset || 'none',
    accent: A,
    accent2: B,
    font: FONTS.gothic,
    sub: { fill: 'rgba(18,18,28,0.78)', fg: '#ffffff', r: 0.6, shadow: 'rgba(0,0,0,0.35)' },
    cmt: { fill: 'rgba(255,255,255,0.92)', fg: '#2a2433', who: A, left: A, r: 0.7, drop: 'rgba(0,0,0,0.18)' },
    plate: { fill: 'rgba(255,255,255,0.14)', fg: '#ffffff', stroke: 'rgba(255,255,255,0.35)', r: 0.7 },
    card: { fill: 'rgba(16,14,30,0.72)', stroke: 'rgba(255,255,255,0.35)', r: 26, label: 'rgba(255,255,255,0.72)', title: '#ffffff', text: 'rgba(255,255,255,0.86)', num: '#ffffff', glow: rgba(A, 0.5) },
    dim: 'rgba(6,6,14,ALPHA)',
  };
  switch (preset) {
    case 'neon':
      return {
        ...base,
        sub: { fill: 'rgba(8,10,30,0.74)', fg: '#ffffff', r: 0.6, stroke: B, lw: 2, glow: rgba(B, 0.45) },
        cmt: { fill: 'rgba(10,12,32,0.82)', fg: '#ffffff', who: B, left: A, r: 0.7, glow: rgba(A, 0.45) },
        card: { fill: 'rgba(8,10,30,0.82)', stroke: B, stroke2: rgba(A, 0.6), r: 22, label: B, title: '#ffffff', text: '#cfd6ff', num: '#ffffff', glow: rgba(A, 0.7), glow2: rgba(B, 0.6) },
        dim: 'rgba(4,6,18,ALPHA)',
      };
    case 'pastel':
      return {
        ...base,
        font: FONTS.round,
        sub: { fill: '#ffffff', fg: '#5b3a4d', r: 1.2, stroke: A, lw: 4, under: rgba(A, 0.45) },
        cmt: { fill: '#ffffff', fg: '#5b3a4d', who: A, r: 1.0, stroke: A, lw: 3, under: rgba(A, 0.45) },
        card: { fill: '#ffffff', stroke: A, lw: 6, r: 44, under: rgba(A, 0.45), label: A, title: '#5b3a4d', text: '#7a5a6b', num: A, glow: null },
        dim: 'rgba(255,238,245,ALPHA)',
      };
    case 'gradient':
      return {
        ...base,
        sub: { fill: 'rgba(255,255,255,0.14)', fg: '#ffffff', r: 0.6, stroke: 'rgba(255,255,255,0.35)', lw: 1 },
        cmt: { fill: 'rgba(255,255,255,0.14)', fg: '#ffffff', who: 'rgba(255,255,255,0.85)', left: B, r: 0.7, stroke: 'rgba(255,255,255,0.35)', lw: 1 },
      };
    case 'throne':
      return {
        ...base,
        font: FONTS.serif,
        gold: '#d9b45a',
        sub: { grad: ['rgba(38,6,8,0.9)', 'rgba(12,2,4,0.9)'], fg: '#fbeed2', r: 3, px: true, stroke: 'rgba(217,180,90,0.55)', lw: 1, outline: 'rgba(217,180,90,0.22)', glow: 'rgba(255,70,20,0.22)', textGlow: 'rgba(255,110,40,0.35)', diamonds: '#d9b45a', weight: 700 },
        cmt: { grad: ['rgba(38,6,8,0.9)', 'rgba(12,2,4,0.9)'], fg: '#fbeed2', who: '#d9b45a', star: A, left: A, r: 3, px: true, stroke: 'rgba(217,180,90,0.55)', lw: 1, outline: 'rgba(217,180,90,0.22)', glow: 'rgba(255,70,20,0.22)', textGlow: 'rgba(255,110,40,0.35)' },
        plate: { grad: ['rgba(38,6,8,0.9)', 'rgba(12,2,4,0.9)'], fg: '#d9b45a', stroke: 'rgba(217,180,90,0.55)', outline: 'rgba(217,180,90,0.22)', r: 3, px: true, live: '#b3121b' },
        card: { grad: ['rgba(40,6,9,0.94)', 'rgba(12,2,4,0.94)'], stroke: '#d9b45a', lw: 2, stroke2: 'rgba(217,180,90,0.3)', r: 4, label: '#d9b45a', title: '#fbeed2', text: '#e8d3b0', num: '#d9b45a', glow: 'rgba(255,90,30,0.55)', diamonds: '#d9b45a' },
        dim: 'rgba(14,0,2,ALPHA)',
      };
    default:
      return base;
  }
}

/** テーマに合わせたパネル（字幕の箱・コメントの箱・シーンのカード）を描く。s = そのパネルの文字の大きさ（角の丸みの単位） */
export function panel(g, x, y, w, h, st, s, t = 0) {
  const r = st.px ? st.r : st.r * s;
  g.save();
  // 下に色をずらした影（パステル）
  if (st.under) {
    g.fillStyle = st.under;
    roundRect(g, x, y + s * 0.18, w, h, r);
    g.fill();
  }
  // 外側の光
  if (st.glow) {
    g.shadowColor = st.glow;
    g.shadowBlur = s * 0.7;
  } else if (st.shadow || st.drop) {
    g.shadowColor = st.drop || 'rgba(0,0,0,0.25)';
    g.shadowBlur = s * 0.6;
    g.shadowOffsetY = s * 0.15;
  }
  if (st.grad) {
    const gr = g.createLinearGradient(0, y, 0, y + h);
    gr.addColorStop(0, st.grad[0]);
    gr.addColorStop(1, st.grad[1]);
    g.fillStyle = gr;
  } else {
    g.fillStyle = st.fill;
  }
  roundRect(g, x, y, w, h, r);
  g.fill();
  g.shadowBlur = 0;
  g.shadowOffsetY = 0;
  if (st.glow2) {
    g.shadowColor = st.glow2;
    g.shadowBlur = s * 0.9;
  }
  if (st.stroke) {
    g.strokeStyle = st.stroke;
    g.lineWidth = st.lw || 1;
    roundRect(g, x, y, w, h, r);
    g.stroke();
  }
  g.shadowBlur = 0;
  if (st.stroke2) {
    g.strokeStyle = st.stroke2;
    g.lineWidth = 1;
    const o = s * 0.28;
    roundRect(g, x + o, y + o, w - o * 2, h - o * 2, Math.max(0, r - o));
    g.stroke();
  }
  if (st.outline) {
    g.strokeStyle = st.outline;
    g.lineWidth = 1;
    const o = 4;
    roundRect(g, x - o, y - o, w + o * 2, h + o * 2, r + o);
    g.stroke();
  }
  if (st.left) {
    g.fillStyle = st.left;
    const lw = s * 0.32;
    g.save();
    roundRect(g, x, y, w, h, r);
    g.clip();
    g.fillRect(x, y, lw, h);
    g.restore();
  }
  if (st.diamonds) {
    const d = s * 0.25 + Math.sin(t * 2) * 0;
    g.fillStyle = st.diamonds;
    for (const cx of [x, x + w]) {
      g.save();
      g.translate(cx, y + h / 2);
      g.rotate(Math.PI / 4);
      g.fillRect(-d, -d, d * 2, d * 2);
      g.restore();
    }
  }
  g.restore();
}
