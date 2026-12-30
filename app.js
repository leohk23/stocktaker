import { LOCATIONS, DATE_TYPES, AI_PROMPT, isoOf, isDate, daysLeft, addDays, groupOf, mostUrgent, cleanBarcode,
  guessLocation, matches, parseRows, placeName } from './logic.js';

const $ = id => document.getElementById(id);
const today = () => isoOf(new Date());

// ---------- small DOM helper: text is always set as text, never HTML ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(x => x != null && x !== false));
  return el;
}

// ---------- state, kept on this phone and synced to the Sheet ----------
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const state = {
  items: load('items', []),
  products: load('products', {}),
  outItems: load('outItems', {}),       // changes not yet in the Sheet, by ID
  outProducts: load('outProducts', {}),
  link: load('link', null),             // { url, key }
  pending: load('pending', {}),         // photos not yet uploaded: item ID -> photo ID
  syncedAt: load('syncedAt', ''),
  filter: 'All',
  query: '',
  sync: 'idle',
  syncError: '',
};
function save() {
  for (const k of ['items', 'products', 'outItems', 'outProducts', 'link', 'pending', 'syncedAt']) {
    localStorage.setItem(k, JSON.stringify(state[k]));
  }
}
const isSample = i => i.id.startsWith('sample-');

function putItem(item) {
  item = { ...item, updated: new Date().toISOString() };
  state.items = state.items.filter(i => i.id !== item.id);
  if (item.status === 'In stock') state.items.push(item);
  if (!isSample(item)) state.outItems[item.id] = item;
  save(); render(); sync();
}
function putProduct(p) {
  state.products[p.barcode] = p;
  state.outProducts[p.barcode] = p;
  save();
}

// A plain-text body avoids a CORS preflight, which Apps Script can't answer.
async function api(body, ms = 30000) {
  const res = await fetch(state.link.url, { method: 'POST', body: JSON.stringify({ key: state.link.key, ...body }), signal: AbortSignal.timeout(ms) });
  const data = await res.json();
  if (data.error) throw Object.assign(new Error(data.error), { fromSheet: true });
  return data;
}

// ---------- photos: kept on this phone, and in Drive once synced ----------
const isLocal = p => /^local:/.test(p || '');
const driveId = p => /^https:\/\/drive\.google\.com\/file\/d\/([\w-]+)/.exec(p || '')?.[1];
const noLocal = o => isLocal(o.photo) ? { ...o, photo: '' } : o;
const urls = new Map(), missing = new Set(), wanted = new Set();
let wantTimer;

const db = new Promise((ok, no) => {
  const r = indexedDB.open('stocktaker', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('photos');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
db.catch(() => {});
async function photoStore(mode, run) {
  const store = (await db).transaction('photos', mode).objectStore('photos');
  return new Promise((ok, no) => { const r = run(store); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
}
const getBlob = key => photoStore('readonly', s => s.get(key)).catch(() => null);
const putBlob = (key, blob) => photoStore('readwrite', s => s.put(blob, key));

function showPhoto(key, blob) {
  if (!urls.has(key)) urls.set(key, URL.createObjectURL(blob));
  document.querySelectorAll('[data-photo]').forEach(el => {
    if (el.dataset.photo === key) el.replaceWith(h('img', { class: el.dataset.cls, src: urls.get(key), alt: '' }));
  });
}
async function loadPhoto(key) {
  if (missing.has(key) || wanted.has(key)) return;
  const blob = await getBlob(key);
  if (blob) return showPhoto(key, blob);
  if (isLocal(key) || !state.link) return;
  wanted.add(key);
  clearTimeout(wantTimer);
  wantTimer = setTimeout(async () => {
    const batch = [...wanted].slice(0, 20);
    try {
      const { thumbs = {} } = await api({ thumbs: batch }, 60000);
      for (const id of batch) {
        if (!thumbs[id]) { missing.add(id); continue; }
        const got = await (await fetch(thumbs[id])).blob();
        await putBlob(id, got).catch(() => {});
        showPhoto(id, got);
      }
    } catch { batch.forEach(id => missing.add(id)); } // tried again after the next sync
    batch.forEach(id => wanted.delete(id));
    if (wanted.size) { const rest = [...wanted]; wanted.clear(); rest.forEach(loadPhoto); }
  }, 80);
}

async function shrink(file) {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, 1200 / Math.max(img.width, img.height));
  const c = h('canvas');
  c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('no image')), 'image/jpeg', 0.8));
}
const toBase64 = blob => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(r.result.split(',')[1]); r.onerror = () => no(r.error);
  r.readAsDataURL(blob);
});

async function uploadPhotos() {
  for (const [itemId, id] of Object.entries(state.pending)) {
    const item = state.items.find(i => i.id === itemId);
    const blob = item && await getBlob(`local:${id}`);
    let link = '';
    if (blob) {
      const reply = await api({ photo: { itemId, id, data: await toBase64(blob) } }, 60000);
      if (!('photo' in reply)) throw Object.assign(new Error('old-script'), { fromSheet: true });
      link = reply.photo;
    }
    if (state.pending[itemId] !== id) continue; // changed again while uploading
    if (link) {
      await putBlob(driveId(link), blob).catch(() => {});
      for (const o of [state.items.find(i => i.id === itemId), state.outItems[itemId]]) if (o) o.photo = link;
    }
    delete state.pending[itemId];
    save();
  }
}

async function viewPhoto(photo) {
  const id = driveId(photo);
  const img = h('img', { alt: 'Photo of the item' });
  const note = h('p', {}, 'Loading photo');
  const box = h('dialog', { id: 'viewer', 'aria-label': 'Photo' }, note, h('button', { type: 'button', class: 'glass', onclick: () => box.close() }, 'Close'));
  box.addEventListener('close', () => box.remove());
  document.body.append(box); box.showModal();
  try {
    img.src = id ? ((await api({ full: id }, 60000)).full || urls.get(id)) : urls.get(photo) || photo;
  } catch { if (urls.has(id)) img.src = urls.get(id); }
  img.getAttribute('src') ? note.replaceWith(img) : note.textContent = 'Can’t load this photo right now.';
}

const productOf = (i, barcode) => ({ barcode, item: i.item, original: i.original || '', size: i.size || '',
  photo: isLocal(i.photo) ? '' : i.photo || '', location: i.location || 'Cupboard' });

// Barcodes typed into the Sheet, for example by an AI, are remembered for the next scan.
function learnBarcodes() {
  for (const i of state.items) {
    const code = cleanBarcode(i.barcode);
    if (!code || state.products[code] || isSample(i)) continue;
    putProduct(productOf(i, code));
    again = true;
  }
}

let syncing = false, again = false;
async function sync() {
  if (!state.link) return renderStatus();
  if (syncing) { again = true; return; }
  syncing = true; again = false;
  state.sync = 'busy'; renderStatus();
  const sentItems = { ...state.outItems }, sentProducts = { ...state.outProducts };
  try {
    const data = await api({ items: Object.values(sentItems).map(noLocal), products: Object.values(sentProducts).map(noLocal) }, 60000);
    for (const id in sentItems) if (state.outItems[id] === sentItems[id]) delete state.outItems[id];
    for (const c in sentProducts) if (state.outProducts[c] === sentProducts[c]) delete state.outProducts[c];
    const merged = new Map(data.items.map(i => [i.id, i]));
    for (const i of Object.values(state.outItems)) i.status === 'In stock' ? merged.set(i.id, i) : merged.delete(i.id);
    for (const [id, photo] of Object.entries(state.pending)) if (merged.has(id)) merged.get(id).photo = `local:${photo}`;
    state.items = [];
    for (const i of merged.values()) state.items.push({ ...i, location: placeName(i.location, placesIn(state.items)) });
    missing.clear();
    state.products = { ...Object.fromEntries(data.products.map(p => [p.barcode, p])), ...state.outProducts };
    learnBarcodes();
    state.syncedAt = new Date().toISOString();
    save(); render();
    if (Object.keys(state.pending).length) { await uploadPhotos(); render(); }
    state.sync = 'ok'; state.syncError = '';
  } catch (err) {
    state.sync = 'error';
    state.syncError = err.message === 'bad-key' ? 'The passcode is wrong. Check it in settings.'
      : err.message === 'old-script' ? 'Your items are synced, but photos need the newer script in your Sheet. They’re saved on this phone until then.'
      : err.fromSheet ? `The Sheet reported a problem: ${err.message}`
      : 'Can’t reach the Sheet. Changes are saved on this phone and will be sent later.';
  }
  syncing = false;
  renderStatus();
  if (again) sync();
}

// ---------- home ----------
const GROUPS = [
  ['nodate', 'Needs a date'], ['over', 'Past its date'], ['soon', 'Next 3 days'], ['stale', 'Past best before'], ['week', 'This week'], ['later', 'Later'], ['undated', 'No date'],
];
// Left undated on purpose, or still waiting for someone to read the label?
const groupFor = i => !i.expiry && !i.check ? 'undated' : groupOf(daysLeft(i.expiry), i.dateType);
const typeOf = i => i.dateType === 'Unknown' || !i.dateType ? 'Date' : i.dateType;
const niceDate = iso => new Date(iso + 'T12:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

function dayTag(days, cls) {
  if (days === null) return [cls === 'undated' ? '–' : '?', 'no date'];
  if (days === 0) return ['0', 'today'];
  const n = Math.abs(days);
  if (days < 0) return [String(n), n === 1 ? 'day over' : 'days over'];
  if (n > 99) return [String(Math.round(n / 30.4)), 'months'];
  return [String(n), n === 1 ? 'day' : 'days'];
}
function thumb(i, cls = 'thumb') {
  const letter = () => h('span', { class: `${cls} letter`, 'aria-hidden': 'true' }, [...(i.item || '?')][0].toUpperCase());
  const key = isLocal(i.photo) ? i.photo : driveId(i.photo);
  if (key) {
    if (urls.has(key)) return h('img', { class: cls, src: urls.get(key), alt: '' });
    const el = letter();
    el.dataset.photo = key; el.dataset.cls = cls;
    loadPhoto(key);
    return el;
  }
  if (!/^https:\/\//.test(i.photo || '')) return letter();
  const img = h('img', { class: cls, src: i.photo, alt: '', loading: 'lazy' });
  img.addEventListener('error', () => img.replaceWith(letter()));
  return img;
}
function sticker(i, cls = '') {
  const days = daysLeft(i.expiry), group = groupFor(i);
  const [n, label] = dayTag(days, group);
  return h('span', { class: `sticker ${group} ${cls}` }, h('b', {}, n), h('small', {}, label));
}

function finish(item, status) {
  const before = { ...item };
  const qty = Number(item.qty) || 1;
  if (qty > 1) putItem({ ...item, qty: qty - 1 });
  else putItem({ ...item, status });
  toast(`${status === 'Used' ? 'Used' : 'Binned'} ${qty > 1 ? 'one ' : ''}${item.item}`, 'Undo', () => putItem(before));
}

function row(i) {
  const rest = [Number(i.qty) > 1 && `×${i.qty}`, i.location].filter(Boolean).join(' · ');
  const date = i.expiry && h('span', { class: i.dateType === 'Use by' ? 'useBy' : '' }, `${typeOf(i)} ${niceDate(i.expiry)}`);
  return h('li', { class: 'row' },
    h('button', { class: 'open', type: 'button', onclick: () => itemForm(i) },
      sticker(i), thumb(i),
      h('span', { class: 'words' },
        h('strong', {}, i.item),
        i.original && i.original !== i.item && h('span', { class: 'orig' }, i.original),
        h('span', { class: 'meta' }, date, date && rest && ' · ', rest),
        i.check && h('span', { class: 'flag' }, 'Check this date'))),
    h('button', { class: 'done', type: 'button', 'aria-label': `Used ${i.item}`, title: 'Used', onclick: () => finish(i, 'Used') },
      h('span', { 'aria-hidden': 'true' }, '✓')));
}

function hero(first) {
  const days = daysLeft(first.expiry);
  const group = groupFor(first), date = niceDate(first.expiry);
  // Food frozen before its use by date is still safe, and only the person knows when it was frozen.
  const unsafe = group === 'over' && first.dateType === 'Use by' && first.location !== 'Freezer';
  const [title, when] = unsafe ? ['Don’t eat', `Its use by date was ${date}.`]
    : group === 'over' && first.dateType === 'Use by' ? ['Check first', `Its use by date was ${date}. Only eat it if it was frozen by then.`]
    : group === 'over' ? ['Check first', 'Past its date. Look for “use by” on the label. If it says that, don’t eat it.']
    : group === 'stale' ? ['Eat soon', `Best before ${date}. Usually still safe, but may not be at its best.`]
    : ['Eat first', `${typeOf(first) === 'Date' ? 'Good until' : first.dateType} ${days === 0 ? 'today' : date}.`];
  return h('section', { class: `hero ${group}` },
    h('div', { class: 'heroWords' },
      h('p', {}, title),
      h('h2', {}, first.item),
      h('p', { class: 'when' }, `${when} ${first.location ? LOCATIONS.includes(first.location) ? `In the ${first.location.toLowerCase()}.` : `Kept in: ${first.location}.` : ''}`),
      h('div', { class: 'heroActs' },
        h('button', { type: 'button', class: unsafe ? 'line' : 'ink', onclick: () => finish(first, 'Used') }, 'Used it'),
        h('button', { type: 'button', class: unsafe ? 'ink' : 'line', onclick: () => finish(first, 'Binned') }, 'Binned it'))),
    sticker(first, 'big'));
}

function shelf(items) {
  const t = today();
  const days = Array.from({ length: 14 }, (_, n) => {
    const iso = addDays(t, n), d = new Date(iso + 'T12:00');
    const here = items.filter(i => i.expiry === iso);
    return h('li', { class: here.length ? 'has' : '' },
      h('div', { class: 'stack' },
        here.length > 3 && h('span', { class: 'more' }, `+${here.length - 3}`),
        here.slice(0, 3).map(i => h('button', { type: 'button', 'aria-label': `${i.item}, ${niceDate(iso)}`, title: i.item, onclick: () => itemForm(i) }, thumb(i, 'mini')))),
      h('span', { class: `day ${groupOf(n)}` }, h('b', {}, String(d.getDate())),
        n === 0 ? 'Today' : d.toLocaleDateString('en-GB', { weekday: 'short' })));
  });
  return h('section', { class: 'shelf' }, h('h2', {}, 'Next two weeks'),
    h('ol', { tabindex: '0', 'aria-label': 'Items by expiry day' }, days));
}

// The three standard places, then any others in use. A new place gets its own tab as soon as an item is in it.
function placesIn(list) {
  const extra = new Set(list.map(i => i.location).filter(l => l && !LOCATIONS.includes(l)));
  return [...LOCATIONS, ...[...extra].sort((a, b) => a.localeCompare(b))];
}
const allPlaces = () => placesIn([...state.items, ...Object.values(state.products)]);

const count = list => list.reduce((n, i) => n + (Number(i.qty) || 1), 0);

function results(all) {
  const q = state.query;
  const found = all.filter(i => matches(i, q));
  const codes = new Set(all.map(i => cleanBarcode(i.barcode)).filter(Boolean));
  const gone = Object.values(state.products).filter(p => !codes.has(p.barcode) && matches({ ...p, location: '' }, q));
  const n = count(found);
  // In a shop with no signal, say how old the answer is.
  const stale = state.link && state.sync === 'error' && state.syncedAt &&
    `Last synced ${new Date(state.syncedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}.`;
  const places = [...placesIn(found), ''];
  return [
    h('div', { class: 'answer', role: 'status' }, h('h2', {}, n ? `Yes, ${n} at home` : 'None at home'),
      stale && h('p', {}, stale)),
    h('div', { class: 'groups' },
      places.map(place => {
        const list = found.filter(i => i.location === place);
        return list.length ? h('section', { class: 'group' }, h('h2', {}, place || 'No location', h('span', {}, String(count(list)))), h('ul', {}, list.map(row))) : null;
      }),
      gone.length > 0 && h('section', { class: 'group' }, h('h2', {}, 'Had before, none left'),
        h('ul', {}, gone.slice(0, 20).map(p => h('li', { class: 'row past' }, thumb(p),
          h('span', { class: 'words' }, h('strong', {}, p.item), p.original && p.original !== p.item && h('span', { class: 'orig' }, p.original),
            h('span', { class: 'meta' }, p.size || ''))))))),
  ];
}

function render() {
  const main = $('main');
  const strip = main.querySelector('.shelf ol')?.scrollLeft || 0;
  const when = i => i.expiry || (i.check ? '0' : '9');
  const all = [...state.items].sort((a, b) => when(a).localeCompare(when(b)) || a.item.localeCompare(b.item));
  renderStatus();
  $('find').hidden = !all.length && !Object.keys(state.products).length;
  if (state.query && !$('find').hidden) { main.replaceChildren(...results(all)); return; }
  if (!all.length) {
    main.replaceChildren(h('section', { class: 'empty' },
      h('h2', {}, 'Nothing on the shelf yet'),
      h('p', {}, 'Scan a barcode to add your first item, or see how it looks with sample groceries.'),
      h('button', { type: 'button', class: 'line', onclick: addSamples }, 'Show sample items')));
    return;
  }
  if (state.filter !== 'All' && !placesIn(all).includes(state.filter)) state.filter = 'All';
  const shown = all.filter(i => state.filter === 'All' || i.location === state.filter);
  const first = mostUrgent(all);
  const chip = name => h('button', { type: 'button', 'aria-pressed': String(state.filter === name),
    onclick: () => { state.filter = name; render(); } }, name);
  main.replaceChildren(...[
    all.some(isSample) && h('p', { class: 'note' }, 'These are sample items. ',
      h('button', { type: 'button', onclick: () => { state.items = state.items.filter(i => !isSample(i)); save(); render(); } }, 'Clear them')),
    h('div', { class: 'lead' }, first && hero(first), shelf(all)),
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Filter by location' }, ['All', ...placesIn(all)].map(chip)),
    shown.length ? h('div', { class: 'groups' }, GROUPS.map(([key, title]) => {
      const list = shown.filter(i => groupFor(i) === key);
      return list.length && h('section', { class: 'group' }, h('h2', {}, title, h('span', {}, String(list.length))), h('ul', {}, list.map(row)));
    }).filter(Boolean)) : h('p', { class: 'none' }, `Nothing in the ${state.filter.toLowerCase()}.`),
  ].filter(Boolean));
  const ol = main.querySelector('.shelf ol');
  if (ol) ol.scrollLeft = strip;
  const chips = main.querySelector('.chips'), on = chips.querySelector('[aria-pressed="true"]');
  chips.scrollLeft = on.offsetLeft + on.offsetWidth - chips.clientWidth + 16; // keep the chosen tab in view
}

function renderStatus() {
  const waiting = new Set([...Object.keys(state.outItems), ...Object.keys(state.pending)]).size;
  const [cls, text] = !state.link ? ['local', 'Connect Sheet']
    : state.sync === 'error' ? ['error', waiting ? `${waiting} not synced` : 'Not synced']
    : state.sync === 'busy' ? ['busy', 'Syncing'] : ['ok', 'Synced'];
  $('status').className = `status ${cls}`;
  $('status').textContent = text;
}

function addSamples() {
  const t = today();
  const S = (n, item, original, size, d, dateType, location, qty = 1, photo = '', check = '') => ({
    id: `sample-${n}`, item, original, size, qty, expiry: addDays(t, d), dateType, dateText: '', check, location, status: 'In stock', barcode: '', photo, updated: '' });
  const off = 'https://images.openfoodfacts.org/images/products/';
  state.items.push(
    S(1, 'Silken tofu', '絹ごし豆腐', '300 g', 1, 'Use by', 'Fridge'),
    S(2, 'Chicken thighs', '', '650 g', 2, 'Use by', 'Fridge'),
    S(3, 'Fresh milk', '牛乳', '1 L', 5, 'Best before', 'Fridge', 2),
    S(4, 'Choy sum', '菜心', '', 5, 'Unknown', 'Fridge', 1, '', 'CHECK'),
    S(5, 'Greek yogurt', '', '500 g', -1, 'Use by', 'Fridge'),
    S(6, 'Prawn dumplings', '蝦餃', '12 pcs', 11, 'Best before', 'Freezer'),
    S(7, 'Nutella', '', '400 g', 170, 'Best before', 'Cupboard', 1, off + '301/762/042/2003/front_en.879.200.jpg'),
    S(8, 'Beanz in a rich tomato sauce', '', '415 g', 410, 'Best before', 'Cupboard', 4, off + '500/015/702/4671/front_en.459.200.jpg'),
    S(9, 'Rice crackers', 'せんべい', '120 g', -12, 'Best before', 'Cupboard'));
  save(); render();
}

// ---------- toast ----------
let toastTimer;
function toast(text, action, fn) {
  clearTimeout(toastTimer);
  $('toast').replaceChildren(h('span', {}, text),
    ...(action ? [h('button', { type: 'button', onclick: () => { $('toast').replaceChildren(); fn(); } }, action)] : []));
  toastTimer = setTimeout(() => $('toast').replaceChildren(), 6000);
}

// ---------- panel: add/edit, paste, settings ----------
const panel = $('panel');
function openPanel(title, ...body) {
  panel.setAttribute('aria-label', title);
  panel.replaceChildren(h('div', { class: 'head' }, h('h2', {}, title),
    h('button', { type: 'button', class: 'x', 'aria-label': 'Close', onclick: () => panel.close() }, '×')), ...body);
  if (!panel.open) panel.showModal();
  panel.scrollTop = 0;
}
panel.addEventListener('click', e => { if (e.target === panel) panel.close(); });

const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
const select = (name, list, value) => h('select', { name }, list.map(o => h('option', { value: o, selected: o === value }, o)));

// For a barcode nobody knows: attach it to something already in the list.
function linkTo(code) {
  const list = state.items.filter(i => !i.barcode && !isSample(i)).sort((a, b) => a.item.localeCompare(b.item));
  if (!list.length) return null;
  const pick = h('select', { onchange: () => {
    const i = state.items.find(x => x.id === pick.value);
    if (!i) return;
    putProduct(productOf(i, code));
    putItem({ ...i, barcode: code });
    panel.close();
    toast(`Barcode saved for ${i.item}`);
  } }, h('option', { value: '' }, 'Choose an item'), list.map(i => h('option', { value: i.id }, [i.item, i.original].filter(Boolean).join(' · '))));
  return field('Already in your list? Link the barcode to it', pick);
}

function itemForm(item, { scanned = false, note = '', searchFor = '' } = {}) {
  const isNew = !item.id;
  const date = h('input', { type: 'date', name: 'expiry', value: item.expiry || '', min: '2020-01-01', max: '2099-12-31' });
  const have = scanned && item.barcode ? state.items.filter(i => cleanBarcode(i.barcode) === item.barcode) : [];
  const quick = [['+3 days', 3], ['+1 week', 7], ['+1 month', 30], ['+6 months', 182], ['+1 year', 365]];
  const qty = h('input', { type: 'number', name: 'qty', min: '1', max: '999', inputmode: 'numeric', value: item.qty || 1 });
  const step = n => () => { qty.value = Math.max(1, (Number(qty.value) || 1) + n); };
  const problem = h('p', { class: 'problem', role: 'alert' });

  const unsure = h('input', { type: 'checkbox', name: 'unsure', checked: !!item.check });
  date.addEventListener('change', () => { if (item.check) unsure.checked = false; }); // the date has just been checked

  const NEW = '+ New place';
  const place = select('location', [...new Set([...allPlaces(), item.location].filter(Boolean)), NEW], item.location || 'Fridge');
  const newPlace = h('input', { name: 'newPlace', autocomplete: 'off', maxlength: '30', placeholder: 'For example, Garage' });
  const newField = field('Name of the new place', newPlace);
  newField.hidden = true;
  place.addEventListener('change', () => { newField.hidden = place.value !== NEW; if (!newField.hidden) newPlace.focus(); });

  let picked = null; // a new photo, shrunk and ready to save
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
    if (!file.files[0]) return;
    try {
      picked = await shrink(file.files[0]);
      frame.replaceChildren(h('img', { class: 'photo', src: URL.createObjectURL(picked), alt: 'New photo' }));
      frame.disabled = true;
      pick.textContent = 'Change photo'; problem.textContent = '';
    } catch { problem.textContent = 'That photo couldn’t be opened. Try another one.'; }
  } });
  const frame = h('button', { type: 'button', class: 'frame', 'aria-label': 'View photo', disabled: !item.photo, onclick: () => viewPhoto(item.photo) },
    thumb({ ...item, item: item.item || '?' }, 'photo'));
  const pick = h('button', { type: 'button', class: 'pick', onclick: () => file.click() }, item.photo ? 'Change photo' : 'Add photo');

  const form = h('form', { novalidate: true, onsubmit: async e => {
    e.preventDefault();
    const next = e.submitter?.value === 'next';
    const f = Object.fromEntries(new FormData(form));
    if (!f.item.trim()) { problem.textContent = 'Give the item a name.'; form.elements.namedItem('item').focus(); return; }
    const where = f.location === NEW ? placeName(f.newPlace, allPlaces()) : f.location;
    if (!where || ['all', NEW.toLowerCase()].includes(where.toLowerCase())) {
      problem.textContent = where ? 'Choose a different name for the place.' : 'Name the new place.'; newPlace.focus(); return;
    }
    if (date.validity.badInput || (f.expiry && !isDate(f.expiry))) { problem.textContent = 'Finish the expiry date, or clear it.'; date.focus(); return; }
    const out = { original: '', size: '', dateText: '', barcode: '', photo: '', ...item,
      id: item.id || crypto.randomUUID(), item: f.item.trim(), original: f.original.trim(), size: f.size.trim(),
      qty: Math.max(1, Math.round(Number(f.qty)) || 1), expiry: f.expiry, dateType: f.expiry ? f.dateType : 'Unknown',
      location: where, check: f.unsure ? 'CHECK' : '', status: 'In stock' };
    if (picked) {
      const id = crypto.randomUUID();
      try { await putBlob(`local:${id}`, picked); }
      catch { problem.textContent = 'This phone has no room for the photo. Free some space, then save again.'; return; }
      out.photo = `local:${id}`;
      if (!isSample(out)) state.pending[out.id] = id;
    }
    if (out.barcode) {
      const p = { barcode: out.barcode, item: out.item, original: out.original, size: out.size,
        photo: isLocal(out.photo) ? state.products[out.barcode]?.photo || '' : out.photo, location: out.location };
      if (JSON.stringify(p) !== JSON.stringify(state.products[out.barcode])) putProduct(p);
    }
    putItem(out);
    panel.close();
    toast(isNew ? `Added ${out.item}` : `Saved ${out.item}`);
    if (next) openScanner();
  } },
    h('div', { class: 'who' }, h('div', { class: 'pic' }, frame, pick, file),
      h('div', {}, field('Name', h('input', { name: 'item', value: item.item || '', autocomplete: 'off', maxlength: '200' })),
        item.barcode && h('p', { class: 'code' }, item.barcode))),
    have.length > 0 && h('div', { class: 'have' }, h('strong', {}, `You already have ${count(have)} at home`),
      have.map(i => h('span', {}, [i.location, i.expiry && `${typeOf(i).toLowerCase()} ${niceDate(i.expiry)}`].filter(Boolean).join(', ')))),
    note && h('p', { class: 'hint' }, note, ' ',
      searchFor && h('a', { href: `https://www.google.com/search?q=${searchFor}`, target: '_blank', rel: 'noopener noreferrer' }, 'Search the web for it')),
    searchFor && linkTo(searchFor),
    item.dateText && h('p', { class: 'hint' }, `Label says: ${item.dateText}`),
    field('Expiry date (optional)', date),
    h('div', { class: 'quick', role: 'group', 'aria-label': 'Quick dates from today' },
      quick.map(([t, n]) => h('button', { type: 'button', onclick: () => { date.value = addDays(today(), n); if (item.check) unsure.checked = false; problem.textContent = ''; } }, t))),
    h('fieldset', { class: 'types' }, h('legend', {}, 'Date type'),
      h('div', {}, DATE_TYPES.map(t => h('label', {},
        h('input', { type: 'radio', name: 'dateType', value: t, checked: t === (DATE_TYPES.includes(item.dateType) ? item.dateType : 'Unknown') }), h('span', {}, t)))),
      h('p', { class: 'hint' }, 'Use by is about safety. Best before is about quality.')),
    h('label', { class: 'tick' }, unsure, 'I’m not sure about the date'),
    field('Keep in', place),
    newField,
    h('div', { class: 'pair' },
      h('div', { class: 'field' }, h('span', { id: 'qtyLabel' }, 'Quantity'), h('div', { class: 'step', role: 'group', 'aria-labelledby': 'qtyLabel' },
        h('button', { type: 'button', 'aria-label': 'One fewer', onclick: step(-1) }, '−'), qty,
        h('button', { type: 'button', 'aria-label': 'One more', onclick: step(1) }, '+'))),
      field('Size', h('input', { name: 'size', value: item.size || '', autocomplete: 'off', maxlength: '60' }))),
    field('Name on the label (optional)', h('input', { name: 'original', value: item.original || '', autocomplete: 'off', maxlength: '200' })),
    problem,
    h('div', { class: 'acts' },
      scanned && h('button', { class: 'ink', value: 'next' }, 'Save and scan next'),
      h('button', { class: scanned ? 'line' : 'ink', value: 'save' }, 'Save'),
      !isNew && h('button', { type: 'button', class: 'line', onclick: () => { panel.close(); finish(item, 'Used'); } }, Number(item.qty) > 1 ? 'Used one' : 'Used'),
      !isNew && h('button', { type: 'button', class: 'line', onclick: () => { panel.close(); finish(item, 'Binned'); } }, Number(item.qty) > 1 ? 'Binned one' : 'Binned')));
  openPanel(isNew ? 'Add item' : 'Edit item', form);
  if (isNew) (item.item ? date : form.elements.namedItem('item')).focus();
}

const appPrompt = () => `When I send grocery photos, use your browser to add them to my Stocktaker app:
${new URL('./', document.baseURI).href}
First open these instructions and follow them:
${new URL('instructions.html', document.baseURI).href}
Use only the app, not the Google Sheet. If the top right says "Connect Sheet", stop and ask me for the invite link.
Wait for "Synced" before you finish. Then list each item and expiry date you added, and anything you were not sure about.`;

function pastePanel() {
  const box = h('textarea', { rows: '6', placeholder: 'Paste the AI’s reply here', 'aria-label': 'Rows from the AI' });
  const out = h('div', {});
  const read = () => {
    const rows = parseRows(box.value, allPlaces());
    if (!rows.length) {
      out.replaceChildren(box.value.trim()
        ? h('p', { class: 'problem' }, 'No rows found. Use the copy button on the AI’s code block, so the tabs between columns are kept.') : '');
      return;
    }
    const lines = rows.map(r => {
      const on = h('input', { type: 'checkbox', checked: true, 'aria-label': `Add ${r.item}` });
      const date = h('input', { type: 'date', value: r.expiry, 'aria-label': `Expiry date for ${r.item}` });
      return { r, on, date, el: h('li', { class: r.check ? 'warn' : '' }, on,
        h('div', {}, h('strong', {}, r.item), h('span', { class: 'meta' }, [r.expiry && r.dateType !== 'Unknown' && r.dateType, r.dateText && `Label: ${r.dateText}`, r.location, `×${r.qty}`].filter(Boolean).join(' · ')),
          r.check && h('span', { class: 'flag' }, r.expiry ? 'The AI was unsure. Check the date.' : 'No date found. Add one.')), date) };
    });
    out.replaceChildren(h('ul', { class: 'review' }, lines.map(l => l.el)),
      h('button', { type: 'button', class: 'ink wide', onclick: () => {
        const picked = lines.filter(l => l.on.checked);
        picked.forEach(({ r, date }) => putItem({ ...r, id: crypto.randomUUID(), expiry: date.value,
          check: !date.value || (r.check && date.value === r.expiry) ? r.check || 'CHECK' : '', status: 'In stock', barcode: '', photo: '' }));
        panel.close();
        toast(`Added ${picked.length} ${picked.length === 1 ? 'item' : 'items'}`);
      } }, 'Add ticked items'));
  };
  box.addEventListener('input', read);
  openPanel('Add with AI',
    h('h3', {}, 'If it can use a browser'),
    h('p', { class: 'hint' }, 'Save this prompt in Muse or ChatGPT, then just send photos. Its browser needs your invite link first: tap Synced, then Copy invite link. It follows the ',
      h('a', { href: 'instructions.html', target: '_blank' }, 'instructions page'), '.'),
    h('button', { type: 'button', class: 'line wide', onclick: () => copy(appPrompt(), 'Prompt copied') }, 'Copy prompt'),
    h('h3', {}, 'If it can only reply'),
    h('p', { class: 'hint' }, 'Send your photos with these instructions, then paste the reply below.'),
    h('button', { type: 'button', class: 'line wide', onclick: () => copy(AI_PROMPT, 'Instructions copied') }, 'Copy instructions'),
    box, out);
}

async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch { prompt('Copy this:', text); }
}

const inviteLink = l => `${location.origin}${location.pathname}#join=${btoa(JSON.stringify(l))}`;
function readInvite(text) {
  try {
    const l = JSON.parse(atob(decodeURIComponent(text.split('#join=')[1])));
    return goodUrl(l.url) && l.key ? { url: l.url, key: String(l.key) } : null;
  } catch { return null; }
}
const localDev = ['localhost', '127.0.0.1'].includes(location.hostname);
const goodUrl = u => /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u) || (localDev && u === `${location.origin}/exec`);

function connect(link) {
  state.link = link;
  state.items = state.items.filter(i => !isSample(i));
  save(); render(); sync();
}

function settingsPanel() {
  const problem = h('p', { class: 'problem', role: 'alert' });
  if (state.link) {
    openPanel('Google Sheet',
      h('p', { class: 'hint' }, state.syncError || 'Connected. Changes sync when you make them and when you open the app.'),
      h('div', { class: 'acts' },
        h('button', { type: 'button', class: 'ink', onclick: () => { panel.close(); sync(); } }, 'Sync now'),
        h('button', { type: 'button', class: 'line', onclick: () => copy(inviteLink(state.link), 'Invite link copied') }, 'Copy invite link'),
        h('button', { type: 'button', class: 'line', onclick: () => {
          if ((Object.keys(state.outItems).length || Object.keys(state.pending).length) && !confirm('Some changes haven’t reached the Sheet. Disconnect anyway? They stay on this phone.')) return;
          state.link = null; state.sync = 'idle'; state.syncError = ''; save(); renderStatus(); panel.close();
        } }, 'Disconnect')),
      h('p', { class: 'hint' }, 'The invite link includes the passcode, so only send it to people in your household.'));
    return;
  }
  const url = h('input', { name: 'url', type: 'text', inputmode: 'url', autocomplete: 'off', placeholder: 'https://script.google.com/macros/s/…/exec' });
  const key = h('input', { name: 'key', autocomplete: 'off' });
  openPanel('Connect your Google Sheet',
    h('p', { class: 'hint' }, 'Paste the web app link and passcode from your Sheet. If someone sent you an invite link, paste that in the first box and leave the passcode blank.'),
    h('form', { novalidate: true, onsubmit: e => {
      e.preventDefault();
      const u = url.value.trim();
      const link = u.includes('#join=') ? readInvite(u) : goodUrl(u) && key.value.trim() ? { url: u, key: key.value.trim() } : null;
      if (!link) { problem.textContent = 'That doesn’t look right. The link should end in /exec, and it needs the passcode.'; return; }
      panel.close(); connect(link);
    } }, field('Link', url), field('Passcode', key), problem, h('div', { class: 'acts' }, h('button', { class: 'ink' }, 'Connect'))));
}

// ---------- barcode ----------
let detector;
async function getDetector() {
  if (detector) return detector;
  const formats = ['ean_13', 'ean_8', 'upc_a'];
  if ('BarcodeDetector' in window) {
    const ok = await window.BarcodeDetector.getSupportedFormats().catch(() => []);
    if (formats.every(f => ok.includes(f))) return detector = new window.BarcodeDetector({ formats });
  }
  const api = window.BarcodeDetectionAPI; // iPhone and desktop: bundled ZXing reader
  api.prepareZXingModule({ overrides: { locateFile: (p, prefix) => p.endsWith('.wasm') ? new URL('vendor/zxing_reader.wasm', document.baseURI).href : prefix + p } });
  return detector = new api.BarcodeDetector({ formats });
}

// Draws part of a picture at a chosen size, so small barcodes get enough pixels to read.
const work = document.createElement('canvas');
function cut(src, sx, sy, sw, sh, scale) {
  work.width = Math.round(sw * scale); work.height = Math.round(sh * scale);
  work.getContext('2d', { willReadFrequently: true }).drawImage(src, sx, sy, sw, sh, 0, 0, work.width, work.height);
  return work;
}
async function codeIn(det, src) {
  const hits = await det.detect(src).catch(() => []);
  return hits.map(x => cleanBarcode(x.rawValue)).find(Boolean);
}
async function codeInPhoto(file) {
  const det = await getDetector();
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const { width: w, height: h } = img;
  try {
    for (const size of [1600, 2800, 900]) {
      const code = await codeIn(det, cut(img, 0, 0, w, h, Math.min(1, size / Math.max(w, h))));
      if (code) return code;
    }
    return await codeIn(det, cut(img, w * 0.2, h * 0.2, w * 0.6, h * 0.6, Math.min(2, 2400 / (Math.max(w, h) * 0.6))));
  } finally { img.close(); }
}

const scanner = $('scanner');
let stream;
function stopCamera() { stream?.getTracks().forEach(t => t.stop()); stream = null; }
scanner.addEventListener('close', stopCamera);

async function openScanner(notice = '') {
  const video = h('video', { playsinline: true, muted: true, autoplay: true });
  video.muted = true;
  const msg = h('p', { class: 'scanMsg', role: 'status' }, notice || 'Point at the barcode');
  const digits = h('input', { inputmode: 'numeric', placeholder: 'Or type the number', 'aria-label': 'Barcode number', autocomplete: 'off' });
  const torch = h('button', { type: 'button', class: 'glass', hidden: true, 'aria-pressed': 'false' }, 'Light');
  const zoom = h('button', { type: 'button', class: 'glass', hidden: true, 'aria-pressed': 'false' }, 'Zoom');
  // The phone's own camera focuses better up close. Opening it may close this scanner.
  const still = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, onchange: async () => {
    if (!still.files[0]) return;
    msg.textContent = 'Reading the photo';
    const code = await codeInPhoto(still.files[0]).catch(() => null);
    still.value = '';
    if (code) return found(code);
    const sorry = 'No barcode found in that photo. Try again closer up, or type the number.';
    scanner.open ? msg.textContent = sorry : openScanner(sorry);
  } });
  scanner.replaceChildren(video, h('div', { class: 'aim', 'aria-hidden': 'true' }),
    h('div', { class: 'scanTop' }, h('button', { type: 'button', class: 'glass', onclick: () => scanner.close() }, 'Close'),
      h('div', {}, zoom, torch, h('button', { type: 'button', class: 'glass', onclick: () => still.click() }, 'Photo'), still)),
    h('div', { class: 'scanFoot' }, msg, h('form', { onsubmit: e => {
      e.preventDefault();
      const code = cleanBarcode(digits.value);
      code ? found(code) : msg.textContent = 'That number isn’t a valid barcode. Check the digits.';
    } }, digits, h('button', { class: 'ink' }, 'Find'))));
  if (!scanner.open) scanner.showModal();

  let mine;
  try {
    if (!navigator.mediaDevices) throw new Error('no camera');
    mine = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } });
  } catch (err) {
    msg.textContent = err.name === 'NotAllowedError' ? 'Camera access is off. Allow it in your browser settings, or type the number.'
      : 'No camera available. Type the number below the bars.';
    return;
  }
  if (!scanner.open || !video.isConnected) { mine.getTracks().forEach(t => t.stop()); return; }
  stream = mine;
  video.srcObject = mine;
  const track = mine.getVideoTracks()[0];
  const can = track.getCapabilities?.() || {};
  const set = {};
  const apply = change => track.applyConstraints({ advanced: [Object.assign(set, change)] }).catch(() => {});
  const toggle = (button, change) => {
    button.hidden = false;
    button.addEventListener('click', () => {
      const on = button.getAttribute('aria-pressed') !== 'true';
      button.setAttribute('aria-pressed', String(on));
      apply(change(on));
    });
  };
  if (can.focusMode?.includes?.('continuous')) apply({ focusMode: 'continuous' });
  if (can.torch) toggle(torch, on => ({ torch: on }));
  if (can.zoom?.max >= 2) toggle(zoom, on => ({ zoom: on ? 2 : Math.max(1, can.zoom.min) }));
  let last = '', det;
  try { det = await getDetector(); } catch { msg.textContent = 'The scanner didn’t load. Type the number instead.'; return; }
  const started = Date.now();
  let turn = 0, hinted = false;
  while (scanner.open && stream === mine) {
    if (video.readyState >= 2) {
      // Alternate between the whole view and an enlarged middle, for small barcodes.
      const { videoWidth: w, videoHeight: h } = video;
      const code = await codeIn(det, turn++ % 2 ? cut(video, w * 0.2, h * 0.2, w * 0.6, h * 0.6, 2) : video);
      if (code && code === last && scanner.open && stream === mine) return found(code); // seen twice in a row
      last = code || last;
    }
    if (!hinted && Date.now() - started > 6000) {
      hinted = true;
      msg.textContent = 'Not reading? Move back to about 20 cm, or tap Photo.';
    }
    await new Promise(r => setTimeout(r, 90));
  }
}

async function found(code) {
  navigator.vibrate?.(60);
  scanner.close();
  const known = state.products[code];
  if (known) return itemForm({ ...known, qty: 1 }, { scanned: true });
  openPanel('Looking it up', h('p', { class: 'hint' }, `Barcode ${code}`));
  const { product, failed } = await lookup(code);
  if (!panel.open) return;
  itemForm(product || { barcode: code, qty: 1, location: 'Cupboard' }, { scanned: true, searchFor: product ? '' : code,
    note: product ? '' : failed ? 'Barcode read, but the product database can’t be reached. Type the name and it will be remembered.'
      : 'Barcode read, but this product isn’t in the database. Type the name once and it will be remembered.' });
}

async function lookup(code) {
  const fields = 'product_name,product_name_en,product_name_ja,product_name_zh,quantity,categories_tags,image_front_small_url';
  try {
    const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=${fields}`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok && res.status !== 404) return { failed: true };
    const { product: p } = await res.json();
    const item = p && (p.product_name_en || p.product_name || p.product_name_ja || p.product_name_zh);
    if (!item) return {};
    const original = [p.product_name_ja, p.product_name_zh, p.product_name].find(n => n && n !== item) || '';
    return { product: { barcode: code, item, original, size: (p.quantity || '').replace(/\s*[e℮]$/, ''), qty: 1,
      photo: p.image_front_small_url || '', location: guessLocation(p.categories_tags) } };
  } catch { return { failed: true }; }
}

// ---------- start ----------
$('scan').addEventListener('click', () => openScanner());
const search = text => { state.query = text.trim(); $('clear').hidden = !text; render(); };
$('query').addEventListener('input', e => { search(e.target.value); scrollTo(0, 0); });
$('query').addEventListener('keydown', e => { if (e.key === 'Escape') { e.target.value = ''; search(''); } });
$('find').addEventListener('submit', e => { e.preventDefault(); $('query').blur(); });
$('clear').addEventListener('click', () => { $('query').value = ''; search(''); $('query').focus(); });
$('byHand').addEventListener('click', () => itemForm({}));
$('paste').addEventListener('click', pastePanel);
$('status').addEventListener('click', settingsPanel);
addEventListener('online', sync);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (scanner.open) scanner.close(); return; }
  render(); sync();
});

const invite = location.hash.startsWith('#join=') && readInvite(location.hash);
if (location.hash.startsWith('#join=')) history.replaceState(null, '', location.pathname);
render();
if (invite && (!state.link || confirm('Switch this phone to the Sheet in the invite link?'))) connect(invite);
else sync();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
