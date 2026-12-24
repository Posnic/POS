'use strict';

const moment = require('moment-timezone');
const { language } = require('./ai-assist-valuation-language');

// Keep business values out of translation. Each message receives the same
// verified dates and counts as the table, including excluded item totals.
const labels = {
  en: {
    title: 'Supplier deliveries',
    columns: ['Item', 'Units received'],
    unnamed: 'Unnamed item',
    received: (day) => 'Stock received for ' + day + ' (tracked items).',
    empty: (day) => 'No incoming items appear in the stock movement log for ' + day + '.',
    off: 'Stock management is currently off. Check Receivings for purchase documents.',
    warning: ({ invalid, items }) =>
      [
        'Incomplete report.',
        invalid ? invalid + ' invalid ' + (invalid === 1 ? 'quantity.' : 'quantities.') : '',
        'Excluded ' +
          items +
          (items === 1 ? ' item' : ' items') +
          ' with unreliable totals. Check Receivings.',
      ]
        .filter(Boolean)
        .join(' '),
    limit: 'Showing the first 50 items by units received.',
  },
  hi: {
    title: 'सप्लायर से आवक',
    columns: ['वस्तु', 'प्राप्त मात्रा'],
    unnamed: 'बिना नाम की वस्तु',
    today: 'आज',
    yesterday: 'कल की आवक',
    all_time: 'पूरी अवधि',
    received: (day) => day + ' · स्टॉक में दर्ज किया गया सामान।',
    empty: (day) => day + ' · स्टॉक रिकॉर्ड में कोई आवक दर्ज नहीं है।',
    off: 'स्टॉक प्रबंधन अभी बंद है। खरीद के दस्तावेज़ देखने के लिए प्राप्तियाँ खोलें।',
    warning: ({ invalid, items }) =>
      'रिपोर्ट अधूरी है। गलत मात्राएँ (' +
      invalid +
      ')। कुल की पुष्टि न होने पर छोड़ी गई वस्तुएँ (' +
      items +
      ')। प्राप्तियाँ जाँचें।',
    limit: 'प्राप्त मात्रा के अनुसार पहली 50 वस्तुएँ दिखाई गई हैं।',
  },
  ta: {
    title: 'சரக்கு வரவு',
    columns: ['பொருள்', 'பெற்ற அளவு'],
    unnamed: 'பெயரிடப்படாத பொருள்',
    today: 'இன்று',
    yesterday: 'நேற்று',
    all_time: 'எல்லா நாட்களும்',
    received: (day) => day + ' · இருப்புப் பதிவில் சேர்க்கப்பட்ட பொருட்கள்.',
    empty: (day) => day + ' · இருப்புப் பதிவில் வரவு எதுவும் இல்லை.',
    off: 'இருப்பு மேலாண்மை முடக்கப்பட்டுள்ளது. கொள்முதல் ஆவணங்களைச் சரக்கு வரவுகளில் பார்க்கவும்.',
    warning: ({ invalid, items }) =>
      'முழுமையற்ற அறிக்கை. தவறான அளவுகள் (' +
      invalid +
      '). மொத்தம் உறுதியாகாததால் விடுபட்ட பொருட்கள் (' +
      items +
      '). சரக்கு வரவுகளைச் சரிபார்க்கவும்.',
    limit: 'பெற்ற அளவின்படி முதல் 50 பொருட்கள் மட்டும் காட்டப்படுகின்றன.',
  },
  es: {
    title: 'Entregas de proveedores',
    columns: ['Artículo', 'Unidades recibidas'],
    unnamed: 'Artículo sin nombre',
    today: 'hoy',
    yesterday: 'ayer',
    all_time: 'todo el historial',
    received: (day) => 'Entradas registradas en el inventario · ' + day + '.',
    empty: (day) => 'No hay entradas en el registro de inventario · ' + day + '.',
    off: 'El control de inventario está desactivado. Consulta los documentos de compra en Recepciones.',
    warning: ({ invalid, items }) =>
      'Informe incompleto. Cantidades no válidas (' +
      invalid +
      '). Artículos excluidos por totales poco fiables (' +
      items +
      '). Revisa las recepciones.',
    limit: 'Se muestran los primeros 50 artículos por unidades recibidas.',
  },
  pt: {
    title: 'Entregas de fornecedores',
    columns: ['Produto', 'Unidades recebidas'],
    unnamed: 'Produto sem nome',
    today: 'hoje',
    yesterday: 'ontem',
    all_time: 'todo o histórico',
    received: (day) => 'Entradas registradas no estoque · ' + day + '.',
    empty: (day) => 'Não há entradas no registro de estoque · ' + day + '.',
    off: 'O controle de estoque está desativado. Consulte os documentos de compra em Recebimentos.',
    warning: ({ invalid, items }) =>
      'Relatório incompleto. Quantidades inválidas (' +
      invalid +
      '). Produtos excluídos por totais não confiáveis (' +
      items +
      '). Confira os recebimentos.',
    limit: 'São exibidos os primeiros 50 produtos por unidades recebidas.',
  },
};

function deliveryLabels(question, preference, client, range, timezone) {
  const locale = language(question, preference, client);
  const copy = labels[locale] || labels.en;
  if (copy === labels.en) return { copy, day: range.label };
  if (['today', 'yesterday', 'all_time'].includes(range.period))
    return { copy, day: copy[range.period] };
  const dates = [range.start_date, range.end_date].map((date) =>
    moment.tz(date, timezone).format('YYYY-MM-DD')
  );
  return { copy, day: [...new Set(dates)].join(' – ') };
}

module.exports = { deliveryLabels };
