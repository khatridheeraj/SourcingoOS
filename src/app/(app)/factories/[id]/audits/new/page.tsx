import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import "@/components/qc-report.css";
import "../audit.css";
import { getMe } from "@/lib/auth";
import { AUDITORS } from "@/lib/factory-audit";
import { todayIST } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { AuditForm } from "./audit-form";

// Writing a factory audit on the floor, phone first: the profile as counted, the photos taken in the app with their
// place and time, the 27 points, then the auditor's recommendation. The owner decides afterwards.
export default async function NewAuditPage({ params }: PageProps<"/factories/[id]/audits/new">) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const me = await getMe();
  if (!me?.companyId || !AUDITORS.includes(me.role ?? "")) redirect(`/factories/${id}?denied=1`);
  const supabase = await createClient();
  const [{ data: f }, { data: prof }, { data: last }] = await Promise.all([
    supabase.from("factories").select("name, city").eq("id", id).maybeSingle(),
    supabase.from("factory_profiles").select("people, machines, pieces_month").eq("factory_id", id).maybeSingle(),
    // Its last audit's gate photo anchors where this one should be taken.
    supabase.from("factory_audits").select("id, ref_no, audit_on, factory_audit_photos(shot, lat, lng)").eq("factory_id", id).is("cancelled_at", null)
      .order("audit_on", { ascending: false }).order("created_at", { ascending: false }).limit(1),
  ]);
  if (!f) notFound();
  const prev = (last ?? [])[0] as { id: string; ref_no: string; audit_on: string; factory_audit_photos: { shot: string; lat: number | null; lng: number | null }[] } | undefined;
  const gate = prev?.factory_audit_photos.find((p) => p.shot === "gate" && p.lat != null && p.lng != null);
  return (
    <>
      <div className="head">
        <div className="grow min-w-0">
          <nav className="crumbs" aria-label="Breadcrumb"><Link href="/factories?view=list">Factories</Link><span aria-hidden>/</span><Link href={`/factories/${id}`}>{f.name}</Link><span aria-hidden>/</span><span>Audit</span></nav>
          <h1>Audit {f.name}</h1>
          <p>Fill it on the floor. Photos are taken here, with the phone&apos;s location. The owner decides once it is saved.</p>
        </div>
      </div>
      <AuditForm factoryId={id} factory={f.name} companyId={me.companyId} today={todayIST()}
        claimed={{ people: prof?.people ?? null, machines: prof?.machines ?? null, pieces_month: prof?.pieces_month ?? null }}
        lastGate={gate ? { lat: Number(gate.lat), lng: Number(gate.lng), ref: prev!.ref_no } : null} reAudit={!!prev} />
    </>
  );
}
