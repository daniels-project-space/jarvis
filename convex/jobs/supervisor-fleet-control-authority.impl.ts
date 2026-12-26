import { query, type MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { TRIGGER_AGENT_MACHINE_REASONS, type TriggerAgentDispatchPhase, type TriggerAgentMachinePreset, type TriggerAgentMachineReason } from "../../src/lib/trigger-machine";
import { SUPERVISOR_FLEET_MANIFEST_PROTOCOL_VERSION, validSupervisorFleetManifest, type SupervisorFleetManifestMember } from "../../src/lib/supervisor-fleet-manifest";
import { exactSupervisorControlBatchReceipt } from "./reserve-dispatch-batch.impl";
import type { ExactAttemptExecutionAuthority, StoredSupervisorFleetMember } from "./ensure-attempt.impl";
import type { SupervisorDispatchSource } from "./executable-runtime-projection.impl";
import { dispatchReceiptEnvelope } from "./dispatch-lease-ms.impl";

export async function supervisorFleetControlAuthority(
  ctx: Pick<MutationCtx, "db">,
  controlReceiptId: Id<"missionSupervisorControls">,
) {
  const receipt = await ctx.db.get(controlReceiptId);
  if (!receipt) return null;
  const affectedJobIds = await exactSupervisorControlBatchReceipt(
    receipt,
    "resume",
  );
  if (
    !affectedJobIds
    || !receipt.sourcePauseControlReceiptId
    || receipt.fleetManifestProtocolVersion
      !== SUPERVISOR_FLEET_MANIFEST_PROTOCOL_VERSION
    || !receipt.fleetManifest
    || !Number.isSafeInteger(receipt.fleetManifestCount)
    || Number(receipt.fleetManifestCount) < 1
    || receipt.fleetManifest.length !== receipt.fleetManifestCount
    || typeof receipt.fleetManifestDigest !== "string"
  ) {
    return null;
  }
  const pauseReceipt = await ctx.db.get(receipt.sourcePauseControlReceiptId);
  if (
    !pauseReceipt
    || pauseReceipt.missionId !== receipt.missionId
    || pauseReceipt.resultInputRevision !== receipt.expectedInputRevision
  ) {
    return null;
  }
  const pauseJobIds = await exactSupervisorControlBatchReceipt(
    pauseReceipt,
    "pause",
  );
  if (!pauseJobIds) return null;
  const paused = new Set(pauseJobIds.map(String));
  const affected = new Set(affectedJobIds.map(String));
  const manifest = receipt.fleetManifest;
  if (
    affectedJobIds.some((jobId) => !paused.has(String(jobId)))
    || manifest.some((member) =>
      !affected.has(String(member.jobId))
      || !paused.has(String(member.jobId))
    )
    || !await validSupervisorFleetManifest({
      binding: {
        missionId: String(receipt.missionId),
        requestKey: receipt.requestKey,
        requestDigest: receipt.requestDigest,
        expectedInputRevision: receipt.expectedInputRevision,
        resultInputRevision: receipt.resultInputRevision!,
        sourcePauseControlReceiptId: String(
          receipt.sourcePauseControlReceiptId,
        ),
      },
      members: manifest as unknown as SupervisorFleetManifestMember[],
      memberCount: receipt.fleetManifestCount!,
      fleetDigest: receipt.fleetManifestDigest,
    })
  ) {
    return null;
  }
  return {
    receipt,
    members: manifest,
    fleetDigest: receipt.fleetManifestDigest,
  };
}

function validSupervisorFleetMachine(
  receipt: Doc<"dispatchReceipts">,
): receipt is Doc<"dispatchReceipts"> & {
  triggerMachinePreset: TriggerAgentMachinePreset;
  triggerMachineReason: TriggerAgentMachineReason;
} {
  return ["medium-1x", "medium-2x"].includes(receipt.triggerMachinePreset)
    && (TRIGGER_AGENT_MACHINE_REASONS as readonly string[])
      .includes(receipt.triggerMachineReason);
}

export async function exactProjectedDispatchReceipt(
  ctx: Pick<MutationCtx, "db">,
  args: {
    job: Doc<"jobs">;
    execution: ExactAttemptExecutionAuthority;
    receipt: Doc<"dispatchReceipts">;
    source?: SupervisorDispatchSource;
    requireJobProjection?: boolean;
    expectedPhase?: TriggerAgentDispatchPhase;
  },
): Promise<boolean> {
  const { job, execution, receipt, source } = args;
  const requireJobProjection = args.requireJobProjection ?? true;
  let payload: { reason?: unknown };
  try {
    payload = JSON.parse(receipt.payloadJson) as { reason?: unknown };
  } catch {
    return false;
  }
  if (
    typeof payload.reason !== "string"
    || !validSupervisorFleetMachine(receipt)
  ) {
    return false;
  }
  const envelope = await dispatchReceiptEnvelope(
    job,
    receipt.attempt,
    receipt.generation,
    execution,
    {
      preset: receipt.triggerMachinePreset,
      reason: receipt.triggerMachineReason,
    },
    payload.reason,
    source,
    args.expectedPhase,
  );
  return (
    receipt.jobId === job._id
    && receipt.attempt === execution.attempt.attempt
    && receipt.phase === envelope.phase
    && receipt.dispatchId === envelope.dispatchId
    && receipt.authorityDigest === execution.authorityDigest
    && receipt.workOrderRevisionDigest
      === execution.workOrderRevisionDigest
    && receipt.payloadJson === envelope.payloadJson
    && receipt.payloadDigest === envelope.payloadDigest
    && receipt.receiptDigest === envelope.receiptDigest
    && receipt.sourceSupervisorControlReceiptId
      === source?.controlReceiptId
    && receipt.sourceSupervisorFleetDigest === source?.fleetDigest
    && receipt.sourceSupervisorMemberDigest === source?.memberDigest
    && (
      !requireJobProjection
      || (
        job.dispatchReceiptId === receipt._id
        && job.dispatchId === receipt.dispatchId
        && job.dispatchGeneration === receipt.generation
        && job.dispatchPhase === receipt.phase
        && job.dispatchReceiptDigest === receipt.receiptDigest
        && job.dispatchPayloadDigest === receipt.payloadDigest
      )
    )
  );
}

export async function exactManifestApproval(
  ctx: Pick<MutationCtx, "db">,
  job: Doc<"jobs">,
  member: StoredSupervisorFleetMember,
): Promise<boolean> {
  if (!job.approvalRequired) {
    return member.approvalId === undefined
      && member.approvalResolvedAt === undefined;
  }
  if (
    job.approvalStatus !== "approved"
    || !member.approvalId
    || !Number.isSafeInteger(member.approvalResolvedAt)
    || Number(member.approvalResolvedAt) <= 0
  ) {
    return false;
  }
  const [approval, approved, pending] = await Promise.all([
    ctx.db.get(member.approvalId),
    ctx.db
      .query("approvals")
      .withIndex("by_job_status", (q) =>
        q.eq("jobId", String(job._id)).eq("status", "approved")
      )
      .take(2),
    ctx.db
      .query("approvals")
      .withIndex("by_job_status", (q) =>
        q.eq("jobId", String(job._id)).eq("status", "pending")
      )
      .take(1),
  ]);
  return Boolean(
    approval
    && approved.length === 1
    && approved[0]._id === approval._id
    && pending.length === 0
    && approval.jobId === String(job._id)
    && approval.status === "approved"
    && approval.resolvedAt === member.approvalResolvedAt,
  );
}

