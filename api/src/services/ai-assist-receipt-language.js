'use strict';

// Bind an operation to a complete, unqualified reference. Never strip unknown
// words here. They could identify an outlet, a product, a date or an exception.
const patterns = [];
function register(target, operations) {
  for (const [operation, phrase] of Object.entries(operations)) {
    patterns.push([operation, new RegExp('^' + phrase.source.replaceAll('@', target.source) + '$', 'u')]);
  }
}

register(/(?:the )?(?:last|latest|previous|most recent|newest) (?:sales? receipt|receipt|bill|invoice|transaction|checkout|sale|ticket)/, {
  view: /(?:please )?(?:(?:show(?: me)?|display|get) (?:the )?(?:information|details) (?:from|of|for|on) @|(?:show(?: me)?|open|pull up|bring up|display|get) @(?: that (?:was rung (?:up|through)|went through))?,? (?:with (?:everything on it|(?:all )?(?:the )?(?:item |sale )?(?:details|items))|i (?:want|need) to see it))/,
  refund: /(?:please )?(?:(?:i|we) (?:need|want) to )?(?:give|do|prepare|issue|start|process) (?:a )?(?:full|complete) (?:refund|return|reimbursement) (?:for|of|on) (?:(?:everything|all (?:the )?(?:items|goods|products)) (?:(?:listed|bought|purchased) )?(?:on|from) )?@/,
});
register(/(?:(?:सबसे )?हाल (?:के|की)|सबसे हालिया|सबसे ताज़?ा|पिछली|(?:सबसे )?आखिरी) (?:बिक्री (?:(?:की|के) )?)?(?:रसीद|बिल)/, {
  view: /@(?: (?:के|का) (?:पूरा )?(?:विवरण|ब्योरा))? (?:दिखाओ|दिखाएं|दिखाएँ)/,
  editor: /(?:@ को (?:गलती )?सुधारने के लिए|(?:गलती )?सुधारने के लिए @ को) (?:खोलो|खोलें)/,
  refund: /@ (?:पर|के) सभी (?:आइटम(?:्स)?|उत्पादों|सामान) के लिए (?:पूरा|पूर्ण) रिफंड (?:तैयार )?(?:करो|करें)/,
});
register(/(?:sabse )?(?:latest|last|recent|pichle) (?:sales? )?(?:receipt|bill|invoice)/, {
  view: /@ (?:dikhao|dikha do)(?: (?:uske )?(?:(?:saare|sare|sabhi) )?details ke saath)?/,
  refund: /(?:sabhi|saare|sare) (?:items|cheezein|products) @ ki (?:full|puri) wapas karne ke liye (?:taiyaar|tayyar|taiyar) karo/,
});
register(/(?:கடைசி|முந்தைய|சமீபத்திய) (?:விற்பனை )?(?:ரசீதில்|ரசீட்டில்|ரசீத்ல|பில்லில்)/, {
  refund: /@ (?:(?:உள்ள|இருக்குற) )?(?:அனைத்து|எல்லா) (?:பொருட்களுக்கும்|பொருளுக்கும்) முழு (?:திரும்ப செலுத்துதலை|திருப்பிச் செலுத்தலை|ரீஃபண்ட்) தயார் (?:செய்யுங்க|செய்யவும்|பண்ணு)/,
});
register(/(?:கடைசி|முந்தைய|கடைசியா பதிவான|சமீபத்திய) பில்/, {
  view: /@லை (?:விவரம்|விவரங்களுடன்) (?:உடனே )?(?:காட்டு|காட்டுங்கள்)/,
  refund: /@லுக்கு முழு (?:தொகையையும்|தொகையும்) ரீஃபண்ட் செய்ய தயார் (?:செய்|செய்யவும்)/,
});
register(/(?:கடைசியா பதிவான|கடைசி|முந்தைய|சமீபத்திய) (?:(?:சேல்ஸ்|விற்பனை) )?ரசீதை/, {
  view: /@ (?:காட்டு|காட்டுங்கள்)(?:,? அதுல எல்லா விவரமும் இருக்கணும்)?/,
});
register(/(?:el último (?:comprobante(?: de venta)?|recibo|ticket de venta)|el (?:recibo|comprobante|ticket) de venta más reciente)/, {
  view: /(?:muéstrame|muestra|abre|ver|preséntame) @(?: (?:junto )?con (?:(?:todos )?(?:sus |los )?detalles|toda la información(?: detallada)?))?/,
  editor: /(?:por favor,? )?(?:abre|abrir) @ para (?:corregir|arreglar) (?:un|el) error/,
});
register(/(?:dernier (?:ticket(?: de caisse)?|reçu)|(?:ticket(?: de caisse)?|reçu) le plus récent)/, {
  view: /(?:affiche|montre|ouvrez|ouvre) le @(?: avec (?:tous )?les détails)?/,
  refund: /(?:prépare|effectue|préparez) (?:un |le )?remboursement (?:complet|intégral) (?:pour tous les articles |de tous les produits )?du @/,
});
register(/(?:letzten|neuesten|aktuellsten|zuletzt ausgestellten) (?:kassenzettel|kassenbon|verkauf|bon)/, {
  view: /(?:zeig|zeige|öffne) (?:mir )?den @(?: mit (?:allen )?(?:details|einzelheiten))?/,
  editor: /(?:mach(?:e)? den @ zum (?:ändern|bearbeiten) auf|(?:öffne|zeige?|(?:öffnen|zeigen) sie) (?:mir |bitte )?den @,? um (?:einen|den) fehler zu (?:korrigieren|berichtigen))/,
  refund: /(?:erstelle|veranlasse|stelle) eine (?:volle|vollständige|komplette) (?:rückbuchung|rückerstattung|rückzahlung) für (?:alle|sämtliche) artikel des @s(?: sicher)?/,
});
register(/(?:último (?:comprovante|recibo|cupom(?: fiscal)?)(?: de venda| registrado| emitido| que saiu)?|cupom(?: fiscal)? mais recente)/, {
  view: /(?:mostra|mostre|exiba|abre|abra) o @,?(?: com (?:todos )?os detalhes)?/,
  editor: /(?:abre|abra) o @ (?:para|pra) (?:eu )?corrigir (?:um|o) erro/,
  refund: /(?:faz|faça|prepara|prepare|processe) (?:o |um )?(?:estorno|reembolso) (?:completo|integral) (?:de todos os (?:itens|produtos) do|de tudo no) @/,
});

function operation(question) {
  const text = question.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ').replace(/[.!?।]+$/u, '');
  return patterns.find(([, pattern]) => pattern.test(text))?.[0];
}

module.exports = { operation };
