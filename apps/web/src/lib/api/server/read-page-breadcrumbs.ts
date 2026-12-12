import { getContainerRepository } from '@/lib/database';
import { addWorkspaceIdToQuery } from '@/lib/database/helpers';
import { pageRetriever } from '@/lib/database/retrievers/page-retriever';
import { assertGrantAllowsContainerForSession, filterContainersByGrantForSession } from '@/lib/auth/access-grant';
import { resolveHostPageIdsForDataSource } from '@thoth/database';
import type { Container, PageContainer } from '@thoth/database/types';
import type { GetPageBreadcrumbsParameters, GetPageBreadcrumbsResponse, Page } from '@/types/api';
import type { ContentAccessActor } from '@/lib/auth/session';

/**
 * Records added to a data source live under a `data-source` container (`parentId` points at
 * the data source, not a page), so a data source has no `page` ancestor via `parentId` alone.
 * The only link back to the page(s) that host it is indirect: a `DataView` references the data
 * source via `dataSourceId`, and a hosting page lists that view's id in its own `views` array.
 * This looks up a page that hosts the given data source so breadcrumb traversal can continue
 * past the data source and up to that page (and its own ancestors).
 */
async function findHostPageForDataSource(
  dataSourceId: string,
  workspaceId: string,
  session: ContentAccessActor
): Promise<PageContainer | null> {
  const hostPageIds = await resolveHostPageIdsForDataSource(dataSourceId, workspaceId);
  if (hostPageIds.length === 0) return null;
  const containerRepository = await getContainerRepository();
  const candidates = await containerRepository.getByQuery(
    containerRepository.createQuery().in('id', hostPageIds).eq('workspaceId', workspaceId)
  );
  const visible = await filterContainersByGrantForSession(
    session,
    candidates.filter((row): row is PageContainer => row.type === 'page' && !row.deletedAt)
  );
  const byId = new Map(visible.map((row) => [row.id, row]));
  return hostPageIds.map((id) => byId.get(id)).find((row) => row !== undefined) ?? null;
}

export async function readPageBreadcrumbs(
  { params }: { params: GetPageBreadcrumbsParameters },
  session: ContentAccessActor
): Promise<GetPageBreadcrumbsResponse> {
  const breadcrumbs: Page[] = [];
  const visitedIds = new Set<string>();

  // Start with the current page. Pattern P: fetched by id, workspace membership asserted on
  // the row's own workspaceId inside the retriever (THOTH-042).
  const startingPage = await pageRetriever.retrievePage(params.id, session.user.id);
  await assertGrantAllowsContainerForSession(session, startingPage);

  // Traverse up the ancestor chain. Only `page` containers are added to the visible
  // breadcrumb trail; `data-source` containers are skipped over transparently so
  // traversal continues up to the page (or root page) above them.
  let currentContainer: Container | null = startingPage;

  while (currentContainer) {
    // Prevent circular references
    if (visitedIds.has(currentContainer.id)) {
      break;
    }
    visitedIds.add(currentContainer.id);

    if (currentContainer.type === 'page') {
      if (currentContainer.id !== startingPage.id) {
        const [visible] = await filterContainersByGrantForSession(session, [currentContainer]);
        if (!visible) break;
      }
      // Add current page to breadcrumb (will be reversed at the end)
      breadcrumbs.push({
        id: currentContainer.id,
        name: currentContainer.name,
        emoji: currentContainer.emoji || null,
        parentId: currentContainer.parentId || null,
        createdAt: currentContainer.createdAt,
        lastUpdated: currentContainer.lastUpdated,
        sortOrder: currentContainer.sortOrder ?? null,
        isPrivate: currentContainer.isPrivate,
        privateRootId: currentContainer.privateRootId ?? null,
      });

      // Pages nest directly via parentId.
      if (!currentContainer.parentId) {
        break;
      }

      // Pattern C: anchored on the starting page's own (already-authorised) workspace, not
      // the caller (THOTH-042).
      const containerRepository = await getContainerRepository();
      const parentContainer = await containerRepository.getOneByQuery(
        addWorkspaceIdToQuery(
          containerRepository.createQuery().eq('id', currentContainer.parentId),
          startingPage.workspaceId
        )
      );

      if (parentContainer?.deletedAt) {
        break;
      }

      currentContainer = parentContainer ?? null;
    } else {
      // Data sources have no `page` ancestor via parentId — look up the page hosting it
      // via its views instead.
      currentContainer = await findHostPageForDataSource(currentContainer.id, startingPage.workspaceId, session);
    }
  }

  // Reverse to get root -> current order
  return breadcrumbs.toReversed();
}
