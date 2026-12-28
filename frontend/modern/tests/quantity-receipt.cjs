'use strict';
const assert=require('node:assert/strict');

// Local sandbox only. Exercise Save & Preview and the saved receipt shortcut
// after the same basket has travelled through all three layouts.
module.exports=async function quantityReceipt(page,db,opening){
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:7000});
    const press=key=>page.keyboard.press(key);
    const arabic=process.argv.includes('--quantity-ar');
    const cash=arabic?require('../../../languages/ar.json').lang_cash:'Cash';
    const [amount,qty,unit]=arabic?await page.evaluate(()=>{
        const money=new Intl.NumberFormat('ar',{style:'currency',currency:'INR'}).format;
        return [money(240),new Intl.NumberFormat('ar').format(6),money(40)];
    }):['₹240.00','6','₹40.00'];
    const writes=[];
    const count=request=>{
        if(request.method()==='POST' && new URL(request.url()).pathname==='/sales')writes.push(request);
    };
    page.on('request',count);
    try {
        await wait('#kb-print:enabled');
        assert.equal(await page.$eval('.total',(el,text)=>el.textContent.includes(text),amount),true);
        const preview='.sandbox-receipt[open]';
        for(let round=0;round<2;round++){
            await press('F7');
            await wait(preview+' section:not([hidden])');
            const slip=await page.$eval(preview,dialog=>({
                lines:[...dialog.querySelectorAll('section dl:first-of-type > div')].map(row=>
                    [row.querySelector('dt bdi').textContent,row.querySelector('dd').textContent]),
                payments:[...dialog.querySelectorAll('section dl:last-of-type > div')].map(row=>
                    [row.querySelector('dt').textContent,row.querySelector('dd').textContent]),
                text:dialog.innerText
            }));
            assert.equal(slip.lines.length,1);
            assert.ok(slip.lines[0][0].startsWith(qty+' × '+unit),slip.lines[0][0]);
            assert.equal(slip.lines[0][1],amount);
            assert.match(slip.text,/Croissant/);
            assert.deepEqual(slip.payments,[[cash,amount]]);
            assert.doesNotMatch(slip.text,/NaN|undefined/);
            if(!round && process.env.BOARD){
                await page.screenshot({path:process.env.BOARD+'/quantity-sale.png'});
                await require('./preview-paper.cjs').printProof(page,process.env.BOARD+'/quantity-sale.pdf');
            }
            await press('Escape');
            await wait('#product-query:focus');
            assert.equal(await page.$$eval('.lines>div',rows=>rows.length),0);
        }
        assert.equal(writes.length,1);
        const sales=await db.collection('sales').find().toArray();
        assert.equal(sales.length,1);
        const [sale]=sales;
        assert.equal(sale.payment_status,'Paid');
        assert.equal(Number(sale.multi_payment.Cash),240);
        assert.equal(Number(sale.sales_total),240);
        assert.equal(sale.items.length,1);
        assert.equal(String(sale.items[0].item_id),String(opening._id));
        assert.equal(Number(sale.items[0].item_quantity),6);
        const movements=await db.collection('stocklogs').find().toArray();
        assert.equal(movements.length,1);
        const [move]=movements;
        assert.equal(move.reference,sale.sales_id);
        assert.equal(move.action,'subtract');
        assert.equal(String(move.view_item_id),String(opening._id));
        assert.equal(Number(move.item_quantity),6);
        assert.equal(Number(move.opening_balance),opening.available_quantity);
        assert.equal(Number(move.closing_balance),opening.available_quantity-6);
        const current=await db.collection('items').findOne({_id:opening._id});
        assert.equal(current.available_quantity,opening.available_quantity-6);
        console.log('STATE quantity receipt passed: six units, INR 240 cash, one sale, one movement, two previews');
    } finally {page.off('request',count);}
};
