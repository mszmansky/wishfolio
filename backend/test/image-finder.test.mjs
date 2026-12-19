import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createImageFinder, extractImage, isPublicAddress } from '../src/lib/image-finder.mjs';

test('finds og:image, in either attribute order, and makes it absolute https', () => {
  assert.equal(extractImage('<meta property="og:image" content="https://cdn.shop.com/a.jpg">', 'https://shop.com/p'), 'https://cdn.shop.com/a.jpg');
  assert.equal(extractImage('<meta content="/img/b.png?w=800&amp;h=800" property="og:image" />', 'https://shop.com/p/1'), 'https://shop.com/img/b.png?w=800&h=800');
  assert.equal(extractImage("<meta name='twitter:image' content='http://shop.com/c.jpg'>", 'https://shop.com/'), 'https://shop.com/c.jpg');
});

test('falls back to structured data, image_src and the Amazon main picture', () => {
  const ld = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Mixer","image":["https://img.x.com/m1.jpg","https://img.x.com/m2.jpg"]}</script>';
  assert.equal(extractImage(ld, 'https://x.com/'), 'https://img.x.com/m1.jpg');
  const graph = '<script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":"Product","image":{"url":"/p.jpg"}}]}</script>';
  assert.equal(extractImage(graph, 'https://x.com/a/'), 'https://x.com/p.jpg');
  assert.equal(extractImage('<link rel="image_src" href="//cdn.x.com/i.jpg">', 'https://x.com/'), 'https://cdn.x.com/i.jpg');
  assert.equal(extractImage('<img alt="" id="landingImage" data-old-hires="https://m.media-amazon.com/images/I/81.jpg" src="x">', 'https://www.amazon.com/dp/1'), 'https://m.media-amazon.com/images/I/81.jpg');
  assert.equal(extractImage('<html><title>No pictures</title></html>', 'https://x.com/'), null);
  assert.equal(extractImage('<meta property="og:image" content="javascript:alert(1)">', 'https://x.com/'), null);
});

test('only public addresses count', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.5', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1', '::ffff:127.0.0.1', '100.64.0.1']) {
    assert.equal(isPublicAddress(ip), false, ip);
  }
  for (const ip of ['8.8.8.8', '151.101.1.1', '2606:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
});

function page(html, { status = 200, type = 'text/html; charset=utf-8', location } = {}) {
  return new Response(html, { status, headers: { 'content-type': type, ...(location ? { location } : {}) } });
}

test('fetches the page, follows redirects, and refuses private addresses', async () => {
  const hosts = { 'shop.com': '151.101.1.1', 'www.shop.com': '151.101.1.2', 'evil.com': '127.0.0.1' };
  const resolve = async (h) => (hosts[h] ? [{ address: hosts[h] }] : []);
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url === 'https://shop.com/p') return page('', { status: 301, location: 'https://www.shop.com/p' });
    if (url === 'https://www.shop.com/p') return page('<meta property="og:image" content="/big.jpg">');
    if (url === 'https://shop.com/to-evil') return page('', { status: 302, location: 'https://evil.com/x' });
    return page('not found', { status: 404 });
  };
  const find = createImageFinder({ fetchImpl, resolve });
  assert.equal(await find('https://shop.com/p'), 'https://www.shop.com/big.jpg');
  assert.equal(await find('https://evil.com/x'), null);
  assert.equal(await find('https://shop.com/to-evil'), null);
  assert.ok(!seen.includes('https://evil.com/x'), 'never fetched the private address');
  assert.equal(await find('http://169.254.169.254/latest/meta-data'), null);
  assert.equal(await find('https://shop.com:8443/p'), null);
  assert.equal(await find('https://shop.com/missing'), null);
});
