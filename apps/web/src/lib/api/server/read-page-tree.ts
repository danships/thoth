import { getContainerRepository, getDataViewRepository } from '@/lib/database';
import { addWorkspaceIdToQuery } from '@/lib/database/helpers';
import { sortByManualOrder } from '@/lib/database/sort-order-service';
import { resolveDefaultWorkspaceId } from '@/lib/database/resolve-workspace';
import { assertContentAccess, assertWorkspaceAccess } from '@/lib/api/server/workspace-access';
import {
  filterContainersByGrant,
  filterContainersByGrantForSession,
  memberToAccessGrant,
  type AccessGrant,
} from '@/lib/auth/access-grant';
import { NotFoundError } from '@/lib/errors/not-found-error';
import type { Container } from '@thoth/database/types';
import type { GetPagesTreeQueryVariables, GetPagesTreeResponse, PagesTreeCursor, Page, DataView } from '@/types/api';
import { PAGES_TREE_DEFAULT_LIMIT, CHILD_PREVIEW_LIMIT } from '@/types/api';
import type { ContentAccessActor } from '@/lib/auth/session';
import { encodePageTreeCursor, decodePageTreeCursor } from './page-tree-cursor';
import { readDescendingPage } from './read-descending-page';

const MAX_BATCHES = 50;

function boundary(row: Container): PagesTreeCursor {
  return { lastUpdated: row.lastUpdated, containerId: row.id };
}

async function fetchRootContainerPage(
  workspaceId: string,
  grant: AccessGrant,
  limit: number,
  initialCursor?: PagesTreeCursor
): Promise<{ rows: Container[]; cursor?: PagesTreeCursor; confidential?: boolean }> {
  const rows: Container[] = [];
  let cursor = initialCursor;
  const batchSize = limit + 1;

  for (let batchNumber = 0; batchNumber < MAX_BATCHES; batchNumber += 1) {
    const batch = await readDescendingPage({
      table: 'container',
      workspaceId,
      limit: batchSize + 1,
      ...(cursor ? { cursor: [cursor.lastUpdated, cursor.containerId] } : {}),
    });
    const scanned = batch.slice(0, batchSize);
    rows.push(...(await filterContainersByGrant(grant, scanned)));
    if (rows.length > limit) {
      return { rows: rows.slice(0, limit), cursor: boundary(rows[limit - 1]!) };
    }
    if (batch.length <= batchSize) {
      return { rows };
    }
    cursor = boundary(scanned.at(-1)!);
  }

  return { rows, cursor: cursor!, confidential: true };
}

export async function readPageTree(
  { query }: { query: GetPagesTreeQueryVariables },
  session: ContentAccessActor
): Promise<GetPagesTreeResponse> {
  const containerRepository = await getContainerRepository();
  const limit = query?.limit ?? PAGES_TREE_DEFAULT_LIMIT;

  let containers: Container[];
  let workspaceId: string;
  let pagination: GetPagesTreeResponse['pagination'];

  if (query?.parentId) {
    // Expanding a specific node: derive the workspace from the parent entity (rather than
    // trusting a client-supplied `workspaceId`) and authorize against it.
    const parent = await containerRepository.getOneByQuery(
      containerRepository.createQuery().eq('id', query.parentId).eq('type', 'page')
    );
    if (!parent || parent.type !== 'page' || parent.deletedAt) {
      throw new NotFoundError('Parent page not found');
    }
    await assertContentAccess(session, parent);
    workspaceId = parent.workspaceId;

    // this listing remains fully unpaginated, per the explicit out-of-scope decision for
    // child listings in this ticket. Content is scoped by workspace membership + grant, not
    // creator (THOTH-042) — anchored on the parent's own (already-authorised) workspace.
    // Manual order (THOTH-036) is the default for child listings — `sortOrder asc` (root list
    // ordering is unchanged and stays out of scope, see `fetchRootContainerPage` below).
    containers = await containerRepository.getByQuery(
      addWorkspaceIdToQuery(containerRepository.createQuery(), parent.workspaceId)
        .eq('type', 'page')
        .eq('parentId', query.parentId)
        .sort('sortOrder', 'asc')
    );
    containers = sortByManualOrder(
      await filterContainersByGrantForSession(
        session,
        containers.filter((container) => !container.deletedAt)
      )
    );
    pagination = { nextCursor: null, hasMore: false };
  } else {
    // Root list: no existing entity to derive the workspace from, so `workspaceId` is
    // required here (falling back to the caller's default workspace for backwards
    // compatibility with pre-multi-workspace clients).
    workspaceId = query?.workspaceId ?? (await resolveDefaultWorkspaceId(session.user.id));
    const member = await assertWorkspaceAccess(session.user.id, workspaceId);
    const grant = session.appContext?.accessGrant ?? (await memberToAccessGrant(member));
    if (grant.workspaceId !== workspaceId) throw new NotFoundError('Workspace not found');
    const cursorContext = JSON.stringify([session.user.id, workspaceId, session.appContext?.appId]);
    const cursor = query?.cursor ? await decodePageTreeCursor(query.cursor, cursorContext) : undefined;
    const result = await fetchRootContainerPage(workspaceId, grant, limit, cursor);
    containers = result.rows;
    pagination = {
      nextCursor: result.cursor
        ? await encodePageTreeCursor(result.cursor, cursorContext, result.confidential ?? false)
        : null,
      hasMore: Boolean(result.cursor),
    };
  }

  // Separate containers that have views from those that don't
  const containersWithViews = containers.filter(
    (container) => container.type === 'page' && 'views' in container && container.views && container.views.length > 0
  );
  const parentIds = containers.map((container) => container.id).filter(Boolean);

  // Query for child pages only for containers without views. Fetched unbounded (no per-parent
  // DB limit, since SuperSave's `in` query can't express a per-group limit) and then capped to
  // CHILD_PREVIEW_LIMIT per parent in application code below, with overflow tracked so the UI
  // can show a "more inside" indicator instead of paginating child listings. Content is scoped
  // by workspace membership + grant, not creator (THOTH-042); every container here was already
  // resolved to a single, already-authorised `workspaceId` above (Pattern C).
  const databaseChildren =
    parentIds.length > 0
      ? await filterContainersByGrantForSession(
          session,
          await containerRepository.getByQuery(
            containerRepository
              .createQuery()
              .eq('workspaceId', workspaceId)
              .in('parentId', parentIds)
              .sort('sortOrder', 'asc')
          )
        )
      : [];
  const visibleChildren = sortByManualOrder(
    databaseChildren.filter((child) => !child.deletedAt && child.type === 'page')
  );

  const childCountByParent = new Map<string, number>();
  for (const child of visibleChildren) {
    if (!child.parentId) {
      continue;
    }
    childCountByParent.set(child.parentId, (childCountByParent.get(child.parentId) ?? 0) + 1);
  }

  // Fetch views for containers that have them
  const dataViewRepository = await getDataViewRepository();
  const allViewIds = containersWithViews.flatMap((container) =>
    container.type === 'page' && 'views' in container ? (container.views ?? []) : []
  );

  const viewsMap = new Map<string, Awaited<ReturnType<typeof dataViewRepository.getByQuery>>[number]>();
  if (allViewIds.length > 0) {
    const views = await dataViewRepository.getByQuery(
      dataViewRepository.createQuery().eq('workspaceId', workspaceId).in('id', allViewIds)
    );
    for (const view of await filterContainersByGrantForSession(
      session,
      views.filter((candidate) => !candidate.deletedAt)
    )) {
      viewsMap.set(view.id, view);
    }
  }

  return {
    branches: containers.map((container) => {
      const hasViews =
        container.type === 'page' && 'views' in container && container.views && container.views.length > 0;

      // Children always contains only pages, capped to CHILD_PREVIEW_LIMIT for preview.
      const children: Array<{ page: Page }> = visibleChildren
        .filter((child) => child.parentId === container.id)
        .slice(0, CHILD_PREVIEW_LIMIT)
        .map((child): { page: Page } => ({
          page: {
            id: child.id,
            name: child.name,
            emoji: 'emoji' in child ? child.emoji || null : null,
            lastUpdated: child.lastUpdated,
            createdAt: child.createdAt,
            parentId: child.parentId || null,
            sortOrder: child.sortOrder ?? null,
            isPrivate: child.isPrivate,
            privateRootId: child.privateRootId ?? null,
          },
        }));

      const hasMoreChildren = (childCountByParent.get(container.id) ?? 0) > CHILD_PREVIEW_LIMIT;

      // Views are in a separate field
      let views: DataView[] = [];
      if (hasViews && 'views' in container) {
        const containerViewIds = container.views ?? [];
        views = containerViewIds
          .map((viewId) => viewsMap.get(viewId))
          .filter((view): view is NonNullable<typeof view> => view !== undefined)
          .map((view): DataView => ({
            id: view.id,
            name: view.name,
            lastUpdated: view.lastUpdated,
            createdAt: view.createdAt,
            dataSourceId: view.dataSourceId,
            filters: view.filters,
            sorts: view.sorts,
            columns: view.columns,
            columnLayout: view.columnLayout,
          }));
      }

      return {
        page: {
          id: container.id,
          name: container.name,
          emoji: 'emoji' in container ? container.emoji || null : null,
          lastUpdated: container.lastUpdated,
          createdAt: container.createdAt,
          parentId: container.parentId || null,
          sortOrder: container.sortOrder ?? null,
          isPrivate: container.isPrivate,
          privateRootId: container.privateRootId ?? null,
        },
        children,
        ...(hasMoreChildren && { hasMoreChildren }),
        views,
      };
    }),
    pagination,
  };
}
