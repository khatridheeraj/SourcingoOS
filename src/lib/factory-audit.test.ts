import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  above, auditProblem, auditResult, CHECKLIST, checklistProblem, claimedVsCounted, CRITICAL_KEYS, metresApart, photoFlags, SHOTS,
  type Answer, type AuditDraft, type AuditPhoto, type CheckRow,
} from "./factory-audit.ts";

// Every point answered `fill`, with some answered otherwise.
const rows = (fill: Answer, set: Record<string, Answer> = {}): CheckRow[] =>
  CHECKLIST.map((p) => ({ key: p.key, answer: set[p.key] ?? fill, remark: (set[p.key] ?? fill) === "no" ? "Seen on the floor." : "" }));
const nonCritical = CHECKLIST.filter((p) => !p.critical).map((p) => p.key);
const noes = (n: number) => Object.fromEntries(nonCritical.slice(0, n).map((k) => [k, "no" as Answer]));
const istDay = (ts: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(ts));

test("27 points in seven sections, four of them critical", () => {
  assert.equal(CHECKLIST.length, 27);
  assert.equal(new Set(CHECKLIST.map((p) => p.key)).size, 27);
  assert.deepEqual(CRITICAL_KEYS, ["no_child_labour", "fire_safety", "our_qc", "no_subcontract"]);
});

test("the database's checkpoints are these, word for word", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/0146_factory_audits.sql", import.meta.url), "utf8");
  const body = sql.slice(sql.indexOf("function public.factory_audit_points()"), sql.indexOf("$$;", sql.indexOf("function public.factory_audit_points()")));
  const db = [...body.matchAll(/\('([a-z_]+)', (true|false), '([^']*)'\)/g)].map((m) => ({ key: m[1], critical: m[2] === "true", label: m[3] }));
  assert.deepEqual(db, CHECKLIST.map((p) => ({ key: p.key, critical: !!p.critical, label: p.label })));
  // The shot list too.
  for (const s of SHOTS) assert.ok(sql.includes(`'${s.key}'`), `shot ${s.key} missing from the database`);
});

test("score is Yes over Yes plus No; N.A. doesn't count", () => {
  const r = auditResult(rows("yes", { ...noes(3), welfare: "na", power_backup: "na" }));
  assert.equal(r.yes, 22);
  assert.equal(r.no, 3);
  assert.equal(r.na, 2);
  assert.equal(r.pct, 88);
  assert.equal(r.suggested, "approved");
});

test("85% and up is Approved, 65 to 84% with conditions, under 65% not approved", () => {
  // 27 points: 4 No = 23/27 = 85.18%, 5 No = 81.4%.
  assert.equal(auditResult(rows("yes", noes(4))).suggested, "approved");
  assert.equal(auditResult(rows("yes", noes(5))).suggested, "conditional");
  // 9 No = 18/27 = 66.7%; 10 No = 63%.
  assert.equal(auditResult(rows("yes", noes(9))).suggested, "conditional");
  assert.equal(auditResult(rows("yes", noes(10))).suggested, "not_approved");
  // Exactly 85% and exactly 65% sit on the better side; 84.9% doesn't, and doesn't show as 85 either.
  const exact = (yes: number, no: number) => auditResult([...Array(yes).fill({ key: "x", answer: "yes" }), ...Array(no).fill({ key: "y", answer: "no" })]);
  assert.equal(exact(17, 3).suggested, "approved");
  assert.equal(exact(13, 7).suggested, "conditional");
  const near = exact(169, 30); // 84.92%
  assert.equal(near.suggested, "conditional");
  assert.equal(near.pct, 84);
});

test("any critical No is Not approved, whatever the score", () => {
  const r = auditResult(rows("yes", { fire_safety: "no" }));
  assert.equal(r.pct, 96);
  assert.equal(r.suggested, "not_approved");
  assert.deepEqual(r.criticalNos, ["fire_safety"]);
  assert.match(r.why, /Fire extinguishers/);
  // A critical point marked N.A. is not a No.
  assert.equal(auditResult(rows("yes", { no_subcontract: "na" })).suggested, "approved");
});

test("more than half the tailors on contract caps it at Approved with conditions", () => {
  assert.equal(auditResult(rows("yes"), { tailors: { own: 10, contract: 11 } }).suggested, "conditional");
  assert.match(auditResult(rows("yes"), { tailors: { own: 10, contract: 11 } }).why, /on contract/);
  // Exactly half is not more than half.
  assert.equal(auditResult(rows("yes"), { tailors: { own: 10, contract: 10 } }).suggested, "approved");
  // It caps; it never raises.
  assert.equal(auditResult(rows("yes", noes(10)), { tailors: { own: 0, contract: 5 } }).suggested, "not_approved");
});

test("all N.A. has nothing to score", () => {
  const r = auditResult(rows("na"));
  assert.equal(r.score, null);
  assert.equal(r.suggested, "not_approved");
});

test("the checklist needs every point and a remark for every No", () => {
  assert.match(checklistProblem(rows("yes").map((r, i) => (i === 3 ? { ...r, answer: "" } : r)))!, /Power backup/);
  assert.match(checklistProblem(rows("yes").map((r, i) => (i === 0 ? { ...r, answer: "no", remark: " " } : r)))!, /remark/);
  assert.equal(checklistProblem(rows("yes", noes(2))), null);
});

test("an auditor recommending more than the checklist says has to say why", () => {
  assert.equal(above("approved", "conditional"), true);
  assert.equal(above("not_approved", "conditional"), false);
  const photos: AuditPhoto[] = SHOTS.map((s) => ({ shot: s.key, path: `x/${s.key}.jpg`, lat: 26.9, lng: 75.8, accuracy: 12, taken_at: "2026-12-04T06:00:00Z" }));
  const d: AuditDraft = { auditOn: "2026-12-04", kind: "new", category: "wovens", countedPieces: "12000", photos, checklist: rows("yes", noes(6)), recommendation: "approved", recommendNote: "", actions: [] };
  assert.match(auditProblem(d, "2026-12-04", {})!, /suggests Approved with conditions/);
  assert.equal(auditProblem({ ...d, recommendNote: "Owner knows this unit for years." }, "2026-12-04", {}), null);
  // With conditions, the conditions are the corrective actions.
  assert.match(auditProblem({ ...d, recommendation: "conditional" }, "2026-12-04", {})!, /corrective actions/);
  assert.equal(auditProblem({ ...d, recommendation: "conditional", actions: [{ what: "Fix the broken needle log", by: "2026-12-20" }] }, "2026-12-04", {}), null);
  assert.match(auditProblem({ ...d, recommendation: "conditional", actions: [{ what: "Fix it", by: "2026-12-01" }] }, "2026-12-04", {})!, /before the audit date/);
  assert.match(auditProblem({ ...d, photos: photos.slice(1) }, "2026-12-04", {})!, /gate with board/);
  assert.match(auditProblem({ ...d, auditOn: "2026-12-05" }, "2026-12-04", {})!, /audit date/);
});

test("claimed beside counted, with the gap", () => {
  const [people, machines, pieces] = claimedVsCounted({ people: 80, machines: 60, pieces_month: 30000 }, { people: 52, machines: 60, pieces_month: null });
  assert.deepEqual([people.gap, people.gapPct, people.short], [-28, -35, true]);
  assert.deepEqual([machines.gap, machines.short], [0, false]);
  assert.equal(pieces.gap, null);
});

test("photos are flagged without a location, far from the gate, far from the last audit, or on another day", () => {
  assert.equal(metresApart({ lat: 26.9124, lng: 75.7873 }, { lat: 26.9124, lng: 75.7873 }), 0);
  // About 111 m per 0.001 degree of latitude.
  assert.equal(Math.round(metresApart({ lat: 26.9, lng: 75.8 }, { lat: 26.901, lng: 75.8 }) / 10), 11);
  const at = "2026-12-04T06:00:00Z";
  const photos: AuditPhoto[] = [
    { shot: "gate", path: "g", lat: 26.9, lng: 75.8, accuracy: 10, taken_at: at },
    { shot: "store", path: "s", lat: 26.9015, lng: 75.8, accuracy: 10, taken_at: at },
    { shot: "cutting", path: "c", lat: 26.905, lng: 75.8, accuracy: 10, taken_at: at },
    { shot: "packing", path: "p", lat: null, lng: null, accuracy: null, taken_at: "2026-12-03T06:00:00Z" },
  ];
  assert.deepEqual(photoFlags(photos, "2026-12-04", null, istDay), [[], [], ["far_from_gate"], ["no_location", "other_day"]]);
  assert.deepEqual(photoFlags(photos, "2026-12-04", { lat: 26.91, lng: 75.8 }, istDay)[0], ["far_from_last_audit"]);
  assert.deepEqual(photoFlags(photos, "2026-12-04", { lat: 26.9001, lng: 75.8 }, istDay)[0], []);
  // 11:30 pm India time on the 4th is still the 4th.
  assert.deepEqual(photoFlags([{ ...photos[0], taken_at: "2026-12-04T18:00:00Z" }], "2026-12-04", null, istDay), [[]]);
});
