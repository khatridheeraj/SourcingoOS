// Where an order is on its way from buyer PO to shipped, and the one thing to do next.
// The order page, the orders list and its pipeline all read this, so every screen names the same next step.
import { dayNear } from "./format.ts";

export type StageKey = "factory" | "plan" | "approve" | "make" | "qc" | "ship" | "done";

export const STAGES: { key: Exclude<StageKey, "done">; label: string; hint: string }[] = [
  { key: "factory", label: "Factory", hint: "Buyer PO on file, factory and rate for every style" },
  { key: "plan", label: "Plan", hint: "Targets for every step, then the factory PO goes for approval" },
  { key: "approve", label: "PO", hint: "The owner approves the factory PO and it goes to the factory" },
  { key: "make", label: "Make", hint: "Samples and production, step by step" },
  { key: "qc", label: "Final QC", hint: "Every style passes its final QC" },
  { key: "ship", label: "Ship", hint: "Factory bill, our invoice, transport, then shipped" },
];

export type Action =
  | { kind: "start"; factoryId: string }
  | { kind: "update" }
  // Quality's factory visit: post each style's step from the floor, with photos.
  | { kind: "visit" }
  | { kind: "review" }
  | { kind: "samples" }
  | { kind: "po" }
  | { kind: "date" }
  | { kind: "qc" }
  | { kind: "dispatch" }
  | { kind: "ship" }
  // Somewhere else in the app: where a blocker is fixed (the factory's details, its audit). From fixFor() in blocker-fix.ts.
  | { kind: "link"; href: string }
  | { kind: "none" };

export type Next = { title: string; detail: string; action: Action; label: string; tone: "bad" | "warn" | "info" | "ok"; who?: string };

export type JourneyInput = {
  status: string;
  role: string | null | undefined;
  // The person has Buyer details (Team switch). Without it Dispatch (our invoice to the buyer) isn't theirs.
  buyerDetails?: boolean;
  // One entry per style.
  lines: { factoryId: string | null; hasRate: boolean }[];
  // One entry per factory on the order.
  // blocker: why this factory's PO can't go for approval, or (when sent) can't be approved, from the database
  // (release_blocker, then po_send_blocker); fix: where that is put right. Both empty when nothing stops it.
  groups: { factoryId: string | null; released: boolean; lockRequested: boolean; blocker?: string | null; fix?: { href: string; label: string } | null }[];
  // null when this person can't see the buyer's PO files.
  hasBuyerPo: boolean | null;
  // Every step of every style still needed.
  steps: { stage: string; planned: string | null; done: string | null }[];
  // Every style has its Packed step done.
  packedAll: boolean;
  finalPassed: boolean;
  samplesToAct: number;
  pendingUpdates: number;
  dispatch: { count: number; uninvoiced: number; unshipped: number; billedAll: boolean } | null;
  shipBlocker?: string | null;
  // Pieces gone out, from ship_progress (every staff role sees it, unlike Dispatch): any at all, and every piece.
  shipped?: { any: boolean; all: boolean };
  // The date the order ships by: the new ship date when it moved, else the buyer's.
  due?: string | null;
  // The pre-production meeting (0150, src/lib/ppm.ts): styles whose PP sample is approved and whose PPM isn't held yet
  // (due), styles whose cutting waits on actions agreed at their PPM (actions), and where both are dealt with.
  ppm?: { due: string[]; actions: string[]; href: string };
  // Days the latest style will likely miss the ship date by (late steps push later ones back). When it is known
  // and 0, steps past their target are paperwork to catch up on, not a late order, so they show amber, not red.
  riskDays?: number;
  today: string;
};

// also: the order's own step to get a factory PO out (Start production, approve it), when a late style took the lead
// from it in orderFromStyles(). It is still the team's to do, so the order page offers it beside the next step.
export type Journey = { stage: StageKey; next: Next; done: number; total: number; overdue: number; nextStep: { label: string; planned: string | null } | null; also?: Next };

const STEP_LABEL: Record<string, string> = {
  greige: "Greige", fit_sample: "Fit sample", fabric: "Fabric", printing: "Printing / dyeing", strike_off: "Strike off", pp_sample: "PP sample",
  size_set: "Size set", cutting: "Cutting", stitching: "Stitching", inline: "Inline", midline: "Mid-line", finishing: "Finishing", packed: "Packed",
  final_qc: "Final QC", ex_factory: "Ex-factory",
};
const ORDER = Object.keys(STEP_LABEL);
// "12 Sep", with the year when it isn't this year's ("12 Sep 2025"), so a very old order doesn't read as recent.
const dm = (d: string, today: string) => dayNear(d, today);

export function journey(j: JourneyInput): Journey {
  const r = route(j);
  // Past its ship date and not yet packed: the date everyone plans by is wrong. Until the orders team agrees a new
  // one with the buyer and the factory, that is the next step, whatever stage the order is at.
  const late = j.due && j.due < j.today ? Math.round((Date.parse(j.today) - Date.parse(j.due)) / 86_400_000) : 0;
  if (late > 0 && j.role !== "quality" && ["factory", "plan", "approve", "make"].includes(r.stage)) {
    return { ...r, next: {
      title: `${late} ${late === 1 ? "day" : "days"} past the ship date`,
      detail: `It was due ${dm(j.due!, j.today)}. Agree a new ship date with the buyer and the factory, and say why it moved, so everyone works to the real date.`,
      action: { kind: "date" }, label: "Set new ship date", tone: "bad",
    } };
  }
  return r;
}

function route(j: JourneyInput): Journey {
  const team = j.role !== "quality";
  const owner = j.role === "owner";
  const qcRole = j.role === "owner" || j.role === "quality";
  const total = j.steps.length;
  const done = j.steps.filter((s) => s.done).length;
  const overdue = j.steps.filter((s) => !s.done && s.planned && s.planned < j.today).length;
  // The earliest step still open, by target date and then by its place in the TNA.
  const open = j.steps.filter((s) => !s.done).sort((a, b) => (a.planned ?? "9999").localeCompare(b.planned ?? "9999") || ORDER.indexOf(a.stage) - ORDER.indexOf(b.stage));
  const first = open[0];
  const nextStep = first ? { label: STEP_LABEL[first.stage] ?? "Extra step", planned: first.planned } : null;
  const base = { done, total, overdue, nextStep };
  const wait = (title: string, detail: string, who?: string): Next => ({ title, detail, action: { kind: "none" }, label: "", tone: "info", who });

  if (j.status !== "open") {
    return { ...base, stage: "done", next: { title: j.status === "shipped" ? "Shipped" : "Cancelled", detail: j.status === "shipped" ? "Nothing more to do on this order." : "This order was cancelled.", action: { kind: "none" }, label: "", tone: "ok" } };
  }

  const firstWaiting = j.groups.find((g) => !g.released && !g.lockRequested);
  // 1. Factory: every style needs a factory and a factory rate.
  const noFactory = j.lines.filter((l) => !l.factoryId).length;
  const noRate = j.lines.filter((l) => l.factoryId && !l.hasRate).length;
  if (noFactory || (team && noRate && j.groups.some((g) => !g.released))) {
    return { ...base, stage: "factory", next: team ? {
      title: noFactory ? `Pick the factory for ${noFactory === j.lines.length ? "this order" : `${noFactory} ${noFactory === 1 ? "style" : "styles"}`}` : `Add the factory rate for ${noRate} ${noRate === 1 ? "style" : "styles"}`,
      detail: "Start production asks for the factory and rate, fills the plan from the ship date and sends the PO for approval, all in one go.",
      action: { kind: "start", factoryId: firstWaiting?.factoryId ?? "" }, label: "Start production", tone: "warn",
    } : wait("Waiting for the orders team", "The orders team is choosing the factory.") };
  }

  // 2. Plan and send the factory PO for approval. It needs the buyer's PO on file first.
  if (firstWaiting) {
    if (team && j.hasBuyerPo === false) {
      return { ...base, stage: "plan", next: {
        title: "Add the buyer's PO", detail: "A factory PO goes out only against the buyer's PO. Add its PDF or photo, then start production.",
        action: { kind: "po" }, label: "Add buyer PO", tone: "warn",
      } };
    }
    // Something about the factory itself stops its PO (its details and papers, its audit): say so now, not at the end
    // of the Start production sheet. Asking the factory for its dates still works meanwhile.
    const held = firstWaiting.blocker && factoryHold(firstWaiting.blocker);
    return { ...base, stage: "plan", next: team ? {
      title: "Start production",
      detail: held ? `You can ask the factory for its dates now, but its PO can't go for approval yet. ${held}`
        : "One sheet: the plan fills itself from the ship date, you check it, and the factory PO goes to the owner for approval.",
      action: { kind: "start", factoryId: firstWaiting.factoryId ?? "" }, label: "Start production", tone: "warn",
    } : wait("Plan not set yet", "The orders team sets the plan and releases the factory PO.") };
  }

  // 3. The owner approves; the PO is then emailed to the factory.
  const awaiting = j.groups.find((g) => !g.released && g.lockRequested);
  if (awaiting) {
    if (owner && j.hasBuyerPo === false) {
      return { ...base, stage: "approve", next: {
        title: "Add the buyer's PO to approve", detail: "This factory PO is waiting for you, but a factory PO goes out only against the buyer's PO. Add its file first.",
        action: { kind: "po" }, label: "Add buyer PO", tone: "warn",
      } };
    }
    // Sent for approval, but something stops the approval (the factory's details or audit, a photo, the plan): the
    // reason and its fix, for the owner and the team alike, never a bare "waiting" (7 Dec 2026, SO-0025).
    // Only the factory's details or papers are missing: the owner's approval with them pending is the go-ahead for
    // that factory (Dheeraj, 24 Dec 2026), so it is offered right here, not sent off to fill them first.
    if (owner && awaiting.blocker && /factory's details are not complete/i.test(awaiting.blocker)) {
      return { ...base, stage: "approve", next: {
        title: "Approve the factory PO, papers pending?",
        detail: `${awaiting.blocker.replace(/ Fill them on the factory's page.*$/, "")} Approve to go ahead with them pending; the team keeps collecting them.`,
        action: { kind: "start", factoryId: awaiting.factoryId ?? "" }, label: "Check and approve", tone: "warn",
      } };
    }
    if (awaiting.blocker && team) {
      const fix = awaiting.fix;
      return { ...base, stage: "approve", next: {
        title: owner ? "Can't approve the factory PO yet" : "The owner can't approve this PO yet",
        detail: awaiting.blocker,
        action: fix ? { kind: "link", href: fix.href } : { kind: "start", factoryId: awaiting.factoryId ?? "" },
        label: fix?.label ?? "Open the plan", tone: "warn",
      } };
    }
    return { ...base, stage: "approve", next: owner ? {
      title: "Approve the factory PO", detail: "Check the plan and rates. Approving locks the plan and emails the PO to the factory.",
      action: { kind: "start", factoryId: awaiting.factoryId ?? "" }, label: "Check and approve", tone: "warn",
    } : wait("Waiting for the owner's approval", "The factory PO is with the owner. Once approved, it is emailed to the factory and production starts.", "Owner") };
  }

  // Goods already went out (old orders, part shipments): what's left is shipping the rest or closing short,
  // not chasing production steps or a final QC nobody will record now.
  const sent = (!!j.dispatch && j.dispatch.count - j.dispatch.unshipped > 0) || !!j.shipped?.any;

  // 4. Production, with samples and factory updates first when they are waiting.
  if (!j.packedAll && !sent) {
    if (j.pendingUpdates > 0) {
      return { ...base, stage: "make", next: { title: `Confirm ${j.pendingUpdates} ${j.pendingUpdates === 1 ? "update" : "updates"} from the factory`, detail: "The factory marked steps done with photos. Check them and confirm.", action: { kind: "review" }, label: "Review updates", tone: "info" } };
    }
    if (team && j.samplesToAct > 0) {
      return { ...base, stage: "make", next: { title: `Check ${j.samplesToAct} ${j.samplesToAct === 1 ? "sample" : "samples"} from the factory`, detail: "Look at the photos, then send it on to the buyer or back to the factory.", action: { kind: "samples" }, label: "Open samples", tone: "info" } };
    }
    const late = overdue > 0;
    // Past target but the ship date still holds: most likely done and not marked yet, so ask for an update in amber.
    const catchUp = late && j.riskDays === 0;
    const risk = j.riskDays ?? 0;
    // The PP sample is approved: the PPM with the factory comes before cutting (Dheeraj, 7 Dec 2026). Cutting can't be
    // marked done until it is recorded, so it is the next step even when steps are late; red only when the ship date is at risk.
    const ppm = j.ppm && (j.ppm.due.length || j.ppm.actions.length) ? j.ppm : null;
    if (ppm && (team || qcRole)) {
      const due = ppm.due.length > 0;
      const names = due ? ppm.due : ppm.actions;
      const who = names.length === 1 ? names[0] : `${names.length} styles`;
      return { ...base, stage: "make", next: {
        title: due ? `Hold the PPM for ${who} before cutting` : `Finish the PPM actions for ${who}`,
        detail: due
          ? `The PP sample is approved. Sit with the factory and agree the comments, fabric, trims, measurements and packing for bulk.${names.length > 1 ? ` ${names.join(", ")}.` : ""} Cutting is marked done only after the PPM is recorded.`
          : `Cutting starts once the actions agreed at the PPM are done.${names.length > 1 ? ` ${names.join(", ")}.` : ""} Tick each one off as it is done.`,
        action: { kind: "link", href: ppm.href }, label: due ? "Record the PPM" : "Open the actions",
        tone: late && risk > 0 && !catchUp ? "bad" : "warn",
      } };
    }
    // Quality owns the updates from the floor (Dheeraj, 26 Oct 2026): it visits the factory and posts every step.
    if (!team) {
      return { ...base, stage: "make", next: {
        title: late ? `${overdue} ${overdue === 1 ? "step needs" : "steps need"} an update from the floor` : nextStep ? `Next: ${nextStep.label}${nextStep.planned ? ` by ${dm(nextStep.planned, j.today)}` : ""}` : "In production",
        detail: `Visit the factory and post each style's step with photos: done, on track, running late or a problem. ${done} of ${total} steps done.`,
        action: { kind: "visit" }, label: "Post update", tone: late ? (catchUp ? "warn" : "bad") : "info",
      } };
    }
    return { ...base, stage: "make", next: {
      title: catchUp ? `${overdue} ${overdue === 1 ? "step needs" : "steps need"} an update`
        : late ? `${overdue} ${overdue === 1 ? "step is" : "steps are"} past target` : nextStep ? `Next: ${nextStep.label}${nextStep.planned ? ` by ${dm(nextStep.planned, j.today)}` : ""}` : "In production",
      detail: catchUp ? `Their targets have passed with no Done date. Mark what's done, and give the rest a new target. The ship date still holds. ${done} of ${total} steps done.`
        : late ? `Mark what's done, or chase the factory for the rest.${risk > 0 ? ` At this pace it ships about ${risk} ${risk === 1 ? "day" : "days"} late.` : ""} ${done} of ${total} steps done.`
        : `${done} of ${total} steps done. Mark steps done as the factory finishes them.`,
      action: { kind: "update" }, label: "Update progress", tone: catchUp ? "warn" : late ? "bad" : "info",
    } };
  }

  // 5. Final QC on every style.
  if (!j.finalPassed && !sent) {
    return { ...base, stage: "qc", next: qcRole ? {
      title: "Record the final QC", detail: "Every style needs a passed final QC before it ships.", action: { kind: "qc" }, label: "Record QC", tone: "warn",
    } : { title: "Final QC due", detail: "Packed. Quality records the final QC for each style before it ships.", action: { kind: "qc" }, label: "See QC", tone: "warn", who: "Quality" } };
  }

  // Every part billed and sent, but the final QC isn't on record. The order closes by itself once Quality records
  // it (the database does that), so the team waits instead of being offered a "Mark shipped" it would refuse.
  // The owner may still close it without the record.
  const dd = j.dispatch;
  const allSent = dd ? dd.count > 0 && dd.uninvoiced === 0 && dd.unshipped === 0 && dd.billedAll : !!j.shipped?.all;
  if (allSent && !j.finalPassed) {
    if (owner) {
      return { ...base, stage: "ship", next: { title: "Sent, with no final QC on record", detail: "Every part is billed and sent. Once Quality records the final QC, the order closes by itself. Or close it now as the owner.", action: { kind: "ship" }, label: "Mark shipped", tone: "warn" } };
    }
    if (qcRole) {
      return { ...base, stage: "ship", next: { title: "Record the final QC", detail: "The goods have gone out with no final QC on record. Record it for each style and the order closes by itself.", action: { kind: "qc" }, label: "Record QC", tone: "warn" } };
    }
    return { ...base, stage: "ship", next: wait("Sent. Waiting for the final QC", "Every part is billed and sent. Once Quality records the final QC, the order closes by itself.", "Quality") };
  }

  // 6. Dispatch: factory bill, our invoice, transport, then shipped.
  if (!team) return { ...base, stage: "ship", next: wait("Ready to ship", "Final QC passed. The orders team handles the bills and transport.") };
  if (j.buyerDetails === false) return { ...base, stage: "ship", next: wait("Ready to ship", "Final QC passed. The bills, our invoice and transport are done in Dispatch by someone with buyer details.") };
  const d = j.dispatch;
  if (!d || d.count === 0) {
    return { ...base, stage: "ship", next: { title: "Record the factory's bill", detail: "Final QC passed. Add the factory's purchase bill in Dispatch: it is matched with Tally.", action: { kind: "dispatch" }, label: "Open dispatch", tone: "warn" } };
  }
  if (d.uninvoiced > 0) {
    return { ...base, stage: "ship", next: { title: "Add our invoice", detail: "The factory bill is in. Add our sales invoice (from Tally), and its e-way bill when the value needs one.", action: { kind: "dispatch" }, label: "Open dispatch", tone: "warn" } };
  }
  if (d.unshipped > 0) {
    return { ...base, stage: "ship", next: { title: "Add transport and send it", detail: "Invoiced. Add the transporter and LR, then mark the goods sent.", action: { kind: "dispatch" }, label: "Open dispatch", tone: "warn" } };
  }
  return { ...base, stage: "ship", next: {
    title: d.billedAll ? "Mark the order shipped" : "Ship the rest, or close short",
    detail: d.billedAll ? "Everything is billed and sent. It usually closes by itself; if it hasn't, close it here." : "Part of the order has gone. Ship the rest from Dispatch, or close it short with a reason.",
    action: d.billedAll ? { kind: "ship" } : { kind: "dispatch" }, label: d.billedAll ? "Mark shipped" : "Open dispatch", tone: "ok",
  } };
}

// The part of a blocker that is about the factory itself (its details and papers, its audit), which the orders team
// should hear about before it plans the PO; photo, email and plan blockers are dealt with in the sheet itself.
export function factoryHold(blocker: string): string | null {
  // The factory's missing details no longer hold the PO back from approval: the owner decides on them (0153).
  return /factory's audit|approved with conditions/i.test(blocker) ? blocker : null;
}

export const stageIndex = (k: StageKey) => (k === "done" ? STAGES.length : STAGES.findIndex((s) => s.key === k));

// How long until an order ships, said the way people count it: "12 days to ship", "Ships today", "5 days late".
export type Clock = { n: string; unit: string; tone: "bad" | "warn" | "ok" | "calm" | "muted" };
// sent: every piece of an open order has already gone out, so the ship date can't be missed any more.
export function shipClock(due: string | null, today: string, status: string, sent = false): Clock {
  if (status === "shipped") return { n: "✓", unit: "Shipped", tone: "ok" };
  if (sent && status === "open") return { n: "✓", unit: "Sent", tone: "ok" };
  if (status === "cancelled") return { n: "–", unit: "Cancelled", tone: "muted" };
  if (!due) return { n: "–", unit: "No ship date", tone: "muted" };
  const d = Math.round((Date.parse(due) - Date.parse(today)) / 86_400_000);
  if (d < 0) return { n: String(-d), unit: -d === 1 ? "day late" : "days late", tone: "bad" };
  if (d === 0) return { n: "0", unit: "Ships today", tone: "warn" };
  return { n: String(d), unit: d === 1 ? "day to ship" : "days to ship", tone: d <= 7 ? "warn" : "calm" };
}

// The part of an order page each stage's work lives in.
// dispatch: the person sees Dispatch (the orders team with Buyer details).
export function areaOf(stage: StageKey, canEdit: boolean, dispatch = canEdit): string {
  if (stage === "factory") return canEdit ? "details" : "tna";
  if (stage === "qc") return "qc";
  if (stage === "ship" || stage === "done") return dispatch ? "dispatch" : "qc";
  return "tna";
}
