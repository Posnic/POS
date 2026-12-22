'use strict';

const { ensureIndexOnce } = require('../db/ensure-index');

// The counter belongs to this installation, just like purchase numbering.
// An unused reservation may leave a gap. Reusing an earlier number after a
// deletion or an interrupted insert would make a printed reference ambiguous.
async function nextDocumentNumber(counters, documents, wall, field, prefix) {
  const scope = {
    kind: field,
    branch_key: String(wall.branch_id),
    license_key: String(wall.license || ''),
  };
  const _id = field + ':' + scope.license_key + ':' + scope.branch_key;
  const projection = { _id: 0, [field]: 1 };
  // Non-unique so stores with historical duplicates can keep their records.
  await ensureIndexOnce(
    documents,
    { branch_id: 1, license: 1, [field]: 1 },
    {
      name: field + '_by_outlet',
    }
  );

  async function seed() {
    let high = 0;
    for await (const row of documents.find(wall, { projection })) {
      const value = String(row[field] || '').trim();
      // An invoice prefix can change. Continue from the old numeric suffix.
      const match = field === 'quote_id' ? /^(?:QUO-?)?(\d+)$/i.exec(value) : /(\d+)$/.exec(value);
      if (match) high = Math.max(high, Number(match[1]));
    }
    if (!Number.isSafeInteger(high))
      throw new Error('Document number exceeds the supported range.');
    try {
      // Concurrent first writers can observe different maxima. Never rewind.
      await counters.updateOne(
        { _id },
        { $setOnInsert: scope, $max: { seq: high } },
        { upsert: true }
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
      const updated = await counters.updateOne({ _id }, { $max: { seq: high } });
      if (!updated.matchedCount) throw error;
    }
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await counters.findOneAndUpdate(
      { _id, ...scope },
      { $inc: { seq: 1 } },
      { returnDocument: 'after', includeResultMetadata: false }
    );
    if (!result) {
      await seed();
      continue;
    }
    if (!Number.isSafeInteger(result.seq) || result.seq < 1)
      throw new Error('Invalid document counter.');
    const number = prefix + String(result.seq).padStart(6, '0');
    // Old versions and restores can leave records ahead of the local counter.
    const existing = await documents.findOne({ ...wall, [field]: number }, { projection });
    if (existing?.[field] !== number) return number;
    await seed();
  }
  throw new Error('Could not reserve a document number.');
}

module.exports = { nextDocumentNumber };
