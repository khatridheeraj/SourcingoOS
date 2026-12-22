import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { can, canEditOrders, canEnterDone, getMe } from "@/lib/auth";
import { FactoryKycCard } from "@/components/factory-kyc-card";
import { loadFactoryChecks } from "@/lib/factory-checks-load";
import type { PaperRow } from "@/components/factory-papers";
import { type Gaps, type Kyc, maskAccount } from "@/lib/factory-kyc";
import { BUYER_SHOWS, buyerLine, factoryRecord, LEVEL_WORDS, MIN_CHECKS, MIN_SHIPMENTS, MIN_STEPS, type RecordFacts } from "@/lib/factory-record";
import { day, money, qty, todayIST } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { CapacityWeeks } from "@/components/capacity-weeks";
import { type CertRow, FactoryCerts } from "@/components/factory-certs";
import type { FactoryCap } from "@/lib/capacity";
import { leadFor, leadLine, type LeadRow, MIN_LEAD_ORDERS } from "@/lib/lead-time";
import { PHOTO_BUCKET } from "@/lib/storage";
import type { DefectStats } from "@/lib/defects";
import { FactoryProfileCard } from "@/components/factory-profile";
import { type FactoryProfile, onboardingSteps, readyLine, visitState } from "@/lib/onboarding";
import { addDays } from "@/lib/buyer-week";
import { FactoryLink } from "../factory-link";
import { bookVisit, checkCert, removeCert, saveCapacity, saveCert, saveDetails, savePaper, saveProfile } from "./actions";
import { AUDITORS, resultOf } from "@/lib/factory-audit";
import { reaudit } from "@/lib/factory-pipeline";
import { KycWaiver } from "@/components/kyc-waiver";
import { type Waiver, waiverState } from "@/lib/factory-waiver";
import { loadTeam, personName } from "@/lib/data";

// One factory's record: what it has earned on its orders with us, and what our own visit confirmed.
// The same numbers drive its panel and the line buyers read under their PO, so this page is the one place they're explained.
export default async function FactoryRecordPage({ params }: PageProps<"/factories/[id]">) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const me = await getMe();
  if (!canEnterDone(me?.role)) redirect("/?denied=1");
  const supabase = await createClient();
  const [{ data }, { data: certRows }, { data: capRows }, { data: leadRows }, { data: kinds }, { data: defRow }, { data: rateRows }, { data: profRow }, { data: facRow }, { data: gapRows }, { data: auditRows }, { data: waiverRows }] = await Promise.all([
    supabase.rpc("factory_records", { p_factory: id }),
    supabase.from("factory_certificates").select("id, kind, name, cert_no, valid_until, path, file_name, status, status_note, from_factory")
      .eq("factory_id", id).is("removed_at", null).order("name").order("created_at"),
    supabase.rpc("factory_capacity", { p_factory: id, p_weeks: 8 }),
    supabase.rpc("lead_times"),
    // What it mostly makes, so the lead time quoted is for the right kind of goods.
    supabase.from("order_lines").select("product").eq("factory_id", id).is("removed_at", null).limit(500),
    // The defects our checks find most on its styles, and how buyers rated the orders it made.
    supabase.rpc("defect_stats", { p_factory: id, p_days: 365 }),
    supabase.rpc("factory_ratings", { p_factory: id }),
    // Its own profile and visit (0110), and its contact for the panel link.
    supabase.from("factory_profiles").select("factory_id, makes, about, address, gstin, people, machines, pieces_month, photos, visit_from, visit_note, visit_asked_at, visit_on")
      .eq("factory_id", id).maybeSingle(),
    // Its full details (0135) and what is still missing before it can have a PO.
    supabase.from("factories").select("name, notes, active, phone, email, legal_name, gstin, no_gst_reason, pan, udyam_no, address, city, state, pin, contact_name, whatsapp, bank_holder, bank_account, bank_ifsc, bank_name, pay_days, bank_changed_at")
      .eq("id", id).maybeSingle(),
    supabase.rpc("factory_gaps", { p_factory: id }),
    // Its audits (0146), newest first. Taken-back ones stay on the audit's own page only.
    supabase.from("factory_audits").select("id, ref_no, audit_on, score, recommendation, decision, decided_at, trial_cap, flags, superseded_by")
      .eq("factory_id", id).is("cancelled_at", null).order("audit_on", { ascending: false }).order("created_at", { ascending: false }).limit(10),
    // The owner's acceptance with papers pending (0151), if one is open.
    supabase.from("factory_kyc_waivers").select("id, factory_id, reason, until_on, missing, granted_by, granted_at, ended_at, ended_how")
      .eq("factory_id", id).is("ended_at", null).limit(1),
  ]);
  const fac = (facRow ?? {}) as Record<string, string | number | boolean | null>;
  const gaps = ((gapRows ?? []) as Gaps[])[0] ?? { factory_id: id, missing: [], total: 15 };
  const seesBank = can(me, "money");
  const str = (k: string) => (fac[k] == null ? "" : String(fac[k]));
  const details: Kyc = {
    legal_name: str("legal_name"), gstin: str("gstin") || (profRow as { gstin?: string | null } | null)?.gstin || "", no_gst_reason: str("no_gst_reason"),
    pan: str("pan"), udyam_no: str("udyam_no"), address: str("address") || (profRow as { address?: string | null } | null)?.address || "", city: str("city"),
    state: str("state"), pin: str("pin"), contact_name: str("contact_name"), phone: str("phone"), whatsapp: str("whatsapp"), email: str("email"),
    bank_holder: str("bank_holder"), bank_account: seesBank ? str("bank_account") : "", bank_ifsc: str("bank_ifsc"), bank_name: str("bank_name"), pay_days: str("pay_days"),
  };
  const profile: FactoryProfile = (profRow as FactoryProfile | null) ?? { factory_id: id, makes: [], photos: [] };
  const topDefects = ((defRow as DefectStats | null)?.top ?? []).slice(0, 5);
  const ratings = (rateRows ?? []) as { order_id: string; order_no: string; score: number; comment: string | null; created_at: string }[];
  const avgRating = ratings.length ? Math.round((ratings.reduce((a, r) => a + r.score, 0) / ratings.length) * 10) / 10 : null;
  const f = ((data ?? []) as RecordFacts[])[0];
  if (!f) notFound();
  const allPapers = (certRows ?? []) as (Omit<CertRow, "url"> & { path: string | null; kind: string })[];
  const rawCerts = allPapers.filter((c) => c.kind === "cert");
  const rawPapers = allPapers.filter((c) => c.kind !== "cert");
  const paths = [...profile.photos, ...allPapers.map((c) => c.path).filter((x): x is string => !!x)];
  const { data: signed } = paths.length ? await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(paths, 3600) : { data: [] };
  const urlOf = new Map((signed ?? []).filter((x) => x.signedUrl).map((x) => [x.path, x.signedUrl]));
  const certs: CertRow[] = rawCerts.map(({ path, ...c }) => ({ ...c, url: path ? urlOf.get(path) ?? null : null }));
  // The same file uploaded as two papers (7 Dec 2026: one WhatsApp photo went up as the GST certificate, PAN card,
  // cancelled cheque and agreement alike): storage knows each file's fingerprint, so the page says which match.
  const dirs = [...new Set(rawPapers.map((c) => c.path?.slice(0, c.path.lastIndexOf("/"))).filter((x): x is `${string}/${string}` => !!x && x.includes("/")))];
  const listed = await Promise.all(dirs.map(async (d) => ((await supabase.storage.from(PHOTO_BUCKET).list(d, { limit: 200 })).data ?? [])
    .map((o) => [`${d}/${o.name}`, `${o.metadata?.eTag ?? ""}:${o.metadata?.size ?? ""}`] as const)));
  const printOf = new Map<string, string>(listed.flat().filter(([, v]) => v.length > 2));
  const papers = rawPapers.map(({ path, ...c }) => {
    const print = path ? printOf.get(path) : undefined;
    const twin = print ? rawPapers.find((o) => o.kind !== c.kind && o.path && printOf.get(o.path) === print) : undefined;
    return { ...c, url: path ? urlOf.get(path) ?? null : null, sameAs: twin?.kind ?? null };
  }) as unknown as PaperRow[];
  const editsOrders = canEditOrders(me?.role);
  // What looks wrong in its filled-in details: the team's inbox as its email, 1-day terms, one file as every paper.
  const checks = (await loadFactoryChecks(supabase, [id])).get(id) ?? [];
  const cap = ((capRows ?? []) as FactoryCap[])[0];
  const fabricCount = ((kinds ?? []) as { product: string }[]).filter((k) => k.product === "fabric").length;
  const product = fabricCount * 2 > (kinds ?? []).length ? "fabric" : "garment";
  const lead = leadFor((leadRows ?? []) as LeadRow[], id, product);
  const today = todayIST();
  const r = factoryRecord(f, today);
  const canVerify = ["owner", "manager", "merchandiser", "quality"].includes(me?.role ?? "");
  const folder = `${me?.companyId}/factory-files/${id}/certs`;
  const levelCls = r.level === "watch" ? "warn" : r.level === "strong" ? "ok" : "";
  const counted = f.steps_finished + f.steps_overdue;
  const forBuyer = buyerLine(f, r);
  const verifiedOn = f.verified?.visited_on ?? null;
  const steps = onboardingSteps(profile, !!cap?.weeks.some((x) => x.free != null && x.said_at && x.said_at.slice(0, 10) >= addDays(today, -21)), verifiedOn, today);
  const audits = (auditRows ?? []) as { id: string; ref_no: string; audit_on: string; score: number; recommendation: string; decision: string | null; decided_at: string | null; trial_cap: number | null; flags: string[]; superseded_by: string | null }[];
  const latest = audits.find((a) => !a.superseded_by) ?? null;
  const lastApproved = audits.find((a) => a.decision === "approved" || a.decision === "conditional");
  const due = reaudit(lastApproved?.audit_on ?? null, today);
  const canAudit = AUDITORS.includes(me?.role ?? "");
  const canLink = ["owner", "manager", "merchandiser", "accounts"].includes(me?.role ?? "");
  const since = f.since ? day(f.since).replace(/^\d+ /, "") : null;
  const waiver = waiverState((waiverRows ?? []) as Waiver[], id, today);
  const grantor = waiver.kind === "active" ? (await loadTeam()).find((m) => m.user_id === waiver.w.granted_by) : undefined;

  return (
    <>
      <div className="head">
        <div className="grow">
          <nav className="crumbs" aria-label="Back"><Link href="/factories?view=list">Factories</Link><span aria-hidden>/</span><span>Record</span></nav>
          <div className="row">
            <h1>{f.name}</h1>
            {r.level !== "new" && <span className={`chip ${levelCls}`}>{LEVEL_WORDS[r.level]}</span>}
            {r.visit?.current && <span className="chip">Verified {day(r.visit.on)}</span>}
            {f.orders === 0 && <span className="muted text-[13px]">{readyLine(steps)}</span>}
          </div>
          <p className="num">
            {[f.city, since && `with us since ${since}`, `${f.orders} ${f.orders === 1 ? "order" : "orders"}`,
              f.pieces_shipped ? `${qty(f.pieces_shipped)} pcs shipped` : ""].filter(Boolean).join(" · ")}
          </p>
        </div>
        {canLink && <FactoryLink factoryId={id} name={f.name ?? ""} phone={str("phone") || null} />}
      </div>

      {r.watch.length > 0 && (
        <div className="warnbox" role="status"><b>Watch this factory.</b> {r.watch.join(". ")}.</div>
      )}

      <FactoryKycCard details={details} gaps={gaps} papers={papers} folder={folder} mode="team" canEdit={editsOrders} today={today} checks={checks}
        extras={editsOrders ? { name: str("name") || (f.name ?? ""), notes: str("notes"), active: fac.active !== false } : undefined}
        maskedAccount={!seesBank && fac.bank_account ? maskAccount(String(fac.bank_account)) : undefined} bankChangedAt={str("bank_changed_at") || null}
        ask={canLink ? <FactoryLink factoryId={id} name={f.name ?? ""} phone={str("whatsapp") || str("phone") || null} email={str("email") || null} missing={gaps.missing} seePage={false} /> : null}
        actions={{ save: saveDetails.bind(null, id), savePaper: savePaper.bind(null, id), checkPaper: checkCert.bind(null, id) }}
        waiver={{ accepted: waiver.kind === "active", node: <KycWaiver factoryId={id} factory={f.name ?? "the factory"} state={waiver} owner={me?.role === "owner"} by={grantor ? personName(grantor) : undefined} /> }} />

      <section className="kpis" aria-label="Its record">
        <Kpi label="Steps on time" value={r.onTime} unit="%" tone={r.onTime != null && r.onTime < 70 ? "warn" : ""}
          detail={r.onTime != null ? `${f.steps_on_time} of ${counted}${f.steps_overdue ? ` · ${f.steps_overdue} open past target` : ""}` : `Shows after ${MIN_STEPS} steps (${counted} so far)`} />
        <Kpi label="Final QC passed first time" value={r.firstPass} unit="%" tone={r.firstPass != null && r.firstPass < 75 ? "warn" : ""}
          detail={r.firstPass != null ? `${f.final_first_pass} of ${f.final_firsts} styles` : `Shows after ${MIN_CHECKS} styles checked (${f.final_firsts} so far)`} />
        <Kpi label="Shipped by the ship date" value={r.shipOnTime} unit="%" tone={r.shipOnTime != null && r.shipOnTime < 80 ? "warn" : ""}
          detail={r.shipOnTime != null ? `${f.shipments_on_time} of ${f.shipments_dated} shipments` : `Shows after ${MIN_SHIPMENTS} shipments (${f.shipments_dated} so far)`} />
        <Kpi label="Defects at Final QC" value={r.defectRate} unit=" per 100"
          detail={r.defectRate != null ? `${qty(f.defects ?? 0)} in ${qty(f.pieces_checked ?? 0)} pcs checked` : "Shows after 100 pieces checked"} />
      </section>

      <section className="panel stack" aria-labelledby="lead-h">
        <div>
          <h2 id="lead-h" className="font-bold">Lead time</h2>
          <p className="text-[14px] num">{leadLine(lead, product)}</p>
          {lead?.scope === "company" && (
            <small className="muted">Our record across every factory: this one has {f.lead_orders ? `only ${f.lead_orders} shipped` : "none shipped"} yet.</small>
          )}
          {!lead && <small className="muted">It shows once {MIN_LEAD_ORDERS} orders have shipped, counted from the PO date to the first shipment.</small>}
        </div>
      </section>

      <FactoryProfileCard profile={profile} photoUrls={Object.fromEntries(profile.photos.flatMap((p) => { const u = urlOf.get(p); return u ? [[p, u]] : []; }))}
        steps={steps} visit={visitState(profile, verifiedOn, today)} folder={`${me?.companyId}/factory-files/${id}/photos`} mode="team" canEdit={canVerify}
        today={today} save={saveProfile.bind(null, id)} book={bookVisit.bind(null, id)} />

      {cap && <CapacityWeeks weeks={cap.weeks} mode="team" canEdit={!!me?.role} save={saveCapacity.bind(null, id)} />}

      <FactoryCerts rows={certs} today={today} folder={folder} mode="team" canEdit={canVerify}
        actions={{ save: saveCert.bind(null, id), remove: removeCert.bind(null, id), check: checkCert.bind(null, id) }} />

      <section className="panel stack" id="audit" aria-labelledby="audit-h">
        <div className="flex items-start justify-between gap-3">
          <div className="grow">
            <h2 id="audit-h" className="font-bold">Factory audit</h2>
            <p className="muted text-[13px]">
              {latest ? `${latest.decision ? "" : "Awaiting the owner. "}Last audited ${day(latest.audit_on)}.` : "Not audited yet. An audit at the factory, approved by the owner, is what lets buyers read “verified” next to this factory."}
              {r.visit?.current ? ` Verified until ${day(r.visit.dueOn)}.` : ""}
              {due ? ` Re-audit ${due.days < 0 ? `was due ${day(due.due)}` : `due by ${day(due.due)}`}.` : ""}
            </p>
          </div>
          {canAudit && <Link className={`btn ${latest ? "" : "primary"}`} href={`/factories/${id}/audits/new`}>{latest ? "Write a re-audit" : "Write an audit"}</Link>}
        </div>
        {audits.length > 0 && (
          <ul className="list-none m-0 p-0 flex flex-col">
            {audits.map((a, i) => {
              const res = resultOf(a.decision);
              const rec = resultOf(a.recommendation);
              return (
                <li key={a.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-2 ${i ? "border-t border-[var(--line)]" : ""}`}>
                  <Link className="link font-semibold code" href={`/factories/${id}/audits/${a.id}`}>{a.ref_no}</Link>
                  <span className="num text-[13px] muted">{day(a.audit_on)} · {Math.round(Number(a.score) * 100)}%</span>
                  {res ? <span className={`chip ${res.cls}`}>{res.label}</span>
                    : a.superseded_by ? <span className="muted text-[13px]">Replaced by a later audit</span>
                    : <span className="chip warn">Awaiting the owner · {rec?.label.toLowerCase()} recommended</span>}
                  {a.decision === "conditional" && a.trial_cap && <span className="muted text-[13px] num">Trial POs up to {qty(a.trial_cap)} pcs</span>}
                  {a.flags.length > 0 && <span className="text-[13px] text-warn font-semibold">{a.flags.length} photo {a.flags.length === 1 ? "flag" : "flags"}</span>}
                </li>
              );
            })}
          </ul>
        )}
        <details className="howto">
          <summary>How the audit works</summary>
          <p>The auditor walks the floor with the form on a phone: profile, tables, machines, people (own and on contract), 27 checkpoints, and photos taken in the app with the phone&apos;s location and time. The score and a suggested result come from the checklist; any critical No means not approved. The owner decides. Approved lets POs go; approved with conditions caps each PO at a trial size; not approved stops POs until a re-audit. An approved audit counts as our visit, and a re-audit is due a year later.</p>
        </details>
      </section>

      <section className="panel" aria-labelledby="more-h">
        <h2 id="more-h" className="font-bold">More from its work with us</h2>
        <dl className="facts">
          <div><dt>Pieces ordered</dt><dd>{qty(f.pieces_ordered ?? 0)}</dd></div>
          <div><dt>Claims raised</dt><dd>{f.claims ? `${f.claims} · ${money(f.claim_amount ?? 0)}` : "None"}</dd></div>
          <div><dt>Asked to move a date</dt><dd>{f.date_asks ? `${f.date_asks} ${f.date_asks === 1 ? "time" : "times"}${r.askRate != null ? ` · ${r.askRate}% of steps` : ""}` : "Never"}</dd></div>
          <div><dt>Buyers&apos; rating</dt><dd>{avgRating != null ? `${avgRating} of 5 · ${ratings.length} ${ratings.length === 1 ? "order" : "orders"}` : "Not rated yet"}</dd></div>
          <div><dt>Accepts a PO in</dt><dd>{f.accept_hours != null ? hours(Number(f.accept_hours)) : "No PO accepted in the app yet"}</dd></div>
        </dl>
        {topDefects.length > 0 && (
          <div className="mt-4">
            <span className="eyebrow">Defects we find most on its styles</span>
            <ul className="fixlist">{topDefects.map((t) => <li key={t.defect}><span>{t.defect}</span><span className="num muted">{qty(t.pieces)} pcs · {t.checks} {t.checks === 1 ? "check" : "checks"}</span></li>)}</ul>
          </div>
        )}
        {ratings.some((r) => r.comment) && (
          <div className="mt-4">
            <span className="eyebrow">What buyers said</span>
            <ul className="fixlist">{ratings.filter((r) => r.comment).slice(0, 5).map((r) => (
              <li key={r.order_id}><span>“{r.comment}”</span><span className="num muted">{r.score}/5 · <Link className="link" href={`/orders/${r.order_id}`}>{r.order_no}</Link></span></li>
            ))}</ul>
          </div>
        )}
      </section>

      <section className="panel stack" aria-labelledby="see-h">
        <h2 id="see-h" className="font-bold">What others read</h2>
        <div>
          <span className="eyebrow">A buyer, under a PO this factory makes</span>
          <p className="text-[14px]">{forBuyer ?? `Nothing yet. Buyers see a line once the factory is verified, or once a measure reaches ${BUYER_SHOWS}%.`}</p>
          <small className="muted">Never the factory&apos;s name, rates, claims or Udyam, and only measures at {BUYER_SHOWS}% or better.</small>
        </div>
        <div>
          <span className="eyebrow">The factory, in its own panel</span>
          <p className="text-[14px]">The same numbers as above, so it knows what wins it the next order.</p>
        </div>
      </section>

      <details className="howto">
        <summary>How the record is worked out</summary>
        <p>Steps on time: steps finished on or before their target, out of every finished step with a target plus every step still open past its target on an open order. Steps the factory never had a target for, and steps marked not needed, don&apos;t count.</p>
        <p>Final QC first time: for each style, whether its first Final check passed. A check saved for a whole order counts for every factory on it. Cancelled checks don&apos;t count.</p>
        <p>Shipped by the ship date: shipments that left on or before the buyer&apos;s ship date. Defects: all defects found at Final QC, per 100 pieces checked.</p>
        <p>Lead time: days from the PO date to the first shipment from this factory, on its own orders once it has {MIN_LEAD_ORDERS}, else across all our factories. The first number is the middle order; the later one is what 4 orders in 5 made, the date to promise a buyer.</p>
        <p>Strong record: at least 85% on time and 85% first-time QC, with no claims. Watch: under 70% on time, under 75% first-time QC, under 80% shipped by the date, or two claims or more.</p>
      </details>
    </>
  );
}

function Kpi({ label, value, unit, detail, tone = "" }: { label: string; value: number | null; unit: string; detail: string; tone?: string }) {
  return (
    <div className={`kpi ${tone}`}>
      <span className="kpi-label"><i />{label}</span>
      <b>{value == null ? "–" : `${value}${unit}`}</b>
      <small>{detail}</small>
    </div>
  );
}

function hours(h: number) {
  if (h < 1) return "under an hour";
  if (h < 48) return `${Math.round(h)} ${Math.round(h) === 1 ? "hour" : "hours"}`;
  return `${Math.round(h / 24)} days`;
}
