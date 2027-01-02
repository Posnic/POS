'use strict';

// Shared by direct chat and provider proposals. The entire scope must be
// accounted for before presenting a permanent change to the item catalog.
function scopeOfDiscount(question) {
  const text = question
    .trim()
    .toLowerCase()
    .replace(/[?!.।]+$/u, '')
    .replace(/[०-९௦-௯]/gu, (d) => String(d.charCodeAt(0) - (d >= '௦' ? 0x0be6 : 0x0966)))
    .replace(/^(?:(?:um|uh|hey|please)[,\s]+)+/, '')
    .replace(/^(?:can|could|would)\s+(?:we|you)\s+/, '')
    .replace(/^do\s*[\u2014,-]\s*wait\s*[\u2014,-]\s*/, '')
    .replace(/\s+/g, ' ');
  const percentages = [...text.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:%|percent\b|प्रतिशत|சதவீதம்)/gu)];
  if (percentages.length !== 1) return { text };
  const token = percentages[0],
    rate = Number(token[1]);
  const wording = text.replace(token[0], '<rate>').replace(/,? please$/, '');
  const inquiry = /^(?:how (?:(?:do|can|should) (?:i|we)|to)|(?:can|could|may|should) i) /;
  const advice =
    inquiry.test(wording) || /कैसे|எப்படி|செய்யலாமா|அமைக்கலாமா|அமைப்பது/u.test(wording);
  // Only discard a false start if it names the same store-wide scope and no rate.
  const english = wording
    .replace(inquiry, '')
    .replace(
      /^(?:i want to )?(?:set|apply|give|add) (?:a )?(?:shop|store)[ -]?wide discount[.,… \u2014-]+(?:no[, ]+)?wait[, \u2014-]+/,
      ''
    )
    .replace(/^make it /, 'apply ')
    .replace(
      /^(apply|set|give|add|take) (?:a )?<rate> off (?=all |every |each |everything |the |our |my |this |whole |entire |shop|store)/,
      '$1 <rate> discount on '
    );
  const broad =
    /^(?:apply|set|give|add|take) (?:a )?(?:<rate> (?:discount|off)|discount of <rate>) (?:to|on|off|across|for) (?:(?:all (?:catalog(?:ue)? )?(?:items|products)|(?:every|each) (?:item|product)|everything(?= in ))(?: in (?:the|my|this|our) (?:store|shop|outlet))?|(?:the |my |our |this )?(?:whole|entire) (?:store|shop|outlet)|(?:store|shop)[ -]?wide)$/.test(
      english
    ) ||
    /^(?:(?:पूरे|पूरी) (?:दुकान|स्टोर)|(?:सभी|सारे) (?:आइटम|आइटमों|उत्पाद|उत्पादों)) (?:पर|में) <rate> (?:की )?(?:(?:दुकान|स्टोर)वाइड )?(?:डिस्काउंट|छूट) (?:कैसे )?(?:सेट करें|लगाएं|लगाएँ|लगाओ)$/u.test(
      wording
    ) ||
    /^(?:அனைத்து|எல்லா) பொருட்களுக்கும் <rate> தள்ளுபடி(?:யை)? (?:ஸ்டோர்வைடாக )?(?:எப்படி )?(?:அமைப்பது|அமைக்கவும்|கொடுங்கள்|அமைக்கலாமா|செட் செய்யலாமா)$/u.test(
      wording
    ) ||
    /^(?:ஸ்டோர்வைட் )?<rate> (?:தள்ளல்|தள்ளுபடி(?:யை)?) (?:அனைத்து|எல்லா) பொருட்களுக்கும் (?:எப்படி )?(?:அமைப்பது|அமைக்கலாமா|செட் செய்யலாமா)$/u.test(
      wording
    );
  return { text, rate, scope: broad ? (advice ? 'guide' : 'items') : undefined };
}

module.exports = { scopeOfDiscount };
