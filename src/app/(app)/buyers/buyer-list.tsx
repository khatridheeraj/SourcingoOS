"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { Buyer } from "@/lib/data";
import { saveBuyer, type BuyerInput } from "./actions";
import { BuyerLink } from "./buyer-link";
import { GrnDays } from "./grn-days";

const blank: BuyerInput = { code: "", realName: "", city: "", notes: "", active: true, senders: "" };

// senders: each buyer's known PO senders, given to the owner only.
// scores: how complete each buyer's details are (null without Buyer details).
export function BuyerList({ buyers, owner, openOrders, senders, scores }: {
  buyers: Buyer[]; owner: boolean; openOrders: Record<string, number>; senders: Record<string, string[]>;
  scores: Record<string, { pct: number; ready: boolean; missing: number }> | null;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<BuyerInput | null>(null);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  // "Add buyer" sits in the page header, like every page's main action; it opens the form here.
  useEffect(() => {
    const open = () => { setEditing(blank); setError(""); };
    window.addEventListener("sourcingo:add-buyer", open);
    return () => window.removeEventListener("sourcingo:add-buyer", open);
  }, []);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setError("");
    start(async () => {
      const res = await saveBuyer(editing);
      if (res.error) {
        setError(res.error);
        // The buyer itself went in: the next Save changes it instead of adding it again.
        if (res.id) setEditing((e) => (e ? { ...e, id: res.id } : e));
      } else {
        // A new buyer goes straight to its record, to take its full details and papers.
        if (!editing.id && res.id) router.push(`/buyers/${res.id}?edit=1`);
        setEditing(null);
      }
    });
  }

  const set = (k: keyof BuyerInput) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    editing && setEditing({ ...editing, [k]: k === "active" && e.target instanceof HTMLInputElement ? e.target.checked : e.target.value });

  return (
    <div className="stack">
      {editing && (
        <form onSubmit={submit} className="panel stack">
          <h2 className="font-bold">{editing.id ? `Edit ${editing.realName || editing.code}` : "Add buyer"}</h2>
          <div className="fgrid">
            <label className="field"><span>Code <i>*</i></span>
              <input className="inp code" value={editing.code} onChange={set("code")} placeholder="BYR-OZ" required autoFocus />
              <small>Kept for later. Not shown for now.</small>
            </label>
            <label className="field"><span>Real name <i>*</i></span>
              <input className="inp" value={editing.realName} onChange={set("realName")} required />
              <small>What the team sees.</small>
            </label>
            <label className="field"><span>City</span><input className="inp" value={editing.city} onChange={set("city")} /></label>
            <label className="field"><span>Notes</span><input className="inp" value={editing.notes} onChange={set("notes")} /></label>
          </div>
          <label className="field"><span>Who sends their POs</span>
            <textarea className="inp" rows={2} value={editing.senders} onChange={set("senders")} placeholder="orders@buyer.com, @buyer.com" />
            <small>Email addresses, or @buyer.com for anyone at that company. Emailed POs from anyone else wait for you under Unknown sender. Only you see this.</small>
          </label>
          <label className="row text-[13px]"><input type="checkbox" checked={editing.active} onChange={set("active")} /> Active (shows when entering new orders)</label>
          {error && <div className="errbox" role="alert">{error}</div>}
          <div className="row">
            <button className="btn primary" disabled={pending}>{pending ? "Saving…" : "Save"}</button>
            <button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}

      {buyers.length === 0 ? (
        <div className="empty"><b>No buyers yet</b>{owner ? "Add your buyers, or send Claude the confirmed list." : "The owner adds buyers."}</div>
      ) : (
        <div className="table-wrap">
          <table className="tbl stack">
            <thead><tr><th>Name</th>{scores && <th>Details</th>}<th>Code</th><th>City</th><th className="r">Open orders</th><th>GRN within</th><th>Notes</th>{owner && <th>PO senders</th>}<th></th>{owner && <th></th>}</tr></thead>
            <tbody>
              {buyers.map((b) => (
                <tr key={b.id}>
                  <td className="font-semibold">{scores ? <Link className="link" href={`/buyers/${b.id}`}>{b.realName ?? b.code}</Link> : b.realName ?? <span className="muted">Not set</span>}</td>
                  {scores && (
                    <td data-label="Details">
                      {scores[b.id]?.ready ? <span className="text-ok text-[13px]">Ready</span>
                        : <Link href={`/buyers/${b.id}`} className="text-warn text-[13px] num">{scores[b.id]?.missing ?? 0} missing · {scores[b.id]?.pct ?? 0}%</Link>}
                    </td>
                  )}
                  <td className="code muted">{b.code}</td>
                  <td>{b.city}</td>
                  <td className="r num" data-label="Open orders">{openOrders[b.id] ?? 0}</td>
                  <td data-label="GRN within"><GrnDays buyerId={b.id} code={b.realName ?? b.code} value={b.grn_days} owner={owner} /></td>
                  <td className="muted">{b.notes}</td>
                  {owner && <td className="muted text-xs" data-label="PO senders">{(senders[b.id] ?? []).join(", ") || "None yet"}</td>}
                  <td>{!b.active ? <span className="chip">Inactive</span> : <BuyerLink buyerId={b.id} name={b.realName ?? b.code} />}</td>
                  {owner && (
                    <td className="r">
                      <button className="btn sm" onClick={() => { setError(""); setEditing({ id: b.id, code: b.code, realName: b.realName ?? "", city: b.city ?? "", notes: b.notes ?? "", active: b.active, senders: (senders[b.id] ?? []).join(", ") }); }}>Edit</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function AddBuyerButton() {
  return <button type="button" className="btn primary" onClick={() => window.dispatchEvent(new Event("sourcingo:add-buyer"))}>Add buyer</button>;
}
