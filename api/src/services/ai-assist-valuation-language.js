'use strict';

// Only report labels are translated. Keep catalog values and exact decimal strings intact.
const locales = {
  ta: {
    title: 'சரக்கு மதிப்பு',
    source: 'இந்தக் கிளையின் தற்போதைய இருப்பு',
    columns: [
      'பொருள்',
      'SKU',
      'வகை',
      'இருப்பு',
      'அலகின் கொள்முதல் விலை',
      'கொள்முதல் மதிப்பு',
      'விற்பனை மதிப்பு',
      'நிலை',
    ],
    status: [
      'பகிரப்பட்ட இருப்பு',
      'அளவைச் சரிபார்க்கவும்',
      'எதிர்மறை இருப்பு',
      'செலவைச் சரிபார்க்கவும்',
      'விற்பனை விலையைச் சரிபார்க்கவும்',
      'சேர்க்கப்பட்டது',
    ],
    cost: 'கொள்முதல் மதிப்பு',
    retail: 'விற்பனை மதிப்பு',
    partial: 'பகுதி மதிப்பு',
    excluded: 'விடுபட்ட பொருட்கள்',
    na: 'கிடைக்கவில்லை',
    empty: 'இந்தக் கிளையில் இருப்பைக் கண்காணிக்கும் பொருட்கள் இல்லை.',
    result: (label, value, n, total) =>
      label + ' · ' + value + ' (' + total + ' பொருட்களில் ' + n + ' கணக்கிடப்பட்டன).',
    note: 'தற்போதைய இருப்பு × அலகின் விலை. ஒவ்வொரு பொருளுக்கும் தொகை முழுமையாக்கப்படுகிறது. பகிரப்பட்ட, எதிர்மறை மற்றும் தவறான இருப்புகள் சேர்க்கப்படவில்லை. விற்பனை மதிப்புக்கு தள்ளுபடிக்கு முந்தைய நிர்ணய விலை பயன்படுத்தப்படுகிறது.',
    more: (n) =>
      '50 பொருட்கள் காட்டப்படுகின்றன. அனைத்து ' +
      n +
      ' பொருட்களுக்கும் CSV கோப்பைப் பதிவிறக்கவும்.',
    category: 'வகை',
    other: 'பிற வகைகள்',
    positive: 'பூஜ்ஜியத்தை விட அதிகமான மதிப்புகள் மட்டும்.',
    clarify:
      'தற்போதைய கிளையின் அனைத்து பொருட்களுக்கும் அல்லது ஒரு வகைக்கும் மதிப்பைக் கணக்கிடலாம். கொள்முதல் மதிப்பா, விற்பனை மதிப்பா?',
    suggestions: ['தற்போதைய சரக்குகளின் கொள்முதல் மதிப்பு', 'தற்போதைய சரக்குகளின் விற்பனை மதிப்பு'],
  },
  hi: {
    title: 'स्टॉक का मूल्य',
    source: 'इस शाखा का मौजूदा स्टॉक',
    columns: [
      'उत्पाद',
      'SKU',
      'श्रेणी',
      'मात्रा',
      'प्रति इकाई लागत',
      'खरीद लागत',
      'बिक्री मूल्य',
      'स्थिति',
    ],
    status: [
      'साझा स्टॉक',
      'मात्रा जाँचें',
      'ऋणात्मक स्टॉक',
      'लागत जाँचें',
      'बिक्री मूल्य जाँचें',
      'शामिल',
    ],
    cost: 'खरीद लागत',
    retail: 'बिक्री मूल्य',
    partial: 'आंशिक',
    excluded: 'बाहर रखे गए उत्पाद',
    na: 'उपलब्ध नहीं',
    empty: 'इस शाखा में ऐसा कोई सक्रिय उत्पाद नहीं है जिसका स्टॉक ट्रैक किया जाता है।',
    result: (label, value, n, total) =>
      label + ' · ' + value + ' (' + total + ' में से ' + n + ' उत्पाद शामिल)।',
    note: 'मौजूदा मात्रा × इकाई मूल्य। हर उत्पाद की राशि अलग से राउंड की गई है। साझा, ऋणात्मक और अमान्य स्टॉक शामिल नहीं है। बिक्री मूल्य छूट से पहले की तय कीमत पर आधारित है।',
    more: (n) => '50 उत्पाद दिख रहे हैं। सभी ' + n + ' उत्पादों के लिए CSV डाउनलोड करें।',
    category: 'श्रेणी',
    other: 'अन्य श्रेणियाँ',
    positive: 'केवल धनात्मक मूल्य शामिल हैं।',
    clarify:
      'इस शाखा के मौजूदा स्टॉक या किसी एक श्रेणी का मूल्य निकाल सकते हैं। खरीद लागत चाहिए या बिक्री मूल्य?',
    suggestions: ['मौजूदा माल की खरीद लागत', 'मौजूदा माल का बिक्री मूल्य'],
  },
  pt: {
    title: 'Valor do estoque',
    source: 'Estoque atual desta loja',
    columns: [
      'Produto',
      'SKU',
      'Categoria',
      'Quantidade',
      'Custo unitário',
      'Custo de compra',
      'Valor de venda',
      'Situação',
    ],
    status: [
      'Saldo compartilhado',
      'Verificar quantidade',
      'Saldo negativo',
      'Verificar custo',
      'Verificar preço de venda',
      'Incluído',
    ],
    cost: 'Custo de compra',
    retail: 'Valor de venda',
    partial: 'Parcial',
    excluded: 'Produtos excluídos',
    na: 'Indisponível',
    empty: 'Esta loja não tem produtos ativos com controle de estoque.',
    result: (label, value, n, total) =>
      label + ' · ' + value + ' (' + n + ' de ' + total + ' produtos).',
    note: 'Estoque × preço unitário, com arredondamento por produto. Saldos compartilhados, negativos ou inválidos são excluídos. O valor de venda usa preços fixos antes dos descontos.',
    more: (n) => 'Exibindo 50 produtos. Baixe o CSV para ver todos os ' + n + '.',
    category: 'Categoria',
    other: 'Outros',
    positive: 'Somente valores positivos.',
    clarify:
      'Posso avaliar o estoque atual desta loja ou de uma categoria. Quer o custo de compra ou o valor de venda?',
    suggestions: ['Custo de compra do estoque', 'Valor de venda do estoque'],
  },
  es: {
    title: 'Valor del inventario',
    source: 'Inventario actual de esta sucursal',
    columns: [
      'Producto',
      'SKU',
      'Categoría',
      'Existencias',
      'Costo unitario',
      'Costo de compra',
      'Valor de venta',
      'Estado',
    ],
    status: [
      'Saldo compartido',
      'Revisar cantidad',
      'Saldo negativo',
      'Revisar costo',
      'Revisar precio de venta',
      'Incluido',
    ],
    cost: 'Costo de compra',
    retail: 'Valor de venta',
    partial: 'Parcial',
    excluded: 'Productos excluidos',
    na: 'No disponible',
    empty: 'Esta sucursal no tiene productos activos con control de existencias.',
    result: (label, value, n, total) =>
      label + ' · ' + value + ' (' + n + ' de ' + total + ' productos).',
    note: 'Existencias × precio unitario, con redondeo por producto. Se excluyen saldos compartidos, negativos o inválidos. El valor de venta usa precios fijos antes de descuentos.',
    more: (n) => 'Se muestran 50 productos. Descarga el CSV para ver los ' + n + '.',
    category: 'Categoría',
    other: 'Otras categorías',
    positive: 'Solo se muestran valores positivos.',
    clarify:
      'Puedo valorar el inventario actual de esta sucursal o de una categoría. ¿Quieres el costo de compra o el valor de venta?',
    suggestions: ['Costo de compra del inventario', 'Valor de venta del inventario'],
  },
};
function language(question, preference, client) {
  const code =
    preference && preference !== 'auto'
      ? preference
      : /\p{Script=Tamil}/u.test(question)
        ? 'ta'
        : /\p{Script=Devanagari}/u.test(question)
          ? 'hi'
          : /\b(?:do catálogo|sem foto|sem imagem|quais produtos|quais itens|quantidade mínima|fornecedores|estoque|estoques|custo|custos|preço de venda)\b/iu.test(
                question
              )
            ? 'pt'
            : /[¿¡]|\b(?:(?:nivel|punto) mínimo de (?:reabasto|reabastecimiento|reposición)|del catálogo|sin foto|sin imagen|proveedores|recibimos|recibieron|inventario|existencias|mercancía|valor de venta|precio de venta|al costo|categoría|categorías|de compra)\b/iu.test(
                  question
                )
              ? 'es'
              : client?.surface === 'mobile' && typeof client.locale === 'string'
                ? client.locale.toLowerCase().split(/[-_]/)[0]
                : 'en';
  return Object.hasOwn(locales, code) ? code : 'en';
}
function labels(code) {
  return typeof code === 'string' && Object.hasOwn(locales, code) ? locales[code] : null;
}
module.exports = { language, labels };
