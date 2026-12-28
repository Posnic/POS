'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  matchesMeasurement,
  measurementReview,
} = require('../api/src/helpers/counter-measurement');

test('counter measurements require the current selling mode, base unit and precision', () => {
  const weighed = { unit: 'kg', item_weight_machine_based: true };
  const counted = { ...weighed, item_weight_machine_based: false };
  const line = { item_quantity: 0.305, item_unit: 'kg' };
  for (const flag of [true, 'true', 1, '1']) {
    assert.equal(matchesMeasurement(line, { ...weighed, item_weight_machine_based: flag }), true);
  }
  for (const item_quantity of [0, -1, NaN, Infinity, '1', 0.3051, 100001])
    assert.equal(matchesMeasurement({ ...line, item_quantity }, weighed), false);
  assert.equal(matchesMeasurement(line, { ...weighed, unit: 'g' }), false);
  assert.equal(matchesMeasurement(line, counted), false);
  assert.equal(matchesMeasurement({ item_quantity: 1 }, counted), true);
  assert.equal(matchesMeasurement({ item_quantity: 1 }, weighed), false);
  assert.equal(matchesMeasurement({ ...line, item_quantity: 1 }, counted), false);
});

test('a measurement warning only carries a refusal identity if provided by the save path', () => {
  const preview = measurementReview('item');
  assert.deepEqual(preview.data, { code: 'measurement_review', item_id: 'item' });
  const outcome = { request_id: 'sale-1', submission_outcome: 'not_saved' };
  assert.deepEqual(measurementReview('item', outcome).data, { ...preview.data, ...outcome });
});

test('the counter and server agree on how to recover in every available language', () => {
  const dir = path.resolve(__dirname, '../languages');
  const { message } = measurementReview('item');
  const key = 'lang_till_measurement_changed';
  assert.equal(require('../languages/_english.json')[key], message);
  for (const file of fs.readdirSync(dir).filter(f => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(f))) {
    const label = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))[key];
    assert.ok(label?.trim() && label !== message, file);
    const server = path.join(dir, 'server', file);
    if (fs.existsSync(server))
      assert.equal(JSON.parse(fs.readFileSync(server, 'utf8'))[message], label, file);
  }
});
