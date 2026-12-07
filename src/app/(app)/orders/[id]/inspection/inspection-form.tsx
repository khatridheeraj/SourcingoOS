"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { PhotoPicker, type Picked } from "@/components/photo-picker";
import { toast } from "@/components/toast";
import "@/components/qc-report.css";
import { caught } from "@/lib/errors";
import { addDays, dm } from "@/lib/quick";
import { uploadPhotos, uploadReports } from "@/lib/photos";
import {
  AQL_DEFAULT, AQL_LEVELS, aqlResult, blankChecklist, CHECKLIST, COMMON_DEFECTS, defectTotals, fabricCheck, INSPECTION_KINDS, INSPECTION_VERDICTS, inspectionFileName,
  inspectionNotes, inspectionProblem, inspectionSummary, inspectionText, intIn, lotOf, measureOut, numIn, suggestedVerdict,
  type AqlLevel, type CheckItem, type CheckStatus, type DefectLine, type InspectionData, type InspectionKind, type InspectionVerdict, type Measurement,
} from "@/lib/inspection";
import { downloadPdf, loadLogo, toJpeg, type CompanyHead } from "@/lib/report-pdf";
import { reserveReportRef, saveQcReport } from "../../../qc-reports/actions";
import type { ReportStyle } from "../../../qc-reports/data";
import type { QcFile } from "../../actions";

// One draft per style and type of check, so opening another style never brings back this one's numbers.
const draftKey = (orderId: string, lineId: string, kind: string) => `sourcingo:inspection-draft:${orderId}:${lineId}:${kind}`;
const num = (n: number | null) => (n == null ? "" : String(n));
type Row = { defect: string; critical: string; major: string; minor: string };
const toLine = (r: Row): DefectLine => ({ defect: r.defect, critical: intIn(r.critical) || 0, major: intIn(r.major) || 0, minor: intIn(r.minor) || 0 });
const STATUS: { key: CheckStatus; label: string }[] = [{ key: "ok", label: "OK" }, { key: "not_ok", label: "Not OK" }, { key: "na", label: "N.A." }];

export function InspectionForm({ orderId, orderNo, poNo, companyId, company, buyer, styles, startLine, startKind, today, inspector }: {
  orderId: string; orderNo: string; poNo: string; companyId: string; company: CompanyHead; buyer: string; styles: ReportStyle[];
  startLine: string; startKind: InspectionKind; today: string; inspector: string;
}) {
  const router = useRouter();
  const [lineId, setLineId] = useState(startLine);
  const style = styles.find((s) => s.id === lineId);
  const [kind, setKind] = useState<InspectionKind>(startKind);
  const [on, setOn] = useState(today);
  const [colour, setColour] = useState(style?.colour ?? "");
  const [poQty, setPoQty] = useState(num(style?.qty ?? null));
  const [fabricIssued, setFabricIssued] = useState("");
  const [fabricAvg, setFabricAvg] = useState("");
  const [cutQty, setCutQty] = useState(num(style?.cut ?? null));
  const [packedQty, setPackedQty] = useState(num(style?.packed ?? null));
  const [inspectedQty, setInspectedQty] = useState("");
  const [aql, setAql] = useState<{ major: AqlLevel; minor: AqlLevel }>(AQL_DEFAULT);
  const [rows, setRows] = useState<Row[]>([{ defect: "", critical: "", major: "", minor: "" }]);
  const [checklist, setChecklist] = useState<CheckItem[]>(blankChecklist());
  const [measures, setMeasures] = useState<{ point: string; spec: string; tol: string; readings: string }[]>([]);
  const [comments, setComments] = useState("");
  const [verdict, setVerdict] = useState<InspectionVerdict | "">("");
  const [factoryRep, setFactoryRep] = useState("");
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const [step, setStep] = useState("");
  const [pending, start] = useTransition();

  // A different style brings its own colour and quantities.
  function pickStyle(id: string) {
    const s = styles.find((x) => x.id === id);
    setLineId(id);
    if (s) { setColour(s.colour); setPoQty(num(s.qty)); setCutQty(num(s.cut)); setPackedQty(num(s.packed)); }
  }

  // An unsaved draft stays on this phone until the report is saved. It is kept only once something is typed,
  // under the style and type this report was opened for.
  const key = draftKey(orderId, startLine, startKind);
  const [restored, setRestored] = useState(false);
  const [blank, setBlank] = useState("");
  const [wasDraft, setWasDraft] = useState(false);
  useEffect(() => {
    try {
      const d = JSON.parse(localStorage.getItem(key) ?? "null");
      if (d && d.v === 1) {
        /* eslint-disable react-hooks/set-state-in-effect -- reading this phone's saved draft once, after the page is up */
        if (styles.some((s) => s.id === d.lineId)) setLineId(d.lineId);
        setKind(d.kind); setColour(d.colour); setPoQty(d.poQty); setFabricIssued(d.fabricIssued); setFabricAvg(d.fabricAvg); setCutQty(d.cutQty);
        setPackedQty(d.packedQty); setInspectedQty(d.inspectedQty); setAql(d.aql); setRows(d.rows); setChecklist(d.checklist); setMeasures(d.measures);
        setComments(d.comments); setVerdict(d.verdict); setFactoryRep(d.factoryRep);
        setWasDraft(true);
        /* eslint-enable react-hooks/set-state-in-effect */
      }
    } catch { /* no saved draft */ }
    setRestored(true);
  }, [key, styles]);
  const draft = { v: 1, lineId, kind, colour, poQty, fabricIssued, fabricAvg, cutQty, packedQty, inspectedQty, aql, rows, checklist, measures, comments, verdict, factoryRep };
  const draftJson = JSON.stringify(draft);
  useEffect(() => {
    if (!restored) return;
    // The form as it opened is not a draft: remember it, and keep only what differs from it.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first render after the draft check
    if (!blank) { setBlank(draftJson); if (!wasDraft) return; }
    try { if (draftJson === blank && !wasDraft) localStorage.removeItem(key); else localStorage.setItem(key, draftJson); } catch { /* storage off: no draft kept */ }
  }, [restored, key, draftJson, blank, wasDraft]);
  function startAgain() {
    try { localStorage.removeItem(key); } catch { /* nothing kept */ }
    window.location.reload();
  }

  const defects = rows.filter((r) => r.defect.trim() || intIn(r.critical) || intIn(r.major) || intIn(r.minor)).map(toLine);
  const measurements: Measurement[] = measures.map((m) => ({ point: m.point, spec: m.spec, tol: m.tol, readings: m.readings.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 8) }));
  const data: InspectionData = {
    refNo: "", date: on, kind, factory: style?.factory ?? "", buyer, orderNo, poNo, style: style?.style ?? "", colour,
    poQty, fabricIssued, fabricAvg, cutQty, packedQty, inspectedQty, aql, defects, checklist, measurements, comments, verdict: verdict || "pass", inspector, factoryRep,
  };
  const totals = defectTotals(defects);
  const inspectedN = intIn(inspectedQty);
  const plan = aqlResult(lotOf({ packedQty, poQty }), inspectedN == null || Number.isNaN(inspectedN) ? null : inspectedN, defects, aql);
  // Only once pieces are counted: before that there is nothing to judge.
  const hint = inspectedN ? suggestedVerdict(data) : null;
  const fab = fabricCheck(numIn(fabricIssued) || null, numIn(fabricAvg) || null, intIn(poQty) || null);
  const summary = inspectionSummary(data);

  const setRow = (i: number, k: keyof Row, v: string) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const setCheck = (i: number, patch: Partial<CheckItem>) => setChecklist(checklist.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const setMeasure = (i: number, k: "point" | "spec" | "tol" | "readings", v: string) => setMeasures(measures.map((m, j) => (j === i ? { ...m, [k]: v } : m)));

  async function copyText() {
    try { await navigator.clipboard.writeText(inspectionText({ ...data, refNo: "(draft)" }, summary)); toast("Copied. Paste it into WhatsApp.", "ok"); }
    catch { setErr("Couldn't copy here. Save the report and send the PDF instead."); }
  }

  function save() {
    setErr("");
    if (!style) return setErr("Pick the style.");
    if (!verdict) return setErr("Pick the result: Pass, Re-check or Fail.");
    const problem = inspectionProblem(data);
    if (problem) return setErr(problem);
    if (hint && hint.verdict !== verdict && verdict === "pass" && !comments.trim())
      return setErr(`AQL and the checklist point to ${hint.verdict === "fail" ? "Fail" : "Re-check"}: ${hint.why} To pass it anyway, say why in the comments.`);
    start(async () => {
      try {
        setStep("Numbering the report…");
        const r = await reserveReportRef("inspection");
        if (!r.ref) { setErr(r.error ?? "Couldn't number the report."); return; }
        const d: InspectionData = { ...data, refNo: r.ref, verdict: verdict as InspectionVerdict };
        const sum = inspectionSummary(d);
        setStep("Making the PDF…");
        const logo = await loadLogo();
        const pics = [];
        for (const p of photos) pics.push({ jpeg: await toJpeg(p.file), caption: captions[p.url] ?? "" });
        const { renderInspection } = await import("@/lib/inspection-pdf");
        const bytes = await renderInspection(d, sum, company, logo, pics);
        const name = inspectionFileName(d.refNo, style.style);
        setStep("Saving to the order…");
        const qcId = crypto.randomUUID();
        const folder = `${companyId}/${orderId}/qc/${qcId}`;
        const docs = await uploadReports(folder, [new File([bytes as BlobPart], name, { type: "application/pdf" })]);
        const paths = photos.length ? await uploadPhotos(folder, photos.map((p) => p.file)) : [];
        const files: QcFile[] = [...docs.map((x) => ({ path: x.path, kind: "report" as const, file_name: x.file_name })), ...paths.map((path) => ({ path, kind: "photo" as const, file_name: "" }))];
        const v = INSPECTION_VERDICTS.find((x) => x.key === d.verdict)!;
        const total = totals.critical + totals.major + totals.minor;
        const res = await saveQcReport(orderId, qcId,
          { line_id: style.id, kind: d.kind, checked_on: d.date, result: v.result, pieces_checked: String(intIn(d.inspectedQty)), defects: String(total), notes: inspectionNotes(d, sum) }, files,
          { kind: "inspection", ref_no: d.refNo, verdict: d.verdict, summary: sum, body: {
            colour: d.colour, po_qty: d.poQty, fabric_issued: d.fabricIssued, fabric_avg: d.fabricAvg, cut_qty: d.cutQty, packed_qty: d.packedQty, inspected_qty: d.inspectedQty,
            aql: { major: d.aql.major, minor: d.aql.minor, lot: lotOf(d) ?? "" }, defects: d.defects, checklist: d.checklist, measurements: d.measurements.filter((m) => m.point.trim()),
            comments: d.comments, factory_rep: d.factoryRep, photos: paths.map((path, i) => ({ path, caption: captions[photos[i].url] ?? "" })),
          } });
        if (res.error) { setErr(res.error); return; }
        downloadPdf(bytes, name);
        try { localStorage.removeItem(key); } catch { /* nothing kept */ }
        toast(`${d.refNo} saved on ${style.style} and downloaded.`, "ok");
        router.push(res.id ? `/qc-reports/${res.id}` : `/orders/${orderId}#qc`);
        router.refresh();
      } catch (e) {
        setErr(caught(e, "Couldn't save the report. Check the connection and try again."));
      } finally {
        setStep("");
      }
    });
  }

  const box = (label: string, value: string, set: (v: string) => void, o: { hint?: string; req?: boolean; dec?: boolean } = {}) => (
    <label className="field"><span>{label}{o.req && <i> · needed</i>}</span>
      <input className="inp num" inputMode={o.dec ? "decimal" : "numeric"} value={value} onChange={(e) => set(e.target.value)} placeholder={o.hint} disabled={pending} />
    </label>
  );

  return (
    <div className="flex flex-col gap-4">
      {wasDraft && (
        <p className="warnbox flex flex-wrap items-center justify-between gap-2" role="status">
          <span>Your unsaved report for this style is back, as you left it on this phone.</span>
          <button type="button" className="btn sm" onClick={startAgain} disabled={pending}>Start again</button>
        </p>
      )}
      <section className="card" aria-labelledby="ir-1">
        <header className="card-h"><div><h2 id="ir-1">1 · Inspection</h2></div></header>
        <div className="flex flex-col gap-4 p-4">
          <div>
            <p className="qs-label">Style</p>
            <div className="qs-chips qc-chips mt-3" role="radiogroup" aria-label="Style">
              {styles.map((s) => <button key={s.id} type="button" role="radio" aria-checked={s.id === lineId} onClick={() => pickStyle(s.id)}>{s.style}{s.colour && <small>{s.colour}</small>}</button>)}
            </div>
            {style && <p className="muted mt-2 text-[12.5px]">Factory: {style.factory || "not assigned yet"} · PO {poNo || orderNo}</p>}
          </div>
          <div>
            <p className="qs-label">Type</p>
            <div className="qs-chips qc-chips mt-3" role="radiogroup" aria-label="Type of inspection">
              {INSPECTION_KINDS.map((k) => <button key={k.key} type="button" role="radio" aria-checked={k.key === kind} onClick={() => setKind(k.key)}>{k.label}</button>)}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="field"><span>Colour</span><input className="inp" value={colour} maxLength={60} onChange={(e) => setColour(e.target.value)} disabled={pending} /></label>
            <label className="field"><span>Inspected on</span>
              <select className="inp" value={[today, addDays(today, -1), addDays(today, -2)].includes(on) ? on : "other"} onChange={(e) => e.target.value !== "other" && setOn(e.target.value)}>
                <option value={today}>Today</option><option value={addDays(today, -1)}>Yesterday</option><option value={addDays(today, -2)}>{dm(addDays(today, -2))}</option>
              </select>
            </label>
          </div>
        </div>
      </section>

      <section className="card" aria-labelledby="ir-2">
        <header className="card-h"><div><h2 id="ir-2">2 · Quantities</h2><p>Filled from the order and the factory&apos;s latest piece count. Change any that differ on the floor.</p></div></header>
        <div className="flex flex-col gap-3 p-4">
          <div className="qr-grid">
            {box("PO quantity", poQty, setPoQty)}
            {box("Cutting quantity", cutQty, setCutQty)}
            {box("Fabric issued (m)", fabricIssued, setFabricIssued, { dec: true, hint: "e.g. 4,200" })}
            {box("Fabric avg. (m/pc)", fabricAvg, setFabricAvg, { dec: true, hint: "e.g. 1.35" })}
            {box("Quantity packed", packedQty, setPackedQty)}
            {box("Quantity inspected", inspectedQty, setInspectedQty, { req: true, hint: plan ? `AQL: ${plan.sample}` : "" })}
          </div>
          {fab && <p className={`text-[13px] ${fab.short ? "text-bad" : "muted"}`}>{fab.text}</p>}
          <div className="qr-aql">
            <div className="row">
              <b className="text-[13px]">AQL</b>
              <label className="row text-[13px]">Major
                <select className="inp qr-sel" value={aql.major} onChange={(e) => setAql({ ...aql, major: e.target.value as AqlLevel })}>{AQL_LEVELS.map((l) => <option key={l}>{l}</option>)}</select></label>
              <label className="row text-[13px]">Minor
                <select className="inp qr-sel" value={aql.minor} onChange={(e) => setAql({ ...aql, minor: e.target.value as AqlLevel })}>{AQL_LEVELS.map((l) => <option key={l}>{l}</option>)}</select></label>
            </div>
            {plan ? (
              <p className="text-[13px]">
                Lot {plan.lot.toLocaleString("en-IN")} pcs: inspect <b className="num">{plan.sample}</b>. Accept up to {plan.major.accept} major and {plan.minor.accept} minor; no critical.
                {plan.short && <span className="text-bad"> Only {inspectedN} inspected so far.</span>}
              </p>
            ) : <p className="muted text-[13px]">Enter the packed or PO quantity to see how many pieces to inspect.</p>}
          </div>
        </div>
      </section>

      <section className="card" aria-labelledby="ir-3">
        <header className="card-h"><div><h2 id="ir-3">3 · Defects</h2><p>Pieces with each defect, by how serious it is. Count a piece once, under its worst defect.</p></div></header>
        <div className="flex flex-col gap-2 p-4">
          <datalist id="qr-defects">{COMMON_DEFECTS.map((d) => <option key={d} value={d} />)}</datalist>
          <div className="qr-drow qr-dhead" aria-hidden><span>Defect</span><span>Critical</span><span>Major</span><span>Minor</span><span /></div>
          {rows.map((r, i) => (
            <div key={i} className="qr-drow">
              <input className="inp" list="qr-defects" value={r.defect} maxLength={80} placeholder="e.g. Stain" aria-label={`Defect ${i + 1}`} onChange={(e) => setRow(i, "defect", e.target.value)} disabled={pending} />
              {(["critical", "major", "minor"] as const).map((k) => (
                <input key={k} className={`inp num ${k === "critical" && intIn(r.critical) ? "text-bad" : ""}`} inputMode="numeric" value={r[k]} placeholder="0" aria-label={`Defect ${i + 1} ${k}`}
                  onChange={(e) => setRow(i, k, e.target.value)} disabled={pending} />
              ))}
              <button type="button" className="btn sm ghost" aria-label={`Remove defect ${i + 1}`} onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : [{ defect: "", critical: "", major: "", minor: "" }])}>✕</button>
            </div>
          ))}
          <div className="qr-drow qr-total">
            <span>Total</span><b className={`num ${totals.critical ? "text-bad" : ""}`}>{totals.critical}</b><b className="num">{totals.major}</b><b className="num">{totals.minor}</b><span />
          </div>
          <div><button type="button" className="btn sm" disabled={pending || rows.length >= 40} onClick={() => setRows([...rows, { defect: "", critical: "", major: "", minor: "" }])}>Add a defect</button></div>
        </div>
      </section>

      <section className="card" aria-labelledby="ir-4">
        <header className="card-h">
          <div><h2 id="ir-4">4 · Checklist</h2><p>{checklist.filter((c) => c.status).length} of {checklist.length} checked{checklist.some((c) => c.status === "not_ok") ? ` · ${checklist.filter((c) => c.status === "not_ok").length} not OK` : ""}</p></div>
          <button type="button" className="btn sm" disabled={pending} onClick={() => setChecklist(checklist.map((c) => (c.status ? c : { ...c, status: "ok" })))}>Rest OK</button>
        </header>
        <ul className="qr-checks">
          {checklist.map((c, i) => {
            const meta = CHECKLIST.find((x) => x.key === c.key);
            return (
              <li key={c.key}>
                <span className="qr-clabel">{c.label}</span>
                {meta?.value && <input className="inp qr-cval" value={c.value} maxLength={60} placeholder={meta.value} aria-label={`${c.label} reading`} onChange={(e) => setCheck(i, { value: e.target.value })} />}
                <span className="qr-seg" role="radiogroup" aria-label={c.label}>
                  {STATUS.map((s) => (
                    <button key={s.key} type="button" role="radio" aria-checked={c.status === s.key} data-s={s.key}
                      onClick={() => setCheck(i, { status: c.status === s.key ? "" : s.key })}>{s.label}</button>
                  ))}
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="card" aria-labelledby="ir-5">
        <header className="card-h"><div><h2 id="ir-5">5 · Measurements</h2><p>Optional. Readings outside the tolerance turn red on the report.</p></div></header>
        <div className="flex flex-col gap-3 p-4">
          {measures.map((m, i) => {
            const out = measureOut(measurements[i]);
            return (
              <div key={i} className="qr-mrow">
                <input className="inp" value={m.point} maxLength={60} placeholder="Point, e.g. Chest" aria-label={`Measurement ${i + 1} point`} onChange={(e) => setMeasure(i, "point", e.target.value)} />
                <input className="inp num" value={m.spec} placeholder="Spec" aria-label={`Measurement ${i + 1} spec`} onChange={(e) => setMeasure(i, "spec", e.target.value)} />
                <input className="inp num" value={m.tol} placeholder="Tol ±" aria-label={`Measurement ${i + 1} tolerance`} onChange={(e) => setMeasure(i, "tol", e.target.value)} />
                <input className="inp num qr-mread" value={m.readings} placeholder="Readings, e.g. 22, 22 1/2, 21 1/4" aria-label={`Measurement ${i + 1} readings`} onChange={(e) => setMeasure(i, "readings", e.target.value)} />
                <button type="button" className="btn sm ghost" aria-label={`Remove measurement ${i + 1}`} onClick={() => setMeasures(measures.filter((_, j) => j !== i))}>✕</button>
                {out.some(Boolean) && <p className="qr-mout text-bad">{out.filter(Boolean).length} out of tolerance: {measurements[i].readings.filter((_, k) => out[k]).join(", ")}</p>}
              </div>
            );
          })}
          <div><button type="button" className="btn sm" disabled={pending || measures.length >= 30} onClick={() => setMeasures([...measures, { point: "", spec: "", tol: "", readings: "" }])}>Add a measurement</button></div>
        </div>
      </section>

      <section className="card" aria-labelledby="ir-6">
        <header className="card-h"><div><h2 id="ir-6">6 · Result</h2></div></header>
        <div className="flex flex-col gap-4 p-4">
          {hint && (
            <p className={`qr-hint ${hint.verdict}`} role="status">
              <b>{hint.verdict === "pass" ? "Points to Pass." : hint.verdict === "recheck" ? "Points to Re-check." : "Points to Fail."}</b> {hint.why}
            </p>
          )}
          <div className="qs-chips qc-chips" role="radiogroup" aria-label="Result">
            {INSPECTION_VERDICTS.map((v) => <button key={v.key} type="button" role="radio" aria-checked={v.key === verdict} onClick={() => setVerdict(v.key)}>{v.label}<small>{v.hint}</small></button>)}
          </div>
          <label className="field"><span>General comments on the goods</span>
            <textarea className="inp" rows={3} value={comments} maxLength={1500} onChange={(e) => setComments(e.target.value)} disabled={pending}
              placeholder="e.g. Remove all stained pieces before shipment. Re-check trimming on the whole lot." /></label>
          <label className="field"><span>Factory representative</span><input className="inp" value={factoryRep} maxLength={80} onChange={(e) => setFactoryRep(e.target.value)} placeholder="Name of the person who signs for the factory" disabled={pending} /></label>
          <div>
            <PhotoPicker files={photos} onChange={setPhotos} disabled={pending} label="Reference images (go on the report and the order)" />
            {photos.map((p, i) => (
              <input key={p.url} className="inp mt-2" value={captions[p.url] ?? ""} maxLength={120} placeholder={`Caption for photo ${i + 1}, e.g. Stain on front panel`} aria-label={`Caption for photo ${i + 1}`}
                onChange={(e) => setCaptions({ ...captions, [p.url]: e.target.value })} />
            ))}
          </div>
          {verdict && <p className="muted text-[13px]">On the report: {summary}</p>}
          {err && <p className="errbox" role="alert">{err}</p>}
          <div className="flex flex-col gap-2 sm:flex-row">
            <button type="button" className="btn primary" disabled={pending} onClick={save}>{pending ? step || "Saving…" : "Save report & download PDF"}</button>
            <button type="button" className="btn" disabled={pending} onClick={copyText}>Copy as text</button>
          </div>
          <details className="howto">
            <summary>What saving does</summary>
            <p>It numbers the report, makes the PDF, records a {INSPECTION_KINDS.find((k) => k.key === kind)?.label.toLowerCase()} QC check on {style?.style ?? "the style"} with the PDF, photos and defect list, and downloads the PDF to send. A final or re-check sets whether the style can ship. The report is kept under QC reports, where you can download a copy for the buyer without the factory&apos;s name.</p>
          </details>
        </div>
      </section>
    </div>
  );
}
