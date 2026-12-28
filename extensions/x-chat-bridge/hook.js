// ページの中で動く部分: ライブ配信のコメントが流れてくる通信（WebSocket）をのぞいて、コメントを拾う。
// 拾ったコメントは window.postMessage で content.js に渡す（ここからは AITuber に直接は送れないため）。
(() => {
  if (window.__aituberXHook) return;
  window.__aituberXHook = true;

  // ライブのコメントの通信だけを見る（X のライブは Periscope 由来のチャットを使っている）
  // DM などほかの通信を拾って読み上げてしまわないように、接続先をしぼっている
  const CHAT_URL = /pscp\.tv|periscope|chatman|chatapi|chatnow/i;
  const post = (msg) => {
    try {
      window.postMessage({ __aituberX: 1, ...msg }, '*');
    } catch (e) {
      /* noop */
    }
  };

  // JSON の中に JSON 文字列が入れ子になっているので、ほどいていく
  function deepParse(x, depth = 0) {
    if (typeof x === 'string') {
      const s = x.trim();
      if (depth < 5 && s.length > 1 && (s[0] === '{' || s[0] === '[')) {
        try {
          return deepParse(JSON.parse(s), depth + 1);
        } catch (e) {
          return x;
        }
      }
      return x;
    }
    if (Array.isArray(x)) return x.map((v) => deepParse(v, depth));
    if (x && typeof x === 'object') {
      const o = {};
      for (const k of Object.keys(x)) o[k] = deepParse(x[k], depth);
      return o;
    }
    return x;
  }

  // 「本文 + 名前」をもつ部分を探す
  function collect(o, parent, out, url, depth = 0) {
    if (!o || typeof o !== 'object' || depth > 10) return;
    if (Array.isArray(o)) {
      for (const v of o) collect(v, parent, out, url, depth + 1);
      return;
    }
    const body = o.body ?? o.text ?? o.message;
    if (typeof body === 'string' && body.trim() && body.length < 800 && (o.type === undefined || o.type === 1 || o.type === 'chat')) {
      const sender = (parent && (parent.sender || parent.user)) || o.sender || o.user || {};
      const name = o.displayName || o.display_name || sender.display_name || sender.displayName || sender.name || o.username || sender.username || sender.screen_name;
      const handle = o.username || sender.username || sender.screen_name || '';
      if (name) {
        out.push({
          id: String(o.uuid || (parent && parent.uuid) || o.id || ''),
          author: String(name),
          handle: String(handle),
          text: body.trim(),
        });
        return;
      }
    }
    for (const k of Object.keys(o)) collect(o[k], o, out, url, depth + 1);
  }

  const samples = {};
  function handle(url, data) {
    if (!CHAT_URL.test(url)) return;
    if (typeof data !== 'string' || data.length > 200000) return;
    const s = data.trim();
    if (s[0] !== '{' && s[0] !== '[') return;
    let obj;
    try {
      obj = deepParse(s);
    } catch (e) {
      return;
    }
    const out = [];
    collect(obj, null, out, url);
    if (out.length) {
      post({ kind: 'chat', via: 'ws', url, items: out });
    } else {
      // 診断用: コメントの通信らしいのに拾えなかったものを少しだけ残す
      samples[url] = samples[url] || 0;
      if (samples[url] < 3) {
        samples[url]++;
        post({ kind: 'sample', url, data: s.slice(0, 600) });
      }
    }
  }

  // fetch / XHR はのぞかない（配信の映像の通信までのぞいてしまい、Live Studio の映像が重くなって遅れていくため）

  const NativeWS = window.WebSocket;
  if (!NativeWS) return;
  class HookedWebSocket extends NativeWS {
    constructor(url, protocols) {
      super(url, protocols);
      const u = String(url);
      post({ kind: 'ws', url: u.split('?')[0].slice(0, 200) });
      this.addEventListener('message', (ev) => {
        try {
          const d = ev.data;
          if (typeof d === 'string') handle(u, d);
          else if (d instanceof ArrayBuffer) handle(u, new TextDecoder().decode(d));
          else if (d instanceof Blob) d.text().then((t) => handle(u, t)).catch(() => {});
        } catch (e) {
          /* noop */
        }
      });
    }
  }
  try {
    window.WebSocket = HookedWebSocket;
  } catch (e) {
    /* noop */
  }
})();
