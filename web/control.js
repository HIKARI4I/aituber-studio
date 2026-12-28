// AITuber 操作パネル
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hhmmss = (t) => new Date(t * 1000).toLocaleTimeString('ja-JP', { hour12: false });
  const MAX_ITEMS = 150;

  const STATE_LABEL = { idle: '待機中', thinking: '考え中', speaking: '発話中', paused: '一時停止中', offline: '未接続' };
  const CMT_STATUS = {
    queued: ['待機', 'wait'], picked: ['応答中', 'ok'], done: ['応答済', ''], expired: ['期限切れ', ''],
    dropped: ['破棄', ''], ignored: ['無視', ''], blocked: ['NG', 'bad'],
  };
  const commentEls = new Map();
  let status = {};
  let currentTurn = null;
  const faceNames = {}; // 表情名 → 説明（モデルに追加した表情）

  // ---------------------------------------------------------------- 共通
  async function api(path, body) {
    try {
      const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
      if (!r.ok) throw new Error(await r.text());
      return await r.json();
    } catch (e) {
      toast(`エラー: ${e.message}`);
      return null;
    }
  }

  let toastTimer;
  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }

  function prepend(feed, el) {
    feed.prepend(el);
    while (feed.children.length > MAX_ITEMS) feed.lastElementChild.remove();
  }

  // ---------------------------------------------------------------- 状態表示
  function renderStatus(s) {
    status = s;
    const st = s.paused && s.state === 'idle' ? 'paused' : s.state || 'idle';
    $('state').dataset.s = st;
    $('state-text').textContent = STATE_LABEL[st] || st;
    $('m-char').textContent = s.character || '-';
    if ('theme' in s) $('m-theme').textContent = s.theme || 'なし';
    const ls = s.llm_status || 'OK';
    $('m-llm').innerHTML = `${esc(s.llm || '-')}${ls === 'OK' ? '' : ` <span class="pill ${ls === '未確認' || ls.startsWith('ダウンロード中') ? 'wait' : 'bad'}">${esc(ls)}</span>`}`;
    const tts = s.tts || {};
    $('m-tts').innerHTML = `${esc(tts.model || '-')}${tts.style ? ` / ${esc(tts.style)}` : ''} <span class="pill ${['OK','字幕のみ'].includes(tts.status) ? 'ok' : tts.status === '未確認' ? 'wait' : 'bad'}">${esc(tts.status || '?')}${tts.last_ms ? ` ${tts.last_ms}ms` : ''}</span>`;
    $('m-avatars').textContent = s.audio_avatars !== undefined ? `${s.avatars}（音声 ${s.audio_avatars}）` : s.avatars;
    $('m-queue').textContent = s.queue ?? 0;
    $('m-sources').innerHTML = (s.sources || [])
      .map((src) => {
        const ok = /受信中/.test(src.status);
        const wait = /待ち|接続中/.test(src.status);
        return `<span class="pill ${ok ? 'ok' : wait ? 'wait' : 'bad'}">${esc(src.name)}: ${esc(src.status)}</span>`;
      })
      .join(' ');
    $('btn-pause').textContent = s.paused ? '▶ 再開' : '⏸ 一時停止';
    $('btn-pause').classList.toggle('on', !!s.paused);
    $('btn-idle').textContent = `雑談 ${s.idle_enabled ? 'ON' : 'OFF'}`;
    $('btn-idle').classList.toggle('on', !!s.idle_enabled);
    if (s.idle_interval !== undefined && document.activeElement !== $('idle-interval')) {
      const sel = $('idle-interval');
      const v = String(Math.round(s.idle_interval));
      if (![...sel.options].some((o) => o.value === v)) sel.add(new Option(`${v}秒`, v));
      sel.value = v;
    }
  }

  // ---------------------------------------------------------------- コメント
  function addComment(c, st) {
    const el = document.createElement('div');
    el.className = 'cmt';
    el.dataset.st = st;
    const plat = c.platform || 'manual';
    el.innerHTML = `<div class="top"><span class="plat ${esc(plat)}">${esc(plat === 'manual' ? 'テスト' : plat === 'x' ? 'X' : plat === 'dummy' ? 'ダミー' : plat)}</span><span class="who">${esc(c.author)}</span>${c.amount ? `<span class="amount">${esc(c.amount)}</span>` : ''}<span>${hhmmss(c.received_at)}</span><span class="badge"></span></div><div class="txt">${esc(c.text)}</div>`;
    setCommentStatus(el, st);
    commentEls.set(c.id, el);
    if (commentEls.size > MAX_ITEMS * 2) commentEls.delete(commentEls.keys().next().value);
    prepend($('comments'), el);
  }

  function setCommentStatus(el, st) {
    el.dataset.st = st;
    const [label, cls] = CMT_STATUS[st] || [st, ''];
    el.querySelector('.badge').innerHTML = `<span class="pill ${cls}">${esc(label)}</span>`;
  }

  // ---------------------------------------------------------------- 発話
  function startTurn(m) {
    const el = document.createElement('div');
    el.className = 'turn';
    let head = '';
    if (m.kind === 'reply') head = (m.comments || []).map((c) => `<b>${esc(c.author)}</b>「${esc(c.text)}」`).join(' / ');
    else if (m.kind === 'idle') head = '<b>雑談</b>（コメントなし）';
    else if (m.kind === 'instruct') head = `<b>指示</b>「${esc(m.instruction || '')}」`;
    else if (m.kind === 'say') head = '<b>読み上げ</b>';
    else if (m.kind === 'game') head = '<b>ゲーム実況</b>（画面を見て）';
    el.innerHTML = `<div class="head">${hhmmss(Date.now() / 1000)}　${head}</div><div class="body"></div>`;
    currentTurn = { id: m.turn_id, el };
    prepend($('turns'), el);
  }

  function addSentence(m, blocked = false) {
    if (!currentTurn || currentTurn.id !== m.turn_id) startTurn({ turn_id: m.turn_id, kind: '' });
    const row = document.createElement('div');
    const repeat = blocked && m.reason === 'repeat';
    row.className = `sen${repeat ? ' repeat' : blocked ? ' blocked' : ''}`;
    const emo = repeat ? 'くり返し' : blocked ? 'NG' : m.emotion || 'neutral';
    const faceLabel = !blocked && m.face ? faceNames[m.face] || m.face : '';
    const ms = repeat ? '省略' : blocked ? `NG:${esc(m.word)}` : m.url ? `${m.tts_ms}ms / ${Number(m.duration).toFixed(1)}s` : '音声なし';
    row.innerHTML = `<span class="emo ${esc(emo)}" title="${esc(m.face || emo)}">${esc(faceLabel || emo)}</span><span class="txt">${esc(m.text)}</span><span class="ms">${ms}</span>`;
    currentTurn.el.querySelector('.body').appendChild(row);
  }

  function endTurn(m) {
    if (!currentTurn || currentTurn.id !== m.turn_id) return;
    if (m.reason && m.reason !== 'done') {
      let label = { skipped: 'スキップしました', error: 'エラーで中断', cut: 'コメントが来たので雑談を切り上げました' }[m.reason] || m.reason;
      if (m.reason === 'error' && m.error) label += `：${m.error}`;
      currentTurn.el.insertAdjacentHTML('beforeend', `<div class="end">— ${esc(label)}</div>`);
    }
    for (const el of commentEls.values()) if (el.dataset.st === 'picked') setCommentStatus(el, 'done');
  }

  // ---------------------------------------------------------------- ログ
  function addLog(l) {
    const el = document.createElement('div');
    el.className = `log ${l.level}`;
    el.innerHTML = `<time>${hhmmss(l.time)}</time>${esc(l.message)}`;
    prepend($('logs'), el);
  }

  // ---------------------------------------------------------------- 受信
  function handle(m) {
    switch (m.type) {
      case 'status':
        renderStatus(m);
        break;
      case 'state':
        renderStatus({ ...status, state: m.state });
        break;
      case 'comment':
        addComment(m.comment, m.status);
        break;
      case 'comment_status': {
        const el = commentEls.get(m.id);
        if (el) setCommentStatus(el, m.status);
        break;
      }
      case 'turn_start':
        startTurn(m);
        break;
      case 'sentence':
        addSentence(m);
        break;
      case 'sentence_blocked':
        addSentence(m, true);
        break;
      case 'turn_end':
        endTurn(m);
        break;
      case 'log':
        addLog(m);
        break;
      case 'translation':
        addLog({time:Date.now()/1000,level:'INFO',message:'訳 ・ '+m.author+'  '+m.text}); break;
      case 'models':
        window.dispatchEvent(new Event('library-change'));
        syncModels(); loadFaces(); break;
      case 'voice':
        renderVoice(m);
        break;
      case 'stream':
        renderStream(m);
        break;
      case 'scene':
        renderScene(m);
        break;
      case 'bgm':
        renderBgm(m);
        break;
      case 'stage': fillStage(m.stage); break;
      case 'camera':
        renderCamera(m);
        break;
      case 'theme':
        renderTheme(m);
        break;
      case 'dummy':
        renderDummy(m);
        break;
      case 'vmc':
        if (!m.bones || typeof m.bones === 'number') renderVMC(m); // アバター画面向けのボーンのデータは無視
        break;
      case 'game':
        renderGame(m);
        break;
      case 'texts':
        renderTexts(m.items || []);
        break;
      case 'history':
        for (const l of m.logs || []) addLog(l);
        for (const e of m.events || []) handle(e);
        break;
    }
  }

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws/control`);
    ws.onopen = () => {
      $('comments').innerHTML = '';
      $('turns').innerHTML = '';
      $('logs').innerHTML = '';
      commentEls.clear();
    };
    ws.onmessage = (ev) => handle(JSON.parse(ev.data));
    ws.onclose = () => {
      renderStatus({ ...status, state: 'offline', paused: false });
      setTimeout(connect, 2000);
    };
  }

  // ---------------------------------------------------------------- 操作
  $('btn-skip').onclick = () => api('/api/skip');
  $('btn-pause').onclick = () => api('/api/pause', { paused: !status.paused });
  $('btn-idle').onclick = () => api('/api/idle', { enabled: !status.idle_enabled });
  $('idle-interval').onchange = async () => {
    if (await api('/api/idle', { interval: Number($('idle-interval').value) })) toast(`雑談の間隔を ${$('idle-interval').value} 秒にしました`);
  };
  $('btn-idle-now').onclick = () => api('/api/idle', { now: true });
  $('btn-clear').onclick = async () => {
    const r = await api('/api/clear');
    if (r) toast(`${r.cleared} 件消去しました`);
  };
  $('btn-reset').onclick = async () => {
    if (await api('/api/reset-history')) toast('会話履歴をリセットしました');
  };
  $('btn-reload').onclick = async () => {
    if (await api('/api/reload')) {
      toast('再読み込みしました');
      loadFaces();
    }
  };
  $('btn-clear-feed').onclick = () => {
    $('comments').innerHTML = '';
    commentEls.clear();
  };

  async function sendComment() {
    const text = $('c-text').value.trim();
    if (!text) return;
    if (await api('/api/comment', { author: $('c-author').value.trim() || 'テスト', text })) $('c-text').value = '';
  }
  $('c-send').onclick = sendComment;

  // ---------------------------------------------------------------- ダミーコメント
  let dummy = { enabled: false, interval: 10, lines: [] };
  function renderDummy(m) {
    dummy = m;
    $('dm-state').textContent = m.enabled ? `流しています（${m.interval} 秒おき）` : '止まっています';
    $('dm-state').className = `pill ${m.enabled ? 'live' : ''}`;
    $('dm-toggle').textContent = m.enabled ? '■ 止める' : '▶ 流す';
    if (document.activeElement !== $('dm-interval')) $('dm-interval').value = m.interval;
    if (document.activeElement !== $('dm-lines') && !$('dm-lines').dataset.dirty) $('dm-lines').value = (m.lines || []).join('\n');
    $('dm-count').textContent = `${(m.lines || []).length} 個`;
  }
  // ---------------------------------------------------------------- ゲーム実況
  let gameInfo = {};
  let gameFrameAt = 0;
  const fmtClock = (t) => new Date(t * 1000).toLocaleTimeString('ja-JP', { hour12: false });
  function renderGame(m) {
    gameInfo = { ...gameInfo, ...m };
    const g = gameInfo;
    const st = $('gm-state');
    st.textContent = g.on ? (g.error ? '画面を撮れません' : !g.vision_ok ? '画面を読めません' : `実況中（${g.interval} 秒おき）`) : 'OFF';
    st.className = `pill ${g.on ? (g.error || !g.vision_ok ? 'bad' : 'ok') : ''}`;
    $('gm-toggle').textContent = g.on ? '■ ゲーム実況をやめる' : '▶ ゲーム実況を始める';
    $('gm-look').disabled = !g.on;
    const keep = (id, v) => {
      if (document.activeElement !== $(id) && v !== undefined && v !== null) $(id).value = v;
    };
    keep('gm-title', g.title);
    keep('gm-source', g.source === 'file' ? 'screen' : g.source);
    keep('gm-window', g.window);
    keep('gm-obs', g.obs_source);
    keep('gm-role', g.role);
    keep('gm-player', g.player);
    if (g.interval !== undefined && document.activeElement !== $('gm-interval')) {
      const sel = $('gm-interval');
      const v = String(Math.round(g.interval));
      if (![...sel.options].some((o) => o.value === v)) sel.add(new Option(`${v}秒`, v));
      sel.value = v;
    }
    if (Array.isArray(g.monitors)) {
      const sel = $('gm-monitor');
      const opts = g.monitors.length ? g.monitors : [{ index: 1, width: 0, height: 0 }];
      sel.innerHTML = opts.map((x) => `<option value="${x.index}">モニター${x.index}${x.width ? `（${x.width}×${x.height}）` : ''}</option>`).join('');
    }
    if (g.monitor !== undefined && document.activeElement !== $('gm-monitor')) $('gm-monitor').value = String(g.monitor);
    const src = $('gm-source').value;
    $('gm-monitor').style.display = src === 'screen' ? '' : 'none';
    $('gm-window').style.display = src === 'window' ? '' : 'none';
    $('gm-obs').style.display = src === 'obs' ? '' : 'none';
    $('gm-player').style.display = $('gm-role').value === 'watch' ? '' : 'none';
    let hint = '';
    if (g.error) hint = g.error;
    else if (!g.vision_ok) hint = 'いまの LLM は画像を読めないようです（config.yaml の llm.model を qwen3.5 など画像が読めるモデルに）';
    else if (g.frame_at) hint = `最後に見た画面: ${fmtClock(g.frame_at)}${g.change !== null && g.change !== undefined ? `（前からの変化 ${g.change}）` : ''}`;
    else hint = 'ゲームを映してから「画面を撮ってみる」で、AI に見せる画面を確かめられます';
    if (src === 'obs' && !g.obs_password_set) hint += '（OBS の WebSocket にパスワードがあるときは、config.yaml の game.obs.password に書いてください）';
    $('gm-hint').textContent = hint;
    if (g.frame_at && g.frame_at !== gameFrameAt) {
      gameFrameAt = g.frame_at;
      $('gm-frame').src = `/api/game/frame.jpg?t=${g.frame_at}`;
      $('gm-frame').style.display = '';
    }
  }
  async function gameSet(body) {
    const r = await api('/api/game', body);
    if (r) renderGame(r);
  }
  $('gm-toggle').onclick = () => gameSet({ on: !gameInfo.on, title: $('gm-title').value.trim() });
  $('gm-look').onclick = async () => {
    if (await api('/api/game/look', {})) toast('画面を見て話します（いまの話が終わってから）');
  };
  $('gm-test').onclick = async () => {
    const r = await api('/api/game/test', {});
    if (r) renderGame(r);
  };
  $('gm-title').onchange = () => gameSet({ title: $('gm-title').value.trim() });
  $('gm-source').onchange = () => gameSet({ source: $('gm-source').value });
  $('gm-monitor').onchange = () => gameSet({ monitor: Number($('gm-monitor').value) });
  $('gm-window').onchange = () => gameSet({ window: $('gm-window').value.trim() });
  $('gm-obs').onchange = () => gameSet({ obs_source: $('gm-obs').value.trim() });
  $('gm-interval').onchange = () => gameSet({ interval: Number($('gm-interval').value) });
  $('gm-role').onchange = () => gameSet({ role: $('gm-role').value });
  $('gm-player').onchange = () => gameSet({ player: $('gm-player').value.trim() });
  fetch('/api/game')
    .then((r) => r.json())
    .then(renderGame)
    .catch(() => {});

  // ---------------------------------------------------------------- ハンドトラッキング（VMC）
  let vmcInfo = {};
  function renderVMC(m) {
    vmcInfo = m;
    const st = $('vmc-state');
    st.textContent = m.enabled ? (m.error ? '受信できません' : m.status || '') : '止まっています';
    st.className = `pill ${m.enabled ? (m.error ? 'bad' : m.live ? 'ok' : 'wait') : ''}`;
    $('vmc-toggle').textContent = m.enabled ? '■ 止める' : '▶ 受け取る';
    if (document.activeElement !== $('vmc-apply')) $('vmc-apply').value = m.apply || 'hands';
    $('vmc-mirror').checked = !!m.mirror;
    $('vmc-hint').textContent = m.error
      ? m.error
      : m.live
        ? `${m.sender} から受け取っています（ボーン ${m.bones} 本）`
        : `Webcam Motion Capture の「外部アプリに送信」で、データ形式 VMC・IP 127.0.0.1・ポート ${m.port || 39539} にして送信開始`;
  }
  $('vmc-toggle').onclick = async () => {
    const r = await api('/api/vmc', { enabled: !vmcInfo.enabled });
    if (r) renderVMC(r);
  };
  $('vmc-apply').onchange = async () => {
    const r = await api('/api/vmc', { apply: $('vmc-apply').value });
    if (r) renderVMC(r);
  };
  $('vmc-mirror').onchange = async () => {
    const r = await api('/api/vmc', { mirror: $('vmc-mirror').checked });
    if (r) renderVMC(r);
  };

  $('dm-toggle').onclick = async () => {
    const r = await api('/api/dummy', { enabled: !dummy.enabled, interval: Number($('dm-interval').value) || 10 });
    if (r) renderDummy(r);
  };
  $('dm-interval').onchange = async () => {
    const r = await api('/api/dummy', { interval: Number($('dm-interval').value) || 10 });
    if (r) renderDummy(r);
  };
  $('dm-lines').oninput = () => ($('dm-lines').dataset.dirty = '1');
  $('dm-save').onclick = async () => {
    const r = await api('/api/dummy', { lines: $('dm-lines').value });
    if (r) {
      delete $('dm-lines').dataset.dirty;
      renderDummy(r);
      toast(`ダミーコメントを ${r.lines.length} 個にしました`);
    }
  };
  $('c-text').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) sendComment();
  });

  let sayMode = 'instruct';
  for (const b of $('say-mode').querySelectorAll('button')) {
    b.onclick = () => {
      sayMode = b.dataset.m;
      for (const x of $('say-mode').querySelectorAll('button')) x.classList.toggle('sel', x === b);
      $('say-emo').disabled = sayMode !== 'say';
      $('say-hint').textContent = sayMode === 'say' ? '書いた文をそのまま読み上げます' : '指示は会話の流れに沿ってAIが話します';
      $('say-text').placeholder = sayMode === 'say' ? '例: みんな、今日も来てくれてありがとう！' : '例: そろそろ次のゲームの話題に移って（視聴者には見えません）';
    };
  }
  $('say-emo').disabled = true;
  $('say-send').onclick = async () => {
    const text = $('say-text').value.trim();
    if (!text) return;
    const ok = sayMode === 'say' ? await api('/api/say', { text, emotion: $('say-emo').value }) : await api('/api/instruct', { text });
    if (ok) {
      $('say-text').value = '';
      toast('送りました');
    }
  };

  for (const b of document.querySelectorAll('.emos button')) b.onclick = () => api('/api/emotion', { emotion: b.dataset.e });

  // モデルに追加した表情（表情タグ）: 表情テストのボタンと、「そのまま読む」の感情えらびに出す
  async function loadFaces() {
    let r = null;
    try {
      r = await (await fetch('/api/faces')).json();
    } catch (e) {
      return;
    }
    const faces = r?.faces || [];
    for (const f of faces) faceNames[f.name] = f.label;
    const groups = {};
    for (const f of faces) (groups[f.group] ||= []).push(f);
    const box = $('face-test');
    box.innerHTML = faces.length
      ? `<div class="hint" style="margin-top:8px">モデルに追加した表情（${faces.length} 個）。AI も会話に合わせて使います</div>` +
        Object.entries(groups)
          .map(([g, fs]) => `<div class="grp"><b>${esc(g)}</b><div class="btns">${fs.map((f) => `<button data-face="${esc(f.name)}" title="${esc(f.name)}">${esc(f.label)}</button>`).join('')}</div></div>`)
          .join('')
      : '';
    for (const b of box.querySelectorAll('button')) b.onclick = () => api('/api/emotion', { face: b.dataset.face });
    const sel = $('say-emo');
    sel.querySelector('optgroup.faces')?.remove();
    if (faces.length) {
      const og = document.createElement('optgroup');
      og.className = 'faces';
      og.label = '表情（モデルに追加したもの）';
      og.innerHTML = faces.map((f) => `<option value="${esc(f.name)}">${esc(f.label)}</option>`).join('');
      sel.appendChild(og);
    }
  }
  loadFaces();

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') api('/api/skip');
  });

  // ---------------------------------------------------------------- 声（音声合成モデル）
  let voice = null;
  const opts = (list, sel) => list.map((x) => `<option ${x === sel ? 'selected' : ''}>${esc(x)}</option>`).join('');
  function fillVoiceDetail(model, speaker, style) {
    const m = (voice?.models || []).find((x) => x.name === model);
    $('v-speaker').innerHTML = opts(m?.speakers || [], speaker);
    // スタイルが多いモデル（数百種）もあるので、Neutral 系を先頭に並べる
    const styles = [...(m?.styles || [])].sort((a, b) => (b === 'Neutral') - (a === 'Neutral'));
    $('v-style').innerHTML = opts(styles, style);
    $('v-speaker').disabled = !(m?.speakers || []).length || (m?.speakers || []).length < 2;
  }
  function renderVoice(v) {
    voice = v;
    const silent = v.engine === 'silent';
    for (const id of ['v-model','v-speaker','v-apply']) {
      $(id).closest('.row').style.display = silent ? 'none' : '';
    }
    const ok = v.status === 'OK';
    const label = v.engine === 'silent' ? '字幕のみ' : v.engine === 'irodori' ? 'Irodori-TTS' : v.api === 'fasttts' ? 'FastTTS' : 'SBV2 API';
    $('v-status').textContent = ok ? `${label} 接続中${v.engine === 'irodori' && v.last_ms ? `（${v.last_ms}ms）` : ''}` : `音声合成: ${v.status}`;
    if (document.activeElement !== $('v-engine')) {
      $('v-engine').innerHTML = (v.engines || [{ id: 'sbv2', label: 'Style-Bert-VITS2', ready: true }])
        .map((e) => `<option value="${e.id}" ${e.id === v.engine ? 'selected' : ''} ${e.ready ? '' : 'disabled'}>${esc(e.label)}${e.ready ? '' : '（未セットアップ: tools\\irodori\\setup_irodori.bat）'}</option>`)
        .join('');
    }
    if (document.activeElement && document.activeElement.closest && document.activeElement.closest('#v-model, #v-speaker, #v-style')) return;
    if (silent) {
      $('v-emo').textContent = '音声はオフです。音声合成サーバーを準備したらエンジンを選択してください。';
      return;
    }
    $('v-model').innerHTML = opts((v.models || []).map((m) => m.name), v.model);
    fillVoiceDetail(v.model, v.speaker, v.style);
    const em = Object.entries(v.emotion_map || {});
    $('v-emo').textContent = em.length
      ? `感情→スタイル: ${em.map(([k, x]) => `${k}→${x}`).join(' / ')}`
      : v.engine === 'irodori' && v.emotion_emoji === 'off'
        ? '声の感情: オフ（文の終わりに「ひゃー」などの声が入らないように。表情と体の動きは感情どおりに変わります）'
        : 'このモデルは感情スタイルなし（声は基本スタイルのまま、表情だけ変わります）';
  }
  $('v-engine').onchange = async () => {
    toast('音声合成を切り替えています…（起動に少しかかります）');
    const r = await api('/api/tts/engine', { engine: $('v-engine').value });
    if (r) {
      renderVoice(r);
      toast(`${r.engine === 'silent' ? '字幕のみ' : r.engine === 'irodori' ? 'Irodori-TTS' : 'Style-Bert-VITS2'} にしました`);
    }
  };
  $('v-model').onchange = () => {
    const m = (voice?.models || []).find((x) => x.name === $('v-model').value);
    fillVoiceDetail($('v-model').value, m?.speakers?.[0], (m?.styles || []).includes('Neutral') ? 'Neutral' : m?.styles?.[0]);
  };
  $('v-apply').onclick = async () => {
    const r = await api('/api/tts/voice', { model: $('v-model').value, speaker: $('v-speaker').value, style: $('v-style').value });
    if (r) {
      renderVoice(r);
      toast(`声を ${r.model} にしました`);
    }
  };
  $('v-try').onclick = async () => {
    const r = await api('/api/tts/voice', { model: $('v-model').value, speaker: $('v-speaker').value, style: $('v-style').value });
    if (!r) return;
    renderVoice(r);
    await api('/api/say', { text: '[happy]こんにちは！来てくれてありがとう。[neutral]今日はのんびりお話ししようね。[surprised]えっ、もうこんな時間？' });
  };
  $('v-copy').onclick = async () => {
    const q = (x) => `"${String(x || '').replace(/"/g, '\\"')}"`;
    const yaml = voice?.engine === 'irodori'
      ? `  engine: irodori\n  irodori:\n    voice: ${q($('v-speaker').value)}\n    style: ${q($('v-style').value)}\n`
      : `  model_name: ${q($('v-model').value)}\n  speaker_name: ${q($('v-speaker').value)}\n  style: ${q($('v-style').value)}\n`;
    try {
      await navigator.clipboard.writeText(yaml);
      toast('コピーしました（config.yaml の tts: の下に貼ってください）');
    } catch (e) {
      toast('コピーできませんでした');
    }
  };
  fetch('/api/tts/voices')
    .then((r) => r.json())
    .then(renderVoice)
    .catch(() => {});

  // ---------------------------------------------------------------- プレビュー
  const store = {
    get(k, d) {
      try {
        const v = localStorage.getItem(k);
        return v === null ? d : v === '1';
      } catch (e) {
        return d;
      }
    },
    set(k, v) {
      try {
        localStorage.setItem(k, v ? '1' : '0');
      } catch (e) {
        /* noop */
      }
    },
  };
  $('pv-audio').checked = store.get('pv-audio', true);
  $('pv-show').checked = store.get('pv-show', true);
  function loadPreview() {
    const show = $('pv-show').checked;
    $('pv-box').classList.toggle('hidden', !show);
    $('pv-hint').style.display = show ? '' : 'none';
    $('pv').src = show ? `/avatar?embed=1${$('pv-audio').checked ? '' : '&audio=0'}` : 'about:blank';
  }
  $('pv-audio').onchange = () => {
    store.set('pv-audio', $('pv-audio').checked);
    loadPreview();
  };
  $('pv-show').onchange = () => {
    store.set('pv-show', $('pv-show').checked);
    loadPreview();
  };
  loadPreview();

  // ---------------------------------------------------------------- スタジオ
  const PRESET_COLORS = {
    neon: ['#ff3ea5', '#29e0ff'],
    pastel: ['#ff7eb6', '#7cc8ff'],
    gradient: ['#7b5cff', '#ff6fa8'],
    throne: ['#ff4a1c', '#e0b050'],
    none: ['#ff6fa8', '#29e0ff'],
  };
  let customColor = false;
  let photo = '';
  const drop = $('bg-drop'), picker = $('bg-file');
  function markBackground(preset) {
    const buttons = document.querySelectorAll('[data-bg]');
    for (const btn of buttons) btn.setAttribute('aria-pressed', String(btn.dataset.bg === preset && (preset !== 'photo' || btn.dataset.photo === photo)));
    const name = document.querySelector('#bg-grid [aria-pressed="true"]')?.textContent;
    $('bg-current').textContent = preset === 'photo' ? '登録画像' : name || '';
    $('bg-swatch').style.background = $('bg-color').value;
  }
  async function chooseBackground(preset, picture) {
    const change = {preset};
    if (picture) change.photo = picture;
    if (preset === 'solid') change.color = $('bg-color').value;
    const st = await api('/api/stage', change);
    if (st) fillStage(st);
  }
  async function gallery() {
    const r = await fetch('/api/backgrounds', {cache:'no-store'});
    const {photos} = await r.json();
    $('bg-photos').replaceChildren(...photos.map((name,i) => {
      const b = document.createElement('button'), img = document.createElement('img');
      img.loading = 'lazy'; img.src = '/api/backgrounds/' + encodeURIComponent(name);
      img.alt = '登録画像 ' + (i+1);
      b.dataset.bg = 'photo'; b.dataset.photo = name;
      b.onclick = () => chooseBackground('photo',name);
      b.append(img);
      return b;
    }));
    markBackground($('st-preset').value);
  }
  async function upload(file) {
    if (!file || drop.disabled) return;
    if (file.size > 20*1024*1024) return toast('20 MB以下の画像を選んでください');
    drop.disabled = true;
    try {
      const r = await fetch('/api/backgrounds', {method:'POST',headers:{'X-AITuber':'background'},body:file});
      const result = await r.json();
      if (!r.ok) throw new Error(result.detail || '画像を登録できませんでした');
      await chooseBackground('photo',result.photo);
      await gallery();
    } catch (e) { toast(e.message); }
    finally { drop.disabled = false; picker.value = ''; }
  }
  for (const b of document.querySelectorAll('#bg-grid button')) b.onclick = () => chooseBackground(b.dataset.bg);
  $('bg-color').onchange = () => chooseBackground('solid');
  drop.onclick = () => picker.click();
  picker.onchange = () => upload(picker.files[0]);
  drop.ondragover = e => {e.preventDefault(); drop.classList.add('over');};
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => {e.preventDefault(); drop.classList.remove('over'); upload(e.dataTransfer.files[0]);};
  gallery().catch(() => toast('背景の一覧を読み込めませんでした'));
  function stageForm() {
    const preset = $('st-preset').value;
    return {
      preset,
      ...(preset === 'photo' && photo ? {photo} : {}),
      color: $('bg-color').value,
      title: $('st-title').value.trim(),
      accent: customColor ? $('st-accent').value : '',
      accent2: customColor ? $('st-accent2').value : '',
      desk: $('st-desk').checked,
      particles: $('st-particles').checked,
      reactive: $('st-reactive').checked,
      sit: $('st-sit').checked,
    };
  }
  function fillStage(st) {
    photo = st.photo || '';
    $('bg-color').value = st.color || '#ffe5ef';
    markBackground(st.preset);
    renderPose(st.sit !== false);
    $('st-preset').value = st.preset || 'none';
    $('st-title').value = st.title || '';
    customColor = !!(st.accent || st.accent2);
    const def = PRESET_COLORS[$('st-preset').value] || PRESET_COLORS.none;
    const norm = (c, d) => (c ? (c.startsWith('#') ? c : `#${c}`) : d);
    $('st-accent').value = norm(st.accent, def[0]);
    $('st-accent2').value = norm(st.accent2, def[1]);
    $('st-desk').checked = !!st.desk;
    $('st-particles').checked = st.particles !== false;
    $('st-reactive').checked = st.reactive !== false;
    $('st-sit').checked = st.sit !== false;
  }
  $('st-preset').onchange = () => {
    if (!customColor) {
      const def = PRESET_COLORS[$('st-preset').value] || PRESET_COLORS.none;
      $('st-accent').value = def[0];
      $('st-accent2').value = def[1];
    }
  };
  $('st-accent').oninput = $('st-accent2').oninput = () => {
    customColor = true;
  };
  $('st-color-reset').onclick = () => {
    customColor = false;
    $('st-preset').onchange();
  };
  $('st-apply').onclick = async () => {
    if (await api('/api/stage', stageForm())) toast('背景を保存しました');
  };
  $('st-copy').onclick = async () => {
    const f = stageForm();
    const q = (v) => `"${String(v).replace(/"/g, '\\"')}"`;
    const yaml = `  stage:\n    preset: ${f.preset}\n    color: ${q(f.color)}\n    photo: ${q(f.photo || '')}\n    title: ${q(f.title)}\n    accent: ${q(f.accent)}\n    accent2: ${q(f.accent2)}\n    reactive: ${f.reactive}\n    particles: ${f.particles}\n    desk: ${f.desk}\n    sit: ${f.sit}\n`;
    try {
      await navigator.clipboard.writeText(yaml);
      toast('コピーしました');
    } catch (e) {
      toast('コピーできませんでした');
    }
  };
  fetch('/api/stage')
    .then((r) => r.json())
    .then(fillStage)
    .catch(() => {});

  // ---------------------------------------------------------------- 配信（OBS なし）
  const fmtDur = (s) => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  let stream = {};
  function renderStream(st) {
    stream = st;
    const el = $('lv-state');
    const on = ['starting', 'live', 'reconnecting', 'stopping'].includes(st.state);
    const rec = st.mode === 'record';
    // 配信画面とつながっても、配信サーバーへ送りはじめるまでは「つないでいます」
    const sending = st.state === 'live' && (!st.phase || st.phase === 'sending');
    el.className = `pill ${sending ? (rec ? 'rec' : 'live') : on ? 'wait' : ''}`;
    el.textContent = st.state === 'live' && !sending ? (rec ? '録画の準備中…' : 'つないでいます…') : { idle: '停止中', starting: '準備中…', live: rec ? '● 録画中' : '● 配信中', reconnecting: 'つなぎ直し中…', stopping: '止めています…' }[st.state] || st.state;
    const parts = [];
    if (on && st.state !== 'stopping') {
      parts.push(fmtDur(st.elapsed || 0));
      if (st.state === 'live' && st.phase === 'wait_input') parts.push('配信画面の映像を待っています');
      if (st.state === 'live' && st.phase === 'wait_server') parts.push(`${st.target_host || '配信サーバー'} につないでいます`);
      if (st.out_hidden) parts.push('⚠ 配信画面が最小化されています（元の大きさに戻してください）');
      if (st.fps) parts.push(`${st.fps}fps`);
      if (st.kbps) parts.push(`${(st.kbps / 1000).toFixed(1)}Mbps`);
      if (st.speed && Number(st.speed) < 0.95) parts.push(`⚠ 処理が遅れています（${st.speed}x）`);
      if (st.encoder) parts.push(st.encoder);
      if (st.record && sending) parts.push(`録画: ${st.record}`);
    } else {
      parts.push(`配信先: ${st.has_target ? st.target_host || '設定ずみ' : '未設定'}`);
      parts.push(`${st.size || ''} ${st.fps_target || ''}fps`);
      parts.push(`配信画面: ${st.windows ? '開いています' : '閉じています'}`);
      if (st.encoder) parts.push(`変換: ${st.encoder}`);
      if (!st.ffmpeg) parts.push('⚠ ffmpeg がありません（start.bat を起動し直すと入ります）');
    }
    $('lv-info').textContent = parts.join(' ・ ');
    $('lv-err').textContent = st.error || '';
    $('lv-start').disabled = on || !st.has_target;
    $('lv-start').title = st.has_target ? 'X などへ配信します（同時に録画もします）' : 'config.yaml の stream: に url と key を書くと使えます';
    $('lv-rec').disabled = on;
    $('lv-stop').disabled = !on;
    $('lv-window').textContent = st.windows ? '配信画面を開く（開いています）' : '配信画面を開く';
  }
  $('lv-window').onclick = async () => {
    const r = await api('/api/stream/window');
    if (r) toast(r.result === 'already' ? '配信画面はもう開いています' : '配信画面を開きました');
  };
  // 押しまちがえて配信が始まらないように、2回押しで始める
  let armTimer = null;
  $('lv-start').onclick = async () => {
    const b = $('lv-start');
    if (!b.classList.contains('confirm')) {
      b.classList.add('confirm');
      b.textContent = 'もう一度押すと配信開始';
      clearTimeout(armTimer);
      armTimer = setTimeout(() => {
        b.classList.remove('confirm');
        b.textContent = '● 配信開始';
      }, 3500);
      return;
    }
    clearTimeout(armTimer);
    b.classList.remove('confirm');
    b.textContent = '● 配信開始';
    toast('配信を準備しています…');
    const r = await api('/api/stream/start', { mode: 'stream', confirmed:true });
    if (r) toast('映像の送信を始めました。配信先の管理画面を確認してください');
  };
  $('lv-rec').onclick = async () => {
    toast('録画を準備しています…');
    const r = await api('/api/stream/start', { mode: 'record' });
    if (r) toast('録画を始めました');
  };
  $('lv-stop').onclick = async () => {
    const r = await api('/api/stream/stop');
    if (r) toast('止めました');
  };

  // シーン
  const SCENE_JA = { live: '本編', starting: 'まもなく開始', break: '休憩中', ending: 'おわり' };
  function renderScene(sc) {
    for (const b of document.querySelectorAll('.scenes button')) {
      b.classList.toggle('sel', b.dataset.scene === sc.name && !sc.pending);
      b.classList.toggle('wait', b.dataset.scene === sc.pending);
    }
    $('sc-now').textContent = sc.pending === 'ending' ? 'おわりのあいさつ中…（話し終えたら切り替わります）' : `いま: ${SCENE_JA[sc.name] || sc.name}`;
    if (document.activeElement !== $('sc-title') && sc.stream_title !== undefined) $('sc-title').value = sc.stream_title || '';
  }
  for (const b of document.querySelectorAll('.scenes button')) {
    b.onclick = () => {
      const name = b.dataset.scene;
      const body = { name, message: $('sc-msg').value.trim(), stream_title: $('sc-title').value.trim(), greet: $('sc-greet').checked, farewell: $('sc-farewell').checked };
      if (name === 'starting') body.minutes = Number($('sc-min').value) || 0;
      api('/api/scene', body);
    };
  }
  $('sc-title').onchange = () => api('/api/scene', { name: document.querySelector('.scenes button.sel')?.dataset.scene || 'live', stream_title: $('sc-title').value.trim() });

  // BGM
  let bgmState = {};
  function renderBgm(m) {
    bgmState = m;
    const sel = $('bgm-track');
    const keep = sel.value;
    const opts = ['<option value="">おまかせ（順番 / シャッフル）</option>', ...(m.tracks || []).map((t) => `<option value="${esc(t)}">${esc(t.replace(/\.[a-z0-9]+$/i, ''))}</option>`)];
    if (sel.dataset.list !== JSON.stringify(m.tracks || [])) {
      sel.innerHTML = opts.join('');
      sel.dataset.list = JSON.stringify(m.tracks || []);
      sel.value = keep;
    }
    $('bgm-now').textContent = m.playing && m.track ? `♪ ${m.track.replace(/\.[a-z0-9]+$/i, '')}` : (m.tracks || []).length ? '止まっています' : `曲がありません（${m.dir || 'bgm'} に入れてください）`;
    const setv = (id, v) => {
      if (document.activeElement !== $(id) && v !== undefined) $(id).value = v;
    };
    setv('bgm-vol', m.volume);
    setv('bgm-live', m.live_volume);
    $('bgm-duck').checked = (m.duck ?? 1) < 0.99;
    $('bgm-shuffle').checked = !!m.shuffle;
  }
  $('bgm-play').onclick = () => api('/api/bgm', { action: 'play', track: $('bgm-track').value || null });
  $('bgm-next').onclick = () => api('/api/bgm', { action: 'next' });
  $('bgm-stop').onclick = () => api('/api/bgm', { action: 'stop' });
  let volTimer = null;
  const sendVol = () => {
    clearTimeout(volTimer);
    volTimer = setTimeout(() => api('/api/bgm', { volume: Number($('bgm-vol').value), live_volume: Number($('bgm-live').value) }), 120);
  };
  $('bgm-vol').oninput = sendVol;
  $('bgm-live').oninput = sendVol;
  $('bgm-duck').onchange = () => api('/api/bgm', { duck: $('bgm-duck').checked ? 0.4 : 1 });
  $('bgm-shuffle').onchange = () => api('/api/bgm', { shuffle: $('bgm-shuffle').checked });
  fetch('/api/bgm').then((r) => r.json()).then(renderBgm).catch(() => {});
  // 曲を足したら、一覧を開いたときに読み直す
  $('bgm-track').onfocus = () => fetch('/api/bgm').then((r) => r.json()).then(renderBgm).catch(() => {});

  // OBS 用 URL
  const base = `${location.protocol}//${location.host}/avatar`;
  const urls = [
    [base, 'OBS 用（config の設定どおり）'],
    [`${base}?audio=0`, '音なしプレビュー'],
    [`${base}?debug=1&audio=0`, 'カメラ調整'],
    [`${base}?stage=none`, '透過（背景なし）'],
    [`${base}?stage=neon&audio=0`, 'スタジオ: ネオン（お試し）'],
    [`${base}?stage=pastel&audio=0`, 'スタジオ: パステル（お試し）'],
    [`${base}?stage=gradient&audio=0`, 'スタジオ: グラデーション（お試し）'],
  ];
  function showModels(result) {
    const menu = $('model-list');
    menu.replaceChildren(...result.items.map(({name,id}) => new Option(name,id)));
    menu.value = result.active;
    menu.dataset.current = result.active;
    $('starter').style.display = result.active === 'sample' ? 'block' : 'none';
    $('model-apply').disabled = true;
  }
  async function syncModels() {
    try {
      const res = await fetch('/api/models', {cache:'no-store'});
      if (!res.ok) throw new Error();
      showModels(await res.json());
    } catch { $('model-result').textContent = '一覧の取得に失敗しました。再読み込みしてください。'; }
  }
  async function changeModel(file) {
    const status = $('model-result'), menu = $('model-list');
    if (menu.disabled) return;
    const selected = menu.value;
    if (file && (!/\.vrm$/i.test(file.name) || file.size > 150*1024*1024)) {
      status.textContent = '150 MB 以下の .vrm を選んでください。';
      return;
    }
    menu.disabled = $('model-add').disabled = $('model-apply').disabled = true;
    status.textContent = file ? 'モデルを確認中…' : '切り替え中…';
    try {
      const res = await fetch(file ? '/api/models' : '/api/models/select', {
        method:'POST',headers:file ? {'X-VRM-Name':encodeURIComponent(file.name)} : {'Content-Type':'application/json'},
        body:file || JSON.stringify({id:selected})
      });
      const result = await res.json();
      if (!res.ok) throw new Error(result.detail || '変更できませんでした。');
      showModels(result);
      status.textContent = '選択を保存しました。';
      await loadFaces();
    } catch (error) {
      status.textContent = error.message;
      menu.value = menu.dataset.current;
    } finally {
      menu.disabled = $('model-add').disabled = false;
      $('model-apply').disabled = true;
    }
  }
  $('model-add').onclick = () => $('model-file').click();
  $('model-file').onchange = e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) changeModel(file);
  };
  $('model-list').onchange = e => { $('model-apply').disabled = e.target.value === e.target.dataset.current; };
  $('model-apply').onclick = () => changeModel(null);
  const dropZone = $('model-card');
  dropZone.ondragover = e => { e.preventDefault(); dropZone.classList.add('dragging'); };
  dropZone.ondragleave = () => dropZone.classList.remove('dragging');
  dropZone.ondrop = e => {
    e.preventDefault();
    dropZone.classList.remove('dragging');
    if (e.dataTransfer.files[0]) changeModel(e.dataTransfer.files[0]);
  };
  syncModels();
  $('demo-greet').onclick = () => api('/api/say', {text:'こんにちは！ 配信の準備ができました。'});
  $('urls').innerHTML = urls
    .map(([url, label]) => [url + '#access=' + document.body.dataset.viewKey, label])
    .map(([u, label]) => `<div class="url"><span>${esc(label)}</span><code>${esc(u.split('#')[0])}</code><button class="small" data-u="${esc(u)}">コピー</button><a class="btn" href="${esc(u)}" target="_blank" rel="noopener">開く</a></div>`)
    .join('');
  for (const b of $('urls').querySelectorAll('button[data-u]')) {
    b.onclick = async () => {
      try {
        await navigator.clipboard.writeText(b.dataset.u);
        toast('コピーしました');
      } catch (e) {
        toast('コピーできませんでした。ブラウザのクリップボード権限をご確認ください。');
      }
    };
  }


  // ---------------------------------------------------------------- カメラ・トリミング
  const SHOT_LABEL = { full: '全身', knee: 'ひざ上', upper: '上半身', bust: 'バストアップ', face: '顔' };
  let cam = {};
  const debounce = (fn, ms) => {
    let tm = null;
    return (...a) => {
      clearTimeout(tm);
      tm = setTimeout(() => fn(...a), ms);
    };
  };
  const isActive = (el) => document.activeElement === el || el.matches(':active');
  $('cam-use').innerHTML = Object.entries(SHOT_LABEL)
    .map(([k, v]) => `<label class="check hint"><input type="checkbox" data-use="${k}"> ${v}</label>`)
    .join('');
  function renderCamera(m) {
    cam = m;
    document.querySelectorAll('#cam-shots button').forEach((b) => b.classList.toggle('sel', b.dataset.shot === m.shot));
    $('cam-now').textContent = `いま: ${SHOT_LABEL[m.shot] || m.shot}${m.auto ? '（自動）' : ''}`;
    $('cam-auto').checked = !!m.auto;
    const iv = String(Math.round(m.interval || 20));
    if (![...$('cam-interval').options].some((o) => o.value === iv)) $('cam-interval').insertAdjacentHTML('beforeend', `<option value="${iv}">${iv}秒ごと</option>`);
    $('cam-interval').value = iv;
    document.querySelectorAll('#cam-use input').forEach((i) => (i.checked = (m.shots || []).includes(i.dataset.use)));
    const c = m.crop || { zoom: 1, x: 0, y: 0 };
    for (const [id, v] of [['crop-zoom', c.zoom], ['crop-x', c.x], ['crop-y', c.y], ['cam-motion', m.motion ?? 1]]) {
      if (!isActive($(id))) $(id).value = v;
    }
    showCropValues();
  }
  function showCropValues() {
    $('crop-zoom-v').textContent = `${Number($('crop-zoom').value).toFixed(2)}倍`;
    $('crop-x-v').textContent = Number($('crop-x').value).toFixed(2);
    $('crop-y-v').textContent = Number($('crop-y').value).toFixed(2);
    $('cam-motion-v').textContent = Number($('cam-motion').value).toFixed(2);
  }
  document.querySelectorAll('#cam-shots button').forEach((b) => (b.onclick = () => api('/api/camera', { shot: b.dataset.shot })));
  $('cam-auto').onchange = () => api('/api/camera', { auto: $('cam-auto').checked });
  $('cam-interval').onchange = () => api('/api/camera', { interval: Number($('cam-interval').value) });
  $('cam-use').onchange = () => api('/api/camera', { shots: [...document.querySelectorAll('#cam-use input:checked')].map((i) => i.dataset.use) });
  const sendCrop = debounce(() => api('/api/camera', { crop: { zoom: Number($('crop-zoom').value), x: Number($('crop-x').value), y: Number($('crop-y').value) } }), 60);
  for (const id of ['crop-zoom', 'crop-x', 'crop-y']) {
    $(id).oninput = () => {
      showCropValues();
      sendCrop();
    };
  }
  const sendMotion = debounce(() => api('/api/camera', { motion: Number($('cam-motion').value) }), 120);
  $('cam-motion').oninput = () => {
    showCropValues();
    sendMotion();
  };
  $('crop-reset').onclick = () => {
    $('crop-zoom').value = 1;
    $('crop-x').value = 0;
    $('crop-y').value = 0;
    showCropValues();
    api('/api/camera', { crop: { zoom: 1, x: 0, y: 0 } });
  };
  const renderPose = (sit) => document.querySelectorAll('#cam-pose button').forEach((b) => b.classList.toggle('sel', (b.dataset.pose === 'sit') === !!sit));
  document.querySelectorAll('#cam-pose button').forEach(
    (b) =>
      (b.onclick = async () => {
        if (await api('/api/camera', { pose: b.dataset.pose })) {
          renderPose(b.dataset.pose === 'sit');
          if ($('st-sit')) $('st-sit').checked = b.dataset.pose === 'sit';
        }
      }),
  );
  fetch('/api/stage')
    .then((r) => r.json())
    .then((st) => renderPose(st.sit !== false))
    .catch(() => {});

  // ---------------------------------------------------------------- 透過文字（テロップ）
  const POS_LABEL = { tl: '左上', tc: '上（中央）', tr: '右上', ml: '左', mc: 'まん中', mr: '右', bl: '左下', bc: '下（中央）', br: '右下' };
  const SCROLL_OPT = [[0, '止める'], [80, '流す（ゆっくり）'], [160, '流す（ふつう）'], [300, '流す（はやい）']];
  const FONT_OPT = [['gothic', 'スタジオの書体'], ['sans', 'ゴシック'], ['round', '丸ゴシック'], ['mincho', '明朝']];
  let txtItems = [];
  const opt = (pairs, cur) => pairs.map(([v, l]) => `<option value="${v}"${String(v) === String(cur) ? ' selected' : ''}>${l}</option>`).join('');
  function newText() {
    return { id: `t${Date.now()}`, text: '', visible: true, pos: 'bl', dx: 0, dy: 0, size: 48, weight: 800, font: 'gothic', color: '#ffffff', opacity: 0.7, outline: false, outline_color: '#000000', box: false, box_color: '#000000', box_opacity: 0.35, scroll: 0 };
  }
  const sendTexts = debounce(() => api('/api/texts', { items: txtItems }), 250);
  function renderTexts(items) {
    // 書いている最中に、自分が送った内容で書き直さない
    if ($('txt-list').contains(document.activeElement)) {
      txtItems = items.map((it) => txtItems.find((x) => x.id === it.id) || it);
      return;
    }
    txtItems = items.map((it) => ({ ...it }));
    $('txt-list').innerHTML = txtItems
      .map(
        (it) => `<div class="txt-item${it.visible === false ? ' off' : ''}" data-id="${esc(it.id)}">
  <div class="row"><textarea data-k="text" rows="2" placeholder="出す文字（改行もできます）">${esc(it.text)}</textarea></div>
  <div class="row" style="align-items:center">
    <label class="check"><input type="checkbox" data-k="visible"${it.visible !== false ? ' checked' : ''}> 表示</label>
    <select data-k="pos" title="位置">${opt(Object.entries(POS_LABEL), it.pos)}</select>
    <select data-k="scroll" title="動き">${opt(SCROLL_OPT, it.scroll)}</select>
    <select data-k="font" title="書体">${opt(FONT_OPT, it.font)}</select>
  </div>
  <div class="row" style="align-items:center">
    <label class="hint">大きさ</label><input type="range" data-k="size" min="16" max="160" step="1" value="${it.size}">
    <label class="hint">濃さ</label><input type="range" data-k="opacity" min="0.05" max="1" step="0.01" value="${it.opacity}">
    <input type="color" data-k="color" class="swatch" value="${esc(it.color)}" title="文字の色">
  </div>
  <div class="row" style="align-items:center">
    <label class="check"><input type="checkbox" data-k="outline"${it.outline ? ' checked' : ''}> ふちどり</label><input type="color" data-k="outline_color" class="swatch" value="${esc(it.outline_color)}">
    <label class="check"><input type="checkbox" data-k="box"${it.box ? ' checked' : ''}> 帯</label><input type="color" data-k="box_color" class="swatch" value="${esc(it.box_color)}">
    <input type="range" data-k="box_opacity" min="0" max="1" step="0.01" value="${it.box_opacity}" title="帯の濃さ">
  </div>
  <div class="row" style="align-items:center">
    <label class="hint">位置ずらし 横</label><input type="range" data-k="dx" min="-0.45" max="0.45" step="0.005" value="${it.dx}">
    <label class="hint">縦</label><input type="range" data-k="dy" min="-0.45" max="0.45" step="0.005" value="${it.dy}">
    <button class="small danger" data-del>削除</button>
  </div>
</div>`,
      )
      .join('');
  }
  $('txt-list').addEventListener('input', (e) => {
    const box = e.target.closest('.txt-item');
    const k = e.target.dataset.k;
    if (!box || !k) return;
    const it = txtItems.find((x) => x.id === box.dataset.id);
    if (!it) return;
    const el = e.target;
    it[k] = el.type === 'checkbox' ? el.checked : el.type === 'range' || k === 'scroll' ? Number(el.value) : el.value;
    if (k === 'visible') box.classList.toggle('off', !el.checked);
    sendTexts();
  });
  $('txt-list').addEventListener('click', (e) => {
    if (!e.target.matches('[data-del]')) return;
    const box = e.target.closest('.txt-item');
    txtItems = txtItems.filter((x) => x.id !== box.dataset.id);
    box.remove();
    api('/api/texts', { items: txtItems });
  });
  $('txt-add').onclick = async () => {
    const it = newText();
    it.text = '初見さん、いらっしゃい！';
    txtItems.push(it);
    const r = await api('/api/texts', { items: txtItems });
    if (r) {
      document.activeElement?.blur?.();
      renderTexts(r.items);
      $('txt-list').querySelector(`[data-id="${it.id}"] textarea`)?.focus();
    }
  };

  // ---------------------------------------------------------------- 雑談のテーマ
  let theme = {};
  function renderTheme(m) {
    theme = m;
    const sel = $('th-preset');
    const keep = sel.value;
    const presets = m.presets || [];
    sel.innerHTML = `<option value="">なし（いろいろな話題）</option>${presets.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join('')}<option value="__free">自由に入力…</option>`;
    if (m.theme && presets.includes(m.theme)) sel.value = m.theme;
    else if (m.theme) {
      sel.value = '__free';
      if (!isActive($('th-free'))) $('th-free').value = m.theme;
    } else sel.value = keep === '__free' ? '__free' : '';
    $('th-free-row').style.display = sel.value === '__free' ? '' : 'none';
    $('th-now').textContent = m.theme ? `いま: ${m.theme}` : 'なし（いろいろな話題）';
    $('m-theme').textContent = m.theme || 'なし';
    const tp = m.topics || [];
    $('th-topics').textContent = m.theme ? (tp.length ? `話題: ${tp.slice(0, 14).join(' / ')}${tp.length > 14 ? ' …' : ''}` : '話題: （テーマ名だけで話します）') : '';
    if (!isActive($('th-ratio'))) $('th-ratio').value = m.ratio ?? 0.75;
    $('th-ratio-v').textContent = `${Math.round(Number($('th-ratio').value) * 100)}%`;
  }
  $('th-preset').onchange = () => {
    $('th-free-row').style.display = $('th-preset').value === '__free' ? '' : 'none';
    if ($('th-preset').value === '__free') $('th-free').focus();
  };
  $('th-apply').onclick = async () => {
    const v = $('th-preset').value;
    const t = v === '__free' ? $('th-free').value.trim() : v;
    const preset = (theme.presets || []).includes(t);
    $('th-apply').disabled = true;
    if (t && !preset) toast('テーマの話題を考えています…（数秒〜数十秒）');
    const r = await api('/api/theme', { theme: t });
    $('th-apply').disabled = false;
    if (r) toast(t ? `テーマ「${t}」にしました（話題 ${r.topics.length} 個）` : 'テーマなしにしました');
  };
  $('th-free').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('th-apply').click();
  });
  const sendRatio = debounce(() => api('/api/theme', { ratio: Number($('th-ratio').value) }), 200);
  $('th-ratio').oninput = () => {
    $('th-ratio-v').textContent = `${Math.round(Number($('th-ratio').value) * 100)}%`;
    sendRatio();
  };

  connect();
})();