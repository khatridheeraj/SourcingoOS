import { cache } from "react";
import { redirect } from "next/navigation";
import { can as canDo, canEditOrders as canEdit, type Perms, type Role } from "@/lib/auth-roles";
import { createClient } from "@/lib/supabase/server";

export { can, canEditOrders, canEnterDone, canRecordQc, ROLES, roleLabel, type Perms, type Role } from "@/lib/auth-roles";

export type Me = { id: string; email: string; fullName: string | null; companyId: string | null; companyName: string | null; role: Role | null; perms: Perms };

// The signed-in person and the company they are working in, read once per request.
// role is null until the owner adds them to a company.
export const getMe = cache(async (): Promise<Me | null> => {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const id = data?.claims.sub;
  if (!id) return null;
  const { data: p } = await supabase.from("profiles").select("email, full_name, current_company_id").eq("id", id).maybeSingle();
  const me: Me = { id, email: p?.email ?? String(data.claims.email ?? ""), fullName: p?.full_name ?? null, companyId: null, companyName: null, role: null, perms: {} };
  if (!p?.current_company_id) return me;
  const [{ data: m }, { data: c }] = await Promise.all([
    supabase.from("members").select("role, active, perms").eq("company_id", p.current_company_id).eq("user_id", id).maybeSingle(),
    supabase.from("companies").select("name").eq("id", p.current_company_id).maybeSingle(),
  ]);
  if (!m?.active) return me;
  return { ...me, companyId: p.current_company_id, companyName: c?.name ?? null, role: m.role as Role, perms: (m.perms ?? {}) as Perms };
});

// Pages about buyers (Buyers, Buyer emails, Inquiries, Leads, statements): only for people with Buyer details.
// The database holds the same line, so this only keeps people from landing on an empty page.
export async function requireBuyerDetails(opts: { quality?: boolean } = {}) {
  const me = await getMe();
  if (opts.quality && me?.role === "quality") return me;
  if (!me || !canEdit(me.role) || !canDo(me, "buyers")) redirect("/?denied=1");
  return me;
}
