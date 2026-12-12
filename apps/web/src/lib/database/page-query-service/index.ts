import { getAdapter } from './adapter';
import {
  buildFilterFragment,
  buildNameSortExpression,
  buildSortExpression,
  buildSystemColumnFilterFragment,
  buildSystemColumnSortExpression,
} from './query-builder';
import { dropStaleRules } from './validation';
import type { ExecutePageQueryOptions, ExecutePageQueryResult, SqlFragment } from './types';
import type { PageContainer } from '@thoth/database/types';
import { BadRequestError } from '../../errors/bad-request-error';
import { NAME_SORT_COLUMN_ID, SYSTEM_COLUMN_IDS, type SystemColumnId } from '@/types/schemas/entities/data-view-query';

function isSystemColumnId(columnId: string): columnId is SystemColumnId {
  return (SYSTEM_COLUMN_IDS as readonly string[]).includes(columnId);
}

export { assertValidFilterSortRules } from './validation';
export type { PageQueryCursor, ExecutePageQueryOptions, ExecutePageQueryResult } from './types';

// `OPERATORS_BY_COLUMN_TYPE`/`VALUELESS_OPERATORS` now live in the schema module (see there for
// rationale) so client components can import them without pulling in this file's server-only DB
// driver imports. Re-exported here for backward compatibility with existing importers (e.g.
// `page-query-service.test.ts`).
export {
  NAME_SORT_COLUMN_ID,
  OPERATORS_BY_COLUMN_TYPE,
  VALUELESS_OPERATORS,
} from '@/types/schemas/entities/data-view-query';

/**
 * Executes a raw-SQL, cursor-paginated query for pages under `parentId`, applying `filters`
 * (AND-only) and `sorts` against the dynamic per-column values stored in `Container.values`
 * (see THOTH-037). Falls back to `createdAt asc, id asc` when no sort rules are given, and
 * always appends `id asc` as a final tiebreak for stable keyset pagination.
 *
 * Filter/sort rules referencing a `columnId` no longer in `columns` (deleted column, or a type
 * change that invalidated the operator) are silently dropped rather than causing an error.
 *
 * Engine-specific SQL dialect differences (JSON extraction, collation, array membership, etc.)
 * are delegated to a `PageQueryEngineAdapter` (see `adapter.ts`, `sqlite-adapter.ts`,
 * `mysql-adapter.ts`) rather than inlined here — this function only orchestrates filter/sort
 * building and keyset-cursor pagination, identically regardless of engine.
 */
export async function executePageQuery(options: ExecutePageQueryOptions): Promise<ExecutePageQueryResult> {
  const adapter = await getAdapter();

  const { filters, sorts } = dropStaleRules(options.columns, options.filters, options.sorts);
  const columnsById = new Map(options.columns.map((column) => [column.id, column]));

  const whereClauses: string[] = ["type = 'page'", 'deletedAt IS NULL', 'parentId = ?'];
  const whereParameters: unknown[] = [options.parentId];

  for (const filter of filters) {
    if (isSystemColumnId(filter.columnId)) {
      const fragment = buildSystemColumnFilterFragment(filter.columnId, filter);
      whereClauses.push(fragment.sql);
      whereParameters.push(...fragment.params);
      continue;
    }
    const column = columnsById.get(filter.columnId);
    if (!column) {
      continue;
    }
    const fragment = buildFilterFragment(adapter, column, filter);
    whereClauses.push(fragment.sql);
    whereParameters.push(...fragment.params);
  }

  // Sort expressions, each paired with its direction and a `valueOf` accessor (used to derive
  // cursor values from the last row of a page); always ends with a native `id asc` tiebreak for
  // deterministic, stable ordering (and keyset pagination correctness).
  const sortExpressions: {
    sql: string;
    params: unknown[];
    direction: 'asc' | 'desc';
    valueOf: (page: PageContainer) => string | number | boolean | null;
  }[] = [];
  for (const sort of sorts) {
    // `name` sorts on the page's own attribute rather than a dynamic Data Source column
    // (THOTH-065) — handled separately since it has no entry in `columnsById`.
    if (sort.columnId === NAME_SORT_COLUMN_ID) {
      const expression = buildNameSortExpression(adapter);
      sortExpressions.push({
        ...expression,
        direction: sort.direction,
        valueOf: (page) => page.name,
      });
      continue;
    }
    // `createdAt`/`lastUpdated` sort on fixed `Container` attributes (THOTH-078) rather than a
    // dynamic Data Source column — both already exist directly on `PageContainer`, so `valueOf`
    // reads them straight off the row, same as `name` above.
    if (isSystemColumnId(sort.columnId)) {
      const systemColumnId = sort.columnId;
      const expression = buildSystemColumnSortExpression(systemColumnId);
      sortExpressions.push({
        ...expression,
        direction: sort.direction,
        valueOf: (page) => page[systemColumnId],
      });
      continue;
    }
    const column = columnsById.get(sort.columnId);
    if (!column) {
      continue;
    }
    const expression = buildSortExpression(adapter, column);
    sortExpressions.push({
      ...expression,
      direction: sort.direction,
      valueOf: (page) => {
        const raw = page.values?.[sort.columnId]?.value ?? null;
        if (Array.isArray(raw)) return null;
        // SQLite's json_extract returns 1/0 for JSON booleans, and better-sqlite3 cannot bind
        // JS booleans — convert to the numeric equivalent so cursor params match the DB
        // representation and are bindable.
        if (typeof raw === 'boolean') return raw ? 1 : 0;
        return raw;
      },
    });
  }
  if (sortExpressions.length === 0) {
    // Manual order (THOTH-036) is the default for parented listings (this raw-SQL path is only
    // ever used for a `dataView`'s rows, i.e. always parented) — falls back to `sortOrder asc`
    // instead of `createdAt asc`. `sortOrder` is nullable (legacy rows predating the backfill),
    // and both SQLite and MySQL order `NULL` as the smallest value in `ASC`, which would put
    // those rows first — the opposite of the nulls-last rule the in-memory listing paths use
    // (`sortByManualOrder`). A leading "is this row missing an order" flag (never itself SQL
    // NULL, so the generic keyset-pagination null-handling below treats it as an ordinary
    // column) forces null-`sortOrder` rows after every real key, keeping this path consistent
    // with the in-memory ones. Two separate expressions (rather than one composite `CASE ...,
    // sortOrder` SQL string) so each key still gets its own `valueOf` for cursor pagination.
    sortExpressions.push(
      {
        sql: 'CASE WHEN sortOrder IS NULL THEN 1 ELSE 0 END',
        params: [],
        direction: 'asc',
        valueOf: (page) => (page.sortOrder === null || page.sortOrder === undefined ? 1 : 0),
      },
      {
        sql: adapter.manualOrderExpression(),
        params: [],
        direction: 'asc',
        valueOf: (page) => page.sortOrder ?? null,
      }
    );
  }
  sortExpressions.push({ sql: 'id', params: [], direction: 'asc', valueOf: (page) => page.id });

  // Keyset pagination boundary: given sort keys k0..kn-1 (last one always `id asc`) and cursor
  // values c0..cn-1 (`options.cursor.values`, one per key in `sortExpressions` order, plus the
  // trailing `containerId`), the "rows after the cursor" condition is a standard OR/AND
  // expansion that works correctly regardless of how many keys there are or whether their
  // directions are mixed:
  //   OR over i: (AND_{j<i} kj = cj) AND (k_i OP_i c_i)     where OP_i is `>` for asc, `<` for desc
  //
  // Data-view columns are frequently empty (NULL after `json_extract`), and both SQLite and
  // MySQL order NULL as the smallest possible value regardless of `ASC`/`DESC` (NULL first for
  // ASC, NULL last for DESC — i.e. NULL always sorts as "-infinity"). A plain `kj = cj`/`ki OP ci`
  // comparison against a NULL operand evaluates to NULL/unknown in SQL and is dropped from the
  // WHERE clause, silently skipping rows or emitting an unusable cursor. `nullSafeEquals`/
  // `nullSafeAfter` below encode the same "NULL is the minimum" semantics explicitly instead.
  if (options.cursor) {
    // The trailing `id asc` tiebreak's cursor value is always `containerId`; every other key's
    // value comes from `options.cursor.values` in the same order the sort expressions were built.
    // A cursor produced for a different filter/sort configuration (e.g. the view's sorts changed
    // between pages, or `dropStaleRules` dropped a rule) would misalign values with keys — reject
    // it outright rather than silently querying with the wrong bindings.
    if (options.cursor.values.length !== sortExpressions.length - 1) {
      throw new BadRequestError('Cursor does not match the current sort configuration');
    }
    const cursorValues: unknown[] = [...options.cursor.values, options.cursor.containerId];

    // Null-safe equality: `IS` (SQLite) / `<=>` (MySQL) both compare NULL to NULL as true and
    // never evaluate to NULL/unknown, unlike `=`.  Accepts the full expression (sql + params) so
    // the returned fragment is fully parameterised and callers never need to manually prepend
    // expression-level params.
    const nullSafeEquals = (expr: SqlFragment, parameter: unknown): SqlFragment => ({
      sql: `${expr.sql} ${adapter.nullSafeEqualsOperator()} ?`,
      params: [...expr.params, parameter],
    });

    // Null-safe "comes after the cursor in this key's sort order", treating NULL as the minimum
    // value for both ASC and DESC (matching each engine's default NULL ordering).  Like
    // `nullSafeEquals`, accepts the full expression so every `?` placeholder contributed by
    // `expr.sql` is accounted for — in particular the DESC non-null branch embeds `expr.sql`
    // twice (`IS NULL OR < ?`), so `expr.params` must appear twice.
    const nullSafeAfter = (expr: SqlFragment, direction: 'asc' | 'desc', cursorValue: unknown): SqlFragment => {
      if (direction === 'asc') {
        // Cursor value is the minimum possible (NULL): anything non-null comes after it.
        // Otherwise, plain `>` already excludes NULL rows correctly (NULL < any real value).
        return cursorValue === null
          ? { sql: `${expr.sql} IS NOT NULL`, params: [...expr.params] }
          : { sql: `${expr.sql} > ?`, params: [...expr.params, cursorValue] };
      }
      // direction === 'desc'
      if (cursorValue === null) {
        // Cursor is already at the minimum; nothing can sort after it in descending order.
        return { sql: '1 = 0', params: [] };
      }
      // NULL rows are smaller than any real value, so they still come after a non-null cursor
      // in descending order — `<` alone would otherwise silently exclude them.  `expr.sql`
      // appears twice, so its params are duplicated accordingly.
      return { sql: `(${expr.sql} IS NULL OR ${expr.sql} < ?)`, params: [...expr.params, ...expr.params, cursorValue] };
    };

    const orClauses: string[] = [];
    const orParameters: unknown[] = [];
    for (let index = 0; index < sortExpressions.length; index++) {
      const equalityParts: string[] = [];
      const equalityParameters: unknown[] = [];
      for (let index_ = 0; index_ < index; index_++) {
        const priorExpr = sortExpressions[index_];
        if (!priorExpr) {
          continue;
        }
        const equality = nullSafeEquals(priorExpr, cursorValues[index_]);
        equalityParts.push(equality.sql);
        equalityParameters.push(...equality.params);
      }
      const currentExpr = sortExpressions[index];
      if (!currentExpr) {
        continue;
      }
      const comparison = nullSafeAfter(currentExpr, currentExpr.direction, cursorValues[index]);
      const comparisonPart = comparison.sql;

      const parts = [...equalityParts, comparisonPart];
      orClauses.push(`(${parts.join(' AND ')})`);
      orParameters.push(...equalityParameters, ...comparison.params);
    }

    whereClauses.push(`(${orClauses.join(' OR ')})`);
    whereParameters.push(...orParameters);
  }

  const orderByClause = sortExpressions.map((expr) => `${expr.sql} ${expr.direction}`).join(', ');
  const orderByParameters = sortExpressions.flatMap((expr) => expr.params);

  const tableName = adapter.quoteTableName('container');
  // Fetch one extra row (limit + 1) to determine `hasMore` without a separate COUNT query.
  const fetchLimit = options.limit + 1;
  const sql = `SELECT id, contents FROM ${tableName} WHERE ${whereClauses.join(' AND ')} ORDER BY ${orderByClause} LIMIT ${fetchLimit}`;
  const parameters = [...whereParameters, ...orderByParameters];

  const rows = await adapter.runQuery(sql, parameters);

  const hasMore = rows.length > options.limit;
  const pageRows = hasMore ? rows.slice(0, options.limit) : rows;
  const pages = pageRows.map((row) => adapter.transformRow(row));

  const lastPage = pages.at(-1);
  const nextCursor =
    hasMore && lastPage
      ? {
          // Exclude the trailing `id` tiebreak — its value is `containerId` below.
          values: sortExpressions.slice(0, -1).map((expr) => expr.valueOf(lastPage)),
          containerId: lastPage.id,
        }
      : null;

  return { pages, nextCursor, hasMore };
}
