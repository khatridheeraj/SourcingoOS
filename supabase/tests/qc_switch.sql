-- QC switch (0147): recording QC follows the per-person "QC" switch. Owner and Quality have it by default,
-- everyone else gets it only when the owner ticks it (the owner asked that the merchandiser Vidhi has QC).
\set ON_ERROR_STOP 1
\set QUIET 1

create function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', p::text, false);
$$;
create function pg_temp.expect(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception '%', p_what; end if;
end $$;
create function pg_temp.expect_error(p_sql text, p_like text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'expected an error like "%", but it passed: %', p_like, p_sql;
exception when others then
  if sqlerrm not like p_like then raise exception 'expected "%", got "%" from %', p_like, sqlerrm, p_sql; end if;
end $$;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000000a', 'owner@sourcingo.in'),
  ('00000000-0000-0000-0000-00000000000b', 'merch@sourcingo.in'),
  ('00000000-0000-0000-0000-00000000000c', 'asst@sourcingo.in'),
  ('00000000-0000-0000-0000-0000000000a9', 'qc@sourcingo.in');
insert into public.factories (id, company_id, name) select '20000000-0000-0000-0000-000000000001', id, 'Kkora' from public.companies;
insert into public.members (company_id, user_id, role)
select c.id, u.id, u.role from public.companies c,
  (values ('00000000-0000-0000-0000-00000000000a'::uuid, 'owner'), ('00000000-0000-0000-0000-00000000000b'::uuid, 'merchandiser'),
          ('00000000-0000-0000-0000-00000000000c'::uuid, 'merchandiser'), ('00000000-0000-0000-0000-0000000000a9'::uuid, 'quality')) u (id, role);
update public.profiles set current_company_id = (select id from public.companies);
select id as co from public.companies \gset

-- Defaults follow the role.
select pg_temp.expect(public.perm_for(:'co', '00000000-0000-0000-0000-00000000000a', 'qc'), 'owner should have QC');
select pg_temp.expect(public.perm_for(:'co', '00000000-0000-0000-0000-0000000000a9', 'qc'), 'Quality should have QC by default');
select pg_temp.expect(not public.perm_for(:'co', '00000000-0000-0000-0000-00000000000b', 'qc'), 'a merchandiser should not have QC by default');

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select public.save_buyer('{"code":"BYR-AH","real_name":"Areeba Fashion House"}') as ah \gset
select public.save_order(jsonb_build_object('buyer_id', :'ah', 'buyer_po', 'AFH07', 'po_date', current_date, 'ship_date', current_date + 60),
  '[{"style":"K-1","qty":"1000","buyer_rate":"555","factory_id":"20000000-0000-0000-0000-000000000001","factory_rate":"450"}]'::jsonb) as ord \gset
reset role;
select id as line from public.order_lines where order_id = :'ord' \gset

-- Without the switch a merchandiser can't take a report number, write a check, or upload to a QC folder.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error($$select public.reserve_qc_report_ref('sheet')$$, '%QC is switched off%');
select pg_temp.expect(not public.can_upload_photo(:'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000009/a.jpg'), 'QC folder open without the switch');
select pg_temp.expect(not public.can_record_qc(:'co'), 'can_record_qc true without the switch');

-- Only the owner sets the switch, and only known switches.
select pg_temp.expect_error($$select public.set_member_perms('00000000-0000-0000-0000-00000000000b', '{"qc": true}')$$, '%Only the owner%');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select public.set_member_perms('00000000-0000-0000-0000-00000000000b', '{"qc": true}');
select pg_temp.expect_error($$select public.set_member_perms('00000000-0000-0000-0000-00000000000b', '{"quality": true}')$$, '%Unknown switch%');

-- With it, the merchandiser writes QC like Quality does; the assistant (no switch) still can't.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect(public.can_record_qc(:'co'), 'switch on but can_record_qc false');
select pg_temp.expect(public.can_upload_photo(:'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000009/a.jpg'), 'QC folder closed with the switch');
select public.reserve_qc_report_ref('sheet') as s1 \gset
select public.record_qc_report(:'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000001', 'line_id', :'line', 'kind', 'pp_sample', 'result', 'pass', 'notes', 'SG-SCS'),
  jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000001/sheet.pdf', 'kind', 'report', 'file_name', 'sheet.pdf')),
  jsonb_build_object('kind', 'sheet', 'ref_no', :'s1', 'verdict', 'approved', 'summary', 'Approved.',
    'body', jsonb_build_object('stage', 'pp', 'next_step', 'Go ahead.', 'rows', '[{"area":"Fit","observation":"Fine.","correction":"None."}]'::jsonb))) as sheet \gset
select pg_temp.expect((select checked_by = '00000000-0000-0000-0000-00000000000b' from public.qc_checks where id = '30000000-0000-0000-0000-000000000001'), 'merchandiser check not saved');

select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
select pg_temp.expect_error($$select public.reserve_qc_report_ref('sheet')$$, '%QC is switched off%');
select pg_temp.expect((select count(*) = 1 from public.qc_checks), 'everyone on the team still reads QC');

-- The owner can switch it off for Quality too.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select public.set_member_perms('00000000-0000-0000-0000-0000000000a9', '{"qc": false}');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
select pg_temp.expect_error($$select public.reserve_qc_report_ref('sheet')$$, '%QC is switched off%');
reset role;
