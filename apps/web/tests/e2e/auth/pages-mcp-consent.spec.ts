import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { SEED } from '../constants';

const CALLBACK = 'http://127.0.0.1:53217/callback';

for (const flow of ['sign in', 'sign up'] as const) {
  test(`can ${flow} and grant an approved MCP client Pages read consent in the browser`, async ({
    browser,
    page,
    baseURL,
  }) => {
    const origin = baseURL!;
    const cookies = await page.context().cookies(origin);
    const cookie = cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
    const { clientId } = JSON.parse(
      execFileSync('pnpm', ['exec', 'tsx', 'scripts/register-pages-mcp-client.ts', 'Browser test client', CALLBACK], {
        env: { ...process.env, APP_URL: origin, PAGES_MCP_ENABLED: 'true' },
        input: cookie,
        encoding: 'utf8',
      })
    ) as { clientId: string };

    const verifier = randomBytes(32).toString('base64url');
    const state = randomUUID();
    const url = new URL('/api/auth/oauth2/authorize', origin);
    url.search = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      scope: 'pages:read',
      resource: `${origin}/api/mcp`,
      redirect_uri: CALLBACK,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      state,
    }).toString();

    const guest = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    try {
      const login = await guest.newPage();
      await login.route(`${CALLBACK}**`, (route) => route.fulfill({ body: 'Authorization callback' }));
      await login.goto(url.href);
      await expect(login).toHaveURL(/\/login\?/);
      if (flow === 'sign up') {
        await login.getByRole('link', { name: 'Sign up' }).click();
        await expect(login).toHaveURL(/\/signup\?/);
        const password = login.getByLabel('Password', { exact: true });
        const toggle = login.getByRole('button', { name: 'Toggle password visibility' }).first();
        await expect(async () => {
          if ((await password.getAttribute('type')) !== 'text') await toggle.click();
          await expect(password).toHaveAttribute('type', 'text', { timeout: 500 });
        }).toPass({ timeout: 10_000 });
        await login.getByLabel('Name', { exact: true }).fill('MCP signup fixture');
        await login.getByLabel('Email').fill(`mcp-${randomUUID()}@example.test`);
        await password.fill(SEED.user.password);
        await login.getByLabel('Confirm Password').fill(SEED.user.password);
        await login.getByRole('button', { name: 'Sign Up', exact: true }).click();
      } else {
        await login.getByLabel('Email').fill(SEED.user.email);
        await login.getByLabel('Password', { exact: true }).fill(SEED.user.password);
        await login.getByRole('button', { name: 'Sign In', exact: true }).click();
      }
      await expect(login.getByRole('heading', { name: 'Authorize Pages access' })).toBeVisible();
      await expect(login.getByText('Browser test client')).toBeVisible();
      const approval = login.waitForResponse('**/api/auth/oauth2/consent', { timeout: 8000 });
      await login.getByRole('button', { name: 'Allow read access' }).click();
      const approvalResponse = await approval;
      expect(approvalResponse.status()).toBe(200);
      await expect(login.getByText('Authorization callback')).toBeVisible();
      const callback = new URL(login.url());
      expect(callback.searchParams.get('state')).toBe(state);
      expect(callback.searchParams.get('code')).toBeTruthy();
    } finally {
      await guest.close();
    }
  });
}
