import { cimd } from '@better-auth/cimd';
import { fetchClientMetadataResource } from '@better-auth/cimd/node';
import { mcp } from '@better-auth/mcp';
import { jwt } from 'better-auth/plugins';
import { resolveAppUrl } from '@/lib/environment/app-url';
import type { getEnvironment } from '@/lib/environment';
import { isPlatformAdmin } from './platform-user';

export const PAGES_READ_SCOPE = 'pages:read';
export const PAGES_MCP_PATH = '/api/mcp';
export const PAGES_CONSENT_PATH = '/oauth/consent';

export function getPagesOAuthSettings(environment: Awaited<ReturnType<typeof getEnvironment>>) {
  if (!environment.PAGES_MCP_ENABLED) return null;

  const appUrl = new URL(resolveAppUrl(environment));
  if (appUrl.pathname !== '/' || appUrl.search || appUrl.hash || appUrl.username || appUrl.password) {
    throw new Error('Pages MCP requires APP_URL to be the public application origin');
  }
  const allowedClientMetadata = new Set(
    environment.PAGES_MCP_CLIENT_METADATA_URLS.split(',')
      .map((url) => url.trim())
      .filter(Boolean)
  );
  for (const identifier of allowedClientMetadata) {
    const url = new URL(identifier);
    if (
      identifier.length > 255 ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error(
        'Pages MCP client metadata identifiers must be HTTPS URLs without credentials, queries or fragments'
      );
    }
  }

  return {
    origin: appUrl.origin,
    resource: new URL(PAGES_MCP_PATH, appUrl).href,
    issuer: new URL('/api/auth', appUrl).href,
    allowedClientMetadata,
  };
}

export type PagesOAuthSettings = NonNullable<ReturnType<typeof getPagesOAuthSettings>>;

export function pagesOAuthPlugins({ resource, allowedClientMetadata }: PagesOAuthSettings) {
  return [
    jwt({ disableSettingJwtHeader: true }),
    mcp({
      loginPage: '/login',
      consentPage: PAGES_CONSENT_PATH,
      resource,
      resources: [{ identifier: resource, allowedScopes: [PAGES_READ_SCOPE] }],
      scopes: [PAGES_READ_SCOPE],
      grantTypes: ['authorization_code'],
      accessTokenExpiresIn: 600,
      allowDynamicClientRegistration: false,
      allowUnauthenticatedClientRegistration: false,
      refreshTokenReuseInterval: 0,
      clientPrivileges: async ({ user }) => Boolean(user && (await isPlatformAdmin(user.id))),
      resourcePrivileges: async ({ action, user }) =>
        action === 'link' && Boolean(user && (await isPlatformAdmin(user.id))),
    }),
    ...(allowedClientMetadata.size > 0
      ? [
          cimd({
            metadataProfile: 'mcp-2026-07-28',
            isMetadataDocumentUrlAllowed: (url) => allowedClientMetadata.has(String(url)),
            originBoundFields: ['redirect_uris', 'post_logout_redirect_uris'],
            fetchClientMetadataResource: async (input, init) => {
              const url = input instanceof Request ? input.url : String(input);
              if (!allowedClientMetadata.has(url)) return new Response(null, { status: 403 });
              return fetchClientMetadataResource(input, init);
            },
          }),
        ]
      : []),
  ] as const;
}
