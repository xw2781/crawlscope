import type { CheerioAPI } from 'cheerio';
import type { WebRtcScriptSignal } from './types.js';
import { registrableDomain } from './util/url.js';

/**
 * Passive WebRTC exfiltration heuristic over inline <script> text already present in the fetched HTML.
 * No network requests: external script bodies are not downloaded by the crawler and are not inspected.
 *
 * A script is recorded when it uses RTCPeerConnection / createDataChannel. It is `suspicious` only when it
 * ALSO references payment-card / password fields, or hardcodes STUN/TURN servers on hosts that are neither
 * well-known public providers nor part of the crawled site. Plain WebRTC (video chat widgets) is never suspicious.
 */

const RTC_RE = /\b(?:webkit|moz)?RTCPeerConnection\b/;
const DATA_CHANNEL_RE = /\.createDataChannel\s*\(/;

/** label + pattern; labels are what ends up in the report */
const CARD_FIELD_PATTERNS: [string, RegExp][] = [
  ['cc-*', /\bcc-(?:number|csc|exp(?:-month|-year)?|name|given-name|family-name|type)\b|autocomplete[^a-z0-9]{0,6}cc-/i],
  ['card number', /card[-_ ]?(?:number|num|no)\b/i],
  ['cvv/cvc', /\bcv[vc]2?\b/i],
  ['security code', /security[-_ ]?code\b/i],
  ['password input', /type\s*[=:]\s*\\?["']?password\b/i],
];

/**
 * Registrable domains of public STUN/TURN providers and hosted WebRTC platforms. ICE servers on these
 * (e.g. stun.l.google.com) are normal for legitimate widgets and do not make a script suspicious.
 */
export const WELL_KNOWN_ICE_DOMAINS = new Set([
  'google.com', 'mozilla.com', 'twilio.com', 'cloudflare.com', 'metered.ca', 'stunprotocol.org', 'xirsys.com',
  'tokbox.com', 'opentok.com', 'vonage.com', 'agora.io', 'daily.co', 'livekit.cloud', 'jit.si', 'jitsi.net',
  'whereby.com', 'zoom.us', 'zoom.com', 'webex.com', 'microsoft.com', 'skype.com', 'teams.microsoft.com', 'ekiga.net',
]);

const ICE_RE = /\b(?:stuns?|turns?):(?:\/\/)?(\[[0-9a-f:.]+\]|[a-z0-9][a-z0-9.-]*)/gi;
const MAX_SCRIPT_CHARS = 1_000_000;
const MAX_SCRIPTS = 200;
const JS_TYPE = /^(?:(?:text|application)\/(?:x-)?(?:java|ecma)script|module)$/i;

export function iceHosts(code: string): string[] {
  const out = new Set<string>();
  for (const m of code.matchAll(ICE_RE)) {
    const h = m[1].toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    // require something host-like: a dotted name or an IP literal (filters prose such as "turn:left")
    if (h.includes('.') || h.includes(':')) out.add(h);
  }
  return [...out];
}

export function isWellKnownIceHost(host: string, siteHost: string | null): boolean {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return false; // IP literals are never "well known"
  const rd = registrableDomain(host);
  if (WELL_KNOWN_ICE_DOMAINS.has(rd)) return true;
  return !!siteHost && rd === registrableDomain(siteHost);
}

/** Analyse one script body; null when it does not use WebRTC at all. */
export function analyzeScript(code: string, index: number, siteHost: string | null): WebRtcScriptSignal | null {
  const text = code.length > MAX_SCRIPT_CHARS ? code.slice(0, MAX_SCRIPT_CHARS) : code;
  const rtc = RTC_RE.test(text);
  const dataChannel = DATA_CHANNEL_RE.test(text);
  if (!rtc && !dataChannel) return null;
  const cardFields = CARD_FIELD_PATTERNS.filter(([, re]) => re.test(text)).map(([label]) => label);
  const hosts = iceHosts(text);
  const unknownIceHosts = hosts.filter((h) => !isWellKnownIceHost(h, siteHost));
  return {
    script: index,
    dataChannel,
    cardFields,
    iceHosts: hosts.slice(0, 20),
    unknownIceHosts: unknownIceHosts.slice(0, 20),
    suspicious: cardFields.length > 0 || unknownIceHosts.length > 0,
  };
}

/** Inline JavaScript <script> elements (no src) in the page; returns signals for those using WebRTC. */
export function analyzeInlineWebRtc($: CheerioAPI, siteUrl: string): WebRtcScriptSignal[] {
  let siteHost: string | null = null;
  try { siteHost = new URL(siteUrl).hostname.toLowerCase(); } catch { /* ignore */ }
  const out: WebRtcScriptSignal[] = [];
  let index = 0;
  $('script:not([src])').each((_, e) => {
    const type = ($(e).attr('type') ?? '').trim();
    if (type && !JS_TYPE.test(type)) return; // JSON-LD, templates, importmaps, …
    index++;
    if (index > MAX_SCRIPTS) return false;
    const s = analyzeScript($(e).text(), index, siteHost);
    if (s) out.push(s);
    return undefined;
  });
  return out;
}
