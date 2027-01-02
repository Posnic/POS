'use strict';

// Manual instructions only. Never fetch a report or infer that any items matched.
const guides = {
  en: {
    branch_stock:
      'In Inventory → Items, compare the same SKU and unit at each outlet you can access.',
    transfer_advice:
      'Check Low Stock at the destination and incoming orders. Keep enough stock at the source. No stock was moved.',
    forecast: 'In Low Stock, subtract on-hand and incoming units from the target.',
    below: 'Low Stock · count quantities below the alert level.',
    exact: 'Low Stock · count quantities equal to the alert level.',
    health:
      'Open Low Stock for this branch to see items at or below their alert level.\nIn Items, check tracked quantities at zero or below.',
    negative: 'In Inventory → Items, count tracked items below 0.',
    depleted: 'In Inventory → Items, count tracked items at 0 or below.',
    low: 'Open Low Stock to compare quantities and alert levels.',
    positive: 'In Low Stock, count only items with more than zero left.',
    zero: 'In Inventory → Items, look for tracked stock of exactly 0.',
    cost: 'Add up positive quantities × purchase cost per item.',
    retail: 'Add up positive quantities × selling price per item.',
    limit: 'Live reports in chat require Posnic Cloud.',
  },
  hi: {
    branch_stock: 'Inventory → Items में हर उपलब्ध आउटलेट पर एक ही SKU और इकाई की तुलना करें।',
    transfer_advice:
      'गंतव्य का Low Stock और आने वाले ऑर्डर देखें। स्रोत पर पर्याप्त स्टॉक रखें। कोई स्टॉक नहीं भेजा गया।',
    forecast: 'Low Stock में लक्ष्य से मौजूदा और आने वाला स्टॉक घटाएँ।',
    below: 'Low Stock · अलर्ट स्तर से कम मात्रा वाले आइटम गिनें।',
    exact: 'Low Stock · अलर्ट स्तर के बराबर मात्रा वाले आइटम गिनें।',
    health:
      'इस शाखा का Low Stock खोलकर अलर्ट स्तर या उससे कम स्टॉक देखें।\nItems में शून्य या उससे कम स्टॉक जाँचें।',
    negative: 'Inventory → Items में 0 से कम स्टॉक वाले आइटम गिनें।',
    depleted: 'Inventory → Items में 0 या उससे कम स्टॉक वाले आइटम गिनें।',
    low: 'Low Stock में मात्रा और अलर्ट सीमा की तुलना करें।',
    positive: 'Low Stock में केवल शून्य से अधिक मात्रा वाले आइटम गिनें।',
    zero: 'Inventory → Items में ठीक 0 स्टॉक वाले आइटम देखें।',
    cost: 'हर आइटम की धनात्मक मात्रा × खरीद मूल्य का योग लें।',
    retail: 'हर आइटम की धनात्मक मात्रा × बिक्री मूल्य का योग लें।',
    limit: 'लाइव रिपोर्ट के लिए Posnic Cloud चाहिए।',
  },
  ta: {
    branch_stock:
      'Inventory → Items இல் உங்களுக்கு அனுமதியுள்ள கிளைகளில் ஒரே SKU மற்றும் அலகை ஒப்பிடுங்கள்.',
    transfer_advice:
      'பெறும் கிளையில் Low Stock மற்றும் வரவுள்ள ஆர்டர்களைப் பாருங்கள். அனுப்பும் கிளையில் போதிய இருப்பை வைக்கவும். இருப்பு மாற்றப்படவில்லை.',
    forecast: 'Low Stock இல் இலக்கிலிருந்து கையிருப்பையும் வரவையும் கழிக்கவும்.',
    below: 'Low Stock · எச்சரிக்கை அளவுக்குக் கீழே உள்ளவற்றை எண்ணுங்கள்.',
    exact: 'Low Stock · எச்சரிக்கை அளவுக்குச் சமமானவற்றை எண்ணுங்கள்.',
    health:
      'இந்தக் கிளையில் எச்சரிக்கை அளவு அல்லது அதற்குக் கீழே இருப்பு உள்ள பொருட்களை Low Stock இல் பார்க்கவும்.\nItems இல் பூஜ்யம் அல்லது அதற்குக் குறைவான இருப்பைச் சரிபார்க்கவும்.',
    negative: 'Inventory → Items இல் இருப்பு 0க்குக் கீழே உள்ளவற்றை எண்ணுங்கள்.',
    depleted: 'Inventory → Items இல் இருப்பு 0 அல்லது அதற்குக் கீழே உள்ளவற்றை எண்ணுங்கள்.',
    low: 'Low Stock இல் இருப்பையும் எச்சரிக்கை அளவையும் ஒப்பிடுங்கள்.',
    positive: 'Low Stock இல் பூஜ்ஜியத்தை விட அதிக இருப்புள்ள பொருட்களை மட்டும் எண்ணுங்கள்.',
    zero: 'Inventory → Items இல் இருப்பு 0 உள்ளவற்றைப் பாருங்கள்.',
    cost: 'இருப்பு 0-க்கு மேல் என்றால், அளவு × கொள்முதல் விலை எனக் கூட்டுங்கள்.',
    retail: 'இருப்பு 0-க்கு மேல் என்றால், அளவு × விற்பனை விலை எனக் கூட்டுங்கள்.',
    limit: 'நேரடி அறிக்கைக்கு Posnic Cloud தேவை.',
  },
  es: {
    branch_stock:
      'En Inventario → Artículos, compara el mismo SKU y unidad en las sucursales a las que tienes acceso.',
    transfer_advice:
      'Revisa las existencias bajas y los pedidos pendientes en destino. Reserva suficiente en origen. No se trasladó nada.',
    forecast: 'En Low Stock, resta del objetivo las existencias y las entradas previstas.',
    below: 'Low Stock · cuenta los artículos por debajo del nivel de alerta.',
    exact: 'Low Stock · cuenta los artículos justo en el nivel de alerta.',
    health:
      'Abre Low Stock para ver los artículos de esta sucursal que alcanzaron el nivel de alerta o están por debajo.\nEn Items, revisa las cantidades iguales o inferiores a cero.',
    negative: 'En Inventory → Items, cuenta los artículos con stock menor que 0.',
    depleted: 'En Inventory → Items, cuenta los artículos con stock de 0 o menos.',
    low: 'Compara las cantidades y los límites en Low Stock.',
    positive: 'En Low Stock, cuenta solo los artículos con más de cero unidades.',
    zero: 'En Inventory → Items, busca existencias iguales a 0.',
    cost: 'Suma cada cantidad positiva × su costo de compra.',
    retail: 'Suma cada cantidad positiva × su precio de venta.',
    limit: 'Los informes en vivo requieren Posnic Cloud.',
  },
  pt: {
    branch_stock:
      'Em Inventário → Itens, compare o mesmo SKU e unidade nas filiais a que tem acesso.',
    transfer_advice:
      'Confira o estoque baixo e os pedidos a receber no destino. Reserve o suficiente na origem. Nenhum estoque foi transferido.',
    forecast: 'Em Low Stock, desconte da meta o estoque atual e as entradas previstas.',
    below: 'Low Stock · conte os itens abaixo do nível de alerta.',
    exact: 'Low Stock · conte os itens no nível exato do alerta.',
    health:
      'Abra Low Stock para ver os itens desta filial no nível de alerta ou abaixo dele.\nEm Items, confira as quantidades iguais ou inferiores a zero.',
    negative: 'Em Inventory → Items, conte os itens com estoque abaixo de 0.',
    depleted: 'Em Inventory → Items, conte os itens com estoque igual ou inferior a 0.',
    low: 'Compare quantidades e limites em Low Stock.',
    positive: 'Em Low Stock, conte apenas os produtos com saldo acima de zero.',
    zero: 'Em Inventory → Items, confira o estoque igual a 0.',
    cost: 'Some cada quantidade positiva × o custo de compra.',
    retail: 'Some cada quantidade positiva × o preço de venda.',
    limit: 'Relatórios ao vivo exigem Posnic Cloud.',
  },
};

const balanceTopics = { zeroStock: 'zero', negativeStock: 'negative', depletedStock: 'depleted' };
const levels = ['low', 'below', 'exact', 'positive'];
function levelTopic(level) {
  return level.positive ? 'positive' : level.exact ? 'exact' : level.below ? 'below' : 'low';
}
async function inventoryGuide(
  question,
  preference,
  client,
  previousTopic,
  originalQuestion = question
) {
  const stock = require('./ai-assist-stock-snapshot');
  const request = stock.refinement(question);
  const level = stock.snapshot(question);
  let topic = balanceTopics[stock.quantityReport(question)];
  if (/^(?:show )?(?:my )?(?:inventory|stock) health(?: today)?[?.!]*$/i.test(question))
    topic = 'health';
  else if (level) topic = levelTopic(level);
  else if (stock.comparisonChoice(question)) topic = 'low';
  if (!topic) topic = require('./ai-assist-branch-stock').intentFrom(question);
  if (
    !topic &&
    previousTopic === 'transfer_advice' &&
    require('./ai-assist-transfer').suggestionReply(question)
  )
    topic = previousTopic;
  if (!topic && require('./ask-posnic.service').intentFrom(question) === 'reorder_suggestions')
    topic = 'forecast';
  if (
    !topic &&
    request &&
    (levels.includes(previousTopic) || Object.values(balanceTopics).includes(previousTopic))
  ) {
    if (request.repeat) topic = previousTopic;
    if (request.count && (!request.thresholdReference || levels.includes(previousTopic)))
      topic = request.count.report
        ? balanceTopics[request.count.report]
        : levelTopic(request.count);
  }
  if (!topic) {
    // A standalone valuation has no previous report or conversation to read.
    const value = await require('./ai-assist-stock-value').select(null, question);
    if (!value || value.category || value.unsupported) return;
    topic = value.basis;
  }
  const locale = require('./ai-assist-valuation-language').language(
    topic === 'health' ? originalQuestion : question,
    preference,
    client
  );
  const guide = guides[locale] || guides.en;
  if (Object.hasOwn(guide, topic)) return { topic, answer: guide[topic] + '\n' + guide.limit };
}
// Keep the full count from the report. The visible page may be shorter.
const titles = {
  hi: {
    zero: 'शून्य स्टॉक वाले आइटम',
    low: 'कम स्टॉक वाले आइटम',
    positive: 'शेष मात्रा वाले कम स्टॉक के आइटम',
    below: 'रीऑर्डर स्तर से नीचे के आइटम',
    exact: 'ठीक रीऑर्डर स्तर पर आइटम',
  },
  ta: {
    zero: 'இருப்பு பூஜ்யமாக உள்ள பொருட்கள்',
    low: 'இருப்பு குறைவான பொருட்கள்',
    positive: 'குறைந்த இருப்பில் மீதமுள்ள பொருட்கள்',
    below: 'மறுஆர்டர் அளவுக்குக் கீழே உள்ள பொருட்கள்',
    exact: 'மறுஆர்டர் அளவில் உள்ள பொருட்கள்',
  },
  es: {
    zero: 'Artículos con existencias en cero',
    low: 'Artículos con pocas existencias',
    positive: 'Artículos con pocas existencias y saldo positivo',
    below: 'Artículos por debajo del punto de pedido',
    exact: 'Artículos en el punto de pedido',
  },
  pt: {
    zero: 'Produtos com estoque zerado',
    low: 'Produtos com estoque baixo',
    positive: 'Produtos com estoque baixo e saldo positivo',
    below: 'Produtos abaixo do ponto de reposição',
    exact: 'Produtos no ponto de reposição',
  },
};

function localizeCount(report, locale, topic, count) {
  const title = titles[locale]?.[topic];
  if (!title || !Number.isSafeInteger(count) || count < 0) return;
  report.answer = title + ' · ' + count;
}

function reportLimit(locale) {
  return (guides[locale] || guides.en).limit;
}
module.exports = { inventoryGuide, localizeCount, reportLimit };
