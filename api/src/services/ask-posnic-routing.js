'use strict';

const ai = require('./ai.service');
const {
  reportGuidance,
  availableReports,
  periods,
  deliveryPeriods,
  futureDeliveryPeriods,
  reportParameters,
  reportIdentity,
  stockExpiry,
  expiryQuery,
  expiryPricing,
  reportCapabilities,
  commerceReports,
  commercePlan,
  offeredCommerce,
} = require('./ai-assist-report-capabilities');
const metricWords =
  /\b(?:sales?|sold|selling|revenue|takings|turnover|grossed|moved|bestseller|receipts?|transactions?)\b/i;
const guide =
  /\b(?:how (?:do|can|should) (?:i|we)|how to|where (?:is|can|do)|help me|explain|guide|steps)\b/i;
// Anchor at the operator's request so a report about refunds remains a report.
function actionRequest(question) {
  const request = question
    .toLowerCase()
    .trim()
    .replace(
      /^(?:(?:please|can you|could you|would you|i(?:'d like| want| need)(?: you)?(?: to)?)\s+)*/,
      ''
    );
  // “Add up” asks for a calculation. It must never propose a new transaction.
  if (/^add\s+up\b/.test(request)) return false;
  if (
    /^(?:make|put|bring|start offering|resume selling|reactivate|unarchive)\b/.test(request) &&
    /\b(?:available (?:for sale )?again|back on (?:sale|the till|the menu)|start offering|resume selling|reactivate|unarchive)\b/.test(
      request
    )
  )
    return true;
  return /^(?:add|create|apply|set|update|edit|change|delete|remove|cancel|sell|register|record|print|send|export|import|refund|return|reverse|correct|amend|reimburse|take back|give back)\b/.test(
    request
  );
}
// A receipt target plus intent to open a transaction workflow can occur in
// separate clauses. A period such as "last week" is not a receipt target.
const latestReceipt =
  /\b(?:(?:last|latest|most recent|previous)\s+(?:checkout|transaction|ticket|sale|bill|receipt|invoice)s?|just (?:sold|made|recorded|rang up))\b/i;
// Match the receipt noun together with its qualifier so a previous month
// or a previous customer cannot select the outlet's newest bill.
const localizedLatestReceipt =
  /(?:पिछल[ेािी]|लेटेस्ट|आखिरी|आख़िरी|अंतिम|सबसे हाल (?:का|की))\s+(?:बिल|रसीद|चालान|लेनदेन|चेकआउट)|(?:கடைசி|கடைசியாகப்? பதிவான|சமீபத்திய|முந்தைய)\s+(?:ரசீத|பில்|விற்பனை|பரிவர்த்தனை|செக்\s*அவுட்)/u;
const currentReceipt =
  /\b(?:it|this|that|same)\b|\bearlier (?:sale|bill|receipt|invoice|ticket)\b|(?:इस|उस|इसी|उसी)\s+(?:बिल|रसीद|चालान)|(?:இந்த|அந்த|அதே)\s*(?:ரசீத|பில்|விற்பனை)/iu;
const excludedReceiptRequest =
  /\b(?:void|delete|cancel|except|excluding|instead|don't|do not)\b|रद्द|हटाओ|हटाना|हटाएँ|नहीं|(?:^|\s)मत(?:\s|$)|ரத்து|நீக்க|வேண்டாம்|தவிர/iu;
// A model may disambiguate wording, but it cannot invent a change or swap
// corrections and refunds. Both native tools and JSON plans share this scope.
// Resolve the receipt independently of the action. Relative dates and
// supplier invoices do not identify the latest completed checkout.
const translatedReceipt = [
  /(?:letzten|neuesten|letzter|neuester)\s+(?:beleg|kassenbeleg)(?!\p{L})/iu,
  /கடைசி\s+(?:பில்லை(?:த்)?|ரசீதை(?:த்)?)(?![\p{L}\p{M}])/u,
  /(?:हालिया|पिछली|आखिरी|सबसे नई|सबसे ताज़ी)\s+बिक्री(?:\s+रसीद)?/u,
  /சமீபத்தில்\s+(?:விற்கப்பட்ட|பதிவான)\s+(?:பில்|ரசீ|விற்பனை)/u,
  /\bsabse\s+recent\s+(?:sales?\s+)?(?:receipt|bill)\b/iu,
  /(?:últim[ao]\s+(?:factura|recibo|venta|venda|cupom fiscal)|cupom fiscal mais recente|transacción más reciente)(?!\p{L})/iu,
  /derni(?:er|ère)\s+(?:reçu|vente|facture|ticket)(?!\p{L})/iu,
  /letzt(?:e|en|er)\s+(?:(?:verkaufs)?rechnung|kassenbon|verkauf|(?:verkaufs|verkäufs)?quittung)(?!\p{L})/iu,
];
function translatedCheckout(text) {
  return (
    translatedReceipt.some((pattern) => pattern.test(text)) ||
    require('./ai-assist-receipt-language').hasTarget(text)
  );
}
const unsupportedReceipt =
  /(?<!\p{L})(?:sin|excepto|salvo|sauf|sans|pas|jamais|nicht|kein\w*|außer|não|exceto|sem|proveedor|fornecedor|fournisseur|lieferant|compra|achat|einkauf|annuler|stornieren|cancelar|anular|estado|statut|historial|historique|wie viel|comment|cómo|como)(?!\p{L})/iu;
function mostRecentCheckout(text) {
  return (
    latestReceipt.test(text) ||
    localizedLatestReceipt.test(text) ||
    translatedCheckout(text) ||
    /\b(?:last|previous|most recent|latest|newest)\s+(?:customer(?:'s)?(?:\s+(?:invoice|receipt|bill))?|invoice|receipt|bill|sale)\b|\b(?:customer|person|shopper|bill|invoice|receipt|sale)\s+(?:(?:who|that)\s+)?(?:we|i)\s+just\s+(?:served|printed|issued|rang up|made)\b|\bpich(?:h)?l[aeiy]+\s+(?:bill|receipt|sale)\b|अभी\s+(?:जो\s+)?बिल\s+(?:बनाया|काटा)/iu.test(
      text
    )
  );
}
function receiptOperation(question) {
  const text = question.trim().replace(/[’‘]/g, "'");
  if (
    guide.test(text) ||
    excludedReceiptRequest.test(text) ||
    /\b(?:supplier|vendor|purchase order|stock receipt|layout|template|printer|design|already|did not|nahi|nahin|mat)\b/i.test(
      text
    ) ||
    /\b(?:not|never|without|no|only show|status|history|rate|percentage|how many|how much)\b/i.test(
      text
    )
  )
    return;
  const localized = translatedCheckout(text);
  if (
    localized &&
    (unsupportedReceipt.test(text) ||
      /(?<!\p{L})(?:ne|non|nie|niemals)(?!\p{L})|(?<!\p{L})n['’]|வேண்டாம்|செய்யாத|கூடாது/iu.test(
        text
      ))
  )
    return;
  const refund =
    (localized &&
      /(?<!\p{L})(?:rembourser|remboursez|rembourse|realiza(?:r)? la devolución|tramita(?:r)? la devolución)(?!\p{L})/iu.test(
        text
      )) ||
    (localized &&
      /(?:prepara|prepare|prépare|bereite|mache|gestionar|procesa|processar|processe|efetue|effectue|erstatt|organisez|stell|veranlass).*(?:devolución|devolução|estorno|reembolso|remboursement|rückerstattung|rückzahlung)/iu.test(
        text
      )) ||
    /\b(?:customer|shopper|client)\s+(?:has\s+)?(?:returned|brought back)\s+(?:all|everything|the goods|the items)\b/i.test(
      text
    ) ||
    /\b(?:refund|return|reimburse(?:ment)?|take back|money back|give back|pay back|paise? wa+pa+s|paisa wa+pa+s)\b|திருப்பீடு|திரும்பப்?\s+பெற|वापस|रिफंड|रीफंड|प्रतिपूर्ति|திருப்பி|திருப்பிக்|பணத்தைத் திரும்ப/iu.test(
      text
    );
  const edit =
    (localized && /சரி செய்ய(?:வும்)?(?![\p{L}\p{M}])/u.test(text)) ||
    (localized &&
      /(?<!\p{L})(?:corregir|corrigir|corriger|corrige|rectifier|rectifie|rectificar|korrigier(?:e|en)|editar|modifier|bearbeiten|ajustar|correção|korrektur)(?!\p{L})/iu.test(
        text
      )) ||
    /\b(?:edit(?:or|ing)?|correct(?:ion)?|modify|amend(?:ment)?|revise|adjust|change|fix|update)\b|सुधार|बदलो|बदलें|திருத்த|மாற்ற/iu.test(
      text
    );
  if (refund === edit) return;
  if (
    /^(?:(?:please|can you|could you|would you)\s+)*(?:show|check|view|read|list|tell|did|was|is|has|what|when)\b/i.test(
      text
    )
  )
    return;
  return refund ? 'return' : 'editor';
}
// Cashback is also a reward or cash withdrawal. A receipt mention
// doesn't establish either a cash tender filter or consent to a return.
function cashbackRequest(text) {
  return (
    /\bcash[ -]?back\b/i.test(text) &&
    mostRecentCheckout(text) &&
    !guide.test(text) &&
    !/\b(?:refund|return|reward|points|promotion|earned|redeemed)\b/i.test(text)
  );
}
// Carry the whole basket across a clarification only when the entire
// instruction binds to the latest purchase. Never drop a quantity or exception.
const { purchaseRefundScope } = require('./ai-assist-receipt-language');
// Labels and follow-up recognition share one vocabulary. Candidate IDs
// remain on the server and are never accepted from the selected label.
const partyChoices = {
  en: { sale: 'Customer sale', supplier: 'Supplier purchase' },
  fr: { sale: 'Vente client', supplier: 'Achat fournisseur' },
  de: { sale: 'Kundenverkauf', supplier: 'Lieferanteneinkauf' },
  es: { sale: 'Venta al cliente', supplier: 'Compra al proveedor' },
  pt: { sale: 'Venda ao cliente', supplier: 'Compra do fornecedor' },
};
const partyLabels = new Map(
  Object.values(partyChoices).flatMap((choices) =>
    Object.entries(choices).map(([party, label]) => [label.toLowerCase(), party])
  )
);
function returnParty(question) {
  // Match only an unqualified party. The controller checks that the
  // immediately preceding message offered a full return and rechecks access.
  const text = question
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[.!]+$/u, '')
    .replace(/,? (?:please|thanks|por favor|merci|s’il vous plaît|s'il vous plaît)$/u, '')
    .replace(/^(?:i mean|i meant|me refiero a|je veux dire) /u, '');
  if (partyLabels.has(text)) return partyLabels.get(text);
  if (
    /^(?:(?:the )?(?:customer(?: sale)?|sale)|customer (?:wali|ki) sale|vente client|(?:le )?client|(?:al |el |o |ao )?cliente|venta al cliente|venda ao cliente)$/.test(
      text
    )
  )
    return 'sale';
  if (
    /^(?:(?:the )?(?:supplier(?: purchase)?|vendor)|supplier (?:wali|ki) purchase|achat fournisseur|(?:le )?fournisseur|(?:al |el )?proveedor|(?:o |ao )?fornecedor|compra al proveedor|compra do fornecedor)$/.test(
      text
    )
  )
    return 'supplier';
}
function ambiguousPurchaseRefund(text) {
  return (
    /\b(?:latest|last|previous|most recent) purchase\b/i.test(text) &&
    /\b(?:refund|reimburse(?:ment)?|money back)\b/i.test(text) &&
    !/\b(?:customer|supplier|vendor|receipt|invoice|purchase order|status|history|not|never)\b/i.test(
      text
    ) &&
    !guide.test(text) &&
    !excludedReceiptRequest.test(text)
  );
}
// A buyback can be a new purchase. Do not infer a sale return.
function receiptBuyback(text) {
  return (
    /(?<!\p{L})rückkauf(?!\p{L})/iu.test(text) &&
    translatedCheckout(text) &&
    !guide.test(text) &&
    !unsupportedReceipt.test(text)
  );
}
// Cancelling a purchase can mean correcting a payment or returning
// merchandise. Never select all lines until the operator distinguishes them.
function customerCancellation(text) {
  return /^(?:bitte )?(?:storniere|stornieren sie) den (?:(?:kompletten|gesamten) )?(?:letzten|neuesten|aktuellsten) (?:einkauf (?:vom kunden|des kunden)|kundenverkauf|verkauf an den kunden)[.!?]*$/u.test(
    text.normalize('NFC').toLowerCase().trim().replace(/\s+/gu, ' ')
  );
}
function ambiguousReversal(text) {
  if (customerCancellation(text)) return true;
  return (
    /\b(?:reverse|undo|roll back)\b/i.test(text) &&
    /\b(?:purchase|transaction|payment)s?\b/i.test(text) &&
    !guide.test(text) &&
    !excludedReceiptRequest.test(text) &&
    !/\b(?:supplier|vendor|purchase order|customer|refund|not|never|no|without|history)\b/i.test(
      text
    )
  );
}
// The latest-sale lookup has no print-state predicate. Keep that condition
// visible instead of letting a report response silently remove it.
function correctionQuestion(question, current) {
  const text = question.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim();
  if (
    /(?:corrigir|consertar|editar|retificar)/u.test(text) &&
    /(?:comprovante|recibo|cupom|venda)/u.test(text) &&
    /(?:não (?:foi |está |estiver )?impress[oa]|sem impressão|não imprimi)/u.test(text)
  )
    return 'Não consigo verificar a condição de impressão nesta consulta. Qual é o número do comprovante que deseja corrigir?';
  if (
    !current &&
    /(?:ரசீ|பில்)/u.test(text) &&
    /(?:திருத்த|சரி செய்ய)/u.test(text) &&
    !/[\p{N}#]/u.test(text) &&
    !mostRecentCheckout(text) &&
    !currentReceipt.test(text)
  )
    return 'எந்த ரசீதைத் திருத்த வேண்டும்? ரசீது எண் அல்லது கடைசி விற்பனை என்று குறிப்பிடுங்கள்.';
}
function receiptWorkflowRequest(text) {
  if (
    !mostRecentCheckout(text) ||
    /\b(?:how many|how much|count|report|rate|percentage)\b/i.test(text)
  )
    return false;
  if (receiptOperation(text)) return true;
  const operation =
    /\b(?:refund|return|reimburse(?:ment)?|money back|edit(?:ing)?|amend|correct)\b/i;
  const request =
    /\b(?:start|open|bring up|bring it up|process|prepare|issue|give back|take back)\b/i;
  return operation.test(text) && (request.test(text) || actionRequest(text));
}
function surplusPromotion(text) {
  return (
    /\b(?:markdowns?|on special|put on offer|discount\w*|clearance|promot\w*)\b/i.test(text) &&
    /\b(?:surplus|excess|overstock\w*|dormant|unsold|slow[- ]moving)\b/i.test(text) &&
    !/\b(?:apply|set|change|create|launch|activate|schedule|email|weekly|monthly|how to|explain|steps|publish|update)\b|[%₹$]/i.test(
      text
    )
  );
}

// A request to compose correspondence only opens an empty review form.
// Keep instructional questions and unrelated actions out of this path.
function messageRequest(question) {
  return (
    /^(?:please\s+)?(?:help me |can you |could you )?(?:compose|draft|write|prepare)\b/i.test(
      question.trim()
    ) &&
    /\b(?:message|note|email|text|sms|whatsapp|write to)\b/i.test(question) &&
    /\b(?:shoppers?|customers?|clients?|suppliers?|vendors?)\b/i.test(question) &&
    !/\b(?:how|guide|steps|explain|not|never|instead|cancel|send|schedule|publish)\b/i.test(
      question
    )
  );
}

function classifyGap(question, intent) {
  const text = question.toLowerCase().trim();
  if (require('./ask-posnic-retrieval').privateCredentialQuestion(question)) return null;
  if (intent === 'cost_of_goods_sold' && require('./ai-assist-income-language').soldCost(question))
    return null;
  if (intent === 'unknown' && messageRequest(question)) return 'action';
  if (
    ['recorded_total', 'receipt_average', 'gross_profit'].includes(intent) &&
    require('./ai-assist-report-language').salesHours(question)?.intent === intent
  )
    return null;
  if (intent === 'sales' && require('./ai-assist-report-language').salesActivity(question))
    return null;
  if (require('./ai-assist-report-language').tradingWindow(question)) return 'report';
  if (intent === 'receipt_average' && require('./ai-assist-report-language').receiptHours(question))
    return null;
  if (intent === 'no_sale_items' && require('./ai-assist-stock-window').parse(question))
    return null;
  if (
    intent === 'top_items' &&
    (require('./ai-assist-report-language').quantityLeaderScope(question) ||
      require('./ai-assist-report-language').rankingHours(question))
  )
    return null;
  if (availabilityScope(question)) return 'action';
  if (intent !== 'business_health' && require('./ai-assist-business-health').composite(text))
    return 'report';
  if (intent !== 'expiry_pricing' && require('./ai-assist-expiry-pricing').discovery(text))
    return 'report';
  const promotion = require('./ai-assist-promotion-review');
  if (
    !promotion.intents.includes(intent) &&
    intent !== 'promotion_performance' &&
    promotion.discovery(text) &&
    /\b(?:costs?|red|black|worthwhile|compare|contrast|lost|earned|contributed|revenue|turnover)\b/.test(
      text
    )
  )
    return 'report';
  if (
    !['after_hours', 'access_denials'].includes(intent) &&
    require('./ai-assist-outlet-exceptions').discovery(text)
  )
    return 'report';
  if (require('./ai-assist-stock-outliers').comparisonTopic(text)) return 'report';
  if (require('./ai-assist-customer-statement').discovery(text)) return 'report';
  if (intent === 'profit_opportunities') return null;
  if (intent === 'purchase_budget') return null;
  if (require('./ai-assist-purchase-budget').allocationTopic(text)) return 'report';
  if (intent !== 'clearance_review' && surplusPromotion(text)) return 'report';
  if (guide.test(text)) return null;
  // An anchored read-only lookup may explicitly exclude editing or refunds.
  if (
    /\bbar\s*codes?\b/.test(text) &&
    /\b(?:generate|assign|create|allocate)\b/.test(text) &&
    /\b(?:products?|items?|skus?|missing|without|uncoded)\b/.test(text)
  )
    return 'action';
  if (intent === 'recent_sales' && require('./ask-posnic.service').recentRequest(question)?.single)
    return null;
  if (
    /\b(?:coupons?|promo(?:tion)?s?|offers?|discount codes?)\b/.test(text) &&
    /\b(?:switch off|stop|turn off|retire|deactivate|disable|close|schedule|issue|create|set up|launch|make(?!\s+(?:any\s+)?money\b)|generate)\b/.test(
      text
    )
  )
    return 'action';
  if (
    /\b(?:loyalty|rewards?|points)\b/.test(text) &&
    /\b(?:programme?|scheme|system|plan)\b/.test(text) &&
    /\b(?:create|introduce|start|launch|establish|enable|activate|set up)\b/.test(text)
  )
    return 'action';
  if (
    /\b(?:customer|client|pricing)\b/.test(text) &&
    /\b(?:group|category|tier|segment)\b/.test(text) &&
    /\b(?:open|establish|introduce|start|create|set up|make|add)\b/.test(text)
  )
    return 'action';
  if (
    /\b(?:customers?|clients?|members?)\b/.test(text) &&
    /\d\s*%/.test(text) &&
    /\b(?:discount|off)\b/.test(text) &&
    /\b(?:arrange|offer|give|apply|set|create|permanent|ongoing)\b/.test(text)
  )
    return 'action';
  if (
    /\b(?:category|product group|item group|product department)\b/.test(text) &&
    /\b(?:create|set up|add|start|introduce|make)\b/.test(text)
  )
    return 'action';
  if (
    /\b(?:prices?|pricing)\b/.test(text) &&
    /\b(?:raise|increase|lift|bump|reduce|lower|decrease|cut|drop)\b/.test(text) &&
    /%|percent/.test(text)
  )
    return 'action';
  if (
    /\b(?:goods|merchandise|inventory|shelves|stock)\b/.test(text) &&
    /\b(?:tied up|locked up|capital|worth|valuation|value)\b/.test(text) &&
    !actionRequest(question)
  )
    return 'report';
  if (
    /\b(?:broken|damaged|lost|counted|physical count|stocktake)\b/.test(text) &&
    /\b(?:log|write|put|enter|register|record|mark|adjust|counted)\b/.test(text) &&
    /\d/.test(text)
  )
    return 'action';
  if (
    /\b(?:send|shift|move|relocate|transfer|dispatch)\b/.test(text) &&
    /\bfrom\b.+\bto\b/.test(text) &&
    /\b(?:stock|packs?|units?|sku|inventory|pieces?)\b/.test(text) &&
    /\d/.test(text)
  )
    return 'action';
  if (
    /^(?:(?:please|could you|can you)\s+)*(?:post|collect|record|receive|apply)\b/i.test(text) &&
    /\b(?:invoice|inv-[\w-]+)\b/i.test(text) &&
    /\b(?:payment|cash|collection|upi|transfer|card|cheque)\b/i.test(text)
  )
    return 'action';
  if (
    !(
      intent === 'gross_profit' &&
      require('./ai-assist-income-language').expenseBasis(text) === 'gross_profit'
    ) &&
    !actionRequest(question) &&
    /\b(?:costs?|prices?|pricing|priced|costed)\b/.test(text) &&
    /\b(?:missing|without|never|lack|blank|unset|unpriced|unrecorded|no)\b/.test(text)
  )
    return 'report';
  if (
    /\b(?:catalog(?:ue)?|product listing)\b/.test(text) &&
    /\b(?:copy(?:ing)?|share|sharing|assign|publish|replicate)\b/.test(text)
  )
    return 'action';
  if (
    /\b(?:bundle|combo|kit)\b/.test(text) &&
    /\b(?:build|put together|set up|assemble|create|call|name)\b/.test(text)
  )
    return 'action';
  if (
    /\b(?:discontinu(?:e|ed)|withdraw|retire|stop offering|take .+ off (?:the )?(?:menu|till|sale))\b/i.test(
      text
    )
  )
    return 'action';
  if (cashbackRequest(text)) return 'interpret';
  if (
    receiptBuyback(text) ||
    purchaseRefundScope(text) ||
    ambiguousPurchaseRefund(text) ||
    ambiguousReversal(text) ||
    receiptWorkflowRequest(text)
  )
    return 'action';
  if (
    commerceReports.some((key) => reportCapabilities[key].intent === intent) &&
    /\b(?:and (?:also |which |how |what |show )|as well as)\b/i.test(text)
  )
    return 'report';
  if (
    ['unknown', 'sales', 'recent_sales', 'receipt_help'].includes(intent) &&
    actionRequest(question)
  )
    return 'action';
  if (intent === 'receipt_help' && settlementTopic(text)) return 'report';
  if (intent === 'receipt_help' && /\b(?:typical|usual|worth|value|size)\b/.test(text))
    return 'report';
  if (intent !== 'sales' && intent !== 'unknown') return null;
  if (!metricWords.test(text)) return intent === 'unknown' ? 'interpret' : null;
  // Match the entire date expression with the executor's calendar grammar.
  // A name, comparison or additional filter must stay with the planner.
  if (intent === 'sales') {
    const dated =
      /^(?:please )?(?:(?:show(?: me)?|give me|what (?:is|was|are|were)) )?(?:(?:our|my|the) )?(?:total )?(?:sales(?: total| summary| report)?|revenue|takings) (.+)$/.exec(
        text
      );
    if (
      dated &&
      require('./ai-assist-largest-bill').calendarOnly.test(
        dated[1].replace(/^from (?=.+ (?:to|through|until) )/, '')
      )
    )
      return null;
  }
  // Only a complete unqualified sales request may use the outlet-wide summary.
  const bare = text
    .replace(/\b(today|yesterday)['’]s\b/g, '$1')
    .replace(/\b(?:today|yesterday|(?:this|last|previous) (?:week|month|year))\b/g, '')
    .replace(/[?!.]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const metric = bare
    .replace(
      /^(?:please )?(?:show(?: me)?|give me|what (?:is|was|are|were)|how are|how many)\s+/,
      ''
    )
    .replace(/^(?:our|my|the)\s+/, '')
    .replace(/\s+for$/, '');
  if (
    intent === 'sales' &&
    (/^(?:total )?(?:sales?(?: total| summary| report)?|revenue|takings|transactions?)$/.test(
      metric
    ) ||
      /^(?:what did we sell|how much did (?:we|i) sell)$/.test(bare))
  )
    return null;
  return 'report';
}

// A name is data for the customer lookup. It never becomes a database expression.
// Keep the customer's spelling for lookups and masked disambiguation prompts.
// Extract the date separately so a translated date never becomes an all-time search.
function customerSalesReply(question) {
  const text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/^(?:and|so) /i, '');
  if (
    /^(?:how much(?: (?:in total|altogether|did (?:he|she|they) spend))?|what (?:was|is) the total|total amount)$/i.test(
      text
    )
  )
    return 'amount';
  if (/^how many (?:receipts|bills|invoices)(?: (?:was|is) that)?$/i.test(text)) return 'count';
  return null;
}
function customerReceiptReply(question) {
  return /^(?:(?:please|can you|could you) )?(?:show(?: me)?|list|display|pull up|find) (?:his|her|their|the|those|these|that customer['’]s) (?:receipts|bills|invoices)[?.!]*$/i.test(
    question.trim()
  );
}
// Normalize the request and selector separately so names, product labels
// and invoice identifiers keep their literal values.
function invoiceWording(question) {
  return question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(
      /^(?:(?:can|could|would) you )?(?:please )?(?:locate|find|look up|search(?: for)?) /i,
      'find '
    )
    .replace(
      /^((?:find|show|list|get)(?: me)? (?:(?:the|all|an?|my) )?(?:invoices?|bills?|receipts?) )by using (?:the )?/i,
      '$1by '
    );
}

function customerInvoices(question, allowShorthand = false) {
  const text = invoiceWording(question)
    .replace(/[.!?]+$/, '')
    .replace(/,? (?:please|pls|plz)$/i, '')
    .replace(/^(?:pls|plz) /i, '')
    .replace(/^y['’]day /i, 'yesterday ')
    .replace(/ y['’]day$/i, ' yesterday');
  const result = (name, period) =>
    name && /^[\p{L}\p{M}][\p{L}\p{M}\p{N} .’'-]{0,99}$/u.test(name) ? { name, period } : null;
  const romance =
    /^(?:(?:mu[eé]strame|muestra|mostre|ver|listar) )?(?:(?:las|as|los|os) )?(?:facturas?|faturas?|recibos?) (?:de (ayer|hoy|ontem|hoje) )?(?:del|do|de) (?:cliente )?(.+?)(?: de (ayer|hoy|ontem|hoje))?$/iu.exec(
      text
    );
  if (romance) {
    if (romance[1] && romance[3]) return null;
    const day = romance[1] || romance[3];
    return result(romance[2], day && (/^(ayer|ontem)$/i.test(day) ? 'yesterday' : 'today'));
  }
  const hindi =
    /^(?:(आज|कल) )?(?:ग्राहक )?(.+?) (?:के|की) (?:(आज|कल) (?:के|की) )?(?:बिल|रसीदें?|इनवॉइस)(?: दिखाओ| दिखाएं| दिखाएँ)?$/u.exec(
      text
    );
  if (hindi) {
    if (hindi[1] && hindi[3]) return null;
    const day = hindi[1] || hindi[3];
    return result(hindi[2], day && (day === 'कल' ? 'yesterday' : 'today'));
  }
  const romanHindi =
    /^(?:(aaj|kal) )?(?:customer )?(.+?) (?:ka|ke|ki) (?:(aaj|kal) (?:ka|ke|ki) )?(?:bills?|receipts?|invoices?)(?: dikhao| dikhaiye)?$/iu.exec(
      text
    );
  if (romanHindi) {
    if (romanHindi[1] && romanHindi[3]) return null;
    const day = romanHindi[1] || romanHindi[3];
    return result(romanHindi[2], day && (/^kal$/i.test(day) ? 'yesterday' : 'today'));
  }
  const tamil =
    /^(?:(இன்று|இன்றைய|நேற்று|நேற்றைய) )?(.+?) (?:வாடிக்கையாளரின்|அவர்களின்) (?:ரசீதுகளைக்|ரசீதுகளை|ரசீதுகள்|பில்களை|பில்கள்)(?: காட்டு| காட்டுங்கள்)?$/u.exec(
      text
    );
  if (tamil)
    return result(tamil[2], tamil[1] && (tamil[1].startsWith('நே') ? 'yesterday' : 'today'));
  const body = text
    .replace(/^(?:(?:i )?need|any|are there any) /i, '')
    .replace(
      /^(?:(?:can|could|would) you )?(?:please )?(?:(?:can|could|may) (?:i|we) (?:see|get|view)|(?:find|show|display|list|get|pull up|look up|search(?: for)?)(?: me)?) /i,
      ''
    )
    .replace(/^(?:the|all(?: of)?(?: the)?) /i, '');
  const period = '(?:today|yesterday|yday|(?:this|last) (?:week|month|year))';
  const normalizeDay = (value) => (/^yday$/i.test(value) ? 'yesterday' : value);
  const suffix = new RegExp(' (?:for |from |frm )?(' + period + ')$', 'i').exec(body);
  const phrase = suffix ? body.slice(0, suffix.index) : body;
  const prefix = new RegExp('^(' + period + ")(?:['’]s)? ", 'i').exec(phrase);
  if (prefix && suffix) return null;
  const rest = prefix ? phrase.slice(prefix[0].length) : phrase;
  const day = normalizeDay(prefix?.[1] || suffix?.[1]);
  const document = '(?:(?:cash|(?:(?:credit|debit)[ -])?card|upi) )?(?:invoices?|bills?|receipts?)';
  // Keep the count attached to the customer, never to a shop-wide list.
  const latest =
    '(?:last|latest|most recent) ([0-9]+|[a-z]+(?:[ -][a-z]+)?) (?:receipts|bills|invoices)';
  const single =
    /^(?:customer )?(.+?)['’]s (?:last|latest|most recent) (?:invoice|bill|receipt)$/iu.exec(rest);
  const owned = single || new RegExp("^(?:customer )?(.+?)['’]s " + latest + '$', 'iu').exec(rest);
  const requested = new RegExp(
    '^' + latest + ' (?:for|from|belonging to) (?:customer )?(.+)$',
    'iu'
  ).exec(rest);
  if (owned || requested) {
    // A date after "from" or "for" belongs to the outlet report, not a customer.
    if (requested) {
      const range = 'from ' + requested[2];
      if (
        require('./ask-posnic.service').allTime.test(range) ||
        require('./ai-assist-largest-bill').hasExplicitWindow(range)
      )
        return null;
    }
    const customer = result(owned ? owned[1] : requested[2], day);
    const count = single
      ? 1
      : require('./ai-assist-largest-bill').reportQuantity(owned ? owned[2] : requested[1]);
    if (
      !customer ||
      /^(?:me|my|our|us|today|yesterday|this|last|all|the shop|the outlet)$/i.test(customer.name) ||
      /\b(?:except|excluding|including|between|since|during|with items|with cash|with card|with upi|and|by cashier|paid by|across)\b/i.test(
        customer.name
      ) ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > 100
    )
      return null;
    return { ...customer, customerLimit: count };
  }
  const owner = new RegExp("^(?:customer )?(.+?)['’]s " + document + '$', 'iu').exec(rest);
  if (owner) return result(owner[1], day);
  // A dated name can sit on either side of the document label. Keep report
  // filters and actions out of the implicit customer slot.
  const short =
    (day &&
      /^(?:bills?|invoices?|receipts?) (?:customer )?([\p{L}\p{M}.’'-]+(?: [\p{L}\p{M}.’'-]+){0,2})$/iu.exec(
        rest
      )) ||
    /^(?:customer )?([\p{L}\p{M}.’'-]+(?: [\p{L}\p{M}.’'-]+){0,2}?) (?:(today|yesterday|yday) )?(?:bills?|receipts?|invoices?|inv)$/iu.exec(
      rest
    );
  if (
    allowShorthand &&
    short &&
    (day || short[2]) &&
    !(day && short[2]) &&
    !/\b(?:today|yesterday|yday|this|last|latest|previous|first|recent|most|all|new|any|my|our|your|a|an|the|to|in|is|was|has|did|are|anyone|which|what|where|who|when|from|for|of|and|or|by|with|customer|customers|employee|staff|supplier|vendor|products?|items?|cashier|branch|outlet|shop|summary|details|report|history|status|design(?:er)?|settings?|format(?:ting)?|layout|logo|headers?|footers?|templates?|paper|printer|fonts?|width|margins?|sales?|total|how|many|count|number|highest|lowest|biggest|largest|smallest|top|average|cash|card|discount|tax|credit|debit|upi|paid|unpaid|pending|due|outstanding|open|cancelled|canceled|void|refunded|returned|refund|return|reprint|print|send|email|create|make|add|delete|edit|change|cancel|update|copy|show|find|get|list|check)\b/i.test(
      short[1]
    )
  )
    return result(short[1], day || normalizeDay(short[2]));
  const target = new RegExp(
    '^' +
      document +
      ' (?:(?:from |for )?(' +
      period +
      ') )?(?:for|from|of) (?:(?:the )?customer (?:(?:called|named) )?)?(.+)$',
    'iu'
  ).exec(rest);
  if (!target || (day && target[1])) return null;
  return result(target[2], day || normalizeDay(target[1]));
}
// Parse the boundaries of receipt filters before customer or tender matching.
// Keep product and customer labels literal, including words like Cash and Card.
function customerProductSearch(text, trailingPeriod) {
  const head =
    /^(?:(?:please )?(?:find|look up|search(?: for)?|show|list|get)(?: me)? )?(?:(?:the|all|an?) )?(?:(today|yesterday|(?:this|last) (?:week|month|year))(?:['\u2019]s)? )?(?:(cash|(?:(?:credit|debit)[ -])?card|upi|paid|unpaid|outstanding|unsettled) )?(?:sales? )?(?:invoices?|bills?|receipts?) (.+)$/iu.exec(
      text
    );
  if (!head || (head[1] && trailingPeriod)) return null;
  const forward =
    /^(?:for|from) (?:customer )?(.{1,100}?) (?:containing|with (?:the )?(?:item|product)) (.{1,100})$/iu.exec(
      head[3]
    );
  const reverse =
    !forward &&
    /^(?:containing|with (?:the )?(?:item|product)) (.{1,100}?) for customer (.{1,100})$/iu.exec(
      head[3]
    );
  if (!forward && !reverse) return null;
  const customer = (forward ? forward[1] : reverse[2]).trim();
  const value = (forward ? forward[2] : reverse[1]).trim();
  if (!value || !/^[\p{L}\p{M}][\p{L}\p{M}\p{N} .\u2019'-]{0,99}$/u.test(customer)) return null;
  // Insert disambiguation after the matched name, even if it also occurs in the product.
  const customerEnd = forward
    ? text.length -
      head[3].length +
      head[3].match(/^(?:for|from) (?:customer )?/i)[0].length +
      customer.length
    : text.length;
  const settlement = /^(?:paid|unpaid|outstanding|unsettled)$/i.test(head[2])
    ? head[2].toLowerCase() === 'paid'
      ? 'paid'
      : 'unpaid'
    : null;
  return {
    field: 'product',
    value,
    customer,
    period: head[1] || trailingPeriod,
    ...(settlement ? { settlement, tender: '' } : { tender: head[2] || '' }),
    customerEnd,
  };
}
// A correction is only meaningful immediately after a failed customer lookup.
// A short refinement is meaningful only immediately after an identified
// customer's invoice list. Never turn an unrecognised clause into a wider list.
function invoiceRefinement(question) {
  const text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(/\s+/g, ' ');
  if (
    /^(?:(?:how much|what['’]s the total|what is the total|total)(?: (?:altogether|in total|for (?:these|those|the listed|these listed) (?:invoices|receipts|bills)|for (?:these|those|them)))?|add (?:these|those|them) up)$/i.test(
      text
    )
  )
    return { total: true };
  const open =
    /^(?:open|view|show)(?: (?:receipt|bill|invoice))? #?((?=[\w./-]*\d)[\w./-]{1,100})$/i.exec(
      text
    );
  if (open) return { number: open[1] };
  const date = /(?:^| )((?:today|yesterday|(?:this|last) (?:week|month|year)))(?: instead)?$/i.exec(
    text
  );
  const phrase = (date ? text.slice(0, date.index) : text).replace(/ instead$/i, '');
  if (date && !phrase && / instead$/i.test(text)) return { period: date[1] };
  const named =
    /^(?:(?:show|list|find)(?: me)? )?([\p{L}][\p{L}\p{M} .’'-]{0,99})['’]s (cash|card|upi|paid|unpaid) (?:ones|bills|invoices|receipts)$/iu.exec(
      phrase
    );
  const filter = named
    ? [named[0], named[2]]
    : /^(?:(?:show|list|find)(?: me)? )?(?:(?:only|just) )?(?:the )?(cash|upi|card|unpaid|outstanding|paid)(?: (?:ones|sales invoices|invoices|bills|receipts))?(?: only)?$/i.exec(
        phrase
      );
  const product =
    /^(?:(?:show|list|find)(?: me)? )?(?:(?:only|just) )?(?:the )?(?:(paid|unpaid|outstanding) )?(?:ones|invoices|bills|receipts) (?:with|containing) (.{1,100})$/i.exec(
      phrase
    );
  const person =
    /^(?:(?:how|what) about |(?:the )?same for |and for |just )(?:(?:customer )?(.+?))(?:['’]s)?$/i.exec(
      phrase
    ) ||
    (/ instead$/i.test(text) && /^(.+)$/.exec(phrase));
  const value = product?.[2] || person?.[1];
  if (filter) {
    const kind = filter[1].toLowerCase();
    return {
      name: named?.[1],
      period: date?.[1],
      ...(/^(cash|card|upi)$/.test(kind)
        ? { tender: kind }
        : { selector: { field: kind === 'paid' ? 'paid' : 'unpaid' } }),
    };
  }
  if (
    !value ||
    !/^[\p{L}][\p{L}\p{M}\p{N} .’'-]{0,99}$/u.test(value) ||
    /\b(?:and|or|not|except|without|from|since|between|only|today|yesterday|last|week|month|year|instead|sales|stock|profit|low|payments?|invoices?|receipts?|bills?|print|refund|delete|return|sell|buy|add|remove|cancel|total|those|them|others?|that|these|it)\b/i.test(
      value
    )
  )
    return null;
  if (product)
    return {
      selector: {
        field: 'product',
        value,
        ...(product[1]
          ? { settlement: product[1].toLowerCase() === 'paid' ? 'paid' : 'unpaid' }
          : {}),
      },
      period: date?.[1],
    };
  if (
    /\b(?:cash|card|upi|paid|unpaid|outstanding)\b/i.test(value) ||
    (/^just /i.test(phrase) && !/['’]s$/i.test(phrase))
  )
    return null;
  return { name: value, period: date?.[1] };
}
function invoiceFilters(edit, prior, tender) {
  // Item and settlement are independent dimensions of the same invoice list.
  // Changing one must not silently drop the other, including on refresh.
  const product =
    edit.selector?.field === 'product' ? edit.selector : prior?.field === 'product' ? prior : null;
  const status = (selection) =>
    selection?.field === 'product' ? selection.settlement : selection?.field;
  const settlement = status(edit.selector) || status(prior);
  const selector =
    product && ['paid', 'unpaid'].includes(settlement)
      ? { field: 'product', value: product.value, settlement }
      : edit.selector || prior;
  if (settlement === 'unpaid' && (edit.tender || tender)) return { unsupported: true };
  return { selector };
}

function refineCustomerInvoices(edit, previous) {
  if (
    !edit ||
    previous?.intent !== 'customer_revenue' ||
    !previous.customer_id ||
    !previous.customer_name ||
    !previous.recent_sales?.periodList ||
    !previous.scope?.branch_id ||
    !previous.scope.to ||
    previous.customer_profile
  )
    return null;
  if (edit.number) {
    const matches = previous.recent_sales.entries.filter((row) =>
      [row.receipt, row.invoiceNumber].some(
        (v) => v && String(v).toLowerCase() === edit.number.toLowerCase()
      )
    );
    return matches.length
      ? {
          reference: {
            field: 'view',
            position:
              matches.length === 1 ? previous.recent_sales.entries.indexOf(matches[0]) + 1 : 0,
            expectedId: matches[0].id,
          },
        }
      : null;
  }
  const { selector, unsupported } = invoiceFilters(
    edit,
    previous.scope.invoice_selector,
    previous.scope.tender
  );
  if (unsupported) return { unsupported: true };
  return {
    intent: 'customer_revenue',
    receiptBranch: previous.scope.branch_id,
    period: edit.period ? require('./ask-posnic.service').periodFrom(edit.period) : previous.period,
    reuseReportWindow: !edit.period,
    invoiceEdit: {
      ...(edit.total ? { totalOf: previous.recent_sales.entries } : {}),
      name: edit.name,
      selector,
      tender: edit.tender || previous.scope.tender || null,
    },
  };
}

function invoiceDateReply(question) {
  return /^(?:(?:what|how) about |and |for )?(today|yesterday|(?:last|this) (?:week|month|year))(?: instead)?[?!.]*$/i.exec(
    question.trim()
  );
}

function invoiceCorrection(question, previous, branch) {
  const retry = previous?.invoice_retry;
  if (previous?.intent !== 'customer_revenue' || !retry || retry.branch !== String(branch))
    return null;
  const dateOnly = invoiceDateReply(question);
  const edit = dateOnly ? { period: dateOnly[1] } : invoiceRefinement(question);
  if (edit && !edit.name && (edit.selector || edit.tender || edit.period)) {
    // A filter is not a correction to the spelling of the customer's name.
    // Repeat the scoped lookup so a duplicate still needs a fresh selection.
    if (!retry.lookupName || retry.profile) return null;
    const { selector, unsupported } = invoiceFilters(edit, retry.selector, retry.tender);
    if (unsupported) return { unsupported: true };
    return {
      ...retry,
      name: retry.lookupName,
      selector,
      tender: edit.tender || retry.tender,
      ...(edit.period
        ? { newPeriod: require('./ask-posnic.service').periodFrom(edit.period) }
        : {}),
    };
  }
  const value = question
    .trim()
    .replace(/^(?:i meant\b|sorry[ ,]+(?:i meant )?|customer(?: name)?[ :]+|it['’]s)\s*/i, '')
    .replace(/\.$/, '');
  const phone = /^\+?[\d ()-]+$/.test(value) && value.replace(/\D/g, '');
  if (
    phone
      ? !/^\d{5,15}$/.test(phone)
      : !/^[\p{L}][\p{L}\p{M}\p{N} .’'-]{0,99}$/u.test(value) ||
        /^(?:today|yesterday|this|last|now|instead|yes|no|thanks|cancel|stop|show|find|list|sales|stock|help|what|how|print|reprint|return|refund)\b/i.test(
          value
        )
  )
    return null;
  return {
    ...retry,
    name: phone ? undefined : value,
    phone: phone || undefined,
  };
}

function invoiceSearch(question) {
  const text = invoiceWording(question).replace(/[.!?]+$/, '');
  const time = /\s+(?:for\s+)?(today|yesterday|(?:this|last) (?:week|month|year)|all time)$/i.exec(
    text
  );
  const openText = time ? text.slice(0, time.index) : text;
  const combined = customerProductSearch(openText, time?.[1]);
  if (combined) return combined;
  // Keep the whole invoice subject and customer filter. A list of balances
  // cannot identify individual receipts that still need payment.
  const subject = openText.replace(
    /^(?:please )?(?:(?:find|locate|show|list|get)(?: me)? |which |are there )(?:any |all |the )?/i,
    ''
  );
  const open =
    /^(?:all )?(?:unpaid|outstanding|unsettled) (?:sales? )?(?:invoices?|bills?|receipts?)(?: for (?:customer )?(.+))?$/iu.exec(
      subject
    ) ||
    /^(?:sales? )?(?:invoices?|bills?|receipts?) (?:(?:that|which) )?(?:(?:are|is|remain|remains) (?:still )?(?:unpaid|outstanding|unsettled)|(?:(?:have not|has not|haven['’]t|hasn['’]t) been|(?:have|has) yet to be) (?:fully )?paid(?: yet)?)(?: for (?:customer )?(.+))?$/iu.exec(
      subject
    );
  if (open) return { field: 'unpaid', customer: open[1], period: time?.[1] };
  const request =
    /^(?:please\s+)?(?:find|look up|search(?: for)?|show|list|get)(?: me)?\s+(?:(?:the|all|an?)\s+)?(?:invoices?|bills?|receipts?)\s+(.+)$/iu.exec(
      text
    );
  if (!request) return null;
  const period =
    /\s+(?:for\s+)?(today|yesterday|(?:last|this) (?:week|month|year)|all time)$/i.exec(request[1]);
  const selector = period ? request[1].slice(0, period.index) : request[1];
  const phone =
    /^(?:(?:for|by|with|using)\s+)?(?:customer\s+)?(?:phone|mobile)(?:\s+number)?\s*[:#]?\s*(\+?[\d() -]+)$/i.exec(
      selector
    );
  if (phone) {
    const digits = phone[1].replace(/\D/g, '');
    if (digits.length >= 5 && digits.length <= 15)
      return { field: 'phone', value: digits, period: period?.[1] };
  }
  const product =
    /^(?:containing|with (?:the )?(?:item|product)|for (?:the )?(?:item|product)|(?:by|using) (?:item|product))\s+(.{1,100})$/iu.exec(
      selector
    );
  if (product) return { field: 'product', value: product[1].trim(), period: period?.[1] };
  const number =
    /^(?:(?:by |using )?(?:invoice |receipt |bill )?(?:number|no\.?|id)\s*[:#]?\s*|#)([\w./-]{1,100})$/i.exec(
      selector
    );
  const identifier = number?.[1] || (/^(?=[\w./-]*\d)[\w./-]{1,100}$/.test(selector) && selector);
  if (identifier) return { field: 'number', value: identifier, period: period?.[1] };
  return null;
}
function customerActivity(question) {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '')
    .replace(/ (?:today|yesterday|(?:this|last) (?:week|month|year)|all time)$/i, '');
  const subject = text.replace(/^(?:(?:can you|please) )?(?:check|see) (?:whether|if) /i, 'did ');
  const questionForm =
    /^(?:did|has) (?:customer )?(.+?) (?:has )?(?:(?:buy|bought|purchase|purchased) (?:anything|something)|(?:make|made) (?:a purchase|any purchases)|shop(?: here)?)$/iu;
  const requestForm = /^(?:are there )?any purchases by (?:customer )?(.+)$/iu;
  const name = (questionForm.exec(subject) || requestForm.exec(subject))?.[1];
  return name &&
    /^[\p{L}\p{M}][\p{L}\p{M}\p{N} .’'-]{0,99}$/u.test(name) &&
    !/\b(?:i|me|we|us|you|they|them|he|she|it|anyone|anybody|someone|everyone|customers?|staff|supplier|vendor|employee|cashier|business|shop|store|outlet|branch|except|excluding|including|between|since|and|or|during|from|for|today|yesterday|week|month|year)\b/i.test(
      name
    )
    ? name
    : null;
}
function lifetimeSpend(question) {
  const text = question
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[?.!]+$/, '');
  const match =
    /^(?:how much (?:has|did) (?:customer )?(.+?) (?:spent|spend) (?:in total|overall|in all|over all time)|what (?:is|was) the total (?:amount|sum) (?:that )?(?:customer )?(.+?) (?:has )?spent|(?:show|what is) (?:customer )?(.+?)['’]s (?:total|lifetime) (?:spend|spending))$/iu.exec(
      text
    );
  const name = match?.slice(1).find(Boolean);
  if (
    !name ||
    !/^[\p{L}\p{M}][\p{L}\p{M}\p{N} .’'-]{0,99}$/u.test(name) ||
    /\b(?:i|we|you|they|he|she|it|everyone|customers|staff|supplier|vendor|employee|cashier|business|shop|store|outlet|branch|except|excluding|including|between|since|and|during|from|today|yesterday|week|month|year)\b/i.test(
      name
    )
  )
    return null;
  return name;
}
function namedRevenue(question) {
  const period =
    '(?:today|yesterday|this (?:week|month|year)|last (?:week|month|year)|all[ -]time)';
  const text = question
    .trim()
    .replace(/[?.!]+$/, '')
    .replace(new RegExp('\\s+(?:for )?' + period + '$', 'i'), '');
  const match = text.match(
    /^(?:how much (?:revenue|business|money) did (.+?) (?:bring in|generate|spend)|how much did (.+?) spend|(?:show |what (?:are|were) )?(?:total )?(?:sales|revenue) (?:for|from) (?:customer )?(.+?))$/i
  );
  const name = match?.slice(1).find(Boolean)?.trim();
  return name &&
    /^[\p{L}\p{M}][\p{L}\p{M}\p{N} .’'-]{0,99}$/u.test(name) &&
    !/\b(?:except|excluding|including|between|since|and|during|from|today|yesterday|week|month|year|all time)\b/i.test(
      name
    )
    ? name
    : null;
}
// Availability changes have one direction and one complete product reference.
// Keep modifiers outside the provider's control, including for JSON-only models.
function availabilityScope(question) {
  const text = question
    .trim()
    .replace(/^(?:(?:please|can you|could you|would you|i want you to)\s+)+/i, '')
    .replace(/[?!.]+$/, '');
  const restore =
    /^(?:make\s+(.+?)\s+available(?: for sale)? again|(?:bring|put)\s+(.+?)\s+back on (?:sale|the till|the menu)|(?:start offering|resume selling|reactivate|unarchive)\s+(.+?)(?:\s+again)?)$/i;
  const withdraw =
    /^(?:stop offering|stop selling|withdraw|discontinue|take)\s+(.+?)(?:\s+(?:for sale|from sale|off (?:sale|the till|the menu)))?$/i;
  const request = text.replace(/^(?:do not|don['’]t|never)\s+/i, '');
  // Match equivalent word orders before choosing a direction. Retain trailing
  // conditions so they still stop the request before any tool is offered.
  const plain = request
    .replace(
      /^(bring|put)\s+back\s+(.+?)\s+(?:to|on)\s+(the menu|the till|sale)\b/i,
      '$1 $2 back on $3'
    )
    .replace(/^(bring|put)\s+(.+?)\s+on\s+(the menu|the till|sale)\s+again\b/i, '$1 $2 back on $3')
    .replace(
      /^make\s+(.+?)\s+available for sale\b(?!\s+again\b)/i,
      'make $1 available for sale again'
    )
    .replace(/^remove\s+(.+?)\s+from\s+(the menu|sale)\b/i, 'take $1 off $2');
  if (/\d\s*(?:%|percent\b)|\b(?:discount|coupon)\b/i.test(plain)) return null;
  if (
    /^(?:reactivate|unarchive)\s+(?:the\s+)?(?:customer|employee|account|supplier|subscription|user|outlet|branch)\b/i.test(
      plain
    )
  )
    return null;
  const opening = restore.exec(plain);
  if (
    /^withdraw\b/i.test(plain) &&
    !/^withdraw\s+(?:(?:the\s+)?(?:sku|product|item)\s+|.+\s+from sale$)/i.test(plain)
  )
    return null;
  const closing =
    !opening &&
    (!/^take /i.test(plain) || / off (?:sale|the till|the menu)$/i.test(plain)) &&
    withdraw.exec(plain);
  const saleTopic =
    /^(?:make|bring|put)\b.*\b(?:available(?: for sale)? again|back on (?:sale|the till|the menu))\b/i.test(
      plain
    ) || /^take\b.*\boff (?:sale|the menu|the till)\b/i.test(plain);
  if (!opening && !closing && !saleTopic) return null;
  const clarify = (answer) => ({ reply: { mode: 'clarification', answer, suggestions: [] } });
  if (request !== text) return clarify('I left product availability unchanged.');
  if (
    /\b(?:unless|if|except|when|after|before|tomorrow|later|next|until|every|schedule|tonight)\b/i.test(
      text
    )
  )
    return clarify(
      'Availability changes take effect when approved. I haven’t scheduled a change or applied a condition. Ask for one SKU when you’re ready.'
    );
  if (/\b(?:and|or|all|both|outlets?|branches)\b|[,;]/i.test(text))
    return clarify(
      'Which single product should change at this outlet? Give one SKU at a time. Nothing changed.'
    );
  const product = (opening || closing)
    ?.slice(1)
    .find(Boolean)
    ?.replace(/^(?:the\s+)?(?:sku|product|item)\s+/i, '')
    .trim();
  if (
    !product ||
    /\b(?:stock|backup|deleted|refund|returns?|never|not|without|instead|don['’]t)\b/i.test(product)
  )
    return clarify(
      'Give one product name or SKU to review its sale availability. Stock and deleted records are managed separately.'
    );
  return { product, normalized: plain, tool: opening ? 'restore_product' : 'withdraw_product' };
}

function actionPreview(plan, question) {
  const fields = plan?.arguments;
  if (
    !fields ||
    !Object.values(fields).every(
      (v) => typeof v === 'string' && v.trim() && question.toLowerCase().includes(v.toLowerCase())
    )
  )
    return null;
  let command;
  if (
    ['coupon_retire', 'customer_coupon', 'quantity_coupon', 'seasonal_coupon'].includes(
      plan.command
    )
  )
    command = require('./ai-assist-coupons').modelCommand(plan.command, fields, question);
  if (
    plan.command === 'loyalty_program' &&
    Object.keys(fields).length === 0 &&
    /\b(?:loyalty|rewards?|points)\b/i.test(question) &&
    /\b(?:programme?|scheme|system|plan)\b/i.test(question) &&
    /\b(?:create|open|introduce|start|set up|launch|establish|enable|activate)\b/i.test(question) &&
    !/\b(?:don't|never|not|except|if|discount|rate|per|every|only|expiry|tiers?|branches|outlets|employees?|staff|referrals?)\b|[\d%]/i.test(
      question
    )
  )
    command = 'Create a loyalty rewards programme';
  if (
    plan.command === 'customer_group' &&
    Object.keys(fields).length === 1 &&
    fields.name &&
    /\b(?:customer|client|pricing)\b/i.test(question) &&
    /\b(?:group|category|tier|segment)\b/i.test(question) &&
    /\b(?:create|open|introduce|start|set up|make|add|establish)\b/i.test(question) &&
    !/\b(?:don't|never|not|except|if|price list|discount|tax|outlets?|branches|delete|remove|rename|assign|move|products?|items?)\b|%/i.test(
      question
    )
  ) {
    command = 'Create customer group named ' + fields.name;
    if (require('./ai-assist-customer-group').parse(command)?.name !== fields.name) return null;
  }
  if (
    plan.command === 'group_pricing' &&
    Object.keys(fields).length === 2 &&
    fields.target &&
    /^\d+(?:\.\d{1,2})?$/.test(fields.percent) &&
    /\b(?:customers?|members?|clients?|price list|pricing)\b/i.test(question) &&
    !/\b(?:today|tomorrow|until|except|only|once|temporary|week|month|coupon|sale|cart|invoice|increase|markup|exclude|unless|if|above|below|minimum|without|not|don't)\b/i.test(
      question
    ) &&
    !/[\r\n]/.test(fields.target) &&
    question.match(/\d+(?:\.\d+)?\s*%/g)?.length === 1 &&
    question.match(/(\d+(?:\.\d+)?)\s*%/)?.[1] === fields.percent
  ) {
    if (/\b(?:customer|client|member)\s+(?!group\b|category\b)/i.test(question)) return null;
    command = 'Give ' + fields.target + ' customers ' + fields.percent + '% off';
    if (require('./ai-assist-group-pricing').parse(command)?.target !== fields.target) return null;
  }
  if (
    plan.command === 'customer_contact' &&
    Object.keys(fields).length === 3 &&
    fields.target &&
    fields.value &&
    /^(phone|email)$/.test(fields.field) &&
    !/\b(?:supplier|employee|staff|vendor|owner|admin|my|our|shop|company)\b/i.test(question) &&
    !/\b(?:him|her|them|his|their|this|that|last|previous)\b/i.test(fields.target) &&
    !/[\r\n]/.test(fields.target + fields.value)
  ) {
    command = 'Update customer ' + fields.target + ' ' + fields.field + ' to ' + fields.value;
    const parsed = require('./ai-assist-customer-contact').parse(command);
    if (parsed?.target !== fields.target || parsed.field !== fields.field) return null;
  }
  if (
    plan.command === 'customer' &&
    /^[+]?\d{10,15}$/.test(fields.phone || '') &&
    fields.name?.length <= 100
  )
    command = 'Add customer ' + fields.name + ' ' + fields.phone;
  const discount =
    plan.command === 'discount' && require('./ai-assist-discount-scope').scopeOfDiscount(question);
  if (
    discount &&
    /^\d+(?:\.\d+)?$/.test(fields.percent || '') &&
    Number(fields.percent) > 0 &&
    Number(fields.percent) <= 100 &&
    discount.scope === 'items' &&
    discount.rate === Number(fields.percent)
  )
    command = 'Apply ' + fields.percent + '% discount to all items';
  if (
    plan.command === 'cash_sale' &&
    /\bcash\b/i.test(question) &&
    // This tool can express exactly one line. Never approve a subset.
    !/[,;+\n]|\b(?:and|or|aur|plus|except|without|discount|return|if|instead|only|not)\b/i.test(
      question
    ) &&
    (question.match(/\d+(?:\.\d+)?/g) || []).length === 1 &&
    /^[1-9]\d{0,3}$/.test(fields.quantity || '') &&
    fields.item?.length <= 120
  )
    command = 'Sell ' + fields.quantity + ' x ' + fields.item + ' for cash';
  if (
    plan.command === 'create_variants' &&
    fields.product?.length <= 120 &&
    /\b(?:sizes?|colou?rs?|variants?|variations?)\b/i.test(question) &&
    !/\b(?:replace|remove|delete|not|don't|if|except|without|only|price|cost|stock|quantity|tax|discount|outlets?|branches|how)\b|[%₹$]/i.test(
      question
    ) &&
    !/[;:]/.test(fields.product) &&
    (!fields.sizes || /\bsizes?\b/i.test(question)) &&
    (!fields.colours || /\bcolou?rs?\b/i.test(question))
  ) {
    command =
      'Create variants for ' +
      (/\bsku\b/i.test(question) ? 'SKU ' : '') +
      fields.product +
      (fields.sizes ? '; sizes: ' + fields.sizes : '') +
      (fields.colours ? '; colours: ' + fields.colours : '');
  }
  if (
    plan.command === 'categorise_products' &&
    /\b(?:products|items|skus|merchandise)\b/i.test(question) &&
    /\b(?:uncategori[sz]ed|unclassified|missing|without|no|lack|lacking|unassigned|empty|blank)\b/i.test(
      question
    ) &&
    /\b(?:group|file|sort|categori[sz]e|assign|classify|organise|organize|suggest|match)\b/i.test(
      question
    ) &&
    !question
      .replace(
        /\b(?:please|can|could|would|you|group|file|sort|categori[sz]e|assign|classify|organi[sz]e|suggest|match|categories|category|all|the|our|my|a|products|items|skus|merchandise|that|which|are|is|still|without|lack|lacking|empty|missing|blank|uncategori[sz]ed|unassigned|unclassified|no|to|for|in|into|with|their|existing|automatically)\b/gi,
        ''
      )
      .replace(/[\s.?!]/g, '')
  )
    command = 'Categorise uncategorised products';
  if (
    plan.command === 'assign_barcodes' &&
    /\b(?:products|items|skus|every)\b/i.test(question) &&
    /\bbar\s*codes?\b/i.test(question) &&
    /\b(?:missing|without|lack|lacking|absent|empty|blank|uncoded)\b/i.test(question) &&
    /\b(?:generate|issue|give|allocate|fill|assign|create|make|add)\b/i.test(question) &&
    !question
      .replace(
        /\b(?:please|can|could|would|you|generate|issue|give|allocate|fill|assign|create|make|add|all|every|any|the|our|a|an|new|internal|products?|items?|skus?|that|which|are|is|missing|without|lack|lacking|absent|empty|blank|uncoded|bar\s*codes?|codes?|one|them|to|for|in|with)\b/gi,
        ''
      )
      .replace(/[\s.?!]/g, '')
  )
    command = 'Generate missing barcodes';
  if (
    plan.command === 'create_category' &&
    fields.name?.length <= 100 &&
    /\b(?:category|product group|item group|product department)\b/i.test(question) &&
    !/\b(?:don't|not|except|unless|if|discount|tax|outlets?|branches|customer|supplier|expense|delete|remove|rename|assign|move)\b|%/i.test(
      question
    )
  )
    command = 'Create product category named ' + fields.name;
  if (
    plan.command === 'category_prices' &&
    fields.category?.length <= 100 &&
    !/\b(?:not|never|don't|except|exclude|unless|if|only|and|or|discount|cost|supplier|purchase|mrp|branch|outlet|tomorrow|next|week|month|later|schedule|wholesale|customer)\b/i.test(
      question
    )
  ) {
    const verbs =
      question.match(/\b(?:raise|increase|lift|bump|reduce|lower|decrease|cut|drop)\b/gi) || [];
    const amounts = question.match(/\d+(?:\.\d+)?/g) || [];
    if (
      verbs.length === 1 &&
      amounts.length === 1 &&
      amounts[0] === fields.percent &&
      /\d\s*(?:%|percent\b)/i.test(question) &&
      /\b(?:prices?|pricing)\b/i.test(question)
    ) {
      const action = /^(raise|increase|lift|bump)$/i.test(verbs[0]) ? 'Raise' : 'Lower';
      command = action + ' selling prices in ' + fields.category + ' by ' + fields.percent + '%';
    }
  }
  if (plan.command === 'restore_product' && fields.product?.length <= 200) {
    const surrounding = question.toLowerCase().replace(fields.product.toLowerCase(), ' ');
    if (
      /\b(?:resume selling|sell again|back (?:on sale|on the till|on the menu)|reactivate|unarchive|start offering|available (?:for sale )?again)\b/.test(
        surrounding
      ) &&
      !/\d|\b(?:if|unless|except|all|every|never|not|don't|stop|delete[ds]?|purge|backup|stock|returns?|and|or|tomorrow|later|without|other|branch|outlet)\b/.test(
        surrounding
      )
    )
      command = 'Restore ' + (/\bsku\b/i.test(question) ? 'SKU ' : 'product ') + fields.product;
  }
  if (
    plan.command === 'withdraw_product' &&
    fields.product?.length <= 200 &&
    !/\b(?:withdraw(?:al)?\s+(?:cash|money|funds)|register|drawer|bank|do not|not|don['’]t|never)\b/i.test(
      question
    ) &&
    !/\b(?:resume|again|back on sale|reactivate|unarchive|restore)\b/i.test(question) &&
    // Removing damaged units must never be interpreted as delisting a SKU.
    !/\b(?:damag(?:e|ed)|broken|loss|lost|expired|missing|write.off|stocktake|kharab|nuksan)\b|खराब|नुकसान|क्षति|சேத|இழப்ப|உடைந்த|காலாவதி/iu.test(
      question
    ) &&
    !/\d/u.test(question.toLowerCase().replace(fields.product.toLowerCase(), '')) &&
    !/\b(?:instead|unless|only if|except|all outlets|all branches|don't|do not|delete|purge)\b/i.test(
      question
    )
  )
    command = 'Archive ' + (/\bsku\b/i.test(question) ? 'SKU ' : 'product ') + fields.product;
  if (
    plan.command === 'define_bundle' &&
    fields.name?.length <= 100 &&
    fields.contents?.length <= 600 &&
    !/[%$₹€£]|\b(?:discount|price|cost|instead|unless|exclude|without|not|don't)\b/i.test(question)
  )
    command = 'Create bundle ' + fields.name + ' with ' + fields.contents;
  if (
    plan.command === 'physical_stock' &&
    fields.goods?.length <= 160 &&
    /^\d+(?:\.\d{1,3})?\s+\S/.test(fields.goods) &&
    !/\b(?:if|unless|not|never|except|without|and|or|instead|don't|later|tomorrow|yesterday|should|recommend|price|cash|sales?|customers?)\b|[?]/i.test(
      question
    )
  ) {
    const reason = fields.reason?.toLowerCase();
    const match = question
      .toLowerCase()
      .match(/\b(?:broken|damaged|lost|counted|physical count|stocktake)\b/g);
    const offset = question.toLowerCase().indexOf(fields.goods.toLowerCase());
    if (
      match?.length === 1 &&
      reason === match[0] &&
      offset > 0 &&
      /\s/.test(question[offset - 1]) &&
      !/\d/.test(question.toLowerCase().replace(fields.goods.toLowerCase(), '')) &&
      !/[\p{L}\p{N}]/u.test(question[offset + fields.goods.length] || '')
    ) {
      const prefix = ['broken', 'damaged'].includes(reason)
        ? 'Record damage '
        : reason === 'lost'
          ? 'Record loss '
          : 'Counted ';
      command = prefix + fields.goods;
    }
  }
  if (
    plan.command === 'stock_transfer' &&
    fields.source?.length <= 120 &&
    fields.destination?.length <= 120 &&
    fields.goods?.length <= 160 &&
    /^[1-9]\d*\s+\S/.test(fields.goods) &&
    /\b(?:send|shift|move|relocate|transfer|dispatch)\b/i.test(question) &&
    !/\b(?:if|unless|not|never|except|without|and|or|instead|don't|later|tomorrow|yesterday|should|recommend|price|cash)\b/i.test(
      question
    )
  ) {
    const literal = fields.goods + ' from ' + fields.source + ' to ' + fields.destination;
    if (
      question
        .toLowerCase()
        .replace(/[.?!]$/, '')
        .endsWith(' ' + literal.toLowerCase())
    )
      command = 'Transfer ' + literal;
  }
  if (
    plan.command === 'branch_share' &&
    fields.item?.length <= 120 &&
    fields.destination?.length <= 120 &&
    !/\b(?:stock transfer|move stock|quantity|except|without|unless|instead|only if|don't|not|all branches)\b/i.test(
      question
    )
  ) {
    const selector = /\bsku\b/i.test(question) ? 'SKU' : 'product';
    command = 'Copy ' + selector + ' ' + fields.item + ' to branch ' + fields.destination;
  }
  if (
    plan.command === 'supplier_order' &&
    fields.supplier?.length <= 160 &&
    !/\d|[@%₹$€£]|\b(?:cancel|refund|send|without|except|instead|unless|don't|not)\b/i.test(
      question.replace(fields.supplier, '')
    )
  )
    command = 'Prepare a purchase order for ' + fields.supplier;
  if (
    plan.command === 'expense_create' &&
    fields.category?.length <= 80 &&
    /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,4})?$/.test(fields.amount || '') &&
    /\b(?:log|record|enter|add|post|book|put|note|write)\b/i.test(question) &&
    !/[$€£¥%]|\b(?:yesterday|last|next|tomorrow|every|monthly|weekly|not|don't|cancel|except|unless|instead|if|without|supplier|invoice|refund|purchase|credit|payment|customer|and|branch|outlet|dollars?|usd|eur|gbp|kwd|aed|card|upi)\b/i.test(
      question
    )
  ) {
    const amounts = question.match(/\d+(?:[.,]\d+)*/g) || [];
    if (amounts.length === 1 && amounts[0] === fields.amount)
      command =
        'Record ' +
        (/₹|\b(?:inr|rs)\b/i.test(question) ? 'INR ' : '') +
        fields.amount +
        ' for ' +
        fields.category +
        ' expense';
  }
  if (
    plan.command === 'invoice_payment' &&
    /^[\w./-]{1,100}$/.test(fields.invoice || '') &&
    /^\d+(?:\.\d{1,2})?$/.test(fields.amount || '') &&
    (!Object.hasOwn(fields, 'method') ||
      /^(?:cash|card|upi|cheque|bank transfer)$/i.test(fields.method)) &&
    !/[$€£¥%]|\b(?:refund|discount|supplier|void|cancel|reverse|split|instead|don't|not)\b/i.test(
      question
    )
  ) {
    const rest = question.replace(fields.invoice, '');
    const amounts = rest.match(/\d+(?:[.,]\d+)*/g) || [];
    const tenders = rest.match(/\b(?:cash|card|upi|cheque|bank transfer)\b/gi) || [];
    if (
      tenders.length > 1 ||
      (tenders[0] || '').toLowerCase() !== (fields.method || '').toLowerCase() ||
      /\b(?:if|unless|except|tomorrow|later|or|partly|instead|should|would have|pending|unpaid|wallet|credit)\b/i.test(
        rest
      )
    )
      return null;
    if (amounts.length === 1 && amounts[0] === fields.amount) {
      const currency = /₹|\bINR\b/i.test(rest) ? 'INR ' : '';
      if (!/\b(?:dollars?|USD|EUR|GBP|AED)\b/i.test(rest)) {
        command =
          'Collect ' +
          currency +
          fields.amount +
          (fields.method ? ' ' + fields.method : '') +
          ' for invoice ' +
          fields.invoice;
      }
    }
  }
  // Form handoffs accept no model-provided recipients, content or approval.
  if (
    ['campaign', 'supplier_message'].includes(plan.command) &&
    Object.keys(plan).every((key) => ['command', 'arguments'].includes(key)) &&
    typeof fields === 'object' &&
    !Array.isArray(fields) &&
    Object.keys(fields).length === 0
  )
    command = question;
  if (!command) return null;
  return {
    answer: 'Review this command. Select it to edit or send it.',
    suggestions: [command],
    mode: 'model_action_preview',
  };
}
const registry = require('./ai-assist-action-registry');
const { toolSpec, literal } = registry;
// Limit the provider schema for a single, unfiltered checkout lookup. Any
// extra vocabulary (person, date, action or filter) keeps the full planner.
// The model's latest tool has no arguments for dates, people, outlets or
// other filters. Require a checkout subject before fetching any bill lines.
function supportsLatestLookup(question) {
  const text = question.normalize('NFC').toLowerCase().trim().replace(/\s+/gu, ' ');
  if (plainCheckoutLookup(text)) return true;
  if (
    receiptOperation(text) ||
    /\b(?:cash|cards?|upi|paid by|branch|customer|by|unpaid|pending|discounted|refunded|cancelled|cheque|wallet|excluding|named)\b/i.test(
      text
    )
  )
    return false;
  if (
    /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten|receipts|bills|transactions|sales figures|support|supplier|purchase|profit|average|discount|refund|reimbursement|return|edit|remboursement|devolución|yesterday|today|last week|last month|from|over|under|between|before|after|except|only|for|in)\b/iu.test(
      text
    )
  )
    return false;
  return (
    latestReceipt.test(text) ||
    localizedLatestReceipt.test(text) ||
    translatedCheckout(text) ||
    /\bletzte[nr]? verkaufte[nr]? (?:quittung|rechnung)\b/u.test(text) ||
    /\b(?:newest|last|latest|most recent|previous) (?:completed|recorded|posted|paid) (?:sale|transaction|bill|receipt|invoice|checkout)\b/u.test(
      text
    ) ||
    /சமீபத்தில் (?:உருவாக்கப்பட்ட|பதிவான) (?:விற்பனை )?(?:ரசீத|பில்)/u.test(text)
  );
}
function plainCheckoutLookup(question) {
  const text = question
    .toLowerCase()
    .replace(/[?.!,]+$/g, '')
    .trim();
  if (
    !/\b(?:(?:last|latest|newest|previous|most recent) (?:sale|transaction|receipt|checkout|ticket|bill|invoice)|just (?:rang|rung|sold|billed|recorded|charged))\b/.test(
      text
    )
  )
    return false;
  return text.split(/\s+/).every((word) => checkoutWords.has(word));
}
const checkoutWords = new Set(
  'please show me us pull up bring find fetch open view read see details items lines contents of what whatever was were went into on in the a our my that we i can could you just rang rung through sold billed recorded charged last latest newest previous most recent sale transaction receipt checkout ticket bill invoice'.split(
    ' '
  )
);

const basketCatalog = require('./ai-assist-basket-catalog');
function providerTools(reports, operation, targets, customerView, enquiries) {
  const actions = registry.tools(operation, targets);
  const people = new Set(
    Object.keys(reports)
      .map((key) => reportCapabilities[key]?.person)
      .filter(Boolean)
  );
  const purchaseFields = {};
  for (const key of Object.keys(reports)) {
    const filter = reportCapabilities[key]?.purchaseFilter;
    if (filter && !purchaseFields[filter])
      purchaseFields[filter] = reportParameters(key).properties[filter];
  }
  return [
    ...['cashier', 'customer'].map((subject) =>
      subject === 'customer' && customerView
        ? toolSpec(
            'continue_customer_report',
            'Repeat the same ' +
              customerView +
              ' report for the same customer with a different period only. Clarify for additional filters or a different person.',
            { period: { type: 'string', enum: periods } },
            ['period']
          )
        : toolSpec(
            'continue_' + subject + '_report',
            'Continue the current sales report for the same ' +
              subject +
              '. Supply only the changed period or payment method. Unspecified filters stay unchanged. Use all to explicitly remove the payment filter.',
            {
              period: { type: 'string', enum: periods },
              tender: { type: 'string', enum: ['cash', 'card', 'upi', 'all'] },
            },
            []
          )
    ),
    toolSpec(
      'expected_supplier_deliveries',
      'Find what suppliers still owe the shop on unfilled purchase orders due in a future calendar period. Use the expected arrival date and remaining units. Historical stock receipts record goods already delivered.',
      { period: { type: 'string', enum: futureDeliveryPeriods } },
      ['period']
    ),
    toolSpec(
      expiryPricing.name,
      expiryPricing.description,
      {
        period: { type: 'string', enum: expiryPricing.periods },
        days: { type: 'integer', minimum: 1, maximum: 365 },
      },
      ['period']
    ),
    toolSpec(
      stockExpiry.name,
      stockExpiry.description,
      {
        period: { type: 'string', enum: stockExpiry.periods },
        days: { type: 'integer', minimum: 1, maximum: 365 },
      },
      ['period']
    ),
    toolSpec(
      'commerce_review',
      'Run two or three distinct stock, category, customer-frequency, payment breakdown or sales trend reports for the same outlet and period. Use only when the operator asks for all of them. No other filters or actions.',
      {
        reports: { type: 'array', items: { type: 'string', enum: offeredCommerce(reports) } },
        period: { type: 'string', enum: periods },
      },
      ['reports']
    ),
    toolSpec(
      'report',
      Object.keys(reports).length > 0 && Object.keys(reports).length <= 3
        ? 'Read shop data. ' +
            Object.entries(reports)
              .map(([name, description]) => name + ' — ' + description)
              .join(' ')
        : 'Read shop data. ' + reportGuidance(reports),
      {
        report: { type: 'string', enum: Object.keys(reports) },
        period: {
          type: 'string',
          enum: purchaseFields.product ? [...periods, 'last six months'] : periods,
        },
        ...purchaseFields,
        ...Object.fromEntries([...people].map((field) => [field, literal])),
      },
      ['report']
    ),
    ...actions.commercial,
    ...(enquiries.length
      ? [
          toolSpec(
            'basket_enquiry',
            basketCatalog.description(enquiries),
            basketCatalog.fields(enquiries),
            ['enquiry', 'items']
          ),
        ]
      : []),
    ...actions.operations,
    toolSpec(
      'outside_scope',
      'A standalone general-interest task unrelated to Posnic or operating the shop. Past-due bills and customer communication are shop operations. Ambiguous POS questions use clarify.',
      {},
      []
    ),
    toolSpec(
      'clarify',
      'The request is ambiguous, unsupported, or asks for documentation.',
      {},
      []
    ),
  ];
}
function decodeTool(call, tools) {
  if (!call || typeof call.input !== 'object' || !call.input || Array.isArray(call.input))
    return null;
  const schema = tools.find((entry) => entry.toolSpec.name === call.name)?.toolSpec.inputSchema
    .json;
  if (
    !schema ||
    schema.required.some((key) => !Object.hasOwn(call.input, key)) ||
    Object.keys(call.input).some((key) => !Object.hasOwn(schema.properties, key))
  )
    return null;
  if (call.name === 'outside_scope') return { outside_scope: true };
  if (call.name === 'continue_customer_report') return { customerFilters: call.input };
  if (call.name === 'continue_cashier_report') return { cashierFilters: call.input };
  if (call.name === 'expected_supplier_deliveries')
    return futureDeliveryPeriods.includes(call.input.period)
      ? { report: 'outstandingOrders', period: call.input.period }
      : null;
  if (call.name === expiryPricing.name) return { expiryPricing: call.input };
  if (call.name === stockExpiry.name) return { expiry: call.input };
  if (call.name === 'basket_enquiry') return { basket: call.input };
  if (call.name === 'commerce_review') return { review: call.input };
  if (call.name === 'report') return { ...call.input, period: call.input.period ?? null };
  return registry.decode(call, schema);
}
function settlementTopic(text) {
  return (
    /\b(?:acquirer|processor|gateway|bank|merchant)\b/i.test(text) &&
    /\b(?:payouts?|deposits?|remittances?|settlements?|statements?)\b/i.test(text)
  );
}

// A choice of windows is not a comparison. Keep only an unfiltered report
// whose complete subject can be resumed through the calendar registry.
function calendarChoice(question) {
  const text = question
    .toLowerCase()
    .trim()
    .replace(/[?!.]+$/, '')
    .trim()
    .replace(/\s+/gu, ' ');
  const match =
    /^(?:please )?(?:(?:show(?: me)?|give me|what (?:is|was|are|were)) )?(?:(?:the|our|my) )?(.+?) (?:for )?(?:either )?(today|yesterday|(?:this|last|previous) (?:week|month|year)),? or (?:for )?(today|yesterday|(?:this|last|previous) (?:week|month|year))$/.exec(
      text
    );
  if (!match) return null;
  const subject = match[1];
  const key = /^(?:total )?(?:sales|revenue|takings)(?: total)?$/.test(subject)
    ? 'total'
    : /^(?:average|mean) (?:(?:amount|spend|value) )?(?:per )?(?:bill|receipt|order|transaction|ticket|basket)(?: value| amount)?$/.test(
          subject
        )
      ? 'averageTransactionValue'
      : subject === 'gross profit'
        ? 'grossProfit'
        : subject === 'net profit'
          ? 'netProfit'
          : null;
  if (!key || !reportCapabilities[key]?.calendarActivity) return null;
  const choices = match.slice(2).map((x) => x.replace('previous ', 'last '));
  if (choices[0] === choices[1]) return null;
  const label = {
    total: 'total sales',
    averageTransactionValue: 'average per receipt',
    grossProfit: 'gross profit',
    netProfit: 'net profit',
  }[key];
  return { key, subject, label, choices };
}

function chooseWindow(question, pending) {
  // Calendar reports cannot infer an opening hour from a till session.
  // Offer the nearest supported range and keep the original report pending.
  if (require('./ai-assist-report-language').clockFilter(question)) {
    return {
      mode: 'clarification',
      answer:
        'This report uses full calendar days. The requested hours would be lost. Which report and full day should I use?',
      suggestions: [],
    };
  }
  if (
    ['items', 'unsold'].includes(pending.pending_calendar) &&
    /\b(?:depuis ce matin|since this morning)\b/iu.test(question.normalize('NFC')) &&
    !/\b(?:yesterday|hier|last|previous|tomorrow|demain|week|month|year|semaine|mois|an|avant|before|until|jusqu)\b|\d/iu.test(
      question
    )
  ) {
    const subject = {
      items: 'the ranking by units sold',
      unsold: 'the list of in-stock products with no sales',
    }[pending.pending_calendar];
    return {
      mode: 'clarification',
      period_selection: true,
      ...pending,
      answer:
        'I can run ' +
        subject +
        ' from midnight to now in the outlet’s time zone. This would include any overnight sales. Choose today to use that range.',
      suggestions: ['today'],
    };
  }
  const choices = [
    ...new Set(
      Array.from(
        question
          .toLowerCase()
          .matchAll(
            /\b(?:today|yesterday|(?:this|previous|last|current)\s+(?:week|month|year))\b/g
          ),
        (match) =>
          match[0].replace(/\s+/g, ' ').replace('previous ', 'last ').replace('current ', 'this ')
      )
    ),
  ];
  const combined = Boolean(pending.pending_reports);
  return {
    mode: 'clarification',
    answer: combined
      ? 'These reports need one shared date range. Which period should I use?'
      : 'Which period should I use for this report? Choose today, yesterday, or a current or previous week, month or year.',
    period_selection: true,
    suggestions: choices.length > 1 ? choices : ['today', 'yesterday', 'this week', 'last month'],
    ...pending,
  };
}

// Financial summaries use the question or a verified prior report. A valid
// provider enum alone is not evidence that the operator chose those dates.
function reportWindow(question, previous, { ledger = false } = {}) {
  let text = question.normalize('NFC').toLowerCase();
  // In Portuguese this is a receipt noun, not a fiscal time window.
  text = text
    .replace(/\bcupom fiscal\b/g, 'receipt')
    .replace(/\b(?:ysterday|yesterdy|yesteray|yestrday)\b/g, 'yesterday')
    .replace(/\b(?:the )?(?:previous day|day before today)\b/g, 'yesterday')
    .replace(/\b(?:the )?(?:prior|preceding) (week|month|year)\b/g, 'last $1')
    .replace(/\b(?:week|month|year)[ -]to[ -]date\b/g, (word) => 'this ' + word.split(/[ -]/)[0])
    .replace(/\b([wmy])td\b/g, (_, unit) => 'this ' + { w: 'week', m: 'month', y: 'year' }[unit]);
  if (require('./ai-assist-report-language').clockFilter(text)) return;
  if (ledger && unsupportedLedgerWindow(text)) return;
  if (
    !ledger &&
    /\b(?:after|before|through|until|since)\s+(?:today|yesterday|last|this|previous|current)|\b(?:day before yesterday|quarters?|fiscal|q[1-4]|\d{4}|all time|lifetime|tonight|this morning|this afternoon|last night)\b/.test(
      text
    )
  )
    return;
  if (!ledger && namedCalendarDate(text)) return;
  const period = require('./ask-posnic.service').activityPeriod(text, null);
  if (period !== null) return periods.includes(period) ? period : undefined;
  if (
    /\b(?:same|that)\s+(?:date|period|range|time frame|window|day|week|month|year)\b/.test(text)
  ) {
    const prior = String(previous?.period || '').replace('_', ' ');
    const window = /^(week|month|year)$/.test(prior) ? 'this ' + prior : prior;
    return periods.includes(window) ? window : undefined;
  }
  return null;
}

function unsupportedLedgerWindow(question) {
  // Allow business qualifiers such as "before issuance" while refusing
  // calendar constraints this report cannot represent.
  const text = question
    .toLowerCase()
    .replace(/\bbefore\s+(?:issuance|issuing|issue|posting|dispatch|delivery|payment)\b/g, '');
  if (
    /\b(?:before|after|through|until|earlier|recent(?:ly)?|tonight|morning|afternoon|evening|night|weekends?|quarters?|fiscal|mtd|ytd|q[1-4]|\d{4}|\d{1,2}[/.]\d{1,2})\b/.test(
      text
    )
  )
    return true;
  return namedCalendarDate(text);
}

function namedCalendarDate(text) {
  const calendar = require('moment-timezone').localeData('en');
  // Short weekdays can be ordinary words ("stock sat on the shelf").
  const names = [...calendar.months(), ...calendar.monthsShort(), ...calendar.weekdays(), 'Sept'];
  if (/\b(?:on|for|from|last|this|previous|next)\s+(?:mon|tue|wed|thu|fri|sat|sun)\b/.test(text))
    return true;
  const words = text.replace(/^\s*may (?:i|we)\b/, '').split(/\W+/);
  return names.some((name) => words.includes(name.toLowerCase()));
}

async function namedSeller(question, context, ask) {
  const fallback = {
    mode: 'clarification',
    suggestions: [],
    answer:
      'Which cashier and reporting period should I use? Please give one username and a date range.',
  };
  const { name } = context.seller;
  const identity = reportIdentity(question, name);
  if (!identity) return fallback;
  let filters = identity.filters;
  // Kal can also mean tomorrow. Only infer yesterday with past tense.
  if (/\bkal\b|कल/i.test(filters)) {
    if (!/(?:\b(?:thi|tha|kiye|kiya)\b|\bne\b.*\bki[?.! ]*$|थी|था|ने.*की)/i.test(filters))
      return fallback;
    filters = filters.replace(/\bkal\b|कल/gi, 'yesterday');
  }
  const period = reportWindow(filters, context.lastReport);
  if (period === undefined) return fallback;
  const { properties, required } = reportParameters('employee');
  properties.employeeName.enum = [name];
  const tools = [
    toolSpec('report', reportCapabilities.employee.description, properties, required),
    toolSpec('clarify', 'Unsupported or ambiguous request', {}, []),
  ];
  try {
    const result = await ask(
      {
        feature: 'assist_report_routing',
        tools,
        system:
          'Identify whether the question asks for sales recorded by the named cashier. Interpret mixed languages. A time period and one payment method are supported. For a buyer, other filters, changes or uncertainty choose clarify. Without tools return JSON with report and employeeName or null.',
        prompt: JSON.stringify({ question, employeeName: name }),
      },
      context
    );
    const parsed = result.status && ai.jsonFrom(result.data?.text);
    const plan = parsed?.toolUse ? decodeTool(parsed.toolUse, tools) : parsed;
    if (
      plan?.report !== 'employee' ||
      plan.employeeName !== name ||
      Object.keys(plan).some((k) => !Object.hasOwn(properties, k)) ||
      (plan.period != null && !periods.includes(plan.period))
    )
      return fallback;
    return { tool: { intent: reportCapabilities.employee.intent, employeeName: name, period } };
  } catch {
    return fallback;
  }
}

// A model may fill a required delivery period even when the operator
// did not ask for one. Require a single corroborating calendar expression.
const deliveryWindows = {
  tomorrow: /\btomorrow\b|mañana|demain|amanhã|morgen|நாளை|आने वाला कल/iu,
  'next week':
    /\bnext week\b|próxima semana|semana (?:que vem|próxima)|semaine prochaine|nächste woche|அடுத்த வார|अगले हफ्ते|अगले सप्ताह/iu,
  'next month':
    /\bnext month\b|próximo (?:mes|mês)|mês que vem|mois prochain|nächsten monat|அடுத்த மாத|अगले महीने/iu,
  'next year':
    /\bnext year\b|próximo (?:año|ano)|ano que vem|année prochaine|nächstes jahr|அடுத்த (?:ஆண்டு|வருட)|अगले साल/iu,
};
function matchesDeliveryWindow(question, period) {
  const text = question.normalize('NFC').replace(/\s+/gu, ' ');
  if (
    /\b(?:owe|owing|payable|balances?|payments?|spend|tax|revenue|profit|costs?)\b|தொகை|நிலுவைத் தொகை|भुगतान|बकाया|saldo|pagamento|pago/iu.test(
      text
    )
  )
    return false;
  const matches = futureDeliveryPeriods.filter((key) => deliveryWindows[key]?.test(text));
  return matches.length === 1 && matches[0] === period;
}

async function clarify(question, kind, context, ask = ai.ask) {
  // Ignore inherited or malformed flags, including on direct follow-up tools.
  context = { ...context };
  for (const key of Object.keys(context)) {
    if (key.endsWith('Allowed')) context[key] = context[key] === true;
  }
  if (kind === 'action' && context.mode === 'read') {
    return {
      mode: 'clarification',
      answer:
        'AI Assist has read-only access here. Nothing changed. If you have permission, choose “Ask before changes” and try again. Otherwise, ask a shop administrator for access.',
      suggestions: [],
    };
  }
  if (cashbackRequest(question))
    return {
      mode: 'clarification',
      answer:
        'Do you mean a refund for returned goods, a cashback reward or cash withdrawn at checkout? Nothing has changed.',
      suggestions: ['Show the latest sale'],
    };
  const purchaseScope = kind === 'action' && purchaseRefundScope(question);
  if (purchaseScope || (kind === 'action' && ambiguousPurchaseRefund(question))) {
    const choices = partyChoices[purchaseScope] || partyChoices.en;
    const french = purchaseScope === 'fr';
    const spanish = purchaseScope === 'es';
    const portuguese = purchaseScope === 'pt';
    return {
      mode: 'clarification',
      answer:
        purchaseScope === 'de'
          ? 'Möchten Sie den letzten Kundenverkauf erstatten oder Waren an den Lieferanten zurückgeben? Es wurde nichts geändert.'
          : portuguese
            ? 'Deseja reembolsar a última venda ao cliente ou devolver os itens ao fornecedor? Nada foi alterado.'
            : spanish
              ? '¿Quieres reembolsar la última venta a un cliente o devolver los artículos al proveedor? No se ha hecho ningún cambio.'
              : french
                ? 'Voulez-vous rembourser la dernière vente à un client ou retourner les articles au fournisseur ? Rien n’a été modifié.'
                : 'Do you want to refund a customer sale or return goods to a supplier? Nothing has changed.',
      ...(purchaseScope ? { pending_full_return: true } : {}),
      suggestions: purchaseScope && context.rememberReturn ? [choices.sale, choices.supplier] : [],
    };
  }
  const correction = correctionQuestion(question, context.currentReceipt);
  if (correction) return { mode: 'clarification', answer: correction, suggestions: [] };
  if (kind === 'action' && receiptBuyback(question))
    return {
      mode: 'clarification',
      answer:
        'Meinen Sie eine Rückerstattung für den letzten Verkauf oder einen separaten Ankauf? Es wurde nichts geändert.',
      suggestions: [],
    };
  if (kind === 'action' && customerCancellation(question))
    return {
      mode: 'clarification',
      answer:
        'Möchten Sie alle Artikel zurücknehmen oder nur die Zahlung korrigieren? Bitte geben Sie die Belegnummer an. Es wurde nichts geändert.',
      suggestions: [],
    };
  if (kind === 'action' && ambiguousReversal(question))
    return {
      mode: 'clarification',
      answer:
        'Do you mean a customer refund, a supplier return or a payment correction? Please include the receipt or reference number.',
      suggestions: [],
    };
  const availability = kind !== 'report' && availabilityScope(question);
  if (availability?.reply) return availability.reply;
  if (availability && (context.mode === 'read' || !context.commands?.includes(availability.tool)))
    return {
      mode: 'clarification',
      answer:
        'Changing product availability needs item read and write access and a mode that allows changes. Nothing changed.',
      suggestions: [],
    };
  const composite = require('./ai-assist-business-health').composite(question);
  const available = availableReports({
    ...context,
    businessHealthAllowed: composite && context.businessHealthAllowed,
  });
  // A resale value is a price, not a reorder threshold or a purchase cost.
  // Do not let the planner choose either report for this ambiguous comparison.
  if (
    kind !== 'action' &&
    /(?:\b(?:under|below|less than) (?:their |its |the )?(?:resale|retail) value\b|(?:unterhalb|unter) (?:ihres |dem |dem jeweiligen )?wiederverkaufswert(?:es|s)?\b)/iu.test(
      question
    )
  ) {
    const german = /wiederverkaufswert/i.test(question);
    const suggestions = [];
    if (Object.hasOwn(available, 'lowStock')) suggestions.push('Show low stock items');
    if (Object.hasOwn(available, 'belowPurchaseCost'))
      suggestions.push('Show products priced below purchase cost');
    return {
      mode: 'clarification',
      answer: german
        ? 'Der Wiederverkaufswert ist ein Preis. Mit welchem Wert möchten Sie ihn vergleichen?'
        : 'Resale value is a price. What should I compare it with?',
      suggestions,
    };
  }
  // Match complete trading-day requests before narrowing to the drawer or after-hours reports.
  const windowRequest =
    kind === 'report' &&
    context.reportAllowed === true &&
    require('./ai-assist-report-language').tradingWindow(question);
  if (windowRequest && Object.hasOwn(available, windowRequest.key)) {
    const { key, period, locale } = windowRequest;
    if (key === 'averageTransactionValue') {
      if (windowRequest.invalidHours)
        return {
          mode: 'clarification',
          answer:
            'Which hours should I use for the average bill? Include AM or PM, or use a 24-hour range.',
          suggestions: ['Average bill ' + period + ' between 09:00 and 17:00'],
        };
      return {
        mode: 'clarification',
        period_selection: true,
        pending_calendar: key,
        answer:
          'What time did the outlet open ' +
          period +
          '? Reply with a local start time such as 09:00 for the average bill since then, or choose the full day, which can include sales outside trading hours.',
        suggestions: [period],
      };
    }
    if (windowRequest.invalidHours) {
      const answer = {
        en: 'Which hours should I use for best sellers? Use one day and a start before the end, for example 08:00 to 10:00.',
        pt: 'Qual horário devo usar para os mais vendidos? Escolha um intervalo no mesmo dia, por exemplo das 08:00 às 10:00.',
        es: '¿Qué horario uso para los productos más vendidos? Elige un intervalo del mismo día, por ejemplo de 08:00 a 10:00.',
        fr: 'Quelle plage horaire pour les meilleures ventes ? Choisissez un intervalle le même jour, par exemple de 08:00 à 10:00.',
        de: 'Für welchen Zeitraum soll ich die Bestseller ermitteln? Bitte wähle einen Zeitraum am selben Tag, etwa 08:00 bis 10:00.',
      }[locale];
      return { mode: 'clarification', answer, suggestions: [] };
    }
    if (windowRequest.opening && key === 'unsold') {
      const spanish = locale === 'es';
      if (context.rememberReports === false)
        return {
          mode: 'clarification',
          answer: spanish
            ? 'El historial está desactivado. Incluye la hora local de apertura en la pregunta. Por ejemplo, “¿Qué productos en stock no se vendieron hoy desde las 08:00?”'
            : 'Chat history is off. Include the local opening time in your request, for example “Show unsold items since 08:00”.',
          suggestions: [
            spanish ? '¿Qué productos en stock no se vendieron hoy?' : 'Show unsold items today',
          ],
        };
      return {
        mode: 'clarification',
        period_selection: true,
        pending_calendar: key,
        pending_stock_start: period,
        answer: spanish
          ? '¿A qué hora abrió hoy esta tienda? Indica la hora local (por ejemplo, 08:00) o elige Hoy para consultar el día completo.'
          : 'What time did this outlet open today? Enter the local start time (for example, 08:00) or choose today for the full day.',
        suggestions: [spanish ? 'Hoy' : period],
      };
    }
    if (windowRequest.morning) {
      const answer = {
        es: '¿Desde qué hora de hoy busco productos en stock sin ventas? Indica la hora local (por ejemplo, 08:00).',
        fr: 'Depuis quelle heure aujourd’hui faut-il chercher les articles en stock sans vente ? Indiquez l’heure locale (par exemple 08:00).',
        pt: 'A partir de que horas de hoje devo verificar os produtos em estoque sem vendas? Informe a hora local (por exemplo, 08:00).',
        en:
          'Which hours should I check for stock without sales? Specify a single interval, for example “show unsold items ' +
          period +
          ' between 08:00 and 10:00”.',
      }[locale];
      return {
        mode: 'clarification',
        period_selection: true,
        ...(locale === 'en' ? {} : { pending_calendar: key, pending_stock_start: period }),
        answer,
        suggestions: locale === 'en' ? [] : [period],
      };
    }
    const day = period === 'today';
    const answer = {
      pt:
        'Posso mostrar os produtos mais vendidos por quantidade ' +
        (day ? 'hoje' : 'ontem') +
        ', incluindo as vendas fora do horário solicitado. Usar o dia inteiro?',
      en:
        'I can total all payment methods for ' +
        period +
        ' using the outlet calendar. That may include sales outside trading hours. Use the full day?',
      fr:
        'Je peux vérifier les articles en stock sans vente ' +
        (day ? 'aujourd’hui' : 'hier') +
        ', y compris hors des heures d’ouverture. Utiliser la journée entière ?',
      hi:
        'मैं सभी भुगतान तरीकों की बिक्री ' +
        (day ? 'आज' : 'बीते कल') +
        ' के पूरे दिन के लिए जोड़ सकता हूँ। क्या बताए गए समय के बजाय पूरे दिन का कुल दिखाऊँ?',
    }[locale];
    return {
      mode: 'clarification',
      period_selection: true,
      pending_calendar: key,
      answer,
      suggestions: [period],
    };
  }
  if (kind !== 'action' && available.employee && context.seller)
    return namedSeller(question, context, ask);
  // Narrow performance comparisons to reports that preserve attribution.
  const teamComparison =
    /\b(?:employees|cashiers|salespeople|staff|operators)\b/i.test(question) &&
    /\b(?:sales|revenue|takings|turnover)\b/i.test(question) &&
    /\b(?:compar(?:e|ing|ison)|across|among)\b/i.test(question) &&
    !/\b(?:named|for|versus|vs|between|previous|hours?|products?|items?|top|highest|lowest|best|profit|commissions?|cash|cards?|upi|refunds?|discounts?|margin|average|shift|growth|changes?)\b/i.test(
      question
    );
  const teamMetrics =
    teamComparison ||
    require('./ai-assist-team-metrics').productivity(question) ||
    (/\b(?:cashiers?|staff|employees?|checkout operators?|salespeople|salespersons?)\b/i.test(
      question
    ) &&
      /\b(?:performance|ticket size|average bill|per (?:selling |active )?day)\b/i.test(question));
  // Product cost can be a deduction across the whole outlet. Distinguish
  // it from requests grouped by item before narrowing the report catalogue.
  const financeSubject = question.replace(/\bproduct costs?\b/gi, 'COGS');
  const earningsTopic =
    (require('./ai-assist-income-language').incomeAfterCosts(financeSubject) ||
      /\b(?:bottom line|earnings|earn(?:ed)?\b(?=.*\bCOGS)|profit|left (?:over )?(?:after|before)|before (?:operating |business )?(?:overheads?|expenses?))\b/i.test(
        financeSubject
      )) &&
    !/\b(?:items?|products?|customers?|suppliers?|branches|employees?|cashiers?|categories|margin by)\b/i.test(
      financeSubject
    );
  // A single-period total cannot answer a request about what moved.
  const ratioTopic =
    earningsTopic && require('./ai-assist-income-language').earningsRatio(financeSubject);
  const earningsMovement =
    earningsTopic &&
    require('./ai-assist-profit-drivers').supported(question) &&
    /\b(?:movements?|shifts?|swings?|changes?|fluctuations?|drivers?|declines?|slide|slump|drop|gains?|dips?)\b/i.test(
      question
    );
  // Restrict the model to the requested accounting basis when the language
  // unambiguously distinguishes product cost from operating expenses.
  const basis =
    earningsTopic &&
    !earningsMovement &&
    require('./ai-assist-income-language').expenseBasis(financeSubject);
  const earningKey =
    basis === 'gross_profit'
      ? ratioTopic
        ? 'grossMargin'
        : 'grossProfit'
      : basis === 'profit'
        ? ratioTopic
          ? 'netMargin'
          : 'netProfit'
        : null;
  const spendingTopic =
    !earningsTopic &&
    !/\b(?:checkouts?|receipts?|bills?|sales? transactions?)\b/i.test(question) &&
    /\b(?:overheads?|expenses?|spent|outgoings?|spending)\b/i.test(question) &&
    !/\b(?:sales|profit|revenue|products?|items?|customers?|clients?|shoppers?|patrons?|buyers?|guests?|members?|vendors?|suppliers?|purchases?|orders?|inventory|income)\b/i.test(
      question
    );
  const taxTopic =
    /\b(?:input (?:tax )?credits?|output tax|tax heads?|indirect lev(?:y|ies)|igst|cgst|sgst)\b/i.test(
      question
    ) &&
    !/\b(?:customers?|suppliers?|products?|items?|invoices?|compare|overheads?|earnings)\b/i.test(
      question
    );
  const tenderCounts =
    /\b(?:tenders?|payment methods?|electronic payments?|card|upi)\b/i.test(question) &&
    /\b(?:counts?|counted|shift end|closings?|reconcil\w*|tall(?:y|ies|ied)|discrepanc\w*)\b/i.test(
      question
    ) &&
    !/\b(?:bank|settlements?|customers?|suppliers?|sales count|how many)\b/i.test(question);
  // Narrow ambiguous financial questions by the requested scope before
  // asking the model to choose a metric. Never offer a sales-only substitute.
  const moneyMovement =
    /\b(?:inflows?|incoming|came in|money in|collections?)\b/i.test(question) &&
    /\b(?:outflows?|outgoing|went out|money out|disbursements?|supplier payments?)\b/i.test(
      question
    );
  const pricePlanning =
    /\b(?:charge|sell for|prices?|pricing|reprice|raise|increase prices?)\b/i.test(question) &&
    /\b(?:profits?|profitability|margins?|more per (?:product|item))\b/i.test(question) &&
    /\b(?:could|would|should|better|raise|recommend|improve|suggest|opportunities|higher)\b/i.test(
      question
    ) &&
    !/\b(?:did|was|were|earned|sold|recorded|lost|paid|last|yesterday|sales|actual)\b/i.test(
      question
    );
  const productRatio = require('./ai-assist-report-language').productProfitRatio(question);
  const merchandiseEarnings =
    /\b(?:merchandise|products?|items?|skus?)\b/i.test(financeSubject) &&
    /\b(?:earn\w*|profits?|profitability|margin\w*)\b/i.test(question) &&
    !/\b(?:employees?|customers?|categories|branches)\b/i.test(question);
  const surplusTopic = surplusPromotion(question);
  // A calendar-month series cannot be answered by the daily report (31 visible days).
  const monthAxis =
    require('./ai-assist-monthly-sales').hasAxis(question) &&
    /\b(?:tills?|takings|turnover|sales|revenue|shop|store|business)\b/i.test(question);
  const allocation = require('./ai-assist-purchase-budget').allocationTopic(question);
  const advisor = require('./ai-assist-business-review').requestsAdvice(question);
  const outlook = require('./ai-assist-sales-forecast').outlook(question);
  const shopper = require('./ai-assist-customer-statement').discovery(question)
    ? 'statement'
    : require('./ai-assist-customer-purchases').discovery(question);
  const deliveryScore = require('./ai-assist-supplier-performance');
  const timing = deliveryScore.topic(question);
  const reconcile = timing || require('./ai-assist-order-check').discovery(question);
  const drawerComparison = require('./ai-assist-registers').comparisonTopic(question);
  const inventoryComparison = require('./ai-assist-stock-outliers').comparisonTopic(question);
  const activity = require('./ai-assist-staff-activity');
  const staffSales = require('./ai-assist-staff-sales').discovery(question);
  const exceptions = require('./ai-assist-outlet-exceptions').discovery(question);
  const promotionTopic = require('./ai-assist-promotion-review').discovery(question);
  const expiryAdvice = require('./ai-assist-expiry-pricing').discovery(question);
  const opportunities = require('./ai-assist-profit-opportunities').matches(question);
  const valuationTopic = !composite && require('./ai-assist-stock-value').measure(question);
  // Action plans reject report results at dispatch. Keep that same boundary
  // in both the provider prompt and the native tool catalogue.
  const reports =
    kind === 'action'
      ? {}
      : valuationTopic
        ? Object.fromEntries(Object.entries(available).filter(([key]) => key === 'stockValuation'))
        : opportunities
          ? Object.fromEntries(
              Object.entries(available).filter(([key]) => key === 'profitOpportunities')
            )
          : composite
            ? Object.fromEntries(
                Object.entries(available).filter(([key]) => key === 'businessHealth')
              )
            : expiryAdvice
              ? {}
              : promotionTopic
                ? Object.fromEntries(
                    Object.entries(available).filter(
                      ([key]) =>
                        key === 'promotions' ||
                        require('./ai-assist-promotion-review').intents.includes(
                          reportCapabilities[key].intent
                        )
                    )
                  )
                : exceptions
                  ? Object.fromEntries(
                      Object.entries(available).filter(([key]) => key === exceptions)
                    )
                  : staffSales
                    ? Object.fromEntries(
                        Object.entries(available).filter(([key]) => key === staffSales)
                      )
                    : activity.overrideTopic(question)
                      ? Object.fromEntries(
                          Object.entries(available).filter(([key]) => key === 'overrideActivity')
                        )
                      : inventoryComparison
                        ? Object.fromEntries(
                            Object.entries(available).filter(
                              ([key]) => key === 'adjustmentOutliers'
                            )
                          )
                        : drawerComparison
                          ? Object.fromEntries(
                              Object.entries(available).filter(([key]) => key === 'tillOutliers')
                            )
                          : reconcile
                            ? Object.fromEntries(
                                Object.entries(available).filter(
                                  ([key]) =>
                                    reportCapabilities[key].permission === 'orderCheckAllowed' &&
                                    timing ===
                                      deliveryScore.intents.includes(reportCapabilities[key].intent)
                                )
                              )
                            : shopper
                              ? Object.fromEntries(
                                  Object.entries(available).filter(
                                    ([key]) => reportCapabilities[key].profile === shopper
                                  )
                                )
                              : outlook
                                ? Object.fromEntries(
                                    Object.entries(available).filter(
                                      ([key]) => key === 'salesForecast'
                                    )
                                  )
                                : advisor
                                  ? Object.fromEntries(
                                      Object.entries(available).filter(
                                        ([key]) => key === 'businessReview'
                                      )
                                    )
                                  : allocation
                                    ? Object.fromEntries(
                                        Object.entries(available).filter(
                                          ([key]) => key === 'purchaseBudget'
                                        )
                                      )
                                    : monthAxis
                                      ? Object.fromEntries(
                                          Object.entries(available).filter(
                                            ([key]) => key === 'monthlyTrend'
                                          )
                                        )
                                      : surplusTopic
                                        ? Object.fromEntries(
                                            Object.entries(available).filter(
                                              ([key]) => key === 'clearanceReview'
                                            )
                                          )
                                        : moneyMovement
                                          ? Object.fromEntries(
                                              Object.entries(available).filter(
                                                ([key]) => key === 'cashFlow'
                                              )
                                            )
                                          : pricePlanning
                                            ? Object.fromEntries(
                                                Object.entries(available).filter(
                                                  ([key]) => key === 'marginReview'
                                                )
                                              )
                                            : merchandiseEarnings
                                              ? Object.fromEntries(
                                                  Object.entries(available).filter(([key]) =>
                                                    productRatio
                                                      ? reportCapabilities[key].intent ===
                                                        productRatio
                                                      : reportCapabilities[key].intent ===
                                                          'product_profit' ||
                                                        (reportCapabilities[key].intent ===
                                                          'product_margin' &&
                                                          /%|\b(?:margins?|percent\w*|ratios?|rates?)\b/i.test(
                                                            question
                                                          )) ||
                                                        (reportCapabilities[key].intent ===
                                                          'product_loss' &&
                                                          /\b(?:loss\w*|lost|negative|below|losing)\b/i.test(
                                                            question
                                                          ))
                                                  )
                                                )
                                              : settlementTopic(question)
                                                ? Object.fromEntries(
                                                    Object.entries(available).filter(
                                                      ([key]) => key === 'settlementReview'
                                                    )
                                                  )
                                                : tenderCounts
                                                  ? Object.fromEntries(
                                                      Object.entries(available).filter(
                                                        ([key]) => key === 'reconcileTenders'
                                                      )
                                                    )
                                                  : taxTopic
                                                    ? Object.fromEntries(
                                                        Object.entries(available).filter(
                                                          ([key]) => key === 'tax'
                                                        )
                                                      )
                                                    : earningsTopic
                                                      ? Object.fromEntries(
                                                          Object.entries(available).filter(
                                                            ([key]) =>
                                                              earningKey
                                                                ? key === earningKey
                                                                : ratioTopic
                                                                  ? [
                                                                      'grossMargin',
                                                                      'netMargin',
                                                                    ].includes(key)
                                                                  : key === 'profitDrivers' ||
                                                                    (!earningsMovement &&
                                                                      require('./ai-assist-earnings').intents.includes(
                                                                        reportCapabilities[key]
                                                                          .intent
                                                                      ))
                                                          )
                                                        )
                                                      : spendingTopic
                                                        ? Object.fromEntries(
                                                            Object.entries(available).filter(
                                                              ([key]) =>
                                                                reportCapabilities[key]
                                                                  .permission === 'expenseAllowed'
                                                            )
                                                          )
                                                        : teamComparison
                                                          ? Object.fromEntries(
                                                              Object.entries(available).filter(
                                                                ([key]) => key === 'teamSales'
                                                              )
                                                            )
                                                          : teamMetrics
                                                            ? Object.fromEntries(
                                                                Object.entries(available).filter(
                                                                  ([key]) =>
                                                                    key === 'employee' ||
                                                                    (reportCapabilities[key]
                                                                      .permission ===
                                                                      'employeeReportAllowed' &&
                                                                      !activity.supports(
                                                                        reportCapabilities[key]
                                                                          .intent
                                                                      ) &&
                                                                      !require('./ai-assist-reversal-review').supports(
                                                                        reportCapabilities[key]
                                                                          .intent
                                                                      ))
                                                                )
                                                              )
                                                            : available;
  const priorIntent = context.lastReport?.intent;
  // Reuse an available report topic. Named reports need their verified entity.
  const knownTopic = Object.keys(reports).find(
    (key) => !reportCapabilities[key].person && reportCapabilities[key].intent === priorIntent
  );
  const expiryTopic = priorIntent === 'expiry_report' && context.expiryAllowed;
  const salesTopic = priorIntent === 'sales' && context.reportAllowed === true;
  const cashierTopic =
    priorIntent === 'employee_sales' &&
    context.currentCashier === true &&
    Object.hasOwn(reports, 'employee');
  // Statements, product history, suggestions and sales totals share an intent.
  // Bind the exact registered view locally and pass no customer identity to the provider.
  const customerTopic =
    priorIntent === 'customer_revenue' &&
    context.currentCustomer === true &&
    Object.keys(reports).find(
      (key) =>
        reportCapabilities[key].intent === priorIntent &&
        reportCapabilities[key].profile === context.lastReport.profile
    );
  const profile = customerTopic && reportCapabilities[customerTopic].profile;
  const lastReport =
    cashierTopic || customerTopic
      ? {
          intent: priorIntent,
          ...(profile ? { report: customerTopic } : {}),
          tool: cashierTopic ? 'continue_cashier_report' : 'continue_customer_report',
        }
      : knownTopic || expiryTopic || salesTopic
        ? {
            intent: priorIntent,
            tool: expiryTopic ? stockExpiry.name : 'report',
            ...(expiryTopic ? {} : { report: knownTopic || 'total' }),
            period: (knownTopic === 'outstandingOrders' ? deliveryPeriods : periods).includes(
              context.lastReport.period
            )
              ? context.lastReport.period
              : null,
          }
        : null;
  const fallback =
    pricePlanning &&
    kind !== 'action' &&
    Object.hasOwn(reports, 'marginReview') &&
    require('./ai-assist-margin-review').target(question)
      ? { tool: { intent: 'margin_review', period: null } }
      : kind === 'action'
        ? {
            mode: 'clarification',
            answer: 'Which record should change, and what should its new value be?',
            suggestions: [],
          }
        : kind === 'interpret'
          ? { useKnowledge: true }
          : {
              answer:
                'I couldn’t match all the details in your question to a live report. I can check the outlet’s total sales, average bill, or best-selling items. Which would help?',
              suggestions: [],
              mode: 'clarification',
            };
  if (kind === 'report' && context.reportAllowed === true) {
    fallback.suggestions = ['Show total sales', 'Show average per sale'];
    if (Object.hasOwn(available, 'items')) fallback.suggestions.push('Show top products');
    else
      fallback.answer =
        'I can check total sales or the average bill for this outlet. Which would help?';
  }
  if (kind === 'report' && !context.reportAllowed)
    fallback.answer =
      'I could not match that request to a report available with your current access. Which report do you need?';
  // Offer only receipt targets that would pass the same checks at dispatch.
  const receiptTargets = new Set();
  const requestedOperation = kind !== 'report' && receiptOperation(question);
  if (requestedOperation) {
    if (mostRecentCheckout(question)) receiptTargets.add('latest');
    else if (currentReceipt.test(question)) receiptTargets.add('current');
  }
  // Never advertise writes on a read-only turn, even with a stale command list.
  const allowCommands = kind !== 'report' && context.mode !== 'read';
  const formOnly = kind === 'action' && messageRequest(question);
  const vendor = formOnly && /\b(?:vendors?|suppliers?)\b/i.test(question);
  const shopperMessage = formOnly && /\b(?:shoppers?|customers?|clients?)\b/i.test(question);
  if (formOnly && vendor && shopperMessage)
    return {
      mode: 'clarification',
      answer: 'Is this message for customers or for a supplier?',
      suggestions: [],
    };
  const commands =
    !allowCommands ||
    (!formOnly &&
      (expiryAdvice || promotionTopic || reconcile || shopper || outlook || advisor || allocation))
      ? []
      : (Array.isArray(context.commands) ? context.commands : []).filter((command) =>
          formOnly
            ? command === (vendor ? 'supplier_message' : 'campaign')
            : command !== 'receipt_review' || receiptTargets.size > 0
        );
  // A directory lookup cannot be answered by composing aggregate sales reports.
  const directoryQuery =
    /\b(?:contacts?|registrations?|directory|profiles?|email addresses|phone numbers)\b/i.test(
      question
    );
  // Combined outlet trends cannot preserve a staff grouping.
  const byOperator =
    /\b(?:cashiers?|staff|employees?|checkout operators?|salespeople|salespersons?)\b/i.test(
      question
    );
  const combinedKeys = offeredCommerce(reports);
  const reportAllowed =
    kind !== 'action' &&
    !composite &&
    !expiryAdvice &&
    !promotionTopic &&
    context.reportAllowed === true &&
    !reconcile &&
    !shopper &&
    !outlook &&
    !allocation &&
    !advisor &&
    !directoryQuery &&
    !byOperator &&
    !spendingTopic &&
    !earningsTopic &&
    !moneyMovement &&
    !merchandiseEarnings &&
    !surplusTopic;
  // A fully scoped current-stock request needs no provider. The report
  // controller uses this same parser to distinguish strict and inclusive levels.
  if (kind === 'interpret' && reportAllowed && !context.lastReport) {
    const quantity = require('./ai-assist-stock-snapshot').quantityReport(question);
    if (quantity && Object.hasOwn(reports, quantity))
      return { tool: { intent: reportCapabilities[quantity].intent, period: null } };
  }
  if (
    kind === 'interpret' &&
    reportAllowed &&
    !context.lastReport &&
    Object.hasOwn(reports, 'lowStock')
  ) {
    const stock = require('./ai-assist-stock-snapshot');
    const choice = stock.comparisonChoice(question);
    if (choice) return choice;
    if (stock.snapshot(question))
      return { tool: { intent: reportCapabilities.lowStock.intent, period: null } };
  }
  if (
    reportAllowed &&
    Object.hasOwn(reports, 'total') &&
    /^कल /u.test(question.trim()) &&
    require('./ai-assist-report-language').combinedSales(question) &&
    require('./ask-posnic.service').activityPeriod(question, null) !== 'yesterday'
  ) {
    return {
      ...chooseWindow(question, { pending_calendar: 'total' }),
      answer: 'क्या आप बीते कल की सभी भुगतान विधियों की कुल बिक्री देखना चाहते हैं?',
      suggestions: ['yesterday'],
    };
  }
  // An unfamiliar leading word may be a date typo, employee or outlet.
  // Validate the remaining measure before offering explicit, unfiltered totals.
  const unknownPrefix = /^(?!kal\b|aaj\b)[a-z]+ (?=kitn[ai] (?:total|overall) )/i;
  if (
    reportAllowed &&
    Object.hasOwn(reports, 'total') &&
    unknownPrefix.test(question.trim()) &&
    require('./ai-assist-report-language').combinedSales(
      question.trim().replace(unknownPrefix, 'kal ')
    )
  ) {
    return {
      mode: 'clarification',
      answer:
        'Which day and outlet did you mean? For all payment methods at this outlet, choose a total below.',
      suggestions: ['Show total sales yesterday', 'Show total sales today'],
    };
  }
  // Keep the measure while asking about an open start or a partial day.
  if (
    reportAllowed &&
    Object.hasOwn(reports, 'total') &&
    require('./ai-assist-report-language').openEndedSales(question)
  ) {
    return {
      ...chooseWindow(question, { pending_calendar: 'total' }),
      answer:
        'When should I start adding up sales across all payment methods? Choose a period ending today.',
      suggestions: ['today', 'this week', 'this month', 'this year'],
    };
  }
  if (
    reportAllowed &&
    Object.hasOwn(reports, 'averageTransactionValue') &&
    /depuis ce matin\s*[?.!]*$/i.test(question) &&
    require('./ai-assist-report-language').receiptAverage(
      question.replace(/depuis ce matin\s*[?.!]*$/i, "aujourd'hui")
    )
  ) {
    return {
      ...chooseWindow(question, { pending_calendar: 'averageTransactionValue' }),
      answer:
        'Je peux calculer le ticket moyen depuis minuit, heure du magasin. Voulez-vous inclure les ventes de nuit ?',
      suggestions: ["aujourd'hui"],
    };
  }
  // Do not infer the outlet calendar day from a trading day, or
  // silently drop a monetary qualifier from an unsold-unit request.
  if (
    kind === 'interpret' &&
    reportAllowed &&
    !context.lastReport &&
    Object.hasOwn(reports, 'unsold')
  ) {
    const prompt = question
      .normalize('NFC')
      .toLowerCase()
      .trim()
      .replace(/[?.! ]+$/u, '');
    if (
      /^what(?:['’]s| has) been (?:sitting there|on the shelves|in stock) all day (?:with no takers|without sales|with no sales)$/u.test(
        prompt
      )
    )
      return {
        ...chooseWindow(question, { pending_calendar: 'unsold' }),
        answer: 'Which day should I check for stock with no sales?',
        suggestions: ['today', 'yesterday'],
      };
    if (
      /^(?:இன்று|இன்றைக்கு) (?:சில்லறை ரூப்பாத்துல|ரூபாயில்) (?:ஒண்ணும் விற்காத|விற்காத),? (?:ஸ்டாக்ல|கையிருப்பில்) (?:இருக்கிற|உள்ள) பொருட்கள் எவை$/u.test(
        prompt
      )
    )
      return {
        mode: 'clarification',
        answer: 'இன்று ஒரு யூனிட் கூட விற்காத கையிருப்புப் பொருட்களைப் பார்க்க வேண்டுமா?',
        suggestions: ['இன்று ஒண்ணும் விற்காத ஸ்டாக் ஐட்டங்க எல்லாம் என்ன?'],
      };
  }
  // A morning window may exclude overnight sales. Ask before changing
  // the boundary to the outlet's full calendar day.
  if (
    reportAllowed &&
    Object.hasOwn(reports, 'unsold') &&
    /depuis ce matin\s*[?.!]*$/i.test(question) &&
    require('./ai-assist-report-language').inventoryIntent(
      question.replace(/depuis ce matin\s*[?.!]*$/i, "aujourd'hui")
    ) === 'no_sale_items'
  ) {
    return {
      mode: 'clarification',
      answer:
        'Je peux vérifier les produits en stock sans vente depuis minuit, heure du magasin. Voulez-vous la journée entière ?',
      suggestions: ["Quels produits en stock n'ont eu aucune vente aujourd'hui ?"],
    };
  }
  // "Aaj tak" gives an end date only. Zero units sold is not zero inventory.
  if (
    reportAllowed &&
    Object.hasOwn(reports, 'unsold') &&
    /\baaj tak\b/i.test(question) &&
    /\b(?:na|nahi|nahin|nhi) (?:bik[aei]|bech[aei])\b/i.test(question) &&
    /\b(?:products?|items?|units?|samaan)\b/i.test(question)
  ) {
    return {
      ...chooseWindow(question, { pending_calendar: 'unsold' }),
      answer: 'Which period should I check for in-stock products with no sales?',
      suggestions: [
        'Show unsold stock for all time',
        'today',
        'this week',
        'this month',
        'this year',
      ],
    };
  }
  if (
    kind === 'interpret' &&
    reportAllowed &&
    !context.lastReport &&
    Object.hasOwn(reports, 'salesByTender') &&
    require('./ai-assist-daily-measure').paymentDayMissing(question)
  )
    return {
      ...chooseWindow(question, { pending_calendar: 'salesByTender' }),
      answer: 'Para qual dia você quer as vendas por forma de pagamento?',
      suggestions: ['today', 'yesterday'],
    };
  // Reuse the payment report's subtotal logic only for standalone, scoped
  // queries. Leave other filters and multiple periods to the planner.
  if (
    reportAllowed &&
    (!context.lastReport || salesTopic || priorIntent === 'payment_mix') &&
    Object.hasOwn(reports, 'salesByTender') &&
    require('./ask-posnic-scheduled-financials').tenderPair(question)
  ) {
    const request = question
      .trim()
      .toLowerCase()
      .replace(/^(?:hey,? )?(?:just )?catching up[, \u2014\u2013:-]+/, '')
      .replace(
        /^how much did we (?:pull in|take in|collect) (?:in total|total|altogether) /,
        'total takings '
      )
      .replace(/\s+/g, ' ')
      .replace(/[?.!]+$/, '')
      .replace(
        /^(?:please )?(?:what['’]?s |what is |show (?:me )?|give me |calculate )?(?:the )?/,
        ''
      );
    // Also accept the tender pair after the calendar window. Keep this
    // anchored so a named cashier, exclusions or another day cannot be dropped.
    const trailing =
      /^(?:total|overall|combined|sum of) (?:(?:take|takings|revenue)(?: from (?:all )?sales)?|sales|payments|money (?:we(?:['’]ve| have) )?(?:taken in|collected)) (?:for )?(today|yesterday|(?:this|last) (?:week|month|year))( so far)?,? (?:from |for )?(?:both )?(?:cash|cards?|upi) *(?:and|n|&|\+) *(?:cash|cards?|upi)(?: both(?: included)?| combined| together)?$/.exec(
        request
      );
    const spoken =
      /^how much (?:did )?we (?:ring up|take in|sell|collect) (today|yesterday|(?:this|last) (?:week|month|year))( so far)?(?: in)?(?: total)?,? (?:from |by )?(?:cash|cards?|upi) *(?:and|n|&|\+) *(?:cash|cards?|upi)(?: both(?: included)?| included| combined| together)?$/.exec(
        request
      );
    // The day precedes the pair in Hindi. Keep the complete request anchored
    // and avoid "kal", which can mean either yesterday or tomorrow.
    const hindi =
      /^(?:kitn[ai] )?total (?:hua |hui )?(aaj|today|yesterday) (?:ki |ka |ke )?(?:saari |saare |sabhi )?(?:cash|cards?|upi) (?:aur|and) (?:cash|cards?|upi) (?:sales|payments|bikri)(?: ka| ki| ke)?(?: mila ?ke| mila ?kar)?$/.exec(
        request
      );
    if (hindi)
      return {
        tool: {
          intent: reportCapabilities.salesByTender.intent,
          period: hindi[1] === 'aaj' ? 'today' : hindi[1],
        },
      };
    const scoped =
      trailing ||
      spoken ||
      /^(?:total|overall|combined|sum of) (?:cash|cards?|upi) *(?:and|n|&|\+) *(?:cash|cards?|upi) (?:sales|payments|revenue) (?:for )?(today|yesterday|(?:this|last) (?:week|month|year))(?: (so far|up (?:til|till|until|to) now))?$/.exec(
        request.replace(/ so far today$/, ' today so far')
      );
    if (scoped && (!scoped[2] || /^(?:today|this )/.test(scoped[1]))) {
      const period = reportWindow(scoped[1], null);
      if (period) return { tool: { intent: reportCapabilities.salesByTender.intent, period } };
    }
  }
  // Distinguish a sales measure from a stock balance before offering
  // either report. Never override an employee, product or category filter.
  if (
    kind !== 'action' &&
    !context.lastReport &&
    !/\d|\b(?:only|except|category|for|supplier|branch|employee|sku|named|compare|versus|forecast|order now|create|buy|update|change|send)\b/i.test(
      question
    )
  ) {
    // In-stock plus "nothing left" can mean either no sales or no units.
    // Resolve the measure before asking a model to select a snapshot report.
    if (
      Object.hasOwn(reports, 'unsold') &&
      Object.hasOwn(reports, 'zeroStock') &&
      /\b(?:in[ -]stock|stock (?:mein|me|mai) (?:hai|hain))\b/i.test(question) &&
      /\b(?:no (?:units?|stock) left|zero units? (?:left|remaining)|nothing left|(?:unit|piece|stock)s? (?:nahi|nahin|nhi) (?:bach[aei]|bachey))\b/i.test(
        question
      ) &&
      /\b(?:today|aaj)\b/i.test(question) &&
      !/\b(?:aaj tak|until|since|kal|yesterday|week|month|year|last|before|tomorrow|yday)\b/i.test(
        question
      )
    ) {
      return {
        mode: 'clarification',
        answer:
          'Do you mean products still in stock with no sales today, or products with no units left right now?',
        suggestions: ['Show unsold products today', 'Show products with exactly zero stock'],
      };
    }
    const stocked = /\b(?:in[ -]stock|stock (?:me|mein) (?:hai|hain))\b/i.test(question);
    const noneSold =
      /\b(?:zero units? (?:sold|bech[aei]|bike)|(?:sold|bech[aei]) zero units?|ek bhi (?:unit )?(?:na|nahi|nahin|nhi) (?:bech[aei]|bik[aei]))\b/i.test(
        question
      );
    if (Object.hasOwn(reports, 'unsold') && stocked && noneSold) {
      // "Until today" may span more than today. Don't silently narrow it.
      if (/\b(?:aaj tak|until today|to date)\b/i.test(question))
        return {
          ...chooseWindow(question, { pending_calendar: 'unsold' }),
          answer:
            'How far back should I check for in-stock products with no sales? Choose a period ending today.',
          suggestions: [
            'Show unsold stock for all time',
            'today',
            'this week',
            'this month',
            'this year',
          ],
        };
      const period = reportWindow(question, null);
      if (period) return { tool: { intent: reportCapabilities.unsold.intent, period } };
    }
  }
  const canCombine = reportAllowed && combinedKeys.length >= 2;
  const enquiries =
    reconcile || shopper || outlook || advisor || allocation || valuationTopic || availability
      ? []
      : basketCatalog.available(context);
  const offered = new Set([
    ...(Object.keys(reports).length ? ['report'] : []),
    ...(canCombine ? ['commerce_review'] : []),
    ...(reports.outstandingOrders ? ['expected_supplier_deliveries'] : []),
    ...(enquiries.length ? ['basket_enquiry'] : []),
    ...(!reconcile && !shopper && !outlook && !advisor && !allocation && context.expiryAllowed
      ? [stockExpiry.name]
      : []),
    ...(context.expiryPricingAllowed && kind !== 'action' ? [expiryPricing.name] : []),
    ...(cashierTopic || customerTopic ? [lastReport.tool] : []),
    'outside_scope',
    'clarify',
    ...commands,
  ]);
  // Limit discovery to a receipt review only for an unambiguous reference.
  // "This month" and "that customer" alone are not receipt identifiers.
  const focusedCurrent =
    receiptTargets.has('current') &&
    !!context.currentReceipt &&
    /\b(?:this|that|same|earlier) (?:checkout|transaction|receipt|sale|invoice|bill|ticket)\b|(?:इस|उस|इसी|उसी)\s+(?:बिल|रसीद|चालान)|(?:இந்த|அந்த|அதே)\s*(?:ரசீத|பில்|விற்பனை)/iu.test(
      question
    );
  const receiptOnly =
    commands.includes('receipt_review') &&
    (focusedCurrent || (kind === 'action' && receiptTargets.has('latest')));
  if (receiptOnly) {
    fallback.answer =
      'Which receipt should I open? Include its number and say whether you want to review a refund or correct the sale.';
  }
  const simpleLookup =
    kind !== 'action' &&
    reportAllowed &&
    Object.hasOwn(reports, 'latest') &&
    !context.currentReceipt &&
    !context.lastReport &&
    plainCheckoutLookup(question);
  if (availability) {
    fallback.mode = 'clarification';
    fallback.answer =
      'Which single product should change? Give its exact SKU and say whether to put it back on sale or withdraw it. Nothing changed.';
    fallback.suggestions = [];
    delete fallback.useKnowledge;
  }
  // Once discovery has isolated an earnings question, keep both native
  // and JSON planners inside the same read-only report contract.
  const earningsRequest =
    kind !== 'action' &&
    earningsTopic &&
    !earningsMovement &&
    !receiptOnly &&
    !availability &&
    !lastReport &&
    !requestedOperation &&
    !composite &&
    !expiryAdvice &&
    !promotionTopic;
  if (earningsRequest && !Object.keys(reports).length) {
    return {
      mode: 'clarification',
      suggestions: [],
      answer:
        'I can’t run this earnings report with your current access. Ask a shop administrator to check your report and sales permissions.',
    };
  }
  const earningsOnly =
    earningsRequest &&
    context.reportAllowed === true &&
    Object.keys(reports).every(
      (key) =>
        key === 'profitDrivers' ||
        require('./ai-assist-earnings').intents.includes(reportCapabilities[key].intent)
    );
  const tools = simpleLookup
    ? [
        toolSpec(
          'report',
          'Read the last completed checkout and its line items.',
          { report: { type: 'string', enum: ['latest'] } },
          ['report']
        ),
        toolSpec(
          'clarify',
          'Ask for details when the request is ambiguous or needs a filter.',
          {},
          []
        ),
      ]
    : providerTools(
        reports,
        requestedOperation,
        receiptTargets,
        profile && customerTopic,
        enquiries
      ).filter(
        (entry) =>
          (!formOnly ||
            commands.includes(entry.toolSpec.name) ||
            entry.toolSpec.name === 'clarify') &&
          (!earningsOnly || ['report', 'clarify', 'outside_scope'].includes(entry.toolSpec.name)) &&
          (!availability || [availability.tool, 'clarify'].includes(entry.toolSpec.name)) &&
          (!receiptOnly || ['receipt_review', 'clarify'].includes(entry.toolSpec.name)) &&
          offered.has(entry.toolSpec.name) &&
          (!valuationTopic || ['report', 'clarify', 'outside_scope'].includes(entry.toolSpec.name))
      );
  try {
    const result = await ask(
      {
        feature: 'assist_report_routing',
        tools,
        system: earningsOnly
          ? 'Select one available earnings report in the operator’s language. Gross subtracts goods cost only. Net also subtracts shop expenses. A percentage of revenue is a margin. Preserve the stated period. Clarify if ambiguous or if filters, comparisons, actions or multiple requests cannot be satisfied. Without tools return JSON {"report":"key","period":null} or null.'
          : availability
            ? 'Choose the availability tool only for an immediate change to one product. Copy the full product name or SKU value without its label. Otherwise clarify. Without tools return JSON {"command":"' +
              availability.tool +
              '","arguments":{"product":"exact name or SKU"}} or null.'
            : simpleLookup
              ? 'Choose report only for an unfiltered request to read the latest checkout or its contents. Otherwise clarify. Without tools return {"report":"latest"} or null.'
              : receiptOnly
                ? focusedCurrent
                  ? 'Choose receipt_review only for an explicit refund or sale correction on the bill already displayed. Use current, never a newer checkout. For named goods copy the exact phrase including quantities. Clarify if there are multiple tasks, conditions, other bills, a supplier, void or status request. Only prepare a review. Without tools return JSON {"command":"receipt_review","arguments":{"target":"current","operation":"return"}} or operation editor for corrections, or {} for clarification.'
                  : 'Interpret a till operator in any language. Choose receipt_review for an explicit request to give money back, accept returned goods or correct a mistake on the most recent checkout. This opens a review only. For specific goods, include goods as a single verbatim excerpt containing all quantities and item names. Never translate, reformat or infer a quantity. The last customer or the bill just issued identifies the latest checkout. For a status query, a supplier purchase, a void, multiple actions or an unclear target choose clarify. Without tools respond with JSON {"command":"receipt_review","arguments":{"target":"latest","operation":"return"}} or operation editor for corrections, or {} for clarification.'
                : 'Choose one offered tool for the complete meaning in any language. Interpret idioms, ignore greetings and clarify uncertain requests. ' +
                  'For a date-only follow-up use lastReport, even across languages. A new subject overrides it. ' +
                  'For clearly unrelated questions use outside_scope (JSON {"outside_scope":true}). Keep unfamiliar POS features in scope. ' +
                  'Choose clarify for unsupported constraints. The application handles approvals and execution. ' +
                  (commands.length
                    ? 'For actions return {command,arguments}. Copy arguments verbatim. Never infer cash or treat how-to questions as actions. '
                    : 'Read only. Never propose commands. ') +
                  (commands.includes('receipt_review')
                    ? 'Only for explicit refunds or corrections use receipt_review(operation,target), operation return or editor, target current or latest. Use only offered choices. Never convert a void, deletion or cancellation to a refund. '
                    : '') +
                  (reportGuidance(reports) || '') +
                  ' Use only supplied keys. Without tools return JSON {report,period} or null if unsupported. ' +
                  'Copy any customerName or employeeName exactly. Distinguish buyers from operators. Never aggregate away a person, ' +
                  'filter, comparison, item, date, condition or grouping. Use null for an unspecified period. Never return numbers or execute.',
        prompt: JSON.stringify(
          earningsOnly
            ? { question, reports, periods, availableActionTools: [] }
            : availability
              ? { question, availableActionTools: [availability.tool] }
              : simpleLookup
                ? { question, availableActionTools: [] }
                : receiptOnly
                  ? { question, accessMode: context.mode, availableActionTools: ['receipt_review'] }
                  : {
                      lastReport,
                      ...(allocation
                        ? {
                            planningRule:
                              'A cash constraint for replenishment is a report. The server reads the money amount from the question and computes quantities across the current outlet, prioritising stockouts. No item names or period are required.',
                          }
                        : {}),
                      question,
                      accessMode: context.mode,
                      hasCurrentReceipt: Boolean(context.currentReceipt),
                      availableActionTools: commands,
                      ...(enquiries.length
                        ? {
                            basketEnquiry: {
                              enquiries,
                              items: 'Exact basket from the operator including quantities',
                            },
                          }
                        : {}),
                      ...(!reconcile &&
                      !shopper &&
                      !outlook &&
                      !advisor &&
                      !allocation &&
                      context.expiryAllowed
                        ? {
                            expiryReport: {
                              description: stockExpiry.description,
                              periods: stockExpiry.periods,
                              jsonFormat: { expiry: { period: 'next_days', days: 30 } },
                            },
                          }
                        : {}),
                      reports,
                      ...(canCombine
                        ? {
                            combinedReport: {
                              keys: combinedKeys,
                              format: {
                                review: { reports: combinedKeys.slice(0, 2), period: 'this month' },
                              },
                              rule: 'Choose two or three only when each is requested for the same outlet and period.',
                            },
                          }
                        : {}),
                      periods,
                      ...(reports.outstandingOrders
                        ? { expectedDeliveryPeriods: deliveryPeriods }
                        : {}),
                    }
        ),
      },
      context
    );
    const parsed = result.status && ai.jsonFrom(result.data?.text);
    const plan = parsed?.toolUse
      ? decodeTool(parsed.toolUse, tools)
      : simpleLookup && parsed?.report === 'latest'
        ? { period: null, ...parsed }
        : parsed;
    if (formOnly) {
      if (!commands.includes(plan?.command) || !tools.some((t) => t.toolSpec.name === plan.command))
        return fallback;
      const preview = actionPreview(plan, question);
      return preview ? { ...preview, proposedTool: plan.command } : fallback;
    }
    if (
      earningsOnly &&
      (!Object.hasOwn(reports, plan?.report) ||
        Object.keys(plan).some((key) => !['report', 'period'].includes(key)))
    )
      return fallback;
    if (
      availability &&
      (plan?.command !== availability.tool ||
        typeof plan.arguments?.product !== 'string' ||
        Object.keys(plan.arguments).length !== 1 ||
        Object.keys(plan).some((k) => !['command', 'arguments'].includes(k)) ||
        plan.arguments.product.toLowerCase() !== availability.product.toLowerCase())
    )
      return fallback;
    if (
      simpleLookup &&
      (plan?.report !== 'latest' ||
        plan.period != null ||
        Object.keys(plan).some((key) => !['report', 'period'].includes(key)))
    )
      return fallback;
    if (receiptOnly && plan?.command !== 'receipt_review') return fallback;
    if ((shopper || reconcile) && !Object.hasOwn(reports, plan?.report)) return fallback;
    if (outlook && plan?.report !== 'salesForecast') return fallback;
    if (plan?.basket) {
      const { enquiry, items } = plan.basket;
      if (
        !tools.some((t) => t.toolSpec.name === 'basket_enquiry') ||
        !enquiries.includes(enquiry) ||
        Object.keys(plan.basket).some((key) => !['enquiry', 'items'].includes(key)) ||
        typeof items !== 'string' ||
        !items.trim() ||
        items.length > 500 ||
        !question.toLowerCase().includes(items.toLowerCase()) ||
        /\b(?:discount|except|without|yesterday|refund|profit|revenue|sell|record|make a sale|purchase order)\b|%/i.test(
          question
        )
      )
        return fallback;
      const outside = question.toLowerCase().replace(items.toLowerCase(), '');
      if (/\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|and|plus)\b/i.test(outside))
        return fallback;
      return { basket: { enquiry, items } };
    }
    if (kind === 'interpret' && plan?.outside_scope === true && !lastReport)
      return require('./ask-posnic-conversation').scopeReply();
    if (plan?.cashierFilters || plan?.customerFilters) {
      const filters = plan.cashierFilters || plan.customerFilters;
      if (
        !(plan.cashierFilters ? cashierTopic : customerTopic) ||
        kind === 'action' ||
        Object.keys(plan).length !== 1 ||
        typeof filters !== 'object' ||
        !Object.keys(filters).length ||
        Object.keys(filters).some((key) => !['period', 'tender'].includes(key)) ||
        ('period' in filters && !periods.includes(filters.period)) ||
        ('tender' in filters && !['cash', 'card', 'upi', 'all'].includes(filters.tender))
      )
        return fallback;
      const period = reportWindow(question, context.lastReport);
      if (period === undefined || (!period && !filters.tender)) return fallback;
      if (profile) {
        if (
          !period ||
          'tender' in filters ||
          /\b(?:cash|card|upi|credit|debit|tender)\b/i.test(question)
        )
          return fallback;
        return { tool: { intent: priorIntent, continueCustomer: true, profile, period } };
      }
      return {
        tool: {
          intent: priorIntent,
          ...(cashierTopic ? { continueCashier: true } : { continueCustomer: true }),
          ...(filters.tender ? { tender: filters.tender } : {}),
          ...(period ? { period } : {}),
        },
      };
    }
    if (plan?.expiryPricing) {
      const input = plan.expiryPricing;
      const query =
        context.expiryPricingAllowed &&
        kind !== 'action' &&
        Object.keys(plan).length === 1 &&
        expiryPricing.periods.includes(input.period) &&
        !/%|percent/i.test(question) &&
        expiryQuery(input);
      return query ? { tool: { intent: 'expiry_pricing', query } } : fallback;
    }
    if (plan?.expiry) {
      const query =
        context.expiryAllowed &&
        kind !== 'action' &&
        Object.keys(plan).length === 1 &&
        expiryQuery(plan.expiry);
      return query ? { tool: { intent: 'expiry_report', query } } : fallback;
    }
    if (plan?.command === 'receipt_review') {
      const { operation, target } = plan.arguments || {};
      if (
        kind === 'report' ||
        !commands.includes('receipt_review') ||
        !['return', 'editor'].includes(operation) ||
        !['current', 'latest'].includes(target)
      )
        return fallback;
      // A model can propose a workflow, but cannot choose a different sale or turn a void into a refund.
      if (operation !== requestedOperation || !receiptTargets.has(target)) return fallback;
      if (target === 'current' && !context.currentReceipt)
        return {
          answer: 'Which bill do you mean? Open it in Sales History or ask for the latest sale.',
          suggestions: ['Show my last sale'],
          mode: 'clarification',
        };
      return {
        receiptReview: {
          field: operation,
          ...(operation === 'return' && typeof plan.arguments.goods === 'string'
            ? { goods: plan.arguments.goods }
            : {}),
          ...(target === 'current' ? { id: context.currentReceipt } : {}),
        },
      };
    }
    if (plan?.command) {
      const name = registry.toolName(plan.command);
      if (
        !name ||
        !commands.includes(name) ||
        kind === 'report' ||
        !tools.some((entry) => entry.toolSpec.name === name)
      )
        return fallback;
      const preview = actionPreview(plan, availability?.normalized ?? question);
      if (!preview) return fallback;
      if (kind === 'action' || !registry.explicitOnly(name))
        return { ...preview, proposedTool: name };
      return preview;
    }
    if (kind === 'action' || !Object.keys(reports).length) return fallback;
    const calendarReports = ['weekdaySales', 'busiestHours'];
    if (
      (calendarReports.includes(plan?.report) ||
        (Array.isArray(plan?.review?.reports) &&
          plan.review.reports.some((key) => calendarReports.includes(key)))) &&
      /\b(?:cash|upi|credit|card|employees?|cashiers?|items?|products?|profit|customers?|average|forecast|excluding|except|across|all time|lifetime)\b/i.test(
        question
      )
    )
      return fallback;
    if (plan?.review) {
      if (!canCombine) return fallback;
      const review = plan.review;
      if (
        Array.isArray(review.reports) &&
        review.reports.includes('salesByTender') &&
        /\b(?:cash|card|credit|upi|refunds?|except|excluding|only|across|compare outlets|employees?|cashiers?|named|for customer|for client)\b/i.test(
          question
        )
      )
        return fallback;
      if (
        Array.isArray(review.reports) &&
        require('./ai-assist-report-language').conflictsWithRanking(question, review.reports)
      )
        return fallback;
      const components = commercePlan(review.reports);
      if (
        !components ||
        review.reports.some((key) => !combinedKeys.includes(key)) ||
        Object.keys(plan).length !== 1 ||
        Object.keys(review).some((key) => !['reports', 'period'].includes(key)) ||
        (review.period != null && !periods.includes(review.period))
      )
        return fallback;
      const period = reportWindow(question, context.lastReport);
      if (period === undefined) return chooseWindow(question, { pending_reports: components });
      return { tool: { intent: 'commerce_review', components, period } };
    }
    if (!plan || typeof plan.report !== 'string' || !Object.hasOwn(reports, plan.report))
      return fallback;
    if (require('./ai-assist-report-language').conflictsWithRanking(question, [plan.report]))
      return fallback;
    if (
      plan.report === 'total' &&
      require('./ai-assist-directory-language').locationCountSubject(question)
    ) {
      return {
        mode: 'clarification',
        answer:
          'Which locations should I count? I can list your accessible outlets or show their sales separately.',
        suggestions: ['How many branches can I access?'],
      };
    }
    // Receipt totals only support a single payment filter. A provider
    // cannot discard multiple tenders or reinterpret them as all sales.
    if (
      plan.report === 'total' &&
      require('./ai-assist-largest-bill').tenderNames(question).length > 1 &&
      !require('./ai-assist-report-language').combinedSales(question)
    ) {
      return {
        mode: 'clarification',
        answer:
          'Should I combine specific payment methods or show each method separately? Include the period and any methods to include.',
        suggestions: [],
      };
    }
    // A currency amount and a margin percentage are distinct measures.
    if (
      plan.report === 'grossMargin' &&
      Object.hasOwn(reports, 'grossProfit') &&
      /beneficio bruto|ganancia bruta|lucro bruto|bénéfice brut|bruttogewinn|மொத்த லாப|கிராஸ் லாப/iu.test(
        question
      ) &&
      !/%|margen|margem|marge|prozent|porcent|percent|taux|tasa|விகித|சதவீத/iu.test(question)
    ) {
      plan.report = 'grossProfit';
    }
    if (
      plan.report === 'salesByTender' &&
      Object.hasOwn(reports, 'total') &&
      /\btotal (?:de )?(?:vendas|ventas)\b/i.test(question) &&
      /\btodos (?:os |los )?(?:métodos|meios|medios)\b/i.test(question) &&
      !/\b(?:por|cada|separado|individual|exceto|excepto|apenas|somente|desglose|distribuição|comparar|cliente|funcionário)\b/i.test(
        question
      )
    ) {
      plan.report = 'total';
    }
    if (
      plan.report === 'salesByTender' &&
      Object.hasOwn(reports, 'total') &&
      /\b(?:total|overall|combined) (?:sales|revenue|turnover)\b/i.test(question) &&
      /\b(?:all|every) (?:payment methods?|payment types?|tenders?|ways? .{0,25}paid)\b/i.test(
        question
      ) &&
      !/\b(?:each|per|by|separate\w*|breakdown|split|compare|mix|share|group\w*|individual\w*|only|except|excluding)\b/i.test(
        question
      )
    ) {
      plan.report = 'total';
    }
    const capability = reportCapabilities[plan.report];
    // A forecast is not evidence that goods have arrived. Reject a provider
    // window that conflicts with an explicit historical or current period.
    if (
      plan.report === 'outstandingOrders' &&
      futureDeliveryPeriods.includes(plan.period) &&
      (!matchesDeliveryWindow(question, plan.period) ||
        require('./ask-posnic.service').activityPeriod(question, null))
    ) {
      return {
        mode: 'clarification',
        answer: 'Are you checking a supplier balance, a delivery date or stock already received?',
        suggestions: [
          'Show outstanding purchase orders',
          'What stock arrived today?',
          ...(Object.hasOwn(reports, 'supplierBalances') ? ['Show supplier balances'] : []),
        ],
      };
    }
    // Some providers emit today even for a current-only tool. Discard
    // that redundant argument only after proving the requested scope.
    const stockNow =
      plan.report === 'lowStock' && require('./ai-assist-stock-snapshot').snapshot(question);
    if (
      plan.report === 'lowStock' &&
      !stockNow &&
      /(?:ஸ்டாக்|கையிருப்பு|சரக்கு).*(?:இல்லாத|இல்லை|பூஜ்|நெகட்டிவ்)|(?:स्टॉक|मात्रा).*(?:शून्य|माइनस|नकारात्मक)/u.test(
        question
      )
    ) {
      return {
        mode: 'clarification',
        answer: 'Which stock quantities should I include?',
        suggestions: [
          'Show products with exactly zero stock',
          'Show negative stock',
          'Show low stock items',
        ],
      };
    }
    if (
      plan.report === 'lowStock' &&
      !stockNow &&
      require('./ai-assist-stock-snapshot').unresolvedThreshold(question)
    ) {
      return {
        mode: 'clarification',
        answer:
          'I couldn’t verify all the filters. For this outlet right now, should I include items exactly at their reorder point?',
        suggestions: [
          'List items below their reorder point',
          'List items at or below their reorder point',
        ],
      };
    }
    if (stockNow && plan.period === 'today') plan.period = null;
    // A model may default a rolling chart to a single period. The trend
    // service reads the full count and inclusion rules from the user text.
    if (plan.period === undefined || (capability.trendWindow && periods.includes(plan.period)))
      plan.period = null;
    const { properties } = reportParameters(plan.report);
    if (
      Object.keys(plan).some(
        (key) =>
          !Object.hasOwn(properties, key) &&
          !(plan[key] === null && ['period', 'customerName', 'employeeName'].includes(key))
      )
    )
      return fallback;
    const identity = capability.person && reportIdentity(question, plan[capability.person]);
    if (capability.person && !identity) return fallback;
    if (identity) plan[capability.person] = identity.name;
    if (plan.period !== null && !properties.period?.enum.includes(plan.period)) return fallback;
    if (capability.calendarActivity || capability.combine) {
      const period = reportWindow(identity?.filters ?? question, context.lastReport, {
        ledger: capability.allDatesByDefault,
      });
      if (period === undefined) {
        if (
          plan.customerName != null ||
          plan.employeeName != null ||
          ['employee', 'customer', 'latest', 'cancelledInvoices'].includes(plan.report)
        )
          return fallback;
        return chooseWindow(question, { pending_calendar: plan.report });
      }
      plan.period = period;
    }
    if (plan.period && !properties.period) return fallback;
    if (
      plan.report === 'businessReview' &&
      !require('./ai-assist-business-review').supported(question)
    )
      return fallback;
    if (
      plan.report === 'profitDrivers' &&
      !require('./ai-assist-profit-drivers').supported(question)
    )
      return fallback;
    const purchaseScope =
      capability.purchaseFilter &&
      require('./ai-assist-purchase-scope').validate(
        question,
        plan,
        capability.purchaseFilter,
        properties
      );
    if (capability.purchaseFilter && !purchaseScope)
      return {
        mode: 'clarification',
        answer:
          capability.purchaseFilter === 'product'
            ? 'Which product should I compare? Give its full name or SKU.'
            : 'Which supplier balance should I check? Give the full supplier name.',
      };
    if (plan.report === 'marginReview' && !require('./ai-assist-margin-review').target(question))
      return fallback;
    if (
      plan.report === 'quoteFunnel' &&
      (!require('./ai-assist-quote-funnel').supported(question) ||
        (plan.period &&
          plan.period !== require('./ask-posnic.service').periodFrom(question, null, 'month')))
    )
      return fallback;
    if (plan.report === 'stockQuantity') {
      const quantity = require('./ai-assist-stock-quantity');
      if (plan.period || !quantity.valid(quantity.explicit(question))) return fallback;
    }
    const snapshot = require('./ai-assist-outlet-reports').find(capability.intent);
    if (snapshot && !snapshot.supports(question)) return fallback;
    if (
      plan.report === 'stockValuation' &&
      require('./ai-assist-stock-value').unsupported(question)
    )
      return fallback;
    if (
      [
        'negativeStock',
        'zeroStock',
        'lowStock',
        'depletedStock',
        'missingSellingPrices',
        'belowPurchaseCost',
        'missingPurchaseCosts',
        'missingProductImages',
        'incompleteCatalog',
        'duplicateProducts',
        'catalogNameReview',
      ].includes(plan.report) &&
      (plan.period ||
        /\b(?:yesterday|last|between|except|excluding|category|supplier named)\b/i.test(question))
    )
      return fallback;
    if (
      plan.report === 'lowStock' &&
      !stockNow &&
      (require('./ask-posnic.service').activityPeriod(question, null) !== null ||
        /\b(?:out of stock|zero|negative|above|over|only|more than|less than \d|next|forecast)\b/i.test(
          question
        ))
    )
      return fallback;
    if (plan.report === 'latest' && !supportsLatestLookup(question)) {
      if (/\bdiscounts?\b/i.test(question) && Object.hasOwn(reports, 'dailyDiscounts'))
        return {
          mode: 'clarification',
          answer:
            'Do you mean a discount on a particular bill or the discounts applied across the outlet? Enter the receipt number or choose a report.',
          suggestions: ['Show daily discounts this week', 'Show daily discounts this month'],
        };
      if (
        /रिफंड|திருப்பீடு|remboursement|devolución|\b(?:return|refund|reimbursement|edit|correct)\b/iu.test(
          question
        )
      )
        return {
          mode: 'clarification',
          answer:
            'Which receipt should I use? Include its number and say whether you want a return or a correction. Nothing changed.',
          suggestions: [],
        };
      if (/सामान्य दर|औसत|சராசரி|\b(?:average|mean)\b/iu.test(question))
        return {
          mode: 'clarification',
          answer: 'Which period should I use for the average bill?',
          suggestions: ['Show average bill today', 'Show average bill yesterday'],
        };
      // A movement may refer to a sale, inventory or money. Ask for the
      // record type before any lookup, even if the model proposed latest.
      if (
        /^(?:¿?(?:puedes )?(?:mostrarme|muéstrame|ver|abrir) |¿?)(?:el )?(?:último movimiento|movimiento más reciente)(?:,? porfa)?[?.!]*$/iu.test(
          question.trim()
        )
      )
        return {
          mode: 'clarification',
          answer: '¿Buscas una venta, un movimiento de inventario o una entrada de caja?',
          suggestions: ['Mostrar la última venta'],
        };
      if (
        /^(?:(?:pode |poderia )?(?:me )?mostrar )?o que saiu por último(?: agora pouco)?[?.!]*$/iu.test(
          question.trim()
        )
      )
        return {
          mode: 'clarification',
          answer: 'Você quer ver a última venda, uma saída de estoque ou uma saída de caixa?',
          suggestions: ['Mostrar a última venda'],
        };
      return {
        mode: 'clarification',
        answer:
          'I couldn’t identify a specific receipt. Include a receipt number or describe the report and period you need.',
        suggestions: [],
      };
    }
    if (
      plan.report === 'loyaltyPoints' &&
      require('./ai-assist-loyalty').unsupported.test(question)
    )
      return fallback;
    return {
      tool: {
        ...(plan.report === 'latest'
          ? { recent: { count: '1', single: true, period: plan.period } }
          : {}),
        intent: reportCapabilities[plan.report].intent,
        // Do not apply dates invented by the provider to a customer's history.
        period: reportCapabilities[plan.report].profile
          ? identity.filters.match(
              /\b(?:today|yesterday|(?:this|last|previous) (?:week|month|year))\b/i
            )?.[0] || null
          : reportCapabilities[plan.report].permission === 'registerAllowed'
            ? null
            : plan.period,
        customerName: plan.customerName,
        ...(reportCapabilities[plan.report].profile
          ? { profile: reportCapabilities[plan.report].profile }
          : {}),
        ...(plan.employeeName ? { employeeName: plan.employeeName } : {}),
        ...purchaseScope,
      },
    };
  } catch {
    return fallback;
  }
}
module.exports = {
  returnParty,
  classifyGap,
  calendarChoice,
  clarify,
  namedRevenue,
  lifetimeSpend,
  customerActivity,
  customerInvoices,
  invoiceWording,
  customerReceiptReply,
  customerSalesReply,
  invoiceSearch,
  invoiceDateReply,
  invoiceCorrection,
  invoiceRefinement,
  refineCustomerInvoices,
};
