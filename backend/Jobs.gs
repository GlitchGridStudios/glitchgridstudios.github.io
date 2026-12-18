/**
 * GlitchGrid v3 — background jobs for the Supabase version of the app.
 *
 * Runs on a timer inside this Apps Script project (as you, so it can use your Drive and YouTube):
 *  - Every minute: makes a Drive folder (with the usual subfolders) for each new project, and posts
 *    Discord alerts for things that need someone (idea waiting for approval, feedback, handovers,
 *    edits ready to review, adjustments, approvals).
 *  - Every hour: syncs Finoggin uploads from YouTube into the Supabase uploads tracker, matching
 *    each upload to its FNG code the same way as before.
 *
 * Setup (once): Project Settings → Script properties → add SUPABASE_SECRET (the "default" secret key
 * from Supabase → Settings → API Keys). Then run setupJobs once.
 */

const SB = {
  URL: 'https://umtqzbhbaubzkbbpfhik.supabase.co',
  APP_URL: 'https://glitchgridstudios.github.io/',
  // Discord alerts from this workspace go to the DISCORD_WEBHOOK_URL script property.
  ALERT_WORKSPACE: 'a0000000-0000-4000-8000-000000000001',
};

// ---------------------------------------------------------------- Supabase REST
function sbKey_() {
  const k = props_().getProperty('SUPABASE_SECRET');
  if (!k) throw new Error('Add the SUPABASE_SECRET script property first (Project Settings → Script properties).');
  return k;
}

function sb_(method, path, body, prefer) {
  const opts = {
    method: method, muteHttpExceptions: true, contentType: 'application/json',
    headers: { apikey: sbKey_(), Prefer: prefer || 'return=representation' },
  };
  if (body !== undefined) opts.payload = JSON.stringify(body);
  const res = UrlFetchApp.fetch(SB.URL + '/rest/v1/' + path.replace(/>/g, '%3E'), opts);
  const code = res.getResponseCode();
  const text = res.getContentText();
  if (code >= 300) throw new Error('Supabase ' + method + ' ' + path.split('?')[0] + ' failed (' + code + '): ' + text.slice(0, 300));
  return text ? JSON.parse(text) : null;
}
const sbGet_ = function (path) { return sb_('get', path); };
const enc_ = encodeURIComponent;

// ---------------------------------------------------------------- triggers
function setupJobs() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['jobsEveryMinute', 'jobsFinogginHourly'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('jobsEveryMinute').timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger('jobsFinogginHourly').timeBased().everyHours(1).create();
  const out = jobsEveryMinute();
  Logger.log('Jobs set up. First run: ' + JSON.stringify(out));
  return out;
}

function jobsEveryMinute() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { skipped: 'busy' };
  try {
    const out = {};
    try { out.folders = jobFolders_(); } catch (e) { console.error('folders: ' + e); out.foldersError = String(e); }
    try { out.alerts = jobAlerts_(); } catch (e) { console.error('alerts: ' + e); out.alertsError = String(e); }
    try { out.pdfs = jobPaymentPdfs_(); } catch (e) { console.error('pdfs: ' + e); out.pdfsError = String(e); }
    try { out.finSync = jobFinogginRequested_(); } catch (e) { console.error('fin sync: ' + e); out.finSyncError = String(e); }
    try { out.uploads = jobUploads_(false); } catch (e) { console.error('uploads: ' + e); out.uploadsError = String(e); }
    return out;
  } finally { lock.releaseLock(); }
}

// ---------------------------------------------------------------- Drive folders
// A project with no folder yet gets one inside its channel's Drive folder: "CODE - Title" with the
// usual subfolders. A folder that already exists for that code (made by the desktop app) is reused.
// Shorts use their video's folder.
function jobFolders_() {
  const projects = sbGet_('projects?select=id,workspace_id,channel_id,code,title,parent_id&archived=eq.false&drive_folder_id=is.null&order=code.asc&limit=25');
  if (!projects.length) return 0;
  const chanIds = Array.from(new Set(projects.map(function (p) { return p.channel_id; })));
  const channels = {};
  sbGet_('channels?select=id,name,extras&id=in.(' + chanIds.join(',') + ')').forEach(function (c) { channels[c.id] = c; });
  let done = 0;
  projects.forEach(function (p) {
    try {
      let folderId = null;
      if (p.parent_id) {
        const parent = sbGet_('projects?select=drive_folder_id&id=eq.' + p.parent_id)[0];
        folderId = parent && parent.drive_folder_id;
        if (!folderId) return;             // the video's folder is made first
      } else {
        const ch = channels[p.channel_id];
        const root = ch && ch.extras && finDriveId_(ch.extras.drive_folder_id || '');
        if (!root) return;                 // channel has no Drive folder set: skip
        // New folders are named just the code (e.g. "J-025"); older "J-025 - Title" folders are still found.
        const found = childByName_(root, p.code) || childByPrefix_(root, p.code + ' -') || childByPrefix_(root, p.code + ' ');
        folderId = found ? (found.id || found) : createFolder_(p.code, root);
        CONFIG.projectSubfolders.forEach(function (sub) { if (!childByName_(folderId, sub)) createFolder_(sub, folderId); });
      }
      sb_('patch', 'projects?id=eq.' + p.id, { drive_folder_id: folderId, drive_folder_url: folderUrl_(folderId) }, 'return=minimal');
      done++;
    } catch (e) { console.error('folder for ' + p.code + ': ' + e); }
  });
  return done;
}

// ---------------------------------------------------------------- Discord alerts
function jobAlerts_() {
  const webhook = props_().getProperty('DISCORD_WEBHOOK_URL');
  const last = Number(props_().getProperty('SB_LAST_ACTIVITY') || 0);
  if (!last) {                             // first run: start from now, don't replay history
    const top = sbGet_('activity?select=id&order=id.desc&limit=1')[0];
    props_().setProperty('SB_LAST_ACTIVITY', String(top ? top.id : 1));
    return 0;
  }
  const rows = sbGet_('activity?select=*&id=gt.' + last + '&workspace_id=eq.' + SB.ALERT_WORKSPACE + '&order=id.asc&limit=50');
  if (!rows.length) {
    const top = sbGet_('activity?select=id&id=gt.' + last + '&order=id.desc&limit=1')[0];   // other workspaces: move past them
    if (top) props_().setProperty('SB_LAST_ACTIVITY', String(top.id));
    return 0;
  }
  const ideaIds = uniq_(rows.map(function (r) { return r.idea_id; }));
  const projIds = uniq_(rows.map(function (r) { return r.project_id; }));
  const people = uniq_(rows.map(function (r) { return r.actor; }).concat(rows.map(function (r) { return r.detail && r.detail.editor; }), rows.map(function (r) { return r.detail && r.detail.assignee; })));
  const ideas = byId_(ideaIds.length ? sbGet_('ideas?select=id,title,channel_id,approval_status&id=in.(' + ideaIds.join(',') + ')') : []);
  const projects = byId_(projIds.length ? sbGet_('projects?select=id,code,title,channel_id,assigned_editor&id=in.(' + projIds.join(',') + ')') : []);
  const profiles = byId_(people.length ? sbGet_('profiles?select=id,display_name,email&id=in.(' + people.join(',') + ')') : []);
  const channels = byId_(sbGet_('channels?select=id,name&workspace_id=eq.' + SB.ALERT_WORKSPACE));
  const who = function (id) { const p = profiles[id]; return p ? (p.display_name || p.email) : 'Someone'; };
  const lines = [];
  rows.forEach(function (r) {
    const i = ideas[r.idea_id], p = projects[r.project_id], d = r.detail || {};
    const ch = function (x) { return x && channels[x.channel_id] ? ' (' + channels[x.channel_id].name + ')' : ''; };
    const pName = p ? '**' + p.code + '** ' + p.title : '';
    let t = null;
    if (r.action === 'moved' && d.to === 'pending' && i) t = '💡 **' + i.title + '**' + ch(i) + ' is waiting for approval.';
    else if (r.action === 'moved' && d.from === 'pending' && d.to === 'prep' && i && i.approval_status === 'double') t = '✅ **' + i.title + '** is double approved and moved to Preparation.';
    else if (r.action === 'feedback' && i) t = '💬 ' + who(r.actor) + ' left feedback on **' + i.title + '**.';
    else if (r.action === 'replied to feedback' && i) t = '↩️ ' + who(r.actor) + ' updated **' + i.title + '** after feedback. It\'s back in Pending approval.';
    else if (r.action === 'sent to pipeline' && p) t = '🎬 ' + pName + ' was sent to the' + ch(p).replace(/[()]/g, '') + ' pipeline.';
    else if (r.action === 'handed to editor' && p) t = '✂️ ' + pName + ' is ready to edit and was handed to ' + who(d.editor) + '.';
    else if (r.action === 'pending_review' && p) t = '👀 ' + pName + ' is ready to review (submitted by ' + who(r.actor) + ').';
    else if (r.action === 'requested adjustments' && p) t = '🔧 Adjustments were requested on ' + pName + '.';
    else if (r.action === 'approved edit' && p) t = '🎉 The edit for ' + pName + ' was approved.';
    else if (r.action.indexOf('task ') === 0) {
      const ty = d.type || 'task', on = pName ? ' for ' + pName : (d.task ? ' "' + d.task + '"' : '');
      if (r.action === 'task created') t = '📌 New ' + ty + ' task' + on + (d.assignee ? ', given to ' + who(d.assignee) : ', not given to anyone yet') + '.';
      else if (r.action === 'task submitted') t = '👀 The ' + ty + on + ' is ready to review (from ' + who(r.actor) + ').';
      else if (r.action === 'task changes') t = '🔧 Changes were asked for on the ' + ty + on + '.';
      else if (r.action === 'task done') t = '✅ The ' + ty + on + ' is done.';
    }
    else if (r.action === 'automation alert' && d.discord !== false) t = '⚡ ' + (d.message || d.auto || 'Automation') + (d.code ? ' · **' + d.code + '** ' + (d.title || '') : '') + (d.task ? ' · ' + d.task : '');
    else if (r.action === 'uploaded' && p) t = '🔴 ' + pName + ' is live' + (d.url ? ': <' + d.url + '>' : '.');
    if (t) lines.push(t);
  });
  if (webhook && lines.length) {
    const chunks = [];
    let cur = '';
    lines.forEach(function (l) { if ((cur + '\n' + l).length > 1800) { chunks.push(cur); cur = l; } else cur = cur ? cur + '\n' + l : l; });
    if (cur) chunks.push(cur);
    chunks.forEach(function (c, k) {
      const content = c + (k === chunks.length - 1 ? '\n<' + SB.APP_URL + '>' : '');
      UrlFetchApp.fetch(webhook, { method: 'post', contentType: 'application/json', payload: JSON.stringify({ username: 'GlitchGrid', content: content }), muteHttpExceptions: true });
    });
  }
  props_().setProperty('SB_LAST_ACTIVITY', String(rows[rows.length - 1].id));
  return lines.length;
}
function uniq_(a) { return Array.from(new Set(a.filter(Boolean))); }
function byId_(rows) { const o = {}; rows.forEach(function (r) { o[r.id] = r; }); return o; }

// ---------------------------------------------------------------- Finoggin uploads → Supabase
// Uses the same YouTube fetch, Drive scan and code matching as the Sheets version (Finoggin.gs).
function jobsFinogginHourly() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { skipped: 'busy' };
  try {
    const out = [];
    try { sb_('post', 'rpc/prune_notifications', {}); } catch (e) { console.warn('prune notifications: ' + e); }
    sbGet_('finoggin_settings?select=*').forEach(function (row) {
      try { out.push(finSyncSupabase_(row)); } catch (e) { console.error('finoggin ' + row.workspace_id + ': ' + e); out.push({ error: String(e) }); }
    });
    return out;
  } finally { lock.releaseLock(); }
}

function finSyncSupabase_(row) {
  const st = row.settings || {};
  const handle = String(st.channel_handle || '').trim();
  const s = {
    channel: /^https?:/.test(handle) ? handle : 'https://www.youtube.com/' + (handle.charAt(0) === '@' ? handle : '@' + handle),
    driveFolderId: finDriveId_(st.drive_folder_id || ''),
    codePrefix: String(st.code_prefix || 'FNG').toUpperCase(),
    videoRate: finNum_(st.rate_video, 25), shortRate: finNum_(st.rate_short, 5),
    trackFrom: String(st.track_from || todayIso_()),
  };
  const ws = row.workspace_id;
  const uploads = finFetchUploads_(s);
  const codes = finScanCodes_(s);
  const paid = {};
  const cutoff = {};
  sbGet_('finoggin_months?select=month,paid,cutoff&workspace_id=eq.' + ws).forEach(function (m) { if (m.paid) paid[m.month] = true; if (m.cutoff) cutoff[m.month] = String(m.cutoff).slice(0, 10); });
  // A month finalised early: uploads after its cut-off count in the next month (the database sets that month).
  const monthOf = function (e) {
    const m = finEntryMonth_(e); const d = String(e.liveDate || '').slice(0, 10);
    if (!m || !cutoff[m] || !d || d <= cutoff[m]) return m;
    const y = Number(m.slice(0, 4)), mo = Number(m.slice(5));
    return mo === 12 ? (y + 1) + '-01' : y + '-' + pad_(mo + 1);
  };
  const entries = sbGet_('finoggin_uploads?select=*&workspace_id=eq.' + ws).map(function (r) {
    return { key: r.video_key, liveDate: r.live_date || '', type: r.kind || 'Video', title: r.title || '', code: r.code || '',
      codeStatus: r.code_status || '', status: r.status === FIN.REMOVED ? FIN.REMOVED : FIN.COUNTED, amount: Number(r.amount || 0),
      source: r.source === 'Manual' ? 'Manual' : 'YouTube', seconds: Number(r.length_s || 0), link: r.link || '', addedOn: r.added_on || '',
      notes: r.notes || '', publishedAt: '', _orig: r };
  });
  const existing = {};
  entries.forEach(function (e) { existing[e.key] = e; });
  const today = todayIso_();
  let added = 0;
  uploads.forEach(function (up) {
    const cur = existing[up.id];
    if (cur) { cur.publishedAt = up.publishedAt; cur.title = up.title || cur.title; if (up.seconds) cur.seconds = up.seconds; return; }
    const type = finTypeFor_(up.seconds);
    const e = { key: up.id, liveDate: up.liveDate, type: type, title: up.title, code: '', codeStatus: '', status: FIN.COUNTED,
      amount: finRate_(s, type), source: 'YouTube', seconds: up.seconds, link: up.link, addedOn: today, notes: '', publishedAt: up.publishedAt };
    if (paid[monthOf(e)]) e.notes = 'Went live after this month was marked paid';
    entries.push(e); existing[e.key] = e; added++;
  });
  // Re-match codes only in months that aren't marked paid.
  const open = entries.filter(function (e) { return !paid[monthOf(e)]; });
  const rematched = Object.keys(codes).length ? finRematch_(open, codes) : 0;
  // Things recorded and added by hand before they went live: when the upload turns up with the same
  // code, it isn't counted again. The hand-added entry keeps the pay; the upload is marked removed and
  // its link is copied onto the hand-added entry. Only checked when the upload's code is new, so if you
  // restore one it stays restored.
  const manualByCode = {};
  entries.forEach(function (e) { if (e.source === 'Manual' && e.status !== FIN.REMOVED && e.code) manualByCode[String(e.code).toUpperCase()] = e; });
  entries.forEach(function (e) {
    if (e.source !== 'YouTube' || e.status === FIN.REMOVED || !e.code) return;
    const m = manualByCode[String(e.code).toUpperCase()];
    if (!m || (e._orig && (e._orig.code || '') === e.code)) return;
    e.status = FIN.REMOVED;
    e.notes = 'Already counted: recorded and added by hand (' + (m.liveDate || '').slice(0, 10) + ')';
    if (!m.link && e.link) m.link = e.link;
    m.notes = (m.notes ? m.notes + ' · ' : '') + 'Went live ' + (e.liveDate || '').slice(0, 10);
  });
  // Same for uploads whose code couldn't be worked out: match a hand-added entry with the same title
  // (ignoring emoji and punctuation) within two months. Only hand-added entries with no link yet are
  // matched, so each one is linked once and a restored upload stays restored.
  const norm = function (t) { return String(t || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim(); };
  const dayOf = function (d) { return new Date(String(d || '').slice(0, 10) + 'T12:00:00Z').getTime(); };
  entries.forEach(function (e) {
    if (e.source !== 'YouTube' || e.status === FIN.REMOVED || !norm(e.title)) return;
    const m = entries.filter(function (x) {
      return x.source === 'Manual' && x.status !== FIN.REMOVED && !x.link && x.liveDate && norm(x.title) === norm(e.title)
        && Math.abs(dayOf(x.liveDate) - dayOf(e.liveDate)) < 62 * 864e5;
    })[0];
    if (!m) return;
    e.status = FIN.REMOVED;
    e.notes = 'Already counted: recorded and added by hand (' + (m.code || (m.liveDate || '').slice(0, 10)) + ')';
    m.link = e.link || 'linked';
    m.notes = (m.notes ? m.notes + ' · ' : '') + 'Went live ' + (e.liveDate || '').slice(0, 10);
  });
  const rows = entries.filter(function (e) {
    const o = e._orig;
    return !o || o.title !== e.title || (o.code || '') !== (e.code || '') || (o.code_status || '') !== (e.codeStatus || '') || Number(o.length_s || 0) !== Math.round(e.seconds || 0)
      || (o.status === FIN.REMOVED ? FIN.REMOVED : FIN.COUNTED) !== e.status || (o.notes || '') !== (e.notes || '') || (o.link || '') !== (e.link || '');
  }).map(function (e) {
    return { workspace_id: ws, video_key: e.key, live_date: e.liveDate || null, month: monthOf(e) || null, kind: e.type, title: e.title,
      code: e.code || null, code_status: e.codeStatus || null, status: e.status, amount: e.amount, source: e.source,
      length_s: Math.round(e.seconds || 0) || null, link: e.link || null, added_on: e.addedOn || null, notes: e.notes || null };
  });
  for (let i = 0; i < rows.length; i += 200) {
    sb_('post', 'finoggin_uploads?on_conflict=workspace_id,video_key', rows.slice(i, i + 200), 'resolution=merge-duplicates,return=minimal');
  }
  // The app's code picker lists the FNG folders; also note when this sync ran.
  const codeList = Object.keys(codes).sort(function (a, b) { return b.localeCompare(a, undefined, { numeric: true }); }).map(function (k) {
    const ex = codes[k].exports || [];
    const withLen = ex.filter(function (x) { return x.seconds; })[0];
    return { code: k, seconds: withLen ? Math.round(withLen.seconds) : null, exports: ex.length };
  });
  const fresh = (sbGet_('finoggin_settings?select=settings&workspace_id=eq.' + ws)[0] || {}).settings || {};
  fresh.last_sync = new Date().toISOString();
  delete fresh.sync_requested;
  if (codeList.length || !fresh.codes) fresh.codes = codeList;
  sb_('patch', 'finoggin_settings?workspace_id=eq.' + ws, { settings: fresh }, 'return=minimal');
  return { workspace: ws, uploadsSeen: uploads.length, added: added, rematched: rematched, saved: rows.length, codesFound: Object.keys(codes).length };
}

// "Sync" pressed in the app: run that workspace's Finoggin sync now instead of waiting for the hour.
function jobFinogginRequested_() {
  const rows = sbGet_('finoggin_settings?select=*&settings->>sync_requested=not.is.null');
  return rows.map(function (row) {
    try { return finSyncSupabase_(row); }
    catch (e) {
      const st = row.settings || {}; delete st.sync_requested; st.last_sync_error = String(e).slice(0, 300);
      sb_('patch', 'finoggin_settings?workspace_id=eq.' + row.workspace_id, { settings: st }, 'return=minimal');
      return { error: String(e) };
    }
  });
}

// ---------------------------------------------------------------- payment PDFs → Drive
// A finalised payment's PDF is kept in Supabase Storage. If the workspace has a payment PDFs
// Drive folder (Payments → Rates and PDFs), a copy goes there too.
function jobPaymentPdfs_() {
  const pays = sbGet_('payments?select=id,workspace_id,period,paid_on,pdf_path&pdf_path=not.is.null&drive_file_id=is.null&order=created_at.asc&limit=5');
  if (!pays.length) return 0;
  const wsIds = uniq_(pays.map(function (p) { return p.workspace_id; }));
  const folders = {};
  sbGet_('workspaces?select=id,settings&id=in.(' + wsIds.join(',') + ')').forEach(function (w) {
    folders[w.id] = w.settings && w.settings.payments && w.settings.payments.pdf_folder_id;
  });
  let done = 0;
  pays.forEach(function (p) {
    const folder = folders[p.workspace_id];
    if (!folder) return;
    try {
      const res = UrlFetchApp.fetch(SB.URL + '/storage/v1/object/files/' + p.pdf_path.split('/').map(enc_).join('/'),
        { headers: { apikey: sbKey_() }, muteHttpExceptions: true });
      if (res.getResponseCode() >= 300) throw new Error('download failed (' + res.getResponseCode() + '): ' + res.getContentText().slice(0, 200));
      const blob = res.getBlob().setName('GlitchGrid_' + p.period + '_Payment_' + (p.paid_on || todayIso_()) + '.pdf').setContentType('application/pdf');
      const file = DriveApp.getFolderById(folder).createFile(blob);
      sb_('patch', 'payments?id=eq.' + p.id, { drive_file_id: file.getId(), drive_url: file.getUrl() }, 'return=minimal');
      done++;
    } catch (e) { console.error('payment pdf ' + p.period + ': ' + e); }
  });
  return done;
}

// ---------------------------------------------------------------- scheduled videos → live
// Every 10 minutes: for each channel with a YouTube channel set, look at its latest public
// uploads and match them to finished videos and Shorts that aren't live yet. A match needs the
// same type (Short = 3 minutes or less), a similar title, and the go-live date within a day of
// the scheduled date. Sure matches are marked live; close ones are suggested for a yes/no in the app.
function jobUploads_(force) {
  const props = props_();
  const last = Number(props.getProperty('SB_LAST_UPLOADS') || 0);
  if (!force && Date.now() - last < 10 * 60 * 1000) return null;
  props.setProperty('SB_LAST_UPLOADS', String(Date.now()));
  const chans = sbGet_('channels?select=id,workspace_id,name,extras&extras->>youtube=not.is.null');
  const out = { channels: chans.length, marked: [], suggested: [] };
  chans.forEach(function (c) {
    try {
      const waiting = sbGet_('projects?select=id,workspace_id,code,title,format,stage,scheduled_for,upload_match&channel_id=eq.' + c.id
        + '&archived=is.false&paused=is.false&uploaded_on=is.null&stage=in.(%22Ready%20to%20Upload%22,%22Scheduled%22)');
      if (!waiting.length) return;
      const ex = c.extras || {};
      if (!ex.youtube_uploads) {
        const ch = ytChannel_(ex.youtube);
        ex.youtube_uploads = ch.uploads; ex.youtube_channel_id = ch.id;
        sb_('patch', 'channels?id=eq.' + c.id, { extras: ex }, 'return=minimal');
      }
      const items = YouTube.PlaylistItems.list('contentDetails', { playlistId: ex.youtube_uploads, maxResults: 30 }).items || [];
      const ids = items.map(function (i) { return i.contentDetails.videoId; });
      if (!ids.length) return;
      const vids = (YouTube.Videos.list('snippet,contentDetails,status', { id: ids.join(',') }).items || [])
        .filter(function (v) { return v.status && v.status.privacyStatus === 'public' && v.snippet && v.snippet.publishedAt; });
      const used = {};
      sbGet_('projects?select=youtube_url&channel_id=eq.' + c.id + '&youtube_url=not.is.null').forEach(function (r) {
        const m = String(r.youtube_url).match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/); if (m) used[m[1]] = true;
      });
      waiting.forEach(function (p) {
        const rejected = (p.upload_match && p.upload_match.rejected) || [];
        let best = null;
        vids.forEach(function (v) {
          if (used[v.id] || rejected.indexOf(v.id) >= 0) return;
          const secs = finIsoDuration_(v.contentDetails && v.contentDetails.duration);
          if ((p.format === 'Short') !== (secs > 0 && secs <= 180)) return;
          const live = Utilities.formatDate(new Date(v.snippet.publishedAt), CONFIG.timeZone, 'yyyy-MM-dd');
          const sim = titleSim_(p.title, v.snippet.title);
          const dateOk = !!p.scheduled_for && Math.abs(dayDiff_(live, p.scheduled_for)) <= 1;
          const score = sim + (dateOk ? 0.5 : 0);
          if (!best || score > best.score) best = { v: v, sim: sim, dateOk: dateOk, live: live, score: score };
        });
        if (!best) return;
        const url = (p.format === 'Short' ? 'https://www.youtube.com/shorts/' : 'https://www.youtube.com/watch?v=') + best.v.id;
        if (best.sim >= 0.5 && best.dateOk) {
          sb_('patch', 'projects?id=eq.' + p.id, { uploaded_on: best.live, youtube_url: url, stage: 'Completed', upload_match: null }, 'return=minimal');
          sb_('post', 'activity', { workspace_id: p.workspace_id, project_id: p.id, action: 'uploaded', detail: { date: best.live, url: url, auto: true } }, 'return=minimal');
          used[best.v.id] = true;
          out.marked.push(p.code);
        } else if (best.sim >= 0.5 || best.dateOk) {
          if (p.upload_match && p.upload_match.video_id === best.v.id) return;
          const why = best.dateOk ? 'same type and day, title differs' : (p.scheduled_for ? 'title matches, different day' : 'title matches, no date set');
          sb_('patch', 'projects?id=eq.' + p.id, { upload_match: { video_id: best.v.id, url: url, title: best.v.snippet.title, published: best.live,
            score: Math.round(best.sim * 100) / 100, reason: why, rejected: rejected } }, 'return=minimal');
          out.suggested.push(p.code);
        }
      });
    } catch (e) { console.error('uploads ' + c.name + ': ' + e); out.error = String(e); }
  });
  return out;
}
function ytChannel_(raw) {
  const text = String(raw || '').trim().replace(/^https?:\/\/(www\.|m\.)?youtube\.com\//i, '').replace(/^\/+|\/+$/g, '');
  const opts = {};
  const m = text.match(/(?:^|channel\/)(UC[\w-]{22})/);
  if (m) opts.id = m[1]; else { let h = text.split('/')[0].split('?')[0]; if (h.charAt(0) !== '@') h = '@' + h; opts.forHandle = h; }
  const item = (YouTube.Channels.list('contentDetails', opts).items || [])[0];
  if (!item) throw new Error('YouTube channel not found: ' + raw);
  return { id: item.id, uploads: item.contentDetails.relatedPlaylists.uploads };
}
// How alike two titles are, 0–1 (shared words, ignoring case, emoji and punctuation).
function titleSim_(a, b) {
  const words = function (t) {
    return String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)
      .filter(function (w) { return w.length > 1 && ['the', 'and', 'but', 'with', 'for', 'short'].indexOf(w) < 0; });
  };
  const A = uniq_(words(a)), B = uniq_(words(b));
  if (!A.length || !B.length) return 0;
  const inB = {}; B.forEach(function (w) { inB[w] = true; });
  const shared = A.filter(function (w) { return inB[w]; }).length;
  return (2 * shared) / (A.length + B.length);
}
function dayDiff_(a, b) { return Math.round((new Date(a + 'T12:00:00Z') - new Date(String(b).slice(0, 10) + 'T12:00:00Z')) / 86400000); }
function checkUploadsNow() { return jobUploads_(true); }

// Run this from the editor to check everything is connected (writes nothing).
function testJobs() {
  const out = {
    supabase: sbGet_('workspaces?select=name').map(function (w) { return w.name; }),
    projectsWithoutFolder: sbGet_('projects?select=code&archived=eq.false&drive_folder_id=is.null').map(function (p) { return p.code; }),
    discordWebhookSet: !!props_().getProperty('DISCORD_WEBHOOK_URL'),
    storage: (function () {
      const r = UrlFetchApp.fetch(SB.URL + '/storage/v1/bucket/files', { headers: { apikey: sbKey_() }, muteHttpExceptions: true });
      return r.getResponseCode() + ' ' + r.getContentText().slice(0, 120);
    })(),
    paymentPdfsWaiting: sbGet_('payments?select=period&pdf_path=not.is.null&drive_file_id=is.null').map(function (p) { return p.period; }),
  };
  Logger.log(JSON.stringify(out, null, 2));
  return out;
}
