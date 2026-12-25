'use strict';

// Manual instructions only. Never fetch a report or infer that any items matched.
const guides = {
  en: {
    forecast: 'In Low Stock, subtract on-hand and incoming units from the target.',
    below: 'Low Stock · count quantities below the alert level.',
    exact: 'Low Stock · count quantities equal to the alert level.',
    negative: 'In Inventory → Items, count tracked items below 0.',
    depleted: 'In Inventory → Items, count tracked items at 0 or below.',
    low: 'Open Low Stock to compare quantities and alert levels.',
    zero: 'In Inventory → Items, look for tracked stock of exactly 0.',
    cost: 'Add up positive quantities × purchase cost per item.',
    retail: 'Add up positive quantities × selling price per item.',
    limit: 'Live reports in chat require Posnic Cloud.',
  },
  hi: {
    forecast: 'Low Stock में लक्ष्य से मौजूदा और आने वाला स्टॉक घटाएँ।',
    below: 'Low Stock · अलर्ट स्तर से कम मात्रा वाले आइटम गिनें।',
    exact: 'Low Stock · अलर्ट स्तर के बराबर मात्रा वाले आइटम गिनें।',
    negative: 'Inventory → Items में 0 से कम स्टॉक वाले आइटम गिनें।',
    depleted: 'Inventory → Items में 0 या उससे कम स्टॉक वाले आइटम गिनें।',
    low: 'Low Stock में मात्रा और अलर्ट सीमा की तुलना करें।',
    zero: 'Inventory → Items में ठीक 0 स्टॉक वाले आइटम देखें।',
    cost: 'हर आइटम की धनात्मक मात्रा × खरीद मूल्य का योग लें।',
    retail: 'हर आइटम की धनात्मक मात्रा × बिक्री मूल्य का योग लें।',
    limit: 'लाइव रिपोर्ट के लिए Posnic Cloud चाहिए।',
  },
  ta: {
    forecast: 'Low Stock இல் இலக்கிலிருந்து கையிருப்பையும் வரவையும் கழிக்கவும்.',
    below: 'Low Stock · எச்சரிக்கை அளவுக்குக் கீழே உள்ளவற்றை எண்ணுங்கள்.',
    exact: 'Low Stock · எச்சரிக்கை அளவுக்குச் சமமானவற்றை எண்ணுங்கள்.',
    negative: 'Inventory → Items இல் இருப்பு 0க்குக் கீழே உள்ளவற்றை எண்ணுங்கள்.',
    depleted: 'Inventory → Items இல் இருப்பு 0 அல்லது அதற்குக் கீழே உள்ளவற்றை எண்ணுங்கள்.',
    low: 'Low Stock இல் இருப்பையும் எச்சரிக்கை அளவையும் ஒப்பிடுங்கள்.',
    zero: 'Inventory → Items இல் இருப்பு 0 உள்ளவற்றைப் பாருங்கள்.',
    cost: 'இருப்பு 0-க்கு மேல் என்றால், அளவு × கொள்முதல் விலை எனக் கூட்டுங்கள்.',
    retail: 'இருப்பு 0-க்கு மேல் என்றால், அளவு × விற்பனை விலை எனக் கூட்டுங்கள்.',
    limit: 'நேரடி அறிக்கைக்கு Posnic Cloud தேவை.',
  },
  es: {
    forecast: 'En Low Stock, resta del objetivo las existencias y las entradas previstas.',
    below: 'Low Stock · cuenta los artículos por debajo del nivel de alerta.',
    exact: 'Low Stock · cuenta los artículos justo en el nivel de alerta.',
    negative: 'En Inventory → Items, cuenta los artículos con stock menor que 0.',
    depleted: 'En Inventory → Items, cuenta los artículos con stock de 0 o menos.',
    low: 'Compara las cantidades y los límites en Low Stock.',
    zero: 'En Inventory → Items, busca existencias iguales a 0.',
    cost: 'Suma cada cantidad positiva × su costo de compra.',
    retail: 'Suma cada cantidad positiva × su precio de venta.',
    limit: 'Los informes en vivo requieren Posnic Cloud.',
  },
  pt: {
    forecast: 'Em Low Stock, desconte da meta o estoque atual e as entradas previstas.',
    below: 'Low Stock · conte os itens abaixo do nível de alerta.',
    exact: 'Low Stock · conte os itens no nível exato do alerta.',
    negative: 'Em Inventory → Items, conte os itens com estoque abaixo de 0.',
    depleted: 'Em Inventory → Items, conte os itens com estoque igual ou inferior a 0.',
    low: 'Compare quantidades e limites em Low Stock.',
    zero: 'Em Inventory → Items, confira o estoque igual a 0.',
    cost: 'Some cada quantidade positiva × o custo de compra.',
    retail: 'Some cada quantidade positiva × o preço de venda.',
    limit: 'Relatórios ao vivo exigem Posnic Cloud.',
  },
};

const balanceTopics = { zeroStock: 'zero', negativeStock: 'negative', depletedStock: 'depleted' };
const levels = ['low', 'below', 'exact'];
function levelTopic(level) {
  return level.exact ? 'exact' : level.below ? 'below' : 'low';
}
async function inventoryGuide(question, preference, client, previousTopic) {
  const stock = require('./ai-assist-stock-snapshot');
  const request = stock.refinement(question);
  const level = stock.snapshot(question);
  let topic = balanceTopics[stock.quantityReport(question)];
  if (level) topic = levelTopic(level);
  else if (stock.comparisonChoice(question)) topic = 'low';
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
  const locale = require('./ai-assist-valuation-language').language(question, preference, client);
  const guide = guides[locale] || guides.en;
  if (Object.hasOwn(guide, topic)) return { topic, answer: guide[topic] + '\n' + guide.limit };
}
// Keep the full count from the report. The visible page may be shorter.
const titles = {
  hi: {
    zero: 'शून्य स्टॉक वाले आइटम',
    low: 'कम स्टॉक वाले आइटम',
    below: 'रीऑर्डर स्तर से नीचे के आइटम',
    exact: 'ठीक रीऑर्डर स्तर पर आइटम',
  },
  ta: {
    zero: 'இருப்பு பூஜ்யமாக உள்ள பொருட்கள்',
    low: 'இருப்பு குறைவான பொருட்கள்',
    below: 'மறுஆர்டர் அளவுக்குக் கீழே உள்ள பொருட்கள்',
    exact: 'மறுஆர்டர் அளவில் உள்ள பொருட்கள்',
  },
  es: {
    zero: 'Artículos con existencias en cero',
    low: 'Artículos con pocas existencias',
    below: 'Artículos por debajo del punto de pedido',
    exact: 'Artículos en el punto de pedido',
  },
  pt: {
    zero: 'Produtos com estoque zerado',
    low: 'Produtos com estoque baixo',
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
