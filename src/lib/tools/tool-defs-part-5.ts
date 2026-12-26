import "server-only";

export const TOOL_DEFS_PART_5 = [
  {
    name: "places_near",
    description:
      "Find real places NEAR Daniel (uses his live location): 'nearest Pizza Express', 'coffee near me', 'where's the closest pharmacy'. Shows a dark OpenStreetMap map. Opening hours and ratings are unverified unless separately sourced; never invent them.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "what to find, e.g. 'Pizza Express', 'Royal Mail', 'pharmacy'" },
      },
      required: ["query"],
    },
  },
  {
    name: "transport_route",
    description:
      "Show an interactive route between two places on screen. Uses live Google directions, including transit, when configured and a keyless OpenStreetMap walking/driving/cycling fallback otherwise. Never invent public-transit times when only the fallback is available.",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string", description: "origin place/address" },
        to: { type: "string", description: "destination place/address" },
        mode: { type: "string", enum: ["transit", "driving", "walking", "bicycling"], description: "default transit" },
      },
      required: ["from", "to"],
    },
  },
  {
    name: "memory_map",
    description:
      "Show Daniel's memory as a visual node tree on screen (his Obsidian vault mind: projects, decisions, facts, preferences clustered and linked). Use for 'show me your memory / what do you remember / memory map'.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "optional focus filter" } },
    },
  },
  {
    name: "clear_chat",
    description: "Wipe the current chat's history. Use when Daniel asks to clear/delete the chat — this IS the action, never dispatch an agent for it.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "new_chat",
    description: "Open a fresh chat thread (old one stays in history). Use when Daniel asks for a new chat/conversation.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "current_time",
    description: "The current date and time in Daniel's timezone (Europe/London). Use whenever you need to know the date, day of week, or time right now.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "calculate",
    description:
      "Work out a calculation and show it BIG on screen. Use for any maths, unit/currency conversion, percentages, splits, tips, 'what's X% of Y', 'A times B'. Pass a plain arithmetic expression (js-style: + - * / %, parentheses, and sqrt/round/abs/min/max/pow). Include a short label of what it is.",
    parameters: {
      type: "object",
      properties: {
        expression: { type: "string", description: "e.g. '18% of 240' → '0.18*240', or '(1200/3)*2'" },
        label: { type: "string", description: "what this works out, e.g. 'tip on £240'" },
      },
      required: ["expression"],
    },
  },
  {
    name: "self_repair",
    description:
      "Something is BROKEN (in JARVIS itself or any of Daniel's apps): file it and dispatch a repair engineer immediately to reproduce it, trace the root cause and fix it. Use whenever Daniel reports a malfunction or you notice a tool/feature failing repeatedly. Tell him one casual line that you're on it.",
    parameters: {
      type: "object",
      properties: {
        problem: { type: "string", description: "What's broken, with every detail Daniel gave (exact behaviour, when it happens)" },
        app: { type: "string", description: "Affected app/repo if it's not JARVIS itself (e.g. music-house)" },
      },
      required: ["problem"],
    },
  },
  {
    name: "self_improve",
    description:
      "Upgrade JARVIS himself: add a new tool/capability, improve the UI or design, extend behaviour. Dispatches an engineer on the jarvis repo; validated changes go live automatically within ~5 minutes. Use when Daniel asks for an ability you don't have, or you keep missing one.",
    parameters: {
      type: "object",
      properties: {
        request: { type: "string", description: "The capability or improvement, specific and self-contained" },
      },
      required: ["request"],
    },
  },
  {
    name: "open_file_as_doc",
    description:
      "Turn an already-uploaded file (PDF, DOCX, CSV, plain text) into an editable working document on screen, using its already-extracted text. Use when Daniel wants to edit, rewrite or work on the contents of a file he's shared — not just discuss it. Returns a creation_id; pass that same id to draft afterwards to keep revising the SAME document.",
    parameters: {
      type: "object",
      properties: {
        file_id: { type: "string", description: "the file's id from a recent upload/attachment" },
        title: { type: "string", description: "optional title for the doc; defaults to the file's original name" },
      },
      required: ["file_id"],
    },
  },
  {
    name: "open_uploaded_transcript",
    description:
      "Open the already-indexed private speech transcript for one exact uploaded audio or video file as a linked document on screen. Use only when Daniel explicitly asks to open, show, read, or view that file's transcript/captions. This never starts transcription or claims to analyse media: it works only when the ready, safely detected media file already has non-empty private transcript text. It refuses processing, stored-only, silent, untranscribed, and non-media files.",
    parameters: {
      type: "object",
      properties: {
        file_id: { type: "string", description: "the exact id of the ready uploaded audio or video file" },
        title: { type: "string", description: "optional short title for the private transcript document" },
      },
      required: ["file_id"],
    },
  },
  {
    name: "show_uploaded_image",
    description:
      "Show one already-uploaded JPEG, PNG, or WebP image on the live panel and attach an owner-authenticated download card. Use only when Daniel explicitly asks to show, display, or open a particular uploaded image; pass its exact file_id. It refuses files that are deleted, still processing, stored-only, or not a safely detected image.",
    parameters: {
      type: "object",
      properties: {
        file_id: { type: "string", description: "the exact id of the ready uploaded image" },
        title: { type: "string", description: "optional short label for the panel and download card" },
      },
      required: ["file_id"],
    },
  },
  {
    name: "show_uploaded_file",
    description:
      "Open one exact already-uploaded ready image, MP4/MOV/WebM video, or PDF on Jarvis's native private panel and attach an owner-authenticated download card. Use only when Daniel explicitly asks to show, play, preview, or open a particular uploaded visual file; pass its exact file_id from the current attachment or private-file catalog. It accepts only a ready safely detected image/video/PDF, uses only Jarvis's same-origin protected file route, and refuses stored-only, processing, deleted, audio, and arbitrary document files.",
    parameters: {
      type: "object",
      properties: {
        file_id: { type: "string", description: "the exact id of the ready uploaded image, video, or PDF" },
        title: { type: "string", description: "optional short label for the panel and download card" },
      },
      required: ["file_id"],
    },
  },
  {
    name: "review_uploaded_file",
    description:
      "Save a reversible review label for one exact file attached to Daniel's current message. Use only when he explicitly asks to favourite an attached file, mark it for removal review, or clear that review. favorite and review_remove never delete the file, its private bytes, or its chat links. Pass the exact attached file_id; the tool refuses any file not attached to this message.",
    parameters: {
      type: "object",
      properties: {
        file_id: { type: "string", description: "the exact id of a file attached to the current user message" },
        review_state: { type: "string", enum: ["unreviewed", "favorite", "review_remove"], description: "favorite keeps it; review_remove is only a reversible removal-review marker; unreviewed clears either marker" },
      },
      required: ["file_id", "review_state"],
    },
  },
  // Gmail supports search, reading, subscription discovery, and draft creation.
  // Destructive inbox actions are intentionally not tool definitions: a model-
  // supplied `confirmed: true` is not an owner approval receipt.
  {
    name: "gmail_search",
    description:
      "Search Daniel's Gmail. Pass a Gmail search query (same syntax as the Gmail search box, e.g. 'from:amazon.co.uk newer_than:7d') or leave query empty to use a sensible default that surfaces calendar-relevant mail (appointments, invites, reservations, deadlines, RSVPs) plus messages carrying a genuine .ics/calendar-invite attachment. Read-only — never modifies anything.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "optional Gmail search query; omit for the calendar-relevant default" },
        max_results: { type: "number", description: "optional, default 20, max 50" },
      },
    },
  },
  {
    name: "gmail_read",
    description:
      "Open one Gmail message by id (from gmail_search) and return its headers, full body text, attachment list, and any parsed calendar-invite events found in a real .ics attachment. Read-only.",
    parameters: {
      type: "object",
      properties: {
        message_id: { type: "string", description: "Gmail message id, from gmail_search results" },
      },
      required: ["message_id"],
    },
  },
  {
    name: "gmail_draft_reply",
    description:
      "Creates a draft only, never sends, Daniel must send it himself from Gmail. Writes a Gmail draft — a reply inside an existing thread when thread_id/in_reply_to_message_id is given, or a new email otherwise. The draft sits in Daniel's Gmail Drafts folder for him to review and send manually; this tool cannot and does not send email.",
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: "recipient email address" },
        subject: { type: "string", description: "email subject" },
        body: { type: "string", description: "full plain-text draft body" },
        thread_id: { type: "string", description: "optional Gmail thread id to file the draft into" },
        in_reply_to_message_id: { type: "string", description: "optional Gmail message id being replied to, for proper In-Reply-To threading" },
      },
      required: ["to", "subject", "body"],
    },
  },
  {
    name: "gmail_list_subscriptions",
    description:
      "Scans recent Gmail for mailing-list/newsletter/marketing mail — anything carrying a List-Unsubscribe header — grouped by sender with frequency and whether one-click unsubscribe is supported. Read-only: surfaces candidates for Daniel to review and manage directly in Gmail.",
    parameters: {
      type: "object",
      properties: {
        days: { type: "number", description: "optional lookback window in days, default 60" },
      },
    },
  },
  {
    name: "email_support",
    description:
      "Handle an errand by email end to end: work out the company's real support address, write the message as Daniel, create it as a genuine Gmail draft, and show him an approval card. Use for 'email Rakuten and ask about cashback claims in the EU' and anything of that shape. It does NOT send — Daniel taps approve on the card and the exact draft he read is what goes out. Say what you drafted and that it is waiting on him.",
    parameters: {
      type: "object",
      properties: {
        company: { type: "string", description: "who to contact, e.g. 'Rakuten'" },
        ask: { type: "string", description: "what Daniel wants to know or have done, in his words" },
        to: { type: "string", description: "support address if already known; omit and it will be looked up" },
        subject: { type: "string", description: "optional subject; one is written if omitted" },
        tone: { type: "string", enum: ["neutral", "friendly", "firm"], description: "default neutral" },
      },
      required: ["company", "ask"],
    },
  },
  {
    name: "browser_credentials",
    description:
      "List which sites JARVIS can sign into as Daniel in a real browser. Returns handles and hostnames only — passwords are sealed on the browser host and are never readable by JARVIS, by Convex, or by this tool. Call this before proposing a browser errand so the plan names a credential that actually exists.",
    parameters: { type: "object", properties: {} },
  }
];

