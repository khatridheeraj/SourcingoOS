import { NO_COMPANY } from "@/lib/names";
import Link from "next/link";
import { canEditOrders, getMe } from "@/lib/auth";
import { buyerName, loadBuyers, loadFactories, loadPace, loadTeam, personName } from "@/lib/data";
import { dayAtNear, dayNear, daysBetween, dueDate, money, moneyShort, qty, qtyTotal, SHIP_QC, stageReached, STATUS, todayIST, unitOfAll } from "@/lib/format";
import { type LinePrice, marginCls, pct, planMargin } from "@/lib/margin";
import { fetchAll } from "@/lib/fetch-all";
import { paceLookup, styleProgress } from "@/lib/progress";
import { loadShipProgress, orderShip } from "@/lib/shipments";
import { ProgressCell } from "@/components/progress";
import { createClient } from "@/lib/supabase/server";
import { journey, type Journey, shipClock, STAGES, type StageKey } from "@/lib/journey";
import { ShipClock, StageMeter } from "@/components/order-ui";
import { orderFromStyles, styleStates } from "@/lib/style-track";
import { type DeletedPo, DeletedPos } from "./orders/deleted-pos";
import { PageTabs } from "@/components/page-tabs";
import { ORDER_TABS } from "@/lib/page-groups";
import { isPartner, type Role } from "@/lib/auth-roles";
import { fixFor } from "@/lib/blocker-fix";
import { orderPpm, ppmStates } from "@/lib/ppm";
import { loadPpm } from "@/lib/ppm-load";

const TABS = [
  { key: "open", label: "Open" },
  { key: "late", label: "Late" },
  { key: "shipped", label: "Shipped" },
  { key: "cancelled", label: "Cancelled" },
  { key: "all", label: "All" },
];

type Line = { id: string; style: string; qty: number; product: string; buyer_rate: number | null; factory_id: string | null; factory_rate: number | null; ship_date?: string | null };

export default async function OrdersPage({ searchParams }: PageProps<"/">) {
  const sp = await searchParams;
  const status = TABS.some((t) => t.key === sp.status) ? String(sp.status) : "open";
  const stage = STAGES.some((x) => x.key === sp.stage) ? (String(sp.stage) as StageKey) : null;
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";
  // Open orders show as a board on a computer, one column per stage; a phone (and "List") shows the list.
  const board = status === "open" && !stage && sp.view !== "list";

  const me = await getMe();
  const companyId = me?.companyId ?? NO_COMPANY;
  const supabase = await createClient();
  // Orders are read page by page, so a long list is never cut short at the 1,000 rows one read returns.
  const page = (a: number, z: number) => {
    let query = supabase
      .from("orders")
      .select("id, order_no, buyer_id, buyer_po, ship_date, revised_ship_date, delay_reason, stage, status, closed_short_at, order_lines(id, style, qty, factory_id, product, ship_date)")
      .eq("company_id", companyId)
      .is("order_lines.removed_at", null)
      .order("ship_date", { ascending: true, nullsFirst: false })
      .order("order_no")
      .order("id");
    if (status !== "all") query = query.eq("status", status === "late" ? "open" : status);
    return query.range(a, z);
  };
  const [{ data, error }, buyers, factories, counts, { data: qc, error: qcError }, pace] = await Promise.all([
    fetchAll(page),
    loadBuyers(),
    loadFactories(),
    fetchAll((a, z) => supabase.from("orders").select("id, status, ship_date, revised_ship_date").eq("company_id", companyId).order("id").range(a, z)),
    fetchAll((a, z) => supabase.from("qc_checks").select("line_id, result").eq("company_id", companyId).in("kind", SHIP_QC).is("cancelled_at", null)
      .order("checked_on", { ascending: false }).order("created_at", { ascending: false }).order("id").range(a, z)),
    loadPace(),
  ]);
  // The owner's deleted POs, under Cancelled, to bring one back.
  let deleted: DeletedPo[] = [];
  if (me?.role === "owner" && status === "cancelled") {
    const [{ data: del }, team] = await Promise.all([supabase.rpc("deleted_orders"), loadTeam()]);
    const people = new Map(team.map((m) => [m.user_id, personName(m)]));
    const buyerOf = new Map(buyers.map((b) => [b.id, buyerName(b)]));
    deleted = ((del ?? []) as { id: string; order_no: string; buyer_id: string; buyer_po: string; removed_at: string; removed_by: string | null; reason: string; pieces: number }[])
      .map((d) => ({
        id: d.id, orderNo: d.order_no, buyer: buyerOf.get(d.buyer_id) ?? "Buyer", buyerPo: d.buyer_po, when: dayAtNear(d.removed_at),
        by: (d.removed_by && people.get(d.removed_by)) || "the owner", reason: d.reason, pieces: `${qty(d.pieces)} pcs`,
      }));
  }
  // TNA steps of the open orders listed, for each style's progress and whether the order is on plan.
  const openIds = (data ?? []).filter((o) => o.status === "open").map((o) => o.id);
  const none = { data: [], error: null };
  const [{ data: steps, error: stepsError }, { data: shipRows, error: shipError }, { data: fpos }, { data: disp }, { data: smp }, { data: ups }] = await Promise.all([
    openIds.length
      ? fetchAll((a, z) => supabase.from("line_stages").select("order_id, line_id, stage, planned_on, done_on, not_needed").in("order_id", openIds).eq("not_needed", false).order("id").range(a, z))
      : none,
    // Pieces shipped so far, for orders sent in parts.
    loadShipProgress(supabase, openIds),
    // What each order's next step is: its factory POs, dispatches, samples and factory updates waiting.
    openIds.length ? fetchAll((a, z) => supabase.from("factory_pos").select("order_id, factory_id, released_at, lock_requested_at").in("order_id", openIds).order("id").range(a, z)) : none,
    openIds.length && canEditOrders(me?.role)
      ? fetchAll((a, z) => supabase.from("dispatches").select("order_id, invoiced_at, shipped_at").in("order_id", openIds).is("cancelled_at", null).order("id").range(a, z)) : none,
    openIds.length ? fetchAll((a, z) => supabase.from("sample_rounds").select("order_id, line_id").in("order_id", openIds).eq("status", "with_team").order("id").range(a, z)) : none,
    openIds.length ? fetchAll((a, z) => supabase.from("step_updates").select("order_id, line_id").in("order_id", openIds).eq("status", "pending").order("id").range(a, z)) : none,
  ]);
  // Each style's pre-production meeting: once its PP sample is approved, the PPM is the next step (0150).
  const ppmRead = await loadPpm(supabase, openIds);
  // Each style's latest final QC result (rows come newest first).
  const finalQc = new Map<string, string>();
  for (const c of qc ?? []) if (!finalQc.has(c.line_id)) finalQc.set(c.line_id, c.result);

  const buyerById = new Map(buyers.map((b) => [b.id, b]));
  const factoryById = new Map(factories.map((f) => [f.id, f]));
  const today = todayIST();
  // Late: open and past its ship date with goods still to send. An order whose every piece went out isn't late.
  const isLate = (o: { id: string; status: string; ship_date: string | null; revised_ship_date: string | null }) => {
    const due = dueDate(o);
    if (o.status !== "open" || !due || due >= today) return false;
    const sh = orderShip(shipRows, o.id);
    return !(sh.shipped > 0 && sh.toShip === 0);
  };
  const prices = canEditOrders(me?.role);
  // Rates come separately: the database gives them only to the orders team and Accounts.
  const { data: rates, error: ratesError } = prices && data.length
    ? await fetchAll<LinePrice>((a, z) => supabase.rpc("line_prices", { p_orders: data.map((o) => o.id) }).order("id").range(a, z))
    : { data: [], error: null };
  const rateOf = new Map(rates.map((r) => [r.id, r]));
  // Open orders whose buyer PO is on file, to point out the ones still missing it.
  const { data: withPo } = prices && openIds.length ? await supabase.rpc("orders_with_po_file", { p_orders: openIds }) : { data: null };
  const hasPo = new Set((withPo ?? []) as string[]);
  const withRates = (o: { order_lines: { id: string; style: string; qty: number; factory_id: string | null; product: string }[] | null }): Line[] =>
    (o.order_lines ?? []).map((l) => ({ ...l, buyer_rate: rateOf.get(l.id)?.buyer_rate ?? null, factory_rate: rateOf.get(l.id)?.factory_rate ?? null }));

  // Progress of an open order: where its slowest styles are, and whether any step is past its target.
  const factoryName = (id: string) => factories.find((f) => f.id === id)?.name ?? "This factory";
  const progressOf = (o: { order_lines: { id: string; factory_id: string | null }[] | null; ship_date: string | null; revised_ship_date: string | null }) =>
    styleProgress((o.order_lines ?? []).map((l) => l.id), steps ?? [], dueDate(o), today, paceLookup(pace, o.order_lines ?? [], factoryName));
  // A factory PO sent for approval that can't be approved yet says why, here as on the order page, instead of "Waiting".
  type FPo = { order_id: string; factory_id: string; released_at: string | null; lock_requested_at: string | null };
  const asked = prices ? (fpos as FPo[]).filter((p) => p.lock_requested_at && !p.released_at && openIds.includes(p.order_id)) : [];
  const askedWhy = new Map(await Promise.all(asked.map(async (p) => {
    const [{ data: r }, { data: s }] = await Promise.all([
      supabase.rpc("release_blocker", { p_order: p.order_id, p_factory: p.factory_id }),
      supabase.rpc("po_send_blocker", { p_order: p.order_id, p_factory: p.factory_id }),
    ]);
    const why = ((r as string | null) || (s as string | null)) ?? null;
    return [`${p.order_id}:${p.factory_id}`, why] as const;
  })));
  const blockFor = (orderId: string, fid: string | null) => {
    const why = fid ? askedWhy.get(`${orderId}:${fid}`) ?? null : null;
    return { blocker: why, fix: why ? fixFor(why, orderId, fid) : null };
  };
  const journeyOf = (o: { id: string; status: string; stage: string | null; closed_short_at: string | null; ship_date: string | null; revised_ship_date: string | null }, lines: Line[]) => {
    const ids = new Set(lines.map((l) => l.id));
    const fs = [...new Set(lines.map((l) => l.factory_id))];
    const ds = (disp as { order_id: string; invoiced_at: string | null; shipped_at: string | null }[]).filter((d) => d.order_id === o.id);
    const st = (steps ?? []).filter((r) => r.order_id === o.id && ids.has(r.line_id));
    const pos = (fpos as { order_id: string; factory_id: string; released_at: string | null; lock_requested_at: string | null }[]).filter((p) => p.order_id === o.id);
    const count = (xs: { order_id: string; line_id: string }[]) => xs.filter((x) => x.order_id === o.id).reduce((m, x) => m.set(x.line_id, (m.get(x.line_id) ?? 0) + 1), new Map<string, number>());
    // Each style on its own, so a late style at one factory isn't hidden behind another still waiting for its factory.
    const ppm = ppmStates(lines, st, ppmRead);
    const states = styleStates(lines.map((l) => ({ id: l.id, style: l.style, factoryId: l.factory_id, hasRate: l.factory_rate != null, shipDate: l.ship_date ?? null })),
      { status: o.status, due: dueDate(o), hasBuyerPo: prices && withPo != null ? hasPo.has(o.id) : null, packedAll: stageReached(o.stage, "packed"), closedShort: !!o.closed_short_at,
        pos: pos.map((p) => ({ factoryId: p.factory_id, released: !!p.released_at, lockRequested: !!p.lock_requested_at, ...blockFor(o.id, p.factory_id) })) },
      { role: me?.role, today, steps: st, finalQc, ship: shipRows.filter((r) => ids.has(r.line_id)), dispatch: prices,
        samples: count(smp as { order_id: string; line_id: string }[]), updates: count(ups as { order_id: string; line_id: string }[]), ppm, orderId: o.id });
    return orderFromStyles(journey({
      status: o.status, role: me?.role,
      lines: lines.map((l) => ({ factoryId: l.factory_id, hasRate: l.factory_rate != null })),
      groups: fs.map((f) => {
        const po = (fpos as { order_id: string; factory_id: string; released_at: string | null; lock_requested_at: string | null }[]).find((p) => p.order_id === o.id && p.factory_id === f);
        return { factoryId: f, released: !!po?.released_at, lockRequested: !!po?.lock_requested_at, ...blockFor(o.id, f) };
      }),
      hasBuyerPo: prices && withPo != null ? hasPo.has(o.id) : null,
      steps: st.map((r) => ({ stage: r.stage, planned: r.planned_on, done: r.done_on })),
      packedAll: stageReached(o.stage, "packed") || (lines.length > 0 && lines.every((l) => st.some((r) => r.line_id === l.id && r.stage === "packed" && r.done_on))),
      finalPassed: lines.length > 0 && lines.every((l) => finalQc.get(l.id) === "pass"),
      samplesToAct: (smp as { order_id: string }[]).filter((x) => x.order_id === o.id).length,
      pendingUpdates: (ups as { order_id: string }[]).filter((x) => x.order_id === o.id).length,
      dispatch: prices ? {
        count: ds.length, uninvoiced: ds.filter((d) => !d.invoiced_at).length, unshipped: ds.filter((d) => !d.shipped_at).length,
        billedAll: !!o.closed_short_at || lines.every((l) => (shipRows.find((r) => r.line_id === l.id)?.billed ?? 0) >= l.qty),
      } : null,
      shipped: (() => { const sh = orderShip(shipRows, o.id); return { any: sh.shipped > 0, all: sh.shipped > 0 && sh.toShip === 0 }; })(),
      due: dueDate(o),
      ppm: orderPpm(o.id, lines, ppm),
      riskDays: styleProgress(lines.map((l) => l.id), steps ?? [], dueDate(o), today, paceLookup(pace, lines, factoryName),
        (id) => (fpos as { order_id: string; factory_id: string; released_at: string | null }[]).some((p) => p.order_id === o.id && p.factory_id === lines.find((l) => l.id === id)?.factory_id && !!p.released_at)).riskDays,
      today,
    }), states);
  };
  const built = (data ?? []).map((o) => {
    const lines = withRates(o);
    const b = buyerById.get(o.buyer_id);
    const factoryNames = [...new Set(lines.map((l) => (l.factory_id ? factoryById.get(l.factory_id)?.name : null)).filter(Boolean))] as string[];
    const missingFactory = lines.some((l) => !l.factory_id);
    return {
      noPo: prices && o.status === "open" && withPo != null && !hasPo.has(o.id),
      ...o,
      lines,
      buyer: b ? buyerName(b) : "",
      styles: lines.map((l) => l.style),
      // Garments in pieces; fabric is in metres and never added to them.
      pieces: lines.reduce((s, l) => s + (l.product === "fabric" ? 0 : l.qty), 0),
      metres: lines.reduce((s, l) => s + (l.product === "fabric" ? l.qty : 0), 0),
      qtyText: qtyTotal(lines),
      value: prices && lines.every((l) => l.buyer_rate != null) ? lines.reduce((s, l) => s + l.qty * (l.buyer_rate ?? 0), 0) : null,
      margin: prices ? planMargin(lines) : null,
      factoryNames,
      missingFactory,
      due: dueDate(o),
      needsQc: o.status === "open" && stageReached(o.stage, "packed") && lines.some((l) => finalQc.get(l.id) !== "pass"),
      late: isLate(o),
      lateBy: isLate(o) ? daysBetween(dueDate(o)!, today) : 0,
      progress: o.status === "open" ? progressOf(o) : null,
      ship: o.status === "open" ? orderShip(shipRows, o.id) : null,
      journey: o.status === "open" ? journeyOf(o, lines) : null,
      // Shipped long ago but never closed: 30+ days past the ship date and packed or further.
      looksShipped: o.status === "open" && !!dueDate(o) && daysBetween(dueDate(o)!, today) > 30 && stageReached(o.stage, "packed"),
    };
  });
  const rows = built
    .filter((r) => status !== "late" || r.late)
    .filter((r) => !stage || r.journey?.stage === stage)
    .filter((r) => !q || [r.order_no, r.buyer, r.buyer_po, ...r.styles, ...r.factoryNames].join(" ").toLowerCase().includes(q))
    .sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.order_no.localeCompare(b.order_no));

  const all = counts.data ?? [];
  // A list that failed to load must not look like "no orders" or "on plan".
  const loadError = [error, counts.error, qcError, stepsError, ratesError, shipError].find(Boolean);
  const openCount = all.filter((o) => o.status === "open").length;
  // Tiles count every open order, whatever is typed in the search box.
  const open = built.filter((r) => r.status === "open");
  const late = all.filter(isLate).length;
  const noFactory = open.filter((r) => r.missingFactory).length;
  const openMargin = prices ? planMargin(open.flatMap((r) => r.lines)) : null;

  return (
    <>
      <div className="head">
        <div className="grow">
          <h1>Orders</h1>
          <p className="hide-phone">Every buyer PO, earliest ship date first. A new ship date replaces the buyer&apos;s when an order slips.</p>
        </div>
        {prices && <Link href="/orders/sheet" className="btn hide-phone">Add from a sheet</Link>}
        {prices && <Link href="/orders/new" className="btn primary hide-phone">New order</Link>}
      </div>

      {me?.role && !isPartner(me.role as Role) && <PageTabs tabs={ORDER_TABS} label="Orders" />}
      {status === "open" && openCount > 0 && (
        <div className="kpis hide-phone" style={{ gridTemplateColumns: `repeat(${openMargin && openMargin.sale > 0 ? 5 : 4}, minmax(0, 1fr))` }}>
          <div className="kpi"><span className="kpi-label"><i aria-hidden />Open orders</span><b>{openCount}</b><small>{qty(open.reduce((s, r) => s + r.styles.length, 0))} styles</small></div>
          <div className="kpi"><span className="kpi-label"><i aria-hidden />Pieces</span><b>{qty(open.reduce((s, r) => s + r.pieces, 0))}</b><small>{open.some((r) => r.metres) ? `Plus ${qty(open.reduce((s, r) => s + r.metres, 0))} m of fabric` : "On open orders"}</small></div>
          <Link href="/?status=late" className={`kpi ${late ? "bad" : "ok"}`}><span className="kpi-label"><i aria-hidden />Late</span><b>{late}</b><small>Past their ship date</small></Link>
          <div className={`kpi ${noFactory ? "warn" : "ok"}`}><span className="kpi-label"><i aria-hidden />Need a factory</span><b>{noFactory}</b><small>{noFactory ? "Choose one on the order" : "Every style has one"}</small></div>
          {openMargin && openMargin.sale > 0 && (
            <div className="kpi"><span className="kpi-label"><i aria-hidden />Margin</span><b className={marginCls(openMargin.pct)}>{money(openMargin.margin)}</b><small>{pct(openMargin.pct)} of {money(openMargin.sale)}</small></div>
          )}
        </div>
      )}

      {status === "open" && open.length > 0 && (
        <nav className={`opipe ${board ? "board-alt" : ""}`} aria-label="Orders by stage">
          <Link href="/" aria-current={!stage ? "page" : undefined} className="pipe-all"><b>{open.length}</b><span>All open</span></Link>
          {STAGES.map((x) => {
            const n = open.filter((r) => r.journey?.stage === x.key).length;
            return (
              <Link key={x.key} href={`/?stage=${x.key}`} aria-current={stage === x.key ? "page" : undefined} title={x.hint} data-empty={!n || undefined}>
                <b>{n}</b><span>{x.label}</span>
              </Link>
            );
          })}
        </nav>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <nav className="seg" aria-label="Show">
          {TABS.map((t) => (
            <Link key={t.key} href={t.key === "open" ? "/" : `/?status=${t.key}`} aria-current={status === t.key ? "page" : undefined}>
              {t.label} <span>{t.key === "all" ? all.length : t.key === "late" ? late : all.filter((o) => o.status === t.key).length}</span>
            </Link>
          ))}
        </nav>
        {status === "open" && !stage && (
          <nav className="seg hide-phone" aria-label="View">
            <Link href={`/${q ? `?q=${encodeURIComponent(q)}` : ""}`} aria-current={board ? "page" : undefined}>Board</Link>
            <Link href={`/?view=list${q ? `&q=${encodeURIComponent(q)}` : ""}`} aria-current={!board ? "page" : undefined}>List</Link>
          </nav>
        )}
        <form className="ml-auto w-full sm:w-72">
          {sp.view === "list" && <input type="hidden" name="view" value="list" />}
          {status !== "open" && <input type="hidden" name="status" value={status} />}
          {stage && <input type="hidden" name="stage" value={stage} />}
          <input className="inp" type="search" name="q" defaultValue={q} placeholder="Search PO, style, buyer, factory" aria-label="Search orders"
            autoFocus={sp.find === "1"} enterKeyHint="search" />
        </form>
      </div>

      {loadError && <div className="errbox">Couldn&apos;t load everything, so this list may be incomplete. Reload to try again. ({loadError.message})</div>}

      {board && rows.length > 0 && (
        <div className="board hide-phone" aria-label="Open orders by stage">
          {STAGES.map((x) => {
            const col = rows.filter((r) => r.journey?.stage === x.key);
            return (
              <section key={x.key} className="board-col" aria-label={`${x.label}: ${col.length}`}>
                <header title={x.hint}><b>{x.label}</b><span className="num">{col.length}</span></header>
                {col.length === 0 ? <p className="board-empty">Nothing here</p> : col.map((r) => (
                  <Link key={r.id} href={`/orders/${r.id}`} className={`ocard tone-${r.journey!.next.tone}`}>
                    <span className="ocard-top"><span className="code">{r.order_no}</span>
                      <ShipClock c={shipClock(r.due, today, r.status, !!r.ship && r.ship.shipped > 0 && r.ship.toShip === 0)} size="sm" /></span>
                    <b className="ocard-buyer">{r.buyer}</b>
                    <span className="ocard-sub">PO {r.buyer_po} · {r.qtyText}{r.value != null ? ` · ${moneyShort(r.value)}` : ""}</span>
                    <span className="ocard-next">{nextText(r.journey!)}</span>
                  </Link>
                ))}
              </section>
            );
          })}
        </div>
      )}

      {rows.length === 0 ? (
        <div className="empty">
          <b>{loadError ? "Couldn't load the orders" : q ? "Nothing matches that search" : all.length === 0 ? "No orders yet" : status === "late" ? "Nothing is late" : "No orders here"}</b>
          {all.length === 0 && !loadError && "Add the first one with New order, or send the confirmed sheet and Claude will load it."}
        </div>
      ) : (
        <div className={`olist ${prices ? "" : "noprice"} ${board ? "board-alt" : ""}`} role="table" aria-label="Orders">
          <div className="olist-h" role="row">
            <span role="columnheader">Order</span><span role="columnheader">Ship date</span><span role="columnheader" className="r">Qty</span>
            {prices && <><span role="columnheader" className="r">Value</span><span role="columnheader" className="r">Margin</span></>}
            <span role="columnheader">Progress</span>
          </div>
          {rows.map((r) => (
            <Link key={r.id} href={`/orders/${r.id}`} className="olist-r" role="row">
              <span className="o-main" role="cell">
                <span className="o-title"><span className="code">{r.order_no}</span>{r.buyer}</span>
                <span className="o-sub">
                  PO {r.buyer_po} · {r.styles.length <= 2 ? r.styles.join(", ") : `${r.styles.slice(0, 2).join(", ")} +${r.styles.length - 2}`}
                  {r.factoryNames.length > 0 && ` · ${r.factoryNames.join(", ")}`}
                </span>
                {r.journey && r.journey.stage !== "done" && (
                  <span className="o-next">
                    <StageMeter stage={r.journey.stage} tone={r.journey.next.tone} />
                    <span>{nextText(r.journey)}</span>
                  </span>
                )}
                <span className="o-facts show-phone">
                  {r.qtyText}{r.value != null && ` · ${moneyShort(r.value)}`}
                  {r.margin && r.margin.sale > 0 && <>{" · "}<b className={marginCls(r.margin.pct)}>{pct(r.margin.pct)}</b>{" margin"}</>}
                </span>
              </span>
              <span className="o-date" role="cell">
                {r.due ? dayNear(r.due, today) : <span className="muted">No ship date</span>}
                {r.late ? <small className="text-bad">{r.lateBy} {r.lateBy === 1 ? "day" : "days"} late</small>
                  // A rush order going out today or tomorrow: a bare date reads like any other row, so say it.
                  : r.status === "open" && r.due && daysBetween(today, r.due) <= 1 ? <small className="text-warn">{r.due === today ? "Ships today" : "Ships tomorrow"}</small>
                  : r.revised_ship_date && r.ship_date && r.revised_ship_date !== r.ship_date ? <small title={r.delay_reason ?? undefined}>Buyer date {dayNear(r.ship_date, today)}</small> : null}
              </span>
              <span className="r num hide-phone" role="cell"><span className="o-k">Qty </span>{r.qtyText}</span>
              {prices && <span className="r num hide-phone" role="cell"><span className="o-k">Value </span>{money(r.value)}</span>}
              {prices && (
                <span className="r num hide-phone" role="cell">
                  {r.margin && r.margin.sale > 0 ? <><span className="o-k">Margin </span>{money(r.margin.margin)}<small className={marginCls(r.margin.pct)}>{pct(r.margin.pct)}{r.margin.missing > 0 && " · rate missing"}</small></> : <span className="muted">–</span>}
                </span>
              )}
              <span className="o-prog" role="cell">
                {/* A late order's date already says how late it is; "at risk" on top of that only adds noise. */}
                {r.progress ? (r.late && !r.ship?.part && !r.looksShipped ? null :
                  <ProgressCell p={r.progress} looksShipped={r.looksShipped} ship={r.ship} unit={unitOfAll(r.lines)} />
                ) : <span className={STATUS[r.status]?.cls}>{STATUS[r.status]?.label}</span>}
              </span>
            </Link>
          ))}
        </div>
      )}
      {deleted.length > 0 && <DeletedPos rows={deleted} />}
    </>
  );
}

// The next step in a few words; when it is someone else's move, say who it waits on. A late order's card already
// says how late it is beside the date, so it names the fix instead, as Home does.
function nextText(j: Journey) {
  if (j.next.action.kind === "date") return j.next.label;
  return j.next.action.kind === "none" ? `Waiting: ${j.next.title.replace(/^Waiting (for|on) /, "")}` : j.next.title;
}
