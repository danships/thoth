import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ForbiddenError } from '@/lib/errors/forbidden-error';
import { readPageRevision } from './read-page-revision';

const { retrievePage, assertContentAccess, readSnapshot, retrieveDataSource } = vi.hoisted(() => ({
  retrievePage: vi.fn(),
  assertContentAccess: vi.fn(),
  readSnapshot: vi.fn(),
  retrieveDataSource: vi.fn(),
}));

vi.mock('@thoth/database', () => ({ readPageRevisionSnapshot: readSnapshot }));
vi.mock('@/lib/database/retrievers/page-retriever', () => ({ pageRetriever: { retrievePage } }));
vi.mock('@/lib/database/retrievers/data-source-retriever', () => ({ dataSourceRetriever: { retrieveDataSource } }));
vi.mock('@/lib/auth/access-grant', () => ({ assertGrantAllowsContainerForSession: assertContentAccess }));

describe('readPageRevision values columns', () => {
  const page = { id: 'page', workspaceId: 'workspace', parentId: 'source', values: {} };
  const revision = { id: 'revision', target: 'values', sequence: 1, previousSequence: null, valuesBefore: '{}' };
  const source = { id: 'source', workspaceId: 'workspace', columns: [{ id: 'column', name: 'Column' }] };
  const session = { user: { id: 'reader' } };
  const read = () => readPageRevision({ params: { id: page.id, revisionId: revision.id } }, session);

  beforeEach(() => {
    vi.resetAllMocks();
    retrievePage.mockResolvedValue(page);
    assertContentAccess.mockResolvedValue(undefined);
    readSnapshot.mockResolvedValue({ page, revision, revisions: [revision] });
    retrieveDataSource.mockResolvedValue(source);
  });

  test('labels columns only for an authorized parent', async () => {
    await expect(read()).resolves.toMatchObject({ columns: source.columns });
    expect(assertContentAccess).toHaveBeenLastCalledWith(session, source);

    assertContentAccess.mockImplementation(async (_session, container: { id: string }) => {
      if (container.id === source.id) throw new ForbiddenError();
    });
    await expect(read()).resolves.toMatchObject({ columns: [], target: 'values' });
  });

  test('rejects a snapshot if the page changed parents after authorization', async () => {
    readSnapshot.mockResolvedValue({ page: { ...page, parentId: 'other' }, revision, revisions: [revision] });
    await expect(read()).rejects.toThrow('Revision not found');
    expect(retrieveDataSource).not.toHaveBeenCalled();
  });
});
