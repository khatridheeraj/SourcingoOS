"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { PhotoPicker, type Picked } from "@/components/photo-picker";
import { toast } from "@/components/toast";
import { caught } from "@/lib/errors";
import { addDays, dm } from "@/lib/quick";
import { uploadPhotos, uploadReports } from "@/lib/photos";
import { FALLBACK_CORRECTION, isDeviation, NEXT_STEP, SHEET_STAGES, sheetFileName, sheetNotes, sheetProblem, sheetRows, sheetSummary, sheetText, stageOf, VERDICTS, type SheetData, type SheetRow, type SheetVerdict } from "@/lib/comment-sheet";
import { downloadPdf, loadLogo, toJpeg, type CompanyHead } from "@/lib/report-pdf";
import { reserveReportRef, saveQcReport } from "../../../qc-reports/actions";
import type { ReportStyle } from "../../../qc-reports/data";
import type { QcFile } from "../../actions";

// What the inspector typed stays on this phone until the sheet is saved, so a call or a lost signal loses nothing.
// One draft per style, so opening another style never brings back this one's notes.
const draftKey = (orderId: string, lineId: string) => `sourcingo:sheet-draft:${orderId}:${lineId}`;

export function CommentSheetForm({ orderId, orderNo, companyId, company, buyer, styles, startLine, today, checkedBy }: {
  orderId: string; orderNo: string; companyId: string; company: CompanyHead; buyer: string; styles: ReportStyle[]; startLine: string; today: string; checkedBy: string;
}) {
  const router = useRouter();
  const [lineId, setLineId] = useState(startLine);
  const [stage, setStage] = useState("pp");
  const [size, setSize] = useState("");
  const [on, setOn] = useState(today);
  const [verdict, setVerdict] = useState<SheetVerdict>("not_approved");
  const [notes, setNotes] = useState("");
  const [rows, setRows] = useState<SheetRow[]>([]);
  const [summary, setSummary] = useState("");
  const [nextStep, setNextStep] = useState("");
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const [step, setStep] = useState("");
  const [pending, start] = useTransition();
  const style = styles.find((s) => s.id === lineId);
  const lines = notes.split("\n").map((s) => s.trim()).filter(Boolean);

  // Bring back an unsaved draft for this order, then keep it as it changes.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    try {
      const d = JSON.parse(localStorage.getItem(draftKey(orderId, startLine)) ?? "null");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reading this phone's saved draft once, after the page is up
      if (d && typeof d.notes === "string") { setNotes(d.notes); if (Array.isArray(d.rows)) setRows(d.rows); if (d.summary) setSummary(d.summary); if (d.lineId && styles.some((s) => s.id === d.lineId)) setLineId(d.lineId); if (d.stage) setStage(d.stage); if (d.size) setSize(d.size); if (d.verdict) setVerdict(d.verdict); if (d.nextStep) setNextStep(d.nextStep); }
    } catch { /* no saved draft */ }
    setRestored(true);
  }, [orderId, startLine, styles]);
  useEffect(() => {
    if (!restored) return;
    try {
      if (!notes.trim() && !rows.length) localStorage.removeItem(draftKey(orderId, startLine));
      else localStorage.setItem(draftKey(orderId, startLine), JSON.stringify({ notes, rows, summary, lineId, stage, size, verdict, nextStep }));
    } catch { /* storage full or off: the draft just isn't kept */ }
  }, [restored, orderId, startLine, notes, rows, summary, lineId, stage, size, verdict, nextStep]);

  const data: SheetData = {
    refNo: "", date: on, buyer, style: style ? `${style.style}${style.colour ? ` · ${style.colour}` : ""}` : "", factory: style?.factory ?? "", stage, size,
    checkedBy, verdict, summary, nextStep: nextStep || NEXT_STEP[verdict], rows,
  };

  function format(verbatim: boolean) {
    setErr("");
    if (!lines.length) return setErr("Type at least one comment first.");
    const r = sheetRows(notes, verbatim);
    setRows(r);
    setSummary(sheetSummary(r, verdict));
    if (!nextStep) setNextStep(NEXT_STEP[verdict]);
  }
  function pickVerdict(v: SheetVerdict) {
    setVerdict(v);
    if (rows.length) setSummary(sheetSummary(rows, v));
    if (!nextStep || Object.values(NEXT_STEP).includes(nextStep)) setNextStep(NEXT_STEP[v]);
  }
  const edit = (i: number, k: keyof SheetRow, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const drop = (i: number) => setRows(rows.filter((_, j) => j !== i));
  const todo = rows.filter((r) => r.correction === FALLBACK_CORRECTION).length;

  async function copyText() {
    try { await navigator.clipboard.writeText(sheetText({ ...data, refNo: data.refNo || "(draft)" }, orderNo)); toast("Copied. Paste it into WhatsApp.", "ok"); }
    catch { setErr("Couldn't copy here. Save the sheet and send the PDF instead."); }
  }

  function save() {
    setErr("");
    if (!style) return setErr("Pick the style.");
    const problem = sheetProblem(data);
    if (problem) return setErr(problem);
    // A correction left as the placeholder goes to the factory only if the inspector means it.
    if (todo && !window.confirm(`${todo} ${todo === 1 ? "correction still reads" : "corrections still read"} "${FALLBACK_CORRECTION}". Send it like that?`)) return;
    start(async () => {
      try {
        setStep("Numbering the sheet…");
        const r = await reserveReportRef("sheet");
        if (!r.ref) { setErr(r.error ?? "Couldn't number the sheet."); return; }
        const d: SheetData = { ...data, refNo: r.ref };
        setStep("Making the PDF…");
        const logo = await loadLogo();
        const pics = [];
        for (const p of photos) pics.push({ jpeg: await toJpeg(p.file), caption: captions[p.url] ?? "" });
        const { renderCommentSheet } = await import("@/lib/comment-sheet-pdf");
        const bytes = await renderCommentSheet(d, orderNo, company, logo, pics);
        const name = sheetFileName(d.refNo, style.style);
        setStep("Saving to the order…");
        const qcId = crypto.randomUUID();
        const folder = `${companyId}/${orderId}/qc/${qcId}`;
        const docs = await uploadReports(folder, [new File([bytes as BlobPart], name, { type: "application/pdf" })]);
        const paths = photos.length ? await uploadPhotos(folder, photos.map((p) => p.file)) : [];
        const files: QcFile[] = [...docs.map((x) => ({ path: x.path, kind: "report" as const, file_name: x.file_name })), ...paths.map((path) => ({ path, kind: "photo" as const, file_name: "" }))];
        const v = VERDICTS.find((x) => x.key === d.verdict)!;
        const res = await saveQcReport(orderId, qcId,
          { line_id: style.id, kind: stageOf(d.stage)!.qc, checked_on: d.date, result: v.result, pieces_checked: "", defects: "", notes: sheetNotes(d) }, files,
          { kind: "sheet", ref_no: d.refNo, verdict: d.verdict, summary: d.summary,
            body: { stage: d.stage, size: d.size, next_step: d.nextStep, rows: d.rows, photos: paths.map((path, i) => ({ path, caption: captions[photos[i].url] ?? "" })) } });
        if (res.error) { setErr(res.error); return; }
        downloadPdf(bytes, name);
        try { localStorage.removeItem(draftKey(orderId, startLine)); } catch { /* nothing kept */ }
        toast(`${d.refNo} saved on ${style.style} and downloaded.`, "ok");
        router.push(res.id ? `/qc-reports/${res.id}` : `/orders/${orderId}#qc`);
        router.refresh();
      } catch (e) {
        setErr(caught(e, "Couldn't save the sheet. Check the connection and try again."));
      } finally {
        setStep("");
      }
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <section className="card" aria-labelledby="cs-1">
        <header className="card-h"><div><h2 id="cs-1">1 · Sample</h2></div></header>
        <div className="flex flex-col gap-4 p-4">
          <div>
            <p className="qs-label">Style</p>
            <div className="qs-chips qc-chips mt-3" role="radiogroup" aria-label="Style">
              {styles.map((s) => <button key={s.id} type="button" role="radio" aria-checked={s.id === lineId} onClick={() => setLineId(s.id)}>{s.style}{s.colour && <small>{s.colour}</small>}</button>)}
            </div>
            {style && <p className="muted mt-2 text-[12.5px]">Factory: {style.factory || "not assigned yet"}</p>}
          </div>
          <div>
            <p className="qs-label">Sample stage</p>
            <div className="qs-chips qc-chips mt-3" role="radiogroup" aria-label="Sample stage">
              {SHEET_STAGES.map((s) => <button key={s.key} type="button" role="radio" aria-checked={s.key === stage} onClick={() => setStage(s.key)}>{s.label}</button>)}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="field"><span>Size</span><input className="inp" value={size} maxLength={40} onChange={(e) => setSize(e.target.value)} placeholder="e.g. M" /></label>
            <label className="field"><span>Checked on</span>
              <select className="inp" value={[today, addDays(today, -1), addDays(today, -2)].includes(on) ? on : "other"} onChange={(e) => e.target.value !== "other" && setOn(e.target.value)}>
                <option value={today}>Today</option><option value={addDays(today, -1)}>Yesterday</option><option value={addDays(today, -2)}>{dm(addDays(today, -2))}</option>
                {![today, addDays(today, -1), addDays(today, -2)].includes(on) && <option value="other">{dm(on)}</option>}
              </select>
            </label>
          </div>
          <div>
            <p className="qs-label">Result</p>
            <div className="qs-chips qc-chips mt-3" role="radiogroup" aria-label="Result">
              {VERDICTS.map((v) => <button key={v.key} type="button" role="radio" aria-checked={v.key === verdict} onClick={() => pickVerdict(v.key)}>{v.label}</button>)}
            </div>
          </div>
        </div>
      </section>

      <section className="card" aria-labelledby="cs-2">
        <header className="card-h"><div><h2 id="cs-2">2 · Comments</h2><p>One point per line, in your own words.</p></div></header>
        <div className="flex flex-col gap-3 p-4">
          <textarea className="inp" rows={6} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={pending}
            placeholder={"sleeve 2 inch short\nhem fold showing from outside\nwash care label missing\nno fusing should be applied on collar band"} />
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn primary" disabled={pending} onClick={() => format(false)}>Format comments</button>
            <button type="button" className="btn" disabled={pending} onClick={() => format(true)}>Add as typed</button>
          </div>
          <p className="muted text-[12.5px]">A correction is never guessed. Where your line doesn&apos;t say what to do, it reads &ldquo;{FALLBACK_CORRECTION}&rdquo; — edit that cell to be specific.</p>
        </div>
      </section>

      {rows.length > 0 && (
        <section className="card" aria-labelledby="cs-3">
          <header className="card-h"><div><h2 id="cs-3">3 · Check the sheet</h2><p>{rows.length} {rows.length === 1 ? "point" : "points"}{todo ? ` · ${todo} ${todo === 1 ? "correction" : "corrections"} to fill in` : ""}</p></div></header>
          <div className="flex flex-col gap-3 p-4">
            <div className="row">
              <span className={`chip ${VERDICTS.find((v) => v.key === verdict)!.cls}`}>{VERDICTS.find((v) => v.key === verdict)!.badge}</span>
            </div>
            <label className="field"><span>Summary (one line)</span><input className="inp" value={summary} maxLength={400} onChange={(e) => setSummary(e.target.value)} /></label>
            <ol className="flex flex-col gap-3 p-0">
              {rows.map((r, i) => (
                <li key={i} className="rounded-xl border border-line p-3">
                  <div className="row mb-2"><b className="num">{i + 1}</b>
                    <input className="inp grow" aria-label={`Area ${i + 1}`} value={r.area} maxLength={300} onChange={(e) => edit(i, "area", e.target.value)} placeholder="Area" />
                    <button type="button" className="btn sm" aria-label={`Remove point ${i + 1}`} onClick={() => drop(i)}>✕</button>
                  </div>
                  <label className="field mb-2"><span>Observation</span>
                    <textarea className="inp" rows={2} value={r.observation} maxLength={300} style={isDeviation(r.observation) ? { color: "var(--bad)" } : undefined} onChange={(e) => edit(i, "observation", e.target.value)} /></label>
                  <label className="field"><span>Correction required{r.correction === FALLBACK_CORRECTION && <i> · fill in</i>}</span>
                    <textarea className="inp" rows={2} value={r.correction} maxLength={300} aria-invalid={r.correction === FALLBACK_CORRECTION || undefined} onChange={(e) => edit(i, "correction", e.target.value)} /></label>
                </li>
              ))}
            </ol>
            <label className="field"><span>Next step</span><textarea className="inp" rows={2} value={nextStep || NEXT_STEP[verdict]} maxLength={400} onChange={(e) => setNextStep(e.target.value)} /></label>
            <div>
              <PhotoPicker files={photos} onChange={setPhotos} disabled={pending} label="Photos (go on the sheet and the order)" />
              {photos.map((p, i) => (
                <input key={p.url} className="inp mt-2" value={captions[p.url] ?? ""} maxLength={120} placeholder={`Caption for photo ${i + 1}, e.g. Collar band — fusing`} aria-label={`Caption for photo ${i + 1}`}
                  onChange={(e) => setCaptions({ ...captions, [p.url]: e.target.value })} />
              ))}
            </div>
            {err && <p className="errbox" role="alert">{err}</p>}
            <div className="flex flex-col gap-2 sm:flex-row">
              <button type="button" className="btn primary" disabled={pending} onClick={save}>{pending ? step || "Saving…" : "Save sheet & download PDF"}</button>
              <button type="button" className="btn" disabled={pending} onClick={copyText}>Copy as text</button>
            </div>
            <p className="muted text-[12px]">Saving records a {SHEET_STAGES.find((s) => s.key === stage)?.label.toLowerCase()} QC {VERDICTS.find((v) => v.key === verdict)!.result} on {style?.style ?? "the style"}, with the PDF and photos on the order&apos;s QC tab.</p>
          </div>
        </section>
      )}
      {!rows.length && err && <p className="errbox" role="alert">{err}</p>}
    </div>
  );
}
