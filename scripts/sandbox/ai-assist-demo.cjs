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

const server = https.createServer({key:read('demo-key.pem'),cert:read('demo-cert.pem')},async(req,res)=>{
  const json = (status,data) => res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(data));
  const authorized = req.headers.authorization === 'Bearer '+token;
  if(req.method==='GET' && req.url==='/published-bundle'){
    if(!authorized)return json(401,{});
    if(req.headers['if-none-match']===etag)return res.writeHead(304,{ETag:etag}).end();
    return res.writeHead(200,{'Content-Type':'application/json',ETag:etag,'Cache-Control':'no-store'}).end(bytes);
  }
  if(req.method!=='POST' || !['/api/ai-assist/access','/api/ai-assist/knowledge'].includes(req.url))
    return json(503,{error:'This service is unavailable in the public demo.'});
  const chunks=[];
  let size=0;
  try{
    for await(const part of req){
      size+=part.length;
      if(size>12000)return json(413,{});
      chunks.push(part);
    }
    const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(req.url==='/api/ai-assist/access'){
      if(!authorized || data.tenantDb!=='PosnicDevelop')return json(403,{});
      return json(200,{cloud:true,voice:false,state:'active'});
    }
    const faq=faqs.get(faqKey(data.question));
    return json(200,{faq:faq?{title:faq.title,revision:String(faq.version),answer:faq.content}:null});
  }catch{return json(400,{});}
});
server.listen(39443,'127.0.0.1');
