import { apiRoute } from '@/lib/api/route-wrapper';
import { getContainerRepository, getWorkspaceRepository } from '@/lib/database';
import { registerContainerAccessForNewPage } from '@/lib/database/container-access-service';
import { resolveDefaultWorkspaceId } from '@/lib/database/resolve-workspace';
import { assertWorkspaceAccess } from '@/lib/api/server/workspace-access';
import {
  assertGrantAllowsContainerForSession,
  assertGrantAllowsWrite,
  memberToAccessGrant,
} from '@/lib/auth/access-grant';
import { getMaxSiblingSortOrder, getMinSiblingSortOrder } from '@/lib/database/sort-order-service';
import { generateKeyBetween } from 'fractional-indexing';
import { scheduleNotifyPageChange } from '@/lib/webhooks/notify-service';
import { toWebhookActor } from '@/lib/webhooks/actor';
import { scheduleNotificationDispatch } from '@/lib/notifications/notify-service';
import { schedulePageSearchSync } from '@/lib/search/notify-service';
import { NotFoundError } from '@/lib/errors/not-found-error';
import type { CreatePageBody, CreatePageResponse, GetPagesQuery, GetPagesResponse } from '@/types/api';
import { createPageBodySchema, getPagesQuerySchema } from '@/types/api';
import { listPages } from '@/lib/api/server/list-pages';

export const GET = apiRoute<GetPagesResponse, GetPagesQuery, {}, {}>(
  {
    expectedQuerySchema: getPagesQuerySchema,
  },
  listPages
);

export const POST = apiRoute<CreatePageResponse, {}, {}, CreatePageBody>(
  {
    expectedBodySchema: createPageBodySchema,
  },
  async ({ body }, session) => {
    if (!body) {
      throw new Error('Body is required');
    }

    const containerRepository = await getContainerRepository();

    let workspaceId: string;
    let parentId: string | null = null;
    let parentType: 'page' | 'data-source' | null = null;

    if (body.parentId) {
      // Derive the workspace from the parent entity rather than trusting a client-supplied
      // `workspaceId` — fetch the parent by id, authorize against its own `workspaceId`, and
      // stamp the new child with the same one. The parent can be either another page (nested
      // pages) or a data source (rows added inline from a data view's table), so we can't
      // filter the lookup down to `type: 'page'` alone.
      const parentContainer = await containerRepository.getOneByQuery(
        containerRepository.createQuery().eq('id', body.parentId)
      );

      if (
        !parentContainer ||
        parentContainer.deletedAt ||
        (parentContainer.type !== 'page' && parentContainer.type !== 'data-source')
      ) {
        throw new NotFoundError('Parent page not found or access denied');
      }

      // Content is scoped by workspace membership + grant, not creator (THOTH-042): membership
      // is asserted here, and mutation (write) permission against the parent container itself
      // is enforced below so a read-only-scoped member/App can't add children under a container
      // they can't write to.
      await assertWorkspaceAccess(session.user.id, parentContainer.workspaceId);
      await assertGrantAllowsContainerForSession(session, parentContainer, { mutating: true });

      workspaceId = parentContainer.workspaceId;
      parentId = body.parentId;
      parentType = parentContainer.type;
    } else {
      // Root-level page: no existing entity to derive the workspace from — enforce write
      // permission against the caller's own workspace-level grant instead (THOTH-042), so a
      // read-only-scoped member/App can't create new root pages.
      workspaceId = body.workspaceId ?? (await resolveDefaultWorkspaceId(session.user.id));
      const member = await assertWorkspaceAccess(session.user.id, workspaceId);
      const grant = session.appContext ? session.appContext.accessGrant : await memberToAccessGrant(member);
      assertGrantAllowsWrite(grant);
    }

    const workspaceRepository = await getWorkspaceRepository();
    const workspace = await workspaceRepository.getOneByQuery(workspaceRepository.createQuery().eq('id', workspaceId));
    if (!workspace) {
      throw new NotFoundError('Workspace not found');
    }

    // Only parented pages (child pages, data-source rows) are manually ordered (THOTH-036) —
    // root pages (`parentId === null`) keep `sortOrder: null`. Nested child pages prepend so
    // they are immediately visible, while data-source rows append to match the table's bottom
    // "New page name" input.
    let sortOrder: string | null = null;
    if (parentId && parentType === 'data-source') {
      const maxSiblingSortOrder = await getMaxSiblingSortOrder(workspaceId, parentId);
      sortOrder = generateKeyBetween(maxSiblingSortOrder, null);
    } else if (parentId) {
      const minSiblingSortOrder = await getMinSiblingSortOrder(workspaceId, parentId);
      sortOrder = generateKeyBetween(null, minSiblingSortOrder);
    }

    // Create the page container with the provided data
    const pageData = {
      name: body.name,
      emoji: body.emoji || null,
      type: 'page' as const,
      parentId,
      workspaceId: workspace.id,
      userId: session.user.id,
      lastUpdated: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      deletedAt: null,
      deletedRootId: null,
      sortOrder,
      isPrivate: false,
      privateRootId: null,
    };

    const createdPage = await containerRepository.create(pageData);

    // Every root-level (and nested) page gets a `ContainerAccess` row for its owning user at
    // creation time, so the root-list pagination in `GET /pages/tree` can be driven entirely
    // off this table.
    await registerContainerAccessForNewPage(createdPage, session.user.id);

    scheduleNotifyPageChange('page.created', createdPage, toWebhookActor(session));
    scheduleNotificationDispatch('page.created', createdPage, toWebhookActor(session));
    schedulePageSearchSync(createdPage);

    const returnValue: CreatePageResponse = {
      id: createdPage.id,
      name: createdPage.name,
      emoji: 'emoji' in createdPage ? createdPage.emoji : null,
      cover: 'cover' in createdPage ? (createdPage.cover ?? null) : null,
      parentId: createdPage.parentId || null,
      sortOrder: createdPage.sortOrder ?? null,
      isPrivate: createdPage.isPrivate,
      privateRootId: createdPage.privateRootId ?? null,
      createdAt: createdPage.createdAt,
      lastUpdated: createdPage.lastUpdated,
    };

    return returnValue;
  }
);
