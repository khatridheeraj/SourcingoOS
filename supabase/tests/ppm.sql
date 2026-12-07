-- Pre-production meeting (0150): cutting is marked done only after the style's PPM, and after the actions agreed at it.
\set ON_ERROR_STOP 1
\set QUIET 1

create function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(p::text, ''), false);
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
  ('00000000-0000-0000-0000-0000000000f2', 'shreeji@factory.test');
insert into public.factories (id, company_id, name) select '20000000-0000-0000-0000-000000000001', id, 'Kkora' from public.companies;
insert into public.factories (id, company_id, name) select '20000000-0000-0000-0000-000000000002', id, 'Shreeji' from public.companies;
insert into public.members (company_id, user_id, role, factory_id)
select c.id, u.id, u.role, u.factory_id from public.companies c,
  (values ('00000000-0000-0000-0000-00000000000a'::uuid, 'owner', null::uuid), ('00000000-0000-0000-0000-00000000000b'::uuid, 'merchandiser', null),
          ('00000000-0000-0000-0000-0000000000a9'::uuid, 'quality', null), ('00000000-0000-0000-0000-0000000000ac'::uuid, 'accounts', null),
          ('00000000-0000-0000-0000-0000000000f1'::uuid, 'factory', '20000000-0000-0000-0000-000000000001'::uuid),
          ('00000000-0000-0000-0000-0000000000f2'::uuid, 'factory', '20000000-0000-0000-0000-000000000002'::uuid)) u (id, role, factory_id);
update public.profiles set current_company_id = (select id from public.companies);
select id as co from public.companies \gset

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select public.save_buyer('{"code":"BYR-FL","real_name":"Flavia"}') as fl \gset
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select public.save_order(jsonb_build_object('buyer_id', :'fl', 'buyer_po', '210', 'po_date', (current_date - 30)::text, 'ship_date', (current_date + 40)::text),
  '[{"style":"AV-160","description":"Dress","qty":500,"buyer_rate":900,"factory_rate":600,"factory_id":"20000000-0000-0000-0000-000000000001"},
    {"style":"AV-161","description":"Top","qty":400,"buyer_rate":500,"factory_rate":300,"factory_id":"20000000-0000-0000-0000-000000000001"},
    {"style":"AV-162","description":"Kurta","qty":300,"buyer_rate":500,"factory_rate":300,"factory_id":"20000000-0000-0000-0000-000000000001"},
    {"style":"AV-163","description":"Shirt","qty":300,"buyer_rate":500,"factory_rate":300,"factory_id":"20000000-0000-0000-0000-000000000002"}]') as o \gset
reset role;
select id as l from public.order_lines where order_id = :'o' and style = 'AV-160' \gset
select id as l2 from public.order_lines where order_id = :'o' and style = 'AV-161' \gset
select id as l3 from public.order_lines where order_id = :'o' and style = 'AV-162' \gset
select id as l4 from public.order_lines where order_id = :'o' and style = 'AV-163' \gset

-- Released POs; PP sample approved, cutting open.
select pg_temp.as_user(null);
insert into public.factory_pos (company_id, order_id, factory_id, released_at)
select company_id, :'o', f, now() - interval '10 days' from public.orders,
  unnest(array['20000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002']::uuid[]) f where id = :'o';
insert into public.line_stages (company_id, order_id, line_id, stage, planned_on, done_on, factory_on)
select l.company_id, l.order_id, l.id, v.stage, v.planned_on, v.done_on, v.planned_on - 1 from public.order_lines l,
  (values ('pp_sample', current_date - 3, current_date - 2), ('cutting', current_date + 5, null::date), ('stitching', current_date + 12, null::date)) v (stage, planned_on, done_on)
where l.order_id = :'o'
on conflict (line_id, stage) do update set planned_on = excluded.planned_on, done_on = excluded.done_on, factory_on = excluded.factory_on;

-- ================================================================ no PPM, no cutting
select pg_temp.expect(public.ppm_cut_blocker(:'l') = 'Record the PPM for AV-160 first: cutting is marked done only after the pre-production meeting with the factory.',
  'a style with no PPM is not held: ' || coalesce(public.ppm_cut_blocker(:'l'), 'null'));
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error(format($$select public.mark_steps_done('%s', '[{"line_id":"%s","stage":"cutting","done_on":"%s","photos":["%s/%s/styles/%s/c.jpg"]}]')$$,
  :'o', :'l', current_date, :'co', :'o', :'l'), 'Record the PPM for AV-160 first%');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.expect_error(format($$select public.post_step_update('%s', 'cutting', current_date, '', array['%s/%s/factory/%s/a.jpg'])$$, :'l', :'co', :'o', :'l'),
  'Cutting can''t be marked done yet: the pre-production meeting (PPM) for this style comes first.%');
-- Other steps are not held.
select public.post_step_update(:'l', 'stitching', current_date, '', array[:'co' || '/' || :'o' || '/factory/' || :'l' || '/s.jpg']) is not null as ok \gset

-- Fabric needs no PPM; a data load (no one signed in) is let through.
reset role;
update public.order_lines set product = 'fabric' where id = :'l3';
select pg_temp.expect(public.ppm_cut_blocker(:'l3') is null, 'fabric is held for a PPM');
update public.order_lines set product = 'garment' where id = :'l3';
select pg_temp.as_user(null);
update public.line_stages set done_on = current_date where line_id = :'l3' and stage = 'cutting';
select pg_temp.expect((select done_on = current_date from public.line_stages where line_id = :'l3' and stage = 'cutting'), 'a data load was held');

-- ================================================================ who records one
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.expect_error('select public.reserve_ppm_ref()', 'Only the orders team and Quality record a PPM.');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
select public.reserve_ppm_ref() as ref \gset
select pg_temp.expect(:'ref' = 'SG-PPM-' || to_char(public.india_today(), 'YYYY') || '-0001', 'first PPM number is ' || :'ref');
select public.reserve_ppm_ref() as ref2 \gset

select gen_random_uuid() as m \gset
create temp table f (p jsonb);
grant all on f to authenticated;
insert into f values (jsonb_build_object('id', :'m', 'order_id', :'o', 'factory_id', '20000000-0000-0000-0000-000000000001', 'ref_no', :'ref',
  'held_on', current_date::text, 'place', 'factory', 'our_people', 'Vidhi, QC', 'factory_people', 'Ramesh (production), Anil (cutting master)',
  'outcome', 'hold', 'notes', 'Shade band approved.', 'lines', jsonb_build_array(:'l'),
  'points', '[{"key":"pp_comments","label":"PP sample comments","status":"ok","note":"All closed"},
              {"key":"trims","label":"Trims","status":"action","note":"Buttons to match shade"},
              {"key":"compliance","label":"Compliance","status":"na","note":""}]'::jsonb,
  'actions', jsonb_build_array(jsonb_build_object('point', 'trims', 'what', 'Dye buttons to match the shade band', 'who', 'factory', 'due_on', (current_date + 2)::text),
                               jsonb_build_object('point', 'trims', 'what', 'Approve dyed buttons', 'who', 'sourcingo', 'due_on', (current_date + 3)::text)),
  'photos', jsonb_build_array(jsonb_build_object('path', :'co' || '/' || :'o' || '/ppm/' || :'m' || '/1.jpg', 'caption', 'Shade band')),
  'pdf_path', :'co' || '/' || :'o' || '/ppm/' || :'m' || '/minutes.pdf'));

-- What the form must have.
select pg_temp.expect_error($$select public.record_ppm((select p || '{"held_on":"2099-01-01"}' from f))$$, 'The meeting date can''t be in the future.');
select pg_temp.expect_error($$select public.record_ppm((select p || '{"factory_people":""}' from f))$$, 'Say who came from the factory.');
select pg_temp.expect_error($$select public.record_ppm((select p || '{"actions":[]}' from f))$$, 'Cutting waits for the actions, so add at least one action.');
select pg_temp.expect_error($$select public.record_ppm((select jsonb_set(p, '{points,1,note}', '""') from f))$$, 'Say what needs doing on Trims.');
select pg_temp.expect_error($$select public.record_ppm((select jsonb_set(p, '{points,0,status}', '""') from f))$$, 'Answer every point on the checklist: PP sample comments%');
select pg_temp.expect_error($$select public.record_ppm((select jsonb_set(p, '{actions,0,due_on}', to_jsonb((current_date - 1)::text)) from f))$$, 'Give "Dye buttons%" a date%');
select pg_temp.expect_error($$select public.record_ppm((select jsonb_set(p, '{actions,0,who}', '"buyer"') from f))$$, 'Say who does%');
select pg_temp.expect_error($$select public.record_ppm((select jsonb_set(p, '{photos,0,path}', '"elsewhere/1.jpg"') from f))$$, 'Those photos didn''t upload properly.%');
select pg_temp.expect_error($$select public.record_ppm((select p || jsonb_build_object('lines', jsonb_build_array(l.id)) from f, public.order_lines l where l.style = 'AV-163'))$$,
  'AV-163 is not made at this factory.');

-- Files: the team and Quality upload under ppm/, a factory reads its own.
select pg_temp.expect(public.can_upload_photo(:'co' || '/' || :'o' || '/ppm/' || :'m' || '/1.jpg'), 'Quality can''t upload a PPM photo');
select public.record_ppm((select p from f)) = :'m' as saved \gset
select pg_temp.expect(:'saved', 'record_ppm did not return the meeting');
select pg_temp.expect_error($$select public.record_ppm((select p from f))$$, 'This PPM was saved already. Reload the page.');

-- ================================================================ a "hold" PPM: cutting after its actions
select pg_temp.expect(public.ppm_cut_blocker(:'l') = 'Cutting for AV-160 waits on 2 actions agreed at its PPM (' || :'ref' || '): Dye buttons to match the shade band. Tick them done first.',
  'hold PPM blocker: ' || coalesce(public.ppm_cut_blocker(:'l'), 'null'));
select pg_temp.expect(public.ppm_cut_blocker(:'l2') like 'Record the PPM for AV-161 first%', 'a style the PPM did not cover is cleared');

-- The factory sees its meeting and actions, ticks only its own; another factory sees nothing.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f2');
select pg_temp.expect((select count(*) from public.ppm_meetings) = 0 and (select count(*) from public.ppm_actions) = 0, 'another factory sees the PPM');
select pg_temp.expect(not public.factory_can_read_photo(:'co' || '/' || :'o' || '/ppm/' || :'m' || '/minutes.pdf'), 'another factory reads the minutes');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.expect((select count(*) from public.ppm_meetings) = 1 and (select count(*) from public.ppm_actions) = 2
  and (select count(*) from public.ppm_lines) = 1, 'the factory does not see its PPM');
select pg_temp.expect(public.factory_can_read_photo(:'co' || '/' || :'o' || '/ppm/' || :'m' || '/minutes.pdf'), 'the factory can''t read its minutes');
select pg_temp.expect(not public.can_upload_photo(:'co' || '/' || :'o' || '/ppm/' || :'m' || '/x.jpg'), 'a factory uploads into ppm/');
select pg_temp.expect((select count(*) from public.ppm_waivers) = 0, 'a factory reads waivers');
select id as a1 from public.ppm_actions where who = 'factory' \gset
select id as a2 from public.ppm_actions where who = 'sourcingo' \gset
select pg_temp.expect_error(format('select public.tick_ppm_action(%L, true)', :'a2'), 'That action is not here any more, or it isn''t yours to tick.%');
select public.tick_ppm_action(:'a1', true);
select pg_temp.expect_error(format($$select public.post_step_update('%s', 'cutting', current_date, '', array['%s/%s/factory/%s/a.jpg'])$$, :'l', :'co', :'o', :'l'),
  'Cutting can''t be marked done yet: it waits on the actions agreed at the PPM.%');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f2');
select pg_temp.expect_error(format('select public.tick_ppm_action(%L, false)', :'a1'), 'That action is not here any more%');

-- The team ticks ours; then cutting goes through.
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect(public.ppm_cut_blocker(:'l') like 'Cutting for AV-160 waits on 1 action agreed at its PPM (%): Approve dyed buttons. Tick it done first.',
  'one open action: ' || coalesce(public.ppm_cut_blocker(:'l'), 'null'));
select public.tick_ppm_action(:'a2', true);
select pg_temp.expect(public.ppm_cut_blocker(:'l') is null, 'all actions done but still held');
select public.mark_steps_done(:'o', jsonb_build_array(jsonb_build_object('line_id', :'l', 'stage', 'cutting', 'done_on', current_date,
  'photos', jsonb_build_array(:'co' || '/' || :'o' || '/styles/' || :'l' || '/c.jpg'))));
reset role;
select pg_temp.expect((select done_on = current_date from public.line_stages where line_id = :'l' and stage = 'cutting'), 'cutting was not marked done after the PPM');

-- ================================================================ a "go" PPM, lots, taking one back
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select gen_random_uuid() as m2 \gset
select public.record_ppm((select p || jsonb_build_object('id', :'m2', 'ref_no', :'ref2', 'outcome', 'go', 'actions', '[]'::jsonb, 'lines', jsonb_build_array(:'l2'),
  'photos', '[]'::jsonb, 'pdf_path', '') from f)) is not null as ok \gset
select pg_temp.expect(public.ppm_cut_blocker(:'l2') is null, 'a go PPM still holds cutting');

-- A style split into lots after its PPM: every lot is covered.
select (public.split_line(:'l2', '[{"qty":200},{"qty":200}]'))[1] as lot2 \gset
select pg_temp.expect(public.ppm_cut_blocker(:'lot2') is null, 'a lot split after its PPM is held for another one');
select pg_temp.expect((select count(*) from public.ppm_lines where meeting_id = :'m2') = 2, 'the lot did not join its style''s PPM');
-- A style split before its PPM: every lot still needs it.
select (public.split_line(:'l4', '[{"qty":150},{"qty":150}]'))[1] as lot4 \gset
select pg_temp.expect(public.ppm_cut_blocker(:'lot4') like 'Record the PPM for AV-163 Lot 2 first%', 'a lot without a PPM is not held');

-- Taken back: only the orders team, with a reason; its styles wait for a PPM again and the factory no longer sees it.
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
select pg_temp.expect_error(format('select public.cancel_ppm(%L, %L)', :'m2', 'wrong style'), 'Only the orders team takes a PPM back.');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error(format('select public.cancel_ppm(%L, %L)', :'m2', ''), 'Say why it is taken back.');
select public.cancel_ppm(:'m2', 'Recorded on the wrong style');
select pg_temp.expect(public.ppm_cut_blocker(:'lot2') like 'Record the PPM for AV-161 Lot 2 first%', 'a taken-back PPM still clears cutting');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.expect((select count(*) from public.ppm_meetings) = 1, 'the factory sees a taken-back PPM');

-- ================================================================ not back-demanded
reset role;
select pg_temp.as_user(null);
-- A later step already done: past cutting.
update public.line_stages set done_on = current_date where line_id = :'lot2' and stage = 'stitching';
select pg_temp.expect(public.ppm_cut_blocker(:'lot2') is null, 'a style past cutting is asked for a PPM');
-- A waiver (go-live backfill) clears it, and a lot of a waived style is waived too.
insert into public.ppm_waivers (line_id, company_id, reason) values (:'l4', :'co', 'Cutting was due before PPMs began.');
select pg_temp.expect(public.ppm_cut_blocker(:'l4') is null, 'a waived style is held');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select (public.split_line(:'l4', '[{"qty":75},{"qty":75}]'))[1] as lot4b \gset
select pg_temp.expect(public.ppm_cut_blocker(:'lot4b') is null, 'a lot of a waived style is held');

\echo 'PPM rules: ok'
