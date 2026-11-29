import type { CheckDef } from '../types.js';
import { def, isOkHtml, perPage } from './helpers.js';

export const webrtcChecks: CheckDef[] = [
  def(
    { id: 'webrtc-exfil-suspected', severity: 'warning', category: 'security', title: 'Inline script combines WebRTC with card fields or unknown STUN/TURN servers',
      description: 'An inline <script> on the page opens a WebRTC connection (RTCPeerConnection / createDataChannel) and also references payment-card or password fields ' +
        '(cc-number, cardnumber, cvv/cvc, autocomplete="cc-*", type=password) or hardcodes STUN/TURN servers on hosts that are not well-known providers or part of your site. ' +
        'Card skimmers seen in November 2026 used WebRTC data channels to send stolen card data, which bypasses CSP connect-src and does not show up as normal HTTP requests. ' +
        'This is a passive heuristic over inline script text already in the HTML (no extra requests; external script files are not inspected); it is not proof of compromise. ' +
        'Scripts that use WebRTC without these signals (video chat or support widgets) are not flagged.',
      howToFix: 'Review the flagged inline script and confirm who added it and why it needs WebRTC. If it is not yours, treat the page as compromised: remove the script, ' +
        'audit CMS / tag-manager / deploy access, rotate credentials and check other pages. Keep WebRTC out of checkout pages, and consider a Permissions-Policy and a strict ' +
        'CSP (script-src without unsafe-inline, nonces/hashes) so injected inline code cannot run.' },
    (ctx) => perPage(ctx, (p) => isOkHtml(p) && !!p.webrtc?.some((s) => s.suspicious), (p) => {
      const sus = p.webrtc!.filter((s) => s.suspicious);
      const first = sus[0];
      const reasons: string[] = [];
      if (first.cardFields.length) reasons.push(`references ${first.cardFields.join(', ')}`);
      if (first.unknownIceHosts.length) reasons.push(`hardcodes STUN/TURN host${first.unknownIceHosts.length === 1 ? '' : 's'} ${first.unknownIceHosts.slice(0, 3).join(', ')}`);
      return {
        message: `Inline script #${first.script} uses WebRTC${first.dataChannel ? ' (data channel)' : ''} and ${reasons.join(' and ')}; possible card-skimmer exfiltration` +
          (sus.length > 1 ? ` (${sus.length} such scripts on the page)` : ''),
        details: { scripts: sus.slice(0, 5) },
      };
    }),
  ),
];
