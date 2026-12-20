// Secret Santa: a group, a spending limit, an optional theme, and one draw of names.
//
// A Secret Santa is a list with kind 'santa'. It shares the list's share link, My lists entry
// and membership records, and adds:
//   LIST#<id>  MEMBER#<sub>   role owner (the organizer) or member; wish = what they'd like (optional)
//   LIST#<id>  MATCH#<sub>    who this person is Secret Santa for. Only ever read for that person.
//   EMAIL#<email>  SANTAINV#<id>   an emailed invitation, joined at that person's next sign-in
//
// The secret: nobody's view, the organizer's included, ever contains another person's MATCH.
// The organizer sees who has joined (so they know when to draw), the exclusions and the invites.

import { randomBytes, randomInt } from 'node:crypto';
import { HttpError } from './auth.mjs';
import { emailPk, listPk, userPk } from './repo.mjs';
import { buildSantaInvite, buildSantaMatch } from './email.mjs';

export const MAX_PEOPLE = 60;
export const MIN_PEOPLE = 3;

const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Draws names for the whole group at once: everyone gives exactly one gift and gets exactly one,
 * never to themselves or to someone they're excluded from. Picks are random; when a pick would
 * leave someone later with nobody allowed, it backs up and tries another, so nobody is ever
 * stuck at the end. Returns Map(giver -> recipient), or null when the exclusions allow no draw.
 * @param {string[]} people
 * @param {Iterable<string[]>} exclusions  pairs that may not draw each other (either way)
 */
export function drawNames(people, exclusions = [], rand = randomInt) {
  const banned = new Set([...exclusions].map(([a, b]) => pairKey(a, b)));
  const allowed = (g, r) => g !== r && !banned.has(pairKey(g, r));
  const shuffle = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  // Hardest givers first (fewest allowed recipients), so dead ends show up early.
  const givers = shuffle(people).sort((x, y) => people.filter((r) => allowed(x, r)).length - people.filter((r) => allowed(y, r)).length);
  const taken = new Set();
  const out = new Map();
  let steps = 0;
  const place = (i) => {
    if (i === givers.length) return true;
    if (++steps > 200000) return false;
    const g = givers[i];
    for (const r of shuffle(people)) {
      if (taken.has(r) || !allowed(g, r)) continue;
      // Look ahead: every giver still to come must have someone left.
      taken.add(r);
      const ok = givers.slice(i + 1).every((h) => people.some((x) => !taken.has(x) && allowed(h, x)));
      if (ok) {
        out.set(g, r);
        if (place(i + 1)) return true;
        out.delete(g);
      }
      taken.delete(r);
    }
    return false;
  };
  return place(0) ? out : null;
}

export function createSanta({ repo, mailer, appUrl, iso, v, profileOut, newShareCode, sharePk }) {
  const { str, price, date, email, idParam } = v;
  const nameOf = (profile, m) => profile?.name || (m.email ?? '').split('@')[0];

  function fields(body) {
    return {
      title: str(body.title, 'Name', { max: 120, required: true }),
      budget: price(body.budget),
      theme: str(body.theme, 'Theme', { max: 200 }),
      eventDate: date(body.eventDate, 'Date'),
      notes: str(body.notes, 'Notes', { max: 1000 }),
    };
  }

  async function people(meta) {
    const members = await repo.query(listPk(meta.id), 'MEMBER#');
    const profiles = members.length ? await repo.batchGet(members.map((m) => ({ PK: userPk(m.SK.slice(7)), SK: 'PROFILE' }))) : [];
    const bySub = new Map(profiles.map((p) => [p.PK.slice(5), p]));
    return members.map((m) => {
      const sub = m.SK.slice(7);
      return { sub, member: m, profile: bySub.get(sub), name: nameOf(bySub.get(sub), m) };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  async function roleOn(user, meta) {
    if ((meta.owners ?? []).some((o) => o.sub === user.sub)) return 'organizer';
    if (await repo.get(listPk(meta.id), `MEMBER#${user.sub}`)) return 'member';
    if (await claimInvite(user, meta)) return 'member';
    throw new HttpError(404, "You're not in this Secret Santa");
  }

  async function requireOrganizer(user, meta) {
    if (await roleOn(user, meta) !== 'organizer') throw new HttpError(403, 'Only the organizer can do that');
  }

  async function addMember(user, meta) {
    if (meta.drawnAt) throw new HttpError(409, `Names for "${meta.title}" have already been drawn. Ask the organizer to add you and draw again.`);
    const count = (await repo.query(listPk(meta.id), 'MEMBER#')).length;
    if (count >= MAX_PEOPLE) throw new HttpError(400, `A Secret Santa can have up to ${MAX_PEOPLE} people`);
    await repo.batchPut([
      { PK: listPk(meta.id), SK: `MEMBER#${user.sub}`, role: 'member', email: user.email, at: iso() },
      { PK: userPk(user.sub), SK: `LIST#${meta.id}`, listId: meta.id, role: 'member', at: iso() },
    ]);
    if ((meta.invited ?? []).includes(user.email)) {
      meta.invited = meta.invited.filter((e) => e !== user.email);
      await repo.put(meta);
    }
    await repo.del(emailPk(user.email), `SANTAINV#${meta.id}`);
  }

  // An emailed invitation becomes membership when that person signs in (before the draw).
  async function claimInvite(user, meta) {
    const inv = await repo.get(emailPk(user.email), `SANTAINV#${meta.id}`);
    if (!inv || meta.drawnAt) return false;
    await addMember(user, meta);
    return true;
  }

  async function view(user, meta, role) {
    const all = await people(meta);
    const organizer = role === 'organizer';
    const bySub = new Map(all.map((p) => [p.sub, p]));
    const mine = await repo.get(listPk(meta.id), `MATCH#${user.sub}`);
    let match = null;
    if (meta.drawnAt && mine) {
      const r = bySub.get(mine.recipient);
      if (r) {
        const out = await profileOut({ sub: r.sub, email: r.member.email }, r.profile);
        match = { sub: r.sub, name: r.name, wish: r.member.wish ?? null, avatarUrl: out.avatarUrl, gravatarUrl: out.gravatarUrl };
      }
    }
    const list = {
      id: meta.id, kind: 'santa', title: meta.title, budget: meta.budget ?? null, theme: meta.theme ?? null,
      eventDate: meta.eventDate ?? null, notes: meta.notes ?? null, drawnAt: meta.drawnAt ?? null,
      organizer: (meta.owners ?? []).map((o) => bySub.get(o.sub)?.name ?? o.name ?? o.email.split('@')[0])[0] ?? null,
      createdAt: meta.createdAt,
    };
    if (organizer) {
      list.shareCode = meta.shareCode;
      list.invited = meta.invited ?? [];
      list.exclusions = (meta.exclusions ?? []).filter(([a, b]) => bySub.has(a) && bySub.has(b));
    }
    return {
      kind: 'santa', role,
      list,
      people: await Promise.all(all.map(async (p) => {
        const out = await profileOut({ sub: p.sub, email: p.member.email }, p.profile);
        return {
          sub: p.sub, name: p.name, organizer: p.member.role === 'owner', me: p.sub === user.sub,
          avatarUrl: out.avatarUrl, gravatarUrl: out.gravatarUrl,
          // A draw that happened before someone joined doesn't include them.
          ...(meta.drawnAt ? { inDraw: !!(await repo.get(listPk(meta.id), `MATCH#${p.sub}`)) } : {}),
        };
      })),
      me: { sub: user.sub, wish: bySub.get(user.sub)?.member.wish ?? null },
      match,
    };
  }

  async function clearDraw(meta) {
    const matches = await repo.query(listPk(meta.id), 'MATCH#');
    if (matches.length) await repo.batchDel(matches.map(({ PK, SK }) => ({ PK, SK })));
    delete meta.drawnAt;
  }

  return {
    roleOn,
    view,

    async create(user, body) {
      const profile = await repo.get(userPk(user.sub), 'PROFILE');
      const id = randomBytes(8).toString('hex');
      const code = newShareCode();
      const meta = {
        PK: listPk(id), SK: 'META', id, kind: 'santa', ...fields(body),
        owners: [{ sub: user.sub, email: user.email, name: profile?.name ?? null }],
        invited: [], exclusions: [], shareCode: code, createdAt: iso(), updatedAt: iso(),
      };
      await repo.batchPut([
        meta,
        { PK: listPk(id), SK: `MEMBER#${user.sub}`, role: 'owner', email: user.email, at: iso() },
        { PK: userPk(user.sub), SK: `LIST#${id}`, listId: id, role: 'owner', at: iso() },
        { PK: sharePk(code), SK: 'SHARE', listId: id, at: iso() },
      ]);
      return { status: 201, body: await view(user, meta, 'organizer') };
    },

    async update(user, meta, body) {
      await requireOrganizer(user, meta);
      Object.assign(meta, fields(body), { updatedAt: iso() });
      await repo.put(meta);
      return view(user, meta, 'organizer');
    },

    async join(user, meta) {
      let role;
      try { role = await roleOn(user, meta); } catch (e) { if (e.status !== 404) throw e; }
      if (!role) { await addMember(user, meta); role = 'member'; }
      return { listId: meta.id, role };
    },

    async setWish(user, meta, body) {
      const role = await roleOn(user, meta);
      const m = await repo.get(listPk(meta.id), `MEMBER#${user.sub}`);
      const wish = str(body.wish, 'Wish', { max: 500 });
      const next = { ...m, updatedAt: iso() };
      if (wish) next.wish = wish; else delete next.wish;
      await repo.put(next);
      return view(user, meta, role);
    },

    async invite(user, meta, body) {
      await requireOrganizer(user, meta);
      if (meta.drawnAt) throw new HttpError(409, 'Names have been drawn. Undo the draw before inviting more people.');
      const list = Array.isArray(body.emails) ? body.emails : String(body.emails ?? '').split(/[\s,;]+/);
      const emails = [...new Set(list.filter((e) => String(e).trim()).map((e) => email(e, 'Email')))];
      if (!emails.length) throw new HttpError(400, 'Enter at least one email address');
      const all = await people(meta);
      const fresh = emails.filter((e) => !all.some((p) => p.member.email === e) && !(meta.invited ?? []).includes(e));
      if (all.length + (meta.invited ?? []).length + fresh.length > MAX_PEOPLE) throw new HttpError(400, `A Secret Santa can have up to ${MAX_PEOPLE} people`);
      meta.invited = [...(meta.invited ?? []), ...fresh];
      await repo.put(meta);
      for (const e of fresh) await repo.put({ PK: emailPk(e), SK: `SANTAINV#${meta.id}`, listId: meta.id, invitedBy: user.email, at: iso() });
      if (mailer) {
        const fromName = all.find((p) => p.sub === user.sub)?.name ?? user.email;
        const m = buildSantaInvite({ fromName, title: meta.title, budget: meta.budget, theme: meta.theme, eventDate: meta.eventDate, joinUrl: `${appUrl}/join/${meta.shareCode}` });
        for (const to of fresh) await mailer.send({ to, ...m }).catch((err) => console.error('Santa invite failed', err));
      }
      return { ...(await view(user, meta, 'organizer')), invitedCount: fresh.length };
    },

    async uninvite(user, meta, who) {
      await requireOrganizer(user, meta);
      const e = String(who).toLowerCase();
      meta.invited = (meta.invited ?? []).filter((x) => x !== e);
      await repo.put(meta);
      await repo.del(emailPk(e), `SANTAINV#${meta.id}`);
      return view(user, meta, 'organizer');
    },

    // The organizer takes someone out. After a draw that breaks the draw, so it's undone.
    async removePerson(user, meta, who) {
      await requireOrganizer(user, meta);
      if ((meta.owners ?? []).some((o) => o.sub === who)) throw new HttpError(400, "The organizer can't be removed. Delete the Secret Santa instead.");
      if (!(await repo.get(listPk(meta.id), `MEMBER#${who}`))) throw new HttpError(404, "That person isn't in this Secret Santa");
      await repo.batchDel([{ PK: listPk(meta.id), SK: `MEMBER#${who}` }, { PK: userPk(who), SK: `LIST#${meta.id}` }]);
      meta.exclusions = (meta.exclusions ?? []).filter((pair) => !pair.includes(who));
      if (meta.drawnAt) await clearDraw(meta);
      await repo.put(meta);
      return view(user, meta, 'organizer');
    },

    async leave(user, meta) {
      const role = await roleOn(user, meta);
      if (role === 'organizer') throw new HttpError(400, "The organizer can't leave. Delete the Secret Santa instead.");
      if (meta.drawnAt) throw new HttpError(409, 'Names have been drawn. Ask the organizer to take you out.');
      await repo.batchDel([{ PK: listPk(meta.id), SK: `MEMBER#${user.sub}` }, { PK: userPk(user.sub), SK: `LIST#${meta.id}` }]);
      meta.exclusions = (meta.exclusions ?? []).filter((pair) => !pair.includes(user.sub));
      await repo.put(meta);
      return { status: 204 };
    },

    // Pairs who can't draw each other, e.g. a couple. Replaces the whole set.
    async setExclusions(user, meta, body) {
      await requireOrganizer(user, meta);
      if (!Array.isArray(body.pairs)) throw new HttpError(400, 'Exclusions must be a list of pairs');
      const subs = new Set((await people(meta)).map((p) => p.sub));
      const seen = new Map();
      for (const pair of body.pairs) {
        if (!Array.isArray(pair) || pair.length !== 2) throw new HttpError(400, 'Each exclusion needs two people');
        const [a, b] = pair.map(String);
        if (a === b) throw new HttpError(400, 'Pick two different people');
        if (!subs.has(a) || !subs.has(b)) throw new HttpError(400, 'That person is no longer in this Secret Santa');
        seen.set(pairKey(a, b), a < b ? [a, b] : [b, a]);
      }
      meta.exclusions = [...seen.values()];
      if (meta.drawnAt) await clearDraw(meta);
      meta.updatedAt = iso();
      await repo.put(meta);
      return view(user, meta, 'organizer');
    },

    async draw(user, meta, body) {
      await requireOrganizer(user, meta);
      if (meta.drawnAt && !body.redraw) throw new HttpError(409, 'Names have already been drawn');
      const all = await people(meta);
      if (all.length < MIN_PEOPLE) throw new HttpError(400, `You need at least ${MIN_PEOPLE} people to draw names`);
      const result = drawNames(all.map((p) => p.sub), meta.exclusions ?? []);
      if (!result) throw new HttpError(409, "These exclusions don't leave everyone someone to draw. Remove an exclusion or add people, then try again.", 'no_draw');
      await clearDraw(meta);
      await repo.batchPut([...result].map(([giver, recipient]) => ({ PK: listPk(meta.id), SK: `MATCH#${giver}`, recipient, at: iso() })));
      meta.drawnAt = iso();
      meta.updatedAt = iso();
      await repo.put(meta);
      if (mailer) {
        const bySub = new Map(all.map((p) => [p.sub, p]));
        for (const [giver, recipient] of result) {
          const g = bySub.get(giver); const r = bySub.get(recipient);
          const m = buildSantaMatch({
            title: meta.title, giverName: g.name, recipientName: r.name, wish: r.member.wish, budget: meta.budget,
            theme: meta.theme, eventDate: meta.eventDate, url: `${appUrl}/list/${meta.id}`, redraw: !!body.redraw,
          });
          await mailer.send({ to: g.member.email, ...m }).catch((err) => console.error('Santa match email failed', err));
        }
      }
      return view(user, meta, 'organizer');
    },

    async undoDraw(user, meta) {
      await requireOrganizer(user, meta);
      await clearDraw(meta);
      meta.updatedAt = iso();
      await repo.put(meta);
      return view(user, meta, 'organizer');
    },
  };
}
