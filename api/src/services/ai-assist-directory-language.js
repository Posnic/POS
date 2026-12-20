'use strict';

// Only whole directory requests qualify. Never discard location names,
// time ranges, employee attributes or a second instruction.
function normalize(question) {
  return question.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim()
    .replace(/^¿\s*/u, '').replace(/[?.!।]+$/u, '').trim();
}

const branches = [
  /^(?:how many (?:active )?(?:branches|outlets|locations|stores)(?: (?:are there|do we have|can i access))?|(?:what is |what's )?(?:the )?total (?:number of (?:branches|outlets|locations|stores)|(?:branch|outlet|store) count))$/,
  /^quantas (?:lojas|filiais|unidades)(?: (?:temos|existem|(?:esta|essa|a|nossa) (?:empresa|loja|rede) (?:tem|possui)))?(?: ao todo| no total)?$/,
  /^cuántas (?:sucursales|tiendas|sedes)(?: (?:tenemos|hay|tiene (?:esta|la|nuestra) (?:empresa|tienda|cadena)))?(?: en total)?$/,
  /^(?:(?:इस|हमारे|मेरे) (?:व्यवसाय|बिज़नेस|बिजनेस|स्टोर|दुकान) (?:के पास|में|की|के) |हमारे पास )?(?:कुल )?कितन[ेी] (?:आउटलेट|शाखाएँ|शाखाएं|ब्रांच)(?: हैं| है)?$/u,
  /^(?:(?:இந்த|எங்கள்|நம்) (?:தொழிலுக்கு|தொழில்முறைக்கு|நிறுவனத்தில்|நிறுவனத்திற்கு|கடைக்கு|கடையில்) )?(?:மொத்தம் )?எத்தனை (?:கிளைகள்|கடைகள்|அங்காடிகள்)(?: உள்ளன| இருக்கின்றன| இருக்கு)?$/u,
];

const employees = [
  /^(?:(?:pode|poderia) )?(?:listar|mostrar|liste|mostre|quem são)(?: todos)?(?: os)? (?:funcionários|colaboradores|empregados)(?: (?:desta|da|nessa|nesta) (?:loja|filial|unidade))?$/,
  /^(?:(?:puedes|podrías) )?(?:listar|mostrar|muéstrame|lista|quiénes son)(?: a)?(?: todos)?(?: los)? (?:empleados|trabajadores)(?: de (?:esta|la) (?:tienda|sucursal|sede))?$/,
  /^(?:कृपया )?(?:इस (?:आउटलेट|दुकान|शाखा|स्टोर) (?:पर|के|में) )?(?:सभी )?(?:कर्मचारियों|स्टाफ|कर्मचारी)(?: की (?:सूची|लिस्ट))? (?:दिखाओ|दिखाएँ|दिखाएं|दें|बताओ|बताएं)$/u,
  /^(?:(?:இந்த|எங்கள்) (?:கடையில்|அங்காடியில்|கிளையில்)(?: உள்ள)? )?(?:அனைத்து |எல்லா )?(?:ஊழியர்களின்|பணியாளர்களின்) (?:பட்டியல்|பட்டியலை)(?: (?:கொடுக்க|காட்ட|தர) முடியுமா| காட்டு| காட்டுங்கள்)?$/u,
];

exports.branchCount = (question) => {
  const text = normalize(question).replace(/^(?:please |can you |could you )*(?:tell me |show me )?/, '')
    .replace(/ (?:in total|altogether|overall)$/, '');
  return branches.some(pattern => pattern.test(text)) ||
    /^(?:how many (?:active )?(?:branches|outlets|locations)|(?:what is |what's )?(?:the )?(?:number of (?:branches|outlets)|(?:branch|outlet) count))(?: (?:are there|are available|can i access|do (?:i|we) have|does (?:this|our|my|the) (?:shop|store|business) have|(?:how |in |for |at |belong to )?(?:this|our|my|the) (?:shop|store|business)(?: has| have)?))*$/.test(text);
};

exports.employeeList = (question) => {
  const text = normalize(question);
  return employees.some(pattern => pattern.test(text)) ||
    /^(?:(?:please|can you|could you)\s+)*(?:(?:list|show|display)(?: me)? (?:a list of )?|who are |how many )(?:(?:all|the|our|my|current)\s+)*(?:employees?|staff(?: members?)?|team members?)(?: (?:for|at|in) (?:this|my|our|the) (?:shop|branch|outlet|store)| do we have)?$/.test(text);
};
