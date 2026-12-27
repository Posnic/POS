const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('frontend/static/script/js/core/PosnicPro.js','utf8');
function fixture(){
 const nodes=new Map();const $=selector=>{
  if(!nodes.has(selector)){const n={value:'',handlers:{},val(value){if(value===undefined)return this.value;this.value=value;return this;},off(){this.handlers={};return this;},on(name,fn){this.handlers[name]=fn;return this;},modal(action){if(action==='hide')this.handlers['hidden.bs.modal.orderApproval']?.();return this;},prop(){return this;},text(){return this;},addClass(){return this;},removeClass(){return this;},trigger(){return this;}};nodes.set(selector,n);}return nodes.get(selector);
 };
 let reply;const pro={posCan:()=>true,i18n:{t:(_,fallback)=>fallback},post:(_body,callback)=>reply=callback};
 const methods=source.slice(source.indexOf('    requireManagerApproval: function'),source.indexOf('    /* ----- Shift'));
 Object.assign(pro,vm.runInNewContext('({'+methods+'})',{PosnicPro:pro,$,setTimeout:()=>{}}));
 return {pro,$,reply:value=>reply(value)};
}
test('forced server approval is cancellable and a late PIN response cannot save the order',()=>{
 const f=fixture();let saved=0,cancelled=0;
 f.pro.requireManagerApproval('void_sale',{force:true,saleId:'sale'},()=>saved++,()=>cancelled++);
 f.$('#manager_pin_input').val('1234');f.pro.submitManagerApproval();
 f.$('#manager_pin_modal').modal('hide');
 f.reply({type:'success',data:{approval_token:'token'}});
 assert.equal(saved,0);assert.equal(cancelled,1);assert.equal(f.pro._pendingApproval,null);
});
test('confirmed approval completes once without also cancelling',()=>{
 const f=fixture();let saved=0,cancelled=0;
 f.pro.requireManagerApproval('void_sale',{force:true,saleId:'sale'},()=>saved++,()=>cancelled++);
 f.$('#manager_pin_input').val('1234');f.pro.submitManagerApproval();f.reply({type:'success',data:{approval_token:'token'}});
 assert.equal(saved,1);assert.equal(cancelled,0);
});

test('approval dismissal preserves the underlying ticket while record dialogs still navigate',()=>{
 const view=fs.readFileSync('frontend/static/script/js/view.js','utf8');
 const start=view.indexOf("$('.close_on_esc').on('hidden.bs.modal'");
 const end=view.indexOf("$('#change_password').click(",start);
 assert.ok(start>=0 && end>start);
 for(const route of ['kot_v2/'+'a'.repeat(24),'sales/new','accounts/transaction']){
    const moves=[];
    let close;
    const hasher={changed:{active:true},setHash:value=>moves.push(value)};
    vm.runInNewContext(view.slice(start,end),{
        $:()=>({on:(_event,fn)=>{close=fn;}}),currentHash:route,hasher,
        PosnicPro:{sales:{}},window:{history:{back:()=>moves.push('back')}}
    });
    close.call({id:'manager_pin_modal'});
    assert.deepEqual(moves,[]);
    assert.equal(hasher.changed.active,true);
    close.call({id:'record_modal'});
    assert.deepEqual(moves,[route.startsWith('kot_v2/')?'kot_v2':route==='sales/new'?route:'back']);
    assert.equal(hasher.changed.active,true);
 }
});
