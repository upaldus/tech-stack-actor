import { promises as dnsp } from 'node:dns';
import { isAllowed } from './robots.js';
import type { RawResponse } from './signals.js';

export const USER_AGENT = 'Mozilla/5.0 (compatible; tech-stack-actor/1.0; +https://apify.com)';
export const ROBOTS_AGENT = 'tech-stack-actor';
const MAX_BODY = 2 * 1024 * 1024;
const MAX_REDIRECTS = 5;

export class InvalidUrlError extends Error {}

/** `stripe.com`, `https://www.notion.so/product` → URL. Only http(s). */
export function normalizeUrl(input: string, keepPath: boolean): URL {
    const s = input.trim();
    if (!s) throw new InvalidUrlError('Empty URL');
    let u: URL;
    try {
        u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
    } catch {
        throw new InvalidUrlError(`Not a valid URL or domain: "${input}"`);
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new InvalidUrlError(`Only http and https are supported: "${input}"`);
    if (!u.hostname.includes('.') || isPrivateHost(u.hostname)) throw new InvalidUrlError(`Not a public website: "${input}"`);
    u.hash = '';
    u.username = '';
    u.password = '';
    if (!keepPath) {
        u.pathname = '/';
        u.search = '';
    }
    return u;
}

/** Refuse obvious internal targets (the Actor runs on shared infrastructure). */
export function isPrivateHost(host: string): boolean {
    const h = host.toLowerCase().replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
    const m = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (m) {
        const [a, b] = [Number(m[1]), Number(m[2])];
        return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
    }
    return h.includes(':'); // IPv6 literals: not supported
}

export type FetchResult =
    | { kind: 'ok' | 'blocked' | 'http_error'; response: RawResponse; status: number; robots: string }
    | { kind: 'robots_disallowed'; url: string; robots: string }
    | { kind: 'unreachable' | 'error'; message: string };

export interface SiteDeps {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
}

const robotsCache = new Map<string, Promise<{ ok: boolean; text: string }>>();

/** RFC 9309: 4xx → no restrictions; 5xx or network failure → treat as fully disallowed. */
async function getRobots(origin: string, deps: SiteDeps): Promise<{ ok: boolean; text: string }> {
    let p = robotsCache.get(origin);
    if (!p) {
        p = (async () => {
            const f = deps.fetchImpl ?? fetch;
            try {
                const res = await f(`${origin}/robots.txt`, {
                    headers: { 'user-agent': USER_AGENT, accept: 'text/plain,*/*' },
                    signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
                    redirect: 'follow',
                });
                if (res.status >= 500) return { ok: false, text: '' };
                if (!res.ok) return { ok: true, text: '' };
                return { ok: true, text: (await readLimited(res, 512 * 1024)).slice(0, 512 * 1024) };
            } catch {
                return { ok: false, text: '' };
            }
        })();
        robotsCache.set(origin, p);
    }
    return p;
}

export function clearRobotsCache(): void {
    robotsCache.clear();
}

async function readLimited(res: Response, max: number): Promise<string> {
    if (!res.body) return '';
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        let r: ReadableStreamReadResult<Uint8Array>;
        try {
            r = await reader.read();
        } catch {
            // Timeout or connection drop while streaming: keep what arrived (enough for most fingerprints).
            break;
        }
        if (r.done) break;
        chunks.push(r.value);
        size += r.value.length;
        if (size >= max) {
            await reader.cancel().catch(() => {});
            break;
        }
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks).subarray(0, max));
}

function headerMap(h: Headers): Map<string, string[]> {
    const m = new Map<string, string[]>();
    h.forEach((value, key) => {
        if (key === 'set-cookie') return;
        m.set(key.toLowerCase(), [value]);
    });
    const cookies = h.getSetCookie();
    if (cookies.length) m.set('set-cookie', cookies);
    return m;
}

/** Signs of a bot-protection page. We report these as blocked and never try to get past them. */
export function looksBlocked(status: number, headers: Map<string, string[]>, body: string): boolean {
    if (headers.get('cf-mitigated')?.[0] === 'challenge') return true;
    if (status === 401 || status === 403 || status === 429 || status === 503) {
        return true;
    }
    return /<title>\s*(Just a moment|Attention Required|Access denied)/i.test(body.slice(0, 5000));
}

export async function fetchSite(start: URL, deps: SiteDeps = {}): Promise<FetchResult> {
    const f = deps.fetchImpl ?? fetch;
    let url = new URL(start);
    let robotsText = '';
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const robots = await getRobots(url.origin, deps);
        if (!robots.ok) return { kind: 'error', message: `robots.txt of ${url.origin} could not be read (server error or timeout), so the site was not fetched.` };
        if (!isAllowed(robots.text, url.pathname + url.search, ROBOTS_AGENT)) return { kind: 'robots_disallowed', url: url.href, robots: robots.text };
        robotsText = robots.text;
        let res: Response;
        try {
            res = await f(url.href, {
                headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8', 'accept-language': 'en-US,en;q=0.8' },
                signal: AbortSignal.timeout(deps.timeoutMs ?? 15_000),
                redirect: 'manual',
            });
        } catch (err) {
            return { kind: 'unreachable', message: describeNetworkError(err) };
        }
        if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
            await res.body?.cancel().catch(() => {});
            let next: URL;
            try {
                next = new URL(res.headers.get('location')!, url);
            } catch {
                return { kind: 'error', message: 'Invalid redirect location' };
            }
            if ((next.protocol !== 'https:' && next.protocol !== 'http:') || isPrivateHost(next.hostname)) {
                return { kind: 'error', message: `Redirect to an unsupported location: ${next.href}` };
            }
            url = next;
            continue;
        }
        const headers = headerMap(res.headers);
        const type = res.headers.get('content-type') ?? '';
        const isHtml = /html|xml/i.test(type) || type === '';
        const body = isHtml ? await readLimited(res, MAX_BODY) : (await res.body?.cancel().catch(() => {}), '');
        const response: RawResponse = { url: url.href, headers, body, isHtml };
        if (looksBlocked(res.status, headers, body)) return { kind: 'blocked', response, status: res.status, robots: robotsText };
        if (res.status >= 400) return { kind: 'http_error', response, status: res.status, robots: robotsText };
        return { kind: 'ok', response, status: res.status, robots: robotsText };
    }
    return { kind: 'error', message: `More than ${MAX_REDIRECTS} redirects` };
}

function describeNetworkError(err: unknown): string {
    const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
    if (e?.name === 'TimeoutError') return 'Timed out after 15 s';
    return e?.cause?.code ? `${e.cause.code}: ${e.cause.message ?? ''}`.trim() : (e?.message ?? String(err));
}

export type DnsResolver = Pick<typeof dnsp, 'resolveMx' | 'resolveTxt' | 'resolveNs' | 'resolveSoa' | 'resolveCname'>;

/** MX/TXT/NS/SOA of the domain (without `www.`), CNAME of the host itself. Failures give empty lists. */
export async function lookupDns(host: string, resolver: DnsResolver = dnsp): Promise<Map<string, string[]>> {
    const domain = host.replace(/^www\./i, '');
    const safe = async <T>(p: Promise<T>, map: (v: T) => string[]) => {
        try {
            return map(await withTimeout(p, 5000));
        } catch {
            return [];
        }
    };
    const [mx, txt, ns, soa, cname] = await Promise.all([
        safe(resolver.resolveMx(domain), (v) => v.map((r) => r.exchange)),
        safe(resolver.resolveTxt(domain), (v) => v.map((r) => r.join(''))),
        safe(resolver.resolveNs(domain), (v) => v),
        safe(resolver.resolveSoa(domain), (v) => [`${v.nsname} ${v.hostmaster}`]),
        safe(resolver.resolveCname(host), (v) => v),
    ]);
    return new Map([
        ['MX', mx],
        ['TXT', txt],
        ['NS', ns],
        ['SOA', soa],
        ['CNAME', cname],
    ]);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
    return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('dns timeout')), ms).unref())]);
}

/** True when the host resolves to a private or loopback address (basic SSRF guard). */
export async function resolvesPrivate(host: string, lookup: typeof dnsp.lookup = dnsp.lookup): Promise<boolean> {
    try {
        const addrs = await withTimeout(lookup(host, { all: true }), 5000);
        return addrs.some((a) => (a.family === 4 ? isPrivateHost(a.address) : /^(::1|f[cd]|fe80|::ffff:(10|127|192\.168|172\.(1[6-9]|2\d|3[01]))\.)/i.test(a.address)));
    } catch {
        return false; // let the fetch report the DNS failure
    }
}
