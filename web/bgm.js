// BGM（bgm フォルダの曲を流す）
// - 待機・休憩・おわりの画面では volume、配信中は live_volume。しゃべっている間は duck 倍に下げる（ダッキング）
// - 曲が終わったらサーバーに伝えて、次の曲を決めてもらう（画面が2つあっても同じ曲になるように）

export function createBGM({ ensureAudio, getBus, send, isTalking, getScene }) {
  const el = new Audio();
  el.preload = 'auto';
  el.loop = false;
  let node = null;
  let gain = null;
  let state = { playing: false, track: null, volume: 0.5, live_volume: 0.12, duck: 0.4 };
  let cur = 0; // いまの音量
  let loaded = null; // 読み込んである曲
  let wantTrack = null;
  let quietFor = 0;

  function wire() {
    if (gain) return true;
    const actx = ensureAudio();
    if (!actx) return false;
    try {
      node = actx.createMediaElementSource(el);
      gain = actx.createGain();
      gain.gain.value = 0;
      node.connect(gain);
      gain.connect(getBus());
      return true;
    } catch (e) {
      console.warn('BGM の準備に失敗しました', e);
      return false;
    }
  }

  el.addEventListener('ended', () => send({ type: 'bgm_ended', track: loaded }));
  el.addEventListener('error', () => {
    if (loaded) send({ type: 'bgm_error', track: loaded });
  });

  function load(track) {
    loaded = track;
    el.src = `/bgm/${encodeURIComponent(track)}`;
    el.currentTime = 0;
    el.play().catch(() => {});
  }

  return {
    set(msg) {
      state = { ...state, ...msg };
      wantTrack = state.playing ? state.track : null;
      wire();
    },
    get track() {
      return state.playing ? state.track : null;
    },
    update(dt) {
      if (!gain && !wire()) return;
      const live = (getScene() || 'live') === 'live';
      let target = 0;
      if (state.playing && wantTrack) {
        target = live ? state.live_volume * (isTalking() ? state.duck : 1) : state.volume;
      }
      // 曲を替えるときは、いったん小さくしてから替える
      const switching = wantTrack && loaded !== wantTrack;
      if (switching) target = 0;
      const rate = target < cur ? (switching ? 5 : 6) : 1.6; // 下げるのは速く、上げるのはゆっくり
      cur += (target - cur) * (1 - Math.exp(-dt * rate));
      if (cur < 0.0005) cur = 0;
      gain.gain.value = cur;
      if (switching && cur < 0.01) {
        load(wantTrack);
        return;
      }
      if (target > 0 && el.paused && loaded) el.play().catch(() => {});
      quietFor = cur === 0 && target === 0 ? quietFor + dt : 0;
      if (quietFor > 1 && !el.paused) el.pause();
    },
  };
}
