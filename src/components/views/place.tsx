"use client";

/* ---------------------------------- places near you (dark map) ---------------------------------- */

export type Place = {
  name: string; address: string; rating?: number; reviews?: number; openNow?: boolean;
  hoursToday?: string; openingHours?: string; charge?: string; websiteUrl?: string; type?: string; lat: number; lng: number; dist: number | null; mapsUri: string;
  wikipedia?: { language: string; title: string; articleUrl: string };
  wikipediaArticle?: { title: string; articleUrl: string; thumbnailUrl?: string; attribution: string };
};

export type TravelImagePreview = {
  title: string;
  thumbnailUrl: string;
  articleUrl: string;
  attribution: string;
};

export type PlacesWidget = {
  query: string;
  preferences?: string;
  locationLabel?: string;
  provider?: "openstreetmap";
  center: {
    lat: number;
    lng: number;
    label?: string;
    detail?: string;
    source?: "saved_location" | "current_state" | "gmail_current_stay" | "openstreetmap";
    capturedAt?: number;
  };
  base?: {
    lat?: number; lng?: number; label: string; address?: string; source?: string;
    stayStatus?: "active" | "upcoming"; start?: number; end?: number; timeZone?: string; checkedAt?: number;
  };
  booking?: {
    requested: boolean;
    status: "not_requested" | "current_stay" | "matched" | "unavailable" | "no_local_match" | "not_found";
    message?: string; stayStatus?: "active" | "upcoming"; start?: number; end?: number; timeZone?: string; checkedAt?: number;
  };
  route?: {
    label?: string; note?: string; mode?: string; coordinates?: [number, number][];
    directionsUrl?: string; order?: string[]; distanceMeters?: number; durationSeconds?: number;
    legs?: { to: string; distanceMeters: number; durationSeconds: number }[];
    attribution?: string;
  };
  items: Place[];
};

