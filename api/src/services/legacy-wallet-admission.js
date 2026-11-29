'use strict';
const {randomUUID}=require('node:crypto'),{BSON}=require('mongodb');
const exact=row=>({_id:row._id,license:row.license,branch_id:row.branch_id,$expr:{$eq:['$$ROOT',{$literal:row}]}});
async function reserve(db,customer,sales,ledger,actor){
 const lock={kind:'legacy-wallet-settlement',version:1,id:randomUUID(),startedAt:new Date(),customerBefore:customer,salesBefore:sales,ledgerBefore:ledger,actor};
 if(BSON.calculateObjectSize(lock)>512*1024)throw Error('Settlement recovery evidence exceeds the review limit.');
 const customers=db.collection('customers'),saleRows=db.collection('sales'),journals=db.collection('legacy_wallet_settlement_journals');
 const journalKey={_id:lock.id,license:customer.license,branch_id:customer.branch_id,customer_id:customer._id};
 await journals.insertOne({...journalKey,version:1,original:lock,state:'prepared',createdAt:lock.startedAt});
 async function state(from,to,result){
  const saved=await journals.updateOne({...journalKey,state:from},{$set:{state:to,...(result?{result}:{})}});
  if(!saved.matchedCount)throw Error('Original wallet settlement journal changed; retain recovery evidence.');
 }
 if(!(await customers.updateOne(exact(customer),{$set:{wallet_entry_lock:lock}})).matchedCount){await state('prepared','stopped');throw Error('Customer changed before settlement.');}
 const held=[],saleLock={kind:lock.kind,id:lock.id,customerId:customer._id};
 for(const sale of sales){
  const saved=await saleRows.updateOne(exact(sale),{$set:{wallet_entry_lock:saleLock}});
  if(!saved.matchedCount){
   // No financial write has begun. Release only this request's confirmed holds.
   for(const original of held){
    const released=await saleRows.updateOne(exact({...original,wallet_entry_lock:saleLock}),{$unset:{wallet_entry_lock:''}});
    if(!released.matchedCount)throw Error('Settlement admission rollback requires review; original evidence retained.');
   }
   const releasedCustomer=await customers.updateOne(exact({...customer,wallet_entry_lock:lock}),{$unset:{wallet_entry_lock:''}});
   if(!releasedCustomer.matchedCount)throw Error('Settlement customer rollback requires review.');
   await state('prepared','stopped');
   throw Error('A selected sale changed before settlement.');
  }
  held.push(sale);
 }
 await state('prepared','reserved');
 return {lock,saleLock,customer:{...customer,wallet_entry_lock:lock},
  async complete(balance){
   require('../utils/wallet-decimal').amount(balance);
   // Save the original completion before releasing any reservation. A lost
   // acknowledgment leaves the original result and the remaining holds intact.
   await state('reserved','completed',{balance,saleIds:sales.map(row=>row._id),completedAt:new Date()});
   for(const original of held){
    const key={_id:original._id,license:original.license,branch_id:original.branch_id,wallet_entry_lock:saleLock};
    if(!(await saleRows.updateOne(key,{$unset:{wallet_entry_lock:''}})).matchedCount)throw Error('Settlement sale release requires review.');
   }
   if(!(await customers.updateOne({_id:customer._id,license:customer.license,branch_id:customer.branch_id,wallet_entry_lock:lock},{$unset:{wallet_entry_lock:''}})).matchedCount)throw Error('Settlement customer release requires review.');
  }};
}
module.exports={reserve};
