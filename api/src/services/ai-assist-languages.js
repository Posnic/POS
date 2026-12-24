'use strict';

const names = {
  auto: 'Automatic',
  en: 'English',
  ta: 'Tamil',
  hi: 'Hindi',
  te: 'Telugu',
  ml: 'Malayalam',
  kn: 'Kannada',
  ar: 'Arabic',
  fr: 'French',
  es: 'Spanish',
};
// Keep the actual POS menu names visible even when a till uses English labels.
const sales = {
  ta: [
    /எப்படி|எவ்வாறு/,
    /(?:விற்பனை|பில்).*(?:செய்|செய்வ|பதிவு|போடு|போட|உருவாக்)/,
    'Sales → New Sale திறக்கவும். பொருளின் பார்கோடை ஸ்கேன் செய்யவும் அல்லது பெயரைத் தேடி கூடையில் சேர்க்கவும். அளவையும் மொத்தத் தொகையையும் சரிபார்க்கவும். பணம் செலுத்தும் முறையைத் தேர்ந்தெடுக்கவும். ரொக்கமாக இருந்தால் Cash தேர்ந்தெடுத்து பெற்ற தொகையை உள்ளிடவும். விற்பனையை முடித்து தேவையெனில் ரசீதை அச்சிடவும்.',
  ],
  hi: [
    /कैसे|कैसी/,
    /(?:बिक्री|बिल).*(?:कर|बना|दर्ज)/,
    'Sales → New Sale खोलें। बारकोड स्कैन करें या नाम से सामान खोजकर कार्ट में जोड़ें। मात्रा और कुल रकम जाँचें। भुगतान का तरीका चुनें। नकद के लिए Cash चुनकर मिली हुई रकम दर्ज करें। बिक्री पूरी करें और ज़रूरत हो तो रसीद प्रिंट करें।',
  ],
  te: [
    /ఎలా/,
    /(?:అమ్మకం|విక్రయం|బిల్లు).*(?:చేయ|చెయ్|నమోదు)/,
    'Sales → New Sale తెరవండి. బార్‌కోడ్ స్కాన్ చేయండి లేదా వస్తువు పేరుతో వెతికి కార్ట్‌లో చేర్చండి. పరిమాణం, మొత్తం సరిచూడండి. చెల్లింపు పద్ధతిని ఎంచుకోండి. నగదు అయితే Cash ఎంచుకుని అందుకున్న మొత్తం నమోదు చేయండి. అమ్మకం పూర్తి చేసి అవసరమైతే రసీదు ప్రింట్ చేయండి.',
  ],
  ml: [
    /എങ്ങനെ/,
    /(?:വിൽപ്പന|വില്പന|ബിൽ).*(?:ചെയ്യ|രേഖപ്പെടുത്ത|തയ്യാറാക്ക)/,
    'Sales → New Sale തുറക്കുക. ബാർകോഡ് സ്കാൻ ചെയ്യുക അല്ലെങ്കിൽ പേര് തിരഞ്ഞ് സാധനം കാർട്ടിൽ ചേർക്കുക. എണ്ണവും ആകെ തുകയും പരിശോധിക്കുക. പണമടയ്ക്കുന്ന രീതി തിരഞ്ഞെടുക്കുക. പണമായി ലഭിച്ചാൽ Cash തിരഞ്ഞെടുത്ത് ലഭിച്ച തുക നൽകുക. വിൽപ്പന പൂർത്തിയാക്കി ആവശ്യമെങ്കിൽ രസീത് പ്രിന്റ് ചെയ്യുക.',
  ],
  kn: [
    /ಹೇಗೆ/,
    /(?:ಮಾರಾಟ|ಬಿಲ್).*(?:ಮಾಡ|ದಾಖಲಿ)/,
    'Sales → New Sale ತೆರೆಯಿರಿ. ಬಾರ್‌ಕೋಡ್ ಸ್ಕ್ಯಾನ್ ಮಾಡಿ ಅಥವಾ ಹೆಸರಿನಿಂದ ಹುಡುಕಿ ವಸ್ತುವನ್ನು ಕಾರ್ಟ್‌ಗೆ ಸೇರಿಸಿ. ಪ್ರಮಾಣ ಮತ್ತು ಒಟ್ಟು ಮೊತ್ತ ಪರಿಶೀಲಿಸಿ. ಪಾವತಿ ವಿಧಾನ ಆಯ್ಕೆಮಾಡಿ. ನಗದಾಗಿದ್ದರೆ Cash ಆಯ್ಕೆಮಾಡಿ ಪಡೆದ ಮೊತ್ತ ನಮೂದಿಸಿ. ಮಾರಾಟ ಪೂರ್ಣಗೊಳಿಸಿ ಅಗತ್ಯವಿದ್ದರೆ ರಸೀದಿ ಮುದ್ರಿಸಿ.',
  ],
  ar: [
    /كيف/,
    /أسجل (?:عملية )?بيع|أنشئ (?:عملية )?بيع|أصدر فاتورة/,
    'افتح Sales → New Sale. امسح الباركود أو ابحث عن الصنف بالاسم وأضفه إلى السلة. راجع الكمية والإجمالي واختر طريقة الدفع. للدفع النقدي اختر Cash وأدخل المبلغ المستلم. أكمل البيع واطبع الإيصال عند الحاجة.',
  ],
  fr: [
    /comment/i,
    /(?:faire|enregistrer|créer) une vente|^\s*comment\s+(?:est-ce que\s+)?(?:je (?:fais|crée)|j['’]enregistre) une vente\b/i,
    'Ouvrez Sales → New Sale. Scannez le code-barres ou cherchez l’article par son nom, puis ajoutez-le au panier. Vérifiez la quantité et le total. Choisissez le mode de paiement. Pour un règlement en espèces, sélectionnez Cash et saisissez le montant reçu. Validez la vente et imprimez le reçu si nécessaire.',
  ],
  es: [
    /c[oó]mo/i,
    /(?:hacer|registrar|crear) una venta|^\s*¿?c[oó]mo\s+(?:hago|registro|creo) una venta\b/i,
    'Abra Sales → New Sale. Escanee el código de barras o busque el artículo por nombre y añádalo al carrito. Revise la cantidad y el total. Elija el método de pago. Para efectivo, seleccione Cash e introduzca el importe recibido. Complete la venta e imprima el recibo si hace falta.',
  ],
};
const checkoutWords = {
  ta: /செய்|செய்வ|பதிவு|போடு|போட|உருவாக்/,
  hi: /कर|बना|दर्ज/,
  te: /చేయ|చెయ్|నమోదు|సృష్టించ/,
  ml: /ചെയ്യ|രേഖപ്പെടുത്ത|തയ്യാറാക്ക/,
  kn: /ಮಾಡ|ದಾಖಲಿ/,
};
// Desktop POS paths from the published Day-End Summary and Void a Saved Sale guides.
function salesRecordHelp(question, preference) {
  const text = question
    .normalize('NFC')
    .trim()
    .replace(/[?？।.!]+$/, '')
    .trim();
  if (!preference || preference === 'auto' || preference === 'hi') {
    if (/^(?:बिक्री|सेल)(?: की)? रिपोर्ट कैसे (?:बनाएं|बनाएँ|देखें|देखूँ|निकालें)$/.test(text))
      return 'बिक्री का सारांश देखने के लिए POS में Reports → Sales → Day-End खोलें। शाखा और तारीखें चुनें। रिपोर्ट में कुल बिक्री, छूट, टैक्स और भुगतान के तरीकों का हिसाब देखें। किसी एक बिल की जानकारी के लिए Sales History खोलें।';
    if (/^(?:बिक्री|बिल)(?: को)? (?:रद्द कैसे (?:करें|करूँ)|कैसे रद्द (?:करें|करूँ))$/.test(text))
      return 'अगर बिल अभी सेव नहीं हुआ है, तो New Sale में कार्ट खाली करें। पूरा सेव किया हुआ बिल रद्द करने के लिए POS में Sales History खोलें, बिल नंबर और रकम जाँचें, फिर Delete चुनें। Proceed से पहले पूरा बिल जाँचें। इसके लिए Sales Delete की अनुमति चाहिए और मैनेजर की मंज़ूरी लग सकती है। चालू रेस्टोरेंट ऑर्डर को KOT से रद्द करें।';
  }
  if (!preference || preference === 'auto' || preference === 'ta') {
    if (
      /^விற்பனை அறிக்கை(?:யை)? (?:எப்படி|எவ்வாறு) (?:உருவாக்குவது|பார்ப்பது|எடுப்பது)$/.test(text)
    )
      return 'விற்பனைச் சுருக்கத்தைப் பார்க்க POS-ல் Reports → Sales → Day-End திறக்கவும். கிளையையும் தேதி வரம்பையும் தேர்ந்தெடுக்கவும். மொத்த விற்பனை, தள்ளுபடி, வரி மற்றும் பணம் செலுத்திய முறைகளை அங்கே பார்க்கலாம். ஒரு குறிப்பிட்ட பில்லைப் பார்க்க Sales History திறக்கவும்.';
    if (
      /^(?:பில்லை|பில்|விற்பனையை) (?:(?:எப்படி|எவ்வாறு) ரத்து செய்வது|ரத்து (?:எப்படி|எவ்வாறு) செய்வது)$/.test(
        text
      )
    )
      return 'பில்லை இன்னும் சேமிக்கவில்லை என்றால் New Sale திரையில் கூடையை காலி செய்யுங்கள். சேமித்த பில்லை முழுமையாக ரத்து செய்ய POS-ல் Sales History திறந்து பில் எண்ணையும் தொகையையும் சரிபாருங்கள். Delete தேர்ந்தெடுத்து விவரங்களைச் சரிபார்த்த பிறகு Proceed அழுத்துங்கள். இதற்கு Sales Delete அனுமதி தேவை. மேலாளரின் ஒப்புதலும் தேவைப்படலாம். உணவகத்தில் திறந்துள்ள ஆர்டரை KOT திரையில் ரத்து செய்யுங்கள்.';
  }
}
function salesLanguage(question) {
  const text = question.normalize('NFC');
  const englishHow = /\bhow (?:do|can|to|should)\b/i.test(text);
  const englishAction =
    /\b(?:create|record|add|make|enter)\s+(?:(?:a|new|cash|retail)\s+)*(?:sales?|bill)\b/i.test(
      text
    );
  const englishNoun = /\b(?:sales?|bill)\b/i.test(text);
  const otherTask =
    /\b(?:reports?|history|returns?|refunds?|tax(?:es)?|settings?|discounts?|void|cancel|delete|edit|import|export)\b/i.test(
      text
    );
  // These words also occur between the sale noun and the verb in how-to questions.
  const otherTamilTask =
    /அறிக்கை|வரலாற்|வரலாறு|ரத்து|திருத்த|தள்ளுபடி|திரும்பப் பெற|திரும்ப பெற|பணத்தை திருப்ப|பணத்தைத் திருப்ப/;
  const otherHindiTask = /रिपोर्ट|इतिहास|रद्द|वापस|वापसी|रिफंड|छूट|संशोधन|बदल|मिटा|हटा/;
  if (otherTask || otherTamilTask.test(text) || otherHindiTask.test(text)) return undefined;
  return Object.keys(sales).find((code) => {
    const [how, action] = sales[code];
    if (how.test(text))
      return action.test(text) || englishAction || (englishNoun && checkoutWords[code]?.test(text));
    return englishHow && action.test(text);
  });
}
const salesTips = {
  en: 'Tip: You can ring up a sale on your paired Mobile POS app, too. In Cloud AI Assist, type “Sell 2 x Tea”, dictate it with voice enabled, or attach an order PDF to prepare a quotation for checkout.',
  ta: 'குறிப்பு: இணைக்கப்பட்ட Mobile POS செயலியிலும் விற்பனை செய்யலாம். Cloud AI Assist-ல் “Sell 2 x Tea” என்று தட்டச்சு செய்யுங்கள், குரல் வசதி இயக்கப்பட்டிருந்தால் சொல்லுங்கள், அல்லது ஆர்டர் PDF-ஐ இணைத்து விற்பனைக்கான விலைப்புள்ளியைத் தயாரியுங்கள்.',
  hi: 'सुझाव: जुड़े हुए Mobile POS ऐप से भी बिक्री कर सकते हैं। Cloud AI Assist में “Sell 2 x Tea” लिखें, वॉइस चालू हो तो बोलें, या ऑर्डर की PDF लगाकर चेकआउट के लिए कोटेशन तैयार करें।',
  te: 'చిట్కా: అనుసంధానించిన Mobile POS యాప్‌లోనూ అమ్మకం నమోదు చేయవచ్చు. Cloud AI Assistలో “Sell 2 x Tea” అని టైప్ చేయండి, వాయిస్ ఆన్‌లో ఉంటే చెప్పండి, లేదా ఆర్డర్ PDF జోడించి చెక్అవుట్ కోసం కొటేషన్ సిద్ధం చేయండి.',
  ml: 'സൂചന: ബന്ധിപ്പിച്ച Mobile POS ആപ്പിലും വിൽപ്പന നടത്താം. Cloud AI Assist-ൽ “Sell 2 x Tea” എന്ന് ടൈപ്പ് ചെയ്യുക, വോയ്സ് ഓണാണെങ്കിൽ പറയുക, അല്ലെങ്കിൽ ഓർഡർ PDF ചേർത്ത് ചെക്കൗട്ടിനുള്ള ക്വട്ടേഷൻ തയ്യാറാക്കുക.',
  kn: 'ಸಲಹೆ: ಜೋಡಿಸಿದ Mobile POS ಆ್ಯಪ್‌ನಲ್ಲೂ ಮಾರಾಟ ಮಾಡಬಹುದು. Cloud AI Assist ನಲ್ಲಿ “Sell 2 x Tea” ಎಂದು ಟೈಪ್ ಮಾಡಿ, ಧ್ವನಿ ಸಕ್ರಿಯವಾಗಿದ್ದರೆ ಹೇಳಿ, ಅಥವಾ ಆರ್ಡರ್ PDF ಸೇರಿಸಿ ಚೆಕ್ಔಟ್‌ಗೆ ಕೊಟೇಶನ್ ತಯಾರಿಸಿ.',
  ar: 'نصيحة: يمكنك تسجيل البيع أيضًا عبر تطبيق Mobile POS المقترن. في Cloud AI Assist اكتب «Sell 2 x Tea»، أو أملِ الطلب عند تفعيل الصوت، أو أرفق ملف PDF للطلب لإعداد عرض سعر قبل الدفع.',
  fr: 'Astuce : vous pouvez aussi encaisser avec l’application Mobile POS jumelée. Dans Cloud AI Assist, tapez « Sell 2 x Tea », dictez la demande si la voix est activée ou joignez un bon de commande en PDF pour préparer un devis avant l’encaissement.',
  es: 'Consejo: también puede cobrar con la aplicación Mobile POS vinculada. En Cloud AI Assist, escriba «Sell 2 x Tea», díctelo si la voz está activada o adjunte el pedido en PDF para preparar una cotización antes de cobrar.',
};
const kitchenExamples = {
  en: 'In Cloud AI Assist, type “Send 2 Cola to table B3” to review a kitchen ticket.',
  ta: 'Cloud AI Assist-ல் “Send 2 Cola to table B3” என்று தட்டச்சு செய்து KOT விவரங்களைச் சரிபார்க்கலாம்.',
  hi: 'Cloud AI Assist में “Send 2 Cola to table B3” लिखकर KOT की जानकारी जाँच सकते हैं।',
  te: 'Cloud AI Assistలో “Send 2 Cola to table B3” అని టైప్ చేసి KOT వివరాలను పరిశీలించవచ్చు.',
  ml: 'Cloud AI Assist-ൽ “Send 2 Cola to table B3” എന്ന് ടൈപ്പ് ചെയ്ത് KOT വിവരങ്ങൾ പരിശോധിക്കാം.',
  kn: 'Cloud AI Assist ನಲ್ಲಿ “Send 2 Cola to table B3” ಎಂದು ಟೈಪ್ ಮಾಡಿ KOT ವಿವರಗಳನ್ನು ಪರಿಶೀಲಿಸಬಹುದು.',
  ar: 'في Cloud AI Assist، اكتب «Send 2 Cola to table B3» لمراجعة تذكرة المطبخ.',
  fr: 'Dans Cloud AI Assist, saisissez « Send 2 Cola to table B3 » pour vérifier le bon de cuisine.',
  es: 'En Cloud AI Assist, escriba «Send 2 Cola to table B3» para revisar la comanda de cocina.',
};
const handsetLabels = require('./ai-assist-handset-labels.json');
const handsetSteps = {
  en: 'On {sell}, search for the item or scan its barcode and add it to the cart. Check the quantity and total, then tap {charge}. For a cash sale, tap {cash}. Enter the cash received or tap {exact}. Check the change. After collecting payment, tap {done} · {cashReceived}. Open {receipts} to find the saved sale.',
  ta: '{sell} திரையில் பொருளின் பெயரைத் தேடவும் அல்லது பார்கோடை ஸ்கேன் செய்து கூடையில் சேர்க்கவும். அளவையும் மொத்தத்தையும் சரிபார்த்து {charge} என்பதைத் தட்டவும். ரொக்க விற்பனைக்கு {cash} என்பதைத் தேர்ந்தெடுக்கவும். பெற்ற தொகையை உள்ளிடவும் அல்லது {exact} என்பதைத் தட்டவும். சில்லறையைச் சரிபார்க்கவும். பணத்தைப் பெற்ற பிறகு {done} · {cashReceived} என்பதைத் தட்டவும். சேமித்த விற்பனையை {receipts} பகுதியில் பார்க்கலாம்.',
  hi: '{sell} में सामान खोजें या बारकोड स्कैन करके कार्ट में जोड़ें। मात्रा और कुल रकम जाँचें और {charge} दबाएँ। नकद बिक्री के लिए {cash} चुनें। मिली हुई रकम दर्ज करें या {exact} दबाएँ। वापस देने वाली रकम जाँचें। भुगतान लेने के बाद {done} · {cashReceived} दबाएँ। सहेजी गई बिक्री {receipts} में देखें।',
  te: '{sell} తెరిచి వస్తువు పేరుతో వెతకండి లేదా బార్‌కోడ్ స్కాన్ చేసి కార్ట్‌లో చేర్చండి. పరిమాణం, మొత్తం చూసి {charge} నొక్కండి. నగదు విక్రయానికి {cash} ఎంచుకోండి. అందుకున్న మొత్తం నమోదు చేయండి లేదా {exact} నొక్కండి. తిరిగి ఇవ్వాల్సిన చిల్లర చూడండి. డబ్బు తీసుకున్నాక {done} · {cashReceived} నొక్కండి. సేవ్ చేసిన విక్రయాన్ని {receipts}లో చూడండి.',
  ml: '{sell} തുറന്ന് സാധനം തിരയുക അല്ലെങ്കിൽ ബാർകോഡ് സ്കാൻ ചെയ്ത് കാർട്ടിൽ ചേർക്കുക. എണ്ണവും ആകെ തുകയും പരിശോധിച്ച് {charge} അമർത്തുക. പണമായി ലഭിക്കുമ്പോൾ {cash} തിരഞ്ഞെടുക്കുക. കിട്ടിയ തുക നൽകുക അല്ലെങ്കിൽ {exact} അമർത്തുക. ബാക്കി നൽകേണ്ട തുക പരിശോധിക്കുക. പണം വാങ്ങിയ ശേഷം {done} · {cashReceived} അമർത്തുക. വിൽപ്പന {receipts} എന്ന ഭാഗത്ത് കാണാം.',
  kn: '{sell} ತೆರೆಯಿರಿ. ವಸ್ತುವನ್ನು ಹುಡುಕಿ ಅಥವಾ ಬಾರ್‌ಕೋಡ್ ಸ್ಕ್ಯಾನ್ ಮಾಡಿ ಕಾರ್ಟ್‌ಗೆ ಸೇರಿಸಿ. ಪ್ರಮಾಣ ಮತ್ತು ಒಟ್ಟು ಮೊತ್ತ ಪರಿಶೀಲಿಸಿ {charge} ಒತ್ತಿ. ನಗದು ಮಾರಾಟಕ್ಕೆ {cash} ಆಯ್ಕೆಮಾಡಿ. ಪಡೆದ ಮೊತ್ತ ನಮೂದಿಸಿ ಅಥವಾ {exact} ಒತ್ತಿ. ಹಿಂದಿರುಗಿಸಬೇಕಾದ ಚಿಲ್ಲರೆ ಪರಿಶೀಲಿಸಿ. ಹಣ ಪಡೆದ ನಂತರ {done} · {cashReceived} ಒತ್ತಿ. ಉಳಿಸಿದ ಮಾರಾಟವನ್ನು {receipts} ವಿಭಾಗದಲ್ಲಿ ನೋಡಿ.',
  ar: 'افتح {sell} وابحث عن الصنف أو امسح الباركود وأضفه إلى السلة. راجع الكمية والإجمالي واضغط على {charge}. للدفع نقدًا اختر {cash}. أدخل المبلغ المستلم أو اضغط على {exact} وراجع الباقي. بعد استلام الدفع اضغط على {done} · {cashReceived}. افتح {receipts} لمراجعة البيع.',
  fr: 'Dans {sell}, recherchez l’article ou scannez son code-barres et ajoutez-le au panier. Vérifiez la quantité et le total, puis appuyez sur {charge}. Pour un paiement en espèces, choisissez {cash}. Saisissez la somme reçue ou appuyez sur {exact}. Vérifiez la monnaie à rendre. Après encaissement, appuyez sur {done} · {cashReceived}. Retrouvez la vente dans {receipts}.',
  es: 'En {sell}, busque el artículo o escanee su código de barras y añádalo al carrito. Revise la cantidad y el total y pulse {charge}. Para un pago en efectivo, elija {cash}. Introduzca el importe recibido o pulse {exact}. Compruebe el cambio. Después de cobrar, pulse {done} · {cashReceived}. Consulte la venta en {receipts}.',
};
function handsetSaleAnswer(language, locale, sourceValues = {}) {
  const code = typeof locale === 'string' ? locale.toLowerCase().split(/[-_]/)[0] : 'en';
  const labels = Object.hasOwn(handsetLabels, code) ? handsetLabels[code] : handsetLabels.en;
  return (handsetSteps[language] || handsetSteps.en).replace(/\{(\w+)\}/g, (_, key) => {
    const custom = sourceValues[handsetLabels.en[key]];
    return typeof custom === 'string' && custom.trim() && !/\{\w+\}/.test(custom)
      ? custom
      : labels[key];
  });
}
function checkoutLanguage(req, prefs, detected) {
  if (prefs.response_language && prefs.response_language !== 'auto') return prefs.response_language;
  if (detected) return detected;
  const client = req.body?.client;
  const locale =
    client?.surface === 'mobile' && typeof client.locale === 'string'
      ? client.locale.toLowerCase().split(/[-_]/)[0]
      : '';
  return locale !== 'auto' && Object.hasOwn(names, locale) ? locale : 'en';
}
module.exports = {
  checkoutLanguage,
  names,
  salesLanguage,
  salesRecordHelp,
  handsetSaleAnswer,
  saleAnswer: (code) => sales[code]?.[2],
  saleTip: (code) => salesTips[code] || salesTips.en,
  kitchenTip: (code) => kitchenExamples[code] || kitchenExamples.en,
};
