'use strict';
// Host-injected capability. Request bodies, app.locals and copied business data
// cannot supply the installation allowed to execute a payment.
const capabilities=new WeakMap();
function fail(code='books_authority_unavailable'){
 throw Object.assign(new Error(code),{code,status:503});
}
function attach(app,read,setup){
 if(!app||!['function','object'].includes(typeof app)||typeof read!=='function'||capabilities.has(app))fail();
 if(setup&&(typeof setup.prepare!=='function'||typeof setup.inspect!=='function'))fail();
 capabilities.set(app,{read,setup});
}
async function authority(app){
 const read=app&&capabilities.get(app)?.read;if(!read)fail();
 let identity;
 try{identity=await read();}catch{fail();}
 if(!identity||identity.version!==1||typeof identity.requiresRestart!=='boolean'||
    typeof identity.authority!=='string'||!/^books-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(identity.authority))fail();
 if(identity.requiresRestart)fail('books_authority_restart_required');
 return identity.authority;
}
async function setupStatus(app){
 const setup=capabilities.get(app)?.setup;if(!setup)fail();
 let result;try{result=await setup.inspect();}catch{fail();}
 if(result?.state==='unprepared')return {state:'unprepared'};
 if(result?.state!=='prepared')fail();
 return {state:'prepared',authority:await authority(app)};
}
async function prepare(app){
 const setup=capabilities.get(app)?.setup;if(!setup)fail();
 try{await setup.prepare();}catch{fail();}
 return setupStatus(app);
}
module.exports={attach,authority,setupStatus,prepare};
