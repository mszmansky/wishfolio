// Wishfolio: clicking the toolbar button opens this tiny popup. It reads the gift's name, price and
// picture from the page you're on, opens wishfolio.org/add with them in a small window, and closes.
// The window is the Wishfolio website itself, so it uses your normal Wishfolio sign-in; the
// extension never sees or stores it.
const APP = 'https://wishfolio.org';
const ext = globalThis.browser?.tabs ? globalThis.browser : globalThis.chrome;

// Runs inside the product page. Only reads it; returns plain text values.
function readGift() {
  const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
  const meta = (sel) => clean(document.querySelector(sel)?.getAttribute('content'));
  const num = (s) => { const m = /\d[\d,]*(?:\.\d{1,2})?/.exec(String(s ?? '').replace(/\s/g, '')); return m ? m[0].replace(/,/g, '') : ''; };
  const abs = (u) => { try { return u ? new URL(u, location.href).href : ''; } catch { return ''; } };

  // Structured product data (most shops have it).
  let product = null;
  const visit = (node) => {
    if (!node || typeof node !== 'object' || product) return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    const type = [].concat(node['@type'] ?? []).join(' ');
    if (/\bProduct\b/i.test(type)) { product = node; return; }
    visit(node['@graph']);
  };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { visit(JSON.parse(s.textContent)); } catch { /* not JSON */ }
  }
  const offer = product && [].concat(product.offers ?? [])[0];
  const ldImage = product && [].concat(product.image ?? [])[0];

  // Amazon's own page parts.
  const amzImg = document.querySelector('#landingImage, #imgBlkFront, #ebooksImgBlkFront');
  const amzPrice = document.querySelector('#corePrice_feature_div .a-offscreen, #corePriceDisplay_desktop_feature_div .a-offscreen, .a-price .a-offscreen, #price');

  const name = clean(product?.name) || clean(document.querySelector('#productTitle')?.textContent);
  const price = num(offer?.price ?? offer?.lowPrice ?? offer?.priceSpecification?.price)
    || num(meta('meta[property="product:price:amount"]') || meta('meta[property="og:price:amount"]'))
    || num(document.querySelector('[itemprop="price"]')?.getAttribute('content'))
    || num(amzPrice?.textContent);
  const image = abs(amzImg?.getAttribute('data-old-hires') || amzImg?.getAttribute('src'))
    || abs(typeof ldImage === 'string' ? ldImage : ldImage?.url ?? ldImage?.contentUrl);
  const title = meta('meta[property="og:title"]') || clean(document.title);
  const url = document.querySelector('link[rel="canonical"]')?.href || location.href;
  return { url, name, price, image: image.startsWith('data:') ? '' : image, title };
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
  try {
    await ext.windows.create({ url, type: 'popup', width: 520, height: 760 });
  } catch {
    await ext.tabs.create({ url, index: tab.index + 1 });
  }
}

addCurrentPage().catch((err) => {
  document.body.textContent = `Couldn't open Wishfolio: ${err?.message ?? err}`;
}).then(() => { if (!document.body.textContent.startsWith("Couldn't")) window.close(); });
