(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const state = { items: [], rarity: 'all', type: 'all', query: '' };

  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function getJSON(url) {
    const res = await fetch(url, { headers: { accept: 'application/json' } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
  }

  function toast(msg) {
    let el = document.querySelector('.toast');
    if (!el) {
      el = document.createElement('div');
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 1400);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch {}
      ta.remove();
      return ok;
    }
  }

  // ---------- Splash ----------
  const splash = $('#splash');
  let seen = false;
  try { seen = sessionStorage.getItem('ffi_splash') === '1'; } catch {}
  if (seen) {
    splash.remove();
  } else {
    $('#enter').addEventListener('click', () => {
      try { sessionStorage.setItem('ffi_splash', '1'); } catch {}
      splash.classList.add('gone');
      setTimeout(() => splash.remove(), 400);
    });
  }

  // ---------- Support button ----------
  $('#supportBtn').addEventListener('click', () => {
    $('#supportMenu').classList.toggle('hidden');
  });

  // ---------- Type tabs ----------
  function buildTypeTabs(types) {
    const all = ['all', ...types];
    $('#typeTabs').innerHTML = all
      .map((t) => {
        const label = t === 'all' ? 'ALL' : t.toUpperCase();
        const active = t === state.type ? ' active' : '';
        return `<button class="tab${active}" data-type="${esc(t)}">${esc(label)}</button>`;
      })
      .join('');
  }

  // ---------- Filtering & rendering ----------
  function visibleItems() {
    const q = state.query;
    return state.items.filter(
      (i) =>
        (state.rarity === 'all' || i.rarityClass === state.rarity) &&
        (state.type === 'all' || i.type === state.type) &&
        (!q || i.id.toLowerCase().includes(q) || i.name.toLowerCase().includes(q))
    );
  }

  function card(i) {
    const img = i.icon
      ? `<img loading="lazy" decoding="async" src="${esc(i.icon)}" alt=""
           onerror="this.classList.add('broken');this.insertAdjacentHTML('afterend','<span class=&quot;noimg&quot;>no icon</span>')">`
      : `<span class="noimg">no icon</span>`;
    return `
      <article class="card" data-id="${esc(i.id)}" tabindex="0" title="Click to copy ID">
        <div class="thumb">${img}</div>
        <div class="cname">${esc(i.name)}</div>
        <div class="meta">
          <span class="badge r-${esc(i.rarityClass)}">${esc(i.rarity)}</span>
          <span class="cid">#${esc(i.id)}</span>
        </div>
      </article>`;
  }

  function render() {
    const list = visibleItems();
    $('#grid').innerHTML = list.map(card).join('');
    $('#count').textContent = `${list.length} / ${state.items.length} items`;
    $('#status').textContent =
      !list.length && state.items.length ? 'No items match this filter.' : '';
  }

  async function load() {
    const status = $('#status');
    try {
      const [meta, data] = await Promise.all([getJSON('/api/meta'), getJSON('/api/items')]);
      state.items = data.items;
      buildTypeTabs(meta.categories);
      if (meta.lastError && !state.items.length) {
        status.textContent = `Items not loaded yet: ${meta.lastError}. Retrying shortly.`;
      } else if (meta.lastError) {
        status.textContent = `Showing cached data (last update failed: ${meta.lastError})`;
      }
      render();
    } catch (err) {
      status.textContent = `Could not load items: ${err.message}`;
    }
  }

  // ---------- Filter controls ----------
  $('#rarityTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    state.rarity = btn.dataset.rarity;
    document.querySelectorAll('#rarityTabs .tab').forEach((b) => b.classList.toggle('active', b === btn));
    render();
  });

  $('#typeTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    state.type = btn.dataset.type;
    document.querySelectorAll('#typeTabs .tab').forEach((b) => b.classList.toggle('active', b === btn));
    render();
  });

  let searchTimer;
  $('#search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = e.target.value.trim().toLowerCase();
      render();
    }, 120);
  });

  // ---------- Card click: copy the item ID ----------
  async function onCardActivate(card) {
    const id = card.dataset.id;
    const ok = await copyText(id);
    toast(ok ? `ID ${id} copied` : 'Copy failed');
    if (ok) {
      card.classList.add('flash');
      setTimeout(() => card.classList.remove('flash'), 500);
    }
  }

  $('#grid').addEventListener('click', (e) => {
    const c = e.target.closest('.card');
    if (c) onCardActivate(c);
  });
  $('#grid').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const c = e.target.closest('.card');
    if (c) onCardActivate(c);
  });

  // ---------- Copy the visible list ----------
  $('#copyListBtn').addEventListener('click', async () => {
    const list = visibleItems();
    if (!list.length) return toast('Nothing to copy');
    const text = list.map((i) => `${i.id} | ${i.name} | ${i.type}`).join('\n');
    const ok = await copyText(text);
    toast(ok ? `${list.length} items copied` : 'Copy failed');
  });

  // ---------- Keyboard ----------
  document.addEventListener('keydown', (e) => {
    const typing = /INPUT|TEXTAREA/.test(document.activeElement?.tagName || '');
    if (e.key === '/' && !typing) {
      e.preventDefault();
      $('#search').focus();
    } else if (e.key === 'Escape') {
      $('#supportMenu').classList.add('hidden');
    }
  });

  load();
  setInterval(load, 60 * 1000);
})();
