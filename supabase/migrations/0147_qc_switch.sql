-- QC becomes a per-person switch, like Money, Download data and Buyer details (0118, 0126).
-- The owner asked (7 Dec 2026): "Give QC options only for Vidhi." Until now only the owner and the Quality role
-- could record QC checks, write QC reports (comment sheets, inspection reports), list defects and add QC photos.
-- Now the switch "QC" decides it: on by default for the owner (always) and Quality, off for everyone else,
-- and switched on here for the merchandiser Vidhi. The owner can turn it on or off for anyone on Team.
-- Everyone on the team still reads QC and comments on it, as before.

-- ---------------------------------------------------------------- 1. the switch
create or replace function public.perm_default(p_role text, p_key text) returns boolean
language sql immutable set search_path = '' as $$
  select case p_key
    when 'money' then p_role in ('owner', 'accounts')
    when 'export' then p_role in ('owner', 'accounts')
    when 'buyers' then p_role in ('owner', 'manager', 'merchandiser', 'accounts')
    when 'qc' then p_role in ('owner', 'quality')
    else false end
$$;

-- Records, cancels and photographs QC checks, writes QC reports and defect lists.
create function public.can_record_qc(p_company uuid) returns boolean
language sql stable set search_path = '' as $$ select public.my_perm(p_company, 'qc') $$;
revoke execute on function public.can_record_qc(uuid) from public, anon;
grant execute on function public.can_record_qc(uuid) to authenticated;

-- ---------------------------------------------------------------- 2. every QC guard follows the switch
-- Each change is an exact piece of text in the function as it stands; if any piece is missing, the whole migration stops.
do $$
declare
  p record;
  v_def text;
  i integer;
begin
  for p in select * from (values
    ('public.set_member_perms(uuid,jsonb)'::regprocedure, array[
      $a$v_key not in ('money', 'export', 'buyers')$a$, $b$v_key not in ('money', 'export', 'buyers', 'qc')$b$]),
    ('public.record_qc'::regproc::regprocedure, array['if not public.is_quality(v_company) then', 'if not public.can_record_qc(v_company) then',
      'Only the Quality team records QC.', 'QC is switched off for you. The owner can switch it on under Team.']),
    ('public.record_qc_report'::regproc::regprocedure, array['if not public.is_quality(v_company) then', 'if not public.can_record_qc(v_company) then',
      'Only the Quality team writes QC reports.', 'QC is switched off for you. The owner can switch it on under Team.']),
    ('public.reserve_qc_report_ref'::regproc::regprocedure, array['if not public.is_quality(v_company) then', 'if not public.can_record_qc(v_company) then',
      'Only the Quality team writes QC reports.', 'QC is switched off for you. The owner can switch it on under Team.']),
    ('public.save_qc_defects'::regproc::regprocedure, array['if not public.is_quality(v_c.company_id) then', 'if not public.can_record_qc(v_c.company_id) then',
      'Only Quality writes defect lists.', 'QC is switched off for you. The owner can switch it on under Team.']),
    ('public.can_upload_photo(text)'::regprocedure, array[
      $a$if v_parts[3] = 'qc' then
    return public.is_quality(v_company);$a$, $b$if v_parts[3] = 'qc' then
    return public.can_record_qc(v_company);$b$])
  ) as t (fn, pairs) loop
    v_def := pg_get_functiondef(p.fn);
    for i in 1 .. array_length(p.pairs, 1) by 2 loop
      if position(p.pairs[i] in v_def) = 0 then
        raise exception 'QC switch: "%" not found in %', p.pairs[i], p.fn;
      end if;
      v_def := replace(v_def, p.pairs[i], p.pairs[i + 1]);
    end loop;
    execute v_def;
  end loop;
end $$;

alter policy qc_checks_insert on public.qc_checks
  with check (public.can_record_qc(company_id) and checked_by = auth.uid() and cancelled_at is null);
alter policy qc_checks_update on public.qc_checks
  using (public.can_record_qc(company_id)) with check (public.can_record_qc(company_id));
alter policy qc_photos_insert on public.qc_photos
  with check (public.can_record_qc(company_id) and created_by = auth.uid() and removed_at is null
    and exists (select 1 from public.qc_checks q where q.id = qc_photos.qc_id and q.company_id = qc_photos.company_id));
alter policy qc_photos_update on public.qc_photos
  using (public.can_record_qc(company_id)) with check (public.can_record_qc(company_id));

-- ---------------------------------------------------------------- 3. Vidhi, the merchandiser, gets QC
update public.members m set perms = coalesce(m.perms, '{}'::jsonb) || '{"qc": true}'::jsonb
from auth.users u
where u.id = m.user_id and lower(u.email) = 'merchandiser@sourcingo.in' and m.role = 'merchandiser';
