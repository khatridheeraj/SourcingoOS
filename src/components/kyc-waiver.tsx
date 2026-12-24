"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "@/components/toast";
import { acceptPending, endPending } from "@/app/(app)/factories/[id]/actions";
import { approvePoPending } from "@/app/(app)/orders/actions";
import { day, dayAt } from "@/lib/format";
import { EXTENSION_DAYS, waiverWhen, type WaiverState } from "@/lib/factory-waiver";

// The owner's acceptance of a factory whose details or papers are still pending (0151), drawn the same on the
// factory's page, the PO page and in Your approvals. Everyone on the team sees that it holds, until when, why and
// who gave it; only the owner gives it, extends it or takes it back. The missing items stay listed above it.
export function KycWaiver({ factoryId, factory, state, owner, by, compact, onDone, approve }: {
  factoryId: string; factory: string; state: WaiverState; owner: boolean;
  // A factory PO waiting for the owner: the acceptance and the approval in one go (0153).
  approve?: { orderId: string; testTo?: string | null };
  // Who gave it, by name.
  by?: string;
  // In a list line (Your approvals): only the form, opened at once.
  compact?: boolean;
  onDone?: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(!!compact || !!approve);
  const [days, setDays] = useState<number | null>(EXTENSION_DAYS);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ error?: string }>, done: string) => start(async () => {
    setErr("");
    const r = await fn();
    if (r.error) return setErr(r.error);
    toast(done, "ok");
    setOpen(false);
    setReason("");
    onDone?.();
    router.refresh();
  });

  const active = state.kind === "active";
  const form = owner && open && (
    <form className="flex flex-col gap-3" onSubmit={(e) => {
      e.preventDefault();
      if (reason.trim().length < 5) return setErr("Say in a few words why, for the record.");
      if (approve) return run(() => approvePoPending(approve.orderId, factoryId, reason, days),
        `Approved with details pending. The PO goes to ${approve.testTo ? "the test inbox" : factory} within the hour.`);
      run(() => acceptPending(factoryId, reason, days),
        days ? `${factory} accepted for ${EXTENSION_DAYS} days. Its POs can go ahead.` : `${factory} accepted until its papers are in.`);
    }}>
      <div className="qs-chips qc-chips" role="radiogroup" aria-label="For how long">
        <button type="button" role="radio" aria-checked={days === EXTENSION_DAYS} disabled={pending} onClick={() => setDays(EXTENSION_DAYS)}>
          {active ? `${EXTENSION_DAYS} more days from today` : `${EXTENSION_DAYS} days (emergency)`}
        </button>
        <button type="button" role="radio" aria-checked={days === null} disabled={pending} onClick={() => setDays(null)}>Until the papers are in</button>
      </div>
      <p className="muted m-0 text-[12.5px]">
        {approve ? "Approving emails this PO to the factory now. " : ""}
        {days ? `POs to ${factory} can go for approval and be approved until ${day(addDays(EXTENSION_DAYS - 1))}. Then they wait for the missing items again.`
          : `POs to ${factory} go ahead until you take it back. The team keeps collecting what is missing.`}
        {" "}Its email and its audit still count.
      </p>
      <label className="field"><span>Why <i>· needed</i></span>
        <input className="inp" value={reason} maxLength={300} disabled={pending} autoFocus={!compact}
          placeholder="e.g. Buyer ships 20 Dec; factory sends papers this week" onChange={(e) => setReason(e.target.value)} />
      </label>
      {err && <p className="errbox m-0" role="alert">{err}</p>}
      <div className="row">
        <button type="submit" className="btn primary max-sm:min-h-[44px] max-sm:w-full" disabled={pending}>
          {pending ? "Saving…" : approve ? (days ? `Approve, papers due in ${EXTENSION_DAYS} days` : "Approve, papers to follow")
            : days ? `Accept for ${EXTENSION_DAYS} days` : "Accept until the papers are in"}
        </button>
        {!(approve && !compact) && <button type="button" className="btn" disabled={pending} onClick={() => { setOpen(false); setErr(""); onDone?.(); }}>Cancel</button>}
      </div>
    </form>
  );
  if (compact) return form || null;

  if (state.kind === "active") {
    const w = state.w;
    return (
      <div className="warnbox" role="status">
        <b>Accepted by the owner with these pending, {waiverWhen(state)}.</b>{" "}
        POs to this factory can go ahead meanwhile; the missing items still need to come in.
        <span className="block mt-1 text-[12.5px] opacity-90">“{w.reason}” · {by ? `${by}, ` : ""}{dayAt(w.granted_at)}</span>
        {owner && !open && (
          <div className="row mt-2">
            <button type="button" className="btn sm" disabled={pending} onClick={() => setOpen(true)}>Extend</button>
            <button type="button" className="btn sm" disabled={pending}
              onClick={() => run(() => endPending(factoryId), `Taken back. POs to ${factory} wait for the missing items again.`)}>Take back</button>
          </div>
        )}
        {open && <div className="mt-3">{form}</div>}
        {err && !open && <p className="errbox mt-2 mb-0" role="alert">{err}</p>}
      </div>
    );
  }
  return (
    <>
      {state.kind === "ran_out" && (
        <p className="muted m-0 text-[13px]">The {EXTENSION_DAYS}-day acceptance ended on {day(state.w.until_on)}. POs to this factory wait for the missing items again.</p>
      )}
      {owner && !open && (
        <div>
          <button type="button" className="btn sm" onClick={() => setOpen(true)}>Accept with papers pending</button>
        </div>
      )}
      {form}
    </>
  );
}

// Today plus n days, as YYYY-MM-DD in India.
function addDays(n: number) {
  const t = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  return new Date(Date.parse(t) + n * 86_400_000).toISOString().slice(0, 10);
}
