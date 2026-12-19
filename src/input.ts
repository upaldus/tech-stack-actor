import type { Input } from './types.js';

export class InputError extends Error {}

export const MAX_URLS = 10_000;

export function normalizeInput(raw: unknown): Input {
    const r = (raw ?? {}) as Record<string, unknown>;
    const strings = (v: unknown) =>
        (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\r?\n/) : [])
            .map((x) => (typeof x === 'string' ? x : typeof x === 'object' && x && 'url' in x ? String((x as { url: unknown }).url) : ''))
            .map((x) => x.trim())
            .filter(Boolean);
    const urls = [...new Set(strings(r.urls))];
    if (urls.length === 0) throw new InputError('Add at least one website to "urls" (for example "stripe.com").');
    if (urls.length > MAX_URLS) throw new InputError(`Too many websites (${urls.length}). Split them into runs of at most ${MAX_URLS}.`);
    const mode = r.mode === 'diff' ? 'diff' : 'all';
    const watchlistName = typeof r.watchlistName === 'string' && r.watchlistName.trim() ? r.watchlistName.trim() : 'default';
    if (!/^[a-zA-Z0-9-]{1,40}$/.test(watchlistName)) throw new InputError('"watchlistName" may only contain letters, digits and hyphens (max 40).');
    const minConfidence = Number.isFinite(Number(r.minConfidence)) ? Math.min(100, Math.max(0, Number(r.minConfidence))) : 50;
    return {
        urls,
        checkGivenPath: r.checkGivenPath === true,
        mode,
        watchlistName,
        diffFirstRun: r.diffFirstRun === 'baselineOnly' ? 'baselineOnly' : 'emitAll',
        onlyChanged: r.onlyChanged === true,
        categories: strings(r.categories).map((c) => c.toLowerCase()),
        minConfidence: r.minConfidence === undefined || r.minConfidence === null ? 50 : minConfidence,
        includeEvidence: r.includeEvidence !== false,
        includeDns: r.includeDns !== false,
    };
}
