import type { createClient } from "@/lib/supabase/server";
import type { PpmRead } from "@/lib/ppm";

type Db = Awaited<ReturnType<typeof createClient>>;

// The PPMs of these orders (not taken back), the styles each covered, their actions, and the styles let off a PPM.
export async function loadPpm(supabase: Db, orderIds: string[]): Promise<PpmRead> {
  if (!orderIds.length) return { meetings: [], lines: [], actions: [], waived: new Set() };
  const { data: meetings } = await supabase.from("ppm_meetings").select("id, order_id, factory_id, ref_no, held_on, outcome, cancelled_at")
    .in("order_id", orderIds).is("cancelled_at", null).order("held_on", { ascending: false }).limit(1000);
  const ids = (meetings ?? []).map((m) => m.id);
  const [{ data: lines }, { data: actions }, { data: waivers }] = await Promise.all([
    ids.length ? supabase.from("ppm_lines").select("meeting_id, line_id").in("meeting_id", ids).limit(5000) : Promise.resolve({ data: [] }),
    ids.length ? supabase.from("ppm_actions").select("id, meeting_id, done_on").in("meeting_id", ids).limit(5000) : Promise.resolve({ data: [] }),
    // Written once at go-live and copied onto lots, so the whole list is small.
    supabase.from("ppm_waivers").select("line_id").limit(5000),
  ]);
  return {
    meetings: meetings ?? [], lines: (lines ?? []) as PpmRead["lines"], actions: (actions ?? []) as PpmRead["actions"],
    waived: new Set(((waivers ?? []) as { line_id: string }[]).map((w) => w.line_id)),
  };
}
