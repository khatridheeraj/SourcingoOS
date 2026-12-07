import { test } from "node:test";
import assert from "node:assert/strict";
import { endsSoon, waiverState, waiverWhen, type Waiver } from "./factory-waiver.ts";

const w = (x: Partial<Waiver>): Waiver => ({
  id: "w1", factory_id: "f1", reason: "Buyer ships Friday", until_on: "2026-12-21", missing: ["PAN card"],
  granted_by: "u1", granted_at: "2026-12-07T12:00:00Z", ended_at: null, ended_how: null, ...x,
});

test("15 days from today: today counts, the 15th day is the last", () => {
  const s = waiverState([w({})], "f1", "2026-12-07");
  assert.equal(s.kind, "active");
  assert.equal(s.kind === "active" && s.daysLeft, 15);
  assert.equal(waiverWhen(s), "until 21 Dec 2026 · 15 days left");
  assert.equal(endsSoon(s), false);
});

test("the last day, then ran out, then forgotten after a week", () => {
  const last = waiverState([w({})], "f1", "2026-12-21");
  assert.equal(last.kind === "active" && last.daysLeft, 1);
  assert.match(waiverWhen(last), /^last day today/);
  assert.equal(endsSoon(last), true);
  assert.equal(waiverState([w({})], "f1", "2026-12-22").kind, "ran_out");
  assert.equal(waiverState([w({})], "f1", "2026-12-29").kind, "none");
});

test("until the papers are in never runs out; taken back or another factory is none", () => {
  const s = waiverState([w({ until_on: null })], "f1", "2027-06-01");
  assert.equal(s.kind === "active" && s.daysLeft, null);
  assert.equal(waiverWhen(s), "until the papers are in");
  assert.equal(waiverState([w({ ended_at: "2026-12-08T00:00:00Z", ended_how: "taken_back" })], "f1", "2026-12-09").kind, "none");
  assert.equal(waiverState([w({})], "f2", "2026-12-09").kind, "none");
});
