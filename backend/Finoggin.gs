/**
 * GlitchGrid Online — Finoggin upload tracker (port of the desktop app's finoggin.py, V1.40.0).
 *
 * Keeps a running log of every Finoggin upload you're paid for, in its own Google Sheet
 * ("Finoggin Production Tracker": Log tab + Months tab), shared with the desktop app.
 *  - Uploads come from the Finoggin channel's public uploads and count in the month they
 *    went live (UK time). 3 minutes or under = Short.
 *  - Each upload is matched to an FNG-### code by comparing its length with the exports in
 *    your FNG-### Drive folders. No export with a known length yet = "Best guess".
 * Needs the YouTube Data API and Drive API advanced services (see appsscript.json).
 */

const FIN = {
  SHORT_MAX_SECONDS: 180,
  LENGTH_TOLERANCE_SECONDS: 1.5,
  GUESS_WINDOW_DAYS: 120,
  LOG_SHEET: 'Log',
  MONTHS_SHEET: 'Months',
  LOG_HEADERS: ['Key', 'Live Date', 'Month', 'Type', 'Title', 'Code', 'Code Status', 'Status',
    'Amount', 'Source', 'Length (s)', 'Link', 'Added On', 'Notes'],
  MONTHS_HEADERS: ['Month', 'Paid', 'Paid On', 'Videos', 'Shorts', 'Amount', 'Notes'],
  CONFIRMED: 'Confirmed', LENGTH_MATCH: 'Length match', BEST_GUESS: 'Best guess', NO_MATCH: 'No match',
  COUNTED: 'Counted', REMOVED: 'Removed',
  VIDEO_EXT: /\.(mp4|mov|m4v|mkv|avi|webm|mxf|wmv)$/i,
  // Same values as the desktop app's saved Finoggin settings.
  DEFAULTS: {
    spreadsheetId: '1rmai5p5zZdUPypeVEl-w74freo6ov4BSOdxnceraZjw',
    channel: 'https://www.youtube.com/@finoggin',
    driveFolderId: '1wpn9sCRXN4l_PtNgrlGUf8nTJi3Gdkqn',
    codePrefix: 'FNG',
    videoRate: 25,
    shortRate: 5,
    trackFrom: '2026-12-01',
  },
};

// ---------------------------------------------------------------- settings
function finSettings_() {
  let saved = {};
  try { saved = JSON.parse(props_().getProperty('FINOGGIN_SETTINGS') || '{}'); } catch (e) { saved = {}; }
  const s = Object.assign({}, FIN.DEFAULTS, saved);
  s.codePrefix = String(s.codePrefix || 'FNG').trim().toUpperCase() || 'FNG';
  s.videoRate = finNum_(s.videoRate, 25);
  s.shortRate = finNum_(s.shortRate, 5);
  s.driveFolderId = finDriveId_(s.driveFolderId);
  return s;
}

function finSaveSettings_(values) {
  const cur = finSettings_();
  const next = {
    spreadsheetId: cur.spreadsheetId,
    channel: String(values.channel === undefined ? cur.channel : values.channel).trim(),
    driveFolderId: finDriveId_(values.driveFolderId === undefined ? cur.driveFolderId : values.driveFolderId),
    codePrefix: String(values.codePrefix || cur.codePrefix).trim().toUpperCase(),
    videoRate: finNum_(values.videoRate === undefined ? cur.videoRate : values.videoRate, 25),
    shortRate: finNum_(values.shortRate === undefined ? cur.shortRate : values.shortRate, 5),
    trackFrom: String(values.trackFrom || cur.trackFrom).trim(),
  };
  if (!finParseDay_(next.trackFrom)) throw userError_('"Track from" must be a date.');
  if (values.driveFolderId && !next.driveFolderId) throw userError_("That doesn't look like a Drive folder link or ID.");
  props_().setProperty('FINOGGIN_SETTINGS', JSON.stringify(next));
  CacheService.getScriptCache().remove('fin_channel');
  CacheService.getScriptCache().remove('fin_codes');
  return next;
}

// ---------------------------------------------------------------- helpers
function finNum_(v, dflt) {
  const n = parseFloat(String(v === null || v === undefined ? '' : v).replace(/[£,]/g, '').trim());
  return isNaN(n) ? (dflt || 0) : n;
}

function finDriveId_(text) {
  text = String(text || '').trim();
  const m = text.match(/\/folders\/([\w-]{10,})/) || text.match(/[?&]id=([\w-]{10,})/);
  if (m) return m[1];
  return /^[\w-]{10,}$/.test(text) ? text : '';
}

function finIsoDuration_(value) {
  const m = String(value || '').trim().match(/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/);
  if (!m) return 0;
  const n = function (x) { return Number(x || 0); };
  return Math.round((n(m[1]) * 7 + n(m[2])) * 86400 + n(m[3]) * 3600 + n(m[4]) * 60 + n(m[5]));
}

function finParseDay_(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return makeDate_(+m[1], +m[2], +m[3]);
  m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (m) return makeDate_(+m[3], +m[2], +m[1]);
  return parseDate_(text);
}

function finMonthKey_(d) { return d ? d.getFullYear() + '-' + pad_(d.getMonth() + 1) : ''; }
function finTypeFor_(seconds) { return seconds > 0 && seconds <= FIN.SHORT_MAX_SECONDS ? 'Short' : 'Video'; }
function finRate_(s, type) { return type === 'Short' ? s.shortRate : s.videoRate; }

function finCodeRe_(prefix) {
  const p = String(prefix || 'FNG').replace(/[^A-Za-z0-9]/g, '') || 'FNG';
  return new RegExp('^\\s*(' + p + ')[\\s_-]*0*(\\d+)(?!\\d)', 'i');
}

function finNormaliseCode_(text, prefix) {
  const m = String(text || '').match(finCodeRe_(prefix));
  return m ? m[1].toUpperCase() + '-' + parseInt(m[2], 10) : null;
}

function finCodeNumber_(code) { const m = String(code || '').match(/(\d+)\s*$/); return m ? Number(m[1]) : 0; }

function finExportVersion_(name) {
  const stem = String(name || '').replace(/\.[A-Za-z0-9]{2,5}$/, '');
  const m = stem.match(/(?:^|[\s_\-.])v(?:er(?:sion)?)?[\s_\-]*(\d+)\b/i);
  return m ? Number(m[1]) : 0;
}

function finTime_(iso) { const t = Date.parse(iso || ''); return isNaN(t) ? null : t; }

// ---------------------------------------------------------------- sheet storage
function finSpreadsheetId_() {
  const s = finSettings_();
  if (s.spreadsheetId) return s.spreadsheetId;
  const ss = SpreadsheetApp.create('Finoggin Production Tracker');
  const log = ss.getSheets()[0];
  log.setName(FIN.LOG_SHEET);
  log.getRange(1, 1, 1, FIN.LOG_HEADERS.length).setValues([FIN.LOG_HEADERS]).setFontWeight('bold');
  log.setFrozenRows(1);
  const months = ss.insertSheet(FIN.MONTHS_SHEET);
  months.getRange(1, 1, 1, FIN.MONTHS_HEADERS.length).setValues([FIN.MONTHS_HEADERS]).setFontWeight('bold');
  months.setFrozenRows(1);
  const saved = JSON.parse(props_().getProperty('FINOGGIN_SETTINGS') || '{}');
  saved.spreadsheetId = ss.getId();
  props_().setProperty('FINOGGIN_SETTINGS', JSON.stringify(Object.assign({}, FIN.DEFAULTS, saved)));
  return ss.getId();
}

function finEntryFromRow_(r) {
  const c = function (i) { return r.length > i && r[i] !== null && r[i] !== undefined ? String(r[i]).trim() : ''; };
  const key = c(0);
  if (!key) return null;
  const day = finParseDay_(c(1));
  const status = c(7) || FIN.COUNTED;
  return {
    key: key, liveDate: day ? isoDate_(day) : c(1),
    type: c(3).toLowerCase().indexOf('short') === 0 ? 'Short' : 'Video',
    title: c(4), code: c(5), codeStatus: c(6),
    status: status.toLowerCase().indexOf('remov') === 0 ? FIN.REMOVED : FIN.COUNTED,
    amount: finNum_(c(8), 0), source: c(9).toLowerCase() === 'manual' ? 'Manual' : 'YouTube',
    seconds: Math.round(finNum_(c(10), 0)), link: c(11), addedOn: c(12), notes: c(13), publishedAt: '',
  };
}

function finEntryMonth_(e) { return finMonthKey_(finParseDay_(e.liveDate)); }
function finCounted_(e) { return e.status !== FIN.REMOVED; }
function finNeedsCheck_(e) {
  return finCounted_(e) && e.source === 'YouTube' && [FIN.BEST_GUESS, FIN.NO_MATCH, ''].indexOf(e.codeStatus) >= 0;
}

function finEntryToRow_(e) {
  return [e.key, e.liveDate, finEntryMonth_(e), e.type, e.title, e.code || '', e.codeStatus || '', e.status,
    e.amount, e.source, Math.round(e.seconds || 0) || '', e.link || '', e.addedOn || '', e.notes || ''];
}

function finMonthFromRow_(r) {
  const c = function (i) { return r.length > i ? String(r[i] === null ? '' : r[i]).trim() : ''; };
  const m = c(0).match(/^(\d{4})-(\d{1,2})$/);
  if (!m) return null;
  return { month: m[1] + '-' + pad_(Number(m[2])), paid: ['yes', 'true', 'paid', '✓', 'y'].indexOf(c(1).toLowerCase()) >= 0,
    paidOn: c(2), videos: Math.round(finNum_(c(3), 0)), shorts: Math.round(finNum_(c(4), 0)), amount: finNum_(c(5), 0), notes: c(6) };
}

function finMonthToRow_(m) {
  return [m.month, m.paid ? 'Yes' : '', m.paidOn || '', m.paid ? m.videos : '', m.paid ? m.shorts : '', m.paid ? m.amount : '', m.notes || ''];
}

function finLoad_() {
  const id = finSpreadsheetId_();
  const ss = SpreadsheetApp.openById(id);
  const log = ss.getSheetByName(FIN.LOG_SHEET) || ss.insertSheet(FIN.LOG_SHEET);
  const months = ss.getSheetByName(FIN.MONTHS_SHEET) || ss.insertSheet(FIN.MONTHS_SHEET);
  const read = function (sh, headers) {
    const last = sh.getLastRow();
    if (last < 1) { sh.getRange(1, 1, 1, headers.length).setValues([headers]); return []; }
    return last < 2 ? [] : sh.getRange(2, 1, last - 1, headers.length).getDisplayValues();
  };
  const entries = [], seen = {};
  read(log, FIN.LOG_HEADERS).forEach(function (r) {
    const e = finEntryFromRow_(r);
    if (e && !seen[e.key]) { seen[e.key] = true; entries.push(e); }
  });
  const monthMap = {};
  read(months, FIN.MONTHS_HEADERS).forEach(function (r) { const m = finMonthFromRow_(r); if (m) monthMap[m.month] = m; });
  return { id: id, log: log, monthsSheet: months, entries: entries, months: monthMap };
}

function finSave_(data) {
  const entries = data.entries.slice().sort(function (a, b) {
    return (a.liveDate + (a.publishedAt || '') + a.key) < (b.liveDate + (b.publishedAt || '') + b.key) ? -1 : 1;
  });
  const write = function (sh, headers, rows) {
    const last = sh.getLastRow();
    if (last > 1) sh.getRange(2, 1, last - 1, Math.max(sh.getLastColumn(), headers.length)).clearContent();
    const all = [headers].concat(rows);
    const rng = sh.getRange(1, 1, all.length, headers.length);
    rng.setNumberFormat('@'); // keep dates and codes exactly as written (same as the desktop's RAW writes)
    rng.setValues(all.map(function (r) { return r.map(function (v) { return v === null || v === undefined ? '' : String(v); }); }));
  };
  write(data.log, FIN.LOG_HEADERS, entries.map(finEntryToRow_));
  const months = Object.keys(data.months).sort().map(function (k) { return finMonthToRow_(data.months[k]); });
  write(data.monthsSheet, FIN.MONTHS_HEADERS, months);
}

function finTotals_(data, month) {
  const inMonth = data.entries.filter(function (e) { return finEntryMonth_(e) === month; });
  const counted = inMonth.filter(finCounted_);
  return {
    videos: counted.filter(function (e) { return e.type === 'Video'; }).length,
    shorts: counted.filter(function (e) { return e.type === 'Short'; }).length,
    amount: counted.reduce(function (s, e) { return s + (Number(e.amount) || 0); }, 0),
    needsCheck: counted.filter(finNeedsCheck_).length,
    removed: inMonth.length - counted.length,
  };
}

function finIsPaid_(data, month) { return !!(data.months[month] && data.months[month].paid); }

function finGuard_(data, month) {
  if (finIsPaid_(data, month)) throw userError_(month + ' is marked as paid, so it\'s locked. Unmark it as paid first if you need to change it.');
}

function finGet_(data, key) {
  const e = data.entries.filter(function (x) { return x.key === key; })[0];
  if (!e) throw userError_('That item is no longer in the tracker sheet. Press Sync to reload.');
  return e;
}

function finChange_(fn) {
  return withLock_(function () {
    const data = finLoad_();
    const result = fn(data);
    finSave_(data);
    return result;
  });
}

// ---------------------------------------------------------------- YouTube
function finChannel_(s) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('fin_channel');
  if (hit) { const c = JSON.parse(hit); if (c.raw === s.channel) return c; }
  const raw = String(s.channel || '').trim();
  if (!raw) throw userError_('Set the Finoggin channel first (Finoggin → Settings).');
  const text = raw.replace(/^https?:\/\/(www\.|m\.)?youtube\.com\//i, '').replace(/^\/+|\/+$/g, '');
  const opts = {};
  const m = text.match(/(?:^|channel\/)(UC[\w-]{22})/);
  if (m) opts.id = m[1];
  else { let h = text.split('/')[0].split('?')[0]; if (h.charAt(0) !== '@') h = '@' + h; opts.forHandle = h; }
  const res = YouTube.Channels.list('snippet,contentDetails', opts);
  const item = (res.items || [])[0];
  if (!item) throw userError_('Couldn\'t find the YouTube channel "' + raw + '". Use its @handle or full channel link.');
  const info = { raw: raw, id: item.id, title: item.snippet.title, uploads: item.contentDetails.relatedPlaylists.uploads };
  cache.put('fin_channel', JSON.stringify(info), 21600);
  return info;
}

function finFetchUploads_(s) {
  const since = finParseDay_(s.trackFrom) || new Date();
  const sinceMs = Date.UTC(since.getFullYear(), since.getMonth(), since.getDate()) - 86400000;
  const stopBefore = sinceMs - 60 * 86400000;
  const channel = finChannel_(s);
  const ids = [];
  let token;
  for (let page = 0; page < 40; page++) {
    const res = YouTube.PlaylistItems.list('contentDetails', { playlistId: channel.uploads, maxResults: 50, pageToken: token });
    const dates = [];
    (res.items || []).forEach(function (it) {
      const t = finTime_(it.contentDetails && it.contentDetails.videoPublishedAt);
      if (t === null) return;
      dates.push(t);
      if (t >= sinceMs) ids.push(it.contentDetails.videoId);
    });
    token = res.nextPageToken;
    if (!token || (dates.length && Math.max.apply(null, dates) < stopBefore)) break;
  }
  const sinceKey = isoDate_(since);
  const uploads = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50).filter(Boolean);
    if (!chunk.length) continue;
    const res = YouTube.Videos.list('snippet,contentDetails,status', { id: chunk.join(','), maxResults: 50 });
    (res.items || []).forEach(function (v) {
      const sn = v.snippet || {};
      if (sn.liveBroadcastContent === 'live' || sn.liveBroadcastContent === 'upcoming') return;
      if ((v.status && v.status.privacyStatus || 'public') !== 'public') return;
      const t = finTime_(sn.publishedAt);
      if (t === null) return;
      const day = Utilities.formatDate(new Date(t), CONFIG.timeZone, 'yyyy-MM-dd');
      if (day < sinceKey) return;
      uploads.push({ id: v.id, title: sn.title || '', publishedAt: new Date(t).toISOString(), liveDate: day,
        seconds: finIsoDuration_(v.contentDetails && v.contentDetails.duration), link: 'https://www.youtube.com/watch?v=' + v.id });
    });
  }
  uploads.sort(function (a, b) { return a.publishedAt < b.publishedAt ? -1 : 1; });
  return uploads;
}

// ---------------------------------------------------------------- Drive (FNG folders + export lengths)
function finDriveList_(q, fields) {
  const out = [];
  let token;
  do {
    const res = Drive.Files.list({ q: q, fields: 'nextPageToken,files(' + fields + ')', pageSize: 1000,
      includeItemsFromAllDrives: true, supportsAllDrives: true, corpora: 'allDrives', pageToken: token });
    (res.files || []).forEach(function (f) { out.push(f); });
    token = res.nextPageToken;
  } while (token);
  return out;
}

function finScanCodes_(s) {
  const parent = s.driveFolderId;
  if (!parent) return {};
  const prefix = s.codePrefix;
  const codes = {};
  let queue = [];
  finDriveList_("'" + parent + "' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false", 'id,name,createdTime')
    .forEach(function (f) {
      const code = finNormaliseCode_(f.name, prefix);
      if (!code || codes[code]) return;
      codes[code] = { code: code, folderId: f.id, folderCreated: f.createdTime || '', exports: [] };
      queue.push([f.id, code]);
    });
  for (let depth = 0; depth < 3 && queue.length; depth++) {
    const next = [];
    for (let i = 0; i < queue.length; i += 30) {
      const chunk = queue.slice(i, i + 30);
      const owner = {};
      chunk.forEach(function (x) { owner[x[0]] = x[1]; });
      const q = '(' + chunk.map(function (x) { return "'" + x[0] + "' in parents"; }).join(' or ') + ') and trashed=false';
      finDriveList_(q, 'id,name,mimeType,createdTime,webViewLink,parents,videoMediaMetadata(durationMillis)').forEach(function (f) {
        const code = (f.parents || []).map(function (p) { return owner[p]; }).filter(Boolean)[0];
        if (!code) return;
        if (f.mimeType === 'application/vnd.google-apps.folder') { next.push([f.id, code]); return; }
        const isVideo = String(f.mimeType || '').indexOf('video/') === 0 || FIN.VIDEO_EXT.test(f.name || '');
        if (!isVideo || finNormaliseCode_(f.name, prefix) !== code) return;
        const ms = f.videoMediaMetadata && f.videoMediaMetadata.durationMillis;
        codes[code].exports.push({ name: f.name, version: finExportVersion_(f.name), seconds: ms ? Number(ms) / 1000 : null,
          created: f.createdTime || '', link: f.webViewLink || '' });
      });
    }
    queue = next;
  }
  Object.keys(codes).forEach(function (k) { codes[k].exports.sort(function (a, b) { return b.version - a.version; }); });
  try { CacheService.getScriptCache().put('fin_codes', JSON.stringify(codes).slice(0, 99000), 3600); } catch (e) { /* too big to cache */ }
  return codes;
}

function finCachedCodes_(s) {
  const hit = CacheService.getScriptCache().get('fin_codes');
  if (hit) { try { return JSON.parse(hit); } catch (e) { /* rescan */ } }
  return finScanCodes_(s);
}

// ---------------------------------------------------------------- matching (same rules as the desktop)
function finLastActivity_(info) {
  const times = info.exports.map(function (e) { return finTime_(e.created); }).filter(function (t) { return t !== null; });
  return times.length ? Math.max.apply(null, times) : finTime_(info.folderCreated);
}

function finSuggestCode_(seconds, publishedMs, codes, used) {
  const available = Object.keys(codes).filter(function (c) { return !used[c]; }).map(function (c) { return codes[c]; });
  if (publishedMs === null) publishedMs = Date.now();
  const cutoff = publishedMs + 86400000;
  const hits = available.filter(function (info) {
    return info.exports.some(function (e) {
      if (e.seconds === null || e.seconds === undefined) return false;
      const t = finTime_(e.created);
      if (t !== null && t > cutoff) return false;
      return Math.abs(e.seconds - seconds) <= FIN.LENGTH_TOLERANCE_SECONDS;
    });
  });
  if (hits.length === 1) return [hits[0].code, FIN.LENGTH_MATCH];
  if (hits.length > 1) {
    const recency = function (info) {
      const ts = info.exports.map(function (e) { return finTime_(e.created); }).filter(function (t) { return t !== null && t <= cutoff; });
      return ts.length ? Math.max.apply(null, ts) : -Infinity;
    };
    hits.sort(function (a, b) { return recency(b) - recency(a); });
    return [hits[0].code, FIN.BEST_GUESS];
  }
  const windowStart = publishedMs - FIN.GUESS_WINDOW_DAYS * 86400000;
  const timing = available.filter(function (info) {
    const known = info.exports.some(function (e) { return e.seconds !== null && e.seconds !== undefined; });
    const last = finLastActivity_(info);
    return !known && last !== null && last >= windowStart && last <= cutoff;
  });
  if (timing.length) {
    timing.sort(function (a, b) { return (finLastActivity_(b) - finLastActivity_(a)) || (finCodeNumber_(b.code) - finCodeNumber_(a.code)); });
    return [timing[0].code, FIN.BEST_GUESS];
  }
  return ['', FIN.NO_MATCH];
}

function finRematch_(entries, codes) {
  const locked = {};
  entries.forEach(function (e) {
    if (e.code && finCounted_(e) && ([FIN.CONFIRMED, FIN.LENGTH_MATCH].indexOf(e.codeStatus) >= 0 || e.source === 'Manual')) locked[e.code] = true;
  });
  const open = entries.filter(function (e) {
    return finCounted_(e) && e.source === 'YouTube' && [FIN.CONFIRMED, FIN.LENGTH_MATCH].indexOf(e.codeStatus) < 0;
  }).sort(function (a, b) { return ((a.publishedAt || a.liveDate) + a.key) < ((b.publishedAt || b.liveDate) + b.key) ? -1 : 1; });
  const used = Object.assign({}, locked);
  let changed = 0;
  open.forEach(function (e) {
    let published = finTime_(e.publishedAt);
    if (published === null) { const d = finParseDay_(e.liveDate); published = d ? Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59) : null; }
    const r = finSuggestCode_(e.seconds, published, codes, used);
    if (r[0]) used[r[0]] = true;
    if (r[0] !== e.code || r[1] !== e.codeStatus) { e.code = r[0]; e.codeStatus = r[1]; changed++; }
  });
  return changed;
}

// ---------------------------------------------------------------- sync + view data
function finSync_() {
  const s = finSettings_();
  const uploads = finFetchUploads_(s);
  const codes = finScanCodes_(s);
  return finChange_(function (data) {
    const existing = {};
    data.entries.forEach(function (e) { existing[e.key] = e; });
    let added = 0, late = 0;
    const today = todayIso_();
    uploads.forEach(function (up) {
      const cur = existing[up.id];
      if (cur) {
        cur.publishedAt = up.publishedAt;
        cur.title = up.title || cur.title;
        if (up.seconds) cur.seconds = up.seconds;
        return;
      }
      const type = finTypeFor_(up.seconds);
      const e = { key: up.id, liveDate: up.liveDate, type: type, title: up.title, code: '', codeStatus: '', status: FIN.COUNTED,
        amount: finRate_(s, type), source: 'YouTube', seconds: up.seconds, link: up.link, addedOn: today, notes: '', publishedAt: up.publishedAt };
      if (finIsPaid_(data, finEntryMonth_(e))) { late++; e.notes = 'Went live after this month was marked paid'; }
      data.entries.push(e);
      existing[e.key] = e;
      added++;
    });
    const rematched = Object.keys(codes).length ? finRematch_(data.entries, codes) : 0;
    return { added: added, late: late, rematched: rematched, codesFound: Object.keys(codes).length, uploadsSeen: uploads.length };
  });
}

function finCodeChoices_(codes) {
  return Object.keys(codes).map(function (k) {
    const info = codes[k];
    const len = info.exports.filter(function (e) { return e.seconds !== null && e.seconds !== undefined; }).map(function (e) { return Math.round(e.seconds); })[0];
    return { code: k, length: len || null, exports: info.exports.length };
  }).sort(function (a, b) { return finCodeNumber_(b.code) - finCodeNumber_(a.code); });
}

function finView_(syncSummary, syncError) {
  const s = finSettings_();
  const data = finLoad_();
  let codes = {};
  try { codes = finCachedCodes_(s); } catch (e) { syncError = syncError || ('Drive folders: ' + e.message); }
  return {
    settings: s,
    sheetUrl: 'https://docs.google.com/spreadsheets/d/' + data.id + '/edit',
    entries: data.entries.map(function (e) { return Object.assign({ month: finEntryMonth_(e), needsCheck: finNeedsCheck_(e) }, e); }),
    months: data.months,
    codes: finCodeChoices_(codes),
    sync: syncSummary || null,
    syncError: syncError || null,
  };
}

// ---------------------------------------------------------------- actions
const FIN_ACTIONS = {
  'finoggin.get': { perms: ['finoggin_view'], fn: function (a, user) {
    let summary = null, err = null;
    if (a.sync && user.perms.finoggin_edit) {
      try { summary = finSync_(); } catch (e) { err = String(e.message || e); }
    }
    return finView_(summary, err);
  } },
  'finoggin.removed': { perms: ['finoggin_edit'], fn: function (a) {
    finChange_(function (data) {
      const e = finGet_(data, a.key);
      finGuard_(data, finEntryMonth_(e));
      e.status = a.removed ? FIN.REMOVED : FIN.COUNTED;
      if (!a.removed && e.code && data.entries.some(function (x) { return x.key !== e.key && finCounted_(x) && x.code === e.code; })) {
        e.code = ''; e.codeStatus = '';
      }
    });
    return finView_();
  } },
  'finoggin.confirm': { perms: ['finoggin_edit'], fn: function (a) {
    finChange_(function (data) {
      const e = finGet_(data, a.key);
      if (!e.code) throw userError_('There\'s no code to confirm. Use Set code instead.');
      e.codeStatus = FIN.CONFIRMED;
    });
    return finView_();
  } },
  'finoggin.setCode': { perms: ['finoggin_edit'], fn: function (a) {
    const s = finSettings_();
    const code = a.code ? finNormaliseCode_(a.code, s.codePrefix) : '';
    if (a.code && !code) throw userError_('Codes look like ' + s.codePrefix + '-114.');
    finChange_(function (data) {
      const e = finGet_(data, a.key);
      if (code) {
        const taken = data.entries.filter(function (x) { return x.key !== e.key && finCounted_(x) && x.code === code; })[0];
        if (taken) {
          if (finIsPaid_(data, finEntryMonth_(taken))) throw userError_(code + ' is already used by "' + taken.title + '" in a paid month.');
          taken.code = ''; taken.codeStatus = '';
        }
      }
      e.code = code || '';
      e.codeStatus = code ? FIN.CONFIRMED : '';
    });
    return finView_();
  } },
  'finoggin.setType': { perms: ['finoggin_edit'], fn: function (a) {
    const s = finSettings_();
    finChange_(function (data) {
      const e = finGet_(data, a.key);
      finGuard_(data, finEntryMonth_(e));
      e.type = a.type === 'Short' ? 'Short' : 'Video';
      e.amount = finRate_(s, e.type);
    });
    return finView_();
  } },
  'finoggin.add': { perms: ['finoggin_edit'], fn: function (a) {
    const s = finSettings_();
    const day = finParseDay_(a.liveDate);
    if (!day) throw userError_('Pick the date it went live.');
    if (!String(a.title || '').trim()) throw userError_('Give it a title so you can recognise it later.');
    const code = a.code ? finNormaliseCode_(a.code, s.codePrefix) : '';
    if (a.code && !code) throw userError_('Codes look like ' + s.codePrefix + '-114.');
    finChange_(function (data) {
      finGuard_(data, finMonthKey_(day));
      if (code) {
        const taken = data.entries.filter(function (x) { return finCounted_(x) && x.code === code; })[0];
        if (taken) throw userError_(code + ' is already used by "' + taken.title + '".');
      }
      const type = a.type === 'Short' ? 'Short' : 'Video';
      data.entries.push({ key: 'M-' + Date.now(), liveDate: isoDate_(day), type: type, title: String(a.title).trim(),
        code: code || '', codeStatus: code ? FIN.CONFIRMED : '', status: FIN.COUNTED, amount: finRate_(s, type), source: 'Manual',
        seconds: 0, link: String(a.link || '').trim(), addedOn: todayIso_(), notes: String(a.notes || '').trim(), publishedAt: '' });
    });
    return finView_();
  } },
  'finoggin.delete': { perms: ['finoggin_edit'], fn: function (a) {
    finChange_(function (data) {
      const e = finGet_(data, a.key);
      if (e.source !== 'Manual') throw userError_('Only items you added by hand can be deleted. Use Remove instead.');
      finGuard_(data, finEntryMonth_(e));
      data.entries.splice(data.entries.indexOf(e), 1);
    });
    return finView_();
  } },
  'finoggin.paid': { perms: ['finoggin_edit'], fn: function (a) {
    const month = String(a.month || '');
    if (!/^\d{4}-\d{2}$/.test(month)) throw userError_('Unknown month.');
    finChange_(function (data) {
      const rec = data.months[month] || { month: month, paid: false, paidOn: '', videos: 0, shorts: 0, amount: 0, notes: '' };
      const t = finTotals_(data, month);
      rec.paid = !!a.paid;
      rec.paidOn = a.paid ? todayIso_() : '';
      rec.videos = t.videos; rec.shorts = t.shorts; rec.amount = t.amount;
      if (a.notes) rec.notes = String(a.notes);
      data.months[month] = rec;
    });
    return finView_();
  } },
  'finoggin.settings': { perms: ['finoggin_edit'], fn: function (a) {
    withLock_(function () { finSaveSettings_(a.settings || {}); });
    return finView_();
  } },
};
