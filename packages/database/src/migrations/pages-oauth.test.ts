import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from 'better-sqlite3';
import { expect, test } from 'vitest';
import { createDatabaseContext } from '../context.js';
import { BETTER_AUTH_SQLITE_SQL } from './better-auth.js';
import { PAGES_OAUTH_SQLITE_SQL } from './pages-oauth.js';

test('repairs OAuth setup with a pre-existing migration marker and enforces pair uniqueness', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'thoth-oauth-migration-'));
  const context = createDatabaseContext({
    connectionString: `sqlite://${join(directory, 'db.sqlite')}`,
    skipSync: false,
  });
  try {
    const database = (await context.getDatabase()).getConnection<Database>();
    database.exec(BETTER_AUTH_SQLITE_SQL);
    database.exec(PAGES_OAUTH_SQLITE_SQL);
    database.exec(`
      CREATE TABLE _supersave_migrations (name TEXT PRIMARY KEY);
      INSERT INTO _supersave_migrations VALUES ('pages-oauth-tables');
      DROP TABLE jwks;
      INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
        VALUES ('test-user', 'Test user', 'migration@example.test', 1, 0, 0),
               ('other-user', 'Other user', 'migration-other@example.test', 1, 0, 0);
      INSERT INTO "oauthClient" ("id", "clientId", "redirectUris")
        VALUES ('test-client-row', 'test-client', '[]');
      INSERT INTO "oauthConsent" ("id", "clientId", "userId", "scopes", "createdAt", "updatedAt")
        VALUES ('approval-a', 'test-client', 'test-user', '["pages:read"]', 0, 0),
               ('approval-b', 'test-client', 'test-user', '[]', 0, 0),
               ('approval-valid', 'test-client', 'other-user', '["pages:read"]', 0, 0);
    `);

    await context.runMigrations();
    expect(database.prepare('SELECT * FROM jwks').all()).toEqual([]);
    expect(database.prepare('SELECT id FROM oauthConsent').all()).toEqual([{ id: 'approval-valid' }]);
    database.exec(`
      INSERT INTO "oauthConsent" ("id", "clientId", "userId", "scopes", "createdAt", "updatedAt")
        VALUES ('reapproved', 'test-client', 'test-user', '["pages:read"]', 0, 0)
    `);
    expect(() =>
      database.exec(`
      INSERT INTO "oauthConsent" ("id", "clientId", "userId", "scopes", "createdAt", "updatedAt")
        VALUES ('approval-c', 'test-client', 'test-user', '["pages:read"]', 0, 0)
    `)
    ).toThrow(/UNIQUE constraint/);

    await context.runMigrations();
    expect(database.prepare('SELECT id FROM oauthConsent ORDER BY id').all()).toEqual([
      { id: 'approval-valid' },
      { id: 'reapproved' },
    ]);
  } finally {
    await context.close();
    await rm(directory, { recursive: true, force: true });
  }
});
