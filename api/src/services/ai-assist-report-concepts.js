'use strict';

// Concept matches only influence discovery. They never authorize a report,
// discard filters, infer a period or bypass the model's validated selection.
// Match units and qualifiers independently so word order is immaterial.
const concepts = {
  tender:
    /payment methods?|payment types?|tenders?|payment modes?|tareek|tarik|zahlungs|pagamento|pagos?|paiement|भुगतान|पेमेंट|பேமெண்ட்|கட்டண|pago|formas de cobrar/u,
  sum: /\b(?:total\w*|combined|overall|together|altogether|sum|all|every|cumulé|gesamt\w*|alle[nr]?|todos?|todas?|tous|toutes|sabhi|saare|mila)\b|மொத்த|எல்லா|அனைத்து|कुल|सभी|सारे/u,
  group:
    /\b(?:each|separate\w*|breakdown|split|mix|share|distribution|individually|je|pro|par|por|cada|chaque)\b|वार|வாரியாக/u,
  mean: /\b(?:avg|mean|average|typical|promedio|moyen\w*|durchschnitt\w*|mittelwert|ausgabenschnitt|media)\b|médi[ao]|औसत|சராசரி/u,
  transaction:
    /transaction|ticket|receipt|checkout|basket|invoice|bill|factura|recibo|transa[cç]|cupom|cupons|beleg|bon\b|einkauf|kassen|rechnung|लेनदेन|बिल|रसीद|பில்|ரசீ|பரிவர்த்தனை/u,
  buyer: /customer|shopper|buyer|client|kund|acheteur|ग्राहक|வாடிக்கையாளர்/u,
  inventory:
    /stock|inventor|on hand|lager|vorrät|bestand|estoque|existencia|स्टॉक|माल|ஸ்டாக்|இருப்பு/u,
  product:
    /products?|items?|sku\b|produit|produkt|cheez|art[íi]cle|art[íi]culo|artikel|waren|produto|itens|unidades|unités|stück|einheiten|सामान|प्रोडक्ट|आइटम|चीज|उत्पाद|பொரு|ஐட்ட|ப்ரொடக்ட்/u,
  sold: /sold|sell|sales?|vend|venta|vente|venda|verkauf|abgesetzt|moved|bik[ai]|bech|बिक|बेच|விற்|விக்க|சேல்ஸ்/u,
  absence:
    /\b(?:zero|none|nothing|never|no|not|didn['’]?t|haven['’]?t|hasn['’]?t|sin|ningun[ao]?|aucun[es]*|pas|nicht|kein\w*|nenhum[ao]?|nada|nahi[n]?|0)\b|ningún|não|zéro|शून्य|जीरो|नहीं|नही|இல்லை|வில்லை|ப்படல|விற்காத/u,
  negative:
    /negative|negativ[oa]|below (?:zero|0)|menos (?:de )?(?:cero|zero)|debajo de cero|abaixo de zero|ऋणात्मक|नेगेटिव|நெகடிவ்|எதிர்மறை/u,
  image: /images?|pictures?|photos?|fotos?|imagens?|imágenes|फोटो|तस्वीर|படம்|படங்கள்|புகைப்பட/u,
  valuation: /worth|valu(?:e|ation)|valor|vale|custo|costo|कीमत|मूल्य|वैल्यू|மதிப்ப|வேல்யூ/u,
  supplier: /suppliers?|vendors?|forneced|proveedor|सप्लायर|आपूर्तिकर्ता|சப்ளைய/u,
  debt: /owed?|unpaid|balanc|due\b|pendiente|pendente|devemos|debemos|बकाया|देना|பாக்கி|நிலுவை/u,
  arrival: /arriv|delivered|received|came in|chegar|llegar|मिले|प्राप्त|வந்த|பெற்ற/u,
  tax: /\b(?:gst|igst|cgst|sgst|vat|iva|impuestos?|impostos?)\b|जीएसटी|ஜிஎஸ்டி|கெஎஸ்டி|சரக்கு மற்றும் சேவை வரி/u,
  credit: /credit|cr[ée]dit|deduc|क्रेडिट|கிரெடிட்|கழி/u,
  threshold:
    /re[- ]?order|replenish|minimum|minim[ao]|m[íi]nim|threshold|seuil|réappro|reorden|nachbestell|meldebestand|mindestbestand|bestellpunkt|reabastec|reposi(?:ção|ción)|repor\b|रीऑर्डर|न्यूनतम|குறைந்தபட்ச|ரீ[- ]?ஆர்டர்|மறுஆர்டர்/u,
  high: /highest|most|biggest|greatest|top\b|best|leading|más|mayor|maior|mais|meisten|häufigsten|höchste|plus\b|mieux|zyada|sabse|सबसे|ज्यादा|அதிக/u,
  earnings: /profit|earnings|ganancia|beneficio|bénéfice|marge|gewinn|lucro|munafa|लाभ|मुनाफ|லாப/u,
  gross: /\b(?:gross|before|brut\w*|antes|avant|vor|pehle|pahle)\b|पहले|सकल|முன்/u,
  costs:
    /expenses?|operating costs?|overheads?|gastos?|dépenses|frais|kosten|ausgaben|despesas|kharch|खर्च|செலவு/u,
};
function metricAlternatives(question, keys) {
  const text = question.normalize('NFC').toLowerCase();
  const has = Object.fromEntries(Object.entries(concepts).map(([k, re]) => [k, re.test(text)]));
  const result = new Set();
  const offer = (...names) =>
    names.forEach((name) => {
      if (keys.includes(name)) result.add(name);
    });
  if (has.tax && has.credit) offer('tax');
  if (has.image && (has.product || has.inventory))
    offer('missingProductImages', 'incompleteCatalog');
  if (has.supplier && has.arrival) offer('inboundDeliveries', 'outstandingOrders');
  if (has.supplier && has.debt) offer('supplierBalances', 'payableAgeing');
  if (has.inventory && has.valuation && !has.sold) offer('stockValuation', 'stockHealth');
  if (has.inventory && has.negative) offer('negativeStock', 'zeroStock', 'depletedStock');
  if (has.inventory && has.absence && !has.sold && !has.threshold && !has.image)
    offer('zeroStock', 'depletedStock', 'negativeStock');
  if (has.threshold && (has.product || has.inventory)) offer('lowStock', 'zeroStock');
  if (has.absence && has.sold && (has.inventory || has.product))
    offer('unsold', 'slow', 'zeroStock');
  if (has.mean && (has.transaction || has.buyer)) {
    if (has.transaction) offer('averageTransactionValue');
    offer('averageCustomerSpend', 'averageTransactionValue', 'averageRevenuePerCalendarDay');
  }
  if (has.sum && has.transaction && !has.mean && !has.tender) offer('total');
  if (has.sum && has.tender) {
    if (has.group) offer('salesByTender');
    offer('total', 'salesByTender');
  }
  if (
    has.product &&
    /revenue|turnover|sales value|ingresos|chiffre d['’]affaires|umsatz|faturamento|வருவாய்|राजस्व/u.test(
      text
    )
  )
    offer('productRevenue');
  if (has.high && has.product && has.sold) offer('items');
  if (has.earnings && (has.costs || has.gross)) {
    if (has.gross) offer('grossProfit');
    offer('netProfit', 'grossProfit', 'grossMargin', 'netMargin');
  }
  return [...result];
}
module.exports = { metricAlternatives };
