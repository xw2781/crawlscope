import type { CheckDef } from '../types.js';
import { def, isIndexableHtml, perPage } from './helpers.js';
import { RENDER_RESOURCE_LIMIT, RENDER_RESOURCE_WARN } from '../render-resources.js';

const LIMIT_NOTE =
  `This limit is an empirical finding from independent tests (November 2026), not documented by Google. ` +
  `The count is a lower bound: requests made by JavaScript (code-split chunks, API calls, fonts and images referenced from external CSS) add to it.`;

const FIX =
  'Reduce the number of distinct URLs the page loads: bundle scripts and stylesheets, combine icons into a sprite or inline small images/SVGs, ' +
  'and batch API calls. Put critical scripts early in the document (or <link rel="modulepreload"> them in the <head>) so they are discovered before the limit, ' +
  'and server-render the main content so it does not depend on late resources. Note that loading="lazy" on images does not reduce the count Google sees. ' +
  'Verify with the URL Inspection tool\'s rendered HTML and resource list.';

const srcsetNote = (n: number) => (n ? ` (${n} srcset candidates not counted; the browser fetches one per image)` : '');

export const renderingChecks: CheckDef[] = [
  def(
    { id: 'render-resources-near-limit', severity: 'warning', category: 'indexability', title: `Approaching Googlebot's ~${RENDER_RESOURCE_LIMIT} render-resource limit`,
      description: `The static HTML references ${RENDER_RESOURCE_WARN}–${RENDER_RESOURCE_LIMIT} distinct subresources (stylesheets, scripts, images, fonts, media, iframes). ` +
        `Google's renderer has been observed to request at most ${RENDER_RESOURCE_LIMIT} resources per page render; anything discovered later is silently skipped while Search Console still reports success. ${LIMIT_NOTE}`,
      howToFix: FIX },
    (ctx) => perPage(ctx, isIndexableHtml, (p) => {
      const r = p.renderResources;
      if (!r || r.count < RENDER_RESOURCE_WARN || r.count > RENDER_RESOURCE_LIMIT) return null;
      return { message: `${r.count} distinct subresources in the HTML, approaching Googlebot's ~${RENDER_RESOURCE_LIMIT} resource render limit (lower bound; JS requests add more)${srcsetNote(r.srcsetCandidates)}`,
        details: { count: r.count, limit: RENDER_RESOURCE_LIMIT, srcsetCandidates: r.srcsetCandidates } };
    }),
  ),
  def(
    { id: 'render-resources-over-limit', severity: 'error', category: 'indexability', title: `Exceeds Googlebot's ~${RENDER_RESOURCE_LIMIT} render-resource limit`,
      description: `The static HTML alone references more than ${RENDER_RESOURCE_LIMIT} distinct subresources. Google's renderer has been observed to stop requesting resources after #${RENDER_RESOURCE_LIMIT}, ` +
        `so the resources discovered last (often JS chunks or images near the end of the document) are likely never loaded when Google renders the page. ${LIMIT_NOTE}`,
      howToFix: FIX },
    (ctx) => perPage(ctx, isIndexableHtml, (p) => {
      const r = p.renderResources;
      if (!r || r.count <= RENDER_RESOURCE_LIMIT) return null;
      return { message: `${r.count} distinct subresources in the HTML exceeds Googlebot's ~${RENDER_RESOURCE_LIMIT} resource render limit; ${r.count - RENDER_RESOURCE_LIMIT} are likely never requested by Google${srcsetNote(r.srcsetCandidates)}`,
        details: { count: r.count, limit: RENDER_RESOURCE_LIMIT, overBy: r.count - RENDER_RESOURCE_LIMIT, srcsetCandidates: r.srcsetCandidates } };
    }),
  ),
  def(
    { id: 'render-script-beyond-limit', severity: 'error', category: 'indexability', title: `Script discovered after resource #${RENDER_RESOURCE_LIMIT}`,
      description: `A <script src> first appears after the ${RENDER_RESOURCE_LIMIT}th distinct subresource in document order. ` +
        `Based on observed Googlebot behaviour, that script is likely never loaded when Google renders the page, so content or links it produces may not be indexed. ${LIMIT_NOTE}`,
      howToFix: FIX },
    (ctx) => perPage(ctx, isIndexableHtml, (p) => {
      const r = p.renderResources;
      if (!r || !r.lateScripts) return null;
      const first = r.lateScriptUrls[0];
      return { message: `${r.lateScripts} script${r.lateScripts === 1 ? '' : 's'} discovered after resource #${RENDER_RESOURCE_LIMIT}, likely never loaded by Googlebot, e.g. ${first.url} (#${first.position})`,
        details: { lateScripts: r.lateScripts, scripts: r.lateScriptUrls.slice(0, 10), count: r.count, limit: RENDER_RESOURCE_LIMIT } };
    }),
  ),
];
