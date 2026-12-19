export type Mode = 'all' | 'diff';

export interface Input {
    urls: string[];
    checkGivenPath: boolean;
    mode: Mode;
    watchlistName: string;
    diffFirstRun: 'emitAll' | 'baselineOnly';
    onlyChanged: boolean;
    categories: string[];
    minConfidence: number;
    includeEvidence: boolean;
    includeDns: boolean;
}

export type SiteStatus = 'ok' | 'robots_disallowed' | 'blocked' | 'unreachable' | 'error' | 'skipped';

export interface Evidence {
    type: string;
    key?: string;
    value: string;
}

export interface Technology {
    name: string;
    slug: string;
    categories: string[];
    version: string | null;
    confidence: number;
    evidence?: Evidence[];
    implied?: boolean;
    website: string | null;
    cpe: string | null;
}

export interface SiteRow {
    input: string;
    url: string | null;
    finalUrl: string | null;
    status: SiteStatus;
    httpStatus: number | null;
    changeType: 'changed' | 'unchanged' | 'new' | null;
    technologies: Technology[];
    added: string[] | null;
    removed: string[] | null;
    categoriesSummary: Record<string, string[]>;
    emailProvider: string | null;
    technologyCount: number;
    partial: boolean;
    errorMessage: string | null;
    fingerprintsVersion: string;
    checkedAt: string;
}

/** Everything the detector looks at for one site. All header and cookie names are lower-case. */
export interface Signals {
    url: string;
    html: string;
    text: string;
    css: string;
    scriptSrc: string[];
    scripts: string[];
    meta: Map<string, string[]>;
    headers: Map<string, string[]>;
    cookies: Map<string, string>;
    dns: Map<string, string[]>;
    robots: string;
    /** Parsed document for `dom` rules; null when there is no HTML (e.g. blocked responses). */
    $: import('cheerio').CheerioAPI | null;
}
