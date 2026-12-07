"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { PhotoPicker, type Picked } from "@/components/photo-picker";
import { toast } from "@/components/toast";
import { caught } from "@/lib/errors";
import { addDays, dm } from "@/lib/quick";
import { uploadPhotos, uploadReports } from "@/lib/photos";
import {
  actionsFromPoints, blankPoints, OUTCOMES, PLACES, PPM_POINTS, ppmFileName, ppmProblem, ppmText, STATUS,
  type Outcome, type PointStatus, type PpmAction, type PpmData, type PpmPoint, type Who,
} from "@/lib/ppm";
import { downloadPdf, loadLogo, toJpeg, type CompanyHead } from "@/lib/report-pdf";
import { reservePpmRef, savePpm } from "../../../ppm/actions";

export type FormFactory = { id: string; name: string; styles: { id: string; style: string; colour: string; needs: boolean; target: string | null }[] };

// One draft per factory on the order, kept on this phone until the meeting is saved; an untouched form is never one.
const draftKey = (orderId: string, factoryId: string) => `sourcingo:ppm-draft:${orderId}:${factoryId}`;
const hintOf = new Map(PPM_POINTS.map((p) => [p.key, p.hint]));

export function PpmForm({ orderId, orderNo, companyId, company, buyer, factories, startFactory, startLine, today, me }: {
  orderId: string; orderNo: string; companyId: string; company: CompanyHead; buyer: string; factories: FormFactory[];
  startFactory: string; startLine: string; today: string; me: string;
}) {
  const router = useRouter();
  const pickFor = (fid: string) => {
    const f = factories.find((x) => x.id === fid);
    const due = f?.styles.filter((s) => s.needs).map((s) => s.id) ?? [];
    return due.length ? due : startLine && f?.styles.some((s) => s.id === startLine) ? [startLine] : f?.styles.map((s) => s.id) ?? [];
  };
  const [factoryId, setFactoryId] = useState(startFactory);
  const [lines, setLines] = useState<string[]>(() => pickFor(startFactory));
  const [heldOn, setHeldOn] = useState(today);
  const [place, setPlace] = useState("factory");
  const [ourPeople, setOurPeople] = useState(me);
  const [factoryPeople, setFactoryPeople] = useState("");
  const [points, setPoints] = useState<PpmPoint[]>(blankPoints);
  const [actions, setActions] = useState<PpmAction[]>([]);
  const [outcome, setOutcome] = useState<Outcome | "">("");
  const [notes, setNotes] = useState("");
  const [photos, setPhotos] = useState<Picked[]>([]);
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const [step, setStep] = useState("");
  const [pending, start] = useTransition();
  const factory = factories.find((f) => f.id === factoryId);
  const chosen = factory?.styles.filter((s) => lines.includes(s.id)) ?? [];
  // Actions are due by the earliest cutting day among the styles (two days before it), else in three days.
  const targets = chosen.map((s) => s.target).filter((t): t is string => !!t && t >= today).sort();
  const actionDue = targets[0] ?? addDays(today, 3);

  // The draft: brought back once, then kept as it changes.
  const key = draftKey(orderId, factoryId);
  const [restored, setRestored] = useState("");
  const [wasDraft, setWasDraft] = useState(false);
  const draft = { v: 1, lines, heldOn, place, ourPeople, factoryPeople, points, actions, outcome, notes };
  const draftJson = JSON.stringify(draft);
  const touched = !!factoryPeople.trim() || points.some((p) => p.status || p.note.trim()) || actions.length > 0 || !!notes.trim();
  useEffect(() => {
    if (restored === key) return;
    try {
      const d = JSON.parse(localStorage.getItem(key) ?? "null");
      if (d && d.v === 1 && Array.isArray(d.points)) {
        /* eslint-disable react-hooks/set-state-in-effect -- reading this phone's saved draft once per factory */
        setLines((d.lines as string[]).filter((x) => factory?.styles.some((s) => s.id === x))); setHeldOn(d.heldOn); setPlace(d.place); setOurPeople(d.ourPeople);
        setFactoryPeople(d.factoryPeople); setPoints(d.points); setActions(d.actions); setOutcome(d.outcome); setNotes(d.notes);
        setWasDraft(true);
        /* eslint-enable react-hooks/set-state-in-effect */
      }
    } catch { /* no saved draft */ }
    setRestored(key);
  }, [key, restored, factory]);
  useEffect(() => {
    if (restored !== key) return;
    try { if (touched) localStorage.setItem(key, draftJson); else localStorage.removeItem(key); } catch { /* storage off: no draft kept */ }
  }, [restored, key, draftJson, touched]);
  function startAgain() {
    try { localStorage.removeItem(key); } catch { /* nothing kept */ }
    setWasDraft(false); setPoints(blankPoints()); setActions([]); setOutcome(""); setNotes(""); setFactoryPeople(""); setLines(pickFor(factoryId));
  }
  function pickFactory(fid: string) {
    if (fid === factoryId) return;
    setFactoryId(fid); setLines(pickFor(fid)); setPoints(blankPoints()); setActions([]); setOutcome(""); setNotes(""); setFactoryPeople(""); setWasDraft(false);
  }

  function setPoint(i: number, patch: Partial<PpmPoint>) {
    const next = points.map((p, j) => (j === i ? { ...p, ...patch } : p));
    setPoints(next);
    setActions(actionsFromPoints(next, actions, actionDue));
  }
  const setAction = (i: number, patch: Partial<PpmAction>) => setActions(actions.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const answered = points.filter((p) => p.status).length;
  const toAct = points.filter((p) => p.status === "action").length;
  // Unless chosen, the outcome follows the actions: none open, cleared to cut.
  const result: Outcome = outcome || (actions.length ? "hold" : "go");

  const data: PpmData = {
    refNo: "", heldOn, place, ourPeople, factoryPeople, outcome: result, orderNo, buyer, factory: factory?.name ?? "",
    styles: chosen.map((s) => `${s.style}${s.colour ? ` ${s.colour}` : ""}`), points, actions, notes,
  };

  async function copyText() {
    try { await navigator.clipboard.writeText(ppmText({ ...data, refNo: "(draft)" }, dm)); toast("Copied. Paste it into the factory's WhatsApp group.", "ok"); }
    catch { setErr("Couldn't copy here. Save the minutes and send the PDF instead."); }
  }

  function save() {
    setErr("");
    const problem = ppmProblem(data, today);
    if (problem) return setErr(problem);
    if (!factory) return setErr("Pick the factory.");
    start(async () => {
      try {
        setStep("Numbering the minutes…");
        const r = await reservePpmRef();
        if (!r.ref) { setErr(r.error ?? "Couldn't number the minutes."); return; }
        const d: PpmData = { ...data, refNo: r.ref };
        setStep("Making the PDF…");
        const id = crypto.randomUUID();
        const folder = `${companyId}/${orderId}/ppm/${id}`;
        const [logo, pics] = await Promise.all([loadLogo(), Promise.all(photos.map(async (p) => ({ jpeg: await toJpeg(p.file), caption: captions[p.url] ?? "" })))]);
        const { renderPpm } = await import("@/lib/ppm-pdf");
        const bytes = await renderPpm(d, company, logo, pics);
        const name = ppmFileName(d.refNo, chosen.map((s) => s.style));
        setStep("Saving to the order…");
        const [docs, paths] = await Promise.all([
          uploadReports(folder, [new File([bytes as BlobPart], name, { type: "application/pdf" })]),
          photos.length ? uploadPhotos(folder, photos.map((p) => p.file)) : Promise.resolve([] as string[]),
        ]);
        const res = await savePpm({
          id, orderId, factoryId: factory.id, refNo: d.refNo, heldOn, place, ourPeople, factoryPeople, outcome: result, notes,
          lines: chosen.map((s) => s.id), points, actions,
          photos: paths.map((path, i) => ({ path, caption: captions[photos[i].url] ?? "" })), pdfPath: docs[0]?.path ?? "",
        });
        if (res.error) { setErr(res.error); return; }
        downloadPdf(bytes, name);
        try { localStorage.removeItem(key); } catch { /* nothing kept */ }
        toast(`${d.refNo} saved${result === "go" ? ": cleared to cut" : `: cutting after ${actions.length} ${actions.length === 1 ? "action" : "actions"}`}.`, "ok");
        router.push(res.id ? `/ppm/${res.id}` : `/orders/${orderId}/ppm`);
        router.refresh();
      } catch (e) {
        setErr(caught(e, "Couldn't save the PPM. Check the connection and try again."));
      } finally {
        setStep("");
      }
    });
  }

  if (!factory) return null;
  return (
    <div className="flex flex-col gap-4">
      {wasDraft && (
        <p className="warnbox flex flex-wrap items-center justify-between gap-2" role="status">
          <span>Your unsaved PPM with {factory.name} is back, as you left it on this phone.</span>
          <button type="button" className="btn sm" onClick={startAgain} disabled={pending}>Start again</button>
        </p>
      )}
      <section className="card" aria-labelledby="ppm-1">
        <header className="card-h"><div><h2 id="ppm-1">1 · The meeting</h2><p>Who sat at the table, and for which styles</p></div></header>
        <div className="flex flex-col gap-4 p-4">
          {factories.length > 1 && (
            <div>
              <p className="qs-label">Factory</p>
              <div className="qs-chips qc-chips mt-3" role="radiogroup" aria-label="Factory">
                {factories.map((f) => <button key={f.id} type="button" role="radio" aria-checked={f.id === factoryId} onClick={() => pickFactory(f.id)}>{f.name}</button>)}
              </div>
            </div>
          )}
          <div>
            <p className="qs-label">Styles{factories.length === 1 ? ` at ${factory.name}` : ""}</p>
            <div className="qs-chips qc-chips mt-3" role="group" aria-label="Styles">
              {factory.styles.map((s) => (
                <button key={s.id} type="button" role="checkbox" aria-checked={lines.includes(s.id)}
                  onClick={() => setLines(lines.includes(s.id) ? lines.filter((x) => x !== s.id) : [...lines, s.id])}>
                  {s.style}{s.colour && <small>{s.colour}</small>}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="field"><span>Held on</span>
              <select className="inp" value={[today, addDays(today, -1), addDays(today, -2)].includes(heldOn) ? heldOn : "other"} onChange={(e) => e.target.value !== "other" && setHeldOn(e.target.value)}>
                <option value={today}>Today</option><option value={addDays(today, -1)}>Yesterday</option><option value={addDays(today, -2)}>{dm(addDays(today, -2))}</option>
                {![today, addDays(today, -1), addDays(today, -2)].includes(heldOn) && <option value="other">{dm(heldOn)}</option>}
              </select>
            </label>
            <div className="field"><span>Where</span>
              <div className="qs-chips qc-chips" role="radiogroup" aria-label="Where">
                {PLACES.map((p) => <button key={p.key} type="button" role="radio" aria-checked={p.key === place} onClick={() => setPlace(p.key)}>{p.label}</button>)}
              </div>
            </div>
            <label className="field"><span>From our side</span><input className="inp" value={ourPeople} maxLength={300} onChange={(e) => setOurPeople(e.target.value)} placeholder="e.g. Vidhi (merchandiser), Ankit (QC)" /></label>
            <label className="field"><span>From the factory</span><input className="inp" value={factoryPeople} maxLength={300} onChange={(e) => setFactoryPeople(e.target.value)} placeholder="e.g. Rakesh (owner), Sunil (production), cutting master" /></label>
          </div>
        </div>
      </section>

      <section className="card" aria-labelledby="ppm-2">
        <header className="card-h">
          <div><h2 id="ppm-2">2 · What was agreed</h2><p>{answered} of {points.length} answered{toAct ? ` · ${toAct} ${toAct === 1 ? "needs" : "need"} action` : ""}</p></div>
          <button type="button" className="btn sm" disabled={pending || answered === points.length} onClick={() => { const next = points.map((p) => (p.status ? p : { ...p, status: "ok" as PointStatus })); setPoints(next); setActions(actionsFromPoints(next, actions, actionDue)); }}>Rest agreed</button>
        </header>
        <ul className="ppm-checks">
          {points.map((p, i) => (
            <li key={p.key}>
              <span className="ppm-clabel"><b>{p.label}</b><small>{hintOf.get(p.key)}</small></span>
              <span className="ppm-seg" role="radiogroup" aria-label={p.label}>
                {(["ok", "action", "na"] as PointStatus[]).map((k) => (
                  <button key={k} type="button" role="radio" data-s={k} aria-checked={p.status === k} onClick={() => setPoint(i, { status: k })}>{STATUS[k].short}</button>
                ))}
              </span>
              {(p.status === "action" || p.note) && (
                <textarea className={`inp ppm-note ${p.status === "action" && p.note.trim().length < 2 ? "need" : ""}`} rows={2} maxLength={500} value={p.note}
                  aria-label={`${p.label}: what was agreed or needs doing`}
                  placeholder={p.status === "action" ? "What needs doing, e.g. Care labels not in-house; factory to get them" : "What was agreed"}
                  onChange={(e) => setPoint(i, { note: e.target.value })} />
              )}
              {p.status === "ok" && !p.note && (
                <button type="button" className="link text-[12.5px]" onClick={() => setPoint(i, { note: " " })}>Add a note</button>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section className="card" aria-labelledby="ppm-3">
        <header className="card-h">
          <div><h2 id="ppm-3">3 · Actions</h2><p>{actions.length ? "Who does what, by when. Each point needing action is here." : "Nothing to do before cutting yet"}</p></div>
          <button type="button" className="btn sm" disabled={pending || actions.length >= 40} onClick={() => setActions([...actions, { point: null, what: "", who: "factory", due_on: actionDue }])}>Add an action</button>
        </header>
        {actions.length > 0 && (
          <div className="p-4">
            <ol className="ppm-acts">
              {actions.map((a, i) => (
                <li key={`${a.point ?? "x"}-${i}`} className="ppm-act">
                  {a.point && <small>From: {points.find((p) => p.key === a.point)?.label}</small>}
                  <input className="inp" value={a.what} maxLength={300} aria-label={`Action ${i + 1}`} placeholder="What needs doing" onChange={(e) => setAction(i, { what: e.target.value })} />
                  <div className="ppm-act-row">
                    <div className="qs-chips qc-chips" role="radiogroup" aria-label={`Who does action ${i + 1}`}>
                      {(["factory", "sourcingo"] as Who[]).map((w) => <button key={w} type="button" role="radio" aria-checked={a.who === w} onClick={() => setAction(i, { who: w })}>{w === "factory" ? "Factory" : "Us"}</button>)}
                    </div>
                    <label className="row gap-2 text-[13px]"><span className="muted">By</span>
                      <input className="inp" type="date" min={heldOn} value={a.due_on} aria-label={`Action ${i + 1} by`} onChange={(e) => setAction(i, { due_on: e.target.value })} />
                    </label>
                    {!a.point && <button type="button" className="link ml-auto text-[13px]" onClick={() => setActions(actions.filter((_, j) => j !== i))}>Remove</button>}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="ppm-4">
        <header className="card-h"><div><h2 id="ppm-4">4 · Can cutting start?</h2></div></header>
        <div className="flex flex-col gap-4 p-4">
          <div className="ppm-outcome" role="radiogroup" aria-label="Can cutting start?">
            {(["go", "hold"] as Outcome[]).map((k) => (
              <button key={k} type="button" role="radio" data-o={k} aria-checked={result === k} onClick={() => setOutcome(k)}>
                {OUTCOMES[k].label}<small>{k === "go" ? "Cutting can start now. Any actions are followed up alongside." : "Cutting is marked done only once every action is ticked done."}</small>
              </button>
            ))}
          </div>
          <label className="field"><span>Other notes (optional)</span><textarea className="inp" rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything else agreed: changes from the buyer, special care for this order" /></label>
          <div>
            <PhotoPicker files={photos} onChange={setPhotos} disabled={pending} max={20} label="Photos (the sample, fabric, trims on the table)" />
            {photos.map((p, i) => (
              <input key={p.url} className="inp mt-2" value={captions[p.url] ?? ""} maxLength={120} placeholder={`Caption for photo ${i + 1}, e.g. Approved PP sample with comments`} aria-label={`Caption for photo ${i + 1}`}
                onChange={(e) => setCaptions({ ...captions, [p.url]: e.target.value })} />
            ))}
          </div>
          {err && <p className="errbox" role="alert">{err}</p>}
          <div className="flex flex-col gap-2 sm:flex-row">
            <button type="button" className="btn primary" disabled={pending} onClick={save}>{pending ? step || "Saving…" : "Save PPM & download minutes"}</button>
            <button type="button" className="btn" disabled={pending} onClick={copyText}>Copy as text</button>
          </div>
          <p className="muted text-[12px]">The factory sees the points and actions on its page, and can tick its own actions done. Buyers don&apos;t see the meeting.</p>
        </div>
      </section>
    </div>
  );
}
