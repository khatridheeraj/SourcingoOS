-- One factory bill can cover goods on several of our orders.
-- Dheeraj (8 Dec 2026): Kkora Fashions' bill KK-26-27-130 (₹1,48,895 in Tally) is for MTP013PNK and MTP013PUR on
-- SO-0004 and for AFHBA on another PO. The second purchase was refused with "Bill KK-26-27-130 of this factory is
-- already on a dispatch". A factory bills what it sends on one day, whatever our order numbers are, so the same bill
-- may now be recorded on several dispatches. Each dispatch keeps its own share of the bill (its styles, pieces and
-- rates), so the order's loss check, its invoice and "no shipping without a bill and an invoice" work as before.
-- What is still refused, because it is a slip and never a second order:
--   * the same style twice on one bill;
--   * a different bill date for the same bill;
--   * more than the bill: once the bill is in Tally, all its shares together can't come to more than its Tally total.
-- The bill itself is still one bill: Bills to pay and the payment calendar read it from Tally once, so it is never
-- owed or paid twice. Tally stays read-only.

-- The one-dispatch-per-bill rule goes; a plain index keeps the look-ups quick.
drop index if exists public.dispatches_bill_key;
create index if not exists dispatches_bill_idx on public.dispatches (company_id, factory_id, lower(btrim(purchase_bill_no))) where cancelled_at is null;

-- The factory's bill in Tally: its purchase voucher for this bill number, dated near the bill.
create or replace function public.tally_bill_total(p_company uuid, p_factory uuid, p_bill text, p_date date) returns numeric
language sql stable security definer set search_path = '' as $$
  select abs(v.amount)
  from public.factories f
  join public.tally_vouchers v on v.company_id = p_company and v.kind = 'purchase' and v.gone_at is null
    and v.party = f.tally_ledger and lower(public.tally_bill_no(v)) = lower(btrim(p_bill))
    and v.vdate between p_date - 60 and p_date + 60
  where f.id = p_factory and f.company_id = p_company
  order by v.vdate desc limit 1
$$;
revoke execute on function public.tally_bill_total(uuid, uuid, text, date) from public, anon, authenticated;

-- 1. Purchase. GST is worked out from the styles' values; any GST sent in is ignored.
create or replace function public.record_purchase(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid;
  v_order uuid := (p ->> 'order_id')::uuid;
  v_factory uuid := (p ->> 'factory_id')::uuid;
  v_bill text := btrim(coalesce(p ->> 'bill_no', ''));
  v_id uuid;
  v_taxable numeric;
  v_gst numeric;
  v_dup text;
  v_other_date date;
  v_other_order text;
  v_tally numeric;
  v_taken numeric;
  v_on text;
begin
  select company_id into v_company from public.orders where id = v_order and status = 'open';
  if v_company is null or not public.can_edit_orders(v_company) then
    raise exception 'Only the orders team can record a purchase on an open order.';
  end if;
  if v_bill = '' then raise exception 'Enter the factory''s bill number.'; end if;
  if nullif(p ->> 'bill_date', '') is null then raise exception 'Enter the bill date.'; end if;
  if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') = 0 then
    raise exception 'Enter the pieces bought for at least one style.';
  end if;
  if exists (select 1 from jsonb_array_elements(p -> 'lines') r
             where not exists (select 1 from public.order_lines l where l.id = (r ->> 'line_id')::uuid and l.order_id = v_order
                               and l.factory_id = v_factory and l.removed_at is null)) then
    raise exception 'Every style must be on this order and made by this factory.';
  end if;
  if exists (select 1 from jsonb_array_elements(p -> 'lines') r
             where coalesce((r ->> 'qty')::integer, 0) <= 0 or nullif(r ->> 'purchase_rate', '') is null) then
    raise exception 'Every style needs its pieces and purchase rate.';
  end if;

  -- Two people saving shares of the same bill at once wait for each other, so the checks below see both.
  perform pg_advisory_xact_lock(hashtextextended(v_company::text || '|' || v_factory::text || '|' || lower(v_bill), 0));

  -- The same style twice on one bill is a slip.
  select l.style, o.order_no into v_dup, v_other_order
  from public.dispatches d
  join public.dispatch_lines dl on dl.dispatch_id = d.id
  join public.order_lines l on l.id = dl.line_id
  join public.orders o on o.id = d.order_id
  where d.company_id = v_company and d.factory_id = v_factory and d.cancelled_at is null
    and lower(btrim(d.purchase_bill_no)) = lower(v_bill)
    and dl.line_id in (select (r ->> 'line_id')::uuid from jsonb_array_elements(p -> 'lines') r)
  limit 1;
  if v_dup is not null then
    raise exception 'Bill % already has % on it (%). Record each style once per bill.', v_bill, v_dup, v_other_order;
  end if;

  -- One bill has one date.
  select d.purchase_bill_date, o.order_no into v_other_date, v_other_order
  from public.dispatches d join public.orders o on o.id = d.order_id
  where d.company_id = v_company and d.factory_id = v_factory and d.cancelled_at is null
    and lower(btrim(d.purchase_bill_no)) = lower(v_bill) and d.purchase_bill_date <> (p ->> 'bill_date')::date
  limit 1;
  if v_other_date is not null then
    raise exception 'Bill % is dated % on %. Use the same bill date.', v_bill, to_char(v_other_date, 'FMDD Mon YYYY'), v_other_order;
  end if;

  select sum(x.value), sum(public.garment_gst(x.value, x.rate)) into v_taxable, v_gst
  from (select (r ->> 'qty')::integer * round((r ->> 'purchase_rate')::numeric, 2) as value, round((r ->> 'purchase_rate')::numeric, 2) as rate
        from jsonb_array_elements(p -> 'lines') r) x;
  v_taxable := round(v_taxable, 2);
  v_gst := round(v_gst, 2);

  -- All the shares of a bill together can't come to more than the bill in Tally.
  v_tally := public.tally_bill_total(v_company, v_factory, v_bill, (p ->> 'bill_date')::date);
  if v_tally is not null then
    select coalesce(sum(d.purchase_taxable + d.purchase_gst), 0), string_agg(distinct o.order_no, ', ')
    into v_taken, v_on
    from public.dispatches d join public.orders o on o.id = d.order_id
    where d.company_id = v_company and d.factory_id = v_factory and d.cancelled_at is null
      and lower(btrim(d.purchase_bill_no)) = lower(v_bill);
    if v_taken + v_taxable + v_gst > v_tally + 1 then
      if v_taken > 0 then
        raise exception 'Bill % is ₹% in Tally. ₹% of it is already on %, so ₹% is left, but this comes to ₹%. Check the pieces and rates.',
          v_bill, public.inr(v_tally), public.inr(round(v_taken)), v_on, public.inr(greatest(round(v_tally - v_taken), 0)), public.inr(round(v_taxable + v_gst));
      end if;
      raise exception 'Bill % is ₹% in Tally, but this comes to ₹%. Check the pieces and rates.',
        v_bill, public.inr(v_tally), public.inr(round(v_taxable + v_gst));
    end if;
  end if;

  insert into public.dispatches (company_id, order_id, factory_id, purchase_bill_no, purchase_bill_date, purchase_taxable, purchase_gst,
                                 purchased_at, invoice_due_at, notes)
  values (v_company, v_order, v_factory, v_bill, (p ->> 'bill_date')::date, v_taxable, v_gst,
          now(), now() + interval '4 hours', nullif(btrim(p ->> 'notes'), ''))
  returning id into v_id;
  insert into public.dispatch_lines (dispatch_id, line_id, company_id, qty, purchase_rate, sale_rate)
  select v_id, (r ->> 'line_id')::uuid, v_company, (r ->> 'qty')::integer, round((r ->> 'purchase_rate')::numeric, 2),
         round(nullif(r ->> 'sale_rate', '')::numeric, 2)
  from jsonb_array_elements(p -> 'lines') r;
  perform public.take_purchase_bills_from_tally();
  return v_id;
end $$;

-- What the order page needs about bills:
--   purchases: its factories' bills in Tally (amount = the whole bill, taken = what dispatches already hold of it,
--     on = their orders), to check a typed number against;
--   shares: for each of this order's dispatches whose bill is shared, the other orders and what they hold, so the
--     "In Tally" check adds the shares up instead of calling the bill wrong;
--   sales and buyer_in_tally as before.
create or replace function public.dispatch_tally_bills(p_order uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_company uuid;
  v_buyer uuid;
  v_ledger text;
  v_from date;
begin
  select o.company_id, o.buyer_id, b.tally_ledger, greatest(coalesce(o.po_date, o.created_at::date) - 7, public.india_today() - 90)
  into v_company, v_buyer, v_ledger, v_from
  from public.orders o join public.buyers b on b.id = o.buyer_id where o.id = p_order;
  if v_company is null or not public.can_edit_orders(v_company) then
    return jsonb_build_object('purchases', '[]'::jsonb, 'sales', '[]'::jsonb, 'shares', '[]'::jsonb, 'buyer_in_tally', false);
  end if;
  return jsonb_build_object(
    'buyer_in_tally', v_ledger is not null,
    'purchases', coalesce((
      select jsonb_agg(jsonb_build_object('factory_id', x.factory_id, 'no', x.no, 'date', x.vdate, 'amount', x.amount,
                                          'taken', round(x.taken, 2), 'on', to_jsonb(x.orders))
                       order by x.vdate desc, x.no desc)
      from (
        select b.*, t.taken, t.orders
        from (
          select distinct on (f.id, lower(public.tally_bill_no(v))) f.id as factory_id, public.tally_bill_no(v) as no, v.vdate, abs(v.amount) as amount
          from public.factories f
          join public.tally_vouchers v on v.company_id = v_company and v.kind = 'purchase' and v.gone_at is null
            and v.party = f.tally_ledger and v.vdate >= v_from
          where f.company_id = v_company
            and exists (select 1 from public.order_lines l where l.order_id = p_order and l.factory_id = f.id and l.removed_at is null)
          order by f.id, lower(public.tally_bill_no(v)), v.vdate desc
        ) b
        cross join lateral (
          select coalesce(sum(d.purchase_taxable + d.purchase_gst), 0) as taken,
                 coalesce(array_agg(distinct o.order_no) filter (where o.order_no is not null), '{}') as orders
          from public.dispatches d join public.orders o on o.id = d.order_id
          where d.company_id = v_company and d.factory_id = b.factory_id and d.cancelled_at is null
            and lower(btrim(d.purchase_bill_no)) = lower(b.no) and d.purchase_bill_date between b.vdate - 60 and b.vdate + 60
        ) t
      ) x), '[]'::jsonb),
    'shares', coalesce((
      select jsonb_agg(jsonb_build_object('dispatch_id', d.id, 'on', to_jsonb(s.orders), 'others', round(s.others, 2)))
      from public.dispatches d
      cross join lateral (
        select coalesce(sum(d2.purchase_taxable + d2.purchase_gst), 0) as others, array_agg(distinct o2.order_no) as orders
        from public.dispatches d2 join public.orders o2 on o2.id = d2.order_id
        where d2.company_id = d.company_id and d2.factory_id = d.factory_id and d2.cancelled_at is null and d2.id <> d.id
          and lower(btrim(d2.purchase_bill_no)) = lower(btrim(d.purchase_bill_no)) and d2.purchase_bill_date = d.purchase_bill_date
      ) s
      where d.order_id = p_order and d.cancelled_at is null and s.orders is not null), '[]'::jsonb),
    'sales', coalesce((
      select jsonb_agg(jsonb_build_object('no', x.number, 'date', x.vdate, 'amount', x.amount, 'eway', x.eway_bill_no) order by x.vdate desc, x.number desc)
      from (
        select distinct on (lower(btrim(v.number))) btrim(v.number) as number, v.vdate, abs(v.amount) as amount, v.eway_bill_no
        from public.tally_vouchers v
        where v_ledger is not null and v.company_id = v_company and v.kind = 'sales' and v.gone_at is null
          and v.party = v_ledger and v.vdate >= v_from and btrim(coalesce(v.number, '')) <> ''
          and not exists (select 1 from public.dispatches d where d.company_id = v_company and d.cancelled_at is null
                          and lower(btrim(d.invoice_no)) = lower(btrim(v.number)))
          and not exists (select 1 from public.invoices i where i.company_id = v_company and lower(btrim(i.invoice_no)) = lower(btrim(v.number))
                          and (i.cancelled_at is not null or i.buyer_id <> v_buyer or (i.order_id is not null and i.order_id <> p_order)))
        order by lower(btrim(v.number)), v.vdate desc
      ) x), '[]'::jsonb));
end $$;
