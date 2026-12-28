const $ = (id) => document.getElementById(id);
const DEFAULT_SERVER = 'http://127.0.0.1:8876';
let tabStats = null;
let frames = [];

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

// ページの中で動く部分がいないとき（拡張機能を更新したあと、ページを再読み込みしていないなど）は、その場で入れる
async function ensureContent(tab) {
  const ask = () => chrome.tabs.sendMessage(tab.id, { type: 'stats' }, { frameId: 0 }).catch(() => null);
  let st = await ask();
  if (st) return st;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['hook.js'], world: 'MAIN' }).catch(() => {});
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] });
  } catch (e) {
    return null;
  }
  await new Promise((r) => setTimeout(r, 400));
  st = await ask();
  return st;
}

function onX(url) {
  return /^https:\/\/([a-z]+\.)?(x|twitter)\.com\//.test(url || '');
}

async function refresh() {
  const r = await chrome.storage.local.get(['server', 'enabled', 'stat']);
  if (document.activeElement !== $('server')) $('server').value = r.server || DEFAULT_SERVER;
  $('enabled').checked = r.enabled === true;
  const st = r.stat || {};
  $('s-sent').textContent = st.sent ?? 0;
  $('err').textContent = st.lastError || '';

  const p = await chrome.runtime.sendMessage({ type: 'ping' });
  $('dot').className = `dot ${p?.ok ? 'ok' : 'bad'}`;
  $('conn').innerHTML = p?.ok ? `<span class="ok">つながっています</span>（${p.character || 'AITuber'}）` : 'つながっていません。AITuber（start.bat）を起動してください';

  const tab = await activeTab();
  if (!tab || !onX(tab.url)) {
    $('page-hint').textContent = 'X の配信ページ（自分のライブ）を開いてください';
    $('s-ws').textContent = '-';
    $('s-dom').textContent = '-';
    return;
  }
  tabStats = await ensureContent(tab);
  if (!tabStats) {
    $('page-hint').textContent = 'このページを再読み込みしてください（拡張機能を入れる前に開いたページでは動きません）';
    return;
  }
  // ページの中の枠（iframe）のぶんも合わせる
  const r2 = await chrome.runtime.sendMessage({ type: 'tabstats', tabId: tab.id }).catch(() => null);
  frames = (r2?.frames || []).filter((f) => f.live);
  const sum = (k) => frames.reduce((a, f) => a + (f[k] || 0), 0);
  const ws = frames.length ? sum('ws') : tabStats.ws;
  const dom = frames.length ? sum('dom') : tabStats.dom;
  const picked = frames.some((f) => f.picked) || tabStats.picked;
  const attached = frames.some((f) => f.attached) || tabStats.attached;
  if (!tabStats.live && !frames.length) {
    $('page-hint').textContent = 'ここはライブ配信のページではないので、コメントは拾いません（タイムラインや DM は読みません）';
    $('s-ws').textContent = '-';
    $('s-dom').textContent = '-';
    return;
  }
  $('s-ws').textContent = ws;
  $('s-dom').textContent = dom;
  const auto = frames.some((f) => f.auto) || tabStats.auto;
  $('picked').textContent = picked ? (attached ? '指定ずみ（見ています）' : '指定ずみ（欄が見つかりません）') : auto ? '「ライブチャット」の欄を自動で見ています' : '';
  $('page-hint').textContent = ws + dom > 0 ? 'コメントを拾えています' : 'コメントが来るのを待っています。しばらく来なければ下の「クリックで指定」を試してください';
}

$('save').onclick = async () => {
  const v = $('server').value.trim() || DEFAULT_SERVER;
  await chrome.storage.local.set({ server: v });
  refresh();
};
$('enabled').onchange = () => chrome.storage.local.set({ enabled: $('enabled').checked });
$('pick').onclick = async () => {
  const tab = await activeTab();
  if (!tab || !onX(tab.url)) {
    $('page-hint').textContent = 'X の配信ページで押してください';
    return;
  }
  if (!(await ensureContent(tab))) {
    $('page-hint').textContent = 'このページを再読み込み（F5）してから、もう一度押してください';
    return;
  }
  const r = await chrome.tabs.sendMessage(tab.id, { type: 'pick' }).catch(() => null); // ページの中の枠にも届く
  if (!r?.ok) {
    $('page-hint').textContent = '指定を始められませんでした。ページを再読み込み（F5）してから、もう一度押してください';
    return;
  }
  window.close();
};
$('unpick').onclick = async () => {
  const tab = await activeTab();
  if (tab) await chrome.tabs.sendMessage(tab.id, { type: 'unpick' }).catch(() => {});
  refresh();
};
$('test').onclick = async () => {
  const r = await chrome.runtime.sendMessage({ type: 'test' });
  $('err').innerHTML = r?.ok ? '<span class="ok">送りました</span>' : `送れませんでした: ${r?.error || ''}`;
};
$('diag').onclick = async () => {
  // 画面を開いてすぐ押されたときのために、その場で最新のようすを聞き直す
  const tab = await activeTab();
  if (tab && onX(tab.url)) {
    tabStats = (await ensureContent(tab)) || tabStats;
    const r2 = await chrome.runtime.sendMessage({ type: 'tabstats', tabId: tab.id }).catch(() => null);
    frames = (r2?.frames || []).filter((f) => f.live);
  }
  const r = await chrome.storage.local.get(['stat']);
  const brief = (f) => f && { url: f.url, top: f.top, live: f.live, ws: f.ws, dom: f.dom, picked: f.picked, attached: f.attached, rows: f.rows, muts: f.muts, sel: f.sel, lastRows: f.lastRows, wsUrls: f.wsUrls, netUrls: f.netUrls, samples: f.samples };
  const info = {
    version: chrome.runtime.getManifest().version,
    page: tabStats?.url,
    shape: tabStats?.shape,
    top: brief(tabStats),
    auto: tabStats?.auto,
    pickPath: tabStats?.pickPath,
    frames: frames.filter((f) => !f.top).map(brief),
    lastError: r.stat?.lastError,
  };
  try {
    await navigator.clipboard.writeText(JSON.stringify(info, null, 2));
    $('diag-msg').textContent = 'コピーしました。Claude に貼ってください';
  } catch (e) {
    $('diag-msg').textContent = 'コピーできませんでした';
  }
};

refresh();
setInterval(refresh, 2000);
