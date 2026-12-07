-- Production lots (0149): a style splits into lots that each run as their own production, and joins back while
-- nothing has been recorded on the later lots.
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
  ('00000000-0000-0000-0000-0000000000a9', 'qc@sourcingo.in');
insert into public.members (company_id, user_id, role)
select c.id, u.id, u.role from public.companies c,
  (values ('00000000-0000-0000-0000-00000000000a'::uuid, 'owner'), ('00000000-0000-0000-0000-00000000000b'::uuid, 'merchandiser'),
          ('00000000-0000-0000-0000-0000000000a9'::uuid, 'quality')) u (id, role);
update public.profiles set current_company_id = (select id from public.companies);

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
select public.save_buyer('{"code":"BYR-FL","real_name":"Flavia"}') as fl \gset
reset role;
insert into public.factories (id, company_id, name) select '20000000-0000-0000-0000-000000000001', id, 'Kkora' from public.companies;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select public.save_order(jsonb_build_object('buyer_id', :'fl', 'buyer_po', '107', 'po_date', (current_date - 20)::text, 'ship_date', (current_date + 40)::text),
  '[{"style":"AV-150","description":"Dress","colour":"Red","qty":500,"buyer_rate":900,"factory_rate":600,"factory_id":"20000000-0000-0000-0000-000000000001"},
    {"style":"AV-151","description":"Top","qty":200,"buyer_rate":500,"factory_rate":300,"factory_id":"20000000-0000-0000-0000-000000000001"}]') as o \gset
reset role;
select id as l from public.order_lines where order_id = :'o' and style = 'AV-150' \gset
select id as l2 from public.order_lines where order_id = :'o' and style = 'AV-151' \gset
update public.order_lines set sizes = '{"S":125,"M":250,"L":125}' where id = :'l';

-- Released PO with a plan: fabric done with a photo, cutting and packed ahead.
select pg_temp.as_user(null);
insert into public.factory_pos (company_id, order_id, factory_id, released_at)
select company_id, :'o', '20000000-0000-0000-0000-000000000001', now() - interval '10 days' from public.orders where id = :'o';
insert into public.line_stages (company_id, order_id, line_id, stage, planned_on, done_on, factory_on)
select l.company_id, l.order_id, l.id, v.stage, v.planned_on, v.done_on, v.planned_on - 1 from public.order_lines l,
  (values ('fabric', current_date - 5, current_date - 4), ('cutting', current_date + 5, null::date), ('packed', current_date + 30, null::date)) v (stage, planned_on, done_on)
where l.id = :'l'
on conflict (line_id, stage) do update set planned_on = excluded.planned_on, done_on = excluded.done_on, factory_on = excluded.factory_on;
insert into public.step_proofs (company_id, order_id, line_id, stage, done_on, photos, created_at)
select company_id, order_id, id, 'fabric', current_date - 4, array[company_id || '/' || order_id || '/styles/' || id || '/a.jpg'], now() - interval '4 days'
from public.order_lines where id = :'l';

-- ================================================================ who may, and what a split must add up to
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
select pg_temp.expect_error(format($$select public.split_line('%s', '[{"qty":250},{"qty":250}]')$$, :'l'), 'Only the orders team splits%');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error(format($$select public.split_line('%s', '[{"qty":500}]')$$, :'l'), 'Split into at least two lots.');
select pg_temp.expect_error(format($$select public.split_line('%s', '[{"qty":250},{"qty":200}]')$$, :'l'), 'The lots add up to 450 but AV-150 is 500%');
select pg_temp.expect_error(format($$select public.split_line('%s', '[{"qty":500},{"qty":0}]')$$, :'l'), 'Give every lot its pieces%');
select pg_temp.expect_error(format($$select public.split_line('%s', '[{"qty":250,"sizes":{"S":125,"M":125}},{"qty":250,"sizes":{"M":125,"L":120}}]')$$, :'l'),
  'Each lot''s sizes must add up%');

-- ================================================================ 500 pcs into 250 + 250, the second lot 20 days later
select edit_no as e0 from public.orders where id = :'o' \gset
select (public.split_line(:'l', jsonb_build_array(
  jsonb_build_object('qty', 250, 'ship_date', '', 'sizes', '{"S":63,"M":125,"L":62}'::jsonb),
  jsonb_build_object('qty', 250, 'ship_date', (current_date + 60)::text, 'sizes', '{"S":62,"M":125,"L":63}'::jsonb))))[1] as b \gset
reset role;
select pg_temp.expect((select style = 'AV-150 Lot 1' and qty = 250 and lot_no = 1 and lot_base = 'AV-150' and lot_group = id and ship_date is null
  and sizes = '{"S":63,"M":125,"L":62}' from public.order_lines where id = :'l'), 'the first lot is not the style itself with 250 pcs');
select pg_temp.expect((select style = 'AV-150 Lot 2' and qty = 250 and lot_no = 2 and lot_base = 'AV-150' and lot_group = :'l' and colour = 'Red'
  and ship_date = current_date + 60 and buyer_rate = 900 and factory_rate = 600 and factory_id = '20000000-0000-0000-0000-000000000001'
  and removed_at is null from public.order_lines where id = :'b'), 'the second lot did not take the rates, factory, colour and its own ship date');
select pg_temp.expect((select sum(qty) = 700 from public.order_lines where order_id = :'o' and removed_at is null), 'the order''s pieces changed');
select pg_temp.expect((select position from public.order_lines where id = :'b') < (select position from public.order_lines where id = :'l2'), 'the lots do not sit together');
select pg_temp.expect((select edit_no > :e0 from public.orders where id = :'o'), 'an order form opened before the split would still save');
-- The plan came across: the done step with its photo, open targets 20 days later, the first lot untouched.
select pg_temp.expect((select planned_on = current_date - 5 and done_on = current_date - 4 from public.line_stages where line_id = :'b' and stage = 'fabric'), 'the done step did not come across');
select pg_temp.expect((select count(*) = 1 from public.step_proofs where line_id = :'b' and stage = 'fabric'), 'the done step''s photo did not come across');
select pg_temp.expect((select planned_on = current_date + 25 and factory_on = current_date + 24 from public.line_stages where line_id = :'b' and stage = 'cutting'), 'the later lot''s cutting did not move 20 days');
select pg_temp.expect((select planned_on = current_date + 50 from public.line_stages where line_id = :'b' and stage = 'packed'), 'the later lot''s packed did not move 20 days');
select pg_temp.expect((select planned_on = current_date + 5 from public.line_stages where line_id = :'l' and stage = 'cutting'), 'the first lot''s plan moved');
select pg_temp.expect(coalesce(current_setting('sourcingo.lot_split', true), '') = '' and coalesce(current_setting('sourcingo.ship_move', true), '') = '', 'a flag stayed on');
-- The factory PO lists both lots; the total is the same.
select pg_temp.expect((select jsonb_array_length(d -> 'lines') = 3 and (d -> 'lines' -> 1 ->> 'lot_no') = '2' and (d -> 'lines' -> 1 ->> 'ship_date') = (current_date + 60)::text
  from (select public.factory_po_doc(accept_token) d from public.factory_pos where order_id = :'o') x), 'the factory PO does not list the lots');
-- Each lot ships on its own count.
select pg_temp.expect((select count(*) = 3 and sum(ordered) = 700 from public.ship_progress(array[:'o'::uuid])), 'ship progress does not count each lot');

-- A lot splits again: Lot 2 into 150 + 100 gives Lot 2 and Lot 3.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select (public.split_line(:'b', '[{"qty":150,"ship_date":""},{"qty":100,"ship_date":""}]'))[1] as c \gset
reset role;
select pg_temp.expect((select style = 'AV-150 Lot 3' and qty = 100 and lot_group = :'l' and sizes is null from public.order_lines where id = :'c'), 'a lot did not split again into Lot 3');
select pg_temp.expect((select style = 'AV-150 Lot 2' and qty = 150 and ship_date is null from public.order_lines where id = :'b'), 'Lot 2 did not keep its name');

-- The same style typed into a new order is still found by its own name.
set role authenticated;
select pg_temp.expect((select jsonb_array_length(public.order_entry_warnings(:'fl', '108', array['av-150']) -> 'same_style') = 1), 'a split style is not found by its name');

-- ================================================================ joining back
-- Work on a later lot keeps the lots.
reset role;
select pg_temp.as_user(null);
insert into public.floor_updates (company_id, order_id, line_id, factory_id, stage, status, note, photos)
select company_id, order_id, id, factory_id, 'cutting', 'on_track', 'Cutting started', array['x.jpg'] from public.order_lines where id = :'c';
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error(format($$select public.join_lots('%s')$$, :'l'), 'AV-150 Lot 3 already has work recorded on it%');
reset role;
update public.floor_updates set line_id = :'l' where line_id = :'c';
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
select pg_temp.expect_error(format($$select public.join_lots('%s')$$, :'l'), 'Only the orders team joins lots.');
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error(format($$select public.join_lots('%s')$$, :'l2'), 'AV-151 is not split into lots.');
select public.join_lots(:'c') as k \gset
reset role;
select pg_temp.expect(:'k' = :'l', 'the first lot was not the one kept');
select pg_temp.expect((select style = 'AV-150' and qty = 500 and lot_group is null and lot_no is null and lot_base is null from public.order_lines where id = :'l'), 'the style did not come back as 500 pcs');
select pg_temp.expect((select count(*) = 2 from public.order_lines where id in (:'b', :'c') and removed_at is not null), 'the later lots were not set aside');
select pg_temp.expect((select count(*) = 2 and sum(qty) = 700 from public.order_lines where order_id = :'o' and removed_at is null), 'the order is not back to two styles and 700 pcs');

-- ================================================================ what stops a split
-- Pieces on a dispatch stay with the first lot; a style past Final QC ships in parts instead.
select pg_temp.as_user(null);
insert into public.qc_checks (company_id, order_id, line_id, kind, checked_on, result, pieces_checked)
select company_id, order_id, id, 'final', current_date, 'pass', 50 from public.order_lines where id = :'l2';
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b');
select pg_temp.expect_error(format($$select public.split_line('%s', '[{"qty":100},{"qty":100}]')$$, :'l2'), 'AV-151 has passed Final QC%');

-- Someone without Buyer details splits: the lots still carry the style's selling price.
reset role;
update public.members set perms = perms || '{"buyers": false}' where user_id = '00000000-0000-0000-0000-00000000000b';
set role authenticated;
select (public.split_line(:'l', '[{"qty":300},{"qty":200}]'))[1] as d \gset
reset role;
select pg_temp.expect((select buyer_rate = 900 and qty = 200 and style = 'AV-150 Lot 2' from public.order_lines where id = :'d'), 'a lot lost the selling price');
select pg_temp.expect((select sizes is null from public.order_lines where id = :'l'), 'sizes that were not shared out should be cleared');
