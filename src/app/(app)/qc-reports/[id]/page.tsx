import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import "@/components/qc-report.css";
import { can, canEnterDone, getMe } from "@/lib/auth";
import { isDeviation, stageOf } from "@/lib/comment-sheet";
import { loadTeam, personName } from "@/lib/data";
import { day, dayNear } from "@/lib/format";
import { aqlResult, defectTotals, fabricCheck, inspectionKindOf, intIn, lotOf, measureOut, numIn } from "@/lib/inspection";
import { badgeOf, inspectionOf, reportPhotos, sheetOf, type SavedReport } from "@/lib/qc-report-data";
import { PHOTO_BUCKET } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";
import { loadCompanyHead } from "../data";
import { ReportActions } from "./report-actions";

// A quantity as the team reads it (1,000), or a dash when blank.
const n = (v: string) => (v && /^\d+$/.test(v) ? Number(v).toLocaleString("en-IN") : v || "–");

// One QC report on its own page: what it says, the PDF as sent, and the ways to send it again.
export default async function QcReportPage({ params }: PageProps<"/qc-reports/[id]">) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const me = await getMe();
  if (!canEnterDone(me?.role) || !me?.companyId) redirect("/?denied=1");
  const supabase = await createClient();
  const { data: r } = await supabase.from("qc_reports")
    .select("id, kind, ref_no, verdict, summary, body, created_at, created_by, check_id, order_id, line_id, qc_checks(kind, checked_on, cancelled_at, cancel_reason)")
    .eq("id", id).maybeSingle();
  if (!r) notFound();
  const check = r.qc_checks as unknown as { kind: string; checked_on: string; cancelled_at: string | null; cancel_reason: string | null };
  const [{ data: o }, { data: l }, { data: files }, team, company] = await Promise.all([
    supabase.from("orders").select("order_no, buyer_po, buyer_id, buyers(code)").eq("id", r.order_id).maybeSingle(),
    supabase.from("order_lines").select("style, colour, factory_id, factories(name)").eq("id", r.line_id).maybeSingle(),
    supabase.from("qc_photos").select("path, kind, file_name").eq("qc_id", r.check_id).is("removed_at", null).order("created_at"),
    loadTeam(),
    loadCompanyHead(supabase, me.companyId),
  ]);
  const buyer = o?.buyers as unknown as { code: string } | null;
  const saved: SavedReport = { ...(r as unknown as SavedReport), check };
  const by = team.find((m) => m.user_id === r.created_by);
  const ctx = {
    orderNo: o?.order_no ?? "", poNo: o?.buyer_po ?? "", buyer: buyer?.code ?? "", style: l?.style ?? "", colour: l?.colour ?? "",
    factory: (l?.factories as unknown as { name: string } | null)?.name ?? "", by: by ? personName(by) : "Quality",
  };
  // Buyer copies carry the buyer's own name for people with Buyer details, its code otherwise.
  const { data: named } = can(me, "buyers") && o?.buyer_id
    ? await supabase.from("buyer_names").select("real_name").eq("buyer_id", o.buyer_id).maybeSingle() : { data: null };
  const buyerName = named?.real_name || ctx.buyer;
  const paths = (files ?? []).map((f) => f.path);
  const { data: signed } = paths.length ? await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(paths, 3600) : { data: [] };
  const url = new Map((signed ?? []).filter((x) => x.signedUrl).map((x) => [x.path, x.signedUrl]));
  const pdf = (files ?? []).find((f) => f.kind === "report");
  const captions = new Map(reportPhotos(saved).map((p) => [p.path, p.caption]));
  const photos = (files ?? []).filter((f) => f.kind === "photo" && url.has(f.path)).map((f) => ({ url: url.get(f.path)!, caption: captions.get(f.path) ?? "" }));
  const b = badgeOf(r.kind, r.verdict);
  const insp = r.kind === "inspection" ? inspectionOf(saved, ctx) : null;
  const sheet = r.kind === "sheet" ? sheetOf(saved, ctx) : null;
  const title = insp ? `${inspectionKindOf(check.kind)?.title ?? "Inspection"} report` : "Sample comment sheet";

  return (
    <>
      <div className="head">
        <div className="grow min-w-0">
          <nav className="crumbs" aria-label="Breadcrumb"><Link href="/qc-reports">QC reports</Link><span aria-hidden>/</span><Link href={`/orders/${r.order_id}#qc-${r.line_id}`}>{ctx.orderNo}</Link><span aria-hidden>/</span><span>{r.ref_no}</span></nav>
          <h1 className="num">{r.ref_no}</h1>
          <p>{title} · {ctx.style} · {day(check.checked_on)} · {ctx.by}</p>
        </div>
      </div>
      {check.cancelled_at && <p className="warnbox mb-4">The QC check behind this report was cancelled: {check.cancel_reason}. It no longer counts for shipping.</p>}

      <section className="card">
        <div className="qr-doc">
          <div className="flex flex-col items-start gap-2">
            <span className={`chip ${b.cls}`}>{b.label}</span>
            <p className="m-0 text-[14px]">{r.summary}</p>
          </div>
          <dl className="qr-facts">
            <div><dt>Order</dt><dd>{ctx.orderNo}{ctx.poNo ? ` · PO ${ctx.poNo}` : ""}</dd></div>
            <div><dt>Style</dt><dd>{ctx.style}{(insp?.colour || ctx.colour) ? ` · ${insp?.colour || ctx.colour}` : ""}</dd></div>
            <div><dt>Factory</dt><dd>{ctx.factory || "–"}</dd></div>
            {sheet && <div><dt>Sample stage</dt><dd>{stageOf(sheet.stage)?.label ?? sheet.stage}</dd></div>}
            {sheet && <div><dt>Size</dt><dd>{sheet.size || "–"}</dd></div>}
            {insp && <div><dt>PO qty</dt><dd className="num">{n(insp.poQty)}</dd></div>}
            {insp && <div><dt>Cut / packed</dt><dd className="num">{n(insp.cutQty)} / {n(insp.packedQty)}</dd></div>}
            {insp && <div><dt>Inspected</dt><dd className="num">{n(insp.inspectedQty)} pcs</dd></div>}
            {insp && (insp.fabricIssued || insp.fabricAvg) && <div><dt>Fabric</dt><dd className="num">{insp.fabricIssued || "–"} m · avg {insp.fabricAvg || "–"} m/pc</dd></div>}
            {insp?.factoryRep && <div><dt>Factory representative</dt><dd>{insp.factoryRep}</dd></div>}
            <div><dt>Written</dt><dd>{dayNear(r.created_at.slice(0, 10))}</dd></div>
          </dl>

          {insp && (() => {
            const t = defectTotals(insp.defects);
            const n = intIn(insp.inspectedQty);
            const aql = aqlResult(lotOf(insp), n == null || Number.isNaN(n) ? null : n, insp.defects, insp.aql);
            const fab = fabricCheck(numIn(insp.fabricIssued) || null, numIn(insp.fabricAvg) || null, intIn(insp.poQty) || null);
            const notOk = insp.checklist.filter((c) => c.status === "not_ok");
            return (
              <>
                {fab?.short ? <p className="m-0 text-[13px] text-bad">{fab.text}</p> : null}
                {aql && <p className="muted m-0 text-[13px]">AQL {insp.aql.major} major / {insp.aql.minor} minor on a lot of {aql.lot.toLocaleString("en-IN")}: inspect {aql.sample}, accept up to {aql.major.accept} major and {aql.minor.accept} minor. {aql.why}{aql.short ? ` Only ${n} were inspected.` : ""}</p>}
                <div className="overflow-x-auto">
                  <table className="qr-table">
                    <thead><tr><th>Defect</th><th className="c">Critical</th><th className="c">Major</th><th className="c">Minor</th></tr></thead>
                    <tbody>
                      {insp.defects.length === 0 && <tr><td colSpan={4} className="muted">No defects found.</td></tr>}
                      {insp.defects.map((d) => <tr key={d.defect}><td>{d.defect}</td><td className={`c num ${d.critical ? "text-bad font-semibold" : ""}`}>{d.critical}</td><td className="c num">{d.major}</td><td className="c num">{d.minor}</td></tr>)}
                    </tbody>
                    {insp.defects.length > 0 && <tfoot><tr><td>Total</td><td className={`c num ${t.critical ? "text-bad" : ""}`}>{t.critical}</td><td className="c num">{t.major}</td><td className="c num">{t.minor}</td></tr></tfoot>}
                  </table>
                </div>
                <p className="m-0 text-[13px]">
                  <b>Checklist:</b> {insp.checklist.filter((c) => c.status === "ok").length} OK{notOk.length ? <>, <span className="text-bad">not OK: {notOk.map((c) => c.label).join(", ")}</span></> : null}
                  {insp.checklist.find((c) => c.key === "spi")?.value ? ` · SPI ${insp.checklist.find((c) => c.key === "spi")!.value}` : ""}
                </p>
                {insp.measurements.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="qr-table">
                      <thead><tr><th>Measurement</th><th>Spec</th><th>Tol ±</th><th>Readings</th></tr></thead>
                      <tbody>{insp.measurements.map((m, i) => { const out = measureOut(m); return (
                        <tr key={i}><td>{m.point}</td><td className="num">{m.spec}</td><td className="num">{m.tol}</td>
                          <td className="num">{m.readings.map((x, k) => <span key={k} className={out[k] ? "text-bad font-semibold" : ""}>{k ? ", " : ""}{x}</span>)}</td></tr>); })}</tbody>
                    </table>
                  </div>
                )}
                {insp.comments && <p className="m-0 whitespace-pre-line text-[14px]"><b>Comments:</b> {insp.comments}</p>}
              </>
            );
          })()}

          {sheet && (
            <>
              <ol className="m-0 flex flex-col gap-3 pl-5">
                {sheet.rows.map((x, i) => (
                  <li key={i} className="text-[14px]"><b>{x.area}</b>: <span className={isDeviation(x.observation) ? "text-bad" : ""}>{x.observation}</span><br /><span className="muted">Correction:</span> {x.correction}</li>
                ))}
              </ol>
              <p className="m-0 text-[14px]"><b>Next step:</b> {sheet.nextStep}</p>
            </>
          )}

          {photos.length > 0 && (
            <div className="qr-photos" data-photos>
              {photos.map((p, i) => (
                <figure key={i} className="m-0">
                  <a href={p.url} data-caption={`${r.ref_no} · ${p.caption || `Photo ${i + 1}`}`}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed links */}
                    <img src={p.url} alt={p.caption || `Photo ${i + 1}`} />
                  </a>
                  {p.caption && <figcaption>{p.caption}</figcaption>}
                </figure>
              ))}
            </div>
          )}

          <ReportActions kind={r.kind as "sheet" | "inspection"} refNo={r.ref_no} pdfUrl={pdf && url.get(pdf.path) ? url.get(pdf.path)! : ""} pdfName={pdf?.file_name ?? `${r.ref_no}.pdf`}
            orderId={r.order_id} orderNo={ctx.orderNo} company={company} inspection={insp ? { ...insp, buyer: buyerName } : null} sheet={sheet} summary={r.summary} photos={photos} />
        </div>
      </section>
    </>
  );
}
