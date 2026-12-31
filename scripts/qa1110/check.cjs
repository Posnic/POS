const { _electron } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const wait = require("node:timers/promises").setTimeout;
const { randomBytes } = require("node:crypto");
assert(
  process.platform === "win32" &&
    process.env.GITHUB_ACTIONS === "true" &&
    process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
    process.env.GITHUB_REPOSITORY === "Posnic/POS",
);
const root = fs.mkdtempSync(
  path.join(process.env.RUNNER_TEMP, "posnic-overlay-"),
);
let dir = path.join(root, "installed");
let exe = path.join(dir, "Posnic.exe");
const email = "overlay@example.invalid",
  pw = "Qa!" + randomBytes(20).toString("hex") + "4";
const shop = path.join(root, "shop"),
  snapshot = path.join(root, "before");
function install(version) {
  console.log("Installing", version);
  const installer = path.join(
    process.env.RUNNER_TEMP,
    "Posnic-" + version + "-windows-x64-installer.exe",
  );
  cp.execFileSync(installer, ["/S", "/D=" + dir], {
    timeout: 240000,
    stdio: "ignore",
    env: {
      ...process.env,
      POSNIC_USER_DATA: fs.mkdtempSync(path.join(root, "installer-launch-")),
    },
  });
  assert(fs.existsSync(exe));
  // Limit cleanup to the installer's automatic launch in the disposable directory.
  cp.execFileSync(
    "pwsh",
    [
      "-NoProfile",
      "-Command",
      "Start-Sleep -Seconds 5; Get-Process -Name Posnic -ErrorAction SilentlyContinue | Where-Object Path -eq $env:QA_EXE | Stop-Process -Force; Start-Sleep -Seconds 3",
    ],
    { env: { ...process.env, QA_EXE: exe } },
  );
}
async function exercise(profile, version, phase) {
  console.log("Exercise", phase);
  if (phase === "rollback") {
    cp.execFileSync("pwsh", ["-NoProfile", "-Command",
      "Write-Host (Get-Item -LiteralPath $env:QA_EXE).VersionInfo.ProductVersion; Get-Process -Name Posnic,mongod -ErrorAction SilentlyContinue | Select-Object ProcessName,Id; exit 0"
    ], {env:{...process.env,QA_EXE:exe},stdio:"inherit"});
  }
  const launch = () => _electron.launch({
    executablePath: exe,
    args: [],
    env: { ...process.env, POSNIC_USER_DATA: profile },
    timeout: 75000,
  });
  let app;
  const timer = setInterval(() => {
    cp.execFileSync("pwsh", ["-NoProfile", "-Command",
      "Get-Process -Name Posnic,mongod -ErrorAction SilentlyContinue | Select-Object ProcessName,Id,MainWindowTitle,Responding; exit 0"
    ], {stdio:"inherit"});
  }, 30000);
  timer.unref();
  try {
    app = await launch();
  } catch (err) {
    if (err.name !== "TimeoutError") throw err;
    console.log(err.message.split("\n").filter(x=>/exited|error|exception|shutdown|lock|DevTools listening/i.test(x)&&!x.includes("ws:")).map(x=>x.slice(0,160)).slice(-12));
    console.log("Launch timed out, checking that the isolated process has exited", phase);
    await wait(5000);
    cp.execFileSync("pwsh", ["-NoProfile", "-Command",
      "if (Get-Process -Name Posnic -ErrorAction SilentlyContinue | Where-Object Path -eq $env:QA_EXE) { throw 'Application is still running' }"
    ], {env:{...process.env,QA_EXE:exe}});
    app = await launch();
  }
  clearInterval(timer);
  try {
    assert.equal(await app.evaluate(({ app }) => app.getVersion()), version);
    assert.equal(
      await app.evaluate(({ app }) => app.getPath("userData")),
      profile,
    );
    let p;
    for (let n = 0; n < 150; n++) {
      p = app
        .windows()
        .find((w) =>
          /install-wizard\.html|login\.html|dashboard\.html/.test(w.url()),
        );
      if (p) break;
      if (n % 20 === 15) {
        for (const page of app.windows()) {
          const state = await page.evaluate(() => ({
            screen: location.pathname.split("/").pop().slice(-50),
            reason: (new URLSearchParams(location.search).get("details")||"").split("\n")[0].slice(0,140),
            status: (document.querySelector("#status, #statusText, #errorMessage, .status-text")?.textContent||"").slice(0,160)
          })).catch(()=>({screen:"navigating"}));
          console.log("Startup state", phase, JSON.stringify(state).replace(/https?:[^ ]+/g,"[url]").replace(/mongodb[^ ]+/gi,"[db]"));
        }
      }
      await wait(1000);
    }
    if (!p) {
      const f = path.join(profile,"mongodb","log","mongodb.log");
      const vol = fs.statfsSync(profile);
      console.log("Free MiB", Math.round(vol.bavail*vol.bsize/1048576));
      if (fs.existsSync(f)) {
        const rows = fs.readFileSync(f,"utf8").trim().split("\n").slice(-120).map(s=>{try{return JSON.parse(s)}catch{return {}}});
        console.log("database stages",rows.slice(-6).map(r=>r.id));
        for (const r of rows.filter(r=>r.s==="E"||r.s==="F").slice(-6)) console.log("database failure",r.id,r.c,r.attr?.codeName,String(r.msg||"").slice(0,100));
      }
    }
    assert(p);
    await p.setViewportSize({width: 1440, height: 960}); p.setDefaultTimeout(150000);
    const fill = (s, v) => p.locator(s).first().fill(v),
      click = (s) => p.locator(s).first().click();
    const login = async () => {
      await p.waitForURL(/login\.html/);
      await wait(2400);
      await fill("#username", email);
      await fill("#password", pw);
      await click("#login_button");
      await p.waitForURL(/dashboard\.html/);
      await wait(6000);
      console.log("Sign-in passed", phase);
    };
    if (phase === "baseline") {
      await require("./create.cjs")({
        p,
        fill,
        click,
        login,
        wait,
        email,
        pw,
        inspect: async () => {},
      });
      for (let pass=0;pass<50;pass++) {
        const action = p.getByText(/^(Start clean|Skip setup)$/).filter({visible:true}).first();
        if (await action.isVisible()) {
          await action.click();
          await wait(2000);
          continue;
        }
        if (pass > 8 && await p.locator("#v-pills-inventory-tab").click({trial:true,timeout:750}).then(()=>true,()=>false)) break;
        await wait(500);
      }
      for (const name of ["Start clean", "Skip setup"]) {
        const button = p.getByText(name, { exact: true }).first();
        if (await button.isVisible()) {
          await button.click();
          await wait(2000);
        }
      }
    } else {
      await login();
      await click("#v-pills-inventory-tab");
      await click("#view_items_page");
      const row = p.locator('tr:visible:has-text("QA0539 Bowl")').first();
      await row.waitFor();
      console.log("First inventory render", (await row.innerText()).replace(/\s+/g," "));
      try {
        await row.filter({hasText:/\b3\s*qty/i}).waitFor({timeout:30000});
      } finally {
        console.log("Inventory balance", (await row.innerText()).replace(/\s+/g," "));
      }
      assert(/\b3\s*qty/i.test(await row.innerText()));
      await click("#v-pills-dashboard-tab");
      await click('a[href="#/sales"]:visible');
      await p
        .locator("tr:visible")
        .filter({ hasText: /200\.00/ })
        .first()
        .waitFor();
      await click("#v-pills-purchase-tab");
      await click("#v-pills-purchase a:visible");
      await p
        .locator("tr:visible")
        .filter({ hasText: /300\.00/ })
        .first()
        .waitFor();
      console.log("Retained 3 units, 200 sale and 300 purchase", phase);
    }
    // This run focuses on recovery. The new-item cycle on 1.11.1 passed in run 52906978520.
    if (phase === "baseline") {
      await require("./cycle.cjs")({
        page: p,
        out: root,
        code: phase === "baseline" ? "QA0539" : "QA1110",
        shot: async () => {},
      });
    }
    if (phase === "baseline") {
      const opened = app.waitForEvent("window", { timeout: 30000 });
      await p.evaluate(() => window.electronAPI.desktop.open("backup"));
      const backup = await opened;
      await backup.waitForURL(/backup-manager\.html/);
      const result = await backup.evaluate(() =>
        window.electron.runBackupNow(true),
      );
      assert(
        result.success && !result.skipped && result.path,
        "Manual backup failed",
      );
      assert(fs.existsSync(path.join(result.path, "manifest.json")));
      console.log("Manual backup saved");
      await backup.close();
    }
    await p.evaluate(() => document.querySelector("#logout").click());
    await click(".swal2-confirm");
    await p.waitForURL(/login\.html/);
  } finally {
    await app.close();
    await wait(6000);
  }
}
(async () => {
  install("1.10.0");
  await exercise(shop, "1.10.0", "baseline");
  // Use a cold Windows snapshot with file security and timestamps retained.
  // A plain Node copy inherits the destination ACL and breaks profile startup.
  const backup = cp.spawnSync("robocopy.exe",[shop,snapshot,"/E","/COPY:DATS","/DCOPY:DAT","/XJ","/R:1","/W:1","/NFL","/NDL","/NP"],{encoding:"utf8"});
  console.log("Windows cold snapshot status",backup.status);
  assert(backup.status === 1, "The empty snapshot target must receive all files");
  install("1.11.1");
  await exercise(shop, "1.11.1", "upgrade");
  // Never open the migrated database with the older executable.
  install("1.10.0");
  const restored = shop;
  fs.renameSync(shop, path.join(root, "preserved-migrated"));
  fs.renameSync(snapshot, restored);
  try {
    await exercise(restored, "1.10.0", "rollback");
  } catch (error) {
    console.log("In-place rollback failed", error.name);
    dir = path.join(root, "clean-recovery");
    exe = path.join(dir, "Posnic.exe");
    install("1.10.0");
    const fallback = path.join(root, "recovery-shop");
    fs.cpSync(restored, fallback, {recursive:true,force:false,errorOnExist:true});
    await exercise(fallback, "1.10.0", "clean recovery");
    console.log("Clean recovery verified independently");
    throw error;
  }
  console.log("Overlay and snapshot rollback passed");
})().catch((e) => {
  console.error(
    e.name,
    e.message.slice(0, 450),
    e.stack
      .split("\n")
      .filter((x) => x.includes("qa1110"))
      .slice(-3),
  );
  process.exitCode = 1;
});
