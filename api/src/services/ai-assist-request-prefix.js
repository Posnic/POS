'use strict';

// Remove only a closed set of conversational lead-ins from normalized
// text. Do not skip arbitrary clauses, negations, names or conditions.
// Callers must still validate the entire remaining request.
function strip(text) {
  return text
    .replace(/^(?:hey(?: there)?|hi|hello)[, ]+/u, '')
    .replace(
      /^just so (?:we(?:['’]re| are)|i(?:['’]m| am)) (?:clear|straight)[, :\u2013\u2014-]+/u,
      ''
    )
    .replace(/^(?:(?:i|we)(?:['’]ll| will)? )?(?:just )?need (?:you|ya) to /u, '');
}

// A second pass is allowed only for complete, anchored recognizers. Never
// send the shorter form to a provider, persist it or use it as permission.
// One greeting, one aside and one courtesy per turn. Punctuation delimits
// asides so "quick question about yesterday" never loses the date.
const greeting =
  /^(?:hey(?: there| man)?|hi|hello|good (?:morning|evening|afternoon)|bonjour|salut|tiens|oye|olha|hola|buenas|olá|oi|hallo|guten (?:morgen|tag|abend)|namaste|नमस्ते|हैलो|हेलो|வணக்கம்)[,!: \u2014\u2013-]+/u;
const aside =
  /^(?:um+|uh+|just (?:checking|wondering|got word|a sec(?:ond)?|need a quick (?:number|figure))|(?:just )?(?:a )?quick (?:question|one|thing)|(?:just )?out of curiosity|one (?:moment|second)|excuse me|disculpa|una pregunta|un momento|au fait|petite question|un instant|só um (?:momento|instante)|uma pergunta|kurze frage|einen moment|(?:na )?klar,? hier ?|ek (?:minute|second|baat)|एक मिनट|ஒரு நிமிடம்)[,!:?\u2014\u2013-]+ */u;
const courtesy =
  /^(?:please|kindly|por favor|s['’]il (?:te|vous) plaît|bitte|कृपया|தயவுசெய்து)[, :\u2014\u2013-]+/u;
const closing =
  /,? (?:please|por favor|s['’]il (?:te|vous) plaît|bitte|thanks|thank you|gracias|merci|danke|obrigad[oa]|धन्यवाद|நன்றி)$/u;
// A request for information may introduce a measure, never an action.
// Only callers that parse a complete report may consume these phrases.
const inquiry =
  /^(?:(?:can|could|would) (?:you|ya) (?:please )?(?:let (?:me|us) know|tell (?:me|us))|(?:peux|pourrais)-tu (?:me|nous) dire|(?:pouvez|pourriez)-vous (?:me|nous) dire)[, :\u2014\u2013-]+/u;
// Dictation can append a second punctuation mark after a spoken tag.
// Only peel off comma-delimited courtesy tags, keeping dates, people,
// location and conditional clauses in the text for scope validation.
const spokenTag =
  /, (?:porfa|pues|che|oye|vale|a ver|eh|¿sí|mesmo|hein|né|então|tudo bem|sim|pode ser|pode)$/u;
function conversationalBody(question) {
  return question
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[.!?। ]+$/u, '')
    .trimEnd()
    .replace(greeting, '')
    .replace(aside, '')
    .replace(courtesy, '')
    .replace(spokenTag, '')
    .replace(closing, '')
    .trim();
}
function conversational(recognize, { report = false } = {}) {
  return function recognizeRequest(question) {
    const direct = recognize(question);
    if (direct || typeof question !== 'string') return direct;
    const body = conversationalBody(question);
    const result = body && body !== question ? recognize(body) : direct;
    if (result || !report) return result;
    const measure = body.replace(inquiry, '');
    return measure && measure !== body ? recognize(measure) : result;
  };
}
module.exports = { strip, conversational, conversationalBody };
