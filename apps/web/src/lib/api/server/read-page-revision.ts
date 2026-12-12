import { hasCompleteContentChain, readPageRevisionSnapshot } from '@thoth/database';
import { pageRetriever } from '@/lib/database/retrievers/page-retriever';
import { assertGrantAllowsContainerForSession } from '@/lib/auth/access-grant';
import { dataSourceRetriever } from '@/lib/database/retrievers/data-source-retriever';
import { NotFoundError } from '@/lib/errors/not-found-error';
import { reconstructAt, reconstructValuesAt } from '@thoth/shared';
import { type GetPageRevisionParameters, type GetPageRevisionResponse } from '@/types/api/endpoints/get-page-revision';
import type { ContentAccessActor } from '@/lib/auth/session';

export async function readPageRevision(
  { params }: { params: GetPageRevisionParameters },
  session: ContentAccessActor
): Promise<GetPageRevisionResponse> {
  const authorizedPage = await pageRetriever.retrievePage(params.id, session.user.id);
  await assertGrantAllowsContainerForSession(session, authorizedPage);

  const snapshot = await readPageRevisionSnapshot(authorizedPage, params.revisionId);
  if (!snapshot) {
    throw new NotFoundError('Revision not found', true);
  }
  const { page, revision, revisions } = snapshot;

  if (revision.target === 'content') {
    if (!hasCompleteContentChain(revisions, revision.id)) {
      throw new NotFoundError('Revision not found', true);
    }

    return {
      target: 'content',
      sequence: revision.sequence,
      content: reconstructAt(revisions, revision.sequence),
      previousContent: revision.previousSequence === null ? '' : reconstructAt(revisions, revision.previousSequence),
      isFirstRevision: revision.previousSequence === null,
    };
  }

  // Column names are looked up live from the parent Data Source (not versioned alongside
  // values) — the parent may be a plain page rather than a Data Source, in which case there
  // are no columns to label with.
  let columns: Array<{ id: string; name: string }> = [];
  if (page.parentId) {
    try {
      const dataSource = await dataSourceRetriever.retrieveDataSource(page.parentId, session.user.id);
      columns = dataSource.columns.map((column) => ({ id: column.id, name: column.name }));
    } catch (error) {
      if (!(error instanceof NotFoundError)) {
        throw error;
      }
    }
  }

  return {
    target: 'values',
    sequence: revision.sequence,
    values: reconstructValuesAt(page.values ?? {}, revisions, revision.sequence),
    previousValues:
      revision.previousSequence === null
        ? {}
        : reconstructValuesAt(page.values ?? {}, revisions, revision.previousSequence),
    isFirstRevision: revision.previousSequence === null,
    columns,
  };
}
