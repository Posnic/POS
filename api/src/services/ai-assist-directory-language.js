'use strict';

// Only whole directory requests qualify. Never discard location names,
// time ranges, employee attributes or a second instruction.
const { conversationalBody } = require('./ai-assist-request-prefix');
function normalize(question) {
  return conversationalBody(question)
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^¿\s*/u, '')
    .replace(/[?.!।]+$/u, '')
    .trim();
}

// A roster is a plan. Only explicit timecard language requests actual attendance.
exports.staffWindow = (question) => {
  const text = normalize(question).toLowerCase();
  // Without a time qualifier, an existing directory request such as
  // "who is rostered at this outlet" means everyone assigned there.
  if (exports.employeeList(question)) return;
  const local = text.replace(
    / (?:here|(?:at|in|for) (?:our|this|the current) (?:shop|store|outlet|branch))(?= (?:right now|now|today)$|$)/,
    ''
  );
  if (
    /^(?:compare|match|check) (?:the |our )?(?:current |staff )?(?:roster|schedule|scheduled shifts) (?:with|against|and|to) (?:the |our )?(?:open time ?cards|clock[ -]?ins)(?: right now| now)?$/.test(
      local
    )
  )
    return 'coverage';
  if (
    /^(?:(?:which|what) (?:scheduled|rostered) (?:employees|staff) (?:have no open|are without an open) time ?cards?|who(?:['’]s| is) (?:scheduled|rostered)(?: right now| now)? (?:without an open time ?card|but (?:is )?not clocked in)|(?:show|list)(?: me)? (?:scheduled|rostered) (?:staff|employees) without (?:an open time ?card|open time ?cards))(?: right now| now)?$/.test(
      local
    )
  )
    return 'missing';
  if (
    /^(?:who(?:['’]s| is| are)(?: currently)? clocked in|(?:list|show)(?: me)? (?:all )?(?:clocked[ -]in (?:employees|staff)|open timecards))(?: right now| now)?$/.test(
      local
    )
  )
    return 'clocked';
  if (
    /^(?:who(?:['’]s| is| are)(?: currently)? (?:rostered(?: in)?|scheduled)|(?:show|list)(?: me)? (?:the |our )?(?:staff )?(?:roster|scheduled shifts))(?: right now| now| today)?$/.test(
      local
    )
  )
    return local.endsWith(' today') ? 'day' : 'planned';
  if (/^(?:show|list)(?: me)? today['’]s (?:staff )?(?:roster|scheduled shifts)$/.test(local))
    return 'day';
};

exports.staffChange = (question) => {
  const text = normalize(question).toLowerCase();
  if (
    /^(?:only|show(?: me)?(?: only)?|what about) (?:those|people|staff) (?:without (?:an open time ?card|open time ?cards)|not clocked in)$/.test(
      text
    )
  )
    return 'missing';
  if (/^(?:show|list)(?: me)? everyone (?:scheduled|rostered) (?:right )?now$/.test(text))
    return 'coverage';
};

const branches = [
  /^(?:how many (?:active )?(?:branches|outlets|locations|stores|shops)(?: (?:are there(?: in (?:our|this|the|my) (?:whole |entire )?(?:business|company|chain|setup|network))?|do we have|can i access|does (?:this|the|our|my) (?:company|business|chain) (?:have|run|operate)))?|(?:what is |what's )?(?:the )?total (?:number of (?:branches|outlets|locations|stores)|(?:branch|outlet|store) count))$/,
  /^(?:e aí,? )?quantas (?:lojas|filiais|unidades)(?: (?:temos|existem|a gente tem|(?:tem|possui) (?:esta|essa|a|nossa) (?:empresa|loja|rede)|(?:esta|essa|a|nossa) (?:empresa|loja|rede) (?:tem|possui)))?(?: ao todo| no total)?(?: agora)?$/,
  /^cuántas (?:sucursales|tiendas|sedes)(?: (?:tenemos|hay|tiene (?:esta|la|nuestra) (?:empresa|tienda|cadena)))?(?: en total)?$/,
  /^(?:(?:(?:इस|हमारे|मेरे) )?(?:व्यवसाय|बिज़नेस|बिजनेस|व्यापारी|दुकानदार|स्टोर|दुकान) (?:के पास|में|की|के) |हमारे पास )?(?:कुल )?कितन[ेी] (?:आउटलेट|शाखाएँ|शाखाएं|ब्रांच)(?: इस (?:व्यापारी|दुकानदार|व्यवसाय) के)?(?: हैं| है)?$/u,
  /^(?:(?:இந்த|எங்கள்|நம்) (?:பிசினஸ்ல|தொழிலுக்கு|தொழில்முறைக்கு|நிறுவனத்தில்|நிறுவனத்திற்கு|கடைக்கு|கடையில்) )?(?:மொத்தம் )?எத்தனை (?:அங்கங்க )?(?:ஸ்டோர்கள்|அவுட்லெட்|அவுட்லெட்ஸ்|அவுட்லெட்டுகள்|ஔட்லெட்டுங்கிறது|ஔட்லெட்டுகள்|கிளைகள்|கடைகள்|அங்காடிகள்)(?: உள்ளன| இருக்கின்றன| இருக்கு)?$/u,
];

const employees = [
  /^(?:me )?(?:lista|liste|mostre) (?:todo mundo|todos) que (?:trabalha|trabalham) (?:aqui )?(?:nessa|nesta) (?:loja|filial)$/,
  /^who(?:['’]s| is| are)(?: all)? (?:rostered|assigned|listed) (?:at|under|in|to) (?:this|our|the current) (?:outlet|branch|store|shop)$/,
  /^इस (?:दुकान|शाखा|स्टोर|आउटलेट) में (?:कार्यरत )?(?:सभी )?कर्मचारियों के नाम (?:क्या|कौन-कौन से) हैं$/u,
  /^(?:இந்த|எங்கள்) (?:ஸ்டோர்ல|அவுட்லெட்ல|கடையில்|கிளையில்) (?:எல்லாரும் )?(?:யாரா|யார்|யாரெல்லாம்) வேலை (?:(?:செஞ்சிட்டு|செய்து) (?:இருக்காங்க|இருக்கிறார்கள்)|பாக்கிறாங்க|பார்க்கிறார்கள்)$/u,
  /^who(?: all)? (?:is|are) (?:rostered|employed|on staff) (?:here|at (?:this|our) (?:store|branch|outlet|shop))$/,
  /^(?:इस (?:दुकान|शाखा|स्टोर|आउटलेट) में )?(?:काम कर रहे )?(?:सभी )?(?:कर्मचारी|स्टाफ) कौन(?:[ -]कौन)? हैं$/u,
  /^(?:இந்த (?:ஔட்லெட்டுல|அவுட்லெட்ல|ஸ்டோர்ல|கடையில்|கிளையில்) (?:இருக்குற|இருக்கிற|உள்ள) )?(?:எல்லா |அனைத்து )?(?:ஊழியர்களும்|பணியாளர்களும்) (?:யாரு(?: யாரு)?|யார்)$/u,
  /^(?:(?:pode|poderia) )?(?:listar|mostrar|liste|mostre|quem são) (?:(?:todos )?(?:os )?(?:funcionários|colaboradores|empregados)|(?:todo )?o pessoal)(?: aqui| daqui)?(?: (?:desta|da|dessa|nessa|nesta) (?:loja|filial|unidade))?$/,
  /^(?:(?:puedes|podrías) )?(?:listar|mostrar|muéstrame|lista|quiénes son)(?: a)?(?: todos)?(?: los)? (?:empleados|trabajadores)(?: (?:que trabajan (?:aquí )?en|(?:aquí )?en|de) (?:esta|la) (?:tienda|sucursal|sede))?$/,
  /^(?:कृपया )?(?:इस (?:आउटलेट|दुकान|शाखा|स्टोर) (?:पर|के|में) )?(?:सभी )?(?:कर्मचारियों|स्टाफ|कर्मचारी)(?: की (?:सूची|लिस्ट))? (?:दिखाओ|दिखाएँ|दिखाएं|दें|बताओ|बताएं)$/u,
  /^(?:(?:இந்த|எங்கள்) (?:கடையில்|அங்காடியில்|கிளையில்)(?: உள்ள)? )?(?:அனைத்து |எல்லா )?(?:ஊழியர்களின்|பணியாளர்களின்) (?:பட்டியல்|பட்டியலை)(?: (?:கொடுக்க|காட்ட|தர) முடியுமா| காட்டு| காட்டுங்கள்)?$/u,
];

exports.branchDirectoryRequest = (question) => {
  const text = normalize(question).replace(
    /^(?:please |can you |could you )*(?:tell me |show me )?/,
    ''
  );
  if (
    /^(?:which|what) (?:branch|outlet|store|location) (?:am i|are we) (?:in|at|using)(?: (?:now|right now|currently))?$/.test(
      text
    ) ||
    /^(?:what is|what's|which is) (?:my|our|the) (?:current|active) (?:branch|outlet|store|location)$/.test(
      text
    )
  )
    return 'current';
  if (
    /^(?:which|what) (?:branches|outlets|stores|locations) (?:can (?:i|we) access|do (?:i|we) have access to)$/.test(
      text
    ) ||
    /^how many (?:active )?(?:branches|outlets|locations|stores) (?:has (?:this|our|my|the) (?:shop|store|business|company)|have we got)$/.test(
      text
    )
  )
    return 'list';
  if (/^(?:and )?which ones (?:can (?:i|we) access|do (?:i|we) have access to)$/.test(text))
    return 'followup';
  return null;
};

exports.branchCount = (question) => {
  const text = normalize(question)
    .replace(/^(?:please |can you |could you )*(?:tell me |show me )?/, '')
    .replace(/ (?:in total|altogether|overall)$/, '');
  return (
    branches.some((pattern) => pattern.test(text)) ||
    /^(?:how many (?:active )?(?:branches|outlets|locations)|(?:what is |what's )?(?:the )?(?:number of (?:branches|outlets)|(?:branch|outlet) count))(?: (?:are there|are available|can i access|do (?:i|we) have|does (?:this|our|my|the) (?:shop|store|business) have|(?:how |in |for |at |belong to )?(?:this|our|my|the) (?:shop|store|business)(?: has| have)?))*$/.test(
      text
    )
  );
};

exports.employeeList = (question) => {
  const text = normalize(question);
  return (
    employees.some((pattern) => pattern.test(text)) ||
    /^(?:(?:please|can you|could you)\s+)*(?:(?:list|show|display)(?: me)? (?:a list of )?|who are |how many )(?:(?:all|the|our|my|current)\s+)*(?:employees?|staff(?: members?)?|team members?)(?: (?:currently )?(?:for|at|in) (?:this|my|our|the) (?:shop|branch|outlet|store)| do we have)?$/.test(
      text
    )
  );
};

// A count of locations cannot be answered by a sales amount. When a
// qualifier prevents a complete match, keep it for clarification.
exports.locationCountSubject = (question) =>
  /\bhow many (?:active )?(?:shops|outlets|stores|branches|locations)\b|quantas (?:lojas|filiais|unidades)\b|cuántas (?:tiendas|sucursales|sedes)\b|எத்தனை (?:அவுட்லெட்|கிளை|கடை|ஸ்டோர்)|कितन[ेी] (?:शाखा|दुकान|आउटलेट|स्टोर)/iu.test(
    normalize(question)
  );
