// node --experimental-strip-types --test src/lib/journey.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { areaOf, journey, shipClock, type JourneyInput } from "./journey.ts";

const today = "2026-10-24";
const steps = (done: number, planned = "2026-11-10") =>
  ["greige", "fit_sample", "fabric", "printing", "strike_off", "pp_sample", "size_set", "cutting", "stitching", "inline", "midline", "finishing", "packed", "final_qc", "ex_factory"]
    .map((stage, i) => ({ stage, planned, done: i < done ? "2026-10-01" : null }));
const base: JourneyInput = {
  status: "open", role: "merchandiser", lines: [{ factoryId: "f1", hasRate: true }], groups: [{ factoryId: "f1", released: true, lockRequested: false }],
  hasBuyerPo: true, steps: steps(3), packedAll: false, finalPassed: false, samplesToAct: 0, pendingUpdates: 0,
  dispatch: { count: 0, uninvoiced: 0, unshipped: 0, billedAll: false }, today,
};
const j = (p: Partial<JourneyInput>) => journey({ ...base, ...p });

test("a new order with no factory starts production", () => {
  const r = j({ lines: [{ factoryId: null, hasRate: false }], groups: [{ factoryId: null, released: false, lockRequested: false }], steps: [] });
  assert.equal(r.stage, "factory");
  assert.equal(r.next.action.kind, "start");
});
test("the buyer's PO comes before the plan", () => {
  const r = j({ groups: [{ factoryId: "f1", released: false, lockRequested: false }], hasBuyerPo: false });
  assert.equal(r.stage, "plan");
  assert.equal(r.next.action.kind, "po");
});
test("Quality never sees a rate gap or the PO step as its job", () => {
  const r = j({ role: "quality", lines: [{ factoryId: "f1", hasRate: false }], groups: [{ factoryId: "f1", released: false, lockRequested: false }], hasBuyerPo: null });
  assert.equal(r.next.action.kind, "none");
});
test("the owner approves; others wait on the owner", () => {
  const g = [{ factoryId: "f1", released: false, lockRequested: true }];
  assert.equal(j({ groups: g, role: "owner" }).next.label, "Check and approve");
  assert.equal(j({ groups: g }).next.action.kind, "none");
  assert.equal(j({ groups: g }).stage, "approve");
});
test("a PO sent for approval that can't be approved says why and links the fix, never a bare wait (SO-0025, 7 Dec 2026)", () => {
  const why = "The factory's details are not complete yet. Missing: Address, Contact person. Fill them on the factory's page, or send the factory its link to fill them.";
  const g = [{ factoryId: "f1", released: false, lockRequested: true, blocker: why, fix: { href: "/factories/f1#details", label: "Add the factory's details" } }];
  const team = j({ groups: g });
  assert.equal(team.stage, "approve");
  assert.equal(team.next.title, "The owner can't approve this PO yet");
  assert.equal(team.next.detail, why);
  assert.deepEqual(team.next.action, { kind: "link", href: "/factories/f1#details" });
  // The owner can approve with the papers pending (24 Dec 2026): offered straight away, with what is missing.
  const owner = j({ groups: g, role: "owner" });
  assert.equal(owner.next.title, "Approve the factory PO, papers pending?");
  assert.match(owner.next.detail, /^The factory's details are not complete yet\. Missing: Address, Contact person\. Approve to go ahead/);
  assert.deepEqual(owner.next.action, { kind: "start", factoryId: "f1" });
  // Any other blocker still sends the owner to its fix.
  const audit = "The factory's audit was not approved. Audit it again before any PO.";
  const o2 = j({ groups: [{ ...g[0], blocker: audit, fix: { href: "/factories/f1#audit", label: "Open the audit" } }], role: "owner" });
  assert.equal(o2.next.title, "Can't approve the factory PO yet");
  assert.equal(o2.next.label, "Open the audit");
  // Quality still just waits.
  assert.equal(j({ groups: g, role: "quality", hasBuyerPo: null }).next.action.kind, "none");
});
test("a factory that isn't ready for POs is named before the plan, not at the end of the sheet", () => {
  const why = "The factory's audit was not approved. Audit it again before any PO.";
  const r = j({ groups: [{ factoryId: "f1", released: false, lockRequested: false, blocker: why }] });
  assert.equal(r.next.action.kind, "start");
  assert.match(r.next.detail, /can't go for approval yet\. The factory's audit was not approved/);
  // Missing details don't hold it back any more: the PO goes to the owner, who decides (24 Dec 2026).
  const kyc = j({ groups: [{ factoryId: "f1", released: false, lockRequested: false, blocker: "The factory's details are not complete yet. Missing: PAN card." }] });
  assert.doesNotMatch(kyc.next.detail, /can't go for approval/);
  // A photo or email blocker is dealt with in the sheet itself.
  const photo = j({ groups: [{ factoryId: "f1", released: false, lockRequested: false, blocker: "Add the style photo first: A. The factory works from the picture." }] });
  assert.doesNotMatch(photo.next.detail, /photo/);
});
test("late steps make the production step red", () => {
  const r = j({ steps: steps(3, "2026-10-10") });
  assert.equal(r.stage, "make");
  assert.equal(r.next.tone, "bad");
  assert.equal(r.overdue, 12);
});
test("steps past target with the ship date still safe ask for an update in amber, not red", () => {
  const r = j({ steps: steps(3, "2026-10-20"), riskDays: 0 });
  assert.equal(r.next.tone, "warn");
  assert.equal(r.next.title, "12 steps need an update");
  assert.equal(r.next.action.kind, "update");
  const risky = j({ steps: steps(3, "2026-10-20"), riskDays: 4 });
  assert.equal(risky.next.tone, "bad");
  assert.match(risky.next.detail, /about 4 days late/);
});
test("factory updates and samples come first while making", () => {
  assert.equal(j({ pendingUpdates: 2 }).next.action.kind, "review");
  assert.equal(j({ samplesToAct: 1 }).next.action.kind, "samples");
});
test("once a part has shipped, the next step is the rest or close short, not production", () => {
  const r = j({ steps: steps(10, "2026-10-01"), dispatch: { count: 2, uninvoiced: 0, unshipped: 0, billedAll: false } });
  assert.equal(r.stage, "ship");
  assert.equal(r.next.title, "Ship the rest, or close short");
  assert.equal(r.next.action.kind, "dispatch");
  assert.equal(j({ dispatch: { count: 1, uninvoiced: 1, unshipped: 1, billedAll: false } }).stage, "make");
});
test("packed goes to final QC, then dispatch in order", () => {
  assert.equal(j({ packedAll: true }).stage, "qc");
  assert.equal(j({ packedAll: true, finalPassed: true }).next.title, "Record the factory's bill");
  assert.equal(j({ packedAll: true, finalPassed: true, dispatch: { count: 1, uninvoiced: 1, unshipped: 1, billedAll: false } }).next.title, "Add our invoice");
  assert.equal(j({ packedAll: true, finalPassed: true, dispatch: { count: 1, uninvoiced: 0, unshipped: 1, billedAll: true } }).next.title, "Add transport and send it");
  assert.equal(j({ packedAll: true, finalPassed: true, dispatch: { count: 1, uninvoiced: 0, unshipped: 0, billedAll: true } }).next.action.kind, "ship");
});
test("shipped orders are done", () => {
  assert.equal(j({ status: "shipped" }).stage, "done");
});

test("the ship clock counts days the way people say them", () => {
  assert.deepEqual(shipClock("2026-11-03", today, "open"), { n: "10", unit: "days to ship", tone: "calm" });
  assert.equal(shipClock("2026-10-29", today, "open").tone, "warn");
  assert.equal(shipClock(today, today, "open").unit, "Ships today");
  assert.deepEqual(shipClock("2026-10-23", today, "open"), { n: "1", unit: "day late", tone: "bad" });
  assert.equal(shipClock("2026-10-01", today, "shipped").unit, "Shipped");
  assert.equal(shipClock(null, today, "open").unit, "No ship date");
});
test("each stage opens the part of the order its work is in", () => {
  assert.equal(areaOf("factory", true), "details");
  assert.equal(areaOf("make", false), "tna");
  assert.equal(areaOf("ship", true), "dispatch");
  assert.equal(areaOf("ship", false), "qc");
});
test("an order past its ship date asks the orders team for a new date first", () => {
  const r = j({ due: "2026-09-10" });
  assert.equal(r.stage, "make");
  assert.equal(r.next.action.kind, "date");
  assert.equal(r.next.title, "44 days past the ship date");
  assert.equal(r.next.tone, "bad");
  assert.equal(j({ due: "2026-10-23" }).next.title, "1 day past the ship date");
  // A very old order says which year it was due, so it can't read as last month.
  assert.match(r.next.detail, /It was due 10 Sep\. /);
  assert.match(j({ due: "2025-09-10" }).next.detail, /It was due 10 Sep 2025\. /);
});
test("a ship date today or ahead, Quality, and packed orders keep their usual next step", () => {
  assert.equal(j({ due: today }).next.action.kind, "update");
  assert.equal(j({ due: "2026-09-10", role: "quality" }).next.action.kind, "visit");
  assert.equal(j({ due: "2026-09-10", packedAll: true }).next.action.kind, "qc");
  assert.equal(j({ due: "2026-09-10", status: "shipped" }).next.action.kind, "none");
});
test("Quality posts production from the floor, and confirms the factory's own updates", () => {
  const r = j({ role: "quality", steps: steps(3, "2026-10-10") });
  assert.equal(r.stage, "make");
  assert.equal(r.next.action.kind, "visit");
  assert.equal(r.next.label, "Post update");
  assert.equal(r.next.tone, "bad");
  assert.equal(j({ role: "quality", steps: steps(3, "2026-10-10"), riskDays: 0 }).next.tone, "warn");
  assert.equal(j({ role: "quality" }).next.title, "Next: Printing / dyeing by 10 Nov");
  assert.equal(j({ role: "quality", pendingUpdates: 2 }).next.action.kind, "review");
  assert.equal(j({ pendingUpdates: 2 }).next.action.kind, "review");
});

test("goods all sent without a final QC: Quality records it, the team waits, the owner may close", () => {
  const sent = { dispatch: { count: 1, uninvoiced: 0, unshipped: 0, billedAll: true }, steps: steps(3, "2026-10-10"), due: "2026-10-20" };
  const team = j(sent);
  assert.equal(team.stage, "ship");
  assert.equal(team.next.action.kind, "none");
  assert.equal(team.next.who, "Quality");
  assert.equal(j({ ...sent, role: "owner" }).next.action.kind, "ship");
  // Quality doesn't see Dispatch; the pieces shipped tell it the goods went.
  const q = j({ ...sent, role: "quality", dispatch: null, shipped: { any: true, all: true } });
  assert.equal(q.next.action.kind, "qc");
  assert.equal(q.stage, "ship");
});
test("goods all sent with the final QC passed: Mark shipped stays as the fallback", () => {
  const r = j({ dispatch: { count: 1, uninvoiced: 0, unshipped: 0, billedAll: true }, finalPassed: true });
  assert.equal(r.next.action.kind, "ship");
});
test("an open order whose every piece went out is not late on the clock", () => {
  assert.deepEqual(shipClock("2026-10-01", today, "open", true), { n: "✓", unit: "Sent", tone: "ok" });
  assert.equal(shipClock("2026-10-01", today, "open", false).tone, "bad");
});
test("without Buyer details, Dispatch (our invoice to the buyer) waits on someone who has them", () => {
  const r = j({ packedAll: true, finalPassed: true, buyerDetails: false, dispatch: null });
  assert.equal(r.stage, "ship");
  assert.equal(r.next.action.kind, "none");
  assert.equal(areaOf("ship", true, false), "qc");
  assert.equal(areaOf("factory", true, false), "details");
});

test("an approved PP sample asks for the PPM before cutting; a factory never sees it as its step (7 Dec 2026)", () => {
  const ppm = { due: ["AV-142"], actions: [], href: "/orders/o/ppm" };
  const r = j({ steps: steps(7), ppm });
  assert.equal(r.stage, "make");
  assert.equal(r.next.title, "Hold the PPM for AV-142 before cutting");
  assert.deepEqual(r.next.action, { kind: "link", href: "/orders/o/ppm" });
  assert.equal(r.next.label, "Record the PPM");
  assert.equal(r.next.tone, "warn");
  assert.equal(j({ steps: steps(7), ppm, role: "quality" }).next.label, "Record the PPM");
  const acts = j({ steps: steps(7), ppm: { due: [], actions: ["AV-142", "AV-143"], href: "/orders/o/ppm" } });
  assert.equal(acts.next.title, "Finish the PPM actions for 2 styles");
  assert.equal(acts.next.label, "Open the actions");
  // Nothing due: the usual production step.
  assert.notEqual(j({ steps: steps(7), ppm: { due: [], actions: [], href: "/orders/o/ppm" } }).next.label, "Record the PPM");
  // Samples from the factory still come first.
  assert.equal(j({ steps: steps(7), ppm, samplesToAct: 1 }).next.action.kind, "samples");
});
