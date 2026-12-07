import { test } from "node:test";
import assert from "node:assert/strict";
import { fixFor } from "./blocker-fix.ts";

// Every sentence the database stops a factory PO with (0135, 0146 and earlier) has a place it is fixed.
test("every factory PO blocker links to its fix", () => {
  const cases: [string, string][] = [
    ["The buyer's PO isn't on file yet. A factory PO is issued only against a PO received from the buyer.", "/orders/o#details-po"],
    ["The factory's details are not complete yet. Missing: Address. Fill them on the factory's page.", "/factories/f#details"],
    ["The factory's audit SG-FAR-2026-0001 was not approved. No PO until a new audit is approved by the owner.", "/factories/f#audit"],
    ["The factory is approved with conditions for trial POs up to 500 pieces; this PO has 900.", "/factories/f#audit"],
    ["Add the factory's email in PO details first, so the PO can be emailed once it is approved.", "/orders/o/factory-po/f#po-details"],
    ["Add the style photo first: A. The factory works from the picture.", "/orders/o#tna"],
    ["The plan is not complete yet. Missing: A (factory dates: Cutting)", "/orders/o#tna"],
    ["Enter the PO's ship date first.", "/orders/o#details"],
    ["Lock and release this factory's PO first.", "/orders/o/factory-po/f"],
    // Cutting waits for the PPM (0150).
    ["Record the PPM for AV-142 first: cutting is marked done only after the pre-production meeting with the factory.", "/orders/o/ppm"],
    ["Cutting for AV-142 waits on 2 actions agreed at its PPM (SG-PPM-2026-0001): Trims in-house. Tick them done first.", "/orders/o/ppm"],
  ];
  for (const [why, href] of cases) assert.equal(fixFor(why, "o", "f")?.href, href, why);
});
