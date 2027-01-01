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
  "offline and paired repair preserve the exact pending package and all branch records",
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
    const gateway = "https://synthetic.example.test";
    const catalogue = gateway + "/v1/extension-releases/catalogue";
    const bundle =
      gateway + "/v1/extension-releases/" + id + "/" + sha256 + "/bundle";
    const cloud = path.join(root, "paired.json");
    process.env.POSNIC_EXTENSION_CLOUD_CONFIG = cloud;
    process.env.POSNIC_EXTENSIONS_PUBLIC_KEY = publicKey.export({
      type: "spki",
      format: "pem",
    });
    const pair = (deviceToken = "synthetic") =>
      fs.writeFileSync(
        cloud,
        JSON.stringify({
          gatewayUrl: gateway,
          deviceId: "test-till",
          deviceToken,
        }),
      );
    const paired = () => repair({ paired: true, bytes: undefined });
    let mode, requests, replaceDevice;
    const reset = (name) => {
      mode = name;
      requests = [];
      pair();
    };
    const fetcher = t.mock.method(globalThis, "fetch", async (url, options) => {
      assert.equal(options.redirect, "error");
      assert.equal(options.headers.authorization, "Bearer synthetic");
      requests.push(url);
      if (replaceDevice && requests.length === mode) await replaceDevice();
      if (url === bundle) {
        if (mode === "rotated") pair("other-till");
        return new Response(
          mode === "damaged" ? Buffer.from("incomplete") : bytes,
        );
      }
      assert.equal(url, catalogue);
      const renewal = requests.length > 1;
      if (mode === "revoked-late" && renewal)
        await installs.updateOne(shops[1], {
          $set: { "accessConsent.revoked": true },
        });
      if (mode === "offline" && renewal) throw Error("synthetic outage");
      const entry = {
        id,
        version,
        sha256,
        url: bundle,
        marketplace: true,
        posnicVersions: "*",
      };
      if (mode === "other-version") entry.version = "1.5.0";
      if (mode === "other-host")
        entry.url = "https://other.example.test/bundle";
      if (mode === "hidden" || mode === "update") entry.marketplace = false;
      if (mode === "incompatible") entry.posnicVersions = ">=999.0.0";
      const payload = JSON.stringify({
        schemaVersion: 1,
        expiresAt: new Date(
          Date.now() + (mode === "expired" ? -60000 : 60000),
        ).toISOString(),
        extensions: renewal && mode === "removed" ? [] : [entry],
        appReleases: [],
      });
      const signature = require("node:crypto")
        .sign(null, Buffer.from(payload), privateKey)
        .toString("base64");
      return Response.json({
        catalogues: [
          { payload, signature: mode === "invalid" ? "invalid" : signature },
        ],
      });
    });
    try {
      requests = [];
      await assert.rejects(paired(), mismatch);
      assert.deepEqual(requests, []);
      reset("offline-command");
      await assert.rejects(repair(), mismatch);
      await assert.rejects(repair({ paired: true }), mismatch);
      assert.deepEqual(requests, []);
      for (const scenario of [
        "invalid",
        "expired",
        "other-host",
        "hidden",
        "incompatible",
        "other-version",
        "damaged",
        "rotated",
        "removed",
        "offline",
      ]) {
        reset(scenario);
        await assert.rejects(paired());
        const expected = ["removed", "offline"].includes(scenario)
          ? [catalogue, bundle, catalogue]
          : ["damaged", "rotated"].includes(scenario)
            ? [catalogue, bundle]
            : [catalogue];
        assert.deepEqual(requests, expected, scenario);
        assert.equal(fs.readFileSync(worker, "utf8"), "damaged");
        assert.deepEqual(await records(), before);
        assert.equal(
          fs.readdirSync(root).some((name) => name.startsWith(".staging-")),
          false,
        );
      }
      const branches = shops.map((shop) => shop.branch_id);
      const device = require("./helpers/extension-managed-fixture.cjs")(root, db, branches);
      const profile = process.env.POSNIC_MANAGED_PROFILE;
      const binding = JSON.parse(fs.readFileSync(profile, "utf8"));
      replaceDevice = async () => {
        const deviceId = "replacement-till";
        fs.writeFileSync(profile, JSON.stringify({ ...binding, deviceId }));
        await db.collection("_posnic_sync").updateOne(
          { _id: "__status" },
          { $set: { "replicaReady.deviceId": deviceId } },
        );
      };
      try {
        // Both devices have the same branch list. The original repair must
        // stop after a switch during discovery, transfer or renewal.
        for (const phase of [1, 2, 3]) {
          fs.writeFileSync(profile, JSON.stringify(binding));
          await device.ready(branches);
          reset(phase);
          await assert.rejects(paired(), { code: "extension_assignment_changed" });
          assert.deepEqual(requests, [catalogue, bundle, catalogue].slice(0, phase));
          assert.equal(fs.readFileSync(worker, "utf8"), "damaged");
          assert.deepEqual(await records(), before);
          assert.equal(fs.readdirSync(root).some(name => name.startsWith(".staging-")), false);
        }
        // A new repair on a stable managed till can still restore the exact archive.
        fs.writeFileSync(profile, JSON.stringify(binding));
        await device.ready(branches);
        reset("stable");
        assert.equal((await paired()).repaired, true);
        assert.deepEqual(fs.readFileSync(worker), original);
        assert.deepEqual(await records(), before);
        fs.writeFileSync(worker, "damaged");
      } finally {
        replaceDevice = undefined;
        device.restore();
      }
      reset("revoked");
      await installs.updateOne(shops[1], {
        $set: { "accessConsent.revoked": true },
      });
      await assert.rejects(paired(), mismatch);
      assert.deepEqual(requests, [catalogue]);
      await installs.updateOne(shops[1], {
        $unset: { "accessConsent.revoked": 1 },
      });
      reset("revoked-late");
      await assert.rejects(paired(), mismatch);
      assert.deepEqual(requests, [catalogue, bundle, catalogue]);
      assert.equal(fs.readFileSync(worker, "utf8"), "damaged");
      await installs.updateOne(shops[1], {
        $unset: { "accessConsent.revoked": 1 },
      });
      assert.deepEqual(await records(), before);
      reset("ok");
      process.env.MONGODB_URI = server.getUri("repair");
      process.env.POSNIC_ENV_FILE = path.join(root, "no-env");
      const { main } = require("../api/scripts/extensions.cjs");
      const args = ["repair-paired-current", id, packageDigest];
      await assert.rejects(main([...args, archive]), /Usage/);
      assert.deepEqual(requests, []);
      const output = [];
      const logger = t.mock.method(console, "log", (s) => output.push(s));
      try {
        await main(args);
      } finally {
        logger.mock.restore();
      }
      assert.equal(output.length, 1);
      const restored = JSON.parse(output[0]);
      assert.deepEqual(Object.keys(restored).sort(), [
        "id",
        "packageDigest",
        "repaired",
        "retained",
        "version",
      ]);
      assert.equal(restored.packageDigest, packageDigest);
      assert.equal(restored.repaired, true);
      assert.deepEqual(requests, [catalogue, bundle, catalogue]);
      assert.deepEqual(fs.readFileSync(worker), original);
      assert.equal(
        fs.readFileSync(
          path.join(versions, restored.retained, "worker.js"),
          "utf8",
        ),
        "damaged",
      );
      assert.deepEqual(await records(), before);
      assert.equal(
        fs.existsSync(path.join(root, ".update-catalogue.json")),
        false,
      );
      fs.rmdirSync(marker);
      const update = path.join(path.dirname(receipt), "update-" + sha256);
      fs.mkdirSync(update);
      fs.writeFileSync(worker, "damaged");
      reset("update");
      assert.equal((await paired()).repaired, true);
      assert.deepEqual(requests, [catalogue, bundle, catalogue]);
      assert.deepEqual(fs.readFileSync(worker), original);
      assert.deepEqual(await records(), before);
      fs.rmdirSync(update);
      fs.writeFileSync(worker, "damaged");
      t.diagnostic(
        "Paired marketplace and installed-only repairs checked synthetic gateway entitlement twice. A revoked branch blocked download or final replacement. No fallback after removal, outage, pairing change, expired listing or invalid delivery.",
      );
    } finally {
      fetcher.mock.restore();
      delete process.env.POSNIC_EXTENSION_CLOUD_CONFIG;
    }
    // An offline archive also needs a current device assignment until the
    // last local consent check, even without a cloud configuration.
    const offlineRoot = fs.mkdtempSync(path.join(os.tmpdir(), "repair-device-"));
    t.after(() => fs.rmSync(offlineRoot, { recursive: true, force: true }));
    const branchIds = shops.map((shop) => shop.branch_id);
    const offline = require("./helpers/extension-managed-fixture.cjs")(offlineRoot, db, branchIds);
    const policy = require("../api/src/services/extension-device-policy");
    const assertPinned = policy.assertPinned;
    let checked = 0;
    const move = t.mock.method(policy, "assertPinned", async (...args) => {
      await assertPinned(...args);
      if (++checked === shops.length) await offline.ready([branchIds[0]]);
    });
    try {
      await offline.ready(branchIds);
      await assert.rejects(repair(), { code: "extension_assignment_changed" });
      assert.equal(checked, shops.length);
      assert.equal(fs.readFileSync(worker, "utf8"), "damaged");
      assert.deepEqual(await records(), before);
      assert.equal(fs.readdirSync(root).some(name => name.startsWith(".staging-")), false);
    } finally {
      move.mock.restore();
      offline.restore();
    }
    t.diagnostic("Managed repair refused a replacement till during discovery, download and renewal, and late branch removal during offline repair.");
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
    const previouslyRetained = new Set(fs.readdirSync(versions));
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
      .filter((n) => n.startsWith(".damaged-") && !previouslyRetained.has(n));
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
