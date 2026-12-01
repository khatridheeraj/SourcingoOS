import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { canRecordQc, getMe } from "@/lib/auth";
import { todayIST } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { loadCompanyHead, loadReportOrder } from "../../../qc-reports/data";
import { CommentSheetForm } from "./comment-sheet-form";

// Quality writes a sample comment sheet for one style of the order: the points in plain words, formatted into
// area / observation / correction, saved as a QC check with the PDF, and downloaded to send to the factory.
export default async function CommentSheetPage({ params, searchParams }: PageProps<"/orders/[id]/comment-sheet">) {
  const { id } = await params;
  const { line } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const me = await getMe();
  if (!canRecordQc(me?.role) || !me?.companyId) redirect(`/orders/${id}`);
  const supabase = await createClient();
  const [o, company] = await Promise.all([loadReportOrder(supabase, id), loadCompanyHead(supabase, me.companyId)]);
  if (!o) notFound();
  const startLine = typeof line === "string" && o.styles.some((s) => s.id === line) ? line : o.styles[0]?.id ?? "";

  return (
    <>
      <div className="head">
        <div className="grow">
          <nav className="crumbs" aria-label="Breadcrumb"><Link href="/qc-reports">QC reports</Link><span aria-hidden>/</span><Link href={`/orders/${o.id}#qc`}>{o.orderNo}</Link><span aria-hidden>/</span><span>Comment sheet</span></nav>
          <h1>Sample comment sheet</h1>
          <p>Write the points as you would say them. The sheet is saved as a QC check on the style, and the PDF downloads to send to the factory.</p>
        </div>
      </div>
      {o.status !== "open" ? (
        <p className="warnbox">This order is {o.status}. Comment sheets are written on open orders.</p>
      ) : o.styles.length === 0 ? (
        <p className="warnbox">This order has no garment styles to write a sheet for.</p>
      ) : (
        <CommentSheetForm orderId={o.id} orderNo={o.orderNo} companyId={me.companyId} company={company} buyer={o.buyerCode} styles={o.styles} startLine={startLine}
          today={todayIST()} checkedBy={me.fullName || me.email} />
      )}
    </>
  );
}
