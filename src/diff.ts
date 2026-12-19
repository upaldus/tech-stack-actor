/** Stored per site in the watchlist's key-value store. */
export interface SiteState {
    version: 1;
    savedAt: string;
    technologies: string[];
}

export interface TechDiff {
    added: string[];
    removed: string[];
    next: SiteState;
}

/** Call only after a successful fetch: a failed fetch must leave the state untouched. */
export function diffTechnologies(prev: SiteState | null, current: string[], now = new Date()): TechDiff {
    const cur = [...new Set(current)].sort();
    const before = new Set(prev?.technologies ?? []);
    const after = new Set(cur);
    return {
        added: cur.filter((t) => !before.has(t)),
        removed: [...before].filter((t) => !after.has(t)).sort(),
        next: { version: 1, savedAt: now.toISOString(), technologies: cur },
    };
}

/** Key-value store keys allow [a-zA-Z0-9!-_.'()] up to 256 chars. */
export function stateKey(host: string, path: string): string {
    const k = `${host}${path === '/' ? '' : path}`.toLowerCase().replace(/[^a-z0-9!\-_.'()]/g, '_');
    return k.slice(0, 250);
}
