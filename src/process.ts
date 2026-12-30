import { detect } from './detect.js';
import { diffTechnologies, stateKey, type SiteState } from './diff.js';
import type { FingerprintDb } from './fingerprints.js';
import { buildSignals } from './signals.js';
import { fetchSite, InvalidUrlError, lookupDns, normalizeUrl, resolvesPrivate, type DnsResolver, type SiteDeps } from './site.js';
import type { Input, SiteRow, SiteStatus, Technology } from './types.js';

export interface Platform {
    getState(key: string): Promise<SiteState | null>;
    setState(key: string, value: SiteState): Promise<void>;
    /** Writes a row and charges `site-analyzed` for it. Returns false when the spending limit stopped it. */
    pushCharged(row: SiteRow): Promise<boolean>;
    /** Charges `site-analyzed` without writing a row (diff mode with onlyChanged / baselineOnly). */
    chargeOnly(): Promise<boolean>;
    /** Writes a free row (failures). */
    pushFree(row: SiteRow): Promise<void>;
    deps?: SiteDeps & { resolver?: DnsResolver; lookup?: Parameters<typeof resolvesPrivate>[1]; now?: () => Date };
}

export interface SiteOutcome {
    status: SiteStatus;
    charged: boolean;
    budgetExhausted: boolean;
    technologyCount: number;
}

/** A free row for a site that failed unexpectedly, so every input gets exactly one row. */
export function errorRow(input: string, message: string, fingerprintsVersion: string): SiteRow {
    return { ...emptyRow(input, { version: fingerprintsVersion } as FingerprintDb, new Date()), status: 'error', errorMessage: `Unexpected error: ${message}` };
}

function emptyRow(input: string, db: FingerprintDb, now: Date): SiteRow {
    return {
        input,
        url: null,
        finalUrl: null,
        status: 'error',
        httpStatus: null,
        changeType: null,
        technologies: [],
        added: null,
        removed: null,
        categoriesSummary: {},
        emailProvider: null,
        technologyCount: 0,
        partial: false,
        errorMessage: null,
        fingerprintsVersion: db.version,
        checkedAt: now.toISOString(),
    };
}

/** Common mail hosts not covered by the fingerprints' few MX rules. */
const MX_PROVIDERS: Array<[RegExp, string]> = [
    [/\.google\.com$|googlemail\.com$/i, 'Google Workspace'],
    [/\.outlook\.com$|\.office365\.us$/i, 'Microsoft 365'],
    [/\.zoho\.(com|eu|in)$/i, 'Zoho Mail'],
    [/\.messagingengine\.com$/i, 'Fastmail'],
    [/\.mimecast\.com$/i, 'Mimecast'],
    [/\.pphosted\.com$|\.ppe-hosted\.com$/i, 'Proofpoint'],
    [/\.protonmail\.ch$/i, 'Proton Mail'],
    [/\.icloud\.com$/i, 'Apple iCloud Mail'],
    [/\.amazonaws\.com$/i, 'Amazon SES'],
    [/\.barracudanetworks\.com$/i, 'Barracuda'],
];

export function summarize(techs: Technology[], mxRecords: string[] = []): { categoriesSummary: Record<string, string[]>; emailProvider: string | null } {
    const categoriesSummary: Record<string, string[]> = {};
    for (const t of techs) for (const c of t.categories) (categoriesSummary[c] ??= []).push(t.name);
    const mx = techs.find((t) => t.evidence?.some((e) => e.type === 'dns' && e.key === 'MX'));
    // Only MX records say who receives mail; TXT verification records (Apple, Microsoft) do not.
    let emailProvider = mx?.name ?? null;
    if (!emailProvider) {
        for (const mxHost of mxRecords) {
            const hit = MX_PROVIDERS.find(([re]) => re.test(mxHost.replace(/\.$/, '')));
            if (hit) {
                emailProvider = hit[1];
                break;
            }
        }
    }
    return { categoriesSummary, emailProvider };
}

export async function processSite(input: string, opts: Input, db: FingerprintDb, p: Platform): Promise<SiteOutcome> {
    const now = p.deps?.now?.() ?? new Date();
    const row = emptyRow(input, db, now);
    const fail = async (status: SiteStatus, message: string | null): Promise<SiteOutcome> => {
        row.status = status;
        row.errorMessage = message;
        await p.pushFree(row);
        return { status, charged: false, budgetExhausted: false, technologyCount: row.technologyCount };
    };

    let url: URL;
    try {
        url = normalizeUrl(input, opts.checkGivenPath);
    } catch (err) {
        if (err instanceof InvalidUrlError) return fail('error', err.message);
        throw err;
    }
    row.url = url.href;
    if (await resolvesPrivate(url.hostname, p.deps?.lookup)) return fail('error', 'The host resolves to a private network address.');

    const dnsPromise = opts.includeDns ? lookupDns(url.hostname, p.deps?.resolver) : Promise.resolve(new Map<string, string[]>());
    const res = await fetchSite(url, p.deps);
    const dns = await dnsPromise;

    if (res.kind === 'robots_disallowed') {
        row.finalUrl = res.url;
        return fail('robots_disallowed', "The site's robots.txt does not allow this page to be fetched, so it was skipped.");
    }
    if ('message' in res) return fail(res.kind, res.message);

    row.finalUrl = res.response.url;
    row.httpStatus = res.status;
    // For blocked pages we only look at what the response already told us (headers, cookies) plus DNS.
    const response = res.kind === 'blocked' ? { ...res.response, body: '', isHtml: false } : res.response;
    const signals = buildSignals(response, dns, res.robots);
    const { technologies: all, partial } = detect(db, signals);
    const confident = all.filter((t) => t.confidence >= opts.minConfidence);
    const shown = opts.categories.length
        ? confident.filter((t) => t.categories.some((c) => opts.categories.includes(c.toLowerCase())))
        : confident;
    row.technologies = opts.includeEvidence ? shown : shown.map(({ evidence: _e, ...t }) => t);
    row.technologyCount = shown.length;
    row.partial = partial;
    Object.assign(row, summarize(shown, dns.get('MX') ?? []));

    if (res.kind === 'blocked') return fail('blocked', `The site answered with HTTP ${res.status} or a bot-protection page. Only technologies visible in the response headers and DNS are listed.`);
    if (res.kind === 'http_error') return fail('error', `The page answered with HTTP ${res.status}.`);

    row.status = 'ok';
    let emit = true;
    if (opts.mode === 'diff') {
        const key = stateKey(url.hostname, opts.checkGivenPath ? url.pathname : '/');
        const prev = await p.getState(key);
        // Diff on everything above the confidence threshold, so that changing the category filter does not fake changes.
        const d = diffTechnologies(prev, confident.map((t) => t.name), now);
        const inView = new Set(shown.map((t) => t.name));
        const viewFilter = (names: string[]) => (opts.categories.length ? names.filter((n) => inView.has(n) || isInCategories(db, n, opts.categories)) : names);
        if (!prev) {
            row.changeType = 'new';
            row.added = viewFilter(d.added);
            row.removed = [];
            if (opts.diffFirstRun === 'baselineOnly') emit = false;
        } else {
            row.added = viewFilter(d.added);
            row.removed = viewFilter(d.removed);
            row.changeType = row.added.length || row.removed.length ? 'changed' : 'unchanged';
            if (opts.onlyChanged && row.changeType === 'unchanged') emit = false;
        }
        const ok = emit ? await p.pushCharged(row) : await p.chargeOnly();
        if (!ok) return { status: 'skipped', charged: false, budgetExhausted: true, technologyCount: row.technologyCount };
        await p.setState(key, d.next);
        return { status: 'ok', charged: true, budgetExhausted: false, technologyCount: row.technologyCount };
    }
    const ok = await p.pushCharged(row);
    return { status: ok ? 'ok' : 'skipped', charged: ok, budgetExhausted: !ok, technologyCount: row.technologyCount };
}

function isInCategories(db: FingerprintDb, name: string, cats: string[]): boolean {
    return (db.byName.get(name)?.cats ?? []).some((c) => cats.includes((db.categories.get(c) ?? '').toLowerCase()));
}
