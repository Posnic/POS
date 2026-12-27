const assert=require('node:assert/strict');

module.exports=async function documentPages(page,kind){
    const panel='#'+kind+'-browser';
    const rows=panel+' .qb-rows', query='#'+kind+'-query';
    const press=key=>page.keyboard.press(key);
    const wait=selector=>page.waitForSelector(selector,{visible:true,timeout:6500});
    const focused=async(n,index)=>{
        await page.waitForFunction((list,n,index)=>{
            const children=document.querySelector(list).children;
            return children.length===n && children[index]===document.activeElement;
        },{timeout:6500},rows,n,index);
    };
    const geometry=await page.$eval(rows,el=>{
        const area=el.getBoundingClientRect();
        const boxes=Array.from(el.children,row=>row.getBoundingClientRect());
        return {width:innerWidth,height:innerHeight,visible:boxes.filter(b=>b.top>=area.top && b.bottom<=area.bottom).length,
            minimum:Math.min(...boxes.map(b=>b.height)),overflow:el.scrollWidth-el.clientWidth};
    });
    console.log('STATE page geometry',kind,geometry);
    assert.ok(geometry.minimum>=44 && geometry.overflow<=1);
    if(geometry.width===1366 && geometry.height===768 && kind==='invoice')assert.ok(geometry.visible>=6);
    await page.focus(query);
    await press('PageDown');
    await focused(2,0);
    await press('ArrowDown');
    await focused(2,1);
    const selected=await page.$eval(rows+' button:focus',el=>el.dataset.id);
    await press('PageDown');
    await focused(2,1);
    await press('PageUp');
    await focused(10,1);
    for(let i=0;i<8;i++)await press('ArrowDown');
    await focused(10,9);
    await press('PageDown');
    await focused(2,1);
    assert.equal(await page.$eval(rows+' button:focus',el=>el.dataset.id),selected);
    await press('Enter');
    await wait(panel+' .qb-detail dl');
    await press('Escape');
    await focused(2,1);
    await press('PageUp');
    await focused(10,1);
    assert.ok(await page.$(panel+' footer button[aria-keyshortcuts="PageDown"]:enabled'));
    assert.ok(await page.$(panel+' footer button[aria-keyshortcuts="PageUp"]:disabled'));
    console.log('STATE document page navigation, short page and focus return',kind);
};
