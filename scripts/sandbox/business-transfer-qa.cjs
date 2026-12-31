'use strict';

// Only used by the disposable BusinessTransfer server profile. Never imported by the app.
const assert = require('node:assert/strict');

function checkProfile(env) {
  assert.equal(env.POSNIC_QA_PROFILE, 'BusinessTransfer');
  assert.equal(env.NODE_ENV, 'development');
  assert.match(
    env.MONGODB_URI,
    /^mongodb:\/\/127\.0\.0\.1:27017\/PosnicQA0[1-5]\?replicaSet=posnicQA$/,
  );
}

async function seed(db, ObjectId, password) {
  assert.match(db.databaseName, /^PosnicQA0[1-5]$/);
  const hello = await db.command({ hello: 1 });
  assert.ok(
    hello.setName === 'posnicQA' &&
      hello.isWritablePrimary &&
      hello.hosts.length === 1,
  );
  assert.ok(
    await db.collection('users').findOne(
      {
        license: new ObjectId(
          Buffer.from('developsandbox').toString('hex').slice(0, 24),
        ),
        usertype: 'super_admin',
      },
      { projection: { _id: 1 } },
    ),
  );
  assert.equal(await db.collection('owner_grants').countDocuments({}), 0);
  const license = new ObjectId();
  const branches = ['North', 'South', 'Central'].map((branch_name) => ({
    _id: new ObjectId(),
    license,
    branch_name,
    currency: 'THB',
    time_zone: 'Asia/Bangkok',
    stock_management_log: true,
  }));
  const users = ['requester', 'approver', 'northonly'].map((username) => ({
    _id: new ObjectId(),
    license,
    username,
    password,
    email: username + '@develop.posnic.io',
    activate: true,
    usertype: 'staff',
    access: {
      item: { read: true, write: username !== 'northonly' },
      dashboard: { read: true, financials: true },
    },
    branch_access: branches
      .slice(0, username === 'northonly' ? 1 : 3)
      .map((b) => ({ branch_id: b._id })),
  }));
  assert.equal(
    await db
      .collection('users')
      .countDocuments({ username: { $in: users.map((u) => u.username) } }),
    0,
  );
  const expiresAt = new Date(Date.now() + 20 * 60 * 1000);
  const grants = users.flatMap((user) =>
    user.branch_access.map(({ branch_id }) => ({
      license,
      userId: user._id,
      branchId: String(branch_id),
      currency: 'THB',
      companyId: branch_id.equals(branches[2]._id) ? 'B' : 'A',
      verified: true,
      expiresAt,
      singleWriter: true,
      actions: [
        'summary',
        'stock',
        'transfers',
        ...(user.username === 'northonly'
          ? []
          : user.username === 'approver'
            ? ['approve']
            : ['request', 'approve', 'dispatch', 'receive']),
      ],
    })),
  );
  const items = branches.slice(0, 2).map((branch, i) => ({
    _id: new ObjectId(),
    license,
    branch_id: branch._id,
    itemid: 'TEA',
    name: 'Tea',
    barcode_id: '123',
    reorder_point: 5,
    unit: 'ea',
    available_quantity: i ? 3 : 20,
    track_inventory: true,
    item_status: 'regular',
  }));
  await db.collection('branches').insertMany(branches);
  await db.collection('users').insertMany(users);
  await db.collection('items').insertMany(items);
  await db.collection('owner_variants').insertOne({
    license,
    sku: 'TEA',
    unit: 'ea',
    companyId: 'A',
    simple: true,
    currency: 'THB',
    costMinor: 200,
    items: items.map((item) => item._id),
  });
  await db.collection('owner_grants').insertMany(grants);
}

async function main() {
  checkProfile(process.env);
  assert.equal(process.cwd(), '/tmp');
  const { MongoClient, ObjectId } = require('/tmp/api/node_modules/mongodb');
  const client = await MongoClient.connect(process.env.MONGODB_URI, {
    serverSelectionTimeoutMS: 5000,
  });
  try {
    const db = client.db();
    const account = await db.collection('users').findOne(
      {
        license: new ObjectId(
          Buffer.from('developsandbox').toString('hex').slice(0, 24),
        ),
        usertype: 'super_admin',
      },
      { projection: { password: 1 } },
    );
    assert.ok(account?.password);
    await seed(db, ObjectId, account.password);
  } finally {
    await client.close();
  }
}
if (require.main === module)
  main().catch(() => {
    console.error('Transfer fixture setup failed');
    process.exitCode = 1;
  });
module.exports = { checkProfile, seed };
