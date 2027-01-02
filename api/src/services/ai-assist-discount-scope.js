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
  const wording = text.replace(token[0], '<rate>');
  const advice =
    /^(?:how (?:do|can|should) (?:i|we)|how to)\s+/.test(wording) || /कैसे|எப்படி/u.test(wording);
  const broad =
    /^(?:apply|set|give|add|take) (?:a )?(?:<rate> (?:discount|off)|discount of <rate>) (?:to|on|off|across|for) (?:(?:all (?:catalog(?:ue)? )?(?:items|products)|(?:every|each) (?:item|product))(?: in (?:the|my|this|our) (?:store|shop|outlet))?|(?:the |my |our |this )?(?:whole|entire) (?:store|shop|outlet)|(?:store|shop)[ -]?wide)$/.test(
      wording.replace(/^how (?:(?:do|can|should) (?:i|we)|to) /, '')
    ) ||
    /^(?:पूरे|पूरी) (?:दुकान|स्टोर) (?:पर|में) <rate> (?:डिस्काउंट|छूट) (?:कैसे )?(?:सेट करें|लगाएं|लगाएँ|लगाओ)$/u.test(
      wording
    ) ||
    /^(?:அனைத்து|எல்லா) பொருட்களுக்கும் <rate> தள்ளுபடி(?:யை)? (?:ஸ்டோர்வைடாக )?(?:எப்படி )?(?:அமைப்பது|அமைக்கவும்|கொடுங்கள்)$/u.test(
      wording
    );
  return { text, rate, scope: broad ? (advice ? 'guide' : 'items') : undefined };
}

module.exports = { scopeOfDiscount };
