import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.mjs';

// A list owned by Sarah, shared with Alex and Jenna.
async function wedding() {
  const ctx = setup();
  const sarah = ctx.as('sarah');
  const alex = ctx.as('alex');
  const jenna = ctx.as('jenna');
  await sarah('PUT', '/me', { name: 'Sarah' });
  await alex('PUT', '/me', { name: 'Alex M.' });
  await jenna('PUT', '/me', { name: 'Jenna K.' });
  const created = await sarah('POST', '/lists', { title: 'Sarah & Tom', occasion: 'Wedding', eventDate: '2027-06-14' });
  assert.equal(created.status, 201);
  const listId = created.body.list.id;
  const code = created.body.list.shareCode;
  let r = await sarah('POST', `/lists/${listId}/items`, { name: 'Stand mixer', price: '$449.00', qty: 1, priority: 'high' });
  const mixer = r.body.items[0].id;
  r = await sarah('POST', `/lists/${listId}/items`, { name: 'Place settings', price: 32, qty: 8 });
  const plates = r.body.items.find((i) => i.name === 'Place settings').id;
  assert.equal((await alex('POST', `/join/${code}`)).body.role, 'buyer');
  assert.equal((await jenna('POST', `/join/${code}`)).body.role, 'buyer');
  return { ...ctx, sarah, alex, jenna, listId, code, mixer, plates };
}

test('owners never receive anything about reservations', async () => {
  const w = await wedding();
  await w.alex('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, { qty: 1 });
  await w.jenna('PUT', `/lists/${w.listId}/items/${w.plates}/reservation`, { qty: 3, status: 'purchased' });

  const owner = await w.sarah('GET', `/lists/${w.listId}`);
  assert.equal(owner.status, 200);
  assert.equal(owner.body.role, 'owner');
  for (const word of ['Alex', 'Jenna', 'reserved', 'purchased', 'taken', 'others', 'mine', 'left']) {
    assert.ok(!owner.raw.includes(word), `owner response mentions "${word}"`);
  }
  assert.deepEqual(Object.keys(owner.body.items[0]).sort(),
    ['category', 'createdAt', 'id', 'imageUrl', 'name', 'notes', 'price', 'priority', 'qty', 'received', 'url']);
});

test('buyers see each other\'s reservations and what is left', async () => {
  const w = await wedding();
  await w.alex('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, {});
  await w.jenna('PUT', `/lists/${w.listId}/items/${w.plates}/reservation`, { qty: 3 });
  const v = (await w.jenna('GET', `/lists/${w.listId}`)).body;
  assert.equal(v.role, 'buyer');
  const mixer = v.items.find((i) => i.id === w.mixer);
  assert.equal(mixer.status, 'reserved');
  assert.deepEqual(mixer.others, [{ name: 'Alex M.', qty: 1, status: 'reserved' }]);
  assert.equal(mixer.mine, null);
  const plates = v.items.find((i) => i.id === w.plates);
  assert.equal(plates.left, 5);
  assert.deepEqual(plates.mine, { qty: 3, status: 'reserved' });
  assert.equal(plates.status, 'available');
  assert.ok(!JSON.stringify(v.list).includes('@'), 'buyers do not see owner emails');
});

test('a gift cannot be reserved past the quantity wanted', async () => {
  const w = await wedding();
  assert.equal((await w.alex('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, {})).status, 200);
  const r = await w.jenna('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, {});
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'sold_out');
  assert.equal((await w.jenna('PUT', `/lists/${w.listId}/items/${w.plates}/reservation`, { qty: 8 })).status, 200);
  assert.equal((await w.alex('PUT', `/lists/${w.listId}/items/${w.plates}/reservation`, { qty: 1 })).status, 409);
  // Jenna lowers hers; Alex can then take some.
  await w.jenna('PUT', `/lists/${w.listId}/items/${w.plates}/reservation`, { qty: 6 });
  assert.equal((await w.alex('PUT', `/lists/${w.listId}/items/${w.plates}/reservation`, { qty: 2 })).status, 200);
  const v = (await w.alex('GET', `/lists/${w.listId}`)).body.items.find((i) => i.id === w.plates);
  assert.equal(v.left, 0);
});

test('releasing gives the quantity back; marking bought keeps it', async () => {
  const w = await wedding();
  await w.alex('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, {});
  await w.alex('DELETE', `/lists/${w.listId}/items/${w.mixer}/reservation`);
  assert.equal((await w.jenna('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, {})).status, 200);
  await w.jenna('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, { status: 'purchased' });
  const item = (await w.alex('GET', `/lists/${w.listId}`)).body.items.find((i) => i.id === w.mixer);
  assert.equal(item.status, 'purchased');
});

test('owners cannot reserve, and buyers cannot edit the list', async () => {
  const w = await wedding();
  assert.equal((await w.sarah('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, {})).status, 403);
  assert.equal((await w.alex('POST', `/lists/${w.listId}/items`, { name: 'Sneaky' })).status, 403);
  assert.equal((await w.alex('PUT', `/lists/${w.listId}`, { title: 'Mine now' })).status, 403);
  assert.equal((await w.alex('DELETE', `/lists/${w.listId}`)).status, 403);
  assert.equal((await w.alex('POST', `/lists/${w.listId}/share-code`)).status, 403);
});

test('people not on the list get nothing', async () => {
  const w = await wedding();
  const stranger = w.as('stranger');
  assert.equal((await stranger('GET', `/lists/${w.listId}`)).status, 404);
  assert.equal((await stranger('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, {})).status, 404);
  assert.equal((await stranger('POST', '/join/notarealcode')).status, 404);
});

test('a new share code stops the old link from working', async () => {
  const w = await wedding();
  const fresh = (await w.sarah('POST', `/lists/${w.listId}/share-code`)).body.list.shareCode;
  assert.notEqual(fresh, w.code);
  assert.equal((await w.as('late')('POST', `/join/${w.code}`)).status, 404);
  assert.equal((await w.as('late')('POST', `/join/${fresh}`)).status, 200);
  // People who already joined keep their access.
  assert.equal((await w.alex('GET', `/lists/${w.listId}`)).status, 200);
});

test('a removed gift stays visible only to the buyer who reserved it', async () => {
  const w = await wedding();
  await w.alex('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, {});
  const owner = await w.sarah('DELETE', `/lists/${w.listId}/items/${w.mixer}`);
  assert.ok(!owner.body.items.some((i) => i.id === w.mixer));
  const alexView = (await w.alex('GET', `/lists/${w.listId}`)).body.items.find((i) => i.id === w.mixer);
  assert.equal(alexView.removed, true);
  assert.ok(!(await w.jenna('GET', `/lists/${w.listId}`)).body.items.some((i) => i.id === w.mixer));
  // Once Alex lets it go, it's gone for good.
  await w.alex('DELETE', `/lists/${w.listId}/items/${w.mixer}/reservation`);
  assert.ok(!(await w.alex('GET', `/lists/${w.listId}`)).body.items.some((i) => i.id === w.mixer));
  assert.equal(await w.repo.get(`LIST#${w.listId}`, `ITEM#${w.mixer}`), null);
});

test('a co-owner invited by email becomes an owner and sees no reservations', async () => {
  const w = await wedding();
  await w.alex('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, {});
  const r = await w.sarah('POST', `/lists/${w.listId}/owners`, { email: 'Tom@Example.com' });
  assert.deepEqual(r.body.list.pendingOwners, ['tom@example.com']);
  assert.equal(w.mailer.sent.length, 1);
  assert.equal(w.mailer.sent[0].to, 'tom@example.com');
  const tom = w.as('tom', 'tom@example.com');
  const me = (await tom('GET', '/me')).body;
  assert.deepEqual(me.lists.map((l) => [l.id, l.role]), [[w.listId, 'owner']]);
  const view = await tom('GET', `/lists/${w.listId}`);
  assert.equal(view.body.role, 'owner');
  assert.ok(!view.raw.includes('Alex'));
  assert.deepEqual(view.body.list.pendingOwners, []);
  assert.equal(view.body.list.owners.length, 2);
});

test('a buyer who opens the share link of their own list gets the owner view', async () => {
  const w = await wedding();
  assert.equal((await w.sarah('POST', `/join/${w.code}`)).body.role, 'owner');
});

test('leaving a list releases unbought reservations', async () => {
  const w = await wedding();
  await w.alex('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, {});
  await w.alex('PUT', `/lists/${w.listId}/items/${w.plates}/reservation`, { qty: 2, status: 'purchased' });
  assert.equal((await w.alex('DELETE', `/lists/${w.listId}/membership`)).status, 204);
  assert.equal((await w.alex('GET', `/lists/${w.listId}`)).status, 404);
  const items = (await w.jenna('GET', `/lists/${w.listId}`)).body.items;
  assert.equal(items.find((i) => i.id === w.mixer).status, 'available');
  assert.equal(items.find((i) => i.id === w.plates).left, 6);
});

test('the last owner cannot leave; deleting a list removes it for everyone', async () => {
  const w = await wedding();
  assert.equal((await w.sarah('DELETE', `/lists/${w.listId}/membership`)).status, 400);
  assert.equal((await w.sarah('DELETE', `/lists/${w.listId}`)).status, 204);
  assert.equal((await w.alex('GET', '/me')).body.lists.length, 0);
  assert.equal((await w.alex('GET', `/lists/${w.listId}`)).status, 404);
  assert.equal(w.repo.rows.size, 3, 'only the three profiles are left');
});

test('home lists both kinds of lists', async () => {
  const w = await wedding();
  await w.alex('POST', '/lists', { title: "Alex's birthday" });
  const lists = (await w.alex('GET', '/me')).body.lists;
  assert.deepEqual(lists.map((l) => l.role).sort(), ['buyer', 'owner']);
  assert.deepEqual(lists.find((l) => l.role === 'buyer').ownerNames, ['Sarah']);
});

test('input is checked', async () => {
  const w = await wedding();
  assert.equal((await w.sarah('POST', '/lists', {})).status, 400);
  assert.equal((await w.sarah('POST', `/lists/${w.listId}/items`, { name: 'x', qty: 0 })).status, 400);
  assert.equal((await w.sarah('POST', `/lists/${w.listId}/items`, { name: 'x', url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await w.sarah('POST', `/lists/${w.listId}/items`, { name: 'x', price: 'lots' })).status, 400);
  const ok = await w.sarah('POST', `/lists/${w.listId}/items`, { name: 'Book', url: 'example.com/book', price: '1,299.5' });
  const book = ok.body.items.find((i) => i.name === 'Book');
  assert.equal(book.url, 'https://example.com/book');
  assert.equal(book.price, 1299.5);
  assert.equal((await w.handler({ requestContext: { http: { method: 'GET' } }, rawPath: '/me', headers: {} })).statusCode, 401);
});

test('asking for more than the quantity wanted is refused', async () => {
  const w = await wedding();
  const r = await w.alex('PUT', `/lists/${w.listId}/items/${w.plates}/reservation`, { qty: 9 });
  assert.equal(r.status, 409);
  assert.equal((await w.jenna('GET', `/lists/${w.listId}`)).body.items.find((i) => i.id === w.plates).left, 8);
});

test('two taps at once do not double-count a reservation', async () => {
  const w = await wedding();
  const results = await Promise.all([
    w.alex('PUT', `/lists/${w.listId}/items/${w.plates}/reservation`, { qty: 1 }),
    w.alex('PUT', `/lists/${w.listId}/items/${w.plates}/reservation`, { qty: 1 }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await w.jenna('GET', `/lists/${w.listId}`)).body.items.find((i) => i.id === w.plates).left, 7);
});

test('CORS preflight requests get an empty OK without signing in', async () => {
  const w = await wedding();
  const res = await w.handler({ requestContext: { http: { method: 'OPTIONS' } }, rawPath: '/me', headers: {} });
  assert.equal(res.statusCode, 204);
  assert.equal(res.body, '');
});

test('a gift saved with just a link gets its name, price and picture from the page', async () => {
  const looked = [];
  const pages = {
    'https://shop.com/mixer': { name: 'Stand Mixer', price: 449, imageUrl: 'https://cdn.shop.com/mixer.jpg' },
    'https://shop.com/blocked': null,
  };
  const ctx = setup({ readLink: async (u) => { looked.push(u); return pages[u] ?? { name: null, price: null, imageUrl: null }; } });
  const sarah = ctx.as('sarah');
  const listId = (await sarah('POST', '/lists', { title: 'Christmas' })).body.list.id;

  let items = (await sarah('POST', `/lists/${listId}/items`, { url: 'https://shop.com/mixer' })).body.items;
  assert.equal(items[0].name, 'Stand Mixer');
  assert.equal(items[0].price, 449);
  assert.equal(items[0].imageUrl, 'https://cdn.shop.com/mixer.jpg');
  const id = items[0].id;

  // Typed values win over the page's.
  items = (await sarah('POST', `/lists/${listId}/items`, { url: 'https://shop.com/mixer', name: 'Mixer (red)', price: '399' })).body.items;
  const red = items.find((i) => i.name === 'Mixer (red)');
  assert.equal(red.price, 399);
  assert.equal(red.imageUrl, 'https://cdn.shop.com/mixer.jpg');

  // Clearing the price or picture without changing the link keeps them cleared.
  items = (await sarah('PUT', `/lists/${listId}/items/${id}`, { name: 'Stand Mixer', url: 'https://shop.com/mixer', price: '', imageUrl: '' })).body.items;
  const mixer = items.find((i) => i.id === id);
  assert.equal(mixer.price, null);
  assert.equal(mixer.imageUrl, null);
  assert.equal(looked.length, 2);

  // A page that can't be read, and no name typed: a clear message.
  const r = await sarah('POST', `/lists/${listId}/items`, { url: 'https://shop.com/blocked' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Type a name/);
  assert.equal((await sarah('POST', `/lists/${listId}/items`, {})).status, 400);
});

test('link details for the Add gift dialog', async () => {
  const ctx = setup({ readLink: async () => ({ name: 'Remote', price: 99, imageUrl: 'https://i.com/r.jpg' }) });
  const r = await ctx.as('sarah')('POST', '/link-details', { url: 'a.co/d/abc' });
  assert.deepEqual(r.body, { url: 'https://a.co/d/abc', name: 'Remote', price: 99, imageUrl: 'https://i.com/r.jpg' });
  assert.equal((await ctx.as('sarah')('POST', '/link-details', { url: 'javascript:alert(1)' })).status, 400);
});

test('profile photo: upload, replace and remove', async () => {
  const { createFakeFiles } = await import('./helpers.mjs');
  const files = createFakeFiles();
  const ctx = setup({ files });
  const mike = ctx.as('mike');
  await mike('PUT', '/me', { name: 'Mike' });
  assert.equal((await mike('POST', '/me/avatar', { type: 'image/gif', size: 10 })).status, 400);
  assert.equal((await mike('POST', '/me/avatar', { type: 'image/jpeg', size: 6 * 1024 * 1024 })).status, 400);

  const first = (await mike('POST', '/me/avatar', { type: 'image/jpeg', size: 1000 })).body;
  assert.match(first.uploadUrl, /avatars\/mike\//);
  assert.equal((await mike('POST', `/me/avatar/${first.id}/complete`, { type: 'image/jpeg' })).status, 409, 'not uploaded yet');
  files.put(`avatars/mike/${first.id}.jpg`, 1000);
  let profile = (await mike('POST', `/me/avatar/${first.id}/complete`, { type: 'image/jpeg' })).body.profile;
  assert.equal(profile.avatarUrl, `https://download.test/avatars/mike/${first.id}.jpg`);
  assert.equal(profile.name, 'Mike');
  assert.equal((await mike('GET', '/me')).body.profile.avatarUrl, profile.avatarUrl);

  const second = (await mike('POST', '/me/avatar', { type: 'image/jpeg', size: 900 })).body;
  files.put(`avatars/mike/${second.id}.jpg`, 900);
  await mike('POST', `/me/avatar/${second.id}/complete`, { type: 'image/jpeg' });
  assert.deepEqual([...files.objects.keys()], [`avatars/mike/${second.id}.jpg`], 'the old photo is deleted');

  profile = (await mike('DELETE', '/me/avatar')).body.profile;
  assert.equal(profile.avatarUrl, null);
  assert.equal(files.objects.size, 0);
  assert.equal((await mike('GET', '/me')).body.profile.name, 'Mike');
  // Someone else can't finish an upload into another person's folder: keys are always their own.
  assert.equal((await ctx.as('eve')('POST', `/me/avatar/${second.id}/complete`, { type: 'image/jpeg' })).status, 409);
});

test('the profile carries the Gravatar address for the sign-in email', async () => {
  const { gravatarUrl } = await import('../src/lib/api.mjs');
  // Gravatar's documented hashing: SHA-256 of the trimmed, lowercased email.
  const { createHash } = await import('node:crypto');
  const expected = createHash('sha256').update('mike.szmansky@gmail.com').digest('hex');
  assert.equal(gravatarUrl('  Mike.Szmansky@Gmail.com '), `https://gravatar.com/avatar/${expected}?s=160&r=g&d=404`);
  const ctx = setup();
  const me = (await ctx.as('mike', 'mike.szmansky@gmail.com')('GET', '/me')).body.profile;
  assert.equal(me.gravatarUrl, gravatarUrl('mike.szmansky@gmail.com'));
});

test('list photo: owners set it, everyone on the list sees it, and it goes with the list', async () => {
  const { createFakeFiles } = await import('./helpers.mjs');
  const files = createFakeFiles();
  const ctx = setup({ files });
  const sarah = ctx.as('sarah');
  const alex = ctx.as('alex');
  const created = (await sarah('POST', '/lists', { title: 'Wedding' })).body;
  const listId = created.list.id;
  assert.equal(created.list.photoUrl, null);
  await alex('POST', `/join/${created.list.shareCode}`);

  assert.equal((await alex('POST', `/lists/${listId}/photo`, { type: 'image/jpeg', size: 100 })).status, 403);
  assert.equal((await sarah('POST', `/lists/${listId}/photo`, { type: 'image/png', size: 100 })).status, 400);
  const up = (await sarah('POST', `/lists/${listId}/photo`, { type: 'image/jpeg', size: 5000 })).body;
  files.put(`lists/${listId}/${up.id}.jpg`, 5000);
  const v = (await sarah('POST', `/lists/${listId}/photo/${up.id}/complete`)).body;
  const link = `https://download.test/lists/${listId}/${up.id}.jpg`;
  assert.equal(v.list.photoUrl, link);
  assert.equal((await alex('GET', `/lists/${listId}`)).body.list.photoUrl, link);
  assert.equal((await alex('GET', '/me')).body.lists[0].photoUrl, link);
  assert.equal((await ctx.as('stranger')('GET', `/lists/${listId}`)).status, 404);

  assert.equal((await sarah('DELETE', `/lists/${listId}/photo`)).body.list.photoUrl, null);
  assert.equal(files.objects.size, 0);
  const again = (await sarah('POST', `/lists/${listId}/photo`, { type: 'image/jpeg', size: 10 })).body;
  files.put(`lists/${listId}/${again.id}.jpg`, 10);
  await sarah('POST', `/lists/${listId}/photo/${again.id}/complete`);
  await sarah('DELETE', `/lists/${listId}`);
  assert.equal(files.objects.size, 0, 'deleting the list deletes its photo');
});

test('profile details show on every list the person owns, for everyone on it', async () => {
  const w = await wedding();
  const details = [{ label: 'Favorite color', value: 'Green' }, { label: 'Shirt size', value: 'L' }, { label: '', value: '' }, { label: 'Shoe size', value: '10.5 wide' }];
  const r = await w.sarah('PUT', '/me', { name: 'Sarah', details });
  assert.equal(r.status, 200);
  const expected = [{ label: 'Favorite color', value: 'Green' }, { label: 'Shirt size', value: 'L' }, { label: 'Shoe size', value: '10.5 wide' }];
  assert.deepEqual(r.body.profile.details, expected);
  assert.deepEqual((await w.sarah('GET', '/me')).body.profile.details, expected);
  // Saving just the name keeps the details.
  await w.sarah('PUT', '/me', { name: 'Sarah B.' });
  assert.deepEqual((await w.sarah('GET', '/me')).body.profile.details, expected);

  const buyer = (await w.alex('GET', `/lists/${w.listId}`)).body.list.ownerDetails;
  assert.deepEqual(buyer, [{ sub: 'sarah', name: 'Sarah B.', details: expected }]);
  assert.deepEqual((await w.sarah('GET', `/lists/${w.listId}`)).body.list.ownerDetails, buyer);
  // A second list gets them too; a list owned by someone without details shows none.
  const other = (await w.sarah('POST', '/lists', { title: 'Birthday' })).body;
  assert.deepEqual(other.list.ownerDetails[0].details, expected);
  assert.deepEqual((await w.alex('POST', '/lists', { title: "Alex's" })).body.list.ownerDetails, []);

  assert.equal((await w.sarah('PUT', '/me', { name: 'Sarah', details: [{ label: 'Hat size', value: '' }] })).status, 400);
  assert.equal((await w.sarah('PUT', '/me', { name: 'Sarah', details: [{ label: '', value: 'XL' }] })).status, 400);
  assert.equal((await w.sarah('PUT', '/me', { name: 'Sarah', details: 'nope' })).status, 400);
});

test('list photo framing is saved, kept in range, and reset by a new photo', async () => {
  const { createFakeFiles } = await import('./helpers.mjs');
  const files = createFakeFiles();
  const ctx = setup({ files });
  const sarah = ctx.as('sarah');
  const listId = (await sarah('POST', '/lists', { title: 'Wedding', photoFrame: { mode: 'fill', x: 30, y: 20, zoom: 1.5 } })).body.list.id;
  let list = (await sarah('GET', `/lists/${listId}`)).body.list;
  assert.deepEqual(list.photoFrame, { mode: 'fill', x: 30, y: 20, zoom: 1.5 });
  list = (await sarah('PUT', `/lists/${listId}`, { title: 'Wedding', photoFrame: { mode: 'fill', x: 140, y: -5, zoom: 9 } })).body.list;
  assert.deepEqual(list.photoFrame, { mode: 'fill', x: 100, y: 0, zoom: 4 });
  assert.deepEqual((await sarah('GET', '/me')).body.lists[0].photoFrame, { mode: 'fill', x: 100, y: 0, zoom: 4 });
  list = (await sarah('PUT', `/lists/${listId}`, { title: 'Wedding', photoFrame: { mode: 'odd' } })).body.list;
  assert.deepEqual(list.photoFrame, { mode: 'whole', x: 50, y: 50, zoom: 1 });
  const up = (await sarah('POST', `/lists/${listId}/photo`, { type: 'image/jpeg', size: 10 })).body;
  files.put(`lists/${listId}/${up.id}.jpg`, 10);
  assert.equal((await sarah('POST', `/lists/${listId}/photo/${up.id}/complete`)).body.list.photoFrame, null);
  assert.equal((await sarah('PUT', `/lists/${listId}`, { title: 'Wedding', photoFrame: 'big' })).status, 400);
});

test('an unbought gift can be moved to another of the owner\'s lists', async () => {
  const w = await wedding();
  const birthday = (await w.sarah('POST', '/lists', { title: 'Birthday' })).body.list;
  await w.alex('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, {});
  const r = await w.sarah('POST', `/lists/${w.listId}/items/${w.mixer}/move`, { toListId: birthday.id });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.movedTo, { id: birthday.id, title: 'Birthday' });
  assert.ok(!r.body.items.some((i) => i.name === 'Stand mixer'));
  assert.ok(!r.raw.includes('Alex'), 'moving says nothing about reservations');
  const moved = (await w.sarah('GET', `/lists/${birthday.id}`)).body.items;
  assert.equal(moved.length, 1);
  assert.equal(moved[0].name, 'Stand mixer');
  assert.equal(moved[0].price, 449);
  assert.equal(moved[0].priority, 'high');
  assert.notEqual(moved[0].id, w.mixer);
  // Alex had reserved it on the old list: he sees it there as removed.
  assert.equal((await w.alex('GET', `/lists/${w.listId}`)).body.items.find((i) => i.id === w.mixer).removed, true);
  // A list Sarah doesn't own, or the same list, is refused; buyers can't move.
  const alexList = (await w.alex('POST', '/lists', { title: "Alex's" })).body.list;
  assert.equal((await w.sarah('POST', `/lists/${w.listId}/items/${w.plates}/move`, { toListId: alexList.id })).status, 403);
  assert.equal((await w.sarah('POST', `/lists/${w.listId}/items/${w.plates}/move`, { toListId: w.listId })).status, 400);
  assert.equal((await w.alex('POST', `/lists/${w.listId}/items/${w.plates}/move`, { toListId: alexList.id })).status, 403);
  assert.equal((await w.sarah('POST', `/lists/${w.listId}/items/${w.mixer}/move`, { toListId: birthday.id })).status, 404);
});

test('changing the sign-in email keeps the lists and updates the owner email on them', async () => {
  const w = await wedding();
  await w.sarah('POST', `/lists/${w.listId}/owners`, { email: 'tom@example.com' });
  const tom = w.as('tom', 'tom@example.com');
  await tom('GET', '/me');
  // Same Cognito account (sub), new email in the token.
  const sarahNew = w.as('sarah', 'sarah@pobox.com');
  const me = (await sarahNew('GET', '/me')).body;
  assert.equal(me.profile.email, 'sarah@pobox.com');
  assert.deepEqual(me.lists.map((l) => l.id).sort(), [w.listId].sort());
  const owners = (await tom('GET', `/lists/${w.listId}`)).body.list.owners;
  assert.deepEqual(owners.map((o) => o.email).sort(), ['sarah@pobox.com', 'tom@example.com']);
  assert.equal((await w.repo.get(`LIST#${w.listId}`, 'MEMBER#sarah')).email, 'sarah@pobox.com');
  assert.equal((await sarahNew('GET', `/lists/${w.listId}`)).body.role, 'owner');
});

test('gifts carry an optional category that buyers see too', async () => {
  const w = await wedding();
  const r = await w.sarah('PUT', `/lists/${w.listId}/items/${w.mixer}`, { name: 'Stand mixer', category: ' Kitchen ' });
  assert.equal(r.body.items.find((i) => i.id === w.mixer).category, 'Kitchen');
  assert.equal((await w.alex('GET', `/lists/${w.listId}`)).body.items.find((i) => i.id === w.mixer).category, 'Kitchen');
  assert.equal((await w.alex('GET', `/lists/${w.listId}`)).body.items.find((i) => i.id === w.plates).category, null);
  assert.equal((await w.sarah('PUT', `/lists/${w.listId}/items/${w.mixer}`, { name: 'Stand mixer', category: 'x'.repeat(41) })).status, 400);
  const birthday = (await w.sarah('POST', '/lists', { title: 'Birthday' })).body.list;
  await w.sarah('POST', `/lists/${w.listId}/items/${w.mixer}/move`, { toListId: birthday.id });
  assert.equal((await w.sarah('GET', `/lists/${birthday.id}`)).body.items[0].category, 'Kitchen', 'a moved gift keeps its category');
});

test('bulk: change some fields on several gifts, remove several, move several', async () => {
  const w = await wedding();
  let items = (await w.sarah('POST', `/lists/${w.listId}/items`, { name: 'Book', category: 'Books', notes: 'Hardcover' })).body.items;
  const book = items.find((i) => i.name === 'Book').id;
  const ids = [w.mixer, w.plates, book];
  let r = await w.sarah('POST', `/lists/${w.listId}/items-bulk`, { ids, action: 'update', set: { category: 'Kitchen', priority: 'low' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.changed, 3);
  for (const it of r.body.items) { assert.equal(it.category, 'Kitchen'); assert.equal(it.priority, 'low'); }
  assert.equal(r.body.items.find((i) => i.id === book).notes, 'Hardcover', 'fields not sent stay as they were');
  r = await w.sarah('POST', `/lists/${w.listId}/items-bulk`, { ids: [book], action: 'update', set: { notes: '', category: '' } });
  assert.equal(r.body.items.find((i) => i.id === book).notes, null);
  assert.equal(r.body.items.find((i) => i.id === book).category, null);
  assert.equal((await w.sarah('POST', `/lists/${w.listId}/items-bulk`, { ids, action: 'update', set: {} })).status, 400);
  assert.equal((await w.sarah('POST', `/lists/${w.listId}/items-bulk`, { ids, action: 'update', set: { priority: 'urgent' } })).status, 400);
  assert.equal((await w.alex('POST', `/lists/${w.listId}/items-bulk`, { ids, action: 'remove' })).status, 403);

  await w.alex('PUT', `/lists/${w.listId}/items/${w.mixer}/reservation`, {});
  const birthday = (await w.sarah('POST', '/lists', { title: 'Birthday' })).body.list;
  r = await w.sarah('POST', `/lists/${w.listId}/items-bulk`, { ids: [w.mixer, w.plates], action: 'move', toListId: birthday.id });
  assert.equal(r.body.changed, 2);
  assert.deepEqual(r.body.items.map((i) => i.id), [book]);
  assert.ok(!JSON.stringify(r.body).includes('Alex'));
  assert.equal((await w.sarah('GET', `/lists/${birthday.id}`)).body.items.length, 2);
  r = await w.sarah('POST', `/lists/${w.listId}/items-bulk`, { ids: [book], action: 'remove' });
  assert.equal(r.body.items.length, 0);
});

test('CORS: the extension and local development get headers; other sites get none', async () => {
  const { createApi } = await import('../src/lib/api.mjs');
  const { setup } = await import('./helpers.mjs');
  const ctx = setup();
  const handler = createApi({ repo: ctx.repo, verify: async () => ({ sub: 'x', email: 'x@y.co' }), devOrigin: 'http://localhost:8080' });
  const ev = (origin, method = 'OPTIONS') => ({ rawPath: '/api/me', requestContext: { http: { method } }, headers: origin ? { origin } : {} });
  let r = await handler(ev('safari-web-extension://3F2A-11BC'));
  assert.equal(r.statusCode, 204);
  assert.equal(r.headers['access-control-allow-origin'], 'safari-web-extension://3F2A-11BC');
  assert.equal(r.headers['access-control-allow-credentials'], undefined);
  r = await handler(ev('http://localhost:8080', 'GET'));
  assert.equal(r.headers['access-control-allow-credentials'], 'true');
  r = await handler(ev('https://evil.example'));
  assert.equal(r.headers['access-control-allow-origin'], undefined);
  r = await handler(ev(null, 'GET'));
  assert.equal(r.statusCode, 200);
});

test('test email: to yourself or another address, fixed text, five an hour', async () => {
  const { setup } = await import('./helpers.mjs');
  const ctx = setup();
  const mike = ctx.as('mike', 'mike@example.com');
  let r = await mike('POST', '/me/test-email');
  assert.equal(r.status, 200);
  assert.equal(r.body.to, 'mike@example.com');
  assert.equal(ctx.mailer.sent[0].subject, 'Wishfolio test email');
  r = await mike('POST', '/me/test-email', { to: 'MSzmansky@Pobox.com' });
  assert.equal(r.body.to, 'mszmansky@pobox.com');
  assert.match(ctx.mailer.sent[1].text, /sent to mszmansky@pobox\.com/);
  assert.equal((await mike('POST', '/me/test-email', { to: 'not an email' })).status, 400);
  for (let i = 0; i < 3; i++) assert.equal((await mike('POST', '/me/test-email')).status, 200);
  assert.equal((await mike('POST', '/me/test-email')).status, 429);
  assert.equal(ctx.mailer.sent.length, 5);
});

test('received: owner records when, from whom and for what; shoppers stop seeing it; undo works', async () => {
  const { setup } = await import('./helpers.mjs');
  const ctx = setup();
  const mike = ctx.as('mike', 'mike@example.com');
  const teri = ctx.as('teri', 'teri@example.com');
  await mike('PUT', '/me', { name: 'Mike' }); await teri('PUT', '/me', { name: 'Teri' });
  let r = await mike('POST', '/lists', { title: 'Christmas' });
  const id = r.body.list.id; const code = r.body.list.shareCode;
  for (const name of ['Drill', 'Socks', 'Book']) r = await mike('POST', `/lists/${id}/items`, { name });
  const [drill, socks, book] = ['Drill', 'Socks', 'Book'].map((n) => r.body.items.find((i) => i.name === n).id);
  await teri('POST', `/join/${code}`);
  await teri('PUT', `/lists/${id}/items/${drill}/reservation`, { qty: 1, status: 'purchased' });

  assert.equal((await mike('PUT', `/lists/${id}/items/${drill}/received`, {})).status, 400); // date required
  r = await mike('PUT', `/lists/${id}/items/${drill}/received`, { on: '2026-12-25', from: 'Teri', event: 'Christmas 2026', note: 'Thank-you sent' });
  const got = r.body.items.find((i) => i.id === drill);
  assert.deepEqual([got.received.on, got.received.from, got.received.event, got.received.note], ['2026-12-25', 'Teri', 'Christmas 2026', 'Thank-you sent']);
  // Still no reservation details for the owner.
  assert.ok(!JSON.stringify(r.body).includes('purchased'));
  // Shoppers no longer see it.
  assert.ok(!(await teri('GET', `/lists/${id}`)).body.items.some((i) => i.id === drill));

  // Several at once.
  r = await mike('POST', `/lists/${id}/items-bulk`, { ids: [socks, book], action: 'receive', set: { on: '2026-12-25', event: 'Christmas 2026' } });
  assert.equal(r.body.changed, 2);
  assert.equal(r.body.items.filter((i) => i.received).length, 3);
  // Received gifts don't move to another list.
  const other = (await mike('POST', '/lists', { title: 'Birthday' })).body.list.id;
  assert.equal((await mike('POST', `/lists/${id}/items/${book}/move`, { toListId: other })).status, 400);

  // Undo.
  r = await mike('DELETE', `/lists/${id}/items/${book}/received`);
  assert.equal(r.body.items.find((i) => i.id === book).received, null);
  assert.ok((await teri('GET', `/lists/${id}`)).body.items.some((i) => i.id === book));
});

test('received: From fills in with whoever bought it, but only after the event date', async () => {
  const { setup } = await import('./helpers.mjs');
  let clock = new Date('2026-12-20T12:00:00Z');
  const ctx = setup({ now: () => clock });
  const mike = ctx.as('mike'); const judy = ctx.as('judy'); const teri = ctx.as('teri');
  await mike('PUT', '/me', { name: 'Mike' }); await judy('PUT', '/me', { name: 'Judy Szmansky' }); await teri('PUT', '/me', { name: 'Teri' });
  let r = await mike('POST', '/lists', { title: 'Christmas', occasion: 'Christmas', eventDate: '2026-12-25' });
  const id = r.body.list.id; const code = r.body.list.shareCode;
  for (const name of ['Display', 'Drill', 'Socks']) r = await mike('POST', `/lists/${id}/items`, { name, ...(name === 'Socks' ? { qty: 2 } : {}) });
  const [display, drill, socks] = ['Display', 'Drill', 'Socks'].map((n) => r.body.items.find((i) => i.name === n).id);
  await judy('POST', `/join/${code}`); await teri('POST', `/join/${code}`);
  await judy('PUT', `/lists/${id}/items/${display}/reservation`, { qty: 1, status: 'purchased' });
  await teri('PUT', `/lists/${id}/items/${drill}/reservation`, { qty: 1 });
  await judy('PUT', `/lists/${id}/items/${socks}/reservation`, { qty: 1, status: 'purchased' });
  await teri('PUT', `/lists/${id}/items/${socks}/reservation`, { qty: 1, status: 'purchased' });

  // Before Christmas: nothing, even if the owner marks it received to peek.
  assert.deepEqual((await mike('GET', `/lists/${id}/items/${display}/givers`)).body, { from: null });
  r = await mike('PUT', `/lists/${id}/items/${display}/received`, { on: '2026-12-20' });
  assert.equal(r.body.items.find((i) => i.id === display).received.from, undefined);
  assert.ok(!r.raw.includes('Judy'));
  await mike('DELETE', `/lists/${id}/items/${display}/received`);

  // After Christmas: filled in.
  clock = new Date('2026-12-26T15:00:00Z');
  assert.deepEqual((await mike('GET', `/lists/${id}/items/${display}/givers`)).body, { from: 'Judy Szmansky' });
  r = await mike('PUT', `/lists/${id}/items/${display}/received`, { on: '2026-12-25' });
  assert.equal(r.body.items.find((i) => i.id === display).received.from, 'Judy Szmansky');
  // Typed "From" wins; reserved-only counts when nobody marked it bought; several givers are joined.
  r = await mike('POST', `/lists/${id}/items-bulk`, { ids: [drill, socks], action: 'receive', set: { on: '2026-12-25' } });
  assert.equal(r.body.items.find((i) => i.id === drill).received.from, 'Teri');
  assert.equal(r.body.items.find((i) => i.id === socks).received.from, 'Judy Szmansky & Teri');
  r = await mike('PUT', `/lists/${id}/items/${drill}/received`, { on: '2026-12-25', from: 'Santa' });
  assert.equal(r.body.items.find((i) => i.id === drill).received.from, 'Santa');
  // A buyer can't use it.
  assert.equal((await judy('GET', `/lists/${id}/items/${display}/givers`)).status, 403);
});
