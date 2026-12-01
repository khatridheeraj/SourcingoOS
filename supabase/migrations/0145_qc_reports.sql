-- QC reports (Dheeraj, 1 Dec 2026: "merge it very properly so reports can be created from the OS itself").
-- Two documents Quality writes and sends, both made inside the OS from the order's own data and kept on record:
--   * the Sample Comment Sheet (ref SG-SCS-YYYY-NNNN): one page after checking a sample, each point as
--     area / observation / correction, with the result Not approved / Approved with comments / Approved;
--   * the Inspection Report (ref SG-QIR-YYYY-NNNN): the team's inline / midline / final format (N-MKP1012):
--     quantities (PO, fabric issued and average, cut, packed, inspected), the defect table by critical / major /
--     minor, the 14-point checklist, AQL, measurements, general comments, Pass / Re-check / Fail, photos.
-- Each report IS a QC check: one call saves the check (record_qc, with the PDF as its report and the photos),
-- the report behind it and, for an inspection, its defect lines (so defect analytics and the Factory Record count
-- them). All or nothing: a report can't be half saved.

alter table public.companies add column if not exists next_sheet_no integer not null default 1;
alter table public.companies add column if not exists next_inspection_no integer not null default 1;

create table public.qc_reports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id),
  check_id uuid not null unique references public.qc_checks (id),
  order_id uuid not null,
  line_id uuid not null references public.order_lines (id),
  kind text not null check (kind in ('sheet', 'inspection')),
  ref_no text not null,
  verdict text not null,
  summary text not null check (length(btrim(summary)) between 1 and 400),
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  created_by uuid not null default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now(),
  unique (company_id, ref_no),
  foreign key (company_id, order_id) references public.orders (company_id, id),
  check ((kind = 'sheet' and ref_no ~ '^SG-SCS-[0-9]{4}-[0-9]{4,6}$' and verdict in ('not_approved', 'approved_with_comments', 'approved'))
      or (kind = 'inspection' and ref_no ~ '^SG-QIR-[0-9]{4}-[0-9]{4,6}$' and verdict in ('pass', 'recheck', 'fail')))
);
create index qc_reports_company_idx on public.qc_reports (company_id, created_at desc);
create index qc_reports_order_idx on public.qc_reports (order_id);

alter table public.qc_reports enable row level security;
revoke all on public.qc_reports from anon, authenticated;
grant select on public.qc_reports to authenticated;
-- The whole team reads reports, as it reads the checks they sit on.
create policy qc_reports_read on public.qc_reports for select to authenticated using (public.is_member(company_id));

-- The next ref number, taken before the PDF is made because it is printed on it. A number taken for a report that
-- is then not saved stays unused: numbers are unique, not gap-free. Quality and the owner only.
create or replace function public.reserve_qc_report_ref(p_kind text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := public.current_company();
  v_n integer;
begin
  if not public.is_quality(v_company) then
    raise exception 'Only the Quality team writes QC reports.';
  end if;
  if p_kind = 'sheet' then
    update public.companies set next_sheet_no = next_sheet_no + 1 where id = v_company returning next_sheet_no - 1 into v_n;
    return 'SG-SCS-' || to_char(public.india_today(), 'YYYY') || '-' || lpad(v_n::text, 4, '0');
  elsif p_kind = 'inspection' then
    update public.companies set next_inspection_no = next_inspection_no + 1 where id = v_company returning next_inspection_no - 1 into v_n;
    return 'SG-QIR-' || to_char(public.india_today(), 'YYYY') || '-' || lpad(v_n::text, 4, '0');
  end if;
  raise exception 'Pick a comment sheet or an inspection report.';
end $$;
revoke execute on function public.reserve_qc_report_ref(text) from public, anon;
grant execute on function public.reserve_qc_report_ref(text) to authenticated;

-- A whole number from a report field, or null when blank. Anything else is refused with the field's name.
create or replace function public.qc_report_int(p jsonb, p_key text, p_label text) returns integer
language plpgsql immutable set search_path = '' as $$
declare
  v text := nullif(btrim(coalesce(p ->> p_key, '')), '');
  v_n numeric;
begin
  if v is null then return null; end if;
  begin
    v_n := v::numeric;
  exception when others then
    raise exception '% must be a number.', p_label;
  end;
  if v_n < 0 or v_n <> trunc(v_n) or v_n > 10000000 then
    raise exception '% must be a whole number, 0 or more.', p_label;
  end if;
  return v_n::integer;
end $$;
-- The same for a measure with decimals (fabric in metres, average per piece).
create or replace function public.qc_report_num(p jsonb, p_key text, p_label text) returns numeric
language plpgsql immutable set search_path = '' as $$
declare
  v text := nullif(btrim(coalesce(p ->> p_key, '')), '');
  v_n numeric;
begin
  if v is null then return null; end if;
  begin
    v_n := v::numeric;
  exception when others then
    raise exception '% must be a number.', p_label;
  end;
  if v_n < 0 or v_n > 10000000 then
    raise exception '% must be 0 or more.', p_label;
  end if;
  return round(v_n, 3);
end $$;
revoke execute on function public.qc_report_int(jsonb, text, text), public.qc_report_num(jsonb, text, text) from public, anon;

-- Saves a report in one go: the QC check (record_qc: p_check {id, line_id, kind, checked_on, result,
-- pieces_checked, defects, notes} with p_files, the PDF and photos), then the report behind it.
-- p_report: {kind, ref_no, verdict, summary, body}. The body is checked field by field and stored as cleaned here.
create or replace function public.record_qc_report(p_order uuid, p_check jsonb, p_files jsonb, p_report jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := public.current_company();
  v_kind text := p_report ->> 'kind';
  v_verdict text := p_report ->> 'verdict';
  v_b jsonb := coalesce(p_report -> 'body', '{}');
  v_check uuid;
  v_c public.qc_checks%rowtype;
  v_row jsonb;
  v_pos integer := 0;
  v_rows jsonb := '[]';
  v_seen text[] := '{}';
  v_name text;
  v_n integer;
  v_crit integer; v_maj integer; v_min integer;
  v_total integer := 0;
  v_body jsonb;
  v_id uuid;
  v_folder text;
begin
  if not public.is_quality(v_company) then
    raise exception 'Only the Quality team writes QC reports.';
  end if;
  if v_kind not in ('sheet', 'inspection') then
    raise exception 'Pick a comment sheet or an inspection report.';
  end if;
  if jsonb_typeof(v_b) <> 'object' then
    raise exception 'The report is empty. Reload the page and try again.';
  end if;
  -- The check's result follows the report's verdict, so the ship gate and Home read the same as the PDF.
  if (v_kind = 'sheet' and v_verdict not in ('not_approved', 'approved_with_comments', 'approved'))
     or (v_kind = 'inspection' and v_verdict not in ('pass', 'recheck', 'fail')) then
    raise exception 'Pick the result.';
  end if;
  if (p_check ->> 'result') is distinct from (case when v_verdict in ('approved', 'approved_with_comments', 'pass') then 'pass' else 'fail' end) then
    raise exception 'The check''s result does not match the report. Reload the page and try again.';
  end if;
  if v_kind = 'sheet' and (p_check ->> 'kind') not in ('fit_sample', 'pp_sample', 'size_set', 'inline', 'final') then
    raise exception 'A comment sheet is for a sample check.';
  end if;
  if v_kind = 'inspection' and (p_check ->> 'kind') not in ('inline', 'midline', 'final', 'recheck') then
    raise exception 'An inspection report is for an inline, midline, final or re-check inspection.';
  end if;

  v_check := public.record_qc(p_order, p_check, p_files);
  select * into v_c from public.qc_checks where id = v_check;
  v_folder := v_company::text || '/' || p_order::text || '/qc/' || v_check::text || '/';
  if not exists (select 1 from public.qc_photos where qc_id = v_check and kind = 'report') then
    raise exception 'The PDF didn''t upload. Try again.';
  end if;

  if v_kind = 'sheet' then
    if jsonb_typeof(coalesce(v_b -> 'rows', 'null')) <> 'array' or jsonb_array_length(v_b -> 'rows') not between 1 and 40 then
      raise exception 'A sheet has between 1 and 40 points.';
    end if;
    for v_row in select * from jsonb_array_elements(v_b -> 'rows') loop
      v_pos := v_pos + 1;
      if nullif(btrim(coalesce(v_row ->> 'observation', '')), '') is null then
        raise exception 'Point %: write the observation.', v_pos;
      end if;
      if nullif(btrim(coalesce(v_row ->> 'correction', '')), '') is null then
        raise exception 'Point %: write the correction required.', v_pos;
      end if;
      if length(coalesce(v_row ->> 'area', '')) > 300 or length(v_row ->> 'observation') > 300 or length(v_row ->> 'correction') > 300 then
        raise exception 'Point %: keep each cell under 300 letters.', v_pos;
      end if;
      v_rows := v_rows || jsonb_build_object('area', btrim(coalesce(v_row ->> 'area', '')), 'observation', btrim(v_row ->> 'observation'),
                                             'correction', btrim(v_row ->> 'correction'));
    end loop;
    if coalesce(v_b ->> 'stage', '') not in ('proto', 'fit', 'pp', 'size_set', 'top', 'shipment') then
      raise exception 'Pick the sample stage.';
    end if;
    if length(btrim(coalesce(v_b ->> 'next_step', ''))) not between 1 and 400 then
      raise exception 'Write the next step.';
    end if;
    v_body := jsonb_build_object('stage', v_b ->> 'stage', 'size', left(nullif(btrim(coalesce(v_b ->> 'size', '')), ''), 40),
                                 'next_step', btrim(v_b ->> 'next_step'), 'rows', v_rows);
  else
    -- Inspection: quantities, defects by class, checklist, measurements, comments.
    v_n := public.qc_report_int(v_b, 'inspected_qty', 'Quantity inspected');
    if v_n is null or v_n < 1 then
      raise exception 'How many pieces were inspected?';
    end if;
    if v_n is distinct from v_c.pieces_checked then
      raise exception 'Quantity inspected must match the check''s pieces checked.';
    end if;
    if jsonb_typeof(coalesce(v_b -> 'defects', '[]')) <> 'array' or jsonb_array_length(coalesce(v_b -> 'defects', '[]')) > 40 then
      raise exception 'Keep the defect list under 40 lines.';
    end if;
    -- Defect lines also go to qc_defects, one per class, so analytics see them as any other check's defects.
    for v_row in select * from jsonb_array_elements(coalesce(v_b -> 'defects', '[]')) loop
      v_pos := v_pos + 1;
      v_name := nullif(btrim(regexp_replace(coalesce(v_row ->> 'defect', ''), '\s+', ' ', 'g')), '');
      if v_name is null then raise exception 'Defect %: write what it is.', v_pos; end if;
      if char_length(v_name) > 80 then raise exception 'Defect %: keep it under 80 letters.', v_pos; end if;
      if lower(v_name) = any (v_seen) then raise exception 'Defect %: % is already on the list.', v_pos, v_name; end if;
      v_seen := v_seen || lower(v_name);
      v_crit := coalesce(public.qc_report_int(v_row, 'critical', format('Defect %s critical', v_pos)), 0);
      v_maj := coalesce(public.qc_report_int(v_row, 'major', format('Defect %s major', v_pos)), 0);
      v_min := coalesce(public.qc_report_int(v_row, 'minor', format('Defect %s minor', v_pos)), 0);
      if v_crit + v_maj + v_min = 0 then
        raise exception 'Defect %: how many pieces have it?', v_pos;
      end if;
      v_total := v_total + v_crit + v_maj + v_min;
      v_rows := v_rows || jsonb_build_object('defect', v_name, 'critical', v_crit, 'major', v_maj, 'minor', v_min);
      insert into public.qc_defects (company_id, check_id, position, defect, pieces, severity)
      select v_company, v_check, v_pos * 3 + s.o, v_name, s.n, s.sev
      from (values (0, 'critical', v_crit), (1, 'major', v_maj), (2, 'minor', v_min)) s (o, sev, n) where s.n > 0;
    end loop;
    if v_total <> v_c.defects then
      raise exception 'The defects total must match the check''s defects.';
    end if;
    if jsonb_typeof(coalesce(v_b -> 'checklist', '[]')) <> 'array' or jsonb_array_length(coalesce(v_b -> 'checklist', '[]')) > 24
       or exists (select 1 from jsonb_array_elements(coalesce(v_b -> 'checklist', '[]')) x
                  where coalesce(x ->> 'status', '') not in ('ok', 'not_ok', 'na', '') or length(coalesce(x ->> 'label', '')) not between 1 and 40
                     or length(coalesce(x ->> 'value', '')) > 60) then
      raise exception 'The checklist is not right. Reload the page and try again.';
    end if;
    if jsonb_typeof(coalesce(v_b -> 'measurements', '[]')) <> 'array' or jsonb_array_length(coalesce(v_b -> 'measurements', '[]')) > 30
       or exists (select 1 from jsonb_array_elements(coalesce(v_b -> 'measurements', '[]')) x
                  where length(coalesce(x ->> 'point', '')) not between 1 and 60 or jsonb_typeof(coalesce(x -> 'readings', '[]')) <> 'array'
                     or jsonb_array_length(coalesce(x -> 'readings', '[]')) > 8) then
      raise exception 'Each measurement needs its point, and at most 8 readings.';
    end if;
    if length(coalesce(v_b ->> 'comments', '')) > 1500 then
      raise exception 'Keep the general comments under 1,500 letters.';
    end if;
    if jsonb_typeof(coalesce(v_b -> 'aql', '{}')) <> 'object' then
      raise exception 'The AQL is not right. Reload the page and try again.';
    end if;
    v_body := jsonb_build_object(
      'colour', left(nullif(btrim(coalesce(v_b ->> 'colour', '')), ''), 60),
      'po_qty', public.qc_report_int(v_b, 'po_qty', 'PO quantity'),
      'fabric_issued', public.qc_report_num(v_b, 'fabric_issued', 'Fabric issued'),
      'fabric_avg', public.qc_report_num(v_b, 'fabric_avg', 'Fabric average'),
      'cut_qty', public.qc_report_int(v_b, 'cut_qty', 'Cutting quantity'),
      'packed_qty', public.qc_report_int(v_b, 'packed_qty', 'Quantity packed'),
      'inspected_qty', v_n,
      'aql', jsonb_build_object('major', v_b -> 'aql' -> 'major', 'minor', v_b -> 'aql' -> 'minor', 'lot', public.qc_report_int(v_b -> 'aql', 'lot', 'Lot size')),
      'defects', v_rows,
      'checklist', coalesce(v_b -> 'checklist', '[]'),
      'measurements', coalesce(v_b -> 'measurements', '[]'),
      'comments', nullif(btrim(coalesce(v_b ->> 'comments', '')), ''),
      'factory_rep', left(nullif(btrim(coalesce(v_b ->> 'factory_rep', '')), ''), 80));
  end if;

  -- Photo captions travel with the report, for the photo pages; each photo must be one of this check's.
  if jsonb_typeof(coalesce(v_b -> 'photos', '[]')) <> 'array' or jsonb_array_length(coalesce(v_b -> 'photos', '[]')) > 30
     or exists (select 1 from jsonb_array_elements(coalesce(v_b -> 'photos', '[]')) x
                where (x ->> 'path') not like v_folder || '%' or length(coalesce(x ->> 'caption', '')) > 120) then
    raise exception 'Those photos are not from this report.';
  end if;
  v_body := v_body || jsonb_build_object('photos', coalesce(v_b -> 'photos', '[]'));

  insert into public.qc_reports (company_id, check_id, order_id, line_id, kind, ref_no, verdict, summary, body)
  values (v_company, v_check, p_order, v_c.line_id, v_kind, p_report ->> 'ref_no', v_verdict, btrim(coalesce(p_report ->> 'summary', '')), v_body)
  returning id into v_id;
  return v_id;
end $$;
revoke execute on function public.record_qc_report(uuid, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.record_qc_report(uuid, jsonb, jsonb, jsonb) to authenticated;

-- A defect may now be on a check's list once per class (an inspection counts "Stain" as critical on some pieces and
-- minor on others). Same as 0090 otherwise.
create or replace function public.save_qc_defects(p_check uuid, p_rows jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_c public.qc_checks%rowtype;
  v_row jsonb;
  v_pos integer := 0;
  v_defect text;
  v_pieces integer;
  v_sev text;
  v_seen text[] := '{}';
begin
  select * into v_c from public.qc_checks where id = p_check;
  if v_c.id is null or v_c.company_id is distinct from public.current_company() then
    raise exception 'That check is not here any more. Reload the page.';
  end if;
  if not public.is_quality(v_c.company_id) then
    raise exception 'Only Quality writes defect lists.';
  end if;
  if v_c.cancelled_at is not null then
    raise exception 'That check was cancelled.';
  end if;
  if jsonb_typeof(coalesce(p_rows, '[]')) <> 'array' or jsonb_array_length(coalesce(p_rows, '[]')) > 40 then
    raise exception 'Keep the defect list under 40 lines.';
  end if;
  update public.qc_defects set removed_at = now() where check_id = p_check and removed_at is null;
  for v_row in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    v_pos := v_pos + 1;
    v_defect := nullif(btrim(regexp_replace(coalesce(v_row ->> 'defect', ''), '\s+', ' ', 'g')), '');
    if v_defect is null then
      raise exception 'Line %: write the defect.', v_pos;
    end if;
    if char_length(v_defect) > 80 then
      raise exception 'Line %: keep the defect under 80 letters.', v_pos;
    end if;
    v_sev := coalesce(nullif(v_row ->> 'severity', ''), 'major');
    if v_sev not in ('critical', 'major', 'minor') then
      raise exception 'Line %: pick critical, major or minor.', v_pos;
    end if;
    if lower(v_defect) || '|' || v_sev = any (v_seen) then
      raise exception 'Line %: % (%) is already on the list.', v_pos, v_defect, v_sev;
    end if;
    v_seen := v_seen || (lower(v_defect) || '|' || v_sev);
    begin
      v_pieces := (v_row ->> 'pieces')::integer;
    exception when others then
      raise exception 'Line %: pieces must be a whole number.', v_pos;
    end;
    if v_pieces is null or v_pieces < 1 then
      raise exception 'Line %: how many pieces have it?', v_pos;
    end if;
    if v_c.pieces_checked is not null and v_pieces > v_c.pieces_checked then
      raise exception 'Line %: more pieces than the % checked.', v_pos, v_c.pieces_checked;
    end if;
    insert into public.qc_defects (company_id, check_id, position, defect, pieces, severity)
    values (v_c.company_id, p_check, v_pos, v_defect, v_pieces, v_sev);
  end loop;
  return v_pos;
end $$;
