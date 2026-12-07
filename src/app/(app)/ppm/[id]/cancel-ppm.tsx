"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "@/components/toast";
import { cancelPpm } from "../actions";

// Takes a PPM back (recorded on the wrong style, or by mistake), with the reason. Its styles wait for a PPM again.
export function CancelPpm({ id, orderId, refNo }: { id: string; orderId: string; refNo: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  if (!open) return <p className="text-[13px]"><button type="button" className="link" onClick={() => setOpen(true)}>Take this PPM back</button></p>;
  return (
    <section className="card p-4">
      <label className="field"><span>Why is {refNo} taken back?</span>
        <input className="inp" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Recorded on the wrong style" /></label>
      {err && <p className="errbox mt-3" role="alert">{err}</p>}
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <button type="button" className="btn" disabled={pending || reason.trim().length < 4} onClick={() => start(async () => {
          setErr("");
          const r = await cancelPpm(id, reason, orderId);
          if (r.error) { setErr(r.error); return; }
          toast(`${refNo} taken back.`, "ok");
          router.push(`/orders/${orderId}/ppm`);
          router.refresh();
        })}>{pending ? "Taking back…" : "Take it back"}</button>
        <button type="button" className="btn" disabled={pending} onClick={() => setOpen(false)}>Keep it</button>
      </div>
    </section>
  );
}
