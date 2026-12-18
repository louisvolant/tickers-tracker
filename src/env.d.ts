/// <reference types="astro/client" />

declare module 'cloudflare:workers' {
  export const env: Record<string, any>;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}
