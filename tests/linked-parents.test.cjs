const { test } = require("node:test");
const assert = require("node:assert/strict");
const { plan, exportRow } = require("../api/src/utils/linked-variants");
const sample = ["Blue", "青"].map((value, i) => ({
  action: "create",
  item_sku: "",
  product: "Tee",
  sku: "",
  attributes: [{ axis: "Colour", value }],
  stock: 5 + i,
  selling_price: 8,
}));
const run = (rows, items = [], seed = "abc") =>
  plan(rows, items, "test", new Map(), seed);
function valid(...args) {
  const p = run(...args);
  assert.deepEqual(p.errors, []);
  assert.ok(p.token);
  return p.operations;
}
const saved = (ops) =>
  ops.map(({ patch }, i) => ({
    ...patch,
    track_inventory: true,
    _id: String(i),
    itemid: patch.sku_id,
    variant_group_id: "g",
  }));
test("blank parent and child SKUs are allocated once and recovered after interrupted inserts", () => {
  const ops = valid(sample);
  assert.equal(new Set([ops[0].parentSku, ...ops.map((o) => o.sku)]).size, 3);
  assert.equal(ops[0].parentSku, ops[1].parentSku);
  assert.deepEqual(valid(sample), ops);
  const db = saved(ops);
  const again = valid(sample, db, "new");
  assert.deepEqual(
    again.map((o) => o.kind),
    ["skip", "skip"],
  );
  assert.deepEqual(
    again.map((o) => o.sku),
    db.map((i) => i.itemid),
  );
  const retry = valid(sample, db.slice(0, 1), "new");
  assert.deepEqual(
    retry.map((o) => o.kind),
    ["skip", "insert"],
  );
  assert.equal(retry[1].parentSku, ops[0].parentSku);
  const other = { itemid: ops[1].sku, name: "Other" };
  assert.notEqual(valid(sample, [other])[1].sku, other.itemid);
  assert.notEqual(
    valid([sample[0], { ...sample[1], sku: ops[0].sku }])[0].sku,
    ops[0].sku,
  );
});
test("parent-only edits reject child fields and exact child updates never patch parent metadata", () => {
  const db = saved(valid(sample));
  const parent = {
    action: "update",
    item_sku: db[0].variant_catalog_parent.sku,
    sku: "",
    product: "New name",
  };
  assert.deepEqual(valid([parent], db)[0].patch, { parent_name: "New name" });
  const child = {
    action: "update",
    item_sku: parent.item_sku,
    sku: db[1].itemid,
    selling_price: 12,
  };
  assert.deepEqual(valid([child], db)[0].patch, { selling_price: 12 });
  const bad = [
    { ...parent, stock: 0 },
    { ...parent, attributes: sample[0].attributes },
    { ...child, item_sku: "unknown" },
    { ...child, sku: "unknown" },
    { ...child, item_sku: "" },
    { ...child, item_barcode: "new" },
    { ...child, attributes: sample[0].attributes },
  ];
  for (const row of bad)
    assert.equal(run([row], db).token, null, JSON.stringify(row));
  const second = saved(
    valid(
      sample.map((r) => ({ ...r, item_sku: "TWO", product: "Second" })),
      [],
      "other",
    ),
  ).map((i) => ({ ...i, variant_group_id: "second" }));
  assert.equal(
    run([{ ...child, item_sku: "TWO" }], [...db, ...second]).token,
    null,
  );
  assert.equal(run([{ ...parent, sku: db[0].itemid }], db).token, null);
});
test("explicit parent, barcode, collisions and saved-group append", () => {
  const rows = sample.map((r, i) => ({
    ...r,
    item_sku: "P01",
    item_barcode: "000777",
    sku: "C" + i,
  }));
  const db = saved(valid(rows));
  assert.equal(
    valid(
      [
        {
          ...rows[0],
          action: "append",
          sku: "C3",
          attributes: [{ axis: "Colour", value: "Silver" }],
        },
      ],
      db,
    )[0].kind,
    "insert",
  );
  for (const r of [
    { item_sku: "C0" },
    { sku: "P01" },
    { barcode: "000777" },
    { product: "Other" },
    { item_sku: "" },
  ]) {
    assert.equal(run([rows[0], { ...rows[1], ...r }]).token, null);
  }
  const update = {
    ...exportRow(db[1], db[0]),
    item_sku: "P01",
    selling_price: 0,
  };
  assert.equal(valid([update], db)[0].patch.selling_price, 0);
  assert.equal(run([{ ...update, item_sku: "P02" }], db).token, null);
  assert.equal(run([{ ...rows[0], sku: "" }], db).token, null);
});

test("deleted parent identity survives only in its original unambiguous branch group", () => {
  const { catalogue } = require("../api/src/utils/linked-catalogue");
  const rows = [
    ...sample,
    { ...sample[0], attributes: [{ axis: "Colour", value: "Red" }] },
  ].map((r) => ({ ...r, item_sku: "P2" }));
  const docs = saved(valid(rows)).map((x) => ({ ...x, branch_id: "north" }));
  docs[0].del_status = 1;
  const resolve = (documents, input) => {
    const { items, retired } = catalogue(structuredClone(documents), "north");
    return plan(input, items, "scope", new Map(), "abc", retired);
  };
  assert.equal(resolve(docs, rows).token, null);
  const edit = [
    { action: "update", item_sku: "P2", sku: docs[1].itemid, selling_price: 0 },
  ];
  assert.deepEqual(resolve(docs, edit).operations[0].patch, {
    selling_price: 0,
  });
  assert.equal(resolve(docs.slice(1), rows).token, null);
  assert.equal(
    resolve([...docs, { ...docs[0], _id: "duplicate" }], edit).token,
    null,
  );
  assert.equal(
    resolve([{ ...docs[0], branch_id: "south" }, ...docs.slice(1)], edit).token,
    null,
  );
  assert.equal(
    resolve(
      [docs[0]],
      rows.map((r) => ({ ...r, product: "Unrelated" })),
    ).token,
    null,
  );
});
