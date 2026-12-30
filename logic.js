// Pure rules, no DOM: dates, barcodes and reading pasted AI rows.
export const LOCATIONS = ['Fridge', 'Freezer', 'Cupboard'];
export const CATEGORIES = ['Chinese herbs', 'Dried food', 'Tins and sauces', 'Drinks', 'Medicine', 'Household'];
export const DATE_TYPES = ['Use by', 'Best before', 'Unknown'];

export const isoOf = d =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function isDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return false;
  const d = new Date(+m[1], m[2] - 1, +m[3]);
  return isoOf(d) === iso;
}

export function daysLeft(iso, today = isoOf(new Date())) {
  if (!isDate(iso)) return null;
  const utc = s => Date.UTC(+s.slice(0, 4), s.slice(5, 7) - 1, +s.slice(8, 10));
  return Math.round((utc(iso) - utc(today)) / 864e5);
}

export function addDays(iso, n) {
  return isoOf(new Date(+iso.slice(0, 4), iso.slice(5, 7) - 1, +iso.slice(8, 10) + n));
}

// Use by is about safety, Best before only about quality. An unknown type is treated as Use by, to be careful.
export function groupOf(days, dateType) {
  if (days === null) return 'nodate';
  if (days < 0) return dateType === 'Best before' ? 'stale' : 'over';
  if (days <= 3) return 'soon';
  if (days <= 7) return 'week';
  return 'later';
}

// Returns a clean EAN-8/EAN-13 code, or null if the check digit is wrong. UPC-A gains a leading 0.
export function cleanBarcode(raw) {
  let c = String(raw || '').replace(/[\s-]/g, '');
  if (!/^(\d{8}|\d{12}|\d{13})$/.test(c)) return null;
  if (c.length === 12) c = '0' + c;
  const digits = [...c].map(Number);
  const check = digits.pop();
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === check ? c : null;
}

export function guessLocation(tags = []) {
  const t = tags.join(' ');
  if (/frozen|ice-cream/.test(t)) return 'Freezer';
  if (/dair|milk|yogurt|cheese|butter|meat|fish|seafood|tofu|fresh|chilled|refrigerated|egg/.test(t) &&
      !/canned|plant-based-foods|dried|uht/.test(t)) return 'Fridge';
  return 'Cupboard';
}

// Ignores case, accents, full-width letters, and hiragana versus katakana.
export const plain = s => String(s || '').normalize('NFKC').normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC')
  .toLowerCase().replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60));

// Every word must appear somewhere; plurals match singulars.
export function matches(item, query) {
  const text = plain([item.item, item.original, item.size, item.location, item.category, item.barcode].join(' '));
  return plain(query).split(/\s+/).filter(Boolean).every(word => {
    const forms = [word];
    if (/^[a-z]{4,}$/.test(word)) {
      if (word.endsWith('ies')) forms.push(word.slice(0, -3) + 'y');
      if (word.endsWith('es')) forms.push(word.slice(0, -2));
      if (word.endsWith('s') && !word.endsWith('ss')) forms.push(word.slice(0, -1));
    }
    return forms.some(f => text.includes(f));
  });
}

// Tidies a place or category name and reuses the spelling of one that already exists.
export function placeName(raw, known = LOCATIONS) {
  const name = String(raw || '').normalize('NFC').trim().replace(/\s+/g, ' ').slice(0, 30);
  return known.find(k => k.toLowerCase() === name.toLowerCase()) || name;
}

const oneOf = (list, v, fallback) => list.find(x => x.toLowerCase() === String(v).toLowerCase()) || fallback;

// Tab-separated rows in the column order the AI instructions ask for.
export function parseRows(text, places = LOCATIONS) {
  const rows = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.includes('\t')) continue;
    const c = line.split('\t').map(s => s.trim());
    if (/^item( name)?\b/i.test(c[0]) && /expiry/i.test(c[4] || '')) continue;
    const item = c[0] || c[1];
    if (!item) continue;
    const dated = isDate(c[4]);
    const location = oneOf(places, c[8], '');
    rows.push({
      item, original: c[1] || '', size: c[2] || '',
      qty: Math.max(1, Math.round(Number(c[3])) || 1),
      expiry: dated ? c[4] : '',
      dateType: oneOf(DATE_TYPES, c[5], 'Unknown'),
      dateText: c[6] || '',
      check: c[7] || !dated ? 'CHECK' : '',
      location: location || 'Cupboard',
    });
  }
  return rows;
}

// Expiry filters. These things keep for months, so "soon" is measured in months too.
export const DUE = [['past', 'Past date'], ['month', 'Next 30 days'], ['half', 'Next 6 months'], ['none', 'No date']];
export function inDue(item, due, today) {
  const days = daysLeft(item.expiry, today);
  if (days === null) return due === 'none';
  return due === 'past' ? days < 0 : due === 'month' ? days >= 0 && days <= 30 : due === 'half' ? days >= 0 && days <= 182 : false;
}

// What to deal with first: unsafe, then due soon, then past best before. On the same day, Use by goes first.
const URGENCY = ['over', 'soon', 'stale', 'week', 'later'];
export function mostUrgent(items, today) {
  const rank = i => URGENCY.indexOf(groupOf(daysLeft(i.expiry, today), i.dateType));
  return items.filter(i => isDate(i.expiry)).sort((a, b) => rank(a) - rank(b) || a.expiry.localeCompare(b.expiry) ||
    (b.dateType === 'Use by') - (a.dateType === 'Use by'))[0];
}

export const AI_PROMPT = `Extract grocery items from my photos. Reply with only a code block of tab-separated rows, with no header, in this column order:

1. Item name in English
2. Original name on the label
3. Size
4. Quantity
5. Expiry date as YYYY-MM-DD
6. Date type: Use by, Best before or Unknown
7. Date text exactly as printed
8. CHECK if anything is unclear, otherwise blank
9. Location: Fridge, Freezer or Cupboard (your suggestion)
10. Status: always "In stock"

Rules:
- One row per product and expiry date. Keep all 10 columns, leaving unknown values blank. Never guess a date.
- If only month and year are shown, use the last day of the month.
- 消費期限 / 此日期前食用 = Use by. 賞味期限 / 此日期前最佳 = Best before.
- Ignore production dates (製造日, 生產日期) and batch codes.
- Japanese labels are year-month-day. UK labels are day-month-year.
- If the date order is unclear, put CHECK in column 8.`;
