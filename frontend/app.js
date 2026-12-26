// Wishfolio single-page app: plain JavaScript, no framework.
//
// Paths:  /             welcome (signed out) or your lists
//         /signin       email-code sign-in
//         /list/<id>    a list: the owner view or the buyer view, whichever the API returns
//         /join/<code>  a share link: signs you in if needed, then adds the list to "Shopping for"

import { createAuth } from './auth.js';

const config = window.APP_CONFIG ?? {};
const auth = createAuth({ apiUrl: config.apiUrl, region: config.region });
const $main = document.getElementById('main');
const $nav = document.getElementById('topnav');
const $dialog = document.getElementById('dialog');
const $toast = document.getElementById('toast');

let me = null; // { profile, lists } once signed in
let listCache = null; // the list page's last API response

let shownIds = []; // gifts the filters leave showing (Select all picks only these)
let filterOpen = false; // the filter panel under the funnel button
let selecting = false;          // choosing gifts for a bulk change (owners)
const selected = new Set();     // ids of the chosen gifts

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => (n == null ? '' : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: n % 1 ? 2 : 0 }));
const longDate = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '');
const joinNames = (names) => (names.length <= 2 ? names.join(' & ') : `${names.slice(0, -1).join(', ')} & ${names.at(-1)}`);
const ownerNames = (list) => joinNames(list.owners.map((o) => o.name || (o.email ?? '').split('@')[0] || 'someone'));
const TINTS = ['#B5473A', '#2F6A8F', '#C08A1E', '#8C3B6E', '#3E7D5E', '#6E5A9E', '#B0603A', '#356F7A'];
const tint = (id) => TINTS[[...String(id)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % TINTS.length];
const CATEGORY_SUGGESTIONS = ['Books', 'Clothing', 'Electronics', 'Experiences', 'Games', 'Gift cards', 'Home', 'Kitchen', 'Movies', 'Music', 'Outdoors', 'Sports', 'Tools', 'Toys'];
const DETAIL_LABELS = ['Favorite color', 'Shirt size', 'Pant size', 'Shoe size', 'Dress size', 'Ring size', 'Hat size', 'Glove size', 'Favorite store', 'Favorite restaurant', 'Hobbies', 'Allergies', 'Please no'];
const OCCASIONS = ['Birthday', 'Wedding', 'Baby shower', 'Bridal shower', 'Christmas', 'Graduation', 'Anniversary', 'Housewarming'];

const ICON = {
  close: '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  // A box with an arrow coming out of its right side (move to another list).
  moveOut: '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="M9.5 4.5V3.25c0-.7-.55-1.25-1.25-1.25h-5.5C2.05 2 1.5 2.55 1.5 3.25v9.5c0 .7.55 1.25 1.25 1.25h5.5c.7 0 1.25-.55 1.25-1.25V11.5M6 8h8.5M11.75 5.25 14.5 8l-2.75 2.75" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  funnel: '<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16"><path d="M2 3h12l-4.6 5.4v4.1L6.6 14V8.4L2 3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>',
  mail: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>',
  gift: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5"/></svg>',
  plus: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  more: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  chevron: '<svg class="chevron" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  trash: '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  pencil: '<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  trashBtn: '<svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true"><path d="M2.5 4h11M6.5 4V2.75c0-.4.3-.75.75-.75h1.5c.4 0 .75.35.75.75V4M4 4l.6 9.1c.05.5.45.9 1 .9h4.8c.55 0 .95-.4 1-.9L12 4M6.75 6.75v4.5M9.25 6.75v4.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  // The standard share icon (same as Vehicle Maintenance, Home Maintenance Info, Occasions Address Book): a box with an arrow coming up out of it.
  shareDots: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 1.75v8.5M5.25 4.5 8 1.75l2.75 2.75M5.5 6.5H4.25c-.7 0-1.25.55-1.25 1.25v5.5c0 .7.55 1.25 1.25 1.25h7.5c.7 0 1.25-.55 1.25-1.25v-5.5c0-.7-.55-1.25-1.25-1.25H10.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  star: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7Z"/></svg>',
  share: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>',
};

// The profile photo in a circle, or initials when there's no photo (same as the other apps).
function initials(p, email) {
  const fromName = String(p?.name ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('');
  return (fromName || (email || '?')[0]).toUpperCase();
}
// An uploaded photo wins; otherwise the person's Gravatar, and initials if they have none
// (Gravatar answers "not found", the picture removes itself and the initials show).
function avatarHtml(p, email, size) {
  const letters = `<span class="avatar avatar-initials" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px" aria-hidden="true">${esc(initials(p, email))}</span>`;
  if (p?.avatarUrl) return `<img class="avatar" src="${esc(p.avatarUrl)}" alt="" width="${size}" height="${size}">`;
  if (p?.gravatarUrl) {
    return `<span class="avatar-stack" style="width:${size}px;height:${size}px">${letters}<img class="avatar" src="${esc(p.gravatarUrl)}" alt="" width="${size}" height="${size}" referrerpolicy="no-referrer" onerror="this.remove()"></span>`;
  }
  return letters;
}

function toast(message, { error = false } = {}) {
  $toast.textContent = message;
  $toast.classList.toggle('error', error);
  $toast.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { $toast.hidden = true; }, error ? 6000 : 3000);
}

function navigate(path, { replace = false } = {}) {
  if (replace) history.replaceState(null, '', path); else history.pushState(null, '', path);
  render();
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-nav]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  navigate(a.getAttribute('href'));
});
window.addEventListener('popstate', () => render());

// Any click outside an open menu (or Escape) closes it.
function closeMenus() {
  document.querySelectorAll('.menu').forEach((m) => { m.hidden = true; });
  document.querySelectorAll('[aria-haspopup="menu"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
}
document.addEventListener('click', closeMenus);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenus(); });
// The filter panel closes on a click outside it or on Escape.
function closeFilterPanel() {
  if (!filterOpen) return;
  filterOpen = false;
  if (listCache && location.pathname.startsWith('/list/')) renderList(listCache);
}
document.addEventListener('click', (e) => { if (filterOpen && !e.target.closest?.('.filter-wrap, dialog')) closeFilterPanel(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && filterOpen && !document.querySelector('dialog[open]')) closeFilterPanel(); });

// ---------- API ----------
async function api(method, path, body, retried = false) {
  const session = await auth.getSession();
  if (!session) { navigate('/signin', { replace: true }); throw new Error('Please sign in'); }
  let res;
  try {
    res = await fetch(`${config.apiUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${session.idToken}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("Can't reach Wishfolio. Check your connection and try again.");
  }
  if (res.status === 204) return null;
  const json = await res.json().catch(() => ({}));
  if (res.status === 401) {
    // The ID token was stale: get a fresh one with the 90-day refresh token and try once more.
    // Only if Cognito refuses the refresh token itself does this device sign out.
    if (!retried) {
      let fresh = null;
      try { fresh = await auth.refreshNow(); } catch { throw new Error("Can't reach Wishfolio. Check your connection and try again."); }
      if (fresh) return api(method, path, body, true);
    }
    navigate('/signin', { replace: true });
    throw new Error(json.error || 'Please sign in again');
  }
  if (!res.ok) {
    const err = new Error(json.error || 'Something went wrong. Please try again.');
    err.status = res.status;
    err.code = json.code;
    throw err;
  }
  return json;
}

// ---------- dialogs (always the app's own, never the browser's) ----------
function openDialog(html, bind) {
  return new Promise((resolve) => {
    $dialog.innerHTML = `<div class="dlg">${html}</div>`;
    const close = (value) => {
      $dialog.removeEventListener('cancel', onCancel);
      if ($dialog.open) $dialog.close();
      resolve(value);
    };
    const onCancel = (e) => { e.preventDefault(); close(undefined); };
    $dialog.addEventListener('cancel', onCancel);
    $dialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => close(undefined)));
    bind?.($dialog, close);
    $dialog.showModal();
    $dialog.querySelector('[autofocus]')?.focus();
  });
}

function confirmDialog({ title, message, confirmLabel = 'OK', danger = false }) {
  return openDialog(`
    <h2 id="dialog-title">${esc(title)}</h2>
    ${message ? `<p>${esc(message)}</p>` : ''}
    <div class="actions">
      <button type="button" class="btn btn-line" data-close>Cancel</button>
      <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-dark'}" data-ok autofocus>${esc(confirmLabel)}</button>
    </div>`, (d, close) => d.querySelector('[data-ok]').addEventListener('click', () => close(true)));
}

// A form in a dialog: `submit(values)` runs on Save; throwing shows the error and keeps it open.
function formDialog(html, submit, bind) {
  return openDialog(html, (d, close) => {
    const form = d.querySelector('form');
    const errorEl = d.querySelector('.form-error');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      errorEl.hidden = true;
      try {
        close(await submit(Object.fromEntries(new FormData(form)), d) ?? true);
      } catch (err) {
        errorEl.textContent = err.message;
        errorEl.hidden = false;
      } finally {
        btn.disabled = false;
      }
    });
    bind?.(d, close);
  });
}

// ---------- header ----------
function renderNav() {
  const session = auth.current();
  if (!session) {
    $nav.innerHTML = `<a href="/help.html" class="nav-text">Help</a>
      <a href="/signin" data-nav class="btn btn-gold btn-small">Sign in</a>`;
    return;
  }
  const email = me?.profile.email ?? session.user.email;
  $nav.innerHTML = `
    <a href="/" data-nav class="nav-text" ${location.pathname === '/' ? 'aria-current="page"' : ''}>My lists</a>
    <div class="account">
      <button type="button" class="user-chip" aria-haspopup="menu" aria-expanded="false">
        ${avatarHtml(me?.profile, email, 32)}
        <span class="user-text">${me?.profile?.name ? `<span class="user-name">${esc(me.profile.name)}</span>` : ''}<span class="user-email">${esc(email)}</span></span>
        ${ICON.chevron}
      </button>
      <div class="menu" role="menu" hidden>
        <button type="button" role="menuitem" data-act="settings">Settings</button>
        <a role="menuitem" href="/help.html" target="_blank" rel="noopener">Help</a>
        <hr>
        <button type="button" role="menuitem" data-act="signout">Sign out</button>
      </div>
    </div>`;
  const btn = $nav.querySelector('.user-chip');
  const menu = $nav.querySelector('.menu');
  const toggle = (open) => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', (e) => { e.stopPropagation(); const open = menu.hidden; closeMenus(); toggle(open); });
  menu.querySelector('[data-act=settings]').addEventListener('click', () => { toggle(false); settingsDialog(); });
  menu.querySelector('[data-act=signout]').addEventListener('click', async () => {
    toggle(false);
    me = null;
    await auth.signOut();
    navigate('/', { replace: true });
  });
}

// ---------- signed out ----------
function renderWelcome() {
  $main.innerHTML = `
    <section class="welcome">
      <div>
        <h1>The right gift, every time.</h1>
        <p>Share your list with family and friends. They can see what's been reserved, so nobody buys the same gift twice. You never see who bought what.</p>
        <a href="/signin" data-nav class="btn btn-gold">Get started</a>
      </div>
      <div class="welcome-art" aria-hidden="true">
        ${['#B5473A', '#2F6A8F', '#C08A1E', '#8C3B6E'].map((c) => `<div style="background:${c}">${ICON.gift}</div>`).join('')}
      </div>
    </section>`;
}

function renderSignIn({ joining = false } = {}) {
  const step = auth.pendingEmail() ? 'code' : 'email';
  $main.innerHTML = step === 'email' ? `
    <section class="auth-card">
      <h1>${joining ? 'Sign in to see the list' : 'Sign in'}</h1>
      <form id="email-form" novalidate>
        <div class="field">
          <label for="email">Email address</label>
          <input id="email" name="email" type="email" autocomplete="email" inputmode="email" required autofocus>
        </div>
        <p class="form-error" hidden></p>
        <button type="submit" class="btn btn-dark" style="width:100%">Continue</button>
      </form>
      <div class="auth-links"><a href="/help.html" class="linkish">Help</a></div>
    </section>` : `
    <section class="auth-card">
      <h1>Check your email</h1>
      <p class="sub">Code sent to <b>${esc(auth.pendingEmail())}</b></p>
      <form id="code-form" novalidate>
        <div class="field">
          <label for="code">Code</label>
          <input id="code" name="code" class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="8" required autofocus>
        </div>
        <p class="form-error" hidden></p>
        <button type="submit" class="btn btn-dark" style="width:100%">Sign in</button>
      </form>
      <div class="auth-links">
        <button type="button" class="linkish" id="resend">Send a new code</button>
        <button type="button" class="linkish" id="other-email">Use a different email</button>
      </div>
    </section>`;
  $main.querySelector('[autofocus]')?.focus();
  const form = $main.querySelector('form');
  const errorEl = form.querySelector('.form-error');
  const fail = (err) => { errorEl.textContent = err.message; errorEl.hidden = false; };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    errorEl.hidden = true;
    try {
      if (step === 'email') {
        await auth.sendCode(form.email.value);
        renderSignIn({ joining });
      } else {
        await auth.verifyCode(form.code.value); // SIGNED_IN event takes it from here
      }
    } catch (err) {
      if (err.code === 'NeedsSecondCode') { renderSignIn({ joining }); toast(err.message); } else fail(err);
    } finally {
      btn.disabled = false;
    }
  });
  $main.querySelector('#resend')?.addEventListener('click', async () => {
    try { await auth.resend(); toast('New code sent'); } catch (err) { fail(err); }
  });
  $main.querySelector('#other-email')?.addEventListener('click', () => { auth.cancel(); renderSignIn({ joining }); });
}

// First sign-in: a name, so buyers' reservations and owners' lists show who they are.
function renderNamePrompt() {
  $main.innerHTML = `
    <section class="auth-card">
      <h1>What's your name?</h1>
      <form id="name-form" novalidate>
        <div class="field">
          <label for="name">Your name</label>
          <input id="name" name="name" autocomplete="name" maxlength="80" required autofocus>
        </div>
        <p class="form-error" hidden></p>
        <button type="submit" class="btn btn-dark" style="width:100%">Continue</button>
      </form>
    </section>`;
  $main.querySelector('#name').focus();
  const form = $main.querySelector('form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = form.querySelector('.form-error');
    try {
      const { profile } = await api('PUT', '/me', { name: form.name.value });
      me.profile = profile;
      render();
    } catch (err) { errorEl.textContent = err.message; errorEl.hidden = false; }
  });
}

// ---------- home ----------
function listCard(l) {
  const bits = [l.occasion, longDate(l.eventDate)].filter(Boolean).join(' · ');
  const who = l.role === 'buyer' ? `For ${joinNames(l.ownerNames)}` : bits;
  return `<a class="list-card" href="/list/${esc(l.id)}" data-nav>
    ${!l.photoUrl ? `<div class="band" style="background:${tint(l.id)}">${ICON.gift}</div>`
    : l.photoFrame?.mode === 'fill' ? `<div class="band has-photo">${framedImg(l.photoUrl, l.photoFrame, 'loading="lazy"')}</div>`
      : `<div class="band whole-photo"><img src="${esc(l.photoUrl)}" alt="" loading="lazy"></div>`}
    <div class="body">
      <h3>${esc(l.title)}</h3>
      <span class="meta">${esc(who)}</span>
      ${l.role === 'buyer' && bits ? `<span class="meta">${esc(bits)}</span>` : ''}
    </div>
  </a>`;
}

function renderHome() {
  const santas = me.lists.filter((l) => l.kind === 'santa');
  const mine = me.lists.filter((l) => l.role === 'owner' && l.kind !== 'santa');
  const shopping = me.lists.filter((l) => l.role === 'buyer');
  $main.innerHTML = `
    <div class="section-head"><h2>My lists</h2></div>
    <div class="list-grid">
      ${mine.map(listCard).join('')}
      <button type="button" class="new-card" id="new-list">${ICON.plus}New list</button>
    </div>
    ${shopping.length ? `<div class="section-head"><h2>Shopping for</h2></div><div class="list-grid">${shopping.map(listCard).join('')}</div>` : ''}
    <div class="section-head"><h2>Secret Santa</h2></div>
    <div class="list-grid">
      ${santas.map(santaCard).join('')}
      <button type="button" class="new-card" id="new-santa">${ICON.plus}New Secret Santa</button>
    </div>`;
  $main.querySelector('#new-santa').addEventListener('click', async () => {
    const created = await santaDialog();
    if (created) navigate(`/list/${created.list.id}`);
  });
  $main.querySelector('#new-list').addEventListener('click', async () => {
    const created = await listDialog();
    if (created) navigate(`/list/${created.list.id}`);
  });
}

// ---------- list dialogs ----------
// A list photo shown with its framing: centered on (x%, y%) and zoomed. Used by the banner,
// the list cards and the framing editor, so all three match.
const DEFAULT_FRAME = { mode: 'whole', x: 50, y: 50, zoom: 1 };
function frameStyle(f) {
  const { x, y, zoom } = { ...DEFAULT_FRAME, ...(f ?? {}) };
  return `object-position:${x}% ${y}%;transform:scale(${zoom});transform-origin:${x}% ${y}%`;
}
function framedImg(url, frame, extra = '') {
  return `<img src="${esc(url)}" alt="" style="${frameStyle(frame)}" ${extra}>`;
}

function detailRow(dt) {
  return `<div class="detail-row">
    <input data-label name="detailLabel" list="detail-labels" maxlength="60" placeholder="Label" aria-label="Label" value="${esc(dt.label)}">
    <input data-value name="detailValue" maxlength="300" placeholder="Value" aria-label="Value" value="${esc(dt.value)}">
    <button type="button" class="btn btn-line icon-only del-btn" data-remove-detail title="Remove detail" aria-label="Remove detail">${ICON.trashBtn}</button>
  </div>`;
}

function listDialog(existing) {
  const l = existing ?? {};
  let pending = null; // a photo chosen for a new list, uploaded once the list exists
  let latest = null;  // the list after a photo change, so the page can redraw on Cancel too
  let frame = { ...DEFAULT_FRAME, ...(l.photoFrame ?? {}) };
  const photoBox = (url) => {
    const fill = frame.mode === 'fill';
    const preview = !url ? `<div class="frame-edit empty">${ICON.gift}</div>`
      : fill ? `<div class="frame-edit" data-frame>${framedImg(url, frame, 'draggable="false"')}</div>`
        : `<img class="frame-whole" src="${esc(url)}" alt="">`;
    return `
      ${url ? `<div class="seg" role="group" aria-label="Banner">
        <button type="button" data-mode="whole" aria-pressed="${!fill}">Whole photo</button>
        <button type="button" data-mode="fill" aria-pressed="${fill}">Fill banner</button>
      </div>` : ''}
      ${preview}
      <div class="photo-controls">
        ${url && fill ? `<label class="zoom">Zoom <input type="range" min="1" max="4" step="0.01" value="${frame.zoom}" data-zoom></label>` : ''}
        <label class="btn btn-line btn-small"><input type="file" data-list-photo accept="image/jpeg,image/png,image/webp,image/avif,.avif,image/heic,.heic" hidden>${url ? 'Change photo' : 'Add photo'}</label>
        ${url ? `<button type="button" class="btn btn-line icon-only del-btn" data-remove-list-photo title="Remove photo" aria-label="Remove photo">${ICON.trashBtn}</button>` : ''}
      </div>`;
  };
  return formDialog(`
    <h2 id="dialog-title">${existing ? 'Edit list' : 'New list'}</h2>
    <div class="list-photo-row" data-photo-row>${photoBox(l.photoUrl)}</div>
    <form novalidate>
      <div class="field"><label for="f-title">List name</label><input id="f-title" name="title" maxlength="120" required value="${esc(l.title)}" autofocus></div>
      <div class="field-row">
        <div class="field"><label for="f-occ">Occasion</label><input id="f-occ" name="occasion" maxlength="60" list="occasions" value="${esc(l.occasion)}"></div>
        <div class="field"><label for="f-date">Date</label><input id="f-date" name="eventDate" type="date" value="${esc(l.eventDate)}"></div>
      </div>
      <datalist id="occasions">${OCCASIONS.map((o) => `<option value="${o}">`).join('')}</datalist>
      <div class="field"><label for="f-notes">Notes for gift givers</label><textarea id="f-notes" name="notes" maxlength="1000">${esc(l.notes)}</textarea></div>
      <p class="form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-line" data-close>Cancel</button>
        <button type="submit" class="btn btn-dark">${existing ? 'Save' : 'Create list'}</button>
      </div>
    </form>`, async (form) => {
    const v = { ...form, photoFrame: frame };
    if (existing) { const saved = await api('PUT', `/lists/${existing.id}`, v); latest = null; return saved; }
    const created = await api('POST', '/lists', v);
    if (!pending) return created;
    try { return await uploadListPhoto(created.list.id, pending); } catch (err) { toast(err.message, { error: true }); return created; }
  }, (d) => {
    const row = d.querySelector('[data-photo-row]');
    let previewUrl = null;
    let currentUrl = l.photoUrl ?? null;
    const show = (url) => { currentUrl = url; row.innerHTML = photoBox(url); bind(); };
    const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
    function bindFraming() {
      row.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
        if (frame.mode === b.dataset.mode) return;
        frame = { ...frame, mode: b.dataset.mode };
        show(currentUrl);
      }));
      const box = row.querySelector('[data-frame]');
      const img = box?.querySelector('img');
      const zoom = row.querySelector('[data-zoom]');
      if (!img) return;
      const apply = () => { img.style.cssText = frameStyle(frame); if (zoom) zoom.value = frame.zoom; };
      // How far (in screen pixels) the picture can travel across and down at this zoom.
      const travel = () => {
        const W = box.clientWidth; const H = box.clientHeight;
        const s = Math.max(W / (img.naturalWidth || W), H / (img.naturalHeight || H));
        return { x: (img.naturalWidth || W) * s - W + W * (frame.zoom - 1), y: (img.naturalHeight || H) * s - H + H * (frame.zoom - 1) };
      };
      let drag = null;
      box.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; box.setPointerCapture(e.pointerId); box.classList.add('dragging'); });
      box.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const t = travel();
        if (t.x > 1) frame.x = Math.round(clamp(frame.x - ((e.clientX - drag.x) * 100) / t.x, 0, 100) * 100) / 100;
        if (t.y > 1) frame.y = Math.round(clamp(frame.y - ((e.clientY - drag.y) * 100) / t.y, 0, 100) * 100) / 100;
        drag = { x: e.clientX, y: e.clientY };
        apply();
      });
      const end = () => { drag = null; box.classList.remove('dragging'); };
      box.addEventListener('pointerup', end);
      box.addEventListener('pointercancel', end);
      box.addEventListener('wheel', (e) => {
        e.preventDefault();
        frame.zoom = Math.round(clamp(frame.zoom * Math.exp(-e.deltaY * 0.002), 1, 4) * 100) / 100;
        apply();
      }, { passive: false });
      zoom?.addEventListener('input', () => { frame.zoom = Number(zoom.value); apply(); });
    }
    function bind() {
      bindFraming();
      row.querySelector('[data-list-photo]').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        let blob;
        try { blob = await scaledJpeg(file); } catch { toast("That image couldn't be read. Try a JPEG or PNG.", { error: true }); return; }
        frame = { ...DEFAULT_FRAME };
        if (!existing) {
          pending = blob;
          if (previewUrl) URL.revokeObjectURL(previewUrl);
          previewUrl = URL.createObjectURL(blob);
          return show(previewUrl);
        }
        row.classList.add('busy');
        try { latest = await uploadListPhoto(existing.id, blob); show(latest.list.photoUrl); toast('Photo updated'); }
        catch (err) { toast(err.message, { error: true }); }
        finally { row.classList.remove('busy'); }
      });
      row.querySelector('[data-remove-list-photo]')?.addEventListener('click', async () => {
        frame = { ...DEFAULT_FRAME };
        if (!existing) { pending = null; return show(null); }
        row.classList.add('busy');
        try { latest = await api('DELETE', `/lists/${existing.id}/photo`); show(null); toast('Photo removed'); }
        catch (err) { toast(err.message, { error: true }); }
        finally { row.classList.remove('busy'); }
      });
    }
    bind();
    $dialog.addEventListener('close', () => { if (latest && listCache?.list.id === existing?.id) renderList(latest); }, { once: true });
  });
}

// List photos keep their shape; big ones are scaled down to 1600px wide and saved as JPEG.
async function scaledJpeg(file, maxW = 1600) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxW / bitmap.width);
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not process that image'))), 'image/jpeg', 0.86));
}

async function uploadListPhoto(listId, blob) {
  const { id, uploadUrl } = await api('POST', `/lists/${listId}/photo`, { type: 'image/jpeg', size: blob.size });
  const put = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: blob });
  if (!put.ok) throw new Error(`Photo upload failed (${put.status})`);
  return api('POST', `/lists/${listId}/photo/${id}/complete`);
}

// Category suggestions: the ones already used on this list first, then common ones.
function categoryOptions() {
  const used = [];
  for (const c of (listCache?.items ?? []).map((i) => i.category?.trim()).filter(Boolean)) {
    if (!used.some((u) => u.toLowerCase() === c.toLowerCase())) used.push(c);
  }
  used.sort((a, b) => a.localeCompare(b));
  return [...used, ...CATEGORY_SUGGESTIONS.filter((c) => !used.some((u) => u.toLowerCase() === c.toLowerCase()))];
}

// Gifts under a heading per category (A to Z, uncategorized last as "Other"). With no
// categories on the list, just the gifts.
function groupedGifts(items, card, listId) {
  if (!items.some((i) => i.category)) return `<div class="gift-grid">${items.map(card).join('')}</div>`;
  const groups = new Map();
  for (const it of items) {
    const key = it.category?.trim() || '';
    const k = [...groups.keys()].find((g) => g.toLowerCase() === key.toLowerCase()) ?? key;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  const names = [...groups.keys()].sort((a, b) => (!a) - (!b) || a.localeCompare(b));
  const closed = collapsedGroups(listId);
  return names.map((n) => {
    const key = n.toLowerCase();
    const open = !closed.includes(key);
    return `<section class="cat-group">
    <h2 class="cat-head"><button type="button" class="cat-toggle" data-cat="${esc(key)}" aria-expanded="${open}">${ICON.chevron}<span>${esc(n || 'Other')}</span><small>${groups.get(n).length}</small></button></h2>
    <div class="gift-grid" ${open ? '' : 'hidden'}>${groups.get(n).map(card).join('')}</div>
  </section>`;
  }).join('');
}

// Which category sections are collapsed on a list: remembered by this browser.
function collapsedGroups(listId) {
  try { return JSON.parse(localStorage.getItem(`wishfolio.collapsed.${listId}`)) ?? []; } catch { return []; }
}
function setCollapsed(listId, key, closed) {
  const list = collapsedGroups(listId).filter((k) => k !== key);
  if (closed) list.push(key);
  try { localStorage.setItem(`wishfolio.collapsed.${listId}`, JSON.stringify(list)); } catch { /* private mode */ }
}

function itemDialog(listId, existing) {
  const i = existing ?? {};
  const pr = i.priority ?? 'normal';
  return formDialog(`
    <button type="button" class="dialog-x" data-close aria-label="Close" title="Close">${ICON.close}</button>
    <h2 id="dialog-title">${existing ? 'Edit gift' : 'Add a gift'}</h2>
    <form novalidate>
      <div class="field"><label for="g-url">Link</label><input id="g-url" name="url" type="url" inputmode="url" placeholder="https://" value="${esc(i.url)}" ${existing ? '' : 'autofocus'}></div>
      <div class="field"><label for="g-name">Gift</label><input id="g-name" name="name" maxlength="200" value="${esc(i.name)}" ${existing ? 'autofocus' : ''}></div>
      <div class="field-row">
        <div class="field"><label for="g-price">Price</label><input id="g-price" name="price" inputmode="decimal" placeholder="$" value="${esc(i.price)}"></div>
        <div class="field"><label for="g-qty">How many</label><input id="g-qty" name="qty" type="number" min="1" max="99" value="${esc(i.qty ?? 1)}"></div>
      </div>
      <div class="field"><label for="g-pri">Priority</label>
        <select id="g-pri" name="priority">
          <option value="high" ${pr === 'high' ? 'selected' : ''}>Most wanted</option>
          <option value="normal" ${pr === 'normal' ? 'selected' : ''}>Normal</option>
          <option value="low" ${pr === 'low' ? 'selected' : ''}>Nice to have</option>
        </select>
      </div>
      <div class="field"><label for="g-cat">Category</label><input id="g-cat" name="category" maxlength="40" list="gift-categories" value="${esc(i.category)}"></div>
      <datalist id="gift-categories">${categoryOptions().map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      <div class="field"><label for="g-img">Picture link</label><input id="g-img" name="imageUrl" type="url" inputmode="url" placeholder="https://" value="${esc(i.imageUrl)}"></div>
      <div class="field"><label for="g-notes">Notes (size, color, model…)</label><textarea id="g-notes" name="notes" maxlength="1000">${esc(i.notes)}</textarea></div>
      <p class="form-error" hidden></p>
      <div class="actions">
        ${existing ? `<button type="button" class="btn btn-line icon-only del-btn" data-remove title="Remove gift" aria-label="Remove gift">${ICON.trashBtn}</button>
        <button type="button" class="btn btn-line icon-only" data-move title="Move to another list" aria-label="Move to another list">${ICON.moveOut}</button>
        <button type="button" class="btn btn-line icon-only" data-received title="Mark received" aria-label="Mark received">${ICON.check}</button>` : ''}
        <span class="spacer"></span>
        <button type="submit" class="btn btn-dark">${existing ? 'Save' : 'Add gift'}</button>
      </div>
    </form>`,
  (v) => (existing ? api('PUT', `/lists/${listId}/items/${existing.id}`, v) : api('POST', `/lists/${listId}/items`, v)),
  (d, close) => {
    d.querySelector('[data-remove]')?.addEventListener('click', () => close('remove'));
    d.querySelector('[data-move]')?.addEventListener('click', () => close('move'));
    d.querySelector('[data-received]')?.addEventListener('click', () => close('received'));
    fillFromLink(d, i.url);
  });
}

// Pasting a link fills the empty Gift, Price and Picture link fields from the product page.
// Anything already typed is left alone.
function fillFromLink(d, startUrl) {
  const link = d.querySelector('#g-url');
  const fields = { name: d.querySelector('#g-name'), price: d.querySelector('#g-price'), imageUrl: d.querySelector('#g-img') };
  let last = startUrl ?? '';
  let seq = 0;
  async function lookUp() {
    const value = link.value.trim();
    if (!value || value === last) return;
    last = value;
    const empty = Object.entries(fields).filter(([, el]) => !el.value.trim());
    if (!empty.length) return;
    const mine = ++seq;
    const saved = empty.map(([, el]) => [el, el.placeholder]);
    for (const [, el] of empty) el.placeholder = 'Looking it up…';
    try {
      const found = await api('POST', '/link-details', { url: value });
      if (mine !== seq) return;
      for (const [key, el] of empty) {
        if (!el.value.trim() && found[key] != null) el.value = key === 'price' ? String(found[key]) : found[key];
      }
      if (empty.some(([key]) => key === 'name') && !found.name) toast("Couldn't read that page. Type the gift's name.");
    } catch {
      // Lookup failed: the fields stay as they were and can be typed in.
    } finally {
      for (const [el, ph] of saved) el.placeholder = ph;
    }
  }
  link.addEventListener('paste', () => setTimeout(lookUp, 0));
  link.addEventListener('change', lookUp);
}

// Pick another of your lists to carry a gift over to.
async function moveDialog(listId, itemOrItems) {
  const items = Array.isArray(itemOrItems) ? itemOrItems : [itemOrItems];
  const item = items[0];
  if (!me) await loadMe();
  const others = me.lists.filter((l) => l.role === 'owner' && l.id !== listId);
  if (!others.length) {
    return openDialog(`
      <h2 id="dialog-title">Move to list</h2>
      <p>You don't have another list yet.</p>
      <div class="actions"><button type="button" class="btn btn-dark" data-close autofocus>OK</button></div>`);
  }
  return openDialog(`
    <h2 id="dialog-title">${items.length === 1 ? `Move "${esc(item.name)}"` : `Move ${items.length} gifts`}</h2>
    <div class="pick-list" role="radiogroup" aria-label="Move to">
      ${others.map((l, i) => `<label class="pick"><input type="radio" name="to" value="${esc(l.id)}" ${i === 0 ? 'checked' : ''}>
        <span><b>${esc(l.title)}</b>${[l.occasion, longDate(l.eventDate)].filter(Boolean).length ? `<small>${esc([l.occasion, longDate(l.eventDate)].filter(Boolean).join(' · '))}</small>` : ''}</span></label>`).join('')}
    </div>
    <p class="form-error" hidden></p>
    <div class="actions">
      <button type="button" class="btn btn-line" data-close>Cancel</button>
      <button type="button" class="btn btn-dark" data-ok autofocus>Move</button>
    </div>`, (d, close) => {
    d.querySelector('[data-ok]').addEventListener('click', async (e) => {
      const to = d.querySelector('input[name=to]:checked')?.value;
      const errorEl = d.querySelector('.form-error');
      e.currentTarget.disabled = true;
      try {
        close(items.length === 1
          ? await api('POST', `/lists/${listId}/items/${item.id}/move`, { toListId: to })
          : await api('POST', `/lists/${listId}/items-bulk`, { ids: items.map((i) => i.id), action: 'move', toListId: to }));
      }
      catch (err) { errorEl.textContent = err.message; errorEl.hidden = false; e.currentTarget.disabled = false; }
    });
  });
}

// Change some fields on all the selected gifts: tick a field to change it (left empty, it's cleared).
function bulkEditDialog(listId, ids) {
  const row = (key, label, control) => `<div class="bulk-row">
      <label class="bulk-check"><input type="checkbox" data-use="${key}"> ${label}</label>
      <div class="bulk-control">${control}</div>
    </div>`;
  return formDialog(`
    <h2 id="dialog-title">Edit ${ids.length} ${ids.length === 1 ? 'gift' : 'gifts'}</h2>
    <form novalidate>
      <datalist id="gift-categories">${categoryOptions().map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      ${row('category', 'Category', '<input name="category" maxlength="40" list="gift-categories" aria-label="Category" disabled>')}
      ${row('priority', 'Priority', `<select name="priority" aria-label="Priority" disabled>
          <option value="high">Most wanted</option><option value="normal" selected>Normal</option><option value="low">Nice to have</option></select>`)}
      ${row('qty', 'How many', '<input name="qty" type="number" min="1" max="99" value="1" aria-label="How many" disabled>')}
      ${row('notes', 'Notes', '<textarea name="notes" maxlength="1000" aria-label="Notes" disabled></textarea>')}
      <p class="form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-line" data-close>Cancel</button>
        <button type="submit" class="btn btn-dark">Save</button>
      </div>
    </form>`, async (v, d) => {
    const set = {};
    d.querySelectorAll('[data-use]:checked').forEach((c) => { set[c.dataset.use] = v[c.dataset.use] ?? ''; });
    if (!Object.keys(set).length) throw new Error('Tick at least one thing to change');
    return api('POST', `/lists/${listId}/items-bulk`, { ids, action: 'update', set });
  }, (d) => {
    d.querySelectorAll('[data-use]').forEach((c) => c.addEventListener('change', () => {
      const control = c.closest('.bulk-row').querySelector('input:not([type=checkbox]), select, textarea');
      control.disabled = !c.checked;
      if (c.checked) control.focus();
    }));
  });
}

function shareDialog(list, title = 'Share this list') {
  const link = `${location.origin}/join/${list.shareCode}`;
  return openDialog(`
    <h2 id="dialog-title">${esc(title)}</h2>
    <div class="field">
      <label for="s-link">Share link</label>
      <div class="copy-row"><input id="s-link" readonly value="${esc(link)}"><button type="button" class="btn btn-dark" data-copy autofocus>Copy</button></div>
    </div>
    <div class="actions">
      <button type="button" class="btn btn-line" data-new>New link</button>
      <span class="spacer"></span>
      <button type="button" class="btn btn-dark" data-close>Done</button>
    </div>`, (d, close) => {
    d.querySelector('[data-copy]').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(link); toast('Link copied'); } catch { d.querySelector('#s-link').select(); }
    });
    d.querySelector('[data-new]').addEventListener('click', () => close('new'));
  });
}

function ownersDialog(view) {
  const { list } = view;
  return openDialog(`
    <h2 id="dialog-title">List owners</h2>
    <ul class="people">
      ${list.owners.map((o) => `<li><span class="who">${esc(o.name || o.email)}${o.name ? `<small>${esc(o.email)}</small>` : ''}</span>
        ${list.owners.length > 1 ? `<button type="button" class="btn btn-line btn-small" data-remove="${esc(o.sub)}">${o.sub === view.me.sub ? 'Leave' : 'Remove'}</button>` : ''}</li>`).join('')}
      ${list.pendingOwners.map((e) => `<li><span class="who">${esc(e)}<small>Invited</small></span>
        <button type="button" class="btn btn-line btn-small" data-remove="${esc(e)}">Cancel</button></li>`).join('')}
    </ul>
    <form novalidate>
      <div class="field"><label for="o-email">Add a co-owner by email</label>
        <div class="copy-row"><input id="o-email" name="email" type="email" autocomplete="off" required><button type="submit" class="btn btn-dark">Add</button></div>
      </div>
      <p class="form-error" hidden></p>
    </form>
    <div class="actions"><button type="button" class="btn btn-dark" data-close>Done</button></div>`, (d, close) => {
    const form = d.querySelector('form');
    const errorEl = d.querySelector('.form-error');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const v = await api('POST', `/lists/${list.id}/owners`, { email: form.email.value });
        close({ view: v, added: form.email.value });
      } catch (err) { errorEl.textContent = err.message; errorEl.hidden = false; }
    });
    d.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => close({ remove: b.dataset.remove })));
  });
}

function settingsDialog() {
  const p = me?.profile ?? {};
  const photoRow = (pr) => `
      <div class="avatar-edit">
        <div data-avatar-preview>${avatarHtml(pr, pr.email, 72)}</div>
        ${pr.avatarUrl ? `<button type="button" class="avatar-remove" data-remove-avatar title="Remove photo" aria-label="Remove photo">${ICON.trash}</button>` : ''}
      </div>
      <label class="btn btn-line btn-small">
        <input type="file" data-avatar-input accept="image/jpeg,image/png,image/webp,image/avif,.avif,image/heic,.heic" hidden>
        ${pr.avatarUrl ? 'Change photo' : 'Upload photo'}
      </label>`;
  return formDialog(`
    <h2 id="dialog-title">Settings</h2>
    <div class="tabs" role="tablist">
      <button type="button" role="tab" aria-selected="true" data-tab="profile">Profile</button>
      <button type="button" role="tab" aria-selected="false" data-tab="details">Details</button>
    </div>
    <div class="avatar-row" data-avatar-row data-panel="profile">${photoRow(p)}</div>
    <form novalidate>
      <div data-panel="profile">
      <div class="field"><label for="p-name">Name</label><input id="p-name" name="name" maxlength="80" required value="${esc(p.name)}" autofocus></div>
      <div class="field">
        <label for="p-email">Email</label>
        <div class="copy-row"><input id="p-email" value="${esc(p.email)}" readonly>
          <button type="button" class="btn btn-line icon-only" data-email-change title="Change email" aria-label="Change email" aria-expanded="false">${ICON.pencil}</button></div>
      </div>
      <div class="email-change" data-email-box hidden>
        <div data-email-step="new">
          <div class="field"><label for="p-new-email">New email</label>
            <div class="copy-row"><input id="p-new-email" type="email" autocomplete="email" inputmode="email"><button type="button" class="btn btn-dark" data-send-email-code>Send code</button></div></div>
        </div>
        <div data-email-step="code" hidden>
          <div class="field"><label for="p-email-code">Code sent to <span data-new-email></span></label>
            <div class="copy-row"><input id="p-email-code" class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="8"><button type="button" class="btn btn-dark" data-confirm-email>Confirm</button></div></div>
          <div class="auth-links"><button type="button" class="linkish" data-resend-email-code>Send a new code</button><button type="button" class="linkish" data-other-email>Use a different email</button></div>
        </div>
        <p class="form-error" data-email-error hidden></p>
      </div>
      <button type="button" class="btn btn-line btn-small" data-test-email-toggle aria-expanded="false">${ICON.mail}Send a test email</button>
      <div class="email-change" data-test-email-box hidden>
        <div class="field"><label for="p-test-to">Send to</label>
          <div class="copy-row"><input id="p-test-to" type="email" inputmode="email" value="${esc(p.email)}"><button type="button" class="btn btn-dark" data-send-test-email>Send</button></div></div>
        <p class="test-email-result" data-test-email-result hidden></p>
      </div>
      </div>
      <datalist id="detail-labels">${DETAIL_LABELS.map((o) => `<option value="${o}">`).join('')}</datalist>
      <fieldset class="details-edit" data-panel="details" hidden>
        <legend class="sr-only">Details</legend>
        <div data-detail-rows>${(p.details ?? []).map(detailRow).join('')}</div>
        <button type="button" class="btn btn-line btn-small" data-add-detail>${ICON.plus}Add detail</button>
      </fieldset>
      <p class="form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-line" data-close>Cancel</button>
        <button type="submit" class="btn btn-dark">Save</button>
      </div>
    </form>`, async (v, d) => {
    const details = [...d.querySelectorAll('.detail-row')].map((r) => ({ label: r.querySelector('[data-label]').value, value: r.querySelector('[data-value]').value }));
    const { profile } = await api('PUT', '/me', { name: v.name, details });
    me.profile = profile;
    renderNav();
    toast('Saved');
    if (location.pathname.startsWith('/list/')) render();
  }, (d) => {
    // Profile and Details tabs; one Save covers both.
    d.querySelectorAll('[data-tab]').forEach((tab) => tab.addEventListener('click', () => {
      d.querySelectorAll('[data-tab]').forEach((t) => t.setAttribute('aria-selected', String(t === tab)));
      d.querySelectorAll('[data-panel]').forEach((panel) => { panel.hidden = panel.dataset.panel !== tab.dataset.tab; });
    }));
    // A fixed test email, to check that Wishfolio's email reaches an address.
    const testBox = d.querySelector('[data-test-email-box]');
    const testToggle = d.querySelector('[data-test-email-toggle]');
    const testResult = testBox.querySelector('[data-test-email-result]');
    testToggle.addEventListener('click', () => {
      testBox.hidden = !testBox.hidden;
      testToggle.setAttribute('aria-expanded', String(!testBox.hidden));
      testResult.hidden = true;
    });
    testBox.querySelector('[data-send-test-email]').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true; testResult.hidden = true;
      try {
        const r = await api('POST', '/me/test-email', { to: testBox.querySelector('#p-test-to').value.trim() });
        testResult.textContent = `Sent to ${r.to} at ${new Date(r.sentAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`;
        testResult.classList.remove('is-error');
      } catch (err) {
        testResult.textContent = err.message;
        testResult.classList.add('is-error');
      } finally {
        testResult.hidden = false; btn.disabled = false;
      }
    });
    // Changing the sign-in email (Cognito sends a code to the new address).
    const box = d.querySelector('[data-email-box]');
    const toggle = d.querySelector('[data-email-change]');
    const step = (name) => box.querySelectorAll('[data-email-step]').forEach((x) => { x.hidden = x.dataset.emailStep !== name; });
    const emailError = (msg) => { const e = box.querySelector('[data-email-error]'); e.textContent = msg ?? ''; e.hidden = !msg; };
    const busy = async (btn, fn) => { btn.disabled = true; emailError(); try { await fn(); } catch (err) { emailError(err.message); } finally { btn.disabled = false; } };
    toggle.addEventListener('click', () => {
      box.hidden = !box.hidden;
      toggle.setAttribute('aria-expanded', String(!box.hidden));
      if (!box.hidden) { step('new'); emailError(); box.querySelector('#p-new-email').focus(); }
    });
    box.querySelector('[data-send-email-code]').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      const email = await auth.startEmailChange(box.querySelector('#p-new-email').value);
      box.querySelector('[data-new-email]').textContent = email;
      step('code');
      box.querySelector('#p-email-code').focus();
    }));
    box.querySelector('[data-resend-email-code]').addEventListener('click', (e) => busy(e.currentTarget, async () => { await auth.resendEmailChangeCode(); toast('New code sent'); }));
    box.querySelector('[data-other-email]').addEventListener('click', () => { step('new'); emailError(); box.querySelector('#p-new-email').focus(); });
    box.querySelector('[data-confirm-email]').addEventListener('click', (e) => busy(e.currentTarget, async () => {
      await auth.confirmEmailChange(box.querySelector('#p-email-code').value);
      await loadMe(); // the server follows the new address onto your profile and lists
      d.querySelector('#p-email').value = me.profile.email;
      box.hidden = true;
      toggle.setAttribute('aria-expanded', 'false');
      renderNav();
      toast('Email changed');
    }));
    // Enter in these boxes acts on their own button, not the dialog's Save.
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      (e.target.id === 'p-new-email' ? box.querySelector('[data-send-email-code]') : e.target.id === 'p-email-code' ? box.querySelector('[data-confirm-email]') : null)?.click();
    });

    const rows = d.querySelector('[data-detail-rows]');
    d.querySelector('[data-add-detail]').addEventListener('click', () => {
      rows.insertAdjacentHTML('beforeend', detailRow({}));
      rows.lastElementChild.querySelector('[data-label]').focus();
    });
    rows.addEventListener('click', (e) => { e.target.closest('[data-remove-detail]')?.closest('.detail-row').remove(); });
    const row = d.querySelector('[data-avatar-row]');
    const refresh = (profile) => {
      me.profile = profile;
      row.innerHTML = photoRow(profile);
      bindPhoto();
      renderNav();
    };
    function bindPhoto() {
      row.querySelector('[data-avatar-input]').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        row.classList.add('busy');
        try {
          let blob;
          try { blob = await squareJpeg(file); } catch { throw new Error("That image couldn't be read. Try a JPEG or PNG."); }
          const { id, uploadUrl } = await api('POST', '/me/avatar', { type: 'image/jpeg', size: blob.size });
          const put = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: blob });
          if (!put.ok) throw new Error(`Upload failed (${put.status})`);
          refresh((await api('POST', `/me/avatar/${id}/complete`, { type: 'image/jpeg' })).profile);
          toast('Photo updated');
        } catch (err) {
          toast(err.message, { error: true });
        } finally {
          row.classList.remove('busy');
        }
      });
      row.querySelector('[data-remove-avatar]')?.addEventListener('click', async () => {
        row.classList.add('busy');
        try {
          refresh((await api('DELETE', '/me/avatar')).profile);
          toast('Photo removed');
        } catch (err) {
          toast(err.message, { error: true });
        } finally {
          row.classList.remove('busy');
        }
      });
    }
    bindPhoto();
  });
}

// Profile photos are cropped to a centered square and saved as a 400px JPEG before upload.
async function squareJpeg(file, size = 400) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  bitmap.close?.();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not process that image'))), 'image/jpeg', 0.88));
}

function qtyDialog(item) {
  const max = item.left + (item.mine?.qty ?? 0);
  let n = item.mine?.qty ?? 1;
  return openDialog(`
    <h2 id="dialog-title">${esc(item.name)}</h2>
    <p>${item.qty} wanted · ${item.left} still open</p>
    <div class="stepper">
      <button type="button" class="btn btn-line" data-step="-1" aria-label="One fewer">−</button>
      <output aria-live="polite">${n}</output>
      <button type="button" class="btn btn-line" data-step="1" aria-label="One more">+</button>
    </div>
    <div class="actions">
      <button type="button" class="btn btn-line" data-close>Cancel</button>
      <button type="button" class="btn btn-dark" data-ok autofocus>Reserve</button>
    </div>`, (d, close) => {
    const out = d.querySelector('output');
    d.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
      n = Math.min(max, Math.max(1, n + Number(b.dataset.step)));
      out.textContent = n;
    }));
    d.querySelector('[data-ok]').addEventListener('click', () => close(n));
  });
}

// ---------- list page ----------
function art(item) {
  return `<div class="gift-art" style="background:${tint(item.id)}">
    ${item.imageUrl ? `<img src="${esc(item.imageUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
    ${item.imageUrl ? '' : ICON.gift}
    ${item.removed ? '<span class="flag removed">Removed</span>' : item.priority === 'high' ? '<span class="flag">Most wanted</span>' : ''}
  </div>`;
}

function giftHead(item) {
  return `<div class="gift-title"><h3>${esc(item.name)}</h3>${item.price != null ? `<span class="price">${money(item.price)}</span>` : ''}</div>
    ${item.notes ? `<p class="gift-notes">${esc(item.notes)}</p>` : ''}
    ${item.url ? `<div class="gift-links"><a href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">View online</a></div>` : ''}`;
}

function ownerCard(item) {
  if (selecting) {
    const on = selected.has(item.id);
    return `<article class="gift selectable ${on ? 'is-selected' : ''}" data-pick="${esc(item.id)}" role="checkbox" aria-checked="${on}" tabindex="0" aria-label="${esc(item.name)}">
    <span class="pick-box" aria-hidden="true">${on ? ICON.check : ''}</span>
    ${art(item)}
    <div class="gift-body">${giftHead(item)}</div>
  </article>`;
  }
  return `<article class="gift">
    ${art(item)}
    <div class="gift-body">
      ${giftHead(item)}
      <div class="gift-foot">
        <span class="note-muted">${item.qty > 1 ? `${item.qty} wanted` : item.priority === 'low' ? 'Nice to have' : ''}</span>
        <button type="button" class="btn btn-line btn-small" data-edit="${esc(item.id)}">Edit</button>
      </div>
    </div>
  </article>`;
}

function buyerFoot(item) {
  const id = esc(item.id);
  const many = item.qty > 1;
  if (item.removed) {
    return `<span class="note-muted">Taken off the list</span>
      <button type="button" class="btn btn-line btn-small" data-release="${id}">Let it go</button>`;
  }
  if (item.mine) {
    const count = many ? ` (${item.mine.qty})` : '';
    if (item.mine.status === 'purchased') {
      return `<span class="badge bought">Bought by you${count}</span>
        <div class="foot-btns"><button type="button" class="btn btn-line btn-small" data-unbuy="${id}">Undo</button></div>`;
    }
    return `<span class="badge mine">Reserved by you${count}</span>
      <div class="foot-btns">
        ${many && item.left > 0 ? `<button type="button" class="btn btn-line btn-small" data-reserve="${id}">Change</button>` : ''}
        <button type="button" class="btn btn-line btn-small" data-release="${id}">Release</button>
        <button type="button" class="btn btn-dark btn-small" data-buy="${id}">Bought it</button>
      </div>`;
  }
  if (item.left > 0) {
    return `<span class="note-ok">${many ? `${item.left} of ${item.qty} open` : 'Available'}</span>
      <button type="button" class="btn btn-dark" data-reserve="${id}">Reserve</button>`;
  }
  const names = [...new Set(item.others.map((o) => o.name))];
  return `<span class="note-muted">${esc(joinNames(names))}</span>
    <span class="badge">${item.status === 'purchased' ? 'Purchased' : 'Reserved'}</span>`;
}

function buyerCard(item) {
  return `<article class="gift ${!item.mine && item.left === 0 ? 'dim' : ''}">
    ${art(item)}
    <div class="gift-body">${giftHead(item)}<div class="gift-foot">${buyerFoot(item)}</div></div>
  </article>`;
}

// Each owner's profile details (sizes, favorite color...). With co-owners, each under their name.
function ownerDetailsHtml(list) {
  const groups = list.ownerDetails ?? [];
  if (!groups.length) return '';
  // Long values get a double- or triple-width tile instead of a taller one.
  const span = (dt) => { const n = String(dt.value ?? '').length; return n > 90 ? ' class="w3"' : n > 32 ? ' class="w2"' : ''; };
  const tiles = (g) => `<dl class="details">${g.details.map((dt) => `<div${span(dt)}><dt>${esc(dt.label)}</dt><dd>${esc(dt.value)}</dd></div>`).join('')}</dl>`;
  if (list.owners.length === 1) return tiles(groups[0]);
  return groups.map((g) => `<h2 class="details-name">${esc(g.name)}</h2>${tiles(g)}`).join('');
}

// ---------- gift filters (price, category, Most wanted), remembered per list on this device ----------
function giftFilters(listId) {
  try { return JSON.parse(localStorage.getItem(`wishfolio.filters.${listId}`) || '{}') ?? {}; } catch { return {}; }
}
function saveGiftFilters(listId, f) {
  try { localStorage.setItem(`wishfolio.filters.${listId}`, JSON.stringify(f)); } catch { /* storage off */ }
}
function priceBounds(f) {
  const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : null; };
  if (f.price === 'custom') return [num(f.min), num(f.max)];
  const m = /^(\d+)-(\d*)$/.exec(f.price ?? '');
  if (!m) return [null, null];
  // "Under $25" is 0 to 24.99, "$25 – $50" is 25 to 50, and so on.
  return [Number(m[1]) || null, m[2] ? (Number(m[1]) === 0 ? Number(m[2]) - 0.01 : Number(m[2])) : null];
}

function categoryCounts(items) {
  const m = new Map();
  for (const i of items) if (i.category) m.set(i.category, (m.get(i.category) ?? 0) + 1);
  return [...m].sort((a, b) => a[0].localeCompare(b[0])).map(([value, count]) => ({ value, count }));
}

const PRICE_CHOICES = [['any', 'Any price'], ['0-25', 'Under $25'], ['25-50', '$25 – $50'], ['50-100', '$50 – $100'], ['100-250', '$100 – $250'], ['250-', '$250 and up'], ['custom', 'Custom range']];
const SHOW_CHOICES = [['all', 'All gifts'], ['open', 'Available'], ['mine', 'Reserved by me']];
const money0 = (n) => `$${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

function applyGiftFilters(items, f, { owner, cats }) {
  let out = items;
  if (!owner && f.show === 'open') out = out.filter((i) => !i.removed && i.left > 0);
  if (!owner && f.show === 'mine') out = out.filter((i) => i.mine);
  const [lo, hi] = priceBounds(f);
  if (lo != null || hi != null) out = out.filter((i) => i.price != null && (lo == null || i.price >= lo) && (hi == null || i.price <= hi));
  const known = new Set(cats.map((c) => c.value));
  const picked = (f.cats ?? []).filter((c) => known.has(c));
  if (picked.length) out = out.filter((i) => picked.includes(i.category));
  if (f.top) out = out.filter((i) => i.priority === 'high');
  return out;
}

// One chip per filter that's on; key says what removing it clears.
function activeFilterChips(f, { owner, cats }) {
  const chips = [];
  if (!owner && f.show && f.show !== 'all') chips.push({ key: 'show', label: SHOW_CHOICES.find(([v]) => v === f.show)?.[1] ?? '' });
  const [lo, hi] = priceBounds(f);
  if (lo != null || hi != null) {
    const preset = PRICE_CHOICES.find(([v]) => v === f.price && v !== 'custom');
    chips.push({ key: 'price', label: preset ? preset[1] : lo != null && hi != null ? `${money0(lo)} – ${money0(hi)}` : lo != null ? `${money0(lo)} and up` : `Up to ${money0(hi)}` });
  }
  const known = new Set(cats.map((c) => c.value));
  for (const c of f.cats ?? []) if (known.has(c)) chips.push({ key: `cat:${encodeURIComponent(c)}`, label: c });
  if (f.top) chips.push({ key: 'top', label: 'Most wanted' });
  return chips;
}

function filterPanelHtml(f, { owner, cats, matching, total }) {
  const radio = (name, value, choices) => choices.map(([v, l]) => `<label class="fp-opt"><input type="radio" name="fp-${name}" data-f="${name}" value="${v}" ${(value || choices[0][0]) === v ? 'checked' : ''}><span>${l}</span></label>`).join('');
  const picked = new Set(f.cats ?? []);
  return `<div class="filter-panel" role="dialog" aria-label="Filter gifts">
    <div class="fp-body">
      ${owner ? '' : `<section><h3>Show</h3><div class="fp-list">${radio('show', f.show, SHOW_CHOICES)}</div></section>`}
      <section><h3>Price</h3><div class="fp-list">${radio('price', f.price, PRICE_CHOICES)}</div>
        ${f.price === 'custom' ? `<div class="fp-range"><input data-f="min" inputmode="decimal" placeholder="$ lowest" aria-label="Lowest price" value="${esc(f.min ?? '')}"><span aria-hidden="true">–</span><input data-f="max" inputmode="decimal" placeholder="$ highest" aria-label="Highest price" value="${esc(f.max ?? '')}"></div>` : ''}</section>
      ${cats.length ? `<section><h3>Category</h3><div class="fp-list fp-scroll">${cats.map((c) => `<label class="fp-opt"><input type="checkbox" data-f="cats" value="${esc(c.value)}" ${picked.has(c.value) ? 'checked' : ''}><span>${esc(c.value)}</span><span class="fp-n">${c.count}</span></label>`).join('')}</div></section>` : ''}
      <section><label class="fp-opt"><input type="checkbox" data-f="top" ${f.top ? 'checked' : ''}><span>Most wanted only</span></label></section>
    </div>
    <div class="fp-foot"><span class="fp-match">${matching === total ? `${total} ${total === 1 ? 'gift' : 'gifts'}` : `${matching} of ${total} ${total === 1 ? 'gift' : 'gifts'}`}</span>
      <span class="fp-buttons"><button type="button" class="btn btn-line btn-small" data-filter-clear>Clear all</button>
      <button type="button" class="btn btn-dark btn-small" data-filter-done>Done</button></span></div>
  </div>`;
}

function readFilterPanel(panel) {
  const radio = (name) => panel.querySelector(`[data-f="${name}"]:checked`)?.value;
  const out = {
    show: radio('show'),
    price: radio('price'),
    cats: [...panel.querySelectorAll('[data-f="cats"]:checked')].map((cb) => cb.value),
    top: panel.querySelector('[data-f="top"]').checked,
  };
  if (out.price === 'custom') { out.min = panel.querySelector('[data-f="min"]')?.value.trim() ?? ''; out.max = panel.querySelector('[data-f="max"]')?.value.trim() ?? ''; }
  return out;
}

// ---------- received gifts ----------
// The Received section starts collapsed; opening it is remembered on this device.
function receivedSection(items, listId) {
  const open = receivedOpen(listId);
  return `<section class="cat-group received-group">
    <h2 class="cat-head"><button type="button" class="cat-toggle" data-received-toggle aria-expanded="${open}">${ICON.chevron}<span>Received</span><small>${items.length}</small></button></h2>
    <div class="gift-grid" ${open ? '' : 'hidden'}>${items.map(receivedCard).join('')}</div>
  </section>`;
}
function receivedOpen(listId, set) {
  try {
    if (set !== undefined) localStorage.setItem(`wishfolio.receivedOpen.${listId}`, set ? '1' : '0');
    return localStorage.getItem(`wishfolio.receivedOpen.${listId}`) === '1';
  } catch { return false; }
}
function receivedCard(item) {
  const r = item.received;
  const line = [longDate(r.on), r.from ? `from ${r.from}` : '', r.event].filter(Boolean).join(' · ');
  return `<article class="gift received">
    ${art(item)}
    <div class="gift-body">
      ${giftHead(item)}
      <p class="received-line">${ICON.check}<span>${esc(line)}</span></p>
      ${r.note ? `<p class="received-note">${esc(r.note)}</p>` : ''}
      <div class="gift-foot"><span></span><button type="button" class="btn btn-line btn-small" data-received-edit="${esc(item.id)}">Edit</button></div>
    </div>
  </article>`;
}

// Records when gifts arrived, from whom, for what. One gift, or several at once (same details).
// For a gift already marked received, it can change those details or undo it.
function receivedDialog(list, items) {
  const one = items.length === 1 ? items[0] : null;
  const had = one?.received ?? null;
  const today = new Date();
  const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const year = (list.eventDate ?? ymd).slice(0, 4);
  const defaultEvent = list.occasion ? `${list.occasion} ${year}` : list.title;
  const base = `/lists/${list.id}`;
  return formDialog(`
    <h2 id="dialog-title">${had ? 'Received' : one ? 'Mark received' : `Mark ${items.length} gifts received`}</h2>
    ${one ? `<p>${esc(one.name)}</p>` : ''}
    <form novalidate>
      <div class="field-row">
        <div class="field"><label for="rc-on">Date received</label><input id="rc-on" name="on" type="date" required value="${esc(had?.on ?? list.eventDate ?? ymd)}"></div>
        <div class="field"><label for="rc-from">From</label><input id="rc-from" name="from" maxlength="120" autocomplete="off" value="${esc(had?.from ?? '')}"></div>
      </div>
      <div class="field"><label for="rc-event">Event</label><input id="rc-event" name="event" maxlength="120" value="${esc(had?.event ?? defaultEvent)}"></div>
      <div class="field"><label for="rc-note">Note</label><input id="rc-note" name="note" maxlength="500" value="${esc(had?.note ?? '')}"></div>
      <p class="form-error" hidden></p>
      <div class="actions">
        ${had ? '<button type="button" class="btn btn-line" data-unreceive>Not received</button><span class="spacer"></span>' : ''}
        <button type="button" class="btn btn-line" data-close>Cancel</button>
        <button type="submit" class="btn btn-dark">${had ? 'Save' : 'Mark received'}</button>
      </div>
    </form>`,
  (v) => (one ? api('PUT', `${base}/items/${one.id}/received`, v) : api('POST', `${base}/items-bulk`, { ids: items.map((i) => i.id), action: 'receive', set: v })),
  (d, close) => {
    // After the event date, From is filled in with whoever marked it bought (for several gifts, the
    // server fills each one in when From is left blank).
    if (one && !had?.from) {
      api('GET', `${base}/items/${one.id}/givers`).then((r) => {
        const input = d.querySelector('#rc-from');
        if (r.from && input && !input.value.trim()) input.value = r.from;
      }).catch(() => {});
    }
    d.querySelector('[data-unreceive]')?.addEventListener('click', async () => {
      try { close(await api('DELETE', `${base}/items/${one.id}/received`)); toast('Back on the list'); } catch (err) { toast(err.message, { error: true }); }
    });
  });
}

function renderList(view) {
  if (view.kind === 'santa') return renderSanta(view);
  listCache = view;
  const { list, role } = view;
  const owner = role === 'owner';
  const eyebrow = [list.occasion, longDate(list.eventDate)].filter(Boolean).join(' · ');
  const order = { high: 0, normal: 1, low: 2 };
  let items = [...view.items].sort((a, b) => (order[a.priority] - order[b.priority]) || a.createdAt.localeCompare(b.createdAt));
  // Gifts the owner has marked received go to a Received section at the bottom (owners only).
  const received = items.filter((i) => i.received).sort((a, b) => b.received.on.localeCompare(a.received.on) || a.name.localeCompare(b.name));
  items = items.filter((i) => !i.received);
  const wanted = items;
  let stats;
  if (owner) {
    stats = `<div class="stat"><b>${items.length}</b><span>${items.length === 1 ? 'gift' : 'gifts'}</span></div>`;
  } else {
    const live = items.filter((i) => !i.removed);
    const open = live.filter((i) => i.left > 0).length;
    stats = `<div class="stat"><b>${live.length}</b><span>${live.length === 1 ? 'gift' : 'gifts'}</span></div>
      <div class="stat gold"><b>${open}</b><span>still open</span></div>`;
  }
  // Filters (funnel button by the … menu), remembered per list on this device.
  const f = giftFilters(list.id);
  const cats = categoryCounts(wanted);
  const all = owner ? wanted : wanted.filter((i) => !i.removed);
  items = applyGiftFilters(items, f, { owner, cats });
  shownIds = items.map((i) => i.id);
  const active = activeFilterChips(f, { owner, cats });

  $main.innerHTML = `
    ${list.photoUrl ? (list.photoFrame?.mode === 'fill'
    ? `<div class="list-banner">${framedImg(list.photoUrl, list.photoFrame)}</div>`
    : `<img class="list-banner-whole" src="${esc(list.photoUrl)}" alt="">`) : ''}
    <section class="list-hero">
      <div>
        ${eyebrow ? `<span class="eyebrow">${esc(eyebrow)}</span>` : ''}
        <h1>${esc(list.title)}</h1>
        <p class="by">${owner ? (list.owners.length > 1 ? `Your list with ${esc(joinNames(list.owners.filter((o) => o.sub !== view.me.sub).map((o) => o.name || o.email)))}` : 'Your list') : `Shopping for ${esc(ownerNames(list))}`}</p>
        ${list.notes ? `<p class="list-notes">${esc(list.notes)}</p>` : ''}
      </div>
      <div class="stats">${stats}</div>
    </section>
    ${ownerDetailsHtml(list)}
    <div class="toolbar">
      ${owner
    ? `<div class="hero-actions"><button type="button" class="btn btn-gold" id="add">${ICON.plus}Add gift</button>
         ${items.length ? `<button type="button" class="btn btn-ghost" id="select" aria-pressed="${selecting}">${selecting ? 'Done' : 'Select'}</button>` : ''}</div>`
    : '<div></div>'}
      <div class="toolbar-end">
      ${owner ? `<button type="button" class="icon-btn" id="share" title="Share" aria-label="Share">${ICON.shareDots}</button>` : ''}
      ${wanted.length ? `<div class="filter-wrap">
        <button type="button" class="icon-btn filter-btn${active.length ? ' on' : ''}" id="filter-btn" title="Filter" aria-label="Filter${active.length ? ` (${active.length} on)` : ''}" aria-haspopup="dialog" aria-expanded="${filterOpen}">${ICON.funnel}${active.length ? `<span class="filter-count">${active.length}</span>` : ''}</button>
        ${filterOpen ? filterPanelHtml(f, { owner, cats, matching: items.length, total: all.length }) : ''}
      </div>` : ''}
      <div class="account">
        <button type="button" class="icon-btn" id="list-menu" aria-label="More" aria-haspopup="menu" aria-expanded="false">${ICON.more}</button>
        <div class="menu" role="menu" hidden>
          ${owner ? `<button type="button" role="menuitem" data-act="edit">Edit list</button>
            <button type="button" role="menuitem" data-act="owners">Owners</button><hr>
            <button type="button" role="menuitem" data-act="delete">Delete list</button>`
    : '<button type="button" role="menuitem" data-act="leave">Leave this list</button>'}
        </div>
      </div>
      </div>
    </div>
    ${active.length ? `<div class="filter-chips">${active.map((c) => `<span class="chip-tag"><span>${esc(c.label)}</span><button type="button" class="chip-x" data-unfilter="${c.key}" aria-label="Remove ${esc(c.label)}" title="Remove">×</button></span>`).join('')}<button type="button" class="linkish" data-filter-clear>Clear all</button></div>` : ''}
    ${items.length
    ? groupedGifts(items, owner ? ownerCard : buyerCard, list.id)
    : `<p class="empty">${active.length && all.length ? 'No gifts match.' : owner ? (received.length ? 'Every gift on this list has been received.' : 'No gifts yet.') : 'No gifts on this list yet.'}</p>`}
    ${owner && items.length && !selecting ? `<div class="list-foot"><button type="button" class="btn btn-gold" data-add>${ICON.plus}Add gift</button></div>` : ''}
    ${owner && received.length && !selecting ? receivedSection(received, list.id) : ''}
    ${owner && selecting ? `<div class="bulk-bar" role="region" aria-label="Selected gifts">
      <span class="bulk-count" aria-live="polite">${selected.size} selected</span>
      <button type="button" class="linkish" data-bulk="all">Select all</button>
      <button type="button" class="linkish" data-bulk="none">Clear</button>
      <span class="spacer"></span>
      <button type="button" class="btn btn-dark btn-small" data-bulk="edit" ${selected.size ? '' : 'disabled'}>Edit</button>
      <button type="button" class="btn btn-line btn-small" data-bulk="received" ${selected.size ? '' : 'disabled'}>Received…</button>
      <button type="button" class="btn btn-line btn-small" data-bulk="move" ${selected.size ? '' : 'disabled'}>Move to list…</button>
      <button type="button" class="btn btn-line icon-only del-btn" data-bulk="remove" title="Remove selected" aria-label="Remove selected" ${selected.size ? '' : 'disabled'}>${ICON.trashBtn}</button>
      <button type="button" class="btn btn-line btn-small" data-bulk="done">Done</button>
    </div>` : ''}`;

  bindList(view);
}

function bindList(view) {
  const { list } = view;
  const base = `/lists/${list.id}`;
  const run = async (fn, done) => {
    try {
      const next = await fn();
      if (next) renderList(next);
      if (done) toast(done);
    } catch (err) {
      toast(err.message, { error: true });
      if (err.status === 409 || err.status === 404) loadList(list.id);
    }
  };
  const item = (id) => view.items.find((i) => i.id === id);

  $main.querySelectorAll('.cat-toggle[data-cat]').forEach((b) => b.addEventListener('click', () => {
    const open = b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', String(open));
    b.closest('.cat-group').querySelector('.gift-grid').hidden = !open;
    setCollapsed(list.id, b.dataset.cat, !open);
  }));
  $main.querySelector('#select')?.addEventListener('click', () => { selecting = !selecting; selected.clear(); renderList(view); });
  const togglePick = (el) => {
    const pid = el.dataset.pick;
    if (selected.has(pid)) selected.delete(pid); else selected.add(pid);
    renderList(view);
    $main.querySelector(`[data-pick="${CSS.escape(pid)}"]`)?.focus();
  };
  $main.querySelectorAll('[data-pick]').forEach((el) => {
    el.addEventListener('click', (e) => { if (!e.target.closest('a')) togglePick(el); });
    el.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); togglePick(el); } });
  });
  $main.querySelector('.bulk-bar')?.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-bulk]')?.dataset.bulk;
    if (!act) return;
    const ids = [...selected];
    const finish = (next, message) => { selecting = false; selected.clear(); renderList(next); if (message) toast(message); };
    if (act === 'all') { shownIds.forEach((id) => selected.add(id)); return renderList(view); }
    if (act === 'none') { selected.clear(); return renderList(view); }
    if (act === 'done') { selecting = false; selected.clear(); return renderList(view); }
    if (act === 'edit') {
      const next = await bulkEditDialog(list.id, ids);
      if (next) finish(next, `${next.changed} ${next.changed === 1 ? 'gift' : 'gifts'} updated`);
    } else if (act === 'received') {
      const next = await receivedDialog(list, view.items.filter((i) => selected.has(i.id)));
      if (next?.items) finish(next, `${ids.length} ${ids.length === 1 ? 'gift' : 'gifts'} marked received`);
    } else if (act === 'move') {
      const next = await moveDialog(list.id, view.items.filter((i) => selected.has(i.id)));
      if (next?.items) finish(next, `Moved to "${next.movedTo.title}"`);
    } else if (act === 'remove') {
      const ok = await confirmDialog({ title: `Remove ${ids.length} ${ids.length === 1 ? 'gift' : 'gifts'}?`, message: '', confirmLabel: 'Remove', danger: true });
      if (!ok) return;
      try { finish(await api('POST', `/lists/${list.id}/items-bulk`, { ids, action: 'remove' }), 'Gifts removed'); }
      catch (err) { toast(err.message, { error: true }); }
    }
  });
  // Filters: the panel updates the list as you change it; chips remove one filter at a time.
  const setF = (next) => { saveGiftFilters(list.id, next); renderList(view); };
  $main.querySelector('#filter-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    filterOpen = !filterOpen;
    renderList(view);
    if (filterOpen) $main.querySelector('.filter-panel input')?.focus();
  });
  const panel = $main.querySelector('.filter-panel');
  if (panel) {
    panel.addEventListener('click', (e) => e.stopPropagation());
    panel.addEventListener('change', (e) => {
      if (!e.target.dataset.f) return;
      const focusKey = e.target.dataset.f + (e.target.type === 'checkbox' || e.target.type === 'radio' ? `:${e.target.value}` : '');
      setF(readFilterPanel(panel));
      const again = [...$main.querySelectorAll('.filter-panel [data-f]')].find((el) => el.dataset.f + (el.type === 'checkbox' || el.type === 'radio' ? `:${el.value}` : '') === focusKey);
      again?.focus();
    });
    panel.querySelector('[data-filter-done]').addEventListener('click', () => { filterOpen = false; renderList(view); $main.querySelector('#filter-btn')?.focus(); });
  }
  $main.querySelectorAll('[data-filter-clear]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); setF({}); }));
  $main.querySelectorAll('[data-unfilter]').forEach((b) => b.addEventListener('click', () => {
    const next = { ...giftFilters(list.id) };
    const [key, val] = b.dataset.unfilter.split(':');
    if (key === 'cat') next.cats = (next.cats ?? []).filter((c) => c !== decodeURIComponent(val));
    else if (key === 'price') { delete next.price; delete next.min; delete next.max; } else delete next[key];
    setF(next);
  }));
  // The Received section: open or close it, and change or undo what was recorded.
  $main.querySelector('[data-received-toggle]')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const open = btn.getAttribute('aria-expanded') !== 'true';
    btn.setAttribute('aria-expanded', String(open));
    btn.closest('.received-group').querySelector('.gift-grid').hidden = !open;
    receivedOpen(list.id, open);
  });
  $main.querySelectorAll('[data-received-edit]').forEach((b) => b.addEventListener('click', async () => {
    const next = await receivedDialog(list, [item(b.dataset.receivedEdit)]);
    if (next?.items) renderList(next);
  }));
  // The Add gift button at the top, and the one under the gifts.
  $main.querySelectorAll('#add, [data-add]').forEach((b) => b.addEventListener('click', async () => {
    const next = await itemDialog(list.id);
    if (next) renderList(next);
  }));
  $main.querySelector('#share')?.addEventListener('click', async function share() {
    const r = await shareDialog(list);
    if (r !== 'new') return;
    const ok = await confirmDialog({ title: 'Make a new share link?', message: "The current link will stop working. People who already joined keep the list.", confirmLabel: 'Make new link' });
    if (!ok) return shareDialog(list);
    try {
      const next = await api('POST', `${base}/share-code`);
      renderList(next);
      shareDialog(next.list);
    } catch (err) { toast(err.message, { error: true }); }
  });
  $main.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', async () => {
    const r = await itemDialog(list.id, item(b.dataset.edit));
    if (r === 'move') {
      const moved = await moveDialog(list.id, item(b.dataset.edit));
      if (moved?.items) { renderList(moved); toast(`Moved to "${moved.movedTo.title}"`); }
    } else if (r === 'received') {
      const next = await receivedDialog(list, [item(b.dataset.edit)]);
      if (next?.items) { renderList(next); toast('Marked received'); }
    } else if (r === 'remove') {
      const ok = await confirmDialog({ title: 'Remove this gift?', message: item(b.dataset.edit).name, confirmLabel: 'Remove', danger: true });
      if (ok) run(() => api('DELETE', `${base}/items/${b.dataset.edit}`), 'Gift removed');
    } else if (r) renderList(r);
  }));
  $main.querySelectorAll('[data-reserve]').forEach((b) => b.addEventListener('click', async () => {
    const it = item(b.dataset.reserve);
    let qty = 1;
    if (it.qty > 1) { qty = await qtyDialog(it); if (!qty) return; }
    run(() => api('PUT', `${base}/items/${it.id}/reservation`, { qty }), 'Reserved');
  }));
  $main.querySelectorAll('[data-release]').forEach((b) => b.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Release this gift?', message: 'It goes back on the list for someone else.', confirmLabel: 'Release' });
    if (ok) run(() => api('DELETE', `${base}/items/${b.dataset.release}/reservation`), 'Released');
  }));
  $main.querySelectorAll('[data-buy]').forEach((b) => b.addEventListener('click', () => run(() => api('PUT', `${base}/items/${b.dataset.buy}/reservation`, { status: 'purchased' }), 'Marked as bought')));
  $main.querySelectorAll('[data-unbuy]').forEach((b) => b.addEventListener('click', () => run(() => api('PUT', `${base}/items/${b.dataset.unbuy}/reservation`, { status: 'reserved' }))));

  const menuBtn = $main.querySelector('#list-menu');
  const menu = menuBtn.nextElementSibling;
  const toggle = (open) => { menu.hidden = !open; menuBtn.setAttribute('aria-expanded', String(open)); };
  menuBtn.addEventListener('click', (e) => { e.stopPropagation(); const open = menu.hidden; closeMenus(); toggle(open); });
  menu.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    toggle(false);
    if (act === 'edit') {
      const next = await listDialog(list);
      if (next) renderList(next);
    } else if (act === 'owners') {
      await manageOwners(view);
    } else if (act === 'delete') {
      const ok = await confirmDialog({ title: 'Delete this list?', message: `"${list.title}" and its gifts will be deleted for everyone. This can't be undone.`, confirmLabel: 'Delete list', danger: true });
      if (!ok) return;
      try { await api('DELETE', base); me = null; navigate('/', { replace: true }); toast('List deleted'); } catch (err) { toast(err.message, { error: true }); }
    } else if (act === 'leave') {
      const ok = await confirmDialog({ title: 'Leave this list?', message: "Gifts you reserved but haven't bought go back on the list.", confirmLabel: 'Leave', danger: true });
      if (!ok) return;
      try { await api('DELETE', `${base}/membership`); me = null; navigate('/', { replace: true }); } catch (err) { toast(err.message, { error: true }); }
    }
  });
}

async function manageOwners(view) {
  const r = await ownersDialog(view);
  if (!r) return;
  if (r.view) { renderList(r.view); toast(`Invitation sent to ${r.added}`); return manageOwners(r.view); }
  if (r.remove) {
    const self = r.remove === view.me.sub;
    const ok = await confirmDialog({
      title: self ? 'Leave this list?' : 'Remove this owner?',
      message: self ? "You won't be able to see or edit it anymore." : '',
      confirmLabel: self ? 'Leave' : 'Remove', danger: true,
    });
    if (!ok) return manageOwners(view);
    try {
      const next = await api('DELETE', `/lists/${view.list.id}/owners/${encodeURIComponent(r.remove)}`);
      if (!next) { me = null; navigate('/', { replace: true }); return; }
      renderList(next);
      return manageOwners(next);
    } catch (err) { toast(err.message, { error: true }); }
  }
}


// ---------- Secret Santa ----------
// A group draws names once; each person sees only who they're buying for. The organizer sees who
// has joined, invites people, sets pairs who can't draw each other, and runs the draw.
function santaCard(l) {
  const bits = [l.budget != null ? `${money(l.budget)} limit` : '', longDate(l.eventDate)].filter(Boolean).join(' · ');
  return `<a class="list-card santa-card" href="/list/${esc(l.id)}" data-nav>
    <div class="band santa-band">${ICON.star}</div>
    <div class="body">
      <h3>${esc(l.title)}</h3>
      <span class="meta">${l.drawnAt ? 'Names drawn' : 'Waiting for the draw'}${l.role === 'owner' ? ' · You organize' : ''}</span>
      ${bits ? `<span class="meta">${esc(bits)}</span>` : ''}
    </div>
  </a>`;
}

function santaDialog(existing) {
  const l = existing ?? {};
  return formDialog(`
    <h2 id="dialog-title">${existing ? 'Edit Secret Santa' : 'New Secret Santa'}</h2>
    <form novalidate>
      <div class="field"><label for="ss-title">Name</label>
        <input id="ss-title" name="title" maxlength="120" required autofocus value="${esc(l.title ?? '')}" placeholder="Family Secret Santa"></div>
      <div class="field-row">
        <div class="field"><label for="ss-budget">Spending limit</label>
          <input id="ss-budget" name="budget" inputmode="decimal" value="${l.budget != null ? esc(String(l.budget)) : ''}" placeholder="$50"></div>
        <div class="field"><label for="ss-date">Exchange date</label>
          <input id="ss-date" name="eventDate" type="date" value="${esc(l.eventDate ?? '')}"></div>
      </div>
      <div class="field"><label for="ss-theme">Theme</label>
        <input id="ss-theme" name="theme" maxlength="200" value="${esc(l.theme ?? '')}" placeholder="Something for their New Year's resolution"></div>
      <div class="field"><label for="ss-notes">Notes</label>
        <textarea id="ss-notes" name="notes" maxlength="1000">${esc(l.notes ?? '')}</textarea></div>
      <p class="form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-line" data-close>Cancel</button>
        <button type="submit" class="btn btn-dark">${existing ? 'Save' : 'Create'}</button>
      </div>
    </form>`, (v) => (existing ? api('PUT', `/lists/${l.id}`, v) : api('POST', '/santas', v)));
}

function santaInviteDialog(list) {
  return formDialog(`
    <h2 id="dialog-title">Invite by email</h2>
    <form novalidate>
      <div class="field"><label for="si-emails">Email addresses</label>
        <textarea id="si-emails" name="emails" autofocus placeholder="teri@example.com, tom@example.com"></textarea></div>
      <p class="form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-line" data-close>Cancel</button>
        <button type="submit" class="btn btn-dark">Send invites</button>
      </div>
    </form>`, (v) => api('POST', `/lists/${list.id}/invites`, { emails: v.emails }));
}

function exclusionDialog(view) {
  const opts = view.people.map((p) => `<option value="${esc(p.sub)}">${esc(p.name)}</option>`).join('');
  return formDialog(`
    <h2 id="dialog-title">Add an exclusion</h2>
    <form novalidate>
      <div class="field-row">
        <div class="field"><label for="ex-a">Person</label><select id="ex-a" name="a">${opts}</select></div>
        <div class="field"><label for="ex-b">Can't draw</label><select id="ex-b" name="b">${opts}</select></div>
      </div>
      <p class="form-error" hidden></p>
      <div class="actions">
        <button type="button" class="btn btn-line" data-close>Cancel</button>
        <button type="submit" class="btn btn-dark">Add</button>
      </div>
    </form>`, async (v) => {
    if (v.a === v.b) throw new Error('Pick two different people');
    return saveExclusions(view, [...view.list.exclusions, [v.a, v.b]]);
  }, (d) => { const b = d.querySelector('#ex-b'); if (b.options.length > 1) b.selectedIndex = 1; });
}

async function saveExclusions(view, pairs) {
  if (view.list.drawnAt) {
    const ok = await confirmDialog({ title: 'Undo the draw?', message: 'Changing exclusions undoes the draw. You can draw again after.', confirmLabel: 'Change' });
    if (!ok) return null;
  }
  return api('PUT', `/lists/${view.list.id}/exclusions`, { pairs });
}

function renderSanta(view) {
  listCache = view;
  const { list, role, match } = view;
  const organizer = role === 'organizer';
  const nameOf = new Map(view.people.map((p) => [p.sub, p.name]));
  const eyebrow = ['Secret Santa', longDate(list.eventDate)].filter(Boolean).join(' · ');
  const person = (p) => `<li>
      ${avatarHtml(p, p.name, 36)}
      <span class="who">${esc(p.name)}${p.organizer || p.me ? `<small>${[p.organizer ? 'Organizer' : '', p.me ? 'You' : ''].filter(Boolean).join(' · ')}</small>` : ''}</span>
      ${organizer && !p.organizer ? `<button type="button" class="btn btn-line icon-only del-btn" data-remove-person="${esc(p.sub)}" title="Remove ${esc(p.name)}" aria-label="Remove ${esc(p.name)}">${ICON.trashBtn}</button>` : ''}
    </li>`;

  $main.innerHTML = `
    <section class="list-hero">
      <div>
        <span class="eyebrow">${esc(eyebrow)}</span>
        <h1>${esc(list.title)}</h1>
        <p class="by">${organizer ? "You're the organizer" : `Organized by ${esc(list.organizer ?? '')}`}</p>
        ${list.notes ? `<p class="list-notes">${esc(list.notes)}</p>` : ''}
      </div>
      <div class="stats">
        <div class="stat"><b>${view.people.length}</b><span>${view.people.length === 1 ? 'person' : 'people'}</span></div>
        ${list.budget != null ? `<div class="stat gold"><b>${money(list.budget)}</b><span>limit</span></div>` : ''}
      </div>
    </section>
    ${list.theme ? `<dl class="details santa-theme"><div><dt>Theme</dt><dd>${esc(list.theme)}</dd></div></dl>` : ''}
    <div class="toolbar">
      <div class="hero-actions">
        ${organizer ? `<button type="button" class="btn btn-gold" id="draw">${list.drawnAt ? 'Draw again' : 'Draw names'}</button>
          ${list.drawnAt ? '' : '<button type="button" class="btn btn-ghost" id="invite">Invite by email</button>'}` : ''}
      </div>
      <div class="toolbar-end">
        ${organizer && !list.drawnAt ? `<button type="button" class="icon-btn" id="share" title="Share" aria-label="Share">${ICON.shareDots}</button>` : ''}
        <div class="account">
          <button type="button" class="icon-btn" id="list-menu" aria-label="More" aria-haspopup="menu" aria-expanded="false">${ICON.more}</button>
          <div class="menu" role="menu" hidden>
            ${organizer ? `<button type="button" role="menuitem" data-act="edit">Edit Secret Santa</button>
              ${list.drawnAt ? '<button type="button" role="menuitem" data-act="undraw">Undo the draw</button>' : ''}<hr>
              <button type="button" role="menuitem" data-act="delete">Delete Secret Santa</button>`
    : '<button type="button" role="menuitem" data-act="leave">Leave this Secret Santa</button>'}
          </div>
        </div>
      </div>
    </div>
    <div class="santa-grid">
      <section class="santa-panel santa-match">
        ${match ? `<span class="santa-label">You're Secret Santa for</span>
          <div class="match-who">${avatarHtml(match, match.name, 56)}<b>${esc(match.name)}</b></div>
          ${match.wish ? `<p class="match-wish"><span class="santa-label">They'd like</span>${esc(match.wish)}</p>` : ''}`
    : `<span class="santa-label">${list.drawnAt ? 'Not in this draw' : 'Names not drawn yet'}</span>
          <p class="match-wait">${organizer ? `${view.people.length} joined` : 'Check back after the draw'}</p>`}
      </section>
      <form class="santa-panel" id="wish-form" novalidate>
        <label class="santa-label" for="wish">What you'd like</label>
        <textarea id="wish" name="wish" maxlength="500" placeholder="${esc(list.theme ? `Theme: ${list.theme}` : 'Optional')}">${esc(view.me.wish ?? '')}</textarea>
        <div class="actions"><button type="submit" class="btn btn-dark btn-small">Save</button></div>
      </form>
    </div>
    <div class="section-head"><h2>People</h2></div>
    <ul class="people santa-people">
      ${view.people.map(person).join('')}
      ${organizer ? (list.invited ?? []).map((e) => `<li>${avatarHtml(null, e, 36)}<span class="who">${esc(e)}<small>Invited</small></span>
        <button type="button" class="btn btn-line icon-only del-btn" data-uninvite="${esc(e)}" title="Cancel invitation" aria-label="Cancel invitation for ${esc(e)}">${ICON.trashBtn}</button></li>`).join('') : ''}
    </ul>
    ${organizer ? `<div class="section-head"><h2>Exclusions</h2></div>
    <ul class="people santa-people">
      ${list.exclusions.map(([a, b], i) => `<li><span class="who">${esc(nameOf.get(a))} &amp; ${esc(nameOf.get(b))}</span>
        <button type="button" class="btn btn-line icon-only del-btn" data-unexclude="${i}" title="Remove exclusion" aria-label="Remove exclusion">${ICON.trashBtn}</button></li>`).join('')}
    </ul>
    <div class="list-foot"><button type="button" class="btn btn-ghost" id="exclude" ${view.people.length < 2 ? 'disabled' : ''}>${ICON.plus}Add exclusion</button></div>` : ''}`;
  bindSanta(view);
}

function bindSanta(view) {
  const { list } = view;
  const base = `/lists/${list.id}`;
  const run = async (fn, done) => {
    try {
      const next = await fn();
      if (next) renderSanta(next);
      if (done) toast(done);
    } catch (err) {
      toast(err.message, { error: true });
      if (err.status === 404 || err.status === 409) loadList(list.id);
    }
  };
  $main.querySelector('#wish-form').addEventListener('submit', (e) => {
    e.preventDefault();
    run(() => api('PUT', `${base}/wish`, { wish: e.target.wish.value }), 'Saved');
  });
  $main.querySelector('#draw')?.addEventListener('click', async () => {
    const again = !!list.drawnAt;
    const ok = await confirmDialog({
      title: again ? 'Draw names again?' : 'Draw names?',
      message: again ? 'Everyone gets a new person and a new email.' : `${view.people.length} people. Each one gets an email with the person they're buying for.`,
      confirmLabel: again ? 'Draw again' : 'Draw names',
    });
    if (ok) run(() => api('POST', `${base}/draw`, again ? { redraw: true } : undefined), 'Names drawn. Everyone has been emailed.');
  });
  $main.querySelector('#invite')?.addEventListener('click', async () => {
    const next = await santaInviteDialog(list);
    if (next) { renderSanta(next); toast(next.invitedCount ? `${next.invitedCount} ${next.invitedCount === 1 ? 'invite' : 'invites'} sent` : 'Already invited'); }
  });
  $main.querySelector('#share')?.addEventListener('click', async () => {
    const r = await shareDialog(list, 'Share this Secret Santa');
    if (r !== 'new') return;
    const ok = await confirmDialog({ title: 'Make a new share link?', message: 'The current link will stop working. People who already joined stay in.', confirmLabel: 'Make new link' });
    if (!ok) return;
    try { const next = await api('POST', `${base}/share-code`); renderSanta(next); shareDialog(next.list, 'Share this Secret Santa'); } catch (err) { toast(err.message, { error: true }); }
  });
  $main.querySelector('#exclude')?.addEventListener('click', async () => {
    const next = await exclusionDialog(view);
    if (next && next.list) renderSanta(next);
  });
  $main.querySelectorAll('[data-unexclude]').forEach((b) => b.addEventListener('click', async () => {
    const pairs = list.exclusions.filter((_, i) => i !== Number(b.dataset.unexclude));
    try { const next = await saveExclusions(view, pairs); if (next) renderSanta(next); } catch (err) { toast(err.message, { error: true }); }
  }));
  $main.querySelectorAll('[data-remove-person]').forEach((b) => b.addEventListener('click', async () => {
    const p = view.people.find((x) => x.sub === b.dataset.removePerson);
    const ok = await confirmDialog({ title: `Remove ${p.name}?`, message: list.drawnAt ? 'This undoes the draw. You can draw again after.' : '', confirmLabel: 'Remove', danger: true });
    if (ok) run(() => api('DELETE', `${base}/people/${encodeURIComponent(p.sub)}`));
  }));
  $main.querySelectorAll('[data-uninvite]').forEach((b) => b.addEventListener('click', () => run(() => api('DELETE', `${base}/invites/${encodeURIComponent(b.dataset.uninvite)}`))));

  const menuBtn = $main.querySelector('#list-menu');
  const menu = menuBtn.nextElementSibling;
  const toggle = (open) => { menu.hidden = !open; menuBtn.setAttribute('aria-expanded', String(open)); };
  menuBtn.addEventListener('click', (e) => { e.stopPropagation(); const open = menu.hidden; closeMenus(); toggle(open); });
  menu.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    toggle(false);
    if (act === 'edit') {
      const next = await santaDialog(list);
      if (next) renderSanta(next);
    } else if (act === 'undraw') {
      const ok = await confirmDialog({ title: 'Undo the draw?', message: 'Nobody will have a person until you draw again. New people can join.', confirmLabel: 'Undo the draw', danger: true });
      if (ok) run(() => api('DELETE', `${base}/draw`), 'Draw undone');
    } else if (act === 'delete') {
      const ok = await confirmDialog({ title: 'Delete this Secret Santa?', message: `"${list.title}" will be deleted for everyone. This can't be undone.`, confirmLabel: 'Delete', danger: true });
      if (!ok) return;
      try { await api('DELETE', base); me = null; navigate('/', { replace: true }); toast('Secret Santa deleted'); } catch (err) { toast(err.message, { error: true }); }
    } else if (act === 'leave') {
      const ok = await confirmDialog({ title: 'Leave this Secret Santa?', message: '', confirmLabel: 'Leave', danger: true });
      if (!ok) return;
      try { await api('DELETE', `${base}/membership`); me = null; navigate('/', { replace: true }); } catch (err) { toast(err.message, { error: true }); }
    }
  });
}

async function loadList(id) {
  try {
    renderList(await api('GET', `/lists/${id}`));
  } catch (err) {
    $main.innerHTML = `<section class="auth-card"><h1>List not found</h1><p class="sub">${esc(err.message)}</p><a href="/" data-nav class="btn btn-dark">Back to my lists</a></section>`;
  }
}

// ---------- Add a gift from the browser extension ----------
// The Wishfolio extension opens /add?url=…&name=…&price=…&image=…&title=… with what it read from the
// product page. Blank fields are filled from the link the same way pasting a link does.
async function renderAdd() {
  const q = new URLSearchParams(location.search);
  const lists = (me.lists ?? []).filter((l) => l.role === 'owner' && l.kind !== 'santa');
  if (!lists.length) {
    $main.innerHTML = `<section class="auth-card"><h1>Add to Wishfolio</h1><p class="sub">You don't have a list yet.</p>
      <a href="/" data-nav class="btn btn-dark">Go to my lists</a></section>`;
    return;
  }
  let lastList = null;
  try { lastList = localStorage.getItem('wishfolio.addList'); } catch { /* storage off */ }
  const chosen = lists.some((l) => l.id === lastList) ? lastList : lists[0].id;
  const v = { url: q.get('url') ?? '', name: q.get('name') ?? '', price: q.get('price') ?? '', imageUrl: q.get('image') ?? '' };
  $main.innerHTML = `
    <section class="add-page">
      <h1>Add to Wishfolio</h1>
      <form id="add-form" novalidate>
        <div class="add-top">
          <div class="add-pic">${v.imageUrl ? `<img src="${esc(v.imageUrl)}" alt="">` : ICON.gift}</div>
          <div class="add-main">
            <div class="field"><label for="a-list">List</label>
              <select id="a-list" name="list">${lists.map((l) => `<option value="${esc(l.id)}" ${l.id === chosen ? 'selected' : ''}>${esc(l.title)}</option>`).join('')}</select></div>
            <div class="field"><label for="g-name">Gift</label><input id="g-name" name="name" maxlength="200" value="${esc(v.name)}"></div>
          </div>
        </div>
        <div class="field-row">
          <div class="field"><label for="g-price">Price</label><input id="g-price" name="price" inputmode="decimal" placeholder="$" value="${esc(v.price)}"></div>
          <div class="field"><label for="g-qty">How many</label><input id="g-qty" name="qty" type="number" min="1" max="99" value="1"></div>
        </div>
        <div class="field-row">
          <div class="field"><label for="g-pri">Priority</label>
            <select id="g-pri" name="priority"><option value="high">Most wanted</option><option value="normal" selected>Normal</option><option value="low">Nice to have</option></select></div>
          <div class="field"><label for="g-cat">Category</label><input id="g-cat" name="category" maxlength="40" list="gift-categories"></div>
        </div>
        <datalist id="gift-categories">${categoryOptions().map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
        <div class="field"><label for="g-notes">Notes (size, color, model…)</label><textarea id="g-notes" name="notes" maxlength="1000"></textarea></div>
        <div class="field"><label for="g-url">Link</label><input id="g-url" name="url" type="url" inputmode="url" value="${esc(v.url)}"></div>
        <div class="field"><label for="g-img">Picture link</label><input id="g-img" name="imageUrl" type="url" inputmode="url" value="${esc(v.imageUrl)}"></div>
        <p class="form-error" hidden></p>
        <div class="actions">
          <button type="button" class="btn btn-ghost" id="add-close">Cancel</button>
          <button type="submit" class="btn btn-gold">Add gift</button>
        </div>
      </form>
    </section>`;
  const form = $main.querySelector('#add-form');
  const pic = $main.querySelector('.add-pic');
  const showPic = (src) => { pic.innerHTML = src ? `<img src="${esc(src)}" alt="">` : ICON.gift; };
  form.imageUrl.addEventListener('change', () => showPic(form.imageUrl.value.trim()));
  $main.querySelector('#add-close').addEventListener('click', closeAddWindow);

  // Fill what the extension couldn't read from the page, like pasting a link does.
  const blanks = ['name', 'price', 'imageUrl'].filter((k) => !form[k].value.trim());
  if (v.url && blanks.length) {
    for (const k of blanks) form[k].placeholder = 'Looking it up…';
    try {
      const found = await api('POST', '/link-details', { url: v.url });
      for (const k of blanks) if (!form[k].value.trim() && found[k] != null) form[k].value = String(found[k]);
    } catch { /* leave them for typing */ }
    for (const k of blanks) form[k].placeholder = k === 'price' ? '$' : '';
    if (!form.name.value.trim() && q.get('title')) form.name.value = q.get('title');
    showPic(form.imageUrl.value.trim());
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    const errorEl = form.querySelector('.form-error');
    btn.disabled = true; errorEl.hidden = true;
    const { list: listId, ...gift } = Object.fromEntries(new FormData(form));
    try {
      await api('POST', `/lists/${listId}/items`, gift);
      try { localStorage.setItem('wishfolio.addList', listId); } catch { /* storage off */ }
      const title = lists.find((l) => l.id === listId)?.title ?? '';
      $main.innerHTML = `<section class="auth-card add-done">
          <h1>Added</h1><p class="sub">${esc(form.name.value || 'The gift')} is on ${esc(title)}.</p>
          <div class="actions"><a href="/list/${esc(listId)}" data-nav class="btn btn-ghost">Open the list</a>
          <button type="button" class="btn btn-gold" id="add-close">Close</button></div></section>`;
      $main.querySelector('#add-close').addEventListener('click', closeAddWindow);
    } catch (err) {
      errorEl.textContent = err.message; errorEl.hidden = false; btn.disabled = false;
    }
  });
}

function closeAddWindow() {
  window.close();
  // A tab the browser won't let a page close: go to My lists instead.
  setTimeout(() => navigate('/', { replace: true }), 300);
}

// ---------- routing ----------
async function loadMe() {
  me = await api('GET', '/me');
}

async function render() {
  const path = location.pathname;
  const session = await auth.getSession().catch(() => auth.current());
  renderNav();
  const join = /^\/join\/([A-Za-z0-9]+)$/.exec(path);
  if (!session) {
    if (join) { sessionStorage.setItem('wishfolio.returnTo', path); return renderSignIn({ joining: true }); }
    if (path === '/signin') return renderSignIn();
    if (path !== '/') { sessionStorage.setItem('wishfolio.returnTo', path + location.search); return renderSignIn(); }
    return renderWelcome();
  }
  if (!me) {
    $main.innerHTML = '<p class="loading">Loading…</p>';
    try { await loadMe(); } catch (err) { $main.innerHTML = `<p class="loading">${esc(err.message)}</p>`; return; }
    renderNav();
  }
  if (!me.profile.name) return renderNamePrompt();
  const back = sessionStorage.getItem('wishfolio.returnTo');
  if (back) { sessionStorage.removeItem('wishfolio.returnTo'); return navigate(back, { replace: true }); }
  if (path === '/signin') return navigate('/', { replace: true });
  if (join) {
    $main.innerHTML = '<p class="loading">Opening the list…</p>';
    try {
      const { listId } = await api('POST', `/join/${join[1]}`);
      me = null;
      return navigate(`/list/${listId}`, { replace: true });
    } catch (err) {
      $main.innerHTML = `<section class="auth-card"><h1>Link not working</h1><p class="sub">${esc(err.message)}</p><a href="/" data-nav class="btn btn-dark">Go to my lists</a></section>`;
      return;
    }
  }
  if (path === '/add') { listCache = null; return renderAdd(); }
  const listMatch = /^\/list\/([a-z0-9]+)$/.exec(path);
  if (listMatch) {
    if (listCache?.list.id !== listMatch[1]) { filterOpen = false; selecting = false; selected.clear(); $main.innerHTML = '<p class="loading">Loading…</p>'; }
    return loadList(listMatch[1]);
  }
  listCache = null;
  if (path !== '/') return navigate('/', { replace: true });
  await loadMe().catch(() => {});
  renderHome();
}

auth.onChange((event) => {
  if (event === 'SIGNED_IN') { me = null; render(); }
  if (event === 'SIGNED_OUT') { me = null; listCache = null; render(); }
});

if (!config.apiUrl) {
  $main.innerHTML = '<p class="loading">This copy of Wishfolio isn\'t set up yet (config.js is missing).</p>';
} else {
  render();
}
