// Production lots: a style's pieces split into lots that are each made, checked and shipped on their own
// (split_line and join_lots in the database, 0149). A lot is a style of its own on the order, named
// "<style> Lot <n>", so every screen that works style by style works lot by lot.

export type LotInput = { qty: string; ship_date: string };

// "AV-142 Lot 2" back to "AV-142": the name the buyer ordered, for matching a PO or a re-order to the style.
export const baseStyle = (style: string) => style.replace(/\s+Lot \d{1,2}$/, "");

// The pieces a new split starts from: equal lots, the odd pieces on the first ones (501 in two is 251 + 250).
export function evenLots(total: number, n: number): number[] {
  const each = Math.floor(total / n);
  return Array.from({ length: n }, (_, i) => each + (i < total - each * n ? 1 : 0));
}

// What is wrong with a split as typed, in words for the sheet; "" when it can be saved.
export function lotProblem(total: number, lots: LotInput[], unit = "pcs"): string {
  if (lots.length < 2) return "Split into at least two lots.";
  const qtys = lots.map((l) => (/^\d{1,9}$/.test(l.qty.trim()) ? Number(l.qty) : NaN));
  const bad = qtys.findIndex((q) => !(q > 0));
  if (bad >= 0) return `Give Lot ${bad + 1} its ${unit}.`;
  const sum = qtys.reduce((a, q) => a + q, 0);
  if (sum < total) return `${total - sum} ${unit} still to place in a lot.`;
  if (sum > total) return `${sum - total} ${unit} too many: the lots must add up to ${total}.`;
  if (lots.some((l) => l.ship_date && !/^\d{4}-\d{2}-\d{2}$/.test(l.ship_date))) return "Pick each lot's ship date from the calendar.";
  return "";
}

// Shares a style's pieces per size among its lots, so every lot's sizes add up to its own pieces and each size
// adds up to what the buyer ordered. Pieces are dealt one at a time, size by size, to the lot furthest behind its
// share, which keeps every lot's size ratio as close to the style's as whole pieces allow.
// null when the sizes don't add up to the lots' pieces (the lots then start with no sizes).
export function splitSizes(sizes: Record<string, number> | null | undefined, lots: number[]): Record<string, number>[] | null {
  const entries = Object.entries(sizes ?? {}).filter(([, n]) => n > 0);
  const total = lots.reduce((a, q) => a + q, 0);
  if (!entries.length || entries.reduce((a, [, n]) => a + n, 0) !== total || lots.some((q) => !(q > 0))) return null;
  const out: Record<string, number>[] = lots.map(() => ({}));
  const given = lots.map(() => 0);
  let dealt = 0;
  for (const [size, n] of entries) {
    for (let i = 0; i < n; i++) {
      dealt++;
      let best = 0;
      let lead = -Infinity;
      for (let j = 0; j < lots.length; j++) {
        const behind = (lots[j] * dealt) / total - given[j];
        if (behind > lead + 1e-9) { lead = behind; best = j; }
      }
      given[best]++;
      out[best][size] = (out[best][size] ?? 0) + 1;
    }
  }
  return out;
}

// The factory PO's delivery line when its styles or lots don't all ship on one day: each named with its own day
// (the ship date less the factory's buffer), as factory_po_doc writes it. null when they all follow the PO's date.
export function deliveryByLine(lines: { style: string; ship_date?: string | null }[], orderDue: string | null, bufferDays: number | null): string | null {
  if (!lines.some((l) => l.ship_date)) return null;
  const day = (d: string | null) => {
    if (!d) return "as agreed";
    const t = new Date(Date.parse(d) - (bufferDays ?? 0) * 86_400_000).toISOString().slice(0, 10);
    return `${t.slice(8, 10)}/${t.slice(5, 7)}/${t.slice(2, 4)}`;
  };
  return lines.map((l) => `${l.style} ${day(l.ship_date || orderDue)}`).join("; ");
}
