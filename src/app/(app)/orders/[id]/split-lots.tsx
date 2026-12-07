"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { dayNear } from "@/lib/format";
import { evenLots, lotProblem, type LotInput } from "@/lib/lots";
import { wholeText } from "@/lib/digits";
import { toast } from "@/components/toast";
import { joinLots, splitStyle } from "../actions";

export type LotMate = { id: string; style: string; qty: number; shipDate: string };
// What the sheet needs to know about a style: its pieces, when it ships, and its lots when it is already split.
export type SplitInfo = {
  // The style's name before any split ("AV-142" for "AV-142 Lot 2").
  base: string;
  // The style's own ship date or the PO's.
  due: string;
  // Every lot of the style, this one included; empty when it is not split.
  mates: LotMate[];
  hasSizes: boolean;
  // Steps already marked done, which every new lot starts with.
  doneSteps: string[];
};

// Split a style into production lots, or see its lots and join them back. The buyer orders 500 pcs and wants it in
// two lots of 250: each lot then has its own plan, QC, ship date and shipment, and the PO stays one order.
export function SplitLots({ orderId, lineId, style, qty, unit, info, disabled }: {
  orderId: string;
  lineId: string;
  style: string;
  qty: number;
  unit: "pcs" | "m";
  info: SplitInfo;
  // Unsaved dates on the page would be lost by the reload after a split.
  disabled?: boolean;
}) {
  const router = useRouter();
  const box = useRef<HTMLDialogElement>(null);
  const isLot = info.mates.length > 0;
  const fresh = (n: number): LotInput[] => evenLots(qty, n).map((q) => ({ qty: q > 0 ? String(q) : "", ship_date: info.due }));
  const [mode, setMode] = useState<"lots" | "split">(isLot ? "lots" : "split");
  const [lots, setLots] = useState<LotInput[]>(() => fresh(2));
  const [error, setError] = useState("");
  const [joining, setJoining] = useState(false);
  const [pending, start] = useTransition();

  const sum = lots.reduce((a, l) => a + (Number(l.qty) || 0), 0);
  const problem = lotProblem(qty, lots, unit);
  // The numbers the new lots will carry: this one keeps its own, the rest follow the style's last lot.
  const first = isLot ? Number(style.match(/Lot (\d+)$/)?.[1] ?? 1) : 1;
  const last = isLot ? Math.max(...info.mates.map((m) => Number(m.style.match(/Lot (\d+)$/)?.[1] ?? 1))) : 1;
  const lotName = (i: number) => `Lot ${i === 0 ? first : last + i}`;
  const set = (i: number, patch: Partial<LotInput>) => { setLots((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l))); setError(""); };

  function open() {
    setMode(isLot ? "lots" : "split");
    setLots(fresh(2));
    setError("");
    setJoining(false);
    box.current?.showModal();
  }
  function split() {
    if (problem) return setError(problem);
    setError("");
    start(async () => {
      const res = await splitStyle(orderId, lineId, lots);
      if (res.error) return setError(res.error);
      box.current?.close();
      toast(`${info.base} is now ${isLot ? info.mates.length + lots.length - 1 : lots.length} lots. Each has its own plan below.`);
      router.refresh();
    });
  }
  function join() {
    setError("");
    start(async () => {
      const res = await joinLots(orderId, lineId);
      if (res.error) { setJoining(false); return setError(res.error); }
      box.current?.close();
      toast(`${info.base} is one style again.`);
      router.refresh();
    });
  }

  return (
    <>
      <button type="button" className="link w-fit text-left text-xs" disabled={disabled} title={disabled ? "Save or undo the date changes first" : undefined} onClick={open}>
        {isLot ? `${info.mates.length} lots · change` : "Split into lots"}
      </button>
      <dialog ref={box} className="sheet" aria-labelledby={`lots-h-${lineId}`} onClick={(e) => { if (e.target === box.current) box.current?.close(); }}>
        <div className="sheet-body">
          <span className="grabber" aria-hidden />
          <div className="row justify-between !flex-nowrap">
            <h2 id={`lots-h-${lineId}`} className="text-[17px] font-semibold">{mode === "lots" ? `${info.base} in ${info.mates.length} lots` : `Split ${style} into lots`}</h2>
            <button type="button" className="btn ghost sm shrink-0" onClick={() => box.current?.close()}>Close</button>
          </div>

          {mode === "lots" ? (
            <>
              <p className="mt-1 text-[13px] text-muted">Each lot is made, checked and shipped on its own. The buyer&apos;s PO stays one order.</p>
              <ul className="lot-list">
                {info.mates.map((m) => (
                  <li key={m.id} className={m.id === lineId ? "is-me" : ""}>
                    <b>{m.style.replace(`${info.base} `, "")}</b>
                    <span className="num">{m.qty} {unit}</span>
                    <span>{m.shipDate ? `Ships ${dayNear(m.shipDate)}` : "No ship date"}</span>
                  </li>
                ))}
              </ul>
              {error && <p className="errbox mt-3" role="alert">{error}</p>}
              {joining ? (
                <div className="warnbox mt-3" role="status">
                  <b>Join the lots back into {info.base}?</b> It becomes one style of {info.mates.reduce((a, m) => a + m.qty, 0)} {unit} again, with {info.mates[0].style.replace(`${info.base} `, "")}&apos;s plan.
                  <div className="sheet-acts">
                    <button type="button" className="btn primary" disabled={pending} onClick={join}>{pending ? "Joining…" : "Join back"}</button>
                    <button type="button" className="btn" disabled={pending} onClick={() => setJoining(false)}>Keep the lots</button>
                  </div>
                </div>
              ) : (
                <div className="sheet-acts">
                  <button type="button" className="btn" onClick={() => { setMode("split"); setError(""); }}>Split {style.replace(`${info.base} `, "")} again</button>
                  <button type="button" className="btn" onClick={() => { setJoining(true); setError(""); }}>Join back into one</button>
                </div>
              )}
              <details className="mt-3 text-[12.5px] text-muted">
                <summary className="cursor-pointer">When can lots be joined back?</summary>
                <p className="mt-1">While nothing has been recorded on the later lots: no step marked done, no QC, no piece count, no shipment. After that each lot is a production of its own; change its pieces in Order details.</p>
              </details>
            </>
          ) : (
            <>
              <p className="mt-1 text-[13px] text-muted">
                <span className="num">{qty}</span> {unit}{info.due ? ` · ships ${dayNear(info.due)}` : ""}. Each lot gets its own plan, QC and shipment. The buyer&apos;s PO and the rates stay as they are.
              </p>
              <div className="seg mt-3 w-full" role="group" aria-label="How many lots">
                {[2, 3, 4].map((n) => (
                  <button key={n} type="button" aria-pressed={lots.length === n} disabled={qty < n} onClick={() => { setLots(fresh(n)); setError(""); }}>{n} lots</button>
                ))}
              </div>
              <div className={`lot-rows ${lots.length > 2 ? "can-drop" : ""}`}>
                {lots.map((l, i) => (
                  <div key={i} className="lot-row">
                    <b>{lotName(i)}</b>
                    <label className="field"><span>{unit === "m" ? "Metres" : "Pieces"}</span>
                      <input className="inp num" inputMode="numeric" value={l.qty} aria-label={`${lotName(i)} ${unit}`} aria-invalid={!(Number(l.qty) > 0)}
                        onChange={(e) => set(i, { qty: wholeText(e.target.value) })} />
                    </label>
                    <label className="field"><span>Ships</span>
                      <input className="inp" type="date" value={l.ship_date} aria-label={`${lotName(i)} ship date`} onChange={(e) => set(i, { ship_date: e.target.value })} />
                    </label>
                    {lots.length > 2 && i > 0 ? (
                      <button type="button" className="btn ghost sm" aria-label={`Remove ${lotName(i)}`} onClick={() => { setLots((ls) => ls.filter((_, j) => j !== i)); setError(""); }}>✕</button>
                    ) : lots.length > 2 && <span aria-hidden />}
                  </div>
                ))}
              </div>
              <div className="row mt-2 justify-between text-[13px]">
                {lots.length < 12 ? <button type="button" className="link" onClick={() => { setLots((ls) => [...ls, { qty: sum < qty ? String(qty - sum) : "", ship_date: info.due }]); setError(""); }}>+ Add a lot</button> : <span />}
                <span className={`num ${sum === qty ? "text-ok" : "text-warn"}`} role="status">{sum} of {qty} {unit} placed</span>
              </div>
              {error && <p className="errbox mt-3" role="alert">{error}</p>}
              <div className="sheet-acts">
                <button type="button" className="btn primary" disabled={pending || !!problem} title={problem || undefined} onClick={split}>
                  {pending ? "Splitting…" : problem && sum !== qty ? problem.replace(/\.$/, "") : `Split into ${lots.length} lots`}
                </button>
              </div>
              <details className="mt-3 text-[12.5px] text-muted">
                <summary className="cursor-pointer">What happens to what is already on {style}?</summary>
                <ul className="mt-1 list-disc pl-4">
                  <li>{lotName(0)} keeps everything recorded so far: QC, photos, counts and anything already shipped.</li>
                  <li>The other lots start with the same factory, rates, fabric and plan{info.doneSteps.length ? `, with ${info.doneSteps.join(", ")} already marked done` : ""}.</li>
                  <li>A lot that ships later moves its open targets by the same days.</li>
                  {info.hasSizes && <li>The sizes are shared in the same ratio. Change them on each lot if the buyer wants a different mix.</li>}
                  <li>The factory PO lists each lot with its pieces and date; its total doesn&apos;t change.</li>
                  <li>You can join the lots back while nothing has been recorded on the later ones.</li>
                </ul>
              </details>
            </>
          )}
        </div>
      </dialog>
    </>
  );
}
