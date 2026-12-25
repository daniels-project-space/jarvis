import { describe, expect, it, vi } from 'vitest';
import { persistExtractedMemories, writeCanonicalMemory } from './memory-write';

describe('canonical memory write receipts', () => {
  it('accepts only a non-empty ID as confirmation', async () => {
    for (const invalid of [undefined, null, false, '', '  ', { id: 'memory-id' }]) {
      await expect(writeCanonicalMemory(vi.fn().mockResolvedValue(invalid), { title: 'Fixture' })).rejects.toThrow('not confirmed');
    }
    await expect(writeCanonicalMemory(vi.fn().mockResolvedValue('memory-fixture-id'), { title: 'Fixture' })).resolves.toBe('memory-fixture-id');
  });

  it('counts acknowledged writes and leaves lost or malformed responses unconfirmed without retry', async () => {
    const mutate = vi.fn().mockResolvedValueOnce('memory-one').mockRejectedValueOnce(new Error('synthetic response loss')).mockResolvedValueOnce(undefined);
    const items = [
      { kind: 'fact', title: 'One', body: 'Fixture one' },
      { kind: 'project', title: 'Two', body: 'Fixture two' },
      { title: 'Three', body: 'Fixture three' },
    ];
    await expect(persistExtractedMemories(items, mutate, 'message-1')).resolves.toEqual({ saved: 1, unconfirmed: 2 });
    expect(mutate).toHaveBeenCalledTimes(3);
    expect(mutate).toHaveBeenNthCalledWith(2, 'memory:write', expect.objectContaining({ sourceMessageId: 'message-1', title: 'Two' }));
  });

  it('keeps the existing eight-item bound and ignores incomplete extracted notes', async () => {
    const mutate=vi.fn().mockResolvedValue('memory-fixture-id');
    const items=[{ title:'', body:'missing title' }, ...Array.from({length: 9}, (_, i) => ({ title:`Note ${i}`, body:'Fixture' }))];
    await expect(persistExtractedMemories(items, mutate)).resolves.toEqual({saved:7,unconfirmed:0});
    expect(mutate).toHaveBeenCalledTimes(7);
  });
});
