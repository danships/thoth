import { randomBytes } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { reconstructAt, reconstructValuesAt } from '@thoth/shared';
import { getDatabase } from '../repositories.js';
import type { PageContainer, PageRevision } from '../types.js';
import type { PageValue } from '../schemas/entities/container.js';
import { planContentRevision, planValuesRevision, type RevisionWrite } from './revision-service.js';

type SaveInput = {
  page: PageContainer;
  author: string;
} & (
  | { target: 'content'; content: string }
  | { target: 'values'; values: Record<string, PageValue> }
  | { target: PageRevision['target']; restore: { id: string; validColumnIds?: ReadonlySet<string> } }
);

type ValueChanges = Record<string, { previous: PageValue | null; new: PageValue | null }>;
type StoredRow = { id: string; contents: string | Record<string, unknown> };
type Statement = { sql: string; parameters: string[] };

function fromRow<T>(row: StoredRow): T {
  const contents = typeof row.contents === 'string' ? JSON.parse(row.contents) : row.contents;
  return { ...contents, id: row.id } as T;
}

function toContents<T extends { id?: string }>(record: T): string {
  const { id: _id, ...contents } = record;
  return JSON.stringify(contents);
}

function revisionStatement({ id, row }: RevisionWrite): Statement {
  return id
    ? { sql: 'UPDATE page_revision SET contents = ? WHERE id = ?', parameters: [toContents({ ...row, id }), id] }
    : {
        sql: 'INSERT INTO page_revision (id, contents) VALUES (?, ?)',
        parameters: [randomBytes(16).toString('hex'), JSON.stringify(row)],
      };
}

// Consolidation can briefly leave a patch in place after removing its predecessor.
export function hasCompleteContentChain(revisions: PageRevision[], revisionId: string): boolean {
  let index = revisions.findIndex(({ id }) => id === revisionId);
  if (index < 0) return false;
  while (revisions[index]?.kind === 'patch') {
    const predecessor = revisions[index - 1];
    if (!predecessor || revisions[index]!.previousSequence !== predecessor.sequence) return false;
    index -= 1;
  }
  return true;
}

function planSave(input: SaveInput, current: PageContainer, revisions: PageRevision[]) {
  const page = { ...current, lastUpdated: new Date().toISOString() };
  const valueChanges: ValueChanges = {};
  let writes: RevisionWrite[] = [];

  if ('restore' in input) {
    const { id, validColumnIds } = input.restore;
    const revision = revisions.find((row) => row.id === id);
    if (!revision) return null;
    if (revision.target === 'content') {
      if (!hasCompleteContentChain(revisions, id)) return null;
      page.content = reconstructAt(revisions, revision.sequence);
      writes = planContentRevision({ page: current, newContent: page.content, author: input.author }, revisions);
    } else {
      const restored = reconstructValuesAt(current.values ?? {}, revisions, revision.sequence);
      page.values = validColumnIds
        ? Object.fromEntries(Object.entries(restored).filter(([columnId]) => validColumnIds.has(columnId)))
        : restored;
    }
  } else if (input.target === 'content') {
    page.content = input.content;
    if (input.content !== (current.content ?? '')) {
      writes = planContentRevision({ page: current, newContent: input.content, author: input.author }, revisions);
    }
  } else {
    page.values = { ...current.values, ...input.values };
  }

  if (input.target === 'values') {
    const changed: Record<string, PageValue | null> = {};
    const columnIds = new Set([...Object.keys(current.values ?? {}), ...Object.keys(page.values ?? {})]);
    for (const columnId of columnIds) {
      const value = page.values?.[columnId] ?? null;
      const previous = current.values?.[columnId] ?? null;
      if (JSON.stringify(previous) !== JSON.stringify(value)) {
        changed[columnId] = value;
        valueChanges[columnId] = { previous, new: value };
      }
    }
    if (Object.keys(changed).length > 0) {
      writes = planValuesRevision({ page: current, changed, author: input.author }, revisions);
    }
  }

  const statements = writes.map(revisionStatement);
  statements.push({ sql: 'UPDATE container SET contents = ? WHERE id = ?', parameters: [toContents(page), page.id] });
  const sequence = writes.at(-1)?.row.sequence ?? revisions.at(-1)?.sequence;
  return { result: { page, valueChanges, sequence }, statements };
}

function currentPage(row: StoredRow | undefined, previous: PageContainer): PageContainer | undefined {
  if (!row) return undefined;
  const current = fromRow<PageContainer>(row);
  if (
    current.type === 'page' &&
    !current.deletedAt &&
    current.workspaceId === previous.workspaceId &&
    current.parentId === previous.parentId
  ) {
    return current;
  }
  return undefined;
}

const pageQuery = 'SELECT id, contents FROM container WHERE id = ?';
const revisionQuery =
  'SELECT id, contents FROM page_revision WHERE containerId = ? AND target = ? ORDER BY sequence ASC';

/** Publishes a page update and the corresponding revision in one database commit. */
export async function savePageWithRevision(input: SaveInput) {
  const database = await getDatabase();
  const connection = database.getConnection<Database | Pool>();
  const { id } = input.page;
  if ('transaction' in connection) {
    const save = connection.transaction(() => {
      const page = currentPage(connection.prepare(pageQuery).get(id) as StoredRow | undefined, input.page);
      if (!page) return null;
      const revisions = connection.prepare(revisionQuery).all(id, input.target) as StoredRow[];
      const plan = planSave(input, page, revisions.map(fromRow<PageRevision>));
      if (!plan) return null;
      const { result, statements } = plan;
      for (const { sql, parameters } of statements) {
        if (connection.prepare(sql).run(...parameters).changes !== 1) {
          throw new Error('Expected a page history write to affect exactly one row');
        }
      }
      return result;
    });
    return save.immediate();
  }

  const client = await connection.getConnection();
  try {
    await client.beginTransaction();
    const [pages] = await client.query<Array<StoredRow & RowDataPacket>>(`${pageQuery} FOR UPDATE`, [id]);
    const page = currentPage(pages[0], input.page);
    if (!page) {
      await client.rollback();
      return null;
    }
    const [revisions] = await client.query<Array<StoredRow & RowDataPacket>>(`${revisionQuery} FOR UPDATE`, [
      id,
      input.target,
    ]);
    const plan = planSave(input, page, revisions.map(fromRow<PageRevision>));
    if (!plan) {
      await client.rollback();
      return null;
    }
    const { result, statements } = plan;
    for (const { sql, parameters } of statements) await client.query(sql, parameters);
    await client.commit();
    return result;
  } catch (error) {
    await client.rollback();
    throw error;
  } finally {
    client.release();
  }
}

type RevisionSnapshotRow = StoredRow & { pageContents: StoredRow['contents'] | null };

/** One database statement captures the selected revision, its stream and the matching page. */
export async function readPageRevisionSnapshot(page: PageContainer, revisionId: string) {
  const database = await getDatabase();
  const connection = database.getConnection<Database | Pool>();
  const sqlite = 'transaction' in connection;
  const previousSequence = sqlite
    ? "json_extract(selected.contents, '$.previousSequence')"
    : "CAST(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(selected.contents, '$.previousSequence')), 'null') AS UNSIGNED)";
  const sql = `
    SELECT revision.id, revision.contents,
      CASE WHEN revision.id = selected.id THEN page.contents ELSE NULL END AS pageContents
    FROM container AS page
    JOIN page_revision AS selected ON selected.containerId = page.id AND selected.id = ?
    JOIN page_revision AS revision ON revision.containerId = page.id AND revision.target = selected.target
      AND (
        (selected.target = 'content' AND revision.sequence <= selected.sequence
          AND revision.sequence >= COALESCE((
            SELECT MAX(baseline.sequence) FROM page_revision AS baseline
            WHERE baseline.containerId = selected.containerId AND baseline.target = 'content'
              AND baseline.kind <> 'patch'
              AND baseline.sequence <= COALESCE(${previousSequence}, selected.sequence)
          ), 0))
        OR (selected.target = 'values' AND revision.sequence >= selected.sequence)
        OR (selected.target = 'values' AND revision.sequence > ${previousSequence})
      )
    WHERE page.id = ? AND page.workspaceId = ? AND page.deletedAt IS NULL AND page.type = 'page'
    ORDER BY revision.sequence ASC
  `;
  const parameters = [revisionId, page.id, page.workspaceId];
  const rows = sqlite
    ? (connection.prepare(sql).all(...parameters) as RevisionSnapshotRow[])
    : (await connection.query<Array<RevisionSnapshotRow & RowDataPacket>>(sql, parameters))[0];
  const selectedIndex = rows.findIndex(({ id }) => id === revisionId);
  const selected = rows[selectedIndex];
  if (!selected?.pageContents) return null;
  const revisions = rows.map(fromRow<PageRevision>);
  return {
    page: fromRow<PageContainer>({ id: page.id, contents: selected.pageContents }),
    revision: revisions[selectedIndex]!,
    revisions,
  };
}
