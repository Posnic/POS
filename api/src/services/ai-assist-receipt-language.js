'use strict';

// Bind an operation to a complete, unqualified reference. Never strip unknown
// words here. They could identify an outlet, a product, a date or an exception.
const patterns = [];
const targets = [];
// A target may inform the planner. Only a complete operation below can
// authorize a deterministic lookup or preselect goods for review.
function hasTarget(text) {
  const normalized = text.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ');
  return targets.some(
    ({ reference, bounded }) => reference.test(normalized) && bounded.test(normalized)
  );
}
// Compose only trusted language fragments. Group each substitution so a
// synonym cannot escape its own slot or the full-request anchors.
function phrase(parts, ...slots) {
  return new RegExp(
    parts.reduce((body, part, i) => body + (i ? '(?:' + slots[i - 1].source + ')' : '') + part, ''),
    'u'
  );
}
function register(target, operations) {
  // Every alternative in a registered operation requires its @ reference.
  // Test that unbounded fragment first, with the same flags as the final
  // expression. Some languages attach suffixes to the reference, so the
  // planner's word-boundary check cannot be used to filter operations.
  const reference = new RegExp(target.source, 'u');
  const bounded = new RegExp('(?<![\\p{L}\\p{M}])' + target.source + '(?![\\p{L}\\p{M}])', 'u');
  targets.push({ reference, bounded });
  for (const [operation, phrase] of Object.entries(operations)) {
    const pattern = new RegExp(
      '^(?:' + phrase.source.replaceAll('@', '(?:' + target.source + ')') + ')$',
      'u'
    );
    patterns.push([operation, pattern, reference]);
  }
}

register(
  /(?:the )?(?:last|latest|most recent|newest) (?:completed (?:checkout|sale|transaction)|(?:checkout|sale|transaction) (?:completed|we completed))/,
  {
    view: /(?:(?:uh|um),? )?(?:(?:can|could|would) you )?(?:show(?: me)?|get(?: me)?|fetch|pull up|open|what was|which was) (?:the, (?:uh|um), )?@(?:[?.!] (?:yes,? )?|,? )with (?:every (?:line )?item|all (?:the )?(?:items|line items))(?: on it)?/,
  },
);
register(/(?:सबसे हालिया|आखिरी|पिछला) (?:पूरा|पूरा हुआ) चेकआउट/, {
  view: /@ (?:क्या था|दिखाओ|दिखाएं) (?:सभी|सारे) (?:आइटम्स|आइटम|सामान) के साथ/,
});
register(/(?:the )?(?:last|latest|most recent) (?:sales? )?(?:receipt|bill|invoice)/, {
  view: /(?:please )?(?:show(?: me)?|display|open|get) @,? (?:whether )?(?:printed or not|regardless of print status)(?:,? with (?:all )?(?:the )?(?:details|items))?/,
});
// An explicit correction purpose can precede or follow a lookup. Consume
// both clauses in full so a different target or an extra action cannot
// silently become a request to open the most recent receipt.
const editIntro =
  /(?:(?:hey|hi|hello)[, ]+)?(?:(?:just a (?:sec(?:ond)?|moment)|quick question)[,\u2014\u2013: -]+)?/;
const lineDetails =
  /(?:all )?(?:the |its )?(?:items|products|lines) and (?:units sold|quantities|totals|prices)/;
register(/(?:last|latest|most recent|newest) (?:sales? )?(?:bill|transaction|receipt|invoice)/, {
  view: phrase`(?:show(?: me)?|display|pull up|bring up|open|get) (?:the )?@ with ${lineDetails}(?:[,?.!\u2014\u2013-]+ *(?:just )?(?:(?:want|need) to|wanna) see (?:exactly )?what (?:went through|was sold)(?: the register)? (?:last|latest))?`,
});
register(/(?:सबसे (?:नया|नए|नवीन|हाल का)|आखिरी|अंतिम) (?:बिल|इनवॉइस)/, {
  refund:
    /@ में (?:जितने भी|सभी) (?:सामान|आइटम|उत्पाद) बिके (?:हैं|थे),? (?:उन )?सबका पूरा (?:रिफंड|रीफंड) तैयार (?:कर दो|करो|करें)/,
});
const openBill =
  /(?:(?:can|could|would) you |(?:let me|lemme) )?(?:please |just )?(?:open|grab|bring up|pull up|show me|get) (?:that |the )?@(?: for (?:me|us))?(?:,? (?:please|real quick))?/;
// Match whole-bill language against the full request. Keep unknown
// qualifiers intact so a partial return cannot select the entire bill.
register(/(?:the )?(?:last|latest|most recent) (?:sales? )?(?:bill|receipt|invoice|sale)/, {
  refund:
    /(?:(?:alright|okay|ok|yo|right),? )?(?:let['’]s )?(?:just )?(?:quickly )?(?:sort out|sort|prepare|process|start|(?:would you )?mind (?:processing|preparing)) (?:a|that|the) (?:full|complete) (?:refund|return) (?:for|of) (?:everything|all (?:the )?(?:goods|items|products)|every (?:item|product))(?: listed| shown)? (?:on|from) @(?:, (?:please|will (?:you|ya))| *[\u2014\u2013] *ready)?/,
});
// Reuse the same receipt reference for read, correction and whole-bill
// review. Any remaining item, exception, outlet or date blocks this shortcut.
const recentDocument =
  /(?:the )?(?:last|latest|newest|most recent) (?:sale|(?:sales? )?(?:transaction|receipt|bill|invoice))/;
const quick = /(?:real quick|quickly|right away)/;
const editSomething = /(?:tweak|correct|change|fix|edit) (?:something|an error|a mistake)/;
register(recentDocument, {
  view: phrase`(?:please )?(?:pull up|bring up|open|show(?: me)?|display|get) @ (?:${quick}(?: for (?:me|us))?|for (?:me|us) ${quick})`,
  editor: phrase`(?:(?:i |we )?(?:want|need) to )?${editSomething} (?:on|in) @(?:[.!?] +|, +| *[\u2014\u2013] *| so )(?:(?:can|could|would) you )?(?:please )?(?:open|bring up|pull up) it(?: up)?`,
});
register(/(?:सबसे हाल (?:के|की)|आखिरी|पिछले) (?:बिल|रसीद)/, {
  refund: /@ (?:में|का) (?:सारा सामान|सभी आइटम) वापस लेने के लिए तैयार (?:करो|करें|कर दो)/u,
});
register(/(?:அந்த )?(?:லேட்டஸ்ட்|கடைசி|கடைசியா ஆன) (?:சேல்ஸ்|விற்பனை|பில்|பில்லை)/, {
  view: /@ பற்றி (?:சொல்லுங்க|சொல்லித் தாருங்க|காட்டுங்க)/u,
  editor: /@ (?:தவறு|பிழை) திருத்த (?:ஓபன் பண்ண|திறக்க) முடியுமா/u,
  refund: /@ (?:முழுசா|முழுவதும்) ரிட்டர்ன் பண்ண (?:செட் பண்ண )?முடியுமா/u,
});
register(/(?:última venta|venta más reciente)/, {
  view: /(?:ver|mostrar|muéstrame|abrir) (?:la )?@/u,
});
register(/(?:última venda|venda mais recente)/, {
  view: /(?:ver|mostrar|mostre|abrir) (?:a )?@/u,
});
register(/(?:último|mais recente) (?:comprovante|recibo|cupom)/, {
  refund: /(?:bora|vamos) devolver tudo do @(?: (?:pra|para) (?:gente ver certinho|revisão))?/u,
});
register(/(?:último|más reciente) (?:recibo|ticket|comprobante)/, {
  refund:
    /¿?(?:devolvemos|devolver|devolvamos) (?:todo|todos los artículos) del @(?: para revisión)?/u,
});
register(/(?:venda mais (?:nova|recente)|última venda)/, {
  editor: /(?:me )?(?:abre|abra) a @(?: ali)?,? que tem um erro (?:pra|para) (?:ajustar|corrigir)/u,
});
const fixBill =
  /(?:(?:(?:i|we) (?:need to|want to|have to|gotta)|gotta) )?(?:fix|correct|sort out) (?:a |an |the |that )?(?:little |small )?(?:mistake|error|typo)(?: (?:on|in) it)?(?: real quick)?/;
// Treat a spoken playback clause as a request for receipt detail only.
// Keep the full date in the request for the report's calendar filter.
const processed =
  /(?: (?:that )?(?:(?:we|i) (?:processed|ran(?: through)?|rang up|recorded)|(?:just )?(?:went through|came in)))?/;
const playback =
  /(?:show (?:me|you|us) (?:exactly )?what (?:just )?(?:went through|sold|was sold)|(?:show (?:me|you|us)|with) (?:all )?(?:the )?(?:details|items))/;
register(/(?:last|latest|most recent|newest) (?:sales? )?(?:receipt|ticket|bill|invoice)/, {
  // A single day can modify the receipt or the detail clause. Never
  // resolve two competing dates by taking the first one.
  view: phrase`${openBill}${processed}(?: (?:from )?(?:today|yesterday)(?:[, \u2014\u2013-]+${playback})?|[, \u2014\u2013-]+${playback}(?: (?:today|yesterday))?)?`,
});
const joinPurpose = /(?:[.!?] +|, +| *[\u2014\u2013] *| so | to )/;
register(
  /(?:last|latest|previous|most recent|newest) (?:sales? )?(?:receipt|bill|invoice|ticket|checkout|transaction)|(?:last|latest|previous|most recent|newest) sale/,
  {
    editor: phrase`${editIntro}(?:${openBill}${joinPurpose}(?:(?:we|i) can )?${fixBill}|${fixBill}${joinPurpose}${openBill}|(?:edit|correct|amend|modify) (?:the )?@|${openBill} (?:for editing|to edit|in the editor))`,
  }
);

// Repeating the whole-bill scope never grants authority to skip review.
// A deadline applies to the requested action. Only a possessive day or
// explicit sale date in receipt-window may narrow the transaction search.
register(
  /(?:last|latest|most recent|newest) (?:sales? )?(?:receipt|bill|invoice|transaction|sale)/,
  {
    refund:
      /(?:just |please )?(?:refund|return) (?:the )?(?:entire|whole|full) @(?:[,\u2014\u2013 -]+(?:everything on it|all (?:items|lines|products)|every item))?(?:[,\u2014\u2013 -]+no (?:conditions|exceptions))?(?:[,\u2014\u2013 -]+(?:do (?:it|this)|process it) (?:today|now))?/,
  }
);
register(/(?:கடைசி|சமீபத்திய) (?:விற்பனை )?(?:ரசீதில்|பில்லில்)/, {
  refund:
    /@ (?:உள்ள|இருக்கும்) (?:அனைத்துப்|எல்லா|அனைத்து) பொருட்களுக்கும் முழு(?:த்)? (?:தொகையையும் திருப்பி(?:த்)? (?:தர|கொடுக்க) (?:ஏற்பாடு|தயார்)|திரும்ப(?:ப்)? பெறுதலை தயார்) (?:செய்யுங்க|செய்யுங்கள்|செய்யவும்|செய்)/,
});
register(
  /(?:the )?(?:last|latest|most recent|newest) (?:sales? )?(?:receipt|bill|invoice|transaction)/,
  {
    refund:
      /refund all (?:items|products) (?:from|on) @,? (?:no conditions[,\u2014\u2013 -]+)?(?:just )?(?:a )?full (?:return|refund) on every (?:transaction |sale )?line/,
  }
);
register(
  /(?:the )?(?:last|latest|most recent|newest) (?:sales? )?(?:receipt|bill|sale|invoice|transaction)/,
  {
    refund:
      /(?:please )?refund (?:the (?:entire|full) list of (?:items|products)|every (?:item|product)|all (?:items|products)) (?:from|on) @,? (?:all )?in full/,
  }
);
register(
  /(?:the )?(?:last|latest|most recent|newest) (?:sales? )?(?:receipt|bill|sale|invoice|transaction)/,
  {
    refund:
      /(?:i['’]ve got|i have) a return here[,\u2014\u2013 -]+(?:can|could) you (?:process|prepare) a full refund for (?:everything|all items) (?:from|on) @/,
  }
);
register(/(?:the )?(?:last|latest|most recent|newest) (?:sales? )?(?:receipt|bill|invoice|sale)/, {
  refund:
    /(?:(?:just|please) )?(?:give back|return|refund) the (?:full|entire) amount for (?:every (?:item|product)|all (?:the )?(?:items|products)) (?:on|from) @/,
});
register(
  /(?:the )?(?:very last|last|latest|previous|most recent|newest) (?:sales? slip|(?:sales? )?(?:receipt|bill|invoice|transaction|checkout|ticket)|sale)(?: (?:that )?(?:we (?:did|made|recorded|rang up|rang through|ran|processed)|(?:just )?(?:came (?:through|in)|went through|happened|was rung (?:up|through))))?/,
  {
    view: /(?:please )?(?:(?:show(?: me)?|let me see|(?:can|could|may) i see|present|display|get) (?:the )?(?:info(?:rmation)?|details) (?:from|of|for|on) @|(?:show(?: me)?|let me see|(?:can|could|may) i (?:see|get a look at|have a look at)|open|(?:(?:can|could|would) you )?(?:pull up|bring up|display|get)|would you mind (?:kindly )?(?:showing me|pulling up|bringing up|displaying)) @(?:,? (?:showing (?:all items|everything) (?:purchased|that was bought)|(?:show|give) me (?:all )?(?:the )?(?:items|details)(?: on it)?|(?:along )?with (?:(?:everything|all (?:the )?(?:bits|details|items)) on it|(?:all )?(?:(?:the|its) )?(?:item |sale )?(?:details|items)(?: (?:still )?on screen| shown| listed| displayed| on the (?:receipt|bill))?)|i (?:want|need) to see it))?)(?:,? please)?/,
    refund:
      /(?:(?:i|we) (?:want|need) to )?(?:please )?(?:refund|return) (?:all (?:the )?(?:items|goods|products)|everything|the whole (?:thing|lot|basket)|every (?:item|product)) (?:from|on) @(?: in full)?(?:,? (?:so )?(?:start|prepare) a full (?:return|refund) for (?:that|this) (?:sale|transaction))?|(?:please )?(?:(?:i|we) (?:need|want) to )?(?:(?:give back|refund|return) (?:the )?(?:full|entire) amount|(?:give|do|prepare|issue|start|initiate|process|run|arrange) (?:a )?(?:full|complete) (?:refund|return|reimbursement)) (?:for|of|on) (?:(?:everything|every (?:item|product)|all (?:the )?(?:items|goods|products|stuff)) (?:(?:listed|appearing|included|bought|purchased) )?(?:on|from) )?@(?:,? please|(?: *[\u2014\u2013-] *|, )(?:start|do|prepare) (?:that|it) now)?/,
  }
);
register(
  /(?:सबसे हाल (?:ही )?(?:का|की)|आखिरी|पिछली|पिछला|नवीनतम) (?:(?:सेल्स|बिक्री की) )?(?:रसीद|बिल|इनवॉइस)/,
  {
    editor: /@ (?:को )?(?:गलती|त्रुटि) (?:ठीक करने|सुधारने) के लिए (?:खोलो|खोल दो|खोलें)/,
  }
);
register(/(?:सबसे हाल में बने|सबसे हाल में बनाए गए|आखिरी बने) (?:बिल|इनवॉइस)/, {
  editor: /@ को (?:गलती|त्रुटि) सुधारने के लिए (?:खोलो|खोलें)/,
});
register(/(?:पिछली|आखिरी|सबसे हाल की) बिक्री/, {
  refund: /@ के (?:पूरे|संपूर्ण) (?:बिल|इनवॉइस) के लिए (?:रीफंड|रिफंड|रिफ़ंड) तैयार (?:करो|करें)/,
});
register(
  /(?:(?:सबसे )?हाल (?:ही )?(?:के|की)|पिछली|आखिरी) बिक्री (?:का|के) (?:पूरा )?(?:विवरण|ब्योरा) सहित (?:रसीद|बिल)/,
  {
    view: /@ (?:दिखाओ|दिखाएं|दिखाएँ)/,
  }
);
register(
  /(?:(?:सबसे )?हाल (?:ही )?(?:के|की|का)|(?:सबसे )?नवीनतम|सबसे (?:हालिया|नया|नई|नए|नयी)|(?:सबसे )?ताज़?ा|पिछली|अंतिम|(?:सबसे )?आखिरी) (?:(?:बिक्री|सेल) (?:(?:की|के|का) )?)?(?:रसीद|बिल)/,
  {
    view: /@(?: (?:के|का) (?:पूरा )?(?:विवरण|ब्योरा))? (?:दिखाओ|दिखाएं|दिखाएँ)(?:,? (?:उसके )?(?:सारे |सभी |सारी )?(?:विवरण|ब्योरे|डिटेल्स|जानकारी) के साथ)?/,
    editor:
      /(?:@ को (?:गलती )?(?:सुधारने|ठीक करने) के लिए|(?:गलती )?(?:सुधारने|सुधार करने|ठीक करने) (?:के लिए|हेतु) @(?: को)?) (?:खोलो|खोलें)/,
    refund:
      /(?:(?:अभी (?:तक )?के )?@ (?:का|पर) (?:पूरा|पूर्ण) (?:रीफंड|रिफंड|रिफ़ंड) तैयार (?:करो|करें)|(?:अभी (?:तक )?के |थोड़ी देर पहले (?:दिए गए|बने) )?@ (?:(?:पर|में)(?: लगे| मौजूद| दर्ज| शामिल)?|के|की) (?:सभी|सारे|सब|सारी) (?:आइटम(?:्स)?|उत्पादों|वस्तुओं|सामान(?:ों)?|चीज़?ों) (?:के लिए|का) (?:पूरा|पूर्ण) (?:रिफंड|रीफंड|रिफ़ंड|धनवापसी) (?:(?:की व्यवस्था|की कार्रवाई|तैयार) )?(?:करो|करें|कर दो)(?:,? अभी)?)/,
  }
);
register(
  /(?:haal (?:hi )?(?:ke|mein)|abhi) (?:bech diya gaya|becha gaya|bana|banaya gaya) (?:receipt|bill|invoice)/,
  {
    view: /(?:mujhe )?@ (?:dikhao|dikha do)(?:,? (?:saare |sabhi )?details ke saath)?/,
  }
);
register(
  /(?:jo )?abhi(?: abhi)? (?:ki hui|hui|ki) sales?(?: hai)? (?:uska|uski|ka|ki) (?:bill|receipt|invoice)/,
  {
    editor: /@ (?:ko )?(?:sahi|theek|thik|correct|edit) karne ke liye (?:kholo|khol do)/,
  }
);
register(/(?:सबसे )?(?:आखिरी|अंतिम|नवीनतम) (?:बिक्री (?:का|की) )?(?:बिल|रसीद)/, {
  editor: /@ (?:खोलो|खोलें),? (?:कोई |एक )?गलती (?:ठीक करनी|सुधारनी) है/,
});
register(/(?:abhi ka )?(?:akhri|aakhri|last|latest) (?:bill|invoice|receipt)/, {
  refund:
    /(?:sab|sabhi|saare|sare) (?:items|products) ke liye (?:pura|poora|full) refund (?:taiyaar|tayyar|taiyar) (?:karo|kar do) @ ka/,
});
register(/(?:अभी के |सबसे )?(?:आखिरी|अंतिम|पिछले) (?:बिल|रसीद)/, {
  refund: /@ में (?:सारे |सभी )?(?:सामान|आइटम) की (?:पूरी|पूर्ण) वापसी के लिए तैयार (?:करो|करें)/,
});
register(/(?:अभी के |सबसे )?(?:आखिरी|अंतिम|पिछले) (?:बिल|रसीद)/, {
  refund: /@ की (?:पूरी|पूर्ण) वापसी तैयार (?:करो|करें),? (?:सभी|सारे) (?:सामान|आइटम) के लिए/,
});
register(/(?:akhri|aakhri|last|latest|pichla) (?:bill|invoice|receipt)/, {
  refund:
    /(?:sabhi|saari|saare|sare) (?:cheezein|items|samaan|products) @ se (?:wapas|vaapas) le lo aur (?:poora|pura|full) refund (?:tayyar|taiyar) (?:karo|kar do)/,
});
register(/(?:abhi ka )?(?:akhri|aakhri|last|latest|pichla) (?:bill|invoice|receipt)/, {
  refund:
    /@ (?:ka|ke) (?:poora|pura|full) (?:wapas|vaapas|refund) (?:karne ka )?process (?:shuru|start) (?:karo|kar do)/,
});
register(/(?:सबसे नया|सबसे हाल (?:ही )?(?:के|की)|पिछला|आखिरी|अंतिम) (?:बिल|इनवॉइस|रसीद)/, {
  refund:
    /@ (?:का|की) पूरा (?:रिफंड|रीफंड|रिफ़ंड) तैयार (?:करो|करें|कर दीजिए),? (?:सभी|सारे) (?:आइटम्स|आइटम|उत्पादों|सामान) के लिए/,
});
register(/(?:सबसे नया|पिछला|आखिरी|अंतिम) (?:बिल|इनवॉइस)/, {
  refund: /@ पूरा (?:वापस|रिटर्न) करने के लिए तैयार (?:करो|करें|कर दीजिए)/,
});
register(
  /abhi(?: abhi)? jo (?:bech|bikri|sale) hui (?:thi|hai),? (?:us|uss) (?:receipt|bill|invoice)/,
  {
    editor: /@ (?:ko )?(?:edit|correct|theek) karne ke liye (?:kholo|khol do)/,
  }
);
register(/abhi(?: abhi)? (?:ki hui|ki gayi|hui) (?:poori |puri )?(?:sale|bech|bikri)/, {
  refund: /@ ka (?:poora|pura|full) refund (?:tayar|taiyar|taiyaar|tayyar|ready) (?:karo|kar do)/,
});
register(
  /(?:abhi (?:ka|ke|ki) )?(?:sabse )?(?:fresh|latest|last|recent|pichle|pichhle|naya|nayi|naye) (?:sales? (?:ka |ki )?)?(?:receipt|bill|invoice)/,
  {
    editor: /@ (?:ko )?(?:sahi|theek|thik|correct) karne ke liye (?:kholo|khol do)/,
    view: /(?:mujhe )?@ (?:dikhao|dikha do),?(?: (?:uske )?(?:(?:saare|sare|sabhi) )?details ke saath)?/,
    refund:
      /(?:@ (?:pe|par) (?:pure|poore) (?:transaction|bill) ka (?:full|pura|poora) refund (?:bana do|taiyar karo|tayyar karo)|@ (?:ka|ke) (?:poore|pure|saare|sabhi) (?:contents|items|products) ka (?:full|poora|pura) refund (?:tayar|taiyar|taiyaar|tayyar|ready) (?:karo|kar do)|@ (?:mein|me|pe|par) (?:diye gaye |likhe hue )?(?:sabhi|saare|sare|sab) (?:items|products|saa?maa?n) (?:ka|ke) (?:poora|pura|full) (?:paise wapas|refund) (?:karne ki (?:taiyari|taiyaari|tayari) karo|karo|kar do)|@ (?:ke|wale) (?:sabhi|saare|sare|sab) (?:items|products|saa?maa?n|cheezon|chizon) ka (?:poora|pura|full) (?:(?:refund|paise wapas|paisa wapas) (?:karo|kar do|(?:karne ke liye )?(?:taiyaar|tayyar|taiyar|tayar) karo)|(?:refund|wapas) karne ka process shuru karo)(?: jaldi se)?|(?:sabhi|saare|sare) (?:items|cheezein|products) @ ki (?:full|puri) wapas karne ke liye (?:taiyaar|tayyar|taiyar) karo)/,
  }
);
register(
  /(?:கடைசியா(?:க)? (?:பதிவான|பதிவு (?:செஞ்ச|செய்த))|கடைசி|முந்தைய) (?:பில்லின்|ரசீதின்|ரசீத்தின்)/,
  {
    view: /@ (?:முழு )?விவரங்களை (?:காட்டு|காட்டுங்க|காண்பி|காட்டுங்கள்)/,
  }
);
register(
  /(?:கடைசியா(?:க)? (?:பதிவான|பதிவு (?:செஞ்ச|செய்த))|கடைசி|முந்தைய) (?:(?:சேல்ஸ்|விற்பனை) )?(?:ரசீத்ல|ரசீதில்|ரசீத்தில்|பில்லில்)/,
  {
    view: /@ (?:என்னென்ன |என்ன )?(?:விவரம்|விவரங்கள்) (?:இருக்குன்னு|இருக்கிறது என்று) (?:காட்டு|காட்டுங்க|காண்பி)/,
  }
);
register(
  /(?:abhi (?:abhi )?jo (?:sale|billing) hui (?:hai|thi) (?:uske|uska|uski)|(?:last|latest|pichli) sale (?:ke|ka)) (?:receipt|bill|invoice)/,
  {
    editor:
      /@ (?:(?:ko )?(?:edit|correct|theek) karne ke liye (?:kholo|khol do)|(?:kholo|khol do),? (?:galti|galati) (?:sudharne|theek karne) ke liye)/,
  }
);
register(/(?:latest|last|pichle|pichhle) (?:sales? )?(?:receipt|bill|invoice)/, {
  refund:
    /@ (?:pe|par|mein) (?:hone wali |likhi hui )?(?:saari|sari|sabhi|saare|sare) (?:cheezein|chizein|items|products) (?:full|poora|pura) refund ke liye (?:taiyaar|taiyar|tayyar) (?:karo|kar do)/,
});
register(/la (?:última (?:venta|factura|transacción)|(?:venta|factura|transacción) más reciente)/, {
  refund:
    /(?:prepara|prepare|procesa|procese|realiza|realice|efectúa|efectúe|haz|haga|(?:haz|haga) el favor de (?:preparar|procesar|realizar)) (?:(?:una|la) devolución (?:completa|total|íntegra)|(?:un|el) reembolso (?:completo|total|íntegro)) de (?:todo lo comprado en|todos los (?:artículos|productos) de) @(?:,? (?:ya|ahora|por favor))?/,
});
const tamilCorrection =
  /(?:தவறு|தப்பு|பிழை|தவறை|பிழையை)(?:ச்)? சரி (?:செய்ய|பண்ண) திறந்து (?:வைக்கவும்|வைங்க|வையுங்கள்)|திறந்து,? (?:தவறை|பிழையை)(?:ச்)? சரி செய்ய (?:வசதி செய்|வசதி செய்யவும்|ஏற்பாடு செய்யவும்)|திறந்து,? (?:தவறு|தப்பு|பிழை) (?:இருந்தா|இருந்தால்) சரி (?:பண்ணலாம்|செய்யலாம்|பண்ணு)/;
const tamilBasket =
  /(?:(?:உள்ள|இருக்குற|இருக்கிற|இருக்க|குறிப்பிட்டுள்ள) )?(?:அனைத்து(?:ப்)?|எல்லா(?:ப்)?) (?:பொருட்களுக்கும்|பொருளையும்|பொருட்களையும்|பொருளுக்கும்|ஐட்டங்களுக்கும்|ஐட்டம்களுக்கும்)/;
const tamilRepayment =
  /முழு திரும்ப (?:கொடுக்க|தர) (?:தயாராக்குங்க|தயாராக்கவும்|தயார் (?:செய்|செய்யவும்|செய்யுங்க|பண்ணுங்க|பண்ணு))|(?:முழுசா|முழுமையா(?:க)?) (?:திரும்பத் தர|திருப்பித் தர|திருப்பிக் கொடுக்க|திரும்ப கொடுக்க) தயார் (?:செய்யுங்க|செய்யவும்|பண்ணுங்க|செய்)|(?:(?:முழுசா|முழுமையா(?:க)?) (?:ரீஃபண்ட்|ரிஃபண்ட்) (?:பண்ணதுக்கு|பண்ண|செய்ய) தயார் (?:பண்ணு|பண்ணுங்க|செய்|செய்யவும்)|முழு (?:திரும்ப (?:தொகை|பணம்) (?:தர|கொடுக்க)|திரும்ப (?:கொடுப்பதை|தருவதை)|திரும்ப செலுத்துதலை|திருப்பிச் செலுத்தலை|ரீஃபண்ட்) தயார் (?:செய்|செய்யுங்க|செய்யவும்|பண்ணு|பண்ணுங்க|செஞ்சி வை|(?:செஞ்சு|செய்து) (?:வைக்கவும்|வைங்க))|முழு (?:தொகையையும்|தொகையும்) திரும்ப (?:(?:கொடுக்க|தர) தயார் (?:செய்|செய்யவும்)|வழங்குங்கள்|வழங்கவும்)|முழு(?:த்)? (?:தொகையையும்|தொகையும்) திருப்பி(?:த்|ச்|க்)? (?:தரவும்|கொடுக்கவும்|தாருங்கள்|(?:தர|கொடுக்க|செலுத்த) (?:ஏற்பாடு|தயார்) (?:செய்யவும்|செய்|பண்ணுங்க)))/;
register(
  /(?:கடைசி|முந்தைய|சமீபத்திய) (?:(?:விற்பனை|சேல்ஸ்) )?(?:ரசீதில்|ரசீத்தில்|ரசீட்டில்|ரசீத்ல|ரசீத்துல்|ரசீத்துல|பில்லில்|பில்லுக்கு)/,
  {
    refund: phrase`@ ${tamilBasket} (?:(?:திருப்பி|திரும்ப) (?:கொடுக்க|தர) (?:ஒரு )?)?${tamilRepayment}`,
  }
);
register(/(?:கடைசி|முந்தைய|கடைசியா(?:க)? (?:பதிவான|பதிவு (?:செஞ்ச|செய்த))|சமீபத்திய) பில்/, {
  editor: phrase`@லை ${tamilCorrection}`,
  view: /@லை (?:(?:விவரம்|விவரங்களுடன்) )?(?:உடனே )?(?:காட்டு|காட்டுங்கள்|காட்டுங்க|காண்பி|காண்பிக்கவும்)/,
  refund:
    /@லுக்கு (?:முழு (?:தொகையையும்|தொகையும்) ரீஃபண்ட் செய்ய|(?:முழுசா|முழுமையாக) ரீஃபண்ட் (?:கொடுக்க|செய்ய|தர)) தயார் (?:செய்|செய்யவும்|பண்ணு|பண்ணுங்க)/,
});
register(
  /(?:கடைசில (?:எடுத்த|ஆன|நடந்த|பதிவான)|கடைசியா(?:க)? (?:எடுத்த|பதிவான|நடந்த|பதிவு (?:செஞ்ச|செய்த)|ரெக்கார்ட் (?:ஆன|பண்ணின|செய்த))|கடைசி|முந்தைய|சமீபத்திய(?: அடிப்படையிலான)?) (?:(?:சேல்ஸ்|விற்பனை|விற்பனையோட|விற்பனையின்) )?(?:பில்|பில்லை|ரசீது|ரசீதை(?:த்)?|ரசீட்டை|ரசீத்டை|ரசீத்தை|ரசீத்)/,
  {
    editor: phrase`@ (?:${tamilCorrection}|(?:திருத்த|மாற்ற) (?:முடியும்படி )?திறந்து (?:வைக்கவும்|வைங்க))`,
    view: /@ (?:(?:எப்படி இருக்கு,? )?(?:அதோட )?(?:விவரம்|விவரமா(?:க)?|விவரங்கள்|விவரங்களை|விவரங்களுடன்|விவரங்களோடு) )?(?:காட்டு|காட்டுங்கள்|காட்டுங்க|காண்பி)(?:,? (?:அதுல (?:(?:இருக்க|இருக்கிற|இருக்குற) )?எல்லா விவரமும் (?:இருக்கணும்|சொல்லு|சேர்த்து)|(?:அதோட )?விவரங்களும் சேர்த்து))?/,
  }
);
register(
  /(?:el último (?:comprobante(?: de venta)?|recibo(?: de venta)?|ticket de venta)|el (?:recibo|comprobante|ticket)(?: de venta)? más (?:reciente|actual))/,
  {
    view: /(?:muéstrame|muestra|abre|ver|preséntame|¿?(?:puedes|podrías|puede|podría) (?:mostrarme|enseñarme)) @(?: (?:(?:junto )?con|incluyendo) (?:(?:todos )?(?:sus |los )?(?:detalles|datos)(?: completos)?|toda la información(?: detallada)?))?/,
    editor:
      /(?:(?:por favor|con su (?:amable )?permiso),? )?(?:(?:le )?(?:ruego|pido) que )?(?:¿?(?:podría |puede )?(?:abre|abra|abrir|abro)) @ (?:para|con el fin de) (?:(?:subsanar|corregir|arreglar|rectificar) (?:un|el) error(?: que (?:noté|vi|encontré|cometí))?|(?:hacer|realizar) una corrección)(?:,? ¿?está bien)?/,
  }
);
const spanishSlip =
  /(?:último (?:recibo|comprobante|ticket)(?: de venta)?(?: emitido| registrado)?|(?:recibo|comprobante|ticket)(?: de venta)? más reciente)/;
register(spanishSlip, {
  editor:
    /¿?(?:(?:me )?abres|(?:puedes|podrías) abrir(?:me)?|abre) el @ para (?:arreglar|corregir|subsanar) (?:un|el) (?:error|fallo)/,
});
// Bind the entire refund instruction and its item scope independently
// of the article and noun used for the sales document.
register(spanishSlip, {
  refund:
    /(?:voy|vamos) a (?:devolverle|reembolsarle) todo al cliente del @,? ¿?(?:preparamos|procesamos) la devolución (?:completa|total)/,
});
const spanishRefundRequest =
  /(?:(?:oye|mira),? )?¿?(?:(?:puedes|podrías|puede|podría) (?:preparar|procesar|realizar)|prepara|prepare|procesa|procese|realiza|realice|efectúa|efectúe|haz(?:me)?|haga|(?:haz|haga) el favor de (?:preparar|procesar|realizar)) (?:(?:una|la) devolución (?:completa|total|íntegra)|(?:un|el) reembolso (?:completo|total|íntegro))/;
register(/último (?:ticket|recibo|comprobante)(?: de venta)?/, {
  refund: phrase`(?:voy a devolverle todo al cliente,? )?${spanishRefundRequest} del @`,
});
const spanishRepayment = phrase`(?:${spanishRefundRequest} de|(?:procede a |proceda a )?reembolsar (?:por completo|íntegramente)|reembolsa (?:por completo|íntegramente))`;
const spanishLines =
  /todos los (?:artículos|productos)(?: (?:adquiridos|indicados|incluidos|registrados|que aparecen|que figuran))?/;
const spanishSale =
  /(?:última (?:factura(?: de venta)?|venta|transacción)|(?:factura(?: de venta)?|venta|transacción) más reciente)/;
for (const [document, source, article, possessive] of [
  [spanishSlip, /del|en el|según el/, /el/, /del/],
  [spanishSale, /de la|en la|según la/, /la/, /de la/],
]) {
  register(document, {
    refund: phrase`(?:devuelve|devolvé|devuelva|reembolsa|reembolsá|reembolse) (?:todo(?: lo)?|${spanishLines}) ${possessive} @(?:,? (?:nomás|por favor))?`,
  });
  register(document, {
    refund: phrase`${spanishRefundRequest} ${possessive} @,? de ${spanishLines}`,
  });
  register(document, {
    refund: phrase`${spanishRepayment} (?:${spanishLines} ${source}|todo lo que (?:lleva|incluye|contiene) ${article}) @`,
  });
}
register(/dernière (?:facture(?: de vente)?|vente)/, {
  refund:
    /(?:(?:tu (?:peux|pourrais)|vous (?:pouvez|pourriez)) )?(?:organiser|préparer|effectuer|prépare|fais) (?:un|le) remboursement (?:total|complet|intégral) (?:sur|pour|de) (?:tous les (?:articles|produits) (?:de la|(?:(?:figurant|indiqués|listés) )?sur la)|tout ce qui (?:était|est|figure|figurait) sur la) @/,
});
register(/(?:le dernier (?:article|produit|truc) vendu|la dernière vente)/, {
  view: /@,? (?:t['’]as|tu as|avez-vous|as-tu) le (?:reçu|ticket(?: de caisse)?) (?:avec (?:tous )?les détails|détaillé)/,
});
const frenchSlip =
  /(?:(?:(?:tout )?dernier|plus récent) (?:ticket(?: de caisse| d['’]achat)?|reçu(?: de (?:vente|caisse)| des ventes)?)(?: enregistré| émis)?|(?:ticket(?: de caisse)?|reçu(?: de (?:vente|caisse)| des ventes)?) le plus récent)/;
register(frenchSlip, {
  refund:
    /(?:(?:procède|procédez) à un remboursement (?:intégral|total|complet) de|(?:rembourse|remboursez)(?:-moi)? (?:intégralement|entièrement|complètement)) tous les (?:articles|produits) (?:figurant |indiqués )?sur le @(?:,? s['’]il (?:te|vous) plaît)?/,
});
register(frenchSlip, {
  editor:
    /(?:veuillez ouvrir|ouvre|ouvrez|(?:pouvez|pourriez)-vous(?:,? s'il vous plaît,?)? ouvrir) le @ (?:(?:afin que je puisse|pour|pour que je puisse) (?:corriger|rectifier)|(?:pour|afin) que je (?:corrige|rectifie)) (?:une |l')erreur/,
  view: /(?:(?:désolé[e]? de (?:te|vous) déranger[, ]+)?(?:(?:pourrais-tu|pourriez-vous|peux-tu|pouvez-vous) (?:afficher|montrer|présenter|ouvrir)|affiche|montre|présente|ouvrez|ouvre)) le @(?: (?:avec|accompagné de) (?:(?:tous )?(?:les|ses) détails|toutes les informations|l'ensemble (?:des|de ses) (?:informations|détails)))?/,
  refund:
    /(?:(?:fais|faites|prépare|effectue|préparez|effectuez|organise|organisez|(?:veuillez )?(?:organiser|préparer|effectuer)|tu (?:peux|pourrais) (?:organiser|préparer|effectuer)|(?:pourriez|pouvez)-vous(?:,? s['’]il vous plaît,?)? (?:organiser|préparer|effectuer)) (?:un |le )?|(?:procède|procédez) au )remboursement (?:complet|intégral|total) (?:du|(?:pour|de) (?:tous les|l['’]ensemble des) (?:articles|produits) (?:du|(?:(?:figurant|indiqués|listés|présents) )?sur le)|pour tout ce qui (?:est |était |a été acheté |a été vendu )?sur le) @/,
});
const germanReceipt =
  /(?:jüngsten|letzten|neuesten|aktuellsten|zuletzt (?:ausgestellten|erfassten|registrierten)) (?:kassenzettel|kassenbon|kassenbeleg|beleg|verkauf|verkaufsbeleg|verkaufsbon(?:schein)?|bon|zettel)/;
register(germanReceipt, {
  refund:
    /(?:na klar,? )?(?:mach|mache|erstelle|starte) (?:mal )?(?:bitte )?eine (?:komplette|vollständige|volle) (?:rückerstattung|erstattung) für (?:alle artikel|alle produkte) (?:vom|auf dem) @/,
  editor:
    /(?:(?:mach|mache) (?:bitte )?den @ (?:nochmal |noch mal |wieder )?auf|(?:öffne|öffnen sie) (?:bitte )?den @),? (?:da|dort) (?:war|ist) ein (?:fehler|irrtum)(?: drin)?/,
});
register(
  /(?:allerneuesten|neuesten|letzten|aktuellsten) (?:kassenzettel|kassenbon|beleg|verkaufsbeleg)/,
  {
    view: /(?:na klar,? )?(?:zeig|zeige|zeigen sie) (?:mir )?(?:doch )?(?:einfach )?(?:mal )?den @[, \u2014\u2013-]+mit (?:jeder (?:einzelnen )?position|allen (?:artikeln|positionen))(?: drauf)?/,
  }
);
const germanInvoice =
  /(?:letzte|neueste|aktuellste|zuletzt ausgestellte) (?:verkaufsrechnung|verkaufsquittung)/;
// Relative clauses put recency after the receipt. Printing is a
// separate event and cannot be used as a synonym for issuing a sale.
const issuedLast = /zuletzt (?:ausgestellt|erfasst|registriert) wurde/;
const withDetails = /mit (?:allen |sämtlichen )?(?:details|einzelheiten|angaben)/;
for (const [document, relative] of [
  [/den (?:kassenzettel|kassenbon|kassenbeleg|beleg|verkaufsbeleg|bon)/, /der/],
  [/die (?:verkaufsrechnung|verkaufsquittung)/, /die/],
]) {
  const issued = phrase`${relative} ${issuedLast}`;
  const target = phrase`${document}(?:,? ${issued}(?:,? ${withDetails})?| ${withDetails},? ${issued})`;
  register(target, { view: /(?:bitte )?(?:zeig|zeige|zeigen sie) (?:mir )?(?:bitte )?@/ });
}
// Cancellation alone is ambiguous. Require an explicit repayment for every line.
register(germanReceipt, {
  refund:
    /(?:bitte )?(?:storniere|stornieren sie) den (?:kompletten|gesamten) @ mit (?:rückerstattung|erstattung) für (?:alle|sämtliche) (?:artikel|positionen)/,
});
register(new RegExp('den ' + germanReceipt.source), {
  editor:
    /(?:mach|mache) @ zum (?:ändern|bearbeiten|korrigieren) auf(?:, da war ein (?:fehler|irrtum))?/,
  view: /(?:kannst|könntest) du mir (?:bitte )?(?:noch )?(?:schnell )?@(?: mit (?:allen )?(?:details|einzelheiten|angaben))? zeigen/,
});
for (const [article, noun] of [
  ['den', germanReceipt],
  ['die', germanInvoice],
]) {
  register(new RegExp(article + ' ' + noun.source), {
    view: /(?:schau|sieh) dir (?:mal )?@ (?:mit (?:allen|sämtlichen) (?:details|angaben|einzelheiten) )?an/,
  });
  register(new RegExp(article + ' ' + noun.source), {
    editor:
      /(?:könntest|kannst|würdest) du (?:mir )?(?:bitte )?(?:mal )?(?:kurz )?@ öffnen,? da (?:war|ist) ein (?:fehler|irrtum)(?: drin)?/,
  });
  register(new RegExp(article + ' ' + noun.source), {
    editor:
      /(?:bitte )?(?:zeig|zeige|öffne|zeigen sie|öffnen sie) (?:mir )?(?:bitte )?@,? (?:um eine (?:berichtigung|korrektur|änderung) vorzunehmen|damit ich eine (?:berichtigung|korrektur|änderung) vornehmen kann)/,
    view: /(?:bitte )?(?:zeig|zeige|öffne) (?:mir )?(?:doch )?(?:mal )?(?:bitte )?@(?: (?:mit|inklusive) (?:allen |sämtlicher |aller )?(?:details|einzelheiten|angaben))?/,
  });
}
register(germanReceipt, {
  editor:
    /(?:ich muss|wir müssen) den @ öffnen,? (?:(?:da|dort) ist ein (?:fehler|irrtum)(?: drin)?|weil (?:ein fehler enthalten ist|ich einen fehler (?:gefunden|gemacht) habe))/,
});
register(germanReceipt, {
  editor:
    /ich (?:muss|möchte|will) den @ (?:(?:gerade |noch )?mal )?öffnen,? (?:da ist ein fehler drin|um einen fehler zu korrigieren)/,
});
register(/(?:letzten|neuesten|aktuellsten) (?:zettel|kassenzettel|beleg|kassenbon)/, {
  editor: /ich (?:muss|möchte|will) den @ öffnen,? da (?:war|ist) ein fehler drin/,
});
const germanFull =
  /eine (?:volle|vollständige|komplette) (?:rückbuchung|rückerstattung|rückzahlung)/;
const germanRefund =
  /(?:ich brauche|wir brauchen|erstelle|veranlasse|organisiere|mach|mache|stell|stelle|(?:erstellen|veranlassen|organisieren|stellen) sie) eine (?:volle|vollständige|komplette) (?:rückbuchung|rückerstattung|rückzahlung)/;
const germanLines = /(?:alle|sämtliche) (?:artikel|waren|produkte|positionen)/;
register(germanReceipt, {
  refund: phrase`(?:mach|mache|erstelle|veranlasse) (?:bitte )?${germanFull} für (?:alles|${germanLines}) (?:auf dem|vom|aus dem) @`,
});
register(/(?:letzten|neuesten|aktuellsten) (?:verkaufsquittung|quittung|verkaufsrechnung)/, {
  refund: phrase`(?:(?:klar|ja|okay),? )?(?:mach|mache|erstelle|veranlasse) (?:bitte )?(?:die|eine) (?:volle|vollständige|komplette) (?:erstattung|rückerstattung|rückzahlung) für ${germanLines} (?:auf|von|aus) der @`,
});
// Require a second clause explicitly requesting a return of every
// item. Cancellation on its own is a different operation.
register(germanReceipt, {
  refund:
    /(?:bitte )?(?:storniere|stornieren sie) (?:einfach )?alles (?:vom|auf dem) @[,\u2014\u2013 -]+(?:volle|vollständige|komplette) rückgabe (?:aller|sämtlicher) (?:artikel|waren|produkte|positionen)(?:,? punkt)?/,
});
const germanBasket = phrase`für ${germanLines}`;
const germanRepayment =
  /mit (?:einer )?(?:voller|vollen|vollständiger|vollständigen|kompletter|kompletten) (?:rückzahlung|rückerstattung|erstattung)/;
register(germanReceipt, {
  refund: phrase`(?:bitte )?(?:storniere|stornieren sie) ${germanLines} (?:des @s|(?:auf dem|vom|aus dem) @) ${germanRepayment}`,
});
// A cancellation needs a separate, explicit full repayment instruction.
register(germanReceipt, {
  refund: phrase`(?:bitte )?(?:storniere|stornieren sie) den (?:kompletten|gesamten) @[,\u2014\u2013] (?:mit )?(?:volle|vollständige|komplette) (?:rückzahlung|rückerstattung|erstattung) (?:für alles|${germanBasket})`,
});

register(germanReceipt, {
  refund: phrase`(?:können|könnten|würden) sie (?:(?:bitte|bitte, bevor wir fortfahren,|bevor wir fortfahren,) )?(?:die|eine) (?:volle|vollständige|komplette) (?:rückerstattung|rückzahlung|rückbuchung) ${germanBasket} (?:(?:auf dem|vom|aus dem) @|des @s) (?:vorbereiten|erstellen|veranlassen)`,
});
register(germanReceipt, {
  refund: phrase`${germanBasket} (?:auf dem|vom|aus dem) @ (?:muss|soll) ${germanFull} (?:vorbereitet|erstellt|veranlasst) werden`,
});
register(germanReceipt, {
  refund: phrase`(?:bereite|bereiten sie) (?:bitte )?eine (?:volle|vollständige|komplette) (?:rückerstattung|rückzahlung) ${germanBasket} (?:auf dem|vom|aus dem) @ vor`,
});
register(germanReceipt, {
  editor:
    /(?:mach(?:e)? den @ (?:mal )?zum (?:ändern|bearbeiten|nachbessern|korrigieren) auf(?:,? ich muss (?:einen|den) fehler (?:korrigieren|berichtigen))?|(?:bitte )?(?:öffne|zeige?|(?:öffnen|zeigen) sie) (?:mir )?(?:bitte )?den @,? (?:ich muss (?:einen|den) fehler (?:korrigieren|berichtigen)|um (?:einen|den) fehler zu (?:korrigieren|berichtigen)|damit ich (?:einen|den) fehler (?:korrigieren|berichtigen) kann))/,
  refund: phrase`${germanRefund} ${germanBasket} (?:des @s|(?:auf|aus|von) dem @|vom @)(?: sicher| bereit| in aussicht)?`,
});
register(/(?:letzten|neuesten|aktuellsten|zuletzt (?:erfassten|ausgestellten)) verkaufsrechnung/, {
  refund: phrase`${germanRefund} ${germanBasket} (?:der|auf der|aus der|von der) @(?: sicher| bereit| in aussicht)?`,
});
function purchaseRefundScope(question) {
  const text = question
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[.!?]+$/u, '');
  if (
    /^(?:please )?(?:initiate|start|process|prepare|issue) (?:a )?(?:full|complete) (?:refund|reimbursement) (?:for|of|on) (?:(?:all (?:the )?(?:items|products|goods)|everything) (?:on|from|in) )?(?:the |my |our )?(?:latest|last|previous|most recent) purchase$/u.test(
      text
    )
  )
    return 'en';
  if (
    /^(?:faça|prepare|efetue|processe|realize) (?:a devolução (?:total|integral|completa)|o reembolso (?:total|integral|completo)) (?:(?:de|referente a) todos os (?:itens|produtos) (?:(?:adquiridos|comprados|presentes|listados) )?(?:na|da) (?:última|mais recente) (?:compra|nota fiscal)|(?:de|referente a) todos os (?:itens|produtos) (?:(?:presentes|listados) )?(?:no|do) (?:último|mais recente) (?:comprovante|recibo) de compra|da (?:última|mais recente) (?:compra|nota fiscal))$/u.test(
      text
    )
  )
    return 'pt';
  if (
    /^(?:realiza|realice|prepara|prepare|procesa|procese) (?:(?:la|una) devolución (?:total|completa|íntegra)|(?:el|un) reembolso (?:completo|total|íntegro)) (?:(?:de|por) todos los (?:productos|artículos) (?:(?:(?:indicados|incluidos|registrados) )?(?:en el|del)|que (?:aparecen|figuran|constan) en el)|del) (?:último (?:recibo|comprobante|ticket) de compra|(?:recibo|comprobante|ticket) de compra más reciente)$/u.test(
      text
    )
  )
    return 'es';
  // An Einkauf or achat can refer to either side of the counter.
  // A cancellation alone does not specify a refund or which lines to use.
  if (
    /^(?:bitte )?(?:bereite|bereiten sie) eine (?:volle|vollständige|komplette) (?:rückerstattung|rückzahlung) für (?:alle|sämtliche) (?:artikel|produkte|positionen) (?:des letzten einkaufs|vom letzten einkauf) vor$/u.test(
      text
    ) ||
    /^(?:bitte )?(?:storniere|stornieren sie) den (?:kompletten|gesamten) letzten einkauf,? (?:alles|alle artikel) zurückgeben$/u.test(
      text
    )
  )
    return 'de';
  if (
    /^(?:je (?:dois|veux) faire|fais|faites|prépare|préparez|effectue|effectuez) (?:un |le )?remboursement (?:complet|intégral|total) pour tout ce qui (?:était|est|figure|figurait) sur le dernier achat(?: enregistré| saisi)?$/u.test(
      text
    )
  )
    return 'fr';
  if (
    /^(?:prépare|préparez|effectue|effectuez|fais|faites) (?:un |le )?remboursement (?:complet|intégral) (?:(?:pour|de) tous les (?:articles|produits) )?du dernier achat(?: enregistré| saisi)?$/u.test(
      text
    )
  )
    return 'fr';
}
const portugueseRefund =
  /(?:(?:só )?preciso que )?(?:consegue fazer|pode fazer|faz|faça|prepara|prepare|processe|efetue|realize) (?:(?:o |um )?(?:estorno|reembolso) (?:completo|integral|total)|(?:a |uma )?devolução (?:completa|integral|total))/;
const portugueseBasket =
  /(?:de|referente a) todos os (?:itens|produtos)(?: (?:constantes|constando|listados|registrados|presentes))?/;
register(/(?:último|mais recente) (?:comprovante|recibo|cupom fiscal) de venda/, {
  refund: phrase`${portugueseRefund} ${portugueseBasket} (?:do|no) @(?:,? sem exceções)?`,
});
// Compra alone may refer to a supplier purchase. Require an explicit sale
// predicate before treating that noun as a customer's retail transaction.
register(/última (?:nota fiscal|fatura)(?: de venda)?/, {
  refund: phrase`${portugueseRefund} ${portugueseBasket} (?:da|na) @`,
});
register(/(?:última compra|compra mais recente)/, {
  refund: phrase`${portugueseRefund} de tudo (?:o )?que foi vendido na @`,
});
register(/(?:última venda|venda mais recente)/, {
  refund: phrase`${portugueseRefund} (?:da @,? (?:devolvendo )?tudo (?:o )?que foi (?:comprado|vendido)|de (?:tudo|todos os itens) (?:na|da) @)`,
});
register(
  /(?:última venda(?: registrada| efetuada| feita| constante do registro)?|venda mais recente)/,
  {
    view: /(?:(?:ah|oi|olá),? )?(?:dá uma olhada(?: aí)?(?: rápido)?,? (?:por favor)?[:,\u2014] )?(?:preciso ver|quero ver|mostre|mostra|abra|exiba) o (?:comprovante|recibo|cupom(?: fiscal)?) da @(?:,? com (?:todos )?os detalhes)?/,
    refund: phrase`${portugueseRefund} (?:${portugueseBasket} (?:da|adquiridos na)|de tudo (?:o )?que foi (?:comprado|registrado|vendido) na) @`,
  }
);
register(/último (?:comprovante|recibo|cupom fiscal)(?: de venda)?/, {
  refund:
    /(?:vou |vamos )?(?:estornar|reembolsar) tudo do @,? devolver todos os (?:itens|produtos)(?: comprados)?/,
});
const portugueseSlip =
  /(?:último (?:comprovante|recibo|cupom(?: fiscal)?)(?: de venda| registrado| emitido| que saiu)?|(?:recibo|comprovante|cupom(?: fiscal)?) (?:de venda )?mais (?:recente|atual)(?: d[ae] venda)?)/;
register(portugueseSlip, {
  refund: phrase`${portugueseRefund} do @,? (?:de )?tudo (?:o )?que foi (?:comprado|vendido|registrado)`,
});
register(portugueseSlip, {
  editor:
    /(?:ei,? )?(?:(?:abre|abra|pode abrir) o|dá uma aberta(?: aí)? no) @(?: aí)? (?:pra|para) (?:eu )?(?:(?:corrigir|ajustar|consertar) (?:um|o)|dar uma ajustada (?:num|no)) (?:erro|engano)/,
});
// Require an explicit whole basket and a sales reference. A purchase
// receipt or a request for a subset must not become a whole-sale refund.
register(portugueseSlip, {
  refund:
    /(?:por favor,? )?(?:devolve|devolva|reembolse|estorne) tudo(?: integralmente| por completo)? (?:do|no) @(?:,? por favor)?/,
});
register(/(?:dernière|plus récente) (?:transaction|vente)/, {
  refund:
    /(?:fais|faites|prépare|préparez|effectue|effectuez)(?:-moi)? un remboursement (?:total|intégral|complet) (?:sur|de|pour) tous les (?:articles|produits) de la @(?:,? s['’]il (?:te|vous) plaît)?/,
});
// Both clauses must refer to the full return. A named line or an
// exception in the second clause must keep the selection manual.
register(portugueseSlip, {
  refund:
    /(?:vou(?: precisar)?|quero|preciso) (?:estornar|reembolsar) tudo do @,? (?:devolvendo|devolver) todos os (?:itens|produtos)(?: vendidos)?/,
});
register(portugueseSlip, {
  view: /(?:mostra|mostre|apresente|exiba|abre|abra) o @,?(?: (?:com|incluindo) (?:(?:todos )?os detalhes|(?:todas )?as informações(?: detalhadas)?))?/,
  editor:
    /(?:só um (?:instante|momento)[, ]+)?(?:por favor[, ]+)?(?:[\u2014\u2013-] )?(?:abre|abra|mostra|mostre)(?: aí| aqui)? o @(?: (?:que (?:tem|está) )?(?:aí|aqui))?(?:,? por favor)?[,]? (?:para|pra|preciso) (?:(?:que )?eu possa |eu )?(?:corrigir|consertar|ajustar) (?:(?:um|o) (?:erro|equívoco|engano)|(?:uma|a) falha)(?: rápido| rapidamente)?/,
  refund: phrase`${portugueseRefund} (?:${portugueseBasket} (?:do|no)|de tudo (?:(?:o )?que foi (?:comprado|vendido) )?no|do) @`,
});

// Bind the entire amount or basket to a single recorded sale. Keep
// preparation separate from payment, including when the operator repeats
// the action after a pause. Partial amounts and exceptions must not match.
const wholeTarget =
  /(?:(?:the|that) )?(?:last|latest|most recent|previous) (?:transaction|sale|checkout|(?:sales? )?(?:receipt|bill|invoice|ticket))/;
// A callback can explain a cashier's request. Require a complete
// instruction after the separator. This is never approval to issue funds.
const callback =
  /(?:(?:i |we )?(?:just )?(?:got|received) (?:a |an )?(?:call|message|email|text) from (?:the |my |our )?(?:manager|boss|supervisor|owner)|(?:the |my |our )?(?:manager|boss|supervisor|owner) (?:just )?(?:called|emailed|texted)(?: me| us)?)(?:,? so(?: yeah)?)?[,.:\u2014\u2013-]+ */u;
// Screen requests can include a second read-only clause. Match both
// clauses and keep any outlet, employee or date constraint intact.
const screenRead =
  /(?:show(?: me)?|display|open|pull up|bring up|put up|toss up|mind (?:showing|pulling up|tossing up))/;
const detailList = /(?:all )?(?:the |its )?(?:details|items|lines|bits and pieces)/;
register(wholeTarget, {
  view: phrase`(?:sure thing[,\u2014\u2013 -]+)?${screenRead} @(?: on screen)?(?:,? and (?:run through|show|list|display) ${detailList}(?: for me)?| with ${detailList}(?: (?:like|as) we just (?:rang|rung) it up)?| so (?:i|we) can (?:see|check|review|eyeball) ${detailList})`,
});
register(/(?:கடைசியா|கடைசியாக) (?:ஆன|நடந்த|பதிவான) (?:விற்பனையோட|விற்பனையின்) (?:ரசீதை|பில்லை)/, {
  view: /@ (?:காட்டு|காட்டுங்க|காண்பி|காட்டுங்கள்)/,
});
const returnIntro =
  /(?:(?:i|we) (?:need|want) to |(?:(?:can|could|would) (?:you|u|ya)|(?:can|could) we)[,.]? )?(?:(?:please|just) )?(?:go ahead and )?/;
const entireBasket =
  /(?:everything|every (?:item|product)|all (?:the )?(?:items|products|goods|stuff|bits))/;
// Keep the quantifier and the receipt in one anchored request. A review
// suffix cannot introduce another action, line item or exception.
const sendBasket = phrase`(?:(?:need|want) to |${returnIntro})send ${entireBasket} back`;
const reviewSuffix =
  /(?: for review)?(?:(?:, | ?[\u2014\u2013] ?)(?:can|could) you (?:sort|prepare|review) (?:that|it))?/;
basketOrder(wholeTarget, /on|from|for/, sendBasket, reviewSuffix);

const hindiSale =
  /(?:सबसे (?:नई|नयी|नया|हालिया)|ताज़?ा|आखिरी|अंतिम|पिछली) (?:बिक्री|सेल(?:्स)?|बिल|रसीद)/;
register(hindiSale, {
  view: /@ (?:का|के) (?:पूरा |संपूर्ण )?(?:विवरण|ब्यौरा|ब्योरा) (?:दिखाओ|दिखाएं|दिखाएँ)/,
  editor: /@ (?:को )?(?:गलती )?(?:सुधार|सुधारने|ठीक करने) के लिए (?:खोलो|खोलें)/,
  refund:
    /@ में (?:(?:आए|दिए गए|शामिल) )?(?:सारे|सभी) सामान की (?:पूरी|पूर्ण) वापसी (?:के लिए )?तैयार (?:करो|करें)/,
});
const tamilLatest = /(?:கடைசி|கடைசியா நடந்த|கடைசியாக நடந்த)/;
register(phrase`${tamilLatest} (?:சேல்ஸ்|விற்பனை|பில்|ரசீது)`, {
  view: /@ (?:பற்றி )?(?:விவரம்|விவரங்கள்) (?:காட்டு|காட்டுங்க|காட்டுங்கள்)/,
});
register(phrase`${tamilLatest} (?:சேல்ஸை|விற்பனையை|பில்லை|ரசீதை)`, {
  editor: /(?:தவறு|பிழை) (?:திருத்த|சரிசெய்ய) @ (?:ஓப்பன் பண்ணலாமா|திறக்கவும்|திறங்க)/,
});
register(phrase`${tamilLatest} (?:ரசீத்ல|ரசீதில்|பில்லில்|பில்லுல)`, {
  refund:
    /@ (?:இருக்கிற|உள்ள) (?:எல்லா|அனைத்து) (?:பொருளும்|பொருட்களும்) (?:திரும்ப கொடுக்க )?ரிட்டர்ன் செய்ய (?:தயாராக்கு|தயாராக்குங்க)/,
});
register(/(?:última venda|venda mais recente)/, {
  refund:
    /(?:preciso|quero|vamos) devolver (?:tudo|todos os (?:itens|produtos)) da @ (?:pra|para) (?:revisar|revisão)(?:,? pode abrir)?/,
});
const wholeAction =
  /(?:prep(?:are)?|start|issue|process|run|ring up|give|sort(?: out)?|set up) (?:a |the )?(?:full|complete) (?:customer )?(?:return|refund)/;
// Compose a complete receipt reference with a complete basket command.
// Neither side may consume free text. Reordering never removes an exception,
// a second action, a named receipt, or a cashier restriction.
function basketOrder(target, preposition, command, ending = /(?:)/) {
  const receipt = phrase`${preposition} @`;
  const pause = /(?:[,.:] | ?[\u2014\u2013] ?)/;
  register(target, {
    refund: phrase`(?:${receipt}${pause}${command}|${command} ${receipt})${ending}`,
  });
}
basketOrder(
  wholeTarget,
  /on|for|against|from/,
  phrase`${returnIntro}(?:(?:return|take back|refund|reimburse) ${entireBasket}(?: in full)?|${wholeAction} (?:for|of) ${entireBasket}(?: listed| shown)?)`,
  /(?: for review)?(?:,? (?:please|yeah|(?:like,? )?(?:right )?now))?/
);
basketOrder(
  spanishSlip,
  /en el|para el/,
  /¿?(?:(?:puedes|podrías) (?:hacer|preparar|tramitar)|haz|prepara) (?:una devolución (?:completa|total)|un reembolso (?:completo|total)) de todo lo que (?:salió|se vendió|figura)/
);
basketOrder(
  spanishSlip,
  /en el|para el/,
  /(?:reembolsa|devuelve) todos los (?:artículos|productos)/
);
basketOrder(
  frenchSlip,
  /sur le|pour le/,
  /(?:rembourse|remboursez) tous les (?:articles|produits)/
);
basketOrder(portugueseSlip, /no|para o/, phrase`${portugueseRefund} ${portugueseBasket}`);
basketOrder(
  germanReceipt,
  /auf dem|vom/,
  /(?:bitte )?(?:erstatte|erstatten sie) (?:alle|sämtliche) (?:artikel|positionen|waren|produkte)/
);
// A statement of need alone can be descriptive. Bind the follow-up
// instruction only when it explicitly asks to prepare that entire return.
register(wholeTarget, {
  refund:
    /(?:i|we)(?:['’]ve got| have| need| want) to (?:refund|return) the (?:entire|whole) @[,\u2014\u2013.]? (?:can|could|would) (?:you|ya) (?:please )?(?:set (?:that|it) up|prepare (?:that|it)|start (?:that|it))/,
});
register(wholeTarget, {
  view: /(?:(?:would you )?mind (?:pulling up|opening|showing me)|(?:please )?(?:pull up|open|show me)) @ so (?:i|we) can (?:check|review|see) (?:all )?(?:the )?(?:details|items|lines)(?: on it)?/,
  refund: phrase`(?:${callback})?${returnIntro}(?:${wholeAction} for (?:${entireBasket} (?:(?:listed|shown|appearing) )?(?:on|from) )?@|(?:send back|return) (?:the )?(?:whole|entire) @ (?:as|for) a (?:full )?refund)(?:(?: ?[\u2014\u2013-] ?|, |[.] )(?:please )?(?:prepare|start|process) the (?:refund|return))?`,
});
register(/(?:सबसे हाल (?:ही )?के|पिछले|आखिरी|नवीनतम) (?:बिल|इनवॉइस|रसीद)/, {
  refund:
    /@ (?:का|की) (?:पूरा पैसा|पूरी राशि|पूरी रकम|सारे पैसे) वापस (?:करने|देने) के लिए तैयार (?:करो|करें)/,
});
register(/(?:கடைசி|சமீபத்திய|முந்தைய) (?:பில்லுக்கு|ரசீதுக்கு|விற்பனைக்கு)/, {
  refund:
    /@ (?:முழு தொகையையும்|மொத்த தொகையையும்|முழுத் தொகையையும்) (?:திருப்பிக்|திருப்பி) (?:கொடுக்க|தர) (?:தயார் செய்யுங்க|தயார் செய்யுங்கள்|தயாராக்குங்க)/,
});
register(/(?:último (?:ticket|recibo|comprobante)|(?:ticket|recibo|comprobante) más reciente)/, {
  refund:
    /(?:hazme|haz|prepara|procesa) (?:(?:la|una) devolución (?:completa|total)|(?:el|un) reembolso (?:completo|total)) de (?:todo lo|todos los artículos|todos los productos) del @(?: que se (?:hizo|emitió|registró))?/,
});
register(/(?:latest|last|pichle|pichhli|sabse naye) (?:bill|receipt|sale)/, {
  editor:
    /@ (?:ko )?(?:sahi|theek|thik|correct|edit) karna hai,? (?:use |usse |usko )?(?:kholo|khol do)(?: jaldi(?: se)?)?/,
  refund:
    /(?:sabhi|saari|sari|saare|sare) (?:cheezein|cheezon|items|samaan|saman) @ (?:ki|ke|ka) (?:wapas|vaapas) karke (?:pure|poore|saare|sare) paise (?:lautao|wapas karo|lauta do)/,
});

register(/(?:கடைசி|சமீபத்திய|முந்தைய) (?:பில்லில்|பில்லுல|ரசீதில்|ரசீத்ல|ரசீத்ல்)/, {
  refund:
    /@ (?:உள்ள|இருக்குற|இருக்கும்|இருக்கிற) (?:எல்லா|அனைத்து) (?:பொருளுக்கும்|பொருட்களுக்கும்) (?:முழு|மொத்த) (?:திருப்பிச் செலுத்துதலை|திருப்பித் தரலை|திருப்பிக் கொடுப்பனு|ரீஃபண்ட்|ரீபண்ட்|திரும்ப பணம் தர|திரும்ப கொடுப்பதை|தொகையும் திரும்ப கொடுக்க) தயார் (?:பண்ணு|பண்ணுங்க|செய்க|செய்யுங்க|செய்யுங்கள்|செய்ய சொல்லுங்க)/,
});
register(/(?:கடைசி|சமீபத்திய|முந்தைய) (?:பில்லுக்கு|பில்லில்|ரசீதில்|ரசீதுக்கு)/, {
  refund:
    /@ (?:உள்ள|இருக்கும்|இருக்கிற) (?:எல்லா|அனைத்து) (?:பொருளையும்|பொருட்களையும்) (?:முழுசா|முழுமையாக) (?:திருப்பிக்|திருப்பி) (?:கொடுக்க|தர) தயார் (?:பண்ணுங்க|செய்யுங்க|செய்யுங்கள்)/,
});
register(/(?:last|latest|pichli) sale (?:hui|huyi) (?:hai|thi)/, {
  refund:
    /jo @,? uski (?:poori|puri|full) (?:wapis|wapas|vaapas|refund) (?:kar do|karo),? (?:sab|saari|sari|sabhi) (?:cheezein|items|products) (?:wapas|vaapas|wapis) (?:leni|lene) (?:hain|hai)/,
});
// In spoken Hindi the quantity can be expressed by a pair of clauses.
// Require both a universal subject and an explicit full repayment.
const allGoods =
  /(?:jitne bhi|jo bhi) (?:saman|samaan|items|products|cheezein) (?:hain|hai),? (?:un sabka|sab ka|sabka|unka)/;
const fullRepayment =
  /(?:poora(?: poora)?|pura(?: pura)?|full)[ -]refund (?:tayar|tayyar|taiyar|taiyaar|ready) (?:kar do|kardo|karo|kar de(?: na)?)/;
// The trailing clause may explain why the cashier wants the bill opened
// or repeat the whole-return scope. Match it in full so a condition,
// exception or second operation cannot silently change the selection.
const spokenBill =
  /(?:last|latest|pichla|pichle|aakhri|akhri|sabse naya|sabse naye) (?:bill|receipt|invoice)/;
const errorNoun = /(?:ek )?(?:mistake|galti|error)/;
const fixVerb = /(?:sahi|theek|thik|correct)/;
const correction = phrase`${errorNoun} ${fixVerb} (?:karni|karna) hai`;
const correctionPurpose = phrase`${errorNoun} (?:sudharne|${fixVerb} karne) ke liye`;
const giveBack =
  /(?:sab kuch|saara samaan|sara saman|sabhi items) (?:wapas|vaapas|return) (?:karna hai|karne hain)/;
register(/(?:the )?(?:last|latest|most recent) (?:sales? )?(?:receipt|bill|invoice)/, {
  refund:
    /(?:(?:alright|okay),? )?(?:(?:can|could|would) you (?:please )?)?(?:go ahead and )?(?:prepare|process|issue) (?:a )?(?:complete|full) refund for (?:every (?:item|product)|all (?:items|products)) (?:listed |shown )?(?:on|from) @/,
});
register(/(?:கடைசி|சமீபத்திய) (?:விற்பனை )?(?:ரசீத்ல|பில்லில்|ரசீதில்)/, {
  refund:
    /@ (?:இருக்குற|உள்ள|இருக்கும்) (?:எல்லா|அனைத்து) (?:பொருளுக்கும்|பொருட்களுக்கும்) முழு திரும்ப (?:கொடுக்க|தர) தயார் (?:செஞ்சிடு|செய்யுங்க|செய்)/,
});
// An amount instruction must explicitly cover the whole payment. If
// goods are also mentioned, they must independently cover every line.
register(/(?:last|latest|pichle|aakhri) (?:bill|receipt|sale|invoice)/, {
  refund:
    /@ (?:ke|ki) (?:saare|sare|sabhi|sab) (?:saman|samaan|items|products) (?:wapas|vaapas) karke (?:poora|poore|pure|saare) paise (?:wapas karo|lauta do|lautao)/,
});
register(/(?:den )?(?:letzten|neuesten) (?:verkaufszettel|verkaufsbeleg|kassenbon)/, {
  view: /(?:zeig|zeige) mir (?:bitte )?@ (?:mit (?:allen|sämtlichen) (?:einzelheiten|details)|im detail)/,
});
const wholePayment =
  /(?:poora|pura|full) (?:refund|pais[ae] (?:wapas|vaapas)) (?:kar do|kardo|karo)/;
register(spokenBill, {
  refund:
    /(?:arre )?(?:bhai,? )?@ (?:pe|par|mein) (?:aaye |jo )?(?:sab|saare|sare|sabhi) (?:samaan|saman|items|products) ka (?:poora|pura|full) refund (?:kar do|karo|kardo)(?:,? bas (?:yahi|itna) karna hai)?/,
});
const allLines = /(?:sab|saare|sare|sabhi) (?:cheezon|items|products) ke (?:saath|sath)/;
// A speaker can introduce the complete list before identifying its
// receipt. Require both the universal quantifier and a full repayment.
const listedGoods =
  /(?:sab|sabhi|saare(?: saare)?|sare(?: sare)?|saari|sari) (?:cheezein|cheezon|items|products|samaan)/;
const onReceipt = /(?:pe|par|mein) (?:dikh (?:rahe|rahi) )?(?:hain|hai),? (?:unka|sab ka|sabka)/;
register(spokenBill, {
  refund: phrase`(?:${listedGoods} @ ${onReceipt}|@ (?:ke|ki) ${listedGoods} (?:ka|ke liye)) ${fullRepayment}(?:,? (?:bhai|bhaiya))?`,
});
register(spokenBill, {
  editor: phrase`@ (?:ko )?(?:(?:kholo|khol do),? ${correction}|${correctionPurpose} (?:kholo|khol do))`,
  refund: phrase`@ (?:ka|ke|par) (?:${fullRepayment}(?:,? ${giveBack})?|${wholePayment},? ${allLines})`,
});
register(spokenBill, {
  editor: phrase`@ (?:ko )?${fixVerb} karne ke liye (?:kholo|khol do),? ${errorNoun} (?:thi|tha|hai)`,
});
register(/கடைசி (?:ரசீத்ல|பில்லில்|ரசீதில்|பில்லுல)/, {
  refund:
    /@ (?:இருக்கிற|இருக்கற|உள்ள|இருக்கும்) எல்லா (?:பொருளையும்|பொருட்களையும்|ஐட்டங்களையும்) (?:முழுசா |முழுமையாக )?(?:திரும்ப கொடுக்க|திருப்பி(?:க்)? கொடுக்க|திருப்பி(?:த்)? தர) தயார் (?:செய்யுங்க|செய்யுங்கள்|பண்ணுங்க)/,
});
register(spokenBill, {
  refund:
    /@ (?:ka|ke) (?:poora|pura|full) (?:wapas|wapis) (?:kar do|karo),? sab (?:wapas|wapis) (?:kar do|karo)/,
});
register(/(?:last|latest|pichli) (?:wali )?sale (?:ka|ki) (?:bill|receipt)/, {
  editor:
    /@ (?:khol|khul) (?:ke|kar) (?:dikhao|dikha do),? (?:thoda )?(?:edit|correct|theek) karna hai/,
});
register(/(?:अभी |सबसे )?हाल (?:ही )?में हुई (?:बिक्री|सेल) (?:का|की) (?:रसीद|बिल)/, {
  view: /@ (?:दिखाइए|दिखाओ|दिखाएं|दिखाएँ)(?:,? (?:सभी|सारे|पूरे) (?:विवरण|ब्योरे) (?:सहित|के साथ))?/,
});
register(spokenBill, {
  refund:
    /@ (?:pe|par|mein) (?:jo bhi|jitne bhi) (?:cheezein|items|products) (?:hain|hai),? (?:unki|unke) (?:poori|puri|full) (?:wapas|wapis) (?:kar do|karo),? sab (?:wapas|wapis) (?:karna hai|karo)/,
});
register(/கடைசி (?:ரசீத்தில்|ரசீதில்|பில்லில்)/, {
  refund:
    /(?:அனைத்து|எல்லா) (?:பொருட்களுக்கும்|பொருளுக்கும்) @ உள்ள (?:முழுத் தொகையையும்|முழு தொகையையும்|மொத்த தொகையையும்) (?:திருப்பித் தர|திரும்ப கொடுக்க) ஏற்பாடு (?:செய்|செய்யுங்கள்|பண்ணுங்க)/,
});
register(/கடைசியா(?:க)? (?:போட்ட|பதிவான|பதிவு செய்த) (?:பில்ல|பில்லை|ரசீதை)/, {
  view: /@ (?:காண்பி|காட்டு|காட்டுங்க)/,
});
register(/கடைசியா(?:க)? (?:பதிவான|பதிவு செய்த) (?:பில்ல|பில்லை|ரசீதை)/, {
  view: /@ (?:காண்பி|காட்டு|காட்டுங்க),? (?:அதுல|அதில்) (?:இருக்கிற|உள்ள) (?:எல்லா விவரமும்|அனைத்து விவரங்களையும்) (?:சொல்லு|சொல்லுங்க|காட்டு)/,
});
register(/கடைசி (?:விற்பனை )?(?:ரசீத்ல|ரசீத்தில்|ரசீதில்|பில்லில்|பில்லுல)/, {
  refund:
    /@ (?:இருக்கிற|உள்ள) (?:எல்லா|அனைத்து) (?:பொருட்களுக்கும்|பொருளுக்கும்) முழு (?:(?:ரீஃபண்ட்|ரீபண்ட்|பணத்தை) (?:கொடுக்க|தர) ஏற்பாடு|(?:திரும்ப கொடுப்பு|திரும்ப செலுத்துவதை|ரீஃபண்ட்|ரீபண்ட்) தயார்) (?:செய்|செய்யவும்|செய்யுங்கள்|பண்ணுங்க)/,
});
const hindiBill = /(?:अभी (?:तक )?(?:के|का) )?(?:आखिरी|आख़िरी|पिछले|पिछला|अंतिम) (?:बिल|इनवॉइस)/;
register(hindiBill, {
  refund:
    /@ (?:की|के) (?:हर चीज़|हर चीज|हर आइटम|सभी आइटम) के लिए (?:पूरा|पूर्ण) (?:रिफंड|रीफंड|रिफ़ंड) तैयार (?:करो|करें)/,
});
register(hindiBill, {
  refund:
    /@ (?:का|पर) (?:पूरा|पूर्ण) (?:रिफंड|रीफंड|रिफ़ंड) तैयार (?:करो|करें),? (?:सभी|सारे|सब) (?:सामान|आइटम्स|आइटम|उत्पाद) वापस (?:लेना है|लेने हैं|करना है|करने हैं)/,
});
register(hindiBill, {
  refund:
    /@ (?:का पूरा पैसा|की पूरी (?:रकम|राशि)|के सारे पैसे) वापस (?:करना है|करनी है|करने हैं)(?:,? तैयार (?:करो|करें))?/,
});
register(/(?:கடைசி|கடைசியாக போட்ட) (?:பில்லுக்கு|பில்லுக்கே|ரசீதுக்கு)/, {
  refund:
    /@ (?:முழுசா|முழுமையாக|(?:முழு|மொத்த) (?:தொகையும்|தொகையையும்)) (?:திரும்ப|திருப்பி|திருப்பித்) (?:கொடுக்க|தர) (?:ஏற்பாடு|தயார்) (?:பண்ணலாமா|பண்ணுங்க|செய்யுங்கள்|செய்யவும்)/,
});
register(/(?:last|latest|pichle|sabse naye) (?:bill|receipt|invoice)/, {
  refund: phrase`@ (?:pe|par|mein|ke) (?:${allGoods}|${listedGoods} ka|(?:pure|poore|poori|puri) (?:sale|bill|invoice) ka) ${fullRepayment}`,
});
register(/(?:last|latest|pichle|sabse naye) (?:bill|receipt|invoice)/, {
  refund:
    /@ (?:pe|par|mein) jo bhi (?:cheezein|items|products) (?:hain|hai),? (?:unki|unka) (?:poori|puri|poora|pura) (?:wapas|vaapas|refund) (?:kar do|karo)/,
});

// Strip only closed, neutral introductions. Never discard a free-form
// clause that could contain an exception, a different bill or a second task.
register(/(?:सबसे (?:ताज़ा|ताजा|नया|नई)|आखिरी|अंतिम) (?:सेल्स |बिक्री की )?(?:रसीद|बिल)/, {
  view: /(?:अरे (?:यार|भाई),? )?@ (?:दिखाओ|दिखा दो)(?: ना)?(?:,? (?:सारे|पूरे|सभी) (?:ब्योरे|विवरण|डिटेल्स) (?:समेत|के साथ))?/u,
});
register(/(?:sabse )?(?:latest|last|naye|naya) (?:sale ka )?(?:receipt|bill|invoice)/, {
  view: /(?:(?:bas )?ek baat (?:bata|batao)[ ,\u2014\u2013-]+)?@ (?:mein|me|pe) kya (?:becha|bika) aur har (?:cheez|item|product) ke kitne (?:units|pieces) (?:gaye|bike)/,
});

// A whole-return review needs both a latest sales document and explicit
// whole-bill scope. A corrected bill opens the editor without selecting lines.
register(hindiBill, {
  refund:
    /@ (?:पर|के) (?:सारे|सभी) (?:सामान|आइटम|उत्पाद) वापस लेने के लिए (?:पूरा|पूर्ण) (?:रिफंड|रीफंड|रिफ़ंड) तैयार (?:करो|करें)/,
});
register(spokenBill, {
  refund:
    /@ (?:pe|par|ke) (?:(?:pure|poore|puri|poori) (?:transaction|bill|sale)|(?:diye gaye |likhe hue )?(?:sabhi|saare) (?:items|products)) (?:ka|ke liye) (?:full|poora|pura) refund (?:taiyaar|tayyar|taiyar) (?:karo|kar do)/,
});
register(spanishSlip, {
  refund:
    /¿?(?:puedes|podrías) (?:hacer|preparar|tramitar) (?:una devolución completa|un reembolso total) de todo lo que (?:sale|figura|aparece) en el @/,
});
register(portugueseSlip, {
  refund:
    /(?:vou ter que|preciso|quero) (?:estornar|devolver) tudo do @[,;] (?:pode|poderia) (?:preparar|iniciar) o estorno (?:completo|total)/,
});
register(/(?:last|latest|pichli) (?:wali )?sale (?:ka|ki) (?:bill|receipt)/, {
  editor:
    /(?:ek baar )?@ (?:khol|khul) (?:ke|kar) (?:dekh lo|dikhao),? (?:kuch )?(?:galti|mistake) (?:sahi|theek|correct) karni hai(?: usme)?/,
});
register(germanReceipt, {
  view: /(?:zeig|zeige) mir (?:bitte )?die details (?:der|des) @(?:, der (?:eingetragen|erfasst|registriert) wurde)?/,
});
register(hindiBill, {
  refund:
    /@ (?:पूरा|पूर्ण) वापस (?:कर दो|करो|करें),? (?:सभी|सारे) (?:सामान|आइटम) (?:लौटाना|वापस करना) है/,
});
register(spanishSlip, {
  editor:
    /¿?me (?:abres|muestras) el @[?.!,] (?:hay que|necesito|quiero) (?:arreglar|corregir) (?:un|el) error/,
});
register(portugueseSlip, {
  view: /(?:me mostra|mostra-me|mostre) o @ com (?:todos os )?detalhes(?:,? por favor)?/,
  refund:
    /(?:ei,? )?(?:será que )?dá (?:pra|para) (?:devolver|estornar) tudo (?:que (?:tá|está) no|do) @/,
});
register(/(?:ekdum )?(?:last|latest|pichli) (?:wale |wali )?sale ka (?:bill|receipt)/, {
  view: /@ (?:dikhade|dikha do|dikhao),? (?:saare|sabhi|pure) details ke saath/,
});
const introductions = [
  /^(?:hé|salut|bonjour)[, !]+(?=tu (?:peux|pourrais) )/,
  /^(?:hey(?: there)?|hi)[, ]+(?:(?:quick (?:thing|question)|just so (?:you|ya) know)[, \u2014\u2013-]+)?/,
  /^(?:arre |arey )?(?:bhai|bhaiya)[, ]+(?:(?:thoda )?busy lag raha hai,? lekin )?(?:ek kaam (?:kar do|kardo|karo)[, \u2014\u2013-]+)?/,
  /^just so you know[, \u2014\u2013-]+/,
  /^(?:(?:salut|bonjour),? )?(?:pourrais-tu|pourriez-vous|peux-tu|pouvez-vous) (?:s['’]il (?:te|vous) plaît )?(?=organiser |préparer |effectuer )/,
  /^(?:olha,? )?(?:só |apenas )?(?:pra|para) confirmar[, :\u2014\u2013-]+/,
  /^(?:(?:oye|mira),? )?por favor,? /,
  /^(?:(?:salut|bonjour),? )?s['’]il (?:te|vous) plaît,? /,
  /^(?:alors voilà|voilà|bon alors)[, :\u2014\u2013-]+/,
  /^(?:na )?klar,? hier ist (?:er|sie|es)[ \u2014\u2013:-]+/,
  /^(?:olha|olhe|oi|olá)[, :\u2014\u2013-]+/,
  /^also, /,
  /^(?:(?:kleiner|einen) moment,? bitte[, :\u2014\u2013-]+)?es geht darum: /,
  /^(?:un client|une cliente) vient de (?:se présenter|passer|se manifester),? (?:alors |donc )?/,
  /^(?:já que|enquanto) estamos organizando (?:os|as) (?:devoluções|reembolsos), /,
];
// A second clause can restate the same full return. Match both clauses
// completely. A product, condition, different bill or exception must not
// disappear when an operator repeats the request in conversational speech.
const fullInstruction =
  /(?:prepare|start|process|issue|give) (?:a |the )?(?:full |complete )?(?:return|refund) (?:for|of) (?:all (?:the )?(?:items|goods|products)|everything|(?:the|that) (?:whole|entire) (?:receipt|bill|sale|transaction))/;
const opener = /(?:(?:this just in|quick update|just in)(?: ?[\u2014\u2013-] ?|, |: ))?/;
const goods = /(?:everything|all (?:the )?(?:items|goods|products))/;
const byBill = phrase`(?:(?:we|i) (?:gotta|need to|want to) )?(?:return|refund) ${goods} (?:on|from) (?:the )?(?:last|latest|most recent|previous) (?:receipt|bill|transaction|checkout|sale)`;
const byBuyer = phrase`(?:the )?(?:last|most recent) (?:customer|shopper|buyer) (?:wants|needs|would like) to return ${goods}`;
// Bind universal quantities to one receipt. Modifiers outside this
// grammar require a selection instead of defaulting to every line.
const lastDocument =
  /(?:the |our )?(?:last|latest|most recent|previous) (?:sales? (?:receipt|bill|invoice)|receipt|bill|transaction|sale)/;
const everyLine = phrase`(?:${goods}|(?:each|every) (?:single )?(?:item|product|line|thing))`;
register(lastDocument, {
  refund: phrase`(?:please |just )?(?:go ahead and )?(?:return|refund) ${everyLine}(?: listed| shown| recorded)? (?:on|from|in) @(?: fully| in full|,? all of (?:it|them))?(?:,? no questions(?: asked)?)?`,
});
register(lastDocument, {
  refund: phrase`(?:run through|review|check) @ and (?:sort out|prepare|start) a (?:full|complete) refund for ${everyLine}(?:,? just (?:like it shows|as shown) on the receipt)?`,
});
register(wholeTarget, {
  refund: phrase`(?:run through|review|check) ${entireBasket} (?:on|from|in) @ and ${wholeAction} for (?:each one|every one|each item|all of them)`,
});
const repeatedRefund = phrase`^${opener}(?:${byBill}|${byBuyer})(?: ?[\u2014\u2013-] ?|, |[.] )(?:so )?${fullInstruction}$`;

// Print order can differ from checkout order. Date filters apply to reads only.
const printedTarget =
  /(?:last|latest|most recent) (?:printed (?:sales? )?(?:receipt|bill|invoice)|(?:sales? )?(?:receipt|bill|invoice) (?:that was |was )?printed)/;
const printedLookup = phrase`^(?:the |our )?${printedTarget}(?: (today|yesterday|(?:this|last) (?:week|month|year)))?(?:,? please)?[?.!]*$`;
const refundVerb =
  /(?:(?:prepare|process|start|issue) (?:a )?(?:(full|complete) )?(?:refund|return) (?:for|of)|refund|return)/;
const refundPrinted = phrase`^(?:(?:can|could|would) you )?(?:please )?${refundVerb} (?:(${goods}) (?:on|from|in) )?(?:the |our )?${printedTarget}(?:,? please)?[.!?]*$`;
// A review request can select a whole basket, never confirm it.
register(spanishSlip, {
  refund:
    /¿?(?:(?:puedes|podrías) )?(?:preparar|tramitar|prepara) (?:la|una) devolución (?:completa|total) de todos los (?:productos|artículos) del @(?: para revisión)?/,
});
register(/última (?:venda|nota fiscal)/, {
  refund:
    /(?:(?:você )?(?:pode|poderia) )?(?:preparar|preparar para análise|prepare) (?:a|uma) devolução (?:completa|integral) de todos os (?:itens|produtos) da @(?: para análise)?/,
});
register(/(?:सबसे नवीनतम|नवीनतम|आखिरी|पिछली) (?:बिक्री )?(?:रसीद|बिल)/, {
  refund:
    /@ (?:से|के) (?:सभी सामानों|सारे सामान|सभी वस्तुओं) की (?:पूर्ण|पूरी) वापसी (?:की तैयारी कर सकते हैं|तैयार करें|तैयार करो)/,
});
register(/(?:கடைசி|கடந்த) (?:விற்பனை )?(?:ரசீத்தில்|பில்லில்)/, {
  refund:
    /@ உள்ள (?:அனைத்து|எல்லா) பொருட்களையும் (?:திரும்ப அளிக்கத்|திருப்பிக் கொடுக்கத்) (?:தயாராக்க முடியுமா|தயார் செய்ய முடியுமா|தயாராக்குங்கள்)/,
});
register(/(?:கடைசியாக செய்த|கடைசி|சமீபத்திய) விற்பனையின்/, {
  view: /@ (?:முழு )?விவரங்களைக்? (?:காட்ட முடியுமா|காட்டு|காட்டுங்கள்)/,
});
// Keep the whole target and requested action together. A review suffix
// may accompany a full return, but never overrides an item restriction.
register(wholeTarget, {
  view: openBill,
  editor: phrase`${openBill}[.?!,] (?:i think )?there(?:'s| is) (?:a mistake|an error|a typo)(?: in it| on it)?`,
  refund: phrase`${returnIntro}${wholeAction} (?:of|for) ${entireBasket} (?:from|on|in) @[.?!,] (?:i |we )?(?:just )?(?:want|need) to (?:review|check) it`,
});
register(/(?:सबसे )?(?:आखिरी|पिछली) (?:बिल|रसीद)/, {
  refund:
    /@ (?:में लगे|के) (?:सारे|सभी) (?:सामान|आइटम) की (?:पूरी|पूर्ण) वापसी करनी है(?:,? उसे (?:रिव्यू|समीक्षा) के लिए तैयार कर दो)?/u,
});
register(/(?:கடைசி|கடந்த) (?:ரசீத்ல|ரசீதில்|பில்லில்)/, {
  refund:
    /@ (?:இருந்த|உள்ள) (?:எல்லா|அனைத்து) (?:பொருளையும்|பொருட்களையும்) (?:திரும்ப கொடுக்க|திருப்பி தர) தயார் (?:பண்ணுங்க|செய்யுங்கள்)(?:,? ரிவ்யூ பண்ண சொல்லி இருக்காங்க)?/u,
});
register(/(?:கடைசி|கடந்த) (?:சேல்ஸ்ல|விற்பனையில்|பில்லில்)/, {
  editor: /@ (?:ஒரு )?(?:தவறு|பிழை) இருக்கு,? அதை சரி பண்ண திறந்து (?:வைக்க|காட்ட) முடியுமா/u,
});
register(/última (?:venda|nota fiscal)/, {
  refund:
    /(?:(?:pronto,? )?vamos |como faço (?:pra|para) |preciso |quero )?devolver tudo da @ (?:pra|para) (?:revisar|análise)/u,
  editor:
    /(?:preciso |quero |pode )?abrir a @ (?:pra|para) corrigir (?:um|o) erro(?:,? como faço)?/u,
});
register(/última (?:venta|factura)/, {
  refund:
    /(?:necesito |quiero )?devolver todo (?:lo )?de la @ para revisión(?:,? ¿me ayudas(?: con eso)?)?/u,
});
register(/(?:आखिरी|पिछली|नवीनतम) (?:रसीद|बिल)/, {
  refund:
    /@ (?:का|के) (?:सारा सामान|सारे आइटम|सभी सामान) (?:वापसी|वापस) करके (?:रिव्यू|समीक्षा) के लिए तैयार (?:कर दो|करें)/u,
});
register(/(?:அந்தக் )?(?:கடைசி|கடந்த) (?:ரசீதுல|ரசீத்ல|பில்லில்)/, {
  refund:
    /@ (?:இருக்கற|உள்ள|இருந்த) (?:எல்லா|அனைத்து) (?:பொருளையும்|பொருட்களையும்) திரும்ப (?:வாங்கிட்டு|வாங்கி),? (?:ரிட்டர்ன்|ரீஃபண்ட்) (?:செய்யணும்|செய்ய வேண்டும்)(?:,? ரெடி பண்ணலாமா)?/u,
});
register(/(?:கடைசில|கடைசியாக) (?:நாம |நாம் )?கொடுத்த (?:ரசீது|பில்)/, {
  view: /@ (?:என்ன சொல்லுது,? )?(?:அதன் )?(?:விவரம்|விவரங்கள்) (?:காட்டுங்க|காட்டு|காட்டுங்கள்)/u,
});
register(/última (?:venta|factura)/, {
  refund:
    /¿?(?:prepara|preparar|tramita) (?:la|una) devolución (?:completa|total) de (?:todo lo|todos los artículos) de la @/u,
});
// Keep requests to open a correction separate from detail lookups. A
// pronoun may refer back to the same sale, but never discard a qualifier.
register(/(?:última venda|venda mais recente)/, {
  view: /(?:(?:pode|poderia) (?:me )?)?(?:mostrar|exibir) (?:os )?detalhes da @/u,
  editor:
    /(?:(?:posso|pode|poderia|quero) )?abrir a @ (?:para|pra) corrigir (?:um|o) erro(?: nela)?/u,
});
register(/(?:última venta|venta más reciente)/, {
  view: /¿?(?:(?:puedes|podrías) )?(?:mostrar(?:me)?|ver) (?:los )?detalles de la @/u,
  editor:
    /¿?(?:(?:puedes|podrías|puedo|quiero) )?abrir la @ para corregir (?:un|el) error(?: en ella)?/u,
});
register(/(?:सबसे हाल की|नवीनतम|पिछली) बिक्री/u, {
  view: /@ का विवरण (?:दिखाएं|दिखाएँ|दिखाओ|दिखाइए)/u,
  editor: /@ में (?:कोई |एक )?(?:त्रुटि|गलती) सुधारने के लिए (?:खोल सकते हैं|खोलें|खोलो)/u,
});
register(/(?:கடைசி|கடைசியாக செய்த) விற்பனை/u, {
  editor:
    /@யில் உள்ள (?:தவறை|பிழையை) (?:திருத்த|சரிசெய்ய) (?:அதை )?(?:திறக்க முடியுமா|திறக்கவும்)/u,
});
// A request to void a receipt does not authorize a refund. Resolve only
// complete, outlet-relative references and let the user choose the next step.
const latestSpanishReceipt =
  /(?:la última (?:venta|factura)|el último (?:ticket|recibo|comprobante))/;
register(latestSpanishReceipt, {
  clarifyVoid:
    /¿?(?:(?:puedes|podrías|quiero|necesito) )?(?:anular?|cancelar?) (?:por completo )?(?:todos los (?:artículos|productos) de |todo (?:lo )?de |toda |todo )?@(?: para (?:revisión|revisar(?:la|lo|los)?))?/u,
  view: /(?:ver|mostrar|muéstrame) @/u,
  refund: /(?:prepara|preparar) (?:la |una )?devolución (?:completa|total) de @ para revisión/u,
});
function printedReturn(question) {
  const match = refundPrinted.exec(question.trim().toLowerCase().replace(/\s+/gu, ' '));
  if (match) return { field: 'return', printed: true, selectAll: !!(match[1] || match[2]) };
}

function operation(question) {
  let text = question
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .replace(/[.!?।]+$/u, '')
    .trimEnd();
  for (const intro of introductions) {
    if (intro.test(text)) {
      text = text.replace(intro, '');
      break;
    }
  }
  text = require('./ai-assist-request-prefix').strip(text);
  // Resolve the party before matching a generic invoice as a sale.
  if (purchaseRefundScope(text)) return undefined;
  if (repeatedRefund.test(text)) return 'refund';
  // Only fold a second request when it repeats the same latest-record
  // detail lookup. Dates, customer names and a second action stay intact.
  const repeatView =
    /^(.+?)[.?!] (?:it(?:'s| is) now past (?:morning|noon),? and )?(?:i(?:'d| would) like to see|show me|please show|i need) (?:the )?(?:full |complete )?(?:breakdown|details) of (?:the )?(?:latest|last|most recent) (?:transaction|sale|receipt|bill)$/.exec(
      text
    );
  const lookup = (repeatView ? repeatView[1] : text)
    .replace(
      /^(?:(?:hey|hi|hello)[, ]+)?(?:can|could|would) (?:u|you) (?:please )?(show(?: me)?|pull up|bring up|display|get|open) /,
      '$1 '
    )
    .replace(/ (?:like )?(?:right |just )?now$/, '')
    .replace(/^i hope you(?:'re| are) (?:doing )?well\s*[,!\u2014.\u2013-]\s*/u, '');
  return patterns.find(([kind, pattern, reference]) => {
    if (repeatView && kind !== 'view') return false;
    const candidate = kind === 'view' ? lookup : text;
    return reference.test(candidate) && pattern.test(candidate);
  })?.[0];
}

const { conversational } = require('./ai-assist-request-prefix');
module.exports = {
  purchaseRefundScope,
  operation: conversational(operation),
  hasTarget,
  printedLookup,
  printedReturn: conversational(printedReturn),
};
