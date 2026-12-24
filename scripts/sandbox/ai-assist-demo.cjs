'use strict';
// Loopback fixture for the disposable develop sandbox. Run separately from POS.
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const crypto = require('node:crypto');

const root = process.env.ASSIST_DEMO_FIXTURE_DIR;
if (!root) throw Error('Set the sandbox fixture directory.');
const read = name => fs.readFileSync(path.join(root, name));
const token = read('demo-token').toString().trim();
if (!/^[a-f0-9]{64}$/.test(token)) throw Error('Invalid demo token');
const bundle = JSON.parse(read('published.json'));
if (bundle.source !== 'posnic-intranet' || bundle.snapshot !== true ||
    !bundle.documents.every(d => d.visibility === 'customer' && d.status === 'published'))
  throw Error('Expected a published customer snapshot.');
const bytes = Buffer.from(JSON.stringify(bundle));
const etag = 'W/"' + crypto.createHash('sha256').update(bytes).digest('hex') + '"';
const faqKey = value => String(value || '').trim().toLowerCase().replace(/[?.!]+$/, '');
const faqs = new Map(bundle.documents.filter(d => d.kind === 'faq').map(d => [faqKey(d.title),d]));

const speechFunction = process.env.ASSIST_DEMO_SPEECH_FUNCTION;
let speech, InvokeCommand;
if (speechFunction) {
  const lambda = require('@aws-sdk/client-lambda');
  const {fromIni} = require('@aws-sdk/credential-provider-ini');
  speech = new lambda.LambdaClient({region:'ap-south-1',maxAttempts:1,
    credentials:fromIni({profile:'posnic-develop-ai-assist'})});
  InvokeCommand = lambda.InvokeCommand;
}

// This fixture runs one process. Reserve synchronously before the network call.
function claimSpeech(seconds) {
  const day = new Date().toISOString().slice(0,10);
  const file = path.join(root,'speech-usage.json');
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : {day,seconds:0};
  if (!Number.isSafeInteger(previous.seconds) || previous.seconds < 0) throw Error('Invalid speech ledger');
  const total = (previous.day === day ? previous.seconds : 0) + Math.max(15, seconds);
  if (total > 600) return false;
  fs.writeFileSync(file+'.tmp',JSON.stringify({day,seconds:total}),{mode:0o600});
  fs.renameSync(file+'.tmp',file);
  return true;
}

const server = https.createServer({key:read('demo-key.pem'),cert:read('demo-cert.pem')},async(req,res)=>{
  const json = (status,data) => res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(data));
  const authorized = req.headers.authorization === 'Bearer '+token;
  if(req.method==='GET' && req.url==='/published-bundle'){
    if(!authorized)return json(401,{});
    if(req.headers['if-none-match']===etag)return res.writeHead(304,{ETag:etag}).end();
    return res.writeHead(200,{'Content-Type':'application/json',ETag:etag,'Cache-Control':'no-store'}).end(bytes);
  }
  const dictate = req.url === '/api/ai-assist/dictate';
  if(req.method!=='POST' || !['/api/ai-assist/access','/api/ai-assist/knowledge','/api/ai-assist/dictate'].includes(req.url))
    return json(503,{error:'This service is unavailable in the public demo.'});
  if(dictate && (!authorized || !speech))return json(403,{});
  const chunks=[];
  let size=0;
  try{
    for await(const part of req){
      size+=part.length;
      if(size>(dictate?854000:12000))return json(413,{});
      chunks.push(part);
    }
    const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(req.url==='/api/ai-assist/access'){
      if(!authorized || data.tenantDb!=='PosnicDevelop')return json(403,{});
      return json(200,{cloud:true,voice:Boolean(speech),state:'active'});
    }
    if(dictate){
      if(data.tenantDb!=='PosnicDevelop')return json(403,{});
      if(typeof data.pcm!=='string' || data.pcm.length>853336 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.pcm))return json(400,{});
      const bytes=Buffer.byteLength(data.pcm,'base64');
      if(!bytes || bytes%2 || bytes>640000)return json(400,{});
      try {
        if(!claimSpeech(Math.ceil(bytes/32000)))return json(429,{error:'Daily demo dictation limit reached.'});
        const response=await speech.send(new InvokeCommand({FunctionName:speechFunction,
          Payload:Buffer.from(JSON.stringify({tenantDb:data.tenantDb,language:data.language,pcm:data.pcm}))}),
          {abortSignal:AbortSignal.timeout(22000)});
        if(response.FunctionError)return json(503,{error:'Demo dictation is unavailable.'});
        const result=JSON.parse(Buffer.from(response.Payload).toString());
        if(result.status!==200 || typeof result.text!=='string')return json(503,{error:'Demo dictation is unavailable.'});
        return json(200,{text:result.text});
      } catch {return json(503,{error:'Demo dictation is unavailable.'});}
    }
    const faq=faqs.get(faqKey(data.question));
    return json(200,{faq:faq?{title:faq.title,revision:String(faq.version),answer:faq.content}:null});
  }catch{return json(400,{});}
});
server.listen(39443,'127.0.0.1');
