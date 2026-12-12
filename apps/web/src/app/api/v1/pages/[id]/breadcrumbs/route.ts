import { apiRoute } from '@/lib/api/route-wrapper';
import type { GetPageBreadcrumbsParameters, GetPageBreadcrumbsResponse } from '@/types/api';
import { getPageBreadcrumbsParametersSchema } from '@/types/api';
import { readPageBreadcrumbs } from '@/lib/api/server/read-page-breadcrumbs';

export const GET = apiRoute<GetPageBreadcrumbsResponse, {}, GetPageBreadcrumbsParameters>(
  {
    expectedParamsSchema: getPageBreadcrumbsParametersSchema,
  },
  readPageBreadcrumbs
);
