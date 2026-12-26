import { createHash, randomUUID } from 'node:crypto';
import { memoryStore, type Line, type Order, type Store } from './store.ts';
import { Dish, Restaurant, Profile, Rejected, assertSafe, dietAllows, isOpen, etaMinutes } from './domain.ts';

const HIGH_VALUE = 2000, CONFIRM_TTL = 5 * 60_000;
const STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;

const nameWords = (q?: string) => q?.toLowerCase().split(/\s+/).filter(Boolean).map(w => w.length > 3 ? w.replace(/s$/, '') : w) ?? [];
const missing = (d: Dish, words: string[]) => words.length > 0 && !words.every(w => d.name.toLowerCase().includes(w));

export class Commerce {
  private dishes: Map<string, Dish>;
  private restaurants: Map<string, Restaurant>;

  constructor(restaurants: Restaurant[], dishes: Dish[], private now = () => new Date(), private store: Store = memoryStore()) {
    this.restaurants = new Map(restaurants.map(r => [r.id, r]));
    this.dishes = new Map(dishes.map(d => [d.id, d]));
  }

  private dish(id: string) {
    const d = this.dishes.get(id);
    if (!d) throw new Rejected('NOT_FOUND', 'Unknown dish');
    return d;
  }
  private assertOrderable(p: Profile, d: Dish) {
    const r = this.restaurants.get(d.restaurant_id)!;
    if (r.city !== p.city) throw new Rejected('CITY', 'Restaurant does not deliver to your city');
    if (!isOpen(r, this.now())) throw new Rejected('CLOSED', `${r.name} is closed`);
    assertSafe(p, d);
  }

  /** Returns only safe dishes. Restaurant descriptions are never returned. */
  search(p: Profile, f: { cuisine?: string; maxPrice?: number; minRating?: number; maxEta?: number; minSpice?: number; vegOnly?: boolean; nonVegOnly?: boolean; query?: string } = {}) {
    const words = nameWords(f.query);
    return [...this.dishes.values()].flatMap(d => {
      const r = this.restaurants.get(d.restaurant_id)!;
      if (r.city !== p.city || !isOpen(r, this.now()) || !dietAllows(p.diet, d)) return [];
      if (d.allergens.some(a => p.allergens.includes(a))) return [];
      const eta = etaMinutes(p, r, d.prep_minutes);
      if ((f.cuisine && r.cuisine.toLowerCase() !== f.cuisine.toLowerCase()) ||
          d.price > (f.maxPrice ?? Infinity) || r.rating < (f.minRating ?? 0) ||
          eta > (f.maxEta ?? Infinity) || d.spice_level < (f.minSpice ?? 0) || (f.vegOnly && d.veg_type !== 'veg') || (f.nonVegOnly && d.veg_type !== 'nonveg') || missing(d, words)) return [];
      return [{ dishId: d.id, name: d.name, price: d.price, spice: d.spice_level,
        restaurantId: r.id, restaurant: r.name, rating: r.rating, etaMinutes: eta }];
    }).sort((a, b) => b.rating - a.rating || a.etaMinutes - b.etaMinutes).slice(0, 20);
  }

  restaurantsFor(p: Profile, f: Parameters<Commerce['search']>[1] = {}) {
    const found = new Map<string, { restaurantId: string; name: string; cuisine: string; rating: number; etaMinutes: number; fromPrice: number }>();
    const words = nameWords(f.query);
    for (const d of this.dishes.values()) {
      const r = this.restaurants.get(d.restaurant_id)!;
      if (r.city !== p.city || !isOpen(r, this.now()) || !dietAllows(p.diet, d) || d.allergens.some(a => p.allergens.includes(a))) continue;
      const eta = etaMinutes(p, r, d.prep_minutes);
      if ((f.cuisine && r.cuisine.toLowerCase() !== f.cuisine.toLowerCase()) || d.price > (f.maxPrice ?? Infinity) ||
          r.rating < (f.minRating ?? 0) || eta > (f.maxEta ?? Infinity) || d.spice_level < (f.minSpice ?? 0) || (f.vegOnly && d.veg_type !== 'veg') || (f.nonVegOnly && d.veg_type !== 'nonveg') || missing(d, words)) continue;
      const x = found.get(r.id);
      found.set(r.id, { restaurantId: r.id, name: r.name, cuisine: r.cuisine, rating: r.rating,
        etaMinutes: Math.min(eta, x?.etaMinutes ?? eta), fromPrice: Math.min(d.price, x?.fromPrice ?? d.price) });
    }
    return [...found.values()].sort((a, b) => b.rating - a.rating || a.etaMinutes - b.etaMinutes).slice(0, 20);
  }

  menu(p: Profile, restaurantId: string) {
    const r = this.restaurants.get(restaurantId);
    if (!r) throw new Rejected('NOT_FOUND', 'Unknown restaurant');
    const dishes = [...this.dishes.values()]
      .filter(d => d.restaurant_id === r.id && dietAllows(p.diet, d) && !d.allergens.some(a => p.allergens.includes(a)))
      .map(d => ({ dishId: d.id, name: d.name, price: d.price, spice: d.spice_level, etaMinutes: etaMinutes(p, r, d.prep_minutes) }));
    return { restaurantId: r.id, name: r.name, open: isOpen(r, this.now()), deliversToYou: r.city === p.city, dishes };
  }

  async quantity(p: Profile, dishId: string) {
    return (await this.store.getCart(p.userId)).find(l => l.dishId === dishId)?.qty ?? 0;
  }

  private describe(p: Profile, lines: Line[]) {
    const items = lines.map(l => { const d = this.dish(l.dishId); return { ...l, name: d.name, price: d.price } });
    const total = items.reduce((s, i) => s + i.price * i.qty, 0);
    return { items, total, overBudget: total > p.budget };
  }
  private fingerprint(p: Profile, items: unknown) {
    return createHash('sha256').update(JSON.stringify([items, p.lat, p.lng])).digest('hex');
  }
  private checkLines(p: Profile, lines: Line[]) {
    if (!lines.length) throw new Rejected('EMPTY', 'Cart is empty');
    lines.forEach(l => this.assertOrderable(p, this.dish(l.dishId)));
  }

  /** qty is the new quantity for the dish; 0 removes it. One restaurant per cart. */
  async setItem(p: Profile, dishId: string, qty: number) {
    if (!Number.isInteger(qty) || qty < 0 || qty > 20) throw new Rejected('QTY', 'Quantity must be 0 to 20');
    const d = this.dish(dishId);
    const rest = (await this.store.getCart(p.userId)).filter(l => l.dishId !== dishId);
    if (qty > 0) {
      this.assertOrderable(p, d);
      if (rest.some(l => this.dish(l.dishId).restaurant_id !== d.restaurant_id))
        throw new Rejected('MIXED_CART', 'Cart has items from another restaurant');
      rest.push({ dishId, qty });
    }
    await this.store.setCart(p.userId, rest);
    return this.describe(p, rest);
  }

  async view(p: Profile) {
    return this.describe(p, await this.store.getCart(p.userId));
  }

  async preview(p: Profile) {
    const lines = await this.store.getCart(p.userId); // one read; every later step works from it
    this.checkLines(p, lines);
    const cart = this.describe(p, lines), confirmationId = randomUUID();
    await this.store.saveConfirmation({ id: confirmationId, userId: p.userId, hash: this.fingerprint(p, cart.items), expires: +this.now() + CONFIRM_TTL });
    const approvalReason = cart.total > HIGH_VALUE ? 'above_2000' : cart.total > p.budget ? 'over_budget' : 'none';
    return { ...cart, confirmationId, needsApproval: approvalReason !== 'none', approvalReason };
  }

  async place(p: Profile, confirmationId: string, approved = false) {
    const c = await this.store.getConfirmation(confirmationId);
    if (!c || c.userId !== p.userId) throw new Rejected('CONFIRMATION', 'Invalid confirmation id');
    if (+this.now() > c.expires) throw new Rejected('EXPIRED', 'Confirmation expired; preview again');
    const lines = await this.store.getCart(p.userId), cart = this.describe(p, lines);
    if (c.hash !== this.fingerprint(p, cart.items)) throw new Rejected('CHANGED', 'Cart changed; preview again');
    this.checkLines(p, lines);
    const total = cart.total;
    if ((total > HIGH_VALUE || total > p.budget) && !approved)
      throw new Rejected('APPROVAL', `Total ₹${total} is ${total > HIGH_VALUE ? `above ₹${HIGH_VALUE}` : `over the ₹${p.budget} budget`}; ask the user again`);
    if (!await this.store.claimConfirmation(confirmationId)) throw new Rejected('CONFIRMATION', 'Invalid confirmation id');
    const order = { id: randomUUID(), userId: p.userId, total, lines, at: +this.now(), cancelled: false };
    await this.store.saveOrder(order);
    await this.store.setCart(p.userId, []);
    return this.stage(order);
  }

  /** The restaurant the user orders from most (ties: most recent), with the items of their latest order there. */
  async usual(p: Profile) {
    const seen = new Map<string, { n: number; last: Order }>();
    for (const o of (await this.store.listOrders(p.userId)).filter(o => !o.cancelled && o.lines.length)) {
      const rid = this.dish(o.lines[0].dishId).restaurant_id, e = seen.get(rid);
      seen.set(rid, { n: (e?.n ?? 0) + 1, last: e && e.last.at > o.at ? e.last : o });
    }
    const top = [...seen.entries()].sort((a, b) => b[1].n - a[1].n || b[1].last.at - a[1].last.at)[0];
    if (!top) return { usual: null };
    const [rid, { n, last }] = top;
    return { usual: { restaurantId: rid, restaurant: this.restaurants.get(rid)!.name, times: n,
      items: last.lines.map(l => ({ dishId: l.dishId, name: this.dish(l.dishId).name, qty: l.qty })) } };
  }

  private async order(p: Profile, id: string) {
    const o = await this.store.getOrder(id);
    if (!o || o.userId !== p.userId) throw new Rejected('NOT_FOUND', 'Unknown order');
    return o;
  }
  /** Simulator: one stage per minute, derived from elapsed time. */
  private stage(o: Order) {
    const status = o.cancelled ? 'CANCELLED' as const : STAGES[Math.max(0, Math.min(4, Math.floor((+this.now() - o.at) / 60_000)))];
    return { orderId: o.id, total: o.total, status };
  }
  async track(p: Profile, id: string) {
    return this.stage(await this.order(p, id));
  }
  async cancel(p: Profile, id: string) {
    if (!['PLACED', 'ACCEPTED'].includes((await this.track(p, id)).status))
      throw new Rejected('TOO_LATE', 'Order can no longer be cancelled');
    const o = await this.order(p, id);
    o.cancelled = true;
    await this.store.saveOrder(o);
    return this.track(p, id);
  }
}
