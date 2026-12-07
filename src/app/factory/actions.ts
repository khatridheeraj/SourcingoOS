"use server";

import { revalidatePath } from "next/cache";
import { getMe } from "@/lib/auth";
import { friendly } from "@/lib/errors";
import { oddYear, TNA_STEPS } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { PaperInput } from "@/components/factory-papers";
import type { Kyc } from "@/lib/factory-kyc";

export type FactoryDateInput = { line_id: string; stage: string; factory_on: string };

// The factory sends its TNA dates for one order. They are fixed once the PO is released.
export async function saveFactoryTna(orderId: string, rows: FactoryDateInput[]): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  if (rows.some((r) => (!TNA_STEPS.some((s) => s.key === r.stage) && !/^extra_[0-9a-f]{8}$/.test(r.stage)) || (r.factory_on && (!/^\d{4}-\d{2}-\d{2}$/.test(r.factory_on) || oddYear(r.factory_on))))) {
    return { error: "Enter the dates as dates." };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_factory_tna", { p_order: orderId, p_rows: rows });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}

// The factory says a step of its style is done, with photos already uploaded. Sourcingo confirms it.
export async function postStepUpdate(lineId: string, stage: string, doneOn: string, note: string, photos: string[]): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(doneOn) || oddYear(doneOn)) return { error: "Pick the date the step was done." };
  if (!photos.length) return { error: "Add at least one photo of the work." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("post_step_update", { p_line: lineId, p_stage: stage, p_done_on: doneOn, p_note: note.slice(0, 500), p_photos: photos });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}

// The factory sends a style's sample (fit, strike off, PP or size set) with photos already uploaded.
// Sourcingo checks it and sends it to the buyer.
export async function sendSample(lineId: string, stage: string, note: string, photos: string[]): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  if (!photos.length) return { error: "Add at least one photo of the sample." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("send_sample", { p_line: lineId, p_stage: stage, p_note: note.slice(0, 500), p_photos: photos });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}

// The factory accepts its PO in the panel, the same as Accept on the PO's emailed link. Reminders stop.
export async function acceptPoInPanel(orderId: string): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("factory_accept_po", { p_order: orderId });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}

// The factory's piece counts so far (cut, stitched, packed) for the styles it changed. Each is today's count for that
// style; sending again the same day replaces it.
export async function saveFactoryCounts(rows: { lineId: string; cut: number; stitched: number; packed: number }[]): Promise<{ error?: string; style?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  const supabase = await createClient();
  for (const r of rows) {
    const { error } = await supabase.rpc("post_factory_count", { p_line: r.lineId, p_cut: r.cut, p_stitched: r.stitched, p_packed: r.packed, p_note: null });
    if (error) return { error: friendly(error), style: r.lineId };
  }
  revalidatePath("/factory");
  return {};
}

// The factory asks for a new date on one step of its style, with the reason. Sourcingo agrees or says no.
export async function askNewDate(lineId: string, stage: string, newOn: string, reason: string): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(newOn) || oddYear(newOn)) return { error: "Pick the new date." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("ask_factory_date", { p_line: lineId, p_stage: stage, p_new: newOn, p_reason: reason });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}

// The factory's goods are ready: from which day, the pieces of each style, the cartons and photos of the packed goods.
export async function sendGoodsReady(orderId: string, readyOn: string, lines: { line_id: string; pieces: number }[], cartons: number, note: string, photos: string[]): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(readyOn)) return { error: "Pick the day the goods are ready: within a week back or a month ahead." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("factory_goods_ready", { p_order: orderId, p_ready_on: readyOn, p_lines: lines, p_cartons: cartons, p_note: note, p_photos: photos });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}

// The factory sends one of its certificates, with the scan already uploaded. Sourcingo checks it before it counts.
export async function saveMyCert(c: { name: string; no: string; until: string; path: string | null; fileName: string | null }): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  if (c.until && !/^\d{4}-\d{2}-\d{2}$/.test(c.until)) return { error: "Pick the date it runs out." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_factory_certificate", {
    p_factory: null, p_name: c.name.trim(), p_no: c.no.trim() || null, p_until: c.until || null, p_path: c.path, p_file_name: c.fileName,
  });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}

export async function removeMyCert(id: string): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_factory_certificate", { p_id: id });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}

// The factory's free pieces, week by week.
export async function saveMyCapacity(rows: { week: string; free: number | null }[]): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_factory_capacity", { p_factory: null, p_weeks: rows });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}

export type ProfileInput = { makes?: string[]; about?: string; address?: string; gstin?: string; people?: string; machines?: string; pieces_month?: string; photos?: string[] };

// The factory's own profile: what it makes, its people and machines, and floor photos.
export async function saveMyProfile(p: ProfileInput): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_factory_profile", { p_factory: null, p });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}

// The factory asks Sourcingo to visit from a day on.
export async function askVisit(from: string, note: string): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return { error: "Pick a day." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("ask_factory_visit", { p_from: from, p_note: note });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}

// The factory's own details (0135), from its panel. Payment terms and its name stay with Sourcingo.
export async function saveMyDetails(k: Partial<Kyc>): Promise<{ error?: string; field?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  const { pay_days: _drop, ...rest } = k;
  void _drop;
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_factory_details", { p_factory: null, p: rest });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}

// One of its papers, sent for Sourcingo to check.
export async function saveMyPaper(p: PaperInput): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "factory") return { error: "This login is not set up for a factory." };
  if (p.until && !/^\d{4}-\d{2}-\d{2}$/.test(p.until)) return { error: "Pick the date it runs out." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("save_factory_document", {
    p_factory: null, p_kind: p.kind, p_no: p.no || null, p_until: p.until || null, p_path: p.path, p_file_name: p.fileName,
  });
  if (error) return { error: friendly(error) };
  revalidatePath("/factory");
  return {};
}
