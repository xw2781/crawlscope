import { describe, expect, it } from 'vitest';
import { extractHtml } from '../../src/extract.js';
import { getCheck } from '../../src/checks/index.js';
import { pagesCsv } from '../../src/output.js';
import { buildReportData } from '../../src/report/data.js';
import { RENDER_RESOURCE_LIMIT } from '../../src/render-resources.js';
import { ctx, page } from '../helpers/factory.js';
import type { CrawlResult, PageRecord } from '../../src/types.js';

const URL_ = 'https://example.test/p';

/** Fixture page with `n` distinct images, optionally followed by script tags at the end of the body. */
function fixture(n: number, tailScripts: string[] = []): string {
  const imgs = Array.from({ length: n }, (_, i) => `<img src="/img/${i}.png" alt="">`).join('\n');
  return `<!doctype html><html><head><title>t</title></head><body><main>${imgs}</main>${tailScripts.map((s) => `<script src="${s}"></script>`).join('')}</body></html>`;
}

const count = (html: string) => extractHtml(html, URL_).renderResources;
const withHtml = (path: string, html: string, patch: Partial<PageRecord> = {}) => page(path, { renderResources: extractHtml(html, 'https://example.test' + path).renderResources, ...patch });
const run = (id: string, pages: PageRecord[]) => getCheck(id)!.run(ctx(pages));

describe('render resource counting', () => {
  it('counts distinct subresources of every kind in document order', () => {
    const html = `<!doctype html><html><head>
      <link rel="stylesheet" href="/a.css"><link rel="preload" href="/font.woff2" as="font"><link rel="modulepreload" href="/m.js">
      <link rel="icon" href="/favicon.svg"><link rel="canonical" href="/p"><link rel="alternate" hreflang="de" href="/de">
      <style>body{background:url('/bg.png')} @import "/more.css";</style>
      <script src="/app.js"></script><script>inline()</script>
    </head><body>
      <img src="/a.png" srcset="/a-1x.png 1x, /a-2x.png 2x"><img srcset="/only-srcset.png 1x, /only-2x.png 2x"><img src="/a.png">
      <picture><source srcset="/p.webp" type="image/webp"><img src="/p.jpg"></picture>
      <video poster="/poster.jpg" src="/v.mp4"><source src="/v.webm"></video><audio src="/s.mp3"></audio>
      <iframe src="https://www.youtube.com/embed/x"></iframe>
      <div style="background-image:url(/inline.png)"></div>
      <img src="data:image/png;base64,AAAA"><img src="/sprite.svg#a"><img src="/sprite.svg#b">
      <a href="/next">not a resource</a>
      <script src="/m.js"></script>
    </body></html>`;
    const r = count(html);
    // a.css font m.js favicon bg.png more.css app.js a.png only-srcset.png p.jpg poster v.mp4 v.webm s.mp3 iframe inline.png sprite.svg
    expect(r.count).toBe(17);
    expect(r.srcsetCandidates).toBe(5);
    expect(r.lateScripts).toBe(0);
  });

  it.each([[150, 150], [210, 210], [260, 260]])('counts a %i-image fixture', (n, expected) => {
    expect(count(fixture(n)).count).toBe(expected);
  });

  it('records scripts first discovered after resource #249', () => {
    const r = count(fixture(260, ['/late.js', '/late2.js']));
    expect(r.count).toBe(262);
    expect(r.lateScripts).toBe(2);
    expect(r.lateScriptUrls[0]).toEqual({ url: 'https://example.test/late.js', position: 261 });
  });

  it('does not flag a late script tag that was already modulepreloaded in the head', () => {
    const html = fixture(260, ['/chunk.js']).replace('<title>t</title>', '<title>t</title><link rel="modulepreload" href="/chunk.js">');
    const r = count(html);
    expect(r.count).toBe(261);
    expect(r.lateScripts).toBe(0);
  });

  it('flags a script exactly at position 250 but not 249', () => {
    expect(count(fixture(248, ['/s.js'])).lateScripts).toBe(0); // position 249
    expect(count(fixture(249, ['/s.js'])).lateScripts).toBe(1); // position 250
  });
});

describe('render resource checks', () => {
  const p150 = withHtml('/p150', fixture(150));
  const p210 = withHtml('/p210', fixture(210));
  const p249 = withHtml('/p249', fixture(RENDER_RESOURCE_LIMIT));
  const p260 = withHtml('/p260', fixture(260));
  const pLate = withHtml('/late', fixture(255, ['/bundle.js']));
  const pages = [p150, p210, p249, p260, pLate];

  it('warns when approaching the limit (200-249)', () => {
    const f = run('render-resources-near-limit', pages);
    expect(f.map((x) => x.url)).toEqual(['https://example.test/p210', 'https://example.test/p249']);
    expect(f[0].message).toMatch(/approaching Googlebot's ~249 resource render limit/);
    expect(f[0].details).toMatchObject({ count: 210, limit: 249 });
  });

  it('errors when over the limit', () => {
    const f = run('render-resources-over-limit', pages);
    expect(f.map((x) => x.url)).toEqual(['https://example.test/p260', 'https://example.test/late']);
    expect(f[0].message).toMatch(/exceeds Googlebot's ~249 resource render limit; 11 are likely never requested/);
    expect(getCheck('render-resources-over-limit')!.severity).toBe('error');
  });

  it('errors for scripts after #249', () => {
    const f = run('render-script-beyond-limit', pages);
    expect(f).toHaveLength(1);
    expect(f[0].url).toBe('https://example.test/late');
    expect(f[0].message).toContain('https://example.test/bundle.js (#256)');
  });

  it('describes the limit as empirical and the count as a lower bound', () => {
    for (const id of ['render-resources-near-limit', 'render-resources-over-limit', 'render-script-beyond-limit']) {
      const c = getCheck(id)!;
      expect(c.description).toMatch(/not documented by Google/);
      expect(c.description).toMatch(/lower bound/);
      expect(c.howToFix).toMatch(/modulepreload/);
    }
  });

  it('skips pages without data (non-HTML, older crawls) and non-indexable pages', () => {
    const old = page('/old');
    const noindex = withHtml('/ni', fixture(300), { indexable: false, noindex: true });
    for (const id of ['render-resources-near-limit', 'render-resources-over-limit', 'render-script-beyond-limit']) expect(run(id, [old, noindex])).toEqual([]);
  });

  it('exports the count in pages.csv and the report data', () => {
    const plain = { metaDescription: 'plain' }; // keep rows free of quoted commas so a naive split works
    const csv = pagesCsv([{ ...p210, ...plain }, page('/old', plain)]).split('\r\n');
    const head = csv[0].split(',');
    const col = head.indexOf('render_resources');
    expect(col).toBeGreaterThan(0);
    expect(csv[1].split(',')[col]).toBe('210');
    expect(csv[2].split(',')[col]).toBe('');
  });
});

describe('report data', () => {
  it('carries a per-page res column (-1 when unknown)', () => {
    const pages = [withHtml('/p210', fixture(210)), page('/x')];
    const r = {
      schemaVersion: 1, tool: { name: 'crawlscope', version: '0.0.0' }, id: 'x', seed: 'https://example.test/', startedAt: '', finishedAt: '', durationMs: 0, status: 'complete', truncated: false,
      options: { url: 'https://example.test/' }, summary: { internalLinks: 0, externalLinks: 0, htmlPages: 2 }, pages, links: [], issues: [], checks: [],
      robots: { present: false, status: null, mode: 'allow-all', raw: null, parsed: null }, sitemaps: [], sitemapUrls: [], aiReadiness: null, externalLinks: [], site: {},
    } as unknown as CrawlResult;
    expect(buildReportData(r).pages.res).toEqual([210, -1]);
  });
});
