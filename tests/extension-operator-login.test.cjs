"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = crypto.randomBytes(32).toString("hex");

test("extension writes use the protected login and fresh branch membership", async (t) => {
  const user = {
    _id: "a".repeat(24),
    license: "b".repeat(24),
    changedPasswordAfter: () => false,
  };
  let branch = "c".repeat(24);
  let current = user;
  const find = require("../api/src/utils/findUserByIdentifier");
  const tenant = require("../api/src/utils/tenant-context");
  const web = require("../api/src/utils/web-pos-registration");
  t.mock.method(find, "findUserByIdentifier", async () => current);
  t.mock.method(tenant, "attachTenantContext", async (req) => {
    req.tenantContext = {
      branchId: branch,
      licenseId: user.license,
      validated: true,
    };
    return req.tenantContext;
  });
  t.mock.method(web, "workingBranch", async () => branch);
  const auth = require("../api/src/middleware/auth");
  const jwt = require("jsonwebtoken");
  const token = jwt.sign(
    { id: user._id, webPosRegistration: "fixture" },
    process.env.JWT_SECRET,
    { expiresIn: 90 },
  );
  const session = {};
  let persisted;
  const login = async (headers) => {
    const req = {
      headers,
      session,
      sessionID: "fixture",
      sessionStore: { get: (id, callback) => callback(null, persisted) },
    };
    let passed = false;
    await auth.protect(req, {}, (err) => {
      if (err) throw err;
      passed = true;
    });
    assert.equal(passed, true);
    return req;
  };
  await assert.rejects(auth.revalidateOperator({ user }), { statusCode: 403 });
  const bearer = await login({ authorization: "Bearer " + token });
  assert.equal(await auth.revalidateOperator(bearer), user);
  assert.equal(JSON.stringify(session).includes(token), false);
  persisted = structuredClone(session);
  const restored = await login({});
  assert.equal(
    auth.operatorLogin(restored).digest,
    auth.operatorLogin(bearer).digest,
  );
  assert.equal(await auth.revalidateOperator(restored), user);
  current = { ...user, isActive: false };
  await assert.rejects(auth.revalidateOperator(restored), { statusCode: 403 });
  current = user;
  persisted.restoredLogin.digest = "0".repeat(64);
  await assert.rejects(auth.revalidateOperator(restored), { statusCode: 403 });
  persisted = structuredClone(session);
  branch = "d".repeat(24);
  await assert.rejects(auth.revalidateOperator(bearer), { statusCode: 403 });
  await assert.rejects(auth.revalidateOperator(restored), { statusCode: 403 });
});
