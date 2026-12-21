import { createHash, randomUUID } from 'node:crypto';
import { Dish, Restaurant, Profile, Rejected, assertSafe, dietAllows, isOpen, etaMinutes } from './domain.ts';

const HIGH_VALUE = 2000, CONFIRM_TTL = 5 * 60_000;
const STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
type Line = { dishId: string; qty: number };
type Order = { id: string; userId: string; total: number; lines: Line[]; at: number; cancelled: boolean };

export class Commerce {
  private dishes: Map<string, Dish>;
  private restaurants: Map<string, Restaurant>;
  private carts = new Map<string, Line[]>();
  private confirmations = new Map<string, { userId: string; hash: string; expires: number }>();
  private orders = new Map<string, Order>();

  constructor(restaurants: Restaurant[], dishes: Dish[], private now = () => new Date()) {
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
  search(p: Profile, f: { cuisine?: string; maxPrice?: number; minRating?: number; maxEta?: number; minSpice?: number } = {}) {
    return [...this.dishes.values()].flatMap(d => {
      const r = this.restaurants.get(d.restaurant_id)!;
      if (r.city !== p.city || !isOpen(r, this.now()) || !dietAllows(p.diet, d)) return [];
      if (d.allergens.some(a => p.allergens.includes(a))) return [];
      const eta = etaMinutes(p, r, d.prep_minutes);
      if ((f.cuisine && r.cuisine.toLowerCase() !== f.cuisine.toLowerCase()) ||
          d.price > (f.maxPrice ?? Infinity) || r.rating < (f.minRating ?? 0) ||
          eta > (f.maxEta ?? Infinity) || d.spice_level < (f.minSpice ?? 0)) return [];
      return [{ dishId: d.id, name: d.name, price: d.price, spice: d.spice_level,
        restaurantId: r.id, restaurant: r.name, rating: r.rating, etaMinutes: eta }];
    }).sort((a, b) => b.rating - a.rating || a.etaMinutes - b.etaMinutes).slice(0, 20);
  }

  restaurantsFor(p: Profile, f: Parameters<Commerce['search']>[1] = {}) {
    const found = new Map<string, { restaurantId: string; name: string; cuisine: string; rating: number; etaMinutes: number; fromPrice: number }>();
    for (const d of this.dishes.values()) {
      const r = this.restaurants.get(d.restaurant_id)!;
      if (r.city !== p.city || !isOpen(r, this.now()) || !dietAllows(p.diet, d) || d.allergens.some(a => p.allergens.includes(a))) continue;
      const eta = etaMinutes(p, r, d.prep_minutes);
      if ((f.cuisine && r.cuisine.toLowerCase() !== f.cuisine.toLowerCase()) || d.price > (f.maxPrice ?? Infinity) ||
          r.rating < (f.minRating ?? 0) || eta > (f.maxEta ?? Infinity) || d.spice_level < (f.minSpice ?? 0)) continue;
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

  quantity(p: Profile, dishId: string) {
    return this.carts.get(p.userId)?.find(l => l.dishId === dishId)?.qty ?? 0;
  }

  /** qty is the new quantity for the dish; 0 removes it. One restaurant per cart. */
  setItem(p: Profile, dishId: string, qty: number) {
    if (!Number.isInteger(qty) || qty < 0 || qty > 20) throw new Rejected('QTY', 'Quantity must be 0 to 20');
    const d = this.dish(dishId);
    const rest = (this.carts.get(p.userId) ?? []).filter(l => l.dishId !== dishId);
    if (qty > 0) {
      this.assertOrderable(p, d);
      if (rest.some(l => this.dish(l.dishId).restaurant_id !== d.restaurant_id))
        throw new Rejected('MIXED_CART', 'Cart has items from another restaurant');
      rest.push({ dishId, qty });
    }
    this.carts.set(p.userId, rest);
    return this.view(p);
  }

  view(p: Profile) {
    const items = (this.carts.get(p.userId) ?? []).map(l => {
      const d = this.dish(l.dishId);
      return { ...l, name: d.name, price: d.price };
    });
    const total = items.reduce((s, i) => s + i.price * i.qty, 0);
    return { items, total, overBudget: total > p.budget };
  }

  private hash(p: Profile) {
    return createHash('sha256').update(JSON.stringify([this.view(p).items, p.lat, p.lng])).digest('hex');
  }
  private validateCart(p: Profile) {
    const lines = this.carts.get(p.userId) ?? [];
    if (!lines.length) throw new Rejected('EMPTY', 'Cart is empty');
    lines.forEach(l => this.assertOrderable(p, this.dish(l.dishId)));
    return lines;
  }

  preview(p: Profile) {
    this.validateCart(p);
    const confirmationId = randomUUID();
    this.confirmations.set(confirmationId, { userId: p.userId, hash: this.hash(p), expires: +this.now() + CONFIRM_TTL });
    const cart = this.view(p);
    return { ...cart, confirmationId, needsHighValueApproval: cart.total > HIGH_VALUE };
  }

  place(p: Profile, confirmationId: string, highValueApproved = false) {
    const c = this.confirmations.get(confirmationId);
    if (!c || c.userId !== p.userId) throw new Rejected('CONFIRMATION', 'Invalid confirmation id');
    if (+this.now() > c.expires) throw new Rejected('EXPIRED', 'Confirmation expired; preview again');
    if (c.hash !== this.hash(p)) throw new Rejected('CHANGED', 'Cart changed; preview again');
    const lines = this.validateCart(p);
    const { total } = this.view(p);
    if (total > HIGH_VALUE && !highValueApproved)
      throw new Rejected('HIGH_VALUE', `Total ₹${total} is above ₹${HIGH_VALUE}; ask the user again`);
    this.confirmations.delete(confirmationId);
    const order: Order = { id: randomUUID(), userId: p.userId, total, lines, at: +this.now(), cancelled: false };
    this.orders.set(order.id, order);
    this.carts.delete(p.userId);
    return this.track(p, order.id);
  }

  private order(p: Profile, id: string) {
    const o = this.orders.get(id);
    if (!o || o.userId !== p.userId) throw new Rejected('NOT_FOUND', 'Unknown order');
    return o;
  }
  /** Simulator: one stage per minute, derived from elapsed time. */
  track(p: Profile, id: string) {
    const o = this.order(p, id);
    const status = o.cancelled ? 'CANCELLED' as const : STAGES[Math.min(4, Math.floor((+this.now() - o.at) / 60_000))];
    return { orderId: o.id, total: o.total, status };
  }
  cancel(p: Profile, id: string) {
    if (!['PLACED', 'ACCEPTED'].includes(this.track(p, id).status))
      throw new Rejected('TOO_LATE', 'Order can no longer be cancelled');
    this.order(p, id).cancelled = true;
    return this.track(p, id);
  }
}
