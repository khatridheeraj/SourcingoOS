-- Rule tests. Every block either passes quietly or raises.
\set ON_ERROR_STOP 1
\set QUIET 1

-- Every order here has the buyer's PO on file, which a factory PO needs before it is released (0060).
create function public.test_order_has_po() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.order_po_files (company_id, order_id, path, file_name, file_type, size_bytes, created_by)
  values (new.company_id, new.id, new.company_id || '/' || new.id || '/po.pdf', 'PO.pdf', 'application/pdf', 1000, null);
  return new;
end $$;
create trigger test_order_has_po after insert on public.orders for each row execute function public.test_order_has_po();
-- Only the owner locks and releases a factory PO (0048): the team's release steps below run as the owner.
create function pg_temp.owner_release(p_order uuid, p_factory uuid) returns void language plpgsql as $$
declare
  v_was text := current_setting('request.jwt.claim.sub', true);
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
  perform public.release_factory_po(p_order, p_factory);
  perform set_config('request.jwt.claim.sub', coalesce(v_was, ''), false);
end $$;

create function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', p::text, false);
$$;

-- On a new database the migration creates Sourcingo with no owner, so make one here.
insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000a', 'owner@sourcingo.in');
insert into public.members (company_id, user_id, role) select id, '00000000-0000-0000-0000-00000000000a', 'owner' from public.companies;
update public.profiles set current_company_id = (select id from public.companies) where id = '00000000-0000-0000-0000-00000000000a';

-- A second business on the same system, with its own owner.
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000f1', 'boss@other.in');
insert into public.companies (id, name) values ('cccccccc-0000-0000-0000-000000000002', 'Other Co');
insert into public.members values ('cccccccc-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000f1', 'owner');
update public.profiles set current_company_id = 'cccccccc-0000-0000-0000-000000000002' where id = '00000000-0000-0000-0000-0000000000f1';

-- Someone who signs up without being added sees nothing.
insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000c', 'stranger@gmail.com');
do $$ begin
  if (select current_company_id from public.profiles where id = '00000000-0000-0000-0000-00000000000c') is not null then
    raise exception 'a stranger was put in a company';
  end if;
end $$;

-- ---------------------------------------------------------------- owner sets up Sourcingo
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');

-- Adding a merchandiser by email before they have signed in.
do $$ begin
  if public.add_member(' Merch@Sourcingo.in ', 'merchandiser') <> 'invited' then raise exception 'invite not created'; end if;
end $$;

insert into public.buyers (id, code) values ('10000000-0000-0000-0000-000000000001', 'BYR-OZ');
insert into public.buyer_names (buyer_id, real_name) values ('10000000-0000-0000-0000-000000000001', 'Ozia Fashions');
select public.save_buyer('{"id":"10000000-0000-0000-0000-000000000001","code":"BYR-OZ","real_name":" Ozia Fashions ","city":"Delhi"}');
do $$ begin
  if (select real_name from public.buyer_names where buyer_id = '10000000-0000-0000-0000-000000000001') <> 'Ozia Fashions' then
    raise exception 'buyer real name not saved';
  end if;
  perform public.save_buyer('{"code":"BYR-NEW","real_name":"Ozia Fashions"}');
  raise exception 'duplicate real name was accepted';
exception when unique_violation then null;
end $$;
do $$ begin
  if exists (select 1 from public.buyers where code = 'BYR-NEW') then raise exception 'a failed save left a buyer without a name'; end if;
end $$;
select public.save_buyer('{"id":"10000000-0000-0000-0000-000000000001","code":"BYR-OZ","real_name":"Ozia Fashions Pvt Ltd","active":true}');
insert into public.factories (id, name) values ('20000000-0000-0000-0000-000000000001', 'Shree Knits');

do $$ begin
  insert into public.buyers (code) values ('byr-oz');
  raise exception 'lower-case buyer code should be rejected';
exception when check_violation then null;
end $$;

do $$ begin
  insert into public.factories (name) values (' shree knits ');
  raise exception 'duplicate factory name should be rejected';
exception when unique_violation then null;
end $$;

do $$ begin
  update public.members set active = false where user_id = '00000000-0000-0000-0000-00000000000a';
  raise exception 'last owner was switched off';
exception when raise_exception then
  if sqlerrm not like 'There must always be one active owner.%' then raise; end if;
end $$;

do $$ begin
  update public.profiles set email = 'x@y.z' where id = auth.uid();
  raise exception 'email was changed';
exception when insufficient_privilege then null;
end $$;

-- ---------------------------------------------------------------- the merchandiser signs in for the first time
reset role;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000b', 'merch@sourcingo.in');
do $$ begin
  if (select role from public.members where user_id = '00000000-0000-0000-0000-00000000000b') <> 'merchandiser' then
    raise exception 'invite was not turned into a membership';
  end if;
  if exists (select 1 from public.invites where closed_at is null) then raise exception 'invite should be closed once used'; end if;
end $$;

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');

do $$ begin
  if (select count(*) from public.buyers) <> 1 then raise exception 'staff should see buyer codes'; end if;
  if (select real_name from public.buyer_names) is distinct from 'Ozia Fashions Pvt Ltd' then raise exception 'staff should see real buyer names'; end if;
  if exists (select 1 from public.history where table_name = 'buyer_names') then raise exception 'staff can read real names in history'; end if;
end $$;
do $$ begin
  update public.buyer_names set real_name = 'Renamed by staff';
  if exists (select 1 from public.buyer_names where real_name = 'Renamed by staff') then raise exception 'staff renamed a buyer'; end if;
end $$;

do $$ begin
  insert into public.buyers (code) values ('BYR-XX');
  raise exception 'merchandiser added a buyer';
exception when insufficient_privilege then null;
end $$;

do $$ begin
  update public.members set role = 'owner' where user_id = auth.uid();
  if public.my_role(public.current_company()) <> 'merchandiser' then raise exception 'merchandiser promoted themselves'; end if;
end $$;

do $$ begin
  perform public.add_member('friend@gmail.com', 'manager');
  raise exception 'merchandiser added a person';
exception when raise_exception then
  if sqlerrm <> 'Only the owner can add people.' then raise; end if;
end $$;

insert into public.factories (id, name) values ('20000000-0000-0000-0000-000000000002', 'Laxmi Garments');

select public.save_order(
  '{"buyer_id":"10000000-0000-0000-0000-000000000001","buyer_po":"OZIA PO 001","ship_date":"2027-11-30"}',
  '[{"style":"OZ-101","colour":"Navy","qty":500,"buyer_rate":"320","factory_id":"20000000-0000-0000-0000-000000000001","factory_rate":"240"},
    {"style":"OZ-102","qty":300,"factory_id":"20000000-0000-0000-0000-000000000002"}]') \gset

do $$ begin
  if (select order_no from public.orders) <> 'SO-0001' then raise exception 'order number should be SO-0001'; end if;
  if (select count(*) from public.order_lines) <> 2 then raise exception 'both lines should be saved'; end if;
  if (select created_by from public.orders) <> '00000000-0000-0000-0000-00000000000b' then raise exception 'created_by not set'; end if;
  if (select count(*) from public.history where table_name in ('orders', 'order_lines') and actor = auth.uid()) <> 3 then
    raise exception 'history should hold the order and its two lines';
  end if;
end $$;

-- The same buyer PO cannot be entered twice (this is how the old app ended up with copies).
do $$ begin
  perform public.save_order('{"buyer_id":"10000000-0000-0000-0000-000000000001","buyer_po":"ozia po 001 "}', '[{"style":"X","qty":1}]');
  raise exception 'duplicate buyer PO was accepted';
exception when unique_violation then null;
end $$;

do $$ begin
  perform public.save_order('{"buyer_id":"10000000-0000-0000-0000-000000000001","buyer_po":"PO-EMPTY"}', '[]');
  raise exception 'empty order was accepted';
exception when raise_exception then
  if sqlerrm <> 'Add at least one style.' then raise; end if;
end $$;
do $$ begin
  perform public.save_order('{"buyer_id":"10000000-0000-0000-0000-000000000001","buyer_po":"PO-ZERO"}', '[{"style":"Z","qty":0}]');
  raise exception 'zero quantity was accepted';
exception when check_violation then null;
end $$;
do $$ begin
  if (select count(*) from public.orders) <> 1 then raise exception 'a failed save left an order behind'; end if;
end $$;

-- Shipping needs the goods bought and billed in Dispatch first (the dispatch tests cover the rest).
do $$ begin
  update public.orders set status = 'shipped';
  raise exception 'shipped with nothing in Dispatch';
exception when raise_exception then
  if sqlerrm not like 'Nothing is in Dispatch yet.%' then raise; end if;
end $$;

-- QC belongs to the Quality team: a merchandiser can't record it.
do $$ begin
  insert into public.qc_checks (order_id, line_id, kind, result) select order_id, id, 'inline', 'pass' from public.order_lines limit 1;
  raise exception 'a merchandiser recorded QC';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  if public.can_upload_photo((select id::text from public.companies where name = 'Sourcingo') || '/o/qc/c/a.jpg') then
    raise exception 'a merchandiser may upload QC photos';
  end if;
  if not public.can_upload_photo((select id::text from public.companies where name = 'Sourcingo') || '/o/styles/l/a.jpg') then
    raise exception 'a merchandiser may not upload style photos';
  end if;
end $$;

-- The owner adds a Quality person, who has already signed in.
reset role;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000a9', 'qc@sourcingo.in');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
do $$ begin
  if public.add_member('qc@sourcingo.in', 'quality') <> 'added' then raise exception 'quality person not added'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
do $$ begin
  if (select count(*) from public.orders) <> 1 then raise exception 'Quality should see orders'; end if;
  -- Buyer details (0126): Quality sees buyers by code only, unless the owner switches it on.
  if (select count(*) from public.buyer_names) <> 0 then raise exception 'Quality should see buyer codes, not real names'; end if;
  if public.can_upload_photo((select id::text from public.companies where name = 'Sourcingo') || '/o/styles/l/a.jpg') then
    raise exception 'Quality may upload style photos';
  end if;
  begin
    update public.orders set stage = 'packed';
  exception when insufficient_privilege then null;
  end;
  if exists (select 1 from public.orders where stage = 'packed') then raise exception 'Quality changed production'; end if;
  begin
    perform public.save_order(jsonb_build_object('buyer_id', '10000000-0000-0000-0000-000000000001', 'buyer_po', 'QC-PO'), '[{"style":"Q","qty":1}]');
    raise exception 'Quality created an order';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.factories (name) values ('QC Factory');
    raise exception 'Quality added a factory';
  exception when insufficient_privilege then null;
  end;
end $$;
-- Every check is for one style of the order, and is recorded with a photo through record_qc (never written straight in).
select id as l101 from public.order_lines where style = 'OZ-101' \gset
select id as l102 from public.order_lines where style = 'OZ-102' \gset
create function pg_temp.qc(p_order uuid, p_line uuid, p_kind text, p_result text, p_pieces integer default null,
  p_defects integer default 0, p_notes text default null, p_on date default current_date) returns uuid language plpgsql as $$
declare v_id uuid := gen_random_uuid();
begin
  return public.record_qc(p_order, jsonb_build_object('id', v_id, 'line_id', p_line, 'kind', p_kind, 'result', p_result,
      'pieces_checked', p_pieces, 'defects', p_defects, 'notes', p_notes, 'checked_on', p_on),
    jsonb_build_array(jsonb_build_object('path', public.current_company() || '/' || p_order || '/qc/' || v_id || '/1.jpg', 'kind', 'photo')));
end $$;
do $$ begin
  begin
    insert into public.qc_checks (order_id, line_id, kind, result) select order_id, id, 'inline', 'pass' from public.order_lines limit 1;
    raise exception 'Quality wrote a check straight in, without a photo';
  exception when insufficient_privilege then null;
  end;
end $$;
select pg_temp.qc(:'save_order', :'l101', 'inline', 'pass', 50, 2);
select pg_temp.qc(:'save_order', :'l101', 'final', 'fail', 80, 9, 'Loose threads, wrong wash care label', current_date - 1);
do $$ begin
  if public.final_qc_passed((select id from public.orders)) then raise exception 'a failed final QC counted as passed'; end if;
  begin
    perform pg_temp.qc((select id from public.orders), (select id from public.order_lines where style = 'OZ-101'), 'final', 'fail');
    raise exception 'a failed check without notes was accepted';
  exception when check_violation then null;
  end;
  begin
    perform pg_temp.qc((select id from public.orders), (select id from public.order_lines where style = 'OZ-101'), 'final', 'pass', 10, 11);
    raise exception 'more defects than pieces checked was accepted';
  exception when check_violation then null;
  end;
  begin
    update public.qc_checks set result = 'pass' where kind = 'final';
    raise exception 'a saved QC result was changed';
  exception when insufficient_privilege then null;
  when raise_exception then
    if sqlerrm not like '%can''t be changed%' then raise; end if;
  end;
end $$;
select pg_temp.qc(:'save_order', :'l101', 'midline', 'pass', 40, 0);
do $$ begin
  if public.final_qc_passed((select id from public.orders)) then raise exception 'a mid-line pass counted as the final'; end if;
end $$;
select pg_temp.qc(:'save_order', :'l101', 'recheck', 'pass', 80, 1);
do $$ begin
  if public.final_qc_passed((select id from public.orders)) then raise exception 'one style passing passed the whole order'; end if;
end $$;
select pg_temp.qc(:'save_order', :'l102', 'final', 'pass', 60, 0);
do $$ begin
  if not public.final_qc_passed((select id from public.orders)) then raise exception 'the passing re-check did not count'; end if;
  -- Cancelling the passing check puts the order back to needing a final QC.
  update public.qc_checks set cancelled_at = now(), cancel_reason = 'Entered on the wrong order' where kind = 'recheck' and result = 'pass';
  if public.final_qc_passed((select id from public.orders)) then raise exception 'a cancelled check still counted'; end if;
  begin
    update public.qc_checks set cancelled_at = null where cancelled_at is not null;
    raise exception 'a cancelled check was brought back';
  exception when raise_exception then
    if sqlerrm not like '%already cancelled%' then raise; end if;
  end;
  if (select count(*) from public.history where table_name = 'qc_checks') <> 6 then raise exception 'QC history not kept'; end if;
end $$;
select pg_temp.qc(:'save_order', :'l101', 'final', 'pass', 80, 0);

-- QC photos sit under the company's own folder and are taken off a check, never deleted.
insert into public.qc_photos (qc_id, path)
  select id, (select id from public.companies where name = 'Sourcingo') || '/' || order_id || '/qc/' || id || '/a.jpg'
  from public.qc_checks where cancelled_at is null and kind = 'final' and result = 'pass' and line_id = :'l101';
do $$ begin
  begin
    insert into public.qc_photos (qc_id, path) select id, 'cccccccc-0000-0000-0000-000000000002/x/qc/y/b.jpg' from public.qc_checks limit 1;
    raise exception 'a photo path outside the company folder was accepted';
  exception when check_violation then null;
  end;
  update public.qc_photos set removed_at = now() where path like '%/a.jpg';
  if (select count(*) from public.qc_photos where removed_at is not null) <> 1 then raise exception 'photo not taken off'; end if;
  begin
    update public.qc_photos set path = 'other';
    raise exception 'a photo path was changed';
  exception when insufficient_privilege then null;
  end;
  if public.is_member_folder('not-a-company') then raise exception 'a non-company folder was allowed'; end if;
  if not public.is_member_folder((select id::text from public.companies where name = 'Sourcingo')) then raise exception 'own company folder refused'; end if;
end $$;
-- A check is recorded with its proof in one step: no photo, no check. Reports ride along.
do $$
declare v_co text := (select id::text from public.companies where name = 'Sourcingo'); v_id uuid := gen_random_uuid(); v_order uuid := (select id from public.orders);
  v_line uuid := (select id from public.order_lines where style = 'OZ-101');
begin
  begin
    perform public.record_qc(v_order, jsonb_build_object('kind', 'greige', 'result', 'pass'),
      jsonb_build_array(jsonb_build_object('path', v_co || '/o/qc/x/1.jpg', 'kind', 'photo')));
    raise exception 'a check without a style was accepted';
  exception when raise_exception then
    if sqlerrm not like 'Pick the style%' then raise; end if;
  end;
  begin
    perform public.record_qc(v_order, jsonb_build_object('kind', 'greige', 'result', 'pass', 'line_id', gen_random_uuid()),
      jsonb_build_array(jsonb_build_object('path', v_co || '/o/qc/x/1.jpg', 'kind', 'photo')));
    raise exception 'a check for a style not on the order was accepted';
  exception when raise_exception then
    if sqlerrm not like 'That style isn''t on this order%' then raise; end if;
  end;
  begin
    perform public.record_qc(v_order, jsonb_build_object('kind', 'greige', 'result', 'pass', 'line_id', v_line), '[]'::jsonb);
    raise exception 'a check without any proof was accepted';
  exception when raise_exception then
    if sqlerrm not like 'Add the QC report or at least one photo%' then raise; end if;
  end;
  -- The signed QC report alone is proof enough (tried, then undone, so the checks below stay as they are).
  declare v_r uuid := gen_random_uuid();
  begin
    perform public.record_qc(v_order, jsonb_build_object('id', v_r, 'kind', 'greige', 'result', 'pass', 'line_id', v_line),
      jsonb_build_array(jsonb_build_object('path', v_co || '/' || v_order || '/qc/' || v_r || '/r.pdf', 'kind', 'report', 'file_name', 'Greige report.pdf')));
    raise exception 'report only: saved';
  exception when raise_exception then
    if sqlerrm <> 'report only: saved' then raise; end if;
  end;
  perform public.record_qc(v_order, jsonb_build_object('id', v_id, 'line_id', v_line, 'kind', 'greige', 'result', 'pass', 'pieces_checked', '20'),
    jsonb_build_array(jsonb_build_object('path', v_co || '/' || v_order || '/qc/' || v_id || '/1.jpg', 'kind', 'photo'),
                      jsonb_build_object('path', v_co || '/' || v_order || '/qc/' || v_id || '/2.pdf', 'kind', 'report', 'file_name', 'Greige report.pdf')));
  if (select count(*) from public.qc_photos where qc_id = v_id) <> 2 then raise exception 'check files not saved'; end if;
  if (select file_name from public.qc_photos where qc_id = v_id and kind = 'report') <> 'Greige report.pdf' then raise exception 'report name not kept'; end if;
  if not public.final_qc_passed(v_order) then raise exception 'a greige check changed the final QC result'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
-- Others can't change QC but can comment on it.
insert into public.qc_comments (qc_id, body) select id, 'Please share the shade band too' from public.qc_checks where kind = 'greige';
do $$ begin
  if (select count(*) from public.qc_comments) <> 1 then raise exception 'comment not saved'; end if;
  begin
    update public.qc_comments set body = 'changed';
    raise exception 'a comment was changed';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.qc_comments (qc_id, body, created_by) select id, 'as someone else', '00000000-0000-0000-0000-00000000000a' from public.qc_checks limit 1;
    raise exception 'a comment was posted as someone else';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.record_qc((select id from public.orders), '{"kind":"final","result":"pass"}', '[{"path":"x","kind":"photo"}]');
    raise exception 'a merchandiser recorded QC';
  exception when raise_exception then
    if sqlerrm not like 'QC is switched off%' then raise; end if;
  end;
end $$;
do $$ begin
  update public.qc_photos set removed_at = null;
  if (select count(*) from public.qc_photos where removed_at is not null) <> 1 then raise exception 'a merchandiser changed a QC photo'; end if;
  update public.qc_checks set cancelled_at = now(), cancel_reason = 'x';
  if exists (select 1 from public.qc_checks where cancel_reason = 'x') then raise exception 'a merchandiser cancelled QC'; end if;
  if (select count(*) from public.qc_checks) <> 7 then raise exception 'a merchandiser should still see QC'; end if;
end $$;

-- Editing keeps the lines it is given (same id), drops the ones left out, and adds new ones in order.
select public.save_order(
  jsonb_build_object('id', :'save_order', 'buyer_id', '10000000-0000-0000-0000-000000000001', 'buyer_po', 'OZIA PO 001', 'status', 'cancelled'),
  jsonb_build_array(
    jsonb_build_object('style', 'OZ-103', 'qty', 50),
    jsonb_build_object('id', (select id from public.order_lines where style = 'OZ-101'), 'style', 'OZ-101', 'colour', 'Navy', 'qty', 520)));
do $$ begin
  if (select status from public.orders) <> 'cancelled' then raise exception 'status not updated'; end if;
  if (select string_agg(style || ':' || qty, ',' order by position) from public.order_lines where removed_at is null) <> 'OZ-103:50,OZ-101:520' then
    raise exception 'lines not saved as given: %', (select string_agg(style || ':' || qty, ',' order by position) from public.order_lines where removed_at is null);
  end if;
  if (select removed_at from public.order_lines where style = 'OZ-102') is null then
    raise exception 'the dropped line should be marked removed, not lost';
  end if;
  if (select count(*) from public.history where table_name = 'order_lines' and action = 'update') <> 2 then
    raise exception 'the kept line and the removed line should be logged as one update each';
  end if;
end $$;

-- Production: the stage follows the done dates (people can't set it), it is stamped when it changes, and saving the
-- order form leaves the stage and new date alone.
do $$ begin
  update public.orders set stage = 'stitching';
  raise exception 'a person set the stage by hand';
exception when insufficient_privilege then null;
end $$;
update public.orders set revised_ship_date = '2027-12-01', delay_reason = 'Fabric late';
reset role;
do $$ begin
  update public.orders set stage = 'stitching';
  if (select stage_at from public.orders) is null then raise exception 'stage change not stamped'; end if;
  begin
    update public.orders set stage = 'sewing';
    raise exception 'unknown stage was accepted';
  exception when check_violation then null;
  end;
end $$;
set role authenticated;
select public.save_order(
  jsonb_build_object('id', :'save_order', 'buyer_id', '10000000-0000-0000-0000-000000000001', 'buyer_po', 'OZIA PO 001', 'status', 'cancelled'),
  jsonb_build_array(jsonb_build_object('id', (select id from public.order_lines where style = 'OZ-103' and removed_at is null), 'style', 'OZ-103', 'qty', 50),
    jsonb_build_object('id', (select id from public.order_lines where style = 'OZ-101'), 'style', 'OZ-101', 'colour', 'Navy', 'qty', 520)));
do $$ begin
  if (select (stage, revised_ship_date, delay_reason) from public.orders) is distinct from ('stitching'::text, '2027-12-01'::date, 'Fabric late'::text) then
    raise exception 'saving the order form wiped production details';
  end if;
end $$;

do $$ begin
  perform public.save_order('{"buyer_id":"10000000-0000-0000-0000-000000000001","buyer_po":"PO-DUP"}',
    '[{"style":"A","colour":"Red","qty":1},{"style":"a ","colour":"red","qty":2}]');
  raise exception 'duplicate style line was accepted';
exception when unique_violation then null;
end $$;

-- Production by style: a full TNA per style; the factory PO is released only once the plan is complete,
-- actual dates come after release, and the order follows its slowest style.
select public.save_order(
  jsonb_build_object('id', :'save_order', 'buyer_id', '10000000-0000-0000-0000-000000000001', 'buyer_po', 'OZIA PO 001', 'status', 'open'),
  jsonb_build_array(jsonb_build_object('id', (select id from public.order_lines where style = 'OZ-103' and removed_at is null), 'style', 'OZ-103', 'qty', 50,
      'factory_id', '20000000-0000-0000-0000-000000000001', 'factory_rate', '200'),
    jsonb_build_object('id', (select id from public.order_lines where style = 'OZ-101'), 'style', 'OZ-101', 'colour', 'Navy', 'qty', 520,
      'factory_id', '20000000-0000-0000-0000-000000000001')));
select public.save_line_stages(:'save_order', jsonb_build_array(
  jsonb_build_object('line_id', (select id from public.order_lines where style = 'OZ-103' and removed_at is null), 'stage', 'fabric', 'planned_on', '2026-11-01'),
  jsonb_build_object('line_id', (select id from public.order_lines where style = 'OZ-103' and removed_at is null), 'stage', 'cutting', 'planned_on', '2026-11-10'),
  jsonb_build_object('line_id', (select id from public.order_lines where style = 'OZ-101'), 'stage', 'fabric', 'planned_on', '2026-11-01')));
do $$ begin
  if (select count(*) from public.line_stages) <> 3 then raise exception 'style plan not saved'; end if;
  begin
    perform public.save_line_stages((select id from public.orders), jsonb_build_array(
      jsonb_build_object('line_id', (select id from public.order_lines where style = 'OZ-101'), 'stage', 'fabric', 'planned_on', '2026-11-01', 'done_on', '2026-11-02')));
    raise exception 'a done date was accepted before the PO was released';
  exception when raise_exception then
    if sqlerrm not like 'Release the factory PO%' then raise; end if;
  end;
  begin
    perform pg_temp.owner_release((select id from public.orders), '20000000-0000-0000-0000-000000000001');
    raise exception 'a PO with an incomplete plan was released';
  exception when raise_exception then
    if sqlerrm not like 'The plan is not complete yet. Missing: OZ-103 (target: Greige%; factory dates: Greige%) | OZ-101 (factory rate; target: Greige%' then raise; end if;
  end;
  begin
    insert into public.line_stages (order_id, line_id, stage, not_needed, planned_on)
      select id, (select id from public.order_lines where style = 'OZ-101'), 'printing', true, '2026-11-05' from public.orders;
    raise exception 'a not-needed step kept a date';
  exception when check_violation then null;
  end;
end $$;
-- Fill every step (all are mandatory), add the missing factory rate, then release.
select public.save_line_stages(:'save_order', (
  select jsonb_agg(jsonb_build_object('line_id', l.id, 'stage', st, 'planned_on', '2026-11-01'))
  from public.order_lines l cross join unnest(array['greige', 'fit_sample', 'strike_off', 'pp_sample', 'size_set',
    'fabric', 'printing', 'cutting', 'stitching', 'inline', 'midline', 'finishing', 'packed', 'final_qc', 'ex_factory']) st
  where l.order_id = :'save_order' and l.removed_at is null));
update public.order_lines set factory_rate = 240 where style = 'OZ-101';
do $$ begin
  perform pg_temp.owner_release((select id from public.orders), '20000000-0000-0000-0000-000000000001');
  raise exception 'a PO was released without the factory''s dates';
exception when raise_exception then
  if sqlerrm not like 'The plan is not complete yet. Missing: OZ-103 (factory dates: Greige, Fit sample%' then raise; end if;
end $$;
do $$ begin
  update public.line_stages set factory_on = '2026-11-01';
  raise exception 'the merchandiser entered the factory''s dates';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  insert into public.line_stages (order_id, line_id, stage, not_needed)
    select id, (select id from public.order_lines where style = 'OZ-101'), 'printing', true from public.orders
    on conflict (line_id, stage) do update set not_needed = true, planned_on = null;
  raise exception 'a mandatory step was marked not needed';
exception when check_violation then null;
end $$;
-- The factory's own login enters its dates in its panel, once it has been asked for its plan.
reset role;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000fa', 'vendor@knits.in');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
do $$ begin
  begin
    perform public.add_factory_member('vendor@knits.in', '10000000-0000-0000-0000-000000000001');
    raise exception 'a factory login was tied to a buyer id';
  exception when raise_exception then
    if sqlerrm not like 'Pick one of your factories%' then raise; end if;
  end;
  if public.add_factory_member('vendor@knits.in', '20000000-0000-0000-0000-000000000001') <> 'added' then raise exception 'factory login not added'; end if;
  begin
    update public.members set role = 'merchandiser' where user_id = '00000000-0000-0000-0000-0000000000fa';
    raise exception 'a factory login became staff';
  exception when raise_exception then
    if sqlerrm not like 'A factory login stays%' then raise; end if;
  end;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000fa');
do $$ begin
  if jsonb_array_length(public.factory_tna() -> 'orders') <> 0 then raise exception 'the factory saw a PO before it was asked for a plan'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
-- (A ship date a month away, so a 90-day buffer lands in the past whatever day the tests run.)
update public.orders set revised_ship_date = current_date + 30;
do $$ begin
  perform public.request_factory_plan((select id from public.orders), '20000000-0000-0000-0000-000000000001', 90);
  raise exception 'a plan was requested with a target date in the past';
exception when raise_exception then
  if sqlerrm not like 'With that buffer the target date is already past%' then raise; end if;
end $$;
update public.orders set revised_ship_date = '2027-12-01';
-- An extra step for one style: the factory can't be asked until it has a target too.
select public.save_line_stages(:'save_order', jsonb_build_array(jsonb_build_object(
  'line_id', (select id from public.order_lines where style = 'OZ-103' and removed_at is null), 'stage', 'extra_0000aaaa', 'label', ' Embroidery ')));
do $$ begin
  perform public.request_factory_plan((select id from public.orders), '20000000-0000-0000-0000-000000000001', 7);
  raise exception 'a factory was asked before every step had a target';
exception when raise_exception then
  if sqlerrm not like 'Set a target date for every step before asking the factory. Missing: OZ-103 (Embroidery)%' then raise; end if;
end $$;
do $$ begin
  insert into public.line_stages (order_id, line_id, stage, planned_on)
    select id, (select id from public.order_lines where style = 'OZ-101'), 'extra_nothex!', '2026-11-01' from public.orders;
  raise exception 'a badly named extra step was accepted';
exception when check_violation then null;
end $$;
select public.save_line_stages(:'save_order', jsonb_build_array(jsonb_build_object(
  'line_id', (select id from public.order_lines where style = 'OZ-103' and removed_at is null), 'stage', 'extra_0000aaaa', 'planned_on', '2026-11-02')));
do $$ begin
  if (select label from public.line_stages where stage = 'extra_0000aaaa') <> 'Embroidery' then raise exception 'extra step name lost on a later save'; end if;
end $$;
select public.request_factory_plan(:'save_order', '20000000-0000-0000-0000-000000000001', 7);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000fa');
do $$ begin
  if (public.factory_tna() -> 'orders' -> 0 ->> 'target') <> '2027-11-24' or (public.factory_tna() -> 'orders' -> 0 ->> 'plan_due_at') is null then
    raise exception 'factory panel shows no target date or deadline: %', public.factory_tna() -> 'orders' -> 0;
  end if;
  begin
    perform public.save_factory_tna((select (public.factory_tna() -> 'orders' -> 0 ->> 'order_id')::uuid),
      jsonb_build_array(jsonb_build_object('line_id', (public.factory_tna() -> 'orders' -> 0 -> 'lines' -> 0 ->> 'id'), 'stage', 'ex_factory', 'factory_on', '2027-12-28')));
    raise exception 'a factory date after the target was accepted';
  exception when raise_exception then
    if sqlerrm not like 'Every date must be on or before the target date 24 Nov 2027%' then raise; end if;
  end;
end $$;
do $$ begin
  if exists (select 1 from public.orders) or exists (select 1 from public.order_lines) or exists (select 1 from public.buyers)
     or exists (select 1 from public.buyer_names)
     or exists (select 1 from public.line_stages) or exists (select 1 from public.history) or exists (select 1 from public.factory_pos) then
    raise exception 'a factory login can read company data';
  end if;
  if jsonb_array_length(public.factory_tna() -> 'orders') <> 1 or jsonb_array_length(public.factory_tna() -> 'orders' -> 0 -> 'lines') <> 2 then
    raise exception 'factory panel does not show its order: %', public.factory_tna();
  end if;
  begin
    perform public.save_line_stages((select (public.factory_tna() -> 'orders' -> 0 ->> 'order_id')::uuid), '[]');
    raise exception 'the factory changed the plan';
  exception when raise_exception then
    if sqlerrm not like 'Only the orders team and Quality%' then raise; end if;
  end;
end $$;
do $$ begin
  if (public.factory_tna() -> 'orders' -> 0 -> 'lines' -> 0 -> 'stages' -> 0 ->> 'planned_on') is null then
    raise exception 'the factory does not see the merchandiser''s targets';
  end if;
  if not exists (select 1 from jsonb_array_elements(public.factory_tna() -> 'orders' -> 0 -> 'lines') l, jsonb_array_elements(l -> 'stages') st
                 where st ->> 'label' = 'Embroidery') then
    raise exception 'the factory does not see the extra step';
  end if;
end $$;
-- Its dates come in two days after the targets.
select public.save_factory_tna(:'save_order', (
  select jsonb_agg(jsonb_build_object('line_id', l ->> 'id', 'stage', st ->> 'stage', 'factory_on', '2026-11-04'))
  from jsonb_array_elements(public.factory_tna() -> 'orders' -> 0 -> 'lines') l, jsonb_array_elements(l -> 'stages') st));
do $$ begin
  if (public.factory_tna() -> 'orders' -> 0 ->> 'sent_at') is null then raise exception 'factory TNA not marked as sent'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
do $$ begin
  if (select count(*) from public.line_stages where factory_on is not null) <> 31 then
    raise exception 'factory dates: % (15 steps on each style, Embroidery is extra on one: 31)', (select count(*) from public.line_stages where factory_on is not null);
  end if;
  perform pg_temp.owner_release((select id from public.orders), '20000000-0000-0000-0000-000000000001');
  raise exception 'released with factory dates later than the targets';
exception when raise_exception then
  if sqlerrm not like '%OZ-103 (factory later than target: Greige%Embroidery)%' then raise; end if;
end $$;
-- A style's current target for a step, so later saves keep the targets that release locked.
create function pg_temp.plan(p_style text, p_stage text) returns text language sql as $$
  select s.planned_on::text from public.line_stages s join public.order_lines l on l.id = s.line_id
  where l.style = p_style and l.removed_at is null and s.stage = p_stage
$$;
-- The merchandiser accepts the factory's dates as the targets, then releases.
update public.line_stages set planned_on = factory_on where planned_on < factory_on;
\ir _factory_ready.sql
select pg_temp.owner_release(:'save_order', '20000000-0000-0000-0000-000000000001');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000fa');
do $$ begin
  if (public.factory_tna() -> 'orders' -> 0 -> 'lines' -> 0 -> 'stages' -> 0 ->> 'planned_on') is null then
    raise exception 'the factory does not see the agreed plan after release';
  end if;
  perform public.save_factory_tna((select (public.factory_tna() -> 'orders' -> 0 ->> 'order_id')::uuid),
    jsonb_build_array(jsonb_build_object('line_id', (select (public.factory_tna() -> 'orders' -> 0 -> 'lines' -> 0 ->> 'id')), 'stage', 'fabric', 'factory_on', '2027-11-20')));
  raise exception 'the factory changed its dates after release';
exception when raise_exception then
  if sqlerrm not like 'The PO is released%' then raise; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
do $$ begin
  if (select released_at is null or released_by <> '00000000-0000-0000-0000-00000000000a' from public.factory_pos where order_id = (select id from public.orders)) then
    raise exception 'factory PO not released';
  end if;
  if (select count(*) from public.line_stages) <> 31 then raise exception 'full TNA not saved: %', (select count(*) from public.line_stages); end if;
  begin
    update public.factory_pos set released_at = null;
    raise exception 'a release was undone';
  exception when insufficient_privilege then null;
  end;
end $$;
-- PPMs (0150) have their own tests in ppm.sql; these older rules run with the PPM waived.
reset role;
insert into public.ppm_waivers (line_id, company_id, reason) select id, company_id, 'rules.sql' from public.order_lines on conflict do nothing;
set role authenticated;
select public.save_line_stages(:'save_order', jsonb_build_array(
  jsonb_build_object('line_id', (select id from public.order_lines where style = 'OZ-103' and removed_at is null), 'stage', 'fabric', 'planned_on', pg_temp.plan('OZ-103', 'fabric'), 'done_on', '2026-11-03'),
  jsonb_build_object('line_id', (select id from public.order_lines where style = 'OZ-103' and removed_at is null), 'stage', 'cutting', 'planned_on', pg_temp.plan('OZ-103', 'cutting'), 'done_on', '2026-11-09')));
do $$ begin
  if (select stage from public.orders) is not null then raise exception 'order stage should follow its slowest style (OZ-101 not started)'; end if;
end $$;
select public.save_line_stages(:'save_order', jsonb_build_array(
  jsonb_build_object('line_id', (select id from public.order_lines where style = 'OZ-101'), 'stage', 'fabric', 'planned_on', pg_temp.plan('OZ-101', 'fabric'), 'done_on', '2026-11-02')));
do $$ begin
  if (select stage from public.orders) <> 'fabric' then raise exception 'order stage not moved to fabric: %', (select stage from public.orders); end if;
  if (select count(*) from public.line_stages) <> 31 then raise exception 'saving again added a duplicate row'; end if;
  begin
    perform public.save_line_stages((select id from public.orders), jsonb_build_array(
      jsonb_build_object('line_id', (select id from public.order_lines where style = 'OZ-101'), 'stage', 'sewing')));
    raise exception 'unknown stage accepted';
  exception when check_violation then null;
  end;
  begin
    update public.line_stages set line_id = gen_random_uuid();
    raise exception 'a stage row was moved to another style';
  exception when insufficient_privilege then null;
  end;
end $$;
-- The stage follows all 15 standard steps: Mid-line done on every style reads as Mid-line, not Not started.
select public.save_line_stages(:'save_order', (select jsonb_agg(jsonb_build_object('line_id', id, 'stage', 'midline', 'planned_on', pg_temp.plan(style, 'midline'), 'done_on', '2026-11-04'))
  from public.order_lines where removed_at is null));
do $$ begin
  if (select stage from public.orders) is distinct from 'midline' then raise exception 'order stage not moved to Mid-line: %', (select stage from public.orders); end if;
end $$;
-- A new style with nothing done holds the order back; removing it moves the order forward again.
insert into public.order_lines (order_id, position, style, qty) values (:'save_order', 9, 'OZ-NEW', 10);
do $$ begin
  if (select stage from public.orders) is not null then raise exception 'new style did not hold the order back: %', (select stage from public.orders); end if;
end $$;
update public.order_lines set removed_at = now() where style = 'OZ-NEW';
do $$ begin
  if (select stage from public.orders) is distinct from 'midline' then raise exception 'removing a style did not move the order on: %', (select stage from public.orders); end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
do $$ begin
  perform public.release_factory_po((select id from public.orders), '20000000-0000-0000-0000-000000000001');
  raise exception 'Quality released a PO';
exception when raise_exception then
  if sqlerrm not like 'Only the orders team%' then raise; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
-- Quality's done dates move the order's stage too (it can't edit orders itself).
select public.save_line_stages(:'save_order', (select jsonb_agg(jsonb_build_object('line_id', id, 'stage', 'finishing', 'planned_on', '2026-11-05', 'done_on', '2026-11-06'))
  from public.order_lines where removed_at is null));
do $$ begin
  if (select stage from public.orders) is distinct from 'finishing' then raise exception 'Quality''s done dates did not move the stage: %', (select stage from public.orders); end if;
end $$;
-- Quality enters done dates, but never the plan.
select public.save_line_stages(:'save_order', jsonb_build_array(
  jsonb_build_object('line_id', (select id from public.order_lines where style = 'OZ-101'), 'stage', 'cutting', 'planned_on', '2030-01-01', 'done_on', '2026-11-12')));
do $$ begin
  if (select done_on::text || '|' || planned_on::text from public.line_stages
      where stage = 'cutting' and line_id = (select id from public.order_lines where style = 'OZ-101')) <> '2026-11-12|2026-11-04' then
    raise exception 'Quality''s done date not saved, or its plan date was taken';
  end if;
  update public.line_stages set planned_on = '2030-01-01' where stage = 'cutting';
  raise exception 'Quality changed a plan date';
exception when raise_exception then
  if sqlerrm not like 'Only the orders team can change the plan%' then raise; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');

-- A removed style can be added back: typed in again, it is the same style, with its TNA and QC.
select public.save_order(
  jsonb_build_object('id', :'save_order', 'buyer_id', '10000000-0000-0000-0000-000000000001', 'buyer_po', 'OZIA PO 001', 'status', 'open'),
  jsonb_build_array(
    jsonb_build_object('id', (select id from public.order_lines where style = 'OZ-103'), 'style', 'OZ-103', 'qty', 50,
      'factory_id', '20000000-0000-0000-0000-000000000001'),
    jsonb_build_object('id', (select id from public.order_lines where style = 'OZ-101'), 'style', 'OZ-101', 'colour', 'Navy', 'qty', 520,
      'factory_id', '20000000-0000-0000-0000-000000000001'),
    jsonb_build_object('style', 'oz-102 ', 'qty', 300)));
do $$ begin
  if (select count(*) from public.order_lines where removed_at is null) <> 3 then raise exception 'removed style could not be added back'; end if;
end $$;
select (removed_at is null and style = 'oz-102') as l102_back from public.order_lines where id = :'l102' \gset
\if :l102_back
\else
  \echo 'the removed style was not brought back'
  select 1/0;
\endif

do $$ begin
  delete from public.orders;
  raise exception 'merchandiser deleted an order';
exception when insufficient_privilege then null;
end $$;

do $$ begin
  insert into public.history (company_id, table_name, row_id, action) values (public.current_company(), 'x', 'x', 'insert');
  raise exception 'history can be written to directly';
exception when insufficient_privilege then null;
end $$;

-- ---------------------------------------------------------------- the other business sees none of it
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
do $$ begin
  if exists (select 1 from public.orders) or exists (select 1 from public.buyers) or exists (select 1 from public.factories)
     or exists (select 1 from public.history where company_id <> 'cccccccc-0000-0000-0000-000000000002') then
    raise exception 'another company can see Sourcingo data';
  end if;
  if (select count(*) from public.profiles) <> 1 then raise exception 'another company can see Sourcingo people'; end if;
end $$;
-- Its own order numbers start at 1, and it can use the same codes and names.
select public.save_buyer('{"code":"BYR-OZ","real_name":"Ozia Fashions"}') as other_buyer \gset
insert into public.factories (name) values ('Shree Knits');
select public.save_order(jsonb_build_object('buyer_id', :'other_buyer', 'buyer_po', 'OZIA PO 001'), '[{"style":"Q","qty":5}]');
do $$ begin
  if (select order_no from public.orders) <> 'SO-0001' then raise exception 'order numbers should run per company'; end if;
end $$;
-- It cannot attach a Sourcingo buyer to its order.
do $$ begin
  perform public.save_order('{"buyer_id":"10000000-0000-0000-0000-000000000001","buyer_po":"STEAL"}', '[{"style":"Q","qty":5}]');
  raise exception 'used another company''s buyer';
exception when foreign_key_violation then null;
end $$;

-- ---------------------------------------------------------------- not added to any company
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c');
do $$ begin
  if exists (select 1 from public.orders) or exists (select 1 from public.buyers) or exists (select 1 from public.companies) then
    raise exception 'a stranger can see data';
  end if;
end $$;
do $$ begin
  perform public.save_order('{"buyer_id":"10000000-0000-0000-0000-000000000001","buyer_po":"PO-X"}', '[{"style":"X","qty":1}]');
  raise exception 'stranger saved an order';
exception when raise_exception then
  if sqlerrm <> 'Your account is not switched on yet.' then raise; end if;
end $$;
do $$ begin
  update public.profiles set current_company_id = (select id from public.companies limit 1) where id = auth.uid();
  update public.profiles set current_company_id = '00000000-0000-0000-0000-000000000000' where id = auth.uid();
  raise exception 'stranger joined a company by switching to it';
exception when insufficient_privilege or foreign_key_violation or check_violation then null;
  when others then if sqlerrm not like '%row-level security%' then raise; end if;
end $$;

-- ---------------------------------------------------------------- anonymous
reset role;
set role anon;
do $$ begin
  perform 1 from public.orders;
  raise exception 'anon can read orders';
exception when insufficient_privilege then null;
end $$;

-- ---------------------------------------------------------------- nothing is ever deleted, even by the owner
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
do $$ begin
  delete from public.orders;
  raise exception 'owner deleted an order';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  delete from public.buyers;
  raise exception 'owner deleted a buyer';
exception when insufficient_privilege then null;
end $$;
-- The owner cancels an invite by closing it; adding the email again reopens it.
do $$ begin
  perform public.add_member('later@sourcingo.in', 'accounts');
  update public.invites set closed_at = now() where email = 'later@sourcingo.in';
  if exists (select 1 from public.invites where email = 'later@sourcingo.in' and closed_at is null) then raise exception 'invite not cancelled'; end if;
  perform public.add_member('later@sourcingo.in', 'manager');
  if not exists (select 1 from public.invites where email = 'later@sourcingo.in' and closed_at is null and role = 'manager') then
    raise exception 'invite not reopened';
  end if;
end $$;
-- A new order can't start as shipped, not even the owner's: its goods aren't in Dispatch yet.
do $$ begin
  perform public.save_order('{"buyer_id":"10000000-0000-0000-0000-000000000001","buyer_po":"OWNER-SHIPPED","status":"shipped"}', '[{"style":"F-1","qty":5}]');
  raise exception 'a new order started as shipped';
exception when raise_exception then
  if sqlerrm not like 'A new order starts open.%' then raise; end if;
end $$;
reset role;

-- Real buyer names and prices stay in the database: staff can't read a buyer's Tally ledger, Quality can't read rates.
update public.buyers set tally_ledger = 'M/s Ozia Clothing Pvt. Ltd.' where id = '10000000-0000-0000-0000-000000000001';
update public.order_lines set buyer_rate = 320, factory_rate = 240 where style = 'OZ-101';
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
do $$ begin
  begin
    perform tally_ledger from public.buyers;
    raise exception 'merchandiser read a Tally ledger name';
  exception when insufficient_privilege then null;
  end;
  if exists (select 1 from public.buyer_ledgers()) then raise exception 'merchandiser got ledger names from buyer_ledgers'; end if;
  if not exists (select 1 from public.line_prices(array(select id from public.orders)) where buyer_rate = 320 and factory_rate = 240) then
    raise exception 'merchandiser lost the rates';
  end if;
  if exists (select 1 from public.history where table_name = 'buyers') then raise exception 'merchandiser read buyer history'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
do $$ begin
  begin
    perform buyer_rate from public.order_lines;
    raise exception 'Quality read a buyer rate';
  exception when insufficient_privilege then null;
  end;
  begin
    perform factory_rate from public.order_lines;
    raise exception 'Quality read a factory rate';
  exception when insufficient_privilege then null;
  end;
  if exists (select 1 from public.line_prices(array(select id from public.orders))) then raise exception 'Quality got rates from line_prices'; end if;
  if exists (select 1 from public.history where table_name in ('order_lines', 'dispatch_lines')) then raise exception 'Quality read rates in the history'; end if;
  if not exists (select 1 from public.order_lines) then raise exception 'Quality lost the styles'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
do $$ begin
  if not exists (select 1 from public.buyer_ledgers() where tally_ledger like 'M/s Ozia%') then raise exception 'owner lost the ledger link'; end if;
end $$;
reset role;
