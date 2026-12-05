-- Factory audits (0146): the auditor saves, the database recounts, the owner decides, an approval is the visit, and
-- factory POs stop at a failed or doubtful audit. Factories never audited are not blocked.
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
  ('00000000-0000-0000-0000-0000000000a9', 'qc@sourcingo.in'),
  ('00000000-0000-0000-0000-0000000000ac', 'accounts@sourcingo.in'),
  ('00000000-0000-0000-0000-0000000000f1', 'kkora@factory.test'),
  ('00000000-0000-0000-0000-0000000000b1', 'buyer@buyer.test');
insert into public.factories (id, company_id, name, email) select '20000000-0000-0000-0000-000000000001', id, 'Kkora', 'po@kkora.test' from public.companies;
insert into public.factories (id, company_id, name, email) select '20000000-0000-0000-0000-000000000002', id, 'Sanchi', 'po@sanchi.test' from public.companies;
insert into public.members (company_id, user_id, role)
select c.id, u.id, u.role from public.companies c,
  (values ('00000000-0000-0000-0000-00000000000a'::uuid, 'owner'), ('00000000-0000-0000-0000-00000000000b'::uuid, 'merchandiser'),
          ('00000000-0000-0000-0000-0000000000a9'::uuid, 'quality'), ('00000000-0000-0000-0000-0000000000ac'::uuid, 'accounts')) u (id, role);
insert into public.members (company_id, user_id, role, factory_id)
select id, '00000000-0000-0000-0000-0000000000f1', 'factory', '20000000-0000-0000-0000-000000000001' from public.companies;
update public.profiles set current_company_id = (select id from public.companies);
select id as co from public.companies \gset

-- The factory's own claim, from its profile.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select public.save_factory_profile('20000000-0000-0000-0000-000000000001', '{"makes":["Kurtas"],"people":80,"machines":60,"pieces_month":30000}');
\ir _factory_ready.sql
select public.save_buyer('{"code":"BYR-AH","real_name":"Areeba Fashion House"}') as ah \gset
select public.save_order(jsonb_build_object('buyer_id', :'ah', 'buyer_po', 'AFH07', 'po_date', current_date, 'ship_date', current_date + 60),
  '[{"style":"K-1","qty":"1500","buyer_rate":"555","factory_id":"20000000-0000-0000-0000-000000000001","factory_rate":"450"},
    {"style":"S-1","qty":"900","buyer_rate":"555","factory_id":"20000000-0000-0000-0000-000000000002","factory_rate":"450"}]'::jsonb) as ord \gset
reset role;
update public.order_lines set photo_path = :'co' || '/' || :'ord' || '/styles/x.jpg' where order_id = :'ord';

-- Never audited: nothing blocks, so current work carries on.
set role authenticated;
select pg_temp.expect(public.po_send_blocker(:'ord', '20000000-0000-0000-0000-000000000001') is null, 'a factory with no audit was blocked');

-- A whole audit: every point Yes except those given, all seven shots near the gate, today.
create function pg_temp.checklist(p_set jsonb) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('key', key, 'answer', coalesce(p_set ->> key, 'yes'),
                                      'remark', case when coalesce(p_set ->> key, 'yes') = 'no' then 'Seen on the floor.' end))
  from public.factory_audit_points()
$$;
create function pg_temp.photos(p_factory uuid, p_audit uuid, p_lat numeric) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('shot', s, 'path', (select id from public.companies) || '/factory-audits/' || p_factory || '/' || p_audit || '/' || s || '.jpg',
                                      'lat', p_lat + case when s = 'packing' then 0.0005 else 0 end, 'lng', 75.8, 'accuracy', 12, 'taken_at', now()))
  from unnest(array['gate', 'store', 'cutting', 'stitching', 'finishing', 'packing', 'licences']) s
$$;
create function pg_temp.body(p_set jsonb, p_rec text) returns jsonb language sql as $$
  select jsonb_build_object('audit_on', public.india_today(), 'kind', 'new', 'counted_pieces_month', '24000',
    'profile', jsonb_build_object('category', 'wovens', 'holiday', 'sun', 'moq', '300', 'floor_area', '6000',
      'tables', '{"cutting":{"qty":"2","length":"30","width":"6"}}'::jsonb,
      'machines', '{"single_needle":"40","overlock":"8","steam_press":"4"}'::jsonb,
      'crew', '{"tailors":{"own":"30","contract":"10"},"checkers":{"own":"4"},"helpers":{"own":"6","contract":"2"}}'::jsonb,
      'brands', ' Kaftanize ', 'payment_terms', '60 days'),
    'checklist', pg_temp.checklist(p_set), 'strengths', 'Own cutting, steady team.', 'recommendation', p_rec)
$$;

-- Accounts and factories can't write audits.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000ac');
select pg_temp.expect_error(format($$select public.save_factory_audit(%L, %L, %L, %L, '[]')$$, '40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
  pg_temp.body('{}', 'approved'), pg_temp.photos('20000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 26.9)), '%Only the owner, a manager, a merchandiser or Quality%');

-- Quality writes it. A No needs a remark; every shot is needed; a recommendation above the suggestion needs a reason.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
select pg_temp.expect_error(format($$select public.save_factory_audit(%L, %L, %L, %L, '[]')$$, '40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
  jsonb_set(pg_temp.body('{"welfare":"no"}', 'approved'), '{checklist,21,remark}', 'null'), pg_temp.photos('20000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 26.9)),
  '%remark for every No%First aid%');
select pg_temp.expect_error(format($$select public.save_factory_audit(%L, %L, %L, %L, '[]')$$, '40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
  pg_temp.body('{}', 'approved'), (pg_temp.photos('20000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 26.9)) - 6), '%Missing: licences%');
select pg_temp.expect_error(format($$select public.save_factory_audit(%L, %L, %L, %L, '[]')$$, '40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
  pg_temp.body('{}', 'approved'), pg_temp.photos('20000000-0000-0000-0000-000000000002', '40000000-0000-0000-0000-000000000001', 26.9)), '%not from this audit%');
select pg_temp.expect_error(format($$select public.save_factory_audit(%L, %L, %L, %L, '[]')$$, '40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
  pg_temp.body('{"fire_safety":"no"}', 'approved'), pg_temp.photos('20000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 26.9)), '%suggests Not approved%');
select pg_temp.expect_error(format($$select public.save_factory_audit(%L, %L, %L, %L, '[]')$$, '40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
  pg_temp.body('{"welfare":"no","power_backup":"no","shrinkage":"no","needle_record":"no","lot_shade":"no"}', 'conditional'), pg_temp.photos('20000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 26.9)),
  '%corrective actions that are the conditions%');
-- A refused audit leaves nothing behind, and no number is used up by it.
select pg_temp.expect(not exists (select 1 from public.factory_audits) and not exists (select 1 from public.factory_audit_photos), 'a refused audit left rows behind');

-- Saved: a critical No. The score and critical Nos are the database's own count, whatever the phone sends.
select public.save_factory_audit('40000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
  pg_temp.body('{"fire_safety":"no","welfare":"na"}', 'not_approved') || '{"yes_count":27,"score":1}'::jsonb,
  pg_temp.photos('20000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000001', 26.9),
  jsonb_build_array(jsonb_build_object('what', 'Refill and tag every fire extinguisher', 'due_on', current_date + 14))) ->> 'ref_no' as ref1 \gset
select pg_temp.expect(:'ref1' = 'SG-FAR-' || to_char(public.india_today(), 'YYYY') || '-0001', 'audit not numbered SG-FAR-YYYY-0001: ' || :'ref1');
select pg_temp.expect_error($$select public.save_factory_audit('40000000-0000-0000-0000-000000000009', '20000000-0000-0000-0000-000000000001',
  jsonb_set(pg_temp.body('{}', 'approved'), '{checklist,0,key}', '"floor_clean_x"'), '[]', '[]')$$, '%checklist is not right%');
select pg_temp.expect((select yes_count = 25 and no_count = 1 and na_count = 1 and critical_nos = '{fire_safety}' and suggested = 'not_approved'
  and round(score, 4) = round(25 / 26.0, 4) from public.factory_audits where id = '40000000-0000-0000-0000-000000000001'), 'the audit was not recounted');
select pg_temp.expect((select claimed = '{"people": 80, "machines": 60, "pieces_month": 30000}' and counted = '{"people": 52, "machines": 52, "pieces_month": 24000}'
  and profile ->> 'brands' = 'Kaftanize' from public.factory_audits where id = '40000000-0000-0000-0000-000000000001'), 'claimed or counted not kept');
-- The photos: packing is ~56 m from the gate, nothing flagged.
select pg_temp.expect((select flags = '{}' from public.factory_audits where id = '40000000-0000-0000-0000-000000000001')
  and (select from_gate between 50 and 60 from public.factory_audit_photos where shot = 'packing'), 'photo checks wrong on a clean audit');

-- Waiting on the owner with a critical No: no PO to Kkora; Sanchi, never audited, goes on.
select pg_temp.expect(public.po_send_blocker(:'ord', '20000000-0000-0000-0000-000000000001') like '%' || :'ref1' || ' found a critical problem%', 'a critical No did not block the PO');
select pg_temp.expect(public.po_send_blocker(:'ord', '20000000-0000-0000-0000-000000000002') is null, 'an unaudited factory was blocked');

-- Only the owner decides.
select pg_temp.expect_error($$select public.decide_factory_audit('40000000-0000-0000-0000-000000000001', 'approved', 'ok', null)$$, '%Only the owner decides%');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect_error($$select public.decide_factory_audit('40000000-0000-0000-0000-000000000001', 'approved', null, null)$$, '%recommended not approving%');
select public.decide_factory_audit('40000000-0000-0000-0000-000000000001', 'not_approved', null, null);
select pg_temp.expect(public.po_send_blocker(:'ord', '20000000-0000-0000-0000-000000000001') like '%was not approved%', 'a rejected audit did not block the PO');
select pg_temp.expect(not exists (select 1 from public.factory_verifications), 'a rejected audit verified the factory');

-- The factory reads only the result and its actions.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.expect((select (x ->> 'result') = 'not_approved' and jsonb_array_length(x -> 'actions') = 1 and not (x ? 'score') and not (x ? 'checklist')
  and (x::text not like '%fire_safety%') from public.factory_audit_mine() x), 'the factory saw more than its result and actions');
select pg_temp.expect(not exists (select 1 from public.factory_audits) and not exists (select 1 from public.factory_audit_photos)
  and not exists (select 1 from public.factory_audit_actions), 'a factory login read the audit tables');
select pg_temp.expect_error($$select public.tick_audit_action((select id from public.factory_audit_actions limit 1), true)$$, '%Only the owner%');
select pg_temp.expect(not public.can_upload_photo((select id from public.companies) || '/factory-audits/20000000-0000-0000-0000-000000000001/40000000-0000-0000-0000-000000000002/x.jpg'),
  'a factory could upload into an audit folder');

-- A re-audit by the merchandiser, from a gate 2 km away and with a photo on another day: flagged. Approved with conditions.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect(public.can_upload_photo((select id from public.companies) || '/factory-audits/20000000-0000-0000-0000-000000000001/40000000-0000-0000-0000-000000000002/x.jpg'),
  'the merchandiser could not upload audit photos');
select public.save_factory_audit('40000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001',
  pg_temp.body('{"welfare":"no","power_backup":"no","shrinkage":"no","needle_record":"no","lot_shade":"no"}', 'conditional') || '{"kind":"re"}',
  jsonb_set(jsonb_set(pg_temp.photos('20000000-0000-0000-0000-000000000001', '40000000-0000-0000-0000-000000000002', 26.918), '{1,taken_at}', to_jsonb(now() - interval '2 days')),
            '{2,lat}', 'null') #- '{2,lng}',
  jsonb_build_array(jsonb_build_object('what', 'Start a broken needle record', 'due_on', current_date + 7),
                    jsonb_build_object('what', 'Rack the trims', 'due_on', current_date + 30))) ->> 'ref_no' as ref2 \gset
select pg_temp.expect((select suggested = 'conditional' and flags = '{far_from_last_audit,no_location,other_day}' from public.factory_audits where ref_no = :'ref2'),
  'the re-audit was not flagged: ' || (select flags::text from public.factory_audits where ref_no = :'ref2'));
select pg_temp.expect((select from_last_gate between 1900 and 2100 from public.factory_audit_photos where audit_id = '40000000-0000-0000-0000-000000000002' and shot = 'gate'),
  'the gate was not measured against the last audit');
-- Waiting on the owner with a good recommendation: not blocked.
select pg_temp.expect(public.po_send_blocker(:'ord', '20000000-0000-0000-0000-000000000001') is null, 'a good recommendation blocked the PO');
-- The older audit can't be decided any more.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select pg_temp.expect_error($$select public.decide_factory_audit('40000000-0000-0000-0000-000000000001', 'not_approved', null, null)$$, '%newer audit%');
-- With conditions needs a trial cap; a cap below the PO's 1,500 pieces blocks it.
select pg_temp.expect_error($$select public.decide_factory_audit('40000000-0000-0000-0000-000000000002', 'conditional', null, null)$$, '%trial cap%');
select public.decide_factory_audit('40000000-0000-0000-0000-000000000002', 'conditional', null, 1000);
select pg_temp.expect(public.po_send_blocker(:'ord', '20000000-0000-0000-0000-000000000001') like '%trial POs up to 1,000 pieces; this PO has 1,500%', 'the trial cap did not block');
-- The approval is the visit: Verified by Sourcingo.
select pg_temp.expect((select v.visited_on = public.india_today() and v.cancelled_at is null and v.note like '%' || :'ref2' || '%'
  from public.factory_verifications v join public.factory_audits a on a.verification_id = v.id where a.id = '40000000-0000-0000-0000-000000000002'), 'the approval did not verify the factory');
select pg_temp.expect((select (x -> 'verified' ->> 'visited_on')::date = public.india_today() from jsonb_array_elements(public.factory_records('20000000-0000-0000-0000-000000000001')) x),
  'Verified by Sourcingo did not follow the audit');
-- Full approval after the trial: the cap goes, the same verification stays.
select verification_id as ver from public.factory_audits where id = '40000000-0000-0000-0000-000000000002' \gset
select public.decide_factory_audit('40000000-0000-0000-0000-000000000002', 'approved', 'Trial PO passed final QC.', null);
select pg_temp.expect(public.po_send_blocker(:'ord', '20000000-0000-0000-0000-000000000001') is null, 'full approval still blocked');
select pg_temp.expect((select trial_cap is null and verification_id = :'ver' from public.factory_audits where id = '40000000-0000-0000-0000-000000000002'), 'full approval lost its verification');
select pg_temp.expect((select count(*) = 1 from public.factory_verifications where cancelled_at is null), 'a second verification was written');

-- Corrective actions are ticked off by the team.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
select public.tick_audit_action((select id from public.factory_audit_actions where audit_id = '40000000-0000-0000-0000-000000000002' and position = 1), true);
select pg_temp.expect((select done_on = public.india_today() and done_by = '00000000-0000-0000-0000-0000000000a9' from public.factory_audit_actions
  where audit_id = '40000000-0000-0000-0000-000000000002' and position = 1), 'the action was not ticked off');

-- Taking it back: only its writer or the owner, with a reason; its verification goes, and the audit before rules again.
select pg_temp.expect_error($$select public.cancel_factory_audit('40000000-0000-0000-0000-000000000002', 'Wrong factory')$$, '%Only the owner or the person who wrote%');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error($$select public.cancel_factory_audit('40000000-0000-0000-0000-000000000002', '')$$, '%Say why%');
select public.cancel_factory_audit('40000000-0000-0000-0000-000000000002', 'Saved against the wrong factory.');
select pg_temp.expect(not exists (select 1 from public.factory_verifications where cancelled_at is null), 'taking the audit back kept its verification');
select pg_temp.expect(public.po_send_blocker(:'ord', '20000000-0000-0000-0000-000000000001') like '%' || :'ref1' || ' was not approved%', 'the earlier rejected audit did not rule again');

-- Buyers read nothing of it.
reset role;
insert into public.members (company_id, user_id, role, buyer_id) select id, '00000000-0000-0000-0000-0000000000b1', 'buyer', :'ah' from public.companies;
update public.profiles set current_company_id = (select id from public.companies) where id = '00000000-0000-0000-0000-0000000000b1';
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
select pg_temp.expect(not exists (select 1 from public.factory_audits) and not exists (select 1 from public.factory_audit_actions)
  and public.factory_audit_mine() is null, 'a buyer read an audit');
select pg_temp.expect_error($$select public.save_factory_audit(gen_random_uuid(), '20000000-0000-0000-0000-000000000001', '{}', '[]', '[]')$$, '%Only the owner%');
reset role;

-- 0140's buyer papers upload branch survives 0146's replacement of can_upload_photo.
select pg_temp.expect(position('buyer-files' in pg_get_functiondef('public.can_upload_photo(text)'::regprocedure)) > 0,
  'can_upload_photo lost the buyer-files branch');
