'use strict';
const { ObjectId } = require('mongodb');
const transfers = require('./stock-transfer');
const access = require('./ai-assist-access');

async function context(req) {
  const prefs = await require('./ai-assist-catalog').authorize(req, 'stock_transfer');
  if (
    process.env.POSNIC_DESKTOP === '1' ||
    req.user.api_token ||
    req.isScopedApiToken ||
    req.isApiKey
  )
    throw Object.assign(new Error('Use a signed-in Cloud session to transfer stock.'), {
      statusCode: 403,
    });
  const ctx = {
    license: new ObjectId(String(req.tenantContext.licenseId)),
    branch: new ObjectId(String(req.tenantContext.branchId)),
    userId: new ObjectId(String(req.user._id)),
    userName: req.user.username || req.user.email || '',
    session: access.session(req),
  };
  return { ctx, verify: require('./ai-assist-verified-read').beforeWrite(req, prefs) };
}

async function fromChat(req, text) {
  const m =
    /^(?:(?:please|can you|could you)\s+)*(?:transfer|move|shift)\s+(\d+)\s+(.+?)\s+from\s+(?:the\s+)?(.+?)\s+to\s+(?:the\s+)?(.+?)[.?!]?$/i.exec(
      text.trim()
    );
  if (!m) return null;
  const { ctx, verify } = await context(req);
  const prefix = m[2].match(
    /^(?:(packs?|pieces?|bottles?|bags?|cartons?)|units?|items?|stock)(?:\s+of(?=\s|$))?(?:\s+|$)/i
  );
  const unit = prefix?.[1];
  const description = m[2].slice(prefix?.[0].length || 0).trim();
  const field = /^sku\s+/i.test(description) ? 'itemid' : 'name';
  const product = description.replace(/^sku\s+/i, '').trim();
  const fullName = prefix && field === 'name' ? m[2].trim() : undefined;
  const intent = 'stock_transfer';
  if (!product)
    return {
      intent,
      answer:
        'Which product should I transfer? Include the product name or SKU with the quantity and both branch names. No stock moved.',
    };
  try {
    const { id, plan } = await transfers.preview(
      ctx,
      { unit, quantity: Number(m[1]), field, product, fullName, from: m[3], to: m[4] },
      verify
    );
    return {
      intent,
      transfer_review: id,
      transfer_snapshot: { version: 1, plan },
      answer: 'Review this stock transfer before moving inventory.',
      presentation: {
        version: 1,
        layout: 'visitHistory',
        title: plan.name + ' · ' + plan.sku,
        columns: ['Branch', 'On hand', 'Change', 'After'],
        rows: [plan.source, plan.destination].map((p) => [
          p.outlet,
          String(p.before),
          (p.after > p.before ? '+' : '') + (p.after - p.before),
          String(p.after),
        ]),
        note:
          'Move ' +
          plan.quantity +
          ' ' +
          plan.unit +
          ' from ' +
          plan.source.outlet +
          ' to ' +
          plan.destination.outlet +
          '. Approval expires in 10 minutes.',
      },
    };
  } catch (e) {
    if (e.statusCode !== 409) throw e;
    return { intent, answer: e.message + ' No stock moved.' };
  }
}

async function decide(req, res) {
  try {
    if (!['cancel', 'confirm'].includes(req.params.action)) return res.sendStatus(404);
    const cancel = req.params.action === 'cancel';
    const { ctx, verify } = await context(req);
    const { plan, replay } = await transfers.decide(
      ctx,
      req.params.id,
      cancel,
      req.body?.transfer_snapshot,
      verify
    );
    const answer = cancel
      ? 'Transfer cancelled. No stock moved.'
      : (replay ? 'Already recorded. No additional stock moved. ' : 'Transfer recorded. ') +
        plan.name +
        ' · ' +
        plan.quantity +
        ' ' +
        plan.unit +
        ' from ' +
        plan.source.outlet +
        ' to ' +
        plan.destination.outlet +
        '. Reference ' +
        req.params.id;
    return res.json({
      type: 'success',
      data: { answer, replay, plan, reference: req.params.id, cancelled: cancel },
    });
  } catch (e) {
    return res.status(e.statusCode || 500).json({
      type: 'error',
      message: e.statusCode ? e.message : 'Check the stock log before retrying this transfer.',
    });
  }
}
module.exports = { fromChat, decide };
