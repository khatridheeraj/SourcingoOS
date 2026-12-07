import type { createClient } from "@/lib/supabase/server";
import { type CheckFactory, type CheckPaper, factoryChecks } from "@/lib/factory-checks";
import { PHOTO_BUCKET } from "@/lib/storage";

// Free mail providers: a team member's gmail.com doesn't make every gmail.com address "ours".
const PUBLIC_MAIL = /^(gmail|googlemail|yahoo|ymail|rediffmail|outlook|hotmail|live|icloud|me|proton|protonmail|zoho)\./i;

// What looks wrong in each factory's details (factoryChecks() in lib/factory-checks.ts), for the factories asked
// about, checked against every active factory and the team's own emails. Reads only; changes nothing.
export async function loadFactoryChecks(supabase: Awaited<ReturnType<typeof createClient>>, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const want = [...new Set(ids.filter(Boolean))];
  if (!want.length) return out;
  const [{ data: facs }, { data: team }, { data: co }, { data: certs }] = await Promise.all([
    supabase.from("factories").select("id, name, email, phone, gstin, pan, state, bank_name, bank_ifsc, pay_days, active"),
    supabase.from("members").select("profiles(email)"),
    supabase.from("companies").select("email").limit(1).maybeSingle(),
    supabase.from("factory_certificates").select("factory_id, kind, path").is("removed_at", null).neq("kind", "cert"),
  ]);
  const factories = ((facs ?? []) as (CheckFactory & { active: boolean })[]).filter((f) => f.active || want.includes(f.id));
  const teamEmails = [
    ...((team ?? []) as { profiles: { email: string | null } | { email: string | null }[] | null }[])
      .map((m) => (Array.isArray(m.profiles) ? m.profiles[0] : m.profiles)?.email ?? ""),
    (co as { email: string | null } | null)?.email ?? "",
  ].map((e) => e.trim().toLowerCase()).filter(Boolean);
  const teamDomains = [...new Set(teamEmails.map((e) => e.split("@")[1] ?? "").filter((d) => d && !PUBLIC_MAIL.test(d)))];
  // Each paper's file fingerprint, from storage (one listing per folder).
  const rows = (certs ?? []) as { factory_id: string; kind: string; path: string | null }[];
  const dirs = [...new Set(rows.map((c) => c.path?.slice(0, c.path.lastIndexOf("/"))).filter((x): x is string => !!x && x.includes("/")))];
  const listed = await Promise.all(dirs.map(async (d) => ((await supabase.storage.from(PHOTO_BUCKET).list(d, { limit: 500 })).data ?? [])
    .map((o) => [`${d}/${o.name}`, o.metadata?.eTag ? `${o.metadata.eTag}:${o.metadata?.size ?? ""}` : ""] as const)));
  const printOf = new Map<string, string>(listed.flat().filter(([, v]) => !!v));
  const papers: CheckPaper[] = rows.map((c) => ({ factory_id: c.factory_id, kind: c.kind, print: (c.path && printOf.get(c.path)) || null }));
  const ctx = { factories, papers, teamEmails, teamDomains };
  for (const id of want) {
    const f = factories.find((x) => x.id === id);
    if (!f) continue;
    const issues = factoryChecks(f, ctx);
    if (issues.length) out.set(id, issues);
  }
  return out;
}
