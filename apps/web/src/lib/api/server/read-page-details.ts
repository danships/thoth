import { getContainerAccessRepository, getContainerRepository, getDataViewRepository } from '@/lib/database';
import { addUserIdToQuery, addWorkspaceIdToQuery } from '@/lib/database/helpers';
import { pageRetriever } from '@/lib/database/retrievers/page-retriever';
import { pageColumnRetriever } from '@/lib/database/retrievers/page-column-retriever';
import { assertGrantAllowsContainerForSession, filterContainersByGrantForSession } from '@/lib/auth/access-grant';
import type { GetPageDetailsParameters, GetPageDetailsQuery, GetPageDetailsResponse } from '@/types/api';
import type { ContentAccessActor } from '@/lib/auth/session';

export async function readPageDetails(
  { params, query }: { params: GetPageDetailsParameters; query: GetPageDetailsQuery },
  session: ContentAccessActor
): Promise<GetPageDetailsResponse> {
  const page = await pageRetriever.retrievePage(params.id, session.user.id);
  await assertGrantAllowsContainerForSession(session, page);

  // fetch the linked views
  const dataViewRepository = await getDataViewRepository();
  let linkedViews: GetPageDetailsResponse['views'] = [];
  if (page.views && page.views.length > 0) {
    // Pattern C: anchored on the already-authorised page's own workspace, not creator
    // (THOTH-042).
    const fetchedViews = await dataViewRepository.getByQuery(
      addWorkspaceIdToQuery(dataViewRepository.createQuery(), page.workspaceId).in('id', page.views)
    );
    const visibleViews = await filterContainersByGrantForSession(
      session,
      fetchedViews.filter((view) => !view.deletedAt)
    );
    linkedViews = visibleViews.map((view) => ({
      id: view.id,
      name: view.name,
      dataSourceId: view.dataSourceId,
      createdAt: view.createdAt,
      lastUpdated: view.lastUpdated,
      filters: view.filters,
      sorts: view.sorts,
      columns: view.columns,
      columnLayout: view.columnLayout,
    }));
  }

  // Look up the per-user starred status for this page, same lookup pattern as
  // `POST /pages/:id/access`. `false` if no ContainerAccess row exists yet. Per-user state —
  // stays scoped by userId (THOTH-042, Category B).
  const containerAccessRepository = await getContainerAccessRepository();
  const containerAccess = await containerAccessRepository.getOneByQuery(
    addUserIdToQuery(containerAccessRepository.createQuery().eq('containerId', page.id), session.user.id)
  );

  // Bounded existence check only — used purely to decide whether the "Sub Pages" tab is
  // shown, so we never fetch (or return) the full child list here. Content is scoped by
  // workspace membership + grant, not creator (THOTH-042).
  const containerRepository = await getContainerRepository();
  const childPage = await containerRepository.getOneByQuery(
    addWorkspaceIdToQuery(
      containerRepository.createQuery().eq('parentId', page.id).eq('type', 'page').eq('deletedAt', null),
      page.workspaceId
    )
  );

  const returnValue: GetPageDetailsResponse = {
    page: {
      id: page.id,
      name: page.name,
      emoji: page.emoji || null,
      cover: page.cover ?? null,
      lastUpdated: page.lastUpdated,
      createdAt: page.createdAt,
      parentId: page.parentId || null,
      sortOrder: page.sortOrder ?? null,
      isPrivate: page.isPrivate,
      privateRootId: page.privateRootId ?? null,
    },
    starred: containerAccess?.starred ?? false,
    hasChildren: Boolean(childPage),
  };

  if (linkedViews.length > 0) {
    returnValue.views = linkedViews;
  }

  if (query.includeContent) {
    returnValue.content = page.content ?? '';
  }
  if (query.includeValues) {
    returnValue.values = page.values ?? {};
  }

  if (query.includeColumns) {
    const columns = await pageColumnRetriever.retrieveEditableColumns(page, session.user.id);
    if (columns.length > 0) {
      returnValue.columns = columns;
    }
  }

  return returnValue;
}
