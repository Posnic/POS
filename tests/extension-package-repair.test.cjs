"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {
  publicKey,
  privateKey,
  id,
  version,
  zip,
} = require("./helpers/extension-github-fixture.cjs");

test(
  "offline repair preserves the exact pending package and all branch records",
  { skip: !process.env.MONGOMS_SYSTEM_BINARY },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "review-file-"));
    const saved = process.env;
    process.env = { ...saved, POSNIC_EXTENSIONS_ROOT: root };
    delete process.env.POSNIC_EXTENSION_REVIEWS_FILE;
    t.after(() => {
      process.env = saved;
      fs.rmSync(root, { recursive: true, force: true });
    });
    // This isolated test process substitutes only the bundled issuer public key.
    const storage = require("../src/extension-file");
    const read = storage.readExtensionFile;
    const pinned = path.resolve(__dirname, "../src/extension-signing-key.pub");
    t.mock.method(storage, "readExtensionFile", (file, limit) =>
      file === pinned
        ? publicKey.export({ format: "pem", type: "spki" })
        : read(file, limit),
    );
    const {
      stageExtensionArchive,
    } = require("../api/src/services/extension-installation");
    const {
      initializeInstalledExtensions,
    } = require("../api/src/services/extension-package-loader");
    const { preflight } = require("../api/src/services/extension-preflight");
    const { signReviews } = require("../scripts/sign-extension-reviews.cjs");
    const config = { root, publicKey };
    const bytes = await zip();
    const { sha256, packageDigest } = await stageExtensionArchive(
      bytes,
      config,
    );
    fs.writeFileSync(path.join(root, id, "current"), version);
    const now = Date.now();
    const issue = (time, decision) =>
      signReviews({
        now: time,
        privateKey,
        publicKey,
        loadArchive: () => bytes,
        document: {
          kind: "posnic-extension-reviews-v2",
          expiresAt: new Date(now + 60000).toISOString(),
          releases: [
            {
              id,
              version,
              sha256,
              packageDigest,
              source: "archive",
              ...decision,
            },
          ],
        },
      });
    const approved = await issue(now - 2, {
      status: "approved",
      execution: "trusted-node-v1",
    });
    const blocked = await issue(now - 1, { status: "blocked" });
    const file = (process.env.POSNIC_EXTENSION_REVIEWS_FILE = path.join(
      root,
      "approvals.json",
    ));
    const write = (envelope) =>
      fs.writeFileSync(file, JSON.stringify(envelope));
    write(approved);
    const { MongoClient, ObjectId } = require("mongodb");
    const { MongoMemoryServer } = require("mongodb-memory-server");
    const server = await MongoMemoryServer.create();
    let client;
    t.after(async () => {
      await client?.close();
      await server.stop();
    });
    client = await MongoClient.connect(server.getUri());
    const db = client.db("repair");
    const {
      repairCurrent,
    } = require("../api/src/services/extension-package-repair");
    const {
      loadVerifiedDirectory,
    } = require("../api/src/services/extension-package-loader");
    const { digest } = require("../src/extension-access-policy");
    const directory = path.join(root, id);
    const versions = path.join(directory, "versions");
    const target = path.join(versions, version);
    const worker = path.join(target, "worker.js");
    const original = fs.readFileSync(worker);
    const policyDigest = digest(
      loadVerifiedDirectory(target, publicKey).descriptor.accessPolicy,
    );
    const shops = [1, 2].map(() => ({
      license: new ObjectId(),
      branch_id: new ObjectId(),
      extensionId: id,
    }));
    const installs = db.collection("extension_installations");
    const namespaces = db.collection("extension_namespaces");
    for (const shop of shops) {
      await db
        .collection("branches")
        .insertOne({ _id: shop.branch_id, license: shop.license });
      await installs.insertOne({
        ...shop,
        enabled: true,
        version,
        packageDigest,
        accessRevision: 1,
        accessConsent: {
          packageDigest,
          policyDigest,
          permissions: ["orders.read"],
          archiveReview: { sha256, status: "approved" },
        },
      });
    }
    const pending = {
      extensionVersion: version,
      packageDigest,
      operationId: "synthetic-sale",
      phase: "planned",
    };
    await namespaces.insertOne({
      ...shops[0],
      pending,
      data: { retained: true },
      revision: 7,
    });
    await db
      .collection("extension_payments")
      .insertOne({ ...shops[0], status: "unknown", amount: 419 });
    const records = () =>
      Promise.all(
        [installs, namespaces, db.collection("extension_payments")].map((c) =>
          c.find().sort({ _id: 1 }).toArray(),
        ),
      );
    const before = await records();
    const repair = (overrides = {}) =>
      repairCurrent({ ...config, db, bytes, id, packageDigest, ...overrides });
    const mismatch = { code: "extension_repair_mismatch" };
    assert.equal((await repair()).repaired, false);
    const boot = await initializeInstalledExtensions(config);
    try {
      await assert.rejects(repair(), { code: "extension_runtime_in_use" });
    } finally {
      await boot.release();
    }
    fs.writeFileSync(worker, "damaged");
    await assert.rejects(stageExtensionArchive(bytes, config), {
      code: "extension_hash_invalid",
    });
    await assert.rejects(repair({ bytes: await zip(version, true) }), mismatch);
    await assert.rejects(repair({ packageDigest: "a".repeat(64) }), mismatch);
    const archive = path.join(root, "original.zip");
    fs.writeFileSync(archive, bytes);
    // A separate CLI process has the real bundled issuer and must refuse the
    // synthetic issuer, even though the publisher's signature is valid.
    const cli = require("node:child_process").spawnSync(
      process.execPath,
      [
        "api/scripts/extensions.cjs",
        "repair-current",
        id,
        packageDigest,
        archive,
      ],
      {
        windowsHide: true,
        encoding: "utf8",
        timeout: 15000,
        env: {
          ...process.env,
          POSNIC_ENV_FILE: path.join(root, "no-env"),
          MONGODB_URI: server.getUri("repair"),
          POSNIC_EXTENSIONS_PUBLIC_KEY: publicKey.export({
            format: "pem",
            type: "spki",
          }),
        },
      },
    );
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /extension_review_unavailable/);
    assert.equal(cli.stderr.includes(root), false);
    assert.equal(cli.stderr.includes(server.getUri("repair")), false);
    assert.equal(fs.readFileSync(worker, "utf8"), "damaged");
    const receipt = path.join(
      directory,
      ".archive-receipts",
      packageDigest,
      sha256,
    );
    fs.unlinkSync(receipt);
    await assert.rejects(repair(), { code: "extension_review_changed" });
    assert.equal(fs.existsSync(receipt), false);
    fs.writeFileSync(receipt, Buffer.alloc(0));
    const marker = path.join(path.dirname(receipt), "gateway-" + sha256);
    fs.mkdirSync(marker);
    await assert.rejects(repair(), mismatch);
    fs.rmdirSync(marker);
    const assignments = db.collection("extension_device_assignments");
    const assigned = await assignments.insertOne({
      ...shops[1],
      mode: "required",
      state: "quarantined",
      packageDigest,
    });
    await assert.rejects(repair(), { code: "extension_version_quarantined" });
    await assignments.deleteOne({ _id: assigned.insertedId });
    const save = fs.writeFileSync;
    const full = t.mock.method(fs, "writeFileSync", (dest, ...args) => {
      if (typeof dest === "number")
        throw Object.assign(Error("simulated full disk"), { code: "ENOSPC" });
      return save(dest, ...args);
    });
    try {
      await assert.rejects(repair(), { code: "ENOSPC" });
    } finally {
      full.mock.restore();
    }
    assert.equal(
      fs.readdirSync(root).some((name) => name.startsWith(".staging-")),
      false,
    );
    assert.equal(fs.readFileSync(worker, "utf8"), "damaged");
    const queue = path.join(root, ".activation-request.json");
    fs.writeFileSync(queue, "{}");
    await assert.rejects(repair(), mismatch);
    fs.unlinkSync(queue);
    await installs.updateOne(shops[1], {
      $set: { "accessConsent.revoked": true },
    });
    await assert.rejects(repair(), mismatch);
    await installs.updateOne(shops[1], {
      $unset: { "accessConsent.revoked": 1 },
    });
    await namespaces.updateOne(shops[0], {
      $set: { "pending.packageDigest": "b".repeat(64) },
    });
    await assert.rejects(repair(), mismatch);
    await namespaces.updateOne(shops[0], {
      $set: { "pending.packageDigest": packageDigest },
    });
    assert.equal(fs.readFileSync(worker, "utf8"), "damaged");
    const rename = fs.renameSync;
    const fault = t.mock.method(fs, "renameSync", (from, to) => {
      if (to === target)
        throw Object.assign(Error("simulated interruption"), { code: "EIO" });
      return rename(from, to);
    });
    try {
      await assert.rejects(repair(), { code: "EIO" });
    } finally {
      fault.mock.restore();
    }
    assert.equal(fs.existsSync(target), false);
    const retained = fs
      .readdirSync(versions)
      .filter((n) => n.startsWith(".damaged-"));
    assert.equal(retained.length, 1);
    assert.equal(
      fs.readFileSync(path.join(versions, retained[0], "worker.js"), "utf8"),
      "damaged",
    );
    assert.deepEqual(await records(), before);
    const retry = await repair();
    assert.equal(retry.repaired, true);
    assert.deepEqual(fs.readFileSync(worker), original);
    assert.equal((await repair()).repaired, false);
    assert.equal(preflight(config).ready, true);
    assert.deepEqual(await records(), before);
    const restarted = await initializeInstalledExtensions(config);
    try {
      assert.deepEqual(restarted.loaded, [id]);
    } finally {
      await restarted.release();
    }
    fs.writeFileSync(worker, "more damage");
    const replaced = await repair();
    assert.equal(replaced.repaired, true);
    assert.equal(
      fs.readFileSync(
        path.join(versions, replaced.retained, "worker.js"),
        "utf8",
      ),
      "more damage",
    );
    assert.deepEqual(fs.readFileSync(worker), original);
    fs.writeFileSync(worker, "second damage");
    write(blocked);
    await assert.rejects(repair(), /approval|withdrawn|review/i);
    assert.equal(fs.readFileSync(worker, "utf8"), "second damage");
    assert.deepEqual(await records(), before);
    assert.equal(
      fs.readFileSync(path.join(directory, "current"), "utf8"),
      version,
    );
    assert.equal(fs.existsSync(path.join(directory, "previous")), false);
    t.diagnostic(
      "Two shops, one pending command and one uncertain payment unchanged through interrupted repair, retry, restart and withdrawal.",
    );
  },
);
