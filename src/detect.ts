import type { Fingerprint, FingerprintDb, Pattern } from './fingerprints.js';
import type { Evidence, Signals, Technology } from './types.js';

interface Hit {
    confidence: number;
    versions: string[];
    evidence: Evidence[];
    implied: boolean;
}

export interface DetectOptions {
    /** Stop matching after this many ms and mark the result partial. */
    timeBudgetMs?: number;
    now?: () => number;
}

export interface DetectResult {
    technologies: Technology[];
    partial: boolean;
}

const snippet = (s: string) => (s.length > 100 ? `${s.slice(0, 97)}...` : s);

/** Wappalyzer version template: `\1`, and ternary `\1?yes:no`. */
export function resolveVersion(template: string, match: RegExpExecArray): string {
    let resolved = template;
    match.forEach((m, i) => {
        const ternary = new RegExp(`\\\\${i}\\?([^:]+):(.*)$`).exec(resolved);
        if (ternary && ternary.length === 3) resolved = resolved.replace(ternary[0], m ? ternary[1]! : ternary[2]!);
        resolved = resolved.trim().replace(new RegExp(`\\\\${i}`, 'g'), m ?? '');
    });
    return resolved.trim();
}

/** Lower-cased copies of the values, computed once per site. */
const lowerCache = new WeakMap<object, Map<string, string>>();
let currentLower: Map<string, string> = new Map();
const lower = (v: string) => {
    let l = currentLower.get(v);
    if (l === undefined) {
        l = v.toLowerCase();
        currentLower.set(v, l);
    }
    return l;
};

function test(p: Pattern, value: string): { version: string | null } | null {
    if (p.any) return { version: null };
    if (p.literal && !lower(value).includes(p.literal)) return null;
    const m = p.regex.exec(value);
    if (!m) return null;
    return { version: p.version ? resolveVersion(p.version, m) || null : null };
}

function add(hits: Map<string, Hit>, name: string, p: Pattern, version: string | null, ev: Evidence, implied = false): void {
    let h = hits.get(name);
    if (!h) {
        h = { confidence: 0, versions: [], evidence: [], implied };
        hits.set(name, h);
    }
    if (!implied) h.implied = false;
    h.confidence = Math.min(100, h.confidence + p.confidence);
    if (version) h.versions.push(version);
    if (h.evidence.length < 5) h.evidence.push(ev);
}

function matchOne(t: Fingerprint, s: Signals, hits: Map<string, Hit>): void {
    const lists: Array<[keyof Fingerprint & string, string[]]> = [
        ['url', [s.url]],
        ['scriptSrc', s.scriptSrc],
        ['scripts', s.scripts],
        ['html', s.html ? [s.html] : []],
        ['text', s.text ? [s.text] : []],
        ['css', s.css ? [s.css] : []],
        ['robots', s.robots ? [s.robots] : []],
    ];
    for (const [type, values] of lists) {
        const pats = t[type] as Pattern[];
        if (!pats.length || !values.length) continue;
        const present = scanned(type, values);
        for (const p of pats) {
            if (present && p.literal && !present.has(p.literal)) continue;
            for (const v of values) {
                const r = test(p, v);
                if (r) {
                    const shown = type === 'html' || type === 'text' || type === 'css' || type === 'scripts' || type === 'robots'
                        ? (p.regex.exec(v)?.[0] ?? '')
                        : v;
                    add(hits, t.name, p, r.version, { type, value: snippet(shown) });
                    break;
                }
            }
        }
    }
    const keyed: Array<['headers' | 'cookies' | 'meta' | 'dns', (k: string) => string[]]> = [
        ['headers', (k) => s.headers.get(k) ?? []],
        ['cookies', (k) => (s.cookies.has(k) ? [s.cookies.get(k)!] : [])],
        ['meta', (k) => s.meta.get(k) ?? []],
        ['dns', (k) => s.dns.get(k) ?? []],
    ];
    for (const [type, get] of keyed) {
        for (const [key, p] of t[type]) {
            for (const v of get(key)) {
                const r = test(p, v);
                if (r) {
                    add(hits, t.name, p, r.version, { type, key, value: snippet(v) });
                    break;
                }
            }
        }
    }
    if (s.$ && t.dom.length) {
        const $ = s.$;
        for (const rule of t.dom) {
            const present = scanned('html', [s.html]);
            if (present && rule.literals.some((l) => !present.has(l))) continue;
            let els;
            try {
                els = $(rule.selector);
            } catch {
                continue; // selector syntax cheerio does not support
            }
            if (!els.length) continue;
            if (rule.exists) {
                add(hits, t.name, rule.exists, null, { type: 'dom', key: rule.selector, value: 'exists' });
            }
            if (rule.text) {
                for (const el of els.toArray().slice(0, 50)) {
                    const r = test(rule.text, $(el).text());
                    if (r) {
                        add(hits, t.name, rule.text, r.version, { type: 'dom', key: rule.selector, value: snippet($(el).text().trim()) });
                        break;
                    }
                }
            }
            for (const [attr, p] of rule.attributes) {
                for (const el of els.toArray().slice(0, 50)) {
                    const v = $(el).attr(attr);
                    if (v === undefined) continue;
                    const r = test(p, v);
                    if (r) {
                        add(hits, t.name, p, r.version, { type: 'dom', key: `${rule.selector} [${attr}]`, value: snippet(v) });
                        break;
                    }
                }
            }
        }
    }
}

let currentDb: FingerprintDb | null = null;
let currentScans = new Map<string, Set<string>>();
/** Literals found in this site's values of one signal type; null when the type has no scanner. */
const scanned = (type: string, values: string[]): Set<string> | null => {
    let set = currentScans.get(type);
    if (set === undefined) {
        const scanner = currentDb?.scanners[type as keyof FingerprintDb['scanners']];
        if (!scanner) return null;
        set = scanner.present(values.join('\n').toLowerCase());
        currentScans.set(type, set);
    }
    return set;
};

export function detect(db: FingerprintDb, s: Signals, opts: DetectOptions = {}): DetectResult {
    const now = opts.now ?? Date.now;
    const budget = opts.timeBudgetMs ?? 5000;
    const start = now();
    let partial = false;
    const hits = new Map<string, Hit>();
    currentLower = lowerCache.get(s) ?? new Map();
    lowerCache.set(s, currentLower);
    currentDb = db;
    currentScans = new Map();

    const withRequires: Fingerprint[] = [];
    for (const t of db.technologies) {
        if (t.requires.length || t.requiresCategory.length) {
            withRequires.push(t);
            continue;
        }
        matchOne(t, s, hits);
        if (now() - start > budget) {
            partial = true;
            break;
        }
    }

    // Implied technologies (WordPress → PHP), repeated until nothing new appears.
    const applyImplies = () => {
        let changed = true;
        let guard = 0;
        while (changed && guard++ < 10) {
            changed = false;
            for (const [name, h] of [...hits]) {
                for (const imp of db.byName.get(name)?.implies ?? []) {
                    if (!db.byName.has(imp.name)) continue;
                    const conf = Math.min(h.confidence, imp.confidence);
                    const existing = hits.get(imp.name);
                    if (!existing) {
                        hits.set(imp.name, { confidence: conf, versions: [], evidence: [{ type: 'implied', value: `implied by ${name}` }], implied: true });
                        changed = true;
                    } else if (existing.implied && existing.confidence < conf) {
                        existing.confidence = conf;
                        changed = true;
                    }
                }
            }
        }
    };
    applyImplies();

    // Technologies that only count when another technology or category is present.
    if (!partial) {
        const presentCats = () => new Set([...hits.keys()].flatMap((n) => db.byName.get(n)?.cats ?? []));
        const cats = presentCats();
        for (const t of withRequires) {
            const ok = t.requires.some((r) => hits.has(r)) || t.requiresCategory.some((c) => cats.has(c));
            if (ok) matchOne(t, s, hits);
        }
        applyImplies();
    }

    for (const name of [...hits.keys()]) {
        for (const ex of db.byName.get(name)?.excludes ?? []) hits.delete(ex);
    }

    const technologies: Technology[] = [];
    for (const [name, h] of hits) {
        const t = db.byName.get(name);
        if (!t) continue;
        const version = h.versions.sort((a, b) => b.length - a.length)[0] ?? null;
        technologies.push({
            name,
            slug: t.slug,
            categories: t.cats.map((c) => db.categories.get(c)).filter((c): c is string => !!c),
            version,
            confidence: h.confidence,
            evidence: h.evidence,
            implied: h.implied,
            website: t.website,
            cpe: t.cpe,
        });
    }
    technologies.sort((a, b) => b.confidence - a.confidence || a.name.localeCompare(b.name));
    return { technologies, partial };
}
