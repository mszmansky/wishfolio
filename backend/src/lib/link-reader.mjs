// Reads a gift's product page: its name, price and picture, from what stores publish for link
// previews and search engines (Open Graph tags, schema.org Product data) and Amazon's own page
// elements. Best effort: anything not found is simply left out.
//
// The link is typed by a user, so the fetch only goes to public internet addresses (never
// localhost, private networks or the cloud metadata address), follows at most 3 redirects,
// gives up after a few seconds and reads at most 1.5 MB of the page.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;

// HTML character references: numbered ones (&#8217; &#x2019;) and the named ones product pages
// use. Pages sometimes double-encode (&amp;#8217;), so a second pass catches those.
const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  lsquo: '\u2018', rsquo: '\u2019', sbquo: '\u201A', ldquo: '\u201C', rdquo: '\u201D', bdquo: '\u201E',
  ndash: '\u2013', mdash: '\u2014', hellip: '\u2026', bull: '\u2022', middot: '\u00B7', prime: '\u2032', Prime: '\u2033',
  trade: '\u2122', reg: '\u00AE', copy: '\u00A9', deg: '\u00B0', times: '\u00D7', divide: '\u00F7', frac12: '\u00BD', frac14: '\u00BC', frac34: '\u00BE',
  cent: '\u00A2', pound: '\u00A3', euro: '\u20AC', yen: '\u00A5', sect: '\u00A7', para: '\u00B6', laquo: '\u00AB', raquo: '\u00BB',
  iexcl: '\u00A1', iquest: '\u00BF', szlig: '\u00DF', ntilde: '\u00F1', Ntilde: '\u00D1', ccedil: '\u00E7', Ccedil: '\u00C7',
};
// Accented letters: &eacute; &Uuml; ...
for (const [mark, combining] of Object.entries({ acute: '\u0301', grave: '\u0300', circ: '\u0302', uml: '\u0308', tilde: '\u0303', ring: '\u030A' })) {
  for (const l of 'aeiouyAEIOUYn') NAMED[`${l}${mark}`] = (l + combining).normalize('NFC');
}
function decodeOnce(s) {
  return s.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,8});/gi, (m, ref) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : m;
    }
    return NAMED[ref] ?? m;
  });
}
const decode = (s) => {
  const once = decodeOnce(s);
  return /&(#\d|#x|[a-z]+;)/i.test(once) ? decodeOnce(once) : once;
};

function attrs(tag) {
  const out = {};
  for (const m of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? '');
  }
  return out;
}

function absolute(src, base) {
  try {
    const u = new URL(src.trim(), base);
    if (u.protocol === 'http:') u.protocol = 'https:'; // the site is https; mixed content wouldn't show
    return u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
}

// A site-wide picture rather than this page's: the theme's or a logo, placeholder or default.
const GENERIC = /\/(themes?|assets|static|skin|branding)\/|(^|[^a-z])(logos?|placeholder|default|favicon|sprites?)([^a-z]|$)|share[-_]?image|og[-_]?image|social[-_]?(card|share)/i;
// Whole words only, so "blanket" or "starfish" aren't mistaken for "blank" or "star".
const NOT_PRODUCT = /(^|[^a-z])(logos?|icons?|sprites?|avatars?|badges?|banners?|spinner|loader|pixel|tracking|blank|spacer|placeholder|flags?|payments?|ratings?|stars?|arrows?|social|facebook|twitter|instagram|youtube|pinterest)([^a-z]|$)|\.svg(\?|$)|\.gif(\?|$)/i;
const words = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2 && !['the', 'and', 'for', 'with', 'from', 'cover', 'jpg', 'jpeg', 'png', 'webp', 'image', 'img', 'www', 'com', 'wp', 'content', 'uploads'].includes(w));

/** The picture in the page body that best matches the product, or null. */
function contentImage(head, baseUrl, name) {
  const want = new Set(words(name));
  let best = null;
  let i = 0;
  for (const m of head.matchAll(/<img\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const srcset = (a['data-srcset'] || a.srcset || '').split(',').map((x) => x.trim().split(/\s+/)).filter((x) => x[0]);
    const biggest = srcset.sort((x, y) => (parseFloat(y[1]) || 0) - (parseFloat(x[1]) || 0))[0]?.[0];
    const src = [a['data-src'], a['data-lazy-src'], a['data-original'], a.src, biggest].find((x) => x && !x.startsWith('data:'));
    const url = src && absolute(src, baseUrl);
    if (!url || NOT_PRODUCT.test(url) || GENERIC.test(url)) continue;
    const w = parseInt(a.width, 10);
    const h = parseInt(a.height, 10);
    if ((w && w < 150) || (h && h < 150)) continue;
    const label = `${a.alt ?? ''} ${a.title ?? ''} ${decodeURIComponent(new URL(url).pathname.split('/').pop())}`;
    // Each product-name word counts once, however often the alt text and file name repeat it.
    const matched = new Set(words(label).filter((x) => want.has(x))).size;
    let score = matched * 3;
    if (/(^|[^a-z])(front|cover|main|hero|product|primary|featured|large)([^a-z]|$)/i.test(label)) score += 2;
    // A back or rear view is never the picture we want while a front one exists.
    if (/(^|[^a-z])(back|rear|reverse|inside|inner|interior)([^a-z]|$)/i.test(label)) score -= 20;
    if (/(^|[^a-z])(thumb|thumbnail|small|mini|tiny)([^a-z]|$)/i.test(label)) score -= 3;
    if (/\/uploads\/|\/products?\/|\/images?\/|cdn/i.test(url)) score += 1;
    score -= i++ * 0.01; // earlier on the page wins a tie
    if (matched && (!best || score > best.score)) best = { url, score };
  }
  return best?.url ?? null;
}

/** The best picture URL in a page's HTML, or null. Pure; unit tested.
 * `name` (the product name, when known) helps pick the right picture out of the page body. */
export function extractImage(html, baseUrl, name) {
  const head = html.slice(0, 1_500_000);
  const metas = [...head.matchAll(/<meta\b[^>]*>/gi)].map((m) => attrs(m[0]));
  const meta = (...keys) => {
    for (const k of keys) {
      const hit = metas.find((a) => (a.property ?? a.name ?? a.itemprop ?? '').toLowerCase() === k && a.content);
      if (hit) return hit.content;
    }
    return null;
  };
  // Amazon product pages: the main picture.
  const amazon = /id="landingImage"[^>]*data-old-hires="([^"]+)"/i.exec(head) ?? /data-old-hires="([^"]+)"[^>]*id="landingImage"/i.exec(head);
  // Structured data (schema.org Product): "image": "..." or ["...", ...] or { "url": "..." }
  let ld = null;
  for (const m of head.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = (node) => {
        if (!node || typeof node !== 'object') return null;
        if (Array.isArray(node)) { for (const n of node) { const r = walk(n); if (r) return r; } return null; }
        const img = node.image;
        if (img) {
          if (typeof img === 'string') return img;
          if (Array.isArray(img) && img.length) return typeof img[0] === 'string' ? img[0] : img[0]?.url;
          if (img.url) return img.url;
        }
        return walk(node['@graph']);
      };
      ld ??= walk(JSON.parse(m[1].trim()));
    } catch { /* not valid JSON */ }
  }
  const preview = meta('og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src', 'image');
  let linkImage = null;
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    if ((a.rel ?? '').toLowerCase() === 'image_src' && a.href) linkImage = a.href;
  }
  const real = (u) => u && !GENERIC.test(u);
  // Specific product pictures first; a site-wide default preview picture only as a last resort.
  const candidates = [
    amazon && decode(amazon[1]),
    real(ld) && ld,
    real(preview) && preview,
    real(linkImage) && linkImage,
    contentImage(head, baseUrl, name ?? meta('og:title', 'twitter:title') ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1]),
    ld, preview, linkImage,
  ];
  for (const c of candidates) {
    const u = c && absolute(c, baseUrl);
    if (u) return u;
  }
  return null;
}

const text = (s) => decode(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

function toPrice(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(/[^0-9.,]/g, '').replace(/,(?=\d{3}\b)/g, '').replace(/,/g, '.'));
  return Number.isFinite(n) && n > 0 && n < 1_000_000 ? Math.round(n * 100) / 100 : null;
}

function jsonLdProducts(head) {
  const out = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const type = [].concat(node['@type'] ?? []).map(String);
    if (type.some((t) => /^(Product|ProductGroup|IndividualProduct)$/i.test(t))) out.push(node);
    walk(node['@graph']);
  };
  for (const m of head.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { walk(JSON.parse(m[1].trim())); } catch { /* not valid JSON */ }
  }
  return out;
}

function offerPrice(offers) {
  for (const o of [].concat(offers ?? [])) {
    const p = toPrice(o?.price ?? o?.lowPrice ?? o?.priceSpecification?.price);
    if (p) return p;
  }
  return null;
}

/** Name, price and picture from a product page's HTML. Pure; unit tested. */
// Shops that block automated visitors answer with a "prove you're human" page instead of the
// product. Its title would otherwise become the gift's name.
const BOT_CHECK = /robot or human|are you a (?:robot|human)|verify (?:you are|you're) (?:a )?human|access denied|just a moment|attention required|pardon our interruption|captcha|security check|request blocked|unusual traffic/i;

export function extractDetails(html, baseUrl) {
  const head = html.slice(0, 1_500_000);
  const pageTitle = text(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1]);
  if (pageTitle && BOT_CHECK.test(pageTitle) && !jsonLdProducts(head).length) return { name: null, price: null, imageUrl: null };
  const metas = [...head.matchAll(/<meta\b[^>]*>/gi)].map((m) => attrs(m[0]));
  const meta = (...keys) => {
    for (const k of keys) {
      const hit = metas.find((a) => (a.property ?? a.name ?? a.itemprop ?? '').toLowerCase() === k && a.content);
      if (hit) return hit.content;
    }
    return null;
  };
  const products = jsonLdProducts(head);
  const amazonTitle = /<span[^>]*id="productTitle"[^>]*>([\s\S]*?)<\/span>/i.exec(head)?.[1];
  const amazonPrice = /<span[^>]*class="a-price[^"]*"[^>]*>\s*<span class="a-offscreen">([^<]+)<\/span>/i.exec(head)?.[1]
    ?? /id="priceblock_(?:our|deal)price"[^>]*>([^<]+)</i.exec(head)?.[1];

  let name = text(amazonTitle) || products.map((p) => text(p.name)).find(Boolean) || text(meta('og:title', 'twitter:title'))
    || text(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1]);
  if (name) {
    const site = text(meta('og:site_name'));
    name = name.replace(/^Amazon\.com\s*:\s*/i, '').replace(/\s*:\s*[^:]{2,40}$/, (m) => (/amazon/i.test(baseUrl) ? '' : m));
    if (site) name = name.replace(new RegExp(`\\s*[|\\-–—]\\s*${site.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i'), '');
    name = name.slice(0, 200).trim() || null;
  }

  const price = toPrice(amazonPrice) ?? products.map((p) => offerPrice(p.offers)).find(Boolean)
    ?? toPrice(meta('product:price:amount', 'og:price:amount', 'price')) ?? null;

  return { name: name || null, price, imageUrl: extractImage(html, baseUrl, name) };
}

// Private, loopback, link-local and other non-public addresses.
export function isPublicAddress(ip) {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    return true;
  }
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v === '::' || v === '::1') return false;
    if (v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb')) return false;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (mapped) return isPublicAddress(mapped[1]);
    return true;
  }
  return false;
}

async function readLimited(res) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let total = 0;
  while (total < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  reader.cancel().catch(() => {});
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

export function createLinkReader({ fetchImpl = fetch, resolve = (host) => lookup(host, { all: true }) } = {}) {
  async function checkHost(url) {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) throw new Error('not http');
    if (u.port && !['80', '443'].includes(u.port)) throw new Error('odd port');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const addrs = isIP(host) ? [{ address: host }] : await resolve(host);
    if (!addrs.length || !addrs.every((a) => isPublicAddress(a.address))) throw new Error('not a public address');
  }

  /** { name, price, imageUrl } for a product link (each null if not found), or null if the page
   * couldn't be read. Never throws. */
  return async function readLink(url) {
    try {
      const deadline = AbortSignal.timeout(TIMEOUT_MS);
      let current = url;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        await checkHost(current);
        const res = await fetchImpl(current, {
          redirect: 'manual',
          signal: deadline,
          headers: {
            'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
            accept: 'text/html,application/xhtml+xml',
            'accept-language': 'en-US,en;q=0.9',
          },
        });
        if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
          current = new URL(res.headers.get('location'), current).href;
          continue;
        }
        if (!res.ok || !/html/i.test(res.headers.get('content-type') ?? '')) return null;
        return extractDetails(await readLimited(res), current);
      }
      return null;
    } catch {
      return null;
    }
  };
}

/** Just the picture, for callers that only need that. */
export function createImageFinder(opts) {
  const read = createLinkReader(opts);
  return async (url) => (await read(url))?.imageUrl ?? null;
}
