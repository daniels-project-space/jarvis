import { v } from "convex/values";

export const projectSourceAdmission = v.object({
  protocolVersion: v.literal(2),
  canonicalProjectId: v.string(),
  repository: v.optional(v.string()),
  sourceProvider: v.union(v.literal("github"), v.literal("none")),
  sourceBranch: v.optional(v.string()),
  sourceRef: v.optional(v.string()),
  sourceHeadSha: v.optional(v.string()),
  sourceObservedAt: v.number(),
  sourceAdmissionDigest: v.string(),
});

export const missionSupervisorStateValidator = v.union(
  v.literal("ready"),
  v.literal("leased"),
  v.literal("waiting"),
  v.literal("paused"),
  v.literal("needs_input"),
  v.literal("terminal"),
);

export const missionSupervisorDecisionKindValidator = v.union(
  v.literal("delegate"),
  v.literal("recover"),
  v.literal("wait"),
  v.literal("request_input"),
  v.literal("replan"),
  v.literal("synthesize"),
  v.literal("fail"),
);

export const missionSupervisorModelTierValidator = v.union(
  v.literal("luna"),
  v.literal("terra"),
  v.literal("sol"),
);

// This is intentionally an explicit false-only capability snapshot. The
// provider/model transport belongs to the immutable work order, never to a
// mutable job update or environment toggle.
const backgroundExecutionAuthorityValidator = v.object({
  external: v.literal(false),
  apps: v.literal(false),
  secrets: v.literal(false),
  network: v.literal(false),
});

export const backgroundExecutionProfileValidator = v.union(
  v.object({
    version: v.literal(1),
    provider: v.literal("codex-subscription"),
    modelTier: missionSupervisorModelTierValidator,
    readonly: v.boolean(),
    authority: backgroundExecutionAuthorityValidator,
    repositoryCapabilities: v.array(v.string()),
  }),
  v.object({
    version: v.literal(2),
    provider: v.literal("codex-subscription"),
    // The untrusted Qwen stage is reviewed by Terra; it never lowers the
    // sealed Codex executor to the draft model's budget tier.
    modelTier: v.literal("terra"),
    readonly: v.boolean(),
    authority: backgroundExecutionAuthorityValidator,
    repositoryCapabilities: v.array(v.string()),
    novitaPatchProposer: v.object({
      adapterId: v.literal("novita-qwen-patch-proposer-v1"),
      configDigest: v.string(),
      endpointId: v.string(),
      modelId: v.string(),
      modelRevision: v.string(),
      imageDigest: v.string(),
      quantization: v.literal("gptq-int4"),
      api: v.literal("openai-chat-completions"),
      endpointAuth: v.literal("hmac-sha256-v1"),
      requestLimits: v.object({
        maxInputBytes: v.number(),
        maxOutputTokens: v.number(),
        maxTurns: v.literal(1),
        timeoutMs: v.number(),
      }),
    }),
  }),
);

// Keep the browser errand execution contract in the durable schema rather
// than accepting an untyped JSON blob. `approvedSteps` is a snapshot taken at
// the owner decision boundary; legacy unsealed rows intentionally cannot run.
export const browserErrandEnvelopeValidator = v.object({
  allowedHosts: v.array(v.string()),
  allowedActions: v.array(v.string()),
  maxSends: v.number(),
  maxSteps: v.number(),
  ttlMs: v.number(),
});

export const browserErrandStepValidator = v.union(
  v.object({ action: v.literal("navigate"), url: v.string(), label: v.optional(v.string()) }),
  v.object({ action: v.literal("read"), selector: v.optional(v.string()), limit: v.optional(v.number()), label: v.optional(v.string()) }),
  v.object({ action: v.literal("click"), selector: v.string(), label: v.optional(v.string()) }),
  v.object({ action: v.literal("type"), selector: v.string(), text: v.string(), label: v.optional(v.string()) }),
  v.object({ action: v.literal("select"), selector: v.string(), value: v.string(), label: v.optional(v.string()) }),
  v.object({ action: v.literal("screenshot"), fullPage: v.optional(v.boolean()), label: v.optional(v.string()) }),
  v.object({ action: v.literal("send"), selector: v.string(), label: v.optional(v.string()) }),
);

export const missionSupervisorDecisionOriginValidator = v.union(
  v.literal("model"),
  v.literal("policy"),
);

export const missionSupervisorControlActionValidator = v.union(
  v.literal("pause"),
  v.literal("resume"),
  v.literal("cancel"),
  v.literal("steer"),
  v.literal("provide_input"),
);

export const supervisorFleetManifestMemberValidator = v.object({
  protocolVersion: v.literal(1),
  jobId: v.id("jobs"),
  workAttemptId: v.id("workAttempts"),
  attempt: v.number(),
  phase: v.union(v.literal("specialist"), v.literal("delivery")),
  authorityDigest: v.string(),
  schedulingAdmissionId: v.id("jobSchedulingAdmissions"),
  schedulingBindingDigest: v.string(),
  schedulingGroupKey: v.string(),
  workOrderRevisionId: v.id("workOrderRevisions"),
  workOrderRevision: v.number(),
  workOrderRevisionDigest: v.string(),
  nextRunAt: v.number(),
  priority: v.number(),
  createdAt: v.number(),
  writeLineage: v.optional(v.string()),
  approvalId: v.optional(v.id("approvals")),
  approvalResolvedAt: v.optional(v.number()),
  deliveryAttemptId: v.optional(v.id("deliveryAttempts")),
  deliverySourceWorkAttempt: v.optional(v.number()),
  deliveryGeneration: v.optional(v.number()),
  reviewReceiptId: v.optional(v.id("reviewReceipts")),
  reviewReceiptDigest: v.optional(v.string()),
  memberDigest: v.string(),
});

