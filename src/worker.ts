import { handle } from '@astrojs/cloudflare/handler';
import { runWithWorkerEnv, setRuntimeEnv } from './lib/env';
import { runAlertScan } from './lib/alertScan';
import { dispatchAlertNotifications } from './lib/alertDispatch';
import { getCanonicalRedirectUrl } from './lib/canonicalRequest';

interface CronContext {
  waitUntil(promise: Promise<unknown>): void;
}

/**
 * Custom Cloudflare Worker entrypoint combining Astro's SSR/API `fetch` handler
 * with the scheduled cron trigger for price alerts.
 */
export default {
  async fetch(request: Request, env: Record<string, any>, ctx: ExecutionContext) {
    // Collapse http://, the apex host and any other production alias onto the
    // single canonical https://www origin before rendering or caching a page.
    const redirect = getCanonicalRedirectUrl(request.url);
    if (redirect) return Response.redirect(redirect, 301);

    return runWithWorkerEnv(env, () => handle(request, env as any, ctx));
  },

  async scheduled(_event: unknown, env: Record<string, any>, ctx: CronContext) {
    setRuntimeEnv(env);

    ctx.waitUntil(
      (async () => {
        const result = await runAlertScan();

        if (result.skipped) return;

        const delivery = await dispatchAlertNotifications(result.triggered);

        console.log(
          `Alert scan: ${result.scannedTickers} tickers scanned, ` +
            `${result.triggered.length} triggered, ${delivery.pushed} pushed`
        );
      })().catch((err) => console.error('Alert scan failed:', err))
    );
  },
};
