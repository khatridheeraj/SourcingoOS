import assert from "node:assert/strict";
import { test } from "node:test";
import { baseStyle, deliveryByLine, evenLots, lotProblem, splitSizes } from "./lots.ts";

test("a lot's name gives back the style the buyer ordered", () => {
  assert.equal(baseStyle("AV-142 Lot 2"), "AV-142");
  assert.equal(baseStyle("AV-142 Lot 12"), "AV-142");
  assert.equal(baseStyle("AV-142"), "AV-142");
  assert.equal(baseStyle("Lot 2 Kurta"), "Lot 2 Kurta");
});

test("a new split starts from equal lots, odd pieces first", () => {
  assert.deepEqual(evenLots(500, 2), [250, 250]);
  assert.deepEqual(evenLots(501, 2), [251, 250]);
  assert.deepEqual(evenLots(500, 3), [167, 167, 166]);
});

test("the lots must add up to the style", () => {
  const lot = (qty: string, ship_date = "") => ({ qty, ship_date });
  assert.equal(lotProblem(500, [lot("250"), lot("250")]), "");
  assert.equal(lotProblem(500, [lot("300"), lot("200", "2026-12-30")]), "");
  assert.equal(lotProblem(500, [lot("500")]), "Split into at least two lots.");
  assert.equal(lotProblem(500, [lot("250"), lot("")]), "Give Lot 2 its pcs.");
  assert.equal(lotProblem(500, [lot("250"), lot("0")]), "Give Lot 2 its pcs.");
  assert.equal(lotProblem(500, [lot("250"), lot("200")]), "50 pcs still to place in a lot.");
  assert.equal(lotProblem(500, [lot("250"), lot("300")]), "50 pcs too many: the lots must add up to 500.");
  assert.equal(lotProblem(800, [lot("400"), lot("300")], "m"), "100 m still to place in a lot.");
});

test("sizes are shared so every lot and every size still adds up", () => {
  const sizes = { S: 125, M: 250, L: 125 };
  for (const lots of [[250, 250], [300, 200], [167, 167, 166], [499, 1], [100, 150, 250]]) {
    const out = splitSizes(sizes, lots)!;
    assert.equal(out.length, lots.length);
    out.forEach((o, i) => assert.equal(Object.values(o).reduce((a, n) => a + n, 0), lots[i], `lot ${i + 1} of ${lots}`));
    for (const [k, n] of Object.entries(sizes)) assert.equal(out.reduce((a, o) => a + (o[k] ?? 0), 0), n, `${k} of ${lots}`);
  }
  // Even halves keep the ratio exactly.
  assert.deepEqual(splitSizes({ S: 100, M: 200, L: 200 }, [250, 250]), [{ S: 50, M: 100, L: 100 }, { S: 50, M: 100, L: 100 }]);
  // The ratio holds to within a piece.
  const [a] = splitSizes(sizes, [300, 200])!;
  assert.ok(Math.abs(a.S - 75) <= 1 && Math.abs(a.M - 150) <= 1 && Math.abs(a.L - 75) <= 1);
});

test("sizes that don't add up to the pieces are not shared", () => {
  assert.equal(splitSizes({ S: 100, M: 100 }, [250, 250]), null);
  assert.equal(splitSizes({}, [250, 250]), null);
  assert.equal(splitSizes(null, [250, 250]), null);
});

test("a factory PO with lots names each lot's delivery day", () => {
  assert.equal(deliveryByLine([{ style: "AV-150" }, { style: "AV-151", ship_date: null }], "2026-12-20", 7), null);
  assert.equal(deliveryByLine([{ style: "AV-150 Lot 1" }, { style: "AV-150 Lot 2", ship_date: "2027-01-10" }], "2026-12-20", 7),
    "AV-150 Lot 1 13/12/26; AV-150 Lot 2 03/01/27");
  assert.equal(deliveryByLine([{ style: "A", ship_date: "2026-12-30" }], null, null), "A 30/12/26");
});
