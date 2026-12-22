import Link from "next/link";
import { redirect } from "next/navigation";
import "@/components/qc-report.css";
import { canRecordQc, getMe } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

type Line = {
  id: string; style: string; colour: string | null; factory_id: string | null; position: number;
  orders: { id: string; order_no: string; buyer_po: string | null; status: string; buyers: { code: string } | null };
};

// Write a report without going through an order first: pick the style, then a comment sheet or an inspection.
// Each opens the same form as the order's QC tab, already on that style.
export default async function NewQcReportPage({ searchParams }: PageProps<"/qc-reports/new">) {
  const me = await getMe();
  if (!canRecordQc(me) || !me?.companyId) redirect("/qc-reports?denied=1");
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 60) : "";
  const supabase = await createClient();
  const { data } = await supabase.from("order_lines")
    .select("id, style, colour, factory_id, position, orders!inner(id, order_no, buyer_po, status, buyers(code))")
    .eq("company_id", me.companyId).is("removed_at", null).neq("product", "fabric").eq("orders.status", "open")
    .order("created_at", { ascending: false }).order("position").limit(500);
  const { data: fs } = await supabase.from("factories").select("id, name");
  const factory = new Map((fs ?? []).map((f) => [f.id, f.name]));
  const needle = q.toLowerCase();
  const lines = ((data ?? []) as unknown as Line[]).filter((l) => !needle || [l.style, l.colour ?? "", l.orders.order_no, l.orders.buyer_po ?? "", l.orders.buyers?.code ?? "",
    l.factory_id ? factory.get(l.factory_id) ?? "" : ""].some((x) => x.toLowerCase().includes(needle)));
  const orders = new Map<string, { o: Line["orders"]; lines: Line[] }>();
  for (const l of lines) (orders.get(l.orders.id) ?? orders.set(l.orders.id, { o: l.orders, lines: [] }).get(l.orders.id)!).lines.push(l);

  return (
    <>
      <div className="head">
        <div className="grow">
          <nav className="crumbs" aria-label="Breadcrumb"><Link href="/qc-reports">QC reports</Link><span aria-hidden>/</span><span>Write a report</span></nav>
          <h1>Write a report</h1>
          <p>Pick the style you checked. A comment sheet is for a sample; an inspection report is for bulk.</p>
        </div>
      </div>
      <form className="mb-3" action="/qc-reports/new">
        <input className="inp" type="search" name="q" defaultValue={q} placeholder="Find by order, PO, style, buyer or factory" aria-label="Find a style" />
      </form>
      <section className="card">
        {orders.size === 0 ? (
          <p className="card-empty">{q ? `No open style matches “${q}”.` : "No open orders with garment styles yet."}</p>
        ) : (
          <ul className="qr-list">
            {[...orders.values()].map(({ o, lines }) => (
              <li key={o.id} className="qr-pick">
                <p className="qr-pick-h"><span className="num font-semibold">{o.order_no}</span>{o.buyer_po ? <span className="muted"> · PO {o.buyer_po}</span> : null}{o.buyers?.code ? <span className="muted"> · {o.buyers.code}</span> : null}</p>
                <ul className="qr-pick-styles">
                  {lines.map((l) => (
                    <li key={l.id}>
                      <span className="qr-pick-name">{l.style}{l.colour ? ` · ${l.colour}` : ""}<span className="muted">{l.factory_id && factory.get(l.factory_id) ? ` · ${factory.get(l.factory_id)}` : " · no factory yet"}</span></span>
                      <span className="qr-pick-go">
                        <Link className="btn sm" href={`/orders/${o.id}/comment-sheet?line=${l.id}`}>Comment sheet</Link>
                        <Link className="btn sm" href={`/orders/${o.id}/inspection?line=${l.id}`}>Inspection</Link>
                      </span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
