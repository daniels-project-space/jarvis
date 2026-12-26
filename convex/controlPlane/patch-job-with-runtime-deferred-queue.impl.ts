import { patchJobWithRuntimeInternal } from "./defined.impl";

/**
 * Update one member of a serialized dispatch batch without rebuilding the
 * same group head after every row. The caller must refresh each touched group
 * once before committing the batch.
 */
export async function patchJobWithRuntimeDeferredQueue(ctx: any, job: any, patch: Record<string, unknown>) {
  await patchJobWithRuntimeInternal(ctx, job, patch, {
    queueRefresh: "deferred",
  });
}

