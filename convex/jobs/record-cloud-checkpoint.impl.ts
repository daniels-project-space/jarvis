import { mutation } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { parseCanonicalWorkspaceCheckpoint } from "../../src/lib/workspace-checkpoint";
import { patchJobWithRuntime } from "../controlPlane";
import { attemptExecutionAuthorityFor, attemptFor, sha256Hex } from "./dispatch-lease-ms.impl";

export const recordCloudCheckpoint = mutation({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(),
    authorityDigest: v.optional(v.string()),
    providerWorkspaceId: v.string(), providerSessionId: v.string(),
    checkpointRef: v.string(), checkpointDigest: v.string(), checkpointBytes: v.number(),
    checkpointManifestDigest: v.string(), checkpointManifest: v.string(), workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    const attempt = await attemptFor(ctx, a.jobId, a.expectedAttempt);
    let manifest;
    try { manifest = parseCanonicalWorkspaceCheckpoint(a.checkpointManifest); }
    catch { return false; }
    const computedManifestDigest = await sha256Hex(a.checkpointManifest);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt || !attempt
      || !await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest)
      || attempt.providerWorkspaceId !== a.providerWorkspaceId || attempt.providerSessionId !== a.providerSessionId
      || !/^sandbox-checkpoints\/sha256\/[0-9a-f]{64}$/.test(a.checkpointRef)
      || !/^[0-9a-f]{64}$/.test(a.checkpointDigest)
      || a.checkpointRef !== `sandbox-checkpoints/sha256/${a.checkpointDigest}`
      || !/^[0-9a-f]{64}$/.test(a.checkpointManifestDigest)
      || computedManifestDigest !== a.checkpointManifestDigest
      || !Number.isSafeInteger(a.checkpointBytes) || a.checkpointBytes < 0 || a.checkpointBytes > 25 * 1024 * 1024
      || manifest.jobId !== String(a.jobId) || manifest.attempt !== a.expectedAttempt
      || manifest.provider !== attempt.providerName
      || manifest.providerWorkspaceId !== attempt.providerWorkspaceId
      || manifest.providerSessionId !== attempt.providerSessionId
      || manifest.baseSha !== attempt.workspaceBaseSha
      || manifest.sourceArchiveSha256 !== attempt.sourceArchiveDigest
      || manifest.sourceArchiveBytes !== attempt.sourceArchiveBytes
      || manifest.archiveSha256 !== a.checkpointDigest || manifest.archiveBytes !== a.checkpointBytes
      || manifest.runtime !== attempt.workspaceRuntime || manifest.lockfileDigest !== attempt.workspaceLockfileDigest
      || manifest.template !== attempt.workspaceTemplate
      || manifest.attemptKey !== `${String(a.jobId)}:${a.expectedAttempt}`
      || manifest.causationId !== `${String(row.workerRunId)}:${a.expectedAttempt}`) return false;
    if (attempt.checkpointRef || attempt.checkpointDigest || attempt.checkpointManifest || attempt.checkpointAvailable !== undefined) {
      return attempt.checkpointAvailable === true
        && attempt.checkpointRef === a.checkpointRef
        && attempt.checkpointDigest === a.checkpointDigest
        && attempt.checkpointBytes === a.checkpointBytes
        && attempt.checkpointManifestDigest === a.checkpointManifestDigest
        && attempt.checkpointManifest === a.checkpointManifest;
    }
    const now = Date.now();
    await ctx.db.patch(attempt._id, {
      checkpointRef: a.checkpointRef, checkpointDigest: a.checkpointDigest,
      checkpointBytes: a.checkpointBytes, checkpointManifestDigest: a.checkpointManifestDigest,
      checkpointManifest: a.checkpointManifest, checkpointAvailable: true,
      lastEventAt: now,
    });
    await patchJobWithRuntime(ctx, row, { providerRunState: "checkpointed", providerObservedAt: now });
    return true;
  },
});

