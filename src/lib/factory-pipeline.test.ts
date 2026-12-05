import assert from "node:assert/strict";
import { test } from "node:test";
import { pipelineStage, reaudit, reauditDue, type PipeAudit, type PipeFacts } from "./factory-pipeline.ts";

const today = "2026-12-10";
const base: PipeFacts = {
  createdAt: "2026-12-01T05:00:00Z", formDone: false, formAt: null, visitOn: null, visitBookedAt: null, visitAskedAt: null,
  audit: null, lastApprovedOn: null, missing: ["GST certificate", "Signed vendor agreement"], agreementAt: null,
};
const audit = (o: Partial<PipeAudit> = {}): PipeAudit => ({
  id: "a1", refNo: "SG-FAR-2026-0001", auditOn: "2026-12-05", createdAt: "2026-12-05T08:00:00Z", decision: null, decidedAt: null,
  recommendation: "approved", criticalNos: 0, trialCap: null, ...o,
});

test("a new factory starts at its form, counted from the day it was added", () => {
  const p = pipelineStage(base, today);
  assert.equal(p.stage, "form");
  assert.equal(p.days, 9);
});

test("form done: audit to book; booked: audit booked", () => {
  assert.equal(pipelineStage({ ...base, formDone: true, formAt: "2026-12-03T05:00:00Z" }, today).stage, "book");
  assert.equal(pipelineStage({ ...base, formDone: true, formAt: "2026-12-03T05:00:00Z" }, today).days, 7);
  const asked = pipelineStage({ ...base, formDone: true, visitAskedAt: "2026-12-06T05:00:00Z" }, today);
  assert.deepEqual([asked.stage, asked.days], ["book", 4]);
  const booked = pipelineStage({ ...base, formDone: true, visitOn: "2026-12-12", visitBookedAt: "2026-12-08T05:00:00Z" }, today);
  assert.deepEqual([booked.stage, booked.days], ["booked", 2]);
  assert.match(booked.note, /12 Dec/);
  assert.match(pipelineStage({ ...base, visitOn: "2026-12-09", visitBookedAt: "2026-12-08T05:00:00Z" }, today).note, /write the audit/);
});

test("an audit waits on the owner until decided, whatever the form says", () => {
  const p = pipelineStage({ ...base, audit: audit({ recommendation: "not_approved", criticalNos: 1 }) }, today);
  assert.deepEqual([p.stage, p.days], ["owner", 5]);
  assert.match(p.note, /No PO until the owner decides/);
});

test("approved: agreement, then papers, then ready", () => {
  const ok = audit({ decision: "approved", decidedAt: "2026-12-07T10:00:00Z" });
  assert.equal(pipelineStage({ ...base, audit: ok }, today).stage, "agreement");
  assert.equal(pipelineStage({ ...base, audit: ok }, today).days, 3);
  const papers = pipelineStage({ ...base, audit: ok, missing: ["GST certificate"], agreementAt: "2026-12-09T10:00:00Z" }, today);
  assert.deepEqual([papers.stage, papers.days], ["papers", 1]);
  assert.match(papers.note, /GST certificate/);
  const ready = pipelineStage({ ...base, audit: audit({ decision: "conditional", decidedAt: "2026-12-07T10:00:00Z", trialCap: 2000 }), missing: [], agreementAt: "2026-12-08T10:00:00Z" }, today);
  assert.equal(ready.stage, "ready");
  assert.match(ready.note, /2,000 pcs/);
});

test("not approved goes back to audit to book, unless a new visit is booked after it", () => {
  const no = audit({ decision: "not_approved", decidedAt: "2026-12-06T10:00:00Z" });
  const p = pipelineStage({ ...base, formDone: true, audit: no }, today);
  assert.deepEqual([p.stage, p.days], ["book", 4]);
  assert.match(p.note, /not approved/);
  // A visit booked before the audit was the one already done.
  assert.equal(pipelineStage({ ...base, audit: no, visitOn: "2026-12-05", visitBookedAt: "2026-12-02T10:00:00Z" }, today).stage, "book");
  assert.equal(pipelineStage({ ...base, audit: no, visitOn: "2026-12-20", visitBookedAt: "2026-12-09T10:00:00Z" }, today).stage, "booked");
});

test("re-audit a year after the last approved audit, shown from 60 days before", () => {
  assert.equal(reauditDue("2025-12-20"), "2026-12-20");
  assert.equal(reauditDue("2024-02-29"), "2025-03-01");
  assert.deepEqual(reaudit("2025-12-20", today), { due: "2026-12-20", days: 10 });
  assert.deepEqual(reaudit("2025-11-30", today), { due: "2026-11-30", days: -10 });
  assert.equal(reaudit("2026-06-01", today), null);
  assert.equal(reaudit(null, today), null);
});
