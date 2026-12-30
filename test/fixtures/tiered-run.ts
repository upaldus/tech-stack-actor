// Runs the real SDK in its own process: 10 records at an event price that depends on the plan.
import { Actor } from 'apify';
import { resolveTieredPrices } from '../../src/prices.js';

resolveTieredPrices(process.env);
await Actor.init();
const r = await Actor.pushData(Array.from({ length: 10 }, (_, n) => ({ n })), 'item');
console.log(`RESULT ${JSON.stringify({ price: Actor.getChargingManager().getPricingInfo().perEventPrices.item, charged: r.chargedCount, limitReached: r.eventChargeLimitReached })}`);
await Actor.exit();
