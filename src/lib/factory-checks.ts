// Details that are filled in but look wrong, so they would quietly misdirect work later: the team's own inbox as a
// factory's email (its PO and reminders come back to us), one email or mobile shared by two factories, one photo
// uploaded as every paper, payment terms of 1 day, a branch typed where the bank's name goes. Found on 7 Dec 2026 in
// live data (Pradhan Fabrics, Shri Sita Ram). These never block anything and never change the data: the factory's
// page, the PO page and Your approvals say what looks wrong, and a person puts it right.
import { DOC_KINDS, stateOfCode } from "./factory-kyc.ts";

export type CheckFactory = {
  id: string; name: string; email: string | null; phone: string | null; gstin: string | null; pan: string | null;
  state: string | null; bank_name: string | null; bank_ifsc: string | null; pay_days: number | null;
};
// print: the stored file's fingerprint (eTag and size); two papers with the same print are the same file.
export type CheckPaper = { factory_id: string; kind: string; print: string | null };
export type CheckContext = { factories: CheckFactory[]; papers: CheckPaper[]; teamEmails: string[]; teamDomains: string[] };

// The bank behind an IFSC's first four letters, and a word its name always has.
const BANKS: Record<string, [string, RegExp]> = {
  SBIN: ["State Bank of India", /state bank|\bsbi\b/i], HDFC: ["HDFC Bank", /hdfc/i], ICIC: ["ICICI Bank", /icici/i],
  UTIB: ["Axis Bank", /axis/i], KKBK: ["Kotak Mahindra Bank", /kotak/i], PUNB: ["Punjab National Bank", /punjab national|\bpnb\b/i],
  BARB: ["Bank of Baroda", /baroda|\bbob\b/i], CNRB: ["Canara Bank", /canara/i], UBIN: ["Union Bank of India", /union bank/i],
  BKID: ["Bank of India", /bank of india|\bboi\b/i], IDIB: ["Indian Bank", /indian bank/i], IOBA: ["Indian Overseas Bank", /overseas|\biob\b/i],
  CBIN: ["Central Bank of India", /central bank/i], MAHB: ["Bank of Maharashtra", /maharashtra/i], UCBA: ["UCO Bank", /\buco\b/i],
  PSIB: ["Punjab & Sind Bank", /sind/i], YESB: ["Yes Bank", /\byes\b/i], INDB: ["IndusInd Bank", /indusind/i], IDFB: ["IDFC First Bank", /idfc/i],
  FDRL: ["Federal Bank", /federal/i], KARB: ["Karnataka Bank", /karnataka/i], AUBL: ["AU Small Finance Bank", /\bau\b/i],
  RATN: ["RBL Bank", /\brbl\b|ratnakar/i], SIBL: ["South Indian Bank", /south indian/i], ESFB: ["Equitas Small Finance Bank", /equitas/i],
  UJVN: ["Ujjivan Small Finance Bank", /ujjivan/i], DBSS: ["DBS Bank", /\bdbs\b/i], CSBK: ["CSB Bank", /\bcsb\b|catholic syrian/i],
  JAKA: ["Jammu & Kashmir Bank", /jammu|\bj ?& ?k\b/i], DCBL: ["DCB Bank", /\bdcb\b/i],
};
export const bankOfIfsc = (ifsc: string | null | undefined) => BANKS[(ifsc ?? "").trim().toUpperCase().slice(0, 4)]?.[0] ?? null;

const digits = (p: string | null) => (p ?? "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
const label = (kind: string) => DOC_KINDS.find((d) => d.kind === kind)?.label ?? "paper";
const list = (xs: string[]) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

export function factoryChecks(f: CheckFactory, c: CheckContext): string[] {
  const out: string[] = [];
  const others = c.factories.filter((x) => x.id !== f.id);
  const email = (f.email ?? "").trim().toLowerCase();
  if (email) {
    const domain = email.split("@")[1] ?? "";
    if (c.teamEmails.includes(email) || c.teamDomains.includes(domain)) {
      out.push(`Its email ${email} is our own team's inbox, so its POs and reminders would come back to us. Put the factory's own email.`);
    } else {
      const same = others.filter((x) => (x.email ?? "").trim().toLowerCase() === email).map((x) => x.name);
      if (same.length) out.push(`${list(same)} ${same.length === 1 ? "has" : "have"} the same email, ${email}. Each factory needs its own, or one gets the other's POs.`);
    }
  }
  const ph = digits(f.phone);
  if (ph.length === 10) {
    const same = others.filter((x) => digits(x.phone) === ph).map((x) => x.name);
    if (same.length) out.push(`${list(same)} ${same.length === 1 ? "has" : "have"} the same mobile. Check it is the right number.`);
  }
  if (f.pay_days != null && f.pay_days < 7) {
    out.push(`Payment terms say ${f.pay_days} ${f.pay_days === 1 ? "day" : "days"}, which is rarely right: most factories are paid in 45 or 60 days. Check the number.`);
  }
  const bank = bankOfIfsc(f.bank_ifsc);
  const bn = (f.bank_name ?? "").trim();
  if (bank && bn && !BANKS[(f.bank_ifsc ?? "").trim().toUpperCase().slice(0, 4)][1].test(bn)) {
    out.push(`Bank name says "${bn}", but the IFSC ${f.bank_ifsc!.trim().toUpperCase()} is ${bank}. Put the bank's name; the branch goes with the IFSC.`);
  }
  const g = (f.gstin ?? "").trim().toUpperCase();
  if (g.length === 15) {
    const st = stateOfCode(g.slice(0, 2));
    if (st && f.state && st !== f.state) out.push(`Its GSTIN is from ${st}, but its state says ${f.state}.`);
    const pan = (f.pan ?? "").trim().toUpperCase();
    if (pan.length === 10 && g.slice(2, 12) !== pan) out.push(`Its PAN ${pan} doesn't match its GSTIN, whose PAN is ${g.slice(2, 12)}.`);
    const same = others.filter((x) => (x.gstin ?? "").trim().toUpperCase() === g).map((x) => x.name);
    if (same.length) out.push(`${list(same)} ${same.length === 1 ? "has" : "have"} the same GSTIN.`);
  }
  // Papers: one file uploaded as two papers, or the same file as another factory's paper.
  const mine = c.papers.filter((p) => p.factory_id === f.id && p.print);
  const byPrint = new Map<string, string[]>();
  for (const p of mine) byPrint.set(p.print!, [...(byPrint.get(p.print!) ?? []), p.kind]);
  for (const kinds of byPrint.values()) {
    const ks = [...new Set(kinds)];
    if (ks.length > 1) out.push(`The ${list(ks.map(label))} are one and the same file. Open them and upload each real paper.`);
  }
  const theirs = new Set(c.papers.filter((p) => p.factory_id !== f.id && p.print && mine.some((m) => m.print === p.print)).map((p) => p.factory_id));
  if (theirs.size) {
    const names = c.factories.filter((x) => theirs.has(x.id)).map((x) => x.name);
    out.push(`A paper here is the very same file as a paper of ${list(names)}. Upload this factory's own.`);
  }
  return out;
}
