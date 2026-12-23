'use strict';

// Display preference only: never infer branch, currency or tax settings from it.
const LANGUAGES =
  'en ar bg bn bs cs da de el es et fa fi fr ga gu he hi hr hu id is it ja kn ko lt lv mk ml mr ms mt nb ne nl pa pl pt ro ru si sk sl sq sr sv sw ta te th tl tr uk ur vi zh-CN zh-TW'.split(
    ' '
  );
const codes = new Map(LANGUAGES.map((code) => [code.toLowerCase(), code]));

function shadowLanguage(claims, actor) {
  if (actor !== 'owner' || typeof claims.language !== 'string') return '';
  const code = claims.language.toLowerCase();
  return codes.get(code === 'no' ? 'nb' : code) || '';
}

module.exports = { shadowLanguage, LANGUAGES };
