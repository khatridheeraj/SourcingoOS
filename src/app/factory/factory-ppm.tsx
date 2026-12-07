"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { dayNear as day } from "@/lib/format";
import { tickPpmAction } from "../(app)/ppm/actions";
import type { Lang } from "./i18n";
import "../(app)/ppm/ppm.css";

export type FactoryMeeting = {
  id: string; order_id: string; ref_no: string; held_on: string; outcome: string; pdfUrl: string | null; styles: string[];
  points: { key: string; label: string; status: string; note: string }[];
  actions: { id: string; what: string; who: string; due_on: string; done_on: string | null }[];
};

const W = {
  en: {
    title: "Pre-production meeting (PPM)", go: "Cleared to cut", hold: (n: number) => `Cut after ${n} ${n === 1 ? "action" : "actions"}`, done: "Actions done · cleared to cut",
    agreed: "Agreed", todo: "To do", actions: "Actions", yours: "Yours", ours: "Sourcingo", by: "by", doneOn: "done", minutes: "Minutes PDF",
    help: "Make bulk exactly as agreed here. Tick your actions done as you finish them: cutting is marked done only once they are.",
  },
  hi: {
    title: "प्री-प्रोडक्शन मीटिंग (PPM)", go: "कटिंग शुरू कर सकते हैं", hold: (n: number) => `${n} काम पूरे होने के बाद कटिंग`, done: "सब काम पूरे · कटिंग शुरू कर सकते हैं",
    agreed: "तय हुआ", todo: "करना है", actions: "काम", yours: "आपका", ours: "Sourcingo", by: "तक", doneOn: "पूरा", minutes: "मीटिंग PDF",
    help: "बल्क ठीक वैसा ही बनाएं जैसा यहाँ तय हुआ। अपने काम पूरे होते ही टिक करें: कटिंग तभी पूरी मानी जाएगी।",
  },
} as const;

// The factory's own PPMs on an order: what was agreed for bulk, and the actions, its own ticked off right here.
export function FactoryPpm({ meetings, lang, canWrite }: { meetings: FactoryMeeting[]; lang: Lang; canWrite: boolean }) {
  const router = useRouter();
  const w = W[lang];
  const [err, setErr] = useState("");
  const [pending, start] = useTransition();
  if (!meetings.length) return null;
  const tick = (id: string, done: boolean, orderId: string) => start(async () => {
    setErr("");
    const r = await tickPpmAction(id, done, orderId);
    if (r.error) { setErr(r.error); return; }
    router.refresh();
  });
  return (
    <div className="fsmp">
      <h3 className="text-[14px] font-semibold">{w.title}</h3>
      <p className="muted mt-1 text-[12.5px]">{w.help}</p>
      {meetings.map((m) => {
        const open = m.actions.filter((a) => !a.done_on).length;
        return (
          <div key={m.id} className="mt-3 border-t border-line pt-3">
            <div className="row flex-wrap">
              <b className="num text-[13.5px]">{m.ref_no}</b>
              <span className="muted text-[12.5px]">{day(m.held_on)} · {m.styles.join(", ")}</span>
              <span className={`chip ${m.outcome === "go" || open === 0 ? "ok" : "warn"} ml-auto`}>{m.outcome === "go" ? w.go : open ? w.hold(open) : w.done}</span>
            </div>
            <ul className="mt-2 flex flex-col gap-1.5 text-[13px]">
              {m.points.filter((p) => p.status !== "na").map((p) => (
                <li key={p.key}><b className={p.status === "action" ? "text-warn" : "text-ok"}>{p.status === "action" ? w.todo : w.agreed}</b> · {p.label}{p.note.trim() ? `: ${p.note.trim()}` : ""}</li>
              ))}
            </ul>
            {m.actions.length > 0 && (
              <>
                <p className="mt-3 text-[12.5px] font-semibold">{w.actions}</p>
                <ul className="ppm-ticks mt-1">
                  {m.actions.map((a) => (
                    <li key={a.id} className={a.done_on ? "done" : ""} style={{ paddingLeft: 0, paddingRight: 0 }}>
                      <label>
                        <input type="checkbox" checked={!!a.done_on} disabled={!canWrite || a.who !== "factory" || pending} aria-label={a.what} onChange={(e) => tick(a.id, e.target.checked, m.order_id)} />
                        <span className="min-w-0"><span className="what">{a.what}</span>
                          <small>{a.who === "factory" ? w.yours : w.ours} · {a.done_on ? `${w.doneOn} ${day(a.done_on)}` : `${w.by} ${day(a.due_on)}`}</small></span>
                      </label>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {m.pdfUrl && <a href={m.pdfUrl} target="_blank" rel="noreferrer" className="fqc-file mt-2 inline-block">{w.minutes}</a>}
          </div>
        );
      })}
      {err && <p className="errbox mt-2" role="alert">{err}</p>}
    </div>
  );
}
