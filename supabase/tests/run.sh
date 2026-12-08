#!/usr/bin/env bash
# Applies every migration to a fresh database and runs the rule tests.
# Usage: PGHOST=... PGUSER=... supabase/tests/run.sh
set -euo pipefail
cd "$(dirname "$0")/.."
db="sourcingo_test_$$"
psql -q -d postgres -c "create database $db"
trap 'psql -q -d postgres -c "drop database if exists $db" >/dev/null' EXIT
psql -q -d "$db" -v ON_ERROR_STOP=1 -f tests/stub_auth.sql
for f in migrations/*.sql; do psql -q -d "$db" -v ON_ERROR_STOP=1 -f "$f"; done
# Each test file runs on its own fresh copy, so one file's data can't hide another's mistakes.
for t in tests/rules.sql tests/payments.sql tests/tally.sql tests/incoming.sql tests/dispatch.sql tests/ai_key.sql tests/dispatch_tally.sql tests/activity.sql tests/full_test.sql tests/portals.sql tests/next_round.sql tests/markers.sql tests/app_fixes.sql tests/money_fixes.sql tests/order_lifecycle.sql tests/glitches.sql tests/money_cleanup.sql tests/order_entry.sql tests/team_help.sql tests/early_version.sql tests/goods_challan.sql tests/inbox_own_mail.sql tests/system_recheck.sql tests/factory_bills.sql tests/samples.sql tests/quick_work.sql tests/po_files.sql tests/factory_po_format.sql tests/factory_po_acceptance.sql tests/fabric_styles.sql tests/delete_po.sql tests/ship_date_moves.sql tests/buyer_links.sql tests/one_invoice_many_parts.sql tests/orders_close_themselves.sql tests/see_what_they_see.sql tests/factory_po_panel.sql tests/factory_money.sql tests/order_talk.sql tests/packing_list.sql tests/factory_claims.sql tests/qc_defects.sql tests/factory_qc.sql tests/buyer_money.sql tests/buyer_messages.sql tests/buyer_sends_po.sql tests/factory_piece_counts.sql tests/factory_date_asks.sql tests/factory_goods_ready.sql tests/factory_record.sql tests/guarantee.sql tests/milestones.sql tests/money_views.sql tests/shipment_tracking.sql tests/factory_market.sql tests/website.sql tests/buyer_updates.sql tests/buyer_people.sql tests/export.sql tests/buyer_styles.sql tests/buyer_from_inquiry.sql tests/factory_certs_capacity.sql tests/defects_ratings.sql tests/factory_onboarding.sql tests/bell_permissions.sql tests/backups.sql tests/buyer_details.sql tests/eway_threshold.sql tests/qc_reports.sql tests/factory_audits.sql tests/qc_switch.sql tests/production_lots.sql tests/ppm.sql tests/factory_kyc_waiver.sql tests/one_bill_many_orders.sql; do
  psql -q -d postgres -c "create database ${db}_t template $db"
  psql -q -d "${db}_t" -v ON_ERROR_STOP=1 -o /dev/null -f "$t"
  psql -q -d postgres -c "drop database ${db}_t"
done
echo "All database rule tests passed."
