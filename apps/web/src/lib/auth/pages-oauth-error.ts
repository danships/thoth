import { randomUUID } from 'node:crypto';

type AuthorizationError = 'invalid_scope' | 'invalid_target';

export async function pagesOAuthError(
  request: Request,
  error: AuthorizationError,
  authorize: (request: Request) => Promise<Response>
): Promise<Response> {
  const url = new URL(request.url);
  const clientIds = url.searchParams.getAll('client_id');
  const callbacks = url.searchParams.getAll('redirect_uri');
  const badRequest = () => Response.json({ error }, { status: 400 });
  if (clientIds.length !== 1 || callbacks.length !== 1) return badRequest();

  // The provider checks registered and discovered clients before redirecting an unsupported
  // request-object error. Use that error path so this validation can never issue a code.
  const probeState = randomUUID();
  const probe = new URL(url.pathname, url.origin);
  probe.search = new URLSearchParams({
    client_id: clientIds[0]!,
    redirect_uri: callbacks[0]!,
    response_type: 'code',
    request: 'unsupported',
    state: probeState,
  }).toString();
  const response = await authorize(new Request(probe, { headers: { accept: 'text/html' } }));
  const location = response.headers.get('location');
  if (!location || response.status < 300 || response.status >= 400) return badRequest();

  const callback = new URL(location, url);
  // The provider's local error page omits state. Require the generated marker from its
  // trusted-callback path, independent of parameters in the incoming request.
  if (
    callback.searchParams.getAll('state').at(-1) !== probeState ||
    callback.searchParams.getAll('error').at(-1) !== 'request_not_supported'
  )
    return badRequest();

  // Use the original registered callback as the base so pre-existing query fields survive.
  const redirect = new URL(callbacks[0]!);
  redirect.searchParams.set('error', error);
  const issuer = callback.searchParams.getAll('iss').at(-1);
  if (issuer) redirect.searchParams.set('iss', issuer);
  const states = url.searchParams.getAll('state');
  if (states.length === 1) redirect.searchParams.set('state', states[0]!);
  return Response.redirect(redirect);
}
