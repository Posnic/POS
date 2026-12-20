'use strict';

// A draft can still be edited or cancelled by a writer who cannot delete it.
const sales = require('./sales.controller');

function canDeleteDraft(user) {
  // Classic's sales menu requires a grant on a configured sales matrix.
  if (user?.access?.sales && user.access.sales.delete !== true) return false;
  return ['read', 'write', 'delete'].every(action =>
    user?.access?.sale?.[action] !== false && user?.access?.sales?.[action] !== false &&
    sales.checkPermission('sales', action, user));
}

// A reverse link can survive an incomplete conversion on an older register.
async function available(repo, doc, ctx, user, bookingPending) {
  if (doc.status !== 'draft' || !doc.updated_date || doc.sale_id || doc.source_quote_id ||
      doc.pending_receipt || doc.issue_pending || doc.paid_amount || doc.payments?.length ||
      !canDeleteDraft(user)) return false;
  if (bookingPending ?? await repo.hasBooking(doc._id, ctx)) return false;
  return !await repo.hasQuote(doc._id, ctx);
}

function revision(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
  const date = new Date(value);
  return date.toISOString() === value ? date : null;
}

module.exports = { canDeleteDraft, available, revision };
