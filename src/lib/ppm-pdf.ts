// The PPM minutes as a PDF, in the house style of the QC reports (report-pdf.ts): the meeting's details and who came,
// the outcome badge, the checklist with what was agreed, the actions with who and by when, signatures, and photo pages.
import { OUTCOMES, placeLabel, STATUS, type PpmData } from "./ppm.ts";
import { day } from "./format.ts";
import {
  A4, AMBER, badge, BOTTOM, closeDoc, details, FAINT, GREEN, hline, INK, M, MUTE, newPage, openDoc, ORANGE, ORANGE_SOFT, para, photoPages, RULE, safe, section, text, wrap,
  type CompanyHead, type ReportPhoto,
} from "./report-pdf.ts";

export async function renderPpm(d: PpmData, company: CompanyHead, logoPng: Uint8Array | null, photos: ReportPhoto[] = []): Promise<Uint8Array> {
  const c = await openDoc({ title: "PPM Minutes", subtitle: "Pre-production meeting  ·  Agreed before cutting", refNo: d.refNo, company, logoPng });
  const W = A4.w - 2 * M;
  let { page, y } = newPage(c);

  text(c, page, "Ref. ", M, y, { size: 8.3, color: MUTE });
  text(c, page, d.refNo, M + 20, y, { size: 8.3, font: c.bold });
  const dw = text(c, page, day(d.heldOn), A4.w - M, y, { size: 8.3, font: c.bold, right: true });
  text(c, page, "Held on ", A4.w - M - dw - 3, y, { size: 8.3, color: MUTE, right: true });
  y -= 22;

  y -= details(c, page, [
    ["Order / buyer", [d.orderNo, d.buyer].filter(Boolean).join("  ·  ")], ["Factory", d.factory], ["Where", placeLabel(d.place)],
  ], y) + 2;
  y -= details(c, page, [["Styles", d.styles.join(", ")]], y, 1) + 2;
  y -= details(c, page, [["From Sourcingo", d.ourPeople], ["From the factory", d.factoryPeople]], y, 2) + 8;

  const o = OUTCOMES[d.outcome];
  const bw = badge(c, page, o.badge, d.outcome === "go" ? GREEN : AMBER, M, y);
  text(c, page, o.detail, M + bw + 12, y, { size: 9.2 });
  y -= 34;

  // The checklist: point, what was agreed, and its status on the right.
  y -= section(c, page, "Points agreed", y);
  const cols = { n: M, point: M + 22, note: M + 22 + 150, status: A4.w - M - 70 };
  const widths = { point: 142, note: cols.status - cols.note - 10 };
  const header = (pg: typeof page, yy: number, cells: [string, number][]) => {
    pg.drawRectangle({ x: M, y: yy - 6, width: W, height: 20, color: ORANGE_SOFT });
    hline(pg, M, A4.w - M, yy - 6, ORANGE, 1.1);
    cells.forEach(([t, x]) => text(c, pg, t, x + 6, yy, { size: 7, font: c.bold }));
    return yy - 22;
  };
  const pointHead: [string, number][] = [["#", cols.n], ["POINT", cols.point], ["AGREED / TO DO", cols.note], ["STATUS", cols.status]];
  y = header(page, y, pointHead);
  const LEAD = 12.3;
  d.points.forEach((p, i) => {
    const a = wrap(c.bold, 8.6, safe(c.bold, p.label), widths.point);
    const note = p.note.trim() || (p.status === "ok" ? "As per the approved sample and tech pack." : p.status === "na" ? "Not needed for this order." : "");
    const n = wrap(c.font, 8.6, safe(c.font, note), widths.note);
    const h = Math.max(a.length, n.length) * LEAD + 10;
    if (y - h < BOTTOM) { ({ page, y } = newPage(c)); y = header(page, y, pointHead); }
    text(c, page, String(i + 1), cols.n + 6, y, { size: 8.6, font: c.bold, color: ORANGE });
    a.forEach((l, k) => page.drawText(l, { x: cols.point + 6, y: y - k * LEAD, size: 8.6, font: c.bold, color: INK }));
    n.forEach((l, k) => page.drawText(l, { x: cols.note + 6, y: y - k * LEAD, size: 8.6, font: c.font, color: p.status === "na" ? FAINT : INK }));
    const st = p.status ? STATUS[p.status] : null;
    text(c, page, st?.short ?? "", cols.status + 6, y, { size: 8.4, font: c.bold, color: p.status === "action" ? AMBER : p.status === "ok" ? GREEN : FAINT });
    hline(page, M, A4.w - M, y - h + 13, RULE, 0.5);
    y -= h;
  });
  y -= 12;

  // The actions: what, who, by when.
  if (d.actions.length) {
    if (y - 70 < BOTTOM) ({ page, y } = newPage(c));
    y -= section(c, page, "Actions", y);
    const ac = { n: M, what: M + 22, who: A4.w - M - 150, by: A4.w - M - 70 };
    const actHead: [string, number][] = [["#", ac.n], ["ACTION", ac.what], ["WHO", ac.who], ["BY", ac.by]];
    y = header(page, y, actHead);
    d.actions.forEach((a, i) => {
      const w = wrap(c.font, 8.6, safe(c.font, a.what), ac.who - ac.what - 12);
      const h = w.length * LEAD + 10;
      if (y - h < BOTTOM) { ({ page, y } = newPage(c)); y = header(page, y, actHead); }
      text(c, page, String(i + 1), ac.n + 6, y, { size: 8.6, font: c.bold, color: ORANGE });
      w.forEach((l, k) => page.drawText(l, { x: ac.what + 6, y: y - k * LEAD, size: 8.6, font: c.font, color: INK }));
      text(c, page, a.who === "factory" ? "Factory" : company.name.split(" ")[0] || "Sourcingo", ac.who + 6, y, { size: 8.6, font: c.bold });
      text(c, page, day(a.due_on), ac.by + 6, y, { size: 8.6 });
      hline(page, M, A4.w - M, y - h + 13, RULE, 0.5);
      y -= h;
    });
    y -= 12;
  }

  if (d.notes.trim()) {
    const lines = wrap(c.font, 9, safe(c.font, d.notes.trim()), W).length;
    if (y - lines * 12.5 - 24 < BOTTOM) ({ page, y } = newPage(c));
    y -= section(c, page, "Other notes", y);
    y -= para(c, page, d.notes.trim(), M, y, W, { size: 9 }) + 10;
  }

  // Signatures and the note, kept together.
  if (y - 90 < BOTTOM) ({ page, y } = newPage(c));
  y -= 40;
  const half = (W - 40) / 2;
  hline(page, M, M + half, y, INK, 0.8); hline(page, M + half + 40, A4.w - M, y, INK, 0.8);
  text(c, page, d.ourPeople.split(/[,;]/)[0].trim(), M, y - 12, { size: 8, font: c.bold });
  text(c, page, `For ${company.name || "Sourcingo"}`, M, y - 23, { size: 7.6, color: MUTE });
  text(c, page, d.factoryPeople.split(/[,;]/)[0].trim(), M + half + 40, y - 12, { size: 8, font: c.bold });
  text(c, page, `For ${d.factory || "the factory"}`, M + half + 40, y - 23, { size: 7.6, color: MUTE });
  y -= 44;
  text(c, page, "Bulk is made to the approved PP sample, the points above and the buyer's tech pack. Changes after this meeting are agreed in writing.", M, y, { size: 6.8, color: MUTE });

  await photoPages(c, photos, "From the meeting");
  return closeDoc(c);
}
