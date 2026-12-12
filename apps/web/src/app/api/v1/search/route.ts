import { apiRoute } from '@/lib/api/route-wrapper';
import type { GetSearchResultsQuery, GetSearchResultsResponse } from '@/types/api';
import { getSearchResultsQuerySchema } from '@/types/api';
import { queryWorkspaceSearchResults } from '@/lib/api/server/search-workspace';

export const GET = apiRoute<GetSearchResultsResponse, GetSearchResultsQuery, {}, {}>(
  {
    expectedQuerySchema: getSearchResultsQuerySchema,
  },
  async ({ query }, session) => queryWorkspaceSearchResults(query, session)
);
