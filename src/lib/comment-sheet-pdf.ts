// The Sample Comment Sheet as a PDF: the sample details, the result badge, the numbered points (measurement shortfalls
// in red), next step, signatures, and the photo pages when photos were added. Built on report-pdf.ts.
import { isDeviation, stageOf, verdictOf, type SheetData } from "./comment-sheet.ts";
import { day } from "./format.ts";
import {
  A4, AMBER, badge, BOTTOM, closeDoc, details, GREEN, hline, INK, M, MUTE, newPage, openDoc, ORANGE, ORANGE_SOFT, photoPages, RED, RULE, safe, text, wrap,
  type CompanyHead, type ReportPhoto,
} from "./report-pdf.ts";

export type SheetPhoto = ReportPhoto;
const BADGE = { not_approved: RED, approved_with_comments: AMBER, approved: GREEN };

export async function renderCommentSheet(d: SheetData, orderNo: string, company: CompanyHead, logoPng: Uint8Array | null, photos: ReportPhoto[] = []): Promise<Uint8Array> {
  const c = await openDoc({ title: "Sample Comment Sheet", subtitle: "Garment inspection  ·  Points for correction", refNo: d.refNo, company, logoPng });
  const W = A4.w - 2 * M;
  let { page, y } = newPage(c);

  text(c, page, "Ref. ", M, y, { size: 8.3, color: MUTE });
  text(c, page, d.refNo, M + 20, y, { size: 8.3, font: c.bold });
  const dw = text(c, page, day(d.date), A4.w - M, y, { size: 8.3, font: c.bold, right: true });
  text(c, page, "Date ", A4.w - M - dw - 3, y, { size: 8.3, color: MUTE, right: true });
  y -= 22;

  y -= details(c, page, [
    ["Order / buyer", [orderNo, d.buyer].filter(Boolean).join("  ·  ")], ["Style", d.style], ["Factory", d.factory],
    ["Sample stage", stageOf(d.stage)?.label ?? d.stage], ["Size", d.size], ["Checked by", d.checkedBy],
  ], y) + 8;

  const v = verdictOf(d.verdict)!;
  const bw = badge(c, page, v.badge, BADGE[d.verdict] ?? RED, M, y);
  const sumLines = wrap(c.font, 9.2, safe(c.font, d.summary), W - bw - 14);
  sumLines.forEach((l, i) => page.drawText(l, { x: M + bw + 12, y: y + 2 - i * 12.5 - (sumLines.length === 1 ? 2 : 0), size: 9.2, font: c.font, color: INK }));
  y -= Math.max(30, sumLines.length * 12.5 + 14);

  const cols = { n: M, area: M + 22, obs: M + 22 + 108, fix: M + W - W * 0.34 };
  const widths = { area: 100, obs: cols.fix - cols.obs - 10, fix: W * 0.34 - 4 };
  const header = (pg: typeof page, yy: number) => {
    pg.drawRectangle({ x: M, y: yy - 6, width: W, height: 20, color: ORANGE_SOFT });
    hline(pg, M, A4.w - M, yy - 6, ORANGE, 1.1);
    ([["#", cols.n], ["AREA", cols.area], ["OBSERVATION", cols.obs], ["CORRECTION REQUIRED", cols.fix]] as const).forEach(([t, x]) => text(c, pg, t, x + 6, yy, { size: 7, font: c.bold }));
    return yy - 22;
  };
  y = header(page, y);
  const LEAD = 12.3;
  d.rows.forEach((r, i) => {
    const a = wrap(c.bold, 8.8, safe(c.bold, r.area), widths.area);
    const o = wrap(c.font, 8.8, safe(c.font, r.observation), widths.obs);
    const f = wrap(c.font, 8.8, safe(c.font, r.correction), widths.fix);
    const h = Math.max(a.length, o.length, f.length) * LEAD + 10;
    if (y - h < BOTTOM) { ({ page, y } = newPage(c)); y = header(page, y); }
    text(c, page, String(i + 1), cols.n + 6, y, { size: 8.8, font: c.bold, color: ORANGE });
    a.forEach((l, k) => page.drawText(l, { x: cols.area + 6, y: y - k * LEAD, size: 8.8, font: c.bold, color: INK }));
    o.forEach((l, k) => page.drawText(l, { x: cols.obs + 6, y: y - k * LEAD, size: 8.8, font: c.font, color: isDeviation(r.observation) ? RED : INK }));
    f.forEach((l, k) => page.drawText(l, { x: cols.fix + 6, y: y - k * LEAD, size: 8.8, font: c.font, color: INK }));
    // Halfway between this row's last line and the next row's first.
    hline(page, M, A4.w - M, y - h + 13, RULE, 0.5);
    y -= h;
  });
  y -= 10;

  // Next step, signatures and the note, kept together.
  const nextLines = wrap(c.font, 9.2, safe(c.font, d.nextStep), W - 70);
  const tail = nextLines.length * 12.5 + 16 + 46 + 24;
  if (y - tail < BOTTOM) ({ page, y } = newPage(c));
  page.drawRectangle({ x: M, y: y - nextLines.length * 12.5 + 6, width: 2.5, height: nextLines.length * 12.5 + 4, color: ORANGE });
  text(c, page, "Next step:", M + 11, y, { size: 9.2, font: c.bold });
  nextLines.forEach((l, i) => page.drawText(l, { x: M + 11 + 52, y: y - i * 12.5, size: 9.2, font: c.font, color: INK }));
  y -= nextLines.length * 12.5 + 40;
  const half = (W - 40) / 2;
  hline(page, M, M + half, y, INK, 0.8); hline(page, M + half + 40, A4.w - M, y, INK, 0.8);
  text(c, page, d.checkedBy.split(",")[0].trim(), M, y - 12, { size: 8, font: c.bold });
  text(c, page, `Quality, ${company.name || "Sourcingo"}`, M, y - 23, { size: 7.6, color: MUTE });
  text(c, page, "Factory representative", M + half + 40, y - 23, { size: 7.6, color: MUTE });
  y -= 44;
  text(c, page, "Comments reflect the sample as inspected on the date above and do not constitute bulk approval.", M, y, { size: 6.8, color: MUTE });

  await photoPages(c, photos, "Photo evidence");
  return closeDoc(c);
}
