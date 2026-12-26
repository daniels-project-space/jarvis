import { ConvexClient } from "convex/browser";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type { BackgroundExecutionProfile } from "../../lib/background-execution-profile";
import { cleanupSubscriptionHome, missingSubscriptionTools, prepareSubscriptionEnv, resolveSubscriptionAgentBin, verifyCodexSubscriptionPreflight } from "../subscription-runtime";
import { syncExternalGoalRuns } from "../goal-runtime";
import { continueRepositoryDelivery } from "../github-delivery";
import { ExecutionLeaseMonitor } from "../execution-lease-monitor";
import { buildGitReviewReceipt } from "../git-review-receipt";
import { trustedGitReviewReceiptAuthority, verifyGitReviewReceiptEnvelope } from "../git-review-authority";
import { runCloudWorkspaceAgent } from "../cloud-agent-runner";
import { applyValidatedPatchToControllerCheckout, createCredentiallessGitArchive, persistPortableCheckpoint, prepareCloudWorkspaceExecution, replayCloudWorkspaceExecution } from "../cloud-workspace-controller";
import type { TriggerAgentDispatchPhase, TriggerAgentMachinePreset, TriggerAgentMachineReason } from "../../lib/trigger-machine";
import { createR2CheckpointStore } from "../cloud-checkpoint-r2";
import { configuredCloudWorkspaceProviderForCurrentTriggerDeployment } from "../cloud-workspace-providers";
import type { CloudProviderRuntimeAttestation } from "../cloud-provider-probe-attestation";
import type { CloudWorkspaceProvider } from "../cloud-workspace";
import type { AgentProgress, AgentRunnerAuthorityPhase, AgentRunnerEffectBoundary, AgentWorkerPayload } from "./agent-worker-payload";
import { CONVEX_URL, branchHasChanges, convexQuery, readGitObject, sh, verifyWork } from "./convex-url";

export type AgentRunnerBoundaryObservation = Readonly<{
  phase: AgentRunnerAuthorityPhase;
  authorityDigest: string;
  workOrderRevisionId: string;
  workOrderRevision: number;
  workOrderRevisionDigest: string;
  /** Present only at the Novita boundary and read from immutable authority. */
  policyTask?: string;
  backgroundExecutionProfile?: BackgroundExecutionProfile;
  schedulingBindingDigest: string;
  repository: string | null;
  sourceBranch: string | null;
  sourceHeadSha: string | null;
  triggerMachinePreset: TriggerAgentMachinePreset;
  triggerMachineReason: TriggerAgentMachineReason;
  dispatchGeneration: number;
  dispatchPhase: TriggerAgentDispatchPhase;
  dispatchReceiptDigest: string;
  dispatchPayloadDigest: string;
}>;

type ExecutionLeaseControl = Readonly<{
  status: () => Promise<string>;
  close: () => void;
}>;

type CloudWorkspaceProviderFactory = (
  env: Readonly<Record<string, string | undefined>>,
  runtimeAttestation: CloudProviderRuntimeAttestation,
) => CloudWorkspaceProvider | Promise<CloudWorkspaceProvider>;

export type AgentRunnerDependencies = Readonly<{
  onAuthorityBoundary: (
    effect: AgentRunnerEffectBoundary,
    authority: AgentRunnerBoundaryObservation,
  ) => void;
  resolveSubscriptionAgentBin: typeof resolveSubscriptionAgentBin;
  prepareSubscriptionEnv: typeof prepareSubscriptionEnv;
  cleanupSubscriptionHome: typeof cleanupSubscriptionHome;
  verifyCodexSubscriptionPreflight: typeof verifyCodexSubscriptionPreflight;
  missingSubscriptionTools: typeof missingSubscriptionTools;
  configuredCloudWorkspaceProvider: CloudWorkspaceProviderFactory;
  runCommand: typeof sh;
  readGitObject: typeof readGitObject;
  createCredentiallessGitArchive: typeof createCredentiallessGitArchive;
  createR2CheckpointStore: typeof createR2CheckpointStore;
  prepareCloudWorkspaceExecution: typeof prepareCloudWorkspaceExecution;
  replayCloudWorkspaceExecution: typeof replayCloudWorkspaceExecution;
  runCloudWorkspaceAgent: typeof runCloudWorkspaceAgent;
  persistPortableCheckpoint: typeof persistPortableCheckpoint;
  applyValidatedPatchToControllerCheckout: typeof applyValidatedPatchToControllerCheckout;
  trustedGitReviewReceiptAuthority: typeof trustedGitReviewReceiptAuthority;
  verifyGitReviewReceiptEnvelope: typeof verifyGitReviewReceiptEnvelope;
  buildGitReviewReceipt: typeof buildGitReviewReceipt;
  verifyWork: typeof verifyWork;
  branchHasChanges: typeof branchHasChanges;
  continueRepositoryDelivery: typeof continueRepositoryDelivery;
  providerFetch: typeof fetch;
  syncExternalGoalRuns: typeof syncExternalGoalRuns;
  createExecutionLeaseControl: (options: {
    jobId: string;
    expectedAttempt: number;
    expectedSteerRevision: number;
    workerToken?: string;
  }) => ExecutionLeaseControl;
}>;

export type AgentHarnessOptions = {
  reservation: AgentWorkerPayload & { workerRunId: string };
  runtimeAttestation: CloudProviderRuntimeAttestation;
  onProgress?: (progress: AgentProgress) => void;
  dependencies?: AgentRunnerDependencies;
  /**
   * Soft wall-clock budget supplied by the Trigger task. It expires before
   * Trigger's hard maxDuration so the specialist can checkpoint safely.
   */
  workerDeadlineAt?: number;
};

export function createProductionAgentRunnerDependencies(): AgentRunnerDependencies {
  return {
    onAuthorityBoundary: () => {},
    resolveSubscriptionAgentBin,
    prepareSubscriptionEnv,
    cleanupSubscriptionHome,
    verifyCodexSubscriptionPreflight,
    missingSubscriptionTools,
    configuredCloudWorkspaceProvider: configuredCloudWorkspaceProviderForCurrentTriggerDeployment,
    runCommand: sh,
    readGitObject,
    createCredentiallessGitArchive,
    createR2CheckpointStore,
    prepareCloudWorkspaceExecution,
    replayCloudWorkspaceExecution,
    runCloudWorkspaceAgent,
    persistPortableCheckpoint,
    applyValidatedPatchToControllerCheckout,
    trustedGitReviewReceiptAuthority,
    verifyGitReviewReceiptEnvelope,
    buildGitReviewReceipt,
    verifyWork,
    branchHasChanges,
    continueRepositoryDelivery,
    providerFetch: fetch,
    syncExternalGoalRuns,
    createExecutionLeaseControl: ({ jobId, expectedAttempt, expectedSteerRevision, workerToken }) => {
      const controlClient = new ConvexClient(CONVEX_URL);
      const leaseMonitor = new ExecutionLeaseMonitor(
        expectedAttempt,
        expectedSteerRevision,
        async () => await convexQuery("jobs:executionLease", { jobId }),
      );
      const unsubscribe = controlClient.onUpdate(
        api.jobs.executionLease,
        { jobId: jobId as Id<"jobs">, workerToken },
        (lease) => leaseMonitor.observe(lease),
        () => { /* monitor retains only its bounded known-good snapshot */ },
      );
      return {
        status: async () => await leaseMonitor.status(),
        close: () => {
          unsubscribe();
          controlClient.close();
        },
      };
    },
  };
}

