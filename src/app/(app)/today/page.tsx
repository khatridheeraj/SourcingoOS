import type { LinePrice } from "@/lib/margin";
import Link from "next/link";
import { can, canEditOrders, canRecordQc, getMe } from "@/lib/auth";
import { isPartner } from "@/lib/auth-roles";
import { readBuyerSentPos } from "@/lib/po-inbox";
import { fetchAll } from "@/lib/fetch-all";
import { buyerName, loadBuyers, loadFactories, loadPace, loadTeam, personName } from "@/lib/data";
import { day, dayNear, daysBetween, istDay, money, riskLate, dueDate, nowMs, planDueAt, PLAN_HOURS, qcKindLabel, qty, qtyTotal, SHIP_QC, stageReached, TNA_STEPS, todayIST, unitOfAll, dayTimeAt } from "@/lib/format";
import { NO_COMPANY } from "@/lib/names";
import { poWaitDays, PO_WAIT_DAYS } from "@/lib/order-checks";
import { forecast, paceLookup } from "@/lib/progress";
import { belowCost, HOLD_HOURS, heldHours, heldText } from "@/lib/goods";
import { createClient } from "@/lib/supabase/server";
import { loadShipProgress, orderShip, partText } from "@/lib/shipments";
import { Icon } from "@/components/nav";
import { ChaseLink, SheetButton } from "@/components/order-sheet";
import { chaseText, panelLine, waLink, type QStyle } from "@/lib/quick";
import { buildUpdates } from "@/lib/updates";
import { appOrigin } from "@/lib/origin";
import { QcButton } from "@/components/qc-sheet";
import { VisitButton } from "@/components/visit-sheet";
import { FRESH_DAYS, floorLine, floorNote, INSPECTION_KIND, isRejection, VISIT_DAYS, visitedText } from "@/lib/floor";
import { Ring } from "@/components/order-ui";
import { WhatsNew } from "@/components/whats-new";
import { MarkShipped } from "../orders/mark-shipped";
import { sampleLabel, type SampleStatus } from "@/lib/samples";
import { REPLY_HOURS, waitingHours } from "@/lib/inquiries";
import { isFinance, loadBooks } from "../payments/load";
import { paymentTodos } from "@/lib/payments";
import { loadClaims, loadPayables } from "../payables/load";
import { bySupplier, dueOf, lakh as rupees, totals } from "@/lib/payables";
import { PageTabs } from "@/components/page-tabs";
import { HOME_TABS, HOME_TABS_QUALITY } from "@/lib/page-groups";
import { type Approval, Approvals } from "./approvals";
import { type AuditResult, resultOf } from "@/lib/factory-audit";
import { weekOf } from "@/lib/buyer-week";
import { blockerLine, type Gaps, isKycBlock } from "@/lib/factory-kyc";
import { endsSoon, type Waiver, waiverState, waiverWhen } from "@/lib/factory-waiver";
import { mailStall } from "@/lib/po-mail";
import { fixFor } from "@/lib/blocker-fix";
import { loadFactoryChecks } from "@/lib/factory-checks-load";
import { ppmStates } from "@/lib/ppm";
import { loadPpm } from "@/lib/ppm-load";

type Sev = "bad" | "warn" | "ok" | "";
// One line of the to-do list: what it is, why, and the one button that deals with it.
type Item = {
  key: string; href: string; sev: Sev; code?: string; title: string; detail: string;
  chip?: { text: string; cls: Sev }; action: string; links?: { href: string; text: string }[]; sort: string;
  // The action opens the order's quick sheet instead of the order page.
  sheet?: { orderId: string; mode: "update" | "start"; factoryId?: string };
  // A WhatsApp chase to the factory, with the message written.
  chase?: { href: string; factoryId: string; orderId: string; chased: boolean };
  // The action opens the quick QC sheet for this check.
  qc?: { orderId: string; kind: string };
  // The action starts a factory visit.
  visit?: { factoryId?: string; orderId?: string };
};

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const longDay = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kolkata" });
const hourIST = new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Kolkata" });
// "10 Sep" from a YYYY-MM-DD date.
const dm = (d: string) => dayNear(d);
const ist = (d: string) => new Date(`${d}T00:00:00+05:30`);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86_400_000).toISOString().slice(0, 10);
const when = (date: string, today: string): { text: string; cls: Sev } => {
  const n = daysBetween(today, date);
  return n < 0 ? { text: `Overdue ${plural(-n, "day")}`, cls: "bad" } : n === 0 ? { text: "Due today", cls: "warn" } : { text: `Due in ${plural(n, "day")}`, cls: n <= 2 ? "warn" : "" };
};
// Order values in lakh and crore, as the team says them.
const lakh = (n: number) => (n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} Cr` : `₹${(n / 1e5).toFixed(1)} L`);
// How long something has waited: "40 min", "3 hours", "2 days".
const waitedText = (since: string, now: number) => {
  const min = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  return min < 60 ? `${Math.max(min, 1)} min` : min < 1440 ? plural(Math.floor(min / 60), "hour") : plural(Math.floor(min / 1440), "day");
};
const rank = (s: Sev) => ({ bad: 0, warn: 1, ok: 2, "": 3 })[s];
const bySev = (a: Item, b: Item) => rank(a.sev) - rank(b.sev) || a.sort.localeCompare(b.sort);

const TABS = [
  { key: "now", label: "Now", hint: "Late, overdue or blocking work. Red first." },
  { key: "soon", label: "This week", hint: "Steps due in the next 7 days, dispatch, GRNs, and shipments without a passed final QC." },
  { key: "waiting", label: "Waiting", hint: `Factories asked for their TNA (they have ${PLAN_HOURS} hours), samples with buyers, and changes factories are making.` },
] as const;

// The home screen: what needs doing across open orders, one line per order, plus shipping and style progress.
export default async function HomePage({ searchParams }: PageProps<"/today">) {
  const sp = await searchParams;
  const me = await getMe();
  const companyId = me?.companyId ?? NO_COMPANY;
  const supabase = await createClient();
  const today = todayIST();
  const week = addDays(today, 7);
  const team = canEditOrders(me?.role);
  // Buyer details (Team switch): buyer messages, inquiries, weekly buyer updates, the buyer's PO and Dispatch.
  const sales = team && can(me, "buyers");
  const owner = me?.role === "owner";
  // Bills to pay, for the owner and Accounts: read alongside everything else.
  // A PO a buyer sent from its page is read as soon as someone on the orders team opens Home.
  if (canEditOrders(me?.role)) await readBuyerSentPos(supabase);
  const payP = isFinance(me) ? loadPayables(supabase) : null;
  const claimsP = isFinance(me) ? loadClaims(supabase) : null;
  // Money to collect from buyers (cheques to deposit, Tally settlements, overdue invoices), for the same people.
  const booksP = isFinance(me) ? loadBooks() : null;

  // Team notes that tag me and that I haven't dealt with yet (replied on the order or tapped Done).
  const notesP = me?.id && me.companyId ? Promise.all([
    supabase.from("order_notes").select("id, order_id, body, created_by, created_at, orders(order_no, buyer_id, buyer_po, removed_at)")
      .eq("company_id", me.companyId).contains("mentions", [me.id]).not("done_by", "cs", `{${me.id}}`).order("created_at").limit(50),
    loadTeam(),
  ]) : null;
  // What buyers wrote on their page that no one has answered yet. Each waits on its order's merchandiser (the owner's
  // when no one owns the order).
  const buyerMsgP = me?.id && me.companyId && !isPartner(me.role) ? supabase.from("buyer_messages")
    .select("id, order_id, body, created_at, orders(order_no, buyer_id, buyer_po, merchandiser_id, removed_at)")
    .eq("company_id", me.companyId).eq("from_buyer", true).is("answered_at", null).order("created_at").limit(100) : null;
  // A factory asked for a new date on a step: it waits on the order's merchandiser (the owner's when no one owns it).
  const factoryAskP = me?.id && me.companyId && canEditOrders(me.role) ? supabase.from("factory_date_asks")
    .select("id, order_id, stage, new_on, reason, created_at, order_lines(style), factories(name), orders(order_no, buyer_id, buyer_po, merchandiser_id, removed_at, status)")
    .eq("company_id", me.companyId).is("answered_at", null).order("created_at").limit(100) : null;
  // A factory says its goods are ready: Final QC and pickup wait on the order's merchandiser (the owner's when no one owns it).
  const readyP = me?.id && me.companyId && canEditOrders(me.role) ? supabase.from("factory_ready")
    .select("id, order_id, ready_on, lines, cartons, created_at, factories(name), orders(order_no, buyer_id, buyer_po, merchandiser_id, removed_at, status)")
    .eq("company_id", me.companyId).is("seen_at", null).order("created_at").limit(100) : null;
  // Styles open to factories whose quotes have closed: choose a factory, or reopen when none quoted.
  const marketP = me?.id && me.companyId && canEditOrders(me.role) ? supabase.from("market_listings")
    .select("id, order_id, closes_on, order_lines(style), orders(order_no, buyer_id, buyer_po, merchandiser_id, removed_at, status), market_quotes!market_quotes_listing_id_fkey(withdrawn_at)")
    .eq("company_id", me.companyId).is("closed_at", null).lte("closes_on", todayIST()).order("closes_on").limit(100) : null;

  // Costings buyers asked for on their page: the sample to receive, the price to work out, the answer to act on.
  // Each waits on the inquiry's merchandiser (the owner's when no one has it).
  const costAskP = me?.id && me.companyId && canEditOrders(me.role) ? supabase.from("inquiries")
    .select("id, inquiry_no, buyer_id, product, est_qty, status, merchandiser_id, sample_in_on, quoted_price, buyer_answer, buyer_answer_note, buyer_answer_at, answer_seen_at, created_at")
    .eq("company_id", me.companyId).eq("asked_on_page", true).in("status", ["new", "quoted"]).order("created_at").limit(200) : null;

  // Every read's error is kept: a list that failed to load must not show as "nothing to do".
  const errors: string[] = [];
  const keep = <R extends { error: { message: string } | null }>(r: R) => {
    if (r.error) errors.push(r.error.message);
    return r;
  };
  const [{ data: orders }, buyers, factories, pace] = await Promise.all([
    fetchAll((a, z) => supabase
      .from("orders")
      .select("id, order_no, buyer_id, buyer_po, ship_date, revised_ship_date, merchandiser_id, stage, order_lines(id, style, colour, qty, factory_id, product)")
      .eq("company_id", companyId)
      .eq("status", "open")
      .is("order_lines.removed_at", null)
      .order("id")
      .range(a, z)).then(keep),
    loadBuyers(),
    loadFactories(),
    loadPace(),
  ]);
  const mineCount = (orders ?? []).filter((o) => o.merchandiser_id === me?.id).length;
  // Merchandisers see their own orders first; anyone can switch to everyone's.
  const who = sp.who === "all" || sp.who === "mine" ? sp.who : me?.role === "merchandiser" && mineCount ? "mine" : "all";
  const open = (orders ?? []).filter((o) => who === "all" || o.merchandiser_id === me?.id);
  const ids = open.map((o) => o.id);

  // Everything below needs only the order ids, so it is all read at once: the page waits for the slowest read, not the sum.
  const dayStart = new Date(`${today}T00:00:00+05:30`).toISOString();
  const none = Promise.resolve({ data: [], error: null });
  const ratesP = team && ids.length ? fetchAll<LinePrice>((a, z) => supabase.rpc("line_prices", { p_orders: ids }).order("id").range(a, z)) : none;
  // Orders whose buyer PO is on file: a factory PO goes out only against it, so the order page's next step
  // (journey) asks for it before production starts, and Home says the same.
  const withPoP = team && ids.length ? supabase.rpc("orders_with_po_file", { p_orders: ids }) : none;
  // Each style's pre-production meeting, held before cutting (0150).
  const ppmP = loadPpm(supabase, ids);
  const chaseP = team
    ? Promise.all([
        supabase.from("factory_chases").select("factory_id, order_id").gte("chased_at", dayStart),
        // Each factory's own panel link, put at the end of a chase so the factory can answer with photos.
        Promise.all([supabase.from("factory_links").select("factory_id, secret"), appOrigin()]),
        // Steps this person marked done today, read from the activity log: a done date that wasn't there before.
        supabase.from("history").select("id", { count: "exact", head: true }).eq("table_name", "line_stages").eq("actor", me?.id ?? NO_COMPANY)
          .gte("at", dayStart).not("after->>done_on", "is", null).is("before->>done_on", null),
      ])
    : Promise.resolve([{ data: [] }, [{ data: [] }, ""], { count: 0 }] as const);
  // Updates Quality posted from the factory floor in the last month: when each factory was last visited, and the
  // latest word on each step.
  const floorP = ids.length
    ? fetchAll((a, z) => supabase.from("floor_updates").select("order_id, line_id, factory_id, stage, status, qty_done, expected_on, note, visited_on, created_by, created_at")
        .in("order_id", ids).gte("visited_on", addDays(today, -30)).order("created_at", { ascending: false }).order("id").range(a, z))
    : none;
  const upsP = ids.length
    ? fetchAll((a, z) => supabase.from("step_updates").select("order_id, line_id, stage, created_at").in("order_id", ids).eq("status", "pending").order("created_at").order("id").range(a, z))
    : none;
  const roundsP = team && ids.length
    ? fetchAll((a, z) => supabase.from("sample_rounds").select("order_id, line_id, stage, round, status, sent_at, forwarded_at, dispatched_on, answered_at")
        .in("order_id", ids).order("round").order("id").range(a, z))
    : none;
  const incomingP = team
    ? fetchAll((a, z) => supabase.from("incoming_pos").select("id, buyer_id, buyer_po, email_subject, email_from, status, received_at")
        .eq("company_id", companyId).in("status", ["to_check", "failed", "held"]).order("received_at").order("id").range(a, z))
    : none;
  const inqsP = sales
    ? fetchAll((a, z) => supabase.from("inquiries").select("id, inquiry_no, buyer_id, prospect, product, next_follow_up, merchandiser_id, status, sample_sent_on, from_site, country, contact_name, created_at, first_reply_at")
        .eq("company_id", companyId).in("status", ["new", "quoted"]).lte("next_follow_up", today).order("next_follow_up").order("id").range(a, z))
    : none;
  // Buyers already sent this week's update (the week starts Monday, India time).
  const updatesP = sales
    ? supabase.from("buyer_updates").select("buyer_id").eq("company_id", companyId).eq("week_of", weekOf(today))
    : none;
  // Factories that asked to join on the website and nobody has called yet.
  const joinP = team
    ? supabase.from("factory_applications").select("id, name, city, makes, created_at").eq("company_id", companyId).eq("status", "new").order("created_at").limit(50)
    : none;
  // Factories the owner accepted with papers pending (0151): the papers are still the team's to collect.
  const waiverP = team
    ? supabase.from("factory_kyc_waivers").select("id, factory_id, reason, until_on, missing, granted_by, granted_at, ended_at, ended_how, factories(name)")
        .eq("company_id", companyId).is("ended_at", null).limit(100)
    : none;
  // Factory certificates: ones a factory sent to check, and checked ones running out in the next 30 days (or lately run out).
  const vouch = ["owner", "manager", "merchandiser", "quality"].includes(me?.role ?? "");
  const certP = vouch
    ? supabase.from("factory_certificates").select("id, factory_id, name, valid_until, status, created_at, factories(name, active)").eq("company_id", companyId)
        .is("removed_at", null).or(`status.eq.pending,and(status.eq.checked,valid_until.lte.${addDays(today, 30)},valid_until.gte.${addDays(today, -30)})`).limit(100)
    : none;
  // New factories that asked us to visit, and visits booked for the coming week (0110).
  const visitP = vouch
    ? supabase.from("factory_profiles").select("factory_id, visit_from, visit_note, visit_asked_at, visit_on, factories(name, city, active)").eq("company_id", companyId)
        .not("visit_asked_at", "is", null).or(`visit_on.is.null,and(visit_on.gte.${today},visit_on.lte.${addDays(today, 7)})`).limit(50)
    : none;
  // A buyer rated a delivered order 3 stars or less and nobody has read it yet.
  const lowP = team
    ? supabase.from("order_ratings").select("id, order_id, score, comment, created_at, orders(order_no)").eq("company_id", companyId)
        .lte("score", 3).is("seen_at", null).order("created_at").limit(20)
    : none;
  // Dispatches of every order, shipped ones too: an order marked shipped still waits for the buyer's GRN.
  const dispP = team
    ? fetchAll((a, z) => supabase.from("dispatches").select("id, order_id, purchase_bill_no, purchase_taxable, invoice_no, invoice_taxable, purchased_at, invoice_due_at, invoiced_at, eway_at, shipped_at, grn_due_on, grn_at")
        .eq("company_id", companyId).is("cancelled_at", null).is("grn_at", null).order("id").range(a, z))
    : none;
  // Orders that shipped long ago but were never closed: 30+ days past the ship date and packed or further.
  const stale = open.filter((o) => { const d = dueDate(o); return !!d && d < addDays(today, -30) && stageReached(o.stage, "packed"); });
  // Why each can't be closed yet: its goods must be bought and billed in Dispatch first.
  const blockerP = team && stale.length
    ? Promise.all(stale.map(async (o) => [o.id, (await supabase.rpc("ship_blocker", { p_order: o.id })).data as string | null] as const))
    : Promise.resolve([]);

  const [{ data: pos }, { data: stages }, { data: checks }, { data: shipRows }] = ids.length
    ? await Promise.all([
        fetchAll((a, z) => supabase.from("factory_pos").select("order_id, factory_id, plan_requested_on, plan_requested_at, factory_sent_at, released_at, buffer_days, lock_requested_at, lock_requested_by, lock_note, mail_requested_at, mailed_at, last_mailed_at, reply_at, reply_text, accepted_at")
          .in("order_id", ids).order("id").range(a, z)).then(keep),
        fetchAll((a, z) => supabase.from("line_stages").select("order_id, line_id, stage, label, planned_on, done_on, not_needed, factory_on").in("order_id", ids).order("id").range(a, z)).then(keep),
        fetchAll((a, z) => supabase.from("qc_checks").select("line_id, kind, result, checked_on").in("order_id", ids).is("cancelled_at", null)
          .order("checked_on", { ascending: false }).order("created_at", { ascending: false }).order("id").range(a, z)).then(keep),
        // Pieces shipped so far, for orders sent in parts.
        loadShipProgress(supabase, ids).then(keep),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }, { data: [] }];
  const shipOf = (o: { id: string }) => orderShip(shipRows ?? [], o.id);
  // Goods already went out: production steps and the ship date are history now, so they don't raise alarms.
  const went = (o: { id: string }) => shipOf(o).shipped > 0;
  // Every piece has gone: only the final QC record (or closing) is left.
  const allGone = (o: { id: string }) => { const sh = shipOf(o); return sh.shipped > 0 && sh.toShip === 0; };

  const buyerOf = new Map(buyers.map((b) => [b.id, buyerName(b)]));
  const factoryName = new Map(factories.map((f) => [f.id, f.name]));
  const extraLabel = new Map((stages ?? []).filter((s) => s.label).map((s) => [s.stage, String(s.label)]));
  const stepLabel = (k: string) => TNA_STEPS.find((s) => s.key === k)?.label ?? extraLabel.get(k) ?? k;
  const stepIndex = (k: string) => { const i = TNA_STEPS.findIndex((s) => s.key === k); return i < 0 ? TNA_STEPS.length : i; };
  const stageOf = new Map((stages ?? []).map((s) => [`${s.line_id}:${s.stage}`, s]));
  // A style's steps as the quick sheet and the factory chase read them.
  const qStyle = (l: { id: string; style: string; colour: string | null; qty: number; factory_id: string | null; product?: string | null }): QStyle => ({
    id: l.id, style: l.style, colour: l.colour ?? "", qty: l.qty, hasRate: true, factoryId: l.factory_id, fabric: l.product === "fabric",
    steps: [
      ...TNA_STEPS.map((t) => { const r = stageOf.get(`${l.id}:${t.key}`); return { key: t.key, label: t.label, planned_on: r?.planned_on ?? "", done_on: r?.done_on ?? "", not_needed: !!r?.not_needed, extra: false }; }),
      ...(stages ?? []).filter((s) => s.line_id === l.id && s.stage.startsWith("extra_"))
        .map((s) => ({ key: s.stage, label: String(s.label ?? ""), planned_on: s.planned_on ?? "", done_on: s.done_on ?? "", not_needed: !!s.not_needed, extra: true })),
    ],
  });
  const liveLine = new Set(open.flatMap((o) => (o.order_lines ?? []).map((l) => l.id)));
  // Steps that count: on a style still on the order and not marked not needed.
  const live = (stages ?? []).filter((s) => liveLine.has(s.line_id) && !s.not_needed);
  const latest = (lineId: string, kinds: string[]) => (checks ?? []).find((c) => c.line_id === lineId && kinds.includes(c.kind));
  // Days the order's latest style will likely miss the ship date by: each late step pushes the later ones back.
  const riskDays = (o: (typeof open)[number]) =>
    forecast(o.order_lines ?? [], (stages ?? []).filter((s) => !s.not_needed), dueDate(o), today, paceLookup(pace, o.order_lines ?? [], (id) => factoryName.get(id) ?? "This factory"),
      (id) => (pos ?? []).some((p) => p.order_id === o.id && p.factory_id === o.order_lines?.find((l) => l.id === id)?.factory_id && !!p.released_at))?.daysLate ?? 0;

  const staleIds = new Set(stale.map((o) => o.id));
  const staleBlocker = new Map(await blockerP);
  const active = open.filter((o) => !staleIds.has(o.id));
  const base = (o: (typeof open)[number]) => ({ code: o.order_no, title: `${buyerOf.get(o.buyer_id) ?? ""}${o.buyer_po ? ` · PO ${o.buyer_po}` : ""}` });

  // Factory POs: ask for the plan, chase it, release it. A factory that hasn't sent its TNA within 24 hours is critical.
  const now = nowMs();
  // Factory rates come separately: the database gives them only to the orders team and Accounts.
  const { data: rates } = keep(await ratesP);
  const hasPo = new Set(((await withPoP).data ?? []) as string[]);
  const priceOf = new Map(((rates ?? []) as LinePrice[]).map((r) => [r.id, r]));
  // Factories chased on WhatsApp today, and what each step done today by this person adds up to.
  const [{ data: chases }, [{ data: links }, origin], { count: doneToday }] = await chaseP;
  const linkOf = new Map((links ?? []).map((l) => [l.factory_id, `${origin}/f/${l.secret}`]));
  const chasedToday = new Set((chases ?? []).map((c) => `${c.factory_id}:${c.order_id}`));
  const factoryPhone = new Map(factories.map((f) => [f.id, f.phone]));
  const lateSteps = (o: (typeof open)[number], f: string) => live.filter((s) => s.order_id === o.id && !s.done_on && s.planned_on && s.planned_on < today
    && (o.order_lines ?? []).some((l) => l.id === s.line_id && l.factory_id === f)).length;
  // A WhatsApp chase to the order's factory with the most late steps (or the one given), its message written from the plan.
  const chaseFor = (o: (typeof open)[number], only?: string, text?: string): Item["chase"] => {
    const lines = o.order_lines ?? [];
    const facs = only ? [only] : ([...new Set(lines.map((l) => l.factory_id).filter(Boolean))] as string[]).sort((a, b) => lateSteps(o, b) - lateSteps(o, a));
    const f = facs[0];
    if (!f || !team) return undefined;
    const po = (pos ?? []).find((p) => p.order_id === o.id && p.factory_id === f);
    const due = dueDate(o);
    const target = due && po?.buffer_days != null ? addDays(due, -po.buffer_days) : "";
    const msg = text ?? chaseText(o.order_no, o.buyer_po ?? "", factoryName.get(f) ?? "", lines.filter((l) => l.factory_id === f).map(qStyle), today, target, linkOf.get(f));
    return { href: waLink(factoryPhone.get(f), msg), factoryId: f, orderId: o.id, chased: chasedToday.has(`${f}:${o.id}`) };
  };
  // Factories behind plan, one WhatsApp each listing every late order.
  const chaseList = team
    ? buildUpdates({ orders: active, stages: stages ?? [], pos: pos ?? [], factories: factories.map((f) => ({ ...f, link: linkOf.get(f.id) })), buyerName: () => "", chased: new Set((chases ?? []).map((c) => c.factory_id)), today }).chases
    : [];
  const releasedFor = (o: { id: string }) => (pos ?? []).some((p) => p.order_id === o.id && p.released_at);
  const now_: Item[] = [];
  const soon: Item[] = [];
  const waiting: Item[] = [];
  // A colleague tagged me in a note: it sits with the order's other jobs until I reply or tap Done.
  if (notesP) {
    const [{ data: tags, error: tagErr }, people] = await notesP;
    if (tagErr) errors.push(tagErr.message);
    const nameOf = new Map(people.map((m) => [m.user_id, personName(m)]));
    for (const n of tags ?? []) {
      const o = (Array.isArray(n.orders) ? n.orders[0] : n.orders) as { order_no: string; buyer_id: string; buyer_po: string | null; removed_at: string | null } | null;
      if (!o || o.removed_at) continue;
      const text = n.body.replace(/\s+/g, " ");
      now_.push({
        key: `note:${n.id}`, href: `/orders/${n.order_id}#talk`, sev: "warn", code: o.order_no,
        title: `${buyerOf.get(o.buyer_id) ?? ""}${o.buyer_po ? ` · PO ${o.buyer_po}` : ""}`,
        chip: { text: `${nameOf.get(n.created_by) ?? "Someone"} tagged you`, cls: "warn" },
        detail: `\u201c${text.length > 140 ? `${text.slice(0, 137)}…` : text}\u201d · ${waitedText(n.created_at, now)} ago`,
        action: "Reply", sort: n.created_at,
      });
    }
  }
  // A buyer wrote about an order: one line per order with its newest message, until someone answers.
  if (buyerMsgP) {
    const { data: msgs, error: msgErr } = await buyerMsgP;
    if (msgErr) errors.push(msgErr.message);
    const byOrder = new Map<string, { n: number; body: string; at: string; first: string; o: { order_no: string; buyer_id: string; buyer_po: string | null } }>();
    for (const m of msgs ?? []) {
      const o = (Array.isArray(m.orders) ? m.orders[0] : m.orders) as { order_no: string; buyer_id: string; buyer_po: string | null; merchandiser_id: string | null; removed_at: string | null } | null;
      if (!o || o.removed_at) continue;
      if (o.merchandiser_id ? o.merchandiser_id !== me?.id : me?.role !== "owner") continue;
      const was = byOrder.get(m.order_id);
      byOrder.set(m.order_id, { n: (was?.n ?? 0) + 1, body: m.body, at: m.created_at, first: was?.first ?? m.created_at, o });
    }
    for (const [orderId, x] of byOrder) {
      const text = x.body.replace(/\s+/g, " ");
      const buyer = buyerOf.get(x.o.buyer_id) ?? "The buyer";
      now_.push({
        key: `buyer-msg:${orderId}`, href: `/orders/${orderId}#buyer-talk`, sev: "warn", code: x.o.order_no,
        title: `${buyerOf.get(x.o.buyer_id) ?? ""}${x.o.buyer_po ? ` · PO ${x.o.buyer_po}` : ""}`,
        chip: { text: x.n > 1 ? `${buyer} wrote ${x.n} times` : `${buyer} wrote`, cls: "warn" },
        detail: `\u201c${text.length > 140 ? `${text.slice(0, 137)}…` : text}\u201d · ${waitedText(x.first, now)} ago`,
        action: "Answer", sort: x.first,
      });
    }
  }
  // A factory asked for a new date: one line per ask, until someone agrees or says no on the order.
  if (factoryAskP) {
    const { data: asks, error: askErr } = await factoryAskP;
    if (askErr) errors.push(askErr.message);
    for (const x of asks ?? []) {
      const one = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? v[0] ?? null : v);
      const o = one(x.orders as unknown as { order_no: string; buyer_id: string; buyer_po: string | null; merchandiser_id: string | null; removed_at: string | null; status: string } | null);
      if (!o || o.removed_at || o.status !== "open") continue;
      if (o.merchandiser_id ? o.merchandiser_id !== me?.id : me?.role !== "owner") continue;
      const style = one(x.order_lines as unknown as { style: string } | null)?.style ?? "";
      const factory = one(x.factories as unknown as { name: string } | null)?.name ?? "The factory";
      const step = TNA_STEPS.find((t) => t.key === x.stage)?.label ?? "a step";
      const why = x.reason.replace(/\s+/g, " ");
      now_.push({
        key: `factory-ask:${x.id}`, href: `/orders/${x.order_id}?tab=styles`, sev: "warn", code: o.order_no,
        title: `${buyerOf.get(o.buyer_id) ?? ""}${o.buyer_po ? ` · PO ${o.buyer_po}` : ""}`,
        chip: { text: `${factory} asks for a new date`, cls: "warn" },
        detail: `${style} ${step} to ${dm(x.new_on)}: \u201c${why.length > 120 ? `${why.slice(0, 117)}…` : why}\u201d · ${waitedText(x.created_at, now)} ago`,
        action: "Answer", sort: x.created_at,
      });
    }
  }
  // A factory's goods are ready: one line per notice, until someone marks it seen on the order.
  if (readyP) {
    const { data: rows, error: rErr } = await readyP;
    if (rErr) errors.push(rErr.message);
    for (const x of rows ?? []) {
      const one = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? v[0] ?? null : v);
      const o = one(x.orders as unknown as { order_no: string; buyer_id: string; buyer_po: string | null; merchandiser_id: string | null; removed_at: string | null; status: string } | null);
      if (!o || o.removed_at || o.status !== "open") continue;
      if (o.merchandiser_id ? o.merchandiser_id !== me?.id : me?.role !== "owner") continue;
      const factory = one(x.factories as unknown as { name: string } | null)?.name ?? "The factory";
      const pcs = (x.lines as { pieces: number }[]).reduce((n, l) => n + l.pieces, 0);
      now_.push({
        key: `goods-ready:${x.id}`, href: `/orders/${x.order_id}?tab=styles`, sev: "warn", code: o.order_no,
        title: `${buyerOf.get(o.buyer_id) ?? ""}${o.buyer_po ? ` · PO ${o.buyer_po}` : ""}`,
        chip: { text: `${factory}: goods ready`, cls: "warn" },
        detail: `${qty(pcs)} pcs in ${x.cartons} ${x.cartons === 1 ? "carton" : "cartons"} from ${dm(x.ready_on)}. Plan Final QC and pickup · ${waitedText(x.created_at, now)} ago`,
        action: "Plan QC", sort: x.created_at,
      });
    }
  }
  // Quotes closed on a style open to factories: one line per style until someone awards it or closes it.
  if (marketP) {
    const { data: rows, error: mErr } = await marketP;
    if (mErr) errors.push(mErr.message);
    for (const x of rows ?? []) {
      const one = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? v[0] ?? null : v);
      const o = one(x.orders as unknown as { order_no: string; buyer_id: string; buyer_po: string | null; merchandiser_id: string | null; removed_at: string | null; status: string } | null);
      if (!o || o.removed_at || o.status !== "open") continue;
      if (o.merchandiser_id ? o.merchandiser_id !== me?.id : me?.role !== "owner") continue;
      const style = one(x.order_lines as unknown as { style: string } | null)?.style ?? "A style";
      const n = ((x.market_quotes ?? []) as { withdrawn_at: string | null }[]).filter((q) => !q.withdrawn_at).length;
      now_.push({
        key: `market:${x.id}`, href: `/factories/market/${x.id}`, sev: "warn", code: o.order_no,
        title: `${buyerOf.get(o.buyer_id) ?? ""}${o.buyer_po ? ` · PO ${o.buyer_po}` : ""}`,
        chip: { text: n ? `${style}: ${n} factory ${n === 1 ? "quote" : "quotes"}` : `${style}: no factory quoted`, cls: "warn" },
        detail: n ? `Quotes closed ${dm(x.closes_on)}. Choose a factory` : `Quotes closed ${dm(x.closes_on)}. Pick a factory yourself or close it`,
        action: n ? "Choose" : "Open", sort: `${x.closes_on}T00:00:00Z`,
      });
    }
  }
  // A buyer's costing ask: its sample still to come (waiting), its price to work out, or its answer to act on.
  if (costAskP) {
    const { data: asks, error: cErr } = await costAskP;
    if (cErr) errors.push(cErr.message);
    for (const a of asks ?? []) {
      if (a.merchandiser_id ? a.merchandiser_id !== me?.id : me?.role !== "owner") continue;
      const base_ = { href: `/inquiries/${a.id}`, code: a.inquiry_no, title: `${buyerOf.get(a.buyer_id ?? "") ?? ""} · ${a.product}` };
      const answered = !!a.buyer_answer && !a.answer_seen_at;
      if (a.status === "quoted" && answered && a.buyer_answer === "accepted") {
        now_.push({ key: `cost-ok:${a.id}`, ...base_, sev: "warn", chip: { text: `Accepted ${money(Number(a.quoted_price))}`, cls: "ok" },
          detail: `Accepted on their page${a.buyer_answer_note ? `: \u201c${a.buyer_answer_note.slice(0, 120)}\u201d` : ""}. Make the order when the PO comes · ${waitedText(a.buyer_answer_at!, now)} ago`,
          action: "Make the order", sort: a.buyer_answer_at! });
      } else if (a.status === "quoted" && answered) {
        now_.push({ key: `cost-rev:${a.id}`, ...base_, sev: "warn", chip: { text: "Asked to revise", cls: "warn" },
          detail: `${a.buyer_answer_note ? `\u201c${a.buyer_answer_note.slice(0, 140)}\u201d` : `Wants a new price on ${money(Number(a.quoted_price))}`} · ${waitedText(a.buyer_answer_at!, now)} ago`,
          action: "Revise price", sort: a.buyer_answer_at! });
      } else if (a.status === "new" && a.sample_in_on) {
        now_.push({ key: `cost-due:${a.id}`, ...base_, sev: "warn", chip: { text: "Costing to send", cls: "warn" },
          detail: `Sample in since ${dm(a.sample_in_on)}${a.est_qty ? ` · ${qty(a.est_qty)} pcs` : ""}. Work out the price and send it to their page`,
          action: "Cost it", sort: a.sample_in_on });
      } else if (a.status === "new") {
        waiting.push({ key: `cost-smp:${a.id}`, ...base_, sev: "",
          detail: `Asked for a costing ${waitedText(a.created_at, now)} ago. Mark the sample when it reaches the office`,
          action: "Sample arrived", sort: a.created_at });
      }
    }
  }
  const noTargets: { o: (typeof open)[number]; n: number }[] = [];
  // Factory plans and POs are the orders team's work; Quality doesn't see them.
  const noPoAsked = new Set<string>();
  const shipSoonChip = (due: string | null | undefined): Item["chip"] =>
    !due ? { text: "No ship date", cls: "bad" } : due < addDays(today, 30) ? { text: `Ships ${dm(due)}`, cls: "warn" } : undefined;
  // A PO sent for approval that the owner can't approve yet (the factory's details or papers, a missing photo, the
  // plan): the team sees why on Home, or it would sit as "sent for approval" while the owner sees only a block
  // (Dheeraj, 7 Dec 2026: "this PO is not coming for approval"). The owner sees the same reason under Your approvals.
  const stuck = new Set<string>();
  if (team && !owner) {
    const asked = (pos ?? []).filter((p) => p.lock_requested_at && !p.released_at && open.some((o) => o.id === p.order_id));
    const whys = await Promise.all(asked.map(async (p) => {
      const [{ data: r }, { data: s }] = await Promise.all([
        supabase.rpc("release_blocker", { p_order: p.order_id, p_factory: p.factory_id }),
        supabase.rpc("po_send_blocker", { p_order: p.order_id, p_factory: p.factory_id }),
      ]);
      return (r as string | null) || (s as string | null);
    }));
    asked.forEach((p, i) => {
      const why = whys[i];
      const o = open.find((x) => x.id === p.order_id)!;
      if (!why) return;
      stuck.add(`${p.order_id}:${p.factory_id}`);
      const kyc = isKycBlock(why);
      const fname = factoryName.get(p.factory_id) ?? "The factory";
      now_.push({ key: `stuck:${p.order_id}:${p.factory_id}`, ...base(o), sev: "warn",
        href: fixFor(why, o.id, p.factory_id)?.href ?? `/orders/${o.id}/factory-po/${p.factory_id}`,
        // The missing items lead, so they show even when the line is cut short on a phone.
        detail: kyc ? `Missing ${blockerLine(why)!.replace(/^.*?Missing: /, "").replace(/\.$/, "")} · ${fname}` : `${blockerLine(why)} · ${fname}`,
        chip: { text: "Owner can't approve", cls: "warn" }, action: kyc ? "Add details" : "Fix the PO", sort: `1${p.lock_requested_at}` });
    });
  }
  // An approved factory PO the factory hasn't accepted: its reply waiting for an answer (follow-ups pause until the team
  // answers), or the emailing that stopped (the scheduled run was off 9 Nov to 7 Dec 2026 and six approved POs sat as
  // "Queued" for weeks with nothing on Home). Both used to show only on the PO page.
  if (team) {
    for (const p of pos ?? []) {
      const o = open.find((x) => x.id === p.order_id);
      if (!o || !p.released_at || p.accepted_at) continue;
      const fname = factoryName.get(p.factory_id) ?? "The factory";
      const href = `/orders/${o.id}/factory-po/${p.factory_id}`;
      if (p.reply_at && (!p.last_mailed_at || p.reply_at > p.last_mailed_at)) {
        now_.push({ key: `poreply:${o.id}:${p.factory_id}`, href, ...base(o), sev: "warn", chip: { text: "Factory replied", cls: "warn" },
          detail: `${fname} replied to the PO${p.reply_text ? `: “${p.reply_text.slice(0, 120)}${p.reply_text.length > 120 ? "…" : ""}”` : ""}. Follow-ups wait until you answer.`,
          action: "Answer", sort: `1${p.reply_at}` });
        continue;
      }
      const st = mailStall({ requestedAt: p.mail_requested_at, mailedAt: p.mailed_at, lastMailedAt: p.last_mailed_at, replyAt: p.reply_at, acceptedAt: p.accepted_at }, now);
      if (!st) continue;
      // Already making it (a step done on its styles): the work says yes better than a reply would, so no chase.
      const itsLines = new Set((o.order_lines ?? []).filter((l) => l.factory_id === p.factory_id).map((l) => l.id));
      if (st.kind === "followups" && (stages ?? []).some((r) => itsLines.has(r.line_id) && r.done_on)) continue;
      now_.push({ key: `postall:${o.id}:${p.factory_id}`, href, ...base(o), sev: "warn", chip: { text: st.kind === "queued" ? "PO not emailed" : "Follow-ups stopped", cls: "warn" },
        detail: st.kind === "queued"
          ? `${fname} · approved ${dm(istDay(st.since))}, never emailed. Send its PO link on WhatsApp.`
          : `${fname} · not accepted, no follow-up since ${dm(istDay(st.since))}. Call them or send the PO link.`,
        action: "Open PO", sort: `1${st.since}` });
    }
  }
  // Past the ship date and not packed yet: a new date comes first, as on the order page (journey), so the order's
  // merchandiser sees it at the top of Home. Its plan and step lines wait until the date is real again.
  const pastDue = new Set<string>();
  for (const o of team ? active : []) {
    const due = dueDate(o);
    if (!due || due >= today || stageReached(o.stage, "packed") || went(o)) continue;
    pastDue.add(o.id);
    now_.push({ key: `date:${o.id}`, href: `/orders/${o.id}#ship`, ...base(o), sev: "bad",
      detail: `Was due ${dm(due)}. Agree a new ship date with the buyer and the factory, and say why it moved.`,
      chip: { text: `${plural(daysBetween(due, today), "day")} late`, cls: "bad" }, action: "Set new ship date", sort: `0${due}` });
  }
  for (const o of team ? active.filter((x) => !pastDue.has(x.id)) : []) {
    const lines = o.order_lines ?? [];
    const href = `/orders/${o.id}#tna`;
    for (const f of [...new Set(lines.map((l) => l.factory_id).filter(Boolean))] as string[]) {
      const po = (pos ?? []).find((p) => p.order_id === o.id && p.factory_id === f);
      const fl = lines.filter((l) => l.factory_id === f);
      const fname = factoryName.get(f) ?? "Factory";
      // Each style's steps: standard ones not marked not needed, plus its extra steps.
      const rows = fl.flatMap((l) => [
        ...TNA_STEPS.map((s) => stageOf.get(`${l.id}:${s.key}`) ?? { planned_on: null, factory_on: null, not_needed: false, done_on: null }),
        ...(stages ?? []).filter((s) => s.line_id === l.id && s.stage.startsWith("extra_")),
      ]).filter((r) => !r.not_needed);
      const noTarget = rows.filter((r) => !r.planned_on).length;
      // A PO sent for the owner's approval sits in the owner's own list, Your approvals, not in To do.
      if (owner && po?.lock_requested_at && !po.released_at) continue;
      if (po?.released_at) {
        // A released PO's steps without a target can't show as late, so ask for the missing targets.
        const untracked = rows.filter((r) => !r.planned_on && !r.done_on).length;
        if (untracked) noTargets.push({ o, n: untracked });
        continue;
      }
      // Factory and rates are in but no buyer PO on file yet: that comes next, as on the order page, before a plan is set or sent.
      if (!hasPo.has(o.id) && lines.every((l) => l.factory_id && priceOf.get(l.id)?.factory_rate != null) && !po?.lock_requested_at && !po?.plan_requested_at && !po?.plan_requested_on) {
        if (sales && !noPoAsked.has(o.id)) {
          noPoAsked.add(o.id);
          now_.push({ key: `nopo:${o.id}`, href: `/orders/${o.id}#details-po`, ...base(o), sev: "warn",
            detail: "Add the buyer's PO first: a factory PO goes out only against it. Then start production.",
            chip: shipSoonChip(dueDate(o)), action: "Add buyer PO", sort: `1${dueDate(o) ?? "9999"}` });
        }
        continue;
      }
      // Nothing planned yet for this factory: one line that starts its production from a sheet.
      if (noTarget === rows.length && !po?.plan_requested_at && !po?.plan_requested_on) {
        const due = dueDate(o);
        now_.push({ key: `start:${o.id}:${f}`, href, ...base(o), sev: "warn", sheet: { orderId: o.id, mode: "start", factoryId: f },
          // A ship date a month or more away is no reason for a chip; it reads as part of the detail.
          detail: `${fname} · ${plural(fl.length, "style")} · not started yet${due && due >= addDays(today, 30) ? ` · ships ${dm(due)}` : ""}. Set the whole plan in one go.`,
          chip: shipSoonChip(due),
          action: "Start production", sort: `1${due ?? "9999"}` });
        continue;
      }
      // The PO target date: delivery less the buffer. Targets after it block the release, as on the order page.
      const due = dueDate(o);
      const target = due && po?.buffer_days != null ? addDays(due, -po.buffer_days) : "";
      const gaps = fl.filter((l) => priceOf.get(l.id)?.factory_rate == null).length + noTarget
        + rows.filter((r) => !r.factory_on || (r.planned_on && r.factory_on > r.planned_on)).length
        + (target ? rows.filter((r) => r.planned_on && r.planned_on > target).length : 0);
      const dueAt = po?.plan_requested_at ? planDueAt(po.plan_requested_at) : null;
      // A plan sent before the team asked again doesn't answer the new request.
      const sent = !!po?.factory_sent_at && (!po.plan_requested_at || po.factory_sent_at >= po.plan_requested_at);
      const item = { key: `po:${o.id}:${f}`, href, ...base(o), sort: o.order_no, sheet: { orderId: o.id, mode: "start" as const, factoryId: f } };
      if (dueAt && !sent && dueAt.getTime() < now) {
        const hours = Math.floor((now - dueAt.getTime()) / 3_600_000);
        now_.push({ ...item, sev: "bad", detail: `${fname} hasn't sent its dates within ${PLAN_HOURS} hours. Chase them, or tap Factory agreed if they said yes on the phone.`,
          chip: { text: hours ? `${plural(hours, "hour")} past deadline` : "Just past deadline", cls: "bad" }, action: "Factory agreed", sort: dueAt.toISOString(),
          chase: chaseFor(o, f, `*${o.order_no}${o.buyer_po ? ` · PO ${o.buyer_po}` : ""} · ${fname}*\nPlease send your dates for these styles today, or tell us you agree to ours: ${fl.map((l) => l.style).join(", ")}.${linkOf.get(f) ? `\n\n${panelLine(linkOf.get(f))}` : ""}`) });
      } else if (stuck.has(`${o.id}:${f}`)) {
        // Already on To do above, with why the owner can't approve it.
      } else if (!gaps && po?.lock_requested_at) {
        // Every factory PO waits for the owner's lock (Dheeraj, 20 Oct 2026); the owner sees these under Your approvals.
        waiting.push({ ...item, sev: "", detail: `${fname} · sent for approval ${dayTimeAt(new Date(po.lock_requested_at))}`, action: "See plan" });
      } else if (!gaps && po?.lock_note && me?.role !== "owner") {
        now_.push({ ...item, sev: "warn", detail: `${fname} · the owner sent the PO back: ${po.lock_note}`, action: "Fix and send again" });
      } else if (!gaps) {
        soon.push({ ...item, sev: "ok", detail: `${fname} · plan is complete`, action: me?.role === "owner" ? "Approve and send" : "Send for approval" });
      } else if (!po?.plan_requested_at && !po?.plan_requested_on) {
        now_.push({ ...item, sev: "warn", detail: `${fname} · part planned. Finish the plan and start production in one go.`, action: "Start production" });
      } else if (sent) {
        soon.push({ ...item, sheet: undefined, sev: "warn", detail: `${fname} sent its TNA · ${plural(gaps, "item")} to sort before release`, action: "Review TNA" });
      } else {
        waiting.push({ ...item, sev: "", detail: `${fname} asked for its TNA${po?.plan_requested_at ? ` ${dayTimeAt(new Date(po.plan_requested_at))}` : ` on ${day(po?.plan_requested_on)}`}`,
          chip: dueAt ? { text: `Due ${dayTimeAt(dueAt)}`, cls: "warn" } : undefined, action: "Factory agreed" });
      }
    }
    if (lines.some((l) => !l.factory_id)) {
      now_.push({ key: `nof:${o.id}`, href: `/orders/${o.id}#details`, sev: "warn", ...base(o), sheet: { orderId: o.id, mode: "start", factoryId: "" },
        detail: `${plural(lines.filter((l) => !l.factory_id).length, "style")} with no factory yet. Pick it and start production.`, action: "Start production", sort: `1${dueDate(o) ?? "9999"}` });
    }
  }
  // Steps without a target date can't show as late: one line for every order that has them.
  if (noTargets.length) {
    const missing = new Map<string, { o: (typeof open)[number]; n: number }>();
    for (const x of noTargets) missing.set(x.o.id, { o: x.o, n: (missing.get(x.o.id)?.n ?? 0) + x.n });
    const list = [...missing.values()].sort((a, b) => a.o.order_no.localeCompare(b.o.order_no));
    const steps = list.reduce((t, x) => t + x.n, 0);
    now_.push({
      key: "notargets", href: `/orders/${list[0].o.id}#tna`, sev: "warn",
      title: list.length === 1 ? `${list[0].o.order_no} has ${plural(steps, "step")} without a target date` : `${list.length} orders have steps without a target date`,
      detail: `${plural(steps, "step")} in all. Delays can't show until every step has a target; then ask the factory for its TNA.`,
      action: "Set targets", links: list.map((x) => ({ href: `/orders/${x.o.id}#tna`, text: `${x.o.order_no} · ${plural(x.n, "step")}` })), sort: "",
    });
  }

  // What Quality last saw on the floor: fresh news on a late step is shown with it, and isn't asked for again.
  const { data: floorRows } = keep(await floorP);
  const floorRecent = (floorRows ?? []) as { order_id: string; line_id: string; factory_id: string; stage: string; status: string; qty_done: number | null; expected_on: string | null; note: string | null; visited_on: string; created_by: string | null; created_at: string }[];
  const freshFrom = addDays(today, -FRESH_DAYS);
  const heard = new Set(floorRecent.filter((u) => u.visited_on >= freshFrom).map((u) => `${u.line_id}:${u.stage}`));
  const floorNews = (o: (typeof open)[number]) => {
    const u = floorRecent.find((x) => x.order_id === o.id && x.visited_on >= freshFrom && x.status !== "done");
    const l = u && (o.order_lines ?? []).find((x) => x.id === u.line_id);
    return u && l ? ` · From the floor ${dm(u.visited_on)}: ${l.style} ${floorLine(u, stepLabel(u.stage), `${qty(l.qty)} ${l.product === "fabric" ? "m" : "pcs"}`, dm)}` : "";
  };

  // Steps past their target with no Done date, one line per order. Red only when the ship date is at risk;
  // otherwise it is most likely done and not marked yet, so it asks for an update in amber.
  const quality = me?.role === "quality";
  // Quality's own work among them: an inspection (inline, mid-line, final) no style has passed yet.
  const qcOpen = (s: (typeof live)[number]) => {
    const kinds = TNA_STEPS.find((t) => t.key === s.stage)?.qc;
    return !!kinds && ["inline", "midline", "final_qc"].includes(s.stage) && latest(s.line_id, kinds)?.result !== "pass";
  };
  const overdueBy = new Map<string, typeof live>();
  for (const s of live) if (!s.done_on && s.planned_on && s.planned_on < today && (!quality || qcOpen(s))) overdueBy.set(s.order_id, [...(overdueBy.get(s.order_id) ?? []), s]);
  for (const o of active) {
    const late = overdueBy.get(o.id);
    if (!late || pastDue.has(o.id) || went(o)) continue;
    // Targets past on a plan that isn't locked yet: the Start production line above covers them.
    if (team && !releasedFor(o)) continue;
    const due = dueDate(o);
    const labels = [...new Set(late.sort((a, b) => stepIndex(a.stage) - stepIndex(b.stage)).map((s) => stepLabel(s.stage)))];
    const styles = new Set(late.map((s) => s.line_id)).size;
    const lines = (o.order_lines ?? []).length;
    const facts = `${lines > 1 ? ` · ${styles === lines ? `all ${lines} styles` : `${styles} of ${lines} styles`}` : ""}${due ? ` · ships ${dm(due)}` : ""}`;
    if (quality) {
      // Inspections are Quality's to record: the oldest one first, opened straight in the QC sheet.
      const first = late.reduce((m, s) => (s.planned_on! < m.planned_on! ? s : m), late[0]);
      const kind = TNA_STEPS.find((t) => t.key === first.stage)!.qc![0];
      now_.push({ key: `late:${o.id}`, href: `/orders/${o.id}#qc`, sev: "bad", ...base(o),
        detail: `Not recorded yet: ${labels.join(", ")} · first planned ${dm(first.planned_on!)}${facts}`,
        chip: { text: `${plural(daysBetween(first.planned_on!, today), "day")} overdue`, cls: "bad" },
        action: "Record QC", sort: first.planned_on!, qc: { orderId: o.id, kind } });
      continue;
    }
    const risk = !due || due < today || riskDays(o) > 0;
    now_.push({
      key: `late:${o.id}`, href: due || !team ? `/orders/${o.id}#tna` : `/orders/${o.id}#details`, sev: risk ? "bad" : "warn", ...base(o),
      detail: `${plural(late.length, "step")} past target with no Done date: ${labels.slice(0, 3).join(", ")}${labels.length > 3 ? ` and ${labels.length - 3} more` : ""}${floorNews(o)}${facts}`,
      chip: !due ? { text: "No ship date", cls: "bad" } : due < today ? { text: `${plural(daysBetween(due, today), "day")} late`, cls: "bad" }
        : riskDays(o) ? { text: riskLate(riskDays(o)), cls: "bad" } : { text: "Needs update", cls: "warn" },
      action: due ? "Update" : "Set ship date", sort: due ?? "",
      ...(due ? { sheet: { orderId: o.id, mode: "update" as const } } : {}), chase: chaseFor(o),
    });
  }

  // Steps due this week, one line per order.
  const weekBy = new Map<string, typeof live>();
  for (const s of live) if (!s.done_on && s.planned_on && s.planned_on >= today && s.planned_on <= week) weekBy.set(s.order_id, [...(weekBy.get(s.order_id) ?? []), s]);
  for (const o of active) {
    const due = weekBy.get(o.id);
    if (!due || pastDue.has(o.id)) continue;
    const first = due.reduce((m, s) => (s.planned_on! < m ? s.planned_on! : m), due[0].planned_on!);
    const steps = [...new Map(due.sort((a, b) => a.planned_on!.localeCompare(b.planned_on!)).map((s) => [s.stage, s.planned_on!])).entries()];
    const chip = when(first, today);
    // Quality's own work: the QC checks among these steps that no style has passed yet.
    const qcKinds = steps.flatMap(([k]) => {
      const kinds = TNA_STEPS.find((s) => s.key === k)?.qc;
      return kinds && due.some((s) => s.stage === k && latest(s.line_id, kinds)?.result !== "pass") ? [kinds[0]] : [];
    });
    const qcDue = qcKinds.map(qcKindLabel);
    if (me?.role === "quality" && !qcDue.length) continue;
    soon.push({
      key: `week:${o.id}`, href: me?.role === "quality" ? `/orders/${o.id}#qc` : `/orders/${o.id}#tna`, sev: chip.cls, ...base(o),
      detail: me?.role === "quality" ? `${qcDue.join(", ")} QC · planned ${dm(first)}`
        : steps.slice(0, 4).map(([k, d]) => `${stepLabel(k)} ${dm(d)}`).join(", ") + (steps.length > 4 ? ` and ${steps.length - 4} more` : "") + (qcDue.length ? " · QC needed" : ""),
      chip, action: me?.role === "quality" ? "Record QC" : "Update", sort: first + o.order_no,
      ...(me?.role === "quality" ? { qc: { orderId: o.id, kind: qcKinds[0] } } : { sheet: { orderId: o.id, mode: "update" as const } }),
    });
  }

  // Quality's factory visits (Dheeraj, 26 Oct 2026): every factory with production running is visited at least every
  // VISIT_DAYS days, and sooner when a step is late with no word from the floor. One line per factory, red first.
  if (quality) {
    const lastVisit = new Map<string, string>();
    for (const u of floorRecent) if (!lastVisit.has(u.factory_id) || u.visited_on > lastVisit.get(u.factory_id)!) lastVisit.set(u.factory_id, u.visited_on);
    const byFactory = new Map<string, { o: (typeof active)[number]; l: NonNullable<(typeof active)[number]["order_lines"]>[number] }[]>();
    for (const o of active) {
      for (const l of o.order_lines ?? []) {
        if (!l.factory_id || !(pos ?? []).some((p) => p.order_id === o.id && p.factory_id === l.factory_id && p.released_at)) continue;
        if (!live.some((s) => s.line_id === l.id && !s.done_on)) continue;
        byFactory.set(l.factory_id, [...(byFactory.get(l.factory_id) ?? []), { o, l }]);
      }
    }
    const soonTo = addDays(today, VISIT_DAYS);
    for (const [f, rows] of byFactory) {
      const lineIds = new Set(rows.map((r) => r.l.id));
      const open_ = live.filter((s) => lineIds.has(s.line_id) && !s.done_on && s.planned_on);
      const stale = open_.filter((s) => s.planned_on! < today && !heard.has(`${s.line_id}:${s.stage}`)).sort((a, b) => a.planned_on!.localeCompare(b.planned_on!));
      const dueSoon = open_.filter((s) => s.planned_on! >= today && s.planned_on! <= soonTo).sort((a, b) => a.planned_on!.localeCompare(b.planned_on!));
      const last = lastVisit.get(f) ?? null;
      const visitDue = !last || daysBetween(last, today) >= VISIT_DAYS;
      if (!stale.length && !dueSoon.length && !visitDue) continue;
      const orderNos = [...new Set(rows.map((r) => r.o.order_no))];
      const named = (ss: typeof open_) => [...new Set(ss.map((s) => stepLabel(s.stage)))].slice(0, 3).join(", ");
      now_.push({
        key: `visit:${f}`, href: `/orders/${rows[0].o.id}#floor`, sev: stale.length ? "bad" : "warn",
        title: factoryName.get(f) ?? "Factory",
        // The chip says what is wrong; the detail adds when it was last visited unless the chip already says so.
        detail: (stale.length || !visitDue ? `${visitedText(last, today)} · ` : "")
          + (stale.length ? `no word yet on ${named(stale)}` : dueSoon.length ? `${named(dueSoon)} due by ${dm(dueSoon[dueSoon.length - 1].planned_on!)}` : "production running")
          + ` · ${orderNos.slice(0, 3).join(", ")}${orderNos.length > 3 ? ` and ${orderNos.length - 3} more` : ""}, ${plural(lineIds.size, "style")}`,
        chip: stale.length ? { text: `${plural(stale.length, "step")} late`, cls: "bad" } : visitDue ? { text: visitedText(last, today), cls: "warn" } : { text: `Due by ${dm(dueSoon[0].planned_on!)}`, cls: "warn" },
        action: "Start visit", sort: stale[0]?.planned_on ?? last ?? "", visit: { factoryId: f },
      });
    }
  }

  // Goods Quality rejected on a visit, until the step is checked again (QC, 29 Oct 2026): one line per style and step.
  // A later update on the step, a passed re-check or its Done date clears it.
  if (quality) {
    const seen = new Set<string>();
    for (const u of floorRecent) {
      const k = `${u.line_id}:${u.stage}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const o = active.find((x) => x.id === u.order_id);
      const l = o?.order_lines?.find((x) => x.id === u.line_id);
      const step = stepLabel(u.stage);
      if (!o || !l || !isRejection(u, step)) continue;
      const kind = INSPECTION_KIND[u.stage];
      if (kind ? latest(l.id, kind === "final" ? SHIP_QC : [kind])?.result === "pass"
        : live.some((s) => s.line_id === l.id && s.stage === u.stage && s.done_on && s.done_on >= u.visited_on)) continue;
      const note = floorNote(u.note ?? "", step);
      const due = !!u.expected_on && u.expected_on <= today;
      now_.push({
        key: `reject:${k}`, href: `/orders/${o.id}#floor`, sev: "warn", ...base(o),
        detail: `${l.style} · ${floorLine(u, step, `${qty(l.qty)} ${l.product === "fabric" ? "m" : "pcs"}`, dm)} on ${dm(u.visited_on)}${note ? `: ${note}` : ""}`,
        chip: { text: due ? "Re-check due" : "Rejected", cls: "warn" }, action: "Re-check", sort: u.expected_on ?? u.visited_on, visit: { orderId: o.id },
      });
    }
  }

  // Shipping within two weeks without a passed final QC.
  for (const o of active) {
    const due = dueDate(o);
    const notPassed = (o.order_lines ?? []).filter((l) => latest(l.id, SHIP_QC)?.result !== "pass");
    if (!due || due < today || due > addDays(today, 14) || !notPassed.length || went(o)) continue;
    const chip = when(due, today);
    soon.push({ key: `ship:${o.id}`, href: `/orders/${o.id}#qc`, sev: chip.cls, ...base(o),
      detail: `Ships ${dm(due)} · final QC not passed for ${notPassed.length === (o.order_lines ?? []).length ? "any style" : notPassed.map((l) => l.style).join(", ")}`,
      chip: { text: `Ships in ${plural(daysBetween(today, due), "day")}`, cls: chip.cls }, action: canRecordQc(me) ? "Record final QC" : "Plan final QC", sort: due + o.order_no,
      ...(canRecordQc(me) ? { qc: { orderId: o.id, kind: "final" } } : {}) });
  }

  // The PPM before cutting (Dheeraj, 7 Dec 2026): a style whose PP sample is approved and whose PPM isn't held yet, or
  // whose cutting waits on actions agreed at it. One line per order, amber from two days before its hold-by day.
  if (team || canRecordQc(me)) {
    const ppmRead = await ppmP;
    for (const o of active) {
      const ls = o.order_lines ?? [];
      const st = ppmStates(ls, live.filter((x) => x.order_id === o.id), ppmRead);
      const due = ls.filter((l) => st.get(l.id)?.state === "due");
      const acts = ls.filter((l) => st.get(l.id)?.state === "actions");
      if (!due.length && !acts.length) continue;
      const by = [...due, ...acts].map((l) => st.get(l.id)!.target).filter((t): t is string => !!t).sort()[0] ?? null;
      const near = !by || by <= addDays(today, 2);
      const names = (xs: typeof ls) => `${xs.slice(0, 3).map((l) => l.style).join(", ")}${xs.length > 3 ? ` and ${xs.length - 3} more` : ""}`;
      const item: Item = {
        key: `ppm:${o.id}`, href: `/orders/${o.id}/ppm${due[0] ? `?line=${due[0].id}` : ""}`, sev: near ? "warn" : "", ...base(o),
        detail: [due.length ? `PPM with the factory before cutting: ${names(due)}` : "", acts.length ? `Cutting waits on PPM actions: ${names(acts)}` : ""].filter(Boolean).join(" · "),
        chip: { text: !by ? "PP sample approved" : by < today ? `Was due ${dm(by)}` : by === today ? "Hold it today" : `Hold by ${dm(by)}`, cls: near ? "warn" : "" },
        action: due.length ? "Record PPM" : "Open actions", sort: by ?? "",
      };
      (near ? now_ : soon).push(item);
    }
  }

  // Steps factories marked done with photos in their panel, waiting for the orders team or Quality to confirm.
  const { data: ups } = keep(await upsP);
  for (const o of open) {
    const mine = (ups ?? []).filter((u) => u.order_id === o.id);
    if (!mine.length) continue;
    const styleOf = new Map((o.order_lines ?? []).map((l) => [l.id, l.style]));
    now_.push({ key: `upd:${o.id}`, href: `/orders/${o.id}#tna`, sev: "warn", ...base(o),
      detail: `Factory marked ${mine.length === 1 ? "a step" : `${mine.length} steps`} done, with photos: ${mine.slice(0, 3).map((u) => `${styleOf.get(u.line_id) ?? ""} ${stepLabel(u.stage)}`.trim()).join(", ")}${mine.length > 3 ? ` and ${mine.length - 3} more` : ""}`,
      action: "Check and confirm", sort: mine[0].created_at });
  }

  // Samples (Fit, strike off, PP, size set): each style's latest round decides. Sent by the factory: check and send on.
  // With the buyer: a reminder after 5 days. Changes asked: the factory is making the next round.
  const { data: rounds } = keep(await roundsP);
  const latestRound = new Map<string, { order_id: string; line_id: string; stage: string; round: number; status: SampleStatus; sent_at: string; forwarded_at: string | null; dispatched_on: string | null; answered_at: string | null }>();
  for (const r of rounds ?? []) latestRound.set(`${r.line_id}:${r.stage}`, r);
  for (const o of open) {
    const styleOf = new Map((o.order_lines ?? []).map((l) => [l.id, l.style]));
    const mine = [...latestRound.values()].filter((r) => r.order_id === o.id && styleOf.has(r.line_id) && !stageOf.get(`${r.line_id}:${r.stage}`)?.done_on);
    const named = (rs: typeof mine) => `${rs.slice(0, 3).map((r) => `${styleOf.get(r.line_id)} ${sampleLabel(r.stage)}${r.round > 1 ? ` (round ${r.round})` : ""}`).join(", ")}${rs.length > 3 ? ` and ${rs.length - 3} more` : ""}`;
    const href = `/orders/${o.id}#samples`;
    const toCheck = mine.filter((r) => r.status === "with_team");
    if (toCheck.length) {
      now_.push({ key: `smp:${o.id}`, href, sev: "warn", ...base(o), detail: `Factory sent ${toCheck.length === 1 ? "a sample" : `${toCheck.length} samples`} to check and send to the buyer: ${named(toCheck)}`,
        chip: { text: "Sample to send", cls: "warn" }, action: "Check samples", sort: toCheck[0].sent_at });
    }
    const withBuyer = mine.filter((r) => r.status === "with_buyer");
    const days = (r: (typeof mine)[number]) => daysBetween(r.dispatched_on ?? (r.forwarded_at ?? r.sent_at).slice(0, 10), today);
    const slow = withBuyer.filter((r) => days(r) >= 5);
    if (slow.length) {
      soon.push({ key: `smpb:${o.id}`, href, sev: "warn", ...base(o), detail: `Sample with the buyer ${plural(Math.max(...slow.map(days)), "day")}, no answer yet: ${named(slow)}`,
        chip: { text: "Buyer to answer", cls: "warn" }, action: "Remind buyer", sort: slow[0].forwarded_at ?? "" });
    }
    if (withBuyer.length > slow.length) {
      const rest = withBuyer.filter((r) => !slow.includes(r));
      waiting.push({ key: `smpw:${o.id}`, href, sev: "", ...base(o), detail: `With the buyer for approval: ${named(rest)}`, action: "Open", sort: rest[0].forwarded_at ?? "" });
    }
    const changes = mine.filter((r) => r.status === "changes" || r.status === "returned");
    if (changes.length) {
      waiting.push({ key: `smpc:${o.id}`, href, sev: "", ...base(o), detail: `Changes asked, factory making the next round: ${named(changes)}`,
        chip: { text: "With factory", cls: "" }, action: "Open", sort: changes[0].answered_at ?? "" });
    }
  }

  // Buyer POs picked up from email or added from a file, latePos to be checked and added as orders.
  // One not added within PO_WAIT_DAYS gets its own red line. Emails from unknown senders reach only the owner.
  const { data: incoming } = keep(await incomingP);
  const poLabel = (p: { buyer_id: string | null; buyer_po: string | null; email_subject: string | null }) =>
    `${p.buyer_id ? `${buyerOf.get(p.buyer_id) ?? ""} ` : ""}PO ${p.buyer_po ?? p.email_subject ?? ""}`.trim();
  const listed = (ps: { buyer_id: string | null; buyer_po: string | null; email_subject: string | null }[]) =>
    `${ps.slice(0, 3).map(poLabel).join(", ")}${ps.length > 3 ? ` and ${ps.length - 3} more` : ""}`;
  const toCheck = (incoming ?? []).filter((p) => p.status !== "held");
  const latePos = toCheck.filter((p) => poWaitDays(p.received_at, nowMs()) > 0);
  const fresh = toCheck.filter((p) => !latePos.includes(p));
  if (latePos.length) {
    const oldest = poWaitDays(latePos[0].received_at, nowMs());
    now_.push({
      key: "incoming-late", href: latePos.length === 1 ? `/pos/${latePos[0].id}` : "/pos", sev: "bad",
      title: latePos.length === 1 ? `1 buyer PO not added as an order after ${PO_WAIT_DAYS} days` : `${latePos.length} buyer POs not added as orders after ${PO_WAIT_DAYS} days`,
      detail: listed(latePos), chip: { text: `Oldest ${plural(oldest, "day")}`, cls: "bad" },
      action: "Add as orders", sort: latePos[0].received_at,
    });
  }
  if (fresh.length) {
    const failed = fresh.filter((p) => p.status === "failed").length;
    now_.push({
      key: "incoming", href: fresh.length === 1 ? `/pos/${fresh[0].id}` : "/pos", sev: failed ? "bad" : "warn",
      title: fresh.length === 1 ? "1 new buyer PO to check" : `${fresh.length} new buyer POs to check`,
      detail: `${listed(fresh)}${failed ? ` · ${failed} couldn't be read` : ""}`,
      action: "Check POs", sort: fresh[0].received_at,
    });
  }
  const held = (incoming ?? []).filter((p) => p.status === "held");
  // The owner accepts or ignores these under Your approvals.
  if (held.length && !owner) {
    now_.push({
      key: "incoming-held", href: held.length === 1 ? `/pos/${held[0].id}` : "/pos?show=held", sev: "warn",
      title: held.length === 1 ? "1 email from an unknown sender" : `${held.length} emails from unknown senders`,
      detail: `Not read as POs until you accept them. ${held.slice(0, 3).map((p) => p.email_from ?? p.email_subject ?? "").join(", ")}${held.length > 3 ? ` and ${held.length - 3} more` : ""}`,
      action: "Accept or ignore", sort: held[0].received_at,
    });
  }

  // Buyer inquiries whose follow-up is due: today's in Soon, late ones in Now.
  const { data: inqs } = keep(await inqsP);
  // An ask from the website has no merchandiser yet, so it is everyone's until someone takes it.
  for (const i of (inqs ?? []).filter((x) => who === "all" || x.merchandiser_id === me?.id || (x.from_site && !x.merchandiser_id))) {
    const late = i.next_follow_up! < today;
    // A website lead stays here until someone marks the first reply; past a day without one it is red.
    const waiting = i.from_site ? waitingHours(i, nowMs()) : null;
    if (waiting != null || (i.from_site && i.status === "new" && !i.sample_sent_on && !i.first_reply_at)) {
      const overdue = waiting != null ? waiting >= REPLY_HOURS : late;
      (overdue ? now_ : soon).push({
        key: `inq:${i.id}`, href: `/inquiries/${i.id}`, sev: overdue ? "bad" : "warn", code: i.inquiry_no,
        title: `${i.prospect || ""} · ${i.product}`,
        detail: `New buyer on the website${i.country ? ` · ${i.country}` : ""}${i.contact_name ? ` · ${i.contact_name}` : ""}`,
        chip: waiting != null ? { text: overdue ? `No reply in ${waiting >= 48 ? plural(Math.floor(waiting / 24), "day") : `${waiting}h`}` : "New", cls: overdue ? "bad" : "warn" }
          : late ? { text: `${plural(daysBetween(i.next_follow_up!, today), "day")} waiting`, cls: "bad" } : { text: "New", cls: "warn" },
        action: "Reply", sort: i.next_follow_up!,
      });
      continue;
    }
    (late ? now_ : soon).push({
      key: `inq:${i.id}`, href: `/inquiries/${i.id}`, sev: late ? "bad" : "warn", code: i.inquiry_no,
      title: `${(i.buyer_id && buyerOf.get(i.buyer_id)) || i.prospect || ""} · ${i.product}`,
      detail: `${i.sample_sent_on ? "Sample with the buyer; ask for comments" : i.status === "quoted" ? "Price sent; ask the buyer for a decision" : "Inquiry to answer"} · follow-up ${late ? `was due ${dm(i.next_follow_up!)}` : "due today"}`,
      chip: late ? { text: `${plural(daysBetween(i.next_follow_up!, today), "day")} late`, cls: "bad" } : { text: "Today", cls: "warn" },
      action: "Follow up", sort: i.next_follow_up!,
    });
  }

  // Factories that asked to join on the website: call them, then mark it on Factories.
  const { data: joins } = keep(await joinP);
  for (const f of (joins ?? []) as { id: string; name: string; city: string; makes: string; created_at: string }[]) {
    soon.push({
      key: `join:${f.id}`, href: "/factories#asked", sev: "warn", title: `${f.name}, ${f.city}`,
      detail: `Asked to join on the website · makes ${f.makes}`,
      action: "Call", sort: f.created_at.slice(0, 10),
    });
  }

  // A factory accepted with papers pending: its POs go ahead, and the missing items are still to collect before the
  // acceptance ends (amber in its last three days, and for a week after it ran out, when its POs stop again).
  const { data: waivers } = keep(await waiverP);
  const openWaivers = (waivers ?? []) as unknown as (Waiver & { factories: { name: string } | null })[];
  if (openWaivers.length) {
    const { data: gapRows } = await supabase.rpc("factory_gaps");
    const gapsOf = new Map(((gapRows ?? []) as Gaps[]).map((g) => [g.factory_id, g.missing]));
    for (const w of openWaivers) {
      const st = waiverState(openWaivers, w.factory_id, today);
      const missing = gapsOf.get(w.factory_id) ?? [];
      if (st.kind === "none" || !missing.length) continue;
      const fname = w.factories?.name ?? "A factory";
      const list = `${missing.slice(0, 4).join(", ")}${missing.length > 4 ? ` and ${missing.length - 4} more` : ""}`;
      (st.kind === "ran_out" || endsSoon(st) ? now_ : soon).push({
        key: `waiver:${w.id}`, href: `/factories/${w.factory_id}#details`, sev: st.kind === "ran_out" || endsSoon(st) ? "warn" : "", title: fname,
        detail: st.kind === "ran_out" ? `Acceptance with papers pending ended ${dm(w.until_on!)}: its POs wait again · Missing ${list}`
          : `Accepted with papers pending, ${waiverWhen(st).replace(/ · .*$/, "")} · Missing ${list}`,
        chip: st.kind === "active" && endsSoon(st) ? { text: st.daysLeft === 1 ? "Last day" : `${plural(st.daysLeft!, "day")} left`, cls: "warn" } : undefined,
        action: "Add details", sort: w.until_on ?? "9999",
      });
    }
  }

  // The weekly buyer update: one line until every buyer with an open order (in my view) has heard from us this week.
  const { data: updated } = keep(await updatesP);
  if (sales) {
    const told = new Set(((updated ?? []) as { buyer_id: string }[]).map((u) => u.buyer_id));
    const waitingBuyers = [...new Set(open.map((o) => o.buyer_id))].filter((b) => !told.has(b));
    if (waitingBuyers.length) {
      soon.push({
        key: "buyer-updates", href: "/buyers/updates", sev: "", title: "Weekly buyer updates",
        detail: `${plural(waitingBuyers.length, "buyer")} still to hear from us this week: what moved, photos, QC and next dates`,
        action: "Send", sort: weekOf(today),
      });
    }
  }

  // A low rating from a buyer: read it, call the buyer, and mark it read on Factories > Quality.
  const { data: lows } = keep(await lowP);
  for (const r of (lows ?? []) as unknown as { id: string; order_id: string; score: number; comment: string | null; created_at: string; orders: { order_no: string } | null }[]) {
    now_.push({ key: `rate:${r.id}`, href: "/factories/quality#ratings", sev: "warn", code: r.orders?.order_no,
      title: `Buyer rated it ${r.score} of 5`, detail: r.comment ? `“${r.comment.slice(0, 90)}${r.comment.length > 90 ? "…" : ""}”` : "No comment: call the buyer to ask why",
      action: "Read", sort: r.created_at.slice(0, 10) });
  }

  // A certificate to check, or one running out: the factory's record (and what buyers read) depends on it.
  const { data: certs } = keep(await certP);
  for (const c of (certs ?? []) as unknown as { id: string; factory_id: string; name: string; valid_until: string | null; status: string; created_at: string; factories: { name: string; active: boolean } | null }[]) {
    if (c.factories && !c.factories.active) continue;
    const who = c.factories?.name ?? "A factory";
    const href = `/factories/${c.factory_id}#certs-h`;
    if (c.status === "pending") {
      soon.push({ key: `cert:${c.id}`, href, sev: "warn", title: `${who} · ${c.name}`, detail: "Certificate sent by the factory: check it's real", action: "Check", sort: c.created_at.slice(0, 10) });
    } else if (c.valid_until) {
      const gone = c.valid_until < today;
      soon.push({ key: `cert:${c.id}`, href, sev: "warn", title: `${who} · ${c.name}`,
        detail: `${gone ? "Ran out" : "Runs out"} ${dm(c.valid_until)}: ask the factory for the renewed certificate`, action: "Ask", sort: c.valid_until });
    }
  }

  // A factory asked for a visit: book the day. A booked visit shows in the week it happens.
  const { data: visits } = keep(await visitP);
  for (const v of (visits ?? []) as unknown as { factory_id: string; visit_from: string | null; visit_note: string | null; visit_asked_at: string; visit_on: string | null; factories: { name: string; city: string | null; active: boolean } | null }[]) {
    if (v.factories && !v.factories.active) continue;
    const who = [v.factories?.name ?? "A factory", v.factories?.city].filter(Boolean).join(", ");
    const href = `/factories/${v.factory_id}#profile`;
    if (!v.visit_on) {
      soon.push({ key: `visit:${v.factory_id}`, href, sev: "warn", title: who, action: "Book",
        detail: `New factory asked for a visit${v.visit_from ? ` from ${dm(v.visit_from)}` : ""}${v.visit_note ? ` · ${v.visit_note}` : ""}`, sort: v.visit_asked_at.slice(0, 10) });
    } else {
      soon.push({ key: `visit:${v.factory_id}`, href, sev: "", title: who, action: "Open", detail: `Factory visit ${dm(v.visit_on)}: check GST, Udyam and certificates, then save the visit`, sort: v.visit_on });
    }
  }

  // Orders sent in parts: the rest still to send (late once the ship date has passed), and orders whose every
  // piece has shipped but which are still open.
  for (const o of open) {
    const sh = shipOf(o);
    const due = dueDate(o);
    const href = `/orders/${o.id}#dispatch`;
    // Everything went but the final QC isn't on record: the order closes by itself once Quality records it.
    const qcMissing = sh.shipped > 0 && sh.toShip === 0 && !(o.order_lines ?? []).every((l) => latest(l.id, SHIP_QC)?.result === "pass");
    if (qcMissing) {
      const unit = unitOfAll(o.order_lines ?? []);
      if (team) waiting.push({ key: `sentqc:${o.id}`, href: `/orders/${o.id}#qc`, sev: "", ...base(o),
        detail: `All ${qty(sh.ordered)} ${unit} went out. Once Quality records the final QC, the order closes by itself.`,
        chip: { text: "Waiting on Quality", cls: "" }, action: "See QC", sort: due ?? "" });
      else if (quality) now_.push({ key: `sentqc:${o.id}`, href: `/orders/${o.id}#qc`, sev: "warn", ...base(o),
        detail: `All ${qty(sh.ordered)} ${unit} went out with no final QC on record. Record it and the order closes.`,
        chip: { text: "Final QC missing", cls: "warn" }, action: "Record QC", qc: { orderId: o.id, kind: "final" }, sort: due ?? "" });
      continue;
    }
    if (!sales) continue;
    if (sh.part) {
      const late = !!due && due < today;
      (late ? now_ : soon).push({ key: `part:${o.id}`, href, sev: late ? "bad" : "warn", ...base(o),
        detail: `${partText(sh, unitOfAll(o.order_lines ?? []))}${due ? ` · ship date ${dm(due)}` : ""}. Record the next part, or close the order short if the rest won't go.`,
        chip: late ? { text: `Part shipped · ${plural(daysBetween(due!, today), "day")} late`, cls: "bad" } : { text: "Part shipped", cls: "warn" },
        action: "Next part", sort: due ?? "" });
    } else if (sh.shipped > 0 && sh.toShip === 0) {
      soon.push({ key: `allshipped:${o.id}`, href, sev: "ok", ...base(o), detail: `All ${qty(sh.ordered)} ${unitOfAll(o.order_lines ?? [])} have shipped. Mark the order shipped to close it.`,
        chip: { text: "All shipped", cls: "ok" }, action: "Close order", sort: due ?? "" });
    }
  }

  // Dispatch: invoice within 4 hours of the purchase (an emergency after that), then e-way bill and shipping, then the GRN.
  const { data: disp } = keep(await dispP);
  const shippedIds = [...new Set((disp ?? []).map((d) => d.order_id))].filter((id) => !(orders ?? []).some((o) => o.id === id));
  const { data: shipped } = shippedIds.length
    ? keep(await fetchAll((a, z) => supabase.from("orders").select("id, order_no, buyer_id, buyer_po, merchandiser_id").in("id", shippedIds).order("id").range(a, z)))
    : { data: [] };
  const orderOf = new Map<string, { id: string; order_no: string; buyer_id: string; buyer_po: string }>(
    [...open, ...(shipped ?? []).filter((o) => who === "all" || o.merchandiser_id === me?.id)].map((o) => [o.id, o]));
  for (const d of disp ?? []) {
    const o = orderOf.get(d.order_id);
    if (!o) continue;
    const item = { href: `/orders/${o.id}#dispatch`, code: o.order_no, title: `${buyerOf.get(o.buyer_id) ?? ""} · bill ${d.purchase_bill_no}` };
    // Invoiced for less than the factory charged us: a loss, or more likely a wrong amount or invoice number.
    const under = belowCost(d.purchase_taxable, d.invoice_taxable);
    if (d.invoiced_at && under > 0) {
      now_.push({ ...item, key: `loss:${d.id}`, sev: "bad",
        detail: `Invoice ${d.invoice_no ?? ""} is ${money(Math.round(Number(d.invoice_taxable)))} before GST, but the factory bill is ${money(Math.round(Number(d.purchase_taxable)))}. Check the invoice amount and number.`,
        chip: { text: `${money(under)} below cost`, cls: "bad" }, action: "Check invoice", sort: d.invoiced_at });
    }
    if (!d.invoiced_at) {
      const late = Date.parse(d.invoice_due_at) < now;
      (late ? now_ : soon).push({ ...item, key: `inv:${d.id}`, sev: late ? "bad" : "warn",
        detail: `Buyer invoice ${late ? "was due" : "due"} ${dayTimeAt(new Date(d.invoice_due_at))} (within 4 hours of the purchase)`,
        chip: late ? { text: "Emergency", cls: "bad" } : { text: "Invoice within 4 hours", cls: "warn" }, action: "Make invoice", sort: d.invoice_due_at });
    } else if ((!d.eway_at || !d.shipped_at) && heldHours(d.purchased_at, now) >= HOLD_HOURS) {
      // Goods bought should leave within a day; past that they are held up with us.
      now_.push({ ...item, key: `held:${d.id}`, sev: "bad", detail: `${heldText(heldHours(d.purchased_at, now))}, not shipped. ${!d.eway_at ? "Add the e-way bill" : "Add goods photos and the LR"} and send them today.`,
        chip: { text: `Held over ${HOLD_HOURS} hours`, cls: "bad" }, action: !d.eway_at ? "Add e-way bill" : "Add photos and LR", sort: d.purchased_at });
    } else if (!d.eway_at || !d.shipped_at) {
      soon.push({ ...item, key: `disp:${d.id}`, sev: "warn", detail: !d.eway_at ? "Invoiced; add the e-way bill (the value needs one)" : "Ready to ship; add goods photos and the LR",
        action: !d.eway_at ? "Add e-way bill" : "Add photos and LR", sort: d.invoiced_at });
    } else if (d.grn_due_on && d.grn_due_on <= addDays(today, 3)) {
      const chip = when(d.grn_due_on, today);
      soon.push({ ...item, key: `grn:${d.id}`, sev: chip.cls, detail: `Shipped; buyer's GRN due ${dm(d.grn_due_on)}`, chip, action: "Add GRN", sort: d.grn_due_on });
    }
  }

  // What waits on the owner personally, in a list of its own above To do (Dheeraj, 30 Oct 2026): factory POs the
  // team sent for approval, and emails from unknown senders. Each says what it is, who asked and how long it has waited.
  const approvals: Approval[] = [];
  if (owner) {
    const asks = (pos ?? []).filter((p) => p.lock_requested_at && !p.released_at).sort((a, b) => a.lock_requested_at!.localeCompare(b.lock_requested_at!));
    const [people, blocks, { data: co }] = await Promise.all([
      asks.length ? loadTeam() : Promise.resolve([]),
      // What stops the approval (the plan, the buyer's PO) or the email after it (photos, the factory's email).
      Promise.all(asks.map(async (p) => {
        const [{ data: r }, { data: s }] = await Promise.all([
          supabase.rpc("release_blocker", { p_order: p.order_id, p_factory: p.factory_id }),
          supabase.rpc("po_send_blocker", { p_order: p.order_id, p_factory: p.factory_id }),
        ]);
        // The first sentence says it, with what is missing; the PO page has the rest and the fix. The factory's
        // details are kept apart: the owner may accept the factory with them pending whatever else is still to fix.
        return { why: (r as string | null) || (s as string | null), kyc: isKycBlock(s as string | null) };
      })),
      asks.length ? supabase.from("companies").select("po_mail_test_to").eq("id", companyId).maybeSingle() : Promise.resolve({ data: null }),
    ]);
    // Details that look wrong on the factories asking (the team's inbox as their email, one photo as every paper):
    // said before the owner approves, as approving is what sends the PO and, later, the money.
    const checksOf = await loadFactoryChecks(supabase, asks.map((p) => p.factory_id));
    const nameOf = new Map(people.map((m) => [m.user_id, personName(m)]));
    asks.forEach((p, i) => {
      const o = open.find((x) => x.id === p.order_id);
      if (!o) return;
      const fl = (o.order_lines ?? []).filter((l) => l.factory_id === p.factory_id);
      const value = fl.reduce((v, l) => v + l.qty * Number(priceOf.get(l.id)?.factory_rate ?? 0), 0);
      const fname = factoryName.get(p.factory_id) ?? "the factory";
      const due = dueDate(o);
      approvals.push({
        key: `po:${p.order_id}:${p.factory_id}`, kind: "po", href: `/orders/${o.id}/factory-po/${p.factory_id}`, ...base(o),
        what: `Factory PO to ${fname} · ${plural(fl.length, "style")} · ${qtyTotal(fl)}${value ? ` · ${lakh(value)}` : ""}${due ? ` · ships ${dm(due)}` : ""}`,
        who: `sent by ${(p.lock_requested_by && nameOf.get(p.lock_requested_by)) || "the orders team"}`,
        waited: waitedText(p.lock_requested_at!, now), old: now - Date.parse(p.lock_requested_at!) > 86_400_000,
        orderId: o.id, factoryId: p.factory_id, factoryName: fname, blocker: blockerLine(blocks[i].why),
        // Every blocker comes with where it is fixed (blocker-fix.ts); the PO can go back meanwhile.
        fix: blocks[i].why ? fixFor(blocks[i].why!, o.id, p.factory_id) ?? { href: `/orders/${o.id}/factory-po/${p.factory_id}`, label: "Open the PO" } : undefined,
        checks: checksOf.get(p.factory_id), checksHref: `/factories/${p.factory_id}#details`, canAccept: blocks[i].kyc, testTo: (co as { po_mail_test_to: string | null } | null)?.po_mail_test_to ?? null,
      });
    });
    // Factory audits waiting on the owner's decision (0146). A Not approved recommendation or a critical No already
    // stops POs to that factory, so those say so.
    const { data: auditRows } = await supabase.from("factory_audits")
      .select("id, factory_id, ref_no, audit_on, created_at, created_by, score, recommendation, critical_nos, flags, factories(name)")
      .eq("company_id", companyId).is("decision", null).is("cancelled_at", null).is("superseded_by", null).order("created_at");
    const auditors = (auditRows ?? []).length ? await loadTeam() : [];
    const auditorOf = new Map(auditors.map((m) => [m.user_id, personName(m)]));
    for (const x of (auditRows ?? []) as unknown as { id: string; factory_id: string; ref_no: string; audit_on: string; created_at: string; created_by: string; score: number; recommendation: AuditResult; critical_nos: string[]; flags: string[]; factories: { name: string } | null }[]) {
      const fname = x.factories?.name ?? "A factory";
      const crit = x.critical_nos.length;
      const stops = x.recommendation === "not_approved" || crit > 0;
      approvals.push({
        key: `audit:${x.id}`, kind: "audit", href: `/factories/${x.factory_id}/audits/${x.id}`, code: x.ref_no, title: fname,
        what: `Factory audit · ${Math.round(Number(x.score) * 100)}% · ${resultOf(x.recommendation)!.label.toLowerCase()} recommended${crit ? ` · ${plural(crit, "critical No")}` : ""}${x.flags.length ? ` · ${plural(x.flags.length, "photo flag")}` : ""}`,
        who: `audited ${dm(x.audit_on)} by ${auditorOf.get(x.created_by) || "the team"}`,
        waited: waitedText(x.created_at, now), old: now - Date.parse(x.created_at) > 86_400_000,
        blocker: stops ? "No PO to this factory until you decide." : null,
        audit: { factoryId: x.factory_id, auditId: x.id, factory: fname, recommendation: x.recommendation, criticalNos: crit },
      });
    }
    for (const p of held) {
      approvals.push({
        key: `held:${p.id}`, kind: "email", href: `/pos/${p.id}`, title: p.email_subject || "Email with an attachment",
        what: "Email from an unknown sender. Accept it to read it as a buyer PO, or ignore it.",
        who: `from ${p.email_from ?? "an unknown address"}`,
        waited: waitedText(p.received_at, now), old: now - Date.parse(p.received_at) > 86_400_000,
      });
    }
  }

  // Accounts' Home is money and paperwork (Dheeraj, 10 Nov 2026: complete the team panels): invoices to make, losses,
  // e-way bills, GRNs, goods held with us and notes that tag them. Ship dates, plans and factory chasing stay with the
  // merchandisers, so they don't bury the money work.
  const accounts = me?.role === "accounts";
  const mine = (i: Item) => !accounts || /^(loss|inv|held|disp|grn|note|allshipped):/.test(i.key);
  const lists = { now: now_.filter(mine).sort(bySev), soon: soon.filter(mine).sort(bySev), waiting: waiting.filter(mine).sort(bySev) };
  const tab = TABS.some((t) => t.key === sp.tab) ? (sp.tab as keyof typeof lists) : lists.now.length || !lists.soon.length ? "now" : "soon";
  const qs = (t: string) => `/today?${new URLSearchParams({ ...(sp.who ? { who: String(sp.who) } : {}), tab: t })}`;

  // The day in numbers, for the header line.
  const late = active.filter((o) => { const d = dueDate(o); return !!d && d < today && !allGone(o); });
  const shipSoon = active.filter((o) => { const d = dueDate(o); return !!d && d >= today && d <= addDays(today, 14); });
  const allLines = open.flatMap((o) => o.order_lines ?? []);
  const book = allLines.reduce((s, l) => s + l.qty * Number(priceOf.get(l.id)?.buyer_rate ?? 0), 0);

  const pay = payP ? await payP : null;
  if (pay?.error) errors.push(pay.error.message);
  const payT = pay ? totals(pay.bills, today) : null;
  // Claims raised but not booked in Tally yet: Accounts books each debit note there by hand.
  const openClaims = claimsP ? (await claimsP).claims.filter((c) => c.state === "open") : [];
  // Suppliers with bills overdue or due this week, the most overdue first.
  const books = booksP ? await booksP : null;
  if (books?.error) errors.push(books.error.message);
  const collect = books ? paymentTodos(books.books, books.buyerLabel, money, (d) => dayNear(d, books.books.today), books.advice) : [];
  const payDue = pay ? bySupplier(pay.bills.filter((b) => ["overdue", "week"].includes(dueOf(b, today).key)), today).slice(0, 4) : [];

  // Quality's ring counts the updates it posted from the floor today.
  const doneNow = quality ? floorRecent.filter((u) => u.created_by === me?.id && u.created_at >= dayStart).length : doneToday ?? 0;
  const hour = Number(hourIST.format(new Date()));
  const first = (me?.fullName ?? me?.email.split("@")[0] ?? "").split(" ")[0];
  const nowCount = lists.now.length;
  // The greeting counts money jobs that can't wait too, for the owner and Accounts.
  const headCount = nowCount + approvals.length + collect.filter((a) => a.sev === "bad").length;
  const toChase = accounts ? 0 : chaseList.filter((f) => !f.chased).length;

  // One block per order: everything an order needs sits together under its name, worst first, so the same order
  // never shows up three times down the list. Work that isn't about one order (buyer POs, inquiries) stands alone.
  const groups: { key: string; head?: { code?: string; title: string; href: string }; items: Item[] }[] = [];
  for (const i of lists[tab]) {
    const order = i.code && /^\/orders\/([^/#?]+)/.exec(i.href)?.[1];
    const g = order ? groups.find((x) => x.key === order) : undefined;
    if (g) g.items.push(i);
    else groups.push({ key: order || i.key, head: order ? { code: i.code, title: i.title.split(" · bill ")[0], href: `/orders/${order}` } : undefined, items: [i] });
  }

  const urgent = collect.filter((a) => a.sev === "bad").length;
  // Money is Accounts' daily work, so it leads their Home; for the owner it leads only when something can't wait.
  const moneyFirst = me?.role === "accounts" || urgent > 0;
  const moneyCards = (
    <>
      {collect.length > 0 && (
        <section className="card money-card" aria-labelledby="collect-h">
          <header className="card-h">
            <div className="min-w-0">
              <h2 id="collect-h">Money to collect</h2>
              <p>{urgent ? <b className="text-bad">{plural(urgent, "urgent job")}</b> : "Nothing urgent"}{collect.length > 4 && ` · ${collect.length} jobs in all, the first 4 here`}</p>
            </div>
            <Link href="/payments" className="btn sm">Payments</Link>
          </header>
          <ul className="tasks">
            {collect.slice(0, 4).map((a) => (
              <li key={a.title} className="task">
                <span className={`sev ${a.sev === "info" ? "" : a.sev}`} aria-hidden />
                <Link href={a.href} className="task-text">
                  <b>{a.title}</b>
                  <span>{a.detail}</span>
                </Link>
                <div className="task-acts">
                  <Link href={a.href} className="btn sm">{a.href.endsWith("#tally-settle") ? "Check" : "Open"}</Link>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {payT && (payT.overdue > 0 || payT.week > 0 || openClaims.length > 0) && (
        <section className="card money-card" aria-labelledby="pay-h">
          <header className="card-h">
            <div className="min-w-0">
              <h2 id="pay-h">Factory bills to pay</h2>
              <p>
                {payT.overdue > 0 ? <b className="text-bad">{rupees(payT.overdue)} overdue</b> : "Nothing overdue"}
                {payT.week > 0 && ` · ${rupees(payT.week)} due in 7 days`}
                {payT.msmeLate > 0 && <> · <b className="text-bad">{payT.msmeLate} MSME {payT.msmeLate === 1 ? "bill" : "bills"} past 45 days</b></>}
              </p>
            </div>
            <Link href="/payables" className="btn sm">Plan</Link>
          </header>
          <ul className="tasks">
            {openClaims.length > 0 && (
              <li className="task">
                <span className="sev warn" aria-hidden />
                <Link href="/payables?view=claims" className="task-text">
                  <b>Book {openClaims.length === 1 ? `claim ${openClaims[0].claim_no}` : `${openClaims.length} factory claims`} in Tally</b>
                  <span>{rupees(openClaims.reduce((a, c) => a + Number(c.amount), 0))} kept back from payments until Tally has the debit {openClaims.length === 1 ? "note" : "notes"}</span>
                </Link>
              </li>
            )}
            {payDue.map((s) => (
              <li key={s.ledger} className="task">
                <span className={`sev ${s.overdue ? "bad" : "warn"}`} aria-hidden />
                <Link href={`/payables?s=${encodeURIComponent(s.ledger)}`} className="task-text">
                  <b>{s.name}</b>
                  <span><em className={`why ${s.worst.tone}`}>{s.worst.text}</em> · {s.bills.length} {s.bills.length === 1 ? "bill" : "bills"} · {rupees(s.bills.reduce((a, b) => a + b.open, 0))}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );

  return (
    <>
      {(team || quality) && <PageTabs tabs={team ? HOME_TABS : HOME_TABS_QUALITY} label="Home" />}
      <section className="day" aria-label="Your day">
        <div className="day-main">
          <span className="day-date">{longDay.format(ist(today))}</span>
          <h1>Good {hour >= 4 && hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}{first && `, ${first}`}</h1>
          <p>
            {headCount ? <b className="text-bad">{plural(headCount, "thing")} {headCount === 1 ? "needs" : "need"} you now</b> : <b className="text-ok">Nothing urgent</b>}
            {late.length > 0 && ` · ${plural(late.length, "order")} late`}
            {shipSoon.length > 0 && ` · ${shipSoon.length} ${shipSoon.length === 1 ? "ships" : "ship"} in 14 days`}
            {me?.role === "owner" && book > 0 && ` · ${lakh(book)} open`}
          </p>
        </div>
        {/* Today's progress: things done today against what still needs doing now. */}
        <div className="day-ring">
          <Ring done={doneNow} total={doneNow + headCount} size={64}>
            <b>{doneNow}</b>
          </Ring>
          <span>{quality ? "posted today" : "done today"}</span>
        </div>
      </section>

      {me?.role && <WhatsNew role={me.role} />}

      {owner && <Approvals items={approvals} />}

      {moneyFirst && moneyCards}

      {errors.length > 0 && (
        <div className="errbox">Some lists couldn&apos;t load, so this page may be missing work. Reload to try again. ({[...new Set(errors)].join("; ")})</div>
      )}

      <section className="card inbox" aria-label="To do">
        <header className="inbox-h">
          <nav className="seg" aria-label="When">
            {TABS.filter((t) => t.key !== "waiting" || lists.waiting.length || tab === "waiting").map((t) => (
              <Link key={t.key} href={qs(t.key)} aria-current={tab === t.key ? "page" : undefined} scroll={false}>{t.label} <span>{lists[t.key].length}</span></Link>
            ))}
          </nav>
          {mineCount > 0 && (
            <nav className="seg" aria-label="Whose orders">
              <Link href={`/today?${new URLSearchParams({ who: "mine", ...(sp.tab ? { tab: String(sp.tab) } : {}) })}`} aria-current={who === "mine" ? "page" : undefined}>Mine</Link>
              <Link href={`/today?${new URLSearchParams({ who: "all", ...(sp.tab ? { tab: String(sp.tab) } : {}) })}`} aria-current={who === "all" ? "page" : undefined}>All</Link>
            </nav>
          )}
        </header>
        {tab === "now" && toChase > 0 && (
          <Link href="/updates" className="inbox-chase">
            <Icon name="share" size={18} />
            <span className="grow"><b>{toChase} {toChase === 1 ? "factory is" : "factories are"} behind plan.</b> One WhatsApp each lists every late step.</span>
            <span className="link">Chase</span>
          </Link>
        )}
        {groups.length === 0 && tab === "now" && !errors.length ? (
          <div className="all-clear">
            <span className="all-clear-ic" aria-hidden><Icon name="check" size={28} /></span>
            <b>All caught up</b>
            <p>{doneNow ? `${plural(doneNow, quality ? "update" : "step")} ${quality ? "posted" : "done"} today. ` : ""}Nothing is late or waiting on you{lists.soon.length ? `. ${plural(lists.soon.length, "thing")} coming up this week.` : "."}</p>
          </div>
        ) : groups.length === 0 ? (
          <p className="card-empty">
            {errors.length ? "Couldn't load this list. Reload to try again." : tab === "soon" ? "Nothing due in the next 7 days." : "Not waiting on any factory or buyer."}
          </p>
        ) : (
          <ul className="groups">
            {groups.map((g) => (
              <li key={g.key} className="group">
                {g.head && (
                  <Link href={g.head.href} className="group-h">
                    <span className="code">{g.head.code}</span><b>{g.head.title}</b>
                  </Link>
                )}
                <ul className="tasks">
                  {g.items.map((i) => {
                    // A dispatch line names its bill, as one order can have several.
                    const sub = g.head && i.title.includes(" · bill ") ? `Bill ${i.title.split(" · bill ")[1]}` : "";
                    return (
                      <li key={i.key} className="task">
                        <span className={`sev ${i.sev}`} aria-hidden />
                        <div className="task-text">
                          {!g.head && <Link href={i.href} className="task-title">{i.code && <span className="code">{i.code}</span>}{i.title}</Link>}
                          {sub && <b>{sub}</b>}
                          <span>{i.chip && <em className={`why ${i.chip.cls}`}>{i.chip.text}</em>}{i.chip && " · "}{i.detail}</span>
                          {i.links && (
                            <span className="task-links">
                              {i.links.slice(0, 6).map((l) => <Link key={l.href} href={l.href} className="chip code">{l.text}</Link>)}
                              {i.links.length > 6 && <Link href={i.href} className="chip">+{i.links.length - 6} more</Link>}
                            </span>
                          )}
                        </div>
                        <div className="task-acts">
                          {i.chase && <ChaseLink {...i.chase} compact />}
                          {i.visit
                            ? <VisitButton {...i.visit} className="btn sm">{i.action}</VisitButton>
                            : i.qc
                            ? <QcButton orderId={i.qc.orderId} kind={i.qc.kind} className="btn sm">{i.action}</QcButton>
                            : i.sheet
                            ? <SheetButton {...i.sheet} className="btn sm">{i.action}</SheetButton>
                            : <Link href={i.href} className="btn sm">{i.action}</Link>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </section>

      {!moneyFirst && moneyCards}

      {team && stale.length > 0 && (
        <section className="card" aria-labelledby="tidy-h">
          <header className="card-h">
            <div className="min-w-0">
              <h2 id="tidy-h">Tidy up</h2>
              <p>Shipped long ago but still open, so they count as late.</p>
            </div>
          </header>
          <ul className="rows">
            {stale.map((o) => (
              <li key={o.id} className="tidy-row">
                <Link href={`/orders/${o.id}`} className="min-w-0">
                  <span className="todo-title"><span className="code">{o.order_no}</span>{buyerOf.get(o.buyer_id)}</span>
                  <span className="todo-detail block">Ship date {dm(dueDate(o)!)} · {qtyTotal(o.order_lines ?? [])}</span>
                </Link>
                <MarkShipped orderId={o.id} orderNo={o.order_no} blocked={staleBlocker.get(o.id)} old={!!staleBlocker.get(o.id)?.startsWith("Nothing is in Dispatch")} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
