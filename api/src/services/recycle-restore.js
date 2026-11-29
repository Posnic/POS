"use strict";
const {BSON}=require('mongodb');
const {isDeepStrictEqual}=require('node:util');
const protectedFields=[...require('./local-accounting-fields').fields,'books_receipt_owner'];
const protectedCollections=new Set(['recycle_bin','books_receipt_journals','books_receipt_commands','books_connector_local','wallet_settlement_journal']);
const same=(a,b)=>isDeepStrictEqual(BSON.EJSON.serialize(a,{relaxed:false}),BSON.EJSON.serialize(b,{relaxed:false}));
const exact=doc=>({_id:doc._id,$expr:{$eq:['$$ROOT',{$literal:doc}]}});
function held(message){throw Object.assign(new Error(message),{code:'restore_requires_review'});}
async function restore({backups,collection,backup,license,branch}){
 if(!backup||!same(backup.license,license))held('This backup belongs to another business.');
 const name=backup.document_name;
 if(typeof name!=='string'||!name||name.startsWith('system.')||name.includes('$')||protectedCollections.has(name))
  held('This collection requires its original recovery workflow.');
 if(backup.body_discarded===true||protectedFields.some(key=>Object.hasOwn(backup,key)))
  held('Keep the original payment recovery record for review.');
 if(require('../sync/collections.json').synced[name]==='branch'&&(!branch||!same(backup.branch_id,branch)))
  held('This backup belongs to another branch.');
 const desired={...backup};delete desired.document_name;delete desired.document_backup_date;
 // A deleted row must retain its identity so related records still refer to it.
 // An existing different row is newer or unrelated; restore must not replace it.
 const saved=await backups.findOne({_id:backup._id});
 if(!saved||!same(saved,backup))held('The backup changed during restore. Check the saved result.');
 const target=await collection(name);
 let current=await target.findOne({_id:desired._id});
 if(current&&!same(current,desired))held('A different current record exists. Keep both records for review.');
 if(!current){
  try{await target.insertOne(desired);}
  catch(error){if(error.code!==11000)throw error;}
  current=await target.findOne({_id:desired._id});
  if(!current||!same(current,desired))held('The current record changed during restore. Keep the backup for review.');
 }
 // Lost insertion replies leave the exact original backup available for checking.
 // Remove only this unchanged snapshot, never other selected or failed backups.
 const result=await backups.deleteOne(exact(backup));
 if(!result.deletedCount)held('The backup changed during restore. Check the saved result.');
 return {id:desired._id,collection:name};
}
module.exports={restore};
