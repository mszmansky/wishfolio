// What each person gets to see of a list. Pure functions, unit tested.
//
// The surprise rule: an owner's view is built from the list and its items only, field by field,
// so nothing about reservations (who, how many, bought or not) can ever reach an owner, even
// through the browser's developer tools. Buyers see everything, including each other's reservations.

export const PRIORITIES = ['high', 'normal', 'low'];

export function listInfo(meta, { emails = false } = {}) {
  return {
    id: meta.id,
    title: meta.title,
    occasion: meta.occasion ?? null,
    eventDate: meta.eventDate ?? null,
    notes: meta.notes ?? null,
    photoFrame: meta.photoFrame ?? null,
    // Buyers see the owners' names; only owners see each other's email addresses.
    owners: (meta.owners ?? []).map((o) => ({ sub: o.sub, name: o.name ?? null, ...(emails ? { email: o.email } : {}) })),
    createdAt: meta.createdAt,
  };
}

// The gift itself, as its owners entered it. Nothing here says anything about reservations.
export function itemInfo(item) {
  return {
    id: item.id,
    name: item.name,
    url: item.url ?? null,
    price: item.price ?? null,
    qty: item.qty ?? 1,
    priority: item.priority ?? 'normal',
    category: item.category ?? null,
    notes: item.notes ?? null,
    imageUrl: item.imageUrl ?? null,
    // Filled in by the owner after the event: when it arrived, who gave it, for what.
    received: item.received ?? null,
    createdAt: item.createdAt,
  };
}

const live = (items) => items.filter((i) => !i.removed);

export function ownerView({ meta, items, me }) {
  return {
    role: 'owner',
    list: { ...listInfo(meta, { emails: true }), shareCode: meta.shareCode, pendingOwners: meta.pendingOwners ?? [] },
    items: live(items).map(itemInfo),
    me: { sub: me.sub },
  };
}

/**
 * @param {object} args
 * @param {object} args.meta          the list's META record
 * @param {object[]} args.items       ITEM records (including removed ones that still have reservations)
 * @param {object[]} args.reservations RES records
 * @param {{sub:string}} args.me
 */
export function buyerView({ meta, items, reservations, me }) {
  const byItem = new Map();
  for (const r of reservations) {
    if (!byItem.has(r.itemId)) byItem.set(r.itemId, []);
    byItem.get(r.itemId).push(r);
  }
  const out = [];
  for (const item of items) {
    const res = byItem.get(item.id) ?? [];
    const mine = res.find((r) => r.sub === me.sub);
    // A gift the owners took off the list stays visible only to people who had reserved it,
    // so they know not to buy it (or that it no longer counts).
    if (item.removed && !mine) continue;
    // Once the owner has marked a gift received, it's done: shoppers no longer see it.
    if (item.received) continue;
    const wanted = item.qty ?? 1;
    const taken = res.reduce((n, r) => n + r.qty, 0);
    out.push({
      ...itemInfo(item),
      removed: Boolean(item.removed),
      taken,
      left: Math.max(0, wanted - taken),
      status: taken >= wanted ? (res.every((r) => r.status === 'purchased') ? 'purchased' : 'reserved') : 'available',
      mine: mine ? { qty: mine.qty, status: mine.status } : null,
      others: res.filter((r) => r.sub !== me.sub).map((r) => ({ name: r.buyerName, qty: r.qty, status: r.status })),
    });
  }
  return { role: 'buyer', list: listInfo(meta), items: out, me: { sub: me.sub } };
}
