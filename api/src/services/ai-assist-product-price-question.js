'use strict';

// Keep names, counts and dates intact so the caller can distinguish a new
// quote from a follow-up about the active item or bill.
function customerPayOrder(text) {
  return text.replace(
    /^(?:(?:what|how much) (?:the |a )?customer (?:(?:will|would|should) pay|pays)|(?:the |a )?customer (?:will|would|should) pay how much)(?= |[?!.]|$)/i,
    'how much will the customer pay'
  );
}

// These questions read the current item price. Keep receipt tax, tax
// collection reports, edits and historical periods with their own tools.
function productPriceQuestion(input) {
  let text = input
    .replace(/\s+/g, ' ')
    .replace(/^please /i, '')
    .replace(/^what (tax|gst|vat)(?: rate)? is (?:set )?(?:on|for) /i, 'what $1 is on ')
    .replace(/^what[’']?s /i, 'what is ');
  if (
    /^(?:how much|what) (?:will|does|would) (?:the )?customer pay(?: for (?:it|this|that))?$/i.test(
      text
    )
  )
    return 'How much for it including tax';
  // Normalize only the lead-in. Keep the full product, quantity and any
  // qualifiers for the same report exclusions and tax calculation below.
  text = customerPayOrder(text).replace(
    /^(?:what|how much) (?:will|would|does|should) (?:the |a )?customer pay for (?=\S)/i,
    'how much do i collect for '
  );
  const units =
    /^what (?:would|will|does) ([1-9]\d{0,3}(?:\.\d{1,3})?) (?:cost|come to)(?: (?:including|with|after|plus) (?:tax|gst|vat))?$/i.exec(
      text
    );
  if (units) return 'How much for ' + units[1] + ' of them including tax';
  if (
    /\b(?:sales?|bills?|orders?|purchases?|receipts?|refunds?|revenue|collected|invoices?|transactions?|expenses?|today|yesterday|tomorrow|month|week|year|quarter|branch|outlet|customers?|supplier|balance|payment|owed|paid|change|set|update|remove|apply to all)\b/i.test(
      text
    )
  )
    return;
  // A selling price can exclude tax. Show the catalog basis and the payable total.
  const selling =
    (!/^(?:(?:what is |show (?:me )?)?(?:(?:its|the) )?(?:final|selling|retail|purchase|cost|tax|gst|vat) (?:price|rate)|how |what is (?:the )?(?:price|rate) )/i.test(
      text
    ) &&
      /^(?:what is |show (?:me )?)?(?:the )?(.+?) (?:price|rate) (?:with|including|incl\.?|after) (?:tax|gst|vat)$/i.exec(
        text
      )) ||
    /^(?:(?:what(?:['’]?s| is)|show(?: me)?|check) (?:the )?)?(?:selling|retail) price (?:of|for) (.+?)(?: (?:with|including) (?:tax|gst|vat))?$/i.exec(
      text
    );
  const rate =
    /^(?:(?:what is (?:the )?)?(?:tax|gst|vat)(?: rate| amount)? (?:on|for)|what (?:tax|gst|vat) is on|how much (?:is )?(?:the )?(?:tax|gst|vat)(?: amount)? (?:on|for|is in)|what (?:tax|gst|vat)(?: rate)? did you (?:apply|use|charge) (?:on|to|for)) (.+)$/i.exec(
      text
    );
  const basis =
    /^(?:is )?(.+?)(?: price)? (?:tax|gst|vat) included or extra$/i.exec(text) ||
    /^(?:is )?(?:tax|gst|vat) included or extra (?:for|on) (.+)$/i.exec(text) ||
    /^is (.+?)(?: price)? (?:inclusive or exclusive|exclusive or inclusive) of (?:tax|gst|vat)$/i.exec(
      text
    );
  const included =
    /^is (?:tax|gst|vat) included in (.+?)(?:[’\x27]s)? (?:selling )?price$/i.exec(text) ||
    /^(?:does (?:the price of )?(.+?) include (?:tax|gst|vat)|is (?:the )?(?:tax|gst|vat) included (?:on|for|in the price of) (.+)|is (.+?) (?:inclusive|exclusive) of (?:tax|gst|vat))$/i.exec(
      text
    );
  const relative =
    /^(?:what (?:selling )?(?:price|rate) did you (?:add|save|enter|set) (?:it|that|this)(?: at| for)?|how much did you (?:add|save|enter) (?:it|that|this) for)$/i.test(
      text
    ) ||
    /^is (?:gst|tax|vat) included or extra$/i.test(text) ||
    /^(?:what(?:'s| is) (?:its|that item's) (?:retail|selling|sale) price|is (?:it|this|that|the price) (?:inclusive or exclusive|exclusive or inclusive)(?: of (?:tax|gst|vat))?)$/i.test(
      text
    ) ||
    /^(?:(?:how much|price) (?:with|including|after|plus) (?:tax|gst|vat)(?: now)?|how much(?: is (?:it|that|this))? now)$/i.test(
      text
    ) ||
    /^(?:what (?:tax|gst|vat)(?: rate)? did you (?:apply|use)|what(?:'s| is) (?:its|that item's) (?:tax|gst|vat)(?: rate| amount)?|is (?:the )?(?:tax|gst|vat) included(?: in (?:that|this|the|its) price)?|does (?:that|this|the|its) price include (?:tax|gst|vat)|is (?:it|that|this|the price|that price) (?:inclusive|exclusive) of (?:tax|gst|vat))$/i.test(
      text
    );
  const final =
    /^(?:(?:what is )?(?:(?:its|the) )?final (?:price|rate)(?: (?:for|of) (.+?))?|how much do (?:i|we) collect for (.+?))(?: (?:with|including|incl\.?|after) (?:tax|gst|vat))?$/i.exec(
      text
    );
  const quoted =
    /^is (.+?) (?:₹|rs\.? ?|inr )?(\d+(?:\.\d+)?)(?: ?rs)? (?:with|including) (?:gst|tax|vat) or (?:before|plus|excluding) (?:gst|tax|vat)$/i.exec(
      text
    );
  if (!relative && !rate && !final && !selling && !included && !basis && !quoted) return;
  let target = relative
    ? 'it'
    : selling?.[1] ||
      rate?.[1] ||
      final?.[1] ||
      final?.[2] ||
      basis?.[1] ||
      included?.[1] ||
      included?.[2] ||
      included?.[3] ||
      quoted?.[1] ||
      'it';
  if (
    /^(?:the |my |our )?(?:store|shop|business|day|total|income|turnover|last)(?: |$)/i.test(target)
  )
    return;
  // A tax report period or a shop-wide question is not an item reference.
  if (
    (rate || basis) &&
    /^(?:all|every|items|products|last|previous|current|since|between|daily|monthly|yearly|days?|weeks?|months?|years?|quarters?)\b|^(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|20\d\d)(?:$|[ ,/-]+\d)|^\d+[/-]\d/i.test(
      target
    )
  )
    return;
  if (/^(?:that|this|the) (?:price|item|product)$/i.test(target)) target = 'it';
  // An unmarked number may be a product code. Only infer units from a
  // spoken quantity or a question explicitly asking how much to collect.
  if (
    final?.[2] &&
    /^(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)$/i.test(target)
  )
    target += ' of them';
  return 'How much for ' + target + ' including tax';
}

// Only consider bare counts after the normal product code lookup has failed.
function possibleCount(text) {
  return /^(?:what(?:'s| is) (?:the )?(?:price|total|cost)|how much(?: (?:tax|gst|vat))?) for ([1-9]\d{0,3}(?:\.\d{1,3})?)(?: (?:including|with|after|plus) (?:tax|gst|vat))?$/i.exec(
    text
  )?.[1];
}

function explain(line, format, tax, total) {
  const unit = format(line.unit_price);
  const rate = line.tax_value;
  const basis = rate
    ? line.tax_type === 'exclusive'
      ? unit + ' plus ' + rate + '% tax'
      : unit + ' including ' + rate + '% tax'
    : unit + ' with no tax';
  return (
    (line.qty === 1 ? '' : line.qty + ' × ') +
    line.item_name +
    ' · ' +
    basis +
    (line.qty === 1 ? '' : ' each') +
    '.\nTax ' +
    format(tax) +
    ' · Total ' +
    total +
    '.'
  );
}
// Resolve short tax questions only when the last answer identifies an item or quote.
function contextualTax(text) {
  const phrase = text.trim().replace(/\s+/g, ' ');
  return /^(?:(?:how much (?:is )?|what is )?(?:the )?(?:tax|gst|vat) (?:alone|only)|how much (?:tax|gst|vat)(?: (?:am i|are we) charging)?|(?:tax|gst|vat) (?:how much|break ?(?:up|down))|what (?:tax|gst|vat) did you charge)$/i.test(
    phrase
  );
}

function taxFollowUp(text) {
  if (
    /^what (?:tax|gst|vat)(?: rate)? (?:was (?:used|applied|added)|did you (?:use|apply|add))$/i.test(
      text.trim().replace(/\s+/g, ' ')
    )
  )
    return true;
  return /^(?:what about|how about|and) (?:its |the )?(?:tax|gst|vat)(?: amount| rate)?$/i.test(
    text.replace(/\s+/g, ' ')
  );
}

function payableFollowUp(text) {
  // Only unqualified questions about the displayed amount. Named accounts,
  // payment instructions and historic sales belong to other workflows.
  const amount = text
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^(?:and|so) /i, '')
    .replace(/[?.!]+$/, '')
    .replace(/ (?:please|pls)$/i, '');
  if (
    /^(?:(?:what(?:['’]?s| is) )?(?:the )?final (?:amt|amount)|(?:tax|gst|vat) (?:incl\.?|included) how much)$/i.test(
      amount
    ) ||
    /^(?:the |a )?customer pays? how much$/i.test(amount) ||
    /^how much (?:do|should|will|would) (?:i|we) (?:collect|charge)(?: (?:from )?(?:the |a )?customer)?$/i.test(
      amount
    )
  )
    return true;
  return /^(?:how much|what) (?:(?:will|would|does|should) )?(?:the |a )?customer (?:pays?|has to pay|needs to pay)(?: (?:after|including|with) (?:tax|gst|vat))?(?: right now| now| please| pls)?[?.!]*$/i.test(
    customerPayOrder(
      text
        .trim()
        .replace(/\s+/g, ' ')
        .replace(/^(?:and|so) /i, '')
    )
  );
}
module.exports = {
  customerPayOrder,
  productPriceQuestion,
  possibleCount,
  explain,
  contextualTax,
  taxFollowUp,
  payableFollowUp,
};
