// Finding, masking and restoring private details. Everything here runs in the
// browser; nothing in this file talks to the network.

export type PiiType = "name" | "email" | "phone" | "url" | "card" | "org" | "place" | "health" | "other";
export type PiiSource = "rule" | "on-device AI" | "you";

export interface PiiItem {
  text: string; // exact original text (also the id)
  type: PiiType;
  tag: string; // placeholder sent to the cloud, e.g. [NAME_1]
  hidden: boolean;
  source: PiiSource;
}

export interface Found {
  text: string;
  type: PiiType;
  source: PiiSource;
}

const TAG_PREFIX: Record<PiiType, string> = {
  name: "NAME",
  email: "EMAIL",
  phone: "PHONE",
  url: "URL",
  card: "CARD",
  org: "ORG",
  place: "PLACE",
  health: "HEALTH",
  other: "PRIVATE",
};

export const TYPE_LABEL: Record<PiiType, string> = {
  name: "Name",
  email: "Email",
  phone: "Phone",
  url: "Link",
  card: "Card number",
  org: "Organization",
  place: "Place",
  health: "Health",
  other: "Other",
};

// ---------------------------------------------------------------------------
// Layer 1 + 2: regular expressions and pattern rules
// ---------------------------------------------------------------------------
const CAP = "[A-Z][a-zA-Z'\\-]+";
const NAME = `${CAP}(?:\\s+${CAP}){0,2}`;

const RULES: { re: RegExp; type: PiiType; group?: number }[] = [
  { re: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, type: "email" },
  { re: /https?:\/\/[^\s)]+/g, type: "url" },
  { re: /\b\d{4}(?:[\s-]\d{4}){3}\b/g, type: "card" },
  { re: /(?:\+\d{1,3}[\s.-]?)?\(?\d{2,4}\)?[\s.-]\d{3,4}[\s.-]\d{4}\b/g, type: "phone" },
  { re: new RegExp(`\\b(?:Prof\\.?|Professor|Dr\\.?|Mr\\.?|Mrs\\.?|Ms\\.?)\\s+(${NAME})`, "g"), type: "name", group: 1 },
  { re: new RegExp(`\\bDear\\s+(${NAME})\\s*,`, "g"), type: "name", group: 1 },
  { re: new RegExp(`\\b(?:I am|I'm|My name is)\\s+(${NAME})`, "g"), type: "name", group: 1 },
  {
    re: new RegExp(`\\b((?:${CAP}\\s+){1,3}(?:University|College|Institute|Hospital|School|Clinic|Inc\\.|Corp\\.|Company))`, "g"),
    type: "org",
    group: 1,
  },
  { re: new RegExp(`\\b(University of(?:\\s+${CAP}){1,3})`, "g"), type: "org", group: 1 },
];

// Capitalized words that follow "I am" but are not names.
const NOT_NAMES = new Set([
  "A", "An", "The", "Korean", "American", "Writing", "Currently", "Very", "So", "Not", "Also", "Here",
  "Sorry", "Glad", "Happy", "Looking", "Reaching", "Interested", "Excited", "Hoping", "Still", "Just",
]);

export function detectWithRules(text: string): Found[] {
  const found: Found[] = [];
  for (const { re, type, group } of RULES) {
    for (const m of text.matchAll(re)) {
      const value = (group ? m[group] : m[0])?.trim().replace(/[.,]$/, "");
      if (!value || value.length < 2) continue;
      if (type === "name" && NOT_NAMES.has(value.split(/\s+/)[0])) continue;
      found.push({ text: value, type, source: "rule" });
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Layer 3: on-device AI results must quote the original text exactly.
// ---------------------------------------------------------------------------
export function validateAiFindings(text: string, raw: unknown): Found[] {
  const items = (raw as { items?: { text?: unknown; type?: unknown }[] })?.items ?? [];
  const allowed: PiiType[] = ["name", "org", "place", "health", "other"];
  return items
    .filter((it) => typeof it.text === "string" && it.text.trim().length >= 2 && text.includes(it.text.trim()))
    .map((it) => ({
      text: (it.text as string).trim(),
      type: allowed.includes(it.type as PiiType) ? (it.type as PiiType) : "other",
      source: "on-device AI" as const,
    }));
}

// ---------------------------------------------------------------------------
// Merge findings into a stable, tagged list
// ---------------------------------------------------------------------------
/** Next free placeholder for a type. Items can be removed, so don't just count. */
function nextTag(items: PiiItem[], type: PiiType): string {
  const used = items.filter((i) => i.type === type).map((i) => Number(i.tag.match(/_(\d+)\]$/)?.[1] ?? 0));
  return `[${TAG_PREFIX[type]}_${Math.max(0, ...used) + 1}]`;
}

export function mergeItems(existing: PiiItem[], found: Found[]): PiiItem[] {
  const items = [...existing];
  const seen = new Set(items.map((i) => i.text.toLowerCase()));
  for (const f of found) {
    const key = f.text.toLowerCase();
    if (seen.has(key)) continue;
    // Skip a finding that is part of an item we already hide, e.g. "Park" inside "Sarah Park".
    if (items.some((i) => i.text.toLowerCase().includes(key))) continue;
    seen.add(key);
    items.push({ ...f, tag: nextTag(items, f.type), hidden: true });
  }
  return items;
}

/** All [start, end) positions of `text` in `original`. */
function spans(original: string, text: string): [number, number][] {
  const out: [number, number][] = [];
  if (!text) return out;
  let p = original.indexOf(text);
  while (p !== -1) {
    out.push([p, p + text.length]);
    p = original.indexOf(text, p + 1);
  }
  return out;
}

/**
 * The user hides exactly `text`.
 * - If it partly overlaps something already hidden (e.g. "kim@" next to
 *   "minjun.kim"), both are merged into one range, so nothing hidden is exposed.
 * - Any other item that contains it, sits inside it, or overlaps it is
 *   replaced, so the user's choice wins over what was found automatically.
 */
export function hideExactly(items: PiiItem[], text: string, original: string): PiiItem[] {
  const target = spans(original, text);
  if (target.length === 0) return items;

  for (const i of items) {
    if (!i.hidden || i.text === text) continue;
    for (const [a, b] of spans(original, i.text)) {
      for (const [s0, e0] of target) {
        const overlaps = a < e0 && b > s0;
        const nested = (a <= s0 && b >= e0) || (a >= s0 && b <= e0);
        if (overlaps && !nested) {
          return hideExactly(items, original.slice(Math.min(a, s0), Math.max(b, e0)), original);
        }
      }
    }
  }

  const touches = (i: PiiItem) =>
    spans(original, i.text).some(([a, b]) => target.some(([s0, e0]) => a < e0 && b > s0));
  const kept = items.filter((i) => i.text === text || !touches(i));
  const existing = kept.find((i) => i.text === text);
  if (existing) return kept.map((i) => (i === existing ? { ...i, hidden: true } : i));
  return [...kept, { text, type: "other", source: "you", tag: nextTag(kept, "other"), hidden: true }];
}

// ---------------------------------------------------------------------------
// Masking and restoring
// ---------------------------------------------------------------------------
export interface Segment {
  text: string;
  item?: PiiItem;
}

/** Splits the original text into plain parts and parts that match an item. */
export function segmentOriginal(text: string, items: PiiItem[]): Segment[] {
  const sorted = [...items].sort((a, b) => b.text.length - a.text.length);
  const segments: Segment[] = [];
  let plain = "";
  let i = 0;
  while (i < text.length) {
    const hit = sorted.find((it) => text.startsWith(it.text, i));
    if (hit) {
      if (plain) segments.push({ text: plain });
      plain = "";
      segments.push({ text: hit.text, item: hit });
      i += hit.text.length;
    } else {
      plain += text[i];
      i += 1;
    }
  }
  if (plain) segments.push({ text: plain });
  return segments;
}

export function mask(text: string, items: PiiItem[]): string {
  return segmentOriginal(text, items)
    .map((s) => (s.item?.hidden ? s.item.tag : s.text))
    .join("");
}

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Splits a masked answer into plain parts and placeholder parts. */
export function segmentMasked(answer: string, items: PiiItem[]): Segment[] {
  const hidden = items.filter((i) => i.hidden);
  if (hidden.length === 0) return [{ text: answer }];
  const pattern = new RegExp(
    hidden.map((i) => `\\[\\s*${escapeRegExp(i.tag.slice(1, -1))}\\s*\\]`).join("|"),
    "gi",
  );
  const segments: Segment[] = [];
  let last = 0;
  for (const m of answer.matchAll(pattern)) {
    const at = m.index ?? 0;
    if (at > last) segments.push({ text: answer.slice(last, at) });
    const tag = m[0].replace(/\s+/g, "").toUpperCase();
    segments.push({ text: m[0], item: hidden.find((i) => i.tag === tag) });
    last = at + m[0].length;
  }
  if (last < answer.length) segments.push({ text: answer.slice(last) });
  return segments;
}

export function restore(answer: string, items: PiiItem[]): string {
  return segmentMasked(answer, items)
    .map((s) => (s.item ? s.item.text : s.text))
    .join("");
}

export const PLACEHOLDER_NOTE =
  "Note: some private details in this message were replaced with placeholders like [NAME_1]. " +
  "Keep every placeholder exactly as written in your answer.";
