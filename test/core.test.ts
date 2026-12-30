import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { boundQuantifiers, compile, loadFingerprints, parsePattern } from '../src/fingerprints.ts';
import { detect, resolveVersion } from '../src/detect.ts';
import { buildSignals, parseCookies } from '../src/signals.ts';
import { clearRobotsCache, isPrivateHost, looksBlocked, normalizeUrl, InvalidUrlError } from '../src/site.ts';
import { isAllowed } from '../src/robots.ts';
import { diffTechnologies, stateKey } from '../src/diff.ts';
import { normalizeInput, InputError } from '../src/input.ts';
import { processSite, summarize, type Platform } from '../src/process.ts';
import type { SiteRow } from '../src/types.ts';

const db = loadFingerprints();
const names = (r: { technologies: { name: string }[] }) => r.technologies.map((t) => t.name);

function fixture(name: string) {
    const f = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf8'));
    return buildSignals({ url: f.url, headers: new Map(f.headers), body: f.body, isHtml: true }, new Map(), f.robots);
}

test('all vendored patterns compile', () => {
    assert.ok(db.technologies.length > 7000);
    assert.equal(db.invalidPatterns, 0);
});

test('boundQuantifiers leaves escapes and classes alone', () => {
    assert.equal(boundQuantifiers('a+b*'), 'a{1,250}b{0,250}');
    assert.equal(boundQuantifiers('\\+\\*[+*]x'), '\\+\\*[+*]x');
    assert.equal(boundQuantifiers('(.+?)'), '(.{1,250}?)');
});

test('parsePattern reads version and confidence', () => {
    const p = parsePattern('jquery-([\\d.]+)\\.js\\;version:\\1\\;confidence:50')!;
    assert.equal(p.confidence, 50);
    assert.equal(p.version, '\\1');
    assert.equal(p.any, false);
    assert.equal(parsePattern('')!.any, true);
});

test('resolveVersion handles back-references and ternaries', () => {
    assert.equal(resolveVersion('\\1', /v([\d.]+)/.exec('v1.2.3')!), '1.2.3');
    assert.equal(resolveVersion('\\1?Next:', /^(next)?.*$/.exec('next-thing')!), 'Next');
    assert.equal(resolveVersion('\\1?Next:', /^(next)?.*$/.exec('other')!), '');
});

const mini = compile(
    {
        WordPress: { cats: [1], meta: { generator: '^WordPress(?: ([\\d.]+))?\\;version:\\1' }, implies: ['PHP'], website: 'https://wordpress.org' },
        PHP: { cats: [27], headers: { 'X-Powered-By': '^php/?([\\d.]+)?\\;version:\\1' } },
        WooCommerce: { cats: [6], requires: ['WordPress'], scriptSrc: ['woocommerce'] },
        Shopify: { cats: [6], cookies: { _shopify_y: '' }, excludes: ['WooCommerce'] },
        Weak: { cats: [1], html: ['weak-marker\\;confidence:30'] },
        DomOnly: { cats: [1], dom: { '#app[data-x]': { attributes: { 'data-x': 'v(\\d)\\;version:\\1' } } } },
        PropsOnly: { cats: [1], dom: { '#app': { properties: { foo: '' } } } },
        Gmail: { cats: [30], dns: { MX: ['aspmx\\.l\\.google\\.com'] } },
    },
    { '1': { name: 'CMS' }, '6': { name: 'Ecommerce' }, '27': { name: 'Programming languages' }, '30': { name: 'Webmail' } },
    'test',
);

function sig(html: string, headers: Record<string, string> = {}, cookies: string[] = [], dns: Record<string, string[]> = {}) {
    const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), [v]] as [string, string[]]));
    if (cookies.length) h.set('set-cookie', cookies);
    return buildSignals({ url: 'https://example.com/', headers: h, body: html, isHtml: true }, new Map(Object.entries(dns)), '');
}

test('meta, implies, version', () => {
    const r = detect(mini, sig('<meta name="generator" content="WordPress 6.4.2">'));
    const wp = r.technologies.find((t) => t.name === 'WordPress')!;
    assert.equal(wp.version, '6.4.2');
    assert.equal(wp.categories[0], 'CMS');
    assert.ok(r.technologies.find((t) => t.name === 'PHP')!.implied);
});

test('requires: WooCommerce only with WordPress', () => {
    const html = '<script src="/wp-content/plugins/woocommerce/x.js"></script>';
    assert.ok(!names(detect(mini, sig(html))).includes('WooCommerce'));
    const both = detect(mini, sig(`<meta name="generator" content="WordPress">${html}`));
    assert.ok(names(both).includes('WooCommerce'));
});

test('excludes, cookies, confidence, dom attributes, properties skipped, dns', () => {
    const html = '<meta name="generator" content="WordPress"><script src="woocommerce.js"></script><div id="app" data-x="v3">weak-marker</div>';
    const r = detect(mini, sig(html, { 'X-Powered-By': 'PHP/8.2.1' }, ['_shopify_y=abc; Path=/'], { MX: ['aspmx.l.google.com'] }));
    const n = names(r);
    assert.ok(n.includes('Shopify'));
    assert.ok(!n.includes('WooCommerce'));
    assert.equal(r.technologies.find((t) => t.name === 'Weak')!.confidence, 30);
    assert.equal(r.technologies.find((t) => t.name === 'DomOnly')!.version, '3');
    assert.equal(r.technologies.find((t) => t.name === 'PHP')!.version, '8.2.1');
    assert.ok(!n.includes('PropsOnly'));
    assert.ok(n.includes('Gmail'));
});

test('time budget marks partial', () => {
    let t = 0;
    const r = detect(db, sig('<p>x</p>'), { timeBudgetMs: 5, now: () => (t += 10) });
    assert.equal(r.partial, true);
});

test('real pages (recorded 2026-12-19, page text and inline scripts trimmed)', () => {
    assert.ok(['Next.js', 'Vercel', 'Cloudflare', 'React'].every((n) => names(detect(db, fixture('nodejs_org'))).includes(n)));
    assert.ok(['gunicorn', 'Python'].every((n) => names(detect(db, fixture('pypi_org'))).includes(n)));
    assert.ok(['SvelteKit', 'Svelte'].every((n) => names(detect(db, fixture('crates_io'))).includes(n)));
    assert.ok(['Ruby', 'Varnish'].every((n) => names(detect(db, fixture('rubygems_org'))).includes(n)));
});

test('cookies parse', () => {
    const c = parseCookies(['A=1; Path=/', 'b_x=two=2; HttpOnly', 'bad']);
    assert.equal(c.get('a'), '1');
    assert.equal(c.get('b_x'), 'two=2');
    assert.equal(c.size, 2);
});

test('normalizeUrl', () => {
    assert.equal(normalizeUrl('stripe.com', false).href, 'https://stripe.com/');
    assert.equal(normalizeUrl('https://www.notion.so/product?x=1#a', false).href, 'https://www.notion.so/');
    assert.equal(normalizeUrl('https://www.notion.so/product?x=1#a', true).href, 'https://www.notion.so/product?x=1');
    for (const bad of ['', 'ftp://x.com', 'localhost', 'http://127.0.0.1/', 'http://10.1.2.3', 'http://[::1]/', 'http://foo.internal']) {
        assert.throws(() => normalizeUrl(bad, false), InvalidUrlError, bad);
    }
    assert.ok(isPrivateHost('192.168.0.1'));
    assert.ok(!isPrivateHost('8.8.8.8'));
});

test('robots', () => {
    const txt = 'User-agent: *\nDisallow: /private\n\nUser-agent: tech-stack-actor\nDisallow: /\n';
    assert.equal(isAllowed(txt, '/', 'tech-stack-actor'), false);
    assert.equal(isAllowed('User-agent: *\nDisallow: /private', '/', 'tech-stack-actor'), true);
    assert.equal(isAllowed('User-agent: *\nDisallow: /', '/', 'tech-stack-actor'), false);
});

test('looksBlocked', () => {
    assert.ok(looksBlocked(403, new Map(), ''));
    assert.ok(looksBlocked(200, new Map([['cf-mitigated', ['challenge']]]), ''));
    assert.ok(looksBlocked(200, new Map(), '<title>Just a moment...</title>'));
    assert.ok(!looksBlocked(200, new Map(), '<title>Home</title>'));
});

test('diff and state keys', () => {
    const a = diffTechnologies(null, ['React', 'Next.js']);
    assert.deepEqual(a.added, ['Next.js', 'React']);
    const b = diffTechnologies(a.next, ['React', 'Vercel']);
    assert.deepEqual(b.added, ['Vercel']);
    assert.deepEqual(b.removed, ['Next.js']);
    assert.equal(stateKey('www.Example.com', '/a b'), 'www.example.com_a_b');
});

test('input', () => {
    assert.throws(() => normalizeInput({}), InputError);
    assert.throws(() => normalizeInput({ urls: ['a.com'], watchlistName: 'bad name' }), InputError);
    const i = normalizeInput({ urls: ['a.com', 'a.com', ' b.com ', { url: 'c.com' }], categories: ['CMS'] });
    assert.deepEqual(i.urls, ['a.com', 'b.com', 'c.com']);
    assert.deepEqual(i.categories, ['cms']);
    assert.equal(i.minConfidence, 50);
    assert.equal(normalizeInput({ urls: ['a.com'], minConfidence: 0 }).minConfidence, 0);
});

test('summarize finds email provider from raw MX', () => {
    assert.equal(summarize([], ['mx1.zoho.com.']).emailProvider, 'Zoho Mail');
});

// ---- processSite with a fake network ----

function fakeFetch(routes: Record<string, { status?: number; headers?: Record<string, string>; body?: string } | 'fail'>): typeof fetch {
    return (async (input: string | URL) => {
        const url = String(input);
        const r = routes[url];
        if (r === 'fail') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED', message: 'refused' } });
        if (!r) return new Response('not found', { status: 404 });
        return new Response(r.body ?? '', { status: r.status ?? 200, headers: { 'content-type': 'text/html', ...(r.headers ?? {}) } });
    }) as typeof fetch;
}

const noDns = {
    resolveMx: async () => [{ exchange: 'aspmx.l.google.com', priority: 1 }],
    resolveTxt: async () => [],
    resolveNs: async () => [],
    resolveSoa: async () => { throw new Error('none'); },
    resolveCname: async () => [],
} as never;
const publicLookup = (async () => [{ address: '93.184.216.34', family: 4 }]) as never;

function platform(routes: Parameters<typeof fakeFetch>[0], opts: { budget?: number } = {}) {
    const charged: SiteRow[] = [];
    const free: SiteRow[] = [];
    const states = new Map<string, unknown>();
    let chargeOnly = 0;
    let budget = opts.budget ?? Infinity;
    const p: Platform = {
        getState: async (k) => (states.get(k) as never) ?? null,
        setState: async (k, v) => void states.set(k, v),
        pushCharged: async (r) => (budget-- > 0 ? (charged.push(structuredClone(r)), true) : false),
        chargeOnly: async () => (budget-- > 0 ? (chargeOnly++, true) : false),
        pushFree: async (r) => void free.push(structuredClone(r)),
        deps: { fetchImpl: fakeFetch(routes), resolver: noDns, lookup: publicLookup, now: () => new Date('2026-12-19T00:00:00Z') },
    };
    return { p, charged, free, states, chargeOnlyCount: () => chargeOnly };
}

const WP = '<html><head><meta name="generator" content="WordPress 6.4"></head><body>hi</body></html>';

test('process: ok site is charged, with redirect and email provider', async () => {
    clearRobotsCache();
    const { p, charged, free } = platform({
        'https://a.test/': { status: 301, headers: { location: 'https://www.a.test/' } },
        'https://www.a.test/': { body: WP, headers: { 'x-powered-by': 'PHP/8.1' } },
    });
    const out = await processSite('a.test', normalizeInput({ urls: ['a.test'] }), db, p);
    assert.equal(out.status, 'ok');
    assert.equal(charged.length, 1);
    assert.equal(free.length, 0);
    const row = charged[0]!;
    assert.equal(row.finalUrl, 'https://www.a.test/');
    assert.ok(names(row).includes('WordPress'));
    assert.equal(row.emailProvider, 'Google Workspace');
    assert.ok(row.categoriesSummary['CMS']?.includes('WordPress'));
});

test('process: robots disallow, blocked, unreachable and robots 5xx are free', async () => {
    clearRobotsCache();
    const { p, charged, free } = platform({
        'https://r.test/robots.txt': { body: 'User-agent: *\nDisallow: /', headers: { 'content-type': 'text/plain' } },
        'https://b.test/': { status: 403, headers: { server: 'cloudflare', 'cf-ray': 'abc' }, body: '<title>Just a moment</title>' },
        'https://u.test/': 'fail',
        'https://e.test/robots.txt': { status: 503 },
    });
    const input = normalizeInput({ urls: ['r.test', 'b.test', 'u.test', 'e.test'] });
    const statuses = [];
    for (const u of input.urls) statuses.push((await processSite(u, input, db, p)).status);
    assert.deepEqual(statuses, ['robots_disallowed', 'blocked', 'unreachable', 'error']);
    assert.equal(charged.length, 0);
    assert.equal(free.length, 4);
    assert.ok(names(free[1]!).includes('Cloudflare'), 'header-only detection on blocked page');
});

test('process: diff mode emits changes and keeps state on failure', async () => {
    clearRobotsCache();
    const routes: Parameters<typeof fakeFetch>[0] = { 'https://d.test/': { body: WP } };
    const env = platform(routes);
    const input = normalizeInput({ urls: ['d.test'], mode: 'diff', onlyChanged: true });
    await processSite('d.test', input, db, env.p);
    assert.equal(env.charged[0]!.changeType, 'new');
    // unchanged → charged, no row
    await processSite('d.test', input, db, env.p);
    assert.equal(env.charged.length, 1);
    assert.equal(env.chargeOnlyCount(), 1);
    // failure → state untouched
    const before = JSON.stringify([...env.states]);
    routes['https://d.test/'] = 'fail';
    await processSite('d.test', input, db, env.p);
    assert.equal(JSON.stringify([...env.states]), before);
    // change
    routes['https://d.test/'] = { body: '<html><body>plain</body></html>', headers: { server: 'nginx' } };
    await processSite('d.test', input, db, env.p);
    const last = env.charged.at(-1)!;
    assert.equal(last.changeType, 'changed');
    assert.ok(last.removed!.includes('WordPress'));
    assert.ok(last.added!.includes('Nginx'));
});

test('process: spending limit stops and leaves state unchanged', async () => {
    clearRobotsCache();
    const env = platform({ 'https://s.test/': { body: WP } }, { budget: 0 });
    const out = await processSite('s.test', normalizeInput({ urls: ['s.test'], mode: 'diff' }), db, env.p);
    assert.equal(out.budgetExhausted, true);
    assert.equal(env.states.size, 0);
    // A site the user did not get is not counted as analysed.
    assert.equal(out.status, 'skipped');
    assert.equal((await processSite('s.test', normalizeInput({ urls: ['s.test'] }), db, env.p)).status, 'skipped');
});

test('process: private address refused', async () => {
    clearRobotsCache();
    const env = platform({});
    env.p.deps!.lookup = (async () => [{ address: '10.0.0.5', family: 4 }]) as never;
    const out = await processSite('intra.example.com', normalizeInput({ urls: ['x.com'] }), db, env.p);
    assert.equal(out.status, 'error');
    assert.match(env.free[0]!.errorMessage!, /private/);
});

import { requiredLiteral, selectorLiterals } from '../src/fingerprints.ts';
import { LiteralSet } from '../src/aho.ts';

test('requiredLiteral is conservative', () => {
    assert.equal(requiredLiteral('wp-content/plugins'), 'wp-content/plugins');
    assert.equal(requiredLiteral('jquery(?:\\.min)?\\.js'), 'jquery');
    assert.equal(requiredLiteral('abcd?ef'), 'abc');
    assert.equal(requiredLiteral('foo|barbaz'), null);
    assert.equal(requiredLiteral('(?:a|b)longword'), 'longword');
    assert.equal(requiredLiteral('cdn\\.shopify\\.com'), 'cdn.shopify.com');
    assert.equal(requiredLiteral('ab'), null);
    assert.equal(requiredLiteral('x[abc]+yyyy'), 'yyyy');
});

test('selectorLiterals', () => {
    assert.deepEqual(selectorLiterals("link[href*='/wp-content/']"), ['href', '/wp-content/']);
    assert.deepEqual(selectorLiterals('#app.main'), ['app', 'main']);
    assert.deepEqual(selectorLiterals('a, b'), []);
});

test('LiteralSet finds overlapping literals', () => {
    const s = new LiteralSet(['he', 'she', 'his', 'hers']);
    assert.deepEqual([...s.present('ushers')].sort(), ['he', 'hers', 'she']);
});

test('prefilter does not change results on recorded pages', () => {
    for (const f of ['nodejs_org', 'pypi_org', 'crates_io', 'rubygems_org']) {
        const sg = fixture(f);
        const fast = names(detect(db, sg)).sort();
        const slowDb = { ...db, scanners: {} as never, technologies: db.technologies.map((t) => ({ ...t, dom: t.dom.map((d) => ({ ...d, literals: [] })), ...Object.fromEntries((['url','html','text','css','scriptSrc','scripts','robots'] as const).map((k) => [k, t[k].map((p) => ({ ...p, literal: null }))])) })) };
        const slow = names(detect(slowDb as never, fixture(f))).sort();
        assert.deepEqual(fast, slow, f);
    }
});

test('Apple Pay verification TXT is not iCloud Mail; email provider only from MX', () => {
    const r = detect(db, sig('<p>x</p>', {}, [], { TXT: ['apple-domain-verification=abc'], MX: [] }));
    assert.ok(!names(r).includes('Apple iCloud Mail'));
    const r2 = detect(db, sig('<p>x</p>', {}, [], { TXT: ['apple-domain=abc'] }));
    assert.ok(names(r2).includes('Apple iCloud Mail'));
    assert.equal(summarize(r2.technologies, []).emailProvider, null);
});

test('process: body that times out mid-stream is still analysed', async () => {
    clearRobotsCache();
    const slowFetch = (async (input: string | URL) => {
        const url = String(input);
        if (url.endsWith('/robots.txt')) return new Response('', { status: 404 });
        const stream = new ReadableStream<Uint8Array>({
            start(c) {
                c.enqueue(new TextEncoder().encode(WP));
                setTimeout(() => c.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), 10);
            },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/html' } });
    }) as typeof fetch;
    const env = platform({});
    env.p.deps!.fetchImpl = slowFetch;
    const out = await processSite('slow.test', normalizeInput({ urls: ['slow.test'] }), db, env.p);
    assert.equal(out.status, 'ok');
    assert.ok(names(env.charged[0]!).includes('WordPress'));
});

test('Next.js is found from HTML alone (no x-powered-by)', () => {
    for (const html of [
        '<script src="/_next/static/chunks/main-abc.js"></script>',
        '<script>self.__next_f.push([1,"x"])</script>',
        '<script id="__NEXT_DATA__" type="application/json">{}</script>',
    ]) {
        assert.ok(names(detect(db, sig(html))).includes('Next.js'), html);
    }
});
