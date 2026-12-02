import type { CheckDef, TlsKeyExchangeProbe } from '../types.js';
import { def } from './helpers.js';

export function tlsKexMessage(t: TlsKeyExchangeProbe): string {
  const where = `${t.host}${t.port === 443 ? '' : ':' + t.port}`;
  if (t.status === 'unsupported-runtime') return `Post-quantum key exchange unknown for ${where}: runtime lacks ML-KEM support (needs Node.js with OpenSSL 3.5+)`;
  if (t.status === 'timeout') return `Post-quantum key exchange unknown for ${where}: TLS handshake timed out (${t.error ?? 'timeout'})`;
  if (t.status === 'error') return `Post-quantum key exchange unknown for ${where}: TLS handshake failed (${t.error ?? 'error'})`;
  const via = t.protocol ? ` over ${t.protocol}` : '';
  if (!t.group) return `Post-quantum key exchange unknown for ${where}: handshake completed${via} but the negotiated group was not reported`;
  return t.pq
    ? `Post-quantum ready: ${where} negotiated hybrid key exchange ${t.group}${via}`
    : `Not post-quantum: ${where} negotiated classical key exchange ${t.group}${via} although X25519MLKEM768 was offered`;
}

export const tlsChecks: CheckDef[] = [
  def(
    { id: 'tls-pq-key-exchange', severity: 'info', category: 'security', title: 'TLS post-quantum key exchange (X25519MLKEM768)',
      description: 'Informational. crawlscope makes one extra TLS handshake to the https start host, offering the post-quantum hybrid group X25519MLKEM768 first ' +
        '(then X25519, P-256, P-384), and reports which key-exchange group the server picks. A hybrid group protects today\'s traffic against ' +
        '"harvest now, decrypt later" attacks by future quantum computers while staying at least as strong as classical X25519. ' +
        'Browsers (Chrome, Firefox, Safari) and CDNs such as Cloudflare already negotiate it by default. The result depends on the server or CDN edge that answered; ' +
        'it needs Node.js with OpenSSL 3.5+ (Node 24) to offer ML-KEM, otherwise the result is reported as unknown. Skipped for http:// starts and with --no-tls-probe.',
      howToFix: 'Nothing is required. To become post-quantum ready, enable hybrid key exchange on your TLS terminator: put the site behind a CDN that supports it ' +
        '(Cloudflare, Akamai, Fastly, AWS CloudFront…), or upgrade to OpenSSL 3.5+ / BoringSSL / recent rustls / Go 1.24+ and allow the X25519MLKEM768 group ' +
        '(nginx: ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1;). Keep classical groups enabled as fallback for older clients.' },
    (ctx) => {
      const t = ctx.site.tlsKeyExchange;
      if (!t || !ctx.site.isHttps) return [];
      return [{ url: ctx.seed, message: tlsKexMessage(t), details: { ...t } }];
    },
  ),
];
