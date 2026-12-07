import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import "../../../ppm/ppm.css";
import { canEditOrders, canEnterDone, canRecordQc, getMe } from "@/lib/auth";
import { loadTeam, personName } from "@/lib/data";
import { dayNear, todayIST } from "@/lib/format";
import { meetingHref, OUTCOMES, ppmStates, type PpmState } from "@/lib/ppm";
import { loadPpm } from "@/lib/ppm-load";
import { createClient } from "@/lib/supabase/server";
import { loadCompanyHead, loadReportOrder } from "../../../qc-reports/data";
import { PpmTicks } from "../../../ppm/ppm-ticks";
import { PpmForm, type FormFactory } from "./ppm-form";

// An order's pre-production meetings: where each style stands with its PPM, the meetings held with their actions to
// tick off, and the form to record the next one (Dheeraj, 7 Dec 2026: after the PP sample, before cutting).
export default async function OrderPpmPage({ params, searchParams }: PageProps<"/orders/[id]/ppm">) {
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const me = await getMe();
  if (!canEnterDone(me?.role) || !me?.companyId) redirect(`/orders/${id}`);
  const canHold = canEditOrders(me.role) || canRecordQc(me);
  const supabase = await createClient();
  const [o, company, read, team] = await Promise.all([loadReportOrder(supabase, id), loadCompanyHead(supabase, me.companyId), loadPpm(supabase, [id]), loadTeam()]);
  if (!o) notFound();
  const today = todayIST();
  const lineIds = o.styles.map((s) => s.id);
  const meetingIds = read.meetings.map((m) => m.id);
  const [{ data: steps }, { data: lines }, { data: acts }, { data: full }] = await Promise.all([
    lineIds.length ? supabase.from("line_stages").select("line_id, stage, planned_on, done_on, not_needed").in("line_id", lineIds) : Promise.resolve({ data: [] }),
    supabase.from("order_lines").select("id, factory_id").eq("order_id", id).is("removed_at", null),
    meetingIds.length ? supabase.from("ppm_actions").select("id, meeting_id, position, what, who, due_on, done_on").in("meeting_id", meetingIds).order("position") : Promise.resolve({ data: [] }),
    meetingIds.length ? supabase.from("ppm_meetings").select("id, factory_id, place, our_people, factory_people, created_by").in("id", meetingIds) : Promise.resolve({ data: [] }),
  ]);
  const factoryOf = new Map((lines ?? []).map((l) => [l.id, l.factory_id as string | null]));
  const states = ppmStates(o.styles, (steps ?? []) as { line_id: string; stage: string; planned_on: string | null; done_on: string | null; not_needed: boolean }[], read);
  const waivedWhy = read.waived;
  const stateText = (s: PpmState, lineId: string): { text: string; cls: string } => {
    if (s.state === "due") return { text: s.target ? `PP sample approved · ${s.target < today ? "was due" : "hold it by"} ${dayNear(s.target, today)}` : "PP sample approved · hold it now", cls: s.target && s.target < today ? "text-warn" : "" };
    if (s.state === "ahead") return { text: s.target ? `After the PP sample · about ${dayNear(s.target, today)}` : "After the PP sample", cls: "muted" };
    if (s.state === "actions") return { text: `${s.meeting!.open} ${s.meeting!.open === 1 ? "action" : "actions"} open before cutting · ${s.meeting!.ref_no}`, cls: "text-warn" };
    if (s.state === "clear") return { text: `Cleared to cut · ${s.meeting!.ref_no}`, cls: "text-ok" };
    if (s.meeting) return { text: `Held · ${s.meeting.ref_no}`, cls: "muted" };
    return { text: waivedWhy.has(lineId) ? "Not needed: cutting was due before PPMs began" : "Not needed now: cutting is done or under way", cls: "muted" };
  };

  // The form: one factory at a time, its styles that still need the meeting picked first.
  const factories: FormFactory[] = [];
  for (const s of o.styles) {
    const fid = factoryOf.get(s.id);
    if (!fid) continue;
    let f = factories.find((x) => x.id === fid);
    if (!f) factories.push(f = { id: fid, name: s.factory || "Factory", styles: [] });
    const st = states.get(s.id)!;
    f.styles.push({ id: s.id, style: s.style, colour: s.colour, needs: st.state === "due" || st.state === "ahead", target: st.target });
  }
  const wanted = typeof sp.line === "string" ? sp.line : "";
  const startFactory = (wanted && factoryOf.get(wanted)) || factories.find((f) => f.styles.some((s) => s.needs))?.id || factories[0]?.id || "";
  const needed = o.styles.some((s) => { const st = states.get(s.id)!.state; return st === "due" || st === "ahead"; });
  const showForm = canHold && o.status === "open" && factories.length > 0 && (needed || sp.new === "1");
  const people = new Map(team.map((m) => [m.user_id, personName(m)]));
  const detailOf = new Map((full ?? []).map((m) => [m.id, m]));
  const factoryName = (fid: string) => factories.find((f) => f.id === fid)?.name ?? "The factory";

  return (
    <>
      <div className="head">
        <div className="grow">
          <nav className="crumbs" aria-label="Breadcrumb"><Link href="/">Orders</Link><span aria-hidden>/</span><Link href={`/orders/${o.id}#tna`}>{o.orderNo}</Link><span aria-hidden>/</span><span>PPM</span></nav>
          <h1>Pre-production meeting</h1>
          <p>After the PP sample and before cutting, sit with the factory and agree everything bulk needs. Cutting is marked done only after it.</p>
        </div>
      </div>

      <div className="flex flex-col gap-4">
        {o.styles.length === 0 ? <p className="warnbox">This order has no garment styles. A PPM is for garments.</p> : (
          <section className="card" aria-labelledby="ppm-styles">
            <header className="card-h"><div><h2 id="ppm-styles">Styles</h2><p>Where each one stands with its PPM</p></div></header>
            <ul className="ppm-rows">
              {o.styles.map((s) => {
                const st = states.get(s.id)!;
                const t = stateText(st, s.id);
                return (
                  <li key={s.id}>
                    <div className="grow"><b>{s.style}{s.colour ? ` · ${s.colour}` : ""}</b><small>{s.factory || "No factory yet"}</small></div>
                    <span className={`text-[13px] ${t.cls}`}>{t.text}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {read.meetings.map((m) => {
          const d = detailOf.get(m.id);
          const mine = (acts ?? []).filter((a) => a.meeting_id === m.id);
          const styles = read.lines.filter((x) => x.meeting_id === m.id).map((x) => o.styles.find((s) => s.id === x.line_id)?.style).filter(Boolean);
          const open = mine.filter((a) => !a.done_on).length;
          return (
            <section key={m.id} className="card" aria-labelledby={`ppm-${m.id}`}>
              <header className="card-h">
                <div className="min-w-0">
                  <h2 id={`ppm-${m.id}`}><Link href={meetingHref(m.id)} className="link num">{m.ref_no}</Link></h2>
                  <p>{dayNear(m.held_on, today)} · {factoryName(m.factory_id)} · {styles.join(", ")}{d?.created_by && people.get(d.created_by) ? ` · by ${people.get(d.created_by)}` : ""}</p>
                </div>
                <span className={`chip ${m.outcome === "go" || open === 0 ? "ok" : "warn"}`}>{m.outcome === "go" ? OUTCOMES.go.label : open ? `${open} ${open === 1 ? "action" : "actions"} before cutting` : "Actions done · cleared to cut"}</span>
              </header>
              {mine.length > 0 ? (
                <PpmTicks orderId={o.id} today={today} canTick={canHold && o.status === "open"} factoryName={factoryName(m.factory_id)}
                  actions={mine.map((a) => ({ id: a.id, what: a.what, who: a.who, dueOn: a.due_on, doneOn: a.done_on }))} />
              ) : <p className="muted px-5 py-3 text-[13px]">No actions: everything was agreed at the table.</p>}
            </section>
          );
        })}

        {showForm ? (
          <PpmForm orderId={o.id} orderNo={o.orderNo} companyId={me.companyId} company={company} buyer={o.buyerCode} factories={factories}
            startFactory={startFactory} startLine={wanted} today={today} me={me.fullName || me.email} />
        ) : canHold && o.status === "open" && factories.length > 0 ? (
          <p className="text-[13px]"><Link href={`/orders/${o.id}/ppm?new=1`} className="link">Record another PPM</Link> <span className="muted">· for a style changed after its meeting, or a second meeting</span></p>
        ) : null}
      </div>
    </>
  );
}
