import { readFileSync } from 'node:fs';
import { getDatabaseContext } from '@thoth/database';
import { getPagesOAuthAuth } from '@/lib/auth/config';
import { PAGES_READ_SCOPE } from '@/lib/auth/pages-oauth';

const [name, ...redirectUris] = process.argv.slice(2);
if (!name?.trim() || redirectUris.length === 0) {
  throw new Error('Usage: register-pages-mcp-client.ts <client name> <callback URL> [<callback URL> ...]');
}
const cookie = readFileSync(0, 'utf8').trim();
if (!cookie) throw new Error('Pass the platform administrator’s current Thoth session cookie on standard input');

const oauth = await getPagesOAuthAuth(true);
if (!oauth) throw new Error('Pages MCP is disabled');

try {
  const client = await oauth.auth.api.adminCreateOAuthClient({
    headers: new Headers({ cookie }),
    body: {
      client_name: name,
      redirect_uris: redirectUris,
      application_type: 'native',
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code'],
      response_types: ['code'],
      resources: [oauth.settings.resource],
      scope: PAGES_READ_SCOPE,
      require_pkce: true,
      skip_consent: false,
    },
  });
  process.stdout.write(
    `${JSON.stringify({ clientId: client.client_id, resource: oauth.settings.resource }, null, 2)}\n`
  );
} finally {
  const database = oauth.auth.options.database;
  if (database && 'end' in database && typeof database.end === 'function') await database.end();
  if (database && 'close' in database && typeof database.close === 'function') database.close();
  await getDatabaseContext().close();
}
