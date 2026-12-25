import { memoryConfidence } from './memory-governance';

export type MemoryMutation = (path: string, args: unknown) => Promise<unknown>;

/** A write is confirmed only when Convex returns its memory ID. */
export async function writeCanonicalMemory(mutate: MemoryMutation, args: Record<string, unknown>): Promise<string> {
  const receipt = await mutate('memory:write', args);
  if (typeof receipt !== 'string' || !receipt.trim()) throw new Error('Memory write was not confirmed');
  return receipt;
}

/** Do not retry an uncertain write: it may have committed before its response was lost. */
export async function persistExtractedMemories(
  items: Record<string, unknown>[],
  mutate: MemoryMutation,
  sourceMessageId?: string,
): Promise<{ saved: number; unconfirmed: number }> {
  let saved = 0;
  let unconfirmed = 0;
  for (const item of items.slice(0, 8)) {
    if (!item.title || !item.body) continue;
    try {
      await writeCanonicalMemory(mutate, {
        kind: String(item.kind || 'fact'),
        title: String(item.title).slice(0, 120),
        body: String(item.body).slice(0, 1200),
        tags: Array.isArray(item.tags) ? item.tags.map(String).slice(0, 6) : [],
        confidence: memoryConfidence(item.confidence, 0.7),
        sourceMessageId,
      });
      saved++;
    } catch {
      unconfirmed++;
    }
  }
  return { saved, unconfirmed };
}
