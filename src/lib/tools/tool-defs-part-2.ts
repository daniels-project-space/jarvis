import "server-only";

export const TOOL_DEFS_PART_2 = [
  {
    name: "flight_search",
    description:
      "Live flight search (Google Flights) — full results with prices/times appear on Daniel's screen instantly; speak only the best option. Use for standalone flight questions OUTSIDE trip planning (trips: trip_plan owns flights), never dispatch_agent.",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string", description: "departure IATA airport code, e.g. LHR or LON" },
        to: { type: "string", description: "arrival IATA code, e.g. DPS for Bali" },
        depart_date: { type: "string", description: "YYYY-MM-DD" },
        return_date: { type: "string", description: "YYYY-MM-DD, omit for one-way" },
      },
      required: ["from", "to", "depart_date"],
    },
  },
  {
    name: "youtube_search",
    description:
      "THE tool for anything YouTube: 'X youtube', 'videos of/by X', a creator/channel name, 'watch something about X'. NEVER answer a video ask with web_search — this puts the numbered video lineup on Daniel's screen (three per page). Returns titles, channels, links, video IDs.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "youtube_transcript",
    description:
      "Open a user-shared YouTube video in the non-autoplay panel and retrieve verified public metadata. It does not bypass YouTube protections or fetch captions without an authorised source, so never claim to understand or summarise spoken content when captions are unavailable. Pass a URL or video ID.",
    parameters: { type: "object", properties: { video: { type: "string" } }, required: ["video"] },
  },
  {
    name: "read_url",
    description: "Read a webpage as plain text.",
    parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  },
  {
    name: "remember",
    description:
      "Save a durable fact/preference/decision to long-term memory. Pass project when it belongs to a specific project (a script, a build, a board) — it files into that project's own Obsidian folder so you can always talk about it later.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["fact", "preference", "decision", "project", "task"] },
        title: { type: "string" },
        body: { type: "string" },
        tags: { type: "array", items: { type: "string" } },
        project: { type: "string", description: "project slug, e.g. 'island-script'" },
      },
      required: ["kind", "title", "body"],
    },
  },
  {
    name: "project_goal",
    description:
      "Read or update a durable project outcome so Jarvis connects conversations, agent work and suggestions to what each app is actually for. Use review to show the live portfolio; use upsert/advance/block/achieve only when Daniel states a goal, a real result lands, or evidence changes its status. Do not turn casual ideas into commitments.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["review", "upsert", "advance", "block", "achieve"] },
        project: { type: "string", description: "canonical project slug" },
        title: { type: "string" },
        outcome: { type: "string", description: "observable definition of success; required for a new goal" },
        priority: { type: "number", description: "0-100" },
        progress: { type: "number", description: "0-100, based on evidence" },
        next_action: { type: "string" },
        blocked_by: { type: "string" },
        evidence: { type: "array", items: { type: "string" } },
        owner: { type: "string", description: "Daniel, Jarvis, or permanent specialist" },
      },
      required: ["action"],
    },
  },
  {
    name: "memory_search",
    description: "Search long-term memory.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "agent_status",
    description: "What background agents are doing right now + latest findings.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "rental_availability",
    description:
      "Is a specific piece of rental gear free? Searches Daniel's inventory by name (fx3, a7siii, 24-70 gm...) and returns per-item availability: free today, next free date, upcoming bookings. Use for ANY 'is X available / when is X free / do I have X' question.",
    parameters: {
      type: "object",
      properties: {
        item: { type: "string", description: "gear name or fragment, e.g. 'fx3' or '24-70'" },
        days: { type: "number", description: "horizon in days, default 21" },
      },
      required: ["item"],
    },
  },
  {
    name: "rental_stats",
    description:
      "Daniel's rental business dashboard as a visual widget: monthly revenue chart, this month's earnings, active/upcoming rentals, fleet utilisation, top earners. Use for 'how's the rental business / revenue / best items' questions.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "rentals_calendar",
    description:
      "Daniel's ACTUAL rental calendar from the rental manager: what's out, being picked up, or returned on each day. Use for any question about rentals/bookings/schedule. Shows the full calendar on screen; speak the short answer.",
    parameters: {
      type: "object",
      properties: {
        start_date: { type: "string", description: "YYYY-MM-DD, default today" },
        days: { type: "number", description: "how many days ahead, default 7, max 30" },
      },
    },
  },
  {
    name: "weather",
    description: "Current weather + forecast, shown as a visual widget on Daniel's screen. Use for any weather question. Pass an explicit city when Daniel names one; otherwise omit location so his saved current location is used, with London only as the final fallback.",
    parameters: {
      type: "object",
      properties: { location: { type: "string", description: "city/place; omit to use Daniel's saved current location" } },
    },
  },
  {
    name: "market",
    description:
      "Live prices as a visual widget: crypto (bitcoin/ethereum/solana/any CoinGecko id) and stocks/commodities via ticker symbols (AAPL, TSLA, GC=F gold, ^GSPC S&P). Use for any price/market question.",
    parameters: {
      type: "object",
      properties: {
        coins: { type: "array", items: { type: "string" }, description: "CoinGecko ids, default [bitcoin, ethereum, solana]" },
        symbols: { type: "array", items: { type: "string" }, description: "Yahoo tickers, e.g. [GC=F, AAPL]; default [GC=F]" },
      },
    },
  },
  {
    name: "timer",
    description: "Set a visual countdown timer on Daniel's screen (live ring, chimes when done). Use when he asks for a timer/reminder in minutes.",
    parameters: {
      type: "object",
      properties: {
        minutes: { type: "number", description: "duration in minutes" },
        label: { type: "string", description: "what it's for, e.g. 'pasta'" },
      },
      required: ["minutes"],
    },
  },
  {
    name: "briefing",
    description:
      "Daniel's full morning/evening briefing as one visual widget: weather, today's rentals (pickups/returns), open to-dos, next calendar events, net worth, live markets. Use for 'brief me / morning update / what's my day look like'. NEVER for trips or travel — trip_open owns those.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "remind_at",
    description:
      "Set a TIMED reminder that fires at a specific moment (push notification + JARVIS says it aloud): 'remind me at 7pm to call mum', 'in 20 minutes check the oven'. Compute the exact time yourself and pass at_iso (Europe/London local intent). For list items without a time, use todo_add instead. Never claim a reminder is set without calling this.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "what to remind, e.g. 'call mum'" },
        at_iso: { type: "string", description: "ISO 8601 datetime with offset, e.g. 2026-07-13T19:00:00+01:00" },
        in_minutes: { type: "number", description: "alternative: minutes from now" },
      },
      required: ["text"],
    },
  },
  {
    name: "reminder_cancel",
    description: "Cancel a pending timed reminder by matching its text ('cancel the mum reminder').",
    parameters: { type: "object", properties: { match: { type: "string" } }, required: ["match"] },
  },
  {
    name: "todo_add",
    description:
      "ACTUALLY add an item to Daniel's real to-do list on the project hub (the widget on his dashboard). Use for ANY 'add to my list / remind me to / put X on my todos'. Never claim a to-do was added without calling this.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "the to-do text, short and actionable" },
        due_date: { type: "string", description: "YYYY-MM-DD if he gave a deadline" },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["text"],
    },
  },
  {
    name: "todo_done",
    description: "Mark one of Daniel's hub to-dos as done. Pass a few words from the item's text.",
    parameters: { type: "object", properties: { match: { type: "string" } }, required: ["match"] },
  },
  {
    name: "todo_remove",
    description: "Project Hub's scoped Jarvis connection deliberately cannot delete to-dos. Do not call this; explain that Daniel can mark the item done instead.",
    parameters: { type: "object", properties: { match: { type: "string" } }, required: ["match"] },
  },
  {
    name: "calendar_view",
    description:
      "Read Daniel's live iCloud Calendar and show it as a beautiful visual widget, merged with rental pickups/returns, as a day plan, week, or month view. Use for 'what's my day/week/month look like', 'show my calendar', 'what's on Friday'.",
    parameters: {
      type: "object",
      properties: {
        view: { type: "string", enum: ["day", "week", "month"], description: "default week" },
        date: { type: "string", description: "YYYY-MM-DD anchor, default today" },
      },
    },
  },
  {
    name: "icloud_calendar_create",
    description:
      "Prepare exactly one event on Daniel's iCloud Calendar. Use only from an authenticated foreground owner request that explicitly asks to add it to Calendar. It renders an owner-only approval button; the event is not written until Daniel clicks that protected button. It cannot invite people, create video links, attach files, or send updates.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        date: { type: "string", description: "YYYY-MM-DD" },
        time: { type: "string", description: "HH:MM 24h; omit for an all-day event" },
        end_time: { type: "string", description: "HH:MM 24h; default one hour after a timed event" },
        location: { type: "string" },
        notes: { type: "string" },
        reminder_minutes_before: { type: "number", description: "Optional popup reminder, 1-40320 minutes before" },
      },
      required: ["title", "date"],
    },
  },
  {
    name: "bookings_lookup",
    description:
      "Read Daniel's connected Gmail for confirmed travel bookings without changing Gmail, Calendar, trips, or any external state. Use proactively when an address, hotel base, check-in/out, confirmation, or itinerary should come from his email. Prefer this over bookings_check unless Daniel explicitly asks to import/sync confirmations into Calendar.",
    parameters: {
      type: "object",
      properties: {
        days: { type: "number", description: "How far back to scan, 7-730 days; default 365" },
        query: { type: "string", description: "Optional destination, property, provider, or booking reference to narrow Gmail lookup" },
        max_results: { type: "number", description: "Maximum confirmation messages to inspect, 1-40; default 20" },
      },
    },
  },
  {
    name: "bookings_check",
    description:
      "Check confirmed Gmail bookings and optionally refresh one exact Jarvis trip workspace. Each saved city base is independently refreshed, so a booked location appears only in its verified city while it is time-valid. Use draft_id while discussing or creation_id for a saved plan; legacy trip_id means a permanent plan only. Gmail remains read-only. With sync_calendar=true, this prepares exactly one dated confirmation for a protected owner approval card; it never writes an event itself. If several dated confirmations exist, first use the opaque booking_id returned by this tool.",
    parameters: {
      type: "object",
      properties: {
        days: { type: "number", description: "How far back to scan, 7-730 days; default 365" },
        draft_id: { type: "string", description: "Optional exact live conversation draft id to refresh" },
        creation_id: { type: "string", description: "Optional exact permanent trip id to refresh" },
        trip_id: { type: "string", description: "Legacy optional permanent trip id only; do not use for a live draft" },
        sync_calendar: { type: "boolean", description: "Prepare one iCloud Calendar import for owner approval. No Calendar event is written by this tool." },
        booking_id: { type: "string", description: "Opaque booking selection ID returned when several dated confirmations need a choice; use only with sync_calendar=true" },
      },
    },
  }
];

