import type { MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { patchMissionWithRuntime } from "../controlPlane";
import { syncMissionSupervisorCommand } from "../missionSupervisorCommand";
import type { StoredSupervisorFleetManifestMember } from "../supervisorFleetManifest";
import { clearLease, validFenceInteger } from "./safe-key.impl";
import type { Mission, MissionSupervisorState, SupervisorWakeTicket } from "./safe-key.impl";
import { upsertSupervisorAttention } from "./authoritative-snapshot.impl";
import { MISSION_SUPERVISOR_MAX_JOBS } from "./mission-supervisor-lease-ms.impl";
import type { SupervisorControlAction } from "./mission-supervisor-lease-ms.impl";
import { validateLeaseIdentity } from "./normalize-supervisor-decision.impl";

export async function holdMissionForInput(
  ctx: MutationCtx,
  state: MissionSupervisorState,
  mission: Mission,
  code: string,
  detail: string,
  failures: number,
  now: number,
) {
  const attentionItemId = await upsertSupervisorAttention(
    ctx,
    mission,
    code,
    failures,
    detail,
    now,
  );
  const statePatch = {
    state: "needs_input",
    nextTickAt: undefined,
    ...clearLease(),
    consecutiveFailures: failures,
    lastErrorCode: code,
    lastErrorAt: now,
    updatedAt: now,
  } as const;
  const missionPatch = {
    status: "needs_input",
    phase: "needs_input",
    failureReason: detail.slice(0, 600),
    updatedAt: now,
  };
  await ctx.db.patch(state._id, statePatch);
  await patchMissionWithRuntime(ctx, mission, missionPatch);
  await syncMissionSupervisorCommand(
    ctx,
    { ...mission, ...missionPatch },
    { ...state, ...statePatch },
    { mode: "set", question: detail },
    false,
  );
  return attentionItemId;
}

export type NormalizedControlRequest = {
  requestKey: string;
  requestDigest: string;
  action: SupervisorControlAction;
  expectedInputRevision: number;
  input?: string;
  inputDigest?: string;
};

export type SupervisorControlOutcome = {
  applied: boolean;
  noop: boolean;
  reason: string;
  scope: string;
  resultState?: MissionSupervisorState["state"];
  resultInputRevision?: number;
  wakeTicket?: SupervisorWakeTicket | null;
  batchProtocolVersion?: 1;
  affectedJobIds?: Id<"jobs">[];
  affectedJobCount?: number;
  batchDigest?: string;
  sourcePauseControlReceiptId?: Id<"missionSupervisorControls">;
  fleetManifestProtocolVersion?: 1;
  fleetManifest?: StoredSupervisorFleetManifestMember[];
  fleetManifestCount?: number;
  fleetManifestDigest?: string;
};

export function canonicalControlJobIds(
  jobIds: readonly Id<"jobs">[],
): Id<"jobs">[] {
  const sorted = [...jobIds].sort((left, right) =>
    String(left).localeCompare(String(right))
  );
  if (
    sorted.length > MISSION_SUPERVISOR_MAX_JOBS
    || new Set(sorted.map(String)).size !== sorted.length
  ) {
    throw new Error("Supervisor control batch membership is invalid");
  }
  return sorted;
}

export function validateLeaseFenceInput(args: {
  leaseOwner: string;
  leaseToken: string;
  leaseVersion: number;
  expectedEpoch: number;
  expectedDecisionSequence: number;
  expectedInputRevision: number;
}) {
  validateLeaseIdentity(args.leaseOwner, args.leaseToken);
  validFenceInteger(args.leaseVersion, "leaseVersion");
  validFenceInteger(args.expectedEpoch, "expectedEpoch");
  validFenceInteger(args.expectedDecisionSequence, "expectedDecisionSequence");
  validFenceInteger(args.expectedInputRevision, "expectedInputRevision");
}

export function leaseFenceMatches(
  state: MissionSupervisorState,
  args: {
    leaseOwner: string;
    leaseToken: string;
    leaseVersion: number;
    expectedEpoch: number;
    expectedDecisionSequence: number;
  },
): boolean {
  return state.state === "leased"
    && state.leaseOwner === args.leaseOwner
    && state.leaseToken === args.leaseToken
    && state.leaseVersion === args.leaseVersion
    && state.epoch === args.expectedEpoch
    && state.nextDecisionSequence === args.expectedDecisionSequence;
}

export function requireSha256Digest(value: string, field: string): string {
  if (!/^[0-9a-f]{64}$/.test(value)) {
    throw new Error(`${field} must be a lower-case SHA-256 digest`);
  }
  return value;
}

