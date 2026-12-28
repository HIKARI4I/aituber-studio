// 拾ったコメントを、PC で動いている AITuber（既定: http://127.0.0.1:8876）に送る
const DEFAULT_SERVER = 'http://127.0.0.1:8876';

async function settings() {
  const r = await chrome.storage.local.get(['server', 'enabled']);
  return { server: (r.server || DEFAULT_SERVER).replace(/\/+$/, ''), enabled: r.enabled === true };
}

async function setStat(patch) {
  const r = await chrome.storage.local.get(['stat']);
  await chrome.storage.local.set({ stat: { ...(r.stat || {}), ...patch } });
}

async function send(items, via) {
  const { server, enabled } = await settings();
  if (!/^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(server)) return {ok:false,error:'このPCのサーバーのみ指定できます'};
  if (!enabled) return { ok: false, error: '送信がオフになっています' };
  try {
    const res = await fetch(`${server}/api/external/comment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: 'x', via, comments: items }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    const r = await chrome.storage.local.get(['stat']);
    const st = r.stat || {};
    await setStat({ sent: (st.sent || 0) + (j.accepted || 0), lastSent: Date.now(), lastError: '' });
    return { ok: true, accepted: j.accepted };
  } catch (e) {
    const msg = String(e?.message || e);
    await setStat({ lastError: `${new Date().toLocaleTimeString()} AITuber に送れませんでした（${msg}）。AITuber が起動しているか確認してください` });
    return { ok: false, error: msg };
  }
}

async function ping() {
  const { server } = await settings();
  try {
    const res = await fetch(`${server}/api/bridge/ping`, { method:'POST', cache: 'no-store' });
    const j = await res.json();
    return { ok: j.type === 'status', character: j.character };
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

// タブごと・枠（frame）ごとのようす（ポップアップに出す）。コメント欄がページの中の枠にあることもあるため
const frameStats = new Map(); // tabId -> Map(frameId -> stats)

chrome.tabs.onRemoved.addListener((tabId) => frameStats.delete(tabId));

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === 'framestats' && sender.tab) {
    const m = frameStats.get(sender.tab.id) || new Map();
    m.set(sender.frameId ?? 0, { ...msg.stats, frameId: sender.frameId ?? 0, at: Date.now() });
    frameStats.set(sender.tab.id, m);
    return false;
  }
  if (msg.type === 'tabstats') {
    const m = frameStats.get(msg.tabId);
    const now = Date.now();
    reply({ frames: m ? [...m.values()].filter((f) => now - f.at < 10000) : [] });
    return false;
  }
  if (msg.type === 'pickdone' && sender.tab) {
    // どこか1つの枠で指定したら、ほかの枠の指定モードを終わらせる
    chrome.tabs.sendMessage(sender.tab.id, { type: 'endpick', toast: msg.toast || '' }).catch(() => {});
    return false;
  }
  if (msg.type === 'comments') {
    send(msg.items || [], msg.via || 'ws').then(reply);
    return true;
  }
  if (msg.type === 'ping') {
    ping().then(reply);
    return true;
  }
  if (msg.type === 'test') {
    send([{ id: `test-${Date.now()}`, author: 'テスト', text: 'X 連携のテストです。聞こえたら成功！' }], 'test').then(reply);
    return true;
  }
  return false;
});
