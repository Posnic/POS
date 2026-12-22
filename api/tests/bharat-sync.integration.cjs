'use strict';
// Run with POSNIC_GATEWAY_ROOT pointing to the companion Gateway checkout.
// Real agent + gateway router, HTTP and Mongo; authentication is a test fixture.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient: ApiClient, ObjectId: ApiId } = require('mongodb');
const express = require('express');
const gatewayRoot = process.env.POSNIC_GATEWAY_ROOT;
test(
  'two tills exchange register payments, unit snapshots, quotes and clear markers without replaying stock',
  { skip: !gatewayRoot },
  async () => {
    const { pushCollection, pullCollection } = require(
      path.join(gatewayRoot, 'apps/sync-agent/src/sync')
    );
    const { SyncState } = require(path.join(gatewayRoot, 'apps/sync-agent/src/state'));
    const { createSyncRouter } = require(
      path.join(gatewayRoot, 'apps/sync-gateway/src/routes/sync')
    );
    const { MongoClient, ObjectId } = require(
      require.resolve('mongodb', { paths: [path.join(gatewayRoot, 'apps/sync-agent')] })
    );
    const mongo = await MongoMemoryServer.create();
    const client = await MongoClient.connect(mongo.getUri());
    const apiClient = await ApiClient.connect(mongo.getUri());
    let server;
    try {
      const cloud = client.db('cloud'),
        a = client.db('till_a'),
        b = client.db('till_b'),
        foreign = client.db('foreign_till');
      const branch = new ObjectId(),
        otherBranch = new ObjectId(),
        license = new ObjectId(),
        itemId = new ObjectId(),
        saleId = new ObjectId();
      await cloud.collection('branches').insertMany([{ _id: branch }, { _id: otherBranch }]);
      const app = express();
      app.use(express.json({ limit: '25mb' })); // Match the Gateway for full 500-record requests.
      app.use((req, res, next) => {
        const id = req.get('authorization')?.replace('Bearer ', '');
        if (!['a', 'b', 'foreign', 'split-a', 'split-b', 'split-foreign', 'batch-a', 'batch-b', 'batch-foreign'].includes(id)) return res.sendStatus(401);
        req.device = {
          deviceId: id,
          tenantDb: id.startsWith('batch-') ? 'batch_cloud' : id.startsWith('split-') ? 'split_cloud' : 'cloud',
          branches: [String(id.endsWith('foreign') ? otherBranch : branch)],
        };
        next();
      });
      app.use('/v1/sync', createSyncRouter(client));
      app.use((err, req, res, next) => res.status(500).json({ error: err.message }));
      server = app.listen(0, '127.0.0.1');
      await new Promise((resolve) => server.once('listening', resolve));
      const cfg = (id) => ({
        deviceToken: id,
        gatewayUrl: 'http://127.0.0.1:' + server.address().port,
      });
      await require('./parked-batch-sync.cjs')({
        uri: mongo.getUri(), client, apiClient, branch, otherBranch, license, cfg, SyncState, pushCollection, pullCollection,
      });
      // Independent checkpoints keep this real correction separate from the historical fixtures.
      {
        const issuer = client.db('split_a'), peer = client.db('split_b');
        const target = client.db('split_cloud'), outside = client.db('split_other');
        const stateA = new SyncState(issuer), stateB = new SyncState(peer), denied = new SyncState(outside);
        const sid = new ObjectId(), rid = new ObjectId();
        const base = { branch_id: branch, license, updated_date: new Date(Date.now() - 10000) };
        const shop = { _id: branch, license, allow_payment_correction: true,
          enable_multi_payment: true, payment_methods_initialized: true };
        await target.collection('branches').insertMany([shop, { _id: otherBranch, license }]);
        await issuer.collection('branches').insertOne(shop);
        await issuer.collection('payment_method').insertMany(['Cash', 'Card'].map(payment_value =>
          ({ ...base, payment_value, enabled: true })));
        await issuer.collection('sales').insertOne({ ...base, _id: sid, sales_id: 'S1', sale_process: 'Add',
          currencyCode: 'INR', currencyDigits: 2, sales_total: 40, paid_amount: 40, payment_status: 'Paid',
          payment_mode: 'Cash', multi_payment: { Cash: 40 }, cashregister_id: String(rid) });
        await issuer.collection('cashregister').insertOne({ ...base, _id: rid, register_status: 'Opened',
          register_sales: [{ sales_id: sid, register_amount: 40, register_paymentmode: 'Cash',
            multi_payment: { Cash: 40 } }] });
        const lanes = ['sales', 'cashregister'];
        async function exchange() {
          for (const name of lanes) {
            assert.equal(await pushCollection(issuer, stateA, cfg('split-a'), name), 1);
            await pullCollection(peer, stateB, cfg('split-b'), name);
          }
        }
        await exchange();
        const service = require('../src/services/payment-correction');
        const r = { db: apiClient.db('split_a'), params: { id: String(sid) },
          user: { _id: new ApiId(), username: 'Test', access: { sales: { read: true, write: true } } },
          tenantContext: { branchId: new ApiId(String(branch)), licenseId: new ApiId(String(license)) } };
        const session = { branchId: String(branch), licenseId: String(license), register: { id: String(rid) } };
        r.body = { revision: (await service.read(r)).revision, requestId: String(new ApiId()),
          payments: [{ method: 'Cash', amount: 15.25 }, { method: 'Card', amount: 24.75 }],
          reason: 'Mixed payment missed' };
        // Lose the local write response between receipt and drawer, and again
        // immediately after drawer projection. Neither checkpoint may skip a job.
        const local = r.db;
        for (const phase of ['before', 'after']) {
          r.db = { collection(name) {
            const coll = local.collection(name);
            if (name !== 'cashregister') return coll;
            return new Proxy(coll, { get(target, key) {
              if (key === 'updateOne') return async (filter, update, options) => {
                if (!update.$inc?.payment_correction_revision) return target.updateOne(filter, update, options);
                if (phase === 'after') await target.updateOne(filter, update, options);
                throw Error('interrupted drawer');
              };
              const value = target[key];
              return typeof value === 'function' ? value.bind(target) : value;
            } });
          } };
          await assert.rejects(service.save(r, session), /interrupted drawer/);
          r.db = local;
          for (const name of lanes) {
            await pushCollection(issuer, stateA, cfg('split-a'), name);
            await pullCollection(peer, stateB, cfg('split-b'), name);
          }
          for (const db of [target, peer]) {
            const bill = await db.collection('sales').findOne({ _id: sid });
            const shift = await db.collection('cashregister').findOne({ _id: rid });
            assert.equal(Boolean(bill.payment_correction_pending), false, 'local recovery journal crossed tills');
            assert.equal(bill.payment_mode, 'Cash');
            assert.equal(shift.register_sales[0].register_paymentmode, 'Cash');
            assert.equal(shift.payment_correction_locks?.length || 0, 0);
          }
        }
        assert.equal((await service.save(r, session)).duplicate, true);
        assert.equal((await peer.collection('sales').findOne({ _id: sid })).payment_mode, 'Cash');
        await exchange();
        async function checkSplit(db) {
          const bill = await db.collection('sales').findOne({ _id: sid });
          const drawer = await db.collection('cashregister').findOne({ _id: rid });
          assert.deepEqual(bill.multi_payment, { Cash: 15.25, Card: 24.75 });
          assert.equal(bill.payment_corrections.length, 1);
          assert.equal(bill.payment_correction_pending, undefined);
          assert.equal(drawer.register_sales.length, 1);
          assert.deepEqual(drawer.register_sales[0].multi_payment, bill.multi_payment);
          assert.equal(drawer.register_sales[0].payment_correction_id, r.body.requestId);
          assert.equal(drawer.payment_correction_revision, 1);
          assert.equal(drawer.payment_correction_locks?.length || 0, 0);
        }
        for (const db of [issuer, target, peer]) await checkSplit(db);
        for (const name of lanes) {
          await stateB.setPullSince(name, null);
          await pullCollection(peer, stateB, cfg('split-b'), name);
          await pullCollection(outside, denied, cfg('split-foreign'), name);
          assert.equal(await outside.collection(name).countDocuments(), 0);
        }
        await checkSplit(peer);
        // Cloud-originated jobs may unlock with the very same timestamp.
        // The peer must resume at that row, before any later receipt.
        for (const name of lanes) {
          const pending = name === 'sales' ? { payment_correction_pending: { id: 'cloud' } } :
            { payment_correction_locks: ['cloud'] };
          const first = new ObjectId(), busy = new ObjectId(), last = new ObjectId();
          const updated_date = new Date(Date.now() + 1000);
          const records = target.collection(name);
          await records.insertMany([first, busy, last].map(_id =>
            ({ ...base, _id, updated_date, ...(_id === busy ? pending : {}) })));
          await pullCollection(peer, stateB, cfg('split-b'), name);
          assert.ok(await peer.collection(name).findOne({ _id: first }));
          assert.equal(await peer.collection(name).findOne({ _id: busy }), null);
          assert.equal(await peer.collection(name).findOne({ _id: last }), null);
          await records.updateOne({ _id: busy }, { $unset: { [Object.keys(pending)[0]]: '' } });
          await pullCollection(peer, stateB, cfg('split-b'), name);
          assert.equal(await peer.collection(name).countDocuments({ _id: { $in: [first, busy, last] } }), 3);
        }
        console.log('PASS interrupted receipt and register jobs stayed local in both directions and resumed in order');
        console.log('PASS offline split correction converged on receipt and drawer after retry, replay and branch isolation');
      }
      const sa = new SyncState(a),
        sb = new SyncState(b),
        sf = new SyncState(foreign);
      const now = new Date();
      // Branch presentation settings use the existing tenant-global branch lane.
      await cloud
        .collection('branches')
        .updateOne(
          { _id: branch },
          {
            $set: {
              enable_multi_payment: true,
              license,
              country: 'IN',
              branch_fssai_number: '01234567890123',
              printall: false,
              store_telephone: '+442079460123',
              receipt_designs: {
                quoteFooter: {
                  source: 'thirukkural',
                  order: 'sequential',
                  quotes: [],
                  showQr: true,
                  qrSizeMm: 18,
                },
                layouts: {
                  80: { blocks: [{ id: 'totals', type: 'totals', taxDisplay: 'hidden' }] },
                },
              },
              updated_date: now,
            },
          }
        );
      await pullCollection(a, sa, cfg('a'), 'branches');
      assert.equal((await a.collection('branches').findOne({ _id: branch })).printall, false);
      assert.equal((await a.collection('branches').findOne({ _id: branch })).store_telephone, '+442079460123');
      const receiptSettings = require('../src/services/receipt-layout');
      const retailScope = { branchId: String(branch), licenseId: String(license) };
      const localShop = apiClient.db('till_a');
      const current = (await receiptSettings.edit(localShop, retailScope, null)).data;
      assert.equal(current.presentation.branch_fssai_number, '01234567890123');
      const renewal = await receiptSettings.edit(localShop, retailScope, {
        revision: current.revision, optionsOnly: true, foodLicence: '00123456789012',
      });
      assert.equal(renewal.data.canEditFoodLicence, true);
      assert.equal(
        (await a.collection('branches').findOne({ _id: branch })).receipt_designs.quoteFooter
          .qrSizeMm,
        18
      );
      assert.equal(
        (await a.collection('branches').findOne({ _id: branch })).receipt_designs.layouts['80']
          .blocks[0].taxDisplay,
        'hidden'
      );
      await a
        .collection('branches')
        .updateOne(
          { _id: branch },
          {
            $set: {
              'receipt_designs.quoteFooter.qrSizeMm': 26,
              printall: true,
              store_telephone: '+442079460456',
              updated_date: new Date(Date.now() + 1000),
            },
          }
        );
      await pushCollection(a, sa, cfg('a'), 'branches');
      await pullCollection(b, sb, cfg('b'), 'branches');
      assert.equal(
        (await cloud.collection('branches').findOne({ _id: branch })).receipt_designs.quoteFooter
          .qrSizeMm,
        26
      );
      assert.equal(
        (await b.collection('branches').findOne({ _id: branch })).receipt_designs.quoteFooter
          .qrSizeMm,
        26
      );
      assert.equal(
        (await b.collection('branches').findOne({ _id: branch })).receipt_designs.layouts['80']
          .blocks[0].taxDisplay,
        'hidden'
      );
      await sb.setPullSince('branches', null);
      await pullCollection(b, sb, cfg('b'), 'branches');
      assert.equal(await b.collection('branches').countDocuments({ _id: branch }), 1);
      for (const target of [cloud, b]) {
        assert.equal((await target.collection('branches').findOne({ _id: branch })).printall, true);
        assert.equal((await target.collection('branches').findOne({ _id: branch })).store_telephone, '+442079460456');
        assert.equal(await target.collection('branches').countDocuments({ _id: otherBranch, store_telephone: { $exists: true } }), 0);
        assert.equal((await target.collection('branches').findOne({ _id: branch })).branch_fssai_number, '00123456789012');
        assert.equal(await target.collection('branches').countDocuments({ _id: otherBranch, branch_fssai_number: { $exists: true } }), 0);
        assert.equal(await target.collection('branches').countDocuments({ _id: otherBranch, printall: true }), 0);
        assert.equal(await target.collection('sales').countDocuments(), 0);
      }

      const localProof = {
        cancel_hold_test: { quantity: 1, opening: 5.952, operation: 'cancel-test' },
        hold_test: { quantity: 3.048, closing: 6.952 },
        hold_restored: { quantity: 1, closing: 5.952, released: true },
      };
      await a.collection('sale_hold_commands').insertOne({
        _id: 'released-test', license, branch_id: branch, state: 'released', reason: 'shortage',
      });
      const conversion = { unit: 'ft', base_unit: 'm', factor: 0.3048, price: 32 };
      await a
        .collection('items')
        .insertOne({
          _id: itemId,
          license,
          branch_id: branch,
          unit: 'm',
          stock_locations: ['Rack 5 / Shelf 2'],
          selling_units: [{ unit: 'ft', factor: 0.3048, price: 32 }],
          available_quantity: 6.952,
          extension_stock_effects: localProof,
          updated_date: now,
        });
      await a
        .collection('sales')
        .insertOne({
          _id: saleId,
          license,
          branch_id: branch,
          sale_process: 'Hold',
          hold_initial_reservations: [{ item_id: String(itemId), quantity: 3.048 }],
          sales_total: 320,
          multi_payment: { 'ROOM PENDING': 320 },
          captain_payments: [
            { method: 'ROOM PENDING', amount: 320, reference: '234', printReference: true },
          ],
          items: [
            {
              item_id: String(itemId),
              item_unit: 'ft',
              item_quantity: 10,
              unit_conversion: conversion,
            },
          ],
          receipt_quote: require('../src/helpers/receipt-quote').select(
            { source: 'thirukkural', order: 'sequential', showQr: true },
            'S222'
          ),
          updated_date: now,
        });
      for (const name of ['items', 'sales']) {
        assert.equal(await pushCollection(a, sa, cfg('a'), name), 1);
        assert.equal(await pullCollection(b, sb, cfg('b'), name), 1);
        assert.equal(await pullCollection(foreign, sf, cfg('foreign'), name), 0);
      }
      assert.deepEqual((await b.collection('items').findOne({ _id: itemId })).stock_locations, [
        'Rack 5 / Shelf 2',
      ]);
      for (const replica of [cloud, b]) {
        const item = await replica.collection('items').findOne({ _id: itemId });
        assert.equal(item.available_quantity, 6.952);
        assert.equal(item.extension_stock_effects, undefined);
        assert.equal(await replica.collection('sale_hold_commands').countDocuments(), 0);
      }
      const received = await b.collection('sales').findOne({ _id: saleId });
      assert.deepEqual(received.items[0].unit_conversion, conversion);
      assert.deepEqual(received.hold_initial_reservations, [
        { item_id: String(itemId), quantity: 3.048 },
      ]);
      assert.equal(
        require('../src/helpers/sale-payment-summary').receiptRows(received)[0].method,
        'ROOM PENDING · 234'
      );
      assert.equal(
        (await cloud.collection('sales').findOne({ _id: saleId })).captain_payments[0]
          .printReference,
        true
      );
      assert.equal(received.receipt_quote.url, 'https://www.posnic.com/tools/thirukural/222');
      assert.deepEqual(
        received.receipt_quote,
        require('../src/helpers/receipt-quote').select(
          { source: 'thirukkural', order: 'sequential', showQr: true },
          'S222'
        )
      );
      assert.equal(
        (await b.collection('items').findOne({ _id: itemId })).available_quantity,
        6.952
      );
      const parked = require('../src/services/parked-sales');
      const scope = { branchId: String(branch), licenseId: license, userId: new ApiId() };
      const till = apiClient.db('till_b');
      const { count, revision } = await parked.reviewClear(till, scope);
      assert.equal(count, 1);
      assert.deepEqual(await parked.clearAll(till, { ...scope, revision }), { cleared: 1 });
      assert.equal((await parked.reviewClear(till, scope)).count, 0);
      // Classic re-clearing the same hold must not duplicate the marker.
      assert.deepEqual(await parked.clearAll(till, scope), { changed: true });
      assert.equal(await pushCollection(b, sb, cfg('b'), 'settings'), 1);
      assert.equal(await pullCollection(a, sa, cfg('a'), 'settings'), 1);
      for (const database of [a, b, cloud]) {
        assert.equal(await database.collection('sales').countDocuments(), 1);
        const visible = await database
          .collection('sales')
          .aggregate(parked.visibilityStages())
          .toArray();
        assert.equal(visible.length, 0);
        assert.equal(
          (await database.collection('items').findOne({ _id: itemId })).available_quantity,
          6.952
        );
      }
      // Reconnect/retry from the beginning does not duplicate a sale or reapply stock.
      await sb.setPullSince('sales', null);
      await pullCollection(b, sb, cfg('b'), 'sales');
      await sb.setPushSince('settings', null);
      await pushCollection(b, sb, cfg('b'), 'settings');
      assert.equal(await b.collection('sales').countDocuments(), 1);
      assert.equal(
        await cloud.collection('settings').countDocuments({ kind: 'parked_sale_clearance' }),
        1
      );
      // Use the actual till writer with the API's driver. A shift row is
      // replicated as state. Receiving it must not collect payment again.
      const register = apiClient.db('till_a').collection('cashregister');
      // The shared base repository starts a connection on import. Bind it
      // to this isolated fixture before loading the register repository.
      const BaseModel = require('../src/models/base.model');
      BaseModel.mongoClient = apiClient;
      BaseModel.database = apiClient.db('till_a');
      const RegisterRepository = require('../src/repositories/register.repository');
      const repository = new RegisterRepository({ getCollection: async () => register });
      const shift = {
        registerId: new ApiId(), licenseId: new ApiId(String(license)),
        branchId: new ApiId(String(branch)), userId: new ApiId(), deviceId: 'A',
      };
      const linked = new ApiId(), drawer = new ApiId();
      await register.insertOne({
        _id: shift.registerId, register_id: drawer, license: shift.licenseId, branch_id: shift.branchId,
        register_status: 'Opened', current_user_id: shift.userId, lock_device_id: 'A',
        opening_float: 25, register_sales: [], date: new Date(),
      });
      const row = {
        sales_id: linked, date: new Date(), register_amount: 0, register_tax: 0,
        register_discount: 0, register_paymentmode: '', multi_payment: {},
      };
      assert.equal((await repository.addSaleRegisterEntry({ ...shift, registerData: row })).status, true);
      for (const methods of [{}, { Cash: 50, Card: 70 }, { Cash: 120 }]) {
        const amount = Object.values(methods).reduce((total, value) => total + value, 0);
        if (amount) {
          const edit = await repository.updateSaleRegisterEntry({
            ...shift, saleId: linked,
            registerData: { ...row, register_amount: amount, register_paymentmode: Object.keys(methods).join(', '), multi_payment: methods },
          });
          assert.equal(edit.status, true);
        }
        assert.equal(await pushCollection(a, sa, cfg('a'), 'cashregister'), 1);
        assert.equal(await pullCollection(b, sb, cfg('b'), 'cashregister'), 1);
        assert.equal(await pullCollection(foreign, sf, cfg('foreign'), 'cashregister'), 0);
        for (const database of [a, cloud, b]) {
          const session = await database.collection('cashregister').findOne({});
          assert.equal(session.register_sales.length, 1);
          assert.equal(String(session.register_sales[0].sales_id), String(linked));
          assert.equal(session.register_sales[0].register_amount, amount);
          assert.deepEqual(session.register_sales[0].multi_payment, methods);
          assert.equal(repository._expectedCashAtClose(session), 25 + (methods.Cash || 0));
        }
      }
      await sb.setPullSince('cashregister', null);
      await pullCollection(b, sb, cfg('b'), 'cashregister');
      assert.equal((await b.collection('cashregister').findOne({})).register_sales.length, 1);
      // Resume on B, then pull the newer lock back to A. The two tills
      // must agree on ownership without replaying the opening float or sale.
      const nextTill = new RegisterRepository({
        getCollection: async () => till.collection('cashregister'),
        branchId: shift.branchId, licenseId: shift.licenseId, user: { _id: shift.userId },
      });
      const resumed = await nextTill.registeraddInsert({
        register_Id: String(drawer), expected_session: String(shift.registerId),
        opening_float: '0', lock_device_id: 'B',
      });
      assert.equal(resumed.status, true);
      assert.equal(await pushCollection(b, sb, cfg('b'), 'cashregister'), 1);
      await pullCollection(a, sa, cfg('a'), 'cashregister');
      assert.equal((await repository.validateSessionOwner(shift.registerId, shift.userId, 'A')).status, false);
      assert.equal((await nextTill.validateSessionOwner(shift.registerId, shift.userId, 'B')).status, true);
      for (const database of [a, cloud, b]) {
        const session = await database.collection('cashregister').findOne({});
        assert.equal(session.lock_device_id, 'B');
        assert.equal(session.register_sales.length, 1);
        assert.equal(repository._expectedCashAtClose(session), 145);
      }
      assert.equal(await pullCollection(foreign, sf, cfg('foreign'), 'cashregister'), 0);
      console.log('PASS register moved to B, A refused after sync, expected cash 145 on both');
      const drawerCount = {
        register_row_Id: String(shift.registerId), payment_Type: 'cash',
        countedAmount: 144, lock_device_id: 'B',
      };
      assert.equal((await nextTill.registerCountedAmount(drawerCount)).status, true);
      assert.equal(await pushCollection(b, sb, cfg('b'), 'cashregister'), 1);
      await pullCollection(a, sa, cfg('a'), 'cashregister');
      const counted = await a.collection('cashregister').findOne({});
      assert.deepEqual(counted.countedAmount, [{ paymenttype: 'cash', value: 144 }]);
      assert.equal(counted.register_status, 'Opened');
      const closed = await nextTill.registercloseUpdate({
        cash_register_id: drawerCount.register_row_Id, lock_device_id: 'B', reviewed_counts: { cash: 144 },
      });
      assert.equal(closed.status, true);
      assert.equal(await pushCollection(b, sb, cfg('b'), 'cashregister'), 1);
      await pullCollection(a, sa, cfg('a'), 'cashregister');
      await sa.setPullSince('cashregister', null);
      await pullCollection(a, sa, cfg('a'), 'cashregister');
      for (const database of [a, cloud, b]) {
        const session = await database.collection('cashregister').findOne({});
        assert.equal(session.register_status, 'Closed');
        assert.equal(session.closing_expected, 145);
        assert.equal(session.closing_counted, 144);
        assert.equal(session.over_short, -1);
        assert.equal(session.register_sales.length, 1);
      }
      assert.equal(await pullCollection(foreign, sf, cfg('foreign'), 'cashregister'), 0);
      console.log('PASS B count then close, A and cloud agree on 145, 144, -1 after replay');
      // A newer cloud item configuration travels back; old sale conversion remains unchanged.
      await cloud
        .collection('items')
        .updateOne(
          { _id: itemId },
          {
            $set: {
              selling_units: [],
              stock_locations: [],
              updated_date: new Date(Date.now() + 1000),
            },
          }
        );
      await pullCollection(a, sa, cfg('a'), 'items');
      assert.deepEqual((await a.collection('items').findOne({ _id: itemId })).extension_stock_effects, localProof);
      assert.deepEqual((await a.collection('items').findOne({ _id: itemId })).selling_units, []);
      assert.deepEqual((await a.collection('items').findOne({ _id: itemId })).stock_locations, []);
      await pullCollection(b, sb, cfg('b'), 'items');
      assert.deepEqual((await b.collection('items').findOne({ _id: itemId })).stock_locations, []);
      assert.equal(await foreign.collection('items').countDocuments(), 0);
      assert.deepEqual(
        (await a.collection('sales').findOne({ _id: saleId })).items[0].unit_conversion,
        conversion
      );
      assert.equal(
        require('../src/helpers/sale-payment-summary').receiptRows(
          await a.collection('sales').findOne({ _id: saleId })
        )[0].method,
        'ROOM PENDING · 234'
      );
      // A configured tender travels as state. Replaying a sale never
      // collects again, and a later disable cannot rewrite its receipt.
      const card = new ObjectId();
      const splitSale = new ObjectId();
      await cloud.collection('payment_method').insertOne({
        _id: card, license, branch_id: branch, payment_field: 'Card', enabled: true, updated_date: new Date(),
      });
      await pullCollection(a, sa, cfg('a'), 'payment_method');
      assert.equal((await a.collection('payment_method').findOne({ _id: card })).enabled, true);
      assert.equal((await b.collection('branches').findOne({ _id: branch })).enable_multi_payment, true);
      await a.collection('sales').insertOne({
        _id: splitSale, balance_collection_id: 'synthetic-collection', license, branch_id: branch, sales_total: 120, payment_status: 'Paid', dine_type: '',
        payment_mode: 'Cash, Card', multi_payment: { Cash: 50, Card: 70 }, updated_date: new Date(),
        currencyCode: 'INR', currencyDigits: 2,
        payment_corrections: [{
          id: 'historical-correction', actor: 'Cashier', reason: 'Mixed payment missed', at: new Date(),
          before: [{ method: 'Cash', amount: 120 }],
          after: [{ method: 'Cash', amount: 50 }, { method: 'Card', amount: 70 }],
        }],
      });
      await pushCollection(a, sa, cfg('a'), 'sales');
      await pullCollection(b, sb, cfg('b'), 'sales');
      await a.collection('payment_method').updateOne({ _id: card }, {
        $set: { enabled: false, updated_date: new Date() },
      });
      await pushCollection(a, sa, cfg('a'), 'payment_method');
      await pullCollection(b, sb, cfg('b'), 'payment_method');
      await sb.setPullSince('sales', null);
      await pullCollection(b, sb, cfg('b'), 'sales');
      for (const database of [a, cloud, b]) {
        assert.equal((await database.collection('payment_method').findOne({ _id: card })).enabled, false);
        const sales = await database.collection('sales').find({ _id: splitSale }).toArray();
        assert.equal(sales.length, 1);
        assert.equal(sales[0].balance_collection_id, 'synthetic-collection');
        assert.equal(sales[0].dine_type, '', 'Retail receipts must remain free of restaurant labels');
        assert.deepEqual(require('../src/helpers/sale-payment-summary').rows(sales[0]), [
          { method: 'Cash', amount: 50 }, { method: 'Card', amount: 70 },
        ]);
        assert.equal((await database.collection('items').findOne({ _id: itemId })).available_quantity, 6.952);
      }
      for (const name of ['sales', 'payment_method']) {
        await pullCollection(foreign, sf, cfg('foreign'), name);
        assert.equal(await foreign.collection(name).countDocuments(), 0);
      }
      console.log('PASS split 50 cash, 70 card, drawer 75, disabled method, replay and isolation');

      // Opt only the synthetic tenant into the existing delete rollout.
      await client.db(process.env.CONTROL_DB || 'posnic_control').collection('tenants')
        .insertOne({ tenantDb: 'cloud', deletePropagation: 'on' });
      const settings = new (require('../src/models/setting.model'))();
      settings.getCollection = async (name) => apiClient.db('till_a').collection(name);
      settings.branchId = shift.branchId;
      settings.licenseId = shift.licenseId;
      assert.equal((await settings.deletePaymentFiledModel(String(card))).status, true);
      assert.equal((await settings.deletePaymentFiledModel(String(card))).status, false);
      assert.equal(await a.collection('payment_method').countDocuments({ _id: card }), 0);
      assert.equal(await pushCollection(a, sa, cfg('a'), 'recycle_bin'), 1);
      const agentConfig = require(path.join(gatewayRoot, 'apps/sync-agent/sync-config.json'));
      const deletes = { deletePropagation: 'on', collections: Object.keys(agentConfig.collections) };
      await pullCollection(b, sb, cfg('b'), 'recycle_bin', deletes);
      await sb.setPullSince('recycle_bin', null);
      await pullCollection(b, sb, cfg('b'), 'recycle_bin', deletes);
      await pullCollection(foreign, sf, cfg('foreign'), 'recycle_bin', deletes);
      assert.equal(await foreign.collection('recycle_bin').countDocuments({ _id: card }), 0);
      // Gateway applies the deletion asynchronously after acknowledging the push.
      for (let i = 0; i < 100 && await cloud.collection('payment_method').findOne({ _id: card }); i++)
        await new Promise((resolve) => setTimeout(resolve, 20));
      for (const database of [a, cloud, b]) {
        assert.equal(await database.collection('payment_method').findOne({ _id: card }), null);
        assert.equal(await database.collection('recycle_bin').countDocuments({
          _id: card, document_name: 'payment_method',
        }), 1);
        const receipt = await database.collection('sales').findOne({ _id: splitSale });
        assert.deepEqual(receipt.multi_payment, { Cash: 50, Card: 70 });
        const audit = require('../src/services/receipt-audit')(receipt, {}, { access: { sales: { write: true } } });
        assert.equal(audit.entries.length, 1);
        assert.equal(audit.currencyCode, 'INR');
        assert.equal(audit.entries[0].before[0].amount, 120);
        assert.deepEqual(audit.entries[0].after, [{ method: 'Cash', amount: 50 }, { method: 'Card', amount: 70 }]);
        assert.equal(receipt.payment_correction_pending, undefined);
      }
      console.log('PASS one historical correction on issuer, cloud and peer after replay and payment method removal');
      console.log('PASS payment method removal, replay, branch isolation and historical split');

      const credit = new (require('../src/services/credit.service'))();
      // A corrected deferred draft materializes only after its original sale.
      const contacts = require('../src/services/sale-customer');
      const source = apiClient.db('till_a');
      const contactScope = { branchId: new ApiId(String(branch)), license: new ApiId(String(license)) };
      const draft = {
        customer_name: 'Deferred buyer', create_customer_on_save: true, customer_new_only: true,
        customer_phone: '+447700900124',
      };
      const planned = await contacts.plan(source, contactScope, draft, ['phone']);
      assert.equal(planned.pending, true);
      const deferredBill = new ApiId();
      await source.collection('sales').insertOne({
        _id: deferredBill, branch_id: contactScope.branchId, license: contactScope.license,
        customer_creation_pending: true, customer_id: planned.id, customer_name: draft.customer_name,
        customer_phone: draft.customer_phone, sales_id: 'DEFERRED-1', sale_process: 'Add',
        sales_total: 40, payment_status: 'Paid', payment_pending: 0, updated_date: new Date(),
      });
      await contacts.finish(source, contactScope, deferredBill);
      await contacts.finish(source, contactScope, deferredBill);
      assert.equal(await b.collection('customers').countDocuments({ name: draft.customer_name }), 0);
      const buyer = new ObjectId(), creditBill = new ObjectId();
      const attribution = { id: 'seller-1', name: 'Test seller', code: 'S014', via: 'badge',
        cashier: 'Test cashier', at: new Date() };
      // Run before the credit fixture advances the sales checkpoint into the future.
      // A partially returned bill is shared as a snapshot. A missing original
      // register entry leaves a review flag, never an instruction to pay again.
      BaseModel.database = source;
      BaseModel.currentBranch = shift.branchId;
      BaseModel.license = shift.licenseId;
      BaseModel.loggedUser = shift.userId;
      BaseModel.loggedUserName = 'Return fixture';
      await source.collection('branches').updateOne({ _id: shift.branchId },
        { $set: { license: shift.licenseId, time_zone: 'Asia/Kolkata' } });
      const returnedSale = new ApiId(), product = new ApiId();
      const scopeFields = { branch_id: shift.branchId, license: shift.licenseId };
      await source.collection('items').insertOne({
        ...scopeFields, _id: product, item_name: 'Return fixture', available_quantity: 6,
        track_inventory: true, company_price: 10, updated_date: new Date(),
      });
      const unit = { item_id: String(product), item_name: 'Return fixture', item_quantity: 1,
        item_price: 20, total_amount: 20, tax: 0, tax_type: 'inclusive' };
      await source.collection('sales').insertOne({
        ...scopeFields, _id: returnedSale, sales_id: 'RETURN-TEST', cashregister_id: String(shift.registerId),
        sale_process: 'Add', payment_status: 'Paid', sales_total: 40, items_return: [],
        items: [{ ...unit, item_quantity: 2, total_amount: 40 }], date: new Date(), updated_date: new Date(),
      });
      const refunds = require('../src/repositories/sale.repository');
      const command = { sales_id: String(returnedSale), items: [unit], items_return: [unit], print: false };
      const refund = await refunds.returnSalesOrder(command);
      assert.equal(refund.status, true, JSON.stringify(refund));
      assert.deepEqual(refund.data.review_required, ['register']);
      assert.equal((await refunds.returnSalesOrder(command)).statusCode, 409);
      for (const lane of ['sales', 'items', 'stocklogs']) {
        await pushCollection(a, sa, cfg('a'), lane);
        await pullCollection(b, sb, cfg('b'), lane);
        await sb.setPullSince(lane, null);
        await pullCollection(b, sb, cfg('b'), lane);
        await pullCollection(foreign, sf, cfg('foreign'), lane);
      }
      const itemKey = new ObjectId(String(product)), saleKey = new ObjectId(String(returnedSale));
      for (const database of [a, cloud, b]) {
        const bill = await database.collection('sales').findOne({ _id: saleKey });
        assert.ok(bill, 'Missing return on ' + database.databaseName);
        assert.equal(bill.items_return_total, 20);
        assert.equal(bill.items[0].item_quantity, 1);
        assert.equal(bill.return_refund_transactions.length, 1);
        assert.deepEqual(bill.items_return[0].returnArray.review_required, ['register']);
        assert.equal(bill.return_refund_lock, undefined);
        assert.equal((await database.collection('items').findOne({ _id: itemKey })).available_quantity, 7);
        assert.equal(await database.collection('stocklogs').countDocuments({view_item_id: itemKey}), 1);
      }
      assert.equal(await foreign.collection('sales').countDocuments({ _id: saleKey }), 0);
      assert.equal(await foreign.collection('stocklogs').countDocuments({view_item_id: itemKey}), 0);
      console.log('PASS partial return, shared review, single stock movement, replay and branch isolation');

      // Refund an older receipt and one of this shift's receipts. Only the
      // active drawer changes. Replicate the result and re-read it twice.
      const activeId = new ApiId(), currentSale = new ApiId(), olderSale = new ApiId();
      const opened = new Date(Date.now() - 60000);
      const sessions = source.collection('cashregister');
      await sessions.insertOne({
        ...scopeFields, _id: activeId, register_id: drawer, register_opendate: opened,
        register_status: 'Opened', current_user_id: shift.userId, lock_device_id: 'A',
        register_sales: [{sales_id: currentSale, register_amount:40, register_paymentmode:'Cash',
          registerItems_return_total:0, multi_payment:{Cash:40}}],
        opening_float:25, date:opened, updated_date:new Date(),
      });
      for (const id of [currentSale, olderSale]) {
        await source.collection('sales').insertOne({
          ...scopeFields, _id:id, sales_id:'R-'+String(id), sale_process:'Add', payment_status:'Paid',
          cashregister_id:String(id === currentSale ? activeId : shift.registerId),
          sales_total:40, multi_payment:{Cash:40}, items_return:[],
          items:[{...unit,item_quantity:2,total_amount:40}], date:new Date(), updated_date:new Date(),
        });
        const input={...command,sales_id:String(id),return_register_id:String(activeId)};
        const recorded=await refunds.returnSalesOrder(input,{deviceId:'A'});
        assert.equal(recorded.status,true,JSON.stringify(recorded));
        assert.equal(recorded.data.review_required,undefined);
        assert.equal((await refunds.returnSalesOrder(input,{deviceId:'A'})).statusCode,409);
      }
      for (const lane of ['cashregister','sales','items','stocklogs']) {
        await pushCollection(a,sa,cfg('a'),lane);
        await pullCollection(b,sb,cfg('b'),lane);
        await sb.setPullSince(lane,null);
        await pullCollection(b,sb,cfg('b'),lane);
        await pullCollection(foreign,sf,cfg('foreign'),lane);
      }
      const activeKey=new ObjectId(String(activeId));
      for (const database of [a,cloud,b]) {
        const session=await database.collection('cashregister').findOne({_id:activeKey});
        const closedSession=await database.collection('cashregister').findOne({_id:new ObjectId(String(shift.registerId))});
        assert.equal(closedSession.closing_expected,145);
        assert.equal(closedSession.register_sales.length,1);
        assert.equal(session.register_sales.length,2);
        assert.equal(session.register_sales[0].multi_payment.Cash,20);
        const movement=session.register_sales[1];
        assert.equal(movement.multi_payment.Cash,-20);
        assert.equal(movement.refund_sale_id,String(olderSale));
        const old=await database.collection('sales').findOne({_id:new ObjectId(String(olderSale))});
        assert.equal(movement.refund_id,String(old.items_return[0].returnArray.returnObjId));
        assert.equal(old.items_return[0].returnArray.cashregister_id,String(activeId));
        assert.equal(repository._expectedCashAtClose(session),25);
        assert.equal((await database.collection('items').findOne({_id:itemKey})).available_quantity,9);
        assert.equal(await database.collection('stocklogs').countDocuments({view_item_id:itemKey}),3);
      }
      assert.equal(await foreign.collection('cashregister').countDocuments({_id:activeKey}),0);
      console.log('PASS cash refund in current and prior shifts, net 25 after replay, closed shift unchanged');

      // A failed replacement leaves the previous shift's cash refund on
      // this drawer. Only its audit outcome travels to other tills.
      {
        const sales = source.collection('sales');
        const sale = await sales.findOne({ _id: olderSale });
        const row = sale.items_return[0].returnArray;
        const replacement = new ApiId(), actor = String(shift.userId);
        const register = String(activeId), original = String(olderSale), returnId = String(row.returnObjId);
        const requestId = 'review-cash-exchange';
        const fingerprint = require('../src/utils/order-request-fingerprint');
        const request = { exchangeReturn: { id: original }, exchangeRevision: 'review',
          originalNumber: sale.sales_id, exchangeCredit: 20, sales_total: 30 };
        await sales.updateOne({ _id: olderSale }, { $set: { updated_date: new Date(),
          'items_return.0.returnArray.exchange': { replacement_id: String(replacement), currencyDigits: 2,
            price: 30, direction: 'collect', difference: 10 } } });
        await source.collection('sale_exchange_commands').insertOne({ ...scopeFields, actor, register,
          _id: fingerprint({ shop: String(license), branch: String(branch), actor, requestId }),
          state: 'cash_review', replacement, returnId, original, originalNumber: sale.sales_id,
          returnNumber: row.returnId, credit: 20,
          hash: fingerprint({ request, device: shift.deviceId, shift: register }) });
        const perform = (mode, refundApproval) => require('../src/services/exchange-settlement').open(source,
          { ...shift, register: { id: register } }, { ...request, idempotencyKey: requestId, refundApproval }, mode);
        const sync = async () => {
          await pushCollection(a, sa, cfg('a'), 'sales');
          await pullCollection(b, sb, cfg('b'), 'sales');
        };
        await sync();
        const key = { _id: new ObjectId(original) };
        assert.ok((await b.collection('sales').findOne(key)).items_return[0].returnArray.exchange);
        const approved = require('../src/utils/approval-token.util').signApproval({
          action: 'refund', cashier_user_id: actor, entity_id: returnId, approved_by_user_id: String(new ApiId()) });
        assert.equal((await perform('return-only')).response.status, 409);
        assert.equal((await perform('return-only', approved)).response.body.data.return_only, true);
        assert.equal((await perform('status')).response.body.data.return_only, true);
        await sync();
        await sb.setPullSince('sales', null);
        await pullCollection(b, sb, cfg('b'), 'sales');
        await pullCollection(foreign, sf, cfg('foreign'), 'sales');
        for (const database of [a, cloud, b]) {
          const retained = (await database.collection('sales').findOne(key)).items_return[0].returnArray;
          assert.equal(retained.exchange, undefined);
          assert.equal(retained.exchange_resolution.outcome, 'return_only');
          assert.equal(retained.exchange_resolution.replacement_id, String(replacement));
          assert.equal(retained.itemsTotalAmount, 20);
          assert.equal(await database.collection('sales').countDocuments({ _id: new ObjectId(String(replacement)) }), 0);
          assert.equal(repository._expectedCashAtClose(await database.collection('cashregister').findOne({ _id: activeKey })), 25);
          assert.equal(await database.collection('stocklogs').countDocuments({ view_item_id: itemKey }), 3);
          if (database !== a) assert.equal(await database.collection('sale_exchange_commands').countDocuments(), 0);
        }
        assert.equal(await foreign.collection('sales').countDocuments(key), 0);
        console.log('PASS retained cash refund on previous sale after sync and replay, no second stock or drawer entry');
      }

      // Linked exchange facts arrive independently. No local exchange
      // execution state is needed to find the other receipt on a second till.
      const originalId = new ApiId(), replacementId = new ApiId(), returnObject = new ApiId();
      const customerFields = { customer_id: new ApiId(), customer_name: 'Exchange test buyer' };
      const commonExchange = { ...scopeFields, payment_status: 'Paid', date: new Date(), updated_date: new Date() };
      await source.collection('sales').insertOne({
        ...commonExchange, ...customerFields, _id: originalId, sales_id: 'X-ORIGINAL', sales_total: 20, sale_process: 'FullReturn',
        items: [], items_return_total: 20, items_return: [{ returnArray: {
          returnId: 'RET-X', returnObjId: returnObject, itemsTotalAmount: 20,
          exchange: { replacement_id: String(replacementId), completed: true, price: 30, difference: 10, direction: 'collect' },
        } }],
      });
      await source.collection('sale_exchange_commands').insertOne({ ...scopeFields, state: 'started' });
      await pushCollection(a, sa, cfg('a'), 'sales');
      await source.collection('sales').insertOne({
        ...commonExchange, ...customerFields, updated_date: new Date(), _id: replacementId, sales_id: 'X-REPLACEMENT',
        sale_process: 'Add', sales_total: 30, items: [unit],
        exchange_origin: { sale_id: String(originalId), number: 'X-ORIGINAL', return_id: 'RET-X', return_object_id: String(returnObject),
          direction: 'collect', difference: 10, credit: 20, price: 30 },
        payment_mode: 'Cash', multi_payment: { Cash: 30 }, cashregister_id: String(shift.registerId),
      });
      await pushCollection(a, sa, cfg('a'), 'sales');
      await pullCollection(b, sb, cfg('b'), 'sales');
      {
        const receipts = b.collection('sales');
        const first = await receipts.findOne({ sales_id: 'X-ORIGINAL' });
        const second = await receipts.findOne({ sales_id: 'X-REPLACEMENT' });
        assert.equal(require('../src/services/exchange-receipts').verified(first, second), false);
        const request = { customer_id: String(customerFields.customer_id),
          exchangeReturn: { id: String(originalId) }, exchangeRevision: 'review' };
        const fingerprint = require('../src/utils/order-request-fingerprint');
        const actor = String(shift.userId), requestId = 'reconnect-exchange-links';
        const registerId = String(shift.registerId);
        await source.collection('sale_exchange_commands').insertOne({ ...scopeFields,
          _id: fingerprint({ shop: String(license), branch: String(branch), actor, requestId }),
          state: 'linking', replacement: replacementId, returnId: String(returnObject),
          hash: fingerprint({ request, device: shift.deviceId, shift: registerId }),
          result: { _id: String(replacementId), original_id: String(originalId), sale_number: 'X-REPLACEMENT',
            return_id: 'RET-X', credit: 20, price: 30, direction: 'collect', difference: 10 } });
        const repair = mode => require('../src/services/exchange-settlement').open(source,
          { ...shift, register: { id: registerId }, customerAccess: true },
          { ...request, idempotencyKey: requestId }, mode);
        assert.equal((await repair('status')).response.body.data.submission_outcome, 'links_pending');
        assert.equal((await repair('links')).response.status, 200);
        assert.equal((await repair('links')).response.body.data.duplicate, true);
        await pushCollection(a, sa, cfg('a'), 'sales');
        await pullCollection(b, sb, cfg('b'), 'sales');
        assert.equal(require('../src/services/exchange-receipts').verified(
          await receipts.findOne({ sales_id: 'X-ORIGINAL' }), await receipts.findOne({ sales_id: 'X-REPLACEMENT' })), true);
        console.log('PASS incomplete exchange becomes linked on incremental sync, issuer retry is read only');
      }
      for (const [target, state, device] of [[b, sb, 'b'], [foreign, sf, 'foreign']]) {
        await pullCollection(target, state, cfg(device), 'sales');
        await state.setPullSince('sales', null);
        await pullCollection(target, state, cfg(device), 'sales');
      }
      for (const database of [cloud, b]) {
        const originals = await database.collection('sales').find({ sales_id: 'X-ORIGINAL' }).toArray();
        assert.equal(originals.length, 1);
        const block = originals[0].items_return[0].returnArray;
        const linked = await database.collection('sales').findOne({ _id: new ObjectId(block.exchange.replacement_id) });
        assert.equal(linked.exchange_origin.sale_id, String(originalId));
        assert.equal(linked.exchange_origin.return_object_id, String(block.returnObjId));
        assert.equal(linked.exchange_origin.completed, true);
        assert.equal(String(linked.customer_id), String(customerFields.customer_id));
        assert.equal(linked.customer_name, customerFields.customer_name);
        assert.equal(require('../src/services/exchange-receipts').verified(originals[0], linked), true);
        const mismatch = { ...linked, customer_id: new ObjectId() };
        assert.equal(require('../src/services/exchange-receipts').verified(originals[0], mismatch), false);
        assert.equal(await database.collection('sale_exchange_commands').countDocuments(), 0);
      }
      assert.equal(await foreign.collection('sales').countDocuments({ sales_id: /^X-/ }), 0);
      console.log('PASS exchange customer and links on cloud and reconnected till after replay, foreign branch excluded');

      // The wallet ledger stays local even when both halves of the exchange
      // are readable at the other till after an interrupted pull.
      const owner = new ApiId(), from = new ApiId(), to = new ApiId(), creditId = new ApiId();
      const movement = { direction: 'collect', difference: 10, completed: true, price: 30 };
      const receiptBase = { ...commonExchange, customer_id: owner, updated_date: new Date() };
      const ownerKey = new ObjectId(String(owner));
      await source.collection('customers').insertOne({ ...scopeFields, _id: owner, name: 'Wallet points fixture',
        balance: 0, loyalty: { points: 23 }, updated_date: new Date() });
      await source.collection('sales').insertMany([
        { ...receiptBase, _id: from, sales_id: 'WX-1', sales_total: 20, sale_process: 'FullReturn', items: [],
          payment_mode: 'Wallet', multi_payment: { Wallet: 20 }, wallet_amount: 20, items_return_total: 20,
          items_return: [{ returnArray: { returnId: 'RET-WX', returnObjId: creditId, itemsTotalAmount: 20,
            refund_allocation: { Cash: 0, Wallet: 20 }, points_reversed: 2, exchange: { ...movement,
              replacement_id: String(to), points: { restored: 0, removed: 2, earned: 3 } } } }] },
        { ...receiptBase, _id: to, sales_id: 'WX-2', loyalty_award: { points: 3 }, sales_total: 30, sale_process: 'Add', items: [unit],
          payment_mode: 'Cash, Wallet', multi_payment: { Cash: 5, Wallet: 25 }, wallet_amount: 25,
          exchange_origin: { ...movement, sale_id: String(from), number: 'WX-1', return_id: 'RET-WX',
            credit: 20, return_object_id: String(creditId) } },
      ]);
      await source.collection('transaction').insertMany([
        { ...scopeFields, _id: creditId, customer_id: owner, sale_id: from, type: 'in', amount: 20 },
        { ...scopeFields, customer_id: owner, sale_id: to, type: 'out', amount: 25 },
      ]);
      for (const lane of ['customers', 'sales']) {
        await pushCollection(a, sa, cfg('a'), lane);
        for (const [target, state, device] of [[b, sb, 'b'], [foreign, sf, 'foreign']]) {
          await pullCollection(target, state, cfg(device), lane);
          await state.setPullSince(lane, null);
          await pullCollection(target, state, cfg(device), lane);
        }
      }
      for (const database of [cloud, b]) {
        const receipts = await database.collection('sales').find({ sales_id: /^WX-/ }).sort({ sales_id: 1 }).toArray();
        assert.equal(receipts.length, 2);
        assert.equal(require('../src/services/exchange-receipts').verified(...receipts), true);
        assert.deepEqual(receipts[0].items_return[0].returnArray.exchange.points, { restored: 0, removed: 2, earned: 3 });
        assert.equal(receipts[1].loyalty_award.points, 3);
        const holder = await database.collection('customers').findOne({ _id: ownerKey });
        assert.equal(holder.balance, 0);
        assert.equal(holder.loyalty.points, 23);
        assert.equal(await database.collection('transaction').countDocuments({ customer_id: ownerKey }), 0);
        assert.equal(await database.collection('loyalty_ledger').countDocuments({ customer_id: ownerKey }), 0);
      }
      assert.equal(await foreign.collection('sales').countDocuments({ sales_id: /^WX-/ }), 0);
      assert.equal(await foreign.collection('customers').countDocuments({ _id: ownerKey }), 0);
      console.log('PASS wallet exchange pair, points and tenders match after replay without copying debit or credit');

      // The register can be idle for an entire count. Sync must pick up
      // edits without relying on a later sale, cash movement or close.
      const counts = new RegisterRepository({
        getCollection: async () => sessions, user: { _id: shift.userId },
        branchId: shift.branchId, licenseId: shift.licenseId,
      });
      const counter = { register_id: String(activeId), lock_device_id: 'A' };
      const countInput = n => ({
        ...counter, denomination_values: [{ cash: '0.5', value: String(n), amount: String(n / 2) }],
      });
      for (const n of [1, 3, 0]) {
        const beforeCount = await sessions.findOne({ _id: activeId });
        if (n === 3) {
          assert.equal((await counts.deleteCashDenominationModel({ ...counter, lock_device_id: 'B' })).statusCode, 409);
          assert.equal((await counts.registerDenomsubmitModel({ ...countInput(8), lock_device_id: 'B' })).statusCode, 409);
          assert.deepEqual(await sessions.findOne({ _id: activeId }), beforeCount);
          // Offline edit followed by the same submission after losing a reply.
          assert.equal((await counts.registerDenomsubmitModel(countInput(n))).status, true);
          const offline = await b.collection('cashregister').findOne({ _id: activeKey });
          assert.equal(offline.cashDenomDetail[0][0][0].value, '1');
        }
        const result = n ? await counts.registerDenomsubmitModel(countInput(n))
          : await counts.deleteCashDenominationModel(counter);
        assert.equal(result.status, true, JSON.stringify(result));
        const latest = await sessions.findOne({ _id: activeId });
        assert.ok(latest.updated_date > beforeCount.updated_date);
        await pushCollection(a, sa, cfg('a'), 'cashregister');
        await pullCollection(b, sb, cfg('b'), 'cashregister');
        const firstPull = await b.collection('cashregister').findOne({ _id: activeKey });
        assert.deepEqual(firstPull.cashDenomDetail, (await a.collection('cashregister').findOne({ _id: activeKey })).cashDenomDetail);
        await sb.setPullSince('cashregister', null);
        await pullCollection(b, sb, cfg('b'), 'cashregister');
        await pullCollection(foreign, sf, cfg('foreign'), 'cashregister');
        for (const database of [a, cloud, b]) {
          const session = await database.collection('cashregister').findOne({ _id: activeKey });
          assert.equal(session.cashDenomDetail?.length, n ? 1 : 0, database.databaseName + ' count ' + n);
          if (n) {
            const [snapshot] = session.cashDenomDetail;
            assert.equal(String(snapshot.remove_id), String(activeId));
            assert.deepEqual(snapshot[0], countInput(n).denomination_values);
          }
          assert.equal(repository._expectedCashAtClose(session), 25);
        }
        assert.equal(await foreign.collection('cashregister').countDocuments({ _id: activeKey }), 0);
        console.log('PASS independent count, replay and scope', n);
      }

      const cardSale = new ApiId();
      const tender = { Card: 40 };
      await sessions.updateOne({ _id: activeId }, { $push: { register_sales: {
        sales_id: cardSale, register_amount: 40, register_paymentmode: 'Card',
        registerItems_return_total: 0, multi_payment: tender,
      } }, $set: { updated_date: new Date() } });
      const cardDoc = {
        ...scopeFields, _id: cardSale, sales_id: 'CARD-TEST', sale_process: 'Add', payment_status: 'Paid',
        cashregister_id: String(activeId), sales_total: 40, multi_payment: tender, payment_mode: 'Card',
        manual_card_amount: 40, items_return: [], items: [{ ...unit, item_quantity: 2, total_amount: 40 }],
        date: new Date(), updated_date: new Date(),
      };
      await source.collection('sales').insertOne(cardDoc);
      const manual = { ...command, sales_id: String(cardSale), return_register_id: String(activeId),
        refund_revision: require('../src/services/modern-return').revision(cardDoc), manual_refund_method: 'Card' };
      const recordedCard = await refunds.returnSalesOrder(manual, { deviceId: 'A' });
      assert.equal(recordedCard.status, true, JSON.stringify(recordedCard));
      assert.equal(recordedCard.data.review_required, undefined);
      assert.equal((await refunds.returnSalesOrder(manual, { deviceId: 'A' })).statusCode, 409);
      for (const lane of ['cashregister', 'sales', 'items', 'stocklogs']) {
        await pushCollection(a, sa, cfg('a'), lane);
        await pullCollection(b, sb, cfg('b'), lane);
        await sb.setPullSince(lane, null);
        await pullCollection(b, sb, cfg('b'), lane);
        await pullCollection(foreign, sf, cfg('foreign'), lane);
      }
      const cardKey = new ObjectId(String(cardSale));
      for (const database of [a, cloud, b]) {
        const receipt = await database.collection('sales').findOne({ _id: cardKey });
        assert.equal(receipt.manual_card_amount, 40);
        assert.deepEqual(receipt.multi_payment, tender);
        assert.equal(receipt.items_return[0].returnArray.manual_refund_method, 'Card');
        assert.equal(receipt.return_refund_transactions.length, 1);
        assert.equal(receipt.return_refund_transactions[0].manual_refund_method, 'Card');
        const session = await database.collection('cashregister').findOne({ _id: activeKey });
        assert.deepEqual(session.register_sales[2].multi_payment, { Card: 20 });
        assert.equal(repository._expectedCashAtClose(session), 25);
        assert.equal((await database.collection('items').findOne({ _id: itemKey })).available_quantity, 10);
        assert.equal(await database.collection('stocklogs').countDocuments({view_item_id: itemKey}), 4);
      }
      assert.equal(await foreign.collection('sales').countDocuments({ _id: cardKey }), 0);
      console.log('PASS manual card refund replicated as a fact, one return, cash unchanged');
      // Return a previous shift's split receipt without modifying its original register.
      const mixedDoc = {
        ...cardDoc, _id: new ApiId(), sales_id: 'SPLIT-TEST', cashregister_id: String(shift.registerId),
        multi_payment: { Cash: 12, Card: 28 }, payment_mode: 'Cash, Card',
        manual_card_amount: 28, updated_date: new Date(),
      };
      const previousSession = await sessions.findOne({ _id: new ApiId(String(shift.registerId)) });
      assert.ok(previousSession);
      await source.collection('sales').insertOne(mixedDoc);
      const allocation = { Cash: 5.25, Card: 14.75 };
      const mixedInput = { ...manual, sales_id: String(mixedDoc._id), refund_preview: 20,
        refund_revision: require('../src/services/modern-return').revision(mixedDoc), refund_allocation: allocation };
      const resultMixed = await refunds.returnSalesOrder(mixedInput, { deviceId: 'A' });
      assert.equal(resultMixed.status, true, JSON.stringify(resultMixed));
      assert.equal(resultMixed.data.review_required, undefined);
      assert.equal((await refunds.returnSalesOrder(mixedInput, { deviceId: 'A' })).statusCode, 409);
      assert.deepEqual(await sessions.findOne({ _id: previousSession._id }), previousSession);
      for (const lane of ['cashregister', 'sales', 'items', 'stocklogs']) {
        await pushCollection(a, sa, cfg('a'), lane);
        await pullCollection(b, sb, cfg('b'), lane);
        await sb.setPullSince(lane, null);
        await pullCollection(b, sb, cfg('b'), lane);
        await pullCollection(foreign, sf, cfg('foreign'), lane);
      }
      const mixedKey = new ObjectId(String(mixedDoc._id));
      for (const database of [a, cloud, b]) {
        const receipt = await database.collection('sales').findOne({ _id: mixedKey });
        assert.deepEqual(receipt.items_return[0].returnArray.refund_allocation, allocation);
        const copy = require('../src/services/return-receipt').project(receipt);
        assert.equal(copy.items[0].item_quantity, 2);
        assert.equal(copy.receipt_returns.net, 20);
        assert.deepEqual(copy.receipt_returns.refunds[0].methods,
          [{ method: 'Cash', amount: 5.25 }, { method: 'Card', amount: 14.75 }]);
        assert.equal(receipt.return_refund_transactions.length, 1);
        assert.deepEqual(receipt.return_refund_transactions[0].refund_allocation, allocation);
        const session = await database.collection('cashregister').findOne({ _id: activeKey });
        assert.deepEqual(session.register_sales[3].multi_payment, { Cash: -5.25, Card: -14.75 });
        assert.equal(repository._expectedCashAtClose(session), 19.75);
        assert.equal((await database.collection('items').findOne({ _id: itemKey })).available_quantity, 11);
        assert.equal(await database.collection('stocklogs').countDocuments({view_item_id: itemKey}), 5);
      }
      assert.equal(await foreign.collection('sales').countDocuments({ _id: mixedKey }), 0);
      console.log('PASS split refund in later shift, net cash 19.75 after replay, old drawer unchanged');
      // Reconcile a failed replacement against this earlier-shift refund.
      // No terminal operation or till command is transported with the audit.
      {
        const original = String(mixedDoc._id), actor = String(shift.userId), register = String(activeId);
        const replacement = new ApiId(), returnId = resultMixed.data.sale_id;
        const terminal = { refundCash: 5.25, refundCard: 14.75, paymentCash: 10, paymentCard: 20 };
        const requestId = 'manual-exchange-review';
        const fingerprint = require('../src/utils/order-request-fingerprint');
        const request = { originalNumber: mixedDoc.sales_id, exchangeReturn: { id: original, method: 'Cash, Card' },
          exchangeCredit: 20, exchangeRevision: 'review', sales_total: 30,
          cardRefundConfirmed: true, cardPaymentConfirmed: true,
          exchangeSplit: require('../src/services/exchange-split').breakdown({ currencyDigits: 2 }, 20, 30, allocation, 10) };
        const command = { ...scopeFields, actor, register, terminal, allocation,
          _id: fingerprint({ shop: String(license), branch: String(branch), actor, requestId }),
          state: 'terminal_review', replacement, returnId, original, originalNumber: mixedDoc.sales_id,
          returnNumber: resultMixed.data.return_id, credit: 20,
          hash: fingerprint({ request, device: shift.deviceId, shift: register }) };
        await source.collection('sale_exchange_commands').insertOne(command);
        await source.collection('sales').updateOne({ _id: mixedDoc._id }, { $set: {
          'items_return.0.returnArray.exchange': { replacement_id: String(replacement), currencyDigits: 2,
            price: 30, difference: 10, direction: 'collect' }, updated_date: new Date() } });
        const approval = require('../src/utils/approval-token.util').signApproval({
          action: 'refund', cashier_user_id: actor, entity_id: returnId, approved_by_user_id: String(new ApiId()) });
        const finish = terminalReview => require('../src/services/exchange-settlement').open(source,
          { ...shift, register: { id: register }, manualMethods: ['Card'] },
          { ...request, idempotencyKey: requestId, refundApproval: approval, terminalReview }, 'return-only');
        const pull = async () => {
          await pushCollection(a, sa, cfg('a'), 'sales');
          await pullCollection(b, sb, cfg('b'), 'sales');
          await pullCollection(foreign, sf, cfg('foreign'), 'sales');
        };
        await pull();
        assert.ok((await b.collection('sales').findOne({ _id: mixedKey })).items_return[0].returnArray.exchange);
        const active = await sessions.findOne({ _id: activeId });
        assert.equal((await finish({ ...terminal, paymentCash: 0 })).response.status, 409);
        assert.equal((await finish(terminal)).response.body.data.return_only, true);
        assert.equal((await finish(terminal)).response.body.data.return_only, true);
        assert.deepEqual(await sessions.findOne({ _id: activeId }), active);
        assert.deepEqual(await sessions.findOne({ _id: previousSession._id }), previousSession);
        await pull();
        await sb.setPullSince('sales', null);
        await pull();
        for (const database of [a, cloud, b]) {
          const bill = await database.collection('sales').findOne({ _id: mixedKey });
          const row = bill.items_return[0].returnArray;
          assert.equal(row.exchange, undefined);
          assert.deepEqual(row.exchange_resolution.terminal_review, terminal);
          assert.deepEqual(row.refund_allocation, allocation);
          assert.equal(bill.return_refund_transactions.length, 1);
          assert.equal(await database.collection('sales').countDocuments({ _id: new ObjectId(String(replacement)) }), 0);
          assert.equal(repository._expectedCashAtClose(await database.collection('cashregister').findOne({ _id: activeKey })), 19.75);
          assert.equal(await database.collection('stocklogs').countDocuments({ view_item_id: itemKey }), 5);
          if (database !== a) assert.equal(await database.collection('sale_exchange_commands').countDocuments(), 0);
        }
        assert.equal(await foreign.collection('sales').countDocuments({ _id: mixedKey }), 0);
        console.log('PASS manual terminal reconciliation replicated, cash 19.75 unchanged, mismatched review refused');
      }

      // Only the issuer can credit an original wallet debit. The receipt and
      // current balance travel normally, without replicating the local journal.
      const walletId = new ApiId(), walletBuyer = new ApiId();
      const walletDoc = {
        ...scopeFields, _id: walletId, sales_id: 'WALLET-TEST', customer_id: walletBuyer,
        payment_status: 'Paid', sale_process: 'Add', items_return: [], sales_total: 40,
        multi_payment: { Wallet: 40 }, wallet_amount: 40, payment_mode: 'Wallet',
        items: [{ ...unit, item_quantity: 2, total_amount: 40 }], cashregister_id: String(activeId),
        date: new Date(), updated_date: new Date(),
      };
      await source.collection('customers').insertOne({ ...scopeFields, _id: walletBuyer,
        name: 'Wallet fixture', partial_balance: true, balance: 0, updated_date: new Date() });
      await source.collection('transaction').insertMany([
        { ...scopeFields, customer_id: walletBuyer, amount: 40, type: 'in' },
        { ...scopeFields, customer_id: walletBuyer, amount: 40, type: 'out', sale_id: walletId,
          description: 'Add sale wallet', sale_total: 40, pending: 0 },
      ]);
      await source.collection('sales').insertOne(walletDoc);
      await sessions.updateOne({ _id: activeId }, { $push: { register_sales: {
        sales_id: walletId, register_amount: 40, register_paymentmode: 'Wallet',
        registerItems_return_total: 0, multi_payment: { Wallet: 40 },
      } }, $set: { updated_date: new Date() } });
      const scopeWallet = { ...shift, branchSettings: {}, walletAccess: true, register: { id: String(activeId) } };
      const modern = require('../src/services/modern-return');
      const lookup = { id: String(walletId) };
      const initial = await modern.review(source, scopeWallet, lookup, false);
      assert.equal(initial.body.wallet, true, JSON.stringify(initial));
      const selection = { ...lookup, revision: initial.body.revision, lines: [{ key: initial.body.lines[0].key, quantity: 1 }] };
      const quote = await modern.review(source, scopeWallet, selection, false);
      const request = { ...selection, confirm: quote.body.confirm };
      const verified = await modern.review(source, scopeWallet, request, true);
      const savedWallet = await refunds.returnSalesOrder(verified.command, { deviceId: 'A' });
      assert.equal(savedWallet.status, true, JSON.stringify(savedWallet));
      assert.equal(savedWallet.data.review_required, undefined);
      assert.equal((await modern.review(source, scopeWallet, request, true)).status, 409);
      assert.equal((await modern.review(source, scopeWallet, lookup, false)).body.wallet, true);
      assert.equal((await modern.review(source, { ...scopeWallet, walletAccess: false }, lookup, false)).body.unavailable, true);
      for (const lane of ['customers', 'cashregister', 'sales', 'items', 'stocklogs']) {
        await pushCollection(a, sa, cfg('a'), lane);
        await pullCollection(b, sb, cfg('b'), lane);
        await sb.setPullSince(lane, null);
        await pullCollection(b, sb, cfg('b'), lane);
        await pullCollection(foreign, sf, cfg('foreign'), lane);
      }
      const billId = new ObjectId(String(walletId)), accountId = new ObjectId(String(walletBuyer));
      for (const database of [a, cloud, b]) {
        const receipt = await database.collection('sales').findOne({ _id: billId });
        assert.deepEqual(receipt.items_return[0].returnArray.refund_allocation, { Cash: 0, Wallet: 20 });
        const returned = require('../src/services/return-receipt').project(receipt);
        assert.deepEqual(returned.receipt_returns.refunds[0].methods, [{ method: 'Wallet', amount: 20 }]);
        const session = await database.collection('cashregister').findOne({ _id: activeKey });
        assert.deepEqual(session.register_sales[4].multi_payment, { Wallet: 20 });
        assert.equal(repository._expectedCashAtClose(session), 19.75);
        assert.equal((await database.collection('customers').findOne({ _id: accountId })).balance, 20);
        assert.equal(await database.collection('transaction').countDocuments({ sale_id: billId, type: 'in' }), database === a ? 1 : 0);
        assert.equal(await database.collection('wallet_checkouts').countDocuments({ _id: accountId }), 0);
        assert.equal((await database.collection('items').findOne({ _id: itemKey })).available_quantity, 12);
        assert.equal(await database.collection('stocklogs').countDocuments({view_item_id: itemKey}), 6);
      }
      assert.equal((await modern.review(apiClient.db('till_b'), scopeWallet, lookup, false)).body.unavailable, true);
      assert.equal(await foreign.collection('sales').countDocuments({ _id: billId }), 0);
      assert.equal(await foreign.collection('customers').countDocuments({ _id: accountId }), 0);
      console.log('PASS wallet return credit issuer only, shared balance and receipt, replay, denied and replica read-only');

      // Model the issuer crash after a verified rejection and return,
      // using the credited wallet above. The peer has no execution leases.
      {
        const original = String(walletId), customer = String(walletBuyer), actor = String(shift.userId);
        const sales = source.collection('sales'), members = source.collection('customers');
        const service = new (require('../src/services/loyalty.service'))();
        const rewards = require('../src/services/exchange-points');
        const rules = { enabled: true, earn_points: 1, earn_amount: 10 };
        // Seed the historical earning snapshot directly on this synthetic
        // partial return. The live earn writer only stamps unreturned sales.
        await service.earn(walletBuyer, { amount: 40, saleId: walletId, config: rules, ctx: shift });
        const issued = await source.collection('loyalty_ledger').findOne({ sale_id: walletId, type: 'earn' });
        const Loyalty = require('../src/services/loyalty.service');
        const award = Loyalty.awardSnapshot(issued._id, issued.points, 40, rules, Loyalty.computeEarn(40, rules, 0).tier);
        await sales.updateOne({ _id: walletId }, { $set: { loyalty_award: award } });
        const bill = await sales.findOne({ _id: walletId });
        const row = bill.items_return[0].returnArray;
        const wallet = (await members.findOne({ _id: walletBuyer })).loyalty;
        const replacement = new ApiId(), token = new ApiId(), returnId = String(row.returnObjId);
        const adjustment = { points: 2, amount: 20, source: bill.loyalty_award.source };
        const plan = rewards.prepare(rewards.price({ wallet, rules, adjustment }, 30), customer, replacement, shift);
        assert.equal(await rewards.reserve(source, bill, plan, adjustment), true);
        await source.collection('wallet_checkouts').insertOne({ ...scopeFields, _id: walletBuyer, sale_id: replacement,
          token, amount: 20, total: 30, before: 20, previous: null });
        await sales.updateOne({ _id: walletId }, { $set: { 'items_return.0.returnArray.points_reversed': 2,
          'items_return.0.returnArray.exchange': { replacement_id: String(replacement), points: plan.movements,
            currencyCode: 'INR', currencyDigits: 2, price: 30, difference: 10, direction: 'collect' }, updated_date: new Date() } });
        const requestId = 'retained-wallet-exchange', register = String(activeId);
        const fingerprint = require('../src/utils/order-request-fingerprint');
        const draft = { exchangeReturn: { id: original, method: 'Wallet' }, exchangeRevision: 'review',
          exchangeSplit: { refund: row.refund_allocation, payment: { Wallet: 20, Cash: 10 }, wallet: { direction: 'even' } },
          customer_id: customer, originalNumber: bill.sales_id, exchangeCredit: 20, sales_total: 30 };
        const command = { ...scopeFields, actor, register, plan, allocation: row.refund_allocation,
          _id: fingerprint({ shop: String(license), branch: String(branch), actor, requestId }),
          walletTransfer: { token, customer, amount: 20, total: 30, saleId: replacement },
          state: 'account_review', replacement, returnId, original, originalNumber: bill.sales_id,
          returnNumber: row.returnId, credit: 20, hash: fingerprint({ request: draft, device: shift.deviceId, shift: register }) };
        const commands = source.collection('sale_exchange_commands');
        await commands.insertOne(command);
        const approval = require('../src/utils/approval-token.util').signApproval({
          action: 'refund', cashier_user_id: actor, entity_id: returnId, approved_by_user_id: String(new ApiId()) });
        const finish = mode => require('../src/services/exchange-settlement').open(source, { ...scopeWallet, customerAccess: true },
          { ...draft, idempotencyKey: requestId, refundApproval: approval }, mode);
        const sync = async () => {
          for (const lane of ['customers', 'sales']) {
            await pushCollection(a, sa, cfg('a'), lane);
            await pullCollection(b, sb, cfg('b'), lane);
            await pullCollection(foreign, sf, cfg('foreign'), lane);
          }
        };
        await sync();
        assert.equal((await finish('status')).response.body.data.submission_outcome, 'account_review');
        const claims = source.collection('wallet_checkouts');
        await claims.updateOne({ token }, { $set: { amount: 19 } });
        assert.equal((await finish('return-only')).response.body.data.submission_outcome, 'review');
        assert.equal((await commands.findOne({ _id: command._id })).state, 'account_review');
        await claims.updateOne({ token }, { $set: { amount: 20 } });
        assert.equal((await finish('return-only')).response.body.data.return_only, true);
        assert.equal((await finish('return-only')).response.body.data.return_only, true);
        await sync();
        await sb.setPullSince('sales', null);
        await sb.setPullSince('customers', null);
        await sync();
        for (const database of [a, cloud, b]) {
          const account = await database.collection('customers').findOne({ _id: accountId });
          assert.equal(account.balance, 20);
          assert.equal(account.loyalty.points, 2);
          const retained = (await database.collection('sales').findOne({ _id: billId })).items_return[0].returnArray;
          assert.equal(retained.exchange_resolution.outcome, 'return_only');
          assert.equal(retained.points_reversed, 2);
          assert.equal(await database.collection('transaction').countDocuments({ sale_id: billId, type: 'in' }), database === a ? 1 : 0);
          assert.equal(await database.collection('loyalty_ledger').countDocuments({ sale_id: billId }), database === a ? 2 : 0);
          for (const lane of ['wallet_checkouts', 'loyalty_checkouts'])
            assert.equal(await database.collection(lane).countDocuments({ _id: accountId }), 0);
          assert.equal(repository._expectedCashAtClose(await database.collection('cashregister').findOne({ _id: activeKey })), 19.75);
          assert.equal(await database.collection('stocklogs').countDocuments({ view_item_id: itemKey }), 6);
        }
        assert.equal(await foreign.collection('customers').countDocuments({ _id: accountId }), 0);
        assert.equal(await foreign.collection('sales').countDocuments({ _id: billId }), 0);
        console.log('PASS retained wallet credit 20 and points 2, mismatched reservation denied, issuer only, replay and branch isolation');
      }

      {
        const loyalty = require('../src/services/loyalty-return');
        const member = new ApiId(), pointsBill = new ApiId(), part = new ApiId();
        await source.collection('customers').insertOne({ ...scopeFields, _id: member,
          name: 'Points fixture', loyalty: { points: 20 }, updated_date: new Date() });
        await source.collection('sales').insertOne({ ...scopeFields, _id: pointsBill,
          sales_id: 'POINTS-TEST', customer_id: member, sales_total: 120, items_return: [], updated_date: new Date() });
        const issuer = new (require('../src/services/loyalty.service'))();
        await issuer.earn(member, { amount: 120, saleId: pointsBill, recordAward: true,
          config: { enabled: true, earn_points: 1, earn_amount: 10, min_spend: 50 }, ctx: shift });
        const issued = await source.collection('sales').findOne({ _id: pointsBill });
        const plan = await loyalty.quote(source, issued, 40);
        assert.equal(plan.points, 4);
        await loyalty.post(source, issued, plan, part, shift);
        await loyalty.post(source, issued, plan, part, shift);
        await source.collection('sales').updateOne({ _id: pointsBill }, { $set: {
          items_return_total: 40, items_return: [{ returnArray: { returnObjId: part, points_reversed: 4 } }],
          updated_date: new Date(),
        } });
        for (const lane of ['customers', 'sales']) {
          await pushCollection(a, sa, cfg('a'), lane);
          await pullCollection(b, sb, cfg('b'), lane);
          await sb.setPullSince(lane, null);
          await pullCollection(b, sb, cfg('b'), lane);
          await pullCollection(foreign, sf, cfg('foreign'), lane);
        }
        const memberKey = new ObjectId(String(member)), pointsKey = new ObjectId(String(pointsBill));
        for (const database of [a, cloud, b]) {
          const receipt = await database.collection('sales').findOne({ _id: pointsKey });
          assert.equal(receipt.loyalty_award.points, 12);
          assert.equal(receipt.items_return[0].returnArray.points_reversed, 4);
          assert.equal((await database.collection('customers').findOne({ _id: memberKey })).loyalty.points, 28);
          assert.equal(await database.collection('loyalty_ledger').countDocuments({ sale_id: pointsKey }), database === a ? 2 : 0);
          assert.equal(await database.collection('loyalty_checkouts').countDocuments({ _id: memberKey }), 0);
        }
        const replica = apiClient.db('till_b');
        assert.equal(await loyalty.quote(replica, await replica.collection('sales').findOne({ _id: pointsBill }), 40), false);
        assert.equal(await foreign.collection('sales').countDocuments({ _id: pointsKey }), 0);
        assert.equal(await foreign.collection('customers').countDocuments({ _id: memberKey }), 0);
        console.log('PASS points issuer only, shared receipt and balance, replay and branch isolation');

        const checkout = require('../src/services/loyalty-checkout').loyaltyCheckout(source, issuer, shift, 5);
        issuer.getConfig = async () => ({ enabled: true, earn_points: 1, earn_amount: 10,
          redeem_points: 1, redeem_value: 1, max_redeem_percent: 50 });
        const spent = { ...scopeFields, customer_id: member, sales_id: 'SPENT-TEST', updated_date: new Date(),
          sales_total: 35, items: [{ total_amount: 40 }], items_return: [], loyalty_expected_value: 5 };
        assert.equal(await checkout.price(spent, 40), undefined);
        await checkout.bind(spent);
        await source.collection('sales').insertOne(spent);
        await checkout.settle(spent, shift);
        const spentKey = new ObjectId(String(spent._id));
        const publishPoints = async (expected, pending = false) => {
          for (const lane of ['customers', 'sales']) {
            await pushCollection(a, sa, cfg('a'), lane);
            await pullCollection(b, sb, cfg('b'), lane);
            await sb.setPullSince(lane, null);
            await pullCollection(b, sb, cfg('b'), lane);
            await pullCollection(foreign, sf, cfg('foreign'), lane);
          }
          for (const database of [a, cloud, b]) {
            const receipt = await database.collection('sales').findOne({ _id: spentKey });
            assert.equal(receipt.loyalty_award.redeemed, 5);
            const account = await database.collection('customers').findOne({ _id: memberKey });
            assert.equal(account.loyalty.points, expected);
            if (expected === 28) {
              assert.equal(receipt.items_return[0].returnArray.points_restored, 5);
              const movement = receipt.items_return[0].returnArray;
              assert.equal(movement.points_reversed, 3);
              assert.deepEqual(movement.review_required, pending ? ['loyalty'] : undefined);
              if (!pending) assert.equal(String(movement.points_recovery.user_id), String(shift.userId));
            }
            assert.equal(await database.collection('loyalty_ledger').countDocuments({ sale_id: spentKey }),
              database === a ? (pending ? 3 : expected === 28 ? 4 : 2) : 0);
            assert.equal(await database.collection('loyalty_checkouts').countDocuments({ _id: memberKey }),
              database === a && pending ? 1 : 0);
          }
          assert.equal(await foreign.collection('sales').countDocuments({ _id: spentKey }), 0);
        };
        await publishPoints(26);
        assert.equal(await loyalty.quote(replica, await replica.collection('sales').findOne({ _id: spent._id }),
          35, spent.items), false);
        const full = await loyalty.quote(source, spent, 35, spent.items);
        const refundId = new ApiId();
        await source.collection('sales').updateOne({ _id: spent._id }, { $set: {
          items_return_total: 35, items: [], updated_date: new Date(), sale_process: 'FullReturn',
          items_return: [{ returnArray: { returnObjId: refundId, points_reversed: full.points,
            itemsTotalAmount: 35, review_required: ['loyalty'], points_restored: full.restored, returnValue: spent.items } }],
        } });
        await source.command({ collMod: 'loyalty_ledger', validator: {
          $or: [{ type: { $ne: 'reverse' } }, { points: { $gt: 0 } }],
        } });
        await assert.rejects(loyalty.post(source, spent, full, refundId, shift), { code: 121 });
        await source.command({ collMod: 'loyalty_ledger', validator: {} });
        await publishPoints(28, true);
        const recoveryInput = { id: String(spent._id), returnId: String(refundId), points: 3, restored: 5 };
        const recoveryScope = { ...shift, customerAccess: true };
        assert.equal(await loyalty.finish(replica, recoveryScope, recoveryInput), false);
        assert.equal(await loyalty.finish(source, recoveryScope, recoveryInput), true);
        assert.equal(await loyalty.finish(source, recoveryScope, recoveryInput), false);
        await publishPoints(28);
        console.log('PASS interrupted points marker travels, replica blocked, issuer repaired exactly once');
        console.log('PASS redemption 28 to 26 to 28, issuer only and no replay on replica');

        // Exchange part of the original 120 bill. Dropping below its 50
        // minimum removes the remaining 8, then the replacement earns 7.
        const exchangePoints = require('../src/services/exchange-points');
        const current = await source.collection('sales').findOne({ _id: pointsBill });
        const adjustment = await loyalty.quote(source, current, 40);
        const wallet = (await source.collection('customers').findOne({ _id: member })).loyalty;
        const replacement = new ApiId(), exchangeReturn = new ApiId();
        const exchangePlan = exchangePoints.prepare(exchangePoints.price({
          wallet, rules: await issuer.getConfig(), adjustment,
        }, 70), member, replacement, shift);
        assert.deepEqual(exchangePlan.movements, { restored: 0, removed: 8, earned: 7 });
        assert.equal(await exchangePoints.reserve(source, current, exchangePlan, adjustment), true);
        const movement = { price: 70, direction: 'collect', difference: 30, currencyCode: 'INR', currencyDigits: 2 };
        const exchangeRow = { returnObjId: exchangeReturn, returnId: 'RX-POINTS', itemsTotalAmount: 40,
          points_reversed: 8, exchange: { ...movement, replacement_id: String(replacement), points: exchangePlan.movements } };
        const replacementBill = { ...scopeFields, _id: replacement, customer_id: member, sales_id: 'RP-POINTS',
          sales_total: 70, payment_status: 'Paid', loyalty_award: exchangePlan.award, updated_date: new Date(),
          exchange_origin: { ...movement, sale_id: String(pointsBill), number: current.sales_id,
            return_id: exchangeRow.returnId, return_object_id: String(exchangeReturn), credit: 40 } };
        assert.equal(await exchangePoints.post(source, scopeFields, exchangePlan, current, replacementBill, exchangeRow), true);
        assert.equal(await exchangePoints.post(source, scopeFields, exchangePlan, current, replacementBill, exchangeRow), true);
        await exchangePoints.release(source, scopeFields, exchangePlan);
        exchangeRow.exchange.completed = true;
        replacementBill.exchange_origin.completed = true;
        await source.collection('sales').insertOne(replacementBill);
        await source.collection('sales').updateOne({ _id: pointsBill }, {
          $push: { items_return: { returnArray: exchangeRow } },
          $set: { items_return_total: 80, updated_date: new Date() },
        });
        for (const lane of ['customers', 'sales']) {
          await pushCollection(a, sa, cfg('a'), lane);
          await pullCollection(b, sb, cfg('b'), lane);
          await sb.setPullSince(lane, null);
          await pullCollection(b, sb, cfg('b'), lane);
          await pullCollection(foreign, sf, cfg('foreign'), lane);
        }
        const replacementKey = new ObjectId(String(replacement));
        for (const database of [a, cloud, b]) {
          const first = await database.collection('sales').findOne({ _id: pointsKey });
          const second = await database.collection('sales').findOne({ _id: replacementKey });
          assert.equal(require('../src/services/exchange-receipts').verified(first, second), true);
          assert.equal(first.items_return[1].returnArray.exchange.points.removed, 8);
          assert.equal(second.loyalty_award.points, 7);
          assert.equal((await database.collection('customers').findOne({ _id: memberKey })).loyalty.points, 27);
          assert.equal(await database.collection('loyalty_ledger').countDocuments({ sale_id: replacementKey }),
            database === a ? 1 : 0);
          assert.equal(await database.collection('loyalty_checkouts').countDocuments({ _id: memberKey }), 0);
        }
        assert.equal(await foreign.collection('sales').countDocuments({ _id: replacementKey }), 0);
        console.log('PASS exchange return -8 replacement +7 account 27 replicated, no ledger replay');
      }
      const creditScope = { branch_id: branch, license, customer_id: buyer, customer_name: 'Credit test' };
      const balance = async name => {
        BaseModel.database = apiClient.db(name);
        BaseModel.license = shift.licenseId;
        const limit = await credit.checkCreditLimit(String(buyer), 15, shift.branchId);
        const list = await credit.outstanding(shift.branchId);
        const row = list.data.find(r => String(r.customer_id) === String(buyer));
        const report = await new (require('../src/repositories/customer.repository'))()
          .getCustomerOutstandingReport({ branchIds: [String(branch)], customerId: String(buyer) });
        assert.ok(report.status);
        assert.equal(report.data.total, row ? 1 : 0);
        assert.equal(report.data.list[0]?.due || 0, row?.due || 0);
        if (row) assert.equal(row.receipt_only_due || 0, name === 'till_a' ? 0 : row.due);
        console.log('Credit', name, limit.outstanding, limit.allowed, row?.due || 0);
        return [limit.outstanding, limit.allowed, row?.due || 0];
      };
      await a.collection('customers').insertOne({
        _id: buyer, license, branch_id: branch, name: 'Credit test', creditLimit: 40, updated_date: new Date(),
      });
      await a.collection('sales').insertOne({
        ...creditScope, _id: creditBill, sales_id: 'CREDIT-1', salesperson_credit: attribution, items: [{ item_id: itemId, item_quantity: 1 }],
        multi_payment: { Cash: 12 }, sale_process: 'Add', sales_total: 40, partial_check: 'true',
        partial_balance: 12, payment_pending: 28, payment_status: 'Partialy Paid', updated_date: new Date(),
      });
      await a.collection('transaction').insertOne({ ...creditScope, sale_id: creditBill, amount: 0, pending: 28, type: 'out' });
      for (const lane of ['customers','sales']) {
        await pushCollection(a, sa, cfg('a'), lane);
        await pullCollection(b, sb, cfg('b'), lane);
        await pullCollection(foreign, sf, cfg('foreign'), lane);
      }
      for (const name of ['till_a','cloud','till_b'])
        assert.deepEqual(await balance(name), [28, false, 28]);
      for (const lane of ['customers','sales']) {
        await sb.setPullSince(lane, null);
        await pullCollection(b, sb, cfg('b'), lane);
      }
      for (const database of [a,cloud,b]) {
        const people = await database.collection('customers').find({ name: draft.customer_name }).toArray();
        const bills = await database.collection('sales').find({ sales_id: 'DEFERRED-1' }).toArray();
        assert.equal(people.length, 1);
        assert.equal(bills.length, 1);
        assert.equal(people[0].phone, draft.customer_phone);
        assert.equal(bills[0].customer_phone, draft.customer_phone);
        assert.equal(String(people[0]._id), String(planned.id));
        assert.equal(String(bills[0].customer_id), String(planned.id));
        assert.equal(bills[0].customer_creation_pending, false);
      }
      assert.equal(await foreign.collection('customers').countDocuments({ name: draft.customer_name }), 0);
      assert.equal(await foreign.collection('sales').countDocuments({ sales_id: 'DEFERRED-1' }), 0);
      await assert.rejects(contacts.plan(apiClient.db('till_b'), contactScope,
        { ...draft, customer_name: 'Another buyer' }, ['phone']), { code: 'customer_review', message: /phone/ });
      console.log('PASS deferred customer and receipt retained after replay, duplicate phone blocked on B, foreign branch excluded');
      const noReminder = await credit.sendReminder(String(buyer), { branchId: shift.branchId, dryRun: true });
      assert.equal(noReminder.data.sent, 0);
      assert.equal(await b.collection('reminder_sends').countDocuments(), 0);
      const preview = await require('../src/services/balance-sale').reviewOrSettle(
        apiClient.db('till_b'), shift, { sale_number: 'CREDIT-1' }, false, () => assert.fail('unexpected payment')
      );
      assert.equal(preview.status, 409);
      assert.match(preview.body.message, /customer balance/);
      console.log('PASS read-only original till requirement, no message job, matching report count and amount');
      assert.equal(await foreign.collection('sales').countDocuments({ _id: creditBill }), 0);
      assert.equal(await foreign.collection('customers').countDocuments({ _id: buyer }), 0);
      assert.equal(await b.collection('transaction').countDocuments(), 0);
      // Replicate receipt evidence with the sale, never the pending command
      // or the issuing till's debit. A repeated pull cannot collect money.
      const part = {
        receipt: 'fixture-part', request: 'fixture-reference', amount: 10.1,
        remaining: 17.9, received_at: new Date(), methods: { Cash: 3.85, Card: 6.25 },
      };
      const partialMethods = { Cash: 15.85, Card: 6.25 };
      await a.collection('sales').updateOne({ _id: creditBill }, { $set: {
        balance_installments: [part], multi_payment: partialMethods, payment_mode: 'Cash, Card',
        payment_pending: 17.9, partial_balance: 22.1, updated_date: new Date(Date.now()+1000),
      } });
      await a.collection('transaction').updateOne({ sale_id: creditBill }, { $set: { pending: 17.9 } });
      await pushCollection(a, sa, cfg('a'), 'sales');
      assert.deepEqual(await balance('till_b'), [28, false, 28], 'offline before first installment');
      await pullCollection(b, sb, cfg('b'), 'sales');
      await sb.setPullSince('sales', null);
      await pullCollection(b, sb, cfg('b'), 'sales');
      for (const name of ['till_a','cloud','till_b'])
        assert.deepEqual(await balance(name), [17.9, true, 17.9]);
      assert.equal(await b.collection('transaction').countDocuments(), 0);
      console.log('PASS partial receipt after reconnect and replay, 17.90 outstanding, no local debit on B');
      const payments = { Cash: 33.75, Card: 6.25 };
      await a.collection('sales').updateOne({ _id: creditBill }, { $set: {
        multi_payment: payments, payment_mode: 'Cash, Card', balance_collection_id: 'fixture-collection',
        payment_status: 'Paid', payment_pending: 0, partial_balance: 40, updated_date: new Date(Date.now()+2000),
      } });
      await a.collection('transaction').updateOne({ sale_id: creditBill }, { $set: { pending: 0 } });
      await pushCollection(a, sa, cfg('a'), 'sales');
      assert.deepEqual(await balance('till_b'), [17.9, true, 17.9], 'offline snapshot');
      const offlineSale = await b.collection('sales').findOne({ _id: creditBill });
      assert.deepEqual(offlineSale.multi_payment, partialMethods);
      assert.deepEqual(offlineSale.salesperson_credit, attribution);
      await pullCollection(b, sb, cfg('b'), 'sales');
      await sb.setPullSince('sales', null);
      await pullCollection(b, sb, cfg('b'), 'sales');
      for (const name of ['till_a','cloud','till_b'])
        assert.deepEqual(await balance(name), [0, true, 0]);
      assert.equal(await b.collection('transaction').countDocuments(), 0);
      for (const db of [a,cloud,b]) {
        const bills = await db.collection('sales').find({ _id: creditBill }).toArray();
        assert.equal(bills.length, 1);
        assert.deepEqual(bills[0].multi_payment, payments);
        assert.deepEqual(bills[0].salesperson_credit, attribution);
        assert.deepEqual(JSON.parse(JSON.stringify(bills[0].balance_installments)), JSON.parse(JSON.stringify([part])));
        assert.equal(bills[0].balance_collection_id, 'fixture-collection');
      }
      await pullCollection(foreign, sf, cfg('foreign'), 'sales');
      assert.equal(await foreign.collection('sales').countDocuments({ _id: creditBill }), 0);
      console.log('PASS seller and original cashier retained across offline balance collection and replay');
      console.log('PASS split collection totals and receipt identity, one bill, foreign branch excluded');
      console.log('PASS credit visibility, limit, offline snapshot, settlement and replay');

      // A cloud-issued credit sale has no local debit on either receiver.
      const remoteId = new ObjectId();
      await cloud.collection('sales').insertOne({
        ...creditScope, _id: remoteId, sales_id: 'CREDIT-2', sale_process: 'Add',
        sales_total: 17, payment_status: 'Unpaid', payment_pending: 17, partial_balance: 0,
        partial_check: true, updated_date: new Date(Date.now()+4000),
      });
      await cloud.collection('transaction').insertOne({
        ...creditScope, sale_id: remoteId, amount: 0, pending: 17, type: 'out',
      });
      for (const [database, state, device] of [[a, sa, 'a'], [b, sb, 'b']]) {
        await pullCollection(database, state, cfg(device), 'sales');
        BaseModel.database = apiClient.db(database.databaseName);
        const result = await credit.outstanding(shift.branchId);
        const synced = result.data.find(r => String(r.customer_id) === String(buyer));
        assert.equal(synced?.receipt_only_due, 17);
        assert.equal(await database.collection('transaction').countDocuments({ sale_id: remoteId }), 0);
      }
      await cloud.collection('sales').updateOne({ _id: remoteId }, { $set: {
        is_deleted: true, updated_date: new Date(Date.now()+6000),
      } });
      await cloud.collection('transaction').deleteOne({ sale_id: remoteId });
      for (const [database, state, device] of [[a, sa, 'a'], [b, sb, 'b']]) {
        await pullCollection(database, state, cfg(device), 'sales');
        assert.deepEqual(await balance(database.databaseName), [0, true, 0]);
      }
      console.log('PASS cloud-issued unpaid 17 on both tills, soft deletion clears both, no debit copies');

      // The retail editor persists snapshots. Remote tills must never execute
      // the audit delta or append a second collection while applying them.
      for (const discount of [0, 6]) {
        const editedId = new ObjectId(), productId = new ObjectId(), shiftId = new ObjectId();
        const activity = new ObjectId();
        const lanes = ['sales', 'items', 'cashregister', ...(discount ? ['activitylogs'] : [])];
        async function retailSnapshot(quantity, revision) {
          const updated_date = new Date(Date.now() + (discount + revision) * 10000);
          const common = { license, branch_id: branch, updated_date };
          const total = quantity * 40 - discount;
          if (discount && revision === 2) {
            await a.collection('activitylogs').insertOne({
              _id: activity, license, branch, createdAt: updated_date, updatedAt: updated_date, updated_date,
              entity: 'sale', action: 'discount', entityId: 'RETAIL-DISCOUNT',
              details: { changes: [{ type: 'discounted_quantity_change', order_discount: discount, revised_total: total }] },
            });
          }
          await a.collection('sales').replaceOne({ _id: editedId }, {
            ...common, _id: editedId, sale_process: revision === 1 ? 'Add' : 'Edit',
            ...(discount ? { extra_discount: discount, sale_extra_discount: discount, discount_description: 'Damaged box' } : {}),
            sales_id: discount ? 'RETAIL-DISCOUNT' : 'RETAIL-EDIT', sales_total: total, payment_status: 'Paid', payment_mode: 'Cash',
            partial_balance: total, payment_pending: 0, cashregister_id: String(shiftId),
            items: [{ item_id: String(productId), item_quantity: quantity, track_inventory: true }],
            changes: revision === 1 ? [] : [{ timestamp: updated_date, items: [
              { item_id: String(productId), process: 'cancel', item_quantity: 2, stock_quantity: 2 },
            ] }],
          }, { upsert: true });
          await a.collection('items').replaceOne({ _id: productId }, {
            ...common, _id: productId, available_quantity: 10 - quantity, track_inventory: true,
          }, { upsert: true });
          await a.collection('cashregister').replaceOne({ _id: shiftId }, {
            ...common, _id: shiftId, register_id: String(shiftId), register_status: 'Opened', opening_float: 25,
            register_sales: [{ sales_id: editedId, register_amount: total, register_paymentmode: 'Cash' }],
          }, { upsert: true });
        }
        async function checkRetail(db, qty) {
          const sale = await db.collection('sales').findOne({ _id: editedId });
          assert.equal(sale?.sales_total, qty * 40 - discount, db.databaseName);
          assert.equal(sale.items[0].item_quantity, qty);
          if (discount) {
            assert.equal(sale.discount_description, 'Damaged box');
            assert.equal(sale.sale_extra_discount, discount);
            const events = await db.collection('activitylogs').find({ _id: activity }).toArray();
            assert.equal(events.length, qty === 1 ? 1 : 0, db.databaseName);
            if (events.length) assert.equal(events[0].details.changes[0].revised_total, 34);
          }
          assert.equal(sale.changes.length, qty === 3 ? 0 : 1);
          assert.equal((await db.collection('items').findOne({ _id: productId }))?.available_quantity, 10 - qty);
          const drawer = await db.collection('cashregister').findOne({ _id: shiftId });
          assert.equal(drawer?.register_sales.length, 1);
          assert.equal(String(drawer.register_sales[0].sales_id), String(editedId));
          assert.equal(drawer.register_sales[0].register_amount, qty * 40 - discount);
        }
        for (const revision of [1, 2]) {
          const qty = revision === 1 ? 3 : 1;
          await retailSnapshot(qty, revision);
          if (revision === 2) await checkRetail(b, 3);
          for (const name of lanes) {
            await pushCollection(a, sa, cfg('a'), name);
            await pullCollection(b, sb, cfg('b'), name);
          }
          for (const db of [a, cloud, b]) await checkRetail(db, qty);
        }
        for (const name of lanes) {
          await sb.setPullSince(name, null);
          await pullCollection(b, sb, cfg('b'), name);
          await pullCollection(foreign, sf, cfg('foreign'), name);
          assert.equal(await foreign.collection(name).countDocuments({ _id: { $in: [editedId, productId, shiftId, activity] } }), 0);
        }
        await checkRetail(b, 1);
        console.log(discount ? 'PASS retail discount and activity 114 to 34' : 'PASS paid retail edit 120 to 40', ' offline B, one drawer row, nine in stock after replay, other branch excluded');
      }

      const cancelled = new ObjectId();
      const release = require('../src/services/hold-cancellation');
      const savedHold = {
        _id: cancelled, license, branch_id: branch, sales_id: 'CANCEL-TEST', sale_process: 'Hold',
        payment_status: 'Unpaid', updated_date: new Date(Date.now() + 90000), sales_total: 40,
        payment_pending: 40, idempotency_key: 'cancel-test', submission_payload_hash: 'saved-hold',
        items: [{ item_id: itemId, track_inventory: true, item_quantity: 1, total_amount: 40 }],
        hold_initial_reservations: [{ item_id: String(itemId), quantity: 1 }],
      };
      const digest = release.revision(savedHold);
      await a.collection('sale_hold_commands').insertOne({
        _id: String(license) + ':cancel-test', license, branch_id: branch,
        saleId: cancelled, state: 'saved', payload: 'saved-hold', revision: digest,
      });
      await a.collection('sales').insertOne({
        ...savedHold, updated_date: new Date(Date.now() + 91000),
        hold_cancellation: { state: 'releasing', revision: digest, originalDate: savedHold.updated_date },
      });
      await pushCollection(a, sa, cfg('a'), 'sales');
      await pullCollection(b, sb, cfg('b'), 'sales');
      const peerDb = apiClient.db('till_b');
      const peerContext = { userId: String(new ObjectId()), licenseId: String(license), branchId: String(branch),
        canCancelHold: true, branchSettings: {} };
      const held = require('../src/services/held-sale');
      const check = await held.reviewOrSettle(peerDb, peerContext, { settle_hold: String(cancelled) }, false);
      assert.equal(check.body.cancelling, true);
      assert.equal(check.body.eligible, false);
      assert.equal(check.body.canCancel, undefined);
      const peerItem = await b.collection('items').findOne({ _id: itemId });
      const attempt = await release.cancel(peerDb, peerContext, {
        id: String(cancelled), revision: digest, confirmed: true,
      });
      assert.equal(attempt.status, 409);
      assert.deepEqual(await b.collection('items').findOne({ _id: itemId }), peerItem);
      console.log('PASS replicated pending release is visible but cannot be repeated by the peer');
      await a.collection('sales').updateOne({ _id: cancelled }, { $set: {
        status: 'cancelled', updated_date: new Date(Date.now() + 92000), 'hold_cancellation.state': 'complete',
      } });
      await pushCollection(a, sa, cfg('a'), 'sales');
      await sb.setPullSince('sales', null);
      await pullCollection(b, sb, cfg('b'), 'sales');
      await pullCollection(foreign, sf, cfg('foreign'), 'sales');
      for (const db of [cloud, b]) {
        const key = { _id: cancelled };
        assert.equal((await db.collection('sales').findOne(key)).hold_cancellation.state, 'complete');
        assert.equal(await db.collection('sales').aggregate([{ $match: key }, ...parked.visibilityStages()]).hasNext(), false);
        assert.equal(await db.collection('sale_hold_commands').countDocuments(), 0);
      }
      assert.equal(await foreign.collection('sales').countDocuments({ _id: cancelled }), 0);
      console.log('PASS cancelled hold hidden on cloud and peer, no local commands or foreign sale');
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      await apiClient.close();
      await client.close();
      await mongo.stop();
    }
  }
);
