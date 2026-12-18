import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Worker bindings for invocations that have no request-scoped context or run
 * inside a custom runtime wrapper.
 *
 * - HTTP requests run inside `runWithWorkerEnv(env, ...)` backed by
 *   `AsyncLocalStorage`, keeping bindings isolated per request across concurrent
 *   isolates and avoiding any framework-specific context helper.
 * - `scheduled` and `queue` handlers (and unit tests) call `setRuntimeEnv(env)`.
 */
const requestEnvStorage = new AsyncLocalStorage<Record<string, any>>();
let runtimeEnv: Record<string, any> | null = null;

export function runWithWorkerEnv<T>(
  env: Record<string, any> | null | undefined,
  fn: () => T
): T {
  if (!env) return fn();
  return requestEnvStorage.run(env, fn);
}

export function setRuntimeEnv(env: Record<string, any> | null): void {
  runtimeEnv = env;
}

export function getRuntimeEnv(): Record<string, any> | null {
  return requestEnvStorage.getStore() ?? runtimeEnv;
}

function getRuntimeEnvValue(name: string): string | undefined {
  const active = getRuntimeEnv();
  const value = active?.[name];
  return typeof value === 'string' && value ? value : undefined;
}

/**
 * Universal environment variable resolver supporting:
 * 1. Request-scoped AsyncLocalStorage / scheduled handler Worker bindings
 * 2. OpenNext Cloudflare context fallback (legacy bridge during transition)
 * 3. Node.js process.env
 * 4. Cloudflare Workers globalThis bindings
 */
export function getEnvVar(name: string): string | undefined {
  const injected = getRuntimeEnvValue(name);
  if (injected) return injected;

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getCloudflareContext } = require('@opennextjs/cloudflare');
    const ctx = getCloudflareContext?.();
    if (ctx?.env && typeof ctx.env[name] === 'string' && ctx.env[name]) {
      return ctx.env[name];
    }
  } catch {
    // Non-OpenNext runtime: fall through to process.env / globalThis
  }

  if (process.env[name]) {
    return process.env[name];
  }

  const g = globalThis as any;
  if (g && typeof g[name] === 'string') {
    return g[name];
  }
  if (g?.__env__ && typeof g.__env__[name] === 'string') {
    return g.__env__[name];
  }
  if (g?.env && typeof g.env[name] === 'string') {
    return g.env[name];
  }

  return undefined;
}

/**
 * Accurately determines the public origin for OAuth redirects,
 * respecting reverse proxies (x-forwarded-host, x-forwarded-proto)
 * and optional explicit APP_URL configuration.
 */
export function getRequestOrigin(request: Request): string {
  const envUrl = getEnvVar('NEXT_PUBLIC_APP_URL') || getEnvVar('APP_URL');
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }

  const forwardedHost = request.headers.get('x-forwarded-host') || request.headers.get('host');
  const forwardedProto =
    request.headers.get('x-forwarded-proto') || (request.url.startsWith('https') ? 'https' : 'http');

  if (forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`;
  }

  return new URL(request.url).origin;
}
