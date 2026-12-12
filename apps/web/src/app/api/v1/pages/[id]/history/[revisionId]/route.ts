import { apiRoute } from '@/lib/api/route-wrapper';
import {
  getPageRevisionParametersSchema,
  type GetPageRevisionParameters,
  type GetPageRevisionResponse,
} from '@/types/api/endpoints/get-page-revision';
import { readPageRevision } from '@/lib/api/server/read-page-revision';

export const GET = apiRoute<GetPageRevisionResponse, undefined, GetPageRevisionParameters>(
  {
    expectedParamsSchema: getPageRevisionParametersSchema,
  },
  readPageRevision
);
