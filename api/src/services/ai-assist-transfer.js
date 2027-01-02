'use strict';
const { isDeepStrictEqual } = require('node:util');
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

function suggestionReply(text) {
  const match =
    /^(?:(?:please|can you|could you)\s+)?(?:transfer|move|shift)\s+(?:the\s+)?(?:(?:it|that|this|those|these)(?:\s+(?:one|transfer|suggestion|recommendation|items?))?|(?:suggestion|recommendation|row|option)\s*#?(\d{1,4})|(first|second|third|fourth|fifth|last|\d{1,4}(?:st|nd|rd|th))\s+(?:one|transfer|suggestion|recommendation|row|option)|(?:those|these)\s+(\d+)\s+([\p{L}]+))(?:,?\s+please)?[.!?]?$/iu.exec(
      text.trim()
    );
  if (!match) return null;
  const ordinal = match[2]?.toLowerCase();
  const rank = ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(ordinal) + 1;
  if (match[3]) return { quantity: Number(match[3]), unit: match[4] };
  if (ordinal === 'last') return { last: true };
  if (match[1] || ordinal) return { index: (rank || parseInt(match[1] || ordinal, 10)) - 1 };
  return {};
}

async function suggested(req, text, previous, reply, zone) {
  const stock = require('./ai-assist-branch-stock');
  const auth = await context(req);
  if (!(await stock.canReadSaved(req, previous)))
    throw Object.assign(new Error('Check your assigned outlets and inventory access.'), {
      statusCode: 403,
    });
  const choices = previous.scope?.transfer_choices || [];
  const index = reply.last ? choices.length - 1 : (reply.index ?? (choices.length === 1 ? 0 : -1));
  const choice = choices[index];
  const current = await stock.read(req, 'transfer_advice', zone);
  if (!(await stock.canReadSaved(req, current)))
    throw Object.assign(new Error('Check your assigned outlets and inventory access.'), {
      statusCode: 403,
    });
  const row = previous.presentation?.rows?.[index];
  const valid =
    choice &&
    row &&
    current.scope.transfer_choices?.some(
      (candidate, i) =>
        isDeepStrictEqual(candidate, choice) && isDeepStrictEqual(current.presentation.rows[i], row)
    );
  const matches =
    reply.quantity === undefined ||
    (choice &&
      choice.quantity === reply.quantity &&
      choice.unit.toLowerCase().replace(/s$/, '') === reply.unit.toLowerCase().replace(/s$/, ''));
  if (!valid || !matches) {
    const platform = require('./ask-posnic-platform.service');
    const conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question: text,
    });
    const answer = !current.presentation?.rows.length
      ? current.answer
      : !choice && choices.length > 1
        ? 'Which suggestion? Say “transfer row 1” or choose another row. No stock moved.'
        : 'Check the current recommendation below before requesting a transfer. No stock moved.';
    const data = { ...current, answer, conversation_id };
    await platform.saveMessage(req, conversation_id, 'assistant', data);
    return data;
  }
  const { from, to } = choice;
  return remember(
    req,
    text,
    await review(auth, {
      field: 'itemid',
      product: choice.sku,
      unit: choice.unit,
      quantity: choice.quantity,
      from,
      to,
      recommendation: choice,
    })
  );
}

function productReply(text) {
  const raw = text.trim();
  if (
    /^(?:please\s+)?(?:cancel|stop|never mind|nevermind|no)(?:\s+(?:(?:this|the|that)\s+)?(?:stock\s+)?transfer|\s+it)?(?:,?\s+please)?[.!]?$/i.test(
      raw
    )
  )
    return { cancel: true };
  // Interpret these introductions only while the last turn is waiting for
  // a product. Keep the original case for an exact SKU lookup.
  const value = raw
    .replace(
      /^(?:please\s+)?(?:use|it is|it['’]s|(?:the\s+)?(?:item|product)(?:\s+name)?\s+is)\s+/i,
      ''
    )
    .replace(/,?\s+please[.!]?$/i, '')
    .trim();
  const sku = /^(?:the\s+)?sku(?:\s*:\s*|\s+is\s+|\s+)([\p{L}\p{N}._/-]{1,100})$/iu.exec(value);
  if (sku) return { field: 'itemid', product: sku[1] };
  if (
    /^(?:yes|ok|okay|confirm|approve|cancel|stop|transfer|move|shift|sku|today|yesterday|thanks|please|do|is|are|i|use|from|to)\b/i.test(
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
    ? {
        field: 'name',
        product: value,
        matchCode: true,
        ...(raw === value ? {} : { replyText: raw }),
      }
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
  const command =
    /^(?:(?:please|can you|could you)\s+)*(?:transfer|move|shift)\s+(\d+)\s+(.+?)[.?!]?$/i.exec(
      text.trim()
    );
  if (!command) return null;
  // Match the complete route in either order. A product name may itself
  // contain "to" or "from", so keep everything before the last complete pair.
  const forward = /^(.+)\s+from\s+(?:the\s+)?(.+?)\s+to\s+(?:the\s+)?(.+)$/i.exec(command[2]);
  const reverse = /^(.+)\s+to\s+(?:the\s+)?(.+?)\s+from\s+(?:the\s+)?(.+)$/i.exec(command[2]);
  const route = forward && (!reverse || forward[1].length >= reverse[1].length) ? forward : reverse;
  const outgoing =
    !route &&
    !/\bfrom\b/i.test(command[2]) &&
    /^(.+)\s+to\s+(?:the\s+)?((?:outlet|branch|store|warehouse)\s+[\p{L}\p{N} .'-]{1,64})$/iu.exec(
      command[2]
    );
  if (!route && !outgoing) return null;
  const [, goods, first, second] = route || outgoing;
  let [from, to] = outgoing ? [null, first] : route === forward ? [first, second] : [second, first];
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
  if (outgoing) {
    const source = await req.db
      .collection('branches')
      .findOne(
        { _id: auth.ctx.branch, license: auth.ctx.license },
        { projection: { branch_name: 1 } }
      );
    from = source?.branch_name;
    if (!from)
      return {
        intent: 'stock_transfer',
        answer: 'Check the sending branch and give both branch names. No stock moved.',
      };
  }
  const prefix = goods.match(
    /^(?:(packs?|pieces?|bottles?|bags?|cartons?)|units?|items?|stock)(?:\s+of(?=\s|$))?(?:\s+|$)/i
  );
  const unit = prefix?.[1];
  let description = goods.slice(prefix?.[0].length || 0).trim();
  if (!description && prefix && !outgoing) {
    const suffix = /^(.+?)\s+of\s+sku\s+([\p{L}\p{N}._/-]{1,100})$/iu.exec(second);
    if (suffix) {
      if (route === forward) to = suffix[1];
      else from = suffix[1];
      description = 'SKU ' + suffix[2];
    }
  }
  const field = /^sku\s+/i.test(description) ? 'itemid' : 'name';
  const product = description.replace(/^sku\s+/i, '').trim();
  const fullName = prefix && field === 'name' ? goods.trim() : undefined;
  const order = { unit, quantity: Number(command[1]), from, to };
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

async function recommendationCurrent(req, choice) {
  const stock = require('./ai-assist-branch-stock');
  const platform = require('./ask-posnic-platform.service');
  const dashboard = require('../controllers/dashboard.controller');
  const preferences = await platform.getPreferences(req);
  if (
    !req.assistAccess.cloud ||
    !dashboard.canSeeFinancials(req.user) ||
    !platform.capabilityAllowed(preferences, 'insights', req.user) ||
    !stock.canRead(req.user, true)
  )
    throw Object.assign(new Error('Check inventory and report access.'), { statusCode: 403 });
  const model = await dashboard.ensureContext(req);
  const current = await stock.read(req, 'transfer_advice', model.timeZone);
  return current.scope.transfer_choices?.some((candidate) => isDeepStrictEqual(candidate, choice));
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
      verify,
      (choice) => recommendationCurrent(req, choice)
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
      ...(e.code === 'ASSIST_TRANSFER_CHANGED' ? { code: e.code } : {}),
      message: e.statusCode ? e.message : 'Check the stock log before retrying this transfer.',
    });
  }
}
module.exports = { suggestionReply, suggested, fromChat, decide, productReply, resume };
