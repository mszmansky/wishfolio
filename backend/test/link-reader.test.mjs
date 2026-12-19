import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createImageFinder, createLinkReader, extractDetails, extractImage, isPublicAddress } from '../src/lib/link-reader.mjs';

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

test('reads name and price from Open Graph and product data', () => {
  const og = `<title>Ignored</title><meta property="og:title" content="Cast Iron Dutch Oven, 6 qt | Kitchen Co">
    <meta property="og:site_name" content="Kitchen Co"><meta property="product:price:amount" content="119.95">
    <meta property="og:image" content="/d.jpg">`;
  assert.deepEqual(extractDetails(og, 'https://kitchen.co/p'), { name: 'Cast Iron Dutch Oven, 6 qt', price: 119.95, imageUrl: 'https://kitchen.co/d.jpg' });
  const ld = `<script type="application/ld+json">[{"@type":"BreadcrumbList"},{"@type":"Product","name":"Linen Duvet &amp; Shams","image":"https://x.com/l.jpg","offers":{"@type":"Offer","price":"189.00","priceCurrency":"USD"}}]</script>`;
  assert.deepEqual(extractDetails(ld, 'https://x.com/'), { name: 'Linen Duvet & Shams', price: 189, imageUrl: 'https://x.com/l.jpg' });
  const range = '<script type="application/ld+json">{"@type":"ProductGroup","name":"Socks","offers":[{"lowPrice":"12.5"}]}</script>';
  assert.equal(extractDetails(range, 'https://x.com/').price, 12.5);
  assert.deepEqual(extractDetails('<p>nothing</p>', 'https://x.com/'), { name: null, price: null, imageUrl: null });
});

test('reads an Amazon product page', () => {
  const page = `<title>Amazon.com: SofaBaton X2 Universal Remote : Electronics</title>
    <span id="productTitle" class="a-size-large">   SofaBaton X2 Universal Remote Control with HUB Charging Dock   </span>
    <span class="a-price aok-align-center" data-a-size="xl"><span class="a-offscreen">$1,099.99</span><span aria-hidden="true">...</span></span>
    <img id="landingImage" data-old-hires="https://m.media-amazon.com/images/I/61x.jpg" src="small.jpg">`;
  assert.deepEqual(extractDetails(page, 'https://www.amazon.com/dp/B0'), {
    name: 'SofaBaton X2 Universal Remote Control with HUB Charging Dock', price: 1099.99, imageUrl: 'https://m.media-amazon.com/images/I/61x.jpg',
  });
  // Without the product title element, the page title is cleaned up.
  assert.equal(extractDetails('<title>Amazon.com: Echo Dot (5th Gen) : Amazon Devices &amp; Accessories</title>', 'https://www.amazon.com/x').name, 'Echo Dot (5th Gen)');
});

test('the link reader follows a short link to the product page', async () => {
  const resolve = async () => [{ address: '52.94.236.248' }];
  const fetchImpl = async (u) => (u === 'https://a.co/d/abc'
    ? new Response('', { status: 301, headers: { location: 'https://www.amazon.com/dp/B0' } })
    : new Response('<span id="productTitle">Remote</span><span class="a-price"><span class="a-offscreen">$99.00</span></span>', { headers: { 'content-type': 'text/html' } }));
  assert.deepEqual(await createLinkReader({ fetchImpl, resolve })('https://a.co/d/abc'), { name: 'Remote', price: 99, imageUrl: null });
  assert.equal(await createImageFinder({ fetchImpl, resolve })('https://a.co/d/abc'), null);
});

test('names come out with HTML character codes turned into the real characters', () => {
  const page = (title) => `<meta property="og:title" content="${title}">`;
  assert.equal(extractDetails(page('All The World&#8217;s A Stage'), 'https://www.rush.com/a').name, 'All The World\u2019s A Stage');
  assert.equal(extractDetails(page('Rock &amp;#8211; Live'), 'https://x.com/').name, 'Rock \u2013 Live');
  assert.equal(extractDetails(page('Caf&eacute; Mug &mdash; 12&nbsp;oz &trade;'), 'https://x.com/').name, 'Caf\u00e9 Mug \u2014 12 oz \u2122');
  assert.equal(extractDetails(page('Tom &#x27;n&#X27; Jerry &quot;Box&quot;'), 'https://x.com/').name, 'Tom \'n\' Jerry "Box"');
  assert.equal(extractDetails('<title>Fish &amp; Chips</title>', 'https://x.com/').name, 'Fish & Chips');
  assert.equal(extractDetails(page('R&amp;D &unknown; &#0; ok'), 'https://x.com/').name, 'R&D &unknown; &#0; ok');
  const ld = '<script type="application/ld+json">{"@type":"Product","name":"Mother&#8217;s Day Card"}</script>';
  assert.equal(extractDetails(ld, 'https://x.com/').name, 'Mother\u2019s Day Card');
});
