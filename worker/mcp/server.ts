import { McpAgent } from 'agents/mcp';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { supabaseSource } from '../../src/data/supabase';
import { isMemoryDevelopment, type WorkerEnv } from '../environment';
import { userAllowed, userClient } from './session';
import { executeMcpTool, toolDefinitions, toolDescription, type ToolName } from './tools';

type TransportProps = { connectionId?: string; development?: boolean };
type ToolResponse = { value?: object; error?: string };

export class LedgerMcp extends McpAgent<WorkerEnv, unknown, TransportProps> {
  server = new McpServer({ name: '記帳 App', version: '0.1.0' });

  async init() {
    for (const name of Object.keys(toolDefinitions) as ToolName[]) {
      const spec = toolDefinitions[name];
      this.server.registerTool(name, {
        description: toolDescription(name), inputSchema: spec.schema,
        annotations: { readOnlyHint: spec.readOnly, destructiveHint: !spec.readOnly && name !== 'add_transactions',
          openWorldHint: false },
      }, async (args: unknown): Promise<CallToolResult> => {
        try {
          const result = await this.callTool(name, args);
          const summary = 'summary' in result && typeof result.summary === 'string' ? result.summary : null;
          // Text responses work with clients that do not display structured MCP results.
          return { content: [{ type: 'text', text: summary ? `${summary}\n${JSON.stringify(result)}` : JSON.stringify(result) }] };
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message : '記帳工具執行失敗' }] };
        }
      });
    }
  }

  private async callTool(name: ToolName, args: unknown): Promise<object> {
    if (this.props?.development && isMemoryDevelopment(this.env)) {
      const raw = await this.env.DEVELOPMENT_LEDGER.getByName('local-ledger').tool(name, JSON.stringify(args));
      const result = JSON.parse(raw) as ToolResponse;
      if (!result.value) throw new Error(result.error ?? '本機記帳資料無法存取');
      return result.value;
    }
    if (!this.props?.connectionId) throw new Error('請重新授權記帳連線');
    const session = await this.env.SESSION_VAULT.getByName(this.props.connectionId).getSession();
    if (session.status !== 'active') throw new Error(session.status === 'revoked' ? '連線已過期，請重新授權' : '登入服務暫時無法使用');
    if (!await userAllowed(this.env, session.props.accessToken)) throw new Error('此帳號無法存取記帳資料');
    return executeMcpTool(supabaseSource(userClient(this.env, session.props.accessToken)), name, args);
  }
}

const transport = LedgerMcp.serve('/mcp', { binding: 'LEDGER_MCP', transport: 'streamable-http' });
const encoder = new TextEncoder();
const sessionHeader = 'mcp-session-id';
const sessionPattern = /^([\w-]{1,128})\.([a-f0-9]{64})$/;
const bytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (value) => Number.parseInt(value, 16));

export async function serveMcp(request: Request, env: WorkerEnv, ctx: ExecutionContext, connectionId?: string) {
  const url = new URL(request.url);
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return new Response('Origin is not allowed', { status: 403 });
  if (url.pathname !== '/mcp') return new Response('Not found', { status: 404 });
  if (!connectionId && !isMemoryDevelopment(env)) return new Response('Unauthorized', { status: 401 });
  // Bind the MCP session ID to its OAuth grant before the SDK can resolve a Durable Object.
  const secret = connectionId ? await crypto.subtle.importKey('raw', encoder.encode(connectionId),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']) : null;
  const incoming = request.headers.get(sessionHeader);
  const headers = new Headers(request.headers);
  headers.delete('Authorization');
  if (secret && incoming) {
    const keys = incoming.match(sessionPattern);
    if (!keys || !await crypto.subtle.verify('HMAC', secret, bytes(keys[2]), encoder.encode(keys[1]))) {
      return new Response('Session not found', { status: 404 });
    }
    headers.set(sessionHeader, keys[1]);
  }
  const props: TransportProps = connectionId ? { connectionId } : { development: true };
  const context = {
    ...ctx, props, waitUntil: ctx.waitUntil.bind(ctx), passThroughOnException: ctx.passThroughOnException.bind(ctx),
  };
  const response = await transport.fetch(new Request(request, { headers }), env, context);
  const outgoing = response.headers.get(sessionHeader);
  if (!secret || !outgoing) return response;
  const signature = await crypto.subtle.sign('HMAC', secret, encoder.encode(outgoing));
  const encoded = [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const signed = new Response(response.body, response);
  signed.headers.set(sessionHeader, `${outgoing}.${encoded}`);
  return signed;
}
