"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const team = require("../api/src/services/sales-team");
const {
  earned,
  aggregate,
  planFor,
  report,
} = require("../api/src/services/sales-team-report");
const p = {
  id: "m",
  active: true,
  name: "Meena",
  code: "S014",
  badge: "abc",
  user: "",
};
const plan = {
  name: "Sales",
  ids: ["m"],
  month: "2026-11",
  method: "percent",
  rate: 2,
};
test("ten plans including both slab interpretations and manual overrides", () => {
  const base = {
    net: 25000000,
    bills: 150,
    qty: 500,
    cost: 19000000,
    matched: 30,
  };
  const options = {
    ...plan,
    amount: 20,
    target: 200000,
    bonus: 3000,
    match: "SKU",
    from1: 50000,
    from2: 100000,
    from3: 200000,
    rate1: 1,
    rate2: 2,
    rate3: 3,
  };
  for (const [method, expected] of Object.entries({
    percent: 5000,
    bill: 3000,
    item: 10000,
    slab: 4000,
    target: 3000,
    profit: 1200,
    category: 0.01,
    product: 600,
    manual: 20,
    combined: 8000,
  })) {
    const rule = team.validatePlan({ ...options, method }, [p]);
    assert.equal(earned(rule, base), expected * 100, method);
  }
  assert.equal(
    earned({ ...options, method: "slab", flat: true }, base),
    750000,
  );
  assert.equal(earned({ ...plan, rate: 29 }, { net: 50 }), 15);
  assert.throws(() => team.validatePlan({ ...plan, rate: 101 }, [p]));
  assert.throws(() =>
    team.validatePlan({ ...options, method: "slab", from2: 2 }, [p]),
  );
  assert.equal(
    planFor([plan, { ...plan, method: "manual" }], "m", "2026-12"),
    plan,
  );
});
test("seller is independent of cashier, badge and active membership are checked", () => {
  const doc = {
    people: [p, { ...p, id: "a", user: "cashier", code: "S021", badge: "def" }],
    mode: "self",
  };
  assert.equal(team.resolve(doc, undefined, "cashier").id, "a");
  assert.equal(team.resolve(doc, "PNSELL1-abc", "cashier").id, "m");
  assert.equal(team.resolve(doc, "", "cashier").id, "");
  assert.throws(() => team.resolve(doc, "PNSELL1-old", "cashier"));
  assert.throws(() =>
    team.resolve({ ...doc, mode: "required" }, "", "cashier"),
  );
  assert.throws(() =>
    team.resolve({ people: [{ ...p, active: false }] }, p.code, "x"),
  );
});
test("prior month partial and full returns reverse original rates, including local midnight", () => {
  const sale = {
    salesperson_credit: { ...p, at: "2026-10-31T18:30:00Z" },
    items: [
      { item_id: "1", item_quantity: 2, total_amount: 2200, tax_amount: 200 },
    ],
    sale_extra_discount: 220,
    items_return: [11, 12].map((month, i) => ({
      returnArray: {
        returnDate: i ? "2027-01-01T00:00:00Z" : "2026-12-01T00:00:00Z",
        returnValue: [{ item_id: "1", item_quantity: 1 }],
      },
    })),
  };
  sale.salesperson_origin =
    require("../api/src/services/sales-team-report").original(sale);
  sale.items = [];
  sale.sale_extra_discount = 0;
  const doc = {
    people: [p],
    plans: [plan, { ...plan, month: "2026-12", rate: 3 }],
  };
  for (const [period, net, incentive] of [
    ["2026-11", 180000, 3600],
    ["2026-12", -90000, -1800],
    ["2027-01", -90000, -1800],
  ]) {
    const calc = aggregate(doc, period, "Asia/Kolkata");
    calc.add(sale);
    calc.add({ ...sale, sale_process: "Hold" });
    const r = calc.finish().rows[0];
    assert.equal(r.net, net);
    assert.equal(r.incentive, incentive);
  }
});
test("isolated shop: branch directory, roster, paid invoice, duplicate, report and badge rotation", async () => {
  const shop = await openTestShop();
  try {
    const Base = require("../api/src/models/base.model");
    const sales = require("../api/src/services/sale.service");
    const db = shop.db,
      s = team.scope(Base.license, Base.currentBranch),
      actor = Base.loggedUser;
    const ctx = {
      branchId: s.branch_id,
      licenseId: s.license,
      userId: actor,
      userName: "Ravi",
      stockManagement: true,
      salesTeamCounter: true,
      branchSettings: { sales_team_enable: true },
    };
    const doc = await team.change(
      db,
      s,
      { action: "person", name: p.name, code: p.code, revision: 0 },
      actor,
    );
    const person = doc.people[0];
    assert.equal(
      (await team.read(db, team.scope(s.license, actor))).people.length,
      0,
    );
    const Shift = require("../api/src/repositories/shift.repository");
    const shifts = new Shift({
      ...ctx,
      getCollection: async (name) => db.collection(name),
    });
    for (const id of [person.id, String(actor)])
      assert.equal(
        (
          await shifts.addSchedule({
            person_id: id,
            user_name: "Staff",
            date: "2026-11-01",
            start: "08:00",
            end: "12:00",
          })
        ).status,
        true,
      );
    assert.equal((await shifts.getShiftReport()).data.rows.length, 2);
    const period = team.monthOf(new Date(), "UTC");
    await team.change(
      db,
      s,
      { action: "plan", revision: 1, ...plan, month: period, ids: [person.id] },
      actor,
    );
    await assert.rejects(() =>
      team.change(
        db,
        s,
        { action: "toggle", revision: 1, id: person.id },
        actor,
      ),
    );
    const updated = await team.change(
      db,
      s,
      { action: "rules", mode: "required", revision: 2 },
      actor,
    );
    const product = shop.catalog[0];
    const draft = {
      items: [
        {
          item_id: product.id,
          item_name: product.name,
          item_quantity: 2,
          sale_inline_item_price: 40,
        },
      ],
      customer_name: "Walk-in",
      sales_total: 80,
      payment_mode: "Cash",
      multi_payment: { Cash: 80 },
    };
    const submit = (extra) =>
      sales.processSale({ ...structuredClone(draft), ...extra }, "", "Add", {
        ...ctx,
      });
    const missing = await submit({});
    assert.equal(missing.status, false);
    assert.match(missing.message, /salesperson/i);
    const extra = {
      salesperson_code: "PNSELL1-" + person.badge,
      idempotencyKey: require("node:crypto").randomUUID(),
    };
    for (let i = 0; i < 2; i++) {
      const result = await submit(extra);
      assert.equal(result.status, true, result.message);
    }
    const docs = await db.collection("sales").find(s).toArray();
    assert.equal(docs.length, 1);
    assert.equal(docs[0].salesperson_credit.name, "Meena");
    assert.equal(String(docs[0].user_id), String(actor));
    const r = await report(db, s, updated, period, "UTC", "mee");
    assert.equal(r.rows[0].net, 8000);
    assert.equal(r.rows[0].incentive, 160);
    const next = await team.change(
      db,
      s,
      { action: "badge", id: person.id, revision: 3 },
      actor,
    );
    assert.throws(() => team.resolve(next, extra.salesperson_code, actor));
    // Reapply full documents in both directions without replaying a sale or stock operation.
    const peer = db.client.db("sales_team_replica");
    async function deliver(from, to, collection, filter) {
      for await (const row of from.collection(collection).find(filter)) {
        await to
          .collection(collection)
          .replaceOne({ _id: row._id }, row, { upsert: true });
      }
    }
    for (let i = 0; i < 2; i++) {
      await deliver(db, peer, "settings", s);
      await deliver(db, peer, "sales", s);
    }
    assert.equal((await team.read(peer, s)).revision, 4);
    assert.equal(
      (await report(peer, s, next, period, "UTC", "")).rows[0].incentive,
      160,
    );
    assert.equal(
      (
        await report(
          peer,
          team.scope(s.license, actor),
          next,
          period,
          "UTC",
          "",
        )
      ).rows.length,
      0,
    );
    await deliver(peer, db, "sales", s);
    assert.equal(await db.collection("sales").countDocuments(s), 1);
    const off = await sales.processSale(
      { ...structuredClone(draft), salesperson_code: "S014" },
      "",
      "Add",
      { ...ctx, branchSettings: {} },
    );
    assert.equal(off.status, true);
    const outsideCounter = await sales.processSale(
      { ...structuredClone(draft), salesperson_code: "S014" },
      "",
      "Add",
      { ...ctx, salesTeamCounter: false },
    );
    assert.equal(outsideCounter.status, true);
    assert.equal(
      await db
        .collection("sales")
        .countDocuments({ ...s, salesperson_credit: { $exists: true } }),
      1,
    );
  } finally {
    await shop.close();
  }
});


async function openTestShop() {
    const api = require('node:module').createRequire(require.resolve('../api/package.json'));
    const { MongoMemoryServer } = api('mongodb-memory-server');
    const mongoose = api('mongoose');
    const { ObjectId } = api('mongodb');
    const mongo = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongo.getUri('sales_team_test');
    async function close() {
        await mongoose.disconnect();
        await mongo.stop();
    }
    try {
        await mongoose.connect(process.env.MONGODB_URI);
        const db = mongoose.connection.db;
        const Base = api('./src/models/base.model');
        Base.database = db;
        Base.getDb = async () => db;
        const license = Base.license = new ObjectId();
        const branch_id = Base.currentBranch = new ObjectId();
        const user = Base.loggedUser = new ObjectId();
        await db.collection('branches').insertOne({ _id: branch_id, license, branch_name: 'Test Bakery', sales_prefix: 'T' });
        const customer = { _id: new ObjectId(), name: 'Test customer', license, branch_id };
        await db.collection('customers').insertOne(customer);
        const catalog = [];
        for (const [name, price] of [['Croissant',40], ['Cinnamon Roll',60], ['Sourdough',85], ['Danish Pastry',70]]) {
            const item = { _id: new ObjectId(), name, license, branch_id, selling_price: price, company_price: 10,
                available_quantity: 100, quantity: 100, track_inventory: true, unit: name==='Sourdough'?'kg':'Pc',item_weight_machine_based:name==='Sourdough',
                item_status: 'active', status: 1, tax: 0, tax_type: 'inclusive' };
            await db.collection('items').insertOne(item);
            catalog.push({ weighed:item.item_weight_machine_based, baseUnit:item.unit, id: String(item._id), name, price, sku: 'P' + catalog.length,
                image: '/static/images/demo/bakery-' + name.toLowerCase().replaceAll(' ', '-') + '.webp' });
        }
        return { db, catalog, close };
    } catch (error) {
        await close();
        throw error;
    }
}
