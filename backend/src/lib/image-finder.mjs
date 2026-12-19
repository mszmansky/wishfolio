// Finds a product picture for a gift's link: the image a store publishes for link previews
// (og:image, twitter:image), or failing that a product image in the page's structured data.
// Best effort: any failure just means no picture.
//
// The link is typed by a user, so the fetch only goes to public internet addresses (never
// localhost, private networks or the cloud metadata address), follows at most 3 redirects,
// gives up after a few seconds and reads at most 1.5 MB of the page.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&#x2F;/gi, '/').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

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

/** The best picture URL in a page's HTML, or null. Pure; unit tested. */
export function extractImage(html, baseUrl) {
  const head = html.slice(0, 600_000);
  const metas = [...head.matchAll(/<meta\b[^>]*>/gi)].map((m) => attrs(m[0]));
  const meta = (...keys) => {
    for (const k of keys) {
      const hit = metas.find((a) => (a.property ?? a.name ?? a.itemprop ?? '').toLowerCase() === k && a.content);
      if (hit) return hit.content;
    }
    return null;
  };
  const candidates = [
    meta('og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src', 'image'),
  ];
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    if ((a.rel ?? '').toLowerCase() === 'image_src' && a.href) candidates.push(a.href);
  }
  // Structured data (schema.org Product): "image": "..." or ["...", ...] or { "url": "..." }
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
      candidates.push(walk(JSON.parse(m[1].trim())));
    } catch { /* not valid JSON */ }
  }
  // Amazon product pages: the main picture.
  const amazon = /id="landingImage"[^>]*data-old-hires="([^"]+)"/i.exec(head) ?? /data-old-hires="([^"]+)"[^>]*id="landingImage"/i.exec(head);
  if (amazon) candidates.push(decode(amazon[1]));

  for (const c of candidates) {
    const u = c && absolute(c, baseUrl);
    if (u) return u;
  }
  return null;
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

export function createImageFinder({ fetchImpl = fetch, resolve = (host) => lookup(host, { all: true }) } = {}) {
  async function checkHost(url) {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) throw new Error('not http');
    if (u.port && !['80', '443'].includes(u.port)) throw new Error('odd port');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const addrs = isIP(host) ? [{ address: host }] : await resolve(host);
    if (!addrs.length || !addrs.every((a) => isPublicAddress(a.address))) throw new Error('not a public address');
  }

  /** The picture for a product link, or null. Never throws. */
  return async function findImage(url) {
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
        return extractImage(await readLimited(res), current);
      }
      return null;
    } catch {
      return null;
    }
  };
}
