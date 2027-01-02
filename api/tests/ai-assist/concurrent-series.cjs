'use strict';
const assert = require('node:assert/strict');

// Use only the disposable receipt fixture. Measure complete signed requests
// and count concurrent database commands independently of HTTP concurrency.
module.exports = async function run({
  db,
  sales,
  client,
  operators,
  branch,
  license,
  days,
  post,
  results,
  persist,
}) {
  assert.equal(sales.dbName, 'assist_workflows');
  assert.equal(days.size, 30);
  assert.equal(new Set(operators).size, 4);
  const rows = Array.from(days, ([day, [amount, count]]) => [day, amount, count]);
  const question = (n) => 'Show a sales calendar from ' + rows.at(-n)[0] + ' to ' + rows.at(-1)[0];
  const open = new Set();
  let wave, pipeline;
  function started(e) {
    if (e.commandName !== 'aggregate' || e.command.aggregate !== 'sales') return;
    pipeline ||= e.command.pipeline;
    open.add(e.requestId);
    wave.peak = Math.max(wave.peak, open.size);
  }
  function finished(e) {
    if (open.delete(e.requestId)) wave.database.push(e.duration);
  }
  const conversations = new Map();
  const users = operators.map((token) => require('jsonwebtoken').decode(token).id);
  const history = db.collection('ask_posnic_conversations');
  const scope = { license: String(license), branch_id: String(branch), user_id: { $in: users } };
  const prior = await history.distinct('_id', scope);
  async function runWave(stage, lengths) {
    wave = { stage, peak: 0, database: [] };
    const start = performance.now();
    wave.requests = await Promise.all(
      lengths.map(async (n, i) => {
        const status = stage === 'invalid' && n === 30 ? 409 : 200;
        const begin = performance.now();
        const reply = await post(
          'ask',
          { question: question(n) },
          { bearer: operators[i], status, envelope: true }
        );
        const elapsed = performance.now() - begin;
        if (status === 409) {
          assert.equal(reply.data, null);
          assert.match(reply.message, /receipt/i);
          return { n, status, elapsed, message: reply.message };
        }
        const data = reply.data;
        assert.equal(data.intent, 'daily_sales');
        assert.equal(data.scope.branch_id, String(branch));
        assert.ok(data.conversation_id && !conversations.has(data.conversation_id));
        conversations.set(data.conversation_id, { user: users[i], n });
        const expected = rows.slice(-n);
        assert.deepEqual(data.presentation.rows, expected);
        const amount = expected.reduce((sum, r) => sum + r[1], 0);
        const count = expected.reduce((sum, r) => sum + r[2], 0);
        assert.equal(data.presentation.stats[0][1], amount.toFixed(2));
        assert.equal(data.presentation.stats[1][1], count);
        return { n, status, elapsed, amount, count, answer: data.answer };
      })
    );
    wave.wall = performance.now() - start;
    assert.equal(open.size, 0);
    assert.equal(wave.database.length, lengths.length);
    results.series.waves.push(wave);
    persist();
  }
  results.series = { rows, questions: [1, 7, 30].map(question), waves: [] };
  client.on('commandStarted', started);
  client.on('commandSucceeded', finished);
  try {
    const all = [30, 30, 30, 30];
    await runWave('warm', all);
    for (let i = 0; i < 8; i++) await runWave('load', all);
    assert.ok(results.series.waves.some((w) => w.peak === 4));
    // Break one posted receipt on the oldest day, outside both shorter windows.
    const from = new Date(results.start - 30 * 86400000);
    const record = await sales.findOne({
      branch_id: branch,
      sale_process: 'Add',
      payment_status: 'Paid',
      training: { $ne: true },
      is_deleted: { $ne: true },
      license: license,
      date: { $gte: from, $lt: new Date(+from + 86400000) },
    });
    assert.ok(record);
    const key = { _id: record._id };
    await sales.updateOne(key, {
      $set: { sale_process: 'PartialReturn' },
      $unset: { items_total: '' },
    });
    try {
      await runWave('invalid', [30, 7, 30, 1]);
    } finally {
      await sales.replaceOne(key, record);
    }
    assert.deepEqual(await sales.findOne(key), record);
    await runWave('restored', [30, 7, 30, 1]);
    const chats = await history.find({ ...scope, _id: { $nin: prior } }).toArray();
    const stored = users.map(() => 0);
    let unanswered = 0;
    for (const chat of chats) {
      const expected = conversations.get(String(chat._id));
      const answers = chat.messages.filter((m) => m.role === 'assistant');
      if (!expected) {
        assert.equal(answers.length, 0);
        assert.equal(chat.messages[0].payload.question, question(30));
        unanswered++;
        continue;
      }
      assert.equal(chat.user_id, expected.user);
      assert.equal(chat.messages[0].payload.question, question(expected.n));
      assert.equal(answers.length, 1);
      assert.deepEqual(answers[0].payload.presentation.rows, rows.slice(-expected.n));
      stored[users.indexOf(expected.user)]++;
    }
    assert.deepEqual(stored, [10, 11, 10, 11]);
    assert.equal(unanswered, 2);
    const plan = await sales.aggregate(pipeline, { maxTimeMS: 15000 }).explain('executionStats');
    const cursor = plan.stages?.[0]?.$cursor || plan;
    const { totalDocsExamined, totalKeysExamined, executionTimeMillis } = cursor.executionStats;
    // Summary reads do not need the receipt ID tie-breaker used by latest-sale lookups.
    const planText = JSON.stringify(cursor.queryPlanner.winningPlan);
    const index = ['license_1_branch_id_1_date_-1', 'license_1_branch_id_1_date_-1__id_-1'].find(
      (name) => planText.includes(JSON.stringify(name))
    );
    assert.ok(index && planText.includes('"IXSCAN"'), planText);
    assert.ok(totalDocsExamined < 90000);
    results.series.plan = { index, totalDocsExamined, totalKeysExamined, executionTimeMillis };
    results.series.history = { stored, unanswered };
    results.series.conversations = conversations.size;
  } finally {
    client.off('commandStarted', started);
    client.off('commandSucceeded', finished);
  }
};
