'use strict';

// Parse only a complete read request. Unrecognized words may be a name,
// outlet, product, payment filter or action, so do not discard them.
const calendar = new Map([
  ['आज की', 'today'],
  ['आज के', 'today'],
  ['आज का', 'today'],
  ['आज', 'today'],
  ['இன்று', 'today'],
  ['இன்றைய', 'today'],
  ['நேற்று', 'yesterday'],
  ['நேற்றைய', 'yesterday'],
  ['इस सप्ताह', 'week'],
  ['इस महीने', 'month'],
  ['இந்த வாரம்', 'week'],
  ['இந்த மாதம்', 'month'],
  ['पिछले महीने', 'last_month'],
  ['கடந்த மாதம்', 'last_month'],
]);

function teamReport(question) {
  if (typeof question !== 'string' || question.length > 240) return;
  const q = question
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/[?.!।]+$/gu, '')
    .replace(/\s+/gu, ' ');
  if (
    /^(?:can you |please )?compare (today|yesterday)(?:['’]s)? (?:sales|revenue)(?: figures)? (?:by|for|across) (?:each |every )?(?:employees?|staff members?|cashiers?)(?:\? (?:uh,? |um,? )?each (?:employee|staff member|cashier)['’]s performance \1)?$/u.test(
      q
    )
  )
    return {
      intent: 'employee_performance',
      period: q.includes('yesterday') ? 'yesterday' : 'today',
      locale: 'en',
    };
  const date = [...calendar.keys()].find((prefix) => q.startsWith(prefix + ' '));
  if (!date) return;
  const period = calendar.get(date);
  const locale = /[\u0900-\u097f]/u.test(date) ? 'hi' : 'ta';
  const words = q.slice(date.length + 1).replace(/^(?:कृपया|தயவுசெய்து) /u, '');
  if (
    /^(?:(?:रेवेन्यू|राजस्व|बिक्री) (?:द्वारा|के हिसाब से) (?:टॉप|शीर्ष) (?:एम्प्लॉयी|कर्मचारी) कौन है|(?:ரெவென்யூவால்|வருவாயில்|விற்பனையில்) (?:டாப்|முதலிடம் பிடித்த) (?:ஊழியர்|பணியாளர்) யார்)$/u.test(
      words
    )
  )
    return { intent: 'employee_ranking', period, locale };
  if (
    /^(?:(?:प्रत्येक|हर) (?:कर्मचारी|कैशियर) (?:द्वारा |की )?(?:बिक्री|राजस्व) (?:की तुलना करें|दिखाएं|बताओ)|ஒவ்வொரு (?:ஊழியரின்|பணியாளரின்) (?:விற்பனை|வருவாய்)(?: எண்களை|யை)? (?:ஒப்பிடுங்கள்|காட்டுங்கள்))$/u.test(
      words
    )
  )
    return { intent: 'employee_performance', period, locale };
  if (
    /^(?:(?:टीम|कर्मचारियों|स्टाफ) की (?:उपस्थिति|हाज़िरी|क्लॉक इन और क्लॉक आउट)(?: रिकॉर्ड्स| रिकॉर्ड)? (?:दिखाएं|दिखाएँ|बताओ)|(?:குழுவின்|ஊழியர்களின்) (?:வருகை|கிளாக் இன் மற்றும் கிளாக் அவுட்)(?: பதிவுகளை|ப் பதிவுகளை)? (?:எடுத்து காட்டு|காட்டுங்கள்))$/u.test(
      words
    )
  )
    return { intent: 'staff_attendance', period, locale };
}

function manualSteps(request, preference) {
  const locale = !preference || preference === 'auto' ? request.locale : preference;
  const attendance = request.intent === 'staff_attendance';
  const ranking = request.intent === 'employee_ranking';
  if (locale === 'hi') {
    if (attendance)
      return 'Labour / Payout में तारीख चुनें और Run दबाएँ।\nआने और जाने का समय Timecards CSV में देखें।';
    return (
      'Employee Reports में शाखा और तारीख चुनकर Apply दबाएँ।\n' +
      (ranking
        ? 'Sales by employee में सबसे अधिक Total Sales देखें।'
        : 'Sales by employee में हर कर्मचारी की Total Sales की तुलना करें।')
    );
  }
  if (locale === 'ta') {
    if (attendance)
      return 'Labour / Payout இல் தேதி தேர்ந்தெடுத்து Run அழுத்துங்கள்.\nவருகை மற்றும் வெளியேறும் நேரத்தை Timecards CSV இல் பார்க்கலாம்.';
    return (
      'Employee Reports இல் கிளை, தேதி தேர்ந்தெடுத்து Apply அழுத்துங்கள்.\n' +
      (ranking
        ? 'Sales by employee இல் அதிகபட்ச Total Sales பார்க்கவும்.'
        : 'Sales by employee இல் ஒவ்வொருவரின் Total Sales தொகையை ஒப்பிடுங்கள்.')
    );
  }
  if (attendance)
    return 'Open Labour / Payout, choose the dates and select Run.\nCheck Timecards CSV for clock-in and clock-out times.';
  return (
    'In Employee Reports, choose the branch and dates, then select Apply.\n' +
    (ranking
      ? 'Look for the highest Total Sales under Sales by employee.'
      : 'Compare Total Sales under Sales by employee.')
  );
}
module.exports = { teamReport, manualSteps };
