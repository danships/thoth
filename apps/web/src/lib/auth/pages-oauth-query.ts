import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import { getPagesOAuthSettings, PAGES_READ_SCOPE } from './pages-oauth';
import { getEnvironment } from '@/lib/environment';

export type OAuthSearchParameters = Record<string, string | string[] | undefined>;

export async function getSignedPagesOAuthQuery(searchParameters: OAuthSearchParameters) {
  if (typeof searchParameters['sig'] !== 'string') return null;

  const environment = await getEnvironment();
  const settings = getPagesOAuthSettings(environment);
  if (!settings) return null;

  const parameters = new URLSearchParams();
  for (const [key, values] of Object.entries(searchParameters)) {
    for (const value of typeof values === 'string' ? [values] : (values ?? [])) {
      parameters.append(key, value);
    }
  }
  if (parameters.get('scope') !== PAGES_READ_SCOPE || parameters.get('resource') !== settings.resource) return null;

  return (await verifyOAuthQueryParams(parameters.toString(), environment.BETTER_AUTH_SECRET)) ? parameters : null;
}
