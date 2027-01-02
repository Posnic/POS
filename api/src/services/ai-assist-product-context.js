'use strict';

const { ObjectId } = require('mongodb');
const access = require('./ai-assist-access');

function savedProduct(last) {
  return (
    ['catalog_saved', 'catalog_existing'].includes(last?.intent) &&
    ['create', 'price', 'cost', 'item_tax'].includes(last.catalog_kind)
  );
}

// Resolve a reference only. Each caller must reload the active product and
// check permissions and current values before preparing a new approval.
function productForRead(req, last) {
  if (!last || req.body.checkout_draft || last.checkout_draft_active) return null;
  const branch = String(req.tenantContext.branchId);
  if (
    last.intent === 'price_estimate' ||
    (last.intent === 'item_availability' && !last.catalogItemName)
  ) {
    const lines = last.basket_context;
    if (
      last.scope?.branch_id !== branch ||
      last.presentations?.length > 1 ||
      !Array.isArray(lines) ||
      lines.length !== 1 ||
      lines[0]?.alternatives?.length ||
      lines[0]?.recommended
    )
      return null;
    return lines[0]?.id;
  }
  if (last.catalog_branch !== branch) return null;
  if (last.intent === 'item_availability') return last.catalogTargetId;
  if (savedProduct(last)) return last.itemId;

  return null;
}

async function productForEdit(req, db, last, kind) {
  if (last?.intent !== 'catalog_review') return productForRead(req, last);
  if (
    req.body.checkout_draft ||
    last.checkout_draft_active ||
    last.catalog_branch !== String(req.tenantContext.branchId)
  )
    return null;

  // Editing cancels the old review. Never reuse the cancelled approval or
  // carry a pending proposal into a different operation.
  const conversation = req.body.conversation_id;
  if (
    last.catalog_kind !== kind ||
    !['price', 'cost', 'item_tax'].includes(kind) ||
    typeof conversation !== 'string' ||
    !/^[a-f0-9]{24}$/i.test(conversation) ||
    !/^[a-f0-9]{24}$/i.test(last.proposal)
  )
    return null;
  const row = await db.collection('assist_proposals').findOne(
    {
      _id: new ObjectId(last.proposal),
      session: access.session(req),
      state: 'cancelled',
      expires: { $gt: new Date() },
    },
    { projection: { itemId: 1, conversation_id: 1, 'op.kind': 1 } }
  );
  return row?.conversation_id === conversation && row.op?.kind === kind ? String(row.itemId) : null;
}

module.exports = { productForRead, productForEdit, savedProduct };

// This never resolves an ambiguous singular product reference for an edit.
module.exports.quotedBasket = function quotedBasket(req, last) {
  const rows = last?.basket_context;
  const basis = last?.quote_basis?.lines;
  const rate = last?.quote_basis?.rate;
  if (
    last?.intent !== 'price_estimate' ||
    last.taxReviewId ||
    last.priceReviewId ||
    last.checkout_draft_active ||
    req.body.checkout_draft ||
    req.body.cart_review ||
    last.scope?.branch_id !== String(req.tenantContext.branchId) ||
    last.presentations?.length > 1 ||
    !Array.isArray(rows) ||
    rows.length < 2 ||
    rows.length > 30 ||
    !Number.isFinite(rate) ||
    rate < 0 ||
    rate > 100 ||
    !Array.isArray(basis) ||
    basis.length !== rows.length ||
    rows.some(
      (row, i) =>
        !row ||
        row.quote ||
        row.recommended ||
        row.alternatives?.length ||
        !/^[a-f0-9]{24}$/.test(row.id) ||
        row.id !== basis[i]?.item ||
        row.qty !== basis[i]?.qty ||
        !Number.isFinite(row.qty) ||
        row.qty <= 0 ||
        row.qty > 100000
    )
  )
    return null;
  return rows;
};
