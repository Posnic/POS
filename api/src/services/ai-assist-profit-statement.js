'use strict';

const statement = /\b(?:profit and loss|income statement|p\s*(?:&|\/|\band\b)\s*l|pnl)\b/i;

function matches(question) {
  return (
    statement.test(question) &&
    !/\b(?:prices?|rates?|sku|products?|items?|customers?|suppliers?|employees?|stock|barcode|discount|sell|buy|sold|units?|cost of|called|named)\b/i.test(
      question
    )
  );
}

function recurring(question) {
  return matches(question) && /\b(?:every|each|once (?:a|per))\b/i.test(question);
}

function scheduleRequest(question) {
  return recurring(question) || (matches(question) && /\bprepare\b/i.test(question));
}

function unsupportedPeriod(question) {
  return /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|quarter\w*|fiscal|since|between|months|years|days|weeks|20\d\d|\d+[/-]\d+)\b/i.test(
    question.replace(/^may i\b/i, '')
  );
}

module.exports = { matches, recurring, scheduleRequest, unsupportedPeriod };
