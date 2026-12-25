import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const mock=vi.hoisted(() => ({ mutate: vi.fn(), query: vi.fn() }));
vi.mock('./context', () => ({ convexMutation: mock.mutate, convexQuery: mock.query }));
import { createBoard } from './board';

describe('board memory write', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.mutate.mockImplementation(async (path: string) => path === 'creations:create' ? 'board-fixture-id' : undefined);
  });
  it('keeps the created board when its optional memory receipt is missing, without retrying the memory', async () => {
    const result = await createBoard('Synthetic board', 'blank', { project: 'fixture' });
    expect(result.id).toBe('board-fixture-id');
    expect(result.memoryStatus).toBe('unconfirmed');
    expect(mock.mutate.mock.calls.filter(([path]) => path === 'memory:write')).toHaveLength(1);
  });
  it('distinguishes confirmed memory from an unrequested memory write', async () => {
    mock.mutate.mockImplementation(async (path: string) => path === 'creations:create' ? 'board-fixture-id' : path === 'memory:write' ? 'memory-fixture-id' : undefined);
    expect((await createBoard('Synthetic board', 'blank', { project: 'fixture' })).memoryStatus).toBe('confirmed');
    expect((await createBoard('Synthetic board', 'blank')).memoryStatus).toBe('not_requested');
  });
});
