"use client";

import { caught } from "@/lib/errors";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { day, money, qty, dayTimeAt } from "@/lib/format";
import { garmentBill, gstLabel, gstRate } from "@/lib/gst";
import { amountText } from "@/lib/payments";
import { uploadPhotos, uploadReports } from "@/lib/photos";
import {
  attachDispatchCopy, cancelDispatch, recordDispatchInvoice, recordEwayBill, recordGrn, recordPurchase, recordShipping, setDispatchEway,
  type PurchaseInput, type ShippingInput,
} from "../dispatch-actions";
import { closeShort } from "../actions";
import { latinDigits } from "@/lib/digits";
import { belowCost } from "@/lib/goods";
import { EWAY_ZONES, ewayLimitsLine, ewayWhy, zoneLabel, type EwayRules, type EwayZone } from "@/lib/eway";

// Each style's pieces across the order's dispatches: ordered, bought, billed (invoiced) and shipped.
// unit: "m" for a fabric style (bought by the metre), "pcs" for a garment.
export type ShipLine = { id: string; style: string; colour: string; ordered: number; bought: number; billed: number; shipped: number; unit: string };
// One unit for a sum over several styles.
const unitOver = (units: string[]) => (new Set(units).size > 1 ? "units" : units[0] ?? "pcs");
// The bill form's quantity heading: metres for fabric, pieces for garments.
const boughtLabel = (unit: string) => (unit === "m" ? "Metres bought" : unit === "pcs" ? "Pieces bought" : "Quantity bought");
export type DispatchFactory = { id: string; name: string; lines: { id: string; style: string; colour: string; qty: number; factoryRate: string; buyerRate: string }[] };
// Bills in Tally that no dispatch has taken yet (the order's factories' purchase bills and its buyer's invoices),
// to check a typed number against. Not shown as a list. buyerInTally: the buyer has a Tally ledger, so its invoice is picked up by itself.
// A factory bill can cover several of our orders (0152): taken is what other dispatches already hold of it, on their orders.
// shares: this order's dispatches whose bill is shared, with the other orders and what they hold.
export type TallyBills = {
  purchases: { factory_id: string; no: string; date: string; amount: number; taken: number; on: string[] }[];
  shares: { dispatch_id: string; on: string[]; others: number }[];
  sales: { no: string; date: string; amount: number; eway: string | null }[];
  buyerInTally: boolean;
};
export type Dispatch = {
  id: string; factoryName: string; billNo: string; billDate: string; purchaseTaxable: number; purchaseGst: number; purchaseTallyAmount: number | null;
  billUrl: string | null; invoiceUrl: string | null;
  purchasedAt: string; invoiceDueAt: string; invoiceNo: string | null; invoiceTaxable: number | null; invoiceGst: number | null; invoicedAt: string | null;
  // E-way bill: needed only above the legal limit for where the lot goes (0132). ewaySkip says why one wasn't needed.
  ewaySkip: string | null; ewaySkipByHand: boolean; ewayNeeded: boolean; ewayZone: EwayZone | null; ewayValue: number | null;
  ewayNo: string | null; ewayDate: string | null; ewayValidUntil: string | null; ewayUrl: string | null; ewayFromTally: boolean;
  transporter: string | null; vehicleNo: string | null; lrNo: string | null; lrDate: string | null; lrUrl: string | null; cartons: number | null;
  shippedAt: string | null; grnDueOn: string | null; grnUrl: string | null; grnQty: number | null; grnNotes: string | null; grnAt: string | null;
  photoUrls: string[]; lines: { style: string; qty: number; purchaseRate: number; saleRate: number | null }[];
  // Styles in this dispatch whose final QC hasn't passed yet.
  qcNotPassed?: string[];
};

const n = (s: string) => Number(s.replace(/[,₹\s]/g, "")) || 0;
const STEPS = ["Purchase", "Invoice", "E-way bill", "Shipped", "GRN"];
const DOC_ACCEPT = "image/*,.pdf";
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const digits = (s: string) => s.replace(/[,\s]/g, "");

// A check that failed on one field: its message shows under that field, the field gets a red edge, and keyboard focus
// goes to it (centred, so the sticky top bar doesn't cover it). The same pattern as the invoice and cheque forms.
type Bad = { k: string; msg: string } | null;
function point(form: HTMLFormElement, k: string) {
  const el = form.elements.namedItem(k);
  if (!(el instanceof HTMLElement)) return;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "center" });
}
const mark = (bad: Bad, k: string) => ({ name: k, "aria-invalid": bad?.k === k || undefined });
const Under = ({ bad, k }: { bad: Bad; k: string }) => (bad?.k === k ? <small className="text-bad" role="alert">{bad.msg}</small> : null);

// One file (a PDF or a phone photo) into the dispatch's folder; returns its storage path.
async function uploadDoc(folder: string, file: File): Promise<string> {
  if (file.type.startsWith("image/")) return (await uploadPhotos(folder, [file]))[0];
  if (!file.name.toLowerCase().endsWith(".pdf")) throw new Error(`${file.name} isn't a PDF or a photo.`);
  return (await uploadReports(folder, [file]))[0].path;
}

export function OrderDispatch({ eway, orderId, orderNo, companyId, open, owner, factories, dispatches, tally, now, today, ship, closedShort }: {
  eway: EwayRules; orderId: string; orderNo: string; companyId: string; open: boolean; owner: boolean; factories: DispatchFactory[]; dispatches: Dispatch[]; tally: TallyBills; now: number; today: string;
  ship: ShipLine[]; closedShort: { at: string; reason: string; by: string } | null;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [adding, setAdding] = useState(false);
  const unitOfStyle = new Map(ship.map((l) => [l.style, l.unit]));
  const [error, setError] = useState<Record<string, string>>({});
  const fail = (k: string, m: string) => setError((e) => ({ ...e, [k]: m }));

  const blank = (f?: DispatchFactory): PurchaseInput => ({
    factory_id: f?.id ?? "", bill_no: "", bill_date: today, notes: "",
    // The next part starts with what is left to buy of each style.
    lines: (f?.lines ?? []).map((l) => {
      const s = ship.find((x) => x.id === l.id);
      const left = s ? s.ordered - s.bought : 0;
      return { line_id: l.id, qty: s?.bought && left > 0 ? String(left) : "", purchase_rate: l.factoryRate, sale_rate: l.buyerRate };
    }),
  });
  const [p, setP] = useState<PurchaseInput>(blank(factories.length === 1 ? factories[0] : undefined));
  const [billCopy, setBillCopy] = useState<File | null>(null);
  const [pBad, setPBad] = useState<Bad>(null);
  // Sent in parts: some pieces have gone and some are still to go.
  const shipped = ship.reduce((t, l) => t + l.shipped, 0);
  const part = open && shipped > 0 && ship.some((l) => l.shipped < l.ordered);
  const numbered = dispatches.length > 1 || part;
  const toBuy = ship.some((l) => l.bought < l.ordered);

  function savePurchase(e: React.FormEvent) {
    e.preventDefault();
    fail("new", "");
    // The same checks as the server, but each message goes under its own box.
    const form = e.currentTarget as HTMLFormElement;
    const no = (k: string, msg: string) => { setPBad({ k, msg }); point(form, k); };
    if (!p.factory_id) return no("factory_id", "Pick the factory.");
    if (!p.bill_no.trim()) return no("bill_no", "Enter the factory\u2019s bill number.");
    if (!isDate(p.bill_date)) return no("bill_date", "Enter the bill date.");
    if (p.bill_date > today) return no("bill_date", "The bill date can\u2019t be after today.");
    if (billCopy && !billCopy.type.startsWith("image/") && !billCopy.name.toLowerCase().endsWith(".pdf")) return no("bill_copy", `${billCopy.name} isn\u2019t a PDF or a photo.`);
    const used = p.lines.map((l, i) => ({ l, i })).filter(({ l }) => digits(l.qty) !== "" && Number(digits(l.qty)) !== 0);
    const unitOf = (i: number) => ship.find((x) => x.id === p.lines[i].line_id)?.unit ?? "pcs";
    if (!used.length) return no("qty-0", `Enter the ${unitOf(0) === "m" ? "metres" : "pieces"} bought for at least one style.`);
    for (const { l, i } of used) {
      const q = Number(digits(l.qty));
      if (!Number.isInteger(q) || q <= 0) return no(`qty-${i}`, unitOf(i) === "m" ? "Whole metres above zero." : "Whole pieces above zero.");
      if (l.purchase_rate === "") return no(`rate-${i}`, "Enter the purchase rate.");
    }
    setPBad(null);
    start(async () => {
      const res = await recordPurchase(orderId, p);
      if (res.error || !res.id) return fail("new", res.error ?? "The purchase didn't save. Try again.");
      setAdding(false);
      setP(blank(factories.length === 1 ? factories[0] : undefined));
      // The bill's copy goes into the new dispatch's folder; if it fails, the purchase stays and the copy can be added on the dispatch.
      if (billCopy) {
        const id = res.id;
        try {
          const up = await attachDispatchCopy(orderId, id, "bill", await uploadDoc(`${companyId}/${orderId}/dispatch/${id}`, billCopy));
          if (up.error) fail(id, `The purchase is saved, but the bill copy wasn't: ${up.error}`);
        } catch {
          fail(id, "The purchase is saved, but the bill copy didn't upload. Add it again below.");
        }
        setBillCopy(null);
      }
      router.refresh();
    });
  }

  function attach(id: string, kind: "bill" | "invoice", file: File) {
    step(id, async (folder) => attachDispatchCopy(orderId, id, kind, await uploadDoc(folder, file)));
  }

  function step(id: string, work: (folder: string) => Promise<{ error?: string }>) {
    fail(id, "");
    start(async () => {
      try {
        const res = await work(`${companyId}/${orderId}/dispatch/${id}`);
        if (res.error) return fail(id, res.error);
      } catch (err) {
        return fail(id, caught(err, "The files didn't upload. Try again."));
      }
      router.refresh();
    });
  }

  function cancel(id: string) {
    const reason = window.prompt("Why cancel this dispatch? For example: entered twice.");
    if (reason == null) return;
    step(id, () => cancelDispatch(orderId, id, reason));
  }

  return (
    <section className="panel scroll-mt-20" id="dispatch">
      <div className="row mb-3">
        <h2 className="font-bold text-base">Dispatch</h2>
        {open && !adding && factories.length > 0 && (
          <button type="button" className={`btn sm ml-auto ${part && toBuy ? "primary" : ""}`} onClick={() => { setP(blank(factories.length === 1 ? factories[0] : undefined)); setAdding(true); }}>
            {dispatches.length ? "Record the next part" : "Record a purchase"}
          </button>
        )}
      </div>

      {dispatches.length > 0 && (
        <ShipSummary orderId={orderId} orderNo={orderNo} ship={ship} open={open} closedShort={closedShort} pending={pending} start={start}
          onRefresh={() => router.refresh()} />
      )}

      {adding && (
        <PurchaseForm p={p} setP={setP} blank={blank} factories={factories} ship={ship} bills={tally.purchases} today={today} pending={pending}
          copy={billCopy} setCopy={setBillCopy} error={error.new} bad={pBad} setBad={setPBad} onSubmit={savePurchase} onClose={() => { setAdding(false); setPBad(null); }} />
      )}

      {dispatches.length === 0 && !adding && <p className="muted text-[13px]">Nothing dispatched yet.</p>}

      <div className="flex flex-col gap-3">
        {dispatches.map((d, di) => {
          const done = [true, !!d.invoicedAt, !!d.ewayNo || !!d.ewaySkip, !!d.shippedAt, !!d.grnAt];
          const next = done.indexOf(false);
          const pcs = d.lines.reduce((s, l) => s + l.qty, 0);
          const unit = unitOver(d.lines.map((l) => unitOfStyle.get(l.style) ?? "pcs"));
          const invoiceLate = !d.invoicedAt && Date.parse(d.invoiceDueAt) < now;
          const billTotal = Math.round(d.purchaseTaxable + d.purchaseGst);
          // One bill can cover several orders: Tally's total is checked against all its shares together.
          const share = tally.shares.find((s) => s.dispatch_id === d.id);
          const billGap = d.purchaseTallyAmount == null ? 0 : paise(d.purchaseTallyAmount - billTotal - (share?.others ?? 0));
          const grnLate = !!d.shippedAt && !d.grnAt && !!d.grnDueOn && d.grnDueOn < today;
          // Accounts can make one Tally invoice for several parts.
          const shared = d.invoiceNo ? dispatches.flatMap((x, xi) => xi !== di && x.invoiceNo?.toLowerCase() === d.invoiceNo!.toLowerCase() ? [xi] : []) : [];
          return (
            <article key={d.id} className="rounded-[10px] border border-line p-3" aria-label={`Dispatch ${d.billNo}`}>
              <div className="row">
                <b>{numbered && <span className="part-no">Part {di + 1}</span>}{d.factoryName} · bill {d.billNo}</b>
                <span className="muted text-[13px]">{day(d.billDate)} · {qty(pcs)} {unit} · {money(billTotal)} with GST</span>
                {d.purchaseTallyAmount == null
                  ? <span className="chip" title="Linked by itself once Accounts books this bill in Tally.">Not in Tally yet</span>
                  : billGap < -1 ? <span className="chip bad">Tally says {money(d.purchaseTallyAmount)}</span>
                  : billGap > 1 ? <span className="chip warn" title={`Bill ${d.billNo} is ${money(d.purchaseTallyAmount)} in Tally. If the rest is for another order, record it on that order with the same bill number.`}>{money(billGap)} of the bill on no order yet</span>
                  : <span className="chip ok">In Tally</span>}
                {share && <span className="muted text-[13px]">One bill with {share.on.join(", ")}</span>}
                <span className="ml-auto flex flex-wrap gap-2">
                  <a href={`/goods/${d.id}/packing`} className="btn sm">Packing list</a>
                  <a href={`/goods/${d.id}/challan`} className="btn sm">Delivery challan</a>
                  <a href={`/goods/${d.id}/export`} className="btn sm">Export papers</a>
                  {!d.invoicedAt && <button type="button" className="btn sm ghost" disabled={pending} onClick={() => cancel(d.id)}>Cancel</button>}
                </span>
              </div>
              <ol className="steps mt-2" aria-label="Dispatch steps">
                {STEPS.map((s, i) => (
                  <li key={s}><span className={done[i] ? "chip ok" : i === next ? (i === 1 && invoiceLate) || (i === 4 && grnLate) ? "chip bad" : "chip warn" : "chip"}>{done[i] ? "✓ " : ""}{i === 2 && !d.ewayNo && d.ewaySkip ? "No e-way bill needed" : s}</span></li>
                ))}
              </ol>
              <p className="muted mt-1 text-[13px]">{d.lines.map((l) => `${l.style} ${qty(l.qty)} ${unitOfStyle.get(l.style) ?? "pcs"} at ${money(l.purchaseRate)}`).join(" · ")}</p>

              <Copies d={d} pending={pending} onAttach={(kind, file) => attach(d.id, kind, file)} />

              {d.invoicedAt && (
                <p className="mt-2 text-[13px]">Invoice <b>{d.invoiceNo}</b>{shared.length > 0 && ` (one invoice with ${shared.map((i) => `part ${i + 1}`).join(" and ")})`}{d.invoiceTaxable != null && `: ${money(Math.round(d.invoiceTaxable + (d.invoiceGst ?? 0)))} with GST${shared.length ? " for this part" : ""}`}, made {dayTimeAt(new Date(d.invoicedAt))}.
                  {belowCost(d.purchaseTaxable, d.invoiceTaxable) > 0 && !shared.length && (
                    <span className="mt-1 block font-semibold text-bad" role="status">
                      {money(belowCost(d.purchaseTaxable, d.invoiceTaxable))} below the factory bill of {money(Math.round(d.purchaseTaxable))} before GST. Check the amount and the invoice number.
                    </span>
                  )}
                </p>
              )}
              {d.ewayNo && (
                <p className="text-[13px]">E-way bill <b className="num">{d.ewayNo}</b>{d.ewayDate && ` of ${day(d.ewayDate)}`}{d.ewayValidUntil && `, valid till ${day(d.ewayValidUntil)}`}{d.ewayFromTally && ", from Tally"}. {d.ewayUrl && <a className="link" href={d.ewayUrl} target="_blank" rel="noreferrer">Open</a>}</p>
              )}
              {!d.ewayNo && d.ewaySkip && (
                <EwayNote d={d} rules={eway} pending={pending} onPick={(action, value) => step(d.id, () => setDispatchEway(orderId, d.id, action, value))} />
              )}
              {d.shippedAt && (
                <div className="text-[13px]">
                  Shipped by {d.transporter}{d.vehicleNo && ` (${d.vehicleNo})`}, LR <b>{d.lrNo}</b>{d.lrDate && ` of ${day(d.lrDate)}`}{d.cartons && `, ${d.cartons} cartons`}. {d.lrUrl && <a className="link" href={d.lrUrl} target="_blank" rel="noreferrer">LR copy</a>}
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {d.photoUrls.map((u) => (
                      // eslint-disable-next-line @next/next/no-img-element
                      <a key={u} href={u} target="_blank" rel="noreferrer"><img src={u} alt="Goods photo" className="h-16 w-16 rounded-md object-cover" /></a>
                    ))}
                  </div>
                </div>
              )}
              {d.grnAt && (
                <p className="text-[13px]">GRN: buyer received <b className="num">{qty(d.grnQty)}</b> of {qty(pcs)} {unit}{d.grnNotes && ` (${d.grnNotes})`}. {d.grnUrl && <a className="link" href={d.grnUrl} target="_blank" rel="noreferrer">GRN report</a>}</p>
              )}

              {/* Each dispatch goes on to its next step even once the order is shipped or cancelled: the goods are already on their way. */}
              {next === 1 && <InvoiceStep d={d} unit={unit} bills={tally.sales} buyerInTally={tally.buyerInTally} today={today} late={invoiceLate} pending={pending} onSave={(v) => step(d.id, () => recordDispatchInvoice(orderId, d.id, v))} />}
              {next === 2 && <EwayStep d={d} rules={eway} invoiceNo={d.invoiceNo ?? ""} today={today} pending={pending}
                onPick={(action, value) => step(d.id, () => setDispatchEway(orderId, d.id, action, value))} onSave={(v, file) => step(d.id, async (folder) => recordEwayBill(orderId, d.id, { ...v, path: await uploadDoc(folder, file) }))} />}
              {next === 3 && <ShipStep today={today} pending={pending} qcBlock={owner ? [] : d.qcNotPassed ?? []} onSave={(v, lr, photos) => step(d.id, async (folder) => recordShipping(orderId, d.id, { ...v, lr_path: await uploadDoc(folder, lr), photos: await uploadPhotos(folder, photos) }))} />}
              {next === 4 && <GrnStep d={d} pcs={pcs} unit={unit} late={grnLate} pending={pending} onSave={(v, file) => step(d.id, async (folder) => recordGrn(orderId, d.id, { ...v, path: await uploadDoc(folder, file) }))} />}
              {error[d.id] && <p className="mt-2 text-[13px] font-semibold text-bad" role="alert">{error[d.id]}</p>}
            </article>
          );
        })}
      </div>
      <details className="howto mt-4 border-t border-line pt-3">
        <summary>How dispatch works</summary>
        <p>Purchase from the factory, then invoice the buyer within 4 hours, add the e-way bill when the law needs one, ship with photos and the LR, and collect the buyer&apos;s GRN in time.</p>
        <p>An e-way bill is needed only when the invoice with GST is above the limit for where the goods go: {ewayLimitsLine(eway)} Limits checked {day(eway.checked_on)}; the owner keeps them on Goods.</p>
      </details>
    </section>
  );
}

const paise = (x: number) => Math.round(x * 100) / 100;
// Rupees with paise when there are any: ₹15,977.50, ₹3,35,528.
const rs = (x: number) => money(x);

type TallyBill = { no: string; date: string; amount: number; taken?: number; on?: string[] };

// Copies of the factory's bill and our sales invoice as printed from Tally (a PDF or a photo), kept on record.
// Either can be added or replaced at any time, even after Tally has filled in the numbers.
function Copies({ d, pending, onAttach }: { d: Dispatch; pending: boolean; onAttach: (kind: "bill" | "invoice", file: File) => void }) {
  const one = (kind: "bill" | "invoice", what: string, url: string | null) => (
    <span className="copy">
      {url ? <a className="link" href={url} target="_blank" rel="noreferrer">{what}</a> : <span className="muted">{what}: none yet</span>}
      <label className={`btn sm ${pending ? "disabled" : ""}`}>
        {url ? "Replace" : "Upload"}
        <input type="file" accept={DOC_ACCEPT} className="sr-only" disabled={pending} aria-label={`${url ? "Replace" : "Upload"} the ${what.toLowerCase()}`}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onAttach(kind, f); }} />
      </label>
    </span>
  );
  return (
    <div className="copies mt-2 text-[13px]" aria-label="Copies on record">
      {one("bill", "Factory bill copy", d.billUrl)}
      {one("invoice", "Sales invoice copy", d.invoiceUrl)}
    </div>
  );
}

// The foot of a GST bill: goods, GST, round off and the total.
function BillSum({ taxable, gst, rates, total, label }: { taxable: number; gst: number; rates: number[]; total: number; label: string }) {
  const off = paise(total - taxable - gst);
  return (
    <>
      <div><span>Value before GST</span><span>{rs(taxable)}</span></div>
      <div><span>{gstLabel(rates)}</span><span>{rs(gst)}</span></div>
      {off !== 0 && <div><span>Round off</span><span>{off > 0 ? "+" : "−"}{rs(Math.abs(off))}</span></div>}
      <div className="total"><span>{label}</span><span>{rs(total)}</span></div>
    </>
  );
}

// Whether the bill here comes to the bill in Tally.
function TallyMatch({ what, no, total, tally, none, fix }: {
  what: string; no: string; total: number; tally: TallyBill | undefined; none: string; fix?: React.ReactNode;
}) {
  if (!tally) return <p className="tally-match none">{none}</p>;
  // Part of the bill already on other orders: this one is checked against what is left.
  const taken = tally.taken ?? 0;
  const left = paise(tally.amount - taken);
  const diff = paise(left - total);
  const elsewhere = taken > 1 && tally.on?.length ? `${money(Math.round(taken))} of it is on ${tally.on.join(", ")}` : "";
  if (Math.abs(diff) <= 1) {
    return <p className="tally-match ok" role="status">✓ Matches {elsewhere ? "the rest of " : ""}{what.toLowerCase()} {no} in Tally{elsewhere && ` (${elsewhere})`}.</p>;
  }
  // A factory bill can cover goods on several orders, so less than the bill is fine: the rest goes on the other order.
  if (what === "Bill" && diff > 0) {
    return (
      <p className="tally-match none" role="status">
        Bill {tally.no} is {money(tally.amount)} in Tally{elsewhere && `, ${elsewhere}`}. {rs(diff)} of it is still on no order. If that is for another order, record it there with the same bill number.
      </p>
    );
  }
  if (elsewhere) {
    return (
      <div className="tally-match bad" role="alert">
        <p>Bill {tally.no} is <b>{money(tally.amount)}</b> in Tally and {elsewhere}, so <b>{money(left)}</b> is left. This comes to {rs(-diff)} more.</p>
        {typeof fix === "string" ? <p className="mt-0.5">{fix}</p> : fix}
      </div>
    );
  }
  return (
    <div className="tally-match bad" role="alert">
      <p>{what} {tally.no} is <b>{money(tally.amount)}</b> in Tally, {rs(Math.abs(diff))} {diff > 0 ? "more" : "less"} than this.</p>
      {typeof fix === "string" ? <p className="mt-0.5">{fix}</p> : fix}
    </div>
  );
}

function PurchaseForm({ p, setP: put, blank, factories, ship, bills, today, pending, copy, setCopy, error, bad, setBad, onSubmit, onClose }: {
  p: PurchaseInput; setP: (p: PurchaseInput) => void; blank: (f?: DispatchFactory) => PurchaseInput; factories: DispatchFactory[]; ship: ShipLine[];
  bills: TallyBills["purchases"]; today: string; pending: boolean; copy: File | null; setCopy: (f: File | null) => void;
  error?: string; bad: Bad; setBad: (b: Bad) => void; onSubmit: (e: React.FormEvent) => void; onClose: () => void;
}) {
  // Typing into a box clears its message.
  const setP = (x: PurchaseInput) => { put(x); if (bad) setBad(null); };
  const factory = factories.find((f) => f.id === p.factory_id);
  // The factory's bills in Tally aren't listed: the typed number is only checked against them.
  const mine = bills.filter((b) => b.factory_id === p.factory_id);
  const tally = mine.find((b) => b.no.toLowerCase() === p.bill_no.trim().toLowerCase());
  const bill = garmentBill(p.lines.map((l) => ({ qty: n(l.qty), rate: n(l.purchase_rate) })));
  return (
    <form noValidate onSubmit={onSubmit} className="mb-4 flex flex-col gap-4 rounded-[10px] border border-line p-3">
      <div className="row">
        <h3 className="font-semibold">{ship.some((l) => l.bought > 0) ? "Next part: the factory\u2019s bill" : "Purchase: the factory\u2019s bill"}</h3>
        {factories.length === 1 && <span className="muted text-[13px]">from {factories[0].name}</span>}
      </div>
      {factories.length > 1 && (
        <label className="field max-w-[320px]">
          <span>Factory <i>*</i></span>
          <select className="inp" value={p.factory_id} onChange={(e) => { setP(blank(factories.find((f) => f.id === e.target.value))); }} aria-label="Purchase factory" {...mark(bad, "factory_id")}>
            <option value="">Pick the factory</option>
            {factories.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          <Under bad={bad} k="factory_id" />
        </label>
      )}
      {factory && (
        <div className="fgrid">
          <label className="field">
            <span>Bill number <i>*</i></span>
            <input className="inp" value={p.bill_no} onChange={(e) => setP({ ...p, bill_no: e.target.value })} aria-label="Factory bill number" placeholder="As printed on the bill" {...mark(bad, "bill_no")} />
            <Under bad={bad} k="bill_no" />
          </label>
          <label className="field">
            <span>Bill date <i>*</i></span>
            <input className="inp" type="date" max={today} value={p.bill_date} onChange={(e) => setP({ ...p, bill_date: e.target.value })} aria-label="Factory bill date" {...mark(bad, "bill_date")} />
            <Under bad={bad} k="bill_date" />
          </label>
          <label className="field">
            <span>Copy of the bill</span>
            <input className="inp" type="file" accept={DOC_ACCEPT} onChange={(e) => { setCopy(e.target.files?.[0] ?? null); if (bad) setBad(null); }} aria-label="Copy of the factory bill" {...mark(bad, "bill_copy")} />
            {bad?.k === "bill_copy" ? <Under bad={bad} k="bill_copy" /> : <small>{copy ? copy.name : "PDF or photo, for the record. You can add it later too."}</small>}
          </label>
        </div>
      )}
      {factory && (
        <div>
          <p className="mb-1.5 text-[12.5px] font-medium">What the bill is for</p>
          <div className="bill-lines">
            <div className="bill-line hidden text-[12px] text-muted sm:grid" aria-hidden><span>Style</span><span>{boughtLabel(unitOver(p.lines.map((l) => ship.find((x) => x.id === l.line_id)?.unit ?? "pcs")))}</span><span>Purchase rate ₹</span><span>Sale rate ₹</span></div>
            {p.lines.map((l, i) => {
              const line = factory.lines.find((x) => x.id === l.line_id);
              // Rates keep only the amount ("Rs. 1,250.50" pasted from a bill is 1250.50); quantities only digits and a dot.
              const set = (k: "qty" | "purchase_rate" | "sale_rate", v: string) =>
                setP({ ...p, lines: p.lines.map((x, j) => (j === i ? { ...x, [k]: k === "qty" ? latinDigits(v).replace(/[^\d.]/g, "") : amountText(v) } : x)) });
              const sh = ship.find((x) => x.id === l.line_id);
              const left = sh ? sh.ordered - sh.bought : 0;
              const over = sh && n(l.qty) > Math.max(0, left) ? n(l.qty) - Math.max(0, left) : 0;
              return (
                <div key={l.line_id} className="bill-line">
                  <div className="who">
                    <b className="code">{line?.style}{line?.colour && <span className="muted font-normal"> · {line.colour}</span>}</b>
                    <span className="muted text-[12px]">
                      {!sh?.bought ? `${qty(line?.qty)} ordered` : left > 0 ? `${qty(sh.bought)} of ${qty(sh.ordered)} bought · ${qty(left)} left` : `All ${qty(sh.ordered)} bought`}
                    </span>
                    {over > 0 && <span className="text-[12px] font-semibold text-warn">{qty(over)} more than ordered</span>}
                  </div>
                  <label><span className="sm:hidden">{boughtLabel(sh?.unit ?? "pcs")}</span><input className="inp" inputMode="numeric" value={l.qty} onChange={(e) => set("qty", e.target.value)} aria-label={`${line?.style} ${boughtLabel(sh?.unit ?? "pcs").toLowerCase()}`} {...mark(bad, `qty-${i}`)} /></label>
                  <label><span className="sm:hidden">Purchase rate ₹</span><input className="inp" inputMode="decimal" value={l.purchase_rate} onChange={(e) => set("purchase_rate", e.target.value)} aria-label={`${line?.style} purchase rate`} {...mark(bad, `rate-${i}`)} /></label>
                  <label><span className="sm:hidden">Sale rate ₹</span><input className="inp" inputMode="decimal" value={l.sale_rate} onChange={(e) => set("sale_rate", e.target.value)} aria-label={`${line?.style} sale rate`} name={`sale-${i}`} /></label>
                  {/* On its own row under the style's boxes, so the three boxes stay in line. */}
                  {(bad?.k === `qty-${i}` || bad?.k === `rate-${i}`) && <small className="col-span-full text-[12px] text-bad sm:col-[2/-1]" role="alert">{bad.msg}</small>}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {factory && bill.taxable > 0 && (
        <div className="bill-sum" aria-label="Bill total">
          <BillSum taxable={bill.taxable} gst={bill.gst} rates={bill.rates} total={bill.total} label="Bill total" />
          <TallyMatch what="Bill" no={tally?.no ?? ""} total={bill.total} tally={tally}
            none={p.bill_no.trim() ? `Not in Tally yet. It links by itself once Accounts books bill ${p.bill_no.trim()} in Tally.` : "Enter the bill number to check it against Tally."}
            fix="Check the quantities and rates against the paper bill." />
        </div>
      )}
      <div>
        <div className="row">
          <button className="btn primary" disabled={pending || !factory}>{pending ? "Saving…" : "Save purchase"}</button>
          <button type="button" className="btn" onClick={onClose}>Close</button>
          {error && <span className="text-[13px] font-semibold text-bad" role="alert">{error}</span>}
        </div>
        <p className="muted mt-2 text-[13px]">GST is worked out for you: 5% on styles up to ₹2,500 a piece, 18% above. Saving starts the 4 hours to invoice the buyer.</p>
      </div>
    </form>
  );
}

function InvoiceStep({ d, unit, bills, buyerInTally, today, late, pending, onSave }: {
  d: Dispatch; unit: string; bills: TallyBills["sales"]; buyerInTally: boolean; today: string; late: boolean; pending: boolean;
  onSave: (v: { invoice_no: string; invoice_date: string; taxable: string }) => void;
}) {
  const pcs = d.lines.reduce((s, l) => s + l.qty, 0);
  const sale = d.lines.length && d.lines.every((l) => l.saleRate != null) ? garmentBill(d.lines.map((l) => ({ qty: l.qty, rate: l.saleRate ?? 0 }))) : null;
  const [v, setV] = useState({ invoice_no: "", invoice_date: today, taxable: sale?.taxable ? String(sale.taxable) : "" });
  // The invoice comes from Tally by itself when the buyer is in Tally and the sale rates are known; typing is the fallback.
  const auto = buyerInTally && !!sale && sale.taxable > 0;
  const [manual, setManual] = useState(false);
  const [bad, setBad] = useState<Bad>(null);
  // An amount below the factory bill is saved only after a second tap.
  const [lossOk, setLossOk] = useState(false);
  const put = (k: keyof typeof v, x: string) => { setV({ ...v, [k]: k === "taxable" ? amountText(x) : x }); setBad((b) => (b?.k === k ? null : b)); if (k === "taxable") setLossOk(false); };
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    const no = (k: string, msg: string) => { setBad({ k, msg }); point(form, k); };
    if (!v.invoice_no.trim()) return no("invoice_no", "Enter the invoice number from Tally.");
    if (!isDate(v.invoice_date)) return no("invoice_date", "Enter the invoice date.");
    if (v.invoice_date > today) return no("invoice_date", "The invoice date can\u2019t be after today.");
    if (!(n(v.taxable) > 0)) return no("taxable", "Enter the invoice value before GST.");
    if (belowCost(d.purchaseTaxable, n(v.taxable)) > 0 && !lossOk) {
      setLossOk(true);
      return no("taxable", `This is ${money(belowCost(d.purchaseTaxable, n(v.taxable)))} below the factory bill of ${money(Math.round(d.purchaseTaxable))}. Check it, then tap Save again if it is right.`);
    }
    setBad(null);
    onSave(v);
  }
  const due = (
    <p className={`text-[13px] font-semibold ${late ? "text-bad" : "text-warn"}`}>
      {late ? `Emergency: the invoice was due by ${dayTimeAt(new Date(d.invoiceDueAt))}.` : `Invoice the buyer by ${dayTimeAt(new Date(d.invoiceDueAt))}.`}
    </p>
  );
  if (auto && !manual) {
    return (
      <div className="mt-3 flex flex-col gap-3 rounded-[10px] bg-surface-2 p-3">
        {due}
        <div className="tally-wait" role="status">
          <div className="say">
            <b><span className="dot" aria-hidden />Waiting for the invoice from Tally</b>
            <span>Make the sales invoice in Tally for <b className="num">{rs(sale.total)}</b>, with its e-way bill.</span>
            <span className="muted text-[13px]">The app picks up its number, date and e-way bill by itself, within about 15 minutes while Tally is open on the office PC. It then goes into Payments.</span>
          </div>
          <div className="bill-sum" aria-label="Invoice total">
            <BillSum taxable={sale.taxable} gst={sale.gst} rates={sale.rates} total={sale.total} label="Invoice total" />
          </div>
        </div>
        <button type="button" className="btn sm self-start" onClick={() => setManual(true)}>Enter it by hand instead</button>
      </div>
    );
  }
  const taxable = n(v.taxable);
  // The same as the database: the styles' own GST rates when every sale rate is known, else the average piece's.
  const ratio = sale && sale.taxable > 0 ? sale.gst / sale.taxable : gstRate(taxable / Math.max(pcs, 1));
  const rates = sale && sale.taxable > 0 ? sale.rates : [gstRate(taxable / Math.max(pcs, 1))];
  const gst = paise(taxable * ratio);
  const tally = bills.find((b) => b.no.toLowerCase() === v.invoice_no.trim().toLowerCase());
  const off = tally ? Math.abs(tally.amount - (taxable + gst)) > 1 : false;
  const total = tally && !off ? tally.amount : Math.round(taxable + gst);
  return (
    <form noValidate className="mt-3 flex flex-col gap-3 rounded-[10px] bg-surface-2 p-3" onSubmit={submit}>
      {due}
      {!buyerInTally && <p className="muted text-[13px]">This buyer has no ledger in Tally yet, so enter the invoice here once it&apos;s made.</p>}
      <div className="fgrid">
        <label className="field"><span>Tally invoice number <i>*</i></span><input className="inp" value={v.invoice_no} onChange={(e) => put("invoice_no", e.target.value)} aria-label="Invoice number" placeholder="SPL/26-27/…" {...mark(bad, "invoice_no")} /><Under bad={bad} k="invoice_no" /></label>
        <label className="field"><span>Invoice date <i>*</i></span><input className="inp" type="date" max={today} value={v.invoice_date} onChange={(e) => put("invoice_date", e.target.value)} aria-label="Invoice date" {...mark(bad, "invoice_date")} /><Under bad={bad} k="invoice_date" /></label>
        <label className="field">
          <span>Value before GST ₹ <i>*</i></span>
          <input className="inp" inputMode="decimal" value={v.taxable} onChange={(e) => put("taxable", e.target.value)} aria-label="Invoice value before GST" {...mark(bad, "taxable")} />
          {bad?.k === "taxable" ? <Under bad={bad} k="taxable" /> : <small>{sale ? `${qty(pcs)} ${unit} at the sale rates.` : "Quantity times the sale rate."}</small>}
        </label>
      </div>
      {taxable > 0 && (
        <div className="bill-sum" aria-label="Invoice total">
          <BillSum taxable={taxable} gst={gst} rates={rates} total={total} label="Invoice total" />
          <TallyMatch what="Invoice" no={tally?.no ?? ""} total={taxable + gst} tally={tally}
            none={v.invoice_no.trim() ? "Not in Tally yet: make it in Tally with its e-way bill, so the e-way bill fills in by itself." : "Enter the invoice number from Tally."}
            fix={tally && <button type="button" className="btn sm mt-1.5" onClick={() => setV({ ...v, taxable: String(paise(tally.amount / (1 + ratio))) })}>Use Tally&apos;s value</button>} />
        </div>
      )}
      <div className="row">
        <button className="btn primary" disabled={pending || off}>{pending ? "Saving…" : "Save invoice"}</button>
        {auto && <button type="button" className="btn" onClick={() => setManual(false)}>Wait for Tally instead</button>}
        <span className="muted text-[13px]">It also goes into Payments{tally?.eway ? `, with e-way bill ${tally.eway}` : ""}.</span>
      </div>
    </form>
  );
}

// The e-way bill comes from Tally with invoice invoiceNo. Typing it in is for when Tally hasn't synced yet.
type EwayPick = (action: "zone" | "needed" | "not_needed" | "auto", value?: string) => void;

// Where the lot goes decides the limit; the buyer keeps the answer for its next lot.
function ZonePick({ d, rules, pending, onPick }: { d: Dispatch; rules: EwayRules; pending: boolean; onPick: EwayPick }) {
  const zone = d.ewayZone ?? "other_state";
  return (
    <label className="field mt-2 max-w-[320px]"><span>Where are these goods going?</span>
      <select className="inp" value={zone} disabled={pending} onChange={(e) => onPick("zone", e.target.value)}>
        {EWAY_ZONES.map((z) => <option key={z} value={z}>{zoneLabel(z, rules)}</option>)}
      </select>
    </label>
  );
}

// A lot that needed no e-way bill: why, and the merchandiser's way back if one is needed after all.
function EwayNote({ d, rules, pending, onPick }: { d: Dispatch; rules: EwayRules; pending: boolean; onPick: EwayPick }) {
  return (
    <div className="mt-1 text-[13px]">
      <p>No e-way bill needed. <span className="muted">{(d.ewaySkip ?? "").replace(/^Not required: (.)/, (_, c: string) => c.toUpperCase())}</span></p>
      {!d.shippedAt && (
        <>
          {!d.ewaySkipByHand && <ZonePick d={d} rules={rules} pending={pending} onPick={onPick} />}
          <button type="button" className="btn sm ghost mt-2" disabled={pending} onClick={() => onPick("needed")}>It needs an e-way bill</button>
        </>
      )}
    </div>
  );
}

function EwayStep({ d, rules, invoiceNo, today, pending, onPick, onSave }: {
  d: Dispatch; rules: EwayRules; invoiceNo: string; today: string; pending: boolean; onPick: EwayPick;
  onSave: (v: { no: string; date: string; valid_until: string }, file: File) => void;
}) {
  const [skipping, setSkipping] = useState(false);
  const [reason, setReason] = useState("");
  const why = d.ewayNeeded ? "Asked for by hand, whatever the value." : d.ewayValue != null ? ewayWhy(d.ewayValue, d.ewayZone, rules) : "";
  return (
    <>
      <div className="mt-3 text-[13px]">
        {why && <p>{why}</p>}
        {d.ewayNeeded ? (
          <button type="button" className="btn sm ghost mt-2" disabled={pending} onClick={() => onPick("auto")}>Go by the value instead</button>
        ) : (
          <ZonePick d={d} rules={rules} pending={pending} onPick={onPick} />
        )}
      </div>
      <EwayEntry invoiceNo={invoiceNo} today={today} pending={pending} onSave={onSave} />
      {!skipping ? (
        <button type="button" className="link mt-2 block text-[13px]" onClick={() => setSkipping(true)}>No e-way bill needed for another reason?</button>
      ) : (
        <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); onPick("not_needed", reason); }}>
          <label className="field grow"><span>Why no e-way bill?</span>
            <input className="inp" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="For example: goods going to the airport under customs" aria-label="Why no e-way bill" /></label>
          <button className="btn sm" disabled={pending || reason.trim().length < 5}>Save</button>
          <button type="button" className="btn sm ghost" onClick={() => setSkipping(false)}>Cancel</button>
        </form>
      )}
    </>
  );
}

function EwayEntry({ invoiceNo, today, pending, onSave }: {
  invoiceNo: string; today: string; pending: boolean; onSave: (v: { no: string; date: string; valid_until: string }, file: File) => void;
}) {
  const [byHand, setByHand] = useState(false);
  const [v, setV] = useState({ no: "", date: today, valid_until: "" });
  const [file, setFile] = useState<File | null>(null);
  const [bad, setBad] = useState<Bad>(null);
  // Typing into a box clears its own message.
  const box = { no: "eway_no", date: "eway_date", valid_until: "eway_valid" } as const;
  const put = (k: keyof typeof v, x: string) => { setV({ ...v, [k]: x }); setBad((b) => (b?.k === box[k] ? null : b)); };
  if (!byHand) {
    return (
      <div className="mt-3 rounded-[10px] bg-surface-2 p-3 text-[13px]">
        <p className="font-semibold text-warn">Waiting for the e-way bill of invoice {invoiceNo} from Tally.</p>
        <p className="muted mt-1">It fills in here by itself once Tally has made it and the app reads Tally.</p>
        <button type="button" className="btn sm mt-2" onClick={() => setByHand(true)}>Enter it by hand instead</button>
      </div>
    );
  }
  return (
    <form noValidate className="mt-3 rounded-[10px] bg-surface-2 p-3" onSubmit={(e) => {
      e.preventDefault();
      // The same checks as the server, before the copy is uploaded, so a refused form leaves no file behind.
      const form = e.currentTarget;
      const no = (k: string, msg: string) => { setBad({ k, msg }); point(form, k); };
      const digitsOnly = v.no.replace(/\s/g, "");
      if (!/^\d{12}$/.test(digitsOnly)) return no("eway_no", digitsOnly ? `An e-way bill number has 12 digits; this has ${digitsOnly.replace(/\D/g, "").length}.` : "Enter the e-way bill number.");
      if (!isDate(v.date)) return no("eway_date", "Enter the e-way bill date.");
      if (v.date > today) return no("eway_date", "The e-way bill date can\u2019t be after today.");
      if (v.valid_until && v.valid_until < v.date) return no("eway_valid", "Valid till can\u2019t be before the e-way bill date.");
      if (!file) return no("eway_copy", "Attach the e-way bill.");
      setBad(null);
      onSave(v, file);
    }}>
      <p className="mb-2 text-[13px] font-semibold text-warn">Enter the e-way bill for invoice {invoiceNo} and attach its copy.</p>
      <div className="fgrid">
        <label className="field"><span>E-way bill number <i>*</i></span><input className="inp" inputMode="numeric" value={v.no} onChange={(e) => put("no", e.target.value)} aria-label="E-way bill number" placeholder="12 digits" {...mark(bad, "eway_no")} /><Under bad={bad} k="eway_no" /></label>
        <label className="field"><span>Date <i>*</i></span><input className="inp" type="date" max={today} value={v.date} onChange={(e) => put("date", e.target.value)} aria-label="E-way bill date" {...mark(bad, "eway_date")} /><Under bad={bad} k="eway_date" /></label>
        <label className="field"><span>Valid till</span><input className="inp" type="date" min={v.date || undefined} value={v.valid_until} onChange={(e) => put("valid_until", e.target.value)} aria-label="E-way bill valid till" {...mark(bad, "eway_valid")} /><Under bad={bad} k="eway_valid" /></label>
        <label className="field"><span>E-way bill copy <i>*</i></span><input className="inp" type="file" accept={DOC_ACCEPT} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setBad((b) => (b?.k === "eway_copy" ? null : b)); }} aria-label="E-way bill copy" {...mark(bad, "eway_copy")} /><Under bad={bad} k="eway_copy" /></label>
      </div>
      <div className="row mt-3">
        <button className="btn primary" disabled={pending}>{pending ? "Saving…" : "Save e-way bill"}</button>
      </div>
    </form>
  );
}

function ShipStep({ today, pending, qcBlock, onSave }: {
  today: string; pending: boolean; qcBlock: string[]; onSave: (v: Omit<ShippingInput, "lr_path" | "photos">, lr: File, photos: File[]) => void;
}) {
  const [v, setV] = useState({ transporter: "", vehicle_no: "", lr_no: "", lr_date: today, cartons: "" });
  const [lr, setLr] = useState<File | null>(null);
  const [photos, setPhotos] = useState<File[]>([]);
  const [err, setErr] = useState("");
  const [bad, setBad] = useState<Bad>(null);
  const put = (k: keyof typeof v, x: string) => { setV({ ...v, [k]: x }); setBad((b) => (b?.k === k ? null : b)); };
  function submit(e: React.FormEvent) {
    e.preventDefault();
    // The same checks as the server, before anything is uploaded, so a refused form leaves no files behind.
    // A blocked QC is about the whole dispatch, so it stays by the button; the rest go under their own box, in screen order.
    if (qcBlock.length) return setErr(`The latest final QC for ${qcBlock.join(", ")} is not a pass, so these goods can't ship yet. Quality records a passed re-check in the QC tab (or cancels a check entered with the wrong date).`);
    setErr("");
    const form = e.currentTarget as HTMLFormElement;
    const no = (k: string, msg: string) => { setBad({ k, msg }); point(form, k); };
    if (!v.transporter.trim()) return no("transporter", "Enter the transporter.");
    if (!v.lr_no.trim()) return no("lr_no", "Enter the LR number.");
    if (!isDate(v.lr_date)) return no("lr_date", "Enter the LR date.");
    if (v.lr_date > today) return no("lr_date", "The LR date can\u2019t be after today.");
    const cartons = digits(v.cartons);
    if (cartons !== "" && !(Number.isInteger(Number(cartons)) && Number(cartons) > 0)) return no("cartons", "Cartons must be a whole number.");
    if (!lr) return no("lr_copy", "Attach the LR copy.");
    if (!photos.length) return no("photos", "Add photos of the goods.");
    setBad(null);
    onSave(v, lr, photos);
  }
  return (
    <form noValidate className="mt-3 rounded-[10px] bg-surface-2 p-3" onSubmit={submit}>
      <p className="mb-2 text-[13px] font-semibold text-warn">Before the goods leave: photos of the packed goods, the transporter and the LR.</p>
      <div className="fgrid">
        <label className="field"><span>Transporter <i>*</i></span><input className="inp" value={v.transporter} onChange={(e) => put("transporter", e.target.value)} aria-label="Transporter" {...mark(bad, "transporter")} /><Under bad={bad} k="transporter" /></label>
        <label className="field"><span>Vehicle number</span><input className="inp" value={v.vehicle_no} onChange={(e) => put("vehicle_no", e.target.value)} aria-label="Vehicle number" /></label>
        <label className="field"><span>LR number <i>*</i></span><input className="inp" value={v.lr_no} onChange={(e) => put("lr_no", e.target.value)} aria-label="LR number" {...mark(bad, "lr_no")} /><Under bad={bad} k="lr_no" /></label>
        <label className="field"><span>LR date <i>*</i></span><input className="inp" type="date" max={today} value={v.lr_date} onChange={(e) => put("lr_date", e.target.value)} aria-label="LR date" {...mark(bad, "lr_date")} /><Under bad={bad} k="lr_date" /></label>
        <label className="field"><span>Cartons</span><input className="inp" inputMode="numeric" value={v.cartons} onChange={(e) => put("cartons", e.target.value)} aria-label="Cartons" {...mark(bad, "cartons")} /><Under bad={bad} k="cartons" /></label>
        <label className="field"><span>LR copy <i>*</i></span><input className="inp" type="file" accept={DOC_ACCEPT} onChange={(e) => { setLr(e.target.files?.[0] ?? null); setBad((b) => (b?.k === "lr_copy" ? null : b)); }} aria-label="LR copy" {...mark(bad, "lr_copy")} /><Under bad={bad} k="lr_copy" /></label>
        <label className="field">
          <span>Photos of the goods <i>*</i></span>
          <input className="inp" type="file" accept="image/*" multiple onChange={(e) => { setPhotos([...(e.target.files ?? [])]); setBad((b) => (b?.k === "photos" ? null : b)); }} aria-label="Photos of the goods" {...mark(bad, "photos")} />
          {bad?.k === "photos" ? <Under bad={bad} k="photos" /> : <small>{photos.length ? `${photos.length} ready` : "As many as you need."}</small>}
        </label>
      </div>
      <div className="row mt-3">
        <button className="btn primary" disabled={pending}>{pending ? "Uploading…" : "Save shipping"}</button>
        {err && <span className="text-[13px] font-semibold text-bad" role="alert">{err}</span>}
      </div>
    </form>
  );
}

function GrnStep({ d, pcs, unit, late, pending, onSave }: {
  d: Dispatch; pcs: number; unit: string; late: boolean; pending: boolean; onSave: (v: { received_qty: string; notes: string }, file: File) => void;
}) {
  const [v, setV] = useState({ received_qty: String(pcs), notes: "" });
  const [file, setFile] = useState<File | null>(null);
  const [bad, setBad] = useState<Bad>(null);
  return (
    <form noValidate className="mt-3 rounded-[10px] bg-surface-2 p-3" onSubmit={(e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const no = (k: string, msg: string) => { setBad({ k, msg }); point(form, k); };
      if (!file) return no("grn_copy", "Attach the GRN report.");
      // The same check as the server, before the report is uploaded.
      const q = digits(v.received_qty);
      if (q === "" || !Number.isInteger(Number(q)) || Number(q) < 0) return no("received_qty", `Enter the ${unit === "m" ? "metres" : "pieces"} the buyer received, as a whole number.`);
      setBad(null);
      onSave(v, file);
    }}>
      <p className={`mb-2 text-[13px] font-semibold ${late ? "text-bad" : "text-warn"}`}>
        {late ? `GRN overdue: it was due ${day(d.grnDueOn)}.` : `Get the buyer's GRN report by ${day(d.grnDueOn)}.`}
      </p>
      <div className="fgrid">
        <label className="field"><span>GRN report <i>*</i></span><input className="inp" type="file" accept={DOC_ACCEPT} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setBad((b) => (b?.k === "grn_copy" ? null : b)); }} aria-label="GRN report" {...mark(bad, "grn_copy")} /><Under bad={bad} k="grn_copy" /></label>
        <label className="field"><span>{unit === "m" ? "Metres" : "Pieces"} received <i>*</i></span><input className="inp" inputMode="numeric" value={v.received_qty} onChange={(e) => { setV({ ...v, received_qty: e.target.value }); setBad((b) => (b?.k === "received_qty" ? null : b)); }} aria-label={`${unit === "m" ? "Metres" : "Pieces"} received`} {...mark(bad, "received_qty")} /><Under bad={bad} k="received_qty" /></label>
        <label className="field"><span>Shortages or remarks</span><input className="inp" value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} aria-label="GRN remarks" /></label>
      </div>
      <div className="row mt-3">
        <button className="btn primary" disabled={pending}>{pending ? "Uploading…" : "Save GRN"}</button>
      </div>
    </form>
  );
}

// Where the order's pieces are, style by style, and what is left to send. An order whose rest won't go
// (the buyer took less, or the factory can't make it) is closed short here, with the reason.
function ShipSummary({ orderId, orderNo, ship, open, closedShort, pending, start, onRefresh }: {
  orderId: string; orderNo: string; ship: ShipLine[]; open: boolean; closedShort: { at: string; reason: string; by: string } | null;
  pending: boolean; start: React.TransitionStartFunction; onRefresh: () => void;
}) {
  const [closing, setClosing] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState("");
  const unit = unitOver(ship.map((l) => l.unit));
  const ordered = ship.reduce((t, l) => t + l.ordered, 0);
  const shipped = ship.reduce((t, l) => t + l.shipped, 0);
  const billed = ship.reduce((t, l) => t + l.billed, 0);
  const unbilled = ship.reduce((t, l) => t + Math.max(0, l.ordered - l.billed), 0);
  const toShip = ship.reduce((t, l) => t + Math.max(0, l.ordered - l.shipped), 0);
  // Of what is still to ship: pieces already bought on a dispatch on its way, and the rest not bought yet.
  const moving = ship.reduce((t, l) => t + Math.max(0, Math.min(l.ordered, l.bought) - l.shipped), 0);
  function close(e: React.FormEvent) {
    e.preventDefault();
    if (!reason.trim()) return setErr("Say why the rest won't be sent.");
    setErr("");
    start(async () => {
      const res = await closeShort(orderId, reason);
      if (res.error) return setErr(res.error);
      setClosing(false);
      onRefresh();
    });
  }
  return (
    <div className="ship-sum mb-3" aria-label="Pieces shipped">
      <div className="row">
        <b className="text-[14px]">{toShip === 0 ? `All ${qty(ordered)} ${unit} shipped` : `${qty(shipped)} of ${qty(ordered)} ${unit} shipped`}</b>
        {closedShort ? <span className="chip warn">Closed short</span> : toShip > moving && shipped > 0 ? <span className="chip info">{qty(toShip - moving)} to send</span>
          : moving > 0 && shipped > 0 ? <span className="chip info">{qty(moving)} on the way</span> : null}
      </div>
      <ul className="ship-lines">
        {ship.map((l) => (
          <li key={l.id}>
            <span className="code">{l.style}{l.colour && <span className="muted font-normal"> · {l.colour}</span>}</span>
            <span className="bar" aria-hidden><i className="ok" style={{ width: `${Math.min(100, (100 * l.shipped) / Math.max(1, l.ordered))}%` }} /></span>
            <span className="num text-[13px]">
              {qty(l.shipped)}/{qty(l.ordered)}
              {l.bought > l.shipped && <span className="muted"> · {qty(l.bought - l.shipped)} on the way</span>}
            </span>
          </li>
        ))}
      </ul>
      {closedShort && (
        <p className="mt-2 text-[13px]">Closed short with {qty(billed)} of {qty(ordered)} {unit} by {closedShort.by}, {dayTimeAt(new Date(closedShort.at))}: {closedShort.reason}</p>
      )}
      {open && unbilled > 0 && billed > 0 && !closing && (
        <div className="row mt-2">
          <p className="muted grow text-[13px]">The order stays open until the rest is sent. If the rest won&apos;t go, close it short with the quantity shipped.</p>
          <button type="button" className="btn sm" onClick={() => setClosing(true)}>Close short</button>
        </div>
      )}
      {open && closing && (
        <form className="mt-3 flex flex-col gap-2 rounded-[10px] bg-surface-2 p-3" onSubmit={close}>
          <p className="text-[13px] font-semibold text-warn">Close {orderNo} with {qty(billed)} of {qty(ordered)} {unit}? The other {qty(unbilled)} won&apos;t be sent.</p>
          <label className="field">
            <span>Why <i>*</i></span>
            <input className="inp" value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Why the rest won't be sent" placeholder="For example: buyer accepted 579 pcs" autoFocus />
          </label>
          <div className="row">
            <button className="btn primary" disabled={pending}>{pending ? "Closing…" : "Close short"}</button>
            <button type="button" className="btn" onClick={() => { setClosing(false); setErr(""); }}>Keep open</button>
            {err && <span className="text-[13px] font-semibold text-bad" role="alert">{err}</span>}
          </div>
          <p className="muted text-[12px]">The order is marked shipped and the owner sees the reason in the morning brief. Opening it again later undoes this.</p>
        </form>
      )}
    </div>
  );
}
