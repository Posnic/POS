'use strict';

const { customerFilter } = require('./ai-assist-largest-bill');

function reviewLanguage(question) {
  if (typeof question !== 'string' || question.length > 200) return;
  const q = question
    .normalize('NFC')
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[?.!।]+$/u, '');
  if (
    /^(?:(?:क्या आप|कृपया) )?(?:डुप्लीकेट|डुप्लिकेट|दोहराए गए) (?:कस्टमर|ग्राहक) (?:प्रोफ़?ाइल(?:्स)?|खाते|अकाउंट) (?:(?:चेक|जाँच) (?:कर सकते हैं|करें|करो)|दिखाएँ|दिखाओ|ढूँढो)$/u.test(
      q
    )
  )
    return 'hi';
  if (
    /^(?:(?:நீயே|தயவுசெய்து) )?(?:டுப்ளிகேட்|டூப்ளிகேட்|ஒரே மாதிரியான) (?:கஸ்டமர்|வாடிக்கையாளர்) (?:ப்ரொஃபைல்ஸ்|கணக்குகளை(?:ச்)?|கணக்குகள்|பதிவுகளை(?:ச்)?) (?:சரிபார்க்க முடியுமா|சரிபார்க்கவும்|காட்டுங்கள்|தேடுங்கள்)$/u.test(
      q
    )
  )
    return 'ta';
}

function reviewText(question, preference, count) {
  const detected = reviewLanguage(question);
  if (!detected && count !== undefined) return;
  const locale = !preference || preference === 'auto' ? detected || 'en' : preference;
  if (locale === 'en' && count === undefined) {
    const phone = /\b(?:phone|mobile|telephone)s?\b/i.test(question);
    const email = /\be-?mails?\b/i.test(question);
    const field =
      phone === email
        ? 'email addresses or phone numbers'
        : phone
          ? 'phone numbers'
          : 'email addresses';
    return (
      'Open Customers and compare ' +
      field +
      '.\nCheck names too. Different people can share contact details.'
    );
  }
  if (locale === 'hi') {
    if (count === undefined)
      return 'Customers में एक ही ईमेल या फ़ोन वाले खाते देखें।\nसाझा नंबर होने पर ग्राहक का नाम भी जाँचें।';
    return count
      ? count + ' ग्राहक खातों में ईमेल या फ़ोन एक जैसा है।\nकोई खाता नहीं बदला गया।'
      : 'एक ही ईमेल या फ़ोन वाले ग्राहक खाते नहीं मिले।';
  }
  if (locale === 'ta') {
    if (count === undefined)
      return 'Customers இல் ஒரே மின்னஞ்சல் அல்லது தொலைபேசி எண் உள்ள கணக்குகளைப் பாருங்கள்.\nஒரே எண்ணைப் பலர் பயன்படுத்தலாம். பெயரையும் சரிபாருங்கள்.';
    return count
      ? count +
          ' வாடிக்கையாளர் கணக்குகளில் மின்னஞ்சல் அல்லது தொலைபேசி எண் பொருந்துகிறது.\nஎந்தக் கணக்கும் மாற்றப்படவில்லை.'
      : 'ஒரே மின்னஞ்சல் அல்லது தொலைபேசி எண் உள்ள கணக்குகள் இல்லை.';
  }
}

function matches(question) {
  if (reviewLanguage(question)) return true;
  return (
    /\b(?:customers?|shoppers?|clients?|buyers?)\b/i.test(question) &&
    /\b(?:duplicates?|dupes?|duplicated|listed twice|entered twice|(?:same|matching|shared|share(?:s)? (?:an?|the)) (?:phone|mobile|telephone|e-?mail)s?|repeated accounts?)\b/i.test(
      question
    ) &&
    !/\b(?:bills?|sales?|receipts?|payments?|orders?|purchases?|invoices?|transactions?|products?|items?)\b/i.test(
      question
    )
  );
}

// Exact contact matches are review signals. Never infer a country code, collapse
// email aliases, or join separate groups through an intermediate account.
function contactKeys(person) {
  const keys = [];
  if (typeof person.email === 'string') {
    const email = person.email.trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) keys.push(['Email', email]);
  }
  if (!person.allow_shared_phone && typeof person.phone === 'string') {
    const phone = person.phone.trim().replace(/[\s().-]/g, '');
    if (/^\+?\d{7,15}$/.test(phone) && !/^\+?(\d)\1+$/.test(phone)) keys.push(['Phone', phone]);
  }
  return keys;
}

function accountName(question) {
  const q = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');
  const match =
    /^(?:do (?:i|we) (?:already )?have|have (?:i|we) (?:already )?(?:opened|created|added)|is there(?: already)?) (?:a|an) (?:(?:customer|client) )?account (?:called|named|for) ["“]?([\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .’'&-]{0,99})["”]?$/iu.exec(
      q
    );
  if (
    !match ||
    /\b(?:and then|or|with|across|except|including|whose|yesterday|today|last week|last month|phone|email|password|send|delete|remove|merge|update|change|balance)\b/i.test(
      match[1]
    )
  )
    return null;
  return match[1];
}

async function read(req, question, intent, preference) {
  const scope = { branch_id: String(req.tenantContext.branchId) };
  const reply = (answer) => ({ scope, answer, customer_ids: [], metrics: [], link: '#/customers' });
  if (intent === 'customer_exists') {
    const name = accountName(question);
    if (!name) return reply('Which customer account name should I check?');
    const filter = await customerFilter(req.tenantContext, { name });
    const matches = await req.db
      .collection('customers')
      .find(filter, { projection: { _id: 1 }, maxTimeMS: 10000 })
      .collation({ locale: 'en', strength: 2 })
      .limit(2)
      .toArray();
    if (!matches.length)
      return reply(
        'No visible customer account matches “' + name + '”.\nCheck the spelling in Customers.'
      );
    if (matches.length > 1)
      return reply(
        'Several customer accounts match “' +
          name +
          '”.\nOpen Customers to choose the right record.'
      );
    return reply('I found one customer account named “' + name + '”.');
  }
  if (
    /\b(?:combine|merge|consolidate|deduplicate|dedupe|delete|remove|disable|update|change|send|across|excluding|except|last|yesterday|since|before|after|between|sales?|orders?|invoices?|payments?)\b|\d|@/i.test(
      question
    )
  )
    return reply(
      'I can check current customer accounts for matching emails or phone numbers. No accounts were changed.'
    );
  const phone = /\b(?:phone|mobile|telephone)s?\b/i.test(question);
  const email = /\be-?mails?\b/i.test(question);
  const matchField = phone === email ? 'both' : phone ? 'phone' : 'email';
  const prompts = {
    both: 'Find duplicate customer accounts',
    phone: 'Find duplicate customers by phone',
    email: 'Find duplicate customers by email',
  };
  const suggestions = Object.keys(prompts)
    .filter((key) => key !== matchField)
    .map((key) => prompts[key]);
  const visible = await customerFilter(req.tenantContext, {});
  const people = req.db
    .collection('customers')
    .find(visible, {
      projection: { name: 1, email: 1, phone: 1, allow_shared_phone: 1 },
      maxTimeMS: 15000,
    })
    .sort({ _id: 1 });
  const groups = new Map();
  let count = 0;
  for await (const person of people) {
    const name = typeof person.name === 'string' && person.name.trim();
    if (!name || /^(?:walk[- ]?in(?:[- ]customer)?|guest)$/i.test(name)) continue;
    if (++count > 50000)
      return reply(
        'This directory exceeds the 50,000 account review limit. No partial matches are shown.'
      );
    for (const [kind, key] of contactKeys(person)) {
      if (phone !== email && (kind === 'Phone') !== phone) continue;
      if (!groups.has(key)) groups.set(key, { kind, people: [] });
      groups.get(key).people.push({ id: String(person._id), name });
    }
  }
  const rows = [],
    customerIds = [];
  let number = 0;
  for (const group of groups.values()) {
    if (group.people.length < 2) continue;
    if (rows.length + group.people.length > 500)
      return {
        ...reply('More than 500 matches. Open Customers to review the directory.'),
        matchField,
        suggestions,
      };
    number++;
    for (const person of group.people) {
      rows.push([person.name, 'Group ' + number, group.kind]);
      customerIds.push(person.id);
    }
  }
  const ids = [...new Set(customerIds)];
  const field = phone === email ? 'email or phone' : phone ? 'phone' : 'email';
  const answer = number
    ? 'Review ' +
      ids.length +
      ' customer accounts with matching ' +
      field +
      ' details. No records were changed.'
    : 'No matching ' + field + ' details found among the visible customer accounts.';
  return {
    ...reply(reviewText(question, preference, ids.length) || answer),
    matchField,
    suggestions,
    customer_ids: ids,
    presentation: {
      version: 1,
      title: 'Possible duplicate customers',
      layout: 'visitHistory',
      paginate: true,
      columns: ['Customer', 'Review group', 'Matched on'],
      rows,
      customerIds,
      stats: [
        ['Accounts', ids.length],
        ['Match groups', number],
      ],
      note: 'Open each account in a group to verify identity. Shared phone numbers marked as allowed are ignored. A matching contact alone does not prove these accounts belong to the same person.',
    },
  };
}

module.exports = { accountName, matches, read, reviewText };
