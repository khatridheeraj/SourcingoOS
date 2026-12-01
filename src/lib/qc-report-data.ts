// A saved QC report (qc_reports row) read back into the shapes the screens, the PDFs and the WhatsApp text use.
import { blankChecklist, inspectionVerdictOf, type CheckItem, type DefectLine, type InspectionData, type InspectionKind, type InspectionVerdict, type Measurement, AQL_DEFAULT, type AqlLevel } from "./inspection.ts";
import { verdictOf, type SheetData, type SheetRow, type SheetVerdict } from "./comment-sheet.ts";

export type SavedReport = {
  id: string; kind: "sheet" | "inspection"; ref_no: string; verdict: string; summary: string; body: Record<string, unknown>; created_at: string;
  check: { kind: string; checked_on: string; cancelled_at: string | null };
};
export type ReportContext = { orderNo: string; poNo: string; buyer: string; style: string; colour: string; factory: string; by: string };

const s = (v: unknown) => (v == null ? "" : String(v));

export function inspectionOf(r: SavedReport, x: ReportContext): InspectionData {
  const b = r.body;
  const aql = (b.aql ?? {}) as { major?: string; minor?: string };
  const saved = (Array.isArray(b.checklist) ? b.checklist : []) as CheckItem[];
  // Every point of the checklist, in its order, with what was saved for it.
  const checklist = blankChecklist().map((c) => ({ ...c, ...(saved.find((x) => x.key === c.key) ?? {}) }));
  return {
    refNo: r.ref_no, date: r.check.checked_on, kind: r.check.kind as InspectionKind, factory: x.factory, buyer: x.buyer, orderNo: x.orderNo, poNo: x.poNo,
    style: x.style, colour: s(b.colour) || x.colour, poQty: s(b.po_qty), fabricIssued: s(b.fabric_issued), fabricAvg: s(b.fabric_avg), cutQty: s(b.cut_qty),
    packedQty: s(b.packed_qty), inspectedQty: s(b.inspected_qty),
    aql: { major: (aql.major as AqlLevel) || AQL_DEFAULT.major, minor: (aql.minor as AqlLevel) || AQL_DEFAULT.minor },
    defects: (Array.isArray(b.defects) ? b.defects : []) as DefectLine[], checklist, measurements: (Array.isArray(b.measurements) ? b.measurements : []) as Measurement[],
    comments: s(b.comments), verdict: r.verdict as InspectionVerdict, inspector: x.by, factoryRep: s(b.factory_rep),
  };
}

export function sheetOf(r: SavedReport, x: ReportContext): SheetData {
  const b = r.body;
  return {
    refNo: r.ref_no, date: r.check.checked_on, buyer: x.buyer, style: `${x.style}${x.colour ? ` · ${x.colour}` : ""}`, factory: x.factory, stage: s(b.stage), size: s(b.size),
    checkedBy: x.by, verdict: r.verdict as SheetVerdict, summary: r.summary, nextStep: s(b.next_step), rows: (Array.isArray(b.rows) ? b.rows : []) as SheetRow[],
  };
}

export const reportPhotos = (r: SavedReport) => (Array.isArray(r.body.photos) ? r.body.photos : []) as { path: string; caption: string }[];

// The result chip of a report, either kind.
export function badgeOf(kind: string, verdict: string): { label: string; cls: string } {
  const v = kind === "sheet" ? verdictOf(verdict) : inspectionVerdictOf(verdict);
  return { label: v?.badge ?? verdict, cls: v?.cls ?? "" };
}
