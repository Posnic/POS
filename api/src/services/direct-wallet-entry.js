'use strict';
const {randomUUID}=require('node:crypto'),{BSON,ObjectId}=require('mongodb'),{isDeepStrictEqual}=require('node:util');
const conflict=message=>Object.assign(new Error(message),{status:409});
const decimal=require('../utils/wallet-decimal');
const same=(a,b)=>isDeepStrictEqual(BSON.EJSON.serialize(a,{relaxed:false}),BSON.EJSON.serialize(b,{relaxed:false}));
const exact=row=>({_id:row._id,$expr:{$eq:['$$ROOT',{$literal:row}]}});
async function change({customers,transactions,customer,record,existing,actor}){
 if(!customer||customer.is_deleted===true||['wallet_entry_lock','books_receipt_lock','legacy_invoice_payment_lock'].some(key=>Object.hasOwn(customer,key)))throw conflict('Customer has an unfinished payment.');
 if(!customer.license||!customer.branch_id||!!record===!!existing)throw conflict('Original customer and one entry operation are required.');
 if(Object.hasOwn(customer,'direct_wallet_entry_results')&&(!Array.isArray(customer.direct_wallet_entry_results)||customer.direct_wallet_entry_results.length>=100))throw conflict('Wallet entry history requires review before another entry.');
 const scope={customer_id:customer._id,license:customer.license,branch_id:customer.branch_id},entry=record||existing;
 if(!same(entry.customer_id,customer._id)||!same(entry.license,customer.license)||!same(entry.branch_id,customer.branch_id)||entry.sale_id||['invoice_id','legacy_invoice_payment_id','books_receipt_id'].some(key=>Object.hasOwn(entry,key)))throw conflict('Use the original payment workflow for this entry.');
 const amount=decimal.amount(entry.amount);
 if(record&&(customer.currency||customer.currencyCode||Number.isInteger(customer.currencyDigits))&&amount.scale>require('../utils/currency').policy(customer).currencyDigits)throw conflict('Amount exceeds currency precision.');
 if(entry.amount<=0||!['in','out'].includes(entry.type)||!(entry.date instanceof Date)||!Number.isFinite(+entry.date))throw conflict('Enter a valid positive wallet entry.');
 const rows=await transactions.find(scope).limit(10001).toArray();
 if(rows.length>10000||decimal.balance(rows)!==customer.balance)throw conflict('Customer balance differs from the original ledger.');
 if(existing&&!rows.some(row=>same(row,existing)))throw conflict('Original entry changed.');
 const inserted=record?{...record,_id:record._id||new ObjectId()}:null;
 const after=decimal.balance(existing?rows.filter(row=>!same(row._id,existing._id)):[...rows,inserted]);
 if(after<0)throw conflict('This credit has already been used.');
 const id=randomUUID(),lock={kind:'direct-wallet-entry',version:1,id,operation:record?'add':'delete',startedAt:new Date(),customerBefore:customer,ledgerBefore:rows,entry:inserted||existing,balanceAfter:after,actor:actor||''};
 if(BSON.calculateObjectSize(lock)>512*1024)throw conflict('Wallet recovery evidence exceeds the review limit.');
 const reserved=await customers.updateOne(exact(customer),{$set:{wallet_entry_lock:lock}});
 if(!reserved.matchedCount)throw conflict('Customer changed or has an unfinished payment.');
 // Unknown ledger replies keep the original reservation. Never automatically retry
 // an insertion/removal or discard its original customer and ledger snapshots.
 if(inserted)await transactions.insertOne(inserted);
 else if(!(await transactions.deleteOne(exact(existing))).deletedCount)throw conflict('Original entry changed; review the held request.');
 const result={id,kind:lock.kind,operation:lock.operation,entryId:lock.entry._id,balance:after,completedAt:new Date(),actor:lock.actor};
 const saved=await customers.updateOne(exact({...customer,wallet_entry_lock:lock}),{$set:{balance:after,updated_date:result.completedAt},$push:{direct_wallet_entry_results:result},$unset:{wallet_entry_lock:''}});
 if(!saved.matchedCount)throw conflict('Customer changed after the ledger write; review the held request.');
 return after;
}
module.exports={change};
