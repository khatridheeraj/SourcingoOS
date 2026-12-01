import type { CompanyHead } from "@/lib/report-pdf";
import type { createClient } from "@/lib/supabase/server";

type Db = Awaited<ReturnType<typeof createClient>>;

// The company as it prints on QC reports: its legal name, address, GSTIN, phone and email from the company record.
export async function loadCompanyHead(supabase: Db, companyId: string): Promise<CompanyHead> {
  const { data: c } = await supabase.from("companies").select("name, legal_name, address, gstin, phone, email").eq("id", companyId).maybeSingle();
  return {
    name: c?.legal_name || c?.name || "Sourcingo", address: c?.address ?? "", gstin: c?.gstin ?? "", phone: c?.phone ?? "", email: c?.email ?? "",
  };
}

export type ReportStyle = {
  id: string; style: string; colour: string; qty: number; factory: string; product: string;
  // The factory's latest piece counts for the style, to fill the inspection's quantities.
  cut: number | null; packed: number | null;
};
export type ReportOrder = { id: string; orderNo: string; buyerPo: string; buyerCode: string; status: string; styles: ReportStyle[] };

// An order and its garment styles, as a QC report needs them (factory names for the team's copy; buyer by code).
export async function loadReportOrder(supabase: Db, orderId: string): Promise<ReportOrder | null> {
  const { data: o } = await supabase.from("orders")
    .select("id, order_no, buyer_po, buyer_id, status, order_lines(id, style, colour, qty, factory_id, position, product, removed_at)")
    .eq("id", orderId).maybeSingle();
  if (!o) return null;
  const lines = ((o.order_lines ?? []) as { id: string; style: string; colour: string | null; qty: number; factory_id: string | null; position: number; product: string; removed_at: string | null }[])
    .filter((l) => !l.removed_at && l.product !== "fabric").sort((a, z) => a.position - z.position);
  const factoryIds = [...new Set(lines.map((l) => l.factory_id).filter((x): x is string => !!x))];
  const [{ data: b }, { data: fs }, { data: counts }] = await Promise.all([
    supabase.from("buyers").select("code").eq("id", o.buyer_id).maybeSingle(),
    factoryIds.length ? supabase.from("factories").select("id, name").in("id", factoryIds) : Promise.resolve({ data: [] as { id: string; name: string }[] }),
    lines.length ? supabase.from("factory_counts").select("line_id, cut, packed, counted_on").in("line_id", lines.map((l) => l.id)).order("counted_on", { ascending: false })
      : Promise.resolve({ data: [] as { line_id: string; cut: number; packed: number; counted_on: string }[] }),
  ]);
  const factory = new Map((fs ?? []).map((f) => [f.id, f.name]));
  const latest = new Map<string, { cut: number; packed: number }>();
  for (const c of counts ?? []) if (!latest.has(c.line_id)) latest.set(c.line_id, { cut: c.cut, packed: c.packed });
  return {
    id: o.id, orderNo: o.order_no, buyerPo: o.buyer_po ?? "", buyerCode: b?.code ?? "", status: o.status,
    styles: lines.map((l) => ({
      id: l.id, style: l.style, colour: l.colour ?? "", qty: Number(l.qty) || 0, factory: l.factory_id ? factory.get(l.factory_id) ?? "" : "", product: l.product,
      cut: latest.get(l.id)?.cut ?? null, packed: latest.get(l.id)?.packed ?? null,
    })),
  };
}
