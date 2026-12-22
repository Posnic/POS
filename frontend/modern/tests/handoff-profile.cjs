'use strict';

// Only aggregate timings from the isolated fixture. Never write a full
// profile, page URLs, query parameters or customer data to the evidence.
module.exports = async function start(page) {
    const session = await page.createCDPSession();
    await session.send('Performance.enable');
    await session.send('Profiler.enable');
    await session.send('Profiler.setSamplingInterval', {interval: 5000});
    const trace = process.env.PROFILE_STYLES === '1';
    const styles = [];
    const reasons = new Map();
    const tags = new Map();
    if (trace) {
        session.on('Tracing.dataCollected', ({value}) => {
            for (const event of value) {
                if (event.name==='StyleRecalcInvalidationTracking') {
                    const {reason,subtree} = event.args.data || {};
                    const key=String(reason)+(subtree?' subtree':'');
                    reasons.set(key,(reasons.get(key)||0)+1);
                    const tag = String(event.args.data?.nodeName || '').match(/^[A-Z]+/)?.[0] || 'unknown';
                    const detail = key+' '+tag;
                    tags.set(detail,(tags.get(detail)||0)+1);
                }
                if (event.name !== 'UpdateLayoutTree' || !event.dur) continue;
                const frames = event.args.beginData?.stackTrace || [];
                const caller = frames.filter(f => /dashboard\.[\da-f]+\.js(?:\?|$)/.test(f.url) && f.lineNumber > 10)
                    .slice(0,4).map(f => [f.functionName, f.lineNumber, f.columnNumber].join(':')).join(' > ');
                styles.push({ms: Math.round(event.dur / 1000), nodes: event.args.elementCount, caller});
            }
        });
        await session.send('Tracing.start', {
            categories:'-*,devtools.timeline,disabled-by-default-devtools.timeline.stack,disabled-by-default-devtools.timeline.invalidationTracking',
            transferMode:'ReportEvents'
        });
    }
    await session.send('Profiler.start');
    const start = Date.now();
    return async function report() {
        const elapsed = Date.now() - start;
        const {profile} = await session.send('Profiler.stop');
        const {metrics} = await session.send('Performance.getMetrics');
        console.log('Renderer metrics',JSON.stringify(Object.fromEntries(metrics
            .filter(m=>['LayoutCount','RecalcStyleCount','LayoutDuration','RecalcStyleDuration',
                'ScriptDuration','TaskDuration','Nodes','JSEventListeners'].includes(m.name))
            .map(m=>[m.name,m.value]))));
        if (trace) {
            const complete = new Promise(resolve => session.once('Tracing.tracingComplete', resolve));
            await session.send('Tracing.end');
            await complete;
            console.log('Style targets',JSON.stringify([...tags].sort((a,b)=>b[1]-a[1]).slice(0,24)));
            console.log('Style causes', JSON.stringify([...reasons].sort((a,b)=>b[1]-a[1]).slice(0,20)));
            console.log('Style recalculations', JSON.stringify(styles.sort((a,b) => b.ms-a.ms).slice(0,30)));
        }
        await session.detach();
        console.log('Classic dashboard footprint',JSON.stringify(await page.evaluate(()=>{
            const groups={};
            for(const pane of document.querySelectorAll('.page_loader')){
                const id=pane.id;
                if(!/^[a-z_]+$/.test(id))continue;
                groups[id]=[pane.querySelectorAll('*').length,pane.querySelectorAll('option').length,
                    !!pane.getClientRects().length];
            }
            const requests=performance.getEntriesByType('resource');
            const panels=Array.from(document.querySelectorAll('.infobar-settings-sidebar:not(.sidebarview):not(.sidebarshow)'));
            const drawers=[panels.length,panels.reduce((n,p)=>n+p.querySelectorAll('*').length,0)];
            return {drawers,skipped:panels.filter(p=>getComputedStyle(p).contentVisibility==='hidden').length,
                elements:document.querySelectorAll('*').length,selects:document.querySelectorAll('.select2-container').length,
                branchRequests:requests.filter(r=>new URL(r.name).pathname==='/branches/getBranchList').length,
                largest:Object.entries(groups).sort((a,b)=>b[1][0]-a[1][0]).slice(0,10)};
        })));
        const nodes = new Map(profile.nodes.map(node => [node.id, node]));
        for (const node of nodes.values()) {
            for (const id of node.children || []) nodes.get(id).parent = node;
        }
        const costs = new Map(), callers = new Map();
        for (const [i,id] of profile.samples.entries()) {
            // Navigation can reset the renderer clock. Count samples rather than adding time deltas.
            const seen = new Set(), path = [];
            for (let node = nodes.get(id); node; node = node.parent) {
                const {functionName,url,lineNumber,columnNumber} = node.callFrame;
                const file = url.split(/[?#]/)[0].split('/').pop();
                const key = [functionName,file,lineNumber+1,columnNumber+1].join(':');
                if (path.length<12) path.push(key);
                if (seen.has(key)) continue;
                seen.add(key);
                const cost = costs.get(key) || {key,self:0,total:0};
                cost.total++;
                if (node.id === id) cost.self++;
                costs.set(key,cost);
            }
            const chain=path.join(' > ');
            callers.set(chain,(callers.get(chain)||0)+1);
        }
        console.log('Frequent stacks', JSON.stringify([...callers].sort((a,b)=>b[1]-a[1]).slice(0,24)));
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
