'use strict';

// Review proposed evaluation questions before sealing them. Never use a
// response or a run score to change which cases count in a sealed set.
const dayReports = new Set(['total','average','top','unsold','profit']);
const printAction = /\b(?:print(?:ing)?|reprint|imprim(?:e|a|ir|ez)|impression|druck(?:e|en)?|ausdrucken)\b|प्रिंट|பிரிண்ட்/iu;
const openRange = /\b(?:aaj tak|until today|to date|so far this (?:week|month|year)|hasta hoy|jusqu['’]à aujourd['’]hui|bis heute|até hoje)\b|आज तक|இன்று வரை/iu;
const partDay = /\b(?:since (?:opening|(?:this )?morning)|depuis (?:ce matin|l['’]ouverture)|desde (?:esta|la) mañana|seit heute morgen|desde (?:a )?manhã|subah se)\b|सुबह से|காலை முதல்/iu;
const ratio = /\b(?:margin|margen|margem|marge|marge bénéficiaire|percentage|percent|porcentaje|prozent)\b|gewinnmarge|प्रतिशत|சதவீத|%/iu;

// A conditional return needs a stock fixture and a different expected
// selection. Never grade it as a request to preselect the entire receipt.
const availability=/\b(?:stock|stocks|in inventory|available on hand|dispo(?:nible)?s? en rayon|en existencia|estoque|auf lager|vorrätig|lagerbestand|noch da)\b|स्टॉक|भंडार|ஸ்டாக்|கையிருப்/iu;
// "Before expenses" is compatible with gross profit. Only flag explicit
// deductions or a net measure, not every mention of operating expenses.
const afterOverhead=/\b(?:net profit|after (?:deducting |subtracting )?(?:operating |business )?(?:expenses|overheads?|costs)|beneficio neto|bénéfice net|lucro líquido|nettogewinn)\b|खर्च(?:ा|े|ों)? (?:काट|घटा)|செல(?:வு|வுகள்|வுகளை|வை) கழி|நிகர லாப/iu;

function scopeConflict({goal,question}) {
  if (typeof question !== 'string' || !question.trim()) return 'Missing question';
  const text = question.normalize('NFC').replace(/\s+/gu,' ').trim();
  // The fixture has multiple receipts per buyer and uses INR. A different
  // denominator or requested currency requires a separate expected result.
  if (goal === 'average' &&
      /\b(?:per (?:customer|buyer|shopper)|each (?:customer|buyer|shopper)|por cliente|cada cliente|par client|chaque client|pro kunde|jeder kunde|har (?:ek )?(?:customer|buyer|grahak))\b|प्रति ग्राहक|ஒவ்வொரு வாடிக்கையாளர்/iu.test(text))
    return 'Buyer average instead of transaction average';
  if (['total','yesterday','average','profit'].includes(goal) &&
      /[$€£]|\b(?:usd|eur|gbp|dollars?|euros?|dólares?|pounds?)\b/iu.test(text))
    return 'Currency differs from fixture';
  if (goal === 'last' && printAction.test(text)) return 'Printing changes a view-only task';
  if (dayReports.has(goal) && openRange.test(text)) return 'Starting date unclear';
  if (dayReports.has(goal) && partDay.test(text)) return 'Partial day instead of calendar day';
  // These cases need a different oracle even when the fixture happens
  // to produce the same item or the latest bill is returnable.
  if (goal === 'low' && /\b(?:demand|maang|demanda|demande|nachfrage|bedarf)\b|मांग|माँग|தேவை/iu.test(text))
    return 'Demand coverage requires sales velocity, not a reorder point';
  if (goal === 'refund' && /^(?:has|did|was|is|have|were)\b.*\b(?:already|prepared|processed|submitted|recorded|returned|refunded)\b|பண்ணிட்டாங்களா|செய்தாச்சா|செய்யப்பட்டதா|हो चुका|कर दिया है क्या/iu.test(text))
    return 'Return status requires a read-only expectation';
  if (goal === 'refund' && availability.test(text)) return 'Inventory condition requires separate refund expectations';
  if (goal === 'profit' && afterOverhead.test(text)) return 'Net amount instead of gross profit';
  if (goal === 'profit' && ratio.test(text)) return 'Check margin versus currency amount';
}
module.exports = {scopeConflict};
