/**
 * The Apify SDK (4.0.0) only reads flat event prices. With Store discounts each event has one price per
 * plan instead, which the SDK counts as $0, so a run would not stop at the user's spending limit.
 * Call this before `Actor.init()`: it fills in the price of the user's plan. When the plan is unknown it
 * assumes the highest price, so the limit is never exceeded. What Apify charges does not change.
 */
export function resolveTieredPrices(env: Record<string, string | undefined>): void {
    const pricing = parse(env.APIFY_ACTOR_PRICING_INFO);
    const events = pricing?.pricingPerEvent?.actorChargeEvents;
    if (!events) return;

    let changed = false;
    for (const event of Object.values(events)) {
        const tiers = event.eventTieredPricingUsd;
        if (event.eventPriceUsd !== undefined || !tiers) continue;
        const prices = Object.values(tiers).map((t) => t.tieredEventPriceUsd);
        if (prices.length === 0) continue;
        event.eventPriceUsd = tiers[env.APIFY_USER_PRICING_TIER ?? '']?.tieredEventPriceUsd ?? Math.max(...prices);
        changed = true;
    }
    if (changed) env.APIFY_ACTOR_PRICING_INFO = JSON.stringify(pricing);
}

interface Pricing {
    pricingPerEvent?: {
        actorChargeEvents?: Record<string, { eventPriceUsd?: number; eventTieredPricingUsd?: Record<string, { tieredEventPriceUsd: number }> }>;
    };
}

function parse(raw: string | undefined): Pricing | null {
    try {
        return JSON.parse(raw ?? 'null') as Pricing | null;
    } catch {
        return null;
    }
}
