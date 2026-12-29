'use strict';
// A local-paired build connects only to the same Windows account's Books
// service. Never select a packaged issuer from renderer data or environment.
const fs=require('node:fs'),path=require('node:path'),https=require('node:https');
const {X509Certificate}=require('node:crypto');
function local(appData){
 const directory=path.join(appData,'Posnic Books Local Web');
 const file=path.join(directory,'desktop-local-host.json');
 const parent=fs.lstatSync(directory),stat=fs.lstatSync(file);
 if(parent.isSymbolicLink()||!parent.isDirectory()||stat.isSymbolicLink()||!stat.isFile()||stat.size>32768)throw Error('Invalid Books host file');
 const {config,ca}=JSON.parse(fs.readFileSync(file,'utf8'));
 if(config?.enabled!==true||typeof config.origin!=='string'||!/^https:\/\/127\.0\.0\.1:439[4-7][0-9]$/.test(config.origin)||
    typeof ca!=='string'||!ca.startsWith('-----BEGIN CERTIFICATE-----'))throw Error('Invalid local Books host');
 const cert=new X509Certificate(ca),origin=config.origin;
 if(cert.checkIP('127.0.0.1')!=='127.0.0.1'||cert.toString().trim()!==ca.trim())throw Error('Invalid local Books certificate');
 function matches(raw){
  try{return Date.now()>=Date.parse(cert.validFrom)&&Date.now()<Date.parse(cert.validTo)&&new X509Certificate(raw).fingerprint256===cert.fingerprint256;}
  catch{return false;}
 }
 function configureSession(session){
  session.setCertificateVerifyProc((request,callback)=>{
   callback(request.hostname==='127.0.0.1'&&matches(request.certificate?.data)?0:-2);
  });
 }
 function send(url,options){
  return new Promise((resolve,reject)=>{
   const target=new URL(url);
   if(target.origin!==origin||target.username||target.password||target.search||target.hash||
      !/^\/v1\/pos-pairing\/(claim|status|sources)$/.test(target.pathname)||options.method!=='POST'||
      options.redirect!=='error'||options.credentials!=='omit')throw Error('Unexpected Books request');
   const request=https.request(target,{method:'POST',headers:{'content-type':'application/json'},agent:false,signal:options.signal,
    ca,minVersion:'TLSv1.2',rejectUnauthorized:true,checkServerIdentity:(_host,peer)=>matches(peer.raw)?undefined:Error('Books host changed')},response=>{
    const chunks=[];let size=0;
    response.on('error',reject);
    response.on('data',chunk=>{
     size+=chunk.length;
     if(size>8192){response.destroy(Error('Books response too large'));return;}
     chunks.push(chunk);
    });
    response.on('end',()=>{
     if(response.statusCode!==200||!response.complete)return reject(Error('Books request not confirmed'));
     resolve(new Response(Buffer.concat(chunks),{status:200}));
    });
   });
   request.on('error',reject);request.end(options.body);
  });
 }
 return {origin,fetch:send,configureSession};
}
function resolve({packaged,mode,appData,developmentOrigin}){
 if(mode==='local-paired')return local(appData);
 if(!packaged&&developmentOrigin)return {origin:developmentOrigin};
 return null;
}
module.exports={resolve};
