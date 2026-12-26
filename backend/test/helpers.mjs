// In-memory stand-ins for DynamoDB and SES.

import { ChangedError, SoldOutError } from '../src/lib/repo.mjs';
import { HttpError } from '../src/lib/auth.mjs';
import { createApi } from '../src/lib/api.mjs';

export function createMemoryRepo() {
  const rows = new Map();
  const key = (pk, sk) => `${pk}\u0000${sk}`;
  const clone = (x) => (x ? structuredClone(x) : null);
  const repo = {
    rows,
    async get(pk, sk) { return clone(rows.get(key(pk, sk))); },
    async put(item) { rows.set(key(item.PK, item.SK), clone(item)); return item; },
    async del(pk, sk) { rows.delete(key(pk, sk)); },
    async query(pk, prefix = '') {
      return [...rows.values()].filter((r) => r.PK === pk && r.SK.startsWith(prefix)).sort((a, b) => a.SK.localeCompare(b.SK)).map(clone);
    },
    async batchGet(keys) { return keys.map((k) => clone(rows.get(key(k.PK, k.SK)))).filter(Boolean); },
    async batchPut(items) { for (const i of items) rows.set(key(i.PK, i.SK), clone(i)); },
    async batchDel(keys) { for (const k of keys) rows.delete(key(k.PK, k.SK)); },
    async saveReservation({ listId, itemId, reservation, previousQty = 0, wanted }) {
      const delta = reservation.qty - previousQty;
      const ck = key(`LIST#${listId}`, `COUNT#${itemId}`);
      const cur = rows.get(ck) ?? { PK: `LIST#${listId}`, SK: `COUNT#${itemId}`, taken: 0 };
      if (delta > 0 && cur.taken + delta > wanted) throw new SoldOutError();
      if ((rows.get(key(reservation.PK, reservation.SK))?.qty ?? 0) !== previousQty) throw new ChangedError();
      cur.taken += delta;
      rows.set(ck, cur);
      rows.set(key(reservation.PK, reservation.SK), clone(reservation));
    },
    async dropReservation({ listId, itemId, sub, qty }) {
      if (rows.get(key(`LIST#${listId}`, `RES#${itemId}#${sub}`))?.qty !== qty) throw new ChangedError();
      rows.delete(key(`LIST#${listId}`, `RES#${itemId}#${sub}`));
      const ck = key(`LIST#${listId}`, `COUNT#${itemId}`);
      const cur = rows.get(ck) ?? { PK: `LIST#${listId}`, SK: `COUNT#${itemId}`, taken: 0 };
      cur.taken -= qty;
      rows.set(ck, cur);
    },
  };
  return repo;
}

// Stand-in for files.mjs: "uploads" are recorded by the test with put().
export function createFakeFiles() {
  const objects = new Map();
  return {
    objects,
    put(key, size) { objects.set(key, size); },
    async signUpload(key, { type, size }) { return `https://upload.test/${key}?type=${type}&size=${size}`; },
    async signDownload(key) { return `https://download.test/${key}`; },
    async size(key) { return objects.has(key) ? objects.get(key) : null; },
    async remove(keys) { for (const k of keys) objects.delete(k); },
  };
}

export function createFakeMailer() {
  const sent = [];
  return { sent, async send(m) { sent.push(m); } };
}

// Tokens in tests are just "Bearer <sub>|<email>".
export async function fakeVerify(header) {
  const t = /^Bearer (.+)\|(.+)$/.exec(header ?? '');
  if (!t) throw new HttpError(401, 'Sign in required');
  return { sub: t[1], email: t[2] };
}

export function setup({ readLink, files, now } = {}) {
  const repo = createMemoryRepo();
  const mailer = createFakeMailer();
  const handler = createApi({ repo, verify: fakeVerify, mailer, appUrl: 'https://wishfolio.org', readLink, files, ...(now ? { now } : {}) });
  const as = (sub, email = `${sub}@example.com`) => async (method, path, body) => {
    const res = await handler({
      requestContext: { http: { method } }, rawPath: path,
      headers: { authorization: `Bearer ${sub}|${email}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null, raw: res.body };
  };
  return { repo, mailer, handler, as };
}
