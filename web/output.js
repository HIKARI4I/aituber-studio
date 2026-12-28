// 配信画面（/avatar?out=1）: 3D・字幕・コメント・名札・シーンの画面を1枚のキャンバスにまとめて、
// その映像と音を MediaRecorder で動画にし、WebSocket でサーバーへ送る（サーバーの ffmpeg が配信・録画する）
import { clamp, fitFont, panel, wrap, wrapBalanced } from './draw2d.js';

export function createOutput({ W, H, getLayers, getTheme, styleCanvas }) {
  const canvas = document.createElement('canvas');
  canvas.id = 'out-canvas';
  canvas.width = W;
  canvas.height = H;
  document.body.prepend(canvas);
  styleCanvas(canvas);
  const g = canvas.getContext('2d', { alpha: false });
  const $ = (id) => document.getElementById(id);
  const fx = { sub: 0, cmt: 0, plate: 0, subText: '', cmtItems: [], plateHTML: '' };
  let last = performance.now();

  // ---------------------------------------------------------------- 字幕・コメント・名札（DOM の状態を読んで描く）
  function readDom(dt) {
    const live = (document.body.dataset.scene || 'live') === 'live';
    const sub = $('subtitle');
    const cmt = $('comment');
    const plate = $('stage-title');
    const k = 1 - Math.exp(-dt / 0.09); // CSS の .25s くらい
    const subOn = sub.classList.contains('show');
    const cmtOn = cmt.classList.contains('show');
    const plateOn = live && plate.classList.contains('show');
    if (subOn) {
      fx.subText = sub.textContent;
    }
    if (cmtOn) {
      fx.cmtItems = [...cmt.querySelectorAll('.item')].map((it) => ({
        who: it.querySelector('.who')?.firstChild?.textContent || '',
        amount: it.querySelector('.amount')?.textContent || it.querySelector('.tag')?.textContent || '', // 「ダミー」の印も同じ場所に
        text: it.querySelector('.text')?.textContent || '',
      }));
    }
    fx.sub += ((subOn ? 1 : 0) - fx.sub) * k;
    fx.cmt += ((cmtOn ? 1 : 0) - fx.cmt) * k;
    fx.plate += ((plateOn ? 1 : 0) - fx.plate) * k;
    fx.plateName = plate.querySelector('.name')?.textContent ?? plate.textContent;
    fx.plateLive = !!plate.querySelector('.live');
  }

  function drawSubtitle(th, t) {
    if (fx.sub < 0.01 || !fx.subText) return;
    const st = th.sub;
    const s = clamp(H * 0.034, 18, 46); // CSS: clamp(18px, 3.4vh, 46px)
    const lh = s * 1.45;
    const padX = (th.name === 'throne' ? 1.6 : 1.1) * s;
    const padY = (th.name === 'throne' ? 0.6 : 0.55) * s;
    const maxW = Math.min(W * 0.86, 1400 * (H / 1080)) - padX * 2;
    g.font = `${st.weight || 700} ${s}px ${th.font}`;
    const lines = (th.name === 'throne' ? wrapBalanced : wrap)(g, fx.subText, maxW).slice(-4);
    const tw = Math.max(...lines.map((l) => g.measureText(l).width));
    const bw = tw + padX * 2;
    const bh = lines.length * lh + padY * 2;
    const x = W / 2 - bw / 2;
    const y = H - H * 0.05 - bh + (1 - fx.sub) * 12;
    g.save();
    g.globalAlpha = fx.sub;
    panel(g, x, y, bw, bh, st, s, t);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = st.fg;
    g.shadowColor = st.textGlow || 'rgba(0,0,0,0.35)';
    g.shadowBlur = st.textGlow ? s * 0.28 : s * 0.15;
    g.shadowOffsetY = st.textGlow ? 0 : 2;
    lines.forEach((l, i) => g.fillText(l, W / 2, y + padY + lh * (i + 0.5)));
    g.restore();
  }

  function drawComment(th) {
    if (fx.cmt < 0.01 || !fx.cmtItems.length) return;
    const st = th.cmt;
    const s = clamp(H * 0.023, 14, 30);
    const padX = (th.name === 'throne' ? 1.0 : 0.9) * s;
    const padTop = (th.name === 'throne' ? 0.65 : 0.6) * s;
    const padBot = (th.name === 'throne' ? 0.75 : 0.7) * s;
    const maxW = Math.min(W * 0.42, 720 * (H / 1080)) - padX * 2 - s * 0.35;
    const blocks = [];
    let tw = 0;
    for (const it of fx.cmtItems.slice(0, 3)) {
      g.font = `700 ${s * 0.78}px ${th.font}`;
      const who = `${st.star ? '✦ ' : ''}${it.who}`;
      const ww = g.measureText(who).width + (it.amount ? g.measureText(it.amount).width + s : 0);
      g.font = `600 ${s}px ${th.font}`;
      const lines = wrap(g, it.text, maxW).slice(0, 4);
      tw = Math.max(tw, ww, ...lines.map((l) => g.measureText(l).width));
      blocks.push({ who, amount: it.amount, lines });
    }
    const lh = s * 1.4;
    let h = padTop + padBot;
    blocks.forEach((b, i) => (h += s * 0.78 * 1.4 + s * 0.15 + b.lines.length * lh + (i ? s * 0.45 : 0)));
    const bw = Math.min(tw + padX * 2 + s * 0.35, maxW + padX * 2 + s * 0.35);
    const x = W * 0.03;
    const y = H * 0.04 - (1 - fx.cmt) * 10;
    g.save();
    g.globalAlpha = fx.cmt;
    panel(g, x, y, bw, h, st, s);
    g.textAlign = 'left';
    g.textBaseline = 'top';
    let cy = y + padTop;
    const tx = x + padX + s * 0.35;
    blocks.forEach((b, i) => {
      if (i) cy += s * 0.45;
      g.font = `700 ${s * 0.78}px ${th.font}`;
      if (st.star) {
        g.fillStyle = st.star;
        g.fillText('✦ ', tx, cy);
        g.fillStyle = st.who;
        g.fillText(b.who.slice(2), tx + g.measureText('✦ ').width, cy);
      } else {
        g.fillStyle = st.who;
        g.fillText(b.who, tx, cy);
      }
      if (b.amount) {
        const ax = tx + g.measureText(b.who).width + s * 0.5;
        const aw = g.measureText(b.amount).width + s * 0.9;
        g.fillStyle = th.name === 'throne' ? th.gold : '#ffb300';
        g.fillRect(ax, cy - s * 0.05, aw, s * 0.95);
        g.fillStyle = th.name === 'throne' ? '#2a1500' : '#3a2a00';
        g.fillText(b.amount, ax + s * 0.45, cy);
      }
      cy += s * 0.78 * 1.4 + s * 0.15;
      g.font = `600 ${s}px ${th.font}`;
      g.fillStyle = st.fg;
      if (st.textGlow) {
        g.shadowColor = st.textGlow;
        g.shadowBlur = s * 0.3;
      }
      for (const l of b.lines) {
        g.fillText(l, tx, cy + (lh - s) / 2);
        cy += lh;
      }
      g.shadowBlur = 0;
    });
    g.restore();
  }

  function drawPlate(th, t) {
    if (fx.plate < 0.01 || !fx.plateName) return;
    const st = th.plate;
    const throne = th.name === 'throne';
    const s = throne ? clamp(H * 0.025, 14, 32) : clamp(H * 0.026, 14, 34);
    g.font = `${throne ? 700 : 800} ${s}px ${th.font}`;
    const nameW = g.measureText(fx.plateName).width + fx.plateName.length * s * (throne ? 0.12 : 0.04);
    const liveS = s * 0.62;
    const liveW = throne && fx.plateLive ? liveS * 4.6 + s * 0.7 : 0;
    const padL = throne ? s * 0.8 : s * 1.1;
    const padR = s * 1.1;
    const bw = padL + liveW + nameW + padR;
    const bh = s * 1.5 + (throne ? s * 0.35 : s * 0.45);
    const x = W - W * 0.03 - bw;
    const y = H * 0.04;
    g.save();
    g.globalAlpha = fx.plate;
    panel(g, x, y, bw, bh, st, s);
    g.textBaseline = 'middle';
    let cx = x + padL;
    if (liveW) {
      const lh = liveS * 1.7;
      g.fillStyle = st.live || '#b3121b';
      g.fillRect(cx, y + bh / 2 - lh / 2, liveS * 4.6, lh);
      g.fillStyle = `rgba(255,255,255,${0.25 + 0.75 * (0.5 + 0.5 * Math.cos(t * Math.PI * 2 / 1.6))})`;
      g.beginPath();
      g.arc(cx + liveS * 0.95, y + bh / 2, liveS * 0.3, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#ffffff';
      g.font = `800 ${liveS}px "BIZ UDPGothic","Yu Gothic UI",sans-serif`;
      g.textAlign = 'left';
      if ('letterSpacing' in g) g.letterSpacing = `${liveS * 0.14}px`;
      g.fillText('LIVE', cx + liveS * 1.55, y + bh / 2 + 1);
      if ('letterSpacing' in g) g.letterSpacing = '0px';
      cx += liveW;
    }
    g.fillStyle = st.fg;
    g.textAlign = 'left';
    g.font = `${throne ? 700 : 800} ${s}px ${th.font}`;
    if ('letterSpacing' in g) g.letterSpacing = `${s * (throne ? 0.12 : 0.04)}px`;
    if (throne) {
      g.shadowColor = 'rgba(255,110,40,0.35)';
      g.shadowBlur = s * 0.3;
    }
    g.fillText(fx.plateName, cx, y + bh / 2 + 1);
    if ('letterSpacing' in g) g.letterSpacing = '0px';
    g.restore();
  }

  // ---------------------------------------------------------------- 1コマ分をまとめる
  let composed = 0; // まとめた回数（配信画面のようすをサーバーに知らせる）
  function compose(t) {
    composed++;
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    readDom(dt);
    const th = getTheme();
    const L = getLayers();
    g.globalAlpha = 1;
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    g.drawImage(L.gl, 0, 0, W, H);
    drawPlate(th, t);
    drawComment(th);
    drawSubtitle(th, t);
    if (L.scene && L.sceneActive) g.drawImage(L.scene, 0, 0, W, H);
    if (L.text && L.textActive) g.drawImage(L.text, 0, 0, W, H); // 透過文字はいちばん上
  }

  // ---------------------------------------------------------------- 録画して送る
  const cap = { rec: null, ws: null, session: 0 };
  function pickType() {
    const types = ['video/webm;codecs=h264,opus', 'video/webm;codecs=avc1,opus', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'];
    return types.find((x) => window.MediaRecorder && MediaRecorder.isTypeSupported(x)) || '';
  }

  async function start(msg, audioStream) {
    stop();
    const session = msg.session;
    cap.session = session;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws/stream?session=${session}`);
    ws.binaryType = 'arraybuffer';
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error('サーバーにつながりません'));
      setTimeout(() => reject(new Error('サーバーにつながりません')), 6000);
    });
    if (cap.session !== session) {
      ws.close();
      return;
    }
    const video = canvas.captureStream(msg.fps || 30);
    const tracks = [...video.getVideoTracks(), ...(audioStream ? audioStream.getAudioTracks() : [])];
    const type = pickType();
    const rec = new MediaRecorder(new MediaStream(tracks), { mimeType: type || undefined, videoBitsPerSecond: msg.vbps || 12000000, audioBitsPerSecond: 192000 });
    let sent = 0;
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size && ws.readyState === WebSocket.OPEN) {
        sent += e.data.size;
        ws.send(e.data);
      }
    };
    // 2 秒ごとに、配信画面のようす（隠れていないか・描けているか）をサーバーへ
    let lastCount = composed;
    let lastAt = performance.now();
    const statTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const now = performance.now();
      const fps = ((composed - lastCount) * 1000) / Math.max(1, now - lastAt);
      lastCount = composed;
      lastAt = now;
      ws.send(JSON.stringify({ type: 'stat', hidden: document.hidden, fps: Math.round(fps * 10) / 10, sent, rec: rec.state }));
    }, 2000);
    rec.onstop = () => setTimeout(() => ws.readyState === WebSocket.OPEN && ws.close(1000), 400);
    ws.onclose = () => {
      clearInterval(statTimer);
      if (cap.ws === ws) {
        cap.ws = null;
        if (rec.state !== 'inactive') rec.stop();
        video.getTracks().forEach((tr) => tr.stop());
      }
    };
    rec.start(200);
    cap.rec = rec;
    cap.ws = ws;
    console.info('配信の映像を送りはじめました', type, `${W}x${H}`);
  }

  function stop() {
    const { rec } = cap;
    cap.session = 0;
    if (rec && rec.state !== 'inactive') rec.stop();
    cap.rec = null;
  }

  return { canvas, compose, start, stop, get capturing() { return !!cap.rec && cap.rec.state === 'recording'; } };
}
