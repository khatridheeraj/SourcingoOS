"use server";

import { revalidatePath } from "next/cache";
import { canRecordQc, getMe } from "@/lib/auth";
import { friendly } from "@/lib/errors";
import { oddYear, QC_KINDS, todayIST, yearMsg } from "@/lib/format";
import { qcCountsProblem } from "@/lib/qc-input";
import { createClient } from "@/lib/supabase/server";
import type { QcFile, QcInput } from "../orders/actions";

export type ReportKind = "sheet" | "inspection";
export type ReportSave = { kind: ReportKind; ref_no: string; verdict: string; summary: string; body: Record<string, unknown> };

const NO = "Only the Quality team writes QC reports.";

// The next ref number, taken before the PDF is made so it can be printed on it.
export async function reserveReportRef(kind: ReportKind): Promise<{ ref?: string; error?: string }> {
  const me = await getMe();
  if (!canRecordQc(me?.role)) return { error: NO };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("reserve_qc_report_ref", { p_kind: kind });
  if (error) return { error: friendly(error) };
  return { ref: String(data) };
}

// Saves a report in one go: the QC check (its PDF and photos already in the check's folder), the report behind it
// and, for an inspection, the defect lines. The database checks it all again and saves all or nothing.
export async function saveQcReport(orderId: string, qcId: string, q: QcInput, files: QcFile[], r: ReportSave): Promise<{ error?: string; id?: string }> {
  const me = await getMe();
  if (!me?.companyId || !canRecordQc(me.role)) return { error: NO };
  if (!/^[0-9a-f-]{36}$/i.test(orderId) || !/^[0-9a-f-]{36}$/i.test(qcId) || !/^[0-9a-f-]{36}$/i.test(q.line_id)) return { error: "Pick the style this report is for." };
  if (!QC_KINDS.some((k) => k.key === q.kind)) return { error: "Pick the type of check." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.checked_on) || q.checked_on > todayIST()) return { error: "The date can't be in the future." };
  if (oddYear(q.checked_on)) return { error: yearMsg(q.checked_on) };
  const counts = qcCountsProblem(q.pieces_checked, q.defects);
  if (counts) return { error: counts.error };
  if (!/^SG-(SCS|QIR)-\d{4}-\d{4,6}$/.test(r.ref_no)) return { error: "The report has no number yet. Try again." };
  const prefix = `${me.companyId}/${orderId}/qc/${qcId}/`;
  if (!files.some((f) => f.kind === "report")) return { error: "The PDF didn't upload. Try again." };
  if (!files.every((f) => f.path.startsWith(prefix) && !f.path.includes(".."))) return { error: "Those files didn't upload properly. Try again." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_qc_report", {
    p_order: orderId,
    p_check: { id: qcId, line_id: q.line_id, kind: q.kind, checked_on: q.checked_on, result: q.result, pieces_checked: q.pieces_checked, defects: q.defects || "0", notes: q.notes },
    p_files: files,
    p_report: r,
  });
  if (error) return { error: friendly(error) };
  revalidatePath(`/orders/${orderId}`);
  revalidatePath("/qc-reports");
  revalidatePath("/today");
  return { id: String(data) };
}
