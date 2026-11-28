export type PendingForegroundRecoveryReceipt = {
  status?: unknown;
  messageId?: unknown;
  dispatchEpoch?: unknown;
};

export type PendingForegroundSignal = {
  messageId: string;
  threadId: string;
};

export type ForegroundRecoverySnapshot = {
  reaped: { requeued?: number; failed?: number; sessionsSettled?: number };
  pending: PendingForegroundSignal | null;
  warmRunner: boolean;
};

export async function loadForegroundRecoverySnapshot(
  readAtomic: () => Promise<ForegroundRecoverySnapshot | null>,
  readLegacy: () => Promise<ForegroundRecoverySnapshot>,
): Promise<ForegroundRecoverySnapshot> {
  try {
    const snapshot = await readAtomic();
    if (snapshot) return snapshot;
  } catch {
    // A staggered deployment or transient transport error uses the old
    // separately-recoverable operations until the atomic mutation is usable.
  }
  return await readLegacy();
}

export type PendingForegroundRecoveryResult = {
  status: string;
  dispatched: boolean;
  messageId?: string;
  dispatchEpoch?: number;
  runId?: string;
  reason?: "invalid-recovery-receipt";
};

type RecoveryDependencies = {
  requestRecovery: (signal: PendingForegroundSignal) => Promise<unknown>;
  trigger: (messageId: string, dispatchEpoch: number, threadId: string) => Promise<{ id: string }>;
};

export async function dispatchForegroundRecoverySnapshot(
  snapshot: ForegroundRecoverySnapshot,
  dependencies: RecoveryDependencies,
) {
  if (snapshot.warmRunner)
    return { warm: true, pending: Boolean(snapshot.pending), reaped: snapshot.reaped };
  if (!snapshot.pending)
    return { warm: false, pending: false, reaped: snapshot.reaped };
  const recovery = await dispatchPendingForegroundRecovery(snapshot.pending, dependencies);
  return { warm: false, pending: true, reaped: snapshot.reaped, ...recovery };
}

// A startup failure happens before a worker has claimed the durable turn. The
// queue's recovery mutation is the authority for bounding those wake attempts;
// dispatching Trigger directly would leave dispatchEpoch unchanged forever.
export async function dispatchPendingForegroundRecovery(
  signal: PendingForegroundSignal,
  dependencies: RecoveryDependencies,
): Promise<PendingForegroundRecoveryResult> {
  if (!signal.messageId || !signal.threadId) {
    return { status: "invalid", dispatched: false, reason: "invalid-recovery-receipt" };
  }
  const rawReceipt = await dependencies.requestRecovery(signal);
  const receipt = rawReceipt && typeof rawReceipt === "object"
    ? rawReceipt as PendingForegroundRecoveryReceipt
    : {};
  const status = typeof receipt.status === "string" ? receipt.status : "invalid";
  if (status !== "pending" && status !== "requeued") {
    return { status, dispatched: false };
  }

  const messageId = typeof receipt.messageId === "string" ? receipt.messageId : "";
  const dispatchEpoch = Number(receipt.dispatchEpoch);
  if (!messageId || !Number.isSafeInteger(dispatchEpoch) || dispatchEpoch < 1) {
    return { status, dispatched: false, reason: "invalid-recovery-receipt" };
  }

  const run = await dependencies.trigger(messageId, dispatchEpoch, signal.threadId);
  return {
    status,
    dispatched: true,
    messageId,
    dispatchEpoch,
    runId: run.id,
  };
}
