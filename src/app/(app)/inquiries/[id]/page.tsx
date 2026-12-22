import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { canEditOrders, getMe } from "@/lib/auth";
import { buyerName, loadBuyers, loadFactories, loadTeam, personName } from "@/lib/data";
import { fetchAll } from "@/lib/fetch-all";
import { factoryRecord, recordLine, type RecordFacts } from "@/lib/factory-record";
import { matchFactories, type PastLine } from "@/lib/match";
import { day, dayAt, dayNear, daysBetween, money, qty, todayIST, dayTimeAt, nowMs } from "@/lib/format";
import { INQUIRY_COLUMNS, INQUIRY_STATUS, isOpenInquiry, sourceLabel, stageOf, stagesFor, waitingHours, type Inquiry } from "@/lib/inquiries";
import { suggestBuyerCode } from "@/lib/names";
import { PHOTO_BUCKET } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";
import { InquiryActions } from "./inquiry-actions";
import { GiveBuyerPage } from "./give-buyer-page";
import { CostingCard, type SentCosting } from "./costing-card";
import { todaysFx } from "@/lib/fx";
import { countryFromName, landedInputFrom } from "@/lib/landed";
import { ChaseButton, InquiryNext, StageBar, type StepInquiry } from "../inquiry-step";

export default async function InquiryPage({ params }: PageProps<"/inquiries/[id]">) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const me = await getMe();
  if (!canEditOrders(me?.role) || !me?.companyId) redirect("/?denied=1");
  const supabase = await createClient();
  const [{ data: i }, { data: notes }, { data: costings }, buyers, team] = await Promise.all([
    supabase.from("inquiries").select(INQUIRY_COLUMNS).eq("id", id).maybeSingle<Inquiry>(),
    supabase.from("inquiry_notes").select("id, body, created_by, created_at").eq("inquiry_id", id).order("created_at", { ascending: false }),
    // Every price sent, newest first, with the costing behind it.
    supabase.from("inquiry_costings").select("id, sheet, cost, price, qty, valid_till, note, created_at, created_by, landed").eq("inquiry_id", id).order("created_at", { ascending: false }),
    loadBuyers(),
    loadTeam(),
  ]);
  const [fx, { data: co }] = await Promise.all([todaysFx(), supabase.from("companies").select("freight_rates").eq("id", me.companyId).maybeSingle()]);
  if (!i) notFound();
  const [{ data: order }, { data: email }, { data: refFactory }] = await Promise.all([
    i.order_id ? supabase.from("orders").select("id, order_no, status").eq("id", i.order_id).maybeSingle() : Promise.resolve({ data: null }),
    i.incoming_po_id ? supabase.from("incoming_pos").select("id, email_subject, received_at").eq("id", i.incoming_po_id).maybeSingle() : Promise.resolve({ data: null }),
    i.referred_by_factory ? supabase.from("factories").select("id, name").eq("id", i.referred_by_factory).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  // Who could make it: factories that made the closest styles for us before, best record first among equals.
  const open_ = isOpenInquiry(i.status);
  const [pastLines, factories, { data: recs }] = open_
    ? await Promise.all([
        fetchAll<PastLine>((a, z) => supabase.from("order_lines").select("factory_id, style, description, fabric, product").eq("company_id", me.companyId!)
          .not("factory_id", "is", null).is("removed_at", null).order("id").range(a, z)).then((r) => r.data ?? []),
        loadFactories(),
        supabase.rpc("factory_records"),
      ])
    : [[] as PastLine[], [], { data: [] }];
  const recOf = new Map(((recs ?? []) as RecordFacts[]).filter((f) => f.factory_id).map((f) => [f.factory_id!, f]));
  const matches = open_ ? matchFactories([i.product, i.notes ?? ""].join(" "), pastLines, factories.map((f) => {
    const facts = recOf.get(f.id);
    const r = facts ? factoryRecord(facts, todayIST()) : null;
    return { id: f.id, name: f.name, active: f.active, level: r?.level, line: facts && r ? recordLine(facts, r) : undefined };
  })) : [];
  const { data: signed } = i.photos.length ? await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(i.photos, 3600) : { data: [] };
  const photos = (signed ?? []).flatMap((s) => (s.signedUrl && s.path ? [{ path: s.path, url: s.signedUrl }] : []));
  const people = new Map(team.map((m) => [m.user_id, personName(m)]));
  const buyer = i.buyer_id ? buyers.find((b) => b.id === i.buyer_id) : null;
  const who = buyer ? buyerName(buyer) : i.prospect ?? "";
  const today = todayIST();
  const open = isOpenInquiry(i.status);
  const due = open && !!i.next_follow_up && i.next_follow_up <= today;
  const s = INQUIRY_STATUS[i.status];
  const unit = i.unit === "m" ? "metre" : "piece";
  const stage = stageOf(i);
  const step: StepInquiry = {
    id: i.id, no: i.inquiry_no, title: who, product: i.product, status: i.status, stage, hasBuyer: !!i.buyer_id,
    price: i.quoted_price != null ? String(i.quoted_price) : i.target_price != null ? String(i.target_price) : "", quoted: i.quoted_price,
    unit: i.unit, estQty: i.est_qty, sampleSentOn: i.sample_sent_on, contactName: i.contact_name ?? "", contact: i.contact ?? "", nextFollowUp: i.next_follow_up ?? "",
    fromPage: i.asked_on_page, accepted: i.buyer_answer === "accepted", waiting: waitingHours(i, nowMs()),
  };
  const sent: SentCosting[] = (costings ?? []).map((c) => ({ ...c, cost: Number(c.cost), price: Number(c.price), by: (c.created_by && people.get(c.created_by)) || "Someone" }));

  // The timeline: follow-up notes, with when it was logged and how it ended.
  const events = [
    ...(notes ?? []).map((n) => ({ key: n.id, at: n.created_at, by: (n.created_by && people.get(n.created_by)) || "Someone", text: n.body, sys: false })),
    { key: "logged", at: i.created_at, by: (i.created_by && people.get(i.created_by)) || (i.from_site ? i.contact_name || "The buyer" : "Someone"), text: i.asked_on_page ? "Asked on their buyer page" : i.from_site ? "Asked for a costing on the website" : `Logged from ${sourceLabel(i.source).toLowerCase()}`, sys: true },
    ...(i.status !== "new" && !(i.status === "quoted" && sent.length) ? [{ key: "status", at: i.status_at, by: "", sys: true,
      text: i.status === "quoted" ? `Price sent: ${money(i.quoted_price)} a ${unit}` : i.status === "converted" ? `Became order ${order?.order_no ?? ""}` : `Lost: ${i.lost_reason}` }] : []),
    ...(i.sample_in_on ? [{ key: "sample-in", at: `${i.sample_in_on}T12:00:00+05:30`, by: "", sys: true, text: `Buyer's sample arrived${i.sample_in_note ? `: ${i.sample_in_note}` : ""}` }] : []),
    ...sent.map((c) => ({ key: `cost:${c.id}`, at: c.created_at, by: c.by, sys: true, text: `Price sent: ${money(c.price)} a piece` })),
    ...(i.buyer_answer && i.buyer_answer_at ? [{ key: "answer", at: i.buyer_answer_at, by: "", sys: true,
      text: `${who} ${i.buyer_answer === "accepted" ? "accepted the price" : "asked to revise the price"}${i.buyer_answer_note ? `: ${i.buyer_answer_note}` : ""}` }] : []),
    ...(i.sample_sent_on ? [{ key: "sample", at: `${i.sample_sent_on}T12:00:00+05:30`, by: "", sys: true, text: `Sample sent${i.sample_note ? `: ${i.sample_note}` : ""}` }] : []),
  ].sort((a, b) => b.at.localeCompare(a.at));

  const cc = (
    <CostingCard id={i.id} no={i.inquiry_no} buyer={who} open={open} fromPage={i.asked_on_page} sampleIn={i.sample_in_on} sampleInNote={i.sample_in_note}
      draft={i.costing_draft} sent={sent} answer={i.buyer_answer} answerNote={i.buyer_answer_note} answerAt={i.buyer_answer_at}
      answerSeenAt={i.answer_seen_at} estQty={i.est_qty} today={today}
      fx={fx} rates={co?.freight_rates ?? null} fabric={i.unit === "m"} startLanded={landedInputFrom(sent[0]?.landed)} startCountry={countryFromName(i.country)?.code ?? null} />
  );

  return (
    <>
      <div className="head">
        <div className="grow">
          <nav className="crumbs" aria-label="Breadcrumb"><Link href="/inquiries">Inquiries</Link></nav>
          <p className="text-[13px] font-medium text-muted">{who}{!i.buyer_id && " · new buyer"} · <span className="code">{i.inquiry_no}</span></p>
          <h1>{i.product}</h1>
          <p className="row !gap-2">
            {!open && <span className={s?.cls}>{s?.label}</span>}
            {[i.est_qty ? `${qty(i.est_qty)} ${i.unit}` : "", i.quoted_price != null ? `${money(i.quoted_price)} a ${unit} quoted` : i.target_price != null ? `${money(i.target_price)} a ${unit} target` : ""]
              .filter(Boolean).map((t) => <span key={t}>{t}</span>)}
            {due && <span className="chip bad">{i.next_follow_up! < today ? (() => { const n = daysBetween(i.next_follow_up!, today); return `Follow-up ${n} ${n === 1 ? "day" : "days"} late`; })() : "Follow up today"}</span>}
            {open && !due && i.next_follow_up && <span className="chip">Follow up {dayNear(i.next_follow_up, today)}</span>}
          </p>
        </div>
        {open && <Link href={`/inquiries/${i.id}/edit`} className="btn sm">Edit details</Link>}
      </div>
      <StageBar stage={stage} lost={i.status === "lost"} labels={stagesFor(i)} />

      {order && (
        <div className="okbox">This inquiry became <Link href={`/orders/${order.id}`} className="link code">{order.order_no}</Link>. Plan its TNA and track it there.</div>
      )}

      {i.asked_on_page && cc}
      {open && (
        <div className="panel">
          <div className="row !items-start">
            <h2 className="grow !mb-0">{i.asked_on_page && stage < 2 ? "Follow up" : "Next step"}</h2>
            <ChaseButton i={step} className="btn sm" />
          </div>
          <div className="mt-3"><InquiryNext i={step} today={today} /></div>
        </div>
      )}

      {matches.length > 0 && (
        <div className="panel">
          <h2>Who could make it</h2>
          <ul className="match-list">
            {matches.map((m) => (
              <li key={m.factory.id}>
                <div className="grow">
                  <Link href={`/factories/${m.factory.id}`} className="link font-semibold">{m.factory.name}</Link>
                  <p className="text-[13px]">Made <span className="code">{m.styles.join(", ")}</span> for us · {m.shared.slice(0, 4).join(", ")}</p>
                  {m.factory.line && <p className="muted text-[13px]">{m.factory.line}</p>}
                </div>
              </li>
            ))}
          </ul>
          <details className="howto mt-3"><summary>How these are picked</summary>
            <p className="muted text-[13px]">From every style a factory has made for us: the same kind of garment first, then fabric, print and trims, then its record with us. Factories on a watch record are left out.</p>
          </details>
        </div>
      )}

      {!i.asked_on_page && cc}
      {open && !i.buyer_id && i.prospect && <GiveBuyerPage id={i.id} no={i.inquiry_no} product={i.product} company={i.prospect} contactName={i.contact_name ?? ""} contact={i.contact ?? ""} />}
      <InquiryActions
        id={i.id}
        companyId={me.companyId}
        status={i.status}
        hasBuyer={!!i.buyer_id}
        prospect={i.prospect ?? ""}
        newBuyerCode={i.buyer_id ? "" : suggestBuyerCode(i.prospect ?? "", buyers.map((b) => b.code))}
        isOwner={me.role === "owner"}
        photos={photos}
        allPhotos={i.photos}
      />

      <div className="panel">
        <h2>Details</h2>
        <dl className="facts">
          <div><dt>Buyer</dt><dd>{who}</dd></div>
          <div><dt>Contact</dt><dd>{[i.contact_name, i.contact].filter(Boolean).join(" · ") || "—"}</dd></div>
          <div><dt>Quantity</dt><dd>{i.est_qty ? `${qty(i.est_qty)} ${i.unit}` : "—"}</dd></div>
          <div><dt>Buyer&apos;s target</dt><dd>{i.target_price != null ? `${money(i.target_price)} a ${unit}` : "—"}</dd></div>
          <div><dt>We sent</dt><dd>{i.quoted_price != null ? `${money(i.quoted_price)} a ${unit}` : "—"}</dd></div>
          {i.quoted_price != null && i.est_qty ? <div><dt>Quote value</dt><dd>{money(Math.round(i.quoted_price * i.est_qty))}</dd></div> : null}
          <div><dt>Merchandiser</dt><dd>{(i.merchandiser_id && people.get(i.merchandiser_id)) || "Not assigned"}</dd></div>
          <div><dt>Next follow-up</dt><dd className={due ? "text-bad" : ""}>{open ? day(i.next_follow_up) || "Not set" : "—"}</dd></div>
          {i.sample_sent_on && <div><dt>Sample sent</dt><dd>{day(i.sample_sent_on)}{i.sample_note ? ` · ${i.sample_note}` : ""}</dd></div>}
          {(i.referred_by_buyer || refFactory) && (
            <div><dt>Referred by</dt><dd>{i.referred_by_buyer ? `${(() => { const b = buyers.find((x) => x.id === i.referred_by_buyer); return b ? buyerName(b) : "A buyer"; })()}, a buyer` : `${refFactory!.name}, a factory`}</dd></div>
          )}
          <div><dt>Came by</dt><dd>{i.asked_on_page ? "Their buyer page" : i.from_site ? `The website${i.country ? ` · ${i.country}` : ""}` : sourceLabel(i.source)} · {dayAt(i.created_at)}</dd></div>
          {email && <div><dt>From the email</dt><dd><Link href={`/pos/${email.id}`} className="link">{email.email_subject || "Open the email"}</Link></dd></div>}
        </dl>
        {i.notes && <p className="mt-4 whitespace-pre-line text-[14px]">{i.notes}</p>}
      </div>

      <div className="panel">
        <h2>Follow-ups</h2>
        <ol className="timeline">
          {events.map((e) => (
            <li key={e.key} className={e.sys ? "sys" : ""}>
              <time>{dayTimeAt(new Date(e.at))}{e.by && ` · ${e.by}`}</time>
              <p>{e.text}</p>
            </li>
          ))}
        </ol>
      </div>
    </>
  );
}
