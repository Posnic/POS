'use strict';

const { ObjectId } = require('mongodb');
const salesSearch = require('../helpers/sales-search-fields');

// Match codes literally, including embedded punctuation and leading zeroes.
// Use binary equality for numeric scans. A case-insensitive expression on
// code fields alone keeps scope and cursor comparisons binary.
function exactCodes(code) {
  const values = salesSearch.exactCodeValues(code);
  if (code.toLowerCase() !== code.toUpperCase()) {
    const literal = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    values[0] = new RegExp('^' + literal + '$', 'i');
  }
  return { $or: salesSearch.pickerCodeFields.map((field) => ({ [field]: { $in: values } })) };
}

// The caller supplies a scoped reader and a workflow-specific public projection.
// Apply eligibility on all reads including the exact match and cursor lookup.
async function searchPage(text, after, find, choice, variants = () => []) {
  if (typeof text !== 'string' || !text.trim() || text.length > 200) return { choices: [] };
  if (after !== undefined && (typeof after !== 'string' || !/^[a-f0-9]{24}$/i.test(after)))
    throw Object.assign(new Error('Invalid item search position.'), { statusCode: 400 });
  const term = text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(term, 'i');
  const condition = {
    $or: [
      ...salesSearch.conditions(null, text.trim(), regex),
      { sku: regex },
      { variant_parent_name: regex },
      ...variants(text),
      ...(/^\d+$/.test(term) ? salesSearch.exactNumericCodes(term) : []),
    ],
  };
  const byCode = exactCodes(text.trim());
  const exact = await find(byCode, after ? 1 : 9);
  let rows;
  if (after) {
    // The cursor is only a row reference, never a user-supplied query or
    // sort value. Resolve it again against this operator's eligible results.
    const filter = exact.length ? byCode : condition;
    const [anchor] = await find({ ...filter, _id: new ObjectId(after) }, 1);
    if (!anchor || typeof anchor.name !== 'string')
      throw Object.assign(new Error('The item list changed. Search again to refresh it.'), {
        statusCode: 409,
      });
    rows = await find({
      $and: [
        filter,
        { $or: [{ name: { $gt: anchor.name } }, { name: anchor.name, _id: { $gt: anchor._id } }] },
      ],
    });
  } else rows = exact.length ? exact : await find(condition);
  const choices = rows.slice(0, 8).map(choice);
  return { choices, ...(rows.length > 8 ? { next_after: choices[7].id } : {}) };
}

module.exports = { searchPage, exactCodes };
