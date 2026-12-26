import { task } from "@trigger.dev/sdk/v3";
import { z } from "zod";
import { MAX_AUTONOMOUS_RECOVERIES, MAX_JOBS, MAX_RECOVERY_BATCH, MAX_RECOVERY_GENERATION, boundedString, digest, nonNegativeInteger, nullableDigest, positiveInteger } from "./primitives";
import { MAX_REQUEST_BYTES, MAX_SUPERSESSIONS, projectAdmissionSchema } from "./mission-supervisor-queue";
import { SAFE_ID, TERMINAL_CODE } from "./primitives";

export const workReceiptSchema = z.object({
  jobId: boundedString(160),
  attempt: positiveInteger,
  protocolVersion: z.literal(2).nullable(),
  receiptDigest: nullableDigest,
  terminalCode: z.string().regex(TERMINAL_CODE).nullable(),
  recoveryDisposition: z.enum([
    "none",
    "retryable",
    "remediable",
    "needs_input",
    "operator_stop",
  ]).nullable(),
  observedInputRevision: nonNegativeInteger.nullable(),
  status: boundedString(40),
  verification: boundedString(40),
  authorityDigest: nullableDigest,
  schedulingBindingDigest: nullableDigest,
  workOrderRevisionId: boundedString(160).nullable(),
  workOrderRevision: nonNegativeInteger.nullable(),
  workOrderRevisionDigest: nullableDigest,
  canonicalProjectId: boundedString(120).nullable(),
  repository: boundedString(120).nullable(),
  resultDigest: nullableDigest,
  evidenceDigest: nullableDigest,
  acceptanceEvidence: z.array(boundedString(500)).max(8),
  artifacts: z.array(boundedString(500)).max(8),
  reviewReceiptDigest: nullableDigest,
}).strict();

export const snapshotJobSchema = z.object({
  jobId: boundedString(160),
  supervisorEpoch: nonNegativeInteger.nullable(),
  supervisorDecisionKey: boundedString(200).nullable(),
  supervisorJobOrdinal: nonNegativeInteger.nullable(),
  label: boundedString(80).nullable(),
  task: boundedString(600),
  taskDigest: digest,
  repo: boundedString(120).nullable(),
  status: z.enum([
    "pending",
    "queued",
    "dispatching",
    "running",
    "checkpointed",
    "paused",
    "steering",
    "steered",
    "awaiting_approval",
    "needs_input",
    "stalled",
    "blocked",
    "done",
    "error",
    "failed",
    "cancelled",
  ]),
  readonly: z.boolean().nullable(),
  agentId: boundedString(40).nullable(),
  model: boundedString(24).nullable(),
  reasoningEffort: boundedString(24).nullable(),
  risk: boundedString(24).nullable(),
  priority: z.number().min(0).max(100).nullable(),
  approvalRequired: z.boolean().nullable(),
  approvalStatus: boundedString(32).nullable(),
  approvalReason: boundedString(300).nullable(),
  attempt: positiveInteger,
  maxAttempts: positiveInteger,
  steer: boundedString(500).nullable(),
  steerDigest: nullableDigest,
  steerRevision: nonNegativeInteger,
  dependsOn: z.array(boundedString(160)).max(16),
  dependsOnDigest: digest,
  acceptanceCriteria: z.array(boundedString(500)).max(8),
  acceptanceCriteriaDigest: digest,
  authorityDigest: nullableDigest,
  workOrderRevision: nonNegativeInteger.nullable(),
  workOrderRevisionDigest: nullableDigest,
  schedulingBindingDigest: nullableDigest,
  sourceAdmissionDigest: nullableDigest,
  sourceHeadSha: boundedString(80).nullable(),
  integrationState: boundedString(40).nullable(),
  deliveryStatus: boundedString(32).nullable(),
  reviewReceiptDigest: nullableDigest,
  result: boundedString(2_000).nullable(),
  resultDigest: nullableDigest,
  evidenceDigest: nullableDigest,
  verificationVerdict: boundedString(32).nullable(),
  verificationNote: boundedString(500).nullable(),
  evidenceSummary: boundedString(500).nullable(),
  evidenceSummaryDigest: nullableDigest,
  stallReason: boundedString(400).nullable(),
  completedAt: nonNegativeInteger.nullable(),
  receipt: workReceiptSchema.nullable(),
}).strict();

export const supersessionSchema = z.object({
  supersessionId: boundedString(160),
  supersessionKey: digest,
  supersessionDigest: digest,
  decisionKey: digest,
  decisionOrdinal: nonNegativeInteger,
  mode: z.enum(["retry", "remediate", "input_revision"]),
  rootJobId: boundedString(160),
  generation: z.number().int().min(1).max(MAX_RECOVERY_GENERATION).safe(),
  autonomousRecoveryCount: z.number()
    .int()
    .min(0)
    .max(MAX_AUTONOMOUS_RECOVERIES)
    .safe(),
  predecessorJobId: boundedString(160),
  predecessorAttempt: positiveInteger,
  predecessorReceiptDigest: digest,
  successorJobId: boundedString(160),
  successorSchedulingBindingDigest: digest,
  successorWorkOrderRevisionId: boundedString(160),
  successorWorkOrderRevisionDigest: digest,
  successorCanonicalProjectId: boundedString(120),
  successorRepository: boundedString(120).nullable(),
  successorSourceAdmissionDigest: digest,
  observedInputRevision: nonNegativeInteger,
  inputControlReceiptId: boundedString(160).nullable(),
  inputControlRequestDigest: nullableDigest,
  inputControlDigest: nullableDigest,
}).strict().superRefine((edge, context) => {
  const inputBindings = [
    edge.inputControlReceiptId,
    edge.inputControlRequestDigest,
    edge.inputControlDigest,
  ];
  if (
    edge.mode === "input_revision"
      ? inputBindings.some((binding) => binding === null)
      : inputBindings.some((binding) => binding !== null)
  ) {
    context.addIssue({
      code: "custom",
      path: ["inputControlReceiptId"],
      message: "Supersession input authority does not match its recovery mode",
    });
  }
});

const pendingInputAuthoritySchema = z.object({
  requestDecisionKey: digest,
  requestObservedInputRevision: nonNegativeInteger,
  predecessorJobId: boundedString(160),
  predecessorAttempt: positiveInteger,
  predecessorReceiptId: boundedString(160),
  predecessorReceiptDigest: digest,
  terminalCode: z.string().regex(TERMINAL_CODE).nullable(),
  recoveryDisposition: z.enum([
    "retryable",
    "remediable",
    "needs_input",
    "operator_stop",
  ]).nullable(),
  controlReceiptId: boundedString(160).nullable(),
  controlRequestDigest: nullableDigest,
  controlInputDigest: nullableDigest,
  controlExpectedInputRevision: nonNegativeInteger.nullable(),
  controlResultInputRevision: nonNegativeInteger.nullable(),
  steerDigest: nullableDigest,
  steerDigestMatchesControl: z.boolean(),
}).strict();

export const authoritativeSnapshotSchema = z.object({
  protocolVersion: z.literal(1),
  mission: z.object({
    missionId: boundedString(160),
    goal: boundedString(500).min(12),
    mode: z.literal("supervised"),
    status: z.literal("running"),
    originThreadId: boundedString(120),
    priority: z.number().min(0).max(100),
    risk: z.enum(["low", "medium", "high", "consequential"]),
    acceptanceCriteria: z.array(boundedString(500)).max(8),
    acceptanceCriteriaDigest: digest,
    projectAdmissions: z.array(projectAdmissionSchema).min(1).max(16),
    controlRequested: boundedString(80).nullable(),
    steer: boundedString(2_000).nullable(),
    steerDigest: nullableDigest,
    steerRevision: nonNegativeInteger,
    failureReason: boundedString(600).nullable(),
    failureReasonDigest: nullableDigest,
  }).strict(),
  supervisor: z.object({
    requestDigest: digest,
    requestPayloadJson: boundedString(MAX_REQUEST_BYTES),
    epoch: positiveInteger,
    nextDecisionSequence: positiveInteger,
    inputRevision: nonNegativeInteger,
    handledInputRevision: nonNegativeInteger,
    dirtyJobIds: z.array(boundedString(160)).max(MAX_JOBS),
    totalJobs: nonNegativeInteger,
    maxJobs: positiveInteger.max(MAX_JOBS),
    decisionCount: nonNegativeInteger,
    maxDecisions: positiveInteger,
    deadlineAt: positiveInteger,
    lastDecisionKey: boundedString(240).nullable(),
    lastDecisionDigest: nullableDigest,
  }).strict(),
  jobs: z.array(snapshotJobSchema).max(MAX_JOBS),
  pendingInputAuthority: pendingInputAuthoritySchema.nullable(),
  supersessions: z.array(supersessionSchema).max(MAX_SUPERSESSIONS),
}).strict();

export type PendingInputAuthority = z.infer<typeof pendingInputAuthoritySchema>;

export const dueEntrySchema = z.object({
  missionId: boundedString(160).regex(SAFE_ID),
  state: z.enum(["ready", "waiting", "leased"]),
  epoch: positiveInteger,
  nextDecisionSequence: positiveInteger,
  inputRevision: nonNegativeInteger,
  expectedLeaseVersion: nonNegativeInteger,
  nextTickAt: nonNegativeInteger.optional(),
  leaseUntil: nonNegativeInteger.optional(),
}).strict();

export const rolloutQuarantineSchema = z.object({
  examined: nonNegativeInteger,
  quarantined: nonNegativeInteger,
}).strict();

export const claimFailureSchema = z.object({
  claimed: z.literal(false),
  reason: boundedString(120),
  escalated: z.boolean().optional(),
  attentionItemId: boundedString(160).optional(),
}).strict();

export const renewSuccessSchema = z.object({
  renewed: z.literal(true),
  leaseVersion: positiveInteger,
  leaseUntil: positiveInteger,
  inputRevision: nonNegativeInteger,
}).strict();

export const renewFailureSchema = z.object({
  renewed: z.literal(false),
  reason: boundedString(120),
  stale: z.boolean().optional(),
  released: z.boolean().optional(),
  inputRevision: nonNegativeInteger.optional(),
}).strict();

export const releaseResultSchema = z.union([
  z.object({
    released: z.literal(false),
    reason: boundedString(120),
  }).strict(),
  z.object({
    released: z.literal(true),
    stale: z.boolean(),
    escalated: z.boolean(),
    failures: positiveInteger.optional(),
    errorCode: boundedString(80).optional(),
    attentionItemId: boundedString(160).optional(),
    backoffMs: positiveInteger.optional(),
    nextTickAt: positiveInteger.optional(),
    reason: boundedString(120).optional(),
    inputRevision: nonNegativeInteger.optional(),
  }).strict(),
]);

export const commitSuccessSchema = z.object({
  committed: z.literal(true),
  replayed: z.boolean(),
  decisionId: boundedString(160),
  decisionKey: boundedString(240),
  kind: z.enum([
    "delegate",
    "recover",
    "wait",
    "request_input",
    "replan",
    "synthesize",
    "fail",
  ]),
  resultState: boundedString(80),
  nextTickAt: positiveInteger.optional(),
  createdJobIds: z.array(boundedString(160)).max(6),
  supersessionIds: z.array(boundedString(160)).max(MAX_RECOVERY_BATCH),
  attentionItemId: boundedString(160).optional(),
  chatMessageIds: z.array(boundedString(160)).max(4),
}).strict();

export const commitFailureSchema = z.object({
  committed: z.literal(false),
  replayed: z.literal(false),
  reason: boundedString(120),
  jobId: boundedString(160).optional(),
}).strict();

export const synthesisOutputSchema = z.object({
  summary: boundedString(4_000).min(12),
  evidence: z.array(boundedString(500).min(1)).min(1).max(MAX_JOBS),
}).strict();

