import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { z } from 'zod';

export const PREVIEW_REGISTRATION_SOFTWARE_ID = 'thoth-pages-mcp-preview-registration';

type Settings = { resource: string; scope: string; allowPreviewClientRegistration: boolean };

export function pagesOAuthClientPolicy({ resource, scope, allowPreviewClientRegistration }: Settings) {
  const registrationSchema = z.strictObject({
    client_name: z.string().trim().min(1).max(120).optional(),
    redirect_uris: z.array(z.string().max(2048)).min(1).max(5),
    application_type: z.enum(['web', 'native']).optional(),
    token_endpoint_auth_method: z.literal('none').optional(),
    // The pinned MCP SDK advertises refresh_token by default. Register only authorization_code.
    grant_types: z
      .array(z.enum(['authorization_code', 'refresh_token']))
      .refine((grants) => grants.includes('authorization_code'))
      .optional(),
    response_types: z.tuple([z.literal('code')]).optional(),
    scope: z.literal(scope).optional(),
    resources: z.tuple([z.literal(resource)]).optional(),
    skip_consent: z.never().optional(),
    require_pkce: z.literal(true).optional(),
  });

  return {
    id: 'thoth-pages-client-policy',
    hooks: {
      before: [
        {
          matcher: (request) => request.path === '/oauth2/register' && allowPreviewClientRegistration,
          handler: createAuthMiddleware(async (request) => {
            const validated = registrationSchema.safeParse(request.body);
            if (!validated.success) {
              throw new APIError('BAD_REQUEST', {
                error: 'invalid_client_metadata',
                error_description: 'Preview registration requires a public Pages read authorization-code client',
              });
            }
            const { client_name, redirect_uris, application_type } = validated.data;
            return {
              context: {
                body: {
                  client_name,
                  redirect_uris,
                  application_type,
                  software_id: PREVIEW_REGISTRATION_SOFTWARE_ID,
                  token_endpoint_auth_method: 'none',
                  grant_types: ['authorization_code'],
                  response_types: ['code'],
                  scope,
                  resources: [resource],
                },
              },
            };
          }),
        },
        {
          matcher: (request) =>
            !allowPreviewClientRegistration &&
            (request.path === '/oauth2/authorize' || request.path === '/oauth2/token'),
          handler: createAuthMiddleware(async (request) => {
            const clientId =
              request.path === '/oauth2/token' || request.method === 'POST'
                ? request.body?.client_id
                : request.query?.['client_id'];
            if (typeof clientId !== 'string') return;
            const client = await request.context.adapter.findOne<{ softwareId?: string }>({
              model: 'oauthClient',
              where: [{ field: 'clientId', value: clientId }],
            });
            if (client?.softwareId === PREVIEW_REGISTRATION_SOFTWARE_ID) {
              throw new APIError('BAD_REQUEST', { error: 'unauthorized_client' });
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
