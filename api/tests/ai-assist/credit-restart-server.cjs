'use strict';

// Dedicated loopback test process. Abrupt exits deliberately skip controller
// cleanup while the parent retains the isolated MongoDB instance.
const assert = require('node:assert/strict');
const express = require('express');
const mongoose = require('mongoose');

async function start({ uri, secret, stopAt }) {
  assert.equal(process.env.NODE_ENV, 'test');
  const target = new URL(uri);
  assert.equal(target.protocol, 'mongodb:');
  assert.equal(target.hostname, '127.0.0.1');
  assert.equal(target.pathname, '/assist_workflows');
  assert.ok(['', '?replicaSet=testset'].includes(target.search));
  Object.assign(process.env, {
    MONGODB_URI: uri, JWT_SECRET: secret, SESSION_SECRET: secret,
    ASK_POSNIC_BILLING_TOKEN: 'fixture', AI_ASSIST_WEBSITE_ORIGIN: 'https://assist.invalid',
    POSNIC_MANAGED_AI_PROVIDER: 'off', ASK_POSNIC_BILLING_URL: '',
  });
  await mongoose.connect(uri);
  const Base = require('../../src/models/base.model');
  Base.mongoClient = mongoose.connection.getClient();
  Base.database = mongoose.connection.db;
  global.fetch = async target => {
    const u = new URL(target);
    assert.equal(u.origin, 'https://assist.invalid');
    if (u.pathname.endsWith('/access')) return Response.json({cloud:true,voice:false,state:'community'});
    if (u.pathname.endsWith('/archive')) return new Response(null,{status:204});
    throw Error('Unexpected outbound request');
  };
  const app = express();
  app.use(express.json(), require('../../src/db/request-db').attachDb);
  app.use('/api/ask-posnic', require('../../src/routes/ask-posnic.routes'));
  if (stopAt === 'checking' || stopAt === 'posted') {
    const service = require('../../src/services/credit.service').prototype;
    const claim = service.claimCheckout;
    service.claimCheckout = async function(...args) {
      const result = await claim.apply(this, args);
      assert.ok(result);
      if (stopAt === 'checking') process.exit(71);
      result.release = () => process.exit(74);
      return result;
    };
  } else if (stopAt === 'restoring' || stopAt === 'checkpoint') {
    // Interrupt on either side of the first item's recovery checkpoint.
    const proto = Object.getPrototypeOf(Base.database.collection('items'));
    const write = proto.updateOne;
    let restores = 0;
    proto.updateOne = async function(filter, ...args) {
      if (stopAt === 'checkpoint' && this.collectionName === 'credit_checkout_claims' &&
          args[0]?.$pop?.reservations === -1) process.exit(77);
      if (this.collectionName === 'items' && filter.stock_deduction_proofs && ++restores === 2)
        process.exit(76);
      return write.call(this, filter, ...args);
    };
  } else if (stopAt === 'inserting') {
    require('../../src/repositories/sale.repository').create = () => process.exit(75);
  } else if (stopAt === 'reserved' || stopAt === 'inserted') {
    const repo = require('../../src/repositories/sale.repository');
    const create = repo.createSaleUnique;
    repo.createSaleUnique = async function(...args) {
      if (stopAt === 'reserved') process.exit(72);
      await create.apply(this, args);
      process.exit(73);
    };
  }
  const server = app.listen(0, '127.0.0.1', () => process.send({port:server.address().port}));
  process.on('disconnect', () => process.exit(0));
}

process.once('message', options => start(options).catch(error => {
  console.error(error.message);
  process.exit(1);
}));
