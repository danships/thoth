import { apiRoute } from '@/lib/api/route-wrapper';
import { getAppRepository } from '@/lib/database';
import { addScopedContainer } from '@/lib/database/app-scope-service';
import { pageRetriever } from '@/lib/database/retrievers/page-retriever';
import { BadRequestError } from '@/lib/errors/bad-request-error';
import { NotFoundError } from '@/lib/errors/not-found-error';
import type { ConnectPageAppBody, ConnectPageAppResponse, GetPageAppsResponse, PageAppsParameters } from '@/types/api';
import { connectPageAppBodySchema, pageAppsParametersSchema } from '@/types/api';
import { listPageApps } from '@/lib/api/server/list-page-apps';

// The "Apps" menu on a page's own detail screen manages which non-workspace-scoped Apps have
// access to *this* page — this is deliberately not part of the App settings form (see THOTH-026
// feedback): a page opts individual Apps in from its own screen, rather than an App having to
// enumerate every page it needs up front. Connecting an App to a page implicitly grants it
// access to the data sources embedded on that page, so those are never managed separately.
export const GET = apiRoute<GetPageAppsResponse, {}, PageAppsParameters, {}>(
  {
    disallowApiKey: true,
    expectedParamsSchema: pageAppsParametersSchema,
  },
  listPageApps
);

export const POST = apiRoute<ConnectPageAppResponse, {}, PageAppsParameters, ConnectPageAppBody>(
  {
    disallowApiKey: true,
    expectedParamsSchema: pageAppsParametersSchema,
    expectedBodySchema: connectPageAppBodySchema,
  },
  async ({ params, body }, session) => {
    const page = await pageRetriever.retrievePage(params.id, session.user.id);

    const appRepository = await getAppRepository();
    const app = await appRepository.getOneByQuery(appRepository.createQuery().eq('id', body.appId));

    if (!app || app.workspaceId !== page.workspaceId) {
      throw new NotFoundError('App not found');
    }

    if (app.archivedAt) {
      throw new BadRequestError('Cannot connect an archived App');
    }

    if (app.scopeType === 'workspace') {
      throw new BadRequestError('This App already has access to every page in the workspace');
    }

    await addScopedContainer(app.id, page.id);

    return {
      id: app.id,
      label: app.label,
      permission: app.permission,
      scopeType: app.scopeType,
      viaWorkspace: false,
    };
  }
);
