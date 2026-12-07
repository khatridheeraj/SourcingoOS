import Link from "next/link";
import "../../ppm/ppm.css";
import { dayNear } from "@/lib/format";
import { meetingHref, ppmHref, type PpmRead, type PpmState } from "@/lib/ppm";

// The order's pre-production meetings, on the Styles tab: shown once a style's PP sample is approved (its PPM is due)
// or a meeting has been held, never before. One line per style that needs something, one per meeting held.
export function OrderPpm({ orderId, open, canHold, today, styles, meetings, actions, links }: {
  orderId: string; open: boolean; canHold: boolean; today: string;
  styles: { id: string; style: string; factoryId: string | null; state: PpmState }[];
  meetings: PpmRead["meetings"]; actions: PpmRead["actions"]; links: PpmRead["lines"];
}) {
  const due = styles.filter((s) => s.state.state === "due");
  const waiting = styles.filter((s) => s.state.state === "actions");
  if (!due.length && !waiting.length && !meetings.length) return null;
  const openOf = (id: string) => actions.filter((a) => a.meeting_id === id && !a.done_on).length;
  return (
    <section className="card mb-5" id="ppm" aria-labelledby="ppm-h">
      <header className="card-h">
        <div><h2 id="ppm-h">Pre-production meeting</h2><p>After the PP sample, before cutting</p></div>
        {open && canHold && due.length > 0 && <Link href={ppmHref(orderId, due[0].id)} className="btn primary sm">Record the PPM</Link>}
      </header>
      <ul className="ppm-rows">
        {due.map((s) => (
          <li key={s.id}>
            <div className="grow"><b>{s.style}</b><small>PP sample approved · cutting waits for the PPM</small></div>
            <span className={`text-[13px] ${s.state.target && s.state.target < today ? "text-warn" : "muted"}`}>{s.state.target ? `${s.state.target < today ? "Was due" : "Hold by"} ${dayNear(s.state.target, today)}` : "Hold it now"}</span>
          </li>
        ))}
        {meetings.map((m) => {
          const n = openOf(m.id);
          return (
            <li key={m.id}>
              <div className="grow"><b><Link href={meetingHref(m.id)} className="link num">{m.ref_no}</Link></b>
                <small>{dayNear(m.held_on, today)} · {styles.filter((s) => links.some((x) => x.meeting_id === m.id && x.line_id === s.id)).map((s) => s.style).join(", ") || "Styles on this order"}</small></div>
              <span className={`text-[13px] ${m.outcome === "go" || n === 0 ? "text-ok" : "text-warn"}`}>{m.outcome === "go" || n === 0 ? "Cleared to cut" : `${n} ${n === 1 ? "action" : "actions"} before cutting`}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
