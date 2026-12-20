"use strict";

const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { randomBytes, createHash } = require("node:crypto");
const { createRequire } = require("node:module");
const api = createRequire(path.resolve(__dirname, "../api/package.json"));

async function setupShop(shop, email, currency, credentialsFile) {
  if (
    !shop ||
    shop.length < 3 ||
    shop.length > 160 ||
    !email ||
    email.length > 50 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !Intl.supportedValuesOf("currency").includes(currency)
  ) {
    throw new Error(
      "Supply a shop name (3–160 characters), an owner email (up to 50 characters), and a currency such as USD.",
    );
  }
  const BaseModel = api("./src/models/base.model");
  const InstallService = api("./src/services/install.service");
  const { ObjectId } = api("mongodb");
  const service = new InstallService();
  try {
    const db = await service.repository.initializeDB();
    async function hasRecords(collection) {
      return Boolean(
        await db.collection(collection).findOne({}, { projection: { _id: 1 } }),
      );
    }
    async function existingShop() {
      if (
        (await hasRecords("users")) &&
        (await hasRecords("branches")) &&
        credentialsFile
      ) {
        return { existing: true };
      }
      for (const name of [
        "users",
        "branches",
        "sales",
        "items",
        "customers",
        "suppliers",
        "cashregister",
        "purchases",
      ]) {
        if (await hasRecords(name))
          throw new Error(
            "This database contains shop records. Use npm run recover to inspect it.",
          );
      }
      return null;
    }
    const locks = db.collection("source_setup");
    const claim = {
      _id: "first-shop",
      host: os.hostname(),
      pid: process.pid,
      started: new Date(),
      attempt: new ObjectId(),
    };
    const interrupted =
      "First-shop setup is running or was interrupted. Inspect the local installer output and npm run recover before proceeding.";
    const proof = (text) => createHash("sha256").update(text).digest("hex");
    const codes = api("./src/utils/recovery-codes");
    const bcrypt = api("bcryptjs");
    const ownerFile = credentialsFile && path.resolve(credentialsFile);
    const validPrivate = (entry) =>
      process.platform === "win32" ||
      (entry.uid === process.getuid() && (entry.mode & 0o077) === 0);
    const checkFolder = () => {
      const folder = fs.lstatSync(path.dirname(ownerFile));
      if (!folder.isDirectory() || !validPrivate(folder))
        throw new Error("The credential directory must be private and owned by the installer account.");
    };
    let resume;
    try {
      await locks.insertOne(claim);
    } catch (error) {
      if (error.code !== 11000) throw error;
      const old = await locks.findOne({ _id: claim._id });
      if (!ownerFile || !old?.prepared || old.host !== claim.host ||
          old.file !== ownerFile || old.shop !== shop || old.email !== email ||
          old.currency !== currency || !Number.isSafeInteger(old.pid) || old.pid <= 0)
        throw new Error(interrupted);
      // No expiry-based takeover of a slow or remote installer.
      try {
        process.kill(old.pid, 0);
        throw new Error(interrupted);
      } catch (e) {
        if (e.code !== "ESRCH") throw new Error(interrupted);
      }
      checkFolder();
      const stat = fs.lstatSync(ownerFile);
      if (!stat.isFile() || stat.nlink !== 1 || !validPrivate(stat) || stat.size > 4096)
        throw new Error(interrupted);
      const content = fs.readFileSync(ownerFile, "utf8");
      if (proof(content) !== old.prepared) throw new Error(interrupted);
      // Only this installer can have started writing. The immutable nonce
      // prevents two retries from continuing the same dead process.
      const won = await locks.updateOne(
        { _id: old._id, attempt: old.attempt, prepared: old.prepared },
        { $set: { attempt: claim.attempt, pid: claim.pid, started: claim.started } },
      );
      if (!won.matchedCount) throw new Error(interrupted);
      resume = { old, content };
    }
    let writingShop = !!resume;
    try {
      let license, password, recovery, owner;
      if (resume) {
        // Only the window before branch creation is unambiguous.
        for (const collection of ["branches","sales","items","customers","suppliers","cashregister","purchases"])
          if (await hasRecords(collection)) throw new Error(interrupted);
        const users = await db.collection("users").find({}).limit(2).toArray();
        license = resume.old.license;
        password = resume.content.match(/^Initial password: ([\w-]{20})$/m)?.[1];
        const saved = resume.content.match(/^Single-use recovery codes: (.*)$/m)?.[1].split(" ");
        if (!password || !(license instanceof ObjectId) || !!saved !== codes.enabled())
          throw new Error(interrupted);
        recovery = saved ? { codes: saved, record: { hashes: saved.map(codes.digest), createdAt: claim.started } } : null;
        owner = users[0];
        if (owner && (users.length !== 1 || !license.equals(owner.license) ||
            owner.username !== email || owner.usertype !== "super_admin" || owner.branch_access !== "" ||
            !owner.activate || owner.firstname !== shop ||
            JSON.stringify(owner.localRecovery?.hashes) !== JSON.stringify(recovery?.record.hashes) ||
            !(await bcrypt.compare(Buffer.from(password).toString("base64"), owner.password))))
          throw new Error(interrupted);
      } else {
        const installed = await existingShop();
        if (installed) return installed;
        license = new ObjectId();
        password = randomBytes(15).toString("base64url");
        recovery = codes.enabled() ? codes.createBatch() : null;
        if (ownerFile) {
          checkFolder();
          const content = "Owner email: " + email + "\nInitial password: " + password + "\n" +
            (recovery ? "Single-use recovery codes: " + recovery.codes.join(" ") + "\n" : "");
          fs.writeFileSync(ownerFile, content, { flag:"wx", mode:0o600, flush:true });
          // Persist the name as well as the bytes before committing an owner.
          if (process.platform !== "win32") {
            const directory = fs.openSync(path.dirname(ownerFile), "r");
            try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
          }
          const prepared = await locks.updateOne(claim, { $set: {
            file:ownerFile, shop, email, currency, license, prepared:proof(content),
          } });
          if (!prepared.matchedCount) throw new Error(interrupted);
        }
      }
      writingShop = true;
      const result = await service.processInstallation({
        register_companyname: shop,
        register_firstname: shop,
        register_username: email,
        register_useremail: email,
        register_currency: currency,
        register_userpasswordhash: owner?.password || await bcrypt.hash(Buffer.from(password).toString("base64"), 10),
        register_country: "",
        register_state: "",
        register_license: license.toString(),
        register_demo: false,
      }, { owner, recovery });
      if (!result.status) throw new Error(result.message || "Setup failed.");
      const recoveryCodes = result.data?.recoveryCodes || [];
      writingShop = false;
      return { password, recoveryCodes };
    } finally {
      // A standalone MongoDB cannot roll back a partly seeded shop. Keep its claim for review.
      if (!writingShop) await locks.deleteOne(claim);
    }
  } finally {
    await BaseModel.closeConnection();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const fileMode = args[0] === "--credentials-file";
  const credentialsFile = fileMode ? args.splice(0, 2)[1] : undefined;
  if (fileMode && !path.isAbsolute(credentialsFile || ""))
    throw new Error("Supply an absolute private credential file path.");
  if (!fileMode && !process.stdout.isTTY)
    throw new Error(
      "Run setup in a private interactive terminal to receive your initial password.",
    );
  const envPath = path.resolve(__dirname, "../api/.env");
  const env = api("dotenv").parse(fs.readFileSync(envPath));
  if (
    !env.MONGODB_URI ||
    (process.env.MONGODB_URI && process.env.MONGODB_URI !== env.MONGODB_URI)
  ) {
    throw new Error(
      "Check the configured shop database in api/.env and the service environment before setup.",
    );
  }
  api("dotenv").config({ path: envPath, quiet: true });
  const [shop, email, currency] = args.map((value) => value.trim());
  const { password, recoveryCodes, existing } = await setupShop(
    shop,
    email,
    currency,
    credentialsFile,
  );
  if (existing) {
    console.log(
      "Existing shop detected. Sign in with the existing owner account.",
    );
    return;
  }
  if (credentialsFile) {
    console.log(
      "Shop created. Read the initial sign-in details in",
      credentialsFile,
    );
    return;
  }
  console.log("Shop created. Sign in to the usual browser login with", email);
  console.log("Initial password:", password);
  if (recoveryCodes.length)
    console.log(
      "Save these single-use recovery codes privately:",
      recoveryCodes.join(" "),
    );
}

if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
