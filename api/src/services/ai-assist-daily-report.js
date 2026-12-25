'use strict';

// Localize only confirmed daily measures. A restricted session, a tender
// filter or a comparison has its own scope text that must remain intact.
const { responseLocale } = require('./ai-assist-daily-measure');

const labels = {
  es: {
    highest: 'Ticket más alto',
    today: 'Hoy',
    yesterday: 'Ayer',
    total: 'Ventas',
    average: 'Promedio por ticket',
    bills: 'Tickets',
    none: 'Sin ventas registradas',
    profit: 'Ganancia bruta',
    missing:
      'No se puede calcular la ganancia bruta. Tickets con coste de compra ausente o no válido',
    rows: ['Ventas antes de impuestos', 'Coste de los productos vendidos'],
    tax: 'Impuestos excluidos',
    refunds: 'Devoluciones descontadas',
    margin: 'Margen bruto',
    unavailable: 'No disponible',
    columns: ['Concepto', 'Valor'],
    note: 'Se descuentan las devoluciones y los costes registrados, sin incluir los gastos operativos.',
  },
  pt: {
    highest: 'Maior venda',
    today: 'Hoje',
    yesterday: 'Ontem',
    total: 'Vendas',
    average: 'Média por venda',
    bills: 'Cupons',
    none: 'Nenhuma venda registrada',
    profit: 'Lucro bruto',
    missing:
      'Não foi possível calcular o lucro bruto. Cupons com custo de compra ausente ou inválido',
    rows: ['Vendas antes dos impostos', 'Custo das mercadorias vendidas'],
    tax: 'Impostos excluídos',
    refunds: 'Devoluções descontadas',
    margin: 'Margem bruta',
    unavailable: 'Indisponível',
    columns: ['Indicador', 'Valor'],
    note: 'Desconta devoluções e custos registrados, sem incluir despesas operacionais.',
  },
  hi: {
    highest: 'सबसे बड़ा बिल',
    today: 'आज',
    yesterday: 'बीता कल',
    total: 'कुल बिक्री',
    average: 'औसत बिल',
    bills: 'बिलों की संख्या',
    none: 'कोई बिक्री दर्ज नहीं हुई',
    profit: 'सकल लाभ',
    missing: 'सकल लाभ उपलब्ध नहीं है। खरीद लागत गायब या गलत वाले बिल',
    rows: ['कर से पहले की बिक्री', 'बिके माल की लागत'],
    tax: 'हटाया गया बिक्री कर',
    refunds: 'घटाई गई वापसी राशि',
    margin: 'सकल मार्जिन',
    unavailable: 'उपलब्ध नहीं',
    columns: ['विवरण', 'मान'],
    note: 'वापसी और दर्ज लागत घटाई गई है। संचालन खर्च नहीं घटाए गए हैं।',
  },
  ta: {
    highest: 'அதிகபட்ச பில்',
    today: 'இன்று',
    yesterday: 'நேற்று',
    total: 'மொத்த விற்பனை',
    average: 'சராசரி பில்',
    bills: 'பில்கள்',
    none: 'விற்பனை பதிவாகவில்லை',
    profit: 'மொத்த லாபம்',
    missing: 'மொத்த லாபத்தைக் கணக்கிட முடியவில்லை. கொள்முதல் விலை இல்லாத அல்லது தவறான பில்கள்',
    rows: ['வரிக்கு முன் விற்பனை', 'விற்ற பொருட்களின் அடக்க விலை'],
    tax: 'நீக்கப்பட்ட விற்பனை வரி',
    refunds: 'கழிக்கப்பட்ட திருப்பித் தரப்பட்ட தொகை',
    margin: 'மொத்த லாப விகிதம்',
    unavailable: 'கிடைக்கவில்லை',
    columns: ['விவரம்', 'மதிப்பு'],
    note: 'திரும்பப் பெற்ற பொருட்களின் தொகையும் பதிவான அடக்க விலையும் கழிக்கப்பட்டுள்ளன. இயக்கச் செலவுகள் கழிக்கப்படவில்லை.',
  },
};

function dailyReport(question, intent, preference, period) {
  if (!['today', 'yesterday'].includes(period)) return null;
  const locale = responseLocale(question, intent, preference);
  const t = labels[locale];
  if (!t) return null;
  const day = t[period];
  return {
    summaryLabels: { day, total: t.total, bills: t.bills, average: t.average, highest: t.highest },
    receipts(amount, count, average) {
      if (!count) return day + ' · ' + t.none + ' (' + amount + ')';
      const bills = t.bills + ' ' + count;
      if (average)
        return (
          day + ' · ' + t.average + ' ' + average + '\n' + t.total + ' ' + amount + ' · ' + bills
        );
      return day + ' · ' + t.total + ' ' + amount + ' · ' + bills;
    },
    missingCost(count) {
      return day + ' · ' + t.missing + ' (' + count + ')';
    },
    profit(report, code, value) {
      const card = report.presentation;
      report.answer = day + ' · ' + t.profit + ' ' + [code, value].filter(Boolean).join(' ');
      card.title = t.profit + ' · ' + day;
      card.columns = [...t.columns];
      card.note = t.note;
      card.rows.forEach((row, i) => {
        row[0] = t.rows[i];
      });
      const stats = [t.profit, t.tax, t.bills, t.refunds, t.margin];
      card.stats.forEach((row, i) => {
        row[0] = stats[i];
        if (row[1] === 'Unavailable') row[1] = t.unavailable;
      });
    },
  };
}
module.exports = { dailyReport };
