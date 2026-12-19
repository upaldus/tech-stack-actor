import * as cheerio from 'cheerio';
import type { Signals } from './types.js';

const MAX_TEXT = 200_000;
const MAX_SCRIPTS = 500_000;

export interface RawResponse {
    url: string;
    headers: Map<string, string[]>;
    body: string;
    isHtml: boolean;
}

/** Parses `Set-Cookie` headers into name → value (names lower-cased). */
export function parseCookies(setCookies: string[]): Map<string, string> {
    const out = new Map<string, string>();
    for (const c of setCookies) {
        const first = c.split(';', 1)[0] ?? '';
        const i = first.indexOf('=');
        if (i <= 0) continue;
        out.set(first.slice(0, i).trim().toLowerCase(), first.slice(i + 1).trim());
    }
    return out;
}

export function buildSignals(res: RawResponse, dns: Map<string, string[]>, robots: string): Signals {
    const cookies = parseCookies(res.headers.get('set-cookie') ?? []);
    const base: Signals = {
        url: res.url,
        html: '',
        text: '',
        css: '',
        scriptSrc: [],
        scripts: [],
        meta: new Map(),
        headers: res.headers,
        cookies,
        dns,
        robots,
        $: null,
    };
    if (!res.isHtml || !res.body) return base;

    const $ = cheerio.load(res.body);
    const scriptSrc: string[] = [];
    const scripts: string[] = [];
    let scriptBytes = 0;
    $('script').each((_, el) => {
        const src = $(el).attr('src');
        if (src) scriptSrc.push(src);
        else if (scriptBytes < MAX_SCRIPTS) {
            const body = $(el).text();
            scriptBytes += body.length;
            if (body.trim()) scripts.push(body);
        }
    });
    const meta = new Map<string, string[]>();
    $('meta').each((_, el) => {
        const name = ($(el).attr('name') ?? $(el).attr('property') ?? $(el).attr('http-equiv'))?.toLowerCase();
        const content = $(el).attr('content');
        if (!name || content === undefined) return;
        const arr = meta.get(name) ?? [];
        arr.push(content);
        meta.set(name, arr);
    });
    const css = $('style')
        .toArray()
        .map((el) => $(el).text())
        .join('\n');
    const text = $('body').text().replace(/\s+/g, ' ').slice(0, MAX_TEXT);
    return { ...base, html: res.body, text, css, scriptSrc, scripts, meta, $ };
}
