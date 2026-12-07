// Factory PO emails go out from a scheduled run that works 9 am to 9 pm IST, Monday to Saturday, and follows up every
// 2 hours until the factory accepts. When that run stops (it was off from 9 Nov to 7 Dec 2026, and six approved POs
// sat as "Queued: goes out within the hour" for up to 25 days), every screen must say so instead of promising it.

const IST = 5.5 * 3_600_000;
const HOUR = 3_600_000;

// Hours of the emailing window (Mon to Sat, 9:00 to 21:00 IST) between two times.
export function workingHours(fromMs: number, toMs: number): number {
  if (!(toMs > fromMs)) return 0;
  let h = 0;
  // Walk day by day in IST; never more than 60 days so a very old date stays cheap.
  const start = Math.max(fromMs, toMs - 60 * 86_400_000);
  const d0 = Math.floor((start + IST) / 86_400_000);
  const d1 = Math.floor((toMs + IST) / 86_400_000);
  for (let d = d0; d <= d1; d++) {
    const dow = new Date(d * 86_400_000).getUTCDay(); // 0 Sunday
    if (dow === 0) continue;
    const open = d * 86_400_000 - IST + 9 * HOUR;
    const close = open + 12 * HOUR;
    const a = Math.max(open, start), b = Math.min(close, toMs);
    if (b > a) h += (b - a) / HOUR;
  }
  return h;
}

export type MailFacts = { requestedAt: string | null; mailedAt: string | null; lastMailedAt: string | null; replyAt: string | null; acceptedAt: string | null };

// Has the emailing stopped for this PO? "queued": approved and asked to go, but nothing has gone out for 3 working
// hours. "followups": emailed and still not accepted, with no follow-up for 6 working hours (one is due every 2).
// A reply from the factory pauses follow-ups on purpose, so that is never a stall.
export function mailStall(m: MailFacts, nowMs: number): { kind: "queued" | "followups"; since: string } | null {
  if (m.acceptedAt) return null;
  const waitingReply = !!m.replyAt && (!m.lastMailedAt || m.replyAt > m.lastMailedAt);
  if (waitingReply) return null;
  const queued = !!m.requestedAt && (!m.lastMailedAt || m.requestedAt > m.lastMailedAt);
  if (queued) return workingHours(Date.parse(m.requestedAt!), nowMs) >= 3 ? { kind: "queued", since: m.requestedAt! } : null;
  const last = m.lastMailedAt || m.mailedAt;
  if (last && workingHours(Date.parse(last), nowMs) >= 6) return { kind: "followups", since: last };
  return null;
}
