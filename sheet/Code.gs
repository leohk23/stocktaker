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

    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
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
    i.row = write_(stock, FIELDS, i, old && old.row);
    byId.set(i.id, i);
  });

  const pSheet = ss.getSheetByName('Products');
  const byCode = new Map(read_(pSheet, P_FIELDS, zone).filter(p => p.barcode).map(p => [p.barcode, p]));
  products.filter(p => p && p.barcode && p.item).forEach(p => {
    const old = byCode.get(p.barcode);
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
      r[f] = v instanceof Date ? Utilities.formatDate(v, zone, 'yyyy-MM-dd') : f === 'qty' ? Number(v) || 1 : String(v);
    });
    return r;
  });
}

function write_(sheet, fields, obj, row) {
  const at = row || sheet.getLastRow() + 1;
  if (at > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 50);
  const range = sheet.getRange(at, 1, 1, fields.length);
  range.setNumberFormats([fields.map(f => f === 'qty' ? '0' : f === 'expiry' ? 'yyyy-mm-dd' : '@')]);
  range.setValues([fields.map(f => {
    if (f === 'qty') return Math.max(1, Math.round(Number(obj.qty)) || 1);
    const v = String(obj[f] == null ? '' : obj[f]).slice(0, 500);
    return /^[=+\-@]/.test(v) ? "'" + v : v; // text, never a formula
  })]);
  return at;
}

function only_(obj, fields) {
  return Object.fromEntries(fields.map(f => [f, obj[f] == null ? '' : obj[f]]));
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
