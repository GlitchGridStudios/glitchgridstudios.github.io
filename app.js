/* GlitchGrid Online — web + Android app. Plain JavaScript, no build step. */
(function () {
  'use strict';

  const CFG = window.GG_CONFIG || {};
  const STAGE_COLOURS = {
    'Planning': '#A3ABBD', 'Ready to Record': '#E8C66E', 'Awaiting Footage': '#EDA65C', 'Ready to Edit': '#B9ABFF',
    'Editing': '#93ADFF', 'QC': '#F2B672', 'Revisions': '#F28E80', 'Ready to Upload': '#6FD3A0',
    'Scheduled': '#72C6E8', 'Completed': '#83CF93',
  };
  const STATUS_COLOURS = { 'not started': '#9095A3', 'in progress': '#EDA65C', 'pending review': '#BDB4FF', 'adjustments': '#F08A97', 'complete': '#6FD3A0' };
  const SUMMARY = [
    ['total', 'ALL', null], ['planning', 'PLANNING', ['Planning']], ['recording', 'RECORDING', ['Ready to Record', 'Awaiting Footage']],
    ['editing', 'EDITING', ['Ready to Edit', 'Editing', 'QC', 'Revisions']], ['review', 'NEEDS REVIEW', null], ['upload', 'UPLOADING', ['Ready to Upload', 'Scheduled']],
  ];
  const ICONS = {
    projects: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    ideas: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0 0 12 3z"/>',
    scheduler: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    payments: '<rect x="2" y="6" width="20" height="13" rx="2"/><path d="M2 10h20M6 15h4"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
    finoggin: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9.5v5l4.5-2.5z"/>',
    sync: '<path d="M4 12a8 8 0 0 1 13.7-5.7L20 8M20 4v4h-4M20 12a8 8 0 0 1-13.7 5.7L4 16M4 20v-4h4"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    sheet: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 9h16M4 15h16M10 3v18"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', close: '<path d="M6 6l12 12M18 6L6 18"/>', more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    left: '<path d="M15 6l-6 6 6 6"/>', right: '<path d="M9 6l6 6-6 6"/>', check: '<path d="M5 12l5 5 9-10"/>',
  };
  const svg = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</svg>`;

  const state = {
    token: null, me: null, data: null, view: 'projects', loading: false, lastError: null,
    filter: { search: '', stage: '', card: null }, schedView: 'list', calMonth: null, pending: 0, deepLink: null,
  };

  // ------------------------------------------------------------------ helpers
  const $ = (sel, root) => (root || document).querySelector(sel);
  const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function makeDate(y, m, d) { if (y < 100) y += 2000; if (m < 1 || m > 12 || d < 1 || d > 31) return null; const dt = new Date(y, m - 1, d); return dt.getMonth() === m - 1 ? dt : null; }
  function parseDate(text) {
    text = String(text || '').trim();
    if (!text) return null;
    let m = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if (m) return makeDate(+m[1], +m[2], +m[3]);
    m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/); if (m) return makeDate(+m[3], +m[2], +m[1]) || makeDate(+m[3], +m[1], +m[2]);
    m = text.match(/^(\d{1,2})\s+([A-Za-z]{3,})\s+(\d{4})$/);
    if (m) { const i = MONTHS.findIndex((x) => x.toLowerCase() === m[2].slice(0, 3).toLowerCase()); if (i >= 0) return makeDate(+m[3], i + 1, +m[1]); }
    return null;
  }
  const pad = (n) => ('0' + n).slice(-2);
  const iso = (d) => d ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : '';
  const uk = (d) => d ? `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}` : '';
  const nice = (text) => { const d = parseDate(text); return d ? `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` : (text || ''); };
  const todayIso = () => iso(new Date());
  const parentOf = (uid) => String(uid || '').replace(/-S\d+$/i, '');
  const money = (n) => '£' + (Number(n) || 0).toFixed(2).replace(/\.00$/, '');
  const can = (perm) => !!(state.me && state.me.perms && state.me.perms[perm]);
  const stageBadge = (s) => `<span class="badge" style="--c:${STAGE_COLOURS[s] || '#9095A3'}">${esc(s || '—')}</span>`;
  const statusBadge = (s) => `<span class="badge" style="--c:${STATUS_COLOURS[String(s || '').toLowerCase()] || '#9095A3'}">${esc(s || 'Not Started')}</span>`;

  function toast(msg, kind, ms) {
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), ms || (kind === 'error' ? 6000 : 3000));
  }

  function busy(message) {
    const el = document.createElement('div');
    el.className = 'busy-overlay';
    el.innerHTML = `<div class="box"><div class="spinner"></div><div>${esc(message || 'Working…')}</div></div>`;
    document.body.appendChild(el);
    return () => el.remove();
  }

  // ------------------------------------------------------------------ sign-in
  const TOKEN_KEY = 'gg_id_token';
  function tokenExp(tok) {
    try { return JSON.parse(atob(tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp * 1000; } catch (e) { return 0; }
  }
  function tokenEmail(tok) {
    try { return JSON.parse(atob(tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email; } catch (e) { return ''; }
  }
  function validToken(tok) { return tok && tokenExp(tok) - Date.now() > 60 * 1000; }

  let tokenWaiters = [];
  function onCredential(resp) {
    state.token = resp.credential;
    try { localStorage.setItem(TOKEN_KEY, state.token); localStorage.setItem('gg_hint', tokenEmail(state.token)); } catch (e) { /* ignore */ }
    const waiters = tokenWaiters; tokenWaiters = [];
    waiters.forEach((w) => w.resolve(state.token));
    if (!state.me) start();
  }

  function initGoogle() {
    if (!window.google || !google.accounts || !google.accounts.id) { setTimeout(initGoogle, 150); return; }
    if (!CFG.CLIENT_ID || CFG.CLIENT_ID.indexOf('PASTE_') === 0) { showSignInError('This copy of GlitchGrid has not been set up yet (missing Google client ID in config.js).'); return; }
    let hint = ''; try { hint = localStorage.getItem('gg_hint') || ''; } catch (e) { /* ignore */ }
    google.accounts.id.initialize({
      client_id: CFG.CLIENT_ID, callback: onCredential, auto_select: true, cancel_on_tap_outside: false,
      login_hint: hint || undefined, use_fedcm_for_prompt: true, itp_support: true,
    });
    const btn = $('#gbtn');
    btn.innerHTML = '';
    google.accounts.id.renderButton(btn, { theme: 'filled_black', size: 'large', shape: 'pill', text: 'signin_with', width: 280 });
    if (validToken(state.token)) start();
    else google.accounts.id.prompt();
  }

  /** Get a fresh sign-in token without bothering the user if possible. */
  function refreshToken() {
    return new Promise((resolve, reject) => {
      tokenWaiters.push({ resolve, reject });
      try { google.accounts.id.prompt((n) => {
        if (n && (n.isNotDisplayed && n.isNotDisplayed() || n.isSkippedMoment && n.isSkippedMoment())) {
          const w = tokenWaiters; tokenWaiters = [];
          w.forEach((x) => x.reject(new Error('signin')));
        }
      }); } catch (e) { reject(e); }
    });
  }

  function showSignIn(message) {
    $('#signin').classList.remove('hidden');
    $('#app').classList.add('hidden');
    if (message) showSignInError(message);
  }
  function showSignInError(message) { const el = $('#signin-err'); el.textContent = message; el.classList.remove('hidden'); }

  function signOut() {
    try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem('gg_cache'); } catch (e) { /* ignore */ }
    state.token = null; state.me = null; state.data = null;
    if (window.google && google.accounts) google.accounts.id.disableAutoSelect();
    $('#signin-err').classList.add('hidden');
    showSignIn();
  }

  // ------------------------------------------------------------------ API
  async function api(action, args, retried) {
    if (!validToken(state.token)) {
      try { await refreshToken(); } catch (e) { showSignIn('Please sign in again.'); throw new Error('Please sign in again.'); }
    }
    let res;
    try {
      res = await fetch(CFG.API_URL, { method: 'POST', body: JSON.stringify({ idToken: state.token, action, args: args || {} }), redirect: 'follow' });
    } catch (e) {
      throw new Error(navigator.onLine ? "Couldn't reach GlitchGrid's server. Try again." : "You're offline.");
    }
    let body;
    try { body = await res.json(); } catch (e) { throw new Error('The server sent an unexpected reply (' + res.status + ').'); }
    if (!body.ok) {
      if (body.code === 'auth' && !retried) {
        state.token = null;
        try { await refreshToken(); } catch (e) { showSignIn('Please sign in again.'); throw new Error('Please sign in again.'); }
        return api(action, args, true);
      }
      if (body.code === 'no_access') { showSignIn(body.error); }
      const err = new Error(body.error || 'Something went wrong.'); err.code = body.code; throw err;
    }
    return body.result;
  }

  /** Run a change: shows a spinner, reports errors, refreshes after. */
  async function act(message, action, args, opts) {
    opts = opts || {};
    const done = opts.quiet ? null : busy(message);
    if (opts.quiet) { state.pending++; renderSync(); }
    try {
      const result = await api(action, args);
      if (opts.success) toast(opts.success, 'success');
      if (opts.refresh !== false) await load(true);
      return result;
    } catch (e) {
      toast(e.message, 'error');
      if (opts.quiet) await load(true);
      throw e;
    } finally {
      if (done) done();
      if (opts.quiet) { state.pending--; renderSync(); }
    }
  }

  // ------------------------------------------------------------------ boot + load
  async function start() {
    if (state.starting) return;
    state.starting = true;
    try {
      state.me = await api('me');
      $('#signin').classList.add('hidden');
      $('#app').classList.remove('hidden');
      $('#me-email').textContent = state.me.email;
      if (CFG.APK_URL) { const a = $('#apk-link'); a.href = CFG.APK_URL; a.classList.remove('hidden'); }
      try { const c = JSON.parse(localStorage.getItem('gg_cache') || 'null'); if (c && c.email === state.me.email) state.data = c.data; } catch (e) { /* ignore */ }
      if (!can('projects_view') && !can('reviews')) state.view = firstView();
      renderNav();
      render();
      await load();
      openDeepLink();
    } catch (e) {
      if (e.code !== 'no_access') showSignIn(e.message);
    } finally { state.starting = false; }
  }

  function firstView() { return views().length ? views()[0].key : 'projects'; }

  async function load(silent) {
    if (state.loading) return;
    state.loading = true; state.lastLoad = Date.now(); renderSync();
    try {
      state.data = await api('dashboard');
      state.lastError = null;
      try { localStorage.setItem('gg_cache', JSON.stringify({ email: state.me.email, data: state.data })); } catch (e) { /* ignore */ }
      const errs = Object.keys(state.data.errors || {});
      if (errs.length && !silent) toast('Some data could not load: ' + errs.join(', '), 'warning', 6000);
    } catch (e) {
      state.lastError = e.message;
      if (!silent || !state.data) toast(e.message, 'error');
    } finally {
      state.loading = false;
      renderNav(); render();
    }
  }

  function openDeepLink() {
    const params = new URLSearchParams(location.search);
    const id = params.get('project');
    if (!id || !state.data || !state.data.projects) return;
    const p = state.data.projects.find((x) => x.id === id);
    if (p) { state.view = 'projects'; renderNav(); render(); showProject(p); }
    history.replaceState(null, '', location.pathname);
  }

  // ------------------------------------------------------------------ navigation
  function views() {
    const v = [];
    if (can('projects_view') || can('reviews')) v.push({ key: 'projects', label: 'Projects', icon: 'projects' });
    if (can('ideas_view')) v.push({ key: 'ideas', label: 'Ideas', icon: 'ideas' });
    if (can('scheduler_view')) v.push({ key: 'scheduler', label: 'Scheduler', icon: 'scheduler' });
    if (can('payments_view')) v.push({ key: 'payments', label: 'Payments', icon: 'payments' });
    if (can('archive_view')) v.push({ key: 'archive', label: 'Archive', icon: 'archive' });
    if (can('finoggin_view')) v.push({ key: 'finoggin', label: 'Finoggin', icon: 'finoggin' });
    if (can('users_manage')) v.push({ key: 'users', label: 'Users', icon: 'users' });
    return v;
  }

  function renderNav() {
    const reviews = (state.data && state.data.reviews || []).length;
    const html = views().map((v) => `<button data-view="${v.key}" class="${state.view === v.key ? 'active' : ''}">${svg(v.icon)}<span>${v.label}</span>${v.key === 'projects' && reviews ? `<span class="dot">${reviews}</span>` : ''}</button>`).join('');
    $('#nav').innerHTML = html;
    // The phone bar fits 5 buttons: with more views, the last button becomes "More".
    const all = views();
    const shown = all.length <= 5 ? all : all.slice(0, 4);
    const extra = all.length <= 5 ? [] : all.slice(4);
    const moreActive = extra.some((v) => v.key === state.view);
    $('#bottomnav').innerHTML = shown.map((v) => `<button data-view="${v.key}" class="${state.view === v.key ? 'active' : ''}">${svg(v.icon)}<span>${v.label}</span>${v.key === 'projects' && reviews ? `<span class="dot">${reviews}</span>` : ''}</button>`).join('')
      + (extra.length ? `<button id="nav-more" class="${moreActive ? 'active' : ''}">${svg(moreActive ? extra.find((v) => v.key === state.view).icon : 'menu')}<span>${moreActive ? extra.find((v) => v.key === state.view).label : 'More'}</span></button>` : '');
    const more = $('#nav-more');
    if (more) more.onclick = () => {
      const m = modal('More', `<div class="stage-list">${extra.map((v) => `<button data-more="${v.key}" class="${state.view === v.key ? 'current' : ''}">${svg(v.icon)}<span>${v.label}</span></button>`).join('')}</div>`, null, 'narrow');
      m.el.querySelectorAll('[data-more]').forEach((b) => b.onclick = () => { m.close(); go(b.dataset.more); });
    };
  }

  function go(view) { state.view = view; renderNav(); render(); window.scrollTo(0, 0); }

  document.addEventListener('click', (e) => {
    const nav = e.target.closest('[data-view]');
    if (nav) go(nav.dataset.view);
  });

  function renderSync() {
    const el = $('#sync');
    if (!el) return;
    const working = state.loading || state.pending > 0;
    el.classList.toggle('busy', working);
    el.textContent = working ? (state.pending ? 'Saving…' : 'Syncing…') : (state.data ? 'Synced ' + state.data.syncedAt : '');
  }

  function topbar(title, extra) {
    return `<div class="topbar"><h1>${esc(title)}</h1><span class="sync" id="sync"></span>
      ${extra || ''}
      <button class="btn icon" id="refresh-btn" title="Refresh">${svg('refresh')}</button></div>
      ${state.lastError && state.data ? `<div class="offline-bar">Showing your last synced data. ${esc(state.lastError)}</div>` : ''}`;
  }

  function render() {
    const main = $('#main');
    if (!state.data) { main.innerHTML = topbar(viewLabel()) + '<div class="loading"><div class="spinner"></div>Loading GlitchGrid…</div>'; bindTop(); renderSync(); return; }
    const fn = { projects: renderProjects, ideas: renderIdeas, scheduler: renderScheduler, payments: renderPayments, archive: renderArchive, finoggin: renderFinoggin, users: renderUsers }[state.view];
    main.innerHTML = fn ? fn() : '';
    bindTop();
    renderSync();
    if (state.view === 'users') loadUsers();
    if (state.view === 'finoggin') loadFinoggin();
  }
  function viewLabel() { const v = views().find((x) => x.key === state.view); return v ? v.label : 'GlitchGrid'; }
  function bindTop() {
    const r = $('#refresh-btn'); if (r) r.onclick = () => (state.view === 'finoggin' ? finSync(false) : load());
    document.querySelectorAll('.mobile-only').forEach((el) => { el.style.display = window.innerWidth <= 820 ? '' : 'none'; });
    bindView();
  }

  // ------------------------------------------------------------------ PROJECTS
  function reviewParents() { const s = new Set(); (state.data.reviews || []).forEach((r) => s.add(r.parentId)); return s; }

  function renderProjects() {
    const projects = state.data.projects || [];
    const rp = reviewParents();
    const counts = {};
    SUMMARY.forEach(([k, , st]) => { counts[k] = k === 'total' ? projects.length : k === 'review' ? (state.data.reviews || []).length : projects.filter((p) => st.includes(p.stage)).length; });
    const f = state.filter;
    const search = f.search.toLowerCase();
    const cardStages = f.card && f.card !== 'review' ? SUMMARY.find((x) => x[0] === f.card)[2] : null;
    const list = projects.filter((p) => {
      if (search && !(String(p.id).toLowerCase().includes(search) || String(p.title).toLowerCase().includes(search))) return false;
      if (f.stage && p.stage !== f.stage) return false;
      if (cardStages && !cardStages.includes(p.stage)) return false;
      if (f.card === 'review' && !rp.has(p.id)) return false;
      return true;
    }).sort((a, b) => (rp.has(b.id) ? 1 : 0) - (rp.has(a.id) ? 1 : 0));

    const cards = SUMMARY.map(([k, label]) => `<button class="card ${f.card === k ? 'active' : ''} ${k === 'review' && counts[k] ? 'attn' : ''}" data-card="${k}">
      <div class="k">${label}</div><div class="v">${counts[k]}</div></button>`).join('');
    const stageOpts = ['<option value="">All stages</option>'].concat((state.me.stages || []).map((s) => `<option ${f.stage === s ? 'selected' : ''}>${esc(s)}</option>`)).join('');
    const items = list.map((p) => `<div class="item ${rp.has(p.id) ? 'review' : ''}" data-project="${esc(p.id)}">
        <div class="main"><div class="title">${esc(p.title)}</div>
        <div class="sub"><span class="pid">${p.draft ? 'NOT ASSIGNED' : esc(p.id)}</span>${stageBadge(p.stage)}
          ${rp.has(p.id) ? '<span class="tag-review">REVIEW</span>' : ''}
          ${p.contentType === 'Short' ? '<span class="badge plain" style="--c:#F28E80">Short</span>' : ''}
          ${p.channel && p.channel !== (state.me.channels[0] || {}).name ? `<span class="faint">${esc(p.channel)}</span>` : ''}
          ${p.recordDate ? `<span class="faint">Rec ${esc(nice(p.recordDate))}</span>` : ''}</div></div>
      </div>`).join('');
    const standalone = window.matchMedia('(display-mode: standalone)').matches || document.referrer.startsWith('android-app://');
    let dismissed = false; try { dismissed = localStorage.getItem('gg_apk_dismissed') === '1'; } catch (e) { /* ignore */ }
    const apkBanner = CFG.APK_URL && /Android/i.test(navigator.userAgent) && !standalone && !dismissed
      ? `<div class="panel" style="display:flex;gap:10px;align-items:center;padding:12px 14px"><span class="grow small">Get GlitchGrid as an app on this phone.</span>
         <a class="btn small primary" href="${esc(CFG.APK_URL)}">Download app</a><button class="btn small ghost" id="apk-dismiss">Not now</button></div>` : '';
    return apkBanner + topbar('Projects', can('projects_edit') ? `<button class="btn primary" id="new-project">${svg('plus')}<span>New</span></button>` : '') +
      `<div class="cards">${cards}</div>
      <div class="toolbar"><input type="search" id="p-search" placeholder="Search ID or title" value="${esc(f.search)}"><select id="p-stage">${stageOpts}</select></div>
      <div class="small faint" style="margin-bottom:8px">${list.length} project${list.length === 1 ? '' : 's'}</div>
      <div class="list">${items || '<div class="empty">No projects match.</div>'}</div>`;
  }

  function bindView() {
    const v = state.view;
    if (v === 'projects') {
      document.querySelectorAll('[data-card]').forEach((el) => el.onclick = () => {
        const k = el.dataset.card; state.filter.card = (k === 'total' || state.filter.card === k) ? null : k; if (state.filter.card) state.filter.stage = ''; render();
      });
      const s = $('#p-search'); if (s) s.oninput = () => { state.filter.search = s.value; const pos = s.selectionStart; render(); const n = $('#p-search'); n.focus(); n.setSelectionRange(pos, pos); };
      const st = $('#p-stage'); if (st) st.onchange = () => { state.filter.stage = st.value; state.filter.card = null; render(); };
      document.querySelectorAll('[data-project]').forEach((el) => el.onclick = () => showProject(findProject(el.dataset.project)));
      const n = $('#new-project'); if (n) n.onclick = () => projectForm(null);
      const ad = $('#apk-dismiss'); if (ad) ad.onclick = () => { try { localStorage.setItem('gg_apk_dismissed', '1'); } catch (e) { /* ignore */ } render(); };
    }
    if (v === 'ideas') bindIdeas();
    if (v === 'scheduler') bindScheduler();
    if (v === 'payments') bindPayments();
    if (v === 'archive') bindArchive();
    if (v === 'users') bindUsers();
    if (v === 'finoggin') bindFinoggin();
  }

  function findProject(id) { return (state.data.projects || []).find((p) => p.id === id); }

  function showProject(p) {
    if (!p) return;
    const rp = reviewParents();
    const pending = (state.data.reviews || []).filter((r) => r.parentId === p.id).map((r) => r.id);
    const editing = (p.editing || []).map((it) => {
      const isPending = pending.includes(it.id);
      return `<div class="edit-item ${isPending ? 'pending' : ''}">
        <div class="head"><span class="pid">${esc(it.id)}</span><span class="small muted">${esc(it.type || '')}</span>${statusBadge(it.status)}</div>
        ${it.notes ? `<div class="notes"><b>Notes:</b> ${esc(it.notes)}</div>` : ''}
        ${it.editorNotes ? `<div class="notes"><b>Editor:</b> ${esc(it.editorNotes)}</div>` : ''}
        ${isPending && can('reviews') ? `<div class="acts"><button class="btn small primary" data-approve="${esc(it.id)}">${svg('check')}Approve</button>
          <button class="btn small" data-adjust="${esc(it.id)}">Request adjustments</button></div>` : ''}
      </div>`;
    }).join('');
    const kv = (label, val) => val ? `<dt>${label}</dt><dd>${esc(val)}</dd>` : '';
    const dev = [['Hook / Opening', p.hook], ['Setup / Start', p.setup], ['Middle', p.middle], ['Escalation / Stakes', p.escalation],
      ['Ending / Payoff', p.ending], ['Mechanic / Rules', p.mechanicRules], ['Recording Notes', p.recordingNotes]].filter((x) => x[1]);
    const body = `
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:14px">${stageBadge(p.stage)}${rp.has(p.id) ? '<span class="tag-review">NEEDS REVIEW</span>' : ''}
        <span class="badge plain" style="--c:#9095A3">${esc(p.channel)} · ${esc(p.contentType)}</span></div>
      <dl class="kv">${kv('Description', p.description)}${kv('Goal', p.goal)}${kv('Record date', nice(p.recordDate))}${kv('Completion date', nice(p.completionDate))}
        ${p.contentType === 'Video' ? kv('Shorts', p.shorts) : ''}${kv('Notes', p.notes)}${kv('Notes for editor', p.editorNotes)}</dl>
      ${dev.length ? `<div class="section-label">Video development</div><dl class="kv">${dev.map((d) => kv(d[0], d[1])).join('')}</dl>` : ''}
      ${editing ? `<div class="section-label">Editing progress</div>${editing}` : ''}
      <div class="actions">
        ${can('projects_edit') ? `<button class="btn primary" id="pd-edit">Edit project</button><button class="btn" id="pd-stage">Change stage</button>` : ''}
        ${!p.draft ? `<button class="btn" id="pd-folder">${svg('folder')}Folder</button><button class="btn" id="pd-qc">QC folder</button>` : ''}
        ${can('projects_delete') ? `<button class="btn danger" id="pd-delete">Delete</button>` : ''}
      </div>`;
    const m = modal(`<span class="pid" style="font-size:14px">${p.draft ? 'NOT ASSIGNED' : esc(p.id)}</span>&nbsp; ${esc(p.title)}`, body, null, 'wide');
    m.el.querySelectorAll('[data-approve]').forEach((b) => b.onclick = async () => {
      if (!(await confirmBox('Approve ' + b.dataset.approve + '?', 'Marks it Complete in Editing Progress.', 'Approve'))) return;
      m.close(); await act('Approving…', 'review.approve', { projectId: p.id, itemId: b.dataset.approve }, { success: 'Approved' });
    });
    m.el.querySelectorAll('[data-adjust]').forEach((b) => b.onclick = async () => {
      const text = await promptBox('Request adjustments for ' + b.dataset.adjust, 'What needs changing? This goes into the Notes column for the editor.', '', 'Send to editor', true);
      if (!text) return;
      m.close(); await act('Sending adjustments…', 'review.adjust', { projectId: p.id, itemId: b.dataset.adjust, text }, { success: 'Adjustments sent' });
    });
    const on = (id, fn) => { const el = m.el.querySelector(id); if (el) el.onclick = fn; };
    on('#pd-edit', () => { m.close(); projectForm(p); });
    on('#pd-stage', () => { m.close(); stagePicker(p); });
    on('#pd-folder', () => openFolder(p, 'url'));
    on('#pd-qc', () => openFolder(p, 'qcUrl'));
    on('#pd-delete', async () => {
      const ok = p.draft
        ? await confirmBox('Delete this planning project?', 'Removes "' + p.title + '" from Planning Projects.', 'Delete', true)
        : await typedConfirm('Delete ' + p.id + '?', 'Removes it from the Content Tracker and Editing Progress, and moves its Drive folder to Trash (recoverable in Drive).', p.id);
      if (!ok) return;
      m.close(); await act('Deleting…', 'project.delete', { id: p.id }, { success: 'Deleted' });
    });
  }

  async function openFolder(p, key) {
    // Open the window first (phones block pop-ups opened after a wait), then point it at the folder.
    const win = window.open('about:blank', '_blank');
    try {
      const r = await api('project.folder', { id: p.id });
      if (!r[key]) { if (win) win.close(); toast(key === 'qcUrl' ? 'No QC folder found for ' + p.id : 'No Drive folder found for ' + p.id, 'warning'); return; }
      if (win) win.location.href = r[key]; else location.href = r[key];
    } catch (e) { if (win) win.close(); toast(e.message, 'error'); }
  }

  function stagePicker(p) {
    const stages = state.me.stages || [];
    const body = `<div class="stage-list">${stages.map((s) => `<button data-stage="${esc(s)}" class="${s === p.stage ? 'current' : ''}">${stageBadge(s)}</button>`).join('')}</div>`;
    const m = modal('Change stage · ' + (p.draft ? p.title : p.id), body, null, 'narrow');
    m.el.querySelectorAll('[data-stage]').forEach((b) => b.onclick = async () => {
      const stage = b.dataset.stage;
      if (stage === p.stage) { m.close(); return; }
      if (p.draft && stage !== 'Ready to Record') { toast('An unassigned project has to go to Ready to Record first.', 'warning'); return; }
      if (p.draft && !(await confirmBox('Commit project for recording?', 'This assigns the next permanent project ID and creates its Google Drive folders.', 'Continue'))) return;
      m.close();
      await act('Updating stage…', 'project.setStage', { id: p.id, stage }, { success: 'Stage updated' });
    });
  }

  function projectForm(p, fromIdea) {
    const isNew = !p;
    const channels = state.me.channels || [];
    const src = p || fromIdea || {};
    let initialEditorNotes = '';
    if (p) {
      const main = (p.editing || []).find((x) => x.id === p.id);
      initialEditorNotes = main ? (main.notes || '') : (p.editorNotes || '');
    }
    const v = (k) => esc(src[k] || '');
    const dateVal = (k) => iso(parseDate(src[k] || ''));
    const stage = (p && p.stage) || 'Planning';
    const chOpts = channels.map((c) => `<option ${(src.channel || channels[0].name) === c.name ? 'selected' : ''} ${c.prefix ? '' : 'disabled'}>${esc(c.name)}</option>`).join('');
    const ta = (k, label, rows) => `<label class="field"><span>${label}</span><textarea name="${k}" rows="${rows || 3}">${v(k)}</textarea></label>`;
    const body = `<form id="pform" autocomplete="off">
      <div class="row2"><label class="field"><span>ID</span><input type="text" value="${p && !p.draft ? esc(p.id) : 'Not Assigned'}" disabled></label>
        <label class="field"><span>Stage *</span><select name="stage">${(state.me.stages || []).map((s) => `<option ${s === stage ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label></div>
      <div class="row2"><label class="field"><span>Channel *</span><select name="channel">${chOpts}</select></label>
        <label class="field"><span>Content type *</span><select name="contentType"><option ${src.contentType !== 'Short' ? 'selected' : ''}>Video</option><option ${src.contentType === 'Short' ? 'selected' : ''}>Short</option></select></label></div>
      <label class="field"><span>Working title *</span><input type="text" name="title" value="${v('title')}" required></label>
      ${ta('description', 'Description')}${ta('goal', 'Goal', 2)}
      <div class="row2"><label class="field"><span>Record date</span><input type="date" name="recordDate" value="${dateVal('recordDate')}"></label>
        <label class="field"><span>Completion date</span><input type="date" name="completionDate" value="${dateVal('completionDate')}"></label></div>
      <label class="field" id="shorts-field"><span>Shorts</span><input type="number" min="0" max="20" name="shorts" value="${v('shorts')}" placeholder="Optional, e.g. 2"></label>
      ${ta('notes', 'Notes')}
      <label class="field"><span>Notes for editor</span><textarea name="editorNotes" rows="3">${esc(initialEditorNotes)}</textarea></label>
      <div class="section-label">Video development</div>
      ${ta('hook', 'Hook / Opening', 2)}${ta('setup', 'Setup / Start', 2)}${ta('middle', 'Middle', 2)}${ta('escalation', 'Escalation / Stakes', 2)}
      ${ta('ending', 'Ending / Payoff', 2)}${ta('mechanicRules', 'Mechanic / Rules', 2)}${ta('recordingNotes', 'Recording Notes', 2)}
    </form>`;
    const title = isNew ? (fromIdea ? 'Develop idea into project' : 'New project') : 'Edit ' + (p.draft ? p.title : p.id);
    const m = modal(esc(title), body, `<button class="btn" data-close>Cancel</button><button class="btn primary" id="pf-save">${isNew ? 'Create project' : 'Save changes'}</button>`, 'wide');
    const form = m.el.querySelector('#pform');
    const ct = form.elements.contentType;
    const syncShorts = () => { const isVid = ct.value === 'Video'; $('#shorts-field', m.el).style.display = isVid ? '' : 'none'; };
    ct.onchange = syncShorts; syncShorts();
    m.el.querySelector('#pf-save').onclick = async () => {
      const fd = new FormData(form);
      const get = (k) => String(fd.get(k) || '').trim();
      if (!get('title')) { toast('Please enter a working title.', 'warning'); form.elements.title.focus(); return; }
      const toUk = (k) => { const d = parseDate(get(k)); return d ? uk(d) : ''; };
      const project = Object.assign({}, p || {}, {
        title: get('title'), stage: get('stage'), channel: get('channel'), contentType: get('contentType'),
        description: get('description'), goal: get('goal'), recordDate: toUk('recordDate'), completionDate: toUk('completionDate'),
        shorts: get('contentType') === 'Short' ? '' : get('shorts'), notes: get('notes'), editorNotes: get('editorNotes'),
        editorNotesChanged: get('editorNotes') !== initialEditorNotes.trim(),
        hook: get('hook'), setup: get('setup'), middle: get('middle'), escalation: get('escalation'), ending: get('ending'),
        mechanicRules: get('mechanicRules'), recordingNotes: get('recordingNotes'),
      });
      delete project.editing; delete project.needsReview;
      if (isNew) project.id = '';
      if (p && p.draft && project.stage !== 'Planning' && project.stage !== 'Ready to Record') {
        toast('An unassigned project has to go to Ready to Record first.', 'warning'); return;
      }
      if (((p && p.draft) || isNew) && project.stage !== 'Planning') {
        if (!(await confirmBox('Assign a permanent ID?', 'Saving at "' + project.stage + '" assigns the next project ID and creates its Google Drive folders.', 'Continue'))) return;
      }
      m.close();
      try {
        if (fromIdea) await act('Developing idea into project…', 'idea.develop', { project, idea: fromIdea }, { success: 'Project created' });
        else await act(isNew ? 'Creating project…' : 'Saving project…', 'project.save', { project }, { success: isNew ? 'Project created' : 'Saved' });
        if (fromIdea) go('projects');
      } catch (e) { /* toast already shown */ }
    };
  }

  // ------------------------------------------------------------------ IDEAS
  function renderIdeas() {
    const ideas = state.data.ideas;
    if (state.data.errors && state.data.errors.ideas) return topbar('Video Ideas') + `<div class="empty">Video Ideas couldn't load: ${esc(state.data.errors.ideas)}</div>`;
    const cards = (ideas || []).map((x, i) => `<div class="idea" data-idea="${i}">
      <div class="title">${esc(x.title)}</div>
      ${x.description ? `<div class="desc">${esc(x.description)}</div>` : ''}
      <div class="foot"><span class="badge plain" style="--c:#9095A3">${esc(x.channel)} · ${esc(x.contentType)}</span><span class="grow"></span><span class="small faint">${esc(nice(x.createdDate))}</span></div>
      ${can('ideas_edit') && can('projects_edit') ? `<button class="btn small" data-develop="${i}">Develop into project</button>` : ''}
    </div>`).join('');
    return topbar('Video Ideas', can('ideas_edit') ? `<button class="btn primary" id="new-idea">${svg('plus')}<span>New</span></button>` : '') +
      `<div class="ideas">${cards || '<div class="empty" style="grid-column:1/-1">No video ideas yet.</div>'}</div>`;
  }

  function bindIdeas() {
    const ideas = state.data.ideas || [];
    const n = $('#new-idea'); if (n) n.onclick = () => ideaForm(null);
    document.querySelectorAll('[data-develop]').forEach((b) => b.onclick = (e) => { e.stopPropagation(); projectForm(null, ideas[+b.dataset.develop]); });
    document.querySelectorAll('[data-idea]').forEach((el) => el.onclick = () => showIdea(ideas[+el.dataset.idea]));
  }

  function showIdea(x) {
    const kv = (label, val) => val ? `<dt>${label}</dt><dd>${esc(val)}</dd>` : '';
    const body = `<dl class="kv">${kv('Channel', x.channel)}${kv('Type', x.contentType)}${kv('Description', x.description)}${kv('Goal', x.goal)}${kv('Shorts', x.shorts)}${kv('Notes', x.notes)}
      ${kv('Hook / Opening', x.hook)}${kv('Setup / Start', x.setup)}${kv('Middle', x.middle)}${kv('Escalation / Stakes', x.escalation)}${kv('Ending / Payoff', x.ending)}
      ${kv('Mechanic / Rules', x.mechanicRules)}${kv('Recording Notes', x.recordingNotes)}${kv('Created', nice(x.createdDate))}</dl>`;
    const foot = can('ideas_edit') ? `<button class="btn danger" id="i-del">Delete</button><span class="grow"></span><button class="btn" id="i-edit">Edit</button>
      ${can('projects_edit') ? '<button class="btn primary" id="i-dev">Develop into project</button>' : ''}` : '';
    const m = modal(esc(x.title), body, foot, 'wide');
    const on = (id, fn) => { const el = m.el.querySelector(id); if (el) el.onclick = fn; };
    on('#i-edit', () => { m.close(); ideaForm(x); });
    on('#i-dev', () => { m.close(); projectForm(null, x); });
    on('#i-del', async () => {
      if (!(await confirmBox('Delete this idea?', '"' + x.title + '" will be removed from Video Ideas.', 'Delete', true))) return;
      m.close(); await act('Deleting idea…', 'idea.delete', { idea: x }, { success: 'Idea deleted' });
    });
  }

  function ideaForm(x) {
    const src = x || {};
    const channels = state.me.channels || [];
    const v = (k) => esc(src[k] || '');
    const ta = (k, label, rows) => `<label class="field"><span>${label}</span><textarea name="${k}" rows="${rows || 2}">${v(k)}</textarea></label>`;
    const body = `<form id="iform" autocomplete="off">
      <label class="field"><span>Working title *</span><input type="text" name="title" value="${v('title')}"></label>
      <div class="row2"><label class="field"><span>Channel</span><select name="channel">${channels.map((c) => `<option ${(src.channel || channels[0].name) === c.name ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <label class="field"><span>Content type</span><select name="contentType"><option ${src.contentType !== 'Short' ? 'selected' : ''}>Video</option><option ${src.contentType === 'Short' ? 'selected' : ''}>Short</option></select></label></div>
      ${ta('description', 'Description', 3)}${ta('goal', 'Goal')}
      <label class="field"><span>Shorts</span><input type="number" min="0" name="shorts" value="${v('shorts')}"></label>
      ${ta('notes', 'Notes')}
      <div class="section-label">Video development</div>
      ${ta('hook', 'Hook / Opening')}${ta('setup', 'Setup / Start')}${ta('middle', 'Middle')}${ta('escalation', 'Escalation / Stakes')}${ta('ending', 'Ending / Payoff')}${ta('mechanicRules', 'Mechanic / Rules')}${ta('recordingNotes', 'Recording Notes')}
    </form>`;
    const m = modal(x ? 'Edit idea' : 'New idea', body, `<button class="btn" data-close>Cancel</button><button class="btn primary" id="if-save">Save</button>`, 'wide');
    m.el.querySelector('#if-save').onclick = async () => {
      const fd = new FormData(m.el.querySelector('#iform'));
      const idea = Object.assign({}, src);
      ['title', 'channel', 'contentType', 'description', 'goal', 'shorts', 'notes', 'hook', 'setup', 'middle', 'escalation', 'ending', 'mechanicRules', 'recordingNotes']
        .forEach((k) => { idea[k] = String(fd.get(k) || '').trim(); });
      if (!idea.title) { toast('Give the idea a working title.', 'warning'); return; }
      m.close();
      await act('Saving idea…', 'idea.save', { idea }, { success: 'Idea saved' }).catch(() => {});
    };
  }

  // ------------------------------------------------------------------ SCHEDULER
  function itemState(x) {
    const uploaded = String(x.status || '').toLowerCase() === 'uploaded';
    const d = parseDate(x.uploadDate);
    if (uploaded && d && iso(d) <= todayIso()) return ['Live', '#6FD3A0'];
    if (uploaded) return ['Scheduled', '#9D90FF'];
    return ['Waiting to upload', '#F0B25E'];
  }

  function scheduleGroups() {
    const items = state.data.schedule || [];
    const groups = {};
    items.forEach((x) => { (groups[parentOf(x.uid)] = groups[parentOf(x.uid)] || []).push(x); });
    const now = new Date();
    const live = {}; (state.data.projects || []).forEach((p) => { live[p.id] = p; });
    return Object.keys(groups).sort().map((pid) => {
      const g = groups[pid].sort((a, b) => a.uid.localeCompare(b.uid, undefined, { numeric: true }));
      const main = g.find((x) => x.uid === pid) || g[0];
      const allUploaded = g.every((x) => String(x.status || '').toLowerCase() === 'uploaded');
      const thisMonth = g.some((x) => { const d = parseDate(x.uploadDate); return d && d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth(); });
      return { pid, items: g, main, allUploaded, hidden: allUploaded && !thisMonth, title: live[pid] ? live[pid].title : main.title };
    });
  }

  function renderScheduler() {
    if (state.data.errors && state.data.errors.schedule) return topbar('Scheduler') + `<div class="empty">The schedule couldn't load: ${esc(state.data.errors.schedule)}</div>`;
    const seg = `<div class="seg"><button data-sv="list" class="${state.schedView === 'list' ? 'active' : ''}">List</button><button data-sv="cal" class="${state.schedView === 'cal' ? 'active' : ''}">Calendar</button></div>`;
    return topbar('Scheduler', seg) + (state.schedView === 'cal' ? renderCalendar() : renderSchedList());
  }

  function renderSchedList() {
    const groups = scheduleGroups().filter((g) => !g.hidden);
    const waiting = groups.filter((g) => !g.allUploaded).length;
    const editable = can('scheduler_edit');
    const row = (x, isMain) => {
      const [label, colour] = itemState(x);
      const isShort = x.type === 'Short' || x.uid.indexOf('-S') >= 0;
      const thumbs = (isShort ? ['—', 'Not Started', 'In Progress', 'Completed'] : ['Not Started', 'In Progress', 'Completed']);
      const name = isMain ? (x.type || 'Video') : (x.title.split('—').pop().trim() || x.uid);
      return `<div class="sched-row">
        <div class="name"><div style="font-weight:600">${esc(name)} <span class="pid">${esc(x.uid)}</span></div><span class="badge" style="--c:${colour}">${label}</span></div>
        <input type="date" data-sdate="${esc(x.uid)}" value="${iso(parseDate(x.uploadDate))}" ${editable ? '' : 'disabled'}>
        <select data-sthumb="${esc(x.uid)}" ${editable ? '' : 'disabled'}>${thumbs.map((t) => `<option ${(x.thumbnail || (isShort ? '—' : 'Not Started')) === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
        <label class="check"><input type="checkbox" data-sup="${esc(x.uid)}" ${String(x.status).toLowerCase() === 'uploaded' ? 'checked' : ''} ${editable ? '' : 'disabled'}>Uploaded</label>
      </div>`;
    };
    const html = groups.map((g) => `<div class="sched-group">
        <div class="sched-head"><span class="pid">${esc(g.pid)}</span><div class="title">${esc(g.title)}</div>${g.allUploaded ? '<span class="badge" style="--c:#6FD3A0">Scheduled / live</span>' : '<span class="badge" style="--c:#F0B25E">Waiting for upload</span>'}</div>
        ${row(g.main, true)}${g.items.filter((x) => x !== g.main).map((x) => row(x, false)).join('')}
      </div>`).join('');
    return `<div class="small faint" style="margin-bottom:10px">${waiting} waiting for upload · date, thumbnail and uploaded save automatically</div>${html || '<div class="empty">Nothing in the upload schedule. Projects appear here when they reach Ready to Upload.</div>'}`;
  }

  function renderCalendar() {
    const now = new Date();
    if (!state.calMonth) state.calMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const cm = state.calMonth;
    const first = new Date(cm.getFullYear(), cm.getMonth(), 1);
    const startOffset = (first.getDay() + 6) % 7; // Monday first
    const start = new Date(first); start.setDate(1 - startOffset);
    const byDay = {};
    (state.data.schedule || []).forEach((x) => { const d = parseDate(x.uploadDate); if (d) (byDay[iso(d)] = byDay[iso(d)] || []).push(x); });
    let cells = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="dow">${d}</div>`).join('');
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const key = iso(d);
      const evs = (byDay[key] || []).map((x) => `<div class="ev" style="--c:${itemState(x)[1]}" data-ev="${esc(x.uid)}" title="${esc(x.title)}">${esc(x.title)}</div>`).join('');
      cells += `<div class="day ${d.getMonth() !== cm.getMonth() ? 'other' : ''} ${key === todayIso() ? 'today' : ''}"><div class="n">${d.getDate()}</div>${evs}</div>`;
      if (i >= 34 && d.getMonth() !== cm.getMonth() && i % 7 === 6) break;
    }
    const canBack = cm > new Date(now.getFullYear(), now.getMonth(), 1);
    return `<div class="toolbar"><button class="btn icon" id="cal-prev" ${canBack ? '' : 'disabled'}>${svg('left')}</button>
      <div style="font-weight:700;font-size:16px;min-width:150px;text-align:center">${MONTHS_LONG[cm.getMonth()]} ${cm.getFullYear()}</div>
      <button class="btn icon" id="cal-next">${svg('right')}</button>
      <span class="small faint"><span class="badge" style="--c:#F0B25E">Waiting</span> <span class="badge" style="--c:#9D90FF">Scheduled</span> <span class="badge" style="--c:#6FD3A0">Live</span></span></div>
      <div class="cal">${cells}</div>`;
  }

  function bindScheduler() {
    document.querySelectorAll('[data-sv]').forEach((b) => b.onclick = () => { state.schedView = b.dataset.sv; render(); });
    const prev = $('#cal-prev'), next = $('#cal-next');
    if (prev) prev.onclick = () => { state.calMonth = new Date(state.calMonth.getFullYear(), state.calMonth.getMonth() - 1, 1); render(); };
    if (next) next.onclick = () => { state.calMonth = new Date(state.calMonth.getFullYear(), state.calMonth.getMonth() + 1, 1); render(); };
    document.querySelectorAll('[data-ev]').forEach((el) => el.onclick = () => showScheduleItem(el.dataset.ev));
    const item = (uid) => (state.data.schedule || []).find((x) => x.uid === uid);
    document.querySelectorAll('[data-sup]').forEach((cb) => cb.onchange = async () => {
      const x = item(cb.dataset.sup); x.status = cb.checked ? 'Uploaded' : 'Awaiting Upload';
      try {
        const r = await act('', 'schedule.uploaded', { uid: x.uid, uploaded: cb.checked }, { quiet: true, refresh: false });
        const p = findProject(r.parentId); if (p && r.stage) p.stage = r.stage;
        render();
      } catch (e) { /* reloaded */ }
    });
    document.querySelectorAll('[data-sdate]').forEach((inp) => inp.onchange = async () => {
      const x = item(inp.dataset.sdate); x.uploadDate = inp.value;
      await act('', 'schedule.update', { uid: x.uid, uploadDate: inp.value }, { quiet: true, refresh: false }).catch(() => {});
    });
    document.querySelectorAll('[data-sthumb]').forEach((sel) => sel.onchange = async () => {
      const x = item(sel.dataset.sthumb); x.thumbnail = sel.value;
      await act('', 'schedule.update', { uid: x.uid, thumbnail: sel.value }, { quiet: true, refresh: false }).catch(() => {});
    });
  }

  function showScheduleItem(uid) {
    const x = (state.data.schedule || []).find((i) => i.uid === uid);
    if (!x) return;
    const [label, colour] = itemState(x);
    const body = `<dl class="kv"><dt>ID</dt><dd><span class="pid">${esc(x.uid)}</span></dd><dt>Type</dt><dd>${esc(x.type)}</dd><dt>Upload date</dt><dd>${esc(nice(x.uploadDate)) || '—'}</dd>
      <dt>Status</dt><dd><span class="badge" style="--c:${colour}">${label}</span></dd><dt>Thumbnail</dt><dd>${esc(x.thumbnail || '—')}</dd>${x.notes ? `<dt>Notes</dt><dd>${esc(x.notes)}</dd>` : ''}</dl>`;
    const p = findProject(parentOf(uid));
    const m = modal(esc(x.title), body, p ? '<button class="btn" id="si-open">Open project</button>' : '', 'narrow');
    const o = m.el.querySelector('#si-open'); if (o) o.onclick = () => { m.close(); go('projects'); showProject(p); };
  }

  // ------------------------------------------------------------------ PAYMENTS
  function renderPayments() {
    const pay = state.data.payments;
    if (state.data.errors && state.data.errors.payments) return topbar('Payments') + `<div class="empty">Payments couldn't load: ${esc(state.data.errors.payments)}</div>`;
    if (!pay) return topbar('Payments') + '<div class="empty">No payment data.</div>';
    const editable = can('payments_edit');
    const sheetTable = (s) => {
      const rows = s.rows.map((r) => `<tr><td>${esc(r.title)}</td><td class="num">${esc(r.content)}</td><td class="num">${esc(r.extra)}</td><td class="num">${esc(r.due)}</td>
        <td><label class="check"><input type="checkbox" data-ready="${r.row}" data-sheet="${esc(s.sheet)}" data-title="${esc(r.title)}" ${/^(yes|true|ready|✓)$/i.test(r.ready) ? 'checked' : ''} ${editable ? '' : 'disabled'}></label></td></tr>`).join('');
      const readyCount = s.rows.filter((r) => /^(yes|true|ready|✓)$/i.test(r.ready)).length;
      return `<div class="panel"><h3>${esc(s.sheet)} ${s.current ? '<span class="badge" style="--c:#BDB4FF">This month</span>' : '<span class="badge" style="--c:#F0B25E">Not finalised</span>'}
        <span class="grow"></span><span>${money(s.total)}</span></h3>
        ${s.rows.length ? `<div class="scroll-x"><table class="table"><thead><tr><th>Project</th><th class="num">Content</th><th class="num">Extra Shorts</th><th class="num">Due</th><th>Ready</th></tr></thead><tbody>${rows}</tbody></table></div>
        <div class="small faint" style="margin-top:8px">${readyCount} of ${s.rows.length} ready · Finalising a month (payment record + PDF) is done in the desktop app.</div>` : '<div class="muted small">No projects completed in this month yet.</div>'}</div>`;
    };
    const sheets = pay.sheets.slice().sort((a, b) => (b.current ? 1 : 0) - (a.current ? 1 : 0));
    const hist = (pay.history || []).map((h) => `<tr><td>${esc(h.period)}</td><td class="num">${esc(h.projects)}</td><td class="num">${esc(h.total)}</td><td>${esc(h.paid)}</td><td>${esc(h.date)}</td><td class="small muted">${esc(h.reference)}</td></tr>`).join('');
    return topbar('Payments') + `<div class="small faint" style="margin-bottom:12px">Rates: Video + first Short ${money(pay.rates.videoPlusShort)} · extra Short ${money(pay.rates.extraShort)} · Short-only ${money(pay.rates.shortOnly)}</div>
      ${sheets.map(sheetTable).join('') || '<div class="empty">No monthly payment tabs.</div>'}
      <div class="panel"><h3>Payment history</h3>${hist ? `<div class="scroll-x"><table class="table"><thead><tr><th>Period</th><th class="num">Projects</th><th class="num">Total</th><th>Paid</th><th>Date</th><th>Reference</th></tr></thead><tbody>${hist}</tbody></table></div>` : '<div class="muted small">No payments recorded yet.</div>'}</div>`;
  }

  function bindPayments() {
    document.querySelectorAll('[data-ready]').forEach((cb) => cb.onchange = async () => {
      const s = state.data.payments.sheets.find((x) => x.sheet === cb.dataset.sheet);
      const r = s && s.rows.find((x) => String(x.row) === cb.dataset.ready);
      if (r) r.ready = cb.checked ? 'Yes' : '';
      await act('', 'payments.ready', { sheet: cb.dataset.sheet, row: +cb.dataset.ready, title: cb.dataset.title, ready: cb.checked }, { quiet: true, refresh: false }).catch(() => {});
      render();
    });
  }

  // ------------------------------------------------------------------ ARCHIVE
  function renderArchive() {
    if (state.data.errors && state.data.errors.archive) return topbar('Archive') + `<div class="empty">The archive couldn't load: ${esc(state.data.errors.archive)}</div>`;
    const rows = (state.data.archive || []).map((a) => `<div class="item" data-arch="${esc(a.id)}"><div class="main">
      <div class="title">${esc(a.title)}</div>
      <div class="sub"><span class="pid">${esc(a.id)}</span><span>${esc(a.channel)} · ${esc(a.type)}</span><span class="faint">Archived ${esc(nice(a.archiveDate))}</span>${a.paymentMonth ? `<span class="faint">Paid in ${esc(a.paymentMonth)}</span>` : ''}</div></div></div>`).join('');
    return topbar('Archive') + `<div class="list">${rows || '<div class="empty">Nothing archived yet.</div>'}</div>`;
  }

  function bindArchive() {
    document.querySelectorAll('[data-arch]').forEach((el) => el.onclick = () => {
      const a = (state.data.archive || []).find((x) => x.id === el.dataset.arch);
      const kv = (l, v) => v ? `<dt>${l}</dt><dd>${esc(v)}</dd>` : '';
      const body = `<dl class="kv">${kv('Channel', a.channel)}${kv('Type', a.type)}${kv('Description', a.description)}${kv('Record date', nice(a.recordDate))}${kv('Completion date', nice(a.completionDate))}
        ${kv('Shorts', a.shorts)}${kv('Main upload', nice(a.mainUpload))}${kv('Final upload', nice(a.finalUpload))}${kv('Archived', nice(a.archiveDate))}${kv('Payment month', a.paymentMonth)}
        ${kv('Total due', a.amount ? money(a.amount) : '')}${kv('Drive files trashed', a.trashed)}${kv('Notes', a.notes)}</dl>`;
      const foot = can('archive_edit') ? '<button class="btn danger" id="a-del">Delete record</button><span class="grow"></span><button class="btn primary" id="a-restore">Restore project</button>' : '';
      const m = modal(`<span class="pid" style="font-size:14px">${esc(a.id)}</span>&nbsp; ${esc(a.title)}`, body, foot, 'wide');
      const on = (id, fn) => { const b = m.el.querySelector(id); if (b) b.onclick = fn; };
      on('#a-restore', async () => {
        if (!(await confirmBox('Restore ' + a.id + '?', 'Puts it back in the Content Tracker and restores its Drive folder from Trash if it is still there.', 'Restore'))) return;
        m.close(); await act('Restoring…', 'archive.restore', { id: a.id }, { success: 'Restored' }).catch(() => {});
      });
      on('#a-del', async () => {
        if (!(await typedConfirm('Delete archive record?', 'Permanently removes the archive row for ' + a.id + '. This cannot be undone.', a.id))) return;
        m.close(); await act('Deleting…', 'archive.delete', { id: a.id }, { success: 'Archive record deleted' }).catch(() => {});
      });
    });
  }

  // ------------------------------------------------------------------ FINOGGIN
  const FIN_TIPS = {
    'Confirmed': 'You confirmed this code.',
    'Length match': "An export in this code's folder is exactly the same length as the upload.",
    'Best guess': 'Suggested from timing (no export with a matching length yet). Please check it.',
    'No match': "Nothing in your FNG folders fits this upload, so it's probably not yours.",
  };
  const FIN_COLOURS = { 'Confirmed': '#6FD3A0', 'Length match': '#72C6E8', 'Best guess': '#F0B25E', 'No match': '#F08A97', 'Manual': '#BDB4FF' };
  const finState = { data: null, loading: false, syncing: false, month: null, filter: null, showRemoved: false, error: null };
  const monthKeyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const monthLabel = (k) => { const [y, m] = k.split('-').map(Number); return `${MONTHS_LONG[m - 1]} ${y}`; };
  const shiftMonth = (k, step) => { const [y, m] = k.split('-').map(Number); const i = y * 12 + (m - 1) + step; return `${Math.floor(i / 12)}-${pad(i % 12 + 1)}`; };
  const fmtLen = (sec) => { sec = Number(sec) || 0; if (!sec) return ''; const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), x = sec % 60; return h ? `${h}:${pad(m)}:${pad(x)}` : `${m}:${pad(x)}`; };

  async function loadFinoggin(force) {
    if (!finState.month) finState.month = monthKeyOf(new Date());
    if (finState.loading || (finState.data && !force)) return;
    finState.loading = true;
    try {
      if (!finState.data) { finState.data = await api('finoggin.get', { sync: false }); if (state.view === 'finoggin') render(); }
      if (can('finoggin_edit')) await finSync(true);
    } catch (e) { finState.error = e.message; if (state.view === 'finoggin') render(); }
    finally { finState.loading = false; }
  }

  async function finSync(quiet) {
    if (finState.syncing) return;
    finState.syncing = true; state.pending++; renderSync(); if (state.view === 'finoggin') render();
    try {
      const d = await api('finoggin.get', { sync: true });
      finState.data = d; finState.error = null;
      if (d.syncError) toast('Sync problem: ' + d.syncError, 'warning', 7000);
      else if (!quiet || (d.sync && d.sync.added)) {
        const s = d.sync || {};
        toast(s.added ? `${s.added} new upload${s.added === 1 ? '' : 's'} found` + (s.late ? ` (${s.late} after a paid month)` : '') : 'Up to date', 'success');
      }
    } catch (e) { toast(e.message, 'error'); }
    finally { finState.syncing = false; state.pending--; renderSync(); if (state.view === 'finoggin') render(); }
  }

  async function finAct(message, action, args) {
    const done = busy(message);
    try { finState.data = await api(action, args); render(); return true; }
    catch (e) { toast(e.message, 'error'); return false; }
    finally { done(); }
  }

  function finTotals(month) {
    const inMonth = finState.data.entries.filter((e) => e.month === month);
    const counted = inMonth.filter((e) => e.status !== 'Removed');
    return { videos: counted.filter((e) => e.type === 'Video').length, shorts: counted.filter((e) => e.type === 'Short').length,
      amount: counted.reduce((s, e) => s + (Number(e.amount) || 0), 0), check: counted.filter((e) => e.needsCheck).length, removed: inMonth.length - counted.length };
  }

  function renderFinoggin() {
    const d = finState.data;
    const month = finState.month || monthKeyOf(new Date());
    const editable = can('finoggin_edit');
    const head = topbar('Finoggin', `${editable ? `<button class="btn" id="fin-sync" ${finState.syncing ? 'disabled' : ''}>${svg('sync')}<span>${finState.syncing ? 'Syncing…' : 'Sync'}</span></button>` : ''}
      ${editable ? `<button class="btn primary" id="fin-add" ${d && d.months[month] && d.months[month].paid ? 'disabled' : ''}>${svg('plus')}<span>Add</span></button>` : ''}`);
    if (!d) return head + (finState.error ? `<div class="empty">Finoggin couldn't load: ${esc(finState.error)}</div>` : '<div class="loading"><div class="spinner"></div>Loading Finoggin uploads…</div>');
    const s = d.settings;
    const t = finTotals(month);
    const rec = d.months[month];
    const paid = !!(rec && rec.paid);
    const f = finState.filter;
    const card = (key, label, value, sub, cls) => `<button class="card ${f === key ? 'active' : ''} ${cls || ''}" data-fcard="${key}"><div class="k">${label}</div><div class="v">${value}${sub ? `<span class="small faint" style="font-weight:600"> ${sub}</span>` : ''}</div></button>`;
    let entries = d.entries.filter((e) => e.month === month && (finState.showRemoved || e.status !== 'Removed'));
    if (f === 'Video' || f === 'Short') entries = entries.filter((e) => e.type === f);
    if (f === 'check') entries = entries.filter((e) => e.needsCheck);
    entries.sort((a, b) => (b.needsCheck - a.needsCheck) || (a.liveDate < b.liveDate ? -1 : a.liveDate > b.liveDate ? 1 : 0));
    const rows = entries.map((e) => {
      const status = e.codeStatus || (e.source === 'Manual' ? 'Manual' : '');
      const removed = e.status === 'Removed';
      return `<div class="item ${e.needsCheck ? 'review' : ''}" data-fin="${esc(e.key)}" style="${removed ? 'opacity:.5' : ''}">
        <div class="main"><div class="title" style="${removed ? 'text-decoration:line-through' : ''}">${esc(e.title)}${e.notes ? ' <span class="faint" title="' + esc(e.notes) + '">ⓘ</span>' : ''}</div>
        <div class="sub"><span class="faint">${esc(nice(e.liveDate))}</span>
          <span class="badge plain" style="--c:${e.type === 'Short' ? '#F28E80' : '#B9ABFF'}">${e.type}</span>
          <span class="pid">${esc(e.code || '—')}</span>
          ${removed ? '<span class="badge" style="--c:#6B7080">Removed</span>' : status ? `<span class="badge" style="--c:${FIN_COLOURS[status] || '#9095A3'}" title="${esc(FIN_TIPS[status] || 'Added by hand.')}">${esc(status)}</span>` : ''}
          ${e.seconds ? `<span class="faint">${fmtLen(e.seconds)}</span>` : ''}</div></div>
        <div style="font-weight:700">${money(e.amount)}</div></div>`;
    }).join('');
    const diff = paid && Math.abs((rec.amount || 0) - t.amount) > 0.001 ? ` · ${money(rec.amount)} paid, now ${money(t.amount)}` : '';
    return head + `
      <div class="toolbar"><button class="btn icon" id="fin-prev">${svg('left')}</button>
        <div style="font-weight:700;font-size:16px;min-width:150px;text-align:center">${monthLabel(month)}</div>
        <button class="btn icon" id="fin-next">${svg('right')}</button>
        ${month !== monthKeyOf(new Date()) ? '<button class="btn small ghost" id="fin-today">This month</button>' : ''}
        <span class="grow"></span>
        ${paid ? `<span class="badge" style="--c:#6FD3A0">PAID${rec.paidOn ? ' · ' + esc(nice(rec.paidOn)) : ''}${esc(diff)}</span>` : ''}
        ${editable ? `<button class="btn small ${paid ? '' : 'primary'}" id="fin-paid">${paid ? 'Unmark paid' : 'Mark month paid'}</button>` : ''}</div>
      <div class="cards" style="grid-template-columns:repeat(4,1fr)">
        ${card('Video', 'VIDEOS', t.videos, '× ' + money(s.videoRate))}${card('Short', 'SHORTS', t.shorts, '× ' + money(s.shortRate))}
        ${card('total', paid ? 'PAID' : 'TOTAL DUE', money(t.amount), '', paid ? 'paid' : '')}${card('check', 'NEEDS CHECKING', t.check, '', t.check ? 'attn' : '')}</div>
      <div class="toolbar"><span class="small faint grow">${entries.length} shown${t.removed ? ` · ${t.removed} removed` : ''} · tap an upload for options</span>
        <label class="check small"><input type="checkbox" id="fin-removed" ${finState.showRemoved ? 'checked' : ''}>Show removed</label>
        <a class="btn small ghost" href="${esc(d.sheetUrl)}" target="_blank" rel="noopener">${svg('sheet')}<span>Sheet</span></a>
        ${editable ? `<button class="btn small ghost" id="fin-settings">${svg('gear')}<span>Settings</span></button>` : ''}</div>
      <div class="list">${rows || `<div class="empty">${f === 'check' ? 'Nothing to check this month.' : 'Nothing logged for ' + monthLabel(month) + ' yet.'}</div>`}</div>`;
  }

  function bindFinoggin() {
    const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
    on('#fin-sync', () => finSync(false));
    on('#fin-prev', () => { finState.month = shiftMonth(finState.month, -1); render(); });
    on('#fin-next', () => { finState.month = shiftMonth(finState.month, 1); render(); });
    on('#fin-today', () => { finState.month = monthKeyOf(new Date()); render(); });
    on('#fin-add', finAddForm);
    on('#fin-settings', finSettingsForm);
    on('#fin-paid', finTogglePaid);
    const rm = $('#fin-removed'); if (rm) rm.onchange = () => { finState.showRemoved = rm.checked; render(); };
    document.querySelectorAll('[data-fcard]').forEach((el) => el.onclick = () => { const k = el.dataset.fcard; finState.filter = (k === 'total' || finState.filter === k) ? null : k; render(); });
    document.querySelectorAll('[data-fin]').forEach((el) => el.onclick = () => finEntryMenu(el.dataset.fin));
  }

  function finEntryMenu(key) {
    const d = finState.data;
    const e = d.entries.find((x) => x.key === key);
    if (!e) return;
    const paid = !!(d.months[e.month] && d.months[e.month].paid);
    const editable = can('finoggin_edit');
    const other = e.type === 'Video' ? 'Short' : 'Video';
    const status = e.codeStatus || (e.source === 'Manual' ? 'Manual' : '—');
    const body = `<dl class="kv"><dt>Went live</dt><dd>${esc(nice(e.liveDate))}</dd><dt>Type</dt><dd>${e.type}</dd><dt>Code</dt><dd><span class="pid">${esc(e.code || '—')}</span> · ${esc(status)}</dd>
      ${e.seconds ? `<dt>Length</dt><dd>${fmtLen(e.seconds)}</dd>` : ''}<dt>Amount</dt><dd>${money(e.amount)}</dd>${e.notes ? `<dt>Notes</dt><dd>${esc(e.notes)}</dd>` : ''}</dl>
      ${FIN_TIPS[e.codeStatus] ? `<p class="small muted">${esc(FIN_TIPS[e.codeStatus])}</p>` : ''}
      <div class="stage-list" style="margin-top:12px">
        ${editable && e.status !== 'Removed' && e.code && e.codeStatus !== 'Confirmed' && e.source === 'YouTube' ? `<button data-fa="confirm">✓ Confirm ${esc(e.code)}</button>` : ''}
        ${editable ? '<button data-fa="code">Set code…</button>' : ''}
        ${e.link ? `<button data-fa="link">${e.source === 'YouTube' ? 'Open on YouTube' : 'Open link'}</button>` : ''}
        ${editable && !paid ? `<button data-fa="type">Count as ${other} (${money(other === 'Short' ? d.settings.shortRate : d.settings.videoRate)})</button>` : ''}
        ${editable && !paid ? (e.status !== 'Removed' ? '<button data-fa="remove">Remove (not mine)</button>' : '<button data-fa="putback">Put back</button>') : ''}
        ${editable && !paid && e.source === 'Manual' ? '<button data-fa="delete" style="color:var(--danger)">Delete</button>' : ''}
      </div>${paid ? '<p class="small faint">This month is paid, so it\'s locked.</p>' : ''}`;
    const m = modal(esc(e.title), body, null, 'narrow');
    m.el.querySelectorAll('[data-fa]').forEach((b) => b.onclick = async () => {
      const a = b.dataset.fa;
      if (a === 'link') { window.open(e.link, '_blank', 'noopener'); return; }
      m.close();
      if (a === 'confirm') await finAct('Confirming code…', 'finoggin.confirm', { key });
      if (a === 'code') finCodePicker(e);
      if (a === 'type') await finAct('Changing type…', 'finoggin.setType', { key, type: other });
      if (a === 'remove') await finAct('Removing…', 'finoggin.removed', { key, removed: true });
      if (a === 'putback') await finAct('Putting back…', 'finoggin.removed', { key, removed: false });
      if (a === 'delete' && await confirmBox('Delete this item?', '"' + e.title + '" will be removed from the tracker.', 'Delete', true)) await finAct('Deleting…', 'finoggin.delete', { key });
    });
  }

  function finCodeOptions(keep) {
    const d = finState.data;
    const used = new Set(d.entries.filter((x) => x.code && x.status !== 'Removed').map((x) => x.code));
    return d.codes.filter((c) => !used.has(c.code) || c.code === keep)
      .map((c) => `<option value="${esc(c.code)}">${esc(c.code)} · ${c.length ? fmtLen(c.length) : c.exports ? 'export processing' : 'no export yet'}</option>`).join('');
  }

  function finCodePicker(e) {
    const prefix = finState.data.settings.codePrefix;
    const body = `<p class="muted small" style="margin-top:0">Pick one of your ${esc(prefix)} folders, or type a code. Leave blank to clear it.</p>
      <label class="field"><span>Code</span><input type="text" id="fc-code" list="fc-list" value="${esc(e.code || '')}" placeholder="e.g. ${esc(prefix)}-114" autocomplete="off"></label>
      <datalist id="fc-list">${finCodeOptions(e.code)}</datalist>
      ${e.seconds ? `<p class="small faint">This upload is ${fmtLen(e.seconds)} long.</p>` : ''}`;
    const m = modal('Set code', body, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="fc-save">Save</button>', 'narrow');
    m.el.querySelector('#fc-save').onclick = async () => { const code = m.el.querySelector('#fc-code').value.trim(); m.close(); await finAct('Saving code…', 'finoggin.setCode', { key: e.key, code }); };
  }

  function finAddForm() {
    const prefix = finState.data.settings.codePrefix;
    const [y, mo] = finState.month.split('-').map(Number);
    const today = new Date();
    const def = (today.getFullYear() === y && today.getMonth() + 1 === mo) ? iso(today) : `${y}-${pad(mo)}-01`;
    const body = `<form id="faform"><div class="row2"><label class="field"><span>Went live</span><input type="date" name="liveDate" value="${def}"></label>
      <label class="field"><span>Type</span><select name="type"><option>Video</option><option>Short</option></select></label></div>
      <label class="field"><span>Title *</span><input type="text" name="title"></label>
      <label class="field"><span>Code</span><input type="text" name="code" list="fa-list" placeholder="e.g. ${esc(prefix)}-114 (optional)" autocomplete="off"></label><datalist id="fa-list">${finCodeOptions('')}</datalist>
      <label class="field"><span>Link</span><input type="text" name="link" placeholder="Optional"></label>
      <label class="field"><span>Notes</span><textarea name="notes" rows="2"></textarea></label></form>`;
    const m = modal('Add a video or Short', body, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="fa-save">Add</button>', 'narrow');
    m.el.querySelector('#fa-save').onclick = async () => {
      const fd = new FormData(m.el.querySelector('#faform'));
      const v = (k) => String(fd.get(k) || '').trim();
      if (!v('title')) { toast('Give it a title so you can recognise it later.', 'warning'); return; }
      m.close();
      const ld = parseDate(v('liveDate'));
      if (ld) finState.month = monthKeyOf(ld);
      await finAct('Adding…', 'finoggin.add', { liveDate: v('liveDate'), type: v('type'), title: v('title'), code: v('code'), link: v('link'), notes: v('notes') });
    };
  }

  async function finTogglePaid() {
    const month = finState.month;
    const d = finState.data;
    if (d.months[month] && d.months[month].paid) {
      if (await confirmBox('Unmark ' + monthLabel(month) + ' as paid?', 'The month will be unlocked so it can be changed.', 'Unmark')) await finAct('Updating month…', 'finoggin.paid', { month, paid: false });
      return;
    }
    const t = finTotals(month);
    const extra = t.check ? ` ${t.check} upload(s) still need checking and will be locked as they are.` : '';
    if (await confirmBox('Mark ' + monthLabel(month) + ' as paid?', `Videos: ${t.videos} · Shorts: ${t.shorts} · Total: ${money(t.amount)}. The month will be locked so nothing in it changes by accident.${extra}`, 'Mark paid')) {
      await finAct('Marking month paid…', 'finoggin.paid', { month, paid: true });
    }
  }

  function finSettingsForm() {
    const s = finState.data.settings;
    const body = `<form id="fsform"><label class="field"><span>Finoggin channel (@handle or link)</span><input type="text" name="channel" value="${esc(s.channel)}"></label>
      <label class="field"><span>Drive folder with your FNG folders (link or ID)</span><input type="text" name="driveFolderId" value="${esc(s.driveFolderId)}"></label>
      <div class="row2"><label class="field"><span>Code prefix</span><input type="text" name="codePrefix" value="${esc(s.codePrefix)}"></label>
      <label class="field"><span>Track from</span><input type="date" name="trackFrom" value="${esc(iso(parseDate(s.trackFrom)))}"></label></div>
      <div class="row2"><label class="field"><span>£ per video</span><input type="number" step="0.01" name="videoRate" value="${esc(s.videoRate)}"></label>
      <label class="field"><span>£ per Short</span><input type="number" step="0.01" name="shortRate" value="${esc(s.shortRate)}"></label></div>
      <p class="small faint">Each item keeps the price it was logged at. These settings are separate from the desktop app's.</p></form>`;
    const m = modal('Finoggin settings', body, '<button class="btn" data-close>Cancel</button><button class="btn primary" id="fs-save">Save</button>', 'narrow');
    m.el.querySelector('#fs-save').onclick = async () => {
      const fd = new FormData(m.el.querySelector('#fsform'));
      const settings = {}; ['channel', 'driveFolderId', 'codePrefix', 'trackFrom', 'videoRate', 'shortRate'].forEach((k) => { settings[k] = String(fd.get(k) || '').trim(); });
      m.close();
      if (await finAct('Saving settings…', 'finoggin.settings', { settings })) finSync(false);
    };
  }

  // ------------------------------------------------------------------ USERS
  let usersCache = null;
  const PRESETS = {
    'View only': ['projects_view', 'ideas_view', 'scheduler_view'],
    'Editor': ['projects_view', 'ideas_view', 'scheduler_view', 'scheduler_edit'],
    'Manager': ['projects_view', 'projects_edit', 'reviews', 'ideas_view', 'ideas_edit', 'scheduler_view', 'scheduler_edit', 'archive_view', 'finoggin_view'],
  };
  function renderUsers() {
    const list = usersCache ? usersCache.users.map((u) => `<div class="item" data-user="${esc(u.email)}"><div class="main">
        <div class="title">${esc(u.name || u.email)}</div><div class="sub"><span>${esc(u.email)}</span>
        ${u.active ? '' : '<span class="badge" style="--c:#F08A97">Disabled</span>'}<span class="faint">${Object.values(u.perms).filter(Boolean).length} permission(s)</span></div></div></div>`).join('') : '';
    return topbar('Users', `<button class="btn primary" id="new-user">${svg('plus')}<span>Add user</span></button>`) +
      `<div class="panel"><h3>Owner</h3><div class="muted">${esc(usersCache ? usersCache.owner : state.me.email)} always has full access.</div></div>
      <div class="list">${usersCache ? (list || '<div class="empty">No other users yet. Add someone and pick what they can see and do.</div>') : '<div class="loading"><div class="spinner"></div></div>'}</div>`;
  }
  async function loadUsers(force) {
    if (usersCache && !force) return;
    try { usersCache = await api('users.list'); if (state.view === 'users') { $('#main').innerHTML = renderUsers(); bindTop(); renderSync(); } } catch (e) { toast(e.message, 'error'); }
  }
  function bindUsers() {
    const n = $('#new-user'); if (n) n.onclick = () => userForm(null);
    document.querySelectorAll('[data-user]').forEach((el) => el.onclick = () => userForm(usersCache.users.find((u) => u.email === el.dataset.user)));
  }
  function userForm(u) {
    const perms = (u && u.perms) || {};
    const body = `<form id="uform"><div class="row2"><label class="field"><span>Email (Google account)</span><input type="email" name="email" value="${esc(u ? u.email : '')}" ${u ? 'disabled' : ''}></label>
      <label class="field"><span>Name</span><input type="text" name="name" value="${esc(u ? u.name : '')}"></label></div>
      <label class="check" style="margin-bottom:14px"><input type="checkbox" name="active" ${!u || u.active ? 'checked' : ''}>Access enabled</label>
      <div class="section-label">Quick presets</div><div class="toolbar">${Object.keys(PRESETS).map((k) => `<button type="button" class="btn small" data-preset="${k}">${k}</button>`).join('')}</div>
      <div class="section-label">Permissions</div>
      <div class="perm-grid">${(state.me.permissions || []).map((p) => `<label class="check"><input type="checkbox" name="perm_${p.key}" ${perms[p.key] ? 'checked' : ''}>${esc(p.label)}</label>`).join('')}</div></form>`;
    const foot = (u ? '<button class="btn danger" id="u-del">Remove</button><span class="grow"></span>' : '') + '<button class="btn" data-close>Cancel</button><button class="btn primary" id="u-save">Save</button>';
    const m = modal(u ? 'Edit user' : 'Add user', body, foot, 'wide');
    const form = m.el.querySelector('#uform');
    m.el.querySelectorAll('[data-preset]').forEach((b) => b.onclick = () => {
      (state.me.permissions || []).forEach((p) => { form.elements['perm_' + p.key].checked = PRESETS[b.dataset.preset].includes(p.key); });
    });
    m.el.querySelector('#u-save').onclick = async () => {
      const user = { email: u ? u.email : form.elements.email.value.trim(), name: form.elements.name.value.trim(), active: form.elements.active.checked, perms: {} };
      (state.me.permissions || []).forEach((p) => { user.perms[p.key] = form.elements['perm_' + p.key].checked; });
      m.close();
      try { await act('Saving user…', 'users.save', { user }, { success: 'User saved', refresh: false }); await loadUsers(true); } catch (e) { /* shown */ }
    };
    const d = m.el.querySelector('#u-del');
    if (d) d.onclick = async () => {
      if (!(await confirmBox('Remove ' + u.email + '?', 'They will lose access straight away.', 'Remove', true))) return;
      m.close();
      try { await act('Removing…', 'users.delete', { email: u.email }, { success: 'User removed', refresh: false }); await loadUsers(true); } catch (e) { /* shown */ }
    };
  }

  // ------------------------------------------------------------------ modal + dialogs
  function modal(titleHtml, bodyHtml, footHtml, size) {
    const ov = document.createElement('div');
    ov.className = 'overlay';
    ov.innerHTML = `<div class="modal ${size || ''}" role="dialog" aria-modal="true"><div class="modal-head"><h2>${titleHtml}</h2><button class="btn icon ghost" data-close aria-label="Close">${svg('close')}</button></div>
      <div class="modal-body">${bodyHtml}</div>${footHtml ? `<div class="modal-foot">${footHtml}</div>` : ''}</div>`;
    document.body.appendChild(ov);
    document.body.style.overflow = 'hidden';
    const close = () => { ov.remove(); if (!document.querySelector('.overlay')) document.body.style.overflow = ''; document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape' && ov === [...document.querySelectorAll('.overlay')].pop()) close(); };
    document.addEventListener('keydown', onKey);
    ov.addEventListener('click', (e) => { if (e.target === ov || e.target.closest('[data-close]')) close(); });
    return { el: ov, close };
  }

  function confirmBox(title, text, okLabel, danger) {
    return new Promise((resolve) => {
      const m = modal(esc(title), `<p style="margin:0" class="muted">${esc(text)}</p>`,
        `<button class="btn" data-close>Cancel</button><button class="btn ${danger ? 'danger' : 'primary'}" id="cb-ok">${esc(okLabel || 'OK')}</button>`, 'narrow');
      let answered = false;
      m.el.querySelector('#cb-ok').onclick = () => { answered = true; m.close(); resolve(true); };
      new MutationObserver((_, obs) => { if (!document.body.contains(m.el)) { obs.disconnect(); if (!answered) resolve(false); } }).observe(document.body, { childList: true });
    });
  }

  function promptBox(title, text, value, okLabel, multiline) {
    return new Promise((resolve) => {
      const input = multiline ? `<textarea id="pb-in" rows="5">${esc(value)}</textarea>` : `<input type="text" id="pb-in" value="${esc(value)}">`;
      const m = modal(esc(title), `<p class="muted" style="margin-top:0">${esc(text)}</p>${input}`,
        `<button class="btn" data-close>Cancel</button><button class="btn primary" id="pb-ok">${esc(okLabel || 'OK')}</button>`, 'narrow');
      let answered = false;
      const inp = m.el.querySelector('#pb-in'); setTimeout(() => inp.focus(), 50);
      m.el.querySelector('#pb-ok').onclick = () => {
        const v = inp.value.trim(); if (!v) { toast('Please write something first.', 'warning'); return; }
        answered = true; m.close(); resolve(v);
      };
      new MutationObserver((_, obs) => { if (!document.body.contains(m.el)) { obs.disconnect(); if (!answered) resolve(null); } }).observe(document.body, { childList: true });
    });
  }

  function typedConfirm(title, text, expected) {
    return new Promise((resolve) => {
      const m = modal(esc(title), `<p class="muted" style="margin-top:0">${esc(text)}</p><label class="field"><span>Type ${esc(expected)} to confirm</span><input type="text" id="tc-in" autocomplete="off"></label>`,
        `<button class="btn" data-close>Cancel</button><button class="btn danger" id="tc-ok" disabled>Delete</button>`, 'narrow');
      let answered = false;
      const inp = m.el.querySelector('#tc-in'), ok = m.el.querySelector('#tc-ok');
      inp.oninput = () => { ok.disabled = inp.value.trim() !== expected; };
      ok.onclick = () => { answered = true; m.close(); resolve(true); };
      new MutationObserver((_, obs) => { if (!document.body.contains(m.el)) { obs.disconnect(); if (!answered) resolve(false); } }).observe(document.body, { childList: true });
    });
  }

  // ------------------------------------------------------------------ go
  $('#signout').onclick = signOut;
  window.addEventListener('resize', () => document.querySelectorAll('.mobile-only').forEach((el) => { el.style.display = window.innerWidth <= 820 ? '' : 'none'; }));
  document.addEventListener('visibilitychange', () => {
    // Coming back to the app after a while: pull fresh data.
    if (document.visibilityState === 'visible' && state.me && state.data && !state.loading && !document.querySelector('.overlay')) {
      if (Date.now() - (state.lastLoad || 0) > 2 * 60 * 1000) load(true);
    }
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  try { const t = localStorage.getItem(TOKEN_KEY); if (validToken(t)) state.token = t; } catch (e) { /* ignore */ }
  initGoogle();
})();
