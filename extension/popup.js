// Wishfolio's toolbar pop-up: reads the gift on the page you're on and adds it to one of your lists,
// right here in the pop-up. It signs in with the same email code as wishfolio.org and keeps that
// sign-in (Wishfolio's 90-day refresh token) in the extension's own storage.
const APP = 'https://wishfolio.org';
const API = `${APP}/api`;
const ext = globalThis.browser?.tabs ? globalThis.browser : globalThis.chrome;
const GIFT = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5"/></svg>';
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const store = {
  async get(k) { return (await ext.storage.local.get(k))[k]; },
  set: (k, v) => ext.storage.local.set({ [k]: v }),
  remove: (k) => ext.storage.local.remove(k),
};

let idToken = null;
let pending = null; // { email, flow, session } while a code is on its way

async function post(path, body, token) {
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: res.status, session: data.session });
  return { status: res.status, body: data };
}

async function api(method, path, body) {
  const go = () => fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${idToken}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let res = await go();
  if (res.status === 401 && await refresh()) res = await go();
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: res.status });
  return data;
}

// A fresh ID token from the stored refresh token; false if the sign-in has ended.
async function refresh() {
  const refreshToken = await store.get('refreshToken');
  if (!refreshToken) return false;
  try {
    idToken = (await post('/auth/refresh', { client: 'extension', refreshToken })).body.idToken;
    return true;
  } catch (err) {
    if (err.status === 401) { await store.remove('refreshToken'); idToken = null; }
    else throw err;
    return false;
  }
}

function show(html) { $('#app').innerHTML = html; }
function fail(form, err) {
  const el = form.querySelector('.error');
  el.textContent = err.message; el.hidden = false;
}

// ---------- signing in ----------
function signInEmail() {
  show(`
    <form id="email-form" novalidate>
      <h1>Wishfolio</h1>
      <label for="email">Email</label>
      <input id="email" type="email" autocomplete="email" required autofocus>
      <p class="error" hidden></p>
      <button type="submit" class="primary">Continue</button>
    </form>`);
  $('#email-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try {
      const { body } = await post('/auth/start', { email: $('#email').value });
      pending = { email: body.email, flow: body.flow, session: body.session };
      signInCode();
    } catch (err) { fail(e.target, err); btn.disabled = false; }
  });
}

function signInCode(note) {
  show(`
    <form id="code-form" novalidate>
      <h1>Wishfolio</h1>
      <p class="sub">${esc(note || `Code sent to ${pending.email}`)}</p>
      <label for="code">Code</label>
      <input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" required autofocus>
      <p class="error" hidden></p>
      <button type="submit" class="primary">Sign in</button>
      <button type="button" class="link" id="other">Use another email</button>
    </form>`);
  $('#other').addEventListener('click', signInEmail);
  $('#code-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      const r = await post('/auth/verify', { client: 'extension', ...pending, code: $('#code').value });
      if (r.status === 202) {
        pending = { email: r.body.email, flow: r.body.flow, session: r.body.session };
        signInCode(r.body.message);
        return;
      }
      await store.set('refreshToken', r.body.refreshToken);
      idToken = r.body.idToken;
      pending = null;
      addForm();
    } catch (err) {
      if (err.session) pending.session = err.session;
      fail(e.target, err); btn.disabled = false;
    }
  });
}

async function signOut() {
  const refreshToken = await store.get('refreshToken');
  await store.remove('refreshToken');
  idToken = null;
  post('/auth/signout', { client: 'extension', refreshToken }).catch(() => {});
  signInEmail();
}

// ---------- adding the gift ----------
async function readCurrentPage() {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  let found = { url: tab?.url ?? '', title: tab?.title ?? '' };
  try {
    const [res] = await ext.scripting.executeScript({ target: { tabId: tab.id }, func: readGift });
    if (res?.result) found = res.result;
  } catch {
    // Pages the browser won't let extensions read: just the link and the tab's title.
  }
  return found;
}

async function addForm() {
  show('<p class="loading">Reading the page…</p>');
  let me; let gift;
  try {
    [me, gift] = await Promise.all([api('GET', '/me'), readCurrentPage()]);
  } catch (err) {
    if (err.status === 401) return signInEmail();
    return show(`<p class="error">${esc(err.message)}</p>`);
  }
  const lists = (me.lists ?? []).filter((l) => l.role === 'owner' && l.kind !== 'santa');
  if (!lists.length) {
    return show(`<h1>Wishfolio</h1><p class="sub">You don't have a list yet.</p>
      <a class="primary button" href="${APP}/" target="_blank">Open Wishfolio</a>`);
  }
  const last = await store.get('lastList');
  const chosen = lists.some((l) => l.id === last) ? last : lists[0].id;
  show(`
    <form id="add-form" novalidate>
      <label for="list" class="first">List</label>
      <select id="list" name="list">${lists.map((l) => `<option value="${esc(l.id)}" ${l.id === chosen ? 'selected' : ''}>${esc(l.title)}</option>`).join('')}</select>
      <div class="top">
        <div class="pic">${gift.image ? `<img src="${esc(gift.image)}" alt="">` : GIFT}</div>
        <div class="grow">
          <label for="name">Gift</label>
          <textarea id="name" name="name" rows="3" maxlength="200">${esc(gift.name)}</textarea>
        </div>
      </div>
      <div class="row">
        <div><label for="price">Price</label><input id="price" name="price" inputmode="decimal" placeholder="$" value="${esc(gift.price)}"></div>
        <div><label for="qty">How many</label><input id="qty" name="qty" type="number" min="1" max="99" value="1"></div>
      </div>
      <div class="row">
        <div><label for="priority">Priority</label>
          <select id="priority" name="priority"><option value="high">Most wanted</option><option value="normal" selected>Normal</option><option value="low">Nice to have</option></select></div>
        <div><label for="category">Category</label><input id="category" name="category" maxlength="40"></div>
      </div>
      <label for="notes">Notes</label>
      <input id="notes" name="notes" maxlength="1000" placeholder="Size, color, model…">
      <input type="hidden" name="url" value="${esc(gift.url)}">
      <input type="hidden" name="imageUrl" value="${esc(gift.image)}">
      <p class="error" hidden></p>
      <button type="submit" class="primary">Add gift</button>
      <div class="foot"><span>${esc(me.profile?.email ?? '')}</span><button type="button" class="link" id="signout">Sign out</button></div>
    </form>`);
  const form = $('#add-form');
  $('#signout').addEventListener('click', signOut);

  // Whatever the page didn't show, look up from the link, like pasting a link on wishfolio.org.
  const blanks = ['name', 'price', 'imageUrl'].filter((k) => !form[k].value.trim());
  if (gift.url && blanks.length) {
    api('POST', '/link-details', { url: gift.url }).then((found) => {
      for (const k of blanks) if (!form[k].value.trim() && found[k] != null) form[k].value = String(found[k]);
      if (!form.name.value.trim()) form.name.value = gift.title ?? '';
      if (form.imageUrl.value && !form.querySelector('.pic img')) form.querySelector('.pic').innerHTML = `<img src="${esc(form.imageUrl.value)}" alt="">`;
    }).catch(() => { if (!form.name.value.trim()) form.name.value = gift.title ?? ''; });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]'); btn.disabled = true;
    const { list, ...item } = Object.fromEntries(new FormData(form));
    try {
      await api('POST', `/lists/${list}/items`, item);
      await store.set('lastList', list);
      const title = lists.find((l) => l.id === list)?.title ?? '';
      show(`<div class="done"><div class="check">✓</div><h1>Added</h1><p class="sub">On ${esc(title)}</p>
        <a class="link" href="${APP}/list/${esc(list)}" target="_blank">Open the list</a></div>`);
      setTimeout(() => window.close(), 1800);
    } catch (err) { fail(form, err); btn.disabled = false; }
  });
}

// Runs inside the product page. Only reads it; returns plain text values.
// No per-shop rules: first the standard product tags shops publish for search engines and sharing
// (schema.org data, microdata, Open Graph), then what the page visibly shows: the biggest picture
// and the most prominent price near the top.
function readGift() {
  const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
  const meta = (sel) => clean(document.querySelector(sel)?.getAttribute('content'));
  const num = (s) => { const m = /\d[\d,]*(?:\.\d{1,2})?/.exec(String(s ?? '').replace(/\s/g, '')); return m ? m[0].replace(/,/g, '') : ''; };
  const abs = (u) => { try { return u ? new URL(u, location.href).href : ''; } catch { return ''; } };
  const real = (u) => (u && !u.startsWith('data:') ? u : '');

  // 1. Standard product data.
  let product = null;
  const visit = (node) => {
    if (!node || typeof node !== 'object' || product) return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (/\bProduct\b/i.test([].concat(node['@type'] ?? []).join(' '))) { product = node; return; }
    visit(node['@graph']);
  };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { visit(JSON.parse(s.textContent)); } catch { /* not JSON */ }
  }
  const offer = product && [].concat(product.offers ?? [])[0];
  const ldImage = product && [].concat(product.image ?? [])[0];
  const micro = document.querySelector('[itemtype*="schema.org/Product" i]');

  // 2. What the page shows. Only things a person can see, near the top of the page.
  const top = window.innerHeight * 1.6;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && r.top + scrollY < top && st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05;
  };
  const heading = [...document.querySelectorAll('h1')].find(shown);

  let bigImage = '';
  let bestArea = 200 * 200;
  for (const img of document.images) {
    if (!shown(img)) continue;
    const r = img.getBoundingClientRect();
    const area = r.width * r.height;
    if (area > bestArea && r.width < innerWidth * 0.95) { bestArea = area; bigImage = real(img.currentSrc || img.src); }
  }

  // The price shown largest near the top (and nearest the product name on a tie).
  const PRICE = /^(?:now|sale|price|our price|from)?:?\s*[$£€]\s?\d[\d,]*(?:\.\d{2})?$/i;
  let shownPrice = '';
  let best = -1;
  for (const el of document.querySelectorAll('span, div, p, ins, strong, b, bdi, data, [itemprop="price"]')) {
    const t = clean(el.innerText);
    if (t.length > 24 || !PRICE.test(t) || el.closest('del, s, strike, [class*="was" i], [class*="strike" i], [class*="old" i]') || !shown(el)) continue;
    const size = parseFloat(getComputedStyle(el).fontSize) || 0;
    const near = heading ? Math.abs(el.getBoundingClientRect().top - heading.getBoundingClientRect().top) : 0;
    const score = size * 1000 - near;
    if (score > best) { best = score; shownPrice = num(t); }
  }

  const name = clean(product?.name) || clean(micro?.querySelector('[itemprop="name"]')?.textContent)
    || meta('meta[property="og:title"]') || clean(heading?.innerText);
  const price = num(offer?.price ?? offer?.lowPrice ?? offer?.priceSpecification?.price)
    || num(micro?.querySelector('[itemprop="price"]')?.getAttribute('content'))
    || num(meta('meta[property="product:price:amount"]') || meta('meta[property="og:price:amount"]'))
    || shownPrice;
  const image = real(abs(typeof ldImage === 'string' ? ldImage : ldImage?.url ?? ldImage?.contentUrl))
    || bigImage
    || real(abs(meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]')));
  const url = document.querySelector('link[rel="canonical"]')?.href || location.href;
  return { url, name, price, image, title: clean(document.title) };
}

(async () => {
  try {
    if (await store.get('refreshToken') && await refresh()) return addForm();
    signInEmail();
  } catch (err) {
    show(`<p class="error">${esc(err.message)}</p>`);
  }
})();
