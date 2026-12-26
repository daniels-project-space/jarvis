import { metadata, tasks } from "@trigger.dev/sdk/v3";
import { randomUUID } from "node:crypto";
import { ConvexClient } from "convex/browser";
import { api } from "../../../convex/_generated/api";
import { shouldCaptureDurableMemory } from "../../lib/current-state";
import { visibleTurnText } from "../../lib/host-context";
import { stripAssistantApprovals } from "../../lib/sanitize";
import { buildContext } from "../../lib/context";
import { isSpeculativeResearchApplicable } from "../../lib/speculative-research";
import { buildBoundedFileContext, buildBoundedThreadFileCatalog } from "../../lib/chat-files";
import { codexModelFor, pickConversationTier, shouldUseLunaFastLane } from "../model-policy";
import { materializeCodexChatImages } from "../chat-image-input";
import { samePrivateAttachmentSources, type PrivateClaimAttachment } from "../private-attachment-fence";
import { cleanupSubscriptionHome, consumeSubscriptionAuth, prepareSubscriptionEnv, resolveSubscriptionAgentBin, verifyCodexSubscriptionPreflight, type AgentProvider } from "../subscription-runtime";
import { FOREGROUND_ADMISSION_RESERVE_MS, canClaimForegroundTurn, FOREGROUND_HANDOFF_OVERLAP_MS, FOREGROUND_IDLE_TIMEOUT_MS, FOREGROUND_RUNNER_LEASE_MS, FOREGROUND_SESSION_RENEWAL_RESERVE_MS, FOREGROUND_TURN_TIMEOUT_MS, type ForegroundTurnPayload } from "../foreground-policy";
import { abortForegroundLeaseWork } from "../foreground-lease";
import { successorLane, taskForForegroundLane, type ForegroundLane } from "../foreground-lanes";
import { buildForegroundTiming, type ForegroundTurnTiming } from "../foreground-timing";
import { CodexAppServer, type CodexTurnInput } from "../codex-app-server";
import { ForegroundSessionOwner } from "../foreground-session";
import { AgentToolBridge, JARVIS_DYNAMIC_TOOLS } from "../agent-tool-bridge";
import { settleAmbiguousForegroundFinalize } from "../foreground-convex-call";
import { CONVEX_URL, HANDOFF_AFTER_MS, PrivateAttachmentFenceChangedError, RUN_BUDGET_MS, createPrivateAttachmentFence, failForegroundStartup, refreshClaimAttachments, runTurn, waitForPending } from "./convex-url";
import { convexCall, convexMutation } from "./convex-call";
import type { QueueClaim } from "./convex-call";
import { waitForRunnerAvailability } from "./wait-for-runner-availability";

export async function processChatQueue(
  payload: ForegroundTurnPayload = {},
  lane: ForegroundLane = "primary",
) {
  let targetMessageId = payload.messageId;
  const source = payload.source ?? "conversation";
  // Foreground Jarvis is deliberately pinned to Daniel's ChatGPT subscription.
  // The old provider lookup now always returns Codex, so querying it added a
  // network round trip to every message without changing the selected brain.
  const provider: AgentProvider = "codex";
  const dispatchToken = process.env.JARVIS_DISPATCH_TOKEN;
  if (!dispatchToken) return await failForegroundStartup("JARVIS_DISPATCH_TOKEN is not configured");
  const workerToken = process.env.JARVIS_WORKER_TOKEN;
  if (!workerToken) return await failForegroundStartup("JARVIS_WORKER_TOKEN is not configured");
  // Duplicate wake tasks should exit before downloading credentials, cloning a
  // subscription home, or spawning the two subscription preflight commands.
  // The authoritative warm runner observes the durable queue via realtime.
  if (source !== "warm-handoff") {
    const existingLease = await convexCall("query", "chatQueue:runnerLeaseForWorker", {})
      .catch(() => null) as { updatedAt?: number } | null;
    if (existingLease?.updatedAt && Date.now() - existingLease.updatedAt < 25_000) {
      return { processed: 0, warmRunner: true };
    }
  }
  const prepared = await prepareSubscriptionEnv(provider, {
    scope: `foreground-${lane}`,
    minimumValidityMs: FOREGROUND_SESSION_RENEWAL_RESERVE_MS,
  });
  if (prepared.error) return await failForegroundStartup(prepared.error);
  const bin = resolveSubscriptionAgentBin(provider);
  if (!bin) {
    cleanupSubscriptionHome(prepared.env);
    return await failForegroundStartup(`${provider} binary not found`);
  }
  const preflight = verifyCodexSubscriptionPreflight(bin, prepared.env);
  if (preflight.error) {
    cleanupSubscriptionHome(prepared.env);
    return await failForegroundStartup(preflight.error);
  }
  const runnerId = randomUUID();
  const bridge = new AgentToolBridge(dispatchToken, {
    ownerToolReceiptSecret: workerToken,
    searchAttachedFiles: async (messageId, request) => await convexCall("query", "files:searchAttachedFiles", {
      messageId,
      mode: request.mode,
      text: request.query,
      fileId: request.fileId,
      afterOrdinal: request.afterOrdinal,
      limit: 6,
    }),
    authorizeTool: async (messageId, toolName) => await convexCall("query", "files:authorizeFileTool", {
      messageId,
      toolName,
    }) as { allowed: boolean; reason?: string },
  });
  const createServer = (serverEnv: NodeJS.ProcessEnv) => new CodexAppServer(bin, serverEnv, FOREGROUND_TURN_TIMEOUT_MS, {
      dynamicTools: JARVIS_DYNAMIC_TOOLS,
      dynamicToolsOnly: true,
      ephemeral: true,
      onDynamicToolCall: (call) => bridge.invoke(call),
      onAuthConsumed: () => consumeSubscriptionAuth(serverEnv),
    });
  let session: ForegroundSessionOwner<CodexAppServer>;
  try {
    session = new ForegroundSessionOwner({
      initial: prepared,
      scope: `foreground-${lane}`,
      createServer,
      prepare: (input) => prepareSubscriptionEnv(provider, input),
      preflight: (candidateEnv) => verifyCodexSubscriptionPreflight(bin, candidateEnv).error,
      cleanup: cleanupSubscriptionHome,
      onRenewalError: (signal) => {
        metadata.set("subscriptionSession", { status: "renewal_failed", signal });
        void metadata.flush().catch(() => undefined);
      },
      onRenewalReady: () => {
        metadata.set("subscriptionSession", { status: "ready" });
        void metadata.flush().catch(() => undefined);
      },
    });
  } catch (error) {
    cleanupSubscriptionHome(prepared.env);
    return await failForegroundStartup(error instanceof Error ? error.message : String(error));
  }
  const client = new ConvexClient(CONVEX_URL);
  // A handoff candidate pays startup cost inside the bounded overlap, but
  // never takes ownership from a still-serving runner.
  let ownsLease: boolean;
  try {
    // A lease means ready-to-claim, not merely "a container exists". Starting
    // first prevents API admission from trusting a worker stuck in CLI/auth
    // initialization.
    await session.start();
    ownsLease = source === "warm-handoff"
      ? await waitForRunnerAvailability(client, workerToken, runnerId, FOREGROUND_HANDOFF_OVERLAP_MS + FOREGROUND_RUNNER_LEASE_MS)
      : await convexMutation("chatQueue:touchRunner", { runnerId }) as boolean;
  } catch (error) {
    client.close();
    await session.close();
    throw error;
  }
  if (!ownsLease) {
    client.close();
    await session.close();
    return { processed: 0, warmRunner: true };
  }
  let leaseActive = true;
  let leaseClosing = false;
  let heartbeatPromise: Promise<void> = Promise.resolve();
  let activeTurn: { messageId: string; claimToken: string } | null = null;
  let activeTurnAbort: AbortController | null = null;
  const leaseAbort = new AbortController();
  const heartbeat = setInterval(() => {
    if (leaseClosing) return;
    heartbeatPromise = heartbeatPromise.catch(() => undefined).then(async () => {
      if (leaseClosing) return;
      const stillOwner = await convexMutation("chatQueue:touchRunner", {
        runnerId,
        activeMessageId: activeTurn?.messageId,
        claimToken: activeTurn?.claimToken,
      }).catch(() => true);
      if (stillOwner === false) {
        leaseActive = false;
        abortForegroundLeaseWork(leaseAbort, activeTurnAbort);
      }
    });
  }, 10_000);
  let handoffStarted = false;
  let handoffPromise: Promise<unknown> | null = null;
  const startHandoff = () => {
    if (handoffStarted) return;
    handoffStarted = true;
    const successorTask = taskForForegroundLane(successorLane(lane));
    handoffPromise = tasks.trigger(
      successorTask,
      { source: "warm-handoff" },
      { idempotencyKey: `jarvis-warm-${lane}-${runnerId}` },
    ).catch(() => null);
  };
  const handoffTimer = setTimeout(startHandoff, HANDOFF_AFTER_MS);

  const started = Date.now();
  const timings: ForegroundTurnTiming[] = [];
  let processed = 0;
  try {
  while (leaseActive && Date.now() - started < RUN_BUDGET_MS) {
    // Never claim work we cannot truthfully finish and deliver. Leaving it
    // pending makes it immediately eligible for the prewarmed successor.
    if (!canClaimForegroundTurn(RUN_BUDGET_MS - (Date.now() - started))) {
      startHandoff();
      break;
    }
    const claimStarted = Date.now();
    const exactTargetMessageId = targetMessageId;
    const claimToken = randomUUID();
    const claim = (targetMessageId
      ? await convexMutation("chatQueue:claimMessage", { messageId: targetMessageId, claimToken })
      : await convexMutation("chatQueue:claimNext", { claimToken })) as QueueClaim | null;
    const claimedAt = Date.now();
    if (!claim) {
      targetMessageId = undefined;
      if (exactTargetMessageId) break;
      const remaining = RUN_BUDGET_MS - (Date.now() - started) - FOREGROUND_ADMISSION_RESERVE_MS;
      if (remaining <= 0 || !(await waitForPending(
        client,
        workerToken,
        Math.min(remaining, FOREGROUND_IDLE_TIMEOUT_MS),
        leaseAbort.signal,
      ))) break;
      continue;
    }
    if (claim.guest) {
      await convexMutation("chatQueue:finalize", {
        messageId: claim.assistantId,
        threadId: claim.threadId,
        status: "error",
        finalText: "This expired browser session is no longer available. Reload Jarvis and resend.",
        claimToken: claim.claimToken,
      }).catch(() => {});
      targetMessageId = undefined;
      continue;
    }
    activeTurn = { messageId: claim.assistantId, claimToken: claim.claimToken };
    const cancellationAbort = new AbortController();
    activeTurnAbort = cancellationAbort;
    const stopCancellationWatch = client.onUpdate(
      api.chatQueue.turnCancellationForWorker,
      {
        messageId: claim.assistantId,
        claimToken: claim.claimToken,
        workerToken,
      },
      (cancelled) => { if (cancelled) cancellationAbort.abort(); },
      () => undefined,
    );
    try {
      const visibleUserText = visibleTurnText(claim.userText);
      const contextStarted = Date.now();
      // A queue claim may wait behind another foreground turn. Do not reuse
      // its private-object snapshot: deletion changes the durable file state
      // after claim, so an unavailable source is omitted while the user's
      // claimed text still receives a normal answer.
      const attachmentsBeforeMaterialization = await refreshClaimAttachments(claim);
      const model = pickConversationTier(visibleUserText);
      const contextPromise = buildContext(visibleUserText);
      const imageInputsPromise = materializeCodexChatImages(claim.userText, attachmentsBeforeMaterialization, {
        signal: cancellationAbort.signal,
      });
      const fileCatalog = buildBoundedThreadFileCatalog(claim.fileCatalog);
      const researchContext = claim.researchPrefetch
        && claim.researchPrefetch.expiresAt > Date.now()
        && isSpeculativeResearchApplicable(claim.researchPrefetch.basis, visibleUserText)
          ? claim.researchPrefetch.context
          : "";
      const stages: Partial<Record<"codexAck" | "firstDelta" | "firstConvexPaint", number>> = {};
      let contextReadyAt = contextStarted;
      let turn;
      if (claim.attachments.length === 0 && !claim.ownerToolAccess) {
        // A claim that never carried an attachment has no private-source fence
        // to acquire or revalidate. Keep a failed first live refresh on the
        // existing fenced path: its second read can still recover the file.
        // Start the static Codex thread immediately and let it overlap the
        // bounded context/image preparation; user bytes still wait for both.
        const pipelinedTurnInput = Promise.all([contextPromise, imageInputsPromise]).then(([baseContext, imageInputs]) => {
          contextReadyAt = Date.now();
          return {
            context: [baseContext, researchContext, fileCatalog].filter(Boolean).join("\n\n"),
            imageInputs,
          };
        });
        // If thread/start is rejected before it attaches its awaiter, retain a
        // rejection observer while preserving the original error for the turn.
        void pipelinedTurnInput.catch(() => undefined);
        const codexConversationId = shouldUseLunaFastLane(visibleUserText, model)
          ? `${claim.threadId}::luna-fast`
          : claim.threadId;
        turn = await session.runTurn((activeServer, onStarted) => runTurn(
          activeServer,
          codexConversationId,
          claim.assistantId,
          claim.claimToken,
          claim.userText,
          claim.history,
          pipelinedTurnInput.then((input) => input.context),
          pipelinedTurnInput.then((input) => input.imageInputs),
          model,
          false,
          {
            requestId: claim.requestId,
            threadId: claim.threadId,
            userMessageId: claim.userMessageId,
          },
          undefined,
          cancellationAbort,
          undefined,
          undefined,
          undefined,
          (stage) => {
            if (stage === "codexAck") onStarted();
            if (stages[stage] === undefined) stages[stage] = Date.now();
          },
        ));
      } else {
        // Context snapshots and private image reads are independent. Image
        // turns should pay the slower branch, not the sum of both branches.
        const [baseContext, initialImageInputs] = await Promise.all([contextPromise, imageInputsPromise]);
        // Refresh once after byte materialization, then pin the exact result in
        // CodexAppServer.beforeTurn. The later mutation is the authoritative
        // send boundary; this query lets us discard stale bytes early as well.
        let attachments = await refreshClaimAttachments(claim);
        let imageInputs = samePrivateAttachmentSources(attachmentsBeforeMaterialization, attachments)
          ? initialImageInputs
          : await materializeCodexChatImages(claim.userText, attachments, {
            signal: cancellationAbort.signal,
          });
        contextReadyAt = Date.now();
        const runAttachedAttempt = async (
          turnAttachments: readonly PrivateClaimAttachment[],
          turnImageInputs: NonNullable<CodexTurnInput["imageInputs"]>,
        ) => {
          const privateFence = createPrivateAttachmentFence(claim, turnAttachments);
          const context = [
            baseContext,
            researchContext,
            fileCatalog,
            buildBoundedFileContext([...turnAttachments]),
          ].filter(Boolean).join("\n\n");
          const lunaFastLane = shouldUseLunaFastLane(visibleUserText, model)
            && turnAttachments.length === 0
            && !claim.ownerToolAccess;
          const codexConversationId = lunaFastLane ? `${claim.threadId}::luna-fast` : claim.threadId;
          try {
            return await session.runTurn((activeServer, onStarted) => runTurn(
              activeServer,
              codexConversationId,
              claim.assistantId,
              claim.claimToken,
              claim.userText,
              claim.history,
              context,
              turnImageInputs,
              model,
              turnAttachments.length > 0,
              {
                requestId: claim.requestId,
                threadId: claim.threadId,
                userMessageId: claim.userMessageId,
              },
              claim.ownerToolAccess
                ? {
                  foregroundOwnerToolTurn: {
                    messageId: String(claim.userMessageId),
                    assistantId: String(claim.assistantId),
                    claimToken: claim.claimToken,
                    toolNames: claim.ownerToolNames ?? [],
                    ...(claim.ownerCalendarAndHubTodo ? { calendarAndHubTodo: true as const } : {}),
                  },
                }
                : undefined,
              cancellationAbort,
              privateFence.beforeTurn,
              privateFence.onTurnRequestWritten,
              privateFence.onTurnAccepted,
              (stage) => {
                if (stage === "codexAck") onStarted();
                if (stages[stage] === undefined) stages[stage] = Date.now();
              },
            ));
          } catch (error) {
            if (error instanceof PrivateAttachmentFenceChangedError && privateFence.requestWasWritten?.()) {
              throw new Error("private attachment admission became ambiguous");
            }
            throw error;
          } finally {
            await privateFence.cleanup?.().catch(() => undefined);
          }
        };
        try {
          turn = await runAttachedAttempt(attachments, imageInputs);
        } catch (error) {
          if (!(error instanceof PrivateAttachmentFenceChangedError)) throw error;
          // A source changed after the post-materialization refresh but before
          // `turn/start`. Rebuild once from durable state, then make a final
          // attachment-free attempt if it changes again.
          attachments = await refreshClaimAttachments(claim);
          imageInputs = await materializeCodexChatImages(claim.userText, attachments, {
            signal: cancellationAbort.signal,
          });
          try {
            turn = await runAttachedAttempt(attachments, imageInputs);
          } catch (retryError) {
            if (!(retryError instanceof PrivateAttachmentFenceChangedError)) throw retryError;
            turn = await runAttachedAttempt([], await materializeCodexChatImages(claim.userText, [], {
              signal: cancellationAbort.signal,
            }));
          }
        }
      }
      const modelFinishedAt = Date.now();
      const finalText =
        turn.finalText.trim() ||
        (turn.code === 0
          ? "(the agent finished without producing text)"
          : `⚠️ run failed (exit ${turn.code}). ${turn.stderr || ""}`.trim());
      const finalizeStarted = Date.now();
      const finalizeArgs = {
        messageId: claim.assistantId,
        threadId: claim.threadId,
        status: turn.finalText.trim() ? "done" as const : "error" as const,
        finalText,
        model: `codex · ${codexModelFor(model).model}`,
        claimToken: claim.claimToken,
      };
      const finalization = finalizeArgs.status === "done"
        ? await settleAmbiguousForegroundFinalize(() => convexMutation("chatQueue:finalize", finalizeArgs))
        : (await convexMutation("chatQueue:finalize", finalizeArgs), "finalized" as const);
      // A timeout after the answer crossed the transport is not evidence that
      // Convex rejected it. Do not let the generic error path overwrite that
      // answer; the exact retry above either confirms delivery or leaves the
      // claim for its existing token-fenced recovery path.
      if (finalization === "ambiguous") {
        activeTurn = null;
        return { processed, timings, finalization };
      }
      const deliveredAt = Date.now();
      // Memory capture is a separate background task. It must never hold the
      // warm conversational worker hostage after Daniel already has a reply.
      if (turn.finalText.trim() && shouldCaptureDurableMemory(visibleUserText)) void tasks.trigger("jarvis-chat-memory", {
        userText: visibleUserText,
        // An approval marker is a live, owner-only bearer receipt rather than
        // durable memory. The chat card is rendered from the stored turn; the
        // memory worker never needs the token or its sealed proposal.
        assistantText: stripAssistantApprovals(turn.finalText),
        sourceMessageId: targetMessageId ? String(targetMessageId) : undefined,
      }).catch(() => {});
      timings.push({
        claimMs: claimedAt - claimStarted,
        contextMs: contextReadyAt - contextStarted,
        codexAckMs: stages.codexAck ? stages.codexAck - contextReadyAt : undefined,
        firstDeltaMs: stages.firstDelta ? stages.firstDelta - contextReadyAt : undefined,
        firstConvexPaintMs: stages.firstConvexPaint ? stages.firstConvexPaint - contextReadyAt : undefined,
        completionMs: modelFinishedAt - contextReadyAt,
        finalizeMs: deliveredAt - finalizeStarted,
        deliveredMs: deliveredAt - claimStarted,
      });
      if (timings.length > 12) timings.shift();
      processed += 1;
      // Realtime metadata is deliberately per delivered turn, never per token.
      // It contains only durations and lets the active run be monitored before
      // its eventual four-hour cleanup path executes.
      metadata.set("foregroundTiming", buildForegroundTiming(timings, Date.now() - started, lane));
      await metadata.flush();
    } catch (error: unknown) {
      await convexMutation("chatQueue:finalize", {
        messageId: claim.assistantId,
        threadId: claim.threadId,
        status: "error",
        finalText: `⚠️ ${error instanceof Error ? error.message : String(error)}`,
        claimToken: claim.claimToken,
      }).catch(() => {});
    } finally {
      stopCancellationWatch();
      if (activeTurnAbort === cancellationAbort) activeTurnAbort = null;
    }
    activeTurn = null;
    // After its exact wake-up message, retain this authenticated CLI process
    // and drain rapid follow-ups. Duplicate queued wake tasks become no-ops.
    targetMessageId = undefined;
  }
    return { processed, timings };
  } finally {
    // A final structured snapshot records the bounded timing state even when
    // the worker exits through its cleanup path rather than a delivered turn.
    try {
      metadata.set("foregroundTiming", buildForegroundTiming(timings, Date.now() - started, lane));
      await metadata.flush();
    } finally {
      leaseClosing = true;
      abortForegroundLeaseWork(
        leaseAbort,
        activeTurnAbort,
        new Error("foreground runner retiring"),
      );
      clearInterval(heartbeat);
      clearTimeout(handoffTimer);
      await heartbeatPromise.catch(() => undefined);
      await handoffPromise;
      const retirement = await convexMutation("chatQueue:releaseRunner", { runnerId })
        .catch(() => null) as {
          released?: boolean;
          pendingMessageId?: string | null;
          pendingThreadId?: string | null;
          pendingDispatchEpoch?: number | null;
        } | null;
      if (
        retirement?.released
        && retirement.pendingMessageId
        && retirement.pendingThreadId
        && Number.isSafeInteger(retirement.pendingDispatchEpoch)
        && (retirement.pendingDispatchEpoch as number) >= 0
      ) {
        // Admission raced the realtime listener's final timeout. The atomic
        // retirement receipt transfers responsibility to one replacement wake;
        // this path is exceptional and adds no task to ordinary warm turns.
        await tasks.trigger(
          taskForForegroundLane(lane),
          {
            messageId: retirement.pendingMessageId,
            threadId: retirement.pendingThreadId,
            dispatchEpoch: retirement.pendingDispatchEpoch,
            source: "runner-retirement",
          },
          { idempotencyKey: `jarvis-retire-${retirement.pendingMessageId}` },
        ).catch(() => null);
      }
      await session.close();
      client.close();
    }
  }
}

