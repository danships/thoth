import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { betterAuth } from 'better-auth';
import { jwt, signJWT } from 'better-auth/plugins/jwt';
import { createDatabaseContext, getDatabaseContext } from '@thoth/database';
import {
  auth as authorizeMcp,
  Client,
  StreamableHTTPClientTransport,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthTokens,
} from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { getPagesOAuthAuth } from '@/lib/auth/config';
import { PREVIEW_REGISTRATION_SOFTWARE_ID } from '@/lib/auth/pages-oauth-client-policy';
import { getPagesOAuthSettings } from '@/lib/auth/pages-oauth';
import { getEnvironment } from '@/lib/environment';
import {
  getBaseUrl,
  getData,
  getOwnerClient,
  getThirdUserClient,
  SEED,
  type ApiClient,
  type ApiResponse,
} from '../../support/fixtures';

const SCOPE = 'pages:read';
const PROTOCOL = '2026-07-28';
const CALLBACK = 'http://127.0.0.1:53217/callback';
const SECRET = 'integration-test-secret-not-for-production';
const previewRegistration =
  process.env['THOTH_PR_PREVIEW'] === 'true' && process.env['PAGES_MCP_REQUIRE_CLIENT_APPROVAL'] === 'false';
const TOOLS = [
  'get_page',
  'get_page_breadcrumbs',
  'get_page_content',
  'get_page_markdown',
  'get_page_revision',
  'get_page_tree',
  'list_deleted_pages',
  'list_page_apps',
  'list_page_history',
  'list_pages',
  'search_workspace',
];

function newCookie(response: Response) {
  return response.headers
    .getSetCookie()
    .map((entry) => entry.split(';', 1)[0])
    .join('; ');
}

function signIn(credentials: { email: string; password: string }, query?: string) {
  return fetch(`${getBaseUrl()}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: getBaseUrl() },
    body: JSON.stringify({
      email: credentials.email,
      password: credentials.password,
      ...(query && { oauth_query: query }),
    }),
    redirect: 'manual',
  });
}

const resource = () => `${getBaseUrl()}/api/mcp`;

function sendMcp(token?: string, headers?: Record<string, string>, method = 'tools/list') {
  return fetch(resource(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL,
      ...(token && { Authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }),
  });
}

async function connectMcp(token: string) {
  const client = new Client(
    { name: 'Thoth integration test', version: '1' },
    {
      versionNegotiation: { mode: { pin: PROTOCOL } },
    }
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource()), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    })
  );
  return client;
}

async function expectStatus(response: Promise<{ status: number }>, status: number) {
  const result = await response;
  expect(result.status).toBe(status);
}

async function readJson<Result = unknown>(response: Promise<ApiResponse>) {
  const result = await response;
  expect(result.ok).toBe(true);
  return result.json<Result>();
}

async function readTool(client: Client, name: string, parameters: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: parameters });
  expect(result.isError).not.toBe(true);
  return result.structuredContent;
}

async function redirectTarget(response: Response) {
  const location = response.headers.get('location');
  if (location) return new URL(location, getBaseUrl());
  const { url } = (await response.json()) as { url?: string };
  return url ? new URL(url, getBaseUrl()) : null;
}

function snapshotPages(database: Database.Database, ids: string[]) {
  const placeholders = ids.map(() => '?').join(', ');
  return [
    database.prepare(`SELECT * FROM container WHERE id IN (${placeholders}) ORDER BY id`).all(...ids),
    database
      .prepare(
        `SELECT * FROM container_access WHERE json_extract(contents, '$.containerId') IN (${placeholders}) ORDER BY id`
      )
      .all(...ids),
    database
      .prepare(
        `SELECT * FROM page_revision WHERE json_extract(contents, '$.containerId') IN (${placeholders}) ORDER BY id`
      )
      .all(...ids),
  ];
}

describe('read-only Pages MCP', () => {
  let database: Database.Database;
  let owner: ApiClient;
  let clientId: string;
  let ownerCookie: string;
  let ownerToken: Promise<string> | undefined;

  const authorizeOwner = () => (ownerToken ??= getAccessToken(SEED.user));

  beforeAll(async () => {
    const connectionString = process.env['INTEGRATION_DATABASE_URL']!;
    database = new Database(connectionString.slice('sqlite://'.length));
    owner = await getOwnerClient(getBaseUrl());
    const signedIn = await signIn(SEED.user);
    expect(signedIn.ok).toBe(true);
    ownerCookie = newCookie(signedIn);

    process.env['DB'] = connectionString;
    process.env['APP_URL'] = getBaseUrl();
    process.env['BETTER_AUTH_SECRET'] = SECRET;
    process.env['PAGES_MCP_ENABLED'] = 'true';
    const oauth = (await getPagesOAuthAuth(true))!;
    const body = {
      client_name: 'Pages integration client',
      redirect_uris: [CALLBACK],
      application_type: 'native' as const,
      token_endpoint_auth_method: 'none' as const,
      scope: SCOPE,
      resources: [resource()],
      grant_types: ['authorization_code' as const],
      response_types: ['code' as const],
      require_pkce: true,
      skip_consent: false,
    };
    const regularCookie = newCookie(await signIn(SEED.thirdUser));
    await expect(
      oauth.auth.api.adminCreateOAuthClient({ headers: new Headers({ cookie: regularCookie }), body })
    ).rejects.toThrow();
    const client = await oauth.auth.api.adminCreateOAuthClient({ headers: new Headers({ cookie: ownerCookie }), body });
    clientId = client.client_id;
  });

  afterAll(async () => {
    database.close();
    await getDatabaseContext().close();
  });

  async function getAccessToken(
    credentials: { email: string; password: string },
    cookie?: string,
    registerFresh = false
  ) {
    let tokens: StoredOAuthTokens | undefined;
    let verifier = '';
    let authorizationUrl: URL | undefined;
    let discoveryState: OAuthDiscoveryState | undefined;
    let clientInformation: Awaited<ReturnType<OAuthClientProvider['clientInformation']>> = registerFresh
      ? undefined
      : { client_id: clientId, issuer: `${getBaseUrl()}/api/auth` };
    const state = randomUUID();
    const provider: OAuthClientProvider = {
      redirectUrl: CALLBACK,
      clientMetadata: {
        client_name: 'Pages integration client',
        redirect_uris: [CALLBACK],
        token_endpoint_auth_method: 'none',
      },
      clientInformation: () => clientInformation,
      saveClientInformation: (info) => {
        clientInformation = info;
      },
      state: () => state,
      tokens: () => tokens,
      saveTokens: (result) => {
        tokens = result;
      },
      redirectToAuthorization: (url) => {
        authorizationUrl = url;
      },
      saveCodeVerifier: (code) => {
        verifier = code;
      },
      codeVerifier: () => verifier,
      saveDiscoveryState: (result) => {
        discoveryState = result;
      },
      discoveryState: () => discoveryState,
    };
    const options = { serverUrl: resource(), scope: SCOPE };
    expect(await authorizeMcp(provider, options)).toBe('REDIRECT');
    expect(authorizationUrl?.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorizationUrl?.searchParams.get('resource')).toBe(resource());
    expect(authorizationUrl?.searchParams.get('scope')).toBe(SCOPE);
    if (registerFresh) {
      expect(clientInformation).toMatchObject({
        client_id: expect.any(String),
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code'],
        scope: SCOPE,
      });
      expect(clientInformation).not.toHaveProperty('client_secret');
      const wrongCallback = new URL(authorizationUrl!);
      wrongCallback.searchParams.set('redirect_uri', CALLBACK.replace('53217', '53218'));
      for (const mode of ['same-origin', 'cors'] as const) {
        const accept = mode === 'same-origin' ? 'text/html' : 'application/json';
        const invalid = await fetch(wrongCallback, { headers: { accept }, mode, redirect: 'manual' });
        expect(invalid.status).toBe(mode === 'same-origin' ? 302 : 200);
        const location = invalid.headers.get('location');
        const json = mode === 'cors' ? ((await invalid.json()) as { url?: string }) : undefined;
        expect(mode === 'cors' ? json?.url : location).toBeTruthy();
        for (const redirect of [location, json?.url]) {
          if (!redirect) continue;
          const target = new URL(redirect, getBaseUrl());
          expect(target.origin).toBe(getBaseUrl());
          expect(target.searchParams.get('error')).toBe('invalid_redirect');
        }
      }
    }

    const withoutPkce = new URL(authorizationUrl!);
    withoutPkce.searchParams.delete('code_challenge');
    withoutPkce.searchParams.delete('code_challenge_method');
    const invalid = await fetch(withoutPkce, { headers: { cookie: cookie ?? ownerCookie }, redirect: 'manual' });
    const invalidTarget = await redirectTarget(invalid);
    expect(invalidTarget ? invalidTarget.searchParams.get('error') : !invalid.ok).toBeTruthy();

    const initial = await fetch(authorizationUrl!, { headers: cookie ? { cookie } : {}, redirect: 'manual' });
    let next = (await redirectTarget(initial))!;
    if (!cookie) {
      expect(next.pathname).toBe('/login');
      await expectStatus(fetch(next), 200);
      const signedIn = await signIn(credentials, next.searchParams.toString());
      expect(signedIn.ok).toBe(true);
      cookie = newCookie(signedIn);
      next = (await redirectTarget(signedIn))!;
    }
    expect(next.pathname).toBe('/oauth/consent');
    const consentPage = await fetch(next, { headers: { cookie } });
    expect(consentPage.ok).toBe(true);
    expect(await consentPage.text()).toContain('Pages integration client');

    const consent = (accept: boolean) =>
      fetch(`${getBaseUrl()}/api/auth/oauth2/consent`, {
        method: 'POST',
        headers: { cookie, Origin: getBaseUrl(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ accept, oauth_query: next.searchParams.toString() }),
      });
    const denied = await consent(false);
    const deniedTarget = await redirectTarget(denied);
    expect(deniedTarget?.searchParams.get('error')).toBe('access_denied');
    const allowed = await consent(true);
    expect(allowed.ok).toBe(true);
    const callback = (await redirectTarget(allowed))!;
    expect(callback.origin + callback.pathname).toBe(CALLBACK);
    expect(callback.searchParams.get('state')).toBe(state);
    const code = callback.searchParams.get('code')!;
    const iss = callback.searchParams.get('iss')!;
    expect(code).toBeTruthy();
    expect(await authorizeMcp(provider, { ...options, authorizationCode: code, iss })).toBe('AUTHORIZED');
    expect(tokens?.scope).toBe(SCOPE);
    expect(tokens?.refresh_token).toBeUndefined();
    return tokens!.access_token;
  }

  test.skipIf(previewRegistration)(
    'discovers the canonical resource, rejects session auth and disables registration',
    async () => {
      const missing = await sendMcp();
      expect(missing.status).toBe(401);
      const challenge = missing.headers.get('www-authenticate');
      expect(challenge).toContain(`resource_metadata="${getBaseUrl()}/.well-known/oauth-protected-resource/api/mcp"`);
      expect(challenge).toContain('scope="pages:read"');
      await expectStatus(sendMcp(undefined, { cookie: ownerCookie, 'x-user-id': SEED.user.id }), 401);
      await expectStatus(sendMcp('invalid'), 401);

      const metadata = await fetch(`${getBaseUrl()}/.well-known/oauth-protected-resource/api/mcp`);
      expect(await metadata.json()).toMatchObject({
        resource: resource(),
        scopes_supported: [SCOPE],
        authorization_servers: [`${getBaseUrl()}/api/auth`],
      });
      const authorization = await fetch(`${getBaseUrl()}/.well-known/oauth-authorization-server/api/auth`);
      const config = await authorization.json();
      expect(config).toMatchObject({
        authorization_endpoint: `${getBaseUrl()}/api/auth/oauth2/authorize`,
        token_endpoint: `${getBaseUrl()}/api/auth/oauth2/token`,
        code_challenge_methods_supported: ['S256'],
      });
      expect(config).not.toHaveProperty('registration_endpoint');
      expect(config).not.toHaveProperty('client_id_metadata_document_supported');
      await expectStatus(owner.get('/api/auth/token'), 404);
      await expectStatus(owner.post('/api/auth/oauth2/create-client', {}), 404);
      const registration = await owner.post('/api/auth/oauth2/register', {});
      expect(registration.ok).toBe(false);
      await expectStatus(fetch(resource()), 405);

      await authorizeOwner();
      database
        .prepare('UPDATE oauthClient SET softwareId = ? WHERE clientId = ?')
        .run(PREVIEW_REGISTRATION_SOFTWARE_ID, clientId);
      try {
        const authorize = new URL('/api/auth/oauth2/authorize', getBaseUrl());
        const parameters = new URLSearchParams({
          client_id: clientId,
          redirect_uri: CALLBACK,
          scope: SCOPE,
          resource: resource(),
          response_type: 'code',
          code_challenge: 'A'.repeat(43),
          code_challenge_method: 'S256',
        });
        const headers = { cookie: ownerCookie, Origin: getBaseUrl(), Accept: 'application/json' };
        const rejected = [
          await fetch(`${authorize}?${parameters}`, { headers, redirect: 'manual' }),
          await fetch(authorize, { method: 'POST', headers, body: parameters, redirect: 'manual' }),
        ];
        for (const response of rejected) {
          expect(response.status).toBe(400);
          expect(await response.json()).toMatchObject({ error: 'unauthorized_client' });
        }
      } finally {
        database.prepare('UPDATE oauthClient SET softwareId = NULL WHERE clientId = ?').run(clientId);
      }
    }
  );

  test.skipIf(!previewRegistration)(
    'a fresh preview client registers, signs in, consents and reads its workspace',
    async () => {
      const config = await fetch(`${getBaseUrl()}/.well-known/oauth-authorization-server/api/auth`);
      expect(await config.json()).toMatchObject({
        issuer: `${getBaseUrl()}/api/auth`,
        registration_endpoint: `${getBaseUrl()}/api/auth/oauth2/register`,
        code_challenge_methods_supported: ['S256'],
      });
      const registration = (overrides: Record<string, unknown>, ip: string) =>
        fetch(`${getBaseUrl()}/api/auth/oauth2/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
          body: JSON.stringify({ redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none', ...overrides }),
        });
      await expectStatus(registration({ token_endpoint_auth_method: 'client_secret_basic' }, '192.0.2.10'), 400);
      await expectStatus(registration({ scope: 'pages:write' }, '192.0.2.10'), 400);
      await expectStatus(registration({ resources: ['https://other.example.test/api/mcp'] }, '192.0.2.10'), 400);
      await expectStatus(registration({ jwks_uri: 'https://other.example.test/keys' }, '192.0.2.10'), 400);
      await expectStatus(registration({ skip_consent: true }, '192.0.2.10'), 400);
      await expectStatus(registration({}, '192.0.2.10'), 429);
      const credentials = { email: `preview-mcp-${randomUUID()}@example.test`, password: 'synthetic-preview-password' };
      const signup = await fetch(`${getBaseUrl()}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: getBaseUrl() },
        body: JSON.stringify({ ...credentials, name: 'Preview MCP fixture' }),
      });
      expect(signup.ok).toBe(true);

      const cookie = newCookie(signup);
      expect(cookie).toBeTruthy();
      const token = await getAccessToken(credentials, cookie, true);
      const client = await connectMcp(token);
      try {
        const { tools } = await client.listTools();
        expect(tools.map(({ name }) => name).toSorted()).toEqual(TOOLS);
        const tree = await readTool(client, 'get_page_tree', { limit: 1 });
        expect(tree).toMatchObject({ data: { branches: [{ page: { name: 'Welcome' } }] } });
        expect(await client.callTool({ name: 'get_page', arguments: { id: SEED.pages.root.id } })).toMatchObject({
          isError: true,
          structuredContent: { status: 404 },
        });
        const identity = JSON.parse(Buffer.from(token.split('.', 2)[1]!, 'base64url').toString('utf8')) as {
          azp: string;
        };
        const revoked = database
          .prepare('UPDATE oauthClient SET disabled = 1 WHERE clientId = ? AND softwareId = ?')
          .run(identity.azp, PREVIEW_REGISTRATION_SOFTWARE_ID);
        expect(revoked.changes).toBe(1);
        await expectStatus(sendMcp(token), 401);
      } finally {
        await client.close();
      }
    }
  );

  test('requires both preview configuration and the canonical preview origin to advertise registration', async () => {
    const environment = await getEnvironment();
    const preview = {
      ...environment,
      NODE_ENV: 'production',
      APP_URL: 'https://thoth-pr-107.preview.dbgdan.com',
      THOTH_PR_PREVIEW: true,
      PAGES_MCP_REQUIRE_CLIENT_APPROVAL: false,
    } as const;
    expect(getPagesOAuthSettings(preview)?.allowPreviewClientRegistration).toBe(true);
    expect(
      getPagesOAuthSettings({ ...preview, PAGES_MCP_REQUIRE_CLIENT_APPROVAL: true })?.allowPreviewClientRegistration
    ).toBe(false);
    expect(getPagesOAuthSettings({ ...preview, THOTH_PR_PREVIEW: false })?.allowPreviewClientRegistration).toBe(false);
    expect(
      getPagesOAuthSettings({ ...preview, APP_URL: 'https://thoth.example.test' })?.allowPreviewClientRegistration
    ).toBe(false);
  });

  test('authorizes through the official client with PKCE and consent, then lists only explicit read tools', async () => {
    const token = await authorizeOwner();
    const client = await connectMcp(token);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).toSorted()).toEqual(TOOLS);
      expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
      const unknownWrite = client.callTool({ name: 'update_page', arguments: { id: SEED.pages.root.id } });
      await expect(unknownWrite).rejects.toThrow();
    } finally {
      await client.close();
    }
  });

  test('rejects signed tokens with wrong audience or missing scope, and same-key session JWTs', async () => {
    const token = await authorizeOwner();
    const signer = betterAuth({ baseURL: getBaseUrl(), secret: SECRET, database, plugins: [jwt()] });
    const [, encoded] = token.split('.');
    const claims = JSON.parse(Buffer.from(encoded!, 'base64url').toString('utf8')) as Record<string, unknown>;
    const context = { context: await signer.$context } as Parameters<typeof signJWT>[0];
    const sign = (payload: Record<string, unknown>, typ: string) => signJWT(context, { payload, header: { typ } });
    await expectStatus(sendMcp(await sign({ ...claims, aud: `${getBaseUrl()}/other-resource` }, 'at+jwt')), 401);
    const missingScope = await sendMcp(await sign({ ...claims, scope: undefined }, 'at+jwt'));
    expect(missingScope.status).toBe(403);
    expect(missingScope.headers.get('www-authenticate')).toContain('insufficient_scope');
    await expectStatus(sendMcp(await sign(claims, 'JWT')), 401);
    await expectStatus(sendMcp(token, { Origin: 'https://other.example' }), 403);
    await expectStatus(owner.get(`/api/v1/pages/${SEED.pages.root.id}`), 200);
    const restWithOAuth = await fetch(`${getBaseUrl()}/api/v1/pages/${SEED.pages.root.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(restWithOAuth.status).toBe(401);
  });

  test('matches REST data, inline filters, and cursor continuation without changing page state', async () => {
    const token = await authorizeOwner();
    const ids = [SEED.pages.root.id, ...SEED.filterSort.rows.map((row) => row.id)];
    const before = snapshotPages(database, ids);
    const client = await connectMcp(token);
    try {
      const id = SEED.pages.root.id;
      const details = await owner.get(`/api/v1/pages/${id}`, {
        params: { includeContent: 'true', includeValues: 'true' },
      });
      expect(await readTool(client, 'get_page', { id, includeContent: true, includeValues: true })).toEqual(
        await details.json()
      );
      const raw = await owner.get(`/api/v1/pages/${id}/markdown`);
      const markdown = await client.callTool({ name: 'get_page_markdown', arguments: { id } });
      expect(markdown.content).toEqual([{ type: 'text', text: await raw.text() }]);

      const readEndpoints = [
        { tool: 'get_page_content', path: `/api/v1/pages/${id}/content`, params: { id } },
        { tool: 'get_page_breadcrumbs', path: `/api/v1/pages/${id}/breadcrumbs`, params: { id } },
        { tool: 'list_page_apps', path: `/api/v1/pages/${id}/apps`, params: { id } },
        { tool: 'list_page_history', path: `/api/v1/pages/${id}/history`, params: { id } },
      ];
      for (const { tool, path, params } of readEndpoints) {
        expect(await readTool(client, tool, params)).toEqual(await readJson(owner.get(path)));
      }

      const workspaceId = SEED.workspace.id;
      const rootTree = { workspaceId, limit: '1' };
      const tree = await readJson<{
        data: { pagination: { nextCursor: string } };
      }>(owner.get('/api/v1/pages/tree', { params: rootTree }));
      expect(tree.data.pagination.nextCursor).toBeTruthy();
      expect(await readTool(client, 'get_page_tree', rootTree)).toEqual(tree);
      const nextTree = { ...rootTree, cursor: tree.data.pagination.nextCursor };
      expect(await readTool(client, 'get_page_tree', nextTree)).toEqual(
        await readJson(owner.get('/api/v1/pages/tree', { params: nextTree }))
      );

      const search = { workspaceId, type: 'data-view', query: SEED.breadcrumbDataView.name, limit: '5' };
      expect(await readTool(client, 'search_workspace', search)).toEqual(
        await readJson(owner.get('/api/v1/search', { params: search }))
      );
      expect(await readTool(client, 'list_deleted_pages', { workspaceId })).toEqual(
        await readJson(owner.get('/api/v1/pages/deleted', { params: { workspaceId } }))
      );

      const viewQuery = {
        viewId: SEED.filterSort.dataView.id,
        includeValues: 'true',
        limit: '1',
        filters: JSON.stringify([
          { columnId: SEED.filterSort.dataSource.columns[0].id, operator: 'contains', value: 'Item' },
        ]),
        sorts: JSON.stringify([{ columnId: SEED.filterSort.dataSource.columns[0].id, direction: 'asc' }]),
      };
      const firstRest = await readJson<{ pagination: { nextCursor: string } }>(
        owner.get('/api/v1/pages', { params: viewQuery })
      );
      expect(firstRest.pagination.nextCursor).toBeTruthy();
      expect(await readTool(client, 'list_pages', viewQuery)).toEqual(firstRest);
      const next = { ...viewQuery, cursor: firstRest.pagination.nextCursor };
      expect(await readTool(client, 'list_pages', next)).toEqual(
        await readJson(owner.get('/api/v1/pages', { params: next }))
      );
    } finally {
      await client.close();
    }
    expect(snapshotPages(database, ids)).toEqual(before);
  });

  test.each([
    ['scope', 'pages:write', 'invalid_scope'],
    ['resource', 'https://other.example.test/api/mcp', 'invalid_target'],
  ])('returns %s errors with state only to a validated OAuth callback', async (parameter, invalid, error) => {
    const state = randomUUID();
    const authorize = new URL('/api/auth/oauth2/authorize', getBaseUrl());
    authorize.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: CALLBACK,
      response_type: 'code',
      scope: SCOPE,
      resource: resource(),
      state,
      [parameter]: invalid,
    }).toString();
    const response = await fetch(authorize, { redirect: 'manual' });
    const callback = await redirectTarget(response);
    expect(callback?.href.split('?', 1)[0]).toBe(CALLBACK);
    expect(callback?.searchParams.get('error')).toBe(error);
    expect(callback?.searchParams.get('state')).toBe(state);
    expect(callback?.searchParams.has('code')).toBe(false);

    for (const [field, value] of [
      ['client_id', randomUUID()],
      ['redirect_uri', 'https://unregistered.example.test/callback'],
    ]) {
      const request = new URL(authorize);
      request.searchParams.set(field!, value!);
      const rejected = await fetch(request, { redirect: 'manual' });
      expect(rejected.status).toBe(400);
      expect(rejected.headers.has('location')).toBe(false);
      expect(await rejected.json()).toEqual({ error });
    }
  });

  test('paginates an unconfigured saved view and parses false inclusion flags explicitly', async () => {
    const client = await connectMcp(await authorizeOwner());
    try {
      const query = { viewId: SEED.filterSort.dataView.id, includeValues: 'false', limit: 1 };
      const first = (await readTool(client, 'list_pages', query)) as {
        data: Array<{ page: { id: string }; values?: unknown }>;
        pagination: { hasMore: boolean; nextCursor: string };
      };
      expect(first.data).toHaveLength(1);
      expect(first.data[0]).not.toHaveProperty('values');
      expect(first.pagination).toMatchObject({ hasMore: true, nextCursor: expect.any(String) });
      const second = await readTool(client, 'list_pages', { ...query, cursor: first.pagination.nextCursor });
      expect(second).toMatchObject({ data: [{ page: { id: expect.any(String) } }] });
      expect(second).not.toMatchObject({ data: [{ page: { id: first.data[0]!.page.id } }] });
      expect(await client.callTool({ name: 'list_pages', arguments: { ...query, cursor: 'invalid' } })).toMatchObject({
        isError: true,
        structuredContent: { status: 400 },
      });

      const result = await readTool(client, 'get_page', {
        id: first.data[0]!.page.id,
        includeContent: 'false',
        includeValues: false,
        includeColumns: 'false',
      });
      for (const property of ['content', 'values', 'columns']) {
        expect(result).not.toHaveProperty(`data.${property}`);
      }
    } finally {
      await client.close();
    }
  });

  test('continues history through equal timestamps after the cursor revision is removed', async () => {
    const workspaceId = SEED.workspace.id;
    const page = await getData<{ id: string }>(
      await owner.post('/api/v1/pages', { name: 'History cursor fixture', workspaceId, emoji: null, parentId: null })
    );
    await expectStatus(owner.post(`/api/v1/pages/${page.id}/content`, { content: 'Fixture content' }), 204);
    const [baseline, edit] = database
      .prepare('SELECT id, contents FROM page_revision WHERE containerId = ? ORDER BY sequence')
      .all(page.id) as Array<{ id: string; contents: string }>;
    const insert = database.prepare('INSERT INTO page_revision (id, contents) VALUES (?, ?)');
    const ids = Array.from({ length: 10 }, (_, index) => `rev-${page.id}-${index}`);
    database.transaction(() => {
      for (const [index, id] of ids.entries()) {
        insert.run(
          id,
          JSON.stringify({
            ...JSON.parse(baseline!.contents),
            sequence: index + 3,
            previousSequence: index + 2,
            createdAt: '2029-01-01T00:00:00.000Z',
          })
        );
      }
    })();

    const client = await connectMcp(await authorizeOwner());
    try {
      const query = { id: page.id, limit: 1 };
      const first = (await readTool(client, 'list_page_history', query)) as {
        data: { revisions: Array<{ id: string }>; nextCursor: string };
      };
      expect(first.data.revisions).toMatchObject([{ id: ids[9] }]);
      database.prepare('DELETE FROM page_revision WHERE id = ?').run(ids[9]);
      let cursor: string | null = first.data.nextCursor;
      for (const id of ids.slice(0, -1).toReversed()) {
        expect(cursor).toBeTruthy();
        const next = (await readTool(client, 'list_page_history', { ...query, cursor })) as {
          data: { revisions: Array<{ id: string }>; nextCursor: string | null };
        };
        expect(next.data.revisions.map((revision) => revision.id)).toEqual([id]);
        cursor = next.data.nextCursor;
      }
      expect(await readTool(client, 'get_page_revision', { id: page.id, revisionId: ids[8] })).toMatchObject({
        data: { content: '', previousContent: '', isFirstRevision: false },
      });
      database.prepare('DELETE FROM page_revision WHERE id = ?').run(ids[7]);
      expect(await readTool(client, 'get_page_revision', { id: page.id, revisionId: ids[8] })).toMatchObject({
        data: { content: '', previousContent: null, isFirstRevision: false },
      });
      database.prepare('DELETE FROM page_revision WHERE id = ?').run(baseline!.id);
      expect(
        await client.callTool({ name: 'get_page_revision', arguments: { id: page.id, revisionId: edit!.id } })
      ).toMatchObject({ isError: true, structuredContent: { status: 404 } });
    } finally {
      await client.close();
    }
  });

  test('ranks eligible saved views before applying the search limit', async () => {
    const workspaceId = SEED.workspace.id;
    const needle = `État-%_${randomUUID()}`;
    const context = getDatabaseContext();
    const [repository, containers] = await Promise.all([
      context.getDataViewRepository(),
      context.getContainerRepository(),
    ]);
    const template = await repository.getById(SEED.filterSort.dataView.id);
    const { id: _id, ...view } = template!;
    const { id: _sourceId, ...source } = (await containers.getById(view.dataSourceId))!;
    for (let index = 0; index < 501; index += 1) {
      const { id: dataSourceId } = await containers.create(source);
      await repository.create({ ...view, dataSourceId, name: `A ${needle}` });
    }
    await repository.create({ ...view, name: needle, deletedAt: new Date().toISOString() });
    const exact = await repository.create({ ...view, name: needle });

    const client = await connectMcp(await authorizeOwner());
    try {
      expect(
        await readTool(client, 'search_workspace', {
          workspaceId,
          query: needle.toLocaleLowerCase(),
          type: 'data-view',
          limit: 1,
        })
      ).toMatchObject({ data: { results: [{ dataView: { id: exact!.id } }] } });
    } finally {
      await client.close();
    }
  });

  test('uses the live workspace grant for a private page and rejects revoked membership and consent', async () => {
    const context = createDatabaseContext({
      connectionString: process.env['INTEGRATION_DATABASE_URL']!,
      skipSync: true,
    });
    const workspace = await getData<{ id: string }>(
      await owner.post('/api/v1/workspaces', { name: `MCP policy ${randomUUID()}` })
    );
    const page = await getData<{ id: string }>(
      await owner.post('/api/v1/pages', {
        name: 'Private MCP fixture',
        workspaceId: workspace.id,
        emoji: null,
        parentId: null,
      })
    );
    const third = await getThirdUserClient(getBaseUrl());
    const thirdCookie = newCookie(await signIn(SEED.thirdUser));
    const thirdToken = await getAccessToken(SEED.thirdUser, thirdCookie);
    const client = await connectMcp(thirdToken);
    const memberships = await context.getWorkspaceMemberRepository();
    const scoped = await context.getMemberScopedContainerRepository();
    const read = () => client.callTool({ name: 'get_page', arguments: { id: page.id } });
    async function denied(status: number) {
      const rest = await third.get(`/api/v1/pages/${page.id}`);
      expect(rest.status).toBe(status);
      expect(await read()).toMatchObject({
        isError: true,
        structuredContent: { status, ...(await rest.json<object>()) },
      });
    }
    try {
      await denied(404);
      const member = await memberships.create({
        userId: SEED.thirdUser.id,
        workspaceId: workspace.id,
        permission: 'read',
        scopeType: 'containers',
        role: 'viewer',
        createdAt: new Date().toISOString(),
      });
      await denied(403);
      await scoped.create({ workspaceMemberId: member.id, containerId: page.id, createdAt: new Date().toISOString() });
      expect(await readTool(client, 'get_page', { id: page.id })).toEqual(
        await readJson(third.get(`/api/v1/pages/${page.id}`))
      );
      const child = await getData<{ id: string }>(
        await owner.post('/api/v1/pages', {
          workspaceId: workspace.id,
          parentId: page.id,
          name: 'Grant fixture child',
          emoji: null,
        })
      );
      expect(await client.callTool({ name: 'list_page_apps', arguments: { id: child.id } })).toMatchObject({
        isError: true,
        structuredContent: { status: 403 },
      });
      await expectStatus(owner.delete(`/api/v1/pages/${child.id}`), 204);
      expect(await readTool(client, 'get_page', { id: page.id })).toMatchObject({ data: { hasChildren: false } });
      expect(await readTool(client, 'list_deleted_pages', { workspaceId: workspace.id })).toEqual({ data: [] });
      await scoped.create({ workspaceMemberId: member.id, containerId: child.id, createdAt: new Date().toISOString() });
      expect(await readTool(client, 'list_deleted_pages', { workspaceId: workspace.id })).toMatchObject({
        data: [{ id: child.id }],
      });
      const recent = { recent: 'true', workspaceId: workspace.id };
      await expectStatus(third.post(`/api/v1/pages/${page.id}/access`, {}), 200);
      expect(await readTool(client, 'list_pages', recent)).toMatchObject({
        data: [{ page: { id: page.id } }],
      });
      await expectStatus(owner.patch(`/api/v1/pages/${page.id}`, { isPrivate: true }), 200);
      expect(await readTool(client, 'list_pages', recent)).toEqual({
        data: [],
      });
      expect(await readTool(client, 'get_page', { id: page.id })).toEqual(
        await readJson(third.get(`/api/v1/pages/${page.id}`))
      );
      const pageRow = database.prepare('SELECT contents FROM container WHERE id = ?').get(page.id) as {
        contents: string;
      };
      const hidden = Array.from(
        { length: 102 },
        (_, index) => `hidden-${index.toString().padStart(3, '0')}-${page.id}`
      );
      const insert = database.prepare('INSERT INTO container (id, contents) VALUES (?, ?)');
      database.transaction(() => {
        for (const id of hidden) {
          insert.run(id, JSON.stringify({ ...JSON.parse(pageRow.contents), lastUpdated: '2029-01-01T00:00:00.000Z' }));
        }
      })();
      const treeQuery = { workspaceId: workspace.id, limit: 1 };
      const initialTree = (await readTool(client, 'get_page_tree', treeQuery)) as {
        data: { branches: unknown[]; pagination: { nextCursor: string; hasMore: boolean } };
      };
      expect(initialTree.data.branches).toEqual([]);
      expect(initialTree.data.pagination).toMatchObject({ hasMore: true, nextCursor: expect.stringMatching(/^v1\./) });
      const cursor = initialTree.data.pagination.nextCursor;
      const continued = await readTool(client, 'get_page_tree', { ...treeQuery, cursor });
      expect(continued).toMatchObject({
        data: { branches: [{ page: { id: page.id } }], pagination: { hasMore: false } },
      });

      await memberships.deleteUsingId(member.id);
      await denied(404);
      const consent = database
        .prepare('SELECT id FROM oauthConsent WHERE "userId" = ? AND "clientId" = ?')
        .get(SEED.thirdUser.id, clientId) as { id: string };
      const revocation = await fetch(`${getBaseUrl()}/api/auth/oauth2/delete-consent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: thirdCookie, Origin: getBaseUrl() },
        body: JSON.stringify({ id: consent.id }),
      });
      expect(revocation.ok).toBe(true);
      await expectStatus(sendMcp(thirdToken), 401);
      const newToken = await getAccessToken(SEED.thirdUser, thirdCookie);
      const newClient = await connectMcp(newToken);
      try {
        const { tools } = await newClient.listTools();
        expect(tools.map(({ name }) => name).toSorted()).toEqual(TOOLS);
        await expectStatus(sendMcp(thirdToken), 401);
      } finally {
        await newClient.close();
      }
    } finally {
      await client.close();
      await context.close();
    }
  });
});
