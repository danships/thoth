import { apiRoute } from '@/lib/api/route-wrapper';
import { getContainerRepository, getPageRevisionRepository } from '@/lib/database';
import { pageRetriever } from '@/lib/database/retrievers/page-retriever';
import { assertGrantAllowsContainerForSession } from '@/lib/auth/access-grant';
import { NotFoundError } from '@/lib/errors/not-found-error';
import { scheduleNotifyPageChange } from '@/lib/webhooks/notify-service';
import { toWebhookActor } from '@/lib/webhooks/actor';
import { scheduleNotificationDispatch } from '@/lib/notifications/notify-service';
import { schedulePageSearchSync } from '@/lib/search/notify-service';
import { savePageWithRevision } from '@thoth/database';
import {
  restorePageRevisionParametersSchema,
  type RestorePageRevisionParameters,
  type RestorePageRevisionResponse,
} from '@/types/api/endpoints/restore-page-revision';

export const POST = apiRoute<RestorePageRevisionResponse, undefined, RestorePageRevisionParameters>(
  {
    expectedParamsSchema: restorePageRevisionParametersSchema,
  },
  async ({ params }, session) => {
    const page = await pageRetriever.retrievePage(params.id, session.user.id);
    await assertGrantAllowsContainerForSession(session, page, { mutating: true });

    const repository = await getPageRevisionRepository();
    const revision = await repository.getOneByQuery(
      repository.createQuery().eq('id', params.revisionId).eq('containerId', page.id)
    );
    if (!revision) throw new NotFoundError('Revision not found', true);

    // Keep removed data source columns out of restored values.
    let validColumnIds: Set<string> | undefined;
    if (revision.target === 'values' && page.parentId) {
      const containerRepository = await getContainerRepository();
      const parent = await containerRepository.getOneByQuery(
        containerRepository.createQuery().eq('id', page.parentId).eq('workspaceId', page.workspaceId)
      );
      if (parent?.type === 'data-source') {
        validColumnIds = new Set(parent.columns.map((column) => column.id));
      }
    }

    const saved = await savePageWithRevision({
      page,
      author: session.user.id,
      target: revision.target,
      restore: { id: revision.id, ...(validColumnIds ? { validColumnIds } : {}) },
    });
    if (!saved) throw new NotFoundError('Revision not found', true);
    const { page: updatedPage } = saved;

    scheduleNotifyPageChange('page.updated', updatedPage, toWebhookActor(session));
    scheduleNotificationDispatch('page.updated', updatedPage, toWebhookActor(session));
    schedulePageSearchSync(updatedPage);

    return { target: revision.target, sequence: saved.sequence ?? revision.sequence };
  }
);
