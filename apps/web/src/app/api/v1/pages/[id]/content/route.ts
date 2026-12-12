import { apiRoute } from '@/lib/api/route-wrapper';
import { pageRetriever } from '@/lib/database/retrievers/page-retriever';
import { assertGrantAllowsContainerForSession } from '@/lib/auth/access-grant';
import { scheduleNotifyPageChange } from '@/lib/webhooks/notify-service';
import { toWebhookActor } from '@/lib/webhooks/actor';
import { scheduleNotificationDispatch } from '@/lib/notifications/notify-service';
import { schedulePageSearchSync } from '@/lib/search/notify-service';
import { extractFileIdsFromContent, syncFileUsageForPage } from '@/lib/files/usage';
import { getLogger } from '@/lib/logger';
import { NotFoundError } from '@/lib/errors/not-found-error';
import { savePageWithRevision } from '@thoth/database';
import {
  GetPageContentParameters,
  getPageContentParametersSchema,
  GetPageContentResponse,
} from '@/types/api/endpoints/get-page-content';
import { setPageContentBodySchema, setPageContentParametersSchema } from '@/types/api/endpoints/set-page-content';
import { readPageContent } from '@/lib/api/server/read-page-content';

export const GET = apiRoute<GetPageContentResponse, undefined, GetPageContentParameters>(
  {
    expectedParamsSchema: getPageContentParametersSchema,
  },
  readPageContent
);

export const POST = apiRoute(
  {
    expectedBodySchema: setPageContentBodySchema,
    expectedParamsSchema: setPageContentParametersSchema,
  },
  async ({ params, body }, session) => {
    const page = await pageRetriever.retrievePage(params.id, session.user.id);
    await assertGrantAllowsContainerForSession(session, page, { mutating: true });

    const saved = await savePageWithRevision({
      page,
      target: 'content',
      content: body.content,
      author: session.user.id,
    });
    if (!saved) throw new NotFoundError('Page not found');
    const { page: updatedPage } = saved;

    // Reconcile file usage after the content is durably persisted. A failure here shouldn't fail
    // the whole request or skip the change notification — log and continue.
    try {
      await syncFileUsageForPage(params.id, session, extractFileIdsFromContent(body.content));
    } catch (error) {
      const logger = await getLogger();
      logger.error('pages.set-content.sync-file-usage-failed', { pageId: params.id, error });
    }

    scheduleNotifyPageChange('page.updated', updatedPage, toWebhookActor(session));
    scheduleNotificationDispatch('page.updated', updatedPage, toWebhookActor(session));
    schedulePageSearchSync(updatedPage);
  }
);
