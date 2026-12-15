/* GlitchGrid v3 — web app on Supabase.
 * Plain JS, no build step. Data rules (approvals, handovers, reviews, permissions) live in the
 * database, so this file only shows things and calls the database functions. */
(function () {
  'use strict';

  const CFG = window.GG_CONFIG || {};
  const TEST = window.GG_TEST || null;   // set only by the local test harness
  let sb = null;

  const STAGES = ['Ready to Record', 'Awaiting Footage', 'Ready to Edit', 'Editing', 'QC', 'Revisions', 'Ready to Upload', 'Scheduled', 'Completed'];
  const PRE_EDIT = ['Ready to Record', 'Awaiting Footage'];
  const IDEA_COLS = [['new', 'New ideas'], ['pending', 'Pending approval'], ['prep', 'Preparation'], ['ready', 'Ready']];
  const STATUS_LABEL = { none: 'No approval', pending: 'Pending approval', single: 'Single approved', double: 'Double approved', feedback: 'Feedback provided' };
  const EDIT_LABEL = { not_started: 'Not started', in_progress: 'In progress', pending_review: 'Pending review', adjustments: 'Adjustments', complete: 'Complete' };
  const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', production_manager: 'Production manager', editor: 'Editor', member: 'Member' };
  const BRIEF = [['idea', 'Idea'], ['draft_package', 'Draft package'], ['recording_notes', 'Recording notes'], ['inspiration', 'Inspiration']];

  const S = {
    user: null, me: null, workspaces: [], ws: null, access: null,
    channels: [], members: [], profiles: {}, ideas: [], votes: [], projects: [],
    view: null, channel: 'all', ideaCol: 'pending', pipeCol: 'record', pipeTab: 'board', editsFilter: 'active', settingsTab: 'workspace',
    finMonth: null, modalOpen: false, rt: null,
  };

  // ------------------------------------------------------------------ helpers
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const today = () => new Date().toISOString().slice(0, 10);
  const fmtDate = (d) => { if (!d) return ''; const x = new Date(d.length <= 10 ? d + 'T12:00:00' : d); return x.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: x.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }); };
  const fmtWhen = (d) => { const x = new Date(d); const s = (Date.now() - x) / 1000; if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + 'm ago'; if (s < 86400) return Math.floor(s / 3600) + 'h ago'; return fmtDate(d); };
  const money = (n) => '£' + Number(n || 0).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const P = () => (S.access && S.access.perms) || {};
  const can = (k) => !!P()[k];
  const isAdmin = () => !!(S.access && S.access.admin);
  const uid = () => S.user && S.user.id;
  const chan = (id) => S.channels.find((c) => c.id === id) || { name: '?', color: '#6b7080', prefix: '?' };
  const prof = (id) => S.profiles[id] || null;
  const name = (id) => { const p = prof(id); return p ? (p.display_name || p.email) : (id ? 'Someone' : '—'); };
  const initials = (id) => { const n = name(id); return n.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('') || '?'; };
  const avatar = (id) => { const p = prof(id); return p && p.avatar_url ? `<span class="av"><img src="${esc(p.avatar_url)}" alt="" referrerpolicy="no-referrer"></span>` : `<span class="av" aria-hidden="true">${esc(initials(id))}</span>`; };
  const who = (id, label) => `<span class="who">${avatar(id)}${esc(label || name(id))}</span>`;
  const chanChip = (id) => { const c = chan(id); return `<span class="chip" style="background:${esc(c.color)}22;color:${esc(c.color)}">${esc(c.name)}</span>`; };
  const stChip = (st) => `<span class="chip st-${esc(st)}">${esc(STATUS_LABEL[st] || st)}</span>`;
  const esChip = (st) => st ? `<span class="chip es-${esc(st)}">${esc(EDIT_LABEL[st] || st)}</span>` : '';
  const inChannel = (row) => S.channel === 'all' || row.channel_id === S.channel;
  const driveId = (t) => { t = String(t || '').trim(); const m = t.match(/\/folders\/([\w-]{10,})/) || t.match(/[?&]id=([\w-]{10,})/); return m ? m[1] : (/^[\w-]{10,}$/.test(t) ? t : null); };
  const needVotes = () => (S.ws && S.ws.approvals_needed) || 2;

  function toast(msg, kind) {
    const t = document.createElement('div');
    t.className = 'toast ' + (kind || '');
    t.textContent = msg;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), kind === 'error' ? 6000 : 3200);
  }
  function fail(e) { console.error(e); toast(friendly(e), 'error'); }
  function friendly(e) {
    const m = (e && (e.message || e.error_description || e.error)) || String(e);
    if (/row-level security|permission denied/i.test(m)) return "You don't have permission to do that.";
    if (/duplicate key/i.test(m)) return 'That already exists.';
    if (/Failed to fetch|NetworkError/i.test(m)) return "Can't reach GlitchGrid right now. Check your connection and try again.";
    return m;
  }

  // ------------------------------------------------------------------ data layer
  function wrap(res) { if (res.error) throw res.error; return res.data; }
  const db = TEST ? {
    async call(body) {
      const r = await fetch(TEST.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.assign({ uid: TEST.uid }, body)) });
      const j = await r.json(); if (j.error) throw j.error; return j.data;
    },
    list(table, o) { return this.call({ op: 'list', table, o: o || {} }); },
    insert(table, row) { return this.call({ op: 'insert', table, row }); },
    update(table, match, patch) { return this.call({ op: 'update', table, match, patch }); },
    remove(table, match) { return this.call({ op: 'remove', table, match }); },
    rpc(fn, args) { return this.call({ op: 'rpc', fn, args: args || {} }); },
  } : {
    async list(table, o) {
      o = o || {};
      let q = sb.from(table).select(o.select || '*');
      Object.entries(o.eq || {}).forEach(([k, v]) => { q = v === null ? q.is(k, null) : q.eq(k, v); });
      Object.entries(o.in || {}).forEach(([k, v]) => { q = q.in(k, v); });
      (o.order || []).forEach(([c, asc]) => { q = q.order(c, { ascending: !!asc }); });
      if (o.limit) q = q.limit(o.limit);
      return wrap(await q);
    },
    async insert(table, row) { return wrap(await sb.from(table).insert(row).select().single()); },
    async update(table, match, patch) {
      let q = sb.from(table).update(patch);
      Object.entries(match).forEach(([k, v]) => { q = q.eq(k, v); });
      return wrap(await q.select());
    },
    async remove(table, match) {
      let q = sb.from(table).delete();
      Object.entries(match).forEach(([k, v]) => { q = q.eq(k, v); });
      return wrap(await q);
    },
    async rpc(fn, args) { return wrap(await sb.rpc(fn, args || {})); },
  };

  // ------------------------------------------------------------------ icons
  const ICON = {
    ideation: '<path d="M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>',
    pipeline: '<rect x="3" y="4" width="5" height="16" rx="1"/><rect x="10" y="4" width="5" height="10" rx="1"/><rect x="17" y="4" width="4" height="13" rx="1"/>',
    editing: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/>',
    myedits: '<path d="m15 5 4 4L8 20H4v-4z"/>',
    schedule: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/>',
    payments: '<rect x="2" y="6" width="20" height="13" rx="2"/><path d="M2 10h20"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/>',
    finoggin: '<path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
    more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>', check: '<path d="m5 12 5 5L20 7"/>', refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  };
  const svg = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k] || ''}</svg>`;

  const VIEWS = [
    { id: 'ideation', label: 'Ideation', show: () => can('ideas_view') },
    { id: 'pipeline', label: 'Pipeline', show: () => can('projects_view') },
    { id: 'editing', label: 'Editing', show: () => can('editing_manage') || can('review') },
    { id: 'myedits', label: 'My edits', show: () => S.access && (S.access.role === 'editor' || S.projects.some((p) => p.assigned_editor === uid())) },
    { id: 'schedule', label: 'Scheduler', show: () => can('schedule_view') },
    { id: 'payments', label: 'Payments', show: () => can('payments_view') },
    { id: 'archive', label: 'Archive', show: () => can('projects_view') },
    { id: 'finoggin', label: 'Finoggin', show: () => can('finoggin_view') && S.channels.some((c) => c.extras && c.extras.uploads_tracker) },
    { id: 'settings', label: 'Settings', show: () => isAdmin() },
  ];
  const visibleViews = () => VIEWS.filter((v) => v.show());

  // ------------------------------------------------------------------ boot and sign-in
  function extras() {
    // Offline shell and fast start (the data itself always comes live from Supabase).
    if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
    // On an Android phone's browser (not inside the app), offer the Android app.
    const inApp = /source=app/.test(location.search) || window.matchMedia('(display-mode: standalone)').matches;
    if (CFG.APK_URL && /Android/i.test(navigator.userAgent) && !inApp) ['#apk-link', '#apk-link-signin'].forEach((s) => { const a = $(s); if (a) { a.href = CFG.APK_URL; a.classList.remove('hidden'); } });
  }
  async function boot() {
    extras();
    $('#google-btn').onclick = signIn;
    $('#signout').onclick = signOut;
    $('#ws-select').onchange = (e) => openWorkspace(e.target.value);
    try {
      if (TEST) { S.user = { id: TEST.uid, email: TEST.email }; return afterSignIn(); }
      if (!window.supabase || !CFG.SUPABASE_URL) throw new Error('GlitchGrid couldn’t load. Refresh the page.');
      sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_KEY, { auth: { persistSession: true, detectSessionInUrl: true, flowType: 'pkce' } });
      sb.auth.onAuthStateChange((ev, session) => {
        if (ev === 'SIGNED_OUT') showSignIn();
        if (ev === 'SIGNED_IN' && session && !S.user) { S.user = session.user; afterSignIn(); }
      });
      const { data } = await sb.auth.getSession();
      if (data && data.session) { S.user = data.session.user; await afterSignIn(); }
      else showSignIn();
    } catch (e) { showSignIn(friendly(e)); }
  }
  function showSignIn(err) {
    $('#boot').classList.add('hidden'); $('#app').classList.add('hidden'); $('#signin').classList.remove('hidden');
    const box = $('#signin-err'); box.classList.toggle('hidden', !err); box.textContent = err || '';
  }
  async function signIn() {
    try {
      const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname, queryParams: { prompt: 'select_account' } } });
      if (error) throw error;
    } catch (e) { showSignIn(friendly(e)); }
  }
  async function signOut() { if (sb) await sb.auth.signOut(); location.reload(); }

  async function afterSignIn() {
    $('#signin').classList.add('hidden');
    try {
      const me = await db.list('profiles', { eq: { id: uid() } });
      S.me = me[0] || { id: uid(), email: S.user.email };
      S.profiles[uid()] = S.me;
      S.workspaces = await db.list('workspaces', { order: [['created_at', true]] });
      $('#me-name').textContent = S.me.display_name || S.me.email;
      $('#boot').classList.add('hidden');
      if (!S.workspaces.length) return noWorkspace();
      $('#app').classList.remove('hidden');
      const saved = localStorage.getItem('gg.ws');
      await openWorkspace((S.workspaces.find((w) => w.id === saved) || S.workspaces[0]).id);
    } catch (e) { showSignIn(friendly(e)); }
  }
  function noWorkspace() {
    $('#signin').classList.remove('hidden');
    $('#signin-text').innerHTML = `You're signed in as <b>${esc(S.user.email)}</b>, but you haven't been added to a workspace yet. Ask the person who runs your workspace to invite this email.`;
    $('#google-btn').textContent = 'Sign out'; $('#google-btn').onclick = signOut;
  }

  async function openWorkspace(id) {
    S.ws = S.workspaces.find((w) => w.id === id);
    localStorage.setItem('gg.ws', id);
    $('#ws-select').innerHTML = S.workspaces.map((w) => `<option value="${esc(w.id)}" ${w.id === id ? 'selected' : ''}>${esc(w.name)}</option>`).join('');
    $('#main').innerHTML = '<div class="loading"><div class="spinner"></div></div>';
    try {
      S.access = await db.rpc('my_access', { ws: id });
      S.channel = localStorage.getItem('gg.ch.' + id) || 'all';
      await loadAll();
      if (S.channel !== 'all' && !S.channels.some((c) => c.id === S.channel)) S.channel = 'all';
      const views = visibleViews();
      const want = localStorage.getItem('gg.view');
      S.view = views.some((v) => v.id === want) ? want : (views[0] ? views[0].id : null);
      renderNav(); render(); subscribe();
    } catch (e) { fail(e); }
  }

  async function loadAll() {
    const ws = S.ws.id;
    const [channels, members] = await Promise.all([
      db.list('channels', { eq: { workspace_id: ws, archived: false }, order: [['sort', true], ['name', true]] }),
      db.list('workspace_members', { eq: { workspace_id: ws } }),
    ]);
    S.channels = channels; S.members = members;
    const ids = Array.from(new Set(members.map((m) => m.user_id).concat([uid()])));
    const profs = await db.list('profiles', { in: { id: ids } });
    const owners = await db.list('profiles', { eq: { is_app_owner: true } }).catch(() => []);
    profs.concat(owners).forEach((p) => { S.profiles[p.id] = p; });
    await loadWork();
  }
  async function loadWork() {
    const ws = S.ws.id;
    const tasks = [];
    tasks.push(can('ideas_view') ? db.list('ideas', { eq: { workspace_id: ws }, order: [['position', false]] }) : Promise.resolve([]));
    tasks.push(db.list('projects', { eq: { workspace_id: ws, archived: false }, order: [['code', true]] }));
    const [ideas, projects] = await Promise.all(tasks);
    S.ideas = ideas; S.projects = projects;
    S.votes = ideas.length ? await db.list('idea_votes', { in: { idea_id: ideas.map((i) => i.id) } }) : [];
  }

  let refreshTimer = null;
  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => { try { await loadWork(); if (!S.modalOpen) { renderNav(); render(); } } catch (e) { console.warn(e); } }, 400);
  }
  async function refresh() { await loadWork(); renderNav(); render(); }
  function subscribe() {
    if (!sb) return;
    try {
      if (S.rt) sb.removeChannel(S.rt);
      const f = 'workspace_id=eq.' + S.ws.id;
      S.rt = sb.channel('ws-' + S.ws.id)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'ideas', filter: f }, scheduleRefresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'projects', filter: f }, scheduleRefresh)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'idea_votes' }, scheduleRefresh)
        .subscribe();
    } catch (e) { console.warn('live updates unavailable', e); }
  }

  // ------------------------------------------------------------------ shell
  function badge(id) {
    if (id === 'editing') return S.projects.filter((p) => p.edit_status === 'pending_review').length;
    if (id === 'myedits') return S.projects.filter((p) => p.assigned_editor === uid() && ['not_started', 'adjustments'].includes(p.edit_status)).length;
    return 0;
  }
  function renderNav() {
    const views = visibleViews();
    const btn = (v) => { const n = badge(v.id); return `<button data-view="${v.id}" class="${S.view === v.id ? 'active' : ''}">${svg(v.id)}<span>${esc(v.label)}</span>${n ? `<span class="dot">${n}</span>` : ''}</button>`; };
    $('#nav').innerHTML = views.map(btn).join('');
    const bottom = views.length > 5 ? views.slice(0, 4) : views;
    $('#bottomnav').innerHTML = bottom.map(btn).join('') + (views.length > 5 ? `<button data-more="1" class="${bottom.some((v) => v.id === S.view) ? '' : 'active'}">${svg('more')}<span>More</span></button>` : '');
    $$('[data-view]').forEach((b) => { b.onclick = () => go(b.dataset.view); });
    const more = $('[data-more]'); if (more) more.onclick = () => {
      const rest = views.slice(4);
      const m = modal({ title: 'More', narrow: true, body: `<div class="stage-list">${rest.map((v) => `<button data-go="${v.id}">${svg(v.id)} ${esc(v.label)}</button>`).join('')}</div>` });
      $$('[data-go]', m.root).forEach((b) => { b.onclick = () => { m.close(); go(b.dataset.go); }; });
    };
  }
  function go(view) { S.view = view; localStorage.setItem('gg.view', view); renderNav(); render(); window.scrollTo(0, 0); }

  function topbar(title, right) { return `<div class="topbar"><h1>${esc(title)}</h1>${right || ''}</div>`; }
  function chanBar(withAll) {
    const list = (withAll === false ? [] : [{ id: 'all', name: 'All', color: null }]).concat(S.channels);
    if (S.channels.length < 2 && withAll !== false) return '';
    return `<div class="chan-bar" role="group" aria-label="Channel">${list.map((c) => `<button class="pill ${S.channel === c.id ? 'active' : ''}" data-chan="${esc(c.id)}">${c.color ? `<span class="sw" style="background:${esc(c.color)}"></span>` : ''}${esc(c.name)}</button>`).join('')}</div>`;
  }
  function bindChanBar(root) {
    $$('[data-chan]', root).forEach((b) => { b.onclick = () => { S.channel = b.dataset.chan; localStorage.setItem('gg.ch.' + S.ws.id, S.channel); render(); }; });
  }

  function render() {
    const main = $('#main');
    if (!S.view) { main.innerHTML = topbar(S.ws.name) + '<div class="empty">There is nothing here for your role yet.</div>'; return; }
    const fn = { ideation: viewIdeation, pipeline: viewPipeline, editing: viewEditing, myedits: viewMyEdits, schedule: viewSchedule, payments: viewPayments, archive: viewArchive, finoggin: viewFinoggin, settings: viewSettings }[S.view];
    try { Promise.resolve(fn(main)).catch(fail); } catch (e) { fail(e); }
  }

  // ------------------------------------------------------------------ modal
  function modal(o) {
    const ov = document.createElement('div');
    ov.className = 'overlay';
    ov.innerHTML = `<div class="modal ${o.wide ? 'wide' : ''} ${o.narrow ? 'narrow' : ''}" role="dialog" aria-modal="true" aria-label="${esc(o.title)}">
      <div class="modal-head"><h2>${esc(o.title)}</h2>${o.head || ''}<button class="btn icon ghost" data-close aria-label="Close">${svg('x')}</button></div>
      <div class="modal-body">${o.body || ''}</div>${o.foot ? `<div class="modal-foot">${o.foot}</div>` : ''}</div>`;
    document.body.appendChild(ov);
    S.modalOpen = true;
    const close = () => { ov.remove(); S.modalOpen = !!$('.overlay'); if (!S.modalOpen) { renderNav(); render(); } if (o.onClose) o.onClose(); };
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
    $('[data-close]', ov).onclick = close;
    const first = $('input, textarea, select', $('.modal-body', ov)); if (first && o.focus) first.focus();
    return { root: ov, close, body: $('.modal-body', ov) };
  }
  function confirmBox(title, text, okLabel, danger) {
    return new Promise((res) => {
      const m = modal({ title, narrow: true, body: `<p style="margin:0">${esc(text)}</p>`, foot: `<button class="btn" data-no>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" data-yes>${esc(okLabel)}</button>`, onClose: () => res(false) });
      $('[data-no]', m.root).onclick = () => m.close();
      $('[data-yes]', m.root).onclick = () => { m.root.remove(); S.modalOpen = !!$('.overlay'); res(true); };
    });
  }
  async function busy(btn, fn) {
    const old = btn ? btn.innerHTML : null;
    if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    try { return await fn(); } catch (e) { fail(e); return undefined; } finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = old; } }
  }
  const sel = (opts, cur) => opts.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(cur == null ? '' : cur) ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const memberOptions = (cur, blank) => [['', blank || 'Unassigned']].concat(
    S.members.slice().sort((a, b) => (a.role === 'editor' ? -1 : 1) - (b.role === 'editor' ? -1 : 1)).map((m) => [m.user_id, name(m.user_id) + ' · ' + (ROLE_LABEL[m.role] || m.role)]));

  // ------------------------------------------------------------------ ideation
  function viewIdeation(main) {
    const ideas = S.ideas.filter((i) => i.board_column !== 'sent' && inChannel(i));
    const votesOf = (id) => S.votes.filter((v) => v.idea_id === id).length;
    const card = (i) => `<button class="tcard" draggable="${can('ideas_move') || i.created_by === uid() ? 'true' : 'false'}" data-idea="${esc(i.id)}">
      <span class="t">${esc(i.title)}</span>
      <span class="chips">${chanChip(i.channel_id)}<span class="chip lg">${esc(i.format)}</span>${stChip(i.approval_status)}</span>
      <span class="foot">${i.created_by ? who(i.created_by, ' ') : '<span></span>'}<span>${i.board_column === 'pending' ? votesOf(i.id) + ' of ' + needVotes() + ' approvals' : (i.project_id ? 'Paused project' : '')}</span></span></button>`;
    const counts = Object.fromEntries(IDEA_COLS.map(([k]) => [k, ideas.filter((i) => i.board_column === k).length]));
    if (!S.ideaColPicked && !counts[S.ideaCol]) { const firstFull = IDEA_COLS.find(([k]) => counts[k]); if (firstFull) S.ideaCol = firstFull[0]; }
    main.innerHTML = topbar('Ideation', can('ideas_create') ? `<button class="btn primary" id="new-idea">${svg('plus')}<span>New idea</span></button>` : '')
      + chanBar()
      + `<div class="coltabs">${IDEA_COLS.map(([k, l]) => `<button class="pill ${S.ideaCol === k ? 'active' : ''}" data-col="${k}">${esc(l)} · ${counts[k]}</button>`).join('')}</div>`
      + `<div class="board-wrap"><div class="board ideas-board">${IDEA_COLS.map(([k, l]) => `<section class="col ${S.ideaCol === k ? 'show' : ''}" data-drop="${k}" aria-label="${esc(l)}">
          <div class="col-head"><h2>${esc(l)}<span class="n">${counts[k]}</span></h2></div>
          ${ideas.filter((i) => i.board_column === k).map(card).join('') || '<div class="faint small" style="padding:6px 4px">Nothing here</div>'}</section>`).join('')}</div></div>`;
    bindChanBar(main);
    $$('[data-col]', main).forEach((b) => { b.onclick = () => { S.ideaCol = b.dataset.col; S.ideaColPicked = true; render(); }; });
    $$('[data-idea]', main).forEach((b) => {
      b.onclick = () => openIdea(b.dataset.idea);
      b.ondragstart = (e) => { e.dataTransfer.setData('text/plain', b.dataset.idea); e.dataTransfer.effectAllowed = 'move'; };
    });
    $$('[data-drop]', main).forEach((col) => {
      col.ondragover = (e) => { e.preventDefault(); col.classList.add('drop'); };
      col.ondragleave = () => col.classList.remove('drop');
      col.ondrop = async (e) => {
        e.preventDefault(); col.classList.remove('drop');
        const id = e.dataTransfer.getData('text/plain'); const to = col.dataset.drop;
        const i = S.ideas.find((x) => x.id === id); if (!i || i.board_column === to) return;
        await moveIdea(i, to);
      };
    });
    const nb = $('#new-idea', main); if (nb) nb.onclick = newIdea;
  }
  async function moveIdea(i, to) {
    try { await db.update('ideas', { id: i.id }, { board_column: to, position: Date.now() / 1000 }); await refresh(); }
    catch (e) { fail(e); }
  }
  function briefFields(brief, editable) {
    brief = brief || {};
    return `<div class="brief">${BRIEF.map(([k, l]) => `<div class="r"><div>${esc(l)}</div><div>${editable ? `<textarea data-brief="${k}" aria-label="${esc(l)}">${esc(brief[k] || '')}</textarea>` : `<div style="padding:10px 12px;white-space:pre-wrap">${esc(brief[k] || '') || '<span class="faint">—</span>'}</div>`}</div></div>`).join('')}</div>`;
  }
  const readBrief = (root) => Object.fromEntries($$('[data-brief]', root).map((t) => [t.dataset.brief, t.value.trim()]));

  function newIdea() {
    const chans = S.channels.filter((c) => !S.access.channel_ids || S.access.channel_ids.includes(c.id));
    const m = modal({
      title: 'New idea', wide: true, focus: true,
      body: `<label class="field"><span>Title</span><input type="text" id="ni-title" placeholder="Minecraft, but…"></label>
        <div class="row2"><label class="field"><span>Channel</span><select id="ni-chan">${sel(chans.map((c) => [c.id, c.name]), S.channel !== 'all' ? S.channel : (chans[0] || {}).id)}</select></label>
        <label class="field"><span>Format</span><select id="ni-format">${sel([['Long', 'Long'], ['Short', 'Short']], 'Long')}</select></label></div>
        <label class="field"><span>Put it in</span><select id="ni-col">${sel([['new', 'New ideas'], ['pending', 'Pending approval']], 'new')}</select></label>
        ${briefFields({}, true)}<div class="err small hidden" id="ni-err" style="color:var(--danger)"></div>`,
      foot: '<button class="btn" data-close2>Cancel</button><button class="btn primary" id="ni-save">Add idea</button>',
    });
    $('[data-close2]', m.root).onclick = m.close;
    $('#ni-save', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const title = $('#ni-title', m.root).value.trim();
      if (!title) { const er = $('#ni-err', m.root); er.textContent = 'Give the idea a title.'; er.classList.remove('hidden'); return; }
      const col = $('#ni-col', m.root).value;
      await db.insert('ideas', { workspace_id: S.ws.id, channel_id: $('#ni-chan', m.root).value, title, format: $('#ni-format', m.root).value,
        board_column: col, approval_status: col === 'pending' ? 'pending' : 'none', brief: readBrief(m.root), created_by: uid(), position: Date.now() / 1000 });
      m.close(); await refresh(); toast('Idea added', 'success');
    });
  }

  const ACTION_TEXT = {
    created: 'created it', approved: 'approved', 'approval withdrawn': 'withdrew their approval', feedback: 'gave feedback',
    'replied to feedback': 'replied to feedback', 'sent to pipeline': 'sent it to the pipeline', 'resumed in pipeline': 'sent it back to the pipeline',
    'moved back to ideation': 'moved it back to ideation', 'handed to editor': 'handed it to the editor', 'editor changed': 'changed the editor',
    in_progress: 'started editing', pending_review: 'submitted it for review', 'approved edit': 'approved the edit', 'requested adjustments': 'requested adjustments',
  };
  const COL_NAME = Object.fromEntries(IDEA_COLS.concat([['sent', 'Pipeline']]));
  function activityText(a) {
    let t = ACTION_TEXT[a.action] || a.action;
    if (a.action === 'moved') t = `moved it to ${COL_NAME[a.detail.to] || a.detail.to}`;
    if (a.action === 'stage') t = `moved it to ${a.detail.to}`;
    if (a.action === 'editor changed' || a.action === 'handed to editor') t += a.detail.editor ? ` (${name(a.detail.editor)})` : '';
    return `${fmtWhen(a.created_at)} · ${esc(a.actor ? name(a.actor) : 'GlitchGrid')} ${esc(t)}`;
  }
  function commentsHtml(list) {
    return list.length ? list.map((c) => `<div class="cmt ${c.kind === 'feedback' ? 'feedback' : ''}">${avatar(c.author)}<div><div class="meta"><b style="color:var(--text)">${esc(name(c.author))}</b> · ${esc(fmtWhen(c.created_at))}${c.kind === 'feedback' ? ' · feedback' : ''}</div><div class="body">${esc(c.body)}</div></div></div>`).join('') : '<div class="faint small">No comments yet.</div>';
  }

  async function openIdea(id) {
    let i = S.ideas.find((x) => x.id === id); if (!i) return;
    const m = modal({ title: i.title, wide: true, body: '<div class="loading"><div class="spinner"></div></div>' });
    const draw = async () => {
      i = S.ideas.find((x) => x.id === id);
      if (!i) { m.close(); return; }
      const [comments, activity] = await Promise.all([
        db.list('comments', { eq: { idea_id: id }, order: [['created_at', true]] }),
        db.list('activity', { eq: { idea_id: id }, order: [['created_at', false]], limit: 30 }),
      ]);
      const votes = S.votes.filter((v) => v.idea_id === id);
      const mine = votes.some((v) => v.user_id === uid());
      const creator = i.created_by === uid();
      const canEdit = can('ideas_move') || creator;
      const need = needVotes();
      const pct = Math.min(100, Math.round((votes.length / need) * 100));
      m.body.innerHTML = `<div class="split"><div class="a">
          ${canEdit ? `<label class="field"><span>Title</span><input type="text" id="i-title" value="${esc(i.title)}"></label>` : ''}
          ${briefFields(i.brief, canEdit)}
          ${canEdit ? '<div class="actions" style="margin:-4px 0 18px"><button class="btn" id="i-save">Save changes</button></div>' : ''}
          <div class="section-label">Comments and feedback</div>
          <div class="comments">${commentsHtml(comments)}</div>
          <label class="field"><span>Add a comment</span><textarea id="i-cmt" rows="2" placeholder="Write a comment"></textarea></label>
          <div class="actions" style="margin-top:0"><button class="btn" id="i-comment">Comment</button>${creator ? '' : '<button class="btn danger" id="i-feedback">Comment as feedback</button>'}</div>
          ${creator ? '' : '<div class="faint small" style="margin-top:6px">Feedback clears the approvals and asks the creator to update the idea.</div>'}
        </div><div class="b">
          <div class="panel"><div class="meta-list">
            <div><span>Status</span>${stChip(i.approval_status)}</div>
            <div><span>Column</span>${canEdit ? `<select id="i-col" style="width:auto">${sel(IDEA_COLS, i.board_column)}</select>` : esc(COL_NAME[i.board_column])}</div>
            <div><span>Channel</span>${canEdit ? `<select id="i-chan" style="width:auto">${sel(S.channels.map((c) => [c.id, c.name]), i.channel_id)}</select>` : chanChip(i.channel_id)}</div>
            <div><span>Format</span>${canEdit ? `<select id="i-format" style="width:auto">${sel([['Long', 'Long'], ['Short', 'Short']], i.format)}</select>` : esc(i.format)}</div>
            <div><span>Created by</span>${i.created_by ? who(i.created_by) : '<span class="faint">Imported</span>'}</div>
            ${i.project_id ? `<div><span>Project</span><span class="pid">${esc((S.projects.find((p) => p.id === i.project_id) || {}).code || 'Paused')}</span></div>` : ''}
          </div></div>
          <div class="panel"><h3 style="justify-content:space-between">Approvals <span class="small">${votes.length} of ${need}</span></h3>
            <div class="bar ${votes.length >= need ? 'full' : ''}"><div style="width:${pct}%"></div></div>
            <div style="display:flex;flex-direction:column;gap:6px;margin:10px 0">${votes.map((v) => `<div class="small">${who(v.user_id)} approved</div>`).join('')}</div>
            ${creator ? '<div class="faint small">You created this idea, so you can\'t approve it.</div>'
              : can('ideas_approve') ? (mine ? '<button class="btn" id="i-unvote">Withdraw approval</button>' : `<button class="btn primary" id="i-vote">${svg('check')} Approve</button>`) : ''}
          </div>
          ${can('projects_edit') ? `<div class="panel"><h3>Pipeline</h3><button class="btn primary" id="i-send" style="width:100%">${i.project_id ? 'Send back to the pipeline' : 'Send to ' + esc(chan(i.channel_id).name) + ' pipeline'}</button>
            <div class="faint small" style="margin-top:8px">${i.project_id ? 'Resumes its paused project under the same code.' : 'Becomes a project at Ready to record, planned for the channel\'s default editor.'}</div></div>` : ''}
          <div class="panel"><h3>Activity</h3><div class="log">${activity.map(activityText).join('<br>') || 'No activity yet.'}</div></div>
          ${(isAdmin() || creator) ? '<button class="btn ghost danger" id="i-del">Delete idea</button>' : ''}
        </div></div>`;
      const b = m.body;
      const on = (sel2, fn) => { const x = $(sel2, b); if (x) x.onclick = (e) => busy(e.currentTarget, fn); };
      on('#i-save', async () => {
        await db.update('ideas', { id }, { title: $('#i-title', b).value.trim() || i.title, brief: readBrief(b) });
        await loadWork(); toast('Saved', 'success'); await draw();
      });
      const colSel = $('#i-col', b); if (colSel) colSel.onchange = async () => { try { await db.update('ideas', { id }, { board_column: colSel.value, position: Date.now() / 1000 }); await loadWork(); await draw(); } catch (e) { fail(e); } };
      const chSel = $('#i-chan', b); if (chSel) chSel.onchange = async () => { try { await db.update('ideas', { id }, { channel_id: chSel.value }); await loadWork(); } catch (e) { fail(e); } };
      const fmSel = $('#i-format', b); if (fmSel) fmSel.onchange = async () => { try { await db.update('ideas', { id }, { format: fmSel.value }); await loadWork(); } catch (e) { fail(e); } };
      const comment = async (kind) => {
        const t = $('#i-cmt', b).value.trim(); if (!t) { toast('Write a comment first.', 'warning'); return; }
        await db.rpc('add_comment', { p_idea: id, p_project: null, p_body: t, p_kind: kind });
        await loadWork(); await draw();
      };
      on('#i-comment', () => comment('comment'));
      on('#i-feedback', () => comment('feedback'));
      on('#i-vote', async () => { await db.rpc('vote_idea', { p_idea: id }); await loadWork(); const now = S.ideas.find((x) => x.id === id); if (now && now.board_column === 'prep' && i.board_column === 'pending') toast('Double approved — moved to Preparation', 'success'); await draw(); });
      on('#i-unvote', async () => { await db.rpc('unvote_idea', { p_idea: id }); await loadWork(); await draw(); });
      on('#i-send', async () => { await db.rpc('send_idea_to_pipeline', { p_idea: id }); await loadWork(); toast('Sent to the pipeline', 'success'); m.close(); });
      on('#i-del', async () => { if (!(await confirmBox('Delete idea?', 'This removes the idea, its comments and approvals.', 'Delete', true))) return; await db.remove('ideas', { id }); await loadWork(); m.close(); });
    };
    draw().catch(fail);
  }

  // ------------------------------------------------------------------ pipeline
  const editorLine = (p) => p.assigned_editor ? who(p.assigned_editor) : p.planned_editor ? `<span class="who">${avatar(p.planned_editor)}Planned: ${esc(name(p.planned_editor))}</span>` : '<span class="faint">Unassigned</span>';
  // The board shows three groups; each card keeps its detailed stage as a tag.
  const GROUPS = [
    { key: 'record', label: 'Ready to record', stages: ['Ready to Record', 'Awaiting Footage'], dropStage: 'Ready to Record' },
    { key: 'production', label: 'In production', stages: ['Ready to Edit', 'Editing', 'QC', 'Revisions'], dropStage: 'Ready to Edit' },
    // An edit approved in QC lands here as Ready to Upload; uploading and scheduling happen from Completed.
    { key: 'done', label: 'Completed', stages: ['Ready to Upload', 'Scheduled', 'Completed'], dropStage: 'Ready to Upload' },
  ];
  const stageChip = (st) => `<span class="chip stage-chip">${esc(st)}</span>`;
  function viewPipeline(main) {
    const all = S.projects.filter((p) => inChannel(p) && !p.parent_id);
    const active = all.filter((p) => !p.paused);
    const paused = all.filter((p) => p.paused);
    const shorts = (p) => S.projects.filter((x) => x.parent_id === p.id).length;
    const order = (a, b) => STAGES.indexOf(a.stage) - STAGES.indexOf(b.stage) || a.code.localeCompare(b.code, undefined, { numeric: true });
    const card = (p) => `<button class="tcard ${p.paused ? 'paused' : ''}" draggable="${can('projects_edit') && !p.paused ? 'true' : 'false'}" data-proj="${esc(p.id)}">
      <span class="foot" style="color:inherit"><span class="pid">${esc(p.code)}</span>${stageChip(p.stage)}</span><span class="t">${esc(p.title)}</span>
      <span class="chips">${S.channel === 'all' ? chanChip(p.channel_id) : ''}<span class="chip lg">${esc(p.format)}</span>${shorts(p) ? `<span class="chip lg">+${shorts(p)} Short${shorts(p) > 1 ? 's' : ''}</span>` : ''}${esChip(p.edit_status)}</span>
      <span class="foot">${editorLine(p)}</span></button>`;
    const title = S.channel === 'all' ? 'Pipeline' : chan(S.channel).name + ' pipeline';
    main.innerHTML = topbar(title) + chanBar()
      + `<div class="seg" style="margin-bottom:14px"><button class="${S.pipeTab === 'board' ? 'active' : ''}" data-tab="board">Board</button><button class="${S.pipeTab === 'paused' ? 'active' : ''}" data-tab="paused">Paused · ${paused.length}</button></div>`
      + (S.pipeTab === 'paused'
        ? `<div class="notice">Paused projects were moved back to ideation. They keep their code and folder, and come back here when they're sent to the pipeline again.</div><div class="list">${paused.map((p) => `<button class="item" data-proj="${esc(p.id)}" style="text-align:left;color:inherit;font:inherit"><div class="main"><div class="title"><span class="pid">${esc(p.code)}</span> ${esc(p.title)}</div><div class="sub">${chanChip(p.channel_id)} In ideation: ${esc(COL_NAME[(S.ideas.find((i) => i.id === p.idea_id) || {}).board_column] || '—')}</div></div></button>`).join('') || '<div class="empty">No paused projects.</div>'}</div>`
        : `<div class="coltabs">${GROUPS.map((g) => `<button class="pill ${S.pipeCol === g.key ? 'active' : ''}" data-pcol="${g.key}">${esc(g.label)} · ${active.filter((p) => g.stages.includes(p.stage)).length}</button>`).join('')}</div>
          <div class="board-wrap"><div class="board ideas-board pipe3">${GROUPS.map((g) => { const items = active.filter((p) => g.stages.includes(p.stage)).sort(order); return `<section class="col ${S.pipeCol === g.key ? 'show' : ''}" data-drop="${g.key}" aria-label="${esc(g.label)}"><div class="col-head"><h2>${esc(g.label)}<span class="n">${items.length}</span></h2></div>${items.map(card).join('') || '<div class="faint small" style="padding:6px 4px">Nothing here</div>'}</section>`; }).join('')}</div></div>`);
    bindChanBar(main);
    $$('[data-tab]', main).forEach((b) => { b.onclick = () => { S.pipeTab = b.dataset.tab; render(); }; });
    $$('[data-pcol]', main).forEach((b) => { b.onclick = () => { S.pipeCol = b.dataset.pcol; render(); }; });
    $$('[data-proj]', main).forEach((b) => {
      b.onclick = () => openProject(b.dataset.proj);
      b.ondragstart = (e) => { e.dataTransfer.setData('text/plain', b.dataset.proj); };
    });
    $$('[data-drop]', main).forEach((col) => {
      col.ondragover = (e) => { e.preventDefault(); col.classList.add('drop'); };
      col.ondragleave = () => col.classList.remove('drop');
      col.ondrop = async (e) => {
        e.preventDefault(); col.classList.remove('drop');
        const p = S.projects.find((x) => x.id === e.dataTransfer.getData('text/plain'));
        const g = GROUPS.find((x) => x.key === col.dataset.drop);
        if (!p || !g || g.stages.includes(p.stage)) return;   // moving within a group: change the stage in the project
        try {
          await db.rpc('set_project_stage', { p_project: p.id, p_stage: g.dropStage });
          if (g.key === 'production' && PRE_EDIT.includes(p.stage)) toast(p.planned_editor ? 'Handed to ' + name(p.planned_editor) : 'Ready to edit — no editor planned yet', p.planned_editor ? 'success' : 'warning');
          await refresh();
        } catch (er) { fail(er); }
      };
    });
  }

  async function openProject(id) {
    let p = S.projects.find((x) => x.id === id); if (!p) return;
    const m = modal({ title: p.code + ' · ' + p.title, wide: true, body: '<div class="loading"><div class="spinner"></div></div>' });
    const draw = async () => {
      p = S.projects.find((x) => x.id === id);
      if (!p) { m.close(); return; }
      const [comments, activity, adjustments] = await Promise.all([
        db.list('comments', { eq: { project_id: id }, order: [['created_at', true]] }),
        db.list('activity', { eq: { project_id: id }, order: [['created_at', false]], limit: 30 }),
        db.list('adjustments', { eq: { project_id: id }, order: [['round', false], ['created_at', true]] }),
      ]);
      const edit = can('projects_edit');
      const isEditor = p.assigned_editor === uid();
      const si = STAGES.indexOf(p.stage);
      const latestRound = adjustments.length ? adjustments[0].round : 0;
      const adj = adjustments.filter((a) => a.round === latestRound);
      const kids = S.projects.filter((x) => x.parent_id === p.id);
      const folder = p.drive_folder_url;
      m.body.innerHTML = `
        ${p.paused ? '<div class="notice">This project is paused while it\'s back in ideation.</div>' : `<ol class="stage-steps">${STAGES.slice(0, 8).map((s, k) => `<li class="${k < si ? 'done' : k === si ? 'cur' : ''}">${esc(s)}</li>`).join('')}</ol>`}
        ${edit && !p.paused && PRE_EDIT.includes(p.stage) ? `<div class="handover"><div><b>Footage recorded?</b><div class="muted small">${p.planned_editor ? 'Marking it ready to edit hands it to ' + esc(name(p.planned_editor)) + ' and adds it to their edits.' : 'No editor is planned yet. Pick one on the right first, or it will wait in Editing as unassigned.'}</div></div><button class="btn primary" id="p-handover">${svg('check')} Mark recorded · ready to edit</button></div>` : ''}
        ${can('review') && p.edit_status === 'pending_review' ? `<div class="handover" style="border-color:var(--attention-border)"><div><b>Ready to review</b><div class="muted small">Submitted ${esc(fmtWhen(p.submitted_at))} by ${esc(name(p.assigned_editor))}</div></div><button class="btn primary" id="p-approve">Approve</button><button class="btn" id="p-adjust">Request adjustments</button></div>` : ''}
        ${adj.length ? `<div class="adj"><h4>Adjustments · round ${latestRound}</h4>${adj.map((a) => `<label><input type="checkbox" data-adj="${esc(a.id)}" ${a.done ? 'checked' : ''} ${isEditor || can('review') ? '' : 'disabled'}> ${esc(a.body)}</label>`).join('')}</div>` : ''}
        <div class="split"><div class="a">
          ${edit ? `<label class="field"><span>Title</span><input type="text" id="p-title" value="${esc(p.title)}"></label>` : ''}
          ${briefFields(p.brief, edit)}
          <label class="field"><span>Notes for the editor</span>${edit ? `<textarea id="p-notes" rows="3" placeholder="What the editor needs to know">${esc(p.editor_notes || '')}</textarea>` : `<div class="note">${esc(p.editor_notes || '—')}</div>`}</label>
          ${edit ? '<div class="actions" style="margin:-4px 0 18px"><button class="btn" id="p-save">Save changes</button></div>' : ''}
          <div class="section-label">Shorts</div>
          <div class="list" style="margin-bottom:10px">${kids.map((k) => `<button class="item" data-kid="${esc(k.id)}" style="text-align:left;color:inherit;font:inherit"><div class="main"><div class="title"><span class="pid">${esc(k.code)}</span> ${esc(k.title)}</div></div>${esChip(k.edit_status)}</button>`).join('') || '<div class="faint small">No Shorts yet.</div>'}</div>
          ${edit ? '<button class="btn small" id="p-addshort">' + svg('plus') + ' Add Short</button>' : ''}
          <div class="section-label">Comments</div>
          <div class="comments">${commentsHtml(comments)}</div>
          <label class="field"><span>Add a comment</span><textarea id="p-cmt" rows="2" placeholder="Write a comment"></textarea></label>
          <button class="btn" id="p-comment">Comment</button>
        </div><div class="b">
          <div class="panel"><div class="meta-list">
            <div><span>Channel</span>${chanChip(p.channel_id)}</div>
            <div><span>Stage</span>${edit && !p.paused ? `<select id="p-stage" style="width:auto">${sel(STAGES.map((s) => [s, s]), p.stage)}</select>` : esc(p.stage)}</div>
            ${p.edit_status ? `<div><span>Edit</span>${esChip(p.edit_status)}</div>` : ''}
            <div><span>Format</span>${esc(p.format)}</div>
            <div><span>Record date</span>${edit ? `<input type="date" id="p-rec" value="${esc(p.record_date || '')}" style="width:auto">` : esc(fmtDate(p.record_date) || '—')}</div>
            <div><span>Edit due</span>${edit ? `<input type="date" id="p-due" value="${esc(p.due_date || '')}" style="width:auto">` : esc(fmtDate(p.due_date) || '—')}</div>
            <div><span>Drive folder</span>${folder ? `<a href="${esc(folder)}" target="_blank" rel="noopener">${svg('folder')} Open</a>` : `<span class="faint">${chan(p.channel_id).extras && chan(p.channel_id).extras.drive_folder_id ? 'Being created…' : 'Not linked'}</span>`}</div>
          </div>${edit ? `<label class="field" style="margin:12px 0 0"><span>Drive folder link</span><input type="text" id="p-folder" value="${esc(folder || '')}" placeholder="https://drive.google.com/…"></label>` : ''}</div>
          <div class="panel"><h3>Editor</h3>
            <div class="small" style="margin-bottom:8px">${editorLine(p)}${!p.assigned_editor && p.planned_editor ? '<div class="faint small" style="margin-top:4px">Not visible to them until it\'s ready to edit.</div>' : ''}</div>
            ${can('editing_manage') ? `<label class="field" style="margin:0"><span>${PRE_EDIT.includes(p.stage) ? 'Planned editor' : 'Editor'}</span><select id="p-editor">${sel(memberOptions(), p.assigned_editor || p.planned_editor || '')}</select></label>` : ''}
          </div>
          ${edit && !p.paused ? `<div class="panel"><h3>Move</h3><label class="field"><span>Move back to ideation</span><select id="p-pausecol">${sel(IDEA_COLS, 'new')}</select></label><button class="btn" id="p-pause" style="width:100%;color:var(--attention);border-color:var(--attention-border)">Move back to ideation</button>
            <div class="faint small" style="margin-top:8px">Keeps ${esc(p.code)}, its editor row and folder, and takes it out of the editor's list.</div>
            ${['Scheduled', 'Completed', 'Ready to Upload'].includes(p.stage) ? '<button class="btn" id="p-archive" style="width:100%;margin-top:10px">Archive project</button>' : ''}</div>` : ''}
          <div class="panel"><h3>Activity</h3><div class="log">${activity.map(activityText).join('<br>') || 'No activity yet.'}</div></div>
        </div></div>`;
      const b = m.body;
      const on = (s, fn) => { const x = $(s, b); if (x) x.onclick = (e) => busy(e.currentTarget, fn); };
      const reload = async () => { await loadWork(); await draw(); };
      on('#p-handover', async () => { await db.rpc('set_project_stage', { p_project: id, p_stage: 'Ready to Edit' }); toast(p.planned_editor ? 'Handed to ' + name(p.planned_editor) : 'Ready to edit', 'success'); await reload(); });
      on('#p-approve', async () => { await db.rpc('review_approve', { p_project: id }); toast('Edit approved', 'success'); await reload(); });
      on('#p-adjust', async () => {
        const mm = modal({ title: 'Request adjustments', narrow: true, focus: true, body: '<label class="field"><span>One adjustment per line</span><textarea id="adj-t" rows="6" placeholder="Trim the intro to under 10 seconds"></textarea></label>', foot: '<button class="btn" data-c>Cancel</button><button class="btn primary" id="adj-go">Send to editor</button>' });
        $('[data-c]', mm.root).onclick = mm.close;
        $('#adj-go', mm.root).onclick = (e) => busy(e.currentTarget, async () => {
          const items = $('#adj-t', mm.root).value.split('\n').map((s) => s.trim()).filter(Boolean);
          if (!items.length) { toast('Add at least one adjustment.', 'warning'); return; }
          await db.rpc('review_request_adjustments', { p_project: id, p_items: items });
          mm.root.remove(); S.modalOpen = true; toast('Adjustments sent', 'success'); await reload();
        });
      });
      $$('[data-adj]', b).forEach((c) => { c.onchange = async () => { try { await db.rpc('toggle_adjustment', { p_adjustment: c.dataset.adj, p_done: c.checked }); } catch (e) { fail(e); c.checked = !c.checked; } }; });
      on('#p-save', async () => {
        await db.update('projects', { id }, { title: $('#p-title', b).value.trim() || p.title, brief: readBrief(b), editor_notes: $('#p-notes', b).value.trim() || null,
          record_date: $('#p-rec', b).value || null, due_date: $('#p-due', b).value || null, drive_folder_url: $('#p-folder', b).value.trim() || null });
        toast('Saved', 'success'); await reload();
      });
      const st = $('#p-stage', b); if (st) st.onchange = async () => { try { await db.rpc('set_project_stage', { p_project: id, p_stage: st.value }); await reload(); } catch (e) { fail(e); } };
      const ed = $('#p-editor', b); if (ed) ed.onchange = async () => { try { await db.rpc('set_project_editor', { p_project: id, p_editor: ed.value || null }); toast('Editor updated', 'success'); await reload(); } catch (e) { fail(e); } };
      on('#p-pause', async () => { await db.rpc('pause_project', { p_project: id, p_column: $('#p-pausecol', b).value }); toast('Moved back to ideation', 'success'); await loadWork(); m.close(); });
      on('#p-archive', async () => { if (!(await confirmBox('Archive ' + p.code + '?', 'It moves to the Archive. You can restore it from there.', 'Archive'))) return; await db.update('projects', { id }, { archived: true, archived_on: today() }); await loadWork(); m.close(); });
      on('#p-comment', async () => { const t = $('#p-cmt', b).value.trim(); if (!t) { toast('Write a comment first.', 'warning'); return; } await db.rpc('add_comment', { p_idea: null, p_project: id, p_body: t, p_kind: 'comment' }); await draw(); });
      on('#p-addshort', async () => {
        const n = kids.length + 1;
        await db.insert('projects', { workspace_id: S.ws.id, channel_id: p.channel_id, code: p.code + '-S' + n, parent_id: p.id, title: p.title + ' · Short ' + n, format: 'Short',
          stage: p.stage, planned_editor: p.planned_editor, assigned_editor: PRE_EDIT.includes(p.stage) ? null : p.assigned_editor,
          edit_status: PRE_EDIT.includes(p.stage) || !p.assigned_editor ? null : 'not_started', created_by: uid() });
        toast('Short added', 'success'); await reload();
      });
      $$('[data-kid]', b).forEach((k) => { k.onclick = () => { m.root.remove(); S.modalOpen = false; openProject(k.dataset.kid); }; });
    };
    draw().catch(fail);
  }

  // ------------------------------------------------------------------ my edits (editor)
  async function viewMyEdits(main) {
    const mine = S.projects.filter((p) => p.assigned_editor === uid() && !p.paused && !PRE_EDIT.includes(p.stage) && inChannel(p));
    const show = mine.filter((p) => S.editsFilter === 'all' || (S.editsFilter === 'active' ? p.edit_status !== 'complete' : p.edit_status === 'complete'));
    const n = (s) => mine.filter((p) => p.edit_status === s).length;
    const myChans = S.channels.filter((c) => mine.some((p) => p.channel_id === c.id));
    main.innerHTML = topbar('My edits') + (myChans.length > 1 ? chanBar() : '')
      + `<div class="stats"><div class="stat"><div class="k">To start</div><div class="v">${n('not_started')}</div></div><div class="stat"><div class="k">In progress</div><div class="v">${n('in_progress')}</div></div><div class="stat"><div class="k">Adjustments</div><div class="v">${n('adjustments')}</div></div><div class="stat"><div class="k">Waiting for review</div><div class="v">${n('pending_review')}</div></div></div>`
      + `<div class="seg" style="margin-bottom:14px">${[['active', 'Active'], ['done', 'Completed'], ['all', 'All']].map(([k, l]) => `<button class="${S.editsFilter === k ? 'active' : ''}" data-f="${k}">${l}</button>`).join('')}</div>`
      + `<div class="edits" id="edits">${show.length ? '<div class="loading"><div class="spinner"></div></div>' : '<div class="empty" style="grid-column:1/-1">Nothing here right now. New edits appear here when they\'re ready for you.</div>'}</div>`;
    bindChanBar(main);
    $$('[data-f]', main).forEach((b) => { b.onclick = () => { S.editsFilter = b.dataset.f; render(); }; });
    if (!show.length) return;
    let adj = [];
    try { adj = await db.list('adjustments', { in: { project_id: show.map((p) => p.id) }, order: [['round', false], ['created_at', true]] }); } catch (e) { console.warn(e); }
    const box = $('#edits', main); if (!box) return;
    const btnFor = (p) => ({ not_started: `<button class="btn primary" data-act="in_progress" data-id="${p.id}">Start editing</button>`,
      in_progress: `<button class="btn primary" data-act="pending_review" data-id="${p.id}">Submit for review</button>`,
      adjustments: `<button class="btn primary" data-act="pending_review" data-id="${p.id}">Resubmit for review</button>`,
      pending_review: '<span class="muted small">Waiting for review</span>', complete: '<span class="small" style="color:var(--success)">Approved</span>' }[p.edit_status] || '');
    box.innerHTML = show.map((p) => {
      const mineAdj = adj.filter((a) => a.project_id === p.id);
      const r = mineAdj.length ? mineAdj[0].round : 0;
      const cur = mineAdj.filter((a) => a.round === r);
      return `<div class="ecard"><div class="top"><div><div class="pid">${esc(p.code)}</div><div class="t">${esc(p.title)}</div></div>${esChip(p.edit_status)}</div>
        <div class="chips" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><span class="chip lg">${esc(p.format)}</span>${chanChip(p.channel_id)}${p.due_date ? `<span class="muted small">Due ${esc(fmtDate(p.due_date))}</span>` : ''}</div>
        ${p.edit_status === 'adjustments' && cur.length ? `<div class="adj" style="margin:0"><h4>Adjustments</h4>${cur.map((a) => `<label><input type="checkbox" data-adj="${esc(a.id)}" ${a.done ? 'checked' : ''}> ${esc(a.body)}</label>`).join('')}</div>` : ''}
        ${p.editor_notes ? `<div class="note"><span class="muted">Notes · </span>${esc(p.editor_notes)}</div>` : ''}
        <div class="acts">${p.drive_folder_url ? `<a class="btn" href="${esc(p.drive_folder_url)}" target="_blank" rel="noopener">${svg('folder')} Drive folder</a>` : ''}<button class="btn" data-open="${p.id}">Details</button><span class="grow"></span>${btnFor(p)}</div></div>`;
    }).join('');
    $$('[data-act]', box).forEach((b) => { b.onclick = (e) => busy(e.currentTarget, async () => { await db.rpc('editor_set_status', { p_project: b.dataset.id, p_status: b.dataset.act }); toast(b.dataset.act === 'in_progress' ? 'Started' : 'Submitted for review', 'success'); await refresh(); }); });
    $$('[data-adj]', box).forEach((c) => { c.onchange = async () => { try { await db.rpc('toggle_adjustment', { p_adjustment: c.dataset.adj, p_done: c.checked }); } catch (e) { fail(e); c.checked = !c.checked; } }; });
    $$('[data-open]', box).forEach((b) => { b.onclick = () => openProject(b.dataset.open); });
  }

  // ------------------------------------------------------------------ editing overview
  function viewEditing(main) {
    const ps = S.projects.filter((p) => inChannel(p) && !p.paused);
    const review = ps.filter((p) => p.edit_status === 'pending_review');
    const unassigned = ps.filter((p) => !PRE_EDIT.includes(p.stage) && !p.assigned_editor && !['Ready to Upload', 'Scheduled', 'Completed'].includes(p.stage));
    const coming = ps.filter((p) => PRE_EDIT.includes(p.stage) && p.planned_editor);
    const editors = Array.from(new Set(ps.filter((p) => p.assigned_editor && p.edit_status && p.edit_status !== 'complete').map((p) => p.assigned_editor)));
    const row = (p, extra) => `<div class="item" style="cursor:default"><div class="main"><div class="title"><span class="pid">${esc(p.code)}</span> ${esc(p.title)}</div><div class="sub">${chanChip(p.channel_id)} ${extra || ''}</div></div>
      <button class="btn small" data-open="${p.id}">Open</button></div>`;
    main.innerHTML = topbar('Editing') + chanBar()
      + `<div class="section-label">Waiting for review · ${review.length}</div><div class="list">${review.map((p) => row(p, `${who(p.assigned_editor)} · submitted ${esc(fmtWhen(p.submitted_at))}`)).join('') || '<div class="empty">Nothing waiting for review.</div>'}</div>`
      + `<div class="split" style="margin-top:6px"><div class="a"><div class="section-label">Editors</div>${editors.map((e) => { const mine = ps.filter((p) => p.assigned_editor === e && p.edit_status !== 'complete'); const c = (s) => mine.filter((p) => p.edit_status === s).length;
          return `<div class="panel"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">${who(e)}<b class="small">${mine.length} active</b></div><div class="muted small">${c('not_started')} to start · ${c('in_progress')} in progress · ${c('adjustments')} adjustments · ${c('pending_review')} in review</div></div>`; }).join('') || '<div class="empty">No editors have active work.</div>'}
        </div><div class="b"><div class="section-label">Ready to edit, no editor · ${unassigned.length}</div><div class="list">${unassigned.map((p) => `<div class="item" style="cursor:default"><div class="main"><div class="title"><span class="pid">${esc(p.code)}</span> ${esc(p.title)}</div><div class="sub">${chanChip(p.channel_id)}</div></div>${can('editing_manage') ? `<select data-assign="${p.id}" style="width:auto" aria-label="Assign editor">${sel(memberOptions(null, 'Assign editor…'), '')}</select>` : ''}</div>`).join('') || '<div class="empty">Every edit has an editor.</div>'}</div>
        <div class="section-label">Coming up · planned, not handed over</div><div class="list">${coming.map((p) => row(p, `${esc(p.stage)} · planned: ${esc(name(p.planned_editor))}`)).join('') || '<div class="faint small">Nothing planned yet.</div>'}</div></div></div>`;
    bindChanBar(main);
    $$('[data-open]', main).forEach((b) => { b.onclick = () => openProject(b.dataset.open); });
    $$('[data-assign]', main).forEach((s) => { s.onchange = async () => { if (!s.value) return; try { await db.rpc('set_project_editor', { p_project: s.dataset.assign, p_editor: s.value }); toast('Editor assigned', 'success'); await refresh(); } catch (e) { fail(e); } }; });
  }

  // ------------------------------------------------------------------ scheduler
  async function viewSchedule(main) {
    main.innerHTML = topbar('Scheduler', can('schedule_edit') ? `<button class="btn primary" id="s-add">${svg('plus')}<span>Add upload</span></button>` : '') + chanBar() + '<div id="s-list"><div class="loading"><div class="spinner"></div></div></div>';
    bindChanBar(main);
    const add = $('#s-add', main); if (add) add.onclick = () => editSchedule(null);
    const rows = (await db.list('schedule_entries', { eq: { workspace_id: S.ws.id }, order: [['upload_date', true]] })).filter((r) => S.channel === 'all' || r.channel_id === S.channel);
    const box = $('#s-list', main); if (!box) return;
    box.innerHTML = rows.length ? `<div class="panel scroll-x" style="padding:0"><table class="table"><thead><tr><th>Date</th><th>Upload</th><th>Type</th><th>Thumbnail</th><th>Status</th></tr></thead><tbody>${rows.map((r) => `<tr data-s="${r.id}" style="cursor:pointer"><td>${esc(fmtDate(r.upload_date) || '—')}</td><td>${r.channel_id ? chanChip(r.channel_id) + ' ' : ''}${esc(r.label)}</td><td>${esc(r.kind)}</td><td>${esc(r.thumbnail_status || '—')}</td><td>${esc(r.upload_status)}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="empty">No uploads scheduled yet.</div>';
    if (can('schedule_edit')) $$('[data-s]', box).forEach((tr) => { tr.onclick = () => editSchedule(rows.find((r) => r.id === tr.dataset.s)); });
  }
  function editSchedule(r) {
    r = r || { label: '', kind: 'Video', upload_status: 'Not Uploaded', channel_id: S.channel !== 'all' ? S.channel : null };
    const projs = S.projects.filter((p) => !p.paused);
    const m = modal({ title: r.id ? 'Edit upload' : 'Add upload', narrow: true,
      body: `<label class="field"><span>Project (optional)</span><select id="se-proj">${sel([['', 'None']].concat(projs.map((p) => [p.id, p.code + ' · ' + p.title])), r.project_id || '')}</select></label>
        <label class="field"><span>Label</span><input type="text" id="se-label" value="${esc(r.label)}"></label>
        <div class="row2"><label class="field"><span>Type</span><select id="se-kind">${sel([['Video', 'Video'], ['Short', 'Short']], r.kind)}</select></label><label class="field"><span>Date</span><input type="date" id="se-date" value="${esc(r.upload_date || '')}"></label></div>
        <div class="row2"><label class="field"><span>Thumbnail</span><input type="text" id="se-thumb" value="${esc(r.thumbnail_status || '')}" placeholder="Done"></label><label class="field"><span>Status</span><select id="se-status">${sel([['Not Uploaded', 'Not uploaded'], ['Scheduled', 'Scheduled'], ['Uploaded', 'Uploaded']], r.upload_status)}</select></label></div>
        <label class="field"><span>Channel</span><select id="se-chan">${sel([['', '—']].concat(S.channels.map((c) => [c.id, c.name])), r.channel_id || '')}</select></label>`,
      foot: `${r.id ? '<button class="btn danger" id="se-del">Delete</button><span class="grow"></span>' : ''}<button class="btn primary" id="se-save">Save</button>` });
    $('#se-proj', m.root).onchange = (e) => { const p = projs.find((x) => x.id === e.target.value); if (p) { $('#se-label', m.root).value = p.code + ' · ' + p.title; $('#se-chan', m.root).value = p.channel_id; $('#se-kind', m.root).value = p.format === 'Short' ? 'Short' : 'Video'; } };
    $('#se-save', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const row = { project_id: $('#se-proj', m.root).value || null, label: $('#se-label', m.root).value.trim() || 'Upload', kind: $('#se-kind', m.root).value, upload_date: $('#se-date', m.root).value || null,
        thumbnail_status: $('#se-thumb', m.root).value.trim() || null, upload_status: $('#se-status', m.root).value, channel_id: $('#se-chan', m.root).value || null };
      if (r.id) await db.update('schedule_entries', { id: r.id }, row); else await db.insert('schedule_entries', Object.assign({ workspace_id: S.ws.id }, row));
      m.close();
    });
    const del = $('#se-del', m.root); if (del) del.onclick = (e) => busy(e.currentTarget, async () => { await db.remove('schedule_entries', { id: r.id }); m.close(); });
  }

  // ------------------------------------------------------------------ payments
  async function viewPayments(main) {
    main.innerHTML = topbar('Payments', can('payments_edit') ? `<button class="btn primary" id="pay-add">${svg('plus')}<span>Add payment</span></button>` : '') + '<div id="pay"><div class="loading"><div class="spinner"></div></div></div>';
    const add = $('#pay-add', main); if (add) add.onclick = () => editPayment(null);
    const rows = await db.list('payments', { eq: { workspace_id: S.ws.id }, order: [['sort', false]] });
    const box = $('#pay', main); if (!box) return;
    const total = rows.reduce((s, r) => s + Number(r.gbp_amount || 0), 0);
    const year = new Date().getFullYear();
    const thisYear = rows.filter((r) => r.paid_on && r.paid_on.startsWith(String(year))).reduce((s, r) => s + Number(r.gbp_amount || 0), 0);
    box.innerHTML = `<div class="stats" style="grid-template-columns:repeat(3,minmax(0,1fr))"><div class="stat"><div class="k">Paid in total</div><div class="v">${money(total)}</div></div><div class="stat"><div class="k">Paid in ${year}</div><div class="v">${money(thisYear)}</div></div><div class="stat"><div class="k">Payments</div><div class="v">${rows.length}</div></div></div>
      <div class="panel scroll-x" style="padding:0"><table class="table"><thead><tr><th>Period</th><th class="num">Projects</th><th class="num">Invoice</th><th class="num">GBP</th><th>Status</th><th>Paid on</th><th>Reference</th><th>Notes</th></tr></thead><tbody>
      ${rows.map((r) => `<tr data-pay="${r.id}" style="${can('payments_edit') ? 'cursor:pointer' : ''}"><td><b>${esc(r.period)}</b></td><td class="num">${esc(r.project_count ?? '')}</td><td class="num">${r.invoice_total != null ? esc((r.invoice_currency === 'USD' ? '$' : '£') + Number(r.invoice_total).toFixed(2)) : ''}</td><td class="num">${r.gbp_amount != null ? money(r.gbp_amount) : ''}</td><td>${esc(r.status)}</td><td>${esc(fmtDate(r.paid_on))}</td><td class="small">${esc(r.reference || '')}</td><td class="small muted">${esc(r.notes || '')}</td></tr>`).join('') || '<tr><td colspan="8" class="faint">No payments yet.</td></tr>'}</tbody></table></div>`;
    if (can('payments_edit')) $$('[data-pay]', box).forEach((tr) => { tr.onclick = () => editPayment(rows.find((r) => r.id === tr.dataset.pay)); });
  }
  function editPayment(r) {
    r = r || { period: '', status: 'Pending', invoice_currency: 'GBP' };
    const m = modal({ title: r.id ? 'Edit payment' : 'Add payment', narrow: true,
      body: `<div class="row2"><label class="field"><span>Period</span><input type="text" id="py-period" value="${esc(r.period)}" placeholder="Dec-26"></label><label class="field"><span>Projects</span><input type="number" id="py-count" value="${esc(r.project_count ?? '')}"></label></div>
        <div class="row2"><label class="field"><span>Invoice total</span><input type="number" step="0.01" id="py-total" value="${esc(r.invoice_total ?? '')}"></label><label class="field"><span>Currency</span><select id="py-cur">${sel([['GBP', 'GBP'], ['USD', 'USD']], r.invoice_currency || 'GBP')}</select></label></div>
        <div class="row2"><label class="field"><span>Amount in GBP</span><input type="number" step="0.01" id="py-gbp" value="${esc(r.gbp_amount ?? '')}"></label><label class="field"><span>Status</span><select id="py-status">${sel([['Pending', 'Pending'], ['Invoiced', 'Invoiced'], ['Completed', 'Completed']], r.status)}</select></label></div>
        <div class="row2"><label class="field"><span>Paid on</span><input type="date" id="py-paid" value="${esc(r.paid_on || '')}"></label><label class="field"><span>Reference</span><input type="text" id="py-ref" value="${esc(r.reference || '')}"></label></div>
        <label class="field"><span>Notes</span><textarea id="py-notes" rows="2">${esc(r.notes || '')}</textarea></label>`,
      foot: `${r.id ? '<button class="btn danger" id="py-del">Delete</button><span class="grow"></span>' : ''}<button class="btn primary" id="py-save">Save</button>` });
    const num = (s) => { const v = $(s, m.root).value; return v === '' ? null : Number(v); };
    $('#py-save', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const row = { period: $('#py-period', m.root).value.trim() || 'Payment', project_count: num('#py-count'), invoice_total: num('#py-total'), invoice_currency: $('#py-cur', m.root).value,
        gbp_amount: num('#py-gbp'), status: $('#py-status', m.root).value, paid_on: $('#py-paid', m.root).value || null, reference: $('#py-ref', m.root).value.trim() || null, notes: $('#py-notes', m.root).value.trim() || null };
      if (r.id) await db.update('payments', { id: r.id }, row);
      else { const all = await db.list('payments', { eq: { workspace_id: S.ws.id } }); await db.insert('payments', Object.assign({ workspace_id: S.ws.id, sort: all.reduce((s, x) => Math.max(s, x.sort), -1) + 1 }, row)); }
      m.close();
    });
    const del = $('#py-del', m.root); if (del) del.onclick = (e) => busy(e.currentTarget, async () => { if (!(await confirmBox('Delete payment?', 'This removes the payment record.', 'Delete', true))) return; await db.remove('payments', { id: r.id }); m.close(); });
  }

  // ------------------------------------------------------------------ archive
  async function viewArchive(main) {
    main.innerHTML = topbar('Archive') + chanBar() + '<div id="arc"><div class="loading"><div class="spinner"></div></div></div>';
    bindChanBar(main);
    const rows = (await db.list('projects', { eq: { workspace_id: S.ws.id, archived: true }, order: [['code', false]] })).filter(inChannel);
    const box = $('#arc', main); if (!box) return;
    box.innerHTML = rows.length ? `<div class="panel scroll-x" style="padding:0"><table class="table"><thead><tr><th>Project</th><th>Completed</th><th>Uploaded</th><th>Payment</th><th class="num">Due</th></tr></thead><tbody>${rows.map((p) => `<tr data-arc="${p.id}" style="cursor:pointer"><td><span class="pid">${esc(p.code)}</span> ${esc(p.title)}</td><td>${esc(fmtDate(p.date_completed))}</td><td>${esc(fmtDate(p.main_upload_date))}</td><td>${esc(p.payment_month || '')}</td><td class="num">${p.amount_due != null ? money(p.amount_due) : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Nothing archived yet.</div>';
    $$('[data-arc]', box).forEach((tr) => { tr.onclick = () => {
      const p = rows.find((x) => x.id === tr.dataset.arc);
      const m = modal({ title: p.code + ' · ' + p.title, body: `<dl class="kv">
        <dt>Channel</dt><dd>${chanChip(p.channel_id)}</dd><dt>Description</dt><dd>${esc(p.description || (p.brief || {}).idea || '—')}</dd><dt>Goal</dt><dd>${esc(p.goal || '—')}</dd>
        <dt>Recorded</dt><dd>${esc(fmtDate(p.record_date) || '—')}</dd><dt>Completed</dt><dd>${esc(fmtDate(p.date_completed) || '—')}</dd>
        <dt>Main upload</dt><dd>${esc(fmtDate(p.main_upload_date) || '—')}</dd><dt>Final upload</dt><dd>${esc(fmtDate(p.final_upload_date) || '—')}</dd>
        <dt>Shorts</dt><dd>${esc(p.shorts_planned ?? '—')}</dd><dt>Payment</dt><dd>${esc(p.payment_month || '—')} ${p.amount_due != null ? '· ' + money(p.amount_due) : ''}</dd>
        <dt>Archived</dt><dd>${esc(fmtDate(p.archived_on) || '—')}</dd>${p.youtube_url ? `<dt>YouTube</dt><dd><a href="${esc(p.youtube_url)}" target="_blank" rel="noopener">${esc(p.youtube_url)}</a></dd>` : ''}</dl>`,
        foot: can('projects_edit') ? '<button class="btn" id="a-restore">Restore to pipeline</button>' : '' });
      const rb = $('#a-restore', m.root); if (rb) rb.onclick = (e) => busy(e.currentTarget, async () => { await db.update('projects', { id: p.id }, { archived: false, archived_on: null }); await loadWork(); toast('Restored', 'success'); m.close(); });
    }; });
  }

  // ------------------------------------------------------------------ Finoggin uploads tracker
  async function viewFinoggin(main) {
    main.innerHTML = topbar('Finoggin uploads') + '<div id="fin"><div class="loading"><div class="spinner"></div></div></div>';
    const [rows, settingsRows] = await Promise.all([
      db.list('finoggin_uploads', { eq: { workspace_id: S.ws.id }, order: [['live_date', false]] }),
      db.list('finoggin_settings', { eq: { workspace_id: S.ws.id } }),
    ]);
    const st = (settingsRows[0] || {}).settings || {};
    const months = Array.from(new Set(rows.map((r) => r.month).filter(Boolean))).sort().reverse();
    if (!S.finMonth || !months.includes(S.finMonth)) S.finMonth = months[0] || today().slice(0, 7);
    const list = rows.filter((r) => r.month === S.finMonth);
    const counted = list.filter((r) => r.status === 'Counted');
    const vids = counted.filter((r) => r.kind === 'Video').length, shorts = counted.filter((r) => r.kind === 'Short').length;
    const sum = counted.reduce((s, r) => s + Number(r.amount || 0), 0);
    const label = (m) => new Date(m + '-01T12:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    const box = $('#fin', main); if (!box) return;
    box.innerHTML = `<div class="toolbar"><select id="fin-month" style="width:auto">${sel(months.map((m) => [m, label(m)]), S.finMonth)}</select><span class="muted small">${esc(st.channel_handle || '')} · £${esc(st.rate_video ?? 25)} per video, £${esc(st.rate_short ?? 5)} per Short</span></div>
      <div class="stats"><div class="stat"><div class="k">Videos</div><div class="v">${vids}</div></div><div class="stat"><div class="k">Shorts</div><div class="v">${shorts}</div></div><div class="stat"><div class="k">Due</div><div class="v">${money(sum)}</div></div><div class="stat"><div class="k">Removed</div><div class="v">${list.length - counted.length}</div></div></div>
      <div class="notice">New uploads are added from YouTube every hour and matched to their FNG code automatically.</div>
      <div class="panel scroll-x" style="padding:0"><table class="table"><thead><tr><th>Live</th><th>Type</th><th>Title</th><th>Code</th><th class="num">Amount</th><th>Status</th></tr></thead><tbody>${list.map((r) => `<tr><td>${esc(fmtDate(r.live_date))}</td><td>${esc(r.kind)}</td><td>${r.link ? `<a href="${esc(r.link)}" target="_blank" rel="noopener">${esc(r.title)}</a>` : esc(r.title)}</td><td>${can('finoggin_edit') ? `<input type="text" data-code="${esc(r.video_key)}" value="${esc(r.code || '')}" style="width:110px;padding:6px 8px">` : esc(r.code || '—')}</td><td class="num">${money(r.amount)}</td><td>${can('finoggin_edit') ? `<select data-st="${esc(r.video_key)}" style="width:auto;padding:6px 30px 6px 8px">${sel([['Counted', 'Counted'], ['Removed', 'Removed']], r.status)}</select>` : esc(r.status)}</td></tr>`).join('') || '<tr><td colspan="6" class="faint">No uploads this month.</td></tr>'}</tbody></table></div>`;
    $('#fin-month', box).onchange = (e) => { S.finMonth = e.target.value; render(); };
    $$('[data-st]', box).forEach((s) => { s.onchange = async () => { try { await db.update('finoggin_uploads', { workspace_id: S.ws.id, video_key: s.dataset.st }, { status: s.value }); render(); } catch (e) { fail(e); } }; });
    $$('[data-code]', box).forEach((inp) => { inp.onchange = async () => { try { await db.update('finoggin_uploads', { workspace_id: S.ws.id, video_key: inp.dataset.code }, { code: inp.value.trim() || null, code_status: inp.value.trim() ? 'Confirmed' : 'No match' }); toast('Code saved', 'success'); } catch (e) { fail(e); } }; });
  }

  // ------------------------------------------------------------------ settings
  async function viewSettings(main) {
    const tabs = [['workspace', 'Workspace and channels'], ['people', 'People and roles']].concat(S.access.app_owner ? [['workspaces', 'Workspaces']] : []);
    if (!tabs.some(([k]) => k === S.settingsTab)) S.settingsTab = 'workspace';
    main.innerHTML = topbar('Settings') + `<div class="seg" style="margin-bottom:16px;flex-wrap:wrap">${tabs.map(([k, l]) => `<button class="${S.settingsTab === k ? 'active' : ''}" data-st="${k}">${esc(l)}</button>`).join('')}</div><div id="set"></div>`;
    $$('[data-st]', main).forEach((b) => { b.onclick = () => { S.settingsTab = b.dataset.st; render(); }; });
    const box = $('#set', main);
    if (S.settingsTab === 'workspace') return settingsWorkspace(box);
    if (S.settingsTab === 'people') return settingsPeople(box);
    return settingsWorkspaces(box);
  }
  function settingsWorkspace(box) {
    box.innerHTML = `<div class="panel"><h3>Workspace</h3><div class="row2"><label class="field"><span>Name</span><input type="text" id="w-name" value="${esc(S.ws.name)}"></label>
      <label class="field"><span>Approvals needed to move an idea to Preparation</span><select id="w-need">${sel([1, 2, 3, 4].map((n) => [n, n + ' approval' + (n > 1 ? 's' : '')]), S.ws.approvals_needed)}</select></label></div><button class="btn" id="w-save">Save</button></div>
      <div class="topbar" style="margin:22px 0 10px"><h1 style="font-size:17px">Channels</h1><button class="btn primary" id="c-add">${svg('plus')}<span>Add channel</span></button></div>
      <div class="list">${S.channels.map((c) => `<div class="item" style="cursor:default"><span class="dot-sw" style="background:${esc(c.color)}"></span><div class="main"><div class="title">${esc(c.name)} <span class="muted small">· prefix ${esc(c.prefix)}</span></div><div class="sub">Default editor: ${c.default_editor ? esc(name(c.default_editor)) : 'none'} · ${c.extras && c.extras.drive_folder_id ? 'Drive folder set' : 'no Drive folder'}${c.extras && c.extras.uploads_tracker ? ' · uploads tracker' : ''}</div></div><button class="btn small" data-ch="${c.id}">Edit</button></div>`).join('') || '<div class="empty">No channels yet.</div>'}</div>
      <div class="faint small" style="margin-top:10px">Ideas sent to the pipeline get the channel's default editor as their planned editor. It's handed over when the video is marked ready to edit.</div>`;
    $('#w-save', box).onclick = (e) => busy(e.currentTarget, async () => {
      const rows = await db.update('workspaces', { id: S.ws.id }, { name: $('#w-name', box).value.trim() || S.ws.name, approvals_needed: Number($('#w-need', box).value) });
      Object.assign(S.ws, rows[0] || {}); $('#ws-select').innerHTML = S.workspaces.map((w) => `<option value="${esc(w.id)}" ${w.id === S.ws.id ? 'selected' : ''}>${esc(w.name)}</option>`).join(''); toast('Saved', 'success');
    });
    $('#c-add', box).onclick = () => editChannel(null);
    $$('[data-ch]', box).forEach((b) => { b.onclick = () => editChannel(S.channels.find((c) => c.id === b.dataset.ch)); });
  }
  function editChannel(c) {
    c = c || { name: '', prefix: '', color: '#9b8ef7', extras: {} };
    const m = modal({ title: c.id ? 'Edit ' + c.name : 'Add channel', narrow: true,
      body: `<label class="field"><span>Name</span><input type="text" id="ch-name" value="${esc(c.name)}"></label>
        <div class="row2"><label class="field"><span>Project code prefix</span><input type="text" id="ch-prefix" value="${esc(c.prefix)}" placeholder="J"></label><label class="field"><span>Colour</span><input type="color" id="ch-color" value="${esc(c.color)}" style="height:42px;width:100%;padding:4px;background:var(--surface-2);border:1px solid var(--border-strong);border-radius:10px"></label></div>
        <label class="field"><span>Default editor</span><select id="ch-editor">${sel(memberOptions(null, 'No default'), c.default_editor || '')}</select></label>
        <label class="field"><span>Drive folder for this channel's projects</span><input type="text" id="ch-drive" value="${esc(c.extras && c.extras.drive_folder_id ? 'https://drive.google.com/drive/folders/' + c.extras.drive_folder_id : '')}" placeholder="Paste the Drive folder link"></label>
        <div class="faint small" style="margin:-8px 0 14px">New projects get a folder in here automatically, with Footage, Assets, QC and Completed inside.</div>
        <label class="check"><input type="checkbox" id="ch-up" ${c.extras && c.extras.uploads_tracker ? 'checked' : ''}> Uploads tracker (Finoggin-style)</label>`,
      foot: '<button class="btn primary" id="ch-save">Save</button>' });
    $('#ch-save', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const row = { name: $('#ch-name', m.root).value.trim(), prefix: $('#ch-prefix', m.root).value.trim().toUpperCase(), color: $('#ch-color', m.root).value,
        default_editor: $('#ch-editor', m.root).value || null, extras: Object.assign({}, c.extras || {}, { uploads_tracker: $('#ch-up', m.root).checked, drive_folder_id: driveId($('#ch-drive', m.root).value) }) };
      if (!row.name || !row.prefix) { toast('Give the channel a name and a prefix.', 'warning'); return; }
      let chId = c.id;
      if (c.id) await db.update('channels', { id: c.id }, row); else chId = (await db.insert('channels', Object.assign({ workspace_id: S.ws.id, sort: S.channels.length }, row))).id;
      // Projects not yet recorded and with no planned editor pick up the new default.
      if (row.default_editor) {
        const waiting = S.projects.filter((p) => p.channel_id === chId && PRE_EDIT.includes(p.stage) && !p.planned_editor);
        for (const p of waiting) await db.update('projects', { id: p.id }, { planned_editor: row.default_editor });
      }
      await loadAll(); m.close();
    });
  }
  async function settingsPeople(box) {
    const invites = await db.list('invites', { eq: { workspace_id: S.ws.id, accepted_at: null }, order: [['created_at', true]] });
    const chanNames = (ids) => !ids ? 'All channels' : ids.map((i) => chan(i).name).join(', ') || 'No channels';
    box.innerHTML = `<div class="panel scroll-x" style="padding:0"><table class="table"><thead><tr><th>Person</th><th>Role</th><th>Channels</th><th></th></tr></thead><tbody>
      ${S.access.role === 'owner' ? `<tr><td>${who(uid())}<div class="faint small">${esc(S.me.email)}</div></td><td><span class="chip st-pending">Owner</span></td><td>All</td><td class="faint small">You can see every workspace</td></tr>` : ''}
      ${S.members.map((mb) => `<tr><td>${who(mb.user_id)}<div class="faint small">${esc((prof(mb.user_id) || {}).email || '')}</div></td>
        <td><select data-role="${mb.user_id}" style="width:auto" ${mb.user_id === uid() ? 'disabled' : ''}>${sel(['admin', 'production_manager', 'editor', 'member'].map((r) => [r, ROLE_LABEL[r]]), mb.role)}</select></td>
        <td><button class="btn small" data-chs="${mb.user_id}">${esc(chanNames(mb.channel_ids))}</button></td>
        <td>${mb.user_id === uid() ? '' : `<button class="btn small ghost danger" data-rm="${mb.user_id}">Remove</button>`}</td></tr>`).join('')}
      </tbody></table></div>
      ${invites.length ? `<div class="section-label">Invited, not signed in yet</div><div class="list">${invites.map((iv) => `<div class="item" style="cursor:default"><div class="main"><div class="title">${esc(iv.email)}</div><div class="sub">${esc(ROLE_LABEL[iv.role])} · ${esc(chanNames(iv.channel_ids))}</div></div><button class="btn small ghost danger" data-unv="${iv.id}">Cancel invite</button></div>`).join('')}</div>` : ''}
      <div class="panel" style="margin-top:16px"><h3>Invite someone</h3><div class="row2"><label class="field"><span>Google account email</span><input type="email" id="iv-email" placeholder="name@gmail.com"></label>
        <label class="field"><span>Role</span><select id="iv-role">${sel([['editor', 'Editor'], ['production_manager', 'Production manager'], ['member', 'Member'], ['admin', 'Admin']], 'editor')}</select></label></div>
        <div class="field"><span style="display:block;font-size:12px;font-weight:700;color:var(--muted);margin-bottom:6px">Channels</span><label class="check" style="margin-right:14px"><input type="checkbox" id="iv-all" checked> All channels</label>${S.channels.map((c) => `<label class="check" style="margin-right:14px"><input type="checkbox" data-ivc="${c.id}"> ${esc(c.name)}</label>`).join('')}</div>
        <button class="btn primary" id="iv-go">Send invite</button><div class="faint small" style="margin-top:8px">They get access the first time they sign in with this Google account.</div></div>
      <div class="panel"><h3>What each role can do</h3><div class="meta-list"><div><span>Admin</span><span class="small" style="text-align:right">Everything in this workspace, including people and settings</span></div><div><span>Production manager</span><span class="small" style="text-align:right">Ideas, approvals, pipelines, assigning editors and reviewing edits</span></div><div><span>Editor</span><span class="small" style="text-align:right">Only their own edits, once they're ready to edit</span></div><div><span>Member</span><span class="small" style="text-align:right">Create and approve ideas, see projects</span></div></div></div>`;
    $$('[data-role]', box).forEach((s) => { s.onchange = async () => { try { await db.update('workspace_members', { workspace_id: S.ws.id, user_id: s.dataset.role }, { role: s.value }); await loadAll(); toast('Role updated', 'success'); } catch (e) { fail(e); } }; });
    $$('[data-rm]', box).forEach((b) => { b.onclick = async () => { if (!(await confirmBox('Remove ' + name(b.dataset.rm) + '?', 'They lose access to this workspace straight away.', 'Remove', true))) return; try { await db.remove('workspace_members', { workspace_id: S.ws.id, user_id: b.dataset.rm }); await loadAll(); render(); } catch (e) { fail(e); } }; });
    $$('[data-unv]', box).forEach((b) => { b.onclick = async () => { try { await db.remove('invites', { id: b.dataset.unv }); render(); } catch (e) { fail(e); } }; });
    $$('[data-chs]', box).forEach((b) => { b.onclick = () => {
      const mb = S.members.find((x) => x.user_id === b.dataset.chs);
      const m = modal({ title: 'Channels for ' + name(mb.user_id), narrow: true, body: `<label class="check" style="display:flex;margin-bottom:10px"><input type="checkbox" id="mc-all" ${!mb.channel_ids ? 'checked' : ''}> All channels</label>${S.channels.map((c) => `<label class="check" style="display:flex;margin-bottom:10px"><input type="checkbox" data-mc="${c.id}" ${mb.channel_ids && mb.channel_ids.includes(c.id) ? 'checked' : ''}> ${esc(c.name)}</label>`).join('')}`, foot: '<button class="btn primary" id="mc-save">Save</button>' });
      $('#mc-save', m.root).onclick = (e) => busy(e.currentTarget, async () => {
        const ids = $('#mc-all', m.root).checked ? null : $$('[data-mc]', m.root).filter((x) => x.checked).map((x) => x.dataset.mc);
        await db.update('workspace_members', { workspace_id: S.ws.id, user_id: mb.user_id }, { channel_ids: ids }); await loadAll(); m.close();
      });
    }; });
    $('#iv-go', box).onclick = (e) => busy(e.currentTarget, async () => {
      const email = $('#iv-email', box).value.trim();
      if (!/^\S+@\S+\.\S+$/.test(email)) { toast('Enter their Google account email.', 'warning'); return; }
      const ids = $('#iv-all', box).checked ? null : $$('[data-ivc]', box).filter((x) => x.checked).map((x) => x.dataset.ivc);
      await db.rpc('invite_member', { p_ws: S.ws.id, p_email: email, p_role: $('#iv-role', box).value, p_channels: ids });
      await loadAll(); toast('Invite saved for ' + email, 'success'); render();
    });
  }
  async function settingsWorkspaces(box) {
    const all = await db.list('workspaces', { order: [['created_at', true]] });
    box.innerHTML = `<div class="list">${all.map((w) => `<div class="item" style="cursor:default"><div class="main"><div class="title">${esc(w.name)}</div><div class="sub">${w.id === S.ws.id ? 'You\'re in this one' : 'You can open it as the app owner'}</div></div>${w.id === S.ws.id ? '' : `<button class="btn small" data-ow="${w.id}">Open</button>`}</div>`).join('')}</div>
      <div class="panel" style="margin-top:16px"><h3>New workspace</h3><div class="row2"><label class="field"><span>Name</span><input type="text" id="nw-name" placeholder="Production work"></label><label class="field"><span>Admin's Google email</span><input type="email" id="nw-admin" placeholder="name@gmail.com"></label></div>
        <button class="btn primary" id="nw-go">Create workspace</button><div class="faint small" style="margin-top:8px">The admin runs it: they add their own channels and people. You can always open it to help.</div></div>`;
    $$('[data-ow]', box).forEach((b) => { b.onclick = () => openWorkspace(b.dataset.ow); });
    $('#nw-go', box).onclick = (e) => busy(e.currentTarget, async () => {
      const n = $('#nw-name', box).value.trim(); if (!n) { toast('Give the workspace a name.', 'warning'); return; }
      const em = $('#nw-admin', box).value.trim() || null;
      await db.rpc('create_workspace', { p_name: n, p_admin_email: em });
      S.workspaces = await db.list('workspaces', { order: [['created_at', true]] });
      $('#ws-select').innerHTML = S.workspaces.map((w) => `<option value="${esc(w.id)}" ${w.id === S.ws.id ? 'selected' : ''}>${esc(w.name)}</option>`).join('');
      toast('Workspace created', 'success'); render();
    });
  }

  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const c = $$('.overlay [data-close]').pop(); if (c) c.click(); } });
  boot();
})();
