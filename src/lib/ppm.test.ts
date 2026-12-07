// node --experimental-strip-types --test src/lib/ppm.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { actionsFromPoints, blankPoints, cutHold, orderPpm, ppmFileName, ppmProblem, ppmState, ppmStates, ppmTarget, type Meeting, type PpmData, type PpmPoint, type Step } from "./ppm.ts";

const today = "2026-12-07";
const plan = (o: Record<string, [string | null, string | null]>): Step[] =>
  Object.entries(o).map(([stage, [planned_on, done_on]]) => ({ stage, planned_on, done_on }));
const ready = plan({ pp_sample: ["2026-12-05", "2026-12-06"], cutting: ["2026-12-12", null], stitching: ["2026-12-20", null] });
const meeting = (outcome: string, open: number, held_on = "2026-12-07"): Meeting => ({ id: "m", ref_no: "SG-PPM-2026-0001", held_on, outcome, open });

test("a style's PPM falls due once its PP sample is approved", () => {
  assert.equal(ppmState({ product: "garment", steps: ready, meetings: [], waived: false }).state, "due");
  const before = plan({ pp_sample: ["2026-12-09", null], cutting: ["2026-12-12", null] });
  assert.equal(ppmState({ product: "garment", steps: before, meetings: [], waived: false }).state, "ahead");
  // No PP sample on the plan: due straight away.
  assert.equal(ppmState({ product: "garment", steps: plan({ cutting: ["2026-12-12", null] }), meetings: [], waived: false }).state, "due");
});

test("no PPM is asked for fabric, waived styles, or styles past cutting", () => {
  assert.equal(ppmState({ product: "fabric", steps: ready, meetings: [], waived: false }).state, "none");
  assert.equal(ppmState({ product: "garment", steps: ready, meetings: [], waived: true }).state, "none");
  const cut = plan({ pp_sample: ["2026-12-05", "2026-12-06"], cutting: ["2026-12-12", "2026-12-07"] });
  assert.equal(ppmState({ product: "garment", steps: cut, meetings: [], waived: false }).state, "none");
  const stitched = plan({ cutting: ["2026-12-12", null], stitching: ["2026-12-20", "2026-12-07"] });
  assert.equal(ppmState({ product: "garment", steps: stitched, meetings: [], waived: false }).state, "none");
  const noCut = [{ stage: "cutting", planned_on: null, done_on: null, not_needed: true }];
  assert.equal(ppmState({ product: "garment", steps: noCut, meetings: [], waived: false }).state, "none");
});

test("a held PPM clears cutting, or holds it until its actions are done", () => {
  const s = (m: Meeting[]) => ppmState({ product: "garment", steps: ready, meetings: m, waived: false });
  assert.equal(s([meeting("go", 0)]).state, "clear");
  assert.equal(s([meeting("hold", 2)]).state, "actions");
  assert.equal(s([meeting("hold", 0)]).state, "clear");
  // A second meeting that cleared it wins over the first's open actions.
  assert.equal(s([meeting("hold", 2, "2026-12-01"), { ...meeting("go", 0), id: "m2" }]).state, "clear");
  // A taken-back PPM counts for nothing.
  assert.equal(s([{ ...meeting("go", 0), cancelled_at: "2026-12-07T10:00:00Z" }]).state, "due");
});

test("the hold sentence matches the database's words, so the fix link finds it", () => {
  const due = ppmState({ product: "garment", steps: ready, meetings: [], waived: false });
  assert.equal(cutHold("AV-142", due), "Record the PPM for AV-142 first: cutting is marked done only after the pre-production meeting with the factory.");
  const acts = ppmState({ product: "garment", steps: ready, meetings: [meeting("hold", 1)], waived: false });
  assert.equal(cutHold("AV-142", acts), "Cutting for AV-142 waits on 1 action agreed at its PPM (SG-PPM-2026-0001). Tick it done first.");
  assert.equal(cutHold("AV-142", ppmState({ product: "garment", steps: ready, meetings: [meeting("go", 0)], waived: false })), null);
});

test("the PPM is held two days before cutting, never before the PP sample", () => {
  assert.equal(ppmTarget(ready), "2026-12-10");
  assert.equal(ppmTarget(plan({ pp_sample: ["2026-12-11", null], cutting: ["2026-12-12", null] })), "2026-12-11");
  assert.equal(ppmTarget(plan({ pp_sample: ["2026-12-14", null], cutting: ["2026-12-12", null] })), "2026-12-12");
  assert.equal(ppmTarget(plan({ pp_sample: ["2026-12-05", null] })), null);
});

const form = (p: Partial<PpmData> = {}): PpmData => ({
  refNo: "SG-PPM-2026-0001", heldOn: today, place: "factory", ourPeople: "Vidhi", factoryPeople: "Ramesh", outcome: "go",
  orderNo: "SO-0026", buyer: "BYR-FL", factory: "Kkora", styles: ["AV-142"],
  points: blankPoints().map((x) => ({ ...x, status: "ok" as const })), actions: [], notes: "", ...p,
});

test("the form says the one thing still missing", () => {
  assert.equal(ppmProblem(form(), today), null);
  assert.equal(ppmProblem(form({ styles: [] }), today), "Pick the styles the meeting covered.");
  assert.equal(ppmProblem(form({ heldOn: "2026-12-08" }), today), "The meeting date can't be in the future.");
  assert.equal(ppmProblem(form({ factoryPeople: " " }), today), "Say who came from the factory.");
  assert.equal(ppmProblem(form({ points: blankPoints() }), today), "Answer every point on the checklist: 15 are left.");
  const pts = blankPoints().map((x, i) => ({ ...x, status: i === 3 ? "action" as const : "ok" as const }));
  assert.equal(ppmProblem(form({ points: pts }), today), `Say what needs doing on ${pts[3].label}.`);
  assert.equal(ppmProblem(form({ outcome: "hold" }), today), "Cutting waits for the actions, so add at least one action.");
  assert.equal(ppmProblem(form({ actions: [{ point: null, what: "Dye buttons", who: "factory", due_on: "2026-12-06" }] }), today),
    "Give \"Dye buttons\" a date on or after the meeting.");
});

test("each point marked Needs action becomes an action, keeping what was typed", () => {
  const pts: PpmPoint[] = blankPoints().map((x) => ({ ...x, status: "ok" as const }));
  pts[0] = { ...pts[0], status: "action", note: "Shorten sleeve 1 cm" };
  const first = actionsFromPoints(pts, [{ point: null, what: "Send trims card", who: "sourcingo", due_on: "2026-12-09" }], "2026-12-08");
  assert.deepEqual(first, [
    { point: pts[0].key, what: "Shorten sleeve 1 cm", who: "factory", due_on: "2026-12-08" },
    { point: null, what: "Send trims card", who: "sourcingo", due_on: "2026-12-09" },
  ]);
  const edited = [{ ...first[0], what: "Sleeve -1 cm on pattern", who: "sourcingo" as const }, first[1]];
  assert.deepEqual(actionsFromPoints(pts, edited, "2026-12-08"), edited);
  pts[0] = { ...pts[0], status: "ok" };
  assert.deepEqual(actionsFromPoints(pts, edited, "2026-12-08"), [first[1]]);
});

test("an order's PPM lists the styles due and waiting by name", () => {
  const steps = [...ready.map((s) => ({ ...s, line_id: "a" })), ...ready.map((s) => ({ ...s, line_id: "b" })), ...ready.map((s) => ({ ...s, line_id: "c" }))];
  const states = ppmStates([{ id: "a", product: "garment" }, { id: "b", product: "garment" }, { id: "c", product: "fabric" }], steps, {
    meetings: [{ id: "m", order_id: "o", factory_id: "f", ref_no: "SG-PPM-2026-0001", held_on: today, outcome: "hold", cancelled_at: null }],
    lines: [{ meeting_id: "m", line_id: "b" }], actions: [{ id: "x", meeting_id: "m", done_on: null }], waived: new Set(),
  });
  assert.deepEqual(orderPpm("o", [{ id: "a", style: "AV-1" }, { id: "b", style: "AV-2" }, { id: "c", style: "FAB" }], states),
    { due: ["AV-1"], actions: ["AV-2"], href: "/orders/o/ppm" });
});

test("the minutes file is named by its number and style", () => {
  assert.equal(ppmFileName("SG-PPM-2026-0001", ["AV-142"]), "SG-PPM-2026-0001 AV-142 PPM minutes.pdf");
  assert.equal(ppmFileName("SG-PPM-2026-0001", ["A/1", "B"]), "SG-PPM-2026-0001 2 styles PPM minutes.pdf");
});
