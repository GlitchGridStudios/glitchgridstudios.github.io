/* GlitchGrid v3 — web app on Supabase.
 * Plain JS, no build step. Data rules (approvals, handovers, reviews, permissions) live in the
 * database, so this file only shows things and calls the database functions. */
(function () {
  'use strict';

  const CFG = window.GG_CONFIG || {};
  const TEST = window.GG_TEST || null;   // set only by the local test harness
  let sb = null;

  const VIDEO_STAGES = ['Ready to Record', 'Awaiting Footage', 'Ready to Edit', 'Editing', 'QC', 'Revisions', 'Awaiting Shorts', 'Ready to Upload', 'Scheduled', 'Completed'];
  const VIDEO_DONE = ['Ready to Upload', 'Scheduled', 'Completed'];   // the Completed group: ready to schedule, scheduled, live
  const PRE_EDIT = ['Ready to Record', 'Awaiting Footage'];
  const IDEA_COLS = [['new', 'New ideas'], ['pending', 'Pending approval'], ['prep', 'Preparation']];   // ready ideas go straight to the pipeline
  const STATUS_LABEL = { none: 'No approval', pending: 'Pending approval', single: 'Single approved', double: 'Double approved', feedback: 'Feedback provided' };
  const EDIT_LABEL = { not_started: 'Not started', in_progress: 'In progress', pending_review: 'Pending review', adjustments: 'Adjustments', complete: 'Complete' };
  const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', production_manager: 'Production manager', editor: 'Editor', contributor: 'Contributor', member: 'Member' };
  const ACCESS_LEVELS = ['admin', 'production_manager', 'editor', 'contributor', 'member'];
  const TASK_STATUS = { todo: 'To do', in_progress: 'In progress', review: 'Waiting for review', changes: 'Changes requested', done: 'Done' };
  const TASK_COLS = [['todo', 'To do'], ['in_progress', 'In progress'], ['changes', 'Changes requested'], ['review', 'Waiting for review'], ['done', 'Done']];
  // The idea brief. Each workspace can change this template in Settings → Layout.
  const DEFAULT_BRIEF = [{ key: 'idea', label: 'Idea', type: 'long' }, { key: 'draft_package', label: 'Draft package', type: 'long' },
    { key: 'recording_notes', label: 'Recording notes', type: 'long' }, { key: 'inspiration', label: 'Inspiration', type: 'long' }];
  const FIELD_TYPES = [['long', 'Long text'], ['text', 'Short text'], ['link', 'Link'], ['images', 'Images'], ['number', 'Number'], ['date', 'Date'], ['select', 'Dropdown'], ['check', 'Tick box']];
  const OPTIONAL_STAGES = ['Awaiting Footage', 'QC', 'Revisions', 'Awaiting Shorts', 'Scheduled'];   // stages a workspace can switch off

  const S = {
    user: null, me: null, workspaces: [], ws: null, access: null,
    channels: [], members: [], profiles: {}, ideas: [], votes: [], projects: [],
    tag: null, view: null, channel: 'all', ideaCol: 'pending', pipeCol: 'record', pipeTab: 'board', editsFilter: 'active', settingsTab: 'workspace',
    finMonth: null, modalOpen: false, rt: null, notifs: [], nrt: null,
    tasks: [], roles: [], memberRoles: [], taskTypes: [], taskType: 'all', taskWho: 'all', payView: 'editing',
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
  // Workspace layout (Settings → Layout). Empty settings mean the main GlitchGrid layout.
  const wsSet = () => (S.ws && S.ws.settings) || {};
  const L = () => wsSet().layout || {};
  // Custom workspaces have their own types, columns and stages (Settings → Layout); video workspaces use the GlitchGrid setup.
  const isCustom = () => wsSet().kind === 'custom';
  const pipeSetup = () => wsSet().pipeline || { columns: [], stages: [] };
  const stages = () => {
    if (!isCustom()) return VIDEO_STAGES;
    const cols = (pipeSetup().columns || []).map((c) => c.key); const st = pipeSetup().stages || [];
    return st.map((x, i) => [x, i]).sort((a, b) => (cols.indexOf(a[0].column) - cols.indexOf(b[0].column)) || a[1] - b[1]).map(([x]) => x.name);
  };
  const isDone = (st) => isCustom() ? (pipeSetup().stages || []).some((x) => x.name === st && ((pipeSetup().columns || []).find((c) => c.key === x.column) || {}).done) : VIDEO_DONE.includes(st);
  const itemTypes = () => isCustom() ? (wsSet().types && wsSet().types.length ? wsSet().types : [{ name: 'Item', color: '#8b7cf6' }]) : [{ name: 'Long', color: typeColorV('Long') }, { name: 'Short', color: typeColorV('Short') }];
  const typeOptions = () => itemTypes().map((t) => [t.name, t.name]);
  const wsTags = () => wsSet().tags || [];
  const tagColor = (t) => (wsTags().find((x) => x.name === t) || {}).color || '#9095a3';
  const tagChips = (tags) => (tags || []).map((t) => `<span class="chip tag" style="--tc:${esc(tagColor(t))}">${esc(t)}</span>`).join('');
  const chanWord = (plural) => { const w = (L().group_label || (isCustom() ? 'Group' : 'Channel')).trim(); return plural ? (w.endsWith('s') ? w : w + 's') : w; };
  const itemWord = () => (L().item_label || (isCustom() ? 'Item' : 'Video')).trim();
  const tabOn = (id) => !(L().tabs && L().tabs[id] && L().tabs[id].on === false);
  const tabLabel = (id, def) => (L().tabs && L().tabs[id] && L().tabs[id].label) || def;
  const stLabel = (st) => (!isCustom() && L().stages && L().stages[st]) || st;
  const stageOff = (st) => !isCustom() && (L().hidden_stages || []).includes(st);
  const ideaCols = () => IDEA_COLS.map(([k, l]) => [k, (L().idea_cols && L().idea_cols[k]) || l]);
  const colName = (k) => k === 'sent' ? 'Pipeline' : ((ideaCols().find((c) => c[0] === k) || [])[1] || k);
  const briefTpl = () => { const t = wsSet().brief_template; return Array.isArray(t) && t.length ? t : DEFAULT_BRIEF; };
  // Content type colours (Settings → Layout); tags and calendar blocks use them.
  const DEFAULT_TYPE_COLORS = { Long: '#8b7cf6', Short: '#f2836f' };
  const typeColorV = (t) => (wsSet().type_colors || {})[t] || DEFAULT_TYPE_COLORS[t] || '#9095a3';
  const typeColor = (t) => isCustom() ? ((wsSet().types || []).find((x) => x.name === t) || {}).color || '#9095a3' : typeColorV(t);
  const typeChip = (t) => `<span class="chip lg tchip" style="--tc:${esc(typeColor(t))}">${esc(t)}</span>`;
  const payRates = () => Object.assign({ video_plus_short: 31, extra_short: 8, short_only: 8 }, wsSet().payments || {});
  const monthName = (m) => new Date(m + '-01T12:00:00').toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  // Months a video can be moved to for payment: a few either side of when it completed (or now).
  const payMonthOptions = (p) => { const base = (p.date_completed || today()).slice(0, 7); const auto = p.date_completed ? 'With its package (' + monthName(base) + ')' : 'When the package completes';
    return [['', auto]].concat([-2, -1, 0, 1, 2].map((i) => shiftMonth(base, i)).map((mo) => [mo, monthName(mo)])); };
  const shiftMonth = (m, step) => { const [y, mo] = m.split('-').map(Number); const i = y * 12 + (mo - 1) + step; return `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`; };
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2));
  async function saveWsSettings(patch, wsId) {
    const w = S.workspaces.find((x) => x.id === (wsId || S.ws.id));
    const settings = Object.assign({}, (w && w.settings) || {}, patch);
    const rows = await db.update('workspaces', { id: w.id }, { settings });
    Object.assign(w, rows[0] || { settings });
    if (S.ws && S.ws.id === w.id && S.ws !== w) Object.assign(S.ws, rows[0] || { settings });
  }
  // Reload the workspace list without losing the link to the one that's open.
  async function reloadWorkspaces() {
    S.workspaces = await db.list('workspaces', { order: [['created_at', true]] });
    if (S.ws) { const cur = S.workspaces.find((w) => w.id === S.ws.id); if (cur) S.ws = cur; }
    return S.workspaces;
  }

  // ------------------------------------------------------------------ files (images in briefs and comments, payment PDFs)
  // Private bucket "files"; every path starts with the workspace id.
  const urlCache = {};
  async function uploadFile(file, folder, name) {
    if (file.size > 25 * 1024 * 1024) throw new Error('That file is over 25 MB.');
    const ext = (name || file.name || '').split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '') || (file.type.split('/')[1] || 'bin');
    const path = `${S.ws.id}/${folder}/${name || uuid() + '.' + ext}`;
    if (TEST) {
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
      await db.call({ op: 'upload', path, data });
    } else {
      const { error } = await sb.storage.from('files').upload(path, file, { contentType: file.type || undefined, upsert: !!name });
      if (error) throw error;
    }
    return path;
  }
  async function fileUrls(paths) {
    const now = Date.now();
    const need = Array.from(new Set(paths)).filter((p) => !urlCache[p] || urlCache[p].until < now);
    if (need.length) {
      if (TEST) { const r = await db.call({ op: 'signed', paths: need }); need.forEach((p) => { urlCache[p] = { url: r[p], until: now + 3e6 }; }); }
      else {
        const { data, error } = await sb.storage.from('files').createSignedUrls(need, 3600);
        if (error) throw error;
        (data || []).forEach((d) => { if (d.signedUrl) urlCache[d.path] = { url: d.signedUrl, until: now + 3e6 }; });
      }
    }
    return Object.fromEntries(paths.map((p) => [p, urlCache[p] && urlCache[p].url]));
  }
  async function fileLink(path, download) {
    if (TEST) return (await fileUrls([path]))[path];
    const { data, error } = await sb.storage.from('files').createSignedUrl(path, 600, download ? { download } : undefined);
    if (error) throw error;
    return data.signedUrl;
  }
  async function listFiles(prefix) {   // every file under a folder, at any depth
    if (TEST) return db.call({ op: 'lsfiles', prefix });
    const out = [];
    const walk = async (dir) => {
      const { data, error } = await sb.storage.from('files').list(dir, { limit: 1000 });
      if (error) throw error;
      for (const f of data || []) { if (f.id) out.push(dir + '/' + f.name); else await walk(dir + '/' + f.name); }
    };
    await walk(prefix);
    return out;
  }
  async function removeFiles(paths) {
    for (let i = 0; i < paths.length; i += 100) {
      const part = paths.slice(i, i + 100);
      if (TEST) await db.call({ op: 'rmfiles', paths: part });
      else { const { error } = await sb.storage.from('files').remove(part); if (error) throw error; }
    }
  }
  // Fill in <img data-gg="path"> once their links are ready; clicking one opens it large.
  async function hydrate(root) {
    const imgs = $$('img[data-gg]:not([src])', root);
    if (!imgs.length) return;
    try {
      const urls = await fileUrls(imgs.map((i) => i.dataset.gg));
      imgs.forEach((i) => { if (urls[i.dataset.gg]) i.src = urls[i.dataset.gg]; else i.alt = 'Image unavailable'; });
    } catch (e) { console.warn(e); }
    imgs.forEach((i) => { i.onclick = (e) => { e.stopPropagation(); if (i.src) lightbox(i.src); }; });
  }
  function lightbox(src) {
    const ov = document.createElement('div');
    ov.className = 'overlay lightbox';
    ov.innerHTML = `<img src="${esc(src)}" alt=""><button class="btn icon" aria-label="Close">${svg('x')}</button>`;
    ov.onclick = () => ov.remove();
    document.body.appendChild(ov);
  }
  // ------------------------------------------------------------------ formatted text
  // Text is stored as plain text with a few light marks, so it stays readable anywhere:
  //   **bold**  *italic*  ++underline++  ~~strike~~  "## " heading  "- " bullet  "1. " numbered
  //   "- [ ] " / "- [x] " checklist  ![image](gg:<path>) image. Links become clickable, and
  //   YouTube and image links also show a preview under the line.
  const IMG_TOKEN = /!\[[^\]]*\]\(gg:([^)\s]+)\)/g;
  const URL_RE = /\bhttps?:\/\/[^\s<>"]+/g;
  function ytId(u) {
    const m = String(u).match(/(?:youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([\w-]{11})/);
    return m ? { id: m[1], short: /\/shorts\//.test(u) } : null;
  }
  const isImgUrl = (u) => /^https?:\/\/[^?#\s]+\.(png|jpe?g|gif|webp|avif)(\?[^\s]*)?$/i.test(u);
  function linkHtml(url) {
    const yt = ytId(url);
    return `<a href="${esc(url)}" target="_blank" rel="noopener">${yt ? '▶ ' : ''}${esc(url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60))}${url.length > 68 ? '…' : ''}</a>`;
  }
  function embedHtml(url) {
    const yt = ytId(url);
    if (yt) return `<div class="embed yt${yt.short ? ' short' : ''}" data-yt="${yt.id}" role="button" tabindex="0" aria-label="Play video"><img src="https://i.ytimg.com/vi/${yt.id}/hqdefault.jpg" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><span class="play">${svg('play')}</span></div>`;
    if (isImgUrl(url)) return `<a class="embed pic" href="${esc(url)}" target="_blank" rel="noopener"><img src="${esc(url)}" alt="" loading="lazy" referrerpolicy="no-referrer"></a>`;
    return '';
  }
  // Light marks inside a line. mode 'view' makes links and images; 'edit' is for the editor.
  function inlineFmt(raw, mode) {
    const keep = []; const ph = (h) => '\u0001' + (keep.push(h) - 1) + '\u0001';
    const urls = [];
    let t = String(raw);
    t = t.replace(IMG_TOKEN, (m, p) => (mode === 'view' ? ph(`<img class="rimg" data-gg="${esc(p)}" alt="">`) : ''));
    t = t.replace(URL_RE, (u) => {
      const trail = (u.match(/[.,!?;:)\]]+$/) || [''])[0];
      const url = trail ? u.slice(0, -trail.length) : u;
      if (mode !== 'view') return ph(esc(url)) + trail;
      urls.push(url); return ph(linkHtml(url)) + trail;
    });
    t = esc(t)
      .replace(/\*\*(\S(?:[^\u0001]*?\S)?)\*\*/g, '<b>$1</b>')
      .replace(/\+\+(\S(?:[^\u0001]*?\S)?)\+\+/g, '<u>$1</u>')
      .replace(/~~(\S(?:[^\u0001]*?\S)?)~~/g, '<s>$1</s>')
      .replace(/(^|[^*\w])\*(?!\s)([^*\u0001]*?\S)\*(?!\w)/g, '$1<i>$2</i>');
    t = t.replace(/\u0001(\d+)\u0001/g, (m, i) => keep[+i]);
    return { html: t, urls };
  }
  // Split text into blocks: headings, list items (bullet / numbered / check), lines and gaps.
  function textBlocks(text) {
    return String(text == null ? '' : text).replace(/\r/g, '').split('\n').map((line) => {
      let m;
      if ((m = line.match(/^(\s*)[-*•]\s\[( |x|X)\]\s?(.*)$/))) return { t: 'ck', lv: Math.min(2, Math.floor(m[1].length / 2)), done: m[2] !== ' ', s: m[3] };
      if ((m = line.match(/^(\s*)[-*•]\s(.*)$/))) return { t: 'ul', lv: Math.min(2, Math.floor(m[1].length / 2)), s: m[2] };
      if ((m = line.match(/^(\s*)\d+[.)]\s(.*)$/))) return { t: 'ol', lv: Math.min(2, Math.floor(m[1].length / 2)), s: m[2] };
      if ((m = line.match(/^#{1,3}\s(.*)$/))) return { t: 'h', s: m[1] };
      if (!line.trim()) return { t: 'gap' };
      return { t: 'p', s: line };
    });
  }
  function blocksHtml(text, mode) {
    const bl = textBlocks(text); const out = []; let i = 0;
    const embeds = (urls) => (mode === 'view' ? urls.map(embedHtml).join('') : '');
    while (i < bl.length) {
      const b = bl[i];
      if (b.t === 'ul' || b.t === 'ol' || b.t === 'ck') {
        const tag = b.t === 'ol' ? 'ol' : 'ul'; const items = [];
        while (i < bl.length && bl[i].t === b.t) {
          const x = bl[i++]; const f = inlineFmt(x.s, mode);
          items.push(`<li${x.lv ? ` class="lv${x.lv}"` : ''}${x.t === 'ck' ? ` data-done="${x.done ? 1 : 0}"` : ''}>${f.html || (mode === 'edit' ? '<br>' : '')}${embeds(f.urls)}</li>`);
        }
        out.push(`<${tag}${b.t === 'ck' ? ' class="ck"' : ''}>${items.join('')}</${tag}>`);
        continue;
      }
      i++;
      if (b.t === 'gap') { out.push(mode === 'edit' ? '<div><br></div>' : '<div class="gap"></div>'); continue; }
      const f = inlineFmt(b.s, mode);
      if (b.t === 'h') out.push(`<h3>${f.html || '<br>'}</h3>${embeds(f.urls)}`);
      else if (mode === 'edit') out.push(`<div>${f.html || '<br>'}</div>`);
      else out.push(`<div class="ln">${f.html}</div>${embeds(f.urls)}`);
    }
    return out.join('');
  }
  function rich(text) {
    const s = String(text == null ? '' : text);
    if (!s.trim()) return '';
    return `<div class="fmt">${blocksHtml(s, 'view')}</div>`;
  }
  // Plain words without the marks (for short previews).
  function plainText(text) {
    return String(text || '').replace(IMG_TOKEN, '').replace(/\*\*|\+\+|~~/g, '').replace(/^\s*(#{1,3}|[-*•](\s\[[ xX]\])?|\d+[.)])\s/gm, '').trim();
  }
  // Editor contents back to text with marks.
  function serializeRte(root) {
    const lines = []; let cur = '';
    const flush = () => { lines.push(cur); cur = ''; };
    const wrap = (mark, inner) => { const lead = inner.match(/^\s*/)[0], trail = inner.match(/\s*$/)[0], core = inner.trim(); return core && !/\n/.test(core) ? lead + mark + core + mark + trail : inner; };
    const styleOf = (el) => { const st = el.style || {}; return { b: /^(bold|[6-9]00)$/.test(st.fontWeight || ''), nb: /^(normal|[1-4]00)$/.test(st.fontWeight || ''), i: st.fontStyle === 'italic', u: /underline/.test(st.textDecoration || st.textDecorationLine || ''), s: /line-through/.test(st.textDecoration || st.textDecorationLine || '') }; };
    function inline(node) {
      if (node.nodeType === 3) return node.nodeValue.replace(/ /g, ' ').replace(/\n/g, ' ');
      if (node.nodeType !== 1) return '';
      const tag = node.tagName.toLowerCase();
      if (tag === 'br') return '\n';
      if (tag === 'img' || tag === 'style' || tag === 'script') return '';
      let inner = Array.from(node.childNodes).map(inline).join('');
      const st = styleOf(node);
      if ((tag === 'b' || tag === 'strong' || st.b) && !st.nb) inner = wrap('**', inner);
      if (tag === 'i' || tag === 'em' || st.i) inner = wrap('*', inner);
      if (tag === 'u' || st.u) inner = wrap('++', inner);
      if (tag === 's' || tag === 'strike' || tag === 'del' || st.s) inner = wrap('~~', inner);
      if (tag === 'a') { const href = node.getAttribute('href') || ''; const txt = inner.trim(); if (/^https?:/.test(href) && txt && txt !== href && !txt.startsWith('http')) inner = txt + ' ' + href; }
      return inner;
    }
    const pushInline = (str) => { const parts = str.split('\n'); parts.forEach((x, k) => { cur += x; if (k < parts.length - 1) flush(); }); };
    function block(node, listCtx) {
      if (node.nodeType === 3) { pushInline(inline(node)); return; }
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toLowerCase();
      if (tag === 'ul' || tag === 'ol') {
        if (cur) flush();
        const ck = node.classList.contains('ck') || (listCtx && listCtx.ck && tag === 'ul');
        const depth = listCtx ? listCtx.depth + 1 : 0; let n = 0;
        Array.from(node.children).forEach((li) => {
          if (li.tagName.toLowerCase() !== 'li') { block(li, listCtx); return; }
          n++;
          const pad = '  '.repeat(Math.min(2, depth + (li.classList.contains('lv2') ? 2 : li.classList.contains('lv1') ? 1 : 0)));
          const mark = ck ? `- [${li.dataset.done === '1' ? 'x' : ' '}] ` : tag === 'ol' ? `${n}. ` : '- ';
          const own = []; const nested = [];
          Array.from(li.childNodes).forEach((c) => (c.nodeType === 1 && /^(ul|ol)$/i.test(c.tagName) ? nested : own).push(c));
          const txt = own.map(inline).join('').replace(/\n+$/, '').replace(/\n/g, ' ');
          lines.push(pad + mark + txt.trim());
          nested.forEach((c) => block(c, { depth: depth + 1, ck }));
        });
        return;
      }
      if (/^h[1-6]$/.test(tag)) { if (cur) flush(); lines.push('## ' + inline(node).replace(/\n/g, ' ').trim()); return; }
      if (/^(div|p|section|article|blockquote|li|pre)$/.test(tag)) {
        if (cur) flush();
        const hasBlock = Array.from(node.children).some((c) => /^(div|p|ul|ol|h[1-6]|section|blockquote|pre)$/i.test(c.tagName));
        if (hasBlock) Array.from(node.childNodes).forEach((c) => block(c, listCtx));
        else { const txt = inline(node); pushInline(txt.endsWith('\n') ? txt.slice(0, -1) : txt); }
        flush();
        return;
      }
      pushInline(inline(node));
    }
    Array.from(root.childNodes).forEach((c) => block(c, null));
    if (cur) flush();
    return lines.join('\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
  }
  // A formatting editor laid over a (hidden) text box; the box keeps the text with marks.
  const RTE_TOOLS = [['bold', 'fbold', 'Bold (Ctrl+B)'], ['italic', 'fitalic', 'Italic (Ctrl+I)'], ['underline', 'funder', 'Underline (Ctrl+U)'], ['strikeThrough', 'fstrike', 'Strikethrough'], ['|'],
    ['heading', 'fhead', 'Heading'], ['insertUnorderedList', 'flist', 'Bullet list'], ['insertOrderedList', 'fol', 'Numbered list'], ['checklist', 'fcheck', 'Checklist'], ['|'], ['removeFormat', 'fclear', 'Clear formatting']];
  function richEditor(ta, setNative) {
    const lab = ta.closest('label');
    if (lab) { const d = document.createElement('div'); d.className = lab.className; while (lab.firstChild) d.appendChild(lab.firstChild); lab.replaceWith(d); }
    const wrapEl = document.createElement('div'); wrapEl.className = 'rte-wrap';
    wrapEl.innerHTML = `<div class="rte-bar" role="toolbar" aria-label="Formatting">${RTE_TOOLS.map((t) => t[0] === '|' ? '<span class="rte-sep"></span>' : `<button type="button" data-cmd="${t[0]}" title="${t[2]}" aria-label="${t[2]}">${svg(t[1])}</button>`).join('')}</div>
      <div class="rte" contenteditable="true" role="textbox" aria-multiline="true" aria-label="${esc(ta.getAttribute('aria-label') || 'Text')}" data-ph="${esc(ta.getAttribute('placeholder') || 'Write here')}"></div>`;
    ta.insertAdjacentElement('beforebegin', wrapEl);
    ta.classList.add('rte-src');
    const ed = $('.rte', wrapEl), bar = $('.rte-bar', wrapEl);
    const empty = () => ed.classList.toggle('empty', !ed.textContent.trim() && !ed.querySelector('li, h3'));
    const sync = () => { setNative(serializeRte(ed)); empty(); ta.dispatchEvent(new Event('input')); };
    const load = (text) => { ed.innerHTML = blocksHtml(text, 'edit'); empty(); };
    const block = () => { const sel = window.getSelection(); let n = sel && sel.anchorNode; while (n && n !== ed) { if (n.nodeType === 1 && /^(H3|LI|DIV)$/.test(n.tagName) && n.parentNode && (n.parentNode === ed || /^(UL|OL)$/.test(n.parentNode.tagName))) return n; n = n.parentNode; } return null; };
    const inEd = () => { const sel = window.getSelection(); return sel && sel.rangeCount && ed.contains(sel.anchorNode); };
    const paint = () => {
      if (!inEd()) return;
      $$('[data-cmd]', bar).forEach((b) => {
        const c = b.dataset.cmd; let on = false;
        try {
          if (c === 'heading') { const bl = block(); on = !!bl && bl.tagName === 'H3'; }
          else if (c === 'checklist') { const bl = block(); on = !!bl && bl.tagName === 'LI' && bl.parentNode.classList.contains('ck'); }
          else if (c === 'insertUnorderedList') { const bl = block(); on = !!bl && bl.tagName === 'LI' && bl.parentNode.tagName === 'UL' && !bl.parentNode.classList.contains('ck'); }
          else if (c !== 'removeFormat') on = document.queryCommandState(c);
        } catch (e) { /* ignore */ }
        b.classList.toggle('on', on);
      });
    };
    const run = (c) => {
      if (!inEd()) { ed.focus(); const r = document.createRange(); r.selectNodeContents(ed); r.collapse(false); const s2 = window.getSelection(); s2.removeAllRanges(); s2.addRange(r); }
      try { document.execCommand('styleWithCSS', false, false); } catch (e) { /* ignore */ }
      if (c === 'heading') { const bl = block(); document.execCommand('formatBlock', false, bl && bl.tagName === 'H3' ? 'div' : 'h3'); }
      else if (c === 'checklist') {
        let bl = block();
        if (bl && bl.tagName === 'LI' && bl.parentNode.classList.contains('ck')) document.execCommand('insertUnorderedList');
        else {
          if (!(bl && bl.tagName === 'LI' && bl.parentNode.tagName === 'UL')) { if (bl && bl.tagName === 'LI') document.execCommand('insertOrderedList'); document.execCommand('insertUnorderedList'); }
          bl = block(); if (bl && bl.tagName === 'LI') bl.parentNode.classList.add('ck');
        }
      } else if (c === 'insertUnorderedList') {
        const bl = block();
        if (bl && bl.tagName === 'LI' && bl.parentNode.classList.contains('ck')) bl.parentNode.classList.remove('ck');
        else document.execCommand('insertUnorderedList');
      } else document.execCommand(c);
      sync(); paint();
    };
    $$('[data-cmd]', bar).forEach((b) => {
      b.addEventListener('mousedown', (e) => e.preventDefault());   // keep the selection in the text
      b.addEventListener('click', (e) => { e.preventDefault(); run(b.dataset.cmd); });
    });
    ed.addEventListener('input', sync);
    ed.addEventListener('keyup', paint); ed.addEventListener('mouseup', paint);
    ed.addEventListener('focus', () => wrapEl.classList.add('focus')); ed.addEventListener('blur', () => wrapEl.classList.remove('focus'));
    ed.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') { const bl = block(); if (bl && bl.tagName === 'LI') { e.preventDefault(); document.execCommand(e.shiftKey ? 'outdent' : 'indent'); sync(); } }
    });
    // Tick boxes in a checklist (clicking one doesn't move the cursor; a new line starts unticked)
    const inBox = (e) => { const li = e.target.closest && e.target.closest('ul.ck > li'); if (!li || !ed.contains(li)) return null; const r = li.getBoundingClientRect(); return e.clientX - r.left < 24 ? li : null; };
    ed.addEventListener('mousedown', (e) => { if (inBox(e)) e.preventDefault(); });
    ed.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      setTimeout(() => { const bl = block(); if (bl && bl.tagName === 'LI' && bl.dataset.done === '1' && bl.parentNode.classList.contains('ck') && !bl.textContent.trim()) { bl.dataset.done = '0'; sync(); } }, 0);
    });
    ed.addEventListener('click', (e) => {
      const li = e.target.closest && e.target.closest('ul.ck > li');
      if (li && ed.contains(li)) { const r = li.getBoundingClientRect(); if (e.clientX - r.left < 24) { li.dataset.done = li.dataset.done === '1' ? '0' : '1'; sync(); } }
    });
    // Pasted text keeps bold, lists etc. but not other styling; images are handled by the image box.
    ed.addEventListener('paste', (e) => {
      const cd = e.clipboardData; if (!cd) return;
      if (Array.from(cd.files || []).some((f) => /^image\//.test(f.type))) return;
      e.preventDefault();
      const html = cd.getData('text/html'); const txt = cd.getData('text/plain');
      let text = txt;
      if (html) { const tmp = document.createElement('div'); tmp.innerHTML = html.replace(/<!--[\s\S]*?-->/g, ''); const t2 = serializeRte(tmp); if (t2.trim()) text = t2; }
      if (!/\n/.test(text)) document.execCommand('insertText', false, text);
      else document.execCommand('insertHTML', false, blocksHtml(text, 'edit'));
      sync();
    });
    return { load, el: ed, focus: () => ed.focus() };
  }
  // Click a YouTube preview to play it in place.
  document.addEventListener('click', (e) => {
    const yt = e.target.closest && e.target.closest('.embed.yt[data-yt]');
    if (!yt) return;
    e.preventDefault(); e.stopPropagation();
    yt.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${yt.dataset.yt}?autoplay=1&rel=0" title="YouTube video" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`;
    yt.classList.add('playing'); yt.removeAttribute('role');
  }, true);
  document.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.embed.yt[data-yt]:not(.playing)')) { e.preventDefault(); e.target.click(); } });
  // Text boxes grow with what's in them, so nothing is cut off.
  const growTa = (ta) => { if (!ta || ta.tagName !== 'TEXTAREA' || ta.classList.contains('rte-src')) return; ta.style.height = 'auto'; ta.style.height = (ta.scrollHeight + 2) + 'px'; };
  document.addEventListener('input', (e) => growTa(e.target));
  new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => { if (n.nodeType !== 1) return; if (n.tagName === 'TEXTAREA') requestAnimationFrame(() => growTa(n)); else $$('textarea', n).forEach((t) => requestAnimationFrame(() => growTa(t))); }))).observe(document.documentElement, { childList: true, subtree: true });
  const imgPaths = (v) => String(v || '').split(/\s+/).filter(Boolean);
  // Pick files with the system picker.
  function pickFiles(multiple, accept) {
    return new Promise((res) => {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = accept || 'image/*'; inp.multiple = !!multiple;
      inp.onchange = () => res(Array.from(inp.files || [])); inp.click();
    });
  }
  async function uploadImages(files) {
    const imgs = files.filter((f) => /^image\//.test(f.type));
    if (!imgs.length) return [];
    toast(imgs.length > 1 ? `Uploading ${imgs.length} images…` : 'Uploading image…');
    const out = [];
    for (const f of imgs) out.push(await uploadFile(f, 'media'));
    return out;
  }
  // Paste, drop or pick images into a text box. The box only shows the writing; the images show as
  // thumbnails under it. Reading .value still gives the text with the image lines after it (as saved).
  const NATIVE_VALUE = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  function splitImages(v) {
    const imgs = Array.from(String(v || '').matchAll(IMG_TOKEN)).map((m) => m[1]);
    if (!imgs.length) return { text: String(v || ''), imgs };
    const text = String(v).replace(/\n?!\[[^\]]*\]\(gg:[^)\s]+\)[ \t]*\n?/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '');
    return { text, imgs };
  }
  function imageBox(ta) {
    if (ta._imgBox) return ta._imgBox;
    let imgs = [];
    const raw = () => NATIVE_VALUE.get.call(ta);
    let prev = ta.nextElementSibling && ta.nextElementSibling.classList.contains('ta-preview') ? ta.nextElementSibling : null;
    if (!prev) { prev = document.createElement('div'); prev.className = 'ta-preview'; ta.insertAdjacentElement('afterend', prev); }
    const draw = () => {
      prev.innerHTML = imgs.map((p, i) => `<span class="ta-img"><img data-gg="${esc(p)}" alt="Image ${i + 1}"><button type="button" class="ta-x" data-ix="${i}" aria-label="Remove image ${i + 1}">${svg('x')}</button></span>`).join('');
      $$('[data-ix]', prev).forEach((b) => { b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); imgs.splice(+b.dataset.ix, 1); draw(); ta.dispatchEvent(new Event('input')); }; });
      hydrate(prev);
    };
    const take = (v) => { const r = splitImages(v); NATIVE_VALUE.set.call(ta, r.text); return r.imgs; };
    let rte = null;
    // .value = writing + image lines, so every save keeps working as before
    Object.defineProperty(ta, 'value', {
      configurable: true,
      get() { const t = raw(); if (!imgs.length) return t; const body = t.replace(/\s+$/, ''); return (body ? body + '\n' : '') + imgs.map((p) => `![image](gg:${p})`).join('\n'); },
      set(v) { imgs = take(v); draw(); if (rte) rte.load(raw()); },
    });
    imgs = take(raw());
    draw();
    // Formatting toolbar for the main text fields (briefs, notes, task results).
    if (ta.hasAttribute('data-rich')) rte = richEditor(ta, (t) => NATIVE_VALUE.set.call(ta, t));
    if (rte) { rte.load(raw()); ta._rte = rte; }
    const surface = rte ? rte.el : ta;
    // Image lines typed or pasted as text (e.g. copied from another brief) become thumbnails too.
    ta.addEventListener('input', () => { if (IMG_TOKEN.test(raw())) { IMG_TOKEN.lastIndex = 0; const pos = ta.selectionStart; imgs = imgs.concat(take(raw())); draw(); try { ta.setSelectionRange(pos, pos); } catch (e) { /* ignore */ } } IMG_TOKEN.lastIndex = 0; });
    const add = (paths) => { if (!paths.length) return; imgs = imgs.concat(paths); draw(); ta.dispatchEvent(new Event('input')); };
    const handle = async (files) => { try { add(await uploadImages(files)); } catch (e) { fail(e); } };
    surface.addEventListener('paste', (e) => { const files = Array.from((e.clipboardData && e.clipboardData.files) || []); if (files.some((f) => /^image\//.test(f.type))) { e.preventDefault(); handle(files); } });
    surface.addEventListener('dragover', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) { e.preventDefault(); surface.classList.add('drop'); } });
    surface.addEventListener('dragleave', () => surface.classList.remove('drop'));
    surface.addEventListener('drop', (e) => { surface.classList.remove('drop'); const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []); if (files.length) { e.preventDefault(); handle(files); } });
    ta._imgBox = { pick: async () => handle(await pickFiles(true)), focus: () => (rte ? rte.focus() : ta.focus()) };
    return ta._imgBox;
  }

  function toast(msg, kind, onClick) {
    const t = document.createElement('div');
    t.className = 'toast ' + (kind || '') + (onClick ? ' clickable' : '');
    t.textContent = msg;
    if (onClick) t.onclick = () => { t.remove(); onClick(); };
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
    mytasks: '<path d="M9 11l3 3 8-8"/><path d="M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/>',
    tasks: '<rect x="3" y="4" width="7" height="7" rx="1.5"/><rect x="14" y="4" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="m14 17.5 2 2 4-4"/>',
    bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
    schedule: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/>',
    payments: '<rect x="2" y="6" width="20" height="13" rx="2"/><path d="M2 10h20"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/>',
    finoggin: '<path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
    more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>', image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/>',
    pdf: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>', trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    left: '<path d="m15 18-6-6 6-6"/>', right: '<path d="m9 18 6-6-6-6"/>', sync: '<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M3 21v-5h5"/>',
    up: '<path d="m18 15-6-6-6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>', bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    down: '<path d="m6 9 6 6 6-6"/>', dot: '<circle cx="12" cy="12" r="1.5"/>',
    fbold: '<path d="M6 12h9a4 4 0 0 1 0 8H6V4h8a4 4 0 0 1 0 8"/>', fitalic: '<path d="M19 4h-9M14 20H5M15 4 9 20"/>',
    funder: '<path d="M6 4v6a6 6 0 0 0 12 0V4M4 20h16"/>', fstrike: '<path d="M16 4H9a3 3 0 0 0-2.83 4M14 12a4 4 0 0 1 0 8H6M4 12h16"/>',
    fhead: '<path d="M6 12h12M6 20V4M18 20V4"/>', fclear: '<path d="M4 7V4h16v3M5 20h6M13 4 8 20m7-5 5 5m0-5-5 5"/>',
    flist: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>', fol: '<path d="M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/>',
    fcheck: '<path d="m3 17 2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8"/>', play: '<circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4z"/>', check: '<path d="m5 12 5 5L20 7"/>', refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  };
  const svg = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k] || ''}</svg>`;

  const VIEWS = [
    { id: 'ideation', label: 'Ideation', show: () => can('ideas_view') },
    { id: 'pipeline', label: 'Pipeline', show: () => can('projects_view') },
    { id: 'editing', label: 'Editing', show: () => !isCustom() && (can('editing_manage') || can('review')) },
    { id: 'myedits', label: 'My edits', show: () => !isCustom() && S.access && (S.access.role === 'editor' || S.projects.some((p) => p.assigned_editor === uid())) },
    { id: 'mytasks', label: 'My tasks', show: () => can('my_tasks') && ((S.tasks || []).some((t) => t.assignee === uid()) || ((S.access && S.access.job_roles) || []).length > 0) },
    { id: 'tasks', label: 'Tasks', show: () => can('tasks_manage') && (S.taskTypes || []).length > 0 },
    { id: 'schedule', label: 'Scheduler', show: () => can('schedule_view') },
    { id: 'payments', label: 'Payments', show: () => can('payments_view') && (!isCustom() || (S.taskTypes || []).some((t) => Number(t.pay_rate) > 0 || Number(t.pay_rate_short) > 0)) },
    { id: 'archive', label: 'Archive', show: () => can('projects_view') },
    { id: 'finoggin', label: 'Finoggin', show: () => can('finoggin_view') && S.channels.some((c) => c.extras && c.extras.uploads_tracker) },
    { id: 'settings', label: 'Settings', show: () => isAdmin() },
  ];
  const visibleViews = () => VIEWS.filter((v) => v.show() && (v.id === 'settings' || tabOn(v.id)))
    .map((v) => Object.assign({}, v, { label: v.id === 'settings' ? v.label : tabLabel(v.id, v.label) }));
  const viewTitle = (id, def) => tabLabel(id, def);

  // ------------------------------------------------------------------ boot and sign-in
  function extras() {
    // Offline shell and fast start (the data itself always comes live from Supabase).
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('sw.js').catch(() => {});
      // A tapped push notification while GlitchGrid is already open: open what it's about.
      navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.gg === 'open-notification' && S.user) openNotification(e.data.id); });
    }
    document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('[data-bell]'); if (b) openBell(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && S.user && S.ws) loadNotifs(); });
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
  async function signOut() {
    try { const s = await pushSub(); if (s) await db.rpc('remove_push_subscription', { p_endpoint: s.endpoint }); } catch (e) { console.warn(e); }   // this device stops getting their pushes
    if (sb) await sb.auth.signOut(); location.reload();
  }

  async function afterSignIn() {
    $('#signin').classList.add('hidden');
    try {
      const me = await db.list('profiles', { eq: { id: uid() } });
      S.me = me[0] || { id: uid(), email: S.user.email };
      S.profiles[uid()] = S.me;
      await reloadWorkspaces();
      $('#me-name').textContent = S.me.display_name || S.me.email;
      $('#boot').classList.add('hidden');
      if (!S.workspaces.length) return noWorkspace();
      $('#app').classList.remove('hidden');
      const saved = localStorage.getItem('gg.ws');
      await openWorkspace((S.workspaces.find((w) => w.id === saved) || S.workspaces[0]).id);
      await loadNotifs(); subscribeNotifs(); refreshPush();
      const q = new URLSearchParams(location.search), nid = q.get('n');
      if (nid) { q.delete('n'); history.replaceState(null, '', location.pathname + (q.toString() ? '?' + q : '')); openNotification(nid); }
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
    const [roles, memberRoles, taskTypes] = await Promise.all([
      db.list('roles', { eq: { workspace_id: ws }, order: [['sort', true], ['name', true]] }).catch(() => []),
      db.list('member_roles', { eq: { workspace_id: ws } }).catch(() => []),
      db.list('task_types', { eq: { workspace_id: ws }, order: [['sort', true], ['name', true]] }).catch(() => []),
    ]);
    S.roles = roles; S.memberRoles = memberRoles; S.taskTypes = taskTypes;
    const ids = Array.from(new Set(members.map((m) => m.user_id).concat(memberRoles.map((m) => m.user_id), [uid()])));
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
    tasks.push(can('my_tasks') || can('tasks_manage') || can('projects_view') ? db.list('tasks', { eq: { workspace_id: ws }, order: [['created_at', true]] }).catch(() => []) : Promise.resolve([]));
    const [ideas, projects, taskRows] = await Promise.all(tasks);
    S.ideas = ideas; S.projects = projects; S.tasks = taskRows;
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
        .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks', filter: f }, scheduleRefresh)
        .subscribe();
    } catch (e) { console.warn('live updates unavailable', e); }
  }

  // ------------------------------------------------------------------ shell
  function badge(id) {
    if (id === 'editing') return S.projects.filter((p) => p.edit_status === 'pending_review').length;
    if (id === 'mytasks') return (S.tasks || []).filter((t) => t.assignee === uid() && ['todo', 'changes'].includes(t.status)).length;
    if (id === 'tasks') return (S.tasks || []).filter((t) => t.status === 'review').length;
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

  function topbar(title, right) { return `<div class="topbar"><h1>${esc(title)}</h1>${right || ''}${bellBtn('m-only')}</div>`; }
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
    const fn = { ideation: viewIdeation, pipeline: viewPipeline, editing: viewEditing, myedits: viewMyEdits, mytasks: viewMyTasks, tasks: viewTasks, schedule: viewSchedule, payments: viewPayments, archive: viewArchive, finoggin: viewFinoggin, settings: viewSettings }[S.view];
    try { Promise.resolve(fn(main)).catch(fail); } catch (e) { fail(e); }
  }

  // ------------------------------------------------------------------ notifications
  // The bell (opening it marks everything read), push on this device, and each person's settings.
  const NOTIF_KINDS = [
    ['assigned', 'Work given to me', 'A new task, or an edit that\'s ready for me'],
    ['review', 'Waiting for my review', 'Ideas to approve, and edits or tasks to check'],
    ['changes', 'Changes asked for', 'Adjustments or changes on my work'],
    ['approved', 'My work approved', 'Edits and tasks signed off, and my ideas sent to the pipeline'],
    ['comments', 'Comments', 'Comments and feedback on things I\'m part of'],
    ['live', 'Videos going live', 'Videos I edited or worked on going live'],
    ['automation', 'Automation messages', 'Messages from automations sent to me'],
  ];
  const NOTIF_ICON = { assigned: 'mytasks', review: 'editing', changes: 'edit', approved: 'check', comments: 'chat', live: 'play', automation: 'bolt', test: 'bell' };
  const pushSupported = () => !TEST && !!CFG.SUPABASE_URL && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const unreadCount = () => S.notifs.filter((n) => !n.read_at).length;
  function bellBtn(cls) {
    const n = unreadCount();
    return `<button class="bellbtn ${cls || ''}" data-bell aria-label="${n ? `Notifications, ${n} new` : 'Notifications'}">${svg('bell')}<span class="bell-n ${n ? '' : 'hidden'}">${n > 99 ? '99+' : n}</span></button>`;
  }
  function paintBell() {
    const n = unreadCount();
    $$('.bell-n').forEach((x) => { x.textContent = n > 99 ? '99+' : String(n); x.classList.toggle('hidden', !n); });
    $$('[data-bell]').forEach((b) => b.setAttribute('aria-label', n ? `Notifications, ${n} new` : 'Notifications'));
    try { if (navigator.setAppBadge) { if (n) navigator.setAppBadge(n); else navigator.clearAppBadge(); } } catch (e) { /* not supported */ }
  }
  async function loadNotifs() {
    try { S.notifs = await db.list('notifications', { eq: { user_id: uid() }, order: [['created_at', false]], limit: 60 }); }
    catch (e) { console.warn('notifications', e); }
    paintBell();
    const list = $('#notif-list'); if (list) drawNotifList(list);
  }
  function subscribeNotifs() {
    if (!sb) return;
    try {
      if (S.nrt) sb.removeChannel(S.nrt);
      S.nrt = sb.channel('notif-' + uid())
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + uid() }, (ev) => {
          const n = ev.new; if (!n || S.notifs.some((x) => x.id === n.id)) return;
          S.notifs.unshift(n);
          const list = $('#notif-list');
          if (list) { (list._fresh = list._fresh || new Set()).add(n.id); drawNotifList(list); markRead([n.id]); }
          else toast(n.title + (n.body ? ' · ' + n.body : ''), '', () => openNotification(n));
          paintBell();
        })
        .subscribe();
    } catch (e) { console.warn('live notifications unavailable', e); }
  }
  async function markRead(ids) {
    const todo = S.notifs.filter((n) => !n.read_at && (!ids || ids.includes(n.id)));
    if (!todo.length) return;
    const now = new Date().toISOString();
    todo.forEach((n) => { n.read_at = now; });
    paintBell();
    try { await db.rpc('mark_notifications_read', ids ? { p_ids: ids } : {}); } catch (e) { console.warn(e); }
  }
  const wsName = (id) => (S.workspaces.find((w) => w.id === id) || {}).name || '';
  function drawNotifList(list) {
    const fresh = list._fresh || new Set();
    if (!S.notifs.length) { list.innerHTML = `<div class="notif-empty">${svg('bell')}<div>You're all caught up.</div><div class="faint small">New notifications show up here.</div></div>`; return; }
    const multi = S.workspaces.length > 1;
    const todayStr = new Date().toDateString();
    const item = (n) => `<button class="notif ${fresh.has(n.id) ? 'new' : ''}" data-nid="${esc(n.id)}">
        <span class="ni k-${esc(n.kind)}">${svg(NOTIF_ICON[n.kind] || 'bell')}</span>
        <span class="nt"><b>${esc(n.title)}</b>${n.body ? `<span class="nb">${esc(n.body)}</span>` : ''}
        <span class="nm">${esc(fmtWhen(n.created_at))}${multi && n.workspace_id && n.workspace_id !== (S.ws && S.ws.id) ? ' · ' + esc(wsName(n.workspace_id)) : ''}</span></span></button>`;
    const now = S.notifs.filter((n) => new Date(n.created_at).toDateString() === todayStr);
    const older = S.notifs.filter((n) => new Date(n.created_at).toDateString() !== todayStr);
    list.innerHTML = (now.length ? `<div class="notif-h">Today</div>${now.map(item).join('')}` : '')
      + (older.length ? `<div class="notif-h">Earlier</div>${older.map(item).join('')}` : '');
    $$('[data-nid]', list).forEach((b) => { b.onclick = () => openNotification(S.notifs.find((n) => n.id === b.dataset.nid)); });
  }
  function openBell() {
    if ($('#notif-list')) return;
    const fresh = new Set(S.notifs.filter((n) => !n.read_at).map((n) => n.id));
    const m = modal({ title: 'Notifications', narrow: true, body: '<div id="notif-push"></div><div id="notif-list" class="notif-list"></div>',
      foot: `<button class="btn small ghost" id="nf-clear">Clear all</button><span class="grow"></span><button class="btn small" id="nf-set">${svg('settings')}<span>Settings</span></button>` });
    m.root.classList.add('notif-overlay');
    const list = $('#notif-list', m.body);
    list._fresh = fresh;
    drawNotifList(list);
    drawPushNudge($('#notif-push', m.body));
    markRead();   // opening the bell marks everything as read
    $('#nf-set', m.root).onclick = () => { m.close(); notifSettings(); };
    $('#nf-clear', m.root).onclick = async () => {
      try { await db.rpc('clear_notifications'); S.notifs = S.notifs.filter((n) => !n.read_at); drawNotifList(list); } catch (e) { fail(e); }
    };
  }
  async function openNotification(n) {
    if (typeof n === 'string') {
      n = S.notifs.find((x) => x.id === n) || (await db.list('notifications', { eq: { id: n } }).catch(() => []))[0];
    }
    if (!n) return;
    markRead([n.id]);
    $$('.overlay').forEach((o) => o.remove()); S.modalOpen = false;
    try {
      if (n.workspace_id && S.ws && n.workspace_id !== S.ws.id && S.workspaces.some((w) => w.id === n.workspace_id)) await openWorkspace(n.workspace_id);
      else if (n.task_id || n.project_id || n.idea_id) await loadWork();
      if (n.task_id && (S.tasks || []).some((t) => t.id === n.task_id)) return openTask(n.task_id);
      if (n.project_id && S.projects.some((p) => p.id === n.project_id)) return openProject(n.project_id);
      if (n.idea_id && S.ideas.some((i) => i.id === n.idea_id)) { if (S.view !== 'ideation' && visibleViews().some((v) => v.id === 'ideation')) go('ideation'); return openIdea(n.idea_id); }
      if (n.task_id || n.project_id || n.idea_id) toast('That isn\'t available any more.', 'warning');
      renderNav(); render();
    } catch (e) { fail(e); }
  }

  // Push on this device
  const b64u = (s) => { const b = atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
  function deviceName() {
    const u = navigator.userAgent;
    const os = /Android/i.test(u) ? 'Android' : /iPhone|iPad/i.test(u) ? 'iPhone' : /Windows/i.test(u) ? 'Windows' : /Mac/i.test(u) ? 'Mac' : /Linux/i.test(u) ? 'Linux' : 'Device';
    const app = /source=app/.test(location.search) || window.matchMedia('(display-mode: standalone)').matches;
    const br = /Edg\//.test(u) ? 'Edge' : /Chrome\//.test(u) ? 'Chrome' : /Firefox\//.test(u) ? 'Firefox' : /Safari\//.test(u) ? 'Safari' : '';
    return app ? os + ' app' : os + (br ? ' · ' + br : '');
  }
  async function pushSub() {
    if (!pushSupported()) return null;
    const reg = await navigator.serviceWorker.getRegistration();
    return reg ? reg.pushManager.getSubscription() : null;
  }
  async function savePushSub(sub) {
    const j = sub.toJSON();
    await db.rpc('save_push_subscription', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_device: deviceName() });
  }
  async function enablePush() {
    if (!pushSupported()) throw new Error('This browser can\'t show push notifications. The bell still works.');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications are blocked for GlitchGrid. Allow them in your browser or phone settings, then try again.' : 'Notifications weren\'t turned on.');
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const key = await db.rpc('push_public_key');
      if (!key) throw new Error('Push isn\'t set up on the server yet.');
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(key) });
    }
    await savePushSub(sub);
    localStorage.removeItem('gg.pushNudge');
  }
  async function disablePush() {
    const sub = await pushSub();
    if (sub) { await db.rpc('remove_push_subscription', { p_endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
  }
  async function refreshPush() {   // keeps this device linked to whoever is signed in
    try { if (pushSupported() && Notification.permission === 'granted') { const s = await pushSub(); if (s) await savePushSub(s); } } catch (e) { console.warn('push', e); }
  }
  function drawPushNudge(box) {
    if (!box) return;
    box.innerHTML = '';
    if (!pushSupported() || Notification.permission !== 'default' || localStorage.getItem('gg.pushNudge') === 'no') return;
    box.innerHTML = `<div class="push-nudge"><span>Get these on this device too, even when GlitchGrid is closed.</span><span class="pn-btns"><button class="btn small ghost" id="np-no">Not now</button><button class="btn small primary" id="np-on">Turn on</button></span></div>`;
    $('#np-on', box).onclick = (e) => busy(e.currentTarget, async () => { await enablePush(); toast('Push notifications are on for this device', 'success'); box.innerHTML = ''; });
    $('#np-no', box).onclick = () => { localStorage.setItem('gg.pushNudge', 'no'); box.innerHTML = ''; };
  }
  async function drawPushRow(box) {
    let state = 'unsupported';
    if (pushSupported()) state = Notification.permission === 'denied' ? 'blocked' : (Notification.permission === 'granted' && (await pushSub().catch(() => null)) ? 'on' : 'off');
    const txt = {
      on: `Push is on for this device (${esc(deviceName())}).`,
      off: 'Push is off for this device.',
      blocked: 'Notifications are blocked for GlitchGrid on this device. Allow them in your browser or phone settings.',
      unsupported: 'This browser can\'t show push notifications, but the bell still works.',
    }[state];
    box.innerHTML = `<div class="ns-pushbox"><div class="ns-pt">${svg('bell')}<span>${txt}</span></div><div class="ns-pb">
      ${state === 'off' ? '<button class="btn small primary" id="ns-on">Turn on</button>' : ''}${state === 'on' ? '<button class="btn small ghost" id="ns-off">Turn off</button>' : ''}
      <button class="btn small" id="ns-test">Send a test</button></div></div>`;
    const on = $('#ns-on', box); if (on) on.onclick = (e) => busy(e.currentTarget, async () => { await enablePush(); toast('Push notifications are on for this device', 'success'); drawPushRow(box); });
    const off = $('#ns-off', box); if (off) off.onclick = (e) => busy(e.currentTarget, async () => { await disablePush(); toast('Push is off for this device'); drawPushRow(box); });
    $('#ns-test', box).onclick = (e) => busy(e.currentTarget, async () => { await db.rpc('send_test_notification'); toast('Test sent. It should appear in a few seconds.', 'success'); });
  }
  async function notifSettings() {
    let prefs = {};
    try { const r = await db.list('notification_prefs', { eq: { user_id: uid() } }); prefs = (r[0] && r[0].prefs) || {}; } catch (e) { console.warn(e); }
    const m = modal({ title: 'Notification settings', body: '', foot: '<button class="btn" data-c>Cancel</button><button class="btn primary" id="ns-save">Save</button>' });
    m.body.innerHTML = `<div id="ns-push"></div>
      <div class="ns-list">${NOTIF_KINDS.map(([k, l, d]) => `<div class="ns-row"><div class="ns-l"><b>${esc(l)}</b><span class="faint small">${esc(d)}</span></div>
        <select data-np="${k}" aria-label="${esc(l)}">${sel([['all', 'Bell and push'], ['bell', 'Bell only'], ['off', 'Off']], prefs[k] || 'all')}</select></div>`).join('')}</div>
      <p class="faint small" style="margin:12px 0 0">These settings are just for you and apply in every workspace. Push goes to each device where you've turned it on. Your own actions never notify you.</p>`;
    drawPushRow($('#ns-push', m.body));
    $('[data-c]', m.root).onclick = m.close;
    $('#ns-save', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const p = {};
      $$('[data-np]', m.body).forEach((x) => { if (x.value !== 'all') p[x.dataset.np] = x.value; });
      const at = new Date().toISOString();
      const ex = await db.list('notification_prefs', { eq: { user_id: uid() } });
      if (ex.length) await db.update('notification_prefs', { user_id: uid() }, { prefs: p, updated_at: at });
      else await db.insert('notification_prefs', { user_id: uid(), prefs: p, updated_at: at });
      toast('Notification settings saved', 'success'); m.close();
    });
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
      <span class="chips">${chanChip(i.channel_id)}${typeChip(i.format)}${stChip(i.approval_status)}</span>
      <span class="foot">${i.created_by ? who(i.created_by, ' ') : '<span></span>'}<span>${i.board_column === 'pending' ? votesOf(i.id) + ' of ' + needVotes() + ' approvals' : (i.project_id ? 'Paused project' : '')}</span></span></button>`;
    const COLS = ideaCols();
    const counts = Object.fromEntries(COLS.map(([k]) => [k, ideas.filter((i) => i.board_column === k).length]));
    if (!S.ideaColPicked && !counts[S.ideaCol]) { const firstFull = COLS.find(([k]) => counts[k]); if (firstFull) S.ideaCol = firstFull[0]; }
    main.innerHTML = topbar(viewTitle('ideation', 'Ideation'), can('ideas_create') ? `<button class="btn primary" id="new-idea">${svg('plus')}<span>New idea</span></button>` : '')
      + chanBar()
      + `<div class="coltabs">${COLS.map(([k, l]) => `<button class="pill ${S.ideaCol === k ? 'active' : ''}" data-col="${k}">${esc(l)} · ${counts[k]}</button>`).join('')}</div>`
      + `<div class="board-wrap"><div class="board ideas-board">${COLS.map(([k, l]) => `<section class="col ${S.ideaCol === k ? 'show' : ''}" data-drop="${k}" aria-label="${esc(l)}">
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
  // An idea and the video it becomes share one history: activity and comments from both, in order.
  async function linkedHistory(ideaId, projectId) {
    const q = (tbl, col, val, ord, lim) => (val ? db.list(tbl, Object.assign({ eq: { [col]: val }, order: [['created_at', ord]] }, lim ? { limit: lim } : {})).catch(() => []) : Promise.resolve([]));
    const [c1, c2, a1, a2] = await Promise.all([q('comments', 'idea_id', ideaId, true), q('comments', 'project_id', projectId, true),
      q('activity', 'idea_id', ideaId, false, 40), q('activity', 'project_id', projectId, false, 40)]);
    const uniq = (arr) => Array.from(new Map(arr.map((x) => [x.id, x])).values());
    return {
      comments: uniq(c1.concat(c2)).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))),
      activity: uniq(a1.concat(a2)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, 50),
    };
  }
  async function moveIdea(i, to) {
    try { await db.update('ideas', { id: i.id }, { board_column: to, position: Date.now() / 1000 }); await refresh(); }
    catch (e) { fail(e); }
  }
  // Fields to show: the workspace template, plus anything older that's no longer in it (so nothing is hidden).
  function briefFieldsFor(brief) {
    const tpl = briefTpl();
    const keys = new Set(tpl.map((f) => f.key));
    const extra = Object.keys(brief || {}).filter((k) => !keys.has(k) && String(brief[k] || '').trim())
      .map((k) => ({ key: k, label: k.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), type: 'long' }));
    return tpl.concat(extra);
  }
  const briefHasContent = (brief) => Object.values(brief || {}).some((v) => String(v || '').trim());
  function fieldView(f, v) {
    v = String(v == null ? '' : v);
    if (f.type === 'check') return v === 'yes' ? `<span style="color:var(--success)">${svg('check')} Yes</span>` : '<span class="faint">No</span>';
    if (f.type === 'date' && v.trim()) return esc(fmtDate(v.trim()));
    if (!v.trim()) return '<span class="faint">—</span>';
    if (f.type === 'images') { const ps = imgPaths(v).filter((p) => /^[0-9a-f-]{36}\//.test(p)); return ps.length ? `<div class="gallery">${ps.map((p) => `<img data-gg="${esc(p)}" alt="">`).join('')}</div>` : rich(v); }
    if (f.type === 'link') return /^https?:\/\//.test(v.trim()) ? linkify(esc(v.trim())) : esc(v);
    return rich(v);
  }
  function briefView(brief) {
    brief = brief || {};
    return `<div class="brief">${briefFieldsFor(brief).map((f) => `<div class="r"><div>${esc(f.label)}</div><div class="bv">${fieldView(f, brief[f.key])}</div></div>`).join('')}</div>`;
  }
  function briefEdit(brief) {
    brief = brief || {};
    const input = (f) => {
      const v = String(brief[f.key] == null ? '' : brief[f.key]);
      if (f.type === 'text') return `<input type="text" class="bare" data-brief="${esc(f.key)}" value="${esc(v)}" aria-label="${esc(f.label)}">`;
      if (f.type === 'number') return `<input type="number" step="any" class="bare" data-brief="${esc(f.key)}" value="${esc(v)}" aria-label="${esc(f.label)}">`;
      if (f.type === 'date') return `<input type="date" class="bare" data-brief="${esc(f.key)}" value="${esc(v.slice(0, 10))}" aria-label="${esc(f.label)}">`;
      if (f.type === 'select') return `<select class="bare" data-brief="${esc(f.key)}" aria-label="${esc(f.label)}">${sel([['', '—']].concat(String(f.options || '').split(',').map((o) => o.trim()).filter(Boolean).map((o) => [o, o])).concat(v && !String(f.options || '').split(',').map((o) => o.trim()).includes(v) ? [[v, v]] : []), v)}</select>`;
      if (f.type === 'check') return `<label class="check bare-check"><input type="checkbox" data-brief-check="${esc(f.key)}" ${v === 'yes' ? 'checked' : ''}> Yes</label>`;
      if (f.type === 'link') return `<input type="url" class="bare" data-brief="${esc(f.key)}" value="${esc(v)}" placeholder="https://" aria-label="${esc(f.label)}">`;
      if (f.type === 'images') return `<div class="gallery edit" data-gal="${esc(f.key)}">${imgPaths(v).map((p) => `<span class="gi" data-p="${esc(p)}"><img data-gg="${esc(p)}" alt=""><button type="button" class="gx" aria-label="Remove image">×</button></span>`).join('')}<button type="button" class="gadd" data-gadd="${esc(f.key)}">${svg('plus')}<span>Add images</span></button></div><input type="hidden" data-brief="${esc(f.key)}" value="${esc(v)}">`;
      return `<textarea data-brief="${esc(f.key)}" data-rich aria-label="${esc(f.label)}">${esc(v)}</textarea><div class="ta-preview"></div><div class="ftools"><button type="button" class="btn small ghost" data-addimg>${svg('image')}<span>Add image</span></button><span class="faint small">or paste or drop one in. Links become clickable.</span></div>`;
    };
    return `<div class="brief editing">${briefFieldsFor(brief).map((f) => `<div class="r"><div>${esc(f.label)}</div><div>${input(f)}</div></div>`).join('')}</div>`;
  }
  function bindBrief(root) {
    $$('textarea[data-rich]', root).forEach((ta) => {
      const box = imageBox(ta);
      const btn = $('[data-addimg]', ta.parentElement); if (btn) btn.onclick = box.pick;
    });
    $$('[data-gal]', root).forEach((gal) => {
      const hidden = $(`input[data-brief="${CSS.escape(gal.dataset.gal)}"]`, root);
      const sync = () => { hidden.value = $$('.gi', gal).map((g) => g.dataset.p).join('\n'); };
      const bindX = () => $$('.gx', gal).forEach((x) => { x.onclick = () => { x.parentElement.remove(); sync(); }; });
      bindX();
      $('[data-gadd]', gal).onclick = async () => {
        try {
          const paths = await uploadImages(await pickFiles(true));
          paths.forEach((p) => $('[data-gadd]', gal).insertAdjacentHTML('beforebegin', `<span class="gi" data-p="${esc(p)}"><img data-gg="${esc(p)}" alt=""><button type="button" class="gx" aria-label="Remove image">×</button></span>`));
          sync(); bindX(); hydrate(gal);
        } catch (e) { fail(e); }
      };
    });
    hydrate(root);
  }
  const readBrief = (root) => Object.assign(Object.fromEntries($$('[data-brief]', root).map((t) => [t.dataset.brief, t.value.trim()])),
    Object.fromEntries($$('[data-brief-check]', root).map((c) => [c.dataset.briefCheck, c.checked ? 'yes' : ''])));

  function newIdea() {
    const chans = S.channels.filter((c) => !S.access.channel_ids || S.access.channel_ids.includes(c.id));
    const m = modal({
      title: 'New idea', wide: true, focus: true,
      body: `<label class="field"><span>Title</span><input type="text" id="ni-title" placeholder="Minecraft, but…"></label>
        <div class="row2"><label class="field"><span>${esc(chanWord())}</span><select id="ni-chan">${sel(chans.map((c) => [c.id, c.name]), S.channel !== 'all' ? S.channel : (chans[0] || {}).id)}</select></label>
        <label class="field"><span>${isCustom() ? 'Type' : 'Format'}</span><select id="ni-format">${sel(typeOptions(), itemTypes()[0].name)}</select></label></div>
        <label class="field"><span>Put it in</span><select id="ni-col">${sel(ideaCols().slice(0, 2), 'new')}</select></label>
        ${briefEdit({})}<div class="err small hidden" id="ni-err" style="color:var(--danger)"></div>`,
      foot: '<button class="btn" data-close2>Cancel</button><button class="btn primary" id="ni-save">Add idea</button>',
    });
    $('[data-close2]', m.root).onclick = m.close;
    bindBrief(m.root);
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
  function activityText(a) {
    let t = ACTION_TEXT[a.action] || a.action;
    if (a.action === 'moved') t = `moved it to ${colName(a.detail.to)}`;
    if (a.action === 'stage') t = `moved it to ${stLabel(a.detail.to)}${a.detail.forced ? ' (completed anyway)' : ''}`;
    if (a.action.startsWith('task ')) {
      const ty = (a.detail && a.detail.type) || 'task';
      t = { 'task created': `made the ${ty} task${a.detail && a.detail.auto ? ' (automation: ' + a.detail.auto + ')' : ''}${a.detail && a.detail.assignee ? ' for ' + name(a.detail.assignee) : ''}`, 'task started': `started the ${ty} task`,
        'task submitted': `submitted the ${ty} for review`, 'task done': `marked the ${ty} done`, 'task changes': `asked for changes to the ${ty}`, 'task reopened': `reopened the ${ty} task` }[a.action] || a.action;
    }
    if (a.action === 'automation alert') t = `automation "${(a.detail && a.detail.auto) || ''}" ran`;
    if (a.action === 'scheduled') t = `scheduled it for ${fmtDate(a.detail.date)}`;
    if (a.action === 'uploaded') t = a.detail.auto ? `found it live on YouTube (${fmtDate(a.detail.date)})` : `marked it live on ${fmtDate(a.detail.date)}`;
    if (a.action === 'editor changed' || a.action === 'handed to editor') t += a.detail.editor ? ` (${name(a.detail.editor)})` : '';
    return `${fmtWhen(a.created_at)} · ${esc(a.actor ? name(a.actor) : 'GlitchGrid')} ${esc(t)}`;
  }
  function commentsHtml(list) {
    return list.length ? list.map((c) => `<div class="cmt ${c.kind === 'feedback' ? 'feedback' : ''}">${avatar(c.author)}<div><div class="meta"><b style="color:var(--text)">${esc(name(c.author))}</b> · ${esc(fmtWhen(c.created_at))}${c.kind === 'feedback' ? ' · feedback' : ''}</div><div class="body">${rich(c.body)}</div></div></div>`).join('') : '<div class="faint small">No comments yet.</div>';
  }

  const commentBox = (idAttr) => `<label class="field"><span>Add a comment</span><textarea id="${idAttr}" rows="2" placeholder="Write a comment" data-cbox></textarea><div class="ta-preview"></div></label>
    <div class="ftools" style="margin:-8px 0 10px"><button type="button" class="btn small ghost" data-cimg>${svg('image')}<span>Add image</span></button></div>`;
  function bindCommentBox(root) {
    hydrate($('.comments', root) || root);
    const ta = $('[data-cbox]', root); if (!ta) return;
    const box = imageBox(ta);
    const b = $('[data-cimg]', root); if (b) b.onclick = box.pick;
  }

  async function openIdea(id) {
    let i = S.ideas.find((x) => x.id === id); if (!i) return;
    const m = modal({ title: i.title, wide: true, body: '<div class="loading"><div class="spinner"></div></div>' });
    let editing = null;
    const draw = async () => {
      i = S.ideas.find((x) => x.id === id);
      if (!i) { m.close(); return; }
      const { comments, activity } = await linkedHistory(id, i.project_id);
      const votes = S.votes.filter((v) => v.idea_id === id);
      const mine = votes.some((v) => v.user_id === uid());
      const creator = i.created_by === uid();
      const canEdit = can('ideas_move') || creator;
      const need = needVotes();
      const pct = Math.min(100, Math.round((votes.length / need) * 100));
      if (editing === null) editing = canEdit && !briefHasContent(i.brief);
      m.body.innerHTML = `<div class="split"><div class="a">
          ${editing ? `<label class="field"><span>Title</span><input type="text" id="i-title" value="${esc(i.title)}"></label>${briefEdit(i.brief)}
            <div class="actions" style="margin:-4px 0 18px"><button class="btn primary" id="i-save">Save changes</button>${briefHasContent(i.brief) ? '<button class="btn" id="i-cancel">Cancel</button>' : ''}</div>`
          : `<div class="section-label" style="display:flex;align-items:center;margin-top:0">Brief<span class="grow"></span>${canEdit ? `<button class="btn small" id="i-edit">${svg('edit')}<span>Edit</span></button>` : ''}</div>${briefView(i.brief)}`}
          <div class="section-label">Comments and feedback</div>
          <div class="comments">${commentsHtml(comments)}</div>
          ${commentBox('i-cmt')}
          <div class="actions" style="margin-top:0"><button class="btn" id="i-comment">Comment</button>${creator ? '' : '<button class="btn danger" id="i-feedback">Comment as feedback</button>'}</div>
          ${creator ? '' : '<div class="faint small" style="margin-top:6px">Feedback clears the approvals and asks the creator to update the idea.</div>'}
        </div><div class="b">
          <div class="panel"><div class="meta-list">
            <div><span>Status</span>${stChip(i.approval_status)}</div>
            <div><span>Column</span>${canEdit ? `<select id="i-col" style="width:auto">${sel(ideaCols(), i.board_column)}</select>` : esc(colName(i.board_column))}</div>
            <div><span>${esc(chanWord())}</span>${canEdit ? `<select id="i-chan" style="width:auto">${sel(S.channels.map((c) => [c.id, c.name]), i.channel_id)}</select>` : chanChip(i.channel_id)}</div>
            <div><span>${isCustom() ? 'Type' : 'Format'}</span>${canEdit ? `<select id="i-format" style="width:auto">${sel(typeOptions(), i.format)}</select>` : esc(i.format)}</div>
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
      bindBrief(b); bindCommentBox(b);
      const on = (sel2, fn) => { const x = $(sel2, b); if (x) x.onclick = (e) => busy(e.currentTarget, fn); };
      on('#i-save', async () => {
        await db.update('ideas', { id }, { title: $('#i-title', b).value.trim() || i.title, brief: readBrief(b) });
        editing = false; await loadWork(); toast('Saved', 'success'); await draw();
      });
      const ed = $('#i-edit', b); if (ed) ed.onclick = () => { editing = true; draw().catch(fail); };
      const cn = $('#i-cancel', b); if (cn) cn.onclick = () => { editing = false; draw().catch(fail); };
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
      on('#i-del', async () => {
        const pp = i.project_id && S.projects.find((x) => x.id === i.project_id && x.paused);
        if (!(await confirmBox('Delete idea?', 'This removes the idea, its comments and approvals.' + (pp ? ` Its paused video ${pp.code} is removed too (its Drive folder stays).` : ''), 'Delete', true))) return; await db.remove('ideas', { id }); await loadWork(); m.close(); });
    };
    draw().catch(fail);
  }

  // ------------------------------------------------------------------ pipeline
  const editorLine = (p) => p.assigned_editor ? who(p.assigned_editor) : p.planned_editor ? `<span class="who">${avatar(p.planned_editor)}Planned: ${esc(name(p.planned_editor))}</span>` : '<span class="faint">Unassigned</span>';
  // The board shows three groups; each card keeps its detailed stage as a tag.
  const VIDEO_GROUPS = [
    { key: 'record', label: 'Ready to record', stages: ['Ready to Record', 'Awaiting Footage'], dropStage: 'Ready to Record' },
    { key: 'production', label: 'In production', stages: ['Ready to Edit', 'Editing', 'QC', 'Revisions', 'Awaiting Shorts'], dropStage: 'Ready to Edit' },
    // An edit approved in QC lands here as Ready to Upload; uploading and scheduling happen from Completed.
    // A video with Shorts only gets here once its Shorts are done too (until then: Awaiting Shorts).
    { key: 'done', label: 'Completed', stages: VIDEO_DONE, dropStage: 'Ready to Upload' },
  ];
  const groups = () => isCustom()
    ? (pipeSetup().columns || []).map((c) => { const st = (pipeSetup().stages || []).filter((x) => x.column === c.key).map((x) => x.name); return { key: c.key, label: c.label, stages: st, dropStage: st[0], done: !!c.done }; })
    : VIDEO_GROUPS;
  const stageChip = (st) => `<span class="chip stage-chip">${esc(st)}</span>`;
  const kidsOf = (p) => S.projects.filter((x) => x.parent_id === p.id && !x.archived);
  const shortsDone = (p) => kidsOf(p).filter((k) => isDone(k.stage)).length;
  const pStageChip = (p) => p.stage === 'Awaiting Shorts'
    ? `<span class="chip stage-chip wait">${esc(stLabel('Awaiting Shorts'))} · ${shortsDone(p)} of ${kidsOf(p).length} done</span>`
    : stageChip(stLabel(p.stage)) + (p.stage === 'Scheduled' && p.scheduled_for ? ` <span class="faint small">${esc(fmtDate(p.scheduled_for))}</span>` : '');
  function viewPipeline(main) {
    const G = groups();
    if (!G.some((g) => g.key === S.pipeCol)) S.pipeCol = (G[0] || {}).key;
    if (S.tag && !wsTags().some((t) => t.name === S.tag)) S.tag = null;
    const all = S.projects.filter((p) => inChannel(p) && !p.parent_id && (!S.tag || (p.tags || []).includes(S.tag)));
    const active = all.filter((p) => !p.paused);
    const paused = all.filter((p) => p.paused);
    const shorts = (p) => S.projects.filter((x) => x.parent_id === p.id).length;
    const order = (a, b) => stages().indexOf(a.stage) - stages().indexOf(b.stage) || a.code.localeCompare(b.code, undefined, { numeric: true });
    const card = (p) => `<button class="tcard ${p.paused ? 'paused' : ''}" draggable="${can('projects_edit') && !p.paused ? 'true' : 'false'}" data-proj="${esc(p.id)}">
      <span class="foot" style="color:inherit">${pStageChip(p)}</span><span class="t">${esc(p.title)}</span>
      <span class="chips"><span class="pid">${esc(p.code)}</span>${S.channel === 'all' ? chanChip(p.channel_id) : ''}${typeChip(p.format)}${tagChips(p.tags)}${shorts(p) ? `<span class="chip lg">+${shorts(p)} Short${shorts(p) > 1 ? 's' : ''}</span>` : ''}${isCustom() ? '' : esChip(p.edit_status)}</span>
      ${isCustom() ? (tasksOn(p.id).length ? `<span class="foot">${tasksOn(p.id).map((tk) => `<i class="sb-task ${tk.status === 'done' ? 'done' : ''}" style="--tc:${esc(taskType(tk.task_type_id).color)}" title="${esc(taskType(tk.task_type_id).name)}: ${esc(TASK_STATUS[tk.status])}"></i>`).join('')}</span>` : '') + (p.due_date ? `<span class="foot">${dueText(p)}</span>` : '') : `<span class="foot">${editorLine(p)}</span>`}</button>`;
    const pl = viewTitle('pipeline', 'Pipeline');
    const title = S.channel === 'all' ? pl : chan(S.channel).name + ' · ' + pl;
    const gLabel = (g) => (L().groups && L().groups[g.key]) || g.label;
    main.innerHTML = topbar(title, can('projects_edit') ? `<button class="btn primary" id="pl-new">${svg('plus')}<span>New ${esc(itemWord().toLowerCase())}</span></button>` : '') + chanBar()
      + `<div class="toolbar" style="flex-wrap:wrap;margin-bottom:14px"><div class="seg" style="margin:0"><button class="${S.pipeTab === 'board' ? 'active' : ''}" data-tab="board">Board</button>${paused.length || tabOn('ideation') ? `<button class="${S.pipeTab === 'paused' ? 'active' : ''}" data-tab="paused">Paused · ${paused.length}</button>` : ''}</div>
        ${wsTags().length ? `<div class="tagbar">${wsTags().map((t) => `<button class="chip tag ${S.tag === t.name ? 'on' : ''}" style="--tc:${esc(t.color)}" data-tagf="${esc(t.name)}">${esc(t.name)}</button>`).join('')}</div>` : ''}</div>`
      + (S.pipeTab === 'paused'
        ? `<div class="notice">Paused projects were moved back to ideation. They keep their code and folder, and come back here when they're sent to the pipeline again.</div><div class="list">${paused.map((p) => `<button class="item" data-proj="${esc(p.id)}" style="text-align:left;color:inherit;font:inherit"><div class="main"><div class="title"><span class="pid">${esc(p.code)}</span> ${esc(p.title)}</div><div class="sub">${chanChip(p.channel_id)} In ideation: ${esc(colName((S.ideas.find((i) => i.id === p.idea_id) || {}).board_column || '') || '—')}</div></div></button>`).join('') || '<div class="empty">No paused projects.</div>'}</div>`
        : `<div class="coltabs">${groups().map((g) => `<button class="pill ${S.pipeCol === g.key ? 'active' : ''}" data-pcol="${g.key}">${esc(gLabel(g))} · ${active.filter((p) => g.stages.includes(p.stage)).length}</button>`).join('')}</div>
          <div class="board-wrap"><div class="board ideas-board pipe3" style="${G.length > 3 ? 'grid-auto-columns:minmax(240px,1fr)' : ''}">${groups().map((g) => { const items = active.filter((p) => g.stages.includes(p.stage)).sort(order); return `<section class="col ${S.pipeCol === g.key ? 'show' : ''}" data-drop="${g.key}" aria-label="${esc(gLabel(g))}"><div class="col-head"><h2>${esc(gLabel(g))}<span class="n">${items.length}</span></h2></div>${items.map(card).join('') || '<div class="faint small" style="padding:6px 4px">Nothing here</div>'}</section>`; }).join('')}</div></div>`);
    bindChanBar(main);
    $$('[data-tab]', main).forEach((b) => { b.onclick = () => { S.pipeTab = b.dataset.tab; render(); }; });
    $$('[data-pcol]', main).forEach((b) => { b.onclick = () => { S.pipeCol = b.dataset.pcol; render(); }; });
    $$('[data-tagf]', main).forEach((b) => { b.onclick = () => { S.tag = S.tag === b.dataset.tagf ? null : b.dataset.tagf; render(); }; });
    const nb = $('#pl-new', main); if (nb) nb.onclick = () => newItem();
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
        const g = groups().find((x) => x.key === col.dataset.drop);
        if (!p || !g || !g.dropStage || g.stages.includes(p.stage)) return;   // moving within a group: change the stage in the project
        try {
          await db.rpc('set_project_stage', { p_project: p.id, p_stage: g.dropStage });
          if (!isCustom() && g.key === 'done' && kidsOf(p).some((k) => !isDone(k.stage))) toast(`${p.code} will move to ${gLabel(g)} once its Shorts are done. Open it to complete it anyway.`, 'warning');
          if (!isCustom() && g.key === 'production' && PRE_EDIT.includes(p.stage)) toast(p.planned_editor ? 'Handed to ' + name(p.planned_editor) : 'Ready to edit — no editor planned yet', p.planned_editor ? 'success' : 'warning');
          await refresh();
        } catch (er) { fail(er); }
      };
    });
  }

  // Choose tags from the workspace's list (admins can add new ones in Settings → Layout).
  function pickTags(current, onSave) {
    const all = wsTags();
    const m = modal({ title: 'Tags', narrow: true,
      body: all.length ? `<div class="tagpick">${all.map((t) => `<label class="chip tag ${current.includes(t.name) ? 'on' : ''}" style="--tc:${esc(t.color)}"><input type="checkbox" value="${esc(t.name)}" ${current.includes(t.name) ? 'checked' : ''}> ${esc(t.name)}</label>`).join('')}</div>`
        : '<p class="muted">No tags yet. Admins add them in Settings → Layout.</p>',
      foot: all.length ? '<button class="btn primary" id="tg-save">Save</button>' : '' });
    $$('.tagpick input', m.root).forEach((c) => { c.onchange = () => c.parentElement.classList.toggle('on', c.checked); });
    const sv = $('#tg-save', m.root); if (sv) sv.onclick = (e) => busy(e.currentTarget, async () => { await onSave($$('.tagpick input', m.root).filter((c) => c.checked).map((c) => c.value)); m.close(); });
  }

  // A new item straight onto the board (no ideation needed).
  function newItem() {
    const chans = S.channels;
    if (!chans.length) { toast(`Add a ${chanWord().toLowerCase()} first in Settings.`, 'warning'); return; }
    const m = modal({ title: 'New ' + itemWord().toLowerCase(), narrow: true, focus: true,
      body: `<label class="field"><span>Title</span><input type="text" id="nI-title"></label>
        <div class="row2"><label class="field"><span>${esc(chanWord())}</span><select id="nI-chan">${sel(chans.map((c) => [c.id, c.name]), S.channel !== 'all' ? S.channel : chans[0].id)}</select></label>
        <label class="field"><span>Type</span><select id="nI-type">${sel(typeOptions(), itemTypes()[0].name)}</select></label></div>
        <label class="field"><span>Stage</span><select id="nI-stage">${sel(stages().filter((x) => !stageOff(x)).map((x) => [x, stLabel(x)]), stages()[0])}</select></label>`,
      foot: '<button class="btn" data-c>Cancel</button><button class="btn primary" id="nI-go">Create</button>' });
    $('[data-c]', m.root).onclick = m.close;
    $('#nI-go', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const t = $('#nI-title', m.root).value.trim(); if (!t) { toast('Give it a title.', 'warning'); return; }
      const id = await db.rpc('create_project', { p_channel: $('#nI-chan', m.root).value, p_title: t, p_format: $('#nI-type', m.root).value, p_stage: $('#nI-stage', m.root).value });
      await loadWork(); m.root.remove(); S.modalOpen = false; toast('Created', 'success'); openProject(id);
    });
  }

  async function openProject(id) {
    let p = S.projects.find((x) => x.id === id); if (!p) return;
    const m = modal({ title: p.code + ' · ' + p.title, wide: true, body: '<div class="loading"><div class="spinner"></div></div>' });
    let editing = false;
    const draw = async () => {
      p = S.projects.find((x) => x.id === id);
      if (!p) { m.close(); return; }
      const ideaId = p.idea_id || ((S.ideas.find((x) => x.project_id === id) || {}).id);
      const [{ comments, activity }, adjustments] = await Promise.all([
        linkedHistory(ideaId, id),
        db.list('adjustments', { eq: { project_id: id }, order: [['round', false], ['created_at', true]] }),
      ]);
      const edit = can('projects_edit');
      const isEditor = p.assigned_editor === uid();
      const si = stages().indexOf(p.stage);
      const latestRound = adjustments.length ? adjustments[0].round : 0;
      const adj = adjustments.filter((a) => a.round === latestRound);
      const kids = S.projects.filter((x) => x.parent_id === p.id);
      const folder = p.drive_folder_url;
      const steps = stages().filter((s) => s !== 'Completed' && (!stageOff(s) || s === p.stage) && (s !== 'Awaiting Shorts' || kids.length || p.stage === s));
      m.body.innerHTML = `
        ${p.paused ? '<div class="notice">This is paused while it\'s back in ideation.</div>' : `<ol class="stage-steps" style="grid-template-columns:repeat(${steps.length},minmax(0,1fr))">${steps.map((s) => { const k = stages().indexOf(s); return `<li class="${k < si ? 'done' : k === si ? 'cur' : ''}">${esc(stLabel(s))}</li>`; }).join('')}</ol>`}
        ${!isCustom() && edit && !p.paused && PRE_EDIT.includes(p.stage) ? `<div class="handover"><div><b>Footage recorded?</b><div class="muted small">${p.planned_editor ? 'Marking it ready to edit hands it to ' + esc(name(p.planned_editor)) + ' and adds it to their edits.' : 'No editor is planned yet. Pick one on the right first, or it will wait in Editing as unassigned.'}</div></div><button class="btn primary" id="p-handover">${svg('check')} Mark recorded · ready to edit</button></div>` : ''}
        ${p.stage === 'Awaiting Shorts' ? `<div class="handover"><div><b>Waiting for Shorts · ${shortsDone(p)} of ${kidsOf(p).length} done</b><div class="muted small">The edit is approved. It moves to Completed and the scheduler once all its Shorts are done.</div></div>${edit ? '<button class="btn" id="p-force">Complete anyway</button>' : ''}</div>` : ''}
        ${can('review') && p.edit_status === 'pending_review' ? `<div class="handover" style="border-color:var(--attention-border)"><div><b>Ready to review</b><div class="muted small">Submitted ${esc(fmtWhen(p.submitted_at))} by ${esc(name(p.assigned_editor))}</div></div><button class="btn primary" id="p-approve">Approve</button><button class="btn" id="p-adjust">Request adjustments</button></div>` : ''}
        ${adj.length ? `<div class="adj"><h4>Adjustments · round ${latestRound}</h4>${adj.map((a) => `<label><input type="checkbox" data-adj="${esc(a.id)}" ${a.done ? 'checked' : ''} ${isEditor || can('review') ? '' : 'disabled'}> ${esc(a.body)}</label>`).join('')}</div>` : ''}
        <div class="split"><div class="a">
          ${editing ? `<label class="field"><span>Title</span><input type="text" id="p-title" value="${esc(p.title)}"></label>${briefEdit(p.brief)}
 ${isCustom() ? '' : `<label class="field"><span>Notes for the editor</span><textarea id="p-notes" rows="3" placeholder="What the editor needs to know" data-rich>${esc(p.editor_notes || '')}</textarea><div class="ta-preview"></div></label>`}
            <div class="actions" style="margin:-4px 0 18px"><button class="btn primary" id="p-save">Save changes</button><button class="btn" id="p-cancel">Cancel</button></div>`
          : `<div class="section-label" style="display:flex;align-items:center;margin-top:0">Brief<span class="grow"></span>${edit ? `<button class="btn small" id="p-edit">${svg('edit')}<span>Edit</span></button>` : ''}</div>${briefView(p.brief)}
            ${isCustom() ? '' : `<div class="section-label">Notes for the editor</div><div class="note rich" style="margin-bottom:14px">${p.editor_notes ? rich(p.editor_notes) : '<span class="faint">—</span>'}</div>`}`}
          ${isCustom() ? '' : `<div class="section-label">Shorts</div>
          <div class="list" style="margin-bottom:10px">${kids.map((k) => `<button class="item" data-kid="${esc(k.id)}" style="text-align:left;color:inherit;font:inherit"><div class="main"><div class="title"><span class="pid">${esc(k.code)}</span> ${esc(k.title)}</div><div class="sub">${stageChip(stLabel(k.stage))}${k.scheduled_for ? ' · ' + esc(fmtDate(k.scheduled_for)) : ''}</div></div>${esChip(k.edit_status)}</button>`).join('') || '<div class="faint small">No Shorts yet.</div>'}</div>
          ${edit ? '<button class="btn small" id="p-addshort">' + svg('plus') + ' Add Short</button>' : ''}`}
          ${(S.taskTypes || []).length || tasksOn(p.id).length ? `<div class="section-label">Tasks</div>
            <div class="list" style="margin-bottom:10px">${tasksOn(p.id).map((tk) => `<button class="item" data-ptask="${esc(tk.id)}" style="text-align:left;color:inherit;font:inherit"><div class="main"><div class="title">${ttChip(tk)} ${esc(tk.title)}</div><div class="sub">${tk.assignee ? esc(name(tk.assignee)) : 'No one yet'}${tk.due_date ? ' · due ' + esc(fmtDate(tk.due_date)) : ''}</div></div>${tStatusChip(tk.status)}</button>`).join('') || '<div class="faint small">No tasks yet.</div>'}</div>
            ${can('tasks_manage') && (S.taskTypes || []).length ? '<button class="btn small" id="p-addtask">' + svg('plus') + ' Add task</button>' : ''}` : ''}
          <div class="section-label">Comments</div>
          <div class="comments">${commentsHtml(comments)}</div>
          ${commentBox('p-cmt')}
          <button class="btn" id="p-comment">Comment</button>
        </div><div class="b">
          <div class="panel"><div class="meta-list">
            <div><span>${esc(chanWord())}</span>${chanChip(p.channel_id)}</div>
            <div><span>Stage</span>${edit && !p.paused ? `<select id="p-stage" style="width:auto">${sel(stages().filter((s) => !stageOff(s) || s === p.stage).map((s) => [s, stLabel(s)]), p.stage)}</select>` : esc(stLabel(p.stage))}</div>
            ${p.edit_status ? `<div><span>Edit</span>${esChip(p.edit_status)}</div>` : ''}
            <div><span>${isCustom() ? 'Type' : 'Format'}</span>${edit && isCustom() ? `<select id="p-type" class="mini" style="max-width:170px">${sel(typeOptions(), p.format)}</select>` : typeChip(p.format)}</div>
            ${wsTags().length || (p.tags || []).length ? `<div><span>Tags</span><span class="ptags">${tagChips(p.tags)}${edit ? `<button class="chip tag add" id="p-tags">${(p.tags || []).length ? 'Edit' : '+ Add'}</button>` : ''}</span></div>` : ''}
            ${isCustom() ? `<div><span>Due</span>${edit ? `<input type="date" id="p-due" value="${esc(p.due_date ? String(p.due_date).slice(0, 10) : '')}" style="width:auto">` : esc(fmtDate(p.due_date) || '—')}</div>
            ${tabOn('schedule') ? `<div><span>${esc(viewTitle('schedule', 'Scheduler') === 'Scheduler' ? 'Date' : 'Date')}</span>${edit ? `<input type="date" id="p-sched" value="${esc(p.scheduled_for ? String(p.scheduled_for).slice(0, 10) : '')}" style="width:auto">` : esc(fmtDate(p.scheduled_for) || '—')}</div>` : ''}
            ${p.date_completed ? `<div><span>Finished</span>${esc(fmtDate(p.date_completed))}</div>` : ''}` : `
            <div><span>Record date</span>${edit ? `<input type="date" id="p-rec" value="${esc(p.record_date || '')}" style="width:auto">` : esc(fmtDate(p.record_date) || '—')}</div>
            ${isDone(p.stage) ? `<div><span>Goes live</span>${p.uploaded_on ? `<span style="color:var(--success)">Live ${esc(fmtDate(p.uploaded_on))}</span>` : p.scheduled_for ? esc(fmtDate(p.scheduled_for)) : '<span class="faint">Not scheduled</span>'}</div>` : ''}
            ${p.youtube_url ? `<div><span>YouTube</span><a href="${esc(p.youtube_url)}" target="_blank" rel="noopener">▶ Watch</a></div>` : ''}
            ${!p.parent_id && can('payments_edit') && !p.payment_id ? `<div><span>Pay in</span><select id="p-paymonth" class="mini" style="max-width:170px">${sel(payMonthOptions(p), p.pay_month || '')}</select></div>` : ''}
            <div><span>Edit due</span>${edit ? `<input type="date" id="p-due" value="${esc(p.due_date || '')}" style="width:auto">` : esc(fmtDate(p.due_date) || '—')}</div>`}
            <div><span>Drive folder</span>${folder ? `<a href="${esc(folder)}" target="_blank" rel="noopener">${svg('folder')} Open</a>` : `<span class="faint">${chan(p.channel_id).extras && chan(p.channel_id).extras.drive_folder_id ? 'Being created…' : 'Not linked'}</span>`}</div>
          </div>${edit ? `<label class="field" style="margin:12px 0 0"><span>Drive folder link</span><input type="text" id="p-folder" value="${esc(folder || '')}" placeholder="https://drive.google.com/…"></label>` : ''}</div>
          ${isCustom() ? '' : `<div class="panel"><h3>Editor</h3>
            <div class="small" style="margin-bottom:8px">${editorLine(p)}${!p.assigned_editor && p.planned_editor ? '<div class="faint small" style="margin-top:4px">Not visible to them until it\'s ready to edit.</div>' : ''}</div>
            ${can('editing_manage') ? `<label class="field" style="margin:0"><span>${PRE_EDIT.includes(p.stage) ? 'Planned editor' : 'Editor'}</span><select id="p-editor">${sel(memberOptions(), p.assigned_editor || p.planned_editor || '')}</select></label>` : ''}
          </div>`}
          ${edit && !p.paused ? `<div class="panel"><h3>Move</h3>${tabOn('ideation') ? `<label class="field"><span>Move back to ideation</span><select id="p-pausecol">${sel(ideaCols(), 'new')}</select></label><button class="btn" id="p-pause" style="width:100%;color:var(--attention);border-color:var(--attention-border)">Move back to ideation</button>
            <div class="faint small" style="margin-top:8px">${isCustom() ? `Keeps ${esc(p.code)} and brings it back here when it's sent again.` : `Keeps ${esc(p.code)}, its editor row and folder, and takes it out of the editor's list.`}</div>` : ''}
            <button class="btn" id="p-archive" style="width:100%;margin-top:10px">${svg('archive')}<span>Archive</span></button></div>` : ''}
          <div class="panel"><h3>Activity</h3><div class="log">${activity.map(activityText).join('<br>') || 'No activity yet.'}</div></div>
        </div></div>`;
      const b = m.body;
      bindBrief(b); bindCommentBox(b);
      const notesTa = $('#p-notes', b); if (notesTa) imageBox(notesTa);
      const on = (s, fn) => { const x = $(s, b); if (x) x.onclick = (e) => busy(e.currentTarget, fn); };
      const reload = async () => { await loadWork(); await draw(); };
      const pe = $('#p-edit', b); if (pe) pe.onclick = () => { editing = true; draw().catch(fail); };
      const pc = $('#p-cancel', b); if (pc) pc.onclick = () => { editing = false; draw().catch(fail); };
      // Dates and the folder link save as soon as they change.
      const pty = $('#p-type', b); if (pty) pty.onchange = async () => { try { await db.update('projects', { id }, { format: pty.value }); toast('Saved', 'success'); await reload(); } catch (e) { fail(e); } };
      const psc = $('#p-sched', b); if (psc) psc.onchange = async () => { try { await db.rpc('schedule_project', { p_project: id, p_date: psc.value || null, p_time: null }); toast('Saved', 'success'); await loadWork(); } catch (e) { fail(e); } };
      const ptg = $('#p-tags', b); if (ptg) ptg.onclick = () => pickTags(p.tags || [], async (tags) => { await db.update('projects', { id }, { tags }); await reload(); });
      [['#p-rec', 'record_date'], ['#p-due', 'due_date'], ['#p-folder', 'drive_folder_url']].forEach(([sel3, col]) => {
        const x = $(sel3, b); if (!x) return;
        x.onchange = async () => { try { await db.update('projects', { id }, { [col]: x.value.trim() || null }); toast('Saved', 'success'); await loadWork(); } catch (e) { fail(e); } };
      });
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
        await db.update('projects', { id }, { title: $('#p-title', b).value.trim() || p.title, brief: readBrief(b), editor_notes: $('#p-notes', b) ? ($('#p-notes', b).value.trim() || null) : p.editor_notes });
        editing = false; toast('Saved', 'success'); await reload();
      });
      const st = $('#p-stage', b); if (st) st.onchange = async () => { try { await db.rpc('set_project_stage', { p_project: id, p_stage: st.value }); await reload(); } catch (e) { fail(e); } };
      const ed = $('#p-editor', b); if (ed) ed.onchange = async () => { try { await db.rpc('set_project_editor', { p_project: id, p_editor: ed.value || null }); toast('Editor updated', 'success'); await reload(); } catch (e) { fail(e); } };
      on('#p-force', async () => { if (!(await confirmBox('Complete ' + p.code + ' anyway?', 'It moves to Completed and the scheduler now, even though some of its Shorts aren\'t done.', 'Complete anyway'))) return; await db.rpc('complete_package', { p_project: id }); toast('Moved to Completed', 'success'); await reload(); });
      const pm = $('#p-paymonth', b); if (pm) pm.onchange = async () => { try { await db.update('projects', { id }, { pay_month: pm.value || null }); toast(pm.value ? 'It will be paid in ' + monthName(pm.value) : 'Paid in the month it completes', 'success'); await loadWork(); } catch (e) { fail(e); } };
      on('#p-pause', async () => { await db.rpc('pause_project', { p_project: id, p_column: $('#p-pausecol', b).value }); toast('Moved back to ideation', 'success'); await loadWork(); m.close(); });
      on('#p-archive', async () => { if (!(await confirmBox('Archive ' + p.code + '?', (isDone(p.stage) ? '' : 'It isn\'t finished yet (' + p.stage + '). ') + 'It moves to the Archive. You can restore it from there.', 'Archive'))) return; await db.update('projects', { id }, { archived: true, archived_on: today() }); await loadWork(); m.close(); });
      on('#p-comment', async () => { const t = $('#p-cmt', b).value.trim(); if (!t) { toast('Write a comment first.', 'warning'); return; } await db.rpc('add_comment', { p_idea: null, p_project: id, p_body: t, p_kind: 'comment' }); await draw(); });
      on('#p-addshort', async () => {
        const n = kids.length + 1;
        await db.insert('projects', { workspace_id: S.ws.id, channel_id: p.channel_id, code: p.code + '-S' + n, parent_id: p.id, title: p.title + ' · Short ' + n, format: 'Short',
          stage: p.stage === 'Awaiting Shorts' ? 'Ready to Edit' : p.stage, planned_editor: p.planned_editor, assigned_editor: PRE_EDIT.includes(p.stage) ? null : p.assigned_editor,
          edit_status: PRE_EDIT.includes(p.stage) || !p.assigned_editor ? null : 'not_started', created_by: uid() });
        toast('Short added', 'success'); await reload();
      });
      $$('[data-ptask]', b).forEach((k) => { k.onclick = () => { m.root.remove(); S.modalOpen = false; openTask(k.dataset.ptask); }; });
      const at = $('#p-addtask', b); if (at) at.onclick = () => { m.root.remove(); S.modalOpen = false; newTask(id); };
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
    main.innerHTML = topbar(viewTitle('myedits', 'My edits')) + (myChans.length > 1 ? chanBar() : '')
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
      return `<div class="ecard"><div class="top"><div><div class="t">${esc(p.title)}</div></div>${esChip(p.edit_status)}</div>
        <div class="chips" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><span class="pid">${esc(p.code)}</span>${typeChip(p.format)}${chanChip(p.channel_id)}${p.due_date ? `<span class="muted small">Due ${esc(fmtDate(p.due_date))}</span>` : ''}</div>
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
    const unassigned = ps.filter((p) => !PRE_EDIT.includes(p.stage) && !p.assigned_editor && !isDone(p.stage) && p.stage !== 'Awaiting Shorts');
    const coming = ps.filter((p) => PRE_EDIT.includes(p.stage) && p.planned_editor);
    const editors = Array.from(new Set(ps.filter((p) => p.assigned_editor && p.edit_status && p.edit_status !== 'complete').map((p) => p.assigned_editor)));
    const row = (p, extra) => `<div class="item" style="cursor:default"><div class="main"><div class="title"><span class="pid">${esc(p.code)}</span> ${esc(p.title)}</div><div class="sub">${chanChip(p.channel_id)} ${extra || ''}</div></div>
      <button class="btn small" data-open="${p.id}">Open</button></div>`;
    main.innerHTML = topbar(viewTitle('editing', 'Editing')) + chanBar()
      + `<div class="section-label">Waiting for review · ${review.length}</div><div class="list">${review.map((p) => row(p, `${who(p.assigned_editor)} · submitted ${esc(fmtWhen(p.submitted_at))}`)).join('') || '<div class="empty">Nothing waiting for review.</div>'}</div>`
      + `<div class="split" style="margin-top:6px"><div class="a"><div class="section-label">Editors</div>${editors.map((e) => { const mine = ps.filter((p) => p.assigned_editor === e && p.edit_status !== 'complete'); const c = (s) => mine.filter((p) => p.edit_status === s).length;
          return `<div class="panel"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">${who(e)}<b class="small">${mine.length} active</b></div><div class="muted small">${c('not_started')} to start · ${c('in_progress')} in progress · ${c('adjustments')} adjustments · ${c('pending_review')} in review</div></div>`; }).join('') || '<div class="empty">No editors have active work.</div>'}
        </div><div class="b"><div class="section-label">Ready to edit, no editor · ${unassigned.length}</div><div class="list">${unassigned.map((p) => `<div class="item" style="cursor:default"><div class="main"><div class="title"><span class="pid">${esc(p.code)}</span> ${esc(p.title)}</div><div class="sub">${chanChip(p.channel_id)}</div></div>${can('editing_manage') ? `<select data-assign="${p.id}" style="width:auto" aria-label="Assign editor">${sel(memberOptions(null, 'Assign editor…'), '')}</select>` : ''}</div>`).join('') || '<div class="empty">Every edit has an editor.</div>'}</div>
        <div class="section-label">Coming up · planned, not handed over</div><div class="list">${coming.map((p) => row(p, `${esc(stLabel(p.stage))} · planned: ${esc(name(p.planned_editor))}`)).join('') || '<div class="faint small">Nothing planned yet.</div>'}</div></div></div>`;
    bindChanBar(main);
    $$('[data-open]', main).forEach((b) => { b.onclick = () => openProject(b.dataset.open); });
    $$('[data-assign]', main).forEach((s) => { s.onchange = async () => { if (!s.value) return; try { await db.rpc('set_project_editor', { p_project: s.dataset.assign, p_editor: s.value }); toast('Editor assigned', 'success'); await refresh(); } catch (e) { fail(e); } }; });
  }

  // ------------------------------------------------------------------ tasks (thumbnails and anything else a role does)
  const taskType = (id) => (S.taskTypes || []).find((t) => t.id === id) || { name: 'Task', color: '#9095a3' };
  const roleById = (id) => (S.roles || []).find((r) => r.id === id) || null;
  const roleMembers = (rid) => (S.memberRoles || []).filter((m) => m.role_id === rid).map((m) => m.user_id);
  const userRoles = (u) => (S.memberRoles || []).filter((m) => m.user_id === u).map((m) => roleById(m.role_id)).filter(Boolean);
  const tStatusChip = (st) => `<span class="chip ts-${esc(st)}">${esc(TASK_STATUS[st] || st)}</span>`;
  const ttChip = (t) => `<span class="chip lg tchip" style="--tc:${esc(taskType(t.task_type_id).color)}">${esc(taskType(t.task_type_id).name)}</span>`;
  const projOf = (t) => t.project_id ? (S.projects.find((p) => p.id === t.project_id) || null) : null;
  const tasksOn = (pid) => (S.tasks || []).filter((t) => t.project_id === pid);
  const dueText = (t) => !t.due_date ? '' : (t.status !== 'done' && String(t.due_date).slice(0, 10) < today() ? `<span class="small" style="color:var(--danger)">Overdue · ${esc(fmtDate(t.due_date))}</span>` : `<span class="muted small">Due ${esc(fmtDate(t.due_date))}</span>`);
  const taskCard = (t, opts) => {
    const p = projOf(t);
    return `<button class="tcard task" data-task="${t.id}" style="--tc:${esc(taskType(t.task_type_id).color)}">
      <span class="foot" style="color:inherit">${p ? `<span class="pid">${esc(p.code)}</span>` : ''}${tStatusChip(t.status)}</span>
      <span class="t">${esc(p ? p.title : t.title)}</span>
      <span class="chips">${ttChip(t)}${p ? typeChip(p.format) : ''}${dueText(t)}</span>
      ${opts && opts.who ? `<span class="foot">${t.assignee ? who(t.assignee) : '<span class="faint">Unassigned</span>'}</span>` : ''}</button>`;
  };

  // My tasks: the person's own work, grouped by what needs doing.
  function viewMyTasks(main) {
    const mine = (S.tasks || []).filter((t) => t.assignee === uid());
    const open = mine.filter((t) => t.status !== 'done');
    const group = (title, list, hint) => `<div class="section-label">${title} · ${list.length}</div>${list.length ? `<div class="task-grid">${list.map((t) => taskCard(t)).join('')}</div>` : `<div class="faint small" style="margin-bottom:12px">${hint}</div>`}`;
    const by = (st) => open.filter((t) => st.includes(t.status)).sort((a, b) => String(a.due_date || '9').localeCompare(String(b.due_date || '9')));
    const done = mine.filter((t) => t.status === 'done').sort((a, b) => String(b.date_completed || '').localeCompare(String(a.date_completed || ''))).slice(0, 12);
    const myRoles = userRoles(uid());
    main.innerHTML = topbar(viewTitle('mytasks', 'My tasks'))
      + `${myRoles.length ? `<div class="chips" style="display:flex;gap:6px;margin:-6px 0 14px;flex-wrap:wrap">${myRoles.map((r) => `<span class="chip lg tchip" style="--tc:${esc(r.color)}">${esc(r.name)}</span>`).join('')}</div>` : ''}`
      + `<div class="stats"><div class="stat"><div class="k">To do</div><div class="v">${by(['todo']).length}</div></div><div class="stat"><div class="k">Changes asked</div><div class="v">${by(['changes']).length}</div></div><div class="stat"><div class="k">In progress</div><div class="v">${by(['in_progress']).length}</div></div><div class="stat"><div class="k">Waiting for review</div><div class="v">${by(['review']).length}</div></div></div>`
      + group('Needs you', by(['changes', 'todo', 'in_progress']), 'Nothing to do right now. New tasks appear here when they\'re given to you.')
      + group('Waiting for review', by(['review']), 'Nothing waiting for review.')
      + (done.length ? group('Recently done', done, '') : '');
    $$('[data-task]', main).forEach((b) => { b.onclick = () => openTask(b.dataset.task); });
  }

  // Tasks board for whoever manages tasks: every task by status, filtered by type and person.
  function viewTasks(main) {
    const types = S.taskTypes || [];
    const people = Array.from(new Set((S.tasks || []).map((t) => t.assignee).filter(Boolean)));
    let list = (S.tasks || []).filter((t) => (S.taskType === 'all' || t.task_type_id === S.taskType) && (S.taskWho === 'all' || (S.taskWho === 'none' ? !t.assignee : t.assignee === S.taskWho)));
    list = list.filter((t) => { const p = projOf(t); return !p || inChannel(p); });
    const recent = addDays(today(), -30);
    main.innerHTML = topbar(viewTitle('tasks', 'Tasks'), `<button class="btn primary" id="t-new">${svg('plus')}<span>New task</span></button>`) + chanBar()
      + `<div class="toolbar" style="flex-wrap:wrap"><div class="seg">${[['all', 'All types']].concat(types.map((t) => [t.id, t.name])).map(([k, l]) => `<button class="${S.taskType === k ? 'active' : ''}" data-tt="${k}">${esc(l)}</button>`).join('')}</div>
        <select id="t-who" style="width:auto">${sel([['all', 'Everyone'], ['none', 'Unassigned']].concat(people.map((u) => [u, name(u)])), S.taskWho)}</select></div>`
      + `<div class="board-wrap"><div class="board tasks-board">${TASK_COLS.map(([k, l]) => { const items = list.filter((t) => t.status === k && (k !== 'done' || String(t.date_completed || '') >= recent));
          return `<section class="col show"><div class="col-head"><h2>${esc(l)}<span class="n">${items.length}</span></h2></div>${items.map((t) => taskCard(t, { who: true })).join('') || '<div class="faint small" style="padding:6px 4px">Nothing here</div>'}</section>`; }).join('')}</div></div>
      <div class="faint small" style="margin-top:8px">Done shows the last 30 days.</div>`;
    bindChanBar(main);
    $$('[data-tt]', main).forEach((b) => { b.onclick = () => { S.taskType = b.dataset.tt; render(); }; });
    $('#t-who', main).onchange = (e) => { S.taskWho = e.target.value; render(); };
    $('#t-new', main).onclick = () => newTask(null);
    $$('[data-task]', main).forEach((b) => { b.onclick = () => openTask(b.dataset.task); });
  }

  // Make a task by hand (from the Tasks board or a project).
  function newTask(projectId) {
    const types = S.taskTypes || [];
    if (!types.length) { toast('Add a task type first in Settings → Roles and automations.', 'warning'); return; }
    const projs = S.projects.filter((p) => !p.paused).sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
    const m = modal({ title: 'New task', narrow: true, focus: true,
      body: `<label class="field"><span>Type</span><select id="nt-type">${sel(types.map((t) => [t.id, t.name]), types[0].id)}</select></label>
        <label class="field"><span>Video</span><select id="nt-proj">${sel([['', 'Not for a video']].concat(projs.map((p) => [p.id, p.code + ' · ' + p.title])), projectId || '')}</select></label>
        <label class="field"><span>Title</span><input type="text" id="nt-title" placeholder="Filled in from the type and video"></label>
        <div class="row2"><label class="field"><span>Give it to</span><select id="nt-who"></select></label><label class="field"><span>Due</span><input type="date" id="nt-due"></label></div>
        <label class="field"><span>Instructions</span><textarea id="nt-notes" rows="3"></textarea></label>`,
      foot: '<button class="btn" data-c>Cancel</button><button class="btn primary" id="nt-go">Create task</button>' });
    const typeSel = $('#nt-type', m.root);
    const fill = () => {
      const tt = taskType(typeSel.value);
      const pool = tt.role_id ? roleMembers(tt.role_id) : [];
      const everyone = Array.from(new Set(pool.concat(S.members.map((x) => x.user_id))));
      $('#nt-who', m.root).innerHTML = sel([['', 'No one yet']].concat(everyone.map((u) => [u, name(u) + (pool.includes(u) ? ' · ' + (roleById(tt.role_id) || {}).name : '')])), pool[0] || '');
      if (!$('#nt-notes', m.root).value) $('#nt-notes', m.root).value = tt.instructions || '';
    };
    typeSel.onchange = fill; fill();
    $('[data-c]', m.root).onclick = m.close;
    $('#nt-go', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const tt = taskType(typeSel.value); const pid = $('#nt-proj', m.root).value || null; const p = pid ? S.projects.find((x) => x.id === pid) : null;
      await db.insert('tasks', { workspace_id: S.ws.id, project_id: pid, task_type_id: tt.id, title: $('#nt-title', m.root).value.trim() || (tt.name + (p ? ' · ' + p.code : '')),
        assignee: $('#nt-who', m.root).value || null, due_date: $('#nt-due', m.root).value || null, notes: $('#nt-notes', m.root).value.trim() || null, created_by: uid() });
      toast('Task created', 'success'); m.close(); await loadWork();
    });
  }

  // One task: what to do, what was made, the review, and a conversation.
  async function openTask(id) {
    let t = (S.tasks || []).find((x) => x.id === id); if (!t) return;
    const m = modal({ title: t.title, wide: true, body: '<div class="loading"><div class="spinner"></div></div>' });
    let editing = false;
    const draw = async () => {
      t = (S.tasks || []).find((x) => x.id === id); if (!t) { m.close(); return; }
      const [comments, activity] = await Promise.all([
        db.list('comments', { eq: { task_id: id }, order: [['created_at', true]] }).catch(() => []),
        db.list('activity', { eq: { task_id: id }, order: [['created_at', false]], limit: 20 }).catch(() => []),
      ]);
      const tt = taskType(t.task_type_id); const p = projOf(t);
      const mgr = can('tasks_manage'); const mine = t.assignee === uid();
      const canWork = mine || mgr;
      const pool = tt.role_id ? roleMembers(tt.role_id) : [];
      const everyone = Array.from(new Set(pool.concat(S.members.map((x) => x.user_id), t.assignee ? [t.assignee] : [])));
      const actions = [];
      if (mine && t.status === 'todo') actions.push('<button class="btn" data-ts="in_progress">Start</button>');
      if (mine && ['todo', 'in_progress', 'changes'].includes(t.status)) actions.push(`<button class="btn primary" data-ts="review">${tt.needs_review ? 'Submit for review' : 'Mark done'}</button>`);
      if (mgr && t.status === 'review') actions.push('<button class="btn primary" data-ts="done">Approve</button><button class="btn" id="tk-changes">Request changes</button>');
      if (mgr && !mine && ['todo', 'in_progress', 'changes'].includes(t.status)) actions.push('<button class="btn ghost" data-ts="done">Mark done</button>');
      if (mgr && t.status === 'done') actions.push('<button class="btn ghost" data-ts="todo">Reopen</button>');
      const lastFeedback = comments.filter((c) => c.kind === 'feedback').pop();
      m.body.innerHTML = `
        <div class="handover ${t.status === 'review' ? 'attn' : ''}" style="${t.status === 'review' ? 'border-color:var(--attention-border)' : ''}"><div>${ttChip(t)} ${tStatusChip(t.status)}
          <div class="muted small" style="margin-top:6px">${t.status === 'review' ? `Submitted ${esc(fmtWhen(t.submitted_at))} by ${esc(name(t.assignee))}` : t.status === 'changes' ? 'Changes were requested. Update it and submit again.' : t.status === 'done' ? 'Done ' + esc(fmtDate(t.date_completed)) : tt.needs_review ? 'Submit it when it\'s ready; it\'s then reviewed.' : 'Mark it done when it\'s finished.'}</div></div>${actions.join('')}</div>
        ${t.status === 'changes' && lastFeedback ? `<div class="adj"><h4>Changes requested</h4><div class="rich">${rich(lastFeedback.body)}</div></div>` : ''}
        <div class="split"><div class="a">
          <div class="section-label" style="margin-top:0">Instructions</div><div class="note rich" style="margin-bottom:14px">${t.notes ? rich(t.notes) : '<span class="faint">—</span>'}</div>
          <div class="section-label" style="display:flex;align-items:center">What was made<span class="grow"></span>${canWork && !editing && t.status !== 'done' ? `<button class="btn small" id="tk-edit">${svg('edit')}<span>${t.result ? 'Edit' : 'Add'}</span></button>` : ''}</div>
          ${editing ? `<div class="field"><textarea id="tk-result" rows="5" data-rich placeholder="Add the files: paste or drop images here, or links">${esc(t.result || '')}</textarea><div class="ta-preview"></div>
              <div class="ftools"><button type="button" class="btn small ghost" id="tk-img">${svg('image')}<span>Add image</span></button><span class="faint small">Images, links and notes</span></div></div>
              <div class="actions" style="margin:-4px 0 18px"><button class="btn primary" id="tk-save">Save</button><button class="btn" id="tk-cancel">Cancel</button></div>`
            : `<div class="note rich tk-result" style="margin-bottom:14px">${t.result ? rich(t.result) : '<span class="faint">Nothing added yet.</span>'}</div>`}
          <div class="section-label">Comments</div>
          <div class="comments">${commentsHtml(comments)}</div>
          ${commentBox('tk-cmt')}<button class="btn" id="tk-comment">Comment</button>
        </div><div class="b">
          <div class="panel"><div class="meta-list">
            ${p ? `<div><span>${esc(itemWord())}</span><button class="linklike" id="tk-proj"><span class="pid">${esc(p.code)}</span> ${esc(p.title)}</button></div><div><span>${esc(chanWord())}</span>${chanChip(p.channel_id)}</div><div><span>Type</span>${typeChip(p.format)}</div>${p.scheduled_for ? `<div><span>Goes live</span>${esc(fmtDate(p.scheduled_for))}</div>` : ''}${p.drive_folder_url ? `<div><span>Drive folder</span><a href="${esc(p.drive_folder_url)}" target="_blank" rel="noopener">${svg('folder')} Open</a></div>` : ''}` : ''}
            <div><span>Done by</span>${mgr ? `<select id="tk-who" class="mini" style="max-width:170px">${sel([['', 'No one yet']].concat(everyone.map((u) => [u, name(u)])), t.assignee || '')}</select>` : (t.assignee ? who(t.assignee) : '<span class="faint">No one yet</span>')}</div>
            <div><span>Due</span>${mgr ? `<input type="date" id="tk-due" value="${esc(t.due_date ? String(t.due_date).slice(0, 10) : '')}">` : esc(fmtDate(t.due_date) || '—')}</div>
            ${(mgr || can('payments_view')) && (t.amount != null || tt.pay_rate) ? `<div><span>Pay</span>${money(t.amount != null ? t.amount : (p && p.format === 'Short' && tt.pay_rate_short != null ? tt.pay_rate_short : tt.pay_rate))}${t.payment_id ? ' <span class="faint small">paid</span>' : ''}</div>` : ''}
          </div></div>
          ${mgr ? `<div class="panel"><h3>Instructions</h3><textarea id="tk-notes" rows="4">${esc(t.notes || '')}</textarea><button class="btn small" id="tk-notes-save" style="margin-top:8px">Save instructions</button></div>` : ''}
          <div class="panel"><h3>Activity</h3><div class="log">${activity.map(activityText).join('<br>') || 'No activity yet.'}</div></div>
          ${mgr ? '<button class="btn ghost danger" id="tk-del" style="width:100%">Delete task</button>' : ''}
        </div></div>`;
      const b = m.body;
      hydrate(b); bindCommentBox(b);
      const reload = async () => { await loadWork(); await draw(); };
      const on = (sel2, fn) => { const x = $(sel2, b); if (x) x.onclick = (e) => busy(e.currentTarget, fn); };
      $$('[data-ts]', b).forEach((x) => { x.onclick = (e) => busy(e.currentTarget, async () => {
        const st = x.dataset.ts;
        if (st === 'review' && !t.result && !(await confirmBox('Submit without adding anything?', 'Nothing has been added under "What was made". You can still submit.', 'Submit'))) return;
        await db.rpc('task_set_status', { p_task: id, p_status: st, p_note: null });
        toast({ in_progress: 'Started', review: tt.needs_review ? 'Submitted for review' : 'Done', done: 'Approved', todo: 'Reopened' }[st] || 'Updated', 'success'); await reload();
      }); });
      on('#tk-changes', async () => {
        const mm = modal({ title: 'Request changes', narrow: true, focus: true, body: '<label class="field"><span>What needs changing?</span><textarea id="rc-note" rows="4" data-rich></textarea><div class="ta-preview"></div></label>', foot: '<button class="btn primary" id="rc-go">Send</button>' });
        imageBox($('#rc-note', mm.root)).focus();
        $('#rc-go', mm.root).onclick = (e2) => busy(e2.currentTarget, async () => { const note = $('#rc-note', mm.root).value.trim(); if (!note) { toast('Say what needs changing.', 'warning'); return; } await db.rpc('task_set_status', { p_task: id, p_status: 'changes', p_note: note }); mm.close(); toast('Changes requested', 'success'); await reload(); });
      });
      const ed = $('#tk-edit', b); if (ed) ed.onclick = () => { editing = true; draw().catch(fail); };
      const cn = $('#tk-cancel', b); if (cn) cn.onclick = () => { editing = false; draw().catch(fail); };
      const ta = $('#tk-result', b); if (ta) { const box = imageBox(ta); $('#tk-img', b).onclick = box.pick; }
      on('#tk-save', async () => { await db.rpc('task_save_result', { p_task: id, p_result: $('#tk-result', b).value.trim() || null }); editing = false; toast('Saved', 'success'); await reload(); });
      on('#tk-comment', async () => { const c = $('#tk-cmt', b).value.trim(); if (!c) { toast('Write a comment first.', 'warning'); return; } await db.rpc('add_task_comment', { p_task: id, p_body: c }); await draw(); });
      on('#tk-notes-save', async () => { await db.update('tasks', { id }, { notes: $('#tk-notes', b).value.trim() || null }); toast('Saved', 'success'); await reload(); });
      on('#tk-del', async () => { if (!(await confirmBox('Delete this task?', 'It\'s removed with its comments.', 'Delete', true))) return; await db.remove('tasks', { id }); await loadWork(); m.close(); });
      const pj = $('#tk-proj', b); if (pj) pj.onclick = () => { m.root.remove(); S.modalOpen = false; openProject(p.id); };
      const whoSel = $('#tk-who', b); if (whoSel) whoSel.onchange = async () => { try { await db.update('tasks', { id }, { assignee: whoSel.value || null }); toast('Updated', 'success'); await reload(); } catch (e) { fail(e); } };
      const due = $('#tk-due', b); if (due) due.onchange = async () => { try { await db.update('tasks', { id }, { due_date: due.value || null }); toast('Saved', 'success'); await loadWork(); } catch (e) { fail(e); } };
    };
    draw().catch(fail);
  }

  // ------------------------------------------------------------------ scheduler (calendar)
  // Every finished video and Short is its own block, coloured by its type. Without a date it
  // waits in "To schedule"; drag it onto a day, or open it and pick one. The background job
  // marks blocks as live when it finds them on the channel's YouTube (matched by title and date).
  const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const dayOf = (iso) => new Date(String(iso).slice(0, 10) + 'T12:00:00');
  const addDays = (iso, n) => { const d = dayOf(iso); d.setDate(d.getDate() + n); return isoDay(d); };
  const weekStart = (iso) => { const d = dayOf(iso); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return isoDay(d); };
  const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const SCHED = { blocks: [], tray: [], all: [], entries: [] };

  async function viewSchedule(main) {
    const edit = can('schedule_edit') || can('projects_edit');
    if (!S.schedView) S.schedView = innerWidth < 700 ? 'list' : 'month';
    if (!S.schedDate) S.schedDate = today();
    const v = S.schedView, at = S.schedDate;
    main.innerHTML = topbar(viewTitle('schedule', 'Scheduler'), edit && !isCustom() ? `<button class="btn" id="s-add">${svg('plus')}<span>Other upload</span></button>` : '') + chanBar() + '<div id="sched"><div class="loading"><div class="spinner"></div></div></div>';
    bindChanBar(main);
    const addBtn = $('#s-add', main); if (addBtn) addBtn.onclick = () => editSchedule(null);
    const [all, entries] = await Promise.all([
      db.list('projects', { eq: { workspace_id: S.ws.id } }),
      db.list('schedule_entries', { eq: { workspace_id: S.ws.id } }),
    ]);
    const box = $('#sched', main); if (!box) return;
    const proj = all.filter((p) => !p.paused && inChannel(p));
    const blocks = proj.map((p) => {
      const cu = isCustom();
      const date = p.uploaded_on || p.scheduled_for || (cu ? null : (p.archived && p.main_upload_date)) || null;
      if (!date || !(cu || isDone(p.stage) || p.uploaded_on || p.archived)) return null;
      return { key: 'p:' + p.id, p, date: String(date).slice(0, 10), time: p.scheduled_time, type: p.format, code: p.code, title: p.title, chan: p.channel_id,
        live: cu ? isDone(p.stage) : (!!p.uploaded_on || p.stage === 'Completed' || (p.archived && !p.scheduled_for)), match: p.upload_match && p.upload_match.video_id ? p.upload_match : null,
        parent: p.parent_id ? all.find((x) => x.id === p.parent_id) : null };
    }).filter(Boolean).concat(entries.filter((e) => e.upload_date && (S.channel === 'all' || e.channel_id === S.channel) && !(e.project_id && all.some((p) => p.id === e.project_id && (p.scheduled_for || p.uploaded_on))))
      .map((e) => ({ key: 'e:' + e.id, e, date: String(e.upload_date).slice(0, 10), type: e.kind === 'Short' ? 'Short' : 'Long', title: e.label, chan: e.channel_id, live: e.upload_status === 'Uploaded' })));
    blocks.sort((a, b) => (a.time || '99').localeCompare(b.time || '99') || String(a.code || '').localeCompare(String(b.code || ''), undefined, { numeric: true }));
    const tray = proj.filter((p) => (isCustom() ? !isDone(p.stage) : isDone(p.stage)) && !p.scheduled_for && !p.uploaded_on && !p.archived)
      .sort((a, b) => String(a.date_completed || '').localeCompare(String(b.date_completed || '')) || a.code.localeCompare(b.code, undefined, { numeric: true }));
    Object.assign(SCHED, { blocks, tray, all, entries });
    const onDay = (d) => blocks.filter((b) => b.date === d);
    const blockHtml = (b, full) => `<div class="sblock ${b.live ? 'live' : ''} ${b.match ? 'match' : ''}" style="--tc:${esc(typeColor(b.type))}" data-blk="${esc(b.key)}" draggable="${edit && b.p && !b.live ? 'true' : 'false'}" title="${esc((b.code ? b.code + ' · ' : '') + b.title)}">
        <span class="sb-top">${S.channel === 'all' && b.chan ? `<i class="sb-ch" style="background:${esc(chan(b.chan).color)}"></i>` : ''}${b.live ? svg('check') : ''}${b.code ? `<b>${esc(b.code)}</b>` : ''}${b.p ? tasksOn(b.p.id).map((tk) => `<i class="sb-task ${tk.status === 'done' ? 'done' : ''}" style="--tc:${esc(taskType(tk.task_type_id).color)}" title="${esc(taskType(tk.task_type_id).name)}: ${esc(TASK_STATUS[tk.status])}"></i>`).join('') : ''}${b.time ? `<span>${esc(String(b.time).slice(0, 5))}</span>` : ''}${b.match ? '<span class="sb-q" title="Found on YouTube — check it">?</span>' : ''}</span>
        ${full ? `<span class="sb-t">${esc(b.title)}</span>` : `<span class="sb-t one">${esc(b.title)}</span>`}</div>`;
    const trayItem = (p) => `<div class="sblock tray" style="--tc:${esc(typeColor(p.format))}" data-tray="${esc(p.id)}" draggable="${edit ? 'true' : 'false'}">
        <span class="sb-top">${S.channel === 'all' ? `<i class="sb-ch" style="background:${esc(chan(p.channel_id).color)}"></i>` : ''}<b>${esc(p.code)}</b><span>${esc(p.format)}</span></span><span class="sb-t">${esc(p.title)}</span></div>`;

    // Heading and navigation
    let label = '', body = '';
    if (v === 'month') {
      const mo = at.slice(0, 7);
      label = monthName(mo);
      const first = weekStart(mo + '-01');
      const lastOfMonth = addDays(shiftMonth(mo, 1) + '-01', -1);
      const end = addDays(weekStart(lastOfMonth), 6);
      const days = []; for (let d = first; d <= end; d = addDays(d, 1)) days.push(d);
      body = `<div class="gcal month"><div class="cal-head">${WEEKDAYS.map((w) => `<div>${w}</div>`).join('')}</div><div class="cal-grid">${days.map((d) => { const list = onDay(d);
        return `<div class="cal-day ${d.slice(0, 7) !== mo ? 'out' : ''} ${d === today() ? 'today' : ''}" data-day="${d}"><div class="cal-n">${dayOf(d).getDate()}</div>${list.slice(0, 3).map((b) => blockHtml(b, false)).join('')}${list.length > 3 ? `<button class="cal-more" data-more="${d}">+${list.length - 3} more</button>` : ''}</div>`; }).join('')}</div></div>`;
    } else if (v === 'week') {
      const ws = weekStart(at); const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(ws, i));
      label = `${dayOf(days[0]).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} – ${dayOf(days[6]).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
      body = `<div class="gcal week">${days.map((d, i) => `<div class="cal-day ${d === today() ? 'today' : ''}" data-day="${d}"><div class="cal-wh"><span>${WEEKDAYS[i]}</span><b>${dayOf(d).getDate()}</b></div>${onDay(d).map((b) => blockHtml(b, true)).join('') || '<div class="faint small cal-empty">—</div>'}</div>`).join('')}</div>`;
    } else {
      label = 'Upcoming';
      const from = addDays(today(), -14);
      const list = blocks.filter((b) => b.date >= from).sort((a, b) => a.date.localeCompare(b.date) || (a.time || '99').localeCompare(b.time || '99'));
      const dates = Array.from(new Set(list.map((b) => b.date)));
      body = `<div class="gcal list">${dates.map((d) => `<div class="cal-lday ${d === today() ? 'today' : ''} ${d < today() ? 'past' : ''}" data-day="${d}"><div class="cal-ld">${d === today() ? 'Today' : esc(dayOf(d).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))}</div>${list.filter((b) => b.date === d).map((b) => blockHtml(b, true)).join('')}</div>`).join('') || '<div class="empty">Nothing scheduled from the last two weeks on. Pick a date for something in "To schedule".</div>'}</div>`;
    }
    box.innerHTML = `<div class="toolbar sched-bar">
        ${v !== 'list' ? `<button class="btn icon" id="cal-prev" aria-label="Previous">${svg('left')}</button><div class="fin-month">${esc(label)}</div><button class="btn icon" id="cal-next" aria-label="Next">${svg('right')}</button><button class="btn small ghost" id="cal-today">Today</button>` : `<div class="fin-month" style="text-align:left;min-width:0">${esc(label)}</div>`}
        <span class="grow"></span>
        <div class="seg">${[['month', 'Month'], ['week', 'Week'], ['list', 'List']].map(([k, l]) => `<button class="${v === k ? 'active' : ''}" data-sv="${k}">${l}</button>`).join('')}</div></div>
      <div class="sched-wrap"><div class="sched-main">${body}
        <div class="sched-legend">${Object.keys(Object.assign({}, DEFAULT_TYPE_COLORS, wsSet().type_colors || {})).map((t) => `<span><i style="background:${esc(typeColor(t))}"></i>${esc(t)}</span>`).join('')}<span>${svg('check')} ${isCustom() ? 'Finished' : 'Live'}</span>${isCustom() ? '' : '<span><b class="sb-q">?</b> Found on YouTube, needs a check</span>'}</div></div>
        <aside class="sched-tray"><div class="tray-h"><b>To schedule</b><span class="n">${tray.length}</span></div>
          ${tray.map(trayItem).join('') || `<div class="faint small" style="padding:4px 2px">${isCustom() ? 'Open items without a date show up here.' : 'Finished videos and Shorts show up here.'}</div>`}
          ${edit && tray.length ? '<div class="faint small" style="margin-top:8px">Drag one onto a day, or tap it to pick a date.</div>' : ''}</aside></div>`;

    const go = (fn) => { fn(); render(); };
    const on = (id, fn) => { const el = $(id, box); if (el) el.onclick = fn; };
    on('#cal-prev', () => go(() => { S.schedDate = v === 'month' ? shiftMonth(at.slice(0, 7), -1) + '-01' : addDays(at, -7); }));
    on('#cal-next', () => go(() => { S.schedDate = v === 'month' ? shiftMonth(at.slice(0, 7), 1) + '-01' : addDays(at, 7); }));
    on('#cal-today', () => go(() => { S.schedDate = today(); }));
    $$('[data-sv]', box).forEach((b) => { b.onclick = () => go(() => { S.schedView = b.dataset.sv; }); });
    $$('[data-blk]', box).forEach((el) => {
      el.onclick = (e) => { e.stopPropagation(); openBlock(SCHED.blocks.find((b) => b.key === el.dataset.blk)); };
      el.ondragstart = (e) => { e.dataTransfer.setData('text/plain', el.dataset.blk.slice(2)); };
    });
    $$('[data-tray]', box).forEach((el) => {
      el.onclick = () => openBlock({ p: all.find((p) => p.id === el.dataset.tray), type: '' });
      el.ondragstart = (e) => { e.dataTransfer.setData('text/plain', el.dataset.tray); };
    });
    $$('[data-more]', box).forEach((b) => { b.onclick = (e) => { e.stopPropagation(); openDay(b.dataset.more); }; });
    $$('[data-day]', box).forEach((cell) => {
      if (v === 'month') cell.onclick = () => openDay(cell.dataset.day);
      if (!edit) return;
      cell.ondragover = (e) => { e.preventDefault(); cell.classList.add('drop'); };
      cell.ondragleave = () => cell.classList.remove('drop');
      cell.ondrop = async (e) => {
        e.preventDefault(); cell.classList.remove('drop');
        const id = e.dataTransfer.getData('text/plain');
        const p = all.find((x) => x.id === id); if (!p) return;
        try { await db.rpc('schedule_project', { p_project: id, p_date: cell.dataset.day, p_time: p.scheduled_time || null }); toast(`${p.code} scheduled for ${fmtDate(cell.dataset.day)}`, 'success'); await loadWork(); render(); }
        catch (er) { fail(er); }
      };
    });
  }

  // A day: what's on it, and (for editors of the schedule) put something from "To schedule" on it.
  function openDay(d) {
    const edit = can('schedule_edit') || can('projects_edit');
    const list = SCHED.blocks.filter((b) => b.date === d);
    const m = modal({ title: dayOf(d).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), narrow: true,
      body: `<div class="day-list">${list.map((b) => `<button class="sblock wide ${b.live ? 'live' : ''}" style="--tc:${esc(typeColor(b.type))}" data-dblk="${esc(b.key)}"><span class="sb-top">${b.live ? svg('check') : ''}${b.code ? `<b>${esc(b.code)}</b>` : ''}<span>${esc(b.type)}</span>${b.time ? `<span>${esc(String(b.time).slice(0, 5))}</span>` : ''}</span><span class="sb-t">${esc(b.title)}</span></button>`).join('') || '<div class="faint small">Nothing on this day.</div>'}</div>
        ${edit && SCHED.tray.length ? `<label class="field" style="margin-top:14px"><span>Schedule something for this day</span><select id="day-add">${sel([['', 'Pick from To schedule…']].concat(SCHED.tray.map((p) => [p.id, `${p.code} · ${p.format} · ${p.title}`])), '')}</select></label>` : ''}` });
    $$('[data-dblk]', m.root).forEach((b) => { b.onclick = () => { m.root.remove(); S.modalOpen = false; openBlock(SCHED.blocks.find((x) => x.key === b.dataset.dblk)); }; });
    const add = $('#day-add', m.root); if (add) add.onchange = async () => {
      if (!add.value) return;
      try { await db.rpc('schedule_project', { p_project: add.value, p_date: d, p_time: null }); toast('Scheduled', 'success'); m.close(); await loadWork(); }
      catch (e) { fail(e); }
    };
  }

  // One block: date and time, live status, a YouTube upload the job found, open the project.
  function openBlock(b) {
    if (!b) return;
    if (b.e) { editSchedule(b.e); return; }
    const p0 = b.p; if (!p0) return;
    const d10 = (v) => (v ? String(v).slice(0, 10) : null);
    const p = Object.assign({}, p0, { scheduled_for: d10(p0.scheduled_for), uploaded_on: d10(p0.uploaded_on) });
    const edit = can('schedule_edit') || can('projects_edit');
    const cu = isCustom();
    const live = !cu && (!!p.uploaded_on || p.stage === 'Completed');
    const match = p.upload_match && p.upload_match.video_id ? p.upload_match : null;
    const parent = p.parent_id ? SCHED.all.find((x) => x.id === p.parent_id) : null;
    const m = modal({ title: p.code + ' · ' + p.title, narrow: true,
      body: `<div class="chips" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px">${typeChip(p.format)}${chanChip(p.channel_id)}${stageChip(stLabel(p.stage))}${parent ? `<span class="muted small" style="align-self:center">Short from ${esc(parent.code)}</span>` : ''}</div>
        ${match ? `<div class="handover" style="border-color:var(--attention-border)"><div><b>Found on YouTube</b><div class="small">"${esc(match.title)}" went live ${esc(fmtDate(match.published))}${match.reason ? ` <span class="faint">· ${esc(match.reason)}</span>` : ''}</div><a class="small" href="${esc(match.url)}" target="_blank" rel="noopener">▶ Open it</a></div>${edit ? '<button class="btn primary" id="b-yes">Yes, that\'s it</button><button class="btn" id="b-no">Not this one</button>' : ''}</div>` : ''}
        ${tasksOn(p.id).length ? `<div class="list" style="margin-bottom:12px">${tasksOn(p.id).map((tk) => `<button class="item" data-btask="${esc(tk.id)}" style="text-align:left;color:inherit;font:inherit"><div class="main"><div class="title">${ttChip(tk)} ${tk.assignee ? esc(name(tk.assignee)) : 'No one yet'}</div></div>${tStatusChip(tk.status)}</button>`).join('')}</div>` : ''}
        ${live ? `<div class="notice" style="border-color:#2f6b4d">${svg('check')} Live${p.uploaded_on ? ' since ' + esc(fmtDate(p.uploaded_on)) : ''}${p.youtube_url ? ` · <a href="${esc(p.youtube_url)}" target="_blank" rel="noopener">Watch on YouTube</a>` : ''}</div>` : ''}
        ${cu && isDone(p.stage) ? `<div class="notice" style="border-color:#2f6b4d">${svg('check')} Finished${p.date_completed ? ' ' + esc(fmtDate(p.date_completed)) : ''}</div>` : ''}
        ${edit && !live ? `<div class="row2"><label class="field"><span>${cu ? 'Date' : 'Goes live on'}</span><input type="date" id="b-date" value="${esc(p.scheduled_for || '')}"></label><label class="field"><span>Time (optional)</span><input type="time" id="b-time" value="${esc(p.scheduled_time ? String(p.scheduled_time).slice(0, 5) : '')}"></label></div>`
          : !live ? `<p class="muted">${p.scheduled_for ? 'Scheduled for ' + esc(fmtDate(p.scheduled_for)) : 'Not scheduled yet.'}</p>` : ''}
        ${edit && !live && !cu ? `<details class="mark-live"><summary>Already live? Mark it uploaded</summary><div class="row2" style="margin-top:10px"><label class="field"><span>Went live on</span><input type="date" id="b-live" value="${esc(p.scheduled_for && p.scheduled_for <= today() ? p.scheduled_for : today())}"></label><label class="field"><span>YouTube link (optional)</span><input type="text" id="b-url" value="${esc(p.youtube_url || '')}"></label></div><button class="btn primary" id="b-mark">${svg('check')} Mark uploaded</button></details>` : ''}`,
      foot: `<button class="btn" id="b-open">Open ${esc(itemWord().toLowerCase())}</button><span class="grow"></span>${edit && live && !cu ? '<button class="btn" id="b-unlive">Mark not uploaded</button>' : ''}${edit && !live && p.scheduled_for ? '<button class="btn" id="b-unsched">Unschedule</button>' : ''}${edit && !live ? '<button class="btn primary" id="b-save">Save date</button>' : ''}` });
    const on = (id, fn) => { const el = $(id, m.root); if (el) el.onclick = (e) => busy(e.currentTarget, async () => { await fn(); await loadWork(); }); };
    $('#b-open', m.root).onclick = () => { m.root.remove(); S.modalOpen = false; openProject(p.id); };
    $$('[data-btask]', m.root).forEach((x) => { x.onclick = () => { m.root.remove(); S.modalOpen = false; openTask(x.dataset.btask); }; });
    on('#b-save', async () => { const d = $('#b-date', m.root).value; if (!d) { toast('Pick a date first.', 'warning'); return; } await db.rpc('schedule_project', { p_project: p.id, p_date: d, p_time: $('#b-time', m.root).value || null }); toast('Scheduled for ' + fmtDate(d), 'success'); m.close(); });
    on('#b-unsched', async () => { await db.rpc('schedule_project', { p_project: p.id, p_date: null, p_time: null }); toast('Moved back to To schedule', 'success'); m.close(); });
    on('#b-mark', async () => { await db.rpc('mark_uploaded', { p_project: p.id, p_live: $('#b-live', m.root).value || today(), p_url: $('#b-url', m.root).value.trim() || null }); toast('Marked as live', 'success'); m.close(); });
    on('#b-unlive', async () => { await db.rpc('mark_uploaded', { p_project: p.id, p_live: null, p_url: null }); toast('Marked as not uploaded', 'success'); m.close(); });
    on('#b-yes', async () => { await db.rpc('mark_uploaded', { p_project: p.id, p_live: String(match.published).slice(0, 10), p_url: match.url }); toast('Marked as live', 'success'); m.close(); });
    on('#b-no', async () => { await db.rpc('dismiss_upload_match', { p_project: p.id }); toast('Got it. That upload won\'t be suggested again.', 'success'); m.close(); });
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
  // Videos are paid by the month their edit was approved (or they were moved to Completed).
  // Finalising a month records the payment, links its videos, and makes a PDF that's kept
  // with the payment (and copied to the payment PDFs Drive folder by the background job).
  async function viewPayments(main) {
    const paidTypes = (S.taskTypes || []).filter((t) => Number(t.pay_rate) > 0 || Number(t.pay_rate_short) > 0);
    if (S.payView !== 'editing' && !paidTypes.some((t) => t.id === S.payView)) S.payView = 'editing';
    if (isCustom() && S.payView === 'editing' && paidTypes.length) S.payView = paidTypes[0].id;
    const paySeg = paidTypes.length ? `<div class="seg" style="margin-bottom:14px">${(isCustom() ? [] : [['editing', 'Editing']]).concat(paidTypes.map((t) => [t.id, t.name])).map(([k, l]) => `<button class="${S.payView === k ? 'active' : ''}" data-pv="${k}">${esc(l)}</button>`).join('')}</div>` : '';
    const bindSeg = () => $$('[data-pv]', main).forEach((b) => { b.onclick = () => { S.payView = b.dataset.pv; render(); }; });
    if (S.payView !== 'editing') return viewTaskPayments(main, taskType(S.payView), paySeg, bindSeg);
    const edit = can('payments_edit');
    main.innerHTML = topbar(viewTitle('payments', 'Payments'), edit ? `<button class="btn" id="pay-set">${svg('settings')}<span>Rates and PDFs</span></button><button class="btn" id="pay-add">${svg('plus')}<span>Add old payment</span></button>` : '')
      + paySeg + '<div id="pay"><div class="loading"><div class="spinner"></div></div></div>';
    bindSeg();
    const add = $('#pay-add', main); if (add) add.onclick = () => editPayment(null);
    const ps = $('#pay-set', main); if (ps) ps.onclick = paymentSettings;
    const [rows, projs] = await Promise.all([
      db.list('payments', { eq: { workspace_id: S.ws.id }, order: [['sort', false]] }).then((r) => r.filter((x) => !x.task_type_id)),
      db.list('projects', { eq: { workspace_id: S.ws.id } }),
    ]);
    const box = $('#pay', main); if (!box) return;
    const R = payRates();
    const kids = (id) => projs.filter((x) => x.parent_id === id).length;
    const calc = (p) => p.format === 'Short' ? R.short_only : R.video_plus_short + Math.max(0, kids(p.id) - 1) * R.extra_short;
    const due = (p) => p.amount_due != null ? Number(p.amount_due) : calc(p);
    // A video with Shorts is paid in the month the whole package completed, unless moved to another month.
    const unpaid = projs.filter((p) => !p.parent_id && !p.payment_id && !p.payment_month && (p.date_completed || p.pay_month));
    const payM = (p) => p.pay_month || p.date_completed.slice(0, 7);
    const waiting = projs.filter((p) => !p.parent_id && !p.payment_id && !p.payment_month && !p.pay_month && p.stage === 'Awaiting Shorts');
    const cur = today().slice(0, 7);
    const months = Array.from(new Set(unpaid.map(payM).concat([cur]))).sort().reverse();
    const total = rows.reduce((t, r) => t + Number(r.gbp_amount || 0), 0);
    const year = new Date().getFullYear();
    const thisYear = rows.filter((r) => r.paid_on && r.paid_on.startsWith(String(year))).reduce((t, r) => t + Number(r.gbp_amount || 0), 0);
    const owed = unpaid.reduce((t, p) => t + due(p), 0);
    const section = (m) => {
      const list = unpaid.filter((p) => payM(p) === m).sort((a, b) => String(a.date_completed || '9').localeCompare(String(b.date_completed || '9')) || a.code.localeCompare(b.code, undefined, { numeric: true }));
      const sum = list.reduce((t, p) => t + due(p), 0);
      const ready = list.filter((p) => p.ready_in_acc).length;
      const older = m < cur;
      return `<div class="panel paymonth ${older ? 'older' : ''}">
        <div class="pm-head"><div class="grow"><div class="pm-k">${older ? 'Waiting to be finalised' : 'This month'}</div><h3>${esc(monthName(m))}</h3></div>
          <div class="pm-sum"><div class="pm-k">${list.length} video${list.length === 1 ? '' : 's'}${list.length ? ` · ${ready} ready` : ''}</div><b>${money(sum)}</b></div>
          ${edit && list.length ? `<button class="btn ${older ? 'attention' : 'primary'}" data-final="${m}">${svg('check')}<span>Finalise payment</span></button>` : ''}</div>
        ${list.length ? `<div class="scroll-x"><table class="table"><thead><tr><th>Video</th><th class="num">Shorts</th><th class="num">Extra Shorts</th><th class="num">Content</th><th class="num">Due</th><th>Progress</th><th style="text-align:center">Ready in acc</th></tr></thead><tbody>
          ${list.map((p) => `<tr><td><span class="pid">${esc(p.code)}</span> ${esc(p.title)}<div class="faint small">${p.date_completed ? 'Completed ' + esc(fmtDate(p.date_completed)) : esc(stLabel(p.stage)) + ' · moved here'}${edit ? ` · <select class="mini" data-pm="${p.id}" aria-label="Pay in month">${sel(payMonthOptions(p), p.pay_month || '')}</select>` : (p.pay_month ? ' · moved here' : '')}</div></td>
            <td class="num">${p.format === 'Short' ? '—' : kids(p.id)}</td><td class="num">${p.format === 'Short' ? 0 : Math.max(0, kids(p.id) - 1)}</td><td class="num">${p.format === 'Short' ? 1 : 1 + kids(p.id)}</td>
            <td class="num">${edit ? `<input type="number" step="0.01" min="0" class="due-in" data-due="${p.id}" value="${p.amount_due != null ? esc(p.amount_due) : ''}" placeholder="${calc(p).toFixed(2)}" aria-label="Amount due">` : money(due(p))}</td>
            <td><span class="chip stage-chip">${esc(stLabel(p.stage))}</span>${p.archived ? ' <span class="faint small">archived</span>' : ''}</td>
            <td style="text-align:center"><input type="checkbox" class="tick" data-ready="${p.id}" ${p.ready_in_acc ? 'checked' : ''} ${edit ? '' : 'disabled'} aria-label="Money set aside"></td></tr>`).join('')}
          </tbody></table></div>` : `<div class="faint small" style="padding:4px 2px">No completed videos for ${esc(monthName(m))} yet. They appear here when an edit is approved in QC.</div>`}
      </div>`;
    };
    box.innerHTML = `<div class="stats"><div class="stat"><div class="k">To pay</div><div class="v">${money(owed)}</div></div><div class="stat"><div class="k">Paid in ${year}</div><div class="v">${money(thisYear)}</div></div><div class="stat"><div class="k">Paid in total</div><div class="v">${money(total)}</div></div><div class="stat"><div class="k">Payments</div><div class="v">${rows.length}</div></div></div>
      ${months.map(section).join('')}
      ${waiting.length ? `<div class="panel"><h3>Waiting for Shorts · ${waiting.length}</h3><div class="faint small" style="margin:-6px 0 10px">Approved videos whose Shorts aren't all done yet. They're paid in the month the whole package completes, or pick a month to pay them now.</div>
        <div class="list">${waiting.map((p) => `<div class="item" style="cursor:default"><div class="main"><div class="title"><span class="pid">${esc(p.code)}</span> ${esc(p.title)}</div><div class="sub">${kids(p.id) ? projs.filter((k) => k.parent_id === p.id && isDone(k.stage)).length + ' of ' + kids(p.id) + ' Shorts done' : ''} · ${money(due(p))}</div></div>${edit ? `<select class="mini" data-pm="${p.id}" aria-label="Pay in month" style="width:auto">${sel(payMonthOptions(p), '')}</select>` : ''}</div>`).join('')}</div></div>` : ''}
      <div class="section-label">Payment history</div>
      <div class="panel scroll-x" style="padding:0"><table class="table"><thead><tr><th>Period</th><th class="num">Videos</th><th class="num">Amount</th><th>Status</th><th>Paid on</th><th>Reference</th><th>PDF</th><th>Notes</th></tr></thead><tbody>
      ${rows.map((r) => `<tr data-pay="${r.id}" style="${edit ? 'cursor:pointer' : ''}"><td><b>${esc(r.period)}</b></td><td class="num">${esc(r.project_count ?? '')}</td>
        <td class="num">${r.gbp_amount != null ? money(r.gbp_amount) : r.invoice_total != null ? esc((r.invoice_currency === 'USD' ? '$' : '£') + Number(r.invoice_total).toFixed(2)) : ''}</td>
        <td>${esc(r.status)}</td><td>${esc(fmtDate(r.paid_on))}</td><td class="small">${esc(r.reference || '')}</td>
        <td>${r.pdf_path || r.details ? `<button class="btn small" data-pdf="${r.id}">${svg('pdf')}<span>PDF</span></button>` : ''}${r.drive_url ? ` <a class="small" href="${esc(r.drive_url)}" target="_blank" rel="noopener" data-stop>Drive</a>` : ''}</td>
        <td class="small muted">${esc(r.notes || '')}</td></tr>`).join('') || '<tr><td colspan="8" class="faint">No payments yet.</td></tr>'}</tbody></table></div>`;
    if (edit) $$('[data-pay]', box).forEach((tr) => { tr.onclick = (e) => { if (e.target.closest('[data-pdf],[data-stop]')) return; editPayment(rows.find((r) => r.id === tr.dataset.pay)); }; });
    $$('[data-pdf]', box).forEach((b) => { b.onclick = (e) => { e.stopPropagation(); return busy(e.currentTarget, () => openPaymentPdf(rows.find((r) => r.id === b.dataset.pdf))); }; });
    $$('[data-ready]', box).forEach((c) => { c.onchange = async () => { try { await db.update('projects', { id: c.dataset.ready }, { ready_in_acc: c.checked }); render(); } catch (e) { fail(e); c.checked = !c.checked; } }; });
    $$('[data-due]', box).forEach((inp) => { inp.onchange = async () => { try { await db.update('projects', { id: inp.dataset.due }, { amount_due: inp.value === '' ? null : Number(inp.value) }); toast('Amount saved', 'success'); render(); } catch (e) { fail(e); } }; });
    $$('[data-final]', box).forEach((b) => { b.onclick = () => finalisePayment(b.dataset.final, unpaid.filter((p) => payM(p) === b.dataset.final), due); });
    $$('[data-pm]', box).forEach((sl) => { sl.onchange = async () => { try { await db.update('projects', { id: sl.dataset.pm }, { pay_month: sl.value || null }); toast(sl.value ? 'Moved to ' + monthName(sl.value) : 'Back to the month it completes', 'success'); render(); } catch (e) { fail(e); } }; });
  }

  // Payments for a paid task type (e.g. thumbnails): by month, then by person.
  async function viewTaskPayments(main, tt, paySeg, bindSeg) {
    const edit = can('payments_edit');
    main.innerHTML = topbar(viewTitle('payments', 'Payments')) + paySeg + '<div id="pay"><div class="loading"><div class="spinner"></div></div></div>';
    bindSeg();
    const [rows, tasks, projs] = await Promise.all([
      db.list('payments', { eq: { workspace_id: S.ws.id, task_type_id: tt.id }, order: [['sort', false]] }),
      db.list('tasks', { eq: { workspace_id: S.ws.id, task_type_id: tt.id } }),
      db.list('projects', { eq: { workspace_id: S.ws.id } }),
    ]);
    const box = $('#pay', main); if (!box) return;
    const pj = (t) => projs.find((p) => p.id === t.project_id) || null;
    const rate = (t) => { const p = pj(t); return Number(p && p.format === 'Short' && tt.pay_rate_short != null ? tt.pay_rate_short : tt.pay_rate) || 0; };
    const due = (t) => t.amount != null ? Number(t.amount) : rate(t);
    const unpaid = tasks.filter((t) => t.status === 'done' && !t.payment_id && (t.date_completed || t.pay_month));
    const payM = (t) => t.pay_month || String(t.date_completed).slice(0, 7);
    const cur = today().slice(0, 7);
    const months = Array.from(new Set(unpaid.map(payM).concat([cur]))).sort().reverse();
    const open = tasks.filter((t) => t.status !== 'done').length;
    const monthOpts = (t) => { const base = String(t.date_completed || today()).slice(0, 7); return [['', 'Month it was done (' + monthName(base) + ')']].concat([-2, -1, 0, 1, 2].map((i) => shiftMonth(base, i)).map((mo) => [mo, monthName(mo)])); };
    const section = (m) => {
      const list = unpaid.filter((t) => payM(t) === m);
      const people = Array.from(new Set(list.map((t) => t.assignee || '')));
      return `<div class="panel paymonth ${m < cur && list.length ? 'older' : ''}"><div class="pm-head"><div class="grow"><div class="pm-k">${m < cur ? 'Waiting to be finalised' : 'This month'}</div><h3>${esc(monthName(m))}</h3></div><div class="pm-sum"><div class="pm-k">${list.length} ${esc(tt.name.toLowerCase())}${list.length === 1 ? '' : 's'}</div><b>${money(list.reduce((a, t) => a + due(t), 0))}</b></div></div>
        ${people.map((u) => { const mine = list.filter((t) => (t.assignee || '') === u); return `<div class="pm-person"><div class="pm-ph">${u ? who(u) : '<span class="faint">No one assigned</span>'}<span class="grow"></span><b>${money(mine.reduce((a, t) => a + due(t), 0))}</b>${edit && u ? `<button class="btn small primary" data-tfin="${m}|${u}">${svg('check')}<span>Finalise</span></button>` : ''}</div>
          <div class="scroll-x"><table class="table"><thead><tr><th>Video</th><th>Done</th><th class="num">Due</th></tr></thead><tbody>${mine.map((t) => { const p = pj(t); return `<tr><td>${p ? `<span class="pid">${esc(p.code)}</span> ${esc(p.title)}` : esc(t.title)}${edit ? `<div class="faint small"><select class="mini" data-tpm="${t.id}" aria-label="Pay in month">${sel(monthOpts(t), t.pay_month || '')}</select></div>` : ''}</td><td>${esc(fmtDate(t.date_completed))}</td>
            <td class="num">${edit ? `<input type="number" step="0.01" min="0" class="due-in" data-tdue="${t.id}" value="${t.amount != null ? esc(t.amount) : ''}" placeholder="${rate(t).toFixed(2)}" aria-label="Amount">` : money(due(t))}</td></tr>`; }).join('')}</tbody></table></div></div>`; }).join('') || `<div class="faint small" style="padding:14px 16px">Nothing done in ${esc(monthName(m))} yet.</div>`}</div>`;
    };
    box.innerHTML = `<div class="stats"><div class="stat"><div class="k">To pay</div><div class="v">${money(unpaid.reduce((a, t) => a + due(t), 0))}</div></div><div class="stat"><div class="k">Paid in total</div><div class="v">${money(rows.reduce((a, r) => a + Number(r.gbp_amount || 0), 0))}</div></div><div class="stat"><div class="k">Open ${esc(tt.name.toLowerCase())} tasks</div><div class="v">${open}</div></div><div class="stat"><div class="k">Rate</div><div class="v" style="font-size:18px">${money(tt.pay_rate)}${tt.pay_rate_short != null ? ` <span class="faint small">/ ${money(tt.pay_rate_short)} Short</span>` : ''}</div></div></div>
      ${months.map(section).join('')}
      <div class="section-label">${esc(tt.name)} payment history</div>
      <div class="panel scroll-x" style="padding:0"><table class="table"><thead><tr><th>Period</th><th>Paid to</th><th class="num">Tasks</th><th class="num">Amount</th><th>Paid on</th><th>Reference</th><th>PDF</th></tr></thead><tbody>
      ${rows.map((r) => `<tr data-pay="${r.id}" style="${edit ? 'cursor:pointer' : ''}"><td><b>${esc(r.period)}</b></td><td>${r.payee ? esc(name(r.payee)) : '—'}</td><td class="num">${esc(r.project_count ?? '')}</td><td class="num">${money(r.gbp_amount)}</td><td>${esc(fmtDate(r.paid_on))}</td><td class="small">${esc(r.reference || '')}</td>
        <td>${r.pdf_path || r.details ? `<button class="btn small" data-pdf="${r.id}">${svg('pdf')}<span>PDF</span></button>` : ''}${r.drive_url ? ` <a class="small" href="${esc(r.drive_url)}" target="_blank" rel="noopener" data-stop>Drive</a>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="faint">No payments yet.</td></tr>'}</tbody></table></div>`;
    if (edit) $$('[data-pay]', box).forEach((tr) => { tr.onclick = (e) => { if (e.target.closest('[data-pdf],[data-stop]')) return; editPayment(rows.find((r) => r.id === tr.dataset.pay)); }; });
    $$('[data-pdf]', box).forEach((b) => { b.onclick = (e) => { e.stopPropagation(); return busy(e.currentTarget, () => openPaymentPdf(Object.assign({ task_type: tt.name }, rows.find((r) => r.id === b.dataset.pdf)))); }; });
    $$('[data-tdue]', box).forEach((inp) => { inp.onchange = async () => { try { await db.update('tasks', { id: inp.dataset.tdue }, { amount: inp.value === '' ? null : Number(inp.value) }); toast('Amount saved', 'success'); render(); } catch (e) { fail(e); } }; });
    $$('[data-tpm]', box).forEach((sl) => { sl.onchange = async () => { try { await db.update('tasks', { id: sl.dataset.tpm }, { pay_month: sl.value || null }); toast('Moved', 'success'); render(); } catch (e) { fail(e); } }; });
    $$('[data-tfin]', box).forEach((b) => { b.onclick = () => {
      const [m, u] = b.dataset.tfin.split('|');
      const list = unpaid.filter((t) => payM(t) === m && t.assignee === u);
      const sum = list.reduce((a, t) => a + due(t), 0);
      const mm = modal({ title: `Pay ${name(u)} · ${monthName(m)}`, narrow: true, focus: true,
        body: `<div class="pm-confirm"><div><span class="muted">${esc(tt.name)}s</span><b>${list.length}</b></div><div><span class="muted">Total</span><b>${money(sum)}</b></div></div>
          <label class="field"><span>Payment reference *</span><input type="text" id="tf-ref"></label><label class="field"><span>Notes</span><textarea id="tf-notes" rows="2"></textarea></label>`,
        foot: '<button class="btn" data-c>Cancel</button><button class="btn primary" id="tf-go">Finalise and save PDF</button>' });
      $('[data-c]', mm.root).onclick = mm.close;
      $('#tf-go', mm.root).onclick = (e) => busy(e.currentTarget, async () => {
        const ref = $('#tf-ref', mm.root).value.trim(); if (!ref) { toast('Add the payment reference.', 'warning'); return; }
        const pay = await db.rpc('finalise_task_payment', { p_ws: S.ws.id, p_type: tt.id, p_month: m, p_payee: u, p_reference: ref, p_notes: $('#tf-notes', mm.root).value.trim() || null });
        try {
          const blob = await paymentPdf(pay); downloadBlob(blob, pdfName(pay));
          const path = await uploadFile(blob, 'payments', pay.id + '.pdf'); await db.update('payments', { id: pay.id }, { pdf_path: path });
        } catch (er) { console.warn(er); toast('Payment saved, but the PDF couldn\'t be stored: ' + friendly(er), 'error'); }
        mm.close(); toast(`${name(u)} paid ${money(pay.gbp_amount)} for ${monthName(m)}`, 'success');
      });
    }; });
  }

  function finalisePayment(month, list, due) {
    const sum = list.reduce((t, p) => t + due(p), 0);
    const notReady = list.filter((p) => !p.ready_in_acc).length;
    const m = modal({ title: 'Finalise ' + monthName(month), narrow: true, focus: true,
      body: `<div class="pm-confirm"><div><span class="muted">Videos</span><b>${list.length}</b></div><div><span class="muted">Total</span><b>${money(sum)}</b></div></div>
        ${notReady ? `<div class="notice" style="border-color:var(--attention-border)">${notReady} video${notReady === 1 ? ' isn\'t' : 's aren\'t'} ticked as ready in the account. You can still finalise if that's intended.</div>` : ''}
        <label class="field"><span>Payment reference *</span><input type="text" id="fp-ref" placeholder="Bank or payment reference"></label>
        <label class="field"><span>Notes</span><textarea id="fp-notes" rows="2" placeholder="Optional"></textarea></label>
        <div class="faint small">This records the payment, saves a PDF with it and downloads a copy for you.${(payRates().pdf_folder_id ? ' A copy also goes to your payment PDFs folder in Drive.' : '')}</div>`,
      foot: '<button class="btn" data-c>Cancel</button><button class="btn primary" id="fp-go">Finalise and save PDF</button>' });
    $('[data-c]', m.root).onclick = m.close;
    $('#fp-go', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const ref = $('#fp-ref', m.root).value.trim();
      if (!ref) { toast('Add the payment reference.', 'warning'); return; }
      const pay = await db.rpc('finalise_payment', { p_ws: S.ws.id, p_month: month, p_reference: ref, p_notes: $('#fp-notes', m.root).value.trim() || null });
      let saved = false;
      try {
        const blob = await paymentPdf(pay);
        downloadBlob(blob, pdfName(pay));
        try {
          const path = await uploadFile(blob, 'payments', pay.id + '.pdf');
          await db.update('payments', { id: pay.id }, { pdf_path: path });
          saved = true;
        } catch (er) { console.warn(er); toast('Payment saved and the PDF downloaded, but it couldn\'t be stored online: ' + friendly(er), 'error'); }
      } catch (er) { console.error(er); toast('Payment saved, but the PDF couldn\'t be made: ' + friendly(er), 'error'); }
      m.close();
      if (saved) toast(`${pay.period} finalised · ${money(pay.gbp_amount)}`, 'success');
    });
  }
  const pdfName = (pay) => `GlitchGrid_${pay.task_type_id ? String(pay.task_type || taskType(pay.task_type_id).name).replace(/[^A-Za-z0-9]+/g, '_') + '_' : ''}${pay.period}_Payment_${String(pay.paid_on || today()).slice(0, 10)}.pdf`;
  function downloadBlob(blob, filename) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }
  async function openPaymentPdf(r) {
    if (r.pdf_path) {
      const url = await fileLink(r.pdf_path, pdfName(r));
      const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.download = pdfName(r);
      document.body.appendChild(a); a.click(); a.remove();
      return;
    }
    downloadBlob(await paymentPdf(r), pdfName(r));   // older payment without a stored PDF: make one from its details
  }
  const scripts = {};
  const loadScript = (src) => scripts[src] || (scripts[src] = new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => { delete scripts[src]; rej(new Error('Couldn\'t load the PDF maker. Check your connection.')); }; document.head.appendChild(s); }));
  const MAIN_WS = 'a0000000-0000-4000-8000-000000000001';   // GlitchGrid Studios: its PDFs carry the logo
  const imgCache = {};
  async function imageData(src) {
    if (imgCache[src]) return imgCache[src];
    try {
      const blob = await (await fetch(src)).blob();
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
      const dim = await new Promise((res) => { const im = new Image(); im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = () => res({ w: 900, h: 147 }); im.src = data; });
      imgCache[src] = { data, w: dim.w, h: dim.h };
      return imgCache[src];
    } catch (e) { console.warn('image', e); return null; }
  }
  async function paymentPdf(pay) {
    await loadScript('vendor/jspdf.umd.min.js');
    await loadScript('vendor/jspdf.plugin.autotable.min.js');
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const clean = (t) => String(t == null ? '' : t).replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '').replace(/\s+$/, '');
    const W = doc.internal.pageSize.getWidth();
    const gbp = (n) => '£' + Number(n || 0).toFixed(2);
    const dmy = (d) => d ? new Date(String(d).slice(0, 10) + 'T12:00:00').toLocaleDateString('en-GB') : '';
    // Header: the GlitchGrid logo (main workspace) or the workspace name, then what it is and the total.
    const kind = pay.task_type_id ? (pay.task_type || taskType(pay.task_type_id).name) + ' payment' : 'Editor payment';
    const logo = S.ws.id === MAIN_WS ? await imageData('icons/brand-black.png') : null;
    if (logo) doc.addImage(logo.data, 'PNG', 36, 30, 168, 168 * logo.h / logo.w);
    else { doc.setTextColor(17, 17, 17); doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.text(clean(S.ws.name || 'GlitchGrid Studios'), 36, 52); }
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); doc.setTextColor(90, 90, 100);
    doc.text(`${clean(kind)}${pay.payee ? ' · ' + clean(name(pay.payee)) : ''} · ${clean(pay.period)}${pay.month ? ' (' + monthName(pay.month) + ')' : ''}`, 36, 78);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(22); doc.setTextColor(17, 17, 17);
    doc.text(gbp(pay.gbp_amount != null ? pay.gbp_amount : pay.invoice_total), W - 36, 52, { align: 'right' });
    doc.setFontSize(8.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(110, 110, 120);
    doc.text('TOTAL PAID · GBP', W - 36, 68, { align: 'right' });
    doc.setDrawColor(17, 17, 17); doc.setLineWidth(1.2); doc.line(36, 96, W - 36, 96);
    const info = [['Payment date', dmy(pay.paid_on)], ['Payment reference', clean(pay.reference || '—')], ['Videos', String(pay.project_count ?? (pay.details || []).length)], ['Status', clean(pay.status || 'Completed')]];
    doc.setTextColor(40, 40, 48);
    info.forEach(([k, v], i) => {
      const x = 36 + i * ((W - 72) / 4);
      doc.setFontSize(8); doc.setTextColor(120, 120, 135); doc.text(k.toUpperCase(), x, 124);
      doc.setFontSize(11); doc.setTextColor(30, 30, 38); doc.setFont('helvetica', 'bold'); doc.text(doc.splitTextToSize(v, (W - 72) / 4 - 8), x, 140); doc.setFont('helvetica', 'normal');
    });
    const items = Array.isArray(pay.details) ? pay.details : [];
    if (pay.task_type_id) {
      const body2 = items.map((p) => [clean(p.code || ''), clean(p.title), p.completed ? dmy(String(p.completed).slice(0, 10)) : '', gbp(p.due)]);
      doc.autoTable({ startY: 166, margin: { left: 36, right: 36 }, head: [['Code', 'Video', 'Done', 'Due']], body: body2.length ? body2 : [['', 'Nothing recorded.', '', '']],
        foot: [['', 'Total', '', gbp(pay.gbp_amount)]],
        styles: { font: 'helvetica', fontSize: 9, cellPadding: 6, textColor: [30, 30, 38], lineColor: [222, 220, 230], lineWidth: 0.5 },
        headStyles: { fillColor: [17, 17, 17], textColor: 255, fontStyle: 'bold' }, footStyles: { fillColor: [236, 236, 238], textColor: [17, 17, 17], fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [247, 247, 248] }, columnStyles: { 0: { cellWidth: 60 }, 2: { cellWidth: 80 }, 3: { halign: 'right', cellWidth: 70 } } });
    }
    const body = items.map((p) => [clean(p.code), clean(p.title), String(p.extra ?? ''), String(p.content ?? ''), gbp(p.due), clean(stLabel(p.stage || '')), p.ready ? 'Yes' : '']);
    if (!pay.task_type_id) doc.autoTable({
      startY: 166, margin: { left: 36, right: 36 },
      head: [['Code', 'Video', 'Extra Shorts', 'Total content', 'Due', 'Progress', 'Ready']],
      body: body.length ? body : [['', 'The videos in this payment weren\'t recorded.', '', '', '', '', '']],
      foot: body.length ? [['', 'Total', '', String(items.reduce((t, p) => t + Number(p.content || 0), 0)), gbp(pay.gbp_amount), '', '']] : undefined,
      styles: { font: 'helvetica', fontSize: 9, cellPadding: 6, textColor: [30, 30, 38], lineColor: [222, 220, 230], lineWidth: 0.5 },
      headStyles: { fillColor: [17, 17, 17], textColor: 255, fontStyle: 'bold' },
      footStyles: { fillColor: [236, 236, 238], textColor: [17, 17, 17], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [247, 247, 248] },
      columnStyles: { 0: { cellWidth: 52 }, 2: { halign: 'right', cellWidth: 56 }, 3: { halign: 'right', cellWidth: 56 }, 4: { halign: 'right', cellWidth: 56 }, 6: { halign: 'center', cellWidth: 40 } },
    });
    let y = doc.lastAutoTable.finalY + 26;
    if (pay.notes) {
      doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text('Notes', 36, y);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.text(doc.splitTextToSize(clean(pay.notes), W - 72), 36, y + 16);
    }
    const H = doc.internal.pageSize.getHeight();
    doc.setFontSize(8); doc.setTextColor(140, 140, 150);
    if (!pay.task_type_id) doc.text(`Rates: ${gbp(payRates().video_plus_short)} per video (includes its first Short) · ${gbp(payRates().extra_short)} per extra Short · ${gbp(payRates().short_only)} per Short on its own`, 36, H - 34);
    doc.text(`Made with GlitchGrid on ${new Date().toLocaleDateString('en-GB')}`, 36, H - 22);
    return doc.output('blob');
  }
  function paymentSettings() {
    const R = payRates();
    const m = modal({ title: 'Rates and PDFs', narrow: true,
      body: `<div class="row2"><label class="field"><span>Video (includes its first Short)</span><input type="number" step="0.01" id="ps-v" value="${esc(R.video_plus_short)}"></label>
        <label class="field"><span>Each extra Short</span><input type="number" step="0.01" id="ps-x" value="${esc(R.extra_short)}"></label></div>
        <label class="field"><span>A Short on its own</span><input type="number" step="0.01" id="ps-s" value="${esc(R.short_only)}"></label>
        <label class="field"><span>Drive folder for payment PDFs</span><input type="text" id="ps-f" value="${esc(R.pdf_folder_id ? 'https://drive.google.com/drive/folders/' + R.pdf_folder_id : '')}" placeholder="Paste the Drive folder link (optional)"></label>
        <div class="faint small">Rates apply to videos that haven't been paid yet. You can still change any one video's amount in its row.</div>`,
      foot: '<button class="btn primary" id="ps-save">Save</button>' });
    $('#ps-save', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const n = (s, d) => { const v = Number($(s, m.root).value); return isFinite(v) && $(s, m.root).value !== '' ? v : d; };
      await saveWsSettings({ payments: Object.assign({}, wsSet().payments || {}, { video_plus_short: n('#ps-v', 31), extra_short: n('#ps-x', 8), short_only: n('#ps-s', 8), pdf_folder_id: driveId($('#ps-f', m.root).value) }) });
      toast('Saved', 'success'); m.close();
    });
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
    const admin = isAdmin();
    main.innerHTML = topbar(viewTitle('archive', 'Archive'), admin ? `<button class="btn danger hidden" id="arc-del">${svg('trash')}<span>Delete selected</span></button>` : '') + chanBar() + '<div id="arc"><div class="loading"><div class="spinner"></div></div></div>';
    bindChanBar(main);
    const rows = (await db.list('projects', { eq: { workspace_id: S.ws.id, archived: true }, order: [['code', false]] })).filter(inChannel).filter((p) => !p.parent_id);
    const box = $('#arc', main); if (!box) return;
    box.innerHTML = rows.length ? `<div class="panel scroll-x" style="padding:0"><table class="table"><thead><tr>${admin ? '<th style="width:34px"><input type="checkbox" class="tick" id="arc-all" aria-label="Select all"></th>' : ''}<th>Project</th><th>Completed</th><th>Uploaded</th><th>Payment</th><th class="num">Due</th></tr></thead><tbody>${rows.map((p) => `<tr data-arc="${p.id}" style="cursor:pointer">${admin ? `<td><input type="checkbox" class="tick" data-pick="${p.id}" aria-label="Select ${esc(p.code)}"></td>` : ''}<td><span class="pid">${esc(p.code)}</span> ${esc(p.title)}</td><td>${esc(fmtDate(p.date_completed))}</td><td>${esc(fmtDate(p.main_upload_date))}</td><td>${esc(p.payment_month || '')}</td><td class="num">${p.amount_due != null ? money(p.amount_due) : ''}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">Nothing archived yet.</div>';
    const delBtn = $('#arc-del', main);
    const picked = () => $$('[data-pick]', box).filter((c) => c.checked).map((c) => c.dataset.pick);
    const syncDel = () => { if (!delBtn) return; const n = picked().length; delBtn.classList.toggle('hidden', !n); delBtn.querySelector('span').textContent = `Delete ${n} selected`; };
    $$('[data-pick]', box).forEach((c) => { c.onclick = (e) => e.stopPropagation(); c.onchange = syncDel; });
    const all = $('#arc-all', box); if (all) all.onchange = () => { $$('[data-pick]', box).forEach((c) => { c.checked = all.checked; }); syncDel(); };
    if (delBtn) delBtn.onclick = () => deleteArchived(rows.filter((p) => picked().includes(p.id)));
    $$('[data-arc]', box).forEach((tr) => { tr.onclick = (e) => {
      if (e.target.closest('input')) return;
      const p = rows.find((x) => x.id === tr.dataset.arc);
      const m = modal({ title: p.code + ' · ' + p.title, body: `<dl class="kv">
        <dt>${esc(chanWord())}</dt><dd>${chanChip(p.channel_id)}</dd><dt>Description</dt><dd>${rich(p.description || (p.brief || {}).idea || '—')}</dd><dt>Goal</dt><dd>${esc(p.goal || '—')}</dd>
        <dt>Recorded</dt><dd>${esc(fmtDate(p.record_date) || '—')}</dd><dt>Completed</dt><dd>${esc(fmtDate(p.date_completed) || '—')}</dd>
        <dt>Main upload</dt><dd>${esc(fmtDate(p.main_upload_date) || '—')}</dd><dt>Final upload</dt><dd>${esc(fmtDate(p.final_upload_date) || '—')}</dd>
        <dt>Shorts</dt><dd>${esc(p.shorts_planned ?? '—')}</dd><dt>Payment</dt><dd>${esc(p.payment_month || '—')} ${p.amount_due != null ? '· ' + money(p.amount_due) : ''}</dd>
        <dt>Archived</dt><dd>${esc(fmtDate(p.archived_on) || '—')}</dd>${p.youtube_url ? `<dt>YouTube</dt><dd><a href="${esc(p.youtube_url)}" target="_blank" rel="noopener">${esc(p.youtube_url)}</a></dd>` : ''}${p.drive_folder_url ? `<dt>Drive folder</dt><dd><a href="${esc(p.drive_folder_url)}" target="_blank" rel="noopener">Open</a></dd>` : ''}</dl>`,
        foot: (admin ? `<button class="btn danger" id="a-del">${svg('trash')}<span>Delete permanently</span></button><span class="grow"></span>` : '') + (can('projects_edit') ? '<button class="btn" id="a-restore">Restore to pipeline</button>' : '') });
      hydrate(m.root);
      const rb = $('#a-restore', m.root); if (rb) rb.onclick = (ev) => busy(ev.currentTarget, async () => { await db.update('projects', { id: p.id }, { archived: false, archived_on: null }); await loadWork(); toast('Restored', 'success'); m.close(); });
      const db2 = $('#a-del', m.root); if (db2) db2.onclick = () => { m.root.remove(); S.modalOpen = false; deleteArchived([p]); };
    }; });
  }
  async function deleteArchived(list) {
    if (!list.length) return;
    const one = list.length === 1;
    const ok = await confirmBox(one ? `Delete ${list[0].code} permanently?` : `Delete ${list.length} videos permanently?`,
      `${one ? `"${list[0].title}"` : list.map((p) => p.code).join(', ')} will be removed for good, with ${one ? 'its' : 'their'} Shorts, comments and history. This can't be undone. Drive folders and payment records aren't touched.`, 'Delete permanently', true);
    if (!ok) { render(); return; }
    let done = 0;
    for (const p of list) { try { await db.remove('projects', { id: p.id }); done++; } catch (e) { fail(e); } }
    if (done) toast(done === 1 ? 'Deleted' : `${done} videos deleted`, 'success');
    render();
  }

  // ------------------------------------------------------------------ Finoggin uploads tracker
  const FIN_TIPS = {
    'Confirmed': 'You confirmed this code.',
    'Length match': "An export in this code's folder is exactly the same length as the upload.",
    'Best guess': 'Suggested from timing (no export with a matching length yet). Please check it.',
    'No match': "Nothing in your FNG folders fits this upload, so it's probably not yours.",
    'Manual': 'Added by hand.',
  };
  const FIN_COLOURS = { 'Confirmed': '#6FD3A0', 'Length match': '#72C6E8', 'Best guess': '#F0B25E', 'No match': '#F08A97', 'Manual': '#BDB4FF' };
  const fmtLen = (sec) => { sec = Math.round(Number(sec) || 0); if (!sec) return ''; const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), x = sec % 60; const p2 = (n) => String(n).padStart(2, '0'); return h ? `${h}:${p2(m)}:${p2(x)}` : `${m}:${p2(x)}`; };
  const finStatus = (e) => e.source === 'Manual' ? 'Manual' : (e.code_status || (e.code ? 'Best guess' : 'No match'));
  const finCheck = (e) => e.status !== 'Removed' && e.source !== 'Manual' && !['Confirmed', 'Length match'].includes(e.code_status);
  const FIN = { rows: [], st: {}, months: [], showRemoved: false, filter: null };

  async function viewFinoggin(main) {
    const edit = can('finoggin_edit');
    if (!S.finMonth) S.finMonth = today().slice(0, 7);
    const token = FIN.token = (FIN.token || 0) + 1;
    main.innerHTML = topbar(viewTitle('finoggin', 'Finoggin'), '') + '<div id="fin"><div class="loading"><div class="spinner"></div></div></div>';
    const [rows, srows, mrows] = await Promise.all([
      db.list('finoggin_uploads', { eq: { workspace_id: S.ws.id }, order: [['live_date', true]] }),
      db.list('finoggin_settings', { eq: { workspace_id: S.ws.id } }),
      db.list('finoggin_months', { eq: { workspace_id: S.ws.id } }),
    ]);
    if (token !== FIN.token) return;
    FIN.rows = rows; FIN.st = (srows[0] || {}).settings || {}; FIN.months = mrows;
    FIN.invoice = null;
    if (edit) { try { FIN.invoice = (await db.list('finoggin_invoices', { eq: { workspace_id: S.ws.id, month: S.finMonth } }))[0] || null; } catch (e) { console.warn('invoices', e); } }
    const st = FIN.st;
    const rate = { Video: Number(st.rate_video ?? 25), Short: Number(st.rate_short ?? 5) };
    const month = S.finMonth;
    const rec = mrows.find((m) => m.month === month);
    const paid = !!(rec && rec.paid);
    const nextMonthKey = +month.slice(5) === 12 ? `${+month.slice(0, 4) + 1}-01` : `${month.slice(0, 4)}-${String(+month.slice(5) + 1).padStart(2, '0')}`;
    const prevMonthKey = +month.slice(5) === 1 ? `${+month.slice(0, 4) - 1}-12` : `${month.slice(0, 4)}-${String(+month.slice(5) - 1).padStart(2, '0')}`;
    const prevRec = mrows.find((m) => m.month === prevMonthKey);
    const cutNote = rec && rec.cutoff ? `Counting everything recorded up to ${fmtDate(String(rec.cutoff).slice(0, 10))}. Anything after that counts in ${monthName(nextMonthKey)}.`
      : prevRec && prevRec.cutoff ? `Includes anything from ${monthName(prevMonthKey).split(' ')[0]} after ${fmtDate(String(prevRec.cutoff).slice(0, 10))}.` : '';
    const inMonth = rows.filter((e) => e.month === month);
    const counted = inMonth.filter((e) => e.status !== 'Removed');
    const t = { videos: counted.filter((e) => e.kind === 'Video').length, shorts: counted.filter((e) => e.kind === 'Short').length,
      amount: counted.reduce((a, e) => a + Number(e.amount || 0), 0), check: counted.filter(finCheck).length, removed: inMonth.length - counted.length };
    const f = FIN.filter;
    let list = inMonth.filter((e) => FIN.showRemoved || e.status !== 'Removed');
    if (f === 'Video' || f === 'Short') list = list.filter((e) => e.kind === f);
    if (f === 'check') list = list.filter(finCheck);
    list.sort((a, b) => (finCheck(b) - finCheck(a)) || String(b.live_date || '').localeCompare(String(a.live_date || '')));
    const syncing = st.sync_requested && (Date.now() - new Date(st.sync_requested)) < 5 * 60e3;
    if (token !== FIN.token) return;
    const head = $('.topbar', main);
    head.querySelectorAll('.fin-top').forEach((n) => n.remove());
    head.insertAdjacentHTML('beforeend', `<span class="fin-top sync ${syncing ? 'busy' : ''}">${syncing ? 'Syncing…' : st.last_sync ? 'Synced ' + esc(fmtWhen(st.last_sync)) : ''}</span>
      ${edit ? `<button class="btn fin-top" id="fin-sync" ${syncing ? 'disabled' : ''}>${svg('sync')}<span>Sync</span></button><button class="btn primary fin-top" id="fin-add" ${paid ? 'disabled' : ''}>${svg('plus')}<span>Add</span></button>` : ''}`);
    const card = (key, label, value, sub, cls) => `<button class="card ${f === key ? 'active' : ''} ${cls || ''}" data-fcard="${key}"><div class="k">${label}</div><div class="v">${value}${sub ? `<span class="small faint" style="font-weight:600"> ${sub}</span>` : ''}</div></button>`;
    const diff = paid && Math.abs(Number(rec.amount || 0) - t.amount) > 0.001 ? ` · ${money(rec.amount)} paid, now ${money(t.amount)}` : '';
    const rowHtml = (e) => {
      const status = finStatus(e);
      const removed = e.status === 'Removed';
      const ld = e.live_date ? new Date(String(e.live_date).slice(0, 10) + 'T12:00:00') : null;
      return `<div class="item fin-row ${finCheck(e) ? 'review' : ''} ${removed ? 'removed' : ''}" data-fin="${esc(e.video_key)}" role="button" tabindex="0">
        <div class="fin-date">${ld ? `<b>${ld.getDate()}</b><span>${esc(ld.toLocaleDateString('en-GB', { weekday: 'short' }))}</span>` : '<b>—</b>'}</div>
        <div class="main"><div class="title">${esc(e.title)}${e.notes ? ` <span class="faint" title="${esc(e.notes)}">ⓘ</span>` : ''}</div>
          <div class="sub"><span class="badge plain" style="--c:${e.kind === 'Short' ? '#F28E80' : '#B9ABFF'}">${esc(e.kind)}</span>
            <span class="pid">${esc(e.code || '—')}</span>
            ${removed ? '<span class="badge" style="--c:#6B7080">Removed</span>' : `<span class="badge" style="--c:${FIN_COLOURS[status] || '#9095A3'}" title="${esc(FIN_TIPS[status] || '')}">${esc(status)}</span>`}
            ${e.length_s ? `<span class="faint">${fmtLen(e.length_s)}</span>` : ''}</div></div>
        <div class="fin-amt">${money(e.amount)}</div></div>`;
    };
    const box = $('#fin', main); if (!box) return;
    box.innerHTML = `<div class="toolbar fin-nav"><button class="btn icon" id="fin-prev" aria-label="Previous month">${svg('left')}</button>
        <div class="fin-month">${esc(monthName(month))}</div>
        <button class="btn icon" id="fin-next" aria-label="Next month">${svg('right')}</button>
        ${month !== today().slice(0, 7) ? '<button class="btn small ghost" id="fin-today">This month</button>' : ''}
        <span class="grow"></span>
        ${paid ? `<span class="badge" style="--c:#6FD3A0">PAID${rec.paid_on ? ' · ' + esc(fmtDate(rec.paid_on)) : ''}${esc(diff)}</span>` : ''}
        ${edit && FIN.invoice ? `<span class="badge" style="--c:#9AA7FF">Invoiced · ${esc(FIN.invoice.number)}</span>${Math.abs(Number(FIN.invoice.total) - t.amount) > 0.001 ? `<span class="badge" style="--c:#F0B25E" title="The invoice says ${esc(money(FIN.invoice.total))}">Changed since invoiced</span>` : ''}` : ''}
        ${edit ? (FIN.invoice ? `<button class="btn small" id="fin-inv-dl">${svg('pdf')}<span>Download ${esc(FIN.invoice.number)}</span></button>` : `<button class="btn small primary" id="fin-inv">Finalise month</button>`) : ''}
        ${edit ? `<button class="btn small" id="fin-menu" aria-haspopup="menu" aria-expanded="false">Month ${svg('down')}</button>` : ''}</div>
      <div class="cards fin-cards">
        ${card('Video', 'VIDEOS', t.videos, '× ' + money(rate.Video))}${card('Short', 'SHORTS', t.shorts, '× ' + money(rate.Short))}
        ${card('total', paid ? 'PAID' : 'TOTAL DUE', money(t.amount), '', paid ? 'paid' : '')}${card('check', 'NEEDS CHECKING', t.check, '', t.check ? 'attn' : '')}</div>
      ${cutNote ? `<div class="fin-cutnote">${svg('schedule')}<span>${esc(cutNote)}</span></div>` : ''}
      <div class="toolbar"><span class="small faint grow">${list.length} shown${t.removed ? ` · ${t.removed} removed` : ''}${edit ? ' · tap an upload for options' : ''} · ${esc(st.channel_handle || '')}</span>
        <label class="check small"><input type="checkbox" id="fin-removed" ${FIN.showRemoved ? 'checked' : ''}>Show removed</label>
</div>
      <div class="list">${list.map(rowHtml).join('') || `<div class="empty">${f === 'check' ? 'Nothing to check this month.' : 'Nothing logged for ' + esc(monthName(month)) + ' yet.'}</div>`}</div>
      <div class="faint small" style="margin-top:12px">New uploads come in from YouTube every hour and are matched to their ${esc(st.code_prefix || 'FNG')} code automatically.</div>`;
    const on = (sel2, fn) => { const el = $(sel2, main); if (el) el.onclick = fn; };
    on('#fin-prev', () => { S.finMonth = shiftMonth(month, -1); render(); });
    on('#fin-next', () => { S.finMonth = shiftMonth(month, 1); render(); });
    on('#fin-today', () => { S.finMonth = today().slice(0, 7); render(); });
    on('#fin-add', finAddForm);
    on('#fin-settings', finSettingsForm);
    on('#fin-paid', () => finTogglePaid(rec, t));
    on('#fin-inv', () => finInvoiceForm(month, t));
    on('#fin-inv-dl', (e) => busy(e.currentTarget, async () => downloadBlob(await invoicePdf(FIN.invoice), invoiceFileName(FIN.invoice))));
    on('#fin-menu', (e) => popMenu(e.currentTarget, [
      FIN.invoice ? ['Redo invoice', 'edit', () => finInvoiceForm(month, t)] : ['Finalise month', 'check', () => finInvoiceForm(month, t)],
      FIN.invoice ? ['Download ' + FIN.invoice.number, 'pdf', async () => downloadBlob(await invoicePdf(FIN.invoice), invoiceFileName(FIN.invoice))] : null,
      ['Preview PDF', 'pdf', async () => { const inv = finInvoiceDraft(month, await finInvoiceInfo(), FIN.invoice); downloadBlob(await invoicePdf(inv, { test: true }), 'PREVIEW_' + invoiceFileName(inv)); }],
      '-',
      [paid ? 'Unmark paid' : 'Mark month paid', paid ? 'x' : 'check', () => finTogglePaid(rec, t)],
      '-',
      ['Finoggin settings', 'settings', finSettingsForm],
    ]));
    on('#fin-sync', (e) => busy(e.currentTarget, async () => {
      await db.update('finoggin_settings', { workspace_id: S.ws.id }, { settings: Object.assign({}, FIN.st, { sync_requested: new Date().toISOString() }) });
      toast('Syncing with YouTube. New uploads show up in a minute or two.', 'success');
      setTimeout(() => { if (S.view === 'finoggin' && !S.modalOpen) render(); }, 75000);
      render();
    }));
    const rm = $('#fin-removed', main); if (rm) rm.onchange = () => { FIN.showRemoved = rm.checked; render(); };
    $$('[data-fcard]', main).forEach((el) => { el.onclick = () => { const k = el.dataset.fcard; FIN.filter = (k === 'total' || FIN.filter === k) ? null : k; render(); }; });
    $$('[data-fin]', main).forEach((el) => { const open = () => finEntryMenu(el.dataset.fin, paid, rate); el.onclick = open; el.onkeydown = (ev) => { if (ev.key === 'Enter') open(); }; });
  }

  const finUpdate = async (key, patch) => { await db.update('finoggin_uploads', { workspace_id: S.ws.id, video_key: key }, patch); };
  const finNorm = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
  // Hand-added entries this upload could be (not linked to an upload yet), best guesses first.
  function finManualCandidates(e) {
    const t = finNorm(e.title), d = new Date(String(e.live_date || '').slice(0, 10) + 'T12:00:00');
    return FIN.rows.filter((m) => m.source === 'Manual' && m.status !== 'Removed' && !m.link && m.live_date
        && Math.abs(new Date(String(m.live_date).slice(0, 10) + 'T12:00:00') - d) < 62 * 864e5)
      .map((m) => ({ m, score: (t && finNorm(m.title) === t ? 4 : 0) + (e.code && m.code === e.code ? 2 : 0) + (m.kind === e.kind ? 1 : 0) }))
      .sort((a, b) => b.score - a.score || String(a.m.live_date).localeCompare(String(b.m.live_date))).map((x) => x.m);
  }
  async function finLinkToManual(e, m) {
    await finUpdate(m.video_key, { link: e.link || null, notes: (m.notes ? m.notes + ' · ' : '') + 'Went live ' + String(e.live_date || '').slice(0, 10) });
    await finUpdate(e.video_key, { status: 'Removed', notes: 'Already counted: recorded and added by hand (' + (m.code || String(m.live_date).slice(0, 10)) + ')' });
    toast(`Linked to "${m.title}". The upload won't be counted again.`);
  }
  function finEntryMenu(key, paid, rate) {
    const e = FIN.rows.find((x) => x.video_key === key); if (!e) return;
    const edit = can('finoggin_edit');
    const other = e.kind === 'Video' ? 'Short' : 'Video';
    const status = finStatus(e);
    const body = `<dl class="kv"><dt>Went live</dt><dd>${esc(fmtDate(e.live_date) || '—')}</dd><dt>Type</dt><dd>${esc(e.kind)}</dd>
      <dt>Code</dt><dd><span class="pid">${esc(e.code || '—')}</span> · ${esc(status)}</dd>
      ${e.length_s ? `<dt>Length</dt><dd>${fmtLen(e.length_s)}</dd>` : ''}<dt>Amount</dt><dd>${money(e.amount)}</dd>${e.notes ? `<dt>Notes</dt><dd>${esc(e.notes)}</dd>` : ''}</dl>
      ${FIN_TIPS[status] ? `<p class="small muted">${esc(FIN_TIPS[status])}</p>` : ''}
      <div class="stage-list" style="margin-top:12px">
        ${edit && !paid && e.status !== 'Removed' && e.code && e.code_status !== 'Confirmed' && e.source !== 'Manual' ? `<button data-fa="confirm">${svg('check')} Confirm ${esc(e.code)}</button>` : ''}
        ${edit && !paid && e.source !== 'Manual' && e.status !== 'Removed' && finManualCandidates(e).length ? `<button data-fa="manual">${svg('check')} Already added by hand…</button>` : ''}
        ${edit && !paid ? `<button data-fa="code">${svg('edit')} Set code…</button>` : ''}
        ${e.link ? `<button data-fa="link">${svg('link')} ${e.source === 'Manual' ? 'Open link' : 'Open on YouTube'}</button>` : ''}
        ${edit && !paid ? `<button data-fa="type">Count as ${other} (${money(rate[other])})</button>` : ''}
        ${edit && !paid ? (e.status !== 'Removed' ? `<button data-fa="remove">${svg('x')} Remove (not mine)</button>` : '<button data-fa="putback">Put back</button>') : ''}
        ${edit && !paid && e.source === 'Manual' ? `<button data-fa="delete" style="color:var(--danger)">${svg('trash')} Delete</button>` : ''}
      </div>${paid ? '<p class="small faint">This month is marked paid, so it\'s locked.</p>' : ''}`;
    const m = modal({ title: e.title, narrow: true, body });
    $$('[data-fa]', m.root).forEach((b) => { b.onclick = async () => {
      const a = b.dataset.fa;
      if (a === 'link') { window.open(e.link, '_blank', 'noopener'); return; }
      if (a === 'code') { m.root.remove(); S.modalOpen = false; finCodePicker(e); return; }
      if (a === 'manual') { m.root.remove(); S.modalOpen = false; finManualPicker(e); return; }
      try {
        if (a === 'confirm') await finUpdate(key, { code_status: 'Confirmed' });
        if (a === 'type') await finUpdate(key, { kind: other, amount: rate[other] });
        if (a === 'remove') await finUpdate(key, { status: 'Removed' });
        if (a === 'putback') await finUpdate(key, { status: 'Counted' });
        if (a === 'delete') { if (!(await confirmBox('Delete this upload?', `"${e.title}" will be removed from the tracker.`, 'Delete', true))) return; await db.remove('finoggin_uploads', { workspace_id: S.ws.id, video_key: key }); }
        m.close();
      } catch (er) { fail(er); }
    }; });
  }
  function finManualPicker(e) {
    const list = finManualCandidates(e);
    const t = finNorm(e.title);
    const m = modal({ title: 'Which hand-added entry is this?', narrow: true,
      body: `<p class="small muted" style="margin-top:0">"${esc(e.title)}" went live ${esc(fmtDate(e.live_date) || '')}. Pick the entry you added by hand: it keeps the pay and gets this link, and this upload won't be counted again.</p>
        <div class="stage-list">${list.map((x, i) => `<button data-mi="${i}"><span class="pid">${esc(x.code || '—')}</span> ${esc(x.title)} <span class="faint small">· ${esc(fmtDate(x.live_date))}${finNorm(x.title) === t ? ' · same title' : ''}</span></button>`).join('')}</div>` });
    $$('[data-mi]', m.root).forEach((b) => { b.onclick = async () => { try { await finLinkToManual(e, list[+b.dataset.mi]); m.close(); } catch (er) { fail(er); } }; });
  }
  function finCodeOptions(keep) {
    const used = new Set(FIN.rows.filter((x) => x.code && x.status !== 'Removed').map((x) => x.code));
    return (FIN.st.codes || []).filter((c) => !used.has(c.code) || c.code === keep)
      .map((c) => `<option value="${esc(c.code)}">${esc(c.code)} · ${c.seconds ? fmtLen(c.seconds) : c.exports ? 'export processing' : 'no export yet'}</option>`).join('');
  }
  function finCodePicker(e) {
    const prefix = FIN.st.code_prefix || 'FNG';
    const m = modal({ title: 'Set code', narrow: true, focus: true,
      body: `<p class="muted small" style="margin-top:0">Pick one of your ${esc(prefix)} folders or type a code. Leave it blank to clear it.</p>
        <label class="field"><span>Code</span><input type="text" id="fc-code" list="fc-list" value="${esc(e.code || '')}" placeholder="e.g. ${esc(prefix)}-114" autocomplete="off"></label>
        <datalist id="fc-list">${finCodeOptions(e.code)}</datalist>${e.length_s ? `<p class="small faint">This upload is ${fmtLen(e.length_s)} long.</p>` : ''}`,
      foot: '<button class="btn" data-c>Cancel</button><button class="btn primary" id="fc-save">Save</button>' });
    $('[data-c]', m.root).onclick = m.close;
    $('#fc-save', m.root).onclick = (ev) => busy(ev.currentTarget, async () => {
      const code = $('#fc-code', m.root).value.trim().toUpperCase();
      await finUpdate(e.video_key, { code: code || null, code_status: code ? 'Confirmed' : null });
      m.close();
    });
  }
  function finAddForm() {
    const st = FIN.st; const prefix = st.code_prefix || 'FNG';
    const def = S.finMonth === today().slice(0, 7) ? today() : S.finMonth + '-01';
    const m = modal({ title: 'Add a video or Short', narrow: true, focus: true,
      body: `<p class="faint small" style="margin:0 0 12px">Recorded but not uploaded yet? Add it with its code and planned upload date. It counts in that date's month, even after an early cut-off, and when it goes live the sync sees the code and won't count it twice.</p>
        <div class="row2"><label class="field"><span>Upload date (planned or live)</span><input type="date" id="fa-date" value="${def}"></label>
        <label class="field"><span>Type</span><select id="fa-type">${sel([['Video', 'Video'], ['Short', 'Short']], 'Video')}</select></label></div>
        <label class="field"><span>Title *</span><input type="text" id="fa-title"></label>
        <label class="field"><span>Code</span><input type="text" id="fa-code" list="fa-list" placeholder="e.g. ${esc(prefix)}-114 (optional)" autocomplete="off"></label><datalist id="fa-list">${finCodeOptions('')}</datalist>
        <label class="field"><span>Link</span><input type="text" id="fa-link" placeholder="Optional"></label>
        <label class="field"><span>Notes</span><textarea id="fa-notes" rows="2"></textarea></label>`,
      foot: '<button class="btn" data-c>Cancel</button><button class="btn primary" id="fa-save">Add</button>' });
    $('[data-c]', m.root).onclick = m.close;
    $('#fa-save', m.root).onclick = (ev) => busy(ev.currentTarget, async () => {
      const v = (s2) => $(s2, m.root).value.trim();
      if (!v('#fa-title')) { toast('Give it a title so you can recognise it later.', 'warning'); return; }
      const date = v('#fa-date') || today(); const kind = v('#fa-type'); const code = v('#fa-code').toUpperCase();
      const dupe = code && FIN.rows.find((e) => e.status !== 'Removed' && String(e.code || '').toUpperCase() === code);
      if (dupe) { toast(`${code} is already counted: "${dupe.title}" in ${monthName(dupe.month)}.`, 'warning'); return; }
      await db.insert('finoggin_uploads', { workspace_id: S.ws.id, video_key: 'manual-' + uuid(), live_date: date, month: date.slice(0, 7), kind, title: v('#fa-title'),
        code: code || null, code_status: code ? 'Confirmed' : null, status: 'Counted', amount: kind === 'Short' ? Number(st.rate_short ?? 5) : Number(st.rate_video ?? 25),
        source: 'Manual', link: v('#fa-link') || null, added_on: today(), notes: v('#fa-notes') || null });
      S.finMonth = date.slice(0, 7); m.close(); toast('Added', 'success');
    });
  }
  async function finTogglePaid(rec, t) {
    const month = S.finMonth;
    if (rec && rec.paid) {
      if (await confirmBox('Unmark ' + monthName(month) + ' as paid?', 'The month will be unlocked so it can be changed.', 'Unmark')) {
        try { await db.update('finoggin_months', { workspace_id: S.ws.id, month }, { paid: false, paid_on: null }); } catch (e) { fail(e); }
      }
      render(); return;
    }
    const extra = t.check ? ` ${t.check} upload${t.check === 1 ? ' still needs' : 's still need'} checking and will be locked as ${t.check === 1 ? 'it is' : 'they are'}.` : '';
    if (!(await confirmBox('Mark ' + monthName(month) + ' as paid?', `Videos: ${t.videos} · Shorts: ${t.shorts} · Total: ${money(t.amount)}. The month will be locked so nothing in it changes by accident.${extra}`, 'Mark paid'))) { render(); return; }
    const row = { paid: true, paid_on: today(), videos: t.videos, shorts: t.shorts, amount: t.amount };
    try {
      if (rec) await db.update('finoggin_months', { workspace_id: S.ws.id, month }, row);
      else await db.insert('finoggin_months', Object.assign({ workspace_id: S.ws.id, month }, row));
      toast(monthName(month) + ' marked paid', 'success');
    } catch (e) { fail(e); }
    render();
  }
  async function finSettingsForm() {
    const st = FIN.st;
    const info = await finInvoiceInfo();
    const m = modal({ title: 'Finoggin settings',
      body: `<div class="row2"><label class="field"><span>Per video (£)</span><input type="number" step="0.01" id="fs-v" value="${esc(st.rate_video ?? 25)}"></label>
        <label class="field"><span>Per Short (£)</span><input type="number" step="0.01" id="fs-s" value="${esc(st.rate_short ?? 5)}"></label></div>
        <label class="check" style="margin:-4px 0 14px"><input type="checkbox" id="fs-apply" checked> Update amounts in months that aren't paid yet</label>
        <div class="row2"><label class="field"><span>YouTube channel</span><input type="text" id="fs-h" value="${esc(st.channel_handle || '')}" placeholder="@finoggin"></label>
        <label class="field"><span>Code prefix</span><input type="text" id="fs-p" value="${esc(st.code_prefix || 'FNG')}"></label></div>
        <label class="field"><span>Drive folder with the ${esc(st.code_prefix || 'FNG')} project folders</span><input type="text" id="fs-d" value="${esc(st.drive_folder_id ? 'https://drive.google.com/drive/folders/' + st.drive_folder_id : '')}"></label>
        <label class="field"><span>Count uploads from</span><input type="date" id="fs-t" value="${esc(st.track_from || '')}"></label>
        <div class="section-label" style="margin-top:18px">Invoice details</div>
        <p class="faint small" style="margin:-4px 0 12px">Filled in on each month's invoice. You can still change them when you finalise a month. Only people who can edit Finoggin can see these.</p>
        ${invoiceFields(info, 'fsi')}
        <div class="row2"><label class="field"><span>Next invoice number</span><input type="text" id="fsi-next" value="${esc(info.next_number || 'INV-001')}"></label>
        <label class="field"><span>Payment reference</span><input type="text" id="fsi-reff" value="${esc(info.reference_format || '{MON}-{YYYY}')}" title="{MON} becomes NOV, {YYYY} 2026, {MM} 11"></label></div>
        <div class="faint small" style="margin:-6px 0 12px">In the reference, {MON} becomes the month (NOV), {YYYY} the year and {MM} the month number.</div>
        <div class="fin-testpdf"><div><b>Test PDF</b><div class="faint small">See what ${esc(monthName(S.finMonth))}'s invoice would look like. Nothing is saved.</div></div><button class="btn small" id="fs-test">${svg('pdf')}<span>Download test PDF</span></button></div>`,
      foot: '<button class="btn" data-c>Cancel</button><button class="btn primary" id="fs-save">Save</button>' });
    $('[data-c]', m.root).onclick = m.close;
    const readInfo = () => Object.assign({}, info, readInvoiceFields(m.root, 'fsi'), { next_number: $('#fsi-next', m.root).value.trim() || 'INV-001', reference_format: $('#fsi-reff', m.root).value.trim() || '{MON}-{YYYY}' });
    $('#fs-test', m.root).onclick = (ev) => busy(ev.currentTarget, async () => {
      const inv = finInvoiceDraft(S.finMonth, readInfo());
      downloadBlob(await invoicePdf(inv, { test: true }), 'TEST_' + invoiceFileName(inv));
    });
    $('#fs-save', m.root).onclick = (ev) => busy(ev.currentTarget, async () => {
      const num = (s2, d) => { const x = $(s2, m.root).value; return x === '' || !isFinite(Number(x)) ? d : Number(x); };
      const next = Object.assign({}, st, { rate_video: num('#fs-v', 25), rate_short: num('#fs-s', 5), channel_handle: $('#fs-h', m.root).value.trim(),
        code_prefix: ($('#fs-p', m.root).value.trim() || 'FNG').toUpperCase(), drive_folder_id: driveId($('#fs-d', m.root).value) || st.drive_folder_id || null, track_from: $('#fs-t', m.root).value || st.track_from });
      await db.update('finoggin_settings', { workspace_id: S.ws.id }, { settings: next });
      await saveInvoiceInfo(readInfo());
      if ($('#fs-apply', m.root).checked) {
        const paidMonths = new Set(FIN.months.filter((x) => x.paid).map((x) => x.month));
        const open = Array.from(new Set(FIN.rows.map((r) => r.month).filter((mo) => mo && !paidMonths.has(mo))));
        for (const mo of open) for (const k of ['Video', 'Short']) await db.update('finoggin_uploads', { workspace_id: S.ws.id, month: mo, kind: k }, { amount: k === 'Video' ? next.rate_video : next.rate_short });
      }
      toast('Saved', 'success'); m.close();
    });
  }

  // A small dropdown menu under a button. items: [label, icon, fn] | '-' | null
  function popMenu(anchor, items) {
    const old = $('.popmenu'); if (old) { old._close(); if (old._anchor === anchor) return; }
    const menu = document.createElement('div');
    menu.className = 'popmenu'; menu.setAttribute('role', 'menu'); menu._anchor = anchor;
    const list = items.filter(Boolean);
    menu.innerHTML = list.map((it, k) => it === '-' ? '<div class="pm-sep" role="separator"></div>' : `<button type="button" role="menuitem" data-mi="${k}">${svg(it[1] || 'dot')}<span>${esc(it[0])}</span></button>`).join('');
    document.body.appendChild(menu);
    const r = anchor.getBoundingClientRect();
    const w = menu.offsetWidth;
    menu.style.top = (r.bottom + window.scrollY + 6) + 'px';
    menu.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)) + window.scrollX + 'px';
    anchor.setAttribute('aria-expanded', 'true');
    const close = () => { menu.remove(); anchor.setAttribute('aria-expanded', 'false'); document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', key, true); };
    const outside = (e) => { if (!menu.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) close(); };
    const key = (e) => {
      const btns = $$('button', menu); const i = btns.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); anchor.focus(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); (btns[i + 1] || btns[0]).focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); (btns[i - 1] || btns[btns.length - 1]).focus(); }
    };
    menu._close = close;
    document.addEventListener('mousedown', outside, true); document.addEventListener('keydown', key, true);
    $$('[data-mi]', menu).forEach((b) => { b.onclick = async () => { close(); try { await list[+b.dataset.mi][2](); } catch (e) { fail(e); } }; });
    const first = $('button', menu); if (first) first.focus();
  }

  // ------------------------------------------------------------------ Finoggin invoices
  // Prefilled from Finoggin settings → Invoice details; changeable when finalising a month.
  const INV_FIELDS = [
    ['from_name', 'Your name'], ['from_email', 'Your email'], ['bill_to', 'Bill to'],
    ['payment_method', 'Payment method'], ['account_name', 'Account name'], ['sort_code', 'Sort code'], ['account_number', 'Account number'],
    ['note', 'Closing line'],
  ];
  async function finInvoiceInfo() {
    try { const r = await db.list('finoggin_invoice_info', { eq: { workspace_id: S.ws.id } }); return (r[0] && r[0].info) || {}; }
    catch (e) { console.warn('invoice info', e); return {}; }
  }
  async function saveInvoiceInfo(info) {
    const ex = await db.list('finoggin_invoice_info', { eq: { workspace_id: S.ws.id } });
    if (ex.length) await db.update('finoggin_invoice_info', { workspace_id: S.ws.id }, { info, updated_at: new Date().toISOString() });
    else await db.insert('finoggin_invoice_info', { workspace_id: S.ws.id, info });
  }
  function invoiceFields(d, px, beforeNote) {
    const DEF = { payment_method: 'Bank Transfer', note: 'Thank you!' };
    const f = (k, l, extra) => `<label class="field"><span>${l}</span><input type="text" id="${px}-${k}" value="${esc(d[k] != null ? d[k] : (DEF[k] || ''))}" ${extra || ''}></label>`;
    return `<div class="row2">${f('from_name', 'Your name')}${f('from_email', 'Your email', 'inputmode="email"')}</div>
      ${f('bill_to', 'Bill to', 'placeholder="Who the invoice is for"')}
      <div class="row2">${f('payment_method', 'Payment method', 'placeholder="Bank Transfer"')}${f('account_name', 'Account name')}</div>
      <div class="row2">${f('sort_code', 'Sort code', 'inputmode="numeric" autocomplete="off"')}${f('account_number', 'Account number', 'inputmode="numeric" autocomplete="off"')}</div>
      ${beforeNote || ''}${f('note', 'Closing line', 'placeholder="Thank you!"')}`;
  }
  function readInvoiceFields(root, px) {
    const o = {}; INV_FIELDS.forEach(([k]) => { const el = $('#' + px + '-' + k, root); if (el) o[k] = el.value.trim(); }); return o;
  }
  const MON3 = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  function invoiceRef(fmt, month) {
    const [y, mm] = month.split('-');
    return String(fmt || '{MON}-{YYYY}').replace(/\{MON\}/g, MON3[+mm - 1]).replace(/\{YYYY\}/g, y).replace(/\{YY\}/g, y.slice(2)).replace(/\{MM\}/g, mm);
  }
  const nextInvoiceNumber = (n) => { const m = String(n || 'INV-000').match(/^(.*?)(\d+)(\D*)$/); return m ? m[1] + String(+m[2] + 1).padStart(m[2].length, '0') + m[3] : n + '-2'; };
  // Uploads counted in a month. With a cut-off, later ones in that calendar month are left for next month.
  function finInvoiceRows(month, cutoff) {
    return FIN.rows.filter((e) => e.status !== 'Removed' && (cutoff && e.source !== 'Manual'
        ? ((e.month === month && !(String(e.live_date || '').slice(0, 7) === month && String(e.live_date).slice(0, 10) > cutoff))
          || (String(e.live_date || '').slice(0, 7) === month && String(e.live_date).slice(0, 10) <= cutoff && e.month !== month))
        : e.month === month))
      .map((e) => ({ title: e.title || '', code: e.code || '', kind: e.kind === 'Short' ? 'Short' : 'Long', date: String(e.live_date || '').slice(0, 10), amount: Number(e.amount || 0) }))
      .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'Long' ? -1 : 1) || a.date.localeCompare(b.date));
  }
  // "Dec 2026", or "1 – 18 Dec 2026" when finalised early, or "19 Dec 2026 – 31 Jan 2027" after an early month.
  function finPeriod(month, cutoff) {
    const [y, mm] = month.split('-').map(Number);
    const lastStr = `${y}-${String(mm).padStart(2, '0')}-${String(new Date(y, mm, 0).getDate()).padStart(2, '0')}`;
    const pm = mm === 1 ? `${y - 1}-12` : `${y}-${String(mm - 1).padStart(2, '0')}`;
    const prevRec = FIN.months.find((x) => x.month === pm);
    const fmt = (d, yr) => new Date(d + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: yr ? 'numeric' : undefined });
    const end = cutoff && cutoff < lastStr ? cutoff : lastStr;
    if (prevRec && prevRec.cutoff) {
      const start = new Date(String(prevRec.cutoff).slice(0, 10) + 'T12:00:00'); start.setDate(start.getDate() + 1);
      return `${fmt(start.toISOString().slice(0, 10), true)} – ${fmt(end, true)}`;
    }
    if (end < lastStr) return `1 – ${fmt(end, true)}`;
    return new Date(y, mm - 1, 15).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
  }
  function finInvoiceDraft(month, info, prev, opts) {
    const [y, mm] = month.split('-').map(Number);
    const last = new Date(y, mm, 0); const lastStr = `${y}-${String(mm).padStart(2, '0')}-${String(last.getDate()).padStart(2, '0')}`;
    const d = Object.assign({}, info, prev ? prev.details : {});
    if (d.payment_method == null) d.payment_method = 'Bank Transfer';
    if (d.note == null) d.note = 'Thank you!';
    const rec = FIN.months.find((x) => x.month === month) || {};
    // Default cut-off: today if we're part-way through this month, otherwise its last day.
    const cutoff = (opts && opts.cutoff) || (rec.cutoff ? String(rec.cutoff).slice(0, 10) : (today() >= month + '-01' && today() < lastStr ? today() : lastStr));
    if (!prev) {
      d.invoice_date = cutoff < lastStr ? today() : lastStr;
      d.period = finPeriod(month, cutoff);
      d.reference = invoiceRef(info.reference_format, month);
    }
    d.cutoff = cutoff;
    d.rate_long = Number(FIN.st.rate_video ?? 25); d.rate_short = Number(FIN.st.rate_short ?? 5);
    const rows = finInvoiceRows(month, cutoff < lastStr ? cutoff : null);
    return { month, number: prev ? prev.number : (info.next_number || 'INV-001'), details: d, rows, total: rows.reduce((a, r) => a + r.amount, 0) };
  }
  const invoiceFileName = (inv) => `${inv.number}_${(inv.details.period || inv.month).replace(/\s+/g, '')}_${(inv.details.bill_to || 'Invoice').replace(/[^A-Za-z0-9]+/g, '_')}.pdf`.replace(/_+/g, '_');
  function finInvoiceForm(month, t) {
    (async () => {
      const info = await finInvoiceInfo();
      const prev = FIN.invoice;
      const inv = finInvoiceDraft(month, info, prev);
      const d = inv.details;
      const longs = inv.rows.filter((r) => r.kind === 'Long').length, shorts = inv.rows.length - longs;
      const m = modal({ title: (prev ? 'Redo invoice · ' : 'Finalise ') + monthName(month),
        body: `<div class="inv-sum"><div><span>Long</span><b>${longs}</b></div><div><span>Short</span><b>${shorts}</b></div><div><span>Total due</span><b>${esc(money(inv.total))}</b></div></div>
          ${t.check ? `<div class="notice" style="border-color:var(--attention-border);margin-bottom:12px">${t.check} upload${t.check === 1 ? ' still needs' : 's still need'} checking. ${t.check === 1 ? 'It\'s' : 'They\'re'} included as ${t.check === 1 ? 'it is' : 'they are'}.</div>` : ''}
          ${!inv.rows.length ? '<div class="notice" style="margin-bottom:12px">There are no uploads counted in this month yet.</div>' : ''}
          <label class="field"><span>Count everything recorded up to</span><input type="date" id="iv-cutoff" value="${esc(d.cutoff)}" min="${esc(month)}-01" max="${esc(month)}-${String(new Date(+month.slice(0, 4), +month.slice(5), 0).getDate()).padStart(2, '0')}"></label>
          <p class="faint small" id="iv-cutnote" style="margin:-6px 0 12px"></p>
          <div class="row3"><label class="field"><span>Invoice number</span><input type="text" id="iv-number" value="${esc(inv.number)}"></label>
            <label class="field"><span>Invoice date</span><input type="date" id="iv-date" value="${esc(d.invoice_date || today())}"></label>
            <label class="field"><span>Billing period</span><input type="text" id="iv-period" value="${esc(d.period || '')}"></label></div>
          ${invoiceFields(d, 'iv', `<label class="field"><span>Payment reference</span><input type="text" id="iv-reference" value="${esc(d.reference || '')}"></label>`)}
          <label class="check" style="margin:2px 0 4px"><input type="checkbox" id="iv-keep" checked> Use these details for future invoices too</label>
          <p class="faint small" style="margin:8px 0 0">Prices: ${esc(money(d.rate_long))} per Long and ${esc(money(d.rate_short))} per Short (from Finoggin settings). ${prev ? 'Redoing keeps the same invoice number unless you change it.' : 'Finalising saves this invoice with the month so you can download it again any time.'}</p>`,
        foot: `<button class="btn" id="iv-test">${svg('pdf')}<span>Preview PDF</span></button><span class="grow"></span><button class="btn" data-c>Cancel</button><button class="btn primary" id="iv-go">${prev ? 'Save and download' : 'Finalise and download'}</button>` });
      $('[data-c]', m.root).onclick = m.close;
      const lastDay = `${month}-${String(new Date(+month.slice(0, 4), +month.slice(5), 0).getDate()).padStart(2, '0')}`;
      const nextName = monthName(+month.slice(5) === 12 ? `${+month.slice(0, 4) + 1}-01` : `${month.slice(0, 4)}-${String(+month.slice(5) + 1).padStart(2, '0')}`);
      const cutIn = $('#iv-cutoff', m.root);
      const showCut = () => {
        const c = cutIn.value || lastDay;
        const rows = finInvoiceRows(month, c < lastDay ? c : null);
        const lg = rows.filter((r) => r.kind === 'Long').length;
        $('#iv-cutnote', m.root).textContent = c < lastDay
          ? `Finalising early: anything after ${fmtDate(c)} counts in ${nextName}.`
          : 'Counts everything in the month.';
        $$('.inv-sum b', m.root)[0].textContent = lg; $$('.inv-sum b', m.root)[1].textContent = rows.length - lg;
        $$('.inv-sum b', m.root)[2].textContent = money(rows.reduce((a, r) => a + r.amount, 0));
        if (!prev) $('#iv-period', m.root).value = finPeriod(month, c);
      };
      cutIn.onchange = showCut; showCut();
      const read = () => {
        const c = cutIn.value && cutIn.value < lastDay ? cutIn.value : null;
        const rows = finInvoiceRows(month, c);
        const det = Object.assign({}, d, readInvoiceFields(m.root, 'iv'), { invoice_date: $('#iv-date', m.root).value || today(), period: $('#iv-period', m.root).value.trim(), reference: $('#iv-reference', m.root).value.trim() });
        det.cutoff = c || lastDay;
        return Object.assign({}, inv, { number: $('#iv-number', m.root).value.trim() || inv.number, details: det, rows, total: rows.reduce((a, r) => a + r.amount, 0), cutoff: c });
      };
      $('#iv-test', m.root).onclick = (ev) => busy(ev.currentTarget, async () => { const x = read(); downloadBlob(await invoicePdf(x, { test: true }), 'PREVIEW_' + invoiceFileName(x)); });
      $('#iv-go', m.root).onclick = (ev) => busy(ev.currentTarget, async () => {
        const x = read();
        if (!x.details.bill_to) { toast('Add who the invoice is for (Bill to).', 'warning'); return; }
        // Save the cut-off first: uploads after it move to next month (the database re-sorts them).
        const rec = FIN.months.find((r) => r.month === month);
        if (rec) { if ((rec.cutoff ? String(rec.cutoff).slice(0, 10) : null) !== x.cutoff) await db.update('finoggin_months', { workspace_id: S.ws.id, month }, { cutoff: x.cutoff }); }
        else await db.insert('finoggin_months', { workspace_id: S.ws.id, month, cutoff: x.cutoff });
        const row = { number: x.number, details: x.details, rows: x.rows, total: x.total, updated_at: new Date().toISOString() };
        if (prev) await db.update('finoggin_invoices', { workspace_id: S.ws.id, month }, row);
        else await db.insert('finoggin_invoices', Object.assign({ workspace_id: S.ws.id, month, created_by: uid() }, row));
        const keep = $('#iv-keep', m.root).checked;
        const nextInfo = Object.assign({}, info);
        if (keep) INV_FIELDS.forEach(([k]) => { nextInfo[k] = x.details[k] || ''; });
        if (!prev || x.number !== prev.number) nextInfo.next_number = nextInvoiceNumber(x.number);
        await saveInvoiceInfo(nextInfo);
        downloadBlob(await invoicePdf(x), invoiceFileName(x));
        toast(`${x.number} saved and downloaded`, 'success');
        m.close();
      });
    })().catch(fail);
  }
  // A plain, tidy invoice (no branding), laid out like a standard freelance invoice.
  async function invoicePdf(inv, opts) {
    await loadScript('vendor/jspdf.umd.min.js');
    await loadScript('vendor/jspdf.plugin.autotable.min.js');
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), X = 56;
    const d = inv.details || {};
    const clean = (t) => String(t == null ? '' : t).replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '').trim();
    const gbp = (n) => { n = Number(n || 0); return '£' + (Number.isInteger(n) ? n : n.toFixed(2)); };
    const dmy = (s2) => { if (!s2) return ''; const [yy, mo, dd] = String(s2).slice(0, 10).split('-'); return `${+dd}/${+mo}/${yy.slice(2)}`; };
    let y = 76;
    const need = (h) => { if (y + h > H - 60) { doc.addPage(); y = 64; } };
    const kv = (label, value) => {
      if (!value) return;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(20, 20, 20); doc.text(label + ':', X, y);
      const w = doc.getTextWidth(label + ': ');
      doc.setFont('helvetica', 'normal'); doc.text(clean(value), X + w, y); y += 16;
    };
    const heading = (t2, gap) => { need(40); y += gap == null ? 22 : gap; doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.setTextColor(20, 20, 20); doc.text(t2, X, y); y += 22; };
    const rule = () => { y += 10; doc.setDrawColor(160, 160, 160); doc.setLineWidth(0.75); doc.line(X, y, W - X, y); y += 8; };

    doc.setFont('helvetica', 'bold'); doc.setFontSize(26); doc.setTextColor(20, 20, 20); doc.text('INVOICE', X, y); y += 28;
    kv('Invoice Number', inv.number); kv('Invoice Date', dmy(d.invoice_date)); kv('Billing Period', d.period);
    rule();
    heading('FROM', 18); kv('Name', d.from_name); kv('Email', d.from_email);
    heading('BILL TO', 10);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.text(clean(d.bill_to || ''), X, y); y += 8;
    rule();
    heading('PROJECTS', 18);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); doc.setTextColor(40, 40, 40);
    doc.text(`At the agreed prices of ${gbp(d.rate_long)} for Long Form and ${gbp(d.rate_short)} for Short Form.`, X, y); y += 14;
    const rows = inv.rows || [];
    doc.autoTable({
      startY: y, margin: { left: X, right: X, top: 56, bottom: 56 },
      head: [['Project', 'Code', 'Type', 'Date Upload', 'Amount']],
      body: rows.length ? rows.map((r) => [clean(r.title), clean(r.code) || '—', r.kind, dmy(r.date), gbp(r.amount)]) : [['No uploads this month.', '', '', '', '']],
      styles: { font: 'helvetica', fontSize: 9.5, cellPadding: { top: 6, bottom: 6, left: 7, right: 7 }, textColor: [25, 25, 25], lineColor: [188, 200, 222], lineWidth: 0.6, valign: 'middle' },
      headStyles: { fillColor: [102, 102, 102], textColor: 255, fontStyle: 'bold', halign: 'center' },
      columnStyles: { 1: { cellWidth: 74 }, 2: { cellWidth: 52 }, 3: { cellWidth: 74 }, 4: { cellWidth: 60, halign: 'right' } },
    });
    y = doc.lastAutoTable.finalY + 26;
    const longs = rows.filter((r) => r.kind === 'Long').length, shorts = rows.length - longs;
    need(70);
    kv('Total Long Forms', String(longs)); kv('Total Short Forms', String(shorts));
    y += 4; doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.text('TOTAL DUE: ' + gbp(inv.total), X, y); y += 6;
    rule();
    heading('PAYMENT DETAILS', 18);
    need(110);
    kv('Payment Method', d.payment_method); kv('Account Name', d.account_name); kv('Sort Code', d.sort_code); kv('Account Number', d.account_number); kv('Payment Reference', d.reference);
    if (d.note) { y += 18; need(20); doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.text(clean(d.note), X, y); }
    const pages = doc.getNumberOfPages();
    for (let i = 1; i <= pages; i++) {
      doc.setPage(i);
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(140, 140, 140);
      doc.text(`${clean(inv.number)}${pages > 1 ? ` · Page ${i} of ${pages}` : ''}`, W - X, H - 30, { align: 'right' });
      if (opts && opts.test) {
        try { doc.saveGraphicsState(); doc.setGState(new doc.GState({ opacity: 0.1 })); } catch (e) { /* older jsPDF */ }
        doc.setFont('helvetica', 'bold'); doc.setFontSize(96); doc.setTextColor(120, 120, 120);
        doc.text('PREVIEW', W / 2, H / 2 + 30, { align: 'center', angle: 35 });
        try { doc.restoreGraphicsState(); } catch (e) { /* ignore */ }
      }
    }
    return doc.output('blob');
  }

  // ------------------------------------------------------------------ settings
  async function viewSettings(main) {
    const tabs = [['workspace', 'Workspace and ' + chanWord(true).toLowerCase()], ['people', 'People'], ['roles', 'Roles and automations'], ['layout', 'Layout']].concat(S.access.app_owner ? [['workspaces', 'Workspaces']] : []);
    if (!tabs.some(([k]) => k === S.settingsTab)) S.settingsTab = 'workspace';
    main.innerHTML = topbar('Settings') + `<div class="seg" style="margin-bottom:16px;flex-wrap:wrap">${tabs.map(([k, l]) => `<button class="${S.settingsTab === k ? 'active' : ''}" data-st="${k}">${esc(l)}</button>`).join('')}</div><div id="set"></div>`;
    $$('[data-st]', main).forEach((b) => { b.onclick = () => { S.settingsTab = b.dataset.st; render(); }; });
    const box = $('#set', main);
    if (S.settingsTab === 'workspace') return settingsWorkspace(box);
    if (S.settingsTab === 'people') return settingsPeople(box);
    if (S.settingsTab === 'layout') return settingsLayout(box);
    if (S.settingsTab === 'roles') return settingsRoles(box);
    return settingsWorkspaces(box);
  }

  // ------------------------------------------------------------------ settings: job roles, task types, automations
  const VIDEO_TRIGGERS = [['stage', 'A video moves to a stage'], ['edit_approved', 'An edit is approved'], ['uploaded', 'A video goes live'],
    ['created', 'A video is added to the pipeline'], ['task_review', 'A task is submitted for review'], ['task_done', 'A task is done']];
  const CUSTOM_TRIGGERS = [['stage', 'An item moves to a stage'], ['created', 'An item is added'], ['task_review', 'A task is submitted for review'], ['task_done', 'A task is done']];
  const TRIGGERS = VIDEO_TRIGGERS.concat([['created', ''], ['stage', '']]);
  const triggers = () => isCustom() ? CUSTOM_TRIGGERS : VIDEO_TRIGGERS;
  const ACTIONS = [['create_task', 'Create a task'], ['notify', 'Notify someone'], ['move_stage', 'Move it to a stage']];
  const DISCORD_WS = 'a0000000-0000-4000-8000-000000000001';   // the workspace whose alerts go to Discord
  const notifyDiscord = (x) => x.discord != null ? !!x.discord : !x.to;   // old steps were Discord-only
  function notifyWho() {
    const people = Array.from(new Set(S.members.map((x) => x.user_id).concat((S.memberRoles || []).map((x) => x.user_id))));
    return (isCustom() ? [] : [['editor', 'The video\'s editor']])
      .concat([['assignee', 'The task\'s person'], ['managers', 'People who manage tasks'], ['admins', 'Workspace admins']])
      .concat((S.roles || []).map((r) => ['role:' + r.id, 'Everyone in the ' + r.name + ' role']))
      .concat(people.map((u) => ['user:' + u, name(u)]));
  }
  function describeNotify(x) {
    const opts = notifyWho();
    const who = (x.to || []).map((v) => { const o = opts.find((y) => y[0] === v); return o ? o[1].replace(/^The /, 'the ').replace(/^Everyone/, 'everyone').replace(/^People/, 'people').replace(/^Workspace/, 'workspace') : null; }).filter(Boolean);
    const parts = [];
    if (who.length) parts.push('notify ' + (who.length > 2 ? who.slice(0, -1).join(', ') + ' and ' + who[who.length - 1] : who.join(' and ')));
    if (notifyDiscord(x)) parts.push(who.length ? 'post to Discord' : 'send a Discord alert');
    return parts.join(' and ') || 'notify no one yet';
  }
  const stageOpts = () => [['@done', isCustom() ? 'Any finished stage' : 'Completed (ready to schedule)']].concat(stages().filter((s) => !stageOff(s)).map((s) => [s, stLabel(s)]));
  function describeAutomation(a) {
    const tg = a.trigger || {};
    let when = (triggers().find((x) => x[0] === tg.type) || [0, tg.type])[1];
    if (tg.type === 'stage') when = `${isCustom() ? 'An item' : 'A video'} reaches ${tg.stage === '@done' ? (isCustom() ? 'a finished stage' : 'Completed') : stLabel(tg.stage || '')}`;
    if (['task_review', 'task_done'].includes(tg.type) && tg.task_type_id) when = when.replace('A task', 'A ' + taskType(tg.task_type_id).name + ' task');
    const only = [tg.format && tg.format !== 'any' ? (isCustom() ? tg.format : tg.format + ' videos') : '', tg.channel_id ? chan(tg.channel_id).name : ''].filter(Boolean).join(', ');
    const then = (a.actions || []).map((x) => x.type === 'create_task' ? `create a ${taskType(x.task_type_id).name} task${x.assignee ? ' for ' + name(x.assignee) : (taskType(x.task_type_id).role_id ? ' for the ' + ((roleById(taskType(x.task_type_id).role_id) || {}).name || 'role') : '')}${x.due_days ? ', due in ' + x.due_days + ' day' + (x.due_days == 1 ? '' : 's') : ''}`
      : x.type === 'notify' ? describeNotify(x) : x.type === 'move_stage' ? 'move it to ' + (x.stage === '@done' ? 'Completed' : stLabel(x.stage)) : x.type).join(', then ');
    return `<b>When</b> ${esc(when)}${only ? ` <span class="faint">(${esc(only)})</span>` : ''} <b>→</b> ${esc(then || 'nothing yet')}`;
  }
  async function settingsRoles(box) {
    const autos = await db.list('automations', { eq: { workspace_id: S.ws.id }, order: [['sort', true], ['created_at', true]] }).catch(() => []);
    const roles = S.roles || [], types = S.taskTypes || [];
    box.innerHTML = `<div class="notice">Set up who does what in ${esc(S.ws.name)}. <b>Job roles</b> are what people do (like Thumbnail editor). <b>Task types</b> are the jobs a role does on a video. <b>Automations</b> make and hand out tasks for you.</div>
      <div class="panel"><div class="ph"><h3>Job roles</h3><button class="btn small" id="ro-add">${svg('plus')}<span>Add role</span></button></div>
        <div class="list">${roles.map((r) => `<div class="item" style="cursor:default"><span class="dot-sw" style="background:${esc(r.color)}"></span><div class="main"><div class="title">${esc(r.name)}</div><div class="sub">${roleMembers(r.id).map((u) => esc(name(u))).join(', ') || 'No one yet'}${r.description ? ' · ' + esc(r.description) : ''}</div></div><button class="btn small" data-ro="${r.id}">Edit</button></div>`).join('') || '<div class="faint small">No job roles yet.</div>'}</div></div>
      <div class="panel"><div class="ph"><h3>Task types</h3><button class="btn small" id="tt-add">${svg('plus')}<span>Add task type</span></button></div>
        <div class="list">${types.map((t) => `<div class="item" style="cursor:default"><span class="dot-sw" style="background:${esc(t.color)}"></span><div class="main"><div class="title">${esc(t.name)}</div><div class="sub">Done by ${t.role_id && roleById(t.role_id) ? esc(roleById(t.role_id).name) : 'anyone'} · ${t.needs_review ? 'reviewed before it\'s done' : 'no review'} · ${Number(t.pay_rate) ? money(t.pay_rate) + ' each' + (t.pay_rate_short != null ? ' (' + money(t.pay_rate_short) + ' on a Short)' : '') : 'not paid'}</div></div><button class="btn small" data-tt="${t.id}">Edit</button></div>`).join('') || '<div class="faint small">No task types yet.</div>'}</div></div>
      <div class="panel"><div class="ph"><h3>${svg('bolt')} Automations</h3><button class="btn small" id="au-add" ${types.length ? '' : 'disabled title="Add a task type first"'}>${svg('plus')}<span>Add automation</span></button></div>
        <div class="list">${autos.map((a) => `<div class="item auto-row ${a.enabled ? '' : 'off'}" style="cursor:default"><label class="switch" title="${a.enabled ? 'On' : 'Off'}"><input type="checkbox" data-au-on="${a.id}" ${a.enabled ? 'checked' : ''}><span></span></label><div class="main"><div class="title">${esc(a.name)}</div><div class="sub">${describeAutomation(a)}</div></div><button class="btn small" data-au="${a.id}">Edit</button></div>`).join('') || '<div class="faint small">No automations yet.</div>'}</div></div>`;
    $('#ro-add', box).onclick = () => editRole(null);
    $$('[data-ro]', box).forEach((b) => { b.onclick = () => editRole(roles.find((r) => r.id === b.dataset.ro)); });
    $('#tt-add', box).onclick = () => editTaskType(null);
    $$('[data-tt]', box).forEach((b) => { b.onclick = () => editTaskType(types.find((t) => t.id === b.dataset.tt)); });
    $('#au-add', box).onclick = () => editAutomation(null);
    $$('[data-au]', box).forEach((b) => { b.onclick = () => editAutomation(autos.find((a) => a.id === b.dataset.au)); });
    $$('[data-au-on]', box).forEach((c) => { c.onchange = async () => { try { await db.update('automations', { id: c.dataset.auOn }, { enabled: c.checked }); toast(c.checked ? 'Automation on' : 'Automation off', 'success'); render(); } catch (e) { fail(e); } }; });
  }
  const colorInput = (id, v) => `<input type="color" id="${id}" value="${esc(v)}" style="height:42px;width:100%;padding:4px;background:var(--surface-2);border:1px solid var(--border-strong);border-radius:10px">`;
  function editRole(r) {
    r = r || { name: '', color: '#f0b25e', description: '' };
    const people = Array.from(new Set((S.access.role === 'owner' ? [uid()] : []).concat(S.members.map((m) => m.user_id))));
    const inRole = r.id ? roleMembers(r.id) : [];
    const m = modal({ title: r.id ? 'Edit ' + r.name : 'Add a job role', narrow: true, focus: true,
      body: `<div class="row2"><label class="field"><span>Name</span><input type="text" id="ro-name" value="${esc(r.name)}" placeholder="Thumbnail editor"></label><label class="field"><span>Colour</span>${colorInput('ro-color', r.color)}</label></div>
        <label class="field"><span>What they do</span><input type="text" id="ro-desc" value="${esc(r.description || '')}" placeholder="Optional"></label>
        <div class="field"><span style="display:block;font-size:12px;font-weight:700;color:var(--muted);margin-bottom:6px">People in this role</span>${people.map((u) => `<label class="check" style="display:flex;margin-bottom:8px"><input type="checkbox" data-rp="${u}" ${inRole.includes(u) ? 'checked' : ''}> ${esc(name(u))}${u === uid() ? ' (you)' : ''}</label>`).join('') || '<div class="faint small">Invite people on the People tab first.</div>'}</div>
        <div class="faint small">Someone hired only for this should have the Contributor access level: they then only see their own tasks.</div>`,
      foot: `${r.id ? '<button class="btn danger" id="ro-del">Delete</button><span class="grow"></span>' : ''}<button class="btn primary" id="ro-save">Save</button>` });
    $('#ro-save', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const row = { name: $('#ro-name', m.root).value.trim(), color: $('#ro-color', m.root).value, description: $('#ro-desc', m.root).value.trim() || null };
      if (!row.name) { toast('Give the role a name.', 'warning'); return; }
      let id = r.id;
      if (id) await db.update('roles', { id }, row); else id = (await db.insert('roles', Object.assign({ workspace_id: S.ws.id, sort: (S.roles || []).length }, row))).id;
      const want = $$('[data-rp]', m.root).filter((c) => c.checked).map((c) => c.dataset.rp);
      for (const u of want.filter((u) => !inRole.includes(u))) await db.insert('member_roles', { role_id: id, user_id: u, workspace_id: S.ws.id });
      for (const u of inRole.filter((u) => !want.includes(u))) await db.remove('member_roles', { role_id: id, user_id: u });
      await loadAll(); renderNav(); toast('Saved', 'success'); m.close();
    });
    const del = $('#ro-del', m.root); if (del) del.onclick = async () => {
      if (!(await confirmBox('Delete ' + r.name + '?', 'People lose this role. Task types it was set on will be done by anyone. Existing tasks stay.', 'Delete', true))) return;
      try { await db.remove('roles', { id: r.id }); await loadAll(); renderNav(); m.close(); } catch (e) { fail(e); }
    };
  }
  function editTaskType(t) {
    t = t || { name: '', color: '#f0b25e', role_id: (S.roles || [])[0] ? S.roles[0].id : null, needs_review: true, pay_rate: 0, pay_rate_short: null, instructions: '' };
    const m = modal({ title: t.id ? 'Edit ' + t.name : 'Add a task type', narrow: true, focus: true,
      body: `<div class="row2"><label class="field"><span>Name</span><input type="text" id="tt-name" value="${esc(t.name)}" placeholder="Thumbnail"></label><label class="field"><span>Colour</span>${colorInput('tt-color', t.color)}</label></div>
        <label class="field"><span>Done by</span><select id="tt-role">${sel([['', 'Anyone (pick each time)']].concat((S.roles || []).map((r) => [r.id, r.name])), t.role_id || '')}</select></label>
        <label class="check" style="display:flex;margin:-4px 0 14px"><input type="checkbox" id="tt-review" ${t.needs_review ? 'checked' : ''}> Needs approval before it's done (like QC for edits)</label>
        <div class="row2"><label class="field"><span>Pay per task (£)</span><input type="number" step="0.01" min="0" id="tt-pay" value="${esc(t.pay_rate ?? 0)}"></label><label class="field"><span>On a Short (£, optional)</span><input type="number" step="0.01" min="0" id="tt-pays" value="${esc(t.pay_rate_short ?? '')}" placeholder="Same"></label></div>
        <label class="field"><span>Default instructions</span><textarea id="tt-ins" rows="3" placeholder="Shown on every new task of this type">${esc(t.instructions || '')}</textarea></label>
        <div class="faint small">Leave pay at 0 if it isn't paid (for example while you do it yourself). Paid task types get their own view in Payments.</div>`,
      foot: `${t.id ? '<button class="btn danger" id="tt-del">Delete</button><span class="grow"></span>' : ''}<button class="btn primary" id="tt-save">Save</button>` });
    $('#tt-save', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const ps = $('#tt-pays', m.root).value;
      const row = { name: $('#tt-name', m.root).value.trim(), color: $('#tt-color', m.root).value, role_id: $('#tt-role', m.root).value || null, needs_review: $('#tt-review', m.root).checked,
        pay_rate: Number($('#tt-pay', m.root).value || 0), pay_rate_short: ps === '' ? null : Number(ps), instructions: $('#tt-ins', m.root).value.trim() || null };
      if (!row.name) { toast('Give the task type a name.', 'warning'); return; }
      if (t.id) await db.update('task_types', { id: t.id }, row); else await db.insert('task_types', Object.assign({ workspace_id: S.ws.id, sort: (S.taskTypes || []).length }, row));
      await loadAll(); renderNav(); toast('Saved', 'success'); m.close();
    });
    const del = $('#tt-del', m.root); if (del) del.onclick = async () => {
      if (!(await confirmBox('Delete ' + t.name + '?', 'Existing tasks of this type stay, without a type. Automations that make it will stop making it.', 'Delete', true))) return;
      try { await db.remove('task_types', { id: t.id }); await loadAll(); renderNav(); m.close(); } catch (e) { fail(e); }
    };
  }
  function editAutomation(a) {
    const types = S.taskTypes || [];
    a = a ? JSON.parse(JSON.stringify(a)) : { name: '', enabled: true, trigger: { type: 'stage', stage: '@done', format: 'any' }, actions: [{ type: 'create_task', task_type_id: types[0] && types[0].id, due_days: 2 }] };
    const people = Array.from(new Set((S.access.role === 'owner' ? [uid()] : []).concat(S.members.map((x) => x.user_id), (S.memberRoles || []).map((x) => x.user_id))));
    const m = modal({ title: a.id ? 'Edit automation' : 'New automation', wide: true, body: '',
      foot: `${a.id ? '<button class="btn danger" id="au-del">Delete</button><span class="grow"></span>' : ''}<button class="btn" data-c>Cancel</button><button class="btn primary" id="au-save">Save</button>` });
    const draw = () => {
      const tg = a.trigger;
      m.body.innerHTML = `<label class="field"><span>Name</span><input type="text" id="au-name" value="${esc(a.name)}" placeholder="e.g. Thumbnail when a video is completed"></label>
        <div class="auto-box"><div class="auto-h">${svg('bolt')} When</div>
          <div class="row2"><label class="field"><span>This happens</span><select id="au-trig">${sel(triggers(), tg.type)}</select></label>
          ${tg.type === 'stage' ? `<label class="field"><span>Stage</span><select id="au-stage">${sel(stageOpts(), tg.stage || '@done')}</select></label>` : ['task_review', 'task_done'].includes(tg.type) ? `<label class="field"><span>Task type</span><select id="au-ttype">${sel([['', 'Any task']].concat(types.map((x) => [x.id, x.name])), tg.task_type_id || '')}</select></label>` : '<div></div>'}</div>
          <div class="row2"><label class="field"><span>Only for</span><select id="au-format">${sel(isCustom() ? [['any', 'Any type']].concat(itemTypes().map((t) => [t.name, t.name + ' only'])) : [['any', 'Videos and Shorts'], ['Long', 'Long videos only'], ['Short', 'Shorts only']], tg.format || 'any')}</select></label>
          <label class="field"><span>${esc(chanWord())}</span><select id="au-chan">${sel([['', 'Any ' + chanWord().toLowerCase()]].concat(S.channels.map((c) => [c.id, c.name])), tg.channel_id || '')}</select></label></div></div>
        <div class="auto-box"><div class="auto-h">Then</div>
          ${a.actions.map((x, i) => `<div class="auto-act"><div class="row2"><label class="field"><span>Do this</span><select data-at="${i}">${sel(ACTIONS, x.type)}</select></label>
            ${x.type === 'create_task' ? `<label class="field"><span>Task type</span><select data-att="${i}">${sel(types.map((y) => [y.id, y.name]), x.task_type_id || '')}</select></label>` : x.type === 'move_stage' ? `<label class="field"><span>Stage</span><select data-ast="${i}">${sel(stages().map((y) => [y, stLabel(y)]), x.stage || stages()[0])}</select></label>` : '<div></div>'}</div>
            ${x.type === 'create_task' ? `<div class="row2"><label class="field"><span>Give it to</span><select data-aw="${i}">${sel([['', taskType(x.task_type_id).role_id ? 'Someone in the ' + ((roleById(taskType(x.task_type_id).role_id) || {}).name || 'role') + ' role' : 'No one (pick later)']].concat(people.map((u) => [u, name(u)])), x.assignee || '')}</select></label>
              <label class="field"><span>Due</span><select data-ad="${i}">${sel([['', 'No due date'], ['0', 'The same day'], ['1', 'Next day'], ['2', 'In 2 days'], ['3', 'In 3 days'], ['5', 'In 5 days'], ['7', 'In a week']], x.due_days == null ? '' : String(x.due_days))}</select></label></div>
              <div class="faint small" style="margin:-6px 0 8px">Only one task of this type is made per video. With a role, it goes to whoever in that role has the fewest open tasks.</div>` : ''}
            ${x.type === 'notify' ? `<label class="field"><span>Message</span><input type="text" data-am="${i}" value="${esc(x.message || '')}" placeholder="e.g. Time to make the thumbnail"></label>
              <div class="field"><span>Send it to</span><div class="who-picks">${notifyWho().map(([v, l]) => `<label class="check"><input type="checkbox" data-anw="${i}" value="${esc(v)}" ${(x.to || []).includes(v) ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('')}</div></div>
              ${S.ws.id === DISCORD_WS ? `<label class="check" style="margin:2px 0 10px"><input type="checkbox" data-adc="${i}" ${notifyDiscord(x) ? 'checked' : ''}><span>Also post it to the Discord alerts channel</span></label>` : ''}
              <div class="faint small" style="margin:-2px 0 8px">They get it in the bell, and as a push if they've turned that on, with the ${esc(itemWord().toLowerCase())}'s code and title.</div>` : ''}
            ${a.actions.length > 1 ? `<button class="btn small ghost danger" data-ax="${i}">Remove this step</button>` : ''}</div>`).join('')}
          <button class="btn small" id="au-more">${svg('plus')}<span>Add another step</span></button></div>
        <div class="faint small">Preview: ${describeAutomation(a)}</div>`;
      const grab = () => {
        a.name = $('#au-name', m.body).value;
        a.trigger = { type: $('#au-trig', m.body).value, format: $('#au-format', m.body).value, channel_id: $('#au-chan', m.body).value || null };
        const st = $('#au-stage', m.body); if (st && a.trigger.type === 'stage') a.trigger.stage = st.value;
        const tt = $('#au-ttype', m.body); if (tt) a.trigger.task_type_id = tt.value || null;
        a.actions = a.actions.map((x, i) => {
          const y = { type: $(`[data-at="${i}"]`, m.body).value };
          if (y.type === 'create_task') { const t1 = $(`[data-att="${i}"]`, m.body); y.task_type_id = t1 ? t1.value : (types[0] && types[0].id); const w = $(`[data-aw="${i}"]`, m.body); if (w && w.value) y.assignee = w.value; const d = $(`[data-ad="${i}"]`, m.body); if (d && d.value !== '') y.due_days = Number(d.value); }
          if (y.type === 'notify') {
            const mm = $(`[data-am="${i}"]`, m.body); y.message = mm ? mm.value : '';
            y.to = $$(`[data-anw="${i}"]`, m.body).filter((c) => c.checked).map((c) => c.value);
            const dc = $(`[data-adc="${i}"]`, m.body); y.discord = dc ? dc.checked : false;
          }
          if (y.type === 'move_stage') { const s2 = $(`[data-ast="${i}"]`, m.body); y.stage = s2 ? s2.value : 'Ready to Upload'; }
          return y;
        });
      };
      $$('select, input[type=checkbox]', m.body).forEach((x) => { x.onchange = () => { grab(); draw(); }; });
      $('#au-more', m.body).onclick = () => { grab(); a.actions.push({ type: 'notify', message: '', to: [], discord: false }); draw(); };
      $$('[data-ax]', m.body).forEach((x) => { x.onclick = () => { grab(); a.actions.splice(+x.dataset.ax, 1); draw(); }; });
      m.grab = grab;
    };
    draw();
    $('[data-c]', m.root).onclick = m.close;
    $('#au-save', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      m.grab();
      if (!a.name.trim()) a.name = 'Automation';
      if (a.actions.some((x) => x.type === 'create_task' && !x.task_type_id)) { toast('Pick a task type.', 'warning'); return; }
      if (a.actions.some((x) => x.type === 'notify' && !(x.to || []).length && !x.discord)) { toast('Pick who gets the notification.', 'warning'); return; }
      const row = { name: a.name.trim(), enabled: a.enabled !== false, trigger: a.trigger, actions: a.actions };
      if (a.id) await db.update('automations', { id: a.id }, row); else await db.insert('automations', Object.assign({ workspace_id: S.ws.id }, row));
      toast('Automation saved', 'success'); m.close();
    });
    const del = $('#au-del', m.root); if (del) del.onclick = async () => {
      if (!(await confirmBox('Delete this automation?', 'Tasks it already made stay.', 'Delete', true))) return;
      try { await db.remove('automations', { id: a.id }); m.close(); } catch (e2) { fail(e2); }
    };
  }

  // What this workspace is set up for: which tabs it has and what things are called, and the idea template.
  const LAYOUT_TABS = [['ideation', 'Ideation'], ['pipeline', 'Pipeline'], ['editing', 'Editing'], ['myedits', 'My edits'], ['schedule', 'Scheduler'], ['payments', 'Payments'], ['archive', 'Archive'], ['finoggin', 'Finoggin']];
  const PIPE_GROUPS = [['record', 'Ready to record'], ['production', 'In production'], ['done', 'Completed']];
  function settingsLayout(box) {
    const lay = JSON.parse(JSON.stringify(L()));
    let tpl = JSON.parse(JSON.stringify(briefTpl()));
    const colors = Object.assign({}, DEFAULT_TYPE_COLORS, wsSet().type_colors || {});
    const others = S.workspaces.filter((w) => w.id !== S.ws.id);
    const cu = isCustom();
    const deep = (x) => JSON.parse(JSON.stringify(x || []));
    let ctypes = deep(wsSet().types).map((t) => Object.assign(t, { orig: t.name }));
    let cols = deep(pipeSetup().columns);
    let stgs = deep(pipeSetup().stages).map((x) => Object.assign(x, { orig: x.name }));
    let tags = deep(wsTags()).map((t) => Object.assign(t, { orig: t.name }));
    const row = (inner, i, list, key) => `<div class="tpl-row ly-row">${inner}<button class="btn icon ghost" data-up="${key}|${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">${svg('up')}</button><button class="btn icon ghost" data-dn="${key}|${i}" ${i === list.length - 1 ? 'disabled' : ''} aria-label="Move down">${svg('down')}</button><button class="btn icon ghost" data-rm="${key}|${i}" aria-label="Remove">${svg('x')}</button></div>`;
    const draw = () => {
      const tabs = lay.tabs || {};
      box.innerHTML = `<div class="notice">Set this workspace up for what it's used for. Anything left blank keeps its usual name. Changes apply to everyone in ${esc(S.ws.name)}.</div>
      ${others.length ? `<div class="panel"><h3>Start from another workspace</h3><div class="toolbar" style="margin:0"><select id="ly-from">${sel(others.map((w) => [w.id, w.name]), others[0].id)}</select><button class="btn" id="ly-copy">Copy its layout</button><span class="faint small">Copies tabs, names and the idea template. Nothing is saved until you press Save.</span></div></div>` : ''}
      ${cu ? `<div class="panel"><h3>Names</h3><div class="row2"><label class="field"><span>What one piece of work is called</span><input type="text" id="ly-item" value="${esc(lay.item_label || '')}" placeholder="Item"></label>
        <label class="field"><span>What the groups are called</span><input type="text" id="ly-group" value="${esc(lay.group_label || '')}" placeholder="Group (e.g. Client, Project, Area)"></label></div></div>` : ''}
      <div class="panel"><h3>Tabs</h3><div class="ly-grid">${LAYOUT_TABS.filter(([k]) => !cu || !['editing', 'myedits', 'finoggin'].includes(k)).map(([k, d]) => `<label class="check"><input type="checkbox" data-tab-on="${k}" ${!(tabs[k] && tabs[k].on === false) ? 'checked' : ''}></label><input type="text" data-tab-label="${k}" value="${esc((tabs[k] && tabs[k].label) || '')}" placeholder="${esc(d)}" aria-label="${esc(d)} tab name">`).join('')}</div>
        <div class="faint small" style="margin-top:8px">Untick a tab to hide it in this workspace. Settings is always there for admins. Some tabs also depend on the person's role.</div></div>
      ${cu ? `
      <div class="panel"><h3>Types</h3><div class="faint small" style="margin:-6px 0 12px">The kinds of work in this workspace, each with its colour on cards and in the calendar.</div>
        <div class="tpl">${ctypes.map((t, i) => row(`<input type="text" data-cy="${i}" value="${esc(t.name)}" placeholder="Type name" aria-label="Type name"><input type="color" data-cyc="${i}" value="${esc(t.color)}" aria-label="Colour" class="ly-color">`, i, ctypes, 'cy')).join('')}</div>
        <button class="btn small" id="cy-add" style="margin-top:10px">${svg('plus')}<span>Add type</span></button></div>
      <div class="panel"><h3>Board columns</h3><div class="faint small" style="margin:-6px 0 12px">The columns on the board. Tick "finished" for columns where the work counts as done (this sets the finished date and triggers "finished" automations).</div>
        <div class="tpl">${cols.map((c, i) => row(`<input type="text" data-cl="${i}" value="${esc(c.label)}" placeholder="Column name" aria-label="Column name"><label class="check small" style="white-space:nowrap"><input type="checkbox" data-cd="${i}" ${c.done ? 'checked' : ''}> Finished</label>`, i, cols, 'cl')).join('')}</div>
        <button class="btn small" id="cl-add" style="margin-top:10px">${svg('plus')}<span>Add column</span></button></div>
      <div class="panel"><h3>Stages</h3><div class="faint small" style="margin:-6px 0 12px">The steps work goes through. Each stage sits in a column; a card shows its stage as a tag. Dropping a card on a column puts it in that column's first stage.</div>
        <div class="tpl">${stgs.map((x, i) => row(`<input type="text" data-sg="${i}" value="${esc(x.name)}" placeholder="Stage name" aria-label="Stage name"><select data-sgc="${i}" aria-label="Column">${sel(cols.map((c) => [c.key, c.label || '(unnamed column)']), x.column)}</select>`, i, stgs, 'sg')).join('')}</div>
        <button class="btn small" id="sg-add" style="margin-top:10px">${svg('plus')}<span>Add stage</span></button></div>` : `
      <div class="panel"><h3>Content type colours</h3><div class="ly-types">${Object.keys(colors).map((t) => `<label class="ly-type"><input type="color" data-tcol="${esc(t)}" value="${esc(colors[t])}" aria-label="${esc(t)} colour"><span class="chip lg tchip" style="--tc:${esc(colors[t])}">${esc(t)}</span></label>`).join('')}</div>
        <div class="faint small" style="margin-top:8px">Used for the type tags on cards and for each block in the scheduler.</div></div>
      <div class="panel"><h3>Ideation columns</h3><div class="ly-cols">${IDEA_COLS.map(([k, d]) => `<input type="text" data-icol="${k}" value="${esc((lay.idea_cols || {})[k] || '')}" placeholder="${esc(d)}" aria-label="${esc(d)}">`).join('')}</div></div>
      <div class="panel"><h3>Pipeline columns</h3><div class="ly-cols">${PIPE_GROUPS.map(([k, d]) => `<input type="text" data-grp="${k}" value="${esc((lay.groups || {})[k] || '')}" placeholder="${esc(d)}" aria-label="${esc(d)}">`).join('')}</div></div>
      <div class="panel"><h3>Stages</h3><div class="ly-grid">${VIDEO_STAGES.map((st) => `${OPTIONAL_STAGES.includes(st) ? `<label class="check" title="Use this stage"><input type="checkbox" data-stg-on="${esc(st)}" ${!(lay.hidden_stages || []).includes(st) ? 'checked' : ''}></label>` : '<span class="check faint" title="Always used">•</span>'}<input type="text" data-stg="${esc(st)}" value="${esc((lay.stages || {})[st] || '')}" placeholder="${esc(st)}" aria-label="${esc(st)}">`).join('')}</div>
        <div class="faint small" style="margin-top:8px">Rename any stage. Stages with a tick box can be switched off if this workspace doesn't use them; the others drive handovers and reviews, so they always stay.</div></div>`}
      <div class="panel"><h3>Tags</h3><div class="faint small" style="margin:-6px 0 12px">Labels you can put on any ${esc(itemWord().toLowerCase())} and filter the board by.</div>
        <div class="tpl">${tags.map((t, i) => row(`<input type="text" data-tg="${i}" value="${esc(t.name)}" placeholder="Tag name" aria-label="Tag name"><input type="color" data-tgc="${i}" value="${esc(t.color)}" aria-label="Colour" class="ly-color">`, i, tags, 'tg')).join('')}${tags.length ? '' : '<div class="faint small">No tags yet.</div>'}</div>
        <button class="btn small" id="tg-add" style="margin-top:10px">${svg('plus')}<span>Add tag</span></button></div>
      <div class="panel"><h3>Idea template</h3><div class="faint small" style="margin:-6px 0 12px">The fields every idea and project brief has in this workspace. Removing a field doesn't delete what's already written in it.</div>
        <div class="tpl">${tpl.map((f, i) => `<div class="tpl-row"><input type="text" data-tl="${i}" value="${esc(f.label)}" placeholder="Field name" aria-label="Field name"><select data-tt="${i}" aria-label="Field type">${sel(FIELD_TYPES, f.type || 'long')}</select>
          <button class="btn icon ghost" data-tu="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">${svg('up')}</button><button class="btn icon ghost" data-td="${i}" ${i === tpl.length - 1 ? 'disabled' : ''} aria-label="Move down">${svg('down')}</button><button class="btn icon ghost" data-tx="${i}" aria-label="Remove field">${svg('x')}</button>${f.type === 'select' ? `<input type="text" data-to="${i}" value="${esc(f.options || '')}" placeholder="Choices, separated by commas" class="tpl-opts" aria-label="Dropdown choices">` : ''}</div>`).join('')}</div>
        <div class="toolbar" style="margin:10px 0 0"><button class="btn small" id="tpl-add">${svg('plus')}<span>Add field</span></button><button class="btn small ghost" id="tpl-reset">Back to the default fields</button></div></div>
      <div class="actions"><button class="btn primary" id="ly-save">Save layout</button><button class="btn ghost" id="ly-default">Reset everything to the main layout</button></div>`;
      const grab = () => {
        const t = {};
        $$('[data-tab-on]', box).forEach((c) => { const k = c.dataset.tabOn; const lbl = $(`[data-tab-label="${k}"]`, box).value.trim(); t[k] = Object.assign({}, c.checked ? {} : { on: false }, lbl ? { label: lbl } : {}); if (!Object.keys(t[k]).length) delete t[k]; });
        lay.tabs = t;
        const map = (attr) => Object.fromEntries($$(`[${attr}]`, box).map((i) => [i.getAttribute(attr), i.value.trim()]).filter(([, v]) => v));
        lay.idea_cols = map('data-icol'); lay.groups = map('data-grp'); lay.stages = map('data-stg');
        lay.hidden_stages = $$('[data-stg-on]', box).filter((c) => !c.checked).map((c) => c.dataset.stgOn);
        $$('[data-tcol]', box).forEach((i) => { colors[i.dataset.tcol] = i.value; });
        if (cu) {
          lay.item_label = ($('#ly-item', box).value || '').trim() || undefined; lay.group_label = ($('#ly-group', box).value || '').trim() || undefined;
          ctypes = ctypes.map((t, i) => Object.assign(t, { name: $(`[data-cy="${i}"]`, box).value.trim(), color: $(`[data-cyc="${i}"]`, box).value }));
          cols = cols.map((c, i) => Object.assign(c, { label: $(`[data-cl="${i}"]`, box).value.trim(), done: $(`[data-cd="${i}"]`, box).checked }));
          stgs = stgs.map((x, i) => Object.assign(x, { name: $(`[data-sg="${i}"]`, box).value.trim(), column: $(`[data-sgc="${i}"]`, box).value }));
        }
        tags = tags.map((t, i) => Object.assign(t, { name: $(`[data-tg="${i}"]`, box).value.trim(), color: $(`[data-tgc="${i}"]`, box).value }));
        tpl = tpl.map((f, i) => { const o = $(`[data-to="${i}"]`, box); return Object.assign({}, f, { label: $(`[data-tl="${i}"]`, box).value.trim(), type: $(`[data-tt="${i}"]`, box).value }, o ? { options: o.value } : {}); });
      };
      const redraw = () => { grab(); draw(); };
      $$('[data-tcol]', box).forEach((i) => { i.oninput = () => i.nextElementSibling.style.setProperty('--tc', i.value); });
      $$('select[data-tt]', box).forEach((x) => { x.onchange = () => { grab(); draw(); }; });
      const lists = { cy: () => ctypes, cl: () => cols, sg: () => stgs, tg: () => tags };
      const setL = (k, v) => { if (k === 'cy') ctypes = v; if (k === 'cl') cols = v; if (k === 'sg') stgs = v; if (k === 'tg') tags = v; };
      $$('[data-up],[data-dn],[data-rm]', box).forEach((b) => { b.onclick = () => {
        grab(); const [k, si] = (b.dataset.up || b.dataset.dn || b.dataset.rm).split('|'); const i = +si; const l = lists[k]().slice();
        if (b.dataset.up) [l[i - 1], l[i]] = [l[i], l[i - 1]]; else if (b.dataset.dn) [l[i + 1], l[i]] = [l[i], l[i + 1]]; else l.splice(i, 1);
        setL(k, l); draw(); }; });
      const palette = ['#8b7cf6', '#4fcfa8', '#f2836f', '#f0b25e', '#72c6e8', '#f07aa9', '#bdb4ff', '#6fd3a0'];
      const add = (id, fn) => { const x = $(id, box); if (x) x.onclick = () => { grab(); fn(); draw(); const ins = $$('.tpl input[type=text]', x.closest('.panel')); if (ins.length) ins[ins.length - 1].focus(); }; };
      add('#cy-add', () => ctypes.push({ name: '', color: palette[ctypes.length % palette.length] }));
      add('#cl-add', () => { let k = 'col' + (cols.length + 1); while (cols.some((c) => c.key === k)) k += 'x'; cols.push({ key: k, label: '', done: false }); });
      add('#sg-add', () => stgs.push({ name: '', column: (cols.find((c) => !c.done) || cols[0] || {}).key }));
      add('#tg-add', () => tags.push({ name: '', color: palette[tags.length % palette.length] }));
      $$('[data-tu]', box).forEach((b) => { b.onclick = () => { grab(); const i = +b.dataset.tu; [tpl[i - 1], tpl[i]] = [tpl[i], tpl[i - 1]]; draw(); }; });
      $$('[data-td]', box).forEach((b) => { b.onclick = () => { grab(); const i = +b.dataset.td; [tpl[i + 1], tpl[i]] = [tpl[i], tpl[i + 1]]; draw(); }; });
      $$('[data-tx]', box).forEach((b) => { b.onclick = () => { grab(); tpl.splice(+b.dataset.tx, 1); draw(); }; });
      $('#tpl-add', box).onclick = () => { grab(); tpl.push({ key: '', label: '', type: 'long' }); draw(); const ins = $$('[data-tl]', box); ins[ins.length - 1].focus(); };
      $('#tpl-reset', box).onclick = () => { grab(); tpl = JSON.parse(JSON.stringify(DEFAULT_BRIEF)); draw(); };
      const cp = $('#ly-copy', box); if (cp) cp.onclick = () => {
        const w = S.workspaces.find((x) => x.id === $('#ly-from', box).value); const ws = (w && w.settings) || {};
        Object.keys(lay).forEach((k) => delete lay[k]); Object.assign(lay, JSON.parse(JSON.stringify(ws.layout || {})));
        tpl = JSON.parse(JSON.stringify(Array.isArray(ws.brief_template) && ws.brief_template.length ? ws.brief_template : DEFAULT_BRIEF));
        Object.assign(colors, DEFAULT_TYPE_COLORS, ws.type_colors || {});
        draw(); toast('Copied from ' + w.name + '. Press Save to keep it.', 'success');
      };
      $('#ly-default', box).onclick = async () => {
        if (!(await confirmBox('Reset the layout?', 'All tabs come back with their usual names, and the idea template goes back to Idea, Draft package, Recording notes and Inspiration.', 'Reset'))) return;
        try { await saveWsSettings({ layout: {}, brief_template: null, type_colors: null }); if (cu) { toast('Types, columns and stages were kept.', 'success'); } toast('Layout reset', 'success'); renderNav(); render(); } catch (e) { fail(e); }
      };
      $('#ly-save', box).onclick = (e) => busy(e.currentTarget, async () => {
        grab();
        const used = new Set();
        const slug = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'field';
        const clean = tpl.filter((f) => f.label).map((f) => {
          let key = f.key || slug(f.label); let n = 2; const base = key;
          while (used.has(key)) key = base + '_' + n++;
          used.add(key); return Object.assign({ key, label: f.label, type: f.type || 'long' }, f.type === 'select' ? { options: f.options || '' } : {});
        });
        if (!clean.length) { toast('Keep at least one field in the idea template.', 'warning'); return; }
        const dupe = (arr) => arr.find((x, i) => arr.indexOf(x) !== i);
        const tg2 = tags.filter((t) => t.name);
        if (dupe(tg2.map((t) => t.name))) { toast('Two tags have the same name.', 'warning'); return; }
        const patch = { layout: lay, brief_template: clean, type_colors: colors, tags: tg2.map((t) => ({ name: t.name, color: t.color })) };
        const moves = [];   // [what, from, to] to apply to existing items after saving
        tags.forEach((t) => { if (t.orig && t.orig !== t.name) moves.push(['tag', t.orig, t.name]); });
        (wsTags() || []).forEach((t) => { if (!tags.some((x) => x.orig === t.name)) moves.push(['tag', t.name, '']); });
        if (cu) {
          const ty = ctypes.filter((t) => t.name), co = cols.filter((c) => c.label), st = stgs.filter((x) => x.name && co.some((c) => c.key === x.column));
          if (!ty.length) { toast('Keep at least one type.', 'warning'); return; }
          if (!co.length || !st.length) { toast('Keep at least one column with a stage in it.', 'warning'); return; }
          if (dupe(ty.map((t) => t.name)) || dupe(st.map((x) => x.name))) { toast('Two types or stages have the same name.', 'warning'); return; }
          const empty = co.filter((c) => !st.some((x) => x.column === c.key));
          if (empty.length) { toast(`"${empty[0].label}" has no stage in it. Add one or remove the column.`, 'warning'); return; }
          Object.assign(patch, { types: ty.map((t) => ({ name: t.name, color: t.color })), pipeline: { columns: co.map((c) => ({ key: c.key, label: c.label, done: !!c.done })), stages: st.map((x) => ({ name: x.name, column: x.column })) } });
          ty.forEach((t) => { if (t.orig && t.orig !== t.name) moves.push(['type', t.orig, t.name]); });
          (wsSet().types || []).forEach((t) => { if (!ty.some((x) => x.orig === t.name)) moves.push(['type', t.name, ty[0].name]); });
          st.forEach((x) => { if (x.orig && x.orig !== x.name) moves.push(['stage', x.orig, x.name]); });
          (pipeSetup().stages || []).forEach((x) => { if (!st.some((y) => y.orig === x.name)) { const same = st.find((y) => y.column === x.column); moves.push(['stage', x.name, (same || st[0]).name]); } });
          const gone = moves.filter((mv) => mv[0] !== 'tag' && S.projects.some((p) => (mv[0] === 'stage' ? p.stage : p.format) === mv[1]) && !(mv[0] === 'stage' ? st : ty).some((y) => y.orig === mv[1]));
          if (gone.length && !(await confirmBox('Move items?', gone.map((g) => `Items in "${g[1]}" will move to "${g[2]}".`).join(' '), 'Save'))) return;
        }
        await saveWsSettings(patch);
        for (const [what, from, to] of moves) await db.rpc('rename_in_workspace', { p_ws: S.ws.id, p_what: what, p_from: from, p_to: to });
        if (moves.length) await loadWork();
        toast('Layout saved', 'success'); renderNav(); render();
      });
    };
    draw();
  }
  function settingsWorkspace(box) {
    box.innerHTML = `<div class="panel"><h3>Workspace</h3><div class="row2"><label class="field"><span>Name</span><input type="text" id="w-name" value="${esc(S.ws.name)}"></label>
      <label class="field"><span>Approvals needed to move an idea to Preparation</span><select id="w-need">${sel([1, 2, 3, 4].map((n) => [n, n + ' approval' + (n > 1 ? 's' : '')]), S.ws.approvals_needed)}</select></label></div><button class="btn" id="w-save">Save</button></div>
      <div class="topbar" style="margin:22px 0 10px"><h1 style="font-size:17px">${esc(chanWord(true))}</h1><button class="btn primary" id="c-add">${svg('plus')}<span>Add ${esc(chanWord().toLowerCase())}</span></button></div>
      <div class="list">${S.channels.map((c) => `<div class="item" style="cursor:default"><span class="dot-sw" style="background:${esc(c.color)}"></span><div class="main"><div class="title">${esc(c.name)} <span class="muted small">· prefix ${esc(c.prefix)}</span></div><div class="sub">Default editor: ${c.default_editor ? esc(name(c.default_editor)) : 'none'} · ${c.extras && c.extras.drive_folder_id ? 'Drive folder set' : 'no Drive folder'}${c.extras && c.extras.youtube ? ' · YouTube ' + esc(c.extras.youtube) : ''}${c.extras && c.extras.uploads_tracker ? ' · uploads tracker' : ''}</div></div><button class="btn small" data-ch="${c.id}">Edit</button></div>`).join('') || '<div class="empty">No channels yet.</div>'}</div>
      ${isCustom() ? `<div class="faint small" style="margin-top:10px">Each ${esc(itemWord().toLowerCase())} belongs to a ${esc(chanWord().toLowerCase())} and gets a code from its prefix (like ${esc((S.channels[0] || {}).prefix || 'T')}-001).</div>` : '<div class="faint small" style="margin-top:10px">Ideas sent to the pipeline get the channel\'s default editor as their planned editor. It\'s handed over when the video is marked ready to edit.</div>'}`;
    $('#w-save', box).onclick = (e) => busy(e.currentTarget, async () => {
      const rows = await db.update('workspaces', { id: S.ws.id }, { name: $('#w-name', box).value.trim() || S.ws.name, approvals_needed: Number($('#w-need', box).value) });
      Object.assign(S.ws, rows[0] || {}); $('#ws-select').innerHTML = S.workspaces.map((w) => `<option value="${esc(w.id)}" ${w.id === S.ws.id ? 'selected' : ''}>${esc(w.name)}</option>`).join(''); toast('Saved', 'success');
    });
    $('#c-add', box).onclick = () => editChannel(null);
    $$('[data-ch]', box).forEach((b) => { b.onclick = () => editChannel(S.channels.find((c) => c.id === b.dataset.ch)); });
  }
  // "@name", a channel link or a UC… id → what the background job looks up.
  const ytHandle = (v) => { v = String(v || '').trim(); if (!v) return null; const m = v.match(/youtube\.com\/(?:channel\/(UC[\w-]+)|(@[\w.-]+))/); if (m) return m[1] || m[2]; return /^UC[\w-]{20,}$/.test(v) ? v : (v.startsWith('@') ? v : '@' + v); };
  function editChannel(c) {
    c = c || { name: '', prefix: '', color: '#9b8ef7', extras: {} };
    const m = modal({ title: c.id ? 'Edit ' + c.name : 'Add ' + chanWord().toLowerCase(), narrow: true,
      body: `<label class="field"><span>Name</span><input type="text" id="ch-name" value="${esc(c.name)}"></label>
        <div class="row2"><label class="field"><span>Project code prefix</span><input type="text" id="ch-prefix" value="${esc(c.prefix)}" placeholder="J"></label><label class="field"><span>Colour</span><input type="color" id="ch-color" value="${esc(c.color)}" style="height:42px;width:100%;padding:4px;background:var(--surface-2);border:1px solid var(--border-strong);border-radius:10px"></label></div>
        <div ${isCustom() ? 'hidden' : ''}><label class="field"><span>Default editor</span><select id="ch-editor">${sel(memberOptions(null, 'No default'), c.default_editor || '')}</select></label>
        <label class="field"><span>Drive folder for this ${esc(chanWord().toLowerCase())}'s ${isCustom() ? 'items' : 'projects'} (optional)</span><input type="text" id="ch-drive" value="${esc(c.extras && c.extras.drive_folder_id ? 'https://drive.google.com/drive/folders/' + c.extras.drive_folder_id : '')}" placeholder="Paste the Drive folder link"></label>
        <div class="faint small" style="margin:-8px 0 14px">New ${isCustom() ? 'items get a folder' : 'projects get a folder'} in here automatically${isCustom() ? '' : ', with Footage, Assets, QC and Completed inside'}.</div>
        <label class="field"><span>YouTube channel</span><input type="text" id="ch-yt" value="${esc((c.extras && c.extras.youtube) || '')}" placeholder="@handle or channel link"></label>
        <div class="faint small" style="margin:-8px 0 14px">Scheduled videos are marked as uploaded when they go live here, matched by title and date.</div>
        <label class="check"><input type="checkbox" id="ch-up" ${c.extras && c.extras.uploads_tracker ? 'checked' : ''}> Uploads tracker (Finoggin-style)</label></div>`,
      foot: '<button class="btn primary" id="ch-save">Save</button>' });
    $('#ch-save', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const row = { name: $('#ch-name', m.root).value.trim(), prefix: $('#ch-prefix', m.root).value.trim().toUpperCase(), color: $('#ch-color', m.root).value,
        default_editor: $('#ch-editor', m.root).value || null, extras: Object.assign({}, c.extras || {}, { uploads_tracker: $('#ch-up', m.root).checked, drive_folder_id: driveId($('#ch-drive', m.root).value), youtube: ytHandle($('#ch-yt', m.root).value) }) };
      if ((c.extras || {}).youtube !== row.extras.youtube) { delete row.extras.youtube_uploads; delete row.extras.youtube_channel_id; }
      if (!row.name || !row.prefix) { toast(`Give the ${chanWord().toLowerCase()} a name and a code prefix.`, 'warning'); return; }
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
    box.innerHTML = `<div class="panel scroll-x" style="padding:0"><table class="table"><thead><tr><th>Person</th><th>Access</th><th>Job roles</th><th>Channels</th><th></th></tr></thead><tbody>
      ${S.access.role === 'owner' ? `<tr><td>${who(uid())}<div class="faint small">${esc(S.me.email)}</div></td><td><span class="chip st-pending">Owner</span></td><td>${userRoles(uid()).map((r) => `<span class="chip lg tchip" style="--tc:${esc(r.color)}">${esc(r.name)}</span>`).join(' ') || '<span class="faint small">—</span>'}</td><td>All</td><td class="faint small">You can see every workspace</td></tr>` : ''}
      ${S.members.map((mb) => `<tr><td>${who(mb.user_id)}<div class="faint small">${esc((prof(mb.user_id) || {}).email || '')}</div></td>
        <td><div class="acc-cell"><select data-role="${mb.user_id}" style="width:auto" ${mb.user_id === uid() ? 'disabled' : ''}>${sel(ACCESS_LEVELS.map((r) => [r, ROLE_LABEL[r]]), mb.role)}</select>
          ${mb.role === 'admin' ? '' : (() => { const n = Object.keys(permChanges(mb)).length; return `<button class="btn small ${n ? 'acc-custom' : 'ghost'}" data-perm="${mb.user_id}" ${mb.user_id === uid() ? 'disabled' : ''}>${n ? `${svg('edit')}<span>${n} change${n === 1 ? '' : 's'}</span>` : `${svg('settings')}<span>Adjust</span>`}</button>`; })()}</div></td>
        <td>${userRoles(mb.user_id).map((r) => `<span class="chip lg tchip" style="--tc:${esc(r.color)}">${esc(r.name)}</span>`).join(' ') || '<span class="faint small">—</span>'}</td>
        <td><button class="btn small" data-chs="${mb.user_id}">${esc(chanNames(mb.channel_ids))}</button></td>
        <td>${mb.user_id === uid() ? '' : `<button class="btn small ghost danger" data-rm="${mb.user_id}">Remove</button>`}</td></tr>`).join('')}
      </tbody></table></div>
      ${invites.length ? `<div class="section-label">Invited, not signed in yet</div><div class="list">${invites.map((iv) => `<div class="item" style="cursor:default"><div class="main"><div class="title">${esc(iv.email)}</div><div class="sub">${esc(ROLE_LABEL[iv.role])} · ${esc(chanNames(iv.channel_ids))}</div></div><button class="btn small ghost danger" data-unv="${iv.id}">Cancel invite</button></div>`).join('')}</div>` : ''}
      <div class="panel" style="margin-top:16px"><h3>Invite someone</h3><div class="row2"><label class="field"><span>Google account email</span><input type="email" id="iv-email" placeholder="name@gmail.com"></label>
        <label class="field"><span>Role</span><select id="iv-role">${sel([['editor', 'Editor'], ['contributor', 'Contributor'], ['production_manager', 'Production manager'], ['member', 'Member'], ['admin', 'Admin']], 'editor')}</select></label></div>
        <div class="field"><span style="display:block;font-size:12px;font-weight:700;color:var(--muted);margin-bottom:6px">Channels</span><label class="check" style="margin-right:14px"><input type="checkbox" id="iv-all" checked> All channels</label>${S.channels.map((c) => `<label class="check" style="margin-right:14px"><input type="checkbox" data-ivc="${c.id}"> ${esc(c.name)}</label>`).join('')}</div>
        <button class="btn primary" id="iv-go">Send invite</button><div class="faint small" style="margin-top:8px">They get access the first time they sign in with this Google account.</div></div>
      <div class="faint small" style="margin:12px 0 4px">Job roles (like Thumbnail editor) are set in Settings → Roles and automations.</div>
      <div class="panel"><h3>What each access level can do</h3><div class="meta-list"><div><span>Admin</span><span class="small" style="text-align:right">Everything in this workspace, including people and settings</span></div><div><span>Production manager</span><span class="small" style="text-align:right">Ideas, approvals, pipelines, assigning editors and reviewing edits</span></div><div><span>Editor</span><span class="small" style="text-align:right">Only their own edits, once they're ready to edit, and their own tasks</span></div><div><span>Contributor</span><span class="small" style="text-align:right">Only the tasks given to them (for example thumbnails) and the videos those tasks are for</span></div><div><span>Member</span><span class="small" style="text-align:right">Create and approve ideas, see projects</span></div></div></div>`;
    $$('[data-role]', box).forEach((s) => { s.onchange = async () => { try { await db.update('workspace_members', { workspace_id: S.ws.id, user_id: s.dataset.role }, { role: s.value }); await loadAll(); toast('Role updated', 'success'); } catch (e) { fail(e); } }; });
    $$('[data-perm]', box).forEach((b) => { b.onclick = () => editPermissions(S.members.find((x) => x.user_id === b.dataset.perm)); });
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
  // ------------------------------------------------------------------ permissions: a preset, adjusted per person
  // Mirrors the defaults in the database's can() function.
  const ROLE_PERMS = {
    production_manager: ['ideas_view', 'ideas_create', 'ideas_approve', 'ideas_move', 'projects_view', 'projects_edit', 'editing_manage', 'review', 'schedule_view', 'schedule_edit', 'payments_view', 'tasks_manage', 'my_tasks'],
    member: ['ideas_view', 'ideas_create', 'ideas_approve', 'projects_view', 'schedule_view', 'my_tasks'],
    editor: ['my_edits', 'my_tasks'],
    contributor: ['my_tasks'],
  };
  const PERM_GROUPS = [
    ['Ideation', [['ideas_view', 'See ideas'], ['ideas_create', 'Add ideas'], ['ideas_approve', 'Approve ideas'], ['ideas_move', 'Move ideas between columns']]],
    ['Pipeline and Archive', [['projects_view', 'See every video in the pipeline'], ['projects_edit', 'Edit videos, move them and send ideas to the pipeline']]],
    ['Editing', [['editing_manage', 'Assign editors'], ['review', 'Review edits and ask for adjustments']]],
    ['Tasks', [['tasks_manage', 'Give out and review tasks'], ['my_tasks', 'Can be given tasks']]],
    ['Scheduler', [['schedule_view', 'See the schedule'], ['schedule_edit', 'Schedule videos and mark them uploaded']]],
    ['Payments', [['payments_view', 'See payments'], ['payments_edit', 'Finalise payments and change rates']]],
    ['Finoggin', [['finoggin_view', 'See the Finoggin tracker'], ['finoggin_edit', 'Edit it, mark months paid and make invoices']]],
  ];
  const PERM_NEEDS = { ideas_create: 'ideas_view', ideas_approve: 'ideas_view', ideas_move: 'ideas_view', projects_edit: 'projects_view', schedule_edit: 'schedule_view', payments_edit: 'payments_view', finoggin_edit: 'finoggin_view' };
  const presetHas = (role, k) => role === 'admin' || (ROLE_PERMS[role] || []).includes(k);
  // Only the switches that differ from the person's preset (stale overrides that match it are ignored).
  function permChanges(mb) {
    const o = mb.permissions || {}; const out = {};
    PERM_GROUPS.forEach(([, items]) => items.forEach(([k]) => { if (k in o && !!o[k] !== presetHas(mb.role, k)) out[k] = !!o[k]; }));
    return out;
  }
  function editPermissions(mb) {
    let role = mb.role; let state = {};
    const groups = () => PERM_GROUPS.filter(([g]) => !(isCustom() && (g === 'Editing' || g === 'Finoggin')));
    const fill = (useSaved) => { const ch = useSaved ? permChanges(mb) : {}; groups().forEach(([, items]) => items.forEach(([k]) => { state[k] = k in ch ? ch[k] : presetHas(role, k); })); };
    fill(true);
    const m = modal({ title: 'Access for ' + name(mb.user_id), body: '', foot: '<button class="btn ghost" id="pm-reset">Reset to preset</button><span class="grow"></span><button class="btn" data-c>Cancel</button><button class="btn primary" id="pm-save">Save</button>' });
    const draw = () => {
      const admin = role === 'admin';
      const changed = groups().reduce((n, [, items]) => n + items.filter(([k]) => state[k] !== presetHas(role, k)).length, 0);
      m.body.innerHTML = `<label class="field"><span>Preset</span><select id="pm-role">${sel(ACCESS_LEVELS.map((r) => [r, ROLE_LABEL[r]]), role)}</select></label>
        <p class="faint small" style="margin:-6px 0 14px">${admin ? 'Admins can do everything in this workspace, including people and settings.' : `Start from a preset, then switch things on or off just for ${esc(name(mb.user_id))}. ${changed ? `<b class="pm-count">${changed} change${changed === 1 ? '' : 's'} from ${esc(ROLE_LABEL[role])}</b>` : 'Matches the preset.'}`}</p>
        <div class="perm-groups ${admin ? 'off' : ''}">${groups().map(([g, items]) => `<div class="perm-group"><div class="perm-h">${esc(g)}</div>${items.map(([k, l]) => {
          const diff = state[k] !== presetHas(role, k);
          return `<label class="perm-row ${diff ? 'chg' : ''}"><span class="pl">${esc(l)}${diff ? `<span class="pm-tag">${state[k] ? 'Added' : 'Removed'}</span>` : ''}</span><input type="checkbox" class="switch" data-pk="${k}" ${state[k] || admin ? 'checked' : ''} ${admin ? 'disabled' : ''}></label>`;
        }).join('')}</div>`).join('')}</div>
        ${!admin ? '<p class="faint small" style="margin:12px 0 0">Which channels they see is set with the Channels button. Editors and contributors always see their own edits and tasks.</p>' : ''}`;
      $('#pm-role', m.body).onchange = (e) => { role = e.target.value; fill(false); draw(); };
      $$('[data-pk]', m.body).forEach((c) => { c.onchange = () => {
        const k = c.dataset.pk; state[k] = c.checked;
        if (c.checked && PERM_NEEDS[k]) state[PERM_NEEDS[k]] = true;   // editing something needs seeing it
        if (!c.checked) Object.keys(PERM_NEEDS).forEach((x) => { if (PERM_NEEDS[x] === k) state[x] = false; });
        draw();
      }; });
      $('#pm-reset', m.root).disabled = admin || !changed;
    };
    draw();
    $('[data-c]', m.root).onclick = m.close;
    $('#pm-reset', m.root).onclick = () => { fill(false); draw(); };
    $('#pm-save', m.root).onclick = (e) => busy(e.currentTarget, async () => {
      const perms = {};
      if (role !== 'admin') groups().forEach(([, items]) => items.forEach(([k]) => { if (state[k] !== presetHas(role, k)) perms[k] = state[k]; }));
      // keep any switches for tabs hidden in this workspace type
      const keep = Object.fromEntries(Object.entries(mb.permissions || {}).filter(([k]) => !groups().some(([, items]) => items.some(([x]) => x === k))));
      await db.update('workspace_members', { workspace_id: S.ws.id, user_id: mb.user_id }, { role, permissions: role === 'admin' ? {} : Object.assign(keep, perms) });
      await loadAll(); toast('Access saved for ' + name(mb.user_id), 'success'); m.close();
    });
  }
  async function settingsWorkspaces(box) {
    const all = await reloadWorkspaces();
    box.innerHTML = `<div class="list">${all.map((w) => `<div class="item" style="cursor:default"><div class="main"><div class="title">${esc(w.name)}</div><div class="sub">${w.id === S.ws.id ? 'You\'re in this one' : 'You can open it as the app owner'}</div></div>${w.id === S.ws.id ? '' : `<button class="btn small" data-ow="${w.id}">Open</button>`}<button class="btn small ghost danger" data-dw="${w.id}">${svg('trash')}<span>Delete</span></button></div>`).join('')}</div>
      <div class="panel" style="margin-top:16px"><h3>New workspace</h3><div class="row2"><label class="field"><span>Name</span><input type="text" id="nw-name" placeholder="Production work"></label><label class="field"><span>Admin's Google email</span><input type="email" id="nw-admin" placeholder="name@gmail.com"></label></div>
        <label class="field"><span>Start with</span><select id="nw-layout">${sel([['video', 'Video production (the GlitchGrid setup)'], ['editing', 'Editing team (pipeline, editing and tasks; no ideation)'], ['blank', 'Blank board (your own types, columns and stages)']].concat(all.map((w) => ['copy:' + w.id, 'A copy of ' + w.name + '\'s setup'])), 'video')}</select></label>
        <button class="btn primary" id="nw-go">Create workspace</button><div class="faint small" style="margin-top:8px">The admin runs it: they add their own channels and people. You can change its tabs and idea template in Settings → Layout once you open it, and you can always open it to help.</div></div>`;
    $$('[data-ow]', box).forEach((b) => { b.onclick = () => openWorkspace(b.dataset.ow); });
    $$('[data-dw]', box).forEach((b) => { b.onclick = () => deleteWorkspace(all.find((w) => w.id === b.dataset.dw)); });
    $('#nw-go', box).onclick = (e) => busy(e.currentTarget, async () => {
      const n = $('#nw-name', box).value.trim(); if (!n) { toast('Give the workspace a name.', 'warning'); return; }
      const em = $('#nw-admin', box).value.trim() || null;
      const newId = await db.rpc('create_workspace', { p_name: n, p_admin_email: em });
      await reloadWorkspaces();
      const pick = $('#nw-layout', box).value;
      if (newId) await applyTemplate(newId, n, pick);
      $('#ws-select').innerHTML = S.workspaces.map((w) => `<option value="${esc(w.id)}" ${w.id === S.ws.id ? 'selected' : ''}>${esc(w.name)}</option>`).join('');
      toast('Workspace created', 'success'); render();
    });
  }
  // Set a new workspace up from a starting point.
  async function applyTemplate(wsId, wsName, pick) {
    let settings = null;
    if (pick === 'editing') settings = { layout: { tabs: { ideation: { on: false }, finoggin: { on: false } } } };
    if (pick === 'blank') settings = { kind: 'custom',
      types: [{ name: 'Task', color: '#8b7cf6' }],
      pipeline: { columns: [{ key: 'todo', label: 'To do', done: false }, { key: 'doing', label: 'Doing', done: false }, { key: 'done', label: 'Done', done: true }],
        stages: [{ name: 'To do', column: 'todo' }, { name: 'In progress', column: 'doing' }, { name: 'Review', column: 'doing' }, { name: 'Done', column: 'done' }] },
      tags: [], layout: { item_label: 'Task', group_label: 'Project', tabs: { ideation: { on: false }, pipeline: { label: 'Board' }, schedule: { label: 'Calendar' } } },
      brief_template: [{ key: 'details', label: 'Details', type: 'long' }, { key: 'links', label: 'Links', type: 'long' }] };
    if (pick.startsWith('copy:')) {
      const from = S.workspaces.find((w) => w.id === pick.slice(5)); const fs = (from && from.settings) || {};
      settings = { layout: fs.layout || {}, brief_template: fs.brief_template || null, type_colors: fs.type_colors || null, tags: fs.tags || [] };
      if (fs.kind === 'custom') Object.assign(settings, { kind: 'custom', types: fs.types, pipeline: fs.pipeline });
    }
    if (settings) await saveWsSettings(settings, wsId);
    if (pick === 'blank' || (settings && settings.kind === 'custom')) {
      const prefix = (wsName.match(/\b[A-Za-z0-9]/g) || ['T']).join('').slice(0, 3).toUpperCase() || 'T';
      await db.insert('channels', { workspace_id: wsId, name: 'General', prefix, color: '#8b7cf6' }).catch((e) => console.warn(e));
    }
  }
  function deleteWorkspace(w) {
    if (!w || !S.access.app_owner) return;
    const m = modal({ title: 'Delete ' + w.name + '?', narrow: true, focus: true,
      body: `<p style="margin-top:0">This permanently deletes the <b>${esc(w.name)}</b> workspace: its channels, ideas, projects, payments, Finoggin data, uploaded images and PDFs, and who's in it. It can't be undone.</p>
        <p class="muted small">Drive folders, YouTube and Google Sheets aren't touched. People in it keep their GlitchGrid sign-in and any other workspaces.</p>
        <label class="field"><span>Type the workspace name to confirm</span><input type="text" id="dw-name" autocomplete="off" placeholder="${esc(w.name)}"></label>`,
      foot: '<button class="btn" data-c>Cancel</button><button class="btn danger" id="dw-go" disabled>Delete workspace</button>' });
    const inp = $('#dw-name', m.root); const go = $('#dw-go', m.root);
    inp.oninput = () => { go.disabled = inp.value.trim() !== w.name.trim(); };
    $('[data-c]', m.root).onclick = m.close;
    go.onclick = (e) => busy(e.currentTarget, async () => {
      if (inp.value.trim() !== w.name.trim()) return;
      try { const files = await listFiles(w.id); if (files.length) await removeFiles(files); } catch (er) { console.warn('files', er); }
      await db.remove('workspaces', { id: w.id });
      await reloadWorkspaces();
      m.root.remove(); S.modalOpen = false;
      toast(w.name + ' deleted', 'success');
      if (!S.workspaces.length) { location.reload(); return; }
      if (w.id === S.ws.id) { localStorage.removeItem('gg.ws'); await openWorkspace(S.workspaces[0].id); }
      else { $('#ws-select').innerHTML = S.workspaces.map((x) => `<option value="${esc(x.id)}" ${x.id === S.ws.id ? 'selected' : ''}>${esc(x.name)}</option>`).join(''); render(); }
    });
  }

  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const c = $$('.overlay [data-close]').pop(); if (c) c.click(); } });
  boot();
})();
