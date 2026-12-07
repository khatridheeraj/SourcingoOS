import { test } from "node:test";
import assert from "node:assert/strict";
import { bankOfIfsc, type CheckFactory, factoryChecks } from "./factory-checks.ts";

const base: CheckFactory = { id: "a", name: "Pradhan Fabrics", email: null, phone: null, gstin: null, pan: null, state: null, bank_name: null, bank_ifsc: null, pay_days: null };
const ctx = (fs: CheckFactory[], papers: { factory_id: string; kind: string; print: string | null }[] = []) =>
  ({ factories: fs, papers, teamEmails: ["merchandiser@sourcingo.in"], teamDomains: ["sourcingo.in"] });

test("a clean factory has nothing to check", () => {
  const f = { ...base, email: "damrujaipur@gmail.com", phone: "9799943047", gstin: "08CDEPR4017F1ZN", pan: "CDEPR4017F", state: "Rajasthan",
    bank_name: "ICICI Bank", bank_ifsc: "ICIC0006780", pay_days: 60 };
  assert.deepEqual(factoryChecks(f, ctx([f])), []);
});

test("the live 7 Dec case: team inbox, 1 day terms, a branch as the bank, one photo as every paper", () => {
  const f = { ...base, email: "Merchandiser@sourcingo.in", pay_days: 1, bank_name: "Jaisinghpura- JPR", bank_ifsc: "HDFC0003407" };
  const g = { ...base, id: "b", name: "Shri Sita Ram" };
  const papers = ["gst", "pan", "cheque", "agreement"].flatMap((k) => [{ factory_id: "a", kind: k, print: "x:86204" }, { factory_id: "b", kind: k, print: "x:86204" }]);
  const out = factoryChecks(f, ctx([f, g], papers));
  assert.match(out[0], /our own team's inbox/);
  assert.match(out[1], /1 day/);
  assert.match(out[2], /Jaisinghpura- JPR.*HDFC Bank/);
  assert.match(out[3], /GST certificate, PAN card, Cancelled cheque and Signed vendor agreement are one and the same file/);
  assert.match(out[4], /same file as a paper of Shri Sita Ram/);
});

test("an email or mobile shared by two factories", () => {
  const a = { ...base, email: "vidhi@gmail.com", phone: "+91 98290 12345" };
  const b = { ...base, id: "b", name: "Ritika Traders", email: "VIDHI@gmail.com", phone: "098290 12345" };
  const out = factoryChecks(a, ctx([a, b]));
  assert.match(out[0], /Ritika Traders has the same email/);
  assert.match(out[1], /Ritika Traders has the same mobile/);
});

test("GSTIN against state and PAN", () => {
  const f = { ...base, gstin: "08ABDFK7531J1Z4", pan: "ABDFK7531K", state: "Haryana" };
  const out = factoryChecks(f, ctx([f]));
  assert.match(out[0], /from Rajasthan, but its state says Haryana/);
  assert.match(out[1], /doesn't match its GSTIN/);
});

test("banks from IFSC", () => {
  assert.equal(bankOfIfsc("sbin0001234"), "State Bank of India");
  assert.equal(bankOfIfsc("ZZZZ0001234"), null);
  const f = { ...base, bank_name: "SBI", bank_ifsc: "SBIN0001234" };
  assert.deepEqual(factoryChecks(f, ctx([f])), []);
});
