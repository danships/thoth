import { getAppRepository, getAppScopedContainerRepository } from '@/lib/database';
import { resolveContainerDescendants } from '@/lib/database/app-service';
import { pageRetriever } from '@/lib/database/retrievers/page-retriever';
import { assertContentAccess } from '@/lib/api/server/workspace-access';
import type { App } from '@thoth/database/types';
import type { GetPageAppsResponse, PageAppSummary, PageAppsParameters } from '@/types/api';
import type { ContentAccessActor } from '@/lib/auth/session';

function summarizeApp(app: App): PageAppSummary {
  return {
    id: app.id,
    label: app.label,
    permission: app.permission,
    scopeType: app.scopeType,
  };
}

type ConnectionState = {
  connected: GetPageAppsResponse['connected'];
  connectable: GetPageAppsResponse['connectable'];
};

// Computes, for the page, which of `apps` are connected — directly (the page is in the App's
// scoped set), via workspace scope, or via inheritance (a `containers_with_children` App whose
// scoped set reaches this page as a descendant) — and which are merely connectable.
function computeConnectionState(
  container: { id: string },
  apps: App[],
  scopedIdsByApp: Map<string, string[]>,
  descendantsByApp: Map<string, Set<string>>
): ConnectionState {
  const connected: ConnectionState['connected'] = [];
  const connectable: ConnectionState['connectable'] = [];

  for (const app of apps) {
    const summary = summarizeApp(app);

    if (app.scopeType === 'workspace') {
      connected.push({ ...summary, viaWorkspace: true });
      continue;
    }

    const scopedIds = scopedIdsByApp.get(app.id) ?? [];
    if (scopedIds.includes(container.id)) {
      connected.push({ ...summary, viaWorkspace: false });
      continue;
    }

    if (descendantsByApp.get(app.id)?.has(container.id)) {
      connected.push({ ...summary, viaWorkspace: false, viaInheritance: true });
      continue;
    }

    connectable.push(summary);
  }

  return { connected, connectable };
}

export async function listPageApps(
  { params }: { params: PageAppsParameters },
  session: ContentAccessActor
): Promise<GetPageAppsResponse> {
  const page = await pageRetriever.retrievePage(params.id, session.user.id);
  await assertContentAccess(session, page);

  const appRepository = await getAppRepository();
  const rawApps = await appRepository.getByQuery(appRepository.createQuery().eq('workspaceId', page.workspaceId));
  const apps = rawApps.filter((app) => !app.archivedAt);

  // Load every scoped-container row for the workspace's non-workspace Apps in one query, then
  // group by App so the page's connection state can be evaluated without re-querying.
  const nonWorkspaceAppIds = apps.filter((app) => app.scopeType !== 'workspace').map((app) => app.id);
  const appScopedContainerRepository = await getAppScopedContainerRepository();
  const scopeRows =
    nonWorkspaceAppIds.length > 0
      ? await appScopedContainerRepository.getByQuery(
          appScopedContainerRepository.createQuery().in('appId', nonWorkspaceAppIds)
        )
      : [];

  const scopedIdsByApp = new Map<string, string[]>();
  for (const row of scopeRows) {
    const list = scopedIdsByApp.get(row.appId) ?? [];
    list.push(row.containerId);
    scopedIdsByApp.set(row.appId, list);
  }

  // Resolve each `containers_with_children` App's descendant set once for the page.
  const descendantsByApp = new Map<string, Set<string>>();
  for (const app of apps) {
    if (app.scopeType === 'containers_with_children') {
      const scopedIds = scopedIdsByApp.get(app.id) ?? [];
      descendantsByApp.set(
        app.id,
        scopedIds.length > 0 ? await resolveContainerDescendants(scopedIds, page.workspaceId) : new Set<string>()
      );
    }
  }

  return computeConnectionState(page, apps, scopedIdsByApp, descendantsByApp);
}
