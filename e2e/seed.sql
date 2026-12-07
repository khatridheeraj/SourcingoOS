-- Made-up test data for the local app check (e2e/). Nothing here is real: every name ends in "Test"
-- or is plainly invented. Dates are relative to today, so the data never goes stale.
\set ON_ERROR_STOP 1
\set QUIET 1

create function pg_temp.as_user(p uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', p::text, false);
$$;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000a1', 'owner@test.local', '{"full_name":"Owner Test"}'),
  ('00000000-0000-0000-0000-0000000000a2', 'manager@test.local', '{"full_name":"Manager Test"}'),
  ('00000000-0000-0000-0000-0000000000a3', 'merch@test.local', '{"full_name":"Merch Test"}'),
  ('00000000-0000-0000-0000-0000000000a4', 'qc@test.local', '{"full_name":"Quality Test"}'),
  ('00000000-0000-0000-0000-0000000000a5', 'accounts@test.local', '{"full_name":"Accounts Test"}'),
  ('00000000-0000-0000-0000-0000000000a6', 'factory@test.local', '{"full_name":"Factory Test"}'),
  ('00000000-0000-0000-0000-0000000000a7', 'buyer@test.local', '{"full_name":"Buyer Test"}'),
  ('00000000-0000-0000-0000-0000000000a8', 'asst@test.local', '{"full_name":"Assistant Test"}');
update public.profiles p set full_name = u.raw_user_meta_data ->> 'full_name' from auth.users u where u.id = p.id;

insert into public.factories (id, company_id, name, city, contact_name, phone) select v.id::uuid, c.id, v.name, v.city, v.contact, v.phone from public.companies c,
  (values ('20000000-0000-0000-0000-000000000001', 'Kkora Test Fashions', 'Jaipur', 'Ramesh', '+919800000001'),
          ('20000000-0000-0000-0000-000000000002', 'Shree Test Exports', 'Jaipur', 'Sunil', '+919800000002'),
          ('20000000-0000-0000-0000-000000000003', 'Flavia Test Creation', 'Delhi', 'Anil', '+919800000003')) v (id, name, city, contact, phone);

insert into public.members (company_id, user_id, role, factory_id) select c.id, u.id::uuid, u.role, u.factory::uuid from public.companies c,
  (values ('00000000-0000-0000-0000-0000000000a1', 'owner', null), ('00000000-0000-0000-0000-0000000000a2', 'manager', null),
          ('00000000-0000-0000-0000-0000000000a3', 'merchandiser', null), ('00000000-0000-0000-0000-0000000000a4', 'quality', null),
          ('00000000-0000-0000-0000-0000000000a5', 'accounts', null),
          ('00000000-0000-0000-0000-0000000000a6', 'factory', '20000000-0000-0000-0000-000000000001')) u (id, role, factory);
-- The assistant merchandiser: a merchandiser with Buyer details switched off (0126).
insert into public.members (company_id, user_id, role, perms)
select c.id, '00000000-0000-0000-0000-0000000000a8', 'merchandiser', '{"buyers": false}' from public.companies c;
update public.profiles set current_company_id = (select id from public.companies);

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select public.save_buyer('{"code":"BYR-AH","real_name":"Areeba Test House","credit_days":45}') as ah \gset
select public.save_buyer('{"code":"BYR-MR","real_name":"Mira Test Retail","credit_days":30}') as mr \gset
select public.save_buyer('{"code":"BYR-NV","real_name":"Nova Test Brands","credit_days":60}') as nv \gset

-- Orders at every point of their life, so each screen has something to show.
-- 1. Just in: no factory, no plan.
select public.save_order(jsonb_build_object('buyer_id', :'ah', 'buyer_po', 'AH-2201', 'ship_date', (current_date + 55)::text),
  '[{"style":"AH-DRESS-01","qty":600,"buyer_rate":540},{"style":"AH-KURTA-02","qty":400,"buyer_rate":420}]') as o_new \gset
-- 2. Factory chosen, plan not set.
select public.save_order(jsonb_build_object('buyer_id', :'mr', 'buyer_po', 'MR-778', 'ship_date', (current_date + 40)::text),
  '[{"style":"MR-TOP-11","qty":1200,"buyer_rate":310,"factory_id":"20000000-0000-0000-0000-000000000001","factory_rate":205},{"style":"MR-SKIRT-12","qty":800,"buyer_rate":380,"factory_id":"20000000-0000-0000-0000-000000000001","factory_rate":250}]') as o_fac \gset
-- 3. In production, on plan.
select public.save_order(jsonb_build_object('buyer_id', :'nv', 'buyer_po', 'NV-5521', 'ship_date', (current_date + 25)::text),
  '[{"style":"NV-SHIRT-A","qty":900,"buyer_rate":450,"factory_id":"20000000-0000-0000-0000-000000000002","factory_rate":300},{"style":"NV-SHIRT-B","qty":900,"buyer_rate":450,"factory_id":"20000000-0000-0000-0000-000000000002","factory_rate":300},{"style":"NV-PANT-C","qty":500,"buyer_rate":520,"factory_id":"20000000-0000-0000-0000-000000000002","factory_rate":360}]') as o_prod \gset
-- 4. Behind: steps past their targets.
select public.save_order(jsonb_build_object('buyer_id', :'ah', 'buyer_po', 'AH-2150', 'ship_date', (current_date + 9)::text),
  '[{"style":"AH-TUNIC-07","qty":700,"buyer_rate":390,"factory_id":"20000000-0000-0000-0000-000000000001","factory_rate":260}]') as o_late \gset
-- 5. Packed, waiting for final QC.
select public.save_order(jsonb_build_object('buyer_id', :'mr', 'buyer_po', 'MR-760', 'ship_date', (current_date + 3)::text),
  '[{"style":"MR-DRESS-09","qty":500,"buyer_rate":610,"factory_id":"20000000-0000-0000-0000-000000000003","factory_rate":420}]') as o_qc \gset
-- 6. Past its ship date.
select public.save_order(jsonb_build_object('buyer_id', :'nv', 'buyer_po', 'NV-5400', 'ship_date', (current_date - 4)::text),
  '[{"style":"NV-JACKET-Z","qty":300,"buyer_rate":980,"factory_id":"20000000-0000-0000-0000-000000000003","factory_rate":700}]') as o_over \gset

-- Plans: every step gets a target spread back from the ship date; earlier steps are done.
reset role;
create function pg_temp.plan(p_order uuid, p_done int, p_slip int) returns void language plpgsql as $$
declare s text; i int := 0; ship date; n int := 15;
begin
  -- Loaded as data, as no one, so the PPM gate on cutting (0150) lets the done dates in.
  perform set_config('request.jwt.claim.sub', '', true);
  select ship_date into ship from public.orders where id = p_order;
  foreach s in array array['greige','fit_sample','fabric','printing','strike_off','pp_sample','size_set','cutting','stitching','inline','midline','finishing','packed','final_qc','ex_factory'] loop
    insert into public.line_stages (company_id, order_id, line_id, stage, planned_on, done_on)
    select l.company_id, l.order_id, l.id, s, ship - (n - i) * 4 - p_slip,
      case when i < p_done then ship - (n - i) * 4 - p_slip + 1 end
    from public.order_lines l where l.order_id = p_order;
    i := i + 1;
  end loop;
end $$;
insert into public.factory_pos (company_id, order_id, factory_id, released_at, po_no)
select o.company_id, o.id, l.factory_id, now() - interval '20 days', 'FPO-' || o.order_no
from public.orders o join (select distinct order_id, factory_id from public.order_lines where factory_id is not null) l on l.order_id = o.id
where o.id in (:'o_prod', :'o_late', :'o_qc', :'o_over');
select pg_temp.plan(:'o_prod', 8, 0);
select pg_temp.plan(:'o_late', 6, 20);
select pg_temp.plan(:'o_qc', 13, 0);
select pg_temp.plan(:'o_over', 12, 6);
update public.factory_pos set plan_requested_on = current_date - 1 where order_id = :'o_fac';
-- Factory POs sent by email: the factory login's still waits for acceptance, one other was accepted on its link.
update public.factory_pos set mailed_at = now() - interval '2 days' where factory_id = '20000000-0000-0000-0000-000000000001' and released_at is not null;
update public.factory_pos set mailed_at = now() - interval '9 days', accepted_at = now() - interval '8 days', accepted_via = 'link'
where order_id = :'o_prod' and factory_id = '20000000-0000-0000-0000-000000000002';

-- Leads.
insert into public.inquiries (company_id, inquiry_no, buyer_id, product, est_qty, status, next_follow_up)
select c.id, 'INQ-T1', :'ah', 'Summer linen co-ords, 3 styles', 1500, 'new', current_date - 1 from public.companies c;
insert into public.inquiries (company_id, inquiry_no, buyer_id, product, est_qty, quoted_price, status, next_follow_up)
select c.id, 'INQ-T2', :'nv', 'Denim jackets, 2 washes', 800, 720, 'quoted', current_date + 3 from public.companies c;

-- A buyer login for Areeba.
insert into public.members (company_id, user_id, role, buyer_id) select c.id, '00000000-0000-0000-0000-0000000000a7', 'buyer', :'ah' from public.companies c;

-- Costings Areeba asked for on its page (0092): one waiting for its sample, one with the sample in, one priced.
insert into public.inquiries (id, company_id, inquiry_no, buyer_id, product, est_qty, target_price, status, asked_on_page, source, notes)
select '30000000-0000-0000-0000-000000000001', c.id, 'INQ-T3', :'ah', 'Printed cotton co-ord set', 600, 450, 'new', true, 'other', 'Sizes S to XL, 2 colours.' from public.companies c;
insert into public.inquiries (id, company_id, inquiry_no, buyer_id, product, est_qty, status, asked_on_page, source, sample_in_on, sample_in_note)
select '30000000-0000-0000-0000-000000000002', c.id, 'INQ-T4', :'ah', 'Rayon kaftan with lace', 400, 'new', true, 'other', current_date - 1, '1 pc, size M' from public.companies c;
insert into public.inquiries (id, company_id, inquiry_no, buyer_id, product, est_qty, status, asked_on_page, source, sample_in_on)
select '30000000-0000-0000-0000-000000000003', c.id, 'INQ-T5', :'ah', 'Linen shirt dress', 800, 'new', true, 'other', current_date - 4 from public.companies c;
insert into public.inquiry_costings (company_id, inquiry_id, sheet, cost, price, qty, valid_till, note, created_by)
select c.id, '30000000-0000-0000-0000-000000000003',
  '{"fabrics":[{"name":"Linen","metres":2.6,"rate":210}],"costs":[{"name":"Trims and accessories","amount":28},{"name":"Stitching (CMT)","amount":140},{"name":"Packing","amount":12}],"margin":15}',
  726, 835, 800, current_date + 14, 'Ex-factory Jaipur, 45 days after PO.', '00000000-0000-0000-0000-0000000000a1' from public.companies c;
update public.inquiries set status = 'quoted', quoted_price = 835 where id = '30000000-0000-0000-0000-000000000003';

-- 7. Plan done and sent to the owner for approval.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select public.save_order(jsonb_build_object('buyer_id', :'nv', 'buyer_po', 'NV-5600', 'ship_date', (current_date + 50)::text),
  '[{"style":"NV-DRESS-Q","qty":650,"buyer_rate":560,"factory_id":"20000000-0000-0000-0000-000000000002","factory_rate":380}]') as o_appr \gset
reset role;
insert into public.line_stages (company_id, order_id, line_id, stage, planned_on, factory_on)
select l.company_id, l.order_id, l.id, s.stage, current_date + s.n::int * 2, current_date + s.n::int * 2
from public.order_lines l, unnest(array['greige','fit_sample','fabric','printing','strike_off','pp_sample','size_set','cutting','stitching','inline','midline','finishing','packed','final_qc','ex_factory']) with ordinality s (stage, n)
where l.order_id = :'o_appr';
insert into public.factory_pos (company_id, order_id, factory_id, lock_requested_at, lock_requested_by, buffer_days)
select company_id, :'o_appr', '20000000-0000-0000-0000-000000000002', now() - interval '3 hours', '00000000-0000-0000-0000-0000000000a3', 7
from public.orders where id = :'o_appr';

-- 8. Final QC failed first, with its defect list, then passed: ready to ship.
insert into public.qc_checks (company_id, order_id, line_id, kind, checked_on, result, pieces_checked, defects, notes, checked_by)
select l.company_id, l.order_id, l.id, 'final', current_date - 4, 'fail', 80, 14, 'Shade off on one roll; seams to redo', '00000000-0000-0000-0000-0000000000a4'
from public.order_lines l where l.order_id = :'o_over';
insert into public.qc_defects (company_id, check_id, position, defect, pieces, severity, created_by)
select q.company_id, q.id, v.pos, v.defect, v.pcs, v.sev, '00000000-0000-0000-0000-0000000000a4'
from public.qc_checks q, (values (1, 'Shade variation', 6, 'major'), (2, 'Open seam', 5, 'major'), (3, 'Loose threads', 3, 'minor')) v (pos, defect, pcs, sev)
where q.order_id = :'o_over' and q.result = 'fail';
update public.line_stages set done_on = planned_on where order_id = :'o_over' and stage in ('packed', 'final_qc');
insert into public.qc_checks (company_id, order_id, line_id, kind, checked_on, result, pieces_checked, checked_by)
select l.company_id, l.order_id, l.id, 'final', current_date - 1, 'pass', 80, '00000000-0000-0000-0000-0000000000a4'
from public.order_lines l where l.order_id = :'o_over';
-- The factory login's late order: Quality failed its Inline check with a note, then passed Mid-line.
insert into public.qc_checks (company_id, order_id, line_id, kind, checked_on, result, pieces_checked, defects, notes, checked_by)
select l.company_id, l.order_id, l.id, 'inline', current_date - 6, 'fail', 40, 6, 'Loose threads at the side seam and uneven hem on 6 pieces. Fix before Mid-line.', '00000000-0000-0000-0000-0000000000a4'::uuid
from public.order_lines l where l.order_id = :'o_late'
union all
select l.company_id, l.order_id, l.id, 'midline', current_date - 2, 'pass', 60, 1, null, '00000000-0000-0000-0000-0000000000a4'::uuid
from public.order_lines l where l.order_id = :'o_late';

-- 9. Buyer POs: one read and waiting past the 2-day flag with a point to check, one just in, one set aside.
insert into public.incoming_pos (company_id, source, email_id, email_from, email_subject, received_at, status, buyer_id, buyer_po, read)
select c.id, 'email', 'e2e-po-1', 'orders@areeba.test', 'PO AH-2240 summer dresses', now() - interval '3 days', 'to_check', :'ah', 'AH-2240',
  '{"buyer_name":"Areeba Test House","buyer_code":"BYR-AH","po_number":"AH-2240","po_date":null,"ship_date":null,"notes":null,
    "lines":[{"style":"AH-DRESS-07","description":"Tiered dress","colour":"Indigo","sizes":"S-XL","qty":480,"rate":555},
             {"style":"AH-TOP-08","description":"Smocked top","colour":"White","sizes":"S-XL","qty":320,"rate":310}],
    "doubts":["Ship date not printed on the PO"]}'::jsonb
from public.companies c;
insert into public.incoming_pos (company_id, source, email_id, email_from, email_subject, received_at, status, buyer_id, buyer_po, read)
select c.id, 'email', 'e2e-po-2', 'buying@mira.test', 'New order MR-118', now() - interval '2 hours', 'to_check', :'mr', 'MR-118',
  '{"buyer_name":"Mira Test Retail","buyer_code":"BYR-MR","po_number":"MR-118","po_date":null,"ship_date":null,"notes":null,
    "lines":[{"style":"MR-SHIRT-11","description":"Linen shirt","colour":"Sand","sizes":"M-XXL","qty":900,"rate":395}],"doubts":[]}'::jsonb
from public.companies c;
-- A PO whose number is already on an order but for another style (Flavia PO 101, 24 Oct 2026): not the same PO.
insert into public.incoming_pos (company_id, source, received_at, status, buyer_id, buyer_po, matched_order_id, files, read)
select o.company_id, 'upload', now() - interval '1 hour', 'to_check', o.buyer_id, 'NV-5600', o.id, '[]'::jsonb,
  '{"buyer_code":"BYR-NV","po_number":"NV-5600","po_date":null,"ship_date":null,"notes":null,
    "lines":[{"style":"NV-COAT-R","description":"Wool coat","colour":null,"sizes":null,"qty":500,"rate":485}],"doubts":[]}'::jsonb
from public.orders o where o.buyer_po = 'NV-5600';
insert into public.incoming_pos (company_id, source, email_id, email_from, email_subject, received_at, status)
select c.id, 'email', 'e2e-po-3', 'news@mira.test', 'Our autumn lookbook', now() - interval '1 day', 'not_po' from public.companies c;

-- 10. Goods with us: the late order shipped in part. Its first lot went 10 days ago and its GRN is late; its second
-- was bought 30 hours ago and is not invoiced yet (held over 24 hours).
insert into public.invoices (company_id, invoice_no, buyer_id, invoice_date, amount, due_date, order_id)
select company_id, 'INV-T-101', buyer_id, current_date - 11, 154350, current_date + 49, id from public.orders where id = :'o_over'
returning id as inv \gset
insert into public.dispatches (company_id, order_id, factory_id, purchase_bill_no, purchase_bill_date, purchase_taxable, purchase_gst,
  purchased_at, invoice_due_at, invoice_id, invoice_no, invoiced_at, eway_bill_no, eway_at, transporter, lr_no, lr_path, cartons, shipped_at, grn_due_on)
select company_id, id, '20000000-0000-0000-0000-000000000003', 'PB-T-101', current_date - 12, 105000, 5250,
  now() - interval '12 days', now() - interval '11 days', :'inv', 'INV-T-101', now() - interval '11 days', 'EWB-T-101', now() - interval '11 days',
  'Test Roadways', '55021', 'e2e/lr-55021.pdf', 12, now() - interval '10 days', current_date - 2
from public.orders where id = :'o_over';
insert into public.dispatches (company_id, order_id, factory_id, purchase_bill_no, purchase_bill_date, purchase_taxable, purchase_gst, purchased_at, invoice_due_at)
select company_id, id, '20000000-0000-0000-0000-000000000003', 'PB-T-102', current_date - 1, 105000, 5250, now() - interval '30 hours', now() - interval '6 hours'
from public.orders where id = :'o_over';
insert into public.dispatch_lines (dispatch_id, line_id, company_id, qty, purchase_rate, sale_rate)
select d.id, l.id, l.company_id, 150, 700, 980 from public.dispatches d join public.order_lines l on l.order_id = d.order_id where d.order_id = :'o_over';

-- 11. Payments: an older invoice to Mira is past due and its cheque, dated two days ago, is still in hand (to deposit);
-- Nova has given a post-dated cheque for part of the late order's invoice.
insert into public.invoices (company_id, invoice_no, buyer_id, invoice_date, amount, due_date)
select c.id, 'INV-T-090', :'mr', current_date - 40, 98000, current_date - 10 from public.companies c
returning id as inv90 \gset
insert into public.cheques (company_id, buyer_id, cheque_no, bank, cheque_date, amount, status, received_on)
select c.id, :'mr', '004512', 'HDFC Bank', current_date - 2, 98000, 'in_hand', current_date - 3 from public.companies c
returning id as chq1 \gset
insert into public.cheque_allocations (company_id, cheque_id, invoice_id, amount)
select c.id, :'chq1', :'inv90', 98000 from public.companies c;
insert into public.cheques (company_id, buyer_id, cheque_no, bank, cheque_date, amount, status, received_on)
select company_id, buyer_id, '118230', 'ICICI Bank', current_date + 20, 80000, 'in_hand', current_date - 1 from public.invoices where id = :'inv'
returning id as chq2 \gset
insert into public.cheque_allocations (company_id, cheque_id, invoice_id, amount)
select company_id, :'chq2', id, 80000 from public.invoices where id = :'inv';
-- Areeba (the buyer login) has one invoice past due and part paid, one not due yet, and one paid in full.
insert into public.invoices (company_id, invoice_no, buyer_id, invoice_date, amount, due_date)
select c.id, v.no, :'ah', current_date - v.ago, v.amount, current_date - v.ago + 30 from public.companies c,
  (values ('INV-T-075', 50, 120000), ('INV-T-110', 5, 86400), ('INV-T-060', 70, 64000)) v (no, ago, amount);
insert into public.cheques (company_id, buyer_id, cheque_no, bank, cheque_date, amount, status, received_on)
select c.id, :'ah', v.no, 'HDFC Bank', current_date - v.ago, v.amount, 'in_hand', current_date - v.ago
from public.companies c, (values ('220101', 45, 64000), ('220188', 12, 50000)) v (no, ago, amount);
update public.cheques set status = 'deposited', deposited_on = cheque_date where cheque_no in ('220101', '220188');
update public.cheques set status = 'cleared', cleared_on = cheque_date + 2 where cheque_no in ('220101', '220188');
insert into public.cheque_allocations (company_id, cheque_id, invoice_id, amount)
select q.company_id, q.id, i.id, q.amount from public.cheques q join public.invoices i on i.company_id = q.company_id
  and i.invoice_no = case q.cheque_no when '220101' then 'INV-T-060' else 'INV-T-075' end
where q.cheque_no in ('220101', '220188');

-- 12. Bills to pay, as read from Tally: Flavia has an old bill part paid and now overdue, and a newer one not due yet
-- (together they match its ledger balance); Jaipur Test Trims, a micro enterprise and not a factory, is past 45 days.
update public.factories set tally_ledger = 'Flavia Test Creation' where id = '20000000-0000-0000-0000-000000000003';
insert into public.tally_ledgers (company_id, name, parent, balance)
select c.id, v.name, 'Sundry Creditors', v.balance from public.companies c,
  (values ('Flavia Test Creation', -210000), ('Jaipur Test Trims', -18500)) v (name, balance);
insert into public.tally_vouchers (company_id, guid, vtype, kind, number, vdate, party, amount, bills)
select c.id, v.guid, v.vtype, v.kind, v.number, current_date - v.ago, v.party, v.amount, v.bills::jsonb from public.companies c,
  (values ('e2e-pur-1', 'Purchase', 'purchase', 'PB-T-090', 75, 'Flavia Test Creation', 120000, '[{"name":"PB-T-090","amount":120000}]'),
          ('e2e-pur-2', 'Purchase', 'purchase', 'PB-T-101', 12, 'Flavia Test Creation', 110250, '[{"name":"PB-T-101","amount":110250}]'),
          ('e2e-pay-1', 'Payment', 'payment', '41', 5, 'Flavia Test Creation', 20250, '[{"name":"PB-T-090","amount":20250}]'),
          ('e2e-pur-3', 'Purchase', 'purchase', 'JTT-44', 50, 'Jaipur Test Trims', 18500, '[{"name":"JTT-44","amount":18500}]')) v (guid, vtype, kind, number, ago, party, amount, bills);
insert into public.supplier_terms (company_id, ledger, msme) select c.id, 'Jaipur Test Trims', 'micro' from public.companies c;
-- A factory claim raised against Flavia's newer bill, not booked in Tally yet: Bills to pay keeps it back.
insert into public.factory_claims (company_id, claim_no, ledger, bill, claim_date, reason, pieces, amount, note, created_by)
select c.id, 'CL-0001', 'Flavia Test Creation', 'PB-T-101', current_date - 2, 'short', 40, 9800, '40 pcs short against the challan', '00000000-0000-0000-0000-0000000000a5'
from public.companies c;

-- 13. A fabric order, like a mill order for cambric: both styles typed in as Fabric, so they skip the garment steps.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select public.save_order(jsonb_build_object('buyer_id', :'mr', 'buyer_po', 'MR-FAB-31', 'ship_date', (current_date + 24)::text),
  '[{"style":"Cotton Cambric Test","description":"Fabric","qty":1500,"buyer_rate":78,"factory_id":"20000000-0000-0000-0000-000000000002","factory_rate":70},{"style":"Printed Cambric Test","description":"Fabric","qty":2500,"buyer_rate":74,"factory_id":"20000000-0000-0000-0000-000000000002","factory_rate":66}]') as o_fab \gset
reset role;

-- 14. Slipped in production: past its ship date, still being made, no new date agreed yet.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select public.save_order(jsonb_build_object('buyer_id', :'ah', 'buyer_po', 'AH-2090', 'ship_date', (current_date - 6)::text),
  '[{"style":"AH-SHIRT-04","qty":450,"buyer_rate":360,"factory_id":"20000000-0000-0000-0000-000000000002","factory_rate":240}]') as o_slip \gset
reset role;
insert into public.factory_pos (company_id, order_id, factory_id, released_at, po_no)
select o.company_id, o.id, '20000000-0000-0000-0000-000000000002', now() - interval '40 days', 'FPO-' || o.order_no from public.orders o where o.id = :'o_slip';
select pg_temp.plan(:'o_slip', 9, 0);

-- Team notes (0080): the owner asks the merchandiser and Quality about the slipping order; Quality has answered.
insert into public.order_notes (company_id, order_id, body, mentions, done_by, created_by, created_at)
select o.company_id, o.id, v.body, v.mentions::uuid[], v.done::uuid[], v.by::uuid, now() - v.ago::interval from public.orders o,
  (values ('Buyer called about AH-SHIRT-04. @Merch can you get a firm date from Shree, and @Quality please check the stitching on your next visit.',
           '{00000000-0000-0000-0000-0000000000a3,00000000-0000-0000-0000-0000000000a4}', '{00000000-0000-0000-0000-0000000000a4}', '00000000-0000-0000-0000-0000000000a1', '5 hours'),
          ('Seen it today. Stitching is fine, about 200 pieces done. Collars still on the machine.', '{00000000-0000-0000-0000-0000000000a1}', '{}', '00000000-0000-0000-0000-0000000000a4', '2 hours'))
  v (body, mentions, done, by, ago)
where o.id = :'o_slip';

-- Most open orders are looked after by the merchandiser, a few by the manager (team board, hand over).
update public.orders set merchandiser_id = case when order_no in ('SO-0001', 'SO-0002') then '00000000-0000-0000-0000-0000000000a2'::uuid
  else '00000000-0000-0000-0000-0000000000a3'::uuid end where status = 'open' and merchandiser_id is null and order_no <> 'SO-0004';

-- 13. The buyer wrote on its page about the late order, the merchandiser answered, and a newer question still waits.
insert into public.buyer_messages (company_id, order_id, body, from_buyer, created_by, created_at, answered_at, answered_by)
select o.company_id, o.id, v.body, v.from_buyer, v.by::uuid, now() - v.ago::interval,
       case when v.answered then now() - interval '20 hours' end, case when v.answered then '00000000-0000-0000-0000-0000000000a3'::uuid end
from public.orders o, (values
  ('Is AH-TUNIC-07 still on for the ship date? Our store launch depends on it.', true, '00000000-0000-0000-0000-0000000000a7', '26 hours', true),
  ('The factory is a few days behind on stitching. We will confirm a new date by Friday.', false, '00000000-0000-0000-0000-0000000000a3', '20 hours', false),
  ('Thanks. Please also send the carton marking for approval before packing.', true, '00000000-0000-0000-0000-0000000000a7', '3 hours', false))
  v (body, from_buyer, by, ago, answered)
where o.id = :'o_late';

-- 14. The buyer sent two POs from its page: one is already order AH-2201, the newer one waits in Buyer POs to be checked.
insert into public.incoming_pos (id, company_id, source, received_at, files, status, buyer_id, buyer_po, order_id, email_from, email_subject, email_body,
                                 read, read_at, created_by)
select v.id::uuid, c.id, 'upload', now() - v.ago::interval,
       jsonb_build_array(jsonb_build_object('path', c.id || '/' || v.id || '/a.pdf', 'name', v.file, 'type', 'application/pdf', 'size', 48000)),
       v.status, :'ah', v.po, case when v.status = 'added' then :'o_new'::uuid end, 'Areeba Test House (their page)',
       'PO ' || v.po || ' sent from the buyer page', v.note,
       case when v.status = 'to_check' then '{"po_number":"AH-2302","lines":[{"style":"AH-SKIRT-09","qty":500,"rate":350}],"doubts":[]}'::jsonb end,
       now() - v.ago::interval + interval '2 minutes', '00000000-0000-0000-0000-0000000000a7'
from public.companies c, (values
  ('30000000-0000-0000-0000-0000000000b1', '9 days', 'added', 'AH-2201', 'AH-2201.pdf', null),
  ('30000000-0000-0000-0000-0000000000b2', '5 hours', 'to_check', 'AH-2302', 'AH-2302 summer.pdf', 'Delivery needed by 15 Jan, please.'))
  v (id, ago, status, po, file, note);
insert into public.buyer_po_uploads (incoming_id, company_id, buyer_id, buyer_po, note, created_by, created_at)
select i.id, i.company_id, i.buyer_id, i.buyer_po, i.email_body, i.created_by, i.received_at
from public.incoming_pos i where i.id in ('30000000-0000-0000-0000-0000000000b1', '30000000-0000-0000-0000-0000000000b2');

-- 15. The factory's own piece counts on the late order's style: yesterday and today.
insert into public.factory_counts (company_id, order_id, line_id, factory_id, counted_on, cut, stitched, packed, created_by)
select l.company_id, l.order_id, l.id, l.factory_id, current_date - v.ago, v.cut, v.stitched, v.packed,
       (select user_id from public.members where factory_id = l.factory_id and role = 'factory' limit 1)
from public.order_lines l, (values (1, 640, 380, 0), (0, 700, 455, 60)) v (ago, cut, stitched, packed)
where l.order_id = :'o_late'
  and exists (select 1 from public.members where factory_id = l.factory_id and role = 'factory');

-- 16. The factory asks for a new date on the late order's style: Cutting is waiting for an answer; Finishing was agreed.
insert into public.factory_date_asks (company_id, order_id, line_id, factory_id, stage, old_on, new_on, reason, created_by, created_at,
                                      agreed, answer, answered_by, answered_at)
select l.company_id, l.order_id, l.id, l.factory_id, v.stage, current_date + v.old_in, current_date + v.new_in, v.reason,
       (select user_id from public.members where factory_id = l.factory_id and role = 'factory' limit 1), now() - interval '3 hours',
       v.agreed, v.answer, case when v.agreed is not null then (select coalesce(o.merchandiser_id, (select user_id from public.members m where m.company_id = o.company_id and m.role = 'owner' limit 1)) from public.orders o where o.id = l.order_id) end, case when v.agreed is not null then now() - interval '1 hour' end
from public.order_lines l, (values ('cutting', 2, 6, 'Fabric reached us 4 days late from the mill.', null::boolean, null),
                                   ('finishing', 12, 14, 'Washing unit closed two days for Diwali.', true, 'Fine, keep packing on time.')) v (stage, old_in, new_in, reason, agreed, answer)
where l.order_id = :'o_late'
  and exists (select 1 from public.members where factory_id = l.factory_id and role = 'factory');

-- 17. The factory says the late order's goods are ready, with two photos; nobody has marked it seen yet.
insert into public.factory_ready (company_id, order_id, factory_id, ready_on, lines, cartons, note, photos, created_by, created_at)
select l.company_id, l.order_id, l.factory_id, current_date + 2, jsonb_build_array(jsonb_build_object('line_id', l.id, 'pieces', 680)), 28,
       '5-ply cartons, about 14 kg each. 20 pieces still in finishing.',
       array[l.company_id || '/' || l.order_id || '/factory/' || l.id || '/ready-1.jpg', l.company_id || '/' || l.order_id || '/factory/' || l.id || '/ready-2.jpg'],
       (select user_id from public.members where factory_id = l.factory_id and role = 'factory' limit 1), now() - interval '2 hours'
from public.order_lines l
where l.order_id = :'o_late'
  and exists (select 1 from public.members where factory_id = l.factory_id and role = 'factory')
limit 1;

-- 18. Shop orders: the just-in order's two styles are open to factories. The dress's quotes closed yesterday with two
-- quotes in (a job on Home); the kurta is still open, so the factory login can quote on it.
reset role;
insert into public.market_listings (id, company_id, order_id, line_id, target_rate, ready_by, closes_on, note, opened_by, opened_at)
select v.id::uuid, l.company_id, l.order_id, l.id, v.target, current_date + 48, current_date + v.closes, v.note, '00000000-0000-0000-0000-0000000000a1', now() - interval '3 days'
from public.order_lines l,
     (values ('AH-DRESS-01', '30000000-0000-0000-0000-000000000001', 380::numeric, -1, 'Stitch as the approved fit sample. Trims supplied by Sourcingo.'),
             ('AH-KURTA-02', '30000000-0000-0000-0000-000000000002', null::numeric, 3, null)) v (style, id, target, closes, note)
where l.order_id = :'o_new' and l.style = v.style;
insert into public.market_quotes (company_id, listing_id, factory_id, rate, ready_on, note, created_by, created_at, updated_at)
select m.company_id, m.id, v.factory::uuid, v.rate, current_date + v.ready, v.note, '00000000-0000-0000-0000-0000000000a6', now() - v.ago::interval, now() - v.ago::interval
from public.market_listings m,
     (values ('20000000-0000-0000-0000-000000000002', 372::numeric, 45, 'Own stitching unit, 60 machines. Can start cutting in 5 days.', '2 days'),
             ('20000000-0000-0000-0000-000000000003', 355::numeric, 52, null, '1 day')) v (factory, rate, ready, note, ago)
where m.id = '30000000-0000-0000-0000-000000000001';

-- 19. Factory audits (0146). Kkora (the factory login's own) was audited three weeks ago and the owner approved it, with
-- corrective actions, one done. Shree was audited yesterday by the merchandiser and waits on the owner under Your approvals:
-- one point answered No, and its packing photo was taken about 550 m from the gate, so it is flagged.
set role authenticated;
create function pg_temp.audit_checklist(p_no text) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('key', key, 'answer', case when key = p_no then 'no' else 'yes' end,
                                      'remark', case when key = p_no then 'No record kept; the supervisor counts by memory.' end))
  from public.factory_audit_points()
$$;
create function pg_temp.audit_photos(p_factory uuid, p_audit uuid, p_far boolean, p_at timestamptz) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('shot', s, 'path', (select id from public.companies) || '/factory-audits/' || p_factory || '/' || p_audit || '/' || s || '.jpg',
                                      'lat', 26.9124 + case when p_far and s = 'packing' then 0.005 else 0.0001 * i end, 'lng', 75.7873, 'accuracy', 8 + i,
                                      'taken_at', p_at + make_interval(mins => i::int * 6)))
  from unnest(array['gate', 'store', 'cutting', 'stitching', 'finishing', 'packing', 'licences']) with ordinality u (s, i)
$$;
create function pg_temp.audit_body(p_on date, p_no text, p_rec text, p_note text) returns jsonb language sql as $$
  select jsonb_build_object('audit_on', p_on, 'kind', 'new', 'counted_pieces_month', '22000',
    'profile', jsonb_build_object('category', 'wovens', 'holiday', 'sun', 'moq', '300', 'floor_area', '6500', 'sampling_days', '7', 'production_days', '35',
      'tables', '{"cutting":{"qty":"2","length":"30","width":"6"},"checking":{"qty":"3","length":"8","width":"4"},"packing":{"qty":"1","length":"10","width":"4"}}'::jsonb,
      'machines', '{"single_needle":"42","overlock":"8","flatlock":"3","kaaj":"2","button":"2","steam_press":"5"}'::jsonb,
      'crew', '{"tailors":{"own":"34","contract":"12"},"cutting_masters":{"own":"2"},"checkers":{"own":"5"},"helpers":{"own":"8","contract":"4"},"supervisors":{"own":"2"}}'::jsonb,
      'brands', 'Kaftanize, local labels', 'garments', 'Kurtas, co-ord sets, kaftans', 'fabrics', 'Cotton, rayon, linen',
      'inhouse', 'Cutting, stitching, finishing, packing', 'outsourced', 'Printing, embroidery', 'payment_terms', '60 days'),
    'checklist', pg_temp.audit_checklist(p_no), 'strengths', 'Own cutting room, steady team of tailors, clean finishing area.',
    'recommendation', p_rec, 'recommend_note', p_note)
$$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
select public.save_factory_audit('41000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
  pg_temp.audit_body(current_date - 21, 'needle_record', 'approved', null),
  pg_temp.audit_photos('20000000-0000-0000-0000-000000000001', '41000000-0000-0000-0000-000000000001', false, (current_date - 21) + time '11:00' - interval '5 hours 30 minutes'),
  jsonb_build_array(jsonb_build_object('what', 'Keep a broken-needle record at every line', 'due_on', current_date - 7),
                    jsonb_build_object('what', 'Put a fire extinguisher refill date on each one', 'due_on', current_date + 10)));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
select public.save_factory_audit('41000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002',
  pg_temp.audit_body(current_date - 1, 'shrinkage', 'conditional', null),
  pg_temp.audit_photos('20000000-0000-0000-0000-000000000002', '41000000-0000-0000-0000-000000000002', true, (current_date - 1) + time '10:30' - interval '5 hours 30 minutes'),
  jsonb_build_array(jsonb_build_object('what', 'Check shrinkage and relax fabric before cutting', 'due_on', current_date + 14)));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select public.decide_factory_audit('41000000-0000-0000-0000-000000000001', 'approved', null, null);
select public.tick_audit_action(id, true) from public.factory_audit_actions where audit_id = '41000000-0000-0000-0000-000000000001' and position = 1;
reset role;

-- Production lots: the top is made in two lots, the second shipping three weeks later, so every screen is
-- crawled with lots on it.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
select public.split_line(l.id, jsonb_build_array(jsonb_build_object('qty', 700, 'ship_date', ''),
                                                  jsonb_build_object('qty', 500, 'ship_date', (current_date + 60)::text)))
from public.order_lines l where l.style = 'MR-TOP-11';
reset role;

-- PPM before cutting (0150): the late tunic's PPM is held and waits on two actions (one the factory's, ticked on its
-- page); the plain pants have their PP sample approved and their PPM still to hold.
update public.line_stages set done_on = null where stage = 'cutting' and line_id = (select id from public.order_lines where style = 'NV-PANT-C');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
select public.reserve_ppm_ref() as ppm_ref \gset
select public.record_ppm(jsonb_build_object('id', '42000000-0000-0000-0000-000000000001', 'order_id', :'o_late',
  'factory_id', '20000000-0000-0000-0000-000000000001', 'ref_no', :'ppm_ref', 'held_on', (current_date - 1)::text, 'place', 'factory',
  'our_people', 'Merch, Quality', 'factory_people', 'Production manager, cutting master', 'outcome', 'hold',
  'notes', 'Shade band signed by both sides. Bulk fabric shrinkage 3% lengthwise: pattern to be graded for it.',
  'lines', jsonb_build_array((select id from public.order_lines where style = 'AH-TUNIC-07')),
  'points', (select jsonb_agg(jsonb_build_object('key', k, 'label', lbl, 'status', st, 'note', nt) order by n)
             from (values (1, 'pp_comments', 'PP sample comments closed', 'ok', 'Neck depth -1 cm, all others approved'),
                          (2, 'tech_pack', 'Tech pack and measurements', 'ok', ''),
                          (3, 'fabric', 'Bulk fabric', 'action', 'Shrinkage 3% lengthwise: grade the pattern for it'),
                          (4, 'trims', 'Trims and accessories', 'action', 'Buttons to be dyed to the shade band'),
                          (5, 'compliance', 'Buyer compliance', 'na', '')) v (n, k, lbl, st, nt)),
  'actions', jsonb_build_array(
    jsonb_build_object('point', 'fabric', 'what', 'Grade the pattern for 3% shrinkage', 'who', 'factory', 'due_on', (current_date + 1)::text),
    jsonb_build_object('point', 'trims', 'what', 'Approve the dyed buttons against the shade band', 'who', 'sourcingo', 'due_on', (current_date + 2)::text)),
  'photos', '[]'::jsonb, 'pdf_path', ''));
reset role;
