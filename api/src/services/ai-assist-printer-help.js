'use strict';

function identify(question) {
  const device = /\b(print(?:er|ers|ing)?|reprint|receipt|kot|kitchen ticket)\b/i.test(question);
  // "Printed or not" removes a filter from a receipt lookup.
  if (
    device &&
    /\bprinted or not\b/i.test(question) &&
    require('./ai-assist-receipt-language').operation(question) === 'view'
  )
    return null;
  const issue =
    /\b(not|isn.t|won.t|can.t|cannot|unable|fail(?:s|ed|ure)?|problem|issue|troubleshoot|diagnos\w*|offline|stuck|jammed|blank|faded|wrong printer|cut off|cropped|blurry|unreadable|twice|duplicate|sleep|no paper|nothing|test print|test receipt|test printer|printer test|paper out|doesn.t|stopp?ed)\b/i.test(
      question
    );
  if (/\b(?:do not|don.t|never) (?:re)?print\b/i.test(question)) return null;
  if (!device || !issue || /\b(?:not today|not yesterday)\b/i.test(question)) return null;
  if (!/\b(?:print\w*|reprint|paper)\b/i.test(question) && !/\b(?:blank|faded)\b/i.test(question))
    return null;
  return /\b(kot|kitchen)\b/i.test(question) ? 'kitchen' : 'receipt';
}
function guidance(kind, surface, question = '') {
  if (kind === 'kitchen')
    return 'Check the till that sends kitchen tickets. In Kitchen settings, check the outlet, kitchen printer and whether kitchen printing is running. Look for an existing queued ticket before sending another.';
  if (surface === 'mobile')
    return 'Check which printer the mobile app uses. If the order prints through a paired till, open AI Assist on that till and ask it to check the printer. Check the paper, cover and power light before retrying.';
  const symptom = /blank|faded|blurry/i.test(question)
    ? ' Try the feed button and the printer self-test. If the self-test is blank, check the thermal side of the roll.'
    : /cut off|cropped|unreadable/i.test(question)
      ? ' Match the saved paper width to the roll, then compare a sample with the receipt preview.'
      : /duplicate|twice/i.test(question)
        ? ' Check the configured copies and whether two destinations point to the same physical printer.'
        : /sleep|idle/i.test(question)
          ? ' Compare a sample before and after idle. Check USB power saving and the printer’s sleep setting if the device disappears.'
          : '';
  return (
    'Open Printer Settings under Core Settings → Print and check the destination for Sales receipts. Check that the printer has power, the cover is shut and the paper feeds. Use one sample receipt before retrying a customer bill.' +
    symptom
  );
}
module.exports = { identify, guidance };
