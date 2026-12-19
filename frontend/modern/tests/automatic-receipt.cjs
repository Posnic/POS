const assert = require('node:assert/strict');
const api = require('node:module').createRequire(require.resolve('../../../api/package.json'));

// One process and isolated database per case. Replace the transport before opt-in.
exports.install = async (db, mode, customerCase) => {
    const messages = [], attempts = [];
    const receipts=api('./src/services/automatic-receipt');
    const deliver=receipts.deliver;
    receipts.deliver=(...args)=>{
        const attempt=deliver(...args);
        attempts.push(attempt);
        return attempt;
    };
    const Messaging = api('./src/services/messaging.service');
    Messaging.prototype.getSettings = async () => ({whatsapp_enabled:true, whatsapp_mode:'web', whatsapp_transport:'local'});
    Messaging.prototype.sendWhatsapp = async (branch, phone, text, options) => {
        messages.push({branch,phone,text,...options});
        return {ok:true};
    };
    if (!customerCase) await db.collection('customers').updateOne({name:'Test customer'},
        {$set:{phone:'+447700900123',allow_shared_phone:mode==='shared'}});
    if (mode==='duplicate') {
        const first=await db.collection('customers').findOne({name:'Test customer'});
        const {_id,...other}=first;
        await db.collection('customers').insertOne({...other,name:'Other buyer',phone:'+44 (7700) 900-123',allow_shared_phone:true});
    }
    if (mode!=='off') await db.collection('branches').updateOne({},{$set:{
        whatsapp_auto_receipt:true,module_messaging_enable:mode!=='disabled'
    }});
    return async sale => {
        const customer=await db.collection('customers').findOne({_id:sale.customer_id});
        assert.ok(customer);
        const expected=mode==='on' && !!customer.phone && !customer.allow_shared_phone;
        assert.equal(attempts.length,expected || mode==='duplicate'?1:0);
        if(mode==='duplicate') await assert.rejects(attempts[0],/shared phone/);
        else await Promise.all(attempts);
        if (expected) {
            assert.equal(sale.customer_phone,customer.phone);
        } else if (!customerCase && ['off','disabled'].includes(mode)) assert.ok(!sale.customer_phone);
        assert.equal(messages.length,expected?1:0);
        if (expected) {
            const [message]=messages;
            assert.equal(String(message.branch),String(sale.branch_id));
            assert.equal(message.phone,customer.phone.slice(1));
            assert.equal(message.purpose,'Sales receipt');
            assert.equal(message.document.buffer.subarray(0,5).toString(),'%PDF-');
            assert.equal(message.document.url,null);
        }
        console.log('PASS isolated receipt',mode,messages.length,'local PDF captures');
    };
};
