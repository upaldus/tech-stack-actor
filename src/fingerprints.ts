import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LiteralSet } from './aho.js';

/**
 * Loads the technology fingerprints vendored from enthec/webappanalyzer (GPL-3.0)
 * and compiles their patterns. Pattern syntax: `regex\;version:\1\;confidence:50`.
 */

export interface Pattern {
    regex: RegExp;
    /** Lower-case text every match must contain; lets the matcher skip the regex cheaply. */
    literal: string | null;
    /** Empty pattern: the key only has to exist. */
    any: boolean;
    version: string | null;
    confidence: number;
}

export interface DomRule {
    selector: string;
    /** Lower-case strings the raw HTML must contain for the selector to possibly match. */
    literals: string[];
    exists: Pattern | null;
    text: Pattern | null;
    attributes: Array<[string, Pattern]>;
}

export interface Fingerprint {
    name: string;
    slug: string;
    cats: number[];
    website: string | null;
    cpe: string | null;
    url: Pattern[];
    html: Pattern[];
    text: Pattern[];
    css: Pattern[];
    scriptSrc: Pattern[];
    scripts: Pattern[];
    robots: Pattern[];
    headers: Array<[string, Pattern]>;
    cookies: Array<[string, Pattern]>;
    meta: Array<[string, Pattern]>;
    dns: Array<[string, Pattern]>;
    dom: DomRule[];
    implies: Array<{ name: string; confidence: number }>;
    requires: string[];
    requiresCategory: number[];
    excludes: string[];
}

export interface FingerprintDb {
    technologies: Fingerprint[];
    byName: Map<string, Fingerprint>;
    categories: Map<number, string>;
    version: string;
    /** Patterns that JavaScript could not compile; they are skipped. */
    invalidPatterns: number;
    /** Literal scanners per signal type, so a page is scanned once instead of once per pattern. */
    scanners: Record<'html' | 'scripts' | 'scriptSrc' | 'text', LiteralSet>;
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'fingerprints');

let invalid = 0;

/**
 * Rewrites unbounded `+` and `*` quantifiers to `{1,250}` / `{0,250}` (as Wappalyzer does)
 * so a hostile page cannot make one pattern run for a very long time.
 */
export function boundQuantifiers(src: string): string {
    let out = '';
    let inClass = false;
    for (let i = 0; i < src.length; i++) {
        const c = src[i]!;
        if (c === '\\') {
            out += c + (src[i + 1] ?? '');
            i++;
            continue;
        }
        if (inClass) {
            if (c === ']') inClass = false;
            out += c;
            continue;
        }
        if (c === '[') inClass = true;
        if (c === '+') out += '{1,250}';
        else if (c === '*') out += '{0,250}';
        else out += c;
    }
    return out;
}

/**
 * Longest run of plain characters (at least 3) that every match must contain, or null.
 * Conservative: gives up on top-level alternation, and drops characters made optional by a quantifier.
 */
export function requiredLiteral(src: string): string | null {
    let depth = 0;
    let inClass = false;
    let run = '';
    let best = '';
    const flush = () => {
        if (run.length > best.length) best = run;
        run = '';
    };
    for (let i = 0; i < src.length; i++) {
        const c = src[i]!;
        const nextQuant = (j: number) => /[?*{]/.test(src[j] ?? '');
        if (inClass) {
            if (c === '\\') i++;
            else if (c === ']') inClass = false;
            continue;
        }
        if (c === '\\') {
            const e = src[i + 1] ?? '';
            i++;
            if (/[a-zA-Z0-9]/.test(e)) {
                flush(); // \d, \w, \b, \1 ...
                continue;
            }
            if (depth === 0) {
                if (nextQuant(i + 1)) flush();
                else run += e.toLowerCase();
            }
            continue;
        }
        if (c === '[') {
            inClass = true;
            flush();
            continue;
        }
        if (c === '(') {
            depth++;
            flush();
            continue;
        }
        if (c === ')') {
            depth--;
            if (nextQuant(i + 1) && depth === 0) run = '';
            continue;
        }
        if (c === '|') {
            if (depth === 0) return null;
            continue;
        }
        if (depth > 0) continue;
        if ('.^$+*?{}'.includes(c)) {
            flush();
            if (c === '{') {
                const close = src.indexOf('}', i);
                if (close > i) i = close;
            }
            continue;
        }
        if (nextQuant(i + 1)) {
            flush();
            continue;
        }
        run += c.toLowerCase();
    }
    flush();
    return best.length >= 3 ? best : null;
}

export function parsePattern(raw: unknown): Pattern | null {
    const s = typeof raw === 'string' ? raw : '';
    const [regexSrc = '', ...attrs] = s.split('\\;');
    let version: string | null = null;
    let confidence = 100;
    for (const a of attrs) {
        const i = a.indexOf(':');
        if (i < 0) continue;
        const key = a.slice(0, i);
        const value = a.slice(i + 1);
        if (key === 'version') version = value;
        else if (key === 'confidence') confidence = Number(value) || 0;
    }
    try {
        const regex = new RegExp(boundQuantifiers(regexSrc), 'i');
        return { regex, literal: requiredLiteral(regexSrc), any: regexSrc === '', version, confidence };
    } catch {
        invalid++;
        return null;
    }
}

const list = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

function patterns(v: unknown): Pattern[] {
    return list(v)
        .map(parsePattern)
        .filter((p): p is Pattern => p !== null);
}

function keyed(v: unknown, lower = true): Array<[string, Pattern]> {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return [];
    const out: Array<[string, Pattern]> = [];
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        const key = lower ? k.trim().toLowerCase() : k.trim();
        for (const p of patterns(val)) out.push([key, p]);
    }
    return out;
}

/**
 * Strings a selector needs in the HTML source: quoted attribute values, ids, classes, tag-less attribute names.
 * Selector lists (commas) get no prefilter.
 */
export function selectorLiterals(selector: string): string[] {
    if (selector.includes(',')) return [];
    const out: string[] = [];
    for (const m of selector.matchAll(/\[([\w-]+)\s*(?:([~|^$*]?=)\s*(['"])(.*?)\3)?\s*(?:i\s*)?\]|#([\w-]+)|\.([\w-]+)/g)) {
        if (m[1]) {
            out.push(m[1].toLowerCase());
            // Values with HTML entities or backslashes may be written differently in the source.
            if (m[4] && m[4].length >= 3 && !/[&\\]/.test(m[4])) out.push(m[4].toLowerCase());
        } else if (m[5]) out.push(m[5].toLowerCase());
        else if (m[6]) out.push(m[6].toLowerCase());
    }
    return out;
}

function domRules(v: unknown): DomRule[] {
    if (!v) return [];
    if (typeof v === 'string' || Array.isArray(v)) {
        return list(v)
            .filter((s): s is string => typeof s === 'string')
            .map((selector) => ({ selector, literals: selectorLiterals(selector), exists: parsePattern(''), text: null, attributes: [] }));
    }
    const out: DomRule[] = [];
    for (const [selector, spec] of Object.entries(v as Record<string, unknown>)) {
        const o = (spec && typeof spec === 'object' ? spec : {}) as Record<string, unknown>;
        const attributes = keyed(o.attributes, false);
        const text = o.text !== undefined ? parsePattern(o.text) : null;
        const onlyProperties = Object.keys(o).length > 0 && Object.keys(o).every((k) => k === 'properties');
        if (onlyProperties) continue; // needs a browser
        const exists = o.exists !== undefined || Object.keys(o).length === 0 ? parsePattern(o.exists ?? '') : null;
        if (!exists && !text && attributes.length === 0) continue;
        out.push({ selector, literals: selectorLiterals(selector), exists, text, attributes });
    }
    return out;
}

export function slugify(name: string): string {
    return name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
}

/**
 * Local fixes to upstream fingerprints that give false positives. Keep this list short and
 * report each one upstream.
 */
const OVERRIDES: Record<string, (t: Record<string, unknown>) => void> = {
    // `apple-domain-verification=` (Apple Pay, Sign in with Apple) also matched; iCloud custom domains use `apple-domain=`.
    // Upstream relies on JS globals (needs a browser) or the optional x-powered-by header.
    // These HTML signals are present on every Next.js page (Pages Router and App Router).
    'Next.js': (t) => {
        t.scriptSrc = [...((t.scriptSrc as string[] | undefined) ?? []), '/_next/static/'];
        t.scripts = [...((t.scripts as string[] | undefined) ?? []), 'self\\.__next_f\\.push'];
        if (!t.dom) t.dom = ['script#__NEXT_DATA__'];
    },
    'Apple iCloud Mail': (t) => {
        const dns = t.dns as Record<string, string[]> | undefined;
        if (dns?.TXT) dns.TXT = dns.TXT.map((p) => (p === 'apple-domain' ? '^apple-domain=' : p));
    },
};

export function compile(raw: Record<string, Record<string, unknown>>, cats: Record<string, { name: string }>, version: string): FingerprintDb {
    invalid = 0;
    const technologies: Fingerprint[] = [];
    for (const [name, t] of Object.entries(raw)) {
        OVERRIDES[name]?.(t);
        technologies.push({
            name,
            slug: slugify(name),
            cats: list(t.cats).map(Number),
            website: typeof t.website === 'string' ? t.website : null,
            cpe: typeof t.cpe === 'string' ? t.cpe : null,
            url: patterns(t.url),
            html: patterns(t.html),
            text: patterns(t.text),
            css: patterns(t.css),
            scriptSrc: patterns(t.scriptSrc),
            scripts: patterns(t.scripts),
            robots: patterns(t.robots),
            headers: keyed(t.headers),
            cookies: keyed(t.cookies),
            meta: keyed(t.meta),
            dns: keyed(t.dns, false).map(([k, p]) => [k.toUpperCase(), p] as [string, Pattern]),
            dom: domRules(t.dom),
            implies: list(t.implies)
                .filter((s): s is string => typeof s === 'string')
                .map((s) => {
                    const [n = '', ...rest] = s.split('\\;');
                    const c = rest.find((r) => r.startsWith('confidence:'));
                    return { name: n.trim(), confidence: c ? Number(c.slice(11)) || 0 : 100 };
                }),
            requires: list(t.requires).filter((s): s is string => typeof s === 'string'),
            requiresCategory: list(t.requiresCategory).map(Number),
            excludes: list(t.excludes).filter((s): s is string => typeof s === 'string'),
        });
    }
    const categories = new Map<number, string>();
    for (const [id, c] of Object.entries(cats)) categories.set(Number(id), c.name);
    const lits = (pick: (t: Fingerprint) => Array<string | null>) =>
        new LiteralSet(technologies.flatMap(pick).filter((l): l is string => !!l));
    const scanners = {
        html: lits((t) => [...t.html.map((p) => p.literal), ...t.dom.flatMap((d) => d.literals)]),
        scripts: lits((t) => t.scripts.map((p) => p.literal)),
        scriptSrc: lits((t) => t.scriptSrc.map((p) => p.literal)),
        text: lits((t) => t.text.map((p) => p.literal)),
    };
    return {
        scanners,
        technologies,
        byName: new Map(technologies.map((t) => [t.name, t])),
        categories,
        version,
        invalidPatterns: invalid,
    };
}

let cached: FingerprintDb | null = null;

export function loadFingerprints(dir = ROOT): FingerprintDb {
    if (cached && dir === ROOT) return cached;
    const raw = JSON.parse(readFileSync(join(dir, 'technologies.json'), 'utf8'));
    const cats = JSON.parse(readFileSync(join(dir, 'categories.json'), 'utf8'));
    const source = JSON.parse(readFileSync(join(dir, 'SOURCE.json'), 'utf8')) as { commit: string };
    const db = compile(raw, cats, `enthec/webappanalyzer@${source.commit.slice(0, 12)}`);
    if (dir === ROOT) cached = db;
    return db;
}
