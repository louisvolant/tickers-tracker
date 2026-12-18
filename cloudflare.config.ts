import { bindings, defineConfig, triggers } from 'cf/config';
import * as entrypoint from './src/worker.ts' with { type: 'cf-worker' };

export default defineConfig((ctx) => {
  const devOverrides: Record<string, ReturnType<typeof bindings.text>> = {};

  // Forward local dev/E2E env variables into the workerd Worker env without
  // hardcoding secrets in config or exposing them in production builds.
  if (ctx.mode !== 'production') {
    for (const key of [
      'SESSION_SECRET',
      'NEXT_PUBLIC_APP_URL',
      'APP_URL',
      'MIGRATION_SECRET',
      'CRON_SECRET',
      'E2E',
    ]) {
      const value = process.env[key];
      if (typeof value === 'string' && value.length > 0) {
        devOverrides[key] = bindings.text(value);
      }
    }
  }

  return {
    worker: {
      name: 'tickers-tracker',
      compatibilityDate: '2026-11-01',
      compatibilityFlags: ['nodejs_compat'],
      entrypoint,
      // Runs every five minutes. The handler filters venues that are closed, so
      // a 24/7 trigger costs no upstream call outside market hours.
      triggers: [triggers.scheduled({ schedule: '*/5 * * * *' })],
      env: {
        // Accounts and watchlists are D1-only in production. Set to dual or kv
        // only for a rollback.
        AUTH_BACKEND: bindings.text('d1'),
        TICKER_BACKEND: bindings.text('d1'),
        KV: bindings.kv({ id: 'd6b4aa8e710d442d97e6c52b1027f92c' }),
        ticker_tracker_kv: bindings.kv({ id: 'd6b4aa8e710d442d97e6c52b1027f92c' }),
        DB: bindings.d1({
          id: '4ff69e7d-4a6f-4c5c-ad2e-5bc97f788a66',
          name: 'tickertracker-d1',
        }),
        ...devOverrides,
      },
      observability: {
        logs: {
          enabled: true,
          headSamplingRate: 1,
          invocationLogs: true,
          persist: true,
        },
      },
    },
  };
});
