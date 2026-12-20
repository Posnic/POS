'use strict';
const assert=require('node:assert/strict');

module.exports=async function firstReport({page,capture,sale,db}){
    await page.waitForFunction(()=>!window.jQuery.active);
    const before=await page.evaluate(()=>({
        waiting:document.querySelectorAll('template.pane-defer').length,
        loaded:!!PosnicPro.quickreport,
        fields:document.querySelectorAll('#dailysale_branch_value').length,
        current:location.hash
    }));
    console.log('Before report',before);
    assert.ok(before.waiting>=20 && !before.loaded && before.fields===0);
    await page.evaluate(()=>{
        const lazy=PosnicPro.lazy, load=lazy._script;
        lazy._script=function(url){
            if(!url.includes('reports'))return load.call(this,url);
            lazy._script=load;
            return new Promise(resolve=>{window.resumeReport=()=>resolve(load.call(lazy,url));});
        };
        hasher.setHash('quickreport');
    });
    await page.waitForFunction(()=>!!window.resumeReport);
    await page.evaluate(()=>hasher.setHash('sales/new'));
    await page.waitForFunction(()=>hasher.getHash()==='sales/new' && $('#sales_new_item_name').is(':visible'));
    await page.evaluate(async()=>{
        window.resumeReport();
        await PosnicPro.lazy._loads.reports;
        delete window.resumeReport;
    });
    await page.waitForFunction(()=>!window.jQuery.active);
    const returned=await page.evaluate(()=>({
        sale:$('#sales_new_item_name').is(':visible'),
        report:$('#dailyreport_new').is(':visible'),
        hash:hasher.getHash()
    }));
    console.log('After late report',returned);
    await capture('late-report');
    assert.deepEqual(returned,{sale:true,report:false,hash:'sales/new'});
    await page.evaluate(()=>hasher.setHash('quickreport'));
    await page.waitForSelector('#dailyreport_new',{visible:true});
    await page.waitForFunction(()=>!!PosnicPro.quickreport.lastReport);
    const result=await page.evaluate(()=>{
        const report=PosnicPro.quickreport.lastReport;
        return {branch:$('#dailysale_branch_value').val(),dates:!!report.from&&!!report.to,
            picker:!!$('#view_dailysale_report_daterange').data('daterangepicker'),
            qty:report.qty,total:report.total,cash:report.tenderTotal,products:report.products.map(row=>row.name)};
    });
    console.log('Day end',JSON.stringify(result),await page.evaluate(()=>({
        zone:PosnicPro.quickreport.zone,from:PosnicPro.quickreport.lastReport.from,
        to:PosnicPro.quickreport.lastReport.to,browser:Intl.DateTimeFormat().resolvedOptions().timeZone
    })),sale.date);
    await capture('daily');
    assert.deepEqual(result,{branch:String(sale.branch_id),dates:true,picker:true,qty:1,total:40,cash:40,products:['Croissant']});
    for(const [label,expected] of [['Yesterday',0],['Today',40]]){
        const field='#view_dailysale_report_daterange';
        const previous=await page.$eval(field,el=>el.value);
        await page.click(field);
        const choice='.daterangepicker[data-day-end] li[data-range-key="'+label+'"]';
        await page.$eval(field,el=>$(el).data('daterangepicker').container.attr('data-day-end',''));
        await page.waitForSelector(choice,{visible:true});
        await capture('picker-'+label);
        await page.click(choice);
        await page.waitForFunction((previous,expected)=>{
            const report=PosnicPro.quickreport.lastReport;
            return report && report.total===expected && report.tenderTotal===expected &&
                report.from+' - '+report.to!==previous &&
                $('#view_dailysale_report_daterange').val()===report.from+' - '+report.to;
        },{timeout:10000},previous,expected);
        console.log('PASS applied Day-End preset',label,expected);
    }
    assert.equal(await db.collection('sales').countDocuments(),1);
    assert.equal(await db.collection('stocklogs').countDocuments(),1);
    console.log('PASS interrupted report, sale recovery, branch, date, quantity and total');
};
