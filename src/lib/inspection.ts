// Inspection reports (Dheeraj, 1 Dec 2026): the team's inline / midline / final inspection format (N-MKP1012), made
// inside the OS from the order's own data. What the old sheet had, kept: date, type, factory, PO, style, colour, fabric
// issued and average, PO / cutting / packed / inspected quantities, defects by critical / major / minor with totals,
// the 14-point checklist, general comments, Pass / Re-check / Fail, inspector and factory representative, reference
// images. What it adds: AQL (ISO 2859-1, General Level II) worked out from the lot, a result suggested by it, fabric
// check (issued ÷ average against the PO), measurements against tolerance, and a numbered, searchable record.

import { day } from "./format.ts";

export type InspectionVerdict = "pass" | "recheck" | "fail";
export type InspectionKind = "inline" | "midline" | "final" | "recheck";
export type CheckStatus = "ok" | "not_ok" | "na" | "";

export const INSPECTION_KINDS: { key: InspectionKind; label: string; title: string }[] = [
  { key: "inline", label: "Inline", title: "Inline Inspection" },
  { key: "midline", label: "Midline", title: "Midline Inspection" },
  { key: "final", label: "Final", title: "Final Inspection" },
  { key: "recheck", label: "Re-check", title: "Re-check Inspection" },
];
export const inspectionKindOf = (k: string) => INSPECTION_KINDS.find((x) => x.key === k);

export const INSPECTION_VERDICTS: { key: InspectionVerdict; label: string; badge: string; result: "pass" | "fail"; cls: "ok" | "warn" | "bad"; hint: string }[] = [
  { key: "pass", label: "Pass", badge: "PASS", result: "pass", cls: "ok", hint: "Goods may ship." },
  { key: "recheck", label: "Re-check", badge: "RE-CHECK", result: "fail", cls: "warn", hint: "Factory fixes, Quality inspects again before shipping." },
  { key: "fail", label: "Fail", badge: "FAIL", result: "fail", cls: "bad", hint: "Lot rejected. Rework or replace, then re-inspect." },
];
export const inspectionVerdictOf = (k: string) => INSPECTION_VERDICTS.find((v) => v.key === k);

// The 14 points of the team's sheet, in its order. `value`: a box for a reading (SPI, cartons).
export const CHECKLIST: { key: string; label: string; value?: string }[] = [
  { key: "main_label", label: "Main label" }, { key: "size_label", label: "Size label" }, { key: "wash_care", label: "Wash care" },
  { key: "dtm_thread", label: "DTM thread" }, { key: "hang_tag", label: "Hang tag" }, { key: "bar_code", label: "Bar code" },
  { key: "packing", label: "Packing" }, { key: "dtm_zipper", label: "DTM zipper" }, { key: "polybag", label: "Polybag" },
  { key: "string", label: "String / tag pin" }, { key: "approved_sample", label: "Matches approved sample" },
  { key: "spi", label: "SPI", value: "e.g. 10-12" }, { key: "carton_marking", label: "Carton marking" }, { key: "carton_qty", label: "Carton quantity", value: "e.g. 24 cartons" },
];
export type CheckItem = { key: string; label: string; status: CheckStatus; value: string };
export const blankChecklist = (): CheckItem[] => CHECKLIST.map((c) => ({ key: c.key, label: c.label, status: "", value: "" }));

// Defects the team writes most (the old sheets and the defect analytics), offered while typing.
export const COMMON_DEFECTS = [
  "Stain", "Loose threads", "Uncut threads", "Broken stitch", "Skip stitch", "Open seam", "Puckering", "Uneven hem", "Shade variation",
  "Armhole shape incorrect", "Bottom shape incorrect", "Measurement out of tolerance", "Print defect", "Embroidery defect", "Hole / damage",
  "Fabric defect", "Sticker / mark", "Wrong label", "Missing label", "Button / snap defect", "Zipper defect", "Pressing / crease", "Needle mark", "Oil mark",
];

export type DefectLine = { defect: string; critical: number; major: number; minor: number };
export type Measurement = { point: string; spec: string; tol: string; readings: string[] };

// AQL levels the team picks between. Defaults: Critical 0 (any critical fails), Major 2.5, Minor 4.0.
export const AQL_LEVELS = ["1.0", "1.5", "2.5", "4.0", "6.5"] as const;
export type AqlLevel = (typeof AQL_LEVELS)[number];
export const AQL_DEFAULT = { major: "2.5" as AqlLevel, minor: "4.0" as AqlLevel };

// ISO 2859-1, single sampling, normal inspection, General Level II: lot size to code letter and sample size.
const LETTERS: [number, string, number][] = [
  [8, "A", 2], [15, "B", 3], [25, "C", 5], [50, "D", 8], [90, "E", 13], [150, "F", 20], [280, "G", 32], [500, "H", 50],
  [1200, "J", 80], [3200, "K", 125], [10000, "L", 200], [35000, "M", 315], [150000, "N", 500], [500000, "P", 800], [Infinity, "Q", 1250],
];
// Table 2-A acceptance numbers by code letter. "d" = use the first plan below (arrow down), "u" = first plan above.
const AC: Record<AqlLevel, (number | "d" | "u")[]> = {
  //       A    B    C    D    E   F   G   H   J   K   L   M   N    P    Q
  "1.0": ["d", "d", "d", "d", 0, "u", "d", 1, 2, 3, 5, 7, 10, 14, 21],
  "1.5": ["d", "d", "d", 0, "u", "d", 1, 2, 3, 5, 7, 10, 14, 21, "u"],
  "2.5": ["d", "d", 0, "u", "d", 1, 2, 3, 5, 7, 10, 14, 21, "u", "u"],
  "4.0": ["d", 0, "u", "d", 1, 2, 3, 5, 7, 10, 14, 21, "u", "u", "u"],
  "6.5": [0, "u", "d", 1, 2, 3, 5, 7, 10, 14, 21, "u", "u", "u", "u"],
};
export type AqlPlan = { letter: string; sample: number; accept: number; reject: number };

// The plan for one AQL on a lot: follow the arrows to a real plan, and never draw more pieces than the lot has.
export function aqlPlan(lot: number, level: AqlLevel): AqlPlan | null {
  if (!Number.isFinite(lot) || lot < 2) return null;
  let i = LETTERS.findIndex(([max]) => lot <= max);
  const row = AC[level];
  for (let guard = 0; guard < 20; guard++) {
    const a = row[i];
    if (a === "d") i++;
    else if (a === "u") i--;
    else {
      const sample = Math.min(LETTERS[i][2], lot);
      return { letter: LETTERS[i][1], sample, accept: a, reject: a + 1 };
    }
  }
  return null;
}

export type AqlResult = {
  lot: number; sample: number; major: AqlPlan; minor: AqlPlan;
  found: { critical: number; major: number; minor: number };
  short: boolean; // fewer pieces inspected than the plan asks
  pass: boolean;
  why: string;
};

export const defectTotals = (rows: DefectLine[]) => rows.reduce((t, r) => ({ critical: t.critical + r.critical, major: t.major + r.major, minor: t.minor + r.minor }), { critical: 0, major: 0, minor: 0 });

// What AQL says about the lot: pieces to draw (the larger of the two plans) and pass or fail on the defects found.
export function aqlResult(lot: number | null, inspected: number | null, rows: DefectLine[], levels = AQL_DEFAULT): AqlResult | null {
  if (lot == null || lot < 2) return null;
  const major = aqlPlan(lot, levels.major);
  const minor = aqlPlan(lot, levels.minor);
  if (!major || !minor) return null;
  const found = defectTotals(rows);
  const sample = Math.max(major.sample, minor.sample);
  const fails: string[] = [];
  if (found.critical > 0) fails.push(`${found.critical} critical (none allowed)`);
  if (found.major > major.accept) fails.push(`${found.major} major (accept up to ${major.accept})`);
  if (found.minor > minor.accept) fails.push(`${found.minor} minor (accept up to ${minor.accept})`);
  return {
    lot, sample, major, minor, found, short: inspected != null && inspected < sample, pass: fails.length === 0,
    why: fails.length ? `Fails on ${fails.join(", ")}.` : `Within AQL: ${found.major} major of ${major.accept} allowed, ${found.minor} minor of ${minor.accept} allowed, no critical.`,
  };
}

// A number box read the way people type it ("1,200", "940 pcs", "1.35 m"); null when blank, NaN when not a number.
export function numIn(s: string): number | null {
  const t = s.replace(/,/g, "").replace(/\s*(pcs?|pieces|m|mtrs?|metres?|meters?)\.?$/i, "").trim();
  if (!t) return null;
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}
export const intIn = (s: string) => { const n = numIn(s); return n == null || Number.isNaN(n) ? n : Number.isInteger(n) ? n : NaN; };

// Fabric issued ÷ average per piece: how many pieces the fabric makes, against the PO.
export function fabricCheck(issued: number | null, avg: number | null, poQty: number | null): { pieces: number; short: number; text: string } | null {
  if (!issued || !avg || avg <= 0) return null;
  const pieces = Math.floor(issued / avg + 1e-9);
  const short = poQty ? Math.max(0, poQty - pieces) : 0;
  return { pieces, short, text: short ? `Fabric makes about ${pieces} pcs, ${short} short of the PO.` : `Fabric makes about ${pieces} pcs${poQty ? ", enough for the PO" : ""}.` };
}

// Measurements: a reading is out when it is more than the tolerance away from the spec. Inches may be typed as
// fractions ("1/2", "24 1/2"). Returns each reading's deviation, or null for a reading that isn't a number.
export function measureNum(s: string): number | null {
  const t = s.trim().replace(/["”]|inch(es)?|cm/gi, "").trim();
  if (!t) return null;
  const m = /^(-?\d+)?\s*(?:(\d+)\/(\d+))?$/.exec(t);
  if (m && (m[1] || m[2])) return (m[1] ? Number(m[1]) : 0) + (m[2] ? Number(m[2]) / Number(m[3]) : 0) * (m[1]?.startsWith("-") ? -1 : 1);
  return /^-?\d*\.?\d+$/.test(t) ? Number(t) : null;
}
export function measureOut(m: Measurement): boolean[] {
  const spec = measureNum(m.spec);
  const tol = measureNum(m.tol) ?? 0;
  return m.readings.map((r) => {
    const v = measureNum(r);
    return spec != null && v != null && Math.abs(v - spec) > Math.abs(tol) + 1e-9;
  });
}

export type InspectionData = {
  refNo: string; date: string; kind: InspectionKind;
  factory: string; buyer: string; orderNo: string; poNo: string; style: string; colour: string;
  poQty: string; fabricIssued: string; fabricAvg: string; cutQty: string; packedQty: string; inspectedQty: string;
  aql: { major: AqlLevel; minor: AqlLevel };
  defects: DefectLine[]; checklist: CheckItem[]; measurements: Measurement[];
  comments: string; verdict: InspectionVerdict; inspector: string; factoryRep: string;
};

// The lot AQL is drawn from: what is packed and offered, or the PO quantity before packing starts.
export const lotOf = (d: Pick<InspectionData, "packedQty" | "poQty">) => {
  const p = intIn(d.packedQty);
  if (p && !Number.isNaN(p)) return p;
  const q = intIn(d.poQty);
  return q && !Number.isNaN(q) ? q : null;
};

// The result AQL and the checklist point to; the inspector decides.
export function suggestedVerdict(d: InspectionData): { verdict: InspectionVerdict; why: string } | null {
  const inspected = intIn(d.inspectedQty);
  const aql = aqlResult(lotOf(d), inspected == null || Number.isNaN(inspected) ? null : inspected, d.defects, d.aql);
  const notOk = d.checklist.filter((c) => c.status === "not_ok").map((c) => c.label.toLowerCase());
  const out = d.measurements.reduce((n, m) => n + measureOut(m).filter(Boolean).length, 0);
  if (!aql && !notOk.length && !out) return null;
  if (aql && aql.found.critical > 0) return { verdict: "fail", why: aql.why };
  if (aql && !aql.pass) return { verdict: "fail", why: aql.why };
  if (notOk.length || out) {
    const bits = [...(notOk.length ? [`${notOk.join(", ")} not OK`] : []), ...(out ? [`${out} measurement${out > 1 ? "s" : ""} out of tolerance`] : [])];
    return { verdict: "recheck", why: `${aql ? "Defects are within AQL, but " : ""}${bits.join("; ")}.` };
  }
  return { verdict: "pass", why: aql!.why };
}

// The one-line summary on the badge.
export function inspectionSummary(d: InspectionData): string {
  const t = defectTotals(d.defects);
  const n = t.critical + t.major + t.minor;
  const inspected = intIn(d.inspectedQty) || 0;
  const head = `${inspected} pcs inspected, ${n} defect${n === 1 ? "" : "s"} found (${t.critical} critical, ${t.major} major, ${t.minor} minor).`;
  const top = [...d.defects].sort((a, z) => (z.critical * 100 + z.major * 10 + z.minor) - (a.critical * 100 + a.major * 10 + a.minor)).slice(0, 2).map((x) => x.defect.toLowerCase());
  const tail = d.verdict === "pass" ? "Lot accepted." : d.verdict === "recheck" ? `Rectify${top.length ? ` ${top.join(" and ")}` : ""} and offer again for re-check.` : `Lot rejected${top.length ? ` mainly for ${top.join(" and ")}` : ""}.`;
  return `${head} ${tail}`;
}

// What stops the report from being saved, or "".
export function inspectionProblem(d: InspectionData): string {
  if (!inspectionKindOf(d.kind)) return "Pick the type of inspection.";
  for (const [label, v, int] of [["PO quantity", d.poQty, true], ["Fabric issued", d.fabricIssued, false], ["Fabric average", d.fabricAvg, false], ["Cutting quantity", d.cutQty, true],
    ["Quantity packed", d.packedQty, true], ["Quantity inspected", d.inspectedQty, true]] as const) {
    const n = int ? intIn(v) : numIn(v);
    if (n != null && (Number.isNaN(n) || n < 0)) return `${label} must be ${int ? "a whole number" : "a number"}, like ${int ? "940" : "1.35"}.`;
  }
  const inspected = intIn(d.inspectedQty);
  if (!inspected) return "How many pieces were inspected?";
  const packed = intIn(d.packedQty);
  if (packed && inspected > packed) return `You inspected ${inspected} pcs but only ${packed} are packed. Check the two numbers.`;
  const seen = new Set<string>();
  for (const [i, r] of d.defects.entries()) {
    const name = r.defect.trim().toLowerCase();
    if (!name) return `Defect ${i + 1}: write what it is.`;
    if (seen.has(name)) return `Defect ${i + 1}: ${r.defect.trim()} is already on the list. Put all its pieces on one line.`;
    seen.add(name);
    if (r.critical + r.major + r.minor <= 0) return `Defect ${i + 1}: how many pieces have it?`;
  }
  const t = defectTotals(d.defects);
  if (t.critical + t.major + t.minor > inspected) return `${t.critical + t.major + t.minor} defects is more than the ${inspected} pieces inspected. Count each faulty piece once, under its worst defect.`;
  if (d.verdict !== "pass" && !d.comments.trim() && !d.defects.length) return "Write what is wrong in the comments, so the factory knows what to fix.";
  for (const [i, m] of d.measurements.entries()) if (!m.point.trim()) return `Measurement ${i + 1}: name the point, like Chest.`;
  if (!inspectionVerdictOf(d.verdict)) return "Pick the result.";
  return "";
}

// The notes saved on the QC check, so the check reads on its own (order QC tab, factory panel, history).
export function inspectionNotes(d: InspectionData, summary: string): string {
  const t = defectTotals(d.defects);
  const notOk = d.checklist.filter((c) => c.status === "not_ok").map((c) => c.label);
  return [
    `${d.refNo} · ${inspectionVerdictOf(d.verdict)?.badge ?? d.verdict}`, summary,
    ...d.defects.map((x, i) => `${i + 1}. ${x.defect}: ${[x.critical && `${x.critical} critical`, x.major && `${x.major} major`, x.minor && `${x.minor} minor`].filter(Boolean).join(", ")}`),
    ...(d.defects.length ? [`Total: ${t.critical} critical, ${t.major} major, ${t.minor} minor`] : []),
    ...(notOk.length ? [`Not OK: ${notOk.join(", ")}`] : []),
    ...(d.comments.trim() ? [`Comments: ${d.comments.trim()}`] : []),
  ].join("\n");
}

// The report as a WhatsApp message. `factory` false leaves the factory's name out (a copy for the buyer).
export function inspectionText(d: InspectionData, summary: string, factory = true): string {
  const t = defectTotals(d.defects);
  const notOk = d.checklist.filter((c) => c.status === "not_ok").map((c) => c.label);
  return [
    `*${inspectionKindOf(d.kind)?.title ?? "Inspection"} Report — Sourcingo*`, `Ref: ${d.refNo} | Date: ${day(d.date)}`,
    `PO: ${d.poNo || d.orderNo} | Style: ${d.style}${d.colour ? ` | Colour: ${d.colour}` : ""}`, ...(factory && d.factory ? [`Factory: ${d.factory}`] : []),
    `Qty: PO ${d.poQty || "-"} | Packed ${d.packedQty || "-"} | Inspected ${d.inspectedQty}`,
    "", `*Result: ${inspectionVerdictOf(d.verdict)?.badge ?? d.verdict}*`, summary, "",
    ...d.defects.map((x, i) => `${i + 1}. ${x.defect} — C ${x.critical} / Ma ${x.major} / Mi ${x.minor}`),
    ...(d.defects.length ? [`*Total — C ${t.critical} / Ma ${t.major} / Mi ${t.minor}*`] : []),
    ...(notOk.length ? ["", `Not OK: ${notOk.join(", ")}`] : []),
    ...(d.comments.trim() ? ["", `Comments: ${d.comments.trim()}`] : []),
    "", `Inspector: ${d.inspector}`,
  ].join("\n");
}

export const inspectionFileName = (refNo: string, style: string, buyerCopy = false) =>
  `Sourcingo_Inspection_Report_${refNo}${style ? `_${style.replace(/[^\w-]+/g, "_")}` : ""}${buyerCopy ? "_buyer" : ""}.pdf`;
