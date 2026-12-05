// The Factory Audit Report as a PDF, on the shared report-pdf.ts helpers: the result (the owner's decision, or the
// auditor's recommendation while it waits), the score, what the factory claimed beside what was counted, its profile,
// tables, machines and people, the 27 points with every remark, strengths, corrective actions, the photo checks and
// the photos with their place and time. For the team only: never sent to buyers.
import { day } from "./format.ts";
import { CATEGORIES, CHECKLIST, claimedVsCounted, FLAG_WORDS, HOLIDAYS, MACHINES, resultOf, ROLES, SECTIONS, TABLES, type Answer, type AuditResult, type Figures, type PhotoFlag } from "./factory-audit.ts";
import {
  A4, AMBER, badge, BOTTOM, closeDoc, details, FAINT, GREEN, hline, INK, M, MUTE, newPage, openDoc, ORANGE, ORANGE_SOFT, para, photoPages, RED, RULE, safe, section, text, wrap,
  type CompanyHead, type ReportPhoto,
} from "./report-pdf.ts";

export type AuditDoc = {
  refNo: string; factory: string; city: string; auditOn: string; kind: string; auditor: string;
  profile: Record<string, unknown>; claimed: Figures; counted: Figures;
  checklist: { key: string; answer: Answer; remark: string | null }[];
  yes: number; no: number; na: number; pct: number | null; criticalNos: string[]; contractTailors: boolean;
  suggested: AuditResult; strengths: string; recommendation: AuditResult; recommendNote: string; flags: PhotoFlag[];
  decision: AuditResult | null; decisionNote: string; trialCap: number | null; decidedOn: string | null; decidedBy: string;
  actions: { what: string; due_on: string; done_on: string | null }[];
  cancelled: string | null;
};
const COLOR = { approved: GREEN, conditional: AMBER, not_approved: RED };
const n = (v: unknown) => (v == null || v === "" ? "" : typeof v === "number" ? v.toLocaleString("en-IN") : String(v));
const nums = (v: unknown) => (v ?? {}) as Record<string, number | null>;

export async function renderAudit(a: AuditDoc, company: CompanyHead, logoPng: Uint8Array | null, photos: ReportPhoto[] = []): Promise<Uint8Array> {
  const c = await openDoc({ title: "Factory Audit Report", subtitle: `${a.kind === "re" ? "Re-audit" : "New factory audit"}  ·  For the Sourcingo team`, refNo: a.refNo, company, logoPng });
  const W = A4.w - 2 * M;
  let { page, y } = newPage(c);
  const room = (h: number) => { if (y - h < BOTTOM) ({ page, y } = newPage(c)); };
  const p = a.profile;

  text(c, page, "Ref. ", M, y, { size: 8.3, color: MUTE });
  text(c, page, a.refNo, M + 20, y, { size: 8.3, font: c.bold });
  const dw = text(c, page, day(a.auditOn), A4.w - M, y, { size: 8.3, font: c.bold, right: true });
  text(c, page, "Audit date ", A4.w - M - dw - 3, y, { size: 8.3, color: MUTE, right: true });
  y -= 22;
  y -= details(c, page, [
    ["Factory", a.factory], ["City", a.city], ["Audit", a.kind === "re" ? "Re-audit" : "New"],
    ["Auditor", a.auditor], ["Makes", CATEGORIES.find((x) => x.key === p.category)?.label ?? ""], ["Weekly holiday", HOLIDAYS.find((h) => h.key === p.holiday)?.label ?? ""],
  ], y) + 6;

  // The result.
  if (a.cancelled) { y -= para(c, page, `Taken back: ${a.cancelled}. This audit no longer counts.`, M, y, W, { size: 9, color: RED }) + 6; }
  const bw = badge(c, page, a.decision ? resultOf(a.decision)!.badge : "AWAITING OWNER", a.decision ? COLOR[a.decision] : MUTE, M, y);
  const summary = [
    `Score ${a.pct == null ? "–" : `${a.pct}%`}: Yes ${a.yes}, No ${a.no}, N.A. ${a.na}.${a.criticalNos.length ? ` Critical No: ${a.criticalNos.map((k) => CHECKLIST.find((x) => x.key === k)?.label ?? k).join("; ")}.` : ""}`,
    `Checklist suggests ${resultOf(a.suggested)!.label}. Auditor recommends ${resultOf(a.recommendation)!.label}${a.recommendNote ? `: ${a.recommendNote}` : "."}`,
    a.decision ? `Owner: ${resultOf(a.decision)!.label}${a.decidedOn ? `, ${day(a.decidedOn)}` : ""}${a.decidedBy ? ` (${a.decidedBy})` : ""}.${a.trialCap ? ` Trial POs up to ${a.trialCap.toLocaleString("en-IN")} pcs until full approval.` : ""}${a.decisionNote ? ` ${a.decisionNote}` : ""}` : "Waiting for the owner's decision.",
  ].join(" ");
  const sumLines = wrap(c.font, 9, safe(c.font, summary), W - bw - 14);
  sumLines.forEach((l, i) => page.drawText(l, { x: M + bw + 12, y: y + 2 - i * 12.5, size: 9, font: c.font, color: INK }));
  y -= Math.max(30, sumLines.length * 12.5 + 14);

  // Claimed beside counted.
  room(90);
  y -= section(c, page, "What the factory said, what we counted", y);
  const cols = [M + 6, M + W * 0.45, M + W * 0.65, M + W * 0.85];
  page.drawRectangle({ x: M, y: y - 6, width: W, height: 19, color: ORANGE_SOFT });
  ["FIGURE", "IT SAID", "COUNTED", "GAP"].forEach((h, i) => text(c, page, h, cols[i], y, { size: 7, font: c.bold }));
  y -= 20;
  for (const r of claimedVsCounted(a.claimed, a.counted)) {
    text(c, page, r.label, cols[0], y, { size: 8.8 });
    text(c, page, n(r.claimed) || "–", cols[1], y, { size: 8.8, color: r.claimed == null ? FAINT : INK });
    text(c, page, n(r.counted) || "–", cols[2], y, { size: 8.8, font: c.bold });
    text(c, page, r.gap == null ? "–" : `${r.gap > 0 ? "+" : ""}${r.gap.toLocaleString("en-IN")}${r.gapPct != null ? ` (${r.gapPct}%)` : ""}`, cols[3], y, { size: 8.8, color: r.short ? RED : INK, font: r.short ? c.bold : c.font });
    hline(page, M, A4.w - M, y - 6, RULE, 0.4);
    y -= 17;
  }
  y -= 10;

  // Profile.
  room(110);
  y -= section(c, page, "Profile", y);
  y -= details(c, page, [
    ["MOQ per style", p.moq != null ? `${n(p.moq)} pcs` : ""], ["Floor area", p.floor_area != null ? `${n(p.floor_area)} sq ft` : ""], ["Payment terms expected", n(p.payment_terms)],
    ["Sampling", p.sampling_days != null ? `${n(p.sampling_days)} days` : ""], ["Production", p.production_days != null ? `${n(p.production_days)} days` : ""], ["Brands", n(p.brands)],
    ["Garments", n(p.garments)], ["Fabrics", n(p.fabrics)], ["In-house", n(p.inhouse)],
    ["Outsourced", n(p.outsourced)],
  ], y) + 8;

  // Tables, machines, people.
  const tables = (p.tables ?? {}) as Record<string, { qty: number | null; length: number | null; width: number | null }>;
  const tableLine = TABLES.map((t) => { const r = tables[t.key]; return r?.qty ? `${t.label} ${r.qty}${r.length || r.width ? ` (${n(r.length) || "?"} x ${n(r.width) || "?"} ft)` : ""}` : null; }).filter(Boolean).join("  ·  ");
  const machines = nums(p.machines);
  const machineLine = MACHINES.filter((m) => machines[m.key]).map((m) => `${m.key === "other" && p.machines_other ? String(p.machines_other) : m.label} ${machines[m.key]}`).join("  ·  ");
  room(60);
  y -= section(c, page, "Tables and machines", y);
  y -= para(c, page, `Tables: ${tableLine || "none counted"}`, M + 9, y, W - 14, { size: 8.8 }) + 4;
  y -= para(c, page, `Machines (${a.counted.machines ?? 0}): ${machineLine || "none counted"}`, M + 9, y, W - 14, { size: 8.8 }) + 12;

  const crew = (p.crew ?? {}) as Record<string, { own: number | null; contract: number | null }>;
  const roles = ROLES.filter((r) => crew[r.key]?.own || crew[r.key]?.contract);
  room(40 + roles.length * 15);
  y -= section(c, page, `People (${a.counted.people ?? 0})`, y);
  const px = [M + 6, M + W * 0.6, M + W * 0.8];
  page.drawRectangle({ x: M, y: y - 6, width: W, height: 19, color: ORANGE_SOFT });
  ["ROLE", "OWN", "CONTRACT"].forEach((h, i) => text(c, page, h, px[i], y, { size: 7, font: c.bold }));
  y -= 20;
  for (const r of roles) {
    if (y - 15 < BOTTOM) ({ page, y } = newPage(c));
    text(c, page, r.key === "other" && p.crew_other ? String(p.crew_other) : r.label, px[0], y, { size: 8.6 });
    text(c, page, n(crew[r.key].own) || "0", px[1], y, { size: 8.6 });
    text(c, page, n(crew[r.key].contract) || "0", px[2], y, { size: 8.6, color: r.key === "tailors" && a.contractTailors ? RED : INK, font: r.key === "tailors" && a.contractTailors ? c.bold : c.font });
    hline(page, M, A4.w - M, y - 5, RULE, 0.4);
    y -= 15;
  }
  if (a.contractTailors) { y -= 2; y -= para(c, page, "More than half the tailors are on contract: the result is capped at Approved with conditions.", M, y, W, { size: 7.8, color: RED }); }
  y -= 12;

  // The checklist, section by section, with every remark.
  room(40);
  y -= section(c, page, "Checklist", y);
  const byKey = new Map(a.checklist.map((r) => [r.key, r]));
  for (const sec of SECTIONS) {
    room(34);
    text(c, page, sec.toUpperCase(), M + 6, y, { size: 7, font: c.bold, color: ORANGE });
    y -= 14;
    for (const pt of CHECKLIST.filter((x) => x.section === sec)) {
      const r = byKey.get(pt.key);
      const remark = r?.remark ? wrap(c.font, 7.8, safe(c.font, r.remark), W - 30) : [];
      if (y - 15 - remark.length * 10 < BOTTOM) ({ page, y } = newPage(c));
      text(c, page, pt.label + (pt.critical ? "  (critical)" : ""), M + 6, y, { size: 8.6, font: pt.critical ? c.bold : c.font });
      const st = r?.answer === "yes" ? ["YES", GREEN] : r?.answer === "no" ? ["NO", RED] : r?.answer === "na" ? ["N.A.", MUTE] : ["–", FAINT];
      text(c, page, st[0] as string, A4.w - M - 6, y, { size: 8.4, font: c.bold, color: st[1] as typeof INK, right: true });
      y -= 12;
      remark.forEach((l) => { page.drawText(l, { x: M + 16, y, size: 7.8, font: c.italic, color: MUTE }); y -= 10; });
      hline(page, M, A4.w - M, y + 6, RULE, 0.4);
      y -= 4;
    }
    y -= 4;
  }

  // Strengths and corrective actions.
  if (a.strengths.trim()) {
    room(30 + wrap(c.font, 9, safe(c.font, a.strengths), W - 14).length * 12.5);
    y -= section(c, page, "Key strengths", y);
    y -= para(c, page, a.strengths.trim(), M + 9, y, W - 14, { size: 9, lead: 12.5 }) + 10;
  }
  room(40);
  y -= section(c, page, "Corrective actions", y);
  if (!a.actions.length) { text(c, page, "None.", M + 9, y, { size: 8.8, color: MUTE }); y -= 18; }
  a.actions.forEach((x, i) => {
    const lines = wrap(c.font, 8.8, safe(c.font, x.what), W - 170);
    if (y - lines.length * 12 - 6 < BOTTOM) ({ page, y } = newPage(c));
    text(c, page, String(i + 1), M + 6, y, { size: 8.8, font: c.bold, color: ORANGE });
    lines.forEach((l, k) => page.drawText(l, { x: M + 24, y: y - k * 12, size: 8.8, font: c.font, color: INK }));
    text(c, page, `by ${day(x.due_on)}`, A4.w - M - 70, y, { size: 8.4, right: true });
    text(c, page, x.done_on ? `Done ${day(x.done_on)}` : "Open", A4.w - M - 6, y, { size: 8.4, font: c.bold, color: x.done_on ? GREEN : MUTE, right: true });
    y -= lines.length * 12 + 6;
    hline(page, M, A4.w - M, y + 8, RULE, 0.4);
  });
  y -= 8;

  // Photo checks.
  room(30 + a.flags.length * 12);
  y -= section(c, page, "Photo checks", y);
  if (!a.flags.length) y -= para(c, page, "Every photo was taken in the app with a location, within 300 m of the gate and on the audit day.", M + 9, y, W - 14, { size: 8.6, color: MUTE }) + 6;
  for (const f of a.flags) y -= para(c, page, FLAG_WORDS[f] ?? f, M + 9, y, W - 14, { size: 8.6, color: AMBER }) + 2;
  y -= 10;
  text(c, page, "Recommendation by the auditor; decision by the owner of Sourcingo. For the Sourcingo team only.", M, Math.max(y, BOTTOM + 4), { size: 6.8, color: MUTE });

  await photoPages(c, photos, "Photos");
  return closeDoc(c);
}
