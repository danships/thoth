import { createMcpProtectedRequestHandler } from '@better-auth/mcp';
import { createResourceServerChallenge } from '@better-auth/oauth-provider';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { APIError } from 'better-auth/api';
import { createDpopReplayStore } from 'better-auth/oauth2';
import { getPagesOAuthAuth } from '@/lib/auth/config';
import { PREVIEW_REGISTRATION_SOFTWARE_ID } from '@/lib/auth/pages-oauth-client-policy';
import { PAGES_READ_SCOPE } from '@/lib/auth/pages-oauth';
import { createPagesMcpServer } from './pages-tools';

type PagesOAuth = NonNullable<Awaited<ReturnType<typeof getPagesOAuthAuth>>>;

async function createProtectedPagesHandler({ auth, settings }: PagesOAuth) {
  const { adapter, internalAdapter } = await auth.$context;
  const { issuer, resource, allowedClientMetadata, allowPreviewClientRegistration } = settings;
  const requiredScopes = [PAGES_READ_SCOPE];

  const invalidGrant = () => {
    const challenge = createResourceServerChallenge(
      new APIError('UNAUTHORIZED', { message: 'Invalid access token' }),
      resource,
      {
        challengeScopes: requiredScopes,
      }
    );
    return Response.json(
      { jsonrpc: '2.0', id: null, error: { code: -32_000, message: 'Invalid access token' } },
      {
        status: 401,
        ...(challenge && { headers: challenge.headers }),
      }
    );
  };

  return createMcpProtectedRequestHandler(
    {
      issuer,
      audience: resource,
      jwksUrl: `${issuer}/jwks`,
      jwtVerifyOptions: { typ: 'at+jwt', requiredClaims: ['azp', 'sub', 'sid', 'exp'] },
      requiredScopes,
      dpop: { replayStore: createDpopReplayStore(internalAdapter) },
    },
    async (request, claims) => {
      const { sub, azp, sid } = claims;
      if (claims.aud !== resource || !sub || typeof azp !== 'string' || typeof sid !== 'string') return invalidGrant();
      if (URL.canParse(azp) && !allowedClientMetadata.has(azp)) return invalidGrant();

      // The verified OAuth grant is independent of request cookies. Look up its live session,
      // client and consent so revocation takes effect even before the signed token expires.
      const [session, client, consents] = await Promise.all([
        adapter.findOne<{ expiresAt: Date }>({
          model: 'session',
          where: [
            { field: 'id', value: sid },
            { field: 'userId', value: sub },
          ],
        }),
        adapter.findOne<{ disabled?: boolean; softwareId?: string }>({
          model: 'oauthClient',
          where: [{ field: 'clientId', value: azp }],
        }),
        adapter.findMany<{ scopes: string[]; resources?: string[] }>({
          model: 'oauthConsent',
          limit: 2,
          where: [
            { field: 'clientId', value: azp },
            { field: 'userId', value: sub },
          ],
        }),
      ]);
      const consent = consents.length === 1 ? consents[0] : undefined;
      if (
        !session ||
        session.expiresAt <= new Date() ||
        !client ||
        client.disabled ||
        (!allowPreviewClientRegistration && client.softwareId === PREVIEW_REGISTRATION_SOFTWARE_ID) ||
        !consent?.scopes.includes(PAGES_READ_SCOPE) ||
        !consent.resources?.includes(resource)
      )
        return invalidGrant();

      return createMcpHandler(() => createPagesMcpServer({ user: { id: sub } }), { legacy: 'reject' }).fetch(request);
    }
  );
}

let protectedHandler: ReturnType<typeof createProtectedPagesHandler> | undefined;

export async function handlePagesMcp(request: Request) {
  const oauth = await getPagesOAuthAuth();
  if (!oauth) return new Response(null, { status: 404 });

  // Browser clients must be same-origin. Native and server-side MCP clients omit Origin.
  const origin = request.headers.get('origin');
  if (origin && origin !== oauth.settings.origin) return new Response(null, { status: 403 });

  protectedHandler ??= createProtectedPagesHandler(oauth);
  return (await protectedHandler)(request);
}
