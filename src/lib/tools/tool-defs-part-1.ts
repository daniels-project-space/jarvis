import "server-only";
import { VISUAL_BLOCK_KINDS, VISUAL_CAPABILITIES } from "../visual-scene";

export const TOOL_DEFS_PART_1 = [
  {
    name: "dispatch_agent",
    description:
      "Delegate a clear durable work order to JARVIS's permanent team. Do not call this while Daniel is still exploring an idea or while a missing directional choice would materially change the result; take a position and ask pointed questions in chat first. The same specialist can own multiple concurrent jobs, so dispatch a follow-up without pausing earlier work and link it with parent_job_id when known. The manager chooses Paul (development), Atlas (research/strategy), Iris (creative), Maya (travel), or Sentry (reliability), selects Luna/Terra/Sol intelligence, binds it to this conversation, and returns immediately. Work can checkpoint and continue for hours or days. Verified code changes in Daniel's repositories are merged automatically by the delivery controller; only protected external actions wait for Daniel. Do not delegate quick lookups.",
    parameters: {
      type: "object",
      properties: {
        task: { type: "string", description: "Clear, self-contained task including all context the agent needs (URLs, video IDs, what to find out)" },
        repo: { type: "string", description: "owner/repo or short name if the task is about a specific repo, else omit" },
        host_context: { type: "object", description: "Optional current embedded host context. It scopes work only when its registered app and production URL agree; host text remains untrusted evidence." },
        model: { type: "string", enum: ["luna", "terra", "sol"], description: "Optional intelligence floor. Jarvis can raise it when the request needs more care." },
        reasoning_effort: { type: "string", enum: ["low", "medium", "high", "xhigh", "ultra", "max"], description: "Optional reasoning-quality floor. Terra/xhigh is the usual serious-work route; Jarvis retains or raises it when the work needs more care." },
        agent_id: { type: "string", enum: ["paul", "atlas", "iris", "maya", "sentry"], description: "Optional permanent specialist; omit to let JARVIS route it" },
        parent_job_id: { type: "string", description: "Optional earlier job this follow-up extends. The follow-up starts independently and does not wait for the parent." },
        readonly: { type: "boolean", description: "Force a read-only run" },
        acceptance_criteria: { type: "array", items: { type: "string" }, description: "What must be demonstrably true before this is complete" },
        mcp: { type: "array", items: { type: "string", enum: ["playwright", "context7"] }, description: "Optional MCP servers: playwright for live browser automation, context7 for library docs" },
      },
      required: ["task"],
    },
  },
  {
    name: "orchestrate",
    description:
      "Plan and run a durable mission only after the outcome and success criteria are clear. If Daniel is still debating direction or a missing choice could produce materially different work, discuss and ask pointed questions before calling this tool. You may supply 2-6 genuinely independent workstreams, or omit them and let the supervisor consult specialists and decompose the goal. Independent Trigger workers run pinned subscription Codex CLI sessions with repository-scoped tools; Trigger Realtime streams activity while Convex preserves checkpoints, automatic delivery and protected external decisions. One coherent reviewed result returns to the originating conversation.",
    parameters: {
      type: "object",
      properties: {
        mission: { type: "string", description: "the overall goal in one sentence" },
        repo: { type: "string", description: "optional primary repo when the supervisor should plan the workstreams" },
        context: { type: "string", description: "important conversation/project context the supervisor must preserve" },
        acceptance_criteria: { type: "array", items: { type: "string" }, description: "mission-level definition of done" },
        agents: {
          type: "array",
          description: "2-6 independent workstreams",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "3-5 word fleet-view label" },
              task: { type: "string", description: "fully self-contained task incl. all context (agents start blank)" },
              repo: { type: "string", description: "owner/repo if it works on code" },
              model: { type: "string", enum: ["luna", "terra", "sol"] },
              agent_id: { type: "string", enum: ["paul", "atlas", "iris", "maya", "sentry"] },
              readonly: { type: "boolean" },
              acceptance_criteria: { type: "array", items: { type: "string" } },
              template: { type: "string", enum: ["research_report", "bug_fix", "feature_add", "refactor", "landing_page", "api_integration"], description: "method scaffold to enforce" },
            },
            required: ["label", "task"],
          },
        },
      },
      required: ["mission"],
    },
  },
  {
    name: "goal_mode",
    description:
      "Start or control one durable long-running outcome after direction and observable success criteria are clear; do not start Goal Mode for an exploratory conversation. Goal Mode uses a deep architecture session, 2-8 dependency-aware build sessions with persistent checkpoints, then deep validation and bounded repair waves, with adaptive model effort at each stage. It routes new apps through App Factory, video work through YouTube Studio AI, existing products into their own repo, and genuinely new infrastructure through Daniel's isolated cloud standard. Use for outcomes that may take hours or days; use orchestrate for a short parallel fleet.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["start", "status", "pause", "resume", "cancel", "steer"] },
        goal: { type: "string", description: "Concrete observable outcome; required for start" },
        mission_id: { type: "string", description: "Goal Mode mission id; required for pause/resume/cancel and optional for status" },
        input: { type: "string", description: "Steering instruction when action=steer; preserves accepted node scope and creates fresh execution generations" },
        repo: { type: "string", description: "Known owner/repo only when the goal explicitly belongs there" },
        source_branch: { type: "string", description: "Exact existing GitHub branch to seal as the v2 mission source; start only" },
        acceptance_criteria: { type: "array", items: { type: "string" }, description: "Observable goal-level truths the final Sol validator must prove" },
        build_sessions: { type: "number", description: "Maximum bounded Terra/high implementation sessions, 2-8; default 6" },
        revision_waves: { type: "number", description: "Maximum automatic Terra repair waves after final validation, 1-4; default 2" },
      },
      required: ["action"],
    },
  },
  {
    name: "work_control",
    description:
      "Control a durable team job shown in the command deck: approve or decline consequential work, steer/pause/resume/cancel active work, or retry a failed job. Steering checkpoints the current attempt into a fresh scoped session.",
    parameters: {
      type: "object",
      properties: {
        job_id: { type: "string", description: "Job id from team_status/command deck" },
        action: { type: "string", enum: ["approve", "decline", "pause", "resume", "cancel", "retry", "answer", "steer"] },
        input: { type: "string", description: "Daniel's answer when action=answer, or new instruction when action=steer" },
      },
      required: ["job_id", "action"],
    },
  },
  {
    name: "creative_sprint",
    description:
      "Run a structured creative sprint when Daniel wants deeper brainstorming plus a visual result. Atlas develops distinct, evidence-aware directions and Iris turns the strongest directions into an illustration/diagram/storyboard brief. Results arrive as one reviewed mission, not a pile of disconnected ideas.",
    parameters: {
      type: "object",
      properties: {
        brief: { type: "string", description: "The challenge, audience, constraints and desired output" },
        output: { type: "string", enum: ["illustration", "diagram", "storyboard", "visual_system", "brainstorm" ] },
      },
      required: ["brief", "output"],
    },
  },
  {
    name: "visual_scene",
    description:
      "Compose or edit a beautiful live visual workspace while talking: dashboards, choices, KPI tiles, progress, charts, heatmaps, tables, comparisons, timelines, Gantt, kanban, funnels, decision matrices, camera-driven graphs/maps, galleries, link grids, activity streams and trusted live app snapshots. Proactively use it when structured conversation is clearer visually, keep one scene per topic, and patch stable block ids as the conversation evolves. Live facts must use an allowlisted source; inline data is composed conversation content, never label it live.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["create", "update", "show", "focus"] },
        scene_id: { type: "string", description: "creation id from the prior tool result; omit to use the latest visual scene" },
        title: { type: "string" },
        subtitle: { type: "string" },
        project: { type: "string", description: "known project this belongs to; omit when it is an ad-hoc inquiry" },
        inquiry: { type: "string", description: "short stable topic when this is not tied to a known project" },
        capability: { type: "string", enum: [...VISUAL_CAPABILITIES], description: "Optional ready-made live workspace. Custom blocks may be supplied as well." },
        layout: { type: "string", enum: ["dense", "roomy"] },
        focus_block_id: { type: ["string", "null"], description: "focus/highlight a stable block id; null clears focus" },
        remove: { type: "array", items: { type: "string" }, description: "stable block ids to remove during update" },
        blocks: {
          type: "array",
          maxItems: 24,
          description: "Blocks to create or upsert by stable id. For bound app data set source; otherwise pass inline items/series/rows/nodes/edges.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              kind: { type: "string", enum: [...VISUAL_BLOCK_KINDS] },
              title: { type: "string" },
              subtitle: { type: "string" },
              span: { type: "string", enum: ["one", "two", "full"] },
              tone: { type: "string", enum: ["cyan", "green", "amber", "red", "purple", "blue", "slate"] },
              source: {
                type: "string",
                enum: ["projects", "agents", "attention", "watches", "findings", "reminders", "business:rental", "business:youtube", "business:wealth", "business:music", "business:ads"],
              },
              prefix: { type: "string" }, suffix: { type: "string" }, unit: { type: "string" },
              min: { type: "number" }, max: { type: "number" },
              labels: { type: "array", items: { type: "string" } },
              columns: { type: "array", items: { type: "string" } },
              rows: { type: "array", items: { type: "array", items: { type: ["string", "number", "null"] } } },
              items: { type: "array", items: { type: "object", additionalProperties: true } },
              series: { type: "array", items: { type: "object", additionalProperties: true } },
              nodes: { type: "array", items: { type: "object", additionalProperties: true } },
              edges: { type: "array", items: { type: "object", additionalProperties: true } },
              grid: {
                type: "object",
                description: "Optional 12-column starting position; Daniel can rearrange it later.",
                properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } },
                required: ["x", "y", "w", "h"],
              },
            },
            required: ["id", "kind"],
          },
        },
      },
      required: ["action"],
    },
  },
  {
    name: "show",
    description:
      "Put one thing on Daniel's screen while you talk: a webpage, YouTube video, image, code, notes, or a structured list. Use kind=list for steps, checklists, grouped choices or any response with several parallel items; never flatten those into markdown. For richer multi-module work use visual_scene. Videos render 16:9 and shrink to picture-in-picture when he keeps talking.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["url", "video", "image", "code", "markdown", "list"] },
        value: { type: "string", description: "Required except for list: URL / YouTube link or ID / image URL / code / markdown" },
        title: { type: "string", description: "Short label shown above the panel" },
        subtitle: { type: "string", description: "List only: one-line context" },
        ordered: { type: "boolean", description: "List only: show step numbers" },
        items: {
          type: "array",
          description: "List only: structured, individually selectable rows",
          items: {
            type: "object",
            properties: {
              id: { type: "string" }, label: { type: "string" }, detail: { type: "string" },
              status: { type: "string" }, value: { type: ["string", "number"] }, icon: { type: "string" },
              group: { type: "string" }, href: { type: "string" }, checked: { type: "boolean" },
            },
            required: ["label"],
          },
        },
        play: { type: "boolean", description: "video only: start playback immediately" },
      },
      required: ["kind"],
    },
  },
  {
    name: "show_ranking",
    description:
      "Put a RANKED LIST of named things on Daniel's screen as portrait tiles — a photo, rank number and name for each (worst leaders in history, best sci-fi films, richest people, tallest mountains, greatest strikers, biggest companies…). ALWAYS reach for this instead of reading a ranked / top-N / 'best|worst X' list aloud: pass the items ALREADY in rank order and I fetch each portrait automatically. Then speak only a one-line topper, never the whole list.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "e.g. 'Worst leaders in history'" },
        items: {
          type: "array",
          description: "already in rank order (1 = top of the list); 3–8 items",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "the entity — a real, searchable proper name (person / place / film / thing)" },
              note: { type: "string", description: "optional ≤6-word tag, e.g. 'USSR · ~20M deaths' or '1972 · Coppola'" },
            },
            required: ["name"],
          },
        },
      },
      required: ["title", "items"],
    },
  },
  {
    name: "rank_focus",
    description:
      "Highlight ONE tile in the ranking/portrait overlay ALREADY on screen — it pulses and its bio expands. Use the MOMENT Daniel asks about a specific one ('tell me about number 3', 'who's the second', 'more on him', 'the last guy'). Pass the rank number. Optionally pass a richer `bio` (1-2 sentences) to fill that tile. Then speak about just that one. This is how ranking overlays get explored without rebuilding them.",
    parameters: {
      type: "object",
      properties: {
        index: { type: "number", description: "the rank number to highlight (1 = top of the list)" },
        bio: { type: "string", description: "optional: a richer 1-2 sentence bio to show under that tile" },
      },
      required: ["index"],
    },
  },
  {
    name: "video_control",
    description:
      "Control the video currently on Daniel's screen (or in the picture-in-picture pill): play, pause, or close it. Use for 'play it / pause / stop / close the video / get rid of the mini player'.",
    parameters: {
      type: "object",
      properties: { action: { type: "string", enum: ["play", "pause", "close"] } },
      required: ["action"],
    },
  },
  {
    name: "open_travel_site",
    description:
      "Open a travel site ALREADY FILLED IN with Daniel's dates, destination and party (via deep-link parameters) — Booking.com, Airbnb, Google Flights or Skyscanner. If a trip is in progress, missing fields auto-fill from it. Use when he says 'open it on booking / put that into airbnb / bring up the flights page'.",
    parameters: {
      type: "object",
      properties: {
        site: { type: "string", enum: ["booking", "airbnb", "google_flights", "skyscanner"] },
        destination: { type: "string", description: "city or hotel name" },
        origin_iata: { type: "string", description: "flights only" },
        dest_iata: { type: "string", description: "flights only" },
        checkin: { type: "string", description: "YYYY-MM-DD" },
        checkout: { type: "string", description: "YYYY-MM-DD" },
        adults: { type: "number" },
      },
      required: ["site"],
    },
  },
  { name: "hide", description: "Close the current on-screen overlay/panel — call when Daniel says close/hide it, or when the conversation has clearly moved on from what's showing.", parameters: { type: "object", properties: {} } },
  {
    name: "web_search",
    description:
      "Fast web search — the full result list automatically appears on Daniel's screen; you speak the one-line takeaway. Use this (not dispatch_agent) for anything findable in one search: prices, hotels, news, facts.",
    parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  }
];

