"use client";

export function agentName(id: string) {
  return ({ paul: "Paul", atlas: "Atlas", iris: "Iris", maya: "Maya", sentry: "Sentry", jarvis: "JARVIS" } as Record<string, string>)[id]
    ?? id.charAt(0).toUpperCase() + id.slice(1);
}

export type WorkRealtimeTicket = {
  key: string;
  runId: string;
  accessToken: string;
  state: "idle" | "connecting" | "connected" | "durable";
};

export const WORK_REALTIME_RETRY_MS = [2_000, 6_000, 15_000] as const;

export const workRealtimeTicketCache = new Map<string, WorkRealtimeTicket & { acquiredAt: number }>();

