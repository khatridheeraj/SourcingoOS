// The pre-production meeting (PPM): after the PP sample and before cutting, the team sits with the factory and agrees
// everything bulk production needs, so the problems are caught at the table instead of on the line (Dheeraj, 7 Dec 2026).
// The checklist, when a style needs its PPM, and what stops its cutting all come from here; the database keeps the same
// rule in ppm_cut_blocker() (supabase/migrations/0150_ppm.sql).

export type PointStatus = "ok" | "action" | "na";
export type Who = "factory" | "sourcingo";
export type Outcome = "go" | "hold";

// What a PPM goes through, in the order it is usually talked through at the table: the approved sample first, then
// materials, then how it will be made, checked and packed, then the plan.
export const PPM_POINTS: { key: string; label: string; hint: string }[] = [
  { key: "pp_comments", label: "PP sample and its comments", hint: "The approved PP sample on the table; every buyer and QC comment read out and built into bulk." },
  { key: "tech_pack", label: "Tech pack and measurement chart", hint: "Latest tech pack and graded spec on the line, with tolerances." },
  { key: "size_set", label: "Size set", hint: "Size set made and approved, or when it will be." },
  { key: "fabric", label: "Bulk fabric", hint: "In-house quantity against need, GSM, width, construction and inspection report." },
  { key: "fabric_tests", label: "Shrinkage and fabric tests", hint: "Shrinkage after wash, colour fastness, any lab tests the buyer asks for." },
  { key: "shade", label: "Shade and lots", hint: "Shade band approved; fabric cut lot-wise and shade-wise, never mixed in a garment." },
  { key: "trims", label: "Trims and accessories", hint: "Buttons, zips, threads, labels, tags and packing material in-house and approved." },
  { key: "pattern", label: "Patterns, marker and consumption", hint: "Patterns corrected for the PP comments and shrinkage; marker and consumption agreed." },
  { key: "print_embroidery", label: "Print, embroidery, dyeing or wash", hint: "Approved strike-off or sample; placement, process and who does it." },
  { key: "workmanship", label: "Critical operations and workmanship", hint: "Stitch type, SPI, seam allowances, the hard operations and how each is done." },
  { key: "finishing", label: "Finishing and pressing", hint: "Thread cutting, pressing, folding and how the garment should look packed." },
  { key: "labels_packing", label: "Labels, packing and cartons", hint: "Main, size and care labels, hangtags, polybags, carton marks and size ratio." },
  { key: "inspections", label: "Inline, mid-line and final checks", hint: "Inspection dates on the plan, AQL level, what the final QC will check." },
  { key: "production_plan", label: "Production plan and capacity", hint: "Cutting start, lines and machines, daily output, ex-factory date that holds." },
  { key: "compliance", label: "Needle control and compliance", hint: "Broken needle record, metal-free packing, no sub-contracting without our approval." },
];

export const PLACES: { key: string; label: string }[] = [
  { key: "factory", label: "At the factory" },
  { key: "office", label: "At our office" },
  { key: "video", label: "Video call" },
];
export const placeLabel = (k: string) => PLACES.find((p) => p.key === k)?.label ?? k;

export const STATUS: Record<PointStatus, { label: string; short: string; cls: "ok" | "warn" | "" }> = {
  ok: { label: "Agreed", short: "Agreed", cls: "ok" },
  action: { label: "Needs action", short: "Action", cls: "warn" },
  na: { label: "Not needed", short: "N.A.", cls: "" },
};

export const OUTCOMES: Record<Outcome, { label: string; badge: string; detail: string; cls: "ok" | "warn" }> = {
  go: { label: "Cleared to cut", badge: "CLEARED TO CUT", detail: "Everything needed for bulk is agreed. Cutting can start.", cls: "ok" },
  hold: { label: "Cut after the actions", badge: "CUT AFTER ACTIONS", detail: "Cutting starts once every action below is done.", cls: "warn" },
};

export type PpmPoint = { key: string; label: string; status: PointStatus | ""; note: string };
export type PpmAction = { point: string | null; what: string; who: Who; due_on: string };

// Everything the form holds, and what the minutes print.
export type PpmData = {
  refNo: string; heldOn: string; place: string; ourPeople: string; factoryPeople: string; outcome: Outcome;
  orderNo: string; buyer: string; factory: string; styles: string[];
  points: PpmPoint[]; actions: PpmAction[]; notes: string;
};

export const blankPoints = (): PpmPoint[] => PPM_POINTS.map((p) => ({ key: p.key, label: p.label, status: "", note: "" }));

// The one thing wrong with the form, said plainly, or null when it can be saved. The database checks the same again.
export function ppmProblem(d: PpmData, today: string): string | null {
  if (!d.styles.length) return "Pick the styles the meeting covered.";
  if (!d.heldOn || d.heldOn > today) return "The meeting date can't be in the future.";
  if (!d.place) return "Say where the meeting was held.";
  if (d.ourPeople.trim().length < 2) return "Say who came from our side.";
  if (d.factoryPeople.trim().length < 2) return "Say who came from the factory.";
  const open = d.points.filter((p) => !p.status);
  if (open.length) return open.length === 1 ? `Answer the last point: ${open[0].label}.` : `Answer every point on the checklist: ${open.length} are left.`;
  const bare = d.points.find((p) => p.status === "action" && p.note.trim().length < 2);
  if (bare) return `Say what needs doing on ${bare.label}.`;
  const act = d.actions.find((a) => a.what.trim().length < 2);
  if (act) return "Say what each action is.";
  const late = d.actions.find((a) => !a.due_on || a.due_on < d.heldOn);
  if (late) return `Give "${late.what.slice(0, 40)}" a date on or after the meeting.`;
  if (d.outcome === "hold" && !d.actions.length) return "Cutting waits for the actions, so add at least one action.";
  return null;
}

// The actions the checklist asks for: one per point marked Needs action, worded from its note, the factory's by default.
// Actions typed by hand (point null) are kept as they are; one from a point keeps its edits while the point still asks.
export function actionsFromPoints(points: PpmPoint[], current: PpmAction[], due: string): PpmAction[] {
  const byPoint = new Map(current.filter((a) => a.point).map((a) => [a.point!, a]));
  const fromPoints = points.filter((p) => p.status === "action").map((p) => {
    const had = byPoint.get(p.key);
    return had ? { ...had, what: had.what || p.note.trim() } : { point: p.key, what: p.note.trim(), who: "factory" as Who, due_on: due };
  });
  return [...fromPoints, ...current.filter((a) => !a.point)];
}

// ---------------------------------------------------------------- when a style needs its PPM
export type Step = { stage: string; planned_on: string | null; done_on: string | null; not_needed?: boolean | null };
export type Meeting = { id: string; ref_no: string; held_on: string; outcome: string; cancelled_at?: string | null; open: number };

// Where a style stands with its PPM:
//  none     no PPM needed (fabric, no cutting step, cutting done, already past cutting, or waived)
//  ahead    the PP sample isn't approved yet; the PPM comes after it
//  due      PP sample approved, no PPM yet: hold it now
//  actions  PPM held "cut after the actions", some still open
//  clear    PPM held, cutting can go ahead
export type PpmState = { state: "none" | "ahead" | "due" | "actions" | "clear"; meeting: Meeting | null; target: string | null };
const LATER = ["stitching", "inline", "midline", "finishing", "packed", "final_qc", "ex_factory"];

export function ppmState(o: { product: string; steps: Step[]; meetings: Meeting[]; waived: boolean }): PpmState {
  const live = o.steps.filter((s) => !s.not_needed);
  const cut = live.find((s) => s.stage === "cutting");
  const meetings = o.meetings.filter((m) => !m.cancelled_at).sort((a, b) => b.held_on.localeCompare(a.held_on));
  // A "go" meeting first, then the one with the fewest actions left.
  const best = meetings.find((m) => m.outcome === "go") ?? [...meetings].sort((a, b) => a.open - b.open)[0] ?? null;
  const target = ppmTarget(o.steps);
  if (o.product !== "garment" || !cut || cut.done_on || o.waived || live.some((s) => LATER.includes(s.stage) && s.done_on)) {
    return { state: "none", meeting: best, target: null };
  }
  if (best) return { state: best.outcome === "go" || best.open === 0 ? "clear" : "actions", meeting: best, target };
  const pp = live.find((s) => s.stage === "pp_sample");
  return { state: !pp || pp.done_on ? "due" : "ahead", meeting: null, target };
}

// The day a style's PPM should be held by: two days before its cutting target, never before its PP sample's target.
export function ppmTarget(steps: Step[]): string | null {
  const cut = steps.find((s) => s.stage === "cutting" && !s.not_needed)?.planned_on;
  if (!cut) return null;
  const pp = steps.find((s) => s.stage === "pp_sample" && !s.not_needed)?.planned_on;
  const d = new Date(Date.parse(cut) - 2 * 86_400_000).toISOString().slice(0, 10);
  return pp && pp > d ? (pp > cut ? cut : pp) : d;
}

// The sentence that stops a style's cutting, worded as the database words it (ppm_cut_blocker), or null.
export function cutHold(style: string, s: PpmState): string | null {
  if (s.state === "due" || s.state === "ahead") return `Record the PPM for ${style} first: cutting is marked done only after the pre-production meeting with the factory.`;
  if (s.state === "actions" && s.meeting) {
    const n = s.meeting.open;
    return `Cutting for ${style} waits on ${n} ${n === 1 ? "action" : "actions"} agreed at its PPM (${s.meeting.ref_no}). Tick ${n === 1 ? "it" : "them"} done first.`;
  }
  return null;
}

// Where a style's PPM is dealt with.
export const ppmHref = (orderId: string, lineId?: string) => `/orders/${orderId}/ppm${lineId ? `?line=${lineId}` : ""}`;
export const meetingHref = (id: string) => `/ppm/${id}`;

// "SG-PPM-2026-0001 AV-142 PPM minutes.pdf"
export function ppmFileName(ref: string, styles: string[]): string {
  const s = styles.length === 1 ? styles[0] : `${styles.length} styles`;
  return `${ref} ${s} PPM minutes.pdf`.replace(/[\\/:*?"<>|]+/g, "-");
}

// The minutes as WhatsApp text, for the factory's group.
export function ppmText(d: PpmData, dm: (d: string) => string): string {
  const out = [
    `*PPM minutes ${d.refNo}*`,
    `${d.orderNo} · ${d.styles.join(", ")}`,
    `Held ${dm(d.heldOn)}, ${placeLabel(d.place).toLowerCase()}`,
    `*${OUTCOMES[d.outcome].label}*`,
    "",
    ...d.points.filter((p) => p.status !== "na").map((p) => `${p.status === "ok" ? "✓" : "!"} ${p.label}${p.note.trim() ? `: ${p.note.trim()}` : ""}`),
  ];
  if (d.actions.length) {
    out.push("", "*Actions*");
    d.actions.forEach((a, i) => out.push(`${i + 1}. ${a.what} · ${a.who === "factory" ? "Factory" : "Sourcingo"} by ${dm(a.due_on)}`));
  }
  if (d.notes.trim()) out.push("", d.notes.trim());
  return out.join("\n");
}

// Every style's PPM state from what was read (loadPpm in ppm-load.ts). lines: the styles; steps: their TNA rows.
export type PpmRead = {
  meetings: { id: string; order_id: string; factory_id: string; ref_no: string; held_on: string; outcome: string; cancelled_at: string | null }[];
  lines: { meeting_id: string; line_id: string }[];
  actions: { id: string; meeting_id: string; done_on: string | null }[];
  waived: Set<string>;
};
export function ppmStates(lines: { id: string; product: string }[], steps: (Step & { line_id: string })[], r: PpmRead): Map<string, PpmState> {
  const open = new Map<string, number>();
  for (const a of r.actions) if (!a.done_on) open.set(a.meeting_id, (open.get(a.meeting_id) ?? 0) + 1);
  const byId = new Map(r.meetings.map((m) => [m.id, { ...m, open: open.get(m.id) ?? 0 }]));
  return new Map(lines.map((l) => [l.id, ppmState({
    product: l.product,
    steps: steps.filter((s) => s.line_id === l.id),
    meetings: r.lines.filter((x) => x.line_id === l.id).map((x) => byId.get(x.meeting_id)).filter((m): m is NonNullable<typeof m> => !!m),
    waived: r.waived.has(l.id),
  })]));
}

// The order's PPM for journey(): the styles due and the styles waiting on actions, by name.
export function orderPpm(orderId: string, lines: { id: string; style: string }[], states: Map<string, PpmState>) {
  return {
    due: lines.filter((l) => states.get(l.id)?.state === "due").map((l) => l.style),
    actions: lines.filter((l) => states.get(l.id)?.state === "actions").map((l) => l.style),
    href: ppmHref(orderId),
  };
}
