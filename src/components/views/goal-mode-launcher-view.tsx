"use client";
import { useState } from "react";
import { viewerFetch } from "@/lib/viewer-request";

/* ----------------------------- durable goal launcher ----------------------------- */

// Live ownership moved to FleetCommandCenter. This panel only creates a new
// durable goal, so opening it cannot create a second mission/work-detail view.
export function GoalModeLauncherView() {
  const [busy, setBusy] = useState<string | null>(null);
  const [goalDraft, setGoalDraft] = useState("");
  const [maxBuildSessions, setMaxBuildSessions] = useState(6);
  const [maxRevisionWaves, setMaxRevisionWaves] = useState(2);
  const [startError, setStartError] = useState("");
  const startGoal = async () => {
    const goal = goalDraft.trim();
    if (goal.length < 12) return;
    setBusy("start");
    setStartError("");
    try {
      const response = await viewerFetch("/api/goal-mode", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ goal, maxBuildSessions, maxRevisionWaves }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload?.missionId) throw new Error(String(payload?.error ?? "Goal Mode could not start."));
      setGoalDraft("");
    } catch (error) {
      setStartError(String(error instanceof Error ? error.message : error));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-auto p-5">
      <div className="mx-auto flex min-h-full max-w-2xl items-center justify-center">
        <div className="w-full rounded-2xl border border-cyan/20 bg-[radial-gradient(circle_at_50%_0%,rgba(0,255,136,.09),rgba(7,13,23,.88)_58%)] p-5 shadow-2xl backdrop-blur-xl">
          <div className="hud-label text-cyan">durable goal mode</div>
          <div className="mt-2 text-xl font-semibold text-ice">Give Jarvis the outcome, not a task list.</div>
          <p className="mt-2 max-w-xl text-xs leading-relaxed text-slate">Terra/xhigh designs and builds the path; unusually deep work uses Terra/ultra. Sol/max is held back for exceptional critical-risk validation.</p>
          <div className="mt-3 rounded-xl border border-cyan/15 bg-cyan/[0.04] px-3 py-2 text-[10px] leading-relaxed text-slate">Once started, the top-left live-work tile is the single command centre for the exact DAG, workers, handoffs, controls and realtime detail.</div>
          <textarea value={goalDraft} onChange={(event) => setGoalDraft(event.target.value)} rows={4} maxLength={500} placeholder="Example: Make the Rental Manager return workflow fully accurate, fast and proven in production…" className="mt-4 w-full resize-none rounded-xl border border-white/10 bg-black/25 px-3 py-3 text-sm leading-relaxed text-ice outline-none transition placeholder:text-slate/45 focus:border-cyan/35" />
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label className="grid gap-1 text-[9px] uppercase tracking-[0.14em] text-slate">max build sessions<select value={maxBuildSessions} onChange={(event) => setMaxBuildSessions(Number(event.target.value))} className="rounded-lg border border-white/10 bg-[#0b1422] px-2 py-1.5 text-[11px] normal-case tracking-normal text-ice outline-none">{[4, 6, 8].map((count) => <option key={count} value={count}>{count}</option>)}</select></label>
            <label className="grid gap-1 text-[9px] uppercase tracking-[0.14em] text-slate">repair waves<select value={maxRevisionWaves} onChange={(event) => setMaxRevisionWaves(Number(event.target.value))} className="rounded-lg border border-white/10 bg-[#0b1422] px-2 py-1.5 text-[11px] normal-case tracking-normal text-ice outline-none">{[1, 2, 3, 4].map((count) => <option key={count} value={count}>{count}</option>)}</select></label>
            <button disabled={busy === "start" || goalDraft.trim().length < 12} onClick={() => void startGoal()} className="ml-auto rounded-xl border border-cyan/35 bg-cyan/[0.09] px-4 py-2 text-[11px] font-medium text-cyan transition hover:bg-cyan/[0.16] disabled:cursor-not-allowed disabled:opacity-40">{busy === "start" ? "starting durable mission…" : "start goal mode"}</button>
          </div>
          {startError && <div role="alert" className="mt-3 rounded-lg border border-red-400/20 bg-red-400/[0.06] px-3 py-2 text-xs text-red-300">{startError}</div>}
        </div>
      </div>
    </div>
  );
}

