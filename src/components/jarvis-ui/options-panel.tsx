"use client";
import { useEffect, useState } from "react";
import { api } from "../../../convex/_generated/api";
import { useJarvisQuery } from "@/lib/secure-convex";
import type { JarvisPermissionState } from "@/lib/permissions";
import { viewerFetch } from "@/lib/viewer-request";
import type { GoogleOAuthReturnNotice } from "@/lib/google-oauth-return";
import { googleOAuthServerStatusFromReadiness, googleOAuthStatusPresentation, type GoogleOAuthConnectionStatus, type GoogleOAuthServerStatus } from "@/lib/google-oauth-status";
import { hubActionsStatusPresentation, type HubActionsStatus } from "@/lib/hub-actions-status";
import { hubContextStatusPresentation, type HubContextStatus } from "@/lib/hub-context-status";
import { controllerSessionStatusPresentation, type ControllerSessionReadiness } from "@/lib/codex-session-status";
import { isNovitaPatchProposerStatus, novitaPatchProposerStatusPresentation, type NovitaPatchProposerStatus } from "@/lib/novita-patch-proposer-status";
import { BackgroundReadinessControl } from "../BackgroundReadinessControl";
import { CloudProviderProbeControl } from "../CloudProviderProbeControl";
import type { JarvisPrefs } from "./safe-embedded-message-text";
import { OPTION_MOODS } from "./gmail-send-approval-card";

export function OptionsPanel({
  prefs, setPref, permissions, permissionBusy, onEnableMicrophone, live, locOn, onLocation, onClose, onToggleLive, onMood, onClearMood, onOpenLibrary, onOpenTravel, onOpenGoals, onMacSetup, googleOAuthNotice, controllerSessionReadiness, owner,
}: {
  prefs: JarvisPrefs;
  setPref: (k: keyof JarvisPrefs, v: string | boolean) => void;
  permissions: JarvisPermissionState;
  permissionBusy: boolean;
  onEnableMicrophone: () => void;
  live: string;
  locOn: boolean;
  onLocation: () => void;
  onClose: () => void;
  onToggleLive: () => void;
  onMood: (m: string) => void;
  onClearMood: () => void;
  onOpenLibrary: () => void;
  onOpenTravel: () => void;
  onOpenGoals: () => void;
  onMacSetup: () => void;
  googleOAuthNotice: GoogleOAuthReturnNotice | null;
  controllerSessionReadiness: ControllerSessionReadiness | undefined;
  owner: boolean;
}) {
  const Row = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <div className="text-[13px] text-ice">{label}</div>
        {hint && <div className="text-[10px] leading-tight text-slate">{hint}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
  const permissionText = (value: JarvisPermissionState["microphone"]) =>
    value === "granted" ? "ready" : value === "denied" ? "blocked" : value === "unsupported" ? "unavailable" : "not enabled";
  // Connection state is personal context. It follows the same viewer/session
  // gate as the rest of the options panel; the encrypted credential itself is
  // only ever available to trusted server/worker code.
  const googleStatus = useJarvisQuery(api.googleAuth.getConnectionStatus, {});
  const [googleServerStatus, setGoogleServerStatus] = useState<GoogleOAuthServerStatus>("checking");
  useEffect(() => {
    const controller = new AbortController();
    void viewerFetch("/api/google/status", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = await response.json().catch(() => null) as { configured?: unknown; storedConnection?: unknown } | null;
        if (!response.ok || typeof body?.configured !== "boolean") throw new Error("Google OAuth status unavailable");
        setGoogleServerStatus(googleOAuthServerStatusFromReadiness(body.configured, body.storedConnection));
      })
      .catch((error) => {
        if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
        setGoogleServerStatus("unavailable");
      });
    return () => controller.abort();
  }, []);
  const googleConnectionStatus: GoogleOAuthConnectionStatus = !googleStatus
    ? "checking"
    : !googleStatus.connected
      ? "disconnected"
      : googleStatus.capabilities?.gmail === true
        ? "connected"
        : "needs_reconnect";
  const googleConnection = googleOAuthStatusPresentation(googleServerStatus, googleConnectionStatus);
  const [hubContextStatus, setHubContextStatus] = useState<HubContextStatus>("checking");
  const [hubActionsStatus, setHubActionsStatus] = useState<HubActionsStatus>("checking");
  useEffect(() => {
    const controller = new AbortController();
    void viewerFetch("/api/hub-context/status", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = await response.json().catch(() => null) as { configured?: unknown; actionsConfigured?: unknown } | null;
        if (!response.ok || typeof body?.configured !== "boolean") throw new Error("Hub context status unavailable");
        setHubContextStatus(body.configured ? "configured" : "needs_setup");
        // Keep context truthful while a rolling server release briefly lacks
        // the newer field. Never infer action access from context access.
        setHubActionsStatus(
          typeof body.actionsConfigured === "boolean"
            ? body.actionsConfigured ? "configured" : "needs_setup"
            : "unavailable",
        );
      })
      .catch((error) => {
        if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
        setHubContextStatus("unavailable");
        setHubActionsStatus("unavailable");
      });
    return () => controller.abort();
  }, []);
  const hubContext = hubContextStatusPresentation(hubContextStatus);
  const hubActions = hubActionsStatusPresentation(hubActionsStatus);
  const controllerSession = controllerSessionStatusPresentation(
    controllerSessionReadiness?.state === "repair_required"
      ? "repair_required"
      : controllerSessionReadiness?.state === "clear"
        ? "clear"
        : "checking",
    controllerSessionReadiness?.state === "repair_required"
      ? controllerSessionReadiness.code
      : null,
  );
  const [novitaPatchProposerStatus, setNovitaPatchProposerStatus] = useState<NovitaPatchProposerStatus>("checking");
  useEffect(() => {
    const controller = new AbortController();
    void viewerFetch("/api/novita-patch-proposer/status", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const body = await response.json().catch(() => null) as { configured?: unknown; code?: unknown } | null;
        if (!response.ok || typeof body?.configured !== "boolean" || !isNovitaPatchProposerStatus(body.code)) {
          throw new Error("Novita patch-proposer status unavailable");
        }
        setNovitaPatchProposerStatus(body.code);
      })
      .catch((error) => {
        if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) return;
        setNovitaPatchProposerStatus("unavailable");
      });
    return () => controller.abort();
  }, []);
  const novitaPatchProposer = novitaPatchProposerStatusPresentation(novitaPatchProposerStatus);
  return (
    <>
      <div className="fixed inset-0 z-[55]" onClick={onClose} />
      <div className="scrollbar-thin absolute right-3 top-14 z-[56] max-h-[calc(100dvh-5rem)] w-[min(340px,92vw)] overflow-y-auto rounded-2xl border border-white/12 bg-[rgba(14,22,38,0.72)] p-4 shadow-2xl backdrop-blur-2xl md:right-5">
        <div className="mb-1 flex items-center justify-between">
          <span className="hud-label !text-cyan">options</span>
          <button onClick={onClose} className="hud-label hover:text-cyan">close</button>
        </div>
        <div className="divide-y divide-white/5">
          <Row label="Agent intelligence" hint="Codex CLI via ChatGPT subscription · foreground and agents">
            <span className="rounded-lg border border-cyan/25 bg-cyan/[0.07] px-2.5 py-1 font-mono text-[9px] uppercase tracking-wider text-cyan">Codex CLI · adaptive</span>
          </Row>
          <Row label="Background agent session" hint={controllerSession.hint}>
            <span className={`rounded-lg border px-3 py-1 text-[11px] ${controllerSession.tone === "ready" ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300" : controllerSession.tone === "attention" ? "border-amber-300/30 bg-amber-300/10 text-amber-100" : "border-white/10 bg-black/20 text-slate"}`}>
              {controllerSession.label}
            </span>
          </Row>
          {owner && (
            <Row label="Cloud worker release" hint="Manual bounded provider check · no user task or model run">
              <CloudProviderProbeControl />
            </Row>
          )}
          {owner && (
            <Row label="Background readiness" hint="Manual no-spend check · no workspace or model run">
              <BackgroundReadinessControl />
            </Row>
          )}
          <Row label="Voice" hint="private neural speech · free no-silence fallback">
            <span className="rounded-lg border border-cyan/25 bg-cyan/[0.07] px-2.5 py-1 text-[11px] text-cyan">Jarvis · private neural</span>
          </Row>
          <Row label="Live microphone" hint={`microphone ${permissionText(permissions.microphone)} · remembered by this browser`}>
            <button
              type="button"
              disabled={permissionBusy || permissions.microphone === "granted"}
              onClick={onEnableMicrophone}
              className={`rounded-lg px-3 py-1 text-[11px] transition disabled:opacity-70 ${permissions.microphone === "granted" ? "bg-emerald-400/10 text-emerald-300 ring-1 ring-emerald-400/30" : "border border-cyan/30 text-cyan hover:bg-cyan/10"}`}
            >
              {permissionBusy ? "enabling…" : permissions.microphone === "granted" ? "ready ✓" : permissions.microphone === "denied" ? "browser settings" : "enable once"}
            </button>
          </Row>
          <Row label="Speaking voice" hint="Free streamed en-GB-RyanNeural">
            <span className="rounded-lg border border-white/10 bg-black/20 px-2.5 py-1 text-[11px] text-ice">Jarvis</span>
          </Row>
          <Row label="Saved work" hint="projects, inquiries, notes, emails, boards, maps and files">
            <button onClick={onOpenLibrary} className="rounded-lg border border-cyan/30 px-3 py-1 text-[11px] text-cyan transition hover:bg-cyan/10">
              open library
            </button>
          </Row>
          <Row label="Travel plans" hint="saved scouting, routes, locked days and mind maps">
            <button onClick={onOpenTravel} className="rounded-lg border border-cyan/30 px-3 py-1 text-[11px] text-cyan transition hover:bg-cyan/10">
              open travel
            </button>
          </Row>
          <Row label="Goal Mode" hint="Sol plan → Terra/high build → Sol deep validation · durable for days">
            <button onClick={onOpenGoals} className="rounded-lg border border-cyan/30 px-3 py-1 text-[11px] text-cyan transition hover:bg-cyan/10">
              command deck
            </button>
          </Row>
          <Row label="Mac shortcut" hint="global keyboard/voice entry · local actions always need your click">
            <button onClick={onMacSetup} className="rounded-lg border border-cyan/30 px-3 py-1 text-[11px] text-cyan transition hover:bg-cyan/10">
              set up
            </button>
          </Row>
          <Row label="Gmail account" hint={googleConnection.hint}>
            {googleConnection.action === "connect" || googleConnection.action === "reconnect" ? (
              <a href="/api/auth/google/start" className="rounded-lg border border-cyan/30 px-3 py-1 text-[11px] text-cyan transition hover:bg-cyan/10">
                {googleConnection.action}
              </a>
            ) : (
              <span className={`rounded-lg border px-3 py-1 text-[11px] ${googleConnection.tone === "ready" ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300" : googleConnection.tone === "attention" ? "border-amber-300/30 bg-amber-300/10 text-amber-100" : "border-white/10 bg-black/20 text-slate"}`}>
                {googleConnection.label}
              </span>
            )}
          </Row>
          {googleOAuthNotice && (
            <div
              aria-live="polite"
              role="status"
              className={`rounded-lg px-2.5 py-2 text-[11px] ${googleOAuthNotice.tone === "success" ? "bg-emerald-400/10 text-emerald-200" : "bg-amber-300/10 text-amber-100"}`}
            >
              {googleOAuthNotice.message}
            </div>
          )}
          <Row label="Project Hub context" hint={hubContext.hint}>
            <span className={`rounded-lg border px-3 py-1 text-[11px] ${hubContext.tone === "ready" ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300" : hubContext.tone === "attention" ? "border-amber-300/30 bg-amber-300/10 text-amber-100" : "border-white/10 bg-black/20 text-slate"}`}>
              {hubContext.label}
            </span>
          </Row>
          <Row label="Project Hub to-dos" hint={hubActions.hint}>
            <span className={`rounded-lg border px-3 py-1 text-[11px] ${hubActions.tone === "ready" ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300" : hubActions.tone === "attention" ? "border-amber-300/30 bg-amber-300/10 text-amber-100" : "border-white/10 bg-black/20 text-slate"}`}>
              {hubActions.label}
            </span>
          </Row>
          <Row label="Novita code drafts" hint={novitaPatchProposer.hint}>
            <span className={`rounded-lg border px-3 py-1 text-[11px] ${novitaPatchProposer.tone === "ready" ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300" : novitaPatchProposer.tone === "attention" ? "border-amber-300/30 bg-amber-300/10 text-amber-100" : "border-white/10 bg-black/20 text-slate"}`}>
              {novitaPatchProposer.label}
            </span>
          </Row>
          <Row label="Live conversation" hint={live !== "off" ? "on now" : "listen → answer → listen, with no self-echo"}>
            <button onClick={onToggleLive} className={`rounded-lg px-3 py-1 text-[11px] transition ${live !== "off" ? "bg-cyan/20 text-cyan ring-1 ring-cyan/50" : "border border-white/10 text-slate hover:text-ice"}`}>
              {live === "connecting" ? "…" : live !== "off" ? "stop" : "start"}
            </button>
          </Row>
          <Row label="Live by default" hint="asks once on first use, then starts automatically with this browser's saved permission">
            <button onClick={() => setPref("liveDefault", !prefs.liveDefault)} className={`h-5 w-9 rounded-full p-0.5 transition ${prefs.liveDefault ? "bg-cyan/60" : "bg-white/15"}`}>
              <span className={`block h-4 w-4 rounded-full bg-white transition-transform ${prefs.liveDefault ? "translate-x-4" : ""}`} />
            </button>
          </Row>
          <Row label="Location" hint={locOn ? "live updates on this device · pause stops updates; the last point expires shortly" : "for 'pizza near me', local hours and moving-city maps"}>
            <button onClick={onLocation} className={`rounded-lg px-3 py-1 text-[11px] transition ${locOn ? "bg-cyan/20 text-cyan ring-1 ring-cyan/50" : "border border-white/10 text-slate hover:text-ice"}`}>
              {locOn ? "pause" : "enable"}
            </button>
          </Row>
          <Row label="Reduce motion" hint="calmer orb + fewer animations">
            <button onClick={() => setPref("reduceMotion", !prefs.reduceMotion)} className={`h-5 w-9 rounded-full p-0.5 transition ${prefs.reduceMotion ? "bg-cyan/60" : "bg-white/15"}`}>
              <span className={`block h-4 w-4 rounded-full bg-white transition-transform ${prefs.reduceMotion ? "translate-x-4" : ""}`} />
            </button>
          </Row>
          <div className="py-2.5">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[13px] text-ice">Orb mood</span>
              <button onClick={onClearMood} className="text-[10px] text-slate hover:text-cyan">auto</button>
            </div>
            <div className="flex flex-wrap gap-2">
              {OPTION_MOODS.map((m) => (
                <button
                  key={m.k}
                  onClick={() => onMood(m.k)}
                  title={m.k}
                  className="h-6 w-6 rounded-full ring-1 ring-white/20 transition hover:scale-110 hover:ring-white/50"
                  style={{ background: m.c, boxShadow: `0 0 10px ${m.c}66` }}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

