'use strict';

const CustomerService = require('./customer.service');
const { VALIDATION_PATTERNS, FIELD_LIMITS } = require('../constants/customers.constants');

function parse(text) {
  const request =
    /^(?:(?:please|can you|could you)\s+)*(?:change|update|set|edit|replace|correct)\s+(?:the\s+)?(.+)$/i.exec(
      text
    );
  if (!request) return null;
  const parts = /^(.+?)\s+(?:to|with|as|=)\s+(.+)$/i.exec(request[1].trim().replace(/[?.!]$/, ''));
  if (!parts) return null;
  const prefix =
    /^(?:customer\s+)?(phone|mobile|email|e-mail)(?: number| address)? (?:for|of) (?:customer )?(.+)$/i.exec(
      parts[1]
    );
  const suffix =
    /^(?:customer )?(.+?)(?:['’]s)? (phone|mobile|email|e-mail)(?: number| address)?$/i.exec(
      parts[1]
    );
  if (!prefix && !suffix) return null;
  const field = /mail/i.test(prefix ? prefix[1] : suffix[2]) ? 'email' : 'phone';
  const target = (prefix ? prefix[2] : suffix[1]).trim();
  const value = field === 'phone' ? parts[2].replace(/[ ()-]/g, '') : parts[2].trim().toLowerCase();
  if (
    /\b(?:my|our|shop|store|supplier|staff|employee|vendor|company|branch|outlet|admin|user|owner)\b/i.test(
      target
    ) &&
    !/\bcustomer\b/i.test(parts[1])
  )
    return null;
  if (!target || target.length > FIELD_LIMITS.NAME_MAX) return null;
  return { kind: 'customer_contact', field, target, value };
}

// A setup answer supplies the verb. Require a labeled field so a bare
// phone number can still identify a customer during disambiguation.
function contactDetails(text) {
  if (text.length > 420) return null;
  let line = text.trim().replace(/\s+/g, ' ');
  // Only a complete current number can identify the customer. The second
  // label must still name one new field for the normal approval flow.
  const current = /^current (?:phone|mobile)(?: number)? *: *([+0-9() -]{10,35}), *(.+)$/i.exec(
    line
  );
  const number = current?.[1].replace(/[ ()-]/g, '');
  if (current) {
    if (!VALIDATION_PATTERNS.PHONE.test(number)) return null;
    line = number + ', ' + current[2];
  }
  const details =
    /^(.{1,100}?)(?:['’]s)?(?:, | )(?:new )?(phone(?: number)?|mobile(?: number)?|new number|e-?mail(?: address)?)(?:[:=] ?| (?:is |to )?)(.+)$/i.exec(
      line
    );
  if (
    !details ||
    (current && details[1] !== number) ||
    /\b(?:do not|don't|don’t|not|never|cancel|ignore|instead|if|or|and|send|delete|remove|supplier|employee|staff|vendor|current|old)\b/i.test(
      details[1]
    )
  )
    return null;
  const field = /mail/i.test(details[2]) ? 'email' : 'phone';
  const value = details[3].replace(/\.$/, '');
  if (
    field === 'phone'
      ? !VALIDATION_PATTERNS.PHONE.test(value.replace(/[ ()-]/g, ''))
      : !/^[^\s@]+@[^\s@]+\.[a-z]{2,63}$/i.test(value)
  )
    return null;
  return parse('Update ' + details[1] + ' ' + field + ' to ' + value);
}

async function manualField(req, text) {
  if (req.assistAccess.state !== 'community' || !req.body.conversation_id) return;
  const details = contactDetails(text);
  if (!details) return;
  const prior = await require('./ask-posnic-platform.service').previousAnswer(
    req,
    req.body.conversation_id,
    { requireLastMessage: true }
  );
  if (prior?.intent === 'help' && prior.contact_guide === String(req.tenantContext.branchId))
    return details.field;
}

// Resume only a live, uninterrupted clarification in this operator's chat.
// Reparse the original request. Never accept the proposed value or target
// from client history, or broaden a failed match to another name.
async function resume(req, text) {
  const platform = require('./ask-posnic-platform.service');
  const details = contactDetails(text);
  if (details) {
    const prior = await platform.previousAnswer(req, req.body.conversation_id, {
      requireLastMessage: true,
    });
    if (
      prior?.intent === 'catalog_setup' &&
      prior.catalog_kind === 'customer_contact' &&
      prior.catalog_branch === String(req.tenantContext.branchId)
    )
      return details;
    return null;
  }
  const raw = text
    .trim()
    .replace(/^(?:current\s+)?(?:phone|mobile|e-?mail)(?: number| address)?(?:\s*:\s*|\s+)/i, '');
  const phone = raw.replace(/[ ()-]/g, '');
  const match = VALIDATION_PATTERNS.PHONE.test(phone)
    ? { phone }
    : raw.length <= FIELD_LIMITS.EMAIL_MAX && /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/i.test(raw)
      ? { email: raw.toLowerCase() }
      : null;
  if (!match) return null;
  const original = await platform.clarificationQuestion(
    req,
    req.body.conversation_id,
    'customer_contact'
  );
  const op = original && (parse(original) || contactDetails(original));
  if (!op || VALIDATION_PATTERNS.PHONE.test(op.target.replace(/[ ()-]/g, ''))) return null;
  return { ...op, match };
}

function validate(op) {
  const { fail } = require('./ai-assist-catalog');
  if (op.field === 'phone' && VALIDATION_PATTERNS.PHONE.test(op.value)) return;
  if (
    op.field === 'email' &&
    op.value.length <= FIELD_LIMITS.EMAIL_MAX &&
    /^[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,63}$/i.test(op.value) &&
    !op.value.includes('..') &&
    !op.value.startsWith('.') &&
    !op.value.includes('.@')
  )
    return;
  fail(
    'Enter a valid customer ' +
      (op.field === 'phone' ? 'phone number with 10 to 15 digits.' : 'email address.'),
    400
  );
}
async function review(req, db, op) {
  validate(op);
  const { outlet, fail } = require('./ai-assist-catalog');
  const scope = outlet(req);
  const phone = op.target.replace(/[ ()-]/g, '');
  const selector = VALIDATION_PATTERNS.PHONE.test(phone)
    ? { phone }
    : { name: op.target, ...op.match };
  const records = await db
    .collection('customers')
    .find(
      { ...scope, ...selector, is_deleted: { $ne: true }, del_status: { $nin: [true, 1, '1'] } },
      { projection: { name: 1, phone: 1, email: 1, allow_shared_phone: 1, updated_date: 1 } }
    )
    .collation({ locale: 'en', strength: 2 })
    .limit(2)
    .toArray();
  if (records.length !== 1) {
    if (op.match || (records.length && selector.name))
      return {
        changes: [],
        clarification: op.match ? 'retry' : 'start',
        reason:
          (op.match
            ? 'I couldn’t identify one customer with that name and contact.'
            : 'Several customers match.') +
          ' Enter their current phone number or email, or open Customers to choose the right person.',
      };
    return {
      changes: [],
      reason: records.length
        ? 'Several customers match. Open Customers to choose the right person.'
        : 'No matching customer in this outlet. Check the full name or current phone number.',
    };
  }
  const c = records[0];
  if (String(c[op.field] || '').toLowerCase() === op.value)
    return { changes: [], reason: 'That contact detail is already saved.' };
  const existing = await db.collection('customers').findOne(
    {
      license: scope.license,
      _id: { $ne: c._id },
      is_deleted: { $ne: true },
      [op.field]: op.value,
    },
    { projection: { _id: 1 }, collation: { locale: 'en', strength: 2 } }
  );
  if (existing)
    fail('That contact detail is already in use. Check Customers before continuing.', 409);
  return {
    changes: [
      {
        id: String(c._id),
        name: c.name,
        phone: c.phone ?? null,
        email: c.email ?? null,
        allow_shared_phone: c.allow_shared_phone ?? null,
        updated_date: c.updated_date ?? null,
      },
    ],
  };
}
function preview(op, plan) {
  if (!plan.changes.length)
    return {
      answer: plan.reason,
      ...(plan.clarification ? { clarification: plan.clarification } : {}),
    };
  const c = plan.changes[0];
  const label = op.field === 'phone' ? 'Phone' : 'Email';
  return {
    answer: 'Update ' + label.toLowerCase() + ' for ' + c.name + '?',
    presentation: {
      version: 1,
      title: 'Customer contact',
      columns: ['Field', 'Current', 'Proposed'],
      rows: [[label, c[op.field] || 'Not set', op.value]],
      note: 'Only this contact detail will change.',
    },
  };
}

async function lockIndex(rows) {
  await rows.createIndex(
    { license: 1, contactKey: 1 },
    {
      name: 'assist_contact_in_progress',
      unique: true,
      partialFilterExpression: { state: 'executing', contactKey: { $type: 'string' } },
    }
  );
}
async function confirm(req, db, filter, row) {
  const { fail, outlet } = require('./ai-assist-catalog');
  const scope = outlet(req),
    { op, plan } = row;
  const proposals = db.collection('assist_proposals');
  await lockIndex(proposals);
  let claim;
  try {
    claim = await proposals.updateOne(
      { ...filter, state: 'pending' },
      { $set: { state: 'executing', ...scope, contactKey: op.field + ':' + op.value } }
    );
  } catch (error) {
    if (error.code === 11000) fail('Another contact update is in progress.', 409);
    throw error;
  }
  if (!claim.modifiedCount) {
    const done = await proposals.findOne({ ...filter, state: 'done' });
    if (done) return done.result;
    fail('This contact review is no longer pending.', 409);
  }
  const executing = { _id: row._id, state: 'executing', session: filter.session };
  const { id, ...snapshot } = plan.changes[0];
  let saved;
  try {
    const fresh = await review(req, db, op);
    if (JSON.stringify(fresh) !== JSON.stringify(plan))
      fail('The customer changed. Review the latest details before approving.', 409);
    saved = await new CustomerService().updateCustomer(
      id,
      { [op.field]: op.value, updated_by: req.user.username, updated_by_id: req.user._id },
      { ...scope, ...snapshot, del_status: { $nin: [true, 1, '1'] } }
    );
    if (!saved.status || String(saved.data?._id) !== id || saved.data?.[op.field] !== op.value)
      fail('Could not verify this change. Check Customers before trying again.', 409);
  } catch (error) {
    await proposals.updateOne(executing, { $set: { state: 'invalidated' } });
    throw error;
  }
  const data = {
    intent: 'catalog_saved',
    catalog_kind: op.kind,
    catalog_branch: String(scope.branch_id),
    customerId: id,
    answer: 'Updated ' + op.field + ' for ' + snapshot.name + '.',
  };
  return require('./ai-assist-catalog').completeReview(req, proposals, executing, row, data, {
    proposal: String(row._id),
    kind: op.kind,
    customerId: id,
    field: op.field,
  });
}
module.exports = { parse, resume, manualField, review, preview, confirm, lockIndex };
