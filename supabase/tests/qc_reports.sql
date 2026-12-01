-- QC reports (0145): Quality writes numbered comment sheets and inspection reports; each is saved with its QC check in one go.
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
  ('00000000-0000-0000-0000-0000000000a9', 'qc@sourcingo.in');
insert into public.factories (id, company_id, name) select '20000000-0000-0000-0000-000000000001', id, 'Kkora' from public.companies;
insert into public.members (company_id, user_id, role)
select c.id, u.id, u.role from public.companies c,
  (values ('00000000-0000-0000-0000-00000000000a'::uuid, 'owner'), ('00000000-0000-0000-0000-00000000000b'::uuid, 'merchandiser'),
          ('00000000-0000-0000-0000-0000000000a9'::uuid, 'quality')) u (id, role);
update public.profiles set current_company_id = (select id from public.companies);

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select public.save_buyer('{"code":"BYR-AH","real_name":"Areeba Fashion House"}') as ah \gset
select public.save_order(jsonb_build_object('buyer_id', :'ah', 'buyer_po', 'AFH07', 'po_date', current_date, 'ship_date', current_date + 60),
  '[{"style":"K-1","qty":"1000","buyer_rate":"555","factory_id":"20000000-0000-0000-0000-000000000001","factory_rate":"450"}]'::jsonb) as ord \gset
reset role;
select id as line from public.order_lines where order_id = :'ord' \gset
select company_id as co from public.orders where id = :'ord' \gset

-- Quality numbers each kind in its own series; the orders team can't take numbers.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
select public.reserve_qc_report_ref('sheet') as s1 \gset
select public.reserve_qc_report_ref('sheet') as s2 \gset
select public.reserve_qc_report_ref('inspection') as i1 \gset
select pg_temp.expect(:'s1' = 'SG-SCS-' || to_char(current_date, 'YYYY') || '-0001' and :'s2' like 'SG-SCS-%-0002' and :'i1' like 'SG-QIR-%-0001',
  'refs not numbered in order: ' || :'s1' || ', ' || :'s2' || ', ' || :'i1');
select pg_temp.expect_error($$select public.reserve_qc_report_ref('other')$$, '%Pick a comment sheet%');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error($$select public.reserve_qc_report_ref('sheet')$$, '%Only the Quality team%');

-- A comment sheet: the check (with the PDF) and the sheet behind it, in one call.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
select public.record_qc_report(:'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000001', 'line_id', :'line', 'kind', 'pp_sample', 'result', 'fail', 'notes', 'SG-SCS …'),
  jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000001/sheet.pdf', 'kind', 'report', 'file_name', 'sheet.pdf')),
  jsonb_build_object('kind', 'sheet', 'ref_no', :'s1', 'verdict', 'not_approved', 'summary', '1 point to correct.',
    'body', jsonb_build_object('stage', 'pp', 'size', ' M ', 'next_step', 'Resubmit.', 'rows', '[{"area":" Fusing ","observation":"No fusing on collar band.","correction":"Do not apply fusing to the collar band."}]'::jsonb))) as sheet \gset
select pg_temp.expect((select ref_no || '|' || (body ->> 'size') || '|' || (body -> 'rows' -> 0 ->> 'area') from public.qc_reports where id = :'sheet') = :'s1' || '|M|Fusing', 'sheet not saved as sent');
select pg_temp.expect((select order_id = :'ord' and line_id = :'line' and kind = 'sheet' and verdict = 'not_approved' from public.qc_reports where id = :'sheet'), 'sheet not tied to its order and style');
select pg_temp.expect((select result = 'fail' and kind = 'pp_sample' from public.qc_checks where id = '30000000-0000-0000-0000-000000000001'), 'the check was not saved with the sheet');

-- The verdict and the check's result must agree; a sheet is for a sample check; the PDF is required.
select pg_temp.expect_error(format($$select public.record_qc_report(%L, %L, %L, %L)$$, :'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000002', 'line_id', :'line', 'kind', 'fit_sample', 'result', 'fail'),
  jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000002/s.pdf', 'kind', 'report', 'file_name', 's.pdf')),
  jsonb_build_object('kind', 'sheet', 'ref_no', :'s2', 'verdict', 'approved', 'summary', 'ok', 'body', '{"stage":"fit","next_step":"go","rows":[{"area":"A","observation":"x","correction":"y"}]}'::jsonb)),
  '%does not match the report%');
select pg_temp.expect_error(format($$select public.record_qc_report(%L, %L, %L, %L)$$, :'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000002', 'line_id', :'line', 'kind', 'midline', 'result', 'pass'),
  jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000002/s.pdf', 'kind', 'report', 'file_name', 's.pdf')),
  jsonb_build_object('kind', 'sheet', 'ref_no', :'s2', 'verdict', 'approved', 'summary', 'ok', 'body', '{"stage":"fit","next_step":"go","rows":[{"area":"A","observation":"x","correction":"y"}]}'::jsonb)),
  '%for a sample check%');
select pg_temp.expect_error(format($$select public.record_qc_report(%L, %L, %L, %L)$$, :'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000002', 'line_id', :'line', 'kind', 'fit_sample', 'result', 'pass'),
  jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000002/p.jpg', 'kind', 'photo', 'file_name', '')),
  jsonb_build_object('kind', 'sheet', 'ref_no', :'s2', 'verdict', 'approved', 'summary', 'ok', 'body', '{"stage":"fit","next_step":"go","rows":[{"area":"A","observation":"x","correction":"y"}]}'::jsonb)),
  '%PDF didn''t upload%');
-- A bad sheet saves nothing: no report and no check left behind.
select pg_temp.expect_error(format($$select public.record_qc_report(%L, %L, %L, %L)$$, :'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000002', 'line_id', :'line', 'kind', 'fit_sample', 'result', 'pass'),
  jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000002/s.pdf', 'kind', 'report', 'file_name', 's.pdf')),
  jsonb_build_object('kind', 'sheet', 'ref_no', :'s2', 'verdict', 'approved', 'summary', 'ok', 'body', '{"stage":"fit","next_step":"go","rows":[{"area":"A","observation":"x","correction":" "}]}'::jsonb)),
  '%write the correction%');
select pg_temp.expect(not exists (select 1 from public.qc_checks where id = '30000000-0000-0000-0000-000000000002'), 'a refused report left its check behind');
-- A ref is used once.
select pg_temp.expect_error(format($$select public.record_qc_report(%L, %L, %L, %L)$$, :'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000002', 'line_id', :'line', 'kind', 'fit_sample', 'result', 'pass'),
  jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000002/s.pdf', 'kind', 'report', 'file_name', 's.pdf')),
  jsonb_build_object('kind', 'sheet', 'ref_no', :'s1', 'verdict', 'approved', 'summary', 'ok', 'body', '{"stage":"fit","next_step":"go","rows":[{"area":"A","observation":"x","correction":"y"}]}'::jsonb)),
  '%duplicate key%');

-- An inspection: defects by class go to the defect list too, and the totals must match the check.
select public.record_qc_report(:'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000003', 'line_id', :'line', 'kind', 'final', 'result', 'fail', 'pieces_checked', 80, 'defects', 9, 'notes', 'SG-QIR …'),
  jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000003/r.pdf', 'kind', 'report', 'file_name', 'r.pdf'),
                    jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000003/p1.jpg', 'kind', 'photo', 'file_name', '')),
  jsonb_build_object('kind', 'inspection', 'ref_no', :'i1', 'verdict', 'recheck', 'summary', '80 pcs inspected, 9 defects found.',
    'body', jsonb_build_object('po_qty', '1000', 'fabric_issued', '1350.5', 'fabric_avg', '1.35', 'cut_qty', '1010', 'packed_qty', '940', 'inspected_qty', '80',
      'aql', '{"major":"2.5","minor":"4.0","lot":"940"}'::jsonb,
      'defects', '[{"defect":"Stain","critical":1,"major":0,"minor":3},{"defect":"Open seam","critical":0,"major":5,"minor":0}]'::jsonb,
      'checklist', '[{"key":"spi","label":"SPI","status":"ok","value":"12"}]'::jsonb, 'measurements', '[{"point":"Chest","spec":"40","tol":"0.5","readings":["40","41"]}]'::jsonb,
      'comments', ' Re-check stains. ', 'factory_rep', 'Ramesh',
      'photos', jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000003/p1.jpg', 'caption', 'Stain on front'))))) as insp \gset
select pg_temp.expect((select verdict = 'recheck' and (body ->> 'packed_qty')::int = 940 and (body ->> 'fabric_avg')::numeric = 1.35 and body ->> 'comments' = 'Re-check stains.'
  and body -> 'photos' -> 0 ->> 'caption' = 'Stain on front' from public.qc_reports where id = :'insp'), 'inspection not saved as sent');
select pg_temp.expect((select string_agg(defect || ':' || severity || ':' || pieces, ',' order by position) from public.qc_defects where check_id = '30000000-0000-0000-0000-000000000003' and removed_at is null)
  = 'Stain:critical:1,Stain:minor:3,Open seam:major:5', 'defect lines not saved per class');
-- Totals that don't match the check, more pieces than inspected, or photos from elsewhere are refused.
select public.reserve_qc_report_ref('inspection') as i2 \gset
select pg_temp.expect_error(format($$select public.record_qc_report(%L, %L, %L, %L)$$, :'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000004', 'line_id', :'line', 'kind', 'recheck', 'result', 'pass', 'pieces_checked', 80, 'defects', 2),
  jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000004/r.pdf', 'kind', 'report', 'file_name', 'r.pdf')),
  jsonb_build_object('kind', 'inspection', 'ref_no', :'i2', 'verdict', 'pass', 'summary', 'ok', 'body', '{"inspected_qty":"80","defects":[{"defect":"Stain","minor":3}]}'::jsonb)),
  '%defects total must match%');
select pg_temp.expect_error(format($$select public.record_qc_report(%L, %L, %L, %L)$$, :'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000004', 'line_id', :'line', 'kind', 'recheck', 'result', 'pass', 'pieces_checked', 80, 'defects', 0),
  jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000004/r.pdf', 'kind', 'report', 'file_name', 'r.pdf')),
  jsonb_build_object('kind', 'inspection', 'ref_no', :'i2', 'verdict', 'pass', 'summary', 'ok', 'body', '{"inspected_qty":"50"}'::jsonb)),
  '%must match the check''s pieces checked%');
select pg_temp.expect_error(format($$select public.record_qc_report(%L, %L, %L, %L)$$, :'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000004', 'line_id', :'line', 'kind', 'recheck', 'result', 'pass', 'pieces_checked', 80, 'defects', 0),
  jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000004/r.pdf', 'kind', 'report', 'file_name', 'r.pdf')),
  jsonb_build_object('kind', 'inspection', 'ref_no', :'i2', 'verdict', 'pass', 'summary', 'ok',
    'body', jsonb_build_object('inspected_qty', '80', 'photos', jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000003/p1.jpg', 'caption', 'x'))))),
  '%not from this report%');
select pg_temp.expect_error(format($$select public.record_qc_report(%L, %L, %L, %L)$$, :'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000004', 'line_id', :'line', 'kind', 'recheck', 'result', 'pass', 'pieces_checked', 80, 'defects', 0),
  jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'ord' || '/qc/30000000-0000-0000-0000-000000000004/r.pdf', 'kind', 'report', 'file_name', 'r.pdf')),
  jsonb_build_object('kind', 'inspection', 'ref_no', :'i2', 'verdict', 'pass', 'summary', 'ok', 'body', '{"inspected_qty":"80","packed_qty":"9.5"}'::jsonb)),
  '%Quantity packed must be a whole number%');
select pg_temp.expect(not exists (select 1 from public.qc_checks where id = '30000000-0000-0000-0000-000000000004'), 'a refused inspection left its check behind');

-- The same defect may be listed once per class by hand too (save_qc_defects), but not twice in one class.
select public.save_qc_defects('30000000-0000-0000-0000-000000000003', '[{"defect":"Stain","pieces":1,"severity":"critical"},{"defect":"stain","pieces":3,"severity":"minor"}]');
select pg_temp.expect_error($$select public.save_qc_defects('30000000-0000-0000-0000-000000000003', '[{"defect":"Stain","pieces":1,"severity":"minor"},{"defect":"stain","pieces":3,"severity":"minor"}]')$$, '%already on the list%');

-- The orders team reads reports but can't write them, nor touch the table.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect((select count(*) from public.qc_reports) = 2, 'the team cannot read the reports');
select pg_temp.expect_error(format($$select public.record_qc_report(%L, %L, %L, %L)$$, :'ord',
  jsonb_build_object('id', '30000000-0000-0000-0000-000000000005', 'line_id', :'line', 'kind', 'fit_sample', 'result', 'pass'), '[]'::jsonb,
  '{"kind":"sheet","ref_no":"SG-SCS-2026-0099","verdict":"approved","summary":"ok","body":{}}'::jsonb), '%Only the Quality team%');
select pg_temp.expect_error($$insert into public.qc_reports (company_id, check_id, order_id, line_id, kind, ref_no, verdict, summary, body) values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'sheet', 'SG-SCS-2026-0099', 'approved', 'x', '{}')$$, '%permission denied%');
reset role;
