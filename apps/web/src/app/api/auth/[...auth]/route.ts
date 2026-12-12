import { toNextJsHandler } from 'better-auth/next-js';
import { getAuth } from '@/lib/auth/config';
import { getPagesOAuthSettings, PAGES_READ_SCOPE } from '@/lib/auth/pages-oauth';
import { getEnvironment } from '@/lib/environment';
import { pagesOAuthError } from '@/lib/auth/pages-oauth-error';

/**
 * Auth route handlers for better-auth.
 *
 * We lazily initialize the auth handlers inside each function rather than at module level
 * to avoid invoking getAuth() during import. This is important because:
 *
 * 1. getAuth() initializes database connections and other side effects
 * 2. Module imports happen at build time and in various contexts where the database
 *    might not be available or desired
 * 3. By deferring initialization until the route is actually hit, we ensure the
 *    auth system is only set up when needed
 */

export async function GET(request: Request) {
  const url = new URL(request.url);
  const auth = await getAuth();
  const handlers = toNextJsHandler(auth);
  if (url.pathname === '/api/auth/oauth2/authorize') {
    const settings = getPagesOAuthSettings(await getEnvironment());
    if (settings) {
      const scopes = url.searchParams.getAll('scope');
      if (scopes.length !== 1 || scopes[0] !== PAGES_READ_SCOPE) {
        return pagesOAuthError(request, 'invalid_scope', handlers.GET);
      }
      const resources = url.searchParams.getAll('resource');
      if (resources.length !== 1 || resources[0] !== settings.resource) {
        return pagesOAuthError(request, 'invalid_target', handlers.GET);
      }
    }
  }
  return handlers.GET(request);
}

export async function POST(request: Request) {
  const auth = await getAuth();
  const handlers = toNextJsHandler(auth);
  return handlers.POST(request);
}
