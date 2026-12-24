'use strict';

// Manual instructions only. Never fetch a report or infer that any items matched.
const guides = {
  en: {
    low: 'Open Low Stock to compare each quantity with its alert level.',
    zero: 'Open Inventory → Items and check tracked items with a quantity of exactly 0.',
    cost: 'Multiply each positive stock quantity by its purchase cost, then add the amounts.',
    retail: 'Multiply each positive stock quantity by its selling price, then add the amounts.',
    limit: 'Live reports in chat require Posnic Cloud.',
  },
  hi: {
    low: 'Low Stock खोलें और हर आइटम की मात्रा की तुलना उसकी अलर्ट सीमा से करें।',
    zero: 'Inventory → Items खोलें और स्टॉक ट्रैक किए जाने वाले वे आइटम देखें जिनकी मात्रा ठीक 0 है।',
    cost: 'हर आइटम की शून्य से अधिक मात्रा को उसके खरीद मूल्य से गुणा करें और सभी रकम जोड़ें।',
    retail: 'हर आइटम की शून्य से अधिक मात्रा को उसके बिक्री मूल्य से गुणा करें और सभी रकम जोड़ें।',
    limit: 'चैट में लाइव रिपोर्ट के लिए Posnic Cloud चाहिए।',
  },
  ta: {
    low: 'Low Stock திறந்து ஒவ்வொரு பொருளின் இருப்பையும் அதன் எச்சரிக்கை அளவுடன் ஒப்பிடுங்கள்.',
    zero: 'Inventory → Items திறந்து இருப்பு கண்காணிக்கப்படும் பொருட்களில் அளவு சரியாக 0 உள்ளவற்றைப் பாருங்கள்.',
    cost: 'இருப்பு 0-ஐ விட அதிகமுள்ள ஒவ்வொரு பொருளின் அளவையும் அதன் கொள்முதல் விலையால் பெருக்கிக் கூட்டுங்கள்.',
    retail:
      'இருப்பு 0-ஐ விட அதிகமுள்ள ஒவ்வொரு பொருளின் அளவையும் அதன் விற்பனை விலையால் பெருக்கிக் கூட்டுங்கள்.',
    limit: 'அரட்டையில் நேரடி அறிக்கைகளைப் பெற Posnic Cloud தேவை.',
  },
  es: {
    low: 'Abre Low Stock y compara cada cantidad con su nivel de alerta.',
    zero: 'En Inventory → Items, revisa los artículos con control de inventario y cantidad igual a 0.',
    cost: 'Multiplica cada cantidad positiva por su costo de compra y suma los importes.',
    retail: 'Multiplica cada cantidad positiva por su precio de venta y suma los importes.',
    limit: 'Los informes en vivo en el chat requieren Posnic Cloud.',
  },
  pt: {
    low: 'Abra Low Stock e compare cada quantidade com o nível de alerta.',
    zero: 'Em Inventory → Items, confira os produtos com controle de estoque e quantidade igual a 0.',
    cost: 'Multiplique cada quantidade positiva pelo custo de compra e some os valores.',
    retail: 'Multiplique cada quantidade positiva pelo preço de venda e some os valores.',
    limit: 'Os relatórios em tempo real no chat exigem Posnic Cloud.',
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
module.exports = { inventoryGuide };
