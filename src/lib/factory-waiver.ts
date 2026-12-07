// The owner accepts a factory with papers pending (0151): for 15 days in an emergency, or until every item is in.
// The database decides whether it holds (factory_kyc_waived()); this file only says it in words, the same on the
// factory's page, the PO page, Your approvals and Home.
import { day, daysBetween } from "./format.ts";

export const EXTENSION_DAYS = 15;

export type Waiver = {
  id: string; factory_id: string; reason: string; until_on: string | null; missing: string[];
  granted_by: string; granted_at: string; ended_at: string | null; ended_how: "extended" | "taken_back" | null;
};

export type WaiverState =
  | { kind: "none" }
  // Holds today. daysLeft counts today: on the last day it is 1. null: until every item is in.
  | { kind: "active"; w: Waiver; daysLeft: number | null }
  // The 15 days ran out by themselves (not taken back), within the last week: said once, so nobody is surprised.
  | { kind: "ran_out"; w: Waiver };

// The open acceptance of one factory (at most one: the database keeps it so), read against today in India.
export function waiverState(rows: Waiver[], factoryId: string, today: string): WaiverState {
  const w = rows.find((r) => r.factory_id === factoryId && !r.ended_at);
  if (!w) return { kind: "none" };
  if (w.until_on == null) return { kind: "active", w, daysLeft: null };
  const left = daysBetween(today, w.until_on) + 1;
  if (left > 0) return { kind: "active", w, daysLeft: left };
  return daysBetween(w.until_on, today) <= 7 ? { kind: "ran_out", w } : { kind: "none" };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

// "until 21 Dec · 15 days left", "last day today", "until the papers are in".
export function waiverWhen(s: WaiverState): string {
  if (s.kind !== "active") return "";
  if (s.daysLeft == null) return "until the papers are in";
  if (s.daysLeft === 1) return `last day today (${day(s.w.until_on)})`;
  return `until ${day(s.w.until_on)} · ${plural(s.daysLeft, "day")} left`;
}

// Three days or fewer: amber, as the POs stop again after it.
export const endsSoon = (s: WaiverState) => s.kind === "active" && s.daysLeft != null && s.daysLeft <= 3;
