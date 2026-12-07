-- The owner accepts a factory with papers pending (7 Dec 2026). Dheeraj: "give me the primary permission to accept
-- any factory with pending onboarding documents, and also to give a temporary extension for 15 days in case of
-- emergencies." SO-0025's factory POs sat in Your approvals because two factories' details were not complete.
--
-- Only the owner can do it, with a reason, and it is recorded (the activity log attaches itself to the new table):
--   * accept_factory_pending(factory, reason, days): days = 15 is the emergency extension, which ends by itself on
--     the 15th day; days = null accepts the factory until every item is in. Giving it again extends it.
--   * end_factory_pending(factory): takes it back at once.
-- While it holds, factory_kyc_blocker() lets the factory's POs go for approval and be approved. Nothing else is
-- waived: factory_gaps() still lists every missing item on every screen, the factory's email must still be a real
-- one (po_send_blocker), and the audit gate (factory_audit_blocker) still stops a factory whose audit was not approved.
-- Additive: one table, three functions, factory_kyc_blocker replaced (same arguments, its sentence unchanged).

create table public.factory_kyc_waivers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id),
  factory_id uuid not null references public.factories (id),
  reason text not null check (length(btrim(reason)) between 5 and 300),
  -- The last day it holds (India time); null: until every item is in.
  until_on date,
  -- What was missing when the owner accepted, for the record.
  missing text[] not null default '{}',
  granted_by uuid not null,
  granted_at timestamptz not null default now(),
  ended_at timestamptz,
  ended_by uuid,
  ended_how text check (ended_how in ('extended', 'taken_back')),
  check ((ended_at is null) = (ended_how is null))
);
create unique index factory_kyc_waivers_open on public.factory_kyc_waivers (factory_id) where ended_at is null;

alter table public.factory_kyc_waivers enable row level security;
revoke all on public.factory_kyc_waivers from anon, authenticated;
grant select on public.factory_kyc_waivers to authenticated;
-- The whole team sees it (the missing items stay their work); factory logins and buyers never do.
create policy factory_kyc_waivers_read on public.factory_kyc_waivers for select to authenticated using (public.is_member(company_id));

-- Whether the owner's acceptance holds today (India's date: the 15th day is the last).
create or replace function public.factory_kyc_waived(p_factory uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.factory_kyc_waivers w
    where w.factory_id = p_factory and w.ended_at is null
      and (w.until_on is null or w.until_on >= public.india_today()))
$$;
revoke execute on function public.factory_kyc_waived(uuid) from public, anon;
grant execute on function public.factory_kyc_waived(uuid) to authenticated;

-- As 0135, plus: nothing stops the PO while the owner's acceptance holds.
create or replace function public.factory_kyc_blocker(p_factory uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when cardinality(g.missing) > 0 and not public.factory_kyc_waived(p_factory) then
    'The factory''s details are not complete yet. Missing: ' || array_to_string(g.missing, ', ')
    || '. Fill them on the factory''s page, or send the factory its link to fill them.' end
  from public.factory_gaps(p_factory) g
$$;

create function public.accept_factory_pending(p_factory uuid, p_reason text, p_days integer) returns date
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid;
  v_missing text[];
  v_until date;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  select company_id into v_company from public.factories where id = p_factory;
  if v_company is null or v_company <> public.current_company() or not public.is_owner(v_company) then
    raise exception 'Only the owner can accept a factory with papers pending.';
  end if;
  if p_days is not null and p_days <> 15 then
    raise exception 'The extension is 15 days. Give it again when it ends, if you need more.';
  end if;
  if length(v_reason) < 5 then
    raise exception 'Say in a few words why, for the record.';
  end if;
  if length(v_reason) > 300 then
    raise exception 'Keep the reason under 300 letters.';
  end if;
  select g.missing into v_missing from public.factory_gaps(p_factory) g;
  if coalesce(cardinality(v_missing), 0) = 0 then
    raise exception 'Nothing is missing: this factory is ready for POs already.';
  end if;
  v_until := case when p_days is null then null else public.india_today() + (p_days - 1) end;
  update public.factory_kyc_waivers set ended_at = now(), ended_by = auth.uid(), ended_how = 'extended'
  where factory_id = p_factory and ended_at is null;
  insert into public.factory_kyc_waivers (company_id, factory_id, reason, until_on, missing, granted_by)
  values (v_company, p_factory, v_reason, v_until, v_missing, auth.uid());
  return v_until;
end $$;
revoke execute on function public.accept_factory_pending(uuid, text, integer) from public, anon;
grant execute on function public.accept_factory_pending(uuid, text, integer) to authenticated;

create function public.end_factory_pending(p_factory uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_company uuid;
begin
  select company_id into v_company from public.factories where id = p_factory;
  if v_company is null or v_company <> public.current_company() or not public.is_owner(v_company) then
    raise exception 'Only the owner can take back an acceptance.';
  end if;
  update public.factory_kyc_waivers set ended_at = now(), ended_by = auth.uid(), ended_how = 'taken_back'
  where factory_id = p_factory and ended_at is null;
end $$;
revoke execute on function public.end_factory_pending(uuid) from public, anon;
grant execute on function public.end_factory_pending(uuid) to authenticated;
