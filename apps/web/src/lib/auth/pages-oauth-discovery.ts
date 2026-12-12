import { getPagesOAuthAuth } from './config';

export async function handlePagesOAuthDiscovery(request: Request) {
  const oauth = await getPagesOAuthAuth();
  if (!oauth) return new Response(null, { status: 404 });
  return oauth.auth.handler(request);
}
