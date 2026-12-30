/**
 * Stocktaker: turns this Google Sheet into the app's database.
 * Setup steps are in README.md.
 */

// Who gets the daily reminder. Separate with commas. Blank = only you.
const REMINDER_EMAILS = '';
const REMINDER_HOUR = 8;
const REMIND_WITHIN_DAYS = 3;

const FIELDS = ['item', 'original', 'size', 'qty', 'expiry', 'dateType', 'dateText', 'check',
  'location', 'status', 'barcode', 'photo', 'id', 'updated', 'category'];
const HEADERS = ['Item', 'Original name', 'Size', 'Qty', 'Expiry date', 'Date type', 'Date text', 'Check',
  'Location', 'Status', 'Barcode', 'Photo', 'ID', 'Updated', 'Category'];
const P_FIELDS = ['barcode', 'item', 'original', 'size', 'photo', 'location'];
const P_HEADERS = ['Barcode', 'Item', 'Original name', 'Size', 'Photo', 'Location'];
const STATUSES = ['In stock', 'Used', 'Binned'];
const PHOTO_FOLDER = 'Stocktaker photos';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Stocktaker')
    .addItem('Set up', 'setup')
    .addItem('Show passcode', 'showPasscode')
    .addToUi();
}

/** Safe to run again: it never clears existing rows. */
function setup() {
  const ss = SpreadsheetApp.getActive();
  const stock = tab_(ss, 'Stock', HEADERS);
  const products = tab_(ss, 'Products', P_HEADERS);
  const rows = stock.getMaxRows() - 1;

  stock.getRange(2, 1, rows, HEADERS.length).setNumberFormat('@');
  stock.getRange(2, 4, rows, 1).setNumberFormat('0');
  stock.getRange(2, 5, rows, 1).setNumberFormat('yyyy-mm-dd');
  products.getRange(2, 1, products.getMaxRows() - 1, P_HEADERS.length).setNumberFormat('@');

  const pick = list => SpreadsheetApp.newDataValidation().requireValueInList(list, true).build();
  stock.getRange(2, 6, rows, 1).setDataValidation(pick(['Use by', 'Best before', 'Unknown']));
  stock.getRange(2, 9, rows, 1).setDataValidation(pick(['Fridge', 'Freezer', 'Cupboard']));
  stock.getRange(2, 10, rows, 1).setDataValidation(pick(STATUSES));

  const area = [stock.getRange(2, 1, rows, 10)];
  const rule = (formula, colour) => SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied(formula).setBackground(colour).setRanges(area).build();
  stock.setConditionalFormatRules([
    rule('=AND($J2="In stock",$E2<>"",$E2<TODAY(),$F2="Best before")', '#FBE3C0'),
    rule('=AND($J2="In stock",$E2<>"",$E2<TODAY())', '#F9C6CC'),
    rule('=AND($J2="In stock",$E2<>"",$E2<=TODAY()+3)', '#FFF1A6'),
    rule('=AND($J2<>"",$J2<>"In stock")', '#E3E8EA'),
  ]);

  if (!ss.getSheetByName('Use soon')) {
    const soon = tab_(ss, 'Use soon', ['Item', 'Qty', 'Expiry date', 'Date type', 'Location']);
    soon.getRange('C2:C').setNumberFormat('yyyy-mm-dd');
    soon.getRange('A2').setFormula(
      '=IFERROR(QUERY(Stock!A2:J,"select A,D,E,F,I where J=\'In stock\' and E is not null order by E",0),"Nothing in stock")');
  }

  photoFolder_();

  // The blank tab every new Google Sheet starts with. Kept if anything is in it.
  const blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0) ss.deleteSheet(blank);

  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('KEY')) props.setProperty('KEY', Utilities.getUuid().replace(/-/g, ''));

  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'dailyReminder')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailyReminder').timeBased().everyDays(1).atHour(REMINDER_HOUR).create();

  showPasscode();
}

function showPasscode() {
  const key = PropertiesService.getScriptProperties().getProperty('KEY') || 'Run "Set up" first.';
  SpreadsheetApp.getUi().alert('Stocktaker passcode', key, SpreadsheetApp.getUi().ButtonSet.OK);
}

/** The app sends its changes and gets the current stock back, in one call. */
function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const key = PropertiesService.getScriptProperties().getProperty('KEY');
    if (!key || body.key !== key) return json_({ error: 'bad-key' });

    if (body.thumbs || body.full) return json_(readPhotos_(body.thumbs || [], body.full));

    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      if (body.photo) return json_(savePhoto_(body.photo));
      return json_(sync_((body.items || []).slice(0, 500), (body.products || []).slice(0, 500)));
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json_({ error: String(err && err.message || err) });
  }
}

function doGet() {
  return json_({ ok: true, app: 'Stocktaker' });
}

function sync_(items, products) {
  const ss = SpreadsheetApp.getActive();
  const zone = ss.getSpreadsheetTimeZone();
  const stock = ss.getSheetByName('Stock');
  const rows = read_(stock, FIELDS, zone);
  adoptPictures_(stock, rows);

  // Rows typed or pasted straight into the Sheet have no ID yet.
  rows.filter(r => r.item && !r.id).forEach(r => {
    r.id = Utilities.getUuid();
    if (!STATUSES.includes(r.status)) r.status = 'In stock';
    write_(stock, FIELDS, r, r.row);
  });

  const byId = new Map(rows.filter(r => r.id).map(r => [r.id, r]));
  items.filter(i => i && i.id && i.item).forEach(i => {
    const old = byId.get(i.id);
    if (old && String(old.updated) > String(i.updated)) return;
    if (!STATUSES.includes(i.status)) i.status = 'In stock';
    if (old && i.category === undefined) i.category = old.category; // a phone still on an older app
    if (old && !i.photo) { i.photo = old.photo; i.picture = old.picture; }
    i.row = write_(stock, FIELDS, i, old && old.row);
    byId.set(i.id, i);
  });

  const pSheet = ss.getSheetByName('Products');
  const byCode = new Map(read_(pSheet, P_FIELDS, zone).filter(p => p.barcode).map(p => [p.barcode, p]));
  products.filter(p => p && p.barcode && p.item).forEach(p => {
    const old = byCode.get(p.barcode);
    if (old && !p.photo) p.photo = old.photo;
    p.row = write_(pSheet, P_FIELDS, p, old && old.row);
    byCode.set(p.barcode, p);
  });

  return {
    items: [...byId.values()].filter(i => i.status === 'In stock').map(i => only_(i, FIELDS)),
    products: [...byCode.values()].map(p => only_(p, P_FIELDS)),
  };
}

function dailyReminder() {
  const ss = SpreadsheetApp.getActive();
  const zone = ss.getSpreadsheetTimeZone();
  const day = n => Utilities.formatDate(new Date(Date.now() + n * 864e5), zone, 'yyyy-MM-dd');
  const today = day(0), limit = day(REMIND_WITHIN_DAYS);
  const due = read_(ss.getSheetByName('Stock'), FIELDS, zone)
    .filter(r => r.item && (r.status === 'In stock' || !r.status) && r.expiry && r.expiry <= limit)
    .sort((a, b) => a.expiry < b.expiry ? -1 : 1);
  if (!due.length) return;

  const line = r => `- ${r.item} (${r.dateType === 'Use by' || r.dateType === 'Best before' ? r.dateType.toLowerCase() : 'date'} ${r.expiry}, ${r.location || 'no location'})`;
  const past = r => r.expiry < today, best = r => r.dateType === 'Best before';
  const sections = [
    ['Past use by or unknown date. Don’t eat past a use by date unless it was frozen in time', due.filter(r => past(r) && !best(r))],
    ['Coming up', due.filter(r => !past(r))],
    ['Past best before. Usually still safe, but may not be at its best', due.filter(r => past(r) && best(r))],
  ].filter(([, list]) => list.length).map(([title, list]) => `${title}:\n${list.map(line).join('\n')}`);
  MailApp.sendEmail({
    to: REMINDER_EMAILS || Session.getEffectiveUser().getEmail(),
    subject: `Stocktaker: ${due.length} ${due.length === 1 ? 'item' : 'items'} to check or use up`,
    body: `${sections.join('\n\n')}\n\n${ss.getUrl()}`,
  });
}

// ---- photos: kept in a private Drive folder, and only sent to phones with the passcode ----

function photoFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('FOLDER');
  if (id) {
    try {
      const folder = DriveApp.getFolderById(id);
      if (!folder.isTrashed()) return folder;
    } catch (err) { /* deleted: make a new one */ }
  }
  const folder = DriveApp.createFolder(PHOTO_FOLDER);
  props.setProperty('FOLDER', folder.getId());
  return folder;
}

function photoLink_(file) {
  return 'https://drive.google.com/file/d/' + file.getId() + '/view';
}

/** A photo added in the app: { itemId, id, data (base64 JPEG) }. */
function savePhoto_(photo) {
  const ss = SpreadsheetApp.getActive();
  const zone = ss.getSpreadsheetTimeZone();
  const stock = ss.getSheetByName('Stock');
  const item = read_(stock, FIELDS, zone).find(r => r.id && r.id === photo.itemId);
  if (!item) return { photo: '' };

  const folder = photoFolder_();
  const name = `${item.item.slice(0, 60)} ${String(photo.id).slice(0, 40)}.jpg`;
  const sent = folder.getFilesByName(name); // already there if an earlier reply got lost
  const file = sent.hasNext() ? sent.next()
    : folder.createFile(Utilities.newBlob(Utilities.base64Decode(photo.data), 'image/jpeg', name));
  const link = photoLink_(file);
  stock.getRange(item.row, FIELDS.indexOf('photo') + 1).setValue(link);

  if (item.barcode) {
    const products = ss.getSheetByName('Products');
    const p = read_(products, P_FIELDS, zone).find(x => x.barcode === item.barcode);
    if (p && !p.photo) products.getRange(p.row, P_FIELDS.indexOf('photo') + 1).setValue(link);
  }
  return { photo: link };
}

/** Pictures an AI or a person inserted into a Photo cell: move to Drive, leave a link. */
function adoptPictures_(stock, rows) {
  rows.filter(r => r.picture && r.item).slice(0, 5).forEach(r => {
    try {
      const blob = UrlFetchApp.fetch(r.picture.getContentUrl()).getBlob();
      if (!/^image\//.test(blob.getContentType())) return;
      const link = photoLink_(photoFolder_().createFile(blob.setName(r.item.slice(0, 60))));
      stock.getRange(r.row, FIELDS.indexOf('photo') + 1).setValue(link);
      r.photo = link;
      r.picture = null;
    } catch (err) {
      console.warn('Picture left in row ' + r.row + ': ' + err); // try again next sync
    }
  });
}

function readPhotos_(ids, fullId) {
  const folderId = photoFolder_().getId();
  const open = id => {
    try {
      const file = DriveApp.getFileById(String(id));
      const parents = file.getParents();
      while (parents.hasNext()) if (parents.next().getId() === folderId) return file;
    } catch (err) { /* missing */ }
    return null; // never hand out files from elsewhere in Drive
  };
  const data = blob => `data:${blob.getContentType()};base64,${Utilities.base64Encode(blob.getBytes())}`;
  const small = file => file.getThumbnail() || file.getBlob();
  if (fullId) {
    const file = open(fullId);
    return { full: file ? data(file.getSize() > 6e6 ? small(file) : file.getBlob()) : '' };
  }
  const thumbs = {};
  ids.slice(0, 20).forEach(id => { const file = open(id); thumbs[id] = file ? data(small(file)) : ''; });
  return { thumbs };
}

// ---- helpers ----

function tab_(ss, name, headers) {
  const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sheet.setFrozenRows(1);
  return sheet;
}

function read_(sheet, fields, zone) {
  const n = sheet.getLastRow() - 1;
  if (n < 1) return [];
  return sheet.getRange(2, 1, n, fields.length).getValues().map((values, i) => {
    const r = { row: i + 2 };
    fields.forEach((f, c) => {
      const v = values[c];
      if (f === 'photo' && v && v.valueType === SpreadsheetApp.ValueType.IMAGE) {
        r.photo = '';
        r.picture = v;
        return;
      }
      r[f] = v instanceof Date ? Utilities.formatDate(v, zone, 'yyyy-MM-dd') : f === 'qty' ? Number(v) || 1 : String(v);
    });
    return r;
  });
}

function write_(sheet, fields, obj, row) {
  const at = row || sheet.getLastRow() + 1;
  if (at > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 50);
  const formats = fields.map(f => f === 'qty' ? '0' : f === 'expiry' ? 'yyyy-mm-dd' : '@');
  const values = fields.map(f => {
    if (f === 'qty') return Math.max(1, Math.round(Number(obj.qty)) || 1);
    const v = String(obj[f] == null ? '' : obj[f]).slice(0, 500);
    return /^[=+\-@]/.test(v) ? "'" + v : v; // text, never a formula
  });
  // A picture still sitting in the Photo cell must not be overwritten.
  const gap = obj.picture ? fields.indexOf('photo') : fields.length;
  [[0, gap], [gap + 1, fields.length]].filter(([a, b]) => b > a).forEach(([a, b]) => {
    sheet.getRange(at, a + 1, 1, b - a).setNumberFormats([formats.slice(a, b)]).setValues([values.slice(a, b)]);
  });
  return at;
}

function only_(obj, fields) {
  return Object.fromEntries(fields.map(f => [f, obj[f] == null ? '' : obj[f]]));
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
