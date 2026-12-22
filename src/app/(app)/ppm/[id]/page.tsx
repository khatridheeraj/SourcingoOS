import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import "../ppm.css";
import "@/components/qc-report.css";
import { canEditOrders, canEnterDone, canRecordQc, getMe } from "@/lib/auth";
import { loadTeam, personName } from "@/lib/data";
import { day, dayNear, todayIST } from "@/lib/format";
import { OUTCOMES, placeLabel, STATUS, type PointStatus } from "@/lib/ppm";
import { PHOTO_BUCKET } from "@/lib/storage";
import { createClient } from "@/lib/supabase/server";
import { PpmTicks } from "../ppm-ticks";
import { CancelPpm } from "./cancel-ppm";

type Point = { key: string; label: string; status: PointStatus; note: string };

// One PPM on its own page: the minutes as agreed, the actions to tick off, the PDF as sent, and taking it back.
export default async function PpmPage({ params }: PageProps<"/ppm/[id]">) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const me = await getMe();
  if (!canEnterDone(me?.role) || !me?.companyId) redirect("/?denied=1");
  const supabase = await createClient();
  const { data: m } = await supabase.from("ppm_meetings")
    .select("id, order_id, factory_id, ref_no, held_on, place, our_people, factory_people, outcome, points, notes, photos, pdf_path, created_by, created_at, cancelled_at, cancel_reason")
    .eq("id", id).maybeSingle();
  if (!m) notFound();
  const [{ data: o }, { data: f }, { data: ls }, { data: acts }, team] = await Promise.all([
    supabase.from("orders").select("order_no, status").eq("id", m.order_id).maybeSingle(),
    supabase.from("factories").select("name").eq("id", m.factory_id).maybeSingle(),
    supabase.from("ppm_lines").select("line_id, order_lines(style, colour)").eq("meeting_id", id),
    supabase.from("ppm_actions").select("id, what, who, due_on, done_on").eq("meeting_id", id).order("position"),
    loadTeam(),
  ]);
  const today = todayIST();
  const styles = ((ls ?? []) as unknown as { order_lines: { style: string; colour: string | null } | null }[]).map((x) => x.order_lines).filter(Boolean)
    .map((l) => `${l!.style}${l!.colour ? ` · ${l!.colour}` : ""}`);
  const points = (m.points ?? []) as Point[];
  const photos = (m.photos ?? []) as { path: string; caption: string }[];
  const paths = [...photos.map((p) => p.path), ...(m.pdf_path ? [m.pdf_path] : [])];
  const { data: signed } = paths.length ? await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(paths, 3600) : { data: [] };
  const url = new Map((signed ?? []).filter((x) => x.signedUrl).map((x) => [x.path ?? "", x.signedUrl as string]));
  const by = team.find((t) => t.user_id === m.created_by);
  const open = (acts ?? []).filter((a) => !a.done_on).length;
  const outcome = OUTCOMES[m.outcome as "go" | "hold"];
  const canHold = canEditOrders(me.role) || canRecordQc(me);
  const factory = f?.name ?? "The factory";

  return (
    <>
      <div className="head">
        <div className="grow min-w-0">
          <nav className="crumbs" aria-label="Breadcrumb"><Link href={`/orders/${m.order_id}#tna`}>{o?.order_no ?? "Order"}</Link><span aria-hidden>/</span><Link href={`/orders/${m.order_id}/ppm`}>PPM</Link><span aria-hidden>/</span><span>{m.ref_no}</span></nav>
          <h1 className="num">{m.ref_no}</h1>
          <p>Pre-production meeting · {factory} · {day(m.held_on)}{by ? ` · ${personName(by)}` : ""}</p>
        </div>
      </div>
      {m.cancelled_at && <p className="warnbox mb-4">This PPM was taken back: {m.cancel_reason}. Its styles wait for a PPM again unless their cutting is done.</p>}

      <div className="flex flex-col gap-4">
        <section className="card">
          <div className="qr-doc">
            <div className="flex flex-col items-start gap-2">
              <span className={`chip ${m.outcome === "go" || open === 0 ? "ok" : "warn"}`}>{m.outcome === "go" ? outcome.label : open ? `Cutting after ${open} ${open === 1 ? "action" : "actions"}` : "Actions done · cleared to cut"}</span>
              <p className="m-0 text-[14px]">{outcome.detail}</p>
            </div>
            <dl className="qr-facts">
              <div><dt>Order</dt><dd>{o?.order_no}</dd></div>
              <div><dt>Factory</dt><dd>{factory}</dd></div>
              <div><dt>Styles</dt><dd>{styles.join(", ")}</dd></div>
              <div><dt>Where</dt><dd>{placeLabel(m.place)}</dd></div>
              <div><dt>From our side</dt><dd>{m.our_people}</dd></div>
              <div><dt>From the factory</dt><dd>{m.factory_people}</dd></div>
            </dl>
            {m.pdf_path && url.get(m.pdf_path) && (
              <div className="flex flex-col gap-2 sm:flex-row">
                <a className="btn primary" href={url.get(m.pdf_path)} target="_blank" rel="noreferrer">Open the minutes PDF</a>
              </div>
            )}
          </div>
        </section>

        {(acts ?? []).length > 0 && (
          <section className="card" aria-labelledby="ppm-acts">
            <header className="card-h"><div><h2 id="ppm-acts">Actions</h2><p>{open ? `${open} of ${(acts ?? []).length} open` : "All done"}</p></div></header>
            <PpmTicks orderId={m.order_id} today={today} canTick={canHold && o?.status === "open" && !m.cancelled_at} factoryName={factory}
              actions={(acts ?? []).map((a) => ({ id: a.id, what: a.what, who: a.who, dueOn: a.due_on, doneOn: a.done_on }))} />
          </section>
        )}

        <section className="card" aria-labelledby="ppm-points">
          <header className="card-h"><div><h2 id="ppm-points">Points</h2><p>{points.filter((p) => p.status === "ok").length} agreed · {points.filter((p) => p.status === "action").length} needed action · {points.filter((p) => p.status === "na").length} not needed</p></div></header>
          <ul className="ppm-points">
            {points.map((p) => (
              <li key={p.key}>
                <b>{p.label}</b>
                <span className={`st ${p.status === "ok" ? "ok" : p.status === "action" ? "warn" : "na"}`}>{STATUS[p.status]?.label ?? p.status}</span>
                {p.note.trim() && <p>{p.note.trim()}</p>}
              </li>
            ))}
          </ul>
        </section>

        {m.notes.trim() && (
          <section className="card"><header className="card-h"><div><h2>Other notes</h2></div></header><p className="whitespace-pre-line px-5 py-4 text-[14px]">{m.notes}</p></section>
        )}

        {photos.some((p) => url.get(p.path)) && (
          <section className="card" aria-labelledby="ppm-photos">
            <header className="card-h"><div><h2 id="ppm-photos">Photos</h2></div></header>
            <div className="qr-photos p-4" data-photos>
              {photos.filter((p) => url.get(p.path)).map((p) => (
                <figure key={p.path} className="m-0">
                  {/* eslint-disable-next-line @next/next/no-img-element -- a signed link to a private photo */}
                  <img src={url.get(p.path)} alt={p.caption || "Photo from the meeting"} data-zoom data-caption={`${m.ref_no}${p.caption ? ` · ${p.caption}` : ""}`} />
                  {p.caption && <figcaption>{p.caption}</figcaption>}
                </figure>
              ))}
            </div>
          </section>
        )}

        <p className="muted text-[12.5px]">Recorded {dayNear(m.created_at.slice(0, 10), today)}. The factory sees these points and actions on its page; buyers don&apos;t see the meeting.</p>
        {!m.cancelled_at && canEditOrders(me.role) && o?.status === "open" && <CancelPpm id={m.id} orderId={m.order_id} refNo={m.ref_no} />}
      </div>
    </>
  );
}
