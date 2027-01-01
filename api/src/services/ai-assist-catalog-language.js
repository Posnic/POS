'use strict';

// Preserve the operator's labels. Never translate or guess the identity of
// a product, even when its spoken name resembles one in another language.
function catalogCommand(input) {
  const text = input
    .trim()
    .replace(/[.!?।]+$/u, '')
    .replace(/^(?:(?:so|um|uh|hey|please)[,\s\u2014]+)+/i, '')
    .replace(/^(?:can|could|would)\s+(?:you|we)\b[,\s\u2014]+(?:(?:like|wait)[,\s\u2014]+)?/i, '');
  const kit =
    /^(?:कृपया\s+)?(?:एक\s+)?(.+?)(?:\s+नाम\s+(?:का|की))?\s+(?:किट|बंडल|कॉम्बो)\s+(?:बनाओ|बनाएं|बनाएँ|बनाइए|बनाइये|बना दो)[,\s]+जिसमें\s+(.+?)\s+हों?$/u.exec(
      text
    );
  if (kit && !/(?:^|\s)(?:मत|नहीं|बिना|या|क्या)(?:\s|$)/u.test(text)) {
    // Normalize only leading quantities. A digit or conjunction in a label belongs to the item.
    const { startsWithQuantity } = require('./ai-assist-order-lines');
    const count = (part) =>
      part.replace(/^[०-९]+(?=\s|$)/u, (n) =>
        n.replace(/[०-९]/gu, (d) => String(d.charCodeAt(0) - 0x966))
      );
    const contents = count(kit[2]).replace(
      /(?:\s+और\s+|,\s*)(\S+)/gu,
      (match, word, offset, input) => {
        const next = word + input.slice(offset + match.length);
        return startsWithQuantity(count(next)) ? ' and ' + count(word) : match;
      }
    );
    return { kind: 'bundle', name: kit[1].trim(), contents };
  }
  const corrected = text.replace(
    /^(?:add|create|make)[,\s\u2014]+(?:(?:uh|wait|actually)[,\s\u2014]+)+(?:create|add|make)[,\s\u2014]+/i,
    'add '
  );
  const spoken =
    /^(?:create|add|make)\s+(sizes?|colou?rs?)\s+for\s+([^?!.]+)[?!.]\s*(?:like,\s*)?(.+)$/iu.exec(
      corrected
    );
  const variantsText = spoken ? 'Add ' + spoken[3] + ' ' + spoken[1] + ' for ' + spoken[2] : text;
  const category =
    /^(?:we|i)\s+(?:want|need)\s+a\s+(?:new\s+)?(?:product\s+)?category[,\s\u2014]+(?:(?:wait|actually|uh)[,\s\u2014]+)*(?:can|could)\s+(?:we|you)\s+(?:create|add|make)\s+one\s+(?:for|called|named)\s+(.+)$/iu.exec(
      text
    ) ||
    /^(.+?)\s+नाम\s+(?:की|का|से)\s+(?:एक\s+)?(?:नई\s+)?(?:(?:आइटम|प्रोडक्ट)\s+)?(?:कैटेगरी|श्रेणी|कैटेगिरी)\s+(?:बना दो|बनाओ|बनाएं|बनाएँ|जोड़ें)$/u.exec(
      text
    ) ||
    /^(.+?)\s+(?:என்ற|எனும்)\s+(?:புதிய\s+)?(?:பொருள்\s+)?(?:வகையை|வகை|பிரிவை)\s+(?:உருவாக்கவும்|சேர்க்கவும்|உருவாக்கு)$/u.exec(
      text
    );
  if (category) return { kind: 'category', name: category[1].trim() };

  const before =
    /^(?:create|add|make|set up)\s+(.+?)\s+(sizes?|colou?rs?)\s+(?:for|to|of)\s+(?:the\s+)?(.+?)(?:\s+(?:product|item))?$/iu.exec(
      variantsText
    );
  const local =
    /^(.+?)\s+के लिए\s+(.+?)\s+(साइज़|साइज|रंग)\s+(?:ऐड करें|जोड़ें|बनाएं|बना दो)$/u.exec(text) ||
    /^(.+?)(?:-க்கு|க்கு|க்கு ஏற்ப|ற்கு)\s+(.+?)\s+(அளவுகளைச்?|நிறங்களைச்?)\s+(?:சேர்க்கவும்|உருவாக்கவும்)$/u.exec(
      text
    );
  if (before || local) {
    const target = (before ? before[3] : local[1]).trim();
    const axis = before ? before[2] : local[3];
    const labels = (before ? before[1] : local[2]).split(
      /\s*(?:,|\/|\band\b|\sऔर\s|\sமற்றும்\s)\s*/iu
    );
    if (
      labels.length > 1 &&
      !labels.some(
        (label) =>
          !label ||
          /\b(?:not|unless|instead|remove|replace|except|delete|or|only|if|without)\b|नहीं|வேண்டாம்/iu.test(
            label
          )
      )
    ) {
      const sku = /^sku\s+/i.test(target);
      return {
        kind: 'variants',
        sku,
        target: target.replace(/^sku\s+/i, ''),
        [/^colou?r|रंग|நிற/u.test(axis.toLowerCase()) ? 'colours' : 'sizes']: labels,
      };
    }
  }

  // A bulk operation is valid only for the full missing-code set.
  const barcode = text
    .replace(/[’]/g, "'")
    .replace(/\?\s+for\b/i, ' for')
    .replace(/(?:\.\s*(?:yeah,\s*)?internal ones)$/i, '')
    .replace(
      /^we (?:need|want) (?:internal )?barcodes (?:generated|created|assigned) for /i,
      'generate barcodes for '
    );
  if (
    /^(?:generate|assign|create|make) (?:internal )?barcodes for (?:all |any )?(?:the )?(?:items|products|skus) (?:missing barcodes|(?:that |which )?(?:don't|do not) (?:already )?have (?:one|a barcode))$/i.test(
      barcode
    ) ||
    /^(?:sabhi|saare) (?:items|products) ke liye (?:internal )?barcodes? (?:generate|assign|create) karo jo (?:abhi tak )?barcode ke bina hain?$/i.test(
      text
    ) ||
    /^(?:barcode|பார்கோடு) இல்லாத (?:அனைத்து|எல்லா) பொருட்களுக்கும் (?:உள்ளக )?(?:barcode|பார்கோடு)(?:-?களை)? (?:உருவாக்க வேண்டும்|உருவாக்கவும்|சேர்க்கவும்)$/iu.test(
      text
    )
  )
    return { kind: 'barcodes' };

  const archive =
    /^(?:stop selling|discontinue|archive|withdraw)\s+(?:(?:the|that|this)\s+)?(?:(?:product|item)(?:\s+with|,)?\s+)?sku\s+([\w.-]+?)(?:\s+(?:immediately|now)|\?\s+(?:yeah,\s+)?take it off the shelf(?: now)?)?$/i.exec(
      text
    ) ||
    /^sku\s+([\w.-]+)\s+(?:(?:wale|wala) (?:product|item) )?ko bechna band karo(?:,? abhi se)?$/i.exec(
      text
    ) ||
    /^sku\s+([\w.-]+)\s+(?:என்ற )?பொருளை (?:உடனடியாக )?விற்பனை செய்வதை நிறுத்தவும்$/iu.exec(text);
  if (archive) return { kind: 'archive', field: 'itemid', name: archive[1] };
  return null;
}
// Separate the phone field before validating the name. A number embedded in
// a note or a second change must never become part of a new customer.
function registration(input) {
  const text = input.trim().replace(/[.!?।]+$/u, '');
  const local =
    /^(?:टेस्ट\s+)?(?:फ़ोन|फोन|मोबाइल)\s+नंबर\s+(\+?\d[\d ()-]*\d)\s+के साथ\s+(.+?)\s+नाम\s+(?:के|की)\s+ग्राहक(?: को)?\s+(?:बनाएं|बनाएँ|जोड़ें|बना दो)$/u.exec(
      text
    ) ||
    /^(?:சோதனை\s+)?(?:தொலைபேசி|மொபைல்)\s+எண்\s+(\+?\d[\d ()-]*\d)\s+உடன்\s+(.+?)\s+என்ற\s+வாடிக்கையாளரை\s+(?:உருவாக்கவும்|சேர்க்கவும்)$/u.exec(
      text
    );
  if (local) return { phone: local[1], name: local[2] };
  const spoken = text
    .replace(/^(?:can|could|would)\s+(?:we|you)\s+/i, '')
    .replace(/^(?:add|create|register)[,\s\u2014]+(?:wait|actually)[,\s\u2014]+/i, '');
  const match =
    /^(?:register|create|add)\s+(?:(?:a|the|new)\s+)*customer[?,\s]+(?:name['’]s|name is|named|called)?\s*(.+?)[,\s]+(?:(?:and|with)\s+)?(?:the\s+)?(?:test\s+)?(?:(?:phone|mobile)\s+)?number(?:\s+is)?[,\s:]+(?:uh[,\s]+)?(\+?\d[\d ()-]*\d)$/iu.exec(
      spoken
    );
  return match ? { name: match[1], phone: match[2] } : null;
}
module.exports = { catalogCommand, registration };
