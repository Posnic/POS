'use strict';

// Compile a successful Node test runner TAP stream for the acceptance report.
// Keep only test events and durations. Request logs can include shop data.
const fs = require('node:fs');

function summarize(tap) {
  const lines = tap.replace(/^\uFEFF/, '').split(/\r?\n/);
  const tests = [], events = [], totals = new Map(), seen = new Set();
  const levels = [{ count: 0, planned: false }];
  if (lines[0] !== 'TAP version 13') throw new Error('Expected TAP version 13');
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:not ok\b|Bail out!)/.test(line)) throw new Error('Run contains a failure');
    const total = /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (\d+(?:\.\d+)?)$/.exec(line);
    if (total) {
      if (!levels[0].planned || totals.has(total[1])) throw new Error('Invalid TAP summary');
      totals.set(total[1], Number(total[2]));
      events.push(line);
      continue;
    }
    const event = /^( *)(?:ok (\d+) - (.+)|1\.\.(\d+))$/.exec(line);
    if (!event) continue;
    const [, indent, index, title, plan] = event;
    const depth = indent.length / 4;
    if (!Number.isInteger(depth) || depth > levels.length) throw new Error('Invalid test depth');
    if (depth === levels.length) levels.push({ count: 0, planned: false });
    if (levels.length > depth + 1) {
      if (levels.length !== depth + 2 || !levels.pop().planned || plan) throw new Error('Missing child plan');
    }
    const level = levels[depth];
    if (levels.some(l => l.planned)) throw new Error('Test after plan');
    if (plan) {
      if (!level.count || level.count !== Number(plan)) throw new Error('Incomplete TAP plan');
      level.planned = true;
      events.push(line);
      continue;
    }
    if (Number(index) !== ++level.count || /#\s*(?:skip|todo)\b/i.test(title)) throw new Error('Unexecuted or missing test');
    const duration = /^ +duration_ms: (\d+(?:\.\d+)?)$/.exec(lines[i + 2]);
    if (lines[i + 1] !== indent + '  ---' || !duration || !Number.isFinite(Number(duration[1])))
      throw new Error('Missing test timing');
    const id = levels.map((l, d) => l.count + Number(d < depth)).join('.');
    const key = id.slice(0, id.lastIndexOf('.') + 1) + ':' + title;
    if (seen.has(key)) throw new Error('Duplicate test title');
    seen.add(key);
    tests.push({ id, title, ms: Number(duration[1]) });
    events.push(line, indent + '  ---', duration[0], indent + '  ...');
  }
  for (const key of ['tests', 'pass', 'fail', 'skipped', 'todo', 'cancelled', 'suites']) {
    if (totals.get(key) !== (['tests', 'pass'].includes(key) ? tests.length : 0))
      throw new Error('Inconsistent TAP count for ' + key);
  }
  const durationMs = totals.get('duration_ms');
  if (!Number.isFinite(durationMs) || !tests.length || levels.length !== 1 || !levels[0].planned)
    throw new Error('Incomplete TAP run');
  return { durationMs, tests, tap: ['TAP version 13', ...events, ''].join('\n') };
}

if (require.main === module) {
  if (process.argv.length !== 3) throw new Error('Supply a single Node TAP file');
  process.stdout.write(summarize(fs.readFileSync(process.argv[2], 'utf8')).tap);
}

module.exports = { summarize };
