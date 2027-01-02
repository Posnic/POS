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
  // Only consume a spoken restart when the name has an explicit boundary.
  const newLabel =
    /^(?:add|create) a (?:new )?category\?\s+it['’]s ([\p{L}\p{M}\p{N} .&'-]+),\s*(?:um,\s*)?the new one$/iu.exec(
      text
    );
  if (newLabel && !/\b(?:or|instead|not|unless|then|except)\b/i.test(newLabel[1]))
    return { kind: 'category', name: newLabel[1].trim() };
  const category =
    /^(?:we|i)\s+(?:want|need)\s+a\s+(?:new\s+)?(?:product\s+)?category[,\s\u2014]+(?:(?:wait|actually|uh)[,\s\u2014]+)*(?:can|could)\s+(?:we|you)\s+(?:create|add|make)\s+one\s+(?:for|called|named)\s+(.+)$/iu.exec(
      text
    ) ||
    /^(.+?)\s+(?:नाम\s+(?:की|का|से)|नामक)\s+(?:एक\s+)?(?:नई\s+)?(?:(?:आइटम|प्रोडक्ट)\s+)?(?:कैटेगरी|श्रेणी|कैटेगिरी)\s+(?:बना दो|बनाओ|बनाएं|बनाएँ|जोड़ें)$/u.exec(
      text
    ) ||
    /^(.+?)\s+(?:என்ற|எனும்)\s+(?:புதிய\s+)?(?:பொருள்\s+)?(?:வகையை|வகை|பிரிவை|கேடகரி)\s+(?:உருவாக்கவும்|சேர்க்கவும்|உருவாக்கு|படைக்கவும்)$/u.exec(
      text
    );
  if (category && !/(?:^|\s)(?:मत|नहीं|या|வேண்டாம்|அல்லது|இல்லை)(?:\s|$)/u.test(category[1]))
    return { kind: 'category', name: category[1].trim() };

  const before =
    /^(?:create|add|make|set up)\s+(.+?)\s+(sizes?|colou?rs?)\s+(?:for|to|of)\s+(?:the\s+)?(.+?)(?:\s+(?:product|item))?$/iu.exec(
      variantsText
    );
  const local =
    /^(.+?)\s+के लिए\s+(.+?)\s+(साइज़|साइज|रंग)\s+(?:ऐड करें|जोड़ें|बनाएं|बना दो)$/u.exec(text) ||
    /^(.+?)(?:-க்கு|க்கு|க்கு ஏற்ப|ற்கு)\s+(.+?)\s+(அளவுகளைச்?|நிறங்களைச்?|சைஸ்கள்)\s+(?:சேர்க்கவும்|உருவாக்கவும்|கிரியேட் செய்யவும்)$/u.exec(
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
    .replace(/^okay, +/i, '')
    .replace(/missing, (?:um|uh), their barcodes$/i, 'missing barcodes')
    .replace(/[’]/g, "'")
    .replace(/\?\s+for\b/i, ' for')
    .replace(/(?:\.\s*(?:yeah,\s*)?internal ones)$/i, '')
    .replace(
      /^we (?:need|want) (?:internal )?barcodes (?:generated|created|assigned) for /i,
      'generate barcodes for '
    );
  if (
    /^(?:generate|assign|create|make) (?:internal )?barcodes for (?:all |any )?(?:the )?(?:items|products|skus) (?:missing barcodes|(?:that|which) are missing (?:them|barcodes|their barcodes)|(?:that |which )?(?:don't|do not) (?:already )?have (?:one|a barcode))$/i.test(
      barcode
    ) ||
    /^(?:sabhi|saare) (?:items|products) ke liye (?:internal )?barcodes? (?:generate|assign|create) karo jo (?:abhi tak )?barcode ke bina hain?$/i.test(
      text
    ) ||
    /^सभी (?:आइटम|उत्पादों) के लिए जिनका बारकोड (?:गायब|नहीं) है,? (?:उनके लिए )?(?:इंटरनल )?बारकोड (?:जेनरेट करें|बनाएं)$/u.test(
      text
    ) ||
    /^(?:அனைத்து|எல்லா) பொருட்களுக்கும் (?:பார்கோட்|பார்கோடு) இல்லாதவை உள்ளன,? அவற்றுக்கு (?:internal |உள்ளக )?(?:barcodes generate செய்யுங்கள்|பார்கோடு உருவாக்கவும்)$/iu.test(
      text
    ) ||
    /^(?:barcode|பார்கோடு) இல்லாத (?:அனைத்து|எல்லா) பொருட்களுக்கும் (?:உள்ளக )?(?:barcode|பார்கோடு)(?:-?களை)? (?:உருவாக்க வேண்டும்|உருவாக்கவும்|சேர்க்கவும்)$/iu.test(
      text
    )
  )
    return { kind: 'barcodes' };

  // Accept a repeated SKU only if both spoken references agree exactly.
  const stop =
    /^(?:(?:we|i) need to )?stop selling(?:, (?:um|uh),)? (?:the )?(?:product |item )?sku ([\w.-]+)(?:,? (?:effective immediately|right away)|, (?:yes, )?stop selling (?:sku )?([\w.-]+)(?: right away| now)?)$/iu.exec(
      text
    );
  if (stop && (!stop[2] || stop[1] === stop[2]))
    return { kind: 'archive', field: 'itemid', name: stop[1] };
  const archive =
    /^([\w.-]+) SKU (?:को बेचना बंद (?:कर दें|करें)(?:,? तुरंत(?: प्रभाव से)?)?|விற்பனை(?:யை)? நிறுத்தவும்(?:,? உடனடியாக)?)$/iu.exec(
      text
    ) ||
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
  const profile =
    /^([\p{L}\p{M} .’'-]{1,80}?) (?:का कस्टमर प्रोफाइल (?:बनाएं|बनाएँ|बनाओ),? (?:फोन|फ़ोन) नंबर|க்கு (?:ஒரு )?கஸ்டமர் ப்ரொஃபைல் கிரியேட் செய்யுங்கள்,? ஃபோன் நம்பர்) (\+?\d[\d ()-]*\d)$/u.exec(
      text
    );
  if (profile && !/(?:^|\s)(?:मत|नहीं|या|और|வேண்டாம்|அல்லது|மற்றும்)(?:\s|$)/u.test(profile[1]))
    return { name: profile[1].trim(), phone: profile[2] };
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
function manualSteps(kind, question, preference) {
  const locale =
    !preference || preference === 'auto'
      ? /[\u0900-\u097f]/u.test(question)
        ? 'hi'
        : /[\u0b80-\u0bff]/u.test(question)
          ? 'ta'
          : 'en'
      : preference;
  const steps = {
    archive: {
      en: 'No product was changed. Open Inventory → Items.\nCheck the exact SKU before you take a product off sale.',
      hi: 'कोई बदलाव नहीं हुआ। Inventory → Items खोलें।\nबिक्री रोकने से पहले सही SKU जाँचें।',
      ta: 'மாற்றம் செய்யவில்லை. Inventory → Items திறக்கவும்.\nவிற்பனையை நிறுத்தும் முன் சரியான SKU ஐச் சரிபாருங்கள்.',
    },
    restore: {
      en: 'No product was changed. Open Inventory → Items.\nCheck the exact SKU before you put a product back on sale.',
      hi: 'कोई बदलाव नहीं हुआ। Inventory → Items खोलें।\nबिक्री फिर शुरू करने से पहले सही SKU जाँचें।',
      ta: 'மாற்றம் செய்யவில்லை. Inventory → Items திறக்கவும்.\nவிற்பனையை மீண்டும் தொடங்கும் முன் சரியான SKU ஐச் சரிபாருங்கள்.',
    },
    category: {
      hi: 'Categories खोलें और नई श्रेणी का नाम दर्ज करें।\nउसी नाम की श्रेणी पहले से न हो तो सेव करें।',
      ta: 'Categories இல் புதிய வகையின் பெயரை உள்ளிடுங்கள்.\nஅதே பெயர் ஏற்கனவே இல்லையெனில் சேமியுங்கள்.',
      en: 'Open Categories and enter the new category name.\nCheck for an existing category with that name before saving.',
    },
    customer: {
      hi: 'Customers में पहले फ़ोन नंबर खोजें।\nखाता न मिलने पर नाम और फ़ोन नंबर डालकर सेव करें।',
      ta: 'Customers இல் முதலில் தொலைபேசி எண்ணைத் தேடுங்கள்.\nகணக்கு இல்லையெனில் பெயர், எண்ணை உள்ளிட்டு சேமியுங்கள்.',
      en: 'Search Customers by phone first.\nIf there is no match, add the name and phone number and save.',
    },
    variants: {
      hi: 'Inventory → Items में सही SKU खोलें।\nहर विकल्प का आकार, रंग और SKU जाँचकर सेव करें।',
      ta: 'Inventory → Items இல் சரியான SKU ஐத் திறக்கவும்.\nஒவ்வொரு வகையின் அளவு, நிறம், SKU ஆகியவற்றைச் சரிபார்த்து சேமிக்கவும்.',
      en: 'Find the exact SKU in Inventory → Items.\nCheck the size, colour and SKU for each variant before saving.',
    },
    barcodes: {
      hi: 'Inventory → Items में केवल खाली बारकोड वाले आइटम देखें।\nहर एक को अलग बारकोड दें। मौजूदा कोड न बदलें।',
      ta: 'Inventory → Items இல் பார்கோடு இல்லாத பொருட்களை மட்டும் பாருங்கள்.\nதனித்தனி பார்கோடுகளை இடுங்கள். இருக்கும் குறியீடுகளை மாற்றாதீர்கள்.',
      en: 'In Inventory → Items, find items without a barcode.\nAssign each a unique code and leave existing codes unchanged.',
    },
  };
  return Object.hasOwn(steps, kind) ? steps[kind][locale] : undefined;
}
module.exports = { catalogCommand, registration, manualSteps };
