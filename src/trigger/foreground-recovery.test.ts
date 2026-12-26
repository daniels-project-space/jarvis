import { fileURLToPath } from "node:url";
import { readModularSource } from "../test/read-modular-source";
import { describe, expect, it, vi } from "vitest";
import {
  dispatchForegroundRecoverySnapshot,
  dispatchPendingForegroundRecovery,
  loadForegroundRecoverySnapshot,
} from "./foreground-recovery";

describe("foreground pre-claim recovery dispatch", () => {
  it("uses the atomic snapshot first and preserves the complete reaper fallback", async () => {
    const atomic = vi.fn().mockRejectedValue(new Error("function not deployed yet"));
    const legacy = vi.fn().mockResolvedValue({
      reaped: { requeued: 2, failed: 1, sessionsSettled: 0 },
      pending: { messageId: "message-1", threadId: "main" },
      warmRunner: false,
    });

    await expect(loadForegroundRecoverySnapshot(atomic, legacy)).resolves.toEqual({
      reaped: { requeued: 2, failed: 1, sessionsSettled: 0 },
      pending: { messageId: "message-1", threadId: "main" },
      warmRunner: false,
    });
    expect(atomic).toHaveBeenCalledOnce();
    expect(legacy).toHaveBeenCalledOnce();
  });

  it("keeps stale-chat reaping on its dedicated recovery schedule", () => {
    const source = readModularSource(fileURLToPath(new URL("./agent-runner.ts", import.meta.url)));
    const start = source.indexOf("export async function runAgentMaintenance(");
    const nextExport = source.indexOf("\nexport ", start + 1);
    const end = nextExport === -1 ? source.length : nextExport;

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(source.slice(start, end)).not.toContain("chatQueue:reapStuck");
  });

  it("skips queue recovery writes while an authenticated runner is warm", async () => {
    const requestRecovery = vi.fn();
    const trigger = vi.fn();

    await expect(dispatchForegroundRecoverySnapshot({
      reaped: { requeued: 0, failed: 0, sessionsSettled: 0 },
      pending: { messageId: "message-1", threadId: "main" },
      warmRunner: true,
    }, { requestRecovery, trigger })).resolves.toMatchObject({
      warm: true,
      pending: true,
      reaped: { requeued: 0 },
    });
    expect(requestRecovery).not.toHaveBeenCalled();
    expect(trigger).not.toHaveBeenCalled();
  });

  it("does no recovery mutation or Trigger submission on an idle snapshot", async () => {
    const requestRecovery = vi.fn();
    const trigger = vi.fn();

    await expect(dispatchForegroundRecoverySnapshot({
      reaped: { requeued: 0, failed: 0, sessionsSettled: 0 },
      pending: null,
      warmRunner: false,
    }, { requestRecovery, trigger })).resolves.toMatchObject({
      warm: false,
      pending: false,
    });
    expect(requestRecovery).not.toHaveBeenCalled();
    expect(trigger).not.toHaveBeenCalled();
  });

  it("routes pending snapshot work through the bounded durable recovery receipt", async () => {
    const requestRecovery = vi.fn().mockResolvedValue({
      status: "pending",
      messageId: "message-1",
      dispatchEpoch: 3,
    });
    const trigger = vi.fn().mockResolvedValue({ id: "run-1" });

    await expect(dispatchForegroundRecoverySnapshot({
      reaped: { requeued: 1, failed: 0, sessionsSettled: 0 },
      pending: { messageId: "message-1", threadId: "main" },
      warmRunner: false,
    }, { requestRecovery, trigger })).resolves.toMatchObject({
      warm: false,
      pending: true,
      reaped: { requeued: 1 },
      dispatched: true,
      dispatchEpoch: 3,
    });
    expect(requestRecovery).toHaveBeenCalledOnce();
    expect(trigger).toHaveBeenCalledOnce();
  });

  it("uses the queue's bounded recovery receipt before waking Trigger", async () => {
    const requestRecovery = vi.fn().mockResolvedValue({
      status: "pending",
      messageId: "message-1",
      dispatchEpoch: 2,
    });
    const trigger = vi.fn().mockResolvedValue({ id: "run-1" });

    await expect(dispatchPendingForegroundRecovery({ messageId: "message-1", threadId: "travel" }, { requestRecovery, trigger }))
      .resolves.toEqual({
        status: "pending",
        dispatched: true,
        messageId: "message-1",
        dispatchEpoch: 2,
        runId: "run-1",
      });
    expect(requestRecovery).toHaveBeenCalledWith({ messageId: "message-1", threadId: "travel" });
    expect(trigger).toHaveBeenCalledOnce();
    expect(trigger).toHaveBeenCalledWith("message-1", 2, "travel");
  });

  it("does not create another task after the durable queue has closed recovery", async () => {
    const requestRecovery = vi.fn().mockResolvedValue({ status: "failed" });
    const trigger = vi.fn();

    await expect(dispatchPendingForegroundRecovery({ messageId: "message-1", threadId: "main" }, { requestRecovery, trigger }))
      .resolves.toEqual({ status: "failed", dispatched: false });
    expect(trigger).not.toHaveBeenCalled();
  });

  it("fails closed when a recoverable receipt lacks its bounded wake identity", async () => {
    const requestRecovery = vi.fn().mockResolvedValue({
      status: "pending",
      messageId: "message-1",
      dispatchEpoch: 0,
    });
    const trigger = vi.fn();

    await expect(dispatchPendingForegroundRecovery({ messageId: "message-1", threadId: "main" }, { requestRecovery, trigger }))
      .resolves.toEqual({
        status: "pending",
        dispatched: false,
        reason: "invalid-recovery-receipt",
      });
    expect(trigger).not.toHaveBeenCalled();
  });

  it("fails closed without an exact thread scope", async () => {
    const requestRecovery = vi.fn();
    const trigger = vi.fn();

    await expect(dispatchPendingForegroundRecovery({ messageId: "message-1", threadId: "" }, { requestRecovery, trigger }))
      .resolves.toEqual({
        status: "invalid",
        dispatched: false,
        reason: "invalid-recovery-receipt",
      });
    expect(requestRecovery).not.toHaveBeenCalled();
    expect(trigger).not.toHaveBeenCalled();
  });
});
