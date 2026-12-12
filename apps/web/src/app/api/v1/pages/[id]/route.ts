import { apiRoute } from '@/lib/api/route-wrapper';
import { getContainerRepository } from '@/lib/database';
import { cascadeSoftDeletePage } from '@/lib/database/soft-delete-service';
import { cascadeSetPagePrivate } from '@/lib/database/page-visibility-service';
import { pageRetriever } from '@/lib/database/retrievers/page-retriever';
import { assertGrantAllowsContainerForSession } from '@/lib/auth/access-grant';
import { getLogger } from '@/lib/logger';
import { scheduleNotifyPageChange } from '@/lib/webhooks/notify-service';
import { toWebhookActor } from '@/lib/webhooks/actor';
import { scheduleNotificationDispatch } from '@/lib/notifications/notify-service';
import { schedulePageSearchSync, scheduleWorkspaceSearchReconcile } from '@/lib/search/notify-service';
import type {
  DeletePageParameters,
  GetPageDetailsParameters,
  GetPageDetailsQuery,
  GetPageDetailsResponse,
  UpdatePageBody,
  UpdatePageParameters,
  UpdatePageResponse,
} from '@/types/api';
import {
  deletePageParametersSchema,
  getPageDetailsParametersSchema,
  getPageDetailsQuerySchema,
  updatePageBodySchema,
  updatePageParametersSchema,
} from '@/types/api';
import { readPageDetails } from '@/lib/api/server/read-page-details';

export const GET = apiRoute<GetPageDetailsResponse, GetPageDetailsQuery, GetPageDetailsParameters>(
  {
    expectedParamsSchema: getPageDetailsParametersSchema,
    expectedQuerySchema: getPageDetailsQuerySchema,
  },
  readPageDetails
);

export const PATCH = apiRoute<UpdatePageResponse, undefined, UpdatePageParameters, UpdatePageBody>(
  {
    expectedBodySchema: updatePageBodySchema,
    expectedParamsSchema: updatePageParametersSchema,
  },
  async ({ body, params }, session) => {
    const containerRepository = await getContainerRepository();

    // Verify the page exists and is accessible; content is scoped by workspace membership +
    // grant, not creator (THOTH-042).
    const existingPage = await pageRetriever.retrievePage(params.id, session.user.id);
    await assertGrantAllowsContainerForSession(session, existingPage, { mutating: true });

    const filteredBody: Partial<typeof existingPage> = {};
    if (body.name !== undefined) {
      filteredBody.name = body.name.trim();
    }
    if (body.emoji !== undefined) {
      filteredBody.emoji = body.emoji;
    }
    if (body.cover !== undefined) {
      filteredBody.cover = body.cover;
    }

    let affectedPageCount: number | undefined;
    let updatedPage = existingPage;

    if (body.isPrivate !== undefined && body.isPrivate !== existingPage.isPrivate) {
      const result = await cascadeSetPagePrivate(existingPage, body.isPrivate);
      affectedPageCount = result.affectedPageCount;

      const logger = await getLogger();
      logger.info('page.private.set', {
        actorUserId: session.user.id,
        pageId: existingPage.id,
        workspaceId: existingPage.workspaceId,
        isPrivate: body.isPrivate,
        affectedPageCount,
      });

      // `cascadeSetPagePrivate` persists the root's own isPrivate/privateRootId internally —
      // re-fetch so the name/emoji/cover merge and final `update()` call below don't stomp on
      // that write with a stale `existingPage` snapshot.
      updatedPage = await pageRetriever.retrievePage(params.id, session.user.id);
    }

    const finalPage = await containerRepository.update({
      ...updatedPage,
      ...filteredBody,
      lastUpdated: new Date().toISOString(),
    });

    scheduleNotifyPageChange('page.updated', finalPage, toWebhookActor(session));
    scheduleNotificationDispatch('page.updated', finalPage, toWebhookActor(session));
    if (affectedPageCount === undefined) {
      schedulePageSearchSync(finalPage);
    } else {
      scheduleWorkspaceSearchReconcile(finalPage.workspaceId);
    }

    return {
      id: finalPage.id,
      name: finalPage.name,
      emoji: 'emoji' in finalPage ? finalPage.emoji : null,
      cover: 'cover' in finalPage ? (finalPage.cover ?? null) : null,
      lastUpdated: finalPage.lastUpdated,
      createdAt: finalPage.createdAt,
      parentId: finalPage.parentId || null,
      sortOrder: finalPage.sortOrder ?? null,
      isPrivate: finalPage.isPrivate,
      privateRootId: finalPage.privateRootId ?? null,
      ...(affectedPageCount !== undefined && { affectedPageCount }),
    } satisfies UpdatePageResponse;
  }
);

export const DELETE = apiRoute<void, undefined, DeletePageParameters, {}>(
  {
    expectedParamsSchema: deletePageParametersSchema,
  },
  async ({ params }, session) => {
    const page = await pageRetriever.retrievePage(params.id, session.user.id);
    await assertGrantAllowsContainerForSession(session, page, { mutating: true });

    const result = await cascadeSoftDeletePage(page, session.user.id);

    const logger = await getLogger();
    logger.info('page.delete', {
      actorUserId: session.user.id,
      pageId: page.id,
      workspaceId: page.workspaceId,
      deletedPageCount: result.deletedPageCount,
      deletedViewCount: result.deletedViewCount,
    });

    scheduleWorkspaceSearchReconcile(page.workspaceId);
  }
);
