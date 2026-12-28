// 拡張機能側で動く部分: hook.js が拾ったコメントと、クリックで指定したコメント欄に増えた行を、AITuber に送る
// - ページの中の枠（iframe）の中でも動く。コメント欄が枠の中にあっても指定できる
// - 部品の中に閉じこめられた画面（Shadow DOM）の中のコメント欄も指定できる
(() => {
  // 2重に動かさない。ただし拡張機能を更新したあとの古い部分（もう拡張機能とつながっていない）は、新しいものに入れかえる
  const alive = () => {
    try {
      return !!chrome.runtime?.id;
    } catch (e) {
      return false;
    }
  };
  // 前に動いていたもの（拡張機能の更新前のものや、2重に入ったもの）は止めて、こちらに入れかえる
  const timers = [];
  const me = {
    dead: false,
    stop() {
      this.dead = true;
      for (const t of timers) clearInterval(t);
      try {
        observer?.disconnect();
        endPick?.();
      } catch (e) {
        /* noop */
      }
    },
  };
  try {
    window.__aituberXInstance?.stop();
  } catch (e) {
    /* noop */
  }
  window.__aituberXInstance = me;

  const TOP = window === window.top;
  const stats = { ws: 0, dom: 0, sent: 0, wsUrls: [], netUrls: [], samples: [], picked: false, attached: false, rows: 0, muts: 0, lastRows: [] };

  // ライブ配信のページだけで動かす（タイムラインや DM を読み上げないように）
  const topHost = () => {
    try {
      const ao = location.ancestorOrigins;
      const o = (ao && ao.length && ao[ao.length - 1]) || document.referrer || '';
      return o ? new URL(o).hostname : '';
    } catch (e) {
      return '';
    }
  };
  const isLivePage = () => {
    if (/\/i\/(broadcasts|live|events)\b|\/broadcasts\/|live-studio|\/live\b/.test(location.pathname) || /^(studio|pro|media)\./.test(location.hostname)) return true;
    // 配信ページの中の枠（コメント欄など）
    return !TOP && /(^|\.)(x|twitter)\.com$/.test(topHost());
  };
  const seen = new Map(); // 重複を防ぐ（同じコメントを2回送らない）
  let pending = [];
  let pendingVia = 'ws';
  let flushTimer = null;

  // 一度送ったコメントは、もう送らない（「3分前」→「4分前」のような表示の書き直しで、同じ行がまた見つかるため）
  function isNew(key) {
    if (seen.has(key)) return false;
    seen.set(key, Date.now());
    if (seen.size > 20000) for (const k of [...seen.keys()].slice(0, 5000)) seen.delete(k);
    return true;
  }

  function queue(items, via) {
    for (const it of items) {
      const text = String(it.text || '').trim();
      if (!text) continue;
      const author = String(it.author || it.handle || '').trim() || 'X のひと';
      const k1 = it.id ? `id:${it.id}` : '';
      const k2 = `${author}|${text}`;
      if ((k1 && !isNew(k1)) || !isNew(k2)) continue;
      pending.push({ id: it.id || '', author, handle: it.handle || '', text });
      stats[via === 'dom' ? 'dom' : 'ws']++;
    }
    pendingVia = via;
    if (pending.length && !flushTimer) flushTimer = setTimeout(flush, 250);
  }

  function flush() {
    flushTimer = null;
    const items = pending;
    pending = [];
    if (!items.length) return;
    try {
      chrome.runtime.sendMessage({ type: 'comments', via: pendingVia, items }, () => void chrome.runtime.lastError);
      stats.sent += items.length;
    } catch (e) {
      /* 拡張機能を更新した直後などはページの再読み込みが必要 */
    }
  }

  // ---- hook.js（通信をのぞく部分）から
  window.addEventListener('message', (ev) => {
    if (me.dead || ev.source !== window || !ev.data || ev.data.__aituberX !== 1) return;
    const m = ev.data;
    if (m.kind === 'chat') {
      if (isLivePage()) queue(m.items || [], 'ws');
    } else if (m.kind === 'ws') {
      if (!stats.wsUrls.includes(m.url)) stats.wsUrls.push(m.url);
      if (stats.wsUrls.length > 20) stats.wsUrls.shift();
    } else if (m.kind === 'net') {
      if (!stats.netUrls.includes(`${m.via} ${m.url}`)) stats.netUrls.push(`${m.via} ${m.url}`);
      if (stats.netUrls.length > 60) stats.netUrls.shift();
    } else if (m.kind === 'sample') {
      stats.samples.push({ url: m.url, data: m.data });
      if (stats.samples.length > 10) stats.samples.shift();
    }
  });

  // ---- Shadow DOM もまたいで、親・場所をたどる
  const parentOf = (e) => e.parentElement || (e.parentNode instanceof ShadowRoot ? e.parentNode.host : null);
  // 場所の書き方: 「ふつうの CSS」を「 >>> 」でつなぐ（>>> の先は、その要素の shadowRoot の中）
  function deepQuery(sel) {
    let root = document;
    let el = null;
    for (const part of String(sel || '').split(' >>> ')) {
      el = root.querySelector(part);
      if (!el) return null;
      root = el.shadowRoot || el;
    }
    return el;
  }

  function cssPath(el) {
    const segs = [];
    let e = el;
    while (e) {
      const root = e.getRootNode();
      const parts = [];
      let cur = e;
      let anchored = false;
      while (cur && cur.nodeType === 1) {
        if (cur === document.body) {
          parts.unshift('body');
          anchored = true;
          break;
        }
        const tag = cur.tagName.toLowerCase();
        const tid = cur.getAttribute('data-testid');
        if (tid) {
          parts.unshift(`${tag}[data-testid="${CSS.escape(tid)}"]`);
          break;
        }
        if (cur.id && !/\d{3,}/.test(cur.id)) {
          parts.unshift(`#${CSS.escape(cur.id)}`);
          break;
        }
        const parent = cur.parentNode;
        const same = [...(parent?.children || [])].filter((c) => c.tagName === cur.tagName);
        parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(cur) + 1})` : tag);
        if (parent === root && root instanceof ShadowRoot) break; // この shadowRoot のいちばん上まで来た
        cur = cur.parentElement;
      }
      void anchored;
      segs.unshift(parts.join(' > '));
      if (root instanceof ShadowRoot) e = root.host;
      else break;
    }
    return segs.join(' >>> ');
  }

  // クリックした所から上にたどって、同じ形の行がたてにならんでいる「リスト」を見つける
  // - コメント1つの中の部品や、画面のカード（2列にならんだ箱）ではなく、たてに積まれた行がいちばん多いところを選ぶ
  const sig = (k) => `${k.tagName}.${typeof k.className === 'string' ? k.className.split(/\s+/).filter(Boolean).sort().join('.') : ''}`;
  function listScore(e) {
    const kids = [...e.children];
    if (kids.length < 2) return 0;
    const groups = new Map();
    for (const k of kids) {
      const g = groups.get(sig(k)) || [];
      g.push(k);
      groups.set(sig(k), g);
    }
    let best = 0;
    for (const g of groups.values()) {
      if (g.length < 2 || g.length / kids.length < 0.5) continue;
      const rects = g.map((k) => k.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0);
      if (rects.length < 2) continue;
      const lefts = rects.map((r) => r.left);
      const widths = rects.map((r) => r.width);
      const tops = new Set(rects.map((r) => Math.round(r.top)));
      const stacked = Math.max(...lefts) - Math.min(...lefts) <= 6 && Math.min(...widths) / Math.max(...widths) > 0.85 && tops.size >= 2;
      if (!stacked) continue;
      const withText = g.filter((k) => (k.innerText || '').trim()).length;
      best = Math.max(best, withText);
    }
    return best;
  }
  // 「ライブチャット」の見出し（X の Live Studio）。コメント欄を自動で見つけたり、指定のときに範囲をしぼるのに使う
  const CHAT_HEAD = /^(ライブチャット|Live chat|Chat)$/i;
  let headCache = null;
  function findHeading() {
    if (headCache && headCache.isConnected) return headCache;
    headCache = null;
    const w = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(), i = 0; n && i < 20000; n = w.nextNode(), i++) {
      if (CHAT_HEAD.test((n.nodeValue || '').trim()) && n.parentElement) {
        headCache = n.parentElement;
        break;
      }
    }
    return headCache;
  }
  // 内側でスクロールする箱（コメント欄はたいていこの中）
  const isScroller = (e) => {
    try {
      return /(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.clientHeight > 40 && e !== document.scrollingElement;
    } catch (err) {
      return false;
    }
  };
  const debug = { path: [] };
  function findList(el) {
    let best = null;
    let bestScore = 1; // 2 行以上
    let depth = 0;
    const head = findHeading();
    debug.path = [];
    for (let e = el; e && e !== document.body && depth < 25; e = parentOf(e), depth++) {
      const sc = listScore(e);
      debug.path.push(`${e.tagName.toLowerCase()}${e.children.length ? `[${e.children.length}]` : ''}:${sc}${isScroller(e) ? ' scroll' : ''}`);
      if (sc > bestScore) {
        best = e;
        bestScore = sc;
      }
      // コメント欄のスクロールする箱や、「ライブチャット」のカードより外は見ない（画面全体の箱の並びをリストとまちがえないように）
      if (isScroller(e)) break;
      if (head && e.contains(head) && e.getBoundingClientRect().height < window.innerHeight * 0.95) break;
    }
    return best || el;
  }

  // 見出し「ライブチャット」のカードの中から、コメントが並んでいるリストを自動で探す
  function findChatList() {
    const head = findHeading();
    if (!head) return null;
    // 見出しから上にたどって、最初の大きめの箱（カード）だけを見る（となりのグラフの目盛りなどをコメントとまちがえないように）
    let card = parentOf(head);
    for (let d = 0; card && card !== document.body && d < 8 && card.getBoundingClientRect().height < 120; d++) card = parentOf(card);
    if (!card || card === document.body) return null;
    let best = null;
    let bs = 1;
    for (const e of card.querySelectorAll('div, ul, ol, section')) {
      if (e.contains(head)) continue;
      const sc = listScore(e);
      if (sc > bs) {
        best = e;
        bs = sc;
      }
    }
    return best;
  }

  function rowText(row) {
    const lines = (row.innerText || '')
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s && !/^[·・.…⋯\s]+$/.test(s) && !/^\d{1,2}:\d{2}(:\d{2})?$/.test(s) && !/^\d+\s*(秒|分|時間|s|m|h)$/.test(s) && !/^(今|now)$/i.test(s));
    if (!lines.length) return null;
    let handle = '';
    const body = [];
    for (const l of lines) {
      if (/^@[A-Za-z0-9_]{1,15}$/.test(l)) handle = handle || l.slice(1);
      else body.push(l);
    }
    // 絵文字は画像になっていて文字として読めないので、画像の説明（alt）から拾う（❤️ だけのコメントなど）
    const emojis = [...row.querySelectorAll('img[alt]')].map((i) => i.alt).filter((a) => a && /\p{Extended_Pictographic}/u.test(a));
    if (body.length === 1 && emojis.length) return { author: body[0].replace(/\s*·\s*$/, ''), handle, text: emojis.join('') };
    if (body.length >= 2) return { author: body[0].replace(/\s*·\s*$/, ''), handle, text: body.slice(1).join(' ') };
    const m = body[0].match(/^(.{1,30}?)[:：]\s*(.+)$/);
    if (m) return { author: m[1], handle, text: m[2] };
    return { author: handle || '', handle, text: body[0] };
  }

  // 行ごとに中身を覚えておく（行の要素が使い回されて中身だけ変わる場合にも対応）
  const lastText = new WeakMap();
  function scanRows(markOnly) {
    if (!container) return;
    stats.rows = container.children.length;
    stats.lastRows = [...container.children].slice(-2).map((r) => (r.innerText || '').replace(/\s+/g, ' ').slice(0, 60));
    const items = [];
    for (const row of container.children) {
      const t = row.innerText || '';
      if (lastText.get(row) === t) continue;
      lastText.set(row, t);
      const r = rowText(row);
      if (markOnly) {
        if (r) isNew(`${r.author || r.handle || 'X のひと'}|${r.text}`);
        continue;
      }
      if (r && r.text) items.push(r);
    }
    if (items.length) queue(items, 'dom');
  }

  const storeKey = `dom:${location.hostname}`;
  let observer = null;
  let container = null;

  function attach(sel) {
    observer?.disconnect();
    observer = null;
    container = null;
    stats.attached = false;
    stats.auto = false;
    if (!sel) return;
    attachEl(deepQuery(sel));
  }
  function attachEl(el) {
    observer?.disconnect();
    observer = null;
    container = null;
    stats.attached = false;
    if (!el) return;
    container = el;
    scanRows(true); // 今ある行（過去のコメント）は送らない
    observer = new MutationObserver(() => {
      if (me.dead) return;
      stats.muts++;
      scanRows(false);
    });
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    stats.attached = true;
  }

  let savedSel = null;
  function loadSaved() {
    try {
      chrome.storage.local.get([storeKey], (r) => {
        savedSel = r?.[storeKey] || null;
        stats.picked = !!savedSel;
      });
    } catch (e) {
      /* noop */
    }
  }
  loadSaved();
  // 画面が切り替わってもコメント欄を探し直す（X はページを読み直さずに画面が変わるため）
  timers.push(setInterval(() => {
    if (!alive()) {
      observer?.disconnect(); // 拡張機能が更新された（新しいほうに任せる）
      return;
    }
    if (!isLivePage()) {
      if (container) attach(null);
      return;
    }
    if (!savedSel) {
      // 指定がなければ、「ライブチャット」の見出しのカードから自動で見つける
      if (!container || !container.isConnected || !stats.auto) {
        const list = findChatList();
        if (list) {
          attachEl(list);
          stats.auto = true;
        } else if (container && !container.isConnected) attach(null);
      }
      return;
    }
    stats.auto = false;
    if (!container || !container.isConnected) attach(savedSel);
  }, 1500));

  // ---- このページ（枠）のようすを、2 秒ごとに拡張機能に知らせる（ポップアップに出す・診断用）
  function report() {
    if (me.dead || !alive()) return;
    try {
      chrome.runtime.sendMessage(
        { type: 'framestats', stats: { ...stats, sel: savedSel, url: location.href.split('?')[0], live: isLivePage(), top: TOP } },
        () => void chrome.runtime.lastError,
      );
    } catch (e) {
      /* 拡張機能を更新した直後 */
    }
  }
  timers.push(setInterval(report, 2000));
  setTimeout(report, 500);

  // ---- コメント欄をクリックで指定する（自動で拾えないとき用）
  let endPick = null;
  function startPick() {
    endPick?.();
    const box = document.createElement('div');
    Object.assign(box.style, { position: 'fixed', zIndex: 2147483647, pointerEvents: 'none', border: '3px solid #ff3ea5', background: 'rgba(255,62,165,.12)', borderRadius: '6px', transition: 'all .05s' });
    const tip = document.createElement('div');
    tip.textContent = 'コメントが並んでいる欄をクリック（↑↓キーで枠を広げる・せばめる / Esc でやめる）';
    Object.assign(tip.style, { position: 'fixed', zIndex: 2147483647, left: '50%', top: '12px', transform: 'translateX(-50%)', background: '#ff3ea5', color: '#fff', padding: '8px 14px', borderRadius: '8px', font: '600 14px sans-serif', pointerEvents: 'none' });
    document.documentElement.append(box);
    if (TOP) document.documentElement.append(tip);
    let base = null; // マウスの下から自動で選んだ欄
    let target = null; // ↑↓ で調整したあとの欄
    let downStack = [];
    const show = () => {
      if (!target) return;
      const r = target.getBoundingClientRect();
      Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, display: '' });
    };
    const realTarget = (e) => (e.composedPath ? e.composedPath()[0] : e.target);
    const move = (e) => {
      const el = realTarget(e);
      if (!(el instanceof Element)) return;
      // 枠（iframe）の上: 中の画面で指定してもらう（中でも同時に指定モードになっている）
      const t = el.tagName === 'IFRAME' ? el : findList(el);
      if (t !== base) {
        base = t;
        target = t;
        downStack = [];
      }
      show();
    };
    const end = () => {
      document.removeEventListener('mousemove', move, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', key, true);
      box.remove();
      tip.remove();
      endPick = null;
    };
    const click = (e) => {
      const el = realTarget(e);
      if (el instanceof Element && el.tagName === 'IFRAME') return; // 枠の中のクリックは中の画面が受け取る
      e.preventDefault();
      e.stopPropagation();
      const sel = cssPath(target || findList(el));
      end();
      savedSel = sel;
      stats.picked = true;
      chrome.storage.local.set({ [storeKey]: sel });
      attach(sel);
      const msgText = stats.attached ? `コメント欄を覚えました（${container?.children.length || 0} 行）。新しいコメントを AITuber に送ります` : 'うまく指定できませんでした。もう一度ためしてください';
      toast(msgText);
      try {
        // ほかの枠の指定モードを終わらせる（枠の中で指定したときは、いちばん外の画面にも結果を出す）
        chrome.runtime.sendMessage({ type: 'pickdone', toast: TOP ? '' : msgText }, () => void chrome.runtime.lastError);
      } catch (err) {
        /* noop */
      }
      report();
    };
    const key = (e) => {
      if (e.key === 'Escape') {
        end();
        try {
          chrome.runtime.sendMessage({ type: 'pickdone' }, () => void chrome.runtime.lastError);
        } catch (err) {
          /* noop */
        }
      } else if (e.key === 'ArrowUp' && target && parentOf(target) && parentOf(target) !== document.body) {
        e.preventDefault();
        downStack.push(target);
        target = parentOf(target);
        show();
      } else if (e.key === 'ArrowDown' && downStack.length) {
        e.preventDefault();
        target = downStack.pop();
        show();
      }
    };
    document.addEventListener('mousemove', move, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', key, true);
    endPick = end;
  }

  function toast(text) {
    const t = document.createElement('div');
    t.textContent = text;
    Object.assign(t.style, { position: 'fixed', zIndex: 2147483647, left: '50%', bottom: '24px', transform: 'translateX(-50%)', background: '#1d2030', color: '#fff', padding: '10px 16px', borderRadius: '10px', font: '600 14px sans-serif', boxShadow: '0 4px 20px rgba(0,0,0,.4)' });
    document.documentElement.append(t);
    setTimeout(() => t.remove(), 3500);
  }

  // 診断用: この画面の中の枠（iframe）と、Shadow DOM の数
  function pageShape() {
    const frames = [...document.querySelectorAll('iframe')].slice(0, 20).map((f) => {
      const r = f.getBoundingClientRect();
      let src = f.getAttribute('src') || (f.srcdoc ? 'srcdoc' : 'about:blank');
      src = src.split('?')[0].slice(0, 120);
      return `${src} (${Math.round(r.width)}x${Math.round(r.height)})`;
    });
    let shadows = 0;
    for (const el of document.querySelectorAll('*')) if (el.shadowRoot) shadows++;
    const heading = [...document.querySelectorAll('h1,h2,h3,span,div')].find((e) => e.childElementCount === 0 && /ライブチャット|Live chat/i.test(e.textContent || ''));
    return { iframes: frames, shadowHosts: shadows, chatHeadingFound: !!heading };
  }

  // ---- ポップアップからの操作（すべての枠に届く）
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (me.dead) return;
    if (msg.type === 'stats') {
      if (!TOP) return;
      reply({ ...stats, sel: savedSel, url: location.href.split('?')[0], live: isLivePage(), shape: pageShape(), pickPath: debug.path.slice(0, 25) });
    } else if (msg.type === 'pick') {
      if (!isLivePage()) {
        if (TOP) toast('ライブ配信のページで使ってください（タイムラインなどでは動きません）');
        return;
      }
      startPick();
      if (TOP) reply({ ok: true });
    } else if (msg.type === 'endpick') {
      endPick?.();
      if (TOP && msg.toast) toast(msg.toast);
    } else if (msg.type === 'unpick') {
      chrome.storage.local.remove(storeKey);
      savedSel = null;
      stats.picked = false;
      attach(null);
      if (TOP) reply({ ok: true });
    }
  });
})();
