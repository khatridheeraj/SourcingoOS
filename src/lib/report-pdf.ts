// What every Sourcingo QC report PDF shares (pdf-lib, in the browser): the compact header (logo, title, one orange
// rule; not the full letterhead, by Dheeraj's choice), the footer with the company's own details from Settings, page
// numbers, text wrapping, the result badge and the photo pages. A4, Helvetica.
import { PDFDocument, PDFFont, PDFImage, PDFPage, rgb, StandardFonts } from "pdf-lib";

export type ReportPhoto = { jpeg: Uint8Array; caption: string };
// The company as it prints on reports (companies table: legal name, address, phone, email, GSTIN).
export type CompanyHead = { name: string; address: string; phone: string; email: string; gstin: string };

export const A4 = { w: 595.28, h: 841.89 };
export const M = 51; // 18 mm
export const INK = rgb(0.137, 0.122, 0.125);
export const MUTE = rgb(0.435, 0.424, 0.427);
export const FAINT = rgb(0.66, 0.64, 0.63);
export const ORANGE = rgb(0.722, 0.482, 0.239);
export const ORANGE_SOFT = rgb(0.969, 0.937, 0.902);
export const RULE = rgb(0.925, 0.91, 0.89);
export const RED = rgb(0.702, 0.149, 0.118);
export const AMBER = rgb(0.718, 0.475, 0.122);
export const GREEN = rgb(0.18, 0.49, 0.31);
export const WHITE = rgb(1, 1, 1);
export type Color = ReturnType<typeof rgb>;

// Helvetica knows WinAnsi only: eighths become fractions, anything else it can't draw becomes a plain mark.
export function safe(font: PDFFont, s: string) {
  const t = s.replace(/⅛/g, "1/8").replace(/⅜/g, "3/8").replace(/⅝/g, "5/8").replace(/⅞/g, "7/8").replace(/→/g, "->").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/≤/g, "<=").replace(/≥/g, ">=");
  const set = new Set(font.getCharacterSet());
  return Array.from(t).map((c) => (set.has(c.codePointAt(0)!) ? c : "?")).join("");
}
export function wrap(font: PDFFont, size: number, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= width || !line) line = next;
      else { out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}

export type Doc = {
  doc: PDFDocument; font: PDFFont; bold: PDFFont; italic: PDFFont; logo: PDFImage | null; pages: PDFPage[];
  title: string; subtitle: string; refNo: string; company: CompanyHead;
};

export async function openDoc(o: { title: string; subtitle: string; refNo: string; company: CompanyHead; logoPng: Uint8Array | null }): Promise<Doc> {
  const doc = await PDFDocument.create();
  doc.setTitle(`${o.title} ${o.refNo}`);
  doc.setAuthor(o.company.name || "Sourcingo");
  doc.setCreator("Sourcingo OS");
  let logo: PDFImage | null = null;
  try { logo = o.logoPng ? await doc.embedPng(o.logoPng) : null; } catch { logo = null; }
  return {
    doc, font: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique), logo, pages: [], title: o.title, subtitle: o.subtitle, refNo: o.refNo, company: o.company,
  };
}

export function text(c: Doc, page: PDFPage, s: string, x: number, y: number, o: { size?: number; font?: PDFFont; color?: Color; right?: boolean; center?: boolean } = {}) {
  const font = o.font ?? c.font; const size = o.size ?? 9.5; const t = safe(font, s);
  const w = font.widthOfTextAtSize(t, size);
  page.drawText(t, { x: o.right ? x - w : o.center ? x - w / 2 : x, y, size, font, color: o.color ?? INK });
  return w;
}
export function hline(page: PDFPage, x1: number, x2: number, y: number, color: Color = RULE, w = 0.6) {
  page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness: w, color });
}
// Wrapped lines drawn down from y; returns how far it went.
export function para(c: Doc, page: PDFPage, s: string, x: number, y: number, width: number, o: { size?: number; font?: PDFFont; color?: Color; lead?: number } = {}) {
  const font = o.font ?? c.font; const size = o.size ?? 9; const lead = o.lead ?? size * 1.38;
  const lines = wrap(font, size, safe(font, s), width);
  lines.forEach((l, i) => page.drawText(l, { x, y: y - i * lead, size, font, color: o.color ?? INK }));
  return lines.length * lead;
}

// Top of a new page: the full header on the first page, a slim one after. Returns the y to write from.
export function newPage(c: Doc): { page: PDFPage; y: number } {
  const page = c.doc.addPage([A4.w, A4.h]);
  const first = c.pages.length === 0;
  c.pages.push(page);
  const top = A4.h - 40;
  if (first) {
    if (c.logo) { const h = 46; page.drawImage(c.logo, { x: M, y: top - h, width: h * (c.logo.width / c.logo.height), height: h }); }
    else text(c, page, "SOURCINGO", M, top - 30, { size: 18, font: c.bold, color: ORANGE });
    text(c, page, c.title, A4.w - M, top - 26, { size: 17, font: c.bold, right: true });
    text(c, page, c.subtitle.toUpperCase(), A4.w - M, top - 40, { size: 7.2, color: MUTE, right: true });
    hline(page, M, A4.w - M, top - 54, ORANGE, 1.7);
    return { page, y: top - 54 - 16 };
  }
  if (c.logo) { const h = 24; page.drawImage(c.logo, { x: M, y: top - h, width: h * (c.logo.width / c.logo.height), height: h }); }
  text(c, page, `${c.title}  ·  ${c.refNo}`, A4.w - M, top - 16, { size: 9, font: c.bold, right: true });
  hline(page, M, A4.w - M, top - 32, ORANGE, 1.7);
  return { page, y: top - 32 - 20 };
}
export const BOTTOM = 66;

// Footer on every page: the company line, and page x of y when there is more than one page.
export function footers(c: Doc) {
  const n = c.pages.length;
  const co = c.company;
  const left = [co.name, co.address].filter(Boolean).join("  ·  ");
  const right = [co.gstin ? `GSTIN ${co.gstin}` : "", co.phone, co.email].filter(Boolean).join("  ·  ");
  c.pages.forEach((page, i) => {
    hline(page, M, A4.w - M, 46, ORANGE, 1.2);
    text(c, page, left, M, 36, { size: 6.6, color: MUTE });
    text(c, page, n > 1 ? `Page ${i + 1} of ${n}` : c.refNo, A4.w - M, 36, { size: 6.6, color: MUTE, right: true });
    if (right) text(c, page, right, M, 27, { size: 6.6, color: MUTE });
  });
}

// The coloured result badge; returns its width.
export function badge(c: Doc, page: PDFPage, label: string, color: Color, x: number, y: number) {
  const bw = c.bold.widthOfTextAtSize(label, 9.5) + 28;
  page.drawRectangle({ x, y: y - 8, width: bw, height: 23, color });
  page.drawText(label, { x: x + 14, y: y - 1, size: 9.5, font: c.bold, color: WHITE });
  return bw;
}

// A grid of labelled details (label small and grey, value below, a hairline under each), `cols` across.
export function details(c: Doc, page: PDFPage, items: [string, string][], y: number, cols = 3) {
  const W = A4.w - 2 * M;
  const cw = (W - 12 * (cols - 1)) / cols;
  items.forEach(([k, v], i) => {
    const x = M + (i % cols) * (cw + 12); const yy = y - Math.floor(i / cols) * 32;
    text(c, page, k.toUpperCase(), x, yy, { size: 6.4, color: MUTE });
    const has = !!v.trim();
    const font = has ? c.font : c.italic;
    const fit = wrap(font, 8.8, safe(font, has ? v : "Not given"), cw)[0] ?? "";
    text(c, page, fit, x, yy - 12, { size: 8.8, font, color: has ? INK : FAINT });
    hline(page, x, x + cw, yy - 17, RULE, 0.5);
  });
  return Math.ceil(items.length / cols) * 32;
}

// A section title with a short orange tick.
export function section(c: Doc, page: PDFPage, title: string, y: number) {
  page.drawRectangle({ x: M, y: y - 2, width: 3, height: 11, color: ORANGE });
  text(c, page, title, M + 9, y, { size: 10, font: c.bold });
  return 18;
}

// Photo pages: two across, captions under each, numbered as figures.
export async function photoPages(c: Doc, photos: ReportPhoto[], heading = "Reference images") {
  if (!photos.length) return;
  const W = A4.w - 2 * M;
  let { page, y } = newPage(c);
  y -= section(c, page, heading, y) - 4;
  const pw = (W - 16) / 2; const ph = pw * 0.75;
  for (const [i, p] of photos.entries()) {
    const col = i % 2; const x = M + col * (pw + 16);
    if (col === 0 && y - ph - 30 < BOTTOM) ({ page, y } = newPage(c));
    let img: PDFImage;
    try { img = await c.doc.embedJpg(p.jpeg); } catch { continue; }
    const s = Math.min(pw / img.width, ph / img.height);
    const iw = img.width * s; const ih = img.height * s;
    page.drawRectangle({ x, y: y - ph, width: pw, height: ph, color: rgb(0.975, 0.97, 0.965) });
    page.drawImage(img, { x: x + (pw - iw) / 2, y: y - ph + (ph - ih) / 2, width: iw, height: ih });
    const cap = wrap(c.font, 8, safe(c.font, `Fig. ${i + 1} — ${p.caption || "Photo"}`), pw);
    cap.slice(0, 2).forEach((l, k) => page.drawText(l, { x, y: y - ph - 12 - k * 10.5, size: 8, font: c.font, color: MUTE }));
    if (col === 1 || i === photos.length - 1) y -= ph + 40;
  }
}

export async function closeDoc(c: Doc): Promise<Uint8Array> {
  footers(c);
  return c.doc.save();
}

// A photo for a PDF: a JPEG under 1200 px, so the file stays light on WhatsApp. Works on a picked file or a fetched one.
export async function toJpeg(file: Blob): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error("Couldn't read that photo."))), "image/jpeg", 0.82));
  return new Uint8Array(await blob.arrayBuffer());
}

export async function loadLogo(): Promise<Uint8Array | null> {
  return fetch("/sourcingo-logo.png").then((x) => (x.ok ? x.arrayBuffer() : null)).then((b) => (b ? new Uint8Array(b) : null)).catch(() => null);
}

// Hands the PDF to the phone or computer.
export function downloadPdf(bytes: Uint8Array, name: string) {
  const file = new Blob([bytes as BlobPart], { type: "application/pdf" });
  const url = URL.createObjectURL(file);
  const a = document.createElement("a"); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
