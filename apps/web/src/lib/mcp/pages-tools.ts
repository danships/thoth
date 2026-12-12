import { McpServer, type CallToolResult, type StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { listDeletedPages } from '@/lib/api/server/list-deleted-pages';
import { listPageApps } from '@/lib/api/server/list-page-apps';
import { listPageHistory } from '@/lib/api/server/list-page-history';
import { listPages } from '@/lib/api/server/list-pages';
import { readPageBreadcrumbs } from '@/lib/api/server/read-page-breadcrumbs';
import { readPageContent } from '@/lib/api/server/read-page-content';
import { readPageDetails } from '@/lib/api/server/read-page-details';
import { readPageRevision } from '@/lib/api/server/read-page-revision';
import { readPageTree } from '@/lib/api/server/read-page-tree';
import { queryWorkspaceSearchResults } from '@/lib/api/server/search-workspace';
import type { ContentAccessActor } from '@/lib/auth/session';
import { HttpError } from '@/lib/errors/http-error';
import { getLogger } from '@/lib/logger';
import {
  getDeletedPagesQuerySchema,
  getPageBreadcrumbsParametersSchema,
  getPageContentParametersSchema,
  getPageDetailsParametersSchema,
  getPageDetailsQuerySchema,
  getPageHistoryParametersSchema,
  getPageHistoryQuerySchema,
  getPageRevisionParametersSchema,
  getPagesQuerySchema,
  getPagesTreeQueryVariablesSchema,
  getSearchResultsQuerySchema,
  pageAppsParametersSchema,
  type GetPagesPagination,
} from '@/types/api';

const explicitBoolean = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');

function resultWithJson(body: Record<string, unknown>) {
  const text = JSON.stringify(body);
  const structuredContent = JSON.parse(text) as Record<string, unknown>;
  return { structuredContent, content: [{ type: 'text' as const, text }] };
}

function jsonResult(data: unknown, meta?: { pagination: GetPagesPagination }) {
  return resultWithJson({ data, ...meta });
}

function registerReadTool<Input>(
  server: McpServer,
  name: string,
  description: string,
  inputSchema: StandardSchemaWithJSON<unknown, Input>,
  read: (input: Input) => Promise<CallToolResult>
) {
  server.registerTool(
    name,
    { description, inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true } },
    async (input) => {
      try {
        return await read(input);
      } catch (error) {
        const status = error instanceof HttpError ? error.httpErrorCode : 500;
        const message = error instanceof HttpError && error.visibleError ? error.message : 'Something went wrong';
        if (status >= 500) {
          const logger = await getLogger();
          logger.error('Pages MCP tool failed', { tool: name, error });
        }
        return { isError: true, ...resultWithJson({ status, error: message }) };
      }
    }
  );
}

export function createPagesMcpServer(actor: ContentAccessActor) {
  const server = new McpServer({ name: 'thoth-pages', version: '1.0.0' });

  registerReadTool(
    server,
    'list_pages',
    'List child pages, data-source records, favorites, recent pages, or rows of a saved view. Saved views support inline JSON filters and sorts and an opaque pagination cursor.',
    getPagesQuerySchema.safeExtend({
      includeValues: explicitBoolean.default(false),
    }),
    async (query) => {
      let meta: { pagination: GetPagesPagination } | undefined;
      const data = await listPages(
        {
          query,
          paginateUnconfiguredViews: true,
          setResponseMeta: (value) => {
            meta = value;
          },
        },
        actor
      );
      return jsonResult(data, meta);
    }
  );
  registerReadTool(
    server,
    'get_page_tree',
    'List workspace root pages and child previews, or expand a parent page. Supply the returned cursor to continue listing roots.',
    getPagesTreeQueryVariablesSchema,
    async (query) => jsonResult(await readPageTree({ query }, actor))
  );
  registerReadTool(
    server,
    'list_deleted_pages',
    'List accessible workspace trash items still within the grace period.',
    getDeletedPagesQuerySchema,
    async (query) => jsonResult(await listDeletedPages({ query }, actor))
  );
  registerReadTool(
    server,
    'get_page',
    'Get a page by ID, with options for Markdown content, values, and editable columns.',
    getPageDetailsParametersSchema.extend(
      getPageDetailsQuerySchema.extend({
        includeContent: explicitBoolean.default(false),
        includeValues: explicitBoolean.default(false),
        includeColumns: explicitBoolean.default(false),
      }).shape
    ),
    async ({ id, ...query }) => jsonResult(await readPageDetails({ params: { id }, query }, actor))
  );
  registerReadTool(
    server,
    'get_page_content',
    'Get a page’s Markdown body in a JSON content field.',
    getPageContentParametersSchema,
    async (parameters) => jsonResult(await readPageContent({ params: parameters }, actor))
  );
  registerReadTool(
    server,
    'get_page_markdown',
    'Get a page’s raw Markdown body as text.',
    getPageContentParametersSchema,
    async (parameters) => {
      const { content } = await readPageContent({ params: parameters }, actor);
      return { content: [{ type: 'text', text: content }] };
    }
  );
  registerReadTool(
    server,
    'get_page_breadcrumbs',
    'Get the page’s breadcrumb trail from its root to the page.',
    getPageBreadcrumbsParametersSchema,
    async (parameters) => jsonResult(await readPageBreadcrumbs({ params: parameters }, actor))
  );
  registerReadTool(
    server,
    'list_page_history',
    'List revision summaries for a page. Supply a target filter or continue with the returned cursor.',
    getPageHistoryParametersSchema.extend(getPageHistoryQuerySchema.shape),
    async ({ id, ...query }) => jsonResult(await listPageHistory({ params: { id }, query }, actor))
  );
  registerReadTool(
    server,
    'get_page_revision',
    'Read a historical page revision and its diff against its previous revision.',
    getPageRevisionParametersSchema,
    async (parameters) => jsonResult(await readPageRevision({ params: parameters }, actor))
  );
  registerReadTool(
    server,
    'list_page_apps',
    'List apps connected or connectable to a page.',
    pageAppsParametersSchema,
    async (parameters) => jsonResult(await listPageApps({ params: parameters }, actor))
  );
  registerReadTool(
    server,
    'search_workspace',
    'Search pages or saved data views by text in a workspace.',
    getSearchResultsQuerySchema,
    async (query) => jsonResult(await queryWorkspaceSearchResults(query, actor))
  );

  return server;
}
