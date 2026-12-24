module.exports=async function dashboardCheck(page,fixture) {
    const assert=require('node:assert/strict');
    assert.match(new URL(page.url()).origin,/^http:\/\/(localhost|127\.0\.0\.1):\d+$/);
    await page.setViewport({width:390,height:844});
    const action='#dashboard a[href="#/sales/new"]';
    await page.waitForSelector(action,{visible:true,timeout:45000});
    await page.evaluate(()=>document.fonts.ready);
    const snapshot=async label=>{
        const result=await page.evaluate(sel=>{
            const button=document.querySelector(sel);
            const {x,y,width,height}=button.getBoundingClientRect();
            const visible=id=>!!document.getElementById(id)?.getClientRects().length;
            return {x,y,width,height,hit:button.contains(document.elementFromPoint(x+width/2,y+height/2)),
                bar:visible('demo_data_bar'),card:visible('demo_data_card'),setup:visible('setup_checklist_strip')};
        },action);
        console.log('STATE '+label,JSON.stringify(result));
        if(process.env.BOARD)await page.screenshot({path:process.env.BOARD+'/'+label+'.png'});
        return result;
    };
    // Simulate the independently arriving setup and sample counts in the test shop.
    await page.evaluate(()=>{
        const app=window.PosnicPro;
        app.demoSamples._status={on:false,total:0};
        window.$('#demo_data_bar,#demo_data_card,#setup_checklist_strip').hide();
        window.scrollTo(0,0);
    });
    const first=await snapshot('start');
    await page.evaluate(()=>{
        const app=window.PosnicPro;
        app.demoSamples._status={on:true,total:10,counts:{items:7,sales:3}};
        app.demoSamples.paint();
    });
    const second=await snapshot('samples');
    await page.evaluate(()=>{
        const app=window.PosnicPro;
        const load=app.demoSamples.load;
        try{
            app.demoSamples.load=callback=>callback(app.demoSamples._status);
            app.dashboard.loadDemoCard();
            window.$('#setup_checklist_strip').show();
        }finally{app.demoSamples.load=load;}
    });
    const last=await snapshot('loaded');
    assert.ok(last.card && last.setup && !last.bar);
    assert.ok(second.card && !second.bar);
    for(const state of [first,second,last]){
        assert.ok(state.hit);
        assert.equal(state.y,first.y);
        assert.equal(state.x,first.x);
    }
    assert.equal(await fixture.db.collection('sales').countDocuments(),0);
    console.log('Stable New Sale target passed');
};
