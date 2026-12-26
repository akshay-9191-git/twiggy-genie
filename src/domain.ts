export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export interface Restaurant { id: string; name: string; city: string; cuisine: string; description: string;
  lat: number; lng: number; rating: number; open_hours: string; is_open: boolean; price_band: number }
export interface Dish { id: string; restaurant_id: string; name: string; veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean; spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number }
export interface Profile { userId: string; address?: string; diet: Diet; allergens: string[]; city: string; budget: number; lat: number; lng: number }

export class Rejected extends Error {
  constructor(public code: string, message: string) { super(message) }
}

export function dietAllows(diet: Diet, d: Dish): boolean {
  if (diet === 'nonveg') return true;
  if (diet === 'eggetarian') return d.veg_type !== 'nonveg';
  if (diet === 'jain') return d.veg_type === 'veg' && d.jain_friendly;
  return d.veg_type === 'veg';
}

export function assertSafe(p: Profile, d: Dish) {
  const hit = d.allergens.filter(a => p.allergens.includes(a));
  if (hit.length) throw new Rejected('ALLERGEN', `${d.name} contains ${hit.join(', ')}`);
  if (!dietAllows(p.diet, d)) throw new Rejected('DIET', `${d.name} is not allowed on a ${p.diet} diet`);
}

/** Only used when ENFORCE_HOURS=true. Opening hours are read in IST. Handles windows that cross midnight. */
export function isOpen(r: Restaurant, now: Date, enforceHours = process.env.ENFORCE_HOURS === 'true'): boolean {
  if (!r.is_open) return false;
  if (!enforceHours) return true; // default: the dataset's open/closed flag decides
  const t = (now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % 1440;
  const [from, to] = r.open_hours.split('-').map(s => { const [h, m] = s.split(':').map(Number); return h * 60 + m });
  return from <= to ? t >= from && t < to : t >= from || t < to;
}

/** Haversine distance at an assumed 20 km/h, plus prep time. */
const ALLERGEN_ALIASES: Record<string, string[]> = {
  peanut: ['peanut'], groundnut: ['peanut'],
  tree_nut: ['tree_nut'], treenut: ['tree_nut'], almond: ['tree_nut'], cashew: ['tree_nut'], walnut: ['tree_nut'], pistachio: ['tree_nut'], hazelnut: ['tree_nut'],
  nut: ['peanut', 'tree_nut'], // "nut allergy" is ambiguous, so block both kinds
  milk: ['dairy'], lactose: ['dairy'], cheese: ['dairy'], dairy: ['dairy'], egg: ['egg'], wheat: ['gluten'], gluten: ['gluten'],
  shrimp: ['shellfish'], prawn: ['shellfish'], crab: ['shellfish'], lobster: ['shellfish'], crustacean: ['shellfish'], seafood: ['shellfish'], shellfish: ['shellfish'],
  soy: ['soy'], soya: ['soy'], soybean: ['soy'],
};
/** Maps what a person types ("Peanuts", "tree nut", "milk") onto the dataset's allergen names. Unknown words pass through. */
export function expandAllergens(list: string[]): string[] {
  const out = new Set<string>();
  for (const raw of list) {
    let k = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!k) continue;
    if (!ALLERGEN_ALIASES[k] && k.endsWith('s')) k = k.slice(0, -1); // peanuts, eggs, nuts
    for (const a of ALLERGEN_ALIASES[k] ?? [k]) out.add(a);
  }
  return [...out];
}

const CITY_ALIASES: Record<string, string> = { bangalore: 'bengaluru', blr: 'bengaluru', bombay: 'mumbai', 'new delhi': 'delhi', 'delhi ncr': 'delhi', ncr: 'delhi', madras: 'chennai', poona: 'pune', hyd: 'hyderabad', secunderabad: 'hyderabad' };
export const canonCity = (c: string) => { const k = c.trim().toLowerCase().replace(/\s+/g, ' '); return CITY_ALIASES[k] ?? k };

export function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (x: number) => x * Math.PI / 180;
  const h = Math.sin(rad(bLat - aLat) / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLng - aLng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Preparation time plus travel at an assumed 20 km/h. */
export function etaMinutes(p: Profile, r: Restaurant, prep: number): number {
  return Math.ceil(prep + distanceKm(p.lat, p.lng, r.lat, r.lng) / 20 * 60);
}
