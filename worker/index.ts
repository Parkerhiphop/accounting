/// <reference types="@cloudflare/workers-types" />

import app from './health';
import { isLoopback, isMemoryDevelopment, type WorkerEnv } from './environment';
import { oauthProvider } from './mcp/oauth';
import { serveMcp } from './mcp/server';
export { DevelopmentLedger } from './development';
export { LedgerMcp } from './mcp/server';
export { SessionVault } from './mcp/session';

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const dev = isLoopback(url) && isMemoryDevelopment(env);
    if (path === '/api/development') {
      if (!dev) return new Response('Not found', { status: 404 });
      if (request.method === 'GET') return Response.json({ enabled: true });
      if (request.method !== 'POST' || request.headers.get('Origin') !== url.origin ||
          request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') {
        return new Response('Forbidden', { status: 403 });
      }
      return env.DEVELOPMENT_LEDGER.getByName('local-ledger').browser(request);
    }
    if (path === '/api' || path.startsWith('/api/')) return app.fetch(request);
    if (path === '/mcp' || path.startsWith('/mcp/') || path.startsWith('/oauth/') || path.startsWith('/.well-known/')) {
      if (path === '/mcp' && dev) return serveMcp(request, env, ctx);
      if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.MCP_RESOURCE) {
        return new Response('MCP OAuth is not configured', { status: 503 });
      }
      const resource = new URL(env.MCP_RESOURCE);
      if (resource.origin !== url.origin || resource.pathname !== '/mcp') return new Response('Not found', { status: 404 });
      return oauthProvider(resource.toString()).fetch(request, env, ctx);
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<WorkerEnv>;
