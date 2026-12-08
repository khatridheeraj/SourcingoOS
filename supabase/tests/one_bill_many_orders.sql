-- One factory bill across several orders (0152). Every block either passes quietly or raises.
\set ON_ERROR_STOP 1
\set QUIET 1

create function pg_temp.expect_error(p_sql text, p_like text) returns void language plpgsql as $$
begin
  execute p_sql;
  raise exception 'expected an error like "%", but it passed: %', p_like, p_sql;
exception when others then
  if sqlerrm not like p_like then raise exception 'expected "%", got "%" from %', p_like, sqlerrm, p_sql; end if;
end $$;

insert into auth.users (id, email) values ('00000000-0000-0000-0000-00000000000a', 'owner@sourcingo.in');
insert into public.members (company_id, user_id, role) select id, '00000000-0000-0000-0000-00000000000a', 'owner' from public.companies;
update public.profiles set current_company_id = (select id from public.companies);
insert into public.factories (id, company_id, name, tally_ledger)
select '20000000-0000-0000-0000-000000000001', id, 'Kkora', 'KKORA FASHION LLP ( PURCHASE )' from public.companies;

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select public.save_buyer('{"code":"BYR-MT","real_name":"Meera"}') as mt \gset
select public.save_buyer('{"code":"BYR-AH","real_name":"Areeba"}') as ah \gset
select public.save_order(jsonb_build_object('buyer_id', :'mt', 'buyer_po', 'MT-1'),
  '[{"style":"MTP013PNK","qty":"100","buyer_rate":"480","factory_id":"20000000-0000-0000-0000-000000000001","factory_rate":"460"},
    {"style":"MTP013PUR","qty":"150","buyer_rate":"480","factory_id":"20000000-0000-0000-0000-000000000001","factory_rate":"460"},
    {"style":"MTP014","qty":"20","buyer_rate":"480","factory_id":"20000000-0000-0000-0000-000000000001","factory_rate":"460"}]'::jsonb) as o1 \gset
select public.save_order(jsonb_build_object('buyer_id', :'ah', 'buyer_po', 'AFH-1'),
  '[{"style":"AFHBA","qty":"61","buyer_rate":"555","factory_id":"20000000-0000-0000-0000-000000000001","factory_rate":"545"}]'::jsonb) as o2 \gset
select id as pnk from public.order_lines where style = 'MTP013PNK' \gset
select id as pur from public.order_lines where style = 'MTP013PUR' \gset
select id as m14 from public.order_lines where style = 'MTP014' \gset
select id as afh from public.order_lines where style = 'AFHBA' \gset
select order_no as o1_no from public.orders where id = :'o1' \gset

-- 1. The first order's share, before Accounts books the bill in Tally.
select public.record_purchase(jsonb_build_object('order_id', :'o1', 'factory_id', '20000000-0000-0000-0000-000000000001', 'bill_no', 'KK-26-27-130',
  'bill_date', '2026-12-05', 'lines', jsonb_build_array(jsonb_build_object('line_id', :'pnk', 'qty', 93, 'purchase_rate', 460, 'sale_rate', 480),
                                                        jsonb_build_object('line_id', :'pur', 'qty', 143, 'purchase_rate', 460, 'sale_rate', 480)))) as d1 \gset

-- Tally has the whole bill: ₹1,13,988 for the first order and ₹34,907 for the second.
reset role;
insert into public.tally_vouchers (company_id, guid, vtype, kind, number, reference, vdate, party, amount)
select id, 'g-130', 'Purchase', 'purchase', 'KK-26-27-130', 'KK-26-27-130', '2026-12-05', 'KKORA FASHION LLP ( PURCHASE )', -148895 from public.companies;
set role authenticated;
do $$ begin
  if (select purchase_tally || '|' || purchase_tally_amount from public.dispatches) <> 'g-130|148895.00' then raise exception 'bill not linked to Tally'; end if;
end $$;

-- 2. The second order's share of the same bill: slips are refused, the right share is taken.
select pg_temp.expect_error(format($$select public.record_purchase('{"order_id":"%s","factory_id":"20000000-0000-0000-0000-000000000001","bill_no":"KK-26-27-130","bill_date":"2026-12-06","lines":[{"line_id":"%s","qty":61,"purchase_rate":545}]}')$$, :'o2', :'afh'),
  'Bill KK-26-27-130 is dated 5 Dec 2026 on ' || :'o1_no' || '. Use the same bill date.');
select pg_temp.expect_error(format($$select public.record_purchase('{"order_id":"%s","factory_id":"20000000-0000-0000-0000-000000000001","bill_no":"KK-26-27-130","bill_date":"2026-12-05","lines":[{"line_id":"%s","qty":62,"purchase_rate":545}]}')$$, :'o2', :'afh'),
  'Bill KK-26-27-130 is ₹1,48,895 in Tally. ₹1,13,988 of it is already on ' || :'o1_no' || ', so ₹34,907 is left, but this comes to ₹35,480. Check the pieces and rates.');
select public.record_purchase(jsonb_build_object('order_id', :'o2', 'factory_id', '20000000-0000-0000-0000-000000000001', 'bill_no', 'kk-26-27-130 ',
  'bill_date', '2026-12-05', 'lines', jsonb_build_array(jsonb_build_object('line_id', :'afh', 'qty', 61, 'purchase_rate', 545, 'sale_rate', 555)))) as d2 \gset
do $$ begin
  if (select count(*) from public.dispatches where purchase_tally = 'g-130') <> 2 then raise exception 'second share not linked to the same Tally bill'; end if;
  if (select purchase_taxable + purchase_gst from public.dispatches where id = (select id from public.dispatches order by purchased_at desc, created_at desc limit 1)) <> 34907.25 then
    raise exception 'second share has the wrong value';
  end if;
end $$;

-- The same style twice on one bill is a slip.
select pg_temp.expect_error(format($$select public.record_purchase('{"order_id":"%s","factory_id":"20000000-0000-0000-0000-000000000001","bill_no":"KK-26-27-130","bill_date":"2026-12-05","lines":[{"line_id":"%s","qty":1,"purchase_rate":1}]}')$$, :'o1', :'pnk'),
  'Bill KK-26-27-130 already has MTP013PNK on it (%). Record each style once per bill.');
-- Nothing is left of the bill now.
select pg_temp.expect_error(format($$select public.record_purchase('{"order_id":"%s","factory_id":"20000000-0000-0000-0000-000000000001","bill_no":"KK-26-27-130","bill_date":"2026-12-05","lines":[{"line_id":"%s","qty":5,"purchase_rate":460}]}')$$, :'o1', :'m14'),
  'Bill KK-26-27-130 is ₹1,48,895 in Tally. ₹1,48,895 of it is already on %, so ₹0 is left, but this comes to ₹2,415. Check the pieces and rates.');

-- 3. The order page sees the bill as shared, and what is taken of it.
do $$
declare
  o2 uuid := (select order_id from public.order_lines where style = 'AFHBA');
  o1_no text := (select o.order_no from public.orders o join public.order_lines l on l.order_id = o.id where l.style = 'MTP013PNK');
  j jsonb := public.dispatch_tally_bills(o2);
begin
  if jsonb_array_length(j -> 'shares') <> 1 or j -> 'shares' -> 0 -> 'on' <> jsonb_build_array(o1_no) or (j -> 'shares' -> 0 ->> 'others')::numeric <> 113988 then
    raise exception 'shares wrong: %', j -> 'shares';
  end if;
  if (j -> 'purchases' -> 0 ->> 'amount')::numeric <> 148895 or round((j -> 'purchases' -> 0 ->> 'taken')::numeric) <> 148895 then
    raise exception 'purchases wrong: %', j -> 'purchases';
  end if;
end $$;

-- 4. A cancelled share frees its part of the bill again.
select public.cancel_dispatch(:'d2', 'Typed on the wrong order');
select public.record_purchase(jsonb_build_object('order_id', :'o2', 'factory_id', '20000000-0000-0000-0000-000000000001', 'bill_no', 'KK-26-27-130',
  'bill_date', '2026-12-05', 'lines', jsonb_build_array(jsonb_build_object('line_id', :'afh', 'qty', 61, 'purchase_rate', 545))));
