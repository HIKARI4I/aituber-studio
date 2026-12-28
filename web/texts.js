// 透過文字（テロップ）: 操作パネルで書いた文字を、画面の上に重ねて出す
// - 位置（9か所 + 細かいずらし）・大きさ・色・透明度・ふちどり・下じき（帯）・流れる文字
// - 配信画面（?out=1）では、まとめた1枚にも描く（output.js が使う）
import { FONTS } from './draw2d.js';

const FAMILY = {
  gothic: null, // スタジオの書体（テーマに合わせる）
  sans: '"BIZ UDPGothic","Yu Gothic UI","Hiragino Sans","Meiryo","Noto Sans CJK JP",sans-serif',
  round: FONTS?.round || '"M PLUS Rounded 1c","Kosugi Maru","HG丸ｺﾞｼｯｸM-PRO","Yu Gothic UI","Meiryo",sans-serif',
  mincho: '"Yu Mincho","YuMincho","Hiragino Mincho ProN","BIZ UDPMincho","Noto Serif JP","MS PMincho",serif',
};

const rgba = (hex, a) => {
  const h = String(hex || '#ffffff').replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0').slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

export function createTexts({ canvas, viewSize, styleCanvas, getTheme }) {
  const g = canvas.getContext('2d');
  let items = [];
  let dirty = true;
  let lastSize = '';
  let anim = false;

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

  function set(list) {
    items = Array.isArray(list) ? list.filter((it) => it && String(it.text || '').trim()) : [];
    dirty = true;
  }

  function drawItem(it, W, H, t, th) {
    const k = H / 1080;
    const size = Math.max(8, Number(it.size) || 48) * k;
    const fam = FAMILY[it.font] || th?.font || '"BIZ UDPGothic","Yu Gothic UI",sans-serif';
    g.font = `${Number(it.weight) || 800} ${size}px ${fam}`;
    const lines = String(it.text).replace(/\r/g, '').split('\n');
    const lh = size * 1.28;
    const widths = lines.map((l) => g.measureText(l).width);
    const tw = Math.max(...widths, 1);
    const th2 = lines.length * lh;
    const pos = String(it.pos || 'bl');
    const row = pos[0];
    const col = pos[1];
    const mx = W * 0.035;
    const my = H * 0.05;
    let x;
    let align;
    if (col === 'l') {
      x = mx;
      align = 'left';
    } else if (col === 'r') {
      x = W - mx;
      align = 'right';
    } else {
      x = W / 2;
      align = 'center';
    }
    let y0; // 1行目の上
    if (row === 't') y0 = my;
    else if (row === 'm') y0 = H / 2 - th2 / 2;
    else y0 = H - my - th2;
    x += (Number(it.dx) || 0) * W;
    y0 += (Number(it.dy) || 0) * H;
    // 流れる文字: 右から左へ（1行にまとめる）
    const speed = Number(it.scroll) || 0;
    let scrollX = null;
    if (speed > 0) {
      const one = lines.join('　');
      const w1 = g.measureText(one).width;
      const span = W + w1 + size * 2;
      scrollX = W - ((t * speed * k) % span);
      lines.length = 0;
      lines.push(one);
      widths.length = 0;
      widths.push(w1);
      align = 'left';
    }
    const op = Math.max(0, Math.min(1, Number(it.opacity ?? 0.7)));
    g.save();
    // 下じき（帯）
    if (it.box) {
      const pad = size * 0.38;
      const bw = scrollX !== null ? W : tw + pad * 2;
      const bx = scrollX !== null ? 0 : align === 'left' ? x - pad : align === 'right' ? x - tw - pad : x - tw / 2 - pad;
      const by = y0 - pad * 0.6;
      const bh = lines.length * lh + pad * 1.2;
      g.fillStyle = rgba(it.box_color || '#000000', Math.max(0, Math.min(1, Number(it.box_opacity ?? 0.35))));
      const r = scrollX !== null ? 0 : Math.min(size * 0.35, bh / 2);
      g.beginPath();
      if (g.roundRect) g.roundRect(bx, by, bw, bh, r);
      else g.rect(bx, by, bw, bh);
      g.fill();
    }
    g.globalAlpha = op;
    g.textAlign = align;
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    lines.forEach((l, i) => {
      const yy = y0 + lh * (i + 0.5);
      const xx = scrollX !== null ? scrollX : x;
      if (it.outline) {
        g.strokeStyle = it.outline_color || '#000000';
        g.lineWidth = size * 0.14;
        g.strokeText(l, xx, yy);
      } else if (!it.box) {
        g.shadowColor = 'rgba(0,0,0,0.55)';
        g.shadowBlur = size * 0.18;
        g.shadowOffsetY = size * 0.04;
      }
      g.fillStyle = it.color || '#ffffff';
      g.fillText(l, xx, yy);
      g.shadowBlur = 0;
      g.shadowOffsetY = 0;
    });
    g.restore();
    return speed > 0;
  }

  /** 毎コマ呼ぶ。描いたものがあれば true */
  function draw(t) {
    resize();
    const shown = items.filter((it) => it.visible !== false);
    if (!shown.length) {
      if (dirty) {
        g.clearRect(0, 0, canvas.width, canvas.height);
        dirty = false;
      }
      return false;
    }
    if (!dirty && !anim) return true;
    const W = canvas.width;
    const H = canvas.height;
    g.clearRect(0, 0, W, H);
    const th = getTheme?.();
    anim = false;
    for (const it of shown) anim = drawItem(it, W, H, t, th) || anim;
    dirty = false;
    return true;
  }

  return {
    set,
    draw,
    get items() {
      return items;
    },
    get active() {
      return items.some((it) => it.visible !== false);
    },
  };
}
