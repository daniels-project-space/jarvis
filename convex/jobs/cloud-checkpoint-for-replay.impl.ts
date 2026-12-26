import { query } from "../_generated/server";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { canonicalWorkspaceCheckpoint, parseCanonicalWorkspaceCheckpoint } from "../../src/lib/workspace-checkpoint";
import { WORK_ORDER_MACHINE_RUNTIME, WORK_ORDER_MACHINE_TEMPLATE } from "../../src/lib/work-order-revision";
import { GIT_OID, attemptExecutionAuthorityFor, attemptFor, sha256Hex } from "./dispatch-lease-ms.impl";

export const cloudCheckpointForReplay = query({
  args: {
    jobId: v.id("jobs"), expectedAttempt: v.number(), workerRunId: v.string(),
    authorityDigest: v.optional(v.string()),
    providerName: v.union(v.literal("e2b"), v.literal("sandbox0"), v.literal("vercel"), v.literal("cloudflare")),
    baseSha: v.string(), runtime: v.string(), lockfileDigest: v.string(), template: v.string(),
    sourceArchiveDigest: v.string(), sourceArchiveBytes: v.number(), workerToken: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    requireWorker(a.workerToken);
    const row = await ctx.db.get(a.jobId);
    const current = await attemptFor(ctx, a.jobId, a.expectedAttempt);
    if (!row || row.status !== "running" || (row.attempt ?? 1) !== a.expectedAttempt
      || row.workerRunId !== a.workerRunId || !current || current.status !== "running") {
      return { disposition: "reject" as const, reason: "stale_attempt" };
    }
    if (!await attemptExecutionAuthorityFor(ctx, row, a.expectedAttempt, a.authorityDigest)) {
      return { disposition: "reject" as const, reason: "authority_mismatch" };
    }
    if (!GIT_OID.test(a.baseSha) || (current.workspaceBaseSha && current.workspaceBaseSha !== a.baseSha)
      || a.runtime !== WORK_ORDER_MACHINE_RUNTIME || a.template !== WORK_ORDER_MACHINE_TEMPLATE
      || !/^[0-9a-f]{64}$/.test(a.lockfileDigest) || !/^[0-9a-f]{64}$/.test(a.sourceArchiveDigest)
      || !Number.isSafeInteger(a.sourceArchiveBytes) || a.sourceArchiveBytes < 0 || a.sourceArchiveBytes > 25 * 1024 * 1024) {
      return { disposition: "reject" as const, reason: "current_binding_invalid" };
    }
    if (a.expectedAttempt <= 1) return { disposition: "hydrate" as const, reason: "first_attempt" };
    // `checkpointAvailable` is written atomically with the receipt. Legacy
    // rows without it intentionally hydrate: replay must not reintroduce an
    // unbounded scan or infer authority from partial historical fields.
    const prior: any = await ctx.db.query("workAttempts")
      .withIndex("by_job_checkpoint_available_attempt", (q: any) => q
        .eq("jobId", a.jobId)
        .eq("checkpointAvailable", true)
        .lt("attempt", a.expectedAttempt))
      .order("desc")
      .first();
    if (!prior?.checkpointRef) return { disposition: "hydrate" as const, reason: "no_prior_checkpoint" };
    if (!prior.checkpointManifest || !prior.checkpointManifestDigest || !prior.checkpointDigest
      || !Number.isSafeInteger(prior.checkpointBytes)) {
      return { disposition: "reject" as const, reason: "checkpoint_receipt_incomplete" };
    }
    let manifest;
    try { manifest = parseCanonicalWorkspaceCheckpoint(prior.checkpointManifest); }
    catch { return { disposition: "reject" as const, reason: "checkpoint_manifest_tampered" }; }
    if (await sha256Hex(prior.checkpointManifest) !== prior.checkpointManifestDigest
      || canonicalWorkspaceCheckpoint(manifest) !== prior.checkpointManifest
      || manifest.jobId !== String(a.jobId) || manifest.attempt !== prior.attempt
      || manifest.provider !== prior.providerName
      || manifest.providerWorkspaceId !== prior.providerWorkspaceId
      || manifest.providerSessionId !== prior.providerSessionId
      || manifest.baseSha !== prior.workspaceBaseSha
      || manifest.sourceArchiveSha256 !== prior.sourceArchiveDigest
      || manifest.sourceArchiveBytes !== prior.sourceArchiveBytes
      || manifest.archiveSha256 !== prior.checkpointDigest || manifest.archiveBytes !== prior.checkpointBytes
      || manifest.runtime !== prior.workspaceRuntime || manifest.lockfileDigest !== prior.workspaceLockfileDigest
      || manifest.template !== prior.workspaceTemplate
      || manifest.attemptKey !== `${String(a.jobId)}:${prior.attempt}`
      || manifest.causationId !== `${String(prior.workerRunId)}:${prior.attempt}`
      || prior.checkpointRef !== `sandbox-checkpoints/sha256/${prior.checkpointDigest}`) {
      return { disposition: "reject" as const, reason: "checkpoint_manifest_tampered" };
    }
    const mismatch = manifest.provider !== a.providerName ? "provider_changed"
      : manifest.baseSha !== a.baseSha ? "base_changed"
        : manifest.sourceArchiveSha256 !== a.sourceArchiveDigest || manifest.sourceArchiveBytes !== a.sourceArchiveBytes ? "source_archive_changed"
          : manifest.runtime !== a.runtime ? "runtime_changed"
            : manifest.lockfileDigest !== a.lockfileDigest ? "lockfile_changed"
              : manifest.template !== a.template ? "template_changed" : null;
    if (mismatch) return { disposition: "hydrate" as const, reason: mismatch };
    return {
      disposition: "replay" as const, reason: "compatible_checkpoint",
      sourceAttempt: prior.attempt,
      checkpointRef: prior.checkpointRef, checkpointDigest: prior.checkpointDigest,
      checkpointBytes: prior.checkpointBytes, checkpointManifest: prior.checkpointManifest,
      checkpointManifestDigest: prior.checkpointManifestDigest,
    };
  },
});

