// The Inspection Report as a PDF, on the team's own format (N-MKP1012) and built on report-pdf.ts: details, the
// quantities strip, result badge and summary, AQL, the defect table with totals, the 14-point checklist,
// measurements, general comments, sign-off, and reference images. `buyerCopy` leaves out the factory's name, its
// representative and the fabric figures: buyers never see who makes their goods.
import { day } from "./format.ts";
import { aqlResult, defectTotals, fabricCheck, inspectionKindOf, inspectionVerdictOf, intIn, lotOf, measureOut, numIn, type InspectionData } from "./inspection.ts";
import {
  A4, AMBER, badge, BOTTOM, closeDoc, details, FAINT, GREEN, hline, INK, M, MUTE, newPage, openDoc, ORANGE, ORANGE_SOFT, para, photoPages, RED, RULE, safe, section, text, wrap,
  type CompanyHead, type ReportPhoto,
} from "./report-pdf.ts";

const BADGE = { pass: GREEN, recheck: AMBER, fail: RED };
const fmt = (s: string) => {
  const n = numIn(s);
  return n == null || Number.isNaN(n) ? (s.trim() || "–") : n.toLocaleString("en-IN", { maximumFractionDigits: 3 });
};

export async function renderInspection(d: InspectionData, summary: string, company: CompanyHead, logoPng: Uint8Array | null, photos: ReportPhoto[] = [], buyerCopy = false): Promise<Uint8Array> {
  const kind = inspectionKindOf(d.kind);
  const c = await openDoc({ title: "Inspection Report", subtitle: `${kind?.title ?? "Inspection"}  ·  Garment quality`, refNo: d.refNo, company, logoPng });
  const W = A4.w - 2 * M;
  let { page, y } = newPage(c);
  const room = (h: number) => { if (y - h < BOTTOM) ({ page, y } = newPage(c)); };

  text(c, page, "Ref. ", M, y, { size: 8.3, color: MUTE });
  text(c, page, d.refNo, M + 20, y, { size: 8.3, font: c.bold });
  const dw = text(c, page, day(d.date), A4.w - M, y, { size: 8.3, font: c.bold, right: true });
  text(c, page, "Date ", A4.w - M - dw - 3, y, { size: 8.3, color: MUTE, right: true });
  y -= 22;

  y -= details(c, page, [
    ["Inspection", kind?.label ?? d.kind], buyerCopy ? ["Buyer", d.buyer] : ["Factory", d.factory], ["PO no.", d.poNo],
    ["Style", d.style], ["Colour", d.colour], ["Inspector", d.inspector],
  ], y) + 6;

  // Quantities strip.
  const qty: [string, string][] = [
    ["PO qty", fmt(d.poQty)], ...(buyerCopy ? [] : [["Fabric issued (m)", fmt(d.fabricIssued)], ["Avg. (m/pc)", fmt(d.fabricAvg)]] as [string, string][]),
    ["Cutting qty", fmt(d.cutQty)], ["Qty packed", fmt(d.packedQty)], ["Qty inspected", fmt(d.inspectedQty)],
  ];
  const qw = W / qty.length;
  page.drawRectangle({ x: M, y: y - 34, width: W, height: 40, color: ORANGE_SOFT });
  qty.forEach(([k, v], i) => {
    const x = M + i * qw + 10;
    text(c, page, k.toUpperCase(), x, y - 6, { size: 6.2, color: MUTE });
    text(c, page, v, x, y - 23, { size: 12.5, font: c.bold, color: v === "–" ? FAINT : INK });
  });
  y -= 46;
  if (!buyerCopy) {
    const fab = fabricCheck(numIn(d.fabricIssued) || null, numIn(d.fabricAvg) || null, intIn(d.poQty) || null);
    if (fab) { text(c, page, fab.text, M, y, { size: 7.8, color: fab.short ? RED : MUTE }); y -= 14; }
  }
  y -= 6;

  // Result.
  const v = inspectionVerdictOf(d.verdict)!;
  const bw = badge(c, page, v.badge, BADGE[d.verdict] ?? RED, M, y);
  const sumLines = wrap(c.font, 9.2, safe(c.font, summary), W - bw - 14);
  sumLines.forEach((l, i) => page.drawText(l, { x: M + bw + 12, y: y + 2 - i * 12.5 - (sumLines.length === 1 ? 2 : 0), size: 9.2, font: c.font, color: INK }));
  y -= Math.max(30, sumLines.length * 12.5 + 14);

  // AQL.
  const inspected = intIn(d.inspectedQty);
  const aql = aqlResult(lotOf(d), inspected == null || Number.isNaN(inspected) ? null : inspected, d.defects, d.aql);
  if (aql) {
    const line = `AQL (ISO 2859-1, General Level II): lot ${aql.lot.toLocaleString("en-IN")} pcs, sample ${aql.sample} pcs. Critical 0 allowed. `
      + `Major ${d.aql.major}: accept ${aql.major.accept}, reject ${aql.major.reject}. Minor ${d.aql.minor}: accept ${aql.minor.accept}, reject ${aql.minor.reject}.`;
    y -= para(c, page, line, M, y, W, { size: 7.8, color: MUTE }) + 2;
    if (aql.short) { y -= para(c, page, `${inspected} pcs were inspected; AQL asks for ${aql.sample}.`, M, y, W, { size: 7.8, color: RED }) + 2; }
    y -= 8;
  }

  // Defects.
  const t = defectTotals(d.defects);
  room(60);
  y -= section(c, page, "Defects found", y);
  const cx = { n: M + 6, name: M + 26, crit: M + W - 180, maj: M + W - 110, min: M + W - 40 };
  const head = () => {
    page.drawRectangle({ x: M, y: y - 6, width: W, height: 19, color: ORANGE_SOFT });
    hline(page, M, A4.w - M, y - 6, ORANGE, 1);
    text(c, page, "#", cx.n, y, { size: 7, font: c.bold }); text(c, page, "DEFECT", cx.name, y, { size: 7, font: c.bold });
    text(c, page, "CRITICAL", cx.crit, y, { size: 7, font: c.bold, center: true }); text(c, page, "MAJOR", cx.maj, y, { size: 7, font: c.bold, center: true });
    text(c, page, "MINOR", cx.min, y, { size: 7, font: c.bold, center: true });
    y -= 20;
  };
  head();
  if (!d.defects.length) { text(c, page, "No defects found.", cx.name, y, { size: 8.8, color: MUTE }); y -= 18; }
  d.defects.forEach((r, i) => {
    if (y - 18 < BOTTOM) { ({ page, y } = newPage(c)); head(); }
    text(c, page, String(i + 1), cx.n, y, { size: 8.8, font: c.bold, color: ORANGE });
    text(c, page, wrap(c.font, 8.8, safe(c.font, r.defect), cx.crit - cx.name - 40)[0] ?? "", cx.name, y, { size: 8.8 });
    ([[r.critical, cx.crit, RED], [r.major, cx.maj, INK], [r.minor, cx.min, INK]] as const).forEach(([n, x, col]) =>
      text(c, page, String(n), x, y, { size: 8.8, font: n ? c.bold : c.font, color: n ? col : FAINT, center: true }));
    hline(page, M, A4.w - M, y - 6, RULE, 0.5);
    y -= 18;
  });
  if (d.defects.length) {
    text(c, page, "TOTAL", cx.name, y, { size: 8.4, font: c.bold });
    ([[t.critical, cx.crit], [t.major, cx.maj], [t.minor, cx.min]] as const).forEach(([n, x]) => text(c, page, String(n), x, y, { size: 9, font: c.bold, color: n && x === cx.crit ? RED : INK, center: true }));
    hline(page, M, A4.w - M, y - 6, INK, 0.8);
    y -= 22;
  }
  y -= 6;

  // Checklist, two columns.
  const items = d.checklist;
  const rows = Math.ceil(items.length / 2);
  room(18 + rows * 16 + 10);
  y -= section(c, page, "Checklist", y);
  const colW = (W - 20) / 2;
  items.forEach((it, i) => {
    const x = M + (i < rows ? 0 : colW + 20); const yy = y - (i % rows) * 16;
    text(c, page, it.label, x, yy, { size: 8.6 });
    const st = it.status === "ok" ? ["OK", GREEN] : it.status === "not_ok" ? ["NOT OK", RED] : it.status === "na" ? ["N.A.", MUTE] : ["–", FAINT];
    const label = it.value.trim() ? `${it.value.trim()}  ${st[0]}` : (st[0] as string);
    text(c, page, label, x + colW, yy, { size: 8.4, font: it.status === "not_ok" || it.status === "ok" ? c.bold : c.font, color: st[1] as typeof INK, right: true });
    hline(page, x, x + colW, yy - 5, RULE, 0.4);
  });
  y -= rows * 16 + 12;

  // Measurements.
  const ms = d.measurements.filter((m) => m.point.trim());
  if (ms.length) {
    const n = Math.max(1, ...ms.map((m) => m.readings.length));
    room(40 + ms.length * 16);
    y -= section(c, page, "Measurements (inches unless stated)", y);
    const rx = (k: number) => M + 230 + k * ((W - 230) / n);
    page.drawRectangle({ x: M, y: y - 6, width: W, height: 19, color: ORANGE_SOFT });
    text(c, page, "POINT", M + 6, y, { size: 7, font: c.bold }); text(c, page, "SPEC", M + 140, y, { size: 7, font: c.bold }); text(c, page, "TOL ±", M + 185, y, { size: 7, font: c.bold });
    for (let k = 0; k < n; k++) text(c, page, `S${k + 1}`, rx(k) + 6, y, { size: 7, font: c.bold });
    y -= 20;
    for (const m of ms) {
      if (y - 16 < BOTTOM) ({ page, y } = newPage(c));
      const out = measureOut(m);
      text(c, page, wrap(c.font, 8.6, safe(c.font, m.point), 128)[0] ?? "", M + 6, y, { size: 8.6 });
      text(c, page, m.spec || "–", M + 140, y, { size: 8.6 }); text(c, page, m.tol || "–", M + 185, y, { size: 8.6 });
      m.readings.forEach((r, k) => text(c, page, r || "–", rx(k) + 6, y, { size: 8.6, font: out[k] ? c.bold : c.font, color: out[k] ? RED : INK }));
      hline(page, M, A4.w - M, y - 6, RULE, 0.4);
      y -= 16;
    }
    y -= 10;
  }

  // General comments.
  if (d.comments.trim()) {
    const lines = wrap(c.font, 9, safe(c.font, d.comments.trim()), W - 14);
    room(24 + lines.length * 12.5);
    y -= section(c, page, "General comments on the goods", y);
    y -= para(c, page, d.comments.trim(), M + 9, y, W - 14, { size: 9, lead: 12.5 }) + 8;
  }

  // Sign-off.
  room(70);
  y -= 30;
  const third = (W - 40) / 3;
  const sign = (i: number, name: string, role: string) => {
    const x = M + i * (third + 20);
    hline(c.pages[c.pages.length - 1], x, x + third, y, INK, 0.8);
    if (name) text(c, page, name, x, y - 12, { size: 8, font: c.bold });
    text(c, page, role, x, y - 23, { size: 7.6, color: MUTE });
  };
  sign(0, d.inspector, `Quality inspector, ${company.name || "Sourcingo"}`);
  text(c, page, v.badge, M + third + 20 + third / 2, y + 6, { size: 11, font: c.bold, color: BADGE[d.verdict], center: true });
  text(c, page, "Result", M + third + 20 + third / 2, y - 23, { size: 7.6, color: MUTE, center: true });
  hline(page, M + third + 20, M + 2 * third + 20, y, INK, 0.8);
  if (!buyerCopy) sign(2, d.factoryRep, "Factory representative");
  y -= 40;
  text(c, page, "Findings reflect the goods inspected on the date above. The result applies to this lot only.", M, y, { size: 6.8, color: MUTE });

  await photoPages(c, photos, "Reference images");
  return closeDoc(c);
}
