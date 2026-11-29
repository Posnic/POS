'use strict';
// First preparation may not adopt another installation's execution evidence.
const journals=Object.freeze(['books_receipt_journals','books_receipt_commands','books_connector_local','wallet_settlement_journal','sale_deletion_journals','legacy_wallet_settlement_journals']);
const fields=Object.freeze([...require('./local-accounting-fields').fields,'books_receipt_owner']);
function fail(code){throw Object.assign(new Error(code),{code,status:503});}
async function assertUnused(client){
 try{
  const inventory=await client.db('admin').admin().listDatabases({nameOnly:true,authorizedDatabases:false});
  if(!Array.isArray(inventory.databases)||inventory.databases.length>500)fail('books_preparation_inventory_unavailable');
  for(const entry of inventory.databases){
   if(typeof entry.name!=='string'||!entry.name)fail('books_preparation_inventory_unavailable');
   if(['admin','config','local'].includes(entry.name))continue;
   const db=client.db(entry.name),collections=await db.listCollections({}, {nameOnly:true}).toArray();
   if(collections.length>1000)fail('books_preparation_inventory_unavailable');
   for(const collection of collections){
    if(typeof collection.name!=='string')fail('books_preparation_inventory_unavailable');
    if(collection.name.startsWith('system.'))continue;
    const filter=journals.includes(collection.name)?{}:{$or:[
     ...fields.map(field=>({[field]:{$exists:true}})),
     ...(collection.name==='recycle_bin'?[{document_name:{$in:journals}}]:[])
    ]};
    if(await db.collection(collection.name).findOne(filter,{projection:{_id:1},maxTimeMS:5000}))
     fail('books_preparation_original_records_found');
   }
  }
  return true;
 }catch(error){
  if(error.code==='books_preparation_original_records_found')throw error;
  fail('books_preparation_inventory_unavailable');
 }
}
function guardedSetup({client,setup,runExclusive=operation=>operation()}){
 return {
  inspect:()=>setup.inspect(),
  prepare(){return runExclusive(async()=>{
   const status=await setup.inspect();
   if(!status||!['prepared','unprepared'].includes(status.state))fail('books_preparation_inventory_unavailable');
   if(status.state==='unprepared')await assertUnused(await client());
   return setup.prepare();
  });}
 };
}
module.exports={assertUnused,guardedSetup};
