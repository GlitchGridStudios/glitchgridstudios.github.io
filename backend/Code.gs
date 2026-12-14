/**
 * GlitchGrid Online — backend (Google Apps Script)
 *
 * The web app and Android app talk to this script. It runs as YOU (the owner),
 * reads/writes the same Google Sheets + Drive folders as the desktop app, and
 * follows the same rules as the desktop app's repository.py (V1.40.0).
 *
 * Every request carries a Google sign-in token. The script checks the token,
 * then checks the person against the "App Users" tab (the owner always has full
 * access) before doing anything.
 *
 * Setup: see SETUP.md.
 */

const API_VERSION = '1.1.0';

// ---------------------------------------------------------------------------
// Settings — same values as the desktop app's config.json.
// ---------------------------------------------------------------------------
const CONFIG = {
  channelName: 'Joashh',
  idPrefix: 'J',
  masterSpreadsheetId: '14Byja4LPPisOJw7LsunmkQUPm8Z3takaeiW3rIsgj_8',
  masterSheetName: 'Content Tracker',
  planningSheetName: 'Planning Projects',
  editorSpreadsheetId: '1FfKiVizlM0aEcC94-dex3LcWcEVbTIwbyfZ3oHBs44s',
  editorSheetName: 'auto',
  projectsParentFolderId: '19xTvaN8OSgJzkeIC5_GLS6B7Gt72ov9K',
  channelsRootFolderId: '0AMWyq1vx03tLUk9PVA',
  projectSubfolders: ['01 - Footage', '02 - Assets', '03 - QC', '04 - Completed'],
  readyToEditStage: 'Ready to Edit',
  pendingReviewStatus: 'Pending Review',
  paymentSpreadsheetId: '14Byja4LPPisOJw7LsunmkQUPm8Z3takaeiW3rIsgj_8',
  paymentTemplateSheetName: 'Month Projects',
  rateVideoPlusShort: 31,
  rateExtraShort: 8,
  rateShortOnly: 8,
  scheduleSpreadsheetId: '14Byja4LPPisOJw7LsunmkQUPm8Z3takaeiW3rIsgj_8',
  scheduleSheetName: 'Upload Schedule (September)',
  archiveSpreadsheetId: '14Byja4LPPisOJw7LsunmkQUPm8Z3takaeiW3rIsgj_8',
  archiveSheetName: 'Project Archive',
  ideasSpreadsheetId: '14Byja4LPPisOJw7LsunmkQUPm8Z3takaeiW3rIsgj_8',
  ideasSheetName: 'Video Ideas',
  metaSheetName: 'GlitchGrid Meta',   // shared with the desktop app (V1.41.0+)
  usersSheetName: 'App Users',
  timeZone: 'Europe/London',
  reviewCheckMinutes: 10,
};

const STAGES = ['Planning', 'Ready to Record', 'Awaiting Footage', 'Ready to Edit', 'Editing',
  'QC', 'Revisions', 'Ready to Upload', 'Scheduled', 'Completed'];

const PERMISSIONS = [
  ['projects_view', 'See projects'],
  ['projects_edit', 'Create & edit projects'],
  ['projects_delete', 'Delete projects'],
  ['reviews', 'Approve / request adjustments'],
  ['ideas_view', 'See video ideas'],
  ['ideas_edit', 'Edit video ideas'],
  ['scheduler_view', 'See scheduler'],
  ['scheduler_edit', 'Edit scheduler'],
  ['payments_view', 'See payments'],
  ['payments_edit', 'Mark payments ready'],
  ['archive_view', 'See archive'],
  ['archive_edit', 'Restore / delete archived'],
  ['finoggin_view', 'See Finoggin tracker'],
  ['finoggin_edit', 'Edit Finoggin tracker'],
  ['users_manage', 'Manage users'],
];

const IDEA_HEADERS = ['Working Title', 'Channel', 'Content Type', 'Video Description', 'Goal', 'Shorts',
  'NOTES', 'Created Date', 'Hook / Opening', 'Setup / Start', 'Middle', 'Ending / Payoff',
  'Escalation / Stakes', 'Mechanic / Rules', 'Recording Notes'];
const PLANNING_HEADERS = ['Working Title', 'Video Description', 'Goal', 'Stage', 'Record Date',
  'Completion Date', 'Shorts', 'NOTES', 'Channel', 'Content Type', 'Created Date'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

// ===========================================================================
// HTTP entry points
// ===========================================================================
function doGet() {
  return json_({ ok: true, app: 'GlitchGrid API', version: API_VERSION });
}

function doPost(e) {
  let req = {};
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const user = authenticate_(req.idToken);
    const action = ACTIONS[req.action] || (typeof FIN_ACTIONS !== 'undefined' ? FIN_ACTIONS[req.action] : null);
    if (!action) throw userError_('Unknown action: ' + req.action);
    (action.perms || []).forEach(function (p) {
      if (!user.perms[p]) throw userError_("You don't have permission to do that.", 'forbidden');
    });
    const run = function () { return action.fn(req.args || {}, user); };
    const result = action.write ? withLock_(run) : run();
    return json_({ ok: true, result: result === undefined ? null : result });
  } catch (err) {
    if (!err.isUser) console.error((req && req.action) + ': ' + (err && err.stack || err));
    return json_({ ok: false, error: String(err && err.message || err), code: err.code || 'error' });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function userError_(message, code) {
  const e = new Error(message);
  e.isUser = true;
  e.code = code || 'error';
  return e;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw userError_('GlitchGrid is busy saving another change. Try again in a moment.');
  try { return fn(); } finally { lock.releaseLock(); }
}

// ===========================================================================
// Sign-in + permissions
// ===========================================================================
function props_() { return PropertiesService.getScriptProperties(); }

function authenticate_(idToken) {
  if (!idToken) throw userError_('Please sign in.', 'auth');
  const clientId = props_().getProperty('GOOGLE_CLIENT_ID');
  if (!clientId) throw new Error('GOOGLE_CLIENT_ID is not set in Script Properties.');
  const cache = CacheService.getScriptCache();
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, idToken);
  const key = 'tok_' + Utilities.base64EncodeWebSafe(digest).slice(0, 40);
  let email = cache.get(key);
  if (!email) {
    const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken),
      { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw userError_('Your sign-in has expired. Please sign in again.', 'auth');
    const info = JSON.parse(res.getContentText());
    const issuerOk = info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com';
    const verified = info.email_verified === true || info.email_verified === 'true';
    if (info.aud !== clientId || !issuerOk || !verified || !info.email) {
      throw userError_('That sign-in could not be verified.', 'auth');
    }
    email = String(info.email).toLowerCase();
    const secondsLeft = Math.floor(Number(info.exp) - Date.now() / 1000);
    if (secondsLeft > 30) cache.put(key, email, Math.min(secondsLeft, 21600));
  }
  const user = userFor_(email);
  if (!user) throw userError_(email + " doesn't have access to GlitchGrid. Ask the owner to add you.", 'no_access');
  return user;
}

function ownerEmail_() {
  return String(props_().getProperty('OWNER_EMAIL') || '').trim().toLowerCase();
}

function allPerms_(value) {
  const out = {};
  PERMISSIONS.forEach(function (p) { out[p[0]] = value; });
  return out;
}

function userFor_(email) {
  email = String(email || '').toLowerCase();
  if (email && email === ownerEmail_()) {
    return { email: email, name: 'Owner', owner: true, perms: allPerms_(true) };
  }
  const found = readUsers_().filter(function (u) { return u.email === email && u.active; })[0];
  return found ? { email: found.email, name: found.name, owner: false, perms: found.perms } : null;
}

function usersSheet_() {
  const headers = ['Email', 'Name', 'Active'].concat(PERMISSIONS.map(function (p) { return p[1]; }));
  const sh = ensureSheet_(CONFIG.masterSpreadsheetId, CONFIG.usersSheetName, headers);
  return sh;
}

function readUsers_() {
  const sh = usersSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const width = 3 + PERMISSIONS.length;
  return sh.getRange(2, 1, last - 1, width).getValues().map(function (r, i) {
    const perms = {};
    PERMISSIONS.forEach(function (p, j) { perms[p[0]] = r[3 + j] === true || String(r[3 + j]).toUpperCase() === 'TRUE'; });
    return {
      row: i + 2, email: String(r[0] || '').trim().toLowerCase(), name: String(r[1] || '').trim(),
      active: r[2] === true || String(r[2]).toUpperCase() === 'TRUE', perms: perms,
    };
  }).filter(function (u) { return u.email; });
}

// ===========================================================================
// Small sheet helpers
// ===========================================================================
const SS_CACHE_ = {};
function ss_(id) {
  if (!SS_CACHE_[id]) SS_CACHE_[id] = SpreadsheetApp.openById(id);
  return SS_CACHE_[id];
}

function sheetTitles_(id) {
  return ss_(id).getSheets().map(function (s) { return s.getName(); });
}

function sheet_(id, name) {
  const sh = ss_(id).getSheetByName(name);
  if (!sh) throw userError_('The sheet tab "' + name + '" could not be found.');
  return sh;
}

function ensureSheet_(id, name, headers) {
  let sh = ss_(id).getSheetByName(name);
  if (!sh) sh = ss_(id).insertSheet(name);
  if (headers && headers.length) {
    const first = sh.getRange(1, 1, 1, Math.max(headers.length, 1)).getDisplayValues()[0];
    if (!first.some(function (v) { return String(v).trim(); })) {
      sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    }
  }
  return sh;
}

/** All display values of columns 1..cols, as a list of rows (index 0 = sheet row 1). */
function readRows_(id, name, cols) {
  const sh = sheet_(id, name);
  const last = sh.getLastRow();
  if (last < 1) return [];
  return sh.getRange(1, 1, last, cols).getDisplayValues();
}

function cell_(row, i) {
  return row && row.length > i && row[i] !== null && row[i] !== undefined ? String(row[i]).trim() : '';
}

function rowEmpty_(row) {
  return !row || !row.some(function (v) { return String(v).trim(); });
}

/**
 * Write values starting at column A of `row`. null/undefined cells are left untouched
 * (same as the desktop app sending None). Text starting with "=" becomes a formula.
 */
function writeRow_(id, name, row, values) {
  const sh = sheet_(id, name);
  let start = -1;
  for (let i = 0; i <= values.length; i++) {
    const skip = i === values.length || values[i] === null || values[i] === undefined;
    if (!skip && start < 0) start = i;
    if (skip && start >= 0) {
      sh.getRange(row, start + 1, 1, i - start).setValues([values.slice(start, i)]);
      start = -1;
    }
  }
}

function setCell_(id, name, a1, value) {
  sheet_(id, name).getRange(a1).setValue(value);
}

function deleteRows_(id, name, rows) {
  const sh = sheet_(id, name);
  const unique = rows.filter(function (r, i) { return r && rows.indexOf(r) === i; })
    .sort(function (a, b) { return b - a; });
  unique.forEach(function (r) { sh.deleteRow(r); });
}

/** Same safety rule as the desktop: confirm a remembered row still holds `key`, else re-find it. */
function resolveRow_(id, name, row, key, label, keyCol, firstDataRow) {
  keyCol = keyCol || 1;
  firstDataRow = firstDataRow || 2;
  key = String(key || '').trim();
  if (!key) throw userError_(label + ' has no title/ID to look it up by. Refresh and try again.');
  const sh = sheet_(id, name);
  const last = sh.getLastRow();
  const col = last ? sh.getRange(1, keyCol, last, 1).getDisplayValues() : [];
  const at = function (r) { return r >= 1 && r <= col.length ? String(col[r - 1][0]).trim() : ''; };
  if (row && Number(row) >= firstDataRow && at(Number(row)) === key) return Number(row);
  const matches = [];
  for (let r = firstDataRow; r <= col.length; r++) if (at(r) === key) matches.push(r);
  if (matches.length === 1) return matches[0];
  if (!matches.length) throw userError_(label + ' couldn\'t be found in "' + name + '". It may have been renamed, moved or deleted. Refresh and try again.');
  throw userError_(label + ' appears more than once in "' + name + '", so GlitchGrid can\'t tell which row to change. Remove the duplicate in the sheet, then refresh.');
}

// ===========================================================================
// Dates
// ===========================================================================
function todayText_() { return Utilities.formatDate(new Date(), CONFIG.timeZone, 'dd/MM/yyyy'); }
function todayIso_() { return Utilities.formatDate(new Date(), CONFIG.timeZone, 'yyyy-MM-dd'); }
function pad_(n) { return ('0' + n).slice(-2); }

function makeDate_(y, m, d) {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, m - 1, d);
  return dt.getMonth() === m - 1 ? dt : null;
}

const MONTH_NAMES_ = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };

/** UK day/month first, like the desktop app. US-style only when it can only be read that way. */
function parseDate_(value) {
  if (value instanceof Date) return isNaN(value) ? null : value;
  const text = String(value || '').trim();
  if (!text) return null;
  let m = text.match(/^(\d+(?:\.\d+)?)$/);
  if (m && Number(m[1]) > 1000) { // Sheets serial number
    const base = new Date(1899, 11, 30);
    base.setDate(base.getDate() + Math.floor(Number(m[1])));
    return base;
  }
  m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return makeDate_(+m[1], +m[2], +m[3]);
  m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (m) return makeDate_(+m[3], +m[2], +m[1]) || makeDate_(+m[3], +m[1], +m[2]);
  m = text.match(/^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/);
  if (m && MONTH_NAMES_[m[2].toLowerCase()]) return makeDate_(+m[3], MONTH_NAMES_[m[2].toLowerCase()], +m[1]);
  m = text.match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
  if (m && MONTH_NAMES_[m[1].toLowerCase()]) return makeDate_(+m[3], MONTH_NAMES_[m[1].toLowerCase()], +m[2]);
  return null;
}

function isoDate_(d) { return d ? d.getFullYear() + '-' + pad_(d.getMonth() + 1) + '-' + pad_(d.getDate()) : ''; }
function dayKey_(d) { return d ? d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate() : 0; }
function todayKey_() { return Number(Utilities.formatDate(new Date(), CONFIG.timeZone, 'yyyyMMdd')); }
function paymentSheetNameForDate_(value) { const d = parseDate_(value); return d ? MONTHS[d.getMonth()] : ''; }
function intOr0_(v) { const n = parseInt(String(v || '0').trim() || '0', 10); return isNaN(n) ? 0 : Math.max(0, n); }
function parentId_(uid) { return String(uid || '').replace(/-S\d+$/i, ''); }

// ===========================================================================
// Shared project metadata (channel, content type, development notes, editor notes)
// ===========================================================================
function metaSheet_() {
  const existing = ss_(CONFIG.masterSpreadsheetId).getSheetByName(CONFIG.metaSheetName);
  if (existing) return existing;
  const sh = ensureSheet_(CONFIG.masterSpreadsheetId, CONFIG.metaSheetName, ['Kind', 'Key', 'Data (managed by GlitchGrid)']);
  try { sh.hideSheet(); } catch (e) { /* ignore */ }
  return sh;
}

function loadMeta_() {
  const sh = metaSheet_();
  const last = sh.getLastRow();
  const data = { projects: {}, channels: {}, rows: {} };
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, 3).getValues().forEach(function (r, i) {
      const kind = String(r[0] || '').trim(), key = String(r[1] || '').trim();
      if (!kind || !key) return;
      let obj = {};
      try { obj = JSON.parse(String(r[2] || '{}')) || {}; } catch (e) { obj = {}; }
      if (kind === 'project') data.projects[key] = obj;
      if (kind === 'channel') data.channels[key] = obj;
      data.rows[kind + '|' + key] = i + 2;
    });
  }
  const def = data.channels[CONFIG.channelName] || {};
  def.prefix = CONFIG.idPrefix; def.folder_id = CONFIG.projectsParentFolderId; def.is_default = true;
  data.channels[CONFIG.channelName] = def;
  Object.keys(data.projects).forEach(function (id) {
    const ch = String(data.projects[id].channel || '').trim();
    if (ch && !Object.keys(data.channels).some(function (n) { return n.toLowerCase() === ch.toLowerCase(); })) {
      data.channels[ch] = { prefix: '', folder_id: '', is_default: false };
    }
  });
  return data;
}

function channelInfo_(name, meta) {
  name = String(name || CONFIG.channelName).trim().toLowerCase();
  const key = Object.keys(meta.channels).filter(function (n) { return n.toLowerCase() === name; })[0];
  return key ? Object.assign({ name: key }, meta.channels[key]) : null;
}

function knownChannels_(meta) {
  const others = Object.keys(meta.channels).filter(function (n) { return n.toLowerCase() !== CONFIG.channelName.toLowerCase(); })
    .sort(function (a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : 1; });
  return [CONFIG.channelName].concat(others).map(function (n) {
    const info = channelInfo_(n, meta);
    return { name: n, prefix: String(info.prefix || '').toUpperCase(), isDefault: !!info.is_default };
  });
}

function writeMetaRow_(kind, key, obj, meta) {
  const sh = metaSheet_();
  const json = JSON.stringify(obj);
  const row = (meta && meta.rows[kind + '|' + key]) || findMetaRow_(sh, kind, key);
  if (row) sh.getRange(row, 1, 1, 3).setValues([[kind, key, json]]);
  else sh.appendRow([kind, key, json]);
}

function findMetaRow_(sh, kind, key) {
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const vals = sh.getRange(2, 1, last - 1, 2).getValues();
  for (let i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim() === kind && String(vals[i][1]).trim() === key) return i + 2;
  }
  return 0;
}

function saveProjectMeta_(p) {
  writeMetaRow_('project', p.id, {
    channel: (p.channel || CONFIG.channelName).trim(), content_type: (p.contentType || 'Video').trim(),
    hook: p.hook || '', setup: p.setup || '', middle: p.middle || '', ending: p.ending || '',
    escalation: p.escalation || '', mechanic_rules: p.mechanicRules || '',
    recording_notes: p.recordingNotes || '', editor_notes: p.editorNotes || '',
  });
}

function deleteProjectMeta_(id) {
  const sh = metaSheet_();
  const row = findMetaRow_(sh, 'project', id);
  if (row) sh.deleteRow(row);
}

function saveChannelMeta_(name, info) {
  writeMetaRow_('channel', name, { prefix: info.prefix || '', folder_id: info.folder_id || '', is_default: !!info.is_default });
}

// ===========================================================================
// Drive folders
// ===========================================================================
function folderUrl_(id) { return 'https://drive.google.com/drive/folders/' + id; }

function childFolders_(parentId, trashed) {
  const out = [];
  const it = trashed
    ? DriveApp.searchFolders('"' + parentId + '" in parents and trashed = true')
    : DriveApp.getFolderById(parentId).getFolders();
  while (it.hasNext()) {
    const f = it.next();
    if (!!f.isTrashed() !== !!trashed) continue;
    out.push({ id: f.getId(), name: f.getName() });
  }
  return out;
}

function childByPrefix_(parentId, prefix, trashed) {
  const wanted = prefix.trim().toLowerCase();
  const matches = childFolders_(parentId, trashed).filter(function (f) { return f.name.trim().toLowerCase().indexOf(wanted) === 0; });
  matches.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
  return matches[0] || null;
}

function childByName_(parentId, name) {
  const wanted = name.trim().toLowerCase();
  return childFolders_(parentId, false).filter(function (f) { return f.name.trim().toLowerCase() === wanted; })[0] || null;
}

function createFolder_(name, parentId) {
  return DriveApp.getFolderById(parentId).createFolder(name).getId();
}

function channelFolderId_(channel, meta, createIfMissing) {
  channel = String(channel || CONFIG.channelName).trim();
  const info = channelInfo_(channel, meta);
  if (!info) return null;
  if (info.is_default || channel.toLowerCase() === CONFIG.channelName.toLowerCase()) return CONFIG.projectsParentFolderId;
  if (String(info.folder_id || '').trim()) return info.folder_id;
  const found = childByName_(CONFIG.channelsRootFolderId, channel);
  if (found) { info.folder_id = found.id; saveChannelMeta_(info.name, info); return found.id; }
  if (!createIfMissing) return null;
  if (!String(info.prefix || '').trim()) throw userError_('Channel "' + channel + '" has no ID abbreviation yet. Set it up in the desktop app first.');
  info.folder_id = createFolder_(info.name, CONFIG.channelsRootFolderId);
  saveChannelMeta_(info.name, info);
  return info.folder_id;
}

function findProjectFolder_(projectId, channel, meta) {
  meta = meta || loadMeta_();
  if (!channel) channel = projectMeta_(projectId, meta).channel;
  const parent = channelFolderId_(channel, meta, false);
  if (!parent) return null;
  return childByPrefix_(parent, projectId + ' -') || childByPrefix_(parent, projectId);
}

function ensureProjectFolderStructure_(p, meta) {
  const parent = channelFolderId_(p.channel, meta, true);
  if (!parent) throw new Error('Could not find a Projects folder for channel "' + p.channel + '".');
  let folder = findProjectFolder_(p.id, p.channel, meta);
  if (!folder) {
    const name = p.id + ' - ' + (p.title || 'Untitled').trim();
    folder = { id: createFolder_(name, parent), name: name };
  }
  CONFIG.projectSubfolders.forEach(function (sub) {
    if (!childByName_(folder.id, sub)) createFolder_(sub, folder.id);
  });
  return folder;
}

// ===========================================================================
// Projects
// ===========================================================================
function projectMeta_(id, meta) {
  const m = meta.projects[id] || {};
  const channel = String(m.channel || CONFIG.channelName);
  const info = channelInfo_(channel, meta);
  return {
    channel: channel, contentType: String(m.content_type || 'Video'),
    prefix: String((info && info.prefix) || CONFIG.idPrefix),
    hook: String(m.hook || ''), setup: String(m.setup || ''), middle: String(m.middle || ''),
    ending: String(m.ending || ''), escalation: String(m.escalation || ''),
    mechanicRules: String(m.mechanic_rules || ''), recordingNotes: String(m.recording_notes || ''),
    editorNotes: String(m.editor_notes || ''),
  };
}

function loadMasterProjects_(meta) {
  meta = meta || loadMeta_();
  const rows = readRows_(CONFIG.masterSpreadsheetId, CONFIG.masterSheetName, 9);
  const out = [];
  rows.forEach(function (r, i) {
    if (i === 0) return;
    const id = cell_(r, 0);
    if (!id) return;
    const m = projectMeta_(id, meta);
    out.push({
      id: id, title: r[1], description: r[2], goal: r[3], stage: r[4], recordDate: r[5],
      completionDate: r[6], shorts: r[7], notes: r[8], row: i + 1, draft: false, draftRow: null,
      channel: m.channel, contentType: m.contentType, hook: m.hook, setup: m.setup, middle: m.middle,
      ending: m.ending, escalation: m.escalation, mechanicRules: m.mechanicRules,
      recordingNotes: m.recordingNotes, editorNotes: m.editorNotes, loadedTitle: String(r[1]).trim(),
    });
  });
  return out;
}

function planningSheet_() {
  return ensureSheet_(CONFIG.masterSpreadsheetId, CONFIG.planningSheetName, PLANNING_HEADERS);
}

function loadPlanningProjects_() {
  planningSheet_();
  const rows = readRows_(CONFIG.masterSpreadsheetId, CONFIG.planningSheetName, 19);
  const out = [];
  rows.forEach(function (p, i) {
    if (i === 0 || !cell_(p, 0)) return;
    const row = i + 1;
    out.push({
      id: 'DRAFT:' + row, title: p[0], description: p[1], goal: p[2], stage: p[3] || 'Planning',
      recordDate: p[4], completionDate: p[5], shorts: p[6], notes: p[7],
      channel: p[8] || CONFIG.channelName, contentType: p[9] || 'Video', draft: true, draftRow: row, row: null,
      hook: p[11], setup: p[12], middle: p[13], ending: p[14], escalation: p[15],
      mechanicRules: p[16], recordingNotes: p[17], editorNotes: p[18], loadedTitle: String(p[0]).trim(),
    });
  });
  return out;
}

function loadProjects_(meta) {
  return loadMasterProjects_(meta).concat(loadPlanningProjects_());
}

function masterIdColumn_() {
  const sh = sheet_(CONFIG.masterSpreadsheetId, CONFIG.masterSheetName);
  const last = sh.getLastRow();
  return last ? sh.getRange(1, 1, last, 1).getDisplayValues() : [];
}

function masterIds_(col) {
  col = col || masterIdColumn_();
  return col.slice(1).map(function (r) { return String(r[0]).trim(); }).filter(String);
}

function firstEmptyRow_(col, firstDataRow) {
  for (let r = firstDataRow; r <= col.length + 1; r++) {
    const v = r - 1 < col.length ? String(col[r - 1][0] || '').trim() : '';
    if (!v) return r;
  }
  return col.length + 1;
}

function nextProjectId_(channel, meta) {
  const info = channelInfo_(channel || CONFIG.channelName, meta);
  const prefix = String((info && info.prefix) || '').trim().toUpperCase();
  if (!prefix) return '';
  const re = new RegExp('^' + prefix.replace(/[^A-Z0-9]/g, '') + '-(\\d+)$', 'i');
  let max = 0;
  masterIds_().forEach(function (id) { const m = id.match(re); if (m) max = Math.max(max, Number(m[1])); });
  return prefix + '-' + ('00' + (max + 1)).slice(-Math.max(3, String(max + 1).length));
}

function masterRowValues_(p) {
  return [p.id, p.title, p.description, p.goal, p.stage, p.recordDate, p.completionDate, p.shorts, p.notes];
}

function createProject_(p, meta) {
  meta = meta || loadMeta_();
  if (!String(p.id || '').trim()) {
    if (p.stage === 'Planning') return createPlanningProject_(p);
    p.id = nextProjectId_(p.channel, meta);
  }
  if (String(p.id).indexOf('DRAFT:') === 0) {
    if (p.stage === 'Planning') return updatePlanningProject_(p);
    return promotePlanningProject_(p, meta);
  }
  const col = masterIdColumn_();
  if (masterIds_(col).some(function (id) { return id.toLowerCase() === p.id.toLowerCase(); })) {
    throw userError_(p.id + ' already exists in the Content Tracker.');
  }
  const row = firstEmptyRow_(col, 2);
  writeRow_(CONFIG.masterSpreadsheetId, CONFIG.masterSheetName, row, masterRowValues_(p));
  p.row = row;
  SpreadsheetApp.flush();
  if (masterIds_().indexOf(p.id) < 0) {
    throw new Error(p.id + " was written but couldn't be read back from the Content Tracker. No Drive folder was created.");
  }
  const parent = channelFolderId_(p.channel, meta, true);
  if (!parent) throw new Error('Could not find a Projects folder for channel "' + p.channel + '".');
  p.driveFolderId = createFolder_((p.id + ' - ' + p.title).trim(), parent);
  try {
    CONFIG.projectSubfolders.forEach(function (sub) { createFolder_(sub, p.driveFolderId); });
  } catch (e) {
    throw new Error(p.id + ' was added to the Content Tracker, but one or more Drive subfolders could not be created.');
  }
  saveProjectMeta_(p);
  afterProjectSaved_(p, meta);
  return p;
}

function afterProjectSaved_(p, meta) {
  if (String(p.completionDate || '').trim()) syncProjectToPaymentTracker_(p);
  if (p.stage === 'Ready to Upload' || p.stage === 'Scheduled') ensureScheduleEntries_(p);
  if (p.stage === CONFIG.readyToEditStage || p.stage === 'Editing') {
    ensureEditorRow_(p, meta);
    if (p.contentType === 'Video') ensureShortEditorRows_(p, meta);
  }
}

function planningRowValues_(p, createdDate) {
  return [p.title, p.description, p.goal, 'Planning', p.recordDate, p.completionDate, p.shorts, p.notes,
    p.channel, p.contentType, createdDate, p.hook, p.setup, p.middle, p.ending, p.escalation,
    p.mechanicRules, p.recordingNotes, p.editorNotes];
}

function createPlanningProject_(p) {
  const sh = planningSheet_();
  const row = Math.max(2, sh.getLastRow() + 1);
  writeRow_(CONFIG.masterSpreadsheetId, CONFIG.planningSheetName, row, planningRowValues_(p, todayText_()));
  p.id = 'DRAFT:' + row; p.stage = 'Planning'; p.draft = true; p.draftRow = row; p.row = null; p.loadedTitle = p.title;
  return p;
}

function draftRow_(p) {
  let row = p.draftRow;
  if (!row) { const n = parseInt(String(p.id).split(':')[1], 10); row = isNaN(n) ? null : n; }
  const key = p.loadedTitle || p.title;
  return resolveRow_(CONFIG.masterSpreadsheetId, CONFIG.planningSheetName, row, key, 'The planning project "' + key + '"');
}

function updatePlanningProject_(p) {
  const row = draftRow_(p);
  writeRow_(CONFIG.masterSpreadsheetId, CONFIG.planningSheetName, row, planningRowValues_(p, null));
  p.stage = 'Planning'; p.draft = true; p.draftRow = row; p.id = 'DRAFT:' + row; p.loadedTitle = p.title;
  return p;
}

function promotePlanningProject_(p, meta) {
  const row = draftRow_(p);
  const vals = sheet_(CONFIG.masterSpreadsheetId, CONFIG.planningSheetName).getRange(row, 1, 1, 19).getDisplayValues()[0];
  // Fields the person just edited win; empty ones fall back to what's in the sheet.
  const pick = function (cur, sheetVal) { return String(cur || '').trim() ? cur : sheetVal; };
  p.title = pick(p.title, vals[0]); p.description = pick(p.description, vals[1]); p.goal = pick(p.goal, vals[2]);
  p.recordDate = pick(p.recordDate, vals[4]); p.completionDate = pick(p.completionDate, vals[5]);
  p.shorts = pick(p.shorts, vals[6]); p.notes = pick(p.notes, vals[7]);
  p.channel = pick(p.channel, vals[8]) || CONFIG.channelName; p.contentType = pick(p.contentType, vals[9]) || 'Video';
  p.hook = pick(p.hook, vals[11]); p.setup = pick(p.setup, vals[12]); p.middle = pick(p.middle, vals[13]);
  p.ending = pick(p.ending, vals[14]); p.escalation = pick(p.escalation, vals[15]);
  p.mechanicRules = pick(p.mechanicRules, vals[16]); p.recordingNotes = pick(p.recordingNotes, vals[17]);
  p.editorNotes = pick(p.editorNotes, vals[18]);
  p.id = nextProjectId_(p.channel, meta);
  if (!p.id) throw userError_('Could not allocate a project ID for ' + p.channel + '. Check the channel has an abbreviation.');
  p.stage = 'Ready to Record'; p.draft = false; p.draftRow = null;
  saveProjectMeta_(p);
  const created = createProject_(p, meta);
  deleteRows_(CONFIG.masterSpreadsheetId, CONFIG.planningSheetName, [row]);
  return created;
}

function updateProject_(p, meta) {
  meta = meta || loadMeta_();
  if (p.draft || String(p.id).indexOf('DRAFT:') === 0) {
    if (p.stage === 'Ready to Record') return promotePlanningProject_(p, meta);
    if (p.stage !== 'Planning') throw userError_('Move an unassigned project to Ready to Record before moving it further.');
    return updatePlanningProject_(p);
  }
  p.row = resolveRow_(CONFIG.masterSpreadsheetId, CONFIG.masterSheetName, p.row, p.id, p.id);
  writeRow_(CONFIG.masterSpreadsheetId, CONFIG.masterSheetName, p.row, masterRowValues_(p));
  saveProjectMeta_(p);
  afterProjectSaved_(p, meta);
  if (p.editorNotesChanged) {
    const found = findEditorRow_(p.id);
    if (found.row) setCell_(CONFIG.editorSpreadsheetId, editorSheetName_(), 'F' + found.row, p.editorNotes || '');
    p.editorNotesChanged = false;
  }
  return p;
}

function deleteProject_(p) {
  if (p.draft || String(p.id).indexOf('DRAFT:') === 0) {
    deleteRows_(CONFIG.masterSpreadsheetId, CONFIG.planningSheetName, [draftRow_(p)]);
    return { projectId: 'Not Assigned', editorRowsRemoved: 0, folderTrashed: false };
  }
  const meta = loadMeta_();
  const live = loadMasterProjects_(meta).filter(function (x) { return x.id === p.id; })[0];
  if (!live) throw userError_('Could not find ' + p.id + ' in the Content Tracker.');
  const editorRemove = editorRowsForProject_(p.id);
  const folder = findProjectFolder_(p.id, live.channel, meta);
  deleteRows_(CONFIG.editorSpreadsheetId, editorSheetName_(), editorRemove);
  deleteRows_(CONFIG.masterSpreadsheetId, CONFIG.masterSheetName, [live.row]);
  if (folder) DriveApp.getFolderById(folder.id).setTrashed(true);
  deleteProjectMeta_(p.id);
  return { projectId: p.id, editorRowsRemoved: editorRemove.length, folderTrashed: !!folder };
}

// ===========================================================================
// Payments
// ===========================================================================
function ensurePaymentSheetForDate_(value) {
  const name = paymentSheetNameForDate_(value);
  if (!name) return '';
  const titles = sheetTitles_(CONFIG.paymentSpreadsheetId);
  if (titles.indexOf(name) >= 0) return name;
  if (titles.indexOf(CONFIG.paymentTemplateSheetName) < 0) {
    throw userError_('Payment template sheet "' + CONFIG.paymentTemplateSheetName + '" was not found.');
  }
  const copy = sheet_(CONFIG.paymentSpreadsheetId, CONFIG.paymentTemplateSheetName).copyTo(ss_(CONFIG.paymentSpreadsheetId));
  copy.setName(name);
  return name;
}

function ensureCurrentPaymentSheet_() { return ensurePaymentSheetForDate_(todayIso_()); }

function paymentAmount_(contentType, shorts) {
  if (contentType === 'Short') return { extra: 0, total: 1, due: CONFIG.rateShortOnly };
  const s = intOr0_(shorts);
  return { extra: Math.max(0, s - 1), total: 1 + s, due: CONFIG.rateVideoPlusShort + Math.max(0, s - 1) * CONFIG.rateExtraShort };
}

function syncProjectToPaymentTracker_(p) {
  if (!String(p.completionDate || '').trim()) return null;
  const name = ensurePaymentSheetForDate_(p.completionDate);
  if (!name) throw userError_('Completion Date "' + p.completionDate + '" isn\'t a date GlitchGrid can read. Use e.g. 30/09/2026.');
  const rows = readRows_(CONFIG.paymentSpreadsheetId, name, 8);
  let target = null;
  for (let i = 1; i < rows.length; i++) {
    if (cell_(rows[i], 0) === String(p.title).trim() || (p.id && cell_(rows[i], 6).indexOf(p.id) >= 0)) { target = i + 1; break; }
  }
  if (!target) target = firstEmptyRow_(rows.map(function (r) { return [r[0]]; }), 2);
  const amt = paymentAmount_(p.contentType, p.shorts);
  const folderFormula = p.driveFolderId ? '=HYPERLINK("' + folderUrl_(p.driveFolderId) + '","' + p.id + '")' : '';
  writeRow_(CONFIG.paymentSpreadsheetId, name, target, [p.title, amt.extra, amt.total, amt.due, 'Completed', folderFormula, '', '']);
  return { sheet: name, row: target, totalDue: amt.due };
}

function paymentProjectRows_(name) {
  const rows = readRows_(CONFIG.paymentSpreadsheetId, name, 8);
  const out = [];
  rows.forEach(function (r, i) {
    if (i === 0 || rowEmpty_(r) || cell_(r, 0).toUpperCase() === 'TOTAL') return;
    out.push({ row: i + 1, title: cell_(r, 0), extra: cell_(r, 1), content: cell_(r, 2), due: cell_(r, 3),
      progress: cell_(r, 4), folder: cell_(r, 5), notes: cell_(r, 6), ready: cell_(r, 7) });
  });
  return out;
}

function paymentHistoryRows_() {
  const rows = readRows_(CONFIG.paymentSpreadsheetId, 'Payment Tracker', 9);
  const out = [];
  rows.forEach(function (r, i) {
    if (i <= 1 || rowEmpty_(r)) return;
    const period = cell_(r, 0);
    if (!period || period.toUpperCase() === 'TOTAL' || period.toUpperCase() === 'NEW SYSTEM') return;
    out.push({ row: i + 1, period: period, invoice: cell_(r, 1), projects: cell_(r, 2), total: cell_(r, 3) || cell_(r, 4),
      paid: cell_(r, 5), date: cell_(r, 6), reference: cell_(r, 7), notes: cell_(r, 8) });
  });
  return out.reverse();
}

function paymentsData_(canEnsure) {
  let current = MONTHS[Number(Utilities.formatDate(new Date(), CONFIG.timeZone, 'M')) - 1];
  if (canEnsure) current = ensureCurrentPaymentSheet_();
  const titles = sheetTitles_(CONFIG.paymentSpreadsheetId);
  const months = titles.filter(function (t) { return MONTHS.indexOf(String(t).trim().toUpperCase()) >= 0; })
    .sort(function (a, b) { return MONTHS.indexOf(a.trim().toUpperCase()) - MONTHS.indexOf(b.trim().toUpperCase()); });
  const sheets = months.map(function (m) {
    const rows = paymentProjectRows_(m);
    const total = rows.reduce(function (s, r) { const n = parseFloat(String(r.due).replace(/[£$,]/g, '')); return s + (isNaN(n) ? 0 : n); }, 0);
    return { sheet: m, current: m.trim().toUpperCase() === current, rows: rows, total: total };
  });
  return { current: current, sheets: sheets, history: paymentHistoryRows_(),
    rates: { videoPlusShort: CONFIG.rateVideoPlusShort, extraShort: CONFIG.rateExtraShort, shortOnly: CONFIG.rateShortOnly } };
}

// ===========================================================================
// Upload schedule
// ===========================================================================
function scheduleRows_() {
  const sh = sheet_(CONFIG.scheduleSpreadsheetId, CONFIG.scheduleSheetName);
  const last = sh.getLastRow();
  if (last < 1) return [];
  const range = sh.getRange(1, 1, last, 8);
  const raw = range.getValues();
  const disp = range.getDisplayValues();
  return disp.map(function (r, i) {
    const row = r.slice();
    const v = raw[i][5];
    if (v instanceof Date) row[5] = Utilities.formatDate(v, CONFIG.timeZone, 'yyyy-MM-dd');
    else if (typeof v === 'number') row[5] = isoDate_(parseDate_(String(v)));
    else { const d = parseDate_(r[5]); row[5] = d ? isoDate_(d) : r[5]; }
    return row;
  });
}

function scheduleItems_() {
  const byUid = {}, order = [];
  scheduleRows_().forEach(function (r, i) {
    if (i < 2) return;
    const uid = cell_(r, 1);
    if (!uid) return;
    const item = { row: i + 1, title: cell_(r, 0), uid: uid, type: cell_(r, 2), thumbnail: cell_(r, 3),
      status: cell_(r, 4), uploadDate: cell_(r, 5), folder: cell_(r, 6), notes: cell_(r, 7) };
    const prev = byUid[uid];
    if (prev) ['title', 'type', 'thumbnail', 'status', 'uploadDate', 'folder', 'notes'].forEach(function (k) {
      if (!item[k] && prev[k]) item[k] = prev[k];
    });
    else order.push(uid);
    byUid[uid] = item;
  });
  return order.map(function (u) { return byUid[u]; });
}

function removeDuplicateScheduleRows_() {
  const rows = scheduleRows_();
  const seen = {}, del = [];
  for (let n = rows.length; n > 2; n--) {
    const uid = cell_(rows[n - 1], 1);
    if (!uid) continue;
    if (seen[uid]) del.push(n); else seen[uid] = true;
  }
  if (del.length) deleteRows_(CONFIG.scheduleSpreadsheetId, CONFIG.scheduleSheetName, del);
  return del.length;
}

function firstEmptyScheduleRow_() {
  const rows = scheduleRows_();
  for (let r = 3; r <= rows.length + 1; r++) {
    if (r - 1 >= rows.length || !cell_(rows[r - 1], 1)) return r;
  }
  return Math.max(3, rows.length + 1);
}

function ensureScheduleEntries_(p) {
  if (p.stage !== 'Ready to Upload' && p.stage !== 'Scheduled') return;
  const existing = {};
  scheduleItems_().forEach(function (x) { existing[x.uid] = true; });
  const expected = [[p.id, p.title, p.contentType]];
  if (p.contentType === 'Video') {
    for (let i = 1; i <= intOr0_(p.shorts); i++) expected.push([p.id + '-S' + i, p.title + ' — Short ' + i, 'Short']);
  }
  const folderFormula = p.driveFolderId ? '=HYPERLINK("' + folderUrl_(p.driveFolderId) + '","' + p.id + '")' : '';
  expected.forEach(function (e) {
    if (existing[e[0]]) return;
    const row = firstEmptyScheduleRow_();
    writeRow_(CONFIG.scheduleSpreadsheetId, CONFIG.scheduleSheetName, row,
      [e[1], e[0], e[2], e[2] === 'Video' ? 'Not Started' : '', 'Awaiting Upload', '', folderFormula, '']);
    SpreadsheetApp.flush();
  });
}

function scheduleItemByUid_(uid, items) {
  const item = (items || scheduleItems_()).filter(function (x) { return x.uid === uid; })[0];
  if (!item) throw userError_('Schedule item ' + uid + ' was not found. Refresh and try again.');
  return item;
}

function updateScheduleItem_(uid, changes) {
  const item = scheduleItemByUid_(uid);
  const name = CONFIG.scheduleSheetName, id = CONFIG.scheduleSpreadsheetId;
  if (changes.thumbnail !== undefined) setCell_(id, name, 'D' + item.row, changes.thumbnail);
  if (changes.uploadDate !== undefined) {
    const d = changes.uploadDate ? parseDate_(changes.uploadDate) : null;
    if (changes.uploadDate && !d) throw userError_('That upload date couldn\'t be read.');
    const rng = sheet_(id, name).getRange('F' + item.row);
    if (d) { rng.setValue(d); if (!rng.getNumberFormat() || rng.getNumberFormat() === 'General') rng.setNumberFormat('dd/mm/yyyy'); }
    else rng.setValue('');
  }
  if (changes.notes !== undefined) setCell_(id, name, 'H' + item.row, changes.notes);
  return true;
}

function isUploadedStatus_(s) {
  return ['uploaded', 'live', 'uploaded & scheduled', 'scheduled'].indexOf(String(s || '').trim().toLowerCase()) >= 0;
}

function groupState_(projectId, items) {
  const group = items.filter(function (x) { return parentId_(x.uid) === projectId; });
  return { group: group, allUploaded: group.length > 0 && group.every(function (x) { return isUploadedStatus_(x.status); }) };
}

function setScheduleUploaded_(uid, uploaded) {
  const items = scheduleItems_();
  const item = scheduleItemByUid_(uid, items);
  const status = uploaded ? 'Uploaded' : 'Awaiting Upload';
  setCell_(CONFIG.scheduleSpreadsheetId, CONFIG.scheduleSheetName, 'E' + item.row, status);
  item.status = status;
  const parent = parentId_(uid);
  const state = groupState_(parent, items);
  const p = loadMasterProjects_().filter(function (x) { return x.id === parent; })[0];
  let stage = null;
  if (p) {
    let target = null;
    if (state.allUploaded && p.stage === 'Ready to Upload') target = 'Scheduled';
    else if (!state.allUploaded && p.stage === 'Scheduled') target = 'Ready to Upload';
    if (target) { setCell_(CONFIG.masterSpreadsheetId, CONFIG.masterSheetName, 'E' + p.row, target); p.stage = target; }
    stage = p.stage;
  }
  return { uid: uid, status: status, parentId: parent, stage: stage, allUploaded: state.allUploaded };
}

function reconcileScheduledStages_(items, projects) {
  const changed = [];
  projects.forEach(function (p) {
    if (p.draft || p.stage === 'Completed') return;
    const st = groupState_(p.id, items);
    if (!st.group.length) return;
    let target = null;
    if (st.allUploaded && p.stage === 'Ready to Upload') target = 'Scheduled';
    else if (!st.allUploaded && p.stage === 'Scheduled') target = 'Ready to Upload';
    if (target && p.row) {
      setCell_(CONFIG.masterSpreadsheetId, CONFIG.masterSheetName, 'E' + p.row, target);
      p.stage = target; changed.push([p.id, target]);
    }
  });
  return changed;
}

function finalizePublicProjects_(items, projects, meta) {
  reconcileScheduledStages_(items, projects);
  const groups = {};
  items.forEach(function (x) { (groups[parentId_(x.uid)] = groups[parentId_(x.uid)] || []).push(x); });
  const live = {};
  projects.forEach(function (p) { live[p.id] = p; });
  const archived = [], today = todayKey_();
  Object.keys(groups).forEach(function (parent) {
    const p = live[parent], group = groups[parent];
    if (!p || p.draft) return;
    if (!group.every(function (x) { return isUploadedStatus_(x.status); })) return;
    const dates = group.map(function (x) { return parseDate_(x.uploadDate); });
    if (!dates.length || dates.some(function (d) { return !d; })) return;
    if (dates.some(function (d) { return dayKey_(d) > today; })) {
      if (p.stage !== 'Scheduled') { p.stage = 'Scheduled'; updateProject_(p, meta); }
      return;
    }
    p.stage = 'Completed';
    updateProject_(p, meta);
    try { archiveProject_(p, meta); archived.push(parent); } catch (e) { console.warn('Archive ' + parent + ': ' + e.message); }
  });
  return archived;
}

function cleanupScheduleThrough_(year, month) {
  const items = scheduleItems_();
  const groups = {};
  items.forEach(function (x) { (groups[parentId_(x.uid)] = groups[parentId_(x.uid)] || []).push(x); });
  const cutoff = year * 100 + month, removed = [];
  Object.keys(groups).forEach(function (parent) {
    const dated = groups[parent].map(function (x) { return parseDate_(x.uploadDate); });
    const valid = dated.filter(Boolean);
    if (!valid.length) return;
    const ym = function (d) { return d.getFullYear() * 100 + d.getMonth() + 1; };
    if (!valid.some(function (d) { return ym(d) <= cutoff; })) return;
    if (valid.some(function (d) { return ym(d) > cutoff; })) return;
    if (dated.some(function (d) { return !d; })) return;
    removed.push(parent);
  });
  const liveIds = masterIds_();
  const safe = removed.filter(function (p) { return liveIds.indexOf(p) < 0; });
  const rows = scheduleItems_().filter(function (x) { return safe.indexOf(parentId_(x.uid)) >= 0; }).map(function (x) { return x.row; });
  deleteRows_(CONFIG.scheduleSpreadsheetId, CONFIG.scheduleSheetName, rows);
  return { projects: safe, rowsRemoved: rows.length };
}

function automaticScheduleCleanup_() {
  const now = new Date();
  let y = Number(Utilities.formatDate(now, CONFIG.timeZone, 'yyyy')), m = Number(Utilities.formatDate(now, CONFIG.timeZone, 'M')) - 1;
  if (m === 0) { m = 12; y -= 1; }
  return cleanupScheduleThrough_(y, m);
}

// ===========================================================================
// Editing Progress (editor sheet)
// ===========================================================================
let EDITOR_SHEET_NAME_ = null;
function editorSheetName_() {
  if (EDITOR_SHEET_NAME_) return EDITOR_SHEET_NAME_;
  const configured = String(CONFIG.editorSheetName || '').trim();
  if (configured && configured.toLowerCase() !== 'auto') return (EDITOR_SHEET_NAME_ = configured);
  const titles = sheetTitles_(CONFIG.editorSpreadsheetId);
  if (!titles.length) throw userError_('Editing Progress has no sheet tabs.');
  const month = Utilities.formatDate(new Date(), CONFIG.timeZone, 'MMM').toLowerCase();
  const exact = titles.filter(function (t) { const l = t.toLowerCase(); return l.indexOf('progress') >= 0 && l.indexOf('(' + month + ')') >= 0; });
  const progress = titles.filter(function (t) { return t.toLowerCase().indexOf('progress') >= 0; });
  EDITOR_SHEET_NAME_ = exact[0] || progress[0] || titles[0];
  return EDITOR_SHEET_NAME_;
}

function editorRows_() { return readRows_(CONFIG.editorSpreadsheetId, editorSheetName_(), 9); }

function matchesItem_(cellText, itemId) {
  const v = String(cellText || '').trim();
  return v === itemId || v.indexOf(itemId + ' ') === 0;
}

function findEditorRow_(itemId, rows) {
  rows = rows || editorRows_();
  for (let i = 2; i < rows.length; i++) if (matchesItem_(rows[i][0], itemId)) return { row: i + 1, values: rows[i] };
  return { row: null, values: null };
}

function editorRowsForProject_(projectId) {
  const out = [];
  editorRows_().forEach(function (r, i) {
    if (i < 2) return;
    const first = cell_(r, 0);
    if (first === projectId || first.indexOf(projectId + ' ') === 0 || first.indexOf(projectId + '-S') === 0) out.push(i + 1);
  });
  return out;
}

function firstEmptyEditorRow_() {
  const rows = editorRows_();
  let r = 3;
  while (r - 1 < rows.length && cell_(rows[r - 1], 0)) r++;
  return r;
}

function projectFolderFormula_(p, meta) {
  let folder = findProjectFolder_(p.id, p.channel, meta);
  if (!folder) folder = ensureProjectFolderStructure_(p, meta);
  return folder ? '=HYPERLINK("' + folderUrl_(folder.id) + '","Project Folder")' : '';
}

function ensureEditorRow_(p, meta) {
  if (editorRows_().some(function (r) { return matchesItem_(r[0], p.id); })) return;
  const formula = projectFolderFormula_(p, meta);
  writeRow_(CONFIG.editorSpreadsheetId, editorSheetName_(), firstEmptyEditorRow_(),
    [(p.id + ' ' + p.title).trim(), p.contentType || 'Video', 'Not Started', '', '', p.editorNotes || '', formula, '', '']);
  SpreadsheetApp.flush();
}

function ensureShortEditorRows_(p, meta) {
  const count = intOr0_(p.shorts);
  for (let i = 1; i <= count; i++) {
    const sid = p.id + '-S' + i;
    if (findEditorRow_(sid).row) continue;
    const formula = projectFolderFormula_(p, meta);
    writeRow_(CONFIG.editorSpreadsheetId, editorSheetName_(), firstEmptyEditorRow_(),
      [(sid + ' ' + (p.title || '').trim()).trim(), 'Short', 'Not Started', '', '', '', formula, '', '']);
    SpreadsheetApp.flush();
  }
}

function editorItemsFor_(projectId, rows) {
  const out = [];
  rows.forEach(function (r, i) {
    if (i < 2) return;
    const v = cell_(r, 0);
    if (!v) return;
    if (!(v === projectId || v.indexOf(projectId + ' ') === 0 || v.indexOf(projectId + '-S') === 0)) return;
    out.push({ id: v.split(' ')[0], video: v, type: cell_(r, 1), status: cell_(r, 2), adjustments: cell_(r, 3),
      dateCompleted: cell_(r, 4), notes: cell_(r, 5), folder: cell_(r, 6), editorNotes: cell_(r, 7), row: i + 1 });
  });
  return out;
}

function pendingReviews_(rows) {
  const pending = CONFIG.pendingReviewStatus.trim().toLowerCase();
  const out = [];
  rows.forEach(function (r, i) {
    if (i < 2 || cell_(r, 2).toLowerCase() !== pending) return;
    const video = cell_(r, 0);
    const m = video.match(/^([A-Za-z]+-\d+(?:-S\d+)?)/);
    const id = m ? m[1] : video;
    out.push({ id: id, parentId: parentId_(id), video: video, type: cell_(r, 1), row: i + 1 });
  });
  return out;
}

function syncProjectReviewStage_(p, rows, meta) {
  if (p.stage === 'Scheduled' || p.stage === 'Completed' || p.draft) return p.stage;
  const items = editorItemsFor_(p.id, rows || editorRows_());
  if (!items.length) return p.stage;
  const statuses = {};
  items.forEach(function (x) { statuses[x.id] = x.status.toLowerCase(); });
  const vals = Object.keys(statuses).map(function (k) { return statuses[k]; });
  const pending = CONFIG.pendingReviewStatus.trim().toLowerCase();
  let target = p.stage;
  const allComplete = vals.length > 0 && vals.every(function (s) { return s === 'complete'; });
  if (vals.indexOf(pending) >= 0) target = 'QC';
  else if ((statuses[p.id] || '') === 'adjustments') target = 'Revisions';
  else if (vals.indexOf('in progress') >= 0) target = 'Editing';
  else if (allComplete) {
    target = 'Ready to Upload';
    if (!String(p.completionDate || '').trim()) p.completionDate = todayText_();
  } else if (p.stage === 'QC' || p.stage === 'Ready to Upload') target = 'QC';
  const completionAdded = target === 'Ready to Upload' && allComplete && String(p.completionDate || '').trim();
  if (target !== p.stage) { p.stage = target; updateProject_(p, meta); }
  else if (completionAdded) updateProject_(p, meta);
  return target;
}

function approveReviewItem_(p, itemId, meta) {
  const found = findEditorRow_(itemId);
  if (!found.row) throw userError_('No Editing Progress row found for ' + itemId + '.');
  sheet_(CONFIG.editorSpreadsheetId, editorSheetName_()).getRange('C' + found.row + ':F' + found.row)
    .setValues([['Complete', 'Not Required', todayText_(), '']]);
  SpreadsheetApp.flush();
  syncProjectReviewStage_(p, null, meta);
}

function requestAdjustmentsItem_(p, itemId, text, meta) {
  text = String(text || '').trim();
  if (!text) throw userError_('Adjustment notes cannot be empty.');
  const found = findEditorRow_(itemId);
  if (!found.row) throw userError_('No Editing Progress row found for ' + itemId + '.');
  sheet_(CONFIG.editorSpreadsheetId, editorSheetName_()).getRange('C' + found.row + ':F' + found.row)
    .setValues([['Adjustments', 'Required', '', text]]);
  if (itemId === p.id) { p.stage = 'Revisions'; updateProject_(p, meta); }
  else if (p.stage !== 'QC') { p.stage = 'QC'; updateProject_(p, meta); }
}

// ===========================================================================
// Archive
// ===========================================================================
function archiveRows_() {
  const rows = readRows_(CONFIG.archiveSpreadsheetId, CONFIG.archiveSheetName, 18);
  const out = [];
  rows.forEach(function (r, i) {
    if (i === 0 || !cell_(r, 0)) return;
    out.push({ row: i + 1, id: cell_(r, 0), channel: cell_(r, 1), title: cell_(r, 2), type: cell_(r, 3),
      recordDate: cell_(r, 5), completionDate: cell_(r, 6), shorts: cell_(r, 7), mainUpload: cell_(r, 8),
      finalUpload: cell_(r, 9), archiveDate: cell_(r, 10), paymentMonth: cell_(r, 11), amount: cell_(r, 12),
      youtube: cell_(r, 13), trashed: cell_(r, 14), description: cell_(r, 15), notes: cell_(r, 16) });
  });
  return out.reverse();
}

function archiveProject_(p, meta) {
  meta = meta || loadMeta_();
  const live = loadMasterProjects_(meta).filter(function (x) { return x.id === p.id; })[0];
  if (!live) throw userError_('Could not find ' + p.id + ' in the Content Tracker.');
  const schedule = scheduleItems_().filter(function (x) { return x.uid === p.id || x.uid.indexOf(p.id + '-S') === 0; });
  if (schedule.length) {
    const dates = schedule.map(function (x) { return parseDate_(x.uploadDate); });
    if (dates.some(function (d) { return !d; })) throw userError_(p.id + ' has an upload with no valid date, so it can\'t be archived yet.');
    if (dates.some(function (d) { return dayKey_(d) > todayKey_(); })) throw userError_(p.id + ' still has future scheduled uploads.');
    if (!schedule.every(function (x) { return x.status.toLowerCase() === 'uploaded'; })) throw userError_('Not all of ' + p.id + ' is marked Uploaded.');
  }
  const main = schedule.filter(function (x) { return x.uid === p.id; })[0];
  let finalUpload = '', best = 0;
  schedule.forEach(function (x) { const d = parseDate_(x.uploadDate); if (d && dayKey_(d) >= best) { best = dayKey_(d); finalUpload = x.uploadDate; } });
  const amt = paymentAmount_(live.contentType, live.shorts).due;
  const folder = findProjectFolder_(p.id, live.channel, meta);
  const archiveSh = sheet_(CONFIG.archiveSpreadsheetId, CONFIG.archiveSheetName);
  const row = Math.max(2, archiveSh.getLastRow() + 1);
  writeRow_(CONFIG.archiveSpreadsheetId, CONFIG.archiveSheetName, row,
    [live.id, live.channel, live.title, live.contentType, live.goal, live.recordDate, live.completionDate, live.shorts,
      main ? main.uploadDate : '', finalUpload, todayText_(), paymentSheetNameForDate_(live.completionDate), amt, '',
      folder ? 'Yes' : 'No', live.description, live.notes, '']);
  SpreadsheetApp.flush();
  const check = archiveSh.getRange(row, 1).getDisplayValue();
  if (String(check).trim() !== live.id) throw new Error('Archive check failed; the active project was left untouched.');
  deleteRows_(CONFIG.editorSpreadsheetId, editorSheetName_(), editorRowsForProject_(live.id));
  deleteRows_(CONFIG.masterSpreadsheetId, CONFIG.masterSheetName, [live.row]);
  if (folder) DriveApp.getFolderById(folder.id).setTrashed(true);
  deleteProjectMeta_(live.id);
  return { projectId: live.id, archiveRow: row, folderTrashed: !!folder };
}

function restoreArchivedProject_(projectId) {
  const rec = archiveRows_().filter(function (x) { return x.id === projectId; })[0];
  if (!rec) throw userError_('Archived project ' + projectId + ' was not found.');
  if (masterIds_().indexOf(projectId) >= 0) throw userError_(projectId + ' is already active.');
  const schedule = scheduleItems_().filter(function (x) { return x.uid === projectId || x.uid.indexOf(projectId + '-S') === 0; });
  const allUploaded = schedule.length > 0 && schedule.every(function (x) { return x.status.toLowerCase() === 'uploaded'; });
  const p = { id: rec.id, title: rec.title, description: rec.description, goal: '', stage: allUploaded ? 'Scheduled' : 'Ready to Upload',
    recordDate: rec.recordDate, completionDate: rec.completionDate, shorts: rec.shorts, notes: rec.notes,
    channel: rec.channel || CONFIG.channelName, contentType: rec.type || 'Video' };
  p.row = firstEmptyRow_(masterIdColumn_(), 2);
  writeRow_(CONFIG.masterSpreadsheetId, CONFIG.masterSheetName, p.row, masterRowValues_(p));
  const meta = loadMeta_();
  const parent = channelFolderId_(p.channel, meta, false);
  if (parent) {
    const folder = childByPrefix_(parent, projectId + ' -', true) || childByPrefix_(parent, projectId, true);
    if (folder) { DriveApp.getFolderById(folder.id).setTrashed(false); p.driveFolderId = folder.id; }
  }
  saveProjectMeta_(p);
  deleteRows_(CONFIG.archiveSpreadsheetId, CONFIG.archiveSheetName, [rec.row]);
  return { projectId: projectId, stage: p.stage };
}

function deleteArchiveRecord_(projectId) {
  const rec = archiveRows_().filter(function (x) { return x.id === projectId; })[0];
  if (!rec) throw userError_('Archived project ' + projectId + ' was not found.');
  deleteRows_(CONFIG.archiveSpreadsheetId, CONFIG.archiveSheetName, [rec.row]);
  return projectId;
}

// ===========================================================================
// Video ideas
// ===========================================================================
function ideasSheet_() { return ensureSheet_(CONFIG.ideasSpreadsheetId, CONFIG.ideasSheetName, IDEA_HEADERS); }

function loadIdeas_() {
  ideasSheet_();
  const rows = readRows_(CONFIG.ideasSpreadsheetId, CONFIG.ideasSheetName, 15);
  const out = [];
  rows.forEach(function (p, i) {
    if (i === 0 || !cell_(p, 0)) return;
    out.push({ row: i + 1, title: p[0], channel: p[1] || CONFIG.channelName, contentType: p[2] || 'Video', description: p[3],
      goal: p[4], shorts: p[5], notes: p[6], createdDate: p[7], hook: p[8], setup: p[9], middle: p[10], ending: p[11],
      escalation: p[12], mechanicRules: p[13], recordingNotes: p[14], loadedTitle: String(p[0]).trim() });
  });
  return out;
}

function ideaValues_(x) {
  return [x.title, x.channel, x.contentType, x.description, x.goal, x.shorts, x.notes, x.createdDate,
    x.hook, x.setup, x.middle, x.ending, x.escalation, x.mechanicRules, x.recordingNotes];
}

function saveIdea_(x) {
  x = cleanIdea_(x);
  if (!x.title) throw userError_('Give the idea a working title.');
  if (x.row) {
    const row = resolveRow_(CONFIG.ideasSpreadsheetId, CONFIG.ideasSheetName, x.row, x.loadedTitle || x.title,
      'The idea "' + (x.loadedTitle || x.title) + '"');
    writeRow_(CONFIG.ideasSpreadsheetId, CONFIG.ideasSheetName, row, ideaValues_(x));
    return Object.assign(x, { row: row, loadedTitle: x.title });
  }
  if (!x.createdDate) x.createdDate = todayText_();
  const row = Math.max(2, ideasSheet_().getLastRow() + 1);
  writeRow_(CONFIG.ideasSpreadsheetId, CONFIG.ideasSheetName, row, ideaValues_(x));
  return Object.assign(x, { row: row, loadedTitle: x.title });
}

function deleteIdea_(x) {
  const row = resolveRow_(CONFIG.ideasSpreadsheetId, CONFIG.ideasSheetName, x.row, x.loadedTitle || x.title,
    'The idea "' + (x.loadedTitle || x.title) + '"');
  deleteRows_(CONFIG.ideasSpreadsheetId, CONFIG.ideasSheetName, [row]);
  return true;
}

function cleanIdea_(x) {
  const s = function (v) { return String(v === null || v === undefined ? '' : v).trim(); };
  return { row: x.row ? Number(x.row) : null, loadedTitle: s(x.loadedTitle), title: s(x.title), channel: s(x.channel) || CONFIG.channelName,
    contentType: s(x.contentType) === 'Short' ? 'Short' : 'Video', description: s(x.description), goal: s(x.goal),
    shorts: s(x.contentType) === 'Short' ? '' : s(x.shorts), notes: s(x.notes), createdDate: s(x.createdDate),
    hook: s(x.hook), setup: s(x.setup), middle: s(x.middle), ending: s(x.ending), escalation: s(x.escalation),
    mechanicRules: s(x.mechanicRules), recordingNotes: s(x.recordingNotes) };
}

// ===========================================================================
// Dashboard (what a Refresh does in the desktop app)
// ===========================================================================
function runLifecycle_(meta) {
  ensureCurrentPaymentSheet_();
  let projects = loadProjects_(meta);
  const props = props_();
  const today = todayIso_();
  if (props.getProperty('LAST_SCHEDULE_DEDUPE') !== today) {
    removeDuplicateScheduleRows_();
    props.setProperty('LAST_SCHEDULE_DEDUPE', today);
  }
  let items = scheduleItems_();
  finalizePublicProjects_(items, projects, meta);
  if (props.getProperty('LAST_SCHEDULE_CLEANUP') !== today) {
    automaticScheduleCleanup_();
    props.setProperty('LAST_SCHEDULE_CLEANUP', today);
  }
  projects = projects.filter(function (p) { return p.stage !== 'Completed'; });
  const uids = {};
  scheduleItems_().forEach(function (x) { uids[x.uid] = true; });
  projects.forEach(function (p) {
    if (p.stage !== 'Ready to Upload' && p.stage !== 'Scheduled') return;
    const expected = [p.id];
    if (p.contentType === 'Video') for (let i = 1; i <= intOr0_(p.shorts); i++) expected.push(p.id + '-S' + i);
    if (expected.some(function (u) { return !uids[u]; })) {
      ensureScheduleEntries_(p);
      expected.forEach(function (u) { uids[u] = true; });
    }
  });
  const rows = editorRows_();
  projects.forEach(function (p) { syncProjectReviewStage_(p, rows, meta); });
  return projects;
}

function dashboard_(args, user) {
  const P = user.perms;
  const out = { syncedAt: Utilities.formatDate(new Date(), CONFIG.timeZone, 'HH:mm'), today: todayIso_(), errors: {} };
  const meta = loadMeta_();
  out.channels = knownChannels_(meta);
  if (P.projects_view || P.reviews) {
    let projects;
    if (P.projects_edit) projects = withLock_(function () { return runLifecycle_(meta); });
    else projects = loadProjects_(meta).filter(function (p) { return p.stage !== 'Completed'; });
    const rows = editorRows_();
    const reviews = pendingReviews_(rows);
    const reviewParents = {};
    reviews.forEach(function (r) { reviewParents[r.parentId] = true; });
    out.projects = projects.map(function (p) {
      return Object.assign({}, p, { needsReview: !!reviewParents[p.id], editing: p.draft ? [] : editorItemsFor_(p.id, rows) });
    });
    out.reviews = reviews;
  }
  const section = function (key, perm, fn) {
    if (!P[perm]) return;
    try { out[key] = fn(); } catch (e) { out.errors[key] = String(e.message || e); }
  };
  section('schedule', 'scheduler_view', scheduleItems_);
  section('ideas', 'ideas_view', loadIdeas_);
  section('payments', 'payments_view', function () { return paymentsData_(P.projects_edit || P.payments_edit); });
  section('archive', 'archive_view', archiveRows_);
  return out;
}

// ===========================================================================
// Input cleaning
// ===========================================================================
function cleanProject_(x) {
  const s = function (v) { return String(v === null || v === undefined ? '' : v).trim(); };
  const p = {
    id: s(x.id), title: s(x.title), description: s(x.description), goal: s(x.goal), stage: s(x.stage) || 'Planning',
    recordDate: s(x.recordDate), completionDate: s(x.completionDate), shorts: s(x.shorts), notes: s(x.notes),
    row: x.row ? Number(x.row) : null, draft: !!x.draft || s(x.id).indexOf('DRAFT:') === 0,
    draftRow: x.draftRow ? Number(x.draftRow) : null, channel: s(x.channel) || CONFIG.channelName,
    contentType: s(x.contentType) === 'Short' ? 'Short' : 'Video', hook: s(x.hook), setup: s(x.setup),
    middle: s(x.middle), ending: s(x.ending), escalation: s(x.escalation), mechanicRules: s(x.mechanicRules),
    recordingNotes: s(x.recordingNotes), editorNotes: s(x.editorNotes), editorNotesChanged: !!x.editorNotesChanged,
    loadedTitle: s(x.loadedTitle),
  };
  if (p.contentType === 'Short') p.shorts = '';
  if (STAGES.indexOf(p.stage) < 0) throw userError_('Unknown stage: ' + p.stage);
  if (!p.title) throw userError_('Please enter a working title.');
  [['Record Date', p.recordDate], ['Completion Date', p.completionDate]].forEach(function (f) {
    if (f[1] && !parseDate_(f[1])) throw userError_('"' + f[1] + '" isn\'t a date GlitchGrid can read (' + f[0] + '). Use day/month/year, e.g. 30/09/2026.');
  });
  return p;
}

function liveProject_(id, meta) {
  const p = loadProjects_(meta).filter(function (x) { return x.id === id; })[0];
  if (!p) throw userError_('Project ' + id + ' could not be found. Refresh and try again.');
  return p;
}

// ===========================================================================
// Actions (what the app can ask for) + the permission each one needs
// ===========================================================================
const ACTIONS = {
  me: { fn: function (a, user) {
    return { email: user.email, name: user.name, owner: user.owner, perms: user.perms, stages: STAGES,
      permissions: PERMISSIONS.map(function (p) { return { key: p[0], label: p[1] }; }),
      channels: knownChannels_(loadMeta_()), version: API_VERSION };
  } },

  dashboard: { fn: dashboard_ },

  'project.save': { perms: ['projects_edit'], write: true, fn: function (a) {
    const meta = loadMeta_();
    const p = cleanProject_(a.project || {});
    const info = channelInfo_(p.channel, meta);
    if (!info || !String(info.prefix || '').trim()) throw userError_('"' + p.channel + '" has no ID abbreviation set up yet. Add it in the desktop app first.');
    const isNew = !p.id;
    const saved = isNew ? createProject_(p, meta) : updateProject_(p, meta);
    return { id: saved.id, stage: saved.stage };
  } },

  'project.setStage': { perms: ['projects_edit'], write: true, fn: function (a) {
    const meta = loadMeta_();
    const p = liveProject_(a.id, meta);
    const stage = String(a.stage || '');
    if (STAGES.indexOf(stage) < 0) throw userError_('Unknown stage.');
    if (p.draft && stage !== 'Ready to Record' && stage !== 'Planning') throw userError_('An unassigned project has to go to Ready to Record first.');
    p.stage = stage;
    const saved = updateProject_(p, meta);
    return { id: saved.id, stage: saved.stage };
  } },

  'project.delete': { perms: ['projects_delete'], write: true, fn: function (a) {
    return deleteProject_(liveProject_(a.id, loadMeta_()));
  } },

  'project.folder': { perms: ['projects_view'], fn: function (a) {
    const meta = loadMeta_();
    const folder = findProjectFolder_(a.id, null, meta);
    if (!folder) return { url: null, qcUrl: null };
    const qc = childByName_(folder.id, '03 - QC');
    return { url: folderUrl_(folder.id), qcUrl: qc ? folderUrl_(qc.id) : null };
  } },

  'review.approve': { perms: ['reviews'], write: true, fn: function (a) {
    const meta = loadMeta_();
    approveReviewItem_(liveProject_(a.projectId, meta), a.itemId, meta);
    return true;
  } },

  'review.adjust': { perms: ['reviews'], write: true, fn: function (a) {
    const meta = loadMeta_();
    requestAdjustmentsItem_(liveProject_(a.projectId, meta), a.itemId, a.text, meta);
    return true;
  } },

  'idea.save': { perms: ['ideas_edit'], write: true, fn: function (a) { return saveIdea_(a.idea || {}); } },
  'idea.delete': { perms: ['ideas_edit'], write: true, fn: function (a) { return deleteIdea_(a.idea || {}); } },
  'idea.develop': { perms: ['ideas_edit', 'projects_edit'], write: true, fn: function (a) {
    const meta = loadMeta_();
    const p = cleanProject_(a.project || {});
    p.id = '';
    const saved = createProject_(p, meta);
    deleteIdea_(a.idea || {});
    return { id: saved.id, stage: saved.stage };
  } },

  'schedule.uploaded': { perms: ['scheduler_edit'], write: true, fn: function (a) { return setScheduleUploaded_(a.uid, !!a.uploaded); } },
  'schedule.update': { perms: ['scheduler_edit'], write: true, fn: function (a) {
    const changes = {};
    ['uploadDate', 'thumbnail', 'notes'].forEach(function (k) { if (a[k] !== undefined) changes[k] = String(a[k]); });
    return updateScheduleItem_(a.uid, changes);
  } },

  'payments.ready': { perms: ['payments_edit'], write: true, fn: function (a) {
    let row = Number(a.row);
    if (a.title) row = resolveRow_(CONFIG.paymentSpreadsheetId, a.sheet, row, a.title, '"' + a.title + '"');
    setCell_(CONFIG.paymentSpreadsheetId, a.sheet, 'H' + row, a.ready ? 'Yes' : '');
    return true;
  } },

  'archive.restore': { perms: ['archive_edit'], write: true, fn: function (a) { return restoreArchivedProject_(a.id); } },
  'archive.delete': { perms: ['archive_edit'], write: true, fn: function (a) { return deleteArchiveRecord_(a.id); } },

  'users.list': { perms: ['users_manage'], fn: function () {
    return { owner: ownerEmail_(), users: readUsers_() };
  } },
  'users.save': { perms: ['users_manage'], write: true, fn: function (a, me) {
    const u = a.user || {};
    const email = String(u.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw userError_('Enter a valid email address.');
    if (email === ownerEmail_()) throw userError_('The owner always has full access.');
    if (!me.owner && u.perms && u.perms.users_manage === false && email === me.email) throw userError_("You can't remove your own user-management access.");
    const sh = usersSheet_();
    const existing = readUsers_().filter(function (x) { return x.email === email; })[0];
    const row = existing ? existing.row : Math.max(2, sh.getLastRow() + 1);
    const values = [email, String(u.name || '').trim(), u.active !== false]
      .concat(PERMISSIONS.map(function (p) { return !!(u.perms && u.perms[p[0]]); }));
    const rng = sh.getRange(row, 1, 1, values.length);
    rng.setValues([values]);
    sh.getRange(row, 3, 1, values.length - 2).insertCheckboxes();
    return true;
  } },
  'users.delete': { perms: ['users_manage'], write: true, fn: function (a, me) {
    const email = String(a.email || '').toLowerCase();
    if (email === me.email) throw userError_("You can't remove yourself.");
    const existing = readUsers_().filter(function (x) { return x.email === email; })[0];
    if (!existing) throw userError_('That user was not found.');
    usersSheet_().deleteRow(existing.row);
    return true;
  } },
};

// ===========================================================================
// Discord "ready to review" alerts (runs on Google's servers, PC can be off)
// ===========================================================================
/** Run once from the editor after adding DISCORD_WEBHOOK_URL (see SETUP.md). */
function setupAlerts() {
  if (!props_().getProperty('DISCORD_WEBHOOK_URL')) throw new Error('Add DISCORD_WEBHOOK_URL in Project Settings → Script Properties first.');
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'checkForReviews') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('checkForReviews').timeBased().everyMinutes(CONFIG.reviewCheckMinutes).create();
  postToDiscord_({ content: "✅ GlitchGrid alerts are connected. You'll get a message here when something is ready to review." });
  checkForReviews();
}

function checkForReviews() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const props = props_();
    const notified = JSON.parse(props.getProperty('NOTIFIED_REVIEWS') || '[]');
    const reviews = pendingReviews_(editorRows_());
    const fresh = reviews.filter(function (r) { return notified.indexOf(r.id) < 0; });
    if (fresh.length) {
      const titles = {};
      loadMasterProjects_().forEach(function (p) { titles[p.id] = p.title; });
      const url = String(props.getProperty('APP_URL') || '').replace(/\/$/, '');
      fresh.forEach(function (r) {
        const label = r.id === r.parentId ? 'Main video' : 'Short ' + r.id.replace(/^.*-S/i, '');
        postToDiscord_({ embeds: [{
          title: '🎬 ' + r.id + ' is ready for review',
          description: (titles[r.parentId] ? '**' + titles[r.parentId] + '**\n' : '') + label + (r.type ? ' · ' + r.type : ''),
          url: url ? url + '/?project=' + encodeURIComponent(r.parentId) : undefined,
          color: 0xF0B25E,
        }] });
      });
    }
    props.setProperty('NOTIFIED_REVIEWS', JSON.stringify(reviews.map(function (r) { return r.id; })));
  } finally {
    lock.releaseLock();
  }
}

function testDiscordAlert() {
  postToDiscord_({ embeds: [{ title: '🎬 Test: this is what a review alert looks like',
    description: 'Tap the title to open GlitchGrid.', url: props_().getProperty('APP_URL') || undefined, color: 0xF0B25E }] });
}

function postToDiscord_(payload) {
  const webhook = props_().getProperty('DISCORD_WEBHOOK_URL');
  if (!webhook) return;
  payload.username = 'GlitchGrid';
  UrlFetchApp.fetch(webhook, { method: 'post', contentType: 'application/json', payload: JSON.stringify(payload), muteHttpExceptions: true });
}

/** Run once from the editor: checks access to every sheet/folder and creates the helper tabs. */
function checkSetup() {
  const report = [];
  const ok = function (label, fn) {
    try { const r = fn(); report.push('✅ ' + label + (r ? ' — ' + r : '')); } catch (e) { report.push('❌ ' + label + ' — ' + e.message); }
  };
  ok('Owner email', function () { if (!ownerEmail_()) throw new Error('Set OWNER_EMAIL in Script Properties'); return ownerEmail_(); });
  ok('Google client ID', function () { if (!props_().getProperty('GOOGLE_CLIENT_ID')) throw new Error('Set GOOGLE_CLIENT_ID in Script Properties'); return 'set'; });
  ok('Content Tracker', function () { return loadMasterProjects_().length + ' projects'; });
  ok('Planning Projects', function () { return loadPlanningProjects_().length + ' planning'; });
  ok('Editing Progress', function () { return editorSheetName_(); });
  ok('Upload Schedule', function () { return scheduleItems_().length + ' items'; });
  ok('Video Ideas', function () { return loadIdeas_().length + ' ideas'; });
  ok('Archive', function () { return archiveRows_().length + ' archived'; });
  ok('Payments', function () { return paymentsData_(false).sheets.length + ' month tab(s)'; });
  ok('Shared project details tab', function () { return Object.keys(loadMeta_().projects).length + ' projects'; });
  ok('App Users tab', function () { return readUsers_().length + ' extra user(s)'; });
  ok('Drive projects folder', function () { return DriveApp.getFolderById(CONFIG.projectsParentFolderId).getName(); });
  ok('Finoggin tracker sheet', function () { return finLoad_().entries.length + ' logged upload(s)'; });
  ok('Finoggin YouTube channel', function () { return finChannel_(finSettings_()).title; });
  ok('Finoggin FNG folders', function () { return Object.keys(finScanCodes_(finSettings_())).length + ' code folder(s)'; });
  console.log(report.join('\n'));
  return report.join('\n');
}
