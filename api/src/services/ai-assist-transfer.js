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

async function remember(req, question, data, transfer_input) {
  const platform = require('./ask-posnic-platform.service');
  const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  if (!conversation_id) return data;
  // A saved answer must never restore a live approval control.
  await platform.saveMessage(req, conversation_id, 'assistant', {
    intent: data.intent,
    answer: data.transfer_review
      ? 'Transfer review requested. Check the stock log for recorded movements.'
      : data.answer,
    transfer_input,
  });
  return { ...data, conversation_id };
}

function productReply(text) {
  const value = text.trim();
  if (/^(?:cancel|stop|never mind|nevermind|no)[.!]?$/i.test(value)) return { cancel: true };
  const sku = /^sku(?:\s*:\s*|\s+)([\p{L}\p{N}._/-]{1,100})$/iu.exec(value);
  if (sku) return { field: 'itemid', product: sku[1] };
  if (
    /^(?:yes|ok|okay|confirm|approve|transfer|move|shift|sku|today|yesterday|thanks|please|do|is|are|i|use|from|to)\b/i.test(
      value
    )
  )
    return null;
  if (
    /^(?:show|list|find|how|what|when|which|where|why|who|can|could|tell|give|create|add|edit|delete|return|refund|print|sell|pay|buy|order|prepare|draft|make|check|open|view|review|compare|sales|stock|inventory|purchase|report|help)\b/i.test(
      value
    )
  )
    return null;
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &.'’(),_/-]{0,159}$/u.test(value)
    ? { field: 'name', product: value, matchCode: true }
    : null;
}

async function resume(req, text, previous, reply) {
  const pending = previous?.transfer_input;
  if (previous?.intent !== 'stock_transfer' || !pending || !reply) return null;
  const auth = await context(req);
  if (reply.cancel || !(pending.expires > Date.now())) {
    return remember(req, text, {
      intent: 'stock_transfer',
      answer: reply.cancel
        ? 'Transfer request cancelled. No stock moved.'
        : 'That request expired. Enter the transfer again. No stock moved.',
    });
  }
  const { quantity, unit, from, to } = pending;
  const data = await review(auth, { quantity, unit, from, to, ...reply });
  return remember(req, text, data, data.transfer_review ? undefined : pending);
}

async function fromChat(req, text, preferences) {
  const m =
    /^(?:(?:please|can you|could you)\s+)*(?:transfer|move|shift)\s+(\d+)\s+(.+?)\s+from\s+(?:the\s+)?(.+?)\s+to\s+(?:the\s+)?(.+?)[.?!]?$/i.exec(
      text.trim()
    );
  if (!m) return null;
  if (
    preferences &&
    !req.assistAccess.cloud &&
    req.assistAccess.state === 'community' &&
    require('./ask-posnic-platform.service').capabilityAllowed(preferences, 'help', req.user)
  ) {
    return remember(req, text, {
      intent: 'help',
      answer: 'Transfers between branches require Posnic Cloud.\nNo stock moved.',
      cloud_offer: 'signup',
    });
  }
  const auth = await context(req);
  const prefix = m[2].match(
    /^(?:(packs?|pieces?|bottles?|bags?|cartons?)|units?|items?|stock)(?:\s+of(?=\s|$))?(?:\s+|$)/i
  );
  const unit = prefix?.[1];
  const description = m[2].slice(prefix?.[0].length || 0).trim();
  const field = /^sku\s+/i.test(description) ? 'itemid' : 'name';
  const product = description.replace(/^sku\s+/i, '').trim();
  const fullName = prefix && field === 'name' ? m[2].trim() : undefined;
  const order = { unit, quantity: Number(m[1]), from: m[3], to: m[4] };
  if (!product) {
    const intent = 'stock_transfer';
    if (!Number.isSafeInteger(order.quantity) || order.quantity <= 0)
      return { intent, answer: 'Enter a positive whole quantity. No stock moved.' };
    if (!preferences?.store_conversations)
      return {
        intent,
        answer:
          'Which product should I transfer? Include the product name or SKU with the quantity and both branch names. No stock moved.',
      };
    return remember(
      req,
      text,
      {
        intent,
        answer:
          'Which product should I transfer? Enter the exact name or SKU.\n' +
          order.quantity +
          ' ' +
          (unit || 'units') +
          ' from ' +
          order.from +
          ' to ' +
          order.to +
          ' · No stock moved.',
      },
      { ...order, expires: Date.now() + 10 * 60 * 1000 }
    );
  }
  const data = await review(auth, { ...order, field, product, fullName });
  return preferences?.store_conversations && req.body.conversation_id
    ? remember(req, text, data)
    : data;
}

async function review({ ctx, verify }, order) {
  const intent = 'stock_transfer';
  try {
    const { id, plan } = await transfers.preview(ctx, order, verify);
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
module.exports = { fromChat, decide, productReply, resume };
