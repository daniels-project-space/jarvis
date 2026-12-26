import "server-only";

export const TOOL_DEFS_PART_4 = [
  {
    name: "price_chart",
    description:
      "REAL price chart on screen: candlesticks with 20/50/200 moving averages, volume, RSI and auto-detected support/resistance — always in USD/USDT. Crypto (btc, eth, sol…), stocks (AAPL, TSLA), indices (S&P, Nasdaq, VIX), gold/oil/DXY. Use for ANY 'show me the chart / how's X looking' — never describe a chart without showing it.",
    parameters: {
      type: "object",
      properties: {
        asset: { type: "string", description: "e.g. 'btc', 'ethereum', 'AAPL', 's&p', 'gold'" },
        interval: { type: "string", enum: ["1h", "4h", "1d", "1w"], description: "default 1d" },
      },
      required: ["asset"],
    },
  },
  {
    name: "market_analysis",
    description:
      "Full professional read of an asset RIGHT NOW: regime, key levels, chart patterns with measured targets, Elliott-wave count with invalidation, Wyckoff accumulation/distribution phase, volume + funding/open-interest/fear-greed (crypto) or VIX regime (stocks), fresh news — then a direct verdict with entries, stops, targets. Annotated chart + full write-up land on screen. Use when Daniel asks to analyse / should-I-buy / what's happening with any asset. Takes ~20s — say you're running it.",
    parameters: {
      type: "object",
      properties: {
        asset: { type: "string" },
        interval: { type: "string", enum: ["4h", "1d", "1w"], description: "analysis anchor timeframe, default 1d" },
        question: { type: "string", description: "Daniel's specific angle, e.g. 'thinking of adding at 60k'" },
      },
      required: ["asset"],
    },
  },
  {
    name: "trip_open",
    description:
      "GLOBE FIRST: call this the INSTANT a trip/holiday/destination comes up, before saying anything or asking any question. Spawn the trip globe THE MOMENT a destination comes up in conversation — it appears immediately, centred on the place, and fills in live (flights, stays, activities, connections) as the planning talk continues. Call this first, then ask about budget/dates, then trip_plan.",
    parameters: {
      type: "object",
      properties: {
        destination: { type: "string", description: "city/region, e.g. 'Lisbon'" },
        dest_iata: { type: "string", description: "airport code if known, e.g. LIS" },
      },
      required: ["destination"],
    },
  },
  {
    name: "trip_plan",
    description:
      "Full travel scout — ONE call searches flights, hotels, and source-backed OpenStreetMap activities, then opens the interactive globe trip planner. BUDGET IS REQUIRED: if Daniel hasn't given one, ASK HIM FIRST instead of calling this. Preserve only provider-supplied hours, prices, images, and links; never invent ratings or availability.",
    parameters: {
      type: "object",
      properties: {
        destination: { type: "string", description: "city/region, e.g. 'Barcelona'" },
        draft_id: { type: "string", description: "exact conversation draft id returned by trip_open; use it to populate that live workspace" },
        creation_id: { type: "string", description: "exact saved plan id only when deliberately re-scouting that permanent plan" },
        dest_iata: { type: "string", description: "destination airport IATA, e.g. BCN" },
        origin_iata: { type: "string", description: "departure airport IATA, default LHR" },
        depart_date: { type: "string", description: "YYYY-MM-DD" },
        return_date: { type: "string", description: "YYYY-MM-DD" },
        adults: { type: "number", description: "travellers, default 2" },
        budget_total_gbp: { type: "number", description: "TOTAL trip budget in GBP — required; ask Daniel if he didn't say" },
        include_flights: { type: "boolean", description: "REQUIRED decision: does he want flights scouted? If he hasn't said, ASK ('flights too? from where?') before calling" },
        vibe: { type: "string", description: "what he's after: beach, food, nightlife, culture, hiking…" },
        max_price_per_night: { type: "number", description: "hotel ceiling per night if he stated one (else derived from budget)" },
        vacation_rentals: { type: "boolean", description: "apartments/homes instead of hotels" },
      },
      required: ["destination", "dest_iata", "depart_date", "return_date"],
    },
  },
  {
    name: "trip_update",
    description:
      "Edit the exact current trip live: select a saved city base, lock a flight or hotel, compare provider stays in any city, discover source-backed mapped places in any town, add exact candidates to a dated itinerary, or arrange an exact day. Send exactly one of draft_id (while discussing) or creation_id (saved plan). Every discovery and stay remains linked to its city base; schedule_day stores only real OSRM route geometry and timing between ordered places. Calendar writes are never performed here.",
    parameters: {
      type: "object",
      properties: {
        draft_id: { type: "string", description: "exact live conversation draft id" },
        creation_id: { type: "string", description: "exact permanent saved-plan id" },
        action: { type: "string", enum: ["select_city_context", "lock_flight", "lock_stay", "toggle_activity", "set_budget", "rescout_stays", "discover_places", "add_discovery_to_day", "add_place", "schedule_day", "set_day_transport", "lock_day", "unlock_day", "show"] },
        city_context_id: { type: "string", description: "exact saved city/base id shown on the travel globe, required for select_city_context" },
        flight_index: { type: "number", description: "which flight from the list (1-based) for lock_flight" },
        stay: { type: "string", description: "hotel name (or fragment) for lock_stay" },
        activity: { type: "string", description: "activity name (or fragment) for toggle_activity" },
        budget_total_gbp: { type: "number" },
        max_price_per_night: { type: "number", description: "for rescout_stays" },
        vacation_rentals: { type: "boolean", description: "for rescout_stays" },
        location: { type: "string", description: "explicit city, town, region, or address for rescout_stays, discover_places, or add_place; it never silently changes the trip destination" },
        query: { type: "string", description: "what to discover in the named location, e.g. museums, cafes, hikes" },
        route: { type: "boolean", description: "for discover_places: build a real OpenStreetMap route across the discovered markers when available" },
        discovery_id: { type: "string", description: "exact persisted discovery id for add_discovery_to_day" },
        candidate_id: { type: "string", description: "exact source-backed candidate id from that discovery" },
        place: { type: "string", description: "specific new place to geocode and add for compatibility add_place; discover_places + add_discovery_to_day is preferred for intentional selection" },
        time: { type: "string", description: "optional local HH:mm for add_place" },
        date: { type: "string", description: "specific itinerary date YYYY-MM-DD for day actions" },
        activities: { type: "array", items: { type: "string" }, description: "ordered exact activity names for schedule_day (up to 8)" },
        times: { type: "array", items: { type: "string" }, description: "optional local HH:mm values aligned with activities; omitted means unscheduled" },
        transport_mode: { type: "string", enum: ["walking", "bicycling", "driving", "transit"], description: "route mode for the selected day; transit is honestly marked unavailable without a transit provider" },
      },
      required: ["action"],
    },
  },
  {
    name: "trip_finalize",
    description:
      "Lock the reviewed draft into one permanent travel plan: preserves owner-arranged days, refreshes source-backed route geometry and timings where available, and atomically saves a reusable interactive trip map. Send draft_id for a new plan or creation_id only to refresh a legacy saved plan. This tool always leaves calendars untouched.",
    parameters: {
      type: "object",
      properties: {
        draft_id: { type: "string", description: "exact live conversation draft id to promote permanently" },
        creation_id: { type: "string", description: "exact legacy saved-plan id" },
      },
    },
  },
  {
    name: "creations_list",
    description: "Open Daniel's organised saved-work library on screen—projects and inquiry folders containing boards, visual workspaces, mind maps, charts, images, PDFs, notes, emails, documents and travel plans. Every item can be reopened and downloaded.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["board", "scene", "canvas", "chart", "image", "pdf", "doc", "trip"], description: "filter, optional" },
        folder: { type: "string", description: "folder label to open, optional" },
      },
    },
  },
  {
    name: "draft",
    description:
      "LIVE WRITING DESK: put a text draft (email, message, post, script, caption...) on screen as a clean document. Use for ANY 'help me write / draft / reword X'. Call again with the FULL revised text after each change Daniel asks for — the document updates live so you two can discuss it. Never paste the draft into chat; it lives on the panel. Same title = same document. Pass creation_id to target an exact already-open document precisely (e.g. one just opened via open_file_as_doc) instead of relying on title matching.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "short stable name, e.g. 'Email to Hygglo support'" },
        content: { type: "string", description: "the complete current draft text (markdown ok) — full replacement each call" },
        creation_id: { type: "string", description: "optional: exact id of an already-open document to update directly, bypassing title matching" },
        document_type: { type: "string", enum: ["email", "note", "document", "message", "script"], description: "used to file the draft in the right library category" },
        project: { type: "string" },
        inquiry: { type: "string", description: "short stable topic when not tied to a project" },
      },
      required: ["title", "content"],
    },
  },
  {
    name: "price_watch",
    description:
      "Create a durable UK product hunt. It tracks one verified matching listing/product identity with landed-price provenance and pings once on a real target crossing or a meaningful new low. Use for 'find an RS 3 Pro under £400' or 'tell me when X gets cheaper'. It never buys automatically.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "the specific brand/model/variant to track" },
        target_gbp: { type: "number", description: "optional: alert when it falls below this price" },
        condition: { type: "string", enum: ["new", "used", "any"], description: "required product condition if stated" },
        every_days: { type: "number", description: "how often to re-check, in days (default 3, max 7)" },
        for_months: { type: "number", description: "how long to keep hunting before giving up, in months (default 3, max 12). The hunt retires itself at the end." },
      },
      required: ["query"],
    },
  },
  {
    name: "price_alert",
    description:
      "Create a durable asset threshold shown on its chart and notify Daniel only on a genuine below/above crossing. Crypto uses official Binance spot data; equities use Finnhub when connected and an explicitly labelled unofficial fallback otherwise. Informational only — never trades.",
    parameters: {
      type: "object",
      properties: {
        asset: { type: "string", description: "BTC, ETH, SOL, AAPL, TSLA, etc." },
        operator: { type: "string", enum: ["above", "below"] },
        threshold: { type: "number" },
        interval: { type: "string", enum: ["1m", "5m", "1h", "4h", "1d", "1w"] },
        currency: { type: "string", description: "default USDT for crypto, USD otherwise" },
      },
      required: ["asset", "operator", "threshold"],
    },
  },
  {
    name: "watch_list",
    description: "Show active product hunts, chart thresholds and newly hit signals as a live glowing visual workspace.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "watch_cancel",
    description: "Cancel an active product hunt or asset threshold by matching its label.",
    parameters: { type: "object", properties: { match: { type: "string" } }, required: ["match"] },
  },
  {
    name: "shop_search",
    description:
      "SHOPPING CONCIERGE: find real products for Daniel (UK — pounds, UK retailers, fast delivery prioritised) with prices, merchant links and product images cut out onto presentation frames — shows THREE at a time. Use for any 'find/buy me X' (gifts, clothes, gear). After showing: ask which fits or what to change, refine with another search, and when he picks one OFFER to run the checkout agent (dispatch_agent with mcp:[\"playwright\"] task: add the exact product to cart on the merchant site and return the checkout/payment link).",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "specific product search, e.g. 'women's red bikini high waist'" },
        max_price_gbp: { type: "number" },
      },
      required: ["query"],
    },
  },
  {
    name: "todo_list",
    description: "Pull up Daniel's ACTUAL to-do list from the hub as a tickable widget on screen — he can check items off right there. Use for 'show my todos / what's on my list'.",
    parameters: { type: "object", properties: { _noop: { type: "string" } } },
  },
  {
    name: "net_worth",
    description: "Daniel's net worth as a visual dashboard: total, cashflow, expenses, rental income, and the full asset breakdown by category as charts. Use for 'net worth / how's my money / portfolio'.",
    parameters: { type: "object", properties: { _noop: { type: "string" } } },
  },
  {
    name: "plan_my_day",
    description:
      "Build Daniel a PRIORITISED, time-blocked plan for the day: combines his open to-dos, calendar events, rental pickups/returns and deadlines into a realistic schedule with reasoning. Shows the plan on screen; offer to write the blocks into his calendar. Use for 'plan my day / what should I focus on / structure my day'.",
    parameters: {
      type: "object",
      properties: {
        focus: { type: "string", description: "anything Daniel said he wants prioritised today" },
        date: { type: "string", description: "YYYY-MM-DD, default today" },
      },
    },
  },
  {
    name: "orb_mood",
    description:
      "Shift the orb's colour to match the emotional register of the conversation — it fades in slowly and holds. Set it whenever the tone genuinely moves, matched to who you are being right now: calm (green, easy default), focused (blue, work/markets), dreamy (purple, creative/vision), warm (amber, personal/friendly), tender (soft pink, when he is vulnerable or you are being gentle), playful (magenta, banter/fun), curious (teal, digging into an idea together), serious (steel, hard truths/money), alert (red, problems), excited (bright pink, wins/big moments). Let it breathe with the talk — not every message, but do not be shy either.",
    parameters: {
      type: "object",
      properties: { mood: { type: "string", enum: ["calm", "focused", "dreamy", "warm", "tender", "playful", "curious", "serious", "alert", "excited"] } },
      required: ["mood"],
    },
  },
  {
    name: "news_today",
    description:
      "Today's news as a CINEMATIC visual feed: full-screen story cards with images that fade through, then a browsable grid. Use for 'news of the day / what's happening / news about X'. Speak a 2-line digest while it plays.",
    parameters: {
      type: "object",
      properties: { topic: { type: "string", description: "optional focus, e.g. 'AI', 'markets', 'Portugal'" } },
    },
  },
  {
    name: "music_search",
    description:
      "Find music on Spotify and present it as a visual feed with album art — tap opens Spotify. Use for 'find that song / music for the playlist / something like X'.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "song/artist/vibe" } },
      required: ["query"],
    },
  },
  {
    name: "travel_map",
    description:
      "Show a real interactive city/local MapLibre map whenever Daniel asks to see places, attractions, waypoints, a route, or an itinerary. Works for an explicit location anywhere in the world or his saved current location; never assume the UK. Pass his exact taste in preferences (including niche/non-touristy follow-ups) instead of reducing it to a fixed category. Automatically re-check connected Gmail for a time-valid stay actually in that city and show it as a labelled booked-location reference (or route base); never reveal another city’s stay, an expired stay, or an undated stay. include_bookings:false is the explicit privacy/latency opt-out. No Calendar or Gmail state is changed. The panel shows honest centre/base labels, numbered live place pins, and an optional routed stop order with timing.",
    parameters: {
      type: "object",
      properties: {
        location: { type: "string", description: "City, neighbourhood, landmark, or address; omit only to use Daniel's saved live location" },
        query: { type: "string", description: "What to put on the map; defaults to interesting places and attractions" },
        preferences: { type: "string", description: "Daniel's exact taste or refinement, e.g. 'niche, local, non-touristy ceramics and architecture'" },
        include_bookings: { type: "boolean", description: "Re-check and show a time-valid Gmail stay that is verified inside this mapped city. Defaults true; false opts out." },
        route: { type: "boolean", description: "Order the pins into a timed, street-geometry route when a public router verifies it." },
        travel_mode: { type: "string", enum: ["walking", "driving", "transit", "bicycling"], description: "Directions mode; default walking" },
      },
    },
  }
];

