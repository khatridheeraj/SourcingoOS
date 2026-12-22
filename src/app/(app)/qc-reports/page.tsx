import Link from "next/link";
import { redirect } from "next/navigation";
import "@/components/qc-report.css";
import { canEnterDone, canRecordQc, getMe } from "@/lib/auth";
import { loadTeam, personName } from "@/lib/data";
import { dayNear } from "@/lib/format";
import { inspectionKindOf } from "@/lib/inspection";
import { badgeOf } from "@/lib/qc-report-data";
import { createClient } from "@/lib/supabase/server";

type Row = {
  id: string; kind: "sheet" | "inspection"; ref_no: string; verdict: string; summary: string; created_at: string; created_by: string; line_id: string; order_id: string;
  orders: { order_no: string } | null; order_lines: { style: string; factory_id: string | null } | null; qc_checks: { kind: string; checked_on: string; cancelled_at: string | null } | null;
};
const KINDS = [{ key: "", label: "All" }, { key: "inspection", label: "Inspections" }, { key: "sheet", label: "Comment sheets" }];

// Every comment sheet and inspection report Quality has written, newest first: find one by its ref, order, style or
// factory, open it to download or share again. The reports themselves are written from an order's QC tab.
export default async function QcReportsPage({ searchParams }: PageProps<"/qc-reports">) {
  const me = await getMe();
  if (!canEnterDone(me?.role) || !me?.companyId) redirect("/?denied=1");
  const sp = await searchParams;
  const kind = KINDS.some((k) => k.key === sp.kind) ? String(sp.kind ?? "") : "";
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 60) : "";
  const supabase = await createClient();
  let query = supabase.from("qc_reports")
    .select("id, kind, ref_no, verdict, summary, created_at, created_by, line_id, order_id, orders(order_no), order_lines(style, factory_id), qc_checks(kind, checked_on, cancelled_at)")
    .order("created_at", { ascending: false }).limit(400);
  if (kind) query = query.eq("kind", kind);
  const [{ data }, team, { data: fs }] = await Promise.all([query, loadTeam(), supabase.from("factories").select("id, name")]);
  const factory = new Map((fs ?? []).map((f) => [f.id, f.name]));
  const people = new Map(team.map((m) => [m.user_id, personName(m)]));
  const all = ((data ?? []) as unknown as Row[]).map((r) => ({
    ...r, style: r.order_lines?.style ?? "", factory: r.order_lines?.factory_id ? factory.get(r.order_lines.factory_id) ?? "" : "", orderNo: r.orders?.order_no ?? "",
  }));
  const needle = q.toLowerCase();
  const rows = needle ? all.filter((r) => [r.ref_no, r.orderNo, r.style, r.factory, r.summary].some((x) => x.toLowerCase().includes(needle))) : all;
  const month = new Date().toISOString().slice(0, 7);
  const thisMonth = all.filter((r) => r.created_at.slice(0, 7) === month && !r.qc_checks?.cancelled_at);
  const insp = thisMonth.filter((r) => r.kind === "inspection");
  const passed = insp.filter((r) => r.verdict === "pass").length;
  const href = (k: string) => `/qc-reports${k || q ? `?${new URLSearchParams({ ...(k ? { kind: k } : {}), ...(q ? { q } : {}) })}` : ""}`;

  return (
    <>
      <div className="head">
        <div className="grow">
          <h1>QC reports</h1>
          <p>
            {thisMonth.length
              ? <>This month: {thisMonth.length - insp.length} comment {thisMonth.length - insp.length === 1 ? "sheet" : "sheets"}, {insp.length} {insp.length === 1 ? "inspection" : "inspections"}{insp.length ? <>, <span className="num">{passed}</span> passed</> : null}.</>
              : "Comment sheets and inspection reports, numbered and kept with their orders."}
          </p>
        </div>
        {canRecordQc(me) && <Link href="/qc-reports/new" className="btn primary">Write a report</Link>}
      </div>

      <div className="row mb-3 flex-wrap gap-3">
        <nav className="seg" aria-label="Show">
          {KINDS.map((k) => <Link key={k.key} href={href(k.key)} aria-current={k.key === kind ? "page" : undefined} scroll={false}>{k.label}</Link>)}
        </nav>
        <form className="grow" action="/qc-reports">
          {kind && <input type="hidden" name="kind" value={kind} />}
          <input className="inp" type="search" name="q" defaultValue={q} placeholder="Find by ref, order, style or factory" aria-label="Find a report" />
        </form>
      </div>

      <section className="card">
        {rows.length === 0 ? (
          <p className="card-empty">
            {q ? `Nothing matches “${q}”.` : canRecordQc(me) ? "No reports yet. Write one from an order's QC tab, or tap Write a report." : "No reports yet. People with QC switched on write them from an order's QC tab."}
          </p>
        ) : (
          <ul className="qr-list">
            {rows.map((r) => {
              const b = badgeOf(r.kind, r.verdict);
              const what = r.kind === "sheet" ? "Comment sheet" : `${inspectionKindOf(r.qc_checks?.kind ?? "")?.label ?? ""} inspection`;
              return (
                <li key={r.id}>
                  <Link href={`/qc-reports/${r.id}`} className="qr-item">
                    <span className="qr-ref num">{r.ref_no}</span>
                    {r.qc_checks?.cancelled_at ? <span className="chip">Cancelled</span> : <span className={`chip ${b.cls}`}>{b.label}</span>}
                    <span className="qr-meta">{what} · {r.orderNo} · {r.style}{r.factory ? ` · ${r.factory}` : ""} · {dayNear(r.qc_checks?.checked_on ?? r.created_at.slice(0, 10))} · {people.get(r.created_by) ?? "Quality"}</span>
                    <span className="qr-sum">{r.summary}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <details className="howto mt-4">
        <summary>About QC reports</summary>
        <p>A comment sheet goes to the factory after a sample is checked; an inspection report after an inline, midline, final or re-check inspection. Each one is saved as that QC check on the order, with its PDF, photos and defects, so shipping, Home and the factory&apos;s record follow it. Open a report to download it again, copy it for WhatsApp, or download a copy for the buyer without the factory&apos;s name.</p>
      </details>
    </>
  );
}
