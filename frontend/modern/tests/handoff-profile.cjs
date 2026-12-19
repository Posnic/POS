'use strict';

// Only aggregate timings from the isolated fixture. Never write a full
// profile, page URLs, query parameters or customer data to the evidence.
module.exports = async function start(page) {
    const session = await page.createCDPSession();
    await session.send('Profiler.enable');
    await session.send('Profiler.setSamplingInterval', {interval: 5000});
    await session.send('Profiler.start');
    const start = Date.now();
    return async function report() {
        const elapsed = Date.now() - start;
        const {profile} = await session.send('Profiler.stop');
        await session.detach();
        const nodes = new Map(profile.nodes.map(node => [node.id, node]));
        for (const node of nodes.values()) {
            for (const id of node.children || []) nodes.get(id).parent = node;
        }
        const costs = new Map();
        for (const [i,id] of profile.samples.entries()) {
            // Navigation can reset the renderer clock. Count samples rather than adding time deltas.
            const seen = new Set();
            for (let node = nodes.get(id); node; node = node.parent) {
                const {functionName,url,lineNumber,columnNumber} = node.callFrame;
                const file = url.split(/[?#]/)[0].split('/').pop();
                const key = [functionName,file,lineNumber+1,columnNumber+1].join(':');
                if (seen.has(key)) continue;
                seen.add(key);
                const cost = costs.get(key) || {key,self:0,total:0};
                cost.total++;
                if (node.id === id) cost.self++;
                costs.set(key,cost);
            }
        }
        for (const field of ['self','total']) {
            console.log('CPU samples',field,JSON.stringify([...costs.values()].sort((a,b)=>b[field]-a[field])
                .slice(0,field==='self'?12:48).map(row=>[row.key,row[field]])));
        }
        console.log('Handoff ms',elapsed, JSON.stringify(await page.evaluate(()=>{
            const nav=performance.getEntriesByType('navigation')[0];
            const requests=performance.getEntriesByType('resource');
            return {response:nav.responseEnd,interactive:nav.domInteractive,loaded:nav.loadEventEnd,
                requests:requests.length,slowest:requests.sort((a,b)=>b.duration-a.duration)
                    .slice(0,6).map(r=>[r.initiatorType,Math.round(r.startTime),Math.round(r.duration)])};
        })));
    };
};
