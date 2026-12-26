// HTTP API (API Gateway HTTP API, payload v2). Every route needs a Cognito ID token.
//
// Roles on a list:
//   owner  the people the list is for (and co-owners). They manage the gifts and never see reservations.
//   buyer  anyone who opened the share link and signed in. They see and make reservations.

import { createHash, randomBytes } from 'node:crypto';
import { HttpError } from './auth.mjs';
import { ChangedError, emailPk, listPk, sharePk, SoldOutError, userPk } from './repo.mjs';
import { buyerView, ownerView, PRIORITIES } from './views.mjs';
import { buildCoOwnerInvite, buildTestEmail } from './email.mjs';
import { createSanta } from './santa.mjs';

export const MAX_LISTS = 50;     // lists one person can own
export const MAX_ITEMS = 300;    // gifts on one list
export const MAX_OWNERS = 6;     // owners and pending co-owners on one list
const TEST_EMAILS_PER_HOUR = 5;
export const MAX_QTY = 99;
export const MAX_DETAILS = 30;  // label/value details on a profile (sizes, favorite color...)
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ID = /^[a-z0-9]{1,40}$/;
const CODE = /^[A-Za-z0-9]{6,20}$/;
const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const newId = () => randomBytes(8).toString('hex');

/** Gravatar's address for an email: SHA-256 of the trimmed, lowercased address. 160px for sharp 72px circles. */
export function gravatarUrl(email) {
  const hash = createHash('sha256').update(String(email ?? '').trim().toLowerCase()).digest('hex');
  return `https://gravatar.com/avatar/${hash}?s=160&r=g&d=404`;
}
export function newShareCode(len = 10) {
  const bytes = randomBytes(len);
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

// ---------- validation ----------
function str(v, field, { max = 200, required = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw new HttpError(400, `${field} is required`);
    return undefined;
  }
  if (typeof v !== 'string' && typeof v !== 'number') throw new HttpError(400, `${field} must be text`);
  const t = String(v).trim();
  if (t.length > max) throw new HttpError(400, `${field} is too long (max ${max} characters)`);
  if (required && !t) throw new HttpError(400, `${field} is required`);
  return t || undefined;
}

function int(v, field, { min = 1, max = MAX_QTY, fallback } = {}) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${field} must be a whole number from ${min} to ${max}`);
  return n;
}

function price(v) {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) throw new HttpError(400, 'Price must be an amount like 49.99');
  return Math.round(n * 100) / 100;
}

function url(v, field) {
  const t = str(v, field, { max: 2000 });
  if (!t) return undefined;
  let u;
  try { u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`); } catch { throw new HttpError(400, `${field} is not a valid web address`); }
  if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, `${field} must be a web address`);
  return u.href;
}

function date(v, field) {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
    throw new HttpError(400, `${field} must be a date (YYYY-MM-DD)`);
  }
  return v;
}

function email(v, field) {
  const e = str(v, field, { max: 254, required: true }).toLowerCase();
  if (!EMAIL.test(e)) throw new HttpError(400, `"${e}" is not a valid email address`);
  return e;
}

function idParam(v) {
  if (!ID.test(v ?? '')) throw new HttpError(404, 'Not found');
  return v;
}

const displayName = (profile, user) => profile?.name || user.email.split('@')[0];

// ---------- routing ----------
function route(method, path) {
  const p = path.replace(/\/+$/, '').split('/').filter(Boolean);
  const m = (pattern) => {
    const parts = pattern.split('/').filter(Boolean);
    if (parts.length !== p.length) return null;
    const params = {};
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].startsWith(':')) params[parts[i].slice(1)] = decodeURIComponent(p[i]);
      else if (parts[i] !== p[i]) return null;
    }
    return params;
  };
  const table = [
    ['GET', '/me', 'getMe'], ['PUT', '/me', 'putMe'], ['POST', '/me/test-email', 'testEmail'],
    ['POST', '/me/avatar', 'avatarUpload'], ['POST', '/me/avatar/:aid/complete', 'avatarComplete'], ['DELETE', '/me/avatar', 'avatarRemove'],
    ['POST', '/lists', 'createList'], ['POST', '/santas', 'createSanta'],
    ['PUT', '/lists/:id/wish', 'santaWish'], ['POST', '/lists/:id/invites', 'santaInvite'],
    ['DELETE', '/lists/:id/invites/:who', 'santaUninvite'], ['DELETE', '/lists/:id/people/:who', 'santaRemove'],
    ['PUT', '/lists/:id/exclusions', 'santaExclusions'], ['POST', '/lists/:id/draw', 'santaDraw'],
    ['DELETE', '/lists/:id/draw', 'santaUndraw'],
    ['GET', '/lists/:id', 'getList'], ['PUT', '/lists/:id', 'updateList'], ['DELETE', '/lists/:id', 'deleteList'],
    ['POST', '/lists/:id/items', 'addItem'],
    ['PUT', '/lists/:id/items/:itemId', 'updateItem'], ['DELETE', '/lists/:id/items/:itemId', 'removeItem'],
    ['POST', '/lists/:id/items/:itemId/move', 'moveItem'],
    ['POST', '/lists/:id/items-bulk', 'bulkItems'],
    ['GET', '/lists/:id/items/:itemId/givers', 'givers'], ['PUT', '/lists/:id/items/:itemId/received', 'receiveItem'], ['DELETE', '/lists/:id/items/:itemId/received', 'unreceiveItem'],
    ['PUT', '/lists/:id/items/:itemId/reservation', 'reserve'], ['DELETE', '/lists/:id/items/:itemId/reservation', 'release'],
    ['POST', '/lists/:id/owners', 'addOwner'], ['DELETE', '/lists/:id/owners/:who', 'removeOwner'],
    ['POST', '/lists/:id/share-code', 'newCode'],
    ['POST', '/lists/:id/photo', 'listPhotoUpload'], ['POST', '/lists/:id/photo/:pid/complete', 'listPhotoComplete'],
    ['DELETE', '/lists/:id/photo', 'listPhotoRemove'],
    ['DELETE', '/lists/:id/membership', 'leave'],
    ['POST', '/join/:code', 'join'],
    ['POST', '/link-details', 'linkDetails'],
  ];
  for (const [verb, pattern, name] of table) {
    if (verb !== method) continue;
    const params = m(pattern);
    if (params) return { name, params };
  }
  return null;
}

/**
 * @param {object} deps
 * @param {object} deps.repo        see repo.mjs
 * @param {Function} deps.verify    (authorization header) => { sub, email }
 * @param {object} [deps.mailer]    { send({ to, subject, html, text }) }
 * @param {string} [deps.appUrl]
 * @param {Function} [deps.readLink] (url) => { name, price, imageUrl } read from a product page, or null
 * @param {object} [deps.files]     private photo storage (files.mjs)
 * @param {object} [deps.session]   the sign-in routes (session.mjs); they need no ID token
 * @param {Function} [deps.now]
 */
export function createApi({ repo, verify, mailer, appUrl = '', readLink, files, session, devOrigin = '', now = () => new Date() }) {
  const iso = () => now().toISOString();
  const santa = createSanta({
    repo, mailer, appUrl, iso, newShareCode, sharePk,
    v: { str, price, date, email, idParam }, profileOut: (u, p) => profileOut(u, p),
  });
  // A Secret Santa is a list too (kind 'santa'); the gift routes don't apply to it.
  async function loadSanta(listId) {
    const meta = await loadMeta(idParam(listId));
    if (meta.kind !== 'santa') throw new HttpError(404, 'Not found');
    return meta;
  }

  // ---------- profile photo (same as Vehicle Maintenance and Occasions Address Book) ----------
  // The browser crops the photo to a square JPEG, asks for an upload link, PUTs the file straight
  // to the private bucket, then calls complete so the API can check it arrived and is small enough.
  const AVATAR_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  const AVATAR_MAX = 5 * 1024 * 1024;
  const avatarKey = (sub, id, type) => `avatars/${sub}/${id}.${AVATAR_TYPES[type]}`;
  const needFiles = () => { if (!files) throw new HttpError(503, 'Photo storage is not set up'); };

  // The profile as the app sees it: the stored photo becomes a link that works for an hour.
  // gravatarUrl is the person's Gravatar, if they have one (d=404 makes Gravatar answer "not found"
  // when they don't, so the app shows initials). An uploaded photo always wins.
  async function profileOut(user, profile) {
    const avatar = profile?.avatar;
    return {
      sub: user.sub, email: user.email, name: profile?.name ?? null,
      details: profile?.details ?? [],
      avatarUrl: avatar && files ? await files.signDownload(avatar.key, { name: 'avatar', type: avatar.type }) : null,
      gravatarUrl: gravatarUrl(user.email),
    };
  }

  // A list's photo: same rules as profile photos; anyone on the list sees it through a signed link.
  const LIST_PHOTO_MAX = 8 * 1024 * 1024;
  const listPhotoKey = (listId, id) => `lists/${listId}/${id}.jpg`;
  const photoLink = async (meta) => (meta?.photo && files ? files.signDownload(meta.photo.key, { name: 'list', type: meta.photo.type }) : null);

  async function profileOf(user) {
    return repo.get(userPk(user.sub), 'PROFILE');
  }

  async function loadMeta(listId) {
    const meta = await repo.get(listPk(listId), 'META');
    if (!meta) throw new HttpError(404, 'This list no longer exists');
    return meta;
  }

  // Turns a co-owner invitation for this person into ownership.
  async function claimInvite(user, meta) {
    const inv = await repo.get(emailPk(user.email), `OWNINV#${meta.id}`);
    if (!inv) return null;
    const profile = await profileOf(user);
    const owner = { sub: user.sub, email: user.email, name: profile?.name ?? null };
    meta.owners = [...(meta.owners ?? []).filter((o) => o.sub !== user.sub), owner];
    meta.pendingOwners = (meta.pendingOwners ?? []).filter((e) => e !== user.email);
    await repo.put(meta);
    await repo.batchPut([
      { PK: listPk(meta.id), SK: `MEMBER#${user.sub}`, role: 'owner', email: user.email, at: iso() },
      { PK: userPk(user.sub), SK: `LIST#${meta.id}`, listId: meta.id, role: 'owner', at: iso() },
    ]);
    await repo.del(emailPk(user.email), `OWNINV#${meta.id}`);
    return 'owner';
  }

  /** The caller's role on the list, or 404 if they aren't on it. */
  async function roleOn(user, meta) {
    if (meta.kind === 'santa') throw new HttpError(404, "That doesn't apply to a Secret Santa");
    if ((meta.owners ?? []).some((o) => o.sub === user.sub)) return 'owner';
    const member = await repo.get(listPk(meta.id), `MEMBER#${user.sub}`);
    if (member?.role === 'buyer') {
      // An invitation to co-own beats being a buyer.
      return (await claimInvite(user, meta)) ?? 'buyer';
    }
    if (await claimInvite(user, meta)) return 'owner';
    throw new HttpError(404, "This list isn't shared with you");
  }

  async function requireOwner(user, listId, { santaOk = false } = {}) {
    const meta = await loadMeta(listId);
    if (meta.kind === 'santa') {
      if (!santaOk) throw new HttpError(400, "That doesn't apply to a Secret Santa");
      if (await santa.roleOn(user, meta) !== 'organizer') throw new HttpError(403, 'Only the organizer can do that');
      return meta;
    }
    if (await roleOn(user, meta) !== 'owner') throw new HttpError(403, 'Only the list owners can do that');
    return meta;
  }

  async function view(user, meta, role) {
    const out = await baseView(user, meta, role);
    out.list.photoUrl = await photoLink(meta);
    // Each owner's profile details (sizes, favorite color...), for everyone on the list.
    const owners = meta.owners ?? [];
    const profiles = owners.length ? await repo.batchGet(owners.map((o) => ({ PK: userPk(o.sub), SK: 'PROFILE' }))) : [];
    const bySub = new Map(profiles.map((pr) => [pr.PK.slice(5), pr]));
    out.list.ownerDetails = owners
      .map((o) => ({ sub: o.sub, name: o.name || (o.email ?? '').split('@')[0], details: bySub.get(o.sub)?.details ?? [] }))
      .filter((o) => o.details.length);
    return out;
  }

  async function baseView(user, meta, role) {
    if (role === 'owner') {
      const items = await repo.query(listPk(meta.id), 'ITEM#');
      return ownerView({ meta, items, me: user });
    }
    const all = await repo.query(listPk(meta.id));
    return buyerView({
      meta,
      items: all.filter((r) => r.SK.startsWith('ITEM#')),
      reservations: all.filter((r) => r.SK.startsWith('RES#')),
      me: user,
    });
  }

  function itemFields(body, existing = {}) {
    const priority = body.priority ?? existing.priority ?? 'normal';
    if (!PRIORITIES.includes(priority)) throw new HttpError(400, 'Priority must be high, normal or low');
    return {
      name: str(body.name, 'Gift name', { max: 200 }),
      url: url(body.url, 'Link'),
      price: price(body.price),
      qty: int(body.qty, 'Quantity', { fallback: 1 }),
      priority,
      category: str(body.category, 'Category', { max: 40 }),
      notes: str(body.notes, 'Notes', { max: 1000 }),
      imageUrl: url(body.imageUrl, 'Picture link'),
    };
  }

  // Takes a gift off a list. If someone reserved it, it stays (marked removed) so they can see it
  // was taken off. The owner can't tell the difference: either way it's gone from their view.
  async function takeOff(meta, item) {
    const pk = listPk(meta.id);
    const reserved = await repo.query(pk, `RES#${item.id}#`);
    if (reserved.length) await repo.put({ ...item, removed: true, removedAt: iso() });
    else await repo.batchDel([{ PK: pk, SK: item.SK }, { PK: pk, SK: `COUNT#${item.id}` }]);
  }

  // The list a gift can be moved to: another list this person owns.
  async function moveTarget(user, meta, toListId) {
    const toId = idParam(String(toListId ?? ''));
    if (toId === meta.id) throw new HttpError(400, 'Pick a different list');
    const target = await loadMeta(toId);
    if (await roleOn(user, target).catch(() => null) !== 'owner') throw new HttpError(403, 'You can only move gifts to your own lists');
    return target;
  }

  // Carries gifts over to another list: a fresh copy there (no reservations), and gone from the
  // old list exactly as if removed, so the owner learns nothing about reservations.
  async function moveTo(meta, target, items) {
    const count = (await repo.query(listPk(target.id), 'ITEM#')).filter((i) => !i.removed).length;
    if (count + items.length > MAX_ITEMS) throw new HttpError(400, `"${target.title}" can hold only ${MAX_ITEMS} gifts`);
    for (const item of items) {
      const fresh = newId();
      const { PK, SK, id: _old, removed, removedAt, ...fields } = item;
      await repo.put({ ...fields, PK: listPk(target.id), SK: `ITEM#${fresh}`, id: fresh, movedFrom: meta.id, createdAt: iso(), updatedAt: iso() });
      await takeOff(meta, item);
    }
  }

  // Who gave a gift, for filling in "From" when the owner marks it received. This is the one
  // place an owner learns anything about reservations, so it only answers once the list's event
  // date has passed (the surprise is over); before that, and on lists with no event date, null.
  // People who marked it bought come first; if nobody did, whoever reserved it.
  async function giversFor(meta, item) {
    const today = now().toISOString().slice(0, 10);
    if (!meta.eventDate || meta.eventDate > today) return null;
    const res = await repo.query(listPk(meta.id), `RES#${item.id}#`);
    const bought = res.filter((r) => r.status === 'purchased');
    const names = [...new Set((bought.length ? bought : res).map((r) => r.buyerName).filter(Boolean))];
    if (!names.length) return null;
    return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} & ${names.at(-1)}`;
  }

  // What the owner records when a gift arrives. Owners can't see who bought what, so "from" is
  // whatever they type (they know who handed it to them).
  function receivedFields(body) {
    const on = date(body.on, 'Date received');
    if (!on) throw new HttpError(400, 'Enter the date you received it');
    const out = { on, at: iso() };
    const from = str(body.from, 'From', { max: 120 });
    const event = str(body.event, 'Event', { max: 120 });
    const note = str(body.note, 'Note', { max: 500 });
    if (from) out.from = from;
    if (event) out.event = event;
    if (note) out.note = note;
    return out;
  }

  // A gift saved with a link fills in whatever was left blank (name, price, picture) from the
  // product page: on a new gift, or when an existing gift's link changes. Typed values always win.
  async function withDetails(fields, previousUrl) {
    if (readLink && fields.url && fields.url !== previousUrl && (!fields.name || fields.price === undefined || !fields.imageUrl)) {
      const found = await readLink(fields.url);
      if (found) {
        fields.name ??= found.name ?? undefined;
        fields.price ??= found.price ?? undefined;
        fields.imageUrl ??= found.imageUrl ?? undefined;
      }
    }
    if (!fields.name) {
      throw new HttpError(400, fields.url ? "Couldn't read the gift's name from that link. Type a name for it." : 'Gift name is required');
    }
    return fields;
  }

  // Free-form label/value pairs on a person's profile ("Shirt size": "L"), shown on every list
  // they own. Blank rows are dropped; order is kept.
  function details(v) {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new HttpError(400, 'Details must be a list');
    const out = [];
    for (const d of v) {
      if (!d || typeof d !== 'object') throw new HttpError(400, 'Each detail needs a label and a value');
      const label = str(d.label, 'Detail label', { max: 60 });
      const value = str(d.value, `Value for "${label ?? 'detail'}"`, { max: 300 });
      if (!label && !value) continue;
      if (!label) throw new HttpError(400, `Give "${value}" a label`);
      if (!value) throw new HttpError(400, `Fill in a value for "${label}"`);
      out.push({ label, value });
    }
    if (out.length > MAX_DETAILS) throw new HttpError(400, `You can have up to ${MAX_DETAILS} details`);
    return out;
  }

  // How the list photo is framed: the point it's centered on (percent across and down) and a zoom.
  function photoFrame(v) {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'object') throw new HttpError(400, 'Photo framing is not valid');
    const n = (x, lo, hi, def) => { const f = Number(x ?? def); return Number.isFinite(f) ? Math.min(hi, Math.max(lo, Math.round(f * 100) / 100)) : def; };
    // "whole": the photo in its own shape, nothing cropped; "fill": the wide banner, framed by x/y/zoom.
    const mode = v.mode === 'fill' ? 'fill' : 'whole';
    return { mode, x: n(v.x, 0, 100, 50), y: n(v.y, 0, 100, 50), zoom: n(v.zoom, 1, 4, 1) };
  }

  function listFields(body) {
    return {
      title: str(body.title, 'List name', { max: 120, required: true }),
      photoFrame: photoFrame(body.photoFrame),
      occasion: str(body.occasion, 'Occasion', { max: 60 }),
      eventDate: date(body.eventDate, 'Date'),
      notes: str(body.notes, 'Notes', { max: 1000 }),
    };
  }

  const handlers = {
    async getMe(user) {
      let profile = await profileOf(user);
      // After a confirmed email change the sign-in token carries the new address; bring the
      // profile and the owner entries on this person's lists up to date.
      if (profile?.email && profile.email !== user.email) {
        profile = { ...profile, email: user.email, updatedAt: iso() };
        await repo.put(profile);
        for (const l of await repo.query(userPk(user.sub), 'LIST#')) {
          const meta = await repo.get(listPk(l.listId), 'META');
          if (meta && (meta.owners ?? []).some((o) => o.sub === user.sub)) {
            meta.owners = meta.owners.map((o) => (o.sub === user.sub ? { ...o, email: user.email } : o));
            await repo.put(meta);
          }
          const member = await repo.get(listPk(l.listId), `MEMBER#${user.sub}`);
          if (member) await repo.put({ ...member, email: user.email });
        }
      }
      // Co-owner invitations waiting for this email address become lists right away.
      const invites = await repo.query(emailPk(user.email), 'OWNINV#');
      for (const inv of invites) {
        const meta = await repo.get(listPk(inv.listId), 'META');
        if (meta) await claimInvite(user, meta);
        else await repo.del(inv.PK, inv.SK);
      }
      for (const inv of await repo.query(emailPk(user.email), 'SANTAINV#')) {
        const meta = await repo.get(listPk(inv.listId), 'META');
        if (meta && !meta.drawnAt) await santa.roleOn(user, meta).catch(() => {});
        else await repo.del(inv.PK, inv.SK);
      }
      const links = await repo.query(userPk(user.sub), 'LIST#');
      const metas = links.length ? await repo.batchGet(links.map((l) => ({ PK: listPk(l.listId), SK: 'META' }))) : [];
      const byId = new Map(metas.map((m) => [m.id, m]));
      const lists = await Promise.all(links.filter((l) => byId.has(l.listId)).map(async (l) => {
        const m = byId.get(l.listId);
        return {
          id: m.id, title: m.title, occasion: m.occasion ?? null, eventDate: m.eventDate ?? null,
          kind: m.kind ?? 'list', budget: m.budget ?? null, drawnAt: m.drawnAt ?? null,
          role: l.role, ownerNames: (m.owners ?? []).map((o) => o.name || o.email.split('@')[0]),
          photoUrl: await photoLink(m),
          photoFrame: m.photoFrame ?? null,
        };
      }));
      return { profile: await profileOut(user, profile), lists };
    },

    // Sends a fixed test message, so you can check that Wishfolio's email reaches an address.
    // Any address, but at most TEST_EMAILS_PER_HOUR per person, and the text can't be changed.
    async testEmail(user, body) {
      if (!mailer) throw new HttpError(503, 'Email is not set up');
      const to = body.to ? email(body.to, 'Email') : user.email;
      const profile = (await repo.get(userPk(user.sub), 'PROFILE')) ?? { PK: userPk(user.sub), SK: 'PROFILE' };
      const hourAgo = now().getTime() - 3600_000;
      const recent = (profile.testEmails ?? []).filter((t) => Date.parse(t) > hourAgo);
      if (recent.length >= TEST_EMAILS_PER_HOUR) throw new HttpError(429, `You can send ${TEST_EMAILS_PER_HOUR} test emails an hour. Try again later.`);
      const sentAt = iso();
      let result;
      try {
        result = await mailer.send({ to, ...buildTestEmail({ to, sentAt, appUrl }) });
      } catch (err) {
        console.error('Test email failed', err);
        throw new HttpError(502, `Amazon SES didn't accept the email: ${err?.message ?? 'unknown error'}`);
      }
      await repo.put({ ...profile, testEmails: [...recent, sentAt] });
      return { to, sentAt, messageId: result?.messageId ?? null };
    },

    async putMe(user, body) {
      const name = str(body.name, 'Name', { max: 80, required: true });
      const cur = await profileOf(user);
      const updated = { ...(cur ?? {}), PK: userPk(user.sub), SK: 'PROFILE', email: user.email, name, updatedAt: iso() };
      if (body.details !== undefined) updated.details = details(body.details);
      await repo.put(updated);
      // Keep the name on the lists this person owns up to date.
      const links = await repo.query(userPk(user.sub), 'LIST#');
      for (const l of links.filter((x) => x.role === 'owner')) {
        const meta = await repo.get(listPk(l.listId), 'META');
        if (!meta) continue;
        meta.owners = (meta.owners ?? []).map((o) => (o.sub === user.sub ? { ...o, name } : o));
        await repo.put(meta);
      }
      return { profile: await profileOut(user, updated) };
    },

    async avatarUpload(user, body) {
      needFiles();
      const type = String(body.type ?? '');
      if (!AVATAR_TYPES[type]) throw new HttpError(400, 'Use a JPEG, PNG or WebP image');
      const size = Number(body.size);
      if (!Number.isInteger(size) || size < 1) throw new HttpError(400, 'File size is required');
      if (size > AVATAR_MAX) throw new HttpError(400, 'Profile photos can be up to 5 MB');
      const id = newId();
      return { id, uploadUrl: await files.signUpload(avatarKey(user.sub, id, type), { type, size }) };
    },

    async avatarComplete(user, body, { aid }) {
      needFiles();
      if (!/^[a-f0-9]{16}$/.test(aid ?? '')) throw new HttpError(400, 'Invalid upload');
      const type = String(body.type ?? '');
      if (!AVATAR_TYPES[type]) throw new HttpError(400, 'Use a JPEG, PNG or WebP image');
      const key = avatarKey(user.sub, aid, type);
      const size = await files.size(key);
      if (size === null) throw new HttpError(409, 'The upload did not finish. Please try again.');
      if (size > AVATAR_MAX) { await files.remove([key]); throw new HttpError(400, 'Profile photos can be up to 5 MB'); }
      const cur = (await profileOf(user)) ?? { PK: userPk(user.sub), SK: 'PROFILE', email: user.email };
      const old = cur.avatar?.key;
      const updated = { ...cur, avatar: { key, type, updatedAt: iso() } };
      await repo.put(updated);
      if (old && old !== key) await files.remove([old]);
      return { profile: await profileOut(user, updated) };
    },

    async avatarRemove(user) {
      const cur = await profileOf(user);
      if (!cur) return { profile: await profileOut(user, null) };
      if (cur.avatar && files) await files.remove([cur.avatar.key]);
      const { avatar, ...rest } = cur;
      await repo.put(rest);
      return { profile: await profileOut(user, rest) };
    },

    async createList(user, body) {
      const owned = (await repo.query(userPk(user.sub), 'LIST#')).filter((l) => l.role === 'owner');
      if (owned.length >= MAX_LISTS) throw new HttpError(400, `You can have up to ${MAX_LISTS} lists`);
      const profile = await profileOf(user);
      const id = newId();
      const code = newShareCode();
      const meta = {
        PK: listPk(id), SK: 'META', id, ...listFields(body),
        owners: [{ sub: user.sub, email: user.email, name: profile?.name ?? null }],
        pendingOwners: [], shareCode: code, createdAt: iso(), updatedAt: iso(),
      };
      await repo.batchPut([
        meta,
        { PK: listPk(id), SK: `MEMBER#${user.sub}`, role: 'owner', email: user.email, at: iso() },
        { PK: userPk(user.sub), SK: `LIST#${id}`, listId: id, role: 'owner', at: iso() },
        { PK: sharePk(code), SK: 'SHARE', listId: id, at: iso() },
      ]);
      return { status: 201, body: await view(user, meta, 'owner') };
    },

    async createSanta(user, body) {
      const owned = (await repo.query(userPk(user.sub), 'LIST#')).filter((l) => l.role === 'owner');
      if (owned.length >= MAX_LISTS) throw new HttpError(400, `You can have up to ${MAX_LISTS} lists`);
      return santa.create(user, body);
    },
    santaWish: async (user, body, { id }) => santa.setWish(user, await loadSanta(id), body),
    santaInvite: async (user, body, { id }) => santa.invite(user, await loadSanta(id), body),
    santaUninvite: async (user, _b, { id, who }) => santa.uninvite(user, await loadSanta(id), who),
    santaRemove: async (user, _b, { id, who }) => santa.removePerson(user, await loadSanta(id), who),
    santaExclusions: async (user, body, { id }) => santa.setExclusions(user, await loadSanta(id), body),
    santaDraw: async (user, body, { id }) => santa.draw(user, await loadSanta(id), body),
    santaUndraw: async (user, _b, { id }) => santa.undoDraw(user, await loadSanta(id)),

    async getList(user, _body, { id }) {
      const meta = await loadMeta(idParam(id));
      if (meta.kind === 'santa') return santa.view(user, meta, await santa.roleOn(user, meta));
      return view(user, meta, await roleOn(user, meta));
    },

    async updateList(user, body, { id }) {
      const found = await loadMeta(idParam(id));
      if (found.kind === 'santa') return santa.update(user, found, body);
      const meta = await requireOwner(user, idParam(id));
      Object.assign(meta, listFields(body), { updatedAt: iso() });
      await repo.put(meta);
      return view(user, meta, 'owner');
    },

    async deleteList(user, _body, { id }) {
      const meta = await requireOwner(user, idParam(id), { santaOk: true });
      const all = await repo.query(listPk(meta.id));
      const keys = all.map(({ PK, SK }) => ({ PK, SK }));
      for (const m of all.filter((r) => r.SK.startsWith('MEMBER#'))) keys.push({ PK: userPk(m.SK.slice(7)), SK: `LIST#${meta.id}` });
      for (const e of meta.pendingOwners ?? []) keys.push({ PK: emailPk(e), SK: `OWNINV#${meta.id}` });
      for (const e of meta.invited ?? []) keys.push({ PK: emailPk(e), SK: `SANTAINV#${meta.id}` });
      if (meta.shareCode) keys.push({ PK: sharePk(meta.shareCode), SK: 'SHARE' });
      await repo.batchDel(keys);
      if (meta.photo && files) await files.remove([meta.photo.key]).catch((e) => console.error('List photo', e));
      return { status: 204 };
    },

    async addItem(user, body, { id }) {
      const meta = await requireOwner(user, idParam(id));
      const existing = await repo.query(listPk(meta.id), 'ITEM#');
      if (existing.filter((i) => !i.removed).length >= MAX_ITEMS) throw new HttpError(400, `A list can have up to ${MAX_ITEMS} gifts`);
      const itemId = newId();
      const fields = await withDetails(itemFields(body));
      await repo.put({ PK: listPk(meta.id), SK: `ITEM#${itemId}`, id: itemId, ...fields, createdAt: iso(), updatedAt: iso() });
      return { status: 201, body: await view(user, meta, 'owner') };
    },

    async updateItem(user, body, { id, itemId }) {
      const meta = await requireOwner(user, idParam(id));
      const item = await repo.get(listPk(meta.id), `ITEM#${idParam(itemId)}`);
      if (!item || item.removed) throw new HttpError(404, 'That gift is no longer on the list');
      await repo.put({ ...item, ...(await withDetails(itemFields(body, item), item.url)), updatedAt: iso() });
      return view(user, meta, 'owner');
    },

    async givers(user, _body, { id, itemId }) {
      const meta = await requireOwner(user, idParam(id));
      const item = await repo.get(listPk(meta.id), `ITEM#${idParam(itemId)}`);
      if (!item || item.removed) throw new HttpError(404, 'That gift is no longer on the list');
      return { from: await giversFor(meta, item) };
    },

    // Marks a gift received (or updates what was recorded); it moves to the list's Received section.
    // A blank "From" is filled in with who gave it, once the event date has passed.
    async receiveItem(user, body, { id, itemId }) {
      const meta = await requireOwner(user, idParam(id));
      const item = await repo.get(listPk(meta.id), `ITEM#${idParam(itemId)}`);
      if (!item || item.removed) throw new HttpError(404, 'That gift is no longer on the list');
      const received = receivedFields(body);
      if (!received.from) { const from = await giversFor(meta, item); if (from) received.from = from; }
      await repo.put({ ...item, received, updatedAt: iso() });
      return view(user, meta, 'owner');
    },

    // Undo: back on the list as a gift still wanted.
    async unreceiveItem(user, _body, { id, itemId }) {
      const meta = await requireOwner(user, idParam(id));
      const item = await repo.get(listPk(meta.id), `ITEM#${idParam(itemId)}`);
      if (!item || item.removed) throw new HttpError(404, 'That gift is no longer on the list');
      const { received: _r, ...rest } = item;
      await repo.put({ ...rest, updatedAt: iso() });
      return view(user, meta, 'owner');
    },

    async removeItem(user, _body, { id, itemId }) {
      const meta = await requireOwner(user, idParam(id));
      const item = await repo.get(listPk(meta.id), `ITEM#${idParam(itemId)}`);
      if (item && !item.removed) await takeOff(meta, item);
      return view(user, meta, 'owner');
    },

    // Carries a gift over to another list the caller owns ("didn't get it for Christmas, put it on
    // the birthday list"). The new list gets a fresh copy with no reservations; the old one loses it
    // exactly as if it had been removed, so the owner learns nothing about reservations.
    async moveItem(user, body, { id, itemId }) {
      const meta = await requireOwner(user, idParam(id));
      const target = await moveTarget(user, meta, body.toListId);
      const item = await repo.get(listPk(meta.id), `ITEM#${idParam(itemId)}`);
      if (!item || item.removed) throw new HttpError(404, 'That gift is no longer on the list');
      if (item.received) throw new HttpError(400, 'A received gift stays with the list it was received from');
      await moveTo(meta, target, [item]);
      return { ...(await view(user, meta, 'owner')), movedTo: { id: target.id, title: target.title } };
    },

    // Several gifts at once: change some fields on all of them, remove them, or move them.
    //   { ids, action: 'update', set: { category?, priority?, qty?, notes? } }  only the keys sent change
    //   { ids, action: 'remove' }
    //   { ids, action: 'move', toListId }
    //   { ids, action: 'receive', set: { on, from?, event?, note? } }
    async bulkItems(user, body, { id }) {
      const meta = await requireOwner(user, idParam(id));
      if (!Array.isArray(body.ids) || !body.ids.length) throw new HttpError(400, 'Select at least one gift');
      if (body.ids.length > MAX_ITEMS) throw new HttpError(400, 'Too many gifts selected');
      const wanted = new Set(body.ids.map((x) => idParam(String(x))));
      const items = (await repo.query(listPk(meta.id), 'ITEM#')).filter((i) => !i.removed && wanted.has(i.id));
      if (!items.length) throw new HttpError(404, 'Those gifts are no longer on the list');
      if (body.action === 'update') {
        const set = body.set && typeof body.set === 'object' ? body.set : {};
        const change = {};
        if ('category' in set) change.category = str(set.category, 'Category', { max: 40 }) ?? null;
        if ('notes' in set) change.notes = str(set.notes, 'Notes', { max: 1000 }) ?? null;
        if ('qty' in set) change.qty = int(set.qty, 'Quantity', { fallback: 1 });
        if ('priority' in set) {
          if (!PRIORITIES.includes(set.priority)) throw new HttpError(400, 'Priority must be high, normal or low');
          change.priority = set.priority;
        }
        if (!Object.keys(change).length) throw new HttpError(400, 'Choose something to change');
        for (const item of items) {
          const next = { ...item, ...change, updatedAt: iso() };
          for (const k of Object.keys(change)) if (next[k] === null) delete next[k];
          await repo.put(next);
        }
        return { ...(await view(user, meta, 'owner')), changed: items.length };
      }
      if (body.action === 'remove') {
        for (const item of items) await takeOff(meta, item);
        return { ...(await view(user, meta, 'owner')), changed: items.length };
      }
      if (body.action === 'receive') {
        const received = receivedFields(body.set ?? {});
        for (const item of items) {
          const own = { ...received };
          if (!own.from) { const from = await giversFor(meta, item); if (from) own.from = from; }
          await repo.put({ ...item, received: own, updatedAt: iso() });
        }
        return { ...(await view(user, meta, 'owner')), changed: items.length };
      }
      if (body.action === 'move') {
        const target = await moveTarget(user, meta, body.toListId);
        if (items.some((i) => i.received)) throw new HttpError(400, 'A received gift stays with the list it was received from');
        await moveTo(meta, target, items);
        return { ...(await view(user, meta, 'owner')), changed: items.length, movedTo: { id: target.id, title: target.title } };
      }
      throw new HttpError(400, 'Unknown action');
    },

    async reserve(user, body, { id, itemId }) {
      const meta = await loadMeta(idParam(id));
      if (await roleOn(user, meta) !== 'buyer') throw new HttpError(403, "You can't reserve gifts on your own list");
      const pk = listPk(meta.id);
      const item = await repo.get(pk, `ITEM#${idParam(itemId)}`);
      if (!item) throw new HttpError(404, 'That gift is no longer on the list');
      const mine = await repo.get(pk, `RES#${item.id}#${user.sub}`);
      const wanted = item.qty ?? 1;
      const qty = int(body.qty, 'Quantity', { fallback: mine?.qty ?? 1 });
      const status = body.status ?? mine?.status ?? 'reserved';
      if (!['reserved', 'purchased'].includes(status)) throw new HttpError(400, 'Status must be reserved or purchased');
      if (item.removed && (!mine || qty > mine.qty)) throw new HttpError(409, 'The owners took this gift off the list');
      const profile = await profileOf(user);
      try {
        await repo.saveReservation({
          listId: meta.id, itemId: item.id, wanted, previousQty: mine?.qty ?? 0,
          reservation: {
            PK: pk, SK: `RES#${item.id}#${user.sub}`, itemId: item.id, sub: user.sub,
            buyerName: displayName(profile, user), qty, status,
            reservedAt: mine?.reservedAt ?? iso(), updatedAt: iso(),
            ...(status === 'purchased' ? { purchasedAt: mine?.purchasedAt ?? iso() } : {}),
          },
        });
      } catch (e) {
        if (e instanceof SoldOutError) throw new HttpError(409, 'Not enough of this gift is left for that. The list has been refreshed.', 'sold_out');
        if (e instanceof ChangedError) throw new HttpError(409, 'Your reservation just changed. The list has been refreshed.', 'changed');
        throw e;
      }
      return view(user, meta, 'buyer');
    },

    async release(user, _body, { id, itemId }) {
      const meta = await loadMeta(idParam(id));
      if (await roleOn(user, meta) !== 'buyer') throw new HttpError(403, 'Only buyers have reservations');
      const pk = listPk(meta.id);
      const mine = await repo.get(pk, `RES#${idParam(itemId)}#${user.sub}`);
      if (mine) {
        try {
          await repo.dropReservation({ listId: meta.id, itemId, sub: user.sub, qty: mine.qty });
        } catch (e) {
          if (e instanceof ChangedError) throw new HttpError(409, 'Your reservation just changed. The list has been refreshed.', 'changed');
          throw e;
        }
        // A removed gift disappears for good once nobody holds it.
        const item = await repo.get(pk, `ITEM#${itemId}`);
        if (item?.removed && !(await repo.query(pk, `RES#${itemId}#`)).length) {
          await repo.batchDel([{ PK: pk, SK: item.SK }, { PK: pk, SK: `COUNT#${itemId}` }]);
        }
      }
      return view(user, meta, 'buyer');
    },

    async addOwner(user, body, { id }) {
      const meta = await requireOwner(user, idParam(id));
      const to = email(body.email, 'Email');
      if ((meta.owners ?? []).some((o) => o.email === to)) throw new HttpError(409, 'That person is already an owner');
      if ((meta.pendingOwners ?? []).includes(to)) return view(user, meta, 'owner');
      if ((meta.owners?.length ?? 0) + (meta.pendingOwners?.length ?? 0) >= MAX_OWNERS) {
        throw new HttpError(400, `A list can have up to ${MAX_OWNERS} owners`);
      }
      meta.pendingOwners = [...(meta.pendingOwners ?? []), to];
      await repo.put({ PK: emailPk(to), SK: `OWNINV#${meta.id}`, listId: meta.id, invitedBy: user.email, at: iso() });
      await repo.put(meta);
      if (mailer) {
        const profile = await profileOf(user);
        const m = buildCoOwnerInvite({ fromName: displayName(profile, user), title: meta.title, appUrl });
        await mailer.send({ to, subject: m.subject, html: m.html, text: m.text })
          .catch((e) => console.error('Co-owner email failed', e));
      }
      return view(user, meta, 'owner');
    },

    async removeOwner(user, _body, { id, who }) {
      const meta = await requireOwner(user, idParam(id));
      if (EMAIL.test(who)) { // a pending invitation
        const e = who.toLowerCase();
        meta.pendingOwners = (meta.pendingOwners ?? []).filter((x) => x !== e);
        await repo.del(emailPk(e), `OWNINV#${meta.id}`);
        await repo.put(meta);
        return view(user, meta, 'owner');
      }
      if (!(meta.owners ?? []).some((o) => o.sub === who)) throw new HttpError(404, 'Not an owner of this list');
      if (meta.owners.length === 1) throw new HttpError(400, 'A list needs at least one owner. Delete the list instead.');
      meta.owners = meta.owners.filter((o) => o.sub !== who);
      await repo.put(meta);
      await repo.batchDel([{ PK: listPk(meta.id), SK: `MEMBER#${who}` }, { PK: userPk(who), SK: `LIST#${meta.id}` }]);
      if (who === user.sub) return { status: 204 };
      return view(user, meta, 'owner');
    },

    async listPhotoUpload(user, body, { id }) {
      needFiles();
      const meta = await requireOwner(user, idParam(id));
      if (body.type !== 'image/jpeg') throw new HttpError(400, 'Upload the photo as a JPEG');
      const size = Number(body.size);
      if (!Number.isInteger(size) || size < 1) throw new HttpError(400, 'File size is required');
      if (size > LIST_PHOTO_MAX) throw new HttpError(400, 'List photos can be up to 8 MB');
      const pid = newId();
      return { id: pid, uploadUrl: await files.signUpload(listPhotoKey(meta.id, pid), { type: 'image/jpeg', size }) };
    },

    async listPhotoComplete(user, _body, { id, pid }) {
      needFiles();
      const meta = await requireOwner(user, idParam(id));
      if (!/^[a-f0-9]{16}$/.test(pid ?? '')) throw new HttpError(400, 'Invalid upload');
      const key = listPhotoKey(meta.id, pid);
      const size = await files.size(key);
      if (size === null) throw new HttpError(409, 'The upload did not finish. Please try again.');
      if (size > LIST_PHOTO_MAX) { await files.remove([key]); throw new HttpError(400, 'List photos can be up to 8 MB'); }
      const old = meta.photo?.key;
      meta.photo = { key, type: 'image/jpeg', updatedAt: iso() };
      delete meta.photoFrame; // a new photo starts centered
      meta.updatedAt = iso();
      await repo.put(meta);
      if (old && old !== key) await files.remove([old]);
      return view(user, meta, 'owner');
    },

    async listPhotoRemove(user, _body, { id }) {
      const meta = await requireOwner(user, idParam(id));
      if (meta.photo && files) await files.remove([meta.photo.key]);
      delete meta.photo;
      delete meta.photoFrame;
      meta.updatedAt = iso();
      await repo.put(meta);
      return view(user, meta, 'owner');
    },

    async newCode(user, _body, { id }) {
      const meta = await requireOwner(user, idParam(id), { santaOk: true });
      const code = newShareCode();
      const old = meta.shareCode;
      meta.shareCode = code;
      await repo.put({ PK: sharePk(code), SK: 'SHARE', listId: meta.id, at: iso() });
      await repo.put(meta);
      if (old) await repo.del(sharePk(old), 'SHARE');
      if (meta.kind === 'santa') return santa.view(user, meta, 'organizer');
      return view(user, meta, 'owner');
    },

    async leave(user, _body, { id }) {
      const meta = await loadMeta(idParam(id));
      if (meta.kind === 'santa') return santa.leave(user, meta);
      const role = await roleOn(user, meta);
      if (role === 'owner') return handlers.removeOwner(user, {}, { id, who: user.sub });
      const pk = listPk(meta.id);
      // Gifts already bought stay counted; reservations not yet bought go back on the list.
      const mine = (await repo.query(pk, 'RES#')).filter((r) => r.sub === user.sub && r.status !== 'purchased');
      for (const r of mine) await repo.dropReservation({ listId: meta.id, itemId: r.itemId, sub: user.sub, qty: r.qty });
      await repo.batchDel([{ PK: pk, SK: `MEMBER#${user.sub}` }, { PK: userPk(user.sub), SK: `LIST#${meta.id}` }]);
      return { status: 204 };
    },

    // What the Add gift dialog fills in when a link is pasted.
    async linkDetails(_user, body) {
      const link = url(body.url, 'Link');
      if (!link) throw new HttpError(400, 'Link is required');
      const found = readLink ? await readLink(link) : null;
      return { url: link, name: found?.name ?? null, price: found?.price ?? null, imageUrl: found?.imageUrl ?? null };
    },

    async join(user, _body, { code }) {
      if (!CODE.test(code ?? '')) throw new HttpError(404, 'This share link is not valid');
      const share = await repo.get(sharePk(code), 'SHARE');
      if (!share) throw new HttpError(404, 'This share link is no longer valid. Ask for a new one.');
      const meta = await loadMeta(share.listId);
      if (meta.kind === 'santa') return santa.join(user, meta);
      let role;
      try { role = await roleOn(user, meta); } catch (e) { if (e.status !== 404) throw e; }
      if (!role) {
        role = 'buyer';
        await repo.batchPut([
          { PK: listPk(meta.id), SK: `MEMBER#${user.sub}`, role, email: user.email, at: iso() },
          { PK: userPk(user.sub), SK: `LIST#${meta.id}`, listId: meta.id, role, at: iso() },
        ]);
      }
      return { listId: meta.id, role };
    },
  };

  // CORS is answered here, not by API Gateway: the website calls the API from its own address
  // (wishfolio.org/api) and needs none; local development (devOrigin, with the cookie) and the
  // browser extension (its own extension address, with a bearer token, no cookie) do.
  const EXTENSION = /^(safari-web-extension|chrome-extension|moz-extension):\/\/[A-Za-z0-9-]+$/;
  function cors(event) {
    const origin = event.headers?.origin ?? event.headers?.Origin;
    if (!origin) return {};
    const common = { 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS', 'access-control-max-age': '600', vary: 'origin' };
    if (devOrigin && origin === devOrigin) return { ...common, 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' };
    if (EXTENSION.test(origin)) return { ...common, 'access-control-allow-origin': origin };
    return {};
  }

  return async function handler(event) {
    const res = await handle(event);
    return { ...res, headers: { ...res.headers, ...cors(event) } };
  };

  async function handle(event) {
    const method = event.requestContext?.http?.method ?? event.httpMethod;
    // The website calls the API at wishfolio.org/api/... (through CloudFront); the API's own
    // address has no /api in front.
    const path = (event.rawPath ?? event.path ?? '/').replace(/^\/api(?=\/|$)/, '') || '/';
    try {
      // CORS preflight: the catch-all route sends OPTIONS here; cors() adds the headers.
      if (method === 'OPTIONS') return respond(204);
      let body = {};
      if (event.body) {
        try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body); } catch { throw new HttpError(400, 'Invalid JSON'); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Invalid JSON');
      }
      // Sign-in routes: no ID token yet, by definition.
      const auth = /^\/auth\/(start|verify|refresh|signout)$/.exec(path);
      if (auth) {
        if (method !== 'POST' || !session) throw new HttpError(404, 'Not found');
        const out = await session[auth[1]](body, event);
        if (out && typeof out.status === 'number') return respond(out.status, out.body, out.cookies);
        return respond(200, out);
      }
      const r = route(method, path);
      if (!r) throw new HttpError(404, 'Not found');
      const user = await verify(event.headers?.authorization ?? event.headers?.Authorization);
      const out = await handlers[r.name](user, body, r.params);
      if (out && typeof out.status === 'number') {
        return respond(out.status, out.body);
      }
      return respond(200, out);
    } catch (e) {
      if (e instanceof HttpError) return respond(e.status, { error: e.message, ...(e.code ? { code: e.code } : {}), ...(e.session ? { session: e.session } : {}) });
      console.error(e);
      return respond(500, { error: 'Something went wrong. Please try again.' });
    }
  }
}

function respond(status, body, cookies) {
  return {
    statusCode: status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    ...(cookies?.length ? { cookies } : {}),
    body: body === undefined ? '' : JSON.stringify(body),
  };
}
