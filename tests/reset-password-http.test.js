const fs = require("fs");
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const apiRequire = require("node:module").createRequire(
  require.resolve("../api/src/controllers/users.controller"),
);
const recovery = apiRequire("../utils/password-recovery");
const express = apiRequire("express");
function request(app) {
  return Object.fromEntries(
    ["get", "post", "put"].map((method) => [
      method,
      (path) => {
        const send = async (body) => {
          const server = app.listen(0, "127.0.0.1");
          await new Promise((resolve) => server.once("listening", resolve));
          try {
            const result = await fetch(
              "http://127.0.0.1:" + server.address().port + path,
              {
                method: method.toUpperCase(),
                headers: { "Content-Type": "application/json" },
                ...(body ? { body: JSON.stringify(body) } : {}),
              },
            );
            return { status: result.status, body: await result.json() };
          } finally {
            await new Promise((resolve) => server.close(resolve));
          }
        };
        return method === "get" ? send() : { send };
      },
    ]),
  );
}
const bcrypt = apiRequire("bcryptjs");
const source = fs.readFileSync(
  require.resolve("../api/src/controllers/users.controller"),
  "utf8",
);
const start = source.indexOf("  async updateNewPassword(req, res)");
const end = source.indexOf("\n  /**", start);
const method = vm.runInNewContext(
  "({" + source.slice(start, end) + "}).updateNewPassword",
  { bcrypt, Buffer, Date, Math, console, require: apiRequire },
);
async function fixture(expired = false) {
  const record = {
    _id: "test-only-user",
    userkey: "test-only-reset-key",
    email: "owner@example.test",
    license: "synthetic-shop",
    password: await bcrypt.hash(
      Buffer.from("Old@Password1").toString("base64"),
      4,
    ),
    authVersion: 0,
  };
  const { token, record: challenge } = recovery.issue(record);
  if (expired) challenge.expiresAt = new Date(Date.now() - 1000);
  record.passwordRecovery = challenge;
  const model = {
    findOne: (query) => ({
      select: () => ({
        lean: async () =>
          query["passwordRecovery.digest"] === record.passwordRecovery?.digest
            ? { ...record }
            : null,
      }),
    }),
    updateOne: async (query, update) => {
      if (
        query._id !== record._id ||
        query.email !== record.email ||
        query.license !== record.license ||
        query.authVersion !== record.authVersion ||
        query["passwordRecovery.digest"] !== record.passwordRecovery?.digest ||
        !(record.passwordRecovery.expiresAt > query["passwordRecovery.expiresAt"].$gt)
      )
        return { matchedCount: 0 };
      Object.assign(record, update.$set);
      record.authVersion += update.$inc.authVersion;
      for (const key of Object.keys(update.$unset)) delete record[key];
      return { matchedCount: 1 };
    },
  };
  const controller = new Proxy(
    { userModel: model, updateNewPassword: method },
    {
      get: (target, key) =>
        target[key] || ((_req, res) => res.json({ ok: true })),
    },
  );
  const validation = require("../api/src/middleware/users.validation");
  const pass = (_req, _res, next) => next();
  const context = {
    module: { exports: {} },
    require: (name) => {
      if (name === "express") return express;
      if (name.includes("controllers/users.controller")) return controller;
      if (name.includes("users.validation")) return validation;
      if (name.includes("auth-rate-limit"))
        return { loginLimiter: pass, registerLimiter: pass, passwordResetLimiter: pass };
      if (name.includes("demo-mode")) return { demoGuard: pass };
      if (name === "../middleware/auth")
        return {
          protect: (_req, res) =>
            res.status(401).json({ error: "login required" }),
        };
      if (name.includes("upload")) return { single: () => pass };
      if (name === "mongodb") return apiRequire("mongodb");
      throw Error("Unexpected dependency: " + name);
    },
  };
  vm.runInNewContext(
    fs.readFileSync(require.resolve("../api/src/routes/users.routes"), "utf8"),
    context,
  );
  const app = express();
  app.use(express.json());
  app.use("/users", context.module.exports);
  return { app, record, token };
}
for (const verb of ["post", "put"])
  test("signed-out " + verb + " resets once and rejects replay", async () => {
    const { app, record, token } = await fixture();
    const body = {
      forgot_key_value: token,
      update_new_password: "New@Password2",
      retype_new_password: "New@Password2",
    };
    const response = await request(app)
      [verb]("/users/updateNewPassword")
      .send(body);
    assert.equal(response.status, 200);
    assert.equal(response.body.type, "success");
    assert.equal(
      await bcrypt.compare(
        Buffer.from("New@Password2").toString("base64"),
        record.password,
      ),
      true,
    );
    assert.equal(
      await bcrypt.compare(
        Buffer.from("Old@Password1").toString("base64"),
        record.password,
      ),
      false,
    );
    assert.equal(record.authVersion, 1);
    assert.equal(record.passwordRecovery, undefined);
    const replay = await request(app)
      [verb]("/users/updateNewPassword")
      .send(body);
    assert.notEqual(replay.body.type, "success");
    assert.equal((await request(app).get("/users/me")).status, 401);
  });
test("expired and missing reset keys cannot change the password", async () => {
  const { app, record, token } = await fixture(true);
  const before = record.password;
  for (const key of ["", token, "wrong-key"]) {
    const r = await request(app)
      .put("/users/updateNewPassword")
      .send({
        forgot_key_value: key,
        update_new_password: "New@Password2",
        retype_new_password: "New@Password2",
      });
    assert.notEqual(r.body.type, "success");
    assert.equal(record.password, before);
  }
});

test("repository reset uses service argument order and advances password sync revision once", async () => {
  const code = fs.readFileSync(
    require.resolve("../api/src/repositories/user.repository"),
    "utf8",
  );
  const begin = code.indexOf("  async updateUserPassword(");
  const finish = code.indexOf("\n  // Collection access", begin);
  const reset = vm.runInNewContext(
    "({" + code.slice(begin, finish) + "}).updateUserPassword",
    { bcrypt, Buffer, Date, Math },
  );
  const record = {
    _id: "fixture",
    userkey: "fixture-key",
    expire_date: new Date(Date.now() + 600000),
    password: await bcrypt.hash("old-fixture", 4),
  };
  let writes = 0;
  const receiver = {
    userModel: {
      findOne: (query) => ({
        select: () => ({
          lean: async () =>
            query["passwordRecovery.digest"] === record.passwordRecovery?.digest
            ? { ...record }
            : null,
        }),
      }),
      updateOne: async (query, update) => {
        assert.equal(query._id, record._id);
        assert.ok(query.expire_date.$gt instanceof Date);
        assert.ok(update.$set.passwordChangedAt instanceof Date);
        assert.ok(update.$set.updated_date instanceof Date);
        assert.equal(update.$inc.authVersion, 1);
        assert.ok(Object.hasOwn(update.$unset, "expire_date"));
        writes++;
        Object.assign(record, update.$set);
        delete record.expire_date;
        return { matchedCount: 1 };
      },
    },
  };
  assert.equal(
    (
      await reset.call(
        receiver,
        "fixture-key",
        "New@Password2",
        "New@Password2",
      )
    ).status,
    "success",
  );
  assert.ok(
    await bcrypt.compare(
      Buffer.from("New@Password2").toString("base64"),
      record.password,
    ),
  );
  assert.notEqual(
    (
      await reset.call(
        receiver,
        "fixture-key",
        "New@Password2",
        "New@Password2",
      )
    ).status,
    "success",
  );
  record.userkey = "expired-fixture";
  record.expire_date = new Date(Date.now() - 1000);
  assert.notEqual(
    (
      await reset.call(
        receiver,
        record.userkey,
        "New@Password3",
        "New@Password3",
      )
    ).status,
    "success",
  );
  assert.equal(writes, 1);
});
