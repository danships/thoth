import { getAdapter } from '@/lib/database/page-query-service/adapter';
import type { Container, PageRevision } from '@thoth/database/types';

type Options = {
  limit: number;
  cursor?: [timestamp: string, id: string];
} & (
  | { table: 'container'; workspaceId: string }
  | { table: 'page_revision'; containerId: string; target: 'all' | 'content' | 'values' }
);

export async function readDescendingPage(options: Options & { table: 'container' }): Promise<Container[]>;
export async function readDescendingPage(options: Options & { table: 'page_revision' }): Promise<PageRevision[]>;
export async function readDescendingPage(options: Options): Promise<Array<Container | PageRevision>> {
  const adapter = await getAdapter();
  const table = adapter.quoteTableName(options.table);
  const timestamp = options.table === 'container' ? 'lastUpdated' : 'createdAt';
  const conditions = [];
  const values: unknown[] = [];
  if (options.table === 'container') {
    conditions.push('workspaceId = ?', "type = 'page'", 'deletedAt IS NULL', "(parentId IS NULL OR parentId = '')");
    values.push(options.workspaceId);
  } else {
    conditions.push('containerId = ?');
    values.push(options.containerId);
    if (options.target !== 'all') {
      conditions.push('target = ?');
      values.push(options.target);
    }
  }
  if (options.cursor) {
    const [time, id] = options.cursor;
    conditions.push(`(${timestamp} < ? OR (${timestamp} = ? AND id < ?))`);
    values.push(time, time, id);
  }

  const rows = await adapter.runQuery(
    `SELECT id, contents FROM ${table} WHERE ${conditions.join(' AND ')}
     ORDER BY ${timestamp} DESC, id DESC LIMIT ?`,
    [...values, options.limit]
  );
  return rows.map(
    ({ id, contents }) =>
      ({
        ...(typeof contents === 'string' ? (JSON.parse(contents) as Record<string, unknown>) : contents),
        id,
      }) as Container | PageRevision
  );
}
