# Tech Stack Detector & Change Monitor: Technographics by Domain

Get **technographics** (the tools a website runs) for a list of domains. Run it on a schedule and it tells you **which tools each site added or removed since the last run**: CMS, ecommerce platform, analytics and ad tags, JavaScript frameworks, CDN, hosting, email provider and more.

- **What you give it:** domains or URLs, such as `stripe.com`.
- **What you get:** one row per website with its technologies, plus `added` and `removed` lists in monitor mode. Every match shows its **evidence**: the header, script, meta tag, page element or DNS record that matched.
- **What it costs:** $2 per 1,000 websites checked. Blocked, unreachable and invalid sites are free.

You can also use it once, without monitoring, as a website technology lookup.

## When to choose this Actor

- **You track the same accounts over time** and want to know when one switches tools, not only what it runs today.
- **You want to check the result yourself.** Evidence is included for every technology, and the [source code](https://github.com/upaldus/tech-stack-actor) and the 7,000+ fingerprints are open.
- **You want polite crawling.** It follows robots.txt and makes one page request per site.

It does not open a browser. Tools that load only through JavaScript, for example tags inside Google Tag Manager, can be missed. If you need those, choose an Actor that renders pages.

## What you can use it for

- **Lead lists:** find which prospects run Shopify, HubSpot, Salesforce, Intercom or a competitor's product.
- **Sales triggers:** monitor a list of accounts and get notified when one switches analytics, chat or marketing tools.
- **Competitor research:** see the stack of competitors and how it changes over time.
- **Agency audits:** check which CMS, plugins and tracking tags client sites use.

## Input

| Field | What it does |
|---|---|
| `urls` | Domains or URLs, one per line (`stripe.com`, `https://www.notion.so`). The homepage is checked. |
| `mode` | `all` = full stack of every site. `diff` = monitor: also returns `added` / `removed` versus the previous run of the same watchlist. |
| `watchlistName` | Separate history per name (monitor mode). |
| `onlyChanged` | Monitor mode: leave out sites with no change. |
| `categories` | Return only some categories, e.g. `CMS`, `Ecommerce`, `Analytics`. |
| `minConfidence` | Hide weak matches (default 50). |
| `includeEvidence` | Show why each technology was detected (default on). |
| `includeDns` | Detect the email provider and DNS-based tools from MX/TXT/NS records (default on). |
| `checkGivenPath` | Check the exact page you entered instead of the homepage. |

## Output

One row per website:

```json
{
  "input": "nodejs.org",
  "finalUrl": "https://nodejs.org/en",
  "status": "ok",
  "changeType": null,
  "technologyCount": 10,
  "emailProvider": "Google Workspace",
  "categoriesSummary": { "JavaScript frameworks": ["Next.js", "React"], "CDN": ["Cloudflare"], "PaaS": ["Vercel"] },
  "technologies": [
    {
      "name": "Next.js",
      "categories": ["JavaScript frameworks", "Web frameworks", "Static site generator"],
      "version": null,
      "confidence": 100,
      "evidence": [{ "type": "headers", "key": "x-powered-by", "value": "Next.js" }],
      "website": "https://nextjs.org",
      "cpe": "cpe:2.3:a:vercel:next.js:*:*:*:*:*:*:*:*"
    }
  ],
  "added": null,
  "removed": null,
  "fingerprintsVersion": "enthec/webappanalyzer@b9c6f52d6dbf",
  "checkedAt": "2026-12-19T12:00:00.000Z"
}
```

`status` is one of `ok`, `blocked` (bot protection or HTTP 401/403/429/503), `robots_disallowed`, `unreachable` or `error`. In monitor mode `changeType` is `new`, `changed` or `unchanged`.

## Pricing

- **$2 per 1,000 websites** analysed successfully (`site-analyzed` event).
- **Failed sites are free:** blocked, unreachable, robots.txt-disallowed and invalid inputs cost nothing.
- In monitor mode every successfully checked site is charged once, including unchanged ones you chose to hide.

## How it works and its limits

- One request for `robots.txt` and one for the homepage (plus redirects) per site, and a few DNS lookups. No browser, no proxy.
- Detection uses response headers, cookies, meta tags, script URLs, inline scripts, HTML, CSS selectors and DNS records. Technologies that can only be seen by running the page's JavaScript are not detected (about 900 of the 7,700 fingerprints).
- **Respectful by design:** it follows each site's `robots.txt` (user agent `tech-stack-actor`), never logs in, and never tries to get past bot protection. Blocked sites are reported as `blocked` with whatever the response headers already show.
- Only the detected technologies are returned. Page content is not stored or returned.
- You are responsible for using the results lawfully.

## Fingerprints and license

The fingerprints come from the open-source [enthec/webappanalyzer](https://github.com/enthec/webappanalyzer) project (GPL-3.0) and are updated regularly. This Actor is free software under the **GPL-3.0** as well. Source code: https://github.com/upaldus/tech-stack-actor. Technology names are trademarks of their owners; this Actor is not affiliated with Wappalyzer or any listed vendor.
