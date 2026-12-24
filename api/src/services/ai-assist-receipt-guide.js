'use strict';

// Manual navigation only. The user chooses a receipt and verifies it in POS.
const instructions = {
  en: {
    view: 'Open Sales History and select the bill to see its details.',
    editor: 'In Sales History, check the bill and choose Edit this bill.',
    return:
      'In Sales History, choose the bill and select Return Sale.\nCheck quantities and the refund before confirming.',
    received: 'Open Inventory Logs and filter by date and Purchases.',
    limit: 'Live lookups in chat require Posnic Cloud.',
  },
  hi: {
    view: 'Sales History में बिल चुनकर उसका विवरण देखें।',
    editor: 'Sales History में बिल जाँचें और Edit this bill चुनें।',
    return:
      'Sales History में बिल चुनें और Return Sale दबाएँ।\nपुष्टि से पहले मात्रा और रिफंड जाँचें।',
    received: 'Inventory Logs में तारीख और Purchases चुनें।',
    limit: 'चैट में लाइव जानकारी के लिए Posnic Cloud चाहिए।',
  },
  ta: {
    view: 'Sales History இல் பில்லைத் தேர்ந்தெடுத்து விவரங்களைப் பாருங்கள்.',
    editor: 'Sales History இல் பில்லைச் சரிபார்த்து Edit this bill தேர்ந்தெடுக்கவும்.',
    return:
      'Sales History இல் பில்லைத் தேர்ந்தெடுத்து Return Sale அழுத்தவும்.\nஉறுதிப்படுத்தும் முன் அளவையும் தொகையையும் சரிபார்க்கவும்.',
    received: 'Inventory Logs இல் தேதியையும் Purchases ஐயும் தேர்ந்தெடுக்கவும்.',
    limit: 'நேரடித் தகவலுக்கு Posnic Cloud தேவை.',
  },
  pt: {
    view: 'Em Sales History, selecione a venda para ver os detalhes.',
    editor: 'Em Sales History, confira a venda e escolha Edit this bill.',
    return:
      'Em Sales History, selecione a venda e escolha Return Sale.\nConfira as quantidades e o valor antes de confirmar.',
    received: 'Em Inventory Logs, filtre por data e Purchases.',
    limit: 'Consultas ao vivo no chat exigem Posnic Cloud.',
  },
  es: {
    view: 'En Sales History, selecciona la venta para ver los detalles.',
    editor: 'En Sales History, revisa la venta y elige Edit this bill.',
    return:
      'En Sales History, selecciona la venta y elige Return Sale.\nRevisa las cantidades y el importe antes de confirmar.',
    received: 'En Inventory Logs, filtra por fecha y Purchases.',
    limit: 'Las consultas en vivo requieren Posnic Cloud.',
  },
};

function manualSteps(topic, question, preferences, client) {
  const hint = /\b(?:venda|devolução|recibo de venda)\b/iu.test(question)
    ? 'pt'
    : /\b(?:venta|proveedores|devolución)\b/iu.test(question)
      ? 'es'
      : undefined;
  const locale = require('./ai-assist-valuation-language').language(
    question,
    preferences.response_language && preferences.response_language !== 'auto'
      ? preferences.response_language
      : hint,
    client
  );
  const text = instructions[locale] || instructions.en;
  return topic === 'return' ? text.return : text[topic] + '\n' + text.limit;
}
module.exports = { manualSteps };
