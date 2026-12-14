import test from "node:test";
import assert from "node:assert/strict";
import { denyReadOnlyAdmin, maskEmail, maskPersonalData, maskPersonalDataForReadOnlyAdmin, maskPhone } from "./readOnlyAdminMiddleware.js";

test("emails and phones are masked", () => {
  assert.equal(maskEmail("mohamedfahadh@gmail.com"), "mo***********@gmail.com");
  assert.equal(maskEmail("ab@x.com"), "ab***@x.com");
  assert.equal(maskPhone("+971 50 123 4567"), "•••• 4567");
  const out = maskPersonalData({ data: { users: [{ name: "A", email: "abcd@ex.com", phone: "0501234567", nested: { email: "zz@ex.com" } }] } });
  assert.equal(out.data.users[0].email, "ab***@ex.com");
  assert.equal(out.data.users[0].phone, "•••• 4567");
  assert.equal(out.data.users[0].nested.email, "zz***@ex.com");
  assert.equal(out.data.users[0].name, "A");
});

test("only read-only admins get masked responses", () => {
  let sent;
  const res = { json: (body) => { sent = body; } };
  maskPersonalDataForReadOnlyAdmin({ user: { role: "admin", adminReadOnly: true } }, res, () => {});
  res.json({ email: "abcd@ex.com" });
  assert.equal(sent.email, "ab***@ex.com");
  const res2 = { json: (body) => { sent = body; } };
  maskPersonalDataForReadOnlyAdmin({ user: { role: "admin", adminReadOnly: false } }, res2, () => {});
  res2.json({ email: "abcd@ex.com" });
  assert.equal(sent.email, "abcd@ex.com");
});

test("read-only admins are refused staff settings", () => {
  let error;
  denyReadOnlyAdmin({ user: { role: "admin", adminReadOnly: true } }, {}, (e) => { error = e; });
  assert.equal(error.statusCode, 403);
  error = "none";
  denyReadOnlyAdmin({ user: { role: "admin", adminReadOnly: false } }, {}, (e) => { error = e; });
  assert.equal(error, undefined);
});
