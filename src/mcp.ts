import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Commerce } from './commerce.ts';
import { Profile, Rejected } from './domain.ts';

const filters = { cuisine: z.string().optional(), max_price: z.number().optional(), min_rating: z.number().optional(),
  max_eta_minutes: z.number().optional(), min_spice: z.number().int().min(1).max(5).optional(), veg_only: z.boolean().optional(), nonveg_only: z.boolean().optional().describe('Only non-vegetarian dishes (meat, fish, seafood)'), query: z.string().max(60).optional().describe('Words from the dish name, for example "chicken biryani"') };
const item = z.object({ dishId: z.string(), qty: z.number(), name: z.string(), price: z.number() });
const cart = { items: z.array(item), total: z.number(), overBudget: z.boolean() };
const order = { orderId: z.string(), total: z.number(), status: z.string() };
const dish = { dishId: z.string(), name: z.string(), price: z.number(), spice: z.number(), etaMinutes: z.number() };

export function mcpServer(shop: Commerce, p: Profile) {
  const server = new McpServer({ name: 'twiggy', version: '0.1.0' });
  const tool = (name: string, description: string, inputSchema: z.ZodRawShape, outputSchema: z.ZodRawShape,
                run: (a: any) => object | Promise<object>) =>
    server.registerTool(name, { description, inputSchema, outputSchema }, async (a: any) => {
      try {
        const out = await run(a) as Record<string, unknown>;
        return { content: [{ type: 'text' as const, text: JSON.stringify(out) }], structuredContent: out };
      } catch (e) {
        if (!(e instanceof Rejected)) throw e;
        return { content: [{ type: 'text' as const, text: `${e.code}: ${e.message}` }], isError: true };
      }
    });
  const f = (a: any) => ({ cuisine: a.cuisine, maxPrice: a.max_price, minRating: a.min_rating, maxEta: a.max_eta_minutes, minSpice: a.min_spice, vegOnly: a.veg_only, nonVegOnly: a.nonveg_only, query: a.query });

  tool('search_restaurants', 'Open restaurants in your city with dishes safe for your profile', filters,
    { restaurants: z.array(z.object({ restaurantId: z.string(), name: z.string(), cuisine: z.string(), rating: z.number(), etaMinutes: z.number(), fromPrice: z.number() })) },
    a => ({ restaurants: shop.restaurantsFor(p, f(a)) }));
  tool('search_dishes', 'Dishes you can order now (open, deliverable, safe for your diet and allergens), best rated first. Use this to find food.', filters,
    { dishes: z.array(z.object({ dishId: z.string(), name: z.string(), price: z.number(), spice: z.number(), restaurantId: z.string(), restaurant: z.string(), rating: z.number(), etaMinutes: z.number() })) },
    a => ({ dishes: shop.search(p, f(a)).slice(0, 8) }));
  tool('get_menu', 'Dishes at a restaurant that are safe for your profile', { restaurant_id: z.string() },
    { restaurantId: z.string(), name: z.string(), open: z.boolean(), deliversToYou: z.boolean(), dishes: z.array(z.object(dish)) },
    a => shop.menu(p, a.restaurant_id));
  tool('add_to_cart', 'Adds quantity of a dish. With replace=true, sets the exact quantity (0 removes).',
    { dish_id: z.string(), quantity: z.number().int().min(0).max(20).default(1), replace: z.boolean().default(false) }, cart,
    async a => shop.setItem(p, a.dish_id, a.replace ? a.quantity : (await shop.quantity(p, a.dish_id)) + a.quantity));
  tool('view_cart', 'Current cart', {}, cart, () => shop.view(p));
  tool('preview_order', 'Show this to the user and wait for an explicit yes before place_order', {},
    { ...cart, confirmationId: z.string(), needsApproval: z.boolean(), approvalReason: z.string() }, () => shop.preview(p));
  tool('place_order', 'Only after the user said yes to the preview. If the total is above ₹2000 or over the user budget, the user must approve a second time.',
    { confirmation_id: z.string(), approved: z.boolean().default(false) }, order,
    a => shop.place(p, a.confirmation_id, a.approved));
  tool('get_usual_order', "The user's most frequent restaurant and the items of their latest order there (null if no history)", {},
    { usual: z.object({ restaurantId: z.string(), restaurant: z.string(), times: z.number(), items: z.array(z.object({ dishId: z.string(), name: z.string(), qty: z.number() })) }).nullable() },
    () => shop.usual(p));
  tool('track_order', 'Order status', { order_id: z.string() }, order, a => shop.track(p, a.order_id));
  tool('cancel_order', 'Cancel before preparation starts', { order_id: z.string() }, order, a => shop.cancel(p, a.order_id));
  return server;
}
