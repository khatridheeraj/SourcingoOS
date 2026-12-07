import { test } from "node:test";
import assert from "node:assert/strict";
import { mailStall, workingHours } from "./po-mail.ts";

const t = (s: string) => Date.parse(s);
const none = { requestedAt: null, mailedAt: null, lastMailedAt: null, replyAt: null, acceptedAt: null };

test("working hours count only Mon-Sat 9 am to 9 pm IST", () => {
  // Monday 7 Dec 2026, 10:00 to 12:00 IST.
  assert.equal(workingHours(t("2026-12-07T04:30:00Z"), t("2026-12-07T06:30:00Z")), 2);
  // Saturday 20:00 IST to Monday 10:00 IST: 1 hour Saturday, Sunday off, 1 hour Monday.
  assert.equal(workingHours(t("2026-12-05T14:30:00Z"), t("2026-12-07T04:30:00Z")), 2);
  // Night hours don't count.
  assert.equal(workingHours(t("2026-12-07T16:00:00Z"), t("2026-12-07T23:00:00Z")), 0);
});

test("a PO queued for weeks is a stall; one approved an hour ago is not", () => {
  const now = t("2026-12-07T09:00:00Z");
  assert.deepEqual(mailStall({ ...none, requestedAt: "2026-11-12T05:58:59Z" }, now), { kind: "queued", since: "2026-11-12T05:58:59Z" });
  assert.equal(mailStall({ ...none, requestedAt: "2026-12-07T08:00:00Z" }, now), null);
  // Approved Saturday night: Monday morning before 3 working hours is not a stall yet.
  assert.equal(mailStall({ ...none, requestedAt: "2026-12-05T16:00:00Z" }, t("2026-12-07T05:00:00Z")), null);
});

test("follow-ups that stopped are a stall; a reply or acceptance is not", () => {
  const now = t("2026-12-07T09:00:00Z");
  const sent = { ...none, requestedAt: "2026-10-24T09:42:00Z", mailedAt: "2026-10-24T12:48:00Z", lastMailedAt: "2026-11-09T06:40:00Z" };
  assert.equal(mailStall(sent, now)?.kind, "followups");
  assert.equal(mailStall({ ...sent, replyAt: "2026-11-09T08:00:00Z" }, now), null);
  assert.equal(mailStall({ ...sent, acceptedAt: "2026-11-10T08:00:00Z" }, now), null);
  assert.equal(mailStall({ ...sent, lastMailedAt: "2026-12-07T07:30:00Z" }, now), null);
});
