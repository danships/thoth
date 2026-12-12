import { apiRoute } from '@/lib/api/route-wrapper';
import type { GetDeletedPagesQuery, GetDeletedPagesResponse } from '@/types/api';
import { getDeletedPagesQuerySchema } from '@/types/api';
import { listDeletedPages } from '@/lib/api/server/list-deleted-pages';

export const GET = apiRoute<GetDeletedPagesResponse, GetDeletedPagesQuery, {}, {}>(
  {
    expectedQuerySchema: getDeletedPagesQuerySchema,
    disallowApiKey: true,
  },
  listDeletedPages
);
