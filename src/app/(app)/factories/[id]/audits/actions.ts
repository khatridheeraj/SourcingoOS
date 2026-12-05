"use server";

import { revalidatePath } from "next/cache";
import { getMe } from "@/lib/auth";
import { friendly } from "@/lib/errors";
import { AUDITORS, type AuditPhoto, type AuditResult } from "@/lib/factory-audit";
import { createClient } from "@/lib/supabase/server";

const ID = /^[0-9a-f-]{36}$/i;

function done(factoryId: string, auditId?: string) {
  revalidatePath(`/factories/${factoryId}`);
  if (auditId) revalidatePath(`/factories/${factoryId}/audits/${auditId}`);
  revalidatePath("/factories/onboarding");
  revalidatePath("/today");
}

// Saves a whole audit: its photos are already in the audit's folder. The database checks it all again, recounts the
// score and the critical Nos, numbers it and saves all or nothing.
export async function saveAudit(factoryId: string, auditId: string, p: Record<string, unknown>, photos: AuditPhoto[], actions: { what: string; due_on: string }[]):
  Promise<{ error?: string; id?: string; ref?: string }> {
  const me = await getMe();
  if (!me?.companyId || !AUDITORS.includes(me.role ?? "")) return { error: "Only the owner, a manager, a merchandiser or Quality can write a factory audit." };
  if (!ID.test(factoryId) || !ID.test(auditId)) return { error: "Reload the page and try again." };
  const prefix = `${me.companyId}/factory-audits/${factoryId}/${auditId}/`;
  if (!photos.every((x) => x.path.startsWith(prefix) && !x.path.includes(".."))) return { error: "Those photos didn't upload properly. Take them again." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("save_factory_audit", { p_id: auditId, p_factory: factoryId, p, p_photos: photos, p_actions: actions });
  if (error) return { error: friendly(error) };
  done(factoryId);
  const r = data as { id: string; ref_no: string };
  return { id: r.id, ref: r.ref_no };
}

// The owner's decision on an audit (approve, approve with conditions with a trial cap, or not approved).
export async function decideAudit(factoryId: string, auditId: string, decision: AuditResult, note: string, cap: number | null): Promise<{ error?: string }> {
  const me = await getMe();
  if (me?.role !== "owner") return { error: "Only the owner decides on a factory audit." };
  if (!ID.test(factoryId) || !ID.test(auditId)) return { error: "Reload the page and try again." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("decide_factory_audit", { p_audit: auditId, p_decision: decision, p_note: note.trim().slice(0, 500) || null, p_trial_cap: cap });
  if (error) return { error: friendly(error) };
  done(factoryId, auditId);
  return {};
}

export async function cancelAudit(factoryId: string, auditId: string, reason: string): Promise<{ error?: string }> {
  const me = await getMe();
  if (!AUDITORS.includes(me?.role ?? "")) return { error: "Only the owner or the person who wrote the audit can take it back." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cancel_factory_audit", { p_audit: auditId, p_reason: reason.trim().slice(0, 300) });
  if (error) return { error: friendly(error) };
  done(factoryId, auditId);
  return {};
}

export async function tickAction(factoryId: string, auditId: string, actionId: string, isDone: boolean): Promise<{ error?: string }> {
  const me = await getMe();
  if (!AUDITORS.includes(me?.role ?? "")) return { error: "Only the owner, a manager, a merchandiser or Quality can tick off a corrective action." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("tick_audit_action", { p_action: actionId, p_done: isDone });
  if (error) return { error: friendly(error) };
  done(factoryId, auditId);
  return {};
}
