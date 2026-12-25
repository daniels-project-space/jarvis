import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { convexTest } from 'convex-test';
import { api } from './_generated/api';
import schema from './schema';
import { persistExtractedMemories } from '../src/lib/memory-write';

const modules = import.meta.glob('./**/*.ts');
const WORKER = 'synthetic-memory-worker';
beforeEach(() => { process.env.JARVIS_WORKER_TOKEN = WORKER; });
afterEach(() => { delete process.env.JARVIS_WORKER_TOKEN; });

describe('memory receipt with the authoritative mutation', () => {
  it('counts an accepted memory and reports a safety-rejected write as unconfirmed', async () => {
    const t = convexTest(schema, modules);
    const result = await persistExtractedMemories([
      { kind: 'fact', title: 'Synthetic preference', body: 'Prefer concise fixture updates.' },
      { kind: 'fact', title: 'Unsafe fixture', body: 'password: fixturesecret123' },
    ], async (_path, args) => t.mutation((api as any).memory.write, { ...(args as object), workerToken: WORKER }), 'message_fixture');
    expect(result).toEqual({ saved: 1, unconfirmed: 1 });
    const rows = await t.run(ctx => ctx.db.query('memory').collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe('Synthetic preference');
    expect(rows[0].sourceMessageIds).toEqual(['message_fixture']);
  });
});
