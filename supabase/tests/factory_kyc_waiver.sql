-- The owner accepts a factory with papers pending (0151): for 15 days in an emergency, or until the papers are in.
-- Only the owner, with a reason; the missing items stay listed; the factory's email and the audit gate still hold.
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
  ('00000000-0000-0000-0000-00000000000d', 'manager@sourcingo.in');
insert into public.factories (id, company_id, name, email) select '20000000-0000-0000-0000-000000000001', id, 'Pradhan', 'po@pradhan.test' from public.companies;
insert into public.factories (id, company_id, name) select '20000000-0000-0000-0000-000000000002', id, 'No Email' from public.companies;
insert into public.members (company_id, user_id, role)
select c.id, u.id, u.role from public.companies c,
  (values ('00000000-0000-0000-0000-00000000000a'::uuid, 'owner'), ('00000000-0000-0000-0000-00000000000b'::uuid, 'merchandiser'),
          ('00000000-0000-0000-0000-00000000000d'::uuid, 'manager')) u (id, role);
update public.profiles set current_company_id = (select id from public.companies);
select id as co from public.companies \gset

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select public.save_buyer('{"code":"BYR-AH","real_name":"Areeba Fashion House"}') as ah \gset
select public.save_order(jsonb_build_object('buyer_id', :'ah', 'buyer_po', 'AFH07', 'po_date', current_date, 'ship_date', current_date + 60),
  '[{"style":"K-1","qty":"500","buyer_rate":"555","factory_id":"20000000-0000-0000-0000-000000000001","factory_rate":"450"},
    {"style":"N-1","qty":"500","buyer_rate":"555","factory_id":"20000000-0000-0000-0000-000000000002","factory_rate":"450"}]'::jsonb) as ord \gset
reset role;
update public.order_lines set photo_path = :'co' || '/' || :'ord' || '/styles/x.jpg' where order_id = :'ord';
set role authenticated;

-- Nothing filled: approving is held on the factory's details, but sending for approval is not (0153).
select pg_temp.expect(public.factory_kyc_blocker('20000000-0000-0000-0000-000000000001') like 'The factory''s details are not complete yet. Missing: Legal name%', 'an incomplete factory was not held');
select pg_temp.expect(public.po_send_blocker(:'ord', '20000000-0000-0000-0000-000000000001') is null, 'missing details still stopped the PO going for approval');
select pg_temp.expect(public.po_approve_blocker(:'ord', '20000000-0000-0000-0000-000000000001') is not null, 'nothing stops approving an unplanned PO');

-- Only the owner accepts, with a reason, for 15 days or until the papers are in.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error($$select public.accept_factory_pending('20000000-0000-0000-0000-000000000001', 'Buyer ships Friday', 15)$$, '%Only the owner%');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000d');
select pg_temp.expect_error($$select public.accept_factory_pending('20000000-0000-0000-0000-000000000001', 'Buyer ships Friday', 15)$$, '%Only the owner%');
select pg_temp.expect_error($$insert into public.factory_kyc_waivers (company_id, factory_id, reason, granted_by) select company_id, id, 'sneaky', auth.uid() from public.factories limit 1$$, '%permission denied%');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect_error($$select public.accept_factory_pending('20000000-0000-0000-0000-000000000001', 'ok', 15)$$, '%few words why%');
select pg_temp.expect_error($$select public.accept_factory_pending('20000000-0000-0000-0000-000000000001', 'Buyer ships Friday', 30)$$, '%extension is 15 days%');

select pg_temp.expect(public.accept_factory_pending('20000000-0000-0000-0000-000000000001', 'Buyer ships Friday', 15) = public.india_today() + 14, 'the 15th day is not the last');
select pg_temp.expect(public.factory_kyc_blocker('20000000-0000-0000-0000-000000000001') is null, 'an accepted factory was still held');
-- What is missing is still listed, and recorded on the acceptance.
select pg_temp.expect((select 'Signed vendor agreement' = any (missing) and cardinality(missing) = 14 from public.factory_gaps('20000000-0000-0000-0000-000000000001')), 'the missing items stopped showing');
select pg_temp.expect((select 'Legal name' = any (missing) and granted_by = '00000000-0000-0000-0000-00000000000a' from public.factory_kyc_waivers where ended_at is null), 'the acceptance did not keep what was missing');
-- The team reads it.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect((select count(*) = 1 from public.factory_kyc_waivers), 'the team cannot see the acceptance');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');

-- The factory without an email is still held on its email, accepted or not.
select public.accept_factory_pending('20000000-0000-0000-0000-000000000002', 'Owner knows them well', null);
select pg_temp.expect(public.po_send_blocker(:'ord', '20000000-0000-0000-0000-000000000002') like '%factory''s email%', 'an acceptance waived the email');

-- Extending replaces it (one open at a time); the old one says so.
select public.accept_factory_pending('20000000-0000-0000-0000-000000000001', 'Still waiting on the cheque', 15);
select pg_temp.expect((select count(*) = 2 and count(*) filter (where ended_how = 'extended') = 1 from public.factory_kyc_waivers where factory_id = '20000000-0000-0000-0000-000000000001'), 'extending did not replace it');

-- When the 15 days run out, the hold comes back by itself.
reset role;
update public.factory_kyc_waivers set until_on = public.india_today() - 1 where factory_id = '20000000-0000-0000-0000-000000000001' and ended_at is null;
set role authenticated;
select pg_temp.expect(public.factory_kyc_blocker('20000000-0000-0000-0000-000000000001') like 'The factory''s details are not complete yet.%', 'an ended extension still let the PO through');
select pg_temp.expect(public.factory_kyc_blocker('20000000-0000-0000-0000-000000000001') is not null, 'approving is no longer held after the extension ended');

-- Taken back at once.
select public.accept_factory_pending('20000000-0000-0000-0000-000000000001', 'One more week please', 15);
select pg_temp.expect(public.factory_kyc_blocker('20000000-0000-0000-0000-000000000001') is null, 'a fresh extension after the last ended did not hold');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error($$select public.end_factory_pending('20000000-0000-0000-0000-000000000001')$$, '%Only the owner%');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select public.end_factory_pending('20000000-0000-0000-0000-000000000001');
select pg_temp.expect(public.factory_kyc_blocker('20000000-0000-0000-0000-000000000001') like 'The factory''s details are not complete yet.%', 'taking it back did not hold the PO again');

-- Approving with papers pending (0153): only the owner, and the acceptance and the approval go together or not at all.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error($$select public.release_factory_po_pending('$$ || :'ord' || $$', '20000000-0000-0000-0000-000000000001', 'Buyer ships Friday', 15)$$, '%Only the owner%');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
-- The plan isn't set, so the approval fails, and no acceptance is left behind.
select pg_temp.expect_error($$select public.release_factory_po_pending('$$ || :'ord' || $$', '20000000-0000-0000-0000-000000000001', 'Buyer ships Friday', 15)$$, '%');
select pg_temp.expect(public.factory_kyc_blocker('20000000-0000-0000-0000-000000000001') is not null, 'a failed approval left the factory accepted');
select pg_temp.expect((select public.release_blocker(:'ord', '20000000-0000-0000-0000-000000000001')) is not null, 'the plan check went missing');

-- A ready factory needs nothing.
\ir _factory_ready.sql
select pg_temp.expect_error($$select public.accept_factory_pending('20000000-0000-0000-0000-000000000001', 'Just in case', 15)$$, '%Nothing is missing%');

-- The activity log keeps every acceptance.
reset role;
select pg_temp.expect((select count(*) >= 4 from public.history where table_name = 'factory_kyc_waivers'), 'the activity log missed the acceptances');
