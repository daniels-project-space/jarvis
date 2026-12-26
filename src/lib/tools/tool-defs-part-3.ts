import "server-only";

export const TOOL_DEFS_PART_3 = [
  {
    name: "travel_offline_maps_prepare",
    description:
      "For an exact saved Jarvis trip with an upcoming confirmed Gmail flight, schedule Jarvis's one-day-before Apple Maps offline preflight: a durable to-do, push/spoken reminder, and an Apple Maps city handoff. It never downloads or deletes an Apple offline map—only the owner can do that in Maps. When iCloud Calendar is configured, prepare a protected owner approval card bound to that exact saved preflight. Do not claim the Calendar item is written until Daniel approves it. Use after Daniel has asked for this travel automation, never for an unverified or implicit trip.",
    parameters: {
      type: "object",
      properties: {
        draft_id: { type: "string", description: "Exact live conversation trip id" },
        creation_id: { type: "string", description: "Exact saved trip id" },
        trip_id: { type: "string", description: "Legacy exact saved trip id only" },
        flight_id: { type: "string", description: "Opaque Gmail flight choice returned by a prior Apple Maps preflight prompt; required only when several confirmed flights match the trip window" },
        calendar: { type: "string", description: "Optional exact iCloud Calendar name or URL for a saved trip; otherwise Jarvis preserves the selected/default iCloud calendar" },
        days: { type: "number", description: "Gmail confirmation lookback, 7-730 days; default 365" },
      },
    },
  },
  {
    name: "open_app",
    description:
      "Actually launch one of Daniel's own apps. In an embedded Hub session this navigates the host page; in the main Jarvis app it also shows a launch card. Use for ANY 'open/launch/pull up <app>'.",
    parameters: {
      type: "object",
      properties: {
        app: { type: "string", description: "app name as Daniel said it, e.g. 'rental manager'" },
        expected_url: { type: "string", description: "When embedded, copy the current context URL so only that host navigates" },
        host_id: { type: "string", description: "When embedded, copy hostId from JARVIS_HOST_CONTEXT so only that browser tab acts" },
      },
      required: ["app"],
    },
  },
  {
    name: "host_ui",
    description:
      "Act on the real app page surrounding the Jarvis embed. Use only when JARVIS_HOST_CONTEXT is present: show_widget scrolls/reveals a dashboard widget, focus highlights a visible element, activate opens a button/menu, navigate changes a same-origin route, and edit starts visual element selection that returns an exact DOM/source target for an engineer. Never claim a host-page action without this tool.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["show_widget", "focus", "activate", "navigate", "edit"] },
        target: { type: "string", description: "Exact id/label from host context, a widget name, or a same-origin route" },
        instruction: { type: "string", description: "For edit: Daniel's requested change shown while he selects the element" },
        expected_url: { type: "string", description: "Current host URL copied from JARVIS_HOST_CONTEXT; prevents acting on a different tab/page" },
        host_id: { type: "string", description: "Exact hostId copied from JARVIS_HOST_CONTEXT; scopes the action to this browser tab" },
      },
      required: ["action", "expected_url", "host_id"],
    },
  },
  {
    name: "mac_shortcut",
    description:
      "Prepare a named Apple Shortcut for Daniel to run locally on his Mac. Use only when he explicitly asks for a Mac-local action and the action maps to a Shortcut he has installed. This never executes automatically: it shows an approval card Daniel must click.",
    parameters: {
      type: "object",
      properties: {
        shortcut: { type: "string", description: "Exact installed Apple Shortcut name, e.g. Add to Notes" },
        input: { type: "string", description: "Text input passed to that Shortcut" },
        reason: { type: "string", description: "Short plain-language description of what it will do" },
      },
      required: ["shortcut"],
    },
  },
  {
    name: "research",
    description:
      "Verified research: runs SEVERAL searches, reads the top source, and cross-checks results before answering — slower than web_search but grounded. Use whenever the fact actually matters (specs, compatibility, prices to act on, medical/legal, anything Daniel will rely on) or when he says 'make sure / double check'.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "the thing to establish, self-contained" },
        queries: { type: "array", items: { type: "string" }, description: "2-3 different search angles; auto-generated if omitted" },
      },
      required: ["question"],
    },
  },
  {
    name: "deliberate",
    description:
      "Deep reasoning pass for genuinely hard calls: design decisions, creative direction, architecture, naming, strategy, anything with real trade-offs. Sends the problem (with your context) to a slow, strong reasoning model and returns a considered recommendation you deliver as your own view. Use BEFORE answering complicated design/creative questions instead of winging it.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "the decision/problem, fully self-contained" },
        context: { type: "string", description: "everything relevant Daniel said + constraints" },
      },
      required: ["question"],
    },
  },
  {
    name: "create_image",
    description:
      "Generate an image (Z-Image Turbo, ~8s, photoreal-capable) and show it on screen. It's stored permanently in the creations library. Use for 'make/generate/draw me an image/picture/logo/concept'.",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "detailed visual prompt, English" },
        size: { type: "string", enum: ["1024*1024", "1280*720", "720*1280", "1152*864"], description: "default 1024*1024" },
        title: { type: "string", description: "short name for the library" },
        project: { type: "string", description: "known project this belongs to" },
        inquiry: { type: "string", description: "short stable topic when not tied to a project" },
      },
      required: ["prompt"],
    },
  },
  {
    name: "store_image",
    description: "Save any image URL permanently into Daniel's creations library (re-hosted on his own storage).",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string" },
        title: { type: "string" },
        project: { type: "string" },
        inquiry: { type: "string" },
      },
      required: ["url"],
    },
  },
  {
    name: "create_pdf",
    description:
      "Create a clean, downloadable PDF from markdown content (briefs, plans, quotes, letters, checklists) — shows on screen with a download link and is saved in the creations library.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        markdown: { type: "string", description: "the full document content as markdown (#/##/### headings, bullets, numbered lists)" },
        project: { type: "string" },
        inquiry: { type: "string", description: "short stable topic when not tied to a project" },
      },
      required: ["title", "markdown"],
    },
  },
  {
    name: "board",
    description:
      "JARVIS's LIVE VISUAL WORKSPACE — a persistent Excalidraw canvas with semantic nodes, categories, relationships, timeline order, visual prompts, images, sticky notes, shapes, tables and arrows. PROACTIVELY use it when a conversation is spatial or visual (film/worldbuilding, brainstorming, scavenger hunts, plans). For creative speech use action=capture and MULTI-LABEL EXTRACTION: decompose one sentence into every category it establishes, never choose just one. Example: 'Anna sits on a hill behind her house' creates linked character=Anna, location=hill/behind Anna's house, plot=Anna sits on hill, timeline=that beat, and visual=a renderable composition prompt. Preserve the original sentence in source_text. Mark deductions certainty=inferred and unknowns certainty=question; never invent facts. If the scene is visually central or Daniel asks to render it, call create_image and attach its URL to the visual/timeline capture. Stable ids let later captures update concepts instead of duplicating them. template=scavenger remains grounded in Daniel's confirmed choices/clues. update/remove rewrite existing freeform items. Daniel can rearrange, draw, edit and export by hand.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "capture", "add", "update", "remove", "show"] },
        match: { type: "string", description: "update/remove: a few words from the EXISTING item's text" },
        title: { type: "string", description: "board title (create/show)" },
        template: { type: "string", enum: ["film", "scavenger", "blank"], description: "create only; scavenger has choices/clues/route/tasks/notes zones" },
        project: { type: "string", description: "project slug this board belongs to (memory filing), e.g. 'island-script'" },
        inquiry: { type: "string", description: "short stable topic when this is not a named project" },
        source_text: {
          type: "string",
          description: "capture only — Daniel's original sentence or paragraph, preserved as provenance for all extracted nodes",
        },
        captures: {
          type: "array",
          description:
            "capture only — all semantic facts established by source_text. Emit MULTIPLE linked entries when one sentence spans character/location/plot/timeline/visual/etc.",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "stable concept slug; reuse it to update the same concept later" },
              category: {
                type: "string",
                enum: ["character", "location", "plot", "timeline", "visual", "relationship", "theme", "object", "question", "note"],
              },
              title: { type: "string", description: "short visible node title" },
              detail: { type: "string", description: "grounded detail from the source, plus clearly marked implications only" },
              related_ids: { type: "array", items: { type: "string" }, description: "ids this node connects to" },
              sequence: { type: "number", description: "timeline order when known; omit when unknown" },
              image_prompt: { type: "string", description: "visual composition ready for create_image; include only grounded visual details" },
              image_url: { type: "string", description: "rendered/reference image URL to attach to this node and moodboard" },
              certainty: { type: "string", enum: ["stated", "inferred", "question"] },
            },
            required: ["id", "category", "title"],
          },
        },
        items: {
          type: "array",
          description: "add only — high-level items; JARVIS places them (zone grid) unless x/y given",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["note", "text", "rectangle", "ellipse", "diamond", "arrow", "image", "table"] },
              text: { type: "string", description: "label/content" },
              zone: { type: "string", description: "named zone to place into (e.g. characters, moodboard)" },
              color: { type: "string", enum: ["green", "amber", "blue", "pink", "purple", "slate", "yellow"] },
              url: { type: "string", description: "makes it a clickable link (Spotify track, reference…)" },
              image_url: { type: "string", description: "kind=image: the picture URL (from create_image or the web)" },
              rows: { type: "array", items: { type: "array", items: { type: "string" } }, description: "kind=table: rows, first row = header" },
              x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" },
              big: { type: "boolean", description: "kind=text: heading size" },
            },
            required: ["kind"],
          },
        },
      },
      required: ["action"],
    },
  },
  {
    name: "mind_map",
    description:
      "QUICK node-and-edge diagram (concept maps, structures, relationships) — for rich creative workspaces (moodboards, tables, images, film planning) use board instead. Live-editable on screen while you talk. Saved automatically in the creations library. action=create starts fresh; update edits the one on screen (upserts nodes by id, adds edges, removes by id); show re-opens a saved one by title.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "update", "show"] },
        title: { type: "string", description: "map title (create/show)" },
        project: { type: "string" },
        inquiry: { type: "string", description: "short stable topic when not tied to a project" },
        nodes: {
          type: "array",
          description: "nodes to add/update; id is a short slug; parent links it into the tree layout",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              label: { type: "string" },
              detail: { type: "string", description: "one-line sub-text" },
              parent: { type: "string", description: "id of the node this hangs off" },
              color: { type: "string", description: "green|amber|blue|pink|slate, default green" },
              url: { type: "string", description: "makes the node a clickable link" },
              image: { type: "string", description: "image url shown inside the node" },
              rows: { type: "array", items: { type: "array", items: { type: "string" } }, description: "table rows for a table node" },
            },
            required: ["id", "label"],
          },
        },
        edges: {
          type: "array",
          description: "extra cross-connections beyond parent links",
          items: {
            type: "object",
            properties: { from: { type: "string" }, to: { type: "string" }, label: { type: "string" } },
            required: ["from", "to"],
          },
        },
        remove: { type: "array", items: { type: "string" }, description: "node ids to remove (update only)" },
      },
      required: ["action"],
    },
  },
  {
    name: "chart",
    description:
      "Draw a data chart/dashboard on screen (KPI tiles, bar trend series, ranked bars) from numbers you provide, and save it in the creations library. Use when Daniel wants data visualised.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        kpis: { type: "array", items: { type: "object", properties: { label: { type: "string" }, value: { type: "number" }, prefix: { type: "string" }, suffix: { type: "string" } }, required: ["label", "value"] } },
        series: { type: "array", items: { type: "object", properties: { label: { type: "string" }, value: { type: "number" } }, required: ["label", "value"] } },
        series_label: { type: "string" },
        bars: { type: "array", items: { type: "object", properties: { label: { type: "string" }, value: { type: "number" }, note: { type: "string" } }, required: ["label", "value"] } },
        bars_label: { type: "string" },
        project: { type: "string" },
        inquiry: { type: "string", description: "short stable topic when not tied to a project" },
      },
      required: ["title"],
    },
  }
];

