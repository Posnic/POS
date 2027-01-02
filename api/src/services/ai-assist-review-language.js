'use strict';

// Receipt values and catalog names are supplied by the priced bill. Only
// the surrounding instructions and labels come from this vocabulary.
const copy = {
  ta: {
    recorded: 'விற்பனை பதிவு செய்யப்பட்டது',
    cancelled: 'விற்பனை ரத்து செய்யப்பட்டது.',
    waiting: 'காத்திருக்கிறது',
    tender: {
      yes: 'பணம் பெற்றதை உறுதிசெய்',
      no: 'இன்னும் இல்லை',
      cancel: 'ரத்துசெய்',
      received: 'பெற்ற பணம்',
      exact: 'சரியான தொகை',
      due: 'மீதித் தொகை',
      change: 'திருப்பித் தர வேண்டியது',
    },
    notice: 'இதைச் சேமித்தால் வாடிக்கையாளரிடமிருந்து பணம் பிடிக்கப்படாது.',
    cash: '{name} கொடுத்த பணம் கிடைத்ததா?',
    credit: 'முழுத் தொகையையும் {name} செலுத்த வேண்டிய கடனாகப் பதிவு செய்யவா?',
    split: '{name} செலுத்திய அனைத்துப் பகுதித் தொகைகளும் கிடைத்தனவா?',
    verify: '{name} செலுத்திய {method} கட்டணத்தைச் சரிபார்த்தீர்களா?',
    revise:
      'மொத்தம் மாறியுள்ளது. உறுதிப்படுத்தும் முன் பிரித்த தொகைகளை மாற்றவும் அல்லது ஒரே கட்டண முறையைத் தேர்வு செய்யவும்.',
    customer: 'வாடிக்கையாளர்',
    total: 'மொத்தம்',
    tax: 'இதில் வரி',
    discount: 'தள்ளுபடி',
    price: 'வாடிக்கையாளர் விலை',
    each: 'ஒன்றுக்கு',
    line: 'வரி உருப்படி முழுமையாக்கம்',
    outlet: 'கடை முழுமையாக்கம்',
    card: 'கார்டு',
    money: 'ரொக்கம்',
  },
  hi: {
    recorded: 'बिक्री दर्ज की गई',
    cancelled: 'बिक्री रद्द कर दी गई।',
    waiting: 'प्रतीक्षा जारी है',
    tender: {
      yes: 'नकद प्राप्ति की पुष्टि करें',
      no: 'अभी नहीं',
      cancel: 'रद्द करें',
      received: 'प्राप्त नकद',
      exact: 'सटीक राशि',
      due: 'बाकी राशि',
      change: 'वापस करें',
    },
    notice: 'इसे सहेजने से ग्राहक के खाते से पैसे नहीं कटेंगे।',
    cash: 'क्या {name} से नकद राशि मिल गई है?',
    credit: 'क्या पूरी राशि {name} के नाम उधार दर्ज करें?',
    split: 'क्या {name} से भुगतान के सभी हिस्से मिल गए हैं?',
    verify: 'क्या आपने {name} के {method} भुगतान की पुष्टि कर ली है?',
    revise: 'कुल राशि बदल गई है। पुष्टि से पहले भुगतान का विभाजन बदलें या एक भुगतान विधि चुनें।',
    customer: 'ग्राहक',
    total: 'कुल',
    tax: 'शामिल कर',
    discount: 'छूट',
    price: 'ग्राहक मूल्य',
    each: 'प्रति इकाई',
    line: 'मद का पूर्णांकन',
    outlet: 'दुकान का पूर्णांकन',
    card: 'कार्ड',
    money: 'नकद',
  },
  te: {
    recorded: 'విక్రయం నమోదైంది',
    cancelled: 'విక్రయం రద్దయింది.',
    waiting: 'వేచి ఉంది',
    tender: {
      yes: 'నగదు అందినట్లు నిర్ధారించండి',
      no: 'ఇంకా లేదు',
      cancel: 'రద్దు చేయి',
      received: 'అందిన నగదు',
      exact: 'ఖచ్చితమైన మొత్తం',
      due: 'బకాయి',
      change: 'తిరిగి ఇవ్వాల్సిన చిల్లర',
    },
    notice: 'దీన్ని సేవ్ చేస్తే కస్టమర్ నుంచి డబ్బు వసూలు కాదు.',
    cash: '{name} నుంచి నగదు అందిందా?',
    credit: 'మొత్తాన్ని {name} ఖాతాలో బాకీగా నమోదు చేయాలా?',
    split: '{name} నుంచి అన్ని చెల్లింపులు అందాయా?',
    verify: '{name} చేసిన {method} చెల్లింపును తనిఖీ చేశారా?',
    revise:
      'మొత్తం మారింది. నిర్ధారించే ముందు చెల్లింపు విభజనను మార్చండి లేదా ఒక చెల్లింపు పద్ధతిని ఎంచుకోండి.',
    customer: 'కస్టమర్',
    total: 'మొత్తం',
    tax: 'ఇందులో పన్ను',
    discount: 'తగ్గింపు',
    price: 'కస్టమర్ ధర',
    each: 'ఒక్కొక్కటికి',
    line: 'వస్తువు ధర సవరణ',
    outlet: 'దుకాణం రౌండింగ్',
    card: 'కార్డు',
    money: 'నగదు',
  },
  ml: {
    recorded: 'വിൽപ്പന രേഖപ്പെടുത്തി',
    cancelled: 'വിൽപ്പന റദ്ദാക്കി.',
    waiting: 'കാത്തിരിക്കുന്നു',
    tender: {
      yes: 'പണം ലഭിച്ചത് സ്ഥിരീകരിക്കുക',
      no: 'ഇതുവരെ ഇല്ല',
      cancel: 'റദ്ദാക്കുക',
      received: 'ലഭിച്ച പണം',
      exact: 'കൃത്യമായ തുക',
      due: 'ബാക്കി തുക',
      change: 'തിരികെ നൽകേണ്ടത്',
    },
    notice: 'ഇത് സേവ് ചെയ്യുമ്പോൾ ഉപഭോക്താവിൽ നിന്ന് പണം ഈടാക്കില്ല.',
    cash: '{name} നൽകിയ പണം ലഭിച്ചോ?',
    credit: 'മുഴുവൻ തുകയും {name} നൽകാനുള്ള കടമായി രേഖപ്പെടുത്തണോ?',
    split: '{name} നൽകിയ എല്ലാ ഭാഗിക പേയ്മെന്റുകളും ലഭിച്ചോ?',
    verify: '{name} നൽകിയ {method} പേയ്മെന്റ് പരിശോധിച്ചോ?',
    revise:
      'ആകെ തുക മാറി. സ്ഥിരീകരിക്കും മുമ്പ് തുകകൾ തിരുത്തുക അല്ലെങ്കിൽ ഒരു പേയ്മെന്റ് രീതി തിരഞ്ഞെടുക്കുക.',
    customer: 'ഉപഭോക്താവ്',
    total: 'ആകെ',
    tax: 'ഉൾപ്പെട്ട നികുതി',
    discount: 'കിഴിവ്',
    price: 'ഉപഭോക്തൃ വില',
    each: 'ഒന്നിന്',
    line: 'ഇനത്തിന്റെ റൗണ്ടിങ്',
    outlet: 'കടയിലെ റൗണ്ടിങ്',
    card: 'കാർഡ്',
    money: 'പണം',
  },
  kn: {
    recorded: 'ಮಾರಾಟ ದಾಖಲಾಗಿದೆ',
    cancelled: 'ಮಾರಾಟವನ್ನು ರದ್ದುಗೊಳಿಸಲಾಗಿದೆ.',
    waiting: 'ಕಾಯಲಾಗುತ್ತಿದೆ',
    tender: {
      yes: 'ನಗದು ಸ್ವೀಕೃತಿ ದೃಢೀಕರಿಸಿ',
      no: 'ಇನ್ನೂ ಇಲ್ಲ',
      cancel: 'ರದ್ದುಮಾಡಿ',
      received: 'ಸ್ವೀಕರಿಸಿದ ನಗದು',
      exact: 'ನಿಖರ ಮೊತ್ತ',
      due: 'ಬಾಕಿ ಮೊತ್ತ',
      change: 'ಹಿಂತಿರುಗಿಸಬೇಕಾದ ಹಣ',
    },
    notice: 'ಇದನ್ನು ಉಳಿಸಿದಾಗ ಗ್ರಾಹಕರಿಂದ ಹಣ ಕಡಿತವಾಗುವುದಿಲ್ಲ.',
    cash: '{name} ಅವರಿಂದ ನಗದು ಸ್ವೀಕರಿಸಿದ್ದೀರಾ?',
    credit: 'ಪೂರ್ಣ ಮೊತ್ತವನ್ನು {name} ಅವರ ಬಾಕಿಯಾಗಿ ದಾಖಲಿಸಬೇಕೇ?',
    split: '{name} ಅವರಿಂದ ಎಲ್ಲಾ ಭಾಗಗಳ ಪಾವತಿ ಬಂದಿದೆಯೇ?',
    verify: '{name} ಅವರ {method} ಪಾವತಿಯನ್ನು ಪರಿಶೀಲಿಸಿದ್ದೀರಾ?',
    revise:
      'ಒಟ್ಟು ಮೊತ್ತ ಬದಲಾಗಿದೆ. ದೃಢೀಕರಿಸುವ ಮೊದಲು ಪಾವತಿ ಹಂಚಿಕೆಯನ್ನು ಸರಿಪಡಿಸಿ ಅಥವಾ ಒಂದು ಪಾವತಿ ವಿಧಾನವನ್ನು ಆರಿಸಿ.',
    customer: 'ಗ್ರಾಹಕ',
    total: 'ಒಟ್ಟು',
    tax: 'ಒಳಗೊಂಡ ತೆರಿಗೆ',
    discount: 'ರಿಯಾಯಿತಿ',
    price: 'ಗ್ರಾಹಕರ ಬೆಲೆ',
    each: 'ಪ್ರತಿ ಘಟಕಕ್ಕೆ',
    line: 'ಸಾಲಿನ ರೌಂಡಿಂಗ್',
    outlet: 'ಅಂಗಡಿಯ ರೌಂಡಿಂಗ್',
    card: 'ಕಾರ್ಡ್',
    money: 'ನಗದು',
  },
  ar: {
    recorded: 'تم تسجيل البيع',
    cancelled: 'أُلغيت عملية البيع.',
    waiting: 'قيد الانتظار',
    tender: {
      yes: 'تأكيد استلام النقد',
      no: 'ليس بعد',
      cancel: 'إلغاء',
      received: 'النقد المستلم',
      exact: 'المبلغ بالضبط',
      due: 'المبلغ المتبقي',
      change: 'الباقي للعميل',
    },
    notice: 'لن يؤدي الحفظ إلى خصم أي مبلغ من العميل.',
    cash: 'هل استلمت المبلغ نقدًا من {name}؟',
    credit: 'هل تسجل المبلغ بالكامل كدين على {name}؟',
    split: 'هل استلمت جميع الدفعات من {name}؟',
    verify: 'هل تحققت من دفعة {name} عبر {method}؟',
    revise: 'تغيّر الإجمالي. عدّل تقسيم المبلغ أو اختر طريقة دفع واحدة قبل التأكيد.',
    customer: 'العميل',
    total: 'الإجمالي',
    tax: 'الضريبة المشمولة',
    discount: 'الخصم',
    price: 'سعر العميل',
    each: 'للوحدة',
    line: 'تقريب البنود',
    outlet: 'تقريب المتجر',
    card: 'البطاقة',
    money: 'نقدًا',
  },
  fr: {
    recorded: 'Vente enregistrée',
    cancelled: 'Vente annulée.',
    waiting: 'En attente',
    tender: {
      yes: 'Confirmer la réception des espèces',
      no: 'Pas encore',
      cancel: 'Annuler',
      received: 'Espèces reçues',
      exact: 'Montant exact',
      due: 'Solde dû',
      change: 'À rendre',
    },
    notice: 'L’enregistrement ne débitera pas le client.',
    cash: 'Avez-vous reçu le paiement en espèces de {name} ?',
    credit: 'Inscrire le montant total au débit de {name} ?',
    split: 'Avez-vous reçu tous les paiements de {name} ?',
    verify: 'Avez-vous vérifié le paiement de {name} par {method} ?',
    revise:
      'Le total a changé. Modifiez la répartition ou choisissez un seul mode de paiement avant de confirmer.',
    customer: 'Client',
    total: 'Total',
    tax: 'dont taxes',
    discount: 'Remise',
    price: 'Tarif client',
    each: 'par unité',
    line: 'Arrondi des lignes',
    outlet: 'Arrondi du magasin',
    card: 'carte',
    money: 'Espèces',
  },
  es: {
    recorded: 'Venta registrada',
    cancelled: 'Venta cancelada.',
    waiting: 'En espera',
    tender: {
      yes: 'Confirmar efectivo recibido',
      no: 'Todavía no',
      cancel: 'Cancelar',
      received: 'Efectivo recibido',
      exact: 'Importe exacto',
      due: 'Saldo pendiente',
      change: 'Cambio',
    },
    notice: 'Guardar no hará ningún cargo al cliente.',
    cash: '¿Ha recibido el pago en efectivo de {name}?',
    credit: '¿Registrar el importe total como deuda de {name}?',
    split: '¿Ha recibido todos los pagos de {name}?',
    verify: '¿Ha verificado el pago de {name} con {method}?',
    revise:
      'El total ha cambiado. Ajuste el reparto o elija un solo método de pago antes de confirmar.',
    customer: 'Cliente',
    total: 'Total',
    tax: 'impuestos incluidos',
    discount: 'Descuento',
    price: 'Precio del cliente',
    each: 'por unidad',
    line: 'Redondeo de líneas',
    outlet: 'Redondeo de tienda',
    card: 'tarjeta',
    money: 'Efectivo',
  },
};

function commandLanguage(question) {
  // A catalog label in another script should not change an English command.
  if (typeof question !== 'string') return;
  if (/(?:செய்யவும்|பண்ணுங்க|\bcash ah)[.!?]*$/iu.test(question)) return 'ta';
  if (/(?:करो|करें|\bcash (?:mein|se|dena))[.!?।]*$/iu.test(question)) return 'hi';
}

function localizedReview(language, bill, summary) {
  if (!Object.hasOwn(copy, language)) return;
  const text = copy[language];
  const method = (key) => ({ Card: text.card, Cash: text.money, Upi: 'UPI' })[key] || key;
  const template = bill.split_draft
    ? text.revise + '\n' + text.customer + ': {name}'
    : bill.credit
      ? text.credit
      : bill.allocation
        ? text.split
        : bill.payment_method
          ? text.verify
          : text.cash;
  let prompt = template.replace(/\{(name|method)\}/g, (_, key) =>
    key === 'name' ? bill.customerName : method(bill.payment_method)
  );
  const amount = (value) => value.toFixed(summary.currencyDigits);
  if (bill.payment_method && !bill.split_draft && !bill.allocation && !bill.credit)
    prompt += ' ' + bill.currency + ' ' + amount(bill.total) + ' · ' + text.notice;
  const lines = [prompt];
  for (const line of bill.lines) {
    let row =
      line.qty +
      ' × ' +
      line.item_name +
      (line.unit ? ' (' + line.unit + ')' : '') +
      ' @ ' +
      amount(line.unit_price);
    if (line.price_rule) row += ' (' + text.price + ')';
    if (line.discount_amount)
      row += ' (' + text.discount + ' ' + amount(line.discount_amount) + ' ' + text.each + ')';
    else if (line.discount_percentage)
      row += ' (' + text.discount + ' ' + line.discount_percentage + '%)';
    lines.push(row);
  }
  if (bill.discountPercent) lines.push(text.discount + ': ' + bill.discountPercent + '%');
  if (summary.line_adjustment) lines.push(text.line + ': ' + amount(summary.line_adjustment));
  if (summary.rounding) lines.push(text.outlet + ': ' + amount(summary.rounding));
  lines.push(
    text.total +
      ' ' +
      bill.currency +
      ' ' +
      amount(bill.total) +
      ' · ' +
      text.tax +
      ' ' +
      amount(bill.tax)
  );
  if (bill.allocation)
    lines.push(
      Object.entries(bill.allocation)
        .map(([key, value]) => method(key) + ': ' + bill.currency + ' ' + amount(value))
        .join(' · ')
    );
  const cash = !bill.split_draft && !bill.credit && !bill.allocation && !bill.payment_method;
  return {
    ...(cash && { cash_labels: text.tender }),
    answer: lines.join('\n'),
    payment_question: prompt,
    review_language: language,
  };
}

function reviewCopy(summary) {
  const language = summary?.review_language;
  return Object.hasOwn(copy, language) ? copy[language] : undefined;
}

function recordedAnswer(payload, prompt, number) {
  const bill = payload.receipt_summary;
  const text = reviewCopy(bill);
  const answer = payload.answer || '';
  // Retain the priced lines verbatim. A confirmed receipt no longer needs
  // the question that introduced the review, including on legacy English bills.
  let body = answer;
  if (prompt && answer.startsWith(prompt + '\n')) {
    body = answer.slice(prompt.length + 1);
  } else if (
    /^(?:Have you (?:received|verified) |Record the full amount as owed by )/.test(answer)
  ) {
    const end = answer.indexOf('?\n');
    if (end >= 0) body = answer.slice(end + 2);
  }
  const customer = bill?.customer ? (text?.customer || 'Customer') + ': ' + bill.customer : '';
  return [customer, body, (text?.recorded || 'Sale recorded') + ' · ' + number]
    .filter(Boolean)
    .join('\n');
}

module.exports = { commandLanguage, localizedReview, reviewCopy, recordedAnswer };
