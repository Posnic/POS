// Run after npm run build:assets in frontend. Uses only a disposable local shop.
const assert = require("node:assert/strict");
const puppeteer = require("../../../api/node_modules/puppeteer");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { setTimeout: delay } = require("node:timers/promises");
async function run() {
  const fixture = await require("./application.cjs").start({modernSource:process.argv.includes("--keyboard")});
  const { db, origin } = fixture;
  let browser, page;
  try {
    await db
      .collection("branches")
      .updateOne(
        {},
        { $set: { sales_team_enable: true, time_zone: "Asia/Kolkata" } },
      );
    browser = await puppeteer.launch({
      headless: process.argv.includes("--headless-shell") ? "shell" : true,
    });
    page = await browser.newPage();
    const downloads = fs.mkdtempSync(path.join(process.env.SALES_TEAM_QA || os.tmpdir(), "sales-exports-"));
    console.log("QA " + downloads);
    await browser.defaultBrowserContext().setDownloadBehavior({ policy: "allow", downloadPath: downloads });
    async function getFile(selector, pattern) {
      await page.click(selector);
      // Wait for Chrome to finalize the download, never read a partial file.
      const deadline = Date.now() + page.getDefaultTimeout();
      while (Date.now() < deadline) {
        const name = fs.readdirSync(downloads).find((n) => pattern.test(n));
        if (name) return fs.readFileSync(path.join(downloads, name));
        await delay(100);
      }
      throw Error("Missing download for " + selector);
    }
    const capture = async name => {
      if (process.env.SALES_TEAM_QA) await page.screenshot({path:path.join(downloads, name+".png")});
    };
    page.setDefaultTimeout(45000);
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    page.on("response", (r) => {
      if (r.url().includes("/sales-team/"))
        console.log(r.status(), new URL(r.url()).pathname);
    });
    await page.setViewport({ width: 1366, height: 900 });
    await page.goto(origin + "/public/login.html");
    await page.waitForSelector("#username", { visible: true });
    await page.focus("#username");
    await page.keyboard.sendCharacter("bakery");
    await page.focus("#password");
    await page.keyboard.sendCharacter(fixture.password);
    await page.click("#login_button");
    await page.waitForFunction(
      () =>
        location.pathname.endsWith("dashboard.html") &&
        localStorage.getItem("branch_id_set"),
    );
    const idle = () =>
      page.waitForFunction(
        () =>
          document.readyState === "complete" &&
          window.jQuery?.isReady &&
          window.jQuery.active === 0,
      );
    await page.waitForFunction(
      () => location.hash === "#/dashboard" && window.PosnicPro?.shiftWidget,
    );
    await idle();
    await page.evaluate(() => (location.hash = "/settings/salesteam"));
    const wait = (selector) =>
      page.waitForSelector(selector, { visible: true });
    await wait("#team-panel [name=name]");
    await page.type("#team-panel [name=name]", "Meena");
    await page.type("#team-panel [name=code]", "S014");
    await page.click("#team-panel [type=submit]");
    await wait("[data-person]");
    const more = '[data-person] [data-do=more]';
    const height = () => page.$eval("[data-person]", el => el.getBoundingClientRect().height);
    const before = await height();
    await page.click(more);
    await wait(".team-menu:popover-open");
    assert.equal(await height(), before);
    assert.deepEqual(await page.$$eval(".team-menu:popover-open button", buttons => buttons.map(b => b.innerText)),
      ["Print badge", "Replace QR", "Deactivate"]);
    await page.keyboard.press("Escape");
    await page.waitForSelector(".team-menu", { hidden: true });
    await page.click(more);
    await page.click("#team-filter");
    await page.waitForSelector(".team-menu", { hidden: true });
    for (const width of [390, 1024, 1366]) {
      await page.setViewport({ width, height: 800 });
      // Wait for the dashboard rail to finish transitioning between breakpoints.
      await page.evaluate(async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const transitions = [];
        for (let el = document.querySelector("[data-person]"); el; el = el.parentElement)
          transitions.push(...el.getAnimations().filter(a => a instanceof CSSTransition));
        await Promise.allSettled(transitions.map(a => a.finished));
      });
      const row = await height();
      await page.click(more);
      await wait(".team-menu:popover-open");
      const fits = await page.$eval(".team-menu:popover-open", el => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
      });
      assert.ok(fits, "Menu exceeds viewport at " + width);
      assert.equal(await height(), row);
      await page.click(more);
      await page.waitForSelector(".team-menu", { hidden: true, timeout: 3000 });
    }
    const png = await getFile("[data-do=download]", /^sales-badge-S014\.png$/);
    assert.equal(png.readUInt32BE(16), 720);
    assert.equal(png.readUInt32BE(20), 900);
    await page.click("#team-plans");
    await wait("#team-panel [name=ids]");
    await page.click("#team-panel [name=ids]");
    page.on("dialog", (d) => d.accept());
    const effective = await page.$eval("#team-panel [name=month]", el => el.value);
    const presets = ["percent", "bill", "item", "target", "slab", "combined"];
    for (const i of [1, 2, 3, 4, 5, 0]) {
      const choice = '[data-do=starter][data-id="' + i + '"]';
      await page.$eval(choice, el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      await page.click(choice);
      assert.deepEqual(await page.$eval('[data-save=plan]', form => [
        form.elements.method.value, form.elements.ids.checked, form.elements.month.value
      ]), [presets[i], true, effective]);
      const preview = page.waitForResponse(r => r.url().endsWith("/sales-team/preview"));
      await page.click("#team-panel [data-do=preview]");
      assert.equal((await preview).status(), 200);
    }
    assert.equal((await db.collection("settings").findOne({kind:"sales_team"})).plans.length, 0);
    await page.click("#team-panel [data-do=preview]");
    await page.waitForFunction(() =>
      document
        .querySelector("#team-preview")
        ?.innerText.includes("Estimated incentive"),
    );
    await page.click("#team-panel [type=submit]");
    await wait("#team-panel [data-do=copy]");
    const doc = await db.collection("settings").findOne({ kind: "sales_team" });
    assert.equal(doc.plans[0].rate, 2);
    await page.evaluate(() => (location.hash = "/sales/new"));
    await wait("#classic-salesperson .seller-trigger");
    await page.click("#classic-salesperson .seller-trigger");
    await page.waitForFunction(
      () =>
        document.querySelector("#classic-salesperson select")?.options
          .length === 2,
    );
    await page.select("#classic-salesperson select", "S014");
    assert.equal(
      await page.evaluate(() => PosnicPro.sales.seller.value()),
      "S014",
    );
    // Classic calls setDefaults directly after payment, without reloading the route.
    await page.evaluate(() => PosnicPro.sales.setDefaults());
    assert.equal(await page.$eval("#classic-salesperson select", el => el.value), "");
    assert.equal(await page.evaluate(() => PosnicPro.sales.seller.value()), "");
    // Exercise a scanner that finishes before the initial directory response.
    await page.evaluate(() => {
      const container = document.createElement("div");
      document.body.append(container);
      let ready;
      const requests = [];
      const selector = window.salespersonPicker(container, {
        get(_, done) { ready = done; },
        post(req, done) {
          requests.push(JSON.parse(req.data).code);
          done({ data: { id: "demo", via: "badge" } });
        },
      });
      selector.scan("PNSELL1-early");
      if (requests.length) throw Error("Resolved a badge without a directory");
      ready({ data: { mode: "optional", people: [{ id: "demo", code: "S014", name: "Meena Demo" }] } });
      if (requests.length !== 1 || selector.value() !== "PNSELL1-early")
        throw Error("Lost the first badge scan");
      container.remove();
    });
    await page.focus("#sales_new_item_name");
    await page.keyboard.sendCharacter("PNSELL1-" + doc.people[0].badge);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() =>
      document.querySelector("#classic-salesperson .seller-trigger").innerText.includes("Meena")
    );
    assert.equal(await page.$eval("#classic-salesperson dialog", el => el.open), false);
    assert.equal(await page.$eval("#sales_new_item_name", el => el.value), "");
    await page.evaluate(() => PosnicPro.sales.setDefaults());
    await idle();
    await capture("classic");
    await page.click("#modern-checkout");
    await wait("#seller-selection .seller-trigger");
    await page.waitForFunction(
      () =>
        document.querySelector("#seller-selection select")?.options.length ===
        2,
    );
    const keyboard=process.argv.includes("--keyboard");
    if(keyboard){
      await page.setViewport({width:1366,height:768});
      await page.select(".layout-choice","keyboard");
      await page.focus("#product-query");
      await wait(".keyboard-sale");
    }
    await page.click("#seller-selection .seller-trigger");
    await wait("#seller-selection dialog[open] input");
    await capture("picker");
    await page.keyboard.press("Escape");
    await page.focus("#product-query");
    await page.keyboard.sendCharacter("PNSELL1-" + doc.people[0].badge);
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () => document.querySelector("#seller-selection select").value === "S014",
    );
    assert.match(await page.$eval("#seller-selection .seller-trigger", el => el.innerText), /Meena/);
    if(keyboard){
      await page.keyboard.press("F2");
      await page.keyboard.type("Croissant");
      await page.keyboard.press("Enter");
    }else await page.click('[aria-label^="Croissant "]');
    await page.waitForFunction(
      () => !document.querySelector("#review").disabled,
    );
    await capture("selected");
    if(keyboard)await page.keyboard.press("F9");
    else await page.click("#review");
    assert.match(await page.$eval("#cash p", (n) => n.innerText), /Meena/);
    await capture("payment");
    await page.click("#confirm");
    await page.waitForFunction(
      () => document.querySelector("#seller-selection select").value === "",
    );
    const sale = await db.collection("sales").findOne({});
    await capture("reset");
    assert.equal(sale.salesperson_credit.name, "Meena");
    assert.equal(sale.user_name, "bakery");
    assert.equal(await db.collection("sales").countDocuments(), 1);
    if(keyboard)await page.click(".kb-extra summary");
    await page.click("#classic");
    await wait("#classic-salesperson .seller-trigger");
    await page.waitForFunction(
      () =>
        document.querySelector("#classic-salesperson select")?.options
          .length === 2,
    );
    await page.evaluate(() => (location.hash = "/settings/salesteamreport"));
    await wait("#team-result details");
    const statement = await page.$eval("#team-result", (el) => el.innerText);
    assert.match(statement, /Meena/);
    assert.match(statement, /0[.,]80/);
    assert.match(await page.evaluate(() => location.hash), /salesteamreport$/);
    const pdf = await getFile("[data-do=pdf]", /^sales-team-.*\.pdf$/);
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.match(pdf.subarray(-16).toString(), /%%EOF/);
    const csv = await getFile("[data-do=csv]", /^sales-team-.*\.csv$/);
    assert.match(csv.toString(), /S014.*Meena.*0\.80/);
    await page.type('#team-panel [name=q]', 'no-such-person');
    await wait("#team-result .team-empty");
    await page.click("#team-people");
    await wait("#team-filter");
    await page.click("#team-report");
    await wait("#team-result details");
    // The extra employees live only in this fixture. Include a non-Latin
    // name and a filtered report that spans more than one page.
    const extra = Array.from({ length: 32 }, (_, i) => ({
      id: "demo-" + i, name: i ? "Demo seller " + i : "மீனா", code: "QA-" + i, active: true,
    }));
    await db.collection("settings").updateOne({ kind: "sales_team" }, {
      $push: { people: { $each: extra }, plans: {
        id: "manual-demo", name: "Demo", month: effective, method: "manual",
        amount: 10, ids: extra.map(p => p.id),
      } },
    });
    await page.type('#team-panel [name=q]', 'QA-');
    await page.waitForFunction(() => document.querySelectorAll("#team-result details").length === 32);
    const name = "sales-team-" + effective + ".pdf";
    fs.renameSync(path.join(downloads, name), path.join(downloads, "single.pdf"));
    const many = await getFile("[data-do=pdf]", /^sales-team-.*\.pdf$/);
    assert.ok((many.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length >= 3);
    assert.deepEqual(errors, []);
    if (!process.env.SALES_TEAM_QA) {
      for (const name of fs.readdirSync(downloads)) {
        if (name === "single.pdf" || /^sales-(badge-S014\.png|team-\d{4}-\d{2}\.(csv|pdf))$/.test(name))
          fs.unlinkSync(path.join(downloads, name));
      }
      fs.rmdirSync(downloads);
    }
    console.log(
      "PASS Sales Team settings, preview, Classic selection, Modern badge, payment and reset",
    );
  } catch (e) {
    if (page)
      console.error(
        "DIAGNOSTIC",
        await page
          .evaluate(() =>
            JSON.stringify([
              location.hash,
              window.PosnicPro?.shiftWidget?._setting(
                "sales_team_enable",
                null,
              ),
              typeof window.PosnicPro?.salesTeam,
              document.querySelector("#team-panel")?.innerText.slice(0, 160),
              document.querySelector("#v-pills-salesteam-tab")?.style.display,
              document.querySelector("#v-pills-salesteam")?.className,
              document.querySelector("#team-panel")?.offsetWidth,
            ]),
          )
          .catch(() => ""),
      );
    throw e;
  } finally {
    await browser?.close();
    await fixture.close();
  }
}
run().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
