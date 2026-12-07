"use client";

import { caught } from "@/lib/errors";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "@/components/toast";
import { uploadPhotos } from "@/lib/photos";
import { ErrorFix } from "@/components/fix-link";
import { releaseFactoryPo, requestPoLock, sendBackPoLock, setStylePhoto } from "../../../actions";
import { emailPo, markAccepted } from "./actions";
import { checkPoMail } from "@/lib/po-details";
import { dayTimeNear } from "@/lib/format";

export type PoMailState = {
  to: string | null; cc: string | null; requestedAt: string | null; mailedAt: string | null; lastMailedAt: string | null; followUps: number;
  replyAt: string | null; replyText: string | null; acceptedAt: string | null; acceptedVia: string | null; acceptNote: string | null;
};

const at = (ts: string) => dayTimeNear(ts);
const VIA: Record<string, string> = { email: "by email", link: "on the PO link", team: "marked by the team" };

// Before release: who has the PO now. The merchandiser sends it for approval; the owner approves (and it is emailed) or sends it back.
export type PoApproval = {
  isOwner: boolean; ownerName: string; requestedAt: string | null; requestedBy: string | null; note: string | null; noteAt: string | null;
  // What stops the release (an incomplete plan, no buyer PO) and what stops the email (photos, factory email).
  releaseBlocker: string | null; sendBlocker: string | null;
};

// Where the factory PO stands, and the one next step: send for approval, approve, email it, wait, answer its reply, or done.
// stall: the emailing has stopped for this PO (mailStall() in lib/po-mail.ts), worked out on the server.
export function PoSend({ orderId, factoryId, released, blocker, factoryEmail, defaultCc, link, m, testTo, approval, stall, waText }: {
  orderId: string; factoryId: string; released: boolean; blocker: string | null; factoryEmail: string; defaultCc: string; link: string | null; m: PoMailState; testTo: string | null;
  approval: PoApproval; stall?: { kind: "queued" | "followups"; since: string } | null; waText?: string | null;
}) {
  const router = useRouter();
  const [to, setTo] = useState(m.to ?? factoryEmail);
  const [cc, setCc] = useState(m.cc ?? defaultCc);
  const [form, setForm] = useState(false);
  const [note, setNote] = useState("");
  const [marking, setMarking] = useState(false);
  const [error, setError] = useState("");
  const [mailBad, setMailBad] = useState<{ field: "to" | "cc"; msg: string } | null>(null);
  const [back, setBack] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const act = (fn: () => Promise<{ error?: string }>, done: string) => start(async () => {
    setError("");
    const r = await fn();
    if (r.error) return setError(r.error);
    setBack(null);
    toast(done);
    router.refresh();
  });
  const send = () => {
    if (pending) return;
    setError("");
    // A wrong address is said under its own box at once; the save checks again.
    const wrong = checkPoMail(to, cc);
    if ("field" in wrong) { setMailBad({ field: wrong.field, msg: wrong.error }); document.getElementById(`po-mail-${wrong.field}`)?.focus(); return; }
    setMailBad(null);
    start(async () => {
      const r = await emailPo(orderId, factoryId, to, cc);
      if (r.field) { setMailBad({ field: r.field, msg: r.error ?? "" }); document.getElementById(`po-mail-${r.field}`)?.focus(); return; }
      if (r.error) return setError(r.error);
      setForm(false);
      toast(testTo ? `Queued: goes to the test inbox ${testTo} within the hour` : "Queued: the PO goes to the factory within the hour");
      router.refresh();
    });
  };
  const accept = () => start(async () => {
    setError("");
    const r = await markAccepted(orderId, factoryId, note);
    if (r.error) return setError(r.error);
    setMarking(false);
    toast("Marked accepted");
    router.refresh();
  });
  const copy = async () => {
    if (!link) return;
    try { await navigator.clipboard.writeText(`${window.location.origin}${link}`); toast("PO link copied"); } catch { setError("Couldn't copy. Your browser blocked the clipboard."); }
  };

  const waitingReply = !!m.replyAt && (!m.lastMailedAt || m.replyAt > m.lastMailedAt);
  const sending = !!m.requestedAt && (!m.lastMailedAt || m.requestedAt > m.lastMailedAt);
  let tone = "", title = "", body = "";
  if (m.acceptedAt) {
    tone = "ok"; title = `Accepted ${at(m.acceptedAt)}`;
    body = [m.acceptedVia && VIA[m.acceptedVia], m.acceptNote && `“${m.acceptNote}”`].filter(Boolean).join(": ");
  } else if (!released) {
    const a = approval;
    const stop = a.releaseBlocker ?? a.sendBlocker;
    if (a.requestedAt) {
      tone = "warn";
      title = a.isOwner ? `Waiting for your approval · sent by ${a.requestedBy || "the orders team"} ${at(a.requestedAt)}` : `Waiting for ${a.ownerName}'s approval · sent ${at(a.requestedAt)}`;
      body = stop ? `Something changed since it was sent: ${stop}`
        : a.isOwner ? "Check the PO below. Approving locks the plan and emails the PO to the factory; they accept by replying \"Accepted\"."
        : "Once approved, the PO is emailed to the factory straight away, and followed up every 2 hours until they accept.";
    } else if (a.note) {
      tone = "warn"; title = `${a.isOwner ? "You" : a.ownerName} sent this PO back${a.noteAt ? ` ${at(a.noteAt)}` : ""}`;
      body = `“${a.note}” ${stop ?? "Fix it, then send it for approval again."}`;
    } else {
      title = "Not sent for approval yet";
      body = stop ?? (a.isOwner ? "Ready. Approving locks the plan and emails the PO to the factory." : `Ready. Send it to ${a.ownerName} for approval; it is emailed to the factory once approved.`);
    }
  } else if (waitingReply) {
    tone = "warn"; title = `The factory replied ${at(m.replyAt!)}`; body = `“${m.replyText ?? ""}” Follow-ups are paused. Answer them, then send the PO again or mark it accepted.`;
  } else if (sending && blocker) {
    // Approved, but the email itself waits for something (a style photo): say what, not "within the hour".
    tone = "warn"; title = "Can't be emailed yet"; body = blocker;
  } else if (stall) {
    // The scheduled emailing has stopped: never promise "within the hour" or "every 2 hours" when nothing goes out.
    tone = "warn";
    const meanwhile = `Send ${link ? "the PO link" : "the PO"} to the factory on WhatsApp meanwhile${approval.isOwner ? "." : `, and tell ${approval.ownerName} the PO emails have stopped.`}`;
    title = stall.kind === "queued" ? `Not emailed yet · approved ${at(stall.since)}` : `No follow-up since ${at(stall.since)}`;
    body = stall.kind === "queued" ? `The PO email hasn't gone out. ${meanwhile}` : `The factory hasn't accepted yet and the follow-up emails have stopped. ${meanwhile}`;
  } else if (sending) {
    title = m.mailedAt ? "Sending again within the hour" : "Queued: goes out within the hour";
    body = `To ${m.to}${m.cc ? `, CC ${m.cc}` : ""}.${testTo ? ` Test mode: it goes to ${testTo} instead.` : ""}`;
  } else if (m.mailedAt) {
    tone = "warn"; title = `Waiting for the factory to accept · sent ${at(m.mailedAt)}`;
    body = `${m.followUps ? `${m.followUps} follow-up${m.followUps > 1 ? "s" : ""} sent, last ${at(m.lastMailedAt!)}. ` : ""}Next follow-up about 2 hours after the last email (9 am to 9 pm, Mon to Sat).`;
  } else {
    title = "Not sent yet"; body = blocker ? "Add the missing style photos below, then email it." : "Email it to the factory. They accept by replying \"Accepted\"; we follow up every 2 hours until they do.";
  }

  return (
    <section className={`panel po-send no-print ${tone}`} aria-label="Factory acceptance">
      <div className="row">
        <div className="grow min-w-0">
          <b>{title}</b>
          {body && <p>{body}</p>}
        </div>
        <div className="row">
          {stall && waText && <a className="btn sm primary" href={waText} target="_blank" rel="noreferrer">Send on WhatsApp</a>}
          {link && <button type="button" className="btn sm" onClick={copy}>Copy PO link</button>}
          {link && <a className="btn sm" href={link} target="_blank" rel="noreferrer">Open as factory</a>}
        </div>
      </div>
      {!released && (
        <div className="row mt-3">
          {approval.isOwner ? (
            <button type="button" className="btn primary" disabled={pending || !!(approval.releaseBlocker ?? approval.sendBlocker)}
              onClick={() => act(() => releaseFactoryPo(orderId, factoryId), testTo ? `Approved. The PO goes to the test inbox ${testTo} within the hour` : "Approved. The PO is emailed to the factory within the hour")}>
              {pending ? "Approving…" : "Approve and send PO"}
            </button>
          ) : !approval.requestedAt && (
            <button type="button" className="btn primary" disabled={pending || !!(approval.releaseBlocker ?? approval.sendBlocker)}
              onClick={() => act(() => requestPoLock(orderId, factoryId), `Sent to ${approval.ownerName} for approval`)}>
              {pending ? "Sending…" : approval.note ? "Send for approval again" : "Send PO for approval"}
            </button>
          )}
          {approval.isOwner && approval.requestedAt && back === null && (
            <button type="button" className="btn" disabled={pending} onClick={() => setBack("")}>Send back</button>
          )}
          <a className="btn" href={`/orders/${orderId}`}>Open the plan</a>
        </div>
      )}
      {back !== null && (
        <div className="row mt-3">
          <input className="inp grow" value={back} maxLength={300} autoFocus aria-label="What to change" onChange={(e) => setBack(e.target.value)}
            placeholder="What to change, like: rate is high, check with the factory" />
          <button type="button" className="btn danger" disabled={pending || !back.trim()}
            onClick={() => act(() => sendBackPoLock(orderId, factoryId, back), "Sent back to the team")}>{pending ? "Sending…" : "Send back"}</button>
          <button type="button" className="btn" onClick={() => setBack(null)}>Cancel</button>
        </div>
      )}
      {released && !m.acceptedAt && (
        <div className="row mt-3">
          {/* While the emailing is stopped, another "Email PO" would only queue behind the ones already waiting. */}
          {!form && !stall && <button type="button" className="btn primary" disabled={!!blocker || pending} title={blocker ?? undefined}
            onClick={() => setForm(true)}>{m.mailedAt ? "Send the PO again" : "Email PO to factory"}</button>}
          {!marking && <button type="button" className="btn" disabled={pending} onClick={() => setMarking(true)}>Mark accepted</button>}
        </div>
      )}
      {form && (
        <div className="fgrid mt-3">
          <label className="field"><span>Factory email</span><input id="po-mail-to" className="inp" type="email" inputMode="email" value={to} autoFocus
            aria-invalid={mailBad?.field === "to" || undefined} onChange={(e) => { setTo(e.target.value); if (mailBad?.field === "to") setMailBad(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); send(); } }} />
            {mailBad?.field === "to" && <small className="text-bad" role="alert">{mailBad.msg}</small>}</label>
          <label className="field"><span>CC</span><input id="po-mail-cc" className="inp" inputMode="email" value={cc} placeholder="Comma between addresses"
            aria-invalid={mailBad?.field === "cc" || undefined} onChange={(e) => { setCc(e.target.value); if (mailBad?.field === "cc") setMailBad(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); send(); } }} />
            {mailBad?.field === "cc" && <small className="text-bad" role="alert">{mailBad.msg}</small>}</label>
          <div className="row sm:col-span-2">
            <button type="button" className="btn primary" disabled={pending || !to.trim()} onClick={send}>{pending ? "Queuing…" : "Send"}</button>
            <button type="button" className="btn" onClick={() => { setForm(false); setMailBad(null); setTo(m.to ?? factoryEmail); setCc(m.cc ?? defaultCc); }}>Cancel</button>
            <small className="muted">From dheerajkhatri@sourcingo.in. No signature needed: the factory replies &quot;Accepted&quot;.</small>
          </div>
        </div>
      )}
      {marking && (
        <div className="row mt-3">
          <input className="inp grow" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="How they accepted, like: Ramesh said yes on WhatsApp" autoFocus />
          <button type="button" className="btn primary" disabled={pending} onClick={accept}>{pending ? "Saving…" : "Mark accepted"}</button>
          <button type="button" className="btn" onClick={() => setMarking(false)}>Cancel</button>
        </div>
      )}
      {error && <ErrorFix error={error} orderId={orderId} factoryId={factoryId} className="mt-2 text-[13px] font-semibold text-bad" />}
    </section>
  );
}

// A missing style photo, added right on the PO: the factory works from the picture.
export function PoPhotoSlot({ orderId, companyId, lineId, style }: { orderId: string; companyId: string; lineId: string; style: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <label className={`fpo-addphoto no-print ${busy ? "pointer-events-none opacity-60" : ""}`}>
      <b>{busy ? "Uploading…" : "+ Add photo"}</b>
      <small>{error || "Needed to send"}</small>
      <input type="file" accept="image/*" className="sr-only" aria-label={`Photo for ${style}`} onChange={async (e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        setBusy(true);
        setError("");
        try {
          const [path] = await uploadPhotos(`${companyId}/${orderId}/styles/${lineId}`, [file]);
          const r = await setStylePhoto(orderId, lineId, path);
          if (r.error) setError(r.error);
          else router.refresh();
        } catch (err) {
          setError(caught(err, "The photo didn't upload."));
        } finally {
          setBusy(false);
        }
      }} />
    </label>
  );
}
