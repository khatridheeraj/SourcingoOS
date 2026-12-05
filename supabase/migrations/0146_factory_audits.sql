-- Factory audits and onboarding (Dheeraj, 4 Dec 2026): "an interested factory fills our onboarding form; someone from
-- the team visits and audits the factory; only an approved factory is sent the vendor agreement; work starts only after
-- it is signed." The form (0110), the papers and the PO block (0135) were there; this adds the audit as the gate:
--   * factory_audits (ref SG-FAR-YYYY-NNNN): the factory's profile as counted on the floor beside what it claimed, the
--     27-point checklist (Yes / No / N.A., a remark for every No), strengths, corrective actions, and photos taken in the
--     app with the phone's location and time. The database recounts the score and the critical Nos itself.
--   * The auditor recommends; only the owner decides: approved, approved with conditions (with a trial cap in pieces) or
--     not approved. An owner-approved audit is the visit: it writes the factory_verifications row (0094), so "Verified
--     by Sourcingo" keeps working everywhere. Taking an audit back takes its verification back.
--   * PO gates (po_send_blocker, release_factory_po): no factory PO when the latest audit is not approved, or waits on
--     the owner with a Not approved recommendation or a critical No; with conditions, no PO above the trial cap until
--     the owner gives full approval. A factory with no audit at all is not blocked, so current work carries on.
--   * The factory's own page reads only the result and the corrective actions (factory_audit_mine). Buyers read nothing.
-- Additive only: new tables and functions, and create-or-replace of po_send_blocker, release_factory_po and
-- can_upload_photo with one more branch each.

alter table public.companies add column if not exists next_audit_no integer not null default 1;

-- ================================================================ what an audit asks
-- The 27 checkpoints, word for word as src/lib/factory-audit.ts has them (factory-audit.test.ts compares the two).
create function public.factory_audit_points() returns table (key text, critical boolean, label text)
language sql immutable set search_path = '' as $$
  select * from (values
    ('floor_clean', false, 'Clean floor with clear walkways'),
    ('light_air', false, 'Lighting and ventilation'),
    ('store_racks', false, 'Fabric and trims store separate, on racks'),
    ('power_backup', false, 'Power backup'),
    ('fabric_inspected', false, 'Fabric inspected before cutting'),
    ('lot_shade', false, 'Fabric kept lot-wise and shade-wise'),
    ('shrinkage', false, 'Shrinkage checked and fabric relaxed'),
    ('panels_bundled', false, 'Cut panels numbered and bundled'),
    ('sample_on_line', false, 'Approved sample and tech pack on the line'),
    ('inline_checking', false, 'Inline checking'),
    ('needle_record', false, 'Broken needle record'),
    ('machines_kept', false, 'Machines maintained'),
    ('checking_tables', false, 'Checking tables with light and trained checkers'),
    ('measurements', false, 'Measurements checked against spec'),
    ('pass_alter_reject', false, 'Passed, alter and rejected kept separate'),
    ('press_pack_area', false, 'Clean pressing and packing area'),
    ('qc_person', false, 'Dedicated quality person, separate from production'),
    ('final_inspection', false, 'Final inspection before dispatch, with reports kept'),
    ('rejects_tracked', false, 'Rejection and alteration tracked order-wise'),
    ('no_child_labour', true, 'No child labour, age proof kept'),
    ('fire_safety', true, 'Fire extinguishers valid, exits clear'),
    ('welfare', false, 'First aid, drinking water, toilets'),
    ('wage_records', false, 'Attendance and wage records'),
    ('licences_valid', false, 'GST, Udyam and licence valid'),
    ('our_qc', true, 'Agrees to inline and final inspection by our QC'),
    ('no_subcontract', true, 'No sub-contracting without written approval'),
    ('accepts_agreement', false, 'Accepts the vendor agreement, including delivery terms')
  ) v (key, critical, label)
$$;

-- The result an audit's answers suggest (same rule as auditResult() in src/lib/factory-audit.ts).
create function public.factory_audit_suggest(p_yes integer, p_no integer, p_critical integer, p_contract_tailors boolean) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_critical > 0 or p_yes + p_no = 0 then 'not_approved'
    when p_yes::numeric / (p_yes + p_no) >= 0.85 then case when p_contract_tailors then 'conditional' else 'approved' end
    when p_yes::numeric / (p_yes + p_no) >= 0.65 then 'conditional'
    else 'not_approved' end
$$;
create function public.factory_audit_rank(p text) returns integer
language sql immutable set search_path = '' as $$ select case p when 'approved' then 2 when 'conditional' then 1 else 0 end $$;

-- Metres between two points (haversine), for the photo checks.
create function public.metres_apart(p_lat1 numeric, p_lng1 numeric, p_lat2 numeric, p_lng2 numeric) returns integer
language sql immutable set search_path = '' as $$
  select round(2 * 6371000 * asin(least(1, sqrt(
    power(sin(radians((p_lat2 - p_lat1)::float8) / 2), 2)
    + cos(radians(p_lat1::float8)) * cos(radians(p_lat2::float8)) * power(sin(radians((p_lng2 - p_lng1)::float8) / 2), 2)))))::integer
$$;
revoke execute on function public.factory_audit_points(), public.factory_audit_suggest(integer, integer, integer, boolean),
  public.factory_audit_rank(text), public.metres_apart(numeric, numeric, numeric, numeric) from public, anon;
grant execute on function public.factory_audit_points() to authenticated;

-- ================================================================ the audit
create table public.factory_audits (
  id uuid primary key,
  company_id uuid not null references public.companies (id),
  factory_id uuid not null,
  ref_no text not null check (ref_no ~ '^SG-FAR-[0-9]{4}-[0-9]{4,6}$'),
  audit_on date not null,
  kind text not null check (kind in ('new', 're')),
  -- Part 1 as counted on the floor: category, weekly holiday, MOQ, floor area, tables, machines by type, people by role
  -- (own and contract apart), brands, garments, fabrics, processes in-house and outsourced, sampling and production
  -- days, payment terms expected. Cleaned and checked by save_factory_audit.
  profile jsonb not null check (jsonb_typeof(profile) = 'object'),
  -- What the factory said in its own profile when the audit was saved, and what the auditor counted:
  -- {people, machines, pieces_month} each.
  claimed jsonb not null default '{}' check (jsonb_typeof(claimed) = 'object'),
  counted jsonb not null default '{}' check (jsonb_typeof(counted) = 'object'),
  -- [{key, answer: yes|no|na, remark}], all 27 points in order.
  checklist jsonb not null check (jsonb_typeof(checklist) = 'array'),
  yes_count smallint not null, no_count smallint not null, na_count smallint not null,
  score numeric(6, 4),
  critical_nos text[] not null default '{}',
  contract_tailors boolean not null default false,
  suggested text not null check (suggested in ('approved', 'conditional', 'not_approved')),
  strengths text check (length(strengths) <= 1000),
  recommendation text not null check (recommendation in ('approved', 'conditional', 'not_approved')),
  recommend_note text check (length(recommend_note) <= 500),
  -- Photo checks that failed somewhere on this audit: no_location, far_from_gate, far_from_last_audit, other_day.
  flags text[] not null default '{}',
  -- The owner's decision.
  decision text check (decision in ('approved', 'conditional', 'not_approved')),
  decision_note text check (length(decision_note) <= 500),
  trial_cap integer check (trial_cap between 1 and 10000000),
  decided_by uuid references public.profiles (id),
  decided_at timestamptz,
  verification_id uuid references public.factory_verifications (id),
  -- An older audit still waiting on the owner when a newer one was written: the newer one is decided instead.
  superseded_by uuid references public.factory_audits (id),
  created_by uuid not null default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now(),
  -- Saved by mistake: taken back, never deleted.
  cancelled_at timestamptz,
  cancelled_by uuid references public.profiles (id),
  cancel_reason text check (length(cancel_reason) <= 300),
  unique (company_id, ref_no),
  foreign key (company_id, factory_id) references public.factories (company_id, id),
  check ((decision = 'conditional' and trial_cap is not null) or (decision is distinct from 'conditional' and trial_cap is null)),
  check ((decision is null) = (decided_at is null))
);
create index factory_audits_factory_idx on public.factory_audits (factory_id, audit_on desc, created_at desc) where cancelled_at is null;
create index factory_audits_waiting_idx on public.factory_audits (company_id) where decision is null and cancelled_at is null and superseded_by is null;

create table public.factory_audit_photos (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id),
  audit_id uuid not null references public.factory_audits (id),
  position smallint not null,
  shot text not null check (shot in ('gate', 'store', 'cutting', 'stitching', 'finishing', 'packing', 'licences')),
  -- <company>/factory-audits/<factory>/<audit>/<file>: the team's eyes only (not the factory's files folder).
  path text not null unique,
  -- Read from the phone the moment the photo was taken (never from the picture's EXIF).
  lat numeric(9, 6) check (lat between -90 and 90),
  lng numeric(9, 6) check (lng between -180 and 180),
  accuracy numeric(9, 1) check (accuracy >= 0),
  taken_at timestamptz not null,
  -- Metres from this audit's gate photo, and for the gate photo, from the last audit's gate photo.
  from_gate integer,
  from_last_gate integer,
  flags text[] not null default '{}',
  check ((lat is null) = (lng is null))
);
create index factory_audit_photos_audit_idx on public.factory_audit_photos (audit_id, position);

create table public.factory_audit_actions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id),
  audit_id uuid not null references public.factory_audits (id),
  factory_id uuid not null,
  position smallint not null,
  what text not null check (length(btrim(what)) between 1 and 200),
  due_on date not null,
  done_on date,
  done_by uuid references public.profiles (id),
  foreign key (company_id, factory_id) references public.factories (company_id, id),
  check ((done_on is null) = (done_by is null))
);
create index factory_audit_actions_audit_idx on public.factory_audit_actions (audit_id, position);

-- The team reads audits (Accounts too, as it reads the factory's page); buyers and factory logins never do. Nothing is
-- written except through the functions below.
alter table public.factory_audits enable row level security;
alter table public.factory_audit_photos enable row level security;
alter table public.factory_audit_actions enable row level security;
revoke all on public.factory_audits, public.factory_audit_photos, public.factory_audit_actions from anon, authenticated;
grant select on public.factory_audits, public.factory_audit_photos, public.factory_audit_actions to authenticated;
create policy factory_audits_read on public.factory_audits for select to authenticated using (public.is_member(company_id));
create policy factory_audit_photos_read on public.factory_audit_photos for select to authenticated using (public.is_member(company_id));
create policy factory_audit_actions_read on public.factory_audit_actions for select to authenticated using (public.is_member(company_id));

-- The activity log records all three by itself (0020's history_attach).

-- Audit photos go in their own folder, which only the team that audits may fill and only the team may read
-- (can_read_order_file lets members read any company folder; factory and buyer readers have no branch for it).
create or replace function public.can_upload_photo(p_name text) returns boolean
language plpgsql stable set search_path = '' as $$
declare
  v_parts text[] := string_to_array(p_name, '/');
  v_company uuid := v_parts[1]::uuid;
begin
  if v_parts[2] = 'factory-audits' then
    return array_length(v_parts, 1) = 5 and v_company = public.current_company() and public.can_vouch_factory(v_company);
  end if;
  if v_parts[2] = 'factory-files' then
    return array_length(v_parts, 1) = 5 and v_parts[4] in ('certs', 'photos') and v_company = public.current_company()
       and (public.can_edit_orders(v_company) or public.is_quality(v_company) or coalesce(public.my_factory()::text = v_parts[3], false));
  end if;
  -- 0140's branch, kept: it was added in place, so this full definition carries it on.
  if v_parts[2] = 'buyer-files' then
    return array_length(v_parts, 1) = 4 and v_company = public.current_company()
       and (public.can_edit_buyer_profile(v_company) or coalesce(public.my_buyer()::text = v_parts[3], false));
  end if;
  if v_parts[2] = 'help' then
    return array_length(v_parts, 1) = 4 and v_parts[3] = auth.uid()::text and public.my_role(v_company) is not null;
  end if;
  if v_parts[2] = 'inquiries' then
    return public.can_edit_orders(v_company)
        or (array_length(v_parts, 1) = 4 and public.buyer_may_upload_inquiry(v_company, v_parts[3]::uuid));
  end if;
  if v_parts[3] = 'qc' then
    return public.is_quality(v_company);
  end if;
  if v_parts[3] = 'visits' then
    return array_length(v_parts, 1) = 5 and (public.is_quality(v_company) or public.can_edit_orders(v_company));
  end if;
  if v_parts[3] = 'factory' then
    return array_length(v_parts, 1) = 5 and public.factory_owns_line(v_company, v_parts[2]::uuid, v_parts[4]::uuid);
  end if;
  if v_parts[3] = 'samples' then
    return array_length(v_parts, 1) = 5 and (public.can_edit_orders(v_company) or public.buyer_owns_order(v_company, v_parts[2]::uuid));
  end if;
  if v_parts[3] = 'claims' then
    return array_length(v_parts, 1) = 5 and (public.can_edit_orders(v_company) or public.buyer_owns_order(v_company, v_parts[2]::uuid));
  end if;
  if v_parts[3] = 'notes' then
    return array_length(v_parts, 1) = 5 and public.is_member(v_company);
  end if;
  return public.can_edit_orders(v_company);
exception when invalid_text_representation then
  return false;
end $$;

-- ================================================================ saving an audit
-- A whole number from a field of p, or null when blank; anything else is refused with the field's name (0145's helper).
-- A text field, trimmed, null when blank, refused when longer than p_max.
create function public.audit_text(p jsonb, p_key text, p_max integer, p_label text) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v text := nullif(btrim(coalesce(p ->> p_key, '')), '');
begin
  if length(v) > p_max then
    raise exception '%: keep it under % letters.', p_label, p_max;
  end if;
  return v;
end $$;
revoke execute on function public.audit_text(jsonb, text, integer, text) from public, anon;

-- Saves an audit in one go: the audit with its recounted score, its photos (already uploaded into the audit's folder)
-- and its corrective actions. p_id is the audit's id, made on the phone so the photos could go into its folder first.
--   p: {audit_on, kind, profile: {...}, counted_pieces_month, checklist: [{key, answer, remark}], strengths,
--       recommendation, recommend_note}
--   p_photos: [{shot, path, lat, lng, accuracy, taken_at}]    p_actions: [{what, due_on}]
create function public.save_factory_audit(p_id uuid, p_factory uuid, p jsonb, p_photos jsonb, p_actions jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := public.current_company();
  v_on date;
  v_pr jsonb := coalesce(p -> 'profile', '{}');
  v_profile jsonb;
  v_tables jsonb := '{}';
  v_machines jsonb := '{}';
  v_crew jsonb := '{}';
  v_k text;
  v_label text;
  v_n integer;
  v_own integer; v_con integer;
  v_people integer := 0; v_mach integer := 0; v_pieces integer;
  v_tail_own integer := 0; v_tail_con integer := 0;
  v_row jsonb;
  v_pos integer := 0;
  v_check jsonb := '[]';
  v_seen text[] := '{}';
  v_yes integer := 0; v_no integer := 0; v_na integer := 0;
  v_crit text[] := '{}';
  v_pt record;
  v_suggested text;
  v_rec text := p ->> 'recommendation';
  v_note text;
  v_folder text;
  v_ref text;
  v_seq integer;
  v_lat numeric; v_lng numeric; v_acc numeric; v_at timestamptz;
  v_gate record;
  v_last record;
  v_flags text[];
  v_cl jsonb;
begin
  if not public.can_vouch_factory(v_company) then
    raise exception 'Only the owner, a manager, a merchandiser or Quality can write a factory audit.';
  end if;
  if not exists (select 1 from public.factories where id = p_factory and company_id = v_company) then
    raise exception 'That factory is not in your company.';
  end if;
  if p_id is null or exists (select 1 from public.factory_audits where id = p_id) then
    raise exception 'This audit is already saved. Reload the page.';
  end if;
  begin
    v_on := (p ->> 'audit_on')::date;
  exception when others then
    raise exception 'Pick the audit date.';
  end;
  if v_on is null or v_on > public.india_today() or v_on < public.india_today() - 30 then
    raise exception 'Pick the audit date: today or within the last 30 days.';
  end if;
  if coalesce(p ->> 'kind', '') not in ('new', 're') then
    raise exception 'Is this a new audit or a re-audit?';
  end if;

  -- Part 1. Each table: quantity, length and width in feet.
  if coalesce(v_pr ->> 'category', '') not in ('wovens', 'knits', 'both') then
    raise exception 'Does it make wovens, knits or both?';
  end if;
  if coalesce(v_pr ->> 'holiday', '') not in ('', 'sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'none') then
    raise exception 'Pick the weekly holiday from the list.';
  end if;
  foreach v_k in array array['cutting', 'checking', 'packing'] loop
    v_tables := v_tables || jsonb_build_object(v_k, jsonb_build_object(
      'qty', public.qc_report_int(coalesce(v_pr -> 'tables' -> v_k, '{}'), 'qty', initcap(v_k) || ' tables'),
      'length', public.qc_report_num(coalesce(v_pr -> 'tables' -> v_k, '{}'), 'length', initcap(v_k) || ' table length'),
      'width', public.qc_report_num(coalesce(v_pr -> 'tables' -> v_k, '{}'), 'width', initcap(v_k) || ' table width')));
  end loop;
  foreach v_k in array array['single_needle', 'overlock', 'flatlock', 'double_needle', 'fusing', 'button_hole', 'button_attach', 'bartack',
                             'binding_cutter', 'cutting_machine', 'steam_press', 'other'] loop
    v_n := public.qc_report_int(coalesce(v_pr -> 'machines', '{}'), v_k, 'Machines (' || replace(v_k, '_', ' ') || ')');
    v_machines := v_machines || jsonb_build_object(v_k, v_n);
    v_mach := v_mach + coalesce(v_n, 0);
  end loop;
  foreach v_k in array array['production_manager', 'merchandiser', 'cutting_master', 'stitching_supervisor', 'quality_controller', 'tailors',
                             'checkers', 'helpers', 'thread_cutters', 'press_men', 'packing', 'other'] loop
    v_label := replace(v_k, '_', ' ');
    v_own := public.qc_report_int(coalesce(v_pr -> 'crew' -> v_k, '{}'), 'own', initcap(v_label) || ', own');
    v_con := public.qc_report_int(coalesce(v_pr -> 'crew' -> v_k, '{}'), 'contract', initcap(v_label) || ', contract');
    v_crew := v_crew || jsonb_build_object(v_k, jsonb_build_object('own', v_own, 'contract', v_con));
    v_people := v_people + coalesce(v_own, 0) + coalesce(v_con, 0);
    if v_k = 'tailors' then
      v_tail_own := coalesce(v_own, 0); v_tail_con := coalesce(v_con, 0);
    end if;
  end loop;
  v_pieces := public.qc_report_int(p, 'counted_pieces_month', 'Pieces a month');
  if v_pieces is null or v_pieces < 1 then
    raise exception 'Write how many pieces a month the floor can make, as you counted it.';
  end if;
  v_profile := jsonb_build_object(
    'category', v_pr ->> 'category', 'holiday', nullif(v_pr ->> 'holiday', ''),
    'moq', public.qc_report_int(v_pr, 'moq', 'MOQ per style'),
    'floor_area', public.qc_report_int(v_pr, 'floor_area', 'Floor area'),
    'tables', v_tables, 'machines', v_machines, 'crew', v_crew,
    'machines_other', public.audit_text(v_pr, 'machines_other', 80, 'Other machines'),
    'crew_other', public.audit_text(v_pr, 'crew_other', 80, 'Other people'),
    'brands', public.audit_text(v_pr, 'brands', 300, 'Brands'),
    'garments', public.audit_text(v_pr, 'garments', 300, 'Garments'),
    'fabrics', public.audit_text(v_pr, 'fabrics', 300, 'Fabrics'),
    'inhouse', public.audit_text(v_pr, 'inhouse', 300, 'In-house processes'),
    'outsourced', public.audit_text(v_pr, 'outsourced', 300, 'Outsourced processes'),
    'sampling_days', public.qc_report_int(v_pr, 'sampling_days', 'Sampling days'),
    'production_days', public.qc_report_int(v_pr, 'production_days', 'Production days'),
    'payment_terms', public.audit_text(v_pr, 'payment_terms', 120, 'Payment terms expected'));

  -- Part 2. Every point once, in the list's order; a remark for every No. The counts are made here, not taken.
  if jsonb_typeof(coalesce(p -> 'checklist', 'null')) <> 'array' then
    raise exception 'Answer the checklist.';
  end if;
  for v_row in select * from jsonb_array_elements(p -> 'checklist') loop
    if not exists (select 1 from public.factory_audit_points() x where x.key = v_row ->> 'key') or (v_row ->> 'key') = any (v_seen) then
      raise exception 'The checklist is not right. Reload the page and try again.';
    end if;
    v_seen := v_seen || (v_row ->> 'key');
  end loop;
  for v_pt in select * from public.factory_audit_points() loop
    v_row := null;
    select x into v_row from jsonb_array_elements(p -> 'checklist') x where x ->> 'key' = v_pt.key;
    if coalesce(v_row ->> 'answer', '') not in ('yes', 'no', 'na') then
      raise exception 'Answer every point: “%” is still open.', v_pt.label;
    end if;
    if v_row ->> 'answer' = 'no' and length(btrim(coalesce(v_row ->> 'remark', ''))) < 2 then
      raise exception 'Write a remark for every No: “%”.', v_pt.label;
    end if;
    if length(coalesce(v_row ->> 'remark', '')) > 300 then
      raise exception '“%”: keep the remark under 300 letters.', v_pt.label;
    end if;
    case v_row ->> 'answer' when 'yes' then v_yes := v_yes + 1; when 'no' then v_no := v_no + 1; else v_na := v_na + 1; end case;
    if v_row ->> 'answer' = 'no' and v_pt.critical then
      v_crit := v_crit || v_pt.key;
    end if;
    v_check := v_check || jsonb_build_object('key', v_pt.key, 'answer', v_row ->> 'answer', 'remark', nullif(btrim(coalesce(v_row ->> 'remark', '')), ''));
  end loop;
  v_suggested := public.factory_audit_suggest(v_yes, v_no, cardinality(v_crit), v_tail_con * 2 > v_tail_own + v_tail_con);

  if coalesce(v_rec, '') not in ('approved', 'conditional', 'not_approved') then
    raise exception 'Pick your recommendation.';
  end if;
  v_note := public.audit_text(p, 'recommend_note', 500, 'Why you recommend it');
  if public.factory_audit_rank(v_rec) > public.factory_audit_rank(v_suggested) and coalesce(length(v_note), 0) < 3 then
    raise exception 'The checklist suggests %. To recommend more, say why.',
      case v_suggested when 'conditional' then 'Approved with conditions' else 'Not approved' end;
  end if;

  -- The factory's claim, from its own profile as it stands now.
  select jsonb_build_object('people', fp.people, 'machines', fp.machines, 'pieces_month', fp.pieces_month) into v_cl
  from public.factory_profiles fp where fp.factory_id = p_factory;

  update public.companies set next_audit_no = next_audit_no + 1 where id = v_company returning next_audit_no - 1 into v_seq;
  v_ref := 'SG-FAR-' || to_char(v_on, 'YYYY') || '-' || lpad(v_seq::text, 4, '0');

  insert into public.factory_audits (id, company_id, factory_id, ref_no, audit_on, kind, profile, claimed, counted, checklist,
    yes_count, no_count, na_count, score, critical_nos, contract_tailors, suggested, strengths, recommendation, recommend_note)
  values (p_id, v_company, p_factory, v_ref, v_on, p ->> 'kind', v_profile,
    coalesce(v_cl, jsonb_build_object('people', null, 'machines', null, 'pieces_month', null)),
    jsonb_build_object('people', nullif(v_people, 0), 'machines', nullif(v_mach, 0), 'pieces_month', v_pieces), v_check,
    v_yes, v_no, v_na, case when v_yes + v_no > 0 then round(v_yes::numeric / (v_yes + v_no), 4) end, v_crit,
    v_tail_con * 2 > v_tail_own + v_tail_con, v_suggested, public.audit_text(p, 'strengths', 1000, 'Key strengths'), v_rec, v_note);

  -- Corrective actions: what, and the day to do it by. With conditions, the actions are the conditions.
  if jsonb_typeof(coalesce(p_actions, '[]')) <> 'array' or jsonb_array_length(coalesce(p_actions, '[]')) > 20 then
    raise exception 'Keep the corrective actions under 20.';
  end if;
  v_pos := 0;
  for v_row in select * from jsonb_array_elements(coalesce(p_actions, '[]')) loop
    v_pos := v_pos + 1;
    if length(btrim(coalesce(v_row ->> 'what', ''))) not between 1 and 200 then
      raise exception 'Corrective action %: write what to do, under 200 letters.', v_pos;
    end if;
    begin
      if (v_row ->> 'due_on')::date < v_on or (v_row ->> 'due_on')::date > v_on + 365 then
        raise exception 'range';
      end if;
    exception when others then
      raise exception 'Corrective action %: pick the day to do it by, from the audit date to a year after.', v_pos;
    end;
    insert into public.factory_audit_actions (company_id, audit_id, factory_id, position, what, due_on)
    values (v_company, p_id, p_factory, v_pos, btrim(v_row ->> 'what'), (v_row ->> 'due_on')::date);
  end loop;
  if v_rec = 'conditional' and v_pos = 0 then
    raise exception 'Approved with conditions: add the corrective actions that are the conditions.';
  end if;

  -- Photos: each in this audit's folder, every shot on the list at least once, at most three of each.
  v_folder := v_company::text || '/factory-audits/' || p_factory::text || '/' || p_id::text || '/';
  if jsonb_typeof(coalesce(p_photos, '[]')) <> 'array' or jsonb_array_length(coalesce(p_photos, '[]')) > 21 then
    raise exception 'Up to three photos of each shot.';
  end if;
  v_pos := 0;
  for v_row in select * from jsonb_array_elements(coalesce(p_photos, '[]')) loop
    v_pos := v_pos + 1;
    if coalesce(v_row ->> 'path', '') not like v_folder || '%' or (v_row ->> 'path') like '%..%' or array_length(string_to_array(v_row ->> 'path', '/'), 1) <> 5 then
      raise exception 'Those photos are not from this audit. Take them again.';
    end if;
    if coalesce(v_row ->> 'shot', '') not in ('gate', 'store', 'cutting', 'stitching', 'finishing', 'packing', 'licences') then
      raise exception 'Photo %: pick which shot it is.', v_pos;
    end if;
    begin
      v_lat := nullif(v_row ->> 'lat', '')::numeric; v_lng := nullif(v_row ->> 'lng', '')::numeric;
      v_acc := nullif(v_row ->> 'accuracy', '')::numeric; v_at := (v_row ->> 'taken_at')::timestamptz;
    exception when others then
      raise exception 'Photo %: its place or time is not right. Take it again.', v_pos;
    end;
    if v_at is null or v_at > now() + interval '10 minutes' or v_at < now() - interval '31 days'
       or (v_lat is null) <> (v_lng is null) or v_lat not between -90 and 90 or v_lng not between -180 and 180 or v_acc < 0 then
      raise exception 'Photo %: its place or time is not right. Take it again.', v_pos;
    end if;
    insert into public.factory_audit_photos (company_id, audit_id, position, shot, path, lat, lng, accuracy, taken_at)
    values (v_company, p_id, v_pos, v_row ->> 'shot', v_row ->> 'path', round(v_lat, 6), round(v_lng, 6), round(v_acc, 1), v_at);
  end loop;
  select string_agg(s, ', ') into v_k from unnest(array['gate', 'store', 'cutting', 'stitching', 'finishing', 'packing', 'licences']) s
  where not exists (select 1 from public.factory_audit_photos ph where ph.audit_id = p_id and ph.shot = s);
  if v_k is not null then
    raise exception 'Take every photo on the list. Missing: %.', replace(v_k, 'gate', 'gate with board');
  end if;
  if exists (select 1 from public.factory_audit_photos where audit_id = p_id group by shot having count(*) > 3) then
    raise exception 'Up to three photos of each shot.';
  end if;

  -- The photo checks: no location; over 300 m from this audit's gate photo; a gate over 300 m from the last audit's
  -- gate; taken on another day than the audit's.
  select lat, lng, id into v_gate from public.factory_audit_photos where audit_id = p_id and shot = 'gate' and lat is not null order by position limit 1;
  select ph.lat, ph.lng into v_last from public.factory_audit_photos ph join public.factory_audits a on a.id = ph.audit_id
  where a.factory_id = p_factory and a.id <> p_id and a.cancelled_at is null and ph.shot = 'gate' and ph.lat is not null
  order by a.audit_on desc, a.created_at desc, ph.position limit 1;
  update public.factory_audit_photos ph set
    from_gate = case when ph.lat is not null and v_gate.id is not null then public.metres_apart(v_gate.lat, v_gate.lng, ph.lat, ph.lng) end,
    from_last_gate = case when ph.id = v_gate.id and v_last.lat is not null then public.metres_apart(v_last.lat, v_last.lng, ph.lat, ph.lng) end
  where ph.audit_id = p_id;
  update public.factory_audit_photos ph set flags = array_remove(array[
      case when ph.lat is null then 'no_location' end,
      case when ph.from_gate > 300 then 'far_from_gate' end,
      case when ph.from_last_gate > 300 then 'far_from_last_audit' end,
      case when (ph.taken_at at time zone 'Asia/Kolkata')::date <> v_on then 'other_day' end], null)
  where ph.audit_id = p_id;
  select coalesce(array_agg(distinct f order by f), '{}') into v_flags from public.factory_audit_photos ph, unnest(ph.flags) f where ph.audit_id = p_id;
  update public.factory_audits set flags = v_flags where id = p_id;

  -- An older audit still waiting on the owner is now superseded by this one.
  update public.factory_audits set superseded_by = p_id
  where factory_id = p_factory and id <> p_id and decision is null and cancelled_at is null and superseded_by is null;
  -- The visit it was booked for is done.
  update public.factory_profiles set visit_asked_at = null where factory_id = p_factory and visit_on is not null and visit_on <= public.india_today();
  return jsonb_build_object('id', p_id, 'ref_no', v_ref);
end $$;
revoke execute on function public.save_factory_audit(uuid, uuid, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.save_factory_audit(uuid, uuid, jsonb, jsonb, jsonb) to authenticated;

-- ================================================================ the owner decides
-- Approved, approved with conditions (a trial cap in pieces) or not approved, on the factory's latest audit. Approving
-- against the recommendation, or with a critical No, needs a written note. The decision may be changed later (with
-- conditions to full approval after the trial). An approval writes the "Verified by Sourcingo" visit; not approved
-- takes it back.
create function public.decide_factory_audit(p_audit uuid, p_decision text, p_note text, p_trial_cap integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  a public.factory_audits%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_ver uuid;
begin
  select * into a from public.factory_audits where id = p_audit and company_id = public.current_company() for update;
  if a.id is null then
    raise exception 'That audit is not here any more. Reload the page.';
  end if;
  if not public.is_owner(a.company_id) then
    raise exception 'Only the owner decides on a factory audit.';
  end if;
  if a.cancelled_at is not null then
    raise exception 'That audit was taken back.';
  end if;
  if exists (select 1 from public.factory_audits b where b.factory_id = a.factory_id and b.cancelled_at is null and b.id <> a.id
             and (b.audit_on, b.created_at) > (a.audit_on, a.created_at)) then
    raise exception 'A newer audit of this factory is the one to decide.';
  end if;
  if coalesce(p_decision, '') not in ('approved', 'conditional', 'not_approved') then
    raise exception 'Pick approve, approve with conditions or not approved.';
  end if;
  if length(v_note) > 500 then
    raise exception 'Keep the note under 500 letters.';
  end if;
  if public.factory_audit_rank(p_decision) > public.factory_audit_rank(a.recommendation) and coalesce(length(v_note), 0) < 3 then
    raise exception 'The auditor recommended %. To decide more, write why.',
      case a.recommendation when 'conditional' then 'approval with conditions' else 'not approving' end;
  end if;
  if p_decision <> 'not_approved' and cardinality(a.critical_nos) > 0 and coalesce(length(v_note), 0) < 3 then
    raise exception 'A critical point was answered No. To approve anyway, write why.';
  end if;
  if p_decision = 'conditional' and (p_trial_cap is null or p_trial_cap < 1) then
    raise exception 'With conditions: give the trial cap, the most pieces one PO may have until full approval.';
  end if;

  v_ver := a.verification_id;
  if p_decision in ('approved', 'conditional')
     and (v_ver is null or exists (select 1 from public.factory_verifications where id = v_ver and cancelled_at is not null)) then
    insert into public.factory_verifications (company_id, factory_id, visited_on, gst_ok, udyam_no, note)
    select a.company_id, a.factory_id, a.audit_on,
           coalesce((select x ->> 'answer' = 'yes' from jsonb_array_elements(a.checklist) x where x ->> 'key' = 'licences_valid'), false),
           f.udyam_no, 'Factory audit ' || a.ref_no
    from public.factories f where f.id = a.factory_id
    returning id into v_ver;
  elsif p_decision = 'not_approved' and v_ver is not null then
    update public.factory_verifications set cancelled_at = now(), cancelled_by = auth.uid() where id = v_ver and cancelled_at is null;
  end if;

  update public.factory_audits set decision = p_decision, decision_note = v_note,
    trial_cap = case when p_decision = 'conditional' then p_trial_cap end,
    decided_by = auth.uid(), decided_at = now(), verification_id = v_ver
  where id = a.id;
end $$;
revoke execute on function public.decide_factory_audit(uuid, text, text, integer) from public, anon;
grant execute on function public.decide_factory_audit(uuid, text, text, integer) to authenticated;

-- Taking an audit back (saved by mistake): by the auditor who wrote it, or the owner. Its verification goes with it,
-- and an audit it had superseded waits on the owner again.
create function public.cancel_factory_audit(p_audit uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  a public.factory_audits%rowtype;
begin
  select * into a from public.factory_audits where id = p_audit and company_id = public.current_company() for update;
  if a.id is null then
    raise exception 'That audit is not here any more. Reload the page.';
  end if;
  if not (public.is_owner(a.company_id) or (a.created_by = auth.uid() and public.can_vouch_factory(a.company_id))) then
    raise exception 'Only the owner or the person who wrote the audit can take it back.';
  end if;
  if a.cancelled_at is not null then
    raise exception 'That audit is already taken back. Reload the page.';
  end if;
  if length(btrim(coalesce(p_reason, ''))) not between 3 and 300 then
    raise exception 'Say why it is taken back.';
  end if;
  update public.factory_audits set cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = btrim(p_reason) where id = a.id;
  if a.verification_id is not null then
    update public.factory_verifications set cancelled_at = now(), cancelled_by = auth.uid() where id = a.verification_id and cancelled_at is null;
  end if;
  update public.factory_audits set superseded_by = null where superseded_by = a.id;
end $$;
revoke execute on function public.cancel_factory_audit(uuid, text) from public, anon;
grant execute on function public.cancel_factory_audit(uuid, text) to authenticated;

-- A corrective action ticked off (or back on) by the team that audits.
create function public.tick_audit_action(p_action uuid, p_done boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := public.current_company();
begin
  if not public.can_vouch_factory(v_company) then
    raise exception 'Only the owner, a manager, a merchandiser or Quality can tick off a corrective action.';
  end if;
  update public.factory_audit_actions x set done_on = case when p_done then public.india_today() end, done_by = case when p_done then auth.uid() end
  where x.id = p_action and x.company_id = v_company
    and exists (select 1 from public.factory_audits a where a.id = x.audit_id and a.cancelled_at is null);
  if not found then
    raise exception 'That action is not here any more. Reload the page.';
  end if;
end $$;
revoke execute on function public.tick_audit_action(uuid, boolean) from public, anon;
grant execute on function public.tick_audit_action(uuid, boolean) to authenticated;

-- ================================================================ no PO past the audit
-- Why a factory's audit stops a PO of p_pieces, or null. Reads the factory's latest audit not taken back. No audit at
-- all: no block, so the factories already working carry on.
create function public.factory_audit_blocker(p_factory uuid, p_pieces numeric) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when a.decision = 'not_approved' then
      'The factory''s audit ' || a.ref_no || ' was not approved. No PO until a new audit is approved by the owner.'
    when a.decision is null and (a.recommendation = 'not_approved' or cardinality(a.critical_nos) > 0) then
      'The factory''s audit ' || a.ref_no || ' ' || case when cardinality(a.critical_nos) > 0 then 'found a critical problem' else 'recommends not approving it' end
      || ' and waits for the owner. No PO until the owner approves it.'
    when a.decision = 'conditional' and coalesce(p_pieces, 0) > a.trial_cap then
      'The factory is approved with conditions for trial POs up to ' || to_char(a.trial_cap, 'FM99,99,99,999') || ' pieces; this PO has '
      || to_char(p_pieces, 'FM99,99,99,999') || '. The owner gives full approval on its audit ' || a.ref_no || ' first.'
  end
  from (select * from public.factory_audits where factory_id = p_factory and cancelled_at is null
        order by audit_on desc, created_at desc limit 1) a
$$;
revoke execute on function public.factory_audit_blocker(uuid, numeric) from public, anon;
grant execute on function public.factory_audit_blocker(uuid, numeric) to authenticated;

-- The pieces a factory PO carries: its styles on the order.
create function public.factory_po_pieces(p_order uuid, p_factory uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(qty), 0) from public.order_lines where order_id = p_order and factory_id = p_factory and removed_at is null
$$;
revoke execute on function public.factory_po_pieces(uuid, uuid) from public, anon;

-- 0135's, with the audit gate before the papers.
create or replace function public.po_send_blocker(p_order uuid, p_factory uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_missing text;
begin
  select string_agg(style, ', ' order by position) into v_missing from public.order_lines
  where order_id = p_order and factory_id = p_factory and removed_at is null and photo_path is null;
  if v_missing is not null then
    return 'Add the style photo first: ' || v_missing || '. The factory works from the picture.';
  end if;
  if not exists (select 1 from public.factories where id = p_factory and email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$') then
    return 'Add the factory''s email in PO details first, so the PO can be emailed once it is approved.';
  end if;
  return coalesce(public.factory_audit_blocker(p_factory, public.factory_po_pieces(p_order, p_factory)), public.factory_kyc_blocker(p_factory));
end $$;

-- 0135's, with the audit gate: the owner can't approve a PO the factory's audit stops either.
create or replace function public.release_factory_po(p_order uuid, p_factory uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid;
  v_block text;
  f public.factory_pos;
begin
  select company_id into v_company from public.orders where id = p_order and status = 'open';
  if v_company is null or not public.can_edit_orders(v_company) then
    raise exception 'Only the orders team can release a factory PO on an open order.';
  end if;
  if not public.is_owner(v_company) then
    raise exception 'Only the owner approves and releases a factory PO. Send the PO for approval.';
  end if;
  select * into f from public.factory_pos where order_id = p_order and factory_id = p_factory for update;
  if f.released_at is not null then
    return;
  end if;
  v_block := coalesce(public.release_blocker(p_order, p_factory),
                      public.factory_audit_blocker(p_factory, public.factory_po_pieces(p_order, p_factory)),
                      public.factory_kyc_blocker(p_factory));
  if v_block is not null then
    raise exception '%', v_block;
  end if;
  update public.factory_pos set released_at = now(), released_by = auth.uid(), lock_note = null, lock_note_at = null
  where id = f.id and released_at is null;
  -- The plan as released is the baseline that later lateness is measured from.
  update public.line_stages s set baseline_on = s.planned_on
  from public.order_lines l
  where l.id = s.line_id and l.order_id = p_order and l.factory_id = p_factory and l.removed_at is null
    and s.baseline_on is null and s.planned_on is not null and not s.not_needed;
  -- Approved means sent: the PO email goes out with the next run of the email task.
  if public.po_send_blocker(p_order, p_factory) is null then
    update public.factory_pos fp set mail_to = lower(btrim(fa.email)),
      mail_cc = (select lower(p.email) from public.profiles p where p.id = f.lock_requested_by and p.id is distinct from auth.uid()),
      mail_requested_at = now(), mail_requested_by = auth.uid(), reply_at = null, reply_text = null, updated_at = now()
    from public.factories fa
    where fp.id = f.id and fa.id = p_factory;
  end if;
end $$;

-- ================================================================ the factory's own page
-- Its latest audit: the result (or that it waits on review) and the corrective actions with their dates. Never the
-- score, the checkpoints, the remarks, the photos or who wrote it.
create function public.factory_audit_mine() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'audit_on', a.audit_on,
    'result', coalesce(a.decision, 'pending'),
    'decided_on', (a.decided_at at time zone 'Asia/Kolkata')::date,
    'actions', coalesce((select jsonb_agg(jsonb_build_object('what', x.what, 'due_on', x.due_on, 'done_on', x.done_on) order by x.position)
                         from public.factory_audit_actions x where x.audit_id = a.id), '[]'::jsonb))
  from public.factory_audits a
  where a.factory_id = public.viewing_factory() and a.company_id = public.current_company() and a.cancelled_at is null
  order by a.audit_on desc, a.created_at desc limit 1
$$;
revoke execute on function public.factory_audit_mine() from public, anon;
grant execute on function public.factory_audit_mine() to authenticated;
