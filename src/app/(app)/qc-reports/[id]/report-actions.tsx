"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "@/components/toast";
import { sheetText, type SheetData } from "@/lib/comment-sheet";
import { inspectionFileName, inspectionText, type InspectionData } from "@/lib/inspection";
import { renderInspection } from "@/lib/inspection-pdf";
import { downloadPdf, loadLogo, toJpeg, type CompanyHead, type ReportPhoto } from "@/lib/report-pdf";

// What can be done with a saved report: the PDF as sent, a copy for the buyer without the factory, the WhatsApp text.
export function ReportActions({ kind, refNo, pdfUrl, pdfName, orderId, orderNo, company, inspection, sheet, summary, photos }: {
  kind: "sheet" | "inspection"; refNo: string; pdfUrl: string; pdfName: string; orderId: string; orderNo: string; company: CompanyHead;
  inspection: InspectionData | null; sheet: SheetData | null; summary: string; photos: { url: string; caption: string }[];
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function copy(buyer: boolean) {
    setErr("");
    const text = inspection ? inspectionText(inspection, summary, !buyer) : sheet ? sheetText(sheet, orderNo) : "";
    try { await navigator.clipboard.writeText(text); toast("Copied. Paste it into WhatsApp.", "ok"); }
    catch { setErr("Couldn't copy here. Download the PDF and send that instead."); }
  }

  async function buyerCopy() {
    if (!inspection) return;
    setErr(""); setBusy(true);
    try {
      const [logo, pics] = await Promise.all([
        loadLogo(),
        Promise.all(photos.map(async (p): Promise<ReportPhoto | null> => {
          try { const b = await fetch(p.url).then((x) => (x.ok ? x.blob() : Promise.reject())); return { jpeg: await toJpeg(b), caption: p.caption }; }
          catch { return null; }
        })),
      ]);
      const bytes = await renderInspection(inspection, summary, company, logo, pics.filter((p): p is ReportPhoto => !!p), true);
      downloadPdf(bytes, inspectionFileName(refNo, inspection.style, true));
    } catch {
      setErr("Couldn't make the buyer's copy. Try again in a moment.");
    } finally { setBusy(false); }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="qr-acts">
        {pdfUrl
          ? <a className="btn primary" href={pdfUrl} download={pdfName}>Download PDF</a>
          : <span className="muted text-[13px]">The PDF of this report isn&apos;t stored.</span>}
        {kind === "inspection" && <button type="button" className="btn" disabled={busy} onClick={buyerCopy}>{busy ? "Making the buyer's copy…" : "Buyer's copy (PDF)"}</button>}
        <button type="button" className="btn" onClick={() => copy(false)}>Copy for WhatsApp</button>
        {kind === "inspection" && <button type="button" className="btn" onClick={() => copy(true)}>Copy for the buyer</button>}
        <Link className="btn ghost" href={`/orders/${orderId}#qc`}>Open the order</Link>
      </div>
      {err && <p className="errbox m-0">{err}</p>}
      {kind === "inspection" && <p className="muted m-0 text-[12.5px]">The buyer&apos;s copy leaves out the factory&apos;s name, its representative and the fabric figures.</p>}
    </div>
  );
}
