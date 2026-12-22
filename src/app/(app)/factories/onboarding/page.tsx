import Link from "next/link";
import { redirect } from "next/navigation";
import "../[id]/audits/audit.css";
import { canEditOrders, getMe } from "@/lib/auth";
import { day, todayIST } from "@/lib/format";
import { NO_COMPANY } from "@/lib/names";
import { aboutDone } from "@/lib/onboarding";
import { type PipeAudit, pipelineStage, type Place, reaudit, STAGES, type Stage } from "@/lib/factory-pipeline";
import { createClient } from "@/lib/supabase/server";
import { FactoriesTabs } from "../factories-tabs";

type AuditRow = {
  id: string; factory_id: string; ref_no: string; audit_on: string; created_at: string; decision: PipeAudit["decision"]; decided_at: string | null;
  recommendation: PipeAudit["recommendation"]; critical_nos: string[]; trial_cap: number | null; superseded_by: string | null;
};
type Card = { id: string; name: string; place: Place };

// Factories > Onboarding: every active factory on its way to a first PO, one column per stage, with how long it has
// waited there. The stage comes only from pipelineStage() in src/lib/factory-pipeline.ts. Re-audits due sit below.
export default async function OnboardingPage() {
  const me = await getMe();
  if (!canEditOrders(me?.role)) redirect("/?denied=1");
  const supabase = await createClient();
  const company = me?.companyId ?? NO_COMPANY;
  const today = todayIST();
  const [{ data: facs }, { data: profs }, { data: audits }, { data: gapRows }, { data: agreements }] = await Promise.all([
    supabase.from("factories").select("id, name, created_at").eq("company_id", company).eq("active", true).order("name"),
    supabase.from("factory_profiles").select("factory_id, makes, people, pieces_month, photos, updated_at, visit_on, visit_booked_at, visit_asked_at").eq("company_id", company),
    supabase.from("factory_audits").select("id, factory_id, ref_no, audit_on, created_at, decision, decided_at, recommendation, critical_nos, trial_cap, superseded_by")
      .eq("company_id", company).is("cancelled_at", null).order("created_at", { ascending: false }),
    supabase.rpc("factory_gaps"),
    supabase.from("factory_certificates").select("factory_id, created_at").eq("company_id", company).eq("kind", "agreement").is("removed_at", null).neq("status", "turned_down")
      .order("created_at", { ascending: false }),
  ]);
  const prof = new Map(((profs ?? []) as { factory_id: string; makes: string[]; people: number | null; pieces_month: number | null; photos: string[]; updated_at: string; visit_on: string | null; visit_booked_at: string | null; visit_asked_at: string | null }[]).map((p) => [p.factory_id, p]));
  const missing = new Map(((gapRows ?? []) as { factory_id: string; missing: string[] }[]).map((g) => [g.factory_id, g.missing]));
  const agreedAt = new Map<string, string>();
  for (const a of (agreements ?? []) as { factory_id: string; created_at: string }[]) if (!agreedAt.has(a.factory_id)) agreedAt.set(a.factory_id, a.created_at);
  const latest = new Map<string, AuditRow>();
  const approvedOn = new Map<string, string>();
  for (const a of (audits ?? []) as AuditRow[]) {
    if (!a.superseded_by && !latest.has(a.factory_id)) latest.set(a.factory_id, a);
    if ((a.decision === "approved" || a.decision === "conditional") && (!approvedOn.has(a.factory_id) || a.audit_on > approvedOn.get(a.factory_id)!)) approvedOn.set(a.factory_id, a.audit_on);
  }

  const cards: Card[] = ((facs ?? []) as { id: string; name: string; created_at: string }[]).map((f) => {
    const p = prof.get(f.id) ?? null;
    const a = latest.get(f.id);
    const place = pipelineStage({
      createdAt: f.created_at,
      formDone: aboutDone(p ? { factory_id: f.id, makes: p.makes ?? [], people: p.people, pieces_month: p.pieces_month, photos: p.photos ?? [] } : null),
      formAt: p?.updated_at ?? null, visitOn: p?.visit_on ?? null, visitBookedAt: p?.visit_booked_at ?? null, visitAskedAt: p?.visit_asked_at ?? null,
      audit: a ? { id: a.id, refNo: a.ref_no, auditOn: a.audit_on, createdAt: a.created_at, decision: a.decision, decidedAt: a.decided_at, recommendation: a.recommendation, criticalNos: a.critical_nos.length, trialCap: a.trial_cap } : null,
      lastApprovedOn: approvedOn.get(f.id) ?? null, missing: missing.get(f.id) ?? [], agreementAt: agreedAt.get(f.id) ?? null,
    }, today);
    return { id: f.id, name: f.name, place };
  });
  const byStage = new Map<Stage, Card[]>(STAGES.map((s) => [s.key, []]));
  for (const c of cards) byStage.get(c.place.stage)!.push(c);
  for (const list of byStage.values()) list.sort((x, y) => y.place.days - x.place.days);
  // The board shows the stages on the way; Ready for POs is a count with its list folded, since nothing is owed there.
  const board = STAGES.filter((s) => s.key !== "ready");
  const ready = byStage.get("ready")!;
  const due = cards.flatMap((c) => { const r = reaudit(approvedOn.get(c.id) ?? null, today); return r ? [{ ...c, ...r }] : []; }).sort((x, y) => x.days - y.days);
  const waitTone = (s: Stage, days: number) => (days >= 14 ? "bad" : days >= 7 || (s === "owner" && days >= 2) ? "warn" : "");

  return (
    <>
      <FactoriesTabs at="onboarding" />
      <div className="head">
        <div className="grow">
          <h1>Factories</h1>
          <p className="hide-phone">New factories on their way to a first PO: form, audit, the owner&apos;s approval, the signed agreement and papers.</p>
        </div>
      </div>

      <div className="fa-board">
        {board.map((s) => {
          const list = byStage.get(s.key)!;
          return (
            <section key={s.key} className="card fa-col" aria-labelledby={`st-${s.key}`}>
              <div className="fa-col-h">
                <div className="min-w-0">
                  <h2 id={`st-${s.key}`}>{s.label}</h2>
                  <p>{s.hint}</p>
                </div>
                <b className="num text-[15px]">{list.length}</b>
              </div>
              {list.length ? list.map((c) => {
                const tone = waitTone(s.key, c.place.days);
                return (
                  <Link key={c.id} className="fa-card" href={`/factories/${c.id}${s.key === "booked" || s.key === "owner" || s.key === "book" ? "#audit" : ""}`}>
                    <b>{c.name}</b>
                    <p><i className={`why ${tone}`}>{c.place.days === 0 ? "Today" : `${c.place.days} ${c.place.days === 1 ? "day" : "days"}`}</i> · {c.place.note}</p>
                  </Link>
                );
              }) : null}
            </section>
          );
        })}
      </div>

      <section className="card mt-3" aria-labelledby="ready-h">
        <details>
          <summary className="fa-col-h cursor-pointer">
            <h2 id="ready-h">Ready for POs</h2>
            <b className="num text-[15px]">{ready.length}</b>
          </summary>
          {ready.map((c) => (
            <Link key={c.id} className="fa-card" href={`/factories/${c.id}`}><b>{c.name}</b>{c.place.note && <p>{c.place.note}</p>}</Link>
          ))}
        </details>
      </section>

      {due.length > 0 && (
        <section className="card mt-3" aria-labelledby="re-h">
          <div className="fa-col-h"><div><h2 id="re-h">Re-audit due</h2><p>A year after the last approved audit.</p></div><b className="num text-[15px]">{due.length}</b></div>
          {due.map((c) => (
            <Link key={c.id} className="fa-card" href={`/factories/${c.id}#audit`}>
              <b>{c.name}</b>
              <p className="num"><i className={`why ${c.days < 0 ? "bad" : c.days <= 14 ? "warn" : ""}`}>{c.days < 0 ? `${-c.days} days past` : c.days === 0 ? "Due today" : `In ${c.days} days`}</i> · due {day(c.due)}</p>
            </Link>
          ))}
        </section>
      )}

      <details className="howto mt-4">
        <summary>How onboarding works</summary>
        <p>A factory fills its form from its link (what it makes, people, pieces a month), and asks for a visit. We book the day, and the auditor writes the audit at the factory with photos taken in the app. The owner decides on it under Home &gt; Your approvals. After approval, the factory&apos;s signed vendor agreement and its papers go up on its page; once nothing is missing it is Ready for POs. A not-approved factory goes back to Audit to book. Days show how long a factory has waited at its stage: amber after a week, red after two.</p>
      </details>
    </>
  );
}
