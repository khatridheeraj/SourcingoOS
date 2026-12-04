"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "@/components/toast";
import type { AuditDoc } from "@/lib/audit-pdf";
import { auditFileName, photoCaption } from "@/lib/factory-audit";
import { dayNear } from "@/lib/format";
import { downloadPdf, loadLogo, toJpeg, type CompanyHead, type ReportPhoto } from "@/lib/report-pdf";
import { cancelAudit, tickAction } from "../actions";

export type ToolPhoto = { url: string; shot: string; taken_at: string; lat: number | null; lng: number | null; accuracy: number | null; flags: string[] };

// The PDF of the audit as it stands now (decision and actions included), made on this phone or computer.
export function AuditPdf({ doc, company, photos }: { doc: AuditDoc; company: CompanyHead; photos: ToolPhoto[] }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function make() {
    setErr(""); setBusy(true);
    try {
      const [logo, pics, { renderAudit }] = await Promise.all([
        loadLogo(),
        Promise.all(photos.map(async (p): Promise<ReportPhoto | null> => {
          try { const b = await fetch(p.url).then((x) => (x.ok ? x.blob() : Promise.reject())); return { jpeg: await toJpeg(b), caption: photoCaption(p.shot, p.taken_at, p.lat, p.lng, p.accuracy, p.flags) }; }
          catch { return null; }
        })),
        import("@/lib/audit-pdf"),
      ]);
      downloadPdf(await renderAudit(doc, company, logo, pics.filter((p): p is ReportPhoto => !!p)), auditFileName(doc.refNo, doc.factory));
    } catch {
      setErr("Couldn't make the PDF. Try again in a moment.");
    } finally { setBusy(false); }
  }
  return (
    <>
      <button type="button" className="btn" disabled={busy} onClick={make}>{busy ? "Making the PDF…" : "Download PDF"}</button>
      {err && <p className="errbox m-0">{err}</p>}
    </>
  );
}

// Corrective actions, ticked off by the team as the factory does them.
export function ActionList({ factoryId, auditId, actions, canTick, today }: {
  factoryId: string; auditId: string; actions: { id: string; what: string; due_on: string; done_on: string | null }[]; canTick: boolean; today: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const tick = (id: string, done: boolean) => start(async () => {
    const r = await tickAction(factoryId, auditId, id, done);
    if (r.error) return toast(r.error, "bad");
    router.refresh();
  });
  if (!actions.length) return <p className="card-empty">No corrective actions.</p>;
  return (
    <ul className="fa-list">
      {actions.map((x) => {
        const late = !x.done_on && x.due_on < today;
        return (
          <li key={x.id}>
            {canTick
              ? <input type="checkbox" className="fa-tick" checked={!!x.done_on} disabled={pending} aria-label={`Done: ${x.what}`} onChange={(e) => tick(x.id, e.target.checked)} />
              : <span className="fa-tick" aria-hidden>{x.done_on ? "✓" : ""}</span>}
            <div className="grow">
              <span className={x.done_on ? "fa-done" : ""}>{x.what}</span>
              <small className="num">{x.done_on ? `Done ${dayNear(x.done_on, today)}` : <span className={late ? "text-bad font-semibold" : ""}>By {dayNear(x.due_on, today)}{late ? ", past" : ""}</span>}</small>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

// Taking an audit back (saved against the wrong factory, or twice): by its writer or the owner, with a reason.
export function TakeBack({ factoryId, auditId }: { factoryId: string; auditId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState("");
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  if (!open) return <button type="button" className="btn ghost" onClick={() => setOpen(true)}>Take this audit back</button>;
  return (
    <form className="flex w-full flex-col gap-2" onSubmit={(e) => {
      e.preventDefault();
      start(async () => {
        const r = await cancelAudit(factoryId, auditId, why);
        if (r.error) return setErr(r.error);
        toast("Audit taken back. Its verification goes with it.");
        router.refresh();
      });
    }}>
      <label className="field"><span>Why is it taken back?</span>
        <input className="inp" value={why} maxLength={300} autoFocus onChange={(e) => setWhy(e.target.value)} placeholder="e.g. saved against the wrong factory" />
      </label>
      {err && <p className="errbox m-0">{err}</p>}
      <div className="row">
        <button type="submit" className="btn danger" disabled={pending || why.trim().length < 3}>{pending ? "Taking back…" : "Take it back"}</button>
        <button type="button" className="btn" disabled={pending} onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}
