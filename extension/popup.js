// Wishfolio: clicking the toolbar button opens this tiny popup. It reads the gift's name, price and
// picture from the page you're on, opens wishfolio.org/add with them in a small window, and closes.
// The window is the Wishfolio website itself, so it uses your normal Wishfolio sign-in; the
// extension never sees or stores it.
const APP = 'https://wishfolio.org';
const ext = globalThis.browser?.tabs ? globalThis.browser : globalThis.chrome;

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

async function addCurrentPage() {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  let found = { url: tab.url ?? '', title: tab.title ?? '' };
  try {
    const [res] = await ext.scripting.executeScript({ target: { tabId: tab.id }, func: readGift });
    if (res?.result) found = res.result;
  } catch {
    // Pages the browser won't let extensions read: send just the link and the tab's title.
  }
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(found)) if (v) q.set(k, String(v).slice(0, 1500));
  const url = `${APP}/add?${q}`;
  // Reuse a Wishfolio window that's already open, and bring it to the front either way.
  let win = null;
  try {
    const [open] = await ext.tabs.query({ url: `${APP}/add*` });
    if (open) {
      await ext.tabs.update(open.id, { url, active: true });
      win = { id: open.windowId };
    } else {
      win = await ext.windows.create({ url, type: 'popup', width: 520, height: 760, focused: true });
    }
    await ext.windows.update(win.id, { focused: true });
    // Safari can hand focus back to the page's window as this popup closes, so ask once more.
    await new Promise((r) => setTimeout(r, 250));
    await ext.windows.update(win.id, { focused: true });
  } catch {
    if (!win) await ext.tabs.create({ url, index: tab.index + 1 });
  }
}

addCurrentPage().catch((err) => {
  document.body.textContent = `Couldn't open Wishfolio: ${err?.message ?? err}`;
}).then(() => { if (!document.body.textContent.startsWith("Couldn't")) window.close(); });
