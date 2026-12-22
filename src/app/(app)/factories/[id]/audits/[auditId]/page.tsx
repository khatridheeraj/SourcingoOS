import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import "@/components/qc-report.css";
import "../audit.css";
import { AuditDecision } from "@/components/audit-decision";
import { canEnterDone, getMe } from "@/lib/auth";
import type { AuditDoc } from "@/lib/audit-pdf";
import { loadTeam, personName } from "@/lib/data";
import {
  AUDITORS, CATEGORIES, stamp, CHECKLIST, claimedVsCounted, FLAG_SHORT, FLAG_WORDS, HOLIDAYS, MACHINES, mapLink, resultOf, ROLES, SECTIONS, SHOTS, TABLES,
  type Answer, type AuditResult, type Figures, type PhotoFlag,
} from "@/lib/factory-audit";
import { day, dayAtNear, todayIST } from "@/lib/format";
import { PHOTO_BUCKET } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";
import { loadCompanyHead } from "../../../../qc-reports/data";
import { ActionList, AuditPdf, TakeBack, type ToolPhoto } from "./audit-tools";

type Row = {
  id: string; factory_id: string; ref_no: string; audit_on: string; kind: string; profile: Record<string, unknown>; claimed: Figures; counted: Figures;
  checklist: { key: string; answer: Answer; remark: string | null }[]; yes_count: number; no_count: number; na_count: number; score: number | null;
  critical_nos: string[]; contract_tailors: boolean; suggested: AuditResult; strengths: string | null; recommendation: AuditResult; recommend_note: string | null;
  flags: PhotoFlag[]; decision: AuditResult | null; decision_note: string | null; trial_cap: number | null; decided_by: string | null; decided_at: string | null;
  superseded_by: string | null; created_by: string; created_at: string; cancelled_at: string | null; cancel_reason: string | null;
};
const n = (v: unknown) => (v == null || v === "" ? "–" : typeof v === "number" ? v.toLocaleString("en-IN") : String(v));

// One audit on its own page: the result and the owner's decision first, then why (score, claimed vs counted, the
// checklist's Nos), the corrective actions to tick off, the photos with where and when, and the rest of the profile.
export default async function AuditPage({ params }: PageProps<"/factories/[id]/audits/[auditId]">) {
  const { id, auditId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(auditId)) notFound();
  const me = await getMe();
  if (!canEnterDone(me?.role) || !me?.companyId) redirect("/?denied=1");
  const supabase = await createClient();
  const [{ data: a }, { data: f }, { data: photoRows }, { data: actionRows }, { data: newer }, team, company] = await Promise.all([
    supabase.from("factory_audits").select("*").eq("id", auditId).eq("factory_id", id).maybeSingle(),
    supabase.from("factories").select("name, city").eq("id", id).maybeSingle(),
    supabase.from("factory_audit_photos").select("shot, path, lat, lng, accuracy, taken_at, from_gate, from_last_gate, flags").eq("audit_id", auditId).order("position"),
    supabase.from("factory_audit_actions").select("id, what, due_on, done_on").eq("audit_id", auditId).order("position"),
    supabase.from("factory_audits").select("id, ref_no").eq("factory_id", id).is("cancelled_at", null).gt("created_at", "1970-01-01").order("audit_on", { ascending: false }).order("created_at", { ascending: false }).limit(1),
    loadTeam(),
    loadCompanyHead(supabase, me.companyId),
  ]);
  if (!a || !f) notFound();
  const r = a as unknown as Row;
  const today = todayIST();
  const who = (uid: string | null) => { const m = team.find((x) => x.user_id === uid); return m ? personName(m) : ""; };
  const latest = (newer ?? [])[0];
  const isLatest = !r.cancelled_at && latest?.id === r.id;
  const owner = me.role === "owner";
  const photos = (photoRows ?? []) as { shot: string; path: string; lat: number | null; lng: number | null; accuracy: number | null; taken_at: string; from_gate: number | null; from_last_gate: number | null; flags: PhotoFlag[] }[];
  const { data: signed } = photos.length ? await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(photos.map((p) => p.path), 3600) : { data: [] };
  const url = new Map((signed ?? []).filter((x) => x.signedUrl).map((x) => [x.path, x.signedUrl]));
  const actions = (actionRows ?? []) as { id: string; what: string; due_on: string; done_on: string | null }[];
  const pct = r.score == null ? null : Math.floor(Number(r.score) * 100 + 1e-9);
  const shown = r.decision ? resultOf(r.decision)! : null;
  const rec = resultOf(r.recommendation)!;
  const p = r.profile;
  const crew = (p.crew ?? {}) as Record<string, { own: number | null; contract: number | null }>;
  const machines = (p.machines ?? {}) as Record<string, number | null>;
  const tables = (p.tables ?? {}) as Record<string, { qty: number | null; length: number | null; width: number | null }>;
  const byKey = new Map(r.checklist.map((x) => [x.key, x]));
  const noes = CHECKLIST.filter((pt) => byKey.get(pt.key)?.answer === "no");
  const doc: AuditDoc = {
    refNo: r.ref_no, factory: f.name, city: f.city ?? "", auditOn: r.audit_on, kind: r.kind, auditor: who(r.created_by), profile: p, claimed: r.claimed, counted: r.counted,
    checklist: r.checklist, yes: r.yes_count, no: r.no_count, na: r.na_count, pct, criticalNos: r.critical_nos, contractTailors: r.contract_tailors, suggested: r.suggested,
    strengths: r.strengths ?? "", recommendation: r.recommendation, recommendNote: r.recommend_note ?? "", flags: r.flags, decision: r.decision, decisionNote: r.decision_note ?? "",
    trialCap: r.trial_cap, decidedOn: r.decided_at ? r.decided_at.slice(0, 10) : null, decidedBy: who(r.decided_by), actions,
    cancelled: r.cancelled_at ? r.cancel_reason ?? "taken back" : null,
  };
  const toolPhotos: ToolPhoto[] = photos.filter((x) => url.has(x.path)).map((x) => ({ url: url.get(x.path)!, shot: x.shot, taken_at: x.taken_at, lat: x.lat, lng: x.lng, accuracy: x.accuracy, flags: x.flags }));
  const canTakeBack = !r.cancelled_at && (owner || (r.created_by === me.id && AUDITORS.includes(me.role ?? "")));
  const clock = stamp;

  return (
    <>
      <div className="head">
        <div className="grow min-w-0">
          <nav className="crumbs" aria-label="Breadcrumb"><Link href="/factories?view=list">Factories</Link><span aria-hidden>/</span><Link href={`/factories/${id}#audit`}>{f.name}</Link><span aria-hidden>/</span><span>{r.ref_no}</span></nav>
          <h1 className="num">{r.ref_no}</h1>
          <p>{r.kind === "re" ? "Re-audit" : "Audit"} of {f.name} · {day(r.audit_on)} · {who(r.created_by) || "the team"}</p>
        </div>
      </div>
      {r.cancelled_at && <p className="warnbox mb-4">Taken back {dayAtNear(r.cancelled_at, today)}: {r.cancel_reason}. It no longer counts, and its verification went with it.</p>}
      {!r.cancelled_at && !isLatest && <p className="warnbox mb-4">A newer audit of this factory is the one that counts: <Link className="link" href={`/factories/${id}/audits/${latest?.id}`}>{latest?.ref_no}</Link>.</p>}

      <section className="card" aria-labelledby="fa-res">
        <div className="qr-doc">
          <div className="fa-hero">
            <span className={`chip ${shown ? shown.cls : "warn"}`}>{shown ? shown.label : "Awaiting the owner"}</span>
            <span className="fa-score num" id="fa-res">{pct == null ? "–" : `${pct}%`}</span>
            <span className="muted num text-[13px]">Yes {r.yes_count} · No {r.no_count} · N.A. {r.na_count}</span>
          </div>
          <p className="m-0 text-[14px]">
            Checklist suggests <b>{resultOf(r.suggested)!.label}</b>. {who(r.created_by) || "The auditor"} recommends <b>{rec.label}</b>{r.recommend_note ? `: ${r.recommend_note}` : "."}
            {r.decision && <> Owner: <b>{shown!.label}</b>{r.decided_at ? ` ${dayAtNear(r.decided_at, today)}` : ""}{r.trial_cap ? `, trial POs up to ${r.trial_cap.toLocaleString("en-IN")} pcs until full approval` : ""}{r.decision_note ? `. ${r.decision_note}` : "."}</>}
          </p>
          {r.critical_nos.length > 0 && <p className="m-0 text-[13.5px] font-semibold text-bad">Critical No: {r.critical_nos.map((k) => CHECKLIST.find((x) => x.key === k)?.label ?? k).join("; ")}.</p>}
          {r.contract_tailors && <p className="m-0 text-[13px] text-warn">More than half the tailors are on contract, so the most it could suggest is Approved with conditions.</p>}
          {r.flags.length > 0 && (
            <div className="warnbox m-0" role="status"><b>Check the photos.</b> {r.flags.map((x) => FLAG_WORDS[x] ?? x).join(" ")}</div>
          )}
          {owner && isLatest && (
            <div className="flex flex-col gap-2 border-t pt-4" style={{ borderColor: "var(--line)" }}>
              <h2 className="m-0 text-[16px] font-semibold">{r.decision ? "Change your decision" : "Your decision"}</h2>
              <AuditDecision factoryId={id} auditId={r.id} factory={f.name} recommendation={r.recommendation} criticalNos={r.critical_nos.length} current={r.decision} currentCap={r.trial_cap} />
            </div>
          )}
          {!owner && !r.decision && isLatest && <p className="muted m-0 text-[13px]">Waiting for the owner&apos;s decision. It shows on the owner&apos;s Home under Your approvals.</p>}
          <div className="qr-acts">
            <AuditPdf doc={doc} company={company} photos={toolPhotos} />
            <Link className="btn ghost" href={`/factories/${id}`}>Open the factory</Link>
          </div>
        </div>
      </section>

      <section className="card" aria-labelledby="fa-acts">
        <header className="card-h"><div><h2 id="fa-acts">Corrective actions</h2><p>The factory sees these with their dates on its own page, and the result. Nothing else.</p></div></header>
        <ActionList factoryId={id} auditId={r.id} actions={actions} canTick={!r.cancelled_at && AUDITORS.includes(me.role ?? "")} today={today} />
      </section>

      <section className="card" aria-labelledby="fa-vs">
        <header className="card-h"><div><h2 id="fa-vs">What it said, what we counted</h2></div></header>
        <div className="overflow-x-auto p-4 pt-2">
          <table className="fa-vs">
            <thead><tr><th>Figure</th><th>It said</th><th>Counted</th><th>Gap</th></tr></thead>
            <tbody>{claimedVsCounted(r.claimed, r.counted).map((x) => (
              <tr key={x.key}><td>{x.label}</td><td className="num">{n(x.claimed)}</td><td className="num font-semibold">{n(x.counted)}</td>
                <td className={`num ${x.short ? "text-bad font-semibold" : ""}`}>{x.gap == null ? "–" : `${x.gap > 0 ? "+" : ""}${x.gap.toLocaleString("en-IN")}${x.gapPct != null ? ` (${x.gapPct}%)` : ""}`}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </section>

      <section className="card" aria-labelledby="fa-cl">
        <header className="card-h"><div><h2 id="fa-cl">Checklist</h2><p>{noes.length ? `${noes.length} answered No, with the auditor's remarks.` : "No point answered No."}</p></div></header>
        <ul className="fa-checks">
          {SECTIONS.map((sec) => [
            <li key={sec} className="fa-sec" aria-hidden>{sec}</li>,
            ...CHECKLIST.filter((pt) => pt.section === sec).map((pt) => {
              const x = byKey.get(pt.key);
              return (
                <li key={pt.key}>
                  <span className="fa-clabel">{pt.label}{pt.critical && <span className="fa-crit">CRITICAL</span>}{x?.remark && <small className="muted block text-[12.5px]">{x.remark}</small>}</span>
                  <b className={`text-[13px] ${x?.answer === "no" ? "text-bad" : x?.answer === "yes" ? "text-ok" : "muted"}`}>{x?.answer === "yes" ? "Yes" : x?.answer === "no" ? "No" : "N.A."}</b>
                </li>
              );
            }),
          ])}
        </ul>
        {r.strengths && <div className="border-t p-4 text-[14px]" style={{ borderColor: "var(--line)" }}><b>Key strengths:</b> {r.strengths}</div>}
      </section>

      <section className="card" aria-labelledby="fa-ph">
        <header className="card-h"><div><h2 id="fa-ph">Photos</h2><p>Taken in the app; each with the time and the phone&apos;s location.</p></div></header>
        <ul className="fa-shots">
          {SHOTS.map((s) => {
            const mine = photos.filter((x) => x.shot === s.key);
            return (
              <li key={s.key} className="fa-shot">
                <b className="text-[14px]">{s.label}</b>
                <div className="fa-pics" data-photos>
                  {mine.map((x) => (
                    <figure key={x.path} className={`fa-pic ${x.flags.length ? "flagged" : ""}`}>
                      {url.get(x.path)
                        // eslint-disable-next-line @next/next/no-img-element -- short-lived signed link
                        ? <a href={url.get(x.path)!} data-caption={`${r.ref_no} · ${s.label} · ${clock(x.taken_at)}`}><img src={url.get(x.path)!} alt={s.label} /></a>
                        : <div className="fa-pic-empty" aria-hidden />}
                      <figcaption className="num">
                        {clock(x.taken_at)}
                        {x.lat != null && x.lng != null && <> · <a className="link" href={mapLink(Number(x.lat), Number(x.lng))} target="_blank" rel="noreferrer">map</a> ±{x.accuracy ?? "?"} m</>}
                        {x.from_gate != null && x.shot !== "gate" && <><br />{x.from_gate.toLocaleString("en-IN")} m from the gate</>}
                        {x.from_last_gate != null && <><br />{x.from_last_gate.toLocaleString("en-IN")} m from the last audit&apos;s gate</>}
                        {x.flags.length > 0 && <><br /><span className="flag">{x.flags.map((g) => FLAG_SHORT[g] ?? g).join(", ")}</span></>}
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="card" aria-labelledby="fa-pr">
        <header className="card-h"><div><h2 id="fa-pr">Profile as counted</h2></div></header>
        <div className="qr-doc">
          <dl className="qr-facts">
            <div><dt>Makes</dt><dd>{CATEGORIES.find((x) => x.key === p.category)?.label ?? "–"}</dd></div>
            <div><dt>Weekly holiday</dt><dd>{HOLIDAYS.find((x) => x.key === p.holiday)?.label ?? "–"}</dd></div>
            <div><dt>MOQ per style</dt><dd className="num">{p.moq != null ? `${n(p.moq)} pcs` : "–"}</dd></div>
            <div><dt>Floor area</dt><dd className="num">{p.floor_area != null ? `${n(p.floor_area)} sq ft` : "–"}</dd></div>
            <div><dt>Sampling / production</dt><dd className="num">{n(p.sampling_days)} / {n(p.production_days)} days</dd></div>
            <div><dt>Payment terms expected</dt><dd>{n(p.payment_terms)}</dd></div>
            <div><dt>Brands</dt><dd>{n(p.brands)}</dd></div>
            <div><dt>Garments</dt><dd>{n(p.garments)}</dd></div>
            <div><dt>Fabrics</dt><dd>{n(p.fabrics)}</dd></div>
            <div><dt>In-house</dt><dd>{n(p.inhouse)}</dd></div>
            <div><dt>Outsourced</dt><dd>{n(p.outsourced)}</dd></div>
            <div><dt>Tables</dt><dd className="num">{TABLES.filter((t) => tables[t.key]?.qty).map((t) => `${t.label} ${tables[t.key].qty}${tables[t.key].length ? ` · ${tables[t.key].length}×${tables[t.key].width ?? "?"} ft` : ""}`).join("; ") || "–"}</dd></div>
          </dl>
          <div className="overflow-x-auto">
            <table className="qr-table">
              <thead><tr><th>Machines ({n(r.counted.machines)})</th><th className="c">Count</th></tr></thead>
              <tbody>{MACHINES.filter((m) => machines[m.key]).map((m) => <tr key={m.key}><td>{m.key === "other" && p.machines_other ? String(p.machines_other) : m.label}</td><td className="c num">{machines[m.key]}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="overflow-x-auto">
            <table className="qr-table">
              <thead><tr><th>People ({n(r.counted.people)})</th><th className="c">Own</th><th className="c">Contract</th></tr></thead>
              <tbody>{ROLES.filter((x) => crew[x.key]?.own || crew[x.key]?.contract).map((x) => (
                <tr key={x.key}><td>{x.key === "other" && p.crew_other ? String(p.crew_other) : x.label}</td><td className="c num">{crew[x.key].own ?? 0}</td>
                  <td className={`c num ${x.key === "tailors" && r.contract_tailors ? "text-bad font-semibold" : ""}`}>{crew[x.key].contract ?? 0}</td></tr>
              ))}</tbody>
            </table>
          </div>
          {canTakeBack && <div className="row"><TakeBack factoryId={id} auditId={r.id} /></div>}
        </div>
      </section>
    </>
  );
}
