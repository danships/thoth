import { pageRetriever } from '@/lib/database/retrievers/page-retriever';
import { assertGrantAllowsContainerForSession } from '@/lib/auth/access-grant';
import { GetPageContentParameters, GetPageContentResponse } from '@/types/api/endpoints/get-page-content';
import type { ContentAccessActor } from '@/lib/auth/session';

export async function readPageContent(
  { params }: { params: GetPageContentParameters },
  session: ContentAccessActor
): Promise<GetPageContentResponse> {
  const page = await pageRetriever.retrievePage(params.id, session.user.id);
  await assertGrantAllowsContainerForSession(session, page);

  return {
    content: 'content' in page ? (page.content ?? '') : '',
  };
}
