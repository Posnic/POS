'use strict';

// Resolve the subject independently of the verb. Keep the original case of
// receipt numbers and product text, which can be meaningful to the till.
const personal = /\bmy\s+(?:(?:entire|whole)\s+)?(?:last|latest|previous|most recent)\b|\b(?:bill|receipt|sale|invoice|transaction|checkout) (?:that )?i just (?:rang up|sold|made|issued|recorded|completed)\b/i;
const damaged = /\b(?:damaged|broken|defective|faulty|spoiled|expired)\b/i;
const target = /^(?:(the|my) )?(?:(?:whole|entire) )?(last|latest|previous|most recent|this|that) (?:sales?|bills?|receipts?|invoices?|checkout|transaction|ticket)$/i;

function subject(text) {
  const recent = target.exec(text);
  if (recent) {
    if (/^(this|that)$/i.test(recent[2])) return {current:true,receiptTopic:true};
    return /^my$/i.test(recent[1]) ? {mine:true} : {};
  }
  const named = /^(?:the )?(?:receipt|invoice|bill) #?([\w./-]{1,100})$/i.exec(text);
  if (named && /\d/.test(named[1])) return {number:named[1]};
}

// Recognize only complete instructions. A partial request with no line
// selection is a picker, never a request to refund the balance.
function parse(question) {
  const text = question.trim().replace(/[.!?]+$/, '').replace(/\s+/g,' ')
    .replace(/^(?:(?:please|can you|could you|would you|i need to|i want to),? )+/i,'')
    .replace(/,? please$/i,'')
    .replace(/\b(?:the )?(bill|receipt|sale|invoice|transaction|checkout) (?:that )?i just (?:rang up|sold|made|issued|recorded|completed)(?= in full$|$)/i,'my latest $1');
  if (/\b(?:never|not|without|cancel|void|supplier|vendor|purchase|exchange|instead|policy|report)\b/i.test(text)) return;
  const edit = /^(?:(?:edit|correct|amend|modify) (.+)|(?:open|bring up) (.+) (?:for editing|to edit|in the editor))$/i.exec(text);
  if (edit) {
    const ref = subject(edit[1] || edit[2]);
    if (ref) return {field:'editor',...ref};
  }
  const scope = /^(?:(?:(?:i need|i want|start|issue|process|prepare|give (?:me|the customer)) )?(?:a )?(full|partial) (?:refund|return|reimbursement) (?:on|of|for)|(?:the )?(?:customer|shopper|buyer) (?:wants|requested|needs) (?:their )?money back for|(?:refund|return|take back|reimburse)) (.+?)(?: in full)?$/i.exec(text);
  if (scope) {
    const ref = subject(scope[2]);
    if (ref) return {field:'return',...ref,...(/^partial$/i.test(scope[1]) ? {chooseOnly:true} : {})};
  }
  const first = /^(?:from|on|against) (.+?),? (?:refund|return|take back|reimburse) (.+)$/i.exec(text);
  const last = /^(?:refund|return|take back|reimburse) (.+?) (?:from|of|on|against|off|in) (.+)$/i.exec(text);
  const ref = first ? subject(first[1]) : last && subject(last[2]);
  if (!ref) return;
  const goods = first ? first[2] : last[1];
  if (damaged.test(goods)) return {field:'return',...ref,damage:true};
  if (first && !/\b(?:except|excluding|unless|but|only|half|all|everything)\b/i.test(goods))
    return {field:'return',...ref,requested:goods};
}

module.exports={parse,personal,damaged};
