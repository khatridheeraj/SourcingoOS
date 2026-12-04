"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "@/components/toast";
import { decideAudit } from "@/app/(app)/factories/[id]/audits/actions";
import { above, RESULTS, resultOf, type AuditResult } from "@/lib/factory-audit";

// The owner's decision on a factory audit, on the audit's page and in Home > Your approvals. Approving more than the
// auditor recommended, or with a critical No, needs a written note; with conditions needs the trial cap in pieces.
export function AuditDecision({ factoryId, auditId, factory, recommendation, criticalNos, current, currentCap, onDone, compact }: {
  factoryId: string; auditId: string; factory: string; recommendation: AuditResult; criticalNos: number;
  current?: AuditResult | null; currentCap?: number | null; onDone?: () => void; compact?: boolean;
}) {
  const router = useRouter();
  const [pick, setPick] = useState<AuditResult | "">(current ? "" : recommendation);
  const [note, setNote] = useState("");
  const [cap, setCap] = useState(currentCap ? String(currentCap) : "");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const needNote = !!pick && ((above(pick, recommendation)) || (pick !== "not_approved" && criticalNos > 0));

  function save() {
    setErr("");
    if (!pick) return setErr("Pick your decision.");
    if (needNote && note.trim().length < 3) return setErr(criticalNos > 0 && pick !== "not_approved" ? "A critical point was answered No. To approve anyway, write why." : "This is more than the auditor recommended. Write why.");
    const n = /^\d+$/.test(cap.trim()) ? Number(cap.trim()) : null;
    if (pick === "conditional" && !n) return setErr("Give the trial cap: the most pieces one PO may have until full approval.");
    start(async () => {
      const r = await decideAudit(factoryId, auditId, pick, note, pick === "conditional" ? n : null);
      if (r.error) return setErr(r.error);
      toast(`${factory}: ${resultOf(pick)!.label.toLowerCase()}.`, "ok");
      onDone?.();
      router.refresh();
    });
  }

  return (
    <div className={`flex flex-col gap-3 ${compact ? "" : "max-w-xl"}`}>
      <div className="qs-chips qc-chips" role="radiogroup" aria-label="Your decision">
        {RESULTS.filter((r) => r.key !== current || r.key === "conditional").map((r) => (
          <button key={r.key} type="button" role="radio" aria-checked={pick === r.key} disabled={pending} onClick={() => setPick(r.key)}>
            {r.key === current && current === "conditional" ? "Change the trial cap" : r.key === "approved" && current === "conditional" ? "Give full approval" : r.label}
          </button>
        ))}
      </div>
      {pick && <p className="muted m-0 text-[12.5px]">{resultOf(pick)!.hint}{pick === recommendation ? " The auditor recommended this." : ""}</p>}
      {pick === "conditional" && (
        <label className="field"><span>Trial cap: most pieces on one PO <i>· needed</i></span>
          <input className="inp num" inputMode="numeric" value={cap} disabled={pending} placeholder="e.g. 1000" onChange={(e) => setCap(e.target.value)} />
        </label>
      )}
      {pick && (
        <label className="field"><span>{needNote ? <>Why <i>· needed</i></> : "Note (optional)"}</span>
          <input className="inp" value={note} maxLength={500} disabled={pending} onChange={(e) => setNote(e.target.value)}
            placeholder={needNote ? "Why you decide differently" : pick === "not_approved" ? "What must change before a re-audit" : ""} />
        </label>
      )}
      {err && <p className="errbox m-0" role="alert">{err}</p>}
      <div className="row">
        <button type="button" className="btn primary max-sm:min-h-[44px] max-sm:w-full" disabled={pending || !pick} onClick={save}>{pending ? "Saving…" : "Save decision"}</button>
        {onDone && <button type="button" className="btn" disabled={pending} onClick={onDone}>Cancel</button>}
      </div>
    </div>
  );
}
