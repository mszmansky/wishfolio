import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.mjs';
import { drawNames } from '../src/lib/santa.mjs';

const valid = (people, pairs, result) => {
  const banned = new Set(pairs.map(([a, b]) => [a, b].sort().join('|')));
  assert.equal(result.size, people.length);
  assert.equal(new Set(result.values()).size, people.length, 'everyone receives exactly once');
  for (const [g, r] of result) {
    assert.notEqual(g, r);
    assert.ok(!banned.has([g, r].sort().join('|')), `${g} drew excluded ${r}`);
  }
};

test('draw: never self, never an excluded pair, and nobody is left stuck, over many draws', () => {
  const people = ['mike', 'teri', 'a', 'b', 'c', 'd'];
  const pairs = [['mike', 'teri'], ['a', 'b'], ['c', 'd']];
  for (let i = 0; i < 2000; i++) valid(people, pairs, drawNames(people, pairs));
});

test('draw: tight cases that a one-at-a-time pick would get stuck on still work', () => {
  // Four people, two couples: only gives across couples. Random one-by-one picking often leaves
  // the last person with only their spouse; the whole-group draw never does.
  const people = ['mike', 'teri', 'tom', 'sue'];
  const pairs = [['mike', 'teri'], ['tom', 'sue']];
  for (let i = 0; i < 2000; i++) valid(people, pairs, drawNames(people, pairs));
  // Three couples and a single: heavily constrained but possible.
  const p2 = ['a1', 'a2', 'b1', 'b2', 'c1', 'c2', 'x'];
  const e2 = [['a1', 'a2'], ['b1', 'b2'], ['c1', 'c2'], ['x', 'a1'], ['x', 'b1']];
  for (let i = 0; i < 500; i++) valid(p2, e2, drawNames(p2, e2));
});

test('draw: reports impossible exclusions instead of a broken draw', () => {
  assert.equal(drawNames(['a', 'b', 'c'], [['a', 'b'], ['a', 'c']]), null);
  assert.equal(drawNames(['a', 'b'], [['a', 'b']]), null);
});

test('draw: every allowed arrangement can come up (it really is random)', () => {
  const seen = new Set();
  for (let i = 0; i < 3000; i++) seen.add(JSON.stringify([...drawNames(['a', 'b', 'c', 'd'], [])].sort()));
  assert.equal(seen.size, 9); // the 9 ways four people can draw without anyone drawing themselves
});

async function group() {
  const ctx = setup();
  const mike = ctx.as('mike', 'mike@example.com');
  const teri = ctx.as('teri', 'teri@example.com');
  const tom = ctx.as('tom', 'tom@example.com');
  const sue = ctx.as('sue', 'sue@example.com');
  for (const [f, n] of [[mike, 'Mike'], [teri, 'Teri'], [tom, 'Tom'], [sue, 'Sue']]) await f('PUT', '/me', { name: n });
  const r = await mike('POST', '/santas', { title: 'Family Secret Santa', budget: '$50', theme: 'Support their New Year resolution', eventDate: '2026-12-24' });
  assert.equal(r.status, 201);
  return { ...ctx, mike, teri, tom, sue, id: r.body.list.id, code: r.body.list.shareCode };
}

test('santa: join, wishes, exclusions, draw; the organizer never sees who drew whom', async () => {
  const g = await group();
  // Teri is invited by email and joins on her next sign-in; Tom and Sue use the share link.
  let r = await g.mike('POST', `/lists/${g.id}/invites`, { emails: 'teri@example.com, Teri@Example.com' });
  assert.equal(r.body.invitedCount, 1);
  assert.equal(g.mailer.sent.length, 1);
  assert.match(g.mailer.sent[0].text, /join\/[A-Za-z0-9]+/);
  assert.deepEqual(r.body.list.invited, ['teri@example.com']);
  const home = await g.teri('GET', '/me');
  assert.equal(home.body.lists[0].kind, 'santa');
  assert.equal((await g.tom('POST', `/join/${g.code}`)).body.role, 'member');
  await g.sue('POST', `/join/${g.code}`);
  await g.sue('PUT', `/lists/${g.id}/wish`, { wish: 'Eat healthier in 2027' });

  r = await g.mike('GET', `/lists/${g.id}`);
  assert.equal(r.body.role, 'organizer');
  assert.deepEqual(r.body.people.map((p) => p.name), ['Mike', 'Sue', 'Teri', 'Tom']);
  assert.deepEqual(r.body.list.invited, []);
  assert.equal(r.body.list.budget, 50);

  // Members can't run the organizer's tools.
  assert.equal((await g.tom('POST', `/lists/${g.id}/draw`)).status, 403);
  assert.equal((await g.tom('PUT', `/lists/${g.id}/exclusions`, { pairs: [] })).status, 403);
  assert.equal((await g.tom('GET', `/lists/${g.id}`)).body.list.shareCode, undefined);
  // Gift routes don't apply.
  assert.equal((await g.mike('POST', `/lists/${g.id}/items`, { name: 'x' })).status, 400);

  r = await g.mike('PUT', `/lists/${g.id}/exclusions`, { pairs: [['mike', 'teri'], ['tom', 'sue']] });
  assert.equal(r.body.list.exclusions.length, 2);
  r = await g.mike('POST', `/lists/${g.id}/draw`);
  assert.equal(r.status, 200);
  assert.ok(r.body.list.drawnAt);

  // The organizer's response holds only their own match.
  for (const who of ['teri', 'tom', 'sue']) {
    const v = await g[who]('GET', `/lists/${g.id}`);
    assert.ok(v.body.match, `${who} sees their match`);
    assert.notEqual(v.body.match.sub, who);
  }
  const org = await g.mike('GET', `/lists/${g.id}`);
  assert.ok(!org.raw.includes('MATCH'), 'no match records in the response');
  assert.ok(!('recipient' in org.body.people[0]));
  assert.ok(!['mike', 'teri'].includes(org.body.match.sub));

  // Sue's wish reaches her Santa (on screen and in the email).
  const mails = g.mailer.sent.slice(1);
  assert.equal(mails.length, 4);
  const sueMail = mails.find((m) => /Secret Santa for Sue/.test(m.subject));
  assert.match(sueMail.text, /Eat healthier in 2027/);
  assert.match(sueMail.text, /\$50/);
  assert.ok(!['sue@example.com', 'tom@example.com'].includes(sueMail.to), 'excluded partner or self never drew Sue');

  // After the draw: no joining, no leaving; a redraw needs to be asked for.
  const amy = g.as('amy', 'amy@example.com');
  await amy('PUT', '/me', { name: 'Amy' });
  assert.equal((await amy('POST', `/join/${g.code}`)).status, 409);
  assert.equal((await g.tom('DELETE', `/lists/${g.id}/membership`)).status, 409);
  assert.equal((await g.mike('POST', `/lists/${g.id}/draw`)).status, 409);
  assert.equal((await g.mike('POST', `/lists/${g.id}/draw`, { redraw: true })).status, 200);
  assert.equal(g.mailer.sent.length, 9);
  assert.match(g.mailer.sent[8].subject, /^New draw/);

  // Undo the draw, then Amy can join.
  r = await g.mike('DELETE', `/lists/${g.id}/draw`);
  assert.equal(r.body.list.drawnAt, null);
  assert.equal((await g.teri('GET', `/lists/${g.id}`)).body.match, null);
  assert.equal((await amy('POST', `/join/${g.code}`)).status, 200);
});

test('santa: impossible exclusions are refused before anything is drawn or emailed', async () => {
  const g = await group();
  await g.teri('POST', `/join/${g.code}`);
  assert.equal((await g.mike('POST', `/lists/${g.id}/draw`)).status, 400); // only two people
  await g.tom('POST', `/join/${g.code}`);
  await g.mike('PUT', `/lists/${g.id}/exclusions`, { pairs: [['mike', 'teri'], ['mike', 'tom']] });
  const r = await g.mike('POST', `/lists/${g.id}/draw`);
  assert.equal(r.status, 409);
  assert.equal(r.body.code, 'no_draw');
  assert.equal(g.mailer.sent.length, 0);
});

test('santa: removing someone after the draw undoes it; deleting cleans everything up', async () => {
  const g = await group();
  for (const f of [g.teri, g.tom, g.sue]) await f('POST', `/join/${g.code}`);
  await g.mike('PUT', `/lists/${g.id}/exclusions`, { pairs: [['tom', 'sue']] });
  await g.mike('POST', `/lists/${g.id}/draw`);
  let r = await g.mike('DELETE', `/lists/${g.id}/people/sue`);
  assert.equal(r.body.list.drawnAt, null);
  assert.deepEqual(r.body.list.exclusions, []);
  assert.equal((await g.sue('GET', `/lists/${g.id}`)).status, 404);
  assert.equal((await g.mike('DELETE', `/lists/${g.id}/people/mike`)).status, 400);
  await g.mike('POST', `/lists/${g.id}/invites`, { emails: ['zed@example.com'] });
  assert.equal((await g.mike('DELETE', `/lists/${g.id}`)).status, 204);
  assert.equal([...g.repo.rows.values()].filter((x) => x.PK.includes(g.id) || x.listId === g.id).length, 0);
});
