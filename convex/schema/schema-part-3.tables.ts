import { defineTable } from "convex/server";
import { v } from "convex/values";

export const SCHEMA_PART_3 = {

  // Explicit owner-created saved-trip preflights. This is intentionally not a
  // trip-library index: the worker may refresh only rows Daniel has opted into,
  // never every itinerary or every Gmail booking.
  appleMapsOfflinePreflights: defineTable({
    creationId: v.id("creations"),
    sourceKey: v.string(),
    preflight: v.object({
      city: v.string(),
      flightMarker: v.string(),
      flightTitle: v.string(),
      flightStart: v.number(),
      at: v.number(),
      timeZone: v.string(),
      mapUrl: v.string(),
      todoText: v.string(),
      reminderText: v.string(),
    }),
    flightIdentity: v.object({
      selectionId: v.string(),
      messageId: v.string(),
      marker: v.string(),
      threadId: v.optional(v.string()),
      kind: v.string(),
      provider: v.string(),
      confirmationCode: v.optional(v.string()),
    }),
    cityProofIdentity: v.object({
      selectionId: v.string(),
      messageId: v.string(),
      marker: v.string(),
      threadId: v.optional(v.string()),
      kind: v.string(),
      provider: v.string(),
      confirmationCode: v.optional(v.string()),
    }),
    cityProof: v.object({
      city: v.string(),
      title: v.string(),
      bookingName: v.optional(v.string()),
      location: v.string(),
      start: v.number(),
      end: v.number(),
      timeZone: v.optional(v.string()),
      lat: v.number(),
      lng: v.number(),
      distanceKm: v.number(),
      verifiedAt: v.number(),
    }),
    // Additive migration: historical rows simply have no iCloud binding and
    // receive their first one only through a fresh owner-approved preflight.
    // Never infer a managed event from generic CalDAV history.
    iCloudCalendarEvent: v.optional(v.object({
      calendarUrl: v.string(),
      eventUrl: v.string(),
      etag: v.string(),
      revision: v.number(),
      nonce: v.string(),
      committedAt: v.number(),
    })),
    // A CalDAV PUT and a Convex transaction cannot share one atomic commit.
    // Keep the exact owner-approved attempt durable across that boundary so a
    // stale TripDoc revision or lost response can be reconciled safely rather
    // than turning the deterministic resource into an orphan.
    iCloudCalendarAttempt: v.optional(v.object({
      sourceKey: v.string(),
      calendarUrl: v.string(),
      eventUrl: v.string(),
      revision: v.number(),
      nonce: v.string(),
      action: v.union(v.literal("create"), v.literal("update")),
      expectedEtag: v.optional(v.string()),
      observedEtag: v.optional(v.string()),
      observedAt: v.optional(v.number()),
      missingAt: v.optional(v.number()),
      recovery: v.optional(v.object({
        revision: v.number(),
        nonce: v.string(),
        etag: v.string(),
      })),
      startedAt: v.number(),
    })),
    refreshState: v.union(
      v.literal("scheduled"),
      v.literal("pending_refresh"),
      v.literal("pending_google"),
      v.literal("needs_flight_confirmation"),
      v.literal("needs_city_confirmation"),
      v.literal("too_late"),
      v.literal("trip_missing"),
    ),
    lastError: v.optional(v.string()),
    lastCheckedAt: v.optional(v.number()),
    nextRefreshAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_creationId", ["creationId"])
    .index("by_nextRefreshAt", ["nextRefreshAt"])
    .index("by_refreshState_nextRefreshAt", ["refreshState", "nextRefreshAt"])
};

