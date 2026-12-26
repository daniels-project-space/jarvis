"use client";

/* ---------------------------------- mind map ---------------------------------- */

export type CNode = {
  id: string;
  label: string;
  detail?: string;
  parent?: string;
  color?: string;
  url?: string;
  image?: string;
  rows?: string[][];
};

