import { defineConfig } from 'vitest/config';
export default defineConfig({
  define: { __VERSION__: JSON.stringify('0.0.0-test') },
  // tests must never hit the network: disable the TLS key-exchange probe (unit tests inject a mock instead)
  test: { include: ['test/**/*.test.ts'], testTimeout: 30000, env: { CRAWLSCOPE_NO_TLS_PROBE: '1' } },
});
