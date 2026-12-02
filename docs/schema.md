# crawl.json schema (version 1)

`crawl.json` is the full, machine-readable result of a crawl. It is plain JSON (no dates/maps/bigints),
and the authoritative TypeScript definition is `CrawlResult` in [`src/types.ts`](../src/types.ts).
Every consumer (reports, diff, MCP) must check `schemaVersion` first; breaking changes bump it.

```jsonc
{
  "schemaVersion": 1,
  "tool": { "name": "crawlscope", "version": "0.1.0" },
  "id": "example.com-20260101120000-ab12",
  "seed": "https://example.com/",
  "startedAt": "ISO-8601", "finishedAt": "ISO-8601", "durationMs": 1234,
  "status": "complete",          // or "partial" (interrupted)
  "truncated": false,            // true when --max-pages stopped the crawl early
  "options": { /* CrawlOptions without outDir */ },
  "summary": { /* CrawlSummary: counts by severity/check, status codes, health score, thirdPartyScripts ... */ },
  "pages": [ /* PageRecord */ ],
  "links": [ /* LinkRecord */ ],
  "issues": [ /* Issue */ ],
  "checks": [ /* CheckMeta: id, severity, category, title, description, howToFix */ ],
  "robots": { /* RobotsInfo for the start origin */ },
  "sitemaps": [ /* SitemapFile */ ], "sitemapUrls": [ /* SitemapUrl */ ],
  "aiReadiness": { /* AiReadiness: score, components, bots, llmsTxt, llmsFullTxt, stats */ },
  "externalLinks": [ /* ExternalLinkResult (only with --external-check) */ ],
  "site": { /* SiteProbes: soft-404 probe, http->https, favicon, HSTS, TLS key exchange */ }
}
```

## Conventions

* **URLs** are normalised (see `normalizeUrl`): lowercase host, no fragment, no default port, `/` for an empty path.
  `PageRecord.url` is the key used everywhere (`LinkRecord.from/to`, `Issue.url`, hreflang/canonical targets).
* **`PageRecord.status`**: HTTP status; `0` means not fetched (blocked by robots, see `blockedByRobots`) or failed (see `fetchError`).
* **Redirects** are not followed inline. A 3xx page records `redirectTo`; the target is crawled as its own page, and a
  `LinkRecord` with `type: "redirect"` connects them. Chains/loops are derived from these records.
* **`depth`** is the shortest click distance from the start page over internal links (`null` = unreachable, e.g. sitemap-only).
* **`indexable`** is true for a 200 HTML page without noindex whose canonical is absent or self-referencing.
* **Issues** are `{ checkId, severity, category, url, message, details? }`; look up the check's wording in `checks[]`.
  `severity` is `error` | `warning` | `notice` | `info`. `info` (added with `tls-pq-key-exchange`) is purely informational: weight 0 in the
  health score, ignored by `--fail-on`, not counted in the report's per-page issue columns. `summary.bySeverity.info` is absent in older crawls.
  Link-level issues (e.g. `broken-internal-link`) are reported on the *source* page, with the target in `details`.
* **AI readiness** mixes hard checks and heuristics; `aiReadiness.disclaimer` says so and consumers should repeat it.

## Third-party scripts and CSP

Added in 0.2 as optional fields (absent in older crawls; checks skip them, no schema bump).

* `PageRecord.scripts[]`: one entry per distinct `<script src>` (http/https only, max 300): `{ url, host, thirdParty, sri, crossorigin }`.
  `thirdParty` compares registrable domains (small built-in multi-part suffix list, not the full PSL) against the start URL, so subdomains are first-party.
  `sri` is true for a non-empty `integrity` attribute; `crossorigin` is the attribute value (`""` if bare) or `null`.
* `PageRecord.csp`: `{ enforced, reportOnly, source }`. `enforced` = `Content-Security-Policy` header or `<meta http-equiv>`;
  `reportOnly` = `Content-Security-Policy-Report-Only` header; `source` = `header` | `meta` | `both` | `null`. Both headers are also kept in `headers`.
* `summary.thirdPartyScripts`: `{ pagesScanned, hosts[], totalScripts, thirdPartyScripts, thirdPartyWithSri, pagesWithThirdParty, csp: { enforced, reportOnly, none } }`.
  Each host: `{ host, category, dynamic, pages, scripts, withSri, sriCoverage, exampleScripts, examplePages, insecure }`.
  `category` comes from a built-in list (`experimentation`, `tag-manager`, `analytics`, `advertising`, `consent`, `cdn`, `social`, `support-chat`, `monitoring`, `payments`, `video`) or is `null`;
  `dynamic` marks snippets whose content changes server-side, where SRI is impractical.
* Checks: `third-party-script-no-sri`, `insecure-script`, `csp-missing`, `csp-report-only` (category `security`).

## Server version disclosure

`server-version-disclosure` (category `security`, severity `warning`) uses `PageRecord.headers`; `x-aspnet-version` and `x-aspnetmvc-version` are now kept alongside `server` and `x-powered-by`.
One issue per host: `details` = `{ host, headers: { <header>: [values] }, versions: [tokens], pages, examplePages }`.

## Render-resource budget

Added as an optional field (absent for non-HTML pages and older crawls; no schema bump).

* `PageRecord.renderResources`: `{ count, srcsetCandidates, lateScripts, lateScriptUrls: [{ url, position }] }`.
  `count` = distinct http(s) subresource URLs in the HTML (fragment stripped; `data:`/`blob:` ignored), in document order;
  a lower bound, since JS-initiated requests are invisible statically. `lateScripts` counts script URLs (`<script src>`, `modulepreload`,
  `preload as=script`) first seen at position > 249; `lateScriptUrls` keeps the first 20 with their 1-based position.
* `pages.csv` column `render_resources`; report data column `pages.res` (`-1` = unknown).
* Checks (category `indexability`): `render-resources-near-limit` (warning, 200–249), `render-resources-over-limit` (error, > 249),
  `render-script-beyond-limit` (error). The 249 limit is empirical (independent tests, November 2026), not documented by Google.

## WebRTC exfiltration heuristic

Added as an optional field (absent when the page has no inline WebRTC script, for non-HTML pages and older crawls; no schema bump).

* `PageRecord.webrtc[]`: one entry per inline JavaScript `<script>` (no `src`; JSON-LD, templates etc. skipped) that uses `RTCPeerConnection` or `createDataChannel`:
  `{ script, dataChannel, cardFields, iceHosts, unknownIceHosts, suspicious }`. `script` is the 1-based index among inline JS scripts;
  `cardFields` are labels (`cc-*`, `card number`, `cvv/cvc`, `security code`, `password input`); `unknownIceHosts` are `stun:`/`turn:` hosts that are not
  well-known providers or on the site's registrable domain (IP literals included); `suspicious` = WebRTC plus card fields or unknown ICE hosts.
  Only text already in the HTML is inspected; external script bodies are never fetched.
* Check: `webrtc-exfil-suspected` (category `security`, severity `warning`), one issue per page with suspicious scripts; `details` = `{ scripts: [signal, …] }` (max 5).

## TLS post-quantum key exchange

Added as an optional field (absent for `http://` starts, `--no-tls-probe` / `CRAWLSCOPE_NO_TLS_PROBE=1` and older crawls; no schema bump).

* `site.tlsKeyExchange`: `{ host, port, offered, status, group, pq, protocol, error }` from one TLS handshake to the start host (after any
  start-URL redirect) offering `X25519MLKEM768:X25519:P-256:P-384`, timeout 5 s. `status` is `ok` | `unsupported-runtime` (Node/OpenSSL cannot
  offer ML-KEM; needs OpenSSL 3.5+) | `error` | `timeout`. `group` is the negotiated group as reported by OpenSSL (e.g. `X25519MLKEM768`,
  `X25519`, `prime256v1`); `pq` is true for hybrid ML-KEM groups, null when unknown.
* Check: `tls-pq-key-exchange` (category `security`, severity `info`), one issue on the start URL whenever the probe ran, including unknown
  results; the message states the negotiated group; `details` = the probe record.
* Library use: `crawl(options, { tlsProbe })` accepts an injected probe function `(host, port, timeoutMs) => Promise<TlsKeyExchangeProbe>`.

## Companion files in a crawl directory

| File | Purpose |
| --- | --- |
| `crawl.json` | the full result above |
| `pages.csv`, `issues.csv`, `links.csv` | spreadsheet exports (formula-injection safe) |
| `report.html` | self-contained HTML report (see below) |
| `state.jsonl` | one `{page, links}` JSON object per line; powers `--resume` and conditional re-crawls |

`--resume` semantics: if the previous `crawl.json` is `complete` and not `truncated`, pages are revalidated with
`If-None-Match`/`If-Modified-Since` (a 304 reuses stored data, `reusedFromCache: true`). Otherwise the stored pages are
reused without network access and the crawl continues from the frontier.

## Report data and diff payloads

`report.html` embeds a compact, columnar projection of `crawl.json` (`ReportData` in [`src/report/data.ts`](../src/report/data.ts)) in a
`<script id="cs-data" type="application/json">` element: URL/string tables plus parallel arrays per page column, issues as
`{c, u, m}` columns, links as `[from, to, anchor, flags]` quads (capped at 400k, flagged by `linksTruncated`), and per-page detail
as JSON strings parsed lazily when the drawer opens. It is an internal format and may change; `crawl.json` is the stable contract.

`crawlscope diff --json` prints a `CrawlDiff` (`src/diff.ts`, `schemaVersion: 1`): `a`/`b` crawl refs, `pages.{added,removed,changed,unchanged}`,
`issues.{added,resolved,persisting}`, `byCheck[]`, `deltas`, `fieldCounts` and `totals`. Page lists are truncated to `limit` (5000) entries;
`totals` always has the true counts. Pages match on path when the URL is on the crawl's own origin, otherwise on the full URL.
Issues match on check id + page, exact message first; a same-check, same-page issue whose message changed counts as persisting.

## Progress hooks

`crawl(options, hooks)` accepts `onProgress({crawled, queued, url, status, errors, active, responseTimeMs, depth, elapsedMs})`,
`onPhase('starting'|'robots'|'sitemaps'|'crawling'|'probes'|'external'|'analyzing'|'done')`, `onLog` and an `AbortSignal`.
All hooks are optional and the extra `onProgress` fields are additive.
