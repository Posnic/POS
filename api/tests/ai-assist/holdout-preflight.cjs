'use strict';

// Review proposed evaluation questions before sealing them. Never use a
// response or a run score to change which cases count in a sealed set.
const dayReports = new Set(['total','average','top','unsold','profit']);
const printAction = /\b(?:print(?:ing)?|reprint|imprim(?:e|a|ir|ez)|impression|druck(?:e|en)?|ausdrucken)\b|प्रिंट|பிரிண்ட்/iu;
const openRange = /\b(?:aaj tak|until today|to date|so far this (?:week|month|year)|hasta hoy|jusqu['’]à aujourd['’]hui|bis heute|até hoje)\b|आज तक|இன்று வரை/iu;
const partDay = /\b(?:since (?:opening|(?:this )?morning)|depuis (?:ce matin|l['’]ouverture)|desde (?:esta|la) mañana|seit heute morgen|desde (?:a )?manhã|subah se)\b|सुबह से|காலை முதல்/iu;
const ratio = /\b(?:margin|margen|margem|marge|marge bénéficiaire|percentage|percent|porcentaje|prozent)\b|gewinnmarge|प्रतिशत|சதவீத|%/iu;

function scopeConflict({goal,question}) {
  if (typeof question !== 'string' || !question.trim()) return 'Missing question';
  const text = question.normalize('NFC').replace(/\s+/gu,' ').trim();
  if (goal === 'last' && printAction.test(text)) return 'Printing changes a view-only task';
  if (dayReports.has(goal) && openRange.test(text)) return 'Starting date unclear';
  if (dayReports.has(goal) && partDay.test(text)) return 'Partial day instead of calendar day';
  if (goal === 'profit' && ratio.test(text)) return 'Check margin versus currency amount';
}
module.exports = {scopeConflict};
