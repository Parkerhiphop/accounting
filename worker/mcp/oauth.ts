import {
  AuthorizationError, OAuthError, OAuthProvider, authorizationErrorRedirect,
  type OAuthHelpers,
} from '@cloudflare/workers-oauth-provider';
import { z } from 'zod';
import type { OAuthEnv, WorkerEnv } from '../environment';
import { grantLifetime, userAllowed, type GrantProps } from './session';
import { serveMcp } from './server';

const authorizePath = '/oauth/authorize';
const callbackPath = '/oauth/callback';

const escape = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]!));

function page(title: string, markup: string, headers = new Headers(), status = 200) {
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('Referrer-Policy', 'same-origin');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  return new Response(`<!doctype html>
<html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title>
<style>
*{box-sizing:border-box}html{color-scheme:dark;background:#0f1214;color:#e7ece9;font:16px/1.6 system-ui,sans-serif}
main{max-width:34rem;margin:12vh auto;padding:0 1rem;overflow-wrap:anywhere}h1{font-size:1.65rem}
form{display:grid;gap:.9rem}input,button{max-width:100%;padding:.65rem .85rem;border:1px solid #2e3a40;
border-radius:.7rem;background:#171c1f;color:inherit;font:inherit}.actions{display:flex;gap:.6rem;flex-wrap:wrap}
button[value="allow"]{background:#b6f36b;color:#0f1214}input:focus-visible,button:focus-visible{outline:2px solid #b6f36b}
</style><main><h1>${escape(title)}</h1>${markup}</main></html>`, { status, headers });
}

const redirect = (url: string, headers: Headers, status = 302) => {
  headers.set('Location', url);
  headers.set('Referrer-Policy', 'no-referrer');
  return new Response(null, { status, headers });
};

async function consent(oauth: OAuthHelpers, request: Request) {
  const original = await oauth.parseAuthRequest(request);
  const client = await oauth.describeConsent(original);
  const transaction = await oauth.beginConsent(original);
  return page('授權記帳連線', `<p><strong>${escape(client.clientName)}</strong> 要讀取記帳資料及新增、修改與分類交易。</p>
<p>授權完成後回到 ${escape(new URL(original.redirectUri).host)}。</p>
<form method="post" action="${authorizePath}">
<input type="hidden" name="handle" value="${escape(transaction.handle)}">
<label for="email">已開通的電子郵件</label>
<input id="email" name="email" type="email" autocomplete="email" maxlength="254">
<div class="actions">
<button name="decision" value="allow">同意並寄出登入連結</button>
<button name="decision" value="deny" formnovalidate>拒絕</button>
</div></form>`, transaction.headers);
}

async function sendLink(oauth: OAuthHelpers, request: Request, env: WorkerEnv) {
  if (request.headers.get('Origin') !== new URL(request.url).origin) return page('無法確認授權', '<p>請從 connector 重新開始。</p>', undefined, 403);
  const values = await request.formData();
  const handle = String(values.get('handle') ?? '');
  if (values.get('decision') === 'deny') {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 303, headers: denied.headers });
  }
  const email = z.email().max(254).safeParse(String(values.get('email') ?? '').trim());
  if (values.get('decision') !== 'allow' || !email.success) return page('電子郵件有誤', '<p>請回到上一頁，輸入已開通的電子郵件。</p>', undefined, 400);
  const approved = await oauth.approveConsent(request, handle);
  const connectionId = crypto.randomUUID();
  const pending = await oauth.beginUpstream(approved.request, { data: { connectionId }, headers: approved.headers });
  const callback = new URL(callbackPath, request.url);
  callback.searchParams.set('state', pending.state);
  const vault = env.SESSION_VAULT.getByName(connectionId);
  // Keep the response identical for unknown and known email addresses.
  await vault.sendMagicLink(email.data, callback.toString());
  return page('請開啟登入連結', '<p>已開通的帳號會收到登入信。請用目前這個瀏覽器開啟連結完成授權。</p>', pending.headers);
}

async function callback(oauth: OAuthHelpers, request: Request, env: WorkerEnv) {
  const { request: original, data, headers } = await oauth.finishUpstream<{ connectionId: string }>(request);
  const code = new URL(request.url).searchParams.get('code');
  if (!code) return redirect(authorizationErrorRedirect(original, 'access_denied'), headers);
  const session = await env.SESSION_VAULT.getByName(data.connectionId).redeemMagicLink(code, data.connectionId);
  if (!session) return redirect(authorizationErrorRedirect(original, 'access_denied', '此帳號無法授權記帳連線'), headers);
  const result = await oauth.completeAuthorization({
    request: original, userId: session.userId, metadata: {}, scope: original.scope, props: session,
  });
  return redirect(result.redirectTo, headers);
}

const interactive = {
  async fetch(request: Request, env: OAuthEnv) {
    const path = new URL(request.url).pathname;
    const oauth = env.OAUTH_PROVIDER;
    if (!oauth) return new Response('MCP OAuth is not configured', { status: 503 });
    try {
      if (path === authorizePath && request.method === 'GET') return await consent(oauth, request);
      if (path === authorizePath && request.method === 'POST') return await sendLink(oauth, request, env);
      if (path === callbackPath && request.method === 'GET') return await callback(oauth, request, env);
    } catch (error) {
      if (error instanceof AuthorizationError) {
        if (error.redirectTo) return Response.redirect(error.redirectTo, 302);
        return page('授權已失效', '<p>請從 connector 重新開始，並用同一個瀏覽器開啟登入連結。</p>', undefined, 400);
      }
      return page('暫時無法授權', '<p>請稍後從 connector 重新開始。</p>', undefined, 503);
    }
    return new Response('Not found', { status: 404 });
  },
};

export function oauthProvider(resource: string) {
  return new OAuthProvider<WorkerEnv>({
    apiRoute: '/mcp',
    apiHandler: { fetch: (request, env, ctx) => {
      const props = ctx.props as Pick<GrantProps, 'connectionId'> | undefined;
      return serveMcp(request, env, ctx, props?.connectionId);
    } },
    defaultHandler: interactive,
    authorizeEndpoint: authorizePath,
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    clientIdMetadataDocumentEnabled: false,

    resourceMetadata: { resource, authorization_servers: [new URL(resource).origin] },
    scopesSupported: ['offline_access'],
    refreshTokenTTL: grantLifetime,
    tokenExchangeCallback: async ({ props, env, userId }) => {
      const initial = props as GrantProps;
      if (!initial?.connectionId || initial.userId !== userId) throw new OAuthError('invalid_grant', { description: 'Ledger authorization expired' });
      const result = await env.SESSION_VAULT.getByName(initial.connectionId).getSession();
      if (result.status === 'unavailable') throw new OAuthError('temporarily_unavailable', { description: 'Supabase is temporarily unavailable', statusCode: 503 });
      if (result.status !== 'active' || result.props.userId !== userId) throw new OAuthError('invalid_grant', { description: 'Ledger authorization expired' });
      const current = result.props;
      const allowed = await userAllowed(env, current.accessToken).catch(() => {
        throw new OAuthError('temporarily_unavailable', { description: 'Supabase is temporarily unavailable', statusCode: 503 });
      });
      if (!allowed) throw new OAuthError('invalid_grant', { description: 'Ledger authorization expired' });
      return { newProps: current, accessTokenProps: { connectionId: current.connectionId } };
    },
  });
}
