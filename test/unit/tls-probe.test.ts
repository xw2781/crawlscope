import { EventEmitter } from 'node:events';
import type * as tls from 'node:tls';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getCheck, runChecks } from '../../src/checks/index.js';
import { crawl } from '../../src/crawler.js';
import { resolveOptions } from '../../src/options.js';
import { healthScore } from '../../src/summary.js';
import { isPqGroup, probeTlsKeyExchange, runTlsKeyExchangeProbe, TLS_PROBE_GROUPS, type TlsProbeFn } from '../../src/tls-probe.js';
import type { SiteProbes, TlsKeyExchangeProbe } from '../../src/types.js';
import { BASE, ctx, page, siteOk } from '../helpers/factory.js';
import { startFixtureServer, type FixtureServer } from '../helpers/server.js';

/** Fake TLS socket: emits secureConnect / error on demand, never touches the network. */
class FakeSocket extends EventEmitter {
  destroyed = false;
  constructor(private keyInfo: object = {}, private protocol: string | null = 'TLSv1.3') { super(); }
  getEphemeralKeyInfo() { return this.keyInfo; }
  getProtocol() { return this.protocol; }
  destroy() { this.destroyed = true; return this; }
}

type Behaviour = { secure?: object; error?: Error; throws?: Error; silent?: boolean };
function fakeConnect(b: Behaviour) {
  const calls: tls.ConnectionOptions[] = [];
  const sockets: FakeSocket[] = [];
  const connect = (opts: tls.ConnectionOptions): tls.TLSSocket => {
    calls.push(opts);
    if (b.throws) throw b.throws;
    const s = new FakeSocket(b.secure ?? {});
    sockets.push(s);
    if (!b.silent) setImmediate(() => (b.error ? s.emit('error', b.error) : s.emit('secureConnect')));
    return s as unknown as tls.TLSSocket;
  };
  return { connect, calls, sockets };
}

const cryptoErr = () => Object.assign(new Error('Failed to set ECDH curve'), { code: 'ERR_CRYPTO_OPERATION_FAILED' });
const probeResult = (patch: Partial<TlsKeyExchangeProbe>): TlsKeyExchangeProbe =>
  ({ host: 'example.test', port: 443, offered: TLS_PROBE_GROUPS, status: 'ok', group: null, pq: null, protocol: 'TLSv1.3', error: null, ...patch });
const siteWith = (t: TlsKeyExchangeProbe | null | undefined, patch: Partial<SiteProbes> = {}): SiteProbes => ({ ...siteOk, tlsKeyExchange: t, ...patch });
const runCheck = (site: SiteProbes) => getCheck('tls-pq-key-exchange')!.run(ctx([page('/', { depth: 0 })], { site }));

describe('probeTlsKeyExchange (mocked socket)', () => {
  it('offers X25519MLKEM768 first, with SNI, and reports a negotiated PQ hybrid group', async () => {
    const f = fakeConnect({ secure: { type: 'TLSGroup', name: 'X25519MLKEM768' } });
    const r = await probeTlsKeyExchange('example.test', 443, 5000, f.connect);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toMatchObject({ host: 'example.test', port: 443, servername: 'example.test', ecdhCurve: 'X25519MLKEM768:X25519:P-256:P-384' });
    expect(r).toMatchObject({ status: 'ok', group: 'X25519MLKEM768', pq: true, protocol: 'TLSv1.3', error: null });
    expect(f.sockets[0].destroyed).toBe(true);
  });

  it('reports a classical X25519 handshake as not post-quantum', async () => {
    const f = fakeConnect({ secure: { type: 'ECDH', name: 'X25519', size: 253 } });
    const r = await probeTlsKeyExchange('example.test', 443, 5000, f.connect);
    expect(r).toMatchObject({ status: 'ok', group: 'X25519', pq: false });
  });

  it('falls back gracefully when the runtime rejects the curve list (older Node/OpenSSL)', async () => {
    const f = fakeConnect({ throws: cryptoErr() });
    const r = await probeTlsKeyExchange('example.test', 443, 5000, f.connect);
    expect(r).toMatchObject({ status: 'unsupported-runtime', group: null, pq: null, error: 'runtime lacks ML-KEM support' });
  });

  it('treats an asynchronous curve error as unsupported runtime too', async () => {
    const f = fakeConnect({ error: cryptoErr() });
    expect((await probeTlsKeyExchange('example.test', 443, 5000, f.connect)).status).toBe('unsupported-runtime');
  });

  it('reports connection errors without throwing', async () => {
    const f = fakeConnect({ error: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' }) });
    const r = await probeTlsKeyExchange('example.test', 443, 5000, f.connect);
    expect(r.status).toBe('error');
    expect(r.error).toContain('ECONNREFUSED');
    expect(r.pq).toBeNull();
  });

  it('times out and destroys the socket', async () => {
    const f = fakeConnect({ silent: true });
    const r = await probeTlsKeyExchange('example.test', 443, 20, f.connect);
    expect(r).toMatchObject({ status: 'timeout', group: null, pq: null });
    expect(f.sockets[0].destroyed).toBe(true);
  });

  it('does not send SNI for IP literals', async () => {
    const f = fakeConnect({ secure: { type: 'ECDH', name: 'X25519' } });
    await probeTlsKeyExchange('203.0.113.5', 8443, 5000, f.connect);
    expect(f.calls[0]).toMatchObject({ host: '203.0.113.5', port: 8443, servername: undefined });
  });

  it('recognises hybrid PQ group names', () => {
    expect(isPqGroup('X25519MLKEM768')).toBe(true);
    expect(isPqGroup('SecP256r1MLKEM768')).toBe(true);
    expect(isPqGroup('X25519')).toBe(false);
    expect(isPqGroup('prime256v1')).toBe(false);
    expect(isPqGroup(null)).toBe(false);
  });
});

describe('runTlsKeyExchangeProbe (site-level gate)', () => {
  it('skips http start URLs without calling the probe', async () => {
    const probe = vi.fn<TlsProbeFn>();
    expect(await runTlsKeyExchangeProbe('http://example.test/', { enabled: true }, probe)).toBeNull();
    expect(probe).not.toHaveBeenCalled();
  });

  it('skips when disabled (--no-tls-probe)', async () => {
    const probe = vi.fn<TlsProbeFn>();
    expect(await runTlsKeyExchangeProbe('https://example.test/', { enabled: false }, probe)).toBeNull();
    expect(probe).not.toHaveBeenCalled();
  });

  it('probes the start host exactly once with a 5 s timeout', async () => {
    const probe = vi.fn<TlsProbeFn>(async (host, port) => probeResult({ host, port, group: 'X25519MLKEM768', pq: true }));
    const r = await runTlsKeyExchangeProbe('https://www.example.test/some/page?q=1', { enabled: true }, probe);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith('www.example.test', 443, 5000);
    expect(r?.pq).toBe(true);
  });

  it('uses an explicit port', async () => {
    const probe = vi.fn<TlsProbeFn>(async (host, port) => probeResult({ host, port }));
    await runTlsKeyExchangeProbe('https://example.test:8443/', { enabled: true }, probe);
    expect(probe).toHaveBeenCalledWith('example.test', 8443, 5000);
  });

  it('turns a throwing probe into an error result instead of crashing', async () => {
    const r = await runTlsKeyExchangeProbe('https://example.test/', { enabled: true }, async () => { throw new Error('boom'); });
    expect(r).toMatchObject({ status: 'error', error: 'boom', pq: null });
  });
});

describe('tls-pq-key-exchange check', () => {
  it('is always severity info', () => {
    expect(getCheck('tls-pq-key-exchange')!.severity).toBe('info');
  });

  it('PQ negotiated', () => {
    const f = runCheck(siteWith(probeResult({ group: 'X25519MLKEM768', pq: true })));
    expect(f).toHaveLength(1);
    expect(f[0].url).toBe(BASE + '/');
    expect(f[0].severity).toBeUndefined();
    expect(f[0].message).toBe('Post-quantum ready: example.test negotiated hybrid key exchange X25519MLKEM768 over TLSv1.3');
    expect(f[0].details).toMatchObject({ group: 'X25519MLKEM768', pq: true });
  });

  it('classical X25519 only', () => {
    const [f] = runCheck(siteWith(probeResult({ group: 'X25519', pq: false })));
    expect(f.message).toContain('Not post-quantum');
    expect(f.message).toContain('X25519 over TLSv1.3');
  });

  it('unsupported runtime', () => {
    const [f] = runCheck(siteWith(probeResult({ status: 'unsupported-runtime', protocol: null, error: 'runtime lacks ML-KEM support' })));
    expect(f.message).toContain('unknown');
    expect(f.message).toContain('runtime lacks ML-KEM support');
  });

  it('timeout and error', () => {
    expect(runCheck(siteWith(probeResult({ status: 'timeout', protocol: null, error: 'no TLS handshake within 5000 ms' })))[0].message).toContain('timed out');
    const [e] = runCheck(siteWith(probeResult({ host: 'example.test', port: 8443, status: 'error', protocol: null, error: 'ECONNRESET: socket hang up' })));
    expect(e.message).toBe('Post-quantum key exchange unknown for example.test:8443: TLS handshake failed (ECONNRESET: socket hang up)');
  });

  it('no finding when the probe was skipped (http start, --no-tls-probe, older crawls)', () => {
    expect(runCheck(siteWith(undefined))).toEqual([]);
    expect(runCheck(siteWith(null))).toEqual([]);
    expect(runCheck(siteWith(probeResult({ group: 'X25519', pq: false }), { isHttps: false }))).toEqual([]);
  });

  it('info findings never lower the health score and sort after notices', () => {
    const c = ctx([page('/', { depth: 0 })], { site: siteWith(probeResult({ group: 'X25519', pq: false })) });
    const issues = runChecks(c);
    const tlsIssue = issues.find((i) => i.checkId === 'tls-pq-key-exchange')!;
    expect(tlsIssue.severity).toBe('info');
    expect(issues[issues.length - 1].severity).toBe('info');
    const pages = c.pages;
    expect(healthScore({ issues, pages })).toBe(healthScore({ issues: issues.filter((i) => i.severity !== 'info'), pages }));
  });
});

describe('crawler wiring (local http fixture, no network)', () => {
  let server: FixtureServer;
  beforeAll(async () => { server = await startFixtureServer(); });
  afterAll(async () => { await server.close(); });

  it('never calls the probe for an http start URL', async () => {
    const probe = vi.fn<TlsProbeFn>();
    const r = await crawl(resolveOptions({ url: server.origin + '/', delayMs: 0, maxPages: 2 }), { tlsProbe: probe });
    expect(probe).not.toHaveBeenCalled();
    expect(r.site.tlsKeyExchange).toBeUndefined();
    expect(r.issues.some((i) => i.checkId === 'tls-pq-key-exchange')).toBe(false);
  });

  it('defaults to enabled, and CRAWLSCOPE_NO_TLS_PROBE disables it', () => {
    const prev = process.env.CRAWLSCOPE_NO_TLS_PROBE;
    try {
      delete process.env.CRAWLSCOPE_NO_TLS_PROBE;
      expect(resolveOptions({ url: 'https://example.test/' }).tlsProbe).toBe(true);
      process.env.CRAWLSCOPE_NO_TLS_PROBE = '1';
      expect(resolveOptions({ url: 'https://example.test/' }).tlsProbe).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.CRAWLSCOPE_NO_TLS_PROBE;
      else process.env.CRAWLSCOPE_NO_TLS_PROBE = prev;
    }
  });
});
