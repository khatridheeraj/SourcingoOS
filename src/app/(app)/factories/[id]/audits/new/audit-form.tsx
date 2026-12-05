"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "@/components/toast";
import { caught } from "@/lib/errors";
import {
  auditProblem, auditResult, CATEGORIES, CHECKLIST, claimedVsCounted, FLAG_SHORT, HOLIDAYS, machinesTotal, MACHINES, mapLink, MAX_PER_SHOT, peopleTotal,
  photoFlags, resultOf, RESULTS, ROLES, SECTIONS, SHOTS, TABLES, above,
  type Answer, type AuditPhoto, type AuditResult, type CheckRow, type Crew, type Figures,
} from "@/lib/factory-audit";
import { addDays, dm } from "@/lib/quick";
import { uploadPhotos } from "@/lib/photos";
import { PHOTO_BUCKET } from "@/lib/storage";
import { createClient } from "@/lib/supabase/client";
import { saveAudit } from "../actions";

const draftKey = (factoryId: string) => `sourcingo:audit-draft:${factoryId}`;
const istDay = (ts: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(ts));
const clock = (ts: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }).format(new Date(ts));
const int = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : null);
type Draft = {
  v: 1; id: string; auditOn: string; kind: "new" | "re" | ""; category: string; holiday: string; moq: string; area: string; sampling: string; production: string; terms: string;
  tables: Record<string, { qty: string; length: string; width: string }>; machines: Record<string, string>; machinesOther: string;
  crew: Record<string, { own: string; contract: string }>; crewOther: string; pieces: string;
  brands: string; garments: string; fabrics: string; inhouse: string; outsourced: string;
  photos: AuditPhoto[]; checklist: CheckRow[]; strengths: string; actions: { what: string; by: string }[]; recommendation: AuditResult | ""; recommendNote: string;
};
const blank = (id: string, today: string, reAudit: boolean): Draft => ({
  v: 1, id, auditOn: today, kind: reAudit ? "re" : "new", category: "", holiday: "", moq: "", area: "", sampling: "", production: "", terms: "",
  tables: Object.fromEntries(TABLES.map((t) => [t.key, { qty: "", length: "", width: "" }])), machines: {}, machinesOther: "",
  crew: Object.fromEntries(ROLES.map((r) => [r.key, { own: "", contract: "" }])), crewOther: "", pieces: "",
  brands: "", garments: "", fabrics: "", inhouse: "", outsourced: "",
  photos: [], checklist: CHECKLIST.map((p) => ({ key: p.key, answer: "", remark: "" })), strengths: "", actions: [{ what: "", by: "" }], recommendation: "", recommendNote: "",
});

// Where the phone is now: the freshest fix from the watch started on the first photo, or a new one.
type Fix = { lat: number; lng: number; accuracy: number; at: number };
function freshFix(last: Fix | null): Promise<Fix | null> {
  if (last && Date.now() - last.at < 60_000) return Promise.resolve(last);
  if (typeof navigator === "undefined" || !navigator.geolocation) return Promise.resolve(null);
  return new Promise((ok) => navigator.geolocation.getCurrentPosition(
    (p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() }),
    () => ok(null), { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 }));
}

export function AuditForm({ factoryId, factory, companyId, today, claimed, lastGate, reAudit }: {
  factoryId: string; factory: string; companyId: string; today: string; claimed: Figures; lastGate: { lat: number; lng: number; ref: string } | null; reAudit: boolean;
}) {
  const router = useRouter();
  const [d, setD] = useState<Draft>(() => blank(crypto.randomUUID(), today, reAudit));
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [restored, setRestored] = useState(false);
  const [busyShot, setBusyShot] = useState("");
  const [locOff, setLocOff] = useState(false);
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  const fix = useRef<Fix | null>(null);
  const watch = useRef<number | null>(null);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));

  // A draft stays on this phone until the audit is saved; its photos are already uploaded, so they come back too.
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(draftKey(factoryId)) ?? "null") as Draft | null;
      if (saved && saved.v === 1 && saved.id) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- reading this phone's saved draft once, after the page is up
        setD({ ...blank(saved.id, today, reAudit), ...saved });
        if (saved.photos.length) {
          createClient().storage.from(PHOTO_BUCKET).createSignedUrls(saved.photos.map((p) => p.path), 3600)
            .then(({ data }) => setUrls(Object.fromEntries((data ?? []).filter((x) => x.signedUrl).map((x) => [x.path, x.signedUrl]))));
        }
      }
    } catch { /* no draft */ }
    setRestored(true);
  }, [factoryId, today, reAudit]);
  const json = JSON.stringify(d);
  useEffect(() => {
    if (!restored) return;
    try { localStorage.setItem(draftKey(factoryId), json); } catch { /* storage off: no draft kept */ }
  }, [restored, factoryId, json]);
  useEffect(() => () => { if (watch.current != null) navigator.geolocation?.clearWatch(watch.current); }, []);

  const crew: Crew = Object.fromEntries(ROLES.map((r) => [r.key, { own: int(d.crew[r.key]?.own ?? ""), contract: int(d.crew[r.key]?.contract ?? "") }]));
  const machines = Object.fromEntries(MACHINES.map((m) => [m.key, int(d.machines[m.key] ?? "")]));
  const counted: Figures = { people: peopleTotal(crew) || null, machines: machinesTotal(machines) || null, pieces_month: int(d.pieces) };
  const result = auditResult(d.checklist, crew);
  const answered = d.checklist.filter((r) => r.answer).length;
  const flags = photoFlags(d.photos, d.auditOn, lastGate, istDay);
  const tailors = crew.tailors;

  // Opens the camera for a shot. The location watch starts on the first tap (it needs a tap to ask), so the phone has
  // a fix by the time the picture comes back.
  function shoot(shot: string) {
    setErr("");
    if (watch.current == null && typeof navigator !== "undefined" && navigator.geolocation) {
      watch.current = navigator.geolocation.watchPosition(
        (p) => { fix.current = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, at: Date.now() }; setLocOff(false); },
        (e) => { if (e.code === e.PERMISSION_DENIED) setLocOff(true); }, { enableHighAccuracy: true, maximumAge: 10_000 });
    }
    inputs.current[shot]?.click();
  }
  async function taken(shot: string, list: FileList | null) {
    const file = list?.[0];
    if (!file) return;
    // The moment the camera hands the picture back is when it was taken; the place is read now, not from the file.
    const at = new Date().toISOString();
    setBusyShot(shot);
    try {
      const where = await freshFix(fix.current);
      if (!where) setLocOff(true);
      const [path] = await uploadPhotos(`${companyId}/factory-audits/${factoryId}/${d.id}`, [file]);
      const { data } = await createClient().storage.from(PHOTO_BUCKET).createSignedUrl(path, 3600);
      if (data?.signedUrl) setUrls((u) => ({ ...u, [path]: data.signedUrl }));
      const pic: AuditPhoto = { shot, path, lat: where?.lat ?? null, lng: where?.lng ?? null, accuracy: where ? Math.round(where.accuracy) : null, taken_at: at };
      setD((x) => ({ ...x, photos: [...x.photos, pic] }));
    } catch (e) {
      setErr(caught(e, "Couldn't save that photo. Check the connection and take it again."));
    } finally {
      setBusyShot("");
      if (inputs.current[shot]) inputs.current[shot]!.value = "";
    }
  }
  const dropPhoto = (path: string) => set({ photos: d.photos.filter((p) => p.path !== path) });

  const setAnswer = (key: string, answer: Answer) => set({ checklist: d.checklist.map((r) => (r.key === key ? { ...r, answer } : r)) });
  const setRemark = (key: string, remark: string) => set({ checklist: d.checklist.map((r) => (r.key === key ? { ...r, remark } : r)) });
  const setAct = (i: number, k: "what" | "by", v: string) => set({ actions: d.actions.map((a, j) => (j === i ? { ...a, [k]: v } : a)) });

  function save() {
    setErr("");
    const problem = auditProblem({ ...d, countedPieces: d.pieces }, today, crew);
    if (problem) return setErr(problem);
    start(async () => {
      try {
        const res = await saveAudit(factoryId, d.id, {
          audit_on: d.auditOn, kind: d.kind, counted_pieces_month: d.pieces,
          profile: {
            category: d.category, holiday: d.holiday, moq: d.moq, floor_area: d.area, sampling_days: d.sampling, production_days: d.production, payment_terms: d.terms,
            tables: d.tables, machines: d.machines, machines_other: d.machinesOther, crew: d.crew, crew_other: d.crewOther,
            brands: d.brands, garments: d.garments, fabrics: d.fabrics, inhouse: d.inhouse, outsourced: d.outsourced,
          },
          checklist: d.checklist, strengths: d.strengths, recommendation: d.recommendation, recommend_note: d.recommendNote,
        }, d.photos, d.actions.filter((a) => a.what.trim() || a.by).map((a) => ({ what: a.what.trim(), due_on: a.by })));
        if (res.error) return setErr(res.error);
        try { localStorage.removeItem(draftKey(factoryId)); } catch { /* nothing kept */ }
        toast(`${res.ref} saved. It waits for the owner's decision.`, "ok");
        router.push(`/factories/${factoryId}/audits/${res.id}`);
        router.refresh();
      } catch (e) {
        setErr(caught(e, "Couldn't save the audit. Check the connection and try again."));
      }
    });
  }

  const box = (label: string, value: string, onChange: (v: string) => void, o: { hint?: string; dec?: boolean; wide?: boolean } = {}) => (
    <label className={`field${o.wide ? " col-span-2" : ""}`}><span>{label}</span>
      <input className="inp num" inputMode={o.dec ? "decimal" : "numeric"} value={value} placeholder={o.hint} onChange={(e) => onChange(e.target.value)} disabled={pending} />
    </label>
  );
  const text = (label: string, value: string, onChange: (v: string) => void, hint?: string, max = 300) => (
    <label className="field"><span>{label}</span>
      <input className="inp" value={value} maxLength={max} placeholder={hint} onChange={(e) => onChange(e.target.value)} disabled={pending} />
    </label>
  );
  const chips = (label: string, options: { key: string; label: string }[], value: string, onPick: (k: string) => void) => (
    <div>
      <p className="qs-label">{label}</p>
      <div className="qs-chips qc-chips mt-3" role="radiogroup" aria-label={label}>
        {options.map((o) => <button key={o.key} type="button" role="radio" aria-checked={value === o.key} onClick={() => onPick(o.key)}>{o.label}</button>)}
      </div>
    </div>
  );
  const sugg = resultOf(result.suggested)!;

  return (
    <div className="flex flex-col gap-4">
      <section className="card" aria-labelledby="fa-1">
        <header className="card-h"><div><h2 id="fa-1">1 · The visit</h2><p>{factory}{lastGate ? ` · last audit ${lastGate.ref}` : ""}</p></div></header>
        <div className="flex flex-col gap-4 p-4">
          <div className="grid grid-cols-2 gap-3">
            <label className="field"><span>Audit date</span>
              <select className="inp" value={d.auditOn} onChange={(e) => set({ auditOn: e.target.value })} disabled={pending}>
                <option value={today}>Today</option><option value={addDays(today, -1)}>Yesterday</option><option value={addDays(today, -2)}>{dm(addDays(today, -2))}</option>
              </select>
            </label>
            <label className="field"><span>Weekly holiday</span>
              <select className="inp" value={d.holiday} onChange={(e) => set({ holiday: e.target.value })} disabled={pending}>
                <option value="">Pick</option>{HOLIDAYS.map((h) => <option key={h.key} value={h.key}>{h.label}</option>)}
              </select>
            </label>
          </div>
          {chips("Audit", [{ key: "new", label: "New" }, { key: "re", label: "Re-audit" }], d.kind, (k) => set({ kind: k as "new" | "re" }))}
          {chips("Makes", CATEGORIES, d.category, (k) => set({ category: k }))}
          <div className="fa-grid">
            {box("MOQ per style (pcs)", d.moq, (v) => set({ moq: v }), { hint: "300" })}
            {box("Floor area (sq ft)", d.area, (v) => set({ area: v }), { hint: "6000" })}
            {box("Sampling days", d.sampling, (v) => set({ sampling: v }), { hint: "7" })}
            {box("Production days", d.production, (v) => set({ production: v }), { hint: "45" })}
          </div>
          {text("Payment terms expected", d.terms, (v) => set({ terms: v }), "e.g. 60 days from invoice", 120)}
        </div>
      </section>

      <section className="card" aria-labelledby="fa-2">
        <header className="card-h"><div><h2 id="fa-2">2 · Tables and machines</h2><p>Count what is on the floor today.</p></div></header>
        <div className="flex flex-col gap-4 p-4">
          <div className="fa-rows">
            <div className="fa-row head"><span>Tables</span><span>Qty</span><span>Length ft</span><span>Width ft</span></div>
            {TABLES.map((t) => (
              <div key={t.key} className="fa-row">
                <span>{t.label}</span>
                {(["qty", "length", "width"] as const).map((k) => (
                  <input key={k} className="inp num" inputMode={k === "qty" ? "numeric" : "decimal"} aria-label={`${t.label} tables ${k}`} value={d.tables[t.key][k]} disabled={pending}
                    onChange={(e) => set({ tables: { ...d.tables, [t.key]: { ...d.tables[t.key], [k]: e.target.value } } })} />
                ))}
              </div>
            ))}
          </div>
          <div>
            <p className="qs-label">Machines</p>
            <div className="fa-grid3 mt-3">
              {MACHINES.map((m) => (
                <label key={m.key} className="fa-num">{m.label}
                  <input className="inp num" inputMode="numeric" value={d.machines[m.key] ?? ""} disabled={pending} onChange={(e) => set({ machines: { ...d.machines, [m.key]: e.target.value } })} />
                </label>
              ))}
            </div>
            {(machines.other ?? 0) > 0 && <div className="mt-3">{text("Other machines are", d.machinesOther, (v) => set({ machinesOther: v }), "e.g. 2 smocking", 80)}</div>}
            <p className="muted mt-2 text-[13px] num">{machinesTotal(machines)} machines counted</p>
          </div>
        </div>
      </section>

      <section className="card" aria-labelledby="fa-3">
        <header className="card-h"><div><h2 id="fa-3">3 · People</h2><p>Own rolls and contract counted apart.</p></div></header>
        <div className="flex flex-col gap-3 p-4">
          <div className="fa-rows">
            <div className="fa-row two head"><span>Role</span><span>Own</span><span>Contract</span></div>
            {ROLES.map((r) => (
              <div key={r.key} className="fa-row two">
                <span>{r.label}</span>
                {(["own", "contract"] as const).map((k) => (
                  <input key={k} className="inp num" inputMode="numeric" aria-label={`${r.label}, ${k}`} value={d.crew[r.key]?.[k] ?? ""} disabled={pending}
                    onChange={(e) => set({ crew: { ...d.crew, [r.key]: { ...d.crew[r.key], [k]: e.target.value } } })} />
                ))}
              </div>
            ))}
            <div className="fa-row two foot num"><span>Total</span><span>{Object.values(crew).reduce((s, x) => s + (x.own ?? 0), 0)}</span><span>{Object.values(crew).reduce((s, x) => s + (x.contract ?? 0), 0)}</span></div>
          </div>
          {(crew.other.own ?? 0) + (crew.other.contract ?? 0) > 0 && text("Other people are", d.crewOther, (v) => set({ crewOther: v }), "e.g. 2 embroiderers", 80)}
          {result.contractTailors && <p className="m-0 text-[13px] font-semibold text-warn">More than half the tailors are on contract ({tailors.contract} of {(tailors.own ?? 0) + (tailors.contract ?? 0)}): the most it can be is Approved with conditions.</p>}
        </div>
      </section>

      <section className="card" aria-labelledby="fa-4">
        <header className="card-h"><div><h2 id="fa-4">4 · What it said, what you counted</h2><p>Its own profile beside your count. The gap prints on the report.</p></div></header>
        <div className="overflow-x-auto p-4 pt-2">
          <table className="fa-vs">
            <thead><tr><th>Figure</th><th>It said</th><th>You counted</th><th>Gap</th></tr></thead>
            <tbody>
              {claimedVsCounted(claimed, counted).map((r) => (
                <tr key={r.key}>
                  <td>{r.label}</td>
                  <td className="num">{r.claimed?.toLocaleString("en-IN") ?? "–"}</td>
                  <td className="num">{r.key === "pieces_month"
                    ? <input className="inp num" inputMode="numeric" aria-label="Pieces a month, as counted" placeholder="needed" value={d.pieces} disabled={pending} onChange={(e) => set({ pieces: e.target.value })} />
                    : r.counted?.toLocaleString("en-IN") ?? "–"}</td>
                  <td className={`num ${r.short ? "text-bad font-semibold" : ""}`}>{r.gap == null ? "–" : `${r.gap > 0 ? "+" : ""}${r.gap.toLocaleString("en-IN")}${r.gapPct != null ? ` (${r.gapPct}%)` : ""}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted mt-2 text-[12.5px]">Pieces a month: what this floor can make in a month of its usual styles, by your count of lines and output.</p>
        </div>
      </section>

      <section className="card" aria-labelledby="fa-5">
        <header className="card-h"><div><h2 id="fa-5">5 · What it makes</h2></div></header>
        <div className="flex flex-col gap-3 p-4">
          {text("Brands it makes for", d.brands, (v) => set({ brands: v }), "e.g. Kaftanize, Zolo")}
          {text("Garments", d.garments, (v) => set({ garments: v }), "e.g. kurtas, co-ord sets, dresses")}
          {text("Fabrics", d.fabrics, (v) => set({ fabrics: v }), "e.g. cotton cambric, rayon, linen")}
          {text("Processes in-house", d.inhouse, (v) => set({ inhouse: v }), "e.g. cutting, stitching, finishing, packing")}
          {text("Processes outsourced", d.outsourced, (v) => set({ outsourced: v }), "e.g. printing, embroidery, washing")}
        </div>
      </section>

      <section className="card" aria-labelledby="fa-6">
        <header className="card-h"><div><h2 id="fa-6">6 · Photos</h2><p>Take each one here. The phone&apos;s location and time go with it.</p></div></header>
        {locOff && <p className="warnbox mx-4 mb-0">Location is off for this site. Allow location in the browser, or the photos are flagged as having no place.</p>}
        <ul className="fa-shots">
          {SHOTS.map((s) => {
            const mine = d.photos.map((p, i) => ({ p, f: flags[i] })).filter((x) => x.p.shot === s.key);
            return (
              <li key={s.key} className="fa-shot">
                <div className="fa-shot-h">
                  <div className="min-w-0"><b>{s.label}</b>{!mine.length && <span className="muted text-[12.5px]"> · needed</span>}<p>{s.hint}</p></div>
                  {mine.length < MAX_PER_SHOT && (
                    <button type="button" className={`btn sm ${mine.length ? "" : "accent"}`} disabled={pending || !!busyShot} onClick={() => shoot(s.key)}>
                      {busyShot === s.key ? "Saving…" : mine.length ? "Another" : "Take photo"}
                    </button>
                  )}
                  <input ref={(el) => { inputs.current[s.key] = el; }} type="file" accept="image/*" capture="environment" hidden onChange={(e) => taken(s.key, e.target.files)} />
                </div>
                {mine.length > 0 && (
                  <div className="fa-pics" data-photos>
                    {mine.map(({ p, f }) => (
                      <figure key={p.path} className={`fa-pic ${f.length ? "flagged" : ""}`}>
                        {urls[p.path]
                          // eslint-disable-next-line @next/next/no-img-element -- short-lived signed link
                          ? <a href={urls[p.path]} data-caption={`${s.label} · ${clock(p.taken_at)}`}><img src={urls[p.path]} alt={s.label} /></a>
                          : <div className="fa-pic-empty" aria-hidden />}
                        <button type="button" className="x" aria-label={`Remove this ${s.label.toLowerCase()} photo`} disabled={pending} onClick={() => dropPhoto(p.path)}>×</button>
                        <figcaption className="num">
                          {clock(p.taken_at)}{p.lat != null && p.lng != null ? <> · <a className="link" href={mapLink(p.lat, p.lng)} target="_blank" rel="noreferrer">map</a> ±{p.accuracy ?? "?"} m</> : null}
                          {f.length > 0 && <><br /><span className="flag">{f.map((x) => FLAG_SHORT[x]).join(", ")}</span></>}
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section className="card" aria-labelledby="fa-7">
        <header className="card-h"><div><h2 id="fa-7">7 · Checklist</h2><p className="num">{answered} of {CHECKLIST.length} answered. A remark for every No.</p></div></header>
        <ul className="fa-checks">
          {SECTIONS.map((sec) => [
            <li key={sec} className="fa-sec" aria-hidden>{sec}</li>,
            ...CHECKLIST.filter((p) => p.section === sec).map((p) => {
              const r = d.checklist.find((x) => x.key === p.key)!;
              return (
                <li key={p.key}>
                  <span className="fa-clabel">{p.label}{p.critical && <span className="fa-crit">CRITICAL</span>}</span>
                  <span className="fa-seg" role="radiogroup" aria-label={p.label}>
                    {(["yes", "no", "na"] as const).map((a) => (
                      <button key={a} type="button" role="radio" data-s={a} aria-checked={r.answer === a} disabled={pending} onClick={() => setAnswer(p.key, a)}>{a === "na" ? "N.A." : a === "yes" ? "Yes" : "No"}</button>
                    ))}
                  </span>
                  {(r.answer === "no" || r.remark) && (
                    <input className={`inp fa-remark ${r.answer === "no" && !r.remark.trim() ? "need" : ""}`} value={r.remark} maxLength={300} disabled={pending}
                      aria-label={`Remark: ${p.label}`} placeholder={r.answer === "no" ? "What did you see? (needed)" : "Remark"} onChange={(e) => setRemark(p.key, e.target.value)} />
                  )}
                </li>
              );
            }),
          ])}
        </ul>
      </section>

      <section className="card" aria-labelledby="fa-8">
        <header className="card-h"><div><h2 id="fa-8">8 · Result</h2><p>You recommend; the owner decides.</p></div></header>
        <div className="flex flex-col gap-4 p-4">
          <div className={`fa-hint ${answered === CHECKLIST.length ? sugg.cls : ""}`} role="status">
            <div className="row" style={{ alignItems: "baseline", gap: 12 }}>
              <span className="fa-score num">{result.pct == null ? "–" : `${result.pct}%`}</span>
              <b>{answered === CHECKLIST.length ? `Suggests ${sugg.label}` : `${CHECKLIST.length - answered} points still open`}</b>
            </div>
            <p className="m-0 mt-2">{result.why} <span className="muted num">Yes {result.yes} · No {result.no} · N.A. {result.na}</span></p>
          </div>
          <label className="field"><span>Key strengths</span>
            <textarea className="inp" rows={3} maxLength={1000} value={d.strengths} disabled={pending} placeholder="What this factory does well" onChange={(e) => set({ strengths: e.target.value })} />
          </label>
          <div className="flex flex-col gap-2">
            <p className="qs-label">Corrective actions</p>
            <div className="mt-2 flex flex-col gap-2">
              {d.actions.map((a, i) => (
                <div key={i} className="fa-act">
                  <input className="inp" value={a.what} maxLength={200} placeholder="What the factory fixes" aria-label={`Corrective action ${i + 1}`} disabled={pending} onChange={(e) => setAct(i, "what", e.target.value)} />
                  <input className="inp" type="date" min={d.auditOn} value={a.by} aria-label={`Corrective action ${i + 1} by`} disabled={pending} onChange={(e) => setAct(i, "by", e.target.value)} />
                  <button type="button" className="btn ghost sm" aria-label={`Remove corrective action ${i + 1}`} disabled={pending} onClick={() => set({ actions: d.actions.filter((_, j) => j !== i) })}>×</button>
                </div>
              ))}
            </div>
            {d.actions.length < 20 && <button type="button" className="btn sm self-start" disabled={pending} onClick={() => set({ actions: [...d.actions, { what: "", by: addDays(d.auditOn, 14) }] })}>+ Add an action</button>}
          </div>
          <div>
            <p className="qs-label">Your recommendation</p>
            <div className="qs-chips qc-chips mt-3" role="radiogroup" aria-label="Your recommendation">
              {RESULTS.map((r) => <button key={r.key} type="button" role="radio" aria-checked={d.recommendation === r.key} onClick={() => set({ recommendation: r.key })}>{r.label}</button>)}
            </div>
            {d.recommendation && <p className="muted mt-2 text-[12.5px]">{resultOf(d.recommendation)!.hint}</p>}
          </div>
          {d.recommendation && above(d.recommendation, result.suggested) && (
            <label className="field"><span>Why more than the checklist suggests <i>· needed</i></span>
              <input className="inp" value={d.recommendNote} maxLength={500} disabled={pending} onChange={(e) => set({ recommendNote: e.target.value })} />
            </label>
          )}
        </div>
        <div className="fa-save">
          {err && <p className="errbox m-0" role="alert">{err}</p>}
          <button type="button" className="btn primary" disabled={pending || !!busyShot} onClick={save}>{pending ? "Saving…" : "Save audit"}</button>
          <span className="muted text-[12.5px]">Saved on this phone as you go, until you save it here.</span>
        </div>
      </section>
    </div>
  );
}
