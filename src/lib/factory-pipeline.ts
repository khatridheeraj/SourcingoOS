// Factory onboarding (Dheeraj, 4 Dec 2026): form > audit > owner approval > agreement > ready for POs. This is the one
// place that decides which stage a factory is at and since when; Factories > Onboarding only draws what it says.

export type Stage = "form" | "book" | "booked" | "owner" | "agreement" | "papers" | "ready";

export const STAGES: { key: Stage; label: string; hint: string }[] = [
  { key: "form", label: "Form to complete", hint: "The factory fills what it makes, its people and pieces a month from its link." },
  { key: "book", label: "Audit to book", hint: "Book the day on the factory's page." },
  { key: "booked", label: "Audit booked", hint: "Write the audit on the factory's page during the visit." },
  { key: "owner", label: "Awaiting owner", hint: "The owner approves, approves with conditions or rejects." },
  { key: "agreement", label: "Agreement to sign", hint: "Send the vendor agreement; upload it signed on the factory's page." },
  { key: "papers", label: "Papers missing", hint: "Details or papers still missing before a PO." },
  { key: "ready", label: "Ready for POs", hint: "Audit approved, agreement signed, details and papers complete." },
];
export const stageOf = (k: Stage) => STAGES.find((s) => s.key === k)!;

export type PipeAudit = {
  id: string; refNo: string; auditOn: string; createdAt: string;
  decision: "approved" | "conditional" | "not_approved" | null; decidedAt: string | null;
  recommendation: "approved" | "conditional" | "not_approved"; criticalNos: number; trialCap: number | null;
};
export type PipeFacts = {
  createdAt: string;
  // The factory's own form (0110): what it makes, its people and pieces a month.
  formDone: boolean; formAt: string | null;
  visitOn: string | null; visitBookedAt: string | null; visitAskedAt: string | null;
  // Its latest audit not taken back, and the date of its latest audit the owner approved (fully or with conditions).
  audit: PipeAudit | null; lastApprovedOn: string | null;
  // What factory_gaps() lists as still missing, and when its signed agreement was uploaded.
  missing: string[]; agreementAt: string | null;
};
export type Place = { stage: Stage; since: string; days: number; note: string };

const AGREEMENT = "Signed vendor agreement";
// The India date of a time (or the date itself).
const dayOf = (ts: string) => (/^\d{4}-\d{2}-\d{2}$/.test(ts) ? ts : new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(ts)));
const daysFrom = (a: string, b: string) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000));
const later = (...xs: (string | null | undefined)[]) => xs.filter((x): x is string => !!x).map(dayOf).sort().at(-1)!;
const dm = (d: string) => { const [, m, dd] = d.split("-"); return `${Number(dd)} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1]}`; };

export function pipelineStage(f: PipeFacts, today: string): Place {
  const a = f.audit;
  const at = (stage: Stage, since: string, note: string): Place => ({ stage, since, days: daysFrom(since, today), note });
  if (a && a.decision === null) {
    return at("owner", dayOf(a.createdAt), a.recommendation === "not_approved" || a.criticalNos > 0
      ? `${a.refNo}: recommended not approved${a.criticalNos ? `, ${a.criticalNos} critical No` : ""}. No PO until the owner decides.`
      : `${a.refNo}: recommended ${a.recommendation === "approved" ? "approved" : "with conditions"}.`);
  }
  if (a && (a.decision === "approved" || a.decision === "conditional")) {
    const cap = a.decision === "conditional" ? `With conditions: POs up to ${a.trialCap?.toLocaleString("en-IN")} pcs. ` : "";
    if (f.missing.includes(AGREEMENT)) return at("agreement", dayOf(a.decidedAt ?? a.createdAt), `${cap}Approved ${dm(dayOf(a.decidedAt ?? a.createdAt))}; vendor agreement not uploaded yet.`);
    const since = later(a.decidedAt ?? a.createdAt, f.agreementAt);
    if (f.missing.length) return at("papers", since, `${cap}Missing: ${f.missing.join(", ")}.`);
    return at("ready", since, cap.trim());
  }
  // No audit yet, or the last one was not approved: it needs an audit (again).
  const bookedAfter = f.visitOn && f.visitBookedAt && (!a || Date.parse(f.visitBookedAt) > Date.parse(a.createdAt));
  if (bookedAfter) return at("booked", dayOf(f.visitBookedAt!), f.visitOn! < today ? `Visit was ${dm(f.visitOn!)}: write the audit.` : `Visit on ${dm(f.visitOn!)}.`);
  if (a) return at("book", dayOf(a.decidedAt ?? a.createdAt), `${a.refNo} not approved. Re-audit once its corrective actions are done.`);
  if (f.formDone) return at("book", dayOf(f.visitAskedAt ?? f.formAt ?? f.createdAt), f.visitAskedAt ? "The factory asked for a visit." : "Form done.");
  return at("form", dayOf(f.createdAt), "Send the factory its link to fill the form.");
}

// A factory is audited again a year after its last approved audit.
export function reauditDue(lastApprovedOn: string): string {
  const [y, m, d] = lastApprovedOn.split("-").map(Number);
  const next = new Date(Date.UTC(y + 1, m - 1, d));
  // 29 Feb rolls to 1 Mar.
  return next.toISOString().slice(0, 10);
}
// When the re-audit is due and how many days away (negative once overdue); shown within 60 days of it.
export function reaudit(lastApprovedOn: string | null, today: string): { due: string; days: number } | null {
  if (!lastApprovedOn) return null;
  const due = reauditDue(lastApprovedOn);
  const days = Math.round((Date.parse(due) - Date.parse(today)) / 86_400_000);
  return days <= 60 ? { due, days } : null;
}
