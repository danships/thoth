import type { Database } from 'better-sqlite3';
import type { Pool } from 'mysql2/promise';
import type { SuperSave } from 'supersave';
import { runMySqlAuthMigration } from './better-auth.js';

// Better Auth 1.7.15 schema generated with the JWT and MCP plugins enabled.
// MySQL uses explicit foreign keys and consistent identifier widths so CIMD URL IDs
// fit every referencing column. IF NOT EXISTS makes interrupted installs retryable.
export const PAGES_OAUTH_SQLITE_SQL = `
create table if not exists "jwks" (
  "id" text not null primary key,
  "publicKey" text not null,
  "privateKey" text not null,
  "createdAt" date not null,
  "expiresAt" date,
  "alg" text,
  "crv" text
);

create table if not exists "oauthClient" (
  "id" text not null primary key,
  "clientId" text not null unique,
  "clientSecret" text,
  "clientDiscoveryId" text,
  "disabled" integer,
  "skipConsent" integer,
  "enableEndSession" integer,
  "subjectType" text,
  "scopes" text,
  "clientCredentialsScopes" text,
  "userId" text references "user" ("id") on delete cascade,
  "createdAt" date,
  "updatedAt" date,
  "name" text,
  "uri" text,
  "icon" text,
  "contacts" text,
  "tos" text,
  "policy" text,
  "softwareId" text,
  "softwareVersion" text,
  "softwareStatement" text,
  "redirectUris" text not null,
  "postLogoutRedirectUris" text,
  "backchannelLogoutUri" text,
  "backchannelLogoutSessionRequired" integer,
  "tokenEndpointAuthMethod" text,
  "applicationType" text,
  "jwks" text,
  "jwksUri" text,
  "grantTypes" text,
  "responseTypes" text,
  "requirePKCE" integer,
  "dpopBoundAccessTokens" integer,
  "referenceId" text,
  "metadata" text
);

create table if not exists "oauthResource" (
  "id" text not null primary key,
  "identifier" text not null unique,
  "name" text not null,
  "accessTokenTtl" integer,
  "refreshTokenTtl" integer,
  "signingAlgorithm" text,
  "signingKeyId" text,
  "allowedScopes" text,
  "customClaims" text,
  "dpopBoundAccessTokensRequired" integer,
  "disabled" integer,
  "createdAt" date,
  "updatedAt" date,
  "policyVersion" integer,
  "metadata" text
);

create table if not exists "oauthClientResource" (
  "id" text not null primary key,
  "clientId" text not null references "oauthClient" ("clientId") on delete cascade,
  "resourceId" text not null references "oauthResource" ("identifier") on delete cascade,
  "metadata" text,
  "createdAt" date
);

create table if not exists "oauthRefreshToken" (
  "id" text not null primary key,
  "token" text not null unique,
  "clientId" text not null references "oauthClient" ("clientId") on delete cascade,
  "sessionId" text references "session" ("id") on delete set null,
  "userId" text not null references "user" ("id") on delete cascade,
  "referenceId" text,
  "authorizationCodeId" text,
  "resources" text,
  "requestedUserInfoClaims" text,
  "expiresAt" date not null,
  "createdAt" date not null,
  "revoked" date,
  "rotatedAt" date,
  "rotationReplayResponse" text,
  "rotationReplayExpiresAt" date,
  "authTime" date,
  "confirmation" text,
  "scopes" text not null
);

create table if not exists "oauthAccessToken" (
  "id" text not null primary key,
  "token" text not null unique,
  "clientId" text not null references "oauthClient" ("clientId") on delete cascade,
  "sessionId" text references "session" ("id") on delete set null,
  "userId" text references "user" ("id") on delete cascade,
  "referenceId" text,
  "authorizationCodeId" text,
  "resources" text,
  "requestedUserInfoClaims" text,
  "refreshId" text references "oauthRefreshToken" ("id") on delete cascade,
  "expiresAt" date not null,
  "createdAt" date not null,
  "revoked" date,
  "confirmation" text,
  "scopes" text not null
);

create table if not exists "oauthConsent" (
  "id" text not null primary key,
  "clientId" text not null references "oauthClient" ("clientId") on delete cascade,
  "userId" text references "user" ("id") on delete cascade,
  "referenceId" text,
  "resources" text,
  "requestedUserInfoClaims" text,
  "scopes" text not null,
  "createdAt" date not null,
  "updatedAt" date not null
);

create table if not exists "oauthClientAssertion" (
  "id" text not null primary key,
  "expiresAt" date not null
);

create index if not exists "oauthClient_userId_idx" on "oauthClient" ("userId");

create index if not exists "oauthClientResource_clientId_idx" on "oauthClientResource" ("clientId");

create index if not exists "oauthClientResource_resourceId_idx" on "oauthClientResource" ("resourceId");

create index if not exists "oauthRefreshToken_clientId_idx" on "oauthRefreshToken" ("clientId");

create index if not exists "oauthRefreshToken_sessionId_idx" on "oauthRefreshToken" ("sessionId");

create index if not exists "oauthRefreshToken_userId_idx" on "oauthRefreshToken" ("userId");

create index if not exists "oauthRefreshToken_authorizationCodeId_idx" on "oauthRefreshToken" ("authorizationCodeId");

create index if not exists "oauthAccessToken_clientId_idx" on "oauthAccessToken" ("clientId");

create index if not exists "oauthAccessToken_sessionId_idx" on "oauthAccessToken" ("sessionId");

create index if not exists "oauthAccessToken_userId_idx" on "oauthAccessToken" ("userId");

create index if not exists "oauthAccessToken_authorizationCodeId_idx" on "oauthAccessToken" ("authorizationCodeId");

create index if not exists "oauthAccessToken_refreshId_idx" on "oauthAccessToken" ("refreshId");

create index if not exists "oauthConsent_clientId_idx" on "oauthConsent" ("clientId");

create index if not exists "oauthConsent_userId_idx" on "oauthConsent" ("userId");

create unique index if not exists "oauthClientResource_clientId_resourceId_uidx" on "oauthClientResource" ("clientId", "resourceId");
`;

export const PAGES_OAUTH_MYSQL_SQL = `
create table if not exists \`jwks\` (
  \`id\` varchar(36) not null primary key,
  \`publicKey\` text not null,
  \`privateKey\` text not null,
  \`createdAt\` timestamp(3) not null,
  \`expiresAt\` timestamp(3),
  \`alg\` text,
  \`crv\` text
);

create table if not exists \`oauthClient\` (
  \`id\` varchar(36) not null primary key,
  \`clientId\` varchar(255) not null unique,
  \`clientSecret\` text,
  \`clientDiscoveryId\` text,
  \`disabled\` boolean,
  \`skipConsent\` boolean,
  \`enableEndSession\` boolean,
  \`subjectType\` text,
  \`scopes\` json,
  \`clientCredentialsScopes\` json,
  \`userId\` varchar(36),
  \`createdAt\` timestamp(3),
  \`updatedAt\` timestamp(3),
  \`name\` text,
  \`uri\` text,
  \`icon\` text,
  \`contacts\` json,
  \`tos\` text,
  \`policy\` text,
  \`softwareId\` text,
  \`softwareVersion\` text,
  \`softwareStatement\` text,
  \`redirectUris\` json not null,
  \`postLogoutRedirectUris\` json,
  \`backchannelLogoutUri\` text,
  \`backchannelLogoutSessionRequired\` boolean,
  \`tokenEndpointAuthMethod\` text,
  \`applicationType\` text,
  \`jwks\` text,
  \`jwksUri\` text,
  \`grantTypes\` json,
  \`responseTypes\` json,
  \`requirePKCE\` boolean,
  \`dpopBoundAccessTokens\` boolean,
  \`referenceId\` text,
  \`metadata\` json,
  foreign key (\`userId\`) references \`user\` (\`id\`) on delete cascade
);

create table if not exists \`oauthResource\` (
  \`id\` varchar(36) not null primary key,
  \`identifier\` varchar(255) not null unique,
  \`name\` text not null,
  \`accessTokenTtl\` integer,
  \`refreshTokenTtl\` integer,
  \`signingAlgorithm\` text,
  \`signingKeyId\` text,
  \`allowedScopes\` json,
  \`customClaims\` json,
  \`dpopBoundAccessTokensRequired\` boolean,
  \`disabled\` boolean,
  \`createdAt\` timestamp(3),
  \`updatedAt\` timestamp(3),
  \`policyVersion\` integer,
  \`metadata\` json
);

create table if not exists \`oauthClientResource\` (
  \`id\` varchar(36) not null primary key,
  \`clientId\` varchar(255) not null,
  \`resourceId\` varchar(255) not null,
  \`metadata\` json,
  \`createdAt\` timestamp(3),
  foreign key (\`clientId\`) references \`oauthClient\` (\`clientId\`) on delete cascade,
  foreign key (\`resourceId\`) references \`oauthResource\` (\`identifier\`) on delete cascade
);

create table if not exists \`oauthRefreshToken\` (
  \`id\` varchar(36) not null primary key,
  \`token\` varchar(255) not null unique,
  \`clientId\` varchar(255) not null,
  \`sessionId\` varchar(36),
  \`userId\` varchar(36) not null,
  \`referenceId\` text,
  \`authorizationCodeId\` varchar(255),
  \`resources\` json,
  \`requestedUserInfoClaims\` json,
  \`expiresAt\` timestamp(3) not null,
  \`createdAt\` timestamp(3) not null,
  \`revoked\` timestamp(3),
  \`rotatedAt\` timestamp(3),
  \`rotationReplayResponse\` text,
  \`rotationReplayExpiresAt\` timestamp(3),
  \`authTime\` timestamp(3),
  \`confirmation\` json,
  \`scopes\` json not null,
  foreign key (\`clientId\`) references \`oauthClient\` (\`clientId\`) on delete cascade,
  foreign key (\`sessionId\`) references \`session\` (\`id\`) on delete set null,
  foreign key (\`userId\`) references \`user\` (\`id\`) on delete cascade
);

create table if not exists \`oauthAccessToken\` (
  \`id\` varchar(36) not null primary key,
  \`token\` varchar(255) not null unique,
  \`clientId\` varchar(255) not null,
  \`sessionId\` varchar(36),
  \`userId\` varchar(36),
  \`referenceId\` text,
  \`authorizationCodeId\` varchar(255),
  \`resources\` json,
  \`requestedUserInfoClaims\` json,
  \`refreshId\` varchar(36),
  \`expiresAt\` timestamp(3) not null,
  \`createdAt\` timestamp(3) not null,
  \`revoked\` timestamp(3),
  \`confirmation\` json,
  \`scopes\` json not null,
  foreign key (\`clientId\`) references \`oauthClient\` (\`clientId\`) on delete cascade,
  foreign key (\`sessionId\`) references \`session\` (\`id\`) on delete set null,
  foreign key (\`userId\`) references \`user\` (\`id\`) on delete cascade,
  foreign key (\`refreshId\`) references \`oauthRefreshToken\` (\`id\`) on delete cascade
);

create table if not exists \`oauthConsent\` (
  \`id\` varchar(36) not null primary key,
  \`clientId\` varchar(255) not null,
  \`userId\` varchar(36),
  \`referenceId\` text,
  \`resources\` json,
  \`requestedUserInfoClaims\` json,
  \`scopes\` json not null,
  \`createdAt\` timestamp(3) not null,
  \`updatedAt\` timestamp(3) not null,
  foreign key (\`clientId\`) references \`oauthClient\` (\`clientId\`) on delete cascade,
  foreign key (\`userId\`) references \`user\` (\`id\`) on delete cascade
);

create table if not exists \`oauthClientAssertion\` (
  \`id\` varchar(36) not null primary key,
  \`expiresAt\` timestamp(3) not null
);

create index if not exists \`oauthClient_userId_idx\` on \`oauthClient\` (\`userId\`);

create index if not exists \`oauthClientResource_clientId_idx\` on \`oauthClientResource\` (\`clientId\`);

create index if not exists \`oauthClientResource_resourceId_idx\` on \`oauthClientResource\` (\`resourceId\`);

create index if not exists \`oauthRefreshToken_clientId_idx\` on \`oauthRefreshToken\` (\`clientId\`);

create index if not exists \`oauthRefreshToken_sessionId_idx\` on \`oauthRefreshToken\` (\`sessionId\`);

create index if not exists \`oauthRefreshToken_userId_idx\` on \`oauthRefreshToken\` (\`userId\`);

create index if not exists \`oauthRefreshToken_authorizationCodeId_idx\` on \`oauthRefreshToken\` (\`authorizationCodeId\`);

create index if not exists \`oauthAccessToken_clientId_idx\` on \`oauthAccessToken\` (\`clientId\`);

create index if not exists \`oauthAccessToken_sessionId_idx\` on \`oauthAccessToken\` (\`sessionId\`);

create index if not exists \`oauthAccessToken_userId_idx\` on \`oauthAccessToken\` (\`userId\`);

create index if not exists \`oauthAccessToken_authorizationCodeId_idx\` on \`oauthAccessToken\` (\`authorizationCodeId\`);

create index if not exists \`oauthAccessToken_refreshId_idx\` on \`oauthAccessToken\` (\`refreshId\`);

create index if not exists \`oauthConsent_clientId_idx\` on \`oauthConsent\` (\`clientId\`);

create index if not exists \`oauthConsent_userId_idx\` on \`oauthConsent\` (\`userId\`);

create unique index if not exists \`oauthClientResource_clientId_resourceId_uidx\` on \`oauthClientResource\` (\`clientId\`, \`resourceId\`);
`;
/**
 * SuperSave records migration names before their callbacks run. Apply the idempotent
 * OAuth DDL on every migration invocation so an interrupted run can finish on retry.
 */
export async function ensurePagesOAuthSchema(database: SuperSave, engine: 'sqlite' | 'mysql'): Promise<void> {
  // Conflicting records carry no reliable revocation state. The user must approve a
  // duplicate pair again before it can have a single active consent.
  if (engine === 'sqlite') {
    const connection = database.getConnection<Database>();
    connection.transaction(() => {
      connection.exec(PAGES_OAUTH_SQLITE_SQL);
      connection.exec(`
        DELETE FROM "oauthConsent"
        WHERE ("clientId", "userId") IN (
          SELECT "clientId", "userId" FROM "oauthConsent"
          WHERE "userId" IS NOT NULL
          GROUP BY "clientId", "userId" HAVING COUNT(*) > 1
        );
        CREATE UNIQUE INDEX IF NOT EXISTS "oauthConsent_clientId_userId_unique"
          ON "oauthConsent" ("clientId", "userId");
      `);
    })();
    return;
  }

  const pool = database.getConnection<Pool>();
  await runMySqlAuthMigration(pool, PAGES_OAUTH_MYSQL_SQL);
  await pool.query(`
    DELETE duplicate FROM oauthConsent AS duplicate
    INNER JOIN oauthConsent AS other
      ON other.userId = duplicate.userId AND other.clientId = duplicate.clientId
      AND other.id <> duplicate.id
  `);
  await runMySqlAuthMigration(
    pool,
    'create unique index if not exists \`oauthConsent_clientId_userId_unique\` on \`oauthConsent\` (\`clientId\`, \`userId\`)'
  );
}
