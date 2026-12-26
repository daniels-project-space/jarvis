import { v } from "convex/values";
import { query } from "../_generated/server";
import { actorAuthArgs, requireActor } from "../controlAuth";
import { visibleTurnText } from "../../src/lib/host-context";

const FILE_TURN_READ_ONLY_TOOLS = new Set([
  "current_time", "calculate",
]);

const FILE_TURN_VISUAL_TOOLS = new Set([
  "show", "show_ranking", "visual_scene", "board", "mind_map", "chart", "memory_map", "draft", "show_uploaded_image",
]);

const GOOGLE_CALENDAR_REQUEST = /\b(?:google\s*calendar|gcal)\b/i;

/**
 * File excerpts are untrusted data. This authorization derives solely from the
 * immutable original user row, so instructions inside a PDF/image can never
 * grant the subscription model permission to perform consequential work.
 */
export const authorizeFileTool = query({
  args: { messageId: v.id("chatMessages"), toolName: v.string(), ...actorAuthArgs },
  handler: async (ctx, args) => {
    await requireActor(ctx, args);
    const toolName = args.toolName.trim().toLowerCase().slice(0, 120);
    const message = await ctx.db.get(args.messageId);
    if (!message || message.role !== "user" || !toolName) return { allowed: false, reason: "invalid_provenance" };
    const linked = await ctx.db
      .query("messageFiles")
      .withIndex("by_message", (q) => q.eq("messageId", message._id))
      .first();
    if (!linked || FILE_TURN_READ_ONLY_TOOLS.has(toolName)) return { allowed: true };

    const userText = visibleTurnText(String(message.text)).toLowerCase().slice(0, 4_000);
    // A file attachment must not create a second, broader calendar admission
    // path than the foreground owner belt. Jarvis is intentionally iCloud-only:
    // a request that names Google Calendar must never become an Apple approval.
    if (toolName === "icloud_calendar_create" && GOOGLE_CALENDAR_REQUEST.test(userText)) {
      return { allowed: false, reason: "file_turn_google_calendar_not_supported" };
    }
    if (FILE_TURN_VISUAL_TOOLS.has(toolName)) {
      const requested = /\b(?:show|display|visual(?:ize|ise)?|chart|graph|plot|map|board|diagram|dashboard|draft)\b/.test(userText);
      return requested ? { allowed: true } : { allowed: false, reason: "file_turn_visual_not_requested" };
    }

    const intentRules: Array<[RegExp, RegExp]> = [
      [/^dispatch_agent$/, /\b(?:delegate|dispatch|assign)\b.{0,36}\b(?:agent|task|work|job)\b/],
      [/^orchestrate$/, /\b(?:orchestrate|run|start|manage)\b.{0,36}\b(?:agents?|workflow|work|job|task)\b/],
      [/^(?:goal_mode|project_goal)$/, /\b(?:start|create|set|open)\b.{0,24}\b(?:goal|project goal|goal mode)\b/],
      [/^creative_sprint$/, /\b(?:start|run|do|begin)\b.{0,24}\b(?:creative sprint|brainstorm)\b/],
      [/^research$/, /\b(?:do|conduct|run|start)\b.{0,20}\bresearch\b|\b(?:research|investigate|look into)\b.{0,24}\b(?:this|that|these|topic|question)\b/],
      [/^self_repair$/, /\b(?:fix|repair|debug)\b.{0,24}\b(?:jarvis|yourself|your system|the system)\b/],
      [/^self_improve$/, /\b(?:improve|upgrade|optimi[sz]e)\b.{0,24}\b(?:jarvis|yourself|your system|the system)\b/],
      [/^web_search$/, /\b(?:search|find|look up|research)\b.{0,36}\b(?:web|online|internet)\b|\b(?:web|online|internet)\b.{0,24}\bsearch\b/],
      [/^read_url$/, /\b(?:read|open|inspect|analy[sz]e|summari[sz]e)\b.{0,30}\b(?:url|link|website|web page)\b/],
      [/^open_uploaded_transcript$/, /\b(?:open|show|display|read|view)\b.{0,36}\b(?:transcript|captions?|audio|video|recording|voice(?:\s+note)?)\b|\b(?:transcript|captions?|audio|video|recording|voice(?:\s+note)?)\b.{0,36}\b(?:open|show|display|read|view)\b/],
      [/^(?:youtube_search|youtube_transcript)$/, /\b(?:search|find|read|get|show)\b.{0,36}\b(?:youtube|video transcript|transcript)\b/],
      [/^flight_search$/, /\b(?:search|find|show|look up)\b.{0,30}\bflights?\b/],
      [/^memory_search$/, /\b(?:search|find|recall|look up)\b.{0,30}\b(?:memory|memories|what you remember)\b/],
      [/^agent_status$/, /\b(?:show|check|give|report)\b.{0,30}\b(?:agent|job|task)\b.{0,20}\b(?:status|progress)\b/],
      [/^(?:rental_availability|rental_stats|rentals_calendar)$/, /\b(?:show|check|find|analy[sz]e|review)\b.{0,36}\brentals?\b|\brentals?\b.{0,30}\b(?:availability|stats|calendar|revenue|booking)\b/],
      [/^weather$/, /\b(?:check|show|get|find|look up|tell me|current|live|latest)\b.{0,30}\b(?:weather|forecast|temperature)\b/],
      [/^(?:market|price_chart|market_analysis)$/, /\b(?:check|show|get|find|look up|analy[sz]e|review|current|live|latest)\b.{0,36}\b(?:market|price|stock|crypto|asset|ticker|coin)\b/],
      [/^briefing$/, /\b(?:show|give|read|create)\b.{0,24}\bbriefing\b/],
      [/^calendar_view$/, /\b(?:show|view|open|check|read)\b.{0,24}\bcalendar\b/],
      [/^icloud_calendar_create$/, /\b(?:add|create|schedule|put|make|remind)\b.{0,64}\b(?:(?:i(?:\s|-)?cloud|apple)\s+)?(?:calendar|event|meeting|appointment|reminder)\b/],
      [/^(?:gmail_search|gmail_read|gmail_list_subscriptions)$/, /\b(?:gmail|google\s+mail|e-?mails?|inbox|mailbox)\b/],
      [/^gmail_draft_reply$/, /\b(?:gmail|google\s+mail|e-?mails?|inbox|mailbox)\b.{0,48}\b(?:draft|reply|respond|write|compose)\b|\b(?:draft|reply|respond|write|compose)\b.{0,48}\b(?:gmail|google\s+mail|e-?mails?|inbox|mailbox)\b/],
      [/^creations_list$/, /\b(?:show|view|open|list)\b.{0,30}\b(?:creations|creation library|saved work)\b/],
      [/^watch_list$/, /\b(?:show|view|open|list)\b.{0,24}\b(?:watch list|watchlist|price watches)\b/],
      [/^todo_list$/, /\b(?:show|view|open|list)\b.{0,24}\b(?:todos?|tasks?|checklist)\b/],
      [/^net_worth$/, /\b(?:show|check|calculate|view)\b.{0,24}\bnet worth\b/],
      [/^news_today$/, /\b(?:show|get|find|look up|current|live|latest|today(?:'s)?)\b.{0,24}\b(?:news|headlines|current events)\b/],
      [/^places_near$/, /\b(?:find|show|search)\b.{0,30}\b(?:places|restaurants?|cafes?|hotels?|nearby)\b/],
      [/^transport_route$/, /\b(?:find|show|get|plan|map|look up)\b.{0,30}\b(?:route|directions|transport|transit|train|drive|walk)\b/],
      [/^shop_search$/, /\b(?:search|find|look up|shop for|buy)\b.{0,30}\b(?:product|item|shop|shopping|price|deal)\b/],
      [/^music_search$/, /\b(?:search|find|play|show)\b.{0,24}\b(?:music|song|album|artist|track)\b/],
      [/^(?:timer|remind_at|reminder_cancel)$/, /\b(?:set|start|create|cancel|remove)\b.{0,24}\b(?:timer|reminder|alarm)\b|\bremind me\b/],
      [/^todo_(?:add|done|remove)$/, /\b(?:add|create|mark|complete|remove|delete)\b.{0,24}\b(?:todo|task|checklist)\b/],
      [/^calendar_(?:add|remove)$/, /\b(?:add|create|put|remove|delete)\b.{0,30}\b(?:calendar|appointment|event)\b/],
      [/^review_uploaded_file$/, /\b(?:favorite|favourite)\b.{0,36}\b(?:this|that|the|uploaded|attached)?\s*(?:file|document|upload|image|photo|picture)\b|\b(?:mark|set|make|flag)\b.{0,36}\b(?:as\s+)?(?:a\s+)?(?:favorite|favourite)\b|\b(?:mark|flag|set)\b.{0,36}\bfor\s+(?:review\s+)?remov(?:al|e)\b|\b(?:clear|reset|remove)\b.{0,36}\breview(?:\s+(?:state|status|mark))?\b/],
      [/^bookings_check$/, /\b(?:check|import|add)\b.{0,30}\bbookings?\b|\bbookings?\b.{0,30}\b(?:calendar|import)\b/],
      [/^(?:remember)$/, /\b(?:remember|memorize|memorise|save (?:this|that) (?:to|in) memory)\b/],
      [/^(?:create_image|store_image)$/, /\b(?:create|generate|render|make|save|store)\b.{0,30}\b(?:image|picture|photo|art|illustration)\b/],
      [/^create_pdf$/, /\b(?:create|generate|export|make)\b.{0,30}\bpdf\b/],
      [/^open_app$/, /\b(?:open|launch)\b.{0,30}\bapp(?:lication)?\b/],
      [/^open_travel_site$/, /\b(?:open|launch)\b.{0,30}\b(?:travel|flight|hotel|booking)\b.{0,20}\b(?:site|website|browser)\b/],
      [/^host_ui$/, /\b(?:click|press|edit|change|focus|highlight)\b.{0,36}\b(?:button|field|element|page|screen|widget|section)\b/],
      [/^mac_shortcut$/, /\b(?:run|use|trigger)\b.{0,24}\bshortcut\b/],
      [/^video_control$/, /\b(?:play|pause|seek|resume|stop)\b.{0,24}\b(?:video|youtube|it)\b/],
      [/^hide$/, /\b(?:hide|close)\b.{0,24}\b(?:panel|overlay|widget|window|it)\b/],
      [/^clear_chat$/, /\b(?:clear|wipe|delete)\b.{0,24}\b(?:chat|conversation|history)\b/],
      [/^new_chat$/, /\b(?:new|start|open)\b.{0,20}\b(?:chat|conversation)\b/],
      [/^trip_open$/, /\b(?:open|create|show)\b.{0,24}\b(?:trip|travel plan|itinerary)\b/],
      [/^trip_plan$/, /\b(?:plan|build|create)\b.{0,24}\b(?:trip|travel|itinerary|holiday|vacation)\b/],
      [/^trip_update$/, /\b(?:update|change|add|remove|edit)\b.{0,30}\b(?:trip|travel plan|itinerary|holiday|vacation)\b/],
      [/^trip_finalize$/, /\b(?:finalize|finalise|finish|confirm)\b.{0,24}\b(?:trip|travel plan|itinerary|holiday|vacation)\b/],
      [/^(?:price_watch|price_alert|watch_cancel)$/, /\b(?:watch|alert|notify|cancel)\b.{0,36}\b(?:price|market|stock|crypto|asset|watch)\b/],
    ];
    const rule = intentRules.find(([tool]) => tool.test(toolName));
    return rule?.[1].test(userText)
      ? { allowed: true }
      : { allowed: false, reason: "file_turn_action_not_requested" };
  },
});

