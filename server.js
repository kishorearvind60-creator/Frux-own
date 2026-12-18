'use strict';

const express = require('express');
const path = require('path');

const CONFIG = {
  port: Number(process.env.PORT) || 3000,
  itemsUrl:
    process.env.ITEMS_URL ||
    'https://storage.mobileverso.com.br/freefire/items/browse/pt-BR.json?h=49931',
  iconBase: process.env.ICON_BASE || 'https://storage.mobileverso.com.br/',
  refreshMinutes: Number(process.env.REFRESH_MINUTES) || 30,
  fetchTimeoutMs: 20000,
};

// Candidate key names, checked in order. Extend if the upstream JSON uses other names.
// The upstream schema has NOT been verified here; check the startup log line
// "[refresh] sample keys:" after the first deploy.
const FIELDS = {
  id: ['id', 'item_id', 'itemId', 'itemID', 'ItemID', 'code'],
  name: ['name', 'item_name', 'itemName', 'title', 'Name'],
  rarity: ['rarity', 'quality', 'rarity_name', 'rarityName'],
  category: ['category', 'type', 'item_type', 'itemType', 'group', 'cat'],
  icon: ['icon', 'icon_name', 'iconName', 'image', 'img', 'icon_url', 'iconUrl'],
};

const state = {
  items: [],
  byId: new Map(),
  byName: new Map(),
  categories: [],
  count: 0,
  updatedAt: null,
  lastError: null,
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function pick(obj, keys) {
  for (const k of keys) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

// Accepts: an array of items, an object wrapping an array, or an object keyed by item id.
function extractRecords(raw) {
  if (Array.isArray(raw)) {
    return raw.filter(isObj).map((o) => [undefined, o]);
  }
  if (isObj(raw)) {
    for (const v of Object.values(raw)) {
      if (Array.isArray(v) && v.length && isObj(v[0])) {
        return v.filter(isObj).map((o) => [undefined, o]);
      }
    }
    return Object.entries(raw)
      .filter(([, v]) => isObj(v))
      .map(([k, v]) => [k, v]);
  }
  return [];
}

function resolveIcon(value) {
  if (value === undefined || value === null || value === '') return null;
  const s = String(value).trim();
  if (/^https?:\/\//i.test(s)) return s;
  const file = /\.(png|jpe?g|webp)$/i.test(s) ? s : `${s}.png`;
  const base = CONFIG.iconBase.endsWith('/') ? CONFIG.iconBase : `${CONFIG.iconBase}/`;
  return base + file.replace(/^\/+/, '');
}

function rarityClass(text) {
  const s = String(text).toLowerCase();
  if (/orange|legend|top|mythic|ultra/.test(s)) return 'orange';
  if (/purple.*plus|purple\+|epic.*plus/.test(s)) return 'purple-plus';
  if (/purple|epic/.test(s)) return 'purple';
  if (/blue|rare/.test(s)) return 'blue';
  if (/green|common/.test(s)) return 'green';
  return 'unknown';
}

function normalize(key, rec) {
  const rawId = pick(rec, FIELDS.id) ?? key;
  if (rawId === undefined) return null;
  const id = String(rawId).trim();
  if (!id) return null;

  const name = String(pick(rec, FIELDS.name) ?? `Item ${id}`);
  const rarity = String(pick(rec, FIELDS.rarity) ?? 'Unknown');
  const category = String(pick(rec, FIELDS.category) ?? 'Other');
  const iconRaw = pick(rec, FIELDS.icon);

  return {
    id,
    name,
    rarity,
    rarityClass: rarityClass(rarity),
    category,
    iconFile: iconRaw !== undefined ? String(iconRaw) : null,
    iconUrl: resolveIcon(iconRaw),
    raw: rec,
  };
}

function buildState(items) {
  state.items = items;
  state.byId = new Map(items.map((i) => [i.id, i]));
  state.byName = new Map();
  for (const i of items) {
    const k = i.name.toLowerCase();
    if (!state.byName.has(k)) state.byName.set(k, i);
  }
  state.categories = [...new Set(items.map((i) => i.category))].sort((a, b) =>
    a.localeCompare(b)
  );
  state.count = items.length;
  state.updatedAt = new Date().toISOString();
}

async function refresh() {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.fetchTimeoutMs);
  try {
    const res = await fetch(CONFIG.itemsUrl, {
      signal: controller.signal,
      headers: { accept: 'application/json', 'user-agent': 'ffi-items-store/1.0' },
    });
    if (!res.ok) throw new Error(`upstream HTTP ${res.status}`);
    const raw = JSON.parse(await res.text());

    const records = extractRecords(raw);
    const items = [];
    const seen = new Set();
    for (const [key, rec] of records) {
      const item = normalize(key, rec);
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
    if (!items.length) {
      throw new Error('parsed 0 items: schema mismatch, check FIELDS in server.js');
    }
    if (records[0]) {
      console.log('[refresh] sample keys:', Object.keys(records[0][1]).join(', '));
    }
    buildState(items);
    state.lastError = null;
    console.log(`[refresh] ${items.length} items in ${Date.now() - started} ms`);
  } catch (err) {
    state.lastError = err.name === 'AbortError' ? 'upstream timeout' : err.message;
    console.error('[refresh] failed:', state.lastError,
      state.count ? '(serving cached data)' : '(no cache yet)');
  } finally {
    clearTimeout(timer);
  }
}

// List rows are minimal: id, name, type (plus rarityClass for the filter tabs).
function listItem(i) {
  return {
    id: i.id,
    name: i.name,
    type: i.category,
    rarity: i.rarity,
    rarityClass: i.rarityClass,
    icon: i.iconUrl,
  };
}

// Detail returns the full info JSON.
function itemPayload(i) {
  return {
    id: i.id,
    name: i.name,
    type: i.category,
    rarity: i.rarity,
    icon: i.iconUrl,
    info: i.raw,
  };
}

function sendItem(res, item) {
  if (!item) return res.status(404).json({ error: 'item not found' });
  res.json(itemPayload(item));
}

function sendIcon(res, item) {
  if (!item || !item.iconUrl) return res.status(404).json({ error: 'icon not found' });
  res.redirect(302, item.iconUrl);
}

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

app.get('/healthz', (req, res) => {
  res.json({ ok: true, items: state.count, updatedAt: state.updatedAt });
});

app.get('/api/meta', (req, res) => {
  res.json({
    count: state.count,
    categories: state.categories,
    updatedAt: state.updatedAt,
    lastError: state.lastError,
    iconBase: CONFIG.iconBase,
  });
});

app.get('/api/items', (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const rarity = String(req.query.rarity || 'all').toLowerCase();
  const type = String(req.query.type || 'all');

  let list = state.items;
  if (rarity !== 'all') list = list.filter((i) => i.rarityClass === rarity);
  if (type !== 'all') list = list.filter((i) => i.category === type);
  if (q) {
    list = list.filter(
      (i) => i.id.toLowerCase().includes(q) || i.name.toLowerCase().includes(q)
    );
  }
  res.json({ total: list.length, items: list.map(listItem) });
});

// Path style: /api/item/<id>
app.get('/api/item/:id', (req, res) => sendItem(res, state.byId.get(req.params.id)));
app.get('/api/item/:id/icon', (req, res) => sendIcon(res, state.byId.get(req.params.id)));

// Query style: /FruxItemid?id=<id>  and  /FruxItemname?name=<name>
app.get('/FruxItemid', (req, res) =>
  sendItem(res, state.byId.get(String(req.query.id || '').trim()))
);
app.get('/FruxItemid/icon', (req, res) =>
  sendIcon(res, state.byId.get(String(req.query.id || '').trim()))
);
app.get('/FruxItemname', (req, res) =>
  sendItem(res, state.byName.get(String(req.query.name || '').trim().toLowerCase()))
);

app.get('/docs/fruxyt', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'docs.html'));
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'not found' });
});

app.listen(CONFIG.port, () => {
  console.log(`FFI ALL ITEMS running on port ${CONFIG.port}`);
});

refresh();
setInterval(refresh, CONFIG.refreshMinutes * 60 * 1000).unref();
