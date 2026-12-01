import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { canRecordQc, getMe } from "@/lib/auth";
import { todayIST } from "@/lib/format";
import { inspectionKindOf, type InspectionKind } from "@/lib/inspection";
import { createClient } from "@/lib/supabase/server";
import { loadCompanyHead, loadReportOrder } from "../../../qc-reports/data";
import { InspectionForm } from "./inspection-form";

// Quality writes an inline, midline, final or re-check inspection report for one style, on the team's own format,
// filled from the order. Saved as the QC check (with its defects, photos and the PDF), and the PDF downloads.
export default async function InspectionPage({ params, searchParams }: PageProps<"/orders/[id]/inspection">) {
  const { id } = await params;
  const { line, kind } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const me = await getMe();
  if (!canRecordQc(me?.role) || !me?.companyId) redirect(`/orders/${id}`);
  const supabase = await createClient();
  const [o, company] = await Promise.all([loadReportOrder(supabase, id), loadCompanyHead(supabase, me.companyId)]);
  if (!o) notFound();
  const startLine = typeof line === "string" && o.styles.some((s) => s.id === line) ? line : o.styles[0]?.id ?? "";
  const startKind = (typeof kind === "string" && inspectionKindOf(kind) ? kind : "final") as InspectionKind;

  return (
    <>
      <div className="head">
        <div className="grow">
          <nav className="crumbs" aria-label="Breadcrumb"><Link href="/qc-reports">QC reports</Link><span aria-hidden>/</span><Link href={`/orders/${o.id}#qc`}>{o.orderNo}</Link><span aria-hidden>/</span><span>Inspection report</span></nav>
          <h1>Inspection report</h1>
          <p>Your inline, midline and final format, filled from the order. AQL tells you how many pieces to check and whether the lot passes.</p>
        </div>
      </div>
      {o.status !== "open" ? (
        <p className="warnbox">This order is {o.status}. Inspection reports are written on open orders.</p>
      ) : o.styles.length === 0 ? (
        <p className="warnbox">This order has no garment styles to inspect.</p>
      ) : (
        <InspectionForm orderId={o.id} orderNo={o.orderNo} poNo={o.buyerPo} companyId={me.companyId} company={company} buyer={o.buyerCode} styles={o.styles}
          startLine={startLine} startKind={startKind} today={todayIST()} inspector={me.fullName || me.email} />
      )}
    </>
  );
}
