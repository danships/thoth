import { readDescendingPage } from './read-descending-page';
import { pageRetriever } from '@/lib/database/retrievers/page-retriever';
import { assertGrantAllowsContainerForSession } from '@/lib/auth/access-grant';
import {
  type GetPageHistoryParameters,
  type GetPageHistoryQuery,
  type GetPageHistoryResponse,
  type PageHistoryRevisionSummary,
} from '@/types/api/endpoints/get-page-history';
import type { PageRevision } from '@thoth/database/types';
import type { ContentAccessActor } from '@/lib/auth/session';

// Cursor encodes the last-seen row's sort key (`createdAt` then `id` as a tiebreaker) so paging
// is stable even when multiple revisions share a millisecond-resolution timestamp.
function encodeCursor(revision: Pick<PageRevision, 'createdAt' | 'id'>): string {
  return Buffer.from(JSON.stringify([revision.createdAt, revision.id])).toString('base64url');
}

function decodeCursor(cursor: string): [string, string] | null {
  try {
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      Array.isArray(decoded) &&
      decoded.length === 2 &&
      typeof decoded[0] === 'string' &&
      typeof decoded[1] === 'string'
    ) {
      return [decoded[0], decoded[1]];
    }
    return null;
  } catch {
    return null;
  }
}

function toSummary(revision: PageRevision): PageHistoryRevisionSummary {
  const summary: PageHistoryRevisionSummary = {
    id: revision.id,
    sequence: revision.sequence,
    target: revision.target,
    createdAt: revision.createdAt,
    author: revision.author,
    kind: revision.kind,
    consolidated: revision.consolidated,
    charsAdded: revision.charsAdded,
    charsRemoved: revision.charsRemoved,
  };
  if (revision.target === 'values' && revision.valuesBefore) {
    try {
      summary.changedColumns = Object.keys(JSON.parse(revision.valuesBefore) as Record<string, unknown>);
    } catch {
      // Malformed `valuesBefore` shouldn't break the whole history list — fall back to an empty
      // set of changed columns for this one row.
      summary.changedColumns = [];
    }
  }
  return summary;
}

export async function listPageHistory(
  { params, query }: { params: GetPageHistoryParameters; query: GetPageHistoryQuery },
  session: ContentAccessActor
): Promise<GetPageHistoryResponse> {
  const page = await pageRetriever.retrievePage(params.id, session.user.id);
  await assertGrantAllowsContainerForSession(session, page);

  const cursor = query.cursor ? decodeCursor(query.cursor) : null;

  const pageSlice = await readDescendingPage({
    table: 'page_revision',
    containerId: params.id,
    target: query.target,
    limit: query.limit + 1,
    ...(cursor ? { cursor } : {}),
  });
  const hasMore = pageSlice.length > query.limit;
  const pageRevisions = pageSlice.slice(0, query.limit);

  return {
    revisions: pageRevisions.map((revision) => toSummary(revision)),
    nextCursor: hasMore && pageRevisions.length > 0 ? encodeCursor(pageRevisions.at(-1)!) : null,
  };
}
