import assert from "node:assert/strict";
import { test } from "node:test";
import { aqlPlan, aqlResult, blankChecklist, fabricCheck, inspectionProblem, intIn, lotOf, measureNum, measureOut, numIn, suggestedVerdict, type InspectionData } from "./inspection.ts";

test("AQL plans follow ISO 2859-1 level II, arrows included", () => {
  assert.deepEqual(aqlPlan(940, "2.5"), { letter: "J", sample: 80, accept: 5, reject: 6 });
  assert.deepEqual(aqlPlan(940, "4.0"), { letter: "J", sample: 80, accept: 7, reject: 8 });
  assert.deepEqual(aqlPlan(3000, "2.5"), { letter: "K", sample: 125, accept: 7, reject: 8 });
  assert.deepEqual(aqlPlan(100, "2.5"), { letter: "F", sample: 20, accept: 1, reject: 2 });
  // Arrow up: AQL 4.0 at code C uses B's plan.
  assert.deepEqual(aqlPlan(20, "4.0"), { letter: "B", sample: 3, accept: 0, reject: 1 });
  // Arrow down: AQL 2.5 at code A goes to C, but never more pieces than the lot.
  assert.deepEqual(aqlPlan(4, "2.5"), { letter: "C", sample: 4, accept: 0, reject: 1 });
  // AQL 1.0 at F: up to E (13, accept 0); at G: down to H (50, accept 1).
  assert.deepEqual(aqlPlan(120, "1.0"), { letter: "E", sample: 13, accept: 0, reject: 1 });
  assert.deepEqual(aqlPlan(200, "1.0"), { letter: "H", sample: 50, accept: 1, reject: 2 });
  assert.equal(aqlPlan(1, "2.5"), null);
});

test("AQL result: critical never allowed, major and minor against their own numbers", () => {
  const ok = aqlResult(940, 80, [{ defect: "Stain", critical: 0, major: 5, minor: 7 }]);
  assert.equal(ok?.pass, true);
  assert.equal(ok?.sample, 80);
  const crit = aqlResult(940, 80, [{ defect: "Needle", critical: 1, major: 0, minor: 0 }]);
  assert.equal(crit?.pass, false);
  assert.match(crit!.why, /critical/);
  const major = aqlResult(940, 50, [{ defect: "Open seam", critical: 0, major: 6, minor: 0 }]);
  assert.equal(major?.pass, false);
  assert.equal(major?.short, true);
});

test("Numbers are read the way people type them", () => {
  assert.equal(numIn("1,200 pcs"), 1200);
  assert.equal(numIn("1.35 m"), 1.35);
  assert.equal(numIn(""), null);
  assert.ok(Number.isNaN(numIn("abc")));
  assert.ok(Number.isNaN(intIn("9.5")));
  assert.equal(lotOf({ packedQty: "", poQty: "1000" }), 1000);
  assert.equal(lotOf({ packedQty: "940", poQty: "1000" }), 940);
});

test("Fabric check and measurements", () => {
  assert.deepEqual(fabricCheck(1350, 1.35, 1000), { pieces: 1000, short: 0, text: "Fabric makes about 1000 pcs, enough for the PO." });
  assert.equal(fabricCheck(1300, 1.35, 1000)?.short, 38);
  assert.equal(measureNum("24 1/2"), 24.5);
  assert.equal(measureNum("1/2\""), 0.5);
  assert.deepEqual(measureOut({ point: "Chest", spec: "20", tol: "1/2", readings: ["20 1/2", "21", "x"] }), [false, true, false]);
});

const base = (): InspectionData => ({
  refNo: "SG-QIR-2026-0001", date: "2026-12-01", kind: "final", factory: "F", buyer: "B", orderNo: "SO-1", poNo: "P1", style: "S", colour: "",
  poQty: "1000", fabricIssued: "", fabricAvg: "", cutQty: "", packedQty: "940", inspectedQty: "80", aql: { major: "2.5", minor: "4.0" },
  defects: [], checklist: blankChecklist(), measurements: [], comments: "", verdict: "pass", inspector: "Q", factoryRep: "",
});

test("Suggested result and what blocks saving", () => {
  assert.equal(suggestedVerdict(base())?.verdict, "pass");
  assert.equal(suggestedVerdict({ ...base(), defects: [{ defect: "Stain", critical: 0, major: 9, minor: 0 }] })?.verdict, "fail");
  const cl = blankChecklist().map((c) => (c.key === "spi" ? { ...c, status: "not_ok" as const } : c));
  assert.equal(suggestedVerdict({ ...base(), checklist: cl })?.verdict, "recheck");
  assert.equal(inspectionProblem(base()), "");
  assert.match(inspectionProblem({ ...base(), inspectedQty: "" }), /How many pieces/);
  assert.match(inspectionProblem({ ...base(), inspectedQty: "1000" }), /only 940 are packed/);
  assert.match(inspectionProblem({ ...base(), defects: [{ defect: "Stain", critical: 0, major: 1, minor: 0 }, { defect: "stain", critical: 0, major: 0, minor: 1 }] }), /already on the list/);
  assert.match(inspectionProblem({ ...base(), defects: [{ defect: "Stain", critical: 0, major: 81, minor: 0 }] }), /more than the 80/);
});
