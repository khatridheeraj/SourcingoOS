-- Pre-production meeting (Dheeraj, 7 Dec 2026): "After every PP sample and before starting the cutting, we want a PPM
-- (pre-production meeting) with the factory, so that we avoid the maximum challenges during production."
--
--  * ppm_meetings (ref SG-PPM-YYYY-NNNN): one meeting with one factory on one order, covering one or more of its styles
--    (ppm_lines). Who came from each side, where, the garment-trade checklist talked through (each point Agreed, Needs
--    action or Not needed, with a note), the actions agreed (who, by when), photos and the minutes PDF. The outcome is
--    "go" (cleared to cut) or "hold" (cut once the actions are done).
--  * Cutting waits for it: a style's Cutting step can't be marked done (by the team, Quality's visit or the factory's
--    own update) until its PPM is recorded, and on a "hold" PPM until every action is ticked done. ppm_cut_blocker()
--    says why in one sentence, which src/lib/blocker-fix.ts turns into a button.
--  * Never back-demanded: fabric styles, styles already past cutting (a later step done), and the styles whose cutting
--    was due before this rule came in (ppm_waivers, filled once below) are not held.
--  * Lots (0149): a lot split from a style carries the style's PPM and waiver with it.
--  * The factory reads its own meetings, points and actions (and their photos) and ticks its own actions done.
--    Buyers read nothing of it.
-- Additive only: new tables and functions, two new triggers, and create-or-replace of can_upload_photo and
-- factory_can_read_photo with one more branch each (from their live definitions).

alter table public.companies add column if not exists next_ppm_no integer not null default 1;

-- ================================================================ tables
create table public.ppm_meetings (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id),
  order_id uuid not null references public.orders (id),
  factory_id uuid not null,
  ref_no text not null unique check (ref_no ~ '^SG-PPM-[0-9]{4}-[0-9]{4,6}$'),
  held_on date not null,
  place text not null check (place in ('factory', 'office', 'video')),
  our_people text not null check (length(btrim(our_people)) between 2 and 300),
  factory_people text not null check (length(btrim(factory_people)) between 2 and 300),
  outcome text not null check (outcome in ('go', 'hold')),
  -- [{key, label, status: ok | action | na, note}], in the order they were talked through.
  points jsonb not null check (jsonb_typeof(points) = 'array'),
  notes text not null default '' check (length(notes) <= 2000),
  -- [{path, caption}]
  photos jsonb not null default '[]' check (jsonb_typeof(photos) = 'array'),
  pdf_path text,
  created_by uuid not null references public.profiles (id),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid references public.profiles (id),
  cancel_reason text,
  foreign key (company_id, factory_id) references public.factories (company_id, id),
  check ((cancelled_at is null) = (cancel_reason is null))
);
create index ppm_meetings_order_idx on public.ppm_meetings (order_id);
create index ppm_meetings_factory_idx on public.ppm_meetings (factory_id);

create table public.ppm_lines (
  meeting_id uuid not null references public.ppm_meetings (id),
  line_id uuid not null references public.order_lines (id),
  company_id uuid not null references public.companies (id),
  primary key (meeting_id, line_id)
);
create index ppm_lines_line_idx on public.ppm_lines (line_id);

create table public.ppm_actions (
  id uuid primary key default gen_random_uuid(),
  meeting_id uuid not null references public.ppm_meetings (id),
  company_id uuid not null references public.companies (id),
  position smallint not null,
  -- The checklist point it came from, when it came from one.
  point text check (point is null or length(point) between 1 and 40),
  what text not null check (length(btrim(what)) between 2 and 300),
  who text not null check (who in ('factory', 'sourcingo')),
  due_on date not null,
  done_on date,
  done_by uuid references public.profiles (id),
  check ((done_on is null) = (done_by is null))
);
create index ppm_actions_meeting_idx on public.ppm_actions (meeting_id, position);

-- Styles that don't need a PPM because their cutting was due before PPMs began. Written here once, and copied onto a
-- lot split from such a style; nothing else writes it.
create table public.ppm_waivers (
  line_id uuid primary key references public.order_lines (id),
  company_id uuid not null references public.companies (id),
  reason text not null check (length(btrim(reason)) between 2 and 200),
  created_at timestamptz not null default now()
);

alter table public.ppm_meetings enable row level security;
alter table public.ppm_lines enable row level security;
alter table public.ppm_actions enable row level security;
alter table public.ppm_waivers enable row level security;
grant select on public.ppm_meetings, public.ppm_lines, public.ppm_actions, public.ppm_waivers to authenticated;

-- The team reads every PPM. A factory login reads its own meetings (not taken back), their styles and actions. Buyers
-- read nothing. Nothing is written except through the functions below.
create policy ppm_meetings_read on public.ppm_meetings for select to authenticated
  using (public.is_member(company_id)
         or (company_id = public.current_company() and factory_id = public.my_factory() and cancelled_at is null));
create policy ppm_lines_read on public.ppm_lines for select to authenticated
  using (public.is_member(company_id)
         or exists (select 1 from public.ppm_meetings m where m.id = meeting_id and m.company_id = public.current_company()
                    and m.factory_id = public.my_factory() and m.cancelled_at is null));
create policy ppm_actions_read on public.ppm_actions for select to authenticated
  using (public.is_member(company_id)
         or exists (select 1 from public.ppm_meetings m where m.id = meeting_id and m.company_id = public.current_company()
                    and m.factory_id = public.my_factory() and m.cancelled_at is null));
create policy ppm_waivers_read on public.ppm_waivers for select to authenticated using (public.is_member(company_id));

-- ================================================================ who runs a PPM
-- The orders team, and anyone with the QC switch (Quality usually sits in the meeting).
create function public.can_hold_ppm(p_company uuid) returns boolean
language sql stable set search_path = '' as $$
  select public.can_edit_orders(p_company) or public.can_record_qc(p_company)
$$;
revoke execute on function public.can_hold_ppm(uuid) from public, anon;
grant execute on function public.can_hold_ppm(uuid) to authenticated;

-- The next ref number, taken before the PDF is made so it can be printed on it.
create function public.reserve_ppm_ref() returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := public.current_company();
  v_n integer;
begin
  if not public.can_hold_ppm(v_company) then
    raise exception 'Only the orders team and Quality record a PPM.';
  end if;
  update public.companies set next_ppm_no = next_ppm_no + 1 where id = v_company returning next_ppm_no - 1 into v_n;
  return 'SG-PPM-' || to_char(public.india_today(), 'YYYY') || '-' || lpad(v_n::text, 4, '0');
end $$;
revoke execute on function public.reserve_ppm_ref() from public, anon;
grant execute on function public.reserve_ppm_ref() to authenticated;

-- ================================================================ cutting waits for the PPM
-- Why a style's cutting can't be marked done yet, or null. Same rule as cutHold() in src/lib/ppm.ts.
create function public.ppm_cut_blocker(p_line uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_line public.order_lines%rowtype;
  v_ref text;
  v_open integer;
  v_first text;
begin
  select * into v_line from public.order_lines where id = p_line;
  if v_line.id is null or v_line.product <> 'garment' then
    return null;
  end if;
  if exists (select 1 from public.ppm_waivers w where w.line_id = p_line) then
    return null;
  end if;
  -- Already past cutting: a later step is done.
  if exists (select 1 from public.line_stages s where s.line_id = p_line and s.done_on is not null and not s.not_needed
             and s.stage in ('stitching', 'inline', 'midline', 'finishing', 'packed', 'final_qc', 'ex_factory')) then
    return null;
  end if;
  if exists (select 1 from public.ppm_lines pl join public.ppm_meetings m on m.id = pl.meeting_id and m.cancelled_at is null
             where pl.line_id = p_line and m.outcome = 'go') then
    return null;
  end if;
  -- A "hold" PPM: cutting once every action agreed at it is done.
  select m.ref_no, count(a.id) filter (where a.done_on is null),
         (array_agg(a.what order by a.position) filter (where a.done_on is null))[1]
  into v_ref, v_open, v_first
  from public.ppm_lines pl
  join public.ppm_meetings m on m.id = pl.meeting_id and m.cancelled_at is null
  left join public.ppm_actions a on a.meeting_id = m.id
  where pl.line_id = p_line
  group by m.id, m.ref_no, m.held_on, m.created_at
  order by count(a.id) filter (where a.done_on is null), m.held_on desc, m.created_at desc
  limit 1;
  if v_ref is not null then
    if v_open = 0 then
      return null;
    end if;
    return 'Cutting for ' || v_line.style || ' waits on ' || v_open || case when v_open = 1 then ' action' else ' actions' end
      || ' agreed at its PPM (' || v_ref || '): ' || v_first || '. Tick ' || case when v_open = 1 then 'it' else 'them' end || ' done first.';
  end if;
  return 'Record the PPM for ' || v_line.style || ' first: cutting is marked done only after the pre-production meeting with the factory.';
end $$;
revoke execute on function public.ppm_cut_blocker(uuid) from public, anon;
grant execute on function public.ppm_cut_blocker(uuid) to authenticated;

-- Every way a Cutting done date gets in (the team's update, Quality's visit, a factory update being confirmed) comes
-- through line_stages, so the rule sits there. Data loads (no one signed in) and a lot split copying its style's plan
-- are let through.
create function public.line_stages_ppm_gate() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_why text;
begin
  if new.stage <> 'cutting' or new.done_on is null or new.not_needed then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.done_on is not null then
    return new;
  end if;
  if auth.uid() is null or coalesce(current_setting('sourcingo.lot_split', true), '') = 'on' then
    return new;
  end if;
  v_why := public.ppm_cut_blocker(new.line_id);
  if v_why is not null then
    raise exception '%', v_why;
  end if;
  return new;
end $$;
create trigger line_stages_ppm_gate before insert or update of done_on on public.line_stages
  for each row execute function public.line_stages_ppm_gate();

-- A factory telling us cutting is done, before its PPM: said to the factory straight away, not when the team confirms.
create function public.step_updates_ppm_gate() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_why text;
begin
  if new.stage <> 'cutting' then
    return new;
  end if;
  v_why := public.ppm_cut_blocker(new.line_id);
  if v_why like 'Cutting for %' then
    raise exception 'Cutting can''t be marked done yet: it waits on the actions agreed at the PPM. Tick yours done under PPM on this page, and Sourcingo ticks its own.';
  elsif v_why is not null then
    raise exception 'Cutting can''t be marked done yet: the pre-production meeting (PPM) for this style comes first. Sourcingo holds it with you, then cutting can start.';
  end if;
  return new;
end $$;
create trigger step_updates_ppm_gate before insert on public.step_updates
  for each row execute function public.step_updates_ppm_gate();

-- ================================================================ lots carry the PPM
create function public.order_lines_lot_ppm() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.ppm_lines (meeting_id, line_id, company_id)
  select distinct pl.meeting_id, new.id, new.company_id
  from public.ppm_lines pl join public.order_lines s on s.id = pl.line_id
  where s.lot_group = new.lot_group and s.id <> new.id
  on conflict do nothing;
  insert into public.ppm_waivers (line_id, company_id, reason)
  select new.id, new.company_id, w.reason
  from public.ppm_waivers w join public.order_lines s on s.id = w.line_id
  where s.lot_group = new.lot_group and s.id <> new.id
  limit 1
  on conflict do nothing;
  return new;
end $$;
create trigger order_lines_lot_ppm after insert on public.order_lines
  for each row when (new.lot_group is not null) execute function public.order_lines_lot_ppm();

-- ================================================================ recording a PPM
-- p: {id, order_id, factory_id, ref_no, held_on, place, our_people, factory_people, outcome, notes,
--     lines: [line ids], points: [{key, label, status, note}], actions: [{point, what, who, due_on}],
--     photos: [{path, caption}], pdf_path}
-- Files are already in <company>/<order>/ppm/<id>/. All of it is saved, or none.
create function public.record_ppm(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := public.current_company();
  v_order public.orders%rowtype;
  v_id uuid;
  v_factory uuid;
  v_held date;
  v_prefix text;
  v_line public.order_lines%rowtype;
  v_x jsonb;
  v_i integer := 0;
  v_due date;
  v_lines integer := 0;
  v_actions integer;
begin
  if not public.can_hold_ppm(v_company) then
    raise exception 'Only the orders team and Quality record a PPM.';
  end if;
  begin
    v_id := (p ->> 'id')::uuid;
    v_factory := (p ->> 'factory_id')::uuid;
    v_held := (p ->> 'held_on')::date;
  exception when others then
    raise exception 'Something on the form is not filled in properly. Reload the page and try again.';
  end;
  select * into v_order from public.orders where id = (p ->> 'order_id')::uuid and removed_at is null;
  if v_order.id is null or v_order.company_id is distinct from v_company then
    raise exception 'That order is not here any more. Reload the page.';
  end if;
  if v_order.status <> 'open' then
    raise exception 'This order is no longer open, so no PPM is held on it.';
  end if;
  if v_id is null or v_factory is null then
    raise exception 'Pick the factory and its styles.';
  end if;
  if coalesce(p ->> 'ref_no', '') !~ '^SG-PPM-[0-9]{4}-[0-9]{4,6}$' then
    raise exception 'The PPM has no number yet. Try again.';
  end if;
  if v_held is null or v_held > public.india_today() then
    raise exception 'The meeting date can''t be in the future.';
  end if;
  if v_held < public.india_today() - 60 or extract(year from v_held) < 2020 then
    raise exception 'Check the meeting date: % looks wrong.', to_char(v_held, 'FMDD Mon YYYY');
  end if;
  if coalesce(p ->> 'place', '') not in ('factory', 'office', 'video') then
    raise exception 'Say where the meeting was held.';
  end if;
  if length(btrim(coalesce(p ->> 'our_people', ''))) < 2 then
    raise exception 'Say who came from our side.';
  end if;
  if length(btrim(coalesce(p ->> 'factory_people', ''))) < 2 then
    raise exception 'Say who came from the factory.';
  end if;
  if coalesce(p ->> 'outcome', '') not in ('go', 'hold') then
    raise exception 'Say whether cutting can start.';
  end if;

  -- The styles: on this order, at this factory, garments.
  if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') = 0 then
    raise exception 'Pick the styles the meeting covered.';
  end if;
  if jsonb_typeof(p -> 'points') is distinct from 'array' or jsonb_array_length(p -> 'points') = 0 or jsonb_array_length(p -> 'points') > 40 then
    raise exception 'Go through the checklist first.';
  end if;
  for v_x in select * from jsonb_array_elements(p -> 'points') loop
    if coalesce(v_x ->> 'status', '') not in ('ok', 'action', 'na') then
      raise exception 'Answer every point on the checklist: % is not answered.', coalesce(nullif(v_x ->> 'label', ''), 'one point');
    end if;
    if length(coalesce(v_x ->> 'key', '')) not between 1 and 40 or length(coalesce(v_x ->> 'label', '')) not between 1 and 120
       or length(coalesce(v_x ->> 'note', '')) > 500 then
      raise exception 'A checklist point is too long. Shorten its note.';
    end if;
    if v_x ->> 'status' = 'action' and length(btrim(coalesce(v_x ->> 'note', ''))) < 2 then
      raise exception 'Say what needs doing on %.', v_x ->> 'label';
    end if;
  end loop;
  if jsonb_typeof(coalesce(p -> 'actions', '[]')) <> 'array' or jsonb_array_length(coalesce(p -> 'actions', '[]')) > 40 then
    raise exception 'Too many actions. Keep it to the ones that matter.';
  end if;
  v_actions := jsonb_array_length(coalesce(p -> 'actions', '[]'));
  if p ->> 'outcome' = 'hold' and v_actions = 0 then
    raise exception 'Cutting waits for the actions, so add at least one action.';
  end if;
  if length(coalesce(p ->> 'notes', '')) > 2000 then
    raise exception 'Keep the notes under 2,000 characters.';
  end if;
  v_prefix := v_company || '/' || v_order.id || '/ppm/' || v_id || '/';
  if jsonb_typeof(coalesce(p -> 'photos', '[]')) <> 'array' or jsonb_array_length(coalesce(p -> 'photos', '[]')) > 20 then
    raise exception 'Add at most 20 photos.';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p -> 'photos', '[]')) x
             where coalesce(x ->> 'path', '') not like v_prefix || '%' or x ->> 'path' like '%..%' or length(coalesce(x ->> 'caption', '')) > 120) then
    raise exception 'Those photos didn''t upload properly. Try again.';
  end if;
  if nullif(p ->> 'pdf_path', '') is not null and (p ->> 'pdf_path' not like v_prefix || '%' or p ->> 'pdf_path' like '%..%') then
    raise exception 'The PDF didn''t upload properly. Try again.';
  end if;

  insert into public.ppm_meetings (id, company_id, order_id, factory_id, ref_no, held_on, place, our_people, factory_people, outcome,
                                   points, notes, photos, pdf_path, created_by)
  values (v_id, v_company, v_order.id, v_factory, p ->> 'ref_no', v_held, p ->> 'place', btrim(p ->> 'our_people'), btrim(p ->> 'factory_people'),
          p ->> 'outcome', p -> 'points', coalesce(p ->> 'notes', ''), coalesce(p -> 'photos', '[]'), nullif(p ->> 'pdf_path', ''), auth.uid());

  for v_x in select * from jsonb_array_elements(p -> 'lines') loop
    select * into v_line from public.order_lines where id = (v_x #>> '{}')::uuid and order_id = v_order.id and removed_at is null;
    if v_line.id is null then
      raise exception 'A style picked is not on this order any more. Reload the page.';
    end if;
    if v_line.factory_id is distinct from v_factory then
      raise exception '% is not made at this factory.', v_line.style;
    end if;
    if v_line.product <> 'garment' then
      raise exception '% is fabric: a PPM is for garments.', v_line.style;
    end if;
    insert into public.ppm_lines (meeting_id, line_id, company_id) values (v_id, v_line.id, v_company) on conflict do nothing;
    v_lines := v_lines + 1;
  end loop;

  for v_x in select * from jsonb_array_elements(coalesce(p -> 'actions', '[]')) loop
    v_i := v_i + 1;
    begin
      v_due := (v_x ->> 'due_on')::date;
    exception when others then
      raise exception 'Give each action a date.';
    end;
    if v_due is null or v_due < v_held or v_due > v_held + 120 then
      raise exception 'Give "%" a date from the meeting day to four months after it.', left(coalesce(v_x ->> 'what', 'each action'), 60);
    end if;
    if length(btrim(coalesce(v_x ->> 'what', ''))) not between 2 and 300 then
      raise exception 'Say what each action is, in under 300 characters.';
    end if;
    if coalesce(v_x ->> 'who', '') not in ('factory', 'sourcingo') then
      raise exception 'Say who does "%": the factory or us.', left(v_x ->> 'what', 60);
    end if;
    insert into public.ppm_actions (meeting_id, company_id, position, point, what, who, due_on)
    values (v_id, v_company, v_i, nullif(v_x ->> 'point', ''), btrim(v_x ->> 'what'), v_x ->> 'who', v_due);
  end loop;
  return v_id;
exception when unique_violation then
  raise exception 'This PPM was saved already. Reload the page.';
end $$;
revoke execute on function public.record_ppm(jsonb) from public, anon;
grant execute on function public.record_ppm(jsonb) to authenticated;

-- An action ticked done (or back). The team ticks any; a factory login ticks only its own.
create function public.tick_ppm_action(p_action uuid, p_done boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := public.current_company();
  v_team boolean := public.can_hold_ppm(v_company);
begin
  if not v_team and public.my_factory() is null then
    raise exception 'Only the orders team, Quality or the factory tick off a PPM action.';
  end if;
  update public.ppm_actions x set done_on = case when p_done then public.india_today() end, done_by = case when p_done then auth.uid() end
  where x.id = p_action and x.company_id = v_company
    and exists (select 1 from public.ppm_meetings m join public.orders o on o.id = m.order_id and o.status = 'open'
                where m.id = x.meeting_id and m.cancelled_at is null
                  and (v_team or (m.factory_id = public.my_factory() and x.who = 'factory')));
  if not found then
    raise exception 'That action is not here any more, or it isn''t yours to tick. Reload the page.';
  end if;
end $$;
revoke execute on function public.tick_ppm_action(uuid, boolean) from public, anon;
grant execute on function public.tick_ppm_action(uuid, boolean) to authenticated;

-- Takes a PPM back (recorded on the wrong style, by mistake), with the reason. Its styles wait for a PPM again, unless
-- their cutting is already done.
create function public.cancel_ppm(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid := public.current_company();
begin
  if not public.can_edit_orders(v_company) then
    raise exception 'Only the orders team takes a PPM back.';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 4 then
    raise exception 'Say why it is taken back.';
  end if;
  update public.ppm_meetings set cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = left(btrim(p_reason), 300)
  where id = p_id and company_id = v_company and cancelled_at is null;
  if not found then
    raise exception 'That PPM is not here any more. Reload the page.';
  end if;
end $$;
revoke execute on function public.cancel_ppm(uuid, text) from public, anon;
grant execute on function public.cancel_ppm(uuid, text) to authenticated;

-- ================================================================ files
-- As live (0140's buyer-files branch, 0146's factory-audits branch kept), with PPM photos and minutes
-- (<company>/<order>/ppm/<meeting>/<file>) for the orders team and Quality.
create or replace function public.can_upload_photo(p_name text) returns boolean
language plpgsql stable set search_path = '' as $$
declare
  v_parts text[] := string_to_array(p_name, '/');
  v_company uuid := v_parts[1]::uuid;
begin
  if v_parts[2] = 'factory-audits' then
    return array_length(v_parts, 1) = 5 and v_company = public.current_company() and public.can_vouch_factory(v_company);
  end if;
  if v_parts[2] = 'factory-files' then
    return array_length(v_parts, 1) = 5 and v_parts[4] in ('certs', 'photos') and v_company = public.current_company()
       and (public.can_edit_orders(v_company) or public.is_quality(v_company) or coalesce(public.my_factory()::text = v_parts[3], false));
  end if;
  -- 0140's branch, kept: it was added in place, so this full definition carries it on.
  if v_parts[2] = 'buyer-files' then
    return array_length(v_parts, 1) = 4 and v_company = public.current_company()
       and (public.can_edit_buyer_profile(v_company) or coalesce(public.my_buyer()::text = v_parts[3], false));
  end if;
  if v_parts[2] = 'help' then
    return array_length(v_parts, 1) = 4 and v_parts[3] = auth.uid()::text and public.my_role(v_company) is not null;
  end if;
  if v_parts[2] = 'inquiries' then
    return public.can_edit_orders(v_company)
        or (array_length(v_parts, 1) = 4 and public.buyer_may_upload_inquiry(v_company, v_parts[3]::uuid));
  end if;
  if v_parts[3] = 'qc' then
    return public.can_record_qc(v_company);
  end if;
  if v_parts[3] = 'ppm' then
    return array_length(v_parts, 1) = 5 and v_company = public.current_company() and public.can_hold_ppm(v_company);
  end if;
  if v_parts[3] = 'visits' then
    return array_length(v_parts, 1) = 5 and (public.is_quality(v_company) or public.can_edit_orders(v_company));
  end if;
  if v_parts[3] = 'factory' then
    return array_length(v_parts, 1) = 5 and public.factory_owns_line(v_company, v_parts[2]::uuid, v_parts[4]::uuid);
  end if;
  if v_parts[3] = 'samples' then
    return array_length(v_parts, 1) = 5 and (public.can_edit_orders(v_company) or public.buyer_owns_order(v_company, v_parts[2]::uuid));
  end if;
  if v_parts[3] = 'claims' then
    return array_length(v_parts, 1) = 5 and (public.can_edit_orders(v_company) or public.buyer_owns_order(v_company, v_parts[2]::uuid));
  end if;
  if v_parts[3] = 'notes' then
    return array_length(v_parts, 1) = 5 and public.is_member(v_company);
  end if;
  return public.can_edit_orders(v_company);
exception when invalid_text_representation then
  return false;
end $$;

-- As live, with the factory reading the photos and minutes of its own PPMs.
create or replace function public.factory_can_read_photo(p_name text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_parts text[] := string_to_array(p_name, '/');
begin
  if public.my_factory() is null then
    return false;
  end if;
  if v_parts[2] = 'factory-files' then
    return v_parts[1] = public.current_company()::text and v_parts[3] = public.my_factory()::text;
  end if;
  if v_parts[3] in ('styles', 'files') and exists (
      select 1 from public.market_listings m join public.order_lines l on l.id = m.line_id and l.removed_at is null
      where m.closed_at is null and m.company_id = public.current_company() and m.closes_on >= public.india_today()
        and (l.photo_path = p_name
             or exists (select 1 from public.line_files f where f.line_id = l.id and f.path = p_name and f.removed_at is null
                        and f.kind in ('tech_pack', 'cutting')))) then
    return true;
  end if;
  if v_parts[3] = 'files' then
    return exists (select 1 from public.line_files f join public.order_lines l on l.id = f.line_id and l.removed_at is null
                   where f.path = p_name and f.removed_at is null and f.kind in ('tech_pack', 'cutting')
                     and f.company_id = public.current_company() and l.factory_id = public.my_factory());
  end if;
  if v_parts[3] = 'samples' then
    return exists (select 1 from public.sample_rounds r
                   where r.line_id = v_parts[4]::uuid and r.order_id = v_parts[2]::uuid and r.company_id = v_parts[1]::uuid
                     and r.company_id = public.current_company() and r.factory_id = public.my_factory()
                     and (p_name = any (r.answer_photos) or p_name = any (r.photos)));
  end if;
  if v_parts[3] = 'qc' then
    return exists (select 1 from public.qc_photos p
                   join public.qc_checks q on q.id = p.qc_id and q.cancelled_at is null
                   join public.order_lines l on l.id = q.line_id and l.removed_at is null
                   where p.path = p_name and p.removed_at is null and q.company_id = public.current_company()
                     and l.factory_id = public.my_factory());
  end if;
  if v_parts[3] = 'ppm' then
    return exists (select 1 from public.ppm_meetings m
                   where m.id = v_parts[4]::uuid and m.order_id = v_parts[2]::uuid and m.company_id = v_parts[1]::uuid
                     and m.company_id = public.current_company() and m.factory_id = public.my_factory() and m.cancelled_at is null);
  end if;
  if v_parts[3] <> 'factory' then
    return false;
  end if;
  return exists (select 1 from public.order_lines l where l.id = v_parts[4]::uuid and l.order_id = v_parts[2]::uuid
                 and l.company_id = v_parts[1]::uuid and l.company_id = public.current_company() and l.factory_id = public.my_factory());
exception when invalid_text_representation then
  return false;
end $$;

-- ================================================================ not back-demanded
-- Garment styles on open orders whose cutting was due before 7 Dec 2026 and isn't marked done, unless their PP sample
-- was approved on or after that day (then cutting hasn't really started, and the PPM is the right next step).
insert into public.ppm_waivers (line_id, company_id, reason)
select l.id, l.company_id, 'Cutting was due before PPMs began on 7 Dec 2026.'
from public.order_lines l
join public.orders o on o.id = l.order_id and o.removed_at is null and o.status = 'open'
join public.line_stages c on c.line_id = l.id and c.stage = 'cutting' and c.done_on is null and not c.not_needed
where l.removed_at is null and l.product = 'garment' and c.planned_on < date '2026-12-07'
  and not exists (select 1 from public.line_stages p where p.line_id = l.id and p.stage = 'pp_sample' and p.done_on >= date '2026-12-07')
on conflict do nothing;
