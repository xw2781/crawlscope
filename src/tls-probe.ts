import * as tls from 'node:tls';
import type { TlsKeyExchangeProbe } from './types.js';

/** Groups offered, in preference order: the PQ hybrid first, then classical fallbacks so non-PQ servers still complete the handshake. */
export const TLS_PROBE_GROUPS = 'X25519MLKEM768:X25519:P-256:P-384';
export const TLS_PROBE_TIMEOUT_MS = 5000;

/** Hybrid post-quantum key-exchange groups (IANA names as reported by OpenSSL). */
const PQ_GROUPS = new Set(['X25519MLKEM768', 'SECP256R1MLKEM768', 'SECP384R1MLKEM1024', 'X25519KYBER768DRAFT00']);
export const isPqGroup = (name: string | null | undefined): boolean => !!name && PQ_GROUPS.has(name.toUpperCase());

/** Signature of the probe, injectable so tests and offline runs never touch the network. */
export type TlsProbeFn = (host: string, port: number, timeoutMs: number) => Promise<TlsKeyExchangeProbe>;

type Connect = (opts: tls.ConnectionOptions) => tls.TLSSocket;

const UNSUPPORTED = 'runtime lacks ML-KEM support';

function looksUnsupported(e: unknown): boolean {
  const err = e as { code?: string; message?: string } | null;
  return !!err && (err.code === 'ERR_CRYPTO_OPERATION_FAILED' || /ecdh curve|unsupported group|no suitable (key share|groups)/i.test(err.message ?? ''));
}

/**
 * One TLS handshake to host:port offering X25519MLKEM768 first, reporting the negotiated key-exchange group.
 * Never throws: older Node/OpenSSL that reject the group list yield status 'unsupported-runtime'.
 */
export function probeTlsKeyExchange(host: string, port = 443, timeoutMs = TLS_PROBE_TIMEOUT_MS, connect: Connect = tls.connect): Promise<TlsKeyExchangeProbe> {
  const base = { host, port, offered: TLS_PROBE_GROUPS };
  const result = (r: Partial<TlsKeyExchangeProbe> & Pick<TlsKeyExchangeProbe, 'status'>): TlsKeyExchangeProbe =>
    ({ ...base, group: null, pq: null, protocol: null, error: null, ...r });
  return new Promise((resolve) => {
    let done = false;
    let socket: tls.TLSSocket | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (r: TlsKeyExchangeProbe) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { socket?.destroy(); } catch { /* ignore */ }
      resolve(r);
    };
    timer = setTimeout(() => finish(result({ status: 'timeout', error: `no TLS handshake within ${timeoutMs} ms` })), timeoutMs);
    try {
      socket = connect({
        host, port, servername: /^[\d.]+$|:/.test(host) ? undefined : host, ecdhCurve: TLS_PROBE_GROUPS,
        // only the negotiated group matters; certificate problems are reported elsewhere
        rejectUnauthorized: false, ALPNProtocols: ['http/1.1'],
      });
    } catch (e) {
      finish(looksUnsupported(e) ? result({ status: 'unsupported-runtime', error: UNSUPPORTED }) : result({ status: 'error', error: (e as Error).message }));
      return;
    }
    socket.once('secureConnect', () => {
      let info: ReturnType<tls.TLSSocket['getEphemeralKeyInfo']> | null = null;
      try { info = socket!.getEphemeralKeyInfo(); } catch { /* ignore */ }
      const group = info && typeof (info as { name?: unknown }).name === 'string' ? (info as { name: string }).name : null;
      const protocol = socket!.getProtocol?.() ?? null;
      finish(result({ status: 'ok', group, pq: group ? isPqGroup(group) : null, protocol }));
    });
    socket.once('error', (e) => finish(looksUnsupported(e) ? result({ status: 'unsupported-runtime', error: UNSUPPORTED }) : result({ status: 'error', error: `${(e as NodeJS.ErrnoException).code ?? 'ERROR'}: ${e.message}` })));
    socket.once('close', () => finish(result({ status: 'error', error: 'connection closed before the TLS handshake completed' })));
  });
}

export const defaultTlsProbe: TlsProbeFn = (host, port, timeoutMs) => probeTlsKeyExchange(host, port, timeoutMs);

/**
 * Site-level wrapper: at most one probe, only for https start URLs and only when enabled.
 * Returns null when skipped (http start, disabled, invalid URL).
 */
export async function runTlsKeyExchangeProbe(startUrl: string, opts: { enabled: boolean; timeoutMs?: number }, probe: TlsProbeFn = defaultTlsProbe): Promise<TlsKeyExchangeProbe | null> {
  if (!opts.enabled) return null;
  let u: URL;
  try { u = new URL(startUrl); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const port = u.port ? Number(u.port) : 443;
  try {
    return await probe(host, port, opts.timeoutMs ?? TLS_PROBE_TIMEOUT_MS);
  } catch (e) {
    return { host, port, offered: TLS_PROBE_GROUPS, status: 'error', group: null, pq: null, protocol: null, error: (e as Error)?.message ?? String(e) };
  }
}
