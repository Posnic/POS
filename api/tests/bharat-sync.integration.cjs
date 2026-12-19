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
      app.use(express.json());
      app.use((req, res, next) => {
        const id = req.get('authorization')?.replace('Bearer ', '');
        if (!['a', 'b', 'foreign'].includes(id)) return res.sendStatus(401);
        req.device = {
          deviceId: id,
          tenantDb: 'cloud',
          branches: [String(id === 'foreign' ? otherBranch : branch)],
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
      assert.deepEqual(await parked.clearAll(till, scope), { cleared: 0 });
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
      });
      await pushCollection(a, sa, cfg('a'), 'sales');
      await pullCollection(b, sb, cfg('b'), 'sales');
      await a.collection('payment_method').updateOne({ _id: card }, {
        $set: { enabled: false, updated_date: new Date(Date.now() + 1000) },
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
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      await apiClient.close();
      await client.close();
      await mongo.stop();
    }
  }
);
