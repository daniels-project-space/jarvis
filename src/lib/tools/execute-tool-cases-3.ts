import "server-only";
import { convexMutation, convexQuery } from "../context";
import { getServiceSecrets } from "../vault";
import { hubActionsFailureMessage, listHubTodos } from "../hub-actions";
import { listBrowserCredentials, runApprovedErrand } from "../browser-errand";
import type { ManagedMission } from "../../mastra/supervisor";
import { withAdminSession } from "../control-context";
import { wakeAgentFleet } from "../agent-fleet-dispatch";
import { cloudProviderAdmissionReadinessAtRuntime } from "../cloud-provider-admission-runtime";
import { SHALLOW_PROVENANCE_RULE } from "../git-delivery";
import { selectCodexWorkPolicy } from "../codex-work-router";
import { parseWorkModelTier, workModelLabel, workModelPriority } from "../work-models";
import { exactTextWorkOrder } from "../work-order";
import { resolveHostProjectContext } from "../host-project-context";
import { withHostContext } from "../host-context";
import { gmailSearch, gmailReadMessage, gmailCreateDraft, gmailListLikelySubscriptions } from "../gmail";
import { resolveProjectSourceAdmission } from "../source-admission-server";
import { isSafeSourceBranch, type ProjectSourceAdmission } from "../source-admission";
import { admissionMutationName, v2AdmissionEnabled } from "../mission-protocol-rollout";
import { normalizeForegroundBrowserErrandExecution, normalizeToolInvocationContext, type ToolExecutionHostContext } from "../tool-invocation-context";
import { startSupervisedOrchestrationIfSelected } from "../mission-supervisor-orchestration";
import { activeThread, creationFiling, londonDateStr, showWidget } from "./show-results-panel";
import { admittedProject, creationsList, openFileAsDoc, openUploadedTranscript, resolveMissionProjectAdmissions, showUploadedImage, tripFinalizeTool } from "./trip-finalize-tool";
import { SELF_IMPROVE_RULES, TASK_TEMPLATES, YT_ID, flightSearch, readUrl, rentalAvailability, rentalsCalendar, serpapi, webSearch, youtubeSearch, youtubeTranscript } from "./self-improve-rules";
import { chartTool, musicSearch, newsToday, projectGoalTool, visualSceneTool } from "./visual-scene-tool";
import { marketWidget, rankFocus, rentalStats, showRanking, timerWidget, weatherWidget } from "./rental-stats";
import { draftDoc, memoryMapTool, openTravelSite, planMyDay, priceChartTool, shopSearch, transportRoute } from "./transport-route";
import { briefingWidget, calendarAdd, calendarRemove, iCloudCalendarCreate, todoAdd, todoDone, todoRemove } from "./briefing-widget";
import { bookingsCheck, bookingsLookup, calendarView } from "./calendar-view";
import { travelOfflineMapsPrepare } from "./travel-offline-maps-prepare";
import { createImage, createPdf, deliberateTool, hostUi, openApp, researchTool, storeImage } from "./publish-host-action";
import { boardTool, mindMap } from "./board-tool";
import { marketAnalysisTool, tripPlanTool } from "./market-analysis-tool";
import { tripUpdateTool } from "./trip-update-tool";
import { placesNear, travelMap } from "./travel-map";
import { reviewUploadedFile, showUploadedFile } from "./show-uploaded-file";


export async function executeToolCases3(
  name: string,
  args: any,
  invocationContext: ReturnType<typeof normalizeToolInvocationContext>,
  foregroundBrowserErrandExecution: ReturnType<typeof normalizeForegroundBrowserErrandExecution>,
  boundedHostContext: ToolExecutionHostContext,
  authTokenHash: string | undefined,
): Promise<string | undefined> {
  switch (name) {
    case "open_travel_site":
      return await openTravelSite(args);
    case "web_search":
      return await webSearch(String(args.query));
    case "flight_search":
      return await flightSearch(args);
    case "rentals_calendar":
      return await rentalsCalendar(args);
    case "rental_availability":
      return await rentalAvailability(args);
    case "rental_stats":
      return await rentalStats();
    case "weather":
      return await weatherWidget(args);
    case "market":
      return await marketWidget(args);
    case "timer":
      return await timerWidget(args);
    case "briefing":
      return await briefingWidget();
    case "remind_at": {
      const rtext = String(args.text ?? "").trim();
      if (!rtext) return "TOOL DID NOTHING: no reminder text.";
      let at = 0;
      if (args.in_minutes && Number(args.in_minutes) > 0) at = Date.now() + Number(args.in_minutes) * 60_000;
      else if (args.at_iso) at = Date.parse(String(args.at_iso));
      if (!at || Number.isNaN(at)) return "TOOL DID NOTHING: pass at_iso (ISO datetime) or in_minutes.";
      if (at < Date.now() - 60_000) return "TOOL DID NOTHING: that time is in the past — recompute at_iso.";
      await convexMutation("reminders:add", { text: rtext, at, originThreadId: await activeThread() });
      const when = new Date(at).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
      return `Reminder set: "${rtext}" at ${when} (delivery within ~2 min of the mark — push + spoken). Confirm to Daniel in a few words.`;
    }
    case "reminder_cancel": {
      const hit = await convexMutation("reminders:cancel", { match: String(args.match ?? "") });
      return hit ? `Cancelled: "${hit}".` : "TOOL DID NOTHING: no pending reminder matches that.";
    }
    case "todo_add":
      return await todoAdd(args);
    case "todo_done":
      return await todoDone(args);
    case "todo_remove":
      return await todoRemove(args);
    case "calendar_add":
      return await calendarAdd(args);
    case "calendar_remove":
      return await calendarRemove(args);
    case "calendar_view":
      return await calendarView(args);
    case "icloud_calendar_create":
      return await iCloudCalendarCreate(args);
    case "bookings_lookup":
      return await bookingsLookup(args);
    case "bookings_check":
      return await bookingsCheck(args, invocationContext);
    case "travel_offline_maps_prepare":
      return await travelOfflineMapsPrepare(args, invocationContext);
    case "open_app":
      return await openApp(args);
    case "host_ui":
      return await hostUi(args);
    case "mac_shortcut": {
      const shortcut = String(args.shortcut ?? "").trim().slice(0, 120);
      if (!shortcut) return "TOOL DID NOTHING: name the installed Apple Shortcut.";
      const input = String(args.input ?? "").trim().slice(0, 4000);
      const reason = String(args.reason ?? "").trim().slice(0, 300);
      await showWidget({ kind: "mac_action", shortcut, input, reason }, `Mac · ${shortcut}`);
      return `The Mac action “${shortcut}” is ready on screen. It has not run; Daniel must click Run on this Mac.`;
    }
    case "research":
      return await researchTool(args);
    case "deliberate":
      return await deliberateTool(args);
    case "create_image":
      return await createImage(args);
    case "store_image":
      return await storeImage(args);
    case "create_pdf":
      return await createPdf(args);
    case "board":
      return await boardTool(args);
    case "mind_map":
      return await mindMap(args, invocationContext);
    case "chart":
      return await chartTool(args, invocationContext);
    case "price_chart":
      return await priceChartTool(args);
    case "market_analysis":
      return await marketAnalysisTool(args);
    case "trip_open": {
      const { openTrip } = await import("../travel");
      const destination = String(args.destination ?? "").trim();
      if (!destination) return "Which destination?";
      const { id, doc } = await openTrip({
        destination,
        destIata: args.dest_iata ? String(args.dest_iata) : undefined,
        sourceMessageId: invocationContext?.userMessageId,
        threadId: invocationContext?.threadId,
      });
      return `Trip draft ${id} is up on the globe, centred on ${destination}${doc.airport ? ` (${doc.airport.name} marked)` : ""}. It fills in live as you plan; use this exact draft_id for trip_plan and every later edit until you explicitly lock it.`;
    }
    case "trip_plan":
      return await tripPlanTool(args, invocationContext);
    case "trip_update":
      return await tripUpdateTool(args, invocationContext);
    case "trip_finalize":
      return await tripFinalizeTool(args, invocationContext);
    case "creations_list":
      return await creationsList(args);
    case "orb_mood": {
      const mood = ["calm", "focused", "dreamy", "warm", "tender", "playful", "curious", "serious", "alert", "excited"].includes(String(args.mood)) ? String(args.mood) : "calm";
      await convexMutation("ui:setMood", {
        mood,
        source: "model",
        threadId: invocationContext?.threadId ?? await activeThread(),
      });
      return `Mood set: ${mood}. (Say nothing about it — it just happens.)`;
    }
    case "news_today":
      return await newsToday(args);
    case "music_search":
      return await musicSearch(args);
    case "transport_route":
      return await transportRoute(args);
    case "travel_map":
      return await travelMap(args);
    case "places_near":
      return await placesNear(args);
    case "memory_map":
      return await memoryMapTool(args);
    case "price_watch": {
      const q = String(args.query ?? "").trim();
      if (!q) return "TOOL DID NOTHING: what should I watch?";
      const [{ observeProduct }, ebay, serper, serpapi] = await Promise.all([
        import("../product-observation"),
        getServiceSecrets("ebay").catch(() => ({} as Record<string, string>)),
        getServiceSecrets("serper").catch(() => ({} as Record<string, string>)),
        getServiceSecrets("serpapi").catch(() => ({} as Record<string, string>)),
      ]);
      const requestedCondition = ["new", "used"].includes(String(args.condition))
        ? String(args.condition)
        : "any";
      const now = await observeProduct(
        q,
        {
          ebayClientId: ebay.EBAY_CLIENT_ID,
          ebayClientSecret: ebay.EBAY_CLIENT_SECRET,
          serperApiKey: serper.SERPER_API_KEY,
          serpApiKey: serpapi.SERPAPI_KEY,
        },
        undefined,
        requestedCondition,
      ).catch(() => null);
      const tgt = Number(args.target_gbp) || 0;
      // Default shape of a hunt Daniel asks for out loud: look every few days,
      // keep at it for a season, then stop on its own rather than lingering.
      const everyDays = Math.min(7, Math.max(0.25, Number(args.every_days) || 3));
      const forMonths = Math.min(12, Math.max(1, Number(args.for_months) || 3));
      const cadenceMs = Math.round(everyDays * 86_400_000);
      const expiresAt = Date.now() + Math.round(forMonths * 30 * 86_400_000);
      const watchId = await convexMutation("watchRules:createProduct", {
        query: q,
        targetPence: tgt ? Math.round(tgt * 100) : undefined,
        condition: requestedCondition,
        cadenceMs,
        expiresAt,
        initialObservation: now ?? undefined,
        originThreadId: await activeThread(),
      });
      const window = `Checking every ${everyDays === 1 ? "day" : `${everyDays} days`} for ${forMonths} month${forMonths === 1 ? "" : "s"}, then it retires itself.`;
      return now
        ? `Durable hunt ${watchId} is active for "${q}". Best verified match is £${(now.landedPence / 100).toFixed(2)} ${now.deliveryKnown ? "landed" : "listed (delivery still unverified)"} via ${now.source.provider}${tgt ? `; I'll alert only on a verified landed-price crossing below £${tgt}` : "; I'll alert after a verified meaningful new landed-price low"}. ${window} Never buys automatically.`
        : `Durable hunt ${watchId} is active for "${q}"${tgt ? ` below £${tgt}` : ""}. No trustworthy identity match was available this second, so the scheduler will retry without fabricating a baseline. ${window}`;
    }
    case "price_alert": {
      const asset = String(args.asset ?? "").trim();
      const threshold = Number(args.threshold);
      const operator = args.operator === "below" ? "below" : "above";
      if (!asset || !Number.isFinite(threshold) || threshold <= 0) return "TOOL DID NOTHING: asset and a positive threshold are required.";
      const { resolveAsset, fetchCandles } = await import("../markets");
      const ref = resolveAsset(asset);
      if (!ref) return `TOOL DID NOTHING: I couldn't map the asset "${asset}" to a supported market symbol.`;
      const interval = ["1m", "5m", "1h", "4h", "1d", "1w"].includes(String(args.interval)) ? String(args.interval) : "1h";
      const candles = await fetchCandles(ref, ["1h", "4h", "1d", "1w"].includes(interval) ? interval : "1h", 3).catch(() => []);
      const latest = candles.at(-1);
      const provider = ref.binance ? "binance" : "finnhub";
      const currency = String(args.currency ?? (ref.binance ? "USDT" : "USD"));
      const initialObservation = latest ? {
        symbol: ref.binance ?? ref.yahoo,
        price: latest.c,
        currency,
        source: {
          provider: ref.binance ? "Binance" : "Yahoo Finance",
          feed: "chart-baseline",
          tier: ref.binance ? "official" : "aggregator",
          latency: ref.binance ? "current" : "unknown",
          observedAt: latest.t,
          receivedAt: Date.now(),
          freshUntil: Date.now() + 5 * 60_000,
        },
      } : undefined;
      const watchId = await convexMutation("watchRules:createAsset", {
        symbol: ref.binance ?? ref.yahoo ?? asset.toUpperCase(),
        provider,
        interval,
        operator,
        threshold,
        currency,
        initialObservation,
        originThreadId: await activeThread(),
      });
      await priceChartTool({ asset, interval: ["1h", "4h", "1d", "1w"].includes(interval) ? interval : "1h" }).catch(() => {});
      return `Chart alert ${watchId} is active: ${ref.label} ${operator} ${threshold} ${currency}. It fires once on a genuine crossing, rearms with hysteresis, and cannot place a trade.`;
    }
    case "watch_list": {
      const existing: any = await convexQuery("creations:latest", { kind: "scene", titleMatch: "price hunts" }).catch(() => null);
      if (existing?._id) await convexMutation("ui:setPanel", { type: "scene", value: JSON.stringify({ creationId: String(existing._id) }), title: "visual · Price hunts & signals" });
      else await visualSceneTool({ action: "create", title: "Price hunts & signals", subtitle: "Verified products, true asset crossings and source freshness", capability: "price_hunts" });
      const rules: any[] = (await convexQuery("watchRules:list", { status: "active", limit: 40 }).catch(() => [])) ?? [];
      const events: any[] = (await convexQuery("watchRules:openEvents", { limit: 20 }).catch(() => [])) ?? [];
      return `${rules.length} active watch${rules.length === 1 ? "" : "es"} and ${events.length} open signal${events.length === 1 ? "" : "s"} are live on screen.`;
    }
    case "watch_cancel": {
      const hit = await convexMutation("watchRules:cancel", { match: String(args.match ?? "") });
      return hit ? `Stopped watching "${hit}".` : "TOOL DID NOTHING: no active watch matches that.";
    }
    case "shop_search":
      return await shopSearch(args);
    case "draft":
      return await draftDoc(args);
    default:
      return undefined;
  }
}
