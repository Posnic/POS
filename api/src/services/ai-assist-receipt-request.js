'use strict';

// Resolve the subject independently of the verb. Keep the original case of
// receipt numbers and product text, which can be meaningful to the till.
const personal =
  /\bmy\s+(?:(?:entire|whole)\s+)?(?:last|latest|previous|most recent)\b|\b(?:bill|receipt|sale|invoice|transaction|checkout) (?:that )?i just (?:rang up|sold|made|issued|recorded|completed)\b/i;
const damaged = /\b(?:damaged|broken|defective|faulty|spoiled|expired)\b/i;
const target =
  /^(?:(the|my) )?(?:(?:whole|entire) )?(last|latest|previous|most recent|this|that) (?:sales?|bills?|receipts?|invoices?|checkout|transaction|ticket)$/i;

function subject(text) {
  const recent = target.exec(text);
  if (recent) {
    if (/^(this|that)$/i.test(recent[2])) return { current: true, receiptTopic: true };
    return /^my$/i.test(recent[1]) ? { mine: true } : {};
  }
  const named = /^(?:the )?(?:receipt|invoice|bill) #?([\w./-]{1,100})$/i.exec(text);
  if (named && /\d/.test(named[1])) return { number: named[1] };
}

// Keep the original product wording. Only the receipt resolver may match it
// to an eligible line. Never translate an unknown product into a different SKU.
function localizedReturn(text) {
  const hindi =
    /^(?:last|latest|pichhla|pichle|pichla) (?:bill|receipt|sale) se (?:sirf )?(\d+|ek|do|teen|chaar|paanch) (.+?) wapas (?:lo|karo|le lo)(?:,? (?:doosra|baki|baaki) customer rakh raha hai)?$/iu.exec(
      text
    );
  if (hindi && !/\b(?:nahi|nahin|mat|aur|ya|agar|damage|kharab)\b/i.test(text)) {
    const quantity = ['', 'ek', 'do', 'teen', 'chaar', 'paanch'].indexOf(hindi[1].toLowerCase());
    return { field: 'return', requested: (quantity > 0 ? quantity : hindi[1]) + ' ' + hindi[2] };
  }
  const spanish =
    /^(?:de )?la (?:última|ultima|anterior) (?:venta|factura),? (?:devuelve|devolver|reembolsa) (?:solo )?(\d+|uno|una|dos|tres|cuatro|cinco) (?:de (?:los|las) (\d+|dos|tres|cuatro|cinco) )?(.+)$/iu.exec(
      text
    );
  if (spanish && !/\b(?:no|si|menos|excepto|dañados?|rotos?)\b/i.test(text)) {
    const number = (s) =>
      ({ uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5 })[s.toLowerCase()] || s;
    return {
      field: 'return',
      requested:
        number(spanish[1]) + (spanish[2] ? ' of ' + number(spanish[2]) : '') + ' ' + spanish[3],
    };
  }
  const tamil =
    /^(?:கடைசி|முந்தைய) (?:பில்லில்|ரசீதில்) (?:(\d+|இரண்டு|மூன்று|நான்கு|ஐந்து) )?(.+?) (ஒன்றை|இரண்டை|மூன்றை|\d+) (?:மட்டும் )?(?:திரும்ப|திருப்பி) (?:எடுக்க வேண்டும்|எடுக்கவும்|வாங்கவும்)$/u.exec(
      text
    );
  if (tamil && !/வேண்டாம்|தவிர|மற்றும்|சேதம்/u.test(text)) {
    const quantity = { ஒன்றை: 1, இரண்டை: 2, மூன்றை: 3 }[tamil[3]] || tamil[3];
    return {
      field: 'return',
      requested: quantity + (tamil[1] ? ' of ' + tamil[1] : '') + ' ' + tamil[2],
    };
  }
}

// Recognize only complete instructions. A partial request with no line
// selection is a picker, never a request to refund the balance.
function parse(question) {
  const text = question
    .trim()
    .replace(/[.!?]+$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:please|can you|could you|would you|i need to|i want to),? )+/i, '')
    .replace(/,? please$/i, '')
    .replace(
      /\b(?:the )?(bill|receipt|sale|invoice|transaction|checkout) (?:that )?i just (?:rang up|sold|made|issued|recorded|completed)(?= in full$|$)/i,
      'my latest $1'
    );
  const contrast = /^(.+?), (?:refund|return|take back) (one|1),? not both$/i.exec(text);
  if (contrast) {
    const ref = subject(contrast[1]);
    if (ref) return { field: 'return', ...ref, requested: 'one of two' };
  }
  if (
    /\b(?:never|not|without|cancel|void|supplier|vendor|exchange|instead|policy|report)\b/i.test(
      text
    )
  )
    return;
  const retained =
    /^(?:the )?(?:customer|shopper|buyer) kept (.+?) (?:from|on) (?:that |the )?(last|previous|latest|most recent) (?:purchase|sale|bill|receipt|invoice|checkout) and (?:brought|gave|sent) (?:the )?(?:other|others|rest|remainder) back for (?:a )?(?:refund|return)$/i.exec(
      text
    );
  if (retained && !damaged.test(text) && !/\bpurchase\b/i.test(retained[1]))
    return { field: 'return', requested: 'all but ' + retained[1] };
  if (/\bpurchase\b/i.test(text)) return;
  // Cash back alone can be a reward or a withdrawal. Only a complete
  // merchandise scope and an unambiguous receipt can open a basket preview.
  // Correct a terminal receipt noun only. Never rewrite a receipt number.
  const basketText = text
    .replace(/\b(last|latest|previous|recent) reciept$/i, '$1 receipt')
    .replace(/^(?:hook me up with|get me) /i, 'give me ')
    .replace(
      /\b(items?|products?|goods|everything) (?:bought|purchased) (?:on|in|from) /i,
      '$1 on '
    );
  const single =
    /^(?:(?:prepare|issue|process|start|give me) )?(?:a )?(?:complete|full) (?:refund|reimbursement) (?:for|on|of) (.+)$/i.exec(
      basketText
    );
  if (single && (basketText !== text || /\bcomplete\b/i.test(text))) {
    const ref = subject(single[1]);
    if (ref) return { field: 'return', ...ref, selectAll: true };
  }
  const basket =
    /^(?:(?:i want|i need|give me|give the customer|get me|get the customer|sort me out|prepare|issue|process|start) )?(?:(?:a |my |their |the )?(?:full |complete )?(?:money back|refund|reimbursement)|(?:a )?(?:full|complete) cash[ -]back) for (?:everything|every (?:item|product)|all (?:the )?(?:items|products|goods|stuff)) (?:from|on|in|against) (.+)$/i.exec(
      basketText
    );
  if (basket) {
    const ref = subject(
      basket[1].replace(/^that (?=(?:last|latest|previous|most recent) )/i, 'the ')
    );
    if (ref) return { field: 'return', ...ref, selectAll: true };
  }
  const local = localizedReturn(text);
  if (local)
    return damaged.test(text) ? { field: 'return', damage: true } : { ...local, localized: true };
  const exception =
    /^(?:a )?full (?:refund|return) (?:on|for|of) (.+?) (?:except for|except|excluding) (.+)$/i.exec(
      text
    );
  if (exception) {
    const ref = subject(exception[1]);
    if (ref)
      return {
        field: 'return',
        ...ref,
        ...(damaged.test(text) ? { damage: true } : { requested: 'all but ' + exception[2] }),
      };
  }
  const edit =
    /^(?:(?:edit|correct|amend|modify) (.+)|(?:open|bring up) (.+) (?:for editing|to edit|in the editor))$/i.exec(
      text
    );
  if (edit) {
    const ref = subject(edit[1] || edit[2]);
    if (ref) return { field: 'editor', ...ref };
  }
  // A count attached to a named receipt line is a partial return even
  // when the operator describes both the sold and the returned quantity.
  const brought =
    /^(?:the )?(?:customer|shopper|buyer) (?:brought back|returned) (.+?) (?:from|on) (.+?)[.!]? (?:please )?(?:prepare|start|issue) (?:a |the )?refund(?: for (?:just )?(?:that|those)(?: one)?)?$/i.exec(
      text
    );
  if (brought) {
    const ref = subject(brought[2].replace(/^our /i, 'the '));
    if (ref)
      return {
        field: 'return',
        ...ref,
        ...(damaged.test(brought[1]) ? { damage: true } : { requested: brought[1] }),
      };
  }
  const scope =
    /^(?:(?:(?:i need|i want|start|issue|process|prepare|give (?:me|the customer)) )?(?:a )?(full|partial) (?:refund|return|reimbursement) (?:on|of|for)|(?:the )?(?:customer|shopper|buyer) (?:wants|requested|needs) (?:their )?money back for|(?:refund|return|take back|reimburse)) (.+?)(?: in full)?$/i.exec(
      text
    );
  if (scope) {
    const ref = subject(scope[2]);
    if (ref)
      return {
        field: 'return',
        ...ref,
        ...(/^partial$/i.test(scope[1]) ? { chooseOnly: true } : {}),
      };
  }
  const first = /^(?:from|on|against) (.+?),? (?:refund|return|take back|reimburse) (.+)$/i.exec(
    text
  );
  const last =
    /^(?:refund|return|take back|reimburse) (.+?) (?:from|of|on|against|off|in) (.+)$/i.exec(text);
  const ref = first ? subject(first[1]) : last && subject(last[2]);
  if (!ref) return;
  const goods = first ? first[2] : last[1];
  if (damaged.test(goods)) return { field: 'return', ...ref, damage: true };
  if (
    /^(?:half|a third|a quarter|all but) /i.test(goods) &&
    !/\b(?:except|excluding|unless|instead)\b/i.test(goods)
  )
    return { field: 'return', ...ref, requested: goods };
  if (first && !/\b(?:except|excluding|unless|but|only|half|all|everything)\b/i.test(goods))
    return { field: 'return', ...ref, requested: goods };
}

module.exports = { parse, personal, damaged };
