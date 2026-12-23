'use strict';

/*
 * Sample sales and quotes, so a demo shop looks like a shop.
 *
 * Owner ask: "Demo data filled. few sample sales, sample quote, all sample
 * include with demo data module."
 *
 * A catalogue on its own demonstrates nothing. Every report opens empty, the
 * dashboard shows zero, the quote list says there is nothing here - so the
 * parts of the product somebody is deciding about are exactly the parts they
 * cannot see. A handful of sales fixes that.
 *
 * THE OBJECTION, AND WHY IT IS ANSWERED RATHER THAN IGNORED
 *
 * Fake money in a real shop's reports is a genuine cost: for the first week
 * every figure the owner reads is wrong, and they have no way to know which
 * part is theirs. That is why:
 *
 *   - every row is tagged `demo_pack`, so it can be found and removed exactly,
 *   - the sales are DATED IN THE PAST, over the WEEK before the shop was
 *     created (owner: "demo history date should be last one week"), so
 *     today's takings - the number anybody actually watches - are the shop's
 *     own from the first sale they ring up,
 *   - the amounts are small and ordinary, not round showroom numbers,
 *   - and removing demo data removes these too.
 *
 * WHAT IT WILL NOT DO
 *
 * It will not invent stock movements or touch item quantities. A demo sale
 * that decremented stock would leave a shop whose counts are wrong before they
 * have sold anything, and stock is the one number a shopkeeper checks against
 * the shelf.
 */

const { ObjectId } = require('mongodb');
const { createHash } = require('crypto');
const foodPack = (pack) =>
  /^(restaurant|cafe|bakery|coffee|food_truck|bar_pub|icecream)$/i.test(String(pack));
const supplyNames = [
  'Pantry staples supplier',
  'Fresh dairy supplier',
  'Vegetable market supplier',
  'Food packaging supplier',
  'Kitchen hygiene supplier',
];
const supplyGroups = [
  [
    ['Long-grain rice', 'kg', 0.35, 25],
    ['Cooking oil', 'litre', 0.6, 10],
  ],
  [
    ['Fresh milk', 'litre', 0.3, 20],
    ['Butter', 'kg', 2, 2],
  ],
  [
    ['Onions', 'kg', 0.2, 15],
    ['Tomatoes', 'kg', 0.25, 10],
  ],
  [
    ['Takeaway containers', 'pack of 50', 1.2, 4],
    ['Paper napkins', 'pack of 100', 0.4, 6],
  ],
  [
    ['Dishwashing liquid', '5 litre can', 2, 2],
    ['Kitchen cleaning cloths', 'pack of 10', 0.8, 3],
  ],
];

function buildPurchaseSupplies({ items, branch, pack, now }) {
  if (!foodPack(pack) || !items.length) return [];
  const prices = items
    .map((i) => Number(i.selling_price))
    .filter((p) => p > 0)
    .sort((a, b) => a - b);
  if (!prices.length) return [];
  const anchor = prices[Math.floor(prices.length / 2)];
  const groups = supplyGroups.map((group) => group.map((line) => [...line]));
  if (/^(cafe|coffee)$/i.test(pack))
    groups[0] = [
      ['Coffee beans', 'kg', 3, 5],
      ['Tea leaves', 'kg', 2, 2],
    ];
  if (/^bakery$/i.test(pack))
    groups[0] = [
      ['Baking flour', 'kg', 0.25, 25],
      ['Sugar', 'kg', 0.3, 10],
    ];
  if (/^(cafe|coffee|bakery)$/i.test(pack))
    groups[2] = [
      ['Bananas', 'kg', 0.3, 5],
      ['Apples', 'kg', 0.7, 5],
    ];
  return groups.flatMap((group, groupIndex) =>
    group.map(([name, unit, factor, qty], index) => ({
      _id: new ObjectId(
        createHash('sha256')
          .update([branch.license, branch.branch_id, pack, groupIndex, index].join(':'))
          .digest('hex')
          .slice(0, 24)
      ),
      name,
      unit,
      company_price: round2(anchor * factor),
      selling_price: round2(anchor * factor),
      demo_purchase_supply: true,
      demo_supply_group: groupIndex,
      demo_purchase_qty: qty,
      demo_pack: pack,
      demo_seeded_at: now,
      branch_id: branch.branch_id,
      branch_name: branch.branch_name,
      license: branch.license,
      branch_access: [{ branch_id: branch.branch_id }],
      track_inventory: true,
      available_quantity: 0,
      negative_stock: false,
      ecommerce: false,
      item_status: 'regular',
      image: 'item.svg',
      category_name: 'Kitchen supplies',
      created_date: now,
      updated_date: now,
      created_by: 'Demo data',
      updated_by: 'Demo data',
    }))
  );
}

/* Enough to fill a report, few enough to scan and recognise as samples. */
const SALE_COUNT = 14;

/*
 * How the fourteen sales fall across the seven days.
 *
 * Owner: "demo history date should be last one week. same day should be
 * atleast 3 records." A flat one-or-two-a-day spread reads as a dying shop;
 * real days cluster. Busiest-recent-first, summing to SALE_COUNT, and the
 * shape is DATA so the tests can hold it to his words rather than to an
 * implementation detail.
 */
/* Index 0 = TODAY. Two sales land this morning, because the dashboard's
   big number is today's takings and a zero there on first login reads as a
   dead shop - the owner's exact report. The rest cluster over the past
   week, busiest-recent-first. Today's entries are stamped one-to-three
   HOURS ago rather than at shop-opening, so whatever timezone the shop
   resolves "today" in, a sale from two hours ago is still today. */
const SALES_PER_DAY = [2, 3, 3, 2, 2, 1, 1];
const QUOTE_COUNT = 3;

/* Deterministic, so a re-seed produces the same shop rather than a different
   one each time - and so a test can assert amounts. Seeded from the branch id
   so two shops do not look identical. */
function rng(seedText) {
  let h = 2166136261;
  const s = String(seedText || 'demo');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return ((h >>> 0) % 100000) / 100000;
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Build (but do not insert) the demo sales for a branch.
 *
 * Exported separately so the shape can be tested without a database.
 */
function buildSales({
  items,
  customers,
  customer,
  branch,
  pack,
  now,
  count = SALE_COUNT,
  userName = '',
}) {
  if (!Array.isArray(items) || !items.length) return [];
  const rand = rng(String(branch.branch_id || 'demo'));
  const sales = [];

  /* i -> how many days ago, from the per-day plan. Never today: today's
     takings must be the shop's own. */
  const dayOf = [];
  SALES_PER_DAY.forEach((n, day) => {
    for (let k = 0; k < n; k++) dayOf.push(day);
  });

  for (let i = 0; i < count; i++) {
    const daysAgo = dayOf[i] !== undefined ? dayOf[i] : 1 + (i % 7);
    const when = new Date(now.getTime() - daysAgo * 864e5);
    if (daysAgo === 0) {
      /* Hours before now, never clock-hours: a 9am stamp is tomorrow-or-
         yesterday depending on the shop's timezone, but two hours ago is
         today in every timezone the shop could be in. */
      when.setTime(
        now.getTime() - (1 + Math.floor(rand() * 2)) * 3600e3 - Math.floor(rand() * 50) * 60e3
      );
    } else {
      /* Shop hours, so the hourly report is not a flat line at midnight. */
      when.setHours(9 + Math.floor(rand() * 10), Math.floor(rand() * 60), 0, 0);
    }

    const lineCount = Math.min(items.length, 1 + Math.floor(rand() * 3));
    const candidates = [...items];
    const lines = [];
    let subtotal = 0;

    for (let j = 0; j < lineCount; j++) {
      const item = candidates.splice(Math.floor(rand() * candidates.length), 1)[0];
      const price = Number(item.selling_price) || 0;
      if (price <= 0) continue;
      const qty = 1 + Math.floor(rand() * 3);
      const lineTotal = round2(price * qty);
      subtotal += lineTotal;
      /*
       * item_quantity and total_amount are the names the REST OF THE APP uses.
       *
       * sales.helper.js writes item_quantity when a real sale is rung up, and
       * 189 places read it. The demo wrote `quantity` and `total` only, so
       * every demo sale was invisible to anything aggregating over line items -
       * the dashboard's Best Selling Products listed the right product names
       * with a quantity of 0 and an amount of 0.00 against every one of them,
       * in every shop, since the day demo sales existed.
       *
       * Both spellings are written: the aliases are what the sale screen and
       * the receipt read, and dropping them to tidy up would trade one silent
       * emptiness for another.
       */
      lines.push({
        item_id: String(item._id),
        item_name: item.name,
        name: item.name,
        item_quantity: qty,
        quantity: qty,
        item_price: price,
        unit_price: price,
        price,
        subtotal: lineTotal,
        total_amount: lineTotal,
        total: lineTotal,
        item_unit: item.unit || 'qty',
        unit: item.unit || 'qty',
        tax_rate: 0,
        tax_amount: 0,
      });
    }
    if (!lines.length) continue;

    subtotal = round2(subtotal);
    /* Spread across the sample customers when there are any, so the customer
       list and its purchase history mean something. Falls back to whatever
       single customer was passed, and then to the walk-in. */
    const pool =
      Array.isArray(customers) && customers.length ? customers : customer ? [customer] : [];
    const buyer = pool.length ? pool[i % pool.length] : null;
    sales.push({
      /*
       * A real-looking id, because the history column showed BLANK where
       * every genuine sale shows S-<token>-000001 - "id also not generated
       * properly" was the owner reading his own demo. DEMO as the token says
       * exactly what the row is, and a real sale can never collide: live ids
       * carry the shop's own token, never the word DEMO.
       */
      sales_id: 'S-DEMO-' + String(i + 1).padStart(6, '0'),
      demo_seed_version: 2,
      demo_pack: pack,
      demo_seeded_at: now,
      branch_id: branch.branch_id,
      branch_name: branch.branch_name,
      license: branch.license,
      customer_id: buyer ? buyer._id : null,
      customer_name: buyer ? buyer.name : 'Walk-in Customer',
      items: lines,
      number_of_items: lines.length,
      sales_total: subtotal,
      total_amount: subtotal,
      paid_amount: subtotal,
      /*
       * items_total is THE revenue field: the shop's own dashboard, the
       * intranet's business stats and every report sum `$items_total` -
       * and these docs did not carry it, so a fresh demo shop greeted its
       * brand-new owner with fourteen bills and ₹0 revenue on every
       * screen. The zeros beside it are the companion fields the same
       * aggregations subtract or group by; absent, they read as
       * "undefined" in histories and skew nothing only by luck.
       */
      items_total: subtotal,
      items_subtotal: subtotal,
      sales_sub_total: subtotal,
      items_return_total: 0,
      items_return_subtotal: 0,
      tax: 0,
      gst: 0,
      return_tax: 0,
      discount: 0,
      return_discount: 0,
      extra_discount: 0,
      sale_extra_discount: 0,
      round_off: 0,
      sales_round_off: 0,
      /* the staff column showed "not set" for every demo bill */
      user_name: userName || 'Demo data',
      user_id: '',
      /* Cash and card in a believable mix, so the payment-mode report has
         something to show. */
      payment_mode: rand() > 0.35 ? 'cash' : 'card',
      payment_status: 'paid',
      /* Every genuine sale carries its process; the activity views badge
         it. Without this the customer/item history showed 'undefined'. */
      sale_process: 'Add',
      sales_status: 'completed',
      created_date: when,
      date: when,
      updated_date: when,
      created_by: 'Demo data',
    });
  }
  return sales;
}

/**
 * Build (but do not insert) the demo quotes for a branch.
 */
function buildQuotes({ items, branch, pack, now, customers = [], count = QUOTE_COUNT }) {
  if (!Array.isArray(items) || !items.length) return [];
  const rand = rng(String(branch.branch_id || 'demo') + 'q');
  const names = foodPack(pack)
    ? ['Office lunch catering', 'Family celebration', 'Team breakfast']
    : ['Sample customer 1', 'Sample customer 2', 'Sample customer 3'];
  const quotes = [];

  for (let i = 0; i < count; i++) {
    const buyer = customers.length ? customers[i % customers.length] : null;
    const lineCount = Math.min(items.length, 2 + Math.floor(rand() * 3));
    const candidates = [...items];
    const lines = [];
    let subtotal = 0;

    for (let j = 0; j < lineCount; j++) {
      const item = candidates.splice(Math.floor(rand() * candidates.length), 1)[0];
      const price = Number(item.selling_price) || 0;
      if (price <= 0) continue;
      const qty = 2 + Math.floor(rand() * 8);
      const total = round2(price * qty);
      subtotal += total;
      lines.push({
        item_id: String(item._id),
        name: item.name,
        item_name: item.name,
        qty,
        quantity: qty,
        item_price: price,
        unit_price: price,
        tax_rate: 0,
        tax_amount: 0,
        tax_value: 0,
        tax_type: 'exclusive',
        discount: 0,
        line_total: total,
        total,
      });
    }
    if (!lines.length) continue;

    subtotal = round2(subtotal);
    const when = new Date(now.getTime() - (7 - i * 2) * 864e5);
    quotes.push({
      demo_seed_version: 2,
      demo_pack: pack,
      demo_seeded_at: now,
      branch_id: branch.branch_id,
      branch_name: branch.branch_name,
      license: branch.license,
      /* Prefixed so a demo quote can never take a number a real one wants. */
      quote_id: `QUO-DEMO-${i + 1}`,
      customer_id: buyer?._id || null,
      customer_name: buyer?.name || names[i % names.length],
      customer_phone: '',
      items: lines,
      charges: [],
      charges_total: 0,
      discount: 0,
      subtotal,
      tax_total: 0,
      total: subtotal,
      /* One of each, so the list demonstrates its own statuses. */
      status: i === 0 ? 'accepted' : i === 1 ? 'sent' : 'draft',
      notes: 'Sample quotation - part of the demo data.',
      created_date: when,
      date: when,
      updated_date: when,
      created_by: 'Demo data',
    });
  }
  return quotes;
}

/**
 * Build (but do not insert) the demo purchases for a branch.
 *
 * Owner: "similar tor purchase entries. proper entries." A shop being
 * evaluated looks at both sides of the counter: sales show money in,
 * receivings show stock arriving and money out, and a Purchase History that
 * opens empty says the product does not do purchasing. Five entries over the
 * same week as the sales, from the sample suppliers, restocking the sample
 * products.
 *
 * The same two hard rules as sales: dated in the PAST week and never today,
 * and NO stock movement - available_quantity is untouched, because stock is
 * the one number a shopkeeper checks against the shelf, and an invented
 * movement makes it wrong before they have traded at all.
 */
const PURCHASE_COUNT = 5;

function buildPurchases({ items, suppliers, branch, pack, now, count = PURCHASE_COUNT }) {
  if (!Array.isArray(items) || !items.length) return [];
  if (!Array.isArray(suppliers) || !suppliers.length) return [];
  const stock = items.filter((item) => item.track_inventory !== false);
  const supplies = foodPack(pack) ? items.filter((i) => i.demo_purchase_supply) : [];
  if (foodPack(pack) && !supplies.length) return [];
  const rand = rng(String(branch.branch_id || 'demo') + 'p');
  const purchases = [];

  for (let i = 0; i < count; i++) {
    const pool = supplies.length
      ? supplies.filter((item) => item.demo_supply_group === i % 5)
      : stock;
    const lineCount = supplies.length
      ? pool.length
      : Math.min(pool.length, 2 + Math.floor(rand() * 3));
    const candidates = [...pool];
    const lines = [];
    let subtotal = 0;

    for (let j = 0; j < lineCount; j++) {
      const item = candidates.splice(Math.floor(rand() * candidates.length), 1)[0];
      const price = Number(item.selling_price) || 0;
      if (price <= 0) continue;
      /* Bought below what it sells for - a shop whose demo buys at retail
         shows a margin of zero on every report, which reads as broken. */
      const cost = round2(
        Number(item.company_price || item.cost_price || item.purchase_price) || price * 0.6
      );
      const qty = item.demo_purchase_qty || 5 + Math.floor(rand() * 20);
      const total = round2(cost * qty);
      subtotal += total;
      lines.push({
        item_id: String(item._id),
        item_name: item.name,
        name: item.name,
        qty,
        item_quantity: qty,
        qty_received: qty,
        quantity: qty,
        item_price: cost,
        unit_price: cost,
        price: cost,
        cost_price: cost,
        total_amount: total,
        subtotal: total,
        total,
        item_unit: item.unit || 'qty',
        unit: item.unit || 'qty',
        tax_rate: 0,
        tax_amount: 0,
      });
    }
    if (!lines.length) continue;

    subtotal = round2(subtotal);
    const supplier = suppliers[i % suppliers.length];
    /* One purchase roughly every weekday of the demo week, oldest first. */
    const when = new Date(now.getTime() - (7 - i) * 864e5);
    when.setHours(8 + Math.floor(rand() * 8), Math.floor(rand() * 60), 0, 0);
    purchases.push({
      /* Same shape as the sale ids and for the same reason: the history
         column must never be blank, and DEMO can never collide with a live
         token. */
      receiving_id: 'R-DEMO-' + String(i + 1).padStart(6, '0'),
      /* The collection carries a UNIQUE index on receiving_number. The first
         seed omitted it, every row inserted null, the second row collided
         (E11000) and the WHOLE demo-activity write died - the owner's report
         was an empty dashboard, not a purchase complaint, which is how a
         missing field on one collection surfaced as "no sales anywhere". */
      receiving_number: 'R-DEMO-' + String(i + 1).padStart(6, '0'),
      demo_seed_version: 2,
      demo_pack: pack,
      demo_seeded_at: now,
      branch_id: branch.branch_id,
      branch_name: branch.branch_name,
      license: branch.license,
      supplier_id: supplier._id || null,
      supplier_name: supplier.name,
      /* The list renders row.supplier_phone raw - absent printed the word
         "undefined" in the Phone column of every demo purchase. */
      supplier_phone: supplier.phone || '',
      items: lines,
      /* Present and empty, because the list derives Full/Partial return
         states from this array's SHAPE. */
      items_return: [],
      number_of_items: lines.length,
      subtotal_amount: subtotal,
      items_subtotal: subtotal,
      items_total: subtotal,
      items_return_total: 0,
      items_return_subtotal: 0,
      tax: 0,
      return_tax: 0,
      total_items: lines.length,
      receiving_total: subtotal,
      total_amount: subtotal,
      paid_amount: subtotal,
      payment_mode: rand() > 0.5 ? 'cash' : 'card',
      payment_status: 'paid',
      /*
       * The app's own vocabulary, not an invented one. The list renderer
       * knows Open / Received / Cancelled (and derives the return states);
       * 'completed' fell through its else and every demo purchase wore a
       * PartialReturn badge - the owner's screenshot, exactly.
       */
      receiving_status: 'Received',
      created_date: when,
      date: when,
      updated_date: when,
      created_by: 'Demo data',
    });
  }
  return purchases;
}

/*
 * Sample customers and suppliers.
 *
 * Owner report: "supplier list or customer list not filled."
 *
 * A new shop was given exactly one of each - Walk-in Customer and General
 * Supplier - because the demo packs carry products and nothing else. So two of
 * the six things in the main menu opened looking broken, and the sample sales
 * all belonged to the same walk-in, which is not what a customer list is for.
 *
 * Kept small. Eight customers and five suppliers are enough to show what the
 * screens do - search, balances, a purchase history - without burying the
 * shop's own first real entry among strangers.
 *
 * No balances owed. A demo customer carrying an outstanding amount would put
 * money into the credit report that nobody owes, and that number is read as
 * fact. They exist to be sold to, not to be chased.
 */
const localNames = {
  IN: 'Anand,Meera,Suresh,Lakshmi,Fatima,Joseph,Priya,Ravi',
  KE: 'Amani,Kamau,Wanjiku,Otieno,Akinyi,Njeri,Baraka,Mwangi',
  GB: 'Oliver,Amelia,Jack,Sophie,Harry,Isla,George,Grace',
  US: 'Alex,Avery,Jordan,Cameron,Taylor,Casey,Morgan,Sam',
  JP: 'Hana,Ren,Yui,Sota,Yuna,Haruto,Mei,Riku',
  HK: 'Ka Yan,Chi Wai,Wing Yan,Man Kit,Mei Ling,Ho Yin,Ka Man,Tsz Hin',
  PH: 'Maria,Jose,Andrea,Paolo,Angela,Marco,Sofia,Miguel',
  LK: 'Nimal,Amali,Kasun,Dilani,Arun,Tharushi,Malik,Lakmini',
  AE: 'Amal,Omar,Noor,Saif,Hana,Khalid,Mariam,Rashid',
  DE: 'Mia,Paul,Lena,Felix,Emma,Jonas,Clara,Leon',
  FR: 'Louise,Gabriel,Alice,Jules,Chloé,Lucas,Inès,Arthur',
};
function buildPeople({ branch, pack, now, base = {}, people }) {
  const country = String(
    base.sortname ||
      require('../json/countries.json').countries.find(
        (c) =>
          c.value.toLowerCase() ===
          String(base.country || '')
            .trim()
            .toLowerCase()
      )?.sortname ||
      ''
  ).toUpperCase();
  // A currency archive alone cannot identify a country for USD, EUR etc.
  // Keep its catalogue, but only use contacts when their country matches.
  const currencies = require('../json/country_currency.json');
  const code = currencies[country];
  const matchingCountries = Object.keys(currencies).filter((k) => currencies[k] === code);
  const useArchive =
    country &&
    code &&
    (people?.countryCode
      ? people.countryCode === country
      : matchingCountries.length === 1 && people?.currency === code);
  const names = localNames[country]?.split(',');
  const role =
    pack === 'clinic_medical'
      ? 'Patient'
      : ['salon_spa', 'service_repair'].includes(pack)
        ? 'Client'
        : 'Customer';
  const supply = String(pack || 'retail').replace(/_/g, ' ');
  const fallback = (supplier) =>
    Array.from({ length: supplier ? 5 : 8 }, (_, i) => ({
      name: supplier
        ? 'Sample ' + supply + ' supplier ' + (i + 1)
        : (names?.[i] || role + ' ' + (i + 1)) + ' (sample)',
      phone: String((supplier ? 101 : 1) + i).padStart(10, '0'),
      city: base.city || '',
    }));
  /*
   * Every person gets a DISTINCT placeholder email, because suppliers carry a
   * unique index on email and the shop's own General Supplier already holds
   * the empty string. Five demo suppliers all arriving with email:'' meant the
   * first insert collided (E11000), the whole people write failed, and the
   * sales and quotes built on those people were skipped - a shop that asked
   * for sample data got products and nothing else, with the only trace one
   * line in a log on the server.
   *
   * example.com, because RFC 2606 reserves it: these addresses can never
   * deliver, never belong to anyone, and read as exactly what they are.
   */
  const common = (row, i, kind) => ({
    demo_pack: pack,
    demo_seeded_at: now,
    branch_id: branch.branch_id,
    branch_name: branch.branch_name,
    license: branch.license,
    name: row.name,
    email: kind + '.' + (i + 1) + '@example.com',
    phone: row.phone,
    address: '',
    city: row.city,
    sortname: country,
    country: base.country || '',
    country_id: base.country_id || '',
    state: base.state || '',
    gst: 'disable',
    gst_number: '',
    gst_type: 'consumer',
    date: now,
    partial_balance: false,
    /* Nobody owes anything. An invented balance lands in the credit report as
       money the shop is waiting for. */
    balance: 0.0,
    created_date: now,
    updated_date: now,
    created_by: 'Demo data',
    updated_by: 'Demo data',
  });

  const customerRows = useArchive && people?.customers?.length ? people.customers : fallback(false);
  const supplierRows = useArchive && people?.suppliers?.length ? people.suppliers : fallback(true);
  return {
    customers: customerRows.map((row, i) => common(row, i, 'customer')),
    suppliers: supplierRows.map((row, i) =>
      common(
        foodPack(pack) ? { ...row, name: supplyNames[i % 5] + ' (sample)' } : row,
        i,
        'supplier'
      )
    ),
  };
}

module.exports = {
  SALE_COUNT,
  SALES_PER_DAY,
  PURCHASE_COUNT,
  buildPurchases,
  buildPurchaseSupplies,
  supplyNames,
  QUOTE_COUNT,
  buildSales,
  buildQuotes,
  buildPeople,
  _rng: rng,
};
