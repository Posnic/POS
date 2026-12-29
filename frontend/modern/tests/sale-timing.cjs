const assert=require('node:assert/strict');

// Disposable local shop only. All driver and HTTP times use the same Node clock.
module.exports=async function saleTiming({server,db},profile){
    assert.equal(server.address().address,'127.0.0.1');
    assert.equal(db.databaseName,'new_sale_review');
    const calls=[];
    function track(req,res){
        if(req.method!=='POST' || req.url.split('?')[0]!=='/sales')return;
        const call={start:performance.now(),wall:Date.now()};
        calls.push(call);
        res.once('finish',()=>{call.end=performance.now();call.until=Date.now();});
    }
    // Only the two-sale diagnostic uses the database profiler. Its overhead
    // and capped history make it unsuitable for throughput comparisons.
    if(profile)await db.command({profile:2});
    server.prependListener('request',track);
    let active=true;
    async function stop(){
        if(!active)return;
        server.off('request',track);
        if(profile)await db.command({profile:0});
        active=false;
    }
    async function report(samples){
        await stop();
        assert.equal(calls.length,samples.length);
        for(const [i,call] of calls.entries()){
            const sample=samples[i];
            const api=call.end-call.start;
            assert.ok(api>=0 && api<=sample.save);
            sample.api=api;
            sample.outsideApi=sample.save-api;
            if(!profile)continue;
            // Overlapping work may include background queries.
            const rows=await db.collection('system.profile').aggregate([
                {$match:{ts:{$gte:new Date(call.wall),$lte:new Date(call.until)}}},
                {$group:{_id:{collection:'$ns',op:'$op'},calls:{$sum:1},docs:{$sum:'$docsExamined'},
                    ms:{$sum:'$millis'},maxDocs:{$max:'$docsExamined'}}},
                {$sort:{docs:-1,calls:-1}}
            ]).toArray();
            assert.ok(rows.length);
            console.log('STATE database window',i+1,JSON.stringify(rows));
        }
        if(profile)console.log('STATE short diagnostic',JSON.stringify(samples));
    }
    return {stop,report};
};
