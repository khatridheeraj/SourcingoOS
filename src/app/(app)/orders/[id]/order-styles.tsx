"use client";

import { FactoryAskBox, type FactoryAsk } from "./factory-ask";
import { GoodsReadyBox, type GoodsReady } from "./goods-ready";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { dayAtNear, dayNear, daysBetween, defaultBuffer, planDueAt, PLAN_HOURS, qtyU, TNA_STEPS, dayTimeAt } from "@/lib/format";
import { uploadPhotos } from "@/lib/photos";
import { needsProof, proofFolder } from "@/lib/step-proof";
import { toast } from "@/components/toast";
import { project, shipRisk, fillEmptyTargets, startBuffer, stepDays } from "@/lib/tna-plan";
import { FactoryLink } from "../../factories/factory-link";
import { sizeEntries } from "@/lib/sizes";
import { StyleDetails, type StyleDetail } from "./style-details";
import { SplitLots, type SplitInfo } from "./split-lots";
import { ErrorFix } from "@/components/fix-link";
import { KycWaiver } from "@/components/kyc-waiver";
import { SheetButton } from "@/components/order-sheet";
import { openHelp } from "@/components/help/help-chat";
import { moveLateTargets } from "../quick-actions";
import { andList } from "@/lib/quick";
import { acceptTargetsForFactory, releaseFactoryPo, requestPlan, requestPoLock, saveLineStages, sendBackPoLock, setLineProduct, setStylePhoto, type LineStageInput } from "../actions";
import { caught } from "@/lib/errors";
import { wholeText } from "@/lib/digits";

// fabricOrder: a fabric style, whose TNA skips the garment-making steps.
// Steps many garment orders need beyond the standard ones: trims and packing material must be in-house before
// stitching and packing, and value-adds go out to job workers. One tap adds them to a style.
const COMMON_EXTRAS = ["Trims in-house", "Packing material in-house", "Embroidery", "Washing"];

// split: what the Split into lots sheet shows for the style (its lots, when it has them).
export type StyleRow = { id: string; style: string; colour: string; qty: number; photoUrl: string | null; hasRate: boolean; fabricOrder: boolean; detail: StyleDetail; split: Omit<SplitInfo, "doneSteps"> };
export type FactoryGroup = {
  factoryId: string | null;
  factoryName: string;
  // The factory's own name and phone, for its WhatsApp link.
  factoryShort: string;
  factoryPhone: string | null;
  planRequestedOn: string;
  planRequestedAt: string;
  bufferDays: number | null;
  target: string;
  factorySentAt: string;
  // Who in the team entered the factory's dates for it ("" when the factory sent them itself).
  planEnteredBy: string;
  releasedAt: string;
  // Where the emailed factory PO stands: accepted, the factory replied, waiting to accept, or not emailed ("").
  poMail: "accepted" | "replied" | "waiting" | "";
  // Sent for the owner's lock (and by whom), or sent back by the owner with a note.
  lockRequestedAt: string;
  lockRequestedBy: string;
  lockNote: string;
  lockNoteAt: string;
  lines: StyleRow[];
};
export type StepQc = { result: string; checkedOn: string; kind: string };
export type ExtraStep = { stage: string; label: string };
type Step = { key: string; label: string; required?: boolean; extra?: boolean };
type Cell = { planned_on: string; done_on: string; not_needed: boolean };
type FactoryDates = Record<string, string>;
// The target at release and why the owner moved it since, keyed "line:step".
export type Baseline = { on: string; note: string };
type Dates = Record<string, Cell>;

const blank: Cell = { planned_on: "", done_on: "", not_needed: false };
const key = (lineId: string, stage: string) => `${lineId}:${stage}`;
const plural = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
// "10 Sep" from YYYY-MM-DD, without the year (the order's dates sit within a few months).
const dm = (d: string) => dayNear(d);
const same = (a: Cell, b: Cell) => a.planned_on === b.planned_on && a.done_on === b.done_on && a.not_needed === b.not_needed;

// Where a step stands against its TNA date.
function verdict(c: Cell, today: string): { text: string; cls: string } | null {
  if (c.not_needed) return null;
  if (c.done_on) {
    if (c.planned_on && c.done_on > c.planned_on) return { text: `Done ${plural(daysBetween(c.planned_on, c.done_on))} late`, cls: "bad" };
    return { text: "Done", cls: "ok" };
  }
  if (!c.planned_on) return null;
  if (c.planned_on < today) return { text: `Overdue ${plural(daysBetween(c.planned_on, today))}`, cls: "bad" };
  const left = daysBetween(today, c.planned_on);
  return left <= 3 ? { text: left === 0 ? "Due today" : `Due in ${plural(left)}`, cls: "warn" } : null;
}

// Every style as its own card with its full TNA, grouped by factory. A factory's plan is asked for and entered first;
// its PO is released only once nothing is missing, and actual dates are entered after that.
export function OrderStyles({ orderId, orderNo, companyId, open, canEdit, canDone, isOwner, today, now, dueDate, groups, initial, initialExtras, factoryDates, baselines, qc, floor = {}, counts = {}, asks = {}, ready = {}, hasBuyerPo, cutHold = {}, kycHold = {} }: {
  orderId: string;
  orderNo: string;
  companyId: string;
  open: boolean;
  canEdit: boolean;
  canDone: boolean;
  // Only the owner moves a target once the factory PO is released, and says why.
  isOwner: boolean;
  today: string;
  now: string;
  dueDate: string;
  groups: FactoryGroup[];
  initial: Dates;
  initialExtras: Record<string, ExtraStep[]>;
  factoryDates: FactoryDates;
  baselines: Record<string, Baseline>;
  // Quality's latest result for each style's step, keyed "line:step".
  qc: Record<string, StepQc>;
  // Each style's latest update from Quality's factory visits.
  floor?: Record<string, { text: string; cls: string }>;
  // The factory's own latest piece count on each style, as one line.
  counts?: Record<string, string>;
  asks?: Record<string, FactoryAsk[]>;
  ready?: Record<string, GoodsReady[]>;
  // The buyer's PO is on file: a factory PO is locked and released only against a PO received from the buyer.
  hasBuyerPo: boolean;
  // Styles whose cutting waits for their PPM (src/lib/ppm.ts): why, and where the PPM is.
  cutHold?: Record<string, { text: string; href: string }>;
  // Factory POs sent for approval that wait only on the factory's details (by factory): the owner approves them with
  // the papers pending (0153). The sentence names what is missing.
  kycHold?: Record<string, string>;
}) {
  const router = useRouter();
  const [dates, setDates] = useState<Dates>(initial);
  const [extras, setExtras] = useState<Record<string, ExtraStep[]>>(initialExtras);
  const [newStep, setNewStep] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  // Which button the error came from ("lock:<factory id>"), so its fix links to the right factory.
  const [errAt, setErrAt] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [reason, setReason] = useState("");
  // The owner's note when sending a plan back, per factory.
  const [backNote, setBackNote] = useState<Record<string, string>>({});
  const [sendingBack, setSendingBack] = useState("");
  const [buffers, setBuffers] = useState<Record<string, string>>(
    // The same opening buffer as Start production: one the merchandiser's own dates fit in.
    Object.fromEntries(groups.filter((g) => g.factoryId).map((g) => [g.factoryId!, String(startBuffer(
      g.lines.map((l) => ({ id: l.id, steps: TNA_STEPS.map((t) => ({ key: t.key, ...(initial[key(l.id, t.key)] ?? blank), extra: false })) })),
      dueDate, today, defaultBuffer(g.lines.length > 0 && g.lines.every((l) => l.fabricOrder)), g.bufferDays))])));
  // Photos of the work for each step typed in as done, keyed "line:step": they go up when the dates are saved.
  const [proof, setProof] = useState<Record<string, File[]>>({});
  const [pending, start] = useTransition();
  // Styles whose fabric, sizes and files are open.
  const [detailShown, setDetailShown] = useState<Set<string>>(new Set());
  const editable = open && canEdit;
  const doneEditable = open && canDone;
  const lines = groups.flatMap((g) => g.lines);
  // Styles whose steps are open: a single style in production. Planning happens in Start production, which fills
  // every date, so the step lists stay closed until someone wants to change one by hand.
  const [shown, setShown] = useState<Set<string>>(() => new Set(lines.length === 1 && groups[0]?.releasedAt ? [lines[0].id] : []));

  const get = (lineId: string, stage: string) => dates[key(lineId, stage)] ?? blank;
  const set = (lineId: string, stage: string, patch: Partial<Cell>) => {
    setDates((d) => {
      const next = { ...(d[key(lineId, stage)] ?? blank), ...patch };
      if (next.not_needed) Object.assign(next, { planned_on: "", done_on: "" });
      return { ...d, [key(lineId, stage)]: next };
    });
    setNotice("");
  };
  // A style's steps: the standard ones, then its own extra steps (removed ones are kept as not needed).
  const allSteps = (lineId: string): Step[] => [...TNA_STEPS, ...(extras[lineId] ?? []).map((x) => ({ key: x.stage, label: x.label, extra: true }))];
  const steps = (lineId: string) => allSteps(lineId).filter((s) => !get(lineId, s.key).not_needed);
  const isNew = (lineId: string, stage: string) => !(initialExtras[lineId] ?? []).some((x) => x.stage === stage);
  // Each changed step goes with the values it had when the page loaded, so the database saves only what was changed here
  // and keeps a date someone else entered meanwhile.
  const changed: LineStageInput[] = lines.flatMap((l) => allSteps(l.id).map((s) => ({
    line_id: l.id, stage: s.key, ...get(l.id, s.key), ...(s.extra ? { label: s.label } : {}), was: initial[key(l.id, s.key)] ?? blank,
  }))).filter((r) => !same(r.was, r) || (r.label !== undefined && isNew(r.line_id, r.stage)));

  // Steps marked done here still without a photo of the work.
  const noProof = changed.filter((r) => needsProof(r) && !proof[key(r.line_id, r.stage)]?.length).length;
  // Released styles whose set targets this save moves: the owner must give a reason.
  const releasedLine = (lineId: string) => groups.some((g) => !!g.releasedAt && g.lines.some((l) => l.id === lineId));
  const moved = changed.filter((r) => releasedLine(r.line_id) && !!initial[key(r.line_id, r.stage)]?.planned_on
    && (r.planned_on !== initial[key(r.line_id, r.stage)].planned_on || (r.not_needed && !initial[key(r.line_id, r.stage)].not_needed)));

  // Fills every empty target of a factory's styles with the standard days worked back from its target date.
  function fillTargets(g: FactoryGroup, target: string) {
    if (target < today) {
      setNotice("");
      setError(dueDate && dueDate >= today
        ? `The target date has already passed. Lower the buffer to ${daysBetween(today, dueDate)} ${daysBetween(today, dueDate) === 1 ? "day" : "days"} or less to keep the ship date, or move the ship date.`
        : "The target date has already passed, so standard targets would all be overdue. Move the ship date, or set the targets by hand.");
      return;
    }
    setDates((d) => {
      const next = { ...d };
      for (const l of g.lines) {
        const steps = TNA_STEPS.filter((s) => !(d[key(l.id, s.key)] ?? blank).not_needed).map((s) => {
          const c = d[key(l.id, s.key)] ?? blank;
          return { stage: s.key, on: c.planned_on || c.done_on || null };
        });
        const plan = fillEmptyTargets(steps, target, today, stepDays(l.fabricOrder));
        for (const [st, on] of Object.entries(plan)) next[key(l.id, st)] = { ...(d[key(l.id, st)] ?? blank), planned_on: on };
      }
      return next;
    });
    setError("");
    setNotice("Targets filled from the standard days. Check them, then save.");
  }

  function addExtra(lineId: string, preset?: string) {
    const label = (preset ?? newStep[lineId] ?? "").trim().slice(0, 60);
    if (!label) return;
    if (allSteps(lineId).some((s) => s.label.toLowerCase() === label.toLowerCase() && !get(lineId, s.key).not_needed)) {
      return setError(`This style already has a step called ${label}.`);
    }
    const stage = `extra_${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("")}`;
    setExtras((x) => ({ ...x, [lineId]: [...(x[lineId] ?? []), { stage, label }] }));
    if (!preset) setNewStep((n) => ({ ...n, [lineId]: "" }));
    setError("");
    setNotice(preset ? `${label} added. Give it a target, then save.` : "");
  }
  const unsaved = (g: FactoryGroup) => changed.some((r) => g.lines.some((l) => l.id === r.line_id));

  const list = (all: Step[], some: Step[]) => (some.length === all.length ? "all steps" : some.map((s) => s.label).join(", "));
  // Targets the merchandiser still has to set before the factory can be asked, by style.
  const targetGaps = (g: FactoryGroup, target: string) => g.lines.map((l) => {
    const open = steps(l.id);
    const none = open.filter((s) => !get(l.id, s.key).planned_on);
    const after = target ? open.filter((s) => get(l.id, s.key).planned_on > target) : [];
    const gaps = [...(none.length ? [`target (${list(open, none)})`] : []), ...(after.length ? [`after the target date (${list(open, after)})`] : [])];
    return gaps.length ? `${l.style}: ${gaps.join("; ")}` : "";
  }).filter(Boolean);
  // What still stops a factory's PO from being released, by style.
  const missing = (g: FactoryGroup, target: string, skipAfter = false) => g.lines.map((l) => {
    const open = steps(l.id);
    const noTarget = open.filter((s) => !get(l.id, s.key).planned_on);
    const noFactory = open.filter((s) => !factoryDates[key(l.id, s.key)]);
    const later = open.filter((s) => factoryDates[key(l.id, s.key)] && get(l.id, s.key).planned_on && factoryDates[key(l.id, s.key)] > get(l.id, s.key).planned_on);
    const after = target && !skipAfter ? open.filter((s) => get(l.id, s.key).planned_on > target) : [];
    const gaps = [
      ...(l.hasRate ? [] : ["factory rate"]),
      ...(noTarget.length ? [`target (${list(open, noTarget)})`] : []),
      ...(after.length ? [`set after the factory's finish date ${dayNear(target)} (${list(open, after)})`] : []),
      ...(noFactory.length ? [`factory dates (${list(open, noFactory)})`] : []),
      ...(later.length ? [`factory later than target (${list(open, later)})`] : []),
    ];
    return gaps.length ? `${l.style}: ${gaps.join("; ")}` : "";
  }).filter(Boolean);

  // Open targets after the factory's finish date that can simply move back to it: the factory's own date already meets it
  // and nothing else stops the approval. One tap fixes them.
  const movable = (g: FactoryGroup, target: string) => {
    if (!target || missing(g, target, true).length) return [];
    const rows = g.lines.flatMap((l) => steps(l.id).filter((s) => !get(l.id, s.key).done_on && get(l.id, s.key).planned_on > target).map((s) => ({ l, s })));
    return rows.every(({ l, s }) => (factoryDates[key(l.id, s.key)] ?? "") <= target) ? rows : [];
  };

  // Behind plan: a step still open past its target (a step done late is history, not behind).
  const late = lines.filter((l) => steps(l.id).some((s) => { const c = get(l.id, s.key); return !c.not_needed && !c.done_on && !!c.planned_on && c.planned_on < today; })).length;

  function copyPlan(g: FactoryGroup) {
    const first = g.lines[0];
    setDates((d) => {
      const next = { ...d };
      for (const l of g.lines.slice(1)) for (const s of TNA_STEPS) {
        const from = d[key(first.id, s.key)] ?? blank;
        const to = next[key(l.id, s.key)] ?? blank;
        next[key(l.id, s.key)] = { ...to, planned_on: from.planned_on, not_needed: from.not_needed, done_on: from.not_needed ? "" : to.done_on };
      }
      return next;
    });
    setNotice("");
  }

  function run(label: string, job: () => Promise<{ error?: string }>, done: string) {
    setError("");
    setErrAt(label);
    setNotice("");
    setBusy(label);
    start(async () => {
      const res = await job();
      setBusy("");
      if (res.error) return setError(res.error);
      setNotice(done);
      router.refresh();
    });
  }

  // One tap: take a photo of the work, and the style's next step is done today with it.
  function doneToday(l: StyleRow, s: Step, files: File[]) {
    if (!files.length) return;
    const c = get(l.id, s.key);
    setError("");
    setBusy(`done:${l.id}`);
    start(async () => {
      let photos: string[];
      try {
        photos = await uploadPhotos(proofFolder(companyId, orderId, l.id), files.slice(0, 10));
      } catch (e) {
        setBusy("");
        const m = caught(e, "The photo didn't upload. Try again.");
        setError(m);
        toast(m, "bad");
        return;
      }
      const res = await saveLineStages(orderId, [{ line_id: l.id, stage: s.key, planned_on: c.planned_on, done_on: today, not_needed: false, ...(s.extra ? { label: s.label } : {}), photos }]);
      setBusy("");
      if (res.error) {
        setError(res.error);
        toast(res.error, "bad");
        return;
      }
      toast(`${s.label} done for ${l.style}`);
      router.refresh();
    });
  }

  async function copyRequest(g: FactoryGroup) {
    const text = [
      `Please enter your TNA for order ${orderNo} in your Sourcingo factory panel${g.planRequestedAt ? ` by ${dayTimeAt(planDueAt(g.planRequestedAt))}` : ` within ${PLAN_HOURS} hours`}. We release the PO only after that.`,
      `Styles: ${g.lines.map((l) => `${l.style}${l.colour ? ` (${l.colour})` : ""}, ${qtyU(l.qty, l.fabricOrder ? "fabric" : null)}`).join("; ")}.`,
      g.target ? `Every date must be on or before ${dayNear(g.target)}.` : "",
    ].filter(Boolean).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Request message copied. Paste it to the factory.");
    } catch {
      setError("Couldn't copy. Your browser blocked the clipboard.");
    }
  }

  function photo(lineId: string, list: FileList | null) {
    const file = list?.[0];
    if (!file) return;
    setError("");
    setBusy(`photo:${lineId}`);
    start(async () => {
      try {
        const [path] = await uploadPhotos(`${companyId}/${orderId}/styles/${lineId}`, [file]);
        const res = await setStylePhoto(orderId, lineId, path);
        if (res.error) setError(res.error);
      } catch (e) {
        setError(caught(e, "The photo didn't upload."));
      } finally {
        setBusy("");
      }
      router.refresh();
    });
  }

  // Garment or fabric: a fabric style skips the garment-making steps. Unsaved dates would be dropped by the reload.
  function product(l: StyleRow, fabric: boolean) {
    if (fabric === l.fabricOrder) return;
    if (changed.length) { setNotice(""); setError("Save or undo the date changes first."); return; }
    setError("");
    setBusy(`product:${l.id}`);
    start(async () => {
      const res = await setLineProduct(orderId, l.id, fabric ? "fabric" : "garment");
      setBusy("");
      if (res.error) return setError(res.error);
      // The reload starts this screen again from the saved steps, so the message goes in a toast.
      toast(fabric ? `${l.style} is fabric: the garment-making steps are off its TNA` : `${l.style} is a garment again, with every standard step`);
      router.refresh();
    });
  }

  // One step of one style: its name and Quality's latest result, the factory's date, the target, the done date and where it stands.
  function stepRow(l: StyleRow, s: Step, released: boolean, target: string) {
    const c = get(l.id, s.key);
    const v = verdict(c, today);
    const f = factoryDates[key(l.id, s.key)];
    const q = qc[key(l.id, s.key)];
    const base = baselines[key(l.id, s.key)];
    const locked = released && !!initial[key(l.id, s.key)]?.planned_on && !isOwner;
    return (
      <li key={s.key} className={`step-row ${c.not_needed ? "off" : v?.cls ?? (c.planned_on ? "plan" : "")}`}>
        <div className="step-name">
          <i className="step-dot" aria-hidden />
          <b>{s.label}</b>
          {q && <span className={`chip ${q.result === "pass" ? "ok" : "bad"}`}>QC {q.result} {dm(q.checkedOn)}</span>}
          {s.extra && editable && !c.done_on && !locked && (
            <button type="button" className="link text-xs" aria-label={`Remove ${s.label} from ${l.style}`}
              onClick={() => set(l.id, s.key, { not_needed: true })}>Remove</button>
          )}
        </div>
        {c.not_needed ? <span className="step-off muted">Not needed</span> : (
          <>
            <div className="step-f step-fac"><span>Factory</span>
              <b data-testid={`${l.style} ${s.label} factory`} className={f && c.planned_on && f > c.planned_on ? "text-bad" : f ? "" : "muted font-normal"}>{f ? dm(f) : "Not given"}</b>
            </div>
            <label className="step-f"><span>Target</span>
              {/* No upper limit: when the PO target date has passed, capping the picker left only past dates. A late target is flagged instead. */}
              <input className="inp" type="date" min="2020-01-01" value={c.planned_on} disabled={!editable || locked}
                title={locked ? "Locked since the PO was released. Only the owner can move it, with a reason." : undefined}
                aria-label={`${l.style} ${s.label} target`}
                onChange={(e) => set(l.id, s.key, { planned_on: e.target.value })} />
              {!released && target && c.planned_on > target && !c.done_on && (
                <small className="step-moved text-bad">After the target date {dm(target)}</small>
              )}
              {/* A greyed-out picker gave no reason on a phone, so a locked target says so and offers the way to move it. */}
              {locked && editable && !c.done_on && (
                <button type="button" className="link step-ask" aria-label={`Ask to move ${l.style} ${s.label} target`}
                  onClick={() => openHelp("ask", `Please move the ${l.style} ${s.label} target from ${dm(c.planned_on)} to: \nReason: `)}>Locked · Ask to move</button>
              )}
              {base && base.on !== c.planned_on && (
                <small className="step-moved" title={base.note || undefined}>Was {dm(base.on)}{base.note ? `: ${base.note}` : ""}</small>
              )}
            </label>
            {released && s.key === "cutting" && cutHold[l.id] && !c.done_on ? (
              // Cutting waits for the PPM: said here with the way to it, instead of a date that would be refused.
              <div className="step-f"><span>Done</span>
                <Link href={cutHold[l.id].href} className="link step-ask" title={cutHold[l.id].text}>PPM first · Record it</Link>
              </div>
            ) : released ? (
              <div className="step-f"><span>Done</span>
                <input className="inp" type="date" min="2020-01-01" value={c.done_on} max={today} disabled={!doneEditable}
                  aria-label={`${l.style} ${s.label} done`} title="The day it was finished: today or earlier"
                  onChange={(e) => set(l.id, s.key, { done_on: e.target.value })} />
                {doneEditable && needsProof({ stage: s.key, done_on: c.done_on, not_needed: c.not_needed, was: initial[key(l.id, s.key)] ?? blank }) && (
                  <label className={`step-proof ${proof[key(l.id, s.key)]?.length ? "has" : ""}`}>
                    <CameraIcon />
                    {proof[key(l.id, s.key)]?.length ? `${proof[key(l.id, s.key)].length} ${proof[key(l.id, s.key)].length === 1 ? "photo" : "photos"}` : "Add photo (needed)"}
                    <input type="file" accept="image/*" capture="environment" multiple hidden aria-label={`Photo of ${l.style} ${s.label} done`}
                      onChange={(e) => { const fs = Array.from(e.target.files ?? []).slice(0, 10); if (fs.length) setProof((p) => ({ ...p, [key(l.id, s.key)]: fs })); e.target.value = ""; }} />
                  </label>
                )}
              </div>
            ) : (
              // A greyed-out date gave no reason on a phone, so the slot says when it opens.
              <div className="step-f"><span>Done</span><b className="muted font-normal">After PO release</b></div>
            )}
          </>
        )}
        <div className="step-state">
          {c.not_needed ? "" : v?.text ?? (c.planned_on ? `By ${dm(c.planned_on)}` : "No target")}
          {!s.extra && !s.required && (
            <label className="nn">
              <input type="checkbox" checked={c.not_needed} disabled={!editable || !!c.done_on || released} aria-label={`${l.style} ${s.label} not needed`}
                onChange={(e) => set(l.id, s.key, { not_needed: e.target.checked })} />
              Not needed
            </label>
          )}
        </div>
      </li>
    );
  }

  // A style at a glance: how far it has got, what is next or late, and its final QC.
  function summary(l: StyleRow) {
    const cells = steps(l.id).map((s) => ({ s, c: get(l.id, s.key) }));
    const done = cells.filter((x) => x.c.done_on).length;
    const over = cells.filter((x) => !x.c.done_on && x.c.planned_on && x.c.planned_on < today);
    const next = cells.find((x) => !x.c.done_on);
    const last = [...cells].reverse().find((x) => x.c.done_on);
    const p = project(cells.map((x) => ({ ...x.c, stage: x.s.key })), today);
    const risk = shipRisk(p, l.detail.shipDate || dueDate);
    // Past a target while the style still makes the ship date: most likely done and not marked, so amber, as the
    // order's next step says. Red only when it really puts the ship date at risk.
    const status = over.length
      ? { text: `${over[0].s.label} ${risk.level === "risk" ? "overdue" : "needs an update,"} ${risk.level === "risk" ? plural(daysBetween(over[0].c.planned_on, today)) : `target was ${dm(over[0].c.planned_on)}`}${over.length > 1 ? `, ${over.length - 1} more late` : ""}`,
          cls: risk.level === "risk" ? "bad" : "warn" }
      : !next ? { text: "Every step done", cls: "ok" }
      : !next.c.planned_on ? { text: `Next: ${next.s.label}, no target yet`, cls: "warn" }
      : { text: `Next: ${next.s.label} by ${dm(next.c.planned_on)}`, cls: verdict(next.c, today)?.cls ?? "" };
    const segs = cells.map(({ s, c }) => {
      const v = verdict(c, today);
      // A passed target is red only when the ship date is at risk, like the status line below the bar.
      const cls = !c.done_on && v?.cls === "bad" && risk.level !== "risk" ? "warn" : v?.cls;
      return { key: s.key, label: s.label, cls: c.done_on ? "ok" : cls ?? (c.planned_on ? "plan" : ""), text: v?.text ?? (c.planned_on ? `by ${dm(c.planned_on)}` : "no target") };
    });
    const outlook = risk.level === "risk" && p ? { text: `Likely ready ${dm(p.finish)}, ${plural(risk.daysLate)} after the ship date`, cls: "bad" }
      : risk.level === "behind" && p ? { text: `${plural(p.slip)} behind plan, still ready by ${dm(p.finish)}`, cls: "muted" }
      : null;
    return { done, total: cells.length, at: last ? `${last.s.label} done` : "Not started", status, segs, next: next?.s, outlook };
  }

  const toggle = (id: string) => setShown((s) => {
    const next = new Set(s);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const allShown = lines.length > 0 && lines.every((l) => shown.has(l.id));
  const unsavedStyles = new Set(changed.map((r) => r.line_id)).size;

  return (
    <section className="panel scroll-mt-20" id="tna">
      <div className="row mb-3 !flex-nowrap">
        <h2 className="font-bold text-base">Styles and TNA</h2>
        {late > 0 && <span className="chip warn hide-phone">{late} {late === 1 ? "style needs" : "styles need"} an update</span>}
        {lines.length > 1 && (
          <button type="button" className="btn sm ml-auto shrink-0" onClick={() => setShown(new Set(allShown ? [] : lines.map((l) => l.id)))}>
            {allShown ? "Hide all steps" : "Show all steps"}
          </button>
        )}
      </div>

      {groups.map((g) => {
        const released = !!g.releasedAt;
        const dueAt = g.planRequestedAt ? planDueAt(g.planRequestedAt) : null;
        // A plan sent before the latest "ask again" answers the old request, not this one.
        const sent = g.factorySentAt && (!g.planRequestedAt || g.factorySentAt >= g.planRequestedAt) ? g.factorySentAt : "";
        const critical = !released && !sent && !!dueAt && dueAt.getTime() < Date.parse(now);
        const buffer = g.factoryId ? buffers[g.factoryId] ?? "" : "";
        const bufferOk = /^\d{1,2}$/.test(buffer) && Number(buffer) <= 90;
        const target = released || !g.factoryId ? g.target : dueDate && bufferOk ? addDays(dueDate, -Number(buffer)) : g.target;
        const gaps = missing(g, target);
        const toAsk = targetGaps(g, target);
        const fix = !released && g.lockRequestedAt ? movable(g, target) : [];
        const asked = !!(g.planRequestedAt || g.planRequestedOn);
        const status = !g.factoryId ? { text: "No factory chosen", cls: "warn" }
          : released ? { text: `Locked and released ${dayAtNear(g.releasedAt)}`, cls: "ok" }
          : !gaps.length && g.lockRequestedAt ? { text: isOwner ? "Waiting for your approval" : `Sent for approval ${dayAtNear(g.lockRequestedAt)}`, cls: isOwner ? "warn" : "info" }
          : !gaps.length && g.lockNote ? { text: "Sent back by the owner", cls: "warn" }
          : !gaps.length ? { text: isOwner ? "Plan complete, ready to approve" : "Plan complete, send the PO for approval", cls: "info" }
          : critical ? { text: `Critical: no TNA from the factory, due ${dayTimeAt(dueAt!)}`, cls: "bad" }
          : sent ? { text: g.planEnteredBy ? `Factory's TNA entered by ${g.planEnteredBy} ${dayAtNear(sent)}` : `Factory sent its TNA ${dayAtNear(sent)}`, cls: "warn" }
          : dueAt ? { text: `Waiting for the factory's TNA, due ${dayTimeAt(dueAt)}`, cls: "warn" }
          : toAsk.length ? (asked ? { text: "Plan not complete", cls: "warn" } : null)
          : { text: "Targets set, ask the factory", cls: "warn" };
        return (
          <div key={g.factoryId ?? "none"} className="fac-group" data-factory={g.factoryName}>
            <div className="fac-head">
              <div className="row">
                <h3 className="font-bold text-[14px]">{g.factoryName}</h3>
                {status && <span className={`chip ${status.cls}`}>{status.text}</span>}
                <span className="muted text-xs">{g.lines.length} {g.lines.length === 1 ? "style" : "styles"}{target && g.factoryId ? ` · target date ${dm(target)}` : ""}</span>
                {/* Before a PO is released, any of these styles can go to factories for quotes ("Shop orders"). */}
                {canEdit && open && !released && (
                  <Link href={`/factories/market/new?order=${orderId}`} className="link ml-auto text-[13px]">Get factory quotes</Link>
                )}
              </div>
              {/* The way to get this factory's PO out is always on show, whatever the order's next step says: a late
                  style at another factory once took the order's next step and left only the closed box below (SO-0018,
                  24 Dec 2026). Once sent for approval the box under the header carries it for the owner. */}
              {editable && g.factoryId && !released && !(isOwner && g.lockRequestedAt) && (
                <div className="row">
                  <SheetButton orderId={orderId} mode="start" factoryId={g.factoryId} className="btn sm primary">
                    {g.lockRequestedAt ? "See the plan sent for approval" : g.lockNote ? "Fix and send again" : isOwner ? "Start production and approve" : "Start production"}
                  </SheetButton>
                </div>
              )}
              {canEdit && g.factoryId && released && (
                <div className="row">
                  {editable && <FactoryLink factoryId={g.factoryId} name={g.factoryShort || g.factoryName} phone={g.factoryPhone} />}
                  {g.poMail === "accepted" ? <span className="chip ok">PO accepted</span> : g.poMail === "replied" ? <span className="chip warn">Factory replied</span>
                    : g.poMail === "waiting" ? <span className="chip warn">Waiting to accept</span> : null}
                  <Link href={`/orders/${orderId}/factory-po/${g.factoryId}`} className="btn sm" title="Our PO to this factory: email it to accept, or print it">Factory PO</Link>
                </div>
              )}
              {g.factoryId && released && <GoodsReadyBox orderId={orderId} notices={ready[g.factoryId] ?? []} canEdit={canEdit} />}
              {editable && g.factoryId && !released && (
                <details className="fac-tools">
                <summary>Plan by hand: targets, buffer, ask the factory</summary>
                {target && (
                  <p className="muted mt-2 text-[13px]">
                    Every target and factory date must be on or before <b className="text-foreground">{dayNear(target)}</b>
                    {dueDate && ` (PO delivery ${dayNear(dueDate)} less ${!bufferOk ? g.bufferDays ?? 0 : buffer} days buffer)`}.
                  </p>
                )}
                <div className="row mt-2">
                  <FactoryLink factoryId={g.factoryId} name={g.factoryShort || g.factoryName} phone={g.factoryPhone} />
                  <button type="button" className="btn sm" disabled={pending || !target}
                    title={!target ? "Enter the PO's ship date first" : "Fills every empty target with the standard days before the target date"}
                    onClick={() => fillTargets(g, target)}>Fill empty targets</button>
                  <button type="button" className="btn sm" disabled={pending} onClick={() => copyRequest(g)}>Copy plan request</button>
                  <Link href={`/orders/${orderId}/factory-po/${g.factoryId}`} className="btn sm" title="A draft of our PO to this factory, to print or save as a PDF">Draft PO PDF</Link>
                  <label className="row gap-1.5 text-[13px]">Buffer
                    <input className="inp w-14 !py-1" inputMode="numeric" value={buffer} aria-label={`Buffer days for ${g.factoryName}`}
                      onChange={(e) => setBuffers((b) => ({ ...b, [g.factoryId!]: wholeText(e.target.value) }))} />
                    days
                  </label>
                  <button type="button" className="btn sm" disabled={pending || !bufferOk || toAsk.length > 0 || unsaved(g)}
                    title={unsaved(g) ? "Save the dates first" : toAsk.length ? "Set every target first" : undefined}
                    onClick={() => run(`req:${g.factoryId}`, () => requestPlan(orderId, g.factoryId!, Number(buffer)),
                      `Asked ${g.factoryName} for its TNA. It has ${PLAN_HOURS} hours to send it in its factory panel.`)}>
                    {busy === `req:${g.factoryId}` ? "Saving…" : asked ? "Ask again (restart 24 hours)" : "Ask factory for plan"}
                  </button>
                  {asked && toAsk.length === 0 && gaps.length > 0 && (
                    <button type="button" className="btn sm" disabled={pending || unsaved(g)}
                      title={unsaved(g) ? "Save the dates first" : `Use when ${g.factoryName} agreed to your targets by phone or WhatsApp`}
                      onClick={() => run(`acc:${g.factoryId}`, () => acceptTargetsForFactory(orderId, g.factoryId!),
                        `Entered your targets as ${g.factoryName}'s dates. ${isOwner ? "You can approve and send the PO now." : "Check the PO, then send it for approval."}`)}>
                      {busy === `acc:${g.factoryId}` ? "Saving…" : "Factory agreed to targets"}
                    </button>
                  )}
                  {/* When the plan was sent for the lock, the owner locks from the box below instead. */}
                  {isOwner ? !g.lockRequestedAt && (
                    <button type="button" className="btn sm primary" disabled={pending || gaps.length > 0 || unsaved(g) || !hasBuyerPo}
                      title={!hasBuyerPo ? "Add the buyer's PO first" : unsaved(g) ? "Save the dates first" : gaps.length ? "The plan is not complete yet" : "Locks the targets and emails the PO to the factory"}
                      onClick={() => run(`rel:${g.factoryId}`, () => releaseFactoryPo(orderId, g.factoryId!), `Approved. The PO is emailed to ${g.factoryName} within the hour.`)}>
                      {busy === `rel:${g.factoryId}` ? "Approving…" : "Approve and send PO"}
                    </button>
                  ) : (
                    <button type="button" className="btn sm primary" disabled={pending || gaps.length > 0 || unsaved(g) || !!g.lockRequestedAt || !hasBuyerPo}
                      title={!hasBuyerPo ? "Add the buyer's PO first" : unsaved(g) ? "Save the dates first" : gaps.length ? "The plan is not complete yet" : g.lockRequestedAt ? "Already waiting for the owner" : undefined}
                      onClick={() => run(`lock:${g.factoryId}`, () => requestPoLock(orderId, g.factoryId!), "Sent for approval. The PO is emailed to the factory once it is approved.")}>
                      {busy === `lock:${g.factoryId}` ? "Sending…" : g.lockRequestedAt ? "Waiting for approval" : g.lockNote ? "Send for approval again" : "Send PO for approval"}
                    </button>
                  )}
                </div>
                </details>
              )}
            </div>
            {g.factoryId && !released && open && isOwner && g.lockRequestedAt && (
              <div className="lock-box" role="status">
                <div className="grow">
                  <b>{g.lockRequestedBy || "The orders team"} sent this PO for your approval</b> {dayAtNear(g.lockRequestedAt)}.{" "}
                  {fix.length ? <span className="text-warn">{andList([...new Set(fix.map((x) => x.s.label))])} {fix.length === 1 ? "is" : "are"} now set after {dayNear(target)}, the date the factory has to finish by. The factory&apos;s own dates are on time, so move {fix.length === 1 ? "it" : "them"} back and approve.</span>
                    : gaps.length ? <span className="text-warn">Something changed since and it can&apos;t be approved yet: see below.</span>
                    : <>Check the rates, targets and factory dates below and <Link href={`/orders/${orderId}/factory-po/${g.factoryId}`} className="link font-semibold">the PO with its photos</Link>, then approve it: the PO is emailed to the factory.</>}
                </div>
                {fix.length ? (
                  <button type="button" className="btn primary" disabled={pending || unsaved(g) || !hasBuyerPo}
                    onClick={() => run(`rel:${g.factoryId}`, () => moveLateTargets(orderId, g.factoryId!, true), `Moved to ${dayNear(target)} and approved. The PO is emailed to ${g.factoryName} within the hour.`)}>
                    {busy === `rel:${g.factoryId}` ? "Approving…" : `Move to ${dayNear(target)} and approve`}
                  </button>
                ) : !gaps.length && kycHold[g.factoryId] ? (
                  <div className="w-full stack gap-2">
                    <p className="m-0 text-[13px] text-warn">{kycHold[g.factoryId].replace(/ Fill them on the factory's page.*$/, "")} Approve to go ahead with them pending; the team keeps collecting them.</p>
                    <KycWaiver factoryId={g.factoryId} factory={g.factoryName} state={{ kind: "none" }} owner approve={{ orderId }} />
                  </div>
                ) : !gaps.length && (
                  <button type="button" className="btn primary" disabled={pending || unsaved(g) || !hasBuyerPo}
                    onClick={() => run(`rel:${g.factoryId}`, () => releaseFactoryPo(orderId, g.factoryId!), `Approved. The PO is emailed to ${g.factoryName} within the hour.`)}>
                    {busy === `rel:${g.factoryId}` ? "Approving…" : "Approve and send PO"}
                  </button>
                )}
                {sendingBack === g.factoryId ? (
                  <div className="row w-full">
                    <input className="inp min-w-[200px] flex-1" value={backNote[g.factoryId] ?? ""} maxLength={300} autoFocus aria-label="What to change"
                      placeholder="What to change, e.g. rate is high, check with the factory" onChange={(e) => setBackNote((n) => ({ ...n, [g.factoryId!]: e.target.value }))} />
                    <button type="button" className="btn danger" disabled={pending || !(backNote[g.factoryId] ?? "").trim()}
                      onClick={() => run(`back:${g.factoryId}`, () => sendBackPoLock(orderId, g.factoryId!, backNote[g.factoryId!] ?? ""), "Sent back to the team.")}>
                      {busy === `back:${g.factoryId}` ? "Sending…" : "Send back"}
                    </button>
                    <button type="button" className="btn" onClick={() => setSendingBack("")}>Cancel</button>
                  </div>
                ) : (
                  <button type="button" className="btn" disabled={pending} onClick={() => setSendingBack(g.factoryId!)}>Send back</button>
                )}
              </div>
            )}
            {g.factoryId && !released && open && !g.lockRequestedAt && g.lockNote && (
              <div className="lock-box bad" role="status">
                <div className="grow"><b>The owner sent this PO back</b> {dayAtNear(g.lockNoteAt)}: {g.lockNote}</div>
              </div>
            )}
            {!g.factoryId && <p className="muted mb-2 text-[13px]">Choose a factory for these styles in Order details below before planning them.</p>}
            {g.factoryId && target && !released && open && target < today && (
              <div className="warnbox mb-2" role="status">
                <b>The target date {dayNear(target)} has already passed.</b> Plan the real dates ahead anyway; steps after it are marked.
                {canEdit && (dueDate && dueDate >= today
                  ? <> The ship date {dayNear(dueDate)} is still ahead: lower the buffer to {daysBetween(today, dueDate)} {daysBetween(today, dueDate) === 1 ? "day" : "days"} in Plan by hand or Start production, or <a href="#ship" className="link font-semibold">move the ship date</a>.</>
                  : <> To lock the plan, <a href="#ship" className="link font-semibold">move the ship date</a> to the new delivery date agreed with the buyer.</>)}
              </div>
            )}
            {critical && (
              <p className="errbox mb-2" role="status">
                {g.factoryName} hasn&apos;t sent its TNA within {PLAN_HOURS} hours. Chase them now, or move these styles to another factory in Order details.
              </p>
            )}
            {g.factoryId && !released && asked && gaps.length > 0 && !fix.length && (
              <p className="mb-2 text-[13px] text-warn"><b>Missing before release:</b> {gaps.join("; ")}</p>
            )}
            <div className="style-list">
              {g.lines.map((l) => {
                const sm = summary(l);
                const fin = qc[key(l.id, "final_qc")];
                const isOpen = shown.has(l.id);
                const detailOpen = detailShown.has(l.id);
                const techPack = l.detail.files.some((f) => f.kind === "tech_pack");
                const sizeCount = sizeEntries(l.detail.sizes).length;
                const dirty = changed.some((r) => r.line_id === l.id);
                return (
                  <article key={l.id} id={`style-${l.id}`} className={`style-card ${sm.status.cls === "bad" ? "late" : ""}`}>
                    <div className="style-head">
                      <div className="style-photo">
                        {l.photoUrl ? (
                          <a href={l.photoUrl} target="_blank" rel="noreferrer" aria-label={`Photo of ${l.style}`}>
                            {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed links, not for the image optimiser */}
                            <img src={l.photoUrl} alt="" />
                          </a>
                        ) : editable ? (
                          // No photo yet: the empty frame itself takes one.
                          <label className={`ph add ${pending ? "pointer-events-none opacity-50" : ""}`} title={`Add a photo of ${l.style}`}>
                            {busy === `photo:${l.id}` ? <span className="text-[10px]">Uploading…</span> : <GarmentIcon plus />}
                            <input type="file" accept="image/*" className="sr-only" aria-label={`Photo for ${l.style}`}
                              onChange={(e) => { photo(l.id, e.target.files); e.target.value = ""; }} />
                          </label>
                        ) : <div className="ph" aria-label="No photo"><GarmentIcon /></div>}
                      </div>
                      <div className="style-id">
                        <b className="code text-[13.5px]">{l.style}</b>
                        <span>{[l.colour, qtyU(l.qty, l.fabricOrder ? "fabric" : null)].filter(Boolean).join(" · ")}</span>
                        <button type="button" className="link w-fit text-left text-xs" aria-expanded={detailOpen} aria-controls={`detail-${l.id}`}
                          onClick={() => setDetailShown((d) => { const n = new Set(d); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; })}>
                          {[l.detail.fabric ? (l.detail.fabric.length > 22 ? `${l.detail.fabric.slice(0, 21)}…` : l.detail.fabric) : editable ? "Add fabric" : "", sizeCount ? `${sizeCount} sizes` : editable && !l.fabricOrder ? "sizes" : "",
                            techPack ? "tech pack ✓" : editable ? "tech pack" : ""].filter(Boolean).join(" · ") || "Fabric, sizes and files"}
                          {detailOpen ? "\u00a0▴" : "\u00a0▾"}
                        </button>
                        {editable && (
                          <SplitLots orderId={orderId} lineId={l.id} style={l.style} qty={l.qty} unit={l.fabricOrder ? "m" : "pcs"} disabled={pending || changed.length > 0}
                            info={{ ...l.split, doneSteps: steps(l.id).filter((s) => get(l.id, s.key).done_on).map((s) => s.label) }} />
                        )}
                        {editable && !released ? (
                          <div className="seg seg-sm w-fit" role="group" aria-label={`What ${l.style} is`}>
                            <button type="button" aria-pressed={!l.fabricOrder} disabled={pending} onClick={() => product(l, false)}>Garment</button>
                            <button type="button" aria-pressed={l.fabricOrder} disabled={pending} onClick={() => product(l, true)}>Fabric</button>
                          </div>
                        ) : l.fabricOrder && <span className="chip w-fit">Fabric</span>}
                        {editable && l.photoUrl && (
                          <label className={`link w-fit cursor-pointer text-xs ${pending ? "pointer-events-none opacity-50" : ""}`}>
                            {busy === `photo:${l.id}` ? "Uploading…" : "Change photo"}
                            <input type="file" accept="image/*" className="sr-only" aria-label={`Photo for ${l.style}`}
                              onChange={(e) => { photo(l.id, e.target.files); e.target.value = ""; }} />
                          </label>
                        )}
                      </div>
                      <div className="style-prog">
                        <div className="stepper" aria-label={`${l.style}: ${sm.done} of ${sm.total} steps done`}>
                          {sm.segs.map((x) => <i key={x.key} className={x.cls} title={`${x.label}: ${x.text}`} />)}
                        </div>
                        <div className="style-line">
                          <span>{sm.at} · {sm.done} of {sm.total} steps</span>
                          <b className={sm.status.cls}>{sm.status.text}</b>
                        </div>
                        {sm.outlook && <p className={`style-outlook ${sm.outlook.cls}`}>{sm.outlook.text}</p>}
                        {floor[l.id] && <p className={`style-floor ${floor[l.id].cls}`}>From the floor <b>{floor[l.id].text}</b></p>}
                        {counts[l.id] && <p className="style-floor">Factory count <b className="num">{counts[l.id]}</b></p>}
                        <FactoryAskBox orderId={orderId} asks={asks[l.id] ?? []} canEdit={canEdit} />
                      </div>
                      <div className="style-side">
                        {dirty && <span className="chip warn">Unsaved</span>}
                        {/* Hidden while any style has unsaved changes: the save reloads the dates and would drop them. */}
                        {doneEditable && released && sm.next?.key === "cutting" && cutHold[l.id] && !changed.length ? (
                          <Link href={cutHold[l.id].href} className="btn sm" title={cutHold[l.id].text}>Record the PPM</Link>
                        ) : doneEditable && released && sm.next && !changed.length && (
                          // The camera opens on a phone: a step is marked done only with a photo of the work.
                          <label className={`btn sm done-btn ${pending ? "pointer-events-none opacity-50" : ""}`} title="Take a photo of the work to mark it done">
                            {busy === `done:${l.id}` ? "Saving…" : <><CameraIcon />{sm.next.label} done today</>}
                            <input type="file" accept="image/*" capture="environment" multiple hidden aria-label={`Photo of ${l.style} ${sm.next.label} done`}
                              onChange={(e) => { doneToday(l, sm.next!, Array.from(e.target.files ?? [])); e.target.value = ""; }} />
                          </label>
                        )}
                        {/* Final QC only matters once it has happened; before that it is just noise on every style. */}
                        {fin && (
                          <a href={`#qc-${l.id}`} className={`chip ${fin.result === "pass" ? "ok" : "bad"}`}>
                            Final QC {fin.result === "pass" ? "passed" : "failed"}
                          </a>
                        )}
                        <button type="button" className="btn sm" aria-expanded={isOpen} aria-controls={`steps-${l.id}`} onClick={() => toggle(l.id)}>
                          {isOpen ? "Hide steps" : "All steps"}
                        </button>
                      </div>
                    </div>
                    {detailOpen && (
                      <div id={`detail-${l.id}`}>
                        <StyleDetails orderId={orderId} companyId={companyId} lineId={l.id} style={l.style} styleQty={l.qty} detail={l.detail} editable={editable} fabricOrder={l.fabricOrder} />
                      </div>
                    )}
                    {isOpen && (
                      <div id={`steps-${l.id}`}>
                        <div className="step-head" aria-hidden><span>Step</span><span>Factory</span><span>Target</span><span>Done</span><span>Status</span></div>
                        <ul className="step-list">
                          {allSteps(l.id).filter((s) => !get(l.id, s.key).not_needed || (!s.extra && !l.fabricOrder)).map((s) => stepRow(l, s, released, target))}
                        </ul>
                        {editable && (
                          <div className="step-add">
                            <input className="inp" value={newStep[l.id] ?? ""} placeholder="Extra step, e.g. Embroidery" maxLength={60}
                              aria-label={`New step for ${l.style}`} onChange={(e) => setNewStep((n) => ({ ...n, [l.id]: e.target.value }))}
                              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addExtra(l.id); } }} />
                            <button type="button" className="btn sm" onClick={() => addExtra(l.id)}>Add step</button>
                            {COMMON_EXTRAS.some((x) => !allSteps(l.id).some((s) => s.label.toLowerCase() === x.toLowerCase())) && (
                              <div className="step-presets" role="group" aria-label={`Common extra steps for ${l.style}`}>
                                {COMMON_EXTRAS.filter((x) => !allSteps(l.id).some((s) => s.label.toLowerCase() === x.toLowerCase())).map((x) => (
                                  <button key={x} type="button" className="chip-pick" onClick={() => addExtra(l.id, x)}>+ {x}</button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
            {/* Copying targets only makes sense once the first style has some. */}
            {editable && g.lines.length > 1 && g.lines[0] && Object.entries(dates).some(([k, v]) => k.startsWith(`${g.lines[0].id}:`) && v.planned_on) && (
              <button type="button" className="btn sm mt-2 !h-auto max-w-full !whitespace-normal py-2 text-left" disabled={pending} onClick={() => copyPlan(g)}>
                Copy {g.lines[0].style}&apos;s targets to {g.factoryName}&apos;s other styles
              </button>
            )}
          </div>
        );
      })}

      {/* The save bar only appears once there is something to save (or a message from the last save). */}
      {doneEditable && (changed.length > 0 || error || notice) && (
        <div className={`savebar ${changed.length ? "dirty" : ""}`}>
          {moved.length > 0 && (
            <input className="inp min-w-[220px] flex-1" value={reason} maxLength={300} aria-label="Why the targets move"
              placeholder={`Why ${moved.length === 1 ? "this target moves" : `these ${moved.length} targets move`} (required)`}
              onChange={(e) => setReason(e.target.value)} />
          )}
          <button type="button" className="btn primary" disabled={pending || !changed.length || (moved.length > 0 && !reason.trim()) || noProof > 0}
            title={moved.length > 0 && !reason.trim() ? "Say why the released targets move" : noProof ? "Add a photo for each step marked done" : undefined}
            onClick={() => run("save", async () => {
              // The photos of each step marked done go up first, into the style's own folder.
              const rows = await Promise.all(changed.map(async (r) => needsProof(r)
                ? { ...r, photos: await uploadPhotos(proofFolder(companyId, orderId, r.line_id), proof[key(r.line_id, r.stage)] ?? []) } : r));
              const res = await saveLineStages(orderId, moved.length ? rows.map((r) => ({ ...r, target_note: reason.trim() })) : rows);
              if (!res.error) setProof({});
              return res;
            }, "Saved")}>
            {busy === "save" ? "Saving…" : "Save TNA dates"}
          </button>
          {noProof > 0 && <span className="text-[13px] font-semibold text-warn">Add a photo for {noProof === 1 ? "the step" : `each of the ${noProof} steps`} marked done</span>}
          {changed.length > 0 && <span className="text-[13px] font-semibold text-warn">Unsaved changes on {unsavedStyles} {unsavedStyles === 1 ? "style" : "styles"}</span>}
          {error && <ErrorFix error={error} orderId={orderId} factoryId={errAt.split(":")[1] || undefined} />}
          {notice && !error && <span className="text-[13px] font-semibold text-ok">{notice}</span>}
        </div>
      )}
      {!doneEditable && error && <ErrorFix error={error} orderId={orderId} factoryId={errAt.split(":")[1] || undefined} className="mt-3 text-[13px] font-semibold text-bad" />}
      {!doneEditable && notice && !error && <p className="mt-3 text-[13px] font-semibold text-ok">{notice}</p>}
      <details className="howto mt-4">
        <summary>How planning works</summary>
        <p>
          First set your target date for every step of each style (add extra steps if a style needs them), then ask the factory.
          The factory gives its own date for each step in its panel; if it agrees to your targets by phone or WhatsApp instead, press
          &quot;Factory agreed to targets&quot;. Once every factory date is in and none is later than its target, send the plan for the
          owner&apos;s lock. The owner checks it and locks it, which releases the PO to the factory, or sends it back saying what to change.
          After the lock the targets are locked: only the owner can move one, with a reason, and the step shows where it started. The orders team
          and Quality enter done dates. A late step pushes back the steps after it, so a style shows when it will likely be ready and whether
          that misses the ship date. Quality&apos;s latest result shows next to each step it checks. &quot;Fill empty targets&quot; works every
          empty target back from the target date with the usual days per step.
        </p>
      </details>
    </section>
  );
}

function CameraIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden>
      <path d="M2 5.5h2.5L6 3.5h4l1.5 2H14v7.5H2z" /><circle cx="8" cy="9" r="2.3" />
    </svg>
  );
}

// A simple garment outline for a style with no photo yet.
function GarmentIcon({ plus }: { plus?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden>
      <path d="M8.5 3.5 4 6l1.8 4 1.7-.8V20.5h9V9.2l1.7.8L20 6l-4.5-2.5c-.5 1.4-1.9 2.3-3.5 2.3s-3-.9-3.5-2.3Z" />
      {plus && <path d="M12 11v5M9.5 13.5h5" />}
    </svg>
  );
}
