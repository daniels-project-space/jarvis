"use client";
import "maplibre-gl/dist/maplibre-gl.css";

export type ItineraryRouteLeg = {
  fromItemId?: string;
  toItemId?: string;
  durationSeconds?: number;
  distanceMeters?: number;
};

