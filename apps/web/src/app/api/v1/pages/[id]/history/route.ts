import { apiRoute } from '@/lib/api/route-wrapper';
import {
  getPageHistoryParametersSchema,
  getPageHistoryQuerySchema,
  type GetPageHistoryParameters,
  type GetPageHistoryQuery,
  type GetPageHistoryResponse,
} from '@/types/api/endpoints/get-page-history';
import { listPageHistory } from '@/lib/api/server/list-page-history';

export const GET = apiRoute<GetPageHistoryResponse, GetPageHistoryQuery, GetPageHistoryParameters>(
  {
    expectedParamsSchema: getPageHistoryParametersSchema,
    expectedQuerySchema: getPageHistoryQuerySchema,
  },
  listPageHistory
);
