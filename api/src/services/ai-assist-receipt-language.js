'use strict';

// Bind an operation to a complete, unqualified reference. Never strip unknown
// words here. They could identify an outlet, a product, a date or an exception.
const patterns = [];
function register(target, operations) {
  for (const [operation, phrase] of Object.entries(operations)) {
    patterns.push([operation, new RegExp('^' + phrase.source.replace('@', target.source) + '$', 'u')]);
  }
}

register(/(?:the )?(?:last|latest|previous|most recent|newest) (?:sales? receipt|receipt|bill|invoice|transaction|checkout|sale)/, {
  view: /(?:please )?(?:show(?: me)?|open|pull up|bring up|display|get) @(?: that was rung (?:up|through))?,? with (?:everything on it|(?:all )?(?:the )?(?:item |sale )?details)/,
  refund: /(?:please )?(?:do|prepare|issue|start|process) (?:a )?(?:full|complete) (?:refund|return|reimbursement) (?:for|of|on) (?:(?:everything|all (?:the )?(?:items|goods|products)) (?:(?:listed|bought|purchased) )?(?:on|from) )?@/,
});
register(/(?:सबसे हाल (?:के|की)|सबसे हालिया|सबसे ताज़?ा|पिछली|आखिरी) (?:बिक्री (?:की )?)?(?:रसीद|बिल)/, {
  view: /@(?: (?:के|का) (?:पूरा )?(?:विवरण|ब्योरा))? (?:दिखाओ|दिखाएं|दिखाएँ)/,
  editor: /@ को (?:गलती )?सुधारने के लिए (?:खोलो|खोलें)/,
  refund: /@ (?:पर|के) सभी (?:आइटम|उत्पादों) के लिए (?:पूरा|पूर्ण) रिफंड (?:तैयार )?(?:करो|करें)/,
});
register(/(?:sabse )?(?:latest|last|recent|pichle) (?:sales? )?(?:receipt|bill|invoice)/, {
  view: /@ (?:dikhao|dikha do)(?: (?:uske )?(?:saare|sare|sabhi) details ke saath)?/,
  refund: /(?:sabhi|saare|sare) (?:items|cheezein|products) @ ki (?:full|puri) wapas karne ke liye (?:taiyaar|tayyar|taiyar) karo/,
});
register(/(?:கடைசி|முந்தைய|சமீபத்திய) (?:விற்பனை )?(?:ரசீதில்|ரசீட்டில்|பில்லில்)/, {
  refund: /@ (?:உள்ள )?(?:அனைத்து|எல்லா) பொருட்களுக்கும் முழு (?:திரும்ப செலுத்துதலை|திருப்பிச் செலுத்தலை|ரீஃபண்ட்) தயார் (?:செய்யுங்க|செய்யவும்)/,
});
register(/(?:dernier (?:ticket(?: de caisse)?|reçu)|(?:ticket(?: de caisse)?|reçu) le plus récent)/, {
  view: /(?:affiche|montre|ouvrez|ouvre) le @(?: avec (?:tous )?les détails)?/,
  refund: /(?:prépare|effectue|préparez) (?:un |le )?remboursement (?:complet|intégral) (?:pour tous les articles |de tous les produits )?du @/,
});
register(/(?:letzten|neuesten) (?:kassenzettel|kassenbon|verkauf)/, {
  view: /(?:zeig|zeige|öffne) (?:mir )?den @(?: mit (?:allen )?details)?/,
  editor: /öffne (?:mir )?den @,? um (?:einen|den) fehler zu korrigieren/,
  refund: /(?:erstelle|veranlasse) eine (?:volle|vollständige) (?:rückbuchung|rückerstattung) für alle artikel des @s/,
});
register(/último (?:comprovante|recibo|cupom fiscal)(?: de venda| registrado| emitido)?/, {
  view: /(?:mostra|mostre|exiba|abre|abra) o @(?: com (?:todos )?os detalhes)?/,
  editor: /(?:abre|abra) o @ para (?:eu )?corrigir (?:um|o) erro/,
  refund: /(?:prepara|prepare|processe) (?:o |um )?(?:estorno|reembolso) (?:completo|integral) de todos os (?:itens|produtos) do @/,
});

function operation(question) {
  const text = question.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ').replace(/[.!?।]+$/u, '');
  return patterns.find(([, pattern]) => pattern.test(text))?.[0];
}

module.exports = { operation };
