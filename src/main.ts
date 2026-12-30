import { Actor, log } from 'apify';
import { loadFingerprints } from './fingerprints.js';
import { InputError, normalizeInput } from './input.js';
import { resolveTieredPrices } from './prices.js';
import { errorRow, processSite, type Platform } from './process.js';
import type { Input, SiteStatus } from './types.js';

const CONCURRENCY = 25;

resolveTieredPrices(process.env);
await Actor.init();

let input: Input;
try {
    input = normalizeInput(await Actor.getInput());
} catch (err) {
    if (err instanceof InputError) await Actor.fail(err.message);
    throw err;
}

const db = loadFingerprints();
log.info(`Loaded ${db.technologies.length} technology fingerprints (${db.version}); ${db.invalidPatterns} patterns skipped.`);

const state = input.mode === 'diff' ? await Actor.openKeyValueStore(`tech-stack-watch-${input.watchlistName.toLowerCase()}`) : null;

const platform: Platform = {
    getState: async (k) => (state ? state.getValue(k) : null),
    setState: async (k, v) => {
        if (state) await state.setValue(k, v);
    },
    pushCharged: async (row) => {
        const r = await Actor.pushData(row, 'site-analyzed');
        return !r.eventChargeLimitReached || r.chargedCount > 0;
    },
    chargeOnly: async () => {
        const r = await Actor.charge({ eventName: 'site-analyzed' });
        return !r.eventChargeLimitReached || r.chargedCount > 0;
    },
    pushFree: async (row) => {
        await Actor.pushData(row);
    },
};

let stop = false;
Actor.on('aborting', () => {
    stop = true;
});

const counts: Record<SiteStatus, number> = { ok: 0, robots_disallowed: 0, blocked: 0, unreachable: 0, error: 0, skipped: 0 };
let next = 0;
let done = 0;

async function worker(): Promise<void> {
    for (;;) {
        const i = next++;
        if (i >= input.urls.length) return;
        if (stop) {
            counts.skipped++;
            continue;
        }
        const site = input.urls[i]!;
        try {
            const out = await processSite(site, input, db, platform);
            counts[out.status]++;
            if (out.budgetExhausted) stop = true;
        } catch (err) {
            log.exception(err as Error, `Failed on "${site}"`);
            counts.error++;
            await platform.pushFree(errorRow(site, (err as Error).message ?? String(err), db.version)).catch(() => {});
        }
        done++;
        if (done % 25 === 0) await Actor.setStatusMessage(`Checked ${done} of ${input.urls.length} websites`);
    }
}

await Promise.all(Array.from({ length: Math.min(CONCURRENCY, input.urls.length) }, worker));

await Actor.setValue('RUN_SUMMARY', { ...counts, total: input.urls.length, fingerprintsVersion: db.version });
const summary =
    `${counts.ok} of ${input.urls.length} websites analysed` +
    (counts.blocked ? `, ${counts.blocked} blocked by bot protection` : '') +
    (counts.robots_disallowed ? `, ${counts.robots_disallowed} skipped by robots.txt` : '') +
    (counts.unreachable + counts.error ? `, ${counts.unreachable + counts.error} failed` : '') +
    (counts.skipped ? `. Stopped early: spending limit reached (${counts.skipped} not processed)` : '') +
    '. Only successfully analysed websites are charged.';
log.info(summary);
await Actor.exit(summary);
