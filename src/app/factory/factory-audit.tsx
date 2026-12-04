// The factory's own view of its Sourcingo audit (0146): the result and the corrective actions with their dates.
// Never the score, the checkpoints or the remarks; those stay with the team.
import { dayNear as day, todayIST } from "@/lib/format";
import type { Lang } from "./i18n";

export type FactoryAuditData = {
  audit_on: string; result: "approved" | "conditional" | "not_approved" | "pending"; decided_on: string | null;
  actions: { what: string; due_on: string; done_on: string | null }[];
} | null;

const WORDS = {
  en: {
    title: "Sourcingo audit",
    on: (d: string) => `Audited ${d}`,
    result: { approved: "Approved", conditional: "Approved with conditions", not_approved: "Not approved", pending: "Result coming soon" },
    sub: {
      approved: "You can get POs from Sourcingo once your details and papers are complete.",
      conditional: "You can get trial POs from Sourcingo. Finish the actions below for full approval.",
      not_approved: "Finish the actions below and ask for a re-audit.",
      pending: "Sourcingo is reviewing the audit. You will see the result here.",
    },
    actions: "To do",
    by: (d: string) => `By ${d}`,
    late: (d: string) => `Was due ${d}`,
    done: (d: string) => `Done ${d}`,
  },
  hi: {
    title: "Sourcingo ऑडिट",
    on: (d: string) => `ऑडिट ${d}`,
    result: { approved: "मंज़ूर", conditional: "शर्तों के साथ मंज़ूर", not_approved: "मंज़ूर नहीं", pending: "नतीजा जल्द आएगा" },
    sub: {
      approved: "आपकी जानकारी और कागज़ पूरे होने पर Sourcingo से PO मिल सकते हैं।",
      conditional: "Sourcingo से ट्रायल PO मिल सकते हैं। पूरी मंज़ूरी के लिए नीचे के काम पूरे करें।",
      not_approved: "नीचे के काम पूरे करें और दोबारा ऑडिट के लिए कहें।",
      pending: "Sourcingo ऑडिट देख रहा है। नतीजा यहीं दिखेगा।",
    },
    actions: "करने के काम",
    by: (d: string) => `${d} तक`,
    late: (d: string) => `${d} तक करना था`,
    done: (d: string) => `${d} को पूरा`,
  },
};
const CLS = { approved: "ok", conditional: "warn", not_approved: "bad", pending: "" } as const;

export function FactoryAudit({ data, lang }: { data: FactoryAuditData; lang: Lang }) {
  if (!data) return null;
  const w = WORDS[lang];
  const today = todayIST();
  return (
    <section className="card" aria-labelledby="faudit-h">
      <header className="card-h">
        <div className="min-w-0">
          <h2 id="faudit-h">{w.title}</h2>
          <p className="num">{w.on(day(data.audit_on, today))}</p>
        </div>
        <span className={`chip ${CLS[data.result]}`}>{w.result[data.result]}</span>
      </header>
      <p className="px-4 pb-3 m-0 text-[14px]">{w.sub[data.result]}</p>
      {data.actions.length > 0 && (
        <ul className="list-none m-0 p-0">
          {data.actions.map((x, i) => {
            const late = !x.done_on && x.due_on < today;
            return (
              <li key={i} className="flex items-start gap-3 px-4 py-2.5 border-t border-line text-[14px]">
                <span aria-hidden className={`w-5 shrink-0 font-bold ${x.done_on ? "text-ok" : ""}`}>{x.done_on ? "✓" : "○"}</span>
                <div className="min-w-0">
                  <span className={x.done_on ? "line-through text-muted" : ""}>{x.what}</span>
                  <small className={`block num text-[12.5px] ${late ? "text-bad font-semibold" : "text-muted"}`}>
                    {x.done_on ? w.done(day(x.done_on, today)) : late ? w.late(day(x.due_on, today)) : w.by(day(x.due_on, today))}
                  </small>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
