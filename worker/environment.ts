import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

export type WorkerEnv = Cloudflare.Env;
export type OAuthEnv = WorkerEnv & { OAUTH_PROVIDER?: OAuthHelpers };

export function isMemoryDevelopment(env: WorkerEnv) {
  return env.ENVIRONMENT === 'development' && !env.SUPABASE_URL && !env.SUPABASE_ANON_KEY;
}

export function isLoopback(url: URL) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}
