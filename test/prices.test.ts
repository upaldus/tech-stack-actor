import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { resolveTieredPrices } from '../src/prices.js';

const equal = assert.deepEqual;
const tiers = { FREE: 0.003, BRONZE: 0.003, SILVER: 0.0027, GOLD: 0.0025 };
const tiered = Object.fromEntries(Object.entries(tiers).map(([k, v]) => [k, { tieredEventPriceUsd: v }]));
// Outside Apify the SDK prices this built-in event at $1 unless it is listed.
const localDefaults = { 'apify-default-dataset-item': { eventTitle: 'Stored', eventPriceUsd: 0 } };
const pricing = JSON.stringify({ pricingModel: 'PAY_PER_EVENT', pricingPerEvent: { actorChargeEvents: { item: { eventTitle: 'Item', eventTieredPricingUsd: tiered }, flat: { eventTitle: 'Flat', eventPriceUsd: 0.5 }, ...localDefaults } } });

function resolve(env: Record<string, string | undefined>): Record<string, number | undefined> {
    resolveTieredPrices(env);
    const events = JSON.parse(env.APIFY_ACTOR_PRICING_INFO!).pricingPerEvent.actorChargeEvents as Record<string, { eventPriceUsd?: number }>;
    return Object.fromEntries(Object.entries(events).filter(([k]) => !(k in localDefaults)).map(([k, v]) => [k, v.eventPriceUsd]));
}

async function runSdk(tier: string, limit: string): Promise<unknown> {
    const dir = mkdtempSync(join(tmpdir(), 'tiered-'));
    try {
        const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./fixtures/tiered-run.ts', import.meta.url))], {
            env: { PATH: process.env.PATH, CRAWLEE_STORAGE_DIR: dir, APIFY_ACTOR_PRICING_INFO: pricing, APIFY_CHARGED_ACTOR_EVENT_COUNTS: '{}', APIFY_USER_PRICING_TIER: tier, ACTOR_MAX_TOTAL_CHARGE_USD: limit },
        });
        return JSON.parse(/RESULT (.*)/.exec(stdout)![1]!);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test('uses the price of the plan the user is on, and leaves flat prices alone', () => {
    equal(resolve({ APIFY_ACTOR_PRICING_INFO: pricing, APIFY_USER_PRICING_TIER: 'GOLD' }), { item: 0.0025, flat: 0.5 });
    equal(resolve({ APIFY_ACTOR_PRICING_INFO: pricing, APIFY_USER_PRICING_TIER: 'FREE' }), { item: 0.003, flat: 0.5 });
});

test('assumes the highest price when the plan is unknown, so the limit is never exceeded', () => {
    equal(resolve({ APIFY_ACTOR_PRICING_INFO: pricing }), { item: 0.003, flat: 0.5 });
    equal(resolve({ APIFY_ACTOR_PRICING_INFO: pricing, APIFY_USER_PRICING_TIER: 'DIAMOND' }), { item: 0.003, flat: 0.5 });
});

test('leaves other pricing data as it is', () => {
    for (const raw of [undefined, '', '{}', 'not json', '{"pricingModel":"FREE"}', 'null']) {
        const env = { APIFY_ACTOR_PRICING_INFO: raw };
        resolveTieredPrices(env);
        equal(env, { APIFY_ACTOR_PRICING_INFO: raw });
    }
});

test('the SDK stops at the spending limit with discounted prices', async () => {
    equal(await runSdk('GOLD', '0.01'), { price: 0.0025, charged: 4, limitReached: true });
    equal(await runSdk('FREE', '0.01'), { price: 0.003, charged: 3, limitReached: true });
});
