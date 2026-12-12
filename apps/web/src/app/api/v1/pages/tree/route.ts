import { apiRoute } from '@/lib/api/route-wrapper';
import type { GetPagesTreeQueryVariables, GetPagesTreeResponse } from '@/types/api';
import { getPagesTreeQueryVariablesSchema } from '@/types/api';
import { readPageTree } from '@/lib/api/server/read-page-tree';

export const GET = apiRoute<GetPagesTreeResponse, GetPagesTreeQueryVariables, {}>(
  {
    expectedQuerySchema: getPagesTreeQueryVariablesSchema,
  },
  readPageTree
);
