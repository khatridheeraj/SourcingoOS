-- A factory PO goes to the owner for approval even when the factory's details or papers are not complete (24 Dec 2026).
-- Dheeraj: "Please remove the compulsory factory details, as I'm unable to proceed further with PO release. It should
-- need my permission to start such a factory with some missing details."
--
-- Before: po_send_blocker refused "Send PO for approval" until factory_gaps() was empty, so the team could not even ask.
-- Now:
--   * po_send_blocker no longer checks the factory's details. The style photos, the factory's email and the audit gate
--     (factory_audit_blocker) still stop it, as before.
--   * Approving still needs every detail in, or the owner's permission: release_factory_po is unchanged and still
--     refuses on factory_kyc_blocker, which the owner's acceptance (0151, factory_kyc_waived) lifts.
--   * po_approve_blocker(order, factory): everything that stops the owner's approval, in one sentence, for the screens.
--   * release_factory_po_pending(order, factory, reason, days): the owner's permission and the approval in one go
--     (accept_factory_pending, then release_factory_po), both or neither. days = 15 (emergency) or null (until in).
-- Additive: po_send_blocker replaced (same arguments), two new functions.

create or replace function public.po_send_blocker(p_order uuid, p_factory uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_missing text;
begin
  select string_agg(style, ', ' order by position) into v_missing from public.order_lines
  where order_id = p_order and factory_id = p_factory and removed_at is null and photo_path is null;
  if v_missing is not null then
    return 'Add the style photo first: ' || v_missing || '. The factory works from the picture.';
  end if;
  if not exists (select 1 from public.factories where id = p_factory and email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$') then
    return 'Add the factory''s email in PO details first, so the PO can be emailed once it is approved.';
  end if;
  return public.factory_audit_blocker(p_factory, public.factory_po_pieces(p_order, p_factory));
end $$;

create or replace function public.po_approve_blocker(p_order uuid, p_factory uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(public.release_blocker(p_order, p_factory), public.po_send_blocker(p_order, p_factory), public.factory_kyc_blocker(p_factory))
$$;
revoke execute on function public.po_approve_blocker(uuid, uuid) from public, anon;
grant execute on function public.po_approve_blocker(uuid, uuid) to authenticated;

create or replace function public.release_factory_po_pending(p_order uuid, p_factory uuid, p_reason text, p_days integer) returns date
language plpgsql security definer set search_path = '' as $$
declare
  v_until date;
begin
  if public.factory_kyc_blocker(p_factory) is not null then
    v_until := public.accept_factory_pending(p_factory, p_reason, p_days);
  end if;
  perform public.release_factory_po(p_order, p_factory);
  return v_until;
end $$;
revoke execute on function public.release_factory_po_pending(uuid, uuid, text, integer) from public, anon;
grant execute on function public.release_factory_po_pending(uuid, uuid, text, integer) to authenticated;
