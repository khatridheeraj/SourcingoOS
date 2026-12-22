import { NO_COMPANY } from "@/lib/names";
import Link from "next/link";
import { redirect } from "next/navigation";
import { can, canEditOrders, getMe } from "@/lib/auth";
import { profileScore } from "@/lib/buyer-profile";
import { loadBuyerFiles } from "@/lib/buyer-profile-load";
import { loadBuyers } from "@/lib/data";
import { fetchAll } from "@/lib/fetch-all";
import { createClient } from "@/lib/supabase/server";
import { AddBuyerButton, BuyerList } from "./buyer-list";

export default async function BuyersPage() {
  const me = await getMe();
  if (!canEditOrders(me?.role)) redirect("/?denied=1");
  const supabase = await createClient();
  // Open orders are read page by page, so counts past 1,000 orders stay right.
  const owner = me?.role === "owner";
  const seeBuyers = can(me, "buyers");
  const [buyers, { data: open }, { data: senders }, files] = await Promise.all([
    loadBuyers(),
    fetchAll((a, z) => supabase.from("orders").select("buyer_id").eq("company_id", me?.companyId ?? NO_COMPANY).eq("status", "open").order("id").range(a, z)),
    owner ? supabase.rpc("buyer_po_senders") : Promise.resolve({ data: null }),
    seeBuyers ? loadBuyerFiles(supabase) : Promise.resolve(null),
  ]);
  // How complete each buyer's details are, for people with Buyer details.
  const scores: Record<string, { pct: number; ready: boolean; missing: number }> = {};
  for (const [id, f] of files ?? []) {
    const s = profileScore(f.profile, f.basics, f.docs);
    scores[id] = { pct: s.pct, ready: s.ready, missing: s.missing.length };
  }
  const openOrders: Record<string, number> = {};
  for (const o of open) openOrders[o.buyer_id] = (openOrders[o.buyer_id] ?? 0) + 1;
  return (
    <>
      <div className="head">
        <div className="grow">
          <h1>Buyers</h1>
          <p>The team sees buyers by name. Factory logins never see buyers.</p>
        </div>
        <div className="head-acts">
          <Link className="btn" href="/buyers/updates">Weekly updates</Link>
          {owner && <AddBuyerButton />}
        </div>
      </div>
      <BuyerList buyers={buyers} owner={owner} scores={seeBuyers ? scores : null} openOrders={openOrders} senders={(senders ?? {}) as Record<string, string[]>} />
    </>
  );
}
