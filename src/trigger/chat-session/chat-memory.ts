import { task } from "@trigger.dev/sdk/v3";
import { spawn } from "node:child_process";
import { memoryConfidence } from "../../lib/memory-governance";
import { codexReviewExecPrefix } from "../model-policy";
import { cleanupSubscriptionHome, prepareSubscriptionEnv, resolveSubscriptionAgentBin, verifyCodexSubscriptionPreflight, type AgentProvider } from "../subscription-runtime";
import { MEMORY_SUBSCRIPTION_VALIDITY_MS } from "../subscription-validity";
import { convexMutation } from "./convex-call";

// Stage 0 capture: a fast Luna pass extracts durable facts from the turn and
// persists them (decoupled from the conversation = far more reliable than
// in-turn tool calls; the mem0 / Letta sleep-time pattern).
async function extractAndSave(
  provider: AgentProvider,
  bin: string,
  env: NodeJS.ProcessEnv,
  userText: string,
  assistantText: string,
  sourceMessageId?: string,
): Promise<number> {
  const prompt =
    "From the exchange below, extract ONLY durable facts, preferences, decisions, or tasks worth " +
    "remembering long-term about Daniel or his projects. Output STRICT JSON: an array of " +
    '{"kind","title","body","tags","confidence"} where kind is one of fact|preference|decision|task|project and confidence is 0 to 1. ' +
    "Output [] if nothing is worth remembering. No prose, JSON only.\n\n" +
    `User: ${userText}\nAssistant: ${assistantText}`;
  const out = await new Promise<string>((resolve) => {
    const p = spawn(bin, [...codexReviewExecPrefix("luna"), "-"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let o = "";
    const timeout = setTimeout(() => p.kill("SIGKILL"), 90_000);
    p.stdout.on("data", (d) => (o += d.toString()));
    p.on("close", () => {
      clearTimeout(timeout);
      resolve(o);
    });
    p.on("error", () => {
      clearTimeout(timeout);
      resolve("");
    });
    p.stdin.end(prompt, "utf8");
  });
  const m = out.match(/\[[\s\S]*\]/);
  if (!m) return 0;
  let parsed: unknown;
  try {
    parsed = JSON.parse(m[0]) as unknown;
  } catch {
    return 0;
  }
  const items = Array.isArray(parsed)
    ? parsed.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    : [];
  let n = 0;
  for (const it of items.slice(0, 8)) {
    if (!it.title || !it.body) continue;
    await convexMutation("memory:write", {
      kind: String(it.kind || "fact"),
      title: String(it.title).slice(0, 120),
      body: String(it.body).slice(0, 1200),
      tags: Array.isArray(it.tags) ? it.tags.map(String).slice(0, 6) : [],
      confidence: memoryConfidence(it.confidence, 0.7),
      sourceMessageId,
    }).catch(() => {});
    n++;
  }
  return n;
}

export const chatMemory = task({
  id: "jarvis-chat-memory",
  queue: { name: "jarvis-memory", concurrencyLimit: 2 },
  machine: "small-1x",
  maxDuration: 180,
  run: async (payload: { userText: string; assistantText: string; sourceMessageId?: string }) => {
    const provider: AgentProvider = "codex";
    const prepared = await prepareSubscriptionEnv(provider, {
      scope: "memory",
      minimumValidityMs: MEMORY_SUBSCRIPTION_VALIDITY_MS,
    });
    try {
      const bin = resolveSubscriptionAgentBin(provider);
      if (prepared.error || !bin) return { saved: 0, error: prepared.error ?? "Codex binary unavailable" };
      const preflight = verifyCodexSubscriptionPreflight(bin, prepared.env);
      if (preflight.error) return { saved: 0, error: preflight.error };
      return { saved: await extractAndSave(provider, bin, prepared.env, payload.userText, payload.assistantText, payload.sourceMessageId) };
    } finally {
      cleanupSubscriptionHome(prepared.env);
    }
  },
});

