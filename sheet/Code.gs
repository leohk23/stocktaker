/**
 * Stocktaker: turns this Google Sheet into the app's database.
 * Setup steps are in README.md.
 */

// Who gets the daily reminder. Separate with commas. Blank = only you.
const REMINDER_EMAILS = '';
const REMINDER_HOUR = 8;
const REMIND_WITHIN_DAYS = 3;

const FIELDS = ['item', 'original', 'size', 'qty', 'expiry', 'dateType', 'dateText', 'check',
  'location', 'status', 'barcode', 'photo', 'id', 'updated'];
const HEADERS = ['Item', 'Original name', 'Size', 'Qty', 'Expiry date', 'Date type', 'Date text', 'Check',
  'Location', 'Status', 'Barcode', 'Photo', 'ID', 'Updated'];
const P_FIELDS = ['barcode', 'item', 'original', 'size', 'photo', 'location'];
const P_HEADERS = ['Barcode', 'Item', 'Original name', 'Size', 'Photo', 'Location'];
const STATUSES = ['In stock', 'Used', 'Binned'];
const PHOTO_FOLDER = 'Stocktaker photos';

const PHOTO_HELP_ = ['L: Photo', 'Optional. If you can upload my photo of the item, select the cell in column L and use Insert > Image > Insert image in cell. Never insert it over the cells, and never type a link. If you cannot upload it, leave the cell blank and tell me.', ''];

const AI_INSTRUCTIONS = [
  ['Your job', 'Add groceries from my photos to the "Stock" tab. Add one row per product and expiry date.', ''],
  ['Where to type', 'Use the first empty row below the existing rows, in columns A to J.', ''],
  ['Do not touch', 'Never change, sort or delete existing rows. Leave columns K, M and N blank. Do not edit the other tabs, the headers or the script.', ''],
  ['A: Item', 'Item name in English.', 'Fresh milk'],
  ['B: Original name', 'Name as printed on the label, if it is not in English.', '牛乳'],
  ['C: Size', 'Size or weight.', '1 L'],
  ['D: Qty', 'Whole number.', '2'],
  ['E: Expiry date', 'Always YYYY-MM-DD. If only month and year are shown, use the last day of the month. Never guess: leave it blank if you cannot read it.', '2027-01-09'],
  ['F: Date type', 'Use by, Best before or Unknown. 消費期限 / 此日期前食用 = Use by. 賞味期限 / 此日期前最佳 = Best before.', 'Best before'],
  ['G: Date text', 'The date exactly as printed.', '賞味期限 27.01.09'],
  ['H: Check', 'CHECK if anything is unclear, otherwise blank.', ''],
  ['I: Location', 'Fridge, Freezer or Cupboard. Suggest the best one.', 'Fridge'],
  ['J: Status', 'Always In stock.', 'In stock'],
  PHOTO_HELP_,
  ['Reading dates', 'Japanese labels are year-month-day. UK labels are day-month-year. If the order is unclear, put CHECK in column H.', '27.03.12 on a Japanese label is 2027-03-12'],
  ['Ignore', 'Production dates (製造日, 生產日期) and batch codes.', 'L6123 14:32'],
  ['When finished', 'Read the new rows back from the Sheet, then list each item and expiry date you added, and anything marked CHECK. If an edit failed, say so.', ''],
];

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

  if (!ss.getSheetByName('Instructions')) {
    const guide = tab_(ss, 'Instructions', ['For AI assistants', 'What to do', 'Example']);
    guide.getRange(2, 1, AI_INSTRUCTIONS.length, 3)
      .setNumberFormat('@').setValues(AI_INSTRUCTIONS).setWrap(true).setVerticalAlignment('top');
    guide.setColumnWidth(1, 160).setColumnWidth(2, 520).setColumnWidth(3, 260);
  }

  addPhotoHelp_(ss.getSheetByName('Instructions'));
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

  const line = r => `- ${r.item} (${r.expiry < today ? 'expired ' : ''}${r.expiry}, ${r.location || 'no location'})`;
  MailApp.sendEmail({
    to: REMINDER_EMAILS || Session.getEffectiveUser().getEmail(),
    subject: `Eat first: ${due.length} ${due.length === 1 ? 'item' : 'items'} to use up`,
    body: `${due.map(line).join('\n')}\n\n${ss.getUrl()}`,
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

/** Adds the photo advice to an Instructions tab made by an earlier version. */
function addPhotoHelp_(sheet) {
  const cells = sheet.getRange(1, 1, sheet.getLastRow(), 2).getValues();
  cells.forEach((row, i) => {
    if (String(row[1]).includes('Leave columns K to N blank.')) {
      sheet.getRange(i + 1, 2).setValue(row[1].replace('Leave columns K to N blank.', 'Leave columns K, M and N blank.'));
    }
  });
  if (!cells.some(row => row[0] === PHOTO_HELP_[0])) {
    sheet.getRange(sheet.getLastRow() + 1, 1, 1, 3).setValues([PHOTO_HELP_]);
  }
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
