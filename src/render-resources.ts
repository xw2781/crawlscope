import type { CheerioAPI } from 'cheerio';
import type { PageRenderResources } from './types.js';

/**
 * Googlebot render-resource budget.
 *
 * Empirical, not documented by Google: tests published in November 2026
 * (fullstackoptimization.com, "Googlebot 249-file rendering limit") observed that Google's renderer
 * requests at most 249 subresources per page render (the HTML document itself not counted).
 * Resources discovered after that are never requested, while Search Console still reports success.
 */
export const RENDER_RESOURCE_LIMIT = 249;
/** warn from this many statically discoverable resources */
export const RENDER_RESOURCE_WARN = 200;
const MAX_LATE_SCRIPTS = 20;

const LINK_RELS = new Set(['stylesheet', 'preload', 'modulepreload', 'icon']);
const CSS_URL = /url\(\s*(['"]?)([^'")]+?)\1\s*\)|@import\s+(['"])([^'"]+)\3/gi;

function cssUrls(css: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(CSS_URL)) out.push((m[2] ?? m[4] ?? '').trim());
  return out;
}

const firstSrcsetCandidate = (srcset: string): string | undefined => srcset.split(',').map((s) => s.trim().split(/\s+/)[0]).find(Boolean);

/**
 * Count distinct subresource URLs that are discoverable in the static HTML, in document order.
 * This is a lower bound for what the renderer loads: resources fetched by JavaScript (chunks, API calls),
 * CSS-referenced fonts/images in external stylesheets and nested iframe documents are not counted.
 */
export function countRenderResources($: CheerioAPI, base: string): PageRenderResources {
  const seen = new Set<string>();
  const late: { url: string; position: number }[] = [];
  let lateScripts = 0;
  let srcsetCandidates = 0;

  const add = (raw: string | undefined, isScript = false): void => {
    if (!raw) return;
    const v = raw.trim();
    if (!v || /^(data|blob|javascript|about|mailto):/i.test(v) || v.startsWith('#')) return;
    let u: URL;
    try { u = new URL(v, base); } catch { return; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
    u.hash = '';
    const key = u.href;
    if (seen.has(key)) return;
    seen.add(key);
    if (isScript && seen.size > RENDER_RESOURCE_LIMIT) {
      lateScripts++;
      if (late.length < MAX_LATE_SCRIPTS) late.push({ url: key, position: seen.size });
    }
  };

  $('*').each((_, node) => {
    const el = $(node);
    const tag = (node as { tagName?: string }).tagName?.toLowerCase();
    switch (tag) {
      case 'link': {
        const rels = (el.attr('rel') ?? '').toLowerCase().split(/\s+/);
        if (rels.some((r) => LINK_RELS.has(r))) add(el.attr('href'), rels.includes('modulepreload') || (rels.includes('preload') && (el.attr('as') ?? '').toLowerCase() === 'script'));
        break;
      }
      case 'script':
        add(el.attr('src'), true);
        break;
      case 'img': {
        const srcset = el.attr('srcset');
        if (srcset) srcsetCandidates += srcset.split(',').filter((s) => s.trim()).length;
        // a browser fetches one image per <img>; count src, or the first srcset candidate when there is no src
        add(el.attr('src') || (srcset ? firstSrcsetCandidate(srcset) : undefined));
        break;
      }
      case 'source': {
        const srcset = el.attr('srcset');
        if (srcset) srcsetCandidates += srcset.split(',').filter((s) => s.trim()).length;
        add(el.attr('src')); // <picture><source srcset> is an alternative to the <img>, not an extra fetch
        break;
      }
      case 'video':
        add(el.attr('poster'));
        add(el.attr('src'));
        break;
      case 'audio': case 'iframe': case 'frame': case 'embed': case 'track':
        add(el.attr('src'));
        break;
      case 'style':
        for (const u of cssUrls(el.text())) add(u);
        break;
    }
    const style = el.attr('style');
    if (style && style.includes('url(')) for (const u of cssUrls(style)) add(u);
  });

  return { count: seen.size, srcsetCandidates, lateScripts, lateScriptUrls: late };
}
