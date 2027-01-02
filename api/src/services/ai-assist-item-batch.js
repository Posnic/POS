'use strict';

const platform = require('./ask-posnic-platform.service');
const { withWriteLock } = require('../utils/item-barcodes');

module.exports = async function confirmBatch(
  req,
  db,
  filter,
  row,
  { review, assign, verify, summary, atomic = false }
) {
  const { outlet, fail } = require('./ai-assist-catalog');
  const { withPriceTransaction } = require('./ai-assist-price-import');
  const scope = outlet(req);
  const proposals = db.collection('assist_proposals');
  return withWriteLock({ licenseId: scope.license }, () =>
    withPriceTransaction(db, async (options) => {
      if (atomic && !options.session)
        fail('This change requires a transaction-enabled server. No products were changed.', 409);
      const claim = await proposals.updateOne(
        { ...filter, expires: { $gt: new Date() }, state: 'pending' },
        { $set: { state: 'executing' } },
        options
      );
      if (!claim.modifiedCount) {
        const prior = await proposals.findOne({ ...filter, state: 'done' }, options);
        if (prior) return prior.result;
        fail('Check the status of this review in Items.', 409);
      }
      const executing = { ...filter, state: 'executing' };
      try {
        const latest = await review(req, db, row.op, options);
        if (JSON.stringify(latest) !== JSON.stringify(row.plan))
          fail('The catalogue changed. Review the latest products before approving.', 409);
      } catch (error) {
        if (!options.session)
          await proposals.updateOne(executing, { $set: { state: 'invalidated' } });
        throw error;
      }
      const changes = row.plan.changes;
      let outcome;
      try {
        outcome = await assign(db, scope, changes, options);
      } catch (error) {
        // A standalone bulk write can stop after any product. Never retry the
        // writes here or assume that matching records were changed by this call.
        if (options.session || !verify) throw error;
        outcome = { saved: null, ...(await verify(db, scope, changes, options)) };
      }
      const partial =
        outcome.skipped.length > 0 ||
        outcome.saved !== outcome.verified.length ||
        (verify && outcome.verified.length !== changes.length);
      if (partial && options.session)
        fail('The catalogue changed. No changes were made. Review again.', 409);
      const data = {
        intent: partial ? 'catalog_partial' : 'catalog_saved',
        catalog_kind: row.op.kind,
        catalog_branch: String(scope.branch_id),
        answer: partial
          ? 'Some updates could not be verified. Review Items before retrying.'
          : summary(outcome, row.plan),
        outcome,
      };
      if (row.op.kind === 'merge_items') data.confirmed_review = String(row._id);
      if (partial && verify) {
        const matches = new Set(outcome.verified.map((item) => String(item.id)));
        data.answer =
          'The batch could not be confirmed. ' +
          matches.size +
          ' of ' +
          changes.length +
          ' products match the proposal. Check Items before starting another review.';
        const codes = row.op.kind === 'barcodes';
        data.presentation = {
          version: 1,
          title: codes ? 'Barcode check' : 'Category check',
          layout: 'visitHistory',
          paginate: true,
          columns: ['Product', 'SKU', 'Proposed', 'Status'],
          itemIds: changes.map((c) => String(c.id)),
          rows: changes.map((c) => [
            c.name,
            c.sku || '—',
            codes ? c.code : c.category,
            matches.has(String(c.id)) ? 'Matches proposal' : 'Check in Items',
          ]),
          note: 'These results reflect the records at the time of the check. Open a product to review its current details.',
        };
      }
      const done = await proposals.updateOne(
        executing,
        { $set: { state: 'done', result: data } },
        options
      );
      if (!done.modifiedCount) fail('Check Items to verify the update.', 409);
      await platform.audit(
        req,
        partial ? 'assist_action_partial' : 'assist_action_completed',
        { proposal: String(row._id), kind: row.op.kind, ...outcome },
        options.session
      );
      await platform.saveMessage(req, row.conversation_id, 'assistant', data, options.session);
      return data;
    })
  );
};
