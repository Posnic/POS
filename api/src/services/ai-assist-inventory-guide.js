'use strict';

// Manual instructions only. Never fetch a report or infer that any items matched.
const guides = {
  en: {
    low: 'Open Low Stock to compare quantities and alert levels.',
    zero: 'In Inventory → Items, look for tracked stock of exactly 0.',
    cost: 'Add up positive quantities × purchase cost per item.',
    retail: 'Add up positive quantities × selling price per item.',
    limit: 'Live reports in chat require Posnic Cloud.',
  },
  hi: {
    low: 'Low Stock में मात्रा और अलर्ट सीमा की तुलना करें।',
    zero: 'Inventory → Items में ठीक 0 स्टॉक वाले आइटम देखें।',
    cost: 'हर आइटम की धनात्मक मात्रा × खरीद मूल्य का योग लें।',
    retail: 'हर आइटम की धनात्मक मात्रा × बिक्री मूल्य का योग लें।',
    limit: 'लाइव रिपोर्ट के लिए Posnic Cloud चाहिए।',
  },
  ta: {
    low: 'Low Stock இல் இருப்பையும் எச்சரிக்கை அளவையும் ஒப்பிடுங்கள்.',
    zero: 'Inventory → Items இல் இருப்பு 0 உள்ளவற்றைப் பாருங்கள்.',
    cost: 'இருப்பு 0-க்கு மேல் என்றால், அளவு × கொள்முதல் விலை எனக் கூட்டுங்கள்.',
    retail: 'இருப்பு 0-க்கு மேல் என்றால், அளவு × விற்பனை விலை எனக் கூட்டுங்கள்.',
    limit: 'நேரடி அறிக்கைக்கு Posnic Cloud தேவை.',
  },
  es: {
    low: 'Compara las cantidades y los límites en Low Stock.',
    zero: 'En Inventory → Items, busca existencias iguales a 0.',
    cost: 'Suma cada cantidad positiva × su costo de compra.',
    retail: 'Suma cada cantidad positiva × su precio de venta.',
    limit: 'Los informes en vivo requieren Posnic Cloud.',
  },
  pt: {
    low: 'Compare quantidades e limites em Low Stock.',
    zero: 'Em Inventory → Items, confira o estoque igual a 0.',
    cost: 'Some cada quantidade positiva × o custo de compra.',
    retail: 'Some cada quantidade positiva × o preço de venda.',
    limit: 'Relatórios ao vivo exigem Posnic Cloud.',
  },
};

async function inventoryGuide(question, preference, client) {
  const stock = require('./ai-assist-stock-snapshot');
  let topic;
  if (stock.zeroNow(question)) topic = 'zero';
  else if (stock.snapshot(question)) topic = 'low';
  else {
    // A standalone valuation has no previous report or conversation to read.
    const value = await require('./ai-assist-stock-value').select(null, question);
    if (!value || value.category || value.unsupported) return;
    topic = value.basis;
  }
  const locale = require('./ai-assist-valuation-language').language(question, preference, client);
  const guide = guides[locale] || guides.en;
  if (Object.hasOwn(guide, topic)) return guide[topic] + '\n' + guide.limit;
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

module.exports = { inventoryGuide, localizeCount };
