'use strict';

// Remove only a closed set of conversational lead-ins from normalized
// text. Do not skip arbitrary clauses, negations, names or conditions.
// Callers must still validate the entire remaining request.
function strip(text) {
  return text
    .replace(/^(?:hey(?: there)?|hi|hello)[, ]+/u,'')
    .replace(/^just so (?:we(?:['’]re| are)|i(?:['’]m| am)) (?:clear|straight)[, :–—-]+/u,'')
    .replace(/^(?:(?:i|we)(?:['’]ll| will)? )?(?:just )?need (?:you|ya) to /u,'');
}

// A second pass is allowed only for complete, anchored recognizers. Never
// send the shorter form to a provider, persist it or use it as permission.
// One greeting, one aside and one courtesy per turn. Punctuation delimits
// asides so "quick question about yesterday" never loses the date.
const greeting=/^(?:hey(?: there)?|hi|hello|good (?:morning|evening|afternoon)|bonjour|salut|tiens|oye|olha|hola|buenas|olá|oi|hallo|guten (?:morgen|tag|abend)|namaste|नमस्ते|வணக்கம்)[,!: —–-]+/u;
const aside=/^(?:just (?:checking|wondering|got word|a sec(?:ond)?|need a quick (?:number|figure))|(?:just )?(?:a )?quick (?:question|one|thing)|(?:just )?out of curiosity|one (?:moment|second)|excuse me|disculpa|una pregunta|un momento|petite question|un instant|só um (?:momento|instante)|uma pergunta|kurze frage|einen moment|ek (?:minute|second|baat)|एक मिनट|ஒரு நிமிடம்)[,!:?—–-]+ */u;
const courtesy=/^(?:please|kindly|por favor|s['’]il (?:te|vous) plaît|bitte|कृपया|தயவுசெய்து)[, :—–-]+/u;
const closing=/,? (?:please|por favor|s['’]il (?:te|vous) plaît|bitte|thanks|thank you|gracias|merci|danke|obrigad[oa]|धन्यवाद|நன்றி)$/u;
function conversational(recognize) {
  return function recognizeRequest(question) {
    const direct=recognize(question);
    if (direct || typeof question!=='string') return direct;
    const text=question.normalize('NFC').toLowerCase().trim().replace(/\s+/gu,' ').replace(/[.!?।]+$/u,'').trimEnd();
    const body=text.replace(greeting,'').replace(aside,'').replace(courtesy,'').replace(closing,'').trim();
    return body && body!==text ? recognize(body) : direct;
  };
}
module.exports={strip,conversational};
