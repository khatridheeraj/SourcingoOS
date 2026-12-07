"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { dayNear } from "@/lib/format";
import { tickPpmAction } from "./actions";

export type TickAction = { id: string; what: string; who: string; dueOn: string; doneOn: string | null };

// The actions agreed at a PPM, ticked off as they are done. Cutting on a "cut after the actions" PPM opens once all are.
export function PpmTicks({ orderId, actions, canTick, today, factoryName }: { orderId: string; actions: TickAction[]; canTick: boolean; today: string; factoryName: string }) {
  const router = useRouter();
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState("");
  function tick(a: TickAction, done: boolean) {
    setErr("");
    setBusy(a.id);
    start(async () => {
      const r = await tickPpmAction(a.id, done, orderId);
      setBusy("");
      if (r.error) { setErr(r.error); return; }
      router.refresh();
    });
  }
  return (
    <>
      <ul className="ppm-ticks">
        {actions.map((a) => {
          const late = !a.doneOn && a.dueOn < today;
          return (
            <li key={a.id} className={a.doneOn ? "done" : ""}>
              <label>
                <input type="checkbox" checked={!!a.doneOn} disabled={!canTick || pending} aria-label={`${a.what} done`} onChange={(e) => tick(a, e.target.checked)} />
                <span className="min-w-0">
                  <span className="what">{a.what}</span>
                  <small>
                    {a.who === "factory" ? factoryName : "Us"} · {a.doneOn ? `done ${dayNear(a.doneOn, today)}` : <span className={late ? "text-bad" : ""}>by {dayNear(a.dueOn, today)}{late ? " · late" : ""}</span>}
                    {busy === a.id && " · saving…"}
                  </small>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {err && <p className="errbox m-3" role="alert">{err}</p>}
    </>
  );
}
