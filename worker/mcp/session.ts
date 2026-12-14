import { DurableObject } from 'cloudflare:workers';
import { createClient, type Session } from '@supabase/supabase-js';
import type { WorkerEnv } from '../environment';

export const grantLifetime = 30 * 24 * 60 * 60;
export type GrantProps = {
  connectionId: string;
  userId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};
type BrowserStorage = Record<string, string>;
const now = () => Math.floor(Date.now() / 1000);

function credentials(env: WorkerEnv): [string, string] {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) throw new Error('缺 Supabase 環境設定');
  return [env.SUPABASE_URL, env.SUPABASE_ANON_KEY];
}

function authClient(env: WorkerEnv, values?: BrowserStorage) {
  return createClient(...credentials(env), {
    auth: {
      autoRefreshToken: false, detectSessionInUrl: false, flowType: 'pkce', persistSession: Boolean(values),
      ...(values ? { storage: {
        getItem: (key: string) => values[key] ?? null,
        setItem: (key: string, value: string) => { values[key] = value; },
        removeItem: (key: string) => { delete values[key]; },
      } } : {}),
    },
    global: { fetch: (input, options) => fetch(input, { ...options, signal: AbortSignal.timeout(10_000) }) },
  });
}

export function userClient(env: WorkerEnv, jwt: string) {
  return createClient(...credentials(env), { accessToken: async () => jwt });
}

export async function userAllowed(env: WorkerEnv, jwt: string) {
  const { data, error } = await userClient(env, jwt).rpc('can_use_ledger');
  if (error) throw new Error('無法確認白名單，請稍後重試');
  return data === true;
}

function grant(session: Session, connectionId: string): GrantProps {
  if (!session.expires_at) throw new Error('Supabase session 缺少到期時間');
  return { connectionId, userId: session.user.id, accessToken: session.access_token,
    refreshToken: session.refresh_token, expiresAt: session.expires_at };
}

export type SessionResult = { status: 'active'; props: GrantProps } | { status: 'revoked' | 'unavailable' };

export class SessionVault extends DurableObject<WorkerEnv> {
  async sendMagicLink(email: string, redirect: string) {
    const storage: BrowserStorage = {};
    const client = authClient(this.env, storage);
    await this.ctx.storage.setAlarm(Date.now() + 10 * 60_000);
    const result = await client.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: redirect } });
    if (result.error) return false;
    await this.ctx.storage.put('pkce', storage);
    return true;
  }

  async redeemMagicLink(code: string, connectionId: string) {
    const storage = await this.ctx.storage.transaction(async (txn) => {
      const values = await txn.get<BrowserStorage>('pkce');
      await txn.delete('pkce');
      return values;
    });
    if (!storage) return null;
    const result = await authClient(this.env, storage).auth.exchangeCodeForSession(code);
    const session = result.data.session;
    if (result.error || !session || !await userAllowed(this.env, session.access_token)) return null;
    const props = grant(session, connectionId);
    await this.ctx.storage.put('session', props);
    await this.ctx.storage.setAlarm(Date.now() + grantLifetime * 1000 + 60 * 60_000);
    return props;
  }

  async getSession(): Promise<SessionResult> {
    const cached = await this.ctx.storage.get<GrantProps>('session');
    if (!cached) return { status: 'revoked' };
    if (cached.expiresAt > now() + 30) return { status: 'active', props: cached };
    // Supabase rotates refresh tokens. Serialize refreshes from all MCP sessions for this grant.
    return this.ctx.blockConcurrencyWhile(async () => {
      const current = await this.ctx.storage.get<GrantProps>('session');
      if (!current) return { status: 'revoked' } as const;
      if (current.expiresAt > now() + 30) return { status: 'active', props: current } as const;
      const { data, error } = await authClient(this.env).auth.refreshSession({ refresh_token: current.refreshToken });
      if (error || !data.session) {
        if (error?.status && [400, 401, 403].includes(error.status)) {
          await this.ctx.storage.delete('session');
          return { status: 'revoked' } as const;
        }
        return { status: 'unavailable' } as const;
      }
      if (data.session.user.id !== current.userId) {
        await this.ctx.storage.delete('session');
        return { status: 'revoked' } as const;
      }
      const props = grant(data.session, current.connectionId);
      await this.ctx.storage.put('session', props);
      return { status: 'active', props } as const;
    });
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}
