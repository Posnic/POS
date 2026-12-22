'use strict';
const { MongoMemoryServer } = require('mongodb-memory-server');
const Base = require('../../../src/models/base.model');
const { rank } = require('../../../src/services/ask-posnic-retrieval');

const guides = [
  [
    'receipts',
    'Select a receipt printer and print a test receipt.',
    'Why is the till printer silent?',
  ],
  [
    'inventory',
    'Review stock on hand and reorder levels for products.',
    'What merchandise is running low?',
  ],
  [
    'returns',
    'Return sold goods and refund the customer from a paid invoice.',
    'Can I give money back for a defective purchase?',
  ],
  [
    'employees',
    'Manage employee permissions and staff access.',
    'Who can change cashier privileges?',
  ],
  ['suppliers', 'Review outstanding supplier balances.', 'Where do I see vendor dues?'],
  ['loyalty', 'Review customer loyalty points.', 'How do I check client rewards?'],
  ['labels', 'Print labels for each product barcode.', 'Print SKU stickers'],
  ['transfers', 'Transfer inventory between outlets.', 'Move goods between stores'],
];
async function run() {
  const server = await MongoMemoryServer.create();
  process.env.MONGODB_URI = server.getUri('help_test');
  try {
    const db = await Base.getDb();
    const platform = require('../../../src/services/ask-posnic-platform.service');
    const docs = db.collection('ask_posnic_documents');
    const common = {
      license: 'alpha',
      visibility: 'customer',
      status: 'published',
      kind: 'markdown',
    };
    const req = { user: { _id: 'user', license: 'alpha', branch_id: 'outlet' } };
    for (const [, , question] of guides) {
      const blocked = { ...common, kind: 'faq', title: question, content: 'Restricted.' };
      await docs.insertMany([
        { ...blocked, license: 'beta' },
        { ...blocked, visibility: 'internal' },
        { ...blocked, status: 'draft' },
      ]);
    }
    // Partial wording matches should not crowd out a complete topic.
    const distractions = [
      'Count the till in silent mode.',
      'What merchandise is running out of warranty?',
      'See vendor contact information.',
      'Check client phone numbers.',
      'Move between stores to change your till.',
    ];
    await docs.insertMany(distractions.map((content, i) => ({
      ...common, title: 'Other guide ' + i, content,
    })));
    await docs.insertMany(guides.map(([title, content]) => ({ ...common, title, content })));
    const eligible = await docs.find(common).toArray();
    const count = await docs.countDocuments();
    const checks = [];
    for (const [expected, content, question] of guides) {
      const baseline = rank(eligible, question).map((r) => r.title);
      const start = performance.now();
      const retrieved = await platform.retrieve(req, question);
      const current = await platform.currentMatches(req, retrieved);
      const ms = performance.now() - start;
      const first = current[0];
      const pass =
        first?.title === expected &&
        first.text === content &&
        !first.exact &&
        !first.manual &&
        current.length === retrieved.length &&
        current.every((r) => eligible.some((d) => String(d._id) === r.document_id));
      checks.push({ question, expected, content, baseline, retrieved, current, ms, pass });
    }
    await docs.updateOne({ title: guides[0][0] }, { $set: { status: 'retired' } });
    const afterRetirement = await platform.currentMatches(req, checks[0].retrieved);
    const after = await docs.countDocuments();
    const pass =
      checks.every((row) => row.pass) &&
      count === after &&
      afterRetirement.every((row) => row.title !== guides[0][0]);
    console.log(JSON.stringify({ count, after, afterRetirement, checks, pass }, null, 2));
    if (!pass) process.exitCode = 1;
  } finally {
    await Base.closeConnection();
    await server.stop();
  }
}
run().catch((error) => {
  console.error(error.name);
  process.exitCode = 1;
});
