'use strict';

const guideIndex = require('./ai-assist-guide-index.json');
const platform = require('./ask-posnic-platform.service');
const catalog = require('./ai-assist-catalog');
const Base = require('../models/base.model');
const pending = require('../utils/order-approval').ORDER_STATE.PENDING;
const languages = require('./ai-assist-languages');
const stop = new Set(
  'a an and are at can do does for from how i in is it me my of on or our please posnic the this to we what where with you'.split(
    ' '
  )
);
function cloudPrompt(state, task) {
  if (state === 'expired')
    return { answer: 'Renew your Cloud subscription to ' + task + '.', cloud_offer: 'renew' };
  if (state === 'community')
    return {
      answer:
        'With Posnic Cloud, you can ' + task + '. Would you like to try Cloud with this shop?',
      cloud_offer: 'signup',
    };
  return { answer: 'Cloud access could not be verified. Check your connection and try again.' };
}
function guides(question) {
  const words = [...new Set(question.toLowerCase().match(/[a-z0-9]+/g) || [])].filter(
    (w) => !stop.has(w)
  );
  if (!words.length) return [];
  return guideIndex
    .map((g) => {
      const title = g.title.toLowerCase().split(/\W+/),
        terms = new Set(g.terms.toLowerCase().split(/\W+/));
      return {
        g,
        score: words.reduce((n, w) => n + (title.includes(w) ? 4 : terms.has(w) ? 1 : 0), 0),
      };
    })
    .filter((r) => r.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ g }) => ({ title: g.title, url: 'https://posnic.com' + g.path }));
}
const pages = [
  [/online orders?|order queue/, 'onlineorders', 'Online orders', 'sales', 'read'],
  [/customers?/, 'customers', 'Customers', 'customer', 'read'],
  [/quotations?|quotes?/, 'quotes', 'Quotations', 'sales', 'read'],
  [/purchase orders?/, 'purchaseorders', 'Purchase orders', 'receiving', 'read'],
  [/suppliers?/, 'suppliers', 'Suppliers', 'supplier', 'read'],
  [/stock counts?|inventory counts?/, 'inventorycounts', 'Inventory counts', 'item', 'read'],
  [/sales history/, 'sales', 'Sales history', 'sales', 'read'],
  [/tax settings/, 'settings/taxmodule', 'Tax settings', 'setting', 'read'],
  [/new sale|checkout/, 'sales/new', 'New sale', 'sales', 'write'],
  [/items?|catalog|inventory/, 'items', 'Items', 'item', 'read'],
];
// Live order counts are outlet-wide, but contain no financial totals.
// Apply the same grants to chat, polling and saved replies.
function canReadOrderCounts(req, prefs) {
  return (
    req.assistAccess.cloud &&
    req.user.access?.sales?.session_filter !== true &&
    require('./ai-assist-operator').allowed(req.user, 'sales', 'read') &&
    platform.capabilityAllowed(prefs, 'help', req.user) &&
    platform.capabilityAllowed(prefs, 'insights', req.user)
  );
}
async function orderStatus(req, prefs) {
  if (!req.assistAccess.cloud)
    catalog.fail('Checking live orders requires Cloud. Open Online orders to check manually.', 403);
  if (!canReadOrderCounts(req, prefs))
    catalog.fail('This operator cannot view the outlet-wide order queue.', 403);
  const scope = catalog.outlet(req);
  const rows = await (
    await Base.getDb()
  )
    .collection('sales')
    .aggregate([
      {
        $match: {
          ...scope,
          $or: [
            { order_state: pending },
            { cancel_requested: true, sale_process: 'KOT' },
            { 'change_requested.at': { $exists: true }, sale_process: 'KOT' },
            { cancel_seen: false, customer_cancelled_at: { $exists: true } },
          ],
        },
      },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          pending: { $sum: { $cond: [{ $eq: ['$order_state', pending] }, 1, 0] } },
        },
      },
    ])
    .toArray();
  const counts = rows[0] || { total: 0, pending: 0 };
  return (
    counts.total +
    ' online ' +
    (counts.total === 1 ? 'order needs' : 'orders need') +
    ' attention at this outlet. Awaiting acceptance: ' +
    counts.pending +
    '.'
  );
}
const restaurantSteps = {
  en: 'Open KOT and select the table or takeaway order. Add the dishes, quantities and kitchen notes, then send the kitchen order ticket (KOT). When the guest is ready to pay, reopen the same order, choose Take Payment, check the total and collect payment. Print the receipt after settlement.',
  ta: 'KOT திரையைத் திறந்து மேசை அல்லது பார்சல் ஆர்டரைத் தேர்ந்தெடுக்கவும். உணவுகள், எண்ணிக்கை, சமையல் குறிப்புகளைச் சேர்த்து KOT-ஐ சமையலறைக்கு அனுப்பவும். பணம் பெறும்போது அதே ஆர்டரைத் திறந்து Take Payment தேர்வு செய்யவும். தொகையைச் சரிபார்த்து பணம் பெற்று ரசீதை அச்சிடவும்.',
  hi: 'KOT खोलकर टेबल या टेकअवे ऑर्डर चुनें। व्यंजन, मात्रा और रसोई के निर्देश जोड़कर KOT रसोई में भेजें। भुगतान के समय वही ऑर्डर खोलें, Take Payment चुनें, कुल राशि जाँचें और भुगतान लेकर रसीद प्रिंट करें।',
  te: 'KOT తెరిచి టేబుల్ లేదా టేక్‌అవే ఆర్డర్ ఎంచుకోండి. వంటకాలు, పరిమాణాలు, సూచనలు జోడించి KOT వంటగదికి పంపండి. చెల్లింపు సమయంలో అదే ఆర్డర్ తెరిచి Take Payment ఎంచుకోండి. మొత్తం తనిఖీ చేసి చెల్లింపు తీసుకుని రసీదు ముద్రించండి.',
  ml: 'KOT തുറന്ന് മേശയോ ടേക്ക്‌അവേ ഓർഡറോ തിരഞ്ഞെടുക്കുക. വിഭവങ്ങളും അളവും നിർദേശങ്ങളും ചേർത്ത് KOT അടുക്കളയിലേക്ക് അയയ്ക്കുക. പണം വാങ്ങുമ്പോൾ അതേ ഓർഡർ തുറന്ന് Take Payment തിരഞ്ഞെടുക്കുക. തുക പരിശോധിച്ച് പണം വാങ്ങി രസീത് പ്രിന്റ് ചെയ്യുക.',
  kn: 'KOT ತೆರೆದು ಟೇಬಲ್ ಅಥವಾ ಟೇಕ್‌ಅವೇ ಆರ್ಡರ್ ಆಯ್ಕೆಮಾಡಿ. ತಿನಿಸು, ಪ್ರಮಾಣ ಮತ್ತು ಸೂಚನೆಗಳನ್ನು ಸೇರಿಸಿ KOT ಅಡುಗೆಮನೆಗೆ ಕಳುಹಿಸಿ. ಪಾವತಿ ಸಮಯದಲ್ಲಿ ಅದೇ ಆರ್ಡರ್ ತೆರೆದು Take Payment ಆಯ್ಕೆಮಾಡಿ. ಮೊತ್ತ ಪರಿಶೀಲಿಸಿ ಪಾವತಿ ಪಡೆದು ರಸೀದಿ ಮುದ್ರಿಸಿ.',
  ar: 'افتح KOT واختر الطاولة أو طلب السفري. أضف الأصناف والكميات وملاحظات المطبخ ثم أرسل تذكرة الطلب إلى المطبخ. عند الدفع افتح الطلب نفسه واختر Take Payment، ثم راجع الإجمالي وحصّل المبلغ واطبع الإيصال.',
  fr: 'Ouvrez KOT et choisissez la table ou la commande à emporter. Ajoutez les plats, les quantités et les consignes, puis envoyez le bon en cuisine. Au moment du paiement, rouvrez la même commande, choisissez Take Payment, vérifiez le total, encaissez et imprimez le reçu.',
  es: 'Abra KOT y seleccione la mesa o el pedido para llevar. Añada los platos, las cantidades y las notas, y envíe la comanda a cocina. Cuando el cliente vaya a pagar, abra el mismo pedido, seleccione Take Payment, revise el total, cobre e imprima el recibo.',
};
function canOpenKot(user) {
  return (
    require('../utils/mobile-pos-access').allowed(user, 'sales', 'read') &&
    user.access?.sales?.read !== false
  );
}
// KOT groups repeat orders by location. Only dine-in locations occupy
// tables, but every unpaid ticket contributes to the outlet total.
function floorSummary({ table_details: locations, takeaway_detail, unassigned_orders }) {
  const tables = locations.filter((row) => row.dine_type !== 'Room').length;
  const takeaway = takeaway_detail?.orders || 0;
  const unassigned = unassigned_orders?.length || 0;
  const tickets = locations.reduce((sum, row) => sum + row.orders, takeaway + unassigned);
  const lines = locations.slice(0, 20).map((row) => {
    const kind = row.dine_type === 'Room' ? 'Room' : 'Table';
    return kind + ' ' + row.table_number + ' · ' + row.orders;
  });
  if (takeaway) lines.push('Takeaway · ' + takeaway);
  if (unassigned) lines.push('Unassigned · ' + unassigned);
  if (locations.length > 20) lines.push('Open KOT for the remaining tables and rooms.');
  const occupancy = tables + (tables === 1 ? ' open table' : ' open tables');
  const kitchen = tickets + (tickets === 1 ? ' open kitchen ticket' : ' open kitchen tickets');
  return ['This outlet has ' + occupancy + ' and ' + kitchen + '.', ...lines].join('\n');
}

function oldestOpenTable(tables) {
  if (!tables.length) return 'There are no tables with open kitchen tickets at this outlet.';
  const timed = tables
    .map((table) => ({ ...table, at: Date.parse(table.since) }))
    .filter((table) => Number.isFinite(table.at));
  if (!timed.length) return 'The open kitchen tickets have no recorded start time to compare.';
  const earliest = timed.reduce((at, table) => Math.min(at, table.at), Infinity);
  const tied = timed.filter((table) => table.at === earliest);
  const names = tied
    .slice(0, 20)
    .map((table) => 'Table ' + table.table_number)
    .join(', ');
  const minutes = Math.max(0, Math.floor((Date.now() - earliest) / 60000));
  return (
    names +
    (tied.length > 20 ? ' and ' + (tied.length - 20) + ' more tables' : '') +
    (tied.length === 1 ? ' has' : ' have') +
    ' the oldest recorded open kitchen ticket (' +
    minutes +
    ' min).' +
    (timed.length < tables.length ? ' Some tables have no recorded start time.' : '')
  );
}
function asksForCheckoutSteps(question) {
  if (
    /\b(?:reports?|history|refunds?|returns?|tax(?:es)?|settings?|discounts?|void|cancel|delete|edit|import|export|quotations?|online|wholesale)\b/i.test(
      question
    )
  )
    return false;
  return /\b(?:how(?: (?:do (?:i|we)|can (?:i|we)|should (?:i|we)|to))?|steps to|help me(?: to)?)\s+(?:sell\b|ring up\b|(?:make|create|record|add|process|complete|enter)\s+(?:(?:a|an|new|cash|counter|retail)\s+)*(?:sales?|bills?|transactions?)\b)/i.test(
    question
  );
}
const { checkoutLanguage } = languages;
async function restaurantAnswer(req, question, prefs, saleRequest) {
  if (!req.assistAccess?.restaurant) return null;
  const text = question.normalize('NFC').trim();
  let detected = languages.salesLanguage(text);
  if (/^comment (?:envoyer une commande en cuisine|encaisser une table)\s*[?.!]?$/i.test(text))
    detected = 'fr';
  if (/^¿?c[oó]mo (?:env[ií]o una comanda a (?:la )?cocina|cobro una mesa)\s*[?.!]?$/i.test(text))
    detected = 'es';
  const how = /\b(how|steps|explain)\b/i.test(question);
  const saleHelp =
    asksForCheckoutSteps(question) ||
    (how &&
      /\b(?:make|create|record|add|enter|complete|process)\s+(?:(?:a|an|new|table|takeaway|kitchen)\s+)*orders?\b(?!\s+(?:report|history))/i.test(
        question
      ));
  const kitchen = /\b(kots?|kitchen order tickets?|table orders?|proceed to bill)\b/i.test(
    question
  );
  const settle =
    /\b(collect|take|receive|settle)\s+(?:(?:the|a|cash|table)\s+)*(?:payment|bill)\b|\b(settle|bill) (?:the )?(?:table|takeaway|take away)\b/i.test(
      question
    );
  const saleFile =
    /\bpdf\b/i.test(question) &&
    /\b(sales?|quotation)\b/i.test(question) &&
    !/\bpurchase\b/i.test(question);
  const newSalePage = /^(?:open|go to|take me to) (?:the )?(?:new sale|checkout)\b/i.test(question);
  const target = question
    .trim()
    .match(
      /^(?:please )?(?:(?:settle|bill|open|show)(?: me)? |(?:collect|receive|take) (?:the )?(?:cash )?payment (?:for|from) )(?:the )?(?:table\s+([\p{L}\p{M}\p{N}_ -]{1,120})|(takeaway|take away)(?:\s+(?:bill|orders?|tickets?))?)[?!.]?$/iu
    );
  const oldest =
    /\btable(?:s)?\b/i.test(question) &&
    /\b(?:longest|oldest)\b/i.test(question) &&
    /\b(?:wait(?:ing|ed)?|open|ticket|kots?)\b/i.test(question);
  const floor =
    oldest ||
    /\b(?:which|list|show|check|how many)\b.*(?:\b(?:open|active|unpaid)\b.*\b(?:tables?|kots?|kitchen tickets?)\b|\b(?:tables?|kots?)\b.*\b(?:open|active|unpaid)\b)/i.test(
      question
    );
  if (
    !detected &&
    !saleHelp &&
    !saleRequest &&
    !settle &&
    !saleFile &&
    !newSalePage &&
    !target &&
    !floor &&
    !(kitchen && (how || /^(?:open|send|add|create|start|show|kot\b)/i.test(question)))
  )
    return null;
  if (!platform.capabilityAllowed(prefs, 'help', req.user))
    catalog.fail('Help is disabled for this operator.', 403);
  const lang = checkoutLanguage(req, prefs, detected);
  const data = { intent: 'help', answer: restaurantSteps[lang] || restaurantSteps.en, guides: [] };
  if (!req.assistAccess.cloud && (detected || saleHelp))
    data.answer += '\n\n' + languages.kitchenTip(lang);
  if (settle && (!lang || lang === 'en'))
    data.answer =
      'Open KOT and select the existing table or takeaway ticket. Choose Take Payment, review the items and total, then collect payment and print the receipt.';
  if (req.assistAccess.cloud) {
    // Sending a guest to the floor uses the same sales read right as the KOT screen.
    const allowed = canOpenKot(req.user);
    if (allowed) data.page = 'kot';
    if (target || floor) {
      if (!allowed || !canReadOrderCounts(req, prefs))
        catalog.fail('Your POS role cannot view the open tickets for this outlet.', 403);
      const scope = catalog.outlet(req);
      const result = await require('./sale.service').getTablesWithActiveOrders(scope.branch_id, {
        licenseId: scope.license,
        unpaidOnly: true,
      });
      if (!result.status)
        catalog.fail('The open KOT list could not be loaded. Open KOT and try again.', 503);
      data.intent = 'kot_status';
      data.kot_lookup = oldest
        ? { kind: 'oldest' }
        : target
          ? target[2]
            ? { kind: 'takeaway' }
            : { kind: 'table', table: target[1] }
          : { kind: 'floor' };
      const tables = result.data.table_details.filter((row) => row.dine_type !== 'Room');
      if (oldest) data.answer = oldestOpenTable(tables);
      else if (target) {
        const takeaway = !!target[2];
        let label = target[1],
          ticket = result.data.takeaway_detail;
        if (!takeaway) {
          const { configuredTable } = require('./ai-assist-kitchen');
          let configured = await configuredTable(req, label);
          // Prefer the entire table name, including names that end in "Orders".
          if (
            !configured &&
            !tables.some((row) => row.table_number.toLowerCase() === label.toLowerCase())
          ) {
            const short = label.replace(/ (?:bill|orders?|tickets?)$/i, '');
            if (short !== label) {
              label = short;
              configured = await configuredTable(req, label);
            }
          }
          if (configured) label = String(configured.tableorder_value);
          ticket = tables.find((row) => row.table_number === label);
          if (!configured && !ticket) {
            const matching = tables.filter(
              (row) => row.table_number.toLowerCase() === label.toLowerCase()
            );
            if (matching.length > 1)
              catalog.fail('Choose the exact table name shown on the KOT screen.');
            ticket = matching[0];
            const number = require('./ai-assist-order-lines').spokenNumber(label);
            if (!ticket && number !== undefined)
              ticket = tables.find((row) => row.table_number === String(number));
          }
          if (ticket) label = ticket.table_number;
          data.kot_lookup = { kind: 'table', table: label };
        }
        const name = takeaway ? 'takeaway' : 'table ' + label;
        if (ticket) {
          data.kot_table = takeaway ? 'TA' : ticket.table_number;
          const openOrder =
            req.body?.client?.surface === 'mobile'
              ? ' On the till, open the order in KOT to review it.'
              : ' Open the order in KOT to review it.';
          data.answer =
            'There ' +
            (ticket.orders === 1 ? 'is 1 open KOT' : 'are ' + ticket.orders + ' open KOTs') +
            ' for ' +
            name +
            '.' +
            openOrder +
            (settle ? ' Choose Take Payment when the guest is ready to pay.' : '');
        } else
          data.answer =
            'There is no open KOT for ' +
            name +
            ' at this outlet. Check the table or takeaway order in KOT before collecting payment.';
      } else {
        data.answer = floorSummary(result.data);
      }
    }
  } else if (!detected && (floor || target || (!how && (saleRequest || settle || kitchen)))) {
    if (floor || target)
      data.answer =
        'Open KOT to see the tables and takeaway orders with unpaid kitchen tickets. Choose the existing order and use Take Payment when it is ready for payment.';
    if (req.assistAccess.state === 'community') data.cloud_offer = 'signup';
    if (req.assistAccess.state === 'expired') data.cloud_offer = 'renew';
  }
  data.conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, data.conversation_id, 'assistant', data);
  return data;
}
const discountScopes = {
  'this sale only': 'bill',
  'reusable coupon': 'coupon',
  'item defaults': 'items',
};
async function discountRequest(req, question, prefs) {
  const {
    text,
    rate: requestedRate,
    scope: requestedScope,
  } = require('./ai-assist-discount-scope').scopeOfDiscount(question);
  const command =
    /^(?:(?:please|can you|could you)\s+)*(?:add|apply|give|set|take)\b/.test(text) &&
    /\b(?:discount|off)\b/.test(text) &&
    // Taking a line off the menu is a catalogue action, even without a SKU label.
    (requestedRate !== undefined || !/^take\b.*\boff (?:sale|the menu|the till)\b/.test(text));
  let rate, scope;
  if (command || requestedScope) {
    if (requestedRate === undefined)
      return {
        intent: 'help',
        answer: 'What percentage should I use? For example, “Apply a 10% discount to this sale”.',
      };
    rate = requestedRate;
    if (rate <= 0 || rate > 100)
      return { intent: 'help', answer: 'Enter a discount greater than 0% and at most 100%.' };
    if (/\b(?:this|current|whole|entire) (?:sale|cart|bill|basket)\b/.test(text)) scope = 'bill';
    if (/\bcoupon\b/.test(text)) scope = 'coupon';
    if (requestedScope) scope = requestedScope;
    if (/\b(?:except|excluding|only if|category|until|starting|tomorrow|weekend)\b/.test(text))
      return {
        intent: 'help',
        answer:
          'This request includes a restriction. The bulk item discount supports all eligible items at this outlet. For a limited offer, configure the eligible items or validity before saving.',
      };
    // A menu-wide offer may mean one bill, a coupon or future item prices.
    if (
      !scope &&
      !/\b(?:all|every|each)\b/.test(text) &&
      !/\boff (?:the |our )?(?:entire |whole )?menu$/.test(text)
    )
      return null;
  } else {
    if (!Object.hasOwn(discountScopes, text)) return null;
    const previous = await platform.previousAnswer(req, req.body.conversation_id);
    if (!previous?.discount_choices) return null;
    rate = previous.discount_rate;
    scope = discountScopes[text];
  }
  if (!platform.capabilityAllowed(prefs, 'help', req.user))
    catalog.fail('Help is disabled for this operator.', 403);
  const data = { intent: 'guided_help' };
  if (scope === 'guide') {
    catalog.right(req, 'item', 'read');
    data.page = 'items';
    data.answer =
      'Open Items to check current discounts. To set ' +
      rate +
      '% for future sales, ask “Apply a ' +
      rate +
      '% discount to all items”. Review the eligible items at this outlet before approving. Items with existing discounts are excluded. For a temporary offer, use a coupon instead.';
    const language =
      prefs.response_language && prefs.response_language !== 'auto'
        ? prefs.response_language
        : /[\u0900-\u097f]/u.test(question)
          ? 'hi'
          : /[\u0b80-\u0bff]/u.test(question)
            ? 'ta'
            : 'en';
    if (language === 'hi')
      data.answer =
        'Items खोलकर मौजूदा छूट देखें। भविष्य की बिक्री के लिए “पूरी दुकान पर ' +
        rate +
        '% छूट लगाएं” लिखें। मंज़ूरी से पहले इस दुकान के पात्र आइटम देखें। जिन पर पहले से छूट है वे नहीं बदलेंगे। सीमित समय के लिए कूपन इस्तेमाल करें।';
    if (language === 'ta')
      data.answer =
        'Items பக்கத்தில் தற்போதைய தள்ளுபடிகளைப் பார்க்கவும். இனி வரும் விற்பனைக்கு “அனைத்து பொருட்களுக்கும் ' +
        rate +
        '% தள்ளுபடி அமைக்கவும்” எனக் கேளுங்கள். ஒப்புதல் அளிக்கும் முன் இந்தக் கிளையில் தகுதியான பொருட்களைச் சரிபார்க்கவும். ஏற்கெனவே தள்ளுபடி உள்ள பொருட்கள் மாறாது. குறிப்பிட்ட காலத்திற்கு மட்டும் கூப்பனைப் பயன்படுத்தவும்.';
    if (req.assistAccess.cloud)
      data.suggestions = [
        language === 'hi'
          ? 'पूरी दुकान पर ' + rate + '% छूट लगाएं'
          : language === 'ta'
            ? 'அனைத்து பொருட்களுக்கும் ' + rate + '% தள்ளுபடி அமைக்கவும்'
            : 'Apply a ' + rate + '% discount to all items',
      ];
  } else if (!req.assistAccess.cloud) {
    Object.assign(data, cloudPrompt(req.assistAccess.state, 'open discount workflows from chat'));
    data.answer =
      (scope === 'items'
        ? 'Open Items to review item discounts. The requested percentage is '
        : 'For one bill, choose Add discount on New Sale, select %, and enter ') +
      rate +
      '. ' +
      data.answer;
  } else if (!scope) {
    Object.assign(data, {
      discount_choices: true,
      discount_rate: rate,
      answer:
        'Where should the ' +
        rate +
        '% discount apply? Choose this sale for a one-time bill discount, a coupon for repeat use, or item defaults for future sales.',
    });
  } else if (scope === 'items') {
    const conversation = await platform.saveMessage(req, req.body.conversation_id, 'user', {
      question,
    });
    catalog.right(req, 'item', 'read');
    let review;
    try {
      review = await catalog.reviewDiscount(req, rate, conversation);
    } catch (err) {
      if (err.statusCode !== 403) throw err;
      review = {
        intent: 'guided_help',
        conversation_id: conversation,
        answer:
          'Open Items to review the catalog. Applying discounts requires item editing access and write access in AI Assist.',
      };
    }
    review.page = 'items';
    await platform.saveMessage(req, conversation, 'assistant', review);
    return review;
  } else {
    const options = {
      bill: [
        'sales',
        'write',
        'sales/new',
        'On New Sale, choose Add discount, select %, and enter ' +
          rate +
          '. Review the bill total before payment.',
      ],
      coupon: [
        'branch',
        'write',
        'settings/marketingmodule',
        'In Marketing, open Coupons and choose New coupon. Set the type to percentage and enter ' +
          rate +
          '. Choose a code and validity before saving. Cashiers apply the code at checkout.',
      ],
    };
    const [module, verb, page, answer] = options[scope];
    catalog.right(req, module, verb);
    Object.assign(data, { page, answer });
  }
  data.conversation_id = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  await platform.saveMessage(req, data.conversation_id, 'assistant', data);
  return data;
}
async function answer(req, question, prefs) {
  const discount = await discountRequest(req, question, prefs);
  if (discount) return discount;
  const q = question.toLowerCase();
  const mobile = req.body?.client?.surface === 'mobile';
  const detected = languages.salesLanguage(q);
  const saleHelp = detected || asksForCheckoutSteps(q);
  const page = pages.find(([pattern]) => pattern.test(q));
  const navigation =
    page &&
    /\b(open(?!\s+(?:balances?|receivables?|payables?)\b)|navigate|take me|go to|show me the .*page)\b/.test(
      q
    );
  const lookup =
    !/purchase order/.test(q) &&
    /\b(orders?|queue)\b/.test(q) &&
    /\b(new|pending|waiting|check|incoming|refresh|latest)\b/.test(q);
  const chooseFile = /\b(open|choose|select|upload|attach) (?:a |an |my |the )?file\b/.test(q);
  const bulkPrices =
    /\b(bulk|batch|csv|xlsx|spreadsheet|excel)\b/.test(q) && /\b(prices?|pricing)\b/.test(q);
  const scannedOrderHelp =
    /^(?:how\b|can (?:i|we)\b|steps to\b)/.test(q.trim()) &&
    /\b(?:scanned|scan|photos?|images?|pdfs?)\b/.test(q) &&
    /\b(?:orders?|sales?|purchases?|invoices?|quotations?)\b/.test(q) &&
    !/\b(?:barcodes?|reports?|history)\b/.test(q);
  const invoicePhoto =
    /\b(?:import|extract|add|create|load|bring in)\b/.test(q) &&
    /\b(?:products?|items?|skus?)\b/.test(q) &&
    /\b(?:invoices?|bills?|receipts?)\b/.test(q) &&
    (/\b(?:photos?|pics?|pictures?|images?|scans?|scanned|jpg|png)\b/.test(q) ||
      (/\b(?:supplier|vendor|purchase) (?:invoices?|bills?)\b/.test(q) &&
        /\b(?:read|extract|attached|from (?:this |the |my |our |a )?(?:vendor|supplier|purchase))\b/.test(
          q
        ))) &&
    !/\b(?:pdfs?|xlsx|csv|excel|spreadsheet|never|not|don't|without|cancel|gallery)\b/.test(q);
  const supplierItems =
    /\b(?:create|add|load|import|bring in)\b.*\b(?:products?|items?|skus?)\b.*\bfrom\b.*\b(?:catalogues?|catalogs?|price lists?|uploaded files?)\b/.test(
      q
    );
  const file =
    invoicePhoto ||
    supplierItems ||
    chooseFile ||
    scannedOrderHelp ||
    bulkPrices ||
    /\b(import|spreadsheet|excel|xlsx|csv|pdf|upload)\b/.test(q) ||
    (/(\battach\b|\badd\b|\bselect\b|\bchoose\b|\breplace\b)/.test(q) &&
      /\b(?:photos?|pictures?|images?)\b/.test(q)) ||
    /^(?:photos?|pictures?|images?)[?.!]*$/.test(q.trim());
  const stuck =
    /\b(stuck|not helpful|didn.t help|not satisfied|contact support|talk to support|still.*work)\b/.test(
      q
    );
  const recordHelp = languages.salesRecordHelp(question, prefs.response_language);
  const reprintHelp =
    /\bhow (?:do i|can i|do we|to) (?:reprint|print (?:a |another )?copy of)\b/.test(q) &&
    /\b(receipt|bill)\b/.test(q) &&
    !/\b(purchase|supplier|kitchen|kot)\b/.test(q);
  const taxHelp =
    ['auto', 'en'].includes(prefs.response_language || 'auto') &&
    /^(?:how (?:do (?:i|we)|can (?:i|we)|to)|steps to) (?:add|create|set up) (?:(?:an? )?(?:new )?)(?:tax(?: rate)?|gst rate|vat rate)[?.!]*$/i.test(
      q.trim()
    );
  if (
    !taxHelp &&
    !stuck &&
    !file &&
    !lookup &&
    !navigation &&
    !saleHelp &&
    !recordHelp &&
    !reprintHelp
  )
    return null;
  if (!platform.capabilityAllowed(prefs, 'help', req.user))
    catalog.fail('Help is disabled for this operator.', 403);
  const data = { intent: 'guided_help', guides: guides(question) };
  if (recordHelp) return { intent: 'help', guides: [], answer: recordHelp };
  if (reprintHelp)
    return {
      intent: 'help',
      guides: [],
      answer: mobile
        ? 'Open Receipts on your POS app and select the saved sale. Check the receipt number and total. If it has already been printed, select Allow another copy, then tap Print.'
        : 'Open Sales History, select the date of the original sale and find the bill. Check its receipt number and total. Open Share and choose the receipt print option for your printer. Your role needs receipt reprint permission.',
    };
  const language = saleHelp ? checkoutLanguage(req, prefs, detected) : prefs.response_language;
  if (taxHelp) {
    data.intent = 'help';
    data.guides = [];
    data.answer =
      'Open Manage → Tax → Tax Rates and check whether the rate already exists. Select New, enter the tax name and its approved percentage in Value, then select Save. Check the new row to verify the percentage.';
  } else if (saleHelp && !scannedOrderHelp) {
    data.intent = 'help';
    data.answer =
      languages.saleAnswer(language) ||
      'Open New Sale. Scan the barcode or find the item. Check the quantity and total.\nChoose Pay and the payment method. For cash, enter the amount received. Complete the sale and print the receipt if needed.';
    if (mobile) {
      const locale =
        typeof req.body.client.locale === 'string'
          ? req.body.client.locale.toLowerCase().split(/[-_]/)[0]
          : 'en';
      let custom = {};
      if (req.handsetDevice && require('./mobile-pos').allowed(req.user, 'sales')) {
        const { WordingProfiles, resolveBundle } = require('./wording-profiles');
        const profiles = new WordingProfiles(
          req.db.collection('settings'),
          req.tenantContext.licenseId
        );
        custom = resolveBundle(
          await profiles.read(),
          String(req.tenantContext.branchId),
          locale,
          profiles.labels
        ).sourceValues;
      }
      data.answer = languages.handsetSaleAnswer(language, locale, custom);
    }
    if (!req.assistAccess.cloud)
      data.answer +=
        (language === 'en' && !mobile ? '\n' : '\n\n') +
        (mobile && language === 'en'
          ? 'Tip: In Cloud AI Assist you can type a sale, dictate it, or attach a written order for review.'
          : languages.saleTip(language));
    data.guides = [];
  } else if (stuck) {
    data.answer = mobile
      ? 'Open AI Assist settings, choose Contact support, enter your reply email and describe the issue. Send the request to get a support reference.'
      : 'Open Help & feedback below to contact Posnic support.';
    data.tool = 'support';
  } else if (lookup && !/\bhow\b/.test(q)) {
    data.guides = [];
    if (req.assistAccess.cloud) {
      data.answer = await orderStatus(req, prefs);
      data.page = 'onlineorders';
      data.refresh = true;
    } else {
      Object.assign(data, cloudPrompt(req.assistAccess.state, 'check incoming orders in chat'));
      data.answer = 'Open Online orders to review the queue. ' + data.answer;
    }
  } else if (
    file &&
    !scannedOrderHelp &&
    !/\bpdf\b/.test(q) &&
    /\b(customers?|suppliers?|purchase orders?)\b/.test(q) &&
    !/\b(items?|products?|catalogues?|catalogs?)\b/.test(q)
  ) {
    data.answer =
      'The chat importer supports items and item prices. Which records do you need to import, and which columns does your file contain?';
  } else if (file) {
    if (invoicePhoto) {
      data.guides = [];
      data.answer = mobile
        ? 'Open AI Assist on the web or desktop and attach a JPG or PNG supplier invoice.'
        : 'Attach a JPG or PNG supplier invoice.';
      data.answer +=
        '\nChoose Import invoice products, check each SKU and price, then select Review products. Only new items are added. Receive stock separately.';
      if (!mobile) data.tool = 'attach';
    } else if (scannedOrderHelp) {
      const action = req.assistAccess.restaurant ? 'Kitchen order' : 'Cash sale';
      data.answer =
        'In AI Assist select +, attach the photo or PDF, then choose ' +
        action +
        ' for a customer order or Purchase order for a supplier invoice. Choose Scan locally and check the text against the original. ' +
        'Use quantity x item name or SKU for each row. Include @ unit cost for a purchase. Choose Use text without AI, correct any missing rows, then Review item lines in POS. ' +
        (req.assistAccess.restaurant
          ? 'Send the reviewed dishes to KOT before taking payment.'
          : 'Confirm a retail sale only after receiving payment.');
      data.tool = 'pdf';
    } else if (/\bpdf\b/.test(q) && /\b(sales?|purchases?|orders?|quotations?)\b/.test(q)) {
      data.answer =
        'Choose your PDF, then select Sales quotation or Purchase order. Review the quantities and prices before saving the draft.';
      data.tool = 'pdf';
    } else if (bulkPrices) {
      data.answer =
        'Upload a CSV or XLSX with two columns: itemid and selling_price. Use one exact SKU per row. Review each old and new selling price, then approve the update.';
      data.tool = 'sheet';
      data.priceTemplate = true;
    } else if (chooseFile) {
      data.answer = 'Use + to choose a file from this device.';
      data.tool = 'attach';
    } else if (/photo|picture|image/.test(q)) {
      data.answer = 'Choose a photo, enter the item name or SKU, then review the gallery change.';
      data.tool = 'photo';
    } else if (/pdf/.test(q)) {
      data.answer = 'Choose a PDF to read its text in this conversation.';
      data.tool = 'pdf';
    } else {
      data.answer =
        'Choose a CSV or XLSX in the Items template, then select Review 18 item import columns.\nCheck stock and prices for new and matching items before choosing Approve import.';
      data.tool = 'sheet';
    }
    if (mobile && req.assistAccess.cloud && data.tool === 'sheet') {
      data.answer = bulkPrices
        ? 'Tap + and choose a CSV with itemid and selling_price. Choose Review SKU and selling price, check each old and new price, then tap Save.'
        : 'Use the 18-column Items CSV template from Inventory → Items → Import. Tap +, choose the CSV, then tap Review item import. Check how many items will be created or updated before tapping Save. An import can change prices and stock quantities.';
      if (req.body.client.local_xlsx === true) {
        data.answer = bulkPrices
          ? 'Tap +, choose Attach file and select a CSV or XLSX with itemid and selling_price. Choose Review SKU and selling price, check each old and new price, then tap Save.'
          : 'Use the 18-column Items template. Tap +, choose Attach file and select the CSV or XLSX. Tap Review item import, check how many items will be created or updated, then tap Save. An import can change prices and stock quantities.';
        if (/excel|xlsx/.test(q))
          data.answer +=
            ' For Excel use one worksheet with plain values and store formatted SKUs as text.';
      } else if (/excel|xlsx/.test(q))
        data.answer = 'Export the worksheet as UTF-8 CSV first. ' + data.answer;
    }
    if (mobile && req.assistAccess.cloud && data.tool === 'attach')
      data.answer =
        'Tap +, then choose Attach file for a CSV or a text document, or Choose a photo for an item gallery. Text documents open on the device. For retail cash orders, check the quantity and SKU lines before choosing Review cash sale.';
    if (mobile && req.assistAccess.cloud && data.tool === 'pdf') {
      if (req.body.client.local_pdf === true) {
        data.answer =
          'Tap +, choose Attach file and select an unlocked PDF (up to 6 MB and 12 pages). AI Assist reads it on this device. Check the extracted text before using any item lines.';
        if (/purchase|quotation/.test(q))
          data.answer +=
            ' For a purchase order, enter each quantity, SKU and unit cost (2 x SKU @ 45). Choose Review purchase order, check each supplier and total, then Save. For a retail quotation, enter quantity and SKU, choose Review quotation, then Save.';
        else if (!req.assistAccess.restaurant)
          data.answer +=
            ' For a retail cash order, edit the quantity and SKU lines, choose Review cash sale, then confirm Cash received after payment.';
      } else
        data.answer =
          'Open AI Assist in the POS web or desktop app and choose the PDF there. ' + data.answer;
      delete data.tool;
    }
    if (!req.assistAccess.cloud) {
      data.answer = invoicePhoto
        ? 'In Inventory → Items, check each invoice SKU and add missing items.\nReceive the delivery separately to update stock. Invoice photos require Cloud.'
        : scannedOrderHelp
          ? 'Read the quantities from the order and enter the items in ' +
            (req.assistAccess.restaurant
              ? 'KOT for a restaurant order'
              : 'New Sale for a retail sale') +
            ' or Purchase Orders for a supplier invoice. Check each quantity and price before saving.'
          : data.tool === 'sheet'
            ? 'Inventory → Items → Import → Download CSV Sample.\nCheck stock and prices before importing the CSV. Matches can overwrite both.'
            : 'To work with a file in chat, choose it from your device using + in Cloud.';
      if (!invoicePhoto && data.tool !== 'sheet')
        data.answer += ' Chat attachments are available with Cloud.';
      delete data.tool;
      if (req.assistAccess.state === 'community') data.cloud_offer = 'signup';
      if (req.assistAccess.state === 'expired') data.cloud_offer = 'renew';
    }
  } else if (navigation) {
    if (req.assistAccess.cloud) {
      catalog.right(req, page[3], page[4]);
      data.page = page[1];
    }
    data.answer = req.assistAccess.cloud
      ? 'Open ' + page[2] + ' at your current outlet.'
      : 'Find ' + page[2] + ' in your POS menu. Guided navigation is available with Cloud.';
  } else return null;
  // A staff-authored FAQ may replace procedural help. Entitlements, actions and live shop answers stay on their own paths.
  if (
    !stuck &&
    !navigation &&
    !data.page &&
    (taxHelp || saleHelp || file) &&
    /^\s*(how|where|what|can I)\b/i.test(question)
  ) {
    const faq = await require('./ai-assist-beta').publishedKnowledge(question, {
      ...prefs,
      response_language: language,
    });
    if (faq) {
      Object.assign(data, faq, { guides: [] });
      if (saleHelp && !scannedOrderHelp && !req.assistAccess.cloud)
        data.answer += '\n\n' + languages.saleTip('en');
    }
  }
  const conversation = await platform.saveMessage(req, req.body.conversation_id, 'user', {
    question,
  });
  data.conversation_id = conversation;
  await platform.saveMessage(req, conversation, 'assistant', data);
  return data;
}
module.exports = {
  answer,
  guides,
  canReadOrderCounts,
  orderStatus,
  restaurantAnswer,
  canOpenKot,
  cloudPrompt,
};
