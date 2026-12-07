// Where each blocker is fixed. Every reason the database gives for stopping a factory PO (po_send_blocker,
// release_blocker, factory_kyc_blocker, factory_audit_blocker, po_mail_blocker) comes with a link straight to the
// place it is fixed, on every screen that shows it: the order page's next step, the Start production sheet, the
// PO page, Home and Your approvals. A new blocker sentence gets its line here and in blocker-fix.test.ts.
export type Fix = { href: string; label: string };

export function fixFor(error: string, orderId: string, factoryId?: string | null): Fix | null {
  if (/buyer's PO isn't on file/i.test(error)) return { href: `/orders/${orderId}#details-po`, label: "Add the buyer's PO" };
  if (/factory's details are not complete/i.test(error)) return factoryId ? { href: `/factories/${factoryId}#details`, label: "Add the factory's details" } : { href: "/factories", label: "Open Factories" };
  if (/factory's audit|approved with conditions/i.test(error)) return factoryId ? { href: `/factories/${factoryId}#audit`, label: "Open the audit" } : { href: "/factories/onboarding", label: "Open Onboarding" };
  if (/factory's email/i.test(error)) return factoryId ? { href: `/orders/${orderId}/factory-po/${factoryId}#po-details`, label: "Add the factory's email" } : { href: "/factories", label: "Open Factories" };
  if (/style photo first/i.test(error)) return { href: `/orders/${orderId}#tna`, label: "Add the photos" };
  if (/^Not ready to approve yet|plan is not complete|factory rate/i.test(error)) return { href: `/orders/${orderId}#tna`, label: "Open the plan" };
  if (/ship date first/i.test(error)) return { href: `/orders/${orderId}#details`, label: "Set the ship date" };
  // Cutting waits for the pre-production meeting (0150): record it, or tick off the actions agreed at it.
  if (/agreed at (its|the) PPM/i.test(error)) return { href: `/orders/${orderId}/ppm`, label: "Open the PPM actions" };
  if (/PPM for .+ first|pre-production meeting \(PPM\)/i.test(error)) return { href: `/orders/${orderId}/ppm`, label: "Record the PPM" };
  if (/Lock and release/i.test(error) && factoryId) return { href: `/orders/${orderId}/factory-po/${factoryId}`, label: "Open the PO" };
  return null;
}
