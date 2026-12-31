const fs = require("node:fs"),
  path = require("node:path");
module.exports = async function cycle(c) {
  const { page: p, out, mode, origin } = c;
  const L = (s) => p.locator(s).first(),
    click = (s) => L(s).click(),
    fill = (s, v) => L(s).fill(v),
    key = (k) => p.keyboard.press(k),
    wait = (n) => p.waitForTimeout(n),
    snap = c.shot;
  const step = (s) => {
    console.log(s);
    fs.appendFileSync(path.join(out, "steps.txt"), s + "\n");
  };
  p.setDefaultTimeout(130000);
  const name = c.code,
    item = name + " Bowl";
  let checkpoint = "start";
  try {
    step("logged in");
    checkpoint = "new item";
    const inventory = async () => {
      await click("#v-pills-inventory-tab");
      await click("#view_items_page");
      await wait(2300);
    };
    const purchases = async () => {
      await click("#v-pills-purchase-tab");
      await click("#v-pills-purchase a:visible");
      await wait(2400);
    };
    await inventory();
    await click(
      '[title="Add items"]:visible,lang.lang_addvariant_title:visible',
    );
    await click('a[href="#/items/new"]:visible');
    await wait(4000);
    await fill("#iv2-name", item);
    await fill("#iv2-price", "100");
    if (await p.locator("#iv2-section-select:visible").count()) {
      await p.locator("#iv2-section-select:visible").selectOption("stock");
    } else {
      await click("#iv2-tab-stock:visible");
    }
    await fill("#iv2-cost", "60");
    await click("#iv2-save");
    await wait(650);
    if (
      await p.locator('label:visible:has-text("Save with zero stock")').count()
    ) {
      await click('label:visible:has-text("Save with zero stock")');
      await click("#iv2-save");
    }
    await p
      .getByText(/Item saved/i)
      .first()
      .waitFor();
    await wait(900);
    await snap("created");
    step("saved item");
    checkpoint = "receive";
    await purchases();
    await click("lang.lang_receive_stock:visible");
    await wait(2400);
    const add = async (s) => {
      await fill(s, name);
      await wait(1500);
      if (
        !(await p
          .getByText(item, { exact: false })
          .filter({ visible: true })
          .count())
      ) {
        await fill(s, item);
        await wait(1800);
      }
      await key("ArrowDown");
      await key("Enter");
      await wait(1200);
    };
    await add("#receiving_add_item_name");
    const qty = 'tr:has-text("' + item + '") input:visible';
    await fill("#receiving_supplier_invoice_number", name + "-01");
    await fill(qty, "5");
    await key("Tab");
    await wait(800);
    await snap("received-entry");
    await click("#receiving_submit");
    await wait(2600);
    await snap("received");
    await purchases();
    await snap("purchase");
    step("purchase history");
    checkpoint = "stock";
    await inventory();
    const row = L('tr:visible:has-text("' + item + '")');
    await row.waitFor();
    await snap("before-sale");
    step("before " + (await row.innerText()).replace(/\s+/g, " "));
    if (!/\b5\s*qty/i.test(await row.innerText())) throw Error("stock");
    await click("#v-pills-dashboard-tab");
    await click('a[href="#/sales/new"]:visible');
    await wait(3500);
    checkpoint = "basket";
    await add("#sales_new_item_name");
    await fill(qty, "2");
    await key("Tab");
    await wait(900);
    await click('#pay_hide:visible, lang:visible:text-is("PAY")');
    await wait(4400);
    await snap("payment");
    checkpoint = "payment";
    await key("Enter");
    await p
      .getByText("Successfully Completed", { exact: false })
      .filter({ visible: true })
      .first()
      .waitFor();
    await snap("paid");
    step("paid");
    checkpoint = "history";
    await key("Enter");
    await wait(1100);
    await click("#v-pills-dashboard-tab");
    await click('a[href="#/sales"]:visible');
    await wait(3300);
    await snap("history");
    await inventory();
    await snap("stock3");
    step("after " + (await row.innerText()).replace(/\s+/g, " "));
    if (!/\b3\s*qty/i.test(await row.innerText())) throw Error("stock");
    step("stock verified");
  } catch (e) {
    step("check " + checkpoint + " " + e.name); console.log(e.message.slice(0,500));
    if (await p.locator("#recoveryContinue:visible").count()) throw e;
    throw e;
  }
};
