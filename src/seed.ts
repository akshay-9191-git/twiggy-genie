import type { Restaurant } from './domain.ts';
import type { userStore } from './users.ts';

/** Accounts for reviewers to log in with. Public on purpose; the data they touch is fake. Safe to run on every start. */
export const DEMO_ACCOUNTS = [
  { email: 'demo.veg@twiggy.test', password: 'TwiggyDemo#1', diet: 'veg' as const, allergens: ['peanut'], city: 'Pune', budget: 500, address: '12 MG Road, Pune' },
  { email: 'demo.nonveg@twiggy.test', password: 'TwiggyDemo#2', diet: 'nonveg' as const, allergens: [] as string[], city: 'Delhi', budget: 800, address: 'Connaught Place, Delhi' },
];

export async function seedDemoUsers(users: Awaited<ReturnType<typeof userStore>>, restaurants: Restaurant[]) {
  for (const { email, password, city, ...rest } of DEMO_ACCOUNTS) {
    const local = restaurants.filter(r => r.city === city);
    const mean = (k: 'lat' | 'lng') => local.reduce((s, r) => s + r[k], 0) / local.length;
    const token = await users.signup(email, password, { ...rest, city, lat: mean('lat'), lng: mean('lng') });
    if (token) await users.logout(token); // created just now: drop the throwaway session. Undefined means it already existed
  }
}
