-- Production lots (7 Dec 2026). A buyer orders 500 pcs of a style and asks for it in two lots of 250: the team
-- splits the style and runs each lot as its own production.
--
-- A lot is an order line of its own, named "<style> Lot <n>", so everything that already works style by style works
-- lot by lot with nothing else changed: its own plan and done dates with photos, its own ship date, QC and Final QC
-- gate, piece counts, dispatch parts, packing list, bills and invoices, and its own row on the factory PO, the
-- factory's page and the buyer's page. The buyer's PO, the order number, the rates and the totals stay one order.
--
--  * split_line(line, lots): the line keeps everything recorded on it and becomes the first lot; each further lot is
--    a new line carrying the same rates, factory, fabric, photo and the plan as it stands (done steps and their
--    photos included). The lots' pieces add up to the style's; a lot that ships later moves its open targets with it.
--  * join_lots(line): puts the lots back into one style while nothing has been recorded on the later lots. Nothing is
--    deleted: the later lots are set aside (removed_at), as a removed style is.
-- Additive: three columns, two new functions; four small functions get the lot in (replaced, never dropped).

alter table public.order_lines
  add column lot_group uuid,
  add column lot_no smallint check (lot_no between 1 and 99),
  -- The style's name before it was split, which the lots' names are made from and go back to.
  add column lot_base text check (btrim(lot_base) <> ''),
  add constraint order_lines_lot_whole check ((lot_group is null) = (lot_no is null) and (lot_group is null) = (lot_base is null));
create index order_lines_lot_idx on public.order_lines (lot_group) where lot_group is not null;
grant select (lot_group, lot_no, lot_base) on public.order_lines to authenticated;

-- As 0126: someone without Buyer details can't set a selling price. A split copies the style's own price onto its
-- lots, whoever splits it; nobody sees or types a price in doing so.
create or replace function public.keep_hidden_buyer_rate() returns trigger
language plpgsql set search_path = '' as $$
begin
  if auth.uid() is not null and public.is_member(new.company_id) and not public.can_see_buyers(new.company_id)
     and coalesce(current_setting('sourcingo.lot_split', true), '') <> 'on' then
    new.buyer_rate := case when tg_op = 'UPDATE' then old.buyer_rate end;
  end if;
  return new;
end $$;

-- Splits a style (or a lot, again) into lots. p_lots: [{qty, ship_date, sizes}], first the lot that stays on this
-- line. ship_date "" follows the PO's date; sizes is each lot's share of the style's pieces per size, or left out.
create function public.split_line(p_line uuid, p_lots jsonb) returns uuid[]
language plpgsql security definer set search_path = '' as $$
declare
  v_line public.order_lines%rowtype;
  v_order public.orders%rowtype;
  v_n integer;
  v_sum bigint;
  v_used integer;
  v_base text;
  v_group uuid;
  v_next integer;
  v_due date;
  v_old_due date;
  v_released boolean;
  v_sizes boolean;
  v_new uuid;
  v_ids uuid[] := '{}';
  v_lot jsonb;
  v_i integer;
  v_qty integer;
  v_ship date;
  v_shift integer;
  v_name text;
begin
  select * into v_line from public.order_lines where id = p_line and removed_at is null;
  if v_line.id is null or v_line.company_id is distinct from public.current_company() then
    raise exception 'That style is not on an order. Reload the page.';
  end if;
  if not public.can_edit_orders(v_line.company_id) then
    raise exception 'Only the orders team splits a style into lots.';
  end if;
  select * into v_order from public.orders where id = v_line.order_id and removed_at is null for update;
  if v_order.id is null or v_order.status <> 'open' then
    raise exception 'This order is no longer open. Reload the page.';
  end if;
  -- Read again under the order's lock, so two people splitting at once can't both go through.
  select * into v_line from public.order_lines where id = p_line and removed_at is null;
  if v_line.id is null then
    raise exception 'That style is not on this order any more. Reload the page.';
  end if;
  v_n := case when jsonb_typeof(p_lots) = 'array' then jsonb_array_length(p_lots) else 0 end;
  if v_n < 2 then
    raise exception 'Split into at least two lots.';
  end if;
  if v_n > 12 then
    raise exception 'Split into at most 12 lots at a time.';
  end if;
  if exists (select 1 from jsonb_array_elements(p_lots) x
             where coalesce(x ->> 'qty', '') !~ '^[0-9]{1,9}$' or (x ->> 'qty')::bigint < 1
                or coalesce(x ->> 'ship_date', '') !~ '^([0-9]{4}-[0-9]{2}-[0-9]{2})?$') then
    raise exception 'Give every lot its pieces as a whole number, and its ship date as a date.';
  end if;
  select sum((x ->> 'qty')::bigint) into v_sum from jsonb_array_elements(p_lots) x;
  if v_sum <> v_line.qty then
    raise exception 'The lots add up to % but % is %. Make them add up.', v_sum, v_line.style, v_line.qty;
  end if;
  if exists (select 1 from public.qc_checks q where q.line_id = p_line and q.kind in ('final', 'recheck')
             and q.result = 'pass' and q.cancelled_at is null) then
    raise exception '% has passed Final QC, so it can''t be split now. Send it in parts from Dispatch instead.', v_line.style;
  end if;
  -- What is already on a dispatch stays with the first lot.
  select coalesce(sum(dl.qty), 0) into v_used from public.dispatch_lines dl
    join public.dispatches d on d.id = dl.dispatch_id and d.cancelled_at is null where dl.line_id = p_line;
  if (p_lots -> 0 ->> 'qty')::integer < v_used then
    raise exception '% of % are already on a dispatch, so the first lot must keep at least that many.', v_used, v_line.style;
  end if;

  -- Sizes: every lot gets its share, and the shares add up to the style's sizes.
  v_sizes := v_line.sizes is not null and v_line.sizes <> '{}'::jsonb
    and not exists (select 1 from jsonb_array_elements(p_lots) x where jsonb_typeof(x -> 'sizes') is distinct from 'object');
  if v_sizes then
    if exists (select 1 from jsonb_array_elements(p_lots) x, jsonb_each(x -> 'sizes') e
               where jsonb_typeof(e.value) <> 'number' or (e.value #>> '{}') !~ '^[0-9]{1,9}$' or not v_line.sizes ? e.key)
       or exists (select 1 from jsonb_each(v_line.sizes) s
                  where (s.value #>> '{}')::numeric <> (select coalesce(sum((x -> 'sizes' ->> s.key)::numeric), 0) from jsonb_array_elements(p_lots) x))
       or exists (select 1 from jsonb_array_elements(p_lots) x
                  where (x ->> 'qty')::numeric <> (select coalesce(sum((e.value #>> '{}')::numeric), 0) from jsonb_each(x -> 'sizes') e)) then
      raise exception 'Each lot''s sizes must add up to its pieces, and together to the style''s sizes.';
    end if;
  end if;

  v_base := coalesce(v_line.lot_base, v_line.style);
  v_group := coalesce(v_line.lot_group, v_line.id);
  select coalesce(max(l.lot_no), 1) into v_next from public.order_lines l where l.lot_group = v_group and l.removed_at is null;
  v_due := coalesce(v_order.revised_ship_date, v_order.ship_date);
  v_old_due := coalesce(v_line.ship_date, v_due);
  v_released := exists (select 1 from public.factory_pos f where f.order_id = v_line.order_id and f.factory_id = v_line.factory_id
                        and f.released_at is not null);

  perform set_config('sourcingo.lot_split', 'on', true);
  perform set_config('sourcingo.plan_for_factory', 'on', true);
  perform set_config('sourcingo.date_ask', 'on', true);
  perform set_config('sourcingo.ship_move', 'on', true);

  -- Make room after this line, so the lots sit together.
  update public.order_lines set position = position + v_n - 1
  where order_id = v_line.order_id and position > v_line.position and removed_at is null;

  for v_lot, v_i in select x, n::integer from jsonb_array_elements(p_lots) with ordinality as t (x, n) loop
    v_qty := (v_lot ->> 'qty')::integer;
    v_ship := nullif(v_lot ->> 'ship_date', '')::date;
    if v_ship is not null and v_ship < public.india_today() - 365 then
      raise exception 'That ship date looks wrong. Pick the day the lot ships.';
    end if;
    -- A lot that ships later than the style did takes its open targets with it; an earlier date moves nothing,
    -- as with the PO's own ship date.
    v_shift := greatest(coalesce(v_ship, v_due) - v_old_due, 0);
    if v_ship = v_due then v_ship := null; end if;
    perform set_config('sourcingo.target_reason', 'Split into lots: this lot ships ' || to_char(coalesce(v_ship, v_due), 'FMDD Mon'), true);

    if v_i = 1 then
      v_name := v_base || ' Lot ' || coalesce(v_line.lot_no, 1);
      begin
        update public.order_lines set qty = v_qty, style = v_name, lot_group = v_group, lot_no = coalesce(v_line.lot_no, 1), lot_base = v_base,
          ship_date = v_ship, sizes = case when v_sizes then public.lot_sizes(v_lot -> 'sizes') else null end
        where id = p_line;
      exception when unique_violation then
        raise exception 'This order already has a style called %. Rename it first.', v_name;
      end;
      if v_shift > 0 then
        update public.line_stages set planned_on = planned_on + v_shift, factory_on = factory_on + v_shift
        where line_id = p_line and done_on is null and not not_needed and planned_on is not null;
        update public.line_stages set factory_on = factory_on + v_shift
        where line_id = p_line and done_on is null and not not_needed and planned_on is null and factory_on is not null;
      end if;
      continue;
    end if;

    v_next := v_next + 1;
    if v_next > 99 then
      raise exception 'That is too many lots for one style.';
    end if;
    v_name := v_base || ' Lot ' || v_next;
    begin
      insert into public.order_lines (company_id, order_id, position, style, description, colour, qty, buyer_rate, factory_id, factory_rate,
                                      photo_path, fabric, sizes, product, ship_date, lot_group, lot_no, lot_base)
      values (v_line.company_id, v_line.order_id, v_line.position + v_i - 1, v_name, v_line.description, v_line.colour, v_qty,
              v_line.buyer_rate, v_line.factory_id, v_line.factory_rate, v_line.photo_path, v_line.fabric,
              case when v_sizes then public.lot_sizes(v_lot -> 'sizes') else null end, v_line.product, v_ship, v_group, v_next, v_base)
      returning id into v_new;
    exception when unique_violation then
      raise exception 'This order already has a style called %. Rename it first.', v_name;
    end;
    v_ids := v_ids || v_new;

    -- The plan as it stands: targets, the factory's dates, steps left out, extra steps, and what is already done.
    insert into public.line_stages (company_id, order_id, line_id, stage, planned_on, done_on, not_needed, factory_on, label, added_at, baseline_on, target_note)
    select s.company_id, s.order_id, v_new, s.stage,
           case when s.done_on is null and not s.not_needed then s.planned_on + v_shift else s.planned_on end,
           case when v_released then s.done_on end, s.not_needed,
           case when s.done_on is null and not s.not_needed then s.factory_on + v_shift else s.factory_on end,
           s.label, s.added_at, case when v_shift = 0 or s.done_on is not null then s.baseline_on end,
           case when v_shift = 0 or s.done_on is not null then s.target_note end
    from public.line_stages s where s.line_id = p_line
    on conflict (line_id, stage) do update set planned_on = excluded.planned_on, done_on = excluded.done_on, not_needed = excluded.not_needed,
      factory_on = excluded.factory_on, label = excluded.label;
    if v_released then
      insert into public.step_proofs (company_id, order_id, line_id, stage, done_on, photos, buyer_sees, created_by, created_at)
      select p.company_id, p.order_id, v_new, p.stage, p.done_on, p.photos, p.buyer_sees, p.created_by, p.created_at
      from public.step_proofs p where p.line_id = p_line;
    end if;
  end loop;

  perform set_config('sourcingo.lot_split', '', true);
  perform set_config('sourcingo.plan_for_factory', '', true);
  perform set_config('sourcingo.date_ask', '', true);
  perform set_config('sourcingo.ship_move', '', true);
  perform set_config('sourcingo.target_reason', '', true);
  -- An order form opened before the split would save the old styles over the lots: it is refused instead.
  update public.orders set edit_no = edit_no + 1 where id = v_line.order_id;
  return v_ids;
end $$;

-- A lot's sizes as stored: whole numbers, sizes with no pieces left out, nothing at all as null.
create function public.lot_sizes(p jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_object_agg(e.key, (e.value #>> '{}')::integer) from jsonb_each(p) e where (e.value #>> '{}')::integer > 0
$$;

-- Puts a style's lots back into one, while nothing has been recorded on the later lots. The first lot keeps its
-- records and takes the pieces back; the others are set aside, not deleted.
create function public.join_lots(p_line uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_line public.order_lines%rowtype;
  v_order public.orders%rowtype;
  v_keep public.order_lines%rowtype;
  v_busy text;
  v_qty integer;
  v_sizes jsonb;
begin
  select * into v_line from public.order_lines where id = p_line and removed_at is null;
  if v_line.id is null or v_line.company_id is distinct from public.current_company() then
    raise exception 'That style is not on an order. Reload the page.';
  end if;
  if not public.can_edit_orders(v_line.company_id) then
    raise exception 'Only the orders team joins lots.';
  end if;
  select * into v_order from public.orders where id = v_line.order_id and removed_at is null for update;
  if v_order.id is null or v_order.status <> 'open' then
    raise exception 'This order is no longer open. Reload the page.';
  end if;
  select * into v_line from public.order_lines where id = p_line and removed_at is null;
  if v_line.lot_group is null then
    raise exception '% is not split into lots.', coalesce(v_line.style, 'That style');
  end if;
  select * into v_keep from public.order_lines where lot_group = v_line.lot_group and removed_at is null order by lot_no limit 1;

  -- A later lot with work on it is a production of its own by now.
  select l.style into v_busy from public.order_lines l
  where l.lot_group = v_line.lot_group and l.removed_at is null and l.id <> v_keep.id
    and (exists (select 1 from public.dispatch_lines dl join public.dispatches d on d.id = dl.dispatch_id and d.cancelled_at is null where dl.line_id = l.id)
      or exists (select 1 from public.packing_rows x where x.line_id = l.id and x.removed_at is null)
      or exists (select 1 from public.qc_checks x where x.line_id = l.id)
      or exists (select 1 from public.qc_reports x where x.line_id = l.id)
      or exists (select 1 from public.floor_updates x where x.line_id = l.id)
      or exists (select 1 from public.step_updates x where x.line_id = l.id)
      or exists (select 1 from public.step_proofs x where x.line_id = l.id and x.created_at > l.created_at)
      or exists (select 1 from public.line_stages x where x.line_id = l.id and x.done_on is not null and x.updated_at > l.created_at)
      or exists (select 1 from public.factory_counts x where x.line_id = l.id)
      or exists (select 1 from public.sample_rounds x where x.line_id = l.id)
      or exists (select 1 from public.factory_date_asks x where x.line_id = l.id)
      or exists (select 1 from public.market_listings x where x.line_id = l.id)
      or exists (select 1 from public.buyer_claims x where x.line_id = l.id)
      or exists (select 1 from public.line_files x where x.line_id = l.id and x.removed_at is null)
      or exists (select 1 from public.inquiries x where x.reorder_of = l.id))
  order by l.lot_no limit 1;
  if v_busy is not null then
    raise exception '% already has work recorded on it, so the lots stay as they are. Change a lot''s pieces in Order details instead.', v_busy;
  end if;

  select sum(l.qty)::integer into v_qty from public.order_lines l where l.lot_group = v_line.lot_group and l.removed_at is null;
  -- Sizes go back together only when every lot has them.
  if not exists (select 1 from public.order_lines l where l.lot_group = v_line.lot_group and l.removed_at is null and l.sizes is null) then
    select jsonb_object_agg(t.k, t.n) into v_sizes from (
      select e.key as k, sum((e.value #>> '{}')::integer) as n
      from public.order_lines l, jsonb_each(l.sizes) e
      where l.lot_group = v_line.lot_group and l.removed_at is null group by e.key) t;
  end if;

  update public.order_lines set removed_at = now()
  where lot_group = v_line.lot_group and removed_at is null and id <> v_keep.id;
  begin
    update public.order_lines set qty = v_qty, style = v_keep.lot_base, sizes = v_sizes, lot_group = null, lot_no = null, lot_base = null
    where id = v_keep.id;
  exception when unique_violation then
    raise exception 'This order already has a style called %. Rename it first.', v_keep.lot_base;
  end;
  update public.orders set edit_no = edit_no + 1 where id = v_line.order_id;
  return v_keep.id;
end $$;

revoke execute on function public.split_line(uuid, jsonb) from public, anon;
grant execute on function public.split_line(uuid, jsonb) to authenticated;
revoke execute on function public.join_lots(uuid) from public, anon;
grant execute on function public.join_lots(uuid) to authenticated;
revoke execute on function public.lot_sizes(jsonb) from public, anon;

-- As 0068, plus each line's own ship date and lot number, and a delivery line that names each style or lot with its
-- day when they don't all ship together: a PO with lots says when each lot is due.
create or replace function public.factory_po_doc(p_token uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  fp public.factory_pos;
  v_days integer;
begin
  select * into fp from public.factory_pos where accept_token = p_token and released_at is not null;
  if fp.id is null then return null; end if;
  select coalesce(t.days, 60) into v_days from public.factories f
    left join public.supplier_terms t on t.company_id = f.company_id and t.ledger = f.tally_ledger where f.id = fp.factory_id;
  return (
    select jsonb_build_object(
      'po_no', public.factory_po_no(fp.order_id, fp.factory_id),
      'order_id', fp.order_id, 'factory_id', fp.factory_id,
      'date', to_char(fp.released_at at time zone 'Asia/Kolkata', 'DD/MM/YY'),
      'delivery', coalesce(fp.delivery_note,
        -- Styles or lots with their own ship dates: each is named with its day.
        (select string_agg(l.style || ' ' || to_char(coalesce(l.ship_date, o.revised_ship_date, o.ship_date) - coalesce(fp.buffer_days, 0), 'DD/MM/YY'), '; ' order by l.position)
         from public.order_lines l where l.order_id = fp.order_id and l.factory_id = fp.factory_id and l.removed_at is null
           and exists (select 1 from public.order_lines x where x.order_id = fp.order_id and x.factory_id = fp.factory_id and x.removed_at is null and x.ship_date is not null)),
        to_char(coalesce(o.revised_ship_date, o.ship_date) - coalesce(fp.buffer_days, 0), 'DD/MM/YY')),
      'payment_days', coalesce(v_days, 60),
      'accepted_at', fp.accepted_at, 'accepted_via', fp.accepted_via, 'accept_note', fp.accept_note,
      'company', jsonb_build_object('name', coalesce(c.legal_name, c.name), 'address', c.address, 'ship_address', coalesce(c.ship_address, c.address),
        'gstin', c.gstin, 'phone', c.phone, 'email', c.email),
      'factory', jsonb_build_object('name', f.name, 'address', coalesce(f.address, f.city), 'gstin', coalesce(f.gstin, tl.gstin),
        'phone', f.phone, 'contact', f.contact_name, 'email', f.email),
      'lines', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'style', l.style, 'description', l.description, 'colour', l.colour,
          'fabric', l.fabric, 'qty', l.qty, 'sizes', l.sizes, 'rate', l.factory_rate, 'photo_path', l.photo_path, 'product', l.product,
          'ship_date', l.ship_date, 'lot_no', l.lot_no) order by l.position), '[]'::jsonb)
        from public.order_lines l where l.order_id = fp.order_id and l.factory_id = fp.factory_id and l.removed_at is null)
    )
    from public.orders o, public.companies c, public.factories f
      left join public.tally_ledgers tl on tl.company_id = f.company_id and tl.name = f.tally_ledger
    where o.id = fp.order_id and c.id = fp.company_id and f.id = fp.factory_id
  );
end $$;

-- As 0101, with a style's lots counted as the one style the buyer ordered.
create or replace function public.buyer_styles() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_buyer uuid := public.viewing_buyer();
begin
  if v_buyer is null then
    raise exception 'This login is not set up for a buyer.';
  end if;
  return coalesce((
    with lines as (
      select l.id, coalesce(l.lot_base, l.style) as style, l.colour, l.description, l.product, l.qty, l.photo_path, o.id as order_id, o.order_no, o.buyer_po,
             coalesce(o.po_date, o.created_at::date) as ordered_on, o.status,
             lower(btrim(coalesce(l.lot_base, l.style))) || '|' || lower(btrim(coalesce(l.colour, ''))) as k
      from public.order_lines l
      join public.orders o on o.id = l.order_id
      where o.company_id = public.current_company() and o.buyer_id = v_buyer and o.removed_at is null
        and o.status <> 'cancelled' and l.removed_at is null
    ), latest as (
      select distinct on (k) * from lines order by k, ordered_on desc, order_no desc
    )
    select jsonb_agg(jsonb_build_object(
        'line_id', x.id, 'style', x.style, 'colour', x.colour, 'description', x.description, 'product', x.product,
        'photo_path', coalesce(x.photo_path, (select l2.photo_path from lines l2 where l2.k = x.k and l2.photo_path is not null order by l2.ordered_on desc limit 1)),
        'last_po', coalesce(x.buyer_po, x.order_no), 'last_on', x.ordered_on, 'last_qty', (select sum(l2.qty) from lines l2 where l2.k = x.k and l2.order_id = x.order_id), 'open', x.status = 'open',
        'times', (select count(distinct l2.order_id) from lines l2 where l2.k = x.k),
        'total', (select sum(l2.qty) from lines l2 where l2.k = x.k),
        'samples', (select coalesce(jsonb_agg(jsonb_build_object('stage', r.stage, 'round', r.round, 'on', coalesce(r.approved_on, r.answered_at::date),
                                                            'photo', r.photos[1]) order by r.answered_at desc), '[]'::jsonb)
                    from public.sample_rounds r join lines l2 on l2.id = r.line_id
                    where l2.k = x.k and r.status = 'approved'),
        'final_qc', (select jsonb_build_object('result', q.result, 'on', q.checked_on)
                     from public.qc_checks q join lines l2 on l2.id = q.line_id
                     where l2.k = x.k and q.kind in ('final', 'recheck') and q.cancelled_at is null
                     order by q.checked_on desc, q.created_at desc limit 1),
        'asked', (select jsonb_build_object('no', i.inquiry_no, 'on', (i.created_at at time zone 'Asia/Kolkata')::date, 'status', i.status,
                                            'qty', i.est_qty, 'price', i.quoted_price)
                  from public.inquiries i join lines l2 on l2.id = i.reorder_of
                  where l2.k = x.k and i.buyer_id = v_buyer and i.status in ('new', 'quoted')
                  order by i.created_at desc limit 1))
      order by x.ordered_on desc, x.order_no desc, x.style)
    from latest x
  ), '[]'::jsonb);
end $$;

-- As 0067, with a style split into lots still found by its own name.
create or replace function public.order_entry_warnings(p_buyer uuid, p_buyer_po text, p_styles text[], p_order uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_company uuid;
  v_po text := lower(btrim(coalesce(p_buyer_po, '')));
  v_key text := public.po_key(p_buyer_po);
  v_styles text[];
begin
  select company_id into v_company from public.buyers where id = p_buyer;
  if v_company is null or v_company is distinct from public.current_company() or not public.can_edit_orders(v_company) then
    raise exception 'Only the orders team can check orders.';
  end if;
  select coalesce(array_agg(distinct lower(btrim(s))), '{}') into v_styles
  from unnest(coalesce(p_styles, '{}')) s where btrim(s) <> '';

  return jsonb_build_object(
    'same_po', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'order_no', o.order_no, 'buyer_po', o.buyer_po, 'status', o.status) order by o.order_no)
      from public.orders o
      where o.company_id = v_company and o.buyer_id = p_buyer and v_po <> '' and lower(btrim(o.buyer_po)) = v_po
        and o.removed_at is null and o.id is distinct from p_order), '[]'::jsonb),
    'similar_po', coalesce((
      select jsonb_agg(jsonb_build_object('id', o.id, 'order_no', o.order_no, 'buyer_po', o.buyer_po, 'status', o.status) order by o.order_no)
      from public.orders o
      where o.company_id = v_company and o.buyer_id = p_buyer and v_key is not null and public.po_key(o.buyer_po) = v_key
        and lower(btrim(o.buyer_po)) <> v_po and o.removed_at is null and o.id is distinct from p_order), '[]'::jsonb),
    'same_style', coalesce((
      select jsonb_agg(jsonb_build_object('id', x.id, 'order_no', x.order_no, 'buyer_po', x.buyer_po, 'styles', x.styles) order by x.order_no)
      from (
        select o.id, o.order_no, o.buyer_po, jsonb_agg(distinct coalesce(l.lot_base, l.style)) as styles
        from public.orders o join public.order_lines l on l.order_id = o.id and l.removed_at is null
        where o.company_id = v_company and o.buyer_id = p_buyer and o.status = 'open' and o.id is distinct from p_order
          and lower(btrim(coalesce(l.lot_base, l.style))) = any (v_styles)
        group by o.id, o.order_no, o.buyer_po
      ) x), '[]'::jsonb));
end $$;
