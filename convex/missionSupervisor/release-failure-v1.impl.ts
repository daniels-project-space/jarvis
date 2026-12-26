import { mutation, type MutationCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { v } from "convex/values";
import { requireWorker } from "../controlAuth";
import { sha256Hex } from "../../src/lib/source-admission";
import { redactSensitiveText } from "../../src/lib/secret-redaction";
import { exactTerminalWorkReceipt } from "../workReceiptAuthority";
import { syncMissionSupervisorCommand } from "../missionSupervisorCommand";
import { leaseFenceArgs } from "./claim-v1.impl";
import { holdMissionForInput, leaseFenceMatches, validateLeaseFenceInput } from "./hold-mission-for-input.impl";
import { DECISION_PAYLOAD_MAX_BYTES, FAILURE_BACKOFF_BASE_MS, FAILURE_BACKOFF_MAX_MS, FAILURE_ESCALATION_COUNT, NOTIFICATION_MAX_BYTES, SAFE_ERROR_CODE } from "./mission-supervisor-lease-ms.impl";
import type { CommitMetadataInput } from "./mission-supervisor-lease-ms.impl";
import { canonicalJson, clearLease, redactedBoundedText, stateForMission, truncateUtf8, utf8Bytes } from "./safe-key.impl";
import type { Mission, SupervisorDecisionInput } from "./safe-key.impl";
import { normalizeCommitMetadata, normalizeSupervisorDecision } from "./normalize-supervisor-decision.impl";

export const releaseFailureV1 = mutation({
  args: {
    ...leaseFenceArgs,
    errorCode: v.string(),
  },
  handler: async (ctx, args) => {
    requireWorker(args.workerToken);
    validateLeaseFenceInput(args);
    if (!SAFE_ERROR_CODE.test(args.errorCode)) {
      throw new Error("errorCode must be a redacted lower-case code of at most 80 characters");
    }
    const state = await stateForMission(ctx, args.missionId);
    if (!state) return { released: false as const, reason: "missing_state" };
    if (!leaseFenceMatches(state, args)) {
      return { released: false as const, reason: "fence_mismatch" };
    }
    const now = Date.now();
    if (state.inputRevision !== args.expectedInputRevision) {
      const statePatch = {
        state: "ready",
        nextTickAt: now,
        ...clearLease(),
        updatedAt: now,
      } as const;
      await ctx.db.patch(state._id, statePatch);
      const mission = await ctx.db.get(args.missionId);
      if (mission?.mode === "supervised") {
        await syncMissionSupervisorCommand(
          ctx,
          mission,
          { ...state, ...statePatch },
          { mode: "clear" },
        );
      }
      return {
        released: true as const,
        stale: true,
        escalated: false,
        reason: "input_revision_changed",
        inputRevision: state.inputRevision,
      };
    }
    const mission = await ctx.db.get(args.missionId);
    if (!mission || mission.mode !== "supervised") {
      return { released: false as const, reason: "invalid_mission" };
    }
    const failures = state.consecutiveFailures + 1;
    const escalated =
      failures >= FAILURE_ESCALATION_COUNT || state.deadlineAt <= now;
    if (escalated) {
      const detail = state.deadlineAt <= now
        ? `Supervisor stopped at its bounded deadline after ${failures} failure(s) (${args.errorCode}).`
        : `Supervisor paused after ${failures} consecutive bounded failures (${args.errorCode}).`;
      const attentionItemId = await holdMissionForInput(
        ctx,
        state,
        mission,
        args.errorCode,
        detail,
        failures,
        now,
      );
      return {
        released: true as const,
        stale: false,
        escalated: true,
        failures,
        errorCode: args.errorCode,
        attentionItemId,
      };
    }
    const exponent = Math.min(10, Math.max(0, failures - 1));
    const backoffMs = Math.min(
      FAILURE_BACKOFF_MAX_MS,
      FAILURE_BACKOFF_BASE_MS * (2 ** exponent),
    );
    const nextTickAt = now + backoffMs;
    const statePatch = {
      state: "waiting",
      nextTickAt,
      ...clearLease(),
      consecutiveFailures: failures,
      lastErrorCode: args.errorCode,
      lastErrorAt: now,
      updatedAt: now,
    } as const;
    await ctx.db.patch(state._id, statePatch);
    await syncMissionSupervisorCommand(
      ctx,
      mission,
      { ...state, ...statePatch },
      { mode: "clear" },
    );
    return {
      released: true as const,
      stale: false,
      escalated: false,
      failures,
      errorCode: args.errorCode,
      backoffMs,
      nextTickAt,
    };
  },
});

export async function postSupervisorNotification(
  ctx: Pick<MutationCtx, "db">,
  mission: Mission,
  decisionKey: string,
  category: string,
  text: string,
  model: string,
  now: number,
) {
  const requestId = `supervisor:${decisionKey}:${category}`;
  return await ctx.db.insert("chatMessages", {
    threadId: mission.originThreadId ?? "main",
    role: "assistant",
    text: truncateUtf8(redactSensitiveText(text), NOTIFICATION_MAX_BYTES),
    status: "done",
    model: truncateUtf8(model, 24),
    requestId: truncateUtf8(requestId, 120),
    delivery: "notification",
    createdAt: now,
  });
}

type NormalizedCommitEnvelope = {
  decision: SupervisorDecisionInput;
  payloadJson: string;
  payloadDigest: string;
  decisionKey: string;
  rationale: string;
  metadata: ReturnType<typeof normalizeCommitMetadata>;
};

export async function normalizedCommitEnvelope(args: {
  missionId: Id<"missions">;
  leaseVersion: number;
  expectedEpoch: number;
  expectedDecisionSequence: number;
  expectedInputRevision: number;
  expectedSnapshotDigest: string;
  decision: SupervisorDecisionInput;
  rationale: string;
} & CommitMetadataInput): Promise<NormalizedCommitEnvelope> {
  const decision = normalizeSupervisorDecision(args.decision);
  const metadata = normalizeCommitMetadata(decision, args);
  const rationale = redactedBoundedText(
    args.rationale,
    "rationale",
    1,
    2_000,
  );
  const payloadJson = canonicalJson(decision);
  if (utf8Bytes(payloadJson) > DECISION_PAYLOAD_MAX_BYTES) {
    throw new Error(
      `Canonical decision payload exceeds ${DECISION_PAYLOAD_MAX_BYTES} UTF-8 bytes`,
    );
  }
  const payloadDigest = await sha256Hex(payloadJson);
  const decisionKey = await sha256Hex(canonicalJson({
    protocolVersion: 1,
    missionId: String(args.missionId),
    epoch: args.expectedEpoch,
    sequence: args.expectedDecisionSequence,
    observedInputRevision: args.expectedInputRevision,
    snapshotDigest: args.expectedSnapshotDigest,
    payloadDigest,
  }));
  return {
    decision,
    payloadJson,
    payloadDigest,
    decisionKey,
    rationale,
    metadata,
  };
}

export function decisionReceiptMatches(
  receipt: Doc<"missionSupervisorDecisions">,
  args: {
    missionId: Id<"missions">;
    leaseVersion: number;
    expectedEpoch: number;
    expectedDecisionSequence: number;
    expectedInputRevision: number;
    expectedSnapshotDigest: string;
  },
  envelope: NormalizedCommitEnvelope,
) {
  return receipt.missionId === args.missionId
    && receipt.epoch === args.expectedEpoch
    && receipt.sequence === args.expectedDecisionSequence
    && receipt.observedInputRevision === args.expectedInputRevision
    && receipt.snapshotDigest === args.expectedSnapshotDigest
    && receipt.decisionKey === envelope.decisionKey
    && receipt.kind === envelope.decision.kind
    && receipt.payloadJson === envelope.payloadJson
    && receipt.payloadDigest === envelope.payloadDigest;
}

export function committedDecisionResult(
  receipt: Doc<"missionSupervisorDecisions">,
  replayed: boolean,
) {
  return {
    committed: true as const,
    replayed,
    decisionId: receipt._id,
    decisionKey: receipt.decisionKey,
    kind: receipt.kind,
    resultState: receipt.resultState,
    nextTickAt: receipt.nextTickAt,
    createdJobIds: receipt.createdJobIds,
    supersessionIds: receipt.supersessionIds ?? [],
    attentionItemId: receipt.attentionItemId,
    chatMessageIds: receipt.chatMessageIds,
  };
}

export type RecoveryLineageNode = {
  rootJobId: Id<"jobs">;
  generation: number;
  autonomousRecoveryCount: number;
};

export type RecoveryLedger = {
  nodes: Map<string, RecoveryLineageNode>;
  incoming: Map<string, Doc<"missionSupervisorSupersessions">>;
  outgoing: Map<string, Doc<"missionSupervisorSupersessions">>;
  terminalReceipts: Map<
    string,
    Awaited<ReturnType<typeof exactTerminalWorkReceipt>>
  >;
  leaves: Doc<"jobs">[];
};

export type RecoveryLedgerResult =
  | { ok: true; ledger: RecoveryLedger }
  | { ok: false; reason: string; jobId?: Id<"jobs"> };

export function sameStrings(left: unknown, right: readonly string[]): boolean {
  return Array.isArray(left)
    && left.length === right.length
    && left.every((value, index) => value === right[index]);
}

export function modelRank(model: unknown): number {
  return ["luna", "terra", "sol"].indexOf(String(model));
}

export function riskRank(risk: unknown): number {
  return ["low", "medium", "high", "consequential"].indexOf(String(risk));
}

