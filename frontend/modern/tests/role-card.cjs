const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

// Reproduce the public sandbox card on a local login without sending a form.
module.exports=async function checkRoleCard(page){
    assert.match(new URL(page.url()).origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    const toggle='button[aria-controls="password"]';
    await page.focus('#password');
    await page.keyboard.press('Tab');
    assert.ok(await page.$(toggle+':focus'));
    await page.keyboard.press('Space');
    assert.ok(await page.$('#password[type=text]'));
    assert.ok(await page.$(toggle+'[aria-pressed=true]'));
    await page.keyboard.press('Enter');
    assert.ok(await page.$('#password[type=password]'));
    assert.ok(await page.$(toggle+'[aria-pressed=false]'));
    console.log('STATE accessible password toggle passed');
    const config=fs.readFileSync(path.join(__dirname,'../../../scripts/sandbox/nginx-develop.conf'),'utf8');
    const card=config.match(/<!--email_off-->(<div.+?)<!--\/email_off-->/)?.[1];
    assert.ok(card);
    const example=card.replace(/(<code[^>]*>)[^<]*(<\/code>)/,'$1example$2')
        .replaceAll('@develop.posnic.io','@sandbox.example.io');
    await page.$eval('#login_form',(form,html)=>form.insertAdjacentHTML('beforebegin',html),example);
    try{
        for(const width of [390,320,430,768,1366]){
            await page.setViewport({width,height:844});
            const result=await page.$eval('#login_form',async form=>{
                await document.fonts.ready;
                const panel=form.previousElementSibling,table=panel.querySelector('table');
                const box=panel.getBoundingClientRect();
                return {rows:table.rows.length,over:panel.scrollWidth-panel.clientWidth,
                    outside:Math.max(0,box.right-innerWidth,-box.left),
                    clipped:[...table.querySelectorAll('td')].some(el=>el.scrollWidth>el.clientWidth+1)};
            });
            console.log('STATE role card',width,JSON.stringify(result));
            if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/roles-'+width+'.png',fullPage:true});
            assert.equal(result.rows,4);
            assert.ok(result.over<=1 && result.outside<=1 && !result.clipped);
        }
    }finally{
        await page.$eval('#login_form',form=>form.previousElementSibling.remove());
        await page.setViewport({width:1366,height:768});
    }
};
