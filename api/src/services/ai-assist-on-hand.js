'use strict';

const {checkoutLanguage}=require('./ai-assist-languages');

// Keep the original product text, including SKU punctuation and numbers.
// Relative questions reuse the same outlet-scoped references as English.
const languages={
  ta:{
    queries:[/^(.+?) (?:எவ்வளவு (?:கையிருப்பில்|ஸ்டாக்கில்) (?:உள்ளது|இருக்கிறது|இருக்கு)|(?:ஸ்டாக்|கையிருப்பு) எவ்வளவு(?: உள்ளது| இருக்கு)?)$/u,
      /^(.+?) (?:கையிருப்பில்|ஸ்டாக்கில்) எவ்வளவு (?:உள்ளது|இருக்கிறது|இருக்கு)$/u],
    again:/^இப்போது எவ்வளவு (?:உள்ளது|இருக்கு|இருக்கிறது)$/u,
    title:'தற்போதைய கையிருப்பு',columns:['பொருள்','கையிருப்பு','நிலை'],
    states:['கையிருப்பில் உள்ளது','கையிருப்பில் இல்லை','எதிர்மறை கையிருப்பு','அளவு கண்காணிக்கப்படவில்லை','அளவு தெரியவில்லை','காலாவதியானது','காலாவதி தேதியைச் சரிபார்க்கவும்'],
  },
  hi:{
    queries:[/^(.+?) (?:का कितना स्टॉक|का स्टॉक कितना|कितना स्टॉक में) (?:है|बचा है)$/u,
      /^(.+?) (?:की|का) कित(?:नी|ना) मात्रा स्टॉक में है$/u],
    again:/^अब कितना स्टॉक (?:बचा )?है$/u,
    title:'मौजूदा स्टॉक',columns:['उत्पाद','मात्रा','स्थिति'],
    states:['स्टॉक में है','स्टॉक खत्म है','ऋणात्मक स्टॉक','मात्रा की निगरानी नहीं होती','मात्रा अज्ञात है','समाप्ति तिथि बीत चुकी है','समाप्ति तिथि जाँचें'],
  },
  es:{
    queries:[/^¿?cu[aá]nto stock (?:queda|hay|tenemos) de (.+)$/iu,/^¿?cu[aá]ntas unidades de (.+?) (?:quedan|hay en stock)$/iu],
    again:/^¿?cu[aá]nto (?:stock )?queda ahora$/iu,
    title:'Existencias actuales',columns:['Producto','Cantidad','Estado'],
    states:['En stock','Agotado','Stock negativo','Sin seguimiento de cantidad','Cantidad desconocida','Caducado','Revisar fecha de caducidad'],
  },
  fr:{
    queries:[/^quel est le stock (?:actuel )?(?:de |d['’])(.+)$/iu,/^combien (?:de |d['’])(.+?) (?:reste-t-il|avons-nous) en stock$/iu],
    again:/^combien en reste-t-il$/iu,
    title:'Stock actuel',columns:['Produit','Quantité','État'],
    states:['En stock','Rupture de stock','Stock négatif','Quantité non suivie','Quantité inconnue','Date dépassée','Vérifier la date de péremption'],
  }
};

function parse(text){
  const input=text.replace(/\s+/g,' ').replace(/।$/u,'').trim();
  for(const [language,spec] of Object.entries(languages)){
    if(spec.again.test(input)) return {language,again:true};
    for(const pattern of spec.queries){
      const name=pattern.exec(input)?.[1].trim();
      if(name && name.length<=200 && !/[,;]|நேற்று|கடந்த|கிளைகள|कल |पिछले|शाखाओं|\b(?:ayer|sucursales|tiendas|hier|magasins|yesterday|outlets|branches)\b/iu.test(name))
        return {language,name};
    }
  }
}

const states=['In stock','Out of stock','Negative stock','Quantity not tracked','Quantity unknown','Expired','Check expiry date'];
function localize(snapshot,req,prefs,detected){
  const language=checkoutLanguage(req,prefs,detected);
  if(!Object.hasOwn(languages,language))return snapshot;
  const {title,columns,states:translated}=languages[language];
  const rows=snapshot.presentation.rows.map(([name,qty,state])=>[name,qty,
    state.split(' · ').map(part=>translated[states.indexOf(part)] || part).join(' · ')]);
  const answer=rows.length===1 ? rows[0].join(' · ') : title+' · '+rows.length;
  return {...snapshot,answer,summary:answer,presentation:{...snapshot.presentation,title,columns,rows}};
}

module.exports={parse,localize};
