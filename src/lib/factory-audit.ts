// Factory audits (Dheeraj, 4 Dec 2026): before a factory gets its first PO, someone from the team visits and audits it,
// the auditor recommends, the owner decides. This file is the one source for what an audit asks (the 27 checkpoints,
// the machines and people counted, the shot list) and for the result it suggests. The database keeps its own copy of
// the checkpoints in factory_audit_points() (migration 0146) and recomputes the counts there; factory-audit.test.ts
// reads that migration and fails if the two lists drift apart.

// The roles that visit factories and may audit one (can_vouch_factory in the database). Only the owner decides.
export const AUDITORS = ["owner", "manager", "merchandiser", "quality"];

export type Answer = "yes" | "no" | "na";
export type AuditResult = "approved" | "conditional" | "not_approved";
export type Point = { key: string; section: string; label: string; critical?: boolean };

// The 27 checkpoints, in the order the auditor walks the floor. Critical ones fail the audit on a single No.
export const CHECKLIST: Point[] = [
  { key: "floor_clean", section: "Premises", label: "Clean floor with clear walkways" },
  { key: "light_air", section: "Premises", label: "Lighting and ventilation" },
  { key: "store_racks", section: "Premises", label: "Fabric and trims store separate, on racks" },
  { key: "power_backup", section: "Premises", label: "Power backup" },
  { key: "fabric_inspected", section: "Fabric and cutting", label: "Fabric inspected before cutting" },
  { key: "lot_shade", section: "Fabric and cutting", label: "Fabric kept lot-wise and shade-wise" },
  { key: "shrinkage", section: "Fabric and cutting", label: "Shrinkage checked and fabric relaxed" },
  { key: "panels_bundled", section: "Fabric and cutting", label: "Cut panels numbered and bundled" },
  { key: "sample_on_line", section: "Stitching", label: "Approved sample and tech pack on the line" },
  { key: "inline_checking", section: "Stitching", label: "Inline checking" },
  { key: "needle_record", section: "Stitching", label: "Broken needle record" },
  { key: "machines_kept", section: "Stitching", label: "Machines maintained" },
  { key: "checking_tables", section: "Finishing", label: "Checking tables with light and trained checkers" },
  { key: "measurements", section: "Finishing", label: "Measurements checked against spec" },
  { key: "pass_alter_reject", section: "Finishing", label: "Passed, alter and rejected kept separate" },
  { key: "press_pack_area", section: "Finishing", label: "Clean pressing and packing area" },
  { key: "qc_person", section: "Quality system", label: "Dedicated quality person, separate from production" },
  { key: "final_inspection", section: "Quality system", label: "Final inspection before dispatch, with reports kept" },
  { key: "rejects_tracked", section: "Quality system", label: "Rejection and alteration tracked order-wise" },
  { key: "no_child_labour", section: "Compliance", label: "No child labour, age proof kept", critical: true },
  { key: "fire_safety", section: "Compliance", label: "Fire extinguishers valid, exits clear", critical: true },
  { key: "welfare", section: "Compliance", label: "First aid, drinking water, toilets" },
  { key: "wage_records", section: "Compliance", label: "Attendance and wage records" },
  { key: "licences_valid", section: "Compliance", label: "GST, Udyam and licence valid" },
  { key: "our_qc", section: "Working with Sourcingo", label: "Agrees to inline and final inspection by our QC", critical: true },
  { key: "no_subcontract", section: "Working with Sourcingo", label: "No sub-contracting without written approval", critical: true },
  { key: "accepts_agreement", section: "Working with Sourcingo", label: "Accepts the vendor agreement, including delivery terms" },
];
export const CRITICAL_KEYS = CHECKLIST.filter((p) => p.critical).map((p) => p.key);
export const SECTIONS = [...new Set(CHECKLIST.map((p) => p.section))];
export const pointOf = (key: string) => CHECKLIST.find((p) => p.key === key);

export const MACHINES: { key: string; label: string }[] = [
  { key: "single_needle", label: "Single needle" }, { key: "overlock", label: "Overlock" }, { key: "flatlock", label: "Flatlock" },
  { key: "double_needle", label: "Double needle" }, { key: "fusing", label: "Fusing" }, { key: "button_hole", label: "Button hole" },
  { key: "button_attach", label: "Button attach" }, { key: "bartack", label: "Bartack" }, { key: "binding_cutter", label: "Binding cutter" },
  { key: "cutting_machine", label: "Cutting machine" }, { key: "steam_press", label: "Steam press" }, { key: "other", label: "Other" },
];
// People by role, each counted twice: on the factory's own rolls, and on contract.
export const ROLES: { key: string; label: string }[] = [
  { key: "production_manager", label: "Production manager" }, { key: "merchandiser", label: "Merchandiser" }, { key: "cutting_master", label: "Cutting master" },
  { key: "stitching_supervisor", label: "Stitching supervisor" }, { key: "quality_controller", label: "Quality controller" }, { key: "tailors", label: "Tailors" },
  { key: "checkers", label: "Checkers" }, { key: "helpers", label: "Helpers" }, { key: "thread_cutters", label: "Thread cutters" },
  { key: "press_men", label: "Press men" }, { key: "packing", label: "Packing" }, { key: "other", label: "Other" },
];
export const TABLES: { key: "cutting" | "checking" | "packing"; label: string }[] = [
  { key: "cutting", label: "Cutting" }, { key: "checking", label: "Checking" }, { key: "packing", label: "Packing" },
];
// The photos every audit takes, in the order of a walk through the factory. The gate photo anchors the location.
export const SHOTS: { key: string; label: string; hint: string }[] = [
  { key: "gate", label: "Gate with board", hint: "Outside, with the factory's name board in the picture." },
  { key: "store", label: "Store", hint: "Fabric and trims, with the racks." },
  { key: "cutting", label: "Cutting", hint: "The cutting table and the master at work." },
  { key: "stitching", label: "Stitching floor", hint: "The whole line, from one end." },
  { key: "finishing", label: "Finishing", hint: "Checking tables and the press." },
  { key: "packing", label: "Packing", hint: "The packing area." },
  { key: "licences", label: "Licences", hint: "GST, Udyam and factory licence, as on the wall or in the file." },
];
export const MAX_PER_SHOT = 3;
// A photo further than this from the gate photo, of this audit or of the factory's last one, is flagged.
export const FAR_METRES = 300;

export const CATEGORIES = [{ key: "wovens", label: "Wovens" }, { key: "knits", label: "Knits" }, { key: "both", label: "Both" }];
export const HOLIDAYS = [
  { key: "sun", label: "Sunday" }, { key: "mon", label: "Monday" }, { key: "tue", label: "Tuesday" }, { key: "wed", label: "Wednesday" },
  { key: "thu", label: "Thursday" }, { key: "fri", label: "Friday" }, { key: "sat", label: "Saturday" }, { key: "none", label: "No fixed day" },
];

export const RESULTS: { key: AuditResult; label: string; cls: "ok" | "warn" | "bad"; badge: string; hint: string }[] = [
  { key: "approved", label: "Approved", cls: "ok", badge: "APPROVED", hint: "POs of any size, once its papers are in." },
  { key: "conditional", label: "Approved with conditions", cls: "warn", badge: "APPROVED WITH CONDITIONS", hint: "Trial POs up to a cap in pieces until the owner gives full approval." },
  { key: "not_approved", label: "Not approved", cls: "bad", badge: "NOT APPROVED", hint: "No PO. Re-audit once its corrective actions are done." },
];
export const resultOf = (k: string | null | undefined) => RESULTS.find((r) => r.key === k);
const RANK: Record<AuditResult, number> = { not_approved: 0, conditional: 1, approved: 2 };
// True when `a` is a better result than `b` (approving against a recommendation needs a written note).
export const above = (a: AuditResult, b: AuditResult) => RANK[a] > RANK[b];

export type CheckRow = { key: string; answer: Answer | ""; remark: string };
export type Crew = Record<string, { own: number | null; contract: number | null }>;

export type ResultFacts = {
  yes: number; no: number; na: number;
  // Yes ÷ (Yes + No), from 0 to 1; null when every point was N.A.
  score: number | null;
  // The score as a whole percent, rounded down, so the shown figure never crosses a line the result didn't.
  pct: number | null;
  criticalNos: string[];
  // More than half the tailors are on contract.
  contractTailors: boolean;
  suggested: AuditResult;
  why: string;
};

// The result an audit suggests. Any critical No: Not approved. Else 85% or more Approved, 65 to 84% Approved with
// conditions, under 65% Not approved. More than half the tailors on contract caps it at Approved with conditions.
export function auditResult(rows: { key: string; answer: Answer | "" }[], crew?: Crew): ResultFacts {
  const yes = rows.filter((r) => r.answer === "yes").length;
  const no = rows.filter((r) => r.answer === "no").length;
  const na = rows.filter((r) => r.answer === "na").length;
  const score = yes + no > 0 ? yes / (yes + no) : null;
  const pct = score == null ? null : Math.floor(score * 100 + 1e-9);
  const criticalNos = rows.filter((r) => r.answer === "no" && CRITICAL_KEYS.includes(r.key)).map((r) => r.key);
  const t = crew?.tailors;
  const own = t?.own ?? 0;
  const contract = t?.contract ?? 0;
  const contractTailors = contract * 2 > own + contract;
  if (criticalNos.length) {
    return { yes, no, na, score, pct, criticalNos, contractTailors, suggested: "not_approved",
      why: `Critical point${criticalNos.length > 1 ? "s" : ""} answered No: ${criticalNos.map((k) => pointOf(k)?.label ?? k).join("; ")}.` };
  }
  if (score == null) return { yes, no, na, score, pct, criticalNos, contractTailors, suggested: "not_approved", why: "Every point is N.A., so there is nothing to score." };
  let suggested: AuditResult = score >= 0.85 ? "approved" : score >= 0.65 ? "conditional" : "not_approved";
  let why = `${pct}% of the points that apply are Yes (${yes} of ${yes + no}).`;
  if (suggested === "approved" && contractTailors) {
    suggested = "conditional";
    why += ` More than half the tailors are on contract (${contract} of ${own + contract}), so it is capped at Approved with conditions.`;
  }
  return { yes, no, na, score, pct, criticalNos, contractTailors, suggested, why };
}

// What is still missing from the checklist, or null when it is complete.
export function checklistProblem(rows: CheckRow[]): string | null {
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const open = CHECKLIST.filter((p) => !byKey.get(p.key)?.answer);
  if (open.length) return `Answer every point: ${open.length} still open, starting with “${open[0].label}”.`;
  const bare = CHECKLIST.find((p) => byKey.get(p.key)?.answer === "no" && !byKey.get(p.key)!.remark.trim());
  if (bare) return `Write a remark for every No: “${bare.label}”.`;
  return null;
}

export const total = (xs: (number | null | undefined)[]) => xs.reduce<number>((s, x) => s + (x ?? 0), 0);
export const machinesTotal = (m: Record<string, number | null>) => total(Object.values(m));
export const peopleTotal = (c: Crew) => total(Object.values(c).flatMap((r) => [r.own, r.contract]));

export type Figures = { people: number | null; machines: number | null; pieces_month: number | null };
// What the factory said in its own profile beside what the auditor counted, with the gap as counted minus claimed.
export function claimedVsCounted(claimed: Figures, counted: Figures) {
  return ([["people", "People"], ["machines", "Machines"], ["pieces_month", "Pieces a month"]] as const).map(([k, label]) => {
    const c = claimed[k]; const n = counted[k];
    const gap = c != null && n != null ? n - c : null;
    const gapPct = gap != null && c ? Math.round((gap / c) * 100) : null;
    return { key: k, label, claimed: c, counted: n, gap, gapPct, short: gapPct != null && gapPct <= -20 };
  });
}

// Metres between two points on the ground (haversine, the same sum the database runs).
export function metresApart(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

export type AuditPhoto = { shot: string; path: string; lat: number | null; lng: number | null; accuracy: number | null; taken_at: string };
export type PhotoFlag = "no_location" | "far_from_gate" | "far_from_last_audit" | "other_day";
export const FLAG_WORDS: Record<PhotoFlag, string> = {
  no_location: "No location: the phone didn't give one when the photo was taken.",
  far_from_gate: `Taken more than ${FAR_METRES} m from the gate photo.`,
  far_from_last_audit: `The gate is more than ${FAR_METRES} m from the gate photo of this factory's last audit.`,
  other_day: "Taken on a different day from the audit date.",
};
export const FLAG_SHORT: Record<PhotoFlag, string> = {
  no_location: "no location", far_from_gate: `over ${FAR_METRES} m from the gate`, far_from_last_audit: "gate moved since the last audit", other_day: "another day",
};

// The flags on each photo, as the database sets them when the audit is saved: a photo with no location; one more
// than 300 m from this audit's gate photo; a gate photo more than 300 m from the last audit's gate photo; and a photo
// taken on another day than the audit's (India time). `istDay` turns a time into its India date.
export function photoFlags(photos: AuditPhoto[], auditOn: string, lastGate: { lat: number; lng: number } | null, istDay: (ts: string) => string): PhotoFlag[][] {
  const gate = photos.find((p) => p.shot === "gate" && p.lat != null && p.lng != null);
  const anchor = gate ? { lat: gate.lat!, lng: gate.lng! } : null;
  return photos.map((p) => {
    const f: PhotoFlag[] = [];
    if (p.lat == null || p.lng == null) f.push("no_location");
    else {
      if (anchor && metresApart(anchor, { lat: p.lat, lng: p.lng }) > FAR_METRES) f.push("far_from_gate");
      if (p === gate && lastGate && metresApart(lastGate, anchor!) > FAR_METRES) f.push("far_from_last_audit");
    }
    if (istDay(p.taken_at) !== auditOn) f.push("other_day");
    return f;
  });
}

export const mapLink = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;

// Everything a saved audit needs before it goes to the database, checked on the phone first. The database checks again.
export type AuditDraft = {
  auditOn: string; kind: "new" | "re" | ""; category: string; countedPieces: string; photos: AuditPhoto[]; checklist: CheckRow[];
  recommendation: AuditResult | ""; recommendNote: string; actions: { what: string; by: string }[];
};
export function auditProblem(d: AuditDraft, today: string, crew: Crew): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.auditOn) || d.auditOn > today) return "Pick the audit date: today or a day before.";
  if (!d.kind) return "Is this a new audit or a re-audit?";
  if (!d.category) return "Does it make wovens, knits or both?";
  if (!/^\d+$/.test(d.countedPieces.trim()) || Number(d.countedPieces) < 1) return "Write how many pieces a month the floor can make, as you counted it.";
  const missing = SHOTS.find((s) => !d.photos.some((p) => p.shot === s.key));
  if (missing) return `Take the ${missing.label.toLowerCase()} photo.`;
  const c = checklistProblem(d.checklist);
  if (c) return c;
  if (!d.recommendation) return "Pick your recommendation.";
  const r = auditResult(d.checklist, crew);
  if (above(d.recommendation, r.suggested) && d.recommendNote.trim().length < 3)
    return `The checklist suggests ${resultOf(r.suggested)!.label}. To recommend ${resultOf(d.recommendation)!.label}, say why.`;
  const acts = d.actions.filter((a) => a.what.trim() || a.by);
  const bad = acts.find((a) => !a.what.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(a.by));
  if (bad) return "Each corrective action needs what to do and a date to do it by.";
  if (acts.some((a) => a.by < d.auditOn)) return "A corrective action can't be due before the audit date.";
  if (d.recommendation === "conditional" && !acts.length) return "Approved with conditions: add the corrective actions that are the conditions.";
  return null;
}

// The ref of an audit file name, for downloads: SG-FAR-2026-0001 Kkora Fashions.pdf
export const auditFileName = (ref: string, factory: string) => `${ref} ${factory.replace(/[^\w .-]+/g, "").trim()}`.trim() + ".pdf";

// "4 Dec 2026, 3:05 pm" in India time: the moment a photo was taken.
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function stamp(ts: string) {
  const d = new Date(ts);
  const [y, m, dd] = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(d).split("-");
  const t = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }).format(d);
  return `${Number(dd)} ${MON[Number(m) - 1]} ${y}, ${t}`;
}

// The caption printed under each photo: the shot, when and where, and any flag.
export function photoCaption(shot: string, takenAt: string, lat: number | null, lng: number | null, accuracy: number | null, flags: string[]) {
  const when = stamp(takenAt);
  const where = lat != null && lng != null ? `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)} ±${accuracy ?? "?"} m` : "no location";
  const label = SHOTS.find((s) => s.key === shot)?.label ?? shot;
  return `${label} · ${when} · ${where}${flags.length ? ` · FLAG: ${flags.join(", ").replace(/_/g, " ")}` : ""}`;
}
