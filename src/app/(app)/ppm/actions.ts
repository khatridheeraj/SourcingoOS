"use server";

import { revalidatePath } from "next/cache";
import { canEditOrders, canRecordQc, getMe, type Me } from "@/lib/auth";
import { friendly } from "@/lib/errors";
import { oddYear, todayIST, yearMsg } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import type { Outcome, PpmAction, PpmPoint } from "@/lib/ppm";

const NO = "Only the orders team and Quality record a PPM.";
const ID = /^[0-9a-f-]{36}$/i;
// The orders team, and anyone with the QC switch: Quality usually sits in the meeting.
const canHoldPpm = (me: Me | null) => !!me && (canEditOrders(me.role) || canRecordQc(me));

// The next ref number, taken before the PDF is made so it can be printed on it.
export async function reservePpmRef(): Promise<{ ref?: string; error?: string }> {
  const me = await getMe();
  if (!canHoldPpm(me)) return { error: NO };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("reserve_ppm_ref");
  if (error) return { error: friendly(error) };
  return { ref: String(data) };
}

export type PpmSave = {
  id: string; orderId: string; factoryId: string; refNo: string; heldOn: string; place: string; ourPeople: string; factoryPeople: string;
  outcome: Outcome; notes: string; lines: string[]; points: PpmPoint[]; actions: PpmAction[];
  photos: { path: string; caption: string }[]; pdfPath: string;
};

// Saves the meeting in one go: its styles, the checklist, the actions, photos and minutes (already uploaded into the
// meeting's folder). The database checks it all again and saves all or nothing.
export async function savePpm(p: PpmSave): Promise<{ error?: string; id?: string }> {
  const me = await getMe();
  if (!me?.companyId || !canHoldPpm(me)) return { error: NO };
  if (![p.id, p.orderId, p.factoryId, ...p.lines].every((x) => ID.test(x))) return { error: "Pick the factory and its styles." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.heldOn) || p.heldOn > todayIST()) return { error: "The meeting date can't be in the future." };
  if (oddYear(p.heldOn)) return { error: yearMsg(p.heldOn) };
  const bad = p.actions.find((a) => oddYear(a.due_on));
  if (bad) return { error: yearMsg(bad.due_on) };
  const prefix = `${me.companyId}/${p.orderId}/ppm/${p.id}/`;
  if (![...p.photos.map((x) => x.path), p.pdfPath].filter(Boolean).every((x) => x.startsWith(prefix) && !x.includes(".."))) return { error: "Those files didn't upload properly. Try again." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_ppm", {
    p: {
      id: p.id, order_id: p.orderId, factory_id: p.factoryId, ref_no: p.refNo, held_on: p.heldOn, place: p.place,
      our_people: p.ourPeople, factory_people: p.factoryPeople, outcome: p.outcome, notes: p.notes, lines: p.lines,
      points: p.points.map((x) => ({ key: x.key, label: x.label, status: x.status, note: x.note.trim() })),
      actions: p.actions.map((a) => ({ point: a.point ?? "", what: a.what.trim(), who: a.who, due_on: a.due_on })),
      photos: p.photos, pdf_path: p.pdfPath,
    },
  });
  if (error) return { error: friendly(error) };
  revalidatePath(`/orders/${p.orderId}`);
  revalidatePath("/today");
  return { id: String(data) };
}

// An action ticked done, or back to open.
export async function tickPpmAction(actionId: string, done: boolean, orderId: string): Promise<{ error?: string }> {
  if (!ID.test(actionId)) return { error: "That action wasn't found. Reload the page." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("tick_ppm_action", { p_action: actionId, p_done: done });
  if (error) return { error: friendly(error) };
  if (ID.test(orderId)) revalidatePath(`/orders/${orderId}`);
  revalidatePath("/today");
  return {};
}

// Takes a PPM back, with the reason: its styles wait for a PPM again.
export async function cancelPpm(id: string, reason: string, orderId: string): Promise<{ error?: string }> {
  const me = await getMe();
  if (!canEditOrders(me?.role)) return { error: "Only the orders team takes a PPM back." };
  if (!ID.test(id)) return { error: "That PPM wasn't found. Reload the page." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cancel_ppm", { p_id: id, p_reason: reason });
  if (error) return { error: friendly(error) };
  if (ID.test(orderId)) revalidatePath(`/orders/${orderId}`);
  revalidatePath("/today");
  return {};
}
